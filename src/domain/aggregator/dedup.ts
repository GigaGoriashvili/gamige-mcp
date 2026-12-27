
import { isStandardBarcode } from "../../client/dazoge-types.js";
import { canonicalizeStoreName, normalizeStoreKey } from "../store-registry.js";
import { parseProductQuantity } from "../unit-price.js";
import type { FormattedProduct, StorePriceEntry } from "../types.js";
import { normalizeSearchText } from "./search-scoring.js";

function extractNameTokens(name: string): Set<string> {
  const normalized = normalizeSearchText(name)
    .replace(/\.(?=[ა-ჰa-zA-Z])/g, " ")
    .replace(/["'“”„”()[\]{}/\\,;:!?*×+]/g, " ")
    .replace(/[-–—]+/g, " ");
  const tokens = new Set<string>();
  for (const raw of normalized.split(/\s+/)) {
    const tok = raw.trim();
    if (tok.length >= 2) {
      tokens.add(tok);
    }
  }
  return tokens;
}

const DOSAGE_SIGNATURE_RE =
  /\d+(?:\.\d+)?\s*(?:მგ|mg|მკგ|mcg|µg|μg|სე|iu|%)(?![ა-ჰa-zA-Z])/gi;

export function extractDosageSignature(name: string): string[] {
  const normalized = normalizeSearchText(name);
  const tokens = new Set<string>();
  DOSAGE_SIGNATURE_RE.lastIndex = 0;
  for (const match of normalized.matchAll(DOSAGE_SIGNATURE_RE)) {
    const compact = match[0]
      .replace(/\s+/g, "")
      .replace(/მგ/g, "mg")
      .replace(/მკგ|µg|μg/g, "mcg")
      .replace(/სე/g, "iu")
      .toLowerCase();
    tokens.add(compact);
  }
  return [...tokens].sort();
}

const DOSAGE_FORM_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ["tablet", /(?:^|[^ა-ჰa-zA-Z])(?:ტაბლეტ|tablet)/i],
  ["capsule", /(?:^|[^ა-ჰa-zA-Z])(?:კაფსულ|capsul)/i],
  ["syrup", /(?:^|[^ა-ჰa-zA-Z])(?:სიროფ|syrup)/i],
  ["suspension", /(?:^|[^ა-ჰa-zA-Z])(?:სუსპენზი|suspens)/i],
  ["gel", /(?:^|[^ა-ჰa-zA-Z])(?:გელი|gel)(?=$|[^ა-ჰa-zA-Z])/i],
  ["cream", /(?:^|[^ა-ჰa-zA-Z])(?:კრემ|cream)/i],
  ["ointment", /(?:^|[^ა-ჰa-zA-Z])(?:მალამო|ointment)/i],
  ["suppository", /(?:^|[^ა-ჰa-zA-Z])(?:სანთელ|სუპოზიტორი|suppositor)/i],
  ["ampoule", /(?:^|[^ა-ჰa-zA-Z])(?:ამპულ|ampoul)/i],
  ["drops", /(?:^|[^ა-ჰa-zA-Z])(?:წვეთ|drops)/i],
  ["spray", /(?:^|[^ა-ჰa-zA-Z])(?:სპრეი|spray)/i],
  ["sachet", /(?:^|[^ა-ჰa-zA-Z])(?:პაკეტ|საშე|ფხვნილ|sachet)/i],
];

function extractDosageFormSignature(name: string): string | null {
  const normalized = normalizeSearchText(name);
  for (const [canonical, re] of DOSAGE_FORM_PATTERNS) {
    if (re.test(normalized)) {
      return canonical;
    }
  }
  return null;
}

function areNearDuplicateNames(nameA: string, nameB: string): boolean {
  const tokensA = extractNameTokens(nameA);
  const tokensB = extractNameTokens(nameB);
  if (tokensA.size === 0 || tokensB.size === 0) {
    return false;
  }
  let shared = 0;
  for (const tok of tokensA) {
    if (tokensB.has(tok)) shared += 1;
  }
  if (shared === 0) return false;
  const union = tokensA.size + tokensB.size - shared;
  if (union > 0 && shared / union >= 0.75) {
    return true;
  }
  const smallerSize = Math.min(tokensA.size, tokensB.size);
  return shared >= 2 && shared === smallerSize;
}

function distinctStoreCount(product: FormattedProduct): number {
  return new Set(product.prices.map((p) => p.store)).size;
}

function sameStoreSets(a: FormattedProduct, b: FormattedProduct): boolean {
  const setA = new Set(a.prices.map((p) => p.store));
  const setB = new Set(b.prices.map((p) => p.store));
  if (setA.size !== setB.size) return false;
  for (const store of setA) {
    if (!setB.has(store)) return false;
  }
  return true;
}

function hasCompatibleSizeForDedup(
  a: FormattedProduct,
  b: FormattedProduct,
  offerA?: StorePriceEntry,
  offerB?: StorePriceEntry,
): boolean {
  const qtyA = parseProductQuantity({
    size: a.size,
    name: a.name,
    storeType: a.storeType,
  });
  const qtyB = parseProductQuantity({
    size: b.size,
    name: b.name,
    storeType: b.storeType,
  });
  if (qtyA && qtyB) {
    const maxUnits = Math.max(qtyA.standardUnits, qtyB.standardUnits);
    return (
      qtyA.unit === qtyB.unit &&
      Math.abs(qtyA.standardUnits - qtyB.standardUnits) <= maxUnits * 0.01
    );
  }

  const unitA = offerA?.unitPrice ?? a.unitPrice;
  const unitB = offerB?.unitPrice ?? b.unitPrice;
  if (unitA && unitB) {
    return (
      unitA.unit === unitB.unit &&
      Math.abs(unitA.price - unitB.price) <= 0.05
    );
  }
  if (!qtyA && !qtyB && !unitA && !unitB) {
    const sizeA = a.size ? normalizeSearchText(a.size).replace(/\s+/g, "") : "";
    const sizeB = b.size ? normalizeSearchText(b.size).replace(/\s+/g, "") : "";
    return sizeA === sizeB;
  }
  return false;
}

function areNearDuplicates(a: FormattedProduct, b: FormattedProduct): boolean {
  // Impex internal duplicates are already handled strictly by dedupeImpexInternalDuplicates
  // using full metadata (productForm, brandName, 1-char-preserving token sets).
  if (
    a.sources.length === 1 &&
    a.sources[0] === "impex" &&
    b.sources.length === 1 &&
    b.sources[0] === "impex"
  ) {
    return false;
  }
  // Never collapse items with two distinct valid standard barcodes.
  const barA = a.barcode && isStandardBarcode(a.barcode) ? a.barcode : null;
  const barB = b.barcode && isStandardBarcode(b.barcode) ? b.barcode : null;
  if (barA && barB && barA !== barB) {
    return false;
  }
  // Never collapse medicines with distinct active dosage strengths (e.g. 300mg vs 150mg).
  const doseA = extractDosageSignature(a.name);
  const doseB = extractDosageSignature(b.name);
  if (
    doseA.length > 0 &&
    doseB.length > 0 &&
    (doseA.length !== doseB.length || doseA.some((d, i) => d !== doseB[i]))
  ) {
    return false;
  }
  // Never collapse medicines with distinct dosage forms (e.g. tablet vs capsule).
  const formA = extractDosageFormSignature(a.name);
  const formB = extractDosageFormSignature(b.name);
  if (formA && formB && formA !== formB) {
    return false;
  }
  if (!a.cheapestStore || !b.cheapestStore || a.prices.length === 0 || b.prices.length === 0) {
    return false;
  }

  const storesA = distinctStoreCount(a);
  const storesB = distinctStoreCount(b);

  if (storesA === 1 || storesB === 1) {
    const single = storesA === 1 ? a : b;
    const other = storesA === 1 ? b : a;
    let matchedSingle: StorePriceEntry | undefined;
    let matchedOther: StorePriceEntry | undefined;

    for (const singleOffer of single.prices) {
      const otherOffer = other.prices.find(
        (offer) =>
          offer.store === singleOffer.store &&
          Math.abs(offer.price - singleOffer.price) <= 0.05,
      );
      if (otherOffer) {
        matchedSingle = singleOffer;
        matchedOther = otherOffer;
        break;
      }
    }

    if (!matchedSingle || !matchedOther) {
      return false;
    }
    if (!hasCompatibleSizeForDedup(single, other, matchedSingle, matchedOther)) {
      return false;
    }
    return areNearDuplicateNames(a.name, b.name);
  }

  if (!sameStoreSets(a, b)) {
    return false;
  }
  if (Math.abs(a.cheapestStore.price - b.cheapestStore.price) > 0.05) {
    return false;
  }
  if (!hasCompatibleSizeForDedup(a, b)) {
    return false;
  }
  return areNearDuplicateNames(a.name, b.name);
}

/**
 * Conservatively collapses barcode-less near-duplicates in an already-sorted list,
 * keeping the better-ranked / richer entry. Never collapses distinct EAN barcodes
 * and never drops a multi-store record in favor of a single-store subset.
 */
export function collapseNearDuplicates(items: FormattedProduct[]): FormattedProduct[] {
  const kept: FormattedProduct[] = [];
  for (const candidate of items) {
    const existingIdx = kept.findIndex((existing) => areNearDuplicates(existing, candidate));
    if (existingIdx === -1) {
      kept.push(candidate);
      continue;
    }
    const existing = kept[existingIdx]!;
    const existingStores = distinctStoreCount(existing);
    const candidateStores = distinctStoreCount(candidate);

    if (candidateStores > existingStores) {
      kept[existingIdx] = candidate;
      // Prune any other smaller subsets in `kept` that are also absorbed by `candidate`.
      for (let j = kept.length - 1; j >= 0; j -= 1) {
        if (j === existingIdx) continue;
        const other = kept[j]!;
        if (
          distinctStoreCount(other) < candidateStores &&
          areNearDuplicates(other, candidate)
        ) {
          kept.splice(j, 1);
        }
      }
      continue;
    }
    if (existingStores > candidateStores) {
      continue;
    }

    // Prefer richer multi-source / barcode / higher-store-count record when the candidate is strictly richer.
    const existingScore =
      (existing.sources.length > 1 ? 4 : 0) +
      (existing.barcode ? 2 : 0) +
      (existing.prices.length > candidate.prices.length ? 1 : 0);
    const candidateScore =
      (candidate.sources.length > 1 ? 4 : 0) +
      (candidate.barcode ? 2 : 0) +
      (candidate.prices.length > existing.prices.length ? 1 : 0);
    if (
      candidateScore > existingScore &&
      Math.abs(
        (candidate.cheapestStore?.price ?? 0) - (existing.cheapestStore?.price ?? 0),
      ) <= 0.005
    ) {
      kept[existingIdx] = candidate;
    }
  }
  return kept;
}
