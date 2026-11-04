/**
 * CV2-05f3-0: prerequisites of the bulk importer, all pure. (a) the widened role table is a reviewed pin; (b) a bulk report names the amended
 * families file and the public-name overrides it was made with (and only then: strict and earlier bulk report bytes are unchanged);
 * (c) the Dalton sofa tripwires of the families follow-up; (d) the shared run-2 pins. The attach-side checks live in
 * `family-attach-inputs.test.ts`, the CLI checks in the worker's `a09-cli.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import {
  adaptA09Final,
  assertBulkPinShape,
  assertFamilyAmendment,
  BULK_FAMILIES_INPUT_KIND,
  BULK_REVIEWED_PINS,
  BULK_ROLES_SHA256,
  createAboRegistry,
  indexRegistry,
  loadSelectionR4Families,
  sha256,
  stableJson,
  type AnchorRow,
  type Selection,
  type SelectionR4Families,
} from './index';
import { BULK_ANCHOR_RULE_TEXT } from './selection-r4';
import { scenario, standardRecords } from './testing/a09-synthetic';
import { bulkScenario } from './testing/bulk-synthetic';

describe('CV2-05f3-0a the widened role table is pinned', () => {
  it('BULK_REVIEWED_PINS carries the raw sha of the committed bulk table and the pin shape guards it', () => {
    expect(BULK_REVIEWED_PINS.bulkRolesSha256).toBe(BULK_ROLES_SHA256);
    assertBulkPinShape(BULK_REVIEWED_PINS);
    expect(() => assertBulkPinShape({ ...BULK_REVIEWED_PINS, bulkRolesSha256: 'xyz' })).toThrow(
      'bulk_pins_invalid',
    );
    expect(() =>
      assertBulkPinShape({ ...BULK_REVIEWED_PINS, bulkRolesSha256: null }),
    ).not.toThrow();
  });
});

describe('CV2-05f3-0b the bulk report block names the reviewed side files', () => {
  const FAMILIES = Buffer.from('{"synthetic":"amended abo-families"}\n');
  const NAMES_SHA = sha256('public-name-overrides');
  const familiesInput = {
    root: 'catalog' as const,
    path: 'cv2-05f/control-v1/abo-families-amended.json',
    sha256: sha256(FAMILIES),
    bytes: FAMILIES.length,
    kind: BULK_FAMILIES_INPUT_KIND,
  };
  const names = { sha256: NAMES_SHA, revision: 'synthetic', bySourceId: new Map() };

  it('adds familiesSha256 and publicNameOverridesSha256 only when the run used them', () => {
    const s = bulkScenario({
      extraInputs: [familiesInput],
      pins: { familiesSha256: sha256(FAMILIES) },
      overrides: { publicNameOverrides: names },
    });
    const bulk = adaptA09Final(s.baseBundle, s.ctx).report.bulk!;
    expect(bulk.familiesSha256).toBe(sha256(FAMILIES));
    expect(bulk.publicNameOverridesSha256).toBe(NAMES_SHA);
    // families only
    const only = bulkScenario({
      extraInputs: [familiesInput],
      pins: { familiesSha256: sha256(FAMILIES) },
    });
    const noNames = adaptA09Final(only.baseBundle, only.ctx).report.bulk!;
    expect(noNames.familiesSha256).toBe(sha256(FAMILIES));
    expect(noNames).not.toHaveProperty('publicNameOverridesSha256');
  });

  // The hashes below were taken from the code BEFORE 05f3-0 (commit 3aee643d, same synthetic inputs) and are unchanged by it: the adapter output of a
  // strict-only run and of a bulk run without a families or public-name file is byte-identical.
  it('keeps the adapter output of a strict-only run and of a plain bulk run byte-identical to before 05f3-0 (golden shas)', () => {
    const strict = scenario(standardRecords());
    const strictRun = adaptA09Final(strict.bundle, strict.ctx);
    expect(strictRun.report).not.toHaveProperty('bulk');
    expect(sha256(stableJson(strictRun.report))).toBe(
      'f819e36ab2cf309747cd0a8a95978878aef321b8a61f292cd8599a73e260ac9b',
    );
    expect(sha256(stableJson(strictRun.manifests))).toBe(
      'c277d81ffbdf76f52ca5c5b1b8157025f5a5d1b0f45fb8cbf8d8b17abc994ce2',
    );
    const plain = bulkScenario();
    const bulkRun = adaptA09Final(plain.baseBundle, plain.ctx);
    expect(bulkRun.report.bulk).not.toHaveProperty('familiesSha256');
    expect(bulkRun.report.bulk).not.toHaveProperty('publicNameOverridesSha256');
    expect(sha256(stableJson(bulkRun.report))).toBe(
      'd0eaf771f71fe1116f17b6d6d8f52f83fe4d9746c2500f12d4264e6d500da1bc',
    );
    expect(sha256(stableJson(bulkRun.manifests))).toBe(
      '5819c141e7d67bc506dc2ac96b223390bfe9362d7d10d3dda1ba55f1166f89ce',
    );
  });
});

describe('CV2-05f3-0c Dalton tripwires (amended families file)', () => {
  const DALTON = ['B072C8Q9JB', 'B072FVHP11'];
  const OTTOMANS = ['B0DALTONO1', 'B0DALTONO2'];
  const ORIGINAL_KEY = 'puf|dalton ottoman';
  const AMENDED_KEY = 'kanepe|dalton sofa';
  const original = {
    [ORIGINAL_KEY]: [...DALTON, ...OTTOMANS].sort(),
    'sehpa|other': ['B0OTHER001'],
  };
  const amended = {
    [ORIGINAL_KEY]: OTTOMANS,
    [AMENDED_KEY]: DALTON,
    'sehpa|other': ['B0OTHER001'],
  };
  const registry = (families: Record<string, string[]>) =>
    createAboRegistry(families, 'r', { path: 'control/abo-families.json', sha256: sha256('f') });
  const familyOf = (reg: ReturnType<typeof registry>, modelId: string) =>
    reg.families.find((f) => f.members.includes(modelId))!;

  it('the amended file is a legal detachment of the two sofas and puts them in no ottoman family', () => {
    expect(() =>
      assertFamilyAmendment(original, amended, new Set(DALTON), new Set()),
    ).not.toThrow();
    const reg = registry(amended);
    for (const id of DALTON) {
      const family = familyOf(reg, id);
      expect(family.originalKey).toBe(AMENDED_KEY);
      expect(family.originalKey.startsWith('puf|')).toBe(false);
      expect(family.members).toEqual(DALTON);
    }
    expect(reg.families.filter((f) => f.originalKey.startsWith('puf|'))).toHaveLength(1);
    expect(indexRegistry(reg).get(`abo:${DALTON[0]}`)).toBe(familyOf(reg, DALTON[0]!).familyKey);
  });

  it('the original file keeps them in the ottoman family under another productKey (so the two files are told apart)', () => {
    const before = registry(original);
    const after = registry(amended);
    for (const id of DALTON) {
      expect(familyOf(before, id).originalKey).toBe(ORIGINAL_KEY);
      expect(familyOf(before, id).familyKey).not.toBe(familyOf(after, id).familyKey);
    }
    expect(familyOf(before, DALTON[0]!).members).toEqual([...DALTON, ...OTTOMANS].sort());
  });

  // A r4 families file frozen from a report made with the ORIGINAL families carries the ottoman productKey for the sofas; the gate rows of the
  // amended run carry the kanepe key, so the loader refuses it by content, and by derivation when the file names the original families sha.
  const mk = (id: string) => `abo:model:${id}`;
  const row = (modelId: string, productKey: string): AnchorRow => ({
    modelId,
    productKey,
    admitted: true,
    frontFlagged: false,
    distinctImages: 2,
    triangles: 1000,
  });
  const r3: Selection = {
    schemaVersion: 1,
    revision: 'r3',
    sourceArtifacts: [{ path: 'seed.json', sha256: sha256('seed'), kind: 'selection' }],
    records: [{ source: 'abo', modelId: 'B0OTHER001' }],
  };
  const bulk: Selection = {
    schemaVersion: 1,
    revision: 'r4',
    sourceArtifacts: [{ path: 'r3.json', sha256: sha256('r3'), kind: 'selection' }],
    records: [
      { source: 'abo', modelId: 'B0DALTONO1' },
      { source: 'abo', modelId: 'B072C8Q9JB' },
      { source: 'abo', modelId: 'B0OTHER001' },
    ].sort((a, b) => (a.modelId < b.modelId ? -1 : 1)),
  };
  const AMENDED_SHA = sha256('amended families');
  const file = (reg: ReturnType<typeof registry>, familiesSha256: string): SelectionR4Families => ({
    schemaVersion: 1,
    revision: 'r4-families-dalton',
    rule: { text: BULK_ANCHOR_RULE_TEXT },
    derivation: {
      dryRunReportSha256: sha256('run-1 report'),
      candidatesSha256: sha256('candidates'),
      familiesSha256,
    },
    families: [
      {
        productKey: familyOf(reg, 'B0DALTONO1').familyKey,
        anchor: mk('B0DALTONO1'),
        members: OTTOMANS.map(mk),
      },
      {
        productKey: familyOf(reg, 'B072C8Q9JB').familyKey,
        anchor: mk('B072C8Q9JB'),
        members: DALTON.map(mk).sort(),
      },
      {
        productKey: familyOf(reg, 'B0OTHER001').familyKey,
        anchor: mk('B0OTHER001'),
        members: [mk('B0OTHER001')],
      },
    ].sort((a, b) => (a.productKey < b.productKey ? -1 : 1)),
    staged: [],
  });
  const rowsOf = (reg: ReturnType<typeof registry>): AnchorRow[] =>
    [...OTTOMANS, ...DALTON, 'B0OTHER001'].map((id) => row(id, familyOf(reg, id).familyKey));
  const load = (f: SelectionR4Families, reg: ReturnType<typeof registry>, extra: object = {}) => {
    const bytes = Buffer.from(stableJson(f));
    return () =>
      loadSelectionR4Families(bytes, sha256(bytes), {
        bulk,
        r3,
        siblingModelIds: new Set(),
        candidatesSha256: sha256('candidates'),
        dryRunReportSha256: sha256('run-1 report'),
        familiesSha256: AMENDED_SHA,
        reportFamiliesSha256: AMENDED_SHA,
        rows: rowsOf(reg),
        ...extra,
      });
  };

  it('accepts the freeze made from the amended families', () => {
    const reg = registry(amended);
    expect(load(file(reg, AMENDED_SHA), reg)).not.toThrow();
  });

  it('refuses a freeze made from the original families (the sofas inside the ottoman family) by content', () => {
    const reg = registry(amended);
    // grouped by the original families file, the four models are ONE family under the ottoman key
    const originalKey = familyOf(registry(original), 'B0DALTONO1').familyKey;
    const frozenFromOriginal: SelectionR4Families = {
      ...file(reg, AMENDED_SHA),
      families: [
        {
          productKey: originalKey,
          anchor: mk('B0DALTONO1'),
          members: [...DALTON, ...OTTOMANS].map(mk).sort(),
        },
        {
          productKey: familyOf(reg, 'B0OTHER001').familyKey,
          anchor: mk('B0OTHER001'),
          members: [mk('B0OTHER001')],
        },
      ].sort((a, b) => (a.productKey < b.productKey ? -1 : 1)),
    };
    const twoAnchors: Selection = {
      ...bulk,
      records: bulk.records.filter((r) => r.modelId !== 'B072C8Q9JB'),
    };
    expect(load(frozenFromOriginal, reg, { bulk: twoAnchors })).toThrow(
      'selection_r4_member_not_admitted',
    );
  });

  it('refuses a derivation, a pin or a report that names the original families or no families at all', () => {
    const reg = registry(amended);
    const ORIGINAL_SHA = sha256('original families');
    expect(load(file(reg, ORIGINAL_SHA), reg)).toThrow('selection_r4_families_source_mismatch');
    expect(load(file(reg, AMENDED_SHA), reg, { reportFamiliesSha256: ORIGINAL_SHA })).toThrow(
      'selection_r4_families_source_mismatch',
    );
    expect(load(file(reg, AMENDED_SHA), reg, { reportFamiliesSha256: undefined })).toThrow(
      'selection_r4_families_source_mismatch',
    );
    expect(load(file(reg, AMENDED_SHA), reg, { familiesSha256: ORIGINAL_SHA })).toThrow(
      'selection_r4_families_source_mismatch',
    );
  });
});
