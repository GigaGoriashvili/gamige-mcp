
import type { ImpexApiClient } from "../../client/impex-client.js";
import type { GamigeLang, GamigeSort } from "../../client/types.js";
import type { DataSource } from "../store-registry.js";
import type {
  AggregatedBarcodeResult,
  BestDiscount,
  CheapestByStoreEntry,
  CompareStoreDetail,
  FormattedCompareResult,
  FormattedProduct,
  PriceConflictSummary,
  PriceSpread,
  SourceStatusMap,
  StorePriceEntry,
} from "../types.js";

export type { AggregatedBarcodeResult };

export interface RawStoreOffer {
  store: string;
  price: number;
  oldPrice: number | null;
  inStock: boolean;
  url: string | null;
  tradeInPrice: number | null;
}

export interface SourceStoreOffers {
  source: DataSource;
  offers: RawStoreOffer[];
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
  impexClient?: ImpexApiClient | null;
  impexBaseUrl?: string;
}
