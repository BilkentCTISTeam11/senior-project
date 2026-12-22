/**
 * CV2-05f3-1: the pure planner of the wave-1 bulk importer (`BULK_ABO`, spec `CV2-05f3-bulk-importer.md` 4.1-4.6, 4.12).
 *
 * Wave 1 imports one anchor per ABO family (the new anchors of the frozen revision-4 selection) as ordinary OBJECT products of the vendor
 * `renoda-acik-katalog`. Everything here is pure: callers supply bytes and pinned digests, the live snapshot is an argument, nothing reads a
 * file, the network, a database or storage (the worker does all I/O in 05f3-2/3). Throws stable-code `Error`s for a STOP (exit 2 before any
 * write); BLOCK and CONFLICT are classes of the plan.
 *
 *   verifyBulkImportInputs -> deriveBulkMetadata -> planBulkImport -> summarizeBulkPlan
 *
 * Exported through the `@keyif/catalog-manifest/bulk-import` subpath only (it embeds the seed data through `seed-import`, like `family-attach`).
 */
import { z } from 'zod';
import {
  assertBulkRun2PinShape,
  BULK_REVIEWED_PINS,
  BULK_RUN2_PINS,
  parseSiblingOfSeeded,
} from './a09-additions';
import { BULK_GATE_PROFILE, DEFAULT_LIMITS, evaluateGate } from './gate';
import {
  byteCompare,
  indexRegistry,
  planIdentity,
  RegistrySchema,
  sha256,
  stableJson,
} from './identity';
import { anchorsOutside, expectedLiveRules, type AnchorsOutsideReport } from './live-placement';
import {
  CategoryRolesSchema,
  FRONT_SCREEN_BASIS,
  HashSchema,
  ManifestSchema,
  SelectionSchema,
  type CatalogRecord,
  type CategoryRoles,
  type Selection,
} from './schema';
import {
  bulkGateOptions,
  familiesUniverseRows,
  loadSelectionR4Bulk,
  loadSelectionR4Families,
  type SelectionR4Families,
} from './selection-r4';
import { BULK_ASSET_REVISIONS_BYTES } from './seed-data';
import {
  ANCHOR_TYPES,
  EMPTY_SNAPSHOT,
  FIXTURE_TYPES,
  GLB_CONTENT_TYPE,
  IMAGE_FORMATS,
  LicenceBlock,
  ObjectSchema,
  HeightMapSchema,
  PlanRecordSchema,
  SEED_IMPORT_PINS,
  seedObjectKeys,
  seedProductDefaults,
  seedSlug,
  uuid5,
  vendorId,
  type ImageFormat,
  type PlanClass,
  type SeedImportDefaults,
  type SeedObject,
  type SeedSnapshot,
  type VendorState,
} from './seed-import';
import { CANARY_MAX_PRODUCTS, CHUNK_MAX_PRODUCTS } from './family-attach-types';
import { embeddedAttachData, type AttachReviewedData } from './family-attach-inputs';
import { parseStrictJson } from './strict-json';
import { ACIK_KATALOG_VENDOR_SLUG } from './display-only';

/* -------------------------------------------------------------- constants */

/** The one vendor of the bulk import (owner decision 2026-10-30; created and bound live by the seed batch). S5: defined once in `display-only`. */
export const BULK_VENDOR_SLUG = ACIK_KATALOG_VENDOR_SLUG;
/** Spec 4.4: chunks hold at most this many products; the canary is chunk 0 (4.4.1). */
export const BULK_CHUNK_PRODUCTS = CHUNK_MAX_PRODUCTS;
export const BULK_CANARY_MAX = CANARY_MAX_PRODUCTS;
/** Spec 4.5 (owner Q1): up to 4 distinct images, at least 2. */
export const BULK_IMAGES_MIN = 2;
export const BULK_IMAGES_MAX = 4;
/**
 * Spec 4.6: the change notice every bulk record and image carries. A compiled constant; a test asserts it equals `changeNotice` of the policy
 * file whose sha is `BULK_REVIEWED_PINS.policySha256`.
 */
export const BULK_CHANGE_NOTICE =
  'origin translation (A-04), optimisation (triangle and texture reduction), mobile derivative (A-01) and texture re-encoding; no manual edits; numeric gates only, not reviewed';
/**
 * The mounts the 05f3a migration added to four live rules (`category-roles-bulk-r1.json` minus `category-roles.json`); the canary takes every
 * anchor on one of them (4.4.1 step 1). A test keeps this constant equal to that diff.
 */
export const BULK_WIDENED_MOUNTS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  klima: Object.freeze(['floor']),
  dolap: Object.freeze(['wall']),
  vantilator: Object.freeze(['surface']),
  'vazo-obje': Object.freeze(['floor', 'wall']),
});
const MOUNTS = ['floor', 'wall', 'ceiling', 'surface'] as const;

/* ------------------------------------------------------------------- pins */

/**
 * Reviewed pins of the bulk importer inputs (spec 4.1). The run-2 shas are the shared `BULK_RUN2_PINS`; the r4 files, the sibling list and the
 * reviewed side files are the values `BULK_REVIEWED_PINS` already holds (one place each). `anchorCount` is the count frozen with r4.
 * Unset values fail closed (`bulk_pins_unset`): the r4 files and the count are set by P1, the run-2 shas by P2 (05f2d).
 */
export interface BulkImportPins {
  manifestsSha256: string | null;
  registrySha256: string | null;
  reportSha256: string | null;
  /** sha256 of the run-1 `report.json` the r4 families file was derived from. */
  dryRunReportSha256: string | null;
  selectionR4BulkSha256: string | null;
  selectionR4FamiliesSha256: string | null;
  siblingOfSeededSha256: string | null;
  policySha256: string | null;
  candidatesSha256: string | null;
  /** The amended families file and the reviewed public names / bulk category corrections the report must name. */
  familiesSha256: string | null;
  publicNameOverridesSha256: string | null;
  categoryOverridesBulkSha256: string | null;
  /** The frozen r3 K1 category overrides (`SEED_IMPORT_PINS`). */
  categoryOverridesSha256: string | null;
  /** `data/bulk-asset-revisions-r1.json` (spec 4.12). */
  assetRevisionsSha256: string | null;
  /** Number of wave-1 anchors frozen with r4 (tripwire `bulk_anchor_count_mismatch`). */
  anchorCount: number | null;
}
export const BULK_IMPORT_PINS: Readonly<BulkImportPins> = Object.freeze({
  manifestsSha256: BULK_RUN2_PINS.manifestsSha256,
  registrySha256: BULK_RUN2_PINS.registrySha256,
  reportSha256: BULK_RUN2_PINS.reportSha256,
  dryRunReportSha256: BULK_RUN2_PINS.dryRunReportSha256,
  selectionR4BulkSha256: BULK_REVIEWED_PINS.selectionR4BulkSha256,
  selectionR4FamiliesSha256: BULK_REVIEWED_PINS.selectionR4FamiliesSha256,
  siblingOfSeededSha256: BULK_REVIEWED_PINS.siblingOfSeededSha256,
  policySha256: BULK_REVIEWED_PINS.policySha256,
  candidatesSha256: BULK_REVIEWED_PINS.candidatesSha256,
  familiesSha256: BULK_REVIEWED_PINS.familiesSha256 ?? null,
  publicNameOverridesSha256: BULK_REVIEWED_PINS.publicNameOverridesSha256 ?? null,
  categoryOverridesBulkSha256: BULK_REVIEWED_PINS.categoryOverridesBulkSha256 ?? null,
  categoryOverridesSha256: SEED_IMPORT_PINS.categoryOverridesSha256,
  assetRevisionsSha256: '2080cecd10a7a7a4e6adb9d83c3e9f6feb55e0f3ec9ca12d1b7d31528cdf3b8a',
  // The anchor count frozen with r4 (05f2d P1): the new anchors only (r3's 212 ABO models are not counted). The run-2 shas stay null until P2.
  anchorCount: 4306,
});
/** Throws `bulk_pins_unset` unless every pin is a sha256 hex string and the count a positive integer (fail closed before any input is read). */
export function assertBulkImportPinsSet(pins: BulkImportPins = BULK_IMPORT_PINS): void {
  assertBulkRun2PinShape();
  const { anchorCount, ...hashes } = pins;
  for (const value of Object.values(hashes))
    if (!HashSchema.safeParse(value).success) throw new Error('bulk_pins_unset');
  if (!Number.isSafeInteger(anchorCount) || anchorCount! <= 0) throw new Error('bulk_pins_unset');
}

/* -------------------------------------------------------- asset revisions */

const ModelKey = z.string().regex(/^abo:model:[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/);
/**
 * `data/bulk-asset-revisions-r1.json` (spec 4.12): the reviewed recovery path from a bad GLB byte. `assetId = uuid5(modelKey:asset:<rev>)` for the
 * listed models (rev 1 for every other model, so no existing key changes). Strictly sorted by `modelKey`.
 */
export const BulkAssetRevisionsSchema = z.strictObject({
  schemaVersion: z.literal(1),
  revision: z.string().min(1).max(200),
  assets: z.array(
    z.strictObject({
      modelKey: ModelKey,
      rev: z.number().int().min(2).max(99),
      reason: z.string().min(1).max(500),
      primarySha256: HashSchema,
      mobileSha256: HashSchema,
    }),
  ),
});
export type BulkAssetRevisions = z.infer<typeof BulkAssetRevisionsSchema>;

const need = (ok: boolean, code: string) => {
  if (!ok) throw new Error(code);
};
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('utf8');
const strict = (bytes: Uint8Array) => parseStrictJson(text(bytes));
const modelKeyOf = (modelId: string) => `abo:model:${modelId}`;

/** Pinned bytes, strict parse, sorted unique models. `asset_revisions_*` codes. */
export function loadAssetRevisions(
  bytes: Uint8Array | string,
  expectedSha256: string | null,
): { file: BulkAssetRevisions; sha256: string; byModel: ReadonlyMap<string, number> } {
  need(HashSchema.safeParse(expectedSha256).success, 'bulk_pins_unset');
  const raw = typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : bytes;
  need(sha256(raw) === expectedSha256, 'input_pin_mismatch:asset_revisions');
  const parsed = BulkAssetRevisionsSchema.safeParse(strict(raw));
  need(parsed.success, 'asset_revisions_invalid');
  const file = parsed.data!;
  need(
    file.assets.every(
      (a, i) => i === 0 || byteCompare(file.assets[i - 1]!.modelKey, a.modelKey) < 0,
    ),
    'asset_revisions_unsorted',
  );
  return {
    file,
    sha256: expectedSha256!,
    byModel: new Map(file.assets.map((a) => [a.modelKey, a.rev])),
  };
}

/** Spec 4.12: rev 1 is the seed formula (`uuid5(modelKey:asset:1)`), so every key written before the revision input existed is unchanged. */
export const bulkAssetId = (modelKey: string, rev = 1): string => uuid5(`${modelKey}:asset:${rev}`);

/* ------------------------------------------------------------- verification */

export interface BulkInputBytes {
  /** Run-2 `manifests.json`, `registry.json`, `report.json`. */
  manifests: Uint8Array;
  registry: Uint8Array;
  report: Uint8Array;
  /** `sibling_of_seeded.json`. */
  siblingOfSeeded: Uint8Array;
  selectionR4Bulk: Uint8Array;
  selectionR4Families: Uint8Array;
}
/**
 * The reviewed repo data (same shape as the attach path: r3, the WIDENED bulk roles, leaves, seed defaults); injected so verification has no
 * hidden I/O. `assetRevisions` are the committed bytes of `bulk-asset-revisions-r1.json`.
 */
export type BulkReviewedData = Omit<AttachReviewedData, 'placementRoles'> & {
  /** Required: there is no implicit fallback to the embedded bytes (a caller that wants them passes `embeddedBulkData()`). */
  assetRevisions: Uint8Array | string;
};
/** The reviewed data embedded in the image (the bytes the pins name). */
export function embeddedBulkData(): BulkReviewedData {
  const { placementRoles: _placement, ...data } = embeddedAttachData();
  void _placement; // the wave-1 planner's placement guard is the LIVE rule only; the wave-2 fallback table is not part of its data
  return { ...data, assetRevisions: BULK_ASSET_REVISIONS_BYTES };
}

const ReportShape = z.object({
  gate: z.object({ categoryRolesSha256: HashSchema }).passthrough(),
  adapter: z
    .object({
      manifestSha256: HashSchema,
      categoryOverrides: z.object({ sha256: HashSchema }).nullable().optional(),
      bulkCategoryOverrides: z.object({ sha256: HashSchema }).optional(),
      bulk: z
        .object({
          policySha256: HashSchema,
          candidatesSha256: HashSchema,
          siblingOfSeededSha256: HashSchema,
          familiesSha256: HashSchema.optional(),
          publicNameOverridesSha256: HashSchema.optional(),
          gateIds: z.array(z.string()),
        })
        .passthrough()
        .optional(),
    })
    .passthrough(),
});
type GateReport = ReturnType<typeof evaluateGate>;

export interface VerifiedBulkAnchor {
  record: CatalogRecord;
  productKey: string;
  modelKey: string;
  publicName: string;
  scaleEvidence: string;
  /** Registry `originalKey` (never committed, as in the seed). */
  familyOriginalKey: string | null;
  /** The gate row carries the `front_unscreened` source flag (information, never a block). */
  frontUnscreened: boolean;
  /** The first up to `BULK_IMAGES_MAX` images of the record whose sha256 are distinct, in record order (spec 4.5). */
  images: CatalogRecord['images'];
}
export interface VerifiedBulkImport {
  hashes: {
    manifests: string;
    registry: string;
    report: string;
    dryRunReport: string;
    gate: string;
    selectionR4Bulk: string;
    selectionR4Families: string;
    siblingOfSeeded: string;
    policy: string;
    defaults: string;
    categoryRoles: string;
    assetRevisions: string;
  };
  roles: CategoryRoles;
  defaults: SeedImportDefaults;
  /** Wave-1 anchors, sorted by `productKey` (byte order). */
  anchors: VerifiedBulkAnchor[];
  /** `abo` model key -> revision (> 1) of the reviewed asset revisions (every other model is revision 1). */
  assetRevisions: ReadonlyMap<string, number>;
  /** The seeded records of r3 as run 2 carries them, for the read-only `seedBound` information line (4.2.6). */
  seeded: ReadonlyArray<{ modelKey: string; productKey: string; recordSha256: string }>;
}

/** Wave-1 anchor set (spec 4.2.4), each rule with its code; pure and exported so each rule is testable on its own. */
export function deriveBulkAnchorSet(input: {
  r4: Selection;
  r3: Selection;
  families: SelectionR4Families;
  gateRows: ReadonlyMap<string, { admitted: boolean }>;
  /** `abo:<modelId>` of the additions bundle (the report's `bulk.gateIds`). */
  additionsGateIds: ReadonlySet<string>;
  siblingModelIds: ReadonlySet<string>;
}): Array<{ modelId: string; modelKey: string; productKey: string }> {
  const r3 = new Set(input.r3.records.map((r) => `${r.source}:${r.modelId}`));
  const familyOf = new Map(input.families.families.map((f) => [f.anchor, f.productKey] as const));
  const out: Array<{ modelId: string; modelKey: string; productKey: string }> = [];
  const byKey = new Set<string>();
  for (const r of input.r4.records) {
    if (r3.has(`${r.source}:${r.modelId}`)) continue;
    // `selection-r4-bulk.json` may only add ABO models (`loadSelectionR4Bulk`); anything else is not an anchor.
    need(r.source === 'abo', 'anchor_not_abo');
    const modelKey = modelKeyOf(r.modelId);
    const productKey = familyOf.get(modelKey);
    need(productKey !== undefined, 'anchor_not_family_anchor');
    need(input.additionsGateIds.has(`abo:${r.modelId}`), 'anchor_not_in_additions');
    need(!input.siblingModelIds.has(r.modelId), 'anchor_is_sibling_of_seeded');
    need(input.gateRows.get(`abo:${r.modelId}`)?.admitted === true, 'anchor_not_admitted');
    need(!byKey.has(productKey!), 'multi_model_family_unsupported');
    byKey.add(productKey!);
    out.push({ modelId: r.modelId, modelKey, productKey: productKey! });
  }
  return out.sort((a, b) => byteCompare(a.productKey, b.productKey));
}

/** Spec 4.5: the first up to `BULK_IMAGES_MAX` images in record order whose sha256 are distinct (fewer than two is a BLOCK of the plan, not an error). */
export function selectBulkImages(images: CatalogRecord['images']): CatalogRecord['images'] {
  const seen = new Set<string>();
  const kept: CatalogRecord['images'] = [];
  for (const image of images) {
    if (seen.has(image.sha256) || kept.length >= BULK_IMAGES_MAX) continue;
    seen.add(image.sha256);
    kept.push(image);
  }
  return kept;
}

/**
 * Spec 4.6: the licence of an anchor is asserted per record, never trusted: model licence `CC-BY-4.0` by `Amazon.com` with the compiled
 * `BULK_CHANGE_NOTICE`, no appearance attestation, the gate row carries the `numeric_gate_only` information of the pinned policy, and every kept image
 * has the same id, author and changes. Returns the kept images. Throws `licence_*` codes.
 */
export function assertBulkAnchorLicence(
  record: CatalogRecord,
  information: ReadonlyArray<{ code: string; [key: string]: unknown }>,
  policySha256: string,
): CatalogRecord['images'] {
  const licence = record.modelProvenance?.licence;
  need(
    !!licence && !!licence.termsUrl && !!licence.attribution && !!licence.sourceUrl,
    'licence_incomplete',
  );
  need(licence!.id === 'CC-BY-4.0', 'licence_id_invalid');
  need(licence!.author === 'Amazon.com', 'licence_author_invalid');
  need(licence!.changes === BULK_CHANGE_NOTICE, 'licence_changes_invalid');
  need(!record.modelProvenance?.appearance, 'licence_appearance_present');
  need(
    information.some(
      (i) =>
        i.code === 'numeric_gate_only' &&
        i.profile === BULK_GATE_PROFILE &&
        i.policySha256 === policySha256,
    ),
    'licence_marker_missing',
  );
  const images = selectBulkImages(record.images);
  for (const image of images) {
    const l = image.licence;
    need(!!l && !!l.termsUrl && !!l.attribution, 'licence_incomplete');
    need(
      l!.id === licence!.id && l!.author === licence!.author && l!.changes === licence!.changes,
      'licence_image_mismatch',
    );
  }
  return images;
}

/**
 * Spec 4.2: pin checks (fail closed `bulk_pins_unset`), strict parses, the report's bulk block and side-file pins, the gate recompute with the
 * WIDENED bulk roles (`bulk_roles_mismatch`, `gate_recompute_mismatch`), the r4 loaders with exact coverage and the anchor rule, the wave-1 anchor
 * set, per anchor the content, licence (4.6) and image (4.5) checks, the reviewed asset revisions (4.12). Throws an `Error` whose message is a
 * stable code.
 */
export function verifyBulkImportInputs(
  input: BulkInputBytes,
  pins: BulkImportPins = BULK_IMPORT_PINS,
  data: BulkReviewedData = embeddedBulkData(),
): VerifiedBulkImport {
  assertBulkImportPinsSet(pins);
  need(sha256(input.manifests) === pins.manifestsSha256, 'input_pin_mismatch:manifests');
  need(sha256(input.registry) === pins.registrySha256, 'input_pin_mismatch:registry');
  need(sha256(input.report) === pins.reportSha256, 'input_pin_mismatch:report');

  const manifests = z.array(ManifestSchema).parse(strict(input.manifests));
  const registry = RegistrySchema.parse(strict(input.registry));
  const report = ReportShape.parse(strict(input.report));
  const bulk = report.adapter.bulk;
  need(bulk !== undefined, 'bulk_report_missing');
  need(bulk!.policySha256 === pins.policySha256, 'bulk_policy_pin_mismatch');
  need(bulk!.candidatesSha256 === pins.candidatesSha256, 'bulk_candidates_pin_mismatch');
  need(
    bulk!.siblingOfSeededSha256 === pins.siblingOfSeededSha256,
    'input_pin_mismatch:sibling_of_seeded',
  );
  need(bulk!.familiesSha256 === pins.familiesSha256, 'bulk_families_pin_mismatch');
  need(
    bulk!.publicNameOverridesSha256 === pins.publicNameOverridesSha256,
    'bulk_public_names_pin_mismatch',
  );
  need(
    report.adapter.bulkCategoryOverrides?.sha256 === pins.categoryOverridesBulkSha256,
    'bulk_category_overrides_pin_mismatch',
  );
  need(
    report.adapter.categoryOverrides?.sha256 === pins.categoryOverridesSha256,
    'category_overrides_pin_mismatch',
  );
  const siblingModelIds = new Set(
    parseSiblingOfSeeded(input.siblingOfSeeded, pins.siblingOfSeededSha256!),
  );
  const roles = CategoryRolesSchema.parse(data.roles);
  const defaults = data.defaults;
  need(
    data.leaves.length === Object.keys(roles).length &&
      data.leaves.every((slug) => Object.hasOwn(roles, slug)),
    'category_role_keys_mismatch',
  );
  // CV2-05f3-0a: no separate roles key in the report; the gate's own digest names the table it was computed with.
  need(report.gate.categoryRolesSha256 === sha256(stableJson(roles)), 'bulk_roles_mismatch');
  const r3 = SelectionSchema.parse(data.r3);
  const selection = loadSelectionR4Bulk(
    input.selectionR4Bulk,
    pins.selectionR4BulkSha256!,
    r3,
    data.r3FileSha256,
    siblingModelIds,
  );
  const gate: GateReport = evaluateGate(
    manifests,
    selection,
    DEFAULT_LIMITS,
    roles,
    data.leaves,
    report.adapter.manifestSha256,
    bulkGateOptions(bulk!),
  );
  need(stableJson(gate) === stableJson(report.gate), 'gate_recompute_mismatch');
  need(gate.seedAdmissible, 'seed_not_admissible');

  // The families universe of the dry run: every additions model plus the selected r3 ABO models (as the a09 CLI built the file).
  const additionsGateIds = new Set(bulk!.gateIds);
  const families = loadSelectionR4Families(
    input.selectionR4Families,
    pins.selectionR4FamiliesSha256!,
    {
      bulk: selection,
      r3,
      siblingModelIds,
      candidatesSha256: bulk!.candidatesSha256,
      dryRunReportSha256: pins.dryRunReportSha256!,
      familiesSha256: pins.familiesSha256!,
      reportFamiliesSha256: bulk!.familiesSha256,
      rows: familiesUniverseRows(manifests, gate, additionsGateIds, r3),
    },
  );

  // Anchor set (4.2.4).
  const gateRows = new Map(gate.records.map((row) => [row.id, row]));
  const set = deriveBulkAnchorSet({
    r4: selection,
    r3,
    families,
    gateRows,
    additionsGateIds,
    siblingModelIds,
  });
  need(set.length === pins.anchorCount, 'bulk_anchor_count_mismatch');

  const records = new Map(
    manifests
      .flatMap((m) => m.records)
      .filter((r) => r.source === 'abo')
      .map((r) => [r.modelId, r] as const),
  );
  const members = indexRegistry(registry);
  const registryFamilies = new Map(registry.families.map((f) => [f.familyKey, f] as const));
  need(data.assetRevisions !== undefined, 'asset_revisions_missing');
  const revisions = loadAssetRevisions(data.assetRevisions, pins.assetRevisionsSha256);
  const anchorKeys = new Set(set.map((a) => a.modelKey));
  for (const a of revisions.file.assets)
    need(anchorKeys.has(a.modelKey), 'asset_revision_unknown_model');

  const anchors = set.map((a): VerifiedBulkAnchor => {
    const record = records.get(a.modelId);
    need(record !== undefined && record.source === 'abo', 'anchor_record_missing');
    const row = gateRows.get(`abo:${a.modelId}`)!;
    need(
      row.identity?.productKey === a.productKey &&
        planIdentity(record!).modelKey === a.modelKey &&
        record!.familyKey === a.productKey &&
        members.get(`abo:${a.modelId}`) === a.productKey,
      'registry_member_wrong_family',
    );
    // 4.2.5: concrete files and facts. A mobile the worker would still derive is never a bulk record (mobile_derivation_pending).
    need(!!record!.primary && !!record!.dimensions && !!record!.mobile, 'record_incomplete');
    need(!('derivation' in record!.mobile!), 'mobile_derivation_pending');
    const category = record!.categorySlug;
    need(
      data.leaves.includes(category) && Object.hasOwn(defaults.leaves, category),
      'defaults_category_missing',
    );
    // A bulk key in the seed's reviewed remap would silently change the category: refused (4.3).
    need(
      !(defaults.categoryRemap && Object.hasOwn(defaults.categoryRemap, a.productKey)),
      'bulk_remap_unexpected',
    );
    need(roles[category]!.mounts.includes(record!.mount), 'category_mount_not_allowed');

    // 4.6 licence and attribution, 4.5 images: asserted, never trusted.
    const images = assertBulkAnchorLicence(record!, row.information, pins.policySha256!);
    const revision = revisions.byModel.get(a.modelKey);
    if (revision !== undefined) {
      const entry = revisions.file.assets.find((e) => e.modelKey === a.modelKey)!;
      need(
        entry.primarySha256 === record!.primary!.sha256 &&
          entry.mobileSha256 === (record!.mobile as { sha256: string }).sha256,
        'asset_revision_sha_mismatch',
      );
    }
    return {
      record: record!,
      productKey: a.productKey,
      modelKey: a.modelKey,
      publicName: row.publicName,
      scaleEvidence: row.scaleEvidence,
      familyOriginalKey: registryFamilies.get(a.productKey)?.originalKey ?? null,
      frontUnscreened: row.information.some(
        (i) => i.code === 'source_flag' && i.flag === 'front_unscreened',
      ),
      images,
    };
  });
  need(
    anchors.length === new Set(anchors.map((a) => a.modelKey)).size &&
      anchors.length === new Set(anchors.map((a) => a.productKey)).size,
    'multi_model_family_unsupported',
  );

  // 4.2.6: the seeded records as run 2 carries them (read-only information; never planned).
  const r3Keys = new Set(r3.records.map((r) => `${r.source}:${r.modelId}`));
  const seeded = manifests
    .flatMap((m) => m.records)
    .filter((r) => r3Keys.has(`${r.source}:${r.modelId}`))
    .map((r) => {
      const identity = planIdentity(r);
      return {
        modelKey: identity.modelKey,
        productKey: identity.productKey,
        recordSha256: sha256(stableJson(r)),
      };
    })
    .sort((a, b) => byteCompare(a.modelKey, b.modelKey));

  return {
    hashes: {
      manifests: pins.manifestsSha256!,
      registry: pins.registrySha256!,
      report: pins.reportSha256!,
      dryRunReport: pins.dryRunReportSha256!,
      gate: sha256(stableJson(gate)),
      selectionR4Bulk: pins.selectionR4BulkSha256!,
      selectionR4Families: pins.selectionR4FamiliesSha256!,
      siblingOfSeeded: pins.siblingOfSeededSha256!,
      policy: pins.policySha256!,
      defaults: data.defaultsSha256,
      categoryRoles: gate.categoryRolesSha256,
      assetRevisions: revisions.sha256,
    },
    roles,
    defaults,
    anchors,
    assetRevisions: revisions.byModel,
    seeded,
  };
}

/* ---------------------------------------------------------------- metadata */

const BulkImageSchema = ObjectSchema.extend({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  role: z.string().min(1),
  licence: LicenceBlock,
});
/**
 * Spec 4.3: the seed metadata record with 2..4 images, the one vendor, `source` abo, a concrete mobile, the asset revision and the provenance block
 * that credits views and audits read ("numeric gates only, not reviewed").
 */
export const BulkMetadataRecordSchema = z.strictObject({
  productKey: z.string().min(1),
  modelKey: z.string().min(1),
  source: z.literal('abo'),
  modelId: z.string().min(1),
  upstreamItemId: z.string().nullable(),
  ids: z.strictObject({
    productId: z.string().uuid(),
    assetId: z.string().uuid(),
    imageIds: z.array(z.string().uuid()).min(BULK_IMAGES_MIN).max(BULK_IMAGES_MAX),
  }),
  slug: z.string().min(1),
  publicName: z.string().min(1),
  categorySlug: z.string().min(1),
  mount: z.enum(MOUNTS),
  anchorType: z.enum(['FLOOR', 'WALL', 'CEILING', 'SURFACE']),
  fixtureType: z.enum(FIXTURE_TYPES),
  price: z.number().int().positive(),
  dimensions: z.strictObject({
    width: z.number().positive(),
    depth: z.number().positive(),
    height: z.number().positive(),
  }),
  scaleEvidence: z.string().min(1),
  vendorSlug: z.literal(BULK_VENDOR_SLUG),
  assetRevision: z.number().int().min(1).max(99),
  primary: ObjectSchema.extend({
    triangles: z.number().int().nonnegative(),
    bounds: z.strictObject({
      min: z.tuple([z.number(), z.number(), z.number()]),
      max: z.tuple([z.number(), z.number(), z.number()]),
    }),
  }),
  mobile: ObjectSchema,
  images: z.array(BulkImageSchema).min(BULK_IMAGES_MIN).max(BULK_IMAGES_MAX),
  licence: z.strictObject({
    model: LicenceBlock,
    generator: z
      .strictObject({ name: z.string(), endpoint: z.string().optional(), termsUrl: z.string() })
      .nullable(),
    appearance: z.null(),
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
  provenance: z.strictObject({
    profile: z.literal(BULK_GATE_PROFILE),
    policySha256: HashSchema,
    front: z.literal(FRONT_SCREEN_BASIS),
    appearance: z.literal('not_reviewed'),
    frontUnscreened: z.boolean(),
  }),
  recordSha256: HashSchema,
});
export type BulkMetadataRecord = z.infer<typeof BulkMetadataRecordSchema>;
export const BulkMetadataSchema = z.strictObject({
  schemaVersion: z.literal(1),
  derivedFrom: z.strictObject({
    manifestsSha256: HashSchema,
    registrySha256: HashSchema,
    reportSha256: HashSchema,
    selectionSha256: HashSchema,
    gateSha256: HashSchema,
    defaultsSha256: HashSchema,
    assetRevisionsSha256: HashSchema,
    /** sha256(stableJson(records)): the pure manifest-derived part, the basis of a batch's `metadata_sha256`. */
    manifestPartSha256: HashSchema,
  }),
  records: z.array(BulkMetadataRecordSchema),
});
export type BulkMetadata = z.infer<typeof BulkMetadataSchema>;

/** An anchor that cannot become a metadata record (spec 4.5: fewer than two distinct images); it is a BLOCK of the plan. */
export interface BulkUnplannable {
  productKey: string;
  modelKey: string;
  code: 'image_set_insufficient';
}
export interface BulkDerived {
  metadata: BulkMetadata;
  unplannable: BulkUnplannable[];
}

/**
 * The PURE manifest-derived metadata of the anchors (spec 4.3), sorted by `productKey`. `imageFormats` (sha256 -> `jpeg|png|webp`) comes from the
 * export tool's index (magic bytes); anything else is `image_format_unsupported`. Anchors with fewer than two distinct images are returned
 * separately (the plan BLOCKs them) instead of failing the whole derivation.
 */
export function deriveBulkMetadata(
  verified: VerifiedBulkImport,
  imageFormats: Readonly<Record<string, string>>,
): BulkDerived {
  const vendor = verified.defaults.vendors.find((v) => v.sources.includes('abo'));
  need(vendor?.slug === BULK_VENDOR_SLUG, 'bulk_vendor_mismatch');
  const unplannable: BulkUnplannable[] = [];
  const records: BulkMetadataRecord[] = [];
  for (const a of [...verified.anchors].sort((x, y) => byteCompare(x.productKey, y.productKey))) {
    if (a.images.length < BULK_IMAGES_MIN) {
      unplannable.push({
        productKey: a.productKey,
        modelKey: a.modelKey,
        code: 'image_set_insufficient',
      });
      continue;
    }
    const r = a.record;
    const defaults = seedProductDefaults(a.productKey, r.categorySlug, verified.defaults);
    const rev = verified.assetRevisions.get(a.modelKey) ?? 1;
    const ids = {
      productId: uuid5(a.productKey),
      assetId: bulkAssetId(a.modelKey, rev),
      imageIds: a.images.map((image) => uuid5(`${a.modelKey}:image:${image.sha256}`)),
    };
    const formats = a.images.map((image) => {
      const format = Object.hasOwn(imageFormats, image.sha256)
        ? imageFormats[image.sha256]
        : undefined;
      if (!format || !Object.hasOwn(IMAGE_FORMATS, format))
        throw new Error('image_format_unsupported');
      return IMAGE_FORMATS[format as ImageFormat];
    });
    const keys = seedObjectKeys(
      { productKey: a.productKey, modelKey: a.modelKey, ...ids },
      formats.map((f) => f.ext),
    );
    const licence = r.modelProvenance!.licence;
    const mobile = r.mobile as { sha256: string; bytes: number };
    records.push(
      BulkMetadataRecordSchema.parse({
        productKey: a.productKey,
        modelKey: a.modelKey,
        source: r.source,
        modelId: r.modelId,
        upstreamItemId: r.upstreamItemId ?? null,
        ids,
        slug: seedSlug(a.publicName, a.productKey),
        publicName: a.publicName,
        categorySlug: r.categorySlug,
        mount: r.mount,
        anchorType: ANCHOR_TYPES[r.mount],
        fixtureType: defaults.fixtureType,
        price: defaults.price,
        dimensions: r.dimensions,
        scaleEvidence: a.scaleEvidence,
        vendorSlug: vendor!.slug,
        assetRevision: rev,
        primary: {
          key: keys.primary,
          sha256: r.primary!.sha256,
          bytes: r.primary!.bytes,
          contentType: GLB_CONTENT_TYPE,
          triangles: r.primary!.triangles,
          bounds: r.primary!.bounds,
        },
        mobile: {
          key: keys.mobile,
          sha256: mobile.sha256,
          bytes: mobile.bytes,
          contentType: GLB_CONTENT_TYPE,
        },
        images: a.images.map((image, i) => ({
          key: keys.images[i]!,
          sha256: image.sha256,
          bytes: image.bytes,
          contentType: formats[i]!.contentType,
          width: image.width,
          height: image.height,
          role: image.role,
          licence: image.licence!,
        })),
        licence: {
          model: licence,
          generator: r.modelProvenance!.generator ?? null,
          appearance: null,
          photoProvenance: r.photoProvenance ?? null,
        },
        provenance: {
          profile: BULK_GATE_PROFILE,
          policySha256: verified.hashes.policy,
          front: FRONT_SCREEN_BASIS,
          appearance: 'not_reviewed',
          frontUnscreened: a.frontUnscreened,
        },
        recordSha256: sha256(stableJson(r)),
      }),
    );
  }
  return {
    metadata: {
      schemaVersion: 1,
      derivedFrom: {
        manifestsSha256: verified.hashes.manifests,
        registrySha256: verified.hashes.registry,
        reportSha256: verified.hashes.report,
        selectionSha256: verified.hashes.selectionR4Bulk,
        gateSha256: verified.hashes.gate,
        defaultsSha256: verified.hashes.defaults,
        assetRevisionsSha256: verified.hashes.assetRevisions,
        manifestPartSha256: sha256(stableJson(records)),
      },
      records,
    },
    unplannable,
  };
}

/* ------------------------------------------------------------ canary, chunks */

/** What the canary and the chunk assignment know about an anchor: facts of the frozen set only, never the live snapshot or a class. */
export interface CanaryItem {
  productKey: string;
  categorySlug: string;
  mount: string;
  images: number;
  frontUnscreened: boolean;
}
export interface CanaryComposition {
  size: number;
  /** Anchors on a mount the 05f3a widening added (step 1). */
  widened: number;
  fourImages: number;
  frontUnscreened: number;
  mounts: Record<(typeof MOUNTS)[number], number>;
  categories: number;
}
const isWidened = (item: CanaryItem) =>
  Object.hasOwn(BULK_WIDENED_MOUNTS, item.categorySlug) &&
  BULK_WIDENED_MOUNTS[item.categorySlug]!.includes(item.mount);

/**
 * Spec 4.4.1 (B9): deterministic, at most `BULK_CANARY_MAX` anchors, each step in `productKey` byte order and skipping anchors already picked:
 * 1 every widened-mount anchor; 2 at least 2 four-image and 2 frontUnscreened anchors; 3 at least one anchor of each mount type; 4 one anchor per
 * category not yet covered; 5 a second anchor, only for a category with fewer than 2 picks so far (a category the widening already filled, such as klima
 * with 8 widened picks, gets none), until `BULK_CANARY_MAX`. `tooLarge` when steps 1-4 alone exceed the cap (`planBulkImport` then throws `canary_too_large`).
 */
export function selectBulkCanary(items: readonly CanaryItem[]): {
  productKeys: string[];
  tooLarge: boolean;
  composition: CanaryComposition;
} {
  const sorted = [...items].sort((a, b) => byteCompare(a.productKey, b.productKey));
  const picked = new Map<string, CanaryItem>();
  const take = (item: CanaryItem) => picked.set(item.productKey, item);
  for (const item of sorted) if (isWidened(item)) take(item);
  const fill = (match: (item: CanaryItem) => boolean, atLeast: number) => {
    let have = [...picked.values()].filter(match).length;
    for (const item of sorted) {
      if (have >= atLeast) break;
      if (!picked.has(item.productKey) && match(item)) {
        take(item);
        have++;
      }
    }
  };
  fill((i) => i.images >= BULK_IMAGES_MAX, 2);
  fill((i) => i.frontUnscreened, 2);
  for (const mount of MOUNTS) fill((i) => i.mount === mount, 1);
  const covered = () => new Set([...picked.values()].map((i) => i.categorySlug));
  for (const item of sorted) if (!covered().has(item.categorySlug)) take(item);
  const tooLarge = picked.size > BULK_CANARY_MAX;
  if (!tooLarge) {
    const perCategory = new Map<string, number>();
    for (const item of picked.values())
      perCategory.set(item.categorySlug, (perCategory.get(item.categorySlug) ?? 0) + 1);
    for (const category of [...new Set(sorted.map((i) => i.categorySlug))].sort(byteCompare)) {
      if (picked.size >= BULK_CANARY_MAX) break;
      if ((perCategory.get(category) ?? 0) >= 2) continue;
      const next = sorted.find((i) => i.categorySlug === category && !picked.has(i.productKey));
      if (next) take(next);
    }
  }
  const chosen = [...picked.values()];
  const mounts = { floor: 0, wall: 0, ceiling: 0, surface: 0 };
  for (const item of chosen)
    if (Object.hasOwn(mounts, item.mount)) mounts[item.mount as keyof typeof mounts]++;
  return {
    productKeys: chosen.map((i) => i.productKey).sort(byteCompare),
    tooLarge,
    composition: {
      size: chosen.length,
      widened: chosen.filter(isWidened).length,
      fourImages: chosen.filter((i) => i.images >= BULK_IMAGES_MAX).length,
      frontUnscreened: chosen.filter((i) => i.frontUnscreened).length,
      mounts,
      categories: covered().size,
    },
  };
}

/**
 * Spec 4.4 (B3): chunk 0 is the canary, the remaining anchors follow in `productKey` byte order in chunks of `size`. A pure function of the full
 * frozen anchor set: a record keeps its chunk on every rerun whatever the live snapshot or its class.
 */
export function assignBulkChunks(
  productKeys: readonly string[],
  canary: ReadonlySet<string>,
  size: number = BULK_CHUNK_PRODUCTS,
): Map<string, number> {
  const chunkOf = new Map<string, number>();
  const sorted = [...productKeys].sort(byteCompare);
  for (const key of sorted) if (canary.has(key)) chunkOf.set(key, 0);
  let n = 0;
  for (const key of sorted) {
    if (canary.has(key)) continue;
    chunkOf.set(key, 1 + Math.floor(n / size));
    n++;
  }
  return chunkOf;
}

/* ------------------------------------------------------------ export + stage */

/** Schema literal of `anchors.json`, the sha-pinned anchor list the exporter reads (`tools/catalog-cv2/export-cv2-05f3.py`). */
export const BULK_ANCHORS_SCHEMA = 'keyif.cv2-05f3-anchors/1';
/**
 * The exact bytes of `anchors.json` for the verified anchors: `{"modelIds":[sorted ABO model ids],"schema":...}` plus a newline. `verify --kind bulk`
 * prints its sha256 for the export command line, and the export index must name that very sha (`bundle_anchor_set_mismatch`).
 */
export function bulkAnchorListBytes(verified: Pick<VerifiedBulkImport, 'anchors'>): string {
  const modelIds = verified.anchors.map((a) => a.record.modelId).sort(byteCompare);
  return `${JSON.stringify({ modelIds, schema: BULK_ANCHORS_SCHEMA })}\n`;
}

// Same key order and content as `stableJson`, but compact: `stableJson` indents by two and puts every array element on its own line, which would make
// the height maps of ~4,300 anchors (2 x 256 numbers each) about 2.5 times larger; the bytes are therefore NOT identical and `stableJson` is not used here.
// A test pins that the two encodings parse to the same value.
const compactJson = (value: unknown): string => {
  const sort = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sort)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.entries(v)
              .sort(([a], [b]) => byteCompare(a, b))
              .map(([k, x]) => [k, sort(x)]),
          )
        : v;
  return `${JSON.stringify(sort(value))}\n`;
};
const BoundsValueSchema = z.strictObject({
  min: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
  max: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
});
const MeasuredModelSchema = z.strictObject({
  sha256: HashSchema,
  bytes: z.number().int().positive(),
  triangles: z.number().int().nonnegative(),
  bounds: BoundsValueSchema,
});
/**
 * `out/stage.json` of `stage --kind bulk` (spec 5.2): per anchor the height map insertRecord stores and the measured primary and mobile facts (bytes,
 * triangles, bounds), plus the decoded image formats. Bound to the run-2 inputs and to the export index it was measured from. Canonical bytes
 * (`serializeBulkStage`), so its sha256 is a function of its content alone and the plan can bind it.
 */
export const BulkStageSchema = z.strictObject({
  schemaVersion: z.literal(1),
  inputs: z.strictObject({
    manifestsSha256: HashSchema,
    registrySha256: HashSchema,
    reportSha256: HashSchema,
    defaultsSha256: HashSchema,
    /** sha256 of `bulk-export-index.json`: the bundle the measurements come from. */
    exportIndexSha256: HashSchema,
  }),
  records: z.record(
    z.string(),
    z.strictObject({
      heightMap: HeightMapSchema,
      primary: MeasuredModelSchema,
      mobile: MeasuredModelSchema,
    }),
  ),
  /** sha256 -> `jpeg|png|webp` (decoded and cross-checked against the export index), for the kept images of every anchor. */
  imageFormats: z.record(HashSchema, z.enum(['jpeg', 'png', 'webp'])),
});
export type BulkStage = z.infer<typeof BulkStageSchema>;
/** The canonical bytes of a stage (sorted keys, compact, trailing newline): what is written and what the plan binds. */
export const serializeBulkStage = (stage: BulkStage): string =>
  compactJson(BulkStageSchema.parse(stage));
/** A stage proven to belong to these verified inputs and this export index, with the sha256 of its canonical bytes. */
export interface BoundBulkStage {
  /** sha256 of `serializeBulkStage(stage)` (the bytes of `stage.json`). */
  sha256: string;
  /** sha256 of `bulk-export-index.json`. */
  exportIndexSha256: string;
  stage: BulkStage;
}
const STAGE_EPSILON = 1e-6;
const sameBounds = (
  a: { min: readonly number[]; max: readonly number[] },
  b: { min: readonly number[]; max: readonly number[] },
) =>
  (['min', 'max'] as const).every((side) =>
    [0, 1, 2].every((axis) => Math.abs(a[side][axis]! - b[side][axis]!) <= STAGE_EPSILON),
  );

/**
 * The stage must describe exactly these anchors: same run-2 inputs and export index, one record per anchor whose measured primary and mobile are the
 * manifest's (sha256, bytes, triangles, bounds within 1e-6), and image formats for exactly the kept images. Throws `stage_*` codes.
 */
export function assertBulkStageCovers(
  verified: Pick<VerifiedBulkImport, 'anchors' | 'hashes'>,
  stage: BulkStage,
  exportIndexSha256: string,
): void {
  const want = {
    manifestsSha256: verified.hashes.manifests,
    registrySha256: verified.hashes.registry,
    reportSha256: verified.hashes.report,
    defaultsSha256: verified.hashes.defaults,
    exportIndexSha256,
  };
  need(stableJson(stage.inputs) === stableJson(want), 'stage_inputs_mismatch');
  const keys = Object.keys(stage.records).sort(byteCompare);
  const anchorKeys = verified.anchors.map((a) => a.modelKey).sort(byteCompare);
  need(
    keys.length === anchorKeys.length && keys.every((k, i) => k === anchorKeys[i]),
    'stage_records_mismatch',
  );
  const shas = new Set<string>();
  for (const a of verified.anchors) {
    const staged = stage.records[a.modelKey]!;
    const primary = a.record.primary!;
    const mobile = a.record.mobile as NonNullable<CatalogRecord['primary']>;
    for (const [measured, manifest] of [
      [staged.primary, primary],
      [staged.mobile, mobile],
    ] as const) {
      need(
        measured.sha256 === manifest.sha256 &&
          measured.bytes === manifest.bytes &&
          measured.triangles === manifest.triangles,
        'stage_record_mismatch',
      );
      need(sameBounds(measured.bounds, manifest.bounds), 'stage_bounds_mismatch');
    }
    for (const image of a.images) shas.add(image.sha256);
  }
  const formats = Object.keys(stage.imageFormats).sort(byteCompare);
  const wanted = [...shas].sort(byteCompare);
  need(
    formats.length === wanted.length && formats.every((k, i) => k === wanted[i]),
    'stage_image_formats_mismatch',
  );
}

/**
 * Reads the bytes of `stage.json`: strict parse, canonical form (the bytes are `serializeBulkStage` of what they say, so the sha256 stands for the
 * content), and `assertBulkStageCovers`. The result is what `planBulkImport` and `apply` consume.
 */
export function bindBulkStage(
  raw: Uint8Array | string,
  exportIndexSha256: string,
  verified: Pick<VerifiedBulkImport, 'anchors' | 'hashes'>,
): BoundBulkStage {
  need(HashSchema.safeParse(exportIndexSha256).success, 'stage_binding_missing');
  const bytes = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw;
  const parsed = BulkStageSchema.safeParse(strict(bytes));
  need(parsed.success, 'stage_invalid');
  need(serializeBulkStage(parsed.data!) === text(bytes), 'stage_not_canonical');
  assertBulkStageCovers(verified, parsed.data!, exportIndexSha256);
  return { sha256: sha256(bytes), exportIndexSha256, stage: parsed.data! };
}

/** The staged facts of one anchor (the height map `insertRecord` stores, the measured bounds); `stage_record_missing` for a model the stage lacks. */
export function bulkStageRecord(bound: BoundBulkStage, modelKey: string) {
  const record = Object.hasOwn(bound.stage.records, modelKey)
    ? bound.stage.records[modelKey]
    : undefined;
  need(record !== undefined, 'stage_record_missing');
  return record!;
}

/**
 * The apply-side contract: a plan is applicable only when it names the stage and the export index the worker loaded. A plan without the two shas
 * (an older plan, a hand-edited one) is `plan_stage_unbound`; a plan for other measurements is `plan_stage_mismatch`.
 */
export function assertBulkPlanBound(plan: unknown, bound: BoundBulkStage): void {
  const inputs = (plan as { inputs?: Record<string, unknown> } | null)?.inputs;
  need(
    !!inputs &&
      HashSchema.safeParse(inputs.stageSha256).success &&
      HashSchema.safeParse(inputs.exportIndexSha256).success,
    'plan_stage_unbound',
  );
  need(
    inputs!.stageSha256 === bound.sha256 && inputs!.exportIndexSha256 === bound.exportIndexSha256,
    'plan_stage_mismatch',
  );
}

/* ------------------------------------------------------------------- plan */

/** The read-only description of the target: the seed snapshot plus whether the 05f3a migration is a finished row (a message, never a guard). */
export interface BulkSnapshot extends SeedSnapshot {
  placementMigration?: 'present' | 'absent';
}

export const BulkPlanRecordSchema = PlanRecordSchema.extend({
  categorySlug: z.string(),
  mount: z.enum(MOUNTS),
  assetRevision: z.number().int().min(1),
  /** 0 = the canary; assigned by `assignBulkChunks`, never by the snapshot. */
  chunk: z.number().int().min(0),
});
export const BulkImportPlanSchema = z.strictObject({
  schemaVersion: z.literal(1),
  inputs: z.strictObject({
    manifestsSha256: HashSchema,
    registrySha256: HashSchema,
    reportSha256: HashSchema,
    dryRunReportSha256: HashSchema,
    gateSha256: HashSchema,
    selectionR4BulkSha256: HashSchema,
    selectionR4FamiliesSha256: HashSchema,
    siblingOfSeededSha256: HashSchema,
    policySha256: HashSchema,
    defaultsSha256: HashSchema,
    categoryRolesSha256: HashSchema,
    assetRevisionsSha256: HashSchema,
    /** `derivedFrom.manifestPartSha256` of the derived metadata. */
    manifestPartSha256: HashSchema,
    /** sha256 of `out/stage.json` (canonical bytes): the height maps and measured bounds `insertRecord` stores. `apply` refuses a plan without it. */
    stageSha256: HashSchema,
    /** sha256 of `bulk-export-index.json`: the bundle the stage was measured from and `upload` reads. */
    exportIndexSha256: HashSchema,
  }),
  vendor: z.strictObject({
    slug: z.literal(BULK_VENDOR_SLUG),
    id: z.string(),
    state: z.enum(['absent', 'bound', 'unbound']),
  }),
  records: z.array(BulkPlanRecordSchema),
  chunks: z.array(
    z.strictObject({
      index: z.number().int().min(0),
      canary: z.boolean(),
      products: z.number().int(),
      objects: z.number().int(),
      bytes: z.number().int(),
      /** sha256 of the chunk's sorted object keys. */
      keysSha256: HashSchema,
    }),
  ),
  /** Products per chunk after the canary (`--chunk-products`); part of the plan body, so the approved sha names it. */
  chunkProducts: z.number().int().min(1).max(BULK_CHUNK_PRODUCTS),
  canary: z.strictObject({
    productKeys: z.array(z.string()),
    composition: z.strictObject({
      size: z.number().int(),
      widened: z.number().int(),
      fourImages: z.number().int(),
      frontUnscreened: z.number().int(),
      mounts: z.strictObject({
        floor: z.number().int(),
        wall: z.number().int(),
        ceiling: z.number().int(),
        surface: z.number().int(),
      }),
      categories: z.number().int(),
    }),
  }),
  counts: z.strictObject({
    CREATE: z.number().int(),
    NOOP: z.number().int(),
    CONFLICT: z.number().int(),
    BLOCK: z.number().int(),
  }),
  /** Environment-independent `{key, sha256, bytes, contentType}`, sorted by key. */
  uploadPlan: z.array(ObjectSchema),
  uploadPlanSha256: HashSchema,
  /** Covers everything above except the upload plan itself (its sha stands for it); no URLs, no environment numbers. */
  planSha256: HashSchema,
});
export type BulkImportPlan = z.infer<typeof BulkImportPlanSchema>;
export type BulkPlanRecord = z.infer<typeof BulkPlanRecordSchema>;

export interface BulkPlanInput {
  verified: VerifiedBulkImport;
  /** The bound stage (its image formats, height maps and measured bounds); a plan without it is refused (`stage_binding_missing`). */
  stage: BoundBulkStage;
  snapshot?: BulkSnapshot;
  /**
   * `--chunk-products` (spec 4.7 "Transaction sizing"): products per chunk after the canary, 1 to `BULK_CHUNK_PRODUCTS` (default). Lowered only when the
   * rehearsal measures more than 60 s per chunk; the size is recorded in the plan body, so another size is another plan sha.
   */
  chunkProducts?: number;
}

/**
 * Pure per-record classification (spec 4.4, as `planSeedImport` with these differences): only anchors; the vendor must be bound; STRICT placement
 * (the live rule must list the record's anchor, no role-table fallback); duplicate slugs within the plan BLOCK; fewer than two distinct images
 * BLOCK; chunks are a pure function of the frozen anchor set; the canary is chunk 0. BLOCK classes abort an apply with zero writes, CONFLICT
 * classes skip that record (exit 3). `planSha256` is stable under any reordering of the inputs.
 */
export function planBulkImport(input: BulkPlanInput): BulkImportPlan {
  const { verified } = input;
  const snapshot: BulkSnapshot = input.snapshot ?? EMPTY_SNAPSHOT;
  const stageBound = input.stage as BoundBulkStage | undefined;
  need(
    !!stageBound &&
      HashSchema.safeParse(stageBound.sha256).success &&
      HashSchema.safeParse(stageBound.exportIndexSha256).success,
    'stage_binding_missing',
  );
  // The stage is checked again here: the plan binds its sha256, so it must be the sha256 of exactly this content, measured for exactly these anchors.
  need(
    sha256(serializeBulkStage(stageBound!.stage)) === stageBound!.sha256,
    'stage_binding_mismatch',
  );
  assertBulkStageCovers(verified, stageBound!.stage, stageBound!.exportIndexSha256);
  const derived = deriveBulkMetadata(verified, stageBound!.stage.imageFormats);
  const planned = derived.metadata.records;
  const byModel = new Map(verified.anchors.map((a) => [a.modelKey, a] as const));
  const blockedBy = new Map(derived.unplannable.map((u) => [u.productKey, u.code] as const));
  const bound = new Set(Object.keys(snapshot.boundProducts));
  const productIds = new Set(snapshot.productIds);
  const productSlugs = new Set(snapshot.productSlugs);
  const plannedModels = new Set(verified.anchors.map((a) => a.modelKey));
  const unseenChild = new Set(
    Object.entries(snapshot.boundModels)
      .filter(([modelKey]) => !plannedModels.has(modelKey))
      .map(([, row]) => row.productKey),
  );
  const vendorState: VendorState = Object.hasOwn(snapshot.vendors, BULK_VENDOR_SLUG)
    ? snapshot.vendors[BULK_VENDOR_SLUG]!
    : 'absent';

  // Canary and chunks: facts of the frozen anchor set only.
  const items: CanaryItem[] = verified.anchors.map((a) => ({
    productKey: a.productKey,
    categorySlug: a.record.categorySlug,
    mount: a.record.mount,
    images: a.images.length,
    frontUnscreened: a.frontUnscreened,
  }));
  const canary = selectBulkCanary(items);
  // Steps 1-4 of the canary alone exceed the cap: a STOP (exit 2 before any write), like the count tripwire; not expected (<= 71 with the real set).
  need(!canary.tooLarge, 'canary_too_large');
  const chunkProducts = input.chunkProducts ?? BULK_CHUNK_PRODUCTS;
  need(
    Number.isInteger(chunkProducts) && chunkProducts >= 1 && chunkProducts <= BULK_CHUNK_PRODUCTS,
    'chunk_products_invalid',
  );
  const chunkOf = assignBulkChunks(
    items.map((i) => i.productKey),
    new Set(canary.productKeys),
    chunkProducts,
  );

  const slugCount = new Map<string, number>();
  for (const m of planned) slugCount.set(m.slug, (slugCount.get(m.slug) ?? 0) + 1);

  const upload = new Map<string, SeedObject>();
  const chunkObjects = new Map<number, Map<string, SeedObject>>();
  const addObjects = (chunk: number, objects: SeedObject[]) => {
    const own = chunkObjects.get(chunk) ?? new Map<string, SeedObject>();
    for (const object of objects) {
      upload.set(object.key, object);
      own.set(object.key, object);
    }
    chunkObjects.set(chunk, own);
  };

  const classify = (m: BulkMetadataRecord): { class: PlanClass; code: string | null } => {
    if ((slugCount.get(m.slug) ?? 0) > 1) return { class: 'BLOCK', code: 'slug_duplicate_in_plan' };
    if (vendorState !== 'bound') return { class: 'BLOCK', code: 'bulk_vendor_not_bound' };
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
    // Strict (spec 4.4, B8): the LIVE rule must list the anchor; the reviewed role table is not a fallback. Before 05f3a is live the
    // widening-dependent anchors BLOCK here and nothing is written.
    if (!rule.includes(m.anchorType))
      return { class: 'BLOCK', code: 'placement_anchor_not_allowed' };
    const model = Object.hasOwn(snapshot.boundModels, m.modelKey)
      ? snapshot.boundModels[m.modelKey]
      : undefined;
    if (bound.has(m.productKey) || model) {
      if (!model || !bound.has(m.productKey))
        return { class: 'CONFLICT', code: 'family_has_unseen_child' };
      if (
        snapshot.boundProducts[m.productKey]!.productId !== m.ids.productId ||
        model.productKey !== m.productKey
      )
        return { class: 'CONFLICT', code: 'binding_inconsistent' };
      if (unseenChild.has(m.productKey))
        return { class: 'CONFLICT', code: 'family_has_unseen_child' };
      if (model.recordSha256 !== m.recordSha256)
        return { class: 'CONFLICT', code: 'source_revision_changed' };
      return { class: 'NOOP', code: null };
    }
    if (productIds.has(m.ids.productId)) return { class: 'CONFLICT', code: 'id_taken' };
    if (productSlugs.has(m.slug)) return { class: 'CONFLICT', code: 'slug_taken' };
    return { class: 'CREATE', code: null };
  };

  const records: BulkPlanRecord[] = planned.map((m) => {
    const chunk = chunkOf.get(m.productKey)!;
    addObjects(chunk, [
      {
        key: m.primary.key,
        sha256: m.primary.sha256,
        bytes: m.primary.bytes,
        contentType: m.primary.contentType,
      },
      {
        key: m.mobile.key,
        sha256: m.mobile.sha256,
        bytes: m.mobile.bytes,
        contentType: m.mobile.contentType,
      },
      ...m.images.map((i) => ({
        key: i.key,
        sha256: i.sha256,
        bytes: i.bytes,
        contentType: i.contentType,
      })),
    ]);
    const outcome = classify(m);
    return {
      productKey: m.productKey,
      modelKey: m.modelKey,
      class: outcome.class,
      code: outcome.code,
      productId: m.ids.productId,
      assetId: m.ids.assetId,
      slug: m.slug,
      vendorSlug: m.vendorSlug,
      anchorType: m.anchorType,
      fixtureType: m.fixtureType,
      price: m.price,
      recordSha256: m.recordSha256,
      familyOriginalKey: byModel.get(m.modelKey)!.familyOriginalKey,
      objectKeys: {
        primary: m.primary.key,
        mobile: m.mobile.key,
        images: m.images.map((i) => i.key),
      },
      categorySlug: m.categorySlug,
      mount: m.mount,
      assetRevision: m.assetRevision,
      chunk,
    };
  });
  // Anchors without a metadata record (fewer than two distinct images): a BLOCK that carries ids and the asset keys only; nothing of theirs is uploaded.
  for (const a of verified.anchors) {
    const code = blockedBy.get(a.productKey);
    if (!code) continue;
    const rev = verified.assetRevisions.get(a.modelKey) ?? 1;
    const assetId = bulkAssetId(a.modelKey, rev);
    const productId = uuid5(a.productKey);
    const defaults = seedProductDefaults(a.productKey, a.record.categorySlug, verified.defaults);
    const keys = seedObjectKeys(
      { productKey: a.productKey, modelKey: a.modelKey, productId, assetId, imageIds: [] },
      [],
    );
    records.push({
      productKey: a.productKey,
      modelKey: a.modelKey,
      class: 'BLOCK',
      code,
      productId,
      assetId,
      slug: seedSlug(a.publicName, a.productKey),
      vendorSlug: BULK_VENDOR_SLUG,
      anchorType: ANCHOR_TYPES[a.record.mount],
      fixtureType: defaults.fixtureType,
      price: defaults.price,
      recordSha256: sha256(stableJson(a.record)),
      familyOriginalKey: a.familyOriginalKey,
      objectKeys: { primary: keys.primary, mobile: keys.mobile, images: [] },
      categorySlug: a.record.categorySlug,
      mount: a.record.mount,
      assetRevision: rev,
      chunk: chunkOf.get(a.productKey)!,
    });
  }
  records.sort((a, b) => byteCompare(a.productKey, b.productKey));

  const counts = { CREATE: 0, NOOP: 0, CONFLICT: 0, BLOCK: 0 };
  for (const r of records) counts[r.class]++;
  const uploadPlan = [...upload.values()].sort((a, b) => byteCompare(a.key, b.key));
  const chunkIndexes = [...new Set(records.map((r) => r.chunk))].sort((a, b) => a - b);
  const chunks = chunkIndexes.map((index) => {
    const objects = [...(chunkObjects.get(index) ?? new Map<string, SeedObject>()).values()].sort(
      (a, b) => byteCompare(a.key, b.key),
    );
    return {
      index,
      canary: index === 0,
      products: records.filter((r) => r.chunk === index).length,
      objects: objects.length,
      bytes: objects.reduce((n, o) => n + o.bytes, 0),
      keysSha256: sha256(stableJson(objects.map((o) => o.key))),
    };
  });
  const vendor = {
    slug: BULK_VENDOR_SLUG,
    id: vendorId(BULK_VENDOR_SLUG),
    state: vendorState,
  };
  const body = {
    schemaVersion: 1 as const,
    inputs: {
      manifestsSha256: verified.hashes.manifests,
      registrySha256: verified.hashes.registry,
      reportSha256: verified.hashes.report,
      dryRunReportSha256: verified.hashes.dryRunReport,
      gateSha256: verified.hashes.gate,
      selectionR4BulkSha256: verified.hashes.selectionR4Bulk,
      selectionR4FamiliesSha256: verified.hashes.selectionR4Families,
      siblingOfSeededSha256: verified.hashes.siblingOfSeeded,
      policySha256: verified.hashes.policy,
      defaultsSha256: verified.hashes.defaults,
      categoryRolesSha256: verified.hashes.categoryRoles,
      assetRevisionsSha256: verified.hashes.assetRevisions,
      manifestPartSha256: derived.metadata.derivedFrom.manifestPartSha256,
      stageSha256: stageBound!.sha256,
      exportIndexSha256: stageBound!.exportIndexSha256,
    },
    vendor,
    records,
    chunks,
    canary: { productKeys: canary.productKeys, composition: canary.composition },
    chunkProducts,
    counts,
    uploadPlanSha256: sha256(stableJson(uploadPlan)),
  };
  return BulkImportPlanSchema.parse({
    ...body,
    uploadPlan,
    planSha256: sha256(stableJson(body)),
  });
}

/** The CREATE records of one chunk (an all-NOOP chunk returns none and writes no batch row). */
export const bulkChunkWork = (plan: BulkImportPlan, chunk: number): BulkPlanRecord[] =>
  plan.records.filter((r) => r.chunk === chunk && r.class === 'CREATE');

/* ---------------------------------------------------------------- summary */

export interface BulkPlanSummary {
  counts: BulkImportPlan['counts'];
  byCode: Record<string, number>;
  byCategory: Record<string, { CREATE: number; NOOP: number; BLOCK: number; CONFLICT: number }>;
  chunks: Array<
    BulkImportPlan['chunks'][number] & {
      create: number;
      noop: number;
      conflict: number;
      block: number;
    }
  >;
  totalObjects: number;
  totalBytes: number;
  canary: BulkImportPlan['canary'];
  /** Information lines of 4.4 / 4.2.6; never part of the plan sha and never a guard. */
  seedBound: number | null;
  placementMigration: 'present' | 'absent' | 'unknown';
  planSha256: string;
  uploadPlanSha256: string;
}
/** The numbers `plan --kind bulk` prints (4.4 "Output"), sorted keys, derived from the plan and the optional snapshot. */
export function summarizeBulkPlan(
  plan: BulkImportPlan,
  verified?: Pick<VerifiedBulkImport, 'seeded'>,
  snapshot?: BulkSnapshot,
): BulkPlanSummary {
  const sorted = <T>(map: Map<string, T>) =>
    Object.fromEntries([...map].sort(([a], [b]) => byteCompare(a, b)));
  const byCode = new Map<string, number>();
  const byCategory = new Map<
    string,
    { CREATE: number; NOOP: number; BLOCK: number; CONFLICT: number }
  >();
  const perChunk = new Map<
    number,
    { CREATE: number; NOOP: number; CONFLICT: number; BLOCK: number }
  >();
  for (const r of plan.records) {
    if (r.code) byCode.set(r.code, (byCode.get(r.code) ?? 0) + 1);
    const category = byCategory.get(r.categorySlug) ?? {
      CREATE: 0,
      NOOP: 0,
      BLOCK: 0,
      CONFLICT: 0,
    };
    category[r.class]++;
    byCategory.set(r.categorySlug, category);
    const chunk = perChunk.get(r.chunk) ?? { CREATE: 0, NOOP: 0, CONFLICT: 0, BLOCK: 0 };
    chunk[r.class]++;
    perChunk.set(r.chunk, chunk);
  }
  const bound = snapshot?.boundModels;
  return {
    counts: plan.counts,
    byCode: sorted(byCode),
    byCategory: sorted(byCategory),
    chunks: plan.chunks.map((c) => {
      const k = perChunk.get(c.index)!;
      return { ...c, create: k.CREATE, noop: k.NOOP, conflict: k.CONFLICT, block: k.BLOCK };
    }),
    totalObjects: plan.uploadPlan.length,
    totalBytes: plan.uploadPlan.reduce((n, o) => n + o.bytes, 0),
    canary: plan.canary,
    seedBound:
      verified && bound
        ? verified.seeded.filter(
            (s) =>
              Object.hasOwn(bound, s.modelKey) &&
              bound[s.modelKey]!.recordSha256 === s.recordSha256 &&
              bound[s.modelKey]!.productKey === s.productKey,
          ).length
        : null,
    placementMigration: snapshot?.placementMigration ?? 'unknown',
    planSha256: plan.planSha256,
    uploadPlanSha256: plan.uploadPlanSha256,
  };
}

/* ------------------------------------------------------- live placement check */

/**
 * CV2-05f3a 7.0: every wave-1 anchor (category and mount) against the expected post-05f3a live rules (`expectedLiveRules`), expected 0 outside.
 * Pure; runnable on the committed r4 files once run 2 exists. `anchorsOutside` and `expectedLiveRules` live in `live-placement.ts`.
 */
export function bulkPlacementCheck(
  anchors: ReadonlyArray<Pick<VerifiedBulkAnchor, 'record' | 'modelKey'>>,
  bulkRoles: CategoryRoles,
): AnchorsOutsideReport {
  return anchorsOutside(
    anchors.map((a) => ({
      category: a.record.categorySlug,
      mount: a.record.mount,
      id: a.modelKey,
    })),
    expectedLiveRules(bulkRoles),
  );
}
