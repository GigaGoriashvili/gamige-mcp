import type { DataSource } from "./store-registry.js";
import type { StandardUnit, UnitPrice } from "./unit-price.js";

export type { StandardUnit, UnitPrice };

export type SourceStatus = "ok" | "skipped" | "error";

export interface SourceStatusMap {
  gamige: SourceStatus;
  dazoge: SourceStatus;
  impex?: SourceStatus;
}

export interface ProductUrls {
  gamige?: string;
  dazoge?: string;
  impex?: string;
}

export interface PriceConflictEntry {
  source: DataSource;
  price: number;
  oldPrice: number | null;
}

export interface PriceConflictSummary {
  store: string;
  prices: PriceConflictEntry[];
  note: string;
}

export interface StorePriceEntry {
  store: string;
  price: number;
  oldPrice: number | null;
  discountAmount: number | null;
  discountPercent: number | null;
  deltaFromCheapest: number;
  unitPrice: UnitPrice | null;
  sources: DataSource[];
  priceConflict?: boolean;
}

export interface StorePriceSummary {
  store: string;
  price: number;
}

export interface PriceSpread {
  amount: number;
  percent: number;
}

export interface BestDiscount {
  store: string;
  price: number;
  oldPrice: number;
  discountAmount: number;
  discountPercent: number;
}

export interface PharmacyMetadata {
  generic?: string;
  dispensingGroup?: string;
  prescriptionRequired?: boolean;
  country?: string;
  isReferential?: boolean;
  pharmacotherapeuticGroup?: string;
  atcCode?: string;
}

export interface FormattedProduct {
  id: string;
  name: string;
  size: string | null;
  category: string | null;
  storeType: string | null;
  barcode: string | null;
  url: string;
  urls: ProductUrls;
  sources: DataSource[];
  image: string | null;
  priceTrend: string | null;
  cheapestStore: StorePriceSummary | null;
  highestPrice: StorePriceSummary | null;
  unitPrice: UnitPrice | null;
  storeSpread: PriceSpread | null;
  bestDiscount: BestDiscount | null;
  prices: StorePriceEntry[];
  storeCount?: number | null;
  priceConflicts?: PriceConflictSummary[];
  pricePerKgSuspected?: boolean;
  pharmacyMeta?: PharmacyMetadata;
}

export interface CheapestByStoreEntry {
  store: string;
  id: string;
  name: string;
  size?: string;
  price: number;
  oldPrice?: number;
  unitPrice?: string;
  pricePerKgSuspected?: boolean;
}

export interface CompactStorePrice {
  store: string;
  price: number;
  oldPrice?: number;
  priceConflict?: boolean;
}

export interface CompactSearchProduct {
  id: string;
  name: string;
  size?: string;
  category?: string;
  barcode?: string;
  cheapestStore: StorePriceSummary | null;
  unitPrice?: string;
  pricePerKgSuspected?: boolean;
  bestDiscount?: {
    store: string;
    price: number;
    oldPrice: number;
    discountPercent: number;
  };
  storeCount?: number;
  priceConflicts?: PriceConflictSummary[];
  prices: CompactStorePrice[];
  url: string;
  sources: DataSource[];
  pharmacyMeta?: PharmacyMetadata;
}

export interface CompactDiscountProduct extends CompactSearchProduct {
  storeSpread?: PriceSpread;
}

export interface CompactCompareProduct {
  id: string;
  name: string;
  size?: string;
  category?: string;
  storeType?: string;
  barcode?: string;
  url: string;
  urls: ProductUrls;
  sources: DataSource[];
  pharmacyMeta?: PharmacyMetadata;
}

export interface CompactCompareStore {
  store: string;
  price: number;
  oldPrice?: number;
  discountAmount?: number;
  discountPercent?: number;
  delta: number;
  unitPrice?: string;
  inStock: boolean;
  url?: string;
  tradeInPrice?: number;
  sources: DataSource[];
  priceConflict?: boolean;
}

export interface CompactCompareResult {
  product: CompactCompareProduct;
  currency: "GEL";
  bestPrice: StorePriceSummary | null;
  unitPrice?: string;
  priceSpread?: NonNullable<FormattedCompareResult["priceSpread"]>;
  priceConflicts?: PriceConflictSummary[];
  stores: CompactCompareStore[];
  sourceStatus?: SourceStatusMap;
  warnings?: string[];
  hints?: string[];
}

export interface CompareStoreDetail {
  store: string;
  price: number;
  oldPrice: number | null;
  discountAmount: number | null;
  discountPercent: number | null;
  delta: number;
  unitPrice: UnitPrice | null;
  inStock: boolean;
  url: string | null;
  tradeInPrice: number | null;
  sources: DataSource[];
  priceConflict?: boolean;
}

export interface FormattedCompareResult {
  product: {
    id: string;
    name: string;
    size: string | null;
    category: string | null;
    storeType: string | null;
    barcode: string | null;
    url: string;
    urls: ProductUrls;
    sources: DataSource[];
    image: string | null;
    priceTrend: string | null;
    pharmacyMeta?: PharmacyMetadata;
  };
  currency: "GEL";
  bestPrice: StorePriceSummary | null;
  unitPrice: UnitPrice | null;
  priceSpread: {
    minPrice: number;
    maxPrice: number;
    savingsAmount: number;
    savingsPercent: number;
  } | null;
  priceConflicts: PriceConflictSummary[];
  stores: CompareStoreDetail[];
  sourceStatus?: SourceStatusMap;
  warnings?: string[];
  hints?: string[];
}

export interface AggregatedBarcodeResult {
  found: boolean;
  barcode: string;
  currency: "GEL";
  sources: DataSource[];
  sourceStatus: SourceStatusMap;
  warnings: string[];
  hints?: string[];
  product: FormattedProduct | null;
  comparison: FormattedCompareResult | null;
  nutrition: NormalizedNutritionAnalysis | null;
}

export interface CompactBarcodeResult {
  found: boolean;
  barcode: string;
  currency: "GEL";
  sources: DataSource[];
  sourceStatus: SourceStatusMap;
  product: CompactCompareProduct | null;
  bestPrice?: StorePriceSummary | null;
  unitPrice?: string;
  priceSpread?: NonNullable<FormattedCompareResult["priceSpread"]>;
  bestDiscount?: BestDiscount;
  priceConflicts?: PriceConflictSummary[];
  stores?: CompactCompareStore[];
  nutrition?: NormalizedNutritionAnalysis;
  warnings?: string[];
  hints?: string[];
}

export interface NormalizedNutritionValues {
  calories: number | null;
  sugar: number | null;
  fat: number | null;
  salt: number | null;
  protein: number | null;
  fiber: number | null;
  carbs: number | null;
  saturatedFat: number | null;
}

export interface NormalizedNutritionAnalysis {
  found: boolean;
  source: "barcode" | "name" | null;
  barcode: string | null;
  name: string | null;
  brand: string | null;
  image: string | null;
  nutrition: NormalizedNutritionValues | null;
  nutriscore: string | null;
  nova: number | null;
  novaDescription: string | null;
  yukaScore: number | null;
  healthScore: number | null;
  verdict: {
    emoji: string;
    text: string;
    color: string;
  } | null;
  betterThan: string | number | null;
  ingredients: string | null;
  ingredientRisks: unknown[];
  allergens: string[];
  badges: string[];
  aiAnalysis: string | null;
  partialData: boolean | null;
  nameBasedAnalysis: boolean | null;
  reason: string | null;
}

export interface FormattedFuelPrice {
  company: string;
  fuelType: string;
  grade: string;
  price: number;
  selfServicePrice: number | null;
  originalName: string;
  updatedAt: string | null;
}

export interface FormattedFuelResult {
  currency: "GEL";
  unit: "L";
  cachedAt: string | null;
  stale: boolean;
  warmingUp: boolean;
  count: number;
  cheapest: FormattedFuelPrice | null;
  cheapestByFuelType: Record<string, FormattedFuelPrice>;
  prices: FormattedFuelPrice[];
}

export interface FormattedMobileOffer {
  operator: string;
  name: string;
  price: number;
  spec: string;
  best: boolean;
}

export interface FormattedMobilePackage {
  category: string;
  title: string;
  validityDays: number;
  cheapestOffer: FormattedMobileOffer | null;
  offers: FormattedMobileOffer[];
}

export interface FormattedMobileTariffsResult {
  generatedFor: string | null;
  staleWarning?: string;
  operators: string[];
  currency: "GEL";
  count: number;
  packages: FormattedMobilePackage[];
}

export interface FormattedCategory {
  key: string;
  count: number;
  isEnglishSlug: boolean;
}

export interface FormattedCategoriesResult {
  storeType: string;
  totalProducts: number | null;
  count: number;
  categories: FormattedCategory[];
  note: string;
}

export interface FormattedBranch {
  store: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  distanceKm: number;
  kind: string | null;
  fuels: unknown[] | null;
  officeHours?: string;
  phone?: string;
  isOpenNow?: boolean;
  is24Hour?: boolean;
  inStock?: boolean;
  source?: DataSource;
}
