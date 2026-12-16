import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { type Express } from "express";
import type { GamigeApiClient } from "../client/gamige-client.js";
import { createGamigeMcpServer } from "../mcp/server.js";
import {
  createBearerAuthMiddleware,
  resolveAuthTokenEntries,
} from "./auth.js";

export interface HttpAppOptions {
  client: GamigeApiClient;
  authTokensRaw?: string;
  authToken?: string;
  baseUrl?: string;
  serverName?: string;
  serverVersion?: string;
}

const METHOD_NOT_ALLOWED_BODY = {
  jsonrpc: "2.0",
  error: {
    code: -32000,
    message: "Method not allowed.",
  },
  id: null,
};

export function createHttpApp(options: HttpAppOptions): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));

  app.get("/health", (_req, res) => {
    res.status(200).json({
      status: "ok",
      service: options.serverName ?? "gamige-mcp",
    });
  });

  const authEntries = resolveAuthTokenEntries({
    authTokensRaw: options.authTokensRaw,
    authToken: options.authToken,
  });
  const authMiddleware = createBearerAuthMiddleware(authEntries);

  app.post("/mcp", authMiddleware, async (req, res) => {
    const server = createGamigeMcpServer(options.client, {
      name: options.serverName,
      version: options.serverVersion,
      baseUrl: options.baseUrl,
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on("close", () => {
      void transport.close().catch(() => {});
      void server.close().catch(() => {});
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: {
            code: -32603,
            message:
              error instanceof Error ? error.message : "Internal server error",
          },
          id: null,
        });
      }
    }
  });

  app.get("/mcp", authMiddleware, (_req, res) => {
    res.status(405).json(METHOD_NOT_ALLOWED_BODY);
  });

  app.delete("/mcp", authMiddleware, (_req, res) => {
    res.status(405).json(METHOD_NOT_ALLOWED_BODY);
  });

  return app;
}
