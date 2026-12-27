import type { CacheStore } from "../cache/cache-store.js";
import { InMemoryCacheStore } from "../cache/memory-cache.js";
import {
  emptyNutritionAnalysis,
  normalizeNutritionAnalysis,
} from "../domain/formatters.js";
import type { NormalizedNutritionAnalysis } from "../domain/types.js";
import type { AlertService } from "../monitoring/alerts.js";
import {
  GamigeBarcodeResponseSchema,
  GamigeBranchesResponseSchema,
  GamigeCategoryCountsResponseSchema,
  GamigeCompareResponseSchema,
  GamigeFuelResponseSchema,
  GamigeMobileOperatorsResponseSchema,
  GamigeProductUrlsResponseSchema,
  GamigeSearchResponseSchema,
  GamigeTopSavingsResponseSchema,
  validateUpstreamSchema,
} from "../monitoring/schemas.js";
import type { ZodTypeAny } from "zod";
import {
  GamigeApiError,
  GamigeRateLimitError,
  GamigeTimeoutError,
  GamigeUnexpectedResponseError,
  isContractBreakUpstreamError,
  isTransientUpstreamError,
} from "./errors.js";
import type {
  GamigeBarcodeResponse,
  GamigeBranchesParams,
  GamigeBranchesResponse,
  GamigeCategoryCountsResponse,
  GamigeCompareResponse,
  GamigeFuelResponse,
  GamigeLang,
  GamigeMobileOperatorsResponse,
  GamigeProductUrlEntry,
  GamigeProductUrlsResponse,
  GamigeRawAnalysisResponse,
  GamigeSearchParams,
  GamigeSearchResponse,
  GamigeTopSavingsResponse,
} from "./types.js";

export interface CacheTtlConfig {
  search: number;
  categories: number;
  topSavings: number;
  barcode: number;
  compare: number;
  productUrls: number;
  analysis: number;
  fuel: number;
  mobileOperators: number;
  branches: number;
}

export interface GamigeClientOptions {
  baseUrl?: string;
  userAgent?: string;
  timeoutMs?: number;
  cache?: CacheStore;
  cacheTtls?: Partial<CacheTtlConfig>;
  fuelWarmupMaxRetries?: number;
  fuelWarmupRetryDelayMs?: number;
  alertService?: AlertService | null;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
}

const DEFAULT_BASE_URL = "https://gamige.com";
const DEFAULT_USER_AGENT = "Gamige/0.1.0 (+https://gamige.com)";
const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_FUEL_WARMUP_MAX_RETRIES = 3;
const DEFAULT_FUEL_WARMUP_RETRY_DELAY_MS = 1_500;

function sanitizeSnippet(text: string, maxLength = 200): string {
  return text.replace(/\s+/g, " ").trim().slice(0, maxLength);
}

const DEFAULT_CACHE_TTLS: CacheTtlConfig = {
  search: 180_000,
  categories: 600_000,
  topSavings: 180_000,
  barcode: 180_000,
  compare: 180_000,
  productUrls: 300_000,
  analysis: 1_800_000,
  fuel: 600_000,
  mobileOperators: 1_800_000,
  branches: 900_000,
};

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function buildSearchQuery(params: GamigeSearchParams): URLSearchParams {
  const query = new URLSearchParams();
  if (params.q !== undefined && params.q.trim() !== "") {
    query.set("q", params.q.trim());
  }
  if (params.storeType !== undefined && params.storeType.trim() !== "") {
    query.set("storeType", params.storeType.trim());
  }
  if (params.category !== undefined && params.category.trim() !== "") {
    query.set("category", params.category.trim());
  }
  if (params.store !== undefined && params.store.trim() !== "") {
    query.set("store", params.store.trim());
  }
  if (params.sort !== undefined && params.sort !== "popular") {
    query.set("sort", params.sort);
  }
  if (params.allStores === true) {
    query.set("allStores", "true");
  }
  if (params.page !== undefined) {
    query.set("page", String(params.page));
  }
  if (params.limit !== undefined) {
    query.set("limit", String(params.limit));
  }
  if (params.lang !== undefined) {
    query.set("lang", params.lang);
  }
  return query;
}

export class GamigeApiClient {
  readonly baseUrl: string;
  private readonly userAgent: string;
  private readonly timeoutMs: number;
  private readonly cache: CacheStore;
  private readonly ttls: CacheTtlConfig;
  private readonly fuelWarmupMaxRetries: number;
  private readonly fuelWarmupRetryDelayMs: number;
  private readonly alertService: AlertService | null;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;

  constructor(options: GamigeClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.cache = options.cache ?? new InMemoryCacheStore();
    this.ttls = { ...DEFAULT_CACHE_TTLS, ...options.cacheTtls };
    this.fuelWarmupMaxRetries =
      options.fuelWarmupMaxRetries ?? DEFAULT_FUEL_WARMUP_MAX_RETRIES;
    this.fuelWarmupRetryDelayMs =
      options.fuelWarmupRetryDelayMs ?? DEFAULT_FUEL_WARMUP_RETRY_DELAY_MS;
    this.alertService = options.alertService ?? null;
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.sleepFn = options.sleepFn ?? defaultSleep;
  }

  private validateAndAlert(
    endpointKey: string,
    endpointPath: string,
    schema: ZodTypeAny,
    data: unknown,
  ): void {
    if (!this.alertService) {
      return;
    }
    const check = validateUpstreamSchema(schema, data);
    if (!check.ok) {
      this.alertService.notify({
        dedupeKey: `gamige:schema_drift:${endpointKey}`,
        severity: "critical",
        source: "gamige",
        title: `gamige.com ${endpointKey} schema drift detected`,
        message: `Response from ${endpointPath} did not match expected schema.`,
        details: { endpoint: endpointPath, issues: check.issues },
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
    if (error instanceof GamigeUnexpectedResponseError) {
      this.alertService.notify({
        dedupeKey: `gamige:unexpected_response:${path}`,
        severity: "critical",
        source: "gamige",
        title: `gamige.com returned unexpected response (${path})`,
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
        dedupeKey: `gamige:contract_error:${path}:${error.status}`,
        severity: "critical",
        source: "gamige",
        title: `gamige.com contract/auth error HTTP ${error.status} (${path})`,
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
        error instanceof GamigeApiError
          ? String(error.status)
          : error instanceof GamigeTimeoutError
            ? "timeout"
            : "network";
      this.alertService.notify({
        dedupeKey: `gamige:upstream_error:${code}`,
        severity: "warning",
        source: "gamige",
        title: `gamige.com upstream error (${code})`,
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
        throw new GamigeTimeoutError(url, this.timeoutMs);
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
        throw new GamigeRateLimitError(
          url,
          retryAfter !== undefined && Number.isFinite(retryAfter) ? retryAfter : undefined,
          snippet,
        );
      }
      throw new GamigeApiError(
        `Gamige API request failed with HTTP ${response.status} for ${path}`,
        response.status,
        url,
        snippet,
      );
    }

    const contentType = response.headers.get("content-type") ?? "";
    const bodyText = await response.text();

    if (contentType !== "" && !/json/i.test(contentType)) {
      throw new GamigeUnexpectedResponseError(
        `Gamige API returned non-JSON response (HTTP ${response.status}, content-type: ${contentType}) for ${path} — possible WAF/challenge or maintenance page`,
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
      throw new GamigeUnexpectedResponseError(
        `Gamige API returned malformed JSON (HTTP ${response.status}) for ${path}`,
        response.status,
        url,
        contentType,
        sanitizeSnippet(bodyText),
      );
    }

    if (parsed === null || typeof parsed !== "object") {
      throw new GamigeUnexpectedResponseError(
        `Gamige API returned unexpected JSON payload (HTTP ${response.status}) for ${path}`,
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
            `[gamige-client] serving stale cache for ${cacheKey} after upstream error: ${error instanceof Error ? error.message : String(error)}`,
          );
          return stale;
        }
      }
      throw error;
    }
  }

  async search(params: GamigeSearchParams = {}): Promise<GamigeSearchResponse> {
    const query = buildSearchQuery(params);
    const cacheKey = `gamige:search:${query.toString()}`;
    return this.withCache(cacheKey, this.ttls.search, async () => {
      try {
        const data = await this.fetchJson<GamigeSearchResponse>("/api/search", query);
        this.validateAndAlert("search", "/api/search", GamigeSearchResponseSchema, data);
        return data;
      } catch (error) {
        this.reportUpstreamError("/api/search", error);
        throw error;
      }
    });
  }

  async getCategoryCounts(storeType?: string): Promise<GamigeCategoryCountsResponse> {
    const query = new URLSearchParams();
    const normalized = storeType?.trim();
    if (normalized) {
      query.set("storeType", normalized);
    }
    const cacheKey = `gamige:categories:${normalized || "default"}`;
    return this.withCache(cacheKey, this.ttls.categories, async () => {
      try {
        const data = await this.fetchJson<GamigeCategoryCountsResponse>(
          "/api/search/category-counts",
          query,
        );
        this.validateAndAlert(
          "categories",
          "/api/search/category-counts",
          GamigeCategoryCountsResponseSchema,
          data,
        );
        return data;
      } catch (error) {
        this.reportUpstreamError("/api/search/category-counts", error);
        throw error;
      }
    });
  }

  async getTopSavings(lang: GamigeLang = "ka"): Promise<GamigeTopSavingsResponse> {
    const query = new URLSearchParams({ lang });
    const cacheKey = `gamige:top-savings:${lang}`;
    return this.withCache(cacheKey, this.ttls.topSavings, async () => {
      try {
        const data = await this.fetchJson<GamigeTopSavingsResponse>(
          "/api/search/top-savings",
          query,
        );
        this.validateAndAlert(
          "top-savings",
          "/api/search/top-savings",
          GamigeTopSavingsResponseSchema,
          data,
        );
        return data;
      } catch (error) {
        this.reportUpstreamError("/api/search/top-savings", error);
        throw error;
      }
    });
  }

  async lookupBarcode(code: string): Promise<GamigeBarcodeResponse> {
    const trimmed = code.trim();
    const cacheKey = `gamige:barcode:${trimmed}`;
    return this.withCache(cacheKey, this.ttls.barcode, async () => {
      try {
        const data = await this.fetchJson<GamigeBarcodeResponse>(
          `/api/search/barcode/${encodeURIComponent(trimmed)}`,
        );
        this.validateAndAlert(
          "barcode",
          "/api/search/barcode/{code}",
          GamigeBarcodeResponseSchema,
          data,
        );
        return data;
      } catch (error) {
        if (error instanceof GamigeApiError && error.status === 404) {
          return { product: null };
        }
        this.reportUpstreamError("/api/search/barcode/{code}", error, {
          allowNotFound: true,
        });
        throw error;
      }
    });
  }

  async compareProduct(
    id: string,
    lang: GamigeLang = "ka",
  ): Promise<GamigeCompareResponse> {
    const trimmed = id.trim();
    const query = new URLSearchParams({ lang });
    const cacheKey = `gamige:compare:${trimmed}:${lang}`;
    return this.withCache(cacheKey, this.ttls.compare, async () => {
      try {
        const data = await this.fetchJson<GamigeCompareResponse>(
          `/api/compare/${encodeURIComponent(trimmed)}`,
          query,
        );
        this.validateAndAlert(
          "compare",
          "/api/compare/{id}",
          GamigeCompareResponseSchema,
          data,
        );
        return data;
      } catch (error) {
        this.reportUpstreamError("/api/compare/{id}", error, {
          allowNotFound: true,
        });
        throw error;
      }
    });
  }

  async getProductUrls(id: string): Promise<GamigeProductUrlsResponse> {
    const trimmed = id.trim();
    const cacheKey = `gamige:product-urls:${trimmed}`;
    return this.withCache(cacheKey, this.ttls.productUrls, async () => {
      try {
        const data = await this.fetchJson<GamigeProductUrlsResponse>(
          `/api/product/${encodeURIComponent(trimmed)}/urls`,
        );
        this.validateAndAlert(
          "product-urls",
          "/api/product/{id}/urls",
          GamigeProductUrlsResponseSchema,
          data,
        );
        return data;
      } catch (error) {
        this.reportUpstreamError("/api/product/{id}/urls", error, {
          allowNotFound: true,
        });
        throw error;
      }
    });
  }

  /**
   * Non-throwing variant of getProductUrls: returns [] when ID is negative or endpoint returns 404/error.
   */
  async getProductUrlsSafe(id: string): Promise<GamigeProductUrlEntry[]> {
    const numericId = Number(id);
    if (Number.isFinite(numericId) && numericId < 0) {
      return [];
    }
    try {
      const response = await this.getProductUrls(id);
      return Array.isArray(response.urls) ? response.urls : [];
    } catch {
      return [];
    }
  }

  async getProductAnalysis(barcode: string): Promise<NormalizedNutritionAnalysis> {
    const trimmed = barcode.trim();
    const cacheKey = `gamige:analysis:barcode:${trimmed}`;
    const cached = await this.cache.get<NormalizedNutritionAnalysis>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    const result = await this.fetchAnalysisSafe(
      `/api/analysis/product/${encodeURIComponent(trimmed)}`,
      { barcode: trimmed, source: "barcode" },
    );

    if (result.found) {
      await this.cache.set(cacheKey, result, this.ttls.analysis);
    }
    return result;
  }

  async getAnalysisByName(name: string): Promise<NormalizedNutritionAnalysis> {
    const trimmed = name.trim();
    const cacheKey = `gamige:analysis:name:${trimmed.toLowerCase()}`;
    const cached = await this.cache.get<NormalizedNutritionAnalysis>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    const result = await this.fetchAnalysisSafe(
      `/api/analysis/by-name/${encodeURIComponent(trimmed)}`,
      { name: trimmed, source: "name" },
    );

    if (result.found) {
      await this.cache.set(cacheKey, result, this.ttls.analysis);
    }
    return result;
  }

  private async fetchAnalysisSafe(
    path: string,
    meta: { barcode?: string; name?: string; source: "barcode" | "name" },
  ): Promise<NormalizedNutritionAnalysis> {
    try {
      const response = await this.fetchRaw(path);
      if (!response.ok) {
        if (this.alertService) {
          if (response.status >= 500 || response.status === 429) {
            this.alertService.notify({
              dedupeKey: `gamige:upstream_error:${response.status}`,
              severity: "warning",
              source: "gamige",
              title: `gamige.com upstream error (${response.status})`,
              message: `Gamige analysis API returned HTTP ${response.status} for /api/analysis/*.`,
              details: { path: "/api/analysis/*", status: response.status },
            });
          } else if (response.status === 405) {
            this.alertService.notify({
              dedupeKey: "gamige:contract_error:/api/analysis/*:405",
              severity: "critical",
              source: "gamige",
              title: "gamige.com contract/auth error HTTP 405 (/api/analysis/*)",
              message: "Gamige analysis API returned HTTP 405 Method Not Allowed.",
              details: { path: "/api/analysis/*", status: 405 },
            });
          }
        }
        return emptyNutritionAnalysis({
          barcode: meta.barcode ?? null,
          name: meta.name ?? null,
          source: meta.source,
          reason: `Analysis unavailable (HTTP ${response.status})`,
        });
      }

      const contentType = response.headers.get("content-type") ?? "";
      const text = await response.text();
      if (!text.trim()) {
        return emptyNutritionAnalysis({
          barcode: meta.barcode ?? null,
          name: meta.name ?? null,
          source: meta.source,
          reason: "Empty analysis response",
        });
      }

      if (contentType !== "" && !/json/i.test(contentType)) {
        this.alertService?.notify({
          dedupeKey: "gamige:unexpected_response:/api/analysis/*",
          severity: "critical",
          source: "gamige",
          title: "gamige.com returned unexpected response (/api/analysis/*)",
          message: `Gamige analysis API returned non-JSON response (HTTP ${response.status}, content-type: ${contentType}).`,
          details: {
            path: "/api/analysis/*",
            status: response.status,
            contentType,
            snippet: sanitizeSnippet(text),
          },
        });
        return emptyNutritionAnalysis({
          barcode: meta.barcode ?? null,
          name: meta.name ?? null,
          source: meta.source,
          reason: "Malformed analysis response",
        });
      }

      let parsed: GamigeRawAnalysisResponse;
      try {
        parsed = JSON.parse(text) as GamigeRawAnalysisResponse;
      } catch {
        this.alertService?.notify({
          dedupeKey: "gamige:unexpected_response:/api/analysis/*",
          severity: "critical",
          source: "gamige",
          title: "gamige.com returned unexpected response (/api/analysis/*)",
          message: `Gamige analysis API returned malformed JSON (HTTP ${response.status}).`,
          details: {
            path: "/api/analysis/*",
            status: response.status,
            contentType,
            snippet: sanitizeSnippet(text),
          },
        });
        return emptyNutritionAnalysis({
          barcode: meta.barcode ?? null,
          name: meta.name ?? null,
          source: meta.source,
          reason: "Malformed analysis response",
        });
      }

      return normalizeNutritionAnalysis(parsed, {
        barcode: meta.barcode ?? null,
        name: meta.name ?? null,
        source: meta.source,
      });
    } catch (error) {
      this.reportUpstreamError("/api/analysis/*", error, {
        allowNotFound: true,
      });
      return emptyNutritionAnalysis({
        barcode: meta.barcode ?? null,
        name: meta.name ?? null,
        source: meta.source,
        reason: "Analysis request failed",
      });
    }
  }

  async getFuelPrices(): Promise<GamigeFuelResponse> {
    const cacheKey = "gamige:fuel:all";
    const cached = await this.cache.get<GamigeFuelResponse>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    let lastResponse: GamigeFuelResponse = { prices: [], warming_up: true };

    try {
      for (let attempt = 0; attempt <= this.fuelWarmupMaxRetries; attempt += 1) {
        const response = await this.fetchJson<GamigeFuelResponse>("/api/fuel");
        lastResponse = response;

        if (response.warming_up !== true) {
          this.validateAndAlert("fuel", "/api/fuel", GamigeFuelResponseSchema, response);
          if (Array.isArray(response.prices) && response.prices.length > 0) {
            await this.cache.set(cacheKey, response, this.ttls.fuel);
          }
          return response;
        }

        if (attempt < this.fuelWarmupMaxRetries) {
          await this.sleepFn(this.fuelWarmupRetryDelayMs);
        }
      }

      if (lastResponse.warming_up === true) {
        this.alertService?.notify({
          dedupeKey: "gamige:fuel_warming_up",
          severity: "warning",
          source: "gamige",
          title: "gamige.com /api/fuel stuck warming up",
          message: `/api/fuel remained warming_up=true after ${this.fuelWarmupMaxRetries + 1} attempts.`,
          details: {
            path: "/api/fuel",
            attempts: this.fuelWarmupMaxRetries + 1,
          },
        });
      }

      return lastResponse;
    } catch (error) {
      this.reportUpstreamError("/api/fuel", error);
      if (isTransientUpstreamError(error) && this.cache.getStale) {
        const stale = await this.cache.getStale<GamigeFuelResponse>(cacheKey);
        if (stale !== undefined) {
          console.warn(
            `[gamige-client] serving stale cache for ${cacheKey} after upstream error: ${error instanceof Error ? error.message : String(error)}`,
          );
          return stale;
        }
      }
      throw error;
    }
  }

  async getMobileOperators(): Promise<GamigeMobileOperatorsResponse> {
    const cacheKey = "gamige:mobile-operators:all";
    return this.withCache(cacheKey, this.ttls.mobileOperators, async () => {
      try {
        const data = await this.fetchJson<GamigeMobileOperatorsResponse>(
          "/api/mobile-operators",
        );
        this.validateAndAlert(
          "mobile-operators",
          "/api/mobile-operators",
          GamigeMobileOperatorsResponseSchema,
          data,
        );
        return data;
      } catch (error) {
        this.reportUpstreamError("/api/mobile-operators", error);
        throw error;
      }
    });
  }

  async getStoreBranches(
    params: GamigeBranchesParams,
  ): Promise<GamigeBranchesResponse> {
    const query = new URLSearchParams({
      lat: String(params.lat),
      lng: String(params.lng),
    });
    if (params.store !== undefined && params.store.trim() !== "") {
      query.set("store", params.store.trim());
    }
    if (params.limit !== undefined) {
      query.set("limit", String(params.limit));
    }
    if (params.kind !== undefined) {
      query.set("kind", params.kind);
    }

    const roundedLat = params.lat.toFixed(4);
    const roundedLng = params.lng.toFixed(4);
    const cacheKey = `gamige:branches:${roundedLat}:${roundedLng}:${params.store?.trim().toLowerCase() ?? ""}:${params.kind ?? ""}:${params.limit ?? ""}`;

    return this.withCache(cacheKey, this.ttls.branches, async () => {
      try {
        const data = await this.fetchJson<GamigeBranchesResponse>(
          "/api/stores/branches",
          query,
        );
        this.validateAndAlert(
          "branches",
          "/api/stores/branches",
          GamigeBranchesResponseSchema,
          data,
        );
        return data;
      } catch (error) {
        this.reportUpstreamError("/api/stores/branches", error);
        throw error;
      }
    });
  }
}
