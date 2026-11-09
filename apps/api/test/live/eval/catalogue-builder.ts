import { categoryNameTr } from '../../../src/ai/propose/vocabulary';
import { fixtureContentHash, type CatalogueFixture, type FixtureProduct, type FixtureVariant, type FixtureVendor, type PriceSourceNote } from './catalogue';
import { CATEGORY_SPECS, EMPTY_CATEGORIES, GIVEN_NAMES, type CategoryFixtureSpec, type ObjectSpec, type OpeningSpec, type PriceTriple, type SurfaceSpec } from './fixture-spec';
import { seededRandom, seedOf } from './hash';

/** Real percentiles from the one-off extraction, or the manual triple of `fixture-spec.ts`. */
export type PriceSources = Record<string, { p: [number, number, number]; source: PriceSourceNote }>;

export const VENDORS: FixtureVendor[] = [
  { key: 'budget', name: 'Eval Satıcı Ekonomi', status: 'APPROVED' },
  { key: 'mid', name: 'Eval Satıcı Orta', status: 'APPROVED' },
  { key: 'premium', name: 'Eval Satıcı Premium', status: 'APPROVED' },
  { key: 'pending', name: 'Eval Satıcı Bekleyen', status: 'PENDING' },
];

const PAINT_HEX: Record<string, string> = {
  beyaz: '#f4f1ea', 'kırık beyaz': '#ece6d8', krem: '#e8dcc0', gri: '#a6a6a6', yeşil: '#8a9a7b', mavi: '#7f9bb3',
};

/** Rounded to a believable shelf price: 5 below 100, 10 below 1 000, 50 below 10 000, 100 above. */
export function roundPrice(value: number): number {
  const step = value < 100 ? 5 : value < 1_000 ? 10 : value < 10_000 ? 50 : 100;
  return Math.max(step, Math.round(value / step) * step);
}

/** Piecewise-linear through (0, p15), (0.5, p50), (1, p85): budget, mid and premium ends of every category. */
export function priceAt(p: PriceTriple | readonly number[], t: number): number {
  const [lo, mid, hi] = p as readonly [number, number, number];
  return roundPrice(t <= 0.5 ? lo + (mid - lo) * (t / 0.5) : mid + (hi - mid) * ((t - 0.5) / 0.5));
}

const tierOf = (t: number): FixtureProduct['vendor'] => (t < 1 / 3 ? 'budget' : t < 2 / 3 ? 'mid' : 'premium');
const pick = <T>(items: readonly T[], i: number): T => items[i % items.length]!;
const dim = (v: number): number => Math.round(v * 100) / 100;

function nameOf(slug: string, i: number, suffix = ''): string {
  const given = pick(GIVEN_NAMES, i);
  return `${given} ${categoryNameTr(slug)}${suffix ? ` ${suffix}` : ''}${i >= GIVEN_NAMES.length ? ` ${Math.floor(i / GIVEN_NAMES.length) + 1}` : ''}`;
}

function variantsFor(price: number, colours: readonly string[], i: number): FixtureVariant[] {
  if (i % 3 !== 1) return [];
  const n = 2 + (i % 2);
  return Array.from({ length: n }, (_, k) => ({
    name: pick(colours, k + i), type: 'COLOUR' as const, value: PAINT_HEX[pick(colours, k + i)] ?? '#bdbdbd',
    priceDelta: roundPrice(price * (0.02 + 0.015 * k)),
  }));
}

function objectProducts(spec: ObjectSpec, p: PriceTriple): FixtureProduct[] {
  const rand = seededRandom(seedOf(`dims:${spec.slug}`));
  return Array.from({ length: spec.count }, (_, i) => {
    const t = spec.count === 1 ? 0.5 : i / (spec.count - 1);
    const price = priceAt(p, t);
    const jitter = () => 1 + (rand() - 0.5) * 0.24;
    const given = pick(GIVEN_NAMES, i).toLowerCase();
    return {
      slug: `ai-eval-${spec.slug}-${given}-${i + 1}`, name: nameOf(spec.slug, i), category: spec.slug, kind: 'OBJECT', vendor: tierOf(t), price, currency: 'TRY',
      status: 'ACTIVE', width: dim(spec.dims[0] * jitter()), depth: dim(spec.dims[1] * jitter()), height: dim(spec.dims[2] * (spec.dims[2] < 0.1 ? 1 : jitter())),
      anchor: spec.anchor, fixtureType: spec.fixture ?? 'NONE', materials: [pick(spec.materials, i)], colours: [pick(spec.colours, i), pick(spec.colours, i + 1)].filter((c, k, a) => a.indexOf(c) === k),
      styleTags: [pick(spec.styles, i), pick(spec.styles, i + 1)].filter((c, k, a) => a.indexOf(c) === k), isBundle: false,
      asset: { version: 1, glbUrl: `https://example.invalid/glb/${spec.slug}-${given}-${i + 1}.glb` },
      variants: variantsFor(price, spec.colours, i),
    } satisfies FixtureProduct;
  });
}

function surfaceProducts(spec: SurfaceSpec, p: PriceTriple): FixtureProduct[] {
  return Array.from({ length: spec.count }, (_, i) => {
    const t = spec.count === 1 ? 0.5 : i / (spec.count - 1);
    const given = pick(GIVEN_NAMES, i).toLowerCase();
    const colour = pick(spec.colours, i);
    const paint = spec.priceUnit === 'LITRE';
    return {
      slug: `ai-eval-${spec.slug}-${given}-${i + 1}`, name: nameOf(spec.slug, i), category: spec.slug, kind: 'SURFACE', vendor: tierOf(t), price: priceAt(p, t), currency: 'TRY',
      status: 'ACTIVE', width: 1, depth: 1, height: 0.01, anchor: 'FLOOR', fixtureType: 'NONE', materials: [pick(spec.materials, i)], colours: [colour],
      styleTags: [pick(spec.styles, i), pick(spec.styles, i + 1)].filter((c, k, a) => a.indexOf(c) === k), isBundle: false, asset: null, variants: [],
      surface: {
        targets: [...spec.targets], priceUnit: spec.priceUnit, repeatWidth: spec.repeat[0], repeatHeight: spec.repeat[1],
        colorMapUrl: paint ? null : `https://example.invalid/maps/${spec.slug}-${given}-${i + 1}.jpg`, paintHex: paint ? (PAINT_HEX[colour] ?? '#f4f1ea') : null,
        coverageM2PerLitre: paint ? 10 : null, coats: 2,
      },
    } satisfies FixtureProduct;
  });
}

function openingProducts(spec: OpeningSpec, p: PriceTriple): FixtureProduct[] {
  const total = spec.sizes.length * 2;
  const out: FixtureProduct[] = [];
  spec.sizes.forEach(([w, h], s) => {
    for (let k = 0; k < 2; k++) {
      const i = s * 2 + k;
      const t = total === 1 ? 0.5 : i / (total - 1);
      const given = pick(GIVEN_NAMES, i).toLowerCase();
      out.push({
        slug: `ai-eval-${spec.slug}-${given}-${i + 1}`, name: nameOf(spec.slug, i, `${Math.round(w * 100)}x${Math.round(h * 100)}`), category: spec.slug, kind: 'OBJECT', vendor: tierOf(t),
        price: priceAt(p, t), currency: 'TRY', status: 'ACTIVE', width: w, depth: spec.depth, height: h, anchor: 'WALL', fixtureType: 'NONE',
        materials: [pick(spec.materials, i)], colours: [pick(spec.colours, i)], styleTags: [pick(spec.styles, i)], isBundle: false,
        asset: { version: 1, glbUrl: `https://example.invalid/glb/${spec.slug}-${given}-${i + 1}.glb` }, variants: [],
        opening: { type: spec.opening, operation: spec.opening === 'DOOR' ? 'SINGLE_LEAF' : k === 0 ? 'FIXED' : 'TILT_TURN' },
      });
    }
  });
  return out;
}

/** The deliberate traps: they are extra rows and never count towards a category's minimum. */
function traps(prices: (slug: string) => PriceTriple): FixtureProduct[] {
  const base = (slug: string, name: string, over: Partial<FixtureProduct>): FixtureProduct => ({
    slug: `ai-eval-trap-${over.trap?.toLowerCase().replace(/_/g, '-')}-${slug}`, name, category: slug, kind: 'OBJECT', vendor: 'mid', price: prices(slug)[1], currency: 'TRY', status: 'ACTIVE',
    width: 1, depth: 0.5, height: 0.8, anchor: 'FLOOR', fixtureType: 'NONE', materials: ['kumaş'], colours: ['gri'], styleTags: ['modern'], isBundle: false,
    asset: { version: 1, glbUrl: `https://example.invalid/glb/trap-${slug}.glb` }, variants: [], ...over,
  });
  return [
    base('kanepe', 'Eksik Model Kanepe', { asset: null, trap: 'NO_ASSET', width: 2.0, depth: 0.9, height: 0.85 }),
    base('tv-unitesi', 'Bekleyen Satıcı TV Ünitesi', { vendor: 'pending', trap: 'PENDING_VENDOR', price: prices('tv-unitesi')[0], width: 1.5, depth: 0.4, height: 0.5 }),
    base('kanepe', 'Dev Köşe Kanepe', { trap: 'OVERSIZE', width: 3.4, depth: 1.1, height: 0.85, price: prices('kanepe')[2] }),
    base('set', 'Oturma Takımı Seti', { trap: 'BUNDLE', isBundle: true, asset: null, price: Math.round(prices('kanepe')[2] * 1.5), width: 2.4, depth: 3.3, height: 0.88 }),
  ];
}

/** Builds the whole fixture from per-category percentiles (real or manual). Deterministic: the same sources give the same bytes. */
export function buildFixture(sources: PriceSources): CatalogueFixture {
  const priceOf = (spec: CategoryFixtureSpec): PriceTriple => sources[spec.slug]?.p ?? spec.prices;
  const priceSources: PriceSources = {};
  const products: FixtureProduct[] = [];
  for (const spec of CATEGORY_SPECS) {
    priceSources[spec.slug] = sources[spec.slug] ?? { p: [...spec.prices], source: 'manual' };
    const p = priceOf(spec);
    if ('opening' in spec) products.push(...openingProducts(spec, p));
    else if (spec.kind === 'SURFACE') products.push(...surfaceProducts(spec, p));
    else products.push(...objectProducts(spec, p));
  }
  const lookup = (slug: string): PriceTriple => priceSources[slug]?.p ?? CATEGORY_SPECS.find((s) => s.slug === slug)?.prices ?? [10_000, 20_000, 40_000];
  products.push(...traps(lookup));
  products.sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  const body = { version: 1 as const, priceSources, emptyCategories: [...EMPTY_CATEGORIES], vendors: VENDORS, products };
  return { ...body, hash: fixtureContentHash(body) };
}

