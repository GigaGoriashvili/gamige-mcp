import { z } from "zod";

export const DazogeSearchResponseSchema = z
  .object({
    items: z.array(
      z
        .object({
          name: z.string(),
          price: z.number(),
          href: z.string(),
          store: z
            .object({
              name: z.string(),
            })
            .passthrough(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export const DazogeProductResponseSchema = z
  .object({
    name: z.string(),
    href: z.string(),
    prices: z.array(
      z
        .object({
          store_name: z.string(),
          price: z.number(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export const GamigeSearchResponseSchema = z
  .object({
    results: z.array(
      z
        .object({
          id: z.union([z.string(), z.number()]),
          name: z.string(),
          prices: z.record(z.string(), z.number()),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export const GamigeCompareResponseSchema = z
  .object({
    product: z
      .object({
        id: z.union([z.string(), z.number()]),
        name: z.string(),
      })
      .passthrough(),
    stores: z.array(
      z
        .object({
          store: z.string(),
          price: z.number(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export const GamigeCategoryCountsResponseSchema = z
  .object({
    counts: z.record(z.string(), z.number()),
  })
  .passthrough();

export const GamigeFuelResponseSchema = z
  .object({
    prices: z
      .array(
        z
          .object({
            company: z.string(),
            price: z.number(),
          })
          .passthrough(),
      )
      .optional(),
    warming_up: z.boolean().optional(),
  })
  .passthrough();

export const GamigeMobileOperatorsResponseSchema = z
  .object({
    cards: z.array(
      z
        .object({
          category: z.string(),
          title: z.string(),
          ops: z.array(
            z
              .object({
                operator: z.string(),
                price: z.number(),
              })
              .passthrough(),
          ),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export const GamigeTopSavingsResponseSchema = z
  .object({
    results: z.array(
      z
        .object({
          id: z.union([z.string(), z.number()]),
          name: z.string(),
          prices: z.record(z.string(), z.number()),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export const GamigeBarcodeResponseSchema = z
  .object({
    product: z
      .object({
        id: z.union([z.string(), z.number()]),
        name: z.string(),
        prices: z.record(z.string(), z.number()),
      })
      .passthrough()
      .nullable(),
  })
  .passthrough();

export const GamigeBranchesResponseSchema = z
  .object({
    branches: z.array(
      z
        .object({
          store: z.string(),
          name: z.string(),
          lat: z.number(),
          lng: z.number(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export const GamigeProductUrlsResponseSchema = z
  .object({
    urls: z.array(
      z
        .object({
          store: z.string(),
          url: z.string(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export const ImpexProductAttributeSchema = z
  .object({
    attributeId: z.number().optional(),
    value: z.string().nullable().optional(),
    attribute: z
      .object({
        name: z.string().nullable().optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

export const ImpexProductImageSchema = z
  .object({
    imageUrl: z.string().nullable().optional(),
  })
  .passthrough();

export const ImpexProductDetailSchema = z
  .object({
    productId: z.number(),
    name: z.string(),
    price: z.number(),
    discountedPrice: z.number().nullable().optional(),
    discountPercent: z.number().nullable().optional(),
    inStock: z.boolean().optional(),
    categoryId: z.number().nullable().optional(),
    categoryName: z.string().nullable().optional(),
    brandName: z.string().nullable().optional(),
    partialUnit: z.boolean().optional(),
    isReferential: z.boolean().optional(),
    quantityInPackage: z.number().nullable().optional(),
    productForm: z.string().nullable().optional(),
    productImages: z.array(ImpexProductImageSchema).nullable().optional(),
    productAttributes: z.array(ImpexProductAttributeSchema).nullable().optional(),
    shortDescription: z.string().nullable().optional(),
    fullDescription: z.string().nullable().optional(),
  })
  .passthrough();

export const ImpexSearchResponseSchema = z
  .object({
    products: z.array(ImpexProductDetailSchema),
    totalCount: z.number().optional(),
    pageNumber: z.number().optional(),
    pageSize: z.number().optional(),
    totalPages: z.number().optional(),
  })
  .passthrough();

export const ImpexBranchSchema = z
  .object({
    id: z.number(),
    name: z.string(),
    branchAddress: z.string().nullable().optional(),
    city: z.string().nullable().optional(),
    regionName: z.string().nullable().optional(),
    districtName: z.string().nullable().optional(),
    latitude: z.number().nullable(),
    longitude: z.number().nullable(),
    officeHours: z.string().nullable().optional(),
    is24Hour: z.boolean().optional(),
    isActive: z.boolean().optional(),
    isOpenNow: z.boolean().optional(),
    phone: z.string().nullable().optional(),
  })
  .passthrough();

export const ImpexBranchesResponseSchema = z.array(ImpexBranchSchema);

export type SchemaValidationResult =
  | { ok: true }
  | { ok: false; issues: string[] };

export function validateUpstreamSchema(
  schema: z.ZodTypeAny,
  data: unknown,
): SchemaValidationResult {
  const parsed = schema.safeParse(data);
  if (parsed.success) {
    return { ok: true };
  }

  const issues = parsed.error.issues.slice(0, 5).map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    return `${path}: ${issue.message}`;
  });
  return { ok: false, issues };
}

/**
 * Returns true if any positive finite price from dazoge.info is non-integer,
 * indicating a possible switch from integer tetri to decimal GEL.
 */
export function hasSuspiciousDazogeFloatPrices(prices: number[]): boolean {
  return prices.some(
    (price) => typeof price === "number" && Number.isFinite(price) && price > 0 && !Number.isInteger(price),
  );
}
