/**
 * CV2-16b1b: the pinned tables of the textured surface wave W1b (no dependency on the record schema, so `surface-import.ts` can re-export
 * and use them without an import cycle).
 *
 *  - `SURFACE_MATERIALS` (§6): the per-leaf Turkish material vocabulary; paint keeps `PAINT_MATERIALS`.
 *  - `SURFACE_LEAF_TARGETS` (§6 `targets_outside_leaf`): a pinned copy of the placement rules of the surface leaves in
 *    `20261102120100_catalog_cv216_tree/migration.sql` (a test compares the copy with the migration text). The stale `fayans` mounts of
 *    `category-roles.json` are left for a later re-pin.
 *  - The price tiers (§7, `data/surface-price-tiers-cv216.json`, pinned) and `surfaceTierPrice`.
 *  - `SURFACE_ENCODING` (§3.3): the one encoding of the importer.
 *  - The selection file schema and its static rules (§2 criteria 1, 2, 4, 6, 7); rules 3 and 5 need measured maps and run in the worker's
 *    derive step (`surface-derive.ts`), through `nearDuplicateViolations` here for rule 5.
 */
import { z } from 'zod';
import { sha256, stableJson } from './identity';
import { SURFACE_PRICE_TIERS_BYTES, SURFACE_SELECTION_W1B_BYTES } from './surface-data';

const PAINT_LEAF = 'boya';

/* ----------------------------------------------------------- materials */

export const SURFACE_MATERIALS = Object.freeze({
  parke: ['ahşap', 'meşe', 'ceviz', 'dişbudak', 'lamine görünüm'],
  fayans: ['seramik', 'porselen', 'mozaik', 'çimento karo'],
  tas: ['mermer', 'traverten', 'granit', 'terrazzo', 'oniks'],
  'duvar-kagidi': ['duvar kağıdı', 'vinil'],
  'hali-kaplama': ['halı', 'karo halı'],
  'beton-mikrocement': ['beton', 'mikrobeton', 'sıva'],
  'duvar-kaplama': ['tuğla'],
  'tavan-kaplama': ['asma tavan', 'taşyünü'],
} as const satisfies Record<string, readonly string[]>);
export type TexturedLeaf = keyof typeof SURFACE_MATERIALS;
export const TEXTURED_LEAVES = Object.freeze(Object.keys(SURFACE_MATERIALS) as TexturedLeaf[]);
/** Every material word of the textured leaves (the schema enum; the per-leaf rule is `materials_outside_leaf`). */
export const ALL_SURFACE_MATERIALS = Object.freeze([
  ...new Set(Object.values(SURFACE_MATERIALS).flat()),
]) as readonly string[];

/* ------------------------------------------------------------ targets */

/** Pinned copy of `category_placement_rules.allowed_anchors` of the surface leaves (migration `20261102120100`, lines 195-204). */
export const SURFACE_LEAF_TARGETS: Readonly<
  Record<string, readonly ('FLOOR' | 'WALL' | 'CEILING')[]>
> = Object.freeze({
  'hali-kaplama': ['FLOOR'],
  tas: ['FLOOR', 'WALL'],
  'beton-mikrocement': ['FLOOR', 'WALL', 'CEILING'],
  'duvar-kaplama': ['WALL'],
  'tavan-kaplama': ['CEILING'],
  'zemin-kaplama': ['FLOOR'],
  parke: ['FLOOR'],
  fayans: ['FLOOR', 'WALL'],
  boya: ['WALL', 'CEILING'],
  'duvar-kagidi': ['WALL'],
});
/** True when every target is allowed by the leaf's rule (an unknown leaf allows nothing). */
export const targetsInsideLeaf = (leaf: string, targets: readonly string[]) => {
  const allowed = Object.hasOwn(SURFACE_LEAF_TARGETS, leaf) ? SURFACE_LEAF_TARGETS[leaf]! : [];
  return targets.every((t) => (allowed as readonly string[]).includes(t));
};
/** Materials of a record belong to its leaf (paint: `paintMaterials`). */
export const materialsInsideLeaf = (
  leaf: string,
  materials: readonly string[],
  paintMaterials: readonly string[],
) => {
  const allowed: readonly string[] =
    leaf === PAINT_LEAF
      ? paintMaterials
      : Object.hasOwn(SURFACE_MATERIALS, leaf)
        ? SURFACE_MATERIALS[leaf as TexturedLeaf]
        : [];
  return materials.every((m) => allowed.includes(m));
};

/* -------------------------------------------------------------- tiers */

export const SURFACE_PRICE_TIERS_SHA256 =
  '46cd94dd6e40cdbcbe2061e50a8a61f73977840ae414a2ee174a87651b7a0c64';
const TierKey = z.string().regex(/^[a-z0-9-]{1,40}$/);
export const SurfacePriceTiersSchema = z.strictObject({
  schemaVersion: z.literal(1),
  revision: z.string().min(1),
  note: z.string().min(1),
  leaves: z.record(
    z.string(),
    z
      .array(
        z.strictObject({
          key: TierKey,
          nameTr: z.string().min(1).max(40),
          t: z.number().min(0).max(1),
        }),
      )
      .min(1),
  ),
});
export type SurfacePriceTiers = z.infer<typeof SurfacePriceTiersSchema>;
export function loadSurfacePriceTiers(
  bytes: string = SURFACE_PRICE_TIERS_BYTES,
  expected: string = SURFACE_PRICE_TIERS_SHA256,
): SurfacePriceTiers {
  if (sha256(bytes) !== expected) throw new Error('surface_tiers_pin_mismatch');
  const value = JSON.parse(bytes) as unknown;
  if (stableJson(value) !== bytes) throw new Error('surface_tiers_not_canonical');
  const tiers = SurfacePriceTiersSchema.parse(value);
  for (const leaf of Object.keys(tiers.leaves))
    if (!(TEXTURED_LEAVES as readonly string[]).includes(leaf))
      throw new Error('surface_tiers_leaf_unknown');
  return tiers;
}
/**
 * §7 `round50(min + (max − min)·t)` clamped to the band, in integer arithmetic (t in thousandths) so a .5 boundary never depends on
 * binary floating point. Throws `surface_tier_unknown` for a tier the leaf does not have.
 */
export function surfaceTierPrice(
  leaf: string,
  tier: string,
  band: { min: number; max: number },
  tiers: SurfacePriceTiers = loadSurfacePriceTiers(),
): number {
  const row = (Object.hasOwn(tiers.leaves, leaf) ? tiers.leaves[leaf]! : []).find(
    (r) => r.key === tier,
  );
  if (!row) throw new Error('surface_tier_unknown');
  const milli = Math.round(row.t * 1000);
  const raw = band.min * 1000 + (band.max - band.min) * milli; // TRY × 1000
  const price = Math.round(raw / 50_000) * 50;
  return Math.min(band.max, Math.max(band.min, price));
}

/* ----------------------------------------------------------- encoding */

/**
 * §3.3: the one encoding of the importer (vendor upload follows in 16f). Rule pinned in advance: normals go lossy only if the q95 lit
 * render has SSIM ≥ 0.995 against the lossless one on every sample. Step 0 (2026-11-03, `CV2-16b1b-validation.md` §1) measured 10 samples:
 * neither q95 variant passed on every sample, so the normal map stays WebP lossless (`normal.decision`). Rev 4 caps (step-0 evidence):
 * normal 2.75 MB, roughness 800 KB; GPU memory is unchanged, only the download grows.
 */
export const SURFACE_ENCODING = Object.freeze({
  px: 1024,
  resize: 'lanczos3',
  /** Rev 4.2: a colour map over the cap at q85 is re-encoded at q80, q75, q70 (the floor) and fails only if still over the cap at q70. */
  color: Object.freeze({
    format: 'webp',
    lossless: false,
    quality: 85,
    qualityStep: 5,
    qualityFloor: 70,
    capBytes: 400 * 1024,
  }),
  normal: Object.freeze({
    format: 'webp',
    lossless: true,
    capBytes: 2816 * 1024,
    convention: 'opengl',
    decision:
      'lossless (step-0 2026-11-03, 10 samples: lit-render SSIM min 0.78162 with WebP q95 smartSubsample, 0.99322 with WebP nearLossless q95; < 0.995, so lossless)',
  }),
  roughness: Object.freeze({
    format: 'webp',
    lossless: true,
    greyscale: true,
    capBytes: 800 * 1024,
    sampledChannel: 'g',
  }),
  thumbnail: Object.freeze({ format: 'webp', quality: 85, px: 512, patchMetres: 1.2 }),
  aoBake: 'colour × (1 − 0.5·(1 − AO))',
} as const);

/* ---------------------------------------------------------- selection */

export const SURFACE_SELECTION_SOURCES = Object.freeze(['ambientcg', 'polyhaven'] as const);
/** §2 criterion 4: the pinned market buckets of each leaf. */
export const SURFACE_BUCKETS = Object.freeze({
  parke: ['plank-light', 'plank-medium', 'plank-dark', 'herringbone', 'chevron'],
  fayans: ['20x20', '30x60', '60x60', '60x120', 'hex', 'subway', 'mosaic', 'patterned'],
  tas: ['marble', 'travertine', 'terrazzo', 'granite', 'onyx'],
  'duvar-kagidi': ['plain', 'textured', 'patterned'],
  'hali-kaplama': ['loop', 'cut', 'tile'],
  'beton-mikrocement': ['concrete', 'microcement', 'plaster'],
  'duvar-kaplama': ['brick-white', 'brick-red', 'brick-grey'],
  'tavan-kaplama': ['mineral', 'wood'],
} as const satisfies Record<TexturedLeaf, readonly string[]>);
/** Leaves whose every bucket must hold at least one accepted item (the spread the spec pins: parquet, tile, stone). */
export const SURFACE_BUCKETS_REQUIRED: readonly TexturedLeaf[] = Object.freeze([
  'parke',
  'fayans',
  'tas',
]);
/** §2 criterion 1: words of an exterior, aged or decal asset (checked in the upstream id and tags). */
export const SURFACE_REJECT_TOKENS = Object.freeze([
  'weathered',
  'dirty',
  'damaged',
  'moss',
  'mossy',
  'rust',
  'rusty',
  'cracked',
  'broken',
  'outdoor',
  'paving',
  'pavement',
  'road',
  'asphalt',
  'decal',
  'graffiti',
  'dirt',
  'mud',
  'grass',
]);
/** The maximum number of variants of one product (card and picker width). */
export const SURFACE_MAX_VARIANTS = 8;
/** §3.2 recolour siblings: ΔE2000 ≥ 8; §2 criterion 5: ΔE2000 ≥ 6 or pHash distance ≥ 10. */
export const SURFACE_RECOLOUR_MIN_DELTA_E = 8;
export const SURFACE_NEAR_DUP_DELTA_E = 6;
export const SURFACE_NEAR_DUP_PHASH = 10;

const Key = z.string().regex(/^[a-z0-9-]{1,64}$/);
const VariantKey = z.string().regex(/^[a-z0-9-]{1,32}$/);
const Colours = z.array(z.string().min(1).max(40)).min(1).max(3);
const SelectionVariantSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    key: VariantKey,
    nameTr: z.string().min(1).max(40),
    colours: Colours,
    kind: z.literal('upstream'),
    upstreamId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
  }),
  z.strictObject({
    key: VariantKey,
    nameTr: z.string().min(1).max(40),
    colours: Colours,
    kind: z.literal('recolour'),
    hueShiftDeg: z.number().min(-180).max(180),
    chromaScale: z.number().min(0).max(3),
  }),
]);
export const SurfaceSelectionItemSchema = z.strictObject({
  key: Key,
  source: z.enum(SURFACE_SELECTION_SOURCES),
  upstreamId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
  leaf: z.enum(TEXTURED_LEAVES as unknown as [TexturedLeaf, ...TexturedLeaf[]]),
  bucket: z.string().min(1).max(40),
  tier: TierKey,
  nameTr: z.string().min(1).max(120),
  materials: z.array(z.string().min(1)).max(4),
  colours: Colours,
  styleTags: z.array(z.string().min(1)).max(3),
  targets: z
    .array(z.enum(['FLOOR', 'WALL', 'CEILING']))
    .min(1)
    .max(3),
  /** Upstream tags (criterion 1); also scanned for `sbsar`/atlas (criterion 6). */
  tags: z.array(z.string().max(60)).max(60),
  physicalSize: z
    .strictObject({ x: z.number().positive(), y: z.number().positive(), unit: z.literal('m') })
    .nullable(),
  scaleEvidence: z.enum(['stated', 'measured']),
  /** The module a measured size comes from (plank width, tile pitch); required when measured. */
  scaleNote: z.string().max(200).optional(),
  variants: z.array(SelectionVariantSchema).max(SURFACE_MAX_VARIANTS).optional(),
  compareGroup: z
    .string()
    .regex(/^[a-z0-9-]{1,40}$/)
    .optional(),
  review: z.strictObject({
    by: z.string().min(1).max(60),
    verdict: z.enum(['accept', 'reject']),
    note: z.string().max(300),
  }),
});
export type SurfaceSelectionItem = z.infer<typeof SurfaceSelectionItemSchema>;
export const SurfaceSelectionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  wave: z.literal('w1b'),
  revision: z.string().min(1),
  note: z.string().min(1),
  items: z.array(SurfaceSelectionItemSchema).min(1).max(400),
});
export type SurfaceSelection = z.infer<typeof SurfaceSelectionSchema>;

/**
 * Raw-bytes sha256 of `data/surface-selection-w1b.json`. Null until the owner's reviewed selection is committed (the real fetch runs from
 * it): every loader refuses (`surface_selection_unpinned`).
 */
export const SURFACE_SELECTION_PINS: Readonly<{ w1b: string | null }> = Object.freeze({
  w1b: 'ab7778352dcb6972f563699ec09f938d8a5d5f9014cc853c18f59cbbf81ad875',
});

/**
 * The static selection rules (§2): 1 interior-plausible (no reject token in id or tags), 2 a stated size, or a measured one with its
 * module noted, 4 bucket of the leaf / tier of the leaf / materials of the leaf / targets inside the leaf, required buckets covered,
 * 6 no `.sbsar`/Substance and no atlas, 7 a review verdict per item; keys unique; variant keys unique per item and at most 8.
 * Returns `[key, code]` pairs (empty = the selection is admissible). Rejected items are only checked for shape.
 */
export function selectionViolations(
  selection: SurfaceSelection,
  tiers: SurfacePriceTiers = loadSurfacePriceTiers(),
): [string, string][] {
  const out: [string, string][] = [];
  const keys = new Set<string>();
  const upstream = new Set<string>();
  for (const item of selection.items) {
    const v = (code: string) => out.push([item.key, code]);
    if (keys.has(item.key)) v('duplicate_key');
    keys.add(item.key);
    const up = `${item.source}:${item.upstreamId}`;
    if (upstream.has(up)) v('duplicate_upstream');
    upstream.add(up);
    if (item.review.verdict !== 'accept') continue;
    const words = [item.upstreamId, ...item.tags];
    // Whole words only (camelCase, snake_case, digits split): `PavingStones` → paving; `RusticOak` is not `rust`.
    const tokens = words
      .flatMap((w) => w.split(/[^A-Za-z0-9]+|(?<=[a-z])(?=[A-Z])|(?<=[A-Za-z])(?=[0-9])/))
      .map((w) => w.toLowerCase());
    if (SURFACE_REJECT_TOKENS.some((t) => tokens.includes(t))) v('not_interior');
    if (!item.physicalSize) v('size_missing');
    else if (item.scaleEvidence === 'measured' && !item.scaleNote) v('size_evidence_missing');
    if (!(SURFACE_BUCKETS[item.leaf] as readonly string[]).includes(item.bucket))
      v('bucket_unknown');
    if (!(tiers.leaves[item.leaf] ?? []).some((t) => t.key === item.tier)) v('tier_unknown');
    if (!materialsInsideLeaf(item.leaf, item.materials, [])) v('materials_outside_leaf');
    if (!targetsInsideLeaf(item.leaf, item.targets)) v('targets_outside_leaf');
    if (words.some((w) => /sbsar|substance|atlas/i.test(w))) v('forbidden_asset');
    if (!item.review.by.trim()) v('review_missing');
    const vk = (item.variants ?? []).map((x) => x.key);
    if (new Set(vk).size !== vk.length) v('variant_duplicate');
    for (const variant of item.variants ?? []) {
      if (variant.kind === 'upstream' && upstream.has(`${item.source}:${variant.upstreamId}`))
        v('duplicate_upstream');
      if (variant.kind === 'upstream') upstream.add(`${item.source}:${variant.upstreamId}`);
    }
  }
  for (const leaf of SURFACE_BUCKETS_REQUIRED) {
    const items = selection.items.filter((i) => i.leaf === leaf && i.review.verdict === 'accept');
    if (!items.length) continue;
    for (const bucket of SURFACE_BUCKETS[leaf])
      if (!items.some((i) => i.bucket === bucket)) out.push([leaf, `bucket_empty:${bucket}`]);
  }
  return out;
}

/** 64-bit perceptual hashes as 16 hex chars: Hamming distance. */
export function hashDistance(a: string, b: string): number {
  let d = 0;
  for (let i = 0; i < 16; i += 4) {
    let x = parseInt(a.slice(i, i + 4), 16) ^ parseInt(b.slice(i, i + 4), 16);
    while (x) {
      d += x & 1;
      x >>= 1;
    }
  }
  return d;
}
/**
 * §2 criterion 5, over the measured items in pick order: an item whose mean colour is within ΔE2000 < 6 AND whose pHash is within < 10 of
 * an already-picked item of the same leaf is a near-duplicate. `deltaE` is passed in (the CIEDE2000 of `surface-import.ts`).
 */
export function nearDuplicateViolations(
  items: readonly { key: string; leaf: string; lab: readonly number[]; phash: string }[],
  deltaE: (a: readonly number[], b: readonly number[]) => number,
): [string, string][] {
  const out: [string, string][] = [];
  const picked: typeof items = [];
  for (const item of items) {
    const twin = picked.find(
      (p) =>
        p.leaf === item.leaf &&
        deltaE(p.lab, item.lab) < SURFACE_NEAR_DUP_DELTA_E &&
        hashDistance(p.phash, item.phash) < SURFACE_NEAR_DUP_PHASH,
    );
    if (twin) out.push([item.key, `near_duplicate:${twin.key}`]);
    else (picked as (typeof items)[number][]).push(item);
  }
  return out;
}

/** The pinned, rule-checked selection; fail-closed while the pin is null (`surface_selection_unpinned`). */
export function loadSurfaceSelection(
  bytes: string | null = SURFACE_SELECTION_W1B_BYTES,
  pin: string | null = SURFACE_SELECTION_PINS.w1b,
): SurfaceSelection {
  if (!pin || bytes === null) throw new Error('surface_selection_unpinned');
  if (sha256(bytes) !== pin) throw new Error('surface_selection_pin_mismatch');
  const value = JSON.parse(bytes) as unknown;
  if (stableJson(value) !== bytes) throw new Error('surface_selection_not_canonical');
  const selection = SurfaceSelectionSchema.parse(value);
  const problems = selectionViolations(selection);
  if (problems.length)
    throw new Error('surface_selection_invalid', { cause: problems.slice(0, 20) });
  return selection;
}
