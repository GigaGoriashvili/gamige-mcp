import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { GamigeApiClient } from "../../client/gamige-client.js";
import type { ImpexApiClient } from "../../client/impex-client.js";
import {
  IMPEX_CANONICAL_STORE,
  makeImpexCompositeId,
  parseCompositeProductId,
} from "../../client/impex-types.js";
import { formatBranches, formatImpexBranches } from "../../domain/formatters.js";
import { resolveStoreQuery, type DataSource } from "../../domain/store-registry.js";
import type { FormattedBranch } from "../../domain/types.js";
import {
  errorResult,
  formatToolError,
  GAMIGE_ONLY_COVERAGE_NOTE,
  GAMIGE_ONLY_TOOL_DISCLAIMER,
  jsonResult,
  READ_ONLY_ANNOTATIONS,
} from "./helpers.js";

const MERGED_BRANCHES_COVERAGE_NOTE =
  "Store branches are aggregated from gamige.com and myimpex.ge ('იმპექსი' pharmacy); dazoge.info-only chains without gamige.com branch listings are not included.";

const IMPEX_BRANCHES_COVERAGE_NOTE =
  "Branch locations for 'იმპექსი' are sourced from myimpex.ge (all active Impex pharmacy branches across Georgia).";

const IMPEX_STOCK_COVERAGE_NOTE =
  "Live per-branch stock data is sourced from myimpex.ge ('იმპექსი' pharmacy).";

function extractErrorMessage(reason: unknown): string {
  if (reason instanceof Error) {
    return reason.message.replace(/\s+/g, " ").trim().slice(0, 200);
  }
  return String(reason).slice(0, 200);
}

export function registerFindNearestBranchesTool(
  server: McpServer,
  client: GamigeApiClient,
  impexClient: ImpexApiClient | null = null,
  options: { now?: () => number } = {},
): void {
  const description =
    impexClient !== null
      ? "Find nearest store branches, pharmacies, fuel stations, or restaurants in Georgia by GPS coordinates (lat, lng), sorted by distance. Aggregates gamige.com and myimpex.ge ('იმპექსი' pharmacy branches across Georgia with officeHours, phone, and live isOpenNow status). Accepts Georgian or English chain names (e.g. 'ორი ნაბიჯი', 'კარფური', 'SPAR', 'PSP', 'იმპექსი', 'Impex', 'Wissol'). Pass `product_id` (e.g. 'impex:444966') to find the nearest Impex pharmacy branches that currently have that medicine in stock. Coverage note: `fuel`/`restaurant` locations and non-Impex chains come from gamige.com; dazoge.info-only chains without gamige.com branch listings are not included."
      : `Find nearest store branches, fuel stations, or restaurants in Georgia by GPS coordinates (lat, lng), sorted by distance. Accepts Georgian or English chain names (e.g. 'ორი ნაბიჯი', 'კარფური', 'SPAR', 'PSP', 'Wissol').${GAMIGE_ONLY_TOOL_DISCLAIMER}`;

  server.registerTool(
    "find_nearest_branches",
    {
      title: "Find Nearest Branches",
      description,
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
            "Optional store or chain name filter (e.g. 'SPAR', 'Carrefour', 'PSP', 'იმპექსი', 'Impex', 'Wissol').",
          ),
        kind: z
          .enum(["store", "fuel", "restaurant"])
          .optional()
          .describe(
            "Location kind: 'store' (default retail stores/pharmacies/electronics), 'fuel' (gas stations), or 'restaurant'.",
          ),
        product_id: z
          .string()
          .trim()
          .optional()
          .describe(
            "Optional Impex product ID (e.g. 'impex:444966', or a numeric ID when store='იმპექსი') to return only Impex pharmacy branches where the product is currently in stock.",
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
        const origin = { lat: args.lat, lng: args.lng };
        const productId = args.product_id?.trim() || undefined;
        const resolvedStore = args.store ? resolveStoreQuery(args.store) : null;
        const isImpexStore = resolvedStore?.canonicalName === IMPEX_CANONICAL_STORE;
        const effectiveKind = args.kind ?? "store";
        const nowMs = (options.now ?? (() => Date.now()))();

        // Route 1: Live per-branch stock lookup by product_id
        if (productId !== undefined) {
          const parsed = parseCompositeProductId(productId);
          const isAcceptableImpexId =
            parsed.source === "impex" ||
            (isImpexStore && parsed.source === "gamige" && /^\d+$/.test(parsed.rawId));

          if (!isAcceptableImpexId) {
            return errorResult(
              `Live per-branch stock lookup is currently available only for Impex ('impex:<id>') products. Received '${productId}'. Search with store: 'იმპექსი' in search_products to obtain an 'impex:' product ID, or omit 'product_id' to find nearest branches regardless of stock.`,
            );
          }

          if (!impexClient) {
            return errorResult(
              `Live per-branch stock lookup for '${productId}' requires myimpex.ge, which is currently disabled.`,
            );
          }

          if (!/^\d+$/.test(parsed.rawId)) {
            return errorResult(
              `Invalid Impex product_id '${productId}'. Expected a numeric ID such as 'impex:444966'.`,
            );
          }

          if (args.store && !isImpexStore) {
            return errorResult(
              `Cannot filter Impex product stock by non-Impex store '${args.store}'. Omit 'store' or pass store: 'იმპექსი'.`,
            );
          }

          if (effectiveKind !== "store") {
            return errorResult(
              `Impex product stock lookup supports kind: 'store' only (received '${effectiveKind}').`,
            );
          }

          const rawStockBranches = await impexClient.getProductInStockBranches(parsed.rawId);
          const allFormatted = formatImpexBranches(rawStockBranches, origin, {
            inStock: true,
            nowMs,
          });
          const branches = allFormatted.slice(0, args.limit);
          const compositeId = makeImpexCompositeId(parsed.rawId);

          return jsonResult({
            source: "impex",
            sources: ["impex"],
            sourceStatus: { gamige: "skipped", impex: "ok" },
            coverageNote: IMPEX_STOCK_COVERAGE_NOTE,
            origin,
            filters: {
              store: args.store ?? IMPEX_CANONICAL_STORE,
              kind: "store",
              productId: compositeId,
              limit: args.limit,
            },
            totalInStockBranches: allFormatted.length,
            count: branches.length,
            branches,
            ...(branches.length === 0
              ? {
                  note: `No active Impex pharmacy branches currently report '${compositeId}' in stock (the product may be out of stock or the ID may not exist on myimpex.ge).`,
                }
              : {}),
          });
        }

        // Route 2: Impex-only store filter
        if (isImpexStore) {
          if (!impexClient) {
            return errorResult(
              "Branch lookup for 'იმპექსი' requires myimpex.ge, which is currently disabled.",
            );
          }

          if (effectiveKind !== "store") {
            return jsonResult({
              source: "impex",
              sources: ["impex"],
              sourceStatus: { gamige: "skipped", impex: "skipped" },
              coverageNote: IMPEX_BRANCHES_COVERAGE_NOTE,
              origin,
              filters: {
                store: args.store ?? null,
                kind: effectiveKind,
                limit: args.limit,
              },
              count: 0,
              branches: [],
              note: "Impex ('იმპექსი') operates pharmacy ('store') branches only; no fuel or restaurant locations exist for this chain.",
            });
          }

          const rawBranches = await impexClient.getAllBranches();
          const branches = formatImpexBranches(rawBranches, origin, {
            limit: args.limit,
            nowMs,
          });

          return jsonResult({
            source: "impex",
            sources: ["impex"],
            sourceStatus: { gamige: "skipped", impex: "ok" },
            coverageNote: IMPEX_BRANCHES_COVERAGE_NOTE,
            origin,
            filters: {
              store: args.store ?? null,
              kind: "store",
              limit: args.limit,
            },
            count: branches.length,
            branches,
          });
        }

        // Route 3: gamige.com only (fuel/restaurant, non-Impex store filter, or Impex disabled)
        if (effectiveKind !== "store" || args.store || !impexClient) {
          const apiKind =
            args.kind === "fuel" || args.kind === "restaurant" ? args.kind : undefined;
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
            sources: ["gamige"],
            ...(impexClient !== null
              ? { sourceStatus: { gamige: "ok", impex: "skipped" } }
              : {}),
            coverageNote: GAMIGE_ONLY_COVERAGE_NOTE,
            origin,
            filters: {
              store: args.store ?? null,
              kind: effectiveKind,
              limit: args.limit,
            },
            count: branches.length,
            branches,
          });
        }

        // Route 4: Merged gamige.com + myimpex.ge for general retail/pharmacy search
        const [gamigeSettled, impexSettled] = await Promise.allSettled([
          client.getStoreBranches({
            lat: args.lat,
            lng: args.lng,
            limit: args.limit,
          }),
          impexClient.getAllBranches(),
        ]);

        const warnings: string[] = [];
        const sourceStatus: { gamige: "ok" | "error"; impex: "ok" | "error" } = {
          gamige: "ok",
          impex: "ok",
        };
        let gamigeBranches: FormattedBranch[] = [];
        let impexBranches: FormattedBranch[] = [];

        if (gamigeSettled.status === "fulfilled") {
          gamigeBranches = formatBranches(gamigeSettled.value.branches ?? []).slice(
            0,
            args.limit,
          );
        } else {
          sourceStatus.gamige = "error";
          warnings.push(
            `gamige.com branches lookup failed: ${extractErrorMessage(gamigeSettled.reason)}`,
          );
        }

        if (impexSettled.status === "fulfilled") {
          impexBranches = formatImpexBranches(impexSettled.value, origin, {
            limit: args.limit,
            nowMs,
          });
        } else {
          sourceStatus.impex = "error";
          warnings.push(
            `myimpex.ge branches lookup failed: ${extractErrorMessage(impexSettled.reason)}`,
          );
        }

        if (sourceStatus.gamige === "error" && sourceStatus.impex === "error") {
          return formatToolError(
            gamigeSettled.status === "rejected"
              ? gamigeSettled.reason
              : new Error("Both branch upstreams failed"),
            "Failed to find nearest branches",
          );
        }

        const activeSources: DataSource[] = [];
        if (sourceStatus.gamige === "ok") activeSources.push("gamige");
        if (sourceStatus.impex === "ok") activeSources.push("impex");

        const branches = [...gamigeBranches, ...impexBranches]
          .sort(
            (a, b) =>
              a.distanceKm - b.distanceKm ||
              a.store.localeCompare(b.store, "ka") ||
              a.name.localeCompare(b.name, "ka"),
          )
          .slice(0, args.limit);

        return jsonResult({
          sources: activeSources,
          sourceStatus,
          coverageNote: MERGED_BRANCHES_COVERAGE_NOTE,
          origin,
          filters: {
            store: null,
            kind: "store",
            limit: args.limit,
          },
          count: branches.length,
          branches,
          ...(warnings.length > 0 ? { warnings } : {}),
        });
      } catch (error) {
        return formatToolError(error, "Failed to find nearest branches");
      }
    },
  );
}
