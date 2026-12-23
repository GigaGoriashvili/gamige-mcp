import {
  resolveAuthTokenEntries,
  type AuthTokenEntry,
} from "./auth.js";
import type { AlertService } from "../monitoring/alerts.js";

export interface UpstashRedisConfig {
  url: string;
  token: string;
  hashKey?: string;
}

export interface DynamicAuthTokenProviderOptions {
  redis?: UpstashRedisConfig | null;
  cacheTtlMs?: number;
  requestTimeoutMs?: number;
  alertService?: AlertService | null;
  getEnvTokens?: () => readonly AuthTokenEntry[];
  fetchFn?: typeof fetch;
  now?: () => number;
}

export class AuthBackendUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AuthBackendUnavailableError";
  }
}

export const DEFAULT_REDIS_TOKENS_KEY = "mcp:auth:tokens";
export const DEFAULT_AUTH_CACHE_TTL_MS = 60_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 4_000;

export function resolveUpstashRedisConfig(
  env: NodeJS.ProcessEnv = process.env,
): UpstashRedisConfig | null {
  const url = (
    env.UPSTASH_REDIS_REST_URL ??
    env.KV_REST_API_URL ??
    ""
  )
    .trim()
    .replace(/\/+$/, "");

  const token = (
    env.UPSTASH_REDIS_REST_TOKEN ??
    env.KV_REST_API_TOKEN ??
    ""
  ).trim();

  if (!url || !token) {
    return null;
  }

  const hashKey = env.MCP_AUTH_REDIS_KEY?.trim() || DEFAULT_REDIS_TOKENS_KEY;
  return { url, token, hashKey };
}

/**
 * Parses an Upstash REST HGETALL result.
 * Upstash returns a flat array: ["user1", "tok1", "user2", "tok2", ...]
 */
function parseHgetallResult(result: unknown): AuthTokenEntry[] {
  if (!Array.isArray(result)) {
    return [];
  }

  const entries: AuthTokenEntry[] = [];
  for (let i = 0; i + 1 < result.length; i += 2) {
    const rawName = result[i];
    const rawToken = result[i + 1];
    if (typeof rawName !== "string" || typeof rawToken !== "string") {
      continue;
    }
    const name = rawName.trim();
    const token = rawToken.trim();
    if (!name || !token) {
      continue;
    }
    entries.push({
      name,
      tokenBuffer: Buffer.from(token, "utf8"),
    });
  }
  return entries;
}

function mergeTokenEntries(
  envEntries: readonly AuthTokenEntry[],
  redisEntries: readonly AuthTokenEntry[],
): AuthTokenEntry[] {
  if (redisEntries.length === 0) {
    return [...envEntries];
  }
  if (envEntries.length === 0) {
    return [...redisEntries];
  }

  // Redis entries override env entries with the same username so users can be rotated
  // without redeploying.
  const byName = new Map<string, AuthTokenEntry>();
  for (const entry of envEntries) {
    byName.set(entry.name, entry);
  }
  for (const entry of redisEntries) {
    byName.set(entry.name, entry);
  }
  return [...byName.values()];
}

export async function fetchRedisAuthTokens(
  config: UpstashRedisConfig,
  options: { fetchFn?: typeof fetch; timeoutMs?: number } = {},
): Promise<AuthTokenEntry[]> {
  const fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
  const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const hashKey = config.hashKey ?? DEFAULT_REDIS_TOKENS_KEY;

  const response = await fetchFn(config.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(["HGETALL", hashKey]),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    throw new Error(`Upstash Redis returned HTTP ${response.status}`);
  }

  const data = (await response.json()) as { result?: unknown; error?: string };
  if (data.error) {
    throw new Error(`Upstash Redis error: ${data.error}`);
  }

  return parseHgetallResult(data.result);
}

/**
 * Loads auth tokens from Upstash Redis with a short in-memory TTL cache,
 * stale-if-error fallback, and merging with env-based fallback tokens.
 */
export function createDynamicAuthTokenProvider(
  options: DynamicAuthTokenProviderOptions = {},
): () => Promise<readonly AuthTokenEntry[]> {
  const redis = options.redis ?? null;
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_AUTH_CACHE_TTL_MS;
  const timeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const fetchFn = options.fetchFn;
  const now = options.now ?? (() => Date.now());
  const getEnvTokens =
    options.getEnvTokens ??
    (() => {
      const authTokensRaw = process.env.MCP_AUTH_TOKENS;
      const legacyToken =
        authTokensRaw !== undefined
          ? undefined
          : (process.env.GAMIGE_AUTH_TOKEN ?? process.env.MCP_AUTH_TOKEN);
      return resolveAuthTokenEntries({
        authTokensRaw,
        authToken: legacyToken,
      });
    });

  let cachedRedisEntries: AuthTokenEntry[] | null = null;
  let expiresAt = 0;

  return async (): Promise<readonly AuthTokenEntry[]> => {
    const envEntries = getEnvTokens();
    if (!redis) {
      return envEntries;
    }

    const currentTime = now();
    if (cachedRedisEntries !== null && currentTime < expiresAt) {
      return mergeTokenEntries(envEntries, cachedRedisEntries);
    }

    try {
      const fresh = await fetchRedisAuthTokens(redis, { fetchFn, timeoutMs });
      cachedRedisEntries = fresh;
      expiresAt = currentTime + cacheTtlMs;
      return mergeTokenEntries(envEntries, fresh);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const isColdStartNoEnv =
        cachedRedisEntries === null && envEntries.length === 0;
      console.warn(
        `[auth-redis] failed to refresh tokens from Upstash Redis: ${msg}`,
      );
      options.alertService?.notify({
        dedupeKey: "redis-auth:refresh_failed",
        severity: isColdStartNoEnv ? "critical" : "warning",
        source: "redis-auth",
        title: "Failed to refresh auth tokens from Upstash Redis",
        message: `Dynamic token refresh failed; ${
          cachedRedisEntries !== null
            ? "serving stale cached Redis tokens + env fallback."
            : envEntries.length > 0
              ? "serving env fallback tokens."
              : "failing closed (no cached Redis or env fallback tokens available)."
        }`,
        details: { error: msg },
      });
      if (cachedRedisEntries !== null) {
        // Stale-if-error: keep last known Redis tokens and retry soon.
        expiresAt = currentTime + Math.min(cacheTtlMs, 10_000);
        return mergeTokenEntries(envEntries, cachedRedisEntries);
      }
      if (envEntries.length > 0) {
        return envEntries;
      }
      throw new AuthBackendUnavailableError(
        `Failed to load auth tokens from Upstash Redis on cold start: ${msg}`,
        { cause: error },
      );
    }
  };
}
