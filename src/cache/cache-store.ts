/**
 * Pluggable async cache abstraction so in-memory caching can be replaced
 * with Redis, KV, SQLite, or any other store without changing callers.
 */
export interface CacheStore {
  get<T>(key: string): Promise<T | undefined>;
  getStale?<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, ttlMs?: number): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
  flush?(timeoutMs?: number): Promise<void>;
}

/**
 * No-op cache implementation useful for testing or disabling caching.
 */
export class NoopCacheStore implements CacheStore {
  async get<T>(_key: string): Promise<T | undefined> {
    return undefined;
  }

  async getStale<T>(_key: string): Promise<T | undefined> {
    return undefined;
  }

  async set<T>(_key: string, _value: T, _ttlMs?: number): Promise<void> {
    // intentionally no-op
  }

  async delete(_key: string): Promise<void> {
    // intentionally no-op
  }

  async clear(): Promise<void> {
    // intentionally no-op
  }
}
