import express, { type Express } from "express";
import type { CacheStore } from "../cache/cache-store.js";
import type { DazogeApiClient } from "../client/dazoge-client.js";
import type { GamigeApiClient } from "../client/gamige-client.js";
import type { ImpexApiClient } from "../client/impex-client.js";
import type { AlertService } from "../monitoring/alerts.js";
import { resolveAuthTokenEntries } from "./auth.js";
import { createStatelessMcpHandler, type McpIncomingRequest } from "./mcp-handler.js";
import type { AuthTokenEntry } from "./auth.js";

export interface HttpAppOptions {
  client: GamigeApiClient;
  dazogeClient?: DazogeApiClient | null;
  impexClient?: ImpexApiClient | null;
  cache?: CacheStore | null;
  authTokensRaw?: string;
  authToken?: string;
  getAuthTokens?: () =>
    | readonly AuthTokenEntry[]
    | Promise<readonly AuthTokenEntry[]>;
  baseUrl?: string;
  dazogeBaseUrl?: string;
  impexBaseUrl?: string;
  serverName?: string;
  serverVersion?: string;
  alertService?: AlertService | null;
}

export function createHttpApp(options: HttpAppOptions): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));

  const serviceName = options.serverName ?? "Gamige";

  app.get("/health", (_req, res) => {
    res.status(200).json({
      status: "ok",
      service: serviceName,
    });
  });

  const authEntries = resolveAuthTokenEntries({
    authTokensRaw: options.authTokensRaw,
    authToken: options.authToken,
  });

  const mcpHandler = createStatelessMcpHandler({
    client: options.client,
    dazogeClient: options.dazogeClient,
    impexClient: options.impexClient,
    cache: options.cache,
    baseUrl: options.baseUrl,
    dazogeBaseUrl: options.dazogeBaseUrl,
    impexBaseUrl: options.impexBaseUrl,
    serverName: serviceName,
    serverVersion: options.serverVersion,
    alertService: options.alertService,
    getAuthTokens: options.getAuthTokens ?? (() => authEntries),
  });

  app.all("/mcp", (req, res) => {
    void mcpHandler(req as unknown as McpIncomingRequest, res);
  });

  return app;
}
