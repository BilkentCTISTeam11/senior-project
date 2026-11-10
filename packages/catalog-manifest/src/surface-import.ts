/**
 * CV2-16b1a §4 and §7: the surface import records, the generic paint palette, the frozen W1a set and the pure surface planner.
 *
 *  - `SurfaceRecordSchema` / `SurfaceSetSchema` (strict): one record per SURFACE product (`<source>:<assetId>`), its spec (input of
 *    the shared `surfaceSpecSchema`), price, thumbnail image and texture provenance. `recordSha256 = sha256(stableJson(record))`.
 *  - The paint palette (`data/paint-palette-cv216.json`, pinned) and `buildPaintSet`, the pure half of `generate --kind surface`
 *    (the worker renders the thumbnails and passes their facts in).
 *  - The frozen set `data/surface-set-cv216-w1a.json`, committed and pinned by `SURFACE_SET_PINS.w1a` (the `generate` mode
 *    rewrites exactly that marked line, like `SEED_METADATA_PIN`); `loadSurfaceSet` refuses an unpinned or changed set.
 *  - `planSurfaceImport(snapshot, set)`: NOOP / CONFLICT / BLOCK / CREATE per record. NOOP is decided by the bound source
 *    product's `record_sha256` only; live product columns are never compared (owner/admin edits win).
 *
 * Exported ONLY through the `@keyif/catalog-manifest/surface-import` subpath (importer-only: it embeds the palette, the set and the
 * CV2-16 overlays).
 */
import { z } from 'zod';
import { CV216_BASE_DEFAULTS_BYTES } from './cv216-data';
import {
  CV216_BASE_PINS,
  CV216_OVERLAY_PINS,
  cv216Defaults,
  cv216Sources,
  mergedCanonicalLeaves,
  mergedRoles,
  type Cv216Source,
} from './cv216-overlays';
import { sha256, stableJson } from './identity';
import { hasBrandToken } from './names';
import { seedSlug } from './slug';
import { surfaceSpecProblem } from './surface-spec';
import { PAINT_PALETTE_BYTES, SURFACE_SET_W1A_BYTES, SURFACE_SET_W1B_BYTES } from './surface-data';
import {
  ALL_SURFACE_MATERIALS,
  SURFACE_MAX_VARIANTS,
  SURFACE_PRICE_TIERS_SHA256,
  loadSurfacePriceTiers,
  materialsInsideLeaf,
  surfaceTierPrice,
  targetsInsideLeaf,
} from './surface-textured';
import { uuid5 } from './uuid5';

export * from './surface-textured';

/* ------------------------------------------------------------------- pins */

/** Raw-bytes sha256 of `data/paint-palette-cv216.json` (canonical stableJson). */
export const PAINT_PALETTE_SHA256 =
  'bc393baf709ae7ef36f614ea76d871c1ff42bf88da670c83b4b6401ded3f67f8';
export interface SurfaceSetPin {
  setSha256: string | null;
  verifyReportSha256: string | null;
}
/**
 * The frozen surface sets: `setSha256` = raw-bytes sha of the committed set file, `verifyReportSha256` = sha of the `out/verify.json`
 * that `verify --kind surface` writes for it. Together they are the WAVE IDENTITY of every `BULK_SURFACE` batch row
 * (`selection_sha256`, `report_sha256`); they do not move when `sources-cv216.json` grows.
 */
export const SURFACE_SET_PINS: Readonly<{ w1a: SurfaceSetPin; w1b: SurfaceSetPin }> = Object.freeze(
  {
    // SURFACE_SET_PIN (the `generate --kind surface` mode rewrites exactly the next line)
    // prettier-ignore
    w1a: { setSha256: '1617a8ad1eee2837cc9256891209f2c32e254fcdb62ade80cb8d0443d8535aee', verifyReportSha256: '0458273bd00474adee24185fa62e6a397c198276bafab1852c113574b18a30ec' },
    // TODO(CV2-16b1b §10 step 3): null until the Mac fetch → derive → `generate --kind surface --set w1b` run writes and pins the set.
    // SURFACE_SET_PIN_W1B (the `generate --kind surface --set w1b` mode rewrites exactly the next line)
    // prettier-ignore
    w1b: { setSha256: '80de7dcb7901a51473699144588de84624e86ee686423837f032937d19d4c393', verifyReportSha256: '4eda892160c2fb7016924046f1688f0a0bc8e82fbdd150438e4c1aac90482531' },
  },
);

/* -------------------------------------------------------------- constants */

export const SURFACE_SET_ID_W1A = 'cv216-w1a-paint';
export const SURFACE_SET_ID_W1B = 'cv216-w1b-textured';
export const SURFACE_SET_NAMES = Object.freeze(['w1a', 'w1b'] as const);
export type SurfaceSetName = (typeof SURFACE_SET_NAMES)[number];
const SET_IDS: Record<SurfaceSetName, string> = {
  w1a: SURFACE_SET_ID_W1A,
  w1b: SURFACE_SET_ID_W1B,
};
/** §6: the fixed placeholder base the static planner validates `specWithUrls` with (never published). */
export const SURFACE_PLACEHOLDER_BASE = 'https://assets.invalid/';
export const SURFACE_VENDOR_SLUG = 'renoda-studyo';
/** The surface sources of 1a/1b/1c: exactly the list of migration M4's source CHECK beyond the legacy sources. */
export const SURFACE_SOURCES = Object.freeze(['renoda-paint', 'ambientcg', 'polyhaven'] as const);
export type SurfaceSource = (typeof SURFACE_SOURCES)[number];
export const SURFACE_CHUNK_RECORDS = 25;
export const PAINT_CATEGORY_SLUG = 'boya';
export const PAINT_MATERIALS = Object.freeze(['boya', 'su bazlı boya'] as const);
export const SURFACE_STYLE_TAGS = Object.freeze([
  'modern',
  'minimal',
  'iskandinav',
  'sıcak',
  'doğal',
  'klasik',
  'çağdaş',
  'endüstriyel',
] as const);
export const SURFACE_COLOUR_FAMILIES = Object.freeze([
  'beyaz',
  'kırık beyaz',
  'krem',
  'bej',
  'kahverengi',
  'gri',
  'antrasit',
  'siyah',
  'mavi',
  'lacivert',
  'yeşil',
  'haki',
  'sarı',
  'hardal',
  'turuncu',
  'kiremit',
  'kırmızı',
  'bordo',
  'pembe',
  'mor',
] as const);
/** Generated (renoda-*) texture rows: our own licence reference, credited nowhere (CV2-16b1a §7). */
export const RENODA_TEXTURE_LICENCE = Object.freeze({
  id: 'LicenseRef-Renoda',
  url: 'https://renoda.app/credits',
});
export const PAINT_THUMBNAIL_PX = 512;
export const PAINT_NAME_PREFIX = 'İç Cephe Boyası – ';
export const PAINT_DESCRIPTION =
  'Su bazlı, mat iç cephe boyası. Yaklaşık 10 m²/L, 2 kat. Fiyat tahminidir; kesin fiyat için teklif isteyin. Renk kodu Renoda Stüdyo paletine aittir.';
export const PAINT_COVERAGE_M2_PER_LITRE = 10;
export const PAINT_COATS = 2;

/* ---------------------------------------------------------------- schemas */

const Sha = z.string().regex(/^[a-f0-9]{64}$/);
const AssetId = z.string().regex(/^[a-z0-9-]{1,64}$/);
/**
 * Security review L5: a source id is a short slug (the sources-cv216.json ids and the legacy ones); a regex only narrows what parses, so
 * the W1a set re-parses to the same values and its pins stay valid.
 */
const SourceId = z.string().regex(/^[a-z0-9-]{1,40}$/);
/** CV2-16b1b: a colourway key (`variantKey` of a texture row, `key` of a variant). */
const VariantKey = z.string().regex(/^[a-z0-9-]{1,32}$/);
export const TextureLicenceSchema = z.strictObject({
  id: z.string().min(1).max(80),
  url: z.url({ protocol: /^https$/ }),
  author: z.string().min(1).max(200),
  sourceUrl: z.url({ protocol: /^https$/ }),
  changes: z.string().min(1).max(300),
});
export const SurfaceTextureSchema = z.strictObject({
  slot: z.enum(['color', 'normal', 'roughness', 'thumbnail']),
  /** Shared renderer maps have no object of their own (`object_key` NULL); the others are uploaded under the record's prefix. */
  shared: z.boolean(),
  sha256: Sha,
  bytes: z.number().int().positive().optional(),
  ext: z.enum(['webp', 'png', 'jpg']).optional(),
  source: SourceId,
  assetId: AssetId,
  licence: TextureLicenceSchema,
  /**
   * CV2-16b1b (every addition optional, never defaulted: a default would add keys on re-parse and move the W1a record shas): the
   * colourway this row belongs to (only `color` and `thumbnail` rows may carry one) and the pixel size of the map.
   */
  variantKey: VariantKey.optional(),
  width: z.number().int().positive().max(8192).optional(),
  height: z.number().int().positive().max(8192).optional(),
});
export const SurfaceImageSchema = z.strictObject({
  role: z.literal('thumbnail'),
  sha256: Sha,
  bytes: z
    .number()
    .int()
    .positive()
    .max(1024 * 1024),
  width: z.literal(PAINT_THUMBNAIL_PX),
  height: z.literal(PAINT_THUMBNAIL_PX),
  format: z.literal('webp'),
});
export const SurfaceRecordSchema = z.strictObject({
  source: SourceId,
  assetId: AssetId,
  productKey: z.string().min(1).max(130),
  categorySlug: z.string().regex(/^[a-z0-9-]{1,80}$/),
  nameTr: z.string().min(1).max(120),
  descriptionTr: z.string().max(600),
  materials: z
    .array(z.enum([...PAINT_MATERIALS, ...ALL_SURFACE_MATERIALS] as [string, ...string[]]))
    .max(4),
  colours: z.array(z.enum(SURFACE_COLOUR_FAMILIES)).min(1).max(3),
  styleTags: z.array(z.enum(SURFACE_STYLE_TAGS)).max(3),
  /** The input of the shared `surfaceSpecSchema` (validated by the planner, `spec_invalid:<field>`). */
  spec: z.record(z.string(), z.unknown()),
  price: z.number().int().positive(),
  /** Index 0 is the product thumbnail; then one per variant, in variant order (`images_mismatch`). */
  images: z
    .array(SurfaceImageSchema)
    .min(1)
    .max(1 + SURFACE_MAX_VARIANTS),
  /** At most 4 + 2 per variant (a variant has its own `color` and `thumbnail` rows only). */
  textures: z
    .array(SurfaceTextureSchema)
    .min(1)
    .max(4 + 2 * SURFACE_MAX_VARIANTS),
  licence: z.strictObject({
    id: z.string().min(1),
    url: z.url({ protocol: /^https$/ }),
    attribution: z.string().min(1),
  }),
  /** CV2-16b1b: colourways sold as `ProductVariant` MATERIAL rows (`priceDelta` 0, Q4). */
  variants: z
    .array(
      z.strictObject({
        key: VariantKey,
        nameTr: z.string().min(1).max(40),
        colours: z.array(z.enum(SURFACE_COLOUR_FAMILIES)).min(1).max(3),
        sortOrder: z.number().int().min(0).max(99),
      }),
    )
    .max(SURFACE_MAX_VARIANTS)
    .optional(),
  /** CV2-16b1b: the upstream asset (receipt facts). */
  upstream: z
    .strictObject({
      id: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
      url: z.url({ protocol: /^https$/ }),
      zipSha256: Sha.nullable(),
      physicalSize: z.strictObject({
        x: z.number().positive(),
        y: z.number().positive(),
        unit: z.literal('m'),
        evidence: z.enum(['stated', 'measured']),
      }),
    })
    .optional(),
  /** CV2-16b1b: the price tier (`surface-price-tiers-cv216.json`); with it the price must equal the tier price. */
  tier: z
    .string()
    .regex(/^[a-z0-9-]{1,40}$/)
    .optional(),
});
export type SurfaceRecord = z.infer<typeof SurfaceRecordSchema>;
export type SurfaceTexture = SurfaceRecord['textures'][number];
export const SurfaceSetSchema = z.strictObject({
  schemaVersion: z.literal(1),
  setId: z.union([z.literal(SURFACE_SET_ID_W1A), z.literal(SURFACE_SET_ID_W1B)]),
  vendorSlug: z.literal(SURFACE_VENDOR_SLUG),
  records: z.array(SurfaceRecordSchema).min(1).max(500),
});
export type SurfaceSet = z.infer<typeof SurfaceSetSchema>;

export const recordSha256 = (record: SurfaceRecord) => sha256(stableJson(record));

/* ---------------------------------------------------------------- identity */

export interface SurfaceObject {
  key: string;
  sha256: string;
  bytes: number;
  contentType: string;
}
export interface SurfaceIds {
  productId: string;
  sourceProductId: string;
  imageId: string;
  slug: string;
  /** Object key of the thumbnail: `catalog/surfaces/<source>/<assetId>/<sha256>.webp`. */
  thumbnailKey: string;
  /** `slot` (or `slot:variantKey`) → texture row id. */
  textureIds: Record<string, string>;
  /** CV2-16b1b: every image in record order (index 0 = `imageId`), its id and object key. */
  images: { id: string; key: string; sha256: string }[];
  /** CV2-16b1b: variant key → `product_variants.id`. */
  variantIds: Record<string, string>;
}
/** The texture-id key of a row: `slot`, or `slot:variantKey` for a colourway row. */
export const textureIdKey = (t: Pick<SurfaceTexture, 'slot' | 'variantKey'>) =>
  t.variantKey ? `${t.slot}:${t.variantKey}` : t.slot;
/** The object key of a non-shared texture row (under the record's prefix). */
export const surfaceTextureKey = (
  record: Pick<SurfaceRecord, 'source' | 'assetId'>,
  t: SurfaceTexture,
) => {
  if (t.shared) return null;
  if (!t.ext) throw new Error('surface_texture_object_incomplete');
  return surfaceObjectKey(record.source, record.assetId, t.sha256, t.ext);
};
/** §6 variant id: `uuid5("surface:<productKey>:variant:<key>")` (the rollback derives the same id from the DB). */
export const surfaceVariantId = (productKey: string, variantKey: string) =>
  uuid5(`surface:${productKey}:variant:${variantKey}`);
const CONTENT_TYPES = { webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg' } as const;
export const surfaceObjectKey = (source: string, assetId: string, sha: string, ext: string) =>
  `catalog/surfaces/${source}/${assetId}/${sha}.${ext}`;
/** Ids by uuid5 of fixed names (§4): product, image, textures and source product; the slug by `seedSlug`. */
export function surfaceIds(record: SurfaceRecord): SurfaceIds {
  const base = `surface:${record.productKey}`;
  const images = record.images.map((image) => ({
    id: uuid5(`${base}:image:${image.sha256}`),
    key: surfaceObjectKey(record.source, record.assetId, image.sha256, image.format),
    sha256: image.sha256,
  }));
  return {
    productId: uuid5(`${base}:product`),
    sourceProductId: uuid5(`${base}:source`),
    imageId: images[0]!.id,
    slug: seedSlug(record.nameTr, record.productKey),
    thumbnailKey: images[0]!.key,
    textureIds: Object.fromEntries(
      record.textures.map((t) => [textureIdKey(t), uuid5(`${base}:texture:${textureIdKey(t)}`)]),
    ),
    images,
    variantIds: Object.fromEntries(
      (record.variants ?? []).map((v) => [v.key, surfaceVariantId(record.productKey, v.key)]),
    ),
  };
}
/** Every object the set uploads (the thumbnails and any non-shared texture), sorted by key, de-duplicated. */
export function surfaceUploadPlan(set: SurfaceSet): SurfaceObject[] {
  const byKey = new Map<string, SurfaceObject>();
  for (const record of set.records)
    for (const object of surfaceRecordObjects(record)) {
      const prior = byKey.get(object.key);
      if (prior && (prior.sha256 !== object.sha256 || prior.bytes !== object.bytes))
        throw new Error('surface_object_conflict');
      byKey.set(object.key, object);
    }
  return [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
/** Every object one record needs (its images and its non-shared textures), de-duplicated by key; the apply preflight HEADs them all. */
export function surfaceRecordObjects(record: SurfaceRecord): SurfaceObject[] {
  const byKey = new Map<string, SurfaceObject>();
  const add = (object: SurfaceObject) => {
    const prior = byKey.get(object.key);
    if (prior && (prior.sha256 !== object.sha256 || prior.bytes !== object.bytes))
      throw new Error('surface_object_conflict');
    byKey.set(object.key, object);
  };
  for (const image of record.images)
    add({
      key: surfaceObjectKey(record.source, record.assetId, image.sha256, image.format),
      sha256: image.sha256,
      bytes: image.bytes,
      contentType: CONTENT_TYPES[image.format],
    });
  for (const t of record.textures) {
    if (t.shared) continue;
    if (!t.ext || !t.bytes) throw new Error('surface_texture_object_incomplete');
    add({
      key: surfaceObjectKey(record.source, record.assetId, t.sha256, t.ext),
      sha256: t.sha256,
      bytes: t.bytes,
      contentType: CONTENT_TYPES[t.ext],
    });
  }
  return [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
/**
 * §6: the spec of a record with its map URLs: colour, normal and roughness from the record's own non-shared texture rows without a
 * `variantKey`, as `base + objectKey`. Keys are only added when such a row exists, so a paint spec is returned unchanged. The static
 * planner uses `SURFACE_PLACEHOLDER_BASE`; apply uses the target's public base.
 */
export function specWithUrls(record: SurfaceRecord, base: string): Record<string, unknown> {
  const out: Record<string, unknown> = { ...record.spec };
  for (const [slot, field] of [
    ['color', 'colorMapUrl'],
    ['normal', 'normalMapUrl'],
    ['roughness', 'roughnessMapUrl'],
  ] as const) {
    const row = record.textures.find((t) => t.slot === slot && !t.variantKey && !t.shared);
    if (row) out[field] = `${base}${surfaceTextureKey(record, row)}`;
  }
  return out;
}
/** The colour-map URL of a variant (its `product_variants.value`). */
export function variantColorUrl(record: SurfaceRecord, variantKey: string, base: string) {
  const row = record.textures.find((t) => t.slot === 'color' && t.variantKey === variantKey);
  if (!row || row.shared) throw new Error('surface_variant_color_missing');
  return `${base}${surfaceTextureKey(record, row)}`;
}
/** §6 SKU `RS-<leaf>-<n>-<key>`: `n` = 1-based position of the record among the set's records of its leaf. */
export function surfaceVariantSku(
  set: Pick<SurfaceSet, 'records'>,
  record: SurfaceRecord,
  variantKey: string,
) {
  const n =
    set.records
      .filter((r) => r.categorySlug === record.categorySlug)
      .findIndex((r) => r.productKey === record.productKey) + 1;
  if (n < 1) throw new Error('surface_record_unknown');
  return `RS-${record.categorySlug}-${n}-${variantKey}`;
}
export const surfaceUploadPlanSha256 = (set: SurfaceSet) =>
  sha256(stableJson(surfaceUploadPlan(set)));

/* ---------------------------------------------------------------- palette */

export const PaintPaletteSchema = z.strictObject({
  schemaVersion: z.literal(1),
  revision: z.string().min(1),
  note: z.string().min(1),
  codeNote: z.literal("RS-NNN are Renoda Stüdyo palette numbers, not a manufacturer's colour code"),
  sharedMap: z.strictObject({
    source: z.literal('ambientcg'),
    assetId: z.string().regex(/^[A-Za-z0-9]{1,64}$/),
    normalPath: z.literal('apps/web/public/textures/paint/plaster-normal.png'),
    roughnessPath: z.literal('apps/web/public/textures/paint/plaster-roughness.png'),
    normalSha256: Sha,
    roughnessSha256: Sha,
    licence: TextureLicenceSchema,
  }),
  colours: z
    .array(
      z.strictObject({
        key: AssetId,
        code: z.string().regex(/^RS-\d{3}$/),
        hex: z.string().regex(/^#[a-f0-9]{6}$/),
        nameTr: z.string().min(1).max(60),
        family: z.enum(SURFACE_COLOUR_FAMILIES),
        styleTags: z.array(z.enum(SURFACE_STYLE_TAGS)).min(1).max(3),
      }),
    )
    .length(60),
});
export type PaintPalette = z.infer<typeof PaintPaletteSchema>;
export type PaintColour = PaintPalette['colours'][number];

/** sRGB hex → CIELAB (D65). */
export function hexToLab(hex: string): [number, number, number] {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255)) as [
    number,
    number,
    number,
  ];
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z2 = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  const [fx, fy, fz] = [f(x), f(y), f(z2)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
/** CIEDE2000 colour difference (Sharma et al. 2005). */
export function deltaE2000(lab1: readonly number[], lab2: readonly number[]): number {
  const [L1, a1, b1] = lab1 as [number, number, number];
  const [L2, a2, b2] = lab2 as [number, number, number];
  const rad = (d: number) => (d * Math.PI) / 180;
  const deg = (r: number) => (r * 180) / Math.PI;
  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cb = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cb ** 7 / (Cb ** 7 + 25 ** 7)));
  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);
  const hue = (b: number, a: number) =>
    a === 0 && b === 0 ? 0 : (deg(Math.atan2(b, a)) + 360) % 360;
  const h1p = hue(b1, a1p);
  const h2p = hue(b2, a2p);
  const dLp = L2 - L1;
  const dCp = C2p - C1p;
  let dhp = 0;
  if (C1p * C2p !== 0) {
    dhp = h2p - h1p;
    if (dhp > 180) dhp -= 360;
    else if (dhp < -180) dhp += 360;
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin(rad(dhp / 2));
  const Lbp = (L1 + L2) / 2;
  const Cbp = (C1p + C2p) / 2;
  let hbp = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) <= 180) hbp = (h1p + h2p) / 2;
    else hbp = h1p + h2p < 360 ? (h1p + h2p + 360) / 2 : (h1p + h2p - 360) / 2;
  }
  const T =
    1 -
    0.17 * Math.cos(rad(hbp - 30)) +
    0.24 * Math.cos(rad(2 * hbp)) +
    0.32 * Math.cos(rad(3 * hbp + 6)) -
    0.2 * Math.cos(rad(4 * hbp - 63));
  const dTheta = 30 * Math.exp(-(((hbp - 275) / 25) ** 2));
  const Rc = 2 * Math.sqrt(Cbp ** 7 / (Cbp ** 7 + 25 ** 7));
  const Sl = 1 + (0.015 * (Lbp - 50) ** 2) / Math.sqrt(20 + (Lbp - 50) ** 2);
  const Sc = 1 + 0.045 * Cbp;
  const Sh = 1 + 0.015 * Cbp * T;
  const Rt = -Math.sin(rad(2 * dTheta)) * Rc;
  return Math.sqrt(
    (dLp / Sl) ** 2 + (dCp / Sc) ** 2 + (dHp / Sh) ** 2 + Rt * (dCp / Sc) * (dHp / Sh),
  );
}
/** Minimum pairwise CIEDE2000 distance of the palette (§7: ≥ 4). */
export const PAINT_MIN_DELTA_E = 4;
/** Manufacturer names and code shapes that must never appear in a generic palette (§7; checked with `hasBrandToken`). */
const MANUFACTURER_TOKENS =
  /\b(dyo|marshall|filli|polisan|jotun|caparol|ral|ncs|pantone|sherwin|benjamin|dulux|tikkurila|betek)\b|\b[A-Z]{1,4}[- ]?\d{3,5}\b/i;

/**
 * Palette rules (§7): 60 colours, unique key/code/hex, codes RS-001…RS-060 in order, generic Turkish names (no brand token,
 * no manufacturer name or code), families and style tags from the fixed lists, ΔE2000 ≥ 4 pairwise. Throws `palette_<rule>`.
 */
export function assertPaletteRules(palette: PaintPalette): void {
  const need = (ok: boolean, code: string) => {
    if (!ok) throw new Error(`palette_${code}`);
  };
  const colours = palette.colours;
  for (const field of ['key', 'code', 'hex'] as const)
    need(new Set(colours.map((c) => c[field])).size === colours.length, `duplicate_${field}`);
  colours.forEach((c, i) => need(c.code === `RS-${String(i + 1).padStart(3, '0')}`, 'code_order'));
  for (const c of colours) {
    need(!hasBrandToken(c.nameTr) && !MANUFACTURER_TOKENS.test(c.nameTr), 'brand_name');
    need(new Set(c.styleTags).size === c.styleTags.length, 'duplicate_style_tag');
  }
  const labs = colours.map((c) => hexToLab(c.hex));
  for (let i = 0; i < labs.length; i++)
    for (let j = i + 1; j < labs.length; j++)
      need(deltaE2000(labs[i]!, labs[j]!) >= PAINT_MIN_DELTA_E, 'delta_e');
}
/** Pinned, canonical and rule-checked palette. */
export function loadPaintPalette(
  bytes: string = PAINT_PALETTE_BYTES,
  expectedSha256: string = PAINT_PALETTE_SHA256,
): PaintPalette {
  if (sha256(bytes) !== expectedSha256) throw new Error('palette_pin_mismatch');
  const value = JSON.parse(bytes) as unknown;
  if (stableJson(value) !== bytes) throw new Error('palette_not_canonical');
  const palette = PaintPaletteSchema.parse(value);
  assertPaletteRules(palette);
  return palette;
}
/** §7 price: `round50(min + (max − min)·(1 − L* / 100))`, clamped to the band (TRY per litre). */
export function paintPrice(hex: string, band: { min: number; max: number }): number {
  const L = hexToLab(hex)[0];
  const raw = band.min + (band.max - band.min) * (1 - L / 100);
  return Math.min(band.max, Math.max(band.min, Math.round(raw / 50) * 50));
}

/** The record of one palette colour (§7); `thumbnail` holds the rendered WebP's facts. */
export function paintRecord(
  colour: PaintColour,
  palette: PaintPalette,
  thumbnail: { sha256: string; bytes: number },
  source: Cv216Source,
): SurfaceRecord {
  const band = cv216Defaults(PAINT_CATEGORY_SLUG);
  if (band.priceUnit !== 'LITRE') throw new Error('palette_category_unit');
  const productKey = `renoda-paint:${colour.key}`;
  const map = palette.sharedMap;
  const shared = (slot: 'normal' | 'roughness', sha: string) => ({
    slot,
    shared: true,
    sha256: sha,
    source: map.source,
    assetId: map.assetId.toLowerCase(),
    licence: { ...map.licence },
  });
  return SurfaceRecordSchema.parse({
    source: 'renoda-paint',
    assetId: colour.key,
    productKey,
    categorySlug: PAINT_CATEGORY_SLUG,
    nameTr: `${PAINT_NAME_PREFIX}${colour.nameTr}`,
    descriptionTr: PAINT_DESCRIPTION,
    materials: [...PAINT_MATERIALS],
    colours: [colour.family],
    styleTags: [...colour.styleTags],
    spec: {
      targets: ['WALL', 'CEILING'],
      priceUnit: 'LITRE',
      repeatWidth: 1,
      repeatHeight: 1,
      paintHex: colour.hex,
      paintCode: colour.code,
      coverageM2PerLitre: PAINT_COVERAGE_M2_PER_LITRE,
      coats: PAINT_COATS,
    },
    price: paintPrice(colour.hex, band.priceTry),
    images: [
      {
        role: 'thumbnail',
        sha256: thumbnail.sha256,
        bytes: thumbnail.bytes,
        width: PAINT_THUMBNAIL_PX,
        height: PAINT_THUMBNAIL_PX,
        format: 'webp',
      },
    ],
    textures: [
      shared('normal', map.normalSha256),
      shared('roughness', map.roughnessSha256),
      {
        slot: 'thumbnail',
        shared: false,
        sha256: thumbnail.sha256,
        bytes: thumbnail.bytes,
        ext: 'webp',
        source: 'renoda-paint',
        assetId: colour.key,
        licence: {
          id: RENODA_TEXTURE_LICENCE.id,
          url: RENODA_TEXTURE_LICENCE.url,
          author: 'Renoda',
          sourceUrl: RENODA_TEXTURE_LICENCE.url,
          changes: 'rendered from the hex and the shared map',
        },
      },
    ],
    licence: { id: source.licenceId, url: source.termsUrl, attribution: source.attribution },
  });
}
/** The whole paint set (pure); `thumbnails[key]` are the rendered WebP facts of every colour. */
export function buildPaintSet(
  palette: PaintPalette,
  thumbnails: Readonly<Record<string, { sha256: string; bytes: number }>>,
): SurfaceSet {
  const source = cv216Sources().find((s) => s.id === 'renoda-paint');
  if (!source || source.vendorSlug !== SURFACE_VENDOR_SLUG)
    throw new Error('surface_source_missing');
  return SurfaceSetSchema.parse({
    schemaVersion: 1,
    setId: SURFACE_SET_ID_W1A,
    vendorSlug: SURFACE_VENDOR_SLUG,
    records: palette.colours.map((colour) => {
      const thumb = thumbnails[colour.key];
      if (!thumb) throw new Error('surface_thumbnail_missing');
      return paintRecord(colour, palette, thumb, source);
    }),
  });
}
export const serializeSurfaceSet = (set: SurfaceSet) => stableJson(set);

/* ------------------------------------------------------------ frozen set */

/** The deterministic content of `out/verify.json` (no time, no path): its sha is `SURFACE_SET_PINS.w1a.verifyReportSha256`. */
export function surfaceVerifyReport(set: SurfaceSet, setSha256: string) {
  const objects = surfaceUploadPlan(set);
  return {
    schemaVersion: 1 as const,
    setId: set.setId,
    setSha256,
    records: set.records.length,
    objects,
    uploadPlanSha256: sha256(stableJson(objects)),
  };
}
export const serializeVerifyReport = (report: ReturnType<typeof surfaceVerifyReport>) =>
  stableJson(report);

export interface LoadedSurfaceSet {
  set: SurfaceSet;
  setSha256: string;
  verifyReportSha256: string;
  /** The batch row's `metadata_sha256`: the paint palette sha (W1a) or the price-tier file sha (W1b). */
  paletteSha256: string;
  /** CV2-16b1b: which pinned set this is. */
  name?: SurfaceSetName;
}
/**
 * The committed set, refused unless pinned (`surface_set_unpinned`), byte-equal to the pin (`surface_set_pin_mismatch`), canonical,
 * schema-valid, every record's key `<source>:<assetId>`, no duplicate key/id/slug, and its verify report equal to the pinned sha.
 */
export function loadSurfaceSet(
  bytes: string | null = SURFACE_SET_W1A_BYTES,
  pin: SurfaceSetPin = SURFACE_SET_PINS.w1a,
  name: SurfaceSetName = 'w1a',
): LoadedSurfaceSet {
  if (!pin.setSha256 || !pin.verifyReportSha256 || bytes === null)
    throw new Error('surface_set_unpinned');
  if (sha256(bytes) !== pin.setSha256) throw new Error('surface_set_pin_mismatch');
  const value = JSON.parse(bytes) as unknown;
  if (stableJson(value) !== bytes) throw new Error('surface_set_not_canonical');
  const set = SurfaceSetSchema.parse(value);
  if (set.setId !== SET_IDS[name]) throw new Error('surface_set_id_mismatch');
  assertSurfaceSetUnique(set);
  const reportSha = sha256(serializeVerifyReport(surfaceVerifyReport(set, pin.setSha256)));
  if (reportSha !== pin.verifyReportSha256) throw new Error('surface_verify_report_mismatch');
  return {
    set,
    setSha256: pin.setSha256,
    verifyReportSha256: reportSha,
    paletteSha256: name === 'w1a' ? PAINT_PALETTE_SHA256 : SURFACE_PRICE_TIERS_SHA256,
    name,
  };
}
/** Unique product keys, slugs and (§9.2) image shas over the whole set: a product thumbnail never shares bytes with a variant's. */
export function assertSurfaceSetUnique(set: Pick<SurfaceSet, 'records'>) {
  const keys = new Set<string>();
  const slugs = new Set<string>();
  const images = new Set<string>();
  for (const r of set.records) {
    if (r.productKey !== `${r.source}:${r.assetId}`) throw new Error('surface_record_key_invalid');
    if (keys.has(r.productKey)) throw new Error('surface_record_duplicate');
    keys.add(r.productKey);
    const ids = surfaceIds(r);
    if (slugs.has(ids.slug)) throw new Error('surface_slug_duplicate');
    slugs.add(ids.slug);
    for (const image of r.images) {
      if (images.has(image.sha256)) throw new Error('surface_image_duplicate');
      images.add(image.sha256);
    }
  }
}
/** The embedded, pinned set of a wave (`--set w1a|w1b`); W1b refuses `surface_set_unpinned` until it is generated and pinned. */
export function loadNamedSurfaceSet(name: SurfaceSetName): LoadedSurfaceSet {
  if (name === 'w1a') return loadSurfaceSet(SURFACE_SET_W1A_BYTES, SURFACE_SET_PINS.w1a, 'w1a');
  return loadSurfaceSet(SURFACE_SET_W1B_BYTES, SURFACE_SET_PINS.w1b, 'w1b');
}
/** The pin of a set that is not yet embedded (tests, `generate`): its own sha and verify-report sha. */
export function computeSurfaceSetPin(
  text: string,
): Required<{ [K in keyof SurfaceSetPin]: string }> {
  const set = SurfaceSetSchema.parse(JSON.parse(text));
  const setSha256 = sha256(text);
  return {
    setSha256,
    verifyReportSha256: sha256(serializeVerifyReport(surfaceVerifyReport(set, setSha256))),
  };
}
/**
 * Rewrites the one marked pin line of `surface-import.ts` source (the `generate --kind surface` mode). Refuses a source without
 * the marker rather than guessing.
 */
export function pinSurfaceSetSource(
  source: string,
  setSha256: string,
  verifyReportSha256: string,
  name: SurfaceSetName = 'w1a',
): string {
  if (!/^[a-f0-9]{64}$/.test(setSha256) || !/^[a-f0-9]{64}$/.test(verifyReportSha256))
    throw new Error('invalid_pin');
  const line =
    name === 'w1a'
      ? /(\/\/ SURFACE_SET_PIN \([^\n]*\n\s*\/\/ prettier-ignore\n\s*w1a: \{ setSha256: )(null|'[a-f0-9]{64}')(, verifyReportSha256: )(null|'[a-f0-9]{64}')( \},)/
      : /(\/\/ SURFACE_SET_PIN_W1B \([^\n]*\n\s*\/\/ prettier-ignore\n\s*w1b: \{ setSha256: )(null|'[a-f0-9]{64}')(, verifyReportSha256: )(null|'[a-f0-9]{64}')( \},)/;
  if (!line.test(source)) throw new Error('pin_marker_missing');
  return source.replace(line, `$1'${setSha256}'$3'${verifyReportSha256}'$5`);
}

/* ----------------------------------------------------------------- plan */

export type SurfaceVendorState = 'bound' | 'absent' | 'unbound';
export interface SurfaceSnapshot {
  vendor: { slug: string; state: SurfaceVendorState; vendorProfileId: string | null };
  /** `catalog_source_products` rows of the planned keys (`source:assetId`). */
  sourceProducts: Readonly<
    Record<string, { id: string; productId: string; recordSha256: string | null }>
  >;
  /** Product ids that exist, among the planned ones. */
  productIds: readonly string[];
  /** Slug → product id holding it, among the planned slugs. */
  slugs: Readonly<Record<string, string>>;
  /** Category slug → id and the shared eligibility verdict (`SURFACE_CATEGORY_ELIGIBLE_SQL_PARTS`); absent = no such category. */
  categories: Readonly<
    Record<
      string,
      {
        id: string;
        eligible: boolean;
        /** CV2-16b1b: the live `category_placement_rules.allowed_anchors` (null = no rule row: refused). */
        allowedAnchors: readonly string[] | null;
      }
    >
  >;
}
export type SurfacePlanClass = 'CREATE' | 'NOOP' | 'CONFLICT' | 'BLOCK';
export interface SurfacePlanRecord {
  productKey: string;
  class: SurfacePlanClass;
  code: string | null;
  chunk: number;
  productId: string;
  slug: string;
  imageId: string;
  thumbnailKey: string;
  recordSha256: string;
}
export interface SurfacePlan {
  setId: string;
  setSha256: string;
  verifyReportSha256: string;
  vendor: { slug: string; state: SurfaceVendorState };
  records: SurfacePlanRecord[];
  chunks: number;
  counts: Record<SurfacePlanClass, number>;
  uploadPlanSha256: string;
  planSha256: string;
}

const licenceMatches = (
  licence: { id: string; url: string },
  row: Cv216Source | undefined,
  generatedAllowed: boolean,
) =>
  !!row &&
  ((licence.id === row.licenceId && licence.url === row.termsUrl) ||
    (generatedAllowed &&
      row.kind === 'generated' &&
      licence.id === RENODA_TEXTURE_LICENCE.id &&
      licence.url === RENODA_TEXTURE_LICENCE.url));

/** The record-only BLOCK codes (independent of the target): `null` when the record may be planned. */
export function staticSurfaceBlock(
  record: SurfaceRecord,
  context: {
    sources: readonly Cv216Source[];
    leaves: ReadonlySet<string>;
    roles: Readonly<Record<string, { role: string }>>;
    vendorSlug: string;
  },
): string | null {
  const row = context.sources.find((s) => s.id === record.source);
  if (
    !row ||
    !(SURFACE_SOURCES as readonly string[]).includes(record.source) ||
    row.vendorSlug !== context.vendorSlug ||
    record.productKey !== `${record.source}:${record.assetId}`
  )
    return 'source_not_allowed';
  if (
    record.licence.id !== row.licenceId ||
    record.licence.url !== row.termsUrl ||
    record.licence.attribution !== row.attribution ||
    record.textures.some(
      (t) =>
        !(
          licenceMatches(
            t.licence,
            context.sources.find((s) => s.id === t.source),
            true,
          ) ||
          // CV2-16b1b §4: our rendered thumbnail of a CC0 asset keeps the 16b1a `LicenseRef-Renoda` shape under the asset's source.
          (t.slot === 'thumbnail' &&
            t.licence.id === RENODA_TEXTURE_LICENCE.id &&
            t.licence.url === RENODA_TEXTURE_LICENCE.url)
        ) || !(SURFACE_SOURCES as readonly string[]).includes(t.source),
    )
  )
    return 'licence_mismatch';
  if (
    !context.leaves.has(record.categorySlug) ||
    context.roles[record.categorySlug]?.role !== 'material'
  )
    return 'category_not_material_leaf';
  // CV2-16b1b: the leaf's vocabulary, the pinned placement rule, the colourway structure, the stated size; the spec holds no URLs (they
  // come from the texture rows) and is validated with the placeholder base.
  if (!materialsInsideLeaf(record.categorySlug, record.materials, PAINT_MATERIALS))
    return 'materials_outside_leaf';
  const targets = Array.isArray(record.spec.targets) ? (record.spec.targets as string[]) : [];
  if (!targetsInsideLeaf(record.categorySlug, targets)) return 'targets_outside_leaf';
  const structure = surfaceStructureProblem(record);
  if (structure) return structure;
  for (const field of ['colorMapUrl', 'normalMapUrl', 'roughnessMapUrl'])
    if (Object.hasOwn(record.spec, field)) return `spec_invalid:${field}`;
  // CV2-18: the importer writes NULL for the vendor waste override and the pack size (the apply path has no column for a value),
  // so a record that sets either is refused at the gate instead of being silently dropped.
  for (const field of ['wastePct', 'packM2'])
    if (Object.hasOwn(record.spec, field)) return `spec_unsupported:${field}`;
  const problem = surfaceSpecProblem(specWithUrls(record, SURFACE_PLACEHOLDER_BASE), true);
  if (problem) return `spec_invalid:${problem.field}`;
  let unit: string;
  let band: { min: number; max: number };
  try {
    ({ priceUnit: unit, priceTry: band } = cv216Defaults(record.categorySlug));
  } catch {
    return 'price_invalid';
  }
  if (
    !Number.isInteger(record.price) ||
    record.price % 50 !== 0 ||
    record.price < band.min ||
    record.price > band.max ||
    unit !== record.spec.priceUnit
  )
    return 'price_invalid';
  if (record.tier !== undefined) {
    try {
      if (
        record.price !==
        surfaceTierPrice(record.categorySlug, record.tier, band, loadSurfacePriceTiers())
      )
        return 'price_invalid';
    } catch {
      return 'price_invalid';
    }
  }
  return null;
}

/** Allowed relative difference of the repeat aspect against the colour map's pixel aspect and the stated size (§3.2: 3%). */
export const SURFACE_ASPECT_TOLERANCE = 0.03;
/**
 * The colourway and size structure of a record (CV2-16b1b §6): `images_mismatch` (thumbnail row ≠ image 0, or the variant images out of
 * order), `variant_maps_not_shared` (a variant row other than `color`/`thumbnail`, a variant without exactly one of each, or a row naming
 * an unknown variant), `repeat_aspect_mismatch` (repeat aspect vs colour-map pixels or vs the stated size beyond 3%). W1a records pass.
 */
export function surfaceStructureProblem(record: SurfaceRecord): string | null {
  const variants = record.variants ?? [];
  const keys = new Set(variants.map((v) => v.key));
  if (keys.size !== variants.length) return 'variant_maps_not_shared';
  const rowKeys = new Set<string>();
  for (const t of record.textures) {
    if (rowKeys.has(textureIdKey(t))) return 'variant_maps_not_shared';
    rowKeys.add(textureIdKey(t));
    if (t.variantKey === undefined) continue;
    if (!keys.has(t.variantKey) || (t.slot !== 'color' && t.slot !== 'thumbnail') || t.shared)
      return 'variant_maps_not_shared';
  }
  for (const v of variants)
    for (const slot of ['color', 'thumbnail'])
      if (!rowKeys.has(`${slot}:${v.key}`)) return 'variant_maps_not_shared';
  if (record.images.length !== 1 + variants.length) return 'images_mismatch';
  const thumb = (key?: string) =>
    record.textures.find((t) => t.slot === 'thumbnail' && t.variantKey === key);
  if (thumb()?.sha256 !== record.images[0]!.sha256) return 'images_mismatch';
  for (const [i, v] of variants.entries())
    if (thumb(v.key)?.sha256 !== record.images[i + 1]!.sha256) return 'images_mismatch';
  if (variants.some((v, i) => i > 0 && v.sortOrder <= variants[i - 1]!.sortOrder))
    return 'images_mismatch';
  const rw = Number(record.spec.repeatWidth);
  const rh = Number(record.spec.repeatHeight);
  if (record.spec.priceUnit === 'M2' && rw > 0 && rh > 0) {
    const off = (a: number, b: number) => Math.abs(a / b - 1) > SURFACE_ASPECT_TOLERANCE;
    for (const t of record.textures)
      if (t.slot !== 'thumbnail' && t.width && t.height && off(rw / rh, t.width / t.height))
        return 'repeat_aspect_mismatch';
    const size = record.upstream?.physicalSize;
    if (size && (off(rw, size.x) || off(rh, size.y))) return 'repeat_aspect_mismatch';
  }
  return null;
}

/**
 * The pure plan (§4). Per record, in set order: a static BLOCK; else the binding of its source product decides NOOP (same product,
 * same `record_sha256`) or CONFLICT (`binding_inconsistent`, `source_revision_changed`); else the target BLOCKs (`vendor_unbound`,
 * `category_ineligible`); else `id_taken` / `slug_taken`; else CREATE. Chunks of 25 in set order (chunk 0 is the canary).
 */
export function planSurfaceImport(
  snapshot: SurfaceSnapshot,
  loaded: Pick<LoadedSurfaceSet, 'set' | 'setSha256' | 'verifyReportSha256'>,
): SurfacePlan {
  const { set } = loaded;
  const context = {
    sources: cv216Sources(),
    leaves: new Set(mergedCanonicalLeaves()),
    roles: mergedRoles('repository'),
    vendorSlug: set.vendorSlug,
  };
  const existing = new Set(snapshot.productIds);
  const records: SurfacePlanRecord[] = set.records.map((record, i) => {
    const ids = surfaceIds(record);
    const sha = recordSha256(record);
    const out = (cls: SurfacePlanClass, code: string | null): SurfacePlanRecord => ({
      productKey: record.productKey,
      class: cls,
      code,
      chunk: Math.floor(i / SURFACE_CHUNK_RECORDS),
      productId: ids.productId,
      slug: ids.slug,
      imageId: ids.imageId,
      thumbnailKey: ids.thumbnailKey,
      recordSha256: sha,
    });
    const block = staticSurfaceBlock(record, context);
    if (block) return out('BLOCK', block);
    const bound = snapshot.sourceProducts[record.productKey];
    if (bound) {
      if (bound.productId !== ids.productId) return out('CONFLICT', 'binding_inconsistent');
      if (bound.recordSha256 !== sha) return out('CONFLICT', 'source_revision_changed');
      return out('NOOP', null);
    }
    if (snapshot.vendor.state === 'unbound') return out('BLOCK', 'vendor_unbound');
    const category = snapshot.categories[record.categorySlug];
    if (!category?.eligible) return out('BLOCK', 'category_ineligible');
    // §6: the live placement rule of the leaf, re-checked on the target (the static check used the pinned copy).
    const targets = record.spec.targets as string[];
    if (!category.allowedAnchors || !targets.every((t) => category.allowedAnchors!.includes(t)))
      return out('BLOCK', 'targets_outside_leaf');
    if (existing.has(ids.productId)) return out('CONFLICT', 'id_taken');
    const holder = snapshot.slugs[ids.slug];
    if (holder !== undefined && holder !== ids.productId) return out('CONFLICT', 'slug_taken');
    return out('CREATE', null);
  });
  const counts: Record<SurfacePlanClass, number> = { CREATE: 0, NOOP: 0, CONFLICT: 0, BLOCK: 0 };
  for (const r of records) counts[r.class]++;
  const body = {
    setId: set.setId,
    setSha256: loaded.setSha256,
    verifyReportSha256: loaded.verifyReportSha256,
    vendor: { slug: snapshot.vendor.slug, state: snapshot.vendor.state },
    records,
    chunks: Math.ceil(set.records.length / SURFACE_CHUNK_RECORDS),
    counts,
    uploadPlanSha256: surfaceUploadPlanSha256(set),
  };
  return { ...body, planSha256: sha256(stableJson(body)) };
}
/** The records of one chunk that write (CREATE). */
export const surfaceChunkWork = (plan: SurfacePlan, chunk: number) =>
  plan.records.filter((r) => r.chunk === chunk && r.class === 'CREATE');

/** Raw-bytes sha256 of the inputs a `BULK_SURFACE` batch row records (§6 column repurposing). */
export const SURFACE_INPUT_SHAS = Object.freeze({
  sourcesSha256: CV216_OVERLAY_PINS.sourcesSha256,
  defaultsSha256: CV216_OVERLAY_PINS.defaultsSha256,
});

/**
 * The importer vendor of the surface sets (`renoda-studyo`) as the pinned `seed-import-defaults.json` defines it (name, placeholder
 * e-mail, description), read from the base copy the CV2-16 overlays embed (`CV216_BASE_PINS.defaultsSha256`). The surface path only
 * creates it when it is absent (a scratch database); on live it is the 05b SEED vendor.
 */
export function surfaceVendorDefaults(slug: string = SURFACE_VENDOR_SLUG) {
  if (sha256(CV216_BASE_DEFAULTS_BYTES) !== CV216_BASE_PINS.defaultsSha256)
    throw new Error('cv216_base_pin_mismatch:defaults');
  const { vendors } = z
    .object({
      vendors: z.array(
        z.object({
          slug: z.string(),
          name: z.string().min(1),
          email: z.string().regex(/^[a-z0-9-]+@renoda\.invalid$/),
          description: z.string().min(1),
        }),
      ),
    })
    .parse(JSON.parse(CV216_BASE_DEFAULTS_BYTES));
  const vendor = vendors.find((v) => v.slug === slug);
  if (!vendor) throw new Error('surface_vendor_unknown');
  return {
    slug: vendor.slug,
    name: vendor.name,
    email: vendor.email,
    description: vendor.description,
  };
}

/* ---------------------------------------------------- W1b textured records */

/** The facts of one map the derive step wrote (`surface-derive.ts`). */
export interface DerivedMap {
  sha256: string;
  bytes: number;
  width: number;
  height: number;
}
/** One derived item (`derive.json` of `<input>/<source>/<key>/`): maps, thumbnails, receipt facts. */
export interface DerivedSurfaceItem {
  key: string;
  source: 'ambientcg' | 'polyhaven';
  upstreamId: string;
  upstreamUrl: string;
  zipSha256: string | null;
  physicalSize: { x: number; y: number; unit: 'm'; evidence: 'stated' | 'measured' };
  /** Poly Haven: the artists named on the asset page. */
  authors?: string[];
  /** What the derive step did to the colour map (e.g. "resized to 1024 px, AO baked into colour, WebP"). */
  colorChanges: string;
  maps: { color: DerivedMap; normal: DerivedMap; roughness: DerivedMap };
  thumbnail: { sha256: string; bytes: number };
  variants: {
    key: string;
    color: DerivedMap;
    thumbnail: { sha256: string; bytes: number };
    changes: string;
  }[];
}
export interface TexturedSelectionFields {
  key: string;
  source: 'ambientcg' | 'polyhaven';
  leaf: string;
  tier: string;
  nameTr: string;
  materials: string[];
  colours: string[];
  styleTags: string[];
  targets: ('FLOOR' | 'WALL' | 'CEILING')[];
  variants?: { key: string; nameTr: string; colours: string[] }[];
}
const SOURCE_NAMES: Record<string, string> = { ambientcg: 'ambientCG', polyhaven: 'Poly Haven' };
/** §4 author of a CC0 texture row: ambientCG, or the Poly Haven artist(s) plus "Poly Haven". */
export const texturedAuthor = (source: string, authors?: readonly string[]) =>
  source === 'polyhaven'
    ? `${authors && authors.length ? `${authors.join(', ')} / ` : ''}Poly Haven`
    : 'ambientCG';
export const texturedDescription = (source: string) =>
  `Doku: ${SOURCE_NAMES[source] ?? source}, CC0. Görünüm ve ölçek gerçek ürüne yakındır; fiyat m² başına tahminidir, kesin fiyat için teklif isteyin.`;

/** The record of one selected and derived textured asset (§6); `source` is the `sources-cv216.json` row. */
export function texturedRecord(
  item: TexturedSelectionFields,
  derived: DerivedSurfaceItem,
  source: Cv216Source,
): SurfaceRecord {
  if (derived.key !== item.key || derived.source !== item.source || source.id !== item.source)
    throw new Error('surface_derive_mismatch');
  const band = cv216Defaults(item.leaf);
  const author = texturedAuthor(item.source, derived.authors);
  const cc0 = (changes: string) => ({
    id: source.licenceId,
    url: source.termsUrl,
    author,
    sourceUrl: derived.upstreamUrl,
    changes,
  });
  const renoda = {
    id: RENODA_TEXTURE_LICENCE.id,
    url: RENODA_TEXTURE_LICENCE.url,
    author: 'Renoda',
    sourceUrl: derived.upstreamUrl,
    changes: 'rendered by Renoda from the CC0 maps',
  };
  const row = (
    slot: 'color' | 'normal' | 'roughness' | 'thumbnail',
    map: { sha256: string; bytes: number; width?: number; height?: number },
    licence: z.input<typeof TextureLicenceSchema>,
    variantKey?: string,
  ) => ({
    slot,
    shared: false,
    sha256: map.sha256,
    bytes: map.bytes,
    ext: 'webp' as const,
    source: item.source,
    assetId: item.key,
    licence,
    ...(variantKey ? { variantKey } : {}),
    ...(map.width ? { width: map.width, height: map.height } : {}),
  });
  const selected = item.variants ?? [];
  if (selected.length !== derived.variants.length) throw new Error('surface_derive_mismatch');
  const variants = selected.map((v, i) => {
    const d = derived.variants[i]!;
    if (d.key !== v.key) throw new Error('surface_derive_mismatch');
    return { v, d };
  });
  const image = (t: { sha256: string; bytes: number }) => ({
    role: 'thumbnail' as const,
    sha256: t.sha256,
    bytes: t.bytes,
    width: PAINT_THUMBNAIL_PX,
    height: PAINT_THUMBNAIL_PX,
    format: 'webp' as const,
  });
  return SurfaceRecordSchema.parse({
    source: item.source,
    assetId: item.key,
    productKey: `${item.source}:${item.key}`,
    categorySlug: item.leaf,
    nameTr: item.nameTr,
    descriptionTr: texturedDescription(item.source),
    materials: [...item.materials],
    colours: [...item.colours],
    styleTags: [...item.styleTags],
    spec: {
      targets: [...item.targets],
      priceUnit: 'M2',
      repeatWidth: derived.physicalSize.x,
      repeatHeight: derived.physicalSize.y,
    },
    price: surfaceTierPrice(item.leaf, item.tier, band.priceTry),
    tier: item.tier,
    images: [image(derived.thumbnail), ...variants.map(({ d }) => image(d.thumbnail))],
    textures: [
      row('color', derived.maps.color, cc0(derived.colorChanges)),
      row('normal', derived.maps.normal, cc0('resized to 1024 px, OpenGL normal, WebP lossless')),
      row('roughness', derived.maps.roughness, cc0('resized to 1024 px, greyscale WebP lossless')),
      row('thumbnail', derived.thumbnail, renoda),
      ...variants.flatMap(({ v, d }) => [
        row('color', d.color, cc0(d.changes), v.key),
        row('thumbnail', d.thumbnail, renoda, v.key),
      ]),
    ],
    licence: { id: source.licenceId, url: source.termsUrl, attribution: source.attribution },
    variants: variants.map(({ v }, i) => ({
      key: v.key,
      nameTr: v.nameTr,
      colours: [...v.colours],
      sortOrder: i,
    })),
    upstream: {
      id: derived.upstreamId,
      url: derived.upstreamUrl,
      zipSha256: derived.zipSha256,
      physicalSize: { ...derived.physicalSize },
    },
  });
}
/**
 * §10 step 7: chunk 0 (the canary) holds ≥ 1 Poly Haven product and ≥ 1 product with variants. `surfaceCanaryOrder` keeps the
 * selection order but moves the first such records to the front; `surfaceCanaryProblem` checks a set.
 */
export function surfaceCanaryOrder<T extends Pick<SurfaceRecord, 'source' | 'variants'>>(
  records: readonly T[],
): T[] {
  const first = [
    records.find((r) => r.source === 'polyhaven'),
    records.find((r) => (r.variants ?? []).length > 0),
  ].filter((r, i, all): r is T => !!r && all.indexOf(r) === i);
  return [...first, ...records.filter((r) => !first.includes(r))];
}
export function surfaceCanaryProblem(set: Pick<SurfaceSet, 'records'>): string | null {
  const canary = set.records.slice(0, SURFACE_CHUNK_RECORDS);
  if (!canary.some((r) => r.source === 'polyhaven')) return 'canary_without_polyhaven';
  if (!canary.some((r) => (r.variants ?? []).length > 0)) return 'canary_without_variants';
  return null;
}
/** The W1b set (pure): selected items with their derived facts, in canary order. */
export function buildTexturedSet(
  items: readonly TexturedSelectionFields[],
  derived: Readonly<Record<string, DerivedSurfaceItem>>,
): SurfaceSet {
  const records = items.map((item) => {
    const d = derived[`${item.source}:${item.key}`];
    if (!d) throw new Error('surface_derive_missing');
    const source = cv216Sources().find((s) => s.id === item.source);
    if (!source || source.vendorSlug !== SURFACE_VENDOR_SLUG)
      throw new Error('surface_source_missing');
    return texturedRecord(item, d, source);
  });
  const set = SurfaceSetSchema.parse({
    schemaVersion: 1,
    setId: SURFACE_SET_ID_W1B,
    vendorSlug: SURFACE_VENDOR_SLUG,
    records: surfaceCanaryOrder(records),
  });
  assertSurfaceSetUnique(set);
  return set;
}
