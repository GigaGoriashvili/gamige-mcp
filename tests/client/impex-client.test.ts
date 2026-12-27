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
  cleanImpexShortDescription,
  computeIsOpenNowTbilisi,
  extractImpexAtcCode,
  haversineDistanceKm,
  makeImpexCompositeId,
  parseCompositeProductId,
  parseImpexPrescriptionRequired,
  projectImpexBranches,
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
      dispensingGroup: null,
      prescriptionRequired: null,
      country: "თურქეთი",
      isReferential: false,
      pharmacotherapeuticGroup: null,
      atcCode: null,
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

describe("Impex Phase 2 pharma metadata and branch helpers", () => {
  it("parses dispensingGroup, brandName fallback, isReferential, shortDescription, and ATC codes (including Cyrillic homoglyphs)", () => {
    expect(parseImpexPrescriptionRequired("I ჯგუფი")).toBe(true);
    expect(parseImpexPrescriptionRequired("II ჯგუფი")).toBe(true);
    expect(parseImpexPrescriptionRequired("III ჯგუფი")).toBe(false);
    expect(parseImpexPrescriptionRequired("ურეცეპტო")).toBe(false);
    expect(parseImpexPrescriptionRequired("რეცეპტით")).toBe(true);
    expect(parseImpexPrescriptionRequired(null)).toBeNull();
    expect(parseImpexPrescriptionRequired("უცნობი")).toBeNull();

    expect(cleanImpexShortDescription("  <p>ვაზელინი&nbsp;კრემი</p>\r\n ")).toBe(
      "ვაზელინი კრემი",
    );
    expect(cleanImpexShortDescription("a".repeat(310))?.length).toBe(300);
    expect(cleanImpexShortDescription("a".repeat(310))?.endsWith("…")).toBe(true);
    expect(cleanImpexShortDescription("  <br/>  ")).toBeNull();

    // Standard Latin ATC
    expect(
      extractImpexAtcCode(
        '<p class="cs95E872D0"><span>ათქ კოდი: C09DA04.</span></p>',
      ),
    ).toBe("C09DA04");
    // Real live Ibuprofen Cyrillic homoglyphs (М, А, Е) + internal space
    expect(
      extractImpexAtcCode(
        '<p><span class="cs1B16EEB5">ათქ კოდი М01А Е01.</span></p>',
      ),
    ).toBe("M01AE01");
    expect(extractImpexAtcCode("ATC code - A10BA02")).toBe("A10BA02");
    expect(extractImpexAtcCode("No ATC here at all")).toBeNull();

    const projected = projectImpexProduct({
      productId: 444966,
      name: "Co-Irda 300/12.5 N28",
      price: 15,
      discountedPrice: 14.7,
      isReferential: true,
      brandName: null,
      shortDescription: "  ანგიოტენზინ II ანტაგონისტები, კომბინაციები\r\n",
      fullDescription: "<div>" + "x".repeat(60_000) + " ათქ კოდი: C09DA04.</div>",
      productAttributes: [
        { attributeId: 1, value: "თურქეთი", attribute: { name: "ქვეყანა" } },
        { attributeId: 3, value: "Nobel", attribute: { name: "ბრენდი" } },
        { attributeId: 5, value: "Irbesartan", attribute: { name: "ჯენერიკი" } },
        { attributeId: 30, value: "II ჯგუფი", attribute: { name: "გაცემის ფორმა" } },
      ],
    });
    expect(projected).toMatchObject({
      brandName: "Nobel",
      generic: "Irbesartan",
      dispensingGroup: "II ჯგუფი",
      prescriptionRequired: true,
      country: "თურქეთი",
      isReferential: true,
      pharmacotherapeuticGroup: "ანგიოტენზინ II ანტაგონისტები, კომბინაციები",
      atcCode: "C09DA04",
    });
    expect("fullDescription" in projected!).toBe(false);
    expect("shortDescription" in projected!).toBe(false);
  });

  it("projects slim Impex branches, filters invalid/null-island coords, deduplicates IDs, and computes Haversine & Tbilisi open status", () => {
    const branches = projectImpexBranches([
      {
        id: 97,
        name: "აფთიაქი N45 (ბორჯომი)",
        branchAddress: "ქ. ბორჯომი, მესხეთის ქ. №4",
        city: "ბორჯომი",
        regionName: "სამცხე-ჯავახეთი",
        latitude: 41.839553,
        longitude: 43.379027,
        officeHours: "9:00-22:30",
        is24Hour: false,
        isActive: true,
        phone: "577053689",
        thumbnail: "https://static.myimpex.ge/branches/huge.jpeg",
      },
      // Duplicate id -> ignored
      {
        id: 97,
        name: "Duplicate",
        latitude: 41.8,
        longitude: 43.3,
      },
      // Null island (0, 0) -> dropped
      { id: 100, name: "Zero", latitude: 0, longitude: 0 },
      // Missing coords -> dropped
      { id: 101, name: "Missing", latitude: null, longitude: 44.8 },
    ]);

    expect(branches).toEqual([
      {
        id: 97,
        name: "აფთიაქი N45 (ბორჯომი)",
        address: "ქ. ბორჯომი, მესხეთის ქ. №4",
        city: "ბორჯომი",
        region: "სამცხე-ჯავახეთი",
        lat: 41.839553,
        lng: 43.379027,
        officeHours: "9:00-22:30",
        is24Hour: false,
        phone: "577053689",
        isActive: true,
      },
    ]);
    expect(projectImpexBranches({ not: "array" })).toEqual([]);

    // Bakuriani -> Borjomi is ~16.19 km
    const bakurianiToBorjomi = haversineDistanceKm(41.749, 43.532, 41.839553, 43.379027);
    expect(bakurianiToBorjomi).toBeGreaterThan(15.5);
    expect(bakurianiToBorjomi).toBeLessThan(17);

    // Asia/Tbilisi is UTC+4 (no DST)
    const tbilisi0900 = Date.parse("2026-12-26T05:00:00Z"); // 09:00 GET
    const tbilisi0859 = Date.parse("2026-12-26T04:59:00Z"); // 08:59 GET
    const tbilisi2200 = Date.parse("2026-12-26T18:00:00Z"); // 22:00 GET
    const tbilisi0100 = Date.parse("2026-12-25T21:00:00Z"); // 01:00 GET

    expect(computeIsOpenNowTbilisi("9:00-22:00", false, tbilisi0900)).toBe(true);
    expect(computeIsOpenNowTbilisi("9:00-22:00", false, tbilisi0859)).toBe(false);
    expect(computeIsOpenNowTbilisi("9:00-22:00", false, tbilisi2200)).toBe(false);
    expect(computeIsOpenNowTbilisi("22:00-02:00", false, tbilisi0100)).toBe(true);
    expect(computeIsOpenNowTbilisi("22:00-02:00", false, tbilisi0900)).toBe(false);
    expect(computeIsOpenNowTbilisi(null, true, tbilisi0100)).toBe(true);
    expect(computeIsOpenNowTbilisi("24/7", false, tbilisi0100)).toBe(true);
    expect(computeIsOpenNowTbilisi("daily", false, tbilisi0900)).toBeUndefined();
    expect(computeIsOpenNowTbilisi(null, false, tbilisi0900)).toBeUndefined();
  });

  it("caches slim branches from getAllBranches, alerts on drift, and falls back to stale cache when circuit opens", async () => {
    let clock = 10_000_000;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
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

    const cache = new InMemoryCacheStore({
      defaultTtlMs: 1_000,
      staleRetentionMs: 600_000,
      now: () => clock,
    });
    const cacheSetSpy = vi.spyOn(cache, "set");

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResp([
          {
            id: 52,
            name: "აფთიაქი N68",
            branchAddress: "მარჯანიშვილის 33",
            latitude: 41.710502,
            longitude: 44.799738,
            officeHours: "9:00-22:00",
            phone: "577045871",
            thumbnail: "https://static.myimpex.ge/thumb.jpg",
          },
        ]),
      )
      .mockResolvedValueOnce(new Response("err", { status: 503 }))
      .mockResolvedValueOnce(jsonResp({ notAnArray: true }));

    const client = new ImpexApiClient({
      cache,
      alertService,
      circuitBreakerFailureThreshold: 1,
      circuitBreakerOpenMs: 60_000,
      now: () => clock,
      fetchFn: fetchMock,
    });

    const first = await client.getAllBranches();
    const second = await client.getAllBranches();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      "https://ecom-back.myimpex.ge/Api/Branches/GetAll",
    );
    expect(first).toEqual(second);
    const cachedSerialized = JSON.stringify(cacheSetSpy.mock.calls[0]![1]);
    expect(cachedSerialized).not.toContain("thumbnail");

    // Advance past 4h branch TTL but still within staleRetentionMs
    clock += 14_400_001;
    const stale = await client.getAllBranches();
    expect(stale[0]?.id).toBe(52);
    expect(
      notifySpy.mock.calls.some((c) => c[0].dedupeKey === "impex:circuit_open"),
    ).toBe(true);

    // After circuit window reopens, drift payload triggers schema_drift:branches alert
    clock += 60_001;
    await client.getAllBranches();
    expect(
      notifySpy.mock.calls.some((c) => c[0].dedupeKey === "impex:schema_drift:branches"),
    ).toBe(true);
    warnSpy.mockRestore();
  });

  it("handles getProductInStockBranches non-numeric short-circuit, caching, 404 negative cache, and schema drift", async () => {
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
        jsonResp([
          {
            id: 52,
            name: "N68",
            latitude: 41.710502,
            longitude: 44.799738,
            officeHours: "9:00-22:00",
          },
        ]),
      )
      .mockResolvedValueOnce(jsonResp({ status: 404 }, 404))
      .mockResolvedValueOnce(jsonResp({ wrong: true }));

    const client = new ImpexApiClient({
      cache: new InMemoryCacheStore(),
      alertService,
      circuitBreakerFailureThreshold: 1,
      fetchFn: fetchMock,
    });

    expect(await client.getProductInStockBranches("abc")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();

    const s1 = await client.getProductInStockBranches(444966);
    const s2 = await client.getProductInStockBranches("444966");
    expect(s1).toEqual(s2);
    expect(s1).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 404 caches [] negatively without alerting or tripping circuit
    expect(await client.getProductInStockBranches(999999)).toEqual([]);
    expect(await client.getProductInStockBranches(999999)).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(notifySpy).not.toHaveBeenCalled();

    // Schema drift alert
    expect(await client.getProductInStockBranches(12345)).toEqual([]);
    expect(
      notifySpy.mock.calls.some(
        (c) => c[0].dedupeKey === "impex:schema_drift:stock_branches",
      ),
    ).toBe(true);
  });

  it("alerts critically and trips circuit breaker on collection 401/404 while keeping resource 404 quiet", async () => {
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
      .mockResolvedValueOnce(jsonResp({ status: 404 }, 404)) // /Products/Get/111 resource 404 -> quiet
      .mockResolvedValueOnce(jsonResp({ status: 404 }, 404)) // /Inventories/.../222 resource 404 -> quiet
      .mockResolvedValueOnce(new Response("Unauthorized", { status: 401 })) // search 401 -> critical (1/3)
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 })) // search 404 -> critical (2/3)
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 })); // branches 404 -> critical (3/3 -> circuit open)

    const client = new ImpexApiClient({
      cache: new InMemoryCacheStore(),
      alertService,
      circuitBreakerFailureThreshold: 3,
      fetchFn: fetchMock,
    });

    expect(await client.getProduct(111)).toBeNull();
    expect(await client.getProductInStockBranches(222)).toEqual([]);
    expect(notifySpy).not.toHaveBeenCalled();

    await expect(client.search({ query: "ibuprofen" })).rejects.toBeInstanceOf(ImpexApiError);
    await expect(client.search({ query: "paracetamol" })).rejects.toBeInstanceOf(ImpexApiError);
    await expect(client.getAllBranches()).rejects.toBeInstanceOf(ImpexApiError);

    const events = notifySpy.mock.calls.map((c) => ({
      dedupeKey: c[0].dedupeKey,
      severity: c[0].severity,
    }));
    expect(events).toEqual([
      { dedupeKey: "impex:contract_error:/Products/GetFilteredProducts:401", severity: "critical" },
      { dedupeKey: "impex:contract_error:/Products/GetFilteredProducts:404", severity: "critical" },
      { dedupeKey: "impex:circuit_open", severity: "critical" },
      { dedupeKey: "impex:contract_error:/Branches/GetAll:404", severity: "critical" },
    ]);
    await alertService.flush();
  });
});
