import { describe, expect, it } from "vitest";
import { DAZOGE_SLUG_SET } from "../../src/client/dazoge-slugs.js";
import {
  canonicalizeStoreName,
  findStoreDefinition,
  getAvailableDataSources,
  getAvailableStoreSectors,
  isImpexSectorSupported,
  listStores,
  normalizeSectorFilter,
  normalizeSourceFilter,
  resolveStoreQuery,
  STORE_REGISTRY,
} from "../../src/domain/store-registry.js";

describe("store-registry", () => {
  it("contains all 25 dazoge.info stores plus VAKE BY SPAR and Impex (27 total: grocery 20, pharmacy 5, alcohol 2)", () => {
    expect(STORE_REGISTRY).toHaveLength(27);
    expect(listStores({ sector: "grocery" }).count).toBe(20);
    expect(listStores({ sector: "pharmacy" }).count).toBe(5);
    expect(listStores({ sector: "alcohol" }).count).toBe(2);
    expect(listStores({ source: "dazoge" }).count).toBe(25);
    expect(listStores({ source: "gamige" }).count).toBe(14);
    expect(listStores({ source: "impex" }).count).toBe(1);
    expect(DAZOGE_SLUG_SET.size).toBe(25);

    const all = listStores();
    expect(all.availableSectors).toEqual(["grocery", "pharmacy", "alcohol"]);
    expect(all.availableSources).toEqual(["gamige", "dazoge", "impex"]);
    expect(getAvailableStoreSectors()).toEqual(["grocery", "pharmacy", "alcohol"]);
    expect(getAvailableDataSources()).toEqual(["gamige", "dazoge", "impex"]);
    expect(all.hints).toBeUndefined();
  });

  it("canonicalizes Georgian, English, and slug variants to Georgian names", () => {
    expect(canonicalizeStoreName("2 Nabiji")).toBe("ორი ნაბიჯი");
    expect(canonicalizeStoreName("ori_nabiji")).toBe("ორი ნაბიჯი");
    expect(canonicalizeStoreName("Ori Nabiji")).toBe("ორი ნაბიჯი");
    expect(canonicalizeStoreName("ორი ნაბიჯი")).toBe("ორი ნაბიჯი");
    expect(canonicalizeStoreName("Carrefour")).toBe("კარფური");
    expect(canonicalizeStoreName("sufta_saxli")).toBe("სუფთა სახლი");
    expect(canonicalizeStoreName("Sufta Sakhli")).toBe("სუფთა სახლი");
    expect(canonicalizeStoreName("PSP")).toBe("პსპ");
    expect(canonicalizeStoreName("8000vintages")).toBe("8000 მოსავალი");
    expect(canonicalizeStoreName("GPC")).toBe("ჯპს");
    expect(canonicalizeStoreName("ჯიპისი")).toBe("ჯპს");
    expect(canonicalizeStoreName("ვაკე სპარი")).toBe("VAKE BY SPAR");
    expect(canonicalizeStoreName("VAKE BY SPAR")).toBe("VAKE BY SPAR");
    expect(canonicalizeStoreName("SPAR")).toBe("სპარი");
    expect(canonicalizeStoreName("impex")).toBe("იმპექსი");
    expect(canonicalizeStoreName("myimpex")).toBe("იმპექსი");
    expect(canonicalizeStoreName("myimpex.ge")).toBe("იმპექსი");
    expect(canonicalizeStoreName("იმპექსფარმი")).toBe("იმპექსი");
    // Unknown stores remain unchanged
    expect(canonicalizeStoreName("Kontakt")).toBe("Kontakt");
    expect(canonicalizeStoreName("EE")).toBe("EE");
  });

  it("routes shared, dazoge-only, impex-only, and unknown (gamige-only) store filters accurately", () => {
    const shared = resolveStoreQuery("ორი ნაბიჯი");
    expect(shared.gamigeStore).toBe("2 Nabiji");
    expect(shared.dazogeSlug).toBe("ori_nabiji");
    expect(shared.sources).toEqual(["gamige", "dazoge"]);

    const dazogeOnly = resolveStoreQuery("სუფთა სახლი");
    expect(dazogeOnly.gamigeStore).toBeNull();
    expect(dazogeOnly.dazogeSlug).toBe("sufta_saxli");
    expect(dazogeOnly.sources).toEqual(["dazoge"]);

    const vakeBySpar = resolveStoreQuery("VAKE BY SPAR");
    expect(vakeBySpar.matched?.canonicalName).toBe("VAKE BY SPAR");
    expect(vakeBySpar.canonicalName).toBe("VAKE BY SPAR");
    expect(vakeBySpar.gamigeStore).toBe("VAKE BY SPAR");
    expect(vakeBySpar.dazogeSlug).toBeNull();
    expect(vakeBySpar.sources).toEqual(["gamige"]);

    const impex = resolveStoreQuery("impex");
    expect(impex.canonicalName).toBe("იმპექსი");
    expect(impex.gamigeStore).toBeNull();
    expect(impex.dazogeSlug).toBeNull();
    expect(impex.sources).toEqual(["impex"]);

    const gamigeOnly = resolveStoreQuery("Kontakt");
    expect(gamigeOnly.matched).toBeNull();
    expect(gamigeOnly.gamigeStore).toBe("Kontakt");
    expect(gamigeOnly.dazogeSlug).toBeNull();
    expect(gamigeOnly.sources).toEqual(["gamige"]);

    expect(findStoreDefinition("alcorium")?.canonicalName).toBe("ალკორიუმი");
    expect(isImpexSectorSupported("pharmacy")).toBe(true);
    expect(isImpexSectorSupported("grocery")).toBe(false);
    expect(isImpexSectorSupported(undefined)).toBe(false);
  });

  it("normalizes sector and source aliases and emits hints only for unenumerated or unknown filters", () => {
    expect(normalizeSectorFilter("Pharmacies")).toBe("pharmacy");
    expect(normalizeSectorFilter("  Groceries ")).toBe("grocery");
    expect(normalizeSectorFilter("Supermarkets")).toBe("grocery");
    expect(normalizeSectorFilter("drugstore")).toBe("pharmacy");
    expect(normalizeSectorFilter("liquor")).toBe("alcohol");
    expect(normalizeSectorFilter("drinks")).toBe("drinks");
    expect(normalizeSectorFilter("   ")).toBeNull();

    expect(normalizeSourceFilter("https://www.myimpex.ge/products")).toBe("impex");
    expect(normalizeSourceFilter("gamige.com")).toBe("gamige");
    expect(normalizeSourceFilter("dazoge.info")).toBe("dazoge");
    expect(normalizeSourceFilter("იმპექსი")).toBe("impex");
    expect(normalizeSourceFilter("   ")).toBeNull();

    const pharmacyAlias = listStores({ sector: "Pharmacies" });
    expect(pharmacyAlias.filters.sector).toBe("pharmacy");
    expect(pharmacyAlias.count).toBe(5);
    expect(pharmacyAlias.hints).toBeUndefined();

    const groceryAlias = listStores({ sector: "Groceries", source: "gamige.com" });
    expect(groceryAlias.filters).toEqual({ sector: "grocery", source: "gamige" });
    expect(groceryAlias.count).toBe(10);
    expect(groceryAlias.hints).toBeUndefined();

    const dazogeAlias = listStores({ source: "dazoge.info" });
    expect(dazogeAlias.filters.source).toBe("dazoge");
    expect(dazogeAlias.count).toBe(25);

    const impexAlias = listStores({ source: "myimpex.ge" });
    expect(impexAlias.filters.source).toBe("impex");
    expect(impexAlias.count).toBe(1);

    const emptyWhitespace = listStores({ sector: "  ", source: "" });
    expect(emptyWhitespace.count).toBe(27);
    expect(emptyWhitespace.hints).toBeUndefined();

    const electronics = listStores({ sector: "electronics" });
    expect(electronics.count).toBe(0);
    expect(electronics.hints).toEqual([
      "Sector 'electronics' is covered via search_products(store_type: 'electronics') without an enumerated chain registry.",
    ]);

    const unknownSector = listStores({ sector: "spaceships" });
    expect(unknownSector.count).toBe(0);
    expect(unknownSector.hints?.[0]).toContain("Unknown sector 'spaceships'");
    expect(unknownSector.hints?.[0]).toContain("grocery, pharmacy, alcohol");

    const unknownSource = listStores({ source: "unknown" });
    expect(unknownSource.count).toBe(0);
    expect(unknownSource.hints).toEqual([
      "Unknown source 'unknown'. Available sources: gamige, dazoge, impex.",
    ]);

    // Valid sector + valid source with empty intersection -> no hints
    const emptyValid = listStores({ sector: "grocery", source: "impex" });
    expect(emptyValid.count).toBe(0);
    expect(emptyValid.hints).toBeUndefined();
  });
});
