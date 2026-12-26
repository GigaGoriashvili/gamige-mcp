import { InMemoryCacheStore } from "./cache/memory-cache.js";
import { TieredRedisCacheStore } from "./cache/redis-cache.js";
import { DazogeApiClient } from "./client/dazoge-client.js";
import { GamigeApiClient } from "./client/gamige-client.js";
import { ImpexApiClient } from "./client/impex-client.js";
import { loadConfig } from "./config.js";
import { createHttpApp } from "./http/app.js";
import { resolveAuthTokenEntries } from "./http/auth.js";
import {
  createDynamicAuthTokenProvider,
  resolveUpstashRedisConfig,
} from "./http/token-store.js";
import { AlertService, resolveAlertConfig } from "./monitoring/alerts.js";

function main(): void {
  const config = loadConfig();
  const redisConfig = resolveUpstashRedisConfig(process.env);
  const alertService = new AlertService({
    config: resolveAlertConfig(process.env),
    redis: redisConfig,
  });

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

  const envAuthEntries = resolveAuthTokenEntries({
    authTokensRaw: config.authTokensRaw,
    authToken: config.authToken,
  });
  const getAuthTokens = createDynamicAuthTokenProvider({
    redis: redisConfig,
    cacheTtlMs: config.mcpAuthCacheTtlMs,
    alertService,
    getEnvTokens: () => envAuthEntries,
  });

  const app = createHttpApp({
    client,
    dazogeClient,
    impexClient,
    cache,
    getAuthTokens,
    alertService,
    baseUrl: config.gamigeBaseUrl,
    dazogeBaseUrl: config.dazogeBaseUrl,
    impexBaseUrl: config.impexBaseUrl,
  });

  const server = app.listen(config.port, config.host, () => {
    const authStatus = redisConfig
      ? "redis+env"
      : config.authTokensRaw || config.authToken
        ? "enabled"
        : "disabled";
    const dazogeStatus = dazogeClient ? "enabled" : "disabled";
    const impexStatus = impexClient ? "enabled" : "disabled";
    const alertStatus = alertService.isEnabled ? "enabled" : "disabled";
    console.info(
      `Gamige listening on http://${config.host}:${config.port}/mcp (Token auth: ${authStatus}, dazoge.info: ${dazogeStatus}, myimpex.ge: ${impexStatus}, Alerts: ${alertStatus})`,
    );
  });

  const shutdown = (signal: string) => {
    console.info(`Received ${signal}, shutting down Gamige...`);
    server.close(() => {
      process.exit(0);
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main();
