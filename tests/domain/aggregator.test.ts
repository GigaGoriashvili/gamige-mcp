import { describe, expect, it, vi } from "vitest";
import { NoopCacheStore } from "../../src/cache/cache-store.js";
import { DazogeApiClient } from "../../src/client/dazoge-client.js";
import { GamigeApiClient } from "../../src/client/gamige-client.js";
import {
  mergeStorePrices,
  PriceAggregatorService,
  scoreDazogeRelevance,
} from "../../src/domain/aggregator.js";

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("mergeStorePrices", () => {
  it("deduplicates same canonical store with matching price", () => {
    const merged = mergeStorePrices(
      [
        {
          store: "2 Nabiji",
          price: 5.39,
          oldPrice: null,
          inStock: true,
          url: "https://2nabiji.ge/item",
          tradeInPrice: null,
        },
      ],
      [
        {
          store: "ორი ნაბიჯი",
          price: 5.39,
          oldPrice: 5.95,
          inStock: true,
          url: null,
          tradeInPrice: null,
        },
      ],
    );

    expect(merged.stores).toHaveLength(1);
    expect(merged.stores[0]).toMatchObject({
      store: "ორი ნაბიჯი",
      price: 5.39,
      oldPrice: 5.95,
      sources: ["gamige", "dazoge"],
      url: "https://2nabiji.ge/item",
    });
    expect(merged.priceConflicts).toEqual([]);
    expect(merged.storeSpread).toBeNull();
  });

  it("prefers active dazoge price without conflict when gamige reports inStock=false", () => {
    const merged = mergeStorePrices(
      [
        {
          store: "Goodwill",
          price: 3.55,
          oldPrice: null,
          inStock: false,
          url: "https://goodwill.ge/item",
          tradeInPrice: null,
        },
      ],
      [
        {
          store: "გუდვილი",
          price: 1.99,
          oldPrice: 3.55,
          inStock: true,
          url: null,
          tradeInPrice: null,
        },
      ],
    );

    expect(merged.stores).toHaveLength(1);
    expect(merged.stores[0]).toMatchObject({
      store: "გუდვილი",
      price: 1.99,
      inStock: true,
      url: "https://goodwill.ge/item",
      sources: ["dazoge"],
    });
    expect(merged.stores[0]?.priceConflict).toBeUndefined();
    expect(merged.priceConflicts).toEqual([]);
  });

  it("shows only gamige without conflict when gamige is in stock and dazoge is out of stock", () => {
    const merged = mergeStorePrices(
      [
        {
          store: "Carrefour",
          price: 4.5,
          oldPrice: null,
          inStock: true,
          url: "https://carrefour.ge/item",
          tradeInPrice: null,
        },
      ],
      [
        {
          store: "კარფური",
          price: 4.1,
          oldPrice: 4.9,
          inStock: false,
          url: null,
          tradeInPrice: null,
        },
      ],
    );

    expect(merged.stores).toHaveLength(1);
    expect(merged.stores[0]).toMatchObject({
      store: "კარფური",
      price: 4.5,
      oldPrice: null,
      inStock: true,
      url: "https://carrefour.ge/item",
      sources: ["gamige"],
    });
    expect(merged.stores[0]?.priceConflict).toBeUndefined();
    expect(merged.priceConflicts).toEqual([]);
  });

  it("deduplicates without conflict when neither source is in stock", () => {
    const merged = mergeStorePrices(
      [
        {
          store: "SPAR",
          price: 3.2,
          oldPrice: null,
          inStock: false,
          url: "https://spar.ge/item",
          tradeInPrice: null,
        },
      ],
      [
        {
          store: "სპარი",
          price: 2.9,
          oldPrice: 3.5,
          inStock: false,
          url: null,
          tradeInPrice: null,
        },
      ],
    );

    expect(merged.stores).toHaveLength(1);
    expect(merged.stores[0]).toMatchObject({
      store: "სპარი",
      price: 3.2,
      inStock: false,
      url: "https://spar.ge/item",
      sources: ["gamige", "dazoge"],
    });
    expect(merged.stores[0]?.priceConflict).toBeUndefined();
    expect(merged.priceConflicts).toEqual([]);
  });

  it("shows only the in-stock source when prices match but only one source is in stock", () => {
    const onlyGamige = mergeStorePrices(
      [
        {
          store: "Nikora",
          price: 5.0,
          oldPrice: null,
          inStock: true,
          url: "https://nikora.ge/item",
          tradeInPrice: null,
        },
      ],
      [
        {
          store: "ნიკორა",
          price: 5.0,
          oldPrice: 6.0,
          inStock: false,
          url: null,
          tradeInPrice: null,
        },
      ],
    );
    expect(onlyGamige.stores).toHaveLength(1);
    expect(onlyGamige.stores[0]).toMatchObject({
      store: "ნიკორა",
      price: 5.0,
      inStock: true,
      url: "https://nikora.ge/item",
      sources: ["gamige"],
    });

    const onlyDazoge = mergeStorePrices(
      [
        {
          store: "Nikora",
          price: 5.0,
          oldPrice: null,
          inStock: false,
          url: "https://nikora.ge/item",
          tradeInPrice: null,
        },
      ],
      [
        {
          store: "ნიკორა",
          price: 5.0,
          oldPrice: 6.0,
          inStock: true,
          url: null,
          tradeInPrice: null,
        },
      ],
    );
    expect(onlyDazoge.stores).toHaveLength(1);
    expect(onlyDazoge.stores[0]).toMatchObject({
      store: "ნიკორა",
      price: 5.0,
      oldPrice: 6.0,
      inStock: true,
      url: "https://nikora.ge/item",
      sources: ["dazoge"],
    });
  });

  it("preserves inStock=false for dazoge-only offers", () => {
    const merged = mergeStorePrices(
      [],
      [
        {
          store: "ლიბრე",
          price: 2.9,
          oldPrice: null,
          inStock: false,
          url: null,
          tradeInPrice: null,
        },
      ],
    );
    expect(merged.stores).toHaveLength(1);
    expect(merged.stores[0]).toMatchObject({
      store: "ლიბრე",
      price: 2.9,
      inStock: false,
      sources: ["dazoge"],
    });
  });

  it("emits BOTH entries and records priceConflicts when active prices differ across sources", () => {
    const merged = mergeStorePrices(
      [
        {
          store: "Carrefour",
          price: 4.5,
          oldPrice: null,
          inStock: true,
          url: "https://carrefour.ge/item",
          tradeInPrice: null,
        },
      ],
      [
        {
          store: "კარფური",
          price: 4.1,
          oldPrice: 4.9,
          inStock: true,
          url: null,
          tradeInPrice: null,
        },
      ],
    );

    expect(merged.stores).toHaveLength(2);
    expect(merged.stores[0]).toMatchObject({
      store: "კარფური",
      price: 4.1,
      sources: ["dazoge"],
      priceConflict: true,
    });
    expect(merged.stores[1]).toMatchObject({
      store: "კარფური",
      price: 4.5,
      sources: ["gamige"],
      url: "https://carrefour.ge/item",
      priceConflict: true,
    });
    expect(merged.priceConflicts).toHaveLength(1);
    expect(merged.priceConflicts[0]?.store).toBe("კარფური");
    expect(merged.priceConflicts[0]?.prices).toEqual([
      { source: "gamige", price: 4.5, oldPrice: null },
      { source: "dazoge", price: 4.1, oldPrice: 4.9 },
    ]);
    // Single distinct store -> spread must remain null even with 2 conflict rows.
    expect(merged.storeSpread).toBeNull();
    expect(merged.comparePriceSpread).toBeNull();
  });
});

describe("scoreDazogeRelevance", () => {
  it("scores word-start matches higher than mid-word substring noise", () => {
    expect(scoreDazogeRelevance("სანტე-რძე 3.2% 1ლ", "რძე")).toBe(2);
    expect(scoreDazogeRelevance("რძე სოფლის ნობათი", "რძე")).toBe(2);
    expect(scoreDazogeRelevance("პატარძეული ყველი", "რძე")).toBe(0);
    expect(scoreDazogeRelevance("გრძელი ბრინჯი", "რძე")).toBe(0);
  });
});

describe("PriceAggregatorService", () => {
  function createAggregator(
    gamigeFetch: typeof fetch,
    dazogeFetch: typeof fetch,
  ) {
    const gamigeClient = new GamigeApiClient({
      cache: new NoopCacheStore(),
      fetchFn: gamigeFetch,
    });
    const dazogeClient = new DazogeApiClient({
      cache: new NoopCacheStore(),
      fetchFn: dazogeFetch,
    });
    return new PriceAggregatorService(gamigeClient, dazogeClient);
  }

  it("merges search results by EAN barcode, filters noise, and interleaves dazoge-only items", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          {
            id: "101",
            name: "სანტე რძე 3.2% 1ლ",
            barcode: "4860051003018",
            prices: { Carrefour: 5.8 },
            slug: "sante-milk",
            storeType: "grocery",
          },
        ],
        total: 1,
        page: 1,
        limit: 10,
      }),
    );

    const dazogeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        q: "რძე",
        page: 1,
        hasMore: false,
        items: [
          {
            name: "სანტე-რძე 3.2% 1ლ",
            price: 539,
            old_price: 595,
            store: { name: "გვირილა" },
            href: "/product/4860051003018/sante",
          },
          {
            name: "ლიბრე-რძე 2.5% 1ლ",
            price: 499,
            old_price: 0,
            store: { name: "ლიბრე" },
            href: "/product/nikora_NKR12345/libre-milk",
          },
          {
            name: "პატარძეული ყველი",
            price: 899,
            old_price: 0,
            store: { name: "ნიკორა" },
            href: "/product/nikora_NOISE/cheese",
          },
        ],
      }),
    );

    const agg = createAggregator(gamigeFetch, dazogeFetch);
    const result = await agg.searchProducts({ q: "რძე", limit: 10 });

    expect(result.sources).toEqual(["gamige", "dazoge"]);
    expect(result.results).toHaveLength(2); // noise item filtered out

    // Barcode-merged item first
    const mergedItem = result.results[0]!;
    expect(mergedItem.id).toBe("101");
    expect(mergedItem.sources).toEqual(["gamige", "dazoge"]);
    expect(mergedItem.cheapestStore).toEqual({ store: "გვირილა", price: 5.39 });
    expect(mergedItem.unitPrice).toEqual({
      price: 5.39,
      unit: "1L",
      label: "5.39 ₾/1ლ",
    });
    expect(mergedItem.prices.map((p) => p.store)).toEqual(["გვირილა", "კარფური"]);
    expect(mergedItem.urls.gamige).toBe("https://gamige.com/p/sante-milk");
    expect(mergedItem.urls.dazoge).toBe("https://dazoge.info/product/4860051003018/sante");

    // Standalone dazoge item
    const dazogeItem = result.results[1]!;
    expect(dazogeItem.id).toBe("dazoge:nikora_NKR12345");
    expect(dazogeItem.partialStorePrices).toBe(true);
    expect(dazogeItem.barcode).toBeNull();
    expect(dazogeItem.cheapestStore).toEqual({ store: "ლიბრე", price: 4.99 });
  });

  it("smart-routes dazoge-only stores, alcohol sector, and gamige-only stores/categories", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResp({ results: [], total: 0, page: 1, limit: 10 }),
    );
    const dazogeFetch = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResp({ q: "x", page: 1, items: [], hasMore: false }),
    );
    const agg = createAggregator(gamigeFetch, dazogeFetch);

    // dazoge-only store -> skip gamige
    const r1 = await agg.searchProducts({ q: "შამპუნი", store: "სუფთა სახლი" });
    expect(r1.sourceStatus).toEqual({ gamige: "skipped", dazoge: "ok" });
    expect(gamigeFetch).toHaveBeenCalledTimes(0);
    expect(dazogeFetch).toHaveBeenCalledTimes(1);
    expect(String(dazogeFetch.mock.calls[0]![0])).toContain("store=sufta_saxli");

    // alcohol sector -> skip gamige
    gamigeFetch.mockClear();
    dazogeFetch.mockClear();
    const r2 = await agg.searchProducts({ q: "ღვინო", storeType: "alcohol" });
    expect(r2.sourceStatus).toEqual({ gamige: "skipped", dazoge: "ok" });
    expect(gamigeFetch).toHaveBeenCalledTimes(0);
    expect(dazogeFetch).toHaveBeenCalledTimes(1);

    // electronics sector -> skip dazoge
    gamigeFetch.mockClear();
    dazogeFetch.mockClear();
    const r3 = await agg.searchProducts({ q: "iPhone", storeType: "electronics" });
    expect(r3.sourceStatus).toEqual({ gamige: "ok", dazoge: "skipped" });
    expect(gamigeFetch).toHaveBeenCalledTimes(1);
    expect(dazogeFetch).toHaveBeenCalledTimes(0);

    // category filter -> skip dazoge
    gamigeFetch.mockClear();
    dazogeFetch.mockClear();
    const r4 = await agg.searchProducts({ q: "რძე", storeType: "grocery", category: "dairy" });
    expect(r4.sourceStatus).toEqual({ gamige: "ok", dazoge: "skipped" });
    expect(gamigeFetch).toHaveBeenCalledTimes(1);
    expect(dazogeFetch).toHaveBeenCalledTimes(0);
  });

  it("isolates upstream failures via Promise.allSettled", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          {
            id: "1",
            name: "Milk",
            prices: { Carrefour: 5.0 },
            slug: "milk-1",
          },
        ],
        total: 1,
        page: 1,
        limit: 10,
      }),
    );
    const dazogeFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("Server Error", { status: 500 }));

    const agg = createAggregator(gamigeFetch, dazogeFetch);
    const result = await agg.searchProducts({ q: "milk" });

    expect(result.sourceStatus).toEqual({ gamige: "ok", dazoge: "error" });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("dazoge.info");
    expect(result.results).toHaveLength(1);
  });

  it("compares dazoge synthetic and barcode IDs and merges gamige data when available", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/search/barcode/4860051004237")) {
        return jsonResp({
          product: {
            id: "500",
            name: "სანტე მაწონი",
            barcode: "4860051004237",
            prices: { Goodwill: 2.5 },
            slug: "sante-matsoni",
          },
        });
      }
      if (url.includes("/api/compare/500")) {
        return jsonResp({
          product: {
            id: "500",
            name: "სანტე მაწონი",
            barcode: "4860051004237",
            prices: { Goodwill: 2.5 },
            slug: "sante-matsoni",
          },
          bestPrice: { store: "Goodwill", price: 2.5 },
          stores: [
            { store: "Goodwill", price: 2.5, delta: 0, inStock: true, oldPrice: null },
          ],
        });
      }
      if (url.includes("/api/product/500/urls")) {
        return jsonResp({
          urls: [{ store: "Goodwill", url: "https://goodwill.ge/matsoni", price: 2.5, trade_in_price: null }],
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const dazogeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/product/4860051004237.json")) {
        return jsonResp({
          name: "სანტე-მაწონი 3,2% 400გრ",
          volume: "0.4 კგ",
          href: "/product/4860051004237/matsoni",
          prices: [
            { store_name: "გუდვილი", price: 199, old_price: 355 },
            { store_name: "ლიბრე", price: 290, old_price: 0 },
          ],
        });
      }
      if (url.includes("/api/product/nikora_NKR999.json")) {
        return jsonResp({
          name: "ნიკორას ძეხვი",
          href: "/product/nikora_NKR999/sausage",
          prices: [{ store_name: "ნიკორა", price: 999, old_price: 0 }],
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const agg = createAggregator(gamigeFetch, dazogeFetch);

    // Barcode composite ID merges both sources and flags Goodwill conflict
    const merged = await agg.compareProductPrices("dazoge:4860051004237");
    expect(merged.product.id).toBe("500");
    expect(merged.product.sources).toEqual(["gamige", "dazoge"]);
    expect(merged.priceConflicts).toHaveLength(1);
    expect(merged.priceConflicts[0]?.store).toBe("გუდვილი");
    expect(merged.unitPrice).toEqual({
      price: 0.5,
      unit: "100g",
      label: "0.50 ₾/100გრ",
    });
    expect(merged.stores).toHaveLength(3); // გუდვილი (dazoge), გუდვილი (gamige), ლიბრე (dazoge)

    // Synthetic ID queries dazoge only
    const synthetic = await agg.compareProductPrices("dazoge:nikora_NKR999");
    expect(synthetic.product.id).toBe("dazoge:nikora_NKR999");
    expect(synthetic.product.sources).toEqual(["dazoge"]);
    expect(synthetic.stores[0]).toMatchObject({ store: "ნიკორა", price: 9.99 });
  });

  it("lookupBarcode finds dazoge-only products and falls back to gamige nutrition by name", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/search/barcode/4860051004237")) {
        return jsonResp({ product: null });
      }
      if (url.includes("/api/analysis/product/4860051004237")) {
        return new Response("Not Found", { status: 404 });
      }
      if (url.includes("/api/analysis/by-name/")) {
        return jsonResp({
          found: true,
          name: "სანტე-მაწონი 3,2% 400გრ",
          nutrition: { calories: 60 },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const dazogeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        name: "სანტე-მაწონი 3,2% 400გრ",
        href: "/product/4860051004237/matsoni",
        prices: [{ store_name: "ლიბრე", price: 290, old_price: 0 }],
      }),
    );

    const agg = createAggregator(gamigeFetch, dazogeFetch);
    const result = await agg.lookupBarcode("4860051004237", {
      includeNutrition: true,
    });

    expect(result.found).toBe(true);
    expect(result.sources).toEqual(["dazoge"]);
    expect(result.product?.id).toBe("dazoge:4860051004237");
    expect(result.comparison?.stores[0]).toMatchObject({ store: "ლიბრე", price: 2.9 });
    expect(result.nutrition?.found).toBe(true);
    expect(result.nutrition?.source).toBe("name");
  });
});
