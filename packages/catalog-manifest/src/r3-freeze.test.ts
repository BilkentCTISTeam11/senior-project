import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  A09_REVIEWED_PINS,
  a09SourceId,
  CategoryRolesSchema,
  checkR3Difference,
  CV2_05A7_IDS,
  deriveR3Overrides,
  loadCategoryOverrides,
  loadPinnedSelectionRevision3,
  loadSamEquivalents,
  parseStrictJson,
  r3DeviationDrops,
  R3_BASIN_OVERRIDE,
  R3_REPORT_PINS,
  selectionCounts,
  SelectionSchema,
  sha256,
  stableJson,
  verifyR3PNumbers,
  verifyR3ReportIdentity,
  type R3Change,
  type Selection,
  type R3ReportIdentity,
  type R3ReportRow,
  type Source,
} from './index';

type Row = R3ReportRow;
const row = (source: Source, modelId: string, extra: Partial<Row> = {}): Row => ({
  id: `${source}:${modelId}`,
  sourceId: a09SourceId(source, modelId),
  source,
  modelId,
  aStatus: 'accepted',
  selected: true,
  blockers: [],
  grossDeviation: false,
  referenceDeviation: [],
  equivalents: [],
  category: { a: 'sehpa', b: 'sehpa', used: 'a', slug: 'sehpa' },
  ...extra,
});
const unreviewed = (a: string | null, b: string | null) => ({
  blockers: ['category_override_unreviewed'],
  category: { a, b, used: 'b' as const, slug: b ?? 'none' },
});
const ids = (...rows: Row[]) => new Set(rows.map((r) => r.id));

describe('a09SourceId (F3)', () => {
  it('follows A: abo- and fixture- prefixes, bare SAM id', () => {
    expect(a09SourceId('abo', 'B0857JPHNF')).toBe('abo-B0857JPHNF');
    expect(a09SourceId('renoda-fixture', 'hob-ceramic-60')).toBe('fixture-hob-ceramic-60');
    expect(a09SourceId('renoda-sam3d', 'toaster-oven')).toBe('toaster-oven');
  });
});

describe('deriveR3Overrides (K1, CV2-05a7d 1.5)', () => {
  const basin = row('renoda-sam3d', 'basin-countertop-rect', unreviewed('lavabo', 'lavabo-dolabi'));
  it('derives one row per blocked, r3-selected record; A wins; basin row is hand-written', () => {
    const abo = row('abo', 'B000000002', unreviewed('tablo', 'perde'));
    const none = row('abo', 'B000000003', unreviewed('kitaplik', null));
    const fixture = row('renoda-fixture', 'hob-x', unreviewed('ocak', 'firin'));
    const clean = row('abo', 'B000000004');
    const dropped = row('abo', 'B000000005', unreviewed('tablo', 'perde'));
    const report = { records: [basin, abo, none, fixture, clean, dropped] };
    const out = deriveR3Overrides(report, ids(basin, abo, none, fixture, clean));
    expect(out.map((o) => o.sourceId)).toEqual([
      'abo-B000000002',
      'abo-B000000003',
      'basin-countertop-rect',
      'fixture-hob-x',
    ]);
    expect(out.every((o) => o.winner === 'a')).toBe(true);
    expect(out[0]).toEqual({
      sourceId: 'abo-B000000002',
      categorySlug: 'tablo',
      winner: 'a',
      reason: 'A-09 reviewed category tablo; B maps perde (CV2-05a5 C6)',
    });
    expect(out[1]!.reason).toBe('A-09 reviewed category kitaplik; B maps none (CV2-05a5 C6)');
    expect(out[2]).toEqual(R3_BASIN_OVERRIDE);
    // Reasons carry no equivalent names or URLs (C14).
    expect(JSON.stringify(out)).not.toMatch(/https?:/);
  });
  it('adds the basin row even without a mechanical twin and rejects a conflicting twin', () => {
    const clean = row('renoda-sam3d', 'basin-countertop-rect');
    expect(deriveR3Overrides({ records: [clean] }, ids(clean))).toEqual([R3_BASIN_OVERRIDE]);
    const wrong = row('renoda-sam3d', 'basin-countertop-rect', unreviewed('lavabo-dolabi', 'x'));
    expect(() => deriveR3Overrides({ records: [wrong] }, ids(wrong))).toThrow(
      'r3_basin_category_mismatch',
    );
    expect(() => deriveR3Overrides({ records: [] }, new Set())).toThrow('r3_basin_not_selected');
  });
  it('fails closed on id-convention and missing-category defects', () => {
    const bad = {
      ...row('abo', 'B000000002', unreviewed('tablo', 'perde')),
      sourceId: 'B000000002',
    };
    expect(() => deriveR3Overrides({ records: [basin, bad] }, ids(basin, bad))).toThrow(
      'r3_id_convention_mismatch',
    );
    const missing = row('abo', 'B000000002', unreviewed(null, 'perde'));
    expect(() => deriveR3Overrides({ records: [basin, missing] }, ids(basin, missing))).toThrow(
      'r3_override_category_missing',
    );
  });
});

describe('r3DeviationDrops (C1 on the revision-3 set)', () => {
  const gross = { kind: 'a02_target' as const, maxRatio: 3, axes: {}, gross: true };
  const leaves = new Set(['sehpa']);
  it('evaluates the r3 set, not the pass-P selection, and recomputes equivalents', () => {
    const deviant = row('abo', 'B000000010', { selected: false, grossDeviation: true });
    deviant.referenceDeviation = [gross];
    const peer = row('abo', 'B000000011', { selected: false });
    const report = { records: [deviant, peer], referenceDeviationGrossRatio: 2 };
    // Not in r3: never evaluated.
    expect(r3DeviationDrops(report, new Set(), leaves)).toEqual({ drops: [], kept: [] });
    // In r3 without an equivalent: kept with the information flag.
    const kept = r3DeviationDrops(report, ids(deviant), leaves);
    expect(kept.drops).toEqual([]);
    expect(kept.kept.map((k) => k.id)).toEqual([deviant.id]);
    // In r3 with an accepted, selected, non-deviant peer in the same leaf: dropped.
    const dropped = r3DeviationDrops(report, ids(deviant, peer), leaves);
    expect(dropped.drops.map((d) => d.modelId)).toEqual(['B000000010']);
    expect(dropped.drops[0]!.reason).toContain('equivalents abo:B000000011');
    // K1 rows use A's slug (P has no override file, S does): a peer only counts in A's leaf.
    const overriddenDeviant = row('abo', 'B000000012', {
      grossDeviation: true,
      referenceDeviation: [gross],
      category: { a: 'sehpa', b: 'kitaplik', used: 'b', slug: 'kitaplik' },
    });
    const otherLeaf = new Set(['sehpa', 'kitaplik']);
    const twoRows = { records: [overriddenDeviant, peer], referenceDeviationGrossRatio: 2 };
    const both = ids(overriddenDeviant, peer);
    expect(r3DeviationDrops(twoRows, both, otherLeaf).drops).toEqual([]);
    expect(
      r3DeviationDrops(twoRows, both, otherLeaf, new Set([overriddenDeviant.sourceId])).drops.map(
        (d) => d.modelId,
      ),
    ).toEqual(['B000000012']);
    // Stale equivalents in the report (built with another selection) do not leak in.
    const stale = { ...deviant, selected: true, equivalents: ['abo:gone'] };
    expect(
      r3DeviationDrops({ ...report, records: [stale, peer] }, ids(deviant), leaves).drops,
    ).toEqual([]);
  });
});

describe('verifyR3PNumbers (K9 closure and id guards)', () => {
  const mk = (n: number, inR2: number) => {
    const rows: Row[] = [];
    const r2Records: { source: Source; modelId: string }[] = [];
    const r3Records: { source: Source; modelId: string }[] = [];
    for (let i = 0; i < n; i++) {
      const r = row('abo', `B${String(i).padStart(9, '0')}`);
      rows.push(r);
      if (i < inR2) r2Records.push({ source: 'abo', modelId: r.modelId });
      if (i !== 0) r3Records.push({ source: 'abo', modelId: r.modelId });
    }
    const wrap = (records: typeof r2Records): Selection => ({
      schemaVersion: 1,
      revision: 'synthetic',
      sourceArtifacts: [{ kind: 'source_list', path: 'x.json', sha256: sha256('x') }],
      records,
    });
    return { rows, r2: wrap(r2Records), r3: wrap(r3Records) };
  };
  const numbers = {
    accepted: 6,
    acceptedInR2: 5,
    acceptedNotInR2: 1,
    ownerDropped: 'abo:B000000000',
  };
  const pin = { expectedCounts: { abo: 5, 'renoda-fixture': 0, 'renoda-sam3d': 0 }, total: 5 };
  const report = (rows: Row[], missing: string[] = []) => ({
    records: rows,
    selection: { missingFromA: missing },
  });
  it('accepts the closed arithmetic and returns the numbers', () => {
    const { rows, r2, r3 } = mk(6, 5);
    expect(verifyR3PNumbers(report(rows), r2, r3, pin, numbers)).toEqual({
      accepted: 6,
      acceptedInR2: 5,
      acceptedNotInR2: 1,
    });
  });
  it('stops on count, acceptance, id-convention and number defects', () => {
    const { rows, r2, r3 } = mk(6, 5);
    expect(() => verifyR3PNumbers(report(rows), r2, r3, { ...pin, total: 6 }, numbers)).toThrow(
      'r3_count_mismatch',
    );
    expect(() =>
      verifyR3PNumbers(
        report(rows.map((r, i) => (i === 3 ? { ...r, aStatus: 'quarantined' as const } : r))),
        r2,
        r3,
        pin,
        numbers,
      ),
    ).toThrow('r3_selected_not_accepted');
    expect(() =>
      verifyR3PNumbers(
        report(rows.map((r, i) => (i === 2 ? { ...r, sourceId: r.modelId } : r))),
        r2,
        r3,
        pin,
        numbers,
      ),
    ).toThrow('r3_id_convention_mismatch');
    expect(() => verifyR3PNumbers(report(rows), r2, r3, pin, { ...numbers, accepted: 7 })).toThrow(
      'r3_p_numbers_mismatch',
    );
    expect(() =>
      verifyR3PNumbers(report(rows), r2, r3, pin, { ...numbers, ownerDropped: 'abo:B000000005' }),
    ).toThrow('r3_p_numbers_mismatch');
    expect(() => verifyR3PNumbers(report(rows, ['abo:gone']), r2, r3, pin, numbers)).toThrow(
      'r3_p_numbers_mismatch',
    );
  });
});

describe('checkR3Difference (F5)', () => {
  const change = (source: Source, modelId: string, kind: 'add' | 'drop'): R3Change => ({
    source,
    modelId,
    change: kind,
    reason: 'r',
  });
  const changes = [
    change('abo', 'A1', 'add'),
    change('abo', 'D1', 'drop'),
    change('abo', 'OWNER', 'drop'),
    change('renoda-sam3d', 'toaster-oven', 'drop'),
  ];
  const ownerOnly = ['abo:OWNER', 'renoda-sam3d:toaster-oven'];
  it('accepts the expected sets and reports the owner-only changes', () => {
    expect(checkR3Difference({ aOnly: ['abo:A1'], bOnly: ['abo:D1'] }, changes, ownerOnly)).toEqual(
      {
        aOnly: ['abo:A1'],
        bOnly: ['abo:D1'],
        ownerOnlyUsed: ['abo:OWNER', 'renoda-sam3d:toaster-oven'],
      },
    );
    // toaster-oven may also appear in B-only when A's record is not selected.
    expect(
      checkR3Difference(
        { aOnly: ['abo:A1'], bOnly: ['abo:D1', 'renoda-sam3d:toaster-oven'] },
        changes,
        ownerOnly,
      ).ownerOnlyUsed,
    ).toEqual(['abo:OWNER']);
  });
  it('stops on any other difference', () => {
    expect(() =>
      checkR3Difference({ aOnly: ['abo:A1', 'abo:X'], bOnly: ['abo:D1'] }, changes, ownerOnly),
    ).toThrow('r3_difference_a_only_mismatch');
    expect(() => checkR3Difference({ aOnly: [], bOnly: ['abo:D1'] }, changes, ownerOnly)).toThrow(
      'r3_difference_a_only_mismatch',
    );
    expect(() =>
      checkR3Difference({ aOnly: ['abo:A1'], bOnly: ['abo:D1', 'abo:Y'] }, changes, ownerOnly),
    ).toThrow('r3_difference_b_only_mismatch');
    expect(() =>
      checkR3Difference({ aOnly: ['abo:A1'], bOnly: [] }, changes, ['abo:OWNER']),
    ).toThrow('r3_difference_unlisted_change');
  });
});

describe('verifyR3ReportIdentity (F6)', () => {
  const good = (): R3ReportIdentity => ({
    manifestSha256: R3_REPORT_PINS.manifestSha256,
    completedSha256: R3_REPORT_PINS.completedSha256,
    samEquivalentsSha256: R3_REPORT_PINS.samEquivalentsSha256,
    selection: { sha256: R3_REPORT_PINS.baseSelectionSha256 },
    supplement: {
      manifestSha256: R3_REPORT_PINS.supplementManifestSha256,
      completedSha256: R3_REPORT_PINS.supplementCompletedSha256,
      replaced: [...CV2_05A7_IDS].reverse(),
    },
    unrecognisedReasons: {},
  });
  it('accepts exactly the pinned inputs and names the first mismatching field', () => {
    expect(() => verifyR3ReportIdentity(good())).not.toThrow();
    const cases: [string, (r: R3ReportIdentity) => void][] = [
      ['manifest', (r) => void (r.manifestSha256 = sha256('x'))],
      ['completed', (r) => void (r.completedSha256 = sha256('x'))],
      ['selection', (r) => void (r.selection.sha256 = sha256('x'))],
      ['equivalents', (r) => void (r.samEquivalentsSha256 = null)],
      ['supplement_manifest', (r) => void (r.supplement = null)],
      ['supplement_completed', (r) => void (r.supplement!.completedSha256 = sha256('x'))],
      ['supplement_replaced', (r) => void r.supplement!.replaced.pop()],
      ['unrecognised_reasons', (r) => void (r.unrecognisedReasons = { x: ['abo-1'] })],
    ];
    for (const [field, mutate] of cases) {
      const report = good();
      mutate(report);
      expect(() => verifyR3ReportIdentity(report)).toThrow(`r3_report_${field}_mismatch`);
    }
  });
});

const CITED = [
  {
    kind: 'source_list',
    path: 'abo-mapped.json',
    sha256: '0cfd7fb1154101e6a4500e1bae71fdafc9f657ea35c9741bd1f203b5f4492da6',
  },
  {
    kind: 'source_list',
    path: 'abo-families.json',
    sha256: '9c937870a06b6b4514bc6a2fa18e71b3fb62a344c79cf74b2e5228de01e462ec',
  },
  {
    kind: 'source_list',
    path: 'seed-curated-abo.json',
    sha256: '7bc36e98c86ae7b898529116af50d0fdd5783f0788142756a47b1e35108ad4b9',
  },
  {
    kind: 'source_list',
    path: 'sam3d-sources.json',
    sha256: '6cc84520aab100ee65805bbf373855a6d6a5db389d1940a9d1e7d3ccdf86e79a',
  },
  {
    kind: 'taxonomy',
    path: 'catalog.json',
    sha256: '462385fdc50af587a824499572eb18b575832ea20f4f2082a0c13158f8d30cc3',
  },
  {
    kind: 'taxonomy',
    path: 'category-roles.json',
    sha256: 'b7bfdd208608fc372193667d3b9544a22a2cb3e7578e21825862b57decf25f5b',
  },
  {
    kind: 'source_list',
    path: 'fixture-sources.json',
    sha256: '071f4d4d80edd5f21b6d0cb1bef63865baaa6093d07aa01b0874089664c22e3e',
  },
  {
    kind: 'source_list',
    path: 'fixture-fixes.json',
    sha256: '0b78d2bd49389a99701fecaf62633caeae59a5a55bb0bd458c74b2bde6029c16',
  },
];

describe('frozen revision-3 data against the reviewed pins', () => {
  const file = (path: string) => readFileSync(new URL(path, import.meta.url));
  const data = (name: string) => file(`../data/${name}`);
  const json = (bytes: Buffer) => parseStrictJson(bytes.toString('utf8'));
  const r2Bytes = data('selection-r2.json');
  const r3Bytes = data('selection-r3.json');
  const overridesBytes = data('category-overrides-r3.json');
  // CV2-05f: the compiled reviewed pin is the r4 list (the 30 frozen r3 rows plus the bulk corrections); the r3 file stays as the frozen history
  const overridesR4Bytes = data('category-overrides-r4.json');
  const equivalentsBytes = file('../../../docs/tasks/catalog/CV2-05a6-sam-equivalents.json');
  const r2 = SelectionSchema.parse(json(r2Bytes));
  const r3 = loadPinnedSelectionRevision3(r3Bytes, r2);
  const key = (r: { source: string; modelId: string }) => `${r.source}:${r.modelId}`;

  it('pins the base, selection, overrides and equivalents by sha', () => {
    expect(sha256(r2Bytes)).toBe(R3_REPORT_PINS.baseSelectionSha256);
    expect(sha256(r2Bytes)).toBe(A09_REVIEWED_PINS.selection.base.sha256);
    expect(sha256(stableJson(r2))).toBe(sha256(r2Bytes));
    expect(r2.revision).toBe(A09_REVIEWED_PINS.selection.base.revision);
    expect(sha256(r3Bytes)).toBe(A09_REVIEWED_PINS.selection.sha256);
    expect(sha256(overridesR4Bytes)).toBe(A09_REVIEWED_PINS.categoryOverridesSha256);
    expect(sha256(equivalentsBytes)).toBe(A09_REVIEWED_PINS.samEquivalentsSha256);
    expect(sha256(equivalentsBytes)).toBe(R3_REPORT_PINS.samEquivalentsSha256);
    // Written as stableJson bytes, so prettier reformatting cannot move a pin.
    expect(r3Bytes.toString('utf8')).toBe(stableJson(r3));
    expect(overridesBytes.toString('utf8')).toBe(stableJson(json(overridesBytes)));
    expect(overridesR4Bytes.toString('utf8')).toBe(stableJson(json(overridesR4Bytes)));
    expect(() =>
      loadCategoryOverrides(overridesR4Bytes, A09_REVIEWED_PINS.categoryOverridesSha256),
    ).not.toThrow();
    expect(() =>
      loadSamEquivalents(equivalentsBytes, A09_REVIEWED_PINS.samEquivalentsSha256),
    ).not.toThrow();
  });
  it('has 212/27/28 = 267 and exactly the ten reviewed changes', () => {
    expect(selectionCounts(r3)).toEqual(A09_REVIEWED_PINS.selection.expectedCounts);
    expect(selectionCounts(r3)).toEqual({ abo: 212, 'renoda-fixture': 27, 'renoda-sam3d': 28 });
    expect(r3.records).toHaveLength(267);
    expect(A09_REVIEWED_PINS.selection.total).toBe(267);
    const policy = r3.policy as Extract<NonNullable<typeof r3.policy>, { revision: 3 }>;
    expect(policy.changes.map((c) => `${c.change} ${key(c)}`).sort()).toEqual(
      [
        'add abo:B073P1RDKL',
        'add abo:B0754K96NT',
        'add abo:B075HXBCKQ',
        'add abo:B075YLTF7Q',
        'drop abo:B0754KHKCX',
        'drop abo:B07B4Z9BS4',
        'drop abo:B07WBYQQ8F',
        'drop abo:B0857JPHNF',
        'add renoda-fixture:range-hood-island-steel-900',
        'drop renoda-sam3d:toaster-oven',
      ].sort(),
    );
    const selected = new Set(r3.records.map(key));
    expect(selected.has('renoda-sam3d:toaster-oven')).toBe(false);
    expect(selected.has('abo:B0857JPHNF')).toBe(false);
    for (const c of policy.changes) expect(selected.has(key(c))).toBe(c.change === 'add');
    // Re-added ids leave the revision-2 exclusions; the rest stay recorded.
    expect(policy.excluded.map(key)).toHaveLength(10);
    expect(policy.excluded.some((e) => selected.has(key(e)))).toBe(false);
    // Supplement records the owner kept (3 of the 13 SAM ids, both hobs) stay selected.
    for (const id of ['basin-countertop-rect', 'split-ac-indoor', 'water-heater-instant-3l'])
      expect(selected.has(`renoda-sam3d:${id}`)).toBe(true);
    for (const id of ['hob-ceramic-60', 'hob-gas-60'])
      expect(selected.has(`renoda-fixture:${id}`)).toBe(true);
  });
  it('has unique, selected, leaf-valid K1 rows and the basin row', () => {
    const overrides = json(overridesBytes) as {
      revision: string;
      overrides: { sourceId: string; categorySlug: string; winner: string; reason: string }[];
    };
    expect(overrides.revision).toBe('r3-k1-a09-final-plus-05a7');
    const rows = overrides.overrides;
    expect(new Set(rows.map((o) => o.sourceId)).size).toBe(rows.length);
    expect(rows.every((o) => o.winner === 'a')).toBe(true);
    const categories = (
      json(readFileSync(new URL('../../../seed/catalog.json', import.meta.url))) as {
        categories: { slug: string; parentSlug: string | null }[];
      }
    ).categories;
    const parents = new Set(categories.flatMap((c) => (c.parentSlug ? [c.parentSlug] : [])));
    const leaves = new Set(categories.filter((c) => !parents.has(c.slug)).map((c) => c.slug));
    const roles = CategoryRolesSchema.parse(json(data('category-roles.json')));
    for (const o of rows) {
      expect(leaves.has(o.categorySlug)).toBe(true);
      expect(Object.hasOwn(roles, o.categorySlug)).toBe(true);
      expect(o.reason).not.toMatch(/https?:/);
    }
    const bySourceId = new Map(r3.records.map((r) => [a09SourceId(r.source, r.modelId), r]));
    for (const o of rows) expect(bySourceId.has(o.sourceId)).toBe(true);
    expect(rows.find((o) => o.sourceId === 'basin-countertop-rect')).toEqual(R3_BASIN_OVERRIDE);
    expect(roles['lavabo']!.mounts).toEqual(['surface']);
  });
  it('the r4 override list is the frozen r3 list plus one strict row per bulk category correction', () => {
    type Row = { sourceId: string; categorySlug: string; winner: string; reason: string };
    const r3Rows = (json(overridesBytes) as { overrides: Row[] }).overrides;
    const r4 = json(overridesR4Bytes) as { revision: string; overrides: Row[] };
    expect(r4.revision).toBe('r4-k1-a09-final-plus-05a7-plus-05f-bulk');
    expect(r4.overrides.slice(0, r3Rows.length)).toEqual(r3Rows);
    const bulk = r4.overrides.slice(r3Rows.length);
    expect(bulk).toHaveLength(545);
    expect(new Set(r4.overrides.map((o) => o.sourceId)).size).toBe(r4.overrides.length);
    const categories = (
      json(readFileSync(new URL('../../../seed/catalog.json', import.meta.url))) as {
        categories: { slug: string; parentSlug: string | null }[];
      }
    ).categories;
    const parents = new Set(categories.flatMap((c) => (c.parentSlug ? [c.parentSlug] : [])));
    const leaves = new Set(categories.filter((c) => !parents.has(c.slug)).map((c) => c.slug));
    const roles = CategoryRolesSchema.parse(json(data('category-roles.json')));
    for (const o of bulk) {
      expect(o.sourceId).toMatch(/^abo-[A-Za-z0-9]{10}$/);
      expect(o.winner).toBe('a');
      expect(leaves.has(o.categorySlug) && roles[o.categorySlug]?.role === 'object').toBe(true);
      expect(o.reason).toMatch(/^CV2-05f bulk category correction \(/);
      expect(o.reason).not.toMatch(/https?:/);
    }
  });
  it('cites exactly the eight reviewed artifacts at their literal digests', () => {
    expect(r3.sourceArtifacts).toEqual(r2.sourceArtifacts);
    expect(r3.sourceArtifacts).toEqual(CITED);
    // Committed or already tracked files must equal the cited bytes.
    const tracked: Record<string, Buffer> = {
      'catalog.json': file('../../../seed/catalog.json'),
      'category-roles.json': data('selection-r2-sources/category-roles.json'),
      'fixture-sources.json': data('selection-r2-sources/fixture-sources.json'),
      'fixture-fixes.json': data('selection-r2-sources/fixture-fixes.json'),
    };
    for (const [name, bytes] of Object.entries(tracked))
      expect(sha256(bytes), name).toBe(CITED.find((a) => a.path === name)!.sha256);
    // The current role table is newer than the cited one (carriesItems); mounts stay equal.
    expect(sha256(file('../data/category-roles.json'))).not.toBe(
      sha256(tracked['category-roles.json']!),
    );
  });
  // A-owned assets are untracked and absent from a clean checkout: the skip is reported by vitest.
  for (const name of [
    'abo-mapped.json',
    'abo-families.json',
    'seed-curated-abo.json',
    'sam3d-sources.json',
  ]) {
    const url = new URL(`../../../docs/tasks/catalog/assets/${name}`, import.meta.url);
    it.skipIf(!existsSync(url))(`A-owned asset ${name} equals its cited digest`, () => {
      expect(sha256(readFileSync(url))).toBe(CITED.find((a) => a.path === name)!.sha256);
    });
  }
});
