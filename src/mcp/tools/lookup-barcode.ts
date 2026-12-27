import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { PriceAggregatorService } from "../../domain/aggregator.js";
import { formatCompactBarcodeResult } from "../../domain/formatters.js";
import {
  formatToolError,
  jsonResult,
  LANG_SCHEMA,
  READ_ONLY_ANNOTATIONS,
} from "./helpers.js";

export function registerLookupBarcodeTool(
  server: McpServer,
  aggregator: PriceAggregatorService,
): void {
  server.registerTool(
    "lookup_barcode",
    {
      title: "Lookup Product by Barcode",
      description:
        "Look up a product by its EAN/UPC barcode across barcode-enabled sources and merge cross-store prices (with canonical Georgian store names, standardized `unitPrice`, and direct store links when available). Optionally includes nutrition facts, ingredients, and health scores (when supported). Follow any returned `hints` and check `sourceStatus`. All aggregated sources are equally reliable — mention verifying in-store ONLY when `priceConflicts` is non-empty, noting neutrally that sources report differing active prices for that store.",
      inputSchema: {
        barcode: z
          .string()
          .trim()
          .min(1)
          .describe("Product barcode (EAN/UPC, e.g. '4860051004237')."),
        include_nutrition: z
          .boolean()
          .default(false)
          .describe(
            "If true, also fetches nutrition facts, ingredients, and health scores when available.",
          ),
        lang: LANG_SCHEMA.optional(),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        const result = await aggregator.lookupBarcode(args.barcode, {
          includeNutrition: args.include_nutrition,
          lang: args.lang ?? "ka",
        });

        return jsonResult(formatCompactBarcodeResult(result));
      } catch (error) {
        return formatToolError(
          error,
          `Failed to look up barcode '${args.barcode}'`,
        );
      }
    },
  );
}
