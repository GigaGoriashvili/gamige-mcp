import { describe, expect, it } from "vitest";
import {
  computeExactComparableUnitPrice,
  computeUnitPrice,
  isSuspectedWholesalePerKgPricing,
  parseProductQuantity,
} from "../../src/domain/unit-price.js";

describe("unit-price", () => {
  it("parses Georgian and English weights to 100g units", () => {
    expect(parseProductQuantity({ size: "400გრ" })).toMatchObject({
      unit: "100g",
      standardUnits: 4,
    });
    expect(parseProductQuantity({ size: "0.4 კგ" })).toMatchObject({
      unit: "100g",
      standardUnits: 4,
    });
    expect(parseProductQuantity({ size: "0,5კგ" })).toMatchObject({
      unit: "100g",
      standardUnits: 5,
    });
    expect(parseProductQuantity({ size: "500g" })).toMatchObject({
      unit: "100g",
      standardUnits: 5,
    });
    expect(parseProductQuantity({ size: "1kg" })).toMatchObject({
      unit: "100g",
      standardUnits: 10,
    });
  });

  it("parses Georgian and English volumes to 1L units", () => {
    expect(parseProductQuantity({ name: "სანტე-რძე 3.2% 1ლ" })).toMatchObject({
      unit: "1L",
      standardUnits: 1,
    });
    expect(parseProductQuantity({ name: "სანტე-რძე 3.2% 1 ლ." })).toMatchObject({
      unit: "1L",
      standardUnits: 1,
    });
    expect(parseProductQuantity({ size: "900მლ" })).toMatchObject({
      unit: "1L",
      standardUnits: 0.9,
    });
    expect(parseProductQuantity({ size: "1,5 ლ" })).toMatchObject({
      unit: "1L",
      standardUnits: 1.5,
    });
    expect(parseProductQuantity({ size: "500ml" })).toMatchObject({
      unit: "1L",
      standardUnits: 0.5,
    });
    expect(parseProductQuantity({ size: "1L" })).toMatchObject({
      unit: "1L",
      standardUnits: 1,
    });
  });

  it("parses multipacks cleanly", () => {
    expect(parseProductQuantity({ name: "იოგურტი 4x125გრ" })).toMatchObject({
      unit: "100g",
      standardUnits: 5,
    });
    expect(parseProductQuantity({ name: "წყალი 6×1.5ლ" })).toMatchObject({
      unit: "1L",
      standardUnits: 9,
    });
    expect(parseProductQuantity({ size: "2x500მლ" })).toMatchObject({
      unit: "1L",
      standardUnits: 1,
    });
  });

  it("treats wholesale ERP asterisk notation and 1-piece case counts as single-unit quantities", () => {
    expect(parseProductQuantity({ name: "Sonko 16*130გ" })).toMatchObject({
      unit: "100g",
      standardUnits: 1.3,
    });
    expect(parseProductQuantity({ name: "Alce Nero 12*500 გრ" })).toMatchObject({
      unit: "100g",
      standardUnits: 5,
    });
    expect(parseProductQuantity({ name: "RISO SCOTTI 10*1კგ" })).toMatchObject({
      unit: "100g",
      standardUnits: 10,
    });
    expect(parseProductQuantity({ name: "OSHEE 6*750მლ" })).toMatchObject({
      unit: "1L",
      standardUnits: 0.75,
    });
    expect(
      parseProductQuantity({ size: "1 ცალი", name: "ოლდ-სპაისი 6x50მლ" }),
    ).toMatchObject({
      unit: "1L",
      standardUnits: 0.05,
    });
    expect(
      parseProductQuantity({ name: "რძე /Ell & Vire/ 3,6% 833076 /1*12 ლ" }),
    ).toMatchObject({
      unit: "1L",
      standardUnits: 1,
    });
    expect(parseProductQuantity({ name: "წყალი 0.5*24 ლ" })).toMatchObject({
      unit: "1L",
      standardUnits: 0.5,
    });
    // Upstream pre-multiplied volume/size overridden by cleaned ERP carton name
    expect(
      parseProductQuantity({
        size: "12 ლ",
        name: "რძე /Ell & Vire/ 3,6% 833076 /1*12 ლ",
      }),
    ).toMatchObject({
      unit: "1L",
      standardUnits: 1,
    });
    expect(
      parseProductQuantity({
        size: "10 კგ",
        name: "ბრინჯი RISO SCOTTI 10*1კგ",
      }),
    ).toMatchObject({
      unit: "100g",
      standardUnits: 10,
    });
  });

  it("suppresses bogus unit prices for bulk-sack labels priced per kg", () => {
    expect(
      computeUnitPrice(2.3, parseProductQuantity({ name: "ბრინჯი გრძელი / 25კგ" })),
    ).toBeNull();
    expect(
      computeUnitPrice(45, parseProductQuantity({ name: "ფქვილი 25კგ" })),
    ).toEqual({
      price: 0.18,
      unit: "100g",
      label: "0.18 ₾/100გრ",
    });

    // Explicit wholesale bulk-container markers priced per kg
    const oatsQty = parseProductQuantity({
      name: "შვრიის ფანტელი 25კგ (ტომარა=25კგ)",
      size: "25 კგ",
    });
    expect(
      isSuspectedWholesalePerKgPricing({
        name: "შვრიის ფანტელი 25კგ (ტომარა=25კგ)",
        size: "25 კგ",
        price: 1.7,
        quantity: oatsQty,
      }),
    ).toBe(true);
    expect(
      computeUnitPrice(1.7, oatsQty, {
        name: "შვრიის ფანტელი 25კგ (ტომარა=25კგ)",
        size: "25 კგ",
      }),
    ).toBeNull();
    expect(
      computeExactComparableUnitPrice(1.7, oatsQty, {
        name: "შვრიის ფანტელი 25კგ (ტომარა=25კგ)",
        size: "25 კგ",
      }),
    ).toBeNull();

    const cheeseQty = parseProductQuantity({ name: "ყველი 10კგ (ყუთი=10კგ)" });
    expect(
      isSuspectedWholesalePerKgPricing({
        name: "ყველი 10კგ (ყუთი=10კგ)",
        price: 18,
        quantity: cheeseQty,
      }),
    ).toBe(true);
    expect(
      computeUnitPrice(18, cheeseQty, { name: "ყველი 10კგ (ყუთი=10კგ)" }),
    ).toBeNull();

    const walnutQty = parseProductQuantity({ name: "ნიგოზი 10კგ (ტომარა=10კგ)" });
    expect(
      isSuspectedWholesalePerKgPricing({
        name: "ნიგოზი 10კგ (ტომარა=10კგ)",
        price: 25,
        quantity: walnutQty,
      }),
    ).toBe(true);
    expect(
      computeUnitPrice(25, walnutQty, { name: "ნიგოზი 10კგ (ტომარა=10კგ)" }),
    ).toBeNull();

    const sackRiceQty = parseProductQuantity({ name: "ბრინჯი 25კგ (მეშოკი:25კგ)" });
    expect(
      isSuspectedWholesalePerKgPricing({
        name: "ბრინჯი 25კგ (მეშოკი:25კგ)",
        price: 20,
        quantity: sackRiceQty,
      }),
    ).toBe(true);
    expect(
      computeExactComparableUnitPrice(20, sackRiceQty, {
        name: "ბრინჯი 25კგ (მეშოკი:25კგ)",
      }),
    ).toBeNull();

    // Legitimate whole-sack prices and retail multipacks (შეკვრა=) stay valid
    const flourSackQty = parseProductQuantity({ name: "ფქვილი 25კგ (ტომარა=25კგ)" });
    expect(
      isSuspectedWholesalePerKgPricing({
        name: "ფქვილი 25კგ (ტომარა=25კგ)",
        price: 45,
        quantity: flourSackQty,
      }),
    ).toBe(false);
    expect(
      computeUnitPrice(45, flourSackQty, { name: "ფქვილი 25კგ (ტომარა=25კგ)" }),
    ).toEqual({
      price: 0.18,
      unit: "100g",
      label: "0.18 ₾/100გრ",
    });

    const retailRiceQty = parseProductQuantity({ name: "ბრინჯი 500გ (შეკვრა=500გ)" });
    expect(
      isSuspectedWholesalePerKgPricing({
        name: "ბრინჯი 500გ (შეკვრა=500გ)",
        price: 2.5,
        quantity: retailRiceQty,
      }),
    ).toBe(false);
    expect(
      computeUnitPrice(2.5, retailRiceQty, { name: "ბრინჯი 500გ (შეკვრა=500გ)" }),
    ).toEqual({
      price: 0.5,
      unit: "100g",
      label: "0.50 ₾/100გრ",
    });

    const multipackRiceQty = parseProductQuantity({ name: "ბრინჯი 10კგ (შეკვრა=10კგ)" });
    expect(
      isSuspectedWholesalePerKgPricing({
        name: "ბრინჯი 10კგ (შეკვრა=10კგ)",
        price: 25,
        quantity: multipackRiceQty,
      }),
    ).toBe(false);
    expect(
      computeUnitPrice(25, multipackRiceQty, { name: "ბრინჯი 10კგ (შეკვრა=10კგ)" }),
    ).toEqual({
      price: 0.25,
      unit: "100g",
      label: "0.25 ₾/100გრ",
    });
  });

  it("parses pharmacy tablets/capsules and ignores mg dosages", () => {
    expect(parseProductQuantity({ name: "ვიტამინი C 30 ტაბლეტი" })).toMatchObject({
      unit: "1tab",
      standardUnits: 30,
    });
    expect(parseProductQuantity({ name: "იბუპროფენი 400მგ N20" })).toMatchObject({
      unit: "1tab",
      standardUnits: 20,
    });
    expect(
      parseProductQuantity({ name: "მედიკამენტი 200mg №30", storeType: "pharmacy" }),
    ).toMatchObject({
      unit: "1tab",
      standardUnits: 30,
    });
    expect(parseProductQuantity({ name: "წამალი 20 აბი" })).toMatchObject({
      unit: "1tab",
      standardUnits: 20,
    });
    expect(
      parseProductQuantity({ name: "ასპირინი N4", storeType: "pharmacy" }),
    ).toMatchObject({
      unit: "1tab",
      standardUnits: 4,
    });
  });

  it("parses generic piece counts", () => {
    expect(parseProductQuantity({ name: "კვერცხი 10 ცალი" })).toMatchObject({
      unit: "1pc",
      standardUnits: 10,
    });
    expect(parseProductQuantity({ size: "12 ც." })).toMatchObject({
      unit: "1pc",
      standardUnits: 12,
    });
    expect(parseProductQuantity({ size: "20 pcs" })).toMatchObject({
      unit: "1pc",
      standardUnits: 20,
    });
  });

  it("guards against false positives (currency, percentage, diaper sizes, barcodes)", () => {
    expect(parseProductQuantity({ name: "სასაჩუქრე ბარათი 10 ლარი" })).toBeNull();
    expect(parseProductQuantity({ name: "რძე 3.2%" })).toBeNull();
    expect(parseProductQuantity({ name: "საფენი N4", storeType: "grocery" })).toBeNull();
    expect(parseProductQuantity({ name: "პროდუქტი 4860051004237" })).toBeNull();
    expect(parseProductQuantity({ name: "აბი 400მგ" })).toBeNull();
    expect(parseProductQuantity({ name: "nikora_NKR3045477" })).toBeNull();
  });

  it("prefers size over name and falls back to name when size is unparseable", () => {
    const fromSize = parseProductQuantity({
      size: "0.5 ლ",
      name: "წვენი 1 ლ",
    });
    expect(fromSize).toMatchObject({ unit: "1L", standardUnits: 0.5 });

    const fallbackName = parseProductQuantity({
      size: "Standard",
      name: "შოკოლადი 100გრ",
    });
    expect(fallbackName).toMatchObject({ unit: "100g", standardUnits: 1 });

    // Generic "1 ცალი" size should yield to a more specific volume/weight in name
    const specificFromName = parseProductQuantity({
      size: "1 ცალი",
      name: "სანტე 3.2% 1ლ",
    });
    expect(specificFromName).toMatchObject({ unit: "1L", standardUnits: 1 });

    const keepGenericPiece = parseProductQuantity({
      size: "1 ცალი",
      name: "უბრალო ნივთი",
    });
    expect(keepGenericPiece).toMatchObject({ unit: "1pc", standardUnits: 1 });
  });

  it("computes rounded unit prices with formatted Georgian labels", () => {
    expect(
      computeUnitPrice(2, parseProductQuantity({ size: "400გრ" })),
    ).toEqual({
      price: 0.5,
      unit: "100g",
      label: "0.50 ₾/100გრ",
    });

    expect(
      computeUnitPrice(4.99, parseProductQuantity({ size: "900მლ" })),
    ).toEqual({
      price: 5.54,
      unit: "1L",
      label: "5.54 ₾/1ლ",
    });

    expect(
      computeUnitPrice(12, parseProductQuantity({ name: "ვიტამინი 30 ტაბლეტი" })),
    ).toEqual({
      price: 0.4,
      unit: "1tab",
      label: "0.40 ₾/ტაბ",
    });

    expect(
      computeUnitPrice(5, parseProductQuantity({ name: "კვერცხი 10 ცალი" })),
    ).toEqual({
      price: 0.5,
      unit: "1pc",
      label: "0.50 ₾/ც",
    });

    expect(computeUnitPrice(0, parseProductQuantity({ size: "500გრ" }))).toBeNull();
    expect(computeUnitPrice(5, null)).toBeNull();
  });

  it("overrides generic '1 ცალი' size with multi-piece counts from name while preserving valid constraints", () => {
    const egg6 = parseProductQuantity({
      size: "1 ცალი",
      name: 'კვერცხი XL კატეგორია "დილა" 6ც',
    });
    expect(egg6).toMatchObject({ unit: "1pc", standardUnits: 6 });
    expect(computeUnitPrice(4.15, egg6)).toEqual({
      price: 0.69,
      unit: "1pc",
      label: "0.69 ₾/ც",
    });

    const egg10 = parseProductQuantity({
      size: "1 ცალი",
      name: 'კვერცხი "კუმისის ფერმერი" ქათმის /10ც/',
    });
    expect(egg10).toMatchObject({ unit: "1pc", standardUnits: 10 });
    expect(computeUnitPrice(6.4, egg10)).toEqual({
      price: 0.64,
      unit: "1pc",
      label: "0.64 ₾/ც",
    });

    // Multi-piece size must NOT be overwritten by "1 ცალი" in name
    expect(
      parseProductQuantity({
        size: "10 ცალი",
        name: "კვერცხი 1 ცალი",
      }),
    ).toMatchObject({ unit: "1pc", standardUnits: 10 });

    // Existing ERP multipack behavior preserved
    expect(
      parseProductQuantity({ size: "1 ცალი", name: "ოლდ-სპაისი 6x50მლ" }),
    ).toMatchObject({
      unit: "1L",
      standardUnits: 0.05,
    });
  });

  it("guards piece counts against ERP wholesale carton markers while keeping valid piece notations", () => {
    expect(
      parseProductQuantity({ size: "1 ცალი", name: "შოკოლადი *12ც" }),
    ).toMatchObject({ unit: "1pc", standardUnits: 1 });
    expect(
      parseProductQuantity({ size: "1 ცალი", name: "სახელი 1*24ც" }),
    ).toMatchObject({ unit: "1pc", standardUnits: 1 });
    expect(
      parseProductQuantity({ size: "1 ცალი", name: "სახელი (ყუთი=24ც)" }),
    ).toMatchObject({ unit: "1pc", standardUnits: 1 });
    expect(
      parseProductQuantity({ size: "1 ცალი", name: "სახელი (ტომარა=25ც)" }),
    ).toMatchObject({ unit: "1pc", standardUnits: 1 });

    expect(parseProductQuantity({ name: "კვერცხი 10ც * 12" })).toMatchObject({
      unit: "1pc",
      standardUnits: 10,
    });
    expect(parseProductQuantity({ name: "პროდუქტი 12*1ც" })).toMatchObject({
      unit: "1pc",
      standardUnits: 1,
    });
    expect(parseProductQuantity({ name: "ხელსახოცი 30 ცალი" })).toMatchObject({
      unit: "1pc",
      standardUnits: 30,
    });
    expect(parseProductQuantity({ name: "ჩაი 25 პაკეტი" })).toMatchObject({
      unit: "1pc",
      standardUnits: 25,
    });
  });

  it("does not parse grocery diaper sizes N6/N7 as tablets while keeping pharmacy and unspecified behavior", () => {
    expect(
      parseProductQuantity({ name: "საფენი პამპერსი N6", storeType: "grocery" }),
    ).toBeNull();
    expect(
      parseProductQuantity({ name: "საფენი პამპერსი N7", storeType: "grocery" }),
    ).toBeNull();
    expect(
      parseProductQuantity({ name: "იბუპროფენი 400მგ N20" }),
    ).toMatchObject({ unit: "1tab", standardUnits: 20 });
    expect(
      parseProductQuantity({ name: "ასპირინი N4", storeType: "pharmacy" }),
    ).toMatchObject({ unit: "1tab", standardUnits: 4 });
  });

  it("parses dot/hash pharmacy packs, concentrations, ampoules, and baby diapers accurately", () => {
    expect(
      parseProductQuantity({
        name: "Co-Irda-კო-ირდა ტაბლეტი 300მგ/12.5მგ.N28",
        storeType: "pharmacy",
      }),
    ).toMatchObject({ unit: "1tab", standardUnits: 28 });
    expect(
      parseProductQuantity({
        name: "Hartil-D ტაბლეტი 5მგ/25მგ.N30",
        storeType: "pharmacy",
      }),
    ).toMatchObject({ unit: "1tab", standardUnits: 30 });
    expect(
      parseProductQuantity({
        name: "IBUPROFEN-იბუპროფენი ტაბლეტი 200მგ.N50",
        storeType: "pharmacy",
      }),
    ).toMatchObject({ unit: "1tab", standardUnits: 50 });
    expect(
      parseProductQuantity({
        name: "კო-ირდა ტაბლეტი 300მგ+12.5მგ #28",
        storeType: "pharmacy",
      }),
    ).toMatchObject({ unit: "1tab", standardUnits: 28 });
    expect(
      parseProductQuantity({
        name: "იბუპროფენი დენკი ტაბლეტი 400მგ #100",
        storeType: "pharmacy",
      }),
    ).toMatchObject({ unit: "1tab", standardUnits: 100 });

    // Syrups/suspensions strip concentration denominator so bottle volume wins
    expect(
      parseProductQuantity({
        name: "Syafen-სიაფენი სუსპენზია 100მგ/5მლ 120მლ",
        storeType: "pharmacy",
      }),
    ).toMatchObject({ unit: "1L", standardUnits: 0.12 });
    expect(
      parseProductQuantity({
        size: "0.005 ლ",
        name: "ნუროფენი საბავშვო სუსპენზია ორალური 100მგ/5მლ 200მლ ფლაკონი #1",
        storeType: "pharmacy",
      }),
    ).toMatchObject({ unit: "1L", standardUnits: 0.2 });

    // Multi-unit ampoule/sachet/vial dose packs take precedence over per-unit volume
    expect(
      parseProductQuantity({
        name: "Analgin-ანალგინი ამპულა 50% 2მლ N10",
        storeType: "pharmacy",
      }),
    ).toMatchObject({ unit: "1pc", standardUnits: 10 });
    expect(
      parseProductQuantity({
        name: "leniref-ლენირეფი სუსპენზია 15მლ N24",
        storeType: "pharmacy",
      }),
    ).toMatchObject({ unit: "1pc", standardUnits: 24 });
    expect(
      parseProductQuantity({
        name: "Gynenorm-გინენორმი ვაგინ.ხსნარი ფლაკონი 0.1გრ  /100მლ   N5",
        storeType: "pharmacy",
      }),
    ).toMatchObject({ unit: "1pc", standardUnits: 5 });

    // Diapers and wet wipes: skip baby kg labels, tag 1pc, reject size codes <= 7
    expect(
      parseProductQuantity({
        name: "Pampers - პამპერსი ბავშვის საფენი 11-16კგ Junior S5 N11",
        storeType: "pharmacy",
      }),
    ).toMatchObject({ unit: "1pc", standardUnits: 11 });
    expect(
      parseProductQuantity({
        name: "Pampers - პამპერსი ბავშვის ტრუსი Jumbo 15კგ. S6 N44",
        storeType: "pharmacy",
      }),
    ).toMatchObject({ unit: "1pc", standardUnits: 44 });
    expect(
      parseProductQuantity({
        name: "Pampers - პამპერსი სველი ხელსახოცი N52",
        storeType: "pharmacy",
      }),
    ).toMatchObject({ unit: "1pc", standardUnits: 52 });
    expect(
      parseProductQuantity({
        name: "საფენი N5",
        storeType: "pharmacy",
      }),
    ).toBeNull();
  });
});
