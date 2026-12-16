import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  return match?.[1] ?? null;
}

/**
 * Optional Bearer token authentication middleware.
 * When `authToken` is undefined or blank, all requests pass through without auth.
 */
export function createBearerAuthMiddleware(authToken?: string): RequestHandler {
  const expected = authToken?.trim();
  if (!expected) {
    return (_req, _res, next) => {
      next();
    };
  }

  const expectedDigest = sha256(expected);

  return (req, res, next) => {
    const provided = extractBearerToken(req.headers.authorization);
    if (!provided) {
      res.setHeader("WWW-Authenticate", "Bearer");
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const providedDigest = sha256(provided);
    if (!timingSafeEqual(expectedDigest, providedDigest)) {
      res.setHeader("WWW-Authenticate", "Bearer");
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    next();
  };
}
