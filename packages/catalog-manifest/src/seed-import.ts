/**
 * CV2-05b-1: pure seed-import plan. Verifies the reviewed S dry-run inputs against code pins, derives
 * deterministic ids/keys/slugs/prices and classifies every selected record against a read-only target
 * snapshot. No file, network, DB or storage access; the worker importer (05b-2/3) does all I/O.
 *
 * Exported ONLY through the `@keyif/catalog-manifest/seed-import` subpath (R2-3): this module and
 * `seed-data.ts` embed megabytes of constants the API and web builds must never load.
 */
import { z } from 'zod';
import { DEFAULT_LIMITS, evaluateGate } from './gate';
import {
  byteCompare,
  indexRegistry,
  planIdentity,
  RegistrySchema,
  sha256,
  stableJson,
  type FamilyRegistry,
} from './identity';
import { A09_REVIEWED_PINS, loadPinnedSelectionRevision3, type SelectionPin } from './selection-r3';
import {
  CategoryRolesSchema,
  HashSchema,
  ManifestSchema,
  OPENING_OPERATIONS,
  OPENING_SLIDE_MODES,
  OPENING_TYPES,
  SelectionSchema,
  type CatalogManifest,
  type CatalogRecord,
  type CategoryRoles,
  type Selection,
  type Source,
} from './schema';
import {
  SEED_DATA,
  SEED_HEIGHTMAPS_BYTES,
  SEED_METADATA_BYTES,
  type SeedDataBytes,
} from './seed-data';
export type { SeedDataBytes } from './seed-data';
import { openingSpecOf } from './opening';
import { parseStrictJson } from './strict-json';
import { seedSlug } from './slug';
import { uuid5 } from './uuid5';

/* ------------------------------------------------------------------ pins */

export interface SeedImportPins {
  /** S `dry-run/*` file bytes. */
  reportSha256: string;
  manifestsSha256: string;
  registrySha256: string;
  /** Selection r3 (and its r2 base inside `selection.base`), counts and total. */
  selection: SelectionPin;
  /** Pins only: the importer never holds these bytes; the report must name them. */
  categoryOverridesSha256: string | null;
  samEquivalentsSha256: string | null;
  /** Raw bytes of `category-roles.json` and its `stableJson(parsed)` digest (= `gate.categoryRolesSha256`). */
  categoryRolesSha256: string;
  categoryRolesStableSha256: string;
  /** Embedded byte pins. */
  canonicalLeavesSha256: string;
  defaultsSha256: string;
  /** A's final manifest / COMPLETED and the supplement, as recorded in `report.adapter`. */
  finalManifestSha256: string;
  finalCompletedSha256: string;
  supplementManifestSha256: string | null;
  supplementCompletedSha256: string | null;
  /** `mobileDerivationPending` ids (`<source>:<modelId>`), sorted. */
  mobileDerivationPendingIds: readonly string[];
  /**
   * Raw-bytes sha256 of the committed `data/seed-v2-metadata.json` (05b-3 `generate`). `null` until that
   * file is generated and reviewed; then the data and the pin land in the same commit (R2-2).
   */
  seedMetadataSha256: string | null;
  /** Raw-bytes sha256 of `data/seed-v2-heightmaps.json` (split from the metadata to fit the 1.5 MB cap, review m9). */
  seedHeightMapsSha256: string | null;
}

/**
 * The reviewed pins of the S dry-run (CV2-05b §2.1). Same seam as `A09_REVIEWED_PINS`: a defaulted
 * parameter; tests inject synthetic pins and no CLI flag changes it. The pin of the committed seed
 * metadata is added in the 05b-3 commit that adds the file, never earlier (R2-2).
 */
export const SEED_IMPORT_PINS: Readonly<SeedImportPins> = Object.freeze({
  reportSha256: '7c15cbcd527a3d01d014ae2b2e13e7e1c50f864bb08304829ee0b8e01d01dde9',
  manifestsSha256: '2d1b38d1ba0c937a4b6d85bb49b8de68f2b9465c77da8a24b3e168c8ce2eb749',
  registrySha256: 'caa0e1c074bc0a1d872929a4c34a91f61f8b59170486e885a1d3b4ff8b05a5dd',
  selection: A09_REVIEWED_PINS.selection,
  categoryOverridesSha256: A09_REVIEWED_PINS.categoryOverridesSha256,
  samEquivalentsSha256: A09_REVIEWED_PINS.samEquivalentsSha256,
  categoryRolesSha256: '2eb2704c4fe0034d3fdfdc045b5fbd83af5c1a390a3560d6dd557d0b2dff6fd9',
  categoryRolesStableSha256: '1972e8eafcfe00bcf485d264de3f998cb65dfb032161732161237a92336b6ca7',
  canonicalLeavesSha256: '4ff6a88e6b0604266650a49e953209ffabb488ef1dac58cba7b0473e1dbbcf6c',
  defaultsSha256: 'e0b074d6e5a1bd67bb0522a773cb920f0c657c086ba4a2bdd26a118dc3ba591c',
  finalManifestSha256: '0ae2cb32d36c4c13d545fe93c4d0ad3b6dbcdf42bbe85e955fa74c14427a1f0f',
  finalCompletedSha256: 'acd6ee7d81de7fb25fb6a209883c452bcd7368256191c3e42cf724e23f3e379b',
  supplementManifestSha256: 'd9395105692e775d785671fd2a57dd9c60773100041810987cdd8ff675a81f6f',
  supplementCompletedSha256: '4484829456ba153dbe70f625d0f70fe31b85f43e7262560e83791d7992eae6d9',
  mobileDerivationPendingIds: Object.freeze([
    'renoda-sam3d:basin-pedestal',
    'renoda-sam3d:coffee-machine-espresso',
    'renoda-sam3d:toilet-close-coupled',
  ]),
  // SEED_METADATA_PIN (the `generate` mode rewrites exactly this line)
  seedMetadataSha256: '4dc646674581ecf313979e37b4e1946874c119bcbed7a99d6b633f74a8b186c5',
  // SEED_HEIGHTMAPS_PIN (the `generate` mode rewrites exactly this line)
  seedHeightMapsSha256: '5018b53205e1d85fc4b51a17755933c73f49cc13f23d79ce81a9c03d08a19493',
});

/* -------------------------------------------------------------- defaults */

export const FIXTURE_TYPES = [
  'NONE',
  'CHANDELIER',
  'PENDANT',
  'SPOT',
  'LED_STRIP',
  'FLOOR_LAMP',
  'TABLE_LAMP',
  'SCONCE',
  // CV2-16a: the pinned defaults name none of these; the CV2-16 importers read them from the overlay defaults.
  'PANEL',
  'LINEAR',
] as const;
export const SeedImportDefaultsSchema = z.strictObject({
  schemaVersion: z.literal(1),
  revision: z.string().min(1),
  note: z.string().min(1),
  priceRoundingTry: z.literal(50),
  leaves: z.record(
    z.string(),
    z.strictObject({
      fixtureType: z.enum(FIXTURE_TYPES),
      priceTry: z
        .strictObject({
          min: z.number().int().positive().multipleOf(50),
          max: z.number().int().positive().multipleOf(50),
        })
        .refine((p) => p.min <= p.max, 'Price range inverted'),
    }),
  ),
  /**
   * CV2-14 14a (CV2-12a F1): `productKey -> leaf` moves a record to another category in the DERIVED metadata only.
   * `recordSha256` keeps hashing the unmodified manifest record. Validated in `verifySeedInputs`.
   */
  categoryRemap: z.record(z.string(), z.string()).optional(),
  vendors: z
    .array(
      z.strictObject({
        slug: z.string().regex(/^[a-z0-9-]{3,60}$/),
        name: z.string().min(1),
        email: z.string().regex(/^[a-z0-9-]+@renoda\.invalid$/),
        sources: z.array(z.enum(['abo', 'renoda-fixture', 'renoda-sam3d'])).min(1),
        description: z.string().min(1),
      }),
    )
    .length(2),
});
export type SeedImportDefaults = z.infer<typeof SeedImportDefaultsSchema>;

/* ------------------------------------------------------------ ids / keys */

/** Fixed namespace (D1) and UUIDv5: moved to `uuid5.ts` (CV2-16b1a) and re-exported unchanged. */
export { SEED_NAMESPACE, uuid5 } from './uuid5';

export interface SeedIds {
  productKey: string;
  modelKey: string;
  productId: string;
  assetId: string;
  imageIds: string[];
}
/** D1/§2.5: `productId = uuid5(productKey)`, `assetId = uuid5(modelKey:asset:1)`, `imageId = uuid5(modelKey:image:<sha>)`. */
export function seedIds(record: CatalogRecord): SeedIds {
  const { productKey, modelKey } = planIdentity(record);
  return {
    productKey,
    modelKey,
    productId: uuid5(productKey),
    assetId: uuid5(`${modelKey}:asset:1`),
    imageIds: record.images.map((image) => uuid5(`${modelKey}:image:${image.sha256}`)),
  };
}
export const vendorId = (slug: string) => uuid5(`vendor:${slug}`);

export { seedSlug };

export const IMAGE_FORMATS = {
  jpeg: { contentType: 'image/jpeg', ext: 'jpg' },
  png: { contentType: 'image/png', ext: 'png' },
  webp: { contentType: 'image/webp', ext: 'webp' },
} as const;
export type ImageFormat = keyof typeof IMAGE_FORMATS;
export const GLB_CONTENT_TYPE = 'model/gltf-binary';

/**
 * F10: the image format comes from the verified bytes, never from a manifest path. Magic bytes only
 * (this package is pure and has no image decoder); the worker importer cross-checks with sharp in 05b-3.
 */
export function imageFormatFromMagic(bytes: Uint8Array): ImageFormat | null {
  const at = (i: number) => bytes[i];
  if (bytes.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'jpeg';
  if (
    bytes.length >= 8 &&
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => at(i) === v)
  )
    return 'png';
  const ascii = (from: number, to: number) =>
    Buffer.from(bytes.subarray(from, to)).toString('latin1');
  if (bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  return null;
}

export interface SeedObject {
  key: string;
  sha256: string;
  bytes: number;
  contentType: string;
}
export interface SeedObjectKeys {
  primary: string;
  mobile: string;
  images: string[];
}
/** D5: `products/<productId>/assets/<assetId>.glb`, `.mobile.glb`, `images/<imageId>.<ext>`. */
export function seedObjectKeys(ids: SeedIds, imageExts: readonly string[]): SeedObjectKeys {
  if (imageExts.length !== ids.imageIds.length) throw new Error('image_format_unsupported');
  return {
    primary: `products/${ids.productId}/assets/${ids.assetId}.glb`,
    mobile: `products/${ids.productId}/assets/${ids.assetId}.mobile.glb`,
    images: ids.imageIds.map((id, i) => `products/${ids.productId}/images/${id}.${imageExts[i]}`),
  };
}

export const ANCHOR_TYPES = {
  floor: 'FLOOR',
  wall: 'WALL',
  ceiling: 'CEILING',
  surface: 'SURFACE',
} as const;

/** §2.4: `price = round(min + (max-min)*h, to 50 TRY)`, `h` = first 32 bits of `sha256(productKey)` / 2^32. */
export function seedProductDefaults(
  productKey: string,
  categorySlug: string,
  defaults: SeedImportDefaults,
): { fixtureType: (typeof FIXTURE_TYPES)[number]; price: number } {
  const row = Object.hasOwn(defaults.leaves, categorySlug)
    ? defaults.leaves[categorySlug]
    : undefined;
  if (!row) throw new Error('defaults_category_missing');
  const h = Buffer.from(sha256(productKey).slice(0, 8), 'hex').readUInt32BE(0) / 2 ** 32;
  const step = defaults.priceRoundingTry;
  const raw = row.priceTry.min + (row.priceTry.max - row.priceTry.min) * h;
  const price = Math.min(
    row.priceTry.max,
    Math.max(row.priceTry.min, Math.round(raw / step) * step),
  );
  return { fixtureType: row.fixtureType, price };
}

/** The category a record is imported under: the optional reviewed `categoryRemap`, else the manifest's own leaf. */
export function seedCategorySlug(
  productKey: string,
  manifestSlug: string,
  defaults: SeedImportDefaults,
): string {
  const remap = defaults.categoryRemap;
  return remap && Object.hasOwn(remap, productKey) ? remap[productKey]! : manifestSlug;
}

/* --------------------------------------------------------------- verify */

export interface SeedInputBytes {
  manifests: Uint8Array;
  registry: Uint8Array;
  report: Uint8Array;
}
export interface VerifiedSeedRecord {
  record: CatalogRecord;
  productKey: string;
  modelKey: string;
  ids: SeedIds;
  publicName: string;
  scaleEvidence: string;
  /** Registry `originalKey`, ABO only (NULL for fixtures/SAM); never committed (R2-4). */
  familyOriginalKey: string | null;
  mobilePending: boolean;
}
export interface VerifiedSeedInputs {
  hashes: {
    manifests: string;
    registry: string;
    report: string;
    selection: string;
    gate: string;
    categoryRoles: string;
    /** sha256 of the raw `seed-import-defaults.json` bytes: the reviewed pin quoted in the G-A1 text. */
    defaults: string;
  };
  manifests: CatalogManifest[];
  roles: CategoryRoles;
  selection: Selection;
  defaults: SeedImportDefaults;
  selected: VerifiedSeedRecord[];
  /**
   * CV2-16d1: reviewed per-model piece prices (`modelId` -> TRY) of the opening delta. Absent for the seed, whose prices come from
   * `seedProductDefaults`. `verifyOpeningDelta` validates them (band, multiples of 50, no missing/extra key) before they get here.
   */
  priceByModelId?: Readonly<Record<string, number>>;
}

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('utf8');
const strict = (bytes: Uint8Array) => parseStrictJson(text(bytes));
const need = (ok: boolean, code: string) => {
  if (!ok) throw new Error(code);
};
const ReportShape = z.object({
  gate: z.unknown(),
  adapter: z.object({
    manifestSha256: HashSchema,
    completedSha256: HashSchema,
    categoryOverrides: z.object({ sha256: HashSchema }).nullable(),
    samEquivalentsSha256: HashSchema.nullable(),
    supplement: z.object({ manifestSha256: HashSchema, completedSha256: HashSchema }).nullable(),
  }),
});
type GateReport = ReturnType<typeof evaluateGate>;

/**
 * Hashes the embedded bytes against the pins (`input_pin_mismatch:<name>`). Pure; used by `verify`,
 * `generate` and the in-image `verify --self-check` (05h), which proves the image carries reviewed data.
 */
export function assertEmbeddedSeedData(
  data: SeedDataBytes = SEED_DATA,
  pins: SeedImportPins = SEED_IMPORT_PINS,
): void {
  for (const [name, bytes, pin] of [
    ['selection', data.selectionR3, pins.selection.sha256],
    ['selection_base', data.selectionR2, pins.selection.base.sha256],
    ['category_roles', data.categoryRoles, pins.categoryRolesSha256],
    ['canonical_leaves', data.canonicalLeaves, pins.canonicalLeavesSha256],
    ['defaults', data.seedImportDefaults, pins.defaultsSha256],
  ] as const)
    need(sha256(bytes) === pin, `input_pin_mismatch:${name}`);
}

/**
 * CV2-05b §2.1: pin checks, strict parses, gate recompute (`gate_recompute_mismatch`), F1 identity
 * checks and plan invariants. Pure after the reads; throws an `Error` whose message is a stable code.
 */
export function verifySeedInputs(
  input: SeedInputBytes,
  pins: SeedImportPins = SEED_IMPORT_PINS,
  data: SeedDataBytes = SEED_DATA,
): VerifiedSeedInputs {
  // 1. input pins (three files) and embedded data pins.
  need(sha256(input.manifests) === pins.manifestsSha256, 'input_pin_mismatch:manifests');
  need(sha256(input.registry) === pins.registrySha256, 'input_pin_mismatch:registry');
  need(sha256(input.report) === pins.reportSha256, 'input_pin_mismatch:report');
  assertEmbeddedSeedData(data, pins);

  // 2. strict parses.
  const manifests = z.array(ManifestSchema).parse(strict(input.manifests));
  const registry = RegistrySchema.parse(strict(input.registry));
  const report = ReportShape.parse(strict(input.report));
  const roles = CategoryRolesSchema.parse(parseStrictJson(data.categoryRoles));
  need(
    sha256(stableJson(roles)) === pins.categoryRolesStableSha256,
    'input_pin_mismatch:category_roles_stable',
  );
  const leaves = z.array(z.string()).parse(parseStrictJson(data.canonicalLeaves));
  need(
    leaves.length === Object.keys(roles).length &&
      leaves.every((slug) => Object.hasOwn(roles, slug)),
    'category_role_keys_mismatch',
  );
  const defaults = SeedImportDefaultsSchema.parse(parseStrictJson(data.seedImportDefaults));
  const base = SelectionSchema.parse(parseStrictJson(data.selectionR2));
  const selection = loadPinnedSelectionRevision3(
    Buffer.from(data.selectionR3),
    base,
    pins.selection,
  );

  // The report must name exactly the pinned upstream artifacts.
  const adapter = report.adapter;
  for (const [name, actual, pin] of [
    ['final_manifest', adapter.manifestSha256, pins.finalManifestSha256],
    ['final_completed', adapter.completedSha256, pins.finalCompletedSha256],
    ['category_overrides', adapter.categoryOverrides?.sha256 ?? null, pins.categoryOverridesSha256],
    ['sam_equivalents', adapter.samEquivalentsSha256, pins.samEquivalentsSha256],
    [
      'supplement_manifest',
      adapter.supplement?.manifestSha256 ?? null,
      pins.supplementManifestSha256,
    ],
    [
      'supplement_completed',
      adapter.supplement?.completedSha256 ?? null,
      pins.supplementCompletedSha256,
    ],
  ] as const)
    need(actual === pin, `input_pin_mismatch:${name}`);

  // 3. gate recompute, byte-equal to the report; `categoryRolesMatchesA` is false by design and unchecked.
  const gate: GateReport = evaluateGate(
    manifests,
    selection,
    DEFAULT_LIMITS,
    roles,
    leaves,
    adapter.manifestSha256,
  );
  need(stableJson(gate) === stableJson(report.gate), 'gate_recompute_mismatch');
  need(gate.seedAdmissible, 'seed_not_admissible');
  need(gate.selectedCount === pins.selection.total, 'selected_count_mismatch');
  need(gate.seedBlockers.length === 0, 'seed_blockers_present');
  need(gate.selectionSha256 === pins.selection.sha256, 'input_pin_mismatch:selection_gate');
  need(
    gate.categoryRolesSha256 === pins.categoryRolesStableSha256,
    'input_pin_mismatch:category_roles_gate',
  );
  const pending = manifests
    .flatMap((m) => m.records)
    .filter((r) => r.selectedSeed && r.mobile && 'derivation' in r.mobile)
    .map((r) => `${r.source}:${r.modelId}`)
    .sort(byteCompare);
  need(
    gate.mobileDerivationPending === pins.mobileDerivationPendingIds.length &&
      stableJson(pending) === stableJson([...pins.mobileDerivationPendingIds].sort(byteCompare)),
    'mobile_pending_mismatch',
  );

  // 4. identity (F1): the registry covers ABO only.
  const members = indexRegistry(registry);
  need(
    registry.families.every((row) => row.source === 'abo'),
    'registry_non_abo_source',
  );
  const families = new Map<string, FamilyRegistry['families'][number]>(
    registry.families.map((row) => [row.familyKey, row]),
  );
  const gateRows = new Map(gate.records.map((row) => [row.id, row]));
  const selected: VerifiedSeedRecord[] = [];
  for (const record of manifests.flatMap((m) => m.records)) {
    if (!record.selectedSeed) continue;
    const id = `${record.source}:${record.modelId}`;
    const identity = planIdentity(record);
    let familyOriginalKey: string | null = null;
    if (record.source === 'abo') {
      const family = families.get(record.familyKey);
      need(!!family && family.members.includes(record.modelId), 'registry_member_missing');
      need(
        members.get(`abo:${record.modelId}`) === record.familyKey,
        'registry_member_wrong_family',
      );
      familyOriginalKey = family!.originalKey;
    } else
      need(
        record.familyKey === `${record.source}:family:${sha256(record.modelId).slice(0, 32)}`,
        'family_key_formula_mismatch',
      );
    const row = gateRows.get(id);
    need(
      !!row && row.admitted && row.selected && row.identity?.productKey === identity.productKey,
      'gate_row_missing',
    );
    selected.push({
      record,
      productKey: identity.productKey,
      modelKey: identity.modelKey,
      ids: seedIds(record),
      publicName: row!.publicName,
      scaleEvidence: row!.scaleEvidence,
      familyOriginalKey,
      mobilePending: !!record.mobile && 'derivation' in record.mobile,
    });
  }
  selected.sort((a, b) => byteCompare(a.productKey, b.productKey));

  // 5. plan invariants.
  need(selected.length === gate.selectedCount, 'selected_count_mismatch');
  need(
    new Set(selected.map((s) => s.productKey)).size === selected.length,
    'multi_model_family_unsupported',
  );
  need(
    new Set(selected.map((s) => s.modelKey)).size === selected.length,
    'multi_model_family_unsupported',
  );
  for (const s of selected) {
    need(
      s.record.images.length === 2 && new Set(s.record.images.map((i) => i.sha256)).size === 2,
      'image_set_invalid',
    );
    need(!!s.record.primary && !!s.record.mobile && !!s.record.dimensions, 'record_incomplete');
    need(Object.hasOwn(defaults.leaves, s.record.categorySlug), 'defaults_category_missing');
    const licence = s.record.modelProvenance?.licence;
    need(
      !!licence && !!licence.id && !!licence.termsUrl && !!licence.attribution,
      'licence_incomplete',
    );
    need(
      s.record.images.every(
        (i) => !!i.licence?.id && !!i.licence.termsUrl && !!i.licence.attribution,
      ),
      'licence_incomplete',
    );
  }
  // CV2-14 14a: a remap may only name an object leaf of the defaults and, for a selected product, a leaf that allows the
  // record's mount (the role table), so it cannot smuggle a record into a category that would refuse it. A key that
  // matches no selected product is inert here (the synthetic sets carry none); the real committed metadata is
  // asserted to carry every remapped key by the package test "categoryRemap is applied to the committed metadata".
  const selectedByKey = new Map(selected.map((s) => [s.productKey, s]));
  for (const [key, leaf] of Object.entries(defaults.categoryRemap ?? {})) {
    need(
      Object.hasOwn(defaults.leaves, leaf) && Object.hasOwn(roles, leaf),
      'category_remap_leaf_missing',
    );
    const target = selectedByKey.get(key);
    need(
      !target || roles[leaf]!.mounts.includes(target.record.mount),
      'category_remap_mount_mismatch',
    );
  }
  return {
    hashes: {
      manifests: pins.manifestsSha256,
      registry: pins.registrySha256,
      report: pins.reportSha256,
      selection: gate.selectionSha256,
      gate: sha256(stableJson(gate)),
      categoryRoles: gate.categoryRolesSha256,
      // Verified equal to `pins.defaultsSha256` by `assertEmbeddedSeedData` above.
      defaults: sha256(data.seedImportDefaults),
    },
    manifests,
    roles,
    selection,
    defaults,
    selected,
  };
}

/* ------------------------------------------------------ images / objects */

/**
 * sha256 -> format name from the export index (magic bytes). Returns the per-record image content
 * types and extensions; anything but jpeg/png/webp is `image_format_unsupported`.
 */
export function resolveImageFormats(
  verified: VerifiedSeedInputs,
  formats: Readonly<Record<string, string>>,
): Map<string, { contentType: string; ext: string }> {
  const result = new Map<string, { contentType: string; ext: string }>();
  for (const s of verified.selected)
    for (const image of s.record.images) {
      const format = Object.hasOwn(formats, image.sha256) ? formats[image.sha256] : undefined;
      if (!format || !Object.hasOwn(IMAGE_FORMATS, format))
        throw new Error('image_format_unsupported');
      result.set(image.sha256, IMAGE_FORMATS[format as ImageFormat]);
    }
  return result;
}

function recordObjects(
  s: VerifiedSeedRecord,
  formats: ReturnType<typeof resolveImageFormats>,
  derived: Readonly<Record<string, { sha256: string; bytes: number }>>,
) {
  const record = s.record;
  const exts = record.images.map((i) => formats.get(i.sha256)!.ext);
  const keys = seedObjectKeys(s.ids, exts);
  const primary: SeedObject = {
    key: keys.primary,
    sha256: record.primary!.sha256,
    bytes: record.primary!.bytes,
    contentType: GLB_CONTENT_TYPE,
  };
  const mobileFacts = record.mobile && !('derivation' in record.mobile) ? record.mobile : undefined;
  const derivedMobile = Object.hasOwn(derived, s.modelKey) ? derived[s.modelKey] : undefined;
  const mobile: SeedObject | null = mobileFacts
    ? {
        key: keys.mobile,
        sha256: mobileFacts.sha256,
        bytes: mobileFacts.bytes,
        contentType: GLB_CONTENT_TYPE,
      }
    : derivedMobile
      ? { key: keys.mobile, ...derivedMobile, contentType: GLB_CONTENT_TYPE }
      : null;
  const images: SeedObject[] = record.images.map((image, i) => ({
    key: keys.images[i]!,
    sha256: image.sha256,
    bytes: image.bytes,
    contentType: formats.get(image.sha256)!.contentType,
  }));
  return { keys, primary, mobile, images };
}

/* ------------------------------------------------------------- metadata */

/** The committed object-key shape (D5): `products/<uuid>/(assets|images)/<file>`. */
export const SEED_KEY_PATTERN =
  /^products\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(assets|images)\/[A-Za-z0-9._-]+$/;
export const ObjectSchema = z.strictObject({
  key: z.string().regex(SEED_KEY_PATTERN),
  sha256: HashSchema,
  bytes: z.number().int().positive(),
  contentType: z.string().min(1),
});
export const LicenceBlock = z.strictObject({
  id: z.string().min(1),
  termsUrl: z.string().min(1),
  attribution: z.string().min(1),
  changes: z.string().min(1),
  author: z.string().min(1),
  sourceUrl: z.string().min(1),
});
export const SeedMetadataRecordSchema = z.strictObject({
  productKey: z.string().min(1),
  modelKey: z.string().min(1),
  source: z.enum(['abo', 'renoda-fixture', 'renoda-sam3d']),
  modelId: z.string().min(1),
  upstreamItemId: z.string().nullable(),
  ids: z.strictObject({
    productId: z.string().uuid(),
    assetId: z.string().uuid(),
    imageIds: z.array(z.string().uuid()).length(2),
  }),
  slug: z.string().min(1),
  publicName: z.string().min(1),
  categorySlug: z.string().min(1),
  mount: z.enum(['floor', 'wall', 'ceiling', 'surface']),
  anchorType: z.enum(['FLOOR', 'WALL', 'CEILING', 'SURFACE']),
  fixtureType: z.enum(FIXTURE_TYPES),
  price: z.number().int().positive(),
  dimensions: z.strictObject({
    width: z.number().positive(),
    depth: z.number().positive(),
    height: z.number().positive(),
  }),
  scaleEvidence: z.string().min(1),
  vendorSlug: z.string().min(1),
  primary: ObjectSchema.extend({
    triangles: z.number().int().nonnegative(),
    bounds: z.strictObject({
      min: z.tuple([z.number(), z.number(), z.number()]),
      max: z.tuple([z.number(), z.number(), z.number()]),
    }),
  }),
  /** `null` sha/bytes: the worker derives it in `stage` and the bundle-dependent `generate` fills it (05b-3). */
  mobile: z.union([
    ObjectSchema.extend({ derivation: z.undefined().optional() }),
    z.strictObject({
      key: z.string().min(1),
      contentType: z.string().min(1),
      derivation: z.literal('worker'),
    }),
  ]),
  images: z
    .array(
      ObjectSchema.extend({
        width: z.number().int().positive(),
        height: z.number().int().positive(),
        role: z.string().min(1),
        licence: LicenceBlock,
      }),
    )
    .length(2),
  licence: z.strictObject({
    model: LicenceBlock,
    generator: z
      .strictObject({ name: z.string(), endpoint: z.string().optional(), termsUrl: z.string() })
      .nullable(),
    appearance: z.string().nullable(),
    photoProvenance: z
      .strictObject({
        sourceUrl: z.string(),
        licenceId: z.string(),
        author: z.string(),
        changes: z.string(),
        paintedInputRetained: z.literal(false),
      })
      .nullable(),
  }),
  recordSha256: HashSchema,
  /**
   * CV2-16d1-lite / CV2-16d1: the `product_opening_specs` row of a door/window (type, operation and the 16d0a columns).
   * Absent for every other record, so the pinned seed metadata and its `manifestPartSha256` are unchanged.
   */
  opening: z
    .strictObject({
      type: z.enum(OPENING_TYPES),
      operation: z.enum(OPENING_OPERATIONS),
      /** CV2-16d1: the clear passage (`clear_width/height`) and the other 16d0a columns; optional ones are absent when NULL. */
      nominal: z.strictObject({
        width: z.number().positive().finite(),
        height: z.number().positive().finite(),
      }),
      sillHeight: z.number().nonnegative().finite().optional(),
      slideDepth: z.number().positive().max(0.3).optional(),
      stackHint: z.enum(['LEFT', 'RIGHT']).optional(),
      /** CV2-16g1b-1a-i: SLIDING only; absent when NULL, so every existing record and the pinned metadata hash are unchanged. */
      slideMode: z.enum(OPENING_SLIDE_MODES).optional(),
    })
    .optional(),
});
export type SeedMetadataRecord = z.infer<typeof SeedMetadataRecordSchema>;
export const SeedMetadataSchema = z.strictObject({
  schemaVersion: z.literal(1),
  derivedFrom: z.strictObject({
    manifestsSha256: HashSchema,
    registrySha256: HashSchema,
    reportSha256: HashSchema,
    selectionSha256: HashSchema,
    gateSha256: HashSchema,
    defaultsSha256: HashSchema,
    /** sha256(stableJson(records)): the pure manifest-derived part a live `plan` can re-derive (R2-2). */
    manifestPartSha256: HashSchema,
  }),
  records: z.array(SeedMetadataRecordSchema),
});
export type SeedMetadata = z.infer<typeof SeedMetadataSchema>;

const vendorFor = (verified: VerifiedSeedInputs, source: Source) => {
  const vendor = verified.defaults.vendors.find((v) => v.sources.includes(source));
  if (!vendor) throw new Error('vendor_missing');
  return vendor.slug;
};

/**
 * The PURE manifest-derived part of the committed seed metadata (R2-2): no `height_map`, no
 * derived-mobile records (those come from the bundle in 05b-3 `generate`), no `private_name`, no
 * receipts, no server paths, no asset URLs. `recordSha256` is the hash of the FULL manifest record
 * (it discloses nothing) and is carried unchanged into every row, local or live.
 *
 * `imageFormats` (sha256 -> `jpeg|png|webp`) comes from the export tool's index (magic bytes): image
 * object keys need an extension and the manifests carry none.
 */
export function deriveSeedMetadata(
  verified: VerifiedSeedInputs,
  imageFormats: Readonly<Record<string, string>>,
): SeedMetadata {
  const formats = resolveImageFormats(verified, imageFormats);
  const records = verified.selected.map((s): SeedMetadataRecord => {
    const r = s.record;
    const objects = recordObjects(s, formats, {});
    const categorySlug = seedCategorySlug(s.productKey, r.categorySlug, verified.defaults);
    const defaults = seedProductDefaults(s.productKey, categorySlug, verified.defaults);
    const reviewedPrice =
      verified.priceByModelId && Object.hasOwn(verified.priceByModelId, r.modelId)
        ? verified.priceByModelId[r.modelId]
        : undefined;
    const licence = r.modelProvenance!.licence;
    // CV2-16d1-lite: a door/window needs its opening block, a wall anchor and the category's type; cam-bolme (and every
    // other leaf) must carry none. Refused here, before any metadata exists.
    openingSpecOf({
      categorySlug,
      mount: r.mount,
      anchorType: ANCHOR_TYPES[r.mount],
      opening: r.opening,
    });
    return SeedMetadataRecordSchema.parse({
      productKey: s.productKey,
      modelKey: s.modelKey,
      source: r.source,
      modelId: r.modelId,
      upstreamItemId: r.upstreamItemId ?? null,
      ids: { productId: s.ids.productId, assetId: s.ids.assetId, imageIds: s.ids.imageIds },
      slug: seedSlug(s.publicName, s.productKey),
      publicName: s.publicName,
      categorySlug,
      mount: r.mount,
      anchorType: ANCHOR_TYPES[r.mount],
      fixtureType: defaults.fixtureType,
      price: reviewedPrice ?? defaults.price,
      dimensions: r.dimensions,
      scaleEvidence: s.scaleEvidence,
      vendorSlug: vendorFor(verified, r.source),
      primary: {
        ...objects.primary,
        triangles: r.primary!.triangles,
        bounds: r.primary!.bounds,
      },
      mobile: objects.mobile ?? {
        key: objects.keys.mobile,
        contentType: GLB_CONTENT_TYPE,
        derivation: 'worker',
      },
      images: r.images.map((image, i) => ({
        ...objects.images[i]!,
        width: image.width,
        height: image.height,
        role: image.role,
        licence: image.licence!,
      })),
      licence: {
        model: licence,
        generator: r.modelProvenance!.generator ?? null,
        appearance: r.modelProvenance!.appearance?.value ?? null,
        photoProvenance: r.photoProvenance ?? null,
      },
      recordSha256: sha256(stableJson(r)),
      ...(r.opening
        ? {
            opening: {
              type: r.opening.type,
              operation: r.opening.operation,
              nominal: r.opening.nominal,
              ...(r.opening.sillHeight === undefined ? {} : { sillHeight: r.opening.sillHeight }),
              ...(r.opening.slideDepth === undefined ? {} : { slideDepth: r.opening.slideDepth }),
              ...(r.opening.stackHint === undefined ? {} : { stackHint: r.opening.stackHint }),
              ...(r.opening.slideMode === undefined ? {} : { slideMode: r.opening.slideMode }),
            },
          }
        : {}),
    });
  });
  return {
    schemaVersion: 1,
    derivedFrom: {
      manifestsSha256: verified.hashes.manifests,
      registrySha256: verified.hashes.registry,
      reportSha256: verified.hashes.report,
      selectionSha256: verified.hashes.selection,
      gateSha256: verified.hashes.gate,
      defaultsSha256: verified.hashes.defaults,
      manifestPartSha256: sha256(stableJson(records)),
    },
    records,
  };
}

/* ----------------------------------------------------------------- plan */

export type SeedAnchor = 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE';
export type VendorState = 'absent' | 'bound' | 'unbound';
/** Read-only description of the target, produced by the worker `snapshot` (05b-2). */
export interface SeedSnapshot {
  categories: Readonly<Record<string, { leaf: boolean; active: boolean }>>;
  /** Allowed anchors per category from `category_placement_rules`. */
  placementRules: Readonly<Record<string, readonly SeedAnchor[]>>;
  vendorFreePlan: boolean;
  /** Provenance rows: bound products and models (`record_sha256`). */
  boundProducts: Readonly<Record<string, { productId: string }>>;
  boundModels: Readonly<Record<string, { productKey: string; recordSha256: string }>>;
  /** Every existing product id / slug, bound or not (the plan separates the unbound ones). */
  productIds: readonly string[];
  productSlugs: readonly string[];
  vendors: Readonly<Record<string, VendorState>>;
}
export const EMPTY_SNAPSHOT: SeedSnapshot = Object.freeze({
  categories: Object.freeze({}),
  placementRules: Object.freeze({}),
  vendorFreePlan: false,
  boundProducts: Object.freeze({}),
  boundModels: Object.freeze({}),
  productIds: Object.freeze([]),
  productSlugs: Object.freeze([]),
  vendors: Object.freeze({}),
});

export type PlanClass = 'CREATE' | 'NOOP' | 'CONFLICT' | 'BLOCK';
export const PlanRecordSchema = z.strictObject({
  productKey: z.string(),
  modelKey: z.string(),
  class: z.enum(['CREATE', 'NOOP', 'CONFLICT', 'BLOCK']),
  code: z.string().nullable(),
  productId: z.string(),
  assetId: z.string(),
  slug: z.string(),
  vendorSlug: z.string(),
  anchorType: z.enum(['FLOOR', 'WALL', 'CEILING', 'SURFACE']),
  fixtureType: z.enum(FIXTURE_TYPES),
  price: z.number().int(),
  recordSha256: HashSchema,
  familyOriginalKey: z.string().nullable(),
  objectKeys: z.strictObject({
    primary: z.string(),
    mobile: z.string(),
    images: z.array(z.string()),
  }),
});
export const SeedImportPlanSchema = z.strictObject({
  schemaVersion: z.literal(1),
  inputs: z.strictObject({
    manifestsSha256: HashSchema,
    registrySha256: HashSchema,
    reportSha256: HashSchema,
    selectionSha256: HashSchema,
    gateSha256: HashSchema,
    defaultsSha256: HashSchema,
  }),
  vendors: z.array(
    z.strictObject({
      slug: z.string(),
      id: z.string(),
      userEmail: z.string(),
      name: z.string(),
      state: z.enum(['absent', 'bound', 'unbound']),
    }),
  ),
  records: z.array(PlanRecordSchema),
  counts: z.strictObject({
    CREATE: z.number().int(),
    NOOP: z.number().int(),
    CONFLICT: z.number().int(),
    BLOCK: z.number().int(),
  }),
  /** Environment-independent: `{key, sha256, bytes, contentType}`, sorted by key. */
  uploadPlan: z.array(ObjectSchema),
  uploadPlanSha256: HashSchema,
  /** Covers everything above; no URLs, no environment-specific numbers (F6). */
  planSha256: HashSchema,
});
export type SeedImportPlan = z.infer<typeof SeedImportPlanSchema>;
export type PlanRecord = z.infer<typeof PlanRecordSchema>;

/* ----------------------------------------------- committed metadata file */

export { HeightMapSchema, type HeightMapValue } from './height-map';
import { HeightMapSchema, type HeightMapValue } from './height-map';

const BoundsValueSchema = z.strictObject({
  min: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
  max: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
});
/** Measured facts of a mobile file the worker derived (the manifest has none for it). */
export const DerivedMobileFactsSchema = z.strictObject({
  triangles: z.number().int().nonnegative(),
  maxTexturePx: z.number().int().nonnegative(),
  bounds: BoundsValueSchema,
});
export const SeedFileRecordSchema = SeedMetadataRecordSchema.omit({ mobile: true }).extend({
  mobile: ObjectSchema.extend({ derived: DerivedMobileFactsSchema.optional() }),
});
export type SeedFileRecord = z.infer<typeof SeedFileRecordSchema>;
/**
 * The committed `data/seed-v2-metadata.json` (05b-3, R2-2, §2.15): the pure manifest-derived part plus the
 * measured facts of derived mobile files. The height maps live in the sibling `seed-v2-heightmaps.json` (the
 * spec's own contingency: together they exceed the 1.5 MB cap, 1.83 MB measured on the real S data). No binaries,
 * no `private_name`, no server paths, no receipts, no URLs.
 */
export const SeedMetadataFileSchema = z.strictObject({
  schemaVersion: z.literal(1),
  derivedFrom: SeedMetadataSchema.shape.derivedFrom,
  records: z.array(SeedFileRecordSchema),
});
export type SeedMetadataFile = z.infer<typeof SeedMetadataFileSchema>;
/** The committed `data/seed-v2-heightmaps.json`: one 16 x 16 map per model, bound to the metadata by its manifest part. */
export const SeedHeightMapsSchema = z.strictObject({
  schemaVersion: z.literal(1),
  manifestPartSha256: HashSchema,
  maps: z.record(z.string(), HeightMapSchema),
});
export type SeedHeightMaps = z.infer<typeof SeedHeightMapsSchema>;
/** Hard cap on each committed file (spec R2-3). */
export const SEED_METADATA_MAX_BYTES = 1_500_000;

/** Per-record stage output (`stage` mode): the facts only the bundle can give. */
export const StageSchema = z.strictObject({
  schemaVersion: z.literal(1),
  inputs: z.strictObject({
    manifestsSha256: HashSchema,
    registrySha256: HashSchema,
    reportSha256: HashSchema,
    defaultsSha256: HashSchema,
    bundleSha256: HashSchema,
  }),
  records: z.record(
    z.string(),
    z.strictObject({
      heightMap: HeightMapSchema,
      /** The mobile file as measured (A's, equal to the manifest) or the derived one. */
      mobile: z.strictObject({ sha256: HashSchema, bytes: z.number().int().positive() }),
    }),
  ),
  derived: z.record(
    z.string(),
    DerivedMobileFactsSchema.extend({ sha256: HashSchema, bytes: z.number().int().positive() }),
  ),
  /** sha256 -> `jpeg|png|webp` from the bundle index, cross-checked against decoded bytes. */
  imageFormats: z.record(HashSchema, z.string()),
});
export type Stage = z.infer<typeof StageSchema>;

/**
 * Merges the stage output into the pure manifest-derived part. Pure and deterministic: the derived mobile
 * records, the height maps and nothing else. Throws stable codes (`stage_record_missing`,
 * `stage_record_extra`, `stage_mobile_mismatch`, `stage_derived_missing`, `stage_derived_extra`).
 */
export function buildSeedMetadataFile(pure: SeedMetadata, stage: Stage): SeedMetadataFile {
  const keys = new Set(pure.records.map((r) => r.modelKey));
  for (const k of Object.keys(stage.records)) need(keys.has(k), 'stage_record_extra');
  const pending = new Set(
    pure.records.filter((r) => 'derivation' in r.mobile).map((r) => r.modelKey),
  );
  for (const k of Object.keys(stage.derived)) need(pending.has(k), 'stage_derived_extra');
  const records = pure.records.map((r): SeedFileRecord => {
    const staged = Object.hasOwn(stage.records, r.modelKey) ? stage.records[r.modelKey] : undefined;
    need(!!staged, 'stage_record_missing');
    let mobile: SeedFileRecord['mobile'];
    if ('derivation' in r.mobile) {
      const derived = Object.hasOwn(stage.derived, r.modelKey)
        ? stage.derived[r.modelKey]
        : undefined;
      need(!!derived, 'stage_derived_missing');
      need(
        staged!.mobile.sha256 === derived!.sha256 && staged!.mobile.bytes === derived!.bytes,
        'stage_mobile_mismatch',
      );
      mobile = {
        key: r.mobile.key,
        sha256: derived!.sha256,
        bytes: derived!.bytes,
        contentType: r.mobile.contentType,
        derived: {
          triangles: derived!.triangles,
          maxTexturePx: derived!.maxTexturePx,
          bounds: derived!.bounds,
        },
      };
    } else {
      need(
        staged!.mobile.sha256 === r.mobile.sha256 && staged!.mobile.bytes === r.mobile.bytes,
        'stage_mobile_mismatch',
      );
      mobile = {
        key: r.mobile.key,
        sha256: r.mobile.sha256,
        bytes: r.mobile.bytes,
        contentType: r.mobile.contentType,
      };
    }
    const { mobile: _drop, ...rest } = r;
    void _drop;
    return SeedFileRecordSchema.parse({ ...rest, mobile });
  });
  return SeedMetadataFileSchema.parse({
    schemaVersion: 1,
    derivedFrom: pure.derivedFrom,
    records,
  });
}

/** The height maps of the stage output as a committed file (same record order as the metadata). */
export function buildSeedHeightMaps(pure: SeedMetadata, stage: Stage): SeedHeightMaps {
  const maps: Record<string, HeightMapValue> = {};
  for (const r of pure.records) {
    const staged = Object.hasOwn(stage.records, r.modelKey) ? stage.records[r.modelKey] : undefined;
    need(!!staged, 'stage_record_missing');
    maps[r.modelKey] = staged!.heightMap;
  }
  return SeedHeightMapsSchema.parse({
    schemaVersion: 1,
    manifestPartSha256: pure.derivedFrom.manifestPartSha256,
    maps,
  });
}

/** Inverse of `buildSeedMetadataFile`: strips the derived mobile marker back to the pure shape. */
export function manifestPartOf(file: SeedMetadataFile): SeedMetadata {
  const records = file.records.map((r): SeedMetadataRecord => {
    const { mobile, ...rest } = r;
    const { derived, ...object } = mobile;
    return SeedMetadataRecordSchema.parse({
      ...rest,
      mobile: derived
        ? { key: object.key, contentType: object.contentType, derivation: 'worker' }
        : object,
    });
  });
  return { schemaVersion: 1, derivedFrom: file.derivedFrom, records };
}

/**
 * The exact bytes `generate` commits. Keys sorted (byte order), objects pretty-printed with two spaces, arrays
 * of scalars on one line without spaces (height maps are 2 x n*n numbers per record and must fit the
 * 1.5 MB cap), trailing newline. Deterministic; the file is listed in `.prettierignore` because prettier
 * would re-wrap the number arrays and so change the pinned bytes.
 */
export function serializeSeedMetadata(file: SeedMetadataFile | SeedHeightMaps): string {
  const scalar = (v: unknown) => v === null || typeof v !== 'object';
  const write = (value: unknown, indent: string): string => {
    if (Array.isArray(value)) {
      if (value.every(scalar)) return `[${value.map((v) => JSON.stringify(v)).join(',')}]`;
      const inner = `${indent}  `;
      return `[\n${value.map((v) => inner + write(v, inner)).join(',\n')}\n${indent}]`;
    }
    if (value && typeof value === 'object') {
      const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => byteCompare(a, b));
      if (!entries.length) return '{}';
      const inner = `${indent}  `;
      return `{\n${entries
        .map(([k, v]) => `${inner}${JSON.stringify(k)}: ${write(v, inner)}`)
        .join(',\n')}\n${indent}}`;
    }
    return JSON.stringify(value);
  };
  return `${write(file, '')}\n`;
}

/** Same deterministic serialisation for the height-map file. */
export const serializeHeightMaps = serializeSeedMetadata;

export interface LoadedSeedMetadata {
  file: SeedMetadataFile;
  heightMaps: SeedHeightMaps;
  defaults: SeedImportDefaults;
  sha256: string;
  heightMapsSha256: string;
}
/**
 * Loads the committed metadata (embedded by default). Pin, size cap, strict parse, schema, the
 * `manifestPartSha256` recomputation and the binding to the reviewed input pins are all checked;
 * `seed_metadata_unavailable` when the file has not been generated yet.
 */
export function loadSeedMetadata(
  bytes: Uint8Array | string | null = SEED_METADATA_BYTES,
  pins: SeedImportPins = SEED_IMPORT_PINS,
  data: SeedDataBytes = SEED_DATA,
  heightMapBytes: Uint8Array | string | null = SEED_HEIGHTMAPS_BYTES,
): LoadedSeedMetadata {
  need(bytes !== null && heightMapBytes !== null, 'seed_metadata_unavailable');
  need(
    pins.seedMetadataSha256 !== null && pins.seedHeightMapsSha256 !== null,
    'seed_metadata_unpinned',
  );
  const raw = typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : bytes!;
  need(raw.length <= SEED_METADATA_MAX_BYTES, 'seed_metadata_too_large');
  need(sha256(raw) === pins.seedMetadataSha256, 'input_pin_mismatch:seed_metadata');
  const rawMaps =
    typeof heightMapBytes === 'string' ? Buffer.from(heightMapBytes, 'utf8') : heightMapBytes!;
  need(rawMaps.length <= SEED_METADATA_MAX_BYTES, 'seed_metadata_too_large');
  need(sha256(rawMaps) === pins.seedHeightMapsSha256, 'input_pin_mismatch:seed_heightmaps');
  assertEmbeddedSeedData(data, pins);
  const file = SeedMetadataFileSchema.parse(strict(raw));
  need(
    sha256(stableJson(manifestPartOf(file).records)) === file.derivedFrom.manifestPartSha256,
    'metadata_manifest_part_mismatch',
  );
  const from = file.derivedFrom;
  need(
    from.manifestsSha256 === pins.manifestsSha256 &&
      from.registrySha256 === pins.registrySha256 &&
      from.reportSha256 === pins.reportSha256 &&
      from.selectionSha256 === pins.selection.sha256 &&
      from.defaultsSha256 === pins.defaultsSha256,
    'metadata_inputs_mismatch',
  );
  need(file.records.length === pins.selection.total, 'selected_count_mismatch');
  const heightMaps = SeedHeightMapsSchema.parse(strict(rawMaps));
  need(
    heightMaps.manifestPartSha256 === file.derivedFrom.manifestPartSha256 &&
      Object.keys(heightMaps.maps).length === file.records.length &&
      file.records.every((r) => Object.hasOwn(heightMaps.maps, r.modelKey)),
    'metadata_heightmaps_mismatch',
  );
  const defaults = SeedImportDefaultsSchema.parse(parseStrictJson(data.seedImportDefaults));
  assertMetadataDerivations(file, defaults);
  return { file, heightMaps, defaults, sha256: sha256(raw), heightMapsSha256: sha256(rawMaps) };
}

const IMAGE_EXT_BY_TYPE: Readonly<Record<string, string>> = Object.fromEntries(
  Object.values(IMAGE_FORMATS).map((f) => [f.contentType, f.ext]),
);
/**
 * Defence in depth on top of the pin (review m6): every id, key, slug, anchor, fixture type, price and vendor of the
 * committed file must equal what the reviewed formulas derive from the record's own keys and the embedded defaults.
 */
export function assertMetadataDerivations(file: SeedMetadataFile, defaults: SeedImportDefaults) {
  for (const r of file.records) {
    // CV2-16d1-lite: the committed opening row must still match its category and wall anchor.
    try {
      openingSpecOf({
        categorySlug: r.categorySlug,
        mount: r.mount,
        anchorType: r.anchorType,
        opening: r.opening,
      });
    } catch {
      throw new Error('metadata_derivation_mismatch');
    }
    need(r.ids.productId === uuid5(r.productKey), 'metadata_derivation_mismatch');
    need(r.ids.assetId === uuid5(`${r.modelKey}:asset:1`), 'metadata_derivation_mismatch');
    const exts = r.images.map((i) => IMAGE_EXT_BY_TYPE[i.contentType]);
    need(
      exts.every((e) => !!e),
      'metadata_derivation_mismatch',
    );
    need(
      r.ids.imageIds.every((id, i) => id === uuid5(`${r.modelKey}:image:${r.images[i]!.sha256}`)),
      'metadata_derivation_mismatch',
    );
    const keys = seedObjectKeys(
      { productKey: r.productKey, modelKey: r.modelKey, ...r.ids },
      exts as string[],
    );
    need(
      r.primary.key === keys.primary &&
        r.mobile.key === keys.mobile &&
        r.images.every((i, n) => i.key === keys.images[n]) &&
        r.primary.contentType === GLB_CONTENT_TYPE &&
        r.mobile.contentType === GLB_CONTENT_TYPE,
      'metadata_derivation_mismatch',
    );
    const own = seedProductDefaults(r.productKey, r.categorySlug, defaults);
    need(
      r.slug === seedSlug(r.publicName, r.productKey) &&
        r.anchorType === ANCHOR_TYPES[r.mount] &&
        r.fixtureType === own.fixtureType &&
        r.price === own.price &&
        defaults.vendors.find((v) => v.sources.includes(r.source))?.slug === r.vendorSlug,
      'metadata_derivation_mismatch',
    );
  }
}
/**
 * Review M1: once the metadata is committed and pinned, the stage output that `upload`/`apply`/`report` use on the
 * bundle path (derived mobile files, height maps) must rebuild to exactly the committed bytes. Before the file exists
 * (pin `null`) there is nothing to bind and this is a no-op. Throws `stage_metadata_mismatch`.
 */
export function assertStageBoundToMetadata(
  verified: VerifiedSeedInputs,
  stage: Stage,
  bytes: Uint8Array | string | null = SEED_METADATA_BYTES,
  pins: SeedImportPins = SEED_IMPORT_PINS,
  data: SeedDataBytes = SEED_DATA,
  heightMapBytes: Uint8Array | string | null = SEED_HEIGHTMAPS_BYTES,
): void {
  if (pins.seedMetadataSha256 === null && pins.seedHeightMapsSha256 === null) return;
  loadSeedMetadata(bytes, pins, data, heightMapBytes); // pins, schemas, derivations, inputs
  const pure = deriveSeedMetadata(verified, stage.imageFormats);
  need(
    sha256(serializeSeedMetadata(buildSeedMetadataFile(pure, stage))) === pins.seedMetadataSha256 &&
      sha256(serializeHeightMaps(buildSeedHeightMaps(pure, stage))) === pins.seedHeightMapsSha256,
    'stage_metadata_mismatch',
  );
}

/**
 * Rewrites the one marked pin line of `seed-import.ts` source (the `generate` mode does this when it
 * writes the metadata file). Refuses a source without the marker rather than guessing.
 */
export function pinSeedMetadataSource(
  source: string,
  metadataSha256: string,
  heightMapsSha256: string,
): string {
  need(
    /^[a-f0-9]{64}$/.test(metadataSha256) && /^[a-f0-9]{64}$/.test(heightMapsSha256),
    'invalid_pin',
  );
  const meta = /(\/\/ SEED_METADATA_PIN[^\n]*\n\s*seedMetadataSha256: )(null|'[a-f0-9]{64}')(,)/;
  const maps =
    /(\/\/ SEED_HEIGHTMAPS_PIN[^\n]*\n\s*seedHeightMapsSha256: )(null|'[a-f0-9]{64}')(,)/;
  need(meta.test(source) && maps.test(source), 'pin_marker_missing');
  return source.replace(meta, `$1'${metadataSha256}'$3`).replace(maps, `$1'${heightMapsSha256}'$3`);
}

/** What a plan is computed from, whichever way it was obtained (verified manifests or committed metadata). */
export interface PlanSourceRecord {
  /** Pure-shaped record: `mobile` is concrete, or `{derivation:'worker'}` while still pending. */
  record: SeedMetadataRecord;
  familyOriginalKey: string | null;
  /** The manifest has no mobile file for this record yet (needs stage output). */
  mobilePending: boolean;
  /** The mobile file was derived by the worker (pending, or concrete in the committed file). */
  mobileDerived: boolean;
}
export interface PlanSource {
  inputs: SeedImportPlan['inputs'];
  vendors: SeedImportDefaults['vendors'];
  records: PlanSourceRecord[];
  /** `derivedFrom.manifestPartSha256`: what `metadata_sha256` of a batch is built from. */
  manifestPartSha256: string;
  /** Present when the source already carries the bundle-dependent facts (committed metadata). */
  staged: Readonly<
    Record<string, { heightMap: HeightMapValue; mobile: { sha256: string; bytes: number } }>
  > | null;
}
const omitDerived = (mobile: SeedFileRecord['mobile']) => ({
  key: mobile.key,
  sha256: mobile.sha256,
  bytes: mobile.bytes,
  contentType: mobile.contentType,
});
export function planSourceOf(input: PlanInput): PlanSource {
  need(!!input.verified !== !!input.metadata, 'plan_input_invalid');
  if (input.metadata) {
    const { file, defaults } = input.metadata;
    return {
      inputs: {
        manifestsSha256: file.derivedFrom.manifestsSha256,
        registrySha256: file.derivedFrom.registrySha256,
        reportSha256: file.derivedFrom.reportSha256,
        selectionSha256: file.derivedFrom.selectionSha256,
        gateSha256: file.derivedFrom.gateSha256,
        defaultsSha256: file.derivedFrom.defaultsSha256,
      },
      vendors: defaults.vendors,
      manifestPartSha256: file.derivedFrom.manifestPartSha256,
      records: manifestPartOf(file).records.map((record, i) => ({
        // The committed file keeps the mobile concrete; the derived marker lives on the file record.
        record: file.records[i]!.mobile.derived
          ? { ...record, mobile: omitDerived(file.records[i]!.mobile) }
          : record,
        familyOriginalKey: null,
        mobilePending: false,
        mobileDerived: !!file.records[i]!.mobile.derived,
      })),
      staged: Object.fromEntries(
        file.records.map((r) => [
          r.modelKey,
          {
            heightMap: input.metadata!.heightMaps.maps[r.modelKey]!,
            mobile: { sha256: r.mobile.sha256, bytes: r.mobile.bytes },
          },
        ]),
      ),
    };
  }
  const verified = input.verified!;
  const pure = deriveSeedMetadata(verified, input.imageFormats);
  return {
    inputs: {
      manifestsSha256: verified.hashes.manifests,
      registrySha256: verified.hashes.registry,
      reportSha256: verified.hashes.report,
      selectionSha256: verified.hashes.selection,
      gateSha256: verified.hashes.gate,
      defaultsSha256: verified.hashes.defaults,
    },
    vendors: verified.defaults.vendors,
    manifestPartSha256: pure.derivedFrom.manifestPartSha256,
    records: pure.records.map((record, i) => ({
      record,
      familyOriginalKey: verified.selected[i]!.familyOriginalKey,
      mobilePending: 'derivation' in record.mobile,
      mobileDerived: 'derivation' in record.mobile,
    })),
    staged: null,
  };
}

export interface PlanInput {
  /** Exactly one of `verified` (bundle path) and `metadata` (committed metadata, `local-seed`). */
  verified?: VerifiedSeedInputs;
  metadata?: LoadedSeedMetadata;
  /** sha256 -> `jpeg|png|webp` from the export index (verified path only). */
  imageFormats: Readonly<Record<string, string>>;
  snapshot?: SeedSnapshot;
  /** Stage output for the `{derivation:'worker'}` records: modelKey -> sha256/bytes of the derived file. */
  derivedMobile?: Readonly<Record<string, { sha256: string; bytes: number }>>;
}

function planObjects(
  s: PlanSourceRecord,
  derived: Readonly<Record<string, { sha256: string; bytes: number }>>,
) {
  const m = s.record;
  const primary: SeedObject = {
    key: m.primary.key,
    sha256: m.primary.sha256,
    bytes: m.primary.bytes,
    contentType: m.primary.contentType,
  };
  const derivedMobile = Object.hasOwn(derived, m.modelKey) ? derived[m.modelKey] : undefined;
  const mobile: SeedObject | null = !('derivation' in m.mobile)
    ? {
        key: m.mobile.key,
        sha256: m.mobile.sha256,
        bytes: m.mobile.bytes,
        contentType: m.mobile.contentType,
      }
    : derivedMobile
      ? { key: m.mobile.key, ...derivedMobile, contentType: m.mobile.contentType }
      : null;
  const images: SeedObject[] = m.images.map((i) => ({
    key: i.key,
    sha256: i.sha256,
    bytes: i.bytes,
    contentType: i.contentType,
  }));
  return { primary, mobile, images };
}

let embeddedRolesCache: CategoryRoles | undefined;
function embeddedRoles(): CategoryRoles {
  return (embeddedRolesCache ??= CategoryRolesSchema.parse(
    parseStrictJson(SEED_DATA.categoryRoles),
  ));
}

/**
 * Pure per-record classification (§2.7) plus a deterministic `planSha256`. Keys only: no URLs.
 * BLOCK classes abort an apply with zero writes; CONFLICT classes skip that record (exit 3).
 */
export function planSeedImport(input: PlanInput): SeedImportPlan {
  const source = planSourceOf(input);
  const snapshot = input.snapshot ?? EMPTY_SNAPSHOT;
  const derived = input.derivedMobile ?? {};
  const bound = new Set(Object.keys(snapshot.boundProducts));
  const productIds = new Set(snapshot.productIds);
  const productSlugs = new Set(snapshot.productSlugs);
  // A bound family with a model the plan does not select is `family_has_unseen_child`.
  const plannedModels = new Set(source.records.map((s) => s.record.modelKey));
  const unseenChild = new Set(
    Object.entries(snapshot.boundModels)
      .filter(([modelKey]) => !plannedModels.has(modelKey))
      .map(([, row]) => row.productKey),
  );
  // The reviewed role table of the verified bundle; the committed-metadata path uses the pinned embedded copy.
  const roles = input.verified?.roles ?? embeddedRoles();
  const upload = new Map<string, SeedObject>();
  const records = source.records.map((s): PlanRecord => {
    const m = s.record;
    const objects = planObjects(s, derived);
    const slug = m.slug;
    const anchorType = m.anchorType;
    const vendorSlug = m.vendorSlug;
    const recordSha256 = m.recordSha256;
    for (const object of [objects.primary, objects.mobile, ...objects.images])
      if (object) upload.set(object.key, object);
    const classify = (): { class: PlanClass; code: string | null } => {
      const category = Object.hasOwn(snapshot.categories, m.categorySlug)
        ? snapshot.categories[m.categorySlug]
        : undefined;
      if (!category || !category.leaf || !category.active)
        return { class: 'BLOCK', code: 'category_unusable' };
      if (!snapshot.vendorFreePlan) return { class: 'BLOCK', code: 'plan_vendor_free_missing' };
      const rule = Object.hasOwn(snapshot.placementRules, m.categorySlug)
        ? snapshot.placementRules[m.categorySlug]
        : undefined;
      if (!rule) return { class: 'BLOCK', code: 'placement_rule_missing' };
      // CV2-12 F4: a product's effective anchors are its category rule UNION its own anchor type at run time, but the
      // importer must not admit just any anchor. A record is admitted when the DB rule lists its anchor (a narrowed
      // `yatak-basligi` = FLOOR still admits floor beds) OR the reviewed role table allows the record's mount for that
      // category (a real wall panel under `yatak-basligi`, whose role lists `wall`); otherwise it BLOCKs.
      if (!rule.includes(anchorType) && !roles[m.categorySlug]?.mounts.includes(m.mount))
        return { class: 'BLOCK', code: 'placement_anchor_not_allowed' };
      if (s.mobilePending && !objects.mobile)
        return { class: 'BLOCK', code: 'mobile_derivation_pending' };
      const model = Object.hasOwn(snapshot.boundModels, m.modelKey)
        ? snapshot.boundModels[m.modelKey]
        : undefined;
      if (bound.has(m.productKey) || model) {
        if (!model || !bound.has(m.productKey))
          return { class: 'CONFLICT', code: 'family_has_unseen_child' };
        // The bindings must describe this very product and family; never certify (or adopt) another.
        if (
          snapshot.boundProducts[m.productKey]!.productId !== m.ids.productId ||
          model.productKey !== m.productKey
        )
          return { class: 'CONFLICT', code: 'binding_inconsistent' };
        if (unseenChild.has(m.productKey))
          return { class: 'CONFLICT', code: 'family_has_unseen_child' };
        if (model.recordSha256 !== recordSha256)
          return { class: 'CONFLICT', code: 'source_revision_changed' };
        return { class: 'NOOP', code: null };
      }
      if (productIds.has(m.ids.productId)) return { class: 'CONFLICT', code: 'id_taken' };
      if (productSlugs.has(slug)) return { class: 'CONFLICT', code: 'slug_taken' };
      if (snapshot.vendors[vendorSlug] === 'unbound')
        return { class: 'CONFLICT', code: 'vendor_unbound' };
      return { class: 'CREATE', code: null };
    };
    const outcome = classify();
    return {
      productKey: m.productKey,
      modelKey: m.modelKey,
      class: outcome.class,
      code: outcome.code,
      productId: m.ids.productId,
      assetId: m.ids.assetId,
      slug,
      vendorSlug,
      anchorType,
      fixtureType: m.fixtureType,
      price: m.price,
      recordSha256,
      familyOriginalKey: s.familyOriginalKey,
      objectKeys: {
        primary: m.primary.key,
        mobile: m.mobile.key,
        images: m.images.map((i) => i.key),
      },
    };
  });
  const counts = { CREATE: 0, NOOP: 0, CONFLICT: 0, BLOCK: 0 };
  for (const r of records) counts[r.class]++;
  const uploadPlan = [...upload.values()].sort((a, b) => byteCompare(a.key, b.key));
  const vendors = source.vendors.map((v) => ({
    slug: v.slug,
    id: vendorId(v.slug),
    userEmail: v.email,
    name: v.name,
    state: Object.hasOwn(snapshot.vendors, v.slug)
      ? snapshot.vendors[v.slug]!
      : ('absent' as VendorState),
  }));
  const body = {
    schemaVersion: 1 as const,
    inputs: source.inputs,
    vendors,
    records,
    counts,
    uploadPlan,
    uploadPlanSha256: sha256(stableJson(uploadPlan)),
  };
  return SeedImportPlanSchema.parse({ ...body, planSha256: sha256(stableJson(body)) });
}
