import type { AnchorType } from '@keyif/scene-schema';
import type { ProductDims } from '../validation';

/**
 * AI-07 E9 (spec section 3.1): what a category means to the layout rules and the layout-quality metrics. The slugs are the exact
 * leaves of the seeded category tree (`apps/api/src/ai/propose/vocabulary.ts` `CATEGORY_TREE`); a test there iterates the tree
 * and the eval catalogue so a new slug is a visible decision. These tables are independent of the validator's `productKind`
 * (`validation.ts`): `CHAIR_CATEGORIES` is deliberately not extended, so `validateScene` and the editor are unaffected.
 */
export type LayoutKind =
  | 'wallHugging'
  | 'bed'
  | 'seating'
  | 'focal'
  | 'table'
  | 'tuckingSeat'
  | 'solidSeat'
  | 'rug'
  | 'lamp'
  | 'freeStanding';

export const LAYOUT_KIND_SLUGS: Readonly<Record<LayoutKind, readonly string[]>> = Object.freeze({
  wallHugging: [
    'gardirop',
    'dolap',
    'kitaplik',
    'vitrin',
    'tv-unitesi',
    'konsol-dresuar',
    'sifonyer',
    'ayakkabilik-portmanto',
    'makyaj-masasi',
    'calisma-masasi',
    'komodin',
    'mutfak-dolabi',
    'lavabo-dolabi',
    'buzdolabi',
    'camasir-makinesi',
    'kurutma-makinesi',
    'bulasik-makinesi',
    'su-sebili',
    'yatak-basligi',
  ],
  /** Head to the wall. */
  bed: ['yatak', 'ranza', 'cocuk-karyolasi', 'besik'],
  seating: ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer', 'armut-koltuk', 'puf'],
  /** `televizyon` only as a FLOOR item (see `layoutKinds`). */
  focal: ['tv-unitesi', 'televizyon'],
  table: ['yemek-masasi', 'toplanti-masasi', 'sehpa', 'yan-sehpa', 'calisma-masasi', 'bar-arabasi'],
  /** Validator kind `chair` (the validator also knows `bar-taburesi`, which is not in the tree). */
  tuckingSeat: ['sandalye', 'tabure'],
  /** Validator kind `solid`: keeps a positive gap to its table (spec 3.2). */
  solidSeat: ['calisma-koltugu', 'misafir-sandalyesi'],
  /** The validator also treats `kilim`, `paspas` and any FLOOR item up to 3 cm high as a rug (`productKind`). */
  rug: ['hali'],
  lamp: ['lambader', 'masa-lambasi'],
  freeStanding: [
    'yemek-masasi',
    'toplanti-masasi',
    'sehpa',
    'puf',
    'armut-koltuk',
    'bitki',
    'bar-arabasi',
    'bahce-mobilyasi',
  ],
});

/**
 * Bar stools (owner decision 5; AI-19 B): they stand in a row at a counter. A `beside` chain of them is never re-seated, and they
 * never join a dining or desk group through the kind tables (only through a model relation edge). Shared by `effective.ts`,
 * `groups.ts` and the API's host check.
 */
export const BAR_STOOLS: ReadonlySet<string> = new Set(['tabure', 'bar-taburesi']);

const KIND_OF = new Map<string, LayoutKind[]>();
for (const [kind, slugs] of Object.entries(LAYOUT_KIND_SLUGS) as [LayoutKind, readonly string[]][])
  for (const slug of slugs) KIND_OF.set(slug, [...(KIND_OF.get(slug) ?? []), kind]);

/** Slugs that appear in at least one row of `LAYOUT_KIND_SLUGS`. */
export const CLASSIFIED_LAYOUT_SLUGS: ReadonlySet<string> = new Set(KIND_OF.keys());

/** The heuristic for unlisted tall, shallow FLOOR products (spec 3.1); never applied to a listed slug. */
export const WALL_HUGGING_MIN_HEIGHT = 1.0;
export const WALL_HUGGING_MAX_DEPTH = 0.7;

/**
 * The layout kinds of one product in one anchor, sorted. A listed slug gets exactly its rows (`televizyon` is `focal` only on the
 * floor). An unlisted FLOOR product with `height >= 1.0 m` and `depth <= 0.7 m` is `wallHugging`; seats, seating and lamps are all
 * listed, so the heuristic can never reach them.
 */
export function layoutKinds(
  dims: Pick<ProductDims, 'categorySlug' | 'height' | 'depth'>,
  anchor: AnchorType,
): LayoutKind[] {
  const slug = dims.categorySlug ?? '';
  const listed = KIND_OF.get(slug);
  if (listed)
    return listed
      .filter((k) => !(k === 'focal' && slug === 'televizyon' && anchor !== 'FLOOR'))
      .sort();
  return anchor === 'FLOOR' &&
    dims.height >= WALL_HUGGING_MIN_HEIGHT &&
    dims.depth <= WALL_HUGGING_MAX_DEPTH
    ? ['wallHugging']
    : [];
}

/**
 * Free-standing items with no functional group partner (a dining table is the anchor of its seats, a plant has no group): never
 * floating in `floatingRatio`. Every other item, free-standing or not, needs a wall, a related item or a group partner nearby.
 */
export const FREE_STANDING_ALWAYS: ReadonlySet<string> = new Set([
  'yemek-masasi',
  'toplanti-masasi',
  'bitki',
  'bahce-mobilyasi',
]);

/**
 * AI-07 E9d (spec 5 E9d.1): the use zone of a FLOOR item, in its own frame (front = local +Z): the floor someone needs to open,
 * sit on, get into or walk around it. `front`/`back` strips span the item's width, `sides` strips its depth (corners are not
 * part of the zone). Solver-only: `validateScene` and the editor never read it.
 */
export interface UseZoneSpec {
  front?: number;
  back?: number;
  sides?: number;
}

/** Spec E9d.1, by exact slug. Beds come from the `bed` kind (each long side 0.6 m, foot 0.5 m). */
export const USE_ZONE_SLUGS: Readonly<Record<string, UseZoneSpec>> = Object.freeze({
  gardirop: { front: 0.7 },
  vitrin: { front: 0.7 },
  sifonyer: { front: 0.5 },
  komodin: { front: 0.5 },
  dolap: { front: 0.5 },
  'konsol-dresuar': { front: 0.5 },
  'tv-unitesi': { front: 0.5 },
  'calisma-masasi': { front: 0.8 },
  kanepe: { front: 0.45 },
  'moduler-kanepe': { front: 0.45 },
  koltuk: { front: 0.45 },
  berjer: { front: 0.45 },
  'yemek-masasi': { front: 0.6, back: 0.6, sides: 0.6 },
  'toplanti-masasi': { front: 0.6, back: 0.6, sides: 0.6 },
});
export const BED_USE_ZONE: UseZoneSpec = Object.freeze({ front: 0.5, sides: 0.6 });

/** The use zone of a product standing on the floor, or undefined (no zone: rugs, lamps, plants, seats, unlisted slugs). */
export function useZoneSpec(
  dims: Pick<ProductDims, 'categorySlug' | 'height' | 'depth'>,
  anchor: AnchorType,
): UseZoneSpec | undefined {
  if (anchor !== 'FLOOR') return undefined;
  const listed = USE_ZONE_SLUGS[dims.categorySlug ?? ''];
  if (listed) return listed;
  return layoutKinds(dims, anchor).includes('bed') ? BED_USE_ZONE : undefined;
}

type Side = { kinds?: readonly LayoutKind[]; slugs?: readonly string[] };
/**
 * The "share a group with" clause of `floatingRatio` (spec 6.1) from the kind tables, symmetric: seats with tables and desks,
 * nightstands with beds, coffee and side tables (and bar carts) with seating, poufs and armchairs with coffee tables. Measurement
 * only (E9a); E9c's group detection is a separate solver concern.
 */
export const GROUP_PARTNER_RULES: readonly (readonly [Side, Side])[] = Object.freeze([
  [{ kinds: ['tuckingSeat', 'solidSeat'] }, { kinds: ['table'] }],
  [{ slugs: ['komodin'] }, { kinds: ['bed'] }],
  [{ slugs: ['sehpa', 'yan-sehpa', 'bar-arabasi'] }, { kinds: ['seating'] }],
  [{ slugs: ['puf', 'armut-koltuk', 'koltuk', 'berjer'] }, { slugs: ['sehpa'] }],
]);

const matches = (side: Side, slug: string, kinds: readonly LayoutKind[]): boolean =>
  (side.slugs?.includes(slug) ?? false) || (side.kinds?.some((k) => kinds.includes(k)) ?? false);

/** Whether two items are group partners under `GROUP_PARTNER_RULES` (either direction). */
export function areGroupPartners(
  a: { slug: string; kinds: readonly LayoutKind[] },
  b: { slug: string; kinds: readonly LayoutKind[] },
): boolean {
  return GROUP_PARTNER_RULES.some(
    ([x, y]) =>
      (matches(x, a.slug, a.kinds) && matches(y, b.slug, b.kinds)) ||
      (matches(y, a.slug, a.kinds) && matches(x, b.slug, b.kinds)),
  );
}
