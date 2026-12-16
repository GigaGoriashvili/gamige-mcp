import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { GamigeApiClient } from "../../client/gamige-client.js";
import { formatProduct } from "../../domain/formatters.js";
import {
  formatToolError,
  jsonResult,
  LANG_SCHEMA,
  READ_ONLY_ANNOTATIONS,
} from "./helpers.js";

export function registerSearchProductsTool(
  server: McpServer,
  client: GamigeApiClient,
  baseUrl: string,
): void {
  server.registerTool(
    "search_products",
    {
      title: "Search Products",
      description:
        "Search products and services across Georgian stores on gamige.com. Returns store prices sorted ascending, the cheapest store, current discounts (from old prices), cross-store price spread, and gamige.com links. IMPORTANT: Before filtering by `category`, call `get_categories` first for the target `store_type` — `grocery` uses English category slugs (e.g. 'dairy', 'drinks', 'snacks', 'sweets'), while other sectors ('pharmacy', 'electronics', 'perfume', 'tires', 'construction', 'restaurants') use Georgian category names.",
      inputSchema: {
        q: z
          .string()
          .optional()
          .describe("Free-text search query (Georgian or English, e.g. 'რძე', 'milk', 'iPhone')."),
        store_type: z
          .string()
          .optional()
          .describe(
            "Sector filter. Known values: 'grocery', 'pharmacy', 'electronics', 'perfume', 'tires', 'construction', 'restaurants'.",
          ),
        category: z
          .string()
          .optional()
          .describe(
            "Exact category key obtained from `get_categories` for the chosen `store_type`.",
          ),
        store: z
          .string()
          .optional()
          .describe("Filter by store name (e.g. 'Carrefour', 'Agrohub', '2 Nabiji', 'PSP', 'EE')."),
        sort: z
          .enum(["popular", "price_asc", "price_desc", "discount"])
          .optional()
          .describe("Sort order: 'popular' (default), 'price_asc', 'price_desc', or 'discount'."),
        all_stores: z
          .boolean()
          .optional()
          .describe("When true, returns products listed across multiple stores for comparison."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(10)
          .describe("Number of results per page (1-50, default 10)."),
        page: z
          .number()
          .int()
          .min(1)
          .default(1)
          .describe("Page number (1-indexed, default 1)."),
        lang: LANG_SCHEMA.optional(),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        const lang = args.lang ?? "ka";
        const response = await client.search({
          q: args.q,
          storeType: args.store_type,
          category: args.category,
          store: args.store,
          sort: args.sort,
          allStores: args.all_stores,
          limit: args.limit,
          page: args.page,
          lang,
        });

        const formatted = (response.results ?? []).map((item) =>
          formatProduct(item, baseUrl),
        );

        const total = response.total ?? formatted.length;
        const page = response.page ?? args.page;
        const limit = response.limit ?? args.limit;

        return jsonResult({
          query: args.q ?? null,
          filters: {
            storeType: args.store_type ?? null,
            category: args.category ?? null,
            store: args.store ?? null,
            sort: args.sort ?? "popular",
            allStores: args.all_stores ?? false,
            lang,
          },
          currency: "GEL",
          pagination: {
            page,
            limit,
            total,
            hasMore: page * limit < total,
          },
          results: formatted,
        });
      } catch (error) {
        return formatToolError(error, "Failed to search products");
      }
    },
  );
}
