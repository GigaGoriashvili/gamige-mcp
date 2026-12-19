import type { DazogeApiClient } from "../client/dazoge-client.js";
import {
  buildDazogeProductUrl,
  extractDazogeProductId,
  isStandardBarcode,
  makeDazogeCompositeId,
  parseCompositeProductId,
  tetriToGel,
  type DazogeProductResponse,
  type DazogeSearchItem,
} from "../client/dazoge-types.js";
import { UpstreamApiError } from "../client/errors.js";
import type { GamigeApiClient } from "../client/gamige-client.js";
import type {
  GamigeCompareResponse,
  GamigeLang,
  GamigeProduct,
  GamigeProductUrlEntry,
  GamigeSort,
} from "../client/types.js";
import {
  computeDiscount,
  formatCompareResult,
  formatProduct,
  roundMoney,
} from "./formatters.js";
import {
  canonicalizeStoreName,
  findStoreDefinition,
  isDazogeSectorSupported,
  isGamigeSectorSupported,
  resolveStoreQuery,
  type DataSource,
} from "./store-registry.js";
import {
  computeUnitPrice,
  parseProductQuantity,
  type ParsedQuantity,
} from "./unit-price.js";
import type {
  BestDiscount,
  CompareStoreDetail,
  FormattedCompareResult,
  FormattedProduct,
  NormalizedNutritionAnalysis,
  PriceConflictSummary,
  PriceSpread,
  ProductUrls,
  SourceStatusMap,
  StorePriceEntry,
} from "./types.js";

export interface RawStoreOffer {
  store: string;
  price: number;
  oldPrice: number | null;
  inStock: boolean;
  url: string | null;
  tradeInPrice: number | null;
}

export interface MergedStoreOffersResult {
  stores: CompareStoreDetail[];
  priceEntries: StorePriceEntry[];
  priceConflicts: PriceConflictSummary[];
  bestPrice: { store: string; price: number } | null;
  highestPrice: { store: string; price: number } | null;
  storeSpread: PriceSpread | null;
  comparePriceSpread: FormattedCompareResult["priceSpread"];
  bestDiscount: BestDiscount | null;
}

export type AggregatedSearchSort = GamigeSort | "unit_price_asc";

export interface AggregatedSearchParams {
  q?: string;
  storeType?: string;
  category?: string;
  store?: string;
  sort?: AggregatedSearchSort;
  allStores?: boolean;
  limit?: number;
  page?: number;
  lang?: GamigeLang;
}

export interface AggregatedSearchResult {
  query: string | null;
  filters: {
    storeType: string | null;
    category: string | null;
    store: string | null;
    canonicalStore: string | null;
    sort: AggregatedSearchSort;
    allStores: boolean;
    lang: GamigeLang;
  };
  currency: "GEL";
  sources: DataSource[];
  sourceStatus: SourceStatusMap;
  warnings: string[];
  hints: string[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    hasMore: boolean;
  };
  results: FormattedProduct[];
}

export interface AggregatedBarcodeResult {
  found: boolean;
  barcode: string;
  currency: "GEL";
  sources: DataSource[];
  sourceStatus: SourceStatusMap;
  warnings: string[];
  product: FormattedProduct | null;
  comparison: FormattedCompareResult | null;
  nutrition: NormalizedNutritionAnalysis | null;
}

export interface PriceAggregatorOptions {
  gamigeBaseUrl?: string;
  dazogeBaseUrl?: string;
}

const PRICE_CONFLICT_NOTE =
  "Different active prices were reported for this store across aggregated sources; verify the final price in-store.";

function normalizePrice(value: number): number {
  return roundMoney(value);
}

function validOldPrice(price: number, oldPrice: number | null | undefined): number | null {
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

/**
 * Merges store offers from gamige.com and dazoge.info using canonical Georgian names:
 * - Same canonical store + same price:
 *   - Only one source in stock -> emit only the in-stock source (preserving gamige URL metadata).
 *   - Same inStock state in both -> deduplicated single entry with sources ["gamige", "dazoge"].
 * - Same canonical store + different prices:
 *   - Both in stock -> BOTH entries emitted with priceConflict: true plus a priceConflicts summary.
 *   - Only one source in stock -> emit only the in-stock source (no conflict, preserving gamige URL metadata).
 *   - Neither in stock -> deduplicated single entry (prefer gamige, inStock: false, no conflict).
 */
export function mergeStorePrices(
  gamigeOffers: RawStoreOffer[],
  dazogeOffers: RawStoreOffer[],
  quantity: ParsedQuantity | null = null,
): MergedStoreOffersResult {
  const gamigeByStore = new Map<string, RawStoreOffer>();
  for (const offer of gamigeOffers) {
    if (!Number.isFinite(offer.price)) continue;
    const store = canonicalizeStoreName(offer.store);
    const price = normalizePrice(offer.price);
    const normalized: RawStoreOffer = {
      ...offer,
      store,
      price,
      oldPrice: validOldPrice(price, offer.oldPrice),
    };
    const existing = gamigeByStore.get(store);
    if (!existing || normalized.price < existing.price) {
      gamigeByStore.set(store, {
        ...normalized,
        url: normalized.url ?? existing?.url ?? null,
        tradeInPrice: normalized.tradeInPrice ?? existing?.tradeInPrice ?? null,
      });
    }
  }

  const dazogeByStore = new Map<string, RawStoreOffer>();
  for (const offer of dazogeOffers) {
    if (!Number.isFinite(offer.price)) continue;
    const store = canonicalizeStoreName(offer.store);
    const price = normalizePrice(offer.price);
    const normalized: RawStoreOffer = {
      ...offer,
      store,
      price,
      oldPrice: validOldPrice(price, offer.oldPrice),
    };
    const existing = dazogeByStore.get(store);
    if (!existing || normalized.price < existing.price) {
      dazogeByStore.set(store, normalized);
    }
  }

  const allStores = new Set<string>([
    ...gamigeByStore.keys(),
    ...dazogeByStore.keys(),
  ]);

  const rawMerged: Array<
    Omit<CompareStoreDetail, "delta" | "discountAmount" | "discountPercent" | "unitPrice">
  > = [];
  const priceConflicts: PriceConflictSummary[] = [];

  for (const store of allStores) {
    const g = gamigeByStore.get(store);
    const d = dazogeByStore.get(store);

    if (g && !d) {
      rawMerged.push({
        store,
        price: g.price,
        oldPrice: g.oldPrice,
        inStock: g.inStock,
        url: g.url,
        tradeInPrice: g.tradeInPrice,
        sources: ["gamige"],
      });
      continue;
    }

    if (!g && d) {
      rawMerged.push({
        store,
        price: d.price,
        oldPrice: d.oldPrice,
        inStock: d.inStock,
        url: null,
        tradeInPrice: null,
        sources: ["dazoge"],
      });
      continue;
    }

    if (g && d) {
      if (Math.abs(g.price - d.price) < 0.005) {
        // Same price across sources -> prefer the single in-stock source if only one is in stock,
        // otherwise deduplicate cleanly.
        if (g.inStock && !d.inStock) {
          rawMerged.push({
            store,
            price: g.price,
            oldPrice: g.oldPrice,
            inStock: true,
            url: g.url,
            tradeInPrice: g.tradeInPrice,
            sources: ["gamige"],
          });
        } else if (!g.inStock && d.inStock) {
          rawMerged.push({
            store,
            price: d.price,
            oldPrice: d.oldPrice,
            inStock: true,
            url: g.url,
            tradeInPrice: g.tradeInPrice,
            sources: ["dazoge"],
          });
        } else {
          rawMerged.push({
            store,
            price: g.price,
            oldPrice: pickBestOldPrice(g.price, g.oldPrice, d.oldPrice),
            inStock: g.inStock,
            url: g.url,
            tradeInPrice: g.tradeInPrice,
            sources: ["gamige", "dazoge"],
          });
        }
      } else if (g.inStock && !d.inStock) {
        // Only gamige is in stock -> show only gamige, no conflict.
        rawMerged.push({
          store,
          price: g.price,
          oldPrice: g.oldPrice,
          inStock: true,
          url: g.url,
          tradeInPrice: g.tradeInPrice,
          sources: ["gamige"],
        });
      } else if (!g.inStock && d.inStock) {
        // Only dazoge is in stock -> show only dazoge (preserve gamige URL metadata), no conflict.
        rawMerged.push({
          store,
          price: d.price,
          oldPrice: d.oldPrice,
          inStock: true,
          url: g.url,
          tradeInPrice: g.tradeInPrice,
          sources: ["dazoge"],
        });
      } else if (!g.inStock && !d.inStock) {
        // Neither source is in stock -> deduplicate cleanly (prefer gamige), no conflict.
        rawMerged.push({
          store,
          price: g.price,
          oldPrice: pickBestOldPrice(g.price, g.oldPrice, d.oldPrice),
          inStock: false,
          url: g.url,
          tradeInPrice: g.tradeInPrice,
          sources: ["gamige", "dazoge"],
        });
      } else {
        // Both in stock with conflicting prices -> emit BOTH entries and record conflict.
        rawMerged.push({
          store,
          price: g.price,
          oldPrice: g.oldPrice,
          inStock: true,
          url: g.url,
          tradeInPrice: g.tradeInPrice,
          sources: ["gamige"],
          priceConflict: true,
        });
        rawMerged.push({
          store,
          price: d.price,
          oldPrice: d.oldPrice,
          inStock: true,
          url: null,
          tradeInPrice: null,
          sources: ["dazoge"],
          priceConflict: true,
        });
        priceConflicts.push({
          store,
          prices: [
            { source: "gamige", price: g.price, oldPrice: g.oldPrice },
            { source: "dazoge", price: d.price, oldPrice: d.oldPrice },
          ],
          note: PRICE_CONFLICT_NOTE,
        });
      }
    }
  }

  rawMerged.sort(
    (a, b) =>
      a.price - b.price ||
      a.store.localeCompare(b.store, "ka") ||
      (a.sources[0] ?? "").localeCompare(b.sources[0] ?? ""),
  );

  priceConflicts.sort((a, b) => a.store.localeCompare(b.store, "ka"));

  const minPrice = rawMerged[0]?.price ?? null;
  let bestDiscount: BestDiscount | null = null;

  const stores: CompareStoreDetail[] = rawMerged.map((entry) => {
    const discount = computeDiscount(entry.price, entry.oldPrice);
    if (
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
      unitPrice: computeUnitPrice(entry.price, quantity),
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

  const first = stores[0];
  const last = stores[stores.length - 1];
  const distinctStoreCount = new Set(stores.map((s) => s.store)).size;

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

const GAMIGE_OVERFETCH_LIMIT = 200;
const DAZOGE_OVERFETCH_BATCH1_PAGES = [2, 3, 4, 5, 6] as const;
const DAZOGE_OVERFETCH_BATCH2_PAGES = [7, 8, 9, 10] as const;
const DAZOGE_OVERFETCH_MAX_ITEMS = 240;

function normalizeSearchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/(\d),(\d)/g, "$1.$2")
    .replace(/(\d)\s+%/g, "$1%");
}

/**
 * Expands queries containing decimal numbers (e.g. "რძე 3.2%" or "0,5ლ")
 * so both dot and comma variants are queried against upstream APIs.
 */
export function expandDecimalQueryVariants(query: string): string[] {
  const trimmed = query.trim();
  if (!trimmed) {
    return [];
  }
  if (!/\d[.,]\d/.test(trimmed)) {
    return [trimmed];
  }
  const dotVariant = trimmed.replace(/(\d),(\d)/g, "$1.$2");
  const commaVariant = trimmed.replace(/(\d)\.(\d)/g, "$1,$2");
  const variants = [trimmed];
  if (dotVariant !== trimmed && !variants.includes(dotVariant)) {
    variants.push(dotVariant);
  }
  if (commaVariant !== trimmed && !variants.includes(commaVariant)) {
    variants.push(commaVariant);
  }
  return variants;
}

function isWordChar(ch: string): boolean {
  return /[a-zA-Z0-9ა-ჰ]/.test(ch);
}

function hasWordBoundaryBefore(text: string, index: number): boolean {
  return index <= 0 || !isWordChar(text[index - 1]!);
}

function hasWordBoundaryAfter(text: string, endIndex: number): boolean {
  return endIndex >= text.length || !isWordChar(text[endIndex]!);
}

function georgianStem(token: string): string {
  if (/^[ა-ჰ]+$/.test(token) && token.length >= 3 && /[იე]$/.test(token)) {
    return token.slice(0, -1);
  }
  return token;
}

function matchesAtWordStart(haystack: string, needle: string, exactEnd: boolean): boolean {
  let searchFrom = 0;
  while (searchFrom < haystack.length) {
    const idx = haystack.indexOf(needle, searchFrom);
    if (idx === -1) break;
    if (
      hasWordBoundaryBefore(haystack, idx) &&
      (!exactEnd || hasWordBoundaryAfter(haystack, idx + needle.length))
    ) {
      return true;
    }
    searchFrom = idx + 1;
  }
  return false;
}

/**
 * Scores how well a product name matches a search query at word boundaries.
 * - 3: all query tokens (>= 2 chars) appear as exact whole words
 * - 2: all query tokens appear at word starts (exact prefix)
 * - 1: partial/stem match at word starts (e.g. 'რძე' matching 'რძის'/'რძიანი')
 * - 0: mid-word substring noise only (e.g. 'რძე' matching 'ბერძნული', 'მგრძნობიარე', 'პატარძეული', 'გრძელი')
 */
export function scoreQueryRelevance(name: string, query: string): 0 | 1 | 2 | 3 {
  const tokens = normalizeSearchText(query)
    .trim()
    .split(/\s+/)
    .filter((token) => token.length >= 2);

  if (tokens.length === 0) {
    return 2;
  }

  const haystack = normalizeSearchText(name);
  const tokenScores: Array<0 | 1 | 2 | 3> = tokens.map((token) => {
    if (matchesAtWordStart(haystack, token, true)) {
      return 3;
    }
    if (matchesAtWordStart(haystack, token, false)) {
      return 2;
    }
    const stem = georgianStem(token);
    if (stem !== token && stem.length >= 2 && matchesAtWordStart(haystack, stem, false)) {
      return 1;
    }
    return 0;
  });

  if (tokenScores.every((score) => score === 3)) {
    return 3;
  }
  if (tokenScores.every((score) => score >= 2)) {
    return 2;
  }
  if (
    tokenScores.every((score) => score >= 1) ||
    tokenScores.some((score) => score >= 2)
  ) {
    return 1;
  }
  return 0;
}

/**
 * Scores how well a dazoge.info product name matches a search query at word-start boundaries.
 * - 2: all query tokens (>= 2 chars) appear at word starts
 * - 1: at least one token appears at a word start
 * - 0: mid-word substring noise only (e.g. 'რძე' matching 'პატარძეული' or 'გრძელი')
 */
export function scoreDazogeRelevance(name: string, query: string): 0 | 1 | 2 {
  const tokens = normalizeSearchText(query)
    .trim()
    .split(/\s+/)
    .filter((token) => token.length >= 2);

  if (tokens.length === 0) {
    return 1;
  }

  const haystack = normalizeSearchText(name);
  let matchedAtBoundary = 0;

  for (const token of tokens) {
    if (matchesAtWordStart(haystack, token, false)) {
      matchedAtBoundary += 1;
    }
  }

  if (matchedAtBoundary === tokens.length) {
    return 2;
  }
  if (matchedAtBoundary > 0) {
    return 1;
  }
  return 0;
}

type UnitFamily = "measure" | "count";

function getUnitFamily(product: FormattedProduct): UnitFamily | null {
  const unit = product.unitPrice?.unit;
  if (!unit) return null;
  return unit === "1L" || unit === "100g" ? "measure" : "count";
}

function getComparableUnitPrice(product: FormattedProduct): number {
  const up = product.unitPrice;
  if (!up) {
    return product.cheapestStore?.price ?? Number.POSITIVE_INFINITY;
  }
  // Normalize 100g to 1kg (x10) so weight and volume (1L) are directly comparable.
  return up.unit === "100g" ? up.price * 10 : up.price;
}

function extractErrorMessage(reason: unknown): string {
  if (reason instanceof Error) {
    return reason.message.replace(/\s+/g, " ").trim().slice(0, 200);
  }
  return String(reason).slice(0, 200);
}

function rawOffersFromGamigeProduct(product: GamigeProduct): RawStoreOffer[] {
  const offers: RawStoreOffer[] = [];
  for (const [store, price] of Object.entries(product.prices ?? {})) {
    if (typeof price !== "number" || !Number.isFinite(price)) continue;
    const oldRaw = product.oldPrices?.[store];
    offers.push({
      store,
      price,
      oldPrice: typeof oldRaw === "number" && Number.isFinite(oldRaw) ? oldRaw : null,
      inStock: true,
      url: null,
      tradeInPrice: null,
    });
  }
  return offers;
}

function rawOffersFromGamigeCompare(
  compare: GamigeCompareResponse,
  urls: GamigeProductUrlEntry[],
): RawStoreOffer[] {
  const exactUrlMap = new Map<string, GamigeProductUrlEntry>();
  const lowerUrlMap = new Map<string, GamigeProductUrlEntry>();
  const canonicalUrlMap = new Map<string, GamigeProductUrlEntry>();

  for (const entry of urls) {
    exactUrlMap.set(entry.store, entry);
    lowerUrlMap.set(entry.store.trim().toLowerCase(), entry);
    canonicalUrlMap.set(canonicalizeStoreName(entry.store), entry);
  }

  return (compare.stores ?? []).map((entry) => {
    const canonical = canonicalizeStoreName(entry.store);
    const urlEntry =
      exactUrlMap.get(entry.store) ??
      lowerUrlMap.get(entry.store.trim().toLowerCase()) ??
      canonicalUrlMap.get(canonical);
    const oldRaw = entry.oldPrice ?? compare.product.oldPrices?.[entry.store] ?? null;

    return {
      store: entry.store,
      price: entry.price,
      oldPrice: typeof oldRaw === "number" && Number.isFinite(oldRaw) ? oldRaw : null,
      inStock: Boolean(entry.inStock),
      url: urlEntry?.url?.trim() ? urlEntry.url.trim() : null,
      tradeInPrice:
        typeof urlEntry?.trade_in_price === "number" &&
        Number.isFinite(urlEntry.trade_in_price)
          ? roundMoney(urlEntry.trade_in_price)
          : null,
    };
  });
}

function rawOfferFromDazogeSearchItem(item: DazogeSearchItem): RawStoreOffer {
  const price = tetriToGel(item.price);
  const oldPrice =
    typeof item.old_price === "number" && item.old_price > item.price
      ? tetriToGel(item.old_price)
      : null;

  return {
    store: item.store?.name ?? "Unknown",
    price,
    oldPrice,
    inStock: true,
    url: null,
    tradeInPrice: null,
  };
}

function rawOffersFromDazogeProduct(product: DazogeProductResponse): RawStoreOffer[] {
  return (product.prices ?? [])
    .filter((p) => typeof p.price === "number" && Number.isFinite(p.price))
    .map((p) => {
      const price = tetriToGel(p.price);
      const oldPrice =
        typeof p.old_price === "number" && p.old_price > p.price
          ? tetriToGel(p.old_price)
          : null;
      return {
        store: p.store_name,
        price,
        oldPrice,
        inStock: true,
        url: null,
        tradeInPrice: null,
      };
    });
}

function inferDazogeStoreType(storeName: string): string | null {
  const def = findStoreDefinition(storeName);
  return def ? def.sector : null;
}

function interleaveArrays<T>(a: T[], b: T[]): T[] {
  const out: T[] = [];
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (i < a.length) out.push(a[i]!);
    if (i < b.length) out.push(b[i]!);
  }
  return out;
}

function isNotFoundError(error: unknown): boolean {
  return error instanceof UpstreamApiError && error.status === 404;
}

export class PriceAggregatorService {
  readonly gamigeBaseUrl: string;
  readonly dazogeBaseUrl: string;
  private readonly gamigeClient: GamigeApiClient;
  private readonly dazogeClient: DazogeApiClient | null;

  constructor(
    gamigeClient: GamigeApiClient,
    dazogeClient: DazogeApiClient | null = null,
    options: PriceAggregatorOptions = {},
  ) {
    this.gamigeClient = gamigeClient;
    this.dazogeClient = dazogeClient;
    this.gamigeBaseUrl = (options.gamigeBaseUrl ?? gamigeClient.baseUrl).replace(
      /\/+$/,
      "",
    );
    this.dazogeBaseUrl = (
      options.dazogeBaseUrl ??
      dazogeClient?.baseUrl ??
      "https://dazoge.info"
    ).replace(/\/+$/, "");
  }

  private formatDazogeSearchItem(item: DazogeSearchItem): FormattedProduct | null {
    const rawId = extractDazogeProductId(item.href);
    if (!rawId) {
      return null;
    }

    const offer = rawOfferFromDazogeSearchItem(item);
    const size = item.volume?.trim() ? item.volume.trim() : null;
    const storeType = inferDazogeStoreType(item.store?.name ?? "");
    const quantity = parseProductQuantity({
      size,
      name: item.name,
      storeType,
    });
    const merged = mergeStorePrices([], [offer], quantity);
    const dazogeUrl = buildDazogeProductUrl(this.dazogeBaseUrl, item.href);
    const barcode = isStandardBarcode(rawId) ? rawId : null;

    return {
      id: makeDazogeCompositeId(rawId),
      name: item.name,
      size,
      category: null,
      storeType,
      barcode,
      url: dazogeUrl,
      urls: { dazoge: dazogeUrl },
      sources: ["dazoge"],
      image: item.image_url?.trim() ? item.image_url.trim() : null,
      priceTrend: null,
      cheapestStore: merged.bestPrice,
      highestPrice: merged.highestPrice,
      unitPrice: merged.bestPrice
        ? computeUnitPrice(merged.bestPrice.price, quantity)
        : null,
      storeSpread: null,
      bestDiscount: merged.bestDiscount,
      prices: merged.priceEntries,
    };
  }

  private formatDazogeProductAsFormattedProduct(
    rawId: string,
    dazogeProduct: DazogeProductResponse,
  ): FormattedProduct {
    const offers = rawOffersFromDazogeProduct(dazogeProduct);
    const size = dazogeProduct.volume?.trim() ? dazogeProduct.volume.trim() : null;
    const firstStoreName = dazogeProduct.prices[0]?.store_name ?? "";
    const storeType = firstStoreName ? inferDazogeStoreType(firstStoreName) : null;
    const quantity = parseProductQuantity({
      size,
      name: dazogeProduct.name,
      storeType,
    });
    const merged = mergeStorePrices([], offers, quantity);
    const dazogeUrl = buildDazogeProductUrl(this.dazogeBaseUrl, dazogeProduct.href);
    const barcode = isStandardBarcode(rawId) ? rawId : null;

    return {
      id: makeDazogeCompositeId(rawId),
      name: dazogeProduct.name,
      size,
      category: null,
      storeType,
      barcode,
      url: dazogeUrl,
      urls: { dazoge: dazogeUrl },
      sources: ["dazoge"],
      image: dazogeProduct.image_url?.trim() ? dazogeProduct.image_url.trim() : null,
      priceTrend: null,
      cheapestStore: merged.bestPrice,
      highestPrice: merged.highestPrice,
      unitPrice: merged.bestPrice
        ? computeUnitPrice(merged.bestPrice.price, quantity)
        : null,
      storeSpread: merged.storeSpread,
      bestDiscount: merged.bestDiscount,
      prices: merged.priceEntries,
    };
  }

  private buildMergedCompareResult(params: {
    gamigeCompare: GamigeCompareResponse | null;
    gamigeUrls: GamigeProductUrlEntry[];
    dazogeProduct: DazogeProductResponse | null;
    dazogeRawId: string | null;
    sourceStatus: SourceStatusMap;
    warnings: string[];
  }): FormattedCompareResult {
    const {
      gamigeCompare,
      gamigeUrls,
      dazogeProduct,
      dazogeRawId,
      sourceStatus,
      warnings,
    } = params;

    if (gamigeCompare && !dazogeProduct) {
      const base = formatCompareResult(gamigeCompare, gamigeUrls, this.gamigeBaseUrl);
      return {
        ...base,
        sourceStatus,
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    }

    const firstDazogeStore = dazogeProduct?.prices[0]?.store_name ?? "";
    const productName = gamigeCompare?.product.name ?? dazogeProduct?.name ?? "";
    const productSize =
      gamigeCompare?.product.size?.trim() ||
      dazogeProduct?.volume?.trim() ||
      null;
    const productStoreType =
      gamigeCompare?.product.storeType?.trim() ||
      (firstDazogeStore ? inferDazogeStoreType(firstDazogeStore) : null);

    const quantity = parseProductQuantity({
      size: productSize,
      name: productName,
      storeType: productStoreType,
    });

    const gamigeOffers = gamigeCompare
      ? rawOffersFromGamigeCompare(gamigeCompare, gamigeUrls)
      : [];
    const dazogeOffers = dazogeProduct ? rawOffersFromDazogeProduct(dazogeProduct) : [];
    const merged = mergeStorePrices(gamigeOffers, dazogeOffers, quantity);

    const urls: ProductUrls = {};
    const sources: DataSource[] = [];

    if (gamigeCompare) {
      const formattedBase = formatCompareResult(
        gamigeCompare,
        gamigeUrls,
        this.gamigeBaseUrl,
      );
      urls.gamige = formattedBase.product.url;
      sources.push("gamige");
    }
    if (dazogeProduct) {
      urls.dazoge = buildDazogeProductUrl(this.dazogeBaseUrl, dazogeProduct.href);
      sources.push("dazoge");
    }

    const primaryUrl = urls.gamige ?? urls.dazoge ?? this.gamigeBaseUrl;
    const barcode =
      gamigeCompare?.product.barcode?.trim() ||
      (dazogeRawId && isStandardBarcode(dazogeRawId) ? dazogeRawId : null);

    const id = gamigeCompare
      ? String(gamigeCompare.product.id)
      : makeDazogeCompositeId(dazogeRawId ?? "");

    const result: FormattedCompareResult = {
      product: {
        id,
        name: productName,
        size: productSize,
        category: gamigeCompare?.product.category?.trim() || null,
        storeType: productStoreType,
        barcode,
        url: primaryUrl,
        urls,
        sources,
        image:
          gamigeCompare?.product.image?.trim() ||
          dazogeProduct?.image_url?.trim() ||
          null,
        priceTrend: gamigeCompare?.product.priceTrend?.trim() || null,
      },
      currency: "GEL",
      bestPrice: merged.bestPrice,
      unitPrice: merged.bestPrice
        ? computeUnitPrice(merged.bestPrice.price, quantity)
        : null,
      priceSpread: merged.comparePriceSpread,
      priceConflicts: merged.priceConflicts,
      stores: merged.stores,
      sourceStatus,
    };

    if (warnings.length > 0) {
      result.warnings = warnings;
    }

    return result;
  }

  async searchProducts(params: AggregatedSearchParams): Promise<AggregatedSearchResult> {
    const lang: GamigeLang = params.lang ?? "ka";
    const sort: AggregatedSearchSort = params.sort ?? "popular";
    const limit = params.limit ?? 20;
    const page = params.page ?? 1;
    const trimmedQuery = params.q?.trim() || undefined;
    const storeType = params.storeType?.trim() || undefined;
    const category = params.category?.trim() || undefined;
    const storeRaw = params.store?.trim() || undefined;
    const allStores = params.allStores === true;

    const resolvedStore = storeRaw ? resolveStoreQuery(storeRaw) : null;

    // Smart routing: decide which upstreams can answer this query.
    let shouldQueryGamige = isGamigeSectorSupported(storeType);
    if (resolvedStore && !resolvedStore.gamigeStore) {
      shouldQueryGamige = false;
    }

    let shouldQueryDazoge =
      this.dazogeClient !== null &&
      Boolean(trimmedQuery) &&
      !category &&
      isDazogeSectorSupported(storeType);
    if (resolvedStore && !resolvedStore.dazogeSlug) {
      shouldQueryDazoge = false;
    }

    const upstreamGamigeSort: GamigeSort = sort === "unit_price_asc" ? "price_asc" : sort;
    const shouldOverfetchGamige =
      shouldQueryGamige &&
      (Boolean(trimmedQuery) || sort === "unit_price_asc") &&
      page * limit <= GAMIGE_OVERFETCH_LIMIT;
    const shouldOverfetchDazoge =
      shouldQueryDazoge && sort !== "popular" && page * limit <= DAZOGE_OVERFETCH_MAX_ITEMS;

    const queryVariants = trimmedQuery ? expandDecimalQueryVariants(trimmedQuery) : [];
    const gamigeFetchLimit = shouldOverfetchGamige
      ? Math.max(limit, GAMIGE_OVERFETCH_LIMIT)
      : limit;
    const gamigeFetchPage = shouldOverfetchGamige ? 1 : page;
    const dazogeFetchPage = shouldOverfetchDazoge ? 1 : page;

    const sourceStatus: SourceStatusMap = {
      gamige: shouldQueryGamige ? "ok" : "skipped",
      dazoge: shouldQueryDazoge ? "ok" : "skipped",
    };
    const warnings: string[] = [];
    const hints: string[] = [];

    const gamigeTasks = shouldQueryGamige
      ? (queryVariants.length > 0 ? queryVariants : [undefined]).map((variant) =>
          this.gamigeClient.search({
            q: variant,
            storeType,
            category,
            store: resolvedStore?.gamigeStore ?? undefined,
            sort: upstreamGamigeSort,
            allStores: allStores ? true : undefined,
            limit: gamigeFetchLimit,
            page: gamigeFetchPage,
            lang,
          }),
        )
      : [];

    const dazogeTasks =
      shouldQueryDazoge && this.dazogeClient && queryVariants.length > 0
        ? queryVariants.map((variant) =>
            this.dazogeClient!.search({
              q: variant,
              page: dazogeFetchPage,
              store: resolvedStore?.dazogeSlug ?? undefined,
            }),
          )
        : [];

    const [gamigeSettledList, dazogeSettledList] = await Promise.all([
      Promise.allSettled(gamigeTasks),
      Promise.allSettled(dazogeTasks),
    ]);

    let gamigeItems: GamigeProduct[] = [];
    const seenGamigeIds = new Set<string>();
    let gamigeTotal = 0;
    let gamigeHasMore = false;
    let firstError: unknown = null;

    if (shouldQueryGamige) {
      let gamigeSucceeded = 0;
      let gamigeFirstError: unknown = null;
      let maxGamigeTotal = 0;

      for (const settled of gamigeSettledList) {
        if (settled.status === "fulfilled" && settled.value) {
          gamigeSucceeded += 1;
          const respResults = settled.value.results ?? [];
          for (const item of respResults) {
            const key = String(item.id);
            if (!seenGamigeIds.has(key)) {
              seenGamigeIds.add(key);
              gamigeItems.push(item);
            }
          }
          const respTotal = settled.value.total ?? respResults.length;
          if (respTotal > maxGamigeTotal) {
            maxGamigeTotal = respTotal;
          }
          const gPage = settled.value.page ?? gamigeFetchPage;
          const gLimit = settled.value.limit ?? gamigeFetchLimit;
          if (gPage * gLimit < respTotal) {
            gamigeHasMore = true;
          }
        } else if (settled.status === "rejected") {
          gamigeFirstError = gamigeFirstError ?? settled.reason;
        }
      }

      if (gamigeSucceeded > 0) {
        gamigeTotal = Math.max(maxGamigeTotal, gamigeItems.length);
      } else {
        sourceStatus.gamige = "error";
        firstError = firstError ?? gamigeFirstError;
        warnings.push(
          `gamige.com search failed: ${extractErrorMessage(gamigeFirstError)}`,
        );
      }
    }

    let dazogeItems: DazogeSearchItem[] = [];
    const seenDazogeKeys = new Set<string>();
    let dazogeHasMore = false;

    if (shouldQueryDazoge) {
      let dazogeSucceeded = 0;
      let dazogeFirstError: unknown = null;

      for (const settled of dazogeSettledList) {
        if (settled.status === "fulfilled" && settled.value) {
          dazogeSucceeded += 1;
          for (const item of settled.value.items ?? []) {
            const key = extractDazogeProductId(item.href) ?? item.href;
            if (!seenDazogeKeys.has(key)) {
              seenDazogeKeys.add(key);
              dazogeItems.push(item);
            }
          }
          if (settled.value.hasMore) {
            dazogeHasMore = true;
          }
        } else if (settled.status === "rejected") {
          dazogeFirstError = dazogeFirstError ?? settled.reason;
        }
      }

      if (dazogeSucceeded === 0) {
        sourceStatus.dazoge = "error";
        firstError = firstError ?? dazogeFirstError;
        warnings.push(
          `dazoge.info search failed: ${extractErrorMessage(dazogeFirstError)}`,
        );
      }
    }

    const queriedCount = (shouldQueryGamige ? 1 : 0) + (shouldQueryDazoge ? 1 : 0);
    const failedCount =
      (sourceStatus.gamige === "error" ? 1 : 0) +
      (sourceStatus.dazoge === "error" ? 1 : 0);

    if (queriedCount > 0 && failedCount === queriedCount) {
      throw firstError ?? new Error("All upstream product search sources failed");
    }

    // Batched multi-page over-fetch for dazoge.info (API has no sort or limit parameter).
    if (
      shouldOverfetchDazoge &&
      this.dazogeClient &&
      sourceStatus.dazoge === "ok" &&
      dazogeHasMore &&
      queryVariants.length === 1
    ) {
      const dazogeQuery = queryVariants[0]!;
      const fetchDazogeBatch = async (
        pages: readonly number[],
      ): Promise<{ hasMore: boolean; lastHadItems: boolean }> => {
        const settledBatch = await Promise.allSettled(
          pages.map((p) =>
            this.dazogeClient!.search({
              q: dazogeQuery,
              page: p,
              store: resolvedStore?.dazogeSlug ?? undefined,
            }),
          ),
        );
        let lastFulfilledHasMore = false;
        let lastFulfilledHadItems = false;
        for (const settled of settledBatch) {
          if (settled.status === "fulfilled" && settled.value) {
            const items = settled.value.items ?? [];
            for (const item of items) {
              const key = extractDazogeProductId(item.href) ?? item.href;
              if (!seenDazogeKeys.has(key)) {
                seenDazogeKeys.add(key);
                dazogeItems.push(item);
              }
            }
            lastFulfilledHasMore = Boolean(settled.value.hasMore);
            lastFulfilledHadItems = items.length > 0;
          }
        }
        return { hasMore: lastFulfilledHasMore, lastHadItems: lastFulfilledHadItems };
      };

      const batch1 = await fetchDazogeBatch(DAZOGE_OVERFETCH_BATCH1_PAGES);
      dazogeHasMore = batch1.hasMore && batch1.lastHadItems;

      if (
        dazogeHasMore &&
        (sort === "price_asc" || sort === "unit_price_asc") &&
        !storeRaw
      ) {
        const batch2 = await fetchDazogeBatch(DAZOGE_OVERFETCH_BATCH2_PAGES);
        dazogeHasMore = batch2.hasMore && batch2.lastHadItems;

        // Nikora uses barcode-less synthetic IDs (`nikora_NKR...`) on dazoge.info, so
        // broad queries (>240 items) push Nikora items past page 10. Supplement page 1
        // scoped to `store: "nikora"` so Nikora deals are included in global cheapest sorts.
        if (
          dazogeHasMore &&
          (!storeType || storeType.toLowerCase() === "grocery")
        ) {
          try {
            const nikoraResp = await this.dazogeClient.search({
              q: dazogeQuery,
              page: 1,
              store: "nikora",
            });
            for (const item of nikoraResp.items ?? []) {
              const key = extractDazogeProductId(item.href) ?? item.href;
              if (!seenDazogeKeys.has(key)) {
                seenDazogeKeys.add(key);
                dazogeItems.push(item);
              }
            }
          } catch {
            // Non-fatal: keep already fetched results.
          }
        }
      }
    }

    // Filter dazoge items by sector when storeType is specified (API ignores type param).
    if (storeType && dazogeItems.length > 0) {
      const targetSector = storeType.toLowerCase();
      dazogeItems = dazogeItems.filter((item) => {
        const def = findStoreDefinition(item.store?.name ?? "");
        return def?.sector === targetSector;
      });
    }

    // Score both gamige and dazoge items for word-boundary relevance to suppress substring noise.
    const scoredGamige = gamigeItems.map((item) => ({
      item,
      score: trimmedQuery ? scoreQueryRelevance(item.name, trimmedQuery) : (2 as const),
    }));

    const queryHasGeorgian = trimmedQuery ? /[ა-ჰ]/.test(trimmedQuery) : false;
    let applyGamigeRelevance = Boolean(trimmedQuery);
    if (trimmedQuery && !queryHasGeorgian && scoredGamige.length > 0) {
      const matchCount = scoredGamige.filter((entry) => entry.score >= 1).length;
      if (matchCount / scoredGamige.length < 0.3) {
        // Cross-script query (e.g. English 'milk' translated to Georgian results by gamige.com).
        applyGamigeRelevance = false;
      }
    }

    // Adaptive page-2 fetch for Gamige when page 1 of a noisy sort has fewer exact matches than limit.
    if (
      shouldQueryGamige &&
      sourceStatus.gamige === "ok" &&
      shouldOverfetchGamige &&
      gamigeHasMore &&
      queryVariants.length <= 1 &&
      applyGamigeRelevance &&
      (sort === "price_asc" || sort === "unit_price_asc") &&
      scoredGamige.filter((entry) => entry.score >= 2).length < limit
    ) {
      try {
        const page2 = await this.gamigeClient.search({
          q: trimmedQuery,
          storeType,
          category,
          store: resolvedStore?.gamigeStore ?? undefined,
          sort: upstreamGamigeSort,
          allStores: allStores ? true : undefined,
          limit: gamigeFetchLimit,
          page: 2,
          lang,
        });
        const p2Results = page2.results ?? [];
        for (const item of p2Results) {
          const key = String(item.id);
          if (!seenGamigeIds.has(key)) {
            seenGamigeIds.add(key);
            gamigeItems.push(item);
            scoredGamige.push({
              item,
              score: trimmedQuery
                ? scoreQueryRelevance(item.name, trimmedQuery)
                : (2 as const),
            });
          }
        }
        const p2Limit = page2.limit ?? gamigeFetchLimit;
        const p2Total = page2.total ?? gamigeTotal;
        gamigeTotal = Math.max(p2Total, gamigeItems.length);
        gamigeHasMore = 2 * p2Limit < p2Total;
      } catch {
        // Non-fatal: keep page 1 results.
      }
    }

    const scoredDazoge = dazogeItems.map((item) => ({
      item,
      score: trimmedQuery ? scoreQueryRelevance(item.name, trimmedQuery) : (2 as const),
    }));

    const hasRelevantAnywhere =
      (applyGamigeRelevance && scoredGamige.some((entry) => entry.score >= 1)) ||
      scoredDazoge.some((entry) => entry.score >= 1);

    const filteredGamige =
      applyGamigeRelevance && hasRelevantAnywhere
        ? scoredGamige.filter((entry) => entry.score >= 1)
        : scoredGamige;

    const filteredDazoge = hasRelevantAnywhere
      ? scoredDazoge.filter((entry) => entry.score >= 1)
      : scoredDazoge;

    filteredDazoge.sort((a, b) => b.score - a.score);

    // Format gamige products and index those that carry a standard EAN/UPC barcode.
    const activeGamigeItems = filteredGamige.map((entry) => entry.item);
    const gamigeFormatted = activeGamigeItems.map((item) =>
      formatProduct(item, this.gamigeBaseUrl),
    );
    const scoreMap = new Map<FormattedProduct, 0 | 1 | 2 | 3>();
    for (let i = 0; i < gamigeFormatted.length; i += 1) {
      scoreMap.set(gamigeFormatted[i]!, filteredGamige[i]!.score);
    }

    const gamigeIndexByBarcode = new Map<string, number>();

    for (let i = 0; i < activeGamigeItems.length; i += 1) {
      const raw = activeGamigeItems[i]!;
      const barcode = raw.barcode?.trim();
      if (barcode && isStandardBarcode(barcode) && !gamigeIndexByBarcode.has(barcode)) {
        gamigeIndexByBarcode.set(barcode, i);
      }
    }

    const dazogeStandalone: FormattedProduct[] = [];
    const mergedIndices = new Set<number>();

    for (const { item, score: dazogeScore } of filteredDazoge) {
      const rawId = extractDazogeProductId(item.href);
      if (!rawId) continue;

      if (isStandardBarcode(rawId) && gamigeIndexByBarcode.has(rawId)) {
        const idx = gamigeIndexByBarcode.get(rawId)!;
        const rawGamige = activeGamigeItems[idx]!;
        const existingFormatted = gamigeFormatted[idx]!;
        const existingScore = scoreMap.get(existingFormatted) ?? 0;

        const gamigeOffers = rawOffersFromGamigeProduct(rawGamige);
        const dazogeOffer = rawOfferFromDazogeSearchItem(item);
        const mergedSize = existingFormatted.size ?? (item.volume?.trim() || null);
        const quantity = parseProductQuantity({
          size: mergedSize,
          name: existingFormatted.name || item.name,
          storeType: existingFormatted.storeType,
        });
        const merged = mergeStorePrices(gamigeOffers, [dazogeOffer], quantity);
        const dazogeUrl = buildDazogeProductUrl(this.dazogeBaseUrl, item.href);

        const updatedFormatted: FormattedProduct = {
          ...existingFormatted,
          size: mergedSize,
          urls: { ...existingFormatted.urls, dazoge: dazogeUrl },
          sources: existingFormatted.sources.includes("dazoge")
            ? existingFormatted.sources
            : [...existingFormatted.sources, "dazoge"],
          cheapestStore: merged.bestPrice,
          highestPrice: merged.highestPrice,
          unitPrice: merged.bestPrice
            ? computeUnitPrice(merged.bestPrice.price, quantity)
            : null,
          storeSpread: merged.storeSpread,
          bestDiscount: merged.bestDiscount,
          prices: merged.priceEntries,
          ...(merged.priceConflicts.length > 0
            ? { priceConflicts: merged.priceConflicts }
            : {}),
        };
        gamigeFormatted[idx] = updatedFormatted;
        scoreMap.set(
          updatedFormatted,
          Math.max(existingScore, dazogeScore) as 0 | 1 | 2 | 3,
        );
        mergedIndices.add(idx);
      } else {
        const standalone = this.formatDazogeSearchItem(item);
        if (standalone) {
          dazogeStandalone.push(standalone);
          scoreMap.set(standalone, dazogeScore);
        }
      }
    }

    let combined: FormattedProduct[];
    if (sort === "popular") {
      // Multi-source matched items first, then interleave remaining gamige and dazoge.
      const matched = gamigeFormatted.filter((_, idx) => mergedIndices.has(idx));
      const gamigeOnly = gamigeFormatted.filter((_, idx) => !mergedIndices.has(idx));
      combined = [...matched, ...interleaveArrays(gamigeOnly, dazogeStandalone)];
    } else {
      combined = [...gamigeFormatted, ...dazogeStandalone];
    }

    if (allStores) {
      combined = combined.filter(
        (item) => new Set(item.prices.map((p) => p.store)).size >= 2,
      );
    }

    const applyRelevanceTiering = Boolean(trimmedQuery) && applyGamigeRelevance;
    const relevanceTier = (item: FormattedProduct): 0 | 1 | 2 | 3 =>
      scoreMap.get(item) ?? 0;

    if (sort === "price_asc") {
      combined.sort((a, b) => {
        if (applyRelevanceTiering) {
          const tierDiff = relevanceTier(b) - relevanceTier(a);
          if (tierDiff !== 0) return tierDiff;
        }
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
      const dominantFamily: UnitFamily | null =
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
        const fDiff = familyRank(a) - familyRank(b);
        if (fDiff !== 0) return fDiff;
        const unitDiff = getComparableUnitPrice(a) - getComparableUnitPrice(b);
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

    const activeSources: DataSource[] = [];
    if (sourceStatus.gamige === "ok") activeSources.push("gamige");
    if (sourceStatus.dazoge === "ok") activeSources.push("dazoge");

    const shouldSliceByOffset = shouldOverfetchGamige || shouldOverfetchDazoge;
    const offset = shouldSliceByOffset ? (page - 1) * limit : 0;
    const sliced = shouldSliceByOffset
      ? combined.slice(offset, offset + limit)
      : combined.slice(0, limit);
    const total = Math.max(gamigeTotal + dazogeStandalone.length, combined.length);
    const hasMore = shouldSliceByOffset
      ? gamigeHasMore || dazogeHasMore || combined.length > offset + limit
      : gamigeHasMore || dazogeHasMore || combined.length > limit;

    if (sort === "popular" && hasMore) {
      hints.push(
        "Results are sorted by popularity (multi-store products first), which can hide cheaper single-store or budget options among the remaining results. Re-query with sort='unit_price_asc' (cheapest per 1L/1kg/1pc) or sort='price_asc' (lowest pack price) to find the cheapest prices.",
      );
    }
    if (
      Boolean(category) &&
      this.dazogeClient !== null &&
      isDazogeSectorSupported(storeType) &&
      (!resolvedStore || Boolean(resolvedStore.dazogeSlug))
    ) {
      hints.push(
        "Category filtering is supported on gamige.com only, so dazoge.info-exclusive chains (e.g. ლიბრე, ჯიბე, ზღაპარი, გვირილა) were skipped. Run an additional search without 'category' (or filtered by 'store') if you need coverage of those chains.",
      );
    }

    return {
      query: trimmedQuery ?? null,
      filters: {
        storeType: storeType ?? null,
        category: category ?? null,
        store: storeRaw ?? null,
        canonicalStore: resolvedStore?.canonicalName ?? null,
        sort,
        allStores,
        lang,
      },
      currency: "GEL",
      sources: activeSources,
      sourceStatus,
      warnings,
      hints,
      pagination: {
        page,
        limit,
        total,
        hasMore,
      },
      results: sliced,
    };
  }

  async compareProductPrices(
    productId: string,
    lang: GamigeLang = "ka",
  ): Promise<FormattedCompareResult> {
    const parsed = parseCompositeProductId(productId);
    const sourceStatus: SourceStatusMap = {
      gamige: "skipped",
      dazoge: "skipped",
    };
    const warnings: string[] = [];

    if (parsed.source === "dazoge") {
      if (!this.dazogeClient) {
        throw new Error(
          `Product '${productId}' is hosted on dazoge.info, which is currently disabled.`,
        );
      }

      sourceStatus.dazoge = "ok";
      const barcodeLookup = isStandardBarcode(parsed.rawId);
      if (barcodeLookup) {
        sourceStatus.gamige = "ok";
      }

      const [dazogeSettled, gamigeLookupSettled] = await Promise.allSettled([
        this.dazogeClient.getProduct(parsed.rawId),
        barcodeLookup
          ? this.gamigeClient.lookupBarcode(parsed.rawId)
          : Promise.resolve({ product: null }),
      ]);

      let dazogeProduct: DazogeProductResponse | null = null;
      if (dazogeSettled.status === "fulfilled") {
        dazogeProduct = dazogeSettled.value;
      } else {
        sourceStatus.dazoge = "error";
        warnings.push(
          `dazoge.info lookup failed: ${extractErrorMessage(dazogeSettled.reason)}`,
        );
      }

      let gamigeCompare: GamigeCompareResponse | null = null;
      let gamigeUrls: GamigeProductUrlEntry[] = [];

      if (barcodeLookup) {
        if (gamigeLookupSettled.status === "fulfilled") {
          const foundGamige = gamigeLookupSettled.value.product;
          if (foundGamige) {
            try {
              const [cmp, urls] = await Promise.all([
                this.gamigeClient.compareProduct(foundGamige.id, lang),
                this.gamigeClient.getProductUrlsSafe(foundGamige.id),
              ]);
              gamigeCompare = cmp;
              gamigeUrls = urls;
            } catch (err) {
              sourceStatus.gamige = "error";
              warnings.push(
                `gamige.com compare failed: ${extractErrorMessage(err)}`,
              );
            }
          }
        } else {
          sourceStatus.gamige = "error";
          warnings.push(
            `gamige.com barcode lookup failed: ${extractErrorMessage(gamigeLookupSettled.reason)}`,
          );
        }
      }

      if (!dazogeProduct && !gamigeCompare) {
        if (
          dazogeSettled.status === "rejected" &&
          (!barcodeLookup || gamigeLookupSettled.status === "rejected")
        ) {
          throw dazogeSettled.reason;
        }
        throw new Error(`Product '${productId}' was not found on dazoge.info or gamige.com.`);
      }

      return this.buildMergedCompareResult({
        gamigeCompare,
        gamigeUrls,
        dazogeProduct,
        dazogeRawId: dazogeProduct ? parsed.rawId : null,
        sourceStatus,
        warnings,
      });
    }

    // Gamige product ID (or bare numeric barcode)
    sourceStatus.gamige = "ok";
    let gamigeCompare: GamigeCompareResponse | null = null;
    let gamigeUrls: GamigeProductUrlEntry[] = [];
    let gamigeError: unknown = null;

    try {
      const [cmp, urls] = await Promise.all([
        this.gamigeClient.compareProduct(parsed.rawId, lang),
        this.gamigeClient.getProductUrlsSafe(parsed.rawId),
      ]);
      gamigeCompare = cmp;
      gamigeUrls = urls;
    } catch (err) {
      gamigeError = err;
      if (isNotFoundError(err) && isStandardBarcode(parsed.rawId) && this.dazogeClient) {
        sourceStatus.gamige = "ok";
      } else {
        sourceStatus.gamige = "error";
        warnings.push(`gamige.com compare failed: ${extractErrorMessage(err)}`);
      }
    }

    const barcodeToQuery =
      gamigeCompare?.product.barcode?.trim() ||
      (isStandardBarcode(parsed.rawId) ? parsed.rawId : null);

    let dazogeProduct: DazogeProductResponse | null = null;
    if (this.dazogeClient && barcodeToQuery && isStandardBarcode(barcodeToQuery)) {
      sourceStatus.dazoge = "ok";
      try {
        dazogeProduct = await this.dazogeClient.getProduct(barcodeToQuery);
      } catch (err) {
        sourceStatus.dazoge = "error";
        warnings.push(`dazoge.info lookup failed: ${extractErrorMessage(err)}`);
      }
    }

    if (!gamigeCompare && !dazogeProduct) {
      if (gamigeError) {
        throw gamigeError;
      }
      throw new Error(`Product '${productId}' was not found.`);
    }

    return this.buildMergedCompareResult({
      gamigeCompare,
      gamigeUrls,
      dazogeProduct,
      dazogeRawId: dazogeProduct ? barcodeToQuery : null,
      sourceStatus,
      warnings,
    });
  }

  async lookupBarcode(
    barcode: string,
    options: { includeNutrition?: boolean; lang?: GamigeLang } = {},
  ): Promise<AggregatedBarcodeResult> {
    const trimmed = barcode.trim();
    const lang: GamigeLang = options.lang ?? "ka";
    const includeNutrition = options.includeNutrition === true;

    const shouldQueryDazoge = this.dazogeClient !== null;
    const sourceStatus: SourceStatusMap = {
      gamige: "ok",
      dazoge: shouldQueryDazoge ? "ok" : "skipped",
    };
    const warnings: string[] = [];

    const [gamigeSettled, dazogeSettled] = await Promise.allSettled([
      this.gamigeClient.lookupBarcode(trimmed),
      shouldQueryDazoge && this.dazogeClient
        ? this.dazogeClient.getProduct(trimmed)
        : Promise.resolve(null),
    ]);

    let gamigeProduct: GamigeProduct | null = null;
    if (gamigeSettled.status === "fulfilled") {
      gamigeProduct = gamigeSettled.value.product ?? null;
    } else {
      sourceStatus.gamige = "error";
      warnings.push(
        `gamige.com barcode lookup failed: ${extractErrorMessage(gamigeSettled.reason)}`,
      );
    }

    let dazogeProduct: DazogeProductResponse | null = null;
    if (shouldQueryDazoge) {
      if (dazogeSettled.status === "fulfilled") {
        dazogeProduct = dazogeSettled.value;
      } else {
        sourceStatus.dazoge = "error";
        warnings.push(
          `dazoge.info barcode lookup failed: ${extractErrorMessage(dazogeSettled.reason)}`,
        );
      }
    }

    if (
      sourceStatus.gamige === "error" &&
      (!shouldQueryDazoge || sourceStatus.dazoge === "error")
    ) {
      throw (
        (gamigeSettled.status === "rejected" ? gamigeSettled.reason : null) ??
        (dazogeSettled.status === "rejected" ? dazogeSettled.reason : null) ??
        new Error(`Barcode lookup failed for '${trimmed}'`)
      );
    }

    if (!gamigeProduct && !dazogeProduct) {
      return {
        found: false,
        barcode: trimmed,
        currency: "GEL",
        sources: [],
        sourceStatus,
        warnings,
        product: null,
        comparison: null,
        nutrition: null,
      };
    }

    let gamigeCompare: GamigeCompareResponse | null = null;
    let gamigeUrls: GamigeProductUrlEntry[] = [];

    if (gamigeProduct) {
      try {
        const [cmp, urls] = await Promise.all([
          this.gamigeClient.compareProduct(gamigeProduct.id, lang),
          this.gamigeClient.getProductUrlsSafe(gamigeProduct.id),
        ]);
        gamigeCompare = cmp;
        gamigeUrls = urls;
      } catch (err) {
        warnings.push(`gamige.com compare failed: ${extractErrorMessage(err)}`);
      }
    }

    const comparison =
      gamigeCompare || dazogeProduct
        ? this.buildMergedCompareResult({
            gamigeCompare,
            gamigeUrls,
            dazogeProduct,
            dazogeRawId: dazogeProduct ? trimmed : null,
            sourceStatus,
            warnings,
          })
        : null;

    let formattedProduct: FormattedProduct;
    if (gamigeProduct) {
      const base = formatProduct(gamigeProduct, this.gamigeBaseUrl);
      if (dazogeProduct) {
        const gamigeOffers = gamigeCompare
          ? rawOffersFromGamigeCompare(gamigeCompare, gamigeUrls)
          : rawOffersFromGamigeProduct(gamigeProduct);
        const dazogeOffers = rawOffersFromDazogeProduct(dazogeProduct);
        const mergedSize = base.size ?? (dazogeProduct.volume?.trim() || null);
        const quantity = parseProductQuantity({
          size: mergedSize,
          name: base.name || dazogeProduct.name,
          storeType: base.storeType,
        });
        const merged = mergeStorePrices(gamigeOffers, dazogeOffers, quantity);
        const dazogeUrl = buildDazogeProductUrl(this.dazogeBaseUrl, dazogeProduct.href);

        formattedProduct = {
          ...base,
          size: mergedSize,
          urls: { ...base.urls, dazoge: dazogeUrl },
          sources: ["gamige", "dazoge"],
          cheapestStore: merged.bestPrice,
          highestPrice: merged.highestPrice,
          unitPrice: merged.bestPrice
            ? computeUnitPrice(merged.bestPrice.price, quantity)
            : null,
          storeSpread: merged.storeSpread,
          bestDiscount: merged.bestDiscount,
          prices: merged.priceEntries,
          ...(merged.priceConflicts.length > 0
            ? { priceConflicts: merged.priceConflicts }
            : {}),
        };
      } else {
        formattedProduct = base;
      }
    } else {
      formattedProduct = this.formatDazogeProductAsFormattedProduct(trimmed, dazogeProduct!);
    }

    let nutrition: NormalizedNutritionAnalysis | null = null;
    if (includeNutrition) {
      nutrition = await this.gamigeClient.getProductAnalysis(trimmed);
      if (!nutrition.found && formattedProduct.name.trim() !== "") {
        const byName = await this.gamigeClient.getAnalysisByName(formattedProduct.name);
        if (byName.found) {
          nutrition = byName;
        }
      }
    }

    const activeSources: DataSource[] = [];
    if (gamigeProduct) activeSources.push("gamige");
    if (dazogeProduct) activeSources.push("dazoge");

    return {
      found: true,
      barcode: trimmed,
      currency: "GEL",
      sources: activeSources,
      sourceStatus,
      warnings,
      product: formattedProduct,
      comparison,
      nutrition,
    };
  }
}
