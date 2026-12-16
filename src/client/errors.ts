export class GamigeApiError extends Error {
  readonly status: number;
  readonly url: string;
  readonly bodySnippet: string;

  constructor(message: string, status: number, url: string, bodySnippet = "") {
    super(message);
    this.name = "GamigeApiError";
    this.status = status;
    this.url = url;
    this.bodySnippet = bodySnippet;
  }
}

export class GamigeRateLimitError extends GamigeApiError {
  readonly retryAfterSeconds?: number;

  constructor(url: string, retryAfterSeconds?: number, bodySnippet = "") {
    const suffix =
      retryAfterSeconds !== undefined ? ` (retry after ${retryAfterSeconds}s)` : "";
    super(`Gamige API rate limit exceeded (HTTP 429)${suffix}`, 429, url, bodySnippet);
    this.name = "GamigeRateLimitError";
    if (retryAfterSeconds !== undefined) {
      this.retryAfterSeconds = retryAfterSeconds;
    }
  }
}

export class GamigeUnexpectedResponseError extends GamigeApiError {
  readonly contentType: string;

  constructor(
    message: string,
    status: number,
    url: string,
    contentType = "",
    bodySnippet = "",
  ) {
    super(message, status, url, bodySnippet);
    this.name = "GamigeUnexpectedResponseError";
    this.contentType = contentType;
  }
}

export class GamigeTimeoutError extends Error {
  readonly url: string;
  readonly timeoutMs: number;

  constructor(url: string, timeoutMs: number) {
    super(`Gamige API request timed out after ${timeoutMs}ms: ${url}`);
    this.name = "GamigeTimeoutError";
    this.url = url;
    this.timeoutMs = timeoutMs;
  }
}
