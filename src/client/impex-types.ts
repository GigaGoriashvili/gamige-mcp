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
 * fullDescription/shortDescription and redundant nested catalog metadata).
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
}

export interface ImpexSearchResultDto {
  products: ImpexProductDto[];
  totalCount: number;
  pageNumber: number;
  pageSize: number;
  totalPages: number;
}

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
  if (Array.isArray(raw.productAttributes)) {
    for (const attr of raw.productAttributes) {
      if (
        attr &&
        (attr.attributeId === 5 || attr.attribute?.name?.trim() === "ჯენერიკი")
      ) {
        const val = trimmedOrNull(attr.value);
        if (val) {
          generic = val;
          break;
        }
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
    brandName: trimmedOrNull(raw.brandName),
    partialUnit: raw.partialUnit === true,
    quantityInPackage,
    productForm: trimmedOrNull(raw.productForm),
    imageUrl,
    generic,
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
