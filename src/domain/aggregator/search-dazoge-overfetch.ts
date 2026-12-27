import type { DazogeApiClient } from "../../client/dazoge-client.js";
import type { DazogeSearchItem } from "../../client/dazoge-types.js";
import type { GamigeProduct } from "../../client/types.js";
import {
  canonicalizeStoreName,
  findStoreByDazogeSlug,
  findStoreDefinition,
  type ResolvedStoreQuery,
} from "../store-registry.js";
import {
  DAZOGE_FALLBACK_EXTRA_PAGES,
  DAZOGE_MAX_SUPPLEMENT_REQUESTS,
  DAZOGE_MAX_SUPPLEMENT_STORES,
  DAZOGE_MAX_SUPPLEMENT_STORES_MULTI_QUERY,
  DAZOGE_OVERFETCH_BATCH1_PAGES,
  DAZOGE_PRIORITY_ALCOHOL_SLUGS,
  DAZOGE_PRIORITY_GROCERY_SLUGS,
  DAZOGE_SUPPLEMENT_CONCURRENCY,
} from "./constants.js";
import { isValidPositivePrice } from "./search-helpers.js";
import { matchesExcludeTerms, scoreAgainstQueries } from "./search-scoring.js";
import type { AggregatedSearchSort } from "./types.js";

/**
 * Adaptive multi-page and missing-store over-fetch for dazoge.info
 * (the upstream API does not support sort or limit parameters).
 */
export async function runDazogeAdaptiveOverfetch(params: {
  dazogeClient: DazogeApiClient;
  dazogeHasMore: boolean;
  variantsWithMore: readonly string[];
  addDazogeItems: (items: DazogeSearchItem[]) => void;
  resolvedStore: ResolvedStoreQuery | null;
  storeType: string | undefined;
  sort: AggregatedSearchSort;
  storeRaw: string | undefined;
  trimmedQuery: string | undefined;
  baseQueries: readonly string[];
  cleanAltQueries: readonly string[];
  applyGamigeRelevance: boolean;
  excludeMatchTerms: readonly string[];
  gamigeItems: readonly GamigeProduct[];
  dazogeItems: readonly DazogeSearchItem[];
}): Promise<boolean> {
  const {
    dazogeClient,
    addDazogeItems,
    resolvedStore,
    storeType,
    sort,
    storeRaw,
    trimmedQuery,
    baseQueries,
    cleanAltQueries,
    applyGamigeRelevance,
    excludeMatchTerms,
    gamigeItems,
    dazogeItems,
  } = params;

  const page1HadMore = params.dazogeHasMore;
  let dazogeHasMore = params.dazogeHasMore;
  let activeDazogeVariantsWithMore = [...params.variantsWithMore];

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
        chunk.map((req) => dazogeClient.search(req)),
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

  return dazogeHasMore;
}
