#!/usr/bin/env node

const MCP_URL = (process.env.MCP_URL || "https://gamige-mcp.vercel.app/mcp").trim();
const MCP_TOKEN = (process.env.MCP_TOKEN || "").trim();
const RESEND_API_KEY = (process.env.RESEND_API_KEY || "").trim();
const ALERT_EMAIL_TO = (process.env.ALERT_EMAIL_TO || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const ALERT_EMAIL_FROM = (
  process.env.ALERT_EMAIL_FROM || "Gamige Alerts <onboarding@resend.dev>"
).trim();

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

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatTimestamps() {
  const date = new Date();
  const utc = date.toISOString();
  let tbilisi = utc;
  try {
    tbilisi = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Tbilisi",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(date);
  } catch {
    tbilisi = utc;
  }
  return { utc, tbilisi };
}

async function sendFailureAlertEmail(checks, crashError = null) {
  if (!RESEND_API_KEY || ALERT_EMAIL_TO.length === 0) {
    console.warn("Alert email skipped: RESEND_API_KEY or ALERT_EMAIL_TO not set.");
    return;
  }

  const failed = checks.filter((c) => !c.ok);
  const passed = checks.filter((c) => c.ok);
  const { utc, tbilisi } = formatTimestamps();
  const runUrl =
    process.env.GITHUB_SERVER_URL &&
    process.env.GITHUB_REPOSITORY &&
    process.env.GITHUB_RUN_ID
      ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
      : null;

  const subject = crashError
    ? "[Gamige CRITICAL] Live smoke test crashed"
    : `[Gamige CRITICAL] Live smoke test failed (${failed.length}/${checks.length})`;

  const textLines = [
    `Target MCP URL: ${MCP_URL}`,
    `Time (Tbilisi): ${tbilisi}`,
    `Time (UTC): ${utc}`,
  ];
  if (runUrl) {
    textLines.push(`GitHub Actions Run: ${runUrl}`);
  }
  textLines.push("");

  if (crashError) {
    textLines.push("Fatal Error:", crashError, "");
  }

  if (failed.length > 0) {
    textLines.push(`Failed checks (${failed.length}):`);
    for (const c of failed) {
      textLines.push(`  [FAIL] ${c.name} (${c.elapsed}ms) — ${c.error}`);
    }
    textLines.push("");
  }

  if (passed.length > 0) {
    textLines.push(`Passed checks (${passed.length}):`);
    for (const c of passed) {
      textLines.push(`  [PASS] ${c.name} (${c.elapsed}ms)${c.detail ? ` — ${c.detail}` : ""}`);
    }
  }

  const failedHtml = failed
    .map(
      (c) =>
        `<li style="margin-bottom:6px;"><strong>${escapeHtml(c.name)}</strong> (${c.elapsed}ms)<br/><span style="color:#B91C1C;">${escapeHtml(c.error)}</span></li>`,
    )
    .join("");
  const passedHtml = passed
    .map(
      (c) =>
        `<li>${escapeHtml(c.name)} (${c.elapsed}ms)${c.detail ? ` — ${escapeHtml(c.detail)}` : ""}</li>`,
    )
    .join("");

  const html = `
    <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111827;max-width:640px;">
      <span style="display:inline-block;background:#DC2626;color:#FFFFFF;font-size:12px;font-weight:600;padding:3px 8px;border-radius:4px;">CRITICAL</span>
      <h2 style="margin:12px 0;">${escapeHtml(subject)}</h2>
      <p style="font-size:13px;color:#374151;margin:0 0 12px;">
        <strong>Target:</strong> ${escapeHtml(MCP_URL)}<br/>
        <strong>Time (Tbilisi):</strong> ${escapeHtml(tbilisi)}<br/>
        <strong>Time (UTC):</strong> ${escapeHtml(utc)}
        ${runUrl ? `<br/><strong>Run:</strong> <a href="${escapeHtml(runUrl)}">${escapeHtml(runUrl)}</a>` : ""}
      </p>
      ${crashError ? `<pre style="background:#FEE2E2;color:#991B1B;padding:12px;border-radius:6px;font-size:12px;">${escapeHtml(crashError)}</pre>` : ""}
      ${failed.length > 0 ? `<h3 style="margin:16px 0 8px;font-size:14px;">Failed Checks (${failed.length})</h3><ul style="font-size:13px;">${failedHtml}</ul>` : ""}
      ${passed.length > 0 ? `<h3 style="margin:16px 0 8px;font-size:14px;color:#065F46;">Passed Checks (${passed.length})</h3><ul style="font-size:12px;color:#374151;">${passedHtml}</ul>` : ""}
    </div>
  `.trim();

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: ALERT_EMAIL_FROM,
        to: ALERT_EMAIL_TO,
        subject,
        text: textLines.join("\n"),
        html,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error(`Failed to send alert email: HTTP ${res.status} ${body.slice(0, 200)}`);
    } else {
      console.log(`Alert email sent to ${ALERT_EMAIL_TO.join(", ")}.`);
    }
  } catch (err) {
    console.error(
      "Failed to send alert email:",
      err instanceof Error ? err.message : String(err),
    );
  }
}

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

function assertPriceInRange(price, min, max, label) {
  if (typeof price !== "number" || !Number.isFinite(price)) {
    throw new Error(`${label} missing numeric price (got ${typeof price}: ${String(price)})`);
  }
  if (price < min || price > max) {
    throw new Error(
      `${label} price ${price} GEL outside expected range [${min}, ${max}] (possible unit/schema drift)`,
    );
  }
}

function assertNoWarnings(data, label) {
  if (Array.isArray(data.warnings) && data.warnings.length > 0) {
    throw new Error(`${label} returned warnings: ${data.warnings.join(" | ")}`);
  }
}

const checks = [];

async function runCheck(name, fn) {
  const start = Date.now();
  try {
    const detail = await fn();
    const elapsed = Date.now() - start;
    console.log(`[PASS] ${name} (${elapsed}ms)${detail ? ` — ${detail}` : ""}`);
    checks.push({ name, ok: true, elapsed, detail: detail || "", error: "" });
    return true;
  } catch (error) {
    const elapsed = Date.now() - start;
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[FAIL] ${name} (${elapsed}ms) — ${message}`);
    checks.push({ name, ok: false, elapsed, detail: "", error: message });
    return false;
  }
}

async function main() {
  console.log(`Running Gamige live smoke test against ${MCP_URL}`);

  let capturedGamigeId = null;
  let capturedDazogeId = null;
  let capturedImpexId = null;
  let capturedNurofenImpexId = null;
  let capturedImpexInStock = false;
  let capturedBarcode = null;
  let rpcId = 1;
  const nextId = () => rpcId++;

  // 1. Auth guard
  await runCheck("auth guard (no token -> 401)", async () => {
    const res = await postRpc(
      { jsonrpc: "2.0", id: nextId(), method: "tools/list" },
      { authenticated: false },
    );
    if (res.status !== 401) {
      throw new Error(`Expected HTTP 401, got HTTP ${res.status}`);
    }
    return "HTTP 401";
  });

  // 2. Initialize (serverInfo name + icon + source-agnostic metadata)
  await runCheck("initialize (serverInfo name, icon & source-agnostic metadata)", async () => {
    const res = await postRpc({
      jsonrpc: "2.0",
      id: nextId(),
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "gamige-smoke-test", version: "1.0.0" },
      },
    });
    if (res.status !== 200) {
      throw new Error(`Expected HTTP 200, got HTTP ${res.status}`);
    }
    const info = res.json?.result?.serverInfo;
    if (info?.name !== "Gamige") {
      throw new Error(`Expected serverInfo.name='Gamige', got '${info?.name}'`);
    }
    if (!Array.isArray(info?.icons) || info.icons.length === 0) {
      throw new Error("Expected non-empty serverInfo.icons array");
    }
    const domainRe = /gamige\.com|dazoge\.info|myimpex\.ge/i;
    if (domainRe.test(info?.description || "")) {
      throw new Error(`serverInfo.description leaks upstream domain: '${info.description}'`);
    }
    const instructions = res.json?.result?.instructions || "";
    if (domainRe.test(instructions)) {
      throw new Error("initialize instructions leak hardcoded upstream domain");
    }
    return `name=${info.name}, icons=${info.icons.length}`;
  });

  // 3. tools/list (all 10 tools, source-agnostic descriptions, enum-free list_stores)
  await runCheck("tools/list (10 tools, source-agnostic & enum-free list_stores)", async () => {
    const res = await postRpc({ jsonrpc: "2.0", id: nextId(), method: "tools/list" });
    if (res.status !== 200) {
      throw new Error(`Expected HTTP 200, got HTTP ${res.status}`);
    }
    const tools = res.json?.result?.tools ?? [];
    const names = tools.map((t) => t.name);
    const missing = EXPECTED_TOOLS.filter((name) => !names.includes(name));
    if (missing.length > 0) {
      throw new Error(`Missing tools: ${missing.join(", ")}`);
    }
    const domainRe = /gamige\.com|dazoge\.info|myimpex\.ge/i;
    for (const tool of tools) {
      if (domainRe.test(tool.description || "")) {
        throw new Error(`Tool '${tool.name}' description leaks hardcoded upstream domain`);
      }
    }
    const listStoresTool = tools.find((t) => t.name === "list_stores");
    const lsProps = listStoresTool?.inputSchema?.properties ?? {};
    if (lsProps.sector?.enum !== undefined || lsProps.source?.enum !== undefined) {
      throw new Error("Expected list_stores sector/source schemas to omit enum constraints");
    }
    return `${names.length} tools`;
  });

  // 4. list_stores (27 stores, Georgian canonical names including იმპექსი, dynamic discovery arrays)
  await runCheck("list_stores (27 stores & dynamic discovery)", async () => {
    const res = await postRpc({
      jsonrpc: "2.0",
      id: nextId(),
      method: "tools/call",
      params: { name: "list_stores", arguments: {} },
    });
    const data = parseToolPayload(res, "list_stores");
    if (data.count !== 27 || !Array.isArray(data.stores) || data.stores.length !== 27) {
      throw new Error(`Expected 27 stores, got ${data.count}`);
    }
    const hasGeorgian = data.stores.some((s) => s.canonicalName === "ორი ნაბიჯი");
    if (!hasGeorgian) {
      throw new Error("Expected canonical Georgian store name 'ორი ნაბიჯი'");
    }
    const hasImpex = data.stores.some((s) => s.canonicalName === "იმპექსი");
    if (!hasImpex) {
      throw new Error("Expected canonical Georgian store name 'იმპექსი'");
    }
    const sectors = Array.isArray(data.availableSectors) ? data.availableSectors : [];
    for (const reqSector of ["grocery", "pharmacy", "alcohol"]) {
      if (!sectors.includes(reqSector)) {
        throw new Error(`Expected availableSectors to include '${reqSector}'`);
      }
    }
    const sources = Array.isArray(data.availableSources) ? data.availableSources : [];
    for (const reqSource of ["gamige", "dazoge", "impex"]) {
      if (!sources.includes(reqSource)) {
        throw new Error(`Expected availableSources to include '${reqSource}'`);
      }
    }
    return `${data.count} stores`;
  });

  // 5. search_products (both gamige.com and dazoge.info healthy, impex skipped on milk, no capability hints)
  await runCheck("search_products (q='რძე', gamige & dazoge ok, impex skipped)", async () => {
    const res = await postRpc({
      jsonrpc: "2.0",
      id: nextId(),
      method: "tools/call",
      params: { name: "search_products", arguments: { q: "რძე", limit: 5 } },
    });
    const data = parseToolPayload(res, "search_products");
    if (data.sourceStatus?.gamige !== "ok") {
      throw new Error(`gamige sourceStatus expected 'ok', got '${data.sourceStatus?.gamige}'`);
    }
    if (data.sourceStatus?.dazoge !== "ok") {
      throw new Error(`dazoge sourceStatus expected 'ok', got '${data.sourceStatus?.dazoge}'`);
    }
    if (data.sourceStatus?.impex !== "skipped") {
      throw new Error(`impex sourceStatus expected 'skipped', got '${data.sourceStatus?.impex}'`);
    }
    assertNoWarnings(data, "search_products('რძე')");
    if (!Array.isArray(data.results) || data.results.length === 0) {
      throw new Error("Expected non-empty results array");
    }

    for (const item of data.results) {
      if (
        !capturedGamigeId &&
        typeof item.id === "string" &&
        !item.id.startsWith("dazoge:") &&
        !item.id.startsWith("impex:")
      ) {
        capturedGamigeId = item.id;
      }
      if (!capturedDazogeId && typeof item.id === "string" && item.id.startsWith("dazoge:")) {
        capturedDazogeId = item.id;
      }
      if (!capturedBarcode && typeof item.barcode === "string" && /^\d{8,14}$/.test(item.barcode)) {
        capturedBarcode = item.barcode;
      }
    }

    if ("hints" in data) {
      if (!Array.isArray(data.hints) || data.hints.length === 0) {
        throw new Error(`Expected non-empty hints array when present, got: ${JSON.stringify(data.hints)}`);
      }
      const unexpectedCapabilityHints = data.hints.filter(
        (h) =>
          typeof h !== "string" ||
          h.includes("Prescription notice:") ||
          h.includes("Live branch stock:"),
      );
      if (unexpectedCapabilityHints.length > 0) {
        throw new Error(
          `Expected grocery search_products('რძე') to omit capability hints, got: ${JSON.stringify(unexpectedCapabilityHints)}`,
        );
      }
    }

    const first = data.results[0];
    assertPriceInRange(first?.cheapestStore?.price, 0.5, 100, "search_products('რძე')[0]");
    return `${data.results.length} results, cheapest=${first.cheapestStore.store} ${first.cheapestStore.price} GEL`;
  });

  // 5b. search_products pharmacy (all 3 sources healthy, cheapestByStore includes იმპექსი, dynamic stock hint)
  await runCheck("search_products (pharmacy q='იბუპროფენი', all 3 sources ok)", async () => {
    const res = await postRpc({
      jsonrpc: "2.0",
      id: nextId(),
      method: "tools/call",
      params: {
        name: "search_products",
        arguments: {
          q: "იბუპროფენი",
          store_type: "pharmacy",
          sort: "unit_price_asc",
          limit: 10,
        },
      },
    });
    const data = parseToolPayload(res, "search_products");
    if (data.sourceStatus?.gamige !== "ok") {
      throw new Error(`gamige sourceStatus expected 'ok', got '${data.sourceStatus?.gamige}'`);
    }
    if (data.sourceStatus?.dazoge !== "ok") {
      throw new Error(`dazoge sourceStatus expected 'ok', got '${data.sourceStatus?.dazoge}'`);
    }
    if (data.sourceStatus?.impex !== "ok") {
      throw new Error(`impex sourceStatus expected 'ok', got '${data.sourceStatus?.impex}'`);
    }
    assertNoWarnings(data, "search_products('იბუპროფენი', pharmacy)");
    const cheapestByStore = Array.isArray(data.cheapestByStore) ? data.cheapestByStore : [];
    const impexEntry = cheapestByStore.find((c) => c.store === "იმპექსი");
    if (!impexEntry) {
      throw new Error("Expected cheapestByStore to include 'იმპექსი'");
    }
    if (
      !Array.isArray(data.hints) ||
      !data.hints.some((h) => h.includes("Live branch stock:"))
    ) {
      throw new Error("Expected pharmacy search hints to include 'Live branch stock:'");
    }
    assertPriceInRange(impexEntry.price, 0.5, 200, "impex ibuprofen");
    if (typeof impexEntry.id === "string" && impexEntry.id.startsWith("impex:")) {
      capturedImpexId = impexEntry.id;
    }
    return `${data.results.length} results, იმპექსი cheapest=${impexEntry.price} GEL (${impexEntry.id})`;
  });

  // 6. dazoge-only routing & store filter
  await runCheck("search_products (dazoge-only 'სუფთა სახლი')", async () => {
    const res = await postRpc({
      jsonrpc: "2.0",
      id: nextId(),
      method: "tools/call",
      params: {
        name: "search_products",
        arguments: { q: "შამპუნი", store: "სუფთა სახლი", limit: 3 },
      },
    });
    const data = parseToolPayload(res, "search_products");
    if (data.sourceStatus?.gamige !== "skipped") {
      throw new Error(`Expected gamige skipped, got '${data.sourceStatus?.gamige}'`);
    }
    if (data.sourceStatus?.dazoge !== "ok") {
      throw new Error(`Expected dazoge ok, got '${data.sourceStatus?.dazoge}'`);
    }
    assertNoWarnings(data, "search_products('შამპუნი', 'სუფთა სახლი')");
    if (!Array.isArray(data.results) || data.results.length === 0) {
      throw new Error("Expected non-empty dazoge-only results");
    }
    const first = data.results[0];
    if (first?.cheapestStore?.store !== "სუფთა სახლი") {
      throw new Error(
        `Expected store 'სუფთა სახლი', got '${first?.cheapestStore?.store}'`,
      );
    }
    assertPriceInRange(first?.cheapestStore?.price, 1, 300, "dazoge shampoo[0]");
    if (!capturedDazogeId && typeof first.id === "string" && first.id.startsWith("dazoge:")) {
      capturedDazogeId = first.id;
    }
    return `${data.results.length} results, first=${first.cheapestStore.price} GEL`;
  });

  // 6b. impex-only routing & store filter
  await runCheck("search_products (impex-only 'იმპექსი')", async () => {
    const res = await postRpc({
      jsonrpc: "2.0",
      id: nextId(),
      method: "tools/call",
      params: {
        name: "search_products",
        arguments: { q: "ნუროფენი", store: "იმპექსი", limit: 5 },
      },
    });
    const data = parseToolPayload(res, "search_products");
    if (data.sourceStatus?.gamige !== "skipped") {
      throw new Error(`Expected gamige skipped, got '${data.sourceStatus?.gamige}'`);
    }
    if (data.sourceStatus?.dazoge !== "skipped") {
      throw new Error(`Expected dazoge skipped, got '${data.sourceStatus?.dazoge}'`);
    }
    if (data.sourceStatus?.impex !== "ok") {
      throw new Error(`Expected impex ok, got '${data.sourceStatus?.impex}'`);
    }
    assertNoWarnings(data, "search_products('ნუროფენი', 'იმპექსი')");
    if (!Array.isArray(data.results) || data.results.length === 0) {
      throw new Error("Expected non-empty impex-only results");
    }
    const first = data.results[0];
    if (first?.cheapestStore?.store !== "იმპექსი") {
      throw new Error(
        `Expected store 'იმპექსი', got '${first?.cheapestStore?.store}'`,
      );
    }
    assertPriceInRange(first?.cheapestStore?.price, 1, 200, "impex nurofen[0]");
    if (
      typeof first?.pharmacyMeta?.generic !== "string" ||
      first.pharmacyMeta.generic.trim() === ""
    ) {
      throw new Error("Expected non-empty pharmacyMeta.generic on impex nurofen[0]");
    }
    if (
      typeof first?.pharmacyMeta?.dispensingGroup !== "string" ||
      first.pharmacyMeta.dispensingGroup.trim() === ""
    ) {
      throw new Error("Expected non-empty pharmacyMeta.dispensingGroup on impex nurofen[0]");
    }
    if (typeof first.id === "string" && first.id.startsWith("impex:")) {
      capturedNurofenImpexId = first.id;
      if (!capturedImpexId) {
        capturedImpexId = first.id;
      }
    }
    return `${data.results.length} results, first=${first.cheapestStore.price} GEL, group=${first.pharmacyMeta.dispensingGroup}`;
  });

  // 7a. compare_product_prices (gamige ID)
  await runCheck("compare_product_prices (gamige ID)", async () => {
    if (!capturedGamigeId) {
      throw new Error("No gamige ID captured from search_products('რძე')");
    }
    const res = await postRpc({
      jsonrpc: "2.0",
      id: nextId(),
      method: "tools/call",
      params: { name: "compare_product_prices", arguments: { product_id: capturedGamigeId } },
    });
    const data = parseToolPayload(res, "compare_product_prices");
    assertNoWarnings(data, `compare_product_prices(${capturedGamigeId})`);
    if (!Array.isArray(data.stores) || data.stores.length === 0) {
      throw new Error("Expected non-empty stores array");
    }
    assertPriceInRange(data.stores[0]?.price, 0.5, 100, "compare gamige store[0]");
    return `id=${capturedGamigeId}, ${data.stores.length} stores`;
  });

  // 7b. compare_product_prices (dazoge ID)
  await runCheck("compare_product_prices (dazoge ID)", async () => {
    if (!capturedDazogeId) {
      throw new Error("No dazoge ID captured from search_products");
    }
    const res = await postRpc({
      jsonrpc: "2.0",
      id: nextId(),
      method: "tools/call",
      params: { name: "compare_product_prices", arguments: { product_id: capturedDazogeId } },
    });
    const data = parseToolPayload(res, "compare_product_prices");
    assertNoWarnings(data, `compare_product_prices(${capturedDazogeId})`);
    if (!Array.isArray(data.stores) || data.stores.length === 0) {
      throw new Error("Expected non-empty stores array");
    }
    assertPriceInRange(data.stores[0]?.price, 0.5, 300, "compare dazoge store[0]");
    return `id=${capturedDazogeId}, ${data.stores.length} stores`;
  });

  // 7c. compare_product_prices (impex ID)
  await runCheck("compare_product_prices (impex ID)", async () => {
    if (!capturedImpexId) {
      throw new Error("No impex ID captured from search_products");
    }
    const res = await postRpc({
      jsonrpc: "2.0",
      id: nextId(),
      method: "tools/call",
      params: { name: "compare_product_prices", arguments: { product_id: capturedImpexId } },
    });
    const data = parseToolPayload(res, "compare_product_prices");
    assertNoWarnings(data, `compare_product_prices(${capturedImpexId})`);
    if (data.sourceStatus?.impex !== "ok") {
      throw new Error(`Expected impex sourceStatus 'ok', got '${data.sourceStatus?.impex}'`);
    }
    const firstStore = data.stores?.[0];
    if (firstStore?.store !== "იმპექსი") {
      throw new Error(`Expected store 'იმპექსი', got '${firstStore?.store}'`);
    }
    if (
      typeof firstStore?.url !== "string" ||
      !firstStore.url.startsWith("https://myimpex.ge/product/")
    ) {
      throw new Error(`Expected myimpex.ge direct URL, got '${firstStore?.url}'`);
    }
    const pharma = data.product?.pharmacyMeta;
    if (!pharma?.generic && !pharma?.dispensingGroup) {
      throw new Error("Expected pharmacyMeta.generic or pharmacyMeta.dispensingGroup on compare_product_prices(impex)");
    }
    capturedImpexInStock = firstStore.inStock === true;
    if (
      !Array.isArray(data.hints) ||
      !data.hints.some((h) => h.includes(capturedImpexId))
    ) {
      throw new Error(`Expected compare_product_prices(${capturedImpexId}) hints to reference '${capturedImpexId}'`);
    }
    assertPriceInRange(firstStore?.price, 0.5, 300, "compare impex store[0]");
    return `id=${capturedImpexId}, ${firstStore.price} GEL, inStock=${capturedImpexInStock}`;
  });

  // 8. lookup_barcode
  await runCheck("lookup_barcode", async () => {
    const barcode = capturedBarcode || "4860051004237";
    const res = await postRpc({
      jsonrpc: "2.0",
      id: nextId(),
      method: "tools/call",
      params: { name: "lookup_barcode", arguments: { barcode } },
    });
    const data = parseToolPayload(res, "lookup_barcode");
    assertNoWarnings(data, `lookup_barcode(${barcode})`);
    if (data.found !== true) {
      throw new Error(`Expected barcode '${barcode}' to be found`);
    }
    if (!Array.isArray(data.stores) || data.stores.length === 0) {
      throw new Error("Expected non-empty stores array");
    }
    return `barcode=${barcode}, ${data.stores.length} stores`;
  });

  // 8b. get_top_discounts
  await runCheck("get_top_discounts", async () => {
    const res = await postRpc({
      jsonrpc: "2.0",
      id: nextId(),
      method: "tools/call",
      params: { name: "get_top_discounts", arguments: { limit: 5 } },
    });
    const data = parseToolPayload(res, "get_top_discounts");
    if (data.source !== "gamige" || !data.coverageNote) {
      throw new Error("Expected gamige source and coverageNote metadata");
    }
    if (!Array.isArray(data.results) || data.results.length === 0) {
      throw new Error("Expected non-empty top discounts results array");
    }
    const first = data.results[0];
    assertPriceInRange(first?.cheapestStore?.price, 0.1, 10000, "get_top_discounts[0]");
    return `${data.results.length} discounts, first=${first.cheapestStore.price} GEL`;
  });

  // 8c. get_product_nutrition
  await runCheck("get_product_nutrition", async () => {
    const barcode = capturedBarcode || "4860051004237";
    const res = await postRpc({
      jsonrpc: "2.0",
      id: nextId(),
      method: "tools/call",
      params: {
        name: "get_product_nutrition",
        arguments: { barcode, name: "რძე" },
      },
    });
    const data = parseToolPayload(res, "get_product_nutrition");
    if (data.sourcePlatform !== "gamige" || !data.coverageNote) {
      throw new Error("Expected gamige sourcePlatform and coverageNote metadata");
    }
    if (typeof data.found !== "boolean") {
      throw new Error(`Expected boolean found field, got '${typeof data.found}'`);
    }
    return `barcode=${barcode}, found=${data.found}`;
  });

  // 9. get_categories
  await runCheck("get_categories (grocery)", async () => {
    const res = await postRpc({
      jsonrpc: "2.0",
      id: nextId(),
      method: "tools/call",
      params: { name: "get_categories", arguments: { store_type: "grocery" } },
    });
    const data = parseToolPayload(res, "get_categories");
    if (!Array.isArray(data.categories) || data.categories.length === 0) {
      throw new Error("Expected non-empty categories array");
    }
    if (data.source !== "gamige" || !data.coverageNote) {
      throw new Error("Expected gamige source disclaimer metadata");
    }
    return `${data.categories.length} categories`;
  });

  // 10. get_fuel_prices
  await runCheck("get_fuel_prices", async () => {
    const res = await postRpc({
      jsonrpc: "2.0",
      id: nextId(),
      method: "tools/call",
      params: { name: "get_fuel_prices", arguments: {} },
    });
    const data = parseToolPayload(res, "get_fuel_prices");
    if (!Array.isArray(data.prices) || data.prices.length === 0) {
      throw new Error("Expected non-empty fuel prices array");
    }
    if (data.source !== "gamige") {
      throw new Error("Expected source='gamige'");
    }
    return `${data.prices.length} fuel entries`;
  });

  // 11. get_mobile_tariffs
  await runCheck("get_mobile_tariffs", async () => {
    const res = await postRpc({
      jsonrpc: "2.0",
      id: nextId(),
      method: "tools/call",
      params: { name: "get_mobile_tariffs", arguments: {} },
    });
    const data = parseToolPayload(res, "get_mobile_tariffs");
    if (!Array.isArray(data.packages) || data.packages.length === 0) {
      throw new Error("Expected non-empty mobile tariff packages array");
    }
    if (data.source !== "gamige") {
      throw new Error("Expected source='gamige'");
    }
    return `${data.packages.length} packages`;
  });

  // 12a. find_nearest_branches (Impex branches, Tbilisi)
  await runCheck("find_nearest_branches (store='იმპექსი', Tbilisi)", async () => {
    const res = await postRpc({
      jsonrpc: "2.0",
      id: nextId(),
      method: "tools/call",
      params: {
        name: "find_nearest_branches",
        arguments: { lat: 41.7151, lng: 44.8271, store: "იმპექსი", limit: 3 },
      },
    });
    const data = parseToolPayload(res, "find_nearest_branches");
    assertNoWarnings(data, "find_nearest_branches('იმპექსი')");
    if (data.sourceStatus?.impex !== "ok") {
      throw new Error(`Expected impex sourceStatus 'ok', got '${data.sourceStatus?.impex}'`);
    }
    if (data.sourceStatus?.gamige !== "skipped") {
      throw new Error(`Expected gamige sourceStatus 'skipped', got '${data.sourceStatus?.gamige}'`);
    }
    if (!Array.isArray(data.branches) || data.branches.length === 0) {
      throw new Error("Expected non-empty Impex branches array");
    }
    const first = data.branches[0];
    if (first?.store !== "იმპექსი") {
      throw new Error(`Expected branch store 'იმპექსი', got '${first?.store}'`);
    }
    if (typeof first?.distanceKm !== "number" || !Number.isFinite(first.distanceKm)) {
      throw new Error(`Expected finite distanceKm, got '${first?.distanceKm}'`);
    }
    if (typeof first?.officeHours !== "string" || first.officeHours.trim() === "") {
      throw new Error("Expected non-empty officeHours on Impex branch");
    }
    if (typeof first?.phone !== "string" || first.phone.trim() === "") {
      throw new Error("Expected non-empty phone on Impex branch");
    }
    return `${data.branches.length} branches, nearest=${first.name} (${first.distanceKm} km)`;
  });

  // 12b. find_nearest_branches (live per-branch stock for captured Impex ID)
  await runCheck("find_nearest_branches (live stock for impex product_id)", async () => {
    const stockProductId = capturedImpexInStock
      ? capturedImpexId
      : (capturedNurofenImpexId || capturedImpexId);
    if (!stockProductId) {
      throw new Error("No impex product ID captured for stock check");
    }
    const res = await postRpc({
      jsonrpc: "2.0",
      id: nextId(),
      method: "tools/call",
      params: {
        name: "find_nearest_branches",
        arguments: {
          lat: 41.7151,
          lng: 44.8271,
          product_id: stockProductId,
          limit: 3,
        },
      },
    });
    const data = parseToolPayload(res, "find_nearest_branches");
    assertNoWarnings(data, `find_nearest_branches(product_id=${stockProductId})`);
    if (data.sourceStatus?.impex !== "ok") {
      throw new Error(`Expected impex sourceStatus 'ok', got '${data.sourceStatus?.impex}'`);
    }
    if (data.sourceStatus?.gamige !== "skipped") {
      throw new Error(`Expected gamige sourceStatus 'skipped', got '${data.sourceStatus?.gamige}'`);
    }
    if (!Array.isArray(data.branches) || data.branches.length === 0) {
      throw new Error(`Expected in-stock branches for '${stockProductId}'`);
    }
    const first = data.branches[0];
    if (first?.store !== "იმპექსი" || first?.inStock !== true) {
      throw new Error(`Expected Impex branch with inStock=true, got store='${first?.store}' inStock=${first?.inStock}`);
    }
    return `${stockProductId}: ${data.totalInStockBranches} in-stock branches, nearest=${first.distanceKm} km`;
  });

  // 12c. find_nearest_branches (gamige.com SPAR branches, Tbilisi)
  await runCheck("find_nearest_branches (gamige.com store='SPAR', Tbilisi)", async () => {
    const res = await postRpc({
      jsonrpc: "2.0",
      id: nextId(),
      method: "tools/call",
      params: {
        name: "find_nearest_branches",
        arguments: { lat: 41.7151, lng: 44.8271, store: "SPAR", limit: 3 },
      },
    });
    const data = parseToolPayload(res, "find_nearest_branches");
    assertNoWarnings(data, "find_nearest_branches('SPAR')");
    if (data.sourceStatus?.gamige !== "ok") {
      throw new Error(`Expected gamige sourceStatus 'ok', got '${data.sourceStatus?.gamige}'`);
    }
    if (data.sourceStatus?.impex !== "skipped") {
      throw new Error(`Expected impex sourceStatus 'skipped', got '${data.sourceStatus?.impex}'`);
    }
    if (!Array.isArray(data.branches) || data.branches.length === 0) {
      throw new Error("Expected non-empty SPAR branches array from gamige.com");
    }
    const first = data.branches[0];
    if (first?.store !== "სპარი") {
      throw new Error(`Expected branch store 'სპარი', got '${first?.store}'`);
    }
    if (typeof first?.distanceKm !== "number" || !Number.isFinite(first.distanceKm)) {
      throw new Error(`Expected finite distanceKm, got '${first?.distanceKm}'`);
    }
    return `${data.branches.length} branches, nearest=${first.name} (${first.distanceKm} km)`;
  });

  const failed = checks.filter((c) => !c.ok).length;
  if (failed > 0) {
    console.error(`\nSmoke test failed: ${failed}/${checks.length} checks failed.`);
    await sendFailureAlertEmail(checks);
    process.exit(1);
  }

  console.log(`\nAll ${checks.length}/${checks.length} smoke test checks passed.`);
}

main().catch(async (error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("Smoke test crashed:", message);
  await sendFailureAlertEmail(checks, message);
  process.exit(1);
});
