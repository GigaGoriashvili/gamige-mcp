import { InMemoryCacheStore } from "./cache/memory-cache.js";
import { DazogeApiClient } from "./client/dazoge-client.js";
import { GamigeApiClient } from "./client/gamige-client.js";
import { loadConfig } from "./config.js";
import { createHttpApp } from "./http/app.js";
import { resolveAuthTokenEntries } from "./http/auth.js";
import {
  createDynamicAuthTokenProvider,
  resolveUpstashRedisConfig,
} from "./http/token-store.js";

function main(): void {
  const config = loadConfig();

  const cache = new InMemoryCacheStore({
    defaultTtlMs: config.cacheDefaultTtlMs,
    maxEntries: config.cacheMaxEntries,
  });

  const client = new GamigeApiClient({
    baseUrl: config.gamigeBaseUrl,
    userAgent: config.userAgent,
    timeoutMs: config.requestTimeoutMs,
    cache,
  });

  const dazogeClient = config.dazogeEnabled
    ? new DazogeApiClient({
        baseUrl: config.dazogeBaseUrl,
        userAgent: config.userAgent,
        timeoutMs: config.requestTimeoutMs,
        cache,
      })
    : null;

  const redisConfig = resolveUpstashRedisConfig(process.env);
  const envAuthEntries = resolveAuthTokenEntries({
    authTokensRaw: config.authTokensRaw,
    authToken: config.authToken,
  });
  const getAuthTokens = createDynamicAuthTokenProvider({
    redis: redisConfig,
    cacheTtlMs: config.mcpAuthCacheTtlMs,
    getEnvTokens: () => envAuthEntries,
  });

  const app = createHttpApp({
    client,
    dazogeClient,
    getAuthTokens,
    baseUrl: config.gamigeBaseUrl,
    dazogeBaseUrl: config.dazogeBaseUrl,
  });

  const server = app.listen(config.port, config.host, () => {
    const authStatus = redisConfig
      ? "redis+env"
      : config.authTokensRaw || config.authToken
        ? "enabled"
        : "disabled";
    const dazogeStatus = dazogeClient ? "enabled" : "disabled";
    console.info(
      `Gamige listening on http://${config.host}:${config.port}/mcp (Token auth: ${authStatus}, dazoge.info: ${dazogeStatus})`,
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
