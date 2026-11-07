/**
 * CV2-16a overlays (spec §5): the CV2-16 additions to the pinned catalogue tables, kept in their own files so the pinned files
 * (`category-roles.json`, `canonical-leaves.json`, `seed-import-defaults.json`, `category-roles-bulk-r1.json`) and their shas
 * never change. Only the CV2-16 importers and the categories controller use this module; 05b/05f/attach keep the pinned tables.
 *
 * Exported ONLY through the `@keyif/catalog-manifest/cv216-overlays` subpath. It embeds the overlays and the base tables it
 * merges onto (`cv216-data.ts`, about 100 KB), never the seed data of `seed-data.ts`.
 */
import { z } from 'zod';
import { BULK_ROLES_SHA256 } from './a09-additions';
import {
  CV216_BASE_BULK_ROLES_BYTES,
  CV216_BASE_CANONICAL_LEAVES_BYTES,
  CV216_BASE_DEFAULTS_BYTES,
  CV216_BASE_ROLES_BYTES,
  CV216_CANONICAL_LEAVES_BYTES,
  CV216_DEFAULTS_BYTES,
  CV216_ROLES_BYTES,
  CV216_SOURCES_BYTES,
} from './cv216-data';
import { sha256, stableJson } from './identity';
import { CategoryRolesSchema, type CategoryRoles } from './schema';

/* ------------------------------------------------------------------- pins */

/** Raw-bytes sha256 of the four overlay files (`data/*-cv216.json`); a changed file fails closed. */
export const CV216_OVERLAY_PINS = Object.freeze({
  categoryRolesSha256: '4c2278f7426850a0347406aa2f90bd54bc1f674e997e6940fcc1031629cfe1e6',
  canonicalLeavesSha256: '3dd99c2871e71b453055c921ce627bdc383d50b61d854fed335fc7d0d2ff0f30',
  defaultsSha256: '79a2ab2671bff20535e39251c3fb5c839f77da1847fd3feba85659f1610d7d21',
  sourcesSha256: '04ed6a1a14213e9060bd9a00af862746a73b5f6c0c2143c628636465be279c20',
});
/**
 * Raw-bytes sha256 of the embedded base copies. Equal to `SEED_IMPORT_PINS.categoryRolesSha256 / canonicalLeavesSha256 /
 * defaultsSha256` and `BULK_ROLES_SHA256` (asserted by `cv216-overlays.test.ts`; repeated here because `seed-import` embeds the
 * seed data this entry must not load).
 */
export const CV216_BASE_PINS = Object.freeze({
  categoryRolesSha256: '2eb2704c4fe0034d3fdfdc045b5fbd83af5c1a390a3560d6dd557d0b2dff6fd9',
  canonicalLeavesSha256: '4ff6a88e6b0604266650a49e953209ffabb488ef1dac58cba7b0473e1dbbcf6c',
  defaultsSha256: 'e0b074d6e5a1bd67bb0522a773cb920f0c657c086ba4a2bdd26a118dc3ba591c',
  bulkRolesSha256: BULK_ROLES_SHA256,
});

/* ---------------------------------------------------------------- gating */

/** The CV2-16a root; its leaves are the overlay leaves whose parent it is (frozen in `catalog-cv216-tree-v1.json`). */
export const CV216_ROOT_SLUGS = Object.freeze(['tasarim-uygulamalari'] as const);
/** Owner 2026-11-02: a CV2-16a category is shown in the public tree only from this many cards (standalone products + families). */
export const CV216_MIN_VISIBLE = 2;

/* -------------------------------------------------------------- schemas */

const PRICE_UNITS = ['PIECE', 'METRE', 'M2', 'LITRE'] as const;
export type Cv216PriceUnit = (typeof PRICE_UNITS)[number];
const CV216_FIXTURE_TYPES = [
  'NONE',
  'CHANDELIER',
  'PENDANT',
  'SPOT',
  'LED_STRIP',
  'FLOOR_LAMP',
  'TABLE_LAMP',
  'SCONCE',
  'PANEL',
  'LINEAR',
] as const;
export type Cv216FixtureType = (typeof CV216_FIXTURE_TYPES)[number];
const PriceTry = z
  .strictObject({
    min: z.number().int().positive().multipleOf(50),
    max: z.number().int().positive().multipleOf(50),
  })
  .refine((p) => p.min <= p.max, 'Price range inverted');
export const Cv216DefaultsSchema = z.strictObject({
  schemaVersion: z.literal(1),
  revision: z.literal('cv2-16-defaults-1'),
  note: z.string().min(1),
  priceRoundingTry: z.literal(50),
  leaves: z.record(
    z.string(),
    z.strictObject({
      fixtureType: z.enum(CV216_FIXTURE_TYPES),
      priceUnit: z.enum(PRICE_UNITS),
      priceTry: PriceTry,
    }),
  ),
  fixtureTypeOverrides: z.record(z.string(), z.enum(CV216_FIXTURE_TYPES)),
  unitBands: z.record(
    z.string(),
    z.strictObject({ priceUnit: z.enum(PRICE_UNITS), priceTry: PriceTry }),
  ),
});
export type Cv216Defaults = z.infer<typeof Cv216DefaultsSchema>;
export const Cv216SourcesSchema = z.strictObject({
  schemaVersion: z.literal(1),
  revision: z.string().min(1),
  note: z.string().min(1),
  sources: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
        vendorSlug: z.string().regex(/^[a-z0-9-]{3,60}$/),
        licenceId: z.string().min(1),
        termsUrl: z.url({ protocol: /^https$/ }),
        attribution: z.string().min(1),
        kind: z.enum(['generated', 'cc0', 'cc-by']),
      }),
    )
    .min(1),
});
export type Cv216Source = z.infer<typeof Cv216SourcesSchema>['sources'][number];
/** Base defaults: only the fields `cv216Defaults` reads (the pinned schema itself lives in the `seed-import` entry). */
const BaseDefaultsSchema = z.object({
  leaves: z.record(
    z.string(),
    z.object({
      fixtureType: z.string(),
      priceTry: z.object({ min: z.number(), max: z.number() }),
    }),
  ),
});

/* --------------------------------------------------------------- loaders */

const need = (ok: boolean, code: string) => {
  if (!ok) throw new Error(code);
};
const pinned = (bytes: string, expected: string, code: string) => {
  need(sha256(bytes) === expected, code);
  return JSON.parse(bytes) as unknown;
};
/** The overlay files are canonical JSON (`stableJson`); a hand edit that only reformats still fails. */
const canonical = (bytes: string, expected: string, code: string) => {
  const value = pinned(bytes, expected, code);
  need(stableJson(value) === bytes, `${code}_not_canonical`);
  return value;
};

let cache: {
  roles: CategoryRoles;
  leaves: string[];
  defaults: Cv216Defaults;
  sources: Cv216Source[];
  base: {
    repository: CategoryRoles;
    'bulk-r1': CategoryRoles;
    leaves: string[];
    defaults: z.infer<typeof BaseDefaultsSchema>;
  };
} | null = null;
function load() {
  if (cache) return cache;
  const roles = CategoryRolesSchema.parse(
    canonical(
      CV216_ROLES_BYTES,
      CV216_OVERLAY_PINS.categoryRolesSha256,
      'cv216_overlay_pin_mismatch:roles',
    ),
  );
  const leaves = z
    .array(z.string())
    .parse(
      canonical(
        CV216_CANONICAL_LEAVES_BYTES,
        CV216_OVERLAY_PINS.canonicalLeavesSha256,
        'cv216_overlay_pin_mismatch:leaves',
      ),
    );
  const defaults = Cv216DefaultsSchema.parse(
    canonical(
      CV216_DEFAULTS_BYTES,
      CV216_OVERLAY_PINS.defaultsSha256,
      'cv216_overlay_pin_mismatch:defaults',
    ),
  );
  const sources = Cv216SourcesSchema.parse(
    canonical(
      CV216_SOURCES_BYTES,
      CV216_OVERLAY_PINS.sourcesSha256,
      'cv216_overlay_pin_mismatch:sources',
    ),
  ).sources;
  const base = {
    repository: CategoryRolesSchema.parse(
      pinned(
        CV216_BASE_ROLES_BYTES,
        CV216_BASE_PINS.categoryRolesSha256,
        'cv216_base_pin_mismatch:roles',
      ),
    ),
    'bulk-r1': CategoryRolesSchema.parse(
      pinned(
        CV216_BASE_BULK_ROLES_BYTES,
        CV216_BASE_PINS.bulkRolesSha256,
        'cv216_base_pin_mismatch:bulk_roles',
      ),
    ),
    leaves: z
      .array(z.string())
      .parse(
        pinned(
          CV216_BASE_CANONICAL_LEAVES_BYTES,
          CV216_BASE_PINS.canonicalLeavesSha256,
          'cv216_base_pin_mismatch:leaves',
        ),
      ),
    defaults: BaseDefaultsSchema.parse(
      pinned(
        CV216_BASE_DEFAULTS_BYTES,
        CV216_BASE_PINS.defaultsSha256,
        'cv216_base_pin_mismatch:defaults',
      ),
    ),
  };
  // The overlay covers exactly its own leaves, and the defaults name exactly the same leaves.
  need(
    JSON.stringify(Object.keys(roles).sort()) === JSON.stringify([...leaves].sort()) &&
      JSON.stringify(Object.keys(defaults.leaves).sort()) === JSON.stringify([...leaves].sort()),
    'cv216_overlay_leaves_mismatch',
  );
  for (const slug of [
    ...Object.keys(defaults.fixtureTypeOverrides),
    ...Object.keys(defaults.unitBands),
  ])
    need(
      Object.hasOwn(base.repository, slug) && !leaves.includes(slug),
      'cv216_override_not_pinned',
    );
  for (const slug of Object.keys(defaults.fixtureTypeOverrides))
    need(Object.hasOwn(base.defaults.leaves, slug), 'cv216_override_without_defaults');
  cache = { roles, leaves, defaults, sources, base };
  return cache;
}

/* ------------------------------------------------------------------- API */

export type Cv216RoleBase = 'repository' | 'bulk-r1';
/**
 * The named base table (`category-roles.json` or `category-roles-bulk-r1.json`) plus the overlay rows. Callers always name the
 * base. An overlay slug that the base already defines throws `overlay_redefines_pinned`.
 */
export function mergedRoles(base: Cv216RoleBase): CategoryRoles {
  const { roles, base: bases } = load();
  if (base !== 'repository' && base !== 'bulk-r1') throw new Error('cv216_unknown_base');
  const pinnedRoles = bases[base];
  for (const slug of Object.keys(roles))
    if (Object.hasOwn(pinnedRoles, slug)) throw new Error('overlay_redefines_pinned');
  return structuredClone({ ...pinnedRoles, ...roles });
}

/** Pinned canonical leaves ∪ overlay leaves (97 + 14 = 111), sorted by byte order. */
export function mergedCanonicalLeaves(): string[] {
  const { leaves, base } = load();
  return [...new Set([...base.leaves, ...leaves])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export interface Cv216LeafDefaults {
  fixtureType: Cv216FixtureType;
  priceUnit: Cv216PriceUnit;
  priceTry: { min: number; max: number };
}
/**
 * Importer defaults of a leaf for the CV2-16 importers: the overlay leaf, else its `unitBands` row (fixture NONE), else the pinned
 * row with `fixtureTypeOverrides` applied (unit PIECE). Throws `defaults_category_missing` for an unknown leaf.
 */
export function cv216Defaults(slug: string): Cv216LeafDefaults {
  const { defaults, base } = load();
  if (Object.hasOwn(defaults.leaves, slug)) return structuredClone(defaults.leaves[slug]!);
  if (Object.hasOwn(defaults.unitBands, slug)) {
    const band = defaults.unitBands[slug]!;
    return { fixtureType: 'NONE', priceUnit: band.priceUnit, priceTry: { ...band.priceTry } };
  }
  if (Object.hasOwn(base.defaults.leaves, slug)) {
    const row = base.defaults.leaves[slug]!;
    const fixtureType = (
      Object.hasOwn(defaults.fixtureTypeOverrides, slug)
        ? defaults.fixtureTypeOverrides[slug]
        : row.fixtureType
    ) as Cv216FixtureType;
    return { fixtureType, priceUnit: 'PIECE', priceTry: { ...row.priceTry } };
  }
  throw new Error('defaults_category_missing');
}

/** Pinned leaves whose CV2-16 importer fixture type differs from the pinned default (`panel-armatur` → PANEL). */
export function cv216FixtureTypeOverrides(): Readonly<Record<string, Cv216FixtureType>> {
  return Object.freeze({ ...load().defaults.fixtureTypeOverrides });
}

/** The CV2-16 source list (`sources-cv216.json`). */
export function cv216Sources(): Cv216Source[] {
  return structuredClone(load().sources);
}

/** The 15 CV2-16a categories the public tree shows only from `CV216_MIN_VISIBLE` cards: the root and the 14 overlay leaves. */
export const CV216_GATED_SLUGS: ReadonlySet<string> = new Set([
  ...CV216_ROOT_SLUGS,
  ...(JSON.parse(CV216_CANONICAL_LEAVES_BYTES) as string[]),
]);
