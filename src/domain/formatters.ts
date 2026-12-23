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
import { computeUnitPrice, parseProductQuantity } from "./unit-price.js";
import type {
  BestDiscount,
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
      unitPrice: computeUnitPrice(price, quantity),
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
      ? computeUnitPrice(cheapestEntry[1].price, quantity)
      : null,
    storeSpread,
    bestDiscount,
    prices,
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

  return compact;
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

  const rawStores = compare.stores ?? [];
  const sortedRaw = rawStores
    .filter(
      (entry) =>
        typeof entry.price === "number" &&
        Number.isFinite(entry.price) &&
        entry.price > 0 &&
        roundMoney(entry.price) > 0,
    )
    .sort(
      (a, b) =>
        a.price - b.price ||
        canonicalizeStoreName(a.store).localeCompare(canonicalizeStoreName(b.store), "ka"),
    );
  const droppedInvalidStores = sortedRaw.length < rawStores.length;

  const minPrice = sortedRaw[0]?.price;
  const quantity = parseProductQuantity({
    size: compare.product.size,
    name: compare.product.name,
    storeType: compare.product.storeType,
  });

  const stores: CompareStoreDetail[] = sortedRaw.map((entry) => {
    const canonicalStore = canonicalizeStoreName(entry.store);
    const price = roundMoney(entry.price);
    const oldRaw = entry.oldPrice ?? compare.product.oldPrices?.[entry.store] ?? null;
    const discount = computeDiscount(price, oldRaw);
    const urlEntry =
      exactUrlMap.get(entry.store) ??
      lowerUrlMap.get(entry.store.trim().toLowerCase()) ??
      canonicalUrlMap.get(canonicalStore);

    const delta =
      !droppedInvalidStores &&
      typeof entry.delta === "number" &&
      Number.isFinite(entry.delta)
        ? roundMoney(entry.delta)
        : minPrice !== undefined
          ? roundMoney(price - roundMoney(minPrice))
          : 0;

    return {
      store: canonicalStore,
      price,
      oldPrice: discount.oldPrice,
      discountAmount: discount.discountAmount,
      discountPercent: discount.discountPercent,
      delta,
      unitPrice: computeUnitPrice(price, quantity),
      inStock: Boolean(entry.inStock),
      url: urlEntry?.url?.trim() ? urlEntry.url.trim() : null,
      tradeInPrice:
        typeof urlEntry?.trade_in_price === "number" &&
        Number.isFinite(urlEntry.trade_in_price)
          ? roundMoney(urlEntry.trade_in_price)
          : null,
      sources: ["gamige"],
    };
  });

  const firstStore = stores[0];
  const lastStore = stores[stores.length - 1];

  const hasValidUpstreamBestPrice =
    compare.bestPrice !== null &&
    compare.bestPrice !== undefined &&
    typeof compare.bestPrice.price === "number" &&
    Number.isFinite(compare.bestPrice.price) &&
    roundMoney(compare.bestPrice.price) > 0;

  const bestPrice = hasValidUpstreamBestPrice
    ? {
        store: canonicalizeStoreName(compare.bestPrice!.store),
        price: roundMoney(compare.bestPrice!.price),
      }
    : firstStore
      ? { store: firstStore.store, price: firstStore.price }
      : null;

  let priceSpread: FormattedCompareResult["priceSpread"] = null;
  const distinctStores = new Set(stores.map((s) => s.store)).size;
  if (firstStore && lastStore && distinctStores >= 2) {
    const savingsAmount = roundMoney(lastStore.price - firstStore.price);
    const savingsPercent =
      lastStore.price > 0 ? roundMoney((savingsAmount / lastStore.price) * 100) : 0;
    priceSpread = {
      minPrice: firstStore.price,
      maxPrice: lastStore.price,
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
    unitPrice: bestPrice ? computeUnitPrice(bestPrice.price, quantity) : null,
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

  return {
    generatedFor: response.generated_for?.trim() ? response.generated_for.trim() : null,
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
