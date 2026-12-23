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
  findStoreByDazogeSlug,
  findStoreDefinition,
  isDazogeSectorSupported,
  isGamigeSectorSupported,
  normalizeStoreKey,
  resolveStoreQuery,
  type DataSource,
} from "./store-registry.js";
import {
  computeExactComparableUnitPrice,
  computeUnitPrice,
  isSuspectedWholesalePerKgPricing,
  parseProductQuantity,
  type ParsedQuantity,
  type UnitPriceContext,
} from "./unit-price.js";
import type {
  AggregatedBarcodeResult,
  BestDiscount,
  CheapestByStoreEntry,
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

export type { AggregatedBarcodeResult };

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
  exclude?: string[];
  altQueries?: string[];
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
    exclude?: string[];
    altQueries?: string[];
  };
  currency: "GEL";
  sources: DataSource[];
  sourceStatus: SourceStatusMap;
  warnings: string[];
  hints: string[];
  excludedCount: number;
  cheapestByStore: CheapestByStoreEntry[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    hasMore: boolean;
  };
  results: FormattedProduct[];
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
  unitContext?: UnitPriceContext,
): MergedStoreOffersResult {
  const gamigeByStore = new Map<string, RawStoreOffer>();
  for (const offer of gamigeOffers) {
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
    const existing = gamigeByStore.get(store);
    const incomingBetter =
      !existing ||
      (normalized.inStock !== existing.inStock
        ? normalized.inStock
        : normalized.price < existing.price);
    if (incomingBetter) {
      gamigeByStore.set(store, {
        ...normalized,
        url: normalized.url ?? existing?.url ?? null,
        tradeInPrice: normalized.tradeInPrice ?? existing?.tradeInPrice ?? null,
        oldPrice:
          normalized.oldPrice ?? validOldPrice(normalized.price, existing?.oldPrice),
      });
    } else if (existing) {
      gamigeByStore.set(store, {
        ...existing,
        url: existing.url ?? normalized.url ?? null,
        tradeInPrice: existing.tradeInPrice ?? normalized.tradeInPrice ?? null,
        oldPrice:
          existing.oldPrice ?? validOldPrice(existing.price, normalized.oldPrice),
      });
    }
  }

  const dazogeByStore = new Map<string, RawStoreOffer>();
  for (const offer of dazogeOffers) {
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
    const existing = dazogeByStore.get(store);
    const incomingBetter =
      !existing ||
      (normalized.inStock !== existing.inStock
        ? normalized.inStock
        : normalized.price < existing.price);
    if (incomingBetter) {
      dazogeByStore.set(store, {
        ...normalized,
        url: normalized.url ?? existing?.url ?? null,
        tradeInPrice: normalized.tradeInPrice ?? existing?.tradeInPrice ?? null,
        oldPrice:
          normalized.oldPrice ?? validOldPrice(normalized.price, existing?.oldPrice),
      });
    } else if (existing) {
      dazogeByStore.set(store, {
        ...existing,
        url: existing.url ?? normalized.url ?? null,
        tradeInPrice: existing.tradeInPrice ?? normalized.tradeInPrice ?? null,
        oldPrice:
          existing.oldPrice ?? validOldPrice(existing.price, normalized.oldPrice),
      });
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

const GAMIGE_OVERFETCH_LIMIT = 200;
const GAMIGE_POPULAR_OVERFETCH_LIMIT = 100;
const DAZOGE_OVERFETCH_BATCH1_PAGES = [2, 3, 4, 5] as const;
const DAZOGE_FALLBACK_EXTRA_PAGES = [6, 7, 8] as const;
const DAZOGE_OVERFETCH_MAX_ITEMS = 240;
const DAZOGE_PRIORITY_GROCERY_SLUGS = [
  "libre",
  "jibe",
  "nikora",
  "zgapari",
  "gvirila",
  "nazilbe",
  "alubali",
  "fresco",
] as const;
const DAZOGE_PRIORITY_ALCOHOL_SLUGS = ["8000vintages", "alcorium"] as const;
const DAZOGE_MAX_SUPPLEMENT_STORES = 6;
const DAZOGE_MAX_SUPPLEMENT_STORES_MULTI_QUERY = 4;
const DAZOGE_MAX_SUPPLEMENT_REQUESTS = 6;
const DAZOGE_SUPPLEMENT_CONCURRENCY = 3;
const MAX_ALT_QUERIES = 2;
const MAX_EXCLUDE_TERMS = 15;

const GEORGIAN_SYNCOPATING_STEMS: Readonly<Record<string, string>> = {
  შაქარი: "შაქრ",
  ქათამი: "ქათმ",
  წყალი: "წყლ",
  პომიდორი: "პომიდვრ",
  ნიორი: "ნივრ",
  მარცვალი: "მარცვლ",
  მაწონი: "მაწვნ",
  ფქვილი: "ფქვილ",
  სანელებელი: "სანელებლ",
  საფუარი: "საფუარ",
  კაკალი: "კაკლ",
  ნიგოზი: "ნიგვზ",
  ქინძი: "ქინძ",
  მსხალი: "მსხლ",
};

function normalizeSearchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/(\d),(\d)/g, "$1.$2")
    .replace(/(\d)\s+%/g, "$1%");
}

function tokenizeQuery(query: string): string[] {
  return normalizeSearchText(query)
    .trim()
    .split(/[\s\-–—]+/)
    .filter((token) => token.length >= 2);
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

function isLetterChar(ch: string): boolean {
  return /[a-zA-Zა-ჰ]/.test(ch);
}

function isDigitOrDotChar(ch: string): boolean {
  return /[0-9.]/.test(ch);
}

function hasBoundaryBefore(haystack: string, index: number, needle: string): boolean {
  if (index <= 0) return true;
  const prev = haystack[index - 1]!;
  const first = needle[0]!;
  if (isLetterChar(first)) {
    return !isLetterChar(prev);
  }
  if (/[0-9]/.test(first)) {
    return !isDigitOrDotChar(prev);
  }
  return !isLetterChar(prev) && !isDigitOrDotChar(prev);
}

function hasBoundaryAfter(haystack: string, endIndex: number, needle: string): boolean {
  if (endIndex >= haystack.length) return true;
  const next = haystack[endIndex]!;
  const last = needle[needle.length - 1]!;
  if (isLetterChar(last)) {
    return !isLetterChar(next);
  }
  if (/[0-9]/.test(last)) {
    return !isDigitOrDotChar(next);
  }
  return !isLetterChar(next) && !isDigitOrDotChar(next);
}

function georgianStems(token: string): string[] {
  if (!/^[ა-ჰ]+$/.test(token)) {
    return [];
  }
  const stems: string[] = [];
  const syncopated = GEORGIAN_SYNCOPATING_STEMS[token];
  if (syncopated && syncopated !== token && syncopated.length >= 2) {
    stems.push(syncopated);
  }
  if (token.length >= 3 && /[იე]$/.test(token)) {
    const trimmed = token.slice(0, -1);
    if (trimmed.length >= 2 && !stems.includes(trimmed)) {
      stems.push(trimmed);
    }
  } else if (token.length >= 4 && token.endsWith("ა")) {
    const trimmed = token.slice(0, -1);
    if (trimmed.length >= 2 && !stems.includes(trimmed)) {
      stems.push(trimmed);
    }
  }
  return stems;
}

function matchesAtWordStart(haystack: string, needle: string, exactEnd: boolean): boolean {
  if (!needle) return false;
  let searchFrom = 0;
  while (searchFrom < haystack.length) {
    const idx = haystack.indexOf(needle, searchFrom);
    if (idx === -1) break;
    if (
      hasBoundaryBefore(haystack, idx, needle) &&
      (!exactEnd || hasBoundaryAfter(haystack, idx + needle.length, needle))
    ) {
      return true;
    }
    searchFrom = idx + 1;
  }
  return false;
}

/**
 * Scores how well a product name matches a search query at word boundaries.
 * - 3: all query tokens (>= 2 chars) appear as exact whole words (letter/digit transitions count as boundaries)
 * - 2: all query tokens appear at word starts (exact prefix)
 * - 1: partial/stem match at word starts (e.g. 'რძე' -> 'რძის', 'შვრია' -> 'შვრიის', 'შაქარი' -> 'შაქრის')
 * - 0: mid-word substring noise only (e.g. 'რძე' matching 'ბერძნული', 'მგრძნობიარე', 'პატარძეული', 'გრძელი')
 */
export function scoreQueryRelevance(name: string, query: string): 0 | 1 | 2 | 3 {
  const tokens = tokenizeQuery(query);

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
    const stems = georgianStems(token);
    for (const stem of stems) {
      if (matchesAtWordStart(haystack, stem, false)) {
        return 1;
      }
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

function scoreAgainstQueries(name: string, queries: readonly string[]): 0 | 1 | 2 | 3 {
  if (queries.length === 0) {
    return 2;
  }
  let best: 0 | 1 | 2 | 3 = 0;
  for (const query of queries) {
    const score = scoreQueryRelevance(name, query);
    if (score > best) {
      best = score;
      if (best === 3) return 3;
    }
  }
  return best;
}

/**
 * Scores how well a dazoge.info product name matches a search query at word-start boundaries.
 * - 2: all query tokens (>= 2 chars) appear at word starts
 * - 1: at least one token appears at a word start
 * - 0: mid-word substring noise only (e.g. 'რძე' matching 'პატარძეული' or 'გრძელი')
 */
export function scoreDazogeRelevance(name: string, query: string): 0 | 1 | 2 {
  const tokens = tokenizeQuery(query);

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

function buildProtectedQueryTerms(activeQueries: readonly string[]): {
  protectedTokens: Set<string>;
  protectedStems: Set<string>;
} {
  const protectedTokens = new Set<string>();
  const protectedStems = new Set<string>();
  for (const query of activeQueries) {
    for (const token of tokenizeQuery(query)) {
      protectedTokens.add(token);
      for (const stem of georgianStems(token)) {
        protectedStems.add(stem);
      }
    }
  }
  return { protectedTokens, protectedStems };
}

function conflictsWithProtectedTerms(
  candidate: string,
  protectedTokens: ReadonlySet<string>,
  protectedStems: ReadonlySet<string>,
): boolean {
  for (const token of protectedTokens) {
    if (token === candidate || token.includes(candidate) || candidate.includes(token)) {
      return true;
    }
  }
  for (const stem of protectedStems) {
    if (stem === candidate || stem.includes(candidate) || candidate.includes(stem)) {
      return true;
    }
  }
  return false;
}

function sanitizeExcludeTerms(
  rawExclude: readonly string[] | undefined,
  activeQueries: readonly string[],
): string[] {
  if (!rawExclude || rawExclude.length === 0) {
    return [];
  }
  const { protectedTokens, protectedStems } = buildProtectedQueryTerms(activeQueries);

  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawExclude) {
    const term = normalizeSearchText(raw).trim();
    if (term.length < 2 || seen.has(term)) continue;

    // Guard: never exclude a term that matches or is contained in any active query token.
    if (conflictsWithProtectedTerms(term, protectedTokens, protectedStems)) {
      continue;
    }

    seen.add(term);
    cleaned.push(term);
    if (cleaned.length >= MAX_EXCLUDE_TERMS) break;
  }
  return cleaned;
}

function buildExcludeMatchTerms(
  excludeTerms: readonly string[],
  activeQueries: readonly string[],
): string[] {
  if (excludeTerms.length === 0) {
    return [];
  }
  const { protectedTokens, protectedStems } = buildProtectedQueryTerms(activeQueries);
  const expanded: string[] = [];
  const seen = new Set<string>();

  for (const term of excludeTerms) {
    if (!seen.has(term)) {
      seen.add(term);
      expanded.push(term);
    }
    for (const stem of georgianStems(term)) {
      if (
        stem.length >= 3 &&
        !seen.has(stem) &&
        !conflictsWithProtectedTerms(stem, protectedTokens, protectedStems)
      ) {
        seen.add(stem);
        expanded.push(stem);
      }
    }
  }
  return expanded;
}

function matchesExcludeTerms(name: string, excludeTerms: readonly string[]): boolean {
  if (excludeTerms.length === 0) return false;
  const haystack = normalizeSearchText(name);
  for (const term of excludeTerms) {
    if (matchesAtWordStart(haystack, term, false)) {
      return true;
    }
  }
  return false;
}

function extractNameTokens(name: string): Set<string> {
  const normalized = normalizeSearchText(name)
    .replace(/["'“”„”()[\]{}/\\,;:!?*×+]/g, " ")
    .replace(/[-–—]+/g, " ");
  const tokens = new Set<string>();
  for (const raw of normalized.split(/\s+/)) {
    const tok = raw.trim();
    if (tok.length >= 2) {
      tokens.add(tok);
    }
  }
  return tokens;
}

function areNearDuplicateNames(nameA: string, nameB: string): boolean {
  const tokensA = extractNameTokens(nameA);
  const tokensB = extractNameTokens(nameB);
  if (tokensA.size === 0 || tokensB.size === 0) {
    return false;
  }
  let shared = 0;
  for (const tok of tokensA) {
    if (tokensB.has(tok)) shared += 1;
  }
  if (shared === 0) return false;
  const union = tokensA.size + tokensB.size - shared;
  if (union > 0 && shared / union >= 0.75) {
    return true;
  }
  const smallerSize = Math.min(tokensA.size, tokensB.size);
  return shared >= 2 && shared === smallerSize;
}

function distinctStoreCount(product: FormattedProduct): number {
  return new Set(product.prices.map((p) => p.store)).size;
}

function sameStoreSets(a: FormattedProduct, b: FormattedProduct): boolean {
  const setA = new Set(a.prices.map((p) => p.store));
  const setB = new Set(b.prices.map((p) => p.store));
  if (setA.size !== setB.size) return false;
  for (const store of setA) {
    if (!setB.has(store)) return false;
  }
  return true;
}

function hasCompatibleSizeForDedup(
  a: FormattedProduct,
  b: FormattedProduct,
  offerA?: StorePriceEntry,
  offerB?: StorePriceEntry,
): boolean {
  const qtyA = parseProductQuantity({
    size: a.size,
    name: a.name,
    storeType: a.storeType,
  });
  const qtyB = parseProductQuantity({
    size: b.size,
    name: b.name,
    storeType: b.storeType,
  });
  if (qtyA && qtyB) {
    const maxUnits = Math.max(qtyA.standardUnits, qtyB.standardUnits);
    return (
      qtyA.unit === qtyB.unit &&
      Math.abs(qtyA.standardUnits - qtyB.standardUnits) <= maxUnits * 0.01
    );
  }

  const unitA = offerA?.unitPrice ?? a.unitPrice;
  const unitB = offerB?.unitPrice ?? b.unitPrice;
  if (unitA && unitB) {
    return (
      unitA.unit === unitB.unit &&
      Math.abs(unitA.price - unitB.price) <= 0.05
    );
  }
  if (!qtyA && !qtyB && !unitA && !unitB) {
    const sizeA = a.size ? normalizeSearchText(a.size).replace(/\s+/g, "") : "";
    const sizeB = b.size ? normalizeSearchText(b.size).replace(/\s+/g, "") : "";
    return sizeA === sizeB;
  }
  return false;
}

function areNearDuplicates(a: FormattedProduct, b: FormattedProduct): boolean {
  // Never collapse items with two distinct valid standard barcodes.
  const barA = a.barcode && isStandardBarcode(a.barcode) ? a.barcode : null;
  const barB = b.barcode && isStandardBarcode(b.barcode) ? b.barcode : null;
  if (barA && barB && barA !== barB) {
    return false;
  }
  if (!a.cheapestStore || !b.cheapestStore || a.prices.length === 0 || b.prices.length === 0) {
    return false;
  }

  const storesA = distinctStoreCount(a);
  const storesB = distinctStoreCount(b);

  if (storesA === 1 || storesB === 1) {
    const single = storesA === 1 ? a : b;
    const other = storesA === 1 ? b : a;
    let matchedSingle: StorePriceEntry | undefined;
    let matchedOther: StorePriceEntry | undefined;

    for (const singleOffer of single.prices) {
      const otherOffer = other.prices.find(
        (offer) =>
          offer.store === singleOffer.store &&
          Math.abs(offer.price - singleOffer.price) <= 0.05,
      );
      if (otherOffer) {
        matchedSingle = singleOffer;
        matchedOther = otherOffer;
        break;
      }
    }

    if (!matchedSingle || !matchedOther) {
      return false;
    }
    if (!hasCompatibleSizeForDedup(single, other, matchedSingle, matchedOther)) {
      return false;
    }
    return areNearDuplicateNames(a.name, b.name);
  }

  if (!sameStoreSets(a, b)) {
    return false;
  }
  if (Math.abs(a.cheapestStore.price - b.cheapestStore.price) > 0.05) {
    return false;
  }
  if (!hasCompatibleSizeForDedup(a, b)) {
    return false;
  }
  return areNearDuplicateNames(a.name, b.name);
}

/**
 * Conservatively collapses barcode-less near-duplicates in an already-sorted list,
 * keeping the better-ranked / richer entry. Never collapses distinct EAN barcodes
 * and never drops a multi-store record in favor of a single-store subset.
 */
export function collapseNearDuplicates(items: FormattedProduct[]): FormattedProduct[] {
  const kept: FormattedProduct[] = [];
  for (const candidate of items) {
    const existingIdx = kept.findIndex((existing) => areNearDuplicates(existing, candidate));
    if (existingIdx === -1) {
      kept.push(candidate);
      continue;
    }
    const existing = kept[existingIdx]!;
    const existingStores = distinctStoreCount(existing);
    const candidateStores = distinctStoreCount(candidate);

    if (candidateStores > existingStores) {
      kept[existingIdx] = candidate;
      // Prune any other smaller subsets in `kept` that are also absorbed by `candidate`.
      for (let j = kept.length - 1; j >= 0; j -= 1) {
        if (j === existingIdx) continue;
        const other = kept[j]!;
        if (
          distinctStoreCount(other) < candidateStores &&
          areNearDuplicates(other, candidate)
        ) {
          kept.splice(j, 1);
        }
      }
      continue;
    }
    if (existingStores > candidateStores) {
      continue;
    }

    // Prefer richer multi-source / barcode / higher-store-count record when the candidate is strictly richer.
    const existingScore =
      (existing.sources.length > 1 ? 4 : 0) +
      (existing.barcode ? 2 : 0) +
      (existing.prices.length > candidate.prices.length ? 1 : 0);
    const candidateScore =
      (candidate.sources.length > 1 ? 4 : 0) +
      (candidate.barcode ? 2 : 0) +
      (candidate.prices.length > existing.prices.length ? 1 : 0);
    if (
      candidateScore > existingScore &&
      Math.abs(
        (candidate.cheapestStore?.price ?? 0) - (existing.cheapestStore?.price ?? 0),
      ) <= 0.005
    ) {
      kept[existingIdx] = candidate;
    }
  }
  return kept;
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
    if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) continue;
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

  return (compare.stores ?? [])
    .filter(
      (entry) =>
        typeof entry.price === "number" &&
        Number.isFinite(entry.price) &&
        entry.price > 0,
    )
    .map((entry) => {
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

function rawOfferFromDazogeSearchItem(item: DazogeSearchItem): RawStoreOffer | null {
  if (typeof item.price !== "number" || !Number.isFinite(item.price) || item.price <= 0) {
    return null;
  }
  const price = tetriToGel(item.price);
  if (price <= 0) {
    return null;
  }
  const oldPrice =
    typeof item.old_price === "number" &&
    Number.isFinite(item.old_price) &&
    item.old_price > item.price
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
  const offers: RawStoreOffer[] = [];
  for (const p of product.prices ?? []) {
    if (typeof p.price !== "number" || !Number.isFinite(p.price) || p.price <= 0) {
      continue;
    }
    const price = tetriToGel(p.price);
    if (price <= 0) {
      continue;
    }
    const oldPrice =
      typeof p.old_price === "number" &&
      Number.isFinite(p.old_price) &&
      p.old_price > p.price
        ? tetriToGel(p.old_price)
        : null;
    offers.push({
      store: p.store_name,
      price,
      oldPrice,
      inStock: true,
      url: null,
      tradeInPrice: null,
    });
  }
  return offers;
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

function computeCheapestByStore(params: {
  items: readonly FormattedProduct[];
  sort: AggregatedSearchSort;
  applyRelevanceTiering: boolean;
  dominantFamily: UnitFamily | null;
  scoreMap: ReadonlyMap<FormattedProduct, 0 | 1 | 2 | 3>;
  quantityMap: ReadonlyMap<FormattedProduct, ParsedQuantity | null>;
}): CheapestByStoreEntry[] {
  const { items, sort, applyRelevanceTiering, dominantFamily, scoreMap, quantityMap } =
    params;

  interface Candidate {
    entry: CheapestByStoreEntry;
    relevanceBucket: 0 | 1 | 2 | 3;
    suspected: boolean;
    familyRank: 0 | 1 | 2;
    compareValue: number;
  }

  const bestByStore = new Map<string, Candidate>();

  for (const item of items) {
    const score = scoreMap.get(item) ?? 0;
    const relevanceBucket: 0 | 1 | 2 | 3 = !applyRelevanceTiering ? 3 : score;
    const quantity = quantityMap.get(item) ?? null;
    const unitContext = { name: item.name, size: item.size };

    for (const offer of item.prices) {
      if (!Number.isFinite(offer.price) || offer.price <= 0) continue;
      const store = offer.store;
      const offerSuspected = isSuspectedWholesalePerKgPricing({
        ...unitContext,
        price: offer.price,
        quantity,
      });
      let familyRank: 0 | 1 | 2 = 2;
      let compareValue = offer.price;

      if (sort === "unit_price_asc") {
        const exact = computeExactComparableUnitPrice(
          offer.price,
          quantity,
          unitContext,
        );
        if (exact !== null && offer.unitPrice) {
          const family: UnitFamily =
            offer.unitPrice.unit === "1L" || offer.unitPrice.unit === "100g"
              ? "measure"
              : "count";
          familyRank = !dominantFamily || family === dominantFamily ? 0 : 1;
          compareValue = exact;
        } else {
          familyRank = 2;
          compareValue = offer.price;
        }
      }

      const candidateEntry: CheapestByStoreEntry = {
        store,
        id: item.id,
        name: item.name,
        price: offer.price,
      };
      if (item.size) {
        candidateEntry.size = item.size;
      }
      if (offer.oldPrice !== null) {
        candidateEntry.oldPrice = offer.oldPrice;
      }
      if (offer.unitPrice) {
        candidateEntry.unitPrice = offer.unitPrice.label;
      }
      if (offerSuspected) {
        candidateEntry.pricePerKgSuspected = true;
      }

      const existing = bestByStore.get(store);
      if (!existing) {
        bestByStore.set(store, {
          entry: candidateEntry,
          relevanceBucket,
          suspected: offerSuspected,
          familyRank,
          compareValue,
        });
        continue;
      }

      let isBetter = false;
      if (relevanceBucket !== existing.relevanceBucket) {
        isBetter = relevanceBucket > existing.relevanceBucket;
      } else if (offerSuspected !== existing.suspected) {
        isBetter = !offerSuspected;
      } else if (sort === "unit_price_asc") {
        if (familyRank !== existing.familyRank) {
          isBetter = familyRank < existing.familyRank;
        } else if (compareValue !== existing.compareValue) {
          isBetter = compareValue < existing.compareValue;
        } else {
          isBetter = offer.price < existing.entry.price;
        }
      } else {
        isBetter = offer.price < existing.entry.price;
      }

      if (isBetter) {
        bestByStore.set(store, {
          entry: candidateEntry,
          relevanceBucket,
          suspected: offerSuspected,
          familyRank,
          compareValue,
        });
      }
    }
  }

  return [...bestByStore.values()]
    .sort((a, b) => {
      if (applyRelevanceTiering && a.relevanceBucket !== b.relevanceBucket) {
        return b.relevanceBucket - a.relevanceBucket;
      }
      if (a.suspected !== b.suspected) {
        return Number(a.suspected) - Number(b.suspected);
      }
      if (sort === "unit_price_asc") {
        if (a.familyRank !== b.familyRank) return a.familyRank - b.familyRank;
        if (a.compareValue !== b.compareValue) return a.compareValue - b.compareValue;
      }
      if (a.entry.price !== b.entry.price) return a.entry.price - b.entry.price;
      return a.entry.store.localeCompare(b.entry.store, "ka");
    })
    .map((candidate) => candidate.entry);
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

  private formatDazogeSearchGroup(
    rawId: string,
    items: DazogeSearchItem[],
  ): FormattedProduct | null {
    const offers: RawStoreOffer[] = [];
    let representative: DazogeSearchItem | null = null;
    let size: string | null = null;
    let image: string | null = null;
    let storeType: string | null = null;
    let maxStoreCount = 0;

    for (const item of items) {
      if (
        typeof item.storeCount === "number" &&
        Number.isFinite(item.storeCount) &&
        item.storeCount > maxStoreCount
      ) {
        maxStoreCount = item.storeCount;
      }
      const offer = rawOfferFromDazogeSearchItem(item);
      if (!offer) {
        continue;
      }
      offers.push(offer);
      if (!representative) {
        representative = item;
      }
      if (!size && item.volume?.trim()) {
        size = item.volume.trim();
      }
      if (!image && item.image_url?.trim()) {
        image = item.image_url.trim();
      }
      if (!storeType) {
        storeType = inferDazogeStoreType(item.store?.name ?? "");
      }
    }

    if (offers.length === 0 || !representative) {
      return null;
    }

    const unitContext = { name: representative.name, size };
    const quantity = parseProductQuantity({
      size,
      name: representative.name,
      storeType,
    });
    const merged = mergeStorePrices([], offers, quantity, unitContext);
    if (merged.priceEntries.length === 0) {
      return null;
    }

    const dazogeUrl = buildDazogeProductUrl(this.dazogeBaseUrl, representative.href);
    const barcode = isStandardBarcode(rawId) ? rawId : null;
    const mergedDistinctStores = new Set(
      merged.priceEntries.map((p) => p.store),
    ).size;
    const bestStoreCount = Math.max(maxStoreCount, mergedDistinctStores);
    const pricePerKgSuspected = merged.bestPrice
      ? isSuspectedWholesalePerKgPricing({
          ...unitContext,
          price: merged.bestPrice.price,
          quantity,
        })
      : false;

    return {
      id: makeDazogeCompositeId(rawId),
      name: representative.name,
      size,
      category: null,
      storeType,
      barcode,
      url: dazogeUrl,
      urls: { dazoge: dazogeUrl },
      sources: ["dazoge"],
      image,
      priceTrend: null,
      cheapestStore: merged.bestPrice,
      highestPrice: merged.highestPrice,
      unitPrice: merged.bestPrice
        ? computeUnitPrice(merged.bestPrice.price, quantity, unitContext)
        : null,
      storeSpread: merged.storeSpread,
      bestDiscount: merged.bestDiscount,
      prices: merged.priceEntries,
      ...(bestStoreCount > mergedDistinctStores ? { storeCount: bestStoreCount } : {}),
      ...(pricePerKgSuspected ? { pricePerKgSuspected: true } : {}),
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
    const unitContext = { name: dazogeProduct.name, size };
    const quantity = parseProductQuantity({
      size,
      name: dazogeProduct.name,
      storeType,
    });
    const merged = mergeStorePrices([], offers, quantity, unitContext);
    const dazogeUrl = buildDazogeProductUrl(this.dazogeBaseUrl, dazogeProduct.href);
    const barcode = isStandardBarcode(rawId) ? rawId : null;
    const pricePerKgSuspected = merged.bestPrice
      ? isSuspectedWholesalePerKgPricing({
          ...unitContext,
          price: merged.bestPrice.price,
          quantity,
        })
      : false;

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
        ? computeUnitPrice(merged.bestPrice.price, quantity, unitContext)
        : null,
      storeSpread: merged.storeSpread,
      bestDiscount: merged.bestDiscount,
      prices: merged.priceEntries,
      ...(pricePerKgSuspected ? { pricePerKgSuspected: true } : {}),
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

    const unitContext = { name: productName, size: productSize };
    const quantity = parseProductQuantity({
      size: productSize,
      name: productName,
      storeType: productStoreType,
    });

    const gamigeOffers = gamigeCompare
      ? rawOffersFromGamigeCompare(gamigeCompare, gamigeUrls)
      : [];
    const dazogeOffers = dazogeProduct ? rawOffersFromDazogeProduct(dazogeProduct) : [];
    const merged = mergeStorePrices(gamigeOffers, dazogeOffers, quantity, unitContext);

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
        ? computeUnitPrice(merged.bestPrice.price, quantity, unitContext)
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
    const limit = params.limit ?? 60;
    const page = params.page ?? 1;
    const trimmedQuery = params.q?.trim() || undefined;
    const storeType = params.storeType?.trim() || undefined;
    const category = params.category?.trim() || undefined;
    const storeRaw = params.store?.trim() || undefined;
    const allStores = params.allStores === true;

    const cleanAltQueries: string[] = [];
    if (trimmedQuery && Array.isArray(params.altQueries)) {
      const seenQueries = new Set<string>([normalizeSearchText(trimmedQuery)]);
      for (const rawAlt of params.altQueries) {
        const trimmedAlt = rawAlt.trim();
        if (!trimmedAlt) continue;
        const normalizedAlt = normalizeSearchText(trimmedAlt);
        if (seenQueries.has(normalizedAlt)) continue;
        seenQueries.add(normalizedAlt);
        cleanAltQueries.push(trimmedAlt);
        if (cleanAltQueries.length >= MAX_ALT_QUERIES) break;
      }
    }

    const baseQueries = trimmedQuery ? [trimmedQuery, ...cleanAltQueries] : [];
    const excludeTerms = sanitizeExcludeTerms(params.exclude, baseQueries);
    const excludeMatchTerms = buildExcludeMatchTerms(excludeTerms, baseQueries);

    const queryVariants: string[] = [];
    const seenVariants = new Set<string>();
    for (const baseQuery of baseQueries) {
      for (const variant of expandDecimalQueryVariants(baseQuery)) {
        if (!seenVariants.has(variant)) {
          seenVariants.add(variant);
          queryVariants.push(variant);
        }
      }
    }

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
    const shouldFetchGamigePopular =
      shouldQueryGamige &&
      sort === "unit_price_asc" &&
      shouldOverfetchGamige &&
      Boolean(trimmedQuery);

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

    const gamigePrimaryTasks = shouldQueryGamige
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

    const gamigePopularTasks = shouldFetchGamigePopular
      ? baseQueries.map((baseQuery) =>
          this.gamigeClient.search({
            q: baseQuery,
            storeType,
            category,
            store: resolvedStore?.gamigeStore ?? undefined,
            sort: "popular",
            allStores: allStores ? true : undefined,
            limit: GAMIGE_POPULAR_OVERFETCH_LIMIT,
            page: 1,
            lang,
          }),
        )
      : [];

    const gamigeTasks = [...gamigePrimaryTasks, ...gamigePopularTasks];

    const dazogeVariantList =
      shouldQueryDazoge && this.dazogeClient && queryVariants.length > 0
        ? queryVariants
        : [];
    const dazogeTasks = dazogeVariantList.map((variant) =>
      this.dazogeClient!.search({
        q: variant,
        page: dazogeFetchPage,
        store: resolvedStore?.dazogeSlug ?? undefined,
        retryOnEmpty: dazogeFetchPage === 1,
      }),
    );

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
    const seenDazogeIndex = new Map<string, number>();
    let dazogeHasMore = false;
    const dazogeVariantsWithMore: string[] = [];

    const isValidPositivePrice = (value: unknown): value is number =>
      typeof value === "number" && Number.isFinite(value) && value > 0;

    const addDazogeItems = (items: DazogeSearchItem[]): void => {
      for (const item of items) {
        const productId = extractDazogeProductId(item.href) ?? item.href;
        const canonicalStore = canonicalizeStoreName(item.store?.name ?? "");
        const key = `${productId}\0${canonicalStore}`;
        const existingIdx = seenDazogeIndex.get(key);
        if (existingIdx === undefined) {
          seenDazogeIndex.set(key, dazogeItems.length);
          dazogeItems.push(item);
          continue;
        }
        const existing = dazogeItems[existingIdx]!;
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
          dazogeItems[existingIdx] =
            bestCount > 0 ? { ...item, storeCount: bestCount } : item;
        } else if (bestCount > existingMaxCount) {
          dazogeItems[existingIdx] = { ...existing, storeCount: bestCount };
        }
      }
    };

    if (shouldQueryDazoge) {
      let dazogeSucceeded = 0;
      let dazogeFirstError: unknown = null;

      for (let i = 0; i < dazogeSettledList.length; i += 1) {
        const settled = dazogeSettledList[i]!;
        const variant = dazogeVariantList[i];
        if (settled.status === "fulfilled" && settled.value) {
          dazogeSucceeded += 1;
          addDazogeItems(settled.value.items ?? []);
          if (settled.value.hasMore) {
            dazogeHasMore = true;
            if (variant) {
              dazogeVariantsWithMore.push(variant);
            }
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

    // Check cross-script query once so store-gap counts match relevance filtering.
    const queryHasGeorgian = baseQueries.some((q) => /[ა-ჰ]/.test(q));
    let applyGamigeRelevance = Boolean(trimmedQuery);
    if (trimmedQuery && !queryHasGeorgian && gamigeItems.length > 0) {
      const matchCount = gamigeItems.filter(
        (item) => scoreAgainstQueries(item.name, baseQueries) >= 1,
      ).length;
      if (matchCount / gamigeItems.length < 0.3) {
        // Cross-script query (e.g. English 'milk' translated to Georgian results by gamige.com).
        applyGamigeRelevance = false;
      }
    }

    // Adaptive multi-page & missing-store over-fetch for dazoge.info (API has no sort or limit parameter).
    const page1HadMore = dazogeHasMore;
    let activeDazogeVariantsWithMore = [...dazogeVariantsWithMore];

    if (
      shouldOverfetchDazoge &&
      this.dazogeClient &&
      sourceStatus.dazoge === "ok"
    ) {
      const fetchDazogeRequests = async (
        requests: Array<{ q: string; page: number; store?: string }>,
        chunkSize: number,
      ): Promise<{ anyHasMore: boolean; variantsWithMore: string[] }> => {
        const variantState = new Map<
          string,
          {
            sawHasMoreFalse: boolean;
            highestPage: number;
            highestPageHasMore: boolean;
          }
        >();

        for (let offset = 0; offset < requests.length; offset += chunkSize) {
          const chunk = requests.slice(offset, offset + chunkSize);
          const settledChunk = await Promise.allSettled(
            chunk.map((req) => this.dazogeClient!.search(req)),
          );
          for (let j = 0; j < settledChunk.length; j += 1) {
            const settled = settledChunk[j]!;
            const req = chunk[j]!;
            if (settled.status === "fulfilled" && settled.value) {
              const items = settled.value.items ?? [];
              addDazogeItems(items);
              const state = variantState.get(req.q) ?? {
                sawHasMoreFalse: false,
                highestPage: -1,
                highestPageHasMore: false,
              };
              if (settled.value.hasMore === false) {
                state.sawHasMoreFalse = true;
              }
              if (req.page > state.highestPage) {
                state.highestPage = req.page;
                state.highestPageHasMore =
                  settled.value.hasMore === true && items.length > 0;
              }
              variantState.set(req.q, state);
            }
          }
        }

        const variantsWithMore: string[] = [];
        for (const [variant, state] of variantState.entries()) {
          if (!state.sawHasMoreFalse && state.highestPageHasMore) {
            variantsWithMore.push(variant);
          }
        }
        return { anyHasMore: variantsWithMore.length > 0, variantsWithMore };
      };

      if (dazogeHasMore && activeDazogeVariantsWithMore.length > 0) {
        const storeFilter = resolvedStore?.dazogeSlug ?? undefined;
        let batchRequests: Array<{ q: string; page: number; store?: string }> = [];
        let batchChunkSize = 4;

        if (activeDazogeVariantsWithMore.length === 1) {
          const variant = activeDazogeVariantsWithMore[0]!;
          batchRequests = DAZOGE_OVERFETCH_BATCH1_PAGES.map((p) => ({
            q: variant,
            page: p,
            store: storeFilter,
          }));
          batchChunkSize = DAZOGE_OVERFETCH_BATCH1_PAGES.length;
        } else if (activeDazogeVariantsWithMore.length === 2) {
          for (const variant of activeDazogeVariantsWithMore) {
            for (const p of [2, 3, 4]) {
              batchRequests.push({ q: variant, page: p, store: storeFilter });
            }
          }
          batchChunkSize = DAZOGE_SUPPLEMENT_CONCURRENCY;
        } else {
          for (const variant of activeDazogeVariantsWithMore) {
            for (const p of [2, 3]) {
              batchRequests.push({ q: variant, page: p, store: storeFilter });
            }
          }
          batchChunkSize = DAZOGE_SUPPLEMENT_CONCURRENCY;
        }

        const batch1 = await fetchDazogeRequests(batchRequests, batchChunkSize);
        dazogeHasMore = batch1.anyHasMore;
        activeDazogeVariantsWithMore = batch1.variantsWithMore;
      }

      const normalizedStoreType = storeType?.toLowerCase();
      const isAlcoholSearch = normalizedStoreType === "alcohol";
      const isGrocerySearch =
        !normalizedStoreType || normalizedStoreType === "grocery";

      if (
        (sort === "price_asc" || sort === "unit_price_asc") &&
        !storeRaw &&
        trimmedQuery &&
        (isGrocerySearch || isAlcoholSearch)
      ) {
        // Dynamically detect priority chains missing (< 2 relevant hits) from our pool so far.
        const storeHitCounts = new Map<string, number>();
        const relevantGamigeStores = new Set<string>();
        const relevantDazogeStores = new Set<string>();

        for (const gItem of gamigeItems) {
          if (
            normalizedStoreType &&
            gItem.storeType &&
            gItem.storeType.toLowerCase() !== normalizedStoreType
          ) {
            continue;
          }
          if (
            applyGamigeRelevance &&
            scoreAgainstQueries(gItem.name, baseQueries) < 1
          ) {
            continue;
          }
          if (matchesExcludeTerms(gItem.name, excludeMatchTerms)) {
            continue;
          }
          for (const [rawStore, rawPrice] of Object.entries(gItem.prices ?? {})) {
            if (!isValidPositivePrice(rawPrice)) {
              continue;
            }
            const canonical = canonicalizeStoreName(rawStore);
            storeHitCounts.set(canonical, (storeHitCounts.get(canonical) ?? 0) + 1);
            relevantGamigeStores.add(canonical);
          }
        }
        for (const dItem of dazogeItems) {
          const def = findStoreDefinition(dItem.store?.name ?? "");
          if (normalizedStoreType && def?.sector !== normalizedStoreType) {
            continue;
          }
          if (scoreAgainstQueries(dItem.name, baseQueries) < 1) {
            continue;
          }
          if (matchesExcludeTerms(dItem.name, excludeMatchTerms)) {
            continue;
          }
          if (!isValidPositivePrice(dItem.price)) {
            continue;
          }
          const canonical = canonicalizeStoreName(dItem.store?.name ?? "");
          storeHitCounts.set(canonical, (storeHitCounts.get(canonical) ?? 0) + 1);
          relevantDazogeStores.add(canonical);
        }

        const relevantGamigeStoreCount = relevantGamigeStores.size;
        const relevantDazogeStoreCount = relevantDazogeStores.size;
        const shouldSupplement = isAlcoholSearch
          ? true
          : page1HadMore ||
            (dazogeItems.length === 0 && relevantGamigeStoreCount >= 2) ||
            (relevantGamigeStoreCount >= 3 && relevantDazogeStoreCount < 3);

        if (shouldSupplement) {
          const prioritySlugs = isAlcoholSearch
            ? DAZOGE_PRIORITY_ALCOHOL_SLUGS
            : DAZOGE_PRIORITY_GROCERY_SLUGS;
          const missingSlugs: string[] = [];
          const maxStores =
            baseQueries.length > 1
              ? DAZOGE_MAX_SUPPLEMENT_STORES_MULTI_QUERY
              : DAZOGE_MAX_SUPPLEMENT_STORES;
          for (const slug of prioritySlugs) {
            const def = findStoreByDazogeSlug(slug);
            if (!def) continue;
            const hits = storeHitCounts.get(def.canonicalName) ?? 0;
            if (hits < 2) {
              missingSlugs.push(slug);
              if (missingSlugs.length >= maxStores) break;
            }
          }

          if (missingSlugs.length > 0) {
            const storeRequests: Array<{ q: string; page: number; store: string }> = [];
            for (const slug of missingSlugs) {
              if (storeRequests.length >= DAZOGE_MAX_SUPPLEMENT_REQUESTS) break;
              storeRequests.push({ q: trimmedQuery, page: 1, store: slug });
            }
            if (
              cleanAltQueries.length > 0 &&
              storeRequests.length < DAZOGE_MAX_SUPPLEMENT_REQUESTS
            ) {
              outer: for (const altQuery of cleanAltQueries) {
                for (const slug of missingSlugs) {
                  if (storeRequests.length >= DAZOGE_MAX_SUPPLEMENT_REQUESTS) {
                    break outer;
                  }
                  storeRequests.push({ q: altQuery, page: 1, store: slug });
                }
              }
            }
            await fetchDazogeRequests(storeRequests, DAZOGE_SUPPLEMENT_CONCURRENCY);
          } else if (dazogeHasMore && activeDazogeVariantsWithMore.length > 0) {
            // All priority chains already have >= 2 hits; fetch a small extra batch of global pages.
            const primaryVariant = activeDazogeVariantsWithMore[0]!;
            const extra = await fetchDazogeRequests(
              DAZOGE_FALLBACK_EXTRA_PAGES.map((p) => ({
                q: primaryVariant,
                page: p,
              })),
              DAZOGE_SUPPLEMENT_CONCURRENCY,
            );
            dazogeHasMore = extra.anyHasMore;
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
      score: trimmedQuery
        ? scoreAgainstQueries(item.name, baseQueries)
        : (2 as const),
    }));

    // Adaptive page-2 fetch for Gamige when page 1 of a noisy sort has fewer strong matches than min(limit, 30).
    if (
      shouldQueryGamige &&
      sourceStatus.gamige === "ok" &&
      shouldOverfetchGamige &&
      gamigeHasMore &&
      applyGamigeRelevance &&
      trimmedQuery &&
      (sort === "price_asc" || sort === "unit_price_asc") &&
      scoredGamige.filter((entry) => entry.score >= 2).length < Math.min(limit, 30)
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
              score: scoreAgainstQueries(item.name, baseQueries),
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
      score: trimmedQuery
        ? scoreAgainstQueries(item.name, baseQueries)
        : (2 as const),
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
    const quantityMap = new Map<FormattedProduct, ParsedQuantity | null>();
    const exactUnitMap = new Map<FormattedProduct, number>();

    for (let i = 0; i < gamigeFormatted.length; i += 1) {
      const formatted = gamigeFormatted[i]!;
      const raw = activeGamigeItems[i]!;
      scoreMap.set(formatted, filteredGamige[i]!.score);
      const quantity = parseProductQuantity({
        size: raw.size,
        name: raw.name,
        storeType: raw.storeType,
      });
      quantityMap.set(formatted, quantity);
      if (formatted.cheapestStore) {
        const exact = computeExactComparableUnitPrice(
          formatted.cheapestStore.price,
          quantity,
          { name: raw.name, size: raw.size },
        );
        if (exact !== null) {
          exactUnitMap.set(formatted, exact);
        }
      }
    }

    const gamigeIndexByBarcode = new Map<string, number>();

    for (let i = 0; i < activeGamigeItems.length; i += 1) {
      const raw = activeGamigeItems[i]!;
      const barcode = raw.barcode?.trim();
      if (barcode && isStandardBarcode(barcode) && !gamigeIndexByBarcode.has(barcode)) {
        gamigeIndexByBarcode.set(barcode, i);
      }
    }

    const dazogeGroups: Array<{
      rawId: string;
      items: DazogeSearchItem[];
      maxScore: 0 | 1 | 2 | 3;
    }> = [];
    const dazogeGroupById = new Map<string, number>();

    for (const { item, score: dazogeScore } of filteredDazoge) {
      const rawId = extractDazogeProductId(item.href);
      if (!rawId) continue;

      const existingGroupIdx = dazogeGroupById.get(rawId);
      if (existingGroupIdx === undefined) {
        dazogeGroupById.set(rawId, dazogeGroups.length);
        dazogeGroups.push({ rawId, items: [item], maxScore: dazogeScore });
      } else {
        const group = dazogeGroups[existingGroupIdx]!;
        group.items.push(item);
        if (dazogeScore > group.maxScore) {
          group.maxScore = dazogeScore;
        }
      }
    }

    const dazogeStandalone: FormattedProduct[] = [];
    const mergedIndices = new Set<number>();

    for (const group of dazogeGroups) {
      const { rawId, items, maxScore } = group;

      if (isStandardBarcode(rawId) && gamigeIndexByBarcode.has(rawId)) {
        const idx = gamigeIndexByBarcode.get(rawId)!;
        const rawGamige = activeGamigeItems[idx]!;
        const existingFormatted = gamigeFormatted[idx]!;
        const existingScore = scoreMap.get(existingFormatted) ?? 0;

        const dazogeOffers: RawStoreOffer[] = [];
        let firstValidItem: DazogeSearchItem | null = null;
        let firstVolume: string | null = null;
        let maxDazogeStoreCount = 0;

        for (const item of items) {
          if (
            typeof item.storeCount === "number" &&
            Number.isFinite(item.storeCount) &&
            item.storeCount > maxDazogeStoreCount
          ) {
            maxDazogeStoreCount = item.storeCount;
          }
          const offer = rawOfferFromDazogeSearchItem(item);
          if (!offer) continue;
          dazogeOffers.push(offer);
          if (!firstValidItem) {
            firstValidItem = item;
          }
          if (!firstVolume && item.volume?.trim()) {
            firstVolume = item.volume.trim();
          }
        }

        if (dazogeOffers.length === 0 || !firstValidItem) {
          continue;
        }

        const gamigeOffers = rawOffersFromGamigeProduct(rawGamige);
        const mergedSize = existingFormatted.size ?? firstVolume;
        const mergedName = existingFormatted.name || firstValidItem.name;
        const unitContext = { name: mergedName, size: mergedSize };
        const quantity = parseProductQuantity({
          size: mergedSize,
          name: mergedName,
          storeType: existingFormatted.storeType,
        });
        const merged = mergeStorePrices(
          gamigeOffers,
          dazogeOffers,
          quantity,
          unitContext,
        );
        const dazogeUrl = buildDazogeProductUrl(
          this.dazogeBaseUrl,
          firstValidItem.href,
        );
        const mergedDistinctStores = new Set(
          merged.priceEntries.map((p) => p.store),
        ).size;
        const bestStoreCount = Math.max(
          existingFormatted.storeCount ?? 0,
          maxDazogeStoreCount,
          mergedDistinctStores,
        );
        const pricePerKgSuspected = merged.bestPrice
          ? isSuspectedWholesalePerKgPricing({
              ...unitContext,
              price: merged.bestPrice.price,
              quantity,
            })
          : false;
        const {
          pricePerKgSuspected: _prevSuspected,
          ...existingWithoutSuspected
        } = existingFormatted;

        const updatedFormatted: FormattedProduct = {
          ...existingWithoutSuspected,
          size: mergedSize,
          urls: { ...existingFormatted.urls, dazoge: dazogeUrl },
          sources: existingFormatted.sources.includes("dazoge")
            ? existingFormatted.sources
            : [...existingFormatted.sources, "dazoge"],
          cheapestStore: merged.bestPrice,
          highestPrice: merged.highestPrice,
          unitPrice: merged.bestPrice
            ? computeUnitPrice(merged.bestPrice.price, quantity, unitContext)
            : null,
          storeSpread: merged.storeSpread,
          bestDiscount: merged.bestDiscount,
          prices: merged.priceEntries,
          ...(bestStoreCount > mergedDistinctStores ? { storeCount: bestStoreCount } : {}),
          ...(merged.priceConflicts.length > 0
            ? { priceConflicts: merged.priceConflicts }
            : {}),
          ...(pricePerKgSuspected ? { pricePerKgSuspected: true } : {}),
        };
        gamigeFormatted[idx] = updatedFormatted;
        scoreMap.set(
          updatedFormatted,
          Math.max(existingScore, maxScore) as 0 | 1 | 2 | 3,
        );
        quantityMap.set(updatedFormatted, quantity);
        if (merged.bestPrice) {
          const exact = computeExactComparableUnitPrice(
            merged.bestPrice.price,
            quantity,
            unitContext,
          );
          if (exact !== null) {
            exactUnitMap.set(updatedFormatted, exact);
          }
        }
        mergedIndices.add(idx);
      } else {
        const standalone = this.formatDazogeSearchGroup(rawId, items);
        if (standalone) {
          dazogeStandalone.push(standalone);
          scoreMap.set(standalone, maxScore);
          const quantity = parseProductQuantity({
            size: standalone.size,
            name: standalone.name,
            storeType: standalone.storeType,
          });
          quantityMap.set(standalone, quantity);
          if (standalone.cheapestStore) {
            const exact = computeExactComparableUnitPrice(
              standalone.cheapestStore.price,
              quantity,
              { name: standalone.name, size: standalone.size },
            );
            if (exact !== null) {
              exactUnitMap.set(standalone, exact);
            }
          }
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
        (item) =>
          new Set(item.prices.map((p) => p.store)).size >= 2 ||
          (item.storeCount ?? 0) >= 2,
      );
    }

    if (resolvedStore !== null) {
      const targetStoreKey = normalizeStoreKey(resolvedStore.canonicalName);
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
            if (
              !bestDiscount ||
              entry.discountPercent > bestDiscount.discountPercent
            ) {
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

      combined = filteredByStore;
    }

    // Apply `exclude` filtering over the full candidate pool before dedup, cheapestByStore, and slicing.
    let excludedCount = 0;
    if (excludeMatchTerms.length > 0) {
      const kept: FormattedProduct[] = [];
      for (const item of combined) {
        if (matchesExcludeTerms(item.name, excludeMatchTerms)) {
          excludedCount += 1;
        } else {
          kept.push(item);
        }
      }
      combined = kept;
    }

    const applyRelevanceTiering = Boolean(trimmedQuery) && applyGamigeRelevance;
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

    // Conservatively collapse barcode-less near-duplicates after ranking.
    combined = collapseNearDuplicates(combined);

    // Compute cheapestByStore across ALL filtered offers (scanning every item's prices[]) before slicing.
    const cheapestByStore = computeCheapestByStore({
      items: combined,
      sort,
      applyRelevanceTiering,
      dominantFamily,
      scoreMap,
      quantityMap,
    });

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

    const filters: AggregatedSearchResult["filters"] = {
      storeType: storeType ?? null,
      category: category ?? null,
      store: storeRaw ?? null,
      canonicalStore: resolvedStore?.canonicalName ?? null,
      sort,
      allStores,
      lang,
    };
    if (excludeTerms.length > 0) {
      filters.exclude = excludeTerms;
    }
    if (cleanAltQueries.length > 0) {
      filters.altQueries = cleanAltQueries;
    }

    return {
      query: trimmedQuery ?? null,
      filters,
      currency: "GEL",
      sources: activeSources,
      sourceStatus,
      warnings,
      hints,
      excludedCount,
      cheapestByStore,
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
    if (/^\d{12,14}$/.test(parsed.rawId)) {
      return this.compareBareBarcode(parsed.rawId, productId, lang);
    }

    sourceStatus.gamige = "ok";
    let gamigeCompare: GamigeCompareResponse | null = null;
    let gamigeUrls: GamigeProductUrlEntry[] = [];

    try {
      const [cmp, urls] = await Promise.all([
        this.gamigeClient.compareProduct(parsed.rawId, lang),
        this.gamigeClient.getProductUrlsSafe(parsed.rawId),
      ]);
      gamigeCompare = cmp;
      gamigeUrls = urls;
    } catch (err) {
      if (/^\d{8,11}$/.test(parsed.rawId) && isNotFoundError(err)) {
        return this.compareBareBarcode(parsed.rawId, productId, lang, err);
      }
      throw err;
    }

    const barcodeToQuery = gamigeCompare.product.barcode?.trim() || null;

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

    return this.buildMergedCompareResult({
      gamigeCompare,
      gamigeUrls,
      dazogeProduct,
      dazogeRawId: dazogeProduct ? barcodeToQuery : null,
      sourceStatus,
      warnings,
    });
  }

  private async compareBareBarcode(
    barcode: string,
    productId: string,
    lang: GamigeLang,
    fallbackNotFoundError?: unknown,
  ): Promise<FormattedCompareResult> {
    const sourceStatus: SourceStatusMap = {
      gamige: "ok",
      dazoge: this.dazogeClient ? "ok" : "skipped",
    };
    const warnings: string[] = [];

    const [gamigeLookupSettled, dazogeSettled] = await Promise.allSettled([
      this.gamigeClient.lookupBarcode(barcode),
      this.dazogeClient
        ? this.dazogeClient.getProduct(barcode)
        : Promise.resolve(null),
    ]);

    let dazogeProduct: DazogeProductResponse | null = null;
    if (this.dazogeClient) {
      if (dazogeSettled.status === "fulfilled") {
        dazogeProduct = dazogeSettled.value;
      } else {
        sourceStatus.dazoge = "error";
        warnings.push(
          `dazoge.info lookup failed: ${extractErrorMessage(dazogeSettled.reason)}`,
        );
      }
    }

    let gamigeCompare: GamigeCompareResponse | null = null;
    let gamigeUrls: GamigeProductUrlEntry[] = [];
    let gamigeError: unknown = null;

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
          gamigeError = err;
          sourceStatus.gamige = "error";
          warnings.push(`gamige.com compare failed: ${extractErrorMessage(err)}`);
        }
      }
    } else {
      gamigeError = gamigeLookupSettled.reason;
      sourceStatus.gamige = "error";
      warnings.push(
        `gamige.com barcode lookup failed: ${extractErrorMessage(gamigeLookupSettled.reason)}`,
      );
    }

    if (!gamigeCompare && !dazogeProduct) {
      if (
        gamigeError &&
        (!this.dazogeClient ||
          dazogeSettled.status === "rejected" ||
          !isNotFoundError(gamigeError))
      ) {
        throw gamigeError;
      }
      if (this.dazogeClient && dazogeSettled.status === "rejected") {
        throw dazogeSettled.reason;
      }
      if (fallbackNotFoundError) {
        throw fallbackNotFoundError;
      }
      throw new Error(
        `Product '${productId}' was not found on gamige.com${this.dazogeClient ? " or dazoge.info" : ""}.`,
      );
    }

    return this.buildMergedCompareResult({
      gamigeCompare,
      gamigeUrls,
      dazogeProduct,
      dazogeRawId: dazogeProduct ? barcode : null,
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
        const mergedName = base.name || dazogeProduct.name;
        const unitContext = { name: mergedName, size: mergedSize };
        const quantity = parseProductQuantity({
          size: mergedSize,
          name: mergedName,
          storeType: base.storeType,
        });
        const merged = mergeStorePrices(
          gamigeOffers,
          dazogeOffers,
          quantity,
          unitContext,
        );
        const dazogeUrl = buildDazogeProductUrl(this.dazogeBaseUrl, dazogeProduct.href);
        const pricePerKgSuspected = merged.bestPrice
          ? isSuspectedWholesalePerKgPricing({
              ...unitContext,
              price: merged.bestPrice.price,
              quantity,
            })
          : false;
        const {
          pricePerKgSuspected: _prevSuspected,
          ...baseWithoutSuspected
        } = base;

        formattedProduct = {
          ...baseWithoutSuspected,
          size: mergedSize,
          urls: { ...base.urls, dazoge: dazogeUrl },
          sources: ["gamige", "dazoge"],
          cheapestStore: merged.bestPrice,
          highestPrice: merged.highestPrice,
          unitPrice: merged.bestPrice
            ? computeUnitPrice(merged.bestPrice.price, quantity, unitContext)
            : null,
          storeSpread: merged.storeSpread,
          bestDiscount: merged.bestDiscount,
          prices: merged.priceEntries,
          ...(merged.priceConflicts.length > 0
            ? { priceConflicts: merged.priceConflicts }
            : {}),
          ...(pricePerKgSuspected ? { pricePerKgSuspected: true } : {}),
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
