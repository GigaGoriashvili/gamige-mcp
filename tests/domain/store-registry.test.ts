import { describe, expect, it } from "vitest";
import { DAZOGE_SLUG_SET } from "../../src/client/dazoge-slugs.js";
import {
  canonicalizeStoreName,
  findStoreDefinition,
  isImpexSectorSupported,
  listStores,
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
});
