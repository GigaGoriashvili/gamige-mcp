
import { MAX_EXCLUDE_TERMS } from "./constants.js";

const GEORGIAN_SYNCOPATING_STEMS: Readonly<Record<string, string>> = {
  შაქარი: "შაქრ",
  ქათამი: "ქათმ",
  წყალი: "წყლ",
  პომიდორი: "პომიდვრ",
  ნიორი: "ნივრ",
  მარცვალი: "მარცვლ",
  მაწონი: "მაწვნ",
  ფქვილი: "ფქვილ",
  სანელებელი: "სანელებლ",
  საფუარი: "საფუარ",
  კაკალი: "კაკლ",
  ნიგოზი: "ნიგვზ",
  ქინძი: "ქინძ",
  მსხალი: "მსხლ",
};

export function normalizeSearchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/(\d),(\d)/g, "$1.$2")
    .replace(/(\d)\s+%/g, "$1%");
}

export function tokenizeQuery(query: string): string[] {
  return normalizeSearchText(query)
    .trim()
    .split(/[\s\-–—]+/)
    .filter((token) => token.length >= 2);
}

/**
 * Expands queries containing decimal numbers (e.g. "რძე 3.2%" or "0,5ლ")
 * so both dot and comma variants are queried against upstream APIs.
 */
export function expandDecimalQueryVariants(query: string): string[] {
  const trimmed = query.trim();
  if (!trimmed) {
    return [];
  }
  if (!/\d[.,]\d/.test(trimmed)) {
    return [trimmed];
  }
  const dotVariant = trimmed.replace(/(\d),(\d)/g, "$1.$2");
  const commaVariant = trimmed.replace(/(\d)\.(\d)/g, "$1,$2");
  const variants = [trimmed];
  if (dotVariant !== trimmed && !variants.includes(dotVariant)) {
    variants.push(dotVariant);
  }
  if (commaVariant !== trimmed && !variants.includes(commaVariant)) {
    variants.push(commaVariant);
  }
  return variants;
}

function isLetterChar(ch: string): boolean {
  return /[a-zA-Zა-ჰ]/.test(ch);
}

function isDigitOrDotChar(ch: string): boolean {
  return /[0-9.]/.test(ch);
}

function hasBoundaryBefore(haystack: string, index: number, needle: string): boolean {
  if (index <= 0) return true;
  const prev = haystack[index - 1]!;
  const first = needle[0]!;
  if (isLetterChar(first)) {
    return !isLetterChar(prev);
  }
  if (/[0-9]/.test(first)) {
    return !isDigitOrDotChar(prev);
  }
  return !isLetterChar(prev) && !isDigitOrDotChar(prev);
}

function hasBoundaryAfter(haystack: string, endIndex: number, needle: string): boolean {
  if (endIndex >= haystack.length) return true;
  const next = haystack[endIndex]!;
  const last = needle[needle.length - 1]!;
  if (isLetterChar(last)) {
    return !isLetterChar(next);
  }
  if (/[0-9]/.test(last)) {
    return !isDigitOrDotChar(next);
  }
  return !isLetterChar(next) && !isDigitOrDotChar(next);
}

export function georgianStems(token: string): string[] {
  if (!/^[ა-ჰ]+$/.test(token)) {
    return [];
  }
  const stems: string[] = [];
  const syncopated = GEORGIAN_SYNCOPATING_STEMS[token];
  if (syncopated && syncopated !== token && syncopated.length >= 2) {
    stems.push(syncopated);
  }
  if (token.length >= 3 && /[იე]$/.test(token)) {
    const trimmed = token.slice(0, -1);
    if (trimmed.length >= 2 && !stems.includes(trimmed)) {
      stems.push(trimmed);
    }
  } else if (token.length >= 4 && token.endsWith("ა")) {
    const trimmed = token.slice(0, -1);
    if (trimmed.length >= 2 && !stems.includes(trimmed)) {
      stems.push(trimmed);
    }
  }
  return stems;
}

export function matchesAtWordStart(haystack: string, needle: string, exactEnd: boolean): boolean {
  if (!needle) return false;
  let searchFrom = 0;
  while (searchFrom < haystack.length) {
    const idx = haystack.indexOf(needle, searchFrom);
    if (idx === -1) break;
    if (
      hasBoundaryBefore(haystack, idx, needle) &&
      (!exactEnd || hasBoundaryAfter(haystack, idx + needle.length, needle))
    ) {
      return true;
    }
    searchFrom = idx + 1;
  }
  return false;
}

/**
 * Scores how well a product name matches a search query at word boundaries.
 * - 3: all query tokens (>= 2 chars) appear as exact whole words (letter/digit transitions count as boundaries)
 * - 2: all query tokens appear at word starts (exact prefix)
 * - 1: partial/stem match at word starts (e.g. 'რძე' -> 'რძის', 'შვრია' -> 'შვრიის', 'შაქარი' -> 'შაქრის')
 * - 0: mid-word substring noise only (e.g. 'რძე' matching 'ბერძნული', 'მგრძნობიარე', 'პატარძეული', 'გრძელი')
 */
export function scoreQueryRelevance(name: string, query: string): 0 | 1 | 2 | 3 {
  const tokens = tokenizeQuery(query);

  if (tokens.length === 0) {
    return 2;
  }

  const haystack = normalizeSearchText(name);
  const tokenScores: Array<0 | 1 | 2 | 3> = tokens.map((token) => {
    if (matchesAtWordStart(haystack, token, true)) {
      return 3;
    }
    if (matchesAtWordStart(haystack, token, false)) {
      return 2;
    }
    const stems = georgianStems(token);
    for (const stem of stems) {
      if (matchesAtWordStart(haystack, stem, false)) {
        return 1;
      }
    }
    return 0;
  });

  if (tokenScores.every((score) => score === 3)) {
    return 3;
  }
  if (tokenScores.every((score) => score >= 2)) {
    return 2;
  }
  if (
    tokenScores.every((score) => score >= 1) ||
    tokenScores.some((score) => score >= 2)
  ) {
    return 1;
  }
  return 0;
}

export function scoreAgainstQueries(name: string, queries: readonly string[]): 0 | 1 | 2 | 3 {
  if (queries.length === 0) {
    return 2;
  }
  let best: 0 | 1 | 2 | 3 = 0;
  for (const query of queries) {
    const score = scoreQueryRelevance(name, query);
    if (score > best) {
      best = score;
      if (best === 3) return 3;
    }
  }
  return best;
}

/**
 * Scores how well a dazoge.info product name matches a search query at word-start boundaries.
 * - 2: all query tokens (>= 2 chars) appear at word starts
 * - 1: at least one token appears at a word start
 * - 0: mid-word substring noise only (e.g. 'რძე' matching 'პატარძეული' or 'გრძელი')
 */
export function scoreDazogeRelevance(name: string, query: string): 0 | 1 | 2 {
  const tokens = tokenizeQuery(query);

  if (tokens.length === 0) {
    return 1;
  }

  const haystack = normalizeSearchText(name);
  let matchedAtBoundary = 0;

  for (const token of tokens) {
    if (matchesAtWordStart(haystack, token, false)) {
      matchedAtBoundary += 1;
    }
  }

  if (matchedAtBoundary === tokens.length) {
    return 2;
  }
  if (matchedAtBoundary > 0) {
    return 1;
  }
  return 0;
}

export function buildProtectedQueryTerms(activeQueries: readonly string[]): {
  protectedTokens: Set<string>;
  protectedStems: Set<string>;
} {
  const protectedTokens = new Set<string>();
  const protectedStems = new Set<string>();
  for (const query of activeQueries) {
    for (const token of tokenizeQuery(query)) {
      protectedTokens.add(token);
      for (const stem of georgianStems(token)) {
        protectedStems.add(stem);
      }
    }
  }
  return { protectedTokens, protectedStems };
}

export function conflictsWithProtectedTerms(
  candidate: string,
  protectedTokens: ReadonlySet<string>,
  protectedStems: ReadonlySet<string>,
): boolean {
  for (const token of protectedTokens) {
    if (token === candidate || token.includes(candidate) || candidate.includes(token)) {
      return true;
    }
  }
  for (const stem of protectedStems) {
    if (stem === candidate || stem.includes(candidate) || candidate.includes(stem)) {
      return true;
    }
  }
  return false;
}

export function sanitizeExcludeTerms(
  rawExclude: readonly string[] | undefined,
  activeQueries: readonly string[],
): string[] {
  if (!rawExclude || rawExclude.length === 0) {
    return [];
  }
  const { protectedTokens, protectedStems } = buildProtectedQueryTerms(activeQueries);

  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawExclude) {
    const term = normalizeSearchText(raw).trim();
    if (term.length < 2 || seen.has(term)) continue;

    // Guard: never exclude a term that matches or is contained in any active query token.
    if (conflictsWithProtectedTerms(term, protectedTokens, protectedStems)) {
      continue;
    }

    seen.add(term);
    cleaned.push(term);
    if (cleaned.length >= MAX_EXCLUDE_TERMS) break;
  }
  return cleaned;
}

export function buildExcludeMatchTerms(
  excludeTerms: readonly string[],
  activeQueries: readonly string[],
): string[] {
  if (excludeTerms.length === 0) {
    return [];
  }
  const { protectedTokens, protectedStems } = buildProtectedQueryTerms(activeQueries);
  const expanded: string[] = [];
  const seen = new Set<string>();

  for (const term of excludeTerms) {
    if (!seen.has(term)) {
      seen.add(term);
      expanded.push(term);
    }
    for (const stem of georgianStems(term)) {
      if (
        stem.length >= 3 &&
        !seen.has(stem) &&
        !conflictsWithProtectedTerms(stem, protectedTokens, protectedStems)
      ) {
        seen.add(stem);
        expanded.push(stem);
      }
    }
  }
  return expanded;
}

export function matchesExcludeTerms(name: string, excludeTerms: readonly string[]): boolean {
  if (excludeTerms.length === 0) return false;
  const haystack = normalizeSearchText(name);
  for (const term of excludeTerms) {
    if (matchesAtWordStart(haystack, term, false)) {
      return true;
    }
  }
  return false;
}
