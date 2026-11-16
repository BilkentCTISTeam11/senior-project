/**
 * CV2-05f3-1: the pure planner of the wave-1 bulk importer (spec section 7.1). No database, no network, no storage: bytes and snapshots only.
 * The verification chain runs end to end on a real adapter run (`bulkImportScenario`); the planner, canary, chunk and scale tests use a
 * `VerifiedBulkImport` of any size over the real widened roles and real defaults (`syntheticVerified`).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { perfBudget } from './testing/perfBudget';
import {
  assertBulkRun2PinShape,
  BULK_REVIEWED_PINS,
  BULK_ROLES_SHA256,
  BULK_RUN2_PINS,
} from './a09-additions';
import {
  assertBulkAnchorLicence,
  assertBulkPlanBound,
  assertBulkStageCovers,
  BULK_ANCHORS_SCHEMA,
  bindBulkStage,
  bulkAnchorListBytes,
  bulkStageRecord,
  serializeBulkStage,
  assertBulkImportPinsSet,
  assignBulkChunks,
  BULK_CANARY_MAX,
  BULK_CHANGE_NOTICE,
  BULK_CHUNK_PRODUCTS,
  BULK_IMPORT_PINS,
  BULK_VENDOR_SLUG,
  BULK_WIDENED_MOUNTS,
  bulkAssetId,
  bulkChunkWork,
  bulkPlacementCheck,
  BulkImportPlanSchema,
  BulkMetadataRecordSchema,
  deriveBulkAnchorSet,
  deriveBulkMetadata,
  embeddedBulkData,
  loadAssetRevisions,
  planBulkImport,
  selectBulkCanary,
  selectBulkImages,
  summarizeBulkPlan,
  verifyBulkImportInputs,
  type BulkImportPins,
  type BulkStage,
  type BulkInputBytes,
  type BulkSnapshot,
  type CanaryItem,
  type VerifiedBulkImport,
} from './bulk-import';
import { sha256, stableJson } from './identity';
import { anchorRows, familiesUniverseRows, loadSelectionR4Families } from './selection-r4';
import { expectedLiveRules, type PlacementAnchor } from './live-placement';
import type { CatalogRecord } from './schema';
import { BULK_ASSET_REVISIONS_BYTES } from './seed-data';
import { seedSlug, uuid5 } from './seed-import';
import {
  BULK_SYN_DEFAULTS,
  bulkImportScenario,
  jpegFormats,
  syntheticStage,
  REAL_BULK_ROLES,
  REAL_OBJECT_CATEGORIES,
  REAL_REPOSITORY_ROLES,
  syntheticVerified,
} from './testing/bulk-import-synthetic';

const dataFile = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return (error as Error).message;
  }
  return 'no error';
};
const mk = (id: string) => `abo:model:${id}`;
const RUN2 = {
  manifestsSha256: 'ef6fc552ed358143fddbc20ecb5ea7f094ec988b1e9263b84950ee8a71365d11',
  registrySha256: '5ea3f077aa06fc6519b7e7e5227e3835036f6eb2db150c60ec3e654f2041a12d',
  reportSha256: '81a4c038193e9ce314cb1d0435a207d62a54384995b591dde6522883407193ca',
  dryRunReportSha256: '85d37310fe71c8da9f610ad0b96e9d1901d1719031997da981551c8c2eb6d4f8',
} as const;

describe('pins and reviewed data', () => {
  it('ships with every pin set (P1 r4 files and count, P2 run-2 shas); a file that is not the pinned one fails closed', () => {
    expect(BULK_IMPORT_PINS.anchorCount).toBe(4306);
    expect(BULK_IMPORT_PINS.selectionR4BulkSha256).toBe(
      '260d3589fd1527f57202e08c5b4ab5952fd91896d3974cd7069ae1d2a8761e79',
    );
    expect(BULK_IMPORT_PINS.selectionR4FamiliesSha256).toBe(
      '8919a4738fc5024d1e47ecaaa09f7631444d517363a5e4b194d67847e8d62bad',
    );
    for (const [key, sha] of Object.entries(RUN2))
      expect(BULK_IMPORT_PINS[key as keyof typeof RUN2], key).toBe(sha);
    expect(() => assertBulkImportPinsSet()).not.toThrow();
    // Bytes that are not the pinned run 2 are refused at the first pin (the synthetic scenario is not the real run).
    const s = bulkImportScenario();
    expect(code(() => verifyBulkImportInputs(s.bytes, BULK_IMPORT_PINS, s.data))).toBe(
      'input_pin_mismatch:manifests',
    );
    expect(code(() => assertBulkImportPinsSet({ ...BULK_IMPORT_PINS, reportSha256: null }))).toBe(
      'bulk_pins_unset',
    );
    expect(() => assertBulkImportPinsSet(s.pins)).not.toThrow();
  });

  it('the run-2 pins are all null or all sha256 hex (shape guard)', () => {
    expect(() => assertBulkRun2PinShape()).not.toThrow();
    expect(() => assertBulkRun2PinShape(BULK_RUN2_PINS)).not.toThrow();
    const none = {
      manifestsSha256: null,
      registrySha256: null,
      reportSha256: null,
      dryRunReportSha256: null,
    };
    expect(() => assertBulkRun2PinShape(none)).not.toThrow();
    expect(code(() => assertBulkRun2PinShape({ ...BULK_RUN2_PINS, registrySha256: null }))).toBe(
      'bulk_pins_invalid',
    );
    expect(
      code(() => assertBulkRun2PinShape({ ...none, reportSha256: BULK_RUN2_PINS.reportSha256 })),
    ).toBe('bulk_pins_invalid');
    expect(code(() => assertBulkRun2PinShape({ ...BULK_RUN2_PINS, manifestsSha256: 'xyz' }))).toBe(
      'bulk_pins_invalid',
    );
  });

  it('refuses every unset or malformed pin, one at a time', () => {
    const s = bulkImportScenario();
    for (const key of Object.keys(s.pins) as Array<keyof BulkImportPins>) {
      expect(
        code(() => verifyBulkImportInputs(s.bytes, { ...s.pins, [key]: null }, s.data)),
        key,
      ).toBe('bulk_pins_unset');
      expect(
        code(() => verifyBulkImportInputs(s.bytes, { ...s.pins, [key]: 'xyz' }, s.data)),
        key,
      ).toBe('bulk_pins_unset');
    }
    expect(code(() => verifyBulkImportInputs(s.bytes, { ...s.pins, anchorCount: 0 }, s.data))).toBe(
      'bulk_pins_unset',
    );
  });

  it('shares the run-2 pins with the attach path and the reviewed pins with the a09 CLI (one place each)', () => {
    expect(BULK_IMPORT_PINS.manifestsSha256).toBe(BULK_RUN2_PINS.manifestsSha256);
    expect(BULK_IMPORT_PINS.reportSha256).toBe(BULK_RUN2_PINS.reportSha256);
    expect(BULK_IMPORT_PINS.dryRunReportSha256).toBe(BULK_RUN2_PINS.dryRunReportSha256);
    expect(BULK_IMPORT_PINS.familiesSha256).toBe(BULK_REVIEWED_PINS.familiesSha256);
    expect(BULK_IMPORT_PINS.publicNameOverridesSha256).toBe(
      BULK_REVIEWED_PINS.publicNameOverridesSha256,
    );
    expect(BULK_IMPORT_PINS.policySha256).toBe(BULK_REVIEWED_PINS.policySha256);
    expect(BULK_IMPORT_PINS.siblingOfSeededSha256).toBe(BULK_REVIEWED_PINS.siblingOfSeededSha256);
    expect(Object.isFrozen(BULK_IMPORT_PINS)).toBe(true);
  });

  it('BULK_CHANGE_NOTICE equals the change notice of the pinned policy file', () => {
    const raw = dataFile('../../docs/tasks/catalog/cv2-05f-run-20261029/cv2-05f-policy-v3.json');
    expect(sha256(raw)).toBe(BULK_REVIEWED_PINS.policySha256);
    expect((JSON.parse(raw) as { changeNotice: string }).changeNotice).toBe(BULK_CHANGE_NOTICE);
  });

  it('BULK_WIDENED_MOUNTS is exactly the diff of the widened role table against the repository table', () => {
    expect(sha256(dataFile('data/category-roles-bulk-r1.json'))).toBe(BULK_ROLES_SHA256);
    const diff: Record<string, string[]> = {};
    for (const [slug, role] of Object.entries(REAL_BULK_ROLES)) {
      const added = role.mounts.filter((m) => !REAL_REPOSITORY_ROLES[slug]!.mounts.includes(m));
      if (added.length) diff[slug] = added;
    }
    expect(diff).toEqual(BULK_WIDENED_MOUNTS);
  });

  it('the committed asset revisions are an empty, pinned list', () => {
    const loaded = loadAssetRevisions(
      BULK_ASSET_REVISIONS_BYTES,
      BULK_IMPORT_PINS.assetRevisionsSha256,
    );
    expect(loaded.file.assets).toEqual([]);
    expect(loaded.sha256).toBe(BULK_IMPORT_PINS.assetRevisionsSha256);
    expect(sha256(dataFile('data/bulk-asset-revisions-r1.json'))).toBe(loaded.sha256);
    expect(BULK_ASSET_REVISIONS_BYTES).toBe(dataFile('data/bulk-asset-revisions-r1.json'));
    expect(embeddedBulkData().assetRevisions).toBe(BULK_ASSET_REVISIONS_BYTES);
    expect(code(() => loadAssetRevisions('{}', sha256('{}')))).toBe('asset_revisions_invalid');
    expect(code(() => loadAssetRevisions('{}', null))).toBe('bulk_pins_unset');
    expect(code(() => loadAssetRevisions('{} ', sha256('{}')))).toBe(
      'input_pin_mismatch:asset_revisions',
    );
  });
});

describe('verifyBulkImportInputs (a real adapter run)', () => {
  const s = bulkImportScenario();
  const verified = verifyBulkImportInputs(s.bytes, s.pins, s.data);
  const report = () => JSON.parse(s.bytes.report.toString());
  /** Re-pins after a tamper so the pin check passes and the next guard is the one under test. */
  const withReport = (
    mutate: (r: ReturnType<typeof report>) => void,
    over: Partial<typeof s.bytes> = {},
  ) => {
    const r = report();
    mutate(r);
    const bytes = { ...s.bytes, ...over, report: Buffer.from(stableJson(r)) };
    return () => verifyBulkImportInputs(bytes, s.pinsOf(bytes), s.data);
  };

  it('verifies a clean input and returns the anchors, sorted, with their gate facts', () => {
    expect(verified.anchors.map((a) => a.modelKey).sort()).toEqual([
      mk('B0000000A1'),
      mk('B0000000A3'),
    ]);
    const keys = verified.anchors.map((a) => a.productKey);
    expect(keys).toEqual([...keys].sort());
    expect(verified.anchors.every((a) => a.record.source === 'abo' && !a.frontUnscreened)).toBe(
      true,
    );
    expect(verified.anchors.every((a) => a.images.length === 2)).toBe(true);
    expect(verified.hashes.manifests).toBe(s.pins.manifestsSha256);
    expect(verified.hashes.gate).toBe(sha256(stableJson(s.gate)));
    expect(verified.hashes.categoryRoles).toBe(s.gate.categoryRolesSha256);
    // the seeded records of r3 are carried for the read-only seedBound line, never planned
    expect(verified.seeded.map((x) => x.modelKey)).toContain(mk('B000000001'));
    expect(verified.anchors.some((a) => a.modelKey === mk('B000000001'))).toBe(false);
    expect(verified.anchors.some((a) => a.modelKey === mk('B0000000A4'))).toBe(false);
    expect(verified.assetRevisions.size).toBe(0);
  });

  it('an unselected blocked base ABO record is in the manifests but not in the families universe (it must not trip the coverage check)', () => {
    const manifests = JSON.parse(s.bytes.manifests.toString()) as Array<{
      records: Array<{ source: string; modelId: string; selectedSeed: boolean }>;
    }>;
    const stray = manifests.flatMap((m) => m.records).find((r) => r.modelId === 'B000000002')!;
    expect(stray).toMatchObject({ source: 'abo', selectedSeed: false });
    const gateRow = s.gate.records.find((r) => r.id === 'abo:B000000002')!;
    expect(gateRow.admitted).toBe(false);
    const parsed = JSON.parse(s.bytes.manifests.toString());
    const additionsGateIds = JSON.parse(s.bytes.report.toString()).adapter.bulk.gateIds as string[];
    const all = anchorRows(parsed, s.gate);
    const universe = familiesUniverseRows(parsed, s.gate, additionsGateIds, s.data.r3);
    expect(all.some((r) => r.modelId === 'B000000002')).toBe(true);
    expect(universe.some((r) => r.modelId === 'B000000002')).toBe(false);
    // the loader with the unfiltered rows would refuse the very file the a09 CLI wrote
    const ctx = (rows: typeof all) => ({
      bulk: JSON.parse(s.bytes.selectionR4Bulk.toString()),
      r3: s.data.r3,
      siblingModelIds: new Set(['B0000000A4']),
      candidatesSha256: s.pins.candidatesSha256!,
      dryRunReportSha256: s.pins.dryRunReportSha256!,
      familiesSha256: s.pins.familiesSha256!,
      reportFamiliesSha256: s.pins.familiesSha256!,
      rows,
    });
    const load = (rows: typeof all) => () =>
      loadSelectionR4Families(
        s.bytes.selectionR4Families,
        s.pins.selectionR4FamiliesSha256!,
        ctx(rows),
      );
    expect(code(load(all))).toBe('selection_r4_coverage_incomplete');
    expect(code(load(universe))).toBe('no error');
  });

  it('plans the verified anchors of a real adapter run with a stage bound to them', () => {
    const stage = syntheticStage(verified);
    const plan = planBulkImport({ verified, stage, snapshot: openSnapshot(verified) });
    expect(plan.counts).toMatchObject({ CREATE: 2, BLOCK: 0 });
    expect(plan.inputs.stageSha256).toBe(stage.sha256);
    // the stage is for these anchors only
    expect(
      code(() =>
        planBulkImport({ verified: { ...verified, anchors: verified.anchors.slice(1) }, stage }),
      ),
    ).toBe('stage_records_mismatch');
  });

  it('refuses every pin mismatch', () => {
    const tamper = (key: keyof BulkInputBytes) => ({
      ...s.bytes,
      [key]: Buffer.concat([Buffer.from(s.bytes[key]), Buffer.from(' ')]),
    });
    for (const [key, expected] of [
      ['manifests', 'input_pin_mismatch:manifests'],
      ['registry', 'input_pin_mismatch:registry'],
      ['report', 'input_pin_mismatch:report'],
      ['siblingOfSeeded', 'additions_sibling_pin_mismatch'],
      ['selectionR4Bulk', 'selection_r4_pin_mismatch'],
      ['selectionR4Families', 'selection_r4_families_pin_mismatch'],
    ] as const)
      expect(
        code(() => verifyBulkImportInputs(tamper(key), s.pins, s.data)),
        key,
      ).toBe(expected);
  });

  it('requires the report to name the pinned policy, candidates, families, public names and category overrides', () => {
    expect(code(withReport((r) => delete r.adapter.bulk))).toBe('bulk_report_missing');
    expect(code(withReport((r) => (r.adapter.bulk.policySha256 = sha256('other'))))).toBe(
      'bulk_policy_pin_mismatch',
    );
    expect(code(withReport((r) => (r.adapter.bulk.candidatesSha256 = sha256('other'))))).toBe(
      'bulk_candidates_pin_mismatch',
    );
    expect(code(withReport((r) => (r.adapter.bulk.siblingOfSeededSha256 = sha256('other'))))).toBe(
      'input_pin_mismatch:sibling_of_seeded',
    );
    // a report without familiesSha256, or made with the original families, is refused
    expect(code(withReport((r) => delete r.adapter.bulk.familiesSha256))).toBe(
      'bulk_families_pin_mismatch',
    );
    expect(
      code(withReport((r) => (r.adapter.bulk.familiesSha256 = sha256('original families')))),
    ).toBe('bulk_families_pin_mismatch');
    expect(code(withReport((r) => delete r.adapter.bulk.publicNameOverridesSha256))).toBe(
      'bulk_public_names_pin_mismatch',
    );
    expect(code(withReport((r) => delete r.adapter.bulkCategoryOverrides))).toBe(
      'bulk_category_overrides_pin_mismatch',
    );
    expect(code(withReport((r) => (r.adapter.categoryOverrides = null)))).toBe(
      'category_overrides_pin_mismatch',
    );
  });

  it('recomputes the gate with the widened bulk roles, names a report made with another table, and rejects a forged gate', () => {
    // run 2 is gated with the widened table: it verifies against exactly that table
    const bulk = bulkImportScenario({ roles: REAL_BULK_ROLES });
    expect(bulk.gate.categoryRolesSha256).toBe(sha256(stableJson(REAL_BULK_ROLES)));
    expect(() => verifyBulkImportInputs(bulk.bytes, bulk.pins, bulk.data)).not.toThrow();
    // ... and refuses the repository table (a report made with the other table can never recompute equal)
    expect(
      code(() =>
        verifyBulkImportInputs(bulk.bytes, bulk.pins, {
          ...bulk.data,
          roles: REAL_REPOSITORY_ROLES,
        }),
      ),
    ).toBe('bulk_roles_mismatch');
    expect(
      code(() => verifyBulkImportInputs(s.bytes, s.pins, { ...s.data, roles: REAL_BULK_ROLES })),
    ).toBe('bulk_roles_mismatch');
    // with matching roles but a changed gate (the digest is intact): recompute mismatch
    expect(code(withReport((r) => (r.gate.admitted += 1)))).toBe('gate_recompute_mismatch');
  });

  it('refuses a run whose seeded records do not pass the gate (seed_not_admissible)', () => {
    const broken = bulkImportScenario({ admissibleSeed: false });
    expect(broken.gate.seedAdmissible).toBe(false);
    expect(code(() => verifyBulkImportInputs(broken.bytes, broken.pins, broken.data))).toBe(
      'seed_not_admissible',
    );
  });

  it('has no implicit fallback to the embedded asset revisions', () => {
    const { assetRevisions: _omit, ...rest } = s.data;
    void _omit;
    expect(code(() => verifyBulkImportInputs(s.bytes, s.pins, rest as never))).toBe(
      'asset_revisions_missing',
    );
  });

  it('count tripwire: the anchor count frozen with r4', () => {
    expect(code(() => verifyBulkImportInputs(s.bytes, s.pinsOf(s.bytes, 3), s.data))).toBe(
      'bulk_anchor_count_mismatch',
    );
    expect(code(() => verifyBulkImportInputs(s.bytes, s.pinsOf(s.bytes, 1), s.data))).toBe(
      'bulk_anchor_count_mismatch',
    );
  });

  it('a bulk key in the seed category remap is refused (bulk_remap_unexpected); a category without defaults too', () => {
    const key = s.keyOf('B0000000A1');
    expect(
      code(() =>
        verifyBulkImportInputs(s.bytes, s.pins, {
          ...s.data,
          defaults: { ...BULK_SYN_DEFAULTS, categoryRemap: { [key]: 'sehpa' } },
        }),
      ),
    ).toBe('bulk_remap_unexpected');
    expect(
      code(() =>
        verifyBulkImportInputs(s.bytes, s.pins, {
          ...s.data,
          defaults: {
            ...BULK_SYN_DEFAULTS,
            leaves: { 'duvar-rafi': BULK_SYN_DEFAULTS.leaves['duvar-rafi']! },
          },
        }),
      ),
    ).toBe('defaults_category_missing');
  });

  it('a record whose licence change notice is not the compiled notice is refused', () => {
    const bad = bulkImportScenario({ records: { B0000000A1: { changes: 'something else' } } });
    expect(code(() => verifyBulkImportInputs(bad.bytes, bad.pins, bad.data))).toBe(
      'licence_changes_invalid',
    );
  });

  it('keeps up to four distinct images and carries a record with four through', () => {
    const four = bulkImportScenario({ records: { B0000000A1: { imageCount: 4 } } });
    const v = verifyBulkImportInputs(four.bytes, four.pins, four.data);
    expect(v.anchors.find((a) => a.modelKey === mk('B0000000A1'))!.images).toHaveLength(4);
    const five = bulkImportScenario({ records: { B0000000A1: { imageCount: 5 } } });
    const v5 = verifyBulkImportInputs(five.bytes, five.pins, five.data);
    const kept = v5.anchors.find((a) => a.modelKey === mk('B0000000A1'))!;
    expect(kept.images).toHaveLength(4);
    expect(kept.images.map((i) => i.path)).toEqual(
      kept.record.images.slice(0, 4).map((i) => i.path),
    );
  });

  describe('asset revisions (spec 4.12)', () => {
    const base = bulkImportScenario();
    const a1 = base.result.manifests
      .flatMap((m) => m.records)
      .find((r) => r.modelId === 'B0000000A1')!;
    const entry = (over: object = {}) => ({
      modelKey: mk('B0000000A1'),
      rev: 2,
      primarySha256: a1.primary!.sha256,
      mobileSha256: (a1.mobile as { sha256: string }).sha256,
      ...over,
    });
    const run = (assets: ReturnType<typeof entry>[]) => {
      const sc = bulkImportScenario({ assetRevisions: assets });
      return () => verifyBulkImportInputs(sc.bytes, sc.pins, sc.data);
    };
    it('rev 1 keys stay unchanged; rev 2 changes only the listed asset keys', () => {
      const plain = deriveBulkMetadata(verified, jpegFormats(verified)).metadata.records;
      const sc = bulkImportScenario({ assetRevisions: [entry()] });
      const v2 = verifyBulkImportInputs(sc.bytes, sc.pins, sc.data);
      expect(v2.assetRevisions.get(mk('B0000000A1'))).toBe(2);
      const revised = deriveBulkMetadata(v2, jpegFormats(v2)).metadata.records;
      for (const r of revised) {
        const old = plain.find((p) => p.modelKey === r.modelKey)!;
        if (r.modelKey === mk('B0000000A1')) {
          expect(r.assetRevision).toBe(2);
          expect(r.ids.assetId).toBe(uuid5(`${mk('B0000000A1')}:asset:2`));
          expect(r.ids.assetId).not.toBe(old.ids.assetId);
          expect(r.primary.key).not.toBe(old.primary.key);
          expect(r.mobile.key).not.toBe(old.mobile.key);
          // product, images and every other field of the record stay
          expect(r.ids.productId).toBe(old.ids.productId);
          expect(r.images.map((i) => i.key)).toEqual(old.images.map((i) => i.key));
          expect(r.recordSha256).toBe(old.recordSha256);
        } else {
          expect(r).toEqual(old);
          expect(r.assetRevision).toBe(1);
          expect(r.ids.assetId).toBe(uuid5(`${r.modelKey}:asset:1`));
        }
      }
      expect(bulkAssetId('x')).toBe(uuid5('x:asset:1'));
    });
    it('refuses a sha that is not the record, a model that is not an anchor, an unsorted or invalid file', () => {
      expect(code(run([entry({ primarySha256: sha256('other') })]))).toBe(
        'asset_revision_sha_mismatch',
      );
      expect(code(run([entry({ mobileSha256: sha256('other') })]))).toBe(
        'asset_revision_sha_mismatch',
      );
      expect(code(run([entry({ modelKey: mk('B000000001') })]))).toBe(
        'asset_revision_unknown_model',
      );
      expect(code(run([entry({ rev: 1 })]))).toBe('asset_revisions_invalid');
      // unsorted (or duplicated) models are refused by the loader before any record is looked at
      const file = (assets: object[]) => {
        const bytes = stableJson({ schemaVersion: 1, revision: 'x', assets });
        return () => loadAssetRevisions(bytes, sha256(bytes));
      };
      const row = (modelKey: string) => ({
        modelKey,
        rev: 2,
        reason: 'x',
        primarySha256: sha256('p'),
        mobileSha256: sha256('m'),
      });
      expect(code(file([row(mk('B2')), row(mk('B1'))]))).toBe('asset_revisions_unsorted');
      expect(code(file([row(mk('B1')), row(mk('B1'))]))).toBe('asset_revisions_unsorted');
      expect(code(file([row(mk('B1')), row(mk('B2'))]))).toBe('no error');
    });
  });
});

describe('stage and export index are bound into the plan (05f3-2, spec 4.1)', () => {
  const v = syntheticVerified(12);
  const bound = syntheticStage(v);
  const snapshot = openSnapshot(v);
  const plan = planBulkImport({ verified: v, stage: bound, snapshot });
  const mutated = (mutate: (stage: BulkStage) => void) => syntheticStage(v, undefined, mutate);

  it('the plan names the sha of the canonical stage bytes and of the export index, and both move the plan sha', () => {
    expect(plan.inputs.stageSha256).toBe(bound.sha256);
    expect(plan.inputs.stageSha256).toBe(sha256(serializeBulkStage(bound.stage)));
    expect(plan.inputs.exportIndexSha256).toBe(bound.exportIndexSha256);
    // a different export index
    const otherIndex = syntheticStage(v, sha256('another index'));
    expect(planBulkImport({ verified: v, stage: otherIndex, snapshot }).planSha256).not.toBe(
      plan.planSha256,
    );
    // the height map insertRecord stores is covered: one cell differs -> another stage sha -> another plan sha
    const key = v.anchors[0]!.modelKey;
    const heights = mutated((stage) => {
      stage.records[key]!.heightMap.min[0] = 0.1;
      stage.records[key]!.heightMap.max[0] = 0.2;
    });
    expect(heights.sha256).not.toBe(bound.sha256);
    expect(planBulkImport({ verified: v, stage: heights, snapshot }).planSha256).not.toBe(
      plan.planSha256,
    );
    // so are the measured bounds and the decoded image formats
    expect(
      mutated((stage) => {
        stage.records[key]!.primary.bounds.max[1] += 1e-7;
      }).sha256,
    ).not.toBe(bound.sha256);
    expect(
      mutated((stage) => {
        const first = Object.keys(stage.imageFormats)[0]!;
        stage.imageFormats[first] = 'png';
      }).sha256,
    ).not.toBe(bound.sha256);
  });

  it('a plan without a stage, with a stage whose sha is not its content, or for other anchors is refused', () => {
    expect(code(() => planBulkImport({ verified: v, snapshot } as never))).toBe(
      'stage_binding_missing',
    );
    expect(
      code(() => planBulkImport({ verified: v, stage: { ...bound, sha256: 'x' }, snapshot })),
    ).toBe('stage_binding_missing');
    expect(
      code(() =>
        planBulkImport({ verified: v, stage: { ...bound, exportIndexSha256: '' }, snapshot }),
      ),
    ).toBe('stage_binding_missing');
    expect(
      code(() =>
        planBulkImport({ verified: v, stage: { ...bound, sha256: sha256('stale') }, snapshot }),
      ),
    ).toBe('stage_binding_mismatch');
    const other = syntheticVerified(13);
    expect(code(() => planBulkImport({ verified: other, stage: bound, snapshot }))).toBe(
      'stage_records_mismatch',
    );
  });

  it('assertBulkStageCovers refuses another export index, other inputs and facts that differ from the manifest', () => {
    const key = v.anchors[0]!.modelKey;
    const refuse = (mutate: (stage: BulkStage) => void) =>
      code(() => planBulkImport({ verified: v, stage: mutated(mutate), snapshot }));
    expect(
      code(() =>
        assertBulkStageCovers(v, bound.stage, sha256('not the index the stage was measured from')),
      ),
    ).toBe('stage_inputs_mismatch');
    expect(refuse((st) => (st.inputs.manifestsSha256 = sha256('x')))).toBe('stage_inputs_mismatch');
    expect(refuse((st) => delete st.records[key])).toBe('stage_records_mismatch');
    expect(
      refuse((st) => (st.records['abo:model:extra'] = structuredClone(st.records[key]!))),
    ).toBe('stage_records_mismatch');
    expect(refuse((st) => (st.records[key]!.primary.sha256 = sha256('swapped')))).toBe(
      'stage_record_mismatch',
    );
    expect(refuse((st) => (st.records[key]!.mobile.bytes += 1))).toBe('stage_record_mismatch');
    expect(refuse((st) => (st.records[key]!.primary.triangles += 1))).toBe('stage_record_mismatch');
    expect(refuse((st) => (st.records[key]!.primary.bounds.min[0] -= 1e-3))).toBe(
      'stage_bounds_mismatch',
    );
    expect(refuse((st) => (st.records[key]!.mobile.bounds.max[2] += 1e-3))).toBe(
      'stage_bounds_mismatch',
    );
    // a float difference inside 1e-6 is a measurement, not a different file
    expect(refuse((st) => (st.records[key]!.primary.bounds.max[1] += 5e-7))).toBe('no error');
    expect(refuse((st) => delete st.imageFormats[Object.keys(st.imageFormats)[0]!])).toBe(
      'stage_image_formats_mismatch',
    );
    expect(refuse((st) => (st.imageFormats[sha256('extra image')] = 'jpeg'))).toBe(
      'stage_image_formats_mismatch',
    );
  });

  it('the canonical stage encoding is stableJson content in a compact form (same value, same key order)', () => {
    const compact = serializeBulkStage(bound.stage);
    expect(JSON.parse(compact)).toEqual(JSON.parse(stableJson(bound.stage)));
    expect(compact.endsWith('\n')).toBe(true);
    expect(compact.trimEnd()).not.toContain('\n');
    expect(compact.length).toBeLessThan(stableJson(bound.stage).length);
    expect(Object.keys(JSON.parse(compact).records)).toEqual(
      Object.keys(JSON.parse(stableJson(bound.stage)).records),
    );
  });

  it('bindBulkStage accepts only the canonical bytes of a stage that covers the anchors', () => {
    const bytes = serializeBulkStage(bound.stage);
    const ok = bindBulkStage(bytes, bound.exportIndexSha256, v);
    expect(ok.sha256).toBe(bound.sha256);
    expect(ok.stage).toEqual(bound.stage);
    expect(planBulkImport({ verified: v, stage: ok, snapshot }).planSha256).toBe(plan.planSha256);
    // the same content in another encoding has another sha256 and is refused
    expect(
      code(() => bindBulkStage(JSON.stringify(bound.stage, null, 2), bound.exportIndexSha256, v)),
    ).toBe('stage_not_canonical');
    expect(code(() => bindBulkStage('{}', bound.exportIndexSha256, v))).toBe('stage_invalid');
    expect(
      code(() =>
        bindBulkStage(
          bytes.replace('"schemaVersion":1', '"schemaVersion":2'),
          bound.exportIndexSha256,
          v,
        ),
      ),
    ).toBe('stage_invalid');
    expect(code(() => bindBulkStage(bytes, bound.exportIndexSha256 + 'x', v))).toBe(
      'stage_binding_missing',
    );
    expect(code(() => bindBulkStage(bytes, sha256('another index'), v))).toBe(
      'stage_inputs_mismatch',
    );
    expect(code(() => bindBulkStage(bytes, bound.exportIndexSha256, syntheticVerified(13)))).toBe(
      'stage_records_mismatch',
    );
  });

  it('apply contract: a plan without the two shas, or for other measurements, is refused', () => {
    expect(() => assertBulkPlanBound(plan, bound)).not.toThrow();
    const stripped = (drop: 'stageSha256' | 'exportIndexSha256') => {
      const inputs: Record<string, unknown> = { ...plan.inputs };
      delete inputs[drop];
      return { ...plan, inputs };
    };
    for (const drop of ['stageSha256', 'exportIndexSha256'] as const) {
      expect(
        code(() => assertBulkPlanBound(stripped(drop), bound)),
        drop,
      ).toBe('plan_stage_unbound');
      // and the plan schema itself no longer parses such a plan
      expect(BulkImportPlanSchema.safeParse(stripped(drop)).success, drop).toBe(false);
    }
    expect(code(() => assertBulkPlanBound({}, bound))).toBe('plan_stage_unbound');
    expect(code(() => assertBulkPlanBound(null, bound))).toBe('plan_stage_unbound');
    const heights = mutated((stage) => {
      stage.records[v.anchors[0]!.modelKey]!.heightMap.min[3] = 0;
      stage.records[v.anchors[0]!.modelKey]!.heightMap.max[3] = 1;
    });
    expect(code(() => assertBulkPlanBound(plan, heights))).toBe('plan_stage_mismatch');
    expect(code(() => assertBulkPlanBound(plan, syntheticStage(v, sha256('other index'))))).toBe(
      'plan_stage_mismatch',
    );
  });

  it('bulkStageRecord hands insertRecord the height map and measured bounds of an anchor, and refuses a stranger', () => {
    const a = v.anchors[2]!;
    const record = bulkStageRecord(bound, a.modelKey);
    expect(record.heightMap.n).toBe(16);
    expect(record.primary.bounds).toEqual(a.record.primary!.bounds);
    expect(record.mobile.sha256).toBe((a.record.mobile as { sha256: string }).sha256);
    expect(code(() => bulkStageRecord(bound, 'abo:model:nobody'))).toBe('stage_record_missing');
    expect(code(() => bulkStageRecord(bound, 'constructor'))).toBe('stage_record_missing');
  });

  it('the anchor list the exporter reads is the sorted ABO model ids, one JSON line', () => {
    const bytes = bulkAnchorListBytes(v);
    const parsed = JSON.parse(bytes) as { modelIds: string[]; schema: string };
    expect(bytes.endsWith('}\n')).toBe(true);
    expect(bytes.trimEnd()).not.toContain('\n');
    expect(parsed.schema).toBe(BULK_ANCHORS_SCHEMA);
    expect(parsed.modelIds).toEqual(v.anchors.map((a) => a.record.modelId).sort());
    expect(bulkAnchorListBytes({ anchors: [...v.anchors].reverse() })).toBe(bytes);
  });
});

describe('anchor set rules (spec 4.2.4)', () => {
  const s = bulkImportScenario();
  const r3 = s.data.r3;
  const r4 = JSON.parse(s.bytes.selectionR4Bulk.toString());
  const families = s.families;
  const gateRows = new Map(s.gate.records.map((r) => [r.id, r]));
  const base = {
    r4,
    r3,
    families,
    gateRows,
    additionsGateIds: new Set(
      (JSON.parse(s.bytes.report.toString()).adapter.bulk.gateIds as string[]) ?? [],
    ),
    siblingModelIds: new Set(['B0000000A4']),
  };
  const run =
    (over: Partial<typeof base> = {}) =>
    () =>
      deriveBulkAnchorSet({ ...base, ...over });

  it('is the r4 records minus the r3 records, sorted by productKey', () => {
    const set = run()();
    expect(set.map((a) => a.modelId).sort()).toEqual(['B0000000A1', 'B0000000A3']);
    expect(set.map((a) => a.productKey)).toEqual([...set.map((a) => a.productKey)].sort());
  });
  it('an r3 (seeded) record is never an anchor, even when the file lists its family', () => {
    expect(run()().some((a) => a.modelId === 'B000000001')).toBe(false);
  });
  it('refuses a selected model that is not the anchor of a family', () => {
    const f = {
      ...families,
      families: families.families.filter((x) => x.anchor !== mk('B0000000A3')),
    };
    expect(code(run({ families: f }))).toBe('anchor_not_family_anchor');
  });
  it('refuses an anchor that is not an ABO record of the additions bundle', () => {
    expect(code(run({ additionsGateIds: new Set(['abo:B0000000A1']) }))).toBe(
      'anchor_not_in_additions',
    );
  });
  it('refuses a sibling of a seeded family', () => {
    expect(code(run({ siblingModelIds: new Set(['B0000000A3']) }))).toBe(
      'anchor_is_sibling_of_seeded',
    );
  });
  it('refuses a blocked record', () => {
    const rows = new Map(gateRows);
    rows.set('abo:B0000000A3', { ...rows.get('abo:B0000000A3')!, admitted: false });
    expect(code(run({ gateRows: rows }))).toBe('anchor_not_admitted');
    const missing = new Map(gateRows);
    missing.delete('abo:B0000000A3');
    expect(code(run({ gateRows: missing }))).toBe('anchor_not_admitted');
  });
  it('refuses two models of one productKey and a non-ABO addition', () => {
    const f = {
      ...families,
      families: families.families.map((x) =>
        x.anchor === mk('B0000000A3')
          ? {
              ...x,
              productKey: families.families.find((y) => y.anchor === mk('B0000000A1'))!.productKey,
            }
          : x,
      ),
    };
    expect(code(run({ families: f }))).toBe('multi_model_family_unsupported');
    const odd = {
      ...r4,
      records: [...r4.records, { source: 'renoda-sam3d', modelId: 'zzz' }],
    };
    expect(code(run({ r4: odd }))).toBe('anchor_not_abo');
  });
});

describe('licence checks (spec 4.6)', () => {
  const s = bulkImportScenario();
  const verified = verifyBulkImportInputs(s.bytes, s.pins, s.data);
  const anchor = verified.anchors[0]!;
  const row = s.gate.records.find((r) => r.id === `abo:${anchor.record.modelId}`)!;
  const clone = (mutate: (r: CatalogRecord) => void): CatalogRecord => {
    const copy = structuredClone(anchor.record);
    mutate(copy);
    return copy;
  };
  const check = (record: CatalogRecord, info: readonly { code: string }[] = row.information) =>
    code(() => assertBulkAnchorLicence(record, info as never, BULK_SYN_HASHES_POLICY));
  const BULK_SYN_HASHES_POLICY = verified.hashes.policy;

  it('accepts the real record and returns its images', () => {
    expect(() =>
      assertBulkAnchorLicence(anchor.record, row.information, BULK_SYN_HASHES_POLICY),
    ).not.toThrow();
    expect(row.information.some((i) => i.code === 'numeric_gate_only')).toBe(true);
  });
  it('refuses a wrong model licence id, author or change notice', () => {
    expect(check(clone((r) => (r.modelProvenance!.licence.id = 'CC-BY-SA-4.0')))).toBe(
      'licence_id_invalid',
    );
    expect(check(clone((r) => (r.modelProvenance!.licence.author = 'Someone')))).toBe(
      'licence_author_invalid',
    );
    expect(check(clone((r) => (r.modelProvenance!.licence.changes = 'edited by hand')))).toBe(
      'licence_changes_invalid',
    );
  });
  it('refuses an appearance attestation and a missing numeric-gate marker', () => {
    expect(
      check(
        clone((r) => {
          r.modelProvenance!.appearance = { value: 'x', artifactSha256: sha256('x') } as never;
        }),
      ),
    ).toBe('licence_appearance_present');
    expect(check(anchor.record, [])).toBe('licence_marker_missing');
    expect(
      check(anchor.record, [
        {
          code: 'numeric_gate_only',
          profile: 'bulk-abo-1',
          policySha256: sha256('other policy'),
        } as never,
      ]),
    ).toBe('licence_marker_missing');
  });
  it('refuses an image licence that differs from the model licence, and an incomplete licence', () => {
    expect(check(clone((r) => (r.images[0]!.licence!.changes = 'other')))).toBe(
      'licence_image_mismatch',
    );
    expect(check(clone((r) => (r.images[1]!.licence!.author = 'other')))).toBe(
      'licence_image_mismatch',
    );
    expect(check(clone((r) => (r.images[0]!.licence!.id = 'CC0-1.0')))).toBe(
      'licence_image_mismatch',
    );
    expect(check(clone((r) => delete r.images[0]!.licence))).toBe('licence_incomplete');
    expect(check(clone((r) => (r.modelProvenance!.licence.attribution = '')))).toBe(
      'licence_incomplete',
    );
  });
});

describe('images (spec 4.5)', () => {
  const image = (sha: string, i = 0) =>
    ({
      path: `img/${i}.jpg`,
      sha256: sha,
      bytes: 10,
      width: 10,
      height: 10,
      role: 'catalogue_photo',
    }) as never;
  const imgs = (shas: string[]) => shas.map((sha, i) => image(sha, i));
  const shaOf = (n: number) => sha256(`img-${n}`);

  it('keeps the first up to four distinct images in record order', () => {
    const kept = (n: number) =>
      selectBulkImages(imgs(Array.from({ length: n }, (_, i) => shaOf(i))));
    expect(kept(1)).toHaveLength(1);
    expect(kept(2)).toHaveLength(2);
    expect(kept(4)).toHaveLength(4);
    expect(kept(5).map((i) => i.sha256)).toEqual([0, 1, 2, 3].map(shaOf));
  });
  it('a repeated sha counts once (distinct images, record order, first occurrence)', () => {
    const kept = selectBulkImages(
      imgs([shaOf(0), shaOf(0), shaOf(1), shaOf(0), shaOf(2), shaOf(3), shaOf(4)]),
    );
    expect(kept.map((i) => i.sha256)).toEqual([0, 1, 2, 3].map(shaOf));
    expect(selectBulkImages(imgs([shaOf(0), shaOf(0)]))).toHaveLength(1);
  });
  it('fewer than two distinct images is a BLOCK image_set_insufficient, everything else still plans', () => {
    const v = syntheticVerified(6, { images: (i) => (i === 2 ? 1 : 2) });
    const plan = planBulkImport({
      verified: v,
      stage: syntheticStage(v),
      snapshot: openSnapshot(v),
    });
    const blocked = plan.records.filter((r) => r.code === 'image_set_insufficient');
    expect(blocked).toHaveLength(1);
    expect(blocked[0]!.class).toBe('BLOCK');
    expect(blocked[0]!.objectKeys.images).toEqual([]);
    expect({
      primary: blocked[0]!.objectKeys.primary,
      mobile: blocked[0]!.objectKeys.mobile,
    }).toEqual({
      primary: `products/${blocked[0]!.productId}/assets/${blocked[0]!.assetId}.glb`,
      mobile: `products/${blocked[0]!.productId}/assets/${blocked[0]!.assetId}.mobile.glb`,
    });
    expect(plan.counts).toEqual({ CREATE: 5, NOOP: 0, CONFLICT: 0, BLOCK: 1 });
    // nothing of the blocked anchor is uploaded
    expect(plan.uploadPlan.some((o) => o.key.includes(blocked[0]!.productId))).toBe(false);
    const derived = deriveBulkMetadata(v, jpegFormats(v));
    expect(derived.unplannable).toEqual([
      {
        productKey: blocked[0]!.productKey,
        modelKey: blocked[0]!.modelKey,
        code: 'image_set_insufficient',
      },
    ]);
    expect(derived.metadata.records).toHaveLength(5);
  });
  it('an image format that is not jpeg, png or webp is image_format_unsupported', () => {
    const v = syntheticVerified(2);
    expect(code(() => deriveBulkMetadata(v, {}))).toBe('image_format_unsupported');
    expect(
      code(() =>
        deriveBulkMetadata(
          v,
          Object.fromEntries(Object.keys(jpegFormats(v)).map((k) => [k, 'gif'])),
        ),
      ),
    ).toBe('image_format_unsupported');
  });
  it('the metadata record carries 2..4 images, the real vendor and the provenance block', () => {
    const v = syntheticVerified(8);
    const { metadata } = deriveBulkMetadata(v, jpegFormats(v));
    for (const r of metadata.records) {
      expect(BulkMetadataRecordSchema.safeParse(r).success).toBe(true);
      expect(r.images.length).toBeGreaterThanOrEqual(2);
      expect(r.images.length).toBeLessThanOrEqual(4);
      expect(r.ids.imageIds).toHaveLength(r.images.length);
      expect(r.vendorSlug).toBe(BULK_VENDOR_SLUG);
      expect(r.provenance).toMatchObject({
        profile: 'bulk-abo-1',
        front: 'numeric_front_screen_v1',
        appearance: 'not_reviewed',
      });
      expect(r.licence.appearance).toBeNull();
      expect(r.slug).toBe(seedSlug(r.publicName, r.productKey));
    }
    expect(metadata.derivedFrom.manifestPartSha256).toBe(sha256(stableJson(metadata.records)));
    // 2 photos is not an image count the seed schema would accept; 5 is not ours
    expect(
      BulkMetadataRecordSchema.safeParse({
        ...metadata.records[0]!,
        images: [
          ...metadata.records[0]!.images,
          ...metadata.records[0]!.images,
          ...metadata.records[0]!.images,
        ],
      }).success,
    ).toBe(false);
  });
});

/** A snapshot every anchor of `v` can be created against, with live rules equal to the widened roles (no narrowings). */
function openSnapshot(v: VerifiedBulkImport, over: Partial<BulkSnapshot> = {}): BulkSnapshot {
  const categories: Record<string, { leaf: boolean; active: boolean }> = {};
  const placementRules: Record<string, ('FLOOR' | 'WALL' | 'CEILING' | 'SURFACE')[]> = {};
  for (const a of v.anchors) {
    categories[a.record.categorySlug] = { leaf: true, active: true };
    placementRules[a.record.categorySlug] = v.roles[a.record.categorySlug]!.mounts.map(
      (m) => m.toUpperCase() as 'FLOOR',
    );
  }
  return {
    categories,
    placementRules,
    vendorFreePlan: true,
    boundProducts: {},
    boundModels: {},
    productIds: [],
    productSlugs: [],
    vendors: { [BULK_VENDOR_SLUG]: 'bound' },
    ...over,
  };
}

describe('planBulkImport', () => {
  const v = syntheticVerified(60);
  const stage = syntheticStage(v);
  const snapshot = openSnapshot(v);
  const plan = planBulkImport({ verified: v, stage, snapshot });
  const record = (i: number) => plan.records.find((r) => r.modelKey === v.anchors[i]!.modelKey)!;

  it('creates every anchor against a healthy snapshot; the plan parses and carries the chunk of every record', () => {
    expect(BulkImportPlanSchema.safeParse(plan).success).toBe(true);
    expect(plan.counts).toEqual({ CREATE: 60, NOOP: 0, CONFLICT: 0, BLOCK: 0 });
    expect(plan.vendor).toMatchObject({ slug: BULK_VENDOR_SLUG, state: 'bound' });
    expect(plan.records.map((r) => r.productKey)).toEqual(
      [...plan.records.map((r) => r.productKey)].sort(),
    );
    expect(new Set(plan.records.map((r) => r.slug)).size).toBe(60);
    // objects = primary + mobile + k images, sorted, no duplicates
    const objects = plan.records.reduce((n, r) => n + 2 + r.objectKeys.images.length, 0);
    expect(plan.uploadPlan).toHaveLength(objects);
    expect(plan.uploadPlan.map((o) => o.key)).toEqual(
      [...plan.uploadPlan.map((o) => o.key)].sort(),
    );
    expect(plan.uploadPlanSha256).toBe(sha256(stableJson(plan.uploadPlan)));
    for (const r of plan.records) {
      expect(r.objectKeys.primary).toBe(`products/${r.productId}/assets/${r.assetId}.glb`);
      expect(r.objectKeys.mobile).toBe(`products/${r.productId}/assets/${r.assetId}.mobile.glb`);
      expect(r.objectKeys.images.length).toBeGreaterThanOrEqual(2);
      expect(r.objectKeys.images.length).toBeLessThanOrEqual(4);
    }
    // the per-chunk object and byte totals add up to the plan's
    expect(plan.chunks.reduce((n, c) => n + c.objects, 0)).toBe(plan.uploadPlan.length);
    expect(plan.chunks.reduce((n, c) => n + c.bytes, 0)).toBe(
      plan.uploadPlan.reduce((n, o) => n + o.bytes, 0),
    );
  });

  it('strict placement: a live rule without the anchor BLOCKs even when the widened roles allow it', () => {
    const widened = v.anchors.find((a) =>
      BULK_WIDENED_MOUNTS[a.record.categorySlug]?.includes(a.record.mount),
    )!;
    expect(v.roles[widened.record.categorySlug]!.mounts).toContain(widened.record.mount);
    const category = widened.record.categorySlug;
    const unwidened = openSnapshot(v, {
      placementRules: {
        ...snapshot.placementRules,
        [category]: REAL_REPOSITORY_ROLES[category]!.mounts.map((m) => m.toUpperCase() as 'FLOOR'),
      },
    });
    const before = planBulkImport({ verified: v, stage, snapshot: unwidened });
    const hit = before.records.find((r) => r.modelKey === widened.modelKey)!;
    expect(hit).toMatchObject({ class: 'BLOCK', code: 'placement_anchor_not_allowed' });
    // every other anchor of the category on an unwidened mount still creates
    expect(before.counts.BLOCK).toBe(
      before.records.filter(
        (r) => r.categorySlug === category && BULK_WIDENED_MOUNTS[category]?.includes(r.mount),
      ).length,
    );
    // after 05f3a the same anchor creates
    expect(record(v.anchors.indexOf(widened))).toMatchObject({ class: 'CREATE' });
  });

  it('placementMigration is only a message: it never changes the plan or its sha', () => {
    const base = planBulkImport({ verified: v, stage, snapshot });
    for (const placementMigration of ['present', 'absent'] as const) {
      const other = planBulkImport({
        verified: v,
        stage,
        snapshot: { ...snapshot, placementMigration },
      });
      expect(other.planSha256).toBe(base.planSha256);
    }
    expect(
      summarizeBulkPlan(base, v, { ...snapshot, placementMigration: 'absent' }).placementMigration,
    ).toBe('absent');
    expect(summarizeBulkPlan(base).placementMigration).toBe('unknown');
  });

  it('BLOCKs on an unbound vendor, an unusable category, a missing free plan or a missing rule', () => {
    const codes = (over: Partial<BulkSnapshot>) =>
      new Set(
        planBulkImport({
          verified: v,
          stage,
          snapshot: { ...snapshot, ...over },
        }).records.map((r) => r.code),
      );
    expect(codes({ vendors: {} })).toEqual(new Set(['bulk_vendor_not_bound']));
    expect(codes({ vendors: { [BULK_VENDOR_SLUG]: 'unbound' } })).toEqual(
      new Set(['bulk_vendor_not_bound']),
    );
    expect(codes({ vendorFreePlan: false })).toEqual(new Set(['plan_vendor_free_missing']));
    expect(codes({ categories: {} })).toEqual(new Set(['category_unusable']));
    expect(codes({ placementRules: {} })).toEqual(new Set(['placement_rule_missing']));
    // an empty target (no snapshot at all) blocks everything and writes nothing
    const empty = planBulkImport({ verified: v, stage });
    expect(empty.counts.CREATE).toBe(0);
    expect(empty.counts.BLOCK).toBe(60);
  });

  it('two anchors deriving the same slug BLOCK the plan before any live comparison', () => {
    const pair = [
      'abo:family:41e3da52099046e7317de9974ae8fcc5',
      'abo:family:67d3abfcbaac011b7723aa32bdc94445',
    ];
    const dup = syntheticVerified(6, {
      productKey: (i) => pair[i] ?? undefined,
      publicName: (i) => (i < 2 ? 'Same Name' : `Name ${i}`),
    });
    expect(
      new Set(dup.anchors.slice(0, 2).map((a) => seedSlug(a.publicName, a.productKey))).size,
    ).toBe(1);
    const p = planBulkImport({
      verified: dup,
      stage: syntheticStage(dup),
      snapshot: openSnapshot(dup),
    });
    expect(p.records.filter((r) => r.code === 'slug_duplicate_in_plan')).toHaveLength(2);
    expect(p.counts).toMatchObject({ BLOCK: 2, CREATE: 4 });
    // before any live comparison: with a taken slug it is still the duplicate that is reported
    const taken = planBulkImport({
      verified: dup,
      stage: syntheticStage(dup),
      snapshot: openSnapshot(dup, { productSlugs: [seedSlug('Same Name', pair[0]!)] }),
    });
    expect(taken.records.filter((r) => r.code === 'slug_duplicate_in_plan')).toHaveLength(2);
  });

  it('classifies NOOP and CONFLICT like the seed planner', () => {
    const a = v.anchors[3]!;
    const r = record(3);
    const bound = (over: Partial<BulkSnapshot> = {}) =>
      planBulkImport({
        verified: v,
        stage,
        snapshot: openSnapshot(v, {
          boundProducts: { [a.productKey]: { productId: r.productId } },
          boundModels: { [a.modelKey]: { productKey: a.productKey, recordSha256: r.recordSha256 } },
          ...over,
        }),
      }).records.find((x) => x.modelKey === a.modelKey)!;
    expect(bound()).toMatchObject({ class: 'NOOP', code: null });
    expect(
      bound({
        boundModels: { [a.modelKey]: { productKey: a.productKey, recordSha256: sha256('edited') } },
      }),
    ).toMatchObject({ class: 'CONFLICT', code: 'source_revision_changed' });
    expect(
      bound({ boundProducts: { [a.productKey]: { productId: uuid5('other') } } }),
    ).toMatchObject({
      class: 'CONFLICT',
      code: 'binding_inconsistent',
    });
    expect(
      bound({
        boundModels: {
          [a.modelKey]: { productKey: a.productKey, recordSha256: r.recordSha256 },
          'abo:model:sibling': { productKey: a.productKey, recordSha256: sha256('s') },
        },
      }),
    ).toMatchObject({ class: 'CONFLICT', code: 'family_has_unseen_child' });
    const free = (over: Partial<BulkSnapshot>) =>
      planBulkImport({
        verified: v,
        stage,
        snapshot: openSnapshot(v, over),
      }).records.find((x) => x.modelKey === a.modelKey)!;
    expect(free({ productIds: [r.productId] })).toMatchObject({
      class: 'CONFLICT',
      code: 'id_taken',
    });
    expect(free({ productSlugs: [r.slug] })).toMatchObject({
      class: 'CONFLICT',
      code: 'slug_taken',
    });
  });

  it('chunks are a pure function of the frozen anchor set: any snapshot, any class, the same chunks', () => {
    const chunkOf = (p: typeof plan) =>
      Object.fromEntries(p.records.map((x) => [x.productKey, x.chunk]));
    const reference = chunkOf(plan);
    // an empty target (everything BLOCK), a half-created target (NOOPs), conflicts: the chunk of every record never moves
    const noops = Object.fromEntries(
      v.anchors.slice(0, 30).map((a) => [a.productKey, { productId: uuid5(a.productKey) }]),
    );
    const models = Object.fromEntries(
      v.anchors.slice(0, 30).map((a) => [
        a.modelKey,
        {
          productKey: a.productKey,
          recordSha256: plan.records.find((x) => x.modelKey === a.modelKey)!.recordSha256,
        },
      ]),
    );
    const variants = [
      planBulkImport({ verified: v, stage }),
      planBulkImport({
        verified: v,
        stage,
        snapshot: openSnapshot(v, { boundProducts: noops, boundModels: models }),
      }),
      planBulkImport({
        verified: v,
        stage,
        snapshot: openSnapshot(v, { productSlugs: plan.records.slice(0, 10).map((x) => x.slug) }),
      }),
    ];
    for (const p of variants) expect(chunkOf(p)).toEqual(reference);
    // chunk 0 = the canary, the rest in productKey order in chunks of at most 500
    expect(plan.chunks[0]).toMatchObject({ index: 0, canary: true });
    expect(
      plan.records
        .filter((x) => x.chunk === 0)
        .map((x) => x.productKey)
        .sort(),
    ).toEqual(plan.canary.productKeys);
    const rest = assignBulkChunks(['b', 'a', 'c', 'd', 'e'], new Set(['c']), 2);
    expect([...rest]).toEqual([
      ...new Map([
        ['c', 0],
        ['a', 1],
        ['b', 1],
        ['d', 2],
        ['e', 2],
      ]),
    ]);
    expect(BULK_CHUNK_PRODUCTS).toBe(500);
  });

  it('a record keeps its chunk when NOOP, and an all-NOOP chunk has no work (no batch row)', () => {
    const allBound = (chunk: number) => {
      const members = plan.records.filter((x) => x.chunk === chunk);
      const byKey = new Map(v.anchors.map((a) => [a.productKey, a]));
      return openSnapshot(v, {
        boundProducts: Object.fromEntries(
          members.map((x) => [x.productKey, { productId: x.productId }]),
        ),
        boundModels: Object.fromEntries(
          members.map((x) => [
            byKey.get(x.productKey)!.modelKey,
            { productKey: x.productKey, recordSha256: x.recordSha256 },
          ]),
        ),
      });
    };
    const done = planBulkImport({ verified: v, stage, snapshot: allBound(0) });
    expect(bulkChunkWork(done, 0)).toEqual([]);
    expect(done.records.filter((x) => x.chunk === 0).every((x) => x.class === 'NOOP')).toBe(true);
    expect(bulkChunkWork(done, 1).length).toBe(done.records.filter((x) => x.chunk === 1).length);
    expect(done.planSha256).not.toBe(plan.planSha256);
    expect(done.records.map((x) => [x.productKey, x.chunk])).toEqual(
      plan.records.map((x) => [x.productKey, x.chunk]),
    );
  });

  it('the plan sha is stable under any reordering of the inputs and moves with every digest', () => {
    const shuffled: VerifiedBulkImport = {
      ...v,
      anchors: [...v.anchors].reverse(),
    };
    const reorderedSnapshot = openSnapshot(shuffled, {
      productIds: ['z', 'a'],
      productSlugs: ['zz', 'aa'],
    });
    const again = planBulkImport({
      verified: shuffled,
      stage,
      snapshot: reorderedSnapshot,
    });
    const first = planBulkImport({
      verified: v,
      stage,
      snapshot: openSnapshot(v, { productIds: ['a', 'z'], productSlugs: ['aa', 'zz'] }),
    });
    expect(again.planSha256).toBe(first.planSha256);
    expect(stableJson(again)).toBe(stableJson(first));
    for (const key of Object.keys(v.hashes) as Array<keyof typeof v.hashes>) {
      const changed = { ...v, hashes: { ...v.hashes, [key]: sha256(`other ${key}`) } };
      const other = planBulkImport({
        verified: changed,
        // the stage names manifests, registry, report and defaults, so it is re-measured for the changed inputs
        stage: syntheticStage(changed),
        snapshot,
      });
      expect(other.planSha256, key).not.toBe(plan.planSha256);
    }
  });

  it('summarises counts by class and code, per category, per chunk, the canary and the seedBound line', () => {
    const summary = summarizeBulkPlan(plan, { seeded: [] }, snapshot);
    expect(summary.counts).toEqual(plan.counts);
    expect(Object.values(summary.byCategory).reduce((n, c) => n + c.CREATE, 0)).toBe(60);
    expect(summary.chunks.reduce((n, c) => n + c.create, 0)).toBe(60);
    expect(summary.totalObjects).toBe(plan.uploadPlan.length);
    expect(summary.planSha256).toBe(plan.planSha256);
    expect(summary.seedBound).toBe(0);
    const seeded = [
      { modelKey: 'abo:model:S1', productKey: 'abo:family:aa', recordSha256: sha256('r1') },
      { modelKey: 'abo:model:S2', productKey: 'abo:family:bb', recordSha256: sha256('r2') },
    ];
    const bound = {
      ...snapshot,
      boundModels: {
        'abo:model:S1': { productKey: 'abo:family:aa', recordSha256: sha256('r1') },
        'abo:model:S2': { productKey: 'abo:family:bb', recordSha256: sha256('changed') },
      },
    };
    expect(summarizeBulkPlan(plan, { seeded }, bound).seedBound).toBe(1);
    expect(summarizeBulkPlan(plan).seedBound).toBeNull();
  });
});

describe('--chunk-products (spec 4.7 transaction sizing)', () => {
  const v = syntheticVerified(260, { categories: REAL_OBJECT_CATEGORIES.slice(4) });
  const stage = syntheticStage(v);
  const snapshot = openSnapshot(v);
  const plan = (chunkProducts?: number) =>
    planBulkImport({ verified: v, stage, snapshot, chunkProducts });

  it('defaults to 500, is recorded in the plan body and moves the plan sha', () => {
    expect(plan().chunkProducts).toBe(500);
    expect(plan(500).planSha256).toBe(plan().planSha256);
    const small = plan(50);
    expect(small.chunkProducts).toBe(50);
    expect(small.planSha256).not.toBe(plan().planSha256);
    expect(small.chunks.length).toBeGreaterThan(plan().chunks.length);
    expect(small.chunks.filter((c) => c.index > 0).every((c) => c.products <= 50)).toBe(true);
    // the canary is the same set whatever the size; only the chunks after it change
    expect(small.canary).toEqual(plan().canary);
    expect(BulkImportPlanSchema.safeParse(small).success).toBe(true);
  });

  it('refuses a size outside 1..500', () => {
    for (const bad of [0, -1, 501, 1.5, Number.NaN])
      expect(
        code(() => plan(bad)),
        String(bad),
      ).toBe('chunk_products_invalid');
  });
});

describe('canary composition (spec 4.4.1)', () => {
  const item = (i: number, over: Partial<CanaryItem> = {}): CanaryItem => ({
    productKey: `abo:family:${String(i).padStart(32, '0')}`,
    categorySlug: `cat-${i % 10}`,
    mount: 'floor',
    images: 2,
    frontUnscreened: false,
    ...over,
  });

  it('takes every widened-mount anchor first, then the 4-image and frontUnscreened ones, every mount, every category', () => {
    const items = [
      ...Array.from({ length: 200 }, (_, i) => item(i)),
      item(300, { categorySlug: 'klima', mount: 'floor' }),
      item(301, { categorySlug: 'klima', mount: 'wall' }), // klima WALL is not widened
      item(302, { categorySlug: 'dolap', mount: 'wall' }),
      item(303, { categorySlug: 'vantilator', mount: 'surface' }),
      item(304, { categorySlug: 'vazo-obje', mount: 'floor' }),
      item(305, { categorySlug: 'vazo-obje', mount: 'wall' }),
      item(306, { categorySlug: 'cat-3', images: 4 }),
      item(307, { categorySlug: 'cat-4', images: 4 }),
      item(308, { categorySlug: 'cat-5', images: 4 }),
      item(309, { categorySlug: 'cat-6', frontUnscreened: true }),
      item(310, { categorySlug: 'cat-7', frontUnscreened: true }),
      item(311, { categorySlug: 'cat-8', mount: 'wall' }),
      item(312, { categorySlug: 'cat-9', mount: 'ceiling' }),
      item(313, { categorySlug: 'cat-2', mount: 'surface' }),
    ];
    const canary = selectBulkCanary(items);
    const chosen = new Set(canary.productKeys);
    expect(canary.tooLarge).toBe(false);
    for (const [category, mount] of [
      ['klima', 'floor'],
      ['dolap', 'wall'],
      ['vantilator', 'surface'],
      ['vazo-obje', 'floor'],
      ['vazo-obje', 'wall'],
    ] as const) {
      const found = items.find((x) => x.categorySlug === category && x.mount === mount)!;
      expect(chosen.has(found.productKey), `${category} ${mount}`).toBe(true);
    }
    expect(canary.composition.widened).toBe(5);
    expect(canary.composition.fourImages).toBeGreaterThanOrEqual(2);
    expect(canary.composition.frontUnscreened).toBeGreaterThanOrEqual(2);
    for (const mount of ['floor', 'wall', 'ceiling', 'surface'] as const)
      expect(canary.composition.mounts[mount], mount).toBeGreaterThanOrEqual(1);
    const categories = new Set(items.map((i) => i.categorySlug));
    expect(canary.composition.categories).toBe(categories.size);
    expect(canary.composition.size).toBeLessThanOrEqual(BULK_CANARY_MAX);
    expect(canary.productKeys).toEqual([...canary.productKeys].sort());
    // deterministic: the same set whatever the input order
    expect(selectBulkCanary([...items].reverse())).toEqual(canary);
  });

  it('fills up to 100 with a second anchor per category, never beyond', () => {
    const items = Array.from({ length: 600 }, (_, i) => item(i, { categorySlug: `cat-${i % 44}` }));
    const canary = selectBulkCanary(items);
    expect(canary.composition.size).toBe(88); // one + a second per category (44 categories)
    expect(canary.composition.categories).toBe(44);
    const many = Array.from({ length: 600 }, (_, i) => item(i, { categorySlug: `cat-${i % 70}` }));
    expect(selectBulkCanary(many).composition.size).toBe(BULK_CANARY_MAX);
  });

  it('step 5 adds a second anchor only to categories with fewer than 2 picks (a widened-full category gets none)', () => {
    const items = [
      // klima: 8 widened FLOOR picks (step 1) and 5 unwidened WALL anchors that must stay out
      ...Array.from({ length: 8 }, (_, i) => item(i, { categorySlug: 'klima', mount: 'floor' })),
      ...Array.from({ length: 5 }, (_, i) =>
        item(900 + i, { categorySlug: 'klima', mount: 'wall' }),
      ),
      ...Array.from({ length: 30 }, (_, i) =>
        item(200 + i, {
          categorySlug: `cat-${i % 6}`,
          mount: (['floor', 'wall', 'ceiling', 'surface'] as const)[i % 4],
        }),
      ),
    ];
    const canary = selectBulkCanary(items);
    const chosen = items.filter((i) => canary.productKeys.includes(i.productKey));
    const perCategory = (slug: string) => chosen.filter((i) => i.categorySlug === slug);
    expect(perCategory('klima')).toHaveLength(8);
    expect(perCategory('klima').every((i) => i.mount === 'floor')).toBe(true);
    for (let c = 0; c < 6; c++) expect(perCategory(`cat-${c}`)).toHaveLength(2);
    expect(canary.composition.size).toBe(8 + 12);
  });

  it('is canary_too_large when steps 1-4 alone exceed 100 (a synthetic overflow)', () => {
    const v = syntheticVerified(400, { categories: ['klima'] }); // half of klima is on the widened FLOOR
    // a STOP (a stable error before any write), not a record BLOCK: there is no planBlocks field
    expect(
      code(() =>
        planBulkImport({ verified: v, stage: syntheticStage(v), snapshot: openSnapshot(v) }),
      ),
    ).toBe('canary_too_large');
    expect(
      selectBulkCanary(
        v.anchors.map((a) => ({
          productKey: a.productKey,
          categorySlug: a.record.categorySlug,
          mount: a.record.mount,
          images: a.images.length,
          frontUnscreened: a.frontUnscreened,
        })),
      ).tooLarge,
    ).toBe(true);
  });

  it('a realistic set (44 categories, the 19 widened anchors) stays within 100; chunks hold at most 500', () => {
    const others = REAL_OBJECT_CATEGORIES.slice(4); // 40 categories without a widened mount
    const v = syntheticVerified(1481, { categories: others });
    const plan = planBulkImport({
      verified: v,
      stage: syntheticStage(v),
      snapshot: openSnapshot(v),
    });
    expect(plan).not.toHaveProperty('planBlocks');
    expect(
      plan.chunks.filter((c) => c.index > 0).every((c) => c.products <= BULK_CHUNK_PRODUCTS),
    ).toBe(true);
    expect(plan.chunks[0]!.products).toBe(plan.canary.composition.size);
    // the 19 anchors on the 05f3a mounts (klima floor 8, dolap wall 2, vantilator surface 4, vazo-obje floor 1 + wall 4)
    const nineteen: CanaryItem[] = [];
    for (const [category, mount, count] of [
      ['klima', 'floor', 8],
      ['dolap', 'wall', 2],
      ['vantilator', 'surface', 4],
      ['vazo-obje', 'floor', 1],
      ['vazo-obje', 'wall', 4],
    ] as const)
      for (let k = 0; k < count; k++)
        nineteen.push({
          productKey: `abo:family:${sha256(`w-${category}-${mount}-${k}`).slice(0, 32)}`,
          categorySlug: category,
          mount,
          images: 2,
          frontUnscreened: false,
        });
    expect(nineteen).toHaveLength(19);
    const canary = selectBulkCanary([
      ...v.anchors.map((a) => ({
        productKey: a.productKey,
        categorySlug: a.record.categorySlug,
        mount: a.record.mount,
        images: a.images.length,
        frontUnscreened: a.frontUnscreened,
      })),
      ...nineteen,
    ]);
    expect(canary.tooLarge).toBe(false);
    expect(canary.composition.widened).toBe(19);
    expect(canary.composition.categories).toBe(44);
    expect(canary.composition.size).toBeLessThanOrEqual(BULK_CANARY_MAX);
  });
});

describe('placement check against the post-05f3a live rules (CV2-05f3a 7.0)', () => {
  const anchorOf = (category: string, mount: string) =>
    ({ modelKey: `${category}-${mount}`, record: { categorySlug: category, mount } }) as never;
  it('counts the narrowed yatak-basligi WALL and televizyon FLOOR anchors as outside, and the widened ones as inside', () => {
    const report = bulkPlacementCheck(
      [
        anchorOf('yatak-basligi', 'wall'),
        anchorOf('televizyon', 'floor'),
        anchorOf('televizyon', 'surface'),
        anchorOf('klima', 'floor'),
        anchorOf('dolap', 'wall'),
        anchorOf('vantilator', 'surface'),
        anchorOf('vazo-obje', 'wall'),
        anchorOf('vazo-obje', 'floor'),
      ],
      REAL_BULK_ROLES,
    );
    expect(report.checked).toBe(8);
    expect(report.outside.map((a: PlacementAnchor) => a.id)).toEqual([
      'yatak-basligi-wall',
      'televizyon-floor',
    ]);
    expect(report.outsideByCategoryAnchor).toEqual({
      'televizyon|FLOOR': 1,
      'yatak-basligi|WALL': 1,
    });
  });
  it('is run over the verified anchors of a plan (0 outside on a set built from the widened roles)', () => {
    const v = syntheticVerified(300);
    const report = bulkPlacementCheck(v.anchors, v.roles);
    const rules = expectedLiveRules(v.roles);
    const expectedOutside = v.anchors.filter(
      (a) =>
        !rules
          .get(a.record.categorySlug)!
          .allowed.includes(a.record.mount.toUpperCase() as 'FLOOR'),
    ).length;
    expect(report.checked).toBe(300);
    expect(report.outside).toHaveLength(expectedOutside);
  });
});

describe('scale: 5,000 synthetic anchors', () => {
  it('plans in one pass; time, memory and plan size stay bounded', () => {
    // 40 categories without a widened mount, so the canary stays within its cap as in the real set (the 19 widened anchors are tested above)
    const v = syntheticVerified(5000, { categories: REAL_OBJECT_CATEGORIES.slice(4) });
    const stage = syntheticStage(v);
    const snapshot = openSnapshot(v);
    const rssBefore = process.memoryUsage().rss;
    const started = performance.now();
    const plan = planBulkImport({ verified: v, stage, snapshot });
    const ms = performance.now() - started;
    const json = stableJson(plan).length;
    const rssMb = (process.memoryUsage().rss - rssBefore) / 1e6;
    // recorded in the validation doc: `ms`, `json` and `rssMb` of this run
    expect(ms).toBeLessThan(perfBudget(30_000));
    expect(json).toBeLessThan(60_000_000);
    expect(rssMb).toBeLessThan(1500);
    expect(plan.counts.CREATE).toBe(5000);
    expect(plan).not.toHaveProperty('planBlocks');
    expect(plan.chunks.length).toBe(
      1 + Math.ceil((5000 - plan.canary.composition.size) / BULK_CHUNK_PRODUCTS),
    );
    expect(plan.chunks.every((c) => c.products <= BULK_CHUNK_PRODUCTS || c.index === 0)).toBe(true);
    expect(createHash('sha256').update(stableJson(plan)).digest('hex')).toHaveLength(64);
    // Explicit test timeout: the 5,000-anchor setup plus the plan (bounded to 30 s by the assertion above) exceeds vitest's 5 s default on a
    // busy CI runner; the time, memory and size assertions above are the real bounds and stay unchanged.
  }, perfBudget(60_000));
});
