import type { NextFunction, Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { createBearerAuthMiddleware } from "../../src/http/auth.js";

function createMockReqRes(authorization?: string) {
  const req = {
    headers: authorization !== undefined ? { authorization } : {},
  } as Request;

  const headers = new Map<string, string>();
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  const setHeader = vi.fn((key: string, value: string) => {
    headers.set(key.toLowerCase(), value);
  });
  const res = { status, setHeader } as unknown as Response;
  const next = vi.fn() as unknown as NextFunction;

  return { req, res, next, status, json, headers };
}

describe("createBearerAuthMiddleware", () => {
  it("allows all requests when authToken is not configured", () => {
    const middleware = createBearerAuthMiddleware(undefined);
    const { req, res, next, status } = createMockReqRes();
    middleware(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(status).not.toHaveBeenCalled();
  });

  it("rejects missing, malformed, or wrong Bearer tokens with 401", () => {
    const middleware = createBearerAuthMiddleware("super-secret-token");

    for (const header of [undefined, "", "Basic abc", "Bearer wrong-token", "Bearer "]) {
      const { req, res, next, status, json, headers } = createMockReqRes(header);
      middleware(req, res, next);
      expect(next).not.toHaveBeenCalled();
      expect(status).toHaveBeenCalledWith(401);
      expect(json).toHaveBeenCalledWith({ error: "Unauthorized" });
      expect(headers.get("www-authenticate")).toBe("Bearer");
    }
  });

  it("accepts a matching Bearer token (case-insensitive scheme)", () => {
    const middleware = createBearerAuthMiddleware("super-secret-token");

    for (const header of [
      "Bearer super-secret-token",
      "bearer super-secret-token",
    ]) {
      const { req, res, next, status } = createMockReqRes(header);
      middleware(req, res, next);
      expect(next).toHaveBeenCalledTimes(1);
      expect(status).not.toHaveBeenCalled();
    }
  });
});
