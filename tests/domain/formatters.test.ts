import { describe, expect, it } from "vitest";
import {
  buildGamigeProductUrl,
  formatBranches,
  formatCategories,
  formatCompactSearchProduct,
  formatCompareResult,
  formatFuelPrices,
  formatMobileTariffs,
  formatProduct,
  normalizeNutritionAnalysis,
} from "../../src/domain/formatters.js";

describe("formatters", () => {
  it("builds gamige.com product URLs using /p/{slug} with /?p={id} fallback", () => {
    expect(
      buildGamigeProductUrl("https://gamige.com/", {
        id: "7541",
        slug: "basso-olive-oil-7541",
      }),
    ).toBe("https://gamige.com/p/basso-olive-oil-7541");

    expect(
      buildGamigeProductUrl("https://gamige.com", {
        id: "7541",
      }),
    ).toBe("https://gamige.com/?p=7541");
  });

  it("formats products with sorted prices, cheapest store, spread, and discounts", () => {
    const formatted = formatProduct(
      {
        id: "7541",
        name: "BASSO Olive Oil 500ml",
        size: "500ml",
        category: "სურსათი",
        prices: { Goodwill: 26.25, Agrohub: 12.95, Carrefour: 19.95 },
        oldPrices: { Agrohub: 21.95 },
        barcode: "8004123002752",
        slug: "basso-7541",
        storeType: "grocery",
        priceTrend: "up",
      },
      "https://gamige.com",
    );

    expect(formatted.cheapestStore).toEqual({ store: "აგროჰაბი", price: 12.95 });
    expect(formatted.highestPrice).toEqual({ store: "გუდვილი", price: 26.25 });
    expect(formatted.storeSpread).toEqual({ amount: 13.3, percent: 50.67 });
    expect(formatted.bestDiscount).toEqual({
      store: "აგროჰაბი",
      price: 12.95,
      oldPrice: 21.95,
      discountAmount: 9,
      discountPercent: 41,
    });
    expect(formatted.prices.map((p) => p.store)).toEqual([
      "აგროჰაბი",
      "კარფური",
      "გუდვილი",
    ]);
    expect(formatted.prices[1]?.deltaFromCheapest).toBe(7);
    expect(formatted.unitPrice).toEqual({
      price: 25.9,
      unit: "1L",
      label: "25.90 ₾/1ლ",
    });
    expect(formatted.prices[0]?.unitPrice).toEqual({
      price: 25.9,
      unit: "1L",
      label: "25.90 ₾/1ლ",
    });
    expect(formatted.url).toBe("https://gamige.com/p/basso-7541");
    expect(formatted.urls).toEqual({ gamige: "https://gamige.com/p/basso-7541" });
    expect(formatted.sources).toEqual(["gamige"]);
  });

  it("merges direct store URLs case-insensitively in formatCompareResult", () => {
    const result = formatCompareResult(
      {
        product: {
          id: "11338644",
          name: "ETA Milk Frother",
          prices: { Kontakt: 29.99, EE: 39.99 },
          oldPrices: { Kontakt: 49.99 },
          slug: "eta-11338644",
          storeType: "electronics",
        },
        bestPrice: { store: "Kontakt", price: 29.99 },
        stores: [
          { store: "EE", price: 39.99, delta: 10, inStock: true, oldPrice: null },
          { store: "Kontakt", price: 29.99, delta: 0, inStock: true, oldPrice: 49.99 },
        ],
      },
      [
        {
          store: "kontakt",
          url: "https://kontakt.ge/eta",
          price: 29.99,
          trade_in_price: 25.0,
        },
      ],
      "https://gamige.com",
    );

    expect(result.stores[0]).toMatchObject({
      store: "Kontakt",
      price: 29.99,
      oldPrice: 49.99,
      discountAmount: 20,
      discountPercent: 40.01,
      url: "https://kontakt.ge/eta",
      tradeInPrice: 25,
    });
    expect(result.stores[1]?.url).toBeNull();
    expect(result.priceSpread).toEqual({
      minPrice: 29.99,
      maxPrice: 39.99,
      savingsAmount: 10,
      savingsPercent: 25.01,
    });
  });

  it("normalizes empty nutrition object to null", () => {
    const normalized = normalizeNutritionAnalysis(
      {
        found: true,
        name: "President",
        nutrition: {},
        aiAnalysis: "General summary",
        nameBasedAnalysis: true,
      },
      { name: "President", source: "name" },
    );

    expect(normalized.found).toBe(true);
    expect(normalized.nutrition).toBeNull();
    expect(normalized.aiAnalysis).toBe("General summary");
    expect(normalized.nameBasedAnalysis).toBe(true);
  });

  it("filters and sorts fuel prices ascending and builds cheapestByFuelType", () => {
    const formatted = formatFuelPrices(
      {
        cached_at: "2026-12-16T14:48:44.839Z",
        stale: false,
        prices: [
          {
            company: "Wissol",
            fuel_type: "პრემიუმი",
            grade: "RON 95",
            price: 4.19,
            original_name: "ეკო პრემიუმი",
            self_service_price: 4.09,
          },
          {
            company: "Lukoil",
            fuel_type: "პრემიუმი",
            grade: "RON 95",
            price: 4.12,
            original_name: "Premium Avangard",
          },
          {
            company: "SOCAR",
            fuel_type: "LPG",
            grade: "LPG",
            price: 2.09,
            original_name: "თხევადი აირი",
          },
        ],
      },
      { fuelType: "RON 95" },
    );

    expect(formatted.count).toBe(2);
    expect(formatted.cheapest?.company).toBe("Lukoil");
    expect(formatted.prices.map((p) => p.company)).toEqual(["Lukoil", "Wissol"]);
    expect(formatted.cheapestByFuelType["პრემიუმი"]?.price).toBe(4.12);
  });

  it("filters mobile tariffs by operator, category, validity, and maxPrice", () => {
    const result = formatMobileTariffs(
      {
        generated_for: "2026-06-17",
        operators: ["Magti", "Silknet", "Cellfie"],
        cards: [
          {
            category: "ინტერნეტი",
            title: "4-7GB · 30 დღე",
            validity: 30,
            n: 3,
            ops: [
              { operator: "Magti", name: "5 000 MB", price: 12, spec: "5GB", best: false },
              { operator: "Silknet", name: "5,000 MB", price: 7, spec: "5GB", best: true },
              { operator: "Cellfie", name: "5 GB", price: 7, spec: "5GB", best: false },
            ],
          },
          {
            category: "ულიმიტო ინტერნეტი",
            title: "1 დღე",
            validity: 1,
            n: 1,
            ops: [{ operator: "Magti", name: "1 დღე", price: 2, spec: "Unlimited", best: true }],
          },
        ],
      },
      { validityDays: 30, maxPrice: 10 },
    );

    expect(result.count).toBe(1);
    expect(result.packages[0]?.offers.map((o) => o.operator)).toEqual([
      "Cellfie",
      "Silknet",
    ]);
    expect(result.packages[0]?.cheapestOffer?.price).toBe(7);
  });

  it("formats categories extracting total and flagging English slugs", () => {
    const result = formatCategories(
      { ყველა: 20476, dairy: 1213, "რძის პროდუქტი": 737, drinks: 2379 },
      "grocery",
    );

    expect(result.totalProducts).toBe(20476);
    expect(result.categories.map((c) => c.key)).toEqual([
      "drinks",
      "dairy",
      "რძის პროდუქტი",
    ]);
    expect(result.categories[0]?.isEnglishSlug).toBe(true);
    expect(result.categories[2]?.isEnglishSlug).toBe(false);
    expect(result.note).toContain("English category slugs");
  });

  it("sorts branches ascending by distanceKm and canonicalizes known store names", () => {
    const sorted = formatBranches([
      { store: "Carrefour", name: "C1", address: "Addr C", lat: 41.7, lng: 44.8, distanceKm: 2.5 },
      { store: "A", name: "A1", address: "Addr A", lat: 41.7, lng: 44.8, distanceKm: 1.1 },
    ]);
    expect(sorted.map((b) => b.store)).toEqual(["A", "კარფური"]);
  });

  it("formats compact search product retaining full details and omitting bloat", () => {
    const formatted = formatProduct(
      {
        id: "7541",
        name: "სანტე რძე 3.2% ულტრაპასტერიზებული 1ლ",
        size: "1ლ",
        category: "dairy",
        prices: { "2 Nabiji": 5.39, Carrefour: 5.8 },
        oldPrices: { "2 Nabiji": 5.95 },
        barcode: "4860051003018",
        slug: "sante-milk",
        storeType: "grocery",
        image: "https://example.com/milk.jpg",
        priceTrend: "stable",
      },
      "https://gamige.com",
    );
    formatted.storeCount = 5;

    const compact = formatCompactSearchProduct(formatted);
    expect(compact).toEqual({
      id: "7541",
      name: "სანტე რძე 3.2% ულტრაპასტერიზებული 1ლ",
      size: "1ლ",
      category: "dairy",
      barcode: "4860051003018",
      cheapestStore: { store: "ორი ნაბიჯი", price: 5.39 },
      unitPrice: "5.39 ₾/1ლ",
      bestDiscount: {
        store: "ორი ნაბიჯი",
        price: 5.39,
        oldPrice: 5.95,
        discountPercent: 9.41,
      },
      storeCount: 5,
      prices: [
        { store: "ორი ნაბიჯი", price: 5.39, oldPrice: 5.95 },
        { store: "კარფური", price: 5.8 },
      ],
      url: "https://gamige.com/p/sante-milk",
      sources: ["gamige"],
    });
    expect("image" in compact).toBe(false);
    expect("urls" in compact).toBe(false);
    expect("priceTrend" in compact).toBe(false);
    expect("storeSpread" in compact).toBe(false);
    expect("highestPrice" in compact).toBe(false);
  });

  it("drops zero and negative prices in formatProduct and formatCompareResult", () => {
    const product = formatProduct(
      {
        id: "p-zero",
        name: "Milk 1L",
        size: "1ლ",
        prices: { Carrefour: 0, Goodwill: -2.5, SPAR: 4.5, Agrohub: 5.5 },
        slug: "milk-zero",
        storeType: "grocery",
      },
      "https://gamige.com",
    );
    expect(product.cheapestStore).toEqual({ store: "სპარი", price: 4.5 });
    expect(product.highestPrice).toEqual({ store: "აგროჰაბი", price: 5.5 });
    expect(product.prices.map((p) => p.store)).toEqual(["სპარი", "აგროჰაბი"]);
    expect(product.prices[0]?.deltaFromCheapest).toBe(0);
    expect(product.prices[1]?.deltaFromCheapest).toBe(1);

    const compared = formatCompareResult(
      {
        product: {
          id: "p-zero",
          name: "Milk 1L",
          size: "1ლ",
          prices: { Carrefour: 0, SPAR: 4.5, Agrohub: 5.5 },
          storeType: "grocery",
        },
        bestPrice: { store: "Carrefour", price: 0 },
        stores: [
          { store: "Carrefour", price: 0, delta: 0, inStock: true, oldPrice: null },
          { store: "Goodwill", price: -1, delta: -1, inStock: true, oldPrice: null },
          { store: "SPAR", price: 4.5, delta: 4.5, inStock: true, oldPrice: null },
          { store: "Agrohub", price: 5.5, delta: 5.5, inStock: true, oldPrice: null },
        ],
      },
      [],
      "https://gamige.com",
    );
    expect(compared.bestPrice).toEqual({ store: "სპარი", price: 4.5 });
    expect(compared.stores.map((s) => ({ store: s.store, price: s.price, delta: s.delta }))).toEqual([
      { store: "სპარი", price: 4.5, delta: 0 },
      { store: "აგროჰაბი", price: 5.5, delta: 1 },
    ]);
  });
});
