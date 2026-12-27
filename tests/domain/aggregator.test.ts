import { describe, expect, it, vi } from "vitest";
import { NoopCacheStore } from "../../src/cache/cache-store.js";
import { DazogeApiClient } from "../../src/client/dazoge-client.js";
import { GamigeApiClient } from "../../src/client/gamige-client.js";
import { ImpexApiClient } from "../../src/client/impex-client.js";
import {
  collapseNearDuplicates,
  dedupeImpexInternalDuplicates,
  expandDecimalQueryVariants,
  mergeMultiSourceStorePrices,
  mergeStorePrices,
  PriceAggregatorService,
  scoreDazogeRelevance,
  scoreImpexProduct,
  scoreQueryRelevance,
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
    expect(merged.priceConflicts[0]?.note).not.toContain("dazoge.info");
    expect(merged.priceConflicts[0]?.note).toContain("aggregated sources");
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

describe("scoreQueryRelevance", () => {
  it("distinguishes exact word, prefix, Georgian stem, and mid-word noise", () => {
    expect(scoreQueryRelevance("რძე 2,2% 1ლ", "რძე")).toBe(3);
    expect(scoreQueryRelevance("სანტე-რძე 3.2% 1ლ", "რძე")).toBe(3);
    expect(scoreQueryRelevance("შესქელებული რძე 370გრ", "რძე")).toBe(3);
    expect(scoreQueryRelevance("რძეგადამუშავებული", "რძე")).toBe(2);
    expect(scoreQueryRelevance("რძის კოქტეილი 180გრ", "რძე")).toBe(1);
    expect(scoreQueryRelevance("რძიანი ყავა", "რძე")).toBe(1);
    expect(scoreQueryRelevance("შოკოლადის ბატონი", "შოკოლადი")).toBe(2);
    expect(scoreQueryRelevance("შოკოლადოვანი ბატონი", "შოკოლადი")).toBe(1);
    expect(scoreQueryRelevance("ბერძნული იოგურტი", "რძე")).toBe(0);
    expect(scoreQueryRelevance("მგრძნობიარე ცხვირსახოცი", "რძე")).toBe(0);
    expect(scoreQueryRelevance("პატარძეული ყველი", "რძე")).toBe(0);
    expect(scoreQueryRelevance("გრძელი ბრინჯი", "რძე")).toBe(0);
    // Decimal separator and percent spacing normalization
    expect(scoreQueryRelevance('რძე "ატენა" 3,2% 1000მლ', "რძე 3.2%")).toBe(3);
    expect(scoreQueryRelevance("იოგურტი 3,2 %", "3.2%")).toBe(3);
    expect(scoreDazogeRelevance('რძე "ატენა" 3,2% 1000მლ', "რძე 3.2%")).toBe(2);

    // Letter/digit boundary transitions
    expect(scoreQueryRelevance("ზეთი1ლ", "ზეთი")).toBe(3);
    expect(scoreQueryRelevance("რძე2.5%", "რძე")).toBe(3);
    expect(scoreQueryRelevance("ბრინჯი900გ", "ბრინჯი")).toBe(3);
    expect(scoreQueryRelevance("რძე 13.2%", "3.2%")).toBe(0);

    // Georgian -ა endings and syncopating stems
    expect(scoreQueryRelevance("შვრიის ფანტელი 500გ", "შვრია")).toBe(1);
    expect(scoreQueryRelevance("წიწიბურის ბურღული 1კგ", "წიწიბურა")).toBe(1);
    expect(scoreQueryRelevance("მზესუმზირის ზეთი 1ლ", "მზესუმზირა")).toBe(1);
    expect(scoreQueryRelevance("შაქრის ფხვნილი", "შაქარი")).toBe(1);
    expect(scoreQueryRelevance("ქათმის ფილე", "ქათამი")).toBe(1);
    expect(scoreQueryRelevance("წყლის ბოთლი", "წყალი")).toBe(1);
    expect(scoreQueryRelevance("პომიდვრის პასტა", "პომიდორი")).toBe(1);
    expect(scoreQueryRelevance("ნივრის ფხვნილი", "ნიორი")).toBe(1);

    // Hyphen/space symmetry
    expect(scoreQueryRelevance("კოკა კოლა 1ლ", "კოკა-კოლა")).toBe(3);
    expect(scoreQueryRelevance("კოკა-კოლა 1ლ", "კოკა კოლა")).toBe(3);
  });
});

describe("expandDecimalQueryVariants", () => {
  it("expands decimal numbers between dot and comma while leaving plain queries unchanged", () => {
    expect(expandDecimalQueryVariants("")).toEqual([]);
    expect(expandDecimalQueryVariants("რძე")).toEqual(["რძე"]);
    expect(expandDecimalQueryVariants("რძე 3.2%")).toEqual(["რძე 3.2%", "რძე 3,2%"]);
    expect(expandDecimalQueryVariants("რძე 3,2%")).toEqual(["რძე 3,2%", "რძე 3.2%"]);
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
      sleepFn: async () => {},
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
    expect("partialStorePrices" in dazogeItem).toBe(false);
    expect(dazogeItem.barcode).toBeNull();
    expect(dazogeItem.cheapestStore).toEqual({ store: "ლიბრე", price: 4.99 });
  });

  it("smart-routes dazoge-only stores, alcohol sector, and gamige-only stores/categories", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResp({ results: [], total: 0, page: 1, limit: 10 }),
    );
    const dazogeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      const store = url.searchParams.get("store");
      return jsonResp({
        q: url.searchParams.get("q") ?? "x",
        page: 1,
        hasMore: false,
        items: [
          {
            name: store === "sufta_saxli" ? "შამპუნი 400მლ" : "ღვინო 750მლ",
            price: 1200,
            store: { name: store === "sufta_saxli" ? "სუფთა სახლი" : "ალკორიუმი" },
            href: store === "sufta_saxli" ? "/product/sufta_saxli_1/x" : "/product/alcorium_1/x",
          },
        ],
      });
    });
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

  it("filters gamige noise, over-fetches, tiers exact matches, and sorts by normalized unit_price_asc", async () => {
    const mockResults = [
      {
        id: "1",
        name: "რძის კოქტეილი 180გრ",
        prices: { "2 Nabiji": 1.5 },
        slug: "milkshake",
        storeType: "grocery",
      },
      {
        id: "2",
        name: "ბერძნული იოგურტი 200გრ",
        prices: { Europroduct: 1.99 },
        slug: "greek-yogurt",
        storeType: "grocery",
      },
      {
        id: "3",
        name: "შესქელებული რძე 370გრ",
        prices: { Carrefour: 2.49 },
        slug: "condensed-milk",
        storeType: "grocery",
      },
      {
        id: "4",
        name: "რძე 0.5ლ",
        prices: { Agrohub: 2.6 },
        slug: "milk-half",
        storeType: "grocery",
      },
      {
        id: "5",
        name: "რძე 2,2% 1ლ",
        prices: { "2 Nabiji": 2.75 },
        slug: "milk-22",
        storeType: "grocery",
      },
      {
        id: "6",
        name: 'რძე "ატენა" 3,2% 1000მლ',
        prices: { "2 Nabiji": 2.99 },
        slug: "atena-milk",
        storeType: "grocery",
      },
    ];

    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResp({
        results: mockResults,
        total: mockResults.length,
        page: 1,
        limit: 100,
      }),
    );
    const dazogeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ q: "რძე", page: 1, items: [], hasMore: false }),
    );

    const agg = createAggregator(gamigeFetch, dazogeFetch);

    // price_asc over-fetches, drops mid-word noise, and puts exact matches before stem matches
    const priceAsc = await agg.searchProducts({
      q: "რძე",
      storeType: "grocery",
      category: "dairy",
      sort: "price_asc",
      limit: 10,
    });
    const gamigeUrl = new URL(String(gamigeFetch.mock.calls[0]![0]));
    expect(gamigeUrl.searchParams.get("limit")).toBe("200");
    expect(gamigeUrl.searchParams.get("sort")).toBe("price_asc");
    expect(priceAsc.results.map((r) => r.id)).toEqual(["3", "4", "5", "6", "1"]);

    // unit_price_asc normalizes 100g to 1kg (x10) so 1L milk beats condensed milk 370g
    const unitAsc = await agg.searchProducts({
      q: "რძე",
      storeType: "grocery",
      category: "dairy",
      sort: "unit_price_asc",
      limit: 10,
    });
    const unitUrl = new URL(String(gamigeFetch.mock.calls[1]![0]));
    expect(unitUrl.searchParams.get("sort")).toBe("price_asc");
    expect(unitUrl.searchParams.get("limit")).toBe("200");
    expect(unitAsc.results.map((r) => r.id)).toEqual(["5", "6", "4", "3", "1"]);
  });

  it("preserves Georgian gamige results for cross-script English queries", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          {
            id: "1",
            name: "სანტე რძე 2.5% 1ლ",
            prices: { Carrefour: 3.99 },
            slug: "sante-1",
            storeType: "grocery",
          },
          {
            id: "2",
            name: "მილა რძე 3.2% 1ლ",
            prices: { SPAR: 3.29 },
            slug: "mila-1",
            storeType: "grocery",
          },
        ],
        total: 2,
        page: 1,
        limit: 100,
      }),
    );
    const dazogeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ q: "milk", page: 1, items: [], hasMore: false }),
    );

    const agg = createAggregator(gamigeFetch, dazogeFetch);
    const res = await agg.searchProducts({
      q: "milk",
      storeType: "grocery",
      sort: "price_asc",
    });

    expect(res.results.map((r) => r.id)).toEqual(["2", "1"]);
  });

  it("emits hints (not warnings) for popular+hasMore and category skipping dazoge", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          {
            id: "1",
            name: "სანტე რძე 2.5% 1ლ",
            prices: { Carrefour: 3.99 },
            slug: "sante-1",
            storeType: "grocery",
          },
        ],
        total: 231,
        page: 1,
        limit: 100,
      }),
    );
    const dazogeFetch = vi.fn<typeof fetch>();

    const agg = createAggregator(gamigeFetch, dazogeFetch);
    const res = await agg.searchProducts({
      q: "რძე",
      storeType: "grocery",
      category: "dairy",
    });

    expect(res.warnings).toEqual([]);
    expect(res.hints).toHaveLength(2);
    expect(res.hints[0]).toContain("unit_price_asc");
    expect(res.hints[1]).toContain("dazoge.info");
  });

  it("expands decimal query variants across gamige and dazoge, deduplicates, and tolerates single-variant failure", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const q = new URL(String(input)).searchParams.get("q");
      if (q === "რძე 3.2%") {
        return jsonResp({
          results: [
            {
              id: "g1",
              name: "მილა რძე 3.2% 1ლ",
              barcode: "4760081600037",
              prices: { SPAR: 3.29 },
              slug: "mila-32",
              storeType: "grocery",
            },
          ],
          total: 1,
          page: 1,
          limit: 200,
        });
      }
      if (q === "რძე 3,2%") {
        return jsonResp({
          results: [
            {
              id: "g1", // duplicate across variants
              name: "მილა რძე 3.2% 1ლ",
              barcode: "4760081600037",
              prices: { SPAR: 3.29 },
              slug: "mila-32",
              storeType: "grocery",
            },
            {
              id: "g2",
              name: 'რძე "ატენა" ულტრაპასტერიზებული 3,2% 1000მლ',
              barcode: "4760087901466",
              prices: { "2 Nabiji": 2.99 },
              slug: "atena-32",
              storeType: "grocery",
            },
          ],
          total: 2,
          page: 1,
          limit: 200,
        });
      }
      return jsonResp({ results: [], total: 0, page: 1, limit: 200 });
    });

    const dazogeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const q = new URL(String(input)).searchParams.get("q");
      if (q === "რძე 3.2%") {
        return new Response("Transient error", { status: 500 });
      }
      return jsonResp({
        q: q ?? "",
        page: 1,
        hasMore: false,
        items: [
          {
            name: "რძე ატენა ულტრაპასტერიზებული 3,2% 1000მლ",
            price: 299,
            old_price: 390,
            store: { name: "ორი ნაბიჯი" },
            href: "/product/4760087901466/atena",
          },
          {
            name: "რძე სვანური 3,2% 900მლ",
            price: 299,
            old_price: 420,
            store: { name: "ლიბრე" },
            href: "/product/4860004211859/svanuri",
          },
        ],
      });
    });

    const agg = createAggregator(gamigeFetch, dazogeFetch);
    const res = await agg.searchProducts({
      q: "რძე 3.2%",
      storeType: "grocery",
      sort: "unit_price_asc",
    });

    expect(gamigeFetch).toHaveBeenCalledTimes(3); // 2 decimal price_asc variants + 1 popular fetch
    expect(dazogeFetch).toHaveBeenCalledTimes(2);
    expect(res.sourceStatus).toEqual({ gamige: "ok", dazoge: "ok" });
    expect(res.warnings).toEqual([]);
    // Deduplicated: g2 (ატენა, merged with dazoge 2.99 ₾/1ლ), სვანური (3.32 ₾/1ლ), g1 (მილა 3.29 ₾/1ლ)
    expect(res.results.map((r) => r.id)).toEqual([
      "g2",
      "g1",
      "dazoge:4860004211859",
    ]);
    expect(res.results[0]?.sources).toEqual(["gamige", "dazoge"]);
    expect(res.results[0]?.cheapestStore).toEqual({ store: "ორი ნაბიჯი", price: 2.99 });
  });

  it("fetches gamige page 2 adaptively when page 1 has fewer exact matches than limit", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const page = new URL(String(input)).searchParams.get("page") ?? "1";
      if (page === "1") {
        return jsonResp({
          results: [
            {
              id: "n1",
              name: "ბერძნული იოგურტი",
              prices: { Carrefour: 1.99 },
              slug: "greek",
              storeType: "grocery",
            },
            {
              id: "m1",
              name: "რძე 2,2% 1ლ",
              prices: { "2 Nabiji": 2.75 },
              slug: "milk-1",
              storeType: "grocery",
            },
          ],
          total: 450,
          page: 1,
          limit: 200,
        });
      }
      return jsonResp({
        results: [
          {
            id: "m2",
            name: 'რძე "ატენა" 3,2% 1000მლ',
            prices: { "2 Nabiji": 2.99 },
            slug: "atena-2",
            storeType: "grocery",
          },
        ],
        total: 450,
        page: 2,
        limit: 200,
      });
    });
    const dazogeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ q: "რძე", page: 1, items: [], hasMore: false }),
    );

    const agg = createAggregator(gamigeFetch, dazogeFetch);
    const res = await agg.searchProducts({
      q: "რძე",
      storeType: "grocery",
      sort: "unit_price_asc",
      limit: 5,
    });

    expect(gamigeFetch).toHaveBeenCalledTimes(3); // price_asc p1 + popular p1 + price_asc p2
    expect(
      gamigeFetch.mock.calls.some(
        (call) => new URL(String(call[0])).searchParams.get("page") === "2",
      ),
    ).toBe(true);
    expect(res.results.map((r) => r.id)).toEqual(["m1", "m2"]);
  });

  it("ranks exact whole-word matches (3) ahead of prefix/genitive (2) and stem (1) on unit_price_asc", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          {
            id: "cookie",
            name: "ბრინჯის ორცხობილა Sonko 16*130გ",
            prices: { Europroduct: 4.49 },
            slug: "sonko",
            storeType: "grocery",
          },
          {
            id: "stem-item",
            name: "ბრინჯოვანი ფაფა 500გ",
            prices: { SPAR: 2.9 },
            slug: "porridge",
            storeType: "grocery",
          },
          {
            id: "rice-real",
            name: "ბრინჯი გრძელი 1კგ",
            prices: { "2 Nabiji": 2.3 },
            slug: "rice-1kg",
            storeType: "grocery",
          },
          {
            id: "rice-basmati",
            name: "ბრინჯი ბასმათი 1კგ",
            prices: { "2 Nabiji": 4.29 },
            slug: "basmati",
            storeType: "grocery",
          },
        ],
        total: 4,
        page: 1,
        limit: 200,
      }),
    );
    const dazogeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ q: "ბრინჯი", page: 1, items: [], hasMore: false }),
    );

    const agg = createAggregator(gamigeFetch, dazogeFetch);
    const res = await agg.searchProducts({
      q: "ბრინჯი",
      storeType: "grocery",
      sort: "unit_price_asc",
    });

    expect(res.results.map((r) => r.id)).toEqual([
      "rice-real",
      "rice-basmati",
      "cookie",
      "stem-item",
    ]);
    // Ensure ERP carton 16*130გ parsed as 130g (4.49 / 1.3 = 3.45 ₾/100გრ), not 2080g
    expect(res.results[2]?.unitPrice).toEqual({
      price: 3.45,
      unit: "100g",
      label: "3.45 ₾/100გრ",
    });
  });

  it("batches multi-page dazoge over-fetching (pages 1..5) and supplements missing priority stores safely", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          {
            id: "g-zoge",
            name: 'ბრინჯი გრძელი "ზოგე" 1კგ',
            prices: { "2 Nabiji": 2.3 },
            slug: "zoge-1kg",
            storeType: "grocery",
          },
        ],
        total: 1,
        page: 1,
        limit: 200,
      }),
    );

    const dazogeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      const store = url.searchParams.get("store");
      if (store === "libre") {
        return jsonResp({
          q: "ბრინჯი",
          page: 1,
          hasMore: false,
          items: [
            {
              name: "ბრინჯი გრძელმარცვლიანი 900 გ N1",
              price: 230,
              old_price: 0,
              storeCount: 1,
              store: { name: "ლიბრე" },
              href: "/product/22080370/n1-rice",
            },
          ],
        });
      }
      if (store === "jibe") {
        return new Response("Server Error", { status: 500 });
      }
      if (store) {
        return jsonResp({ q: "ბრინჯი", page: 1, hasMore: false, items: [] });
      }
      const page = Number(url.searchParams.get("page") ?? "1");
      if (page === 5) {
        return new Response("Server Error", { status: 500 });
      }
      if (page === 3) {
        return jsonResp({
          q: "ბრინჯი",
          page,
          hasMore: true,
          items: [
            {
              name: "ბრინჯი გრძელი 800 გრ /ივერია/",
              price: 249,
              old_price: 395,
              store: { name: "ლიბრე" },
              href: "/product/4860101990275/iveria",
            },
          ],
        });
      }
      return jsonResp({
        q: "ბრინჯი",
        page,
        hasMore: true,
        items: [
          {
            name: `ბრინჯი ძვირიანი პ-${page} 1კგ`,
            price: 900 + page * 10,
            old_price: 0,
            store: { name: "ნიკორა" },
            href: `/product/nikora_P${page}/expensive`,
          },
        ],
      });
    });

    const agg = createAggregator(gamigeFetch, dazogeFetch);
    const res = await agg.searchProducts({
      q: "ბრინჯი",
      storeType: "grocery",
      sort: "unit_price_asc",
      limit: 5,
    });

    // page 1 + pages 2..5 (4) + 6 missing priority stores (libre, jibe, zgapari, gvirila, nazilbe, alubali)
    expect(dazogeFetch).toHaveBeenCalledTimes(11);
    const calledStores = dazogeFetch.mock.calls
      .map((call) => new URL(String(call[0])).searchParams.get("store"))
      .filter((s): s is string => Boolean(s));
    expect(calledStores).toContain("libre");
    expect(calledStores).not.toContain("nikora"); // nikora already had >= 2 hits
    expect(res.sourceStatus).toEqual({ gamige: "ok", dazoge: "ok" });
    expect(res.warnings).toEqual([]);
    // Top 3 cheapest per 100g: zoge (0.23), N1 (0.26), iveria (0.31)
    expect(res.results.slice(0, 3).map((r) => r.id)).toEqual([
      "g-zoge",
      "dazoge:22080370",
      "dazoge:4860101990275",
    ]);
  });

  it("supplements broad grocery unit_price_asc searches with nikora when dazoge still hasMore past page 10", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResp({
        results: [
          {
            id: "g-oil",
            name: "მზესუმზირის ზეთი სლობოდა 1ლ",
            prices: { Carrefour: 5.99 },
            slug: "sloboda-carrefour",
            storeType: "grocery",
          },
        ],
        total: 1,
        page: 1,
        limit: 200,
      }),
    );

    const dazogeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.searchParams.get("store") === "nikora") {
        return jsonResp({
          q: "ზეთი",
          page: 1,
          hasMore: false,
          items: [
            {
              name: "მზესუმზირის ზეთი 1ლ სლობოდა",
              price: 599,
              old_price: 819,
              volume: "1 ლ",
              store: { name: "ნიკორა" },
              href: "/product/nikora_NKR3000934/sloboda-nikora",
            },
          ],
        });
      }
      const page = Number(url.searchParams.get("page") ?? "1");
      return jsonResp({
        q: "ზეთი",
        page,
        hasMore: true,
        items: [
          {
            name: `მზესუმზირის ზეთი ძვირიანი ${page} 1ლ`,
            price: 900 + page * 10,
            old_price: 0,
            volume: "1 ლ",
            store: { name: "სპარი" },
            href: `/product/spar_P${page}/expensive-oil`,
          },
        ],
      });
    });

    const agg = createAggregator(gamigeFetch, dazogeFetch);
    const res = await agg.searchProducts({
      q: "ზეთი",
      storeType: "grocery",
      sort: "unit_price_asc",
      limit: 5,
    });

    expect(dazogeFetch).toHaveBeenCalledTimes(11); // pages 1..10 + store=nikora
    expect(res.results.slice(0, 2).map((r) => r.id)).toEqual([
      "g-oil",
      "dazoge:nikora_NKR3000934",
    ]);
    expect(res.results[1]?.cheapestStore).toEqual({ store: "ნიკორა", price: 5.99 });

    // Non-fatal if supplemental nikora request fails
    const failingNikoraFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.searchParams.get("store") === "nikora") {
        return new Response("Server Error", { status: 500 });
      }
      return jsonResp({
        q: "ზეთი",
        page: Number(url.searchParams.get("page") ?? "1"),
        hasMore: true,
        items: [
          {
            name: "ზეთი სათადარიგო 1ლ",
            price: 850,
            old_price: 0,
            volume: "1 ლ",
            store: { name: "სპარი" },
            href: "/product/spar_fallback/oil",
          },
        ],
      });
    });
    const aggFail = createAggregator(gamigeFetch, failingNikoraFetch);
    const resFail = await aggFail.searchProducts({
      q: "ზეთი",
      storeType: "grocery",
      sort: "unit_price_asc",
      limit: 5,
    });
    expect(resFail.sourceStatus).toEqual({ gamige: "ok", dazoge: "ok" });
    expect(resFail.warnings).toEqual([]);
    expect(resFail.results[0]?.id).toBe("g-oil");
  });

  it("merges hybrid gamige popular fetch into unit_price_asc so large packs are not missed", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      const sort = url.searchParams.get("sort");
      if (!sort || sort === "popular") {
        return jsonResp({
          results: [
            {
              id: "oil-5l",
              name: "მზესუმზირის ზეთი ოჯახის 5ლ",
              prices: { Carrefour: 24.95 }, // 4.99 GEL/1L
              slug: "oil-5l",
              storeType: "grocery",
            },
          ],
          total: 50,
          page: 1,
          limit: 100,
        });
      }
      return jsonResp({
        results: [
          {
            id: "oil-500ml",
            name: "მზესუმზირის ზეთი 0.5ლ",
            prices: { SPAR: 3.5 }, // 7.00 GEL/1L
            slug: "oil-500ml",
            storeType: "grocery",
          },
        ],
        total: 300,
        page: 1,
        limit: 200,
      });
    });
    const dazogeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ q: "მზესუმზირის ზეთი", page: 1, hasMore: false, items: [] }),
    );

    const agg = createAggregator(gamigeFetch, dazogeFetch);
    const res = await agg.searchProducts({
      q: "მზესუმზირის ზეთი",
      storeType: "grocery",
      sort: "unit_price_asc",
    });

    expect(res.results.map((r) => r.id)).toEqual(["oil-5l", "oil-500ml"]);
  });

  it("over-fetches dazoge even for decimal query variants", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ results: [], total: 0, page: 1, limit: 200 }),
    );
    const dazogeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      const page = Number(url.searchParams.get("page") ?? "1");
      const q = url.searchParams.get("q") ?? "";
      return jsonResp({
        q,
        page,
        hasMore: page < 3,
        items: [
          {
            name: `რძე 3.2% ${q}-p${page} 1ლ`,
            price: page === 3 ? 250 : 600,
            volume: "1 ლ",
            store: { name: "ლიბრე" },
            href: `/product/libre_${q}_${page}/milk`,
          },
        ],
      });
    });

    const agg = createAggregator(gamigeFetch, dazogeFetch);
    const res = await agg.searchProducts({
      q: "რძე 3.2%",
      storeType: "grocery",
      sort: "unit_price_asc",
    });

    expect(dazogeFetch.mock.calls.length).toBeGreaterThan(2);
    expect(res.results[0]?.cheapestStore?.price).toBe(2.5);
  });

  it("filters exclude terms before cheapestByStore, guards terms in q, and computes cheapestByStore from prices[] with null-unit fallback", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          {
            id: "cookie",
            name: "შვრიის ორცხობილა 200გ",
            prices: { Magniti: 1.2 },
            slug: "cookie",
            storeType: "grocery",
          },
          {
            id: "oat-a",
            name: "შვრიის ფანტელი 1კგ",
            // exact 10.14 GEL/kg (displays 1.01 ₾/100გრ)
            prices: { "2 Nabiji": 10.14, Carrefour: 10.5 },
            slug: "oat-a",
            storeType: "grocery",
          },
          {
            id: "oat-b",
            name: "შვრიის ფანტელი 500გ",
            // exact 10.06 GEL/kg (also displays 1.01 ₾/100გრ) — must sort ahead of oat-a
            prices: { SPAR: 5.03 },
            slug: "oat-b",
            storeType: "grocery",
          },
          {
            id: "oat-nosize",
            name: "შვრიის ფანტელი ეკო",
            prices: { Goodwill: 4.9 },
            slug: "oat-nosize",
            storeType: "grocery",
          },
        ],
        total: 4,
        page: 1,
        limit: 200,
      }),
    );
    const dazogeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ q: "შვრიის ფანტელი", page: 1, hasMore: false, items: [] }),
    );

    const agg = createAggregator(gamigeFetch, dazogeFetch);
    const res = await agg.searchProducts({
      q: "შვრიის ფანტელი",
      storeType: "grocery",
      sort: "unit_price_asc",
      exclude: ["ორცხობილ", "შვრიის"], // 'შვრიის' must be protected because it is in q
      limit: 2,
    });

    expect(res.excludedCount).toBe(1);
    expect(res.results.map((r) => r.id)).toEqual(["oat-b", "oat-a"]); // exact unrounded sort
    // cheapestByStore scans full pool (including Carrefour from prices[] and Goodwill with null unitPrice)
    expect(res.cheapestByStore.map((e) => e.store)).toEqual([
      "სპარი",
      "ორი ნაბიჯი",
      "კარფური",
      "გუდვილი",
    ]);
    expect(res.cheapestByStore.find((e) => e.store === "მაგნიტი")).toBeUndefined();
  });

  it("collapses barcode-less near-duplicates while preserving distinct EAN barcodes", () => {
    const base = {
      category: "grocery",
      storeType: "grocery",
      url: "https://gamige.com/p/1",
      urls: { gamige: "https://gamige.com/p/1" },
      sources: ["gamige" as const],
      image: null,
      priceTrend: null,
      highestPrice: { store: "ლიბრე", price: 5.5 },
      storeSpread: null,
      bestDiscount: null,
    };

    const collapsed = collapseNearDuplicates([
      {
        ...base,
        id: "g1",
        name: 'მზესუმზირის ზეთი "სლობოდა" 1ლ',
        size: "1ლ",
        barcode: null,
        cheapestStore: { store: "ლიბრე", price: 5.5 },
        unitPrice: { price: 5.5, unit: "1L", label: "5.50 ₾/1ლ" },
        prices: [
          {
            store: "ლიბრე",
            price: 5.5,
            oldPrice: null,
            discountAmount: null,
            discountPercent: null,
            deltaFromCheapest: 0,
            unitPrice: { price: 5.5, unit: "1L", label: "5.50 ₾/1ლ" },
            sources: ["gamige"],
          },
        ],
      },
      {
        ...base,
        id: "dazoge:libre_1",
        name: "მზესუმზირის ზეთი სლობოდა 1ლ",
        size: "1ლ",
        barcode: null,
        cheapestStore: { store: "ლიბრე", price: 5.5 },
        unitPrice: { price: 5.5, unit: "1L", label: "5.50 ₾/1ლ" },
        prices: [
          {
            store: "ლიბრე",
            price: 5.5,
            oldPrice: null,
            discountAmount: null,
            discountPercent: null,
            deltaFromCheapest: 0,
            unitPrice: { price: 5.5, unit: "1L", label: "5.50 ₾/1ლ" },
            sources: ["dazoge"],
          },
        ],
      },
      {
        ...base,
        id: "ean-1",
        name: "მზესუმზირის ზეთი სლობოდა 1ლ",
        size: "1ლ",
        barcode: "4600682000011",
        cheapestStore: { store: "ლიბრე", price: 5.5 },
        unitPrice: { price: 5.5, unit: "1L", label: "5.50 ₾/1ლ" },
        prices: [
          {
            store: "ლიბრე",
            price: 5.5,
            oldPrice: null,
            discountAmount: null,
            discountPercent: null,
            deltaFromCheapest: 0,
            unitPrice: { price: 5.5, unit: "1L", label: "5.50 ₾/1ლ" },
            sources: ["gamige"],
          },
        ],
      },
      {
        ...base,
        id: "ean-2",
        name: "მზესუმზირის ზეთი სლობოდა 1ლ",
        size: "1ლ",
        barcode: "4600682000028",
        cheapestStore: { store: "ლიბრე", price: 5.5 },
        unitPrice: { price: 5.5, unit: "1L", label: "5.50 ₾/1ლ" },
        prices: [
          {
            store: "ლიბრე",
            price: 5.5,
            oldPrice: null,
            discountAmount: null,
            discountPercent: null,
            deltaFromCheapest: 0,
            unitPrice: { price: 5.5, unit: "1L", label: "5.50 ₾/1ლ" },
            sources: ["gamige"],
          },
        ],
      },
    ]);

    expect(collapsed.map((item) => item.id)).toEqual(["ean-1", "ean-2"]);
  });

  it("ignores zero and negative price offers in mergeStorePrices and dazoge search items", async () => {
    const merged = mergeStorePrices(
      [
        {
          store: "Carrefour",
          price: 0,
          oldPrice: null,
          inStock: true,
          url: null,
          tradeInPrice: null,
        },
        {
          store: "SPAR",
          price: 3.5,
          oldPrice: null,
          inStock: true,
          url: null,
          tradeInPrice: null,
        },
      ],
      [
        {
          store: "ლიბრე",
          price: -1.5,
          oldPrice: null,
          inStock: true,
          url: null,
          tradeInPrice: null,
        },
        {
          store: "ნიკორა",
          price: 3.9,
          oldPrice: null,
          inStock: true,
          url: null,
          tradeInPrice: null,
        },
      ],
    );
    expect(merged.bestPrice).toEqual({ store: "სპარი", price: 3.5 });
    expect(merged.stores.map((s) => s.store)).toEqual(["სპარი", "ნიკორა"]);

    const gamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ results: [], total: 0, page: 1, limit: 200 }),
    );
    const dazogeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        q: "რძე",
        page: 1,
        hasMore: false,
        items: [
          {
            name: "რძე უფასო 1ლ",
            price: 0,
            volume: "1 ლ",
            store: { name: "ლიბრე" },
            href: "/product/libre_zero/milk",
          },
          {
            name: "რძე ნამდვილი 1ლ",
            price: 390,
            volume: "1 ლ",
            store: { name: "ლიბრე" },
            href: "/product/libre_ok/milk",
          },
        ],
      }),
    );
    const agg = createAggregator(gamigeFetch, dazogeFetch);
    const res = await agg.searchProducts({
      q: "რძე",
      storeType: "grocery",
      sort: "price_asc",
    });
    expect(res.results.map((r) => r.id)).toEqual(["dazoge:libre_ok"]);
  });

  it("post-filters store strictly, narrows multi-store offers, preserves allStores semantics, and matches unmatched stores case-insensitively", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      const store = url.searchParams.get("store");
      if (store === "Nikora") {
        return jsonResp({
          results: [
            {
              id: "leak-zgapari",
              name: "წიწიბურა ზღაპარის 1კგ",
              prices: { Zgapari: 2.0 },
              slug: "leak",
              storeType: "grocery",
            },
            {
              id: "multi-heavy",
              name: "წიწიბურა 2კგ",
              // Nikora 8.00 (4.00/kg), 2 Nabiji 3.00 (1.50/kg)
              prices: { Nikora: 8.0, "2 Nabiji": 3.0 },
              oldPrices: { "2 Nabiji": 6.0 },
              slug: "multi-heavy",
              storeType: "grocery",
            },
            {
              id: "multi-cheaper-at-nikora",
              name: "წიწიბურა 1კგ",
              // Nikora 3.50 (3.50/kg), 2 Nabiji 5.00 (5.00/kg)
              prices: { Nikora: 3.5, "2 Nabiji": 5.0 },
              oldPrices: { Nikora: 4.5 },
              slug: "multi-cheaper",
              storeType: "grocery",
            },
            {
              id: "nikora-only",
              name: "წიწიბურა 500გ",
              // Nikora 3.00 (6.00/kg)
              prices: { Nikora: 3.0 },
              slug: "nikora-only",
              storeType: "grocery",
            },
          ],
          total: 4,
          page: 1,
          limit: 200,
        });
      }
      if (store === "zoommer") {
        return jsonResp({
          results: [
            {
              id: "phone-1",
              name: "Pixel Phone",
              prices: { Zoommer: 1999, Alta: 2099 },
              slug: "pixel-1",
              storeType: "electronics",
            },
          ],
          total: 1,
          page: 1,
          limit: 200,
        });
      }
      return jsonResp({ results: [], total: 0, page: 1, limit: 200 });
    });
    const dazogeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ q: "წიწიბურა", page: 1, hasMore: false, items: [] }),
    );
    const agg = createAggregator(gamigeFetch, dazogeFetch);

    const res = await agg.searchProducts({
      q: "წიწიბურა",
      store: "ნიკორა",
      sort: "unit_price_asc",
    });

    // Leaked ზღაპარი-only product dropped; sorted strictly by Nikora's unit price:
    // multi-cheaper-at-nikora (3.50/kg), multi-heavy (4.00/kg), nikora-only (6.00/kg)
    expect(res.results.map((r) => r.id)).toEqual([
      "multi-cheaper-at-nikora",
      "multi-heavy",
      "nikora-only",
    ]);
    const heavy = res.results[1]!;
    expect(heavy.prices).toHaveLength(1);
    expect(heavy.prices[0]).toMatchObject({
      store: "ნიკორა",
      price: 8.0,
      deltaFromCheapest: 0,
    });
    expect(heavy.cheapestStore).toEqual({ store: "ნიკორა", price: 8.0 });
    expect(heavy.highestPrice).toEqual({ store: "ნიკორა", price: 8.0 });
    expect(heavy.storeSpread).toBeNull();
    expect(heavy.bestDiscount).toBeNull(); // 2 Nabiji discount stripped
    expect(heavy.unitPrice).toEqual({
      price: 0.4,
      unit: "100g",
      label: "0.40 ₾/100გრ",
    });
    expect(res.results[0]?.bestDiscount).toMatchObject({
      store: "ნიკორა",
      price: 3.5,
      oldPrice: 4.5,
    });
    expect(res.cheapestByStore.map((e) => e.store)).toEqual(["ნიკორა"]);
    expect(res.cheapestByStore[0]?.id).toBe("multi-cheaper-at-nikora");

    // Combining store + allStores evaluates allStores before narrowing
    const allStoresRes = await agg.searchProducts({
      q: "წიწიბურა",
      store: "ნიკორა",
      allStores: true,
      sort: "unit_price_asc",
    });
    expect(allStoresRes.results.map((r) => r.id)).toEqual([
      "multi-cheaper-at-nikora",
      "multi-heavy",
    ]);

    // Unmatched gamige-only store matches case-insensitively ("zoommer" vs "Zoommer")
    const zoommerRes = await agg.searchProducts({
      q: "pixel",
      store: "zoommer",
    });
    expect(zoommerRes.results).toHaveLength(1);
    expect(zoommerRes.results[0]?.prices.map((p) => p.store)).toEqual(["Zoommer"]);
  });

  it("merges multi-store dazoge offers sharing a barcode across page 1 and supplement (standalone and gamige-merged) and keeps lowest duplicate price", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          {
            id: "g-merged",
            name: "წიწიბურა ბარკოდით 1კგ",
            barcode: "4860051003018",
            prices: { "2 Nabiji": 4.9 },
            slug: "merged-buckwheat",
            storeType: "grocery",
          },
        ],
        total: 1,
        page: 1,
        limit: 200,
      }),
    );

    const dazogeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      const store = url.searchParams.get("store");
      if (store === "libre") {
        return jsonResp({
          q: "წიწიბურა",
          page: 1,
          hasMore: false,
          items: [
            {
              name: "წიწიბურა ბარკოდით 1კგ",
              price: 390,
              storeCount: 4,
              store: { name: "ლიბრე" },
              href: "/product/4860051003018/merged",
            },
            {
              name: "წიწიბურა სოლო 1კგ",
              price: 299,
              storeCount: 5,
              store: { name: "ლიბრე" },
              href: "/product/4860000009999/solo",
            },
            // Same barcode & store as page 1, strictly lower price -> must win
            {
              name: "წიწიბურა სოლო 1კგ",
              price: 279,
              storeCount: 5,
              store: { name: "ლიბრე" },
              href: "/product/4860000009999/solo",
            },
          ],
        });
      }
      if (store) {
        return jsonResp({ q: "წიწიბურა", page: 1, hasMore: false, items: [] });
      }
      const page = Number(url.searchParams.get("page") ?? "1");
      if (page === 1) {
        return jsonResp({
          q: "წიწიბურა",
          page: 1,
          hasMore: true,
          items: [
            {
              name: "წიწიბურა ბარკოდით 1კგ",
              price: 450,
              storeCount: 3,
              store: { name: "კარფური" },
              href: "/product/4860051003018/merged",
            },
            {
              name: "წიწიბურა სოლო 1კგ",
              price: 350,
              storeCount: 2,
              store: { name: "კარფური" },
              href: "/product/4860000009999/solo",
            },
          ],
        });
      }
      return jsonResp({ q: "წიწიბურა", page, hasMore: false, items: [] });
    });

    const agg = createAggregator(gamigeFetch, dazogeFetch);
    const res = await agg.searchProducts({
      q: "წიწიბურა",
      storeType: "grocery",
      sort: "price_asc",
    });

    const mergedItem = res.results.find((r) => r.id === "g-merged")!;
    expect(mergedItem.prices.map((p) => p.store)).toEqual([
      "ლიბრე",
      "კარფური",
      "ორი ნაბიჯი",
    ]);
    expect(mergedItem.cheapestStore).toEqual({ store: "ლიბრე", price: 3.9 });
    expect(mergedItem.storeCount).toBe(4);

    const soloItem = res.results.find((r) => r.id === "dazoge:4860000009999")!;
    expect(soloItem.prices.map((p) => [p.store, p.price])).toEqual([
      ["ლიბრე", 2.79],
      ["კარფური", 3.5],
    ]);
    expect(soloItem.cheapestStore).toEqual({ store: "ლიბრე", price: 2.79 });
    expect(soloItem.highestPrice).toEqual({ store: "კარფური", price: 3.5 });
    expect(soloItem.storeSpread).toEqual({ amount: 0.71, percent: 20.29 });
    expect(soloItem.storeCount).toBe(5);
  });

  it("evaluates batch1 hasMore from highest page, stops fallback pages 6..8, and still runs grocery supplement when page1HadMore is true", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ results: [], total: 0, page: 1, limit: 200 }),
    );
    const dazogeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      const store = url.searchParams.get("store");
      if (store === "libre") {
        return jsonResp({
          q: "წიწიბურა",
          page: 1,
          hasMore: false,
          items: [
            {
              name: "წიწიბურა ლიბრე 1კგ",
              price: 310,
              store: { name: "ლიბრე" },
              href: "/product/libre_1/b",
            },
          ],
        });
      }
      if (store) {
        return jsonResp({ q: "წიწიბურა", page: 1, hasMore: false, items: [] });
      }
      const page = Number(url.searchParams.get("page") ?? "1");
      if (page === 1 || page === 2) {
        return jsonResp({
          q: "წიწიბურა",
          page,
          hasMore: true,
          items: [
            {
              name: `წიწიბურა ${page} 1კგ`,
              price: 500 + page,
              store: { name: "ნიკორა" },
              href: `/product/nikora_p${page}/b`,
            },
          ],
        });
      }
      if (page === 3) {
        return jsonResp({
          q: "წიწიბურა",
          page,
          hasMore: true,
          items: [
            {
              name: "წიწიბურა 3 1კგ",
              price: 503,
              store: { name: "სპარი" },
              href: "/product/spar_p3/b",
            },
          ],
        });
      }
      if (page === 4) {
        return jsonResp({ q: "წიწიბურა", page, hasMore: false, items: [] });
      }
      return jsonResp({ q: "წიწიბურა", page, hasMore: false, items: [] });
    });

    const agg = createAggregator(gamigeFetch, dazogeFetch);
    const res = await agg.searchProducts({
      q: "წიწიბურა",
      storeType: "grocery",
      sort: "price_asc",
    });

    const requestedPages = dazogeFetch.mock.calls
      .filter((call) => !new URL(String(call[0])).searchParams.get("store"))
      .map((call) => Number(new URL(String(call[0])).searchParams.get("page") ?? "1"));
    expect(requestedPages).toEqual([1, 2, 3, 4, 5]);
    expect(requestedPages).not.toContain(6);
    expect(res.pagination.hasMore).toBe(false);

    const calledStores = dazogeFetch.mock.calls
      .map((call) => new URL(String(call[0])).searchParams.get("store"))
      .filter((s): s is string => Boolean(s));
    expect(calledStores).toContain("libre");
    expect(calledStores).not.toContain("sufta_saxli");
    expect(res.results.some((r) => r.id === "dazoge:libre_1")).toBe(true);
  });

  it("triggers grocery supplement when gamige has >= 3 chains and dazoge hasMore=false, but skips it for narrow 1-2 store queries", async () => {
    const broadGamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          {
            id: "g1",
            name: "წიწიბურა 1კგ",
            prices: { Carrefour: 4.5, "2 Nabiji": 4.2, SPAR: 4.8 },
            slug: "g1",
            storeType: "grocery",
          },
        ],
        total: 1,
        page: 1,
        limit: 200,
      }),
    );
    const dazogeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.searchParams.get("store") === "nikora") {
        return jsonResp({
          q: "წიწიბურა",
          page: 1,
          hasMore: false,
          items: [
            {
              name: "წიწიბურა ნიკორა 1კგ",
              price: 350,
              store: { name: "ნიკორა" },
              href: "/product/nikora_1/b",
            },
          ],
        });
      }
      if (url.searchParams.get("store")) {
        return jsonResp({ q: "წიწიბურა", page: 1, hasMore: false, items: [] });
      }
      return jsonResp({
        q: "წიწიბურა",
        page: 1,
        hasMore: false,
        items: [
          {
            name: "წიწიბურა კარფური 1კგ",
            price: 440,
            store: { name: "კარფური" },
            href: "/product/carrefour_1/b",
          },
        ],
      });
    });

    const broadAgg = createAggregator(broadGamigeFetch, dazogeFetch);
    const broadRes = await broadAgg.searchProducts({
      q: "წიწიბურა",
      storeType: "grocery",
      sort: "unit_price_asc",
    });
    expect(dazogeFetch.mock.calls.length).toBeGreaterThan(1);
    expect(broadRes.results.some((r) => r.id === "dazoge:nikora_1")).toBe(true);

    // Narrow 1-2 store query with non-empty dazoge & hasMore=false -> no supplement
    const narrowGamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          {
            id: "n1",
            name: "იშვიათი სოუსი 250მლ",
            prices: { Goodwill: 9.9 },
            slug: "n1",
            storeType: "grocery",
          },
        ],
        total: 1,
        page: 1,
        limit: 200,
      }),
    );
    const narrowDazogeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        q: "იშვიათი სოუსი",
        page: 1,
        hasMore: false,
        items: [
          {
            name: "იშვიათი სოუსი 250მლ",
            price: 950,
            store: { name: "გუდვილი" },
            href: "/product/goodwill_1/sauce",
          },
        ],
      }),
    );
    const narrowAgg = createAggregator(narrowGamigeFetch, narrowDazogeFetch);
    await narrowAgg.searchProducts({
      q: "იშვიათი სოუსი",
      storeType: "grocery",
      sort: "unit_price_asc",
    });
    expect(narrowDazogeFetch).toHaveBeenCalledTimes(1);
  });

  it("supplements alcohol searches with missing 8000vintages even when dazoge hasMore=false", async () => {
    const gamigeFetch = vi.fn<typeof fetch>();
    const dazogeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      const store = url.searchParams.get("store");
      if (store === "8000vintages") {
        return jsonResp({
          q: "ღვინო",
          page: 1,
          hasMore: false,
          items: [
            {
              name: "ღვინო საფერავი 750მლ",
              price: 1850,
              volume: "750 მლ",
              store: { name: "8000 მოსავალი" },
              href: "/product/8000v_6720/saperavi",
            },
          ],
        });
      }
      return jsonResp({
        q: "ღვინო",
        page: 1,
        hasMore: false,
        items: [
          {
            name: "ღვინო რქაწითელი 750მლ",
            price: 2100,
            volume: "750 მლ",
            store: { name: "ალკორიუმი" },
            href: "/product/alcorium_100/rkatsiteli",
          },
          {
            name: "ღვინო ქინძმარაული 750მლ",
            price: 2400,
            volume: "750 მლ",
            store: { name: "ალკორიუმი" },
            href: "/product/alcorium_101/kindzmarauli",
          },
        ],
      });
    });

    const agg = createAggregator(gamigeFetch, dazogeFetch);
    const res = await agg.searchProducts({
      q: "ღვინო",
      storeType: "alcohol",
      sort: "price_asc",
    });

    expect(gamigeFetch).not.toHaveBeenCalled();
    const calledStores = dazogeFetch.mock.calls
      .map((call) => new URL(String(call[0])).searchParams.get("store"))
      .filter((s): s is string => Boolean(s));
    expect(calledStores).toEqual(["8000vintages"]); // alcorium already has 2 hits
    expect(res.results.map((r) => r.id)).toEqual([
      "dazoge:8000v_6720",
      "dazoge:alcorium_100",
      "dazoge:alcorium_101",
    ]);
    expect(res.results[0]?.cheapestStore).toEqual({
      store: "8000 მოსავალი",
      price: 18.5,
    });
  });

  it("routes bare EAN-13 directly to parallel lookupBarcode+dazoge, keeps 8-digit gamige IDs direct, and falls back for 8-digit EAN-8 on 404", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/search/barcode/4860051004237")) {
        return jsonResp({
          product: { id: "500", name: "სანტე მაწონი", barcode: "4860051004237", prices: { Goodwill: 2.5 }, slug: "matsoni" },
        });
      }
      if (url.includes("/api/compare/500")) {
        return jsonResp({
          product: { id: "500", name: "სანტე მაწონი", barcode: "4860051004237", prices: { Goodwill: 2.5 }, slug: "matsoni" },
          bestPrice: { store: "Goodwill", price: 2.5 },
          stores: [{ store: "Goodwill", price: 2.5, delta: 0, inStock: true, oldPrice: null }],
        });
      }
      if (url.includes("/api/compare/11338644")) {
        return jsonResp({
          product: { id: "11338644", name: "ETA Milk Frother", prices: { Kontakt: 29.99 }, slug: "eta" },
          bestPrice: { store: "Kontakt", price: 29.99 },
          stores: [{ store: "Kontakt", price: 29.99, delta: 0, inStock: true, oldPrice: null }],
        });
      }
      if (url.includes("/api/compare/90162718")) {
        return new Response("Not Found", { status: 404 });
      }
      if (url.includes("/api/search/barcode/90162718")) {
        return jsonResp({
          product: { id: "777", name: "Red Bull 250ml", barcode: "90162718", prices: { Carrefour: 4.5 }, slug: "redbull" },
        });
      }
      if (url.includes("/api/compare/777")) {
        return jsonResp({
          product: { id: "777", name: "Red Bull 250ml", barcode: "90162718", prices: { Carrefour: 4.5 }, slug: "redbull" },
          bestPrice: { store: "Carrefour", price: 4.5 },
          stores: [{ store: "Carrefour", price: 4.5, delta: 0, inStock: true, oldPrice: null }],
        });
      }
      return jsonResp({ urls: [] });
    });

    const dazogeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/product/4860051004237.json")) {
        return jsonResp({
          name: "სანტე მაწონი",
          href: "/product/4860051004237/matsoni",
          prices: [{ store_name: "ლიბრე", price: 220, old_price: 0 }],
        });
      }
      if (url.includes("/api/product/90162718.json")) {
        return jsonResp({
          name: "Red Bull 250ml",
          href: "/product/90162718/redbull",
          prices: [{ store_name: "ნიკორა", price: 420, old_price: 0 }],
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const agg = createAggregator(gamigeFetch, dazogeFetch);

    // 1. Bare EAN-13 skips /api/compare/4860051004237 and merges both sources
    const ean13 = await agg.compareProductPrices("4860051004237");
    expect(gamigeFetch.mock.calls.some((c) => String(c[0]).includes("/api/compare/4860051004237"))).toBe(false);
    expect(ean13.product.id).toBe("500");
    expect(ean13.product.sources).toEqual(["gamige", "dazoge"]);
    expect(ean13.stores.map((s) => s.store)).toEqual(["ლიბრე", "გუდვილი"]);

    // 2. 8-digit gamige internal ID hits /api/compare/11338644 directly with zero barcode/dazoge calls
    gamigeFetch.mockClear();
    dazogeFetch.mockClear();
    const internal8 = await agg.compareProductPrices("11338644");
    expect(internal8.product.id).toBe("11338644");
    expect(gamigeFetch.mock.calls.some((c) => String(c[0]).includes("/api/search/barcode/"))).toBe(false);
    expect(dazogeFetch).not.toHaveBeenCalled();

    // 3. 8-digit EAN-8 that 404s on /api/compare/90162718 falls back to parallel lookupBarcode + dazoge
    gamigeFetch.mockClear();
    dazogeFetch.mockClear();
    const ean8 = await agg.compareProductPrices("90162718");
    expect(ean8.product.id).toBe("777");
    expect(ean8.product.sources).toEqual(["gamige", "dazoge"]);
    expect(ean8.stores.map((s) => s.store)).toEqual(["ნიკორა", "კარფური"]);
    expect(ean8.warnings).toBeUndefined();
  });

  it("prioritizes inStock offers over cheaper out-of-stock offers in mergeStorePrices and falls back when all are out of stock", () => {
    const withInStock = mergeStorePrices(
      [
        { store: "Carrefour", price: 10.0, oldPrice: 20.0, inStock: false, url: null, tradeInPrice: null },
        { store: "SPAR", price: 15.0, oldPrice: 18.0, inStock: true, url: null, tradeInPrice: null },
      ],
      [],
    );
    expect(withInStock.stores.map((s) => [s.store, s.inStock, s.delta])).toEqual([
      ["სპარი", true, 0],
      ["კარფური", false, -5],
    ]);
    expect(withInStock.bestPrice).toEqual({ store: "სპარი", price: 15.0 });
    expect(withInStock.highestPrice).toEqual({ store: "სპარი", price: 15.0 });
    expect(withInStock.storeSpread).toBeNull();
    expect(withInStock.comparePriceSpread).toBeNull();
    expect(withInStock.bestDiscount?.store).toBe("სპარი");

    const allOutOfStock = mergeStorePrices(
      [
        { store: "Carrefour", price: 10.0, oldPrice: null, inStock: false, url: null, tradeInPrice: null },
        { store: "SPAR", price: 15.0, oldPrice: null, inStock: false, url: null, tradeInPrice: null },
      ],
      [],
    );
    expect(allOutOfStock.bestPrice).toEqual({ store: "კარფური", price: 10.0 });
    expect(allOutOfStock.storeSpread).toEqual({ amount: 5.0, percent: 33.33 });
  });

  it("keeps score=3 exact matches ahead of score=2 prefix matches in cheapestByStore (reproducing q='ზეთი')", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          {
            id: "shampoo",
            name: "EZEL BEAUTY შამპუნი პრესტიჟი ზეთიხილი 1000 მლ*12",
            prices: { Zgapari: 3.0 }, // score=2 prefix match, cheaper per L
            slug: "shampoo",
            storeType: "grocery",
          },
          {
            id: "oil-real",
            name: "მზესუმზირის ზეთი 1ლ",
            prices: { Zgapari: 5.5 }, // score=3 exact whole word
            slug: "oil-real",
            storeType: "grocery",
          },
          {
            id: "soap",
            name: "საპონი ზეთისხილი 100გ",
            prices: { Nikora: 1.5 }, // score=2 only chain
            slug: "soap",
            storeType: "grocery",
          },
        ],
        total: 3,
        page: 1,
        limit: 200,
      }),
    );
    const dazogeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ q: "ზეთი", page: 1, hasMore: false, items: [] }),
    );

    const agg = createAggregator(gamigeFetch, dazogeFetch);
    const res = await agg.searchProducts({
      q: "ზეთი",
      storeType: "grocery",
      sort: "unit_price_asc",
    });

    expect(res.cheapestByStore.map((e) => [e.store, e.id])).toEqual([
      ["ზღაპარი", "oil-real"],
      ["ნიკორა", "soap"],
    ]);
  });

  it("collapses tied and non-cheapest single-store subsets into multi-store records regardless of order while keeping distinct sizes and barcodes separate", () => {
    const makeOffer = (store: string, price: number, unitPrice: { price: number; unit: "100g" | "1L" | "1pc" | "1tab"; label: string }, delta = 0) => ({
      store,
      price,
      oldPrice: null,
      discountAmount: null,
      discountPercent: null,
      deltaFromCheapest: delta,
      unitPrice,
      sources: ["gamige" as const],
    });
    const base = {
      category: "pharmacy",
      storeType: "pharmacy",
      url: "https://gamige.com/p/1",
      urls: { gamige: "https://gamige.com/p/1" },
      sources: ["gamige" as const],
      image: null,
      priceTrend: null,
      storeSpread: null,
      bestDiscount: null,
    };
    const u1 = { price: 3.99, unit: "1pc" as const, label: "3.99 ₾/ც" };
    const u35 = { price: 3.5, unit: "1L" as const, label: "3.50 ₾/1ლ" };
    const u45 = { price: 4.5, unit: "1L" as const, label: "4.50 ₾/1ლ" };
    const u9 = { price: 9.0, unit: "1L" as const, label: "9.00 ₾/1ლ" };

    // 1. Tied-price pharmacy duplicate: [ავერსი 3.99, პსპ 3.99, ფარმადეპო 4.96] + [პსპ 3.99]
    const multiTied = {
      ...base,
      id: "multi-tied",
      name: "ნუროფენი სუსპენზია 100მლ",
      size: "100მლ",
      barcode: null,
      cheapestStore: { store: "ავერსი", price: 3.99 },
      highestPrice: { store: "ფარმადეპო", price: 4.96 },
      unitPrice: u1,
      prices: [
        makeOffer("ავერსი", 3.99, u1, 0),
        makeOffer("პსპ", 3.99, u1, 0),
        makeOffer("ფარმადეპო", 4.96, { price: 4.96, unit: "1pc", label: "4.96 ₾/ც" }, 0.97),
      ],
    };
    const singlePsp = {
      ...base,
      id: "single-psp",
      name: "ნუროფენი სუსპენზია 100მლ",
      size: "100მლ",
      barcode: null,
      cheapestStore: { store: "პსპ", price: 3.99 },
      highestPrice: { store: "პსპ", price: 3.99 },
      unitPrice: u1,
      prices: [makeOffer("პსპ", 3.99, u1, 0)],
    };
    expect(collapseNearDuplicates([multiTied, singlePsp]).map((i) => i.id)).toEqual(["multi-tied"]);
    expect(collapseNearDuplicates([singlePsp, multiTied]).map((i) => i.id)).toEqual(["multi-tied"]);

    // 2. Non-cheapest store duplicate: [ავერსი 3.50, პსპ 4.50] + [პსპ 4.50] in BOTH orders + [singleA, singleB, multi]
    const multiNonCheapest = {
      ...base,
      id: "multi-nc",
      name: "ბორჯომი მინერალური 1ლ",
      size: "1ლ",
      barcode: null,
      cheapestStore: { store: "ავერსი", price: 3.5 },
      highestPrice: { store: "პსპ", price: 4.5 },
      unitPrice: u35,
      prices: [makeOffer("ავერსი", 3.5, u35, 0), makeOffer("პსპ", 4.5, u45, 1.0)],
    };
    const singleAversi = {
      ...base,
      id: "single-aversi",
      name: "ბორჯომი მინერალური 1ლ",
      size: "1ლ",
      barcode: null,
      cheapestStore: { store: "ავერსი", price: 3.5 },
      highestPrice: { store: "ავერსი", price: 3.5 },
      unitPrice: u35,
      prices: [makeOffer("ავერსი", 3.5, u35, 0)],
    };
    const singleNonCheapest = {
      ...base,
      id: "single-nc",
      name: "ბორჯომი მინერალური 1ლ",
      size: "1ლ",
      barcode: null,
      cheapestStore: { store: "პსპ", price: 4.5 },
      highestPrice: { store: "პსპ", price: 4.5 },
      unitPrice: u45,
      prices: [makeOffer("პსპ", 4.5, u45, 0)],
    };
    expect(collapseNearDuplicates([multiNonCheapest, singleNonCheapest]).map((i) => i.id)).toEqual(["multi-nc"]);
    expect(collapseNearDuplicates([singleNonCheapest, multiNonCheapest]).map((i) => i.id)).toEqual(["multi-nc"]);
    expect(collapseNearDuplicates([singleAversi, singleNonCheapest, multiNonCheapest]).map((i) => i.id)).toEqual(["multi-nc"]);

    // 3. Distinct sizes (500ml vs 1L) at the same store must NOT collapse
    const size500 = {
      ...base,
      id: "size-500",
      name: "ბორჯომი მინერალური",
      size: "500მლ",
      barcode: null,
      cheapestStore: { store: "პსპ", price: 4.5 },
      highestPrice: { store: "პსპ", price: 4.5 },
      unitPrice: u9,
      prices: [makeOffer("პსპ", 4.5, u9, 0)],
    };
    expect(collapseNearDuplicates([multiNonCheapest, size500]).map((i) => i.id)).toEqual([
      "multi-nc",
      "size-500",
    ]);

    // 4. Distinct valid standard EAN barcodes must NOT collapse even when single is subset of multi
    const eanMulti = { ...multiNonCheapest, id: "ean-multi", barcode: "4860051000011" };
    const eanSingle = { ...singleNonCheapest, id: "ean-single", barcode: "4860051000028" };
    expect(collapseNearDuplicates([eanMulti, eanSingle]).map((i) => i.id)).toEqual([
      "ean-multi",
      "ean-single",
    ]);
  });

  it("suppresses unitPrice, flags pricePerKgSuspected, and demotes wholesale bulk sacks in price_asc, unit_price_asc, and cheapestByStore", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResp({
        results: [
          {
            id: "oats-sack",
            name: "შვრიის ფანტელი 25კგ ხარშვის გარეშე (ტომარა=25კგ)",
            size: "25 კგ",
            prices: { Jibe: 1.7 },
            slug: "oats-sack",
            storeType: "grocery",
          },
          {
            id: "oats-retail-jibe",
            name: "შვრიის ფანტელი 500გ",
            size: "500გ",
            prices: { Jibe: 3.5 },
            slug: "oats-retail-jibe",
            storeType: "grocery",
          },
          {
            id: "oats-nosize",
            name: "შვრიის ფანტელი ეკო",
            prices: { Goodwill: 4.9 },
            slug: "oats-nosize",
            storeType: "grocery",
          },
          {
            id: "cheese-box",
            name: "ყველი 10კგ (ყუთი=10კგ)",
            size: "10 კგ",
            prices: { Fresco: 18 },
            slug: "cheese-box",
            storeType: "grocery",
          },
          {
            id: "walnut-sack",
            name: "ნიგოზი 10კგ (ტომარა=10კგ)",
            size: "10 კგ",
            prices: { Agrohub: 25 },
            slug: "walnut-sack",
            storeType: "grocery",
          },
        ],
        total: 5,
        page: 1,
        limit: 200,
      }),
    );
    const dazogeFetch = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResp({ q: "x", page: 1, hasMore: false, items: [] }),
    );
    const agg = createAggregator(gamigeFetch, dazogeFetch);

    // unit_price_asc: normal retail packs (even oats-nosize with null unitPrice) beat suspected bulk sacks
    const unitRes = await agg.searchProducts({
      q: "შვრიის ფანტელი",
      storeType: "grocery",
      sort: "unit_price_asc",
    });
    expect(unitRes.results.map((r) => r.id)).toEqual([
      "oats-retail-jibe",
      "oats-nosize",
      "oats-sack",
    ]);
    const sackUnit = unitRes.results[2]!;
    expect(sackUnit.unitPrice).toBeNull();
    expect(sackUnit.pricePerKgSuspected).toBe(true);
    // Jibe has both normal retail and suspected sack -> normal retail wins in cheapestByStore
    expect(unitRes.cheapestByStore.find((e) => e.store === "ჯიბე")?.id).toBe(
      "oats-retail-jibe",
    );
    expect(
      unitRes.cheapestByStore.find((e) => e.store === "ჯიბე")?.pricePerKgSuspected,
    ).toBeUndefined();

    // price_asc: suspected sack at 1.70 GEL must rank behind normal retail packs (3.50, 4.90)
    const priceRes = await agg.searchProducts({
      q: "შვრიის ფანტელი",
      storeType: "grocery",
      sort: "price_asc",
    });
    expect(priceRes.results.map((r) => r.id)).toEqual([
      "oats-retail-jibe",
      "oats-nosize",
      "oats-sack",
    ]);

    // When a chain ONLY has a suspected bulk sack, keep it flagged and sorted after normal retail chains
    const cheeseRes = await agg.searchProducts({
      q: "ყველი",
      storeType: "grocery",
      sort: "unit_price_asc",
    });
    const cheeseBox = cheeseRes.results.find((r) => r.id === "cheese-box")!;
    expect(cheeseBox.unitPrice).toBeNull();
    expect(cheeseBox.pricePerKgSuspected).toBe(true);
    expect(cheeseRes.cheapestByStore).toEqual([
      expect.objectContaining({
        store: "ფრესკო",
        id: "cheese-box",
        price: 18,
        pricePerKgSuspected: true,
      }),
    ]);

    // Walnut 10kg box/sack at 25 GEL is flagged and suppressed too
    const walnutRes = await agg.searchProducts({
      q: "ნიგოზი",
      storeType: "grocery",
      sort: "unit_price_asc",
    });
    const walnutSack = walnutRes.results.find((r) => r.id === "walnut-sack")!;
    expect(walnutSack.unitPrice).toBeNull();
    expect(walnutSack.pricePerKgSuspected).toBe(true);
  });

  it("retries empty primary page-1 dazoge response once, but never retries empty missing-store supplements", async () => {
    // 1. Primary page 1 recovers on retry
    let primaryAttempts = 0;
    const gamigeFetchEmpty = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResp({ results: [], total: 0, page: 1, limit: 200 }),
    );
    const dazogeRetryFetch = vi.fn<typeof fetch>().mockImplementation(async () => {
      primaryAttempts += 1;
      if (primaryAttempts === 1) {
        return jsonResp({ q: "შამპუნი", page: 1, items: [], hasMore: false });
      }
      return jsonResp({
        q: "შამპუნი",
        page: 1,
        hasMore: false,
        items: [
          {
            name: "შამპუნი 400მლ",
            price: 750,
            volume: "400 მლ",
            store: { name: "სუფთა სახლი" },
            href: "/product/sufta_saxli_77/shampoo",
          },
        ],
      });
    });

    const aggRetry = createAggregator(gamigeFetchEmpty, dazogeRetryFetch);
    const recovered = await aggRetry.searchProducts({
      q: "შამპუნი",
      store: "სუფთა სახლი",
    });
    expect(dazogeRetryFetch).toHaveBeenCalledTimes(2);
    expect(recovered.results).toHaveLength(1);
    expect(recovered.results[0]?.cheapestStore).toEqual({
      store: "სუფთა სახლი",
      price: 7.5,
    });

    // 2. Missing-store supplement requests must NOT retry on items: []
    const gamigeBroad = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResp({
        results: [
          {
            id: "g1",
            name: "ბრინჯი 1კგ",
            prices: { Carrefour: 4.5, "2 Nabiji": 4.2, SPAR: 4.8 },
            slug: "g1",
            storeType: "grocery",
          },
        ],
        total: 1,
        page: 1,
        limit: 200,
      }),
    );
    const dazogeSuppFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.searchParams.get("store")) {
        return jsonResp({ q: "ბრინჯი", page: 1, items: [], hasMore: false });
      }
      return jsonResp({
        q: "ბრინჯი",
        page: 1,
        hasMore: false,
        items: [
          {
            name: "ბრინჯი კარფური 1კგ",
            price: 450,
            store: { name: "კარფური" },
            href: "/product/carrefour_1/r",
          },
        ],
      });
    });

    const aggSupp = createAggregator(gamigeBroad, dazogeSuppFetch);
    await aggSupp.searchProducts({
      q: "ბრინჯი",
      storeType: "grocery",
      sort: "price_asc",
    });
    const supplementCalls = dazogeSuppFetch.mock.calls.filter((call) =>
      new URL(String(call[0])).searchParams.has("store"),
    );
    expect(supplementCalls).toHaveLength(6); // exactly 1 request per missing store, zero retries
  });

  it("expands exclude terms with Georgian stems while keeping filters.exclude clean and protecting active queries", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResp({
        results: [
          {
            id: "oat-real",
            name: "შვრიის ფანტელი 500გ",
            prices: { "2 Nabiji": 2.9 },
            slug: "oat-real",
            storeType: "grocery",
          },
          {
            id: "oat-cookie",
            name: "შვრიის ორცხობილის ნამცხვარი 200გ",
            prices: { Carrefour: 1.9 },
            slug: "oat-cookie",
            storeType: "grocery",
          },
          {
            id: "chicken-fillet",
            name: "შვრიის ქათმის ფილე 1კგ",
            prices: { Nikora: 12.0 },
            slug: "chicken-fillet",
            storeType: "grocery",
          },
          {
            id: "oat-porridge",
            name: "შვრიის ფაფის ნაკრები 300გ",
            prices: { SPAR: 2.5 },
            slug: "oat-porridge",
            storeType: "grocery",
          },
        ],
        total: 4,
        page: 1,
        limit: 200,
      }),
    );
    const dazogeFetch = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResp({ q: "შვრიის", page: 1, hasMore: false, items: [] }),
    );
    const agg = createAggregator(gamigeFetch, dazogeFetch);

    const res = await agg.searchProducts({
      q: "შვრია",
      storeType: "grocery",
      sort: "price_asc",
      exclude: ["ორცხობილა", "ქათამი", "ფაფა", "შვრიის"], // 'შვრიის' must remain protected
    });
    expect(res.filters.exclude).toEqual(["ორცხობილა", "ქათამი", "ფაფა"]);
    expect(res.excludedCount).toBe(3);
    expect(res.results.map((r) => r.id)).toEqual(["oat-real"]);

    // Verify q="შაქარი" with exclude=["შაქრიანი"] protects query matches
    const sugarGamige = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          {
            id: "sugar-1",
            name: "შაქარი თეთრი 1კგ",
            prices: { Carrefour: 3.1 },
            slug: "sugar-1",
            storeType: "grocery",
          },
        ],
        total: 1,
        page: 1,
        limit: 200,
      }),
    );
    const sugarAgg = createAggregator(sugarGamige, dazogeFetch);
    const sugarRes = await sugarAgg.searchProducts({
      q: "შაქარი",
      storeType: "grocery",
      exclude: ["შაქრიანი"],
    });
    expect(sugarRes.excludedCount).toBe(0);
    expect(sugarRes.results.map((r) => r.id)).toEqual(["sugar-1"]);

    // Verify syncopated stem in active query protects nominative exclude (q="ქათმის ბულიონი", exclude=["ქათამი"])
    const brothGamige = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          {
            id: "broth-1",
            name: "ქათმის ბულიონი 100გ",
            prices: { SPAR: 1.5 },
            slug: "broth-1",
            storeType: "grocery",
          },
        ],
        total: 1,
        page: 1,
        limit: 200,
      }),
    );
    const brothAgg = createAggregator(brothGamige, dazogeFetch);
    const brothRes = await brothAgg.searchProducts({
      q: "ქათმის ბულიონი",
      storeType: "grocery",
      exclude: ["ქათამი"],
    });
    expect(brothRes.excludedCount).toBe(0);
    expect(brothRes.results.map((r) => r.id)).toEqual(["broth-1"]);
  });

  it("uses remaining missing-store supplement budget for altQueries up to hard cap of 6 requests", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          {
            id: "g-oat",
            name: "შვრიის ფანტელი 500გ",
            prices: { Carrefour: 3.5, "2 Nabiji": 3.2, SPAR: 3.8 },
            slug: "g-oat",
            storeType: "grocery",
          },
        ],
        total: 1,
        page: 1,
        limit: 200,
      }),
    );

    const dazogeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      const store = url.searchParams.get("store");
      const q = url.searchParams.get("q");
      if (store === "libre" && q === "ჰერკულესი") {
        return jsonResp({
          q,
          page: 1,
          hasMore: false,
          items: [
            {
              name: "ჰერკულესი ბრუგენი 500გ",
              price: 199,
              volume: "500 გ",
              store: { name: "ლიბრე" },
              href: "/product/libre_herk_1/hercules",
            },
          ],
        });
      }
      if (store) {
        return jsonResp({ q: q ?? "", page: 1, hasMore: false, items: [] });
      }
      return jsonResp({
        q: q ?? "",
        page: 1,
        hasMore: true,
        items: [],
      });
    });

    const agg = createAggregator(gamigeFetch, dazogeFetch);
    const res = await agg.searchProducts({
      q: "შვრიის ფანტელი",
      altQueries: ["ჰერკულესი"],
      storeType: "grocery",
      sort: "unit_price_asc",
    });

    const suppCalls = dazogeFetch.mock.calls
      .map((call) => new URL(String(call[0])))
      .filter((u) => u.searchParams.has("store"));
    expect(suppCalls).toHaveLength(6); // hard cap: 4 primary + 2 altQuery for top 2 missing stores
    expect(
      suppCalls.some(
        (u) =>
          u.searchParams.get("store") === "libre" &&
          u.searchParams.get("q") === "ჰერკულესი",
      ),
    ).toBe(true);
    expect(res.results.some((r) => r.id === "dazoge:libre_herk_1")).toBe(true);
    expect(res.cheapestByStore.find((e) => e.store === "ლიბრე")?.id).toBe(
      "dazoge:libre_herk_1",
    );

    // Also verify 2 missing stores + 2 altQueries stays bounded at 6 total supplemental requests
    const gamigeSixStores = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          {
            id: "g-1",
            name: "შვრიის ფანტელი 1კგ",
            prices: {
              Nikora: 4.0,
              Zgapari: 4.1,
              Gvirila: 4.2,
              Nazilbe: 4.3,
              Alubali: 4.4,
              Fresco: 4.5,
            },
            slug: "g-1",
            storeType: "grocery",
          },
          {
            id: "g-2",
            name: "შვრიის ფანტელი 500გ",
            prices: {
              Nikora: 2.5,
              Zgapari: 2.6,
              Gvirila: 2.7,
              Nazilbe: 2.8,
              Alubali: 2.9,
              Fresco: 3.0,
            },
            slug: "g-2",
            storeType: "grocery",
          },
        ],
        total: 2,
        page: 1,
        limit: 200,
      }),
    );
    const dazogeCapFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      return jsonResp({
        q: url.searchParams.get("q") ?? "",
        page: 1,
        hasMore: !url.searchParams.has("store"),
        items: [],
      });
    });
    const capAgg = createAggregator(gamigeSixStores, dazogeCapFetch);
    await capAgg.searchProducts({
      q: "შვრიის ფანტელი",
      altQueries: ["ჰერკულესი", "გერკულესი"],
      storeType: "grocery",
      sort: "price_asc",
    });
    const capSuppCalls = dazogeCapFetch.mock.calls
      .map((call) => new URL(String(call[0])))
      .filter((u) => u.searchParams.has("store"));
    expect(capSuppCalls).toHaveLength(6); // 2 primary + 2 alt[0] + 2 alt[1]
    expect(capSuppCalls.map((u) => `${u.searchParams.get("store")}:${u.searchParams.get("q")}`)).toEqual([
      "libre:შვრიის ფანტელი",
      "jibe:შვრიის ფანტელი",
      "libre:ჰერკულესი",
      "jibe:ჰერკულესი",
      "libre:გერკულესი",
      "jibe:გერკულესი",
    ]);
  });

  it("emits conditional web-search hints only for unfiltered empty or genuinely sparse queries", async () => {
    const emptyGamige = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResp({ results: [], total: 0, page: 1, limit: 100 }),
    );
    const emptyDazoge = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResp({ q: "rare-item", page: 1, hasMore: false, items: [] }),
    );

    const emptyAgg = createAggregator(emptyGamige, emptyDazoge);

    // 1. Empty unfiltered query on page 1 -> empty hint
    const emptyRes = await emptyAgg.searchProducts({ q: "იშვიათი ნივთი" });
    expect(emptyRes.results).toEqual([]);
    expect(emptyRes.hints).toEqual([
      "No matches in tracked chains; you may briefly offer to search the web.",
    ]);

    // 2. Empty result with store filter -> no web-search hint
    const storeFilteredEmpty = await emptyAgg.searchProducts({
      q: "იშვიათი ნივთი",
      store: "Carrefour",
    });
    expect(storeFilteredEmpty.hints).toEqual([]);

    // 3. Empty result with category filter -> only category hint, no web-search hint
    const categoryFilteredEmpty = await emptyAgg.searchProducts({
      q: "იშვიათი ნივთი",
      storeType: "grocery",
      category: "dairy",
    });
    expect(categoryFilteredEmpty.hints.some((h) => h.includes("search the web"))).toBe(
      false,
    );

    // 4. Empty result with allStores: true -> no web-search hint
    const allStoresEmpty = await emptyAgg.searchProducts({
      q: "იშვიათი ნივთი",
      allStores: true,
    });
    expect(allStoresEmpty.hints).toEqual([]);

    // 5. Empty result with omitted query -> no web-search hint
    const noQueryEmpty = await emptyAgg.searchProducts({});
    expect(noQueryEmpty.hints).toEqual([]);

    // 6. Sparse result (1-2 items, <= 2 stores, !hasMore) -> sparse hint
    const sparseGamige = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResp({
        results: [
          {
            id: "s1",
            name: "უცნაური სოუსი 250მლ",
            prices: { Carrefour: 9.5, Goodwill: 10.2 },
            slug: "sauce-1",
            storeType: "grocery",
          },
        ],
        total: 1,
        page: 1,
        limit: 100,
      }),
    );
    const sparseAgg = createAggregator(sparseGamige, emptyDazoge);
    const sparseRes = await sparseAgg.searchProducts({ q: "უცნაური სოუსი" });
    expect(sparseRes.hints).toEqual([
      "Few matches in tracked chains; if the exact item is missing, you may briefly offer to search the web.",
    ]);

    // 7. Page 2 of sparse result -> no web-search hint
    const page2Res = await sparseAgg.searchProducts({ q: "უცნაური სოუსი", page: 2 });
    expect(page2Res.hints.some((h) => h.includes("search the web"))).toBe(false);

    // 8. 1 merged product spanning 3+ stores -> no web-search hint
    const multiStoreGamige = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResp({
        results: [
          {
            id: "m1",
            name: "ნუტელა 350გ",
            prices: { Carrefour: 12.9, Goodwill: 13.5, SPAR: 13.2 },
            slug: "nutella-350",
            storeType: "grocery",
          },
        ],
        total: 1,
        page: 1,
        limit: 100,
      }),
    );
    const multiStoreAgg = createAggregator(multiStoreGamige, emptyDazoge);
    const multiStoreRes = await multiStoreAgg.searchProducts({ q: "ნუტელა 350გ" });
    expect(multiStoreRes.hints).toEqual([]);

    // 9. 1 dazoge product with storeCount >= 3 (even with prices.length === 1) -> no web-search hint
    const dazogeStoreCountFetch = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResp({
        q: "ბურგერი",
        page: 1,
        hasMore: false,
        items: [
          {
            name: "პოპულარული ნივთი 1ლ",
            price: 500,
            storeCount: 4,
            store: { name: "ლიბრე" },
            href: "/product/4860051003099/pop",
          },
        ],
      }),
    );
    const dazogeCountAgg = createAggregator(emptyGamige, dazogeStoreCountFetch);
    const dazogeCountRes = await dazogeCountAgg.searchProducts({ q: "პოპულარული ნივთი" });
    expect(dazogeCountRes.results).toHaveLength(1);
    expect(dazogeCountRes.hints).toEqual([]);

    // 10. 3+ items -> no web-search hint
    const plentifulGamige = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResp({
        results: [
          { id: "p1", name: "პური 1", prices: { Carrefour: 1.2 }, slug: "p1", storeType: "grocery" },
          { id: "p2", name: "პური 2", prices: { Carrefour: 1.4 }, slug: "p2", storeType: "grocery" },
          { id: "p3", name: "პური 3", prices: { Carrefour: 1.6 }, slug: "p3", storeType: "grocery" },
        ],
        total: 3,
        page: 1,
        limit: 100,
      }),
    );
    const plentifulAgg = createAggregator(plentifulGamige, emptyDazoge);
    const plentifulRes = await plentifulAgg.searchProducts({ q: "პური" });
    expect(plentifulRes.hints).toEqual([]);

    // 11. hasMore === true even with <= 2 returned items -> no web-search hint
    const hasMoreGamige = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResp({
        results: [
          { id: "h1", name: "ყავა 1", prices: { Carrefour: 9.0 }, slug: "h1", storeType: "grocery" },
        ],
        total: 300,
        page: 1,
        limit: 100,
      }),
    );
    const hasMoreAgg = createAggregator(hasMoreGamige, emptyDazoge);
    const hasMoreRes = await hasMoreAgg.searchProducts({ q: "ყავა", sort: "price_asc" });
    expect(hasMoreRes.pagination.hasMore).toBe(true);
    expect(hasMoreRes.hints).toEqual([]);
  });

  it("emits barcode hints only when lookupBarcode finds no product", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/search/barcode/0000000000000")) {
        return jsonResp({ product: null });
      }
      if (url.includes("/api/search/barcode/4860051004237")) {
        return jsonResp({
          product: {
            id: "12345678",
            name: "რძე 1ლ",
            barcode: "4860051004237",
            prices: { Carrefour: 3.9 },
            slug: "milk-1l",
            storeType: "grocery",
          },
        });
      }
      return new Response("Not found", { status: 404 });
    });
    const dazogeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("Not found", { status: 404 }),
    );

    const agg = createAggregator(gamigeFetch, dazogeFetch);

    const missing = await agg.lookupBarcode("0000000000000");
    expect(missing.found).toBe(false);
    expect(missing.hints).toEqual([
      "Barcode not found in tracked chains; try searching by product name or briefly offer to search the web.",
    ]);

    const found = await agg.lookupBarcode("4860051004237");
    expect(found.found).toBe(true);
    expect(found.hints).toBeUndefined();
  });
});

describe("Impex integration", () => {
  function createThreeSourceAggregator(
    gamigeFetch: typeof fetch,
    dazogeFetch: typeof fetch,
    impexFetch: typeof fetch | null,
  ) {
    const gamigeClient = new GamigeApiClient({
      cache: new NoopCacheStore(),
      fetchFn: gamigeFetch,
    });
    const dazogeClient = new DazogeApiClient({
      cache: new NoopCacheStore(),
      fetchFn: dazogeFetch,
      sleepFn: async () => {},
    });
    const impexClient = impexFetch
      ? new ImpexApiClient({
          cache: new NoopCacheStore(),
          fetchFn: impexFetch,
        })
      : null;
    return new PriceAggregatorService(gamigeClient, dazogeClient, { impexClient });
  }

  it("merges offers across 3 sources via mergeMultiSourceStorePrices", () => {
    const merged = mergeMultiSourceStorePrices([
      {
        source: "gamige",
        offers: [
          { store: "PSP", price: 5.5, oldPrice: null, inStock: true, url: "https://gamige.example/psp", tradeInPrice: null },
        ],
      },
      {
        source: "dazoge",
        offers: [
          { store: "პსპ", price: 5.5, oldPrice: 6.5, inStock: true, url: null, tradeInPrice: null },
        ],
      },
      {
        source: "impex",
        offers: [
          { store: "იმპექსი", price: 4.9, oldPrice: 5.2, inStock: true, url: "https://myimpex.ge/product/42", tradeInPrice: null },
        ],
      },
    ]);

    expect(merged.stores).toHaveLength(2);
    expect(merged.stores[0]).toMatchObject({
      store: "იმპექსი",
      price: 4.9,
      oldPrice: 5.2,
      url: "https://myimpex.ge/product/42",
      sources: ["impex"],
    });
    expect(merged.stores[1]).toMatchObject({
      store: "პსპ",
      price: 5.5,
      oldPrice: 6.5,
      url: "https://gamige.example/psp",
      sources: ["gamige", "dazoge"],
    });
    expect(merged.priceConflicts).toEqual([]);
  });

  it("never collapses distinct medicine dosages in collapseNearDuplicates", () => {
    const collapsed = collapseNearDuplicates([
      {
        id: "impex:1",
        name: "Co-Irda-კო-ირდა ტაბლეტი 300მგ/12.5მგ.N28",
        size: null,
        category: null,
        storeType: "pharmacy",
        barcode: null,
        url: "https://myimpex.ge/product/1",
        urls: { impex: "https://myimpex.ge/product/1" },
        sources: ["impex"],
        image: null,
        priceTrend: null,
        cheapestStore: { store: "იმპექსი", price: 14.0 },
        highestPrice: { store: "იმპექსი", price: 14.0 },
        unitPrice: { price: 0.5, unit: "1tab", label: "0.50 ₾/ტაბ" },
        storeSpread: null,
        bestDiscount: null,
        prices: [
          {
            store: "იმპექსი",
            price: 14.0,
            oldPrice: null,
            discountAmount: null,
            discountPercent: null,
            deltaFromCheapest: 0,
            unitPrice: { price: 0.5, unit: "1tab", label: "0.50 ₾/ტაბ" },
            sources: ["impex"],
          },
        ],
      },
      {
        id: "impex:2",
        name: "Co-Irda-კო-ირდა ტაბლეტი 150მგ/12.5მგ.N28",
        size: null,
        category: null,
        storeType: "pharmacy",
        barcode: null,
        url: "https://myimpex.ge/product/2",
        urls: { impex: "https://myimpex.ge/product/2" },
        sources: ["impex"],
        image: null,
        priceTrend: null,
        cheapestStore: { store: "იმპექსი", price: 13.99 },
        highestPrice: { store: "იმპექსი", price: 13.99 },
        unitPrice: { price: 0.5, unit: "1tab", label: "0.50 ₾/ტაბ" },
        storeSpread: null,
        bestDiscount: null,
        prices: [
          {
            store: "იმპექსი",
            price: 13.99,
            oldPrice: null,
            discountAmount: null,
            discountPercent: null,
            deltaFromCheapest: 0,
            unitPrice: { price: 0.5, unit: "1tab", label: "0.50 ₾/ტაბ" },
            sources: ["impex"],
          },
        ],
      },
    ]);

    expect(collapsed).toHaveLength(2);
  });

  it("scores Impex active-ingredient generic matches and Georgian/Latin INN equivalents", () => {
    expect(
      scoreImpexProduct(
        { name: "NUROFEN-ნუროფენი ტაბლეტი 200მგ N10", generic: "Ibuprofen (Ibuprofen)" },
        ["იბუპროფენი"],
      ),
    ).toEqual({ score: 1, matchedAllTokens: true });

    expect(
      scoreImpexProduct(
        { name: "IBUM EXPRESS FORTE-იბუმ ექსპრეს ფორტე კაფსულა 400მგ N36", generic: "Ibuprofen (Ibuprofen)" },
        ["იბუპროფენი 400მგ"],
      ),
    ).toEqual({ score: 2, matchedAllTokens: true });

    expect(
      scoreImpexProduct(
        { name: "IBUPROFEN-იბუპროფენი ტაბლეტი 200მგ.N50", generic: "Ibuprofen (Ibuprofen)" },
        ["იბუპროფენი"],
      ),
    ).toEqual({ score: 3, matchedAllTokens: true });

    expect(
      scoreImpexProduct(
        { name: "Acetylsalicylic acid- ასპირინი ტაბლეტი 500მგ N10", generic: "Acetylsalicylic Acid" },
        ["aspirin"],
      ),
    ).toEqual({ score: 2, matchedAllTokens: true });

    expect(
      scoreImpexProduct(
        { name: "Co-Diovan-კო-დიოვანი ტაბლეტი 80მგ/12.5მგ.N28", generic: "comb. drug (Valsartan)" },
        ["კო-ირდა"],
      ).matchedAllTokens,
    ).toBe(false);

    expect(
      scoreImpexProduct(
        { name: "Akuku - აკუკუ ნაკრები კონტეინერი", generic: null },
        ["კო-ირდა"],
      ).matchedAllTokens,
    ).toBe(false);

    expect(
      scoreImpexProduct(
        {
          name: "Irdapin-ირდაპინი ტაბლეტი 150მგ/10მგ N28",
          generic: "comb. drug (Amlodipine besilate, Irbesartan)",
        },
        ["კო-ირდა"],
      ).matchedAllTokens,
    ).toBe(false);
  });

  it("routes pharmacy, Impex-only, grocery, and adaptive untyped queries accurately", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const q = new URL(String(input)).searchParams.get("q") ?? "";
      if (q === "ნუროფენი") {
        return jsonResp({
          results: [
            { id: "n1", name: "ნუროფენი 200მგ 10 ტაბლეტი", prices: { PSP: 5.24 }, storeType: "pharmacy" },
          ],
          total: 1,
          page: 1,
          limit: 200,
        });
      }
      if (q === "რძე") {
        return jsonResp({
          results: [
            { id: "m1", name: "სანტე რძე 3.2% 1ლ", prices: { Carrefour: 5.5 }, storeType: "grocery" },
          ],
          total: 1,
          page: 1,
          limit: 200,
        });
      }
      return jsonResp({
        results: [
          { id: "i1", name: "იბუპროფენი 200მგ 50 ტაბლეტი", prices: { Aversi: 3.99 }, storeType: "pharmacy" },
        ],
        total: 1,
        page: 1,
        limit: 200,
      });
    });

    const dazogeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ q: "x", page: 1, hasMore: false, items: [] }),
    );
    const impexFetch = vi.fn<typeof fetch>().mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { query: string; sortingOptionId: number };
      expect(body.sortingOptionId).toBe(3);
      return jsonResp({
        products: [
          {
            productId: 478244,
            name: "IBUPROFEN-იბუპროფენი ტაბლეტი 200მგ.N50",
            price: 4.96,
            discountedPrice: 4.96,
            discountPercent: 0,
            inStock: true,
            quantityInPackage: 50,
            productAttributes: [{ attributeId: 5, value: "Ibuprofen", attribute: { name: "ჯენერიკი" } }],
          },
          {
            productId: 479434,
            name: "NUROFEN-ნუროფენი ტაბლეტი 200მგ N10",
            price: 5.24,
            discountedPrice: 5.0,
            discountPercent: 5,
            inStock: true,
            quantityInPackage: 10,
            productAttributes: [{ attributeId: 5, value: "Ibuprofen", attribute: { name: "ჯენერიკი" } }],
          },
        ],
        totalCount: 2,
        pageNumber: 1,
        pageSize: 60,
        totalPages: 1,
      });
    });

    const agg = createThreeSourceAggregator(gamigeFetch, dazogeFetch, impexFetch);

    // 1. Explicit pharmacy search queries all 3 sources and includes იმპექსი in cheapestByStore
    const pharma = await agg.searchProducts({
      q: "იბუპროფენი",
      storeType: "pharmacy",
      sort: "unit_price_asc",
    });
    expect(pharma.sourceStatus).toEqual({ gamige: "ok", dazoge: "ok", impex: "ok" });
    expect(pharma.sources).toEqual(["gamige", "dazoge", "impex"]);
    expect(pharma.cheapestByStore.map((c) => c.store)).toContain("იმპექსი");
    // Direct name match (IBUPROFEN) ranks above generic match (NUROFEN)
    expect(pharma.results.find((r) => r.id === "impex:478244")).toBeDefined();
    expect(pharma.results.find((r) => r.id === "impex:479434")).toBeDefined();
    expect(pharma.results.findIndex((r) => r.id === "impex:478244")).toBeLessThan(
      pharma.results.findIndex((r) => r.id === "impex:479434"),
    );

    // 2. Impex-only store filter skips gamige and dazoge
    gamigeFetch.mockClear();
    dazogeFetch.mockClear();
    impexFetch.mockClear();
    const impexOnly = await agg.searchProducts({ q: "ნუროფენი", store: "იმპექსი" });
    expect(impexOnly.sourceStatus).toEqual({ gamige: "skipped", dazoge: "skipped", impex: "ok" });
    expect(gamigeFetch).not.toHaveBeenCalled();
    expect(dazogeFetch).not.toHaveBeenCalled();
    expect(impexFetch).toHaveBeenCalledTimes(1);

    // 3. Explicit grocery search skips Impex
    impexFetch.mockClear();
    const grocery = await agg.searchProducts({ q: "რძე", storeType: "grocery" });
    expect(grocery.sourceStatus.impex).toBe("skipped");
    expect(impexFetch).not.toHaveBeenCalled();

    // 4. Omitted storeType adaptive fallback: milk does NOT call Impex
    impexFetch.mockClear();
    const milkUntyped = await agg.searchProducts({ q: "რძე" });
    expect(milkUntyped.sourceStatus.impex).toBe("skipped");
    expect(impexFetch).not.toHaveBeenCalled();

    // 5. Omitted storeType adaptive fallback: medicine triggers Impex follow-up
    impexFetch.mockClear();
    const nurofenUntyped = await agg.searchProducts({ q: "ნუროფენი" });
    expect(nurofenUntyped.sourceStatus.impex).toBe("ok");
    expect(impexFetch).toHaveBeenCalledTimes(1);
    expect(nurofenUntyped.results.some((r) => r.id === "impex:479434")).toBe(true);
  });

  it("deduplicates internal Impex duplicates, filters OR-split noise on Co-Irda, and degrades gracefully on Impex error", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResp({
        results: [
          { id: "g-co", name: "კო-ირდა 300მგ 28 ტაბლეტი", prices: { Aversi: 15 }, storeType: "pharmacy" },
        ],
        total: 1,
        page: 1,
        limit: 200,
      }),
    );
    const dazogeFetch = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResp({ q: "კო-ირდა", page: 1, hasMore: false, items: [] }),
    );
    const impexNoiseFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        products: [
          { productId: 444966, name: "Co-Irda-კო-ირდა ტაბლეტი 300მგ/12.5მგ.N28", price: 15, discountedPrice: 14.7, inStock: true, quantityInPackage: 28 },
          { productId: 506862, name: "Co-Irda-კო-ირდა 300მგ+12.5მგ.ტაბლეტი N28", price: 15, discountedPrice: 13.8, inStock: true, quantityInPackage: 28 },
          { productId: 472748, name: "Co-Irda-კო-ირდა ტაბლეტი 150მგ/12.5მგ.N28", price: 13.99, discountedPrice: 13.99, inStock: true, quantityInPackage: 28 },
          { productId: 456365, name: "Co-Diovan-კო-დიოვანი ტაბლეტი 160მგ/12.5მგ.N28", price: 13.07, discountedPrice: 13.07, inStock: true, quantityInPackage: 28 },
          { productId: 506403, name: "Akuku - აკუკუ ნაკრები კონტეინერი", price: 26.8, discountedPrice: 16.08, inStock: true, quantityInPackage: 1 },
        ],
        totalCount: 1394,
        pageNumber: 1,
        pageSize: 60,
        totalPages: 24,
      }),
    );

    const agg = createThreeSourceAggregator(gamigeFetch, dazogeFetch, impexNoiseFetch);
    const res = await agg.searchProducts({ q: "კო-ირდა", storeType: "pharmacy", sort: "price_asc" });

    const impexIds = res.results.filter((r) => r.id.startsWith("impex:")).map((r) => r.id);
    // Keeps cheaper 300mg duplicate (506862 @ 13.80) + 150mg (472748), drops pricier duplicate (444966) and OR-noise
    expect(impexIds.sort()).toEqual(["impex:472748", "impex:506862"]);
    expect(res.pagination.hasMore).toBe(false);

    // Graceful degradation when Impex fails with 503
    const impexFailFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("Service Unavailable", { status: 503 }),
    );
    const degradedAgg = createThreeSourceAggregator(gamigeFetch, dazogeFetch, impexFailFetch);
    const degraded = await degradedAgg.searchProducts({ q: "კო-ირდა", storeType: "pharmacy" });
    expect(degraded.sourceStatus).toEqual({ gamige: "ok", dazoge: "ok", impex: "error" });
    expect(degraded.warnings.some((w) => w.includes("myimpex.ge"))).toBe(true);
    expect(degraded.results.length).toBeGreaterThan(0);
  });

  it("handles compareProductPrices('impex:...') and skips Impex in lookupBarcode", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(jsonResp({ product: null }));
    const dazogeFetch = vi.fn<typeof fetch>().mockResolvedValue(jsonResp({}, 404));
    const impexFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      if (String(input).endsWith("/Products/Get/444966")) {
        return jsonResp({
          productId: 444966,
          name: "Co-Irda-კო-ირდა ტაბლეტი 300მგ/12.5მგ.N28",
          price: 15.0,
          discountedPrice: 14.7,
          discountPercent: 2,
          inStock: true,
          categoryName: "კარდიოლოგია",
          quantityInPackage: 1, // tests that text .N28 wins over detail quantityInPackage: 1
        });
      }
      return jsonResp({ status: 404 }, 404);
    });

    const agg = createThreeSourceAggregator(gamigeFetch, dazogeFetch, impexFetch);

    const cmp = await agg.compareProductPrices("impex:444966");
    expect(cmp.sourceStatus).toEqual({ gamige: "skipped", dazoge: "skipped", impex: "ok" });
    expect(cmp.product.id).toBe("impex:444966");
    expect(cmp.product.url).toBe("https://myimpex.ge/product/444966");
    expect(cmp.unitPrice).toEqual({ price: 0.53, unit: "1tab", label: "0.53 ₾/ტაბ" });
    expect(cmp.stores[0]).toMatchObject({
      store: "იმპექსი",
      price: 14.7,
      oldPrice: 15,
      inStock: true,
      url: "https://myimpex.ge/product/444966",
      sources: ["impex"],
    });

    await expect(agg.compareProductPrices("impex:999999")).rejects.toThrow("was not found");

    const disabledAgg = createThreeSourceAggregator(gamigeFetch, dazogeFetch, null);
    await expect(disabledAgg.compareProductPrices("impex:444966")).rejects.toThrow("disabled");

    const barcode = await agg.lookupBarcode("4860051004237");
    expect(barcode.sourceStatus).toEqual({ gamige: "ok", dazoge: "ok", impex: "skipped" });
    expect(impexFetch).not.toHaveBeenCalledWith(expect.stringContaining("4860051004237"), expect.anything());
  });

  it("safely preserves distinct dosage forms, strengths, manufacturers, and 1-char variants in dedupeImpexInternalDuplicates", () => {
    const mk = (overrides: {
      productId: number;
      name: string;
      price: number;
      productForm?: string | null;
      brandName?: string | null;
      quantityInPackage?: number | null;
    }) => ({
      productId: overrides.productId,
      name: overrides.name,
      price: overrides.price,
      discountedPrice: overrides.price,
      discountPercent: 0,
      inStock: true,
      categoryName: null,
      brandName: overrides.brandName ?? null,
      partialUnit: false,
      quantityInPackage: overrides.quantityInPackage ?? null,
      productForm: overrides.productForm ?? null,
      imageUrl: null,
      generic: null,
      dispensingGroup: null,
      prescriptionRequired: null,
      country: null,
      isReferential: false,
      pharmacotherapeuticGroup: null,
      atcCode: null,
    });

    // Distinct dosage forms in name
    expect(
      dedupeImpexInternalDuplicates([
        mk({ productId: 1, name: "Drug X ტაბლეტი 200მგ N20", price: 5, quantityInPackage: 20 }),
        mk({ productId: 2, name: "Drug X კაფსულა 200მგ N20", price: 5, quantityInPackage: 20 }),
      ]).map((p) => p.productId),
    ).toEqual([1, 2]);

    // Distinct dosage forms in productForm when omitted from name
    expect(
      dedupeImpexInternalDuplicates([
        mk({ productId: 1, name: "Drug X 200მგ N20", price: 5, productForm: "ტაბლეტი", quantityInPackage: 20 }),
        mk({ productId: 2, name: "Drug X 200მგ N20", price: 4.5, productForm: "კაფსულა", quantityInPackage: 20 }),
      ]).map((p) => p.productId),
    ).toEqual([1, 2]);

    // Distinct strengths
    expect(
      dedupeImpexInternalDuplicates([
        mk({ productId: 1, name: "Ibuprofen ტაბლეტი 200მგ N20", price: 5, quantityInPackage: 20 }),
        mk({ productId: 2, name: "Ibuprofen ტაბლეტი 400მგ N20", price: 5, quantityInPackage: 20 }),
      ]).map((p) => p.productId),
    ).toEqual([1, 2]);
    expect(
      dedupeImpexInternalDuplicates([
        mk({ productId: 1, name: "Co-Irda ტაბლეტი 150მგ/12.5მგ N28", price: 14, quantityInPackage: 28 }),
        mk({ productId: 2, name: "Co-Irda ტაბლეტი 300მგ/12.5მგ N28", price: 14, quantityInPackage: 28 }),
      ]).map((p) => p.productId),
    ).toEqual([1, 2]);

    // Distinct manufacturers in name
    expect(
      dedupeImpexInternalDuplicates([
        mk({ productId: 1, name: "Ibuprofen Normon ტაბლეტი 400მგ N30", price: 7, quantityInPackage: 30 }),
        mk({ productId: 2, name: "Ibuprofen Denk ტაბლეტი 400მგ N30", price: 7, quantityInPackage: 30 }),
      ]).map((p) => p.productId),
    ).toEqual([1, 2]);

    // Distinct brandName values when omitted from name
    expect(
      dedupeImpexInternalDuplicates([
        mk({ productId: 1, name: "Ibuprofen ტაბლეტი 400მგ N30", price: 7, brandName: "Normon", quantityInPackage: 30 }),
        mk({ productId: 2, name: "Ibuprofen ტაბლეტი 400მგ N30", price: 6.5, brandName: "Denk", quantityInPackage: 30 }),
      ]).map((p) => p.productId),
    ).toEqual([1, 2]);

    // Branded vs unbranded when brand isn't in name
    expect(
      dedupeImpexInternalDuplicates([
        mk({ productId: 1, name: "Ibuprofen ტაბლეტი 400მგ N30", price: 7, brandName: "Normon", quantityInPackage: 30 }),
        mk({ productId: 2, name: "Ibuprofen ტაბლეტი 400მგ N30", price: 6.5, brandName: null, quantityInPackage: 30 }),
      ]).map((p) => p.productId),
    ).toEqual([1, 2]);

    // Single-character suffix variants
    expect(
      dedupeImpexInternalDuplicates([
        mk({ productId: 1, name: "Askophen L ტაბლეტი 200მგ N10", price: 2.5, quantityInPackage: 10 }),
        mk({ productId: 2, name: "Askophen P ტაბლეტი 200მგ N10", price: 2.4, quantityInPackage: 10 }),
      ]).map((p) => p.productId),
    ).toEqual([1, 2]);
    expect(
      dedupeImpexInternalDuplicates([
        mk({ productId: 1, name: "Vitamin B 100მგ N30", price: 8, quantityInPackage: 30 }),
        mk({ productId: 2, name: "Vitamin C 100მგ N30", price: 8, quantityInPackage: 30 }),
      ]).map((p) => p.productId),
    ).toEqual([1, 2]);

    // Genuine duplicate collapses to cheaper SKU even with generic vs specific productForm
    expect(
      dedupeImpexInternalDuplicates([
        mk({
          productId: 444966,
          name: "Co-Irda-კო-ირდა ტაბლეტი 300მგ/12.5მგ.N28",
          price: 14.7,
          productForm: "შეკვრა",
          quantityInPackage: 28,
        }),
        mk({
          productId: 506862,
          name: "Co-Irda-კო-ირდა 300მგ+12.5მგ.ტაბლეტი N28",
          price: 13.8,
          productForm: "ტაბლეტი",
          quantityInPackage: 28,
        }),
      ]).map((p) => p.productId),
    ).toEqual([506862]);
  });

  it("does not collapse Impex-only items or differing pharmacy dosage forms/strengths in collapseNearDuplicates", () => {
    const mkProduct = (
      id: string,
      name: string,
      source: "impex" | "gamige",
      store: string,
      price: number,
      unitPriceLabel: string,
    ) => ({
      id,
      name,
      size: null,
      category: null,
      storeType: "pharmacy",
      barcode: null,
      url: source === "impex" ? `https://myimpex.ge/product/${id}` : `https://gamige.com/p/${id}`,
      urls:
        source === "impex"
          ? { impex: `https://myimpex.ge/product/${id}` }
          : { gamige: `https://gamige.com/p/${id}` },
      sources: [source],
      image: null,
      priceTrend: null,
      cheapestStore: { store, price },
      highestPrice: { store, price },
      unitPrice: { price: price / 36, unit: "1tab" as const, label: unitPriceLabel },
      storeSpread: null,
      bestDiscount: null,
      prices: [
        {
          store,
          price,
          oldPrice: null,
          discountAmount: null,
          discountPercent: null,
          deltaFromCheapest: 0,
          unitPrice: { price: price / 36, unit: "1tab" as const, label: unitPriceLabel },
          sources: [source],
        },
      ],
    });

    // Impex-only items with long names differing only in dosage form or manufacturer
    const impexForms = collapseNearDuplicates([
      mkProduct("impex:1", "IBUM EXPRESS FORTE იბუმ ექსპრეს ფორტე ტაბლეტი 400მგ N36", "impex", "იმპექსი", 8.4, "0.23 ₾/ტაბ"),
      mkProduct("impex:2", "IBUM EXPRESS FORTE იბუმ ექსპრეს ფორტე კაფსულა 400მგ N36", "impex", "იმპექსი", 8.4, "0.23 ₾/ტაბ"),
    ]);
    expect(impexForms).toHaveLength(2);

    const impexManufacturers = collapseNearDuplicates([
      mkProduct("impex:3", "Paracetamol პარაცეტამოლი ტაბლეტი 500მგ N20", "impex", "იმპექსი", 2.0, "0.10 ₾/ტაბ"),
      mkProduct("impex:4", "Paracetamol პარაცეტამოლი Sopharma ტაბლეტი 500მგ N20", "impex", "იმპექსი", 2.0, "0.10 ₾/ტაბ"),
    ]);
    expect(impexManufacturers).toHaveLength(2);

    // Non-Impex (gamige) pharmacy items with distinct dosage forms or strengths
    const gamigeForms = collapseNearDuplicates([
      mkProduct("g:1", "იბუპროფენი დენკი ტაბლეტი 400მგ N36", "gamige", "ავერსი", 8.4, "0.23 ₾/ტაბ"),
      mkProduct("g:2", "იბუპროფენი დენკი კაფსულა 400მგ N36", "gamige", "ავერსი", 8.4, "0.23 ₾/ტაბ"),
    ]);
    expect(gamigeForms).toHaveLength(2);

    const gamigeStrengths = collapseNearDuplicates([
      mkProduct("g:3", "იბუპროფენი დენკი ტაბლეტი 200მგ N36", "gamige", "ავერსი", 8.4, "0.23 ₾/ტაბ"),
      mkProduct("g:4", "იბუპროფენი დენკი ტაბლეტი 400მგ N36", "gamige", "ავერსი", 8.4, "0.23 ₾/ტაბ"),
    ]);
    expect(gamigeStrengths).toHaveLength(2);
  });

  it("matches spot-checked Georgian generics (paracetamol, omeprazole, diclofenac) and rejects esomeprazole noise", () => {
    expect(
      scoreImpexProduct(
        { name: "Panadol-პანადოლი ტაბლეტი 500მგ N24", generic: "Paracetamol (Acetaminophen)" },
        ["პარაცეტამოლი"],
      ),
    ).toEqual({ score: 1, matchedAllTokens: true });

    expect(
      scoreImpexProduct(
        { name: "Omezee-ომეზი კაფსულა 20მგ N10", generic: "Omeprazole (Omeprazole)" },
        ["ომეპრაზოლი"],
      ),
    ).toEqual({ score: 1, matchedAllTokens: true });

    expect(
      scoreImpexProduct(
        {
          name: "Esomeprazole-40-ესომეპრაზოლი-40 ტაბლეტი 40მგ N28",
          generic: "Esomeprazole (Esomeprazole magnesium trihydrate)",
        },
        ["ომეპრაზოლი"],
      ),
    ).toEqual({ score: 0, matchedAllTokens: false });

    expect(
      scoreImpexProduct(
        {
          name: "TURKTIPSAN DIKLOFENAK-ტურქტიპსან დიკლოფენაკ ნატრიუმი ამპულა 75მგ/3მლ 3მლ N10",
          generic: "Diclofenac (Diclofenac Sodium)",
        },
        ["დიკლოფენაკი"],
      ),
    ).toEqual({ score: 1, matchedAllTokens: true });
  });

  it("attaches search-level and detail-level pharmacyMeta on Impex products and omits it when empty or non-Impex", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          {
            id: "g-ibu",
            name: "კო-ირდა 150მგ 28 ტაბ",
            prices: { Aversi: 9.99 },
            storeType: "pharmacy",
          },
        ],
        total: 1,
        page: 1,
        limit: 200,
      }),
    );
    const dazogeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ q: "კო-ირდა", page: 1, hasMore: false, items: [] }),
    );
    const impexFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/Products/Get/444966")) {
        return jsonResp({
          productId: 444966,
          name: "Co-Irda-კო-ირდა ტაბლეტი 300მგ/12.5მგ.N28",
          price: 15,
          discountedPrice: 14.7,
          inStock: true,
          isReferential: true,
          shortDescription: "ანგიოტენზინ II ანტაგონისტები, კომბინაციები",
          fullDescription: "<p>ათქ კოდი: C09DA04.</p>",
          productAttributes: [
            { attributeId: 1, value: "თურქეთი", attribute: { name: "ქვეყანა" } },
            { attributeId: 5, value: "Irbesartan", attribute: { name: "ჯენერიკი" } },
            { attributeId: 30, value: "II ჯგუფი", attribute: { name: "გაცემის ფორმა" } },
          ],
        });
      }
      return jsonResp({
        products: [
          {
            productId: 444966,
            name: "Co-Irda-კო-ირდა ტაბლეტი 300მგ/12.5მგ.N28",
            price: 15,
            discountedPrice: 14.7,
            inStock: true,
            isReferential: false,
            shortDescription: "should not appear in search",
            fullDescription: "<p>ათქ კოდი: C09DA04.</p>",
            productAttributes: [
              { attributeId: 1, value: "თურქეთი", attribute: { name: "ქვეყანა" } },
              { attributeId: 5, value: "Irbesartan", attribute: { name: "ჯენერიკი" } },
              { attributeId: 30, value: "II ჯგუფი", attribute: { name: "გაცემის ფორმა" } },
            ],
          },
          {
            productId: 444967,
            name: "Co-Irda Plain Cosmetic",
            price: 9.0,
            discountedPrice: 9.0,
            inStock: true,
            isReferential: false,
            productAttributes: [],
          },
        ],
        totalCount: 2,
        pageNumber: 1,
        pageSize: 60,
        totalPages: 1,
      });
    });

    const agg = createThreeSourceAggregator(gamigeFetch, dazogeFetch, impexFetch);

    const search = await agg.searchProducts({ q: "კო-ირდა", storeType: "pharmacy" });
    const withMeta = search.results.find((r) => r.id === "impex:444966")!;
    const withoutMeta = search.results.find((r) => r.id === "impex:444967")!;
    const gamigeItem = search.results.find((r) => r.id === "g-ibu")!;

    expect(withMeta.pharmacyMeta).toEqual({
      generic: "Irbesartan",
      dispensingGroup: "II ჯგუფი",
      prescriptionRequired: true,
      country: "თურქეთი",
    });
    expect("isReferential" in withMeta.pharmacyMeta!).toBe(false);
    expect("pharmacotherapeuticGroup" in withMeta.pharmacyMeta!).toBe(false);
    expect("atcCode" in withMeta.pharmacyMeta!).toBe(false);
    expect("pharmacyMeta" in withoutMeta).toBe(false);
    expect("pharmacyMeta" in gamigeItem).toBe(false);

    const cmp = await agg.compareProductPrices("impex:444966");
    expect(cmp.product.pharmacyMeta).toEqual({
      generic: "Irbesartan",
      dispensingGroup: "II ჯგუფი",
      prescriptionRequired: true,
      country: "თურქეთი",
      isReferential: true,
      pharmacotherapeuticGroup: "ანგიოტენზინ II ანტაგონისტები, კომბინაციები",
      atcCode: "C09DA04",
    });

    // Safe handling of legacy Phase 1 cached ImpexProductDto lacking new optional properties
    const legacyAgg = createThreeSourceAggregator(
      gamigeFetch,
      dazogeFetch,
      vi.fn<typeof fetch>(),
    );
    const legacyClient = (legacyAgg as unknown as { impexClient: ImpexApiClient }).impexClient;
    vi.spyOn(legacyClient, "getProduct").mockResolvedValueOnce({
      productId: 123,
      name: "Legacy Drug",
      price: 5,
      discountedPrice: 5,
      discountPercent: 0,
      inStock: true,
      categoryName: null,
      brandName: null,
      partialUnit: false,
      quantityInPackage: null,
      productForm: null,
      imageUrl: null,
      generic: "Ibuprofen",
    } as unknown as Awaited<ReturnType<ImpexApiClient["getProduct"]>>);
    const legacyCmp = await legacyAgg.compareProductPrices("impex:123");
    expect(legacyCmp.product.pharmacyMeta).toEqual({ generic: "Ibuprofen" });
  });

  it("normalizes storeType aliases in searchProducts and emits conditional capability hints", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      const q = url.searchParams.get("q") ?? "";
      if (q === "რძე") {
        return jsonResp({
          results: [
            { id: "m1", name: "რძე 1ლ", prices: { Carrefour: 4.5 }, storeType: "grocery" },
            { id: "m2", name: "რძე 2ლ", prices: { SPAR: 8.2 }, storeType: "grocery" },
            { id: "m3", name: "რძე 500მლ", prices: { Goodwill: 2.8 }, storeType: "grocery" },
          ],
          total: 3,
          page: 1,
          limit: 100,
        });
      }
      return jsonResp({
        results: [
          { id: "p1", name: `${q} წამალი 1`, prices: { Aversi: 9.0 }, storeType: "pharmacy" },
          { id: "p2", name: `${q} წამალი 2`, prices: { PSP: 10.0 }, storeType: "pharmacy" },
          { id: "p3", name: `${q} წამალი 3`, prices: { GPC: 11.0 }, storeType: "pharmacy" },
        ],
        total: 3,
        page: 1,
        limit: 100,
      });
    });
    const dazogeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ q: "", page: 1, hasMore: false, items: [] }),
    );
    const impexFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/Products/Get/100")) {
        return jsonResp({
          productId: 100,
          name: "OTC Drug 200mg.N20",
          price: 5.5,
          discountedPrice: 5.5,
          inStock: true,
          productAttributes: [
            { attributeId: 30, value: "III ჯგუფი", attribute: { name: "გაცემის ფორმა" } },
          ],
        });
      }
      if (url.includes("/Products/Get/200")) {
        return jsonResp({
          productId: 200,
          name: "Rx Drug 300mg.N28",
          price: 14.0,
          discountedPrice: 14.0,
          inStock: true,
          productAttributes: [
            { attributeId: 30, value: "II ჯგუფი", attribute: { name: "გაცემის ფორმა" } },
          ],
        });
      }
      if (String(init?.body ?? "").includes("otc-only")) {
        return jsonResp({
          products: [
            {
              productId: 100,
              name: "otc-only 200mg.N20",
              price: 5.5,
              discountedPrice: 5.5,
              inStock: true,
              productAttributes: [
                { attributeId: 30, value: "III ჯგუფი", attribute: { name: "გაცემის ფორმა" } },
              ],
            },
          ],
          totalCount: 1,
          pageNumber: 1,
          pageSize: 60,
          totalPages: 1,
        });
      }
      return jsonResp({
        products: [
          {
            productId: 200,
            name: "rx-drug 300mg.N28",
            price: 14.0,
            discountedPrice: 14.0,
            inStock: true,
            productAttributes: [
              { attributeId: 30, value: "II ჯგუფი", attribute: { name: "გაცემის ფორმა" } },
            ],
          },
          {
            productId: 201,
            name: "rx-drug extra 150mg.N28",
            price: 11.0,
            discountedPrice: 11.0,
            inStock: true,
            productAttributes: [
              { attributeId: 30, value: "II ჯგუფი", attribute: { name: "გაცემის ფორმა" } },
            ],
          },
        ],
        totalCount: 2,
        pageNumber: 1,
        pageSize: 60,
        totalPages: 1,
      });
    });

    const agg = createThreeSourceAggregator(gamigeFetch, dazogeFetch, impexFetch);

    // 1. Groceries alias -> normalized to grocery, impex skipped, zero hints
    const groceryRes = await agg.searchProducts({ q: "რძე", storeType: "Groceries" });
    expect(groceryRes.filters.storeType).toBe("grocery");
    expect(groceryRes.sourceStatus.impex).toBe("skipped");
    expect(groceryRes.hints).toEqual([]);

    // 2. Pharmacies alias -> normalized to pharmacy, eager Impex, OTC emits live stock hint only
    const otcRes = await agg.searchProducts({ q: "otc-only", storeType: "Pharmacies" });
    expect(otcRes.filters.storeType).toBe("pharmacy");
    expect(otcRes.sourceStatus.impex).toBe("ok");
    expect(otcRes.hints).toHaveLength(1);
    expect(otcRes.hints[0]).toContain("Live branch stock:");
    expect(otcRes.hints[0]).toContain("impex:<id>");
    expect(otcRes.hints.some((h) => h.includes("Prescription notice:"))).toBe(false);

    // 3. Multiple Rx items -> emits prescription + live stock hint once each at response level
    const rxRes = await agg.searchProducts({ q: "rx-drug", storeType: "pharmacy" });
    expect(rxRes.hints).toHaveLength(2);
    expect(rxRes.hints.filter((h) => h.includes("Prescription notice:"))).toHaveLength(1);
    expect(rxRes.hints.filter((h) => h.includes("Live branch stock:"))).toHaveLength(1);

    // 4. compareProductPrices: OTC -> live stock hint only; Rx -> both hints
    const otcCmp = await agg.compareProductPrices("impex:100");
    expect(otcCmp.hints).toHaveLength(1);
    expect(otcCmp.hints?.[0]).toContain("product_id='impex:100'");

    const rxCmp = await agg.compareProductPrices("impex:200");
    expect(rxCmp.hints).toHaveLength(2);
    expect(rxCmp.hints?.some((h) => h.includes("Prescription notice:"))).toBe(true);
    expect(rxCmp.hints?.some((h) => h.includes("product_id='impex:200'"))).toBe(true);
  });
});
