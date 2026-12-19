import type { CacheStore } from "../cache/cache-store.js";
import { InMemoryCacheStore } from "../cache/memory-cache.js";
import {
  DazogeApiError,
  DazogeRateLimitError,
  DazogeTimeoutError,
  DazogeUnexpectedResponseError,
  isTransientUpstreamError,
} from "./errors.js";
import type {
  DazogeProductResponse,
  DazogeSearchParams,
  DazogeSearchResponse,
} from "./dazoge-types.js";

export interface DazogeCacheTtlConfig {
  search: number;
  product: number;
  notFound: number;
}

export interface DazogeClientOptions {
  baseUrl?: string;
  userAgent?: string;
  timeoutMs?: number;
  cache?: CacheStore;
  cacheTtls?: Partial<DazogeCacheTtlConfig>;
  fetchFn?: typeof fetch;
}

const DEFAULT_BASE_URL = "https://dazoge.info";
const DEFAULT_USER_AGENT = "Gamige/0.1.0 (+https://gamige.com)";
const DEFAULT_TIMEOUT_MS = 8_000;

const DEFAULT_CACHE_TTLS: DazogeCacheTtlConfig = {
  search: 180_000,
  product: 300_000,
  notFound: 120_000,
};

interface CachedProductEntry {
  found: boolean;
  data: DazogeProductResponse | null;
}

function sanitizeSnippet(text: string, maxLength = 200): string {
  return text.replace(/\s+/g, " ").trim().slice(0, maxLength);
}

export class DazogeApiClient {
  readonly baseUrl: string;
  private readonly userAgent: string;
  private readonly timeoutMs: number;
  private readonly cache: CacheStore;
  private readonly ttls: DazogeCacheTtlConfig;
  private readonly fetchFn: typeof fetch;

  constructor(options: DazogeClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.cache = options.cache ?? new InMemoryCacheStore();
    this.ttls = { ...DEFAULT_CACHE_TTLS, ...options.cacheTtls };
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
  }

  private async fetchRaw(path: string, query?: URLSearchParams): Promise<Response> {
    const queryStr = query && [...query.keys()].length > 0 ? `?${query.toString()}` : "";
    const url = `${this.baseUrl}${path}${queryStr}`;

    try {
      return await this.fetchFn(url, {
        method: "GET",
        headers: {
          "User-Agent": this.userAgent,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      if (
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError")
      ) {
        throw new DazogeTimeoutError(url, this.timeoutMs);
      }
      throw error;
    }
  }

  private async fetchJson<T>(path: string, query?: URLSearchParams): Promise<T> {
    const queryStr = query && [...query.keys()].length > 0 ? `?${query.toString()}` : "";
    const url = `${this.baseUrl}${path}${queryStr}`;
    const response = await this.fetchRaw(path, query);

    if (!response.ok) {
      const bodyText = await response.text().catch(() => "");
      const snippet = bodyText.slice(0, 300);
      if (response.status === 429) {
        const retryHeader = response.headers.get("retry-after");
        const retryAfter = retryHeader ? Number.parseInt(retryHeader, 10) : undefined;
        throw new DazogeRateLimitError(
          url,
          retryAfter !== undefined && Number.isFinite(retryAfter) ? retryAfter : undefined,
          snippet,
        );
      }
      throw new DazogeApiError(
        `Dazoge API request failed with HTTP ${response.status} for ${path}`,
        response.status,
        url,
        snippet,
      );
    }

    const contentType = response.headers.get("content-type") ?? "";
    const bodyText = await response.text();

    if (contentType !== "" && !/json/i.test(contentType)) {
      throw new DazogeUnexpectedResponseError(
        `Dazoge API returned non-JSON response (HTTP ${response.status}, content-type: ${contentType}) for ${path} — possible WAF/challenge or maintenance page`,
        response.status,
        url,
        contentType,
        sanitizeSnippet(bodyText),
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      throw new DazogeUnexpectedResponseError(
        `Dazoge API returned malformed JSON (HTTP ${response.status}) for ${path}`,
        response.status,
        url,
        contentType,
        sanitizeSnippet(bodyText),
      );
    }

    if (parsed === null || typeof parsed !== "object") {
      throw new DazogeUnexpectedResponseError(
        `Dazoge API returned unexpected JSON payload (HTTP ${response.status}) for ${path}`,
        response.status,
        url,
        contentType,
        sanitizeSnippet(bodyText),
      );
    }

    return parsed as T;
  }

  private async withCache<T>(
    cacheKey: string,
    ttlMs: number,
    fetcher: () => Promise<T>,
  ): Promise<T> {
    const cached = await this.cache.get<T>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    try {
      const fresh = await fetcher();
      await this.cache.set(cacheKey, fresh, ttlMs);
      return fresh;
    } catch (error) {
      if (isTransientUpstreamError(error) && this.cache.getStale) {
        const stale = await this.cache.getStale<T>(cacheKey);
        if (stale !== undefined) {
          console.warn(
            `[dazoge-client] serving stale cache for ${cacheKey} after upstream error: ${error instanceof Error ? error.message : String(error)}`,
          );
          return stale;
        }
      }
      throw error;
    }
  }

  async search(params: DazogeSearchParams): Promise<DazogeSearchResponse> {
    const trimmedQuery = params.q.trim();
    const page = params.page ?? 1;
    if (!trimmedQuery) {
      return { q: "", page, items: [], hasMore: false };
    }

    const query = new URLSearchParams();
    query.set("q", trimmedQuery);
    if (params.page !== undefined) {
      query.set("page", String(params.page));
    }
    if (params.store !== undefined && params.store.trim() !== "") {
      query.set("store", params.store.trim());
    }

    const cacheKey = `dazoge:search:${query.toString()}`;
    return this.withCache(cacheKey, this.ttls.search, () =>
      this.fetchJson<DazogeSearchResponse>("/api/search.json", query),
    );
  }

  async getProduct(id: string): Promise<DazogeProductResponse | null> {
    const trimmed = id.trim();
    if (!trimmed) {
      return null;
    }

    const cacheKey = `dazoge:product:${trimmed}`;
    const cached = await this.cache.get<CachedProductEntry>(cacheKey);
    if (cached !== undefined) {
      return cached.data;
    }

    try {
      const fresh = await this.fetchJson<DazogeProductResponse>(
        `/api/product/${encodeURIComponent(trimmed)}.json`,
      );
      await this.cache.set<CachedProductEntry>(
        cacheKey,
        { found: true, data: fresh },
        this.ttls.product,
      );
      return fresh;
    } catch (error) {
      if (error instanceof DazogeApiError && error.status === 404) {
        await this.cache.set<CachedProductEntry>(
          cacheKey,
          { found: false, data: null },
          this.ttls.notFound,
        );
        return null;
      }
      if (isTransientUpstreamError(error) && this.cache.getStale) {
        const stale = await this.cache.getStale<CachedProductEntry>(cacheKey);
        if (stale !== undefined) {
          console.warn(
            `[dazoge-client] serving stale cache for ${cacheKey} after upstream error: ${error instanceof Error ? error.message : String(error)}`,
          );
          return stale.data;
        }
      }
      throw error;
    }
  }
}
