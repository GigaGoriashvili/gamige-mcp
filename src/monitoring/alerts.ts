import type { UpstashRedisConfig } from "../http/token-store.js";

export type AlertSeverity = "critical" | "warning";

export type AlertSource =
  | "gamige"
  | "dazoge"
  | "impex"
  | "aggregator"
  | "redis-auth"
  | "mcp-server";

export interface AlertEvent {
  dedupeKey: string;
  severity: AlertSeverity;
  source: AlertSource;
  title: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface AlertConfig {
  resendApiKey: string;
  to: string[];
  from: string;
  cooldownSeconds: number;
}

export interface AlertServiceOptions {
  config: AlertConfig | null;
  redis?: UpstashRedisConfig | null;
  fetchFn?: typeof fetch;
  now?: () => number;
  requestTimeoutMs?: number;
}

export const DEFAULT_ALERT_FROM = "Gamige Alerts <onboarding@resend.dev>";
export const DEFAULT_ALERT_COOLDOWN_SECONDS = 3600;
const DEFAULT_REQUEST_TIMEOUT_MS = 5_000;
const RESEND_EMAILS_URL = "https://api.resend.com/emails";
const REDIS_COOLDOWN_PREFIX = "mcp:alert:cooldown:";
const MAX_DETAILS_CHARS = 4_000;

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

export function resolveAlertConfig(
  env: NodeJS.ProcessEnv = process.env,
): AlertConfig | null {
  const resendApiKey = env.RESEND_API_KEY?.trim();
  const rawTo = env.ALERT_EMAIL_TO?.trim();
  if (!resendApiKey || !rawTo) {
    return null;
  }

  const to = rawTo
    .split(",")
    .map((addr) => addr.trim())
    .filter((addr) => addr.length > 0);

  if (to.length === 0) {
    return null;
  }

  return {
    resendApiKey,
    to,
    from: env.ALERT_EMAIL_FROM?.trim() || DEFAULT_ALERT_FROM,
    cooldownSeconds: parsePositiveInt(
      env.ALERT_COOLDOWN_SECONDS,
      DEFAULT_ALERT_COOLDOWN_SECONDS,
    ),
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatDetails(details: Record<string, unknown> | undefined): string {
  if (!details || Object.keys(details).length === 0) {
    return "";
  }
  try {
    const serialized = JSON.stringify(details, null, 2);
    return serialized.length > MAX_DETAILS_CHARS
      ? `${serialized.slice(0, MAX_DETAILS_CHARS)}\n... (truncated)`
      : serialized;
  } catch {
    return String(details).slice(0, MAX_DETAILS_CHARS);
  }
}

function formatTimestamps(nowMs: number): { utc: string; tbilisi: string } {
  const date = new Date(nowMs);
  const utc = date.toISOString();
  let tbilisi = utc;
  try {
    tbilisi = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Tbilisi",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(date);
  } catch {
    tbilisi = utc;
  }
  return { utc, tbilisi };
}

export class AlertService {
  private readonly config: AlertConfig | null;
  private readonly redis: UpstashRedisConfig | null;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly requestTimeoutMs: number;
  private readonly localCooldowns = new Map<string, number>();
  private readonly pending = new Set<Promise<void>>();

  constructor(options: AlertServiceOptions) {
    this.config = options.config;
    this.redis = options.redis ?? null;
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.now = options.now ?? (() => Date.now());
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  get isEnabled(): boolean {
    return this.config !== null;
  }

  notify(event: AlertEvent): void {
    if (!this.config) {
      return;
    }

    const task = this.dispatch(event)
      .catch((error) => {
        console.warn(
          `[alert] unexpected dispatch failure for ${event.dedupeKey}: ${error instanceof Error ? error.message : String(error)}`,
        );
      })
      .finally(() => {
        this.pending.delete(task);
      });

    this.pending.add(task);
  }

  async flush(timeoutMs = 3_000): Promise<void> {
    if (this.pending.size === 0) {
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    });

    try {
      await Promise.race([Promise.allSettled([...this.pending]), timeoutPromise]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  private async dispatch(event: AlertEvent): Promise<void> {
    const allowed = await this.shouldSend(event.dedupeKey);
    if (!allowed) {
      return;
    }
    await this.sendEmail(event);
  }

  private async shouldSend(dedupeKey: string): Promise<boolean> {
    if (!this.config) {
      return false;
    }

    const currentTime = this.now();
    const existingExpiry = this.localCooldowns.get(dedupeKey);
    if (existingExpiry !== undefined && existingExpiry > currentTime) {
      return false;
    }

    // Reserve local cooldown synchronously so concurrent calls in the same instance
    // don't race to send duplicate emails.
    const cooldownMs = this.config.cooldownSeconds * 1_000;
    this.localCooldowns.set(dedupeKey, currentTime + cooldownMs);

    if (!this.redis) {
      return true;
    }

    try {
      const response = await this.fetchFn(this.redis.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.redis.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify([
          "SET",
          `${REDIS_COOLDOWN_PREFIX}${dedupeKey}`,
          "1",
          "EX",
          String(this.config.cooldownSeconds),
          "NX",
        ]),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });

      if (!response.ok) {
        throw new Error(`Upstash Redis HTTP ${response.status}`);
      }

      const body = (await response.json()) as { result?: unknown; error?: string };
      if (body.error) {
        throw new Error(`Upstash Redis error: ${body.error}`);
      }

      return body.result === "OK";
    } catch (error) {
      console.warn(
        `[alert] redis cooldown check failed for ${dedupeKey}; falling back to local cooldown: ${error instanceof Error ? error.message : String(error)}`,
      );
      return true;
    }
  }

  private async sendEmail(event: AlertEvent): Promise<void> {
    if (!this.config) {
      return;
    }

    const { utc, tbilisi } = formatTimestamps(this.now());
    const detailsText = formatDetails(event.details);
    const subject = `[Gamige ${event.severity.toUpperCase()}] ${event.title}`;

    const textLines = [
      `Severity: ${event.severity.toUpperCase()}`,
      `Source: ${event.source}`,
      `Dedupe Key: ${event.dedupeKey}`,
      `Time (Tbilisi): ${tbilisi}`,
      `Time (UTC): ${utc}`,
      "",
      event.message,
    ];
    if (detailsText) {
      textLines.push("", "Details:", detailsText);
    }

    const badgeColor = event.severity === "critical" ? "#DC2626" : "#D97706";
    const detailsHtml = detailsText
      ? `<h3 style="margin:16px 0 8px;font-size:14px;">Details</h3><pre style="background:#F3F4F6;padding:12px;border-radius:6px;overflow-x:auto;font-size:12px;line-height:1.4;">${escapeHtml(detailsText)}</pre>`
      : "";

    const html = `
      <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111827;max-width:640px;">
        <div style="margin-bottom:12px;">
          <span style="display:inline-block;background:${badgeColor};color:#FFFFFF;font-size:12px;font-weight:600;padding:3px 8px;border-radius:4px;text-transform:uppercase;">
            ${escapeHtml(event.severity)}
          </span>
          <span style="margin-left:8px;color:#6B7280;font-size:13px;">source: <strong>${escapeHtml(event.source)}</strong></span>
        </div>
        <h2 style="margin:0 0 12px;font-size:18px;">${escapeHtml(event.title)}</h2>
        <p style="margin:0 0 16px;font-size:14px;line-height:1.5;white-space:pre-wrap;">${escapeHtml(event.message)}</p>
        <table style="border-collapse:collapse;font-size:13px;color:#374151;">
          <tr><td style="padding:2px 12px 2px 0;color:#6B7280;">Dedupe Key</td><td><code>${escapeHtml(event.dedupeKey)}</code></td></tr>
          <tr><td style="padding:2px 12px 2px 0;color:#6B7280;">Time (Tbilisi)</td><td>${escapeHtml(tbilisi)}</td></tr>
          <tr><td style="padding:2px 12px 2px 0;color:#6B7280;">Time (UTC)</td><td>${escapeHtml(utc)}</td></tr>
        </table>
        ${detailsHtml}
        <p style="margin:20px 0 0;font-size:12px;color:#9CA3AF;">
          Cooldown: ${this.config.cooldownSeconds}s per dedupe key.
        </p>
      </div>
    `.trim();

    try {
      const response = await this.fetchFn(RESEND_EMAILS_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.config.resendApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: this.config.from,
          to: this.config.to,
          subject,
          text: textLines.join("\n"),
          html,
        }),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });

      if (!response.ok) {
        const snippet = await response.text().catch(() => "");
        console.warn(
          `[alert] failed to send email for ${event.dedupeKey}: HTTP ${response.status} ${snippet.slice(0, 200)}`,
        );
      }
    } catch (error) {
      console.warn(
        `[alert] failed to send email for ${event.dedupeKey}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
