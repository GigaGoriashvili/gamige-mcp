import type { VercelRequest, VercelResponse } from "@vercel/node";
import { InMemoryCacheStore } from "../src/cache/memory-cache.js";
import { TieredRedisCacheStore } from "../src/cache/redis-cache.js";
import { DazogeApiClient } from "../src/client/dazoge-client.js";
import { GamigeApiClient } from "../src/client/gamige-client.js";
import { ImpexApiClient } from "../src/client/impex-client.js";
import { loadConfig } from "../src/config.js";
import {
  resolveAuthTokenEntries,
  type AuthTokenEntry,
} from "../src/http/auth.js";
import { createStatelessMcpHandler } from "../src/http/mcp-handler.js";
import {
  createDynamicAuthTokenProvider,
  resolveUpstashRedisConfig,
} from "../src/http/token-store.js";
import { AlertService, resolveAlertConfig } from "../src/monitoring/alerts.js";

const config = loadConfig();
const redisConfig = resolveUpstashRedisConfig(process.env);
const alertService = new AlertService({
  config: resolveAlertConfig(process.env),
  redis: redisConfig,
});

// Lightweight in-memory L1 TTL cache reused across warm serverless invocations,
// optionally backed by Upstash Redis L2 when configured.
const l1Cache = new InMemoryCacheStore({
  defaultTtlMs: config.cacheDefaultTtlMs,
  maxEntries: config.cacheMaxEntries,
});
const cache = redisConfig
  ? new TieredRedisCacheStore({
      l1: l1Cache,
      redis: { url: redisConfig.url, token: redisConfig.token },
    })
  : l1Cache;

const client = new GamigeApiClient({
  baseUrl: config.gamigeBaseUrl,
  userAgent: config.userAgent,
  timeoutMs: config.requestTimeoutMs,
  cache,
  alertService,
});

const dazogeClient = config.dazogeEnabled
  ? new DazogeApiClient({
      baseUrl: config.dazogeBaseUrl,
      userAgent: config.userAgent,
      timeoutMs: config.requestTimeoutMs,
      cache,
      alertService,
    })
  : null;

const impexClient = config.impexEnabled
  ? new ImpexApiClient({
      baseUrl: config.impexBaseUrl,
      apiBaseUrl: config.impexApiBaseUrl,
      userAgent: config.userAgent,
      timeoutMs: config.impexRequestTimeoutMs,
      cache,
      alertService,
      redis: redisConfig,
    })
  : null;

let cachedAuthKey: string | undefined;
let cachedAuthEntries: AuthTokenEntry[] = [];

function getEnvAuthTokens(): readonly AuthTokenEntry[] {
  const authTokensRaw = process.env.MCP_AUTH_TOKENS;
  const legacyToken =
    authTokensRaw !== undefined
      ? undefined
      : (process.env.GAMIGE_AUTH_TOKEN ?? process.env.MCP_AUTH_TOKEN);
  const key = `${authTokensRaw ?? ""}\0${legacyToken ?? ""}`;

  if (key !== cachedAuthKey) {
    cachedAuthKey = key;
    cachedAuthEntries = resolveAuthTokenEntries({
      authTokensRaw,
      authToken: legacyToken,
    });
  }

  return cachedAuthEntries;
}

const getAuthTokens = createDynamicAuthTokenProvider({
  redis: redisConfig,
  cacheTtlMs: config.mcpAuthCacheTtlMs,
  alertService,
  getEnvTokens: getEnvAuthTokens,
});

const mcpHandler = createStatelessMcpHandler({
  client,
  dazogeClient,
  impexClient,
  cache,
  baseUrl: config.gamigeBaseUrl,
  dazogeBaseUrl: config.dazogeBaseUrl,
  impexBaseUrl: config.impexBaseUrl,
  serverName: "Gamige",
  alertService,
  getAuthTokens,
});

export default async function handler(
  req: VercelRequest,
  res: VercelResponse,
): Promise<void> {
  await mcpHandler(req, res);
}
