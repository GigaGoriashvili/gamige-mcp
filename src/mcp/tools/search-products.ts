import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { PriceAggregatorService } from "../../domain/aggregator.js";
import {
  formatToolError,
  jsonResult,
  LANG_SCHEMA,
  READ_ONLY_ANNOTATIONS,
} from "./helpers.js";

export function registerSearchProductsTool(
  server: McpServer,
  aggregator: PriceAggregatorService,
): void {
  server.registerTool(
    "search_products",
    {
      title: "Search Products",
      description:
        "Search products and compare prices across Georgian stores aggregated from gamige.com and dazoge.info. Returns canonical Georgian store names, prices sorted ascending in GEL, pre-computed standardized `unitPrice` (per 100g, 1L, 1 tablet, or 1 unit when parseable), cheapest store, discounts, cross-store spread, product links, and source metadata. IMPORTANT: (1) Before filtering by `category`, call `get_categories` first (`grocery` uses English slugs like 'dairy'/'drinks', other sectors use Georgian names; `category` filtering applies to gamige.com only). (2) Call `list_stores` to see supported grocery, pharmacy, and alcohol chains — `store` accepts Georgian names (e.g. 'სუფთა სახლი', 'ორი ნაბიჯი'), English names (e.g. 'Carrefour', 'Libre', 'PSP', 'EE'), or slugs (e.g. 'sufta_saxli', 'ori_nabiji'). (3) Items with `partialStorePrices: true` (from dazoge.info search) only include the single cheapest store; call `compare_product_prices` with their `id` for the full cross-store breakdown. (4) If `priceConflicts` is present on an item, tell the user that active prices differed across sources for that store and advise double-checking in-store. Optional formatting suggestion (soft guideline, adapt freely): lead with a concise readable summary, then a compact Markdown table including `unitPrice.label` when available.",
      inputSchema: {
        q: z
          .string()
          .optional()
          .describe("Free-text search query (Georgian or English, e.g. 'რძე', 'milk', 'iPhone')."),
        store_type: z
          .string()
          .optional()
          .describe(
            "Sector filter. Known values: 'grocery', 'pharmacy', 'alcohol' (dazoge.info), 'electronics', 'perfume', 'tires', 'construction', 'restaurants' (gamige.com only).",
          ),
        category: z
          .string()
          .optional()
          .describe(
            "Exact category key obtained from `get_categories` for the chosen `store_type` (gamige.com only).",
          ),
        store: z
          .string()
          .optional()
          .describe(
            "Filter by store name or slug in Georgian or English (e.g. 'კარფური', 'Carrefour', 'სუფთა სახლი', 'ori_nabiji', 'პსპ', 'EE').",
          ),
        sort: z
          .enum(["popular", "price_asc", "price_desc", "discount", "promo"])
          .optional()
          .describe(
            "Sort order: 'popular' (default), 'price_asc', 'price_desc', 'discount', or 'promo'.",
          ),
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
        const result = await aggregator.searchProducts({
          q: args.q,
          storeType: args.store_type,
          category: args.category,
          store: args.store,
          sort: args.sort,
          allStores: args.all_stores,
          limit: args.limit,
          page: args.page,
          lang: args.lang ?? "ka",
        });

        const payload: Record<string, unknown> = {
          query: result.query,
          filters: result.filters,
          currency: result.currency,
          sources: result.sources,
          sourceStatus: result.sourceStatus,
          pagination: result.pagination,
          results: result.results,
        };
        if (result.warnings.length > 0) {
          payload.warnings = result.warnings;
        }

        return jsonResult(payload);
      } catch (error) {
        return formatToolError(error, "Failed to search products");
      }
    },
  );
}
