import type { CacheStore } from "../cache/cache-store.js";
import { InMemoryCacheStore } from "../cache/memory-cache.js";
import type { AlertService } from "../monitoring/alerts.js";
import {
  DazogeProductResponseSchema,
  DazogeSearchResponseSchema,
  hasSuspiciousDazogeFloatPrices,
  validateUpstreamSchema,
} from "../monitoring/schemas.js";
import {
  DazogeApiError,
  DazogeRateLimitError,
  DazogeTimeoutError,
  DazogeUnexpectedResponseError,
  isContractBreakUpstreamError,
  isTransientUpstreamError,
} from "./errors.js";
import type {
  DazogeProductResponse,
  DazogeSearchParams,
  DazogeSearchResponse,
} from "./dazoge-types.js";

export interface DazogeCacheTtlConfig {
  search: number;
  searchEmpty: number;
  product: number;
  notFound: number;
}

export interface DazogeClientOptions {
  baseUrl?: string;
  userAgent?: string;
  timeoutMs?: number;
  cache?: CacheStore;
  cacheTtls?: Partial<DazogeCacheTtlConfig>;
  alertService?: AlertService | null;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  emptyRetryDelayMs?: number;
}

const DEFAULT_BASE_URL = "https://dazoge.info";
const DEFAULT_USER_AGENT = "Gamige/0.1.0 (+https://gamige.com)";
const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_EMPTY_RETRY_DELAY_MS = 300;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

const DEFAULT_CACHE_TTLS: DazogeCacheTtlConfig = {
  search: 180_000,
  searchEmpty: 30_000,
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
  private readonly alertService: AlertService | null;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly emptyRetryDelayMs: number;

  constructor(options: DazogeClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.cache = options.cache ?? new InMemoryCacheStore();
    this.ttls = { ...DEFAULT_CACHE_TTLS, ...options.cacheTtls };
    this.alertService = options.alertService ?? null;
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.sleepFn = options.sleepFn ?? defaultSleep;
    this.emptyRetryDelayMs = Math.max(
      0,
      options.emptyRetryDelayMs ?? DEFAULT_EMPTY_RETRY_DELAY_MS,
    );
  }

  private reportUpstreamError(
    path: string,
    error: unknown,
    options: { allowNotFound?: boolean } = {},
  ): void {
    if (!this.alertService) {
      return;
    }
    if (error instanceof DazogeUnexpectedResponseError) {
      this.alertService.notify({
        dedupeKey: `dazoge:unexpected_response:${path}`,
        severity: "critical",
        source: "dazoge",
        title: `dazoge.info returned unexpected response (${path})`,
        message: error.message,
        details: {
          path,
          status: error.status,
          contentType: error.contentType,
          snippet: error.bodySnippet,
        },
      });
      return;
    }
    if (isContractBreakUpstreamError(error, options)) {
      this.alertService.notify({
        dedupeKey: `dazoge:contract_error:${path}:${error.status}`,
        severity: "critical",
        source: "dazoge",
        title: `dazoge.info contract/auth error HTTP ${error.status} (${path})`,
        message: error.message,
        details: {
          path,
          status: error.status,
          snippet: error.bodySnippet,
        },
      });
      return;
    }
    if (isTransientUpstreamError(error)) {
      const code =
        error instanceof DazogeApiError
          ? String(error.status)
          : error instanceof DazogeTimeoutError
            ? "timeout"
            : "network";
      this.alertService.notify({
        dedupeKey: `dazoge:upstream_error:${code}`,
        severity: "warning",
        source: "dazoge",
        title: `dazoge.info upstream error (${code})`,
        message: error instanceof Error ? error.message : String(error),
        details: {
          path,
          code,
        },
      });
    }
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

  private validateSearchResponse(data: DazogeSearchResponse): void {
    if (!this.alertService) {
      return;
    }
    const check = validateUpstreamSchema(DazogeSearchResponseSchema, data);
    if (!check.ok) {
      this.alertService.notify({
        dedupeKey: "dazoge:schema_drift:search",
        severity: "critical",
        source: "dazoge",
        title: "dazoge.info search schema drift detected",
        message: "Response from /api/search.json did not match expected schema.",
        details: { endpoint: "/api/search.json", issues: check.issues },
      });
    } else if (
      hasSuspiciousDazogeFloatPrices(data.items.map((item) => item.price))
    ) {
      this.alertService.notify({
        dedupeKey: "dazoge:price_unit_drift",
        severity: "warning",
        source: "dazoge",
        title: "dazoge.info price unit may have changed",
        message:
          "Detected non-integer prices from /api/search.json (expected integer tetri).",
        details: {
          endpoint: "/api/search.json",
          samplePrices: data.items.slice(0, 5).map((item) => item.price),
        },
      });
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
    const cached = await this.cache.get<DazogeSearchResponse>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    let data: DazogeSearchResponse;
    try {
      data = await this.fetchJson<DazogeSearchResponse>(
        "/api/search.json",
        query,
      );
    } catch (error) {
      this.reportUpstreamError("/api/search.json", error);
      if (isTransientUpstreamError(error) && this.cache.getStale) {
        const stale = await this.cache.getStale<DazogeSearchResponse>(cacheKey);
        if (stale !== undefined) {
          console.warn(
            `[dazoge-client] serving stale cache for ${cacheKey} after upstream error: ${error instanceof Error ? error.message : String(error)}`,
          );
          return stale;
        }
      }
      throw error;
    }

    if (
      params.retryOnEmpty === true &&
      page === 1 &&
      Array.isArray(data.items) &&
      data.items.length === 0
    ) {
      await this.sleepFn(this.emptyRetryDelayMs);
      let shouldCheckStale = false;
      try {
        const retryData = await this.fetchJson<DazogeSearchResponse>(
          "/api/search.json",
          query,
        );
        data = retryData;
        if (Array.isArray(retryData.items) && retryData.items.length === 0) {
          shouldCheckStale = true;
        }
      } catch (retryError) {
        this.reportUpstreamError("/api/search.json", retryError);
        if (isTransientUpstreamError(retryError)) {
          shouldCheckStale = true;
        }
      }

      if (shouldCheckStale && this.cache.getStale) {
        const stale = await this.cache.getStale<DazogeSearchResponse>(cacheKey);
        if (stale && Array.isArray(stale.items) && stale.items.length > 0) {
          console.warn(
            `[dazoge-client] serving stale non-empty cache for ${cacheKey} after empty retry`,
          );
          return stale;
        }
      }
    }

    this.validateSearchResponse(data);
    const effectiveTtl =
      Array.isArray(data.items) && data.items.length === 0
        ? this.ttls.searchEmpty
        : this.ttls.search;
    await this.cache.set(cacheKey, data, effectiveTtl);
    return data;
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

    const path = `/api/product/${encodeURIComponent(trimmed)}.json`;
    try {
      const fresh = await this.fetchJson<DazogeProductResponse>(path);
      if (this.alertService) {
        const check = validateUpstreamSchema(DazogeProductResponseSchema, fresh);
        if (!check.ok) {
          this.alertService.notify({
            dedupeKey: "dazoge:schema_drift:product",
            severity: "critical",
            source: "dazoge",
            title: "dazoge.info product schema drift detected",
            message: "Response from /api/product/{id}.json did not match expected schema.",
            details: { endpoint: "/api/product/{id}.json", issues: check.issues },
          });
        } else if (
          hasSuspiciousDazogeFloatPrices(fresh.prices.map((p) => p.price))
        ) {
          this.alertService.notify({
            dedupeKey: "dazoge:price_unit_drift",
            severity: "warning",
            source: "dazoge",
            title: "dazoge.info price unit may have changed",
            message:
              "Detected non-integer prices from /api/product/{id}.json (expected integer tetri).",
            details: {
              endpoint: "/api/product/{id}.json",
              samplePrices: fresh.prices.slice(0, 5).map((p) => p.price),
            },
          });
        }
      }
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
      this.reportUpstreamError("/api/product/{id}.json", error, {
        allowNotFound: true,
      });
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
