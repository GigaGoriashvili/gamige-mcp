import { STORE_REGISTRY } from "../domain/store-registry.js";

export const DAZOGE_SLUG_SET: ReadonlySet<string> = new Set(
  STORE_REGISTRY.map((s) => s.dazogeSlug?.toLowerCase()).filter(
    (slug): slug is string => Boolean(slug),
  ),
);
