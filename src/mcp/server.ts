import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { GamigeApiClient } from "../client/gamige-client.js";
import { registerCompareProductPricesTool } from "./tools/compare-product-prices.js";
import { registerFindNearestBranchesTool } from "./tools/find-nearest-branches.js";
import { registerGetCategoriesTool } from "./tools/get-categories.js";
import { registerGetFuelPricesTool } from "./tools/get-fuel-prices.js";
import { registerGetMobileTariffsTool } from "./tools/get-mobile-tariffs.js";
import { registerGetProductNutritionTool } from "./tools/get-product-nutrition.js";
import { registerGetTopDiscountsTool } from "./tools/get-top-discounts.js";
import { registerLookupBarcodeTool } from "./tools/lookup-barcode.js";
import { registerSearchProductsTool } from "./tools/search-products.js";

export interface GamigeMcpServerOptions {
  name?: string;
  version?: string;
  baseUrl?: string;
}

export function createGamigeMcpServer(
  client: GamigeApiClient,
  options: GamigeMcpServerOptions = {},
): McpServer {
  const server = new McpServer({
    name: options.name ?? "gamige-mcp",
    version: options.version ?? "0.1.0",
  });

  const baseUrl = options.baseUrl ?? client.baseUrl;

  registerSearchProductsTool(server, client, baseUrl);
  registerCompareProductPricesTool(server, client, baseUrl);
  registerLookupBarcodeTool(server, client, baseUrl);
  registerGetTopDiscountsTool(server, client, baseUrl);
  registerGetCategoriesTool(server, client);
  registerGetProductNutritionTool(server, client);
  registerGetFuelPricesTool(server, client);
  registerGetMobileTariffsTool(server, client);
  registerFindNearestBranchesTool(server, client);

  return server;
}
