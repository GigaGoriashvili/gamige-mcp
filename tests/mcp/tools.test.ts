import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoopCacheStore } from "../../src/cache/cache-store.js";
import { DazogeApiClient } from "../../src/client/dazoge-client.js";
import { GamigeApiClient } from "../../src/client/gamige-client.js";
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

  async function setup(fetchImpl: typeof fetch, dazogeFetch?: typeof fetch) {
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
        })
      : null;
    const mcpServer = createGamigeMcpServer(apiClient, { dazogeClient });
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

    return { mcpClient, apiClient, dazogeClient };
  }

  it("lists all 10 tools and includes disclaimers on gamige-only tools", async () => {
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

    const searchTool = tools.find((t) => t.name === "search_products");
    expect(searchTool?.description).toContain("get_categories");
    expect(searchTool?.description).toContain("list_stores");
    expect(searchTool?.description).toContain("grocery");

    for (const gamigeOnly of [
      "get_top_discounts",
      "get_categories",
      "get_product_nutrition",
      "get_fuel_prices",
      "get_mobile_tariffs",
      "find_nearest_branches",
    ]) {
      const tool = tools.find((t) => t.name === gamigeOnly);
      expect(tool?.description).toContain("exclusively from gamige.com");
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
    const stores1 = data1.stores as Array<Record<string, unknown>>;
    expect(stores1[0]).toMatchObject({ store: "აგროჰაბი", price: 12.95, url: null });
    expect(stores1[1]).toMatchObject({
      store: "გუდვილი",
      price: 26.25,
      url: "https://goodwill.ge/ka/products/8419",
    });

    const res2 = await mcpClient.callTool({
      name: "compare_product_prices",
      arguments: { product_id: "999" },
    });
    expect(res2.isError).not.toBe(true);
    const data2 = parseToolJson(res2);
    expect((data2.stores as Array<Record<string, unknown>>)[0]?.url).toBeNull();
  });

  it("handles lookup_barcode (not found, found with nutrition + name fallback)", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/search/barcode/0000")) {
        return jsonResp({ product: null });
      }
      if (url.includes("/api/search/barcode/8004123002752")) {
        return jsonResp({
          product: {
            id: "7541",
            name: "BASSO Olive Oil",
            prices: { Agrohub: 12.95, Carrefour: 19.95 },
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
            name: "BASSO Olive Oil",
            prices: { Agrohub: 12.95, Carrefour: 19.95 },
            barcode: "8004123002752",
          },
          bestPrice: { store: "Agrohub", price: 12.95 },
          stores: [
            { store: "Agrohub", price: 12.95, delta: 0, inStock: true, oldPrice: null },
            { store: "Carrefour", price: 19.95, delta: 7, inStock: true, oldPrice: null },
          ],
        });
      }
      if (url.includes("/api/product/7541/urls")) {
        return jsonResp({ urls: [] });
      }
      if (url.includes("/api/analysis/product/8004123002752")) {
        return new Response("Not found", { status: 404 });
      }
      if (url.includes("/api/analysis/by-name/")) {
        return jsonResp({
          found: true,
          name: "BASSO Olive Oil",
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

    const found = parseToolJson(
      await mcpClient.callTool({
        name: "lookup_barcode",
        arguments: { barcode: "8004123002752", include_nutrition: true },
      }),
    );
    expect(found.found).toBe(true);
    expect((found.nutrition as Record<string, unknown>).found).toBe(true);
    expect((found.nutrition as Record<string, unknown>).source).toBe("name");
  });

  it("handles get_top_discounts and get_categories", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/search/top-savings")) {
        return jsonResp({
          results: [
            {
              id: "1",
              name: "Olive Oil",
              prices: { Agrohub: 12.95, Goodwill: 26.25 },
              oldPrices: { Agrohub: 21.95 },
              slug: "oil-1",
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
});
