# Gamige

Stateless **Streamable HTTP** [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) aggregator server for Georgian retail prices combining [gamige.com](https://gamige.com), [dazoge.info](https://dazoge.info), and [myimpex.ge](https://myimpex.ge) (`იმპექსი` pharmacy) behind a single unified tool interface — product search, cross-store price comparison, barcode lookup, supported store directory, top discounts, nutrition analysis, fuel prices, mobile operator tariffs, and nearest branches.

Ready for both **Vercel Serverless (Hobby)** deployment and local Node.js / Express development.

## Features

- **10 unified MCP tools** — the agent uses a single interface while server-side aggregation merges `gamige.com`, `dazoge.info`, and direct 1st-party retailer `myimpex.ge` (`იმპექსი` pharmacy) — 27 grocery, pharmacy, and alcohol chains with Georgian canonical store names (all 25 `dazoge.info` stores plus `VAKE BY SPAR` on `gamige.com` and `იმპექსი` on `myimpex.ge`).
- **Smart source routing, adaptive pharmacy fallback & fault isolation**: skips irrelevant upstreams (`dazoge`-only stores and `alcohol` route to `dazoge.info`; `impex` / `იმპექსი` routes to `myimpex.ge`; `store_type: "pharmacy"` queries all 3 sources in parallel; untyped queries run a fast adaptive Impex fallback when `>= 50%` of primary hits are pharmacy items without polluting grocery queries like `რძე`; `electronics`, `category` filters, and `VAKE BY SPAR` route to `gamige.com`), applies strict normalized `store` post-filtering, filters Impex OR-split noise while preserving generic/active-ingredient matches, uses primary-only empty-response retry for `dazoge.info`, and isolates upstream failures via `Promise.allSettled`.
- **Impex branches, live per-branch stock & pharmaceutical metadata**: `find_nearest_branches` aggregates all active `იმპექსი` pharmacy branches across Georgia (`GET /Api/Branches/GetAll`, avoiding Impex's server-side ~5 km radius cap via local Haversine sorting, with dynamic `Asia/Tbilisi` `isOpenNow`, `officeHours`, and `phone`) alongside `gamige.com` locations, and supports real-time per-branch stock lookup via `product_id: "impex:<id>"`. Impex products also surface compact `pharmacyMeta` (`generic`, `dispensingGroup`, `prescriptionRequired`, `country`, `isReferential`, plus `pharmacotherapeuticGroup` and normalized `atcCode` on `compare_product_prices`).
- **Barcode merging, `inStock` priority & deduplication**: merges identical EAN/UPC barcodes (including multi-store `dazoge.info` offers sharing a barcode) across sources, deduplicates matching prices, ranks `inStock: true` ahead of `inStock: false` when computing `bestPrice`/`priceSpread`, conservatively collapses barcode-less near-duplicates (`collapseNearDuplicates`) with drug-dosage mismatch protection (`300მგ` vs `150მგ`) and Impex internal SKU deduplication, and reports symmetric `priceConflicts` when sources report `inStock: true` with different active prices.
- **Standardized unit-price calculation & bulk-sack protection**: parses Georgian/English weights, volumes, multipacks, piece counts (including multi-piece overrides over generic `"1 ცალი"` sizes with ERP carton and grocery `N6`/`N7` diaper guards), and pharmacy pack notations (`.N28`, `#50`, concentrations like `100მგ/5მლ 120მლ`, ampoules, baby diaper weight ranges, and Impex structured `quantityInPackage` fallback) (`src/domain/unit-price.ts`) to return exact server-computed `unitPrice` fields (per `100გრ`, `1ლ`, `ტაბ`, or `ც`), rejects non-positive (`<= 0`) prices, and flags/demotes suspected wholesale per-kg bulk-sack listings (`pricePerKgSuspected`).
- **Compact MCP payloads**: `search_products`, `compare_product_prices`, `lookup_barcode` (single unified payload without duplicate `comparison`), and `get_top_discounts` omit `null`/redundant fields and format `unitPrice` as a concise string to maximize result capacity per response.
- **Zero-reconnect MCP contract & dynamic guidance**: tool descriptions and `SERVER_INSTRUCTIONS` stay source-agnostic (no hardcoded upstream domains or source-specific capabilities), `list_stores` accepts free-form `sector`/`source` strings with alias normalization and returns `availableSectors`/`availableSources` dynamically, and source-specific guidance (prescription notices, live branch stock instructions, and `coverageNote` disclaimers) is emitted conditionally at runtime via `hints` and response metadata — so adding new sources, chains, or sectors takes effect on deploy without client Reconnect / Refresh.
- **Stateless Streamable HTTP** (`POST`, `GET`, `DELETE`, `OPTIONS` CORS preflight) with zero in-memory session storage — safe for serverless environments.
- **Multi-user token authentication (fail-closed)** supporting static env vars (`MCP_AUTH_TOKENS`) and dynamic **Upstash Redis** tokens (add/rotate/remove users **without redeploying**), accepting `Authorization: Bearer <token>` and `?token=<token>` via `crypto.timingSafeEqual`. If Redis is configured and fails on a cold start with no env fallback tokens, the server fails closed with `HTTP 503` (`AuthBackendUnavailableError`) and sends a critical alert.
- **Safe logging**: logs only the authenticated user's name (`user=<name>`) and never logs tokens or raw URLs.
- **Two-tier L1 + Upstash Redis L2 cache**: fast in-memory LRU + TTL `Map` backed by optional Upstash Redis REST L2 (`src/cache/redis-cache.ts`) with `{ __v: 1, value, expiresAt }` envelopes, slim DTO projection for Impex (stripping ~46–69 KB XHTML descriptions and unused branch metadata), empty-search/branch/stock L2 write suppression for `dazoge`/`impex`, exact remaining-TTL L1 hydration, cold-start stale-if-error fallback (1-hour retention past TTL), non-blocking L2 writes, and bounded `flush()` on serverless request completion.

## Available MCP Tools

| Tool | Sources | Description |
| --- | --- | --- |
| `search_products` | `gamige.com` + `dazoge.info` + `myimpex.ge` | Search products with sorting (`popular`, `price_asc`, `unit_price_asc`, `price_desc`, `discount`, `promo`), strict `store` filtering, smart/adaptive pharmacy routing to Impex, `exclude` (with Georgian stemming), `alt_queries`, `cheapestByStore`, barcode/near-duplicate merging, generic INN matching, noise filtering, and compact `pharmacyMeta` on Impex items (`generic`, `dispensingGroup`, `prescriptionRequired`, `country`, `isReferential`). |
| `compare_product_prices` | `gamige.com` + `dazoge.info` + `myimpex.ge` | Compact price comparison with `inStock`-prioritized `bestPrice`/`priceSpread`, discounts, direct store links, `priceConflicts`, and full `pharmacyMeta` (adding `pharmacotherapeuticGroup` and `atcCode`) for Impex items by any product ID (including `dazoge:<id>`, `impex:<id>`, `8000v_*` synthetic IDs, 8-digit gamige IDs, or bare EAN/UPC barcodes). |
| `lookup_barcode` | `gamige.com` + `dazoge.info` | Look up a product by EAN/UPC barcode across both barcode-enabled sources (`myimpex.ge` is marked `"skipped"` since it does not expose EAN-13 barcodes), returning a unified compact payload with optional nutrition via `gamige.com`. |
| `list_stores` | Registry | List all 27 supported grocery, pharmacy, and alcohol chains (25 `dazoge.info` chains + `VAKE BY SPAR` on `gamige.com` + `იმპექსი` on `myimpex.ge`) with Georgian/English names, slugs, sectors, and source coverage. |
| `get_top_discounts` | `gamige.com` only | Fetch top discounted products in compact format including `bestDiscount` and `storeSpread` (includes `coverageNote` disclaimer). |
| `get_categories` | `gamige.com` only | List valid category keys for a given `store_type` (includes `coverageNote` disclaimer). |
| `get_product_nutrition` | `gamige.com` only | Fetch normalized nutrition facts, ingredients, and health scores (includes `coverageNote` disclaimer). |
| `get_fuel_prices` | `gamige.com` only | Compare fuel prices across Georgian fuel stations by grade or company (includes `coverageNote` disclaimer). |
| `get_mobile_tariffs` | `gamige.com` only | Compare Magti, Silknet, and Cellfie mobile packages and tariffs, emitting `staleWarning` when upstream data is older than 60 days (includes `coverageNote` disclaimer). |
| `find_nearest_branches` | `gamige.com` + `myimpex.ge` | Find nearest store branches, pharmacies (`იმპექსი` across all of Georgia via local Haversine distance with `officeHours`, `phone`, and dynamic `isOpenNow`), fuel stations, or restaurants by GPS coordinates (`lat`, `lng`), translating Georgian store names. Pass `product_id: "impex:<id>"` for live per-branch Impex stock lookup. |

## Project Structure

```text
gamige-mcp/
├── api/
│   └── mcp.ts                     # Vercel Serverless Function (/api/mcp)
├── public/
│   ├── icon.svg                   # Gamige SVG logo (/icon.svg)
│   └── robots.txt                 # Disallow indexing + explicit Vercel static output dir
├── scripts/
│   ├── manage-users.mjs           # Upstash Redis CLI for user:add / user:remove / user:list
│   └── smoke-test.mjs             # Live MCP smoke test (10 tools + 3 sources)
├── src/
│   ├── cache/                     # Two-tier L1 LRU+TTL cache & Upstash Redis L2 (stale fallback + flush)
│   ├── client/
│   │   ├── errors.ts              # Shared Upstream*Error + Gamige*/Dazoge*/Impex* errors
│   │   ├── product-id.ts          # Shared composite product ID builders & parser
│   │   ├── gamige-client.ts       # Typed gamige.com HTTP client
│   │   ├── dazoge-client.ts       # Typed dazoge.info HTTP client (primary-only empty retry)
│   │   ├── dazoge-slugs.ts        # Known dazoge store slug set
│   │   ├── dazoge-types.ts        # dazoge.info types & re-exported ID helpers
│   │   ├── impex-client.ts        # Typed myimpex.ge HTTP client (slim DTOs + Redis circuit breaker)
│   │   ├── impex-types.ts         # myimpex.ge types, slim DTOs & defensive projectors
│   │   └── types.ts               # gamige.com types
│   ├── domain/
│   │   ├── aggregator.ts          # PriceAggregatorService (N-source merge, routing, generic scoring, dedup)
│   │   ├── formatters.ts          # Canonical Georgian & compact MCP tool formatters
│   │   ├── hints.ts               # Conditional runtime capability hints (prescription, live branch stock)
│   │   ├── store-registry.ts      # 27-store canonical registry & alias resolver (25 dazoge + VAKE BY SPAR + იმპექსი)
│   │   ├── types.ts               # Unified domain output models
│   │   └── unit-price.ts          # Standardized unit-price parser (grocery + pharmacy) & bulk-sack guard
│   ├── http/
│   │   ├── app.ts                 # Local Express app (/mcp + /health)
│   │   ├── auth.ts                # Multi-user timing-safe token auth (Bearer + ?token=)
│   │   ├── mcp-handler.ts         # Shared Stateless Streamable HTTP MCP handler (503 fail-closed + flush)
│   │   └── token-store.ts         # Dynamic Upstash Redis token provider (TTL + stale fallback + fail-closed)
│   ├── mcp/
│   │   ├── icon.ts                # Inline SVG data URI icon for serverInfo.icons
│   │   ├── server.ts              # McpServer factory (server name: "Gamige")
│   │   └── tools/                 # 10 MCP tool definitions
│   ├── monitoring/
│   │   ├── alerts.ts              # Resend email AlertService with Redis cooldown
│   │   └── schemas.ts             # Zod runtime schemas for upstream drift detection
│   ├── config.ts                  # Environment configuration loader
│   └── index.ts                   # Local Node.js server entrypoint
├── tests/                         # Vitest unit & integration tests
├── .env.example                   # Environment variable template (no secrets)
├── tsconfig.json                  # TypeScript build config (src -> dist)
├── tsconfig.vercel.json           # TypeScript strict typecheck including api/mcp.ts
├── vercel.json                    # Rewrites /mcp -> /api/mcp
└── vitest.config.ts
```

## Local Development

**Prerequisites:** Node.js `>= 20`

```bash
npm install
cp .env.example .env
```

Leave `MCP_AUTH_TOKENS` and `UPSTASH_REDIS_REST_*` blank in `.env` to disable authentication locally.

```bash
# Start local dev server with auto-reload (http://127.0.0.1:3000/mcp)
npm run dev

# Build and typecheck (both src/ and api/mcp.ts)
npm run build
npm run typecheck

# Run test suite
npm test

# Run compiled production server locally
npm start
```

## Authentication & Dynamic User Management

### Dynamic Tokens via Upstash Redis (Recommended — no redeploy needed)

Set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (or Vercel Marketplace aliases `KV_REST_API_URL` and `KV_REST_API_TOKEN`) once in Vercel Environment Variables and locally in `.env.local`.

Tokens are stored in a Redis Hash (`mcp:auth:tokens` by default), cached in memory for `60s` (`MCP_AUTH_CACHE_TTL_MS`), and fall back to the last known Redis snapshot or `MCP_AUTH_TOKENS` if Redis is transiently unreachable.

Manage users anytime without redeploying:

```bash
npm run user:add -- giorgi           # Generates a random gmg_... token and adds it
npm run user:add -- giorgi my_token  # Adds/updates with a custom token
npm run user:list                    # Lists usernames (no raw tokens)
npm run user:list -- --show-tokens   # Lists usernames with tokens
npm run user:remove -- giorgi        # Removes user from Redis
```

### Static Tokens via Environment Variable (`MCP_AUTH_TOKENS`)

Configure `MCP_AUTH_TOKENS` as a comma-separated list of `name:token` pairs:

```text
MCP_AUTH_TOKENS=alice:token1,bob:token2
```

- When both Redis and `MCP_AUTH_TOKENS` are configured, tokens are merged; Redis entries override env entries with the same username.
- **Empty / unset** (with no Redis configured): authentication is disabled (convenient for local testing).
- **Accepted token transports**:
  - HTTP header: `Authorization: Bearer <token>`
  - URL query parameter: `https://<your-project>.vercel.app/mcp?token=<token>`
- **Unauthorized requests**: return `HTTP 401` with `WWW-Authenticate: Bearer` and `{"error":"Unauthorized"}`.
- **Logging**: only prints `[mcp] method=POST user=alice` (or `auth=unauthorized`). Tokens and query strings are never logged.

## Connecting an MCP Client

### Option 1: Direct URL with `?token=` (web & mobile MCP clients)

```text
https://<your-project>.vercel.app/mcp?token=<your-token>
```

### Option 2: JSON MCP configuration with Bearer header

```json
{
  "mcpServers": {
    "gamige": {
      "url": "https://<your-project>.vercel.app/mcp",
      "headers": {
        "Authorization": "Bearer <your-token>"
      }
    }
  }
}
```

### Quick `curl` Verification

```bash
# Without token -> 401 Unauthorized
curl -i -X POST "https://<your-project>.vercel.app/mcp" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

# With Bearer token -> 200 OK (lists all 10 tools)
curl -i -X POST "https://<your-project>.vercel.app/mcp" \
  -H "Authorization: Bearer <your-token>" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

> **Note:** Adding new data sources, store chains, sectors, or runtime `hints` takes effect immediately upon deploy without a client **Reconnect / Refresh**. Existing MCP clients only need a refresh (or app restart) when renaming `serverInfo`, updating icons, or adding new tools/input parameters. Existing tokens continue to work without re-authenticating.

## Deploying to Vercel

1. Authenticate and link the project:
   ```bash
   npx vercel login
   npx vercel link
   ```
2. Set either `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` (recommended) and/or `MCP_AUTH_TOKENS` in Vercel Production:
   ```bash
   npx vercel env add UPSTASH_REDIS_REST_URL production
   npx vercel env add UPSTASH_REDIS_REST_TOKEN production
   ```
3. Deploy to Production:
   ```bash
   npx vercel --prod
   ```

> **Note:** Changes to `MCP_AUTH_TOKENS` require a redeploy to take effect. Changes made via Upstash Redis (`npm run user:add` / `user:remove`) take effect automatically within `MCP_AUTH_CACHE_TTL_MS` (default `60s`) with no redeploy.

## Resilience & Monitoring

- **Vercel timeout alignment**: `vercel.json` sets `maxDuration: 30` on `api/mcp.ts` while upstream requests default to an `8000ms` timeout (`GAMIGE_REQUEST_TIMEOUT_MS`) and `6000ms` for Impex (`IMPEX_REQUEST_TIMEOUT_MS`), preventing Vercel `504` kills during slow upstream responses or fuel warm-up retries.
- **Non-JSON / WAF detection**: `GamigeApiClient`, `DazogeApiClient`, and `ImpexApiClient` validate `content-type` and JSON parsing on every upstream response and surface typed `UpstreamUnexpectedResponseError` subclasses if an upstream returns an HTML WAF/challenge or maintenance page.
- **Stale-if-error L1 + L2 cache fallback & Impex circuit breaker**: if `gamige.com`, `dazoge.info`, or `myimpex.ge` transiently returns `5xx`, `429`, `403`, a timeout, or a non-JSON challenge page, the server serves the last known good cached response (retained up to 1 hour past TTL in both L1 memory and Upstash Redis L2) — including on Vercel cold starts when Redis is configured. `ImpexApiClient` also maintains a circuit breaker (opens for 5 minutes after 3 consecutive transient failures, backed by Upstash Redis when configured with in-memory L1 mirror) so an unstable test-mode upstream fails fast without slowing pharmacy searches. L2 writes are non-blocking and flushed concurrently with alerts via `Promise.allSettled` after each response.
- **Primary-only `dazoge.info` soft-throttle retry**: primary `page === 1` searches automatically retry once after a short delay when `dazoge.info` returns HTTP 200 with `items: []`, falling back to non-empty stale cache if available, without amplifying traffic on missing-store supplement probes.
- **Structured Vercel error logs**: all tool errors log `[mcp-tool-error] context=... type=... status=... message=...` to `stderr` (never logging tokens or query strings) for easy filtering in Vercel Logs.
- **Real-time runtime alerting (Level B)**: when `RESEND_API_KEY` and `ALERT_EMAIL_TO` are configured, `GamigeApiClient`, `DazogeApiClient`, `ImpexApiClient`, `token-store`, and the MCP HTTP handler send HTML + text alerts via the Resend REST API on upstream schema drift (Zod `.passthrough()` checks across all core `gamige.com` endpoints including `top-savings`, `barcode`, `branches`, and `product-urls`, plus `dazoge` integer-tetri drift detection), HTTP contract/auth failures (`400`/`401`/`405`/`422` and `404` on fixed collection endpoints), non-JSON/WAF responses (including `/api/analysis/*` malformed/non-JSON and `5xx`/`429`/`405`), `/api/fuel` stuck warming up, Impex circuit breaker openings, transient `5xx`/`403`/`429`/timeout errors, Redis auth refresh failures (critical on fail-closed cold start), and unhandled HTTP 500s. Alerts are deduplicated per `dedupeKey` using Upstash Redis `SET ... EX ... NX` (with local in-memory fallback) so outages don't spam your inbox, and flushed cleanly via `alertService.flush()`.
- **Automated 6-hour live smoke test (Level A)**: [.github/workflows/smoke-test.yml](.github/workflows/smoke-test.yml) runs `scripts/smoke-test.mjs` every 6 hours (`0 */6 * * *`, and on manual `workflow_dispatch`) using GitHub Actions secrets (`MCP_SMOKE_TOKEN`, `RESEND_API_KEY`, `ALERT_EMAIL_TO`) to verify auth (`401`), `serverInfo` name/icon/source-agnostic metadata, all 10 tools (including enum-free `list_stores` discovery with `availableSectors`/`availableSources`), zero-reconnect `hints` contracts (no capability hints on grocery, present on Impex pharmacy/compare), healthy `sourceStatus` across `gamige.com`, `dazoge.info`, and `myimpex.ge`, `impex` skipping on grocery `რძე`, `dazoge`-only and `impex`-only routing, price sanity ranges, `pharmacyMeta` presence on Impex items, `compare_product_prices` (all 3 ID types), `lookup_barcode`, `get_top_discounts`, `get_product_nutrition`, `get_categories`, `get_fuel_prices`, `get_mobile_tariffs`, and `find_nearest_branches` (`gamige.com` `SPAR` + Impex branches + live per-branch stock via `product_id`) — emailing a detailed failure report via Resend if any check fails. You can also run it manually:
  ```bash
  MCP_TOKEN=<your-token> npm run smoke
  ```

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `MCP_AUTH_TOKENS` | *(empty — auth disabled)* | Comma-separated `name:token` pairs for static/fallback multi-user access. |
| `UPSTASH_REDIS_REST_URL` | *(unset)* | Upstash Redis REST URL (alias: `KV_REST_API_URL`) for dynamic tokens without redeploys. |
| `UPSTASH_REDIS_REST_TOKEN` | *(unset)* | Upstash Redis REST token (alias: `KV_REST_API_TOKEN`). |
| `MCP_AUTH_REDIS_KEY` | `mcp:auth:tokens` | Redis Hash key storing `username -> token` pairs. |
| `MCP_AUTH_CACHE_TTL_MS` | `60000` | In-memory cache TTL in milliseconds for Redis auth tokens. |
| `RESEND_API_KEY` | *(unset)* | Resend API key for Level A/B email alerts (optional). |
| `ALERT_EMAIL_TO` | *(unset)* | Comma-separated recipient email(s) for alerts. |
| `ALERT_EMAIL_FROM` | `Gamige Alerts <onboarding@resend.dev>` | Sender address used with Resend. |
| `ALERT_COOLDOWN_SECONDS` | `3600` | Minimum seconds between duplicate alerts per `dedupeKey`. |
| `MCP_ICON_URL` | *(inline SVG data URI)* | Optional custom HTTPS icon URL for MCP `serverInfo.icons` (also hosted at `/icon.svg`). |
| `GAMIGE_BASE_URL` | `https://gamige.com` | Upstream gamige.com base URL. |
| `DAZOGE_BASE_URL` | `https://dazoge.info` | Upstream dazoge.info base URL. |
| `DAZOGE_ENABLED` | `true` | Set to `false` or `0` to disable `dazoge.info` aggregation. |
| `IMPEX_BASE_URL` | `https://myimpex.ge` | Upstream myimpex.ge storefront base URL (used for direct product URLs). |
| `IMPEX_API_BASE_URL` | `https://ecom-back.myimpex.ge/Api` | Upstream Impex backend JSON API base URL. |
| `IMPEX_ENABLED` | `true` | Set to `false` or `0` to disable `myimpex.ge` aggregation. |
| `IMPEX_REQUEST_TIMEOUT_MS` | `6000` | Upstream Impex HTTP request timeout in milliseconds. |
| `HOST` | `127.0.0.1` | Bind host for local Express server (`src/index.ts`). |
| `PORT` | `3000` | Bind port for local Express server (`src/index.ts`). |
| `GAMIGE_USER_AGENT` | `Gamige/0.1.0 (+https://gamige.com)` | User-Agent header for upstream requests. |
| `GAMIGE_REQUEST_TIMEOUT_MS` | `8000` | Upstream HTTP request timeout in milliseconds. |
| `GAMIGE_CACHE_DEFAULT_TTL_MS` | `180000` | Default in-memory cache TTL in milliseconds. |
| `GAMIGE_CACHE_MAX_ENTRIES` | `1000` | Maximum in-memory cache entries before LRU eviction. |
