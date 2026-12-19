import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { GamigeApiClient } from "../../client/gamige-client.js";
import { formatFuelPrices } from "../../domain/formatters.js";
import {
  formatToolError,
  GAMIGE_ONLY_COVERAGE_NOTE,
  GAMIGE_ONLY_TOOL_DISCLAIMER,
  jsonResult,
  READ_ONLY_ANNOTATIONS,
} from "./helpers.js";

export function registerGetFuelPricesTool(
  server: McpServer,
  client: GamigeApiClient,
): void {
  server.registerTool(
    "get_fuel_prices",
    {
      title: "Get Fuel Prices",
      description:
        `Get current fuel prices in Georgia across companies (Wissol, Lukoil, SOCAR, Portal, Gulf, Rompetrol, etc.) and fuel types, sorted by price ascending. Automatically retries briefly if the upstream feed is warming up.${GAMIGE_ONLY_TOOL_DISCLAIMER}`,
      inputSchema: {
        fuel_type: z
          .string()
          .trim()
          .optional()
          .describe(
            "Optional case-insensitive filter matching fuel type, octane grade, or original name (e.g. 'RON 95', 'პრემიუმი', 'დიზელი', 'LPG').",
          ),
        company: z
          .string()
          .trim()
          .optional()
          .describe(
            "Optional case-insensitive company filter (e.g. 'Wissol', 'Lukoil', 'SOCAR', 'Gulf', 'Portal').",
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        const response = await client.getFuelPrices();
        const formatted = formatFuelPrices(response, {
          fuelType: args.fuel_type,
          company: args.company,
        });
        return jsonResult({
          source: "gamige",
          coverageNote: GAMIGE_ONLY_COVERAGE_NOTE,
          filters: {
            fuelType: args.fuel_type ?? null,
            company: args.company ?? null,
          },
          ...formatted,
        });
      } catch (error) {
        return formatToolError(error, "Failed to fetch fuel prices");
      }
    },
  );
}
