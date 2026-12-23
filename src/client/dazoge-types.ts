import { DAZOGE_SLUG_SET } from "./dazoge-slugs.js";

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

export const DAZOGE_ID_PREFIX = "dazoge:";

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

export function isStandardBarcode(id: string): boolean {
  return /^\d{8,14}$/.test(id.trim());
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

export function makeDazogeCompositeId(rawId: string): string {
  const trimmed = rawId.trim();
  return trimmed.startsWith(DAZOGE_ID_PREFIX)
    ? trimmed
    : `${DAZOGE_ID_PREFIX}${trimmed}`;
}

const EXTRA_DAZOGE_SYNTHETIC_PREFIXES: ReadonlySet<string> = new Set(["8000v"]);

function looksLikeDazogeSyntheticId(id: string): boolean {
  const underscoreIdx = id.indexOf("_");
  if (underscoreIdx <= 0) {
    return false;
  }
  const prefix = id.slice(0, underscoreIdx).toLowerCase();
  if (
    DAZOGE_SLUG_SET.has(prefix) ||
    EXTRA_DAZOGE_SYNTHETIC_PREFIXES.has(prefix)
  ) {
    return true;
  }
  // Handle multi-word slugs like ori_nabiji_1234 or sufta_saxli_5678
  for (const slug of DAZOGE_SLUG_SET) {
    if (slug.includes("_") && id.toLowerCase().startsWith(`${slug}_`)) {
      return true;
    }
  }
  return false;
}

export function parseCompositeProductId(id: string): {
  source: "dazoge" | "gamige";
  rawId: string;
} {
  const trimmed = id.trim();
  if (trimmed.startsWith(DAZOGE_ID_PREFIX)) {
    return {
      source: "dazoge",
      rawId: trimmed.slice(DAZOGE_ID_PREFIX.length).trim(),
    };
  }
  if (looksLikeDazogeSyntheticId(trimmed)) {
    return {
      source: "dazoge",
      rawId: trimmed,
    };
  }
  return {
    source: "gamige",
    rawId: trimmed,
  };
}
