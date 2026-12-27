
import type { FormattedProduct } from "../types.js";
import type { ParsedQuantity } from "../unit-price.js";
import { extractDosageSignature } from "./dedup.js";
import {
  georgianStems,
  matchesAtWordStart,
  normalizeSearchText,
  scoreAgainstQueries,
  tokenizeQuery,
} from "./search-scoring.js";
import { resolveImpexQuantity } from "./source-adapters.js";
import type { ImpexProductDto } from "../../client/impex-types.js";

function areSameTokenSets(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size === 0 || a.size !== b.size) return false;
  for (const tok of a) {
    if (!b.has(tok)) return false;
  }
  return true;
}

function sameDosageSignatures(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

const GENERIC_IMPEX_FORMS = new Set([
  "შეკვრა",
  "ცალი",
  "კოლოფი",
  "ბლისტერი",
  "ფლაკონი",
]);

function extractImpexDedupTokens(name: string): Set<string> {
  const normalized = normalizeSearchText(name)
    .replace(/\.(?=[ა-ჰa-zA-Z])/g, " ")
    .replace(/["'“”„”()[\]{}/\\,;:!?*×+]/g, " ")
    .replace(/[-–—]+/g, " ");
  const tokens = new Set<string>();
  for (const raw of normalized.split(/\s+/)) {
    const tok = raw.trim();
    if (tok.length >= 1) {
      tokens.add(tok);
    }
  }
  return tokens;
}

function normalizeSpecificImpexForm(form: string | null | undefined): string | null {
  if (!form) return null;
  const trimmed = form.trim().toLowerCase();
  if (!trimmed || GENERIC_IMPEX_FORMS.has(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * Collapses duplicate same-store Impex SKUs (e.g. two Co-Irda 300/12.5 N28 entries
 * at 13.80 vs 14.70, or duplicate Aspirin 500mg N10 at 0.31), keeping the cheaper
 * in-stock listing without dropping distinct dosage forms, strengths, pack sizes,
 * manufacturers/brands, or single-character variants (e.g. Vitamin B vs Vitamin C).
 */
export function dedupeImpexInternalDuplicates(
  items: readonly ImpexProductDto[],
): ImpexProductDto[] {
  interface Entry {
    item: ImpexProductDto;
    tokens: Set<string>;
    dosage: string[];
    quantity: ParsedQuantity | null;
    specificForm: string | null;
    brandTokens: Set<string> | null;
  }
  const kept: Entry[] = [];

  for (const item of items) {
    const tokens = extractImpexDedupTokens(item.name);
    const dosage = extractDosageSignature(item.name);
    const { quantity } = resolveImpexQuantity(item);
    const specificForm = normalizeSpecificImpexForm(item.productForm);
    const rawBrandTokens = item.brandName ? extractImpexDedupTokens(item.brandName) : null;
    const brandTokens = rawBrandTokens && rawBrandTokens.size > 0 ? rawBrandTokens : null;

    const existingIdx = kept.findIndex((entry) => {
      if (!sameDosageSignatures(entry.dosage, dosage)) return false;
      if (entry.quantity && quantity) {
        const maxUnits = Math.max(entry.quantity.standardUnits, quantity.standardUnits);
        if (
          entry.quantity.unit !== quantity.unit ||
          Math.abs(entry.quantity.standardUnits - quantity.standardUnits) > maxUnits * 0.01
        ) {
          return false;
        }
      } else if (entry.quantity || quantity) {
        return false;
      }
      if (entry.specificForm && specificForm && entry.specificForm !== specificForm) {
        return false;
      }
      if (entry.brandTokens && brandTokens) {
        if (!areSameTokenSets(entry.brandTokens, brandTokens)) {
          return false;
        }
      } else if (entry.brandTokens) {
        for (const tok of entry.brandTokens) {
          if (!tokens.has(tok)) return false;
        }
      } else if (brandTokens) {
        for (const tok of brandTokens) {
          if (!entry.tokens.has(tok)) return false;
        }
      }
      return areSameTokenSets(entry.tokens, tokens);
    });

    if (existingIdx === -1) {
      kept.push({ item, tokens, dosage, quantity, specificForm, brandTokens });
      continue;
    }

    const existing = kept[existingIdx]!.item;
    const incomingWins =
      item.inStock !== existing.inStock
        ? item.inStock
        : item.discountedPrice < existing.discountedPrice ||
          (item.discountedPrice === existing.discountedPrice &&
            item.productId < existing.productId);
    if (incomingWins) {
      kept[existingIdx] = { item, tokens, dosage, quantity, specificForm, brandTokens };
    }
  }

  return kept.map((entry) => entry.item);
}

const GEORGIAN_TO_LATIN_MAP: Readonly<Record<string, string>> = {
  ა: "a",
  ბ: "b",
  გ: "g",
  დ: "d",
  ე: "e",
  ვ: "v",
  ზ: "z",
  თ: "t",
  ი: "i",
  კ: "k",
  ლ: "l",
  მ: "m",
  ნ: "n",
  ო: "o",
  პ: "p",
  ჟ: "zh",
  რ: "r",
  ს: "s",
  ტ: "t",
  უ: "u",
  ფ: "f",
  ქ: "k",
  ღ: "gh",
  ყ: "k",
  შ: "sh",
  ჩ: "ch",
  ც: "s",
  ძ: "dz",
  წ: "ts",
  ჭ: "ch",
  ხ: "kh",
  ჯ: "j",
  ჰ: "h",
};

function foldPharmacySkeletonToken(token: string): string {
  let out = "";
  for (const ch of token) {
    out += GEORGIAN_TO_LATIN_MAP[ch] ?? ch;
  }
  out = out
    .replace(/ph/g, "f")
    .replace(/th/g, "t")
    .replace(/ks|qs/g, "x")
    .replace(/y/g, "i")
    .replace(/c(?=[ei])/g, "s")
    .replace(/c/g, "k")
    .replace(/z/g, "s")
    .replace(/([a-z])\1+/g, "$1");
  if (out.length >= 5 && /[ie]$/.test(out)) {
    out = out.slice(0, -1);
  }
  return out;
}

export function toPharmacyLatinSkeleton(text: string): string {
  const normalized = normalizeSearchText(text)
    .replace(/["'“”„”()[\]{}/\\,;:!?*×+]/g, " ")
    .replace(/[-–—]+/g, " ");
  return normalized
    .split(/\s+/)
    .filter((tok) => tok.length > 0)
    .map(foldPharmacySkeletonToken)
    .join(" ");
}

export function scoreImpexProduct(
  item: Pick<ImpexProductDto, "name" | "generic">,
  queries: readonly string[],
): { score: 0 | 1 | 2 | 3; matchedAllTokens: boolean } {
  if (queries.length === 0) {
    return { score: 2, matchedAllTokens: true };
  }

  const nameScore = scoreAgainstQueries(item.name, queries);
  const nameHaystack = normalizeSearchText(item.name);

  let allNameTokensMatched = nameScore >= 2;
  if (!allNameTokensMatched && nameScore >= 1) {
    for (const query of queries) {
      const tokens = tokenizeQuery(query);
      if (tokens.length === 0) {
        allNameTokensMatched = true;
        break;
      }
      const matchedEvery = tokens.every((tok) => {
        if (matchesAtWordStart(nameHaystack, tok, false)) return true;
        return georgianStems(tok).some((stem) =>
          matchesAtWordStart(nameHaystack, stem, false),
        );
      });
      if (matchedEvery) {
        allNameTokensMatched = true;
        break;
      }
    }
  }

  if (allNameTokensMatched) {
    return { score: nameScore, matchedAllTokens: true };
  }

  // Cross-script (e.g. "aspirin" -> "ასპირინი") and active-ingredient/generic matching
  // (e.g. "იბუპროფენი" -> Nurofen whose generic is "Ibuprofen (Ibuprofen)").
  const nameSkeleton = toPharmacyLatinSkeleton(item.name);
  const cleanedGeneric = item.generic
    ? item.generic.replace(/\bcomb\.?\s*drug\b/gi, " ").trim()
    : "";
  const genericSkeleton = cleanedGeneric ? toPharmacyLatinSkeleton(cleanedGeneric) : "";
  const matchesGenericToken = (tok: string): boolean =>
    Boolean(genericSkeleton) &&
    matchesAtWordStart(genericSkeleton, tok, tok.length < 4);

  let bestScore: 0 | 1 | 2 | 3 = nameScore;
  let matchedAllViaSkeleton = false;

  for (const query of queries) {
    const rawTokens = tokenizeQuery(query);
    if (rawTokens.length === 0) continue;
    const skelTokens = rawTokens
      .map((tok) => foldPharmacySkeletonToken(tok))
      .filter((tok) => tok.length >= 2);
    if (skelTokens.length === 0) continue;

    if (skelTokens.every((tok) => matchesAtWordStart(nameSkeleton, tok, false))) {
      const candidate = Math.max(nameScore, 2) as 0 | 1 | 2 | 3;
      if (candidate > bestScore) bestScore = candidate;
      matchedAllViaSkeleton = true;
      continue;
    }

    if (
      genericSkeleton &&
      skelTokens.every(
        (tok) => matchesAtWordStart(nameSkeleton, tok, false) || matchesGenericToken(tok),
      ) &&
      skelTokens.some((tok) => matchesGenericToken(tok))
    ) {
      const candidate: 0 | 1 | 2 | 3 =
        rawTokens.length > 1 && nameScore >= 1 ? 2 : 1;
      if (candidate > bestScore) bestScore = candidate;
      matchedAllViaSkeleton = true;
    }
  }

  return {
    score: bestScore,
    matchedAllTokens: matchedAllViaSkeleton,
  };
}
