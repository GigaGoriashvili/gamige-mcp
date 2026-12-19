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
        "Search products and compare prices across Georgian stores aggregated from gamige.com and dazoge.info. Returns canonical Georgian store names, per-item store prices sorted ascending in GEL, pre-computed standardized `unitPrice` (per 100g, 1L, 1 tablet, or 1 unit when parseable), cheapest store, discounts, cross-store spread, product links, and source metadata. IMPORTANT: (1) When the user asks for the cheapest price, where to buy, or a price comparison, use `sort: \"unit_price_asc\"` (preferred for groceries/consumables with different pack sizes) or `sort: \"price_asc\"` — do NOT leave the default `popular` sort, which ranks multi-store items first and can hide cheaper single-store budget options. Always check `hints` in the response if present. (2) Before filtering by `category`, call `get_categories` first (`grocery` uses English slugs like 'dairy'/'drinks', other sectors use Georgian names; `category` filtering applies to gamige.com only and skips dazoge.info-exclusive chains). (3) Call `list_stores` to see supported grocery, pharmacy, and alcohol chains — `store` accepts Georgian names (e.g. 'სუფთა სახლი', 'ორი ნაბიჯი'), English names (e.g. 'Carrefour', 'Libre', 'PSP', 'EE'), or slugs (e.g. 'sufta_saxli', 'ori_nabiji'). (4) Call `compare_product_prices` with any product `id` when you need the full store-by-store breakdown. (5) Both gamige.com and dazoge.info are equally reliable sources — do NOT add generic in-store verification disclaimers or blame dazoge.info. Mention verifying in-store ONLY if `priceConflicts` is non-empty on a specific item, noting neutrally that sources report differing prices for that store. Optional formatting suggestion (soft guideline, adapt freely): lead with a concise readable summary, then a compact Markdown table including `unitPrice.label` when available.",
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
          .enum(["popular", "price_asc", "unit_price_asc", "price_desc", "discount", "promo"])
          .optional()
          .describe(
            "Sort order: 'popular' (default — ranks by multi-store availability and can hide cheaper single-store items), 'unit_price_asc' (recommended for best value per 1L/1kg/1pc/1tab across pack sizes), 'price_asc' (lowest pack price), 'price_desc', 'discount', or 'promo'.",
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
          .default(20)
          .describe("Number of results per page (1-50, default 20)."),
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
        if (result.hints.length > 0) {
          payload.hints = result.hints;
        }

        return jsonResult(payload);
      } catch (error) {
        return formatToolError(error, "Failed to search products");
      }
    },
  );
}
