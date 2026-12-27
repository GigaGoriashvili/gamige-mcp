
import { roundMoney } from "../formatters.js";
import { canonicalizeStoreName, normalizeStoreKey } from "../store-registry.js";
import {
  computeExactComparableUnitPrice,
  isSuspectedWholesalePerKgPricing,
  type ParsedQuantity,
} from "../unit-price.js";
import type { CheapestByStoreEntry, FormattedProduct } from "../types.js";
import type { UnitFamily } from "./source-adapters.js";
import type { AggregatedSearchSort } from "./types.js";

export function computeCheapestByStore(params: {
  items: readonly FormattedProduct[];
  sort: AggregatedSearchSort;
  applyRelevanceTiering: boolean;
  dominantFamily: UnitFamily | null;
  scoreMap: ReadonlyMap<FormattedProduct, 0 | 1 | 2 | 3>;
  quantityMap: ReadonlyMap<FormattedProduct, ParsedQuantity | null>;
}): CheapestByStoreEntry[] {
  const { items, sort, applyRelevanceTiering, dominantFamily, scoreMap, quantityMap } =
    params;

  interface Candidate {
    entry: CheapestByStoreEntry;
    relevanceBucket: 0 | 1 | 2 | 3;
    suspected: boolean;
    familyRank: 0 | 1 | 2;
    compareValue: number;
  }

  const bestByStore = new Map<string, Candidate>();

  for (const item of items) {
    const score = scoreMap.get(item) ?? 0;
    const relevanceBucket: 0 | 1 | 2 | 3 = !applyRelevanceTiering ? 3 : score;
    const quantity = quantityMap.get(item) ?? null;
    const unitContext = { name: item.name, size: item.size };

    for (const offer of item.prices) {
      if (!Number.isFinite(offer.price) || offer.price <= 0) continue;
      const store = offer.store;
      const offerSuspected = isSuspectedWholesalePerKgPricing({
        ...unitContext,
        price: offer.price,
        quantity,
      });
      let familyRank: 0 | 1 | 2 = 2;
      let compareValue = offer.price;

      if (sort === "unit_price_asc") {
        const exact = computeExactComparableUnitPrice(
          offer.price,
          quantity,
          unitContext,
        );
        if (exact !== null && offer.unitPrice) {
          const family: UnitFamily =
            offer.unitPrice.unit === "1L" || offer.unitPrice.unit === "100g"
              ? "measure"
              : "count";
          familyRank = !dominantFamily || family === dominantFamily ? 0 : 1;
          compareValue = exact;
        } else {
          familyRank = 2;
          compareValue = offer.price;
        }
      }

      const candidateEntry: CheapestByStoreEntry = {
        store,
        id: item.id,
        name: item.name,
        price: offer.price,
      };
      if (item.size) {
        candidateEntry.size = item.size;
      }
      if (offer.oldPrice !== null) {
        candidateEntry.oldPrice = offer.oldPrice;
      }
      if (offer.unitPrice) {
        candidateEntry.unitPrice = offer.unitPrice.label;
      }
      if (offerSuspected) {
        candidateEntry.pricePerKgSuspected = true;
      }

      const existing = bestByStore.get(store);
      if (!existing) {
        bestByStore.set(store, {
          entry: candidateEntry,
          relevanceBucket,
          suspected: offerSuspected,
          familyRank,
          compareValue,
        });
        continue;
      }

      let isBetter = false;
      if (relevanceBucket !== existing.relevanceBucket) {
        isBetter = relevanceBucket > existing.relevanceBucket;
      } else if (offerSuspected !== existing.suspected) {
        isBetter = !offerSuspected;
      } else if (sort === "unit_price_asc") {
        if (familyRank !== existing.familyRank) {
          isBetter = familyRank < existing.familyRank;
        } else if (compareValue !== existing.compareValue) {
          isBetter = compareValue < existing.compareValue;
        } else {
          isBetter = offer.price < existing.entry.price;
        }
      } else {
        isBetter = offer.price < existing.entry.price;
      }

      if (isBetter) {
        bestByStore.set(store, {
          entry: candidateEntry,
          relevanceBucket,
          suspected: offerSuspected,
          familyRank,
          compareValue,
        });
      }
    }
  }

  return [...bestByStore.values()]
    .sort((a, b) => {
      if (applyRelevanceTiering && a.relevanceBucket !== b.relevanceBucket) {
        return b.relevanceBucket - a.relevanceBucket;
      }
      if (a.suspected !== b.suspected) {
        return Number(a.suspected) - Number(b.suspected);
      }
      if (sort === "unit_price_asc") {
        if (a.familyRank !== b.familyRank) return a.familyRank - b.familyRank;
        if (a.compareValue !== b.compareValue) return a.compareValue - b.compareValue;
      }
      if (a.entry.price !== b.entry.price) return a.entry.price - b.entry.price;
      return a.entry.store.localeCompare(b.entry.store, "ka");
    })
    .map((candidate) => candidate.entry);
}
