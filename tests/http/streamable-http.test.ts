import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoopCacheStore } from "../../src/cache/cache-store.js";
import { GamigeApiClient } from "../../src/client/gamige-client.js";
import { createHttpApp } from "../../src/http/app.js";
import { createDynamicAuthTokenProvider } from "../../src/http/token-store.js";
import { AlertService } from "../../src/monitoring/alerts.js";

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function startTestServer(options: {
  fetchFn: typeof fetch;
  authToken?: string;
}): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const apiClient = new GamigeApiClient({
    cache: new NoopCacheStore(),
    fetchFn: options.fetchFn,
    sleepFn: async () => {},
  });

  const app = createHttpApp({
    client: apiClient,
    authToken: options.authToken,
  });

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });

  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe("Streamable HTTP MCP server", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it("serves /health, rejects GET /mcp with 405, and executes tools via StreamableHTTPClientTransport", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/search")) {
        return jsonResp({
          results: [
            {
              id: "7541",
              name: "BASSO Olive Oil 500ml",
              prices: { Agrohub: 12.95, Carrefour: 19.95 },
              slug: "basso-7541",
              storeType: "grocery",
            },
          ],
          total: 1,
          page: 1,
          limit: 5,
        });
      }
      if (url.includes("/api/fuel")) {
        return jsonResp({
          warming_up: false,
          cached_at: "2026-12-16T14:48:44.839Z",
          stale: false,
          prices: [
            {
              company: "Lukoil",
              fuel_type: "ევრო რეგულარი",
              grade: "RON 92",
              price: 3.87,
              original_name: "Euro Regular",
            },
          ],
        });
      }
      return new Response("Not found", { status: 404 });
    });

    const srv = await startTestServer({ fetchFn: fetchMock });
    cleanups.push(srv.close);

    // /health
    const healthRes = await fetch(`${srv.baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({ status: "ok", service: "Gamige" });

    // GET /mcp -> 405 in stateless mode
    const getRes = await fetch(`${srv.baseUrl}/mcp`);
    expect(getRes.status).toBe(405);

    // Connect official MCP client via Streamable HTTP
    const client = new Client({ name: "http-test-client", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${srv.baseUrl}/mcp`));
    await client.connect(transport);
    cleanups.push(async () => {
      await client.close();
    });

    const { tools } = await client.listTools();
    expect(tools).toHaveLength(10);

    const searchResult = await client.callTool({
      name: "search_products",
      arguments: { q: "basso", limit: 5 },
    });
    expect(searchResult.isError).not.toBe(true);
    const searchText = (searchResult.content as Array<{ text: string }>)[0]!.text;
    const parsedSearch = JSON.parse(searchText) as {
      results: Array<{ cheapestStore: { store: string; price: number } }>;
    };
    expect(parsedSearch.results[0]?.cheapestStore).toEqual({
      store: "აგროჰაბი",
      price: 12.95,
    });

    const fuelResult = await client.callTool({
      name: "get_fuel_prices",
      arguments: {},
    });
    expect(fuelResult.isError).not.toBe(true);
    const fuelText = (fuelResult.content as Array<{ text: string }>)[0]!.text;
    const parsedFuel = JSON.parse(fuelText) as { cheapest: { company: string; price: number } };
    expect(parsedFuel.cheapest).toMatchObject({ company: "Lukoil", price: 3.87 });
  });

  it("enforces optional Bearer token authentication on /mcp when configured", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ counts: { ყველა: 10, dairy: 5 } }),
    );
    const srv = await startTestServer({
      fetchFn: fetchMock,
      authToken: "secret-123",
    });
    cleanups.push(srv.close);

    // Unauthenticated POST /mcp -> 401
    const unauth = await fetch(`${srv.baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("www-authenticate")).toBe("Bearer");

    // Authenticated MCP client succeeds
    const client = new Client({ name: "auth-client", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(
      new URL(`${srv.baseUrl}/mcp`),
      {
        requestInit: {
          headers: {
            Authorization: "Bearer secret-123",
          },
        },
      },
    );
    await client.connect(transport);
    cleanups.push(async () => {
      await client.close();
    });

    const { tools } = await client.listTools();
    expect(tools).toHaveLength(10);
  });

  it("returns HTTP 503 and flushes alerts when auth token backend fails on cold start", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const alertService = new AlertService({ config: null });
    const flushSpy = vi.spyOn(alertService, "flush").mockResolvedValue();

    const apiClient = new GamigeApiClient({
      cache: new NoopCacheStore(),
      fetchFn: vi.fn<typeof fetch>(),
      sleepFn: async () => {},
    });

    const getAuthTokens = createDynamicAuthTokenProvider({
      redis: { url: "https://r.upstash.io", token: "sec" },
      alertService,
      getEnvTokens: () => [],
      fetchFn: vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("Redis down", { status: 503 })),
    });

    const app = createHttpApp({
      client: apiClient,
      alertService,
      getAuthTokens,
    });

    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    cleanups.push(
      () =>
        new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
        }),
    );

    const address = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: "Authentication service temporarily unavailable",
    });
    expect(flushSpy).toHaveBeenCalledWith(3_000);
    expect(warnSpy).toHaveBeenCalledWith(
      "[mcp] method=POST auth=backend_unavailable",
    );

    warnSpy.mockRestore();
  });

  it("flushes cache after handling an MCP tool request", async () => {
    const cacheFlush = vi.fn(async () => {});
    const cache = {
      ...new NoopCacheStore(),
      get: async () => undefined,
      set: async () => {},
      delete: async () => {},
      clear: async () => {},
      flush: cacheFlush,
    };

    const apiClient = new GamigeApiClient({
      cache,
      fetchFn: vi.fn<typeof fetch>().mockResolvedValue(
        jsonResp({ counts: { ყველა: 10, dairy: 5 } }),
      ),
      sleepFn: async () => {},
    });

    const app = createHttpApp({
      client: apiClient,
      cache,
    });

    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    cleanups.push(
      () =>
        new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
        }),
    );

    const address = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

    expect(res.status).toBe(200);
    expect(cacheFlush).toHaveBeenCalledWith(1_500);
  });
});
