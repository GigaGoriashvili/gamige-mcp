import type { CacheStore } from "./cache-store.js";
import { InMemoryCacheStore } from "./memory-cache.js";

export interface RedisCacheConfig {
  url: string;
  token: string;
}

export interface TieredRedisCacheOptions {
  l1?: CacheStore;
  redis?: RedisCacheConfig | null;
  keyPrefix?: string;
  requestTimeoutMs?: number;
  setTimeoutMs?: number;
  staleRetentionMs?: number;
  maxValueBytes?: number;
  l2TtlResolver?: (key: string, ttlMs: number) => number;
  shouldWriteL2?: (key: string, value: unknown) => boolean;
  fetchFn?: typeof fetch;
  now?: () => number;
}

interface RedisCacheEnvelope<T> {
  __v: 1;
  value: T;
  expiresAt: number;
}

const DEFAULT_KEY_PREFIX = "mcp:cache:";
const DEFAULT_REQUEST_TIMEOUT_MS = 1_500;
const DEFAULT_SET_TIMEOUT_MS = 600;
const DEFAULT_STALE_RETENTION_MS = 3_600_000;
const DEFAULT_MAX_VALUE_BYTES = 256_000;
const DEFAULT_SEARCH_L2_MIN_TTL_MS = 900_000;

function defaultL2TtlResolver(key: string, ttlMs: number): number {
  if (key.includes(":search:")) {
    return Math.max(ttlMs, DEFAULT_SEARCH_L2_MIN_TTL_MS);
  }
  return ttlMs;
}

function defaultShouldWriteL2(key: string, value: unknown): boolean {
  // Never persist empty dazoge search results in L2 Redis (may be transient soft-throttling).
  if (key.startsWith("dazoge:search:") && value && typeof value === "object") {
    const items = (value as { items?: unknown }).items;
    if (Array.isArray(items) && items.length === 0) {
      return false;
    }
  }
  // Never persist empty impex search results in L2 Redis (site is in test mode; avoid poisoning L2).
  if (key.startsWith("impex:search:") && value && typeof value === "object") {
    const products = (value as { products?: unknown }).products;
    if (Array.isArray(products) && products.length === 0) {
      return false;
    }
  }
  // Never persist empty impex branch or stock arrays in L2 Redis.
  if (
    (key === "impex:branches:all" || key.startsWith("impex:stock:")) &&
    Array.isArray(value) &&
    value.length === 0
  ) {
    return false;
  }
  return true;
}

function unpackRedisPayload<T>(raw: string): { value: T; expiresAt: number | null } {
  const parsed: unknown = JSON.parse(raw);
  if (
    parsed !== null &&
    typeof parsed === "object" &&
    !Array.isArray(parsed) &&
    (parsed as Record<string, unknown>).__v === 1 &&
    typeof (parsed as Record<string, unknown>).expiresAt === "number" &&
    "value" in parsed
  ) {
    const env = parsed as RedisCacheEnvelope<T>;
    return { value: env.value, expiresAt: env.expiresAt };
  }
  // Backwards-compatible fallback for legacy unwrapped JSON entries stored during rollout.
  return { value: parsed as T, expiresAt: null };
}

/**
 * Lightweight two-tier cache: fast in-memory L1 backed by optional Upstash Redis REST L2.
 * All Redis errors are non-fatal so upstream serving continues smoothly during outages.
 * `clear()` intentionally clears L1 only and never flushes shared Redis state.
 */
export class TieredRedisCacheStore implements CacheStore {
  private readonly l1: CacheStore;
  private readonly redis: RedisCacheConfig | null;
  private readonly keyPrefix: string;
  private readonly requestTimeoutMs: number;
  private readonly setTimeoutMs: number;
  private readonly staleRetentionMs: number;
  private readonly maxValueBytes: number;
  private readonly l2TtlResolver: (key: string, ttlMs: number) => number;
  private readonly shouldWriteL2: (key: string, value: unknown) => boolean;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly pendingWrites = new Set<Promise<void>>();

  constructor(options: TieredRedisCacheOptions = {}) {
    this.l1 = options.l1 ?? new InMemoryCacheStore();
    this.redis = options.redis
      ? {
          url: options.redis.url.replace(/\/+$/, ""),
          token: options.redis.token,
        }
      : null;
    this.keyPrefix = options.keyPrefix ?? DEFAULT_KEY_PREFIX;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.setTimeoutMs = options.setTimeoutMs ?? DEFAULT_SET_TIMEOUT_MS;
    this.staleRetentionMs = Math.max(
      0,
      options.staleRetentionMs ?? DEFAULT_STALE_RETENTION_MS,
    );
    this.maxValueBytes = options.maxValueBytes ?? DEFAULT_MAX_VALUE_BYTES;
    this.l2TtlResolver = options.l2TtlResolver ?? defaultL2TtlResolver;
    this.shouldWriteL2 = options.shouldWriteL2 ?? defaultShouldWriteL2;
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.now = options.now ?? (() => Date.now());
  }

  private fullKey(key: string): string {
    return `${this.keyPrefix}${key}`;
  }

  private async runRedisCommand(
    command: unknown[],
    timeoutMs: number = this.requestTimeoutMs,
  ): Promise<unknown> {
    if (!this.redis) {
      return undefined;
    }
    const response = await this.fetchFn(this.redis.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.redis.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      throw new Error(`Upstash Redis cache returned HTTP ${response.status}`);
    }
    const data = (await response.json()) as { result?: unknown; error?: string };
    if (data.error) {
      throw new Error(`Upstash Redis cache error: ${data.error}`);
    }
    return data.result;
  }

  async get<T>(key: string): Promise<T | undefined> {
    const l1Hit = await this.l1.get<T>(key);
    if (l1Hit !== undefined) {
      return l1Hit;
    }
    if (!this.redis) {
      return undefined;
    }

    try {
      const result = await this.runRedisCommand(["GET", this.fullKey(key)]);
      if (typeof result !== "string" || result.length === 0) {
        return undefined;
      }
      const unpacked = unpackRedisPayload<T>(result);
      if (unpacked.expiresAt !== null) {
        const remainingMs = unpacked.expiresAt - this.now();
        if (remainingMs <= 0) {
          return undefined;
        }
        await this.l1.set(key, unpacked.value, remainingMs);
      } else {
        await this.l1.set(key, unpacked.value);
      }
      return unpacked.value;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.warn(`[redis-cache] GET failed for ${key}: ${msg}`);
      return undefined;
    }
  }

  async getStale<T>(key: string): Promise<T | undefined> {
    if (this.l1.getStale) {
      const l1Stale = await this.l1.getStale<T>(key);
      if (l1Stale !== undefined) {
        return l1Stale;
      }
    }
    if (!this.redis) {
      return undefined;
    }

    try {
      const result = await this.runRedisCommand(["GET", this.fullKey(key)]);
      if (typeof result !== "string" || result.length === 0) {
        return undefined;
      }
      const unpacked = unpackRedisPayload<T>(result);
      return unpacked.value;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.warn(`[redis-cache] stale GET failed for ${key}: ${msg}`);
      return undefined;
    }
  }

  async set<T>(key: string, value: T, ttlMs?: number): Promise<void> {
    await this.l1.set(key, value, ttlMs);
    if (!this.redis) {
      return;
    }
    if (ttlMs !== undefined && ttlMs <= 0) {
      return;
    }
    if (!this.shouldWriteL2(key, value)) {
      return;
    }

    const baseTtl = ttlMs ?? DEFAULT_SEARCH_L2_MIN_TTL_MS;
    const l2Ttl = Math.max(1, Math.round(this.l2TtlResolver(key, baseTtl)));
    const expiresAt = this.now() + l2Ttl;
    const redisPx = l2Ttl + this.staleRetentionMs;

    const envelope: RedisCacheEnvelope<T> = {
      __v: 1,
      value,
      expiresAt,
    };

    let serialized: string;
    try {
      serialized = JSON.stringify(envelope);
    } catch {
      return;
    }
    if (Buffer.byteLength(serialized, "utf8") > this.maxValueBytes) {
      return;
    }

    const writeTask = this.runRedisCommand(
      ["SET", this.fullKey(key), serialized, "PX", String(redisPx)],
      this.setTimeoutMs,
    )
      .then(() => undefined)
      .catch((error) => {
        const msg = error instanceof Error ? error.message : String(error);
        console.warn(`[redis-cache] SET failed for ${key}: ${msg}`);
      })
      .finally(() => {
        this.pendingWrites.delete(writeTask);
      });

    this.pendingWrites.add(writeTask);
  }

  async flush(timeoutMs = 1_500): Promise<void> {
    if (this.pendingWrites.size === 0) {
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    });

    try {
      await Promise.race([
        Promise.allSettled([...this.pendingWrites]),
        timeoutPromise,
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  async delete(key: string): Promise<void> {
    await this.l1.delete(key);
    if (!this.redis) {
      return;
    }
    try {
      await this.runRedisCommand(["DEL", this.fullKey(key)]);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.warn(`[redis-cache] DEL failed for ${key}: ${msg}`);
    }
  }

  async clear(): Promise<void> {
    // Only clear L1; never flush shared Upstash Redis (auth tokens & alert cooldowns live there).
    await this.l1.clear();
  }
}
