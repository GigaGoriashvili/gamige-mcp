import { describe, expect, it, vi } from "vitest";
import { InMemoryCacheStore } from "../../src/cache/memory-cache.js";
import { DazogeApiClient } from "../../src/client/dazoge-client.js";
import {
  buildDazogeProductUrl,
  extractDazogeProductId,
  isStandardBarcode,
  makeDazogeCompositeId,
  parseCompositeProductId,
  tetriToGel,
} from "../../src/client/dazoge-types.js";
import {
  DazogeRateLimitError,
  DazogeUnexpectedResponseError,
} from "../../src/client/errors.js";
import { AlertService } from "../../src/monitoring/alerts.js";

function jsonResp(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

describe("dazoge-types helpers", () => {
  it("converts tetri integers to GEL cleanly", () => {
    expect(tetriToGel(199)).toBe(1.99);
    expect(tetriToGel(539)).toBe(5.39);
    expect(tetriToGel(0)).toBe(0);
    expect(tetriToGel(1000)).toBe(10);
  });

  it("extracts product IDs and distinguishes standard barcodes from synthetic IDs", () => {
    expect(extractDazogeProductId("/product/4860051004237/სანტე-მაწონი")).toBe(
      "4860051004237",
    );
    expect(extractDazogeProductId("/product/nikora_NKR3045477/item")).toBe(
      "nikora_NKR3045477",
    );
    expect(extractDazogeProductId("/invalid")).toBeNull();

    expect(isStandardBarcode("4860051004237")).toBe(true);
    expect(isStandardBarcode("90162718")).toBe(true);
    expect(isStandardBarcode("nikora_NKR3045477")).toBe(false);

    expect(makeDazogeCompositeId("4860051004237")).toBe("dazoge:4860051004237");
    expect(makeDazogeCompositeId("dazoge:4860051004237")).toBe("dazoge:4860051004237");

    expect(parseCompositeProductId("dazoge:4860051004237")).toEqual({
      source: "dazoge",
      rawId: "4860051004237",
    });
    expect(parseCompositeProductId("nikora_NKR3045477")).toEqual({
      source: "dazoge",
      rawId: "nikora_NKR3045477",
    });
    expect(parseCompositeProductId("sufta_saxli_12345")).toEqual({
      source: "dazoge",
      rawId: "sufta_saxli_12345",
    });
    expect(parseCompositeProductId("8000v_6720")).toEqual({
      source: "dazoge",
      rawId: "8000v_6720",
    });
    expect(parseCompositeProductId("7541")).toEqual({
      source: "gamige",
      rawId: "7541",
    });

    expect(buildDazogeProductUrl("https://dazoge.info/", "/product/1/abc")).toBe(
      "https://dazoge.info/product/1/abc",
    );
  });
});

describe("DazogeApiClient", () => {
  it("short-circuits empty search queries without making an HTTP request", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = new DazogeApiClient({ fetchFn: fetchMock });

    const res = await client.search({ q: "   " });
    expect(res).toEqual({ q: "", page: 1, items: [], hasMore: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("queries /api/search.json with q, page, store and caches results with dazoge: prefix", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ q: "რძე", page: 2, items: [], hasMore: false }),
    );
    const cache = new InMemoryCacheStore({ defaultTtlMs: 60_000 });
    const client = new DazogeApiClient({
      cache,
      cacheTtls: { product: 1000 },
      fetchFn: fetchMock,
    });

    await client.search({ q: "რძე", page: 2, store: "nikora" });
    await client.search({ q: "რძე", page: 2, store: "nikora" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(url.pathname).toBe("/api/search.json");
    expect(url.searchParams.get("q")).toBe("რძე");
    expect(url.searchParams.get("page")).toBe("2");
    expect(url.searchParams.get("store")).toBe("nikora");
  });

  it("returns null on HTTP 404 from /api/product/{id}.json and caches the negative lookup", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResp({ error: "not_found" }, 404));
    const cache = new InMemoryCacheStore({ defaultTtlMs: 60_000 });
    const client = new DazogeApiClient({
      cache,
      cacheTtls: { product: 1000 },
      fetchFn: fetchMock,
    });

    expect(await client.getProduct("00000000")).toBeNull();
    expect(await client.getProduct("00000000")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("serves stale cache on transient errors (429 / HTML WAF)", async () => {
    let now = 1000;
    const cache = new InMemoryCacheStore({
      defaultTtlMs: 1000,
      staleRetentionMs: 60_000,
      now: () => now,
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResp({
          name: "სანტე-მაწონი",
          href: "/product/4860051004237/x",
          prices: [{ store_name: "გუდვილი", price: 199, old_price: 355 }],
        }),
      )
      .mockResolvedValueOnce(new Response("<html>WAF</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }))
      .mockResolvedValueOnce(new Response("Too many requests", { status: 429 }));

    const client = new DazogeApiClient({
      cache,
      cacheTtls: { product: 1000 },
      fetchFn: fetchMock,
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const fresh = await client.getProduct("4860051004237");
    expect(fresh?.name).toBe("სანტე-მაწონი");

    now = 5000; // expired TTL, within stale retention
    const stale1 = await client.getProduct("4860051004237");
    expect(stale1?.name).toBe("სანტე-მაწონი");

    const stale2 = await client.getProduct("4860051004237");
    expect(stale2?.name).toBe("სანტე-მაწონი");

    expect(warnSpy).toHaveBeenCalledTimes(2);
    warnSpy.mockRestore();
  });

  it("throws DazogeRateLimitError and DazogeUnexpectedResponseError when no cache is present", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("Rate limit", { status: 429 }))
      .mockResolvedValueOnce(
        new Response("<html>Challenge</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
      );
    const client = new DazogeApiClient({
      cache: new InMemoryCacheStore(),
      fetchFn: fetchMock,
    });

    await expect(client.search({ q: "milk" })).rejects.toBeInstanceOf(
      DazogeRateLimitError,
    );
    await expect(client.search({ q: "bread" })).rejects.toBeInstanceOf(
      DazogeUnexpectedResponseError,
    );
  });

  it("fires alerts on schema drift, float price drift, and WAF errors, but not on 404", async () => {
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
      // 1. 404 -> no alert
      .mockResolvedValueOnce(jsonResp({ error: "not_found" }, 404))
      // 2. schema drift -> critical alert
      .mockResolvedValueOnce(jsonResp({ products: [] }))
      // 3. float price unit drift -> warning alert
      .mockResolvedValueOnce(
        jsonResp({
          items: [
            { name: "Milk", price: 5.39, href: "/product/1/m", store: { name: "გვირილა" } },
          ],
        }),
      )
      // 4. WAF HTML -> critical alert
      .mockResolvedValueOnce(
        new Response("<html>WAF</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
      );

    const client = new DazogeApiClient({
      cache: new InMemoryCacheStore(),
      alertService,
      fetchFn: fetchMock,
    });

    await client.getProduct("missing-id");
    expect(notifySpy).not.toHaveBeenCalled();

    await client.search({ q: "milk" });
    expect(notifySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: "dazoge:schema_drift:search",
        severity: "critical",
      }),
    );

    await client.search({ q: "bread" });
    expect(notifySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: "dazoge:price_unit_drift",
        severity: "warning",
      }),
    );

    await expect(client.search({ q: "tea" })).rejects.toBeInstanceOf(
      DazogeUnexpectedResponseError,
    );
    expect(notifySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: "dazoge:unexpected_response:/api/search.json",
        severity: "critical",
      }),
    );

    await alertService.flush();
  });
});
