import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { PriceAggregatorService } from "../../domain/aggregator.js";
import { formatCompactCompareResult } from "../../domain/formatters.js";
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
        "Compare a product's prices across all available Georgian stores aggregated from gamige.com, dazoge.info, and myimpex.ge using any `product_id` returned by `search_products`, `lookup_barcode`, or `get_top_discounts` (including `dazoge:...` and `impex:...` composite IDs, synthetic store IDs, or numeric barcodes). Returns canonical Georgian store names, store-by-store prices, pre-computed standardized `unitPrice` (per 100g, 1L, 1 tablet, or 1 unit when parseable), price deltas, discounts, stock status, direct store URLs (when available), source status, and for Impex items structured `pharmacyMeta` (`generic`, `dispensingGroup`, `prescriptionRequired`, `country`, `isReferential`, `pharmacotherapeuticGroup`, and `atcCode` when available). Always mention if `pharmacyMeta.prescriptionRequired` is `true`, and for `impex:<id>` products you can call `find_nearest_branches` with `product_id: \"impex:<id>\"` and GPS coordinates to find the nearest in-stock Impex pharmacy. gamige.com, dazoge.info, and myimpex.ge are equally reliable sources — do NOT add generic in-store verification disclaimers or single out any source. Mention verifying in-store ONLY when `priceConflicts` is non-empty, noting neutrally that sources report differing active prices for that store.",
      inputSchema: {
        product_id: z
          .string()
          .trim()
          .min(1)
          .describe(
            "Product ID from search/lookup (e.g. '7541', 'dazoge:4860051004237', 'dazoge:nikora_NKR3045477', 'impex:444966', or a barcode).",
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
        return jsonResult(formatCompactCompareResult(formatted));
      } catch (error) {
        return formatToolError(
          error,
          `Failed to compare prices for product '${args.product_id}'`,
        );
      }
    },
  );
}
