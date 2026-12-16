export type GamigeLang = "ka" | "en" | "ru" | "hy";

export type GamigeSort = "popular" | "price_asc" | "price_desc" | "discount" | "promo";

export interface GamigeProduct {
  id: string;
  name: string;
  size?: string;
  category?: string;
  prices: Record<string, number>;
  oldPrices?: Record<string, number>;
  image?: string;
  barcode?: string;
  slug?: string;
  storeType?: string;
  priceTrend?: string;
}

export interface GamigeSearchParams {
  q?: string;
  storeType?: string;
  category?: string;
  store?: string;
  sort?: GamigeSort;
  allStores?: boolean;
  page?: number;
  limit?: number;
  lang?: GamigeLang;
}

export interface GamigeSearchResponse {
  results: GamigeProduct[];
  total: number;
  page: number;
  limit: number;
}

export interface GamigeCategoryCountsResponse {
  counts: Record<string, number>;
}

export interface GamigeTopSavingsResponse {
  results: GamigeProduct[];
}

export interface GamigeBarcodeResponse {
  product: GamigeProduct | null;
}

export interface GamigeCompareStoreEntry {
  store: string;
  price: number;
  delta: number;
  inStock: boolean;
  oldPrice: number | null;
}

export interface GamigeCompareResponse {
  product: GamigeProduct;
  bestPrice: { store: string; price: number } | null;
  stores: GamigeCompareStoreEntry[];
}

export interface GamigeProductUrlEntry {
  store: string;
  url: string;
  price: number | null;
  trade_in_price: number | null;
}

export interface GamigeProductUrlsResponse {
  urls: GamigeProductUrlEntry[];
}

export interface GamigeRawNutrition {
  calories?: number | null;
  sugar?: number | null;
  fat?: number | null;
  salt?: number | null;
  protein?: number | null;
  fiber?: number | null;
  carbs?: number | null;
  saturated_fat?: number | null;
}

export interface GamigeRawVerdict {
  emoji: string;
  text: string;
  color: string;
}

export interface GamigeRawAnalysisResponse {
  found?: boolean;
  barcode?: string | null;
  name?: string | null;
  brand?: string | null;
  image?: string | null;
  nutrition?: GamigeRawNutrition | null;
  nutriscore?: string | null;
  nova?: number | null;
  novaDescription?: string | null;
  yukaScore?: number | null;
  verdict?: GamigeRawVerdict | null;
  betterThan?: string | number | null;
  healthScore?: number | null;
  ingredients?: string | null;
  ingredientRisks?: unknown[];
  allergens?: string[];
  badges?: string[];
  aiAnalysis?: string | null;
  partialData?: boolean;
  nameBasedAnalysis?: boolean;
}

export interface GamigeFuelPriceEntry {
  company: string;
  fuel_type: string;
  grade: string;
  price: number;
  original_name: string;
  self_service_price?: number;
  updated_at?: string;
}

export interface GamigeFuelResponse {
  prices?: GamigeFuelPriceEntry[];
  cached_at?: string;
  stale?: boolean;
  warming_up?: boolean;
}

export interface GamigeMobileOperatorOffer {
  operator: string;
  name: string;
  price: number;
  spec: string;
  best: boolean;
}

export interface GamigeMobileTariffCard {
  category: string;
  title: string;
  validity: number;
  ops: GamigeMobileOperatorOffer[];
  n: number;
}

export interface GamigeMobileOperatorsResponse {
  generated_for?: string;
  operators: string[];
  cards: GamigeMobileTariffCard[];
}

export interface GamigeBranchesParams {
  lat: number;
  lng: number;
  store?: string;
  limit?: number;
  kind?: "fuel" | "restaurant";
}

export interface GamigeBranchEntry {
  store: string;
  name: string;
  lat: number;
  lng: number;
  address: string;
  distanceKm: number;
  kind?: string;
  fuels?: unknown[];
}

export interface GamigeBranchesResponse {
  branches: GamigeBranchEntry[];
}
