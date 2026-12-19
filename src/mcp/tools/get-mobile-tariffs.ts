import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { GamigeApiClient } from "../../client/gamige-client.js";
import { formatMobileTariffs } from "../../domain/formatters.js";
import {
  formatToolError,
  GAMIGE_ONLY_COVERAGE_NOTE,
  GAMIGE_ONLY_TOOL_DISCLAIMER,
  jsonResult,
  READ_ONLY_ANNOTATIONS,
} from "./helpers.js";

export function registerGetMobileTariffsTool(
  server: McpServer,
  client: GamigeApiClient,
): void {
  server.registerTool(
    "get_mobile_tariffs",
    {
      title: "Get Mobile Operator Tariffs",
      description:
        `Get Georgian mobile operator (Magti, Silknet, Cellfie) packages and tariff comparisons with optional filtering by operator, category, validity period, or max price.${GAMIGE_ONLY_TOOL_DISCLAIMER}`,
      inputSchema: {
        operator: z
          .string()
          .trim()
          .optional()
          .describe("Optional operator filter (e.g. 'Magti', 'Silknet', 'Cellfie')."),
        category: z
          .string()
          .trim()
          .optional()
          .describe(
            "Optional case-insensitive category/title filter (e.g. 'ინტერნეტი', 'ულიმიტო').",
          ),
        validity_days: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Optional exact package validity in days (e.g. 1, 7, 30)."),
        max_price: z
          .number()
          .positive()
          .optional()
          .describe("Optional maximum package price in GEL."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        const response = await client.getMobileOperators();
        const formatted = formatMobileTariffs(response, {
          operator: args.operator,
          category: args.category,
          validityDays: args.validity_days,
          maxPrice: args.max_price,
        });
        return jsonResult({
          source: "gamige",
          coverageNote: GAMIGE_ONLY_COVERAGE_NOTE,
          filters: {
            operator: args.operator ?? null,
            category: args.category ?? null,
            validityDays: args.validity_days ?? null,
            maxPrice: args.max_price ?? null,
          },
          ...formatted,
        });
      } catch (error) {
        return formatToolError(error, "Failed to fetch mobile tariffs");
      }
    },
  );
}
