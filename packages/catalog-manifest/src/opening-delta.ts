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
import { openingFamilyIds } from './opening-g1a';
import { G3A_RECEIPT_LIMITS } from './opening-g3a';
import {
  OPENING_SETS,
  openingMobileGlassMismatch,
  openingSetOf,
  type OpeningKindSet,
  type OpeningSet,
  type OpeningSetName,
  type TextileKindSet,
} from './opening-sets';
import { OPENING_KIND_CATEGORY, type OpeningFixtureExpectation } from './fixture-policy';
import {
  OPENING_DEFAULTS_BYTES,
  OPENING_DEFAULTS_G1B_BYTES,
  OPENING_DEFAULTS_G2A_BYTES,
  OPENING_DEFAULTS_G3A_BYTES,
} from './opening-delta-data';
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
export * from './opening-g1b';
export * from './opening-g2a';
export * from './opening-g3a';
export * from './opening-sets';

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
  openingsSourcesSha256: 'd76738031fffb232fc933ce0d56ff727245adc9b6b179756bcb6cdb5aec72420',
  defaultsSha256: 'b393b6012198c537f1226e843c4624b512e6777e6ba2decacabbc9ba72ceb63b',
  selectionSha256: 'c1fedef9d6ad45b0410076113cf25ed67e6bbd5189747098dd4bbebc58c9f6e9',
  manifestSha256: '9bf1b1d4e7bfefec9281e9314f3e505770f0df219ee9a8955032295c62a36507',
  freezeReportSha256: 'b4076145c50c89db55948093ee0253f62d0816ee2e40f169fa9c5b124ecb9590',
  fixReceiptsSha256: '8300eb50c2f2c5756313ae9a6c4dd646c56ed2e503f7641e66c16ee880859f0c',
  handoffSha256: 'e789b7ad066cd7026bfead76fa665e8d3db91fcab7fad263eb84087c54ef90ea',
  uploadPlanSha256: '60110f7f522d9f228deb6767bb55e838e5e0b8469fe679ee743eac43e335a5db',
});
/**
 * CV2-16g3a: the pins of the G3a curtain set. Every slot is `null` until the real generator receipts exist and the Mac freeze fills them in
 * ONE commit (like g1a); until then `verifyOpeningDelta({ set: 'g3a' })` with the default pins fails closed with `opening_delta_unpinned`.
 */
export const OPENING_DELTA_PINS_G3A: Readonly<OpeningDeltaPins> = Object.freeze({
  openingsSourcesSha256: '7ea442daacdff5655bcc56052993e06353790c109c1c8d24a9bee75523080dbd',
  defaultsSha256: 'b0ada0d15cfc9410454d9fe5e6bc83c199bd1e364b108a3eaafaacd7868832ec',
  selectionSha256: 'be59eb9c7ae347a7fbf984d348c87604a5f2f925cc699d22c36ca447e285ee9c',
  manifestSha256: 'f037b71e3ed46ca9e0447c7c5c3710d14845d7964cfb188fe05d7577610ee7ad',
  freezeReportSha256: 'bae1260af1f3c41b72597f38b117728553272f566275cc5edb6441da4d74104a',
  fixReceiptsSha256: 'c0ed38195e02d8a2237c9931f79597ea26b186f4b5ab1709d532b1030fb00d4b',
  handoffSha256: 'e789b7ad066cd7026bfead76fa665e8d3db91fcab7fad263eb84087c54ef90ea',
  uploadPlanSha256: '2a9e09f36289986d535425103b6ca3c6888f8bc81ba29606e2df78d64e4933be',
});
/**
 * CV2-16g2a: the pins of the G2a PVC window and balcony door set, filled by the Mac freeze (real generator output, double run on the pinned
 * renoda/blender:4.2.3 image; see CV2-16g2a-validation.md "Freeze evidence").
 */
export const OPENING_DELTA_PINS_G2A: Readonly<OpeningDeltaPins> = Object.freeze({
  openingsSourcesSha256: '12e2b6d668d70267b2a421acc0b625037230d832897beea71fe65b13ca70b434',
  defaultsSha256: 'dc3f9907f8c6bf8916836268de6bd71c2e895791e2405be0b1a5784332cb3ad8',
  selectionSha256: 'ab55e1e8daa3fac27f03fc8ff255b6c4702210d08a20587e28352d10d63f3574',
  manifestSha256: 'f0b7ed2a599e9e13491981835bd2aac68e98db7fc46bbe00f3b3a4c7cf49a7c9',
  freezeReportSha256: '0eec512ed904643ac715120571c6dd408c9f78df7fd4b44c18f302f0e21a953c',
  fixReceiptsSha256: '7624062512a952f503e480b75615a0aaf16a73cdc810bcff2eba7ca4ef4ab768',
  handoffSha256: 'e789b7ad066cd7026bfead76fa665e8d3db91fcab7fad263eb84087c54ef90ea',
  uploadPlanSha256: '0bdbbe1e03e3e1ccd574a2aa957aaa0eaddd86d08f31a6ad332c9cd1c607fbe0',
});
/**
 * CV2-16g1b: the pins of the G1b sliding door set. `openingsSourcesSha256` and `defaultsSha256` are known now (the sources file is generated from the tables, the
 * overlay is a committed file); every freeze slot is `null` until the real generator output (double run on the pinned renoda/blender:4.2.3 image) exists and the
 * Mac freeze fills them in ONE commit, as g2a did. Until then `verifyOpeningDelta({ set: 'g1b' })` with the default pins fails closed with `opening_delta_unpinned`.
 */
export const OPENING_DELTA_PINS_G1B: Readonly<OpeningDeltaPins> = Object.freeze({
  openingsSourcesSha256: 'e38dd34bc0abfdf1d73f8f634154c0804ffaea3687ea77700ff2e04382186e47',
  defaultsSha256: '8e88ca6ebcc4762364a90871f3a88bb0aa729dc16b8fdf7e706bc1f3ffde34c3',
  selectionSha256: '8b2b83236eb25de97ab114c01d028a9b5e7db4fbfe081370b43246205635c9ab',
  manifestSha256: '1e89bdac8cf13ebe7a37fab122e97fe8628e8276cccfb0e47fffc9e5b4371ad8',
  freezeReportSha256: 'd5a2bd18d09ebd82a80f51b4db51fd7ed3411ed96525d0c9033c4172ce655de8',
  fixReceiptsSha256: '985ee312dadccf31fca9f2db359dcef2ec87e9100a417a9c2094bf62725d7518',
  handoffSha256: 'e789b7ad066cd7026bfead76fa665e8d3db91fcab7fad263eb84087c54ef90ea',
  uploadPlanSha256: '1670e4c3ef8e9a1782b63907b41dda84aad20e85e224f4f752f9d1acaf3dc673',
});
/** The pins and price overlay bytes of each registered set (`OPENING_SETS`). */
export const OPENING_SET_PINS: Readonly<Record<OpeningSetName, Readonly<OpeningDeltaPins>>> =
  Object.freeze({
    g1a: OPENING_DELTA_PINS,
    g1b: OPENING_DELTA_PINS_G1B,
    g2a: OPENING_DELTA_PINS_G2A,
    g3a: OPENING_DELTA_PINS_G3A,
  });
export const OPENING_SET_DEFAULTS_BYTES: Readonly<Record<OpeningSetName, string>> = Object.freeze({
  g1a: OPENING_DEFAULTS_BYTES,
  g1b: OPENING_DEFAULTS_G1B_BYTES,
  g2a: OPENING_DEFAULTS_G2A_BYTES,
  g3a: OPENING_DEFAULTS_G3A_BYTES,
});
/** 15 primary GLBs + 15 mobile GLBs + 30 images (g1a; `OPENING_SETS[set].objectCount` for any set: g3a is 132). */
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
  // g1a carries kapi + pencere, g3a carries perde (`loadOpeningDefaults` requires the leaves of the set).
  leaves: z.strictObject({
    kapi: LeafSchema.optional(),
    pencere: LeafSchema.optional(),
    perde: LeafSchema.optional(),
  }),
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
  expectedModelIds: readonly string[] = Object.keys(OPENING_SETS.g1a.fixtureSet),
  set: OpeningSet = OPENING_SETS.g1a,
): OpeningDefaults {
  const text = typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('utf8');
  const defaults = OpeningDefaultsSchema.parse(parseStrictJson(text));
  const leafKeys = Object.keys(defaults.leaves).sort();
  if (stableJson(leafKeys) !== stableJson(set.kind === 'textile' ? ['perde'] : ['kapi', 'pencere']))
    throw new Error('opening_defaults_invalid');
  const expected = new Set(expectedModelIds);
  for (const id of expected)
    if (!Object.hasOwn(defaults.productPrices, id)) throw new Error('opening_price_missing');
  for (const [id, price] of Object.entries(defaults.productPrices)) {
    if (!expected.has(id)) throw new Error('opening_price_unknown');
    const fixture = Object.hasOwn(set.fixtureSet, id) ? set.fixtureSet[id] : undefined;
    const leaf = fixture
      ? defaults.leaves[fixture.category as keyof OpeningDefaults['leaves']]
      : undefined;
    if (!leaf) throw new Error('opening_price_unknown');
    if (price % defaults.priceRoundingTry !== 0) throw new Error('opening_price_invalid');
    if (price < leaf.priceTry.min || price > leaf.priceTry.max)
      throw new Error('opening_price_invalid');
  }
  // The set-specific rules apply when the expected ids are the set's ids (tests may inject another id list).
  if ([...expected].every((id) => set.assetIds.includes(id))) {
    const violation = set.priceViolations(defaults.productPrices)[0];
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
  /** CV2-16g3a: the registered set (`OPENING_SETS`); default `g1a`. Selects the tables, the default pins and the default price overlay. */
  set?: OpeningSetName;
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
  pinsArg?: OpeningDeltaPins,
  defaultsArg?: Uint8Array | string,
  options: VerifyOpeningDeltaOptions = {},
): VerifiedOpeningDelta {
  const set = openingSetOf(options.set);
  const pins = pinsArg ?? OPENING_SET_PINS[set.name];
  const defaultsBytes = defaultsArg ?? OPENING_SET_DEFAULTS_BYTES[set.name];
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
  set.validateRows(rows);
  // The sources file is GENERATED: recompute it from the reviewed tables and refuse any drift.
  const drift = set.sourcesDrift(input.openingsSources);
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
  const overlay = loadOpeningDefaults(defaultsBytes, set.assetIds, set);
  const defaults: SeedImportDefaults = {
    schemaVersion: 1,
    revision: overlay.revision,
    note: overlay.note,
    priceRoundingTry: 50,
    leaves: Object.fromEntries(
      (['kapi', 'pencere', 'perde'] as const)
        .filter((key) => overlay.leaves[key])
        .map((key) => [
          key,
          {
            fixtureType: overlay.leaves[key]!.fixtureType,
            priceTry: overlay.leaves[key]!.priceTry,
          },
        ]),
    ),
    vendors: overlay.vendors,
  };
  need(
    overlay.vendors[0]!.slug === OPENING_DELTA_VENDOR &&
      overlay.vendors[0]!.sources.includes('renoda-fixture'),
    'opening_vendor_invalid',
  );

  // 3. the selection is exactly the 15 models; the records are the 15 models.
  const modelIds = [...set.assetIds];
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
    const expected = Object.hasOwn(set.fixtureSet, record.modelId)
      ? set.fixtureSet[record.modelId]
      : undefined;
    const row = rowByName.get(record.modelId);
    need(!!expected && !!row, 'opening_selection_mismatch');
    if (set.kind === 'textile')
      assertTextileRecordMatchesSet(record, expected as TextileKindSet['fixtureSet'][string]);
    else {
      assertOpeningRecordMatchesSet(record, expected as OpeningKindSet['fixtureSet'][string]);
      // CV2-16g2a: a set may pin the measured outer size and z layout of its own models (g2a: section 8.1); g1a and g3a have no such check.
      const violation = (set as OpeningKindSet).recordCheck?.(record.modelId, record);
      if (violation) throw new Error(violation);
    }
    const identity = planIdentity(record);
    // `familyKey` is the PRODUCT identity key (one per asset: it is the `catalog_source_products` key); the size family that groups
    // the three leaf widths is `g1aFamilyKey(look, finish)` and is written by `apply` from `families` below.
    need(
      record.familyKey === `renoda-fixture:family:${sha256(record.modelId).slice(0, 32)}`,
      'family_key_formula_mismatch',
    );
    need(record.nameTr === set.nameTr(record.modelId), 'opening_name_mismatch');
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
    // The mobile file must carry the glass of the primary (a derivative that lost its pane would render opaque). g1a and g3a: identical names and
    // glass count; g2a (spec rev 2 section 8.6): the panes of a glass material merged into one primitive, `Spacer` dropped.
    need(
      !openingMobileGlassMismatch(
        set.mobileGlass,
        record.primary as { primitiveMaterialNames?: string[]; glassPrimitiveCount?: number },
        record.mobile as { primitiveMaterialNames?: string[]; glassPrimitiveCount?: number },
        set.mobileGlassPerNode === true,
      ),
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
  const families: OpeningDeltaFamily[] = set.families().map((family) => {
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
    selected.map((s) => [s.modelKey, set.descriptionTr(s.record.modelId)]),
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
  need(uploadPlan.length === set.objectCount, 'opening_object_count_mismatch');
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
 * CV2-16g3a: the per-record expectations of a textile set (G3a curtains). A curtain record carries NO opening block (the shared
 * `opening_block_unexpected` rule is the gate's; it is repeated here so the delta fails with the same code before the gate result is compared),
 * is in category `perde`, role `opening` (the pinned role table's role of the leaf), mount `wall`, and its measured outer size agrees with
 * the model bounds and with the reviewed hung width / floor length within the receipt limits.
 */
export function assertTextileRecordMatchesSet(
  record: CatalogRecord,
  expected: TextileKindSet['fixtureSet'][string],
): void {
  need(!record.opening, 'opening_block_unexpected');
  need(!record.originPolicy, 'origin_policy_unexpected');
  need(
    record.categorySlug === expected.category &&
      OPENING_KIND_CATEGORY[expected.kind] === expected.category &&
      record.role === 'opening' &&
      record.mount === 'wall',
    'opening_fixture_mismatch',
  );
  const bounds = record.primary?.bounds;
  const dims = record.dimensions;
  need(!!bounds && !!dims, 'record_incomplete');
  need(
    Math.abs(bounds!.max[0] - bounds!.min[0] - dims!.width) <= OUTER_EQUALS_BOUNDS_M &&
      Math.abs(bounds!.max[1] - bounds!.min[1] - dims!.height) <= OUTER_EQUALS_BOUNDS_M &&
      Math.abs(bounds!.max[2] - bounds!.min[2] - dims!.depth) <= OUTER_EQUALS_BOUNDS_M,
    'opening_outer_not_measured',
  );
  const L = G3A_RECEIPT_LIMITS;
  need(
    Math.abs(dims!.width - expected.width) <= L.widthTolM &&
      dims!.height >= L.heightMinM &&
      dims!.height <= L.heightMaxM &&
      dims!.depth <= L.depthMaxM,
    'textile_dimensions_mismatch',
  );
  // A curtain must never read as glass (no `Glass`-named material), else the web casts no shadow and fills glass.
  need(record.primary!.glassPrimitiveCount === 0, 'textile_glass_name');
}

/**
 * The per-record expectations of `OPENING_FIXTURE_SET`: type from the kind map, category, operation, nominal, glass (by the
 * measured material names), sill, and the outer size equal to the measured model bounds (spec section 2.1: the opening is
 * resized to the product, so a declared size that is not the model's would leave a gap or clip).
 */
export function assertOpeningRecordMatchesSet(
  record: CatalogRecord,
  expected: OpeningFixtureExpectation,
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
  // CV2-16g1b: the sliding columns equal the reviewed expectation (all undefined for the hinged, fixed and tilt-turn sets: g1a and g2a unchanged).
  need(
    block!.slideMode === expected.slideMode &&
      block!.slideDepth === expected.slideDepth &&
      block!.stackHint === expected.stackHint,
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
