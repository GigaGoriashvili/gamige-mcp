#!/usr/bin/env node

const MCP_URL = (process.env.MCP_URL || "https://gamige-mcp.vercel.app/mcp").trim();
const MCP_TOKEN = (process.env.MCP_TOKEN || "").trim();

if (!MCP_TOKEN) {
  console.error("ERROR: MCP_TOKEN environment variable is required.");
  process.exit(1);
}

const EXPECTED_TOOLS = [
  "search_products",
  "compare_product_prices",
  "lookup_barcode",
  "list_stores",
  "get_top_discounts",
  "get_categories",
  "get_product_nutrition",
  "get_fuel_prices",
  "get_mobile_tariffs",
  "find_nearest_branches",
];

const BASE_HEADERS = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};

async function postRpc(payload, { authenticated = true } = {}) {
  const headers = authenticated
    ? { ...BASE_HEADERS, authorization: `Bearer ${MCP_TOKEN}` }
    : BASE_HEADERS;

  const response = await fetch(MCP_URL, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(25_000),
  });

  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Non-JSON body will be surfaced in assertion errors.
  }

  return { status: response.status, json, text };
}

function parseToolPayload(rpcResponse, toolName) {
  if (rpcResponse.status !== 200) {
    throw new Error(`HTTP ${rpcResponse.status}: ${rpcResponse.text.slice(0, 200)}`);
  }
  const result = rpcResponse.json?.result;
  if (!result) {
    throw new Error(`Missing JSON-RPC result for ${toolName}`);
  }
  if (result.isError === true) {
    const errText = result.content?.[0]?.text ?? "unknown tool error";
    throw new Error(`Tool returned isError=true: ${errText.slice(0, 240)}`);
  }
  const text = result.content?.[0]?.text;
  if (typeof text !== "string") {
    throw new Error(`Missing text content for ${toolName}`);
  }
  return JSON.parse(text);
}

async function runCheck(name, fn) {
  const start = Date.now();
  try {
    const detail = await fn();
    const elapsed = Date.now() - start;
    console.log(`[PASS] ${name} (${elapsed}ms)${detail ? ` — ${detail}` : ""}`);
    return true;
  } catch (error) {
    const elapsed = Date.now() - start;
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[FAIL] ${name} (${elapsed}ms) — ${message}`);
    return false;
  }
}

async function main() {
  console.log(`Running Gamige live smoke test against ${MCP_URL}`);

  const results = [];

  results.push(
    await runCheck("auth guard (no token -> 401)", async () => {
      const res = await postRpc(
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        { authenticated: false },
      );
      if (res.status !== 401) {
        throw new Error(`Expected HTTP 401, got HTTP ${res.status}`);
      }
      return "HTTP 401";
    }),
  );

  results.push(
    await runCheck("tools/list (all 10 tools registered)", async () => {
      const res = await postRpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      if (res.status !== 200) {
        throw new Error(`Expected HTTP 200, got HTTP ${res.status}`);
      }
      const names = (res.json?.result?.tools ?? []).map((t) => t.name);
      const missing = EXPECTED_TOOLS.filter((name) => !names.includes(name));
      if (missing.length > 0) {
        throw new Error(`Missing tools: ${missing.join(", ")}`);
      }
      return `${names.length} tools`;
    }),
  );

  results.push(
    await runCheck("get_categories (grocery)", async () => {
      const res = await postRpc({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "get_categories", arguments: { store_type: "grocery" } },
      });
      const data = parseToolPayload(res, "get_categories");
      if (!Array.isArray(data.categories) || data.categories.length === 0) {
        throw new Error("Expected non-empty categories array");
      }
      return `${data.categories.length} categories`;
    }),
  );

  results.push(
    await runCheck("search_products (q='რძე', schema check)", async () => {
      const res = await postRpc({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "search_products", arguments: { q: "რძე", limit: 2 } },
      });
      const data = parseToolPayload(res, "search_products");
      if (!Array.isArray(data.results) || data.results.length === 0) {
        throw new Error("Expected non-empty results array");
      }
      const first = data.results[0];
      if (typeof first?.cheapestStore?.price !== "number") {
        throw new Error("First product missing numeric cheapestStore.price (possible schema drift)");
      }
      return `${data.results.length} results, cheapest=${first.cheapestStore.store} ${first.cheapestStore.price} GEL`;
    }),
  );

  results.push(
    await runCheck("get_fuel_prices", async () => {
      const res = await postRpc({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "get_fuel_prices", arguments: {} },
      });
      const data = parseToolPayload(res, "get_fuel_prices");
      if (!Array.isArray(data.prices) || data.prices.length === 0) {
        throw new Error("Expected non-empty fuel prices array");
      }
      return `${data.prices.length} fuel entries`;
    }),
  );

  results.push(
    await runCheck("get_mobile_tariffs", async () => {
      const res = await postRpc({
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "get_mobile_tariffs", arguments: {} },
      });
      const data = parseToolPayload(res, "get_mobile_tariffs");
      if (!Array.isArray(data.packages) || data.packages.length === 0) {
        throw new Error("Expected non-empty mobile tariff packages array");
      }
      return `${data.packages.length} packages`;
    }),
  );

  const failed = results.filter((ok) => !ok).length;
  if (failed > 0) {
    console.error(`\nSmoke test failed: ${failed}/${results.length} checks failed.`);
    process.exit(1);
  }

  console.log(`\nAll ${results.length}/${results.length} smoke test checks passed.`);
}

main().catch((error) => {
  console.error("Smoke test crashed:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
