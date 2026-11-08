/**
 * CV2-16d1 (spec docs/tasks/catalog/CV2-16d1-adapter.md section 2.2): the opening SEED DELTA and its own verifier.
 *
 * The 15 G1a door products (CV2-16g1a) reach the importer as a small "delta" over the live seed. `verifyOpeningDelta` composes the
 * reusable pure parts (strict parse, `evaluateGate` over the delta records with the pinned role table, `planIdentity`, licence and
 * image checks, `openingSpecOf` through the metadata derivation) and returns a `VerifiedSeedInputs`, so the EXISTING
 * `planSeedImport`, `apply`, `upload`, `report` and `rollback` run unchanged on it. It does not call `verifySeedInputs`, edits no
 * shared pin (`SEED_IMPORT_PINS`, `A09_REVIEWED_PINS`, `seed-import-defaults*.json`, `fixture-sources.json`, `category-roles*.json`
 * stay byte-identical) and needs no base-selection chain, no 266-sized selection, no ABO registry and no two-vendor defaults.
 *
 * Exported ONLY through the `@keyif/catalog-manifest/opening-delta` subpath (importer-only; it embeds the seed data through
 * `seed-data.ts`).
 */
import { z } from 'zod';
import { DEFAULT_LIMITS, evaluateGate } from './gate';
import { byteCompare, planIdentity, sha256, stableJson } from './identity';
import {
  g1aAssetParts,
  g1aDescriptionTr,
  g1aFamilies,
  g1aNameTr,
  g1aPriceViolations,
  g1aSourcesDrift,
  openingFamilyIds,
} from './opening-g1a';
import {
  OPENING_FIXTURE_SET,
  OPENING_KIND_CATEGORY,
  validateOpeningFixtureRows,
} from './fixture-policy';
import { OPENING_DEFAULTS_BYTES } from './opening-delta-data';
import {
  CategoryRolesSchema,
  ManifestSchema,
  SelectionSchema,
  type CatalogManifest,
  type CatalogRecord,
} from './schema';
import { SEED_DATA } from './seed-data';
import {
  planSeedImport,
  seedIds,
  SEED_IMPORT_PINS,
  assertEmbeddedSeedData,
  type SeedImportDefaults,
  type VerifiedSeedInputs,
  type VerifiedSeedRecord,
} from './seed-import';
import { parseStrictJson } from './strict-json';
import {
  OpeningFreezeReportSchema,
  OpeningReceiptsSchema,
  openingReceiptSha256,
  type OpeningFreezeReport,
  type OpeningReceipt,
} from './opening-schemas';
export * from './opening-schemas';
export * from './opening-g1a';

/* ------------------------------------------------------------------- pins */

export interface OpeningDeltaPins {
  /** Raw sha256 of `opening-sources-g1a.json` (generated from the generator receipts; equals `OPENING_FIXTURE_SOURCES_SHA256`). */
  openingsSourcesSha256: string | null;
  /** Raw sha256 of `data/seed-import-defaults-openings.json` (the price overlay, pinned now). */
  defaultsSha256: string | null;
  /** Raw sha256 of the delta selection file (`records` = the 15 models). */
  selectionSha256: string | null;
  /** Raw sha256 of the delta manifest (`openings-manifest.json`: one `renoda-fixture` manifest with the 15 records). */
  manifestSha256: string | null;
  /** Raw sha256 of `openings-freeze-report.json` (gate report, image formats, height maps, measured z extents, object table). */
  freezeReportSha256: string | null;
  /** Raw sha256 of the `fix_openings.py` receipts file (one receipt per asset). */
  fixReceiptsSha256: string | null;
  /** sha256 of the CV2-03 handoff bytes the record attestations reference (`gate.handoffSha256`). */
  handoffSha256: string | null;
  /** `planSeedImport(...).uploadPlanSha256` = the 15 primary + 15 mobile GLBs + 30 images, each by key, sha256 and byte size. */
  uploadPlanSha256: string | null;
}
/**
 * The reviewed pins of the opening delta. Same seam as `SEED_IMPORT_PINS`: a defaulted parameter; tests inject synthetic pins and
 * no CLI flag changes it. Every `null` is a named TODO that is filled in ONE commit with the frozen data once the regenerated GLBs
 * exist (spec section 6, step 1); until then `verifyOpeningDelta` with the default pins fails closed with `opening_delta_unpinned`.
 */
export const OPENING_DELTA_PINS: Readonly<OpeningDeltaPins> = Object.freeze({
  // TODO(16d1-freeze): re-pin after `fix_openings.py` measured the regenerated GLBs (declaredDimensions rewritten; equals OPENING_FIXTURE_SOURCES_SHA256 then).
  openingsSourcesSha256: null,
  defaultsSha256: 'b393b6012198c537f1226e843c4624b512e6777e6ba2decacabbc9ba72ceb63b',
  // TODO(16d1-freeze): raw sha256 of the frozen selection file.
  selectionSha256: null,
  // TODO(16d1-freeze): raw sha256 of the frozen openings-manifest.json.
  manifestSha256: null,
  // TODO(16d1-freeze): raw sha256 of the frozen openings-freeze-report.json.
  freezeReportSha256: null,
  // TODO(16d1-freeze): raw sha256 of the fix_openings.py receipts file.
  fixReceiptsSha256: null,
  // TODO(16d1-freeze): sha256 of docs/tasks/catalog/CV2-03-assets-handoff.md as read at freeze time.
  handoffSha256: null,
  // TODO(16d1-freeze): uploadPlanSha256 of the 32 objects.
  uploadPlanSha256: null,
});
/** 15 primary GLBs + 15 mobile GLBs + 30 images. */
export const OPENING_DELTA_OBJECT_COUNT = 60;
/** The product applied first, hidden (spec rev 2 section 7.3): the flat oak door, leaf 86. */
export const OPENING_CANARY_MODEL_IDS: readonly string[] = Object.freeze(['kapi-duz-mese-86']);
export const OPENING_DELTA_VENDOR = 'renoda-studyo';

/* --------------------------------------------------------------- defaults */

const LeafSchema = z.strictObject({
  fixtureType: z.literal('NONE'),
  priceUnit: z.literal('PIECE'),
  priceTry: z
    .strictObject({
      min: z.number().int().positive().multipleOf(50),
      max: z.number().int().positive().multipleOf(50),
    })
    .refine((p) => p.min <= p.max, 'Price range inverted'),
});
/** `data/seed-import-defaults-openings.json`: the delta's own overlay (spec section 2.3). */
export const OpeningDefaultsSchema = z.strictObject({
  schemaVersion: z.literal(1),
  revision: z.string().min(1),
  note: z.string().min(1),
  priceRoundingTry: z.literal(50),
  leaves: z.strictObject({ kapi: LeafSchema, pencere: LeafSchema }),
  /** `modelId` (the openings file `name`) -> TRY per piece. Product keys are derived, so they are not the key. */
  productPrices: z.record(z.string(), z.number().int().positive()),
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
    .length(1),
});
export type OpeningDefaults = z.infer<typeof OpeningDefaultsSchema>;

/**
 * Parses the overlay and checks the price rules against the 15 reviewed models: every price inside its leaf band and a multiple
 * of 50, one price per model (`opening_price_missing`), no price for a model that is not in the set (`opening_price_unknown`), and
 * strictly increasing with the leaf width inside a look (`opening_price_not_increasing`, `g1aPriceViolations`).
 */
export function loadOpeningDefaults(
  bytes: Uint8Array | string = OPENING_DEFAULTS_BYTES,
  expectedModelIds: readonly string[] = Object.keys(OPENING_FIXTURE_SET),
): OpeningDefaults {
  const text = typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('utf8');
  const defaults = OpeningDefaultsSchema.parse(parseStrictJson(text));
  const expected = new Set(expectedModelIds);
  for (const id of expected)
    if (!Object.hasOwn(defaults.productPrices, id)) throw new Error('opening_price_missing');
  for (const [id, price] of Object.entries(defaults.productPrices)) {
    if (!expected.has(id)) throw new Error('opening_price_unknown');
    const fixture = OPENING_FIXTURE_SET[id];
    const leaf = fixture ? defaults.leaves[fixture.category] : undefined;
    if (!leaf) throw new Error('opening_price_unknown');
    if (price % defaults.priceRoundingTry !== 0) throw new Error('opening_price_invalid');
    if (price < leaf.priceTry.min || price > leaf.priceTry.max)
      throw new Error('opening_price_invalid');
  }
  // The g1a-specific rules apply when the expected set is the g1a set (tests may inject another id list).
  if ([...expected].every((id) => g1aAssetParts(id))) {
    const violation = g1aPriceViolations(defaults.productPrices)[0];
    if (violation) throw new Error(violation);
  }
  return defaults;
}

/* ----------------------------------------------------------------- verify */

export interface OpeningDeltaBytes {
  manifest: Uint8Array;
  selection: Uint8Array;
  freezeReport: Uint8Array;
  openingsSources: Uint8Array;
  fixReceipts: Uint8Array;
}
export interface VerifiedOpeningDelta {
  verified: VerifiedSeedInputs;
  /** `sha256 -> format` for `planSeedImport({ imageFormats })`. */
  imageFormats: Readonly<Record<string, string>>;
  /** `modelKey -> { heightMap, mobile }` for `apply({ staged })`. */
  staged: Readonly<
    Record<string, { heightMap: unknown; mobile: { sha256: string; bytes: number } }>
  >;
  hashes: { openingsSources: string; fixReceipts: string; handoff: string; uploadPlan: string };
  report: OpeningFreezeReport;
  /** `modelKey -> product description` (the seed path writes none; the delta supplies the reviewed copy). */
  descriptions: Readonly<Record<string, string>>;
  /** The SIZE families (look x finish, three leaf widths) the apply writes after the products (spec rev 2 section 7.4). */
  families: readonly OpeningDeltaFamily[];
}
export interface OpeningDeltaFamily {
  familyKey: string;
  familyId: string;
  sourceFamilyId: string;
  axis: 'SIZE';
  anchorProductKey: string;
  anchorProductId: string;
  /** Ordered by width. */
  members: {
    modelKey: string;
    productKey: string;
    productId: string;
    label: string;
    sortOrder: number;
    isDefault: boolean;
  }[];
}

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('utf8');
const need = (ok: boolean, code: string) => {
  if (!ok) throw new Error(code);
};
const OpeningSourceRows = z.array(
  z
    .object({
      name: z.string().min(1),
      kind: z.string(),
      category: z.string(),
      operation: z.string().optional(),
      nominal: z.strictObject({ width: z.number(), height: z.number() }).optional(),
      exclusion: z.string().optional(),
      declaredDimensions: z
        .strictObject({ width: z.number(), height: z.number(), depth: z.number() })
        .optional(),
    })
    .passthrough(),
);
const OUTER_EQUALS_BOUNDS_M = 0.0005;

/** Whether `pins` carries every value (the default pins do not, until the freeze commit). */
export function openingDeltaPinned(pins: OpeningDeltaPins): boolean {
  return Object.values(pins).every((value) => value !== null);
}
export interface VerifyOpeningDeltaOptions {
  /**
   * Freeze mode (the `convert-openings` report): `uploadPlanSha256` may still be `null` and is returned in `hashes.uploadPlan`
   * for pinning. Every other pin stays mandatory, so this is never a way to skip the input checks.
   */
  freeze?: boolean;
}

/**
 * Pin checks, strict parses, `validateOpeningFixtureRows` over the openings file, the gate recompute (byte-equal to the frozen
 * report), per-record expectation checks (kind, category, operation, nominal, glass, sill, outer size = measured bounds),
 * identity, licence, image and receipt checks, the price overlay. Pure after the reads; throws an `Error` whose message is a
 * stable code. The result feeds `planSeedImport` / `apply` unchanged.
 */
export function verifyOpeningDelta(
  input: OpeningDeltaBytes,
  pins: OpeningDeltaPins = OPENING_DELTA_PINS,
  defaultsBytes: Uint8Array | string = OPENING_DEFAULTS_BYTES,
  options: VerifyOpeningDeltaOptions = {},
): VerifiedOpeningDelta {
  need(
    openingDeltaPinned(options.freeze ? { ...pins, uploadPlanSha256: '' } : pins),
    'opening_delta_unpinned',
  );
  // 1. input pins.
  for (const [name, bytes, pin] of [
    ['openings_sources', input.openingsSources, pins.openingsSourcesSha256],
    ['selection', input.selection, pins.selectionSha256],
    ['manifest', input.manifest, pins.manifestSha256],
    ['freeze_report', input.freezeReport, pins.freezeReportSha256],
    ['fix_receipts', input.fixReceipts, pins.fixReceiptsSha256],
    ['defaults', Buffer.from(defaultsBytes), pins.defaultsSha256],
  ] as const)
    need(sha256(bytes) === pin, `input_pin_mismatch:${name}`);
  // The shared role table / leaves are READ against their existing pins, never edited.
  assertEmbeddedSeedData(SEED_DATA, SEED_IMPORT_PINS);

  // 2. strict parses.
  const rows = OpeningSourceRows.parse(parseStrictJson(text(input.openingsSources)));
  validateOpeningFixtureRows(rows);
  // The sources file is GENERATED: recompute it from the reviewed tables and refuse any drift.
  const drift = g1aSourcesDrift(input.openingsSources);
  if (drift) throw new Error(drift);
  const manifests = z.array(ManifestSchema).parse(parseStrictJson(text(input.manifest)));
  need(
    manifests.length === 1 && manifests[0]!.sourceSet === 'renoda-fixture',
    'opening_manifest_invalid',
  );
  const manifest: CatalogManifest = manifests[0]!;
  const selection = SelectionSchema.parse(parseStrictJson(text(input.selection)));
  const report = OpeningFreezeReportSchema.parse(parseStrictJson(text(input.freezeReport)));
  const receipts = OpeningReceiptsSchema.parse(parseStrictJson(text(input.fixReceipts)));
  const roles = CategoryRolesSchema.parse(parseStrictJson(SEED_DATA.categoryRoles));
  need(
    sha256(stableJson(roles)) === SEED_IMPORT_PINS.categoryRolesStableSha256,
    'input_pin_mismatch:category_roles_stable',
  );
  const leaves = z.array(z.string()).parse(parseStrictJson(SEED_DATA.canonicalLeaves));
  const overlay = loadOpeningDefaults(defaultsBytes);
  const defaults: SeedImportDefaults = {
    schemaVersion: 1,
    revision: overlay.revision,
    note: overlay.note,
    priceRoundingTry: 50,
    leaves: {
      kapi: {
        fixtureType: overlay.leaves.kapi.fixtureType,
        priceTry: overlay.leaves.kapi.priceTry,
      },
      pencere: {
        fixtureType: overlay.leaves.pencere.fixtureType,
        priceTry: overlay.leaves.pencere.priceTry,
      },
    },
    vendors: overlay.vendors,
  };
  need(
    overlay.vendors[0]!.slug === OPENING_DELTA_VENDOR &&
      overlay.vendors[0]!.sources.includes('renoda-fixture'),
    'opening_vendor_invalid',
  );

  // 3. the selection is exactly the 15 models; the records are the 15 models.
  const modelIds = Object.keys(OPENING_FIXTURE_SET);
  const selectedIds = selection.records.map((r) => `${r.source}:${r.modelId}`).sort(byteCompare);
  need(
    selectedIds.length === modelIds.length &&
      stableJson(selectedIds) ===
        stableJson(modelIds.map((id) => `renoda-fixture:${id}`).sort(byteCompare)),
    'opening_selection_mismatch',
  );
  need(
    manifest.records.length === modelIds.length &&
      manifest.records.every((r) => r.selectedSeed && r.source === 'renoda-fixture'),
    'opening_manifest_invalid',
  );
  const rowByName = new Map(rows.map((row) => [row.name, row]));

  // 4. gate recompute (the pinned handoff sha is the attestation anchor), byte-equal to the frozen report.
  const gate = evaluateGate(
    [manifest],
    selection,
    DEFAULT_LIMITS,
    roles,
    leaves,
    pins.handoffSha256!,
  );
  need(stableJson(gate) === stableJson(report.gate), 'gate_recompute_mismatch');
  need(gate.seedAdmissible, 'seed_not_admissible');
  need(gate.selectedCount === modelIds.length, 'selected_count_mismatch');
  need(gate.seedBlockers.length === 0, 'seed_blockers_present');
  need(gate.selectionSha256 === sha256(stableJson(selection)), 'input_pin_mismatch:selection_gate');
  need(
    gate.categoryRolesSha256 === SEED_IMPORT_PINS.categoryRolesStableSha256,
    'input_pin_mismatch:category_roles_gate',
  );

  // 5. per record: loader expectations, identity, licence, images, receipts, price.
  const receiptByAsset = new Map<string, OpeningReceipt>();
  for (const receipt of receipts.receipts) {
    need(!receiptByAsset.has(receipt.assetId), 'opening_receipt_duplicate');
    const { receiptSha256, ...body } = receipt;
    need(receiptSha256 === openingReceiptSha256(body), 'opening_receipt_mismatch');
    receiptByAsset.set(receipt.assetId, receipt);
  }
  need(receiptByAsset.size === modelIds.length, 'opening_receipt_mismatch');
  const gateRows = new Map(gate.records.map((row) => [row.id, row]));
  const selected: VerifiedSeedRecord[] = [];
  const priceByModelId: Record<string, number> = {};
  for (const record of manifest.records) {
    const expected = Object.hasOwn(OPENING_FIXTURE_SET, record.modelId)
      ? OPENING_FIXTURE_SET[record.modelId]
      : undefined;
    const row = rowByName.get(record.modelId);
    need(!!expected && !!row, 'opening_selection_mismatch');
    assertOpeningRecordMatchesSet(record, expected!);
    const identity = planIdentity(record);
    // `familyKey` is the PRODUCT identity key (one per asset: it is the `catalog_source_products` key); the size family that groups
    // the three leaf widths is `g1aFamilyKey(look, finish)` and is written by `apply` from `families` below.
    need(
      record.familyKey === `renoda-fixture:family:${sha256(record.modelId).slice(0, 32)}`,
      'family_key_formula_mismatch',
    );
    const parts = g1aAssetParts(record.modelId);
    need(!!parts && record.nameTr === g1aNameTr(parts.look, parts.leaf), 'opening_name_mismatch');
    const gateRow = gateRows.get(`${record.source}:${record.modelId}`);
    need(
      !!gateRow &&
        gateRow.admitted &&
        gateRow.selected &&
        gateRow.identity?.productKey === identity.productKey,
      'gate_row_missing',
    );
    need(
      !!record.primary &&
        !!record.mobile &&
        !('derivation' in record.mobile) &&
        !!record.dimensions,
      'record_incomplete',
    );
    need(
      record.images.length === 2 && new Set(record.images.map((i) => i.sha256)).size === 2,
      'image_set_invalid',
    );
    const licence = record.modelProvenance?.licence;
    need(
      !!licence && !!licence.id && !!licence.termsUrl && !!licence.attribution,
      'licence_incomplete',
    );
    need(
      record.images.every(
        (i) => !!i.licence?.id && !!i.licence.termsUrl && !!i.licence.attribution,
      ),
      'licence_incomplete',
    );
    const receipt = receiptByAsset.get(record.modelId);
    need(
      !!receipt && receipt.outputGlbSha256 === record.primary!.sha256,
      'opening_receipt_mismatch',
    );
    need(
      !!record.modifications?.some(
        (m) => m.kind === 'reorigin_trim' && m.receipt.sha256 === receipt!.receiptSha256,
      ),
      'opening_receipt_mismatch',
    );
    const staged = Object.hasOwn(report.stage, record.modelId)
      ? report.stage[record.modelId]
      : undefined;
    need(
      !!staged &&
        staged.mobile.sha256 === (record.mobile as { sha256: string }).sha256 &&
        staged.mobile.bytes === (record.mobile as { bytes: number }).bytes,
      'stage_mobile_mismatch',
    );
    // The mobile file must carry the same glass as the primary (a simplified derivative that lost its pane would render opaque).
    const mobileFacts = record.mobile as {
      primitiveMaterialNames?: string[];
      glassPrimitiveCount?: number;
    };
    need(
      !!mobileFacts.primitiveMaterialNames &&
        mobileFacts.glassPrimitiveCount !== undefined &&
        record.primary!.glassPrimitiveCount !== undefined &&
        stableJson(mobileFacts.primitiveMaterialNames) ===
          stableJson(record.primary!.primitiveMaterialNames) &&
        mobileFacts.glassPrimitiveCount === record.primary!.glassPrimitiveCount,
      'opening_mobile_glass_mismatch',
    );
    for (const image of record.images)
      need(Object.hasOwn(report.imageFormats, image.sha256), 'image_format_unsupported');
    priceByModelId[record.modelId] = overlay.productPrices[record.modelId]!;
    selected.push({
      record,
      productKey: identity.productKey,
      modelKey: identity.modelKey,
      ids: seedIds(record),
      publicName: gateRow!.publicName,
      scaleEvidence: gateRow!.scaleEvidence,
      familyOriginalKey: null,
      mobilePending: false,
    });
  }
  selected.sort((a, b) => byteCompare(a.productKey, b.productKey));
  need(
    new Set(selected.map((s) => s.productKey)).size === selected.length &&
      new Set(selected.map((s) => s.modelKey)).size === selected.length,
    'multi_model_family_unsupported',
  );

  // 5b. the size families: look x finish, exactly the declared leaf widths (the tables are pinned by the sources file's recompute).
  const byModelId = new Map(selected.map((s) => [s.record.modelId, s]));
  const families: OpeningDeltaFamily[] = g1aFamilies().map((family) => {
    const members = family.members.map((m) => {
      const s = byModelId.get(m.modelId);
      need(!!s, 'opening_family_member_missing');
      return {
        modelKey: s!.modelKey,
        productKey: s!.productKey,
        productId: s!.ids.productId,
        label: m.label,
        sortOrder: m.sortOrder,
        isDefault: m.isDefault,
      };
    });
    const anchor = members.find((m) => m.isDefault)!;
    return {
      familyKey: family.familyKey,
      ...openingFamilyIds(family.familyKey),
      axis: 'SIZE' as const,
      anchorProductKey: anchor.productKey,
      anchorProductId: anchor.productId,
      members,
    };
  });
  need(
    new Set(families.flatMap((f) => f.members.map((m) => m.modelKey))).size === selected.length,
    'opening_family_member_missing',
  );
  const descriptions = Object.fromEntries(
    selected.map((s) => {
      const parts = g1aAssetParts(s.record.modelId)!;
      return [s.modelKey, g1aDescriptionTr(parts.look, parts.leaf)];
    }),
  );

  // 6. the verified input: `hashes` map onto the delta's own pins (no registry/report of the seed exist here).
  const verified: VerifiedSeedInputs = {
    hashes: {
      manifests: pins.manifestSha256!,
      registry: pins.fixReceiptsSha256!,
      report: pins.freezeReportSha256!,
      selection: gate.selectionSha256,
      gate: sha256(stableJson(gate)),
      categoryRoles: gate.categoryRolesSha256,
      defaults: pins.defaultsSha256!,
    },
    manifests: [manifest],
    roles,
    selection,
    defaults,
    selected,
    priceByModelId,
  };
  const imageFormats = report.imageFormats;
  // 7. the 60 objects, each by key, sha256 and byte size.
  const uploadPlan = planSeedImport({ verified, imageFormats }).uploadPlan;
  need(uploadPlan.length === OPENING_DELTA_OBJECT_COUNT, 'opening_object_count_mismatch');
  const uploadPlanSha256 = sha256(stableJson(uploadPlan));
  need(
    (options.freeze && pins.uploadPlanSha256 === null) ||
      uploadPlanSha256 === pins.uploadPlanSha256,
    'input_pin_mismatch:upload_plan',
  );
  need(
    uploadPlan.reduce((sum, o) => sum + o.bytes, 0) === report.uploadBytes,
    'opening_upload_bytes_mismatch',
  );
  return {
    verified,
    imageFormats,
    staged: Object.fromEntries(
      selected.map((s) => [
        s.modelKey,
        {
          heightMap: report.stage[s.record.modelId]!.heightMap,
          mobile: report.stage[s.record.modelId]!.mobile,
        },
      ]),
    ),
    hashes: {
      openingsSources: pins.openingsSourcesSha256!,
      fixReceipts: pins.fixReceiptsSha256!,
      handoff: pins.handoffSha256!,
      uploadPlan: uploadPlanSha256,
    },
    report,
    descriptions,
    families,
  };
}

/**
 * The per-record expectations of `OPENING_FIXTURE_SET`: type from the kind map, category, operation, nominal, glass (by the
 * measured material names), sill, and the outer size equal to the measured model bounds (spec section 2.1: the opening is
 * resized to the product, so a declared size that is not the model's would leave a gap or clip).
 */
export function assertOpeningRecordMatchesSet(
  record: CatalogRecord,
  expected: (typeof OPENING_FIXTURE_SET)[string],
): void {
  const block = record.opening;
  need(!!block, 'opening_block_missing');
  need(
    OPENING_KIND_CATEGORY[expected.kind] === expected.category &&
      record.categorySlug === expected.category &&
      block!.type === (expected.kind === 'door' ? 'DOOR' : 'WINDOW'),
    'opening_fixture_mismatch',
  );
  need(
    block!.operation === expected.operation &&
      block!.nominal.width === expected.nominal.width &&
      block!.nominal.height === expected.nominal.height,
    'opening_fixture_mismatch',
  );
  need(block!.glazed === expected.glazed, 'opening_glass_expectation');
  need((block!.sillHeight ?? 0) === expected.sillHeight, 'opening_fixture_mismatch');
  const bounds = record.primary?.bounds;
  const dims = record.dimensions;
  need(!!bounds && !!dims, 'record_incomplete');
  need(
    Math.abs(bounds!.max[0] - bounds!.min[0] - dims!.width) <= OUTER_EQUALS_BOUNDS_M &&
      Math.abs(bounds!.max[1] - bounds!.min[1] - dims!.height) <= OUTER_EQUALS_BOUNDS_M &&
      Math.abs(bounds!.max[2] - bounds!.min[2] - dims!.depth) <= OUTER_EQUALS_BOUNDS_M,
    'opening_outer_not_measured',
  );
}
