import {
  computeIsOpenNowTbilisi,
  haversineDistanceKm,
  IMPEX_CANONICAL_STORE,
  type ImpexBranchDto,
} from "../client/impex-types.js";
import type {
  GamigeBranchEntry,
  GamigeCompareResponse,
  GamigeFuelResponse,
  GamigeMobileOperatorsResponse,
  GamigeProduct,
  GamigeProductUrlEntry,
  GamigeRawAnalysisResponse,
} from "../client/types.js";
import { canonicalizeStoreName } from "./store-registry.js";
import {
  computeUnitPrice,
  isSuspectedWholesalePerKgPricing,
  parseProductQuantity,
} from "./unit-price.js";
import type {
  AggregatedBarcodeResult,
  BestDiscount,
  CompactBarcodeResult,
  CompactCompareProduct,
  CompactCompareResult,
  CompactCompareStore,
  CompactDiscountProduct,
  CompactSearchProduct,
  CompactStorePrice,
  CompareStoreDetail,
  FormattedBranch,
  FormattedCategoriesResult,
  FormattedCategory,
  FormattedCompareResult,
  FormattedFuelPrice,
  FormattedFuelResult,
  FormattedMobileOffer,
  FormattedMobilePackage,
  FormattedMobileTariffsResult,
  FormattedProduct,
  NormalizedNutritionAnalysis,
  NormalizedNutritionValues,
  PriceSpread,
  StorePriceEntry,
} from "./types.js";

export function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

export function buildGamigeProductUrl(
  baseUrl: string,
  product: Pick<GamigeProduct, "id" | "slug">,
): string {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  if (product.slug && product.slug.trim() !== "") {
    return `${normalizedBase}/p/${encodeURIComponent(product.slug.trim())}`;
  }
  return `${normalizedBase}/?p=${encodeURIComponent(product.id)}`;
}

export function computeDiscount(
  price: number,
  oldPrice: number | null | undefined,
): {
  oldPrice: number | null;
  discountAmount: number | null;
  discountPercent: number | null;
} {
  if (
    oldPrice === null ||
    oldPrice === undefined ||
    !Number.isFinite(oldPrice) ||
    oldPrice <= price
  ) {
    return { oldPrice: null, discountAmount: null, discountPercent: null };
  }
  const discountAmount = roundMoney(oldPrice - price);
  const discountPercent = roundMoney(((oldPrice - price) / oldPrice) * 100);
  return {
    oldPrice: roundMoney(oldPrice),
    discountAmount,
    discountPercent,
  };
}

export function formatProduct(
  product: GamigeProduct,
  baseUrl: string,
): FormattedProduct {
  const byStore = new Map<string, { price: number; oldPrice: number | null }>();

  for (const [rawStore, rawPrice] of Object.entries(product.prices ?? {})) {
    if (typeof rawPrice !== "number" || !Number.isFinite(rawPrice) || rawPrice <= 0) {
      continue;
    }
    const store = canonicalizeStoreName(rawStore);
    const price = roundMoney(rawPrice);
    if (price <= 0) {
      continue;
    }
    const oldRaw = product.oldPrices?.[rawStore];
    const oldPrice =
      typeof oldRaw === "number" && Number.isFinite(oldRaw) && oldRaw > price
        ? roundMoney(oldRaw)
        : null;

    const existing = byStore.get(store);
    if (!existing || price < existing.price) {
      byStore.set(store, {
        price,
        oldPrice: oldPrice ?? existing?.oldPrice ?? null,
      });
    } else if (existing.oldPrice === null && oldPrice !== null) {
      existing.oldPrice = oldPrice;
    }
  }

  const rawEntries = [...byStore.entries()].sort(
    (a, b) => a[1].price - b[1].price || a[0].localeCompare(b[0], "ka"),
  );

  const cheapestEntry = rawEntries[0];
  const highestEntry = rawEntries[rawEntries.length - 1];
  const minPrice = cheapestEntry ? cheapestEntry[1].price : null;

  let bestDiscount: BestDiscount | null = null;
  const unitContext = { name: product.name, size: product.size };
  const quantity = parseProductQuantity({
    size: product.size,
    name: product.name,
    storeType: product.storeType,
  });

  const prices: StorePriceEntry[] = rawEntries.map(([store, entry]) => {
    const price = entry.price;
    const discount = computeDiscount(price, entry.oldPrice);

    if (
      discount.oldPrice !== null &&
      discount.discountAmount !== null &&
      discount.discountPercent !== null
    ) {
      if (!bestDiscount || discount.discountPercent > bestDiscount.discountPercent) {
        bestDiscount = {
          store,
          price,
          oldPrice: discount.oldPrice,
          discountAmount: discount.discountAmount,
          discountPercent: discount.discountPercent,
        };
      }
    }

    return {
      store,
      price,
      oldPrice: discount.oldPrice,
      discountAmount: discount.discountAmount,
      discountPercent: discount.discountPercent,
      deltaFromCheapest: minPrice !== null ? roundMoney(price - minPrice) : 0,
      unitPrice: computeUnitPrice(price, quantity, unitContext),
      sources: ["gamige"],
    };
  });

  let storeSpread: PriceSpread | null = null;
  if (
    cheapestEntry &&
    highestEntry &&
    rawEntries.length >= 2 &&
    highestEntry[1].price > cheapestEntry[1].price
  ) {
    const amount = roundMoney(highestEntry[1].price - cheapestEntry[1].price);
    const percent = roundMoney((amount / highestEntry[1].price) * 100);
    storeSpread = { amount, percent };
  }

  const gamigeUrl = buildGamigeProductUrl(baseUrl, product);
  const pricePerKgSuspected = cheapestEntry
    ? isSuspectedWholesalePerKgPricing({
        ...unitContext,
        price: cheapestEntry[1].price,
        quantity,
      })
    : false;

  return {
    id: String(product.id),
    name: product.name,
    size: product.size?.trim() ? product.size.trim() : null,
    category: product.category?.trim() ? product.category.trim() : null,
    storeType: product.storeType?.trim() ? product.storeType.trim() : null,
    barcode: product.barcode?.trim() ? product.barcode.trim() : null,
    url: gamigeUrl,
    urls: { gamige: gamigeUrl },
    sources: ["gamige"],
    image: product.image?.trim() ? product.image.trim() : null,
    priceTrend: product.priceTrend?.trim() ? product.priceTrend.trim() : null,
    cheapestStore: cheapestEntry
      ? { store: cheapestEntry[0], price: cheapestEntry[1].price }
      : null,
    highestPrice: highestEntry
      ? { store: highestEntry[0], price: highestEntry[1].price }
      : null,
    unitPrice: cheapestEntry
      ? computeUnitPrice(cheapestEntry[1].price, quantity, unitContext)
      : null,
    storeSpread,
    bestDiscount,
    prices,
    ...(pricePerKgSuspected ? { pricePerKgSuspected: true } : {}),
  };
}

export function formatCompactSearchProduct(
  product: FormattedProduct,
): CompactSearchProduct {
  const prices: CompactStorePrice[] = product.prices.map((entry) => {
    const compactEntry: CompactStorePrice = {
      store: entry.store,
      price: entry.price,
    };
    if (entry.oldPrice !== null) {
      compactEntry.oldPrice = entry.oldPrice;
    }
    if (entry.priceConflict) {
      compactEntry.priceConflict = true;
    }
    return compactEntry;
  });

  const compact: CompactSearchProduct = {
    id: product.id,
    name: product.name,
    cheapestStore: product.cheapestStore,
    prices,
    url: product.url,
    sources: product.sources,
  };

  if (product.size) {
    compact.size = product.size;
  }
  if (product.category) {
    compact.category = product.category;
  }
  if (product.barcode) {
    compact.barcode = product.barcode;
  }
  if (product.unitPrice) {
    compact.unitPrice = product.unitPrice.label;
  }
  if (product.pricePerKgSuspected) {
    compact.pricePerKgSuspected = true;
  }
  if (product.bestDiscount) {
    compact.bestDiscount = {
      store: product.bestDiscount.store,
      price: product.bestDiscount.price,
      oldPrice: product.bestDiscount.oldPrice,
      discountPercent: product.bestDiscount.discountPercent,
    };
  }
  if (typeof product.storeCount === "number" && product.storeCount > 1) {
    compact.storeCount = product.storeCount;
  }
  if (product.priceConflicts && product.priceConflicts.length > 0) {
    compact.priceConflicts = product.priceConflicts;
  }
  if (product.pharmacyMeta) {
    compact.pharmacyMeta = product.pharmacyMeta;
  }

  return compact;
}

export function formatCompactDiscountProduct(
  product: FormattedProduct,
): CompactDiscountProduct {
  const compact: CompactDiscountProduct = formatCompactSearchProduct(product);
  if (product.storeSpread !== null) {
    compact.storeSpread = product.storeSpread;
  }
  return compact;
}

function buildCompactCompareProduct(
  product: Pick<
    FormattedCompareResult["product"],
    | "id"
    | "name"
    | "size"
    | "category"
    | "storeType"
    | "barcode"
    | "url"
    | "urls"
    | "sources"
    | "pharmacyMeta"
  >,
): CompactCompareProduct {
  const compact: CompactCompareProduct = {
    id: product.id,
    name: product.name,
    url: product.url,
    urls: product.urls,
    sources: product.sources,
  };
  if (product.size) {
    compact.size = product.size;
  }
  if (product.category) {
    compact.category = product.category;
  }
  if (product.storeType) {
    compact.storeType = product.storeType;
  }
  if (product.barcode) {
    compact.barcode = product.barcode;
  }
  if (product.pharmacyMeta) {
    compact.pharmacyMeta = product.pharmacyMeta;
  }
  return compact;
}

function buildCompactCompareStore(entry: CompareStoreDetail): CompactCompareStore {
  const compact: CompactCompareStore = {
    store: entry.store,
    price: entry.price,
    delta: entry.delta,
    inStock: entry.inStock,
    sources: entry.sources,
  };
  if (entry.oldPrice !== null) {
    compact.oldPrice = entry.oldPrice;
  }
  if (entry.discountAmount !== null) {
    compact.discountAmount = entry.discountAmount;
  }
  if (entry.discountPercent !== null) {
    compact.discountPercent = entry.discountPercent;
  }
  if (entry.unitPrice) {
    compact.unitPrice = entry.unitPrice.label;
  }
  if (entry.url) {
    compact.url = entry.url;
  }
  if (entry.tradeInPrice !== null) {
    compact.tradeInPrice = entry.tradeInPrice;
  }
  if (entry.priceConflict) {
    compact.priceConflict = true;
  }
  return compact;
}

export function formatCompactCompareResult(
  result: FormattedCompareResult,
): CompactCompareResult {
  const compact: CompactCompareResult = {
    product: buildCompactCompareProduct(result.product),
    currency: result.currency,
    bestPrice: result.bestPrice,
    stores: result.stores.map(buildCompactCompareStore),
  };
  if (result.unitPrice) {
    compact.unitPrice = result.unitPrice.label;
  }
  if (result.priceSpread !== null) {
    compact.priceSpread = result.priceSpread;
  }
  if (result.priceConflicts.length > 0) {
    compact.priceConflicts = result.priceConflicts;
  }
  if (result.sourceStatus) {
    compact.sourceStatus = result.sourceStatus;
  }
  if (result.warnings && result.warnings.length > 0) {
    compact.warnings = result.warnings;
  }
  if (result.hints && result.hints.length > 0) {
    compact.hints = result.hints;
  }
  return compact;
}

export function formatCompactBarcodeResult(
  result: AggregatedBarcodeResult,
): CompactBarcodeResult {
  const base: CompactBarcodeResult = {
    found: result.found && result.product !== null,
    barcode: result.barcode,
    currency: result.currency,
    sources: result.sources,
    sourceStatus: result.sourceStatus,
    product: null,
  };

  if (!result.found || !result.product) {
    if (result.nutrition !== null) {
      base.nutrition = result.nutrition;
    }
    if (result.warnings.length > 0) {
      base.warnings = result.warnings;
    }
    if (result.hints && result.hints.length > 0) {
      base.hints = result.hints;
    }
    return base;
  }

  const product = result.product;
  const useComparison =
    result.comparison !== null &&
    result.comparison.product.sources.length >= product.sources.length;

  let comparisonHints: string[] | undefined;

  if (useComparison && result.comparison) {
    const compactCmp = formatCompactCompareResult(result.comparison);
    comparisonHints = compactCmp.hints;
    const mergedProduct: CompactCompareProduct = {
      ...compactCmp.product,
      ...(compactCmp.product.size === undefined && product.size
        ? { size: product.size }
        : {}),
      ...(compactCmp.product.category === undefined && product.category
        ? { category: product.category }
        : {}),
      ...(compactCmp.product.storeType === undefined && product.storeType
        ? { storeType: product.storeType }
        : {}),
      ...(compactCmp.product.barcode === undefined && product.barcode
        ? { barcode: product.barcode }
        : {}),
      ...(compactCmp.product.pharmacyMeta === undefined && product.pharmacyMeta
        ? { pharmacyMeta: product.pharmacyMeta }
        : {}),
    };
    base.product = mergedProduct;
    base.bestPrice = compactCmp.bestPrice;
    if (compactCmp.unitPrice !== undefined) {
      base.unitPrice = compactCmp.unitPrice;
    }
    if (compactCmp.priceSpread !== undefined) {
      base.priceSpread = compactCmp.priceSpread;
    }
    if (compactCmp.priceConflicts !== undefined) {
      base.priceConflicts = compactCmp.priceConflicts;
    }
    base.stores = compactCmp.stores;
  } else {
    base.product = buildCompactCompareProduct(product);
    base.bestPrice = product.cheapestStore;
    if (product.unitPrice) {
      base.unitPrice = product.unitPrice.label;
    }
    if (
      product.storeSpread &&
      product.cheapestStore &&
      product.highestPrice
    ) {
      base.priceSpread = {
        minPrice: product.cheapestStore.price,
        maxPrice: product.highestPrice.price,
        savingsAmount: product.storeSpread.amount,
        savingsPercent: product.storeSpread.percent,
      };
    }
    if (product.priceConflicts && product.priceConflicts.length > 0) {
      base.priceConflicts = product.priceConflicts;
    }
    base.stores = product.prices.map((entry) => {
      const store: CompactCompareStore = {
        store: entry.store,
        price: entry.price,
        delta: entry.deltaFromCheapest,
        inStock: true,
        sources: entry.sources,
      };
      if (entry.oldPrice !== null) {
        store.oldPrice = entry.oldPrice;
      }
      if (entry.discountAmount !== null) {
        store.discountAmount = entry.discountAmount;
      }
      if (entry.discountPercent !== null) {
        store.discountPercent = entry.discountPercent;
      }
      if (entry.unitPrice) {
        store.unitPrice = entry.unitPrice.label;
      }
      if (entry.priceConflict) {
        store.priceConflict = true;
      }
      return store;
    });
  }

  if (product.bestDiscount !== null) {
    base.bestDiscount = product.bestDiscount;
  }
  if (result.nutrition !== null) {
    base.nutrition = result.nutrition;
  }
  if (result.warnings.length > 0) {
    base.warnings = result.warnings;
  }
  const mergedHints = new Set<string>();
  if (result.hints) {
    for (const hint of result.hints) {
      if (hint) mergedHints.add(hint);
    }
  }
  if (comparisonHints) {
    for (const hint of comparisonHints) {
      if (hint) mergedHints.add(hint);
    }
  }
  if (mergedHints.size > 0) {
    base.hints = [...mergedHints];
  }

  return base;
}

export function formatCompareResult(
  compare: GamigeCompareResponse,
  urls: GamigeProductUrlEntry[],
  baseUrl: string,
): FormattedCompareResult {
  const exactUrlMap = new Map<string, GamigeProductUrlEntry>();
  const lowerUrlMap = new Map<string, GamigeProductUrlEntry>();
  const canonicalUrlMap = new Map<string, GamigeProductUrlEntry>();

  for (const entry of urls) {
    exactUrlMap.set(entry.store, entry);
    lowerUrlMap.set(entry.store.trim().toLowerCase(), entry);
    canonicalUrlMap.set(canonicalizeStoreName(entry.store), entry);
  }

  const validOld = (price: number, oldRaw: number | null | undefined): number | null =>
    typeof oldRaw === "number" && Number.isFinite(oldRaw) && oldRaw > price
      ? roundMoney(oldRaw)
      : null;

  interface DedupedCompareEntry {
    store: string;
    price: number;
    oldPrice: number | null;
    inStock: boolean;
    url: string | null;
    tradeInPrice: number | null;
  }

  const byCanonicalStore = new Map<string, DedupedCompareEntry>();
  for (const entry of compare.stores ?? []) {
    if (
      typeof entry.price !== "number" ||
      !Number.isFinite(entry.price) ||
      entry.price <= 0
    ) {
      continue;
    }
    const price = roundMoney(entry.price);
    if (price <= 0) {
      continue;
    }

    const canonicalStore = canonicalizeStoreName(entry.store);
    const urlEntry =
      exactUrlMap.get(entry.store) ??
      lowerUrlMap.get(entry.store.trim().toLowerCase()) ??
      canonicalUrlMap.get(canonicalStore);

    const incoming: DedupedCompareEntry = {
      store: canonicalStore,
      price,
      oldPrice: validOld(price, entry.oldPrice ?? compare.product.oldPrices?.[entry.store]),
      inStock: Boolean(entry.inStock),
      url: urlEntry?.url?.trim() ? urlEntry.url.trim() : null,
      tradeInPrice:
        typeof urlEntry?.trade_in_price === "number" &&
        Number.isFinite(urlEntry.trade_in_price)
          ? roundMoney(urlEntry.trade_in_price)
          : null,
    };

    const existing = byCanonicalStore.get(canonicalStore);
    if (!existing) {
      byCanonicalStore.set(canonicalStore, incoming);
      continue;
    }

    const incomingWins =
      incoming.inStock !== existing.inStock
        ? incoming.inStock
        : incoming.price < existing.price;

    if (incomingWins) {
      byCanonicalStore.set(canonicalStore, {
        ...incoming,
        url: incoming.url ?? existing.url,
        tradeInPrice: incoming.tradeInPrice ?? existing.tradeInPrice,
        oldPrice: incoming.oldPrice ?? validOld(incoming.price, existing.oldPrice),
      });
    } else {
      byCanonicalStore.set(canonicalStore, {
        ...existing,
        url: existing.url ?? incoming.url,
        tradeInPrice: existing.tradeInPrice ?? incoming.tradeInPrice,
        oldPrice: existing.oldPrice ?? validOld(existing.price, incoming.oldPrice),
      });
    }
  }

  const sortedEntries = [...byCanonicalStore.values()].sort(
    (a, b) =>
      Number(b.inStock) - Number(a.inStock) ||
      a.price - b.price ||
      a.store.localeCompare(b.store, "ka"),
  );

  const inStockEntries = sortedEntries.filter((e) => e.inStock);
  const activePool = inStockEntries.length > 0 ? inStockEntries : sortedEntries;
  const minPrice = activePool[0]?.price;

  const unitContext = {
    name: compare.product.name,
    size: compare.product.size,
  };
  const quantity = parseProductQuantity({
    size: compare.product.size,
    name: compare.product.name,
    storeType: compare.product.storeType,
  });

  const stores: CompareStoreDetail[] = sortedEntries.map((entry) => {
    const discount = computeDiscount(entry.price, entry.oldPrice);
    const delta = minPrice !== undefined ? roundMoney(entry.price - minPrice) : 0;

    return {
      store: entry.store,
      price: entry.price,
      oldPrice: discount.oldPrice,
      discountAmount: discount.discountAmount,
      discountPercent: discount.discountPercent,
      delta,
      unitPrice: computeUnitPrice(entry.price, quantity, unitContext),
      inStock: entry.inStock,
      url: entry.url,
      tradeInPrice: entry.tradeInPrice,
      sources: ["gamige"],
    };
  });

  const firstActive = activePool[0];
  const lastActive = activePool[activePool.length - 1];

  const hasValidUpstreamBestPrice =
    compare.bestPrice !== null &&
    compare.bestPrice !== undefined &&
    typeof compare.bestPrice.price === "number" &&
    Number.isFinite(compare.bestPrice.price) &&
    roundMoney(compare.bestPrice.price) > 0;

  const bestPrice = firstActive
    ? { store: firstActive.store, price: firstActive.price }
    : hasValidUpstreamBestPrice
      ? {
          store: canonicalizeStoreName(compare.bestPrice!.store),
          price: roundMoney(compare.bestPrice!.price),
        }
      : null;

  let priceSpread: FormattedCompareResult["priceSpread"] = null;
  const distinctStores = new Set(activePool.map((s) => s.store)).size;
  if (
    firstActive &&
    lastActive &&
    distinctStores >= 2 &&
    lastActive.price > firstActive.price
  ) {
    const savingsAmount = roundMoney(lastActive.price - firstActive.price);
    const savingsPercent = roundMoney((savingsAmount / lastActive.price) * 100);
    priceSpread = {
      minPrice: firstActive.price,
      maxPrice: lastActive.price,
      savingsAmount,
      savingsPercent,
    };
  }

  const gamigeUrl = buildGamigeProductUrl(baseUrl, compare.product);

  return {
    product: {
      id: String(compare.product.id),
      name: compare.product.name,
      size: compare.product.size?.trim() ? compare.product.size.trim() : null,
      category: compare.product.category?.trim() ? compare.product.category.trim() : null,
      storeType: compare.product.storeType?.trim() ? compare.product.storeType.trim() : null,
      barcode: compare.product.barcode?.trim() ? compare.product.barcode.trim() : null,
      url: gamigeUrl,
      urls: { gamige: gamigeUrl },
      sources: ["gamige"],
      image: compare.product.image?.trim() ? compare.product.image.trim() : null,
      priceTrend: compare.product.priceTrend?.trim() ? compare.product.priceTrend.trim() : null,
    },
    currency: "GEL",
    bestPrice,
    unitPrice: bestPrice
      ? computeUnitPrice(bestPrice.price, quantity, unitContext)
      : null,
    priceSpread,
    priceConflicts: [],
    stores,
  };
}

export function emptyNutritionAnalysis(
  partial: {
    barcode?: string | null;
    name?: string | null;
    source?: "barcode" | "name" | null;
    reason?: string | null;
  } = {},
): NormalizedNutritionAnalysis {
  return {
    found: false,
    source: partial.source ?? null,
    barcode: partial.barcode ?? null,
    name: partial.name ?? null,
    brand: null,
    image: null,
    nutrition: null,
    nutriscore: null,
    nova: null,
    novaDescription: null,
    yukaScore: null,
    healthScore: null,
    verdict: null,
    betterThan: null,
    ingredients: null,
    ingredientRisks: [],
    allergens: [],
    badges: [],
    aiAnalysis: null,
    partialData: null,
    nameBasedAnalysis: null,
    reason: partial.reason ?? null,
  };
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

export function normalizeNutritionAnalysis(
  raw: GamigeRawAnalysisResponse | null | undefined,
  meta: {
    barcode?: string | null;
    name?: string | null;
    source: "barcode" | "name";
  },
): NormalizedNutritionAnalysis {
  if (!raw || raw.found !== true) {
    return emptyNutritionAnalysis({
      barcode: raw?.barcode ?? meta.barcode ?? null,
      name: raw?.name ?? meta.name ?? null,
      source: meta.source,
      reason: "Analysis data not found",
    });
  }

  let nutrition: NormalizedNutritionValues | null = null;
  if (raw.nutrition && typeof raw.nutrition === "object") {
    const candidate: NormalizedNutritionValues = {
      calories: finiteOrNull(raw.nutrition.calories),
      sugar: finiteOrNull(raw.nutrition.sugar),
      fat: finiteOrNull(raw.nutrition.fat),
      salt: finiteOrNull(raw.nutrition.salt),
      protein: finiteOrNull(raw.nutrition.protein),
      fiber: finiteOrNull(raw.nutrition.fiber),
      carbs: finiteOrNull(raw.nutrition.carbs),
      saturatedFat: finiteOrNull(raw.nutrition.saturated_fat),
    };
    const hasAnyValue = Object.values(candidate).some((v) => v !== null);
    nutrition = hasAnyValue ? candidate : null;
  }

  const verdict =
    raw.verdict &&
    typeof raw.verdict === "object" &&
    typeof raw.verdict.text === "string"
      ? {
          emoji: typeof raw.verdict.emoji === "string" ? raw.verdict.emoji : "",
          text: raw.verdict.text,
          color: typeof raw.verdict.color === "string" ? raw.verdict.color : "",
        }
      : null;

  return {
    found: true,
    source: meta.source,
    barcode: stringOrNull(raw.barcode) ?? meta.barcode ?? null,
    name: stringOrNull(raw.name) ?? meta.name ?? null,
    brand: stringOrNull(raw.brand),
    image: stringOrNull(raw.image),
    nutrition,
    nutriscore: stringOrNull(raw.nutriscore),
    nova: finiteOrNull(raw.nova),
    novaDescription: stringOrNull(raw.novaDescription),
    yukaScore: finiteOrNull(raw.yukaScore),
    healthScore: finiteOrNull(raw.healthScore),
    verdict,
    betterThan:
      typeof raw.betterThan === "string" || typeof raw.betterThan === "number"
        ? raw.betterThan
        : null,
    ingredients: stringOrNull(raw.ingredients),
    ingredientRisks: Array.isArray(raw.ingredientRisks) ? raw.ingredientRisks : [],
    allergens: Array.isArray(raw.allergens)
      ? raw.allergens.filter((a): a is string => typeof a === "string")
      : [],
    badges: Array.isArray(raw.badges)
      ? raw.badges.filter((b): b is string => typeof b === "string")
      : [],
    aiAnalysis: stringOrNull(raw.aiAnalysis),
    partialData: typeof raw.partialData === "boolean" ? raw.partialData : null,
    nameBasedAnalysis:
      typeof raw.nameBasedAnalysis === "boolean" ? raw.nameBasedAnalysis : null,
    reason: null,
  };
}

export function formatFuelPrices(
  response: GamigeFuelResponse,
  filters: { fuelType?: string; company?: string } = {},
): FormattedFuelResult {
  const fuelQuery = filters.fuelType?.trim().toLowerCase();
  const companyQuery = filters.company?.trim().toLowerCase();

  const items: FormattedFuelPrice[] = (response.prices ?? [])
    .filter((entry) => typeof entry.price === "number" && Number.isFinite(entry.price))
    .filter((entry) => {
      if (companyQuery && !entry.company.toLowerCase().includes(companyQuery)) {
        return false;
      }
      if (fuelQuery) {
        const haystack =
          `${entry.fuel_type} ${entry.grade} ${entry.original_name}`.toLowerCase();
        if (!haystack.includes(fuelQuery)) {
          return false;
        }
      }
      return true;
    })
    .map((entry) => ({
      company: entry.company,
      fuelType: entry.fuel_type,
      grade: entry.grade,
      price: roundMoney(entry.price),
      selfServicePrice:
        typeof entry.self_service_price === "number" &&
        Number.isFinite(entry.self_service_price)
          ? roundMoney(entry.self_service_price)
          : null,
      originalName: entry.original_name,
      updatedAt: entry.updated_at?.trim() ? entry.updated_at.trim() : null,
    }))
    .sort((a, b) => {
      if (a.price !== b.price) return a.price - b.price;
      const aSelf = a.selfServicePrice ?? Number.POSITIVE_INFINITY;
      const bSelf = b.selfServicePrice ?? Number.POSITIVE_INFINITY;
      if (aSelf !== bSelf) return aSelf - bSelf;
      return a.company.localeCompare(b.company);
    });

  const cheapestByFuelType: Record<string, FormattedFuelPrice> = {};
  for (const item of items) {
    if (!cheapestByFuelType[item.fuelType]) {
      cheapestByFuelType[item.fuelType] = item;
    }
  }

  return {
    currency: "GEL",
    unit: "L",
    cachedAt: response.cached_at?.trim() ? response.cached_at.trim() : null,
    stale: Boolean(response.stale),
    warmingUp: Boolean(response.warming_up),
    count: items.length,
    cheapest: items[0] ?? null,
    cheapestByFuelType,
    prices: items,
  };
}

export function formatMobileTariffs(
  response: GamigeMobileOperatorsResponse,
  filters: {
    operator?: string;
    category?: string;
    validityDays?: number;
    maxPrice?: number;
  } = {},
  options: { now?: () => number; staleThresholdDays?: number } = {},
): FormattedMobileTariffsResult {
  const operatorQuery = filters.operator?.trim().toLowerCase();
  const categoryQuery = filters.category?.trim().toLowerCase();

  const packages: FormattedMobilePackage[] = [];

  for (const card of response.cards ?? []) {
    if (
      categoryQuery &&
      !card.category.toLowerCase().includes(categoryQuery) &&
      !card.title.toLowerCase().includes(categoryQuery)
    ) {
      continue;
    }
    if (filters.validityDays !== undefined && card.validity !== filters.validityDays) {
      continue;
    }

    const offers: FormattedMobileOffer[] = (card.ops ?? [])
      .filter((op) => {
        if (operatorQuery && !op.operator.toLowerCase().includes(operatorQuery)) {
          return false;
        }
        if (filters.maxPrice !== undefined && op.price > filters.maxPrice) {
          return false;
        }
        return true;
      })
      .map((op) => ({
        operator: op.operator,
        name: op.name,
        price: roundMoney(op.price),
        spec: op.spec,
        best: Boolean(op.best),
      }))
      .sort((a, b) => a.price - b.price || a.operator.localeCompare(b.operator));

    if (offers.length === 0) {
      continue;
    }

    packages.push({
      category: card.category,
      title: card.title,
      validityDays: card.validity,
      cheapestOffer: offers[0] ?? null,
      offers,
    });
  }

  const generatedFor = response.generated_for?.trim()
    ? response.generated_for.trim()
    : null;
  let staleWarning: string | undefined;
  if (generatedFor !== null) {
    const parsedMs = Date.parse(generatedFor);
    if (Number.isFinite(parsedMs)) {
      const nowFn = options.now ?? (() => Date.now());
      const staleThresholdDays = options.staleThresholdDays ?? 60;
      const ageDays = Math.floor((nowFn() - parsedMs) / 86_400_000);
      if (ageDays > staleThresholdDays) {
        staleWarning = `Upstream mobile tariff data was last updated on ${generatedFor} (${ageDays} days ago); verify current prices and package terms with the operator.`;
      }
    }
  }

  return {
    generatedFor,
    ...(staleWarning !== undefined ? { staleWarning } : {}),
    operators: response.operators ?? [],
    currency: "GEL",
    count: packages.length,
    packages,
  };
}

export function formatCategories(
  counts: Record<string, number>,
  storeType: string,
): FormattedCategoriesResult {
  const totalProducts =
    typeof counts["ყველა"] === "number" && Number.isFinite(counts["ყველა"])
      ? counts["ყველა"]
      : null;

  const categories: FormattedCategory[] = Object.entries(counts)
    .filter(([key, count]) => key !== "ყველა" && typeof count === "number" && Number.isFinite(count))
    .map(([key, count]) => ({
      key,
      count,
      isEnglishSlug: /^[a-z0-9_-]+$/i.test(key),
    }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));

  const note =
    storeType === "grocery"
      ? "For grocery searches, prefer English category slugs (e.g. 'dairy', 'drinks', 'snacks', 'sweets') in search_products."
      : `Pass one of these exact category keys to search_products with store_type='${storeType}'.`;

  return {
    storeType,
    totalProducts,
    count: categories.length,
    categories,
    note,
  };
}

export function formatBranches(branches: GamigeBranchEntry[]): FormattedBranch[] {
  return [...branches]
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .map((branch) => ({
      store: canonicalizeStoreName(branch.store),
      name: branch.name,
      address: branch.address,
      lat: branch.lat,
      lng: branch.lng,
      distanceKm: roundMoney(branch.distanceKm),
      kind: branch.kind?.trim() ? branch.kind.trim() : null,
      fuels: Array.isArray(branch.fuels) ? branch.fuels : null,
    }));
}

export function formatImpexBranches(
  branches: readonly ImpexBranchDto[],
  origin: { lat: number; lng: number },
  options: { limit?: number; inStock?: boolean; nowMs?: number } = {},
): FormattedBranch[] {
  const nowMs = options.nowMs ?? Date.now();
  const formatted: FormattedBranch[] = [];

  for (const branch of branches) {
    if (branch.isActive === false) {
      continue;
    }
    if (
      !Number.isFinite(branch.lat) ||
      !Number.isFinite(branch.lng)
    ) {
      continue;
    }

    const distanceKm = roundMoney(
      haversineDistanceKm(origin.lat, origin.lng, branch.lat, branch.lng),
    );
    const isOpenNow = computeIsOpenNowTbilisi(
      branch.officeHours,
      branch.is24Hour,
      nowMs,
    );

    const entry: FormattedBranch = {
      store: IMPEX_CANONICAL_STORE,
      name: branch.name,
      address: branch.address,
      lat: branch.lat,
      lng: branch.lng,
      distanceKm,
      kind: "store",
      fuels: null,
      source: "impex",
    };

    if (branch.officeHours) {
      entry.officeHours = branch.officeHours;
    }
    if (branch.phone) {
      entry.phone = branch.phone;
    }
    if (typeof isOpenNow === "boolean") {
      entry.isOpenNow = isOpenNow;
    }
    if (branch.is24Hour) {
      entry.is24Hour = true;
    }
    if (options.inStock === true) {
      entry.inStock = true;
    }

    formatted.push(entry);
  }

  formatted.sort(
    (a, b) => a.distanceKm - b.distanceKm || a.name.localeCompare(b.name, "ka"),
  );

  if (options.limit !== undefined) {
    return formatted.slice(0, options.limit);
  }
  return formatted;
}
