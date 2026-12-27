import { describe, expect, it } from "vitest";
import {
  DazogeProductResponseSchema,
  DazogeSearchResponseSchema,
  GamigeBarcodeResponseSchema,
  GamigeBranchesResponseSchema,
  GamigeCategoryCountsResponseSchema,
  GamigeCompareResponseSchema,
  GamigeFuelResponseSchema,
  GamigeMobileOperatorsResponseSchema,
  GamigeProductUrlsResponseSchema,
  GamigeSearchResponseSchema,
  GamigeTopSavingsResponseSchema,
  hasSuspiciousDazogeFloatPrices,
  ImpexBranchesResponseSchema,
  ImpexProductDetailSchema,
  ImpexSearchResponseSchema,
  validateUpstreamSchema,
} from "../../src/monitoring/schemas.js";

describe("upstream schemas", () => {
  it("accepts valid dazoge and gamige payloads including extra unknown fields", () => {
    expect(
      validateUpstreamSchema(DazogeSearchResponseSchema, {
        q: "რძე",
        extraField: true,
        items: [
          {
            name: "სანტე რძე",
            price: 539,
            href: "/product/1/sante",
            store: { name: "გვირილა", logo_url: "https://x" },
            newField: 123,
          },
        ],
      }),
    ).toEqual({ ok: true });

    expect(
      validateUpstreamSchema(DazogeProductResponseSchema, {
        name: "სანტე",
        href: "/product/1/sante",
        prices: [{ store_name: "გუდვილი", price: 199, extra: "ok" }],
      }),
    ).toEqual({ ok: true });

    expect(
      validateUpstreamSchema(GamigeSearchResponseSchema, {
        results: [
          { id: 123, name: "Milk", prices: { Carrefour: 5.5 }, extra: "ok" },
        ],
      }),
    ).toEqual({ ok: true });

    expect(
      validateUpstreamSchema(GamigeCompareResponseSchema, {
        product: { id: "123", name: "Milk" },
        stores: [{ store: "Carrefour", price: 5.5 }],
      }),
    ).toEqual({ ok: true });

    expect(
      validateUpstreamSchema(GamigeCategoryCountsResponseSchema, {
        counts: { dairy: 10 },
      }),
    ).toEqual({ ok: true });

    expect(
      validateUpstreamSchema(GamigeFuelResponseSchema, {
        warming_up: false,
        prices: [{ company: "Lukoil", price: 3.9 }],
      }),
    ).toEqual({ ok: true });

    expect(
      validateUpstreamSchema(GamigeMobileOperatorsResponseSchema, {
        cards: [
          {
            category: "ინტერნეტი",
            title: "5GB",
            ops: [{ operator: "Magti", price: 10 }],
          },
        ],
      }),
    ).toEqual({ ok: true });
  });

  it("reports readable issues when required fields are renamed or retyped", () => {
    const res = validateUpstreamSchema(DazogeSearchResponseSchema, {
      products: [], // renamed from items
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues[0]).toContain("items");
    }

    const badPrice = validateUpstreamSchema(DazogeProductResponseSchema, {
      name: "Milk",
      href: "/product/1/m",
      prices: [{ store_name: "გუდვილი", price: "1.99" }],
    });
    expect(badPrice.ok).toBe(false);
    if (!badPrice.ok) {
      expect(badPrice.issues[0]).toContain("prices.0.price");
    }
  });

  it("detects non-integer prices from dazoge as unit drift", () => {
    expect(hasSuspiciousDazogeFloatPrices([0, 199, 539, 1000])).toBe(false);
    expect(hasSuspiciousDazogeFloatPrices([])).toBe(false);
    expect(hasSuspiciousDazogeFloatPrices([199, 5.39])).toBe(true);
    expect(hasSuspiciousDazogeFloatPrices([1.99])).toBe(true);
  });

  it("validates Impex search and product detail schemas and detects drift", () => {
    expect(
      validateUpstreamSchema(ImpexSearchResponseSchema, {
        products: [
          {
            productId: 444966,
            name: "Co-Irda 300mg N28",
            price: 15.0,
            discountedPrice: 14.7,
            discountPercent: 2,
            inStock: true,
            quantityInPackage: 28,
            productForm: "ტაბლეტი",
            productImages: [{ imageUrl: "https://static.myimpex.ge/a.jpg" }],
            productAttributes: [
              { attributeId: 5, value: "Irbesartan", attribute: { name: "ჯენერიკი" } },
            ],
            extraUnknownField: "ok",
          },
        ],
        totalCount: 1,
        pageNumber: 1,
        pageSize: 60,
        totalPages: 1,
      }),
    ).toEqual({ ok: true });

    expect(
      validateUpstreamSchema(ImpexProductDetailSchema, {
        productId: 444966,
        name: "Co-Irda",
        price: 15,
        brandName: null,
        discountedPrice: null,
      }),
    ).toEqual({ ok: true });

    const drift = validateUpstreamSchema(ImpexSearchResponseSchema, {
      items: [], // renamed from products
    });
    expect(drift.ok).toBe(false);
    if (!drift.ok) {
      expect(drift.issues[0]).toContain("products");
    }
  });

  it("validates Impex branch array responses and detects drift", () => {
    expect(validateUpstreamSchema(ImpexBranchesResponseSchema, [])).toEqual({ ok: true });
    expect(
      validateUpstreamSchema(ImpexBranchesResponseSchema, [
        {
          id: 52,
          name: "აფთიაქი N68 (მარჯანიშვილი)",
          branchAddress: "33 კოტე მარჯანიშვილის ქუჩა",
          city: "ჩუღურეთი",
          regionName: "თბილისი",
          latitude: 41.710502,
          longitude: 44.799738,
          officeHours: "9:00-22:00",
          is24Hour: false,
          isActive: true,
          isOpenNow: true,
          phone: "577045871",
          thumbnail: "https://static.myimpex.ge/thumb.jpg",
          extraField: 1,
        },
      ]),
    ).toEqual({ ok: true });

    const notArray = validateUpstreamSchema(ImpexBranchesResponseSchema, { branches: [] });
    expect(notArray.ok).toBe(false);

    const missingLat = validateUpstreamSchema(ImpexBranchesResponseSchema, [
      { id: 1, name: "Branch", longitude: 44.8 },
    ]);
    expect(missingLat.ok).toBe(false);
    if (!missingLat.ok) {
      expect(missingLat.issues[0]).toContain("latitude");
    }

    const renamed = validateUpstreamSchema(ImpexBranchesResponseSchema, [
      { branchId: 1, title: "Branch", lat: 41.7, lng: 44.8 },
    ]);
    expect(renamed.ok).toBe(false);
  });

  it("validates gamige top-savings, barcode, branches, and product-urls schemas and detects drift", () => {
    expect(
      validateUpstreamSchema(GamigeTopSavingsResponseSchema, {
        results: [{ id: "1", name: "Oil", prices: { Carrefour: 12.95 }, extra: true }],
      }),
    ).toEqual({ ok: true });
    expect(
      validateUpstreamSchema(GamigeTopSavingsResponseSchema, { items: [] }).ok,
    ).toBe(false);

    expect(
      validateUpstreamSchema(GamigeBarcodeResponseSchema, { product: null }),
    ).toEqual({ ok: true });
    expect(
      validateUpstreamSchema(GamigeBarcodeResponseSchema, {
        product: { id: 101, name: "Milk", prices: { SPAR: 4.5 }, extra: 1 },
      }),
    ).toEqual({ ok: true });
    expect(
      validateUpstreamSchema(GamigeBarcodeResponseSchema, { item: null }).ok,
    ).toBe(false);

    expect(
      validateUpstreamSchema(GamigeBranchesResponseSchema, {
        branches: [
          { store: "SPAR", name: "SPAR Vake", lat: 41.71, lng: 44.76, extra: "ok" },
        ],
      }),
    ).toEqual({ ok: true });
    expect(
      validateUpstreamSchema(GamigeBranchesResponseSchema, {
        branches: [{ store: "SPAR", name: "SPAR Vake", lat: "41.71", lng: 44.76 }],
      }).ok,
    ).toBe(false);

    expect(
      validateUpstreamSchema(GamigeProductUrlsResponseSchema, {
        urls: [{ store: "Goodwill", url: "https://goodwill.ge/p/1", price: 10 }],
      }),
    ).toEqual({ ok: true });
    expect(
      validateUpstreamSchema(GamigeProductUrlsResponseSchema, { links: [] }).ok,
    ).toBe(false);
  });
});
