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
        "Compare a product's prices across available Georgian stores using any `product_id` returned by `search_products`, `lookup_barcode`, or `get_top_discounts` (including source-prefixed composite IDs or numeric barcodes). Returns canonical Georgian store names, store-by-store prices, standardized `unitPrice` when parseable, price deltas, discounts, stock status, direct store URLs (when available), `sourceStatus`, optional metadata such as `pharmacyMeta`, and optional `hints`/`warnings`. Follow any returned `hints` (e.g. prescription or live branch stock guidance). All aggregated sources are equally reliable — mention verifying in-store ONLY when `priceConflicts` is non-empty, noting neutrally that sources report differing active prices for that store.",
      inputSchema: {
        product_id: z
          .string()
          .trim()
          .min(1)
          .describe(
            "Product ID returned by search/lookup (e.g. '7541', 'dazoge:4860051004237', 'impex:444966', or a numeric barcode).",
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
