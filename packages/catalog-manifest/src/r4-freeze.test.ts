import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sha256, stableJson } from './identity';
import {
  assertCanonicalBytes,
  assertR4Writable,
  checkAdmissionEquality,
  checkR4Coverage,
  deriveR4Families,
  deriveR4Freeze,
  diffRun1bRun2,
  R4_BULK_REVISION,
  R4_EXPECTED,
  R4_FAMILIES_REVISION,
  R4_FREEZE_PINS,
  R4_RUN1B_REVISION,
  R4_RUN2_PATHS,
  R4_RUN2_REVISION,
  r4SchemaViolations,
  verifyR4ReportIdentity,
  verifyR4Run2,
  type R4FreezeInput,
  type R4FreezePins,
  type R4Row,
  type R4RunBytes,
} from './r4-freeze';
import { DEFAULT_LIMITS, evaluateGate } from './gate';
import { bulkGateOptions, BULK_ANCHOR_RULE_TEXT } from './selection-r4';
import { ManifestSchema } from './schema';
import { LEAVES } from './testing/a09-synthetic';
import { bulkImportScenario } from './testing/bulk-import-synthetic';
import { BULK_IMPORT_PINS, embeddedBulkData } from './bulk-import';
import { assertBulkPinShape, BULK_REVIEWED_PINS, BULK_RUN2_PINS } from './a09-additions';
import { A09_REVIEWED_PINS } from './selection-r3';
import {
  loadSelectionR4Bulk,
  loadSelectionR4Families,
  MAX_FAMILY_MEMBERS,
  SelectionR4FamiliesSchema,
} from './selection-r4';
import { SelectionSchema } from './schema';

/** Literal digests of the files the scenario freeze produces: any change to the rule, the sorting or the serialisation fails here. */
const GOLDEN = {
  bulk: 'ea6b7bb3a901adc9945a3b7b746fba662e478f7cc0a0948ad88fa2b45deda625',
  families: 'c2475854739916cc61521e80bd26abd3b612db4a3e1f78d8f9d3075b3002e16c',
  run1Report: '76f87c7dea53731893d579559acd3db73851415db1cca0e4fe06948ec82241c4',
};

const text = (b: Uint8Array) => Buffer.from(b).toString('utf8');
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
/** Re-serialises `bytes` after `change` edited the parsed document in place (its return value is ignored). */
function mutate(bytes: Uint8Array, change: (doc: Json) => unknown): Buffer {
  const doc = JSON.parse(text(bytes));
  change(doc);
  return Buffer.from(stableJson(doc));
}
const scenario = () => bulkImportScenario();
function inputOf(
  sc: ReturnType<typeof scenario>,
  over: Partial<R4FreezeInput> = {},
): R4FreezeInput {
  return {
    report: sc.run1.bytes.report,
    manifests: sc.run1.bytes.manifests,
    registry: sc.run1.bytes.registry,
    siblingOfSeeded: sc.bytes.siblingOfSeeded,
    ...over,
  };
}
const freeze = (
  sc: ReturnType<typeof scenario>,
  over: Partial<R4FreezeInput> = {},
  pins?: R4FreezePins,
) => deriveR4Freeze(inputOf(sc, over), pins ?? sc.freezePins, sc.data);
const run2Of = (sc: ReturnType<typeof scenario>): R4RunBytes => ({
  manifests: sc.bytes.manifests,
  registry: sc.bytes.registry,
  report: sc.bytes.report,
});
const diffContext = (sc: ReturnType<typeof scenario>) => ({
  leaves: LEAVES,
  newAnchors: ['B0000000A1', 'B0000000A3'],
  extra: {
    bulk: { sha256: sha256(sc.bytes.selectionR4Bulk), path: R4_RUN2_PATHS.bulk },
    families: { sha256: sha256(sc.bytes.selectionR4Families), path: R4_RUN2_PATHS.families },
    dryRunReport: { sha256: sc.run1.sha256, path: R4_RUN2_PATHS.dryRunReport },
  },
});
const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (error) {
    return (error as Error).message;
  }
  return 'did_not_throw';
};

describe('r4 freeze: round trip on the bulk-import scenario (F5)', () => {
  const sc = scenario();
  const result = freeze(sc);

  it('produces exactly the hand-built r4 files from the run-1b bytes, canonical, schema-checked', () => {
    expect(result.bulkBytes.equals(sc.bytes.selectionR4Bulk)).toBe(true);
    expect(result.familiesBytes.equals(sc.bytes.selectionR4Families)).toBe(true);
    expect(result.bulkSha256).toBe(result.bulkCanonicalSha256);
    expect(result.familiesSha256).toBe(result.familiesCanonicalSha256);
    expect(result.selfChecked).toBe(true);
    expect(result.r3Path).toBe(sc.r3Path);
    expect(JSON.parse(text(result.bulkBytes))).toMatchObject({
      revision: R4_BULK_REVISION,
      sourceArtifacts: [
        { kind: 'selection', path: sc.r3Path, sha256: sc.freezePins.selectionR3Sha256 },
      ],
    });
    expect(JSON.parse(text(result.familiesBytes))).toMatchObject({
      revision: R4_FAMILIES_REVISION,
      rule: { text: BULK_ANCHOR_RULE_TEXT },
      derivation: { dryRunReportSha256: sc.run1.sha256 },
    });
  });

  it('is deterministic: a second derivation gives equal bytes and an equal summary', () => {
    const again = freeze(scenario());
    expect(again.bulkBytes.equals(result.bulkBytes)).toBe(true);
    expect(again.familiesBytes.equals(result.familiesBytes)).toBe(true);
    expect(stableJson(again.summary)).toBe(stableJson(result.summary));
  });

  it('golden: the literal digests of both files and of the run-1b report', () => {
    expect(sc.run1.sha256).toBe(GOLDEN.run1Report);
    expect(result.bulkSha256).toBe(GOLDEN.bulk);
    expect(result.familiesSha256).toBe(GOLDEN.families);
  });

  it('run 2 built from the scenario passes verifyBulkImportInputs and the whole acceptance (F2)', () => {
    const verified = verifyR4Run2(
      {
        run1b: sc.run1.bytes,
        run2: run2Of(sc),
        siblingOfSeeded: sc.bytes.siblingOfSeeded,
        selectionR4Bulk: result.bulkBytes,
        selectionR4Families: result.familiesBytes,
      },
      sc.pins,
      sc.data,
      { cliExitCode: 0 },
    );
    expect(verified.anchors).toBe(2);
    expect(verified.dryRunReportSha256).toBe(sc.run1.sha256);
    expect(verified.run2.reportSha256).toBe(sha256(sc.bytes.report));
    expect(verified.selectionR4).toEqual({ families: 3, staged: 1 });
    expect(verified.diff).toMatchObject({
      newAnchors: 2,
      manifestRecords: 2,
      gateRecords: 2,
      reportRecords: 2,
    });
    expect(verified.admission.records).toBe(sc.run1.gate.totalRecords);
  });

  it('summary: the scenario counts with the expected figures injected, universe and staged as specified', () => {
    const expected = {
      ...R4_EXPECTED,
      gate: { totalRecords: 0, admitted: 0, blocked: 0, selected: 0 },
      newAnchors: 2,
      newAnchorsPerCategory: { sehpa: 2 },
    };
    const summary = deriveR4Freeze(inputOf(sc), sc.freezePins, sc.data, expected).summary;
    // U = 4 additions (A1..A4) + the one selected r3 ABO model; the unselected base ABO model B000000002 is outside.
    expect(summary.counts.universe.actual).toBe(5);
    expect(summary.counts.admittedInUniverse.actual).toBe(4);
    expect(summary.counts.stagedInUniverse.actual).toBe(1);
    expect(summary.counts.newAnchors).toEqual({ actual: 2, expected: 2, equal: true });
    expect(summary.counts.totalAnchors.actual).toBe(3);
    expect(summary.counts.bulkRecords.actual).toBe(sc.data.r3.records.length + 2);
    expect(summary.counts.nonAnchorMembers.actual).toBe(1);
    expect(summary.counts.gateTotalRecords.equal).toBe(false);
    expect(summary.counts.seedAdmissible).toBe(true);
    expect(summary.newAnchorsPerCategory['sehpa']).toEqual({ actual: 2, expected: 2, equal: true });
    expect(summary.nonAnchorMembersPerCategory).toEqual({ sehpa: 1 });
    expect(summary.stagedPerCategory).toEqual({ sehpa: 1 });
    expect(Object.keys(summary.stagedPerReason).length).toBeGreaterThan(0);
    // A2 is the only model of its family and is blocked.
    expect(summary.familiesWithoutAdmitted).toEqual({ count: 1, perCategory: { sehpa: 1 } });
    expect(summary.familySize).toMatchObject({ max: 2, histogram: { '1': 2, '2': 1 } });
    expect(summary.identity.checks).toContain('bulk_families');
    expect(summary.schemaViolations).toEqual({ badCodes: [], tooManyReasons: [] });
  });

  it('the shipped pins are not the scenario pins (the real freeze needs the real run-1b report)', () => {
    expect(code(() => deriveR4Freeze(inputOf(sc), R4_FREEZE_PINS, sc.data))).toBe(
      'r4_report_manifest_mismatch',
    );
  });
});

describe('r4 freeze: the anchor rule, family by family', () => {
  const r3Abo = new Set(['S1']);
  const base = (id: string, family: string, over: Partial<R4Row> = {}): R4Row => ({
    modelId: id,
    productKey: `abo:family:${family.padEnd(32, '0')}`,
    admitted: true,
    frontFlagged: false,
    distinctImages: 3,
    triangles: 1000,
    reasons: [],
    category: 'sehpa',
    ...over,
  });
  const derive = (rows: R4Row[], siblings: string[] = [], seeded: Set<string> = new Set()) =>
    deriveR4Families(rows, { r3Abo: seeded, siblings: new Set(siblings) });
  const anchorOf = (rows: R4Row[]) => derive(rows).families[0]!.anchor;

  it('tie-breaks one at a time: front flag loses, more images wins, more triangles wins, lower id wins', () => {
    expect(anchorOf([base('B2', 'a', { frontFlagged: true }), base('B3', 'a')])).toBe(
      'abo:model:B3',
    );
    expect(
      anchorOf([base('B2', 'a', { frontFlagged: true, distinctImages: 9 }), base('B3', 'a')]),
    ).toBe('abo:model:B3');
    expect(anchorOf([base('B2', 'a', { distinctImages: 4 }), base('B1', 'a')])).toBe(
      'abo:model:B2',
    );
    expect(anchorOf([base('B2', 'a', { triangles: 2000 }), base('B1', 'a')])).toBe('abo:model:B2');
    expect(anchorOf([base('B2', 'a'), base('B1', 'a')])).toBe('abo:model:B1');
    // A blocked row never competes.
    expect(anchorOf([base('B1', 'a', { admitted: false, reasons: ['x'] }), base('B2', 'a')])).toBe(
      'abo:model:B2',
    );
  });

  it('a seeded family keeps the r3 model even when its sibling has more images; siblings are members, never anchors', () => {
    const d = derive(
      [base('S1', 'a', { distinctImages: 1 }), base('B2', 'a', { distinctImages: 9 })],
      ['B2'],
      r3Abo,
    );
    expect(d.families).toEqual([
      {
        productKey: base('S1', 'a').productKey,
        anchor: 'abo:model:S1',
        members: ['abo:model:B2', 'abo:model:S1'],
      },
    ]);
    expect(d.newAnchors).toEqual([]);
  });

  it('staged holds only blocked models; a family with no admitted member is staged whole and listed', () => {
    const d = derive([
      base('B1', 'a'),
      base('B2', 'a', { admitted: false, reasons: ['scale_outlier', 'status_review'] }),
      base('B3', 'b', { admitted: false, reasons: ['status_review'], category: 'hali' }),
    ]);
    expect(d.families.map((f) => f.anchor)).toEqual(['abo:model:B1']);
    expect(d.staged).toEqual([
      { modelKey: 'abo:model:B2', reasons: ['scale_outlier', 'status_review'] },
      { modelKey: 'abo:model:B3', reasons: ['status_review'] },
    ]);
    expect(d.withoutAdmitted).toEqual([
      { productKey: base('B3', 'b').productKey, models: ['B3'], category: 'hali' },
    ]);
  });

  it('families and members come out strictly sorted (byte order)', () => {
    const d = derive([base('B9', 'b'), base('B2', 'a'), base('B10', 'a')]);
    expect(d.families.map((f) => f.productKey)).toEqual(
      [base('B2', 'a').productKey, base('B9', 'b').productKey].sort(),
    );
    expect(d.families[0]!.members).toEqual(['abo:model:B10', 'abo:model:B2']);
    expect(d.newAnchors).toEqual(['B10', 'B9']);
  });

  it('stops instead of guessing', () => {
    expect(code(() => derive([base('B1', 'a'), base('B1', 'b')]))).toBe('r4_duplicate_model_row');
    expect(code(() => derive([base('S1', 'a'), base('S2', 'a')], [], new Set(['S1', 'S2'])))).toBe(
      'r4_family_multiple_seeded',
    );
    expect(
      code(() => derive([base('S1', 'a', { admitted: false, reasons: ['x'] })], [], r3Abo)),
    ).toBe('r4_seed_not_admitted');
    expect(code(() => derive([base('B1', 'a')], [], r3Abo))).toBe('r4_seed_missing');
    expect(code(() => derive([base('B1', 'a')], ['B1']))).toBe('r4_sibling_without_seeded_family');
    // A sibling that outranks the best non-sibling of a family without a seeded model: the loader would re-derive another anchor, so the freeze stops.
    expect(
      code(() =>
        derive(
          [base('B1', 'a', { distinctImages: 2 }), base('B2', 'a', { distinctImages: 9 })],
          ['B2'],
        ),
      ),
    ).toBe('r4_sibling_outranks_anchor');
    expect(
      derive(
        [base('B1', 'a', { distinctImages: 9 }), base('B2', 'a', { distinctImages: 2 })],
        ['B2'],
      ).families[0]!.anchor,
    ).toBe('abo:model:B1');
    const big = Array.from({ length: 41 }, (_, i) => base(`B${String(i).padStart(3, '0')}`, 'a'));
    expect(code(() => derive(big))).toBe('r4_family_too_large');
    expect(derive(big.slice(0, 40)).families[0]!.members).toHaveLength(40);
  });
});

describe('r4 freeze: exact coverage (independent of the loader)', () => {
  const sc = scenario();
  const result = freeze(sc);
  const sib = new Set(['B0000000A4']);
  const bulk = JSON.parse(text(result.bulkBytes));
  const rows: R4Row[] = [
    ['B0000000A1', 'a1'],
    ['B0000000A3', 'a3'],
    ['B0000000A4', 'seed'],
    ['B000000001', 'seed'],
    ['B0000000A2', 'a2'],
  ].map(([id, fam]) => ({
    modelId: id!,
    productKey: id === 'B0000000A2' ? 'abo:family:' + 'c'.repeat(32) : sc.keyOf(id!),
    admitted: id !== 'B0000000A2',
    frontFlagged: false,
    distinctImages: 2,
    triangles: 600,
    reasons: id === 'B0000000A2' ? ['scale_outlier'] : [],
    category: fam!.length ? 'sehpa' : '',
  }));
  const derivation = deriveR4Families(rows, { r3Abo: new Set(['B000000001']), siblings: sib });
  const check = (d = derivation, b = bulk, over: R4Row[] = rows) =>
    checkR4Coverage(over, d, b, sc.data.r3, sib);

  it('holds for the derived files', () => {
    expect(() => check()).not.toThrow();
  });

  it('a model both member and staged', () => {
    const d = {
      ...derivation,
      staged: [...derivation.staged, { modelKey: 'abo:model:B0000000A1', reasons: ['x'] }],
    };
    expect(code(() => check(d))).toBe('r4_coverage_member_and_staged');
  });
  it('an admitted model missing from members', () => {
    const d = {
      ...derivation,
      families: derivation.families.map((f) => ({
        ...f,
        members: f.members.filter((m) => m !== 'abo:model:B0000000A4'),
      })),
    };
    expect(code(() => check(d))).toBe('r4_coverage_members');
  });
  it('a staged entry outside the universe, or a blocked model not staged', () => {
    const outside = {
      ...derivation,
      staged: [...derivation.staged, { modelKey: 'abo:model:B000000002', reasons: ['x'] }],
    };
    expect(code(() => check(outside))).toBe('r4_coverage_staged');
    expect(code(() => check({ ...derivation, staged: [] }))).toBe('r4_coverage_staged');
  });
  it('anchors that disagree with the bulk file, a changed r3 record', () => {
    const missing = {
      ...bulk,
      records: bulk.records.filter((r: Json) => r.modelId !== 'B0000000A1'),
    };
    expect(code(() => check(derivation, missing))).toBe('r4_coverage_anchors');
    const swapped = {
      ...bulk,
      records: bulk.records.map((r: Json) =>
        r.modelId === 'panel-radiator-600' ? { ...r, modelId: 'other' } : r,
      ),
    };
    expect(code(() => check(derivation, swapped))).toBe('r4_coverage_bulk_records');
  });
  it('a sibling that is an anchor', () => {
    // A4 gets a family of its own (a different key) and is made an anchor by an empty sibling list: only the sibling check can object.
    const own = rows.map((r) =>
      r.modelId === 'B0000000A4' ? { ...r, productKey: 'abo:family:' + 'd'.repeat(32) } : r,
    );
    const noSiblings = deriveR4Families(own, {
      r3Abo: new Set(['B000000001']),
      siblings: new Set(),
    });
    expect(noSiblings.newAnchors).toContain('B0000000A4');
    const withA4 = {
      ...bulk,
      records: [...bulk.records, { source: 'abo', modelId: 'B0000000A4' }].sort(
        (a: Json, b: Json) => (`${a.source}:${a.modelId}` < `${b.source}:${b.modelId}` ? -1 : 1),
      ),
    };
    expect(code(() => check(noSiblings, withA4, own))).toBe('r4_coverage_anchor_sibling');
  });
  it('a family that no admitted row belongs to', () => {
    const extra = {
      ...derivation,
      families: [
        ...derivation.families,
        { productKey: 'abo:family:' + 'f'.repeat(32), anchor: 'abo:model:B000000001', members: [] },
      ],
    };
    expect(code(() => check(extra))).toBe('r4_coverage_families');
  });
  // The `r4_invariant_*` codes (universe, staged, anchors, bulk_records) re-state arithmetic that `deriveR4Families` and `checkR4Coverage` already
  // guarantee; they are defensive and unreachable by construction, so they have no negative test of their own.
  it('a duplicate model row', () => {
    expect(code(() => check(derivation, bulk, [...rows, rows[0]!]))).toBe('r4_duplicate_model_row');
  });
});

describe('r4 freeze: identity and binding negatives', () => {
  const sc = scenario();
  const withReport = (change: (doc: Json) => unknown) =>
    freeze(sc, { report: mutate(sc.run1.bytes.report, change) });
  const mismatch = (field: string, change: (doc: Json) => unknown) =>
    expect(
      code(() => withReport(change)),
      field,
    ).toBe(`r4_report_${field}_mismatch`);
  const other = sha256('another file');

  it('every pinned report field is checked, one code each', () => {
    mismatch('manifest', (d) => (d.adapter.manifestSha256 = other));
    mismatch('completed', (d) => (d.adapter.completedSha256 = other));
    mismatch('equivalents', (d) => (d.adapter.samEquivalentsSha256 = other));
    mismatch(
      'supplement',
      (d) =>
        (d.adapter.supplement = { manifestSha256: other, completedSha256: other, replaced: [] }),
    );
    mismatch('bulk_manifest', (d) => (d.adapter.bulk.manifestSha256 = other));
    mismatch('bulk_completed', (d) => (d.adapter.bulk.completedSha256 = other));
    mismatch('bulk_policy', (d) => (d.adapter.bulk.policySha256 = other));
    mismatch('bulk_candidates', (d) => (d.adapter.bulk.candidatesSha256 = other));
    mismatch('bulk_sibling', (d) => (d.adapter.bulk.siblingOfSeededSha256 = other));
    mismatch('bulk_families', (d) => (d.adapter.bulk.familiesSha256 = other));
    mismatch('bulk_public_names', (d) => (d.adapter.bulk.publicNameOverridesSha256 = other));
    mismatch('bulk_count', (d) => (d.adapter.bulk.numericGateOnly.records = 7298));
    mismatch('category_overrides', (d) => (d.adapter.categoryOverrides.sha256 = other));
    mismatch('bulk_category_overrides', (d) => (d.adapter.bulkCategoryOverrides.sha256 = other));
    mismatch('unrecognised_reasons', (d) => (d.adapter.unrecognisedReasons = { odd: 1 }));
    mismatch('selection', (d) => (d.adapter.selection.sha256 = other));
    mismatch('run_kind', (d) => (d.selectionR4 = { bulkSha256: other }));
  });

  it('a report without the bulk block is refused with its own code', () => {
    expect(code(() => withReport((d) => delete d.adapter.bulk))).toBe('r4_report_bulk_missing');
  });

  it('a run-1 report without familiesSha256 (the old dry-run-2) is refused', () => {
    mismatch('bulk_families', (d) => delete d.adapter.bulk.familiesSha256);
    mismatch('bulk_public_names', (d) => delete d.adapter.bulk.publicNameOverridesSha256);
  });

  it('the superseded merged-r4 overrides list is refused (K1 pin)', () => {
    mismatch(
      'category_overrides',
      (d) => (d.adapter.categoryOverrides.sha256 = sha256('category-overrides-r4')),
    );
  });

  it('the supplement of the base bundle is bound too (F3)', () => {
    const pins: R4FreezePins = {
      ...sc.freezePins,
      base: {
        ...sc.freezePins.base,
        supplement: { manifestSha256: other, completedSha256: other, replaced: ['abo-X'] },
      },
    };
    expect(code(() => freeze(sc, {}, pins))).toBe('r4_report_supplement_manifest_mismatch');
    const matching: R4FreezePins = {
      ...pins,
      base: {
        ...pins.base,
        supplement: { manifestSha256: other, completedSha256: sha256('c'), replaced: ['b', 'a'] },
      },
    };
    const report = mutate(sc.run1.bytes.report, (d) => {
      d.adapter.supplement = {
        manifestSha256: other,
        completedSha256: sha256('c'),
        replaced: ['a', 'b'],
        statuses: {},
      };
    });
    const passed = verifyR4ReportIdentity(JSON.parse(text(report)), matching);
    expect(passed).toContain('supplement_replaced');
    expect(
      code(() =>
        verifyR4ReportIdentity(JSON.parse(text(report)), {
          ...matching,
          base: { ...matching.base, supplement: { ...matching.base.supplement!, replaced: ['a'] } },
        }),
      ),
    ).toBe('r4_report_supplement_replaced_mismatch');
  });

  it('a run-2 report given as run 1 is refused', () => {
    expect(code(() => freeze(sc, { report: sc.bytes.report }))).toBe(
      'r4_report_selection_mismatch',
    );
  });

  it('an unreadable report', () => {
    expect(code(() => freeze(sc, { report: Buffer.from('{}') }))).toBe('r4_report_invalid');
    // `completedSha256` of the additions bundle must be present (a sha256, not a pinned value).
    const noCompleted = mutate(sc.run1.bytes.report, (d) => delete d.adapter.bulk.completedSha256);
    expect(code(() => freeze(sc, { report: noCompleted }))).toBe('r4_report_invalid');
    expect(code(() => freeze(sc, { manifests: Buffer.from('[1]') }))).toBe('r4_manifests_invalid');
    expect(code(() => freeze(sc, { registry: Buffer.from('{}') }))).toBe('r4_registry_invalid');
  });

  it('manifests that do not belong to the report fail the gate recompute', () => {
    expect(code(() => freeze(sc, { manifests: sc.bytes.manifests }))).toBe(
      'r4_gate_recompute_mismatch',
    );
    const edited = mutate(sc.run1.bytes.manifests, (m) => {
      m.find((x: Json) => x.sourceSet === 'abo').records[0].categorySlug = 'hali';
    });
    expect(code(() => freeze(sc, { manifests: edited }))).toBe('r4_gate_recompute_mismatch');
  });

  it('the registry must name the pinned families file and agree with the manifests', () => {
    const artifact = mutate(sc.run1.bytes.registry, (r) => (r.artifact.sha256 = other));
    expect(code(() => freeze(sc, { registry: artifact }))).toBe('r4_registry_artifact_mismatch');
    const family = mutate(sc.run1.bytes.registry, (r) => {
      r.families[0].familyKey = 'abo:family:' + 'e'.repeat(32);
    });
    expect(code(() => freeze(sc, { registry: family }))).toBe('r4_registry_family_mismatch');
  });

  it('the role table and the leaves agree (category_role_keys_mismatch) and are the report`s', () => {
    expect(
      code(() =>
        deriveR4Freeze(inputOf(sc), sc.freezePins, { ...sc.data, leaves: [...LEAVES, 'extra'] }),
      ),
    ).toBe('category_role_keys_mismatch');
    const roles = {
      ...sc.data.roles,
      sehpa: { ...sc.data.roles['sehpa']!, mounts: ['wall' as const] },
    };
    expect(code(() => deriveR4Freeze(inputOf(sc), sc.freezePins, { ...sc.data, roles }))).toBe(
      'r4_roles_mismatch',
    );
  });

  it('the r3 data must be the pinned file', () => {
    expect(
      code(() => deriveR4Freeze(inputOf(sc), sc.freezePins, { ...sc.data, r3FileSha256: other })),
    ).toBe('r4_r3_pin_mismatch');
  });

  it('a seed that is not admissible stops the freeze', () => {
    const bad = bulkImportScenario({ admissibleSeed: false });
    expect(code(() => freeze(bad))).toBe('r4_seed_not_admissible');
  });

  it('a sibling file that is not the pinned one', () => {
    expect(code(() => freeze(sc, { siblingOfSeeded: Buffer.from('{}\n') }))).toBe(
      'additions_sibling_pin_mismatch',
    );
  });

  /** Manifests edited and the run-1 gate recomputed, so only the cite path is wrong (F4). */
  function withCites(edit: (artifacts: Json[]) => Json[]): R4FreezeInput {
    const manifests = mutate(sc.run1.bytes.manifests, (m) => {
      for (const manifest of m) manifest.sourceArtifacts = edit(manifest.sourceArtifacts);
    });
    const gate = evaluateGate(
      JSON.parse(text(manifests)).map((m: Json) => ManifestSchema.parse(m)),
      sc.data.r3,
      DEFAULT_LIMITS,
      sc.data.roles,
      sc.data.leaves,
      sc.freezePins.base.manifestSha256,
      bulkGateOptions(sc.run1.result.report.bulk!),
    );
    const report = mutate(sc.run1.bytes.report, (d) => (d.gate = JSON.parse(stableJson(gate))));
    return inputOf(sc, { manifests, report });
  }
  it('the r3 cite path is derived from gate.sourceArtifacts and refused when ambiguous or different (F4)', () => {
    expect(() =>
      deriveR4Freeze(inputOf(sc, { r3CitePath: sc.r3Path }), sc.freezePins, sc.data),
    ).not.toThrow();
    expect(
      code(() =>
        deriveR4Freeze(inputOf(sc, { r3CitePath: 'control/other.json' }), sc.freezePins, sc.data),
      ),
    ).toBe('r4_r3_cite_path_mismatch');
    const twice = withCites((a) => [
      ...a,
      {
        path: 'elsewhere/selection.json',
        sha256: sc.freezePins.selectionR3Sha256,
        kind: 'selection',
      },
    ]);
    expect(code(() => deriveR4Freeze(twice, sc.freezePins, sc.data))).toBe(
      'r4_r3_cite_path_mismatch',
    );
    const none = withCites((a) =>
      a.map((x) =>
        x.kind === 'selection' && x.path === sc.r3Path ? { ...x, kind: 'source_list' } : x,
      ),
    );
    expect(code(() => deriveR4Freeze(none, sc.freezePins, sc.data))).toBe(
      'r4_r3_cite_path_mismatch',
    );
    const moved = withCites((a) =>
      a.map((x) => (x.path === sc.r3Path ? { ...x, path: 'control/inputs/selection.json' } : x)),
    );
    expect(deriveR4Freeze(moved, sc.freezePins, sc.data).r3Path).toBe(
      'control/inputs/selection.json',
    );
  });

  it('write is held to the released shas; a non-canonical file or a schema finding fails (F6)', () => {
    const r = freeze(sc);
    expect(() => assertR4Writable(r, r.bulkSha256, r.familiesSha256)).not.toThrow();
    expect(code(() => assertR4Writable(r, other, r.familiesSha256))).toBe(
      'r4_expected_sha_mismatch',
    );
    expect(code(() => assertR4Writable(r, r.bulkSha256, other))).toBe('r4_expected_sha_mismatch');
    expect(code(() => assertR4Writable(r, 'x', 'y'))).toBe('r4_expected_sha_mismatch');
    expect(code(() => assertCanonicalBytes(Buffer.from(JSON.stringify({ b: 1, a: 2 }))))).toBe(
      'r4_file_not_canonical',
    );
    expect(() => assertCanonicalBytes(r.bulkBytes)).not.toThrow();
    const bad = r4SchemaViolations([
      { modelKey: 'abo:model:B1', reasons: ['Bad Code'] },
      { modelKey: 'abo:model:B2', reasons: Array.from({ length: 65 }, (_, i) => `r${i}`) },
    ]);
    expect(bad).toEqual({ badCodes: ['Bad Code'], tooManyReasons: ['abo:model:B2'] });
    expect(
      code(() => assertR4Writable({ ...r, selfChecked: false }, r.bulkSha256, r.familiesSha256)),
    ).toBe('selection_r4_families_invalid');
    const flagged = { ...r, summary: { ...r.summary, schemaViolations: bad } };
    expect(code(() => assertR4Writable(flagged, r.bulkSha256, r.familiesSha256))).toBe(
      'selection_r4_families_invalid',
    );
  });
});

describe('r4 freeze: run 1b to run 2 diff (F1) and the run-2 acceptance (F2)', () => {
  const sc = scenario();
  const base = (): { run1: R4RunBytes; run2: R4RunBytes } => ({
    run1: sc.run1.bytes,
    run2: run2Of(sc),
  });
  const diff = (
    run2: Partial<R4RunBytes>,
    context = diffContext(sc),
    run1: Partial<R4RunBytes> = {},
  ) => diffRun1bRun2({ ...sc.run1.bytes, ...run1 }, { ...run2Of(sc), ...run2 }, context);
  const abo = (m: Json) => m.find((x: Json) => x.sourceSet === 'abo');

  it('the allowed difference passes and is counted', () => {
    expect(diff({})).toMatchObject({
      newAnchors: 2,
      manifestRecords: 2,
      gateRecords: 2,
      reportRecords: 2,
    });
    expect(checkAdmissionEquality(base().run1.report, base().run2.report)).toMatchObject({
      records: sc.run1.gate.totalRecords,
    });
    expect(R4_RUN1B_REVISION).not.toBe(R4_RUN2_REVISION);
  });

  it('an admitted flip, in the gate or the admission check', () => {
    const flipped = mutate(sc.bytes.report, (d) => {
      const row = d.gate.records.find((r: Json) => r.id === 'abo:B000000001');
      row.admitted = false;
      row.reasons = ['x'];
    });
    expect(code(() => diff({ report: flipped }))).toBe('r4_diff_gate');
    expect(code(() => checkAdmissionEquality(sc.run1.bytes.report, flipped))).toBe(
      'r4_admission_changed',
    );
  });

  it('a changed non-anchor record, a changed anchor record, a changed non-selection field', () => {
    const record = mutate(
      sc.bytes.manifests,
      (m) => (abo(m).records.find((r: Json) => r.modelId === 'B000000001').categorySlug = 'hali'),
    );
    expect(code(() => diff({ manifests: record }))).toBe('r4_diff_manifest_record');
    const anchor = mutate(
      sc.bytes.manifests,
      (m) => (abo(m).records.find((r: Json) => r.modelId === 'B0000000A1').categorySlug = 'hali'),
    );
    expect(code(() => diff({ manifests: anchor }))).toBe('r4_diff_manifest_record');
    const twice = mutate(sc.bytes.manifests, (m) => {
      const r = abo(m).records.find((x: Json) => x.modelId === 'B0000000A1');
      r.information = [
        ...r.information,
        ...r.information.filter((i: Json) => i.code === 'selection_difference'),
      ];
    });
    expect(code(() => diff({ manifests: twice }))).toBe('r4_diff_manifest_record');
    const notSelected = mutate(
      sc.bytes.manifests,
      (m) => (abo(m).records.find((r: Json) => r.modelId === 'B0000000A3').selectedSeed = false),
    );
    expect(code(() => diff({ manifests: notSelected }))).toBe('r4_diff_manifest_record');
  });

  it('a missing, extra or altered source artifact', () => {
    for (const change of [
      (a: Json[]) => a.filter((x) => x.path !== R4_RUN2_PATHS.dryRunReport),
      (a: Json[]) => [
        ...a,
        { path: 'zzz/extra.json', sha256: sha256('extra'), kind: 'source_list' },
      ],
      (a: Json[]) =>
        a.map((x) => (x.path === R4_RUN2_PATHS.bulk ? { ...x, kind: 'source_list' } : x)),
      (a: Json[]) =>
        a.map((x) => (x.path === R4_RUN2_PATHS.families ? { ...x, sha256: sha256('other') } : x)),
      (a: Json[]) =>
        a.map((x) =>
          x.path === R4_RUN2_PATHS.families ? { ...x, path: 'control/inputs/else.json' } : x,
        ),
    ]) {
      const manifests = mutate(sc.bytes.manifests, (m) => {
        for (const x of m)
          x.sourceArtifacts = change(x.sourceArtifacts).sort((p: Json, q: Json) =>
            p.path < q.path ? -1 : 1,
          );
      });
      expect(code(() => diff({ manifests }))).toBe('r4_diff_source_artifacts');
    }
    const gate = mutate(
      sc.bytes.report,
      (d) =>
        (d.gate.sourceArtifacts = d.gate.sourceArtifacts.filter(
          (x: Json) => x.path !== R4_RUN2_PATHS.bulk,
        )),
    );
    expect(code(() => diff({ report: gate }))).toBe('r4_diff_source_artifacts');
  });

  it('an unexpected revision', () => {
    const run2 = mutate(sc.bytes.manifests, (m) => (m[0].revision = 'a09-bulk-20261031T000000Z'));
    expect(code(() => diff({ manifests: run2 }))).toBe('r4_diff_revision');
    const run1 = mutate(
      sc.run1.bytes.manifests,
      (m) => (m[1].revision = 'a09-bulk-20261030T160000Z'),
    );
    expect(code(() => diff({}, diffContext(sc), { manifests: run1 }))).toBe('r4_diff_revision');
    const registry = mutate(sc.bytes.registry, (r) => (r.revision = 'other'));
    expect(code(() => diff({ registry }))).toBe('r4_diff_registry');
    const families = mutate(sc.bytes.registry, (r) => (r.families[0].aliases = ['x']));
    expect(code(() => diff({ registry: families }))).toBe('r4_diff_registry');
  });

  it('gate fields: counts, selection digest, an extra information entry', () => {
    const count = mutate(sc.bytes.report, (d) => (d.gate.selectedCount += 1));
    expect(code(() => diff({ report: count }))).toBe('r4_diff_gate');
    const digest = mutate(sc.bytes.report, (d) => (d.gate.selectionSha256 = sha256('x')));
    expect(code(() => diff({ report: digest }))).toBe('r4_diff_gate');
    const quarantine = mutate(sc.bytes.report, (d) => (d.gate.quarantine = []));
    expect(code(() => diff({ report: quarantine }))).toBe('r4_diff_gate');
    const info = mutate(sc.bytes.report, (d) =>
      d.gate.records
        .find((r: Json) => r.id === 'abo:B0000000A1')
        .information.push({ code: 'extra' }),
    );
    expect(code(() => diff({ report: info }))).toBe('r4_diff_gate');
  });

  it('adapter report: the selection block, a changed row, the bulk block', () => {
    const selection = mutate(
      sc.bytes.report,
      (d) => (d.adapter.selection.bOnly = d.adapter.selection.bOnly.slice(1)),
    );
    expect(code(() => diff({ report: selection }))).toBe('r4_diff_adapter');
    const revision = mutate(
      sc.bytes.report,
      (d) => (d.adapter.selection.revision = 'r3-synthetic-basin'),
    );
    expect(code(() => diff({ report: revision }))).toBe('r4_diff_adapter');
    const row = mutate(
      sc.bytes.report,
      (d) => (d.adapter.records.find((r: Json) => r.id === 'abo:B000000001').mount = 'wall'),
    );
    expect(code(() => diff({ report: row }))).toBe('r4_diff_adapter');
    const bulk = mutate(sc.bytes.report, (d) => (d.adapter.bulk.familiesSha256 = sha256('x')));
    expect(code(() => diff({ report: bulk }))).toBe('r4_diff_adapter');
    const noBlock = mutate(sc.bytes.report, (d) => delete d.selectionR4);
    expect(code(() => diff({ report: noBlock }))).toBe('r4_diff_report');
  });

  it('a non-gross row never has equivalents, in either run', () => {
    const row = (d: Json) => d.adapter.records.find((r: Json) => r.id === 'abo:B000000001');
    const invented = mutate(sc.bytes.report, (d) => (row(d).equivalents = ['abo:B0000000A1']));
    expect(code(() => diff({ report: invented }))).toBe('r4_diff_adapter');
    const lost = mutate(sc.run1.bytes.report, (d) => (row(d).equivalents = ['abo:B0000000A4']));
    expect(code(() => diff({}, diffContext(sc), { report: lost }))).toBe('r4_diff_adapter');
  });

  it('an anchor missing from the run is refused', () => {
    expect(
      code(() =>
        diff({}, { ...diffContext(sc), newAnchors: ['B0000000A1', 'B0000000A3', 'B9999999'] }),
      ),
    ).toBe('r4_diff_anchor_missing');
    // A selected record that is not in the new-anchor list is an unexplained difference.
    expect(code(() => diff({}, { ...diffContext(sc), newAnchors: ['B0000000A1'] }))).toBe(
      'r4_diff_manifest_record',
    );
  });

  // The run-2 shas are unpinned here (as before P2), so a tampered run-2 file reaches the check under test; the pinned case has its own test.
  const unpinned = {
    ...sc.pins,
    manifestsSha256: null,
    registrySha256: null,
    reportSha256: null,
    dryRunReportSha256: null,
  };
  const verify = (
    over: Partial<Parameters<typeof verifyR4Run2>[0]> = {},
    options = {},
    pins = unpinned,
  ) =>
    verifyR4Run2(
      {
        run1b: sc.run1.bytes,
        run2: run2Of(sc),
        siblingOfSeeded: sc.bytes.siblingOfSeeded,
        selectionR4Bulk: sc.bytes.selectionR4Bulk,
        selectionR4Families: sc.bytes.selectionR4Families,
        ...over,
      },
      pins,
      sc.data,
      options,
    );
  it('run 2 acceptance: exit code, selection block, unrecognised reasons, importer verification', () => {
    expect(() => verify()).not.toThrow();
    expect(code(() => verify({}, { cliExitCode: 2 }))).toBe('r4_run2_cli_exit');
    expect(code(() => verify({}, { expectedStaged: 459 }))).toBe('r4_run2_selection_block');
    const block = mutate(sc.bytes.report, (d) => (d.selectionR4.families = 99));
    expect(code(() => verify({ run2: { ...run2Of(sc), report: block } }))).toBe(
      'r4_run2_selection_block',
    );
    const reasons = mutate(
      sc.bytes.report,
      (d) => (d.adapter.unrecognisedReasons = { odd: { count: 1 } }),
    );
    expect(code(() => verify({ run2: { ...run2Of(sc), report: reasons } }))).toBe(
      'r4_run2_unrecognised_reasons',
    );
    // The importer's own checks run on the run-2 bytes: a gate that is not the recomputed one stops there.
    const gate = mutate(sc.bytes.report, (d) => (d.gate.admitted += 1));
    expect(code(() => verify({ run2: { ...run2Of(sc), report: gate } }))).toBe(
      'gate_recompute_mismatch',
    );
    // Run 1b must be the report the families file was derived from.
    const another = mutate(sc.run1.bytes.report, (d) => (d.processedFacts = []));
    expect(code(() => verify({ run1b: { ...sc.run1.bytes, report: another } }))).toBe(
      'selection_r4_derivation_mismatch',
    );
    // The base pins are the importer's: unset pins fail closed.
    expect(code(() => verify({}, {}, { ...unpinned, familiesSha256: null }))).toBe(
      'bulk_pins_unset',
    );
  });

  it('the P1 pins must be committed before run 2 is judged; the four run-2 pins may still come from the files', () => {
    // r4 files and anchor count unset (state before P1): fail closed, whatever the files are.
    for (const over of [
      { selectionR4BulkSha256: null },
      { selectionR4FamiliesSha256: null },
      { anchorCount: null },
    ])
      expect(
        code(() => verify({}, {}, { ...unpinned, ...over })),
        JSON.stringify(over),
      ).toBe('bulk_pins_unset');
    expect(() => verify({}, {}, unpinned)).not.toThrow();
  });

  it('pins that are filled in must be what the files are (P1, P2)', () => {
    expect(() => verify({}, {}, sc.pins)).not.toThrow();
    for (const over of [
      { selectionR4BulkSha256: sha256('other') },
      { selectionR4FamiliesSha256: sha256('other') },
      { anchorCount: 3 },
      { dryRunReportSha256: sha256('other') },
      { manifestsSha256: sha256('other') },
      { registrySha256: sha256('other') },
      { reportSha256: sha256('other') },
    ])
      expect(
        code(() => verify({}, {}, { ...sc.pins, ...over })),
        JSON.stringify(over),
      ).toBe('r4_run2_pin_mismatch');
  });
});

describe('r4 freeze: equivalents of a gross-deviant row are recomputed exactly (F1)', () => {
  // The selected fixture is filed under sehpa and really gross-deviant, so the real adapter lists the sehpa rows as its equivalents.
  const gs = bulkImportScenario({ grossDeviantSeed: true });
  const run2: R4RunBytes = {
    manifests: gs.bytes.manifests,
    registry: gs.bytes.registry,
    report: gs.bytes.report,
  };
  const context = { ...diffContext(gs), newAnchors: ['B0000000A1', 'B0000000A3'] };
  const radiator = (d: Json) =>
    d.adapter.records.find((r: Json) => r.id === 'renoda-fixture:panel-radiator-600');
  const diff = (over: Partial<R4RunBytes> = {}, run1: Partial<R4RunBytes> = {}) =>
    diffRun1bRun2({ ...gs.run1.bytes, ...run1 }, { ...run2, ...over }, context);
  const grown = ['abo:B000000001', 'abo:B0000000A1', 'abo:B0000000A3'];

  it('the real adapter output grows by exactly the new anchors, and the whole acceptance passes', () => {
    expect(radiator(JSON.parse(text(gs.run1.bytes.report)))).toMatchObject({
      grossDeviation: true,
      equivalents: ['abo:B000000001'],
    });
    expect(radiator(JSON.parse(text(gs.bytes.report)))).toMatchObject({
      grossDeviation: true,
      equivalents: grown,
    });
    expect(diff().equivalentsGrown).toBe(1);
    const frozen = freeze(gs);
    expect(frozen.bulkBytes.equals(gs.bytes.selectionR4Bulk)).toBe(true);
    expect(() =>
      verifyR4Run2(
        {
          run1b: gs.run1.bytes,
          run2,
          siblingOfSeeded: gs.bytes.siblingOfSeeded,
          selectionR4Bulk: frozen.bulkBytes,
          selectionR4Families: frozen.familiesBytes,
        },
        gs.pins,
        gs.data,
      ),
    ).not.toThrow();
  });

  it('anything but the exact recomputed value is refused', () => {
    const set = (equivalents: string[]) =>
      mutate(gs.bytes.report, (d) => (radiator(d).equivalents = equivalents));
    // one new anchor missing, a model that is not an equivalent, a wrong order, a duplicate
    for (const wrong of [
      grown.slice(0, 2),
      [...grown, 'abo:B0000000A4'],
      [grown[2]!, grown[0]!, grown[1]!],
      [...grown, grown[2]!],
      [],
    ])
      expect(
        code(() => diff({ report: set(wrong) })),
        wrong.join(),
      ).toBe('r4_diff_adapter');
    // a row that is not gross-deviant gaining equivalents, or a gross row losing its flag
    const other = mutate(gs.bytes.report, (d) => {
      d.adapter.records.find((r: Json) => r.id === 'abo:B000000001').equivalents = [
        'abo:B0000000A1',
      ];
    });
    expect(code(() => diff({ report: other }))).toBe('r4_diff_adapter');
    const ungross = mutate(gs.bytes.report, (d) => (radiator(d).grossDeviation = false));
    expect(code(() => diff({ report: ungross }))).toBe('r4_diff_adapter');
    // run 1b itself must hold the exact value
    const stale = mutate(gs.run1.bytes.report, (d) => (radiator(d).equivalents = []));
    expect(code(() => diff({}, { report: stale }))).toBe('r4_diff_adapter');
  });
});

/**
 * The golden scenario as files for the Python twin (`tools/catalog-cv2/test_r4_twin.py` runs `r4-twin.py` on them and compares its output with the
 * expected files and the literal shas above). This test keeps the committed bytes equal to the scenario, so the fixture cannot drift from the TypeScript
 * rule; regenerate with `R4_WRITE_TWIN_FIXTURE=1 pnpm exec vitest run src/r4-freeze.test.ts`.
 */
describe('r4 freeze: golden fixture of the Python twin', () => {
  const dir = new URL('../../../tools/catalog-cv2/fixtures/r4-golden/', import.meta.url);
  const sc = scenario();
  const result = freeze(sc);
  const files: Record<string, Uint8Array> = {
    'report.json': sc.run1.bytes.report,
    'manifests.json': sc.run1.bytes.manifests,
    'sibling_of_seeded.json': sc.bytes.siblingOfSeeded,
    'selection-r3.json': Buffer.from(stableJson(sc.data.r3)),
    'expected-selection-r4-bulk.json': result.bulkBytes,
    'expected-selection-r4-families.json': result.familiesBytes,
  };
  it('the committed fixture equals the scenario bytes', () => {
    if (process.env.R4_WRITE_TWIN_FIXTURE === '1') {
      mkdirSync(dir, { recursive: true });
      for (const [name, bytes] of Object.entries(files)) writeFileSync(new URL(name, dir), bytes);
    }
    for (const [name, bytes] of Object.entries(files))
      expect(sha256(readFileSync(new URL(name, dir))), name).toBe(sha256(bytes));
  });
});

/**
 * The frozen revision-4 files (CV2-05f2d-4, released by the owner 2026-10-31). The literal digests are the release; any edit of a data file fails here. The
 * run-1b report and the sibling list are server files, so the loader checks that need them (gate rows, siblings) ran at the freeze and again at run 2:
 * **this test does not cover the sibling rule** (no anchor is a sibling of a seeded family; it runs with an empty sibling set), nor the gate-row re-derivation.
 */
describe('r4 freeze: the committed frozen data', () => {
  const FROZEN = {
    bulk: '260d3589fd1527f57202e08c5b4ab5952fd91896d3974cd7069ae1d2a8761e79',
    families: '8919a4738fc5024d1e47ecaaa09f7631444d517363a5e4b194d67847e8d62bad',
    run1bReport: '85d37310fe71c8da9f610ad0b96e9d1901d1719031997da981551c8c2eb6d4f8',
  };
  const read = (name: string) => readFileSync(new URL(`../data/${name}`, import.meta.url));
  const bulkBytes = read('selection-r4-bulk.json');
  const familiesBytes = read('selection-r4-families.json');
  const data = embeddedBulkData();
  const r3 = SelectionSchema.parse(data.r3);

  it('hashes to the released digests; raw bytes are canonical', () => {
    expect(sha256(bulkBytes)).toBe(FROZEN.bulk);
    expect(sha256(familiesBytes)).toBe(FROZEN.families);
    expect(() => assertCanonicalBytes(bulkBytes)).not.toThrow();
    expect(() => assertCanonicalBytes(familiesBytes)).not.toThrow();
  });

  it('the run-1b report pin (P2) is the one the families file was derived from', () => {
    const families = JSON.parse(familiesBytes.toString('utf8'));
    expect(BULK_RUN2_PINS.dryRunReportSha256).toBe(FROZEN.run1bReport);
    expect(BULK_RUN2_PINS.dryRunReportSha256).toBe(families.derivation.dryRunReportSha256);
    expect(BULK_IMPORT_PINS.dryRunReportSha256).toBe(FROZEN.run1bReport);
  });

  it('the committed pins (P1) are these digests, and the anchor count is the new anchors only', () => {
    expect(BULK_REVIEWED_PINS.selectionR4BulkSha256).toBe(FROZEN.bulk);
    expect(BULK_REVIEWED_PINS.selectionR4FamiliesSha256).toBe(FROZEN.families);
    expect(BULK_IMPORT_PINS.selectionR4BulkSha256).toBe(FROZEN.bulk);
    expect(BULK_IMPORT_PINS.selectionR4FamiliesSha256).toBe(FROZEN.families);
    expect(BULK_IMPORT_PINS.anchorCount).toBe(4306);
    expect(() => assertBulkPinShape(BULK_REVIEWED_PINS)).not.toThrow();
  });

  it('the loaders accept both files', () => {
    const bulk = loadSelectionR4Bulk(bulkBytes, FROZEN.bulk, r3, data.r3FileSha256, new Set());
    const families = loadSelectionR4Families(familiesBytes, FROZEN.families, {
      bulk,
      r3,
      siblingModelIds: new Set(),
      candidatesSha256: BULK_REVIEWED_PINS.candidatesSha256!,
      dryRunReportSha256: FROZEN.run1bReport,
      familiesSha256: BULK_REVIEWED_PINS.familiesSha256!,
      reportFamiliesSha256: BULK_REVIEWED_PINS.familiesSha256!,
    });
    expect(SelectionR4FamiliesSchema.safeParse(families).success).toBe(true);
  });

  it('counts: 267 r3 records unchanged + 4,306 new anchors, 4,518 families, 459 staged', () => {
    const bulk = SelectionSchema.parse(JSON.parse(bulkBytes.toString('utf8')));
    const families = SelectionR4FamiliesSchema.parse(JSON.parse(familiesBytes.toString('utf8')));
    const key = (r: { source: string; modelId: string }) => `${r.source}:${r.modelId}`;
    const r3Keys = new Set(r3.records.map(key));
    expect(r3.records).toHaveLength(267);
    expect(bulk.records).toHaveLength(267 + 4306);
    expect(bulk.records.filter((r) => !r3Keys.has(key(r)))).toHaveLength(4306);
    expect(r3.records.every((r) => bulk.records.some((b) => key(b) === key(r)))).toBe(true);
    const sorted = [...bulk.records.map(key)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(bulk.records.map(key)).toEqual(sorted);
    const abo = bulk.records.filter((r) => r.source === 'abo');
    expect(abo).toHaveLength(212 + 4306);
    expect(families.families).toHaveLength(4518);
    expect(new Set(families.families.map((f) => f.anchor))).toEqual(
      new Set(abo.map((r) => `abo:model:${r.modelId}`)),
    );
    const members = families.families.flatMap((f) => f.members);
    expect(members).toHaveLength(7052);
    expect(new Set(members).size).toBe(7052);
    expect(Math.max(...families.families.map((f) => f.members.length))).toBeLessThanOrEqual(
      MAX_FAMILY_MEMBERS,
    );
    expect(families.staged).toHaveLength(459);
    expect(families.staged.every((s) => !members.includes(s.modelKey))).toBe(true);
    expect(members.length - families.families.length).toBe(2534);
  });

  it('names the pinned rule, revisions, sources and derivation', () => {
    const bulk = JSON.parse(bulkBytes.toString('utf8'));
    const families = JSON.parse(familiesBytes.toString('utf8'));
    expect(bulk.revision).toBe(R4_BULK_REVISION);
    expect(bulk.policy).toBeUndefined();
    expect(bulk.sourceArtifacts).toEqual([
      {
        kind: 'selection',
        path: 'control/inputs/selection.json',
        sha256: A09_REVIEWED_PINS.selection.sha256,
      },
    ]);
    expect(families.revision).toBe(R4_FAMILIES_REVISION);
    expect(families.rule.text).toBe(BULK_ANCHOR_RULE_TEXT);
    expect(families.derivation).toEqual({
      candidatesSha256: BULK_REVIEWED_PINS.candidatesSha256,
      dryRunReportSha256: FROZEN.run1bReport,
      familiesSha256: BULK_REVIEWED_PINS.familiesSha256,
    });
  });
});
