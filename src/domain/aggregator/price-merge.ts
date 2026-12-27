
import { computeDiscount, roundMoney } from "../formatters.js";
import { canonicalizeStoreName, type DataSource } from "../store-registry.js";
import {
  computeExactComparableUnitPrice,
  computeUnitPrice,
  type ParsedQuantity,
  type UnitPriceContext,
} from "../unit-price.js";
import type {
  BestDiscount,
  CompareStoreDetail,
  FormattedCompareResult,
  PriceConflictSummary,
  PriceSpread,
  StorePriceEntry,
} from "../types.js";
import type {
  MergedStoreOffersResult,
  RawStoreOffer,
  SourceStoreOffers,
} from "./types.js";

const PRICE_CONFLICT_NOTE =
  "Different active prices were reported for this store across aggregated sources; verify the final price in-store.";

export function normalizePrice(value: number): number {
  return roundMoney(value);
}

export function validOldPrice(price: number, oldPrice: number | null | undefined): number | null {
  if (
    oldPrice === null ||
    oldPrice === undefined ||
    !Number.isFinite(oldPrice) ||
    oldPrice <= price
  ) {
    return null;
  }
  return roundMoney(oldPrice);
}

function pickBestOldPrice(
  price: number,
  a: number | null,
  b: number | null,
): number | null {
  const va = validOldPrice(price, a);
  const vb = validOldPrice(price, b);
  if (va === null) return vb;
  if (vb === null) return va;
  return Math.max(va, vb);
}

function normalizeSourceOffersByStore(
  offers: readonly RawStoreOffer[],
): Map<string, RawStoreOffer> {
  const byStore = new Map<string, RawStoreOffer>();
  for (const offer of offers) {
    if (!Number.isFinite(offer.price) || offer.price <= 0) continue;
    const store = canonicalizeStoreName(offer.store);
    const price = normalizePrice(offer.price);
    if (price <= 0) continue;
    const normalized: RawStoreOffer = {
      ...offer,
      store,
      price,
      oldPrice: validOldPrice(price, offer.oldPrice),
    };
    const existing = byStore.get(store);
    const incomingBetter =
      !existing ||
      (normalized.inStock !== existing.inStock
        ? normalized.inStock
        : normalized.price < existing.price);
    if (incomingBetter) {
      byStore.set(store, {
        ...normalized,
        url: normalized.url ?? existing?.url ?? null,
        tradeInPrice: normalized.tradeInPrice ?? existing?.tradeInPrice ?? null,
        oldPrice:
          normalized.oldPrice ?? validOldPrice(normalized.price, existing?.oldPrice),
      });
    } else if (existing) {
      byStore.set(store, {
        ...existing,
        url: existing.url ?? normalized.url ?? null,
        tradeInPrice: existing.tradeInPrice ?? normalized.tradeInPrice ?? null,
        oldPrice:
          existing.oldPrice ?? validOldPrice(existing.price, normalized.oldPrice),
      });
    }
  }
  return byStore;
}

/**
 * Merges store offers from N upstream sources using canonical Georgian names:
 * - Single source -> emit directly (preserving source URL & trade-in metadata).
 * - Multiple sources for the same canonical store:
 *   - 0 in stock -> deduplicated single entry (prefer first source, inStock: false, no conflict).
 *   - 1 in stock -> emit only the in-stock source (preserving fallback URL/trade-in metadata, no conflict).
 *   - 2+ in stock with matching prices (within 0.005 GEL) -> single deduplicated entry listing all matching sources.
 *   - 2+ in stock with differing prices -> emit all in-stock entries with priceConflict: true plus a priceConflicts summary.
 */
export function mergeMultiSourceStorePrices(
  sourceGroups: readonly SourceStoreOffers[],
  quantity: ParsedQuantity | null = null,
  unitContext?: UnitPriceContext,
): MergedStoreOffersResult {
  const normalizedGroups: Array<{
    source: DataSource;
    byStore: Map<string, RawStoreOffer>;
  }> = sourceGroups.map((group) => ({
    source: group.source,
    byStore: normalizeSourceOffersByStore(group.offers),
  }));

  const allStores = new Set<string>();
  for (const group of normalizedGroups) {
    for (const store of group.byStore.keys()) {
      allStores.add(store);
    }
  }

  const rawMerged: Array<
    Omit<CompareStoreDetail, "delta" | "discountAmount" | "discountPercent" | "unitPrice">
  > = [];
  const priceConflicts: PriceConflictSummary[] = [];

  for (const store of allStores) {
    const entries: Array<{ source: DataSource; offer: RawStoreOffer }> = [];
    for (const group of normalizedGroups) {
      const offer = group.byStore.get(store);
      if (offer) {
        entries.push({ source: group.source, offer });
      }
    }
    if (entries.length === 0) {
      continue;
    }

    if (entries.length === 1) {
      const single = entries[0]!;
      rawMerged.push({
        store,
        price: single.offer.price,
        oldPrice: single.offer.oldPrice,
        inStock: single.offer.inStock,
        url: single.offer.url,
        tradeInPrice: single.offer.tradeInPrice,
        sources: [single.source],
      });
      continue;
    }

    const fallbackUrl = entries.find((e) => e.offer.url)?.offer.url ?? null;
    const fallbackTradeIn =
      entries.find((e) => e.offer.tradeInPrice !== null)?.offer.tradeInPrice ?? null;
    const inStockEntries = entries.filter((e) => e.offer.inStock);

    if (inStockEntries.length === 0) {
      const primary = entries[0]!;
      let bestOld = primary.offer.oldPrice;
      for (let i = 1; i < entries.length; i += 1) {
        bestOld = pickBestOldPrice(primary.offer.price, bestOld, entries[i]!.offer.oldPrice);
      }
      rawMerged.push({
        store,
        price: primary.offer.price,
        oldPrice: bestOld,
        inStock: false,
        url: fallbackUrl,
        tradeInPrice: fallbackTradeIn,
        sources: entries.map((e) => e.source),
      });
      continue;
    }

    if (inStockEntries.length === 1) {
      const only = inStockEntries[0]!;
      rawMerged.push({
        store,
        price: only.offer.price,
        oldPrice: only.offer.oldPrice,
        inStock: true,
        url: only.offer.url ?? fallbackUrl,
        tradeInPrice: only.offer.tradeInPrice ?? fallbackTradeIn,
        sources: [only.source],
      });
      continue;
    }

    const firstInStock = inStockEntries[0]!;
    const allPricesMatch = inStockEntries.every(
      (e) => Math.abs(e.offer.price - firstInStock.offer.price) < 0.005,
    );
    if (allPricesMatch) {
      let bestOld = firstInStock.offer.oldPrice;
      for (let i = 1; i < inStockEntries.length; i += 1) {
        bestOld = pickBestOldPrice(
          firstInStock.offer.price,
          bestOld,
          inStockEntries[i]!.offer.oldPrice,
        );
      }
      rawMerged.push({
        store,
        price: firstInStock.offer.price,
        oldPrice: bestOld,
        inStock: true,
        url: fallbackUrl,
        tradeInPrice: fallbackTradeIn,
        sources: inStockEntries.map((e) => e.source),
      });
      continue;
    }

    for (const entry of inStockEntries) {
      rawMerged.push({
        store,
        price: entry.offer.price,
        oldPrice: entry.offer.oldPrice,
        inStock: true,
        url: entry.offer.url,
        tradeInPrice: entry.offer.tradeInPrice,
        sources: [entry.source],
        priceConflict: true,
      });
    }
    priceConflicts.push({
      store,
      prices: inStockEntries.map((entry) => ({
        source: entry.source,
        price: entry.offer.price,
        oldPrice: entry.offer.oldPrice,
      })),
      note: PRICE_CONFLICT_NOTE,
    });
  }

  rawMerged.sort(
    (a, b) =>
      Number(b.inStock) - Number(a.inStock) ||
      a.price - b.price ||
      a.store.localeCompare(b.store, "ka") ||
      (a.sources[0] ?? "").localeCompare(b.sources[0] ?? ""),
  );

  priceConflicts.sort((a, b) => a.store.localeCompare(b.store, "ka"));

  const inStockRaw = rawMerged.filter((entry) => entry.inStock);
  const hasInStock = inStockRaw.length > 0;
  const activeRawPool = hasInStock ? inStockRaw : rawMerged;
  const minPrice = activeRawPool[0]?.price ?? null;
  let bestDiscount: BestDiscount | null = null;

  const stores: CompareStoreDetail[] = rawMerged.map((entry) => {
    const discount = computeDiscount(entry.price, entry.oldPrice);
    if (
      (!hasInStock || entry.inStock) &&
      discount.oldPrice !== null &&
      discount.discountAmount !== null &&
      discount.discountPercent !== null
    ) {
      if (!bestDiscount || discount.discountPercent > bestDiscount.discountPercent) {
        bestDiscount = {
          store: entry.store,
          price: entry.price,
          oldPrice: discount.oldPrice,
          discountAmount: discount.discountAmount,
          discountPercent: discount.discountPercent,
        };
      }
    }

    const detail: CompareStoreDetail = {
      store: entry.store,
      price: entry.price,
      oldPrice: discount.oldPrice,
      discountAmount: discount.discountAmount,
      discountPercent: discount.discountPercent,
      delta: minPrice !== null ? roundMoney(entry.price - minPrice) : 0,
      unitPrice: computeUnitPrice(entry.price, quantity, unitContext),
      inStock: entry.inStock,
      url: entry.url,
      tradeInPrice: entry.tradeInPrice,
      sources: entry.sources,
    };
    if (entry.priceConflict) {
      detail.priceConflict = true;
    }
    return detail;
  });

  const priceEntries: StorePriceEntry[] = stores.map((s) => {
    const entry: StorePriceEntry = {
      store: s.store,
      price: s.price,
      oldPrice: s.oldPrice,
      discountAmount: s.discountAmount,
      discountPercent: s.discountPercent,
      deltaFromCheapest: s.delta,
      unitPrice: s.unitPrice,
      sources: s.sources,
    };
    if (s.priceConflict) {
      entry.priceConflict = true;
    }
    return entry;
  });

  const pricingPool = hasInStock ? stores.filter((s) => s.inStock) : stores;
  const first = pricingPool[0];
  const last = pricingPool[pricingPool.length - 1];
  const distinctStoreCount = new Set(pricingPool.map((s) => s.store)).size;

  let storeSpread: PriceSpread | null = null;
  let comparePriceSpread: FormattedCompareResult["priceSpread"] = null;
  if (first && last && distinctStoreCount >= 2 && last.price > first.price) {
    const amount = roundMoney(last.price - first.price);
    const percent = roundMoney((amount / last.price) * 100);
    storeSpread = { amount, percent };
    comparePriceSpread = {
      minPrice: first.price,
      maxPrice: last.price,
      savingsAmount: amount,
      savingsPercent: percent,
    };
  }

  return {
    stores,
    priceEntries,
    priceConflicts,
    bestPrice: first ? { store: first.store, price: first.price } : null,
    highestPrice: last ? { store: last.store, price: last.price } : null,
    storeSpread,
    comparePriceSpread,
    bestDiscount,
  };
}

/**
 * Merges store offers from gamige.com and dazoge.info using canonical Georgian names.
 * Wrapper over `mergeMultiSourceStorePrices` retained for backwards compatibility.
 */
export function mergeStorePrices(
  gamigeOffers: RawStoreOffer[],
  dazogeOffers: RawStoreOffer[],
  quantity: ParsedQuantity | null = null,
  unitContext?: UnitPriceContext,
): MergedStoreOffersResult {
  return mergeMultiSourceStorePrices(
    [
      { source: "gamige", offers: gamigeOffers },
      { source: "dazoge", offers: dazogeOffers },
    ],
    quantity,
    unitContext,
  );
}
