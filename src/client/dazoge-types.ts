import {
  DAZOGE_ID_PREFIX,
  isStandardBarcode,
  makeDazogeCompositeId,
  parseCompositeProductId,
} from "./product-id.js";

export {
  DAZOGE_ID_PREFIX,
  isStandardBarcode,
  makeDazogeCompositeId,
  parseCompositeProductId,
};

export interface DazogeSearchStore {
  name: string;
  logo_url?: string | null;
}

export interface DazogeSearchItem {
  name: string;
  image_url?: string | null;
  volume?: string | null;
  price: number;
  old_price?: number | null;
  storeCount?: number | null;
  store: DazogeSearchStore;
  href: string;
}

export interface DazogeSearchResponse {
  q: string;
  page: number;
  items: DazogeSearchItem[];
  hasMore: boolean;
}

export interface DazogeProductPriceEntry {
  store_name: string;
  store_logo?: string | null;
  price: number;
  old_price?: number | null;
}

export interface DazogeProductResponse {
  name: string;
  image_url?: string | null;
  volume?: string | null;
  href: string;
  prices: DazogeProductPriceEntry[];
}

export interface DazogeSearchParams {
  q: string;
  page?: number;
  store?: string;
  retryOnEmpty?: boolean;
}

export function tetriToGel(tetri: number): number {
  return Math.round(tetri) / 100;
}

export function extractDazogeProductId(href: string): string | null {
  if (!href || typeof href !== "string") {
    return null;
  }
  const match = href.match(/^\/product\/([^/?#]+)/);
  if (!match || !match[1]) {
    return null;
  }
  try {
    return decodeURIComponent(match[1]).trim() || null;
  } catch {
    return match[1].trim() || null;
  }
}

export function buildDazogeProductUrl(baseUrl: string, href: string): string {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  if (!href) {
    return normalizedBase;
  }
  if (/^https?:\/\//i.test(href)) {
    return href;
  }
  const normalizedHref = href.startsWith("/") ? href : `/${href}`;
  return `${normalizedBase}${normalizedHref}`;
}
