import { describe, expect, it, vi } from "vitest";
import { AlertService, resolveAlertConfig } from "../../src/monitoring/alerts.js";

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("resolveAlertConfig", () => {
  it("returns null when RESEND_API_KEY or ALERT_EMAIL_TO is missing", () => {
    expect(resolveAlertConfig({})).toBeNull();
    expect(resolveAlertConfig({ RESEND_API_KEY: "re_123" })).toBeNull();
    expect(resolveAlertConfig({ ALERT_EMAIL_TO: "test@example.com" })).toBeNull();
  });

  it("parses single or multiple emails, custom from, and cooldown", () => {
    expect(
      resolveAlertConfig({
        RESEND_API_KEY: "re_123",
        ALERT_EMAIL_TO: "a@example.com, b@example.com",
        ALERT_EMAIL_FROM: "Alerts <alerts@example.com>",
        ALERT_COOLDOWN_SECONDS: "1800",
      }),
    ).toEqual({
      resendApiKey: "re_123",
      to: ["a@example.com", "b@example.com"],
      from: "Alerts <alerts@example.com>",
      cooldownSeconds: 1800,
    });
  });
});

describe("AlertService", () => {
  it("sends HTML-escaped email via Resend API and waits in flush()", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResp({ id: "email-1" }),
    );
    const service = new AlertService({
      config: {
        resendApiKey: "re_test_key",
        to: ["g.goriashvili12@gmail.com"],
        from: "Gamige Alerts <onboarding@resend.dev>",
        cooldownSeconds: 3600,
      },
      fetchFn: fetchMock,
      now: () => Date.UTC(2026, 11, 19, 17, 0, 0),
    });

    service.notify({
      dedupeKey: "dazoge:schema_drift:search",
      severity: "critical",
      source: "dazoge",
      title: "Schema drift <script>",
      message: "Missing items[] & prices",
      details: { issues: ["items: Required"] },
    });

    await service.flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.resend.com/emails");
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer re_test_key",
    );
    const payload = JSON.parse(String(init?.body)) as {
      to: string[];
      subject: string;
      html: string;
      text: string;
    };
    expect(payload.to).toEqual(["g.goriashvili12@gmail.com"]);
    expect(payload.subject).toBe("[Gamige CRITICAL] Schema drift <script>");
    expect(payload.html).toContain("&lt;script&gt;");
    expect(payload.html).not.toContain("<script>");
    expect(payload.text).toContain("items: Required");
  });

  it("suppresses duplicate dedupeKeys within local cooldown and allows resend after expiry", async () => {
    let now = 1_000;
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => jsonResp({ id: "ok" }));

    const service = new AlertService({
      config: {
        resendApiKey: "re_test",
        to: ["a@example.com"],
        from: "Gamige Alerts <onboarding@resend.dev>",
        cooldownSeconds: 60,
      },
      fetchFn: fetchMock,
      now: () => now,
    });

    service.notify({
      dedupeKey: "gamige:500",
      severity: "warning",
      source: "gamige",
      title: "HTTP 500",
      message: "Upstream error",
    });
    service.notify({
      dedupeKey: "gamige:500",
      severity: "warning",
      source: "gamige",
      title: "HTTP 500 duplicate",
      message: "Should be suppressed",
    });
    service.notify({
      dedupeKey: "dazoge:500",
      severity: "warning",
      source: "dazoge",
      title: "Different key",
      message: "Should send",
    });
    await service.flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Advance past cooldown -> allowed again
    now += 61_000;
    service.notify({
      dedupeKey: "gamige:500",
      severity: "warning",
      source: "gamige",
      title: "HTTP 500 again",
      message: "Should send after cooldown",
    });
    await service.flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("uses Upstash Redis SET ... EX ... NX for distributed cooldown and falls back on Redis failure", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi
      .fn<typeof fetch>()
      // 1. Redis returns null (already alerted by another instance)
      .mockResolvedValueOnce(jsonResp({ result: null }))
      // 2. Redis returns OK (allowed)
      .mockResolvedValueOnce(jsonResp({ result: "OK" }))
      // 3. Resend email succeeds
      .mockResolvedValueOnce(jsonResp({ id: "email-ok" }))
      // 4. Redis fails with 500 -> fall back to sending email
      .mockResolvedValueOnce(new Response("Redis down", { status: 500 }))
      // 5. Resend email succeeds
      .mockResolvedValueOnce(jsonResp({ id: "email-fallback" }));

    const service = new AlertService({
      config: {
        resendApiKey: "re_test",
        to: ["a@example.com"],
        from: "Gamige Alerts <onboarding@resend.dev>",
        cooldownSeconds: 3600,
      },
      redis: { url: "https://redis.upstash.io", token: "tok" },
      fetchFn: fetchMock,
    });

    // Suppressed by Redis
    service.notify({
      dedupeKey: "key-1",
      severity: "warning",
      source: "gamige",
      title: "T1",
      message: "M1",
    });
    await service.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Allowed by Redis
    service.notify({
      dedupeKey: "key-2",
      severity: "warning",
      source: "dazoge",
      title: "T2",
      message: "M2",
    });
    await service.flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Redis down -> still sends email via fallback
    service.notify({
      dedupeKey: "redis-auth:refresh_failed",
      severity: "warning",
      source: "redis-auth",
      title: "Redis down",
      message: "Refresh failed",
    });
    await service.flush();
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  it("never throws when Resend returns HTTP 500", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("Resend error", { status: 500 }));

    const service = new AlertService({
      config: {
        resendApiKey: "re_test",
        to: ["a@example.com"],
        from: "Gamige Alerts <onboarding@resend.dev>",
        cooldownSeconds: 60,
      },
      fetchFn: fetchMock,
    });

    service.notify({
      dedupeKey: "test:err",
      severity: "critical",
      source: "mcp-server",
      title: "Boom",
      message: "Oops",
    });
    await expect(service.flush()).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });
});
