import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { PriceAggregatorService } from "../../domain/aggregator.js";
import {
  formatToolError,
  jsonResult,
  LANG_SCHEMA,
  READ_ONLY_ANNOTATIONS,
} from "./helpers.js";

export function registerCompareProductPricesTool(
  server: McpServer,
  aggregator: PriceAggregatorService,
): void {
  server.registerTool(
    "compare_product_prices",
    {
      title: "Compare Product Prices",
      description:
        "Compare a product's prices across all available Georgian stores aggregated from gamige.com and dazoge.info using any `product_id` returned by `search_products`, `lookup_barcode`, or `get_top_discounts` (including `dazoge:...` composite IDs, synthetic store IDs, or numeric barcodes). Returns canonical Georgian store names, store-by-store prices, pre-computed standardized `unitPrice` (per 100g, 1L, 1 tablet, or 1 unit when parseable), price deltas, discounts, stock status, direct store URLs (when available), and source status. Both gamige.com and dazoge.info are equally reliable sources — do NOT add generic in-store verification disclaimers or blame dazoge.info. Mention verifying in-store ONLY when `priceConflicts` is non-empty, noting neutrally that sources report differing active prices for that store. Optional formatting suggestion (soft guideline, adapt freely): lead with a concise readable summary, then a compact Markdown table including `unitPrice.label` when available.",
      inputSchema: {
        product_id: z
          .string()
          .trim()
          .min(1)
          .describe(
            "Product ID from search/lookup (e.g. '7541', 'dazoge:4860051004237', 'dazoge:nikora_NKR3045477', or a barcode).",
          ),
        lang: LANG_SCHEMA.optional(),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        const formatted = await aggregator.compareProductPrices(
          args.product_id,
          args.lang ?? "ka",
        );
        return jsonResult(formatted);
      } catch (error) {
        return formatToolError(
          error,
          `Failed to compare prices for product '${args.product_id}'`,
        );
      }
    },
  );
}
