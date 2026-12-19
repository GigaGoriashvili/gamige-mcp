import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { GamigeApiClient } from "../../client/gamige-client.js";
import {
  errorResult,
  GAMIGE_ONLY_COVERAGE_NOTE,
  GAMIGE_ONLY_TOOL_DISCLAIMER,
  jsonResult,
  READ_ONLY_ANNOTATIONS,
} from "./helpers.js";

export function registerGetProductNutritionTool(
  server: McpServer,
  client: GamigeApiClient,
): void {
  server.registerTool(
    "get_product_nutrition",
    {
      title: "Get Product Nutrition & Analysis",
      description:
        `Get nutrition facts (calories, sugar, fat, salt, protein, carbs, fiber, saturated fat), ingredients, allergens, Nutri-Score, NOVA group, Yuka/health scores, and analysis for a product by barcode and/or name. If barcode analysis is unavailable and name is provided, automatically falls back to name-based analysis. Gracefully returns null fields if data is unavailable.${GAMIGE_ONLY_TOOL_DISCLAIMER}`,
      inputSchema: {
        barcode: z
          .string()
          .trim()
          .optional()
          .describe("Product barcode (EAN/UPC). Tried first when provided."),
        name: z
          .string()
          .trim()
          .optional()
          .describe(
            "Product name. Used directly when barcode is omitted, or as fallback when barcode analysis is not found.",
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      const barcode = args.barcode?.trim() || undefined;
      const name = args.name?.trim() || undefined;

      if (!barcode && !name) {
        return errorResult("Provide at least one of 'barcode' or 'name'.");
      }

      if (barcode) {
        const byBarcode = await client.getProductAnalysis(barcode);
        if (byBarcode.found || !name) {
          return jsonResult({
            sourcePlatform: "gamige",
            coverageNote: GAMIGE_ONLY_COVERAGE_NOTE,
            ...byBarcode,
          });
        }

        const byName = await client.getAnalysisByName(name);
        if (byName.found) {
          return jsonResult({
            sourcePlatform: "gamige",
            coverageNote: GAMIGE_ONLY_COVERAGE_NOTE,
            ...byName,
            barcode: byName.barcode ?? barcode,
          });
        }

        return jsonResult({
          sourcePlatform: "gamige",
          coverageNote: GAMIGE_ONLY_COVERAGE_NOTE,
          ...byBarcode,
          name: byBarcode.name ?? name,
        });
      }

      const byName = await client.getAnalysisByName(name!);
      return jsonResult({
        sourcePlatform: "gamige",
        coverageNote: GAMIGE_ONLY_COVERAGE_NOTE,
        ...byName,
      });
    },
  );
}
