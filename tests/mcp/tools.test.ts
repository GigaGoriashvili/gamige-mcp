import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoopCacheStore } from "../../src/cache/cache-store.js";
import { DazogeApiClient } from "../../src/client/dazoge-client.js";
import { GamigeApiClient } from "../../src/client/gamige-client.js";
import { ImpexApiClient } from "../../src/client/impex-client.js";
import { createGamigeMcpServer } from "../../src/mcp/server.js";

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function parseToolJson(result: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  const content = result.content as Array<{ type: string; text?: string }>;
  const first = content[0];
  if (!first || first.type !== "text" || !first.text) {
    throw new Error("Expected text content from MCP tool");
  }
  return JSON.parse(first.text) as Record<string, unknown>;
}

describe("Gamige MCP tools (InMemoryTransport)", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  async function setup(
    fetchImpl: typeof fetch,
    dazogeFetch?: typeof fetch,
    impexFetch?: typeof fetch,
  ) {
    const apiClient = new GamigeApiClient({
      cache: new NoopCacheStore(),
      fetchFn: fetchImpl,
      sleepFn: async () => {},
      fuelWarmupMaxRetries: 2,
      fuelWarmupRetryDelayMs: 0,
    });
    const dazogeClient = dazogeFetch
      ? new DazogeApiClient({
          cache: new NoopCacheStore(),
          fetchFn: dazogeFetch,
          sleepFn: async () => {},
        })
      : null;
    const impexClient = impexFetch
      ? new ImpexApiClient({
          cache: new NoopCacheStore(),
          fetchFn: impexFetch,
        })
      : null;
    const mcpServer = createGamigeMcpServer(apiClient, {
      dazogeClient,
      impexClient,
    });
    const mcpClient = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([
      mcpServer.connect(serverTransport),
      mcpClient.connect(clientTransport),
    ]);

    cleanups.push(async () => {
      await mcpClient.close();
      await mcpServer.close();
    });

    return { mcpClient, apiClient, dazogeClient, impexClient };
  }

  it("lists all 10 tools with source-agnostic descriptions and enum-free list_stores filters", async () => {
    const { mcpClient } = await setup(vi.fn<typeof fetch>());
    const { tools } = await mcpClient.listTools();

    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "compare_product_prices",
      "find_nearest_branches",
      "get_categories",
      "get_fuel_prices",
      "get_mobile_tariffs",
      "get_product_nutrition",
      "get_top_discounts",
      "list_stores",
      "lookup_barcode",
      "search_products",
    ]);

    for (const tool of tools) {
      expect(tool.description).not.toMatch(/gamige\.com|dazoge\.info|myimpex\.ge/i);
    }

    const searchTool = tools.find((t) => t.name === "search_products");
    expect(searchTool?.description).toContain("get_categories");
    expect(searchTool?.description).toContain("list_stores");
    expect(searchTool?.description).toContain("grocery");

    const listStoresTool = tools.find((t) => t.name === "list_stores");
    const listStoresProps = listStoresTool?.inputSchema?.properties as Record<
      string,
      Record<string, unknown>
    >;
    expect(listStoresProps?.sector?.type).toBe("string");
    expect(listStoresProps?.sector?.enum).toBeUndefined();
    expect(listStoresProps?.source?.type).toBe("string");
    expect(listStoresProps?.source?.enum).toBeUndefined();

    for (const coverageNoted of [
      "get_top_discounts",
      "get_categories",
      "get_product_nutrition",
      "get_fuel_prices",
      "get_mobile_tariffs",
      "find_nearest_branches",
    ]) {
      const tool = tools.find((t) => t.name === coverageNoted);
      expect(tool?.description).toContain("coverageNote");
    }
  });

  it("handles list_stores filtering by sector and source", async () => {
    const { mcpClient } = await setup(vi.fn<typeof fetch>());
    const res = parseToolJson(
      await mcpClient.callTool({
        name: "list_stores",
        arguments: { sector: "alcohol" },
      }),
    );
    expect(res.count).toBe(2);
    const stores = res.stores as Array<{ canonicalName: string }>;
    expect(stores.map((s) => s.canonicalName)).toEqual([
      "ალკორიუმი",
      "8000 მოსავალი",
    ]);
  });

  it("handles search_products with sorted prices, cheapest store, and discounts", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          {
            id: "11338644",
            name: "ETA Milk Frother",
            size: "",
            category: "სხვა",
            prices: { EE: 39.99, Kontakt: 29.99 },
            oldPrices: { Kontakt: 49.99 },
            slug: "eta-milk-frother-11338644",
            storeType: "electronics",
          },
        ],
        total: 1,
        page: 1,
        limit: 10,
      }),
    );

    const { mcpClient } = await setup(fetchMock);
    const res = await mcpClient.callTool({
      name: "search_products",
      arguments: { q: "milk", store_type: "electronics", sort: "price_asc", limit: 10 },
    });

    expect(res.isError).not.toBe(true);
    const data = parseToolJson(res);
    const results = data.results as Array<Record<string, unknown>>;
    expect(results).toHaveLength(1);
    expect(results[0]?.cheapestStore).toEqual({ store: "Kontakt", price: 29.99 });
    expect(results[0]?.url).toBe("https://gamige.com/p/eta-milk-frother-11338644");
    expect(results[0]?.sources).toEqual(["gamige"]);
  });

  it("handles compare_product_prices with URLs and tolerates /urls 404", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/compare/7541")) {
        return jsonResp({
          product: {
            id: "7541",
            name: "BASSO Olive Oil 500ml",
            prices: { Agrohub: 12.95, Goodwill: 26.25 },
            oldPrices: { Agrohub: 21.95 },
            slug: "basso-7541",
            storeType: "grocery",
          },
          bestPrice: { store: "Agrohub", price: 12.95 },
          stores: [
            { store: "Agrohub", price: 12.95, delta: 0, inStock: true, oldPrice: 21.95 },
            { store: "Goodwill", price: 26.25, delta: 13.3, inStock: true, oldPrice: null },
          ],
        });
      }
      if (url.includes("/api/product/7541/urls")) {
        return jsonResp({
          urls: [{ store: "Goodwill", url: "https://goodwill.ge/ka/products/8419", price: 26.25, trade_in_price: null }],
        });
      }
      if (url.includes("/api/compare/999")) {
        return jsonResp({
          product: { id: "999", name: "Item Without URLs", prices: { SPAR: 5 }, storeType: "grocery" },
          bestPrice: { store: "SPAR", price: 5 },
          stores: [{ store: "SPAR", price: 5, delta: 0, inStock: true, oldPrice: null }],
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const { mcpClient } = await setup(fetchMock);

    const res1 = await mcpClient.callTool({
      name: "compare_product_prices",
      arguments: { product_id: "7541" },
    });
    const data1 = parseToolJson(res1);
    expect(data1.unitPrice).toBe("25.90 ₾/1ლ");
    expect("image" in (data1.product as Record<string, unknown>)).toBe(false);
    expect("priceTrend" in (data1.product as Record<string, unknown>)).toBe(false);
    const stores1 = data1.stores as Array<Record<string, unknown>>;
    expect(stores1[0]).toMatchObject({
      store: "აგროჰაბი",
      price: 12.95,
      oldPrice: 21.95,
      inStock: true,
      unitPrice: "25.90 ₾/1ლ",
      sources: ["gamige"],
    });
    expect("url" in stores1[0]!).toBe(false);
    expect("tradeInPrice" in stores1[0]!).toBe(false);
    expect(stores1[1]).toMatchObject({
      store: "გუდვილი",
      price: 26.25,
      url: "https://goodwill.ge/ka/products/8419",
      unitPrice: "52.50 ₾/1ლ",
    });
    expect("oldPrice" in stores1[1]!).toBe(false);
    expect("discountAmount" in stores1[1]!).toBe(false);
    expect("discountPercent" in stores1[1]!).toBe(false);

    const res2 = await mcpClient.callTool({
      name: "compare_product_prices",
      arguments: { product_id: "999" },
    });
    expect(res2.isError).not.toBe(true);
    const data2 = parseToolJson(res2);
    const store2 = (data2.stores as Array<Record<string, unknown>>)[0]!;
    expect("url" in store2).toBe(false);
    expect("priceSpread" in data2).toBe(false);
    expect("priceConflicts" in data2).toBe(false);
  });

  it("handles lookup_barcode (not found, unified found payload with nutrition + name fallback, and compare failure fallback)", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/search/barcode/0000")) {
        return jsonResp({ product: null });
      }
      if (url.includes("/api/search/barcode/8004123002752")) {
        return jsonResp({
          product: {
            id: "7541",
            name: "BASSO Olive Oil 500ml",
            size: "500ml",
            prices: { Agrohub: 12.95, Carrefour: 19.95 },
            oldPrices: { Agrohub: 21.95 },
            barcode: "8004123002752",
            slug: "basso-7541",
            storeType: "grocery",
          },
        });
      }
      if (url.includes("/api/compare/7541")) {
        return jsonResp({
          product: {
            id: "7541",
            name: "BASSO Olive Oil 500ml",
            size: "500ml",
            prices: { Agrohub: 12.95, Carrefour: 19.95 },
            oldPrices: { Agrohub: 21.95 },
            barcode: "8004123002752",
          },
          bestPrice: { store: "Agrohub", price: 12.95 },
          stores: [
            { store: "Agrohub", price: 12.95, delta: 0, inStock: true, oldPrice: 21.95 },
            { store: "Carrefour", price: 19.95, delta: 7, inStock: false, oldPrice: null },
          ],
        });
      }
      if (url.includes("/api/product/7541/urls")) {
        return jsonResp({
          urls: [{ store: "Agrohub", url: "https://agrohub.ge/basso", price: 12.95 }],
        });
      }
      if (url.includes("/api/search/barcode/4860000001111")) {
        return jsonResp({
          product: {
            id: "8888",
            name: "Fallback Milk 1L",
            size: "1L",
            prices: { SPAR: 4.5, Goodwill: 5.5 },
            oldPrices: { SPAR: 6.0 },
            barcode: "4860000001111",
            slug: "fallback-milk",
            storeType: "grocery",
          },
        });
      }
      if (url.includes("/api/compare/8888")) {
        return new Response("Internal Error", { status: 500 });
      }
      if (url.includes("/api/analysis/product/8004123002752")) {
        return new Response("Not found", { status: 404 });
      }
      if (url.includes("/api/analysis/by-name/")) {
        return jsonResp({
          found: true,
          name: "BASSO Olive Oil 500ml",
          nutrition: { calories: 824, fat: 91.6 },
          nutriscore: "b",
          yukaScore: 70,
          nameBasedAnalysis: true,
        });
      }
      return new Response("Not found", { status: 404 });
    });

    const { mcpClient } = await setup(fetchMock);

    const missing = parseToolJson(
      await mcpClient.callTool({ name: "lookup_barcode", arguments: { barcode: "0000" } }),
    );
    expect(missing.found).toBe(false);
    expect(missing.product).toBeNull();
    expect("comparison" in missing).toBe(false);
    expect("nutrition" in missing).toBe(false);
    expect(missing.hints).toEqual([
      "Barcode not found in tracked chains; try searching by product name or briefly offer to search the web.",
    ]);

    const found = parseToolJson(
      await mcpClient.callTool({
        name: "lookup_barcode",
        arguments: { barcode: "8004123002752", include_nutrition: true },
      }),
    );
    expect(found.found).toBe(true);
    expect("hints" in found).toBe(false);
    expect("comparison" in found).toBe(false);
    expect("prices" in (found.product as Record<string, unknown>)).toBe(false);
    expect(found.bestDiscount).toEqual({
      store: "აგროჰაბი",
      price: 12.95,
      oldPrice: 21.95,
      discountAmount: 9,
      discountPercent: 41,
    });
    expect(found.unitPrice).toBe("25.90 ₾/1ლ");
    const foundStores = found.stores as Array<Record<string, unknown>>;
    expect(foundStores[0]).toMatchObject({
      store: "აგროჰაბი",
      price: 12.95,
      inStock: true,
      url: "https://agrohub.ge/basso",
    });
    expect(foundStores[1]).toMatchObject({
      store: "კარფური",
      price: 19.95,
      inStock: false,
    });
    expect((found.nutrition as Record<string, unknown>).found).toBe(true);
    expect((found.nutrition as Record<string, unknown>).source).toBe("name");

    // Fallback when gamige compare fails: still returns unified payload from product.prices
    const fallback = parseToolJson(
      await mcpClient.callTool({
        name: "lookup_barcode",
        arguments: { barcode: "4860000001111" },
      }),
    );
    expect(fallback.found).toBe(true);
    expect("comparison" in fallback).toBe(false);
    expect("nutrition" in fallback).toBe(false);
    expect(fallback.bestPrice).toEqual({ store: "სპარი", price: 4.5 });
    expect(fallback.bestDiscount).toMatchObject({ store: "სპარი", oldPrice: 6 });
    expect((fallback.stores as Array<Record<string, unknown>>).map((s) => s.store)).toEqual([
      "სპარი",
      "გუდვილი",
    ]);
    expect(Array.isArray(fallback.warnings)).toBe(true);
  });

  it("handles get_top_discounts and get_categories", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/search/top-savings")) {
        return jsonResp({
          results: [
            {
              id: "1",
              name: "Olive Oil 500ml",
              size: "500ml",
              prices: { Agrohub: 12.95, Goodwill: 26.25 },
              oldPrices: { Agrohub: 21.95 },
              slug: "oil-1",
              image: "https://example.com/oil.jpg",
              priceTrend: "down",
            },
            {
              id: "2",
              name: "Butter",
              prices: { Carrefour: 8.99, Agrohub: 16.95 },
              oldPrices: { Carrefour: 15.95 },
              slug: "butter-2",
            },
          ],
        });
      }
      if (url.includes("/api/search/category-counts")) {
        return jsonResp({
          counts: { ყველა: 500, ტელეფონები: 200, ლეპტოპები: 100 },
        });
      }
      return new Response("Not found", { status: 404 });
    });

    const { mcpClient } = await setup(fetchMock);

    const discounts = parseToolJson(
      await mcpClient.callTool({ name: "get_top_discounts", arguments: { limit: 1 } }),
    );
    expect(discounts.count).toBe(1);
    expect(discounts.source).toBe("gamige");
    expect(String(discounts.coverageNote)).toContain("gamige.com");
    const firstDiscount = (discounts.results as Array<Record<string, unknown>>)[0]!;
    expect("image" in firstDiscount).toBe(false);
    expect("urls" in firstDiscount).toBe(false);
    expect("priceTrend" in firstDiscount).toBe(false);
    expect("highestPrice" in firstDiscount).toBe(false);
    expect(firstDiscount.unitPrice).toBe("25.90 ₾/1ლ");
    expect(firstDiscount.bestDiscount).toEqual({
      store: "აგროჰაბი",
      price: 12.95,
      oldPrice: 21.95,
      discountPercent: 41,
    });
    expect(firstDiscount.storeSpread).toEqual({ amount: 13.3, percent: 50.67 });
    const firstDiscountPrices = firstDiscount.prices as Array<Record<string, unknown>>;
    expect("oldPrice" in firstDiscountPrices[1]!).toBe(false);

    const cats = parseToolJson(
      await mcpClient.callTool({
        name: "get_categories",
        arguments: { store_type: "electronics" },
      }),
    );
    expect(cats.totalProducts).toBe(500);
    expect(cats.source).toBe("gamige");
    expect(String(cats.coverageNote)).toContain("gamige.com");
    expect((cats.categories as Array<Record<string, unknown>>)[0]?.key).toBe("ტელეფონები");
  });

  it("handles get_product_nutrition fallback, 403 null response, and missing args error", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/analysis/product/123")) {
        return new Response("Forbidden", { status: 403 });
      }
      if (url.includes("/api/analysis/by-name/President")) {
        return jsonResp({
          found: true,
          name: "President",
          nutrition: {},
          aiAnalysis: "Butter analysis",
          nameBasedAnalysis: true,
        });
      }
      return new Response("Unauthorized", { status: 401 });
    });

    const { mcpClient } = await setup(fetchMock);

    const missingArgs = await mcpClient.callTool({
      name: "get_product_nutrition",
      arguments: {},
    });
    expect(missingArgs.isError).toBe(true);

    const fallbackOk = parseToolJson(
      await mcpClient.callTool({
        name: "get_product_nutrition",
        arguments: { barcode: "123", name: "President" },
      }),
    );
    expect(fallbackOk.found).toBe(true);
    expect(fallbackOk.source).toBe("name");
    expect(fallbackOk.sourcePlatform).toBe("gamige");
    expect(String(fallbackOk.coverageNote)).toContain("gamige.com");
    expect(fallbackOk.nutrition).toBeNull();

    const forbidden = await mcpClient.callTool({
      name: "get_product_nutrition",
      arguments: { barcode: "123" },
    });
    expect(forbidden.isError).not.toBe(true);
    const forbiddenData = parseToolJson(forbidden);
    expect(forbiddenData.found).toBe(false);
    expect(forbiddenData.nutrition).toBeNull();
    expect(forbiddenData.ingredients).toBeNull();
  });

  it("handles get_fuel_prices, get_mobile_tariffs, and find_nearest_branches", async () => {
    let fuelCalls = 0;
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/fuel")) {
        fuelCalls += 1;
        if (fuelCalls === 1) {
          return jsonResp({ warming_up: true, prices: [] });
        }
        return jsonResp({
          warming_up: false,
          cached_at: "2026-12-16T14:48:44.839Z",
          stale: false,
          prices: [
            { company: "Wissol", fuel_type: "პრემიუმი", grade: "RON 95", price: 4.19, original_name: "ეკო პრემიუმი" },
            { company: "Portal", fuel_type: "პრემიუმი", grade: "RON 96", price: 3.94, original_name: "PREMIUM" },
          ],
        });
      }
      if (url.includes("/api/mobile-operators")) {
        return jsonResp({
          generated_for: "2026-06-17",
          operators: ["Magti", "Silknet", "Cellfie"],
          cards: [
            {
              category: "ინტერნეტი",
              title: "4-7GB · 30 დღე",
              validity: 30,
              n: 2,
              ops: [
                { operator: "Silknet", name: "5,000 MB", price: 7, spec: "5GB", best: true },
                { operator: "Magti", name: "5 000 MB", price: 12, spec: "5GB", best: false },
              ],
            },
          ],
        });
      }
      if (url.includes("/api/stores/branches")) {
        expect(url).toContain("kind=fuel");
        return jsonResp({
          branches: [
            {
              store: "Wissol",
              name: "Wissol",
              lat: 41.6989,
              lng: 44.8087,
              address: "ხეთაგუროვის N40",
              kind: "fuel",
              fuels: [],
              distanceKm: 2.35,
            },
          ],
        });
      }
      return new Response("Not found", { status: 404 });
    });

    const { mcpClient } = await setup(fetchMock);

    const fuel = parseToolJson(
      await mcpClient.callTool({ name: "get_fuel_prices", arguments: { fuel_type: "პრემიუმი" } }),
    );
    expect(fuel.count).toBe(2);
    expect(fuel.source).toBe("gamige");
    expect(String(fuel.coverageNote)).toContain("gamige.com");
    expect((fuel.cheapest as Record<string, unknown>).company).toBe("Portal");

    const mobile = parseToolJson(
      await mcpClient.callTool({ name: "get_mobile_tariffs", arguments: { operator: "Silknet" } }),
    );
    expect(mobile.count).toBe(1);
    expect(mobile.source).toBe("gamige");
    expect(String(mobile.coverageNote)).toContain("gamige.com");

    const branches = parseToolJson(
      await mcpClient.callTool({
        name: "find_nearest_branches",
        arguments: { lat: 41.7151, lng: 44.8271, kind: "fuel", limit: 5 },
      }),
    );
    expect(branches.count).toBe(1);
    expect(branches.source).toBe("gamige");
    expect(String(branches.coverageNote)).toContain("gamige.com");
    expect((branches.branches as Array<Record<string, unknown>>)[0]?.store).toBe("Wissol");
  });

  it("translates Georgian store filter in find_nearest_branches to gamige store name", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        branches: [
          {
            store: "2 Nabiji",
            name: "2 Nabiji Saburtalo",
            lat: 41.72,
            lng: 44.75,
            address: "Pekini 10",
            distanceKm: 0.4,
          },
        ],
      }),
    );

    const { mcpClient } = await setup(fetchMock);
    const res = parseToolJson(
      await mcpClient.callTool({
        name: "find_nearest_branches",
        arguments: { lat: 41.72, lng: 44.75, store: "ორი ნაბიჯი" },
      }),
    );

    expect(String(fetchMock.mock.calls[0]![0])).toContain("store=2+Nabiji");
    expect((res.branches as Array<Record<string, unknown>>)[0]?.store).toBe("ორი ნაბიჯი");
  });

  it("aggregates search_products, compare_product_prices, and lookup_barcode with dazogeClient", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          {
            id: "101",
            name: "სანტე რძე 3.2% 1ლ",
            barcode: "4860051003018",
            prices: { Carrefour: 5.8 },
            slug: "sante-milk",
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
        ],
      }),
    );

    const { mcpClient } = await setup(gamigeFetch, dazogeFetch);
    const res = parseToolJson(
      await mcpClient.callTool({
        name: "search_products",
        arguments: { q: "რძე" },
      }),
    );
    expect(res.sources).toEqual(["gamige", "dazoge"]);
    const results = res.results as Array<Record<string, unknown>>;
    expect(results[0]?.sources).toEqual(["gamige", "dazoge"]);
    expect(results[0]?.cheapestStore).toEqual({ store: "გვირილა", price: 5.39 });
  });

  it("supports sort='unit_price_asc', updated tool description, and category hints via MCP", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          {
            id: "10",
            name: "რძე 0.5ლ",
            prices: { Agrohub: 2.6 },
            slug: "milk-half",
            storeType: "grocery",
          },
          {
            id: "11",
            name: "რძე 2,2% 1ლ",
            prices: { "2 Nabiji": 2.75 },
            slug: "milk-1l",
            storeType: "grocery",
          },
        ],
        total: 2,
        page: 1,
        limit: 100,
      }),
    );
    const dazogeFetch = vi.fn<typeof fetch>();

    const { mcpClient } = await setup(gamigeFetch, dazogeFetch);
    const { tools } = await mcpClient.listTools();
    const searchTool = tools.find((t) => t.name === "search_products");
    expect(searchTool?.description).toContain("unit_price_asc");
    expect(searchTool?.description).toContain("per-item store prices sorted ascending in GEL");

    const res = parseToolJson(
      await mcpClient.callTool({
        name: "search_products",
        arguments: {
          q: "რძე",
          store_type: "grocery",
          category: "dairy",
          sort: "unit_price_asc",
        },
      }),
    );
    const results = res.results as Array<Record<string, unknown>>;
    expect(results.map((r) => r.id)).toEqual(["11", "10"]);
    expect(Array.isArray(res.hints)).toBe(true);
    expect((res.hints as string[]).some((h) => h.includes("dazoge.info"))).toBe(true);
    expect(res.warnings).toBeUndefined();
  });

  it("returns minified compact payload with cheapestByStore, exclude, alt_queries, and limit default 60/max 100", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      const q = url.searchParams.get("q") ?? "";
      if (q === "შვრიის ფანტელი") {
        return jsonResp({
          results: [
            {
              id: "cookie-1",
              name: "შვრიის ორცხობილა 200გ",
              prices: { Carrefour: 1.99 },
              image: "https://example.com/cookie.jpg",
              slug: "cookie-1",
              storeType: "grocery",
            },
            {
              id: "oat-1",
              name: "შვრიის ფანტელი 500გ",
              prices: { "2 Nabiji": 2.9, SPAR: 3.1 },
              image: "https://example.com/oat.jpg",
              slug: "oat-1",
              storeType: "grocery",
            },
          ],
          total: 2,
          page: 1,
          limit: 200,
        });
      }
      if (q === "ჰერკულესი") {
        return jsonResp({
          results: [
            {
              id: "herk-1",
              name: "ჰერკულესი ბრუგენი 1კგ",
              prices: { Magniti: 4.5 },
              slug: "herk-1",
              storeType: "grocery",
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
      jsonResp({
        q: "შვრიის ფანტელი",
        page: 1,
        hasMore: false,
        items: [
          {
            name: "შვრიის ფანტელი ლიბრე 400გ",
            price: 199,
            storeCount: 4,
            store: { name: "ლიბრე" },
            href: "/product/libre_123/oats",
            image_url: "https://example.com/libre-oat.jpg",
          },
        ],
      }),
    );

    const { mcpClient } = await setup(gamigeFetch, dazogeFetch);
    const { tools } = await mcpClient.listTools();
    const searchTool = tools.find((t) => t.name === "search_products");
    const limitSchema = (searchTool?.inputSchema?.properties as Record<string, Record<string, unknown>>)?.limit;
    expect(limitSchema?.default).toBe(60);
    expect(limitSchema?.maximum).toBe(100);

    const rawRes = await mcpClient.callTool({
      name: "search_products",
      arguments: {
        q: "შვრიის ფანტელი",
        alt_queries: ["ჰერკულესი"],
        exclude: ["ორცხობილ"],
        store_type: "grocery",
        sort: "unit_price_asc",
      },
    });
    const rawText = ((rawRes.content as Array<{ type: string; text?: string }>)[0]?.text) ?? "";
    expect(rawText).not.toContain("\n"); // minified JSON

    const data = JSON.parse(rawText) as Record<string, unknown>;
    expect(data.excludedCount).toBe(1);
    const results = data.results as Array<Record<string, unknown>>;
    expect(results.map((r) => r.id)).toEqual(["herk-1", "dazoge:libre_123", "oat-1"]);
    expect(results[1]?.storeCount).toBe(4);
    expect(results[1]?.image).toBeUndefined();
    expect(results[1]?.unitPrice).toBe("0.50 ₾/100გრ");
    expect((data.cheapestByStore as Array<Record<string, unknown>>).map((c) => c.store)).toEqual([
      "მაგნიტი",
      "ლიბრე",
      "ორი ნაბიჯი",
      "სპარი",
    ]);
  });

  it("supports list_stores(source='impex'), Impex pharmacy search, and compare_product_prices('impex:...')", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          { id: "g1", name: "იბუპროფენი 200მგ 50 ტაბლეტი", prices: { Aversi: 3.99 }, storeType: "pharmacy" },
        ],
        total: 1,
        page: 1,
        limit: 200,
      }),
    );
    const dazogeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ q: "იბუპროფენი", page: 1, hasMore: false, items: [] }),
    );
    const impexFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      if (String(input).includes("/Products/Get/444966")) {
        return jsonResp({
          productId: 444966,
          name: "Co-Irda-კო-ირდა ტაბლეტი 300მგ/12.5მგ.N28",
          price: 15,
          discountedPrice: 14.7,
          discountPercent: 2,
          inStock: true,
          quantityInPackage: 28,
        });
      }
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
          },
        ],
        totalCount: 1,
        pageNumber: 1,
        pageSize: 60,
        totalPages: 1,
      });
    });

    const { mcpClient } = await setup(gamigeFetch, dazogeFetch, impexFetch);

    const impexStores = parseToolJson(
      await mcpClient.callTool({
        name: "list_stores",
        arguments: { source: "impex" },
      }),
    );
    expect(impexStores.count).toBe(1);
    expect((impexStores.stores as Array<{ canonicalName: string }>)[0]?.canonicalName).toBe(
      "იმპექსი",
    );

    const search = parseToolJson(
      await mcpClient.callTool({
        name: "search_products",
        arguments: { q: "იბუპროფენი", store_type: "pharmacy", sort: "unit_price_asc" },
      }),
    );
    expect(search.sourceStatus).toEqual({ gamige: "ok", dazoge: "ok", impex: "ok" });
    expect((search.cheapestByStore as Array<{ store: string }>).map((c) => c.store)).toContain(
      "იმპექსი",
    );

    const compare = parseToolJson(
      await mcpClient.callTool({
        name: "compare_product_prices",
        arguments: { product_id: "impex:444966" },
      }),
    );
    expect(compare.sourceStatus).toEqual({ gamige: "skipped", dazoge: "skipped", impex: "ok" });
    expect((compare.stores as Array<{ store: string; url: string }>)[0]).toMatchObject({
      store: "იმპექსი",
      url: "https://myimpex.ge/product/444966",
    });
  });

  it("supports Impex branches, 4-way routing, merging, graceful degradation, and live per-branch stock via product_id", async () => {
    const sampleImpexBranches = [
      {
        id: 52,
        name: "აფთიაქი N68 (მარჯანიშვილი)",
        branchAddress: "მარჯანიშვილის 33",
        city: "თბილისი",
        regionName: "თბილისი",
        latitude: 41.710502,
        longitude: 44.799738,
        officeHours: "9:00-22:00",
        is24Hour: false,
        isActive: true,
        phone: "577045871",
      },
      {
        id: 97,
        name: "აფთიაქი N45 (ბორჯომი)",
        branchAddress: "მესხეთის 4",
        city: "ბორჯომი",
        regionName: "სამცხე-ჯავახეთი",
        latitude: 41.839553,
        longitude: 43.379027,
        officeHours: "9:00-22:30",
        is24Hour: false,
        isActive: true,
        phone: "577053689",
      },
    ];

    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("kind=fuel")) {
        return jsonResp({
          branches: [
            { store: "Wissol", name: "Wissol", lat: 41.71, lng: 44.82, address: "Fuel St", kind: "fuel", distanceKm: 0.9 },
          ],
        });
      }
      return jsonResp({
        branches: [
          { store: "SPAR", name: "SPAR Close", lat: 41.716, lng: 44.828, address: "Close St", distanceKm: 1.2 },
          { store: "PSP", name: "PSP Far", lat: 41.72, lng: 44.83, address: "Far St", distanceKm: 3.8 },
        ],
      });
    });

    const impexFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/Branches/GetAll")) {
        return jsonResp(sampleImpexBranches);
      }
      if (url.includes("/Inventories/GetBranchesWithProductInStock/444966")) {
        return jsonResp([sampleImpexBranches[0]]);
      }
      if (url.includes("/Inventories/GetBranchesWithProductInStock/999999")) {
        return jsonResp([]);
      }
      return jsonResp([]);
    });

    const { mcpClient } = await setup(gamigeFetch, undefined, impexFetch);

    // Description stays static and source-agnostic regardless of enabled branch sources
    const { tools } = await mcpClient.listTools();
    const branchTool = tools.find((t) => t.name === "find_nearest_branches");
    expect(branchTool?.description).toContain("product_id");
    expect(branchTool?.description).toContain("sourceStatus");
    expect(branchTool?.description).toContain("coverageNote");
    expect(branchTool?.description).not.toMatch(/gamige\.com|dazoge\.info|myimpex\.ge/i);
    expect(branchTool?.description).not.toContain("exclusively from gamige.com");

    // 1. Impex-only store filter ("Impex" alias) skips gamige
    gamigeFetch.mockClear();
    impexFetch.mockClear();
    const impexOnly = parseToolJson(
      await mcpClient.callTool({
        name: "find_nearest_branches",
        arguments: { lat: 41.7151, lng: 44.8271, store: "Impex", limit: 2 },
      }),
    );
    expect(gamigeFetch).not.toHaveBeenCalled();
    expect(impexOnly.sourceStatus).toEqual({ gamige: "skipped", impex: "ok" });
    const impexBranches = impexOnly.branches as Array<Record<string, unknown>>;
    expect(impexBranches[0]).toMatchObject({
      store: "იმპექსი",
      name: "აფთიაქი N68 (მარჯანიშვილი)",
      officeHours: "9:00-22:00",
      phone: "577045871",
      source: "impex",
    });
    expect(typeof impexBranches[0]?.isOpenNow).toBe("boolean");

    // 2. Fuel and non-Impex store skip Impex
    gamigeFetch.mockClear();
    impexFetch.mockClear();
    const fuelRes = parseToolJson(
      await mcpClient.callTool({
        name: "find_nearest_branches",
        arguments: { lat: 41.7151, lng: 44.8271, kind: "fuel" },
      }),
    );
    expect(impexFetch).not.toHaveBeenCalled();
    expect(fuelRes.sourceStatus).toEqual({ gamige: "ok", impex: "skipped" });

    const sparRes = parseToolJson(
      await mcpClient.callTool({
        name: "find_nearest_branches",
        arguments: { lat: 41.7151, lng: 44.8271, store: "SPAR" },
      }),
    );
    expect(impexFetch).not.toHaveBeenCalled();
    expect(sparRes.sourceStatus).toEqual({ gamige: "ok", impex: "skipped" });

    // 3. Merged store lookup queries both in parallel, sorts by distance, slices to limit
    gamigeFetch.mockClear();
    impexFetch.mockClear();
    const merged = parseToolJson(
      await mcpClient.callTool({
        name: "find_nearest_branches",
        arguments: { lat: 41.7151, lng: 44.8271, kind: "store", limit: 3 },
      }),
    );
    expect(gamigeFetch).toHaveBeenCalledTimes(1);
    expect(impexFetch).toHaveBeenCalledTimes(1);
    expect(merged.sources).toEqual(["gamige", "impex"]);
    expect(merged.sourceStatus).toEqual({ gamige: "ok", impex: "ok" });
    const mergedBranches = merged.branches as Array<{ store: string; distanceKm: number }>;
    expect(mergedBranches).toHaveLength(3);
    expect(mergedBranches.map((b) => b.store)).toEqual(["სპარი", "იმპექსი", "პსპ"]);
    expect(mergedBranches[0]!.distanceKm).toBeLessThanOrEqual(mergedBranches[1]!.distanceKm);
    expect(mergedBranches[1]!.distanceKm).toBeLessThanOrEqual(mergedBranches[2]!.distanceKm);

    // 4. Live per-branch stock by composite product_id and bare numeric ID with store='იმპექსი'
    gamigeFetch.mockClear();
    const stock = parseToolJson(
      await mcpClient.callTool({
        name: "find_nearest_branches",
        arguments: { lat: 41.7151, lng: 44.8271, product_id: "impex:444966", limit: 5 },
      }),
    );
    expect(gamigeFetch).not.toHaveBeenCalled();
    expect(stock.totalInStockBranches).toBe(1);
    expect((stock.branches as Array<Record<string, unknown>>)[0]?.inStock).toBe(true);

    const stockBare = parseToolJson(
      await mcpClient.callTool({
        name: "find_nearest_branches",
        arguments: { lat: 41.7151, lng: 44.8271, store: "იმპექსი", product_id: "444966" },
      }),
    );
    expect(stockBare.totalInStockBranches).toBe(1);

    // Empty stock array includes helpful note
    const emptyStock = parseToolJson(
      await mcpClient.callTool({
        name: "find_nearest_branches",
        arguments: { lat: 41.7151, lng: 44.8271, product_id: "impex:999999" },
      }),
    );
    expect(emptyStock.count).toBe(0);
    expect(String(emptyStock.note)).toContain("impex:999999");

    // Non-Impex product_id returns clear non-crash error
    const nonImpex = await mcpClient.callTool({
      name: "find_nearest_branches",
      arguments: { lat: 41.7151, lng: 44.8271, product_id: "dazoge:123" },
    });
    expect(nonImpex.isError).toBe(true);
    expect(String(parseToolJson(nonImpex).error)).toContain("impex:<id>");
    expect(String(parseToolJson(nonImpex).error)).toContain("იმპექსი");

    // 5. Graceful degradation when either upstream fails during merged lookup
    const degradedImpex = await setup(
      gamigeFetch,
      undefined,
      vi.fn<typeof fetch>().mockResolvedValue(new Response("err", { status: 503 })),
    );
    const gamigeSurvives = parseToolJson(
      await degradedImpex.mcpClient.callTool({
        name: "find_nearest_branches",
        arguments: { lat: 41.7151, lng: 44.8271 },
      }),
    );
    expect(gamigeSurvives.sourceStatus).toEqual({ gamige: "ok", impex: "error" });
    expect((gamigeSurvives.warnings as string[])[0]).toContain("myimpex.ge");
    expect((gamigeSurvives.branches as unknown[]).length).toBeGreaterThan(0);

    const degradedGamige = await setup(
      vi.fn<typeof fetch>().mockResolvedValue(new Response("err", { status: 503 })),
      undefined,
      impexFetch,
    );
    const impexSurvives = parseToolJson(
      await degradedGamige.mcpClient.callTool({
        name: "find_nearest_branches",
        arguments: { lat: 41.7151, lng: 44.8271 },
      }),
    );
    expect(impexSurvives.sourceStatus).toEqual({ gamige: "error", impex: "ok" });
    expect((impexSurvives.warnings as string[])[0]).toContain("gamige.com");
    expect((impexSurvives.branches as unknown[]).length).toBeGreaterThan(0);
  });

  it("exposes structured pharmacyMeta on Impex search_products and compare_product_prices while leaving Gamige untouched", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({
        results: [
          { id: "g1", name: "კო-ირდა 150მგ 28 ტაბ", prices: { Aversi: 9.99 }, storeType: "pharmacy" },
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
      if (String(input).includes("/Products/Get/444966")) {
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
            isReferential: true,
            productAttributes: [
              { attributeId: 1, value: "თურქეთი", attribute: { name: "ქვეყანა" } },
              { attributeId: 5, value: "Irbesartan", attribute: { name: "ჯენერიკი" } },
              { attributeId: 30, value: "II ჯგუფი", attribute: { name: "გაცემის ფორმა" } },
            ],
          },
        ],
        totalCount: 1,
        pageNumber: 1,
        pageSize: 60,
        totalPages: 1,
      });
    });

    const { mcpClient } = await setup(gamigeFetch, dazogeFetch, impexFetch);

    const search = parseToolJson(
      await mcpClient.callTool({
        name: "search_products",
        arguments: { q: "კო-ირდა", store_type: "pharmacy" },
      }),
    );
    const results = search.results as Array<Record<string, unknown>>;
    const impexItem = results.find((r) => r.id === "impex:444966")!;
    const gamigeItem = results.find((r) => r.id === "g1")!;
    expect(impexItem.pharmacyMeta).toEqual({
      generic: "Irbesartan",
      dispensingGroup: "II ჯგუფი",
      prescriptionRequired: true,
      country: "თურქეთი",
      isReferential: true,
    });
    expect("pharmacyMeta" in gamigeItem).toBe(false);

    const compare = parseToolJson(
      await mcpClient.callTool({
        name: "compare_product_prices",
        arguments: { product_id: "impex:444966" },
      }),
    );
    expect((compare.product as Record<string, unknown>).pharmacyMeta).toEqual({
      generic: "Irbesartan",
      dispensingGroup: "II ჯგუფი",
      prescriptionRequired: true,
      country: "თურქეთი",
      isReferential: true,
      pharmacotherapeuticGroup: "ანგიოტენზინ II ანტაგონისტები, კომბინაციები",
      atcCode: "C09DA04",
    });
  });

  it("emits conditional web-search hints via search_products only when empty or sparse", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const q = new URL(String(input)).searchParams.get("q") ?? "";
      if (q === "empty-query") {
        return jsonResp({ results: [], total: 0, page: 1, limit: 100 });
      }
      if (q === "sparse-query") {
        return jsonResp({
          results: [
            {
              id: "sp1",
              name: "იშვიათი სუნელი 50გ",
              prices: { Carrefour: 7.5 },
              slug: "rare-spice",
              storeType: "grocery",
            },
          ],
          total: 1,
          page: 1,
          limit: 100,
        });
      }
      return jsonResp({
        results: [
          {
            id: "r1",
            name: "პოპულარული რძე 1ლ",
            prices: { Carrefour: 3.5, Goodwill: 3.7, SPAR: 3.6 },
            slug: "pop-milk",
            storeType: "grocery",
          },
        ],
        total: 1,
        page: 1,
        limit: 100,
      });
    });
    const dazogeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ q: "", page: 1, hasMore: false, items: [] }),
    );

    const { mcpClient } = await setup(gamigeFetch, dazogeFetch);

    const empty = parseToolJson(
      await mcpClient.callTool({
        name: "search_products",
        arguments: { q: "empty-query" },
      }),
    );
    expect(empty.hints).toEqual([
      "No matches in tracked chains; you may briefly offer to search the web.",
    ]);

    const sparse = parseToolJson(
      await mcpClient.callTool({
        name: "search_products",
        arguments: { q: "sparse-query" },
      }),
    );
    expect(sparse.hints).toEqual([
      "Few matches in tracked chains; if the exact item is missing, you may briefly offer to search the web.",
    ]);

    const rich = parseToolJson(
      await mcpClient.callTool({
        name: "search_products",
        arguments: { q: "milk" },
      }),
    );
    expect("hints" in rich).toBe(false);
  });

  it("supports list_stores aliases/unknown-filter hints and emits conditional Impex hints over MCP", async () => {
    const gamigeFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const q = new URL(String(input)).searchParams.get("q") ?? "";
      if (q === "რძე") {
        return jsonResp({
          results: [
            { id: "g-milk", name: "რძე 1ლ", prices: { Carrefour: 3.5, Goodwill: 3.7, SPAR: 3.6 }, storeType: "grocery" },
          ],
          total: 1,
          page: 1,
          limit: 100,
        });
      }
      return jsonResp({ results: [], total: 0, page: 1, limit: 100 });
    });
    const dazogeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ q: "", page: 1, hasMore: false, items: [] }),
    );
    const impexFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      if (String(input).includes("/Products/Get/444966")) {
        return jsonResp({
          productId: 444966,
          name: "Co-Irda 300mg.N28",
          price: 15,
          discountedPrice: 14.7,
          inStock: true,
          productAttributes: [
            { attributeId: 30, value: "II ჯგუფი", attribute: { name: "გაცემის ფორმა" } },
          ],
        });
      }
      return jsonResp({
        products: [
          {
            productId: 444966,
            name: "Co-Irda 300mg.N28",
            price: 15,
            discountedPrice: 14.7,
            inStock: true,
            productAttributes: [
              { attributeId: 30, value: "II ჯგუფი", attribute: { name: "გაცემის ფორმა" } },
            ],
          },
        ],
        totalCount: 1,
        pageNumber: 1,
        pageSize: 60,
        totalPages: 1,
      });
    });

    const { mcpClient } = await setup(gamigeFetch, dazogeFetch, impexFetch);

    // Enum-free list_stores accepts aliases and unknown values gracefully
    const aliasStores = parseToolJson(
      await mcpClient.callTool({
        name: "list_stores",
        arguments: { sector: "Pharmacies", source: "myimpex.ge" },
      }),
    );
    expect(aliasStores.count).toBe(1);
    expect(aliasStores.availableSectors).toEqual(["grocery", "pharmacy", "alcohol"]);
    expect(aliasStores.availableSources).toEqual(["gamige", "dazoge", "impex"]);
    expect("hints" in aliasStores).toBe(false);

    const unknownStores = parseToolJson(
      await mcpClient.callTool({
        name: "list_stores",
        arguments: { sector: "spaceships", source: "unknown" },
      }),
    );
    expect(unknownStores.count).toBe(0);
    expect((unknownStores.hints as string[]).length).toBe(2);

    // Regular grocery search emits zero hints
    const grocery = parseToolJson(
      await mcpClient.callTool({
        name: "search_products",
        arguments: { q: "რძე", store_type: "Groceries" },
      }),
    );
    expect("hints" in grocery).toBe(false);

    // Impex Rx search & compare emit prescription and live branch stock hints
    const impexSearch = parseToolJson(
      await mcpClient.callTool({
        name: "search_products",
        arguments: { q: "კო-ირდა", store_type: "Pharmacies" },
      }),
    );
    const searchHints = impexSearch.hints as string[];
    expect(searchHints.some((h) => h.includes("Prescription notice:"))).toBe(true);
    expect(searchHints.some((h) => h.includes("Live branch stock:"))).toBe(true);

    const impexCompare = parseToolJson(
      await mcpClient.callTool({
        name: "compare_product_prices",
        arguments: { product_id: "impex:444966" },
      }),
    );
    const compareHints = impexCompare.hints as string[];
    expect(compareHints.some((h) => h.includes("Prescription notice:"))).toBe(true);
    expect(compareHints.some((h) => h.includes("product_id='impex:444966'"))).toBe(true);
  });
});
