import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import {
  layoutUnreachableOpenings, previousAnchorsOf, previousSurfaceBindingsOf, validateScene,
  type CandidateInput, type LayoutObjective, type LayoutResult, type ProductDims, type SelectionResult,
} from '@keyif/scene-engine';
import { arrangeIntentOf } from './arrange-intent';
import { intentSafetyOf } from './intent-safety';
import {
  CandidatePool, compareOrigins, completenessOf, defaultMaterialise, globalLayoutScoreMode, ORIGIN_RANK, originKindIndex,
  preservationPolicyOf, type LayoutScoreFailure, type LayoutScoreTrace, type PoolEntry,
} from './candidate-pool';
import type { PreUnplaced, SolvedArrangement } from './pipeline';
import { captureSafe } from './proposal-trace';
import { graphEntitiesOf } from './relation-graph';
import type { StageRunner } from './stage-runner';

/*
 * AI-33 Phase 3 agent C (design 5, 6.1, 6.2, 6.4, 6.5, 7.3): the candidate pool in isolation. The engine selector is replaced by a scripted
 * fake (so pool mechanics are tested whatever the objective decides); a final block runs the REAL engine once agents A / B have landed.
 */
type Pick = (cands: readonly CandidateInput<PoolEntry>[]) => { id: string; acceptable?: boolean; floorReport?: unknown };
const state = vi.hoisted(() => ({
  builds: [] as { options: unknown; relations: unknown }[],
  throwBuild: false,
  pick: undefined as undefined | Pick,
  throwSelect: false,
  selects: 0,
  real: true,
}));
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const real = await importOriginal<typeof import('@keyif/scene-engine')>();
  const fakeId = (scene: SceneDocument) => {
    const pose = [...scene.items].sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((i) => [i.id, i.productId, i.anchor, i.parentItemId ?? null, ...[i.position.x, i.position.y, i.position.z, i.rotationY].map((v) => Math.round(v * 1e4) / 1e4)]);
    const json = JSON.stringify(pose);
    let h = 0x811c9dc5;
    for (let i = 0; i < json.length; i++) h = Math.imul(h ^ json.charCodeAt(i), 0x01000193) >>> 0;
    return `c:${h.toString(16).padStart(8, '0')}`;
  };
  return {
    ...real,
    buildRelationGraph: (args: Parameters<typeof real.buildRelationGraph>[0]) => {
      state.builds.push({ options: args.options, relations: args.relations });
      if (state.throwBuild) throw new Error('boom');
      return real.buildRelationGraph(args);
    },
    candidateIdOf: (scene: SceneDocument) => {
      try { return real.candidateIdOf(scene); } catch { return fakeId(scene); } // the M0 stub throws until agent B lands
    },
    selectLayout: (...a: Parameters<typeof real.selectLayout>) => {
      state.selects++;
      if (state.throwSelect) throw new Error('select boom');
      if (!state.pick) return real.selectLayout(...a);
      return fakeSelection(a[0] as readonly CandidateInput<PoolEntry>[], state.pick);
    },
  };
});
afterEach(() => {
  vi.unstubAllEnvs();
  Object.assign(state, { builds: [], throwBuild: false, pick: undefined, throwSelect: false, selects: 0 });
});

const objectiveOf = (floor: number): LayoutObjective => ({
  key: { invalid: 0, newHardIssues: 0, restrictionBreaches: 0, requestUnmet: 0, missingRequired: 0, missingOptional: 0, missingOptionalWeightQ: 0,
    floorCells: floor, floorSubjects: floor, regressions: 0, floorExcessQ: floor * 10, comfort: 0.123456789, displacement: 0.1 },
  legacyKey: [1, floor, 0.333333, 2],
  terms: Array.from({ length: 12 }, (_, i) => ({
    edgeId: `e:${String(i).padStart(2, '0')}`, templateId: 'faces:viewer>focal', family: 'seating.view' as const, groupKey: 'g:sofa', chainKey: `k${i}`,
    subjectId: 'sofa', itemIds: ['sofa', 'tv'], tier: (i < floor ? 'floor' : i % 2 ? 'comfort' : 'ok') as LayoutObjective['terms'][number]['tier'],
    magnitude: i / 7, value01: i / 20, weight: 1, measured: 1.23456, limit: [0.5, 1] as const, unit: 'm' as const,
  })),
  breakdown: {
    validity: { status: 'COMPLETE', lostIds: [], newBlocks: [], newUnreachable: [] },
    restrictions: { lockedMoved: [], targetedLeak: [], displacementCap: [] },
    completeness: { required: { placed: 4, total: 4, missing: [] }, optional: { placed: 0, total: 0, missing: [] }, excluded: [] },
    floor: { cells: Array.from({ length: floor }, (_, i) => `g:${i}|seating.view`), subjects: floor, regressions: [], excess: floor },
    families: [{ groupKey: 'g:sofa', family: 'seating.view', n: 3, max: 0.5, mean: 0.2, agg: 0.35, weight: 1, floor: 0 }],
    comfort: 0.12, aesthetic: 0, displacement: 0.1,
    counts: { edges: 12, scored: 12, na: 0, unplaced: 0, outOfScope: 0, preexisting: 0, extras: 0, demoted: 0 },
  },
  coverage: { outcome: 'acceptable', measuredTerms: 1, unsupportedIds: [], unresolvedAssignments: 0, provenInfeasible: [], notFound: [] },
  comfortScore: 0.12, aestheticScore: 0, total: 0.12, presentation: 70,
});
function fakeSelection(cands: readonly CandidateInput<PoolEntry>[], pick: Pick): SelectionResult<PoolEntry> {
  const p = pick(cands);
  const winner = cands.find((c) => c.id === p.id) ?? cands[0]!;
  return {
    winner: { ...winner, objective: objectiveOf(0) },
    ranked: cands.map((c, i) => ({ id: c.id, objective: objectiveOf(c.id === winner.id ? 0 : 1 + (i % 2)), inHeadSet: c.id === winner.id, inNearTie: c.id === winner.id })),
    decidedBy: cands.length > 1 ? 'floor' : 'tie', rationale: cands.length > 1 ? ['LEVEL_FLOOR'] : ['ONLY_CANDIDATE'], acceptable: p.acceptable ?? true,
    unresolved: [{ kind: 'floor', templateId: 'faces:viewer>focal', edgeId: 'e:1', itemIds: ['sofa'], measured: 12.3456789, unit: 'deg' }],
    ...(p.floorReport ? { floorReport: p.floorReport as SelectionResult['floorReport'] } : {}),
    graphHash: 'deadbeef', ms: { prepare: 1.234, evaluate: 2.345, select: 0.5 },
  };
}

// -- fixtures -----------------------------------------------------------------------------------------------------------------------------
const PI = Math.PI;
const room = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]], ceilingHeight: 2.7,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [] });
const dims = (productId: string, width: number, depth: number, height: number, categorySlug: string, anchorType: ProductDims['anchorType'] = 'FLOOR'): ProductDims =>
  ({ productId, width, depth, height, anchorType, allowedAnchors: [anchorType], categorySlug, name: `Product name ${productId} hello@example.com` } as ProductDims);
const products = new Map<string, ProductDims>([['sofa', dims('sofa', 2.0, 0.9, 0.85, 'kanepe')], ['unit', { ...dims('unit', 1.6, 0.4, 0.5, 'tv-unitesi'), carriesItems: true }],
  ['tv', dims('tv', 1.2, 0.08, 0.7, 'televizyon', 'SURFACE')], ['coffee', dims('coffee', 1.0, 0.6, 0.4, 'sehpa')]]);
const item = (id: string, productId: string, x: number, z: number, rotationY = 0, extra: Partial<PlacedItem> = {}): PlacedItem =>
  ({ id, productId, variantId: null, assetVersion: 1, anchor: 'FLOOR', origin: 'MANUAL', position: { x, y: 0, z }, rotationY, ...extra }) as PlacedItem;
const living = (sofaRot = PI, coffeeX = 3): PlacedItem[] => [item('sofa', 'sofa', 3, 4.4, sofaRot), item('unit', 'unit', 3, 0.4, 0),
  item('tv', 'tv', 3, 0.4, 0, { anchor: 'SURFACE', parentItemId: 'unit', position: { x: 3, y: 0.5, z: 0.4 } }), item('coffee', 'coffee', coffeeX, 3.2)];
const working: SceneDocument = { ...emptyScene('00000000-0000-4000-8000-000000000001'), items: living(PI / 2) };
const instances = working.items.map((i) => ({ requestId: i.id, productId: i.productId, primaryAnchor: i.anchor, moved: i, keep: false, userPinned: false, priority: 3 }));
const intent = arrangeIntentOf({ mode: 'PLACE_ONLY', allowMoveManual: true, working }, instances);
const sceneOf = (items: PlacedItem[]): SceneDocument => ({ ...working, items });
const solvedOf = (items: PlacedItem[], status: LayoutResult['status'] = 'COMPLETE', relations: unknown = { items: [{ item: 'sofa', facing: 'unit' }] }): SolvedArrangement => {
  const scene = sceneOf(items);
  return {
    result: { status, scene, placed: items, unplaced: [], validation: validateScene(room, scene, products, { walkwayWidth: 0.6 }), unreachableOpeningIds: [],
      relationErrors: [], litFixtureItemIds: [], unlitFixtureItemIds: [], search: { cost: 0, total: 0 } } as LayoutResult,
    repairSkipped: false, relationLog: { dropped: [], trimmed: [] } as unknown as SolvedArrangement['relationLog'], tvRetargeted: [], relations,
  };
};
const entry = (origin: string, items: PlacedItem[], extra: Partial<PoolEntry> = {}): PoolEntry =>
  ({ origin, route: (origin.split(':')[0] as PoolEntry['route']), solved: solvedOf(items), pre: [], ...extra });
const runner = (left = 60_000) => ({ timeLeftMs: () => left }) as unknown as StageRunner;
const poolOf = (mode: 'shadow' | 'experimental' = 'shadow', policy = preservationPolicyOf(intent, {})) =>
  new CandidatePool(intent, room, products, graphEntitiesOf(working, instances), completenessOf(instances), policy, mode, 'tv');
const byOrigin = (origin: string): Pick => (cands) => ({ id: cands.find((c) => c.origins.includes(origin))?.id ?? cands[0]!.id });
const isTrace = (t: unknown): t is LayoutScoreTrace => !!t && !('error' in (t as object));

// -- flag, policy, completeness -----------------------------------------------------------------------------------------------------------
describe('globalLayoutScoreMode', () => {
  it('off by default; shadow / experimental only for exactly those values (trimmed, any case); everything else is off', () => {
    expect(globalLayoutScoreMode({})).toBe('off');
    expect(globalLayoutScoreMode({ AI_GLOBAL_LAYOUT_SCORE: ' Shadow ' })).toBe('shadow');
    expect(globalLayoutScoreMode({ AI_GLOBAL_LAYOUT_SCORE: 'EXPERIMENTAL' })).toBe('experimental');
    for (const v of ['', 'off', 'active', 'on', '1', 'true', 'exp']) expect(globalLayoutScoreMode({ AI_GLOBAL_LAYOUT_SCORE: v })).toBe('off');
  });
  it('reads process.env by default', () => {
    vi.stubEnv('AI_GLOBAL_LAYOUT_SCORE', 'experimental');
    expect(globalLayoutScoreMode()).toBe('experimental');
  });
});

describe('preservationPolicyOf / completenessOf', () => {
  it('rearrange: full scope, baseline candidate, no change required', () => {
    const p = preservationPolicyOf(intent, {});
    expect(p).toMatchObject({ scopeMode: 'full', baseline: 'candidate', requireChange: false, preserveSatisfiedEdges: true });
    expect([...p.scope].sort()).toEqual(['coffee', 'sofa', 'tv', 'unit']);
    expect(p.locked.size).toBe(0);
    expect(p.targeted).toBeUndefined();
    expect(preservationPolicyOf(intent, { arrangeVariant: 'different' })).toMatchObject({ requireChange: true, preserveSatisfiedEdges: false, baseline: 'candidate' });
  });
  it('S1.2: a negated targeted brief drops the implicit proximity to the reference; a plain or comparative brief keeps it', () => {
    const t = { ...intent, mode: 'targeted' as const, scopeIds: new Set(['sofa']), lockedIds: new Set(['unit']), referenceId: 'unit' };
    for (const brief of ['Kanepeyi TV ünitesine yaklaştırma', "Don't move the sofa closer to the TV"]) {
      expect(preservationPolicyOf(t, { brief }).targeted).toMatchObject({ referenceId: 'unit', implicitNear: false });
    }
    for (const brief of ['Kanepeyi TV ünitesine yaklaştır', 'Move the sofa next to the TV unit', undefined]) {
      expect(preservationPolicyOf(t, { brief }).targeted!.implicitNear).toBeUndefined();
    }
  });

  it('S1.2.1: a targeted policy carries the brief\'s prohibitions as a live safety holder (same object the response reads); other modes carry none', () => {
    const t = { ...intent, mode: 'targeted' as const, scopeIds: new Set(['sofa']), lockedIds: new Set(['unit']), referenceId: 'unit' };
    const request = { brief: "Don't move the sofa closer to the TV; leave it where it is.", moveItemIds: ['sofa'] };
    const policy = preservationPolicyOf(t, request);
    expect(policy.targeted!.safety!.prohibitions.map((p) => p.kind).sort()).toEqual(['noMove', 'notCloser']);
    expect(policy.targeted!.implicitNear).toBe(false);
    // the relations stage completes the same holder later; the policy sees it without being rebuilt
    intentSafetyOf(request).recovery = { reason: 'PROHIBITED_BY_USER' };
    expect(policy.targeted!.safety!.recovery).toEqual({ reason: 'PROHIBITED_BY_USER' });
    expect(preservationPolicyOf(t, { brief: 'Move the sofa next to the TV unit' }).targeted!.safety!.prohibitions).toEqual([]);
    expect(preservationPolicyOf({ ...intent, mode: 'place' }, { brief: "Don't move it" }).targeted).toBeUndefined();
  });

  it('targeted: fallbackOnly baseline, change required, targeted ids + reference; place / full keep the baseline as a candidate', () => {
    const t = preservationPolicyOf({ ...intent, mode: 'targeted', scopeIds: new Set(['sofa']), lockedIds: new Set(['unit', 'tv', 'coffee']), referenceId: 'unit' }, {});
    expect(t).toMatchObject({ scopeMode: 'targeted', baseline: 'fallbackOnly', requireChange: true, preserveSatisfiedEdges: false });
    expect([...t.targeted!.ids]).toEqual(['sofa']);
    expect(t.targeted!.referenceId).toBe('unit');
    expect([...t.locked].sort()).toEqual(['coffee', 'tv', 'unit']);
    expect(preservationPolicyOf({ ...intent, mode: 'place' }, {})).toMatchObject({ scopeMode: 'place', baseline: 'candidate', requireChange: false });
    expect(preservationPolicyOf({ ...intent, mode: 'full' }, {})).toMatchObject({ scopeMode: 'full', baseline: 'candidate' });
  });
  it('completeness: moved / keep / userPinned are required; the rest optional with max(1, priority)', () => {
    const c = completenessOf([
      { requestId: 'a', moved: {}, keep: false, userPinned: false, priority: 5 }, { requestId: 'b', keep: true, userPinned: false, priority: 2 },
      { requestId: 'c', keep: false, userPinned: true, priority: 0 }, { requestId: 'd', keep: false, userPinned: false, priority: 0 },
      { requestId: 'e', keep: false, userPinned: false, priority: 4 },
    ]);
    expect([...c.required].sort()).toEqual(['a', 'b', 'c']);
    expect([...c.optional.entries()].sort()).toEqual([['d', 1], ['e', 4]]);
  });
});

describe('origin order', () => {
  it('kind from ORIGIN_RANK (joint:<split>:<rank> is joint), then rank, then the string', () => {
    expect(originKindIndex('baseline')).toBe(0);
    expect(originKindIndex('single:today')).toBe(ORIGIN_RANK.indexOf('today'));
    expect(originKindIndex('joint:z-min:0.4:2')).toBe(ORIGIN_RANK.indexOf('joint'));
    expect(originKindIndex('kitchen:pair:2')).toBe(ORIGIN_RANK.indexOf('pair'));
    expect(originKindIndex('whatever:x')).toBe(ORIGIN_RANK.length);
    const sorted = ['single:gen:10', 'single:gen:2', 'legacy', 'mixed:round:1', 'single:today', 'baseline'].sort((a, b) => compareOrigins(a, b));
    expect(sorted).toEqual(['baseline', 'legacy', 'single:today', 'single:gen:2', 'single:gen:10', 'mixed:round:1']);
  });
});

// -- pool mechanics (scripted selector) -------------------------------------------------------------------------------------------------
describe('CandidatePool (scripted selector)', () => {
  it('dedupes by pose hash: identical poses merge origins (best ORIGIN_RANK payload, in any insertion order); flags OR-ed', async () => {
    for (const order of [['single:gen:2', 'single:today'], ['single:today', 'single:gen:2']]) {
      let seen: readonly CandidateInput<PoolEntry>[] = [];
      state.pick = (c) => { seen = c; return { id: c[0]!.id }; };
      const pool = poolOf();
      for (const o of order) pool.add(entry(o, living()));
      pool.add(entry('single:gen:3', living(PI, 2.5)));
      await pool.decide(solvedOf(living()), [], runner(), 0);
      const merged = seen.find((c) => c.origins.includes('single:today'))!;
      expect(merged.origins).toEqual(['legacy', 'single:today', 'single:gen:2']);
      expect(merged.isLegacyWinner).toBe(true);
      expect(merged.payload.origin).toBe('legacy');
      expect(seen.find((c) => c.isBaseline)!.origins).toEqual(['baseline']);
      expect(seen).toHaveLength(3); // merged + gen:3 + baseline
    }
  });

  it('rejects INVALID_INPUT / BASELINE_BLOCKED (traced, never offered); bounded at maxEager with deterministic rank replacement', async () => {
    let seen: readonly CandidateInput<PoolEntry>[] = [];
    state.pick = (c) => { seen = c; return { id: c.find((x) => x.isLegacyWinner)!.id }; };
    const pool = poolOf();
    pool.add({ ...entry('single:gen:1', living(PI, 1)), solved: solvedOf(living(PI, 1), 'INVALID_INPUT'), legacyVerdict: 'rejected:REST_ITEM_UNPLACED' });
    pool.add({ ...entry('place:gen:1', living(PI, 1.1)), solved: solvedOf(living(PI, 1.1), 'BASELINE_BLOCKED') });
    for (let r = 2; r <= 17; r++) pool.add(entry(`single:gen:${r}`, living(PI, 1 + r * 0.1)));
    pool.add(entry('single:today', living(PI, 4.5))); // better kind: evicts the worst gen (16)
    pool.add(entry('mixed:round:1', living(PI, 4.6))); // worse kind than every gen: dropped
    await pool.decide(solvedOf(living()), [], runner(), 0);
    const origins = seen.flatMap((c) => c.origins);
    expect(origins).not.toContain('single:gen:1');
    expect(origins).not.toContain('place:gen:1');
    expect(origins).toContain('single:today');
    expect(origins).toContain('single:gen:16'); // gen 2..17 fill the 16 slots; today evicts the worst-ranked one (gen:17)
    expect(origins).not.toContain('single:gen:17');
    expect(origins).not.toContain('mixed:round:1');
    expect(seen.filter((c) => !c.isLegacyWinner && !c.isBaseline)).toHaveLength(16);
    const t = pool.trace() as LayoutScoreTrace;
    expect(t.rejected).toEqual([{ origin: 'single:gen:1', status: 'INVALID_INPUT', reason: 'rejected:REST_ITEM_UNPLACED' }, { origin: 'place:gen:1', status: 'BASELINE_BLOCKED' }]);
    expect(t.evicted).toEqual(['single:gen:17', 'mixed:round:1']);
  });

  it('the baseline entry carries validateScene + layoutUnreachableOpenings of the input, and commits the in-scope ids it holds', () => {
    const pool = poolOf();
    const b = pool.baselineEntry(solvedOf(living()), []);
    expect(b.origin).toBe('baseline');
    expect(b.solved.result.status).toBe('COMPLETE');
    expect(b.solved.result.scene).toBe(working);
    expect(b.solved.result.validation).toEqual(validateScene(room, working, products, {
      previousAnchors: previousAnchorsOf(working), previousSurfaceBindings: previousSurfaceBindingsOf(working), walkwayWidth: 0.6 }));
    expect(b.solved.result.unreachableOpeningIds).toEqual(layoutUnreachableOpenings({ room, products }, working));
    expect([...b.committedIds!].sort()).toEqual(['coffee', 'sofa', 'tv', 'unit']);
  });

  it('the baseline entry records missing in-scope new items in result.unplaced when legacy placed them (FULL_ROOM regression)', () => {
    const fullInstances = [
      { requestId: 'new-1', productId: 'coffee', primaryAnchor: 'FLOOR' as const, keep: false, userPinned: false, priority: 3 },
      { requestId: 'new-2', productId: 'coffee', primaryAnchor: 'FLOOR' as const, keep: false, userPinned: false, priority: 2 },
      { requestId: 'new-3', productId: 'coffee', primaryAnchor: 'FLOOR' as const, keep: false, userPinned: false, priority: 2 },
    ];
    const fullIntent = arrangeIntentOf({ mode: 'FULL_ROOM', allowMoveManual: false, working }, fullInstances);
    const pool = new CandidatePool(
      fullIntent, room, products, graphEntitiesOf(working, fullInstances), completenessOf(fullInstances),
      preservationPolicyOf(fullIntent, {}), 'experimental', 'tv',
    );
    const legacySolved = solvedOf([...living(), item('new-1', 'coffee', 1.2, 1.2)]);
    legacySolved.result.unplaced = [{ itemId: 'new-2', reason: 'BLOCKED', issueCodes: ['OVERLAP'] }];
    const legacyPre: PreUnplaced[] = [{ slotId: 's3', itemId: 'new-3', category: 'sehpa', reason: 'ROOM_FULL', issueCodes: [] }];
    const b = pool.baselineEntry(legacySolved, legacyPre);
    expect(b.solved.result.status).toBe('PARTIAL');
    expect(b.solved.result.placed).toEqual([]);
    // new-2 keeps its legacy reason, new-1 (which legacy placed) gets NO_FIT, and new-3 stays in pre (not duplicated).
    expect(b.solved.result.unplaced).toEqual([
      { itemId: 'new-2', reason: 'BLOCKED', issueCodes: ['OVERLAP'] },
      { itemId: 'new-1', reason: 'NO_FIT', issueCodes: [] },
    ]);
    expect(b.pre).toEqual(legacyPre);
  });

  it('shadow: never changes the result (legacy object returned, changed false) while the trace records the selector winner', async () => {
    state.pick = byOrigin('single:gen:1');
    const pool = poolOf('shadow');
    pool.add(entry('single:gen:1', living(PI, 2.5)));
    const legacy = solvedOf(living());
    const pre = [{ slotId: 's', itemId: null, category: 'x', reason: 'ROOM_FULL', issueCodes: [] }] as never[];
    const d = await pool.decide(legacy, pre, runner(), 0);
    expect(d.selected).toBe(legacy);
    expect(d.pre).toBe(pre);
    expect(d.changed).toBe(false);
    const t = pool.trace() as LayoutScoreTrace;
    expect(t.changed).toBe(true);
    expect(t.winner).not.toBe(t.legacyWinner);
    expect(t.mode).toBe('shadow');
  });

  it('experimental: a changed winner is materialised (custom materialiser, else the 6.4 default) with its own pre list', async () => {
    state.pick = byOrigin('single:gen:1');
    const custom = solvedOf(living(PI, 2.5));
    const pre = [{ slotId: 's1', itemId: 'x', category: 'c', reason: 'WINDOW_FULL', issueCodes: [] }] as never[];
    const pool = poolOf('experimental');
    pool.add(entry('single:gen:1', living(PI, 2.5), { materialise: () => custom, pre }));
    const d = await pool.decide(solvedOf(living()), [], runner(), 0);
    expect(d).toMatchObject({ changed: true, selected: custom, pre });
    expect(d.result?.winner.payload.origin).toBe('single:gen:1');

    state.pick = byOrigin('mixed:round:2');
    const legacy = { ...solvedOf(living()), seating: { flag: true, requested: 'auto', intent: 'tv', outcome: 'COMMITTED', reasons: ['X'], notes: ['N'] } } as SolvedArrangement;
    const pool2 = poolOf('experimental');
    pool2.add(entry('mixed:round:2', living(PI, 2.2), { committedIds: ['sofa'] }));
    const d2 = await pool2.decide(legacy, [], runner(), 0);
    expect(d2.changed).toBe(true);
    expect(d2.selected.committedIds).toEqual(['sofa']);
    expect(d2.selected.seating).toMatchObject({ outcome: 'COMMITTED', reasons: ['X'], notes: ['N', 'GLOBAL_SCORE:mixed:round:2'] });
    expect(d2.selected.result.scene.items.find((i) => i.id === 'coffee')!.position.x).toBe(2.2);
  });

  it('defaultMaterialise without a legacy seating record synthesises a FALLBACK record', () => {
    const m = defaultMaterialise(entry('ghost', living()), solvedOf(living()), 'conversation');
    expect(m.seating).toEqual({ flag: true, requested: 'conversation', intent: 'conversation', reasons: [], outcome: 'FALLBACK', notes: ['GLOBAL_SCORE:ghost'] });
    expect('committedIds' in m).toBe(false);
  });

  it('experimental: the legacy winner kept when the selector picks the legacy pose (changed false, legacy object)', async () => {
    state.pick = (c) => ({ id: c.find((x) => x.isLegacyWinner)!.id });
    const pool = poolOf('experimental');
    pool.add(entry('single:today', living()));
    const legacy = solvedOf(living());
    const d = await pool.decide(legacy, [], runner(), 0);
    expect(d.changed).toBe(false);
    expect(d.selected).toBe(legacy);
  });

  it('never throws: a selector error / graph error / broken add keeps the legacy winner with a SCORE_FAILED trace', async () => {
    for (const [setup, stage] of [[() => { state.throwSelect = true; }, 'select'], [() => { state.throwBuild = true; }, 'graph']] as const) {
      setup();
      const pool = poolOf('experimental');
      pool.add(entry('single:gen:1', living(PI, 2.5)));
      const legacy = solvedOf(living());
      const d = await pool.decide(legacy, [], runner(), 0);
      expect(d).toEqual({ selected: legacy, pre: [], changed: false });
      expect(pool.trace()).toEqual({ v: 1, mode: 'experimental', error: 'SCORE_FAILED', stage } satisfies LayoutScoreFailure);
      expect(pool.finalFloorReport(legacy.result.scene, false)).toBeUndefined();
      state.throwSelect = false; state.throwBuild = false;
    }
    state.selects = 0;
    const pool = poolOf('experimental');
    expect(() => pool.add(null as unknown as PoolEntry)).not.toThrow();
    const legacy = solvedOf(living());
    expect((await pool.decide(legacy, [], runner(), 0)).selected).toBe(legacy);
    expect(pool.trace()).toMatchObject({ error: 'SCORE_FAILED', stage: 'evaluate' });
    // An unsolvable legacy winner: nothing is replaced.
    const p2 = poolOf('experimental');
    const bad = solvedOf(living(), 'INVALID_INPUT');
    expect((await p2.decide(bad, [], runner(), 0)).selected).toBe(bad);
    expect(p2.trace()).toMatchObject({ error: 'SCORE_FAILED', reason: 'LEGACY_UNSOLVABLE' });
    expect(state.selects).toBe(0);
  });

  it('builds the graph ONCE per proposal with DEFAULT_GRAPH_OPTIONS from the reference entry (today before plain / ghost / legacy), whatever AI_RELATION_GRAPH says', async () => {
    vi.stubEnv('AI_RELATION_GRAPH', 'off');
    state.pick = (c) => ({ id: c[0]!.id, acceptable: false });
    const pool = poolOf('experimental');
    pool.add({ ...entry('ghost', living(PI, 2)), solved: solvedOf(living(PI, 2), 'COMPLETE', { items: [{ item: 'coffee', near: 'sofa' }] }) });
    pool.add({ ...entry('single:today', living(PI, 2.1)), solved: solvedOf(living(PI, 2.1), 'COMPLETE', { items: [{ item: 'sofa', facing: 'tv' }] }) });
    pool.addLazy('single:gen:1', 'single', 1, async () => entry('single:gen:1', living(PI, 1.5)));
    await pool.decide(solvedOf(living()), [], runner(), 0);
    expect(state.builds).toHaveLength(1);
    expect(state.builds[0]!.options).toEqual({ chairFacing: 'sideNormal', supportStrict: false, armchairBinding: 'context', seatBinding: 'capacity', focalBinding: 'matching' });
    expect(state.builds[0]!.relations).toEqual([{ item: 'sofa', facing: 'tv' }]);
    expect((pool.trace() as LayoutScoreTrace).graphFrom).toBe('single:today');
    expect(state.selects).toBe(2); // eager + one lazy re-selection, one graph
  });

  it('lazy expansion (experimental): only while not acceptable, deterministic (ORIGIN_RANK, rank) order, at most 3, skips solved ranks, never throws', async () => {
    const calls: string[] = [];
    const lazyPool = (mode: 'shadow' | 'experimental', acceptable: (c: readonly CandidateInput<PoolEntry>[]) => boolean, left = 60_000) => {
      state.pick = (c) => ({ id: c[c.length - 1]!.id, acceptable: acceptable(c) });
      const pool = poolOf(mode);
      pool.add(entry('single:gen:1', living(PI, 1.1)));
      const lazy = (o: string, r: number, x: number, fail = false) => pool.addLazy(o, 'single', r, async () => {
        calls.push(o);
        if (fail) throw new Error('lazy boom');
        return entry(o, living(PI, x));
      });
      lazy('mixed:round:1', 1, 1.9);
      lazy('single:gen:4', 4, 1.4);
      lazy('single:gen:1', 1, 1.1); // already solved eagerly
      lazy('single:gen:2', 2, 1.2, true);
      lazy('single:gen:3', 3, 1.3);
      lazy('single:gen:3', 3, 1.3); // duplicate registration
      lazy('single:input:0', 0, 1.0);
      return { pool, d: pool.decide(solvedOf(living()), [], runner(left), 100) };
    };
    // Never acceptable: three solves in order input:0, gen:2 (throws, skipped), gen:3; then the bound stops.
    let r = lazyPool('experimental', () => false);
    await r.d;
    expect(calls).toEqual(['single:input:0', 'single:gen:2', 'single:gen:3']);
    expect((r.pool.trace() as LayoutScoreTrace).lazy).toEqual({ pending: 5, run: 3, skipped: 'BUDGET' });
    // Acceptable once input:0 joined: stops after one solve; the winner came from it.
    calls.length = 0;
    r = lazyPool('experimental', (c) => c.some((x) => x.origins.includes('single:input:0')));
    await r.d;
    expect(calls).toEqual(['single:input:0']);
    const t = r.pool.trace() as LayoutScoreTrace;
    expect(t.lazy).toEqual({ pending: 5, run: 1 });
    // Acceptable from the start / shadow / no time left: nothing solved.
    for (const [mode, acc, left, skipped] of [['experimental', () => true, 60_000, 'ACCEPTABLE'], ['shadow', () => false, 60_000, 'SHADOW'], ['experimental', () => false, 50, 'BUDGET']] as const) {
      calls.length = 0;
      r = lazyPool(mode, acc, left);
      await r.d;
      expect(calls).toEqual([]);
      expect((r.pool.trace() as LayoutScoreTrace).lazy).toEqual({ pending: 5, run: 0, skipped });
    }
  });

  it('lazy solves make no paid call: a skipped repair / an uncached relations call is noted and traced (lazy.noPaid, PAID_CALL)', async () => {
    state.pick = (c) => ({ id: c[0]!.id, acceptable: false });
    const pool = poolOf('experimental');
    pool.addLazy('single:gen:2', 'single', 2, async (ctx) => { ctx.note('REPAIR_DISABLED'); return entry('single:gen:2', living(PI, 1.2)); });
    pool.addLazy('single:gen:3', 'single', 3, async (ctx) => { ctx.note('RELATIONS_UNCACHED'); throw new Error('LAZY_PAID_CALL'); });
    await pool.decide(solvedOf(living()), [], runner(), 0);
    const t = pool.trace() as LayoutScoreTrace;
    expect(t.lazy).toEqual({ pending: 2, run: 2, noPaid: { repairSkipped: ['single:gen:2'], relationsUncached: ['single:gen:3'] } });
    expect(captureSafe(t)).toEqual(t);
    // Every lazy solve that ran was dropped for a paid relations call: skipped PAID_CALL.
    const only = poolOf('experimental');
    only.addLazy('single:gen:2', 'single', 2, async (ctx) => { ctx.note('RELATIONS_UNCACHED'); throw new Error('LAZY_PAID_CALL'); });
    await only.decide(solvedOf(living()), [], runner(), 0);
    expect((only.trace() as LayoutScoreTrace).lazy).toEqual({ pending: 1, run: 1, skipped: 'PAID_CALL', noPaid: { repairSkipped: [], relationsUncached: ['single:gen:2'] } });
  });

  it('LAZY_EXPANDED is added to the rationale when a lazily solved candidate wins', async () => {
    state.pick = (c) => ({ id: (c.find((x) => x.origins.includes('single:gen:9')) ?? c[0]!).id, acceptable: c.some((x) => x.origins.includes('single:gen:9')) });
    const pool = poolOf('experimental');
    pool.addLazy('single:gen:9', 'single', 9, async () => entry('single:gen:9', living(PI, 1.9)));
    const d = await pool.decide(solvedOf(living()), [], runner(), 0);
    expect(d.changed).toBe(true);
    expect((pool.trace() as LayoutScoreTrace).rationale).toEqual(['LEVEL_FLOOR', 'LAZY_EXPANDED']);
  });

  it('trace: bounded, capture-safe (captureSafe(trace) equals trace), ids / codes / numbers only, worst terms first', async () => {
    state.pick = byOrigin('single:gen:1');
    const pool = poolOf('shadow');
    pool.add(entry('single:gen:1', living(PI, 2.5)));
    for (let r = 2; r <= 20; r++) pool.add(entry(`single:gen:${r}`, living(PI, 1 + r * 0.1)));
    for (let r = 0; r < 20; r++) pool.add({ ...entry(`kitchen:pair:${r}`, living(PI, 0.5)), solved: solvedOf(living(PI, 0.5), 'INVALID_INPUT') });
    expect(pool.trace()).toBeUndefined();
    await pool.decide(solvedOf(living()), [], runner(), 0);
    const t = pool.trace();
    expect(isTrace(t)).toBe(true);
    const trace = t as LayoutScoreTrace;
    expect(captureSafe(trace)).toEqual(trace);
    expect(JSON.parse(JSON.stringify(trace))).toEqual(trace);
    expect(JSON.stringify(trace)).not.toMatch(/Product name|example\.com/);
    expect(trace.candidates.length).toBeLessThanOrEqual(16);
    expect(trace.rejected).toHaveLength(16);
    expect(trace.truncated).toBe(true);
    expect(trace.candidates.every((c) => c.top.length <= 8)).toBe(true);
    const floor = trace.candidates.find((c) => c.key.floorSubjects === 2)!;
    expect(floor.top.slice(0, 2).map((x) => x.tier)).toEqual(['floor', 'floor']);
    expect(floor.top[0]).toEqual({ edge: 'e:01', t: 'faces:viewer>focal', tier: 'floor', ids: ['sofa', 'tv'], measured: 1.2346, limit: [0.5, 1], unit: 'm', magnitude: 0.1429, s: 0.05 });
    expect(floor.key.comfort).toBe(0.1235);
    expect(floor.legacyKey).toEqual([1, 2, 0.3333, 2]);
    expect(trace).toMatchObject({
      v: 1, mode: 'shadow', graphHash: 'deadbeef', graphFrom: 'legacy', decidedBy: 'floor', rationale: ['LEVEL_FLOOR'], acceptable: true, changed: true,
      policy: { scopeMode: 'full', baseline: 'candidate', requireChange: false, locked: 0, scope: 4 },
      unresolved: [{ kind: 'floor', t: 'faces:viewer>focal', ids: ['sofa'], measured: 12.3457, unit: 'deg' }],
      lazy: { pending: 0, run: 0 },
    });
    expect(Object.keys(trace.ms).sort()).toEqual(['evaluate', 'graph', 'lazySolves', 'prepare', 'select', 'total']);
    expect(trace.candidates.filter((c) => c.legacy)).toHaveLength(1);
    expect(trace.candidates.filter((c) => c.baseline)).toHaveLength(1);
    // Sorted by id: order-independent.
    expect(trace.candidates.map((c) => c.id)).toEqual([...trace.candidates.map((c) => c.id)].sort());
  });

  it('finalFloorReport: experimental only, from the shared graph (the winner floorReport of a single-candidate selection), never throws', async () => {
    const report = { functional: { ok: false, violations: [] } };
    state.pick = (c) => ({ id: c[0]!.id, floorReport: report });
    const shadow = poolOf('shadow');
    await shadow.decide(solvedOf(living()), [], runner(), 0);
    expect(shadow.finalFloorReport(sceneOf(living()), false)).toBeUndefined();
    const exp = poolOf('experimental');
    expect(exp.finalFloorReport(sceneOf(living()), false)).toBeUndefined(); // before decide
    await exp.decide(solvedOf(living()), [], runner(), 0);
    const before = state.builds.length;
    expect(exp.finalFloorReport(sceneOf(living()), false)).toEqual(report);
    expect(state.builds.length).toBe(before); // no second graph
    state.throwSelect = true;
    expect(exp.finalFloorReport(sceneOf(living()), false)).toBeUndefined();
  });

  it('decide runs once per pool: a second call keeps the legacy winner', async () => {
    state.pick = byOrigin('single:gen:1');
    const pool = poolOf('experimental');
    pool.add(entry('single:gen:1', living(PI, 2.5)));
    expect((await pool.decide(solvedOf(living()), [], runner(), 0)).changed).toBe(true);
    const legacy = solvedOf(living());
    expect((await pool.decide(legacy, [], runner(), 0)).selected).toBe(legacy);
  });
});

// -- the real engine (agents A / B) ---------------------------------------------------------------------------------------------------------
const engineReady = await (async () => {
  const real = await vi.importActual<typeof import('@keyif/scene-engine')>('@keyif/scene-engine');
  try { real.poseHashOf(working); void real.OBJECTIVE_CONFIG.pool.maxEager; return true; } catch { return false; }
})();

describe.skipIf(!engineReady)('CandidatePool with the real objective and selector', () => {
  it('rearrange of a good input: a broken legacy result loses to the good baseline (experimental), shadow only traces it; the trace is capture-safe', async () => {
    // The baseline faces the TV; the legacy result turns the sofa to a side wall (a seating.view floor breach).
    const good = { ...working, items: living() };
    const goodIntent = arrangeIntentOf({ mode: 'PLACE_ONLY', allowMoveManual: true, working: good }, instances);
    const mk = (mode: 'shadow' | 'experimental') => new CandidatePool(goodIntent, room, products, graphEntitiesOf(good, instances), completenessOf(instances),
      preservationPolicyOf(goodIntent, {}), mode, 'tv');
    for (const mode of ['shadow', 'experimental'] as const) {
      const pool = mk(mode);
      const legacy = solvedOf(living(PI / 2));
      pool.add(entry('single:today', living(PI / 2)));
      const d = await pool.decide(legacy, [], runner(), 0);
      const t = pool.trace() as LayoutScoreTrace;
      expect(isTrace(t)).toBe(true);
      expect(captureSafe(t)).toEqual(t);
      expect(t.changed).toBe(true);
      expect(t.candidates.find((c) => c.baseline)!.id).toBe(t.winner);
      if (mode === 'shadow') expect(d.selected).toBe(legacy);
      else {
        expect(d.changed).toBe(true);
        expect(d.selected.result.scene.items.find((i) => i.id === 'sofa')!.rotationY).toBeCloseTo(PI);
      }
    }
  });

  // Review fix (graph mismatch, a-owner): two seats; the relations decide which seat the coffee table belongs to.
  describe('graph mismatch: a candidate is also judged under the graph of its own relations', () => {
    const twoSeats = (coffeeX: number, coffeeZ: number): PlacedItem[] => [item('sofa', 'sofa', 3, 4.4, PI), item('sofa2', 'sofa', 0.5, 2.5, PI / 2),
      item('unit', 'unit', 3, 0.4, 0), item('tv', 'tv', 3, 0.4, 0, { anchor: 'SURFACE', parentItemId: 'unit', position: { x: 3, y: 0.5, z: 0.4 } }), item('coffee', 'coffee', coffeeX, coffeeZ)];
    const TO_SOFA = { items: [{ item: 'coffee', facing: 'sofa' }] }, TO_SOFA2 = { items: [{ item: 'coffee', facing: 'sofa2' }] };
    const base: SceneDocument = { ...working, items: twoSeats(3, 3.8) };
    const inst2 = base.items.map((i) => ({ requestId: i.id, productId: i.productId, primaryAnchor: i.anchor, moved: i, keep: false, userPinned: false, priority: 3 }));
    const intent2 = arrangeIntentOf({ mode: 'PLACE_ONLY', allowMoveManual: true, working: base }, inst2);
    const pool2 = () => new CandidatePool(intent2, room, products, graphEntitiesOf(base, inst2), completenessOf(inst2),
      { ...preservationPolicyOf(intent2, {}), baseline: 'none' }, 'experimental', 'tv');
    const solved2 = (items: PlacedItem[], relations: unknown) => solvedOf(items, 'COMPLETE', relations);

    it('ranks and scores the same pose identically under the reference assignment and traces the worse alternative', async () => {
      // Control: the same alternative solved under the reference relations wins (coffee 0.4 m closer to the sofa).
      const control = pool2();
      control.add({ origin: 'single:gen:2', route: 'single', solved: solved2(twoSeats(3, 3.4), TO_SOFA), pre: [] });
      expect((await control.decide(solved2(twoSeats(3, 3), TO_SOFA), [], runner(), 0)).changed).toBe(true);
      expect((control.trace() as LayoutScoreTrace).graphMismatch).toBeUndefined();
      // Solved under relations that bind the coffee table to the other seat: the own hypothesis is diagnostic.
      const pool = pool2();
      pool.add({ origin: 'single:gen:2', route: 'single', solved: solved2(twoSeats(3, 3.4), TO_SOFA2), pre: [] });
      const legacy = solved2(twoSeats(3, 3), TO_SOFA);
      const d = await pool.decide(legacy, [], runner(), 0);
      expect(d.changed).toBe(true);
      expect(d.selected.result.scene).toEqual(solved2(twoSeats(3, 3.4), TO_SOFA2).result.scene);
      const t = pool.trace() as LayoutScoreTrace;
      expect(isTrace(t) && captureSafe(t)).toEqual(t);
      const altId = t.candidates.find((c) => c.origins.includes('single:gen:2'))!.id;
      expect(t.graphMismatch).toEqual([{ id: altId, ref: t.graphHash, own: expect.any(String), worse: 'own' }]);
      expect(t.graphMismatch![0]!.own).not.toBe(t.graphHash);
      expect(t.rationale).toContain('GRAPH_MISMATCH');
      const reference = control.trace() as LayoutScoreTrace;
      expect(t.candidates.find(c => c.id === altId)!.key).toEqual(reference.candidates.find(c => c.id === altId)!.key);
      expect(t.winner).toBe(reference.winner);
      expect(t.decidedBy).toBe(reference.decidedBy);
    });

    it('finalFloorReport: absolute, the reference assignment floors after materialization (graphs cached by relations)', async () => {
      const pool = pool2();
      pool.add({ origin: 'single:today', route: 'single', solved: solved2(twoSeats(3, 3.4), TO_SOFA), pre: [] });
      const legacy = solved2(twoSeats(3, 3.4), TO_SOFA2); // same pose, solved under the other relations
      await pool.decide(legacy, [], runner(), 0);
      const builds = state.builds.length;
      expect(builds).toBe(2); // one graph per distinct relation set
      const report = pool.finalFloorReport(legacy.result.scene, false)!;
      expect(report.functional.ok).toBe(false);
      const subjects = report.functional.violations.map((v) => `${v.ruleId}:${[...v.itemIds].sort().join(',')}`).sort();
      expect(subjects).toContain('seating.coffeeGap:coffee,sofa');
      expect(subjects).not.toContain('seating.coffeeGap:coffee,sofa2');
      expect(report.metrics.floorCount).toBe(report.functional.violations.length);
      expect(new Set(subjects).size).toBe(subjects.length);
      expect(state.builds.length).toBe(builds); // cached
    });
  });

  it('same pool in any insertion order: same winner and same trace (timings stripped)', async () => {
    const run = async (order: string[]) => {
      const pool = poolOf('shadow');
      const scenes: Record<string, PlacedItem[]> = { 'single:today': living(PI, 2.6), 'single:gen:1': living(PI, 3), 'single:gen:2': living(PI, 3.3) };
      for (const o of order) pool.add(entry(o, scenes[o]!));
      await pool.decide(solvedOf(living(PI, 2.6)), [], runner(), 0);
      const { ms: _ms, ...rest } = pool.trace() as LayoutScoreTrace;
      return rest;
    };
    const a = await run(['single:today', 'single:gen:1', 'single:gen:2']);
    const b = await run(['single:gen:2', 'single:today', 'single:gen:1']);
    expect(b).toEqual(a);
  });
});
