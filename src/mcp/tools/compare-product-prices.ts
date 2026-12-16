import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { GamigeApiClient } from "../../client/gamige-client.js";
import { formatCompareResult } from "../../domain/formatters.js";
import {
  formatToolError,
  jsonResult,
  LANG_SCHEMA,
  READ_ONLY_ANNOTATIONS,
} from "./helpers.js";

export function registerCompareProductPricesTool(
  server: McpServer,
  client: GamigeApiClient,
  baseUrl: string,
): void {
  server.registerTool(
    "compare_product_prices",
    {
      title: "Compare Product Prices",
      description:
        "Compare a product's prices across all available stores on gamige.com using its product ID (obtained from search_products, lookup_barcode, or get_top_discounts). Combines store-by-store prices, price deltas, old prices/discounts, stock status, and direct store product URLs.",
      inputSchema: {
        product_id: z
          .string()
          .trim()
          .min(1)
          .describe("Gamige product ID (e.g. '7541' or '11338644')."),
        lang: LANG_SCHEMA.optional(),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        const lang = args.lang ?? "ka";
        const [compare, urls] = await Promise.all([
          client.compareProduct(args.product_id, lang),
          client.getProductUrlsSafe(args.product_id),
        ]);

        const formatted = formatCompareResult(compare, urls, baseUrl);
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
