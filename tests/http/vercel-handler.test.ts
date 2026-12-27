import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import handler from "../../api/mcp.js";

const MCP_HEADERS = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};

async function startVercelHandlerServer(): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const server: Server = createServer((req, res) => {
    void handler(req as unknown as VercelRequest, res as unknown as VercelResponse);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe("Vercel /api/mcp stateless handler", () => {
  const cleanups: Array<() => Promise<void>> = [];
  const originalEnv = process.env.MCP_AUTH_TOKENS;

  afterEach(async () => {
    if (originalEnv === undefined) {
      delete process.env.MCP_AUTH_TOKENS;
    } else {
      process.env.MCP_AUTH_TOKENS = originalEnv;
    }
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it("enforces MCP_AUTH_TOKENS via Bearer header and ?token= query param, and handles POST/GET/DELETE/OPTIONS", async () => {
    process.env.MCP_AUTH_TOKENS = "giga:tok-giga-123,friend1:tok-friend1-456";
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const srv = await startVercelHandlerServer();
    cleanups.push(srv.close);

    // CORS preflight succeeds without auth
    const optRes = await fetch(`${srv.baseUrl}/mcp`, { method: "OPTIONS" });
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("access-control-allow-origin")).toBe("*");

    // Unauthenticated POST, GET, DELETE -> 401
    for (const method of ["POST", "GET", "DELETE"]) {
      const res = await fetch(`${srv.baseUrl}/mcp`, {
        method,
        headers: method === "POST" ? MCP_HEADERS : undefined,
        body:
          method === "POST"
            ? JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
            : undefined,
      });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "Unauthorized" });
    }

    // Authenticated POST via Authorization: Bearer -> 200 + 10 tools
    const listRes = await fetch(`${srv.baseUrl}/mcp`, {
      method: "POST",
      headers: {
        ...MCP_HEADERS,
        authorization: "Bearer tok-giga-123",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    expect(listJson.result.tools).toHaveLength(10);

    // Authenticated POST via ?token= query parameter -> 200 + initialize
    const initRes = await fetch(`${srv.baseUrl}/mcp?token=tok-friend1-456`, {
      method: "POST",
      headers: MCP_HEADERS,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "test-client", version: "1.0.0" },
        },
      }),
    });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as {
      result: {
        instructions?: string;
        serverInfo: {
          name: string;
          description?: string;
          icons?: Array<{ src: string; mimeType?: string }>;
        };
      };
    };
    expect(initJson.result.serverInfo.name).toBe("Gamige");
    expect(initJson.result.serverInfo.description).toBeTruthy();
    expect(initJson.result.serverInfo.description).not.toMatch(/gamige\.com|dazoge\.info|myimpex\.ge/i);
    expect(initJson.result.instructions).toContain("Dynamic guidance:");
    expect(initJson.result.instructions).toContain("hints");
    expect(initJson.result.instructions).toContain("Adapt the format");
    expect(initJson.result.instructions).toContain("unitPrice");
    expect(initJson.result.instructions).toContain("Beyond catalog:");
    expect(initJson.result.instructions).toContain("offer a web search");
    expect(initJson.result.instructions).not.toContain("Markdown table");
    expect(initJson.result.instructions).not.toMatch(/gamige\.com|dazoge\.info|myimpex\.ge/i);
    const icons = initJson.result.serverInfo.icons ?? [];
    expect(icons.length).toBeGreaterThanOrEqual(4);
    expect(icons[0]).toMatchObject({
      mimeType: "image/png",
      sizes: ["128x128"],
    });
    expect(icons[0]?.src).toMatch(/^https:\/\/.+\/icon\.png$/);
    expect(
      icons.some(
        (icon) =>
          icon.mimeType === "image/svg+xml" &&
          /^data:image\/svg\+xml;base64,/.test(icon.src),
      ),
    ).toBe(true);

    // Authenticated GET and DELETE -> 405 Method Not Allowed
    for (const method of ["GET", "DELETE"]) {
      const res = await fetch(`${srv.baseUrl}/mcp?token=tok-giga-123`, {
        method,
      });
      expect(res.status).toBe(405);
      const body = (await res.json()) as { error: { code: number } };
      expect(body.error.code).toBe(-32000);
    }

    // Logs must include user names and never raw tokens
    const allLogs = [...infoSpy.mock.calls, ...warnSpy.mock.calls]
      .flat()
      .join(" ");
    expect(allLogs).toContain("user=giga");
    expect(allLogs).toContain("user=friend1");
    expect(allLogs).not.toContain("tok-giga-123");
    expect(allLogs).not.toContain("tok-friend1-456");
  });

  it("disables authentication when MCP_AUTH_TOKENS is empty", async () => {
    process.env.MCP_AUTH_TOKENS = "";
    const srv = await startVercelHandlerServer();
    cleanups.push(srv.close);

    const res = await fetch(`${srv.baseUrl}/mcp`, {
      method: "POST",
      headers: MCP_HEADERS,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { result: { tools: unknown[] } };
    expect(json.result.tools).toHaveLength(10);
  });
});
