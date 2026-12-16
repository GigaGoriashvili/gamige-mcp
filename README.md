# gamige-mcp

Stateless **Streamable HTTP** [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server for [gamige.com](https://gamige.com) — Georgian retail price comparison, top discounts, barcode lookup, product nutrition analysis, fuel prices, mobile operator tariffs, and nearest branches.

Ready for both **Vercel Serverless (Hobby)** deployment and local Node.js / Express development.

## Features

- **9 MCP tools** covering groceries, pharmacies, electronics, fuel stations, mobile tariffs, and GPS branch lookup on `gamige.com`.
- **Stateless Streamable HTTP** (`POST`, `GET`, `DELETE`, `OPTIONS` CORS preflight) with zero in-memory session storage — safe for serverless environments.
- **Multi-user token authentication** (`MCP_AUTH_TOKENS`) supporting both `Authorization: Bearer <token>` headers and `?token=<token>` query parameters, verified via `crypto.timingSafeEqual` with explicit length checks.
- **Safe logging**: logs only the authenticated user's name (`user=<name>`) and never logs tokens or raw URLs.
- **Warm-instance TTL cache**: lightweight in-memory LRU + TTL `Map` reused across warm serverless invocations.

## Available MCP Tools

| Tool | Description |
| --- | --- |
| `search_products` | Search products and services across Georgian stores with sorting, filtering, and cross-store price spread. |
| `compare_product_prices` | Compare prices, discounts, stock status, and direct store links by `gamige.com` product ID. |
| `lookup_barcode` | Look up a product by EAN/UPC barcode (with optional nutrition and ingredients). |
| `get_top_discounts` | Fetch top discounted products by store or sector. |
| `get_categories` | List valid category keys for a given `store_type`. |
| `get_product_nutrition` | Fetch normalized nutrition facts, ingredients, and health scores for a product. |
| `get_fuel_prices` | Compare fuel prices across Georgian fuel stations by grade or company. |
| `get_mobile_tariffs` | Compare Magti, Silknet, and Cellfie mobile packages and tariffs. |
| `find_nearest_branches` | Find nearest store branches, fuel stations, or restaurants by GPS coordinates (`lat`, `lng`). |

## Project Structure

```text
gamige-mcp/
├── api/
│   └── mcp.ts                     # Vercel Serverless Function (/api/mcp)
├── public/
│   └── robots.txt                 # Disallow indexing + explicit Vercel static output dir
├── src/
│   ├── cache/                     # In-memory TTL + LRU cache store
│   ├── client/                    # Typed gamige.com HTTP client with retries & error handling
│   ├── domain/                    # Domain models and price/nutrition formatters
│   ├── http/
│   │   ├── app.ts                 # Local Express app (/mcp + /health)
│   │   ├── auth.ts                # Multi-user timing-safe token auth (Bearer + ?token=)
│   │   └── mcp-handler.ts         # Shared Stateless Streamable HTTP MCP handler
│   ├── mcp/
│   │   ├── server.ts              # McpServer factory
│   │   └── tools/                 # 9 gamige.com MCP tool definitions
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

Leave `MCP_AUTH_TOKENS` blank in `.env` to disable authentication locally.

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

## Authentication (`MCP_AUTH_TOKENS`)

Configure `MCP_AUTH_TOKENS` as a comma-separated list of `name:token` pairs:

```text
MCP_AUTH_TOKENS=alice:token1,bob:token2
```

- **Empty / unset**: authentication is disabled (convenient for local testing).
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

# With Bearer token -> 200 OK (lists all 9 tools)
curl -i -X POST "https://<your-project>.vercel.app/mcp" \
  -H "Authorization: Bearer <your-token>" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Deploying to Vercel

1. Authenticate and link the project:
   ```bash
   npx vercel login
   npx vercel link
   ```
2. Generate secure random URL-safe tokens:
   ```bash
   node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
   ```
3. Set `MCP_AUTH_TOKENS` in Vercel Production:
   ```bash
   npx vercel env add MCP_AUTH_TOKENS production
   ```
4. Deploy to Production:
   ```bash
   npx vercel --prod
   ```

> **Note:** Whenever you add, update, or remove a token in `MCP_AUTH_TOKENS` (via CLI or Vercel Dashboard → Settings → Environment Variables), redeploy (`npx vercel --prod` or Dashboard Redeploy) so the updated secret takes effect.

## Resilience & Monitoring

- **Vercel timeout alignment**: `vercel.json` sets `maxDuration: 30` on `api/mcp.ts` while upstream requests default to an `8000ms` timeout (`GAMIGE_REQUEST_TIMEOUT_MS`), preventing Vercel `504` kills during slow upstream responses or fuel warm-up retries.
- **Non-JSON / WAF detection**: `GamigeApiClient` validates `content-type` and JSON parsing on every upstream response and surfaces a typed `GamigeUnexpectedResponseError` if `gamige.com` returns an HTML WAF/challenge or maintenance page.
- **Stale-if-error warm cache fallback**: if `gamige.com` transiently returns `5xx`, `429`, `403`, a timeout, or a non-JSON challenge page, warm instances automatically serve the last known good cached response (retained up to 1 hour past TTL) instead of failing.
- **Structured Vercel error logs**: all tool errors log `[mcp-tool-error] context=... type=... status=... message=...` to `stderr` (never logging tokens or query strings) for easy filtering in Vercel Logs.
- **Automated daily live smoke test**: [.github/workflows/smoke-test.yml](.github/workflows/smoke-test.yml) runs `scripts/smoke-test.mjs` every day at `08:00 UTC` (and on manual `workflow_dispatch`) using the `MCP_SMOKE_TOKEN` GitHub Actions secret to verify auth (`401`), all 9 tools, and live `gamige.com` response schemas. You can also run it manually:
  ```bash
  MCP_TOKEN=<your-token> npm run smoke
  ```

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `MCP_AUTH_TOKENS` | *(empty — auth disabled)* | Comma-separated `name:token` pairs for multi-user access. |
| `GAMIGE_BASE_URL` | `https://gamige.com` | Upstream gamige.com base URL. |
| `HOST` | `127.0.0.1` | Bind host for local Express server (`src/index.ts`). |
| `PORT` | `3000` | Bind port for local Express server (`src/index.ts`). |
| `GAMIGE_USER_AGENT` | `gamige-mcp/0.1.0 (+https://gamige.com)` | User-Agent header for upstream requests. |
| `GAMIGE_REQUEST_TIMEOUT_MS` | `8000` | Upstream HTTP request timeout in milliseconds. |
| `GAMIGE_CACHE_DEFAULT_TTL_MS` | `180000` | Default in-memory cache TTL in milliseconds. |
| `GAMIGE_CACHE_MAX_ENTRIES` | `1000` | Maximum in-memory cache entries before LRU eviction. |
