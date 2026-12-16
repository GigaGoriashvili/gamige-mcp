export interface ServerConfig {
  host: string;
  port: number;
  gamigeBaseUrl: string;
  authTokensRaw?: string;
  authToken?: string;
  userAgent: string;
  requestTimeoutMs: number;
  cacheDefaultTtlMs: number;
  cacheMaxEntries: number;
}

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 3000;
const DEFAULT_BASE_URL = "https://gamige.com";
const DEFAULT_USER_AGENT = "gamige-mcp/0.1.0 (+https://gamige.com)";
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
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

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const rawTokens = env.MCP_AUTH_TOKENS?.trim();
  const rawToken = rawTokens ? undefined : (env.GAMIGE_AUTH_TOKEN ?? env.MCP_AUTH_TOKEN);
  const trimmedToken = rawToken?.trim();

  const rawBaseUrl = env.GAMIGE_BASE_URL?.trim() || DEFAULT_BASE_URL;
  const gamigeBaseUrl = rawBaseUrl.replace(/\/+$/, "");

  const config: ServerConfig = {
    host: env.HOST?.trim() || DEFAULT_HOST,
    port: parsePort(env.PORT, DEFAULT_PORT),
    gamigeBaseUrl,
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

  if (rawTokens) {
    config.authTokensRaw = rawTokens;
  } else if (trimmedToken) {
    config.authToken = trimmedToken;
  }

  return config;
}
