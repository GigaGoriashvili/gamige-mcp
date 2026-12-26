import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { CacheStore } from "../cache/cache-store.js";
import type { DazogeApiClient } from "../client/dazoge-client.js";
import type { GamigeApiClient } from "../client/gamige-client.js";
import type { ImpexApiClient } from "../client/impex-client.js";
import type { AlertService } from "../monitoring/alerts.js";
import { createGamigeMcpServer } from "../mcp/server.js";
import { authenticateRequest, type AuthTokenEntry } from "./auth.js";

export interface StatelessMcpHandlerOptions {
  client: GamigeApiClient;
  dazogeClient?: DazogeApiClient | null;
  impexClient?: ImpexApiClient | null;
  cache?: CacheStore | null;
  baseUrl?: string;
  dazogeBaseUrl?: string;
  impexBaseUrl?: string;
  serverName?: string;
  serverVersion?: string;
  alertService?: AlertService | null;
  getAuthTokens?: () =>
    | readonly AuthTokenEntry[]
    | Promise<readonly AuthTokenEntry[]>;
}

export type McpIncomingRequest = IncomingMessage & {
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
};

const METHOD_NOT_ALLOWED_BODY = {
  jsonrpc: "2.0",
  error: {
    code: -32000,
    message: "Method not allowed.",
  },
  id: null,
};

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function applyCorsHeaders(res: ServerResponse): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
  );
  res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");
}

export function createStatelessMcpHandler(
  options: StatelessMcpHandlerOptions,
): (req: McpIncomingRequest, res: ServerResponse) => Promise<void> {
  return async (req: McpIncomingRequest, res: ServerResponse): Promise<void> => {
    applyCorsHeaders(res);

    const method = (req.method ?? "UNKNOWN").toUpperCase();

    if (method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }

    let entries: readonly AuthTokenEntry[];
    try {
      entries = options.getAuthTokens ? await options.getAuthTokens() : [];
    } catch {
      console.warn(`[mcp] method=${method} auth=backend_unavailable`);
      if (options.alertService) {
        await options.alertService.flush(3_000);
      }
      sendJson(res, 503, {
        error: "Authentication service temporarily unavailable",
      });
      return;
    }
    const auth = authenticateRequest(
      {
        headers: req.headers,
        url: req.url,
        query: req.query,
        method,
      },
      entries,
    );

    if (!auth.ok) {
      console.warn(`[mcp] method=${method} auth=unauthorized`);
      res.setHeader("WWW-Authenticate", "Bearer");
      sendJson(res, 401, { error: "Unauthorized" });
      return;
    }

    console.info(`[mcp] method=${method} user=${auth.user}`);

    if (method === "GET" || method === "DELETE") {
      res.setHeader("Allow", "POST");
      sendJson(res, 405, METHOD_NOT_ALLOWED_BODY);
      return;
    }

    if (method !== "POST") {
      res.setHeader("Allow", "POST, GET, DELETE, OPTIONS");
      sendJson(res, 405, METHOD_NOT_ALLOWED_BODY);
      return;
    }

    let parsedBody: unknown;
    try {
      parsedBody = req.body;
    } catch {
      sendJson(res, 400, {
        jsonrpc: "2.0",
        error: {
          code: -32700,
          message: "Parse error: Invalid JSON",
        },
        id: null,
      });
      return;
    }

    if (typeof parsedBody === "string") {
      if (parsedBody.trim() === "") {
        parsedBody = undefined;
      } else {
        try {
          parsedBody = JSON.parse(parsedBody);
        } catch {
          sendJson(res, 400, {
            jsonrpc: "2.0",
            error: {
              code: -32700,
              message: "Parse error: Invalid JSON",
            },
            id: null,
          });
          return;
        }
      }
    }

    const server = createGamigeMcpServer(options.client, {
      name: options.serverName,
      version: options.serverVersion,
      baseUrl: options.baseUrl,
      dazogeClient: options.dazogeClient,
      dazogeBaseUrl: options.dazogeBaseUrl,
      impexClient: options.impexClient,
      impexBaseUrl: options.impexBaseUrl,
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    const cleanup = () => {
      void transport.close().catch(() => {});
      void server.close().catch(() => {});
    };

    res.on("close", cleanup);

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, parsedBody);
    } catch (error) {
      cleanup();
      options.alertService?.notify({
        dedupeKey: "mcp-server:unhandled_error",
        severity: "critical",
        source: "mcp-server",
        title: "Unhandled error in MCP HTTP handler",
        message: error instanceof Error ? error.message : "Internal server error",
        details: { method },
      });
      if (!res.headersSent) {
        sendJson(res, 500, {
          jsonrpc: "2.0",
          error: {
            code: -32603,
            message:
              error instanceof Error ? error.message : "Internal server error",
          },
          id: null,
        });
      }
    } finally {
      const flushes: Promise<void>[] = [];
      if (options.alertService) {
        flushes.push(options.alertService.flush(3_000));
      }
      if (options.cache?.flush) {
        flushes.push(options.cache.flush(1_500));
      }
      if (flushes.length > 0) {
        await Promise.allSettled(flushes);
      }
    }
  };
}
