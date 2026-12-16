import type { NextFunction, Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import {
  authenticateRequest,
  createBearerAuthMiddleware,
  parseAuthTokens,
} from "../../src/http/auth.js";

function createMockReqRes(options: { authorization?: string; url?: string; method?: string } = {}) {
  const req = {
    headers:
      options.authorization !== undefined
        ? { authorization: options.authorization }
        : {},
    url: options.url ?? "/mcp",
    originalUrl: options.url ?? "/mcp",
    method: options.method ?? "POST",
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

describe("parseAuthTokens", () => {
  it("returns empty array when undefined or blank", () => {
    expect(parseAuthTokens(undefined)).toEqual([]);
    expect(parseAuthTokens("")).toEqual([]);
    expect(parseAuthTokens("   ")).toEqual([]);
  });

  it("parses multiple name:token entries including colons inside tokens", () => {
    const entries = parseAuthTokens("giga:tok1, friend1:tok2 , friend2:tok:with:colon");
    expect(entries.map((e) => e.name)).toEqual(["giga", "friend1", "friend2"]);
    expect(entries.map((e) => e.tokenBuffer.toString("utf8"))).toEqual([
      "tok1",
      "tok2",
      "tok:with:colon",
    ]);
  });
});

describe("authenticateRequest", () => {
  it("disables auth when token list is empty", () => {
    const result = authenticateRequest({ headers: {}, url: "/mcp" }, []);
    expect(result).toEqual({ ok: true, user: "anonymous", authEnabled: false });
  });

  it("authenticates via Authorization Bearer header and ?token query param", () => {
    const entries = parseAuthTokens("giga:secret-giga,friend1:secret-friend1");

    expect(
      authenticateRequest(
        { headers: { authorization: "Bearer secret-giga" }, url: "/mcp" },
        entries,
      ),
    ).toEqual({ ok: true, user: "giga", authEnabled: true });

    expect(
      authenticateRequest(
        { headers: {}, url: "/mcp?token=secret-friend1" },
        entries,
      ),
    ).toEqual({ ok: true, user: "friend1", authEnabled: true });
  });

  it("rejects missing, wrong, or different-length tokens", () => {
    const entries = parseAuthTokens("giga:secret-giga");

    expect(authenticateRequest({ headers: {}, url: "/mcp" }, entries)).toEqual({
      ok: false,
    });
    expect(
      authenticateRequest({ headers: {}, url: "/mcp?token=short" }, entries),
    ).toEqual({ ok: false });
    expect(
      authenticateRequest(
        { headers: { authorization: "Bearer secret-gigb" }, url: "/mcp" },
        entries,
      ),
    ).toEqual({ ok: false });
  });
});

describe("createBearerAuthMiddleware", () => {
  it("allows all requests when authToken is not configured", () => {
    const middleware = createBearerAuthMiddleware(undefined);
    const { req, res, next, status } = createMockReqRes();
    middleware(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(status).not.toHaveBeenCalled();
  });

  it("rejects missing, malformed, or wrong Bearer tokens with 401 and never logs the token", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const middleware = createBearerAuthMiddleware("super-secret-token");

    for (const header of [undefined, "", "Basic abc", "Bearer wrong-token", "Bearer "]) {
      const { req, res, next, status, json, headers } = createMockReqRes({
        authorization: header,
      });
      middleware(req, res, next);
      expect(next).not.toHaveBeenCalled();
      expect(status).toHaveBeenCalledWith(401);
      expect(json).toHaveBeenCalledWith({ error: "Unauthorized" });
      expect(headers.get("www-authenticate")).toBe("Bearer");
    }

    const logged = warnSpy.mock.calls.flat().join(" ");
    expect(logged).not.toContain("super-secret-token");
    expect(logged).not.toContain("wrong-token");
  });

  it("accepts matching Bearer or ?token= and logs only the user name, never the token", () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const entries = parseAuthTokens("giga:my-very-secret-token-123");
    const middleware = createBearerAuthMiddleware(entries);

    for (const opts of [
      { authorization: "Bearer my-very-secret-token-123" },
      { authorization: "bearer my-very-secret-token-123" },
      { url: "/mcp?token=my-very-secret-token-123" },
    ]) {
      const { req, res, next, status } = createMockReqRes(opts);
      middleware(req, res, next);
      expect(next).toHaveBeenCalledTimes(1);
      expect(status).not.toHaveBeenCalled();
    }

    const logged = infoSpy.mock.calls.flat().join(" ");
    expect(logged).toContain("user=giga");
    expect(logged).not.toContain("my-very-secret-token-123");
  });
});
