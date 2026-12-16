import type { CacheStore } from "./cache-store.js";

export interface InMemoryCacheOptions {
  /** Default time-to-live in milliseconds (default: 5 minutes). */
  defaultTtlMs?: number;
  /** Maximum number of entries stored before evicting oldest (default: 1000). */
  maxEntries?: number;
  /** Extra retention window past TTL for stale-if-error fallback (default: 1 hour). */
  staleRetentionMs?: number;
  /** Injectable clock for deterministic testing (default: Date.now). */
  now?: () => number;
}

interface CacheEntry {
  value: unknown;
  expiresAt: number;
}

const DEFAULT_TTL_MS = 300_000;
const DEFAULT_MAX_ENTRIES = 1000;
const DEFAULT_STALE_RETENTION_MS = 3_600_000;

export class InMemoryCacheStore implements CacheStore {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly staleEntries = new Map<string, CacheEntry>();
  private readonly defaultTtlMs: number;
  private readonly maxEntries: number;
  private readonly staleRetentionMs: number;
  private readonly now: () => number;

  constructor(options: InMemoryCacheOptions = {}) {
    this.defaultTtlMs = options.defaultTtlMs ?? DEFAULT_TTL_MS;
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.staleRetentionMs = Math.max(
      0,
      options.staleRetentionMs ?? DEFAULT_STALE_RETENTION_MS,
    );
    this.now = options.now ?? (() => Date.now());
  }

  async get<T>(key: string): Promise<T | undefined> {
    const entry = this.entries.get(key);
    if (!entry) {
      return undefined;
    }

    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }

    // Refresh insertion order for LRU eviction.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value as T;
  }

  async getStale<T>(key: string): Promise<T | undefined> {
    const entry = this.staleEntries.get(key);
    if (!entry) {
      return undefined;
    }

    if (entry.expiresAt <= this.now()) {
      this.staleEntries.delete(key);
      return undefined;
    }

    return entry.value as T;
  }

  async set<T>(key: string, value: T, ttlMs?: number): Promise<void> {
    const effectiveTtl = ttlMs ?? this.defaultTtlMs;
    if (effectiveTtl <= 0) {
      this.entries.delete(key);
      this.staleEntries.delete(key);
      return;
    }

    const currentTime = this.now();

    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      this.prune();
      while (this.entries.size >= this.maxEntries) {
        const oldestKey = this.entries.keys().next().value;
        if (oldestKey === undefined) {
          break;
        }
        this.entries.delete(oldestKey);
      }
    }

    this.entries.set(key, {
      value,
      expiresAt: currentTime + effectiveTtl,
    });

    if (this.staleRetentionMs > 0) {
      if (this.staleEntries.has(key)) {
        this.staleEntries.delete(key);
      } else if (this.staleEntries.size >= this.maxEntries) {
        const oldestStaleKey = this.staleEntries.keys().next().value;
        if (oldestStaleKey !== undefined) {
          this.staleEntries.delete(oldestStaleKey);
        }
      }
      this.staleEntries.set(key, {
        value,
        expiresAt: currentTime + effectiveTtl + this.staleRetentionMs,
      });
    }
  }

  async delete(key: string): Promise<void> {
    this.entries.delete(key);
    this.staleEntries.delete(key);
  }

  async clear(): Promise<void> {
    this.entries.clear();
    this.staleEntries.clear();
  }

  /** Removes all expired entries and returns the count removed. */
  prune(): number {
    const currentTime = this.now();
    let removed = 0;
    for (const [key, entry] of this.entries.entries()) {
      if (entry.expiresAt <= currentTime) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  get size(): number {
    return this.entries.size;
  }
}
