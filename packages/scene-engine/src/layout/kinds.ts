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
 * When a free-standing item counts as "with its group present" for `floatingRatio` (spec 6.1). An empty list: the item is a
 * group anchor itself (a dining table) or has no group (a plant) and is always exempt. Otherwise another placed FLOOR item of one
 * of these kinds must be in the room. Measurement only (E9a); E9c's group detection does not change it.
 */
export const FREE_STANDING_GROUP: Readonly<Record<string, readonly LayoutKind[]>> = Object.freeze({
  'yemek-masasi': [],
  'toplanti-masasi': [],
  bitki: [],
  'bahce-mobilyasi': [],
  sehpa: ['seating'],
  puf: ['seating', 'table'],
  'armut-koltuk': ['seating', 'table'],
  'bar-arabasi': ['seating', 'table'],
});
