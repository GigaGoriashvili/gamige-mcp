export class UpstreamApiError extends Error {
  readonly status: number;
  readonly url: string;
  readonly bodySnippet: string;
  readonly service: string;

  constructor(
    message: string,
    status: number,
    url: string,
    bodySnippet = "",
    service = "Upstream",
  ) {
    super(message);
    this.name = "UpstreamApiError";
    this.status = status;
    this.url = url;
    this.bodySnippet = bodySnippet;
    this.service = service;
  }
}

export class UpstreamRateLimitError extends UpstreamApiError {
  readonly retryAfterSeconds?: number;

  constructor(
    url: string,
    retryAfterSeconds?: number,
    bodySnippet = "",
    service = "Upstream",
  ) {
    const suffix =
      retryAfterSeconds !== undefined ? ` (retry after ${retryAfterSeconds}s)` : "";
    super(
      `${service} API rate limit exceeded (HTTP 429)${suffix}`,
      429,
      url,
      bodySnippet,
      service,
    );
    this.name = "UpstreamRateLimitError";
    if (retryAfterSeconds !== undefined) {
      this.retryAfterSeconds = retryAfterSeconds;
    }
  }
}

export class UpstreamUnexpectedResponseError extends UpstreamApiError {
  readonly contentType: string;

  constructor(
    message: string,
    status: number,
    url: string,
    contentType = "",
    bodySnippet = "",
    service = "Upstream",
  ) {
    super(message, status, url, bodySnippet, service);
    this.name = "UpstreamUnexpectedResponseError";
    this.contentType = contentType;
  }
}

export class UpstreamTimeoutError extends Error {
  readonly url: string;
  readonly timeoutMs: number;
  readonly service: string;

  constructor(url: string, timeoutMs: number, service = "Upstream") {
    super(`${service} API request timed out after ${timeoutMs}ms: ${url}`);
    this.name = "UpstreamTimeoutError";
    this.url = url;
    this.timeoutMs = timeoutMs;
    this.service = service;
  }
}

export class UpstreamCircuitOpenError extends Error {
  readonly url: string;
  readonly retryAfterSeconds: number;
  readonly service: string;

  constructor(url: string, retryAfterSeconds: number, service = "Upstream") {
    super(
      `${service} API circuit breaker is open (retry after ${retryAfterSeconds}s): ${url}`,
    );
    this.name = "UpstreamCircuitOpenError";
    this.url = url;
    this.retryAfterSeconds = retryAfterSeconds;
    this.service = service;
  }
}

export function isTransientUpstreamError(error: unknown): boolean {
  if (
    error instanceof UpstreamTimeoutError ||
    error instanceof UpstreamRateLimitError ||
    error instanceof UpstreamUnexpectedResponseError
  ) {
    return true;
  }
  if (error instanceof UpstreamApiError) {
    return error.status >= 500 || error.status === 403;
  }
  return error instanceof TypeError;
}

/**
 * Identifies HTTP status errors that indicate an upstream contract, routing, or
 * authentication change (400, 401, 405, 422, and 404 on fixed collection endpoints).
 */
export function isContractBreakUpstreamError(
  error: unknown,
  options: { allowNotFound?: boolean } = {},
): error is UpstreamApiError {
  if (
    !(error instanceof UpstreamApiError) ||
    error instanceof UpstreamRateLimitError ||
    error instanceof UpstreamUnexpectedResponseError
  ) {
    return false;
  }
  if (error.status === 404) {
    return options.allowNotFound !== true;
  }
  return (
    error.status === 400 ||
    error.status === 401 ||
    error.status === 405 ||
    error.status === 422
  );
}

export class GamigeApiError extends UpstreamApiError {
  constructor(message: string, status: number, url: string, bodySnippet = "") {
    super(message, status, url, bodySnippet, "Gamige");
    this.name = "GamigeApiError";
  }
}

export class GamigeRateLimitError extends UpstreamRateLimitError {
  constructor(url: string, retryAfterSeconds?: number, bodySnippet = "") {
    super(url, retryAfterSeconds, bodySnippet, "Gamige");
    this.name = "GamigeRateLimitError";
  }
}

export class GamigeUnexpectedResponseError extends UpstreamUnexpectedResponseError {
  constructor(
    message: string,
    status: number,
    url: string,
    contentType = "",
    bodySnippet = "",
  ) {
    super(message, status, url, contentType, bodySnippet, "Gamige");
    this.name = "GamigeUnexpectedResponseError";
  }
}

export class GamigeTimeoutError extends UpstreamTimeoutError {
  constructor(url: string, timeoutMs: number) {
    super(url, timeoutMs, "Gamige");
    this.name = "GamigeTimeoutError";
  }
}

export class DazogeApiError extends UpstreamApiError {
  constructor(message: string, status: number, url: string, bodySnippet = "") {
    super(message, status, url, bodySnippet, "Dazoge");
    this.name = "DazogeApiError";
  }
}

export class DazogeRateLimitError extends UpstreamRateLimitError {
  constructor(url: string, retryAfterSeconds?: number, bodySnippet = "") {
    super(url, retryAfterSeconds, bodySnippet, "Dazoge");
    this.name = "DazogeRateLimitError";
  }
}

export class DazogeUnexpectedResponseError extends UpstreamUnexpectedResponseError {
  constructor(
    message: string,
    status: number,
    url: string,
    contentType = "",
    bodySnippet = "",
  ) {
    super(message, status, url, contentType, bodySnippet, "Dazoge");
    this.name = "DazogeUnexpectedResponseError";
  }
}

export class DazogeTimeoutError extends UpstreamTimeoutError {
  constructor(url: string, timeoutMs: number) {
    super(url, timeoutMs, "Dazoge");
    this.name = "DazogeTimeoutError";
  }
}

export class ImpexApiError extends UpstreamApiError {
  constructor(message: string, status: number, url: string, bodySnippet = "") {
    super(message, status, url, bodySnippet, "Impex");
    this.name = "ImpexApiError";
  }
}

export class ImpexRateLimitError extends UpstreamRateLimitError {
  constructor(url: string, retryAfterSeconds?: number, bodySnippet = "") {
    super(url, retryAfterSeconds, bodySnippet, "Impex");
    this.name = "ImpexRateLimitError";
  }
}

export class ImpexUnexpectedResponseError extends UpstreamUnexpectedResponseError {
  constructor(
    message: string,
    status: number,
    url: string,
    contentType = "",
    bodySnippet = "",
  ) {
    super(message, status, url, contentType, bodySnippet, "Impex");
    this.name = "ImpexUnexpectedResponseError";
  }
}

export class ImpexTimeoutError extends UpstreamTimeoutError {
  constructor(url: string, timeoutMs: number) {
    super(url, timeoutMs, "Impex");
    this.name = "ImpexTimeoutError";
  }
}

export class ImpexCircuitOpenError extends UpstreamCircuitOpenError {
  constructor(url: string, retryAfterSeconds: number) {
    super(url, retryAfterSeconds, "Impex");
    this.name = "ImpexCircuitOpenError";
  }
}
