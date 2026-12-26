import { DAZOGE_SLUG_SET } from "./dazoge-slugs.js";

export const DAZOGE_ID_PREFIX = "dazoge:";
export const IMPEX_ID_PREFIX = "impex:";

const EXTRA_DAZOGE_SYNTHETIC_PREFIXES: ReadonlySet<string> = new Set(["8000v"]);

export type CompositeProductSource = "gamige" | "dazoge" | "impex";

export interface ParsedCompositeProductId {
  source: CompositeProductSource;
  rawId: string;
}

export function isStandardBarcode(id: string): boolean {
  return /^\d{8,14}$/.test(id.trim());
}

export function makeDazogeCompositeId(rawId: string): string {
  const trimmed = rawId.trim();
  return trimmed.startsWith(DAZOGE_ID_PREFIX)
    ? trimmed
    : `${DAZOGE_ID_PREFIX}${trimmed}`;
}

export function makeImpexCompositeId(rawId: string | number): string {
  const trimmed = String(rawId).trim();
  return trimmed.startsWith(IMPEX_ID_PREFIX)
    ? trimmed
    : `${IMPEX_ID_PREFIX}${trimmed}`;
}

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

export function parseCompositeProductId(id: string): ParsedCompositeProductId {
  const trimmed = id.trim();
  if (trimmed.startsWith(IMPEX_ID_PREFIX)) {
    return {
      source: "impex",
      rawId: trimmed.slice(IMPEX_ID_PREFIX.length).trim(),
    };
  }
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
