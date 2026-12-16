import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { GamigeApiClient } from "../../client/gamige-client.js";
import { formatCompareResult, formatProduct } from "../../domain/formatters.js";
import type {
  FormattedCompareResult,
  NormalizedNutritionAnalysis,
} from "../../domain/types.js";
import {
  formatToolError,
  jsonResult,
  LANG_SCHEMA,
  READ_ONLY_ANNOTATIONS,
} from "./helpers.js";

export function registerLookupBarcodeTool(
  server: McpServer,
  client: GamigeApiClient,
  baseUrl: string,
): void {
  server.registerTool(
    "lookup_barcode",
    {
      title: "Lookup Product by Barcode",
      description:
        "Look up a product by its EAN/UPC barcode on gamige.com and compare its prices across stores (with direct store links when available). Optionally includes nutrition, ingredients, and health scores.",
      inputSchema: {
        barcode: z
          .string()
          .trim()
          .min(1)
          .describe("Product barcode (EAN/UPC, e.g. '8004123002752')."),
        include_nutrition: z
          .boolean()
          .default(false)
          .describe("If true, also fetches nutrition facts, ingredients, and scores."),
        lang: LANG_SCHEMA.optional(),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        const lang = args.lang ?? "ka";
        const lookup = await client.lookupBarcode(args.barcode);

        if (!lookup.product) {
          return jsonResult({
            found: false,
            barcode: args.barcode,
            product: null,
            comparison: null,
            nutrition: null,
          });
        }

        const product = lookup.product;
        const formattedProduct = formatProduct(product, baseUrl);

        let comparison: FormattedCompareResult | null = null;
        try {
          const [compare, urls] = await Promise.all([
            client.compareProduct(product.id, lang),
            client.getProductUrlsSafe(product.id),
          ]);
          comparison = formatCompareResult(compare, urls, baseUrl);
        } catch {
          comparison = null;
        }

        let nutrition: NormalizedNutritionAnalysis | null = null;
        if (args.include_nutrition) {
          nutrition = await client.getProductAnalysis(args.barcode);
          if (!nutrition.found && product.name.trim() !== "") {
            const byName = await client.getAnalysisByName(product.name);
            if (byName.found) {
              nutrition = byName;
            }
          }
        }

        return jsonResult({
          found: true,
          barcode: args.barcode,
          currency: "GEL",
          product: formattedProduct,
          comparison,
          nutrition,
        });
      } catch (error) {
        return formatToolError(
          error,
          `Failed to look up barcode '${args.barcode}'`,
        );
      }
    },
  );
}
