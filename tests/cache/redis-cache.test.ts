import { describe, expect, it, vi } from "vitest";
import { InMemoryCacheStore } from "../../src/cache/memory-cache.js";
import { TieredRedisCacheStore } from "../../src/cache/redis-cache.js";

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("TieredRedisCacheStore", () => {
  it("returns L1 hit without calling Redis", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResp({ result: "OK" }));
    const cache = new TieredRedisCacheStore({
      l1: new InMemoryCacheStore({ defaultTtlMs: 60_000 }),
      redis: { url: "https://redis.example.com", token: "tok" },
      fetchFn: fetchMock,
    });

    await cache.set("gamige:search:q=milk", { results: [{ id: "1" }] }, 60_000);
    await cache.flush();
    fetchMock.mockClear();

    const value = await cache.get<{ results: Array<{ id: string }> }>("gamige:search:q=milk");
    expect(value).toEqual({ results: [{ id: "1" }] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads legacy unwrapped JSON from Redis L2 on L1 miss and hydrates L1 (and supports getStale)", async () => {
    const l1 = new InMemoryCacheStore({ defaultTtlMs: 60_000 });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResp({ result: JSON.stringify({ items: [{ name: "Milk" }] }) }));

    const cache = new TieredRedisCacheStore({
      l1,
      redis: { url: "https://redis.example.com/", token: "tok" },
      fetchFn: fetchMock,
    });

    const first = await cache.get<{ items: Array<{ name: string }> }>("dazoge:search:q=milk");
    expect(first).toEqual({ items: [{ name: "Milk" }] });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const body = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body));
    expect(body).toEqual(["GET", "mcp:cache:dazoge:search:q=milk"]);

    // Subsequent read hits hydrated L1
    const second = await cache.get<{ items: Array<{ name: string }> }>("dazoge:search:q=milk");
    expect(second).toEqual({ items: [{ name: "Milk" }] });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Cold L1 getStale also reads legacy unwrapped JSON cleanly
    const coldFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResp({ result: JSON.stringify({ items: [{ name: "Cheese" }] }) }));
    const coldCache = new TieredRedisCacheStore({
      l1: new InMemoryCacheStore({ defaultTtlMs: 60_000 }),
      redis: { url: "https://redis.example.com/", token: "tok" },
      fetchFn: coldFetch,
    });
    expect(await coldCache.getStale("dazoge:search:q=cheese")).toEqual({
      items: [{ name: "Cheese" }],
    });
  });

  it("skips L2 Redis write for empty dazoge search payloads and wraps non-empty payloads with PX = l2Ttl + staleRetentionMs", async () => {
    const nowMs = 1_700_000_000_000;
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResp({ result: "OK" }));
    const l1 = new InMemoryCacheStore({ defaultTtlMs: 60_000, now: () => nowMs });
    const cache = new TieredRedisCacheStore({
      l1,
      redis: { url: "https://redis.example.com", token: "tok" },
      fetchFn: fetchMock,
      now: () => nowMs,
    });

    await cache.set("dazoge:search:q=throttled", { q: "throttled", page: 1, items: [], hasMore: false }, 30_000);
    await cache.flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await l1.get("dazoge:search:q=throttled")).toEqual({
      q: "throttled",
      page: 1,
      items: [],
      hasMore: false,
    });

    // Non-empty search writes wrapped { __v: 1, value, expiresAt } with PX = 900_000 + 3_600_000 = 4_500_000
    await cache.set("dazoge:search:q=ok", { q: "ok", page: 1, items: [{ name: "Milk" }], hasMore: false }, 180_000);
    await cache.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body)) as string[];
    expect(body[0]).toBe("SET");
    expect(body[1]).toBe("mcp:cache:dazoge:search:q=ok");
    expect(JSON.parse(body[2]!)).toEqual({
      __v: 1,
      value: { q: "ok", page: 1, items: [{ name: "Milk" }], hasMore: false },
      expiresAt: nowMs + 900_000,
    });
    expect(body[3]).toBe("PX");
    expect(body[4]).toBe("4500000");
  });

  it("expires wrapped Redis entries in get() while returning stale values in cold-start getStale()", async () => {
    let clock = 1_000_000;
    const envelope = JSON.stringify({
      __v: 1,
      value: { items: [{ name: "Butter" }] },
      expiresAt: clock + 10_000,
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => jsonResp({ result: envelope }));

    const cache = new TieredRedisCacheStore({
      l1: new InMemoryCacheStore({ defaultTtlMs: 180_000, now: () => clock }),
      redis: { url: "https://redis.example.com", token: "tok" },
      fetchFn: fetchMock,
      now: () => clock,
    });

    clock += 10_000; // now === expiresAt
    expect(await cache.get("dazoge:search:q=butter")).toBeUndefined();
    expect(await cache.getStale("dazoge:search:q=butter")).toEqual({
      items: [{ name: "Butter" }],
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("hydrates L1 with exact remaining TTL from wrapped Redis entry so L1 expires in sync with L2", async () => {
    let clock = 2_000_000;
    const envelope = JSON.stringify({
      __v: 1,
      value: { results: [{ id: "m1" }] },
      expiresAt: clock + 5_000,
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => jsonResp({ result: envelope }));

    const l1 = new InMemoryCacheStore({ defaultTtlMs: 180_000, now: () => clock });
    const cache = new TieredRedisCacheStore({
      l1,
      redis: { url: "https://redis.example.com", token: "tok" },
      fetchFn: fetchMock,
      now: () => clock,
    });

    clock += 3_000; // 2_000ms remaining
    expect(await cache.get("gamige:search:q=milk")).toEqual({ results: [{ id: "m1" }] });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    clock += 1_500; // 500ms remaining -> still L1 hit
    expect(await cache.get("gamige:search:q=milk")).toEqual({ results: [{ id: "m1" }] });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    clock += 600; // 100ms past expiresAt -> L1 expired AND Redis entry expired
    expect(await cache.get("gamige:search:q=milk")).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not block set() on slow Redis writes and awaits pending writes in flush()", async () => {
    let resolveWrite!: (resp: Response) => void;
    const writePromise = new Promise<Response>((resolve) => {
      resolveWrite = resolve;
    });
    let writeFinished = false;
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(() => writePromise);

    const cache = new TieredRedisCacheStore({
      l1: new InMemoryCacheStore({ defaultTtlMs: 60_000 }),
      redis: { url: "https://redis.example.com", token: "tok" },
      fetchFn: fetchMock,
      setTimeoutMs: 2_000,
    });

    // set() must resolve immediately before Redis responds
    await cache.set("gamige:product:1", { id: "1" }, 60_000);
    expect(await cache.get("gamige:product:1")).toEqual({ id: "1" });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const flushPromise = cache.flush(1_500).then(() => {
      writeFinished = true;
    });
    await Promise.resolve();
    expect(writeFinished).toBe(false);

    resolveWrite(jsonResp({ result: "OK" }));
    await flushPromise;
    expect(writeFinished).toBe(true);
  });

  it("bounds flush() duration with timeoutMs when Redis write hangs", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(() => new Promise<Response>(() => {}));
    const cache = new TieredRedisCacheStore({
      l1: new InMemoryCacheStore({ defaultTtlMs: 60_000 }),
      redis: { url: "https://redis.example.com", token: "tok" },
      fetchFn: fetchMock,
      setTimeoutMs: 5_000,
    });

    await cache.set("gamige:product:hang", { id: "hang" }, 60_000);
    const started = Date.now();
    await cache.flush(30);
    expect(Date.now() - started).toBeLessThan(500);
    warnSpy.mockRestore();
  });

  it("handles Redis errors non-fatally and clear() only clears L1", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error("Redis down"));
    const l1 = new InMemoryCacheStore({ defaultTtlMs: 60_000 });
    const cache = new TieredRedisCacheStore({
      l1,
      redis: { url: "https://redis.example.com", token: "tok" },
      fetchFn: fetchMock,
    });

    expect(await cache.get("gamige:search:q=tea")).toBeUndefined();
    await cache.set("gamige:search:q=tea", { results: [{ id: "t1" }] }, 60_000);
    await cache.flush();
    expect(await cache.get("gamige:search:q=tea")).toEqual({ results: [{ id: "t1" }] });

    const callsBeforeClear = fetchMock.mock.calls.length;
    await cache.clear();
    expect(fetchMock).toHaveBeenCalledTimes(callsBeforeClear);
    expect(await l1.get("gamige:search:q=tea")).toBeUndefined();
    warnSpy.mockRestore();
  });

  it("skips L2 Redis write for empty impex search payloads and persists non-empty with 15m TTL", async () => {
    const nowMs = 1_700_000_000_000;
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResp({ result: "OK" }));
    const l1 = new InMemoryCacheStore({ defaultTtlMs: 60_000, now: () => nowMs });
    const cache = new TieredRedisCacheStore({
      l1,
      redis: { url: "https://redis.example.com", token: "tok" },
      fetchFn: fetchMock,
      now: () => nowMs,
    });

    await cache.set(
      "impex:search:q=empty",
      { products: [], totalCount: 0, pageNumber: 1, pageSize: 60, totalPages: 0 },
      30_000,
    );
    await cache.flush();
    expect(fetchMock).not.toHaveBeenCalled();

    await cache.set(
      "impex:search:q=ibuprofen",
      {
        products: [{ productId: 1, name: "Ibuprofen" }],
        totalCount: 1,
        pageNumber: 1,
        pageSize: 60,
        totalPages: 1,
      },
      180_000,
    );
    await cache.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body)) as string[];
    expect(body[0]).toBe("SET");
    expect(body[1]).toBe("mcp:cache:impex:search:q=ibuprofen");
    expect(JSON.parse(body[2]!).expiresAt).toBe(nowMs + 900_000);
    expect(body[4]).toBe("4500000");
  });

  it("skips L2 Redis write for empty impex branch/stock arrays and persists non-empty with exact TTLs", async () => {
    const nowMs = 1_700_000_000_000;
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => jsonResp({ result: "OK" }));
    const l1 = new InMemoryCacheStore({ defaultTtlMs: 60_000, now: () => nowMs });
    const cache = new TieredRedisCacheStore({
      l1,
      redis: { url: "https://redis.example.com", token: "tok" },
      fetchFn: fetchMock,
      now: () => nowMs,
    });

    await cache.set("impex:branches:all", [], 60_000);
    await cache.set("impex:stock:999999999", [], 60_000);
    await cache.flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await l1.get("impex:branches:all")).toEqual([]);
    expect(await l1.get("impex:stock:999999999")).toEqual([]);

    await cache.set("impex:branches:all", [{ id: 52, name: "N68" }], 14_400_000);
    await cache.set("impex:stock:444966", [{ id: 52, name: "N68" }], 180_000);
    await cache.flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const body1 = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body)) as string[];
    expect(body1[1]).toBe("mcp:cache:impex:branches:all");
    expect(JSON.parse(body1[2]!).expiresAt).toBe(nowMs + 14_400_000);
    expect(body1[4]).toBe(String(14_400_000 + 3_600_000));

    const body2 = JSON.parse(String(fetchMock.mock.calls[1]![1]?.body)) as string[];
    expect(body2[1]).toBe("mcp:cache:impex:stock:444966");
    expect(JSON.parse(body2[2]!).expiresAt).toBe(nowMs + 180_000);
    expect(body2[4]).toBe(String(180_000 + 3_600_000));
  });
});
