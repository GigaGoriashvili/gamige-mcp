import { describe, expect, it } from "vitest";
import {
  canonicalizeStoreName,
  findStoreDefinition,
  listStores,
  resolveStoreQuery,
  STORE_REGISTRY,
} from "../../src/domain/store-registry.js";

describe("store-registry", () => {
  it("contains all 25 dazoge.info stores across grocery (19), pharmacy (4), and alcohol (2)", () => {
    expect(STORE_REGISTRY).toHaveLength(25);
    expect(listStores({ sector: "grocery" }).count).toBe(19);
    expect(listStores({ sector: "pharmacy" }).count).toBe(4);
    expect(listStores({ sector: "alcohol" }).count).toBe(2);
    expect(listStores({ source: "dazoge" }).count).toBe(25);
    expect(listStores({ source: "gamige" }).count).toBe(13);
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
    // Unknown stores remain unchanged
    expect(canonicalizeStoreName("Kontakt")).toBe("Kontakt");
    expect(canonicalizeStoreName("EE")).toBe("EE");
  });

  it("routes shared, dazoge-only, and unknown (gamige-only) store filters accurately", () => {
    const shared = resolveStoreQuery("ორი ნაბიჯი");
    expect(shared.gamigeStore).toBe("2 Nabiji");
    expect(shared.dazogeSlug).toBe("ori_nabiji");
    expect(shared.sources).toEqual(["gamige", "dazoge"]);

    const dazogeOnly = resolveStoreQuery("სუფთა სახლი");
    expect(dazogeOnly.gamigeStore).toBeNull();
    expect(dazogeOnly.dazogeSlug).toBe("sufta_saxli");
    expect(dazogeOnly.sources).toEqual(["dazoge"]);

    const gamigeOnly = resolveStoreQuery("Kontakt");
    expect(gamigeOnly.matched).toBeNull();
    expect(gamigeOnly.gamigeStore).toBe("Kontakt");
    expect(gamigeOnly.dazogeSlug).toBeNull();
    expect(gamigeOnly.sources).toEqual(["gamige"]);

    expect(findStoreDefinition("alcorium")?.canonicalName).toBe("ალკორიუმი");
  });
});
