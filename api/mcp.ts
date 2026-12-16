import type { VercelRequest, VercelResponse } from "@vercel/node";
import { InMemoryCacheStore } from "../src/cache/memory-cache.js";
import { GamigeApiClient } from "../src/client/gamige-client.js";
import { loadConfig } from "../src/config.js";
import {
  resolveAuthTokenEntries,
  type AuthTokenEntry,
} from "../src/http/auth.js";
import { createStatelessMcpHandler } from "../src/http/mcp-handler.js";

const config = loadConfig();

// Lightweight in-memory TTL cache reused across warm serverless invocations.
const cache = new InMemoryCacheStore({
  defaultTtlMs: config.cacheDefaultTtlMs,
  maxEntries: config.cacheMaxEntries,
});

const client = new GamigeApiClient({
  baseUrl: config.gamigeBaseUrl,
  userAgent: config.userAgent,
  timeoutMs: config.requestTimeoutMs,
  cache,
});

let cachedAuthKey: string | undefined;
let cachedAuthEntries: AuthTokenEntry[] = [];

function getAuthTokens(): readonly AuthTokenEntry[] {
  const authTokensRaw = process.env.MCP_AUTH_TOKENS;
  const legacyToken =
    authTokensRaw !== undefined
      ? undefined
      : (process.env.GAMIGE_AUTH_TOKEN ?? process.env.MCP_AUTH_TOKEN);
  const key = `${authTokensRaw ?? ""}\0${legacyToken ?? ""}`;

  if (key !== cachedAuthKey) {
    cachedAuthKey = key;
    cachedAuthEntries = resolveAuthTokenEntries({
      authTokensRaw,
      authToken: legacyToken,
    });
  }

  return cachedAuthEntries;
}

const mcpHandler = createStatelessMcpHandler({
  client,
  baseUrl: config.gamigeBaseUrl,
  getAuthTokens,
});

export default async function handler(
  req: VercelRequest,
  res: VercelResponse,
): Promise<void> {
  await mcpHandler(req, res);
}
