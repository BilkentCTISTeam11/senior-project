/**
 * CV2-05f2d (spec `CV2-05f2d-r4-freeze.md`): the pure rules of the revision-4 freeze. The local-only wrapper `apps/worker/src/catalog/freeze-r4.ts` reads
 * the files; every rule that can be wrong lives here and is unit-tested on the synthetic bulk-import scenario.
 *
 *   deriveR4Freeze        run-1b bytes -> `selection-r4-bulk.json` + `selection-r4-families.json` (canonical bytes, two shas) + release summary
 *   assertR4Writable      the gate of `write`: schema self-check and the owner-released shas
 *   diffRun1bRun2         the exact allowed difference between the run-1b and the run-2 dry run (F1)
 *   verifyR4Run2          the run-2 acceptance: `verifyBulkImportInputs` (F2) + selection block + admission equality + the diff
 *
 * Exported through the `@keyif/catalog-manifest/r4-freeze` subpath only (it embeds the seed data through `bulk-import`, like the importer). Nothing here
 * reads a file, the network, a database or storage; pins and reviewed data are injectable so tests use synthetic ones.
 */
import { z } from 'zod';
import { BULK_REVIEWED_PINS, parseSiblingOfSeeded, type BulkReviewedPins } from './a09-additions';
import { CV2_05A7_IDS } from './a09-supplement';
import {
  BULK_IMPORT_PINS,
  embeddedBulkData,
  verifyBulkImportInputs,
  type BulkImportPins,
  type BulkReviewedData,
} from './bulk-import';
import { evaluateGate, DEFAULT_LIMITS } from './gate';
import { byteCompare, indexRegistry, RegistrySchema, sha256, stableJson } from './identity';
import { R3_REPORT_PINS } from './r3-freeze';
import {
  ArtifactSchema,
  HashSchema,
  ManifestSchema,
  SelectionSchema,
  type Selection,
} from './schema';
import { A09_REVIEWED_PINS } from './selection-r3';
import {
  BULK_ANCHOR_RULE_TEXT,
  bulkGateOptions,
  deriveBulkAnchor,
  familiesUniverseRows,
  loadSelectionR4Bulk,
  loadSelectionR4Families,
  MAX_FAMILY_MEMBERS,
  SelectionR4FamiliesSchema,
  type AnchorRow,
  type SelectionR4Families,
} from './selection-r4';
import { parseStrictJson } from './strict-json';

/* ------------------------------------------------------------- constants */

/** Compiled revision strings (never a date or a run's `--revision`), so a rerun is byte-identical. */
export const R4_BULK_REVISION = 'r4-bulk-abo-1';
export const R4_FAMILIES_REVISION = 'r4-bulk-abo-1-families';
/** Fixed run revisions (F1, F9): the diff between the two runs is exactly specifiable. */
export const R4_RUN1B_REVISION = 'a09-bulk-r4-run1b';
export const R4_RUN2_REVISION = 'a09-bulk-r4-run2';
/** The `--root`-relative paths the run-2 script stages the three extra inputs at (spec 10); the source artifacts of run 2 name exactly these. */
export const R4_RUN2_PATHS = Object.freeze({
  bulk: 'control/inputs/selection-r4-bulk.json',
  families: 'control/inputs/selection-r4-families.json',
  dryRunReport: 'control/inputs/run1/report.json',
});

/** Pins the freeze binds the run-1b report to; `R4_FREEZE_PINS` is the real set, tests inject synthetic ones. */
export interface R4FreezePins {
  base: {
    manifestSha256: string;
    completedSha256: string;
    samEquivalentsSha256: string | null;
    /** `null`: the base bundle has no supplement and the report must say so. */
    supplement: {
      manifestSha256: string;
      completedSha256: string;
      replaced: readonly string[];
    } | null;
  };
  /** Raw sha256 of the pinned r3 selection file (`A09_REVIEWED_PINS.selection.sha256`); run 1b used r3. */
  selectionR3Sha256: string;
  /** The frozen K1 list the run names (`A09_REVIEWED_PINS.categoryOverridesSha256`; rejects the superseded merged-r4 list). */
  categoryOverridesSha256: string;
  /** The additions bundle and reviewed side files. */
  bulk: BulkReviewedPins;
  /** sha256 of the additions bundle's `COMPLETED.json` (bundle-v3 `3c4906be...`; `BulkReviewedPins` pins only its manifest). */
  bulkCompletedSha256: string;
}
export const R4_FREEZE_PINS: Readonly<R4FreezePins> = Object.freeze({
  base: Object.freeze({
    manifestSha256: R3_REPORT_PINS.manifestSha256,
    completedSha256: R3_REPORT_PINS.completedSha256,
    samEquivalentsSha256: R3_REPORT_PINS.samEquivalentsSha256,
    supplement: Object.freeze({
      manifestSha256: R3_REPORT_PINS.supplementManifestSha256,
      completedSha256: R3_REPORT_PINS.supplementCompletedSha256,
      replaced: CV2_05A7_IDS,
    }),
  }),
  selectionR3Sha256: A09_REVIEWED_PINS.selection.sha256,
  categoryOverridesSha256: A09_REVIEWED_PINS.categoryOverridesSha256,
  bulk: BULK_REVIEWED_PINS,
  bulkCompletedSha256: '3c4906be504615ff5b878915faa121b14881e084f271cbce5ae5090429a3fde1',
});

/** Expected values of the release packet (spec 6): shown next to the actual ones, never a hard failure. */
export interface R4Expected {
  gate: {
    totalRecords: number;
    admitted: number;
    blocked: number;
    selected: number;
  };
  additions: { records: number; admitted: number; blocked: number };
  r3: { total: number; abo: number; renodaFixture: number; renodaSam3d: number };
  universe: number;
  admittedInUniverse: number;
  stagedInUniverse: number;
  newAnchors: number;
  totalAnchors: number;
  bulkRecords: number;
  nonAnchorMembers: number;
  /** Per category, from the log (`CV2-05f2-server-run.md:426`, bundle-v3; sums to 4,306). */
  newAnchorsPerCategory: Readonly<Record<string, number>>;
}
export const R4_EXPECTED: Readonly<R4Expected> = Object.freeze({
  gate: Object.freeze({ totalRecords: 7584, admitted: 7107, blocked: 477, selected: 267 }),
  additions: Object.freeze({ records: 7299, admitted: 6840, blocked: 459 }),
  r3: Object.freeze({ total: 267, abo: 212, renodaFixture: 27, renodaSam3d: 28 }),
  universe: 7511,
  admittedInUniverse: 7052,
  stagedInUniverse: 459,
  newAnchors: 4306,
  totalAnchors: 4518,
  bulkRecords: 4573,
  nonAnchorMembers: 2534,
  newAnchorsPerCategory: Object.freeze({
    'avize-sarkit': 67,
    'ayakkabilik-portmanto': 19,
    ayna: 68,
    'bahce-mobilyasi': 25,
    'bar-arabasi': 20,
    berjer: 22,
    bitki: 64,
    'calisma-koltugu': 69,
    'calisma-masasi': 113,
    'cocuk-mobilyasi': 9,
    dolap: 46,
    'duvar-aplik': 51,
    'duvar-rafi': 36,
    'duvar-saati': 6,
    gardirop: 22,
    hali: 269,
    kanepe: 387,
    kirlent: 178,
    kitaplik: 58,
    klima: 12,
    koltuk: 386,
    komodin: 58,
    'konsol-dresuar': 82,
    'kutu-sepet': 19,
    lambader: 78,
    'lavabo-dolabi': 6,
    'masa-lambasi': 181,
    'moduler-kanepe': 119,
    plafonyer: 10,
    puf: 219,
    ranza: 1,
    sandalye: 252,
    sehpa: 302,
    sifonyer: 56,
    tablo: 347,
    tabure: 221,
    'tavan-vantilatoru': 13,
    'tv-unitesi': 22,
    vantilator: 3,
    'vazo-obje': 37,
    yatak: 140,
    'yatak-basligi': 156,
    'yazi-tahtasi': 2,
    'yemek-masasi': 55,
  }),
});

/* -------------------------------------------------------------- helpers */

function need(ok: boolean, code: string): void {
  if (!ok) throw new Error(code);
}
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('utf8');
const strict = (bytes: Uint8Array) => parseStrictJson(text(bytes));
const modelKeyOf = (modelId: string) => `abo:model:${modelId}`;
const keyOf = (row: { source: string; modelId: string }) => `${row.source}:${row.modelId}`;
const CODE = /^[a-z][a-z0-9_]{0,79}$/;
const MAX_REASONS = 64;
/** `parse`, mapping any failure to a stable code. */
function parseAs<T>(code: string, run: () => T): T {
  try {
    return run();
  } catch {
    throw new Error(code);
  }
}

/* ------------------------------------------------------ report identity */

const SupplementShape = z
  .object({
    manifestSha256: z.string(),
    completedSha256: z.string(),
    replaced: z.array(z.string()),
  })
  .passthrough();
/** The slice of the dry-run `report.json` the identity check reads. */
export const R4ReportShape = z
  .object({
    gate: z
      .object({
        categoryRolesSha256: HashSchema,
        seedAdmissible: z.boolean(),
        sourceArtifacts: z.array(ArtifactSchema),
        records: z.array(
          z
            .object({ id: z.string(), admitted: z.boolean(), reasons: z.array(z.string()) })
            .passthrough(),
        ),
      })
      .passthrough(),
    adapter: z
      .object({
        manifestSha256: HashSchema,
        completedSha256: HashSchema,
        samEquivalentsSha256: HashSchema.nullable(),
        selection: z.object({ sha256: HashSchema }).passthrough(),
        supplement: SupplementShape.nullable().optional(),
        unrecognisedReasons: z.record(z.string(), z.unknown()),
        categoryOverrides: z.object({ sha256: HashSchema }).passthrough().nullable().optional(),
        bulkCategoryOverrides: z.object({ sha256: HashSchema }).passthrough().optional(),
        bulk: z
          .object({
            policySha256: HashSchema,
            candidatesSha256: HashSchema,
            siblingOfSeededSha256: HashSchema,
            manifestSha256: HashSchema,
            completedSha256: HashSchema,
            familiesSha256: HashSchema.optional(),
            publicNameOverridesSha256: HashSchema.optional(),
            numericGateOnly: z.object({ records: z.number().int() }).passthrough(),
            gateIds: z.array(z.string()),
          })
          .passthrough()
          .optional(),
      })
      .passthrough(),
    selectionR4: z.unknown().optional(),
  })
  .passthrough();
export type R4Report = z.infer<typeof R4ReportShape>;

/**
 * Mirror of `verifyR3ReportIdentity`: the run-1b report was made from exactly the pinned inputs (F3: the base bundle too). Throws
 * `r4_report_<field>_mismatch`; returns the names of the checks that passed (shown in the release packet).
 */
export function verifyR4ReportIdentity(
  report: Pick<R4Report, 'adapter' | 'selectionR4'>,
  pins: R4FreezePins = R4_FREEZE_PINS,
): string[] {
  const passed: string[] = [];
  const check = (field: string, ok: boolean) => {
    if (!ok) throw new Error(`r4_report_${field}_mismatch`);
    passed.push(field);
  };
  const a = report.adapter;
  const b = pins.bulk;
  const bulk = a.bulk;
  if (bulk === undefined) throw new Error('r4_report_bulk_missing');
  // Base bundle.
  check('manifest', a.manifestSha256 === pins.base.manifestSha256);
  check('completed', a.completedSha256 === pins.base.completedSha256);
  check('equivalents', a.samEquivalentsSha256 === pins.base.samEquivalentsSha256);
  const supplement = pins.base.supplement;
  if (supplement === null) check('supplement', !a.supplement);
  else {
    check('supplement_manifest', a.supplement?.manifestSha256 === supplement.manifestSha256);
    check('supplement_completed', a.supplement?.completedSha256 === supplement.completedSha256);
    const replaced = [...(a.supplement?.replaced ?? [])].sort(byteCompare);
    const expected = [...supplement.replaced].sort(byteCompare);
    check(
      'supplement_replaced',
      replaced.length === expected.length && replaced.every((id, i) => id === expected[i]),
    );
  }
  // Additions bundle.
  check(
    'bulk_manifest',
    !!b.additionsManifestSha256 && bulk!.manifestSha256 === b.additionsManifestSha256,
  );
  check('bulk_completed', bulk.completedSha256 === pins.bulkCompletedSha256);
  check('bulk_policy', !!b.policySha256 && bulk!.policySha256 === b.policySha256);
  check('bulk_candidates', !!b.candidatesSha256 && bulk!.candidatesSha256 === b.candidatesSha256);
  check(
    'bulk_sibling',
    !!b.siblingOfSeededSha256 && bulk!.siblingOfSeededSha256 === b.siblingOfSeededSha256,
  );
  check('bulk_families', !!b.familiesSha256 && bulk!.familiesSha256 === b.familiesSha256);
  check(
    'bulk_public_names',
    !!b.publicNameOverridesSha256 &&
      bulk!.publicNameOverridesSha256 === b.publicNameOverridesSha256,
  );
  check(
    'bulk_count',
    b.candidateCount !== null && bulk!.numericGateOnly.records === b.candidateCount,
  );
  // Reviewed lists.
  check(
    'bulk_category_overrides',
    !!b.categoryOverridesBulkSha256 &&
      a.bulkCategoryOverrides?.sha256 === b.categoryOverridesBulkSha256,
  );
  check('category_overrides', a.categoryOverrides?.sha256 === pins.categoryOverridesSha256);
  // Selection and run kind: run 1b used r3 and carries no `selectionR4` block.
  check('selection', a.selection.sha256 === pins.selectionR3Sha256);
  check('unrecognised_reasons', Object.keys(a.unrecognisedReasons).length === 0);
  check('run_kind', report.selectionR4 === undefined);
  return passed;
}

/* --------------------------------------------------- families derivation */

/** A model of the families universe as the freeze sees it: the anchor-rule facts, the gate reasons and the category. */
export interface R4Row extends AnchorRow {
  reasons: readonly string[];
  category: string;
}
export interface R4Derivation {
  families: SelectionR4Families['families'];
  staged: SelectionR4Families['staged'];
  /** `modelId` of every new anchor (not in r3), sorted. */
  newAnchors: string[];
  /** Families of the universe with no admitted member: their rows are all staged. */
  withoutAdmitted: Array<{ productKey: string; models: string[]; category: string }>;
}

/**
 * Spec 3, per family: members = admitted rows; no admitted row: no entry, every row staged; an r3 model keeps its family (more than one is
 * `r4_family_multiple_seeded`; an r3 model that is not admitted is `r4_seed_not_admitted`, and one missing from the universe `r4_seed_missing`);
 * otherwise `deriveBulkAnchor` over the admitted rows that are not siblings of a seeded family (none: `r4_sibling_without_seeded_family`);
 * more than 40 members is `r4_family_too_large`. The rule is never reimplemented: `compareAnchorRows` decides.
 */
export function deriveR4Families(
  rows: readonly R4Row[],
  ctx: { r3Abo: ReadonlySet<string>; siblings: ReadonlySet<string> },
): R4Derivation {
  const seen = new Set<string>();
  for (const row of rows) {
    need(!seen.has(row.modelId), 'r4_duplicate_model_row');
    seen.add(row.modelId);
  }
  const byModel = new Map(rows.map((row) => [row.modelId, row] as const));
  for (const id of ctx.r3Abo) {
    const row = byModel.get(id);
    need(row !== undefined, 'r4_seed_missing');
    need(row!.admitted, 'r4_seed_not_admitted');
  }
  const byFamily = new Map<string, R4Row[]>();
  for (const row of rows) {
    const list = byFamily.get(row.productKey);
    if (list) list.push(row);
    else byFamily.set(row.productKey, [row]);
  }
  const families: R4Derivation['families'] = [];
  const staged: R4Derivation['staged'] = [];
  const newAnchors: string[] = [];
  const withoutAdmitted: R4Derivation['withoutAdmitted'] = [];
  for (const productKey of [...byFamily.keys()].sort(byteCompare)) {
    const all = byFamily.get(productKey)!;
    for (const row of all)
      if (!row.admitted)
        staged.push({ modelKey: modelKeyOf(row.modelId), reasons: [...row.reasons] });
    const admitted = all.filter((row) => row.admitted);
    if (admitted.length === 0) {
      const ids = all.map((row) => row.modelId).sort(byteCompare);
      withoutAdmitted.push({ productKey, models: ids, category: byModel.get(ids[0]!)!.category });
      continue;
    }
    const seeded = admitted.filter((row) => ctx.r3Abo.has(row.modelId));
    need(seeded.length <= 1, 'r4_family_multiple_seeded');
    let anchor: AnchorRow;
    if (seeded.length === 1) anchor = seeded[0]!;
    else {
      const candidates = admitted.filter((row) => !ctx.siblings.has(row.modelId));
      need(candidates.length > 0, 'r4_sibling_without_seeded_family');
      anchor = deriveBulkAnchor(candidates)!;
      // The loader re-derives a non-seeded family's anchor over ALL its admitted members: a sibling that outranks the best non-sibling would
      // make the file fail there, so the freeze stops (owner question 2 of the spec; fail closed, the loader is not changed).
      need(deriveBulkAnchor(admitted)!.modelId === anchor.modelId, 'r4_sibling_outranks_anchor');
      newAnchors.push(anchor.modelId);
    }
    const members = admitted.map((row) => modelKeyOf(row.modelId)).sort(byteCompare);
    need(members.length <= MAX_FAMILY_MEMBERS, 'r4_family_too_large');
    families.push({ productKey, anchor: modelKeyOf(anchor.modelId), members });
  }
  staged.sort((a, b) => byteCompare(a.modelKey, b.modelKey));
  return { families, staged, newAnchors: newAnchors.sort(byteCompare), withoutAdmitted };
}

/**
 * Spec 3 "exact coverage", computed independently of the loader from the universe: members = admitted exactly once, staged = blocked exactly once,
 * disjoint, every member in its family's key, one family per distinct key of the admitted rows, anchors = r3 + new anchors = the bulk file's ABO
 * records, no anchor is a sibling, the bulk file is r3 plus the new anchors. `loadSelectionR4Families` re-checks the same as the final gate.
 */
export function checkR4Coverage(
  rows: readonly R4Row[],
  derivation: R4Derivation,
  bulk: Selection,
  r3: Selection,
  siblings: ReadonlySet<string>,
): void {
  const ids = new Set(rows.map((r) => r.modelId));
  need(ids.size === rows.length, 'r4_duplicate_model_row');
  const admitted = rows.filter((r) => r.admitted);
  const blocked = rows.filter((r) => !r.admitted);
  need(admitted.length + blocked.length === rows.length, 'r4_invariant_universe');
  const memberOf = new Map<string, string>();
  for (const family of derivation.families)
    for (const member of family.members) {
      need(!memberOf.has(member), 'r4_coverage_model_twice');
      memberOf.set(member, family.productKey);
    }
  need(memberOf.size === admitted.length, 'r4_coverage_members');
  for (const row of admitted)
    need(memberOf.get(modelKeyOf(row.modelId)) === row.productKey, 'r4_coverage_members');
  const stagedKeys = new Set<string>();
  for (const entry of derivation.staged) {
    need(!stagedKeys.has(entry.modelKey), 'r4_coverage_model_twice');
    need(!memberOf.has(entry.modelKey), 'r4_coverage_member_and_staged');
    stagedKeys.add(entry.modelKey);
  }
  need(
    stagedKeys.size === blocked.length &&
      blocked.every((r) => stagedKeys.has(modelKeyOf(r.modelId))),
    'r4_coverage_staged',
  );
  const keys = new Set(admitted.map((r) => r.productKey));
  need(
    derivation.families.length === keys.size &&
      derivation.families.every((f) => keys.has(f.productKey)),
    'r4_coverage_families',
  );
  const r3Abo = r3.records.filter((r) => r.source === 'abo').map((r) => r.modelId);
  const anchorIds = new Set([...r3Abo, ...derivation.newAnchors]);
  const bulkAbo = bulk.records.filter((r) => r.source === 'abo').map((r) => r.modelId);
  need(
    anchorIds.size === r3Abo.length + derivation.newAnchors.length &&
      bulkAbo.length === anchorIds.size &&
      bulkAbo.every((id) => anchorIds.has(id)) &&
      derivation.families.every((f) => anchorIds.has(f.anchor.slice('abo:model:'.length))) &&
      derivation.families.length === anchorIds.size,
    'r4_coverage_anchors',
  );
  need(
    derivation.newAnchors.every((id) => !siblings.has(id)),
    'r4_coverage_anchor_sibling',
  );
  const bulkKeys = new Set(bulk.records.map(keyOf));
  need(
    bulk.records.length === r3.records.length + derivation.newAnchors.length &&
      r3.records.every((r) => bulkKeys.has(keyOf(r))),
    'r4_coverage_bulk_records',
  );
}

/* --------------------------------------------------------------- derive */

/** The four byte strings a freeze starts from (all from the run-1b directory; the wrapper checks the transport shas). */
export interface R4FreezeInput {
  report: Uint8Array;
  manifests: Uint8Array;
  registry: Uint8Array;
  siblingOfSeeded: Uint8Array;
  /** Optional assertion: must equal the path derived from the report (F4). */
  r3CitePath?: string;
}
type Counted = { actual: number; expected: number; equal: boolean };
const counted = (actual: number, expected: number): Counted => ({
  actual,
  expected,
  equal: actual === expected,
});
const tally = (values: Iterable<string>): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const v of values) out[v] = (out[v] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => byteCompare(a, b)));
};

export interface R4Summary {
  schemaVersion: 1;
  identity: {
    reportSha256: string;
    manifestsSha256: string;
    registrySha256: string;
    siblingOfSeededSha256: string;
    candidatesSha256: string;
    familiesSha256: string;
    r3Path: string;
    checks: string[];
  };
  files: {
    bulkSha256: string;
    bulkCanonicalSha256: string;
    familiesSha256: string;
    familiesCanonicalSha256: string;
  };
  counts: {
    gateTotalRecords: Counted;
    gateAdmitted: Counted;
    gateBlocked: Counted;
    gateSelected: Counted;
    seedAdmissible: boolean;
    seedBlockers: number;
    additionsRecords: Counted;
    additionsAdmitted: Counted;
    additionsBlocked: Counted;
    r3Records: Counted;
    r3Abo: Counted;
    r3RenodaFixture: Counted;
    r3RenodaSam3d: Counted;
    universe: Counted;
    admittedInUniverse: Counted;
    stagedInUniverse: Counted;
    newAnchors: Counted;
    totalAnchors: Counted;
    bulkRecords: Counted;
    nonAnchorMembers: Counted;
    familiesInUniverse: number;
    familiesWithAdmittedMember: number;
  };
  newAnchorsPerCategory: Record<string, Counted>;
  nonAnchorMembersPerCategory: Record<string, number>;
  stagedPerReason: Record<string, number>;
  stagedPerCategory: Record<string, number>;
  familiesWithoutAdmitted: { count: number; perCategory: Record<string, number> };
  frontFlaggedNewAnchors: { count: number; modelIds: string[] };
  familySize: {
    histogram: Record<string, number>;
    max: number;
    largest: Array<{ productKey: string; members: number }>;
  };
  /** Reason codes failing the families `Code` regex and models with more than 64 reasons: reported, not aborting (`write` fails on them). */
  schemaViolations: { badCodes: string[]; tooManyReasons: string[] };
}
export interface R4FreezeResult {
  bulkBytes: Buffer;
  familiesBytes: Buffer;
  /** Raw-byte shas: the pins. */
  bulkSha256: string;
  familiesSha256: string;
  /** `sha256(stableJson(JSON.parse(bytes)))`: what `gate.selectionSha256` and `selectionR4.bulkSha256` hold. */
  bulkCanonicalSha256: string;
  familiesCanonicalSha256: string;
  r3Path: string;
  derivation: R4Derivation;
  /** False when the schema self-check was skipped because `summary.schemaViolations` is not empty (print still reports; `assertR4Writable` throws). */
  selfChecked: boolean;
  summary: R4Summary;
}

const canonicalSha = (bytes: Uint8Array) => sha256(stableJson(strict(bytes)));
/** The two files are pinned by raw bytes and hashed canonically by the gate and the report: both must be the same (`r4_file_not_canonical`). */
export function assertCanonicalBytes(bytes: Uint8Array): void {
  need(sha256(bytes) === canonicalSha(bytes), 'r4_file_not_canonical');
}
/** Staged reason codes that fail the families `Code` regex, and staged models with more than 64 reasons (spec 6: reported by `print`, fatal for `write`). */
export function r4SchemaViolations(staged: SelectionR4Families['staged']) {
  const badCodes = new Set<string>();
  const tooManyReasons: string[] = [];
  for (const entry of staged) {
    for (const code of entry.reasons) if (!CODE.test(code)) badCodes.add(code);
    if (entry.reasons.length > MAX_REASONS) tooManyReasons.push(entry.modelKey);
  }
  return {
    badCodes: [...badCodes].sort(byteCompare),
    tooManyReasons: tooManyReasons.sort(byteCompare),
  };
}

/**
 * Spec 5: proves the run-1b report belongs to the pinned inputs, binds `manifests.json` and `registry.json` to it (gate recompute, registry
 * artifact and families), derives both files with the pinned anchor rule, checks the exact coverage, asserts canonical bytes (raw sha = canonical sha)
 * and re-checks both files with the real loaders. Hard failures are pins and invariants only; the expected figures are reported next to the actual ones.
 */
export function deriveR4Freeze(
  input: R4FreezeInput,
  pins: R4FreezePins = R4_FREEZE_PINS,
  data: BulkReviewedData = embeddedBulkData(),
  expected: R4Expected = R4_EXPECTED,
): R4FreezeResult {
  const report = parseAs('r4_report_invalid', () => R4ReportShape.parse(strict(input.report)));
  const checks = verifyR4ReportIdentity(report, pins);
  const bulkInfo = report.adapter.bulk!;
  const siblingModelIds = new Set(
    parseSiblingOfSeeded(input.siblingOfSeeded, pins.bulk.siblingOfSeededSha256!),
  );
  const dryRunReportSha256 = sha256(input.report);

  // The reviewed r3 data is the file run 1b used (the pin, the bytes the data carries and the report's selection digest agree).
  need(
    data.r3FileSha256 === pins.selectionR3Sha256 &&
      sha256(stableJson(data.r3)) === pins.selectionR3Sha256,
    'r4_r3_pin_mismatch',
  );
  const r3 = SelectionSchema.parse(data.r3);

  // Manifests and registry belong to the report.
  const manifests = parseAs('r4_manifests_invalid', () =>
    z.array(ManifestSchema).parse(strict(input.manifests)),
  );
  const registry = parseAs('r4_registry_invalid', () =>
    RegistrySchema.parse(strict(input.registry)),
  );
  need(registry.artifact.sha256 === pins.bulk.familiesSha256, 'r4_registry_artifact_mismatch');
  const index = indexRegistry(registry);
  for (const record of manifests.flatMap((m) => m.records))
    if (record.source === 'abo')
      need(index.get(`abo:${record.modelId}`) === record.familyKey, 'r4_registry_family_mismatch');
  need(
    data.leaves.length === Object.keys(data.roles).length &&
      data.leaves.every((slug) => Object.hasOwn(data.roles, slug)),
    'category_role_keys_mismatch',
  );
  need(report.gate.categoryRolesSha256 === sha256(stableJson(data.roles)), 'r4_roles_mismatch');
  let gate: ReturnType<typeof evaluateGate>;
  try {
    gate = evaluateGate(
      manifests,
      r3,
      DEFAULT_LIMITS,
      data.roles,
      data.leaves,
      report.adapter.manifestSha256,
      bulkGateOptions(bulkInfo),
    );
  } catch {
    throw new Error('r4_gate_recompute_mismatch');
  }
  need(stableJson(gate) === stableJson(report.gate), 'r4_gate_recompute_mismatch');
  need(gate.seedAdmissible, 'r4_seed_not_admissible');

  // F4: the r3 cite path is the one the run loaded the r3 file from.
  const cites = gate.sourceArtifacts.filter(
    (a) => a.kind === 'selection' && a.sha256 === pins.selectionR3Sha256,
  );
  need(cites.length === 1, 'r4_r3_cite_path_mismatch');
  const r3Path = cites[0]!.path;
  need(input.r3CitePath === undefined || input.r3CitePath === r3Path, 'r4_r3_cite_path_mismatch');

  // Spec 5 derivation block.
  need(
    bulkInfo.candidatesSha256 === pins.bulk.candidatesSha256,
    'r4_report_bulk_candidates_mismatch',
  );
  need(
    bulkInfo.familiesSha256 === pins.bulk.familiesSha256 &&
      bulkInfo.familiesSha256 === registry.artifact.sha256,
    'r4_report_bulk_families_mismatch',
  );

  // The universe and the derivation.
  const category = new Map(
    manifests.flatMap((m) => m.records).map((r) => [r.modelId, r.categorySlug] as const),
  );
  const gateRows = new Map(gate.records.map((r) => [r.id, r] as const));
  const universe: R4Row[] = familiesUniverseRows(manifests, gate, bulkInfo.gateIds, r3).map(
    (row) => ({
      ...row,
      reasons: gateRows.get(`abo:${row.modelId}`)?.reasons ?? [],
      category: category.get(row.modelId) ?? '',
    }),
  );
  const r3Abo = new Set(r3.records.filter((r) => r.source === 'abo').map((r) => r.modelId));
  const derivation = deriveR4Families(universe, { r3Abo, siblings: siblingModelIds });

  const bulkFile: Selection = {
    schemaVersion: 1,
    revision: R4_BULK_REVISION,
    sourceArtifacts: [{ kind: 'selection', path: r3Path, sha256: pins.selectionR3Sha256 }],
    records: [
      ...r3.records.map((r) => ({ source: r.source, modelId: r.modelId })),
      ...derivation.newAnchors.map((modelId) => ({ source: 'abo' as const, modelId })),
    ].sort((a, b) => byteCompare(keyOf(a), keyOf(b))),
  };
  const familiesFile: SelectionR4Families = {
    schemaVersion: 1,
    revision: R4_FAMILIES_REVISION,
    rule: { text: BULK_ANCHOR_RULE_TEXT },
    derivation: {
      dryRunReportSha256,
      candidatesSha256: bulkInfo.candidatesSha256,
      familiesSha256: bulkInfo.familiesSha256!,
    },
    families: derivation.families,
    staged: derivation.staged,
  };
  checkR4Coverage(universe, derivation, bulkFile, r3, siblingModelIds);

  const bulkBytes = Buffer.from(stableJson(bulkFile));
  const familiesBytes = Buffer.from(stableJson(familiesFile));
  const bulkSha256 = sha256(bulkBytes);
  const familiesSha256 = sha256(familiesBytes);
  const bulkCanonicalSha256 = canonicalSha(bulkBytes);
  const familiesCanonicalSha256 = canonicalSha(familiesBytes);
  assertCanonicalBytes(bulkBytes);
  assertCanonicalBytes(familiesBytes);

  const summary = buildSummary({
    input,
    checks,
    gate,
    bulkInfo,
    universe,
    derivation,
    bulkFile,
    r3,
    r3Path,
    pins,
    expected,
    files: { bulkSha256, bulkCanonicalSha256, familiesSha256, familiesCanonicalSha256 },
    dryRunReportSha256,
    category,
  });
  // Final gate: the real loaders (skipped, and reported, only while the families file would not be schema-valid).
  const violations = summary.schemaViolations;
  const selfChecked = violations.badCodes.length === 0 && violations.tooManyReasons.length === 0;
  if (selfChecked)
    selfCheck(bulkBytes, familiesBytes, bulkSha256, familiesSha256, r3, data, siblingModelIds, {
      candidatesSha256: bulkInfo.candidatesSha256,
      dryRunReportSha256,
      familiesSha256: pins.bulk.familiesSha256!,
      reportFamiliesSha256: bulkInfo.familiesSha256,
      rows: universe,
    });
  return {
    bulkBytes,
    familiesBytes,
    bulkSha256,
    familiesSha256,
    bulkCanonicalSha256,
    familiesCanonicalSha256,
    r3Path,
    derivation,
    selfChecked,
    summary,
  };
}

function selfCheck(
  bulkBytes: Uint8Array,
  familiesBytes: Uint8Array,
  bulkSha256: string,
  familiesSha256: string,
  r3: Selection,
  data: BulkReviewedData,
  siblingModelIds: ReadonlySet<string>,
  ctx: {
    candidatesSha256: string;
    dryRunReportSha256: string;
    familiesSha256: string;
    reportFamiliesSha256: string | undefined;
    rows: readonly AnchorRow[];
  },
): void {
  const bulk = loadSelectionR4Bulk(bulkBytes, bulkSha256, r3, data.r3FileSha256, siblingModelIds);
  loadSelectionR4Families(familiesBytes, familiesSha256, { bulk, r3, siblingModelIds, ...ctx });
}

/**
 * `write` gate: every check holds (the schema self-check runs now if `print` had to skip it, so a regex or 64-reason finding fails here with the
 * loader's code) and the two shas equal the owner-released ones from the packet (F6, `r4_expected_sha_mismatch`).
 */
export function assertR4Writable(
  result: R4FreezeResult,
  expectBulkSha256: string,
  expectFamiliesSha256: string,
): void {
  need(
    HashSchema.safeParse(expectBulkSha256).success &&
      HashSchema.safeParse(expectFamiliesSha256).success,
    'r4_expected_sha_mismatch',
  );
  need(
    result.selfChecked &&
      result.summary.schemaViolations.badCodes.length === 0 &&
      result.summary.schemaViolations.tooManyReasons.length === 0,
    'selection_r4_families_invalid',
  );
  need(
    result.bulkSha256 === expectBulkSha256 && result.familiesSha256 === expectFamiliesSha256,
    'r4_expected_sha_mismatch',
  );
}

/* -------------------------------------------------------------- summary */

function buildSummary(c: {
  input: R4FreezeInput;
  checks: string[];
  gate: ReturnType<typeof evaluateGate>;
  bulkInfo: NonNullable<R4Report['adapter']['bulk']>;
  universe: readonly R4Row[];
  derivation: R4Derivation;
  bulkFile: Selection;
  r3: Selection;
  r3Path: string;
  pins: R4FreezePins;
  expected: R4Expected;
  files: R4Summary['files'];
  dryRunReportSha256: string;
  category: ReadonlyMap<string, string>;
}): R4Summary {
  const { gate, derivation, universe, expected: e } = c;
  const additions = new Set(c.bulkInfo.gateIds);
  const gateAdmitted = new Map(gate.records.map((r) => [r.id, r.admitted] as const));
  const additionsAdmitted = c.bulkInfo.gateIds.filter((id) => gateAdmitted.get(id) === true).length;
  const r3Counts = { abo: 0, 'renoda-fixture': 0, 'renoda-sam3d': 0 };
  for (const r of c.r3.records) r3Counts[r.source]++;
  const admittedRows = universe.filter((r) => r.admitted);
  const r3Abo = new Set(c.r3.records.filter((r) => r.source === 'abo').map((r) => r.modelId));
  const newAnchors = new Set(derivation.newAnchors);
  const anchorIds = new Set([...r3Abo, ...newAnchors]);
  const nonAnchor = admittedRows.filter((r) => !anchorIds.has(r.modelId));
  const rowOf = new Map(universe.map((r) => [r.modelId, r] as const));
  const catOf = (id: string) => c.category.get(id) ?? '';
  const newPerCategory = tally(derivation.newAnchors.map(catOf));
  const perCategory: Record<string, Counted> = {};
  for (const slug of [
    ...new Set([...Object.keys(newPerCategory), ...Object.keys(e.newAnchorsPerCategory)]),
  ].sort(byteCompare))
    perCategory[slug] = counted(newPerCategory[slug] ?? 0, e.newAnchorsPerCategory[slug] ?? 0);

  // Hard arithmetic invariants (spec 6): |U| = |A| + |S|; anchors = r3 ABO + new; bulk records = r3 + new.
  need(derivation.staged.length === universe.length - admittedRows.length, 'r4_invariant_staged');
  need(anchorIds.size === derivation.families.length, 'r4_invariant_anchors');
  need(
    c.bulkFile.records.length === c.r3.records.length + derivation.newAnchors.length,
    'r4_invariant_bulk_records',
  );

  const stagedReasons: string[] = [];
  const stagedCategories: string[] = [];
  for (const entry of derivation.staged) {
    stagedCategories.push(catOf(entry.modelKey.slice('abo:model:'.length)));
    stagedReasons.push(...new Set(entry.reasons));
  }
  const sizes = derivation.families.map((f) => f.members.length);
  const largest = [...derivation.families]
    .sort((a, b) => b.members.length - a.members.length || byteCompare(a.productKey, b.productKey))
    .slice(0, 12)
    .map((f) => ({ productKey: f.productKey, members: f.members.length }));
  const flagged = derivation.newAnchors.filter((id) => rowOf.get(id)?.frontFlagged);
  const familiesInUniverse = new Set(universe.map((r) => r.productKey)).size;
  return {
    schemaVersion: 1,
    identity: {
      reportSha256: c.dryRunReportSha256,
      manifestsSha256: sha256(c.input.manifests),
      registrySha256: sha256(c.input.registry),
      siblingOfSeededSha256: sha256(c.input.siblingOfSeeded),
      candidatesSha256: c.bulkInfo.candidatesSha256,
      familiesSha256: c.bulkInfo.familiesSha256!,
      r3Path: c.r3Path,
      checks: c.checks,
    },
    files: c.files,
    counts: {
      gateTotalRecords: counted(gate.totalRecords, e.gate.totalRecords),
      gateAdmitted: counted(gate.admitted, e.gate.admitted),
      gateBlocked: counted(gate.blocked, e.gate.blocked),
      gateSelected: counted(gate.selectedCount, e.gate.selected),
      seedAdmissible: gate.seedAdmissible,
      seedBlockers: gate.seedBlockers.length,
      additionsRecords: counted(additions.size, e.additions.records),
      additionsAdmitted: counted(additionsAdmitted, e.additions.admitted),
      additionsBlocked: counted(additions.size - additionsAdmitted, e.additions.blocked),
      r3Records: counted(c.r3.records.length, e.r3.total),
      r3Abo: counted(r3Counts.abo, e.r3.abo),
      r3RenodaFixture: counted(r3Counts['renoda-fixture'], e.r3.renodaFixture),
      r3RenodaSam3d: counted(r3Counts['renoda-sam3d'], e.r3.renodaSam3d),
      universe: counted(universe.length, e.universe),
      admittedInUniverse: counted(admittedRows.length, e.admittedInUniverse),
      stagedInUniverse: counted(derivation.staged.length, e.stagedInUniverse),
      newAnchors: counted(derivation.newAnchors.length, e.newAnchors),
      totalAnchors: counted(anchorIds.size, e.totalAnchors),
      bulkRecords: counted(c.bulkFile.records.length, e.bulkRecords),
      nonAnchorMembers: counted(nonAnchor.length, e.nonAnchorMembers),
      familiesInUniverse,
      familiesWithAdmittedMember: derivation.families.length,
    },
    newAnchorsPerCategory: perCategory,
    nonAnchorMembersPerCategory: tally(nonAnchor.map((r) => r.category)),
    stagedPerReason: tally(stagedReasons),
    stagedPerCategory: tally(stagedCategories),
    familiesWithoutAdmitted: {
      count: derivation.withoutAdmitted.length,
      perCategory: tally(derivation.withoutAdmitted.map((f) => f.category)),
    },
    frontFlaggedNewAnchors: { count: flagged.length, modelIds: flagged },
    familySize: {
      histogram: tally(sizes.map(String)),
      max: sizes.reduce((m, n) => Math.max(m, n), 0),
      largest,
    },
    schemaViolations: r4SchemaViolations(derivation.staged),
  };
}

/* ----------------------------------------------------- run 1b / run 2 diff */

/** The bytes of one dry-run directory. */
export interface R4RunBytes {
  manifests: Uint8Array;
  registry: Uint8Array;
  report: Uint8Array;
}
/** One run parsed once (the freeze tool holds at most the two runs, never a third copy). */
export interface R4ParsedRun {
  manifests: unknown;
  registry: unknown;
  report: unknown;
}
const parseRun = (run: R4RunBytes): R4ParsedRun => ({
  manifests: strict(run.manifests),
  registry: strict(run.registry),
  report: strict(run.report),
});
export interface R4DiffContext {
  /** The canonical leaves of the role table (`data.leaves`): `equivalents` is recomputed with them. */
  leaves: readonly string[];
  /** `modelId` of every new anchor (the ABO records of the bulk file that r3 does not hold). */
  newAnchors: readonly string[];
  /** The three artifacts run 2 added to its source artifacts; `path` is checked when given. */
  extra: {
    bulk: { sha256: string; path?: string };
    families: { sha256: string; path?: string };
    dryRunReport: { sha256: string; path?: string };
  };
  revisions?: { run1: string; run2: string };
}
export interface R4RunDiff {
  newAnchors: number;
  manifestRecords: number;
  gateRecords: number;
  reportRecords: number;
  equivalentsGrown: number;
}
type Json = Record<string, unknown>;
const asObject = (value: unknown, code: string): Json => {
  need(!!value && typeof value === 'object' && !Array.isArray(value), code);
  return value as Json;
};
const asArray = (value: unknown, code: string): unknown[] => {
  need(Array.isArray(value), code);
  return value as unknown[];
};
const same = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);
const without = (value: Json, ...keys: string[]): Json => {
  const copy = { ...value };
  for (const k of keys) delete copy[k];
  return copy;
};
const SELECTION_DIFFERENCE = { code: 'selection_difference', aSelected: false, bSelected: true };
/** `information` of a new anchor in run 2 minus the one added `selection_difference` entry (exactly one); `undefined` when nothing is left. */
function withoutSelectionDifference(information: unknown, code: string): unknown[] {
  const list = information === undefined ? [] : asArray(information, code);
  const at = list.findIndex((i) => same(i, SELECTION_DIFFERENCE));
  need(at >= 0, code);
  const rest = list.filter((_, i) => i !== at);
  need(!rest.some((i) => same(i, SELECTION_DIFFERENCE)), code);
  return rest;
}

/** Source artifacts of run 2 = run 1b's plus exactly the three r4 inputs, sorted by path. */
function diffSourceArtifacts(run1: unknown, run2: unknown, ctx: R4DiffContext): void {
  const code = 'r4_diff_source_artifacts';
  const a1 = asArray(run1, code).map((x) => asObject(x, code));
  const a2 = asArray(run2, code).map((x) => asObject(x, code));
  need(a2.length === a1.length + 3, code);
  need(
    a2.every((a, i) => i === 0 || byteCompare(String(a2[i - 1]!.path), String(a.path)) < 0),
    code,
  );
  const old = new Set(a1.map((a) => stableJson(a)));
  const added = a2.filter((a) => !old.has(stableJson(a)));
  need(added.length === 3 && a1.every((a) => a2.some((b) => same(a, b))), code);
  const expect = [
    { ...ctx.extra.bulk, kind: 'selection' },
    { ...ctx.extra.families, kind: 'selection' },
    { ...ctx.extra.dryRunReport, kind: 'source_list' },
  ];
  for (const want of expect) {
    const found = added.filter((a) => a.sha256 === want.sha256);
    need(
      found.length === 1 &&
        found[0]!.kind === want.kind &&
        (want.path === undefined || found[0]!.path === want.path),
      code,
    );
  }
}

/**
 * Spec 10.4 (F1): run 2 differs from run 1b by exactly the r4 selection and nothing else. Manifests: the revision, three extra source artifacts, and per
 * new anchor `selectedSeed` false to true plus one `selection_difference` information entry. Gate: the same three artifacts, `selectedCount`,
 * `selectionSha256`, and per new anchor `selected` and that information entry. Adapter report: the `selection` block and the same two row fields (plus
 * new-anchor ids in the `equivalents` of gross-deviant rows, which the adapter recomputes from the selection). Registry: the revision. Anything else throws
 * an `r4_diff_*` code.
 */
export function diffRun1bRun2(run1: R4RunBytes, run2: R4RunBytes, ctx: R4DiffContext): R4RunDiff {
  return diffParsed(parseRun(run1), parseRun(run2), ctx);
}
/** `diffRun1bRun2` on runs parsed once (the same code, no further parse). */
export function diffParsed(run1: R4ParsedRun, run2: R4ParsedRun, ctx: R4DiffContext): R4RunDiff {
  const revisions = ctx.revisions ?? { run1: R4_RUN1B_REVISION, run2: R4_RUN2_REVISION };
  const anchors = new Set(ctx.newAnchors);
  need(anchors.size === ctx.newAnchors.length, 'r4_diff_anchor_missing');
  const anchorGateIds = new Set(ctx.newAnchors.map((id) => `abo:${id}`));
  const seenAnchors = new Set<string>();

  // Manifests.
  const m1 = asArray(run1.manifests, 'r4_diff_manifest');
  const m2 = asArray(run2.manifests, 'r4_diff_manifest');
  need(m1.length === m2.length, 'r4_diff_manifest');
  let manifestRecords = 0;
  for (let i = 0; i < m1.length; i++) {
    const a = asObject(m1[i], 'r4_diff_manifest');
    const b = asObject(m2[i], 'r4_diff_manifest');
    need(a.revision === revisions.run1 && b.revision === revisions.run2, 'r4_diff_revision');
    need(
      same(
        without(a, 'revision', 'sourceArtifacts', 'records'),
        without(b, 'revision', 'sourceArtifacts', 'records'),
      ),
      'r4_diff_manifest',
    );
    diffSourceArtifacts(a.sourceArtifacts, b.sourceArtifacts, ctx);
    const ra = asArray(a.records, 'r4_diff_manifest');
    const rb = asArray(b.records, 'r4_diff_manifest');
    need(ra.length === rb.length, 'r4_diff_manifest_record');
    for (let k = 0; k < ra.length; k++) {
      const x = asObject(ra[k], 'r4_diff_manifest_record');
      const y = asObject(rb[k], 'r4_diff_manifest_record');
      const id = `${String(y.source)}:${String(y.modelId)}`;
      if (y.source === 'abo' && anchors.has(String(y.modelId))) {
        need(x.selectedSeed === false && y.selectedSeed === true, 'r4_diff_manifest_record');
        const rest = withoutSelectionDifference(y.information, 'r4_diff_manifest_record');
        const expected: Json = { ...without(y, 'information'), selectedSeed: false };
        if (rest.length) expected.information = rest;
        need(same(expected, x), 'r4_diff_manifest_record');
        seenAnchors.add(id);
        manifestRecords++;
      } else need(same(x, y), 'r4_diff_manifest_record');
    }
  }
  need(seenAnchors.size === anchors.size, 'r4_diff_anchor_missing');

  // Gate and adapter report.
  const r1 = asObject(run1.report, 'r4_diff_report');
  const r2 = asObject(run2.report, 'r4_diff_report');
  need(
    same(
      without(r1, 'gate', 'adapter', 'selectionR4'),
      without(r2, 'gate', 'adapter', 'selectionR4'),
    ) &&
      r1.selectionR4 === undefined &&
      r2.selectionR4 !== undefined,
    'r4_diff_report',
  );
  const g1 = asObject(r1.gate, 'r4_diff_gate');
  const g2 = asObject(r2.gate, 'r4_diff_gate');
  const gateKeys = ['sourceArtifacts', 'selectedCount', 'selectionSha256', 'records'];
  need(same(without(g1, ...gateKeys), without(g2, ...gateKeys)), 'r4_diff_gate');
  diffSourceArtifacts(g1.sourceArtifacts, g2.sourceArtifacts, ctx);
  need(
    typeof g1.selectedCount === 'number' && g2.selectedCount === g1.selectedCount + anchors.size,
    'r4_diff_gate',
  );
  need(g2.selectionSha256 === ctx.extra.bulk.sha256, 'r4_diff_gate');
  const gr1 = asArray(g1.records, 'r4_diff_gate').map((x) => asObject(x, 'r4_diff_gate'));
  const gr2 = asArray(g2.records, 'r4_diff_gate').map((x) => asObject(x, 'r4_diff_gate'));
  need(gr1.length === gr2.length, 'r4_diff_gate');
  let gateRecords = 0;
  for (let i = 0; i < gr1.length; i++) {
    const x = gr1[i]!;
    const y = gr2[i]!;
    need(x.id === y.id, 'r4_diff_gate');
    if (anchorGateIds.has(String(y.id))) {
      need(x.selected === false && y.selected === true, 'r4_diff_gate');
      const rest = withoutSelectionDifference(y.information, 'r4_diff_gate');
      need(
        same({ ...without(y, 'selected', 'information') }, without(x, 'selected', 'information')) &&
          same(rest, x.information ?? []),
        'r4_diff_gate',
      );
      gateRecords++;
    } else need(same(x, y), 'r4_diff_gate');
  }
  need(gateRecords === anchors.size, 'r4_diff_anchor_missing');

  const ad1 = asObject(r1.adapter, 'r4_diff_adapter');
  const ad2 = asObject(r2.adapter, 'r4_diff_adapter');
  const s1 = asObject(ad1.selection, 'r4_diff_adapter');
  const s2 = asObject(ad2.selection, 'r4_diff_adapter');
  const bOnly = [...asArray(s1.bOnly, 'r4_diff_adapter'), ...anchorGateIds]
    .map(String)
    .sort(byteCompare);
  need(
    s2.revision === R4_BULK_REVISION &&
      s2.policyRevision === null &&
      s2.sha256 === ctx.extra.bulk.sha256 &&
      same(s2.aOnly, s1.aOnly) &&
      same(s2.bOnly, bOnly) &&
      same(s2.missingFromA, s1.missingFromA),
    'r4_diff_adapter',
  );
  const adapterKeys = ['selection', 'records'];
  need(same(without(ad1, ...adapterKeys), without(ad2, ...adapterKeys)), 'r4_diff_adapter');
  const ar1 = asArray(ad1.records, 'r4_diff_adapter').map((x) => asObject(x, 'r4_diff_adapter'));
  const ar2 = asArray(ad2.records, 'r4_diff_adapter').map((x) => asObject(x, 'r4_diff_adapter'));
  need(ar1.length === ar2.length, 'r4_diff_adapter');
  let reportRecords = 0;
  let equivalentsGrown = 0;
  // `equivalents` is recomputed exactly as `assignEquivalents` does it: for a gross-deviant row, the other accepted, selected, non-gross rows of its canonical
  // leaf, in id order; every other row has none. The two runs may differ only where both rows are gross-deviant and run 2 holds exactly that value.
  const leafSet = new Set(ctx.leaves);
  const expectedEquivalents = (rows: Json[]) => {
    const eligible = new Map<string, string[]>();
    for (const row of rows) {
      const slug = String(asObject(row.category, 'r4_diff_adapter').slug);
      if (
        row.aStatus === 'accepted' &&
        row.selected === true &&
        row.grossDeviation !== true &&
        leafSet.has(slug)
      )
        eligible.set(slug, [...(eligible.get(slug) ?? []), String(row.id)]);
    }
    return (row: Json): string[] =>
      row.grossDeviation === true
        ? (eligible.get(String(asObject(row.category, 'r4_diff_adapter').slug)) ?? [])
            .filter((id) => id !== row.id)
            .sort(byteCompare)
        : [];
  };
  const expect1 = expectedEquivalents(ar1);
  const expect2 = expectedEquivalents(ar2);
  for (let i = 0; i < ar1.length; i++) {
    const x = ar1[i]!;
    const y = ar2[i]!;
    need(x.id === y.id, 'r4_diff_adapter');
    const e1 = asArray(x.equivalents ?? [], 'r4_diff_adapter').map(String);
    const e2 = asArray(y.equivalents ?? [], 'r4_diff_adapter').map(String);
    need(same(e1, expect1(x)) && same(e2, expect2(y)), 'r4_diff_adapter');
    if (!same(e1, e2)) {
      need(x.grossDeviation === true && y.grossDeviation === true, 'r4_diff_adapter');
      equivalentsGrown++;
    }
    const rowRest = (row: Json, ...keys: string[]) => without(row, 'equivalents', ...keys);
    if (anchorGateIds.has(String(y.id))) {
      need(x.selected === false && y.selected === true, 'r4_diff_adapter');
      const rest = withoutSelectionDifference(y.information, 'r4_diff_adapter');
      need(
        same(rowRest(y, 'selected', 'information'), rowRest(x, 'selected', 'information')) &&
          same(rest, x.information ?? []),
        'r4_diff_adapter',
      );
      reportRecords++;
    } else need(same(rowRest(x), rowRest(y)), 'r4_diff_adapter');
  }
  need(reportRecords === anchors.size, 'r4_diff_anchor_missing');

  // Registry: the same families, the run's revision.
  const g = asObject(run1.registry, 'r4_diff_registry');
  const h = asObject(run2.registry, 'r4_diff_registry');
  need(
    g.revision === revisions.run1 &&
      h.revision === revisions.run2 &&
      same(without(g, 'revision'), without(h, 'revision')),
    'r4_diff_registry',
  );
  return {
    newAnchors: anchors.size,
    manifestRecords,
    gateRecords,
    reportRecords,
    equivalentsGrown,
  };
}

/** Per record `{id, admitted, reasons}` identical in both gates; returns the counts. */
export function checkAdmissionEquality(report1: Uint8Array, report2: Uint8Array) {
  return admissionEquality(strict(report1), strict(report2));
}
/** `checkAdmissionEquality` on reports parsed once. */
export function admissionEquality(report1: unknown, report2: unknown) {
  const rows = (report: unknown) =>
    asArray(
      asObject(asObject(report, 'r4_report_invalid').gate, 'r4_report_invalid').records,
      'r4_report_invalid',
    ).map((row) => asObject(row, 'r4_report_invalid'));
  const a = rows(report1);
  const b = rows(report2);
  need(a.length === b.length, 'r4_admission_changed');
  let admitted = 0;
  for (let i = 0; i < a.length; i++) {
    need(
      a[i]!.id === b[i]!.id &&
        a[i]!.admitted === b[i]!.admitted &&
        same(a[i]!.reasons, b[i]!.reasons),
      'r4_admission_changed',
    );
    if (a[i]!.admitted) admitted++;
  }
  return { records: a.length, admitted, blocked: a.length - admitted };
}

/* ------------------------------------------------------------ verify run 2 */

export interface R4Run2Input {
  run1b: R4RunBytes;
  run2: R4RunBytes;
  siblingOfSeeded: Uint8Array;
  selectionR4Bulk: Uint8Array;
  selectionR4Families: Uint8Array;
}
export interface R4Run2Options {
  /** Exit code of the run-2 CLI, when the caller has it (0 required). */
  cliExitCode?: number;
  revisions?: { run1: string; run2: string };
  /** Expected `selectionR4.staged` (spec 10.2: 459); defaults to the length of the families file. */
  expectedStaged?: number;
  /** Paths the three extra source artifacts must have (default `R4_RUN2_PATHS`; `null`: only their shas and kinds). */
  paths?: typeof R4_RUN2_PATHS | null;
}
export interface R4Run2Result {
  /** The shas P2 enters (`BULK_RUN2_PINS`). */
  run2: { manifestsSha256: string; registrySha256: string; reportSha256: string };
  dryRunReportSha256: string;
  anchors: number;
  selectionR4: { families: number; staged: number };
  admission: { records: number; admitted: number; blocked: number };
  diff: R4RunDiff;
  hashes: { bulk: string; families: string; gate: string };
}

/**
 * Spec 10.2-10.4: run 2 is acceptable when (1) the importer's own `verifyBulkImportInputs` passes on it with the committed r4 files, the run-1b report
 * as `dryRunReportSha256` and the new-anchor count, (2) its top-level `selectionR4` block and `gate.selectionSha256` equal the r4 pins, (3) no
 * `unrecognisedReasons`, (4) admission is identical to run 1b for every record, (5) the allowed diff of `diffRun1bRun2` holds. `pins` carries the
 * reviewed shas (policy, candidates, families, public names, overrides, sibling, asset revisions); the run-specific ones are computed here.
 */
export function verifyR4Run2(
  input: R4Run2Input,
  pins: BulkImportPins = BULK_IMPORT_PINS,
  data: BulkReviewedData = embeddedBulkData(),
  options: R4Run2Options = {},
): R4Run2Result {
  need(options.cliExitCode === undefined || options.cliExitCode === 0, 'r4_run2_cli_exit');
  const r3 = SelectionSchema.parse(data.r3);
  const bulk = parseAs('selection_r4_invalid', () =>
    SelectionSchema.parse(strict(input.selectionR4Bulk)),
  );
  const r3Keys = new Set(r3.records.map(keyOf));
  const newAnchors = bulk.records.filter((r) => !r3Keys.has(keyOf(r)));
  need(
    newAnchors.every((r) => r.source === 'abo'),
    'anchor_not_abo',
  );
  const bulkSha256 = sha256(input.selectionR4Bulk);
  const familiesSha256 = sha256(input.selectionR4Families);
  const run2 = {
    manifestsSha256: sha256(input.run2.manifests),
    registrySha256: sha256(input.run2.registry),
    reportSha256: sha256(input.run2.report),
  };
  const dryRunReportSha256 = sha256(input.run1b.report);
  // The P1 pins (r4 files, anchor count) must already be committed: run 2 is judged against them, never against the files themselves.
  need(
    HashSchema.safeParse(pins.selectionR4BulkSha256).success &&
      HashSchema.safeParse(pins.selectionR4FamiliesSha256).success &&
      Number.isSafeInteger(pins.anchorCount) &&
      pins.anchorCount! > 0,
    'bulk_pins_unset',
  );
  // Only the four run-2 pins come from the files while P2 is not committed; once set they must equal them.
  const agrees = (pin: string | null, actual: string) => pin === null || pin === actual;
  need(
    pins.selectionR4BulkSha256 === bulkSha256 &&
      pins.selectionR4FamiliesSha256 === familiesSha256 &&
      pins.anchorCount === newAnchors.length &&
      agrees(pins.dryRunReportSha256, dryRunReportSha256) &&
      agrees(pins.manifestsSha256, run2.manifestsSha256) &&
      agrees(pins.registrySha256, run2.registrySha256) &&
      agrees(pins.reportSha256, run2.reportSha256),
    'r4_run2_pin_mismatch',
  );
  const verified = verifyBulkImportInputs(
    {
      manifests: input.run2.manifests,
      registry: input.run2.registry,
      report: input.run2.report,
      siblingOfSeeded: input.siblingOfSeeded,
      selectionR4Bulk: input.selectionR4Bulk,
      selectionR4Families: input.selectionR4Families,
    },
    {
      ...pins,
      ...run2,
      dryRunReportSha256,
      selectionR4BulkSha256: bulkSha256,
      selectionR4FamiliesSha256: familiesSha256,
      anchorCount: newAnchors.length,
    },
    data,
  );

  // The top-level `selectionR4` block (not `adapter.selectionR4`, `a09-cli.ts`) and the gate's selection digest.
  const families = parseAs('selection_r4_families_invalid', () =>
    SelectionR4FamiliesSchema.parse(strict(input.selectionR4Families)),
  );
  const expectedStaged = options.expectedStaged ?? families.staged.length;
  // Both runs are parsed once here and handed to the checks (the importer above parses its own transient copy of run 2).
  const parsed1 = parseRun(input.run1b);
  const parsed2 = parseRun(input.run2);
  const report = asObject(parsed2.report, 'r4_run2_report');
  need(
    families.staged.length === expectedStaged &&
      same(report.selectionR4, {
        bulkSha256,
        familiesSha256,
        families: families.families.length,
        staged: expectedStaged,
      }),
    'r4_run2_selection_block',
  );
  need(
    asObject(report.gate, 'r4_run2_report').selectionSha256 === bulkSha256,
    'r4_run2_selection_block',
  );
  const adapter = asObject(report.adapter, 'r4_run2_report');
  need(
    Object.keys(asObject(adapter.unrecognisedReasons, 'r4_run2_report')).length === 0,
    'r4_run2_unrecognised_reasons',
  );

  const admission = admissionEquality(parsed1.report, parsed2.report);
  const paths = options.paths === undefined ? R4_RUN2_PATHS : options.paths;
  const diff = diffParsed(parsed1, parsed2, {
    leaves: data.leaves,
    newAnchors: newAnchors.map((r) => r.modelId),
    extra: {
      bulk: { sha256: bulkSha256, ...(paths ? { path: paths.bulk } : {}) },
      families: { sha256: familiesSha256, ...(paths ? { path: paths.families } : {}) },
      dryRunReport: { sha256: dryRunReportSha256, ...(paths ? { path: paths.dryRunReport } : {}) },
    },
    ...(options.revisions ? { revisions: options.revisions } : {}),
  });
  return {
    run2,
    dryRunReportSha256,
    anchors: verified.anchors.length,
    selectionR4: { families: families.families.length, staged: families.staged.length },
    admission,
    diff,
    hashes: { bulk: bulkSha256, families: familiesSha256, gate: verified.hashes.gate },
  };
}
