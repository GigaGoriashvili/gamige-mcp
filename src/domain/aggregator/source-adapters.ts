
import {
  buildDazogeProductUrl,
  tetriToGel,
  type DazogeProductResponse,
  type DazogeSearchItem,
} from "../../client/dazoge-types.js";
import { UpstreamApiError } from "../../client/errors.js";
import {
  buildImpexProductUrl,
  IMPEX_CANONICAL_STORE,
  type ImpexProductDto,
} from "../../client/impex-types.js";
import type {
  GamigeCompareResponse,
  GamigeProduct,
  GamigeProductUrlEntry,
} from "../../client/types.js";
import { roundMoney } from "../formatters.js";
import {
  canonicalizeStoreName,
  findStoreByDazogeSlug,
  findStoreDefinition,
} from "../store-registry.js";
import {
  computeExactComparableUnitPrice,
  isSuspectedWholesalePerKgPricing,
  parseProductQuantity,
  unitFromPharmacyForm,
  type ParsedQuantity,
} from "../unit-price.js";
import type { FormattedProduct, PharmacyMetadata } from "../types.js";
import { normalizePrice, validOldPrice } from "./price-merge.js";
import type { RawStoreOffer } from "./types.js";

export type UnitFamily = "measure" | "count";

export function getUnitFamily(product: FormattedProduct): UnitFamily | null {
  const unit = product.unitPrice?.unit;
  if (!unit) return null;
  return unit === "1L" || unit === "100g" ? "measure" : "count";
}

export function getComparableUnitPrice(product: FormattedProduct): number {
  const up = product.unitPrice;
  if (!up) {
    return product.cheapestStore?.price ?? Number.POSITIVE_INFINITY;
  }
  // Normalize 100g to 1kg (x10) so weight and volume (1L) are directly comparable.
  return up.unit === "100g" ? up.price * 10 : up.price;
}

export function extractErrorMessage(reason: unknown): string {
  if (reason instanceof Error) {
    return reason.message.replace(/\s+/g, " ").trim().slice(0, 200);
  }
  return String(reason).slice(0, 200);
}

export function rawOffersFromGamigeProduct(product: GamigeProduct): RawStoreOffer[] {
  const offers: RawStoreOffer[] = [];
  for (const [store, price] of Object.entries(product.prices ?? {})) {
    if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) continue;
    const oldRaw = product.oldPrices?.[store];
    offers.push({
      store,
      price,
      oldPrice: typeof oldRaw === "number" && Number.isFinite(oldRaw) ? oldRaw : null,
      inStock: true,
      url: null,
      tradeInPrice: null,
    });
  }
  return offers;
}

export function rawOffersFromGamigeCompare(
  compare: GamigeCompareResponse,
  urls: GamigeProductUrlEntry[],
): RawStoreOffer[] {
  const exactUrlMap = new Map<string, GamigeProductUrlEntry>();
  const lowerUrlMap = new Map<string, GamigeProductUrlEntry>();
  const canonicalUrlMap = new Map<string, GamigeProductUrlEntry>();

  for (const entry of urls) {
    exactUrlMap.set(entry.store, entry);
    lowerUrlMap.set(entry.store.trim().toLowerCase(), entry);
    canonicalUrlMap.set(canonicalizeStoreName(entry.store), entry);
  }

  return (compare.stores ?? [])
    .filter(
      (entry) =>
        typeof entry.price === "number" &&
        Number.isFinite(entry.price) &&
        entry.price > 0,
    )
    .map((entry) => {
      const canonical = canonicalizeStoreName(entry.store);
      const urlEntry =
        exactUrlMap.get(entry.store) ??
        lowerUrlMap.get(entry.store.trim().toLowerCase()) ??
        canonicalUrlMap.get(canonical);
      const oldRaw = entry.oldPrice ?? compare.product.oldPrices?.[entry.store] ?? null;

      return {
        store: entry.store,
        price: entry.price,
        oldPrice: typeof oldRaw === "number" && Number.isFinite(oldRaw) ? oldRaw : null,
        inStock: Boolean(entry.inStock),
        url: urlEntry?.url?.trim() ? urlEntry.url.trim() : null,
        tradeInPrice:
          typeof urlEntry?.trade_in_price === "number" &&
          Number.isFinite(urlEntry.trade_in_price)
            ? roundMoney(urlEntry.trade_in_price)
            : null,
      };
    });
}

export function rawOfferFromDazogeSearchItem(item: DazogeSearchItem): RawStoreOffer | null {
  if (typeof item.price !== "number" || !Number.isFinite(item.price) || item.price <= 0) {
    return null;
  }
  const price = tetriToGel(item.price);
  if (price <= 0) {
    return null;
  }
  const oldPrice =
    typeof item.old_price === "number" &&
    Number.isFinite(item.old_price) &&
    item.old_price > item.price
      ? tetriToGel(item.old_price)
      : null;

  return {
    store: item.store?.name ?? "Unknown",
    price,
    oldPrice,
    inStock: true,
    url: null,
    tradeInPrice: null,
  };
}

export function rawOffersFromDazogeProduct(product: DazogeProductResponse): RawStoreOffer[] {
  const offers: RawStoreOffer[] = [];
  for (const p of product.prices ?? []) {
    if (typeof p.price !== "number" || !Number.isFinite(p.price) || p.price <= 0) {
      continue;
    }
    const price = tetriToGel(p.price);
    if (price <= 0) {
      continue;
    }
    const oldPrice =
      typeof p.old_price === "number" &&
      Number.isFinite(p.old_price) &&
      p.old_price > p.price
        ? tetriToGel(p.old_price)
        : null;
    offers.push({
      store: p.store_name,
      price,
      oldPrice,
      inStock: true,
      url: null,
      tradeInPrice: null,
    });
  }
  return offers;
}

export function inferDazogeStoreType(storeName: string): string | null {
  const def = findStoreDefinition(storeName);
  return def ? def.sector : null;
}

export function resolveImpexQuantity(product: ImpexProductDto): {
  quantity: ParsedQuantity | null;
  syntheticSize: string | null;
} {
  // Always prefer text parsing from name first because Products/Get/{id} can return
  // quantityInPackage: 1 even for multi-tablet packs (e.g. N50).
  const fromName = parseProductQuantity({
    size: null,
    name: product.name,
    storeType: "pharmacy",
  });
  if (fromName) {
    return { quantity: fromName, syntheticSize: null };
  }
  if (product.quantityInPackage !== null && product.quantityInPackage >= 2) {
    const unit = unitFromPharmacyForm(product.name, product.productForm);
    const raw = `N${product.quantityInPackage}`;
    return {
      quantity: {
        unit,
        standardUnits: product.quantityInPackage,
        raw,
      },
      syntheticSize: raw,
    };
  }
  return { quantity: null, syntheticSize: null };
}

export function rawOfferFromImpexProduct(
  product: ImpexProductDto,
  impexBaseUrl: string,
): RawStoreOffer | null {
  const activePrice = product.discountedPrice;
  if (!Number.isFinite(activePrice) || activePrice <= 0) {
    return null;
  }
  const price = normalizePrice(activePrice);
  if (price <= 0) {
    return null;
  }
  const oldPrice = validOldPrice(price, product.price);
  return {
    store: IMPEX_CANONICAL_STORE,
    price,
    oldPrice,
    inStock: product.inStock,
    url: buildImpexProductUrl(impexBaseUrl, product.productId),
    tradeInPrice: null,
  };
}

export function buildImpexPharmacyMeta(
  product: ImpexProductDto,
  options: { includeDetail?: boolean } = {},
): PharmacyMetadata | undefined {
  const meta: PharmacyMetadata = {};
  if (product.generic) {
    meta.generic = product.generic;
  }
  if (product.dispensingGroup) {
    meta.dispensingGroup = product.dispensingGroup;
  }
  if (typeof product.prescriptionRequired === "boolean") {
    meta.prescriptionRequired = product.prescriptionRequired;
  }
  if (product.country) {
    meta.country = product.country;
  }
  if (product.isReferential === true) {
    meta.isReferential = true;
  }
  if (options.includeDetail) {
    if (product.pharmacotherapeuticGroup) {
      meta.pharmacotherapeuticGroup = product.pharmacotherapeuticGroup;
    }
    if (product.atcCode) {
      meta.atcCode = product.atcCode;
    }
  }
  return Object.keys(meta).length > 0 ? meta : undefined;
}



export function interleaveMultiArrays<T>(arrays: readonly (readonly T[])[]): T[] {
  const out: T[] = [];
  let maxLen = 0;
  for (const arr of arrays) {
    if (arr.length > maxLen) maxLen = arr.length;
  }
  for (let i = 0; i < maxLen; i += 1) {
    for (const arr of arrays) {
      if (i < arr.length) {
        out.push(arr[i]!);
      }
    }
  }
  return out;
}

export function isNotFoundError(error: unknown): boolean {
  return error instanceof UpstreamApiError && error.status === 404;
}
