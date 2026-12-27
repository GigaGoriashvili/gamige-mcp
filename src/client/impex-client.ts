import type { CacheStore } from "../cache/cache-store.js";
import { InMemoryCacheStore } from "../cache/memory-cache.js";
import type { UpstashRedisConfig } from "../http/token-store.js";
import type { AlertService } from "../monitoring/alerts.js";
import {
  ImpexBranchesResponseSchema,
  ImpexProductDetailSchema,
  ImpexSearchResponseSchema,
  validateUpstreamSchema,
} from "../monitoring/schemas.js";
import {
  ImpexApiError,
  ImpexCircuitOpenError,
  ImpexRateLimitError,
  ImpexTimeoutError,
  ImpexUnexpectedResponseError,
  isContractBreakUpstreamError,
  isTransientUpstreamError,
  UpstreamApiError,
} from "./errors.js";
import {
  projectImpexBranches,
  projectImpexProduct,
  projectImpexSearchResponse,
  type ImpexBranchDto,
  type ImpexProductDto,
  type ImpexRawProduct,
  type ImpexRawSearchResponse,
  type ImpexSearchParams,
  type ImpexSearchResultDto,
} from "./impex-types.js";

export interface ImpexCacheTtlConfig {
  search: number;
  searchEmpty: number;
  product: number;
  notFound: number;
  branches: number;
  stockBranches: number;
  stockBranchesEmpty: number;
}

export interface ImpexClientOptions {
  baseUrl?: string;
  apiBaseUrl?: string;
  userAgent?: string;
  timeoutMs?: number;
  cache?: CacheStore;
  cacheTtls?: Partial<ImpexCacheTtlConfig>;
  alertService?: AlertService | null;
  redis?: UpstashRedisConfig | null;
  circuitBreakerFailureThreshold?: number;
  circuitBreakerOpenMs?: number;
  circuitRedisTimeoutMs?: number;
  fetchFn?: typeof fetch;
  now?: () => number;
}

const DEFAULT_BASE_URL = "https://myimpex.ge";
const DEFAULT_API_BASE_URL = "https://ecom-back.myimpex.ge/Api";
const DEFAULT_USER_AGENT = "Gamige/0.1.0 (+https://gamige.com)";
const DEFAULT_TIMEOUT_MS = 6_000;
const DEFAULT_CIRCUIT_FAILURE_THRESHOLD = 3;
const DEFAULT_CIRCUIT_OPEN_MS = 300_000;
const DEFAULT_CIRCUIT_REDIS_TIMEOUT_MS = 500;
const REDIS_CIRCUIT_OPEN_KEY = "mcp:circuit:impex:open";
const REDIS_CIRCUIT_FAILURES_KEY = "mcp:circuit:impex:failures";

const DEFAULT_CACHE_TTLS: ImpexCacheTtlConfig = {
  search: 180_000,
  searchEmpty: 30_000,
  product: 300_000,
  notFound: 120_000,
  branches: 14_400_000,
  stockBranches: 180_000,
  stockBranchesEmpty: 60_000,
};

interface CachedProductEntry {
  found: boolean;
  data: ImpexProductDto | null;
}

function sanitizeSnippet(text: string, maxLength = 200): string {
  return text.replace(/\s+/g, " ").trim().slice(0, maxLength);
}

export class ImpexApiClient {
  readonly baseUrl: string;
  readonly apiBaseUrl: string;
  private readonly userAgent: string;
  private readonly timeoutMs: number;
  private readonly cache: CacheStore;
  private readonly ttls: ImpexCacheTtlConfig;
  private readonly alertService: AlertService | null;
  private readonly redis: UpstashRedisConfig | null;
  private readonly circuitBreakerFailureThreshold: number;
  private readonly circuitBreakerOpenMs: number;
  private readonly circuitRedisTimeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;

  private consecutiveFailures = 0;
  private circuitOpenUntil = 0;

  constructor(options: ImpexClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_API_BASE_URL).replace(/\/+$/, "");
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.cache = options.cache ?? new InMemoryCacheStore();
    this.ttls = { ...DEFAULT_CACHE_TTLS, ...options.cacheTtls };
    this.alertService = options.alertService ?? null;
    this.redis = options.redis
      ? {
          url: options.redis.url.replace(/\/+$/, ""),
          token: options.redis.token,
        }
      : null;
    this.circuitBreakerFailureThreshold = Math.max(
      1,
      options.circuitBreakerFailureThreshold ?? DEFAULT_CIRCUIT_FAILURE_THRESHOLD,
    );
    this.circuitBreakerOpenMs = Math.max(
      1,
      options.circuitBreakerOpenMs ?? DEFAULT_CIRCUIT_OPEN_MS,
    );
    this.circuitRedisTimeoutMs = Math.max(
      50,
      options.circuitRedisTimeoutMs ?? DEFAULT_CIRCUIT_REDIS_TIMEOUT_MS,
    );
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.now = options.now ?? (() => Date.now());
  }

  private async runRedisCommand(command: unknown[]): Promise<unknown> {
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
      signal: AbortSignal.timeout(this.circuitRedisTimeoutMs),
    });
    if (!response.ok) {
      throw new Error(`Upstash Redis HTTP ${response.status}`);
    }
    const data = (await response.json()) as { result?: unknown; error?: string };
    if (data.error) {
      throw new Error(`Upstash Redis error: ${data.error}`);
    }
    return data.result;
  }

  private async checkCircuitOpen(): Promise<number> {
    const currentTime = this.now();
    if (this.circuitOpenUntil > currentTime) {
      return Math.max(1, Math.ceil((this.circuitOpenUntil - currentTime) / 1000));
    }
    if (this.circuitOpenUntil !== 0 && this.circuitOpenUntil <= currentTime) {
      this.circuitOpenUntil = 0;
    }
    if (!this.redis) {
      return 0;
    }
    try {
      const result = await this.runRedisCommand(["GET", REDIS_CIRCUIT_OPEN_KEY]);
      if (result === null || result === undefined) {
        return 0;
      }
      const openUntilMs = Number(result);
      if (Number.isFinite(openUntilMs) && openUntilMs > currentTime) {
        this.circuitOpenUntil = openUntilMs;
        return Math.max(1, Math.ceil((openUntilMs - currentTime) / 1000));
      }
    } catch {
      // Non-fatal: fall back to local circuit state when Redis is unreachable.
    }
    return 0;
  }

  private async recordSuccess(): Promise<void> {
    const hadLocalFailures = this.consecutiveFailures > 0 || this.circuitOpenUntil > 0;
    this.consecutiveFailures = 0;
    this.circuitOpenUntil = 0;
    if (hadLocalFailures && this.redis) {
      try {
        await this.runRedisCommand(["DEL", REDIS_CIRCUIT_FAILURES_KEY]);
      } catch {
        // Non-fatal: failure key still expires automatically via TTL.
      }
    }
  }

  private async recordFailure(
    path: string,
    error: unknown,
    options: { allowNotFound?: boolean } = {},
  ): Promise<void> {
    if (
      !isTransientUpstreamError(error) &&
      !isContractBreakUpstreamError(error, options)
    ) {
      return;
    }
    this.consecutiveFailures += 1;
    let effectiveFailures = this.consecutiveFailures;

    if (this.redis) {
      try {
        const incremented = await this.runRedisCommand([
          "INCR",
          REDIS_CIRCUIT_FAILURES_KEY,
        ]);
        const redisCount = Number(incremented);
        if (Number.isFinite(redisCount) && redisCount > effectiveFailures) {
          effectiveFailures = redisCount;
        }
        if (effectiveFailures < this.circuitBreakerFailureThreshold) {
          const ttlSeconds = Math.max(1, Math.ceil(this.circuitBreakerOpenMs / 1000));
          await this.runRedisCommand([
            "EXPIRE",
            REDIS_CIRCUIT_FAILURES_KEY,
            String(ttlSeconds),
          ]);
        }
      } catch {
        // Non-fatal: rely on local failure counter.
      }
    }

    if (effectiveFailures >= this.circuitBreakerFailureThreshold) {
      const openUntilMs = this.now() + this.circuitBreakerOpenMs;
      this.circuitOpenUntil = openUntilMs;
      this.consecutiveFailures = 0;
      if (this.redis) {
        await Promise.allSettled([
          this.runRedisCommand([
            "SET",
            REDIS_CIRCUIT_OPEN_KEY,
            String(openUntilMs),
            "PX",
            String(this.circuitBreakerOpenMs),
          ]),
          this.runRedisCommand(["DEL", REDIS_CIRCUIT_FAILURES_KEY]),
        ]);
      }
      this.alertService?.notify({
        dedupeKey: "impex:circuit_open",
        severity: "critical",
        source: "impex",
        title: "myimpex.ge circuit breaker opened",
        message: `Opened circuit breaker for ${Math.ceil(this.circuitBreakerOpenMs / 1000)}s after ${effectiveFailures} consecutive upstream failures (last path: ${path}).`,
        details: {
          path,
          consecutiveFailures: effectiveFailures,
          openMs: this.circuitBreakerOpenMs,
          lastError: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  private reportUpstreamError(
    path: string,
    error: unknown,
    options: { allowNotFound?: boolean } = {},
  ): void {
    if (!this.alertService) {
      return;
    }
    if (error instanceof ImpexCircuitOpenError) {
      return;
    }
    if (error instanceof ImpexUnexpectedResponseError) {
      this.alertService.notify({
        dedupeKey: `impex:unexpected_response:${path}`,
        severity: "critical",
        source: "impex",
        title: `myimpex.ge returned unexpected response (${path})`,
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
        dedupeKey: `impex:contract_error:${path}:${error.status}`,
        severity: "critical",
        source: "impex",
        title: `myimpex.ge contract/auth error HTTP ${error.status} (${path})`,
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
        error instanceof UpstreamApiError
          ? String(error.status)
          : error instanceof ImpexTimeoutError
            ? "timeout"
            : "network";
      this.alertService.notify({
        dedupeKey: `impex:upstream_error:${code}`,
        severity: "warning",
        source: "impex",
        title: `myimpex.ge upstream error (${code})`,
        message: error instanceof Error ? error.message : String(error),
        details: {
          path,
          code,
        },
      });
    }
  }

  /**
   * Shared JSON request helper (supports GET and POST so Phase 2 branch/inventory
   * endpoints can reuse the exact same transport, timeout, and WAF checks).
   */
  protected async fetchJson<T>(
    path: string,
    init: {
      method?: "GET" | "POST";
      query?: URLSearchParams;
      body?: unknown;
    } = {},
  ): Promise<T> {
    const method = init.method ?? "GET";
    const queryStr =
      init.query && [...init.query.keys()].length > 0 ? `?${init.query.toString()}` : "";
    const url = `${this.apiBaseUrl}${path}${queryStr}`;
    const headers: Record<string, string> = {
      "User-Agent": this.userAgent,
      Accept: "application/json",
      "Accept-Language": "ka-GE,ka;q=0.9,en-US;q=0.8",
    };
    let serializedBody: string | undefined;
    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
      serializedBody = JSON.stringify(init.body);
    }

    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method,
        headers,
        body: serializedBody,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      if (
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError")
      ) {
        throw new ImpexTimeoutError(url, this.timeoutMs);
      }
      throw error;
    }

    if (!response.ok) {
      const bodyText = await response.text().catch(() => "");
      const snippet = bodyText.slice(0, 300);
      if (response.status === 429) {
        const retryHeader = response.headers.get("retry-after");
        const retryAfter = retryHeader ? Number.parseInt(retryHeader, 10) : undefined;
        throw new ImpexRateLimitError(
          url,
          retryAfter !== undefined && Number.isFinite(retryAfter) ? retryAfter : undefined,
          snippet,
        );
      }
      throw new ImpexApiError(
        `Impex API request failed with HTTP ${response.status} for ${path}`,
        response.status,
        url,
        snippet,
      );
    }

    const contentType = response.headers.get("content-type") ?? "";
    const bodyText = await response.text();

    if (contentType !== "" && !/json/i.test(contentType)) {
      throw new ImpexUnexpectedResponseError(
        `Impex API returned non-JSON response (HTTP ${response.status}, content-type: ${contentType}) for ${path} — possible WAF/challenge or maintenance page`,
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
      throw new ImpexUnexpectedResponseError(
        `Impex API returned malformed JSON (HTTP ${response.status}) for ${path}`,
        response.status,
        url,
        contentType,
        sanitizeSnippet(bodyText),
      );
    }

    if (parsed === null || typeof parsed !== "object") {
      throw new ImpexUnexpectedResponseError(
        `Impex API returned unexpected JSON payload (HTTP ${response.status}) for ${path}`,
        response.status,
        url,
        contentType,
        sanitizeSnippet(bodyText),
      );
    }

    return parsed as T;
  }

  async search(params: ImpexSearchParams): Promise<ImpexSearchResultDto> {
    const trimmedQuery = params.query.trim();
    const pageNumber = params.pageNumber ?? 1;
    const pageSize = params.pageSize ?? 60;
    const sortingOptionId = params.sortingOptionId ?? 3;

    if (!trimmedQuery) {
      return {
        products: [],
        totalCount: 0,
        pageNumber,
        pageSize,
        totalPages: 0,
      };
    }

    const cacheQuery = new URLSearchParams();
    cacheQuery.set("q", trimmedQuery);
    cacheQuery.set("page", String(pageNumber));
    cacheQuery.set("size", String(pageSize));
    cacheQuery.set("sort", String(sortingOptionId));
    if (params.categoryId !== undefined) {
      cacheQuery.set("cat", String(params.categoryId));
    }
    if (params.minPrice !== undefined) {
      cacheQuery.set("min", String(params.minPrice));
    }
    if (params.maxPrice !== undefined) {
      cacheQuery.set("max", String(params.maxPrice));
    }

    const cacheKey = `impex:search:${cacheQuery.toString()}`;
    const cached = await this.cache.get<ImpexSearchResultDto>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    const path = "/Products/GetFilteredProducts";
    const url = `${this.apiBaseUrl}${path}`;
    const retryAfterSeconds = await this.checkCircuitOpen();
    if (retryAfterSeconds > 0) {
      if (this.cache.getStale) {
        const stale = await this.cache.getStale<ImpexSearchResultDto>(cacheKey);
        if (stale !== undefined) {
          console.warn(
            `[impex-client] serving stale cache for ${cacheKey} while circuit breaker is open`,
          );
          return stale;
        }
      }
      throw new ImpexCircuitOpenError(url, retryAfterSeconds);
    }

    const body: Record<string, unknown> = {
      pageNumber,
      pageSize,
      query: trimmedQuery,
      sortingOptionId,
      appliedFilters: {},
    };
    if (params.categoryId !== undefined) {
      body.categoryId = params.categoryId;
    }
    if (params.minPrice !== undefined) {
      body.minPrice = params.minPrice;
    }
    if (params.maxPrice !== undefined) {
      body.maxPrice = params.maxPrice;
    }

    let raw: ImpexRawSearchResponse;
    try {
      raw = await this.fetchJson<ImpexRawSearchResponse>(path, {
        method: "POST",
        body,
      });
    } catch (error) {
      await this.recordFailure(path, error);
      this.reportUpstreamError(path, error);
      if (isTransientUpstreamError(error) && this.cache.getStale) {
        const stale = await this.cache.getStale<ImpexSearchResultDto>(cacheKey);
        if (stale !== undefined) {
          console.warn(
            `[impex-client] serving stale cache for ${cacheKey} after upstream error: ${error instanceof Error ? error.message : String(error)}`,
          );
          return stale;
        }
      }
      throw error;
    }

    await this.recordSuccess();

    if (this.alertService) {
      const check = validateUpstreamSchema(ImpexSearchResponseSchema, raw);
      if (!check.ok) {
        this.alertService.notify({
          dedupeKey: "impex:schema_drift:search",
          severity: "critical",
          source: "impex",
          title: "myimpex.ge search schema drift detected",
          message: `Response from ${path} did not match expected schema.`,
          details: { endpoint: path, issues: check.issues },
        });
      }
    }

    const dto = projectImpexSearchResponse(raw, pageNumber, pageSize);
    const effectiveTtl =
      dto.products.length === 0 ? this.ttls.searchEmpty : this.ttls.search;
    await this.cache.set(cacheKey, dto, effectiveTtl);
    return dto;
  }

  async getProduct(productId: string | number): Promise<ImpexProductDto | null> {
    const trimmed = String(productId).trim();
    if (!/^\d+$/.test(trimmed)) {
      return null;
    }

    const cacheKey = `impex:product:${trimmed}`;
    const cached = await this.cache.get<CachedProductEntry>(cacheKey);
    if (cached !== undefined) {
      return cached.data;
    }

    const path = `/Products/Get/${trimmed}`;
    const url = `${this.apiBaseUrl}${path}`;
    const retryAfterSeconds = await this.checkCircuitOpen();
    if (retryAfterSeconds > 0) {
      if (this.cache.getStale) {
        const stale = await this.cache.getStale<CachedProductEntry>(cacheKey);
        if (stale !== undefined) {
          console.warn(
            `[impex-client] serving stale cache for ${cacheKey} while circuit breaker is open`,
          );
          return stale.data;
        }
      }
      throw new ImpexCircuitOpenError(url, retryAfterSeconds);
    }

    try {
      const raw = await this.fetchJson<ImpexRawProduct>(path);
      await this.recordSuccess();

      if (this.alertService) {
        const check = validateUpstreamSchema(ImpexProductDetailSchema, raw);
        if (!check.ok) {
          this.alertService.notify({
            dedupeKey: "impex:schema_drift:product",
            severity: "critical",
            source: "impex",
            title: "myimpex.ge product schema drift detected",
            message: "Response from /Products/Get/{id} did not match expected schema.",
            details: { endpoint: "/Products/Get/{id}", issues: check.issues },
          });
        }
      }

      const dto = projectImpexProduct(raw);
      await this.cache.set<CachedProductEntry>(
        cacheKey,
        { found: dto !== null, data: dto },
        dto ? this.ttls.product : this.ttls.notFound,
      );
      return dto;
    } catch (error) {
      if (error instanceof ImpexApiError && error.status === 404) {
        await this.cache.set<CachedProductEntry>(
          cacheKey,
          { found: false, data: null },
          this.ttls.notFound,
        );
        return null;
      }
      await this.recordFailure("/Products/Get/{id}", error, {
        allowNotFound: true,
      });
      this.reportUpstreamError("/Products/Get/{id}", error, {
        allowNotFound: true,
      });
      if (isTransientUpstreamError(error) && this.cache.getStale) {
        const stale = await this.cache.getStale<CachedProductEntry>(cacheKey);
        if (stale !== undefined) {
          console.warn(
            `[impex-client] serving stale cache for ${cacheKey} after upstream error: ${error instanceof Error ? error.message : String(error)}`,
          );
          return stale.data;
        }
      }
      throw error;
    }
  }

  async getAllBranches(): Promise<ImpexBranchDto[]> {
    const cacheKey = "impex:branches:all";
    const cached = await this.cache.get<ImpexBranchDto[]>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    const path = "/Branches/GetAll";
    const url = `${this.apiBaseUrl}${path}`;
    const retryAfterSeconds = await this.checkCircuitOpen();
    if (retryAfterSeconds > 0) {
      if (this.cache.getStale) {
        const stale = await this.cache.getStale<ImpexBranchDto[]>(cacheKey);
        if (stale !== undefined) {
          console.warn(
            `[impex-client] serving stale cache for ${cacheKey} while circuit breaker is open`,
          );
          return stale;
        }
      }
      throw new ImpexCircuitOpenError(url, retryAfterSeconds);
    }

    try {
      const raw = await this.fetchJson<unknown>(path);
      await this.recordSuccess();

      if (this.alertService) {
        const check = validateUpstreamSchema(ImpexBranchesResponseSchema, raw);
        if (!check.ok) {
          this.alertService.notify({
            dedupeKey: "impex:schema_drift:branches",
            severity: "critical",
            source: "impex",
            title: "myimpex.ge branches schema drift detected",
            message: `Response from ${path} did not match expected schema.`,
            details: { endpoint: path, issues: check.issues },
          });
        }
      }

      const dtos = projectImpexBranches(raw);
      const effectiveTtl =
        dtos.length > 0 ? this.ttls.branches : this.ttls.stockBranchesEmpty;
      await this.cache.set(cacheKey, dtos, effectiveTtl);
      return dtos;
    } catch (error) {
      await this.recordFailure(path, error);
      this.reportUpstreamError(path, error);
      if (isTransientUpstreamError(error) && this.cache.getStale) {
        const stale = await this.cache.getStale<ImpexBranchDto[]>(cacheKey);
        if (stale !== undefined) {
          console.warn(
            `[impex-client] serving stale cache for ${cacheKey} after upstream error: ${error instanceof Error ? error.message : String(error)}`,
          );
          return stale;
        }
      }
      throw error;
    }
  }

  async getProductInStockBranches(
    productId: string | number,
  ): Promise<ImpexBranchDto[]> {
    const trimmed = String(productId).trim();
    if (!/^\d+$/.test(trimmed)) {
      return [];
    }

    const cacheKey = `impex:stock:${trimmed}`;
    const cached = await this.cache.get<ImpexBranchDto[]>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    const templatePath = "/Inventories/GetBranchesWithProductInStock/{id}";
    const path = `/Inventories/GetBranchesWithProductInStock/${trimmed}`;
    const url = `${this.apiBaseUrl}${path}`;
    const retryAfterSeconds = await this.checkCircuitOpen();
    if (retryAfterSeconds > 0) {
      if (this.cache.getStale) {
        const stale = await this.cache.getStale<ImpexBranchDto[]>(cacheKey);
        if (stale !== undefined) {
          console.warn(
            `[impex-client] serving stale cache for ${cacheKey} while circuit breaker is open`,
          );
          return stale;
        }
      }
      throw new ImpexCircuitOpenError(url, retryAfterSeconds);
    }

    try {
      const raw = await this.fetchJson<unknown>(path);
      await this.recordSuccess();

      if (this.alertService) {
        const check = validateUpstreamSchema(ImpexBranchesResponseSchema, raw);
        if (!check.ok) {
          this.alertService.notify({
            dedupeKey: "impex:schema_drift:stock_branches",
            severity: "critical",
            source: "impex",
            title: "myimpex.ge stock branches schema drift detected",
            message: `Response from ${templatePath} did not match expected schema.`,
            details: { endpoint: templatePath, issues: check.issues },
          });
        }
      }

      const dtos = projectImpexBranches(raw);
      const effectiveTtl =
        dtos.length > 0 ? this.ttls.stockBranches : this.ttls.stockBranchesEmpty;
      await this.cache.set(cacheKey, dtos, effectiveTtl);
      return dtos;
    } catch (error) {
      if (error instanceof ImpexApiError && error.status === 404) {
        await this.cache.set(cacheKey, [], this.ttls.stockBranchesEmpty);
        return [];
      }
      await this.recordFailure(templatePath, error, {
        allowNotFound: true,
      });
      this.reportUpstreamError(templatePath, error, {
        allowNotFound: true,
      });
      if (isTransientUpstreamError(error) && this.cache.getStale) {
        const stale = await this.cache.getStale<ImpexBranchDto[]>(cacheKey);
        if (stale !== undefined) {
          console.warn(
            `[impex-client] serving stale cache for ${cacheKey} after upstream error: ${error instanceof Error ? error.message : String(error)}`,
          );
          return stale;
        }
      }
      throw error;
    }
  }
}
