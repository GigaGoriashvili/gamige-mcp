import { describe, expect, it, vi } from "vitest";
import { InMemoryCacheStore } from "../../src/cache/memory-cache.js";
import {
  GamigeApiError,
  GamigeRateLimitError,
  GamigeTimeoutError,
  GamigeUnexpectedResponseError,
} from "../../src/client/errors.js";
import { GamigeApiClient } from "../../src/client/gamige-client.js";
import { AlertService } from "../../src/monitoring/alerts.js";

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("GamigeApiClient", () => {
  it("sends identifiable User-Agent and Accept: application/json headers", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({ results: [], total: 0, page: 1, limit: 10 }),
    );

    const client = new GamigeApiClient({
      baseUrl: "https://gamige.com/",
      userAgent: "gamige-mcp-test/1.0",
      fetchFn: fetchMock,
    });

    await client.search({
      q: "milk",
      storeType: "grocery",
      category: "dairy",
      store: "Carrefour",
      sort: "price_asc",
      allStores: true,
      page: 2,
      limit: 5,
      lang: "en",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    const parsedUrl = new URL(String(url));
    expect(parsedUrl.origin).toBe("https://gamige.com");
    expect(parsedUrl.pathname).toBe("/api/search");
    expect(parsedUrl.searchParams.get("q")).toBe("milk");
    expect(parsedUrl.searchParams.get("storeType")).toBe("grocery");
    expect(parsedUrl.searchParams.get("category")).toBe("dairy");
    expect(parsedUrl.searchParams.get("store")).toBe("Carrefour");
    expect(parsedUrl.searchParams.get("sort")).toBe("price_asc");
    expect(parsedUrl.searchParams.get("allStores")).toBe("true");
    expect(parsedUrl.searchParams.get("page")).toBe("2");
    expect(parsedUrl.searchParams.get("limit")).toBe("5");
    expect(parsedUrl.searchParams.get("lang")).toBe("en");

    const headers = init?.headers as Record<string, string>;
    expect(headers["User-Agent"]).toBe("gamige-mcp-test/1.0");
    expect(headers.Accept).toBe("application/json");
  });

  it("caches responses and avoids duplicate upstream calls", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({ counts: { ყველა: 100, dairy: 20 } }),
    );
    const cache = new InMemoryCacheStore({ defaultTtlMs: 60_000 });
    const client = new GamigeApiClient({ cache, fetchFn: fetchMock });

    const first = await client.getCategoryCounts("grocery");
    const second = await client.getCategoryCounts("grocery");

    expect(first).toEqual(second);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rounds lat/lng in branch cache keys so tiny GPS jitter hits cache", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({ branches: [] }),
    );
    const client = new GamigeApiClient({ fetchFn: fetchMock });

    await client.getStoreBranches({ lat: 41.71511, lng: 44.82711, limit: 5 });
    await client.getStoreBranches({ lat: 41.71514, lng: 44.82714, limit: 5 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries /api/fuel when warming_up is true and caches once ready", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ warming_up: true, prices: [] }))
      .mockResolvedValueOnce(jsonResponse({ warming_up: true, prices: [] }))
      .mockResolvedValueOnce(
        jsonResponse({
          warming_up: false,
          cached_at: "2026-12-16T14:48:44.839Z",
          stale: false,
          prices: [
            {
              company: "Lukoil",
              fuel_type: "პრემიუმი",
              grade: "RON 95",
              price: 4.12,
              original_name: "Premium Avangard",
            },
          ],
        }),
      );

    const sleepMock = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();

    const client = new GamigeApiClient({
      fetchFn: fetchMock,
      sleepFn: sleepMock,
      fuelWarmupMaxRetries: 3,
      fuelWarmupRetryDelayMs: 500,
    });

    const result = await client.getFuelPrices();
    expect(result.warming_up).toBe(false);
    expect(result.prices).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sleepMock).toHaveBeenCalledTimes(2);
    expect(sleepMock).toHaveBeenCalledWith(500);

    // Subsequent call should be served from cache
    const cached = await client.getFuelPrices();
    expect(cached.prices).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("returns warming_up response without caching when retries are exhausted", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        jsonResponse({ warming_up: true, prices: [] }),
      );
    const sleepMock = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();

    const client = new GamigeApiClient({
      fetchFn: fetchMock,
      sleepFn: sleepMock,
      fuelWarmupMaxRetries: 2,
      fuelWarmupRetryDelayMs: 100,
    });

    const first = await client.getFuelPrices();
    expect(first.warming_up).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3); // 1 initial + 2 retries

    // Because warming_up response is not cached, another call hits fetch again
    await client.getFuelPrices();
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it.each([401, 403, 404, 500])(
    "returns clean null nutrition structure on /api/analysis/* HTTP %i without throwing",
    async (status) => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("error", { status }));

      const client = new GamigeApiClient({ fetchFn: fetchMock });
      const result = await client.getProductAnalysis("8004123002752");

      expect(result.found).toBe(false);
      expect(result.barcode).toBe("8004123002752");
      expect(result.nutrition).toBeNull();
      expect(result.nutriscore).toBeNull();
      expect(result.nova).toBeNull();
      expect(result.yukaScore).toBeNull();
      expect(result.healthScore).toBeNull();
      expect(result.verdict).toBeNull();
      expect(result.ingredients).toBeNull();
      expect(result.allergens).toEqual([]);
      expect(result.reason).toContain(`HTTP ${status}`);
    },
  );

  it("handles empty body and found:false on /api/analysis/by-name/* gracefully", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("", { status: 200 }))
      .mockResolvedValueOnce(jsonResponse({ found: false }));

    const client = new GamigeApiClient({ fetchFn: fetchMock });

    const empty = await client.getAnalysisByName("Unknown");
    expect(empty.found).toBe(false);
    expect(empty.nutrition).toBeNull();
    expect(empty.reason).toBe("Empty analysis response");

    const notFound = await client.getAnalysisByName("Missing");
    expect(notFound.found).toBe(false);
    expect(notFound.nutrition).toBeNull();
  });

  it("handles /api/search/barcode/{code} returning null product or 404", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ product: null }))
      .mockResolvedValueOnce(new Response("Not found", { status: 404 }));

    const client = new GamigeApiClient({ fetchFn: fetchMock });

    expect(await client.lookupBarcode("0000000000000")).toEqual({ product: null });
    expect(await client.lookupBarcode("1111111111111")).toEqual({ product: null });
  });

  it("returns [] from getProductUrlsSafe on negative ID or upstream error", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("Not Found", { status: 404 }));

    const client = new GamigeApiClient({ fetchFn: fetchMock });

    expect(await client.getProductUrlsSafe("-5")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();

    expect(await client.getProductUrlsSafe("999999")).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("throws typed errors for 429, 500, and timeout", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response("Too many requests", {
          status: 429,
          headers: { "retry-after": "30" },
        }),
      )
      .mockResolvedValueOnce(new Response("Internal error", { status: 500 }))
      .mockRejectedValueOnce(Object.assign(new Error("aborted"), { name: "TimeoutError" }));

    const client = new GamigeApiClient({ fetchFn: fetchMock, timeoutMs: 2500 });

    await expect(client.getTopSavings("ka")).rejects.toSatisfy((err: unknown) => {
      return err instanceof GamigeRateLimitError && err.status === 429 && err.retryAfterSeconds === 30;
    });

    await expect(client.getTopSavings("en")).rejects.toBeInstanceOf(GamigeApiError);
    await expect(client.getTopSavings("ru")).rejects.toBeInstanceOf(GamigeTimeoutError);
  });

  it("throws GamigeUnexpectedResponseError on non-JSON HTML/WAF responses or malformed JSON", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response("<html><body>Just a moment...</body></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
      )
      .mockResolvedValueOnce(
        new Response("{not valid json", {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

    const client = new GamigeApiClient({ fetchFn: fetchMock });

    await expect(client.getCategoryCounts("grocery")).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof GamigeUnexpectedResponseError &&
        err.contentType.includes("text/html") &&
        err.message.includes("non-JSON"),
    );

    await expect(client.getCategoryCounts("pharmacy")).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof GamigeUnexpectedResponseError &&
        err.message.includes("malformed JSON"),
    );
  });

  it("falls back to warm stale cache on transient upstream 500/WAF errors, but still throws on 404", async () => {
    let now = 10_000;
    const cache = new InMemoryCacheStore({
      defaultTtlMs: 1_000,
      staleRetentionMs: 60_000,
      now: () => now,
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ counts: { dairy: 42 } }))
      .mockResolvedValueOnce(new Response("Upstream down", { status: 503 }))
      .mockResolvedValueOnce(
        new Response("<html>Cloudflare</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
      )
      .mockResolvedValueOnce(new Response("Not found", { status: 404 }));

    const client = new GamigeApiClient({
      cache,
      cacheTtls: { categories: 1_000 },
      fetchFn: fetchMock,
    });

    // Populate warm cache
    expect(await client.getCategoryCounts("grocery")).toEqual({
      counts: { dairy: 42 },
    });

    // Expire fresh TTL, upstream returns 503 -> serve stale cache
    now += 2_000;
    expect(await client.getCategoryCounts("grocery")).toEqual({
      counts: { dairy: 42 },
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);

    // Upstream returns HTML WAF challenge -> still serves stale cache
    expect(await client.getCategoryCounts("grocery")).toEqual({
      counts: { dairy: 42 },
    });
    expect(warnSpy).toHaveBeenCalledTimes(2);

    // Non-transient 404 -> still throws
    await expect(client.getCategoryCounts("grocery")).rejects.toBeInstanceOf(
      GamigeApiError,
    );
  });

  it("serves stale cache from getFuelPrices on transient upstream error", async () => {
    let now = 1_000;
    const cache = new InMemoryCacheStore({
      defaultTtlMs: 1_000,
      staleRetentionMs: 60_000,
      now: () => now,
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          warming_up: false,
          prices: [
            {
              company: "Lukoil",
              fuel_type: "პრემიუმი",
              grade: "RON 95",
              price: 4.12,
              original_name: "Premium",
            },
          ],
        }),
      )
      .mockResolvedValueOnce(new Response("Service Unavailable", { status: 503 }));

    const client = new GamigeApiClient({
      cache,
      cacheTtls: { fuel: 1_000 },
      fetchFn: fetchMock,
      sleepFn: async () => {},
    });

    const fresh = await client.getFuelPrices();
    expect(fresh.prices).toHaveLength(1);

    now += 5_000;
    const stale = await client.getFuelPrices();
    expect(stale.prices).toHaveLength(1);
    expect(stale.prices?.[0]?.company).toBe("Lukoil");
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  it("fires alerts on gamige schema drift and 5xx errors, but not on barcode 404", async () => {
    const alertService = new AlertService({
      config: {
        resendApiKey: "re_test",
        to: ["a@example.com"],
        from: "Gamige Alerts <onboarding@resend.dev>",
        cooldownSeconds: 60,
      },
      fetchFn: vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ id: "1" })),
    });
    const notifySpy = vi.spyOn(alertService, "notify");

    const fetchMock = vi
      .fn<typeof fetch>()
      // 1. barcode 404 -> no alert
      .mockResolvedValueOnce(new Response("Not found", { status: 404 }))
      // 2. search schema drift -> critical alert
      .mockResolvedValueOnce(jsonResponse({ items: [] }))
      // 3. upstream 503 -> warning alert
      .mockResolvedValueOnce(new Response("Down", { status: 503 }));

    const client = new GamigeApiClient({
      cache: new InMemoryCacheStore(),
      alertService,
      fetchFn: fetchMock,
    });

    expect(await client.lookupBarcode("0000")).toEqual({ product: null });
    expect(notifySpy).not.toHaveBeenCalled();

    await client.search({ q: "milk" });
    expect(notifySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: "gamige:schema_drift:search",
        severity: "critical",
      }),
    );

    await expect(client.getCategoryCounts("grocery")).rejects.toBeInstanceOf(
      GamigeApiError,
    );
    expect(notifySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: "gamige:upstream_error:503",
        severity: "warning",
      }),
    );

    await alertService.flush();
  });

  it("alerts on schema drift for top-savings, barcode, branches, and product-urls", async () => {
    const alertService = new AlertService({
      config: {
        resendApiKey: "re_test",
        to: ["a@example.com"],
        from: "Gamige Alerts <onboarding@resend.dev>",
        cooldownSeconds: 60,
      },
      fetchFn: vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ id: "1" })),
    });
    const notifySpy = vi.spyOn(alertService, "notify");

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ items: [] })) // top-savings drift
      .mockResolvedValueOnce(jsonResponse({ item: null })) // barcode drift
      .mockResolvedValueOnce(jsonResponse({ locations: [] })) // branches drift
      .mockResolvedValueOnce(jsonResponse({ links: [] })); // product-urls drift

    const client = new GamigeApiClient({
      cache: new InMemoryCacheStore(),
      alertService,
      fetchFn: fetchMock,
    });

    await client.getTopSavings("ka");
    await client.lookupBarcode("1234567890123");
    await client.getStoreBranches({ lat: 41.71, lng: 44.82 });
    expect(await client.getProductUrlsSafe("7541")).toEqual([]);

    const keys = notifySpy.mock.calls.map((c) => c[0].dedupeKey);
    expect(keys).toEqual([
      "gamige:schema_drift:top-savings",
      "gamige:schema_drift:barcode",
      "gamige:schema_drift:branches",
      "gamige:schema_drift:product-urls",
    ]);
    await alertService.flush();
  });

  it("alerts critically on collection 404/401/405 while keeping resource 404 quiet, and covers analysis & fuel warmup alerts", async () => {
    const alertService = new AlertService({
      config: {
        resendApiKey: "re_test",
        to: ["a@example.com"],
        from: "Gamige Alerts <onboarding@resend.dev>",
        cooldownSeconds: 60,
      },
      fetchFn: vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ id: "1" })),
    });
    const notifySpy = vi.spyOn(alertService, "notify");

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 })) // /api/search collection 404 -> critical
      .mockResolvedValueOnce(new Response("Unauthorized", { status: 401 })) // /api/fuel 401 -> critical
      .mockResolvedValueOnce(new Response("Method Not Allowed", { status: 405 })) // /api/mobile-operators 405 -> critical
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 })) // /api/compare/{id} resource 404 -> quiet
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 })) // /api/product/{id}/urls resource 404 -> quiet
      .mockResolvedValueOnce(new Response("Unauthorized", { status: 401 })) // /api/analysis/* 401 -> quiet
      .mockResolvedValueOnce(new Response("Forbidden", { status: 403 })) // /api/analysis/* 403 -> quiet
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 })) // /api/analysis/* 404 -> quiet
      .mockResolvedValueOnce(new Response("Server Error", { status: 500 })) // /api/analysis/* 500 -> warning
      .mockResolvedValueOnce(new Response("Method Not Allowed", { status: 405 })) // /api/analysis/* 405 -> critical
      .mockResolvedValueOnce(new Response("<html>waf</html>", { status: 200, headers: { "content-type": "text/html" } })) // /api/analysis/* non-JSON -> critical
      .mockResolvedValueOnce(new Response("{bad json", { status: 200, headers: { "content-type": "application/json" } })) // /api/analysis/* malformed -> critical
      .mockResolvedValueOnce(jsonResponse({ warming_up: true, prices: [] })) // fuel attempt 1
      .mockResolvedValueOnce(jsonResponse({ warming_up: true, prices: [] })); // fuel attempt 2 -> warning

    const client = new GamigeApiClient({
      cache: new InMemoryCacheStore(),
      alertService,
      fetchFn: fetchMock,
      sleepFn: async () => {},
      fuelWarmupMaxRetries: 1,
      fuelWarmupRetryDelayMs: 0,
    });

    await expect(client.search({ q: "milk" })).rejects.toBeInstanceOf(GamigeApiError);
    await expect(client.getFuelPrices()).rejects.toBeInstanceOf(GamigeApiError);
    await expect(client.getMobileOperators()).rejects.toBeInstanceOf(GamigeApiError);

    // Resource 404s stay quiet
    await expect(client.compareProduct("missing")).rejects.toBeInstanceOf(GamigeApiError);
    expect(await client.getProductUrlsSafe("missing")).toEqual([]);

    // Analysis 401/403/404 stay quiet; 500/405/non-JSON/malformed alert without throwing
    expect((await client.getProductAnalysis("1")).found).toBe(false);
    expect((await client.getProductAnalysis("2")).found).toBe(false);
    expect((await client.getProductAnalysis("3")).found).toBe(false);
    expect((await client.getProductAnalysis("4")).found).toBe(false);
    expect((await client.getProductAnalysis("5")).found).toBe(false);
    expect((await client.getProductAnalysis("6")).found).toBe(false);
    expect((await client.getProductAnalysis("7")).found).toBe(false);

    // Stuck fuel warming_up -> warning alert
    const fuelRes = await client.getFuelPrices();
    expect(fuelRes.warming_up).toBe(true);

    const events = notifySpy.mock.calls.map((c) => ({
      dedupeKey: c[0].dedupeKey,
      severity: c[0].severity,
    }));
    expect(events).toEqual([
      { dedupeKey: "gamige:contract_error:/api/search:404", severity: "critical" },
      { dedupeKey: "gamige:contract_error:/api/fuel:401", severity: "critical" },
      { dedupeKey: "gamige:contract_error:/api/mobile-operators:405", severity: "critical" },
      { dedupeKey: "gamige:upstream_error:500", severity: "warning" },
      { dedupeKey: "gamige:contract_error:/api/analysis/*:405", severity: "critical" },
      { dedupeKey: "gamige:unexpected_response:/api/analysis/*", severity: "critical" },
      { dedupeKey: "gamige:unexpected_response:/api/analysis/*", severity: "critical" },
      { dedupeKey: "gamige:fuel_warming_up", severity: "warning" },
    ]);
    await alertService.flush();
  });
});
