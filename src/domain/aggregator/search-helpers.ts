import { extractDazogeProductId, type DazogeSearchItem } from "../../client/dazoge-types.js";
import type { GamigeProduct } from "../../client/types.js";
import { roundMoney } from "../formatters.js";
import { appendSearchCapabilityHints } from "../hints.js";
import {
  canonicalizeStoreName,
  findStoreDefinition,
  isDazogeSectorSupported,
  isImpexSectorSupported,
  normalizeStoreKey,
  type ResolvedStoreQuery,
} from "../store-registry.js";
import {
  computeExactComparableUnitPrice,
  computeUnitPrice,
  isSuspectedWholesalePerKgPricing,
  type ParsedQuantity,
} from "../unit-price.js";
import type {
  BestDiscount,
  CheapestByStoreEntry,
  FormattedProduct,
  StorePriceEntry,
} from "../types.js";
import { scoreAgainstQueries } from "./search-scoring.js";
import {
  getComparableUnitPrice,
  getUnitFamily,
  type UnitFamily,
} from "./source-adapters.js";
import type { AggregatedSearchSort } from "./types.js";

export function isValidPositivePrice(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function createDazogeItemAccumulator(): {
  items: DazogeSearchItem[];
  addItems: (incoming: DazogeSearchItem[]) => void;
} {
  const items: DazogeSearchItem[] = [];
  const seenDazogeIndex = new Map<string, number>();

  const addItems = (incoming: DazogeSearchItem[]): void => {
    for (const item of incoming) {
      const productId = extractDazogeProductId(item.href) ?? item.href;
      const canonicalStore = canonicalizeStoreName(item.store?.name ?? "");
      const key = `${productId}\0${canonicalStore}`;
      const existingIdx = seenDazogeIndex.get(key);
      if (existingIdx === undefined) {
        seenDazogeIndex.set(key, items.length);
        items.push(item);
        continue;
      }
      const existing = items[existingIdx]!;
      const existingMaxCount =
        typeof existing.storeCount === "number" && Number.isFinite(existing.storeCount)
          ? existing.storeCount
          : 0;
      const incomingMaxCount =
        typeof item.storeCount === "number" && Number.isFinite(item.storeCount)
          ? item.storeCount
          : 0;
      const bestCount = Math.max(existingMaxCount, incomingMaxCount);
      const shouldReplacePrice =
        isValidPositivePrice(item.price) &&
        (!isValidPositivePrice(existing.price) || item.price < existing.price);
      if (shouldReplacePrice) {
        items[existingIdx] = bestCount > 0 ? { ...item, storeCount: bestCount } : item;
      } else if (bestCount > existingMaxCount) {
        items[existingIdx] = { ...existing, storeCount: bestCount };
      }
    }
  };

  return { items, addItems };
}

export function shouldTriggerAdaptiveImpexFallback(params: {
  gamigeItems: readonly GamigeProduct[];
  dazogeItems: readonly DazogeSearchItem[];
  trimmedQuery: string | undefined;
  baseQueries: readonly string[];
}): boolean {
  const { gamigeItems, dazogeItems, trimmedQuery, baseQueries } = params;
  if (gamigeItems.length === 0 && dazogeItems.length === 0) {
    return false;
  }

  const candidates: Array<{ sector: string; score: number }> = [];
  for (const item of gamigeItems) {
    let sector = item.storeType?.trim().toLowerCase() || "";
    if (!sector) {
      for (const storeName of Object.keys(item.prices ?? {})) {
        const def = findStoreDefinition(storeName);
        if (def?.sector) {
          sector = def.sector;
          break;
        }
      }
    }
    if (sector) {
      candidates.push({
        sector,
        score: trimmedQuery ? scoreAgainstQueries(item.name, baseQueries) : 1,
      });
    }
  }
  for (const item of dazogeItems) {
    const def = findStoreDefinition(item.store?.name ?? "");
    if (def?.sector) {
      candidates.push({
        sector: def.sector,
        score: trimmedQuery ? scoreAgainstQueries(item.name, baseQueries) : 1,
      });
    }
  }

  const relevant = candidates.filter((c) => c.score >= 1);
  const sample = relevant.length > 0 ? relevant : candidates;
  const pharmacyCount = sample.filter((c) => c.sector === "pharmacy").length;
  return sample.length > 0 && pharmacyCount / sample.length >= 0.5;
}

export function narrowProductsToStore(params: {
  combined: readonly FormattedProduct[];
  canonicalStoreName: string;
  scoreMap: Map<FormattedProduct, 0 | 1 | 2 | 3>;
  quantityMap: Map<FormattedProduct, ParsedQuantity | null>;
  exactUnitMap: Map<FormattedProduct, number>;
}): FormattedProduct[] {
  const { combined, canonicalStoreName, scoreMap, quantityMap, exactUnitMap } = params;
  const targetStoreKey = normalizeStoreKey(canonicalStoreName);
  const filteredByStore: FormattedProduct[] = [];

  for (const item of combined) {
    const matchingPrices = item.prices.filter(
      (entry) => normalizeStoreKey(entry.store) === targetStoreKey,
    );
    if (matchingPrices.length === 0) {
      continue;
    }

    const matchingConflicts = item.priceConflicts?.filter(
      (conflict) => normalizeStoreKey(conflict.store) === targetStoreKey,
    );
    const hasOtherConflicts =
      item.priceConflicts !== undefined &&
      (matchingConflicts?.length ?? 0) !== item.priceConflicts.length;

    if (
      matchingPrices.length === item.prices.length &&
      item.storeSpread === null &&
      !hasOtherConflicts
    ) {
      filteredByStore.push(item);
      continue;
    }

    const sortedMatching = [...matchingPrices].sort(
      (a, b) =>
        a.price - b.price ||
        a.store.localeCompare(b.store, "ka") ||
        (a.sources[0] ?? "").localeCompare(b.sources[0] ?? ""),
    );
    const minPrice = sortedMatching[0]!.price;
    let bestDiscount: BestDiscount | null = null;
    const recomputedPrices: StorePriceEntry[] = sortedMatching.map((entry) => {
      if (
        entry.oldPrice !== null &&
        entry.discountAmount !== null &&
        entry.discountPercent !== null
      ) {
        if (!bestDiscount || entry.discountPercent > bestDiscount.discountPercent) {
          bestDiscount = {
            store: entry.store,
            price: entry.price,
            oldPrice: entry.oldPrice,
            discountAmount: entry.discountAmount,
            discountPercent: entry.discountPercent,
          };
        }
      }
      return {
        ...entry,
        deltaFromCheapest: roundMoney(entry.price - minPrice),
      };
    });

    const newCheapest = recomputedPrices[0]!;
    const newHighest = recomputedPrices[recomputedPrices.length - 1]!;
    const quantity = quantityMap.get(item) ?? null;
    const unitContext = { name: item.name, size: item.size };
    const pricePerKgSuspected = isSuspectedWholesalePerKgPricing({
      ...unitContext,
      price: newCheapest.price,
      quantity,
    });
    const {
      priceConflicts: _droppedConflicts,
      pricePerKgSuspected: _droppedSuspected,
      ...rest
    } = item;

    const narrowed: FormattedProduct = {
      ...rest,
      prices: recomputedPrices,
      cheapestStore: { store: newCheapest.store, price: newCheapest.price },
      highestPrice: { store: newHighest.store, price: newHighest.price },
      storeSpread: null,
      bestDiscount,
      unitPrice: computeUnitPrice(newCheapest.price, quantity, unitContext),
      ...(matchingConflicts && matchingConflicts.length > 0
        ? { priceConflicts: matchingConflicts }
        : {}),
      ...(pricePerKgSuspected ? { pricePerKgSuspected: true } : {}),
    };

    const prevScore = scoreMap.get(item);
    if (prevScore !== undefined) {
      scoreMap.set(narrowed, prevScore);
    }
    quantityMap.set(narrowed, quantity);
    const exact = computeExactComparableUnitPrice(
      newCheapest.price,
      quantity,
      unitContext,
    );
    if (exact !== null) {
      exactUnitMap.set(narrowed, exact);
    }

    filteredByStore.push(narrowed);
  }

  return filteredByStore;
}

export function sortCombinedSearchResults(params: {
  combined: FormattedProduct[];
  sort: AggregatedSearchSort;
  applyRelevanceTiering: boolean;
  scoreMap: ReadonlyMap<FormattedProduct, 0 | 1 | 2 | 3>;
  exactUnitMap: ReadonlyMap<FormattedProduct, number>;
}): UnitFamily | null {
  const { combined, sort, applyRelevanceTiering, scoreMap, exactUnitMap } = params;
  const relevanceTier = (item: FormattedProduct): 0 | 1 | 2 | 3 =>
    scoreMap.get(item) ?? 0;

  let dominantFamily: UnitFamily | null = null;
  if (sort === "price_asc") {
    combined.sort((a, b) => {
      if (applyRelevanceTiering) {
        const tierDiff = relevanceTier(b) - relevanceTier(a);
        if (tierDiff !== 0) return tierDiff;
      }
      const suspectedDiff =
        Number(Boolean(a.pricePerKgSuspected)) -
        Number(Boolean(b.pricePerKgSuspected));
      if (suspectedDiff !== 0) return suspectedDiff;
      return (
        (a.cheapestStore?.price ?? Number.POSITIVE_INFINITY) -
        (b.cheapestStore?.price ?? Number.POSITIVE_INFINITY)
      );
    });
  } else if (sort === "unit_price_asc") {
    const itemsWithUnit = combined.filter((item) => item.unitPrice !== null);
    let familySample = itemsWithUnit;
    if (applyRelevanceTiering && itemsWithUnit.length > 0) {
      let maxScore = 0;
      for (const item of itemsWithUnit) {
        const s = relevanceTier(item);
        if (s > maxScore) maxScore = s;
      }
      const highestTierWithUnit = itemsWithUnit.filter(
        (item) => relevanceTier(item) === maxScore,
      );
      if (highestTierWithUnit.length > 0) {
        familySample = highestTierWithUnit;
      }
    }

    let measureCount = 0;
    let countCount = 0;
    for (const item of familySample) {
      const family = getUnitFamily(item);
      if (family === "measure") measureCount += 1;
      else if (family === "count") countCount += 1;
    }
    dominantFamily =
      measureCount >= countCount && measureCount > 0
        ? "measure"
        : countCount > 0
          ? "count"
          : null;

    const familyRank = (item: FormattedProduct): 0 | 1 | 2 => {
      const family = getUnitFamily(item);
      if (!family) return 2;
      if (!dominantFamily || family === dominantFamily) return 0;
      return 1;
    };

    combined.sort((a, b) => {
      if (applyRelevanceTiering) {
        const tierDiff = relevanceTier(b) - relevanceTier(a);
        if (tierDiff !== 0) return tierDiff;
      }
      const suspectedDiff =
        Number(Boolean(a.pricePerKgSuspected)) -
        Number(Boolean(b.pricePerKgSuspected));
      if (suspectedDiff !== 0) return suspectedDiff;
      const fDiff = familyRank(a) - familyRank(b);
      if (fDiff !== 0) return fDiff;
      const unitA = exactUnitMap.get(a) ?? getComparableUnitPrice(a);
      const unitB = exactUnitMap.get(b) ?? getComparableUnitPrice(b);
      const unitDiff = unitA - unitB;
      if (unitDiff !== 0) return unitDiff;
      return (
        (a.cheapestStore?.price ?? Number.POSITIVE_INFINITY) -
        (b.cheapestStore?.price ?? Number.POSITIVE_INFINITY)
      );
    });
  } else if (sort === "price_desc") {
    combined.sort(
      (a, b) =>
        (b.cheapestStore?.price ?? Number.NEGATIVE_INFINITY) -
        (a.cheapestStore?.price ?? Number.NEGATIVE_INFINITY),
    );
  } else if (sort === "discount" || sort === "promo") {
    combined.sort(
      (a, b) =>
        (b.bestDiscount?.discountPercent ?? 0) -
        (a.bestDiscount?.discountPercent ?? 0),
    );
  }

  return dominantFamily;
}

export function appendSearchHints(params: {
  hints: string[];
  sort: AggregatedSearchSort;
  hasMore: boolean;
  category: string | undefined;
  hasDazogeClient: boolean;
  hasImpexClient: boolean;
  storeType: string | undefined;
  resolvedStore: ResolvedStoreQuery | null;
  trimmedQuery: string | undefined;
  page: number;
  storeRaw: string | undefined;
  allStores: boolean;
  combined: readonly FormattedProduct[];
  sliced: readonly FormattedProduct[];
  cheapestByStore: readonly CheapestByStoreEntry[];
}): void {
  const {
    hints,
    sort,
    hasMore,
    category,
    hasDazogeClient,
    hasImpexClient,
    storeType,
    resolvedStore,
    trimmedQuery,
    page,
    storeRaw,
    allStores,
    combined,
    sliced,
    cheapestByStore,
  } = params;

  if (sort === "popular" && hasMore) {
    hints.push(
      "Results are sorted by popularity (multi-store products first), which can hide cheaper single-store or budget options among the remaining results. Re-query with sort='unit_price_asc' (cheapest per 1L/1kg/1pc) or sort='price_asc' (lowest pack price) to find the cheapest prices.",
    );
  }
  if (
    Boolean(category) &&
    hasDazogeClient &&
    isDazogeSectorSupported(storeType) &&
    (!resolvedStore || Boolean(resolvedStore.dazogeSlug))
  ) {
    const includesImpexNote = hasImpexClient && isImpexSectorSupported(storeType);
    hints.push(
      includesImpexNote
        ? "Category filtering is supported on gamige.com only, so dazoge.info-exclusive chains and myimpex.ge ('იმპექსი') were skipped. Run an additional search without 'category' (or filtered by 'store') if you need coverage of those chains."
        : "Category filtering is supported on gamige.com only, so dazoge.info-exclusive chains (e.g. ლიბრე, ჯიბე, ზღაპარი, გვირილა) were skipped. Run an additional search without 'category' (or filtered by 'store') if you need coverage of those chains.",
    );
  }
  if (
    Boolean(trimmedQuery) &&
    page === 1 &&
    !storeRaw &&
    !category &&
    !allStores
  ) {
    if (combined.length === 0) {
      hints.push(
        "No matches in tracked chains; you may briefly offer to search the web.",
      );
    } else if (!hasMore && combined.length <= 2) {
      const maxItemStoreCount = combined.reduce(
        (max, item) => Math.max(max, item.storeCount ?? 0, item.prices.length),
        0,
      );
      const effectiveStoreCount = Math.max(
        cheapestByStore.length,
        maxItemStoreCount,
      );
      if (effectiveStoreCount <= 2) {
        hints.push(
          "Few matches in tracked chains; if the exact item is missing, you may briefly offer to search the web.",
        );
      }
    }
  }
  appendSearchCapabilityHints(hints, {
    products: [...sliced],
    cheapestByStore: [...cheapestByStore],
  });
}
