
import type { DazogeApiClient } from "../client/dazoge-client.js";
import {
  buildDazogeProductUrl,
  extractDazogeProductId,
  isStandardBarcode,
  makeDazogeCompositeId,
  parseCompositeProductId,
  type DazogeProductResponse,
  type DazogeSearchItem,
} from "../client/dazoge-types.js";
import type { GamigeApiClient } from "../client/gamige-client.js";
import type { ImpexApiClient } from "../client/impex-client.js";
import {
  buildImpexProductUrl,
  makeImpexCompositeId,
  type ImpexProductDto,
} from "../client/impex-types.js";
import type {
  GamigeCompareResponse,
  GamigeLang,
  GamigeProduct,
  GamigeProductUrlEntry,
  GamigeSort,
} from "../client/types.js";
import {
  formatCompareResult,
  formatProduct,
} from "./formatters.js";
import {
  appendUniqueHint,
  collectCompareCapabilityHints,
} from "./hints.js";
import {
  findStoreDefinition,
  isDazogeSectorSupported,
  isGamigeSectorSupported,
  isImpexSectorSupported,
  normalizeSectorFilter,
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
  CompareStoreDetail,
  FormattedCompareResult,
  FormattedProduct,
  NormalizedNutritionAnalysis,
  ProductUrls,
  SourceStatusMap,
} from "./types.js";
import { computeCheapestByStore } from "./aggregator/cheapest-by-store.js";
import {
  DAZOGE_OVERFETCH_MAX_ITEMS,
  GAMIGE_OVERFETCH_LIMIT,
  GAMIGE_POPULAR_OVERFETCH_LIMIT,
  MAX_ALT_QUERIES,
} from "./aggregator/constants.js";
import { collapseNearDuplicates } from "./aggregator/dedup.js";
import {
  dedupeImpexInternalDuplicates,
  scoreImpexProduct,
} from "./aggregator/impex-pharmacy.js";
import {
  mergeMultiSourceStorePrices,
  mergeStorePrices,
} from "./aggregator/price-merge.js";
import { runDazogeAdaptiveOverfetch } from "./aggregator/search-dazoge-overfetch.js";
import {
  appendSearchHints,
  createDazogeItemAccumulator,
  narrowProductsToStore,
  shouldTriggerAdaptiveImpexFallback,
  sortCombinedSearchResults,
} from "./aggregator/search-helpers.js";
import {
  buildExcludeMatchTerms,
  expandDecimalQueryVariants,
  matchesExcludeTerms,
  normalizeSearchText,
  sanitizeExcludeTerms,
  scoreAgainstQueries,
} from "./aggregator/search-scoring.js";
import {
  buildImpexPharmacyMeta,
  extractErrorMessage,
  interleaveMultiArrays,
  inferDazogeStoreType,
  isNotFoundError,
  rawOfferFromDazogeSearchItem,
  rawOfferFromImpexProduct,
  rawOffersFromDazogeProduct,
  rawOffersFromGamigeCompare,
  rawOffersFromGamigeProduct,
  resolveImpexQuantity,
} from "./aggregator/source-adapters.js";
import type {
  AggregatedSearchParams,
  AggregatedSearchResult,
  AggregatedSearchSort,
  PriceAggregatorOptions,
  RawStoreOffer,
} from "./aggregator/types.js";

export type {
  AggregatedBarcodeResult,
  AggregatedSearchParams,
  AggregatedSearchResult,
  AggregatedSearchSort,
  MergedStoreOffersResult,
  PriceAggregatorOptions,
  RawStoreOffer,
  SourceStoreOffers,
} from "./aggregator/types.js";
export {
  collapseNearDuplicates,
  dedupeImpexInternalDuplicates,
  expandDecimalQueryVariants,
  mergeMultiSourceStorePrices,
  mergeStorePrices,
  scoreDazogeRelevance,
  scoreImpexProduct,
  scoreQueryRelevance,
  toPharmacyLatinSkeleton,
};

import {
  scoreDazogeRelevance,
  scoreQueryRelevance,
} from "./aggregator/search-scoring.js";
import { toPharmacyLatinSkeleton } from "./aggregator/impex-pharmacy.js";

export class PriceAggregatorService {
  readonly gamigeBaseUrl: string;
  readonly dazogeBaseUrl: string;
  readonly impexBaseUrl: string;
  private readonly gamigeClient: GamigeApiClient;
  private readonly dazogeClient: DazogeApiClient | null;
  private readonly impexClient: ImpexApiClient | null;

  constructor(
    gamigeClient: GamigeApiClient,
    dazogeClient: DazogeApiClient | null = null,
    options: PriceAggregatorOptions = {},
  ) {
    this.gamigeClient = gamigeClient;
    this.dazogeClient = dazogeClient;
    this.impexClient = options.impexClient ?? null;
    this.gamigeBaseUrl = (options.gamigeBaseUrl ?? gamigeClient.baseUrl).replace(
      /\/+$/,
      "",
    );
    this.dazogeBaseUrl = (
      options.dazogeBaseUrl ??
      dazogeClient?.baseUrl ??
      "https://dazoge.info"
    ).replace(/\/+$/, "");
    this.impexBaseUrl = (
      options.impexBaseUrl ??
      this.impexClient?.baseUrl ??
      "https://myimpex.ge"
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

  private formatImpexProductAsFormattedProduct(
    product: ImpexProductDto,
  ): FormattedProduct | null {
    const offer = rawOfferFromImpexProduct(product, this.impexBaseUrl);
    if (!offer) {
      return null;
    }
    const { quantity, syntheticSize } = resolveImpexQuantity(product);
    const unitContext = { name: product.name, size: syntheticSize };
    const merged = mergeMultiSourceStorePrices(
      [{ source: "impex", offers: [offer] }],
      quantity,
      unitContext,
    );
    if (merged.priceEntries.length === 0) {
      return null;
    }
    const impexUrl = buildImpexProductUrl(this.impexBaseUrl, product.productId);
    const pricePerKgSuspected = merged.bestPrice
      ? isSuspectedWholesalePerKgPricing({
          ...unitContext,
          price: merged.bestPrice.price,
          quantity,
        })
      : false;
    const pharmacyMeta = buildImpexPharmacyMeta(product, { includeDetail: false });

    return {
      id: makeImpexCompositeId(product.productId),
      name: product.name,
      size: syntheticSize,
      category: product.categoryName,
      storeType: "pharmacy",
      barcode: null,
      url: impexUrl,
      urls: { impex: impexUrl },
      sources: ["impex"],
      image: product.imageUrl,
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
      ...(pharmacyMeta ? { pharmacyMeta } : {}),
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
      const hints = collectCompareCapabilityHints(base.product);
      return {
        ...base,
        sourceStatus,
        ...(warnings.length > 0 ? { warnings } : {}),
        ...(hints.length > 0 ? { hints } : {}),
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
    const hints = collectCompareCapabilityHints(result.product);
    if (hints.length > 0) {
      result.hints = hints;
    }

    return result;
  }

  async searchProducts(params: AggregatedSearchParams): Promise<AggregatedSearchResult> {
    const lang: GamigeLang = params.lang ?? "ka";
    const sort: AggregatedSearchSort = params.sort ?? "popular";
    const limit = params.limit ?? 60;
    const page = params.page ?? 1;
    const trimmedQuery = params.q?.trim() || undefined;
    const storeType = normalizeSectorFilter(params.storeType) ?? undefined;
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

    const shouldQueryImpexEager =
      this.impexClient !== null &&
      Boolean(trimmedQuery) &&
      !category &&
      !allStores &&
      (resolvedStore !== null
        ? resolvedStore.sources.includes("impex")
        : isImpexSectorSupported(storeType));

    const canAdaptiveImpexFallback =
      this.impexClient !== null &&
      !shouldQueryImpexEager &&
      Boolean(trimmedQuery) &&
      !category &&
      !allStores &&
      !storeType &&
      !resolvedStore;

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

    const impexShouldOverfetch = page * limit <= 100;
    const impexPageSize = impexShouldOverfetch
      ? Math.min(100, Math.max(limit, 60))
      : Math.min(100, limit);
    const impexPageNumber = impexShouldOverfetch ? 1 : page;
    const impexQueryVariants: string[] = [];
    const seenImpexVariants = new Set<string>();
    for (const baseQuery of baseQueries) {
      const normalized = baseQuery.replace(/(\d),(\d)/g, "$1.$2").trim();
      const key = normalized.toLowerCase();
      if (normalized && !seenImpexVariants.has(key)) {
        seenImpexVariants.add(key);
        impexQueryVariants.push(normalized);
      }
    }

    const gamigeFetchLimit = shouldOverfetchGamige
      ? Math.max(limit, GAMIGE_OVERFETCH_LIMIT)
      : limit;
    const gamigeFetchPage = shouldOverfetchGamige ? 1 : page;
    const dazogeFetchPage = shouldOverfetchDazoge ? 1 : page;

    const sourceStatus: SourceStatusMap = {
      gamige: shouldQueryGamige ? "ok" : "skipped",
      dazoge: shouldQueryDazoge ? "ok" : "skipped",
      ...(this.impexClient !== null
        ? { impex: shouldQueryImpexEager ? "ok" : "skipped" }
        : {}),
    };
    const warnings: string[] = [];
    const hints: string[] = [];

    if (
      resolvedStore &&
      resolvedStore.sources.length === 1 &&
      resolvedStore.sources[0] === "impex" &&
      !this.impexClient
    ) {
      warnings.push("myimpex.ge is currently disabled.");
    }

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

    const runImpexSearch = () =>
      Promise.allSettled(
        this.impexClient
          ? impexQueryVariants.map((variant) =>
              this.impexClient!.search({
                query: variant,
                pageNumber: impexPageNumber,
                pageSize: impexPageSize,
                // Always fetch Impex's recommended order; price_asc buries relevant matches under OR-split noise.
                sortingOptionId: 3,
              }),
            )
          : [],
      );

    let impexQueried = shouldQueryImpexEager;
    const [gamigeSettledList, dazogeSettledList, eagerImpexSettledList] =
      await Promise.all([
        Promise.allSettled(gamigeTasks),
        Promise.allSettled(dazogeTasks),
        shouldQueryImpexEager ? runImpexSearch() : Promise.resolve([]),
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

    const dazogeAccumulator = createDazogeItemAccumulator();
    let dazogeItems = dazogeAccumulator.items;
    const addDazogeItems = dazogeAccumulator.addItems;
    let dazogeHasMore = false;
    const dazogeVariantsWithMore: string[] = [];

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

    if (
      canAdaptiveImpexFallback &&
      shouldTriggerAdaptiveImpexFallback({
        gamigeItems,
        dazogeItems,
        trimmedQuery,
        baseQueries,
      })
    ) {
      impexQueried = true;
      sourceStatus.impex = "ok";
    }

    const impexSettledList = shouldQueryImpexEager
      ? eagerImpexSettledList
      : impexQueried
        ? await runImpexSearch()
        : [];

    let impexItems: ImpexProductDto[] = [];
    const seenImpexIds = new Set<number>();
    let impexTotal = 0;
    let impexHasMore = false;

    if (impexQueried) {
      let impexSucceeded = 0;
      let impexFirstError: unknown = null;
      let maxImpexTotal = 0;

      for (const settled of impexSettledList) {
        if (settled.status === "fulfilled" && settled.value) {
          impexSucceeded += 1;
          const respProducts = settled.value.products ?? [];
          for (const item of respProducts) {
            if (!item.inStock) continue;
            if (!seenImpexIds.has(item.productId)) {
              seenImpexIds.add(item.productId);
              impexItems.push(item);
            }
          }
          const respTotal = settled.value.totalCount ?? respProducts.length;
          if (respTotal > maxImpexTotal) {
            maxImpexTotal = respTotal;
          }
          const iPage = settled.value.pageNumber ?? impexPageNumber;
          const iSize = settled.value.pageSize ?? impexPageSize;
          const iTotalPages = settled.value.totalPages ?? 0;
          if (iTotalPages > iPage || iPage * iSize < respTotal) {
            impexHasMore = true;
          }
        } else if (settled.status === "rejected") {
          impexFirstError = impexFirstError ?? settled.reason;
        }
      }

      if (impexSucceeded > 0) {
        impexTotal = Math.max(maxImpexTotal, impexItems.length);
      } else {
        sourceStatus.impex = "error";
        firstError = firstError ?? impexFirstError;
        warnings.push(
          `myimpex.ge search failed: ${extractErrorMessage(impexFirstError)}`,
        );
      }
    }

    const queriedCount =
      (shouldQueryGamige ? 1 : 0) +
      (shouldQueryDazoge ? 1 : 0) +
      (impexQueried ? 1 : 0);
    const failedCount =
      (sourceStatus.gamige === "error" ? 1 : 0) +
      (sourceStatus.dazoge === "error" ? 1 : 0) +
      (sourceStatus.impex === "error" ? 1 : 0);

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
    if (
      shouldOverfetchDazoge &&
      this.dazogeClient &&
      sourceStatus.dazoge === "ok"
    ) {
      dazogeHasMore = await runDazogeAdaptiveOverfetch({
        dazogeClient: this.dazogeClient,
        dazogeHasMore,
        variantsWithMore: dazogeVariantsWithMore,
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
      });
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

    const dedupedImpex = dedupeImpexInternalDuplicates(impexItems);
    const scoredImpex = dedupedImpex.map((item) => ({
      item,
      ...scoreImpexProduct(item, baseQueries),
    }));
    const impexHasFullTokenMatch = scoredImpex.some((entry) => entry.matchedAllTokens);

    const hasRelevantAnywhere =
      (applyGamigeRelevance && scoredGamige.some((entry) => entry.score >= 1)) ||
      scoredDazoge.some((entry) => entry.score >= 1) ||
      scoredImpex.some((entry) => entry.score >= 1);

    const filteredGamige =
      applyGamigeRelevance && hasRelevantAnywhere
        ? scoredGamige.filter((entry) => entry.score >= 1)
        : scoredGamige;

    const filteredDazoge = hasRelevantAnywhere
      ? scoredDazoge.filter((entry) => entry.score >= 1)
      : scoredDazoge;

    const filteredImpex = impexHasFullTokenMatch
      ? scoredImpex.filter((entry) => entry.matchedAllTokens)
      : hasRelevantAnywhere
        ? scoredImpex.filter((entry) => entry.score >= 1)
        : scoredImpex;

    const impexNoiseFiltered = filteredImpex.length < scoredImpex.length;
    if (impexNoiseFiltered) {
      impexTotal = filteredImpex.length;
      impexHasMore = false;
    }

    filteredDazoge.sort((a, b) => b.score - a.score);
    filteredImpex.sort((a, b) => b.score - a.score);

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

    const impexFormatted: FormattedProduct[] = [];
    for (const { item, score } of filteredImpex) {
      const formatted = this.formatImpexProductAsFormattedProduct(item);
      if (!formatted) continue;
      impexFormatted.push(formatted);
      scoreMap.set(formatted, score);
      const { quantity } = resolveImpexQuantity(item);
      quantityMap.set(formatted, quantity);
      if (formatted.cheapestStore) {
        const exact = computeExactComparableUnitPrice(
          formatted.cheapestStore.price,
          quantity,
          { name: formatted.name, size: formatted.size },
        );
        if (exact !== null) {
          exactUnitMap.set(formatted, exact);
        }
      }
    }

    let combined: FormattedProduct[];
    if (sort === "popular") {
      // Multi-source matched items first, then interleave remaining gamige, dazoge, and impex.
      const matched = gamigeFormatted.filter((_, idx) => mergedIndices.has(idx));
      const gamigeOnly = gamigeFormatted.filter((_, idx) => !mergedIndices.has(idx));
      combined = [
        ...matched,
        ...interleaveMultiArrays([gamigeOnly, dazogeStandalone, impexFormatted]),
      ];
    } else {
      combined = [...gamigeFormatted, ...dazogeStandalone, ...impexFormatted];
    }

    if (allStores) {
      combined = combined.filter(
        (item) =>
          new Set(item.prices.map((p) => p.store)).size >= 2 ||
          (item.storeCount ?? 0) >= 2,
      );
    }

    if (resolvedStore !== null) {
      combined = narrowProductsToStore({
        combined,
        canonicalStoreName: resolvedStore.canonicalName,
        scoreMap,
        quantityMap,
        exactUnitMap,
      });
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
    const dominantFamily = sortCombinedSearchResults({
      combined,
      sort,
      applyRelevanceTiering,
      scoreMap,
      exactUnitMap,
    });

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
    if (sourceStatus.impex === "ok") activeSources.push("impex");

    const shouldSliceByOffset =
      shouldOverfetchGamige ||
      shouldOverfetchDazoge ||
      (impexQueried && impexShouldOverfetch);
    const offset = shouldSliceByOffset ? (page - 1) * limit : 0;
    const sliced = shouldSliceByOffset
      ? combined.slice(offset, offset + limit)
      : combined.slice(0, limit);
    const total = Math.max(
      gamigeTotal + dazogeStandalone.length + impexTotal,
      combined.length,
    );
    const hasMore = shouldSliceByOffset
      ? gamigeHasMore || dazogeHasMore || impexHasMore || combined.length > offset + limit
      : gamigeHasMore || dazogeHasMore || impexHasMore || combined.length > limit;

    appendSearchHints({
      hints,
      sort,
      hasMore,
      category,
      hasDazogeClient: this.dazogeClient !== null,
      hasImpexClient: this.impexClient !== null,
      storeType,
      resolvedStore,
      trimmedQuery,
      page,
      storeRaw,
      allStores,
      combined,
      sliced,
      cheapestByStore,
    });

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
      ...(this.impexClient !== null ? { impex: "skipped" as const } : {}),
    };
    const warnings: string[] = [];

    if (parsed.source === "impex") {
      if (!this.impexClient) {
        throw new Error(
          `Product '${productId}' is hosted on myimpex.ge, which is currently disabled.`,
        );
      }
      sourceStatus.impex = "ok";
      const impexProduct = await this.impexClient.getProduct(parsed.rawId);
      if (!impexProduct) {
        throw new Error(
          `Product '${productId}' was not found on myimpex.ge.`,
        );
      }
      const offer = rawOfferFromImpexProduct(impexProduct, this.impexBaseUrl);
      if (!offer) {
        throw new Error(
          `Product '${productId}' on myimpex.ge does not have a valid price.`,
        );
      }
      const { quantity, syntheticSize } = resolveImpexQuantity(impexProduct);
      const unitContext = { name: impexProduct.name, size: syntheticSize };
      const merged = mergeMultiSourceStorePrices(
        [{ source: "impex", offers: [offer] }],
        quantity,
        unitContext,
      );
      const impexUrl = buildImpexProductUrl(
        this.impexBaseUrl,
        impexProduct.productId,
      );
      const pharmacyMeta = buildImpexPharmacyMeta(impexProduct, {
        includeDetail: true,
      });

      const product: FormattedCompareResult["product"] = {
        id: makeImpexCompositeId(impexProduct.productId),
        name: impexProduct.name,
        size: syntheticSize,
        category: impexProduct.categoryName,
        storeType: "pharmacy",
        barcode: null,
        url: impexUrl,
        urls: { impex: impexUrl },
        sources: ["impex"],
        image: impexProduct.imageUrl,
        priceTrend: null,
        ...(pharmacyMeta ? { pharmacyMeta } : {}),
      };
      const hints = collectCompareCapabilityHints(product);

      return {
        product,
        currency: "GEL",
        bestPrice: merged.bestPrice,
        unitPrice: merged.bestPrice
          ? computeUnitPrice(merged.bestPrice.price, quantity, unitContext)
          : null,
        priceSpread: merged.comparePriceSpread,
        priceConflicts: merged.priceConflicts,
        stores: merged.stores,
        sourceStatus,
        ...(hints.length > 0 ? { hints } : {}),
      };
    }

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
      ...(this.impexClient !== null ? { impex: "skipped" as const } : {}),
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
      ...(this.impexClient !== null ? { impex: "skipped" as const } : {}),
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
        hints: [
          "Barcode not found in tracked chains; try searching by product name or briefly offer to search the web.",
        ],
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

    const hints: string[] = [];
    if (comparison?.hints) {
      for (const hint of comparison.hints) {
        appendUniqueHint(hints, hint);
      }
    }
    for (const hint of collectCompareCapabilityHints(formattedProduct)) {
      appendUniqueHint(hints, hint);
    }

    return {
      found: true,
      barcode: trimmed,
      currency: "GEL",
      sources: activeSources,
      sourceStatus,
      warnings,
      ...(hints.length > 0 ? { hints } : {}),
      product: formattedProduct,
      comparison,
      nutrition,
    };
  }
}
