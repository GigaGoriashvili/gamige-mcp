import { timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";

export interface AuthTokenEntry {
  name: string;
  tokenBuffer: Buffer;
}

export type AuthResult =
  | { ok: true; user: string; authEnabled: boolean }
  | { ok: false };

export interface AuthRequestLike {
  headers: Record<string, string | string[] | undefined>;
  url?: string;
  query?: Record<string, string | string[] | undefined>;
  method?: string;
}

/**
 * Parses `MCP_AUTH_TOKENS` formatted as `name1:token1,name2:token2`.
 * Blank or missing input returns an empty array (authentication disabled).
 */
export function parseAuthTokens(raw?: string): AuthTokenEntry[] {
  if (!raw || !raw.trim()) {
    return [];
  }

  const entries: AuthTokenEntry[] = [];
  for (const segment of raw.split(",")) {
    const trimmed = segment.trim();
    if (!trimmed) {
      continue;
    }

    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 0) {
      continue;
    }

    const name = trimmed.slice(0, colonIdx).trim();
    const token = trimmed.slice(colonIdx + 1).trim();
    if (!name || !token) {
      continue;
    }

    entries.push({
      name,
      tokenBuffer: Buffer.from(token, "utf8"),
    });
  }

  return entries;
}

export function resolveAuthTokenEntries(options: {
  authTokensRaw?: string;
  authToken?: string;
}): AuthTokenEntry[] {
  if (options.authTokensRaw !== undefined && options.authTokensRaw.trim() !== "") {
    return parseAuthTokens(options.authTokensRaw);
  }

  if (options.authToken !== undefined && options.authToken.trim() !== "") {
    return [
      {
        name: "default",
        tokenBuffer: Buffer.from(options.authToken.trim(), "utf8"),
      },
    ];
  }

  return [];
}

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}

function extractBearerToken(authorizationHeader: string | string[] | undefined): string | null {
  const raw = firstHeaderValue(authorizationHeader);
  if (!raw) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(raw.trim());
  return match?.[1] ?? null;
}

function extractQueryToken(req: AuthRequestLike): string | null {
  if (req.url) {
    try {
      const parsedUrl = new URL(req.url, "http://localhost");
      const fromUrl = parsedUrl.searchParams.get("token")?.trim();
      if (fromUrl) {
        return fromUrl;
      }
    } catch {
      // Ignore malformed URLs and fall back to parsed query object.
    }
  }

  const fromQuery = firstHeaderValue(req.query?.token)?.trim();
  return fromQuery ? fromQuery : null;
}

/**
 * Extracts a token from either `Authorization: Bearer <token>` or `?token=<token>`.
 */
export function extractAuthToken(req: AuthRequestLike): string | null {
  return extractBearerToken(req.headers.authorization) ?? extractQueryToken(req);
}

export function timingSafeEqualBuffers(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

/**
 * Authenticates an incoming request against configured token entries using
 * constant-time comparison with explicit buffer length checking.
 * When `entries` is empty, authentication is disabled and requests pass as `anonymous`.
 */
export function authenticateRequest(
  req: AuthRequestLike,
  entries: readonly AuthTokenEntry[],
): AuthResult {
  if (entries.length === 0) {
    return { ok: true, user: "anonymous", authEnabled: false };
  }

  const provided = extractAuthToken(req);
  if (!provided) {
    return { ok: false };
  }

  const providedBuffer = Buffer.from(provided, "utf8");
  let matchedUser: string | null = null;

  for (const entry of entries) {
    if (timingSafeEqualBuffers(entry.tokenBuffer, providedBuffer)) {
      matchedUser = entry.name;
    }
  }

  if (matchedUser !== null) {
    return { ok: true, user: matchedUser, authEnabled: true };
  }

  return { ok: false };
}

/**
 * Optional token authentication Express middleware.
 * Accepts either a legacy single token string or parsed `AuthTokenEntry[]`.
 * Supports both `Authorization: Bearer <token>` and `?token=<token>`.
 * When no tokens are configured, all requests pass through without auth.
 */
export function createBearerAuthMiddleware(
  authTokenOrEntries?: string | readonly AuthTokenEntry[],
): RequestHandler {
  const entries: readonly AuthTokenEntry[] =
    typeof authTokenOrEntries === "string"
      ? resolveAuthTokenEntries({ authToken: authTokenOrEntries })
      : (authTokenOrEntries ?? []);

  return (req, res, next) => {
    const result = authenticateRequest(
      {
        headers: req.headers,
        url: req.originalUrl ?? req.url,
        query: req.query as Record<string, string | string[] | undefined> | undefined,
        method: req.method,
      },
      entries,
    );

    if (!result.ok) {
      console.warn(`[mcp] method=${req.method ?? "UNKNOWN"} auth=unauthorized`);
      res.setHeader("WWW-Authenticate", "Bearer");
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    (req as { mcpUser?: string }).mcpUser = result.user;
    console.info(`[mcp] method=${req.method ?? "UNKNOWN"} user=${result.user}`);
    next();
  };
}

export const createAuthMiddleware = createBearerAuthMiddleware;
