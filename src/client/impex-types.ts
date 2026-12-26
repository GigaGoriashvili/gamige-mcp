import {
  IMPEX_ID_PREFIX,
  makeImpexCompositeId,
  parseCompositeProductId,
} from "./product-id.js";

export { IMPEX_ID_PREFIX, makeImpexCompositeId, parseCompositeProductId };

export const IMPEX_CANONICAL_STORE = "იმპექსი";

export type ImpexSortOption = 1 | 2 | 3;

export interface ImpexRawProductImage {
  imageUrl?: string | null;
}

export interface ImpexRawProductAttribute {
  attributeId?: number;
  value?: string | null;
  attribute?: {
    name?: string | null;
  } | null;
}

export interface ImpexRawProduct {
  productId: number;
  name: string;
  price: number;
  discountedPrice?: number | null;
  discountPercent?: number | null;
  inStock?: boolean;
  categoryId?: number | null;
  categoryName?: string | null;
  brandName?: string | null;
  partialUnit?: boolean;
  isReferential?: boolean;
  quantityInPackage?: number | null;
  productForm?: string | null;
  productImages?: ImpexRawProductImage[] | null;
  productAttributes?: ImpexRawProductAttribute[] | null;
  shortDescription?: string | null;
  fullDescription?: string | null;
}

export interface ImpexRawSearchResponse {
  products: ImpexRawProduct[];
  totalCount?: number;
  pageNumber?: number;
  pageSize?: number;
  totalPages?: number;
}

export interface ImpexSearchParams {
  query: string;
  pageNumber?: number;
  pageSize?: number;
  sortingOptionId?: ImpexSortOption;
  categoryId?: number;
  minPrice?: number;
  maxPrice?: number;
}

/**
 * Slim normalized Impex product DTO cached in L1/L2 (drops verbose HTML
 * fullDescription and redundant nested catalog metadata while retaining
 * compact structured pharmaceutical fields).
 */
export interface ImpexProductDto {
  productId: number;
  name: string;
  price: number;
  discountedPrice: number;
  discountPercent: number;
  inStock: boolean;
  categoryName: string | null;
  brandName: string | null;
  partialUnit: boolean;
  quantityInPackage: number | null;
  productForm: string | null;
  imageUrl: string | null;
  generic: string | null;
  dispensingGroup: string | null;
  prescriptionRequired: boolean | null;
  country: string | null;
  isReferential: boolean;
  pharmacotherapeuticGroup: string | null;
  atcCode: string | null;
}

export interface ImpexSearchResultDto {
  products: ImpexProductDto[];
  totalCount: number;
  pageNumber: number;
  pageSize: number;
  totalPages: number;
}

export interface ImpexRawBranch {
  id: number;
  name: string;
  branchAddress?: string | null;
  city?: string | null;
  regionName?: string | null;
  districtName?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  officeHours?: string | null;
  is24Hour?: boolean;
  isActive?: boolean;
  isOpenNow?: boolean;
  phone?: string | null;
}

export interface ImpexBranchDto {
  id: number;
  name: string;
  address: string;
  city: string | null;
  region: string | null;
  lat: number;
  lng: number;
  officeHours: string | null;
  is24Hour: boolean;
  phone: string | null;
  isActive: boolean;
}

const CYRILLIC_TO_LATIN_HOMOGLYPHS: Readonly<Record<string, string>> = {
  А: "A",
  а: "A",
  В: "B",
  в: "B",
  С: "C",
  с: "C",
  Е: "E",
  е: "E",
  Н: "H",
  н: "H",
  І: "I",
  і: "I",
  К: "K",
  к: "K",
  М: "M",
  м: "M",
  О: "O",
  о: "O",
  Р: "P",
  р: "P",
  Т: "T",
  т: "T",
  Х: "X",
  х: "X",
};

const EARTH_RADIUS_KM = 6_371;

const TBILISI_TIME_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Tbilisi",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function trimmedOrNull(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeHomoglyphs(input: string): string {
  let out = "";
  for (const ch of input) {
    out += CYRILLIC_TO_LATIN_HOMOGLYPHS[ch] ?? ch;
  }
  return out;
}

export function parseImpexPrescriptionRequired(
  dispensingGroup: string | null | undefined,
): boolean | null {
  const text = trimmedOrNull(dispensingGroup);
  if (!text) {
    return null;
  }
  const upper = normalizeHomoglyphs(text).toUpperCase();
  if (
    /(?:^|[^A-Z0-9])(III|3)(?:[^A-Z0-9]|$)/.test(upper) ||
    /ურეცეპტ/.test(text)
  ) {
    return false;
  }
  if (
    /(?:^|[^A-Z0-9])(I|II|1|2)(?:[^A-Z0-9]|$)/.test(upper) ||
    /რეცეპტ/.test(text)
  ) {
    return true;
  }
  return null;
}

export function cleanImpexShortDescription(
  raw: string | null | undefined,
  maxLength = 300,
): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const decoded = raw
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
  if (!decoded) {
    return null;
  }
  if (decoded.length <= maxLength) {
    return decoded;
  }
  return `${decoded.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

export function extractImpexAtcCode(
  fullDescription: string | null | undefined,
): string | null {
  if (typeof fullDescription !== "string" || fullDescription.trim() === "") {
    return null;
  }
  const plain = fullDescription
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ");

  const labelRegex = /(?:ათქ(?:\s*კოდი)?|ATC(?:\s*code)?|АТХ(?:\s*код)?)\s*[:\-–—.]?\s*/gi;
  const atcPattern =
    /^(?:[^A-Z0-9]{0,4})([ABCDGHJLMNPRSV])\s*(\d{2})\s*([A-Z])\s*([A-Z])\s*(\d{2})(?=$|[^A-Z0-9])/;

  let match: RegExpExecArray | null;
  while ((match = labelRegex.exec(plain)) !== null) {
    const startIdx = match.index + match[0].length;
    const window = normalizeHomoglyphs(plain.slice(startIdx, startIdx + 24)).toUpperCase();
    const atcMatch = atcPattern.exec(window);
    if (atcMatch) {
      return `${atcMatch[1]}${atcMatch[2]}${atcMatch[3]}${atcMatch[4]}${atcMatch[5]}`;
    }
  }
  return null;
}

export function buildImpexProductUrl(
  baseUrl: string,
  productId: number | string,
): string {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  return `${normalizedBase}/product/${encodeURIComponent(String(productId).trim())}`;
}

export function projectImpexProduct(raw: ImpexRawProduct): ImpexProductDto | null {
  if (
    typeof raw.productId !== "number" ||
    !Number.isInteger(raw.productId) ||
    raw.productId <= 0
  ) {
    return null;
  }

  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name) {
    return null;
  }

  const rawPriceValid =
    typeof raw.price === "number" && Number.isFinite(raw.price) && raw.price > 0;
  const rawDiscValid =
    typeof raw.discountedPrice === "number" &&
    Number.isFinite(raw.discountedPrice) &&
    raw.discountedPrice > 0;

  const rPrice = rawPriceValid ? roundMoney(raw.price) : 0;
  const rDisc = rawDiscValid ? roundMoney(raw.discountedPrice!) : 0;

  const hasPrice = rPrice > 0;
  const hasDisc = rDisc > 0;
  if (!hasPrice && !hasDisc) {
    return null;
  }

  let price: number;
  let discountedPrice: number;
  let discountPercent: number;

  if (hasPrice && hasDisc) {
    if (rDisc < rPrice) {
      price = rPrice;
      discountedPrice = rDisc;
      discountPercent =
        typeof raw.discountPercent === "number" &&
        Number.isFinite(raw.discountPercent) &&
        raw.discountPercent > 0
          ? Math.round(raw.discountPercent)
          : Math.round(((rPrice - rDisc) / rPrice) * 100);
    } else {
      // Equal or inverted discountedPrice -> treat base price as active price with no discount.
      price = rPrice;
      discountedPrice = rPrice;
      discountPercent = 0;
    }
  } else if (hasPrice) {
    price = rPrice;
    discountedPrice = rPrice;
    discountPercent = 0;
  } else {
    price = rDisc;
    discountedPrice = rDisc;
    discountPercent = 0;
  }

  let generic: string | null = null;
  let dispensingGroup: string | null = null;
  let country: string | null = null;
  let attrBrand: string | null = null;

  if (Array.isArray(raw.productAttributes)) {
    for (const attr of raw.productAttributes) {
      if (!attr) continue;
      const attrName = attr.attribute?.name?.trim();
      const val = trimmedOrNull(attr.value);
      if (!val) continue;

      if (!generic && (attr.attributeId === 5 || attrName === "ჯენერიკი")) {
        generic = val;
      } else if (
        !dispensingGroup &&
        (attr.attributeId === 30 || attrName === "გაცემის ფორმა")
      ) {
        dispensingGroup = val;
      } else if (!country && (attr.attributeId === 1 || attrName === "ქვეყანა")) {
        country = val;
      } else if (!attrBrand && (attr.attributeId === 3 || attrName === "ბრენდი")) {
        attrBrand = val;
      }
    }
  }

  let imageUrl: string | null = null;
  if (Array.isArray(raw.productImages)) {
    for (const img of raw.productImages) {
      const url = trimmedOrNull(img?.imageUrl);
      if (url) {
        imageUrl = url;
        break;
      }
    }
  }

  const quantityInPackage =
    typeof raw.quantityInPackage === "number" &&
    Number.isFinite(raw.quantityInPackage) &&
    raw.quantityInPackage > 0
      ? raw.quantityInPackage
      : null;

  return {
    productId: raw.productId,
    name,
    price,
    discountedPrice,
    discountPercent,
    inStock: raw.inStock !== false,
    categoryName: trimmedOrNull(raw.categoryName),
    brandName: trimmedOrNull(raw.brandName) ?? attrBrand,
    partialUnit: raw.partialUnit === true,
    quantityInPackage,
    productForm: trimmedOrNull(raw.productForm),
    imageUrl,
    generic,
    dispensingGroup,
    prescriptionRequired: parseImpexPrescriptionRequired(dispensingGroup),
    country,
    isReferential: raw.isReferential === true,
    pharmacotherapeuticGroup: cleanImpexShortDescription(raw.shortDescription),
    atcCode: extractImpexAtcCode(raw.fullDescription),
  };
}

export function projectImpexSearchResponse(
  raw: ImpexRawSearchResponse,
  fallbackPage: number,
  fallbackPageSize: number,
): ImpexSearchResultDto {
  const products: ImpexProductDto[] = [];
  if (Array.isArray(raw.products)) {
    for (const item of raw.products) {
      const dto = projectImpexProduct(item);
      if (dto) {
        products.push(dto);
      }
    }
  }

  const pageNumber =
    typeof raw.pageNumber === "number" &&
    Number.isFinite(raw.pageNumber) &&
    raw.pageNumber >= 1
      ? Math.floor(raw.pageNumber)
      : fallbackPage;
  const pageSize =
    typeof raw.pageSize === "number" &&
    Number.isFinite(raw.pageSize) &&
    raw.pageSize >= 1
      ? Math.floor(raw.pageSize)
      : fallbackPageSize;
  const totalCount =
    typeof raw.totalCount === "number" &&
    Number.isFinite(raw.totalCount) &&
    raw.totalCount >= 0
      ? Math.floor(raw.totalCount)
      : products.length;
  const totalPages =
    typeof raw.totalPages === "number" &&
    Number.isFinite(raw.totalPages) &&
    raw.totalPages >= 0
      ? Math.floor(raw.totalPages)
      : pageSize > 0
        ? Math.ceil(totalCount / pageSize)
        : 0;

  return {
    products,
    totalCount,
    pageNumber,
    pageSize,
    totalPages,
  };
}

export function projectImpexBranch(raw: ImpexRawBranch): ImpexBranchDto | null {
  if (
    !raw ||
    typeof raw.id !== "number" ||
    !Number.isInteger(raw.id) ||
    raw.id <= 0
  ) {
    return null;
  }

  const name = trimmedOrNull(raw.name);
  if (!name) {
    return null;
  }

  const lat = raw.latitude;
  const lng = raw.longitude;
  if (
    typeof lat !== "number" ||
    typeof lng !== "number" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180 ||
    (lat === 0 && lng === 0)
  ) {
    return null;
  }

  const city = trimmedOrNull(raw.city);
  const region = trimmedOrNull(raw.regionName);

  return {
    id: raw.id,
    name,
    address: trimmedOrNull(raw.branchAddress) ?? city ?? region ?? "",
    city,
    region,
    lat,
    lng,
    officeHours: trimmedOrNull(raw.officeHours),
    is24Hour: raw.is24Hour === true,
    phone: trimmedOrNull(raw.phone),
    isActive: raw.isActive !== false,
  };
}

export function projectImpexBranches(raw: unknown): ImpexBranchDto[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<number>();
  const out: ImpexBranchDto[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const dto = projectImpexBranch(item as ImpexRawBranch);
    if (!dto || seen.has(dto.id)) continue;
    seen.add(dto.id);
    out.push(dto);
  }
  return out;
}

export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const rLat1 = toRad(lat1);
  const rLat2 = toRad(lat2);
  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLng = Math.sin(dLng / 2);
  const a =
    sinHalfLat * sinHalfLat +
    Math.cos(rLat1) * Math.cos(rLat2) * sinHalfLng * sinHalfLng;
  const c = 2 * Math.atan2(Math.sqrt(Math.max(0, a)), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_RADIUS_KM * c;
}

export function computeIsOpenNowTbilisi(
  officeHours: string | null | undefined,
  is24Hour: boolean,
  nowMs?: number,
): boolean | undefined {
  if (is24Hour) {
    return true;
  }
  const trimmed = trimmedOrNull(officeHours);
  if (!trimmed) {
    return undefined;
  }
  if (
    trimmed === "24/7" ||
    trimmed === "24:00" ||
    /^0?0:00\s*[-–—]\s*(?:24:00|0?0:00)$/.test(trimmed)
  ) {
    return true;
  }

  const match = /^(\d{1,2}):(\d{2})\s*[-–—]\s*(\d{1,2}):(\d{2})$/.exec(trimmed);
  if (!match) {
    return undefined;
  }

  const openH = Number.parseInt(match[1]!, 10);
  const openM = Number.parseInt(match[2]!, 10);
  const closeH = Number.parseInt(match[3]!, 10);
  const closeM = Number.parseInt(match[4]!, 10);

  if (
    openH < 0 ||
    openH > 23 ||
    openM < 0 ||
    openM > 59 ||
    closeH < 0 ||
    closeH > 24 ||
    closeM < 0 ||
    closeM > 59 ||
    (closeH === 24 && closeM !== 0)
  ) {
    return undefined;
  }

  const openMin = openH * 60 + openM;
  const closeMin = closeH * 60 + closeM;

  const parts = TBILISI_TIME_FORMATTER.formatToParts(new Date(nowMs ?? Date.now()));
  const hourStr = parts.find((p) => p.type === "hour")?.value;
  const minStr = parts.find((p) => p.type === "minute")?.value;
  if (!hourStr || !minStr) {
    return undefined;
  }
  const curH = Number.parseInt(hourStr, 10) % 24;
  const curM = Number.parseInt(minStr, 10);
  const curMin = curH * 60 + curM;

  if (openMin === closeMin) {
    return true;
  }
  if (openMin < closeMin) {
    return curMin >= openMin && curMin < closeMin;
  }
  return curMin >= openMin || curMin < closeMin;
}
