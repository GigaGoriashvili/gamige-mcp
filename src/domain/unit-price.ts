export type StandardUnit = "100g" | "1L" | "1pc" | "1tab";

export interface ParsedQuantity {
  unit: StandardUnit;
  /** Number of standard units (e.g. 400g -> 4 units of "100g", 500ml -> 0.5 units of "1L"). */
  standardUnits: number;
  raw: string;
}

export interface UnitPrice {
  price: number;
  unit: StandardUnit;
  label: string;
}

const UNIT_LABEL_SUFFIX: Record<StandardUnit, string> = {
  "100g": "100გრ",
  "1L": "1ლ",
  "1tab": "ტაბ",
  "1pc": "ც",
};

const MAX_WEIGHT_GRAMS = 100_000;
const MAX_VOLUME_LITERS = 1_000;
const MAX_ITEM_COUNT = 10_000;

function normalizeText(input: string): string {
  // Convert decimal commas inside numbers (e.g. "0,4" -> "0.4")
  return input.trim().replace(/(\d),(\d)/g, "$1.$2");
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function toNumber(raw: string): number {
  return Number.parseFloat(raw);
}

function weightToParsed(grams: number, raw: string): ParsedQuantity | null {
  if (!Number.isFinite(grams) || grams <= 0 || grams > MAX_WEIGHT_GRAMS) {
    return null;
  }
  return {
    unit: "100g",
    standardUnits: grams / 100,
    raw: raw.trim(),
  };
}

function volumeToParsed(liters: number, raw: string): ParsedQuantity | null {
  if (!Number.isFinite(liters) || liters <= 0 || liters > MAX_VOLUME_LITERS) {
    return null;
  }
  return {
    unit: "1L",
    standardUnits: liters,
    raw: raw.trim(),
  };
}

function countToParsed(
  count: number,
  unit: "1pc" | "1tab",
  raw: string,
): ParsedQuantity | null {
  if (!Number.isFinite(count) || count <= 0 || count > MAX_ITEM_COUNT) {
    return null;
  }
  return {
    unit,
    standardUnits: count,
    raw: raw.trim(),
  };
}

function convertWeightAmount(amount: number, unitToken: string): number | null {
  const u = unitToken.toLowerCase();
  if (u === "კგ" || u === "kg") {
    return amount * 1000;
  }
  if (u === "გრ" || u === "გრამი" || u === "გრამ" || u === "გ" || u === "g") {
    return amount;
  }
  return null;
}

function convertVolumeAmount(amount: number, unitToken: string): number | null {
  const u = unitToken.toLowerCase().replace(/\.$/, "");
  if (u === "ლიტრი" || u === "ლიტრ" || u === "ლ" || u === "l") {
    return amount;
  }
  if (u === "მლ" || u === "ml") {
    return amount / 1000;
  }
  return null;
}

function isPrecededByNumberOrLetter(text: string, index: number): boolean {
  if (index <= 0) {
    return false;
  }
  const ch = text[index - 1]!;
  return /[0-9a-zA-Zა-ჰ.]/.test(ch);
}

function isPrecededByWholesalePieceMarker(
  text: string,
  index: number,
  count: number,
): boolean {
  const prefix = text.slice(0, index);
  // Ignore ERP carton suffixes like "*12ც" or "1*24ც", while keeping single-item "12*1ც".
  if (count > 1 && /\*\s*$/.test(prefix)) {
    return true;
  }
  // Ignore wholesale container markers like "(ყუთი=24ც)" or "(ტომარა=25ც)".
  if (/(?:ყუთი|ყუთში|ტომარა|ტომარაში)\s*[=:]\s*$/i.test(prefix)) {
    return true;
  }
  return false;
}

// Wholesale ERP asterisk carton notation (forward "16*130გ", "10*1კგ" or reversed "1*12 ლ")
const ERP_CARTON_RE =
  /\d+(?:\.\d+)?\s*\*\s*\d+(?:\.\d+)?\s*(?:კგ|kg|გრ|გრამი|გრამ|გ|g|ლიტრი|ლიტრ|ლ\.?|l|მლ|ml)(?![ა-ჰa-zA-Z])/i;

// Pharmaceutical concentration expressions (e.g. "100მგ/5მლ", "708მგ/100მლ", "0.1გრ /100მლ", "0.15მგ/დოზა")
const DOSAGE_CONCENTRATION_RE =
  /\d+(?:\.\d+)?\s*(?:მგ|mg|მკგ|mcg|µg|μg|სე|iu|გრ|გრამი|გ|g)\s*\/\s*(?:\d+(?:\.\d+)?\s*)?(?:მლ|ml|გრ|გ|g|დოზა|dose)(?![ა-ჰa-zA-Z])/gi;

const DOSAGE_CONCENTRATION_DENOM_VOL_RE =
  /\d+(?:\.\d+)?\s*(?:მგ|mg|მკგ|mcg|µg|μg|სე|iu|გრ|გრამი|გ|g)\s*\/\s*(\d+(?:\.\d+)?)\s*(მლ|ml|ლ\.?|l)(?![ა-ჰa-zA-Z])/gi;

// Baby/diaper target weight ranges (e.g. "11-16კგ", "9-15კგ", "15+კგ")
const WEIGHT_RANGE_RE =
  /\d+(?:\.\d+)?\s*[-–—]\s*\d+(?:\.\d+)?\s*(?:კგ|kg)(?![ა-ჰa-zA-Z])/gi;
const WEIGHT_PLUS_RE = /\d+(?:\.\d+)?\s*\+\s*(?:კგ|kg)(?![ა-ჰa-zA-Z])/gi;

const DIAPER_PRODUCT_RE =
  /(?:საფენ|პამპერს|pampers|huggies|ჰაგის|libero|ლიბერო|ბავშვის\s+ტრუს|ტრუსი.*(?:S\d|N\d|კგ|kg)|diaper)/i;

const EXPLICIT_TABLET_RE = /(?:ტაბლეტ|ტაბ\.|აბი|კაფსულ|დრაჟე|პასტილ|tablet|capsul)/i;
const NON_TABLET_PACK_RE =
  /(?:ამპულ|ფლაკონ|საფენ|პამპერს|pampers|huggies|ჰაგის|ტრუსი|ხელსახოც|სანთელ|სუპოზიტორ|შპრიც|პლასტირ|ნემს|პაკეტ|საშეტ|ბამბ|პრეზერვატივ|ტესტ|ნიღაბ|ხელთათმან|სუსპენზი|სიროფ|ხსნარ|wipes|diaper|ampoul|suppositor|sachet|syringe)/i;

const PHARMACY_DOSE_FORM_RE =
  /(?:ამპულ|ფლაკონ|ტაბლეტ|კაფსულ|სანთელ|სუპოზიტორ|საშეტ|სუსპენზია|დრაჟე|ampoul|tablet|capsul|suppositor|sachet)/i;

// 1. Multipack weight or volume: e.g. "2x500მლ", "6×1.5ლ", "4 x 125გრ"
// Note: "*" is intentionally excluded because Georgian retail ERP imports use "*"
// for wholesale carton counts (e.g. "16*130გ", "10*1კგ") while pricing a single unit.
const MULTIPACK_RE =
  /(\d+)\s*[x×х]\s*(\d+(?:\.\d+)?)\s*(კგ|kg|გრ|გრამი|გრამ|გ|g|ლიტრი|ლიტრ|ლ|l|მლ|ml)(?![ა-ჰa-zA-Z])/gi;

// 2. Single weight: exclude mg/mcg dosages via unit list & letter lookahead
const WEIGHT_RE =
  /(\d+(?:\.\d+)?)\s*(კგ|kg|გრ|გრამი|გრამ|გ|g)(?![ა-ჰa-zA-Z])/gi;

// 3. Single volume: ensure trailing boundary prevents "ლარი" matching "ლ"
const VOLUME_RE =
  /(\d+(?:\.\d+)?)\s*(ლიტრი|ლიტრ|ლ\.?|l|მლ|ml)(?![ა-ჰa-zA-Z])/gi;

// 4a. Explicit pharmacy tablet/capsule units
const TAB_RE =
  /(\d+)\s*(ტაბლეტი|ტაბ\.?|აბი|კაფსულა|კაფს\.?|tablets?|tabs?|capsules?|caps?)(?![ა-ჰa-zA-Z])/gi;

// 4b. Pack notation: N20, .N28, №30, #50 (only when count >= 6 or pharmacy sector)
const PACK_N_RE = /(?:^|[\s/(\[.,-])(?:N|№|#)\s*(\d+)(?![ა-ჰa-zA-Z\d])/g;

// 5. Piece / unit count
const PIECE_RE =
  /(\d+)\s*(ცალი|ცალ|ც\.?|pcs?|pieces?|პაკეტი|პაკ\.?|ამპულა|ფლაკონი)(?![ა-ჰa-zA-Z])/gi;

function packUnitForText(text: string): "1tab" | "1pc" {
  return NON_TABLET_PACK_RE.test(text) && !EXPLICIT_TABLET_RE.test(text)
    ? "1pc"
    : "1tab";
}

/**
 * Infers whether a structured pharmacy package quantity represents tablets/capsules
 * ("1tab") or discrete pieces/ampoules/diapers/sachets ("1pc").
 */
export function unitFromPharmacyForm(
  name: string,
  productForm?: string | null,
): "1tab" | "1pc" {
  if (EXPLICIT_TABLET_RE.test(name)) {
    return "1tab";
  }
  const combined = productForm ? `${name} ${productForm}` : name;
  if (NON_TABLET_PACK_RE.test(combined)) {
    return "1pc";
  }
  if (productForm && EXPLICIT_TABLET_RE.test(productForm)) {
    return "1tab";
  }
  return "1tab";
}

function hasMatchingConcentrationDenominatorVolume(
  name: string,
  volumeLiters: number,
): boolean {
  const normalized = normalizeText(name);
  DOSAGE_CONCENTRATION_DENOM_VOL_RE.lastIndex = 0;
  for (const match of normalized.matchAll(DOSAGE_CONCENTRATION_DENOM_VOL_RE)) {
    const amount = toNumber(match[1]!);
    const denomLiters = convertVolumeAmount(amount, match[2]!);
    if (
      denomLiters !== null &&
      Math.abs(denomLiters - volumeLiters) <= Math.max(denomLiters, volumeLiters) * 0.01
    ) {
      return true;
    }
  }
  return false;
}

function parseFromSingleText(
  rawText: string,
  storeType: string | null | undefined,
  allowMultipack = true,
): ParsedQuantity | null {
  const normalized = normalizeText(rawText);
  if (!normalized) {
    return null;
  }

  const isDiaper = DIAPER_PRODUCT_RE.test(normalized);
  const normalizedStoreType = storeType?.trim().toLowerCase() || "";
  const isPharmacy = normalizedStoreType === "pharmacy";

  // When multipacks are disallowed (e.g. "1 ცალი" SKU whose name carries a case count
  // like "6x50მლ"), strip the leading count+operator so WEIGHT_RE/VOLUME_RE can match
  // the single-unit amount without being blocked by the preceding "x".
  const baseText = (allowMultipack
    ? normalized
    : normalized.replace(
        /\d+\s*[x×х]\s*(?=\d+(?:\.\d+)?\s*(?:კგ|kg|გრ|გრამი|გრამ|გ|g|ლიტრი|ლიტრ|ლ\.?|l|მლ|ml)(?![ა-ჰa-zA-Z]))/gi,
        "",
      ))
    .replace(DOSAGE_CONCENTRATION_RE, " ")
    .replace(WEIGHT_RANGE_RE, " ")
    .replace(WEIGHT_PLUS_RE, " ");

  // Normalize reversed ERP carton notation on large units (e.g. "1*12 ლ" -> "1 ლ", "0.5*24 ლ" -> "0.5 ლ").
  const text = baseText.replace(
    /(\d+(?:\.\d+)?)\s*\*\s*(\d+(?:\.\d+)?)\s*(კგ|kg|ლიტრი|ლიტრ|ლ\.?|l)(?![ა-ჰa-zA-Z])/gi,
    (full, leftRaw: string, rightRaw: string, unitTok: string) => {
      const left = toNumber(leftRaw);
      const right = toNumber(rightRaw);
      if (
        Number.isFinite(left) &&
        left > 0 &&
        left <= 5 &&
        Number.isFinite(right) &&
        Number.isInteger(right) &&
        right >= 6
      ) {
        return `${leftRaw} ${unitTok}`;
      }
      return full;
    },
  );

  // 1. Multipack weight or volume
  if (allowMultipack) {
    MULTIPACK_RE.lastIndex = 0;
    for (const match of text.matchAll(MULTIPACK_RE)) {
      const idx = match.index ?? 0;
      if (isPrecededByNumberOrLetter(text, idx)) continue;
      const count = toNumber(match[1]!);
      const amount = toNumber(match[2]!);
      const unitToken = match[3]!;
      if (!Number.isFinite(count) || count <= 0 || count > 1000) continue;

      const grams = convertWeightAmount(amount, unitToken);
      if (grams !== null) {
        const parsed = weightToParsed(count * grams, match[0]);
        if (parsed) return parsed;
      }

      const liters = convertVolumeAmount(amount, unitToken);
      if (liters !== null) {
        const parsed = volumeToParsed(count * liters, match[0]);
        if (parsed) return parsed;
      }
    }
  }

  // 2. Single weight (skip kg baby-weight labels on diapers/training pants)
  WEIGHT_RE.lastIndex = 0;
  for (const match of text.matchAll(WEIGHT_RE)) {
    const idx = match.index ?? 0;
    if (isPrecededByNumberOrLetter(text, idx)) continue;
    const unitTok = match[2]!.toLowerCase();
    if (isDiaper && (unitTok === "კგ" || unitTok === "kg")) continue;
    const amount = toNumber(match[1]!);
    const grams = convertWeightAmount(amount, match[2]!);
    if (grams !== null) {
      const parsed = weightToParsed(grams, match[0]);
      if (parsed) return parsed;
    }
  }

  // 2b. Multi-unit pharmacy dose packs take precedence over per-ampoule/per-sachet volume
  // (e.g. "Analgin ამპულა 50% 2მლ N10" -> 10 pcs, "leniref სუსპენზია 15მლ N24" -> 24 pcs).
  const hasDoseForm = PHARMACY_DOSE_FORM_RE.test(normalized);
  if (hasDoseForm && (isPharmacy || !normalizedStoreType)) {
    PACK_N_RE.lastIndex = 0;
    for (const match of normalized.matchAll(PACK_N_RE)) {
      const count = toNumber(match[1]!);
      if (count < 2 || (isDiaper && count <= 7)) continue;
      const parsed = countToParsed(count, packUnitForText(normalized), match[0].trim());
      if (parsed) return parsed;
    }
  }

  // 3. Single volume
  VOLUME_RE.lastIndex = 0;
  for (const match of text.matchAll(VOLUME_RE)) {
    const idx = match.index ?? 0;
    if (isPrecededByNumberOrLetter(text, idx)) continue;
    const amount = toNumber(match[1]!);
    const liters = convertVolumeAmount(amount, match[2]!);
    if (liters !== null) {
      const parsed = volumeToParsed(liters, match[0]);
      if (parsed) return parsed;
    }
  }

  // 4a. Explicit tablet/capsule count
  TAB_RE.lastIndex = 0;
  for (const match of text.matchAll(TAB_RE)) {
    const idx = match.index ?? 0;
    if (isPrecededByNumberOrLetter(text, idx)) continue;
    const count = toNumber(match[1]!);
    const parsed = countToParsed(count, "1tab", match[0]);
    if (parsed) return parsed;
  }

  // 4b. N20 / .N28 / №30 / #50 pharmacy pack notation
  if (isPharmacy || !normalizedStoreType) {
    PACK_N_RE.lastIndex = 0;
    for (const match of text.matchAll(PACK_N_RE)) {
      const count = toNumber(match[1]!);
      if (isDiaper && count <= 7) continue;
      if (isPharmacy || count >= 6) {
        const parsed = countToParsed(count, packUnitForText(normalized), match[0].trim());
        if (parsed) return parsed;
      }
    }
  }

  // 5. Generic piece/unit count
  PIECE_RE.lastIndex = 0;
  for (const match of text.matchAll(PIECE_RE)) {
    const idx = match.index ?? 0;
    if (isPrecededByNumberOrLetter(text, idx)) continue;
    const count = toNumber(match[1]!);
    if (isPrecededByWholesalePieceMarker(text, idx, count)) continue;
    const parsed = countToParsed(count, "1pc", match[0]);
    if (parsed) return parsed;
  }

  return null;
}

export function parseProductQuantity(input: {
  size?: string | null;
  name?: string | null;
  storeType?: string | null;
}): ParsedQuantity | null {
  let fromSize: ParsedQuantity | null = null;
  if (input.size && input.size.trim() !== "") {
    fromSize = parseFromSingleText(input.size, input.storeType);
    if (fromSize && fromSize.unit !== "1pc") {
      // Upstream sources (e.g. dazoge.info) may pre-multiply ERP carton notation into
      // `volume` (e.g. "1*12 ლ" -> "12 ლ", "10*1კგ" -> "10 კგ"); prefer the cleaned
      // single-unit amount from `name` when it is smaller in the same unit.
      if (input.name && ERP_CARTON_RE.test(normalizeText(input.name))) {
        const fromName = parseFromSingleText(input.name, input.storeType, false);
        if (
          fromName &&
          fromName.unit === fromSize.unit &&
          fromSize.standardUnits > fromName.standardUnits
        ) {
          return fromName;
        }
      }
      // Upstream sources (e.g. dazoge.info) may extract a syrup concentration denominator
      // (e.g. "100მგ/5მლ" -> volume: "0.005 ლ") instead of the bottle volume ("200მლ").
      if (
        fromSize.unit === "1L" &&
        input.name &&
        hasMatchingConcentrationDenominatorVolume(input.name, fromSize.standardUnits)
      ) {
        const fromName = parseFromSingleText(input.name, input.storeType);
        if (
          fromName &&
          fromName.unit === "1L" &&
          fromName.standardUnits > fromSize.standardUnits
        ) {
          return fromName;
        }
      }
      return fromSize;
    }
  }
  if (input.name && input.name.trim() !== "") {
    const isSinglePieceSize =
      fromSize !== null && fromSize.unit === "1pc" && fromSize.standardUnits === 1;
    const fromName = parseFromSingleText(
      input.name,
      input.storeType,
      !isSinglePieceSize,
    );
    if (
      fromName &&
      (!fromSize ||
        fromName.unit !== "1pc" ||
        (isSinglePieceSize && fromName.standardUnits > 1))
    ) {
      return fromName;
    }
  }
  return fromSize;
}

export interface UnitPriceContext {
  name?: string | null;
  size?: string | null;
}

// Explicit wholesale bulk-container markers (intentionally excludes retail multipack "შეკვრა=").
const WHOLESALE_BULK_CONTAINER_RE =
  /(?:ტომარა|ტომარაში|ყუთი|ყუთში|მეშოკი|მეშოკში)\s*[=:]/i;

/**
 * Detects bulk 10kg+ weight SKUs that are likely priced per 1kg in upstream ERP data
 * (e.g. "შვრიის ფანტელი 25კგ (ტომარა=25კგ)" at 1.70 GEL, or "ნიგოზი 10კგ (ტომარა=10კგ)" at 25 GEL).
 */
export function isSuspectedWholesalePerKgPricing(params: {
  name?: string | null;
  size?: string | null;
  price: number;
  quantity: ParsedQuantity | null;
}): boolean {
  const { name, size, price, quantity } = params;
  if (
    !quantity ||
    quantity.unit !== "100g" ||
    !Number.isFinite(quantity.standardUnits) ||
    quantity.standardUnits < 100 ||
    !Number.isFinite(price) ||
    price <= 0
  ) {
    return false;
  }

  const kg = quantity.standardUnits / 10;
  const pricePerKg = price / kg;
  if (pricePerKg < 0.35) {
    return true;
  }

  const text = `${name ?? ""} ${size ?? ""}`;
  return (
    WHOLESALE_BULK_CONTAINER_RE.test(text) && pricePerKg < 3.0 && price < 35
  );
}

/**
 * Returns the unrounded unit price normalized to a comparable scale
 * (GEL per 1kg for "100g", GEL per 1L/1pc/1tab otherwise) for accurate sorting.
 */
export function computeExactComparableUnitPrice(
  price: number,
  quantity: ParsedQuantity | null,
  context?: UnitPriceContext,
): number | null {
  if (
    !quantity ||
    !Number.isFinite(price) ||
    price <= 0 ||
    !Number.isFinite(quantity.standardUnits) ||
    quantity.standardUnits <= 0
  ) {
    return null;
  }

  if (
    isSuspectedWholesalePerKgPricing({
      name: context?.name,
      size: context?.size,
      price,
      quantity,
    })
  ) {
    return null;
  }

  return quantity.unit === "100g"
    ? price / (quantity.standardUnits / 10)
    : price / quantity.standardUnits;
}

export function computeUnitPrice(
  price: number,
  quantity: ParsedQuantity | null,
  context?: UnitPriceContext,
): UnitPrice | null {
  const exactComparable = computeExactComparableUnitPrice(
    price,
    quantity,
    context,
  );
  if (exactComparable === null || !quantity) {
    return null;
  }

  const unitPrice = roundMoney(price / quantity.standardUnits);
  const suffix = UNIT_LABEL_SUFFIX[quantity.unit];
  return {
    price: unitPrice,
    unit: quantity.unit,
    label: `${unitPrice.toFixed(2)} ₾/${suffix}`,
  };
}
