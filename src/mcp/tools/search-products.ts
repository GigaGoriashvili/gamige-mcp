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
        "Search products and compare prices across Georgian stores aggregated from gamige.com, dazoge.info, and myimpex.ge ('იმპექსი' pharmacy). Returns compact full-detail items (canonical Georgian store names, full product name including fat %/variant, size, barcode, per-item store prices sorted ascending in GEL, standardized `unitPrice` string per 100g/1L/1tab/1pc when parseable, cheapest store, active discounts, `storeCount` when listed across multiple chains on dazoge.info, optional `pharmacyMeta` for Impex items with `generic`, `dispensingGroup`, `prescriptionRequired`, `country`, and `isReferential`, product link, and sources) plus `cheapestByStore` summarizing the cheapest relevant offer per chain across the entire fetched pool before slicing. IMPORTANT: (1) When the user asks for the cheapest price, where to buy, or a price comparison, use `sort: \"unit_price_asc\"` (preferred for groceries/consumables with different pack sizes) or `sort: \"price_asc\"` — do NOT leave the default `popular` sort, which ranks multi-store items first and can hide cheaper single-store budget options. Pass `store_type: \"grocery\"` for food/supermarket staples and `store_type: \"pharmacy\"` for medicines/vitamins/pharmacy products (so Impex / myimpex.ge is queried immediately in parallel). Always check `hints` and `cheapestByStore` in the response if present. (2) Use `exclude` to drop unrelated derived items (e.g. cookies/bars/flavored milk) from the full pool before ranking and `cheapestByStore`, and use `alt_queries` (up to 2) to combine synonyms/variants in a single call. (3) Before filtering by `category`, call `get_categories` first (`grocery` uses English slugs like 'dairy'/'drinks', other sectors use Georgian names; `category` filtering applies to gamige.com only and skips dazoge.info-exclusive chains and myimpex.ge). (4) Call `list_stores` to see supported grocery, pharmacy, and alcohol chains — `store` accepts Georgian names (e.g. 'სუფთა სახლი', 'ორი ნაბიჯი', 'იმპექსი'), English names (e.g. 'Carrefour', 'Libre', 'PSP', 'Impex', 'EE'), or slugs (e.g. 'sufta_saxli', 'ori_nabiji'). (5) Call `compare_product_prices` with any product `id` (including `dazoge:...` and `impex:...` composite IDs) when you need the full store-by-store breakdown, stock status, direct store URLs, remaining stores (`storeCount > 1`), or full pharmacy metadata (`pharmacotherapeuticGroup`, `atcCode`). For any `impex:<id>` product, inform the user when `pharmacyMeta.prescriptionRequired` is `true`, and call `find_nearest_branches` with `product_id: \"impex:<id>\"` plus user coordinates to check live per-branch stock. (6) gamige.com, dazoge.info, and myimpex.ge are equally reliable sources — do NOT add generic in-store verification disclaimers or single out any source. Mention verifying in-store ONLY if `priceConflicts` is non-empty on a specific item, noting neutrally that sources report differing prices for that store.",
      inputSchema: {
        q: z
          .string()
          .optional()
          .describe("Free-text search query (Georgian or English, e.g. 'რძე', 'milk', 'იბუპროფენი', 'iPhone')."),
        store_type: z
          .string()
          .optional()
          .describe(
            "Sector filter. Known values: 'grocery', 'pharmacy' (includes myimpex.ge / 'იმპექსი'), 'alcohol' (dazoge.info), 'electronics', 'perfume', 'tires', 'construction', 'restaurants' (gamige.com only).",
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
