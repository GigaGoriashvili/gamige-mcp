import type { Icon } from "@modelcontextprotocol/sdk/types.js";

/**
 * Mirrors public/icon.svg as an inline constant so serverless bundles never
 * depend on filesystem tracing to serve the MCP server icon.
 */
export const GAMIGE_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="none" role="img" aria-label="Gamige"><defs><linearGradient id="gamige-bg" x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#10B981"/><stop offset="55%" stop-color="#0D9488"/><stop offset="100%" stop-color="#0F766E"/></linearGradient></defs><rect x="2" y="2" width="60" height="60" rx="16" fill="url(#gamige-bg)"/><rect x="3" y="3" width="58" height="58" rx="15" stroke="#FFFFFF" stroke-opacity="0.2" stroke-width="1.5"/><g stroke="#FFFFFF" stroke-linecap="round" stroke-linejoin="round"><path d="M 43 27.5 A 13.5 13.5 0 1 0 32 48.5" stroke-width="5"/><path d="M 18 48.5 H 46" stroke-width="5"/><path d="M 28 15 V 29.5" stroke-width="4.2"/><path d="M 36 15 V 29.5" stroke-width="4.2"/></g></svg>`;

export const GAMIGE_ICON_DATA_URI = `data:image/svg+xml;base64,${Buffer.from(
  GAMIGE_ICON_SVG,
  "utf8",
).toString("base64")}`;

function resolvePublicBaseUrl(): string {
  const vercelProd = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (vercelProd) {
    return vercelProd.startsWith("http")
      ? vercelProd.replace(/\/+$/, "")
      : `https://${vercelProd.replace(/\/+$/, "")}`;
  }
  return "https://gamige-mcp.vercel.app";
}

export function getServerIcons(customIconUrl?: string): Icon[] {
  const icons: Icon[] = [];
  const trimmedCustom = customIconUrl?.trim();
  if (trimmedCustom) {
    icons.push({
      src: trimmedCustom,
      mimeType: trimmedCustom.toLowerCase().endsWith(".png")
        ? "image/png"
        : "image/svg+xml",
      sizes: ["any"],
    });
  }

  const publicBase = resolvePublicBaseUrl();
  // Prefer absolute HTTPS raster PNG URLs first — some MCP web clients
  // block data: URIs or skip SVG icons in connector lists.
  icons.push(
    {
      src: `${publicBase}/icon.png`,
      mimeType: "image/png",
      sizes: ["128x128"],
    },
    {
      src: `${publicBase}/icon-64.png`,
      mimeType: "image/png",
      sizes: ["64x64"],
    },
    {
      src: `${publicBase}/icon.svg`,
      mimeType: "image/svg+xml",
      sizes: ["any"],
    },
    {
      src: GAMIGE_ICON_DATA_URI,
      mimeType: "image/svg+xml",
      sizes: ["any"],
    },
  );
  return icons;
}
