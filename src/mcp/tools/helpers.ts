import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  GamigeApiError,
  GamigeRateLimitError,
  GamigeTimeoutError,
} from "../../client/errors.js";

export const READ_ONLY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  openWorldHint: true,
};

export const LANG_SCHEMA = z
  .enum(["ka", "en", "ru", "hy"])
  .default("ka")
  .describe("Response language code (ka, en, ru, hy). Defaults to 'ka'.");

export function jsonResult(payload: unknown): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

export function errorResult(message: string): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({ error: message }, null, 2),
      },
    ],
  };
}

export function formatToolError(error: unknown, context: string): CallToolResult {
  if (error instanceof GamigeRateLimitError) {
    return errorResult(
      `${context}: ${error.message}. Please retry shortly.`,
    );
  }
  if (error instanceof GamigeTimeoutError) {
    return errorResult(`${context}: ${error.message}`);
  }
  if (error instanceof GamigeApiError) {
    return errorResult(
      `${context}: upstream HTTP ${error.status}${error.bodySnippet ? ` - ${error.bodySnippet}` : ""}`,
    );
  }
  if (error instanceof Error) {
    return errorResult(`${context}: ${error.message}`);
  }
  return errorResult(`${context}: unexpected error`);
}
