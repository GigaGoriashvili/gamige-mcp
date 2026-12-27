import type {
  CheapestByStoreEntry,
  FormattedCompareResult,
  FormattedProduct,
} from "./types.js";

/**
 * Single source of truth for product ID prefixes that support live per-branch
 * stock lookups via `find_nearest_branches({ product_id, lat, lng })`.
 */
export const LIVE_BRANCH_STOCK_ID_PREFIXES: readonly string[] = ["impex:"];

export const SEARCH_PRESCRIPTION_REQUIRED_HINT =
  "Prescription notice: items with pharmacyMeta.prescriptionRequired=true require a prescription; explicitly inform the user.";

export const COMPARE_PRESCRIPTION_REQUIRED_HINT =
  "Prescription notice: this medicine has pharmacyMeta.prescriptionRequired=true (requires a prescription); explicitly inform the user.";

export function supportsLiveBranchStock(
  productId: string | null | undefined,
): boolean {
  if (!productId) {
    return false;
  }
  const normalized = productId.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return LIVE_BRANCH_STOCK_ID_PREFIXES.some((prefix) =>
    normalized.startsWith(prefix.toLowerCase()),
  );
}

export function collectLiveStockPrefixes(
  productIds: Iterable<string>,
): string[] {
  const matched = new Set<string>();
  for (const rawId of productIds) {
    if (!rawId) continue;
    const normalized = rawId.trim().toLowerCase();
    for (const prefix of LIVE_BRANCH_STOCK_ID_PREFIXES) {
      if (normalized.startsWith(prefix.toLowerCase())) {
        matched.add(prefix);
      }
    }
  }
  return LIVE_BRANCH_STOCK_ID_PREFIXES.filter((prefix) => matched.has(prefix));
}

export function buildSearchLiveBranchStockHint(
  prefixes: readonly string[],
): string {
  return `Live branch stock: for ${prefixes.map((p) => `${p}<id>`).join(", ")} items, call find_nearest_branches with product_id and GPS (lat, lng) to find nearest in-stock branches.`;
}

export function buildCompareLiveBranchStockHint(productId: string): string {
  return `Live branch stock: call find_nearest_branches with product_id='${productId}' and GPS (lat, lng) to find nearest in-stock branches.`;
}

export function appendUniqueHint(hints: string[], hint: string): void {
  const trimmed = hint.trim();
  if (!trimmed || hints.includes(trimmed)) {
    return;
  }
  hints.push(trimmed);
}

export function appendSearchCapabilityHints(
  hints: string[],
  context: {
    products: readonly Pick<FormattedProduct, "id" | "pharmacyMeta">[];
    cheapestByStore?: readonly Pick<CheapestByStoreEntry, "id">[];
  },
): void {
  if (
    context.products.some(
      (product) => product.pharmacyMeta?.prescriptionRequired === true,
    )
  ) {
    appendUniqueHint(hints, SEARCH_PRESCRIPTION_REQUIRED_HINT);
  }

  const productIds: string[] = [];
  for (const product of context.products) {
    productIds.push(product.id);
  }
  if (context.cheapestByStore) {
    for (const entry of context.cheapestByStore) {
      productIds.push(entry.id);
    }
  }

  const prefixes = collectLiveStockPrefixes(productIds);
  if (prefixes.length > 0) {
    appendUniqueHint(hints, buildSearchLiveBranchStockHint(prefixes));
  }
}

export function collectCompareCapabilityHints(
  product: Pick<FormattedCompareResult["product"], "id" | "pharmacyMeta">,
): string[] {
  const hints: string[] = [];
  if (product.pharmacyMeta?.prescriptionRequired === true) {
    appendUniqueHint(hints, COMPARE_PRESCRIPTION_REQUIRED_HINT);
  }
  if (supportsLiveBranchStock(product.id)) {
    appendUniqueHint(hints, buildCompareLiveBranchStockHint(product.id));
  }
  return hints;
}
