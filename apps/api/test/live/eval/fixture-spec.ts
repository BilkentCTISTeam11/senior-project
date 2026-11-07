import type { AnchorType, FixtureType } from '../../../src/generated/prisma/client';

/**
 * What the catalogue fixture contains, category by category (AI-07 "Fixture content rules"). `prices` are the manual
 * percentiles (15 / 50 / 85) used when `extract-prices.ts` has no real rows for the category; unit is TRY per product, per m2
 * for M2 surfaces and per litre for paint. Names are synthetic (a given name + the category name) so nothing is copied and no
 * name leaks a style hint.
 */
export type PriceTriple = readonly [number, number, number];

export interface ObjectSpec {
  slug: string;
  kind: 'OBJECT';
  count: number;
  prices: PriceTriple;
  /** width, depth, height in metres. */
  dims: readonly [number, number, number];
  anchor: AnchorType;
  fixture?: FixtureType;
  styles: readonly string[];
  materials: readonly string[];
  colours: readonly string[];
}
export interface SurfaceSpec {
  slug: string;
  kind: 'SURFACE';
  count: number;
  prices: PriceTriple;
  targets: readonly ('FLOOR' | 'WALL' | 'CEILING')[];
  priceUnit: 'M2' | 'LITRE';
  repeat: readonly [number, number];
  styles: readonly string[];
  materials: readonly string[];
  colours: readonly string[];
}
export interface OpeningSpec {
  slug: 'kapi' | 'pencere';
  kind: 'OBJECT';
  opening: 'DOOR' | 'WINDOW';
  prices: PriceTriple;
  /** Frame sizes (width, height) of the six template rooms' doors and windows; each one gets two products. */
  sizes: readonly (readonly [number, number])[];
  depth: number;
  styles: readonly string[];
  materials: readonly string[];
  colours: readonly string[];
}
export type CategoryFixtureSpec = ObjectSpec | SurfaceSpec | OpeningSpec;

const obj = (
  slug: string, count: number, prices: PriceTriple, dims: readonly [number, number, number], anchor: AnchorType,
  styles: readonly string[], materials: readonly string[], colours: readonly string[], fixture?: FixtureType,
): ObjectSpec => ({ slug, kind: 'OBJECT', count, prices, dims, anchor, styles, materials, colours, ...(fixture ? { fixture } : {}) });

/** Thin categories get at least five ACTIVE products (a short list overstates window misses: CANDIDATE_LIMIT and PRICE_ASC). */
export const THIN_CATEGORIES = ['kanepe', 'sehpa', 'hali', 'avize-sarkit', 'lambader', 'yatak', 'yemek-masasi'] as const;

export const CATEGORY_SPECS: readonly CategoryFixtureSpec[] = [
  obj('kanepe', 6, [18_000, 42_000, 88_000], [2.1, 0.92, 0.84], 'FLOOR', ['modern', 'sandinavyan', 'minimalist', 'klasik'], ['kumaş', 'kadife', 'keten'], ['gri', 'bej', 'antrasit', 'yeşil']),
  obj('koltuk', 3, [11_000, 22_000, 46_000], [0.85, 0.88, 0.86], 'FLOOR', ['modern', 'vintage', 'bohem'], ['kumaş', 'kadife'], ['hardal', 'gri', 'mavi']),
  obj('berjer', 3, [9_000, 17_500, 38_000], [0.76, 0.8, 0.85], 'FLOOR', ['klasik', 'sandinavyan', 'bohem'], ['keten', 'ceviz'], ['bej', 'kum', 'yeşil']),
  obj('puf', 3, [1_800, 3_600, 8_500], [0.55, 0.55, 0.42], 'FLOOR', ['modern', 'bohem', 'japandi'], ['kumaş', 'hasır'], ['krem', 'terracotta', 'gri']),
  obj('sehpa', 6, [3_800, 9_500, 21_000], [1.0, 0.6, 0.41], 'FLOOR', ['modern', 'sandinavyan', 'japandi', 'endüstriyel'], ['meşe', 'metal', 'mermer'], ['doğal meşe', 'mat siyah', 'beyaz']),
  obj('yan-sehpa', 3, [1_900, 4_200, 9_800], [0.5, 0.5, 0.55], 'FLOOR', ['modern', 'minimalist', 'endüstriyel'], ['metal', 'meşe'], ['mat siyah', 'meşe', 'pirinç']),
  obj('yemek-masasi', 5, [9_500, 22_000, 52_000], [1.8, 0.92, 0.76], 'FLOOR', ['modern', 'rustik', 'endüstriyel', 'sandinavyan'], ['masif meşe', 'metal', 'kontrplak'], ['doğal meşe', 'ceviz', 'beyaz']),
  obj('sandalye', 4, [1_400, 3_200, 7_500], [0.47, 0.52, 0.84], 'FLOOR', ['modern', 'japandi', 'klasik'], ['kumaş', 'gürgen'], ['bej', 'gri', 'ceviz']),
  obj('calisma-masasi', 3, [4_500, 9_800, 21_000], [1.3, 0.65, 0.75], 'FLOOR', ['modern', 'minimalist', 'endüstriyel'], ['meşe', 'metal'], ['beyaz', 'doğal meşe', 'mat siyah']),
  obj('calisma-koltugu', 3, [3_200, 7_800, 18_500], [0.62, 0.64, 1.1], 'FLOOR', ['modern', 'minimalist'], ['file', 'deri'], ['siyah', 'gri', 'antrasit']),
  obj('tabure', 3, [900, 2_100, 5_200], [0.38, 0.38, 0.65], 'FLOOR', ['modern', 'endüstriyel', 'rustik'], ['metal', 'ahşap'], ['mat siyah', 'doğal ahşap', 'beyaz']),
  obj('misafir-sandalyesi', 3, [1_700, 3_600, 7_800], [0.5, 0.52, 0.85], 'FLOOR', ['modern', 'klasik'], ['kumaş', 'metal'], ['gri', 'bej', 'mavi']),
  obj('yatak', 5, [14_000, 31_000, 72_000], [1.75, 2.15, 1.05], 'FLOOR', ['modern', 'sandinavyan', 'klasik', 'minimalist'], ['kumaş', 'ceviz', 'kadife'], ['gri', 'bej', 'antrasit']),
  obj('komodin', 3, [1_900, 4_300, 9_500], [0.45, 0.4, 0.54], 'FLOOR', ['modern', 'sandinavyan', 'klasik'], ['meşe', 'ceviz'], ['doğal meşe', 'ceviz', 'beyaz']),
  obj('gardirop', 3, [11_000, 24_000, 55_000], [2.2, 0.62, 2.18], 'FLOOR', ['modern', 'minimalist', 'klasik'], ['mdf', 'meşe'], ['beyaz', 'doğal meşe', 'antrasit']),
  obj('sifonyer', 3, [5_500, 12_500, 27_000], [0.9, 0.45, 1.1], 'FLOOR', ['modern', 'klasik', 'sandinavyan'], ['mdf', 'ceviz'], ['beyaz', 'ceviz', 'bej']),
  obj('makyaj-masasi', 3, [3_800, 8_500, 18_000], [1.0, 0.45, 0.78], 'FLOOR', ['modern', 'klasik', 'minimalist'], ['mdf', 'meşe'], ['beyaz', 'krem', 'ceviz']),
  obj('yatak-basligi', 3, [2_400, 5_200, 12_500], [1.7, 0.08, 1.0], 'FLOOR', ['modern', 'klasik', 'sandinavyan'], ['kumaş', 'kadife'], ['gri', 'bej', 'yeşil']),
  obj('tv-unitesi', 5, [5_800, 12_500, 29_000], [1.6, 0.42, 0.52], 'FLOOR', ['modern', 'minimalist', 'sandinavyan'], ['mdf', 'meşe'], ['beyaz', 'doğal meşe', 'antrasit']),
  obj('kitaplik', 3, [3_200, 7_800, 17_500], [1.1, 0.34, 1.88], 'FLOOR', ['endüstriyel', 'modern', 'rustik'], ['metal', 'meşe'], ['mat siyah', 'meşe', 'beyaz']),
  obj('konsol-dresuar', 3, [4_400, 9_800, 22_000], [1.2, 0.4, 0.82], 'FLOOR', ['klasik', 'modern', 'country'], ['ceviz', 'mdf'], ['ceviz', 'beyaz', 'kırık beyaz']),
  obj('vitrin', 3, [6_500, 14_500, 33_000], [1.0, 0.4, 1.8], 'FLOOR', ['klasik', 'modern'], ['cam', 'meşe'], ['ceviz', 'beyaz', 'siyah']),
  obj('dolap', 3, [3_800, 8_200, 19_000], [0.9, 0.45, 1.8], 'FLOOR', ['modern', 'minimalist', 'country'], ['mdf', 'meşe'], ['beyaz', 'bej', 'doğal meşe']),
  obj('ayakkabilik-portmanto', 3, [2_200, 5_000, 11_000], [0.9, 0.35, 1.2], 'FLOOR', ['modern', 'minimalist'], ['mdf', 'metal'], ['beyaz', 'antrasit', 'meşe']),
  obj('duvar-rafi', 3, [700, 1_800, 4_500], [0.9, 0.2, 0.05], 'WALL', ['modern', 'minimalist', 'rustik'], ['meşe', 'metal'], ['doğal meşe', 'beyaz', 'mat siyah']),
  obj('hali', 5, [4_800, 14_500, 38_000], [2.0, 1.4, 0.02], 'FLOOR', ['modern', 'bohem', 'sandinavyan', 'klasik'], ['yün', 'viskon', 'pamuk'], ['bej', 'gri', 'terracotta', 'krem']),
  obj('perde', 3, [1_100, 2_800, 7_200], [1.6, 0.08, 2.3], 'WALL', ['modern', 'klasik', 'sandinavyan'], ['keten', 'polyester'], ['krem', 'gri', 'bej']),
  obj('stor', 3, [600, 1_500, 3_800], [1.2, 0.06, 1.6], 'WALL', ['modern', 'minimalist'], ['polyester', 'bambu'], ['beyaz', 'krem', 'gri']),
  obj('tablo', 3, [700, 1_900, 5_200], [0.8, 0.04, 0.6], 'WALL', ['modern', 'minimalist', 'vintage'], ['kanvas', 'meşe'], ['bej', 'mavi', 'gri']),
  obj('vazo-obje', 3, [300, 750, 1_900], [0.25, 0.25, 0.4], 'SURFACE', ['modern', 'bohem', 'japandi'], ['seramik', 'cam'], ['beyaz', 'terracotta', 'mavi']),
  obj('duvar-saati', 3, [450, 1_100, 2_800], [0.45, 0.05, 0.45], 'WALL', ['modern', 'vintage', 'endüstriyel'], ['metal', 'ahşap'], ['mat siyah', 'pirinç', 'beyaz']),
  obj('avize-sarkit', 5, [2_400, 7_800, 21_000], [0.6, 0.6, 0.6], 'CEILING', ['modern', 'endüstriyel', 'klasik', 'sandinavyan'], ['cam', 'metal'], ['mat siyah', 'pirinç', 'beyaz'], 'PENDANT'),
  obj('plafonyer', 3, [800, 1_900, 4_800], [0.45, 0.45, 0.14], 'CEILING', ['modern', 'minimalist'], ['metal', 'opal'], ['beyaz', 'mat siyah', 'opal'], 'NONE'),
  obj('spot', 3, [150, 380, 950], [0.1, 0.1, 0.08], 'CEILING', ['modern', 'minimalist', 'endüstriyel'], ['alüminyum'], ['beyaz', 'mat siyah', 'pirinç'], 'SPOT'),
  obj('lambader', 5, [1_600, 4_400, 11_500], [0.45, 0.45, 1.65], 'FLOOR', ['modern', 'endüstriyel', 'japandi', 'sandinavyan'], ['metal', 'keten'], ['mat siyah', 'pirinç', 'beyaz'], 'FLOOR_LAMP'),
  obj('masa-lambasi', 3, [500, 1_300, 3_400], [0.28, 0.28, 0.46], 'SURFACE', ['modern', 'vintage', 'sandinavyan'], ['seramik', 'keten'], ['beyaz', 'bej', 'pirinç'], 'TABLE_LAMP'),
  obj('duvar-aplik', 3, [650, 1_700, 4_200], [0.18, 0.24, 0.42], 'WALL', ['modern', 'klasik', 'vintage'], ['pirinç', 'opal'], ['pirinç', 'mat siyah', 'beyaz'], 'SCONCE'),
  {
    slug: 'parke', kind: 'SURFACE', count: 4, prices: [180, 380, 900], targets: ['FLOOR'], priceUnit: 'M2', repeat: [1.2, 0.19],
    styles: ['modern', 'rustik', 'sandinavyan'], materials: ['laminat', 'meşe'], colours: ['doğal meşe', 'ceviz', 'açık meşe', 'gri'],
  },
  {
    slug: 'boya', kind: 'SURFACE', count: 6, prices: [330, 520, 900], targets: ['WALL', 'CEILING'], priceUnit: 'LITRE', repeat: [1, 1],
    styles: ['modern', 'minimalist', 'klasik'], materials: ['akrilik'], colours: ['beyaz', 'kırık beyaz', 'krem', 'gri', 'yeşil', 'mavi'],
  },
  {
    slug: 'duvar-kagidi', kind: 'SURFACE', count: 2, prices: [120, 260, 520], targets: ['WALL'], priceUnit: 'M2', repeat: [0.53, 1.05],
    styles: ['modern', 'bohem'], materials: ['vinil'], colours: ['bej', 'yeşil'],
  },
  {
    slug: 'fayans', kind: 'SURFACE', count: 2, prices: [220, 420, 900], targets: ['WALL', 'FLOOR'], priceUnit: 'M2', repeat: [0.6, 0.6],
    styles: ['modern', 'minimalist'], materials: ['seramik'], colours: ['beyaz', 'gri'],
  },
  {
    slug: 'kapi', kind: 'OBJECT', opening: 'DOOR', prices: [3_200, 6_500, 14_000], depth: 0.045,
    sizes: [[0.9, 2.1], [0.95, 2.1], [1.0, 2.1], [1.1, 2.1]], styles: ['modern', 'minimalist', 'klasik'], materials: ['mdf lake', 'meşe kaplama'], colours: ['beyaz', 'ceviz', 'antrasit'],
  },
  {
    slug: 'pencere', kind: 'OBJECT', opening: 'WINDOW', prices: [4_800, 9_500, 24_000], depth: 0.065,
    sizes: [[1.4, 1.25], [1.5, 1.2], [1.8, 1.3], [2.0, 1.3], [2.4, 1.35]], styles: ['modern', 'minimalist', 'klasik'], materials: ['pvc', 'alüminyum'], colours: ['beyaz', 'antrasit'],
  },
];

/** Leaf categories that deliberately hold no ACTIVE product: the only source of `PARTIAL_OK` briefs and `CATEGORY_EMPTY_STATIC`. */
export const EMPTY_CATEGORIES = ['bitki', 'ayna'] as const;

/** Given names for the synthetic product names; the series number keeps every name unique. */
export const GIVEN_NAMES = ['Lora', 'Mira', 'Tano', 'Evra', 'Sora', 'Nila', 'Dora', 'Kiva', 'Rena', 'Zela', 'Orin', 'Pela', 'Vena', 'Ulia'] as const;
