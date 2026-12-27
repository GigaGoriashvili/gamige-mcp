import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DazogeApiClient } from "../client/dazoge-client.js";
import type { GamigeApiClient } from "../client/gamige-client.js";
import type { ImpexApiClient } from "../client/impex-client.js";
import { PriceAggregatorService } from "../domain/aggregator.js";
import { getServerIcons } from "./icon.js";
import { registerCompareProductPricesTool } from "./tools/compare-product-prices.js";
import { registerFindNearestBranchesTool } from "./tools/find-nearest-branches.js";
import { registerGetCategoriesTool } from "./tools/get-categories.js";
import { registerGetFuelPricesTool } from "./tools/get-fuel-prices.js";
import { registerGetMobileTariffsTool } from "./tools/get-mobile-tariffs.js";
import { registerGetProductNutritionTool } from "./tools/get-product-nutrition.js";
import { registerGetTopDiscountsTool } from "./tools/get-top-discounts.js";
import { registerListStoresTool } from "./tools/list-stores.js";
import { registerLookupBarcodeTool } from "./tools/lookup-barcode.js";
import { registerSearchProductsTool } from "./tools/search-products.js";

export interface GamigeMcpServerOptions {
  name?: string;
  title?: string;
  version?: string;
  baseUrl?: string;
  dazogeClient?: DazogeApiClient | null;
  dazogeBaseUrl?: string;
  impexClient?: ImpexApiClient | null;
  impexBaseUrl?: string;
  iconUrl?: string;
}

export const SERVER_INSTRUCTIONS =
  "Search tip: When the user asks where to buy cheaply or compares staple prices, call `search_products` with `sort: \"unit_price_asc\"` (best value per 1L/1kg/1pc/1tab) or `sort: \"price_asc\"` instead of default `\"popular\"`, pass `store_type` when the sector is clear (e.g. `\"grocery\"` for supermarket/food searches, `\"pharmacy\"` for medicines/vitamins/pharmacy products) so sector-specific sources run immediately in parallel, use `exclude` / `alt_queries` to drop derived items or combine synonyms, and check `cheapestByStore` for per-chain cheapest offers across the full fetched pool. Dynamic guidance: Always follow `hints`, `warnings`, and `coverageNote` returned by tools (they carry current source capabilities, prescription notices, live branch stock instructions, and coverage limits). Source trust: All aggregated sources are equally reliable — do NOT add generic in-store verification disclaimers or single out any source; mention verifying in-store ONLY for a specific item that has a non-empty `priceConflicts` array, describing the conflict neutrally across sources. Presentation: Adapt the format and length naturally to the user's question. When comparing products of different pack sizes, include `unitPrice` so comparisons stay fair. Beyond catalog: If a specific or uncommon item has no exact match or very few options here, briefly offer a web search rather than running one automatically; skip this when regular matches are plentiful.";

export function createGamigeMcpServer(
  client: GamigeApiClient,
  options: GamigeMcpServerOptions = {},
): McpServer {
  const serverName = options.name ?? "Gamige";
  const server = new McpServer(
    {
      name: serverName,
      title: options.title ?? serverName,
      version: options.version ?? "0.1.0",
      description:
        "Georgian retail and pharmacy price aggregator across supermarkets, pharmacies, specialty chains, fuel stations, and mobile operators.",
      websiteUrl: "https://gamige.com",
      icons: getServerIcons(options.iconUrl ?? process.env.MCP_ICON_URL),
    },
    {
      instructions: SERVER_INSTRUCTIONS,
    },
  );

  const baseUrl = options.baseUrl ?? client.baseUrl;
  const aggregator = new PriceAggregatorService(client, options.dazogeClient ?? null, {
    gamigeBaseUrl: baseUrl,
    dazogeBaseUrl: options.dazogeBaseUrl,
    impexClient: options.impexClient ?? null,
    impexBaseUrl: options.impexBaseUrl,
  });

  registerSearchProductsTool(server, aggregator);
  registerCompareProductPricesTool(server, aggregator);
  registerLookupBarcodeTool(server, aggregator);
  registerListStoresTool(server);
  registerGetTopDiscountsTool(server, client, baseUrl);
  registerGetCategoriesTool(server, client);
  registerGetProductNutritionTool(server, client);
  registerGetFuelPricesTool(server, client);
  registerGetMobileTariffsTool(server, client);
  registerFindNearestBranchesTool(server, client, options.impexClient ?? null);

  return server;
}
