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
    fetchMock.mockClear();

    const value = await cache.get<{ results: Array<{ id: string }> }>("gamige:search:q=milk");
    expect(value).toEqual({ results: [{ id: "1" }] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads from Redis L2 on L1 miss and hydrates L1", async () => {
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
  });

  it("skips L2 Redis write for empty dazoge search payloads but keeps them in L1", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResp({ result: "OK" }));
    const l1 = new InMemoryCacheStore({ defaultTtlMs: 60_000 });
    const cache = new TieredRedisCacheStore({
      l1,
      redis: { url: "https://redis.example.com", token: "tok" },
      fetchFn: fetchMock,
    });

    await cache.set("dazoge:search:q=throttled", { q: "throttled", page: 1, items: [], hasMore: false }, 30_000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await l1.get("dazoge:search:q=throttled")).toEqual({
      q: "throttled",
      page: 1,
      items: [],
      hasMore: false,
    });

    // Non-empty search writes to Redis with at least 15min (900_000ms) TTL
    await cache.set("dazoge:search:q=ok", { q: "ok", page: 1, items: [{ name: "Milk" }], hasMore: false }, 180_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body));
    expect(body[0]).toBe("SET");
    expect(body[1]).toBe("mcp:cache:dazoge:search:q=ok");
    expect(body[3]).toBe("PX");
    expect(body[4]).toBe("900000");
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
    expect(await cache.get("gamige:search:q=tea")).toEqual({ results: [{ id: "t1" }] });

    const callsBeforeClear = fetchMock.mock.calls.length;
    await cache.clear();
    expect(fetchMock).toHaveBeenCalledTimes(callsBeforeClear);
    expect(await l1.get("gamige:search:q=tea")).toBeUndefined();
    warnSpy.mockRestore();
  });
});
