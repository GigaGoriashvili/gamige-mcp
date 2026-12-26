import { describe, expect, it, vi } from "vitest";
import { InMemoryCacheStore } from "../../src/cache/memory-cache.js";
import {
  ImpexApiError,
  ImpexCircuitOpenError,
  ImpexRateLimitError,
  ImpexTimeoutError,
  ImpexUnexpectedResponseError,
} from "../../src/client/errors.js";
import { ImpexApiClient } from "../../src/client/impex-client.js";
import {
  buildImpexProductUrl,
  makeImpexCompositeId,
  parseCompositeProductId,
  projectImpexProduct,
} from "../../src/client/impex-types.js";
import { AlertService } from "../../src/monitoring/alerts.js";

function jsonResp(
  body: unknown,
  status = 200,
  headers?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

describe("impex-types helpers", () => {
  it("builds URLs and parses impex: composite product IDs", () => {
    expect(buildImpexProductUrl("https://myimpex.ge/", 444966)).toBe(
      "https://myimpex.ge/product/444966",
    );
    expect(makeImpexCompositeId(444966)).toBe("impex:444966");
    expect(makeImpexCompositeId("impex:444966")).toBe("impex:444966");
    expect(parseCompositeProductId("impex:444966")).toEqual({
      source: "impex",
      rawId: "444966",
    });
  });

  it("projects raw Impex products into slim DTOs with defensive price rounding and guards", () => {
    const discounted = projectImpexProduct({
      productId: 444966,
      name: "  Co-Irda-კო-ირდა ტაბლეტი 300მგ/12.5მგ.N28  ",
      price: 15.0,
      discountedPrice: 14.7,
      discountPercent: 2,
      inStock: true,
      categoryName: "კარდიოლოგია",
      brandName: null,
      partialUnit: true,
      quantityInPackage: 28,
      productForm: "ტაბლეტი",
      productImages: [{ imageUrl: "https://static.myimpex.ge/img.jpg" }],
      productAttributes: [
        { attributeId: 1, value: "თურქეთი", attribute: { name: "ქვეყანა" } },
        {
          attributeId: 5,
          value: "comb. drug (Hydrochlorothiazide Irbesartan)",
          attribute: { name: "ჯენერიკი" },
        },
      ],
    });
    expect(discounted).toEqual({
      productId: 444966,
      name: "Co-Irda-კო-ირდა ტაბლეტი 300მგ/12.5მგ.N28",
      price: 15,
      discountedPrice: 14.7,
      discountPercent: 2,
      inStock: true,
      categoryName: "კარდიოლოგია",
      brandName: null,
      partialUnit: true,
      quantityInPackage: 28,
      productForm: "ტაბლეტი",
      imageUrl: "https://static.myimpex.ge/img.jpg",
      generic: "comb. drug (Hydrochlorothiazide Irbesartan)",
    });

    // 3-decimal rounding + inverted discountedPrice guard
    const inverted = projectImpexProduct({
      productId: 123,
      name: "Test Drug",
      price: 3.465,
      discountedPrice: 5.0,
      discountPercent: 10,
      inStock: false,
    });
    expect(inverted).toMatchObject({
      price: 3.47,
      discountedPrice: 3.47,
      discountPercent: 0,
      inStock: false,
    });

    // Only discountedPrice valid -> fallback to discountedPrice
    const onlyDisc = projectImpexProduct({
      productId: 124,
      name: "Test Drug 2",
      price: 0,
      discountedPrice: 4.5,
    });
    expect(onlyDisc).toMatchObject({
      price: 4.5,
      discountedPrice: 4.5,
      discountPercent: 0,
      inStock: true,
    });

    // Invalid ID, blank name, or non-positive prices -> null
    expect(projectImpexProduct({ productId: 0, name: "X", price: 1 })).toBeNull();
    expect(projectImpexProduct({ productId: 1, name: "  ", price: 1 })).toBeNull();
    expect(
      projectImpexProduct({ productId: 1, name: "X", price: 0, discountedPrice: null }),
    ).toBeNull();
  });
});

describe("ImpexApiClient", () => {
  it("short-circuits empty queries and non-numeric product IDs without HTTP calls", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = new ImpexApiClient({ fetchFn: fetchMock });

    expect(await client.search({ query: "   " })).toEqual({
      products: [],
      totalCount: 0,
      pageNumber: 1,
      pageSize: 60,
      totalPages: 0,
    });
    expect(await client.getProduct("not-a-number")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts to /Products/GetFilteredProducts with expected headers/body and caches slim DTOs", async () => {
    const hugeHtml = "<p>" + "A".repeat(70_000) + "</p>";
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResp({
        products: [
          {
            productId: 478244,
            name: "IBUPROFEN-იბუპროფენი ტაბლეტი 200მგ.N50",
            price: 4.96,
            discountedPrice: 4.96,
            discountPercent: 0,
            inStock: true,
            categoryName: "ტკივილგამაყუჩებელი",
            quantityInPackage: 50,
            productForm: "შეკვრა",
            fullDescription: hugeHtml,
            productAttributes: [
              { attributeId: 5, value: "Ibuprofen", attribute: { name: "ჯენერიკი" } },
            ],
          },
        ],
        totalCount: 1,
        pageNumber: 1,
        pageSize: 60,
        totalPages: 1,
      }),
    );

    const cache = new InMemoryCacheStore({ defaultTtlMs: 60_000 });
    const cacheSetSpy = vi.spyOn(cache, "set");
    const client = new ImpexApiClient({ cache, fetchFn: fetchMock });

    const first = await client.search({ query: "იბუპროფენი" });
    const second = await client.search({ query: "იბუპროფენი" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://ecom-back.myimpex.ge/Api/Products/GetFilteredProducts");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      pageNumber: 1,
      pageSize: 60,
      query: "იბუპროფენი",
      sortingOptionId: 3,
      appliedFilters: {},
    });
    const headers = init?.headers as Record<string, string>;
    expect(headers["Accept-Language"]).toContain("ka-GE");
    expect(first).toEqual(second);
    expect(first.products[0]?.generic).toBe("Ibuprofen");

    // Verify fullDescription was stripped before caching
    const cachedSerialized = JSON.stringify(cacheSetSpy.mock.calls[0]![1]);
    expect(cachedSerialized).not.toContain("fullDescription");
    expect(cachedSerialized.length).toBeLessThan(1_000);
  });

  it("strips huge XHTML fullDescription on getProduct and caches 404 negatively without alerting or tripping circuit", async () => {
    const alertService = new AlertService({
      config: {
        resendApiKey: "re_test",
        to: ["a@example.com"],
        from: "Gamige Alerts <onboarding@resend.dev>",
        cooldownSeconds: 60,
      },
      fetchFn: vi.fn<typeof fetch>().mockResolvedValue(jsonResp({ id: "1" })),
    });
    const notifySpy = vi.spyOn(alertService, "notify");

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResp({
          productId: 478244,
          name: "IBUPROFEN 200mg N50",
          price: 4.96,
          discountedPrice: 4.96,
          fullDescription: "<div>" + "x".repeat(70_000) + "</div>",
          shortDescription: "short",
          inStock: true,
        }),
      )
      .mockResolvedValueOnce(jsonResp({ status: 404, title: "Not Found" }, 404));

    const cache = new InMemoryCacheStore({ defaultTtlMs: 60_000 });
    const cacheSetSpy = vi.spyOn(cache, "set");
    const client = new ImpexApiClient({
      cache,
      alertService,
      circuitBreakerFailureThreshold: 1,
      fetchFn: fetchMock,
    });

    const prod = await client.getProduct(478244);
    expect(prod?.productId).toBe(478244);
    const cachedProductJson = JSON.stringify(cacheSetSpy.mock.calls[0]![1]);
    expect(cachedProductJson).not.toContain("fullDescription");
    expect(cachedProductJson.length).toBeLessThan(500);

    expect(await client.getProduct(999999)).toBeNull();
    expect(await client.getProduct(999999)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(notifySpy).not.toHaveBeenCalled();
  });

  it("detects non-JSON/WAF responses, 429 rate limits, and timeouts and fires alerts", async () => {
    const alertService = new AlertService({
      config: {
        resendApiKey: "re_test",
        to: ["a@example.com"],
        from: "Gamige Alerts <onboarding@resend.dev>",
        cooldownSeconds: 60,
      },
      fetchFn: vi.fn<typeof fetch>().mockResolvedValue(jsonResp({ id: "1" })),
    });
    const notifySpy = vi.spyOn(alertService, "notify");

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response("<html>Cloudflare Challenge</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
      )
      .mockResolvedValueOnce(
        new Response("Too Many Requests", {
          status: 429,
          headers: { "retry-after": "30" },
        }),
      )
      .mockRejectedValueOnce(Object.assign(new Error("timed out"), { name: "TimeoutError" }));

    const client = new ImpexApiClient({
      cache: new InMemoryCacheStore(),
      alertService,
      circuitBreakerFailureThreshold: 10,
      fetchFn: fetchMock,
    });

    await expect(client.search({ query: "waf" })).rejects.toBeInstanceOf(
      ImpexUnexpectedResponseError,
    );
    await expect(client.search({ query: "rate" })).rejects.toBeInstanceOf(
      ImpexRateLimitError,
    );
    await expect(client.search({ query: "slow" })).rejects.toBeInstanceOf(
      ImpexTimeoutError,
    );

    const keys = notifySpy.mock.calls.map((c) => c[0].dedupeKey);
    expect(keys).toContain("impex:unexpected_response:/Products/GetFilteredProducts");
    expect(keys).toContain("impex:upstream_error:429");
    expect(keys).toContain("impex:upstream_error:timeout");
  });

  it("fires schema drift alerts for search and product responses", async () => {
    const alertService = new AlertService({
      config: {
        resendApiKey: "re_test",
        to: ["a@example.com"],
        from: "Gamige Alerts <onboarding@resend.dev>",
        cooldownSeconds: 60,
      },
      fetchFn: vi.fn<typeof fetch>().mockResolvedValue(jsonResp({ id: "1" })),
    });
    const notifySpy = vi.spyOn(alertService, "notify");

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResp({ items: [] })) // missing products
      .mockResolvedValueOnce(jsonResp({ productId: "bad", name: "X", price: 1 }));

    const client = new ImpexApiClient({
      cache: new InMemoryCacheStore(),
      alertService,
      fetchFn: fetchMock,
    });

    await client.search({ query: "drift" });
    await client.getProduct(123);

    const keys = notifySpy.mock.calls.map((c) => c[0].dedupeKey);
    expect(keys).toContain("impex:schema_drift:search");
    expect(keys).toContain("impex:schema_drift:product");
  });

  it("opens in-memory circuit breaker after 3 transient errors, serves stale cache while open, and resets after open window", async () => {
    let clock = 1_000_000;
    const alertService = new AlertService({
      config: {
        resendApiKey: "re_test",
        to: ["a@example.com"],
        from: "Gamige Alerts <onboarding@resend.dev>",
        cooldownSeconds: 60,
      },
      fetchFn: vi.fn<typeof fetch>().mockResolvedValue(jsonResp({ id: "1" })),
    });
    const notifySpy = vi.spyOn(alertService, "notify");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const cache = new InMemoryCacheStore({
      defaultTtlMs: 1_000,
      staleRetentionMs: 600_000,
      now: () => clock,
    });

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResp({
          products: [{ productId: 1, name: "Aspirin 500mg N10", price: 1.5, discountedPrice: 1.5 }],
          totalCount: 1,
          pageNumber: 1,
          pageSize: 60,
          totalPages: 1,
        }),
      )
      .mockResolvedValueOnce(new Response("err", { status: 500 }))
      .mockResolvedValueOnce(new Response("err", { status: 502 }))
      .mockResolvedValueOnce(new Response("err", { status: 503 }))
      .mockResolvedValueOnce(
        jsonResp({
          products: [{ productId: 2, name: "Recovered", price: 2.0, discountedPrice: 2.0 }],
          totalCount: 1,
          pageNumber: 1,
          pageSize: 60,
          totalPages: 1,
        }),
      );

    const client = new ImpexApiClient({
      cache,
      alertService,
      circuitBreakerFailureThreshold: 3,
      circuitBreakerOpenMs: 300_000,
      now: () => clock,
      fetchFn: fetchMock,
    });

    // Seed stale cache for "aspirin"
    const seeded = await client.search({ query: "aspirin" });
    expect(seeded.products).toHaveLength(1);

    clock += 5_000; // expired TTL, within stale retention

    // 3 consecutive transient errors trip circuit breaker
    await expect(client.search({ query: "q1" })).rejects.toBeInstanceOf(ImpexApiError);
    await expect(client.search({ query: "q2" })).rejects.toBeInstanceOf(ImpexApiError);
    await expect(client.search({ query: "q3" })).rejects.toBeInstanceOf(ImpexApiError);

    expect(
      notifySpy.mock.calls.some((c) => c[0].dedupeKey === "impex:circuit_open"),
    ).toBe(true);

    // While open, uncached query fails fast with ImpexCircuitOpenError without calling fetch
    const callsWhenOpen = fetchMock.mock.calls.length;
    await expect(client.search({ query: "q4" })).rejects.toBeInstanceOf(
      ImpexCircuitOpenError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(callsWhenOpen);

    // While open, stale cached query still returns stale data without calling fetch
    const stale = await client.search({ query: "aspirin" });
    expect(stale.products[0]?.name).toBe("Aspirin 500mg N10");
    expect(fetchMock).toHaveBeenCalledTimes(callsWhenOpen);

    // After 5-minute open window, circuit closes and recovers
    clock += 300_001;
    const recovered = await client.search({ query: "q4" });
    expect(recovered.products[0]?.name).toBe("Recovered");
    expect(fetchMock).toHaveBeenCalledTimes(callsWhenOpen + 1);

    warnSpy.mockRestore();
  });

  it("propagates circuit breaker state across instances via Upstash Redis", async () => {
    let clock = 5_000_000;
    const redisStore = new Map<string, string>();
    const redisUrl = "https://redis.example.com";

    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === redisUrl) {
        const cmd = JSON.parse(String(init?.body)) as string[];
        if (cmd[0] === "GET") {
          return jsonResp({ result: redisStore.get(cmd[1]!) ?? null });
        }
        if (cmd[0] === "INCR") {
          const next = (Number(redisStore.get(cmd[1]!) ?? "0") || 0) + 1;
          redisStore.set(cmd[1]!, String(next));
          return jsonResp({ result: next });
        }
        if (cmd[0] === "EXPIRE") {
          return jsonResp({ result: 1 });
        }
        if (cmd[0] === "SET") {
          redisStore.set(cmd[1]!, cmd[2]!);
          return jsonResp({ result: "OK" });
        }
        if (cmd[0] === "DEL") {
          redisStore.delete(cmd[1]!);
          return jsonResp({ result: 1 });
        }
      }
      return new Response("Forbidden", { status: 403 });
    });

    const redis = { url: redisUrl, token: "tok" };
    const clientA = new ImpexApiClient({
      cache: new InMemoryCacheStore(),
      redis,
      circuitBreakerFailureThreshold: 2,
      circuitBreakerOpenMs: 60_000,
      now: () => clock,
      fetchFn: mockFetch,
    });
    const clientB = new ImpexApiClient({
      cache: new InMemoryCacheStore(),
      redis,
      circuitBreakerFailureThreshold: 2,
      circuitBreakerOpenMs: 60_000,
      now: () => clock,
      fetchFn: mockFetch,
    });

    await expect(clientA.search({ query: "x" })).rejects.toBeInstanceOf(ImpexApiError);
    await expect(clientB.search({ query: "y" })).rejects.toBeInstanceOf(ImpexApiError);

    // A cold instance C sees the open marker in Redis and fails fast without calling Impex
    const clientC = new ImpexApiClient({
      cache: new InMemoryCacheStore(),
      redis,
      circuitBreakerFailureThreshold: 2,
      circuitBreakerOpenMs: 60_000,
      now: () => clock,
      fetchFn: mockFetch,
    });
    const impexCallsBefore = mockFetch.mock.calls.filter(
      (c) => String(c[0]) !== redisUrl,
    ).length;
    await expect(clientC.search({ query: "z" })).rejects.toBeInstanceOf(
      ImpexCircuitOpenError,
    );
    const impexCallsAfter = mockFetch.mock.calls.filter(
      (c) => String(c[0]) !== redisUrl,
    ).length;
    expect(impexCallsAfter).toBe(impexCallsBefore);
  });

  it("awaits Redis DEL when recovering from transient failures and ignores DEL errors", async () => {
    const redisUrl = "https://redis.example.com";
    let delResolved = false;
    let shouldFailDel = false;
    let impexCall = 0;

    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === redisUrl) {
        const cmd = JSON.parse(String(init?.body)) as string[];
        if (cmd[0] === "GET") {
          return jsonResp({ result: null });
        }
        if (cmd[0] === "INCR") {
          return jsonResp({ result: 1 });
        }
        if (cmd[0] === "EXPIRE") {
          return jsonResp({ result: 1 });
        }
        if (cmd[0] === "DEL") {
          await new Promise((resolve) => setTimeout(resolve, 20));
          if (shouldFailDel) {
            throw new Error("Redis unavailable");
          }
          delResolved = true;
          return jsonResp({ result: 1 });
        }
        return jsonResp({ result: "OK" });
      }
      impexCall += 1;
      if (impexCall === 1 || impexCall === 3) {
        return new Response("err", { status: 503 });
      }
      return jsonResp({
        products: [{ productId: 1, name: "Aspirin 500mg N10", price: 1.5, discountedPrice: 1.5 }],
        totalCount: 1,
        pageNumber: 1,
        pageSize: 60,
        totalPages: 1,
      });
    });

    const client = new ImpexApiClient({
      cache: new InMemoryCacheStore(),
      redis: { url: redisUrl, token: "tok" },
      circuitBreakerFailureThreshold: 3,
      circuitBreakerOpenMs: 60_000,
      fetchFn: mockFetch,
    });

    // Transient failure followed by successful search awaits DEL before resolving
    await expect(client.search({ query: "q-fail-1" })).rejects.toBeInstanceOf(ImpexApiError);
    await client.search({ query: "q-ok-1" });
    expect(delResolved).toBe(true);

    // Also verify DEL rejection on recovery is non-fatal
    shouldFailDel = true;
    await expect(client.search({ query: "q-fail-2" })).rejects.toBeInstanceOf(ImpexApiError);
    const recovered = await client.search({ query: "q-ok-2" });
    expect(recovered.products).toHaveLength(1);
  });

  it("skips redundant EXPIRE in Redis when INCR already hits the circuit threshold", async () => {
    const redisUrl = "https://redis.example.com";
    const commands: string[][] = [];

    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      if (String(input) === redisUrl) {
        const cmd = JSON.parse(String(init?.body)) as string[];
        commands.push(cmd);
        if (cmd[0] === "GET") return jsonResp({ result: null });
        if (cmd[0] === "INCR") return jsonResp({ result: 3 });
        return jsonResp({ result: "OK" });
      }
      return new Response("err", { status: 503 });
    });

    const client = new ImpexApiClient({
      cache: new InMemoryCacheStore(),
      redis: { url: redisUrl, token: "tok" },
      circuitBreakerFailureThreshold: 3,
      circuitBreakerOpenMs: 60_000,
      fetchFn: mockFetch,
    });

    await expect(client.search({ query: "trip" })).rejects.toBeInstanceOf(ImpexApiError);
    expect(commands.some((c) => c[0] === "EXPIRE")).toBe(false);
    expect(commands.some((c) => c[0] === "SET" && c[1] === "mcp:circuit:impex:open")).toBe(true);
    expect(commands.some((c) => c[0] === "DEL" && c[1] === "mcp:circuit:impex:failures")).toBe(true);
  });
});
