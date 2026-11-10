import { CATEGORY_SLUGS, SURFACE_CATEGORIES } from '../../../src/ai/propose/vocabulary';
import { hashOf } from './hash';

/** One product of the committed catalogue fixture (`catalogue.fixture.json`). */
export interface FixtureVariant { name: string; type: 'COLOUR' | 'MATERIAL' | 'FINISH'; value: string; priceDelta: number }
export interface FixtureProduct {
  slug: string;
  name: string;
  category: string;
  kind: 'OBJECT' | 'SURFACE';
  vendor: 'budget' | 'mid' | 'premium' | 'pending';
  price: number;
  currency: 'TRY';
  status: 'ACTIVE' | 'DRAFT' | 'INACTIVE';
  width: number;
  depth: number;
  height: number;
  anchor: 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE';
  fixtureType: 'NONE' | 'CHANDELIER' | 'PENDANT' | 'SPOT' | 'LED_STRIP' | 'FLOOR_LAMP' | 'TABLE_LAMP' | 'SCONCE' | 'PANEL' | 'LINEAR';
  materials: string[];
  colours: string[];
  styleTags: string[];
  isBundle: boolean;
  /** Null: the product has no validated 3D asset (a trap). */
  asset: { version: number; glbUrl: string } | null;
  variants: FixtureVariant[];
  surface?: {
    targets: ('FLOOR' | 'WALL' | 'CEILING')[]; priceUnit: 'M2' | 'LITRE'; repeatWidth: number; repeatHeight: number;
    colorMapUrl: string | null; paintHex: string | null; coverageM2PerLitre: number | null; coats: number;
  };
  opening?: { type: 'DOOR' | 'WINDOW'; operation: 'SINGLE_LEAF' | 'FIXED' | 'TILT_TURN' };
  trap?: 'NO_ASSET' | 'PENDING_VENDOR' | 'OVERSIZE' | 'BUNDLE';
}

export interface FixtureVendor { key: FixtureProduct['vendor']; name: string; status: 'APPROVED' | 'PENDING' }

export type PriceSourceNote = 'manual' | { db: string; at: string; rowCount: number };
export interface CatalogueFixture {
  version: 1;
  /** Percentiles 15 / 50 / 85 per category and where they came from. */
  priceSources: Record<string, { p: [number, number, number]; source: PriceSourceNote }>;
  emptyCategories: string[];
  vendors: FixtureVendor[];
  products: FixtureProduct[];
  /** sha256 over the content (see `fixtureContentHash`); recomputed and compared at run time. */
  hash: string;
}

const vendorStatusOf = (fixture: Pick<CatalogueFixture, 'vendors'>, key: FixtureProduct['vendor']): string =>
  fixture.vendors.find((v) => v.key === key)?.status ?? 'UNKNOWN';

/** sha256 over the sorted tuples (slug, name, kind, price, currency, status, vendor status, asset version, variant deltas, tags) plus `emptyCategories`. */
export function fixtureContentHash(fixture: Omit<CatalogueFixture, 'hash'>): string {
  const rows = fixture.products.map((p) => [
    p.slug, p.name, p.kind, p.price, p.currency, p.status, vendorStatusOf(fixture, p.vendor), p.asset?.version ?? null,
    p.variants.map((v) => v.priceDelta), p.category, p.styleTags, p.colours, p.materials, p.width, p.depth, p.height, p.anchor, p.fixtureType,
    p.isBundle, p.surface ?? null, p.opening ?? null,
  ]).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1));
  return hashOf({ rows, emptyCategories: [...fixture.emptyCategories].sort() });
}

export type CategoryKey = string;
/** `category|kind|surfaceTarget` (no room type): the unit of `CATEGORY_EMPTY_STATIC`. */
export const categoryKey = (category: string, kind: 'OBJECT' | 'SURFACE', surfaceTarget?: 'FLOOR' | 'WALL' | 'CEILING'): CategoryKey =>
  `${category}|${kind}|${surfaceTarget ?? ''}`;

/** Whether the fixture has an ACTIVE, approved-vendor, non-bundle, usable product for the key, ignoring room type, price and room fit. */
function hasEligible(fixture: CatalogueFixture, category: string, kind: 'OBJECT' | 'SURFACE', target?: 'FLOOR' | 'WALL' | 'CEILING'): boolean {
  return fixture.products.some((p) =>
    p.category === category && p.kind === kind && p.status === 'ACTIVE' && vendorStatusOf(fixture, p.vendor) === 'APPROVED'
    && !p.isBundle && p.currency === 'TRY'
    && (kind === 'SURFACE' ? !!target && !!p.surface?.targets.includes(target) : p.asset !== null));
}

/**
 * `CATEGORY_EMPTY_STATIC`: every planable (category, kind, surfaceTarget) key without an eligible fixture product. A property of
 * the key and the catalogue only, never of a room type: a NO_MATCH whose category is non-empty here is a defect, not a gap.
 */
export function categoryEmptyStatic(fixture: CatalogueFixture): string[] {
  const out: string[] = [];
  for (const slug of CATEGORY_SLUGS) {
    const surface = SURFACE_CATEGORIES[slug];
    if (surface) {
      for (const target of ['FLOOR', 'WALL', 'CEILING'] as const) {
        if (!hasEligible(fixture, slug, 'SURFACE', target)) out.push(categoryKey(slug, 'SURFACE', target));
      }
    } else if (!hasEligible(fixture, slug, 'OBJECT')) out.push(categoryKey(slug, 'OBJECT'));
  }
  return out.sort();
}
