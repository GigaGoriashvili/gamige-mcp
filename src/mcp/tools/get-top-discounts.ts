import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { GamigeApiClient } from "../../client/gamige-client.js";
import { formatCompactDiscountProduct, formatProduct } from "../../domain/formatters.js";
import {
  formatToolError,
  GAMIGE_ONLY_COVERAGE_NOTE,
  SOURCE_COVERAGE_TOOL_NOTE,
  jsonResult,
  LANG_SCHEMA,
  READ_ONLY_ANNOTATIONS,
} from "./helpers.js";

export function registerGetTopDiscountsTool(
  server: McpServer,
  client: GamigeApiClient,
  baseUrl: string,
): void {
  server.registerTool(
    "get_top_discounts",
    {
      title: "Get Top Discounts",
      description:
        `Get top current savings, discounts, and biggest cross-store price differences across tracked stores.${SOURCE_COVERAGE_TOOL_NOTE}`,
      inputSchema: {
        lang: LANG_SCHEMA.optional(),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("Optional maximum number of discounted products to return (1-50)."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        const lang = args.lang ?? "ka";
        const response = await client.getTopSavings(lang);
        const rawItems = response.results ?? [];
        const sliced = args.limit !== undefined ? rawItems.slice(0, args.limit) : rawItems;
        const results = sliced.map((item) =>
          formatCompactDiscountProduct(formatProduct(item, baseUrl)),
        );

        return jsonResult({
          source: "gamige",
          coverageNote: GAMIGE_ONLY_COVERAGE_NOTE,
          lang,
          currency: "GEL",
          count: results.length,
          results,
        });
      } catch (error) {
        return formatToolError(error, "Failed to fetch top discounts");
      }
    },
  );
}
