export type DataSource = "gamige" | "dazoge" | "impex";

export type StoreSector =
  | "grocery"
  | "pharmacy"
  | "alcohol"
  | "electronics"
  | "perfume"
  | "tires"
  | "construction"
  | "restaurants";

export interface StoreDefinition {
  /** Canonical Georgian display name shown in chat outputs. */
  canonicalName: string;
  /** English display name for discoverability and bilingual search. */
  englishName: string;
  /** Primary retail sector. */
  sector: StoreSector;
  /** Exact store name used by gamige.com API, if supported on gamige.com. */
  gamigeName?: string;
  /** Exact store slug used by dazoge.info API, if supported on dazoge.info. */
  dazogeSlug?: string;
  /** Upstream sources that cover this store. */
  sources: DataSource[];
  /** Additional lookup aliases (Georgian/English/slugs/transliterations). */
  aliases: string[];
}

export interface ResolvedStoreQuery {
  matched: StoreDefinition | null;
  canonicalName: string;
  gamigeStore: string | null;
  dazogeSlug: string | null;
  sources: DataSource[];
}

export const GAMIGE_ONLY_SECTORS: StoreSector[] = [
  "electronics",
  "perfume",
  "tires",
  "construction",
  "restaurants",
];

export const DAZOGE_SUPPORTED_SECTORS: StoreSector[] = [
  "grocery",
  "pharmacy",
  "alcohol",
];

export const IMPEX_SUPPORTED_SECTORS: StoreSector[] = ["pharmacy"];

/**
 * Exhaustive catalog of all 25 stores on dazoge.info (19 grocery/household,
 * 4 pharmacy, 2 alcohol), mapped to their gamige.com equivalents where shared,
 * plus gamige.com-only grocery chains (`VAKE BY SPAR`) and direct 1st-party
 * retailer integrations (`იმპექსი` / myimpex.ge, 27 total).
 */
export const STORE_REGISTRY: readonly StoreDefinition[] = [
  // Grocery / Household — shared with gamige.com (9)
  {
    canonicalName: "ორი ნაბიჯი",
    englishName: "2 Nabiji",
    sector: "grocery",
    gamigeName: "2 Nabiji",
    dazogeSlug: "ori_nabiji",
    sources: ["gamige", "dazoge"],
    aliases: ["ორი ნაბიჯი", "2 nabiji", "ori nabiji", "ori_nabiji", "orinabiji", "2nabiji"],
  },
  {
    canonicalName: "კარფური",
    englishName: "Carrefour",
    sector: "grocery",
    gamigeName: "Carrefour",
    dazogeSlug: "carrefour",
    sources: ["gamige", "dazoge"],
    aliases: ["კარფური", "carrefour"],
  },
  {
    canonicalName: "აგროჰაბი",
    englishName: "Agrohub",
    sector: "grocery",
    gamigeName: "Agrohub",
    dazogeSlug: "agrohub",
    sources: ["gamige", "dazoge"],
    aliases: ["აგროჰაბი", "agrohub", "agro hub"],
  },
  {
    canonicalName: "სპარი",
    englishName: "SPAR",
    sector: "grocery",
    gamigeName: "SPAR",
    dazogeSlug: "spar",
    sources: ["gamige", "dazoge"],
    aliases: ["სპარი", "spar"],
  },
  {
    canonicalName: "გუდვილი",
    englishName: "Goodwill",
    sector: "grocery",
    gamigeName: "Goodwill",
    dazogeSlug: "goodwill",
    sources: ["gamige", "dazoge"],
    aliases: ["გუდვილი", "goodwill"],
  },
  {
    canonicalName: "ნიკორა",
    englishName: "Nikora",
    sector: "grocery",
    gamigeName: "Nikora",
    dazogeSlug: "nikora",
    sources: ["gamige", "dazoge"],
    aliases: ["ნიკორა", "nikora"],
  },
  {
    canonicalName: "მაგნიტი",
    englishName: "Magniti",
    sector: "grocery",
    gamigeName: "Magniti",
    dazogeSlug: "magniti",
    sources: ["gamige", "dazoge"],
    aliases: ["მაგნიტი", "magniti"],
  },
  {
    canonicalName: "ევროპროდუქტი",
    englishName: "Europroduct",
    sector: "grocery",
    gamigeName: "Europroduct",
    dazogeSlug: "europroduct",
    sources: ["gamige", "dazoge"],
    aliases: ["ევროპროდუქტი", "europroduct", "euro product"],
  },
  {
    canonicalName: "ფრესკო",
    englishName: "Fresco",
    sector: "grocery",
    gamigeName: "Fresco",
    dazogeSlug: "fresco",
    sources: ["gamige", "dazoge"],
    aliases: ["ფრესკო", "fresco"],
  },

  // Grocery / Household — dazoge.info only (10)
  {
    canonicalName: "გვირილა",
    englishName: "Gvirila",
    sector: "grocery",
    dazogeSlug: "gvirila",
    sources: ["dazoge"],
    aliases: ["გვირილა", "gvirila"],
  },
  {
    canonicalName: "ლიბრე",
    englishName: "Libre",
    sector: "grocery",
    dazogeSlug: "libre",
    sources: ["dazoge"],
    aliases: ["ლიბრე", "libre"],
  },
  {
    canonicalName: "ჯიბე",
    englishName: "Jibe",
    sector: "grocery",
    dazogeSlug: "jibe",
    sources: ["dazoge"],
    aliases: ["ჯიბე", "jibe"],
  },
  {
    canonicalName: "სუფთა სახლი",
    englishName: "Sufta Sakhli",
    sector: "grocery",
    dazogeSlug: "sufta_saxli",
    sources: ["dazoge"],
    aliases: [
      "სუფთა სახლი",
      "sufta saxli",
      "sufta sakhli",
      "sufta_saxli",
      "clean house",
    ],
  },
  {
    canonicalName: "ზღაპარი",
    englishName: "Zgapari",
    sector: "grocery",
    dazogeSlug: "zgapari",
    sources: ["dazoge"],
    aliases: ["ზღაპარი", "zgapari"],
  },
  {
    canonicalName: "ჯორჯიტა",
    englishName: "Georgita",
    sector: "grocery",
    dazogeSlug: "georgita",
    sources: ["dazoge"],
    aliases: ["ჯორჯიტა", "georgita"],
  },
  {
    canonicalName: "ორგანიკა",
    englishName: "Organika",
    sector: "grocery",
    dazogeSlug: "organika",
    sources: ["dazoge"],
    aliases: ["ორგანიკა", "organika", "organica"],
  },
  {
    canonicalName: "თურსა",
    englishName: "Tursa",
    sector: "grocery",
    dazogeSlug: "tursa",
    sources: ["dazoge"],
    aliases: ["თურსა", "tursa"],
  },
  {
    canonicalName: "ნაზილბე",
    englishName: "Nazilbe",
    sector: "grocery",
    dazogeSlug: "nazilbe",
    sources: ["dazoge"],
    aliases: ["ნაზილბე", "nazilbe"],
  },
  {
    canonicalName: "ალუბალი",
    englishName: "Alubali",
    sector: "grocery",
    dazogeSlug: "alubali",
    sources: ["dazoge"],
    aliases: ["ალუბალი", "alubali"],
  },

  // Grocery — gamige.com only (1)
  {
    canonicalName: "VAKE BY SPAR",
    englishName: "VAKE BY SPAR",
    sector: "grocery",
    gamigeName: "VAKE BY SPAR",
    sources: ["gamige"],
    aliases: ["vake by spar", "vake spar", "ვაკე სპარი", "ვაკე ბაი სპარი"],
  },

  // Pharmacy — shared with gamige.com (4)
  {
    canonicalName: "პსპ",
    englishName: "PSP",
    sector: "pharmacy",
    gamigeName: "PSP",
    dazogeSlug: "psp",
    sources: ["gamige", "dazoge"],
    aliases: ["პსპ", "psp"],
  },
  {
    canonicalName: "ფარმადეპო",
    englishName: "Pharmadepot",
    sector: "pharmacy",
    gamigeName: "Pharmadepot",
    dazogeSlug: "pharmadepot",
    sources: ["gamige", "dazoge"],
    aliases: ["ფარმადეპო", "pharmadepot", "pharma depot"],
  },
  {
    canonicalName: "ჯპს",
    englishName: "GPC",
    sector: "pharmacy",
    gamigeName: "GPC",
    dazogeSlug: "gpc",
    sources: ["gamige", "dazoge"],
    aliases: ["ჯპს", "ჯიპისი", "gpc"],
  },
  {
    canonicalName: "ავერსი",
    englishName: "Aversi",
    sector: "pharmacy",
    gamigeName: "Aversi",
    dazogeSlug: "aversi",
    sources: ["gamige", "dazoge"],
    aliases: ["ავერსი", "aversi"],
  },

  // Pharmacy — direct myimpex.ge (1)
  {
    canonicalName: "იმპექსი",
    englishName: "Impex",
    sector: "pharmacy",
    sources: ["impex"],
    aliases: [
      "იმპექსი",
      "იმპექსფარმი",
      "იმპექს ფარმი",
      "იმპექს აფთიაქი",
      "impex",
      "impex pharmacy",
      "impexpharm",
      "impex pharm",
      "myimpex",
      "myimpex.ge",
    ],
  },

  // Alcohol — dazoge.info only (2)
  {
    canonicalName: "ალკორიუმი",
    englishName: "Alcorium",
    sector: "alcohol",
    dazogeSlug: "alcorium",
    sources: ["dazoge"],
    aliases: ["ალკორიუმი", "alcorium"],
  },
  {
    canonicalName: "8000 მოსავალი",
    englishName: "8000 Vintages",
    sector: "alcohol",
    dazogeSlug: "8000vintages",
    sources: ["dazoge"],
    aliases: ["8000 მოსავალი", "8000 vintages", "8000vintages", "8000 mosavali"],
  },
];

export function normalizeStoreKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
}

function stripSpaces(key: string): string {
  return key.replace(/\s+/g, "");
}

const ALIAS_LOOKUP = new Map<string, StoreDefinition>();
const DAZOGE_SLUG_LOOKUP = new Map<string, StoreDefinition>();

for (const def of STORE_REGISTRY) {
  const keys = [
    def.canonicalName,
    def.englishName,
    def.gamigeName,
    def.dazogeSlug,
    ...def.aliases,
  ];
  for (const rawKey of keys) {
    if (!rawKey) continue;
    const normalized = normalizeStoreKey(rawKey);
    if (normalized) {
      ALIAS_LOOKUP.set(normalized, def);
      ALIAS_LOOKUP.set(stripSpaces(normalized), def);
    }
  }
  if (def.dazogeSlug) {
    DAZOGE_SLUG_LOOKUP.set(def.dazogeSlug.toLowerCase(), def);
  }
}

export function findStoreDefinition(raw: string): StoreDefinition | null {
  const normalized = normalizeStoreKey(raw);
  if (!normalized) {
    return null;
  }
  return ALIAS_LOOKUP.get(normalized) ?? ALIAS_LOOKUP.get(stripSpaces(normalized)) ?? null;
}

export function findStoreByDazogeSlug(slug: string): StoreDefinition | null {
  return DAZOGE_SLUG_LOOKUP.get(slug.trim().toLowerCase()) ?? null;
}

export function canonicalizeStoreName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return trimmed;
  }
  const def = findStoreDefinition(trimmed);
  return def ? def.canonicalName : trimmed;
}

export function resolveStoreQuery(raw: string): ResolvedStoreQuery {
  const trimmed = raw.trim();
  const def = findStoreDefinition(trimmed);
  if (def) {
    return {
      matched: def,
      canonicalName: def.canonicalName,
      gamigeStore: def.gamigeName ?? null,
      dazogeSlug: def.dazogeSlug ?? null,
      sources: [...def.sources],
    };
  }
  // dazoge.info's 25 stores are exhaustively known; unmatched store names
  // (e.g. 'Kontakt', 'EE', 'Zoommer', 'Domino') route solely to gamige.com.
  return {
    matched: null,
    canonicalName: trimmed,
    gamigeStore: trimmed,
    dazogeSlug: null,
    sources: ["gamige"],
  };
}

export function isDazogeSectorSupported(sector: string | undefined): boolean {
  if (!sector || !sector.trim()) {
    return true;
  }
  return (DAZOGE_SUPPORTED_SECTORS as readonly string[]).includes(
    sector.trim().toLowerCase(),
  );
}

export function isGamigeSectorSupported(sector: string | undefined): boolean {
  if (!sector || !sector.trim()) {
    return true;
  }
  // 'alcohol' is only available as a dedicated sector on dazoge.info
  return sector.trim().toLowerCase() !== "alcohol";
}

export function isImpexSectorSupported(sector: string | undefined): boolean {
  if (!sector || !sector.trim()) {
    return false;
  }
  return (IMPEX_SUPPORTED_SECTORS as readonly string[]).includes(
    sector.trim().toLowerCase(),
  );
}

const AVAILABLE_SECTORS: readonly StoreSector[] = (() => {
  const seen = new Set<StoreSector>();
  for (const def of STORE_REGISTRY) {
    seen.add(def.sector);
  }
  return [...seen];
})();

const AVAILABLE_SOURCES: readonly DataSource[] = (() => {
  const seen = new Set<DataSource>();
  for (const def of STORE_REGISTRY) {
    for (const source of def.sources) {
      seen.add(source);
    }
  }
  return [...seen];
})();

const SECTOR_FILTER_ALIASES: Readonly<Record<string, StoreSector>> = {
  groceries: "grocery",
  supermarket: "grocery",
  supermarkets: "grocery",
  pharmacies: "pharmacy",
  drugstore: "pharmacy",
  drugstores: "pharmacy",
  liquor: "alcohol",
  spirits: "alcohol",
};

const SOURCE_FILTER_ALIASES: Readonly<Record<string, DataSource>> = {
  "gamige.com": "gamige",
  "dazoge.info": "dazoge",
  myimpex: "impex",
  "myimpex.ge": "impex",
  "იმპექსი": "impex",
};

export function getAvailableStoreSectors(): StoreSector[] {
  return [...AVAILABLE_SECTORS];
}

export function getAvailableDataSources(): DataSource[] {
  return [...AVAILABLE_SOURCES];
}

export function normalizeSectorFilter(raw: string | undefined): string | null {
  if (!raw) {
    return null;
  }
  const normalized = normalizeStoreKey(raw);
  if (!normalized) {
    return null;
  }
  return SECTOR_FILTER_ALIASES[normalized] ?? normalized;
}

export function normalizeSourceFilter(raw: string | undefined): string | null {
  if (!raw) {
    return null;
  }
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/.*$/, "")
    .trim();
  if (!cleaned) {
    return null;
  }
  const alias = SOURCE_FILTER_ALIASES[cleaned];
  if (alias) {
    return alias;
  }
  if ((AVAILABLE_SOURCES as readonly string[]).includes(cleaned)) {
    return cleaned;
  }
  const withoutTld = cleaned.replace(/\.(com|info|ge|org|net)$/, "");
  if (
    withoutTld &&
    (AVAILABLE_SOURCES as readonly string[]).includes(withoutTld)
  ) {
    return withoutTld;
  }
  return cleaned;
}

export interface ListStoresResult {
  count: number;
  filters: {
    sector: string | null;
    source: string | null;
  };
  availableSectors: StoreSector[];
  availableSources: DataSource[];
  stores: Array<{
    canonicalName: string;
    englishName: string;
    sector: StoreSector;
    dazogeSlug: string | null;
    gamigeName: string | null;
    sources: DataSource[];
  }>;
  gamigeOnlySectors: StoreSector[];
  hints?: string[];
  note: string;
}

export function listStores(filters: {
  sector?: string;
  source?: string;
} = {}): ListStoresResult {
  const sectorFilter = normalizeSectorFilter(filters.sector);
  const sourceFilter = normalizeSourceFilter(filters.source);
  const availableSectors = getAvailableStoreSectors();
  const availableSources = getAvailableDataSources();

  const filtered = STORE_REGISTRY.filter((def) => {
    if (sectorFilter && def.sector !== sectorFilter) {
      return false;
    }
    if (
      sourceFilter &&
      !(def.sources as readonly string[]).includes(sourceFilter)
    ) {
      return false;
    }
    return true;
  }).map((def) => ({
    canonicalName: def.canonicalName,
    englishName: def.englishName,
    sector: def.sector,
    dazogeSlug: def.dazogeSlug ?? null,
    gamigeName: def.gamigeName ?? null,
    sources: [...def.sources],
  }));

  const hints: string[] = [];
  if (
    sectorFilter &&
    !(availableSectors as readonly string[]).includes(sectorFilter)
  ) {
    if ((GAMIGE_ONLY_SECTORS as readonly string[]).includes(sectorFilter)) {
      hints.push(
        `Sector '${sectorFilter}' is covered via search_products(store_type: '${sectorFilter}') without an enumerated chain registry.`,
      );
    } else {
      hints.push(
        `Unknown sector '${sectorFilter}'. Registered sectors: ${availableSectors.join(", ")} (plus unenumerated sectors: ${GAMIGE_ONLY_SECTORS.join(", ")}).`,
      );
    }
  }
  if (
    sourceFilter &&
    !(availableSources as readonly string[]).includes(sourceFilter)
  ) {
    hints.push(
      `Unknown source '${sourceFilter}'. Available sources: ${availableSources.join(", ")}.`,
    );
  }

  return {
    count: filtered.length,
    filters: {
      sector: sectorFilter,
      source: sourceFilter,
    },
    availableSectors,
    availableSources,
    stores: filtered,
    gamigeOnlySectors: [...GAMIGE_ONLY_SECTORS],
    ...(hints.length > 0 ? { hints } : {}),
    note:
      "All listed chains can be passed to `search_products` using Georgian name, English name, or slug. Additional stores in electronics, perfume, tires, construction, and restaurants are covered without an exhaustive registry here (pass `store_type` to `search_products`).",
  };
}
