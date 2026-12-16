import { InMemoryCacheStore } from "./cache/memory-cache.js";
import { GamigeApiClient } from "./client/gamige-client.js";
import { loadConfig } from "./config.js";
import { createHttpApp } from "./http/app.js";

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

  const app = createHttpApp({
    client,
    authTokensRaw: config.authTokensRaw,
    authToken: config.authToken,
    baseUrl: config.gamigeBaseUrl,
  });

  const server = app.listen(config.port, config.host, () => {
    const authStatus =
      config.authTokensRaw || config.authToken ? "enabled" : "disabled";
    console.info(
      `gamige-mcp listening on http://${config.host}:${config.port}/mcp (Token auth: ${authStatus})`,
    );
  });

  const shutdown = (signal: string) => {
    console.info(`Received ${signal}, shutting down gamige-mcp...`);
    server.close(() => {
      process.exit(0);
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main();
