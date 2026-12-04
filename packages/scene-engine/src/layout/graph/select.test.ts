import type * as ObjectiveModule from './objective';
import type * as EvaluateModule from './evaluate';
/**
 * AI-33 Phase 3, agent B (design phase3/design.md 4, 7.1, 7.2): selector tests.
 *
 * Two layers in one file:
 *   1. SELECTION LOGIC against a test double of the objective: when the graph is the marker `DOUBLE_GRAPH`, `prepareObjective` /
 *      `layoutObjectiveOf` / `evaluateRelationGraph` are replaced by a double that reads the objective key straight from the candidate's
 *      payload, so every level, margin and policy rule is driven exactly. Any other graph goes to the REAL modules.
 *   2. SCENARIOS against the real objective (agent A) and the real evaluator: the hand-built fixtures of objective.scenes.fixture.ts.
 */
import { describe, expect, it, vi } from 'vitest';
import type { PlacedItem } from '@keyif/scene-schema';
import { emptyScene } from '@keyif/scene-schema';
import { stableJSON } from './hash';
import { candidateIdOf, comparePair, poseHashOf, selectLayout } from './select';
import { RELATION_TEMPLATES } from './templates';
import { item, shuffled } from './testKit';
import {
  ALL_SCENARIOS, bedroomScene, candidate, concaveScene, exact7Bad, exact7Floor, exact7Good, livingIn, lockedScene, missingScene, moveItem,
  multipleSeating, multipleTables, placeItem, studyScene, targetedScene, tvReading, tvSize, twoFocalsNew, unknownScene, unplaceableScene,
  without, E7_FINALS, type Cand, type Scenario,
} from './objective.scenes.fixture';
import type {
  CandidateInput, LayoutObjective, ObjectiveConfig, ObjectiveContext, ObjectiveKey, ObjectiveTerm, PreservationPolicy, RelationGraph,
  SelectionResult,
} from './types';

// ---------------------------------------------------------------------------------------------------------------------------------
// The objective double (hoisted: used inside vi.mock factories)
// ---------------------------------------------------------------------------------------------------------------------------------

const dbl = vi.hoisted(() => {
  const HASH = 'double-graph';
  /** Design 3.1 defaults (PROVISIONAL O2), restated so the logic tests do not depend on agent A's calibration file. */
  const config = {
    version: 1, saturationK: 1, aggregationAlpha: 0.5, tierWeight: { floor: 1, comfort: 1, aesthetic: 0.25, unplaced: 1 }, familyOf: {},
    familyWeight: {}, demoteUnresolved: [],
    epsilon: { floorExcess: 0.02, optionalWeight: 0.5, comfortAbs: 0.05, comfortRel: 0.02, displacement: 0.02 },
    preservation: { baselineMarginAbs: 0.15, baselineMarginRel: 0.05, goodBaselineComfort: { maxTotal: 0.5, maxFraction: 0.15 }, minChangeM: 0.25, minChangeDeg: 15, lockedPoseEpsM: 1e-4, lockedPoseEpsRad: 1e-4, displacementUnit: { m: 0.5, deg: 30 } },
    worseEps: { m: 0.1, deg: 1 / 6, count: 0, bool: Infinity }, noAcceptable: 'baselineIfNotWorse',
    pool: { maxEager: 16, maxLazySolves: 3, traceCandidates: 16, traceTerms: 8 },
  };
  /** Any hash starting with HASH is a double graph (own-graph tests use `${HASH}:own...`). */
  const isDouble = (g: { hash?: string }) => typeof g.hash === 'string' && g.hash.startsWith(HASH);
  return { HASH, config, isDouble };
});

vi.mock('./objective', async (importOriginal) => {
  const real = await importOriginal<typeof ObjectiveModule>();
  return {
    ...real,
    prepareObjective: (graph: RelationGraph, policy: PreservationPolicy, ctx: ObjectiveContext, candidates: readonly CandidateInput[]) => {
      if (!dbl.isDouble(graph)) return real.prepareObjective(graph, policy, ctx, candidates);
      const bad = (ctx as { baselineBlocked?: boolean }).baselineBlocked === true;
      return { graph, policy, ctx, config: dbl.config, excluded: new Set(), baseEdges: new Map(), baselineAdmissible: !bad, deferredFocal: false };
    },
    layoutObjectiveOf: (...args: Parameters<typeof real.layoutObjectiveOf>) => {
      const [graph, cand] = args;
      if (!dbl.isDouble(graph)) return real.layoutObjectiveOf(...args);
      const p = cand.payload as { key?: Record<string, number>; terms?: Record<string, unknown>[]; missing?: string[]; keyByGraph?: Record<string, Record<string, number>>; measuredWeight?: number; targetStatus?: string };
      const key = {
        invalid: 0, newHardIssues: 0, restrictionBreaches: 0, requestUnmet: 0, missingRequired: 0, missingOptional: 0, missingOptionalWeightQ: 0,
        floorCells: 0, floorSubjects: 0, regressions: 0, floorExcessQ: 0, comfort: 0, displacement: 0, ...p.key, ...(p.keyByGraph?.[graph.hash] ?? {}),
      };
      const terms = (p.terms ?? []).map((t, i) => ({
        edgeId: `e:${i}`, templateId: 'extra', family: 'zones', groupKey: 'u', chainKey: `k:${i}`, subjectId: 'x', itemIds: ['x'], tier: 'ok',
        magnitude: 0, value01: 0, weight: 1, unit: 'm', ...t,
      }));
      return {
        coverage: { outcome: 'acceptable', measuredTerms: 1, unsupportedIds: [], unresolvedAssignments: 0, provenInfeasible: [], notFound: [] },
        key, legacyKey: [1, 0, 0, 0], terms, comfortScore: key.comfort, aestheticScore: 0, total: key.comfort, presentation: 0,
        breakdown: {
          validity: { status: cand.status, lostIds: [], newBlocks: [], newUnreachable: [] },
          restrictions: { lockedMoved: [], targetedLeak: [], displacementCap: [] },
          completeness: { required: { placed: 0, total: 0, missing: p.missing ?? [] }, optional: { placed: 0, total: 0, missing: [] }, excluded: [], ...(p.targetStatus ? { targetStatus: p.targetStatus } : {}) },
          floor: { cells: [], subjects: key.floorSubjects, regressions: [], excess: 0 }, families: p.measuredWeight ? [{ groupKey: 'u', family: 'zones', n: 1, max: 0, mean: 0, agg: 0, floor: 0, weight: p.measuredWeight }] : [], comfort: key.comfort, aesthetic: 0,
          displacement: key.displacement, counts: { edges: 0, scored: 0, na: 0, unplaced: 0, outOfScope: 0, preexisting: 0, extras: 0, demoted: 0 },
        },
      };
    },
  };
});

vi.mock('./evaluate', async (importOriginal) => {
  const real = await importOriginal<typeof EvaluateModule>();
  return {
    ...real,
    evaluateRelationGraph: (...args: Parameters<typeof real.evaluateRelationGraph>) => (dbl.isDouble(args[0])
      ? { edges: [], extras: [], unknownItems: 0, report: { geometric: { ok: true, issues: [] }, functional: { ok: true, violations: [], ignored: [] }, metrics: { floorCount: 0, comfortCount: 0, aestheticCount: 0, floorExcess: 0, groups: 0 } } }
      : real.evaluateRelationGraph(...args)),
  };
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Double helpers
// ---------------------------------------------------------------------------------------------------------------------------------

const DOUBLE_GRAPH = Object.freeze({ hash: dbl.HASH, edges: [], groups: [], nodes: [], roles: [], unresolved: [] }) as unknown as RelationGraph;
const BASE_SCENE = { ...emptyScene('00000000-0000-4000-8000-000000000001'), items: [] };
const DCTX = { room: {}, products: new Map(), baseline: BASE_SCENE, completeness: { required: new Set(), optional: new Map() } } as unknown as ObjectiveContext;
const DCTX_BLOCKED = { ...DCTX, baselineBlocked: true } as ObjectiveContext;

interface DPayload { name: string; targetStatus?: string; key?: Partial<ObjectiveKey>; terms?: Partial<ObjectiveTerm>[]; missing?: string[]; keyByGraph?: Record<string, Partial<ObjectiveKey>> }
let poseSeq = 0;
/** A double candidate: a unique pose (one chair at a unique x) unless `pose` is given; the payload carries the objective. */
function dc(name: string, key: Partial<ObjectiveKey> = {}, o: { pose?: number; baseline?: true; legacy?: true; terms?: Partial<ObjectiveTerm>[]; missing?: string[]; origins?: string[]; measuredWeight?: number; targetStatus?: string } = {}): CandidateInput<DPayload> {
  const x = o.pose ?? ++poseSeq;
  return {
    id: '', origins: o.origins ?? [name], scene: { ...BASE_SCENE, items: [item('chair', 'chair', x, 1)] }, status: 'COMPLETE',
    geometric: { validation: { ok: true, issues: [] } as never, unreachableOpeningIds: [] }, unplaced: [],
    ...(o.baseline ? { isBaseline: true as const } : {}), ...(o.legacy ? { isLegacyWinner: true as const } : {}),
    payload: { name, key, ...(o.targetStatus ? { targetStatus: o.targetStatus } : {}), ...(o.terms ? { terms: o.terms } : {}), ...(o.missing ? { missing: o.missing } : {}), measuredWeight: o.measuredWeight },
  };
}
const policy = (o: Partial<PreservationPolicy> = {}): PreservationPolicy => ({
  locked: new Set(), preserveSatisfiedEdges: true, scopeMode: 'full', scope: new Set(['chair']), baseline: 'candidate', requireChange: false, ...o,
});
const sel = (pool: CandidateInput<DPayload>[], p = policy(), ctx = DCTX) => selectLayout(pool, DOUBLE_GRAPH, p, ctx);
const winnerName = (r: SelectionResult<DPayload>) => r.winner.payload.name;
const strip = <P>(r: SelectionResult<P>) => ({ ...r, ms: null });

const HEAD: (keyof ObjectiveKey)[] = [
  'invalid', 'newHardIssues', 'restrictionBreaches', 'requestUnmet', 'missingRequired', 'floorCells', 'floorSubjects', 'regressions', 'floorExcessQ',
  'missingOptional', 'missingOptionalWeightQ',
];
const LEVEL = ['validity', 'validity', 'restrictions', 'completeness', 'completeness', 'floor', 'floor', 'floor', 'floor', 'completeness', 'completeness'];
const CODE = ['LEVEL_VALIDITY', 'LEVEL_VALIDITY', 'LEVEL_RESTRICTIONS', 'LEVEL_REQUEST', 'LEVEL_COMPLETENESS', 'LEVEL_FLOOR', 'LEVEL_FLOOR', 'LEVEL_REGRESSION', 'LEVEL_FLOOR',
  'LEVEL_COMPLETENESS', 'LEVEL_COMPLETENESS'];

// =================================================================================================================================
// 1. Selection logic (objective double)
// =================================================================================================================================

describe('poseHashOf / candidateIdOf', () => {
  const items = (): PlacedItem[] => [item('b', 'sofa', 1.23456, 2, 0.5), item('a', 'chair', 3, 4, -0)];
  const sc = (xs: PlacedItem[]) => ({ ...BASE_SCENE, items: xs });
  it('is independent of item order, rounds to 1e-4 and normalises -0', () => {
    expect(poseHashOf(sc(items()))).toBe(poseHashOf(sc([...items()].reverse())));
    const noisy = items().map((i) => ({ ...i, position: { ...i.position, x: i.position.x + 1e-9 }, rotationY: i.rotationY - 1e-9 }));
    expect(candidateIdOf(sc(noisy))).toBe(candidateIdOf(sc(items())));
    expect(candidateIdOf(sc(items().map((i) => ({ ...i, rotationY: i.rotationY === 0 ? -0 : i.rotationY }))))).toBe(candidateIdOf(sc(items())));
    expect(candidateIdOf(sc(items()))).toMatch(/^c:[0-9a-f]{8}$/);
  });
  it('changes with any pose field that matters (position, rotation, parent, product)', () => {
    const base = candidateIdOf(sc(items()));
    expect(candidateIdOf(sc(moveItem(items(), 'a', 0.001, 0)))).not.toBe(base);
    expect(candidateIdOf(sc(moveItem(items(), 'a', 0, 0, 0.01)))).not.toBe(base);
    expect(candidateIdOf(sc(items().map((i) => (i.id === 'a' ? { ...i, parentItemId: 'b' } : i))))).not.toBe(base);
    expect(candidateIdOf(sc(items().map((i) => (i.id === 'a' ? { ...i, productId: 'stool' } : i))))).not.toBe(base);
  });
});

describe('selectLayout: determinism, order independence, dedupe', () => {
  const pool = () => [
    dc('a', { comfort: 0.4, displacement: 0.3 }, { pose: 101 }), dc('b', { comfort: 0.42, displacement: 0.1 }, { pose: 102 }),
    dc('c', { floorSubjects: 1, floorCells: 1 }, { pose: 103 }), dc('base', { comfort: 0.7 }, { pose: 104, baseline: true }),
    dc('legacy', { comfort: 0.9, displacement: 0.5 }, { pose: 105, legacy: true }), dc('d', { missingOptional: 1 }, { pose: 106 }),
  ];
  it('the same pool twice gives a deep-equal result (ms stripped)', () => {
    expect(strip(sel(pool()))).toEqual(strip(sel(pool())));
  });
  it('6 permutations give the same winner, decidedBy, rationale and ranked list', () => {
    const ref = sel(pool());
    for (let seed = 1; seed <= 6; seed++) {
      const r = sel(shuffled(pool(), seed));
      expect(strip(r)).toEqual(strip(ref));
    }
    expect(winnerName(ref)).toBe('b');
    expect(ref.decidedBy).toBe('displacement');
  });
  it('ranked is sorted by id with head-set / near-tie flags', () => {
    const r = sel(pool());
    expect(r.ranked.map((x) => x.id)).toEqual([...r.ranked.map((x) => x.id)].sort());
    const flags = Object.fromEntries(r.ranked.map((x) => [x.objective.key.comfort, [x.inHeadSet, x.inNearTie]]));
    expect(flags[0.4]).toEqual([true, true]);
    expect(flags[0.42]).toEqual([true, true]);
    expect(flags[0.7]).toEqual([true, false]);
  });
  it('identical poses with different origins merge into one id with both origins and OR-ed flags, in any insertion order', () => {
    const mk = () => [dc('legacy', { comfort: 0.1 }, { pose: 7, legacy: true, origins: ['legacy'] }), dc('base', { comfort: 0.1 }, { pose: 7, baseline: true, origins: ['baseline'] }),
      dc('single', { comfort: 0.1 }, { pose: 7, origins: ['single:today'] })];
    const r1 = sel(mk()), r2 = sel([...mk()].reverse());
    expect(strip(r1)).toEqual(strip(r2));
    expect(r1.ranked).toHaveLength(1);
    expect(r1.winner.origins).toEqual(['legacy', 'baseline', 'single:today']);
    expect(r1.winner.isBaseline).toBe(true);
    expect(r1.winner.isLegacyWinner).toBe(true);
    expect(winnerName(r1)).toBe('legacy');                       // the legacy entry's payload is kept
    expect(r1.decidedBy).toBe('tie');
    expect(r1.rationale).toEqual(['ONLY_CANDIDATE']);
    expect(r1.vsBaseline).toBeUndefined();
    expect(r1.vsLegacy).toBeUndefined();
  });
  it('the winner id is the pose-hash id whatever id the caller passed', () => {
    const c = { ...dc('x', {}, { pose: 55 }), id: 'bogus' };
    expect(sel([c]).winner.id).toBe(candidateIdOf(c.scene));
  });
  it('throws on an empty pool; policy.baseline none drops the baseline (and a baseline-only pool is empty)', () => {
    expect(() => sel([])).toThrow(/empty/);
    expect(() => sel([dc('base', {}, { baseline: true })], policy({ baseline: 'none' }))).toThrow(/empty/);
    const r = sel([dc('base', { comfort: 0 }, { baseline: true }), dc('x', { comfort: 0.5, displacement: 0.4 })], policy({ baseline: 'none' }));
    expect(winnerName(r)).toBe('x');
    expect(r.ranked).toHaveLength(1);
  });
  it('the graph is never mutated (frozen marker; hash unchanged)', () => {
    sel(pool());
    expect(DOUBLE_GRAPH.hash).toBe(dbl.HASH);
  });
});

describe('selectLayout: priority order (the loser is massively better at every lower level)', () => {
  HEAD.forEach((field, i) => {
    it(`${field} decides before everything after it (${LEVEL[i]})`, () => {
      const loserKey: Partial<ObjectiveKey> = { [field]: 1, comfort: 0, displacement: 0 };
      const winnerKey: Partial<ObjectiveKey> = { comfort: 5, displacement: 0.9 };
      for (const later of HEAD.slice(i + 1)) winnerKey[later] = later === 'invalid' || later === 'requestUnmet' ? 1 : 3;
      const r = sel([dc('loser', loserKey), dc('winner', winnerKey)]);
      expect(winnerName(r)).toBe('winner');
      expect(r.decidedBy).toBe(LEVEL[i]);
      expect(r.rationale[0]).toBe(CODE[i]);
    });
  });
  it('invalid with 0 comfort loses to valid with 3 floors', () => {
    const r = sel([dc('invalid', { invalid: 1 }), dc('floors', { floorCells: 3, floorSubjects: 3, floorExcessQ: 40, comfort: 2 })]);
    expect(winnerName(r)).toBe('floors');
    expect(r.acceptable).toBe(false);
    expect(r.rationale).toEqual(['LEVEL_VALIDITY', 'NO_ACCEPTABLE_BEST']);
  });
  it('a serious functional violation outranks an optional addition', () => {
    const r = sel([dc('dropped', { missingOptional: 1, missingOptionalWeightQ: 2 }), dc('present', { floorCells: 1, floorSubjects: 1, floorExcessQ: 10, comfort: 0.6 })]);
    expect(winnerName(r)).toBe('dropped');
    expect(r.decidedBy).toBe('floor');
  });
  it('S1.2: the intent-preference level sits after the floor and before comfort and displacement', () => {
    const r = sel([dc('minimal', { intentPreferenceQ: 20, comfort: 0.1, displacement: 0 }), dc('preferred', { intentPreferenceQ: 0, comfort: 0.9, displacement: 0.8 })]);
    expect(winnerName(r)).toBe('preferred');
    expect(r.decidedBy).toBe('intent');
    expect(r.rationale).toEqual(['LEVEL_INTENT']);
    const floor = sel([dc('onTarget', { intentPreferenceQ: 0, floorCells: 1, floorSubjects: 1, floorExcessQ: 3 }), dc('safe', { intentPreferenceQ: 20 })]);
    expect(winnerName(floor)).toBe('safe');
    expect(floor.decidedBy).toBe('floor');
  });
  it('comfort outside the near-tie set beats displacement', () => {
    const r = sel([dc('still', { comfort: 1.0, displacement: 0 }), dc('better', { comfort: 0.5, displacement: 0.9 })]);
    expect(winnerName(r)).toBe('better');
    expect(r.decidedBy).toBe('comfort');
    expect(r.rationale).toEqual(['LEVEL_COMFORT']);
  });
  it('inside the near-tie set a comfort gain below tau loses to lower displacement', () => {
    const r = sel([dc('tiny', { comfort: 0.5, displacement: 0.5 }), dc('calm', { comfort: 0.53, displacement: 0.1 })]);
    expect(winnerName(r)).toBe('calm');
    expect(r.decidedBy).toBe('displacement');
    expect(r.rationale).toEqual(['NEAR_TIE_DISPLACEMENT']);
  });
  it('equal quantised displacement: quantised comfort, then the id', () => {
    const a = sel([dc('lo', { comfort: 0.50, displacement: 0.2 }), dc('hi', { comfort: 0.54, displacement: 0.2 })]);
    expect(winnerName(a)).toBe('lo');
    expect(a.decidedBy).toBe('comfort');
    const p = [dc('p', { comfort: 0.5, displacement: 0.2 }), dc('q', { comfort: 0.5, displacement: 0.2 })];
    const b = sel(p);
    expect(b.decidedBy).toBe('id');
    expect(b.rationale).toEqual(['ID_TIEBREAK']);
    expect(b.winner.id).toBe([candidateIdOf(p[0]!.scene), candidateIdOf(p[1]!.scene)].sort()[0]);
  });
  it('the near-tie set is anchored at the minimum (no epsilon chaining: 0 / 0.04 / 0.08 with tau 0.05)', () => {
    const r = sel([dc('min', { comfort: 0, displacement: 0.6 }), dc('mid', { comfort: 0.04, displacement: 0.4 }), dc('far', { comfort: 0.08, displacement: 0 })]);
    expect(winnerName(r)).toBe('mid');
    const far = r.ranked.find((x) => x.objective.key.comfort === 0.08)!;
    expect(far.inNearTie).toBe(false);
  });
  it('tau is relative for large comfort values (2% of the minimum)', () => {
    const r = sel([dc('a', { comfort: 10, displacement: 0.5 }), dc('b', { comfort: 10.15, displacement: 0.1 })]);
    expect(winnerName(r)).toBe('b');                              // 0.15 < 0.02 * 10 = 0.2
  });
});

describe('selectLayout: baseline preservation (design 4.3 / 4.4, O4 / O5)', () => {
  it('a good baseline beats a candidate better by 0.1 < tauB, but loses to one better by 0.3', () => {
    const near = sel([dc('base', { comfort: 0.3 }, { baseline: true }), dc('alt', { comfort: 0.2, displacement: 0.3 })]);
    expect(winnerName(near)).toBe('base');
    expect(near.decidedBy).toBe('baselineNearTie');
    expect(near.rationale).toEqual(['NEAR_TIE_BASELINE']);
    expect(near.acceptable).toBe(true);
    const far = sel([dc('base', { comfort: 0.5 }, { baseline: true }), dc('alt', { comfort: 0.2, displacement: 0.3 })]);
    expect(winnerName(far)).toBe('alt');
    expect(far.decidedBy).toBe('comfort');
    expect(far.vsBaseline?.winner).toBe('b');                    // a = baseline, b = winner
  });
  it('preserves measured low-cost input, while substantial defects and explicit requests still justify movement', () => {
    const better = dc('alternative', { comfort: 0, displacement: 0.8 });
    const smallGain = dc('input', { comfort: 0.24 }, { baseline: true, measuredWeight: 2 });
    expect(winnerName(sel([smallGain, better]))).toBe('input');
    const concentratedDefect = dc('input', { comfort: 0.24 }, { baseline: true, measuredWeight: 1 });
    expect(winnerName(sel([concentratedDefect, better]))).toBe('alternative');
    const largeGain = dc('input', { comfort: 0.6 }, { baseline: true, measuredWeight: 20 });
    expect(winnerName(sel([largeGain, better]))).toBe('alternative');
    const requestedChange = dc('input', { comfort: 0.24, requestUnmet: 1 }, { baseline: true, measuredWeight: 2 });
    expect(winnerName(sel([requestedChange, better], policy({ requireChange: true })))).toBe('alternative');
  });
  it('a good baseline that is simply best wins by the ordinary levels (no margin needed)', () => {
    const r = sel([dc('base', { comfort: 0.1 }, { baseline: true }), dc('alt', { comfort: 0.5, displacement: 0.3 })]);
    expect(winnerName(r)).toBe('base');
    expect(r.decidedBy).toBe('comfort');
  });
  it('a bad baseline (floor > 0) loses to a candidate with fewer floors, and gets no margin', () => {
    const r = sel([dc('base', { floorCells: 1, floorSubjects: 1, floorExcessQ: 5 }, { baseline: true }), dc('alt', { comfort: 0.9, displacement: 0.8 })]);
    expect(winnerName(r)).toBe('alt');
    expect(r.decidedBy).toBe('floor');
  });
  it('an inadmissible baseline (own BLOCK / unreachable opening) never wins, even when better everywhere', () => {
    const r = sel([dc('base', {}, { baseline: true }), dc('alt', { floorCells: 2, floorSubjects: 2, comfort: 3, displacement: 0.9 })], policy(), DCTX_BLOCKED);
    expect(winnerName(r)).toBe('alt');
    expect(r.decidedBy).toBe('validity');
    expect(r.vsBaseline?.decidedBy).toBe('validity');
  });
  it('O5: nothing acceptable and the baseline ties the best head => the baseline is kept, reported honestly', () => {
    const floorTerm = { tier: 'floor' as const, templateId: RELATION_TEMPLATES.find((t) => t.legacy)!.id, edgeId: 'e:f', itemIds: ['chair'], measured: 0.4, limit: 0.6, magnitude: 0.4 };
    const r = sel([
      dc('base', { floorCells: 1, floorSubjects: 1, floorExcessQ: 10, comfort: 0.9 }, { baseline: true, terms: [floorTerm] }),
      dc('alt', { floorCells: 1, floorSubjects: 1, floorExcessQ: 10, comfort: 0.2, displacement: 0.5 }),
    ]);
    expect(winnerName(r)).toBe('base');
    expect(r.acceptable).toBe(false);
    expect(r.decidedBy).toBe('baselineNearTie');
    expect(r.rationale).toEqual(['NO_ACCEPTABLE_BASELINE']);
    expect(r.unresolved).toEqual([{ kind: 'floor', templateId: floorTerm.templateId, edgeId: 'e:f', itemIds: ['chair'], measured: 0.4, limit: 0.6, unit: 'm', magnitude: 0.4 }]);
    expect(r.floorReport?.functional.violations.map((v) => [v.ruleId, v.severity, v.itemIds])).toEqual([[RELATION_TEMPLATES.find((t) => t.legacy)!.legacy!.ruleId, 'floor', ['chair']]]);
  });
  it('O5 does not keep a baseline with more floors than the best alternative (do not reward bad)', () => {
    const r = sel([dc('base', { floorCells: 2, floorSubjects: 2 }, { baseline: true }), dc('alt', { floorCells: 1, floorSubjects: 1, displacement: 0.5 })]);
    expect(winnerName(r)).toBe('alt');
    expect(r.rationale).toEqual(['LEVEL_FLOOR', 'NO_ACCEPTABLE_BEST']);
  });
  it('O5 does not keep a baseline that misses the request (requireChange): the changed candidate wins at L3', () => {
    const r = sel([dc('base', { requestUnmet: 1 }, { baseline: true }), dc('alt', { floorCells: 1, floorSubjects: 1, displacement: 0.4 })], policy({ requireChange: true, preserveSatisfiedEdges: false }));
    expect(winnerName(r)).toBe('alt');
    expect(r.rationale).toEqual(['LEVEL_REQUEST', 'NO_ACCEPTABLE_BEST']);
  });
  describe('targeted request that no candidate meets', () => {
    const targeted = (o: Partial<PreservationPolicy> = {}) => policy({ scopeMode: 'targeted', targeted: { ids: new Set(['chair']) }, requireChange: true, preserveSatisfiedEdges: false, ...o });
    it('keeps the admissible baseline when every other candidate is also requestUnmet, even if one scores better elsewhere', () => {
      const r = sel([dc('base', { requestUnmet: 1, comfort: 0.9 }, { baseline: true }), dc('alt', { requestUnmet: 1, comfort: 0.1, displacement: 1.4 })], targeted());
      expect(winnerName(r)).toBe('base');
      expect(r.acceptable).toBe(false);
      expect(r.rationale).toEqual(['NO_ACCEPTABLE_BASELINE']);
    });
    it('does not apply when one candidate meets the request (it wins at L3)', () => {
      const r = sel([dc('base', { requestUnmet: 1 }, { baseline: true }), dc('bad', { requestUnmet: 1, comfort: 0.1 }), dc('good', { displacement: 0.4 })], targeted());
      expect(winnerName(r)).toBe('good');
    });
    it('does not apply when a candidate makes partial progress toward the request', () => {
      const r = sel([dc('base', { requestUnmet: 1, comfort: 0.9 }, { baseline: true, targetStatus: 'unmet' }), dc('progress', { requestUnmet: 1, comfort: 0.1, displacement: 0.5 }, { targetStatus: 'partial' })], targeted());
      expect(winnerName(r)).toBe('progress');
    });
    it('does not apply in full mode', () => {
      const r = sel([dc('base', { requestUnmet: 1, comfort: 0.9 }, { baseline: true }), dc('alt', { requestUnmet: 1, comfort: 0.1, displacement: 1.4 })], targeted({ scopeMode: 'full', targeted: undefined }));
      expect(winnerName(r)).toBe('alt');
    });
    it('does not keep an inadmissible baseline', () => {
      const r = sel([dc('base', { requestUnmet: 1 }, { baseline: true }), dc('alt', { requestUnmet: 1, displacement: 0.5 })], targeted(), DCTX_BLOCKED);
      expect(winnerName(r)).toBe('alt');
    });
  });
  it('fallbackOnly: on a head tie the baseline is set aside; as the sole head-set member it wins', () => {
    const p = policy({ baseline: 'fallbackOnly' });
    const tie = sel([dc('base', { comfort: 0.1 }, { baseline: true }), dc('alt', { comfort: 0.4, displacement: 0.5 })], p);
    expect(winnerName(tie)).toBe('alt');
    expect(tie.decidedBy).toBe('baselineNearTie');
    expect(tie.ranked.find((x) => x.objective.key.comfort === 0.1)!.inHeadSet).toBe(true);
    const sole = sel([dc('base', { requestUnmet: 1 }, { baseline: true }), dc('alt', { restrictionBreaches: 1 })], p);
    expect(winnerName(sole)).toBe('base');
    expect(sole.decidedBy).toBe('restrictions');
    expect(sole.unresolved).toEqual([{ kind: 'requestUnmet', itemIds: [] }]);
  });
  it('O4: a net floor improvement that breaks a previously ok edge wins and the regression is traced', () => {
    const base = dc('base', { floorCells: 2, floorSubjects: 2, comfort: 1 }, { baseline: true, terms: [{ chainKey: 'k:sofa', edgeId: 'e:sofa', tier: 'ok' }, { chainKey: 'k:c1', edgeId: 'e:c1', tier: 'floor' }, { chainKey: 'k:c2', edgeId: 'e:c2', tier: 'floor' }] });
    const alt = dc('alt', { floorCells: 1, floorSubjects: 1, regressions: 1, comfort: 0.5, displacement: 0.3 }, { terms: [{ chainKey: 'k:sofa', edgeId: 'e:sofa2', tier: 'floor' }, { chainKey: 'k:c1', edgeId: 'e:c1', tier: 'ok' }, { chainKey: 'k:c2', edgeId: 'e:c2', tier: 'ok' }] });
    const r = sel([base, alt]);
    expect(winnerName(r)).toBe('alt');
    expect(r.vsBaseline?.regressedEdges).toEqual(['e:sofa2']);
    // With equal floor counts, the candidate without the regression wins (LEVEL_REGRESSION).
    const clean = dc('clean', { floorCells: 1, floorSubjects: 1, comfort: 0.9, displacement: 0.6 });
    const r2 = sel([alt, clean]);
    expect(winnerName(r2)).toBe('clean');
    expect(r2.rationale[0]).toBe('LEVEL_REGRESSION');
  });
  it('vsLegacy is present only when the legacy winner lost; unresolved lists missing required ids and the targeted request', () => {
    const p = policy({ scopeMode: 'targeted', targeted: { ids: new Set(['t2', 't1']) }, requireChange: true, preserveSatisfiedEdges: false });
    const r = sel([
      dc('legacy', { requestUnmet: 1, missingRequired: 2, comfort: 3 }, { legacy: true, missing: ['z', 'a'] }),
      dc('alt', { requestUnmet: 1, missingRequired: 2, comfort: 0.1 }, { missing: ['z', 'a'] }),
    ], p);
    expect(winnerName(r)).toBe('alt');
    expect(r.vsLegacy?.winner).toBe('b');
    expect(r.unresolved).toEqual([{ kind: 'missingRequired', itemIds: ['a'] }, { kind: 'missingRequired', itemIds: ['z'] }, { kind: 'requestUnmet', itemIds: ['t1', 't2'] }]);
    const own = sel([dc('legacy', { comfort: 0.1 }, { legacy: true }), dc('x', { comfort: 0.9 })]);
    expect(own.vsLegacy).toBeUndefined();
    expect(own.floorReport).toBeUndefined();
  });
  it('UNCERTAIN_DEMOTED when the unresolved demotion changed the winner', () => {
    const demoted = [0, 1].map((i) => ({ tier: 'comfort' as const, demoted: 'unresolved' as const, groupKey: 'g', family: 'seating.view' as const, chainKey: `d${i}`, edgeId: `e:d${i}` }));
    const r = sel([dc('uncertain', { comfort: 0.6 }, { terms: demoted }), dc('floor', { floorCells: 1, floorSubjects: 1, comfort: 0.1 }, { terms: [{ tier: 'floor', chainKey: 'f' }] })]);
    expect(winnerName(r)).toBe('uncertain');
    expect(r.rationale).toEqual(['LEVEL_FLOOR', 'UNCERTAIN_DEMOTED']);
    const r2 = sel([dc('uncertain', { comfort: 0.6 }, { terms: demoted.slice(0, 1) }), dc('floor2', { floorCells: 2, floorSubjects: 2 })]);
    expect(r2.rationale).toEqual(['LEVEL_FLOOR']);
  });
  it('comparePair == selectLayout([a, b]) (winner, decidedBy, rationale); same pose => tie', () => {
    const a = dc('a', { comfort: 0.3 }, { baseline: true }), b = dc('b', { comfort: 0.2, displacement: 0.3 });
    const s = sel([a, b]);
    const c = comparePair(DOUBLE_GRAPH, a, b, policy(), DCTX);
    expect(c.winner).toBe(s.winner.payload.name);
    expect(c.decidedBy).toBe(s.decidedBy);
    expect(c.rationale).toEqual(s.rationale);
    const same = comparePair(DOUBLE_GRAPH, a, { ...a, origins: ['other'] }, policy(), DCTX);
    expect(same.winner).toBe('tie');
    expect(same.decidedBy).toBe('tie');
  });
});

describe('selectLayout: own-graph check (review fix: graph mismatch)', () => {
  const OWN = Object.freeze({ ...DOUBLE_GRAPH, hash: `${dbl.HASH}:own` }) as unknown as RelationGraph;
  const withOwn = (c: CandidateInput<DPayload>, own: Partial<ObjectiveKey>): CandidateInput<DPayload> =>
    ({ ...c, payload: { ...c.payload, keyByGraph: { [OWN.hash]: own } } });
  const ownOf = (c: CandidateInput<DPayload>) => (c.payload.keyByGraph ? [OWN] : undefined);

  it('a candidate that wins only under the reference graph but has a floor under its own graph still competes under the common reference', () => {
    const legacy = dc('legacy', { floorCells: 1, floorSubjects: 1, floorExcessQ: 5, comfort: 0.4 }, { legacy: true });
    const alt = withOwn(dc('alt', { comfort: 0.3 }), { floorCells: 2, floorSubjects: 3, floorExcessQ: 20, comfort: 0.9 });
    expect(winnerName(sel([legacy, alt]))).toBe('alt'); // without the hook: today's behaviour
    const r = selectLayout([legacy, alt], DOUBLE_GRAPH, policy(), DCTX, { ownGraphsOf: ownOf });
    expect(winnerName(r)).toBe('alt');
    expect(r.decidedBy).toBe('floor');
    expect(r.graphMismatch).toEqual([{ id: candidateIdOf(alt.scene), reference: dbl.HASH, own: OWN.hash, worse: 'own' }]);
    expect(r.ranked.find((x) => x.id === candidateIdOf(alt.scene))!.objective.key.floorSubjects).toBe(0);
  });

  it('a better own-graph result never helps (reference kept); equal = reference; a better third candidate still wins', () => {
    const legacy = dc('legacy', { floorCells: 1, floorSubjects: 1, floorExcessQ: 5 }, { legacy: true });
    const alt = withOwn(dc('alt', { floorCells: 2, floorSubjects: 2, floorExcessQ: 9 }), { floorCells: 0, floorSubjects: 0, floorExcessQ: 0 });
    const r = selectLayout([legacy, alt], DOUBLE_GRAPH, policy(), DCTX, { ownGraphsOf: ownOf });
    expect(winnerName(r)).toBe('legacy');
    expect(r.graphMismatch![0]!.worse).toBe('reference');
    const same = withOwn(dc('same', { comfort: 0.2 }), { comfort: 0.2 });
    const r2 = selectLayout([legacy, alt, same], DOUBLE_GRAPH, policy(), DCTX, { ownGraphsOf: ownOf });
    expect(winnerName(r2)).toBe('same');
    expect(r2.graphMismatch!.find((m) => m.id === candidateIdOf(same.scene))!.worse).toBe('equal');
  });

  it('an own graph with the reference hash is not a mismatch; no hook = no graphMismatch field; order independent', () => {
    const a = dc('a', { comfort: 0.3 });
    const r = selectLayout([a], DOUBLE_GRAPH, policy(), DCTX, { ownGraphsOf: () => [DOUBLE_GRAPH] });
    expect(r.graphMismatch).toEqual([]);
    expect('graphMismatch' in sel([a])).toBe(false);
    const legacy = dc('legacy', { floorCells: 1, floorSubjects: 1, floorExcessQ: 5 }, { legacy: true });
    const alt = withOwn(dc('alt'), { floorCells: 2, floorSubjects: 2, floorExcessQ: 9 });
    const x = selectLayout([legacy, alt], DOUBLE_GRAPH, policy(), DCTX, { ownGraphsOf: ownOf });
    const y = selectLayout([alt, legacy], DOUBLE_GRAPH, policy(), DCTX, { ownGraphsOf: ownOf });
    expect(strip(y)).toEqual(strip(x));
  });
});

// =================================================================================================================================
// 2. Scenarios (real objective, real evaluator)
// =================================================================================================================================

const run = (s: Scenario, names?: string[], p?: PreservationPolicy) =>
  selectLayout((names ?? Object.keys(s.c)).map((n) => s.c[n]!), s.graph, p ?? s.policy, s.ctx);
const objOf = (r: SelectionResult<string>, c: Cand) => r.ranked.find((x) => x.id === candidateIdOf(c.scene))!.objective;
const floorsOf = (o: LayoutObjective) => o.terms.filter((t) => t.tier === 'floor');

describe('scenarios: exact 8-object room (exact-scenario-7 poses)', () => {
  it('GOOD_START_FLOOR: the baseline is acceptable; the wrecked flags-off result has floors; the selector keeps the baseline', () => {
    const s = exact7Floor();
    const r = run(s);
    expect(r.winner.payload).toBe('baseline');
    expect(r.acceptable).toBe(true);
    expect(r.decidedBy).toBe('floor');
    const off = objOf(r, s.c.floorOff!);
    expect(off.key.floorSubjects).toBeGreaterThanOrEqual(2);
    expect(floorsOf(off).map((t) => t.templateId)).toContain('clearance:diningSeat.back');
    expect(objOf(r, s.c.baseline!).key.floorSubjects).toBe(0);
    expect(r.vsLegacy?.winner).toBe('b');
    expect(r.unresolved).toEqual([]);
    expect(r.floorReport).toBeUndefined();
  });
  it('GOOD_START_FLOOR flags on: the input-kept legacy result dedupes into the baseline and wins', () => {
    const s = exact7Floor();
    const kept = candidate('keptLegacy', s.baseline, s.room, { legacy: true, origins: ['single:today'] });
    const r = selectLayout([s.c.baseline!, kept, s.c.floorOff!], s.graph, s.policy, s.ctx);
    expect(r.ranked).toHaveLength(2);
    expect(r.winner.isBaseline && r.winner.isLegacyWinner).toBe(true);
    expect(r.winner.payload).toBe('keptLegacy');
    expect(r.winner.origins).toEqual(['single:today', 'baseline']);
  });
  it('BAD_START: the baseline has floors; the flags-on final wins and the baseline loses at L4', () => {
    const s = exact7Bad();
    const r = run(s);
    expect(objOf(r, s.c.baseline!).key.floorSubjects).toBeGreaterThanOrEqual(1);
    expect(r.winner.payload).toBe('badOn');
    expect(['floor', 'comfort']).toContain(r.decidedBy);
    expect(r.vsBaseline?.winner).toBe('b');
  });
  it('GOOD_START: an acceptable winner; a good baseline is never replaced by a non-acceptable candidate', () => {
    const s = exact7Good();
    const r = run(s);
    expect(objOf(r, s.c.baseline!).key.floorSubjects).toBe(0);
    expect(r.acceptable).toBe(true);
  });
  it('manipulation: dropping the two chairs with the pull-out floor loses (missing never improves)', () => {
    const s = exact7Floor();
    const dropped = candidate('dropped', without(E7_FINALS.floorOff(), 'chair-1', 'chair-3'), s.room, { status: 'PARTIAL', unplaced: [{ itemId: 'chair-1', reason: 'NO_SPACE' }, { itemId: 'chair-3', reason: 'NO_SPACE' }] });
    const r = selectLayout([s.c.floorOff!, dropped], s.graph, s.policy, s.ctx);
    expect(r.winner.payload).toBe('floorOff');
    expect(['validity', 'completeness']).toContain(r.decidedBy);
    const d = objOf(r, dropped);
    expect(d.terms.filter((t) => t.itemIds.includes('chair-1')).every((t) => t.tier !== 'floor')).toBe(true);
  });
  it('manipulation: moving a chair 3 m from its table keeps its intended edges (measured breach, not na)', () => {
    const s = exact7Floor();
    const far = candidate('far', placeItem(s.baseline, 'chair-1', 1.0, 3.6), s.room);
    const r = selectLayout([s.c.baseline!, far], s.graph, s.policy, s.ctx);
    const chairTerms = objOf(r, far).terms.filter((t) => t.subjectId === 'chair-1' && t.family === 'dining.seat');
    expect(chairTerms.length).toBeGreaterThan(0);
    expect(chairTerms.some((t) => t.tier !== 'ok')).toBe(true);
    expect(r.winner.payload).toBe('baseline');
  });
});

describe('scenarios: generalisation fixtures', () => {
  it('multiple tables: dining cells per table; a bad chair at each table counts in both cells', () => {
    const s = multipleTables();
    const r = run(s);
    const each = objOf(r, s.c.oneBadEach!), one = objOf(r, s.c.twoBadOne!);
    const badCells = (o: LayoutObjective) => new Set(o.terms.filter((t) => t.family === 'dining.seat' && t.tier !== 'ok').map((t) => t.groupKey));
    expect(badCells(each).size).toBe(2);
    expect(badCells(one).size).toBe(1);
    expect(new Set(each.breakdown.families.filter((f) => f.family === 'dining.seat').map((f) => f.groupKey)).size).toBe(2);
    expect(r.winner.payload).toBe('baseline');
  });
  it('manipulation: re-seating a chair at the other table (splitting the group) does not pay off', () => {
    const s = multipleTables();
    const split = candidate('split', placeItem(s.baseline, 'achair1', 4.1, 1.8, 0), s.room);
    const r = selectLayout([s.c.baseline!, split], s.graph, s.policy, s.ctx);
    expect(r.winner.payload).toBe('baseline');
    expect(objOf(r, split).terms.some((t) => t.subjectId === 'achair1' && t.tier !== 'ok')).toBe(true);
  });
  it('multiple seating areas: per-group cells; turning both sofas away is scored against each bound focal', () => {
    const s = multipleSeating();
    const r = run(s);
    const turned = objOf(r, s.c.turned!);
    const views = turned.terms.filter((t) => t.family === 'seating.view' && t.tier !== 'ok');
    expect(new Set(views.map((t) => t.groupKey)).size).toBe(2);
    expect(r.winner.payload).toBe('baseline');
  });
  it('TV + reading: the reading armchair carries no seating.view floor; extras weigh 0', () => {
    const s = tvReading();
    const r = run(s);
    for (const c of Object.values(s.c)) {
      const o = objOf(r, c);
      expect(o.terms.filter((t) => t.subjectId === 'berjer' && t.family === 'seating.view' && t.tier === 'floor')).toEqual([]);
      expect(o.terms.filter((t) => t.family === 'extra').every((t) => t.weight === 0)).toBe(true);
    }
    expect(r.winner.payload).toBe('baseline');
  });
  it('study and bedroom: work.seat and bed.* families are scored', () => {
    const st = studyScene(), rs = run(st);
    expect(objOf(rs, st.c.chairAway!).terms.some((t) => t.family === 'work.seat' && t.tier !== 'ok')).toBe(true);
    expect(rs.winner.payload).toBe('baseline');
    const bd = bedroomScene(), rb = run(bd);
    const fams = new Set(objOf(rb, bd.c.baseline!).terms.map((t) => t.family));
    expect(fams.has('bed.access') || fams.has('bed.nightstand')).toBe(true);
    expect(objOf(rb, bd.c.nsFar!).terms.some((t) => t.family === 'bed.nightstand' && t.tier !== 'ok')).toBe(true);
    expect(rb.winner.payload).toBe('baseline');
  });
  it('locked: a locked item moved by 1 mm is an L2 breach and loses to a worse unlocked move', () => {
    const s = lockedScene();
    const r = selectLayout([s.c.lockedNudged!, s.c.freeMove!], s.graph, s.policy, s.ctx);
    expect(objOf(r, s.c.lockedNudged!).key.restrictionBreaches).toBe(1);
    expect(r.winner.payload).toBe('freeMove');
    expect(r.decidedBy).toBe('restrictions');
  });
  it('targeted: fallbackOnly baseline with requestUnmet; a leak is an L2 breach; the unrelated pre-existing dining defect is ignored', () => {
    const s = targetedScene();
    const r = run(s);
    expect(objOf(r, s.c.baseline!).key.requestUnmet).toBe(1);
    expect(objOf(r, s.c.leak!).key.restrictionBreaches).toBeGreaterThanOrEqual(1);
    const moved = objOf(r, s.c.moved!);
    expect(moved.terms.filter((t) => t.subjectId === 'dchair1' && t.tier === 'floor')).toEqual([]);
    expect(r.winner.payload).toBe('moved');
  });
  it('unknown categories: moving only unregistered items gains nothing (the baseline is kept)', () => {
    const s = unknownScene();
    const r = run(s);
    const a = objOf(r, s.c.baseline!), b = objOf(r, s.c.unknownMoved!);
    expect(b.key.comfort).toBeCloseTo(a.key.comfort, 9);
    expect(b.terms.some((t) => t.itemIds.includes('tall') && t.tier === 'floor')).toBe(false);
    expect(r.winner.payload).toBe('baseline');
  });
  it('heuristic roles never fail hard', () => {
    const s = unknownScene();
    const r = run(s);
    for (const x of r.ranked) expect(x.objective.terms.filter((t) => t.tier === 'floor' && (t.itemIds.includes('flat') || t.itemIds.includes('tall')))).toEqual([]);
  });
  it('missing required: L3; an optional item missing loses to it present with a breach', () => {
    const s = missingScene();
    const r = selectLayout([s.c.full!, s.c.noCoffee!, s.c.noArmchair!], s.graph, s.policy, s.ctx);
    expect(objOf(r, s.c.noCoffee!).key.missingRequired).toBe(1);
    expect(objOf(r, s.c.noArmchair!).key.missingOptional).toBe(1);
    expect(r.winner.payload).toBe('noArmchair');
    expect(r.decidedBy).toBe('floor');
    const withBase = run(s);
    expect(withBase.winner.payload).toBe('noArmchair');            // the place-mode baseline lacks both new items
  });
  it('unplaceable optional: WINDOW_FULL in every solved candidate still counts in the inventory', () => {
    const s = unplaceableScene();
    const r = run(s);
    for (const x of r.ranked) {
      expect(x.objective.key.missingOptional).toBe(1);
      expect(x.objective.breakdown.completeness.optional.missing).toContain('lamp');
    }
  });
  it('small and large TV: same arrangement, the distance floor flips as the D4 band dictates; magnitudes are normalised', () => {
    const sm = tvSize('tvSmall'), lg = tvSize('tvLarge');
    const rs = run(sm), rl = run(lg);
    const dist = (r: SelectionResult<string>, c: Cand) => objOf(r, c).terms.find((t) => t.templateId === 'distanceBand:viewer>focal')!;
    expect(dist(rs, sm.c.baseline!).tier).toBe('floor');          // 0.7 m TV seen from 3.6 m: too far
    expect(dist(rl, lg.c.baseline!).tier).toBe('ok');             // 1.6 m TV from 3.6 m: inside the band
    expect(dist(rl, lg.c.closer!).tier).toBe('floor');            // 1.6 m TV from 2.2 m: too close
    expect(dist(rs, sm.c.baseline!).value01).toBeLessThan(1);
    expect(rs.winner.payload).toBe('closer');
    expect(rl.winner.payload).toBe('baseline');
  });
  it('concave room: deterministic, and turning the sofa does not win', () => {
    const s = concaveScene();
    const r1 = run(s), r2 = run(s, ['turned', 'baseline']);
    expect(strip(r1)).toEqual(strip(r2));
    expect(r1.winner.payload).toBe('baseline');
  });
  it('uncertain focal (two mirrored TVs, all new, no poses): FOCAL_TIE => the focal floor is demoted, never a hard failure', () => {
    const s = twoFocalsNew();
    expect(s.graph.unresolved.some((u) => u.code === 'FOCAL_TIE')).toBe(true);
    const r = run(s);
    const away = objOf(r, s.c.away!);
    expect(away.terms.filter((t) => t.family === 'seating.view' && t.tier === 'floor')).toEqual([]);
    expect(away.terms.some((t) => t.family === 'seating.view' && t.demoted === 'unresolved')).toBe(true);
    expect(away.key.floorSubjects).toBe(0);
    expect(r.winner.payload).toBe('a');
    expect(r.decidedBy).toBe('comfort');
  });
});

describe('scenarios: normalisation across room sizes and furniture counts', () => {
  it('the same arrangement in a 7x7 and a 9x7 room gives equal comfort and the same presentation band', () => {
    for (const turn of [0, 0.6]) {
      const a = livingIn(7, 7, turn), b = livingIn(9, 7, turn);
      const oa = run(a).winner.objective, ob = run(b).winner.objective;
      expect(ob.key.comfort).toBeCloseTo(oa.key.comfort, 6);
      expect(ob.key.floorSubjects).toBe(oa.key.floorSubjects);
      expect(Math.abs(ob.presentation - oa.presentation)).toBeLessThanOrEqual(1);
    }
  });
  it('one bad chair counts the same per cell at a 4-chair table pair as alone (max part of the aggregation)', () => {
    const s = multipleTables();
    const r = run(s);
    const cells = objOf(r, s.c.oneBadEach!).breakdown.families.filter((f) => f.family === 'dining.seat');
    expect(cells).toHaveLength(2);
    expect(cells[0]!.agg).toBeCloseTo(cells[1]!.agg, 9);
  });
});

describe('scenarios: determinism over every fixture', () => {
  for (const [name, make] of Object.entries(ALL_SCENARIOS)) {
    it(`${name}: repeatable, input-order stable, graph never mutated`, () => {
      const s = make();
      const before = stableJSON(s.graph);
      const pool = Object.values(s.c);
      const ref = selectLayout(pool, s.graph, s.policy, s.ctx);
      for (let seed = 1; seed <= 3; seed++) expect(strip(selectLayout(shuffled(pool, seed), s.graph, s.policy, s.ctx))).toEqual(strip(ref));
      expect(stableJSON(s.graph)).toBe(before);
      expect(ref.graphHash).toBe(s.graph.hash);
      expect(ref.ms.prepare).toBeGreaterThanOrEqual(0);
    });
  }
});

// Compile-time: the scenario config type is the contract one.
export type _Cfg = ObjectiveConfig;
