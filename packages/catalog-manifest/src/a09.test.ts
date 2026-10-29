import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  A09_BUDGET_REASONS,
  A09_EVIDENCE_REASONS,
  A09_FLAG_DISPOSITION,
  A09_REVIEW_REASONS,
  adaptA09Final,
  createSelectionRevision3,
  DEFAULT_LIMITS,
  effectiveFixtureKinds,
  evaluateGate,
  A09_MEASURED_BASIS_NOTE,
  CV2_05A7_BASE_EXPECTATIONS_SHA256,
  CV2_05A7_IDS,
  mergeA09Supplement,
  parseA09Bundles,
  A09_RECORD_CAPS,
  createAboRegistry,
  generatorParamAxes,
  jsonDepth,
  parseStrictJson,
  loadCategoryOverrides,
  loadSamEquivalents,
  loadPinnedSelectionRevision3,
  loadSelectionRevision3,
  mapA09Status,
  parseA09Final,
  proposeDeviationDrops,
  referenceDeviation,
  roundHalfUpMm,
  selectionCounts,
  sha256,
  stableJson,
  validateA09Aliases,
  type A09AdapterContext,
  type A09FinalBundle,
  type A09Record,
  type A09Summary,
  type Selection,
  type SelectionPin,
} from './index';
import {
  EXPECTATIONS_BYTES,
  SUPPLEMENT_B_SELECTION,
  SUPPLEMENT_IDS,
  supplementBaseRecords,
  supplementRecords,
  supplementScenario,
  ABO_MAPPED,
  ALIASES,
  aboRecord,
  finishRecord,
  ref,
  bundleFor,
  context,
  factsFor,
  fixtureRecord,
  LEAVES,
  quarantinedSam,
  R2_IDS,
  ROLES,
  rejectedSam,
  samRecord,
  scenario,
  selectionR2,
  standardRecords,
  verifyAll,
} from './testing/a09-synthetic';

const run = (records?: A09Record[], overrides: Partial<A09AdapterContext> = {}) => {
  const s = scenario(records, overrides);
  const result = adaptA09Final(s.bundle, s.ctx);
  const gate = evaluateGate(
    result.manifests,
    s.ctx.selection,
    DEFAULT_LIMITS,
    ROLES,
    LEAVES,
    s.bundle.manifestSha256,
  );
  const record = (id: string) =>
    result.manifests.flatMap((m) => m.records).find((r) => `${r.source}:${r.modelId}` === id)!;
  const reasons = (id: string) => gate.records.find((r) => r.id === id)!.reasons;
  const row = (id: string) => result.report.records.find((r) => r.id === id)!;
  return { ...s, ...result, gate, record, reasons, row };
};
const overrides = (
  list: { sourceId: string; categorySlug: string; winner?: 'a' | 'b'; reason: string }[],
) => {
  const bytes = Buffer.from(
    stableJson({ schemaVersion: 1, revision: 'overrides-synthetic', overrides: list }),
  );
  return loadCategoryOverrides(bytes, sha256(bytes));
};
const equivalentsFor = (id: string, dims: { width: number; depth: number; height: number }) => {
  const bytes = Buffer.from(
    stableJson({
      spec: 'CV2-05a6',
      date: '2026-10-26',
      units: 'metres',
      axes: 'width = X, depth = Z (front-back), height = Y',
      scaleRule: 'uniform',
      residualRule: 'informational',
      items: [
        {
          id,
          equivalent: {
            name: 'Example washer W1',
            url: 'https://example.test/w1',
            ...dims,
            sourceKind: 'manufacturer',
          },
          modelDims: { width: 0.6, depth: 0.58, height: 0.85 },
          scale: 1,
          finalDims: { width: 0.6, depth: 0.58, height: 0.85 },
          residual: { width: 0.5, depth: 0, height: 0 },
          maxAbsResidual: 0.5,
        },
      ],
    }),
  );
  return loadSamEquivalents(bytes, sha256(bytes));
};
const ABO = 'abo:B000000001';
const FIXTURE = 'renoda-fixture:panel-radiator-600';
const WASHER = 'renoda-sam3d:washer-front-white';
const BASIN = 'renoda-sam3d:basin-pedestal';
const TOASTER = 'renoda-sam3d:toaster-2-slot';
const rebundle = (bundle: A09FinalBundle, name: keyof A09FinalBundle['files'], bytes: Buffer) => {
  const files = { ...bundle.files, [name]: bytes };
  const completed = JSON.parse(Buffer.from(bundle.completed).toString('utf8'));
  completed.files[name] = sha256(bytes);
  const completedBytes = Buffer.from(JSON.stringify(completed));
  return {
    ...bundle,
    files,
    completed: completedBytes,
    completedSha256: sha256(completedBytes),
    ...(name === 'final-manifest-v1.jsonl' ? { manifestSha256: sha256(bytes) } : {}),
  };
};
const editJson = (bundle: A09FinalBundle, name: 'SUMMARY.json', edit: (v: A09Summary) => void) => {
  const value = JSON.parse(Buffer.from(bundle.files[name]).toString('utf8'));
  edit(value);
  return rebundle(bundle, name, Buffer.from(JSON.stringify(value)));
};

describe('A-09 final bundle contract (CV2-05a5 C10)', () => {
  it('accepts a consistent bundle and returns the three per-source manifests', () => {
    const r = run();
    expect(r.manifests.map((m) => [m.sourceSet, m.records.length])).toEqual([
      ['abo', 1],
      ['renoda-fixture', 1],
      ['renoda-sam3d', 3],
    ]);
    expect(r.gate.records.filter((g) => g.admitted).map((g) => g.id)).toEqual([
      ABO,
      FIXTURE,
      WASHER,
    ]);
    // B's revision 2 still selects the basin A never produced: the bundle stays all-or-nothing.
    expect(r.gate.seedAdmissible).toBe(false);
    expect(r.gate.seedBlockers).toEqual([BASIN]);
  });
  it('fails closed on COMPLETED binding, tampering and the reviewed manifest pin', () => {
    const { bundle } = scenario();
    const completed = JSON.parse(Buffer.from(bundle.completed).toString('utf8'));
    delete completed.files['INPUTS.json'];
    const unbound = Buffer.from(JSON.stringify(completed));
    // S1: COMPLETED itself is a reviewed literal pin.
    expect(() => parseA09Final({ ...bundle, completed: unbound })).toThrow(
      'a09_completed_pin_mismatch',
    );
    expect(() =>
      parseA09Final({ ...bundle, completed: unbound, completedSha256: sha256(unbound) }),
    ).toThrow('a09_completed_binding_mismatch');
    const tampered = { ...bundle, files: { ...bundle.files, 'SUMMARY.json': Buffer.from('{}') } };
    expect(() => parseA09Final(tampered)).toThrow('hash_mismatch');
    expect(() => parseA09Final({ ...bundle, manifestSha256: sha256('other') })).toThrow(
      'a09_manifest_pin_mismatch',
    );
    const invalid = Buffer.from('{"schema":"x","files":{}}');
    expect(() =>
      parseA09Final({ ...bundle, completed: invalid, completedSha256: sha256(invalid) }),
    ).toThrow('a09_completed_invalid');
    // S5: duplicate keys are refused even where JSON.parse would keep the last one.
    const duplicate = Buffer.from(
      Buffer.from(bundle.completed).toString('utf8').replace('{', '{"schema":"keyif.a09-final/1",'),
    );
    expect(() =>
      parseA09Final({ ...bundle, completed: duplicate, completedSha256: sha256(duplicate) }),
    ).toThrow('duplicate_json_key');
  });
  it('requires SUMMARY to agree with the records', () => {
    const { bundle } = scenario();
    for (const [edit, code] of [
      [
        (v: A09Summary) => (v.statuses.accepted = v.statuses.accepted! + 1),
        'a09_summary_statuses_mismatch',
      ],
      [(v: A09Summary) => v.flags.mobile_missing!.pop(), 'a09_summary_flags_mismatch'],
      [(v: A09Summary) => (v.selectionDiff.bOnly = []), 'a09_summary_selection_mismatch'],
      [(v: A09Summary) => (v.manifestSha256 = sha256('x')), 'a09_summary_manifest_mismatch'],
      [(v: A09Summary) => v.inputHashes.pop(), 'a09_summary_inputs_mismatch'],
      [
        (v: A09Summary) => ((v as unknown as Record<string, unknown>).extra = true),
        'a09_summary_invalid',
      ],
    ] as const)
      expect(() => parseA09Final(editJson(bundle, 'SUMMARY.json', edit))).toThrow(code);
  });
  it('rejects an unknown schema version, duplicate source ids and unsorted records', () => {
    const records = standardRecords();
    const lines = (rows: unknown[]) =>
      Buffer.from(rows.map((r) => JSON.stringify(r) + '\n').join(''));
    const base = bundleFor(records, R2_IDS);
    const sorted = [...records].sort((a, b) => (a.sourceId < b.sourceId ? -1 : 1));
    expect(() =>
      parseA09Final(
        rebundle(
          base,
          'final-manifest-v1.jsonl',
          lines([{ ...sorted[0], schema: 'keyif.a09-final/2' }]),
        ),
      ),
    ).toThrow('a09_schema_unknown');
    expect(() =>
      parseA09Final(rebundle(base, 'final-manifest-v1.jsonl', lines([sorted[0], sorted[0]]))),
    ).toThrow('a09_duplicate_source_id');
    expect(() =>
      parseA09Final(rebundle(base, 'final-manifest-v1.jsonl', lines([sorted[1], sorted[0]]))),
    ).toThrow('a09_record_order');
    const bad = aboRecord();
    bad.reasons = ['gates_passed_with_flags'];
    expect(() => bundleFor([bad], []) && parseA09Final(bundleFor([bad], []))).toThrow(
      'a09_accepted_reasons_invalid',
    );
  });
  it('validates the two scale exports and the INPUTS pins with their specific codes (K7)', () => {
    expect(() =>
      parseA09Final(
        bundleFor([fixtureRecord()], R2_IDS, {
          exports: (_name, value) => (value.provenance = 'other'),
        }),
      ),
    ).toThrow('a09_scale_export_invalid');
    expect(() =>
      parseA09Final(
        bundleFor([fixtureRecord()], R2_IDS, {
          exports: (name, value) => {
            if (name === 'fixture-approved-nominal.json')
              value.records.push({
                source: 'renoda-fixture',
                modelId: 'not-in-manifest',
                values: { width: 1, depth: 1, height: 1 },
              });
          },
        }),
      ),
    ).toThrow('a09_scale_export_unknown_model');
    expect(() =>
      parseA09Final(
        bundleFor([aboRecord()], R2_IDS, {
          inputs: (artifacts) => {
            artifacts.splice(
              artifacts.findIndex((a) => a.kind === 'a04_receipt'),
              1,
            );
          },
        }),
      ),
    ).toThrow('a09_input_pin_missing');
  });
  it('blocks the record whose receipt digest B re-hashes differently (per-record tampering)', () => {
    const records = standardRecords();
    const bundle = bundleFor(records, R2_IDS);
    const verification = verifyAll(bundle, records);
    const a04 = records.find((r) => r.sourceId === 'abo-B000000001')!.receipts.a04!;
    verification.set(`${a04.root}:${a04.path}`, { error: 'hash_mismatch' });
    const r = run(records, { verification });
    expect(r.record(ABO).blockers).toContain('hash_mismatch');
    expect(r.reasons(ABO)).toEqual(
      expect.arrayContaining([
        'hash_mismatch',
        'origin_policy_unbound',
        'front_attestation_missing',
      ]),
    );
    expect(r.gate.records.find((g) => g.id === FIXTURE)!.admitted).toBe(true);
    // A reference never re-hashed is never evidence.
    const none = run(standardRecords(), { verification: new Map() });
    expect(none.record(ABO).blockers).toContain('evidence_unverified');
    // A file B cannot read is reported as an inspection error, not a pass.
    const unreadable = verifyAll(bundle, records);
    unreadable.set(`${a04.root}:${a04.path}`, { error: 'file_missing' });
    expect(run(records, { verification: unreadable }).reasons(ABO)).toContain(
      'inspection_file_missing',
    );
  });
  it('compares A hashes with B measured facts and never uses A numbers as facts', () => {
    const records = standardRecords();
    const facts = factsFor(records);
    facts[0]!.facts.primary!.sha256 = sha256('other bytes');
    facts[0]!.facts.primary!.triangles += 1;
    const r = run(records, { processedFacts: facts });
    expect(r.record(ABO).blockers).toContain('hash_mismatch');
    expect(r.record(ABO).information).toContainEqual({
      code: 'source_fact_difference',
      role: 'primary',
      fields: ['triangles'],
    });
    const missing = run(records, { processedFacts: [] });
    expect(missing.record(ABO)).toMatchObject({ facts: 'missing', images: [] });
    expect(missing.record(ABO).primary).toBeUndefined();
    expect(missing.reasons(ABO)).toContain('facts_missing');
  });
  it('produces byte-identical output on a rerun', () => {
    const first = run();
    const second = run();
    expect(stableJson(second.manifests)).toBe(stableJson(first.manifests));
    expect(stableJson(second.report)).toBe(stableJson(first.report));
    expect(stableJson(second.gate)).toBe(stableJson(first.gate));
  });
});

describe('status, flags and policies (C3, C4, C9)', () => {
  it('maps every reason vocabulary entry explicitly', () => {
    for (const code of A09_REVIEW_REASONS)
      expect(mapA09Status({ status: 'quarantined', reasons: [code] }).status).toBe('review');
    for (const code of A09_BUDGET_REASONS)
      expect(mapA09Status({ status: 'quarantined', reasons: [code] }).status).toBe('budget_failed');
    for (const code of A09_EVIDENCE_REASONS)
      expect(mapA09Status({ status: 'quarantined', reasons: [code] }).status).toBe('unknown');
    expect(mapA09Status({ status: 'quarantined', reasons: ['brand_new_code'] })).toEqual({
      status: 'unknown',
      unrecognised: ['brand_new_code'],
    });
    expect(
      mapA09Status({ status: 'quarantined', reasons: ['a02_fit_failed', 'final_a01_missing'] })
        .status,
    ).toBe('review');
    expect(
      mapA09Status({ status: 'quarantined', reasons: ['primary_triangles', 'excluded_binding'] })
        .status,
    ).toBe('budget_failed');
    expect(mapA09Status({ status: 'accepted', reasons: ['gates_passed'] }).status).toBe('ok');
    expect(mapA09Status({ status: 'rejected', reasons: ['owner_drop_visual_hold'] }).status).toBe(
      'review',
    );
    const r = run();
    expect(r.record(TOASTER)).toMatchObject({ status: 'review', selectedSeed: false });
    expect(r.record(TOASTER).blockers).toContain('owner_drop');
    expect(r.record(BASIN).status).toBe('review');
    expect(r.record(BASIN).sourceReasons).toEqual([
      'a02_fit_failed',
      'final_a01_missing',
      'scale_basis_missing',
    ]);
  });
  it('gives every A flag a tested disposition and blocks unknown flags', () => {
    expect(Object.keys(A09_FLAG_DISPOSITION).sort()).toEqual([
      'b_curtain_exclusion_conflict',
      'b_mapped_category_difference',
      'b_photo_crosswalk_incomplete',
      'category_missing_from_b',
      'category_review_vs_sparse_metadata_conflict',
      'front_not_attested',
      'image_set_pending',
      'mobile_missing',
      'mount_policy_conflict',
      'sam_room_render_pending',
      'selection_difference',
      'visual_not_checked',
    ]);
    for (const [code, rule] of Object.entries(A09_FLAG_DISPOSITION)) {
      const record = aboRecord();
      record.reasons = ['gates_passed_with_flags'];
      record.flags = [{ code, detail: code === 'mobile_missing' ? 'NOT_PRODUCED' : {} }];
      const result = run([record], { selection: { ...selectionR2(), records: [] } });
      const row = result.record(ABO);
      if (rule.disposition === 'block') expect(row.blockers).toContain(rule.reason);
      else if (rule.disposition === 'information')
        expect(row.information).toContainEqual({ code: 'source_flag', flag: code });
      else expect(row.blockers).toContain('mobile_reason_mismatch');
    }
    const unknown = aboRecord();
    unknown.reasons = ['gates_passed_with_flags'];
    unknown.flags = [{ code: 'surprise_flag', detail: null }];
    expect(run([unknown]).record(ABO).blockers).toContain('source_flag_unknown');
  });
  it('defers the mobile only for declared derivable reasons on fixtures/SAM (C4)', () => {
    const r = run();
    expect(r.record(WASHER).mobile).toEqual({
      derivation: 'worker',
      reason: 'MOBILE_DERIVATIVE_FAILED',
    });
    expect(r.gate.mobileDerivationPending).toBe(1);
    expect(r.record(BASIN).blockers).toContain('mobile_not_produced');
    // Fixture/SAM without mobile and without a reason blocks.
    const noReason = fixtureRecord();
    noReason.mobile = null;
    const f = run([noReason]);
    expect(f.record(FIXTURE).blockers).toContain('mobile_reason_missing');
    expect(f.reasons(FIXTURE)).toContain('mobile_missing');
    // ABO with BOUNDS_DRIFT gets no marker (owner 2026-10-26): mobile_missing blocks as before.
    const drift = aboRecord();
    drift.mobile = null;
    drift.mobileMissingReason = 'BOUNDS_DRIFT';
    drift.flags = [{ code: 'mobile_missing', detail: 'BOUNDS_DRIFT' }];
    drift.reasons = ['gates_passed_with_flags'];
    const a = run([drift]);
    expect(a.record(ABO).mobile).toBeUndefined();
    expect(a.reasons(ABO)).toContain('mobile_missing');
    // A marker without A's reason on an A-09 record is refused by the gate.
    const manifests = r.manifests.map((m) => ({
      ...m,
      records: m.records.map((x) =>
        x.modelId === 'washer-front-white'
          ? { ...x, mobile: { derivation: 'worker' as const } }
          : x,
      ),
    }));
    const gate = evaluateGate(
      manifests,
      selectionR2(),
      DEFAULT_LIMITS,
      ROLES,
      LEAVES,
      r.bundle.manifestSha256,
    );
    expect(gate.records.find((g) => g.id === WASHER)!.reasons).toContain(
      'mobile_derivation_reason_missing',
    );
  });
  it('blocks a SAM record with only one render (sam_room_render_pending)', () => {
    const sam = samRecord();
    sam.images = sam.images.filter((i) => i.role === 'studio_render');
    sam.flags.push(
      { code: 'sam_room_render_pending', detail: 'A-09c room render not supplied' },
      { code: 'image_set_pending', detail: { distinctEligible: 1, required: 2 } },
    );
    const r = run([sam]);
    expect(r.record(WASHER).blockers).toContain('images_not_distinct');
    expect(r.reasons(WASHER)).toContain('images_not_distinct');
  });
  it('keeps SAM image, model and photo licences separate (C5)', () => {
    const r = run();
    const washer = r.record(WASHER);
    expect(washer.modelProvenance!.licence.id).toBe('LicenseRef-Meta-SAM');
    expect(washer.images.map((i) => [i.role, i.licence!.id])).toEqual([
      ['studio_render', 'CC0-1.0'],
      ['room_render', 'CC0-1.0'],
    ]);
    expect(washer.photoProvenance).toMatchObject({
      licenceId: 'CC-BY-2.0',
      paintedInputRetained: false,
    });
    const wrong = samRecord();
    wrong.licence = { ...wrong.licence!, id: 'CC-BY-2.0' };
    expect(run([wrong]).reasons(WASHER)).toContain('model_licence_invalid');
    const render = samRecord();
    render.images[1]!.licence = { ...render.images[1]!.licence, id: 'CC-BY-4.0' };
    expect(run([render]).reasons(WASHER)).toContain('image_licence_invalid');
  });
  it('binds origin policy, front and appearance to the re-hashed A-04 receipt and ledger (C3, C7)', () => {
    const r = run();
    const abo = r.record(ABO);
    expect(abo.originPolicy).toEqual({
      policy: 'editor_bbox_bottom_center',
      a04ReceiptSha256: abo.receipts!.a04!.sha256,
    });
    expect(abo.primary!.front!.lineageSha256).toBe(abo.receipts!.a04!.sha256);
    expect(abo.modelProvenance!.appearance!.artifactSha256).toBe(
      abo.receipts!.visualLedger!.sha256,
    );
    const unattested = aboRecord();
    delete unattested.attestations.appearance;
    unattested.visual = { state: 'not_checked', ledger: null };
    unattested.flags = [{ code: 'visual_not_checked', detail: 'pending' }];
    unattested.reasons = ['gates_passed_with_flags'];
    expect(run([unattested]).reasons(ABO)).toEqual(
      expect.arrayContaining(['visual_not_checked', 'appearance_attestation_missing']),
    );
    // Wall fixture: bottom-centre under the policy, not M3's back-face rule.
    expect(r.gate.records.find((g) => g.id === FIXTURE)!.reasons).toEqual([]);
  });
  it('records the measured scale basis as not independent and recomputes A rounding (C1)', () => {
    const r = run();
    expect(r.gate.records.find((g) => g.id === WASHER)!.scaleEvidence).toBe(
      'owner-approved-measured-not-independent',
    );
    expect(r.gate.records.find((g) => g.id === ABO)!.scaleEvidence).toBe(
      'dataset-attested-not-real-world-size',
    );
    // Half-mm boundary: B's extent 0.5805 rounds half-up to A's 0.581; 0.58049 does not.
    const dims = { width: 0.6, depth: 0.581, height: 0.85 };
    const sam = samRecord('washer-front-white', dims);
    const records = [sam];
    const facts = factsFor(records);
    facts[0]!.facts.primary!.bounds = { min: [-0.3, 0, -0.29025], max: [0.3, 0.85, 0.29025] };
    expect(run(records, { processedFacts: facts }).record(WASHER).blockers ?? []).not.toContain(
      'scale_rounding_mismatch',
    );
    facts[0]!.facts.primary!.bounds = { min: [-0.3, 0, -0.290245], max: [0.3, 0.85, 0.290245] };
    expect(run(records, { processedFacts: facts }).record(WASHER).blockers).toContain(
      'scale_rounding_mismatch',
    );
    // A's record, A's export and the receipt must agree.
    const drifted = samRecord();
    drifted.dimensions = { ...drifted.dimensions!, width: 0.61 };
    expect(run([drifted]).record(WASHER).blockers).toContain('scale_evidence_record_mismatch');
  });
  it('rounds decimal half-up like A on the shortest decimal', () => {
    expect(roundHalfUpMm(0.0005)).toBe(0.001);
    expect(roundHalfUpMm(0.0015)).toBe(0.002);
    expect(roundHalfUpMm(0.5805)).toBe(0.581);
    expect(roundHalfUpMm(0.58049)).toBe(0.58);
    expect(roundHalfUpMm(1.2344999)).toBe(1.234);
    expect(roundHalfUpMm(12.3456)).toBe(12.346);
    expect(() => roundHalfUpMm(0.00049)).toThrow('invalid_dimension');
    expect(() => roundHalfUpMm(Number.NaN)).toThrow('invalid_dimension');
  });
  it('allows approved_nominal for fixtures only with the measured basis note', () => {
    const r = run();
    const manifests = r.manifests.map((m) => ({
      ...m,
      records: m.records.map((x) => {
        if (x.source !== 'renoda-fixture') return x;
        const { basisNote: _note, ...basis } = x.scaleBasis!;
        return { ...x, scaleBasis: basis };
      }),
    }));
    const gate = evaluateGate(
      manifests,
      selectionR2(),
      DEFAULT_LIMITS,
      ROLES,
      LEAVES,
      r.bundle.manifestSha256,
    );
    expect(gate.records.find((g) => g.id === FIXTURE)!.reasons).toContain('scale_basis_invalid');
  });
});

describe('category precedence and family identity (C6, §1.8)', () => {
  it("uses A's reviewed leaf, else B's mapping with the role default mount", () => {
    const r = run();
    expect(r.row(FIXTURE).category).toEqual({
      a: 'panel_radiator',
      b: 'petek',
      used: 'b',
      slug: 'petek',
    });
    expect(r.record(FIXTURE).information).toContainEqual({
      code: 'category_precedence',
      a: 'panel_radiator',
      b: 'petek',
      used: 'b',
    });
    // K1: A's leaf wins over B's mapped slug only when the frozen override list names it
    // (artwork reviewed as tablo, mounted on A's wall anchor).
    const art = aboRecord();
    art.categorySlug = 'tablo';
    art.mount = 'wall';
    art.flags = [{ code: 'b_curtain_exclusion_conflict', detail: 'owner keeps artwork' }];
    art.reasons = ['gates_passed_with_flags'];
    const listed = run([art], {
      categoryOverrides: overrides([
        { sourceId: 'abo-B000000001', categorySlug: 'tablo', reason: 'owner: artwork' },
      ]),
    });
    expect(listed.record(ABO)).toMatchObject({ categorySlug: 'tablo', mount: 'wall' });
    expect(listed.record(ABO).blockers ?? []).not.toContain('category_override_unreviewed');
    const unlisted = run([art]);
    expect(unlisted.record(ABO).categorySlug).toBe('sehpa');
    expect(unlisted.record(ABO).blockers).toContain('category_override_unreviewed');
    const wrongSlug = run([art], {
      categoryOverrides: overrides([
        { sourceId: 'abo-B000000001', categorySlug: 'ayna', reason: 'x' },
      ]),
    });
    expect(wrongSlug.record(ABO).blockers).toEqual(
      expect.arrayContaining(['category_override_mismatch', 'category_override_unreviewed']),
    );
    // An explicit `winner: 'b'` keeps B's mapped leaf and admits the reviewed difference.
    const keepB = run([art], {
      categoryOverrides: overrides([
        {
          sourceId: 'abo-B000000001',
          categorySlug: 'tablo',
          winner: 'b',
          reason: 'owner: B mapping',
        },
      ]),
    });
    expect(keepB.record(ABO)).toMatchObject({ categorySlug: 'sehpa', mount: 'floor' });
    expect(keepB.record(ABO).information).toContainEqual({
      code: 'mount_overridden',
      from: 'wall',
      to: 'floor',
    });
    expect(keepB.record(ABO).blockers ?? []).not.toContain('category_override_unreviewed');
    expect(keepB.record(ABO).blockers ?? []).not.toContain('category_override_mismatch');
    expect(keepB.gate.records.find((g) => g.id === ABO)!.admitted).toBe(true);
    // `winner: 'b'` needs a B leaf to keep.
    const noBLeaf = run([art], {
      aboMapped: [{ ...ABO_MAPPED[0]!, slug: 'not-a-leaf' }, ABO_MAPPED[1]!],
      categoryOverrides: overrides([
        { sourceId: 'abo-B000000001', categorySlug: 'tablo', winner: 'b', reason: 'x' },
      ]),
    });
    expect(noBLeaf.record(ABO).blockers).toContain('category_override_mismatch');
    expect(() =>
      run([art], {
        categoryOverrides: overrides([
          { sourceId: 'abo-UNKNOWN', categorySlug: 'tablo', reason: 'x' },
        ]),
      }),
    ).toThrow('category_override_unknown');
    // B mapping applies the role default and audits it.
    const floorRadiator = fixtureRecord();
    floorRadiator.mount = 'floor';
    const f = run([floorRadiator]);
    expect(f.record(FIXTURE).mount).toBe('wall');
    expect(f.record(FIXTURE).information).toContainEqual({
      code: 'mount_overridden',
      from: 'floor',
      to: 'wall',
    });
    // Neither a leaf nor mappable: category_not_canonical_leaf (no new code).
    const unknown = fixtureRecord();
    unknown.categorySlug = 'mystery';
    const u = run([unknown], { fixtureKinds: {} });
    expect(u.record(FIXTURE).categorySlug).toBe('mystery');
    expect(u.reasons(FIXTURE)).toContain('category_not_canonical_leaf');
    // No A-04 anchor: blocks.
    expect(run().record(BASIN).blockers).toContain('mount_anchor_missing');
  });
  it("maps A's raw family key through the frozen registry and refuses a mismatch", () => {
    const r = run();
    expect(r.record(ABO).familyKey).toMatch(/^abo:family:[a-f0-9]{32}$/);
    const wrong = aboRecord();
    wrong.familyKey = 'sehpa|synthetic coffee table';
    expect(() => run([wrong])).toThrow('family_key_mismatch');
    const decomposed = aboRecord();
    decomposed.familyKey = decomposed.familyKey!.normalize('NFD');
    expect(() => run([decomposed])).not.toThrow();
    const fixtureKey = fixtureRecord();
    fixtureKey.familyKey = 'x';
    expect(() => run([fixtureKey])).toThrow('family_key_unexpected');
  });
  it('derives effective fixture kinds fix2 > fix > base', () => {
    const line = (name: string, kind: string) => JSON.stringify({ name, kind }) + '\n';
    expect(
      effectiveFixtureKinds(
        Buffer.from(line('a', 'door') + line('b', 'hob')),
        Buffer.from(line('a', 'window')),
        Buffer.from(line('a', 'shower')),
      ),
    ).toEqual({ a: 'shower', b: 'hob' });
    expect(() =>
      effectiveFixtureKinds(
        Buffer.from(line('a', 'door') + line('a', 'hob')),
        Buffer.from(''),
        Buffer.from(''),
      ),
    ).toThrow('conflicting_manifest_duplicate');
  });
});

describe('reference deviation and the revision-3 equivalence rule (owner 2026-10-26)', () => {
  const gross = (modelId: string) => {
    const sam = samRecord(modelId);
    sam.referenceDimensions = { a02Target: { width: 0.4, depth: 0.58, height: 0.85 } };
    return sam;
  };
  const r3Selection = (): Selection => ({
    ...selectionR2(),
    records: [...selectionR2().records, { source: 'renoda-sam3d', modelId: 'washer-top-load' }],
  });
  it('reports deviation as information and never blocks', () => {
    const r = run([fixtureRecord(), gross('washer-front-white')]);
    expect(r.record(WASHER).information).toContainEqual({
      code: 'reference_deviation_gross',
      kind: 'a02_target',
      maxRatio: 0.5,
    });
    expect(r.gate.records.find((g) => g.id === WASHER)!.admitted).toBe(true);
    expect(r.record(FIXTURE).information).toContainEqual({
      code: 'reference_deviation',
      kind: 'generator_params',
      maxRatio: 0.1333,
    });
    expect(referenceDeviation({ width: 1, depth: 1, height: 1 }, { width: 0.8 })).toEqual({
      maxRatio: 0.25,
      axes: { width: 0.25 },
    });
    expect(generatorParamAxes({ length_mm: '600', type: '22' })).toEqual({ width: 0.6 });
  });
  it('drops a gross-deviant record only when an equivalent exists, else keeps it', () => {
    const withEquivalent = run([gross('washer-front-white'), samRecord('washer-top-load')], {
      selection: r3Selection(),
    });
    expect(withEquivalent.row(WASHER).equivalents).toEqual(['renoda-sam3d:washer-top-load']);
    expect(proposeDeviationDrops(withEquivalent.report).drops).toEqual([
      {
        source: 'renoda-sam3d',
        modelId: 'washer-front-white',
        change: 'drop',
        reason:
          'owner 2026-10-26 (CV2-05a5 C1): reference deviation 0.5 > 0.25; equivalents renoda-sam3d:washer-top-load',
      },
    ]);
    const alone = run([gross('washer-front-white')]);
    expect(alone.row(WASHER).equivalents).toEqual([]);
    const proposal = proposeDeviationDrops(alone.report);
    expect(proposal.drops).toEqual([]);
    expect(proposal.kept.map((k) => k.id)).toEqual([WASHER]);
    // A gross-deviant record is not an equivalent for another gross-deviant record.
    const both = run([gross('washer-front-white'), gross('washer-top-load')], {
      selection: r3Selection(),
    });
    expect(proposeDeviationDrops(both.report).drops).toEqual([]);
  });
  it('never marks an equivalent-product reference gross or proposes its drop', () => {
    const sam = gross('washer-front-white');
    const r = run([sam, samRecord('washer-top-load')], {
      selection: r3Selection(),
      samEquivalents: equivalentsFor('washer-front-white', {
        width: 0.4,
        depth: 0.58,
        height: 0.85,
      }),
    });
    expect(r.record(WASHER).referenceDimensions!.equivalentProduct).toMatchObject({
      name: 'Example washer W1',
      evidenceSha256: r.report.samEquivalentsSha256,
    });
    expect(r.row(WASHER).grossDeviation).toBe(false);
    expect(r.record(WASHER).referenceDimensions!.references.map((x) => x.kind)).toEqual([
      'a02_target',
      'equivalent_product',
    ]);
    expect(r.record(WASHER).information).toContainEqual({
      code: 'reference_deviation',
      kind: 'equivalent_product',
      maxRatio: 0.5,
    });
    expect(proposeDeviationDrops(r.report).drops).toEqual([]);
  });
  it('builds and loads a pinned revision-3 selection with explicit reasons', () => {
    const base = selectionR2();
    const r3 = createSelectionRevision3({
      base,
      revision: 'r3-synthetic',
      reason: 'owner 2026-10-26: A-09 final facts',
      changes: [
        {
          source: 'renoda-sam3d',
          modelId: 'basin-pedestal',
          change: 'drop',
          reason: 'A-02 fit failed',
        },
        {
          source: 'renoda-sam3d',
          modelId: 'washer-top-load',
          change: 'add',
          reason: 'A replacement',
        },
      ],
      sourceArtifacts: base.sourceArtifacts,
    });
    const bytes = Buffer.from(stableJson(r3));
    const loaded = loadSelectionRevision3(bytes, sha256(bytes), base);
    expect(selectionCounts(loaded)).toEqual({ abo: 1, 'renoda-fixture': 1, 'renoda-sam3d': 2 });
    expect(() => loadSelectionRevision3(bytes, sha256('x'), base)).toThrow(
      'selection_pin_mismatch',
    );
    const otherBase = { ...base, records: base.records.slice(1) };
    expect(() => loadSelectionRevision3(bytes, sha256(bytes), otherBase)).toThrow(
      'selection_base_mismatch',
    );
    const miscounted = structuredClone(r3);
    if (miscounted.policy?.revision === 3) miscounted.policy.expectedCounts.abo = 2;
    const miscountedBytes = Buffer.from(stableJson(miscounted));
    expect(() => loadSelectionRevision3(miscountedBytes, sha256(miscountedBytes), base)).toThrow(
      'selection_count_mismatch',
    );
    const unlisted = structuredClone(r3);
    unlisted.records.pop();
    const unlistedBytes = Buffer.from(stableJson(unlisted));
    expect(() => loadSelectionRevision3(unlistedBytes, sha256(unlistedBytes), base)).toThrow(
      'selection_records_mismatch',
    );
    expect(() =>
      createSelectionRevision3({
        base,
        revision: 'r3',
        reason: 'x',
        changes: [{ source: 'abo', modelId: 'not-selected', change: 'drop', reason: 'x' }],
        sourceArtifacts: base.sourceArtifacts,
      }),
    ).toThrow('selection_change_invalid');
    // The pinned revision 3 resolves the synthetic bundle; revision 2 keeps working (above).
    const r = run(standardRecords(), { selection: loaded });
    expect(r.gate.seedAdmissible).toBe(false);
    const admitted = run(
      [
        aboRecord(),
        fixtureRecord(),
        samRecord(),
        samRecord('washer-top-load'),
        quarantinedSam(),
        rejectedSam(),
      ],
      {
        selection: loaded,
      },
    );
    expect(admitted.gate.seedBlockers).toEqual([]);
    expect(admitted.gate.seedAdmissible).toBe(true);
    expect(admitted.report.selection).toMatchObject({ policyRevision: 3, aOnly: [], bOnly: [] });
  });
  it('checks the reviewed pin deeply: sha, base, counts and total (F1)', () => {
    const base = selectionR2();
    const r3 = createSelectionRevision3({
      base,
      revision: 'r3-synthetic',
      reason: 'owner 2026-10-26: A-09 final facts',
      changes: [
        { source: 'renoda-sam3d', modelId: 'basin-pedestal', change: 'drop', reason: 'A-02 fit' },
        {
          source: 'renoda-sam3d',
          modelId: 'washer-top-load',
          change: 'add',
          reason: 'A replacement',
        },
      ],
      sourceArtifacts: base.sourceArtifacts,
    });
    const bytes = Buffer.from(stableJson(r3));
    const policy = r3.policy as Extract<NonNullable<Selection['policy']>, { revision: 3 }>;
    const pin: SelectionPin = {
      sha256: sha256(bytes),
      base: policy.base,
      expectedCounts: { abo: 1, 'renoda-fixture': 1, 'renoda-sam3d': 2 },
      total: 4,
    };
    expect(loadPinnedSelectionRevision3(bytes, base, pin).records).toHaveLength(4);
    // The default pin is the reviewed one; a synthetic file can never satisfy it.
    expect(() => loadPinnedSelectionRevision3(bytes, base)).toThrow('selection_pin_mismatch');
    expect(() =>
      loadPinnedSelectionRevision3(bytes, base, { ...pin, sha256: sha256('x') }),
    ).toThrow('selection_pin_mismatch');
    // A matching sha with other expectations: the tripwire fails after the sha check passes.
    expect(() =>
      loadPinnedSelectionRevision3(bytes, base, {
        ...pin,
        expectedCounts: { ...pin.expectedCounts, abo: 2 },
      }),
    ).toThrow('selection_count_mismatch');
    expect(() => loadPinnedSelectionRevision3(bytes, base, { ...pin, total: 5 })).toThrow(
      'selection_count_mismatch',
    );
    expect(() =>
      loadPinnedSelectionRevision3(bytes, base, {
        ...pin,
        base: { ...pin.base, revision: 'other' },
      }),
    ).toThrow('selection_base_mismatch');
    // A revision-2 file is never accepted, even under its own digest.
    const r2Bytes = Buffer.from(stableJson(base));
    expect(() =>
      loadPinnedSelectionRevision3(r2Bytes, base, { ...pin, sha256: sha256(r2Bytes) }),
    ).toThrow('selection_revision_invalid');
  });
});

describe('root aliases (C8)', () => {
  it('accepts exactly the fixed, non-overlapping allowlist', () => {
    expect(
      validateA09Aliases({ catalog: 'c', abo: 'a09/abo', fixtures: 'a09/fixtures', sam: 'sam' }),
    ).toEqual({
      catalog: 'c',
      abo: 'a09/abo',
      fixtures: 'a09/fixtures',
      sam: 'sam',
    });
    // `sam` and the existing `sam3d/` prefix are distinct path components.
    expect(() =>
      validateA09Aliases({ catalog: 'c', abo: 'a', fixtures: 'sam3dx', sam: 'sam' }),
    ).not.toThrow();
    // S7: B's reserved inspector-root prefixes and the final directory are off limits.
    for (const fixtures of ['sam3d', 'abo/x', 'control', 'fixtures'])
      expect(() => validateA09Aliases({ catalog: 'c', abo: 'a', fixtures, sam: 's' })).toThrow(
        'a09_alias_reserved',
      );
    expect(() =>
      validateA09Aliases(
        { catalog: 'c', abo: 'a', fixtures: 'c2/final/x', sam: 's' },
        { finalDir: 'c2/final' },
      ),
    ).toThrow('a09_alias_final_dir');
    expect(() =>
      validateA09Aliases(
        { catalog: 'c', abo: 'a', fixtures: 'f', sam: 's' },
        { finalDir: 'c/final' },
      ),
    ).not.toThrow();
    // S9: ASCII path allowlist.
    expect(() => validateA09Aliases({ catalog: 'c+d', abo: 'a', fixtures: 'f', sam: 's' })).toThrow(
      'a09_alias_unsafe',
    );
    for (const [aliases, code] of [
      [{ catalog: 'c', abo: 'a', fixtures: 'f' }, 'a09_alias_set_invalid'],
      [{ catalog: 'c', abo: 'a', fixtures: 'f', sam: 's', output: 'o' }, 'a09_alias_set_invalid'],
      [{ catalog: 'x', abo: 'x/abo', fixtures: 'f', sam: 's' }, 'a09_alias_overlap'],
      [{ catalog: 'c', abo: 'a', fixtures: 'f', sam: 'a' }, 'a09_alias_overlap'],
      [{ catalog: 'a09-missing', abo: 'a', fixtures: 'f', sam: 's' }, 'a09_alias_reserved'],
      [{ catalog: '../c', abo: 'a', fixtures: 'f', sam: 's' }, 'a09_alias_unsafe'],
      [{ catalog: '/abs', abo: 'a', fixtures: 'f', sam: 's' }, 'a09_alias_unsafe'],
    ] as const)
      expect(() => validateA09Aliases(aliases as Record<string, string>)).toThrow(code);
    expect(ALIASES.sam).toBe('a09/sam');
    expect(context().aliases).toBe(ALIASES);
  });
});

describe('review fixes (CV2-05a5-review-fixes S1–S9, K1–K10)', () => {
  it('S1: INPUTS pins compare root, path, digest and kind; fixtures cite all three manifests', () => {
    const first = aboRecord();
    const second = fixtureRecord();
    // The shared ledger is pinned with kind visual_ledger by the first record.
    second.sourceArtifacts.find((a) => a.kind === 'visual_ledger')!.kind = 'image';
    expect(() => parseA09Final(bundleFor([first, second], R2_IDS))).toThrow(
      'a09_input_pin_missing',
    );
    const fixture = fixtureRecord();
    fixture.sourceArtifacts = fixture.sourceArtifacts.filter((a) => a.kind !== 'fixtures_fix2');
    expect(() => parseA09Final(bundleFor([fixture], R2_IDS))).toThrow('a09_input_pin_missing');
    // A's approved_nominal re-citation of the record's own final receipt is accepted.
    expect(() => parseA09Final(bundleFor([fixtureRecord()], R2_IDS))).not.toThrow();
  });
  it("S2: front evidence must be one of the record's own re-hashed render receipts", () => {
    const abo = aboRecord();
    abo.attestations.front!.evidenceSha256 = abo.primary!.sha256;
    const r = run([abo]);
    expect(r.record(ABO).blockers).toContain('front_evidence_unbound');
    expect(r.reasons(ABO)).toContain('front_attestation_missing');
    // The gate refuses a binding that names another record's receipt.
    const clean = run();
    const fixtureView = clean.record(FIXTURE).receipts!.frontView!;
    const manifests = clean.manifests.map((m) => ({
      ...m,
      records: m.records.map((x) =>
        x.source === 'abo'
          ? {
              ...x,
              receipts: { ...x.receipts!, frontView: fixtureView },
              primary: {
                ...x.primary!,
                front: { ...x.primary!.front!, artifactSha256: fixtureView.sha256 },
              },
            }
          : x,
      ),
    }));
    const gate = evaluateGate(
      manifests,
      selectionR2(),
      DEFAULT_LIMITS,
      ROLES,
      LEAVES,
      clean.bundle.manifestSha256,
    );
    expect(gate.records.find((g) => g.id === ABO)!.reasons).toContain('front_attestation_missing');
    // K7: lineage or final-primary mismatch removes the front; a ledger mismatch the appearance.
    const lineage = aboRecord();
    lineage.attestations.front!.lineageSha256 = sha256('other a04');
    expect(run([lineage]).reasons(ABO)).toContain('front_attestation_missing');
    const primary = aboRecord();
    primary.attestations.front!.finalPrimarySha256 = sha256('other primary');
    expect(run([primary]).reasons(ABO)).toContain('front_attestation_missing');
    const ledger = aboRecord();
    ledger.attestations.appearance!.evidenceSha256 = sha256('other ledger');
    expect(run([ledger]).reasons(ABO)).toContain('appearance_attestation_missing');
  });
  it('S3/S9: licence links are http(s) and paths use the ASCII allowlist', () => {
    const ftp = aboRecord();
    ftp.licence = { ...ftp.licence!, termsUrl: 'ftp://example.test/terms' };
    expect(() => parseA09Final(bundleFor([ftp], R2_IDS))).toThrow('a09_record_invalid');
    const plus = aboRecord();
    plus.images[0]!.path = 'out/img/B000000001+1.jpg';
    expect(() => parseA09Final(bundleFor([plus], R2_IDS))).toThrow('a09_record_invalid');
  });
  it('S4: reason and flag codes named like Object members stay data', () => {
    const odd = quarantinedSam();
    odd.reasons = ['constructor'];
    odd.flags = [
      ...odd.flags,
      { code: 'constructor', detail: null },
      { code: 'hasownproperty', detail: null },
    ];
    const r = run([odd]);
    expect(r.record(BASIN).status).toBe('unknown');
    expect(r.record(BASIN).blockers).toContain('source_flag_unknown');
    expect(r.report.unrecognisedReasons.constructor).toEqual(['basin-pedestal']);
    expect(r.report.flagDispositions.constructor).toEqual({ disposition: 'block', count: 1 });
  });
  it('S5/S8: duplicate keys and deep JSON are refused; oversized records are blocked', () => {
    expect(() => parseStrictJson('{"a":1,"a":2}')).toThrow('duplicate_json_key');
    expect(() => parseStrictJson('{"a":1,"\\u0061":2}')).toThrow('duplicate_json_key');
    expect(parseStrictJson('{"a":{"a":1},"b":[{"a":1},{"a":2}]}')).toEqual({
      a: { a: 1 },
      b: [{ a: 1 }, { a: 2 }],
    });
    expect(() => parseStrictJson('['.repeat(65) + ']'.repeat(65))).toThrow('json_too_deep');
    expect(jsonDepth({ a: [1, { b: 2 }] })).toBe(3);
    const records = standardRecords();
    const bundle = bundleFor(records, R2_IDS);
    const line = Buffer.from(bundle.files['final-manifest-v1.jsonl'])
      .toString('utf8')
      .split('\n')[0]!;
    const duplicated = Buffer.from(line.replace('{', '{"status":"accepted",') + '\n');
    expect(() => parseA09Final(rebundle(bundle, 'final-manifest-v1.jsonl', duplicated))).toThrow(
      'duplicate_json_key',
    );
    const deep = aboRecord();
    let detail: unknown = 1;
    for (let i = 0; i < 12; i++) detail = [detail];
    deep.flags = [{ code: 'b_mapped_category_difference', detail: detail as never }];
    deep.reasons = ['gates_passed_with_flags'];
    expect(run([deep]).record(ABO).blockers).toContain('a09_json_too_deep');
    const many = aboRecord();
    many.receipts.a03 = Array.from(
      { length: A09_RECORD_CAPS.a03 + 1 },
      () => many.receipts.a03[0]!,
    );
    const big = run([finishRecord(many)]);
    expect(big.record(ABO).blockers).toContain('a09_record_too_large');
    expect(big.record(ABO).receipts!.a03).toHaveLength(A09_RECORD_CAPS.a03);
  });
  it('K1: the category override list is hash-pinned and unique', () => {
    const bytes = Buffer.from(
      stableJson({
        schemaVersion: 1,
        revision: 'r',
        overrides: [{ sourceId: 'a', categorySlug: 'tablo', reason: 'x' }],
      }),
    );
    expect(() => loadCategoryOverrides(bytes, sha256('other'))).toThrow(
      'category_overrides_pin_mismatch',
    );
    const dup = Buffer.from(
      stableJson({
        schemaVersion: 1,
        revision: 'r',
        overrides: [
          { sourceId: 'a', categorySlug: 'tablo', reason: 'x' },
          { sourceId: 'a', categorySlug: 'ayna', reason: 'y' },
        ],
      }),
    );
    expect(() => loadCategoryOverrides(dup, sha256(dup))).toThrow();
  });
  it('K2: an A-09 SAM record publishes exactly one studio and one room render', () => {
    const extra = samRecord();
    extra.images.push({
      ...extra.images[0]!,
      ...ref('sam', 'out/washer-front-white-photo.jpg'),
      role: 'source_photo',
    });
    const facts = factsFor([extra]);
    const r = run([extra], { processedFacts: facts });
    expect(r.reasons(WASHER)).toEqual(
      expect.arrayContaining(['source_photo_published', 'sam_image_set_invalid']),
    );
    const studioOnly = samRecord();
    studioOnly.images = [
      studioOnly.images[0]!,
      { ...studioOnly.images[0]!, ...ref('sam', 'out/washer-front-white-studio-2.png') },
    ];
    expect(run([studioOnly]).reasons(WASHER)).toContain('sam_image_set_invalid');
  });
  it('K3: an unregistered ABO model is structural only when accepted', () => {
    const registry = createAboRegistry({ 'sehpa|synthetic side table': ['B000000001'] }, 'r', {
      path: 'control/abo-families.json',
      sha256: sha256('families'),
    });
    const quarantined = aboRecord('B000000002');
    quarantined.status = 'quarantined';
    quarantined.reasons = ['legacy_asset_failure'];
    quarantined.selectedSeed = false;
    const r = run([aboRecord(), quarantined], { registry });
    expect(r.report.excluded).toEqual([
      { id: 'abo:B000000002', aStatus: 'quarantined', reason: 'family_unknown' },
    ]);
    expect(r.manifests[0]!.records.map((x) => x.modelId)).toEqual(['B000000001']);
    expect(() => run([aboRecord(), aboRecord('B000000002')], { registry })).toThrow(
      'family_unknown',
    );
  });
  it('K4: selection provenance must have been loaded in this run', () => {
    expect(() => run(standardRecords(), { sourceArtifacts: [] })).toThrow(
      'selection_artifact_unloaded',
    );
  });
  it('K7: scale basis kind per source and the ABO upstream item', () => {
    const abo = aboRecord();
    abo.scaleBasis = {
      kind: 'approved_nominal',
      values: abo.dimensions!,
      evidenceSha256: abo.receipts.a06!.sha256,
      basisNote: A09_MEASURED_BASIS_NOTE,
    };
    const a = run([abo]);
    expect(a.record(ABO).blockers).toContain('scale_evidence_record_mismatch');
    expect(a.reasons(ABO)).toContain('scale_basis_invalid');
    const sam = samRecord();
    sam.scaleBasis = {
      kind: 'source_model_extent',
      values: sam.dimensions!,
      evidenceSha256: sha256('x'),
    };
    const b = run([sam]);
    expect(b.record(WASHER).blockers).toContain('scale_evidence_record_mismatch');
    expect(b.reasons(WASHER)).toContain('scale_basis_missing');
    const item = aboRecord();
    item.upstreamItemId = 'ITEM-OTHER';
    expect(run([item]).record(ABO).blockers).toContain('upstream_item_mismatch');
    // id ≠ item_id in B's list: A's matching upstream item is accepted and kept separately.
    const mapped = [{ ...ABO_MAPPED[0]!, item_id: 'ITEM-OTHER' }, ABO_MAPPED[1]!];
    const kept = run([item], { aboMapped: mapped });
    expect(kept.record(ABO).blockers ?? []).not.toContain('upstream_item_mismatch');
    expect(kept.record(ABO)).toMatchObject({ modelId: 'B000000001', upstreamItemId: 'ITEM-OTHER' });
  });
  it('K8: SAM equivalents are a hash-pinned B input; the committed CV2-05a6 file loads', () => {
    const path = new URL(
      '../../../docs/tasks/catalog/CV2-05a6-sam-equivalents.json',
      import.meta.url,
    );
    const bytes = readFileSync(path);
    const loaded = loadSamEquivalents(bytes, sha256(bytes));
    expect(loaded.byModelId.size).toBe(13);
    expect(loaded.byModelId.get('split-ac-indoor')!.dimensions).toEqual({
      width: 0.837,
      depth: 0.189,
      height: 0.302,
    });
    expect(() => loadSamEquivalents(bytes, sha256('other'))).toThrow(
      'sam_equivalents_pin_mismatch',
    );
    expect(() => run(standardRecords(), { samEquivalents: loaded })).toThrow(
      'equivalent_unknown_model',
    );
  });
});

describe('CV2-05a7b supplement merge (§7)', () => {
  const HOB = 'renoda-fixture:hob-ceramic-60';
  const BASIN_RECT = 'renoda-sam3d:basin-countertop-rect';
  const K1 = () =>
    overrides([
      {
        sourceId: 'basin-countertop-rect',
        categorySlug: 'lavabo',
        winner: 'a',
        reason: 'owner/orchestrator 2026-10-26 D3',
      },
    ]);
  const runSupplement = (options: Parameters<typeof supplementScenario>[0] = {}) => {
    const s = supplementScenario(options);
    const result = adaptA09Final(s.bundle, s.ctx);
    const gate = evaluateGate(
      result.manifests,
      s.ctx.selection,
      DEFAULT_LIMITS,
      ROLES,
      LEAVES,
      s.bundle.manifestSha256,
    );
    const record = (id: string) =>
      result.manifests.flatMap((m) => m.records).find((r) => `${r.source}:${r.modelId}` === id)!;
    return { ...s, ...result, gate, record };
  };
  it('replaces exactly the 15 allowlisted records and reports the supplement', () => {
    expect(CV2_05A7_IDS).toEqual([...SUPPLEMENT_IDS].sort());
    expect(sha256(EXPECTATIONS_BYTES)).toBe(CV2_05A7_BASE_EXPECTATIONS_SHA256);
    const r = runSupplement({ overrides: { categoryOverrides: K1() } });
    expect(r.report.supplement).toMatchObject({
      manifestSha256: r.supplementBundle.manifestSha256,
      completedSha256: r.supplementBundle.completedSha256,
      statuses: { accepted: 2, quarantined: 13 },
    });
    expect(r.report.supplement!.replaced).toHaveLength(15);
    expect(r.manifests.flatMap((m) => m.records)).toHaveLength(19);
    expect(r.gate.sourceArtifacts.map((a) => a.path)).toEqual(
      expect.arrayContaining([
        'supplement:COMPLETED.json',
        'supplement:final-manifest-v1.jsonl',
        'output:COMPLETED.json',
      ]),
    );
    // C9: the new supplement reason is part of the evidence vocabulary.
    expect(A09_EVIDENCE_REASONS).toContain('cv2_05a7_scale_lineage_broken');
    expect(A09_REVIEW_REASONS).toContain('cv2_05a7_g2_decision_missing');
    expect(r.record('renoda-sam3d:fan-tower')).toMatchObject({ status: 'unknown' });
    expect(r.record('renoda-sam3d:fan-tower').sourceReasons).toEqual([
      'cv2_05a7_scale_lineage_broken',
    ]);
    expect(r.report.unrecognisedReasons).toEqual({});
  });
  it('admits the surface hob (ocak) and the K1 basin through the gate', () => {
    const r = runSupplement({ overrides: { categoryOverrides: K1() } });
    const admitted = (id: string) => r.gate.records.find((g) => g.id === id)!;
    expect(r.record(HOB)).toMatchObject({ categorySlug: 'ocak', mount: 'surface' });
    expect(admitted(HOB).reasons).toEqual([]);
    expect(r.record(BASIN_RECT)).toMatchObject({ categorySlug: 'lavabo', mount: 'surface' });
    expect(admitted(BASIN_RECT).reasons).toEqual([]);
    // Without the K1 row the A-vs-B difference stays unreviewed.
    const unreviewed = runSupplement();
    expect(unreviewed.record(BASIN_RECT).blockers).toContain('category_override_unreviewed');
  });
  it('refuses a base record whose status, reasons or flags differ from its expectation', () => {
    const drift = (edit: (record: A09Record) => void) => {
      const base = supplementBaseRecords();
      edit(base.find((r) => r.sourceId === 'fan-tower')!);
      return () => runSupplement({ base });
    };
    // Reasons only.
    expect(
      drift((r) => {
        r.reasons = ['a02_fit_failed', 'final_a01_missing', 'legacy_asset_failure'];
      }),
    ).toThrow('cv2_05a7_base_expectation_mismatch');
    // Flags only.
    expect(
      drift((r) => {
        r.flags = r.flags.filter((f) => f.code !== 'image_set_pending');
      }),
    ).toThrow('cv2_05a7_base_expectation_mismatch');
    // Status only (same reasons and flags): A's own schema ties status to reasons, so the
    // parsed base record is edited directly.
    const statusOnly = supplementBaseRecords();
    const parsedBase = parseA09Final(bundleFor(statusOnly, SUPPLEMENT_B_SELECTION));
    parsedBase.records.find((r) => r.sourceId === 'fan-tower')!.status = 'accepted';
    const parsedSupp = parseA09Final(bundleFor(supplementRecords(), SUPPLEMENT_B_SELECTION));
    expect(() => mergeA09Supplement(parsedBase, parsedSupp, EXPECTATIONS_BYTES)).toThrow(
      'cv2_05a7_base_expectation_mismatch',
    );
  });
  it('requires the supplement to re-pin the base input pack at the same path and digest', () => {
    const parsedBase = parseA09Final(bundleFor(supplementBaseRecords(), SUPPLEMENT_B_SELECTION));
    const parse = () => parseA09Final(bundleFor(supplementRecords(), SUPPLEMENT_B_SELECTION));
    expect(() => mergeA09Supplement(parsedBase, parse(), EXPECTATIONS_BYTES)).not.toThrow();
    const without = parse();
    without.inputs = without.inputs.filter((a) => a.kind !== 'input_pack');
    expect(() => mergeA09Supplement(parsedBase, without, EXPECTATIONS_BYTES)).toThrow(
      'cv2_05a7_input_pack_mismatch',
    );
    const otherPath = parse();
    otherPath.inputs = otherPath.inputs.map((a) =>
      a.kind === 'input_pack' ? { ...a, path: 'a09/control-v1/other-pack.json' } : a,
    );
    expect(() => mergeA09Supplement(parsedBase, otherPath, EXPECTATIONS_BYTES)).toThrow(
      'cv2_05a7_input_pack_mismatch',
    );
    const otherDigest = parse();
    otherDigest.inputs = otherDigest.inputs.map((a) =>
      a.kind === 'input_pack' ? { ...a, sha256: sha256('other pack') } : a,
    );
    expect(() => mergeA09Supplement(parsedBase, otherDigest, EXPECTATIONS_BYTES)).toThrow(
      'cv2_05a7_input_pack_mismatch',
    );
  });
  it('refuses unknown, extra or missing ids', () => {
    const missing = supplementRecords().filter((r) => r.sourceId !== 'fan-tower');
    expect(() => runSupplement({ supplement: missing })).toThrow('cv2_05a7_supplement_ids_invalid');
    const extra = [...supplementRecords(), samRecord('washer-top-load')];
    expect(() => runSupplement({ supplement: extra })).toThrow('cv2_05a7_supplement_ids_invalid');
    const s = supplementScenario();
    const wrongPin = Buffer.from(EXPECTATIONS_BYTES.toString('utf8') + ' ');
    expect(() =>
      parseA09Bundles(s.bundle, { bundle: s.supplementBundle, expectations: wrongPin }),
    ).toThrow('cv2_05a7_expectations_pin_mismatch');
  });
  it('parses each bundle on its own: supplement COMPLETED tampering and wrong-bundle bindings fail', () => {
    const s = supplementScenario();
    const parse = (supplement: A09FinalBundle) =>
      parseA09Bundles(s.bundle, { bundle: supplement, expectations: EXPECTATIONS_BYTES });
    expect(() => parse({ ...s.supplementBundle, completedSha256: sha256('x') })).toThrow(
      'a09_completed_pin_mismatch',
    );
    expect(() =>
      parse({
        ...s.supplementBundle,
        files: { ...s.supplementBundle.files, 'SUMMARY.json': Buffer.from('{}') },
      }),
    ).toThrow('hash_mismatch');
    // A supplement record whose output-root artifact names the base bundle's export.
    const supp = supplementRecords();
    const hob = supp.find((r) => r.sourceId === 'fixture-hob-ceramic-60')!;
    hob.sourceArtifacts.push({
      root: 'output',
      path: 'fixture-approved-nominal.json',
      kind: 'approved_nominal',
      sha256: sha256(s.bundle.files['fixture-approved-nominal.json']),
    });
    expect(() => parse(bundleFor(supp, SUPPLEMENT_B_SELECTION))).toThrow('hash_mismatch');
  });
  it('requires disjoint nominal exports and consistent pins', () => {
    const base = supplementBaseRecords();
    // A model in both bundles' nominal exports.
    const s = supplementScenario();
    const parsedBase = parseA09Final(s.bundle);
    const parsedSupp = parseA09Final(s.supplementBundle);
    parsedBase.nominal['renoda-fixture'].set('hob-ceramic-60', { width: 1, depth: 1, height: 1 });
    expect(() => mergeA09Supplement(parsedBase, parsedSupp, EXPECTATIONS_BYTES)).toThrow(
      'cv2_05a7_nominal_conflict',
    );
    // One path pinned to two digests across the bundles.
    const conflicting = supplementRecords();
    const hob = conflicting.find((r) => r.sourceId === 'fixture-hob-ceramic-60')!;
    const shared = base[0]!.receipts.a04!;
    hob.modifications.push({
      kind: 'cv2_05a7_surface_binding',
      receipt: { ...shared, sha256: sha256('other') },
      note: 'x',
    });
    expect(() => runSupplement({ base, supplement: conflicting })).toThrow('conflicting_hash_pin');
  });
  it('rejects equivalentProduct in a supplement record and checks equivalents on the merged view (C1, K8)', () => {
    const supp = supplementRecords();
    const basin = supp.find((r) => r.sourceId === 'basin-countertop-rect')!;
    (basin.referenceDimensions as Record<string, unknown>).equivalentProduct = {
      name: 'x',
      url: 'https://example.test/x',
      sourceKind: 'retailer',
      dimensions: { width: 0.6, depth: 0.4, height: 0.12 },
    };
    expect(() => runSupplement({ supplement: supp })).toThrow('a09_record_invalid');
    // The 13 committed CV2-05a6 ids exist only in the merged view.
    const path = new URL(
      '../../../docs/tasks/catalog/CV2-05a6-sam-equivalents.json',
      import.meta.url,
    );
    const bytes = readFileSync(path);
    const equivalents = loadSamEquivalents(bytes, sha256(bytes));
    expect(() => run(standardRecords(), { samEquivalents: equivalents })).toThrow(
      'equivalent_unknown_model',
    );
    const merged = runSupplement({
      overrides: { categoryOverrides: K1(), samEquivalents: equivalents },
    });
    expect(merged.record(BASIN_RECT).referenceDimensions!.equivalentProduct).toMatchObject({
      evidenceSha256: sha256(bytes),
    });
  });
  it('produces byte-identical output on a rerun', () => {
    const first = runSupplement({ overrides: { categoryOverrides: K1() } });
    const second = runSupplement({ overrides: { categoryOverrides: K1() } });
    expect(stableJson(second.manifests)).toBe(stableJson(first.manifests));
    expect(stableJson(second.report)).toBe(stableJson(first.report));
    expect(stableJson(second.gate)).toBe(stableJson(first.gate));
  });
});
