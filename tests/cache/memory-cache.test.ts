import { describe, expect, it } from "vitest";
import { NoopCacheStore } from "../../src/cache/cache-store.js";
import { InMemoryCacheStore } from "../../src/cache/memory-cache.js";

describe("InMemoryCacheStore", () => {
  it("stores, retrieves, deletes, and clears values", async () => {
    let now = 1000;
    const cache = new InMemoryCacheStore({ defaultTtlMs: 5000, now: () => now });

    await cache.set("a", { price: 12.95 });
    expect(await cache.get<{ price: number }>("a")).toEqual({ price: 12.95 });
    expect(cache.size).toBe(1);

    await cache.delete("a");
    expect(await cache.get("a")).toBeUndefined();
    expect(cache.size).toBe(0);

    await cache.set("x", 1);
    await cache.set("y", 2);
    await cache.clear();
    expect(cache.size).toBe(0);
  });

  it("expires entries based on default and per-entry TTL", async () => {
    let now = 10_000;
    const cache = new InMemoryCacheStore({ defaultTtlMs: 1_000, now: () => now });

    await cache.set("short", "v1");
    await cache.set("long", "v2", 5_000);

    now += 999;
    expect(await cache.get("short")).toBe("v1");
    expect(await cache.get("long")).toBe("v2");

    now += 1;
    expect(await cache.get("short")).toBeUndefined();
    expect(await cache.get("long")).toBe("v2");

    now += 4_000;
    expect(await cache.get("long")).toBeUndefined();
  });

  it("does not store entries when TTL <= 0 and removes existing key", async () => {
    const cache = new InMemoryCacheStore({ defaultTtlMs: 1_000 });
    await cache.set("k", "value");
    await cache.set("k", "updated", 0);
    expect(await cache.get("k")).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it("evicts least-recently-used entry when maxEntries is exceeded", async () => {
    let now = 0;
    const cache = new InMemoryCacheStore({
      defaultTtlMs: 10_000,
      maxEntries: 2,
      now: () => now,
    });

    await cache.set("first", 1);
    await cache.set("second", 2);
    // Access "first" so "second" becomes LRU
    expect(await cache.get("first")).toBe(1);

    await cache.set("third", 3);
    expect(await cache.get("second")).toBeUndefined();
    expect(await cache.get("first")).toBe(1);
    expect(await cache.get("third")).toBe(3);
  });

  it("prunes expired entries and returns count removed", async () => {
    let now = 1_000;
    const cache = new InMemoryCacheStore({ defaultTtlMs: 500, now: () => now });

    await cache.set("k1", 1, 200);
    await cache.set("k2", 2, 400);
    await cache.set("k3", 3, 1_000);

    now += 450;
    expect(cache.prune()).toBe(2);
    expect(cache.size).toBe(1);
    expect(await cache.get("k3")).toBe(3);
  });

  it("retains expired entries via getStale within staleRetentionMs and clears on delete/clear", async () => {
    let now = 1_000;
    const cache = new InMemoryCacheStore({
      defaultTtlMs: 500,
      staleRetentionMs: 5_000,
      now: () => now,
    });

    await cache.set("k1", { ok: true });
    await cache.set("k2", { ok: false });

    // Advance past fresh TTL but inside staleRetentionMs
    now += 600;
    expect(await cache.get("k1")).toBeUndefined();
    expect(await cache.getStale<{ ok: boolean }>("k1")).toEqual({ ok: true });

    // Delete removes stale entry too
    await cache.delete("k2");
    expect(await cache.getStale("k2")).toBeUndefined();

    // Advance past staleRetentionMs -> stale expires too
    now += 5_000;
    expect(await cache.getStale("k1")).toBeUndefined();

    // Clear empties stale entries too
    await cache.set("k3", "v3");
    await cache.clear();
    expect(await cache.getStale("k3")).toBeUndefined();
  });
});

describe("NoopCacheStore", () => {
  it("always misses on get", async () => {
    const cache = new NoopCacheStore();
    await cache.set("k", "v", 10_000);
    expect(await cache.get("k")).toBeUndefined();
    await cache.delete("k");
    await cache.clear();
  });
});
