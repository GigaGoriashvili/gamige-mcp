import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DazogeApiClient } from "../client/dazoge-client.js";
import type { GamigeApiClient } from "../client/gamige-client.js";
import { PriceAggregatorService } from "../domain/aggregator.js";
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
  version?: string;
  baseUrl?: string;
  dazogeClient?: DazogeApiClient | null;
  dazogeBaseUrl?: string;
}

export function createGamigeMcpServer(
  client: GamigeApiClient,
  options: GamigeMcpServerOptions = {},
): McpServer {
  const server = new McpServer({
    name: options.name ?? "Gamige",
    version: options.version ?? "0.1.0",
  });

  const baseUrl = options.baseUrl ?? client.baseUrl;
  const aggregator = new PriceAggregatorService(client, options.dazogeClient ?? null, {
    gamigeBaseUrl: baseUrl,
    dazogeBaseUrl: options.dazogeBaseUrl,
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
  registerFindNearestBranchesTool(server, client);

  return server;
}
