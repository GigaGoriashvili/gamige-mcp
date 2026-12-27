import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { listStores } from "../../domain/store-registry.js";
import { jsonResult, READ_ONLY_ANNOTATIONS } from "./helpers.js";

export function registerListStoresTool(server: McpServer): void {
  server.registerTool(
    "list_stores",
    {
      title: "List Supported Stores",
      description:
        "List supported Georgian retail, pharmacy, and specialty store chains across aggregated sources, including canonical Georgian names, English names, slugs, sectors, and source coverage. Returns `availableSectors` and `availableSources` dynamically; use any returned Georgian name, English name, or slug as the `store` filter in `search_products`.",
      inputSchema: {
        sector: z
          .string()
          .trim()
          .optional()
          .describe(
            "Optional sector filter (examples: 'grocery', 'pharmacy', 'alcohol'). Check `availableSectors` in the response for registered sectors.",
          ),
        source: z
          .string()
          .trim()
          .optional()
          .describe(
            "Optional upstream source filter (examples: 'gamige', 'dazoge', 'impex'). Check `availableSources` in the response for active sources.",
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      const result = listStores({
        sector: args.sector,
        source: args.source,
      });
      return jsonResult(result);
    },
  );
}
