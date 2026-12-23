import { describe, expect, it, vi } from "vitest";
import { resolveAuthTokenEntries } from "../../src/http/auth.js";
import {
  AuthBackendUnavailableError,
  createDynamicAuthTokenProvider,
  fetchRedisAuthTokens,
  resolveUpstashRedisConfig,
} from "../../src/http/token-store.js";
import { AlertService } from "../../src/monitoring/alerts.js";

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("token-store (Upstash Redis)", () => {
  it("resolves Upstash and Vercel KV environment variable aliases", () => {
    expect(resolveUpstashRedisConfig({})).toBeNull();
    expect(
      resolveUpstashRedisConfig({
        UPSTASH_REDIS_REST_URL: "https://my-redis.upstash.io/",
        UPSTASH_REDIS_REST_TOKEN: "secret",
        MCP_AUTH_REDIS_KEY: "custom:tokens",
      }),
    ).toEqual({
      url: "https://my-redis.upstash.io",
      token: "secret",
      hashKey: "custom:tokens",
    });
    expect(
      resolveUpstashRedisConfig({
        KV_REST_API_URL: "https://kv.upstash.io",
        KV_REST_API_TOKEN: "kv-secret",
      }),
    ).toEqual({
      url: "https://kv.upstash.io",
      token: "kv-secret",
      hashKey: "mcp:auth:tokens",
    });
  });

  it("fetches and parses HGETALL flat array from Upstash REST API", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ result: ["giga", "tok-1", "nino", "tok-2"] }),
    );

    const entries = await fetchRedisAuthTokens(
      { url: "https://my-redis.upstash.io", token: "secret", hashKey: "mcp:auth:tokens" },
      { fetchFn: fetchMock },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://my-redis.upstash.io");
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer secret",
    );
    expect(JSON.parse(String(init?.body))).toEqual(["HGETALL", "mcp:auth:tokens"]);
    expect(entries.map((e) => e.name)).toEqual(["giga", "nino"]);
    expect(entries.map((e) => e.tokenBuffer.toString("utf8"))).toEqual([
      "tok-1",
      "tok-2",
    ]);
  });

  it("caches Redis tokens, refreshes after TTL, merges with env, and serves stale on error", async () => {
    let now = 1_000;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResp({ result: ["friend", "tok-redis-1"] }))
      .mockResolvedValueOnce(new Response("Upstream error", { status: 500 }))
      .mockResolvedValueOnce(jsonResp({ result: ["friend", "tok-redis-2"] }));

    const envEntries = resolveAuthTokenEntries({ authTokensRaw: "admin:tok-env" });
    const getTokens = createDynamicAuthTokenProvider({
      redis: { url: "https://r.upstash.io", token: "sec" },
      cacheTtlMs: 60_000,
      getEnvTokens: () => envEntries,
      fetchFn: fetchMock,
      now: () => now,
    });

    // Initial fetch loads Redis + merges env
    const first = await getTokens();
    expect(first.map((e) => `${e.name}:${e.tokenBuffer.toString()}`).sort()).toEqual([
      "admin:tok-env",
      "friend:tok-redis-1",
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Within TTL -> cached
    now += 30_000;
    const cached = await getTokens();
    expect(cached).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Past TTL + Redis 500 -> serves stale Redis token + env token
    now += 40_000;
    const stale = await getTokens();
    expect(stale.map((e) => `${e.name}:${e.tokenBuffer.toString()}`).sort()).toEqual([
      "admin:tok-env",
      "friend:tok-redis-1",
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    // After short retry backoff -> refreshes new token without redeploy
    now += 15_000;
    const refreshed = await getTokens();
    expect(refreshed.map((e) => `${e.name}:${e.tokenBuffer.toString()}`).sort()).toEqual([
      "admin:tok-env",
      "friend:tok-redis-2",
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    warnSpy.mockRestore();
  });

  it("falls back to env tokens immediately when Redis is not configured", async () => {
    const envEntries = resolveAuthTokenEntries({ authTokensRaw: "giga:tok-1" });
    const getTokens = createDynamicAuthTokenProvider({
      redis: null,
      getEnvTokens: () => envEntries,
    });

    const tokens = await getTokens();
    expect(tokens.map((e) => e.name)).toEqual(["giga"]);
  });

  it("throws AuthBackendUnavailableError on cold-start Redis failure when env tokens are empty", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const alertService = new AlertService({ config: null });
    const notifySpy = vi.spyOn(alertService, "notify");
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("Unavailable", { status: 503 }));

    const getTokens = createDynamicAuthTokenProvider({
      redis: { url: "https://r.upstash.io", token: "sec" },
      alertService,
      getEnvTokens: () => [],
      fetchFn: fetchMock,
    });

    await expect(getTokens()).rejects.toBeInstanceOf(AuthBackendUnavailableError);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(notifySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: "redis-auth:refresh_failed",
        severity: "critical",
        source: "redis-auth",
      }),
    );

    warnSpy.mockRestore();
  });

  it("falls back to non-empty env tokens on cold-start Redis failure without throwing", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const alertService = new AlertService({ config: null });
    const notifySpy = vi.spyOn(alertService, "notify");
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("network timeout"));

    const envEntries = resolveAuthTokenEntries({ authTokensRaw: "admin:tok-env" });
    const getTokens = createDynamicAuthTokenProvider({
      redis: { url: "https://r.upstash.io", token: "sec" },
      alertService,
      getEnvTokens: () => envEntries,
      fetchFn: fetchMock,
    });

    const tokens = await getTokens();
    expect(tokens.map((e) => `${e.name}:${e.tokenBuffer.toString()}`)).toEqual([
      "admin:tok-env",
    ]);
    expect(notifySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: "redis-auth:refresh_failed",
        severity: "warning",
        source: "redis-auth",
      }),
    );

    warnSpy.mockRestore();
  });

  it("serves stale cached Redis tokens after warm load even when env tokens are empty", async () => {
    let now = 1_000;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResp({ result: ["friend", "tok-redis-1"] }))
      .mockResolvedValueOnce(new Response("Upstream error", { status: 500 }));

    const getTokens = createDynamicAuthTokenProvider({
      redis: { url: "https://r.upstash.io", token: "sec" },
      cacheTtlMs: 60_000,
      getEnvTokens: () => [],
      fetchFn: fetchMock,
      now: () => now,
    });

    const first = await getTokens();
    expect(first.map((e) => `${e.name}:${e.tokenBuffer.toString()}`)).toEqual([
      "friend:tok-redis-1",
    ]);

    now += 70_000;
    const stale = await getTokens();
    expect(stale.map((e) => `${e.name}:${e.tokenBuffer.toString()}`)).toEqual([
      "friend:tok-redis-1",
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    warnSpy.mockRestore();
  });

  it("returns empty array when Redis succeeds with an empty hash and env tokens are empty", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResp({ result: [] }));

    const getTokens = createDynamicAuthTokenProvider({
      redis: { url: "https://r.upstash.io", token: "sec" },
      getEnvTokens: () => [],
      fetchFn: fetchMock,
    });

    await expect(getTokens()).resolves.toEqual([]);
  });
});
