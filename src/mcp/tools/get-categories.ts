import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { GamigeApiClient } from "../../client/gamige-client.js";
import { formatCategories } from "../../domain/formatters.js";
import {
  formatToolError,
  GAMIGE_ONLY_COVERAGE_NOTE,
  GAMIGE_ONLY_TOOL_DISCLAIMER,
  jsonResult,
  READ_ONLY_ANNOTATIONS,
} from "./helpers.js";

export function registerGetCategoriesTool(
  server: McpServer,
  client: GamigeApiClient,
): void {
  server.registerTool(
    "get_categories",
    {
      title: "Get Categories",
      description:
        `List available product categories and item counts for a given sector (\`store_type\`) on gamige.com. Call this before using the \`category\` filter in \`search_products\`, because \`grocery\` uses English slugs (e.g. 'dairy', 'drinks', 'snacks') while other sectors ('pharmacy', 'electronics', 'perfume', 'tires', 'construction', 'restaurants') use Georgian category names. Note: the 'alcohol' sector is available via \`search_products\` (dazoge.info) without category filtering.${GAMIGE_ONLY_TOOL_DISCLAIMER}`,
      inputSchema: {
        store_type: z
          .string()
          .trim()
          .default("grocery")
          .describe(
            "Sector name (default 'grocery'). Known sectors: 'grocery', 'pharmacy', 'electronics', 'perfume', 'tires', 'construction', 'restaurants'.",
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        const storeType = args.store_type || "grocery";
        const response = await client.getCategoryCounts(storeType);
        const formatted = formatCategories(response.counts ?? {}, storeType);
        return jsonResult({
          source: "gamige",
          coverageNote: GAMIGE_ONLY_COVERAGE_NOTE,
          ...formatted,
        });
      } catch (error) {
        return formatToolError(
          error,
          `Failed to fetch categories for store_type '${args.store_type}'`,
        );
      }
    },
  );
}
