export interface ServerConfig {
  host: string;
  port: number;
  gamigeBaseUrl: string;
  dazogeBaseUrl: string;
  dazogeEnabled: boolean;
  impexBaseUrl: string;
  impexApiBaseUrl: string;
  impexEnabled: boolean;
  impexRequestTimeoutMs: number;
  authTokensRaw?: string;
  authToken?: string;
  upstashRedisRestUrl?: string;
  upstashRedisRestToken?: string;
  mcpAuthRedisKey: string;
  mcpAuthCacheTtlMs: number;
  resendApiKey?: string;
  alertEmailTo?: string;
  alertEmailFrom: string;
  alertCooldownSeconds: number;
  userAgent: string;
  requestTimeoutMs: number;
  cacheDefaultTtlMs: number;
  cacheMaxEntries: number;
}

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 3000;
const DEFAULT_BASE_URL = "https://gamige.com";
const DEFAULT_DAZOGE_BASE_URL = "https://dazoge.info";
const DEFAULT_IMPEX_BASE_URL = "https://myimpex.ge";
const DEFAULT_IMPEX_API_BASE_URL = "https://ecom-back.myimpex.ge/Api";
const DEFAULT_IMPEX_REQUEST_TIMEOUT_MS = 6_000;
const DEFAULT_REDIS_TOKENS_KEY = "mcp:auth:tokens";
const DEFAULT_AUTH_CACHE_TTL_MS = 60_000;
const DEFAULT_ALERT_FROM = "Gamige Alerts <onboarding@resend.dev>";
const DEFAULT_ALERT_COOLDOWN_SECONDS = 3_600;
const DEFAULT_USER_AGENT = "Gamige/0.1.0 (+https://gamige.com)";
const DEFAULT_REQUEST_TIMEOUT_MS = 8_000;
const DEFAULT_CACHE_TTL_MS = 180_000;
const DEFAULT_CACHE_MAX_ENTRIES = 1000;

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  name: string,
): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid positive integer for ${name}: "${raw}"`);
  }
  return parsed;
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(`Invalid port number: "${raw}"`);
  }
  return parsed;
}

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "false" || normalized === "0" || normalized === "no") {
    return false;
  }
  if (normalized === "true" || normalized === "1" || normalized === "yes") {
    return true;
  }
  return fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const rawTokens = env.MCP_AUTH_TOKENS?.trim();
  const rawToken = rawTokens ? undefined : (env.GAMIGE_AUTH_TOKEN ?? env.MCP_AUTH_TOKEN);
  const trimmedToken = rawToken?.trim();

  const rawBaseUrl = env.GAMIGE_BASE_URL?.trim() || DEFAULT_BASE_URL;
  const gamigeBaseUrl = rawBaseUrl.replace(/\/+$/, "");

  const rawDazogeBaseUrl = env.DAZOGE_BASE_URL?.trim() || DEFAULT_DAZOGE_BASE_URL;
  const dazogeBaseUrl = rawDazogeBaseUrl.replace(/\/+$/, "");

  const rawImpexBaseUrl = env.IMPEX_BASE_URL?.trim() || DEFAULT_IMPEX_BASE_URL;
  const impexBaseUrl = rawImpexBaseUrl.replace(/\/+$/, "");

  const rawImpexApiBaseUrl =
    env.IMPEX_API_BASE_URL?.trim() || DEFAULT_IMPEX_API_BASE_URL;
  const impexApiBaseUrl = rawImpexApiBaseUrl.replace(/\/+$/, "");

  const redisUrl = (env.UPSTASH_REDIS_REST_URL ?? env.KV_REST_API_URL)?.trim();
  const redisToken = (env.UPSTASH_REDIS_REST_TOKEN ?? env.KV_REST_API_TOKEN)?.trim();
  const resendApiKey = env.RESEND_API_KEY?.trim();
  const alertEmailTo = env.ALERT_EMAIL_TO?.trim();

  const config: ServerConfig = {
    host: env.HOST?.trim() || DEFAULT_HOST,
    port: parsePort(env.PORT, DEFAULT_PORT),
    gamigeBaseUrl,
    dazogeBaseUrl,
    dazogeEnabled: parseBoolean(env.DAZOGE_ENABLED, true),
    impexBaseUrl,
    impexApiBaseUrl,
    impexEnabled: parseBoolean(env.IMPEX_ENABLED, true),
    impexRequestTimeoutMs: parsePositiveInt(
      env.IMPEX_REQUEST_TIMEOUT_MS,
      DEFAULT_IMPEX_REQUEST_TIMEOUT_MS,
      "IMPEX_REQUEST_TIMEOUT_MS",
    ),
    mcpAuthRedisKey: env.MCP_AUTH_REDIS_KEY?.trim() || DEFAULT_REDIS_TOKENS_KEY,
    mcpAuthCacheTtlMs: parsePositiveInt(
      env.MCP_AUTH_CACHE_TTL_MS,
      DEFAULT_AUTH_CACHE_TTL_MS,
      "MCP_AUTH_CACHE_TTL_MS",
    ),
    alertEmailFrom: env.ALERT_EMAIL_FROM?.trim() || DEFAULT_ALERT_FROM,
    alertCooldownSeconds: parsePositiveInt(
      env.ALERT_COOLDOWN_SECONDS,
      DEFAULT_ALERT_COOLDOWN_SECONDS,
      "ALERT_COOLDOWN_SECONDS",
    ),
    userAgent: env.GAMIGE_USER_AGENT?.trim() || DEFAULT_USER_AGENT,
    requestTimeoutMs: parsePositiveInt(
      env.GAMIGE_REQUEST_TIMEOUT_MS,
      DEFAULT_REQUEST_TIMEOUT_MS,
      "GAMIGE_REQUEST_TIMEOUT_MS",
    ),
    cacheDefaultTtlMs: parsePositiveInt(
      env.GAMIGE_CACHE_DEFAULT_TTL_MS,
      DEFAULT_CACHE_TTL_MS,
      "GAMIGE_CACHE_DEFAULT_TTL_MS",
    ),
    cacheMaxEntries: parsePositiveInt(
      env.GAMIGE_CACHE_MAX_ENTRIES,
      DEFAULT_CACHE_MAX_ENTRIES,
      "GAMIGE_CACHE_MAX_ENTRIES",
    ),
  };

  if (redisUrl && redisToken) {
    config.upstashRedisRestUrl = redisUrl.replace(/\/+$/, "");
    config.upstashRedisRestToken = redisToken;
  }

  if (resendApiKey) {
    config.resendApiKey = resendApiKey;
  }
  if (alertEmailTo) {
    config.alertEmailTo = alertEmailTo;
  }

  if (rawTokens) {
    config.authTokensRaw = rawTokens;
  } else if (trimmedToken) {
    config.authToken = trimmedToken;
  }

  return config;
}
