import { describe, expect, it } from "vitest";
import {
  buildGamigeProductUrl,
  formatBranches,
  formatCategories,
  formatCompactBarcodeResult,
  formatCompactCompareResult,
  formatCompactDiscountProduct,
  formatCompactSearchProduct,
  formatCompareResult,
  formatFuelPrices,
  formatImpexBranches,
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

  it("prioritizes inStock, deduplicates canonical store names, and returns priceSpread=null on tied prices in formatCompareResult", () => {
    const compared = formatCompareResult(
      {
        product: {
          id: "p-oos",
          name: "Coffee 250g",
          size: "250g",
          prices: { Carrefour: 12.0, Goodwill: 15.0, SPAR: 15.0 },
          oldPrices: { Carrefour: 18.0 },
          storeType: "grocery",
        },
        bestPrice: { store: "Carrefour", price: 12.0 },
        stores: [
          { store: "Carrefour", price: 12.0, delta: 0, inStock: false, oldPrice: 18.0 },
          { store: "Goodwill", price: 16.0, delta: 4.0, inStock: false, oldPrice: 20.0 },
          { store: "გუდვილი", price: 15.0, delta: 3.0, inStock: true, oldPrice: null },
          { store: "SPAR", price: 15.0, delta: 3.0, inStock: true, oldPrice: null },
        ],
      },
      [
        { store: "Goodwill", url: "https://goodwill.ge/coffee", price: 16.0, trade_in_price: 13.0 },
      ],
      "https://gamige.com",
    );

    expect(compared.bestPrice).toEqual({ store: "გუდვილი", price: 15.0 });
    expect(compared.priceSpread).toBeNull();
    expect(compared.stores).toHaveLength(3);
    expect(compared.stores[0]).toMatchObject({
      store: "გუდვილი",
      price: 15.0,
      inStock: true,
      delta: 0,
      url: "https://goodwill.ge/coffee",
      tradeInPrice: 13.0,
      oldPrice: 20.0,
    });
    expect(compared.stores[1]).toMatchObject({
      store: "სპარი",
      price: 15.0,
      inStock: true,
      delta: 0,
    });
    expect(compared.stores[2]).toMatchObject({
      store: "კარფური",
      price: 12.0,
      inStock: false,
      delta: -3.0,
    });
  });

  it("formats compact compare, barcode (unified + fallback + not found), and discount payloads without null bloat", () => {
    const prod = formatProduct(
      {
        id: "7541",
        name: "BASSO Olive Oil 500ml",
        size: "500ml",
        category: "grocery",
        prices: { Agrohub: 12.95, Goodwill: 26.25 },
        oldPrices: { Agrohub: 21.95 },
        barcode: "8004123002752",
        slug: "basso-7541",
        storeType: "grocery",
        image: "https://example.com/img.jpg",
        priceTrend: "down",
      },
      "https://gamige.com",
    );

    const compactDiscount = formatCompactDiscountProduct(prod);
    expect(compactDiscount.storeSpread).toEqual({ amount: 13.3, percent: 50.67 });
    expect("image" in compactDiscount).toBe(false);
    expect("urls" in compactDiscount).toBe(false);
    expect("priceTrend" in compactDiscount).toBe(false);
    expect("highestPrice" in compactDiscount).toBe(false);

    const cmp = formatCompareResult(
      {
        product: {
          id: "7541",
          name: "BASSO Olive Oil 500ml",
          size: "500ml",
          prices: { Agrohub: 12.95, Goodwill: 26.25 },
          oldPrices: { Agrohub: 21.95 },
          barcode: "8004123002752",
          slug: "basso-7541",
          storeType: "grocery",
          image: "https://example.com/img.jpg",
          priceTrend: "down",
        },
        bestPrice: { store: "Agrohub", price: 12.95 },
        stores: [
          { store: "Agrohub", price: 12.95, delta: 0, inStock: true, oldPrice: 21.95 },
          { store: "Goodwill", price: 26.25, delta: 13.3, inStock: true, oldPrice: null },
        ],
      },
      [{ store: "Goodwill", url: "https://goodwill.ge/basso", price: 26.25 }],
      "https://gamige.com",
    );

    const compactCmp = formatCompactCompareResult(cmp);
    expect("image" in compactCmp.product).toBe(false);
    expect("priceTrend" in compactCmp.product).toBe(false);
    expect(compactCmp.unitPrice).toBe("25.90 ₾/1ლ");
    expect("priceConflicts" in compactCmp).toBe(false);
    expect("url" in compactCmp.stores[0]!).toBe(false);
    expect(compactCmp.stores[1]?.url).toBe("https://goodwill.ge/basso");
    expect("oldPrice" in compactCmp.stores[1]!).toBe(false);

    const barcodeNotFound = formatCompactBarcodeResult({
      found: false,
      barcode: "0000",
      currency: "GEL",
      sources: [],
      sourceStatus: { gamige: "ok", dazoge: "skipped" },
      warnings: [],
      product: null,
      comparison: null,
      nutrition: null,
    });
    expect(barcodeNotFound).toEqual({
      found: false,
      barcode: "0000",
      currency: "GEL",
      sources: [],
      sourceStatus: { gamige: "ok", dazoge: "skipped" },
      product: null,
    });
    expect("comparison" in barcodeNotFound).toBe(false);

    const barcodeFallback = formatCompactBarcodeResult({
      found: true,
      barcode: "8004123002752",
      currency: "GEL",
      sources: ["gamige"],
      sourceStatus: { gamige: "ok", dazoge: "skipped" },
      warnings: ["gamige.com compare failed: HTTP 500"],
      product: prod,
      comparison: null,
      nutrition: null,
    });
    expect("comparison" in barcodeFallback).toBe(false);
    expect("nutrition" in barcodeFallback).toBe(false);
    expect("prices" in barcodeFallback.product!).toBe(false);
    expect(barcodeFallback.bestDiscount).toEqual(prod.bestDiscount);
    expect(barcodeFallback.priceSpread).toEqual({
      minPrice: 12.95,
      maxPrice: 26.25,
      savingsAmount: 13.3,
      savingsPercent: 50.67,
    });
    expect(barcodeFallback.stores?.[0]).toMatchObject({
      store: "აგროჰაბი",
      price: 12.95,
      inStock: true,
      unitPrice: "25.90 ₾/1ლ",
    });
  });

  it("sets pricePerKgSuspected only for suspected wholesale bulk sacks in formatProduct and formatCompactSearchProduct", () => {
    const suspected = formatProduct(
      {
        id: "jibe-oats-25kg",
        name: "შვრიის ფანტელი 25კგ ხარშვის გარეშე (ტომარა=25კგ)",
        size: "25 კგ",
        prices: { Jibe: 1.7 },
        slug: "jibe-oats",
        storeType: "grocery",
      },
      "https://gamige.com",
    );
    expect(suspected.unitPrice).toBeNull();
    expect(suspected.pricePerKgSuspected).toBe(true);
    const compactSuspected = formatCompactSearchProduct(suspected);
    expect(compactSuspected.unitPrice).toBeUndefined();
    expect(compactSuspected.pricePerKgSuspected).toBe(true);

    const normal = formatProduct(
      {
        id: "flour-25kg",
        name: "ფქვილი 25კგ (ტომარა=25კგ)",
        size: "25 კგ",
        prices: { Jibe: 45 },
        slug: "flour-25kg",
        storeType: "grocery",
      },
      "https://gamige.com",
    );
    expect(normal.unitPrice).toEqual({
      price: 0.18,
      unit: "100g",
      label: "0.18 ₾/100გრ",
    });
    expect("pricePerKgSuspected" in normal).toBe(false);
    expect("pricePerKgSuspected" in formatCompactSearchProduct(normal)).toBe(false);
  });

  it("emits staleWarning on formatMobileTariffs only when generated_for is older than staleThresholdDays", () => {
    const baseCards = [
      {
        category: "ინტერნეტი",
        title: "4-7GB · 30 დღე",
        validity: 30,
        n: 1,
        ops: [{ operator: "Silknet", name: "5GB", price: 7, spec: "5GB", best: true }],
      },
    ];
    const fixedNow = () => Date.parse("2026-12-23T00:00:00Z");

    // 189 days old (> 60) -> staleWarning populated
    const stale = formatMobileTariffs(
      { generated_for: "2026-06-17", operators: ["Silknet"], cards: baseCards },
      {},
      { now: fixedNow },
    );
    expect(stale.staleWarning).toBe(
      "Upstream mobile tariff data was last updated on 2026-06-17 (189 days ago); verify current prices and package terms with the operator.",
    );

    // Exactly 60 days old (<= 60) -> staleWarning omitted
    const fresh = formatMobileTariffs(
      { generated_for: "2026-10-24", operators: ["Silknet"], cards: baseCards },
      {},
      { now: fixedNow },
    );
    expect("staleWarning" in fresh).toBe(false);

    // Missing or unparseable generated_for -> staleWarning omitted
    const missing = formatMobileTariffs(
      { generated_for: "", operators: ["Silknet"], cards: baseCards },
      {},
      { now: fixedNow },
    );
    expect("staleWarning" in missing).toBe(false);

    const unparseable = formatMobileTariffs(
      { generated_for: "not-a-date", operators: ["Silknet"], cards: baseCards },
      {},
      { now: fixedNow },
    );
    expect("staleWarning" in unparseable).toBe(false);
  });

  it("formats Impex branches by Haversine distance with dynamic Tbilisi open status and omits optional false flags", () => {
    const nowMs = Date.parse("2026-12-26T06:00:00Z"); // 10:00 GET
    const result = formatImpexBranches(
      [
        {
          id: 2,
          name: "Far 24h",
          address: "Far St",
          city: "Tbilisi",
          region: "Tbilisi",
          lat: 41.75,
          lng: 44.8,
          officeHours: null,
          is24Hour: true,
          phone: "577111111",
          isActive: true,
        },
        {
          id: 1,
          name: "Near Daytime",
          address: "Near St",
          city: "Tbilisi",
          region: "Tbilisi",
          lat: 41.716,
          lng: 44.828,
          officeHours: "9:00-22:00",
          is24Hour: false,
          phone: "577222222",
          isActive: true,
        },
        {
          id: 3,
          name: "Inactive",
          address: "Closed St",
          city: "Tbilisi",
          region: "Tbilisi",
          lat: 41.7151,
          lng: 44.8271,
          officeHours: "9:00-22:00",
          is24Hour: false,
          phone: null,
          isActive: false,
        },
      ],
      { lat: 41.7151, lng: 44.8271 },
      { inStock: true, nowMs },
    );

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({
      store: "იმპექსი",
      name: "Near Daytime",
      officeHours: "9:00-22:00",
      phone: "577222222",
      isOpenNow: true,
      inStock: true,
      source: "impex",
    });
    expect("is24Hour" in result[0]!).toBe(false);
    expect(result[1]).toMatchObject({
      name: "Far 24h",
      isOpenNow: true,
      is24Hour: true,
      inStock: true,
      source: "impex",
    });
    expect("officeHours" in result[1]!).toBe(false);
    expect(result[0]!.distanceKm).toBeLessThan(result[1]!.distanceKm);

    const limited = formatImpexBranches(
      [
        {
          id: 1,
          name: "Near",
          address: "Near",
          city: null,
          region: null,
          lat: 41.716,
          lng: 44.828,
          officeHours: null,
          is24Hour: false,
          phone: null,
          isActive: true,
        },
        {
          id: 2,
          name: "Far",
          address: "Far",
          city: null,
          region: null,
          lat: 41.75,
          lng: 44.8,
          officeHours: null,
          is24Hour: false,
          phone: null,
          isActive: true,
        },
      ],
      { lat: 41.7151, lng: 44.8271 },
      { limit: 1, nowMs },
    );
    expect(limited).toHaveLength(1);
    expect(limited[0]?.name).toBe("Near");
    expect("inStock" in limited[0]!).toBe(false);
  });

  it("preserves pharmacyMeta in compact search/compare formatters and omits it on non-Impex items", () => {
    const baseProd = formatProduct(
      {
        id: "impex:444966",
        name: "Co-Irda",
        prices: { "იმპექსი": 14.7 },
        storeType: "pharmacy",
      },
      "https://gamige.com",
    );
    expect("pharmacyMeta" in formatCompactSearchProduct(baseProd)).toBe(false);

    baseProd.pharmacyMeta = {
      generic: "Irbesartan",
      dispensingGroup: "II ჯგუფი",
      prescriptionRequired: true,
      country: "თურქეთი",
    };
    expect(formatCompactSearchProduct(baseProd).pharmacyMeta).toEqual({
      generic: "Irbesartan",
      dispensingGroup: "II ჯგუფი",
      prescriptionRequired: true,
      country: "თურქეთი",
    });

    const cmp = formatCompareResult(
      {
        product: { id: "impex:444966", name: "Co-Irda", prices: { "იმპექსი": 14.7 } },
        bestPrice: { store: "იმპექსი", price: 14.7 },
        stores: [{ store: "იმპექსი", price: 14.7, delta: 0, inStock: true, oldPrice: null }],
      },
      [],
      "https://gamige.com",
    );
    expect("pharmacyMeta" in formatCompactCompareResult(cmp).product).toBe(false);

    cmp.product.pharmacyMeta = {
      generic: "Irbesartan",
      pharmacotherapeuticGroup: "ანგიოტენზინ II ანტაგონისტები",
      atcCode: "C09DA04",
    };
    expect(formatCompactCompareResult(cmp).product.pharmacyMeta).toEqual({
      generic: "Irbesartan",
      pharmacotherapeuticGroup: "ანგიოტენზინ II ანტაგონისტები",
      atcCode: "C09DA04",
    });
  });

  it("forwards non-empty hints in formatCompactBarcodeResult and omits empty/undefined hints", () => {
    const withHints = formatCompactBarcodeResult({
      found: false,
      barcode: "0000",
      currency: "GEL",
      sources: [],
      sourceStatus: { gamige: "ok", dazoge: "ok" },
      warnings: [],
      hints: ["Barcode not found in tracked chains."],
      product: null,
      comparison: null,
      nutrition: null,
    });
    expect(withHints.hints).toEqual(["Barcode not found in tracked chains."]);

    const withEmptyHints = formatCompactBarcodeResult({
      found: false,
      barcode: "0000",
      currency: "GEL",
      sources: [],
      sourceStatus: { gamige: "ok", dazoge: "ok" },
      warnings: [],
      hints: [],
      product: null,
      comparison: null,
      nutrition: null,
    });
    expect("hints" in withEmptyHints).toBe(false);

    const foundProd = formatProduct(
      {
        id: "1",
        name: "Test Item",
        prices: { Carrefour: 5.0 },
        slug: "test-item",
        storeType: "grocery",
      },
      "https://gamige.com",
    );
    const foundWithHints = formatCompactBarcodeResult({
      found: true,
      barcode: "4860051004237",
      currency: "GEL",
      sources: ["gamige"],
      sourceStatus: { gamige: "ok", dazoge: "skipped" },
      warnings: [],
      hints: ["Optional note."],
      product: foundProd,
      comparison: null,
      nutrition: null,
    });
    expect(foundWithHints.hints).toEqual(["Optional note."]);

    const foundWithoutHints = formatCompactBarcodeResult({
      found: true,
      barcode: "4860051004237",
      currency: "GEL",
      sources: ["gamige"],
      sourceStatus: { gamige: "ok", dazoge: "skipped" },
      warnings: [],
      product: foundProd,
      comparison: null,
      nutrition: null,
    });
    expect("hints" in foundWithoutHints).toBe(false);
  });

  it("forwards non-empty hints in formatCompactCompareResult and merges/deduplicates comparison hints in formatCompactBarcodeResult", () => {
    const cmp = formatCompareResult(
      {
        product: { id: "impex:444966", name: "Co-Irda", prices: { "იმპექსი": 14.7 } },
        bestPrice: { store: "იმპექსი", price: 14.7 },
        stores: [{ store: "იმპექსი", price: 14.7, delta: 0, inStock: true, oldPrice: null }],
      },
      [],
      "https://gamige.com",
    );

    expect("hints" in formatCompactCompareResult(cmp)).toBe(false);
    expect("hints" in formatCompactCompareResult({ ...cmp, hints: [] })).toBe(false);
    expect(
      formatCompactCompareResult({ ...cmp, hints: ["Hint A", "Hint B"] }).hints,
    ).toEqual(["Hint A", "Hint B"]);

    const foundProd = formatProduct(
      {
        id: "impex:444966",
        name: "Co-Irda",
        prices: { "იმპექსი": 14.7 },
        storeType: "pharmacy",
      },
      "https://gamige.com",
    );
    const merged = formatCompactBarcodeResult({
      found: true,
      barcode: "4860051004237",
      currency: "GEL",
      sources: ["gamige"],
      sourceStatus: { gamige: "ok", dazoge: "skipped" },
      warnings: [],
      hints: ["Shared hint", "Result hint"],
      product: foundProd,
      comparison: { ...cmp, hints: ["Shared hint", "Compare hint"] },
      nutrition: null,
    });
    expect(merged.hints).toEqual(["Shared hint", "Result hint", "Compare hint"]);

    const emptyMerged = formatCompactBarcodeResult({
      found: true,
      barcode: "4860051004237",
      currency: "GEL",
      sources: ["gamige"],
      sourceStatus: { gamige: "ok", dazoge: "skipped" },
      warnings: [],
      hints: [],
      product: foundProd,
      comparison: { ...cmp, hints: [] },
      nutrition: null,
    });
    expect("hints" in emptyMerged).toBe(false);
  });
});
