import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { PriceAggregatorService } from "../../domain/aggregator.js";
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
        "Look up a product by its EAN/UPC barcode across both gamige.com and dazoge.info and merge cross-store prices (with canonical Georgian store names, pre-computed standardized `unitPrice`, and direct store links when available). Both gamige.com and dazoge.info are equally reliable sources — do NOT add generic in-store verification disclaimers or blame dazoge.info. Mention verifying in-store ONLY when `priceConflicts` is non-empty, noting neutrally that sources report differing active prices for that store. Optionally includes nutrition facts, ingredients, and health scores (nutrition analysis comes from gamige.com only). Optional formatting suggestion (soft guideline, adapt freely): lead with a concise readable summary, then a compact Markdown table including `unitPrice.label` when available.",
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
            "If true, also fetches nutrition facts, ingredients, and health scores (sourced from gamige.com only).",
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

        const payload: Record<string, unknown> = {
          found: result.found,
          barcode: result.barcode,
          currency: result.currency,
          sources: result.sources,
          sourceStatus: result.sourceStatus,
          product: result.product,
          comparison: result.comparison,
          nutrition: result.nutrition,
        };
        if (result.warnings.length > 0) {
          payload.warnings = result.warnings;
        }

        return jsonResult(payload);
      } catch (error) {
        return formatToolError(
          error,
          `Failed to look up barcode '${args.barcode}'`,
        );
      }
    },
  );
}
