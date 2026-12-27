import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { PriceAggregatorService } from "../../domain/aggregator.js";
import { formatCompactSearchProduct } from "../../domain/formatters.js";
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
        "Search products and compare prices across Georgian stores and pharmacies. Returns compact full-detail items (canonical Georgian store names, full product name, size, barcode, per-item store prices sorted ascending in GEL, standardized `unitPrice` per 100g/1L/1tab/1pc when parseable, cheapest store, active discounts, `storeCount` across multiple chains, optional metadata such as `pharmacyMeta`, product link, and sources) plus `cheapestByStore` summarizing the cheapest relevant offer per chain across the full fetched pool before slicing. IMPORTANT: (1) For cheapest/comparison queries, use `sort: \"unit_price_asc\"` (preferred across different pack sizes) or `sort: \"price_asc\"` — avoid default `popular`. Pass `store_type` when clear (`\"grocery\"` for food/supermarket staples, `\"pharmacy\"` for medicines/vitamins) so sector-specific sources run immediately in parallel. Always follow `hints`, `warnings`, and `sourceStatus` in the response. (2) Use `exclude` to drop unrelated derived items before ranking and `cheapestByStore`, and `alt_queries` (up to 2) to combine synonyms in one call. (3) Call `get_categories` before filtering by `category` (`grocery` uses English slugs; other sectors use Georgian names; `category` applies to a subset of sources). (4) Call `list_stores` to discover supported chains; `store` accepts Georgian names, English names, or slugs. (5) Call `compare_product_prices` with any returned `id` for full store-by-store breakdown, stock status, direct store URLs, remaining stores (`storeCount > 1`), or full product metadata. (6) All aggregated sources are equally reliable — mention verifying in-store ONLY if `priceConflicts` is non-empty on a specific item.",
      inputSchema: {
        q: z
          .string()
          .optional()
          .describe("Free-text search query (Georgian or English, e.g. 'რძე', 'milk', 'იბუპროფენი', 'iPhone')."),
        store_type: z
          .string()
          .optional()
          .describe(
            "Sector filter (examples: 'grocery', 'pharmacy', 'alcohol', 'electronics', 'perfume', 'tires', 'construction', 'restaurants').",
          ),
        category: z
          .string()
          .optional()
          .describe(
            "Exact category key obtained from `get_categories` for the chosen `store_type` (supported by a subset of sources; check `hints` if skipped sources matter).",
          ),
        store: z
          .string()
          .optional()
          .describe(
            "Filter by store name or slug in Georgian or English (e.g. 'კარფური', 'Carrefour', 'სუფთა სახლი', 'ori_nabiji', 'პსპ', 'იმპექსი', 'Impex', 'EE').",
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
        exclude: z
          .array(z.string().trim().min(1))
          .max(15)
          .optional()
          .describe(
            "Optional words or stems to exclude from results before ranking and cheapestByStore (e.g. ['ორცხობილ', 'რძე', 'ბატონ'] when searching for oat flakes). Never excludes terms already in 'q'.",
          ),
        alt_queries: z
          .array(z.string().trim().min(1))
          .max(2)
          .optional()
          .describe(
            "Up to 2 alternative search terms/synonyms to merge and rank together in one call (e.g. q='შვრიის ფანტელი', alt_queries=['ჰერკულესი', 'გერკულესი']).",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .default(60)
          .describe("Number of results per page (1-100, default 60)."),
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
          exclude: args.exclude,
          altQueries: args.alt_queries,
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
          results: result.results.map(formatCompactSearchProduct),
        };
        if (result.cheapestByStore.length > 0) {
          payload.cheapestByStore = result.cheapestByStore;
        }
        if (result.excludedCount > 0) {
          payload.excludedCount = result.excludedCount;
        }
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
