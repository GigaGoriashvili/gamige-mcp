import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { GamigeApiClient } from "../../client/gamige-client.js";
import { formatBranches } from "../../domain/formatters.js";
import { resolveStoreQuery } from "../../domain/store-registry.js";
import {
  formatToolError,
  GAMIGE_ONLY_COVERAGE_NOTE,
  GAMIGE_ONLY_TOOL_DISCLAIMER,
  jsonResult,
  READ_ONLY_ANNOTATIONS,
} from "./helpers.js";

export function registerFindNearestBranchesTool(
  server: McpServer,
  client: GamigeApiClient,
): void {
  server.registerTool(
    "find_nearest_branches",
    {
      title: "Find Nearest Branches",
      description:
        `Find nearest store branches, fuel stations, or restaurants in Georgia by GPS coordinates (lat, lng), sorted by distance. Accepts Georgian or English chain names (e.g. 'ორი ნაბიჯი', 'კარფური', 'SPAR', 'PSP', 'Wissol').${GAMIGE_ONLY_TOOL_DISCLAIMER}`,
      inputSchema: {
        lat: z
          .number()
          .min(-90)
          .max(90)
          .describe("Latitude in decimal degrees (e.g. 41.7151 for Tbilisi)."),
        lng: z
          .number()
          .min(-180)
          .max(180)
          .describe("Longitude in decimal degrees (e.g. 44.8271 for Tbilisi)."),
        store: z
          .string()
          .trim()
          .optional()
          .describe(
            "Optional store or chain name filter (e.g. 'SPAR', 'Carrefour', 'PSP', 'Wissol').",
          ),
        kind: z
          .enum(["store", "fuel", "restaurant"])
          .optional()
          .describe(
            "Location kind: 'store' (default retail stores/pharmacies/electronics), 'fuel' (gas stations), or 'restaurant'.",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .default(10)
          .describe("Maximum number of branches to return (1-100, default 10)."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        const apiKind =
          args.kind === "fuel" || args.kind === "restaurant" ? args.kind : undefined;

        const resolvedStore = args.store ? resolveStoreQuery(args.store) : null;
        const upstreamStore = resolvedStore
          ? (resolvedStore.gamigeStore ?? resolvedStore.matched?.englishName ?? args.store)
          : undefined;

        const response = await client.getStoreBranches({
          lat: args.lat,
          lng: args.lng,
          store: upstreamStore,
          limit: args.limit,
          kind: apiKind,
        });

        const branches = formatBranches(response.branches ?? []);

        return jsonResult({
          source: "gamige",
          coverageNote: GAMIGE_ONLY_COVERAGE_NOTE,
          origin: {
            lat: args.lat,
            lng: args.lng,
          },
          filters: {
            store: args.store ?? null,
            kind: args.kind ?? "store",
            limit: args.limit,
          },
          count: branches.length,
          branches,
        });
      } catch (error) {
        return formatToolError(error, "Failed to find nearest branches");
      }
    },
  );
}
