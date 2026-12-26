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
        "List supported Georgian grocery, pharmacy, and alcohol store chains across gamige.com, dazoge.info, and myimpex.ge ('იმპექსი'), including their canonical Georgian names, English names, slugs, sectors, and source coverage. Use any returned Georgian name, English name, or dazogeSlug as the `store` filter in `search_products`.",
      inputSchema: {
        sector: z
          .enum(["grocery", "pharmacy", "alcohol"])
          .optional()
          .describe(
            "Optional sector filter: 'grocery', 'pharmacy', or 'alcohol'.",
          ),
        source: z
          .enum(["gamige", "dazoge", "impex"])
          .optional()
          .describe(
            "Optional upstream source filter: 'gamige', 'dazoge', or 'impex'.",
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
