# Gamige

Stateless **Streamable HTTP** [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) aggregator server for Georgian retail prices combining [gamige.com](https://gamige.com) and [dazoge.info](https://dazoge.info) behind a single unified tool interface — product search, cross-store price comparison, barcode lookup, supported store directory, top discounts, nutrition analysis, fuel prices, mobile operator tariffs, and nearest branches.

Ready for both **Vercel Serverless (Hobby)** deployment and local Node.js / Express development.

## Features

- **10 unified MCP tools** — the agent uses a single interface while server-side aggregation merges `gamige.com` and `dazoge.info` (including 25 grocery, pharmacy, and alcohol chains with Georgian canonical store names).
- **Smart source routing & fault isolation**: skips irrelevant upstreams (e.g. `dazoge`-only stores and `alcohol` route to `dazoge.info`; `electronics` and `category` filters route to `gamige.com`), and uses `Promise.allSettled` so an outage on one source never breaks the other.
- **Barcode merging & symmetric conflict reporting**: merges identical EAN/UPC barcodes across sources, deduplicates matching prices, prefers the single in-stock source when only one reports `inStock: true`, and emits both entries with `priceConflicts` when both sources report `inStock: true` with different prices.
- **Standardized unit-price calculation & hybrid formatting hint**: parses Georgian/English weights, volumes, multipacks, piece counts, and pharmacy tablet packs (`src/domain/unit-price.ts`) to return exact server-computed `unitPrice` fields (per `100გრ`, `1ლ`, `ტაბ`, or `ც`), paired with MCP `instructions` encouraging a brief best-deals summary followed by a Markdown table.
- **Explicit coverage disclaimers**: `gamige.com`-only tools include disclaimers in both tool descriptions and response metadata (`coverageNote`).
- **Stateless Streamable HTTP** (`POST`, `GET`, `DELETE`, `OPTIONS` CORS preflight) with zero in-memory session storage — safe for serverless environments.
- **Multi-user token authentication** supporting both static env vars (`MCP_AUTH_TOKENS`) and dynamic **Upstash Redis** tokens (add/rotate/remove users **without redeploying**), accepting `Authorization: Bearer <token>` and `?token=<token>` via `crypto.timingSafeEqual`.
- **Safe logging**: logs only the authenticated user's name (`user=<name>`) and never logs tokens or raw URLs.
- **Warm-instance TTL cache**: lightweight in-memory LRU + TTL `Map` reused across warm serverless invocations with `gamige:` / `dazoge:` key isolation and 1-hour stale-if-error fallback.

## Available MCP Tools

| Tool | Sources | Description |
| --- | --- | --- |
| `search_products` | `gamige.com` + `dazoge.info` | Search products across Georgian stores with sorting (`popular`, `price_asc`, `price_desc`, `discount`, `promo`), filtering, barcode merging, and noise filtering. |
| `compare_product_prices` | `gamige.com` + `dazoge.info` | Compare prices, discounts, stock status, direct store links, and `priceConflicts` by any product ID (including `dazoge:<id>` composite IDs or barcodes). |
| `lookup_barcode` | `gamige.com` + `dazoge.info` | Look up a product by EAN/UPC barcode across both sources with cross-store comparison (and optional nutrition via `gamige.com`). |
| `list_stores` | Registry | List all 25 supported grocery, pharmacy, and alcohol chains with Georgian/English names, slugs, sectors, and source coverage. |
| `get_top_discounts` | `gamige.com` only | Fetch top discounted products (includes `coverageNote` disclaimer). |
| `get_categories` | `gamige.com` only | List valid category keys for a given `store_type` (includes `coverageNote` disclaimer). |
| `get_product_nutrition` | `gamige.com` only | Fetch normalized nutrition facts, ingredients, and health scores (includes `coverageNote` disclaimer). |
| `get_fuel_prices` | `gamige.com` only | Compare fuel prices across Georgian fuel stations by grade or company (includes `coverageNote` disclaimer). |
| `get_mobile_tariffs` | `gamige.com` only | Compare Magti, Silknet, and Cellfie mobile packages and tariffs (includes `coverageNote` disclaimer). |
| `find_nearest_branches` | `gamige.com` only | Find nearest store branches, fuel stations, or restaurants by GPS coordinates (`lat`, `lng`), translating Georgian store names (includes `coverageNote` disclaimer). |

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
│   └── smoke-test.mjs             # Live MCP smoke test (10 tools)
├── src/
│   ├── cache/                     # In-memory TTL + LRU cache store (with getStale fallback)
│   ├── client/
│   │   ├── errors.ts              # Shared Upstream*Error + Gamige*/Dazoge* errors
│   │   ├── gamige-client.ts       # Typed gamige.com HTTP client
│   │   ├── dazoge-client.ts       # Typed dazoge.info HTTP client
│   │   ├── dazoge-slugs.ts        # Known dazoge store slug set
│   │   ├── dazoge-types.ts        # dazoge.info types & composite ID helpers
│   │   └── types.ts               # gamige.com types
│   ├── domain/
│   │   ├── aggregator.ts          # PriceAggregatorService (routing, merge, conflicts, noise filter)
│   │   ├── formatters.ts          # Canonical Georgian formatting & discount math
│   │   ├── store-registry.ts      # 25-store canonical registry & alias resolver
│   │   ├── types.ts               # Unified domain output models
│   │   └── unit-price.ts          # Standardized unit-price parser (100g/1L/1tab/1pc)
│   ├── http/
│   │   ├── app.ts                 # Local Express app (/mcp + /health)
│   │   ├── auth.ts                # Multi-user timing-safe token auth (Bearer + ?token=)
│   │   ├── mcp-handler.ts         # Shared Stateless Streamable HTTP MCP handler
│   │   └── token-store.ts         # Dynamic Upstash Redis token provider (TTL + stale fallback)
│   ├── mcp/
│   │   ├── icon.ts                # Inline SVG data URI icon for serverInfo.icons
│   │   ├── server.ts              # McpServer factory (server name: "Gamige")
│   │   └── tools/                 # 10 MCP tool definitions
│   ├── monitoring/
│   │   ├── alerts.ts              # Resend email AlertService with Redis cooldown
│   │   └── schemas.ts             # Zod runtime schemas for upstream drift detection
│   ├── config.ts                  # Environment configuration loader
│   └── index.ts                   # Local Node.js server entrypoint
├── tests/                         # Vitest unit & integration tests (14 files, 99 tests)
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

> **Note:** After server upgrades that rename the server (`Gamige`), update the icon, or add new tools (like `list_stores`), existing MCP clients may need a **Reconnect / Refresh** (or app restart) to clear their cached `tools/list` and `serverInfo`. Existing tokens continue to work without re-authenticating.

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

- **Vercel timeout alignment**: `vercel.json` sets `maxDuration: 30` on `api/mcp.ts` while upstream requests default to an `8000ms` timeout (`GAMIGE_REQUEST_TIMEOUT_MS`), preventing Vercel `504` kills during slow upstream responses or fuel warm-up retries.
- **Non-JSON / WAF detection**: both `GamigeApiClient` and `DazogeApiClient` validate `content-type` and JSON parsing on every upstream response and surface typed `UpstreamUnexpectedResponseError` subclasses if an upstream returns an HTML WAF/challenge or maintenance page.
- **Stale-if-error warm cache fallback**: if `gamige.com` or `dazoge.info` transiently returns `5xx`, `429`, `403`, a timeout, or a non-JSON challenge page, warm instances automatically serve the last known good cached response (retained up to 1 hour past TTL) instead of failing.
- **Structured Vercel error logs**: all tool errors log `[mcp-tool-error] context=... type=... status=... message=...` to `stderr` (never logging tokens or query strings) for easy filtering in Vercel Logs.
- **Real-time runtime alerting (Level B)**: when `RESEND_API_KEY` and `ALERT_EMAIL_TO` are configured, `GamigeApiClient`, `DazogeApiClient`, `token-store`, and the MCP HTTP handler send HTML + text alerts via the Resend REST API on upstream schema drift (Zod `.passthrough()` checks + `dazoge` integer-tetri drift detection), non-JSON/WAF responses, transient `5xx`/`403`/`429`/timeout errors, Redis auth refresh failures, and unhandled HTTP 500s. Alerts are deduplicated per `dedupeKey` using Upstash Redis `SET ... EX ... NX` (with local in-memory fallback) so outages don't spam your inbox, and flushed cleanly via `alertService.flush()`.
- **Automated 6-hour live smoke test (Level A)**: [.github/workflows/smoke-test.yml](.github/workflows/smoke-test.yml) runs `scripts/smoke-test.mjs` every 6 hours (`0 */6 * * *`, and on manual `workflow_dispatch`) using GitHub Actions secrets (`MCP_SMOKE_TOKEN`, `RESEND_API_KEY`, `ALERT_EMAIL_TO`) to verify auth (`401`), `serverInfo` name & icon, all 10 tools, `list_stores`, healthy `sourceStatus` on both `gamige.com` and `dazoge.info`, `dazoge`-only routing, price sanity ranges, `compare_product_prices` (both ID types), `lookup_barcode`, `get_categories`, `get_fuel_prices`, and `get_mobile_tariffs` — emailing a detailed failure report via Resend if any check fails. You can also run it manually:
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
| `HOST` | `127.0.0.1` | Bind host for local Express server (`src/index.ts`). |
| `PORT` | `3000` | Bind port for local Express server (`src/index.ts`). |
| `GAMIGE_USER_AGENT` | `Gamige/0.1.0 (+https://gamige.com)` | User-Agent header for upstream requests. |
| `GAMIGE_REQUEST_TIMEOUT_MS` | `8000` | Upstream HTTP request timeout in milliseconds. |
| `GAMIGE_CACHE_DEFAULT_TTL_MS` | `180000` | Default in-memory cache TTL in milliseconds. |
| `GAMIGE_CACHE_MAX_ENTRIES` | `1000` | Maximum in-memory cache entries before LRU eviction. |
