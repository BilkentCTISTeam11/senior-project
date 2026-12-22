import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import type { ProductDims } from '@keyif/scene-engine';
import { arrangeIntentOf } from './arrange-intent';
import { CandidatePool, type LazySolveContext, type PoolDecision, type PoolEntry } from './candidate-pool';
import { ProposalPipeline, type PreUnplaced, type SolvedArrangement } from './pipeline';
import { QualityRun, qualityOff } from './quality-gate';
import type { GateVerdict, SeatingPlan } from './seating-group';
import { GOOD_AS_SENT, GOOD_START_FLOOR, runCase, tracedScore, type FlagState, type Run } from '../../../test/placement-bench/exact-scenario-7';

/*
 * AI-33 Phase 3 (design 6.3 P2-P13, 7.3): the pipeline wiring of the global layout score.
 * 1. Route level, with the planner and the solver stubbed (as pipeline-quality.spec.ts) and a RECORDING pool in place of the real one: which
 *    origins each route offers, that lazy candidates are registered in experimental only, that P3 assigns in experimental only, and that a
 *    run with a pool returns exactly what a run without one returns when the pool keeps the legacy winner.
 * 2. End to end through the real pipeline (exact-7 floor-passing good start, scripted model): off never constructs a pool; shadow without
 *    an observer neither; shadow with an observer changes no response field and no non-trace event; experimental is observer-independent.
 */
const state = vi.hoisted(() => ({ plan: undefined as unknown }));
vi.mock('./seating-group', async (importOriginal) => {
  const real = await importOriginal<typeof import('./seating-group')>();
  return { ...real, planSeatingGroup: (...a: unknown[]) => (state.plan === undefined ? (real.planSeatingGroup as (...x: unknown[]) => unknown)(...a) : state.plan) };
});

const PI = Math.PI;
const room = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]], ceilingHeight: 2.7,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [] });
const dims = (productId: string, width: number, depth: number, height: number, categorySlug: string, anchorType: ProductDims['anchorType'] = 'FLOOR'): ProductDims =>
  ({ productId, width, depth, height, anchorType, allowedAnchors: [anchorType], categorySlug });
const products = new Map<string, ProductDims>([['sofa', dims('sofa', 2.0, 0.9, 0.85, 'kanepe')], ['unit', { ...dims('unit', 1.6, 0.4, 0.5, 'tv-unitesi'), carriesItems: true }],
  ['tv', dims('tv', 1.2, 0.08, 0.7, 'televizyon', 'SURFACE')]]);
const item = (id: string, productId: string, x: number, z: number, rotationY = 0, extra: Partial<PlacedItem> = {}): PlacedItem =>
  ({ id, productId, variantId: null, assetVersion: 1, anchor: 'FLOOR', origin: 'MANUAL', position: { x, y: 0, z }, rotationY, ...extra }) as PlacedItem;
const sofaAt = (off: number, x = 3) => item('sofa', 'sofa', x, 4.4, PI + off);
const tvItems = [item('unit', 'unit', 3, 0.4, 0), item('tv', 'tv', 3, 0.4, 0, { anchor: 'SURFACE', parentItemId: 'unit', position: { x: 3, y: 0.5, z: 0.4 } })];
const INPUT_SOFA = sofaAt(PI / 2, 1.5);
const working: SceneDocument = { ...emptyScene('00000000-0000-4000-8000-000000000001'), items: [INPUT_SOFA, ...tvItems] };
const input = { room, working, mode: 'PLACE_ONLY', allowMoveManual: true } as never;
const instances = [{ requestId: 'sofa', productId: 'sofa', variantId: null, assetVersion: 1, category: 'kanepe', moved: INPUT_SOFA, priority: 5, instance: 1, keep: true }] as never;
const catalog = { dims: products, fixtures: new Map() };

const verdict = (good: boolean, label: string | null): GateVerdict => ({ good, label, evaluations: [] });
const plan = (over: { gate: GateVerdict; committed: PlacedItem[]; alternatives?: { rank: number; items: PlacedItem[] }[]; inputGroup?: PlacedItem[] }): SeatingPlan => ({
  record: { flag: true, requested: 'auto', intent: 'tv', outcome: 'COMMITTED', reasons: [], candidates: [{ rank: 1, score: 1, moved: true, archetype: 'L', wallIndex: 0, walkwayWidthM: 1, costs: {}, metrics: {} }] },
  committed: over.committed, ...(over.alternatives ? { alternatives: over.alternatives } : {}), ...(over.inputGroup ? { inputGroup: over.inputGroup } : {}),
  gate: () => over.gate,
}) as SeatingPlan;
const solvedOf = (sofa: PlacedItem): SolvedArrangement => ({
  result: { status: 'COMPLETE', scene: { ...working, items: [sofa, ...tvItems] }, placed: [], unplaced: [], validation: { ok: true, issues: [], clearances: [] }, unreachableOpeningIds: [] } as never,
  repairSkipped: false, relationLog: { dropped: [], trimmed: [] }, tvRetargeted: [], relations: { items: [] },
});
let todaySofa: PlacedItem;

/** A pool that records what the routes offer; `decide` returns what the test scripts (default: the legacy winner, unchanged). */
class RecordingPool {
  readonly added: PoolEntry[] = [];
  readonly lazy: { origin: string; rank: number; thunk: (ctx: LazySolveContext) => Promise<PoolEntry | undefined> }[] = [];
  decided = 0;
  constructor(readonly mode: 'shadow' | 'experimental', private readonly script?: (legacy: SolvedArrangement, pool: RecordingPool) => PoolDecision) {}
  add(e: PoolEntry) { this.added.push(e); }
  addLazy(origin: string, _route: string, rank: number, thunk: (ctx: LazySolveContext) => Promise<PoolEntry | undefined>) { this.lazy.push({ origin, rank, thunk }); }
  async decide(legacy: SolvedArrangement, legacyPre: readonly PreUnplaced[]): Promise<PoolDecision> {
    this.decided++;
    return this.script ? this.script(legacy, this) : { selected: legacy, pre: legacyPre, changed: false };
  }
}
type Out = SolvedArrangement & { seating: NonNullable<SolvedArrangement['seating']> };
const qualityWith = (pool?: RecordingPool) => {
  const quality = new QualityRun(arrangeIntentOf({ mode: 'PLACE_ONLY', allowMoveManual: true, working }, instances as never), room, products, undefined, 'off');
  if (pool) quality.pool = pool as unknown as CandidatePool;
  return quality;
};
const pipelineOf = () => new ProposalPipeline({} as never, { solveReserveMs: 0 } as never) as unknown as {
  arrangeAndSolveGroups: (...a: unknown[]) => Promise<Out>; arrangeAndSolve: (...a: unknown[]) => Promise<Out>;
};
const runner = { timeLeftMs: () => 60_000 };
const groups = async (pool?: RecordingPool, pre: PreUnplaced[] = []) => pipelineOf().arrangeAndSolveGroups(runner, input, instances, [], catalog, null, pre, qualityWith(pool));
const wrapper = async (pool?: RecordingPool, pre: PreUnplaced[] = []) => pipelineOf().arrangeAndSolve(runner, input, instances, [], catalog, null, pre, qualityWith(pool));

describe('AI-33 Phase 3 route wiring (stubbed planner and solver, recording pool)', () => {
  beforeEach(() => {
    vi.stubEnv('AI_SEATING_GROUPS', 'true');
    todaySofa = sofaAt(PI);
    (vi.spyOn(ProposalPipeline.prototype as never, 'screenFit' as never) as unknown as ReturnType<typeof vi.fn>).mockImplementation(((i: unknown, inst: unknown) => ({ input: i, instances: inst, removed: 0 })) as never);
    (vi.spyOn(ProposalPipeline.prototype as never, 'arrangeAndSolveCore' as never) as unknown as ReturnType<typeof vi.fn>).mockImplementation((async (...a: unknown[]) => {
      const opts = a[7] as { baseScene?: SceneDocument } | undefined;
      return solvedOf(opts?.baseScene?.items.find((i) => i.id === 'sofa') ?? todaySofa);
    }) as never);
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); state.plan = undefined; });

  it('single group, generated ranks: today and every solved rank are offered; experimental also registers every try as lazy', async () => {
    state.plan = plan({ gate: verdict(false, null), committed: [sofaAt(0.05)], alternatives: [{ rank: 2, items: [sofaAt(0.1)] }] });
    const shadow = new RecordingPool('shadow');
    await groups(shadow);
    expect(shadow.added.map((e) => e.origin)).toEqual(['single:today', 'single:gen:1']);
    expect(shadow.added[1]).toMatchObject({ route: 'single', rank: 1, legacyVerdict: 'committed', committedIds: ['sofa'] });
    expect(shadow.lazy).toEqual([]);
    const exp = new RecordingPool('experimental');
    await groups(exp);
    expect(exp.lazy.map((l) => l.origin)).toEqual(['single:gen:1', 'single:gen:2']);
    // The lazy thunk solves the rank exactly as commitCandidate would (same rest-solve), and its materialiser carries the route's record.
    const core = ProposalPipeline.prototype['arrangeAndSolveCore' as never] as unknown as ReturnType<typeof vi.fn>;
    // Review fix: experimental eager rest-solves capture their relations answer; shadow / off never pass a capture or a lazy option.
    const eagerOpts = core.mock.calls.map((c) => c[7] as Record<string, unknown> | undefined).filter((o) => o?.baseScene);
    expect(eagerOpts.some((o) => typeof o!.captureRelations === 'function')).toBe(true);
    expect(eagerOpts.every((o) => !('lazy' in o!))).toBe(true);
    core.mockClear();
    const note = vi.fn();
    const lazy2 = await exp.lazy[1]!.thunk({ note });
    expect(lazy2!.solved.result.scene.items.find((i) => i.id === 'sofa')).toEqual(sofaAt(0.1));
    // ...and a lazy solve runs the core with the no-paid-call option (repair disabled, relations replayed from the eager answers only).
    const lazyOpts = core.mock.calls[0]![7] as { lazy?: { replay: unknown[]; note: unknown }; captureRelations?: unknown };
    expect(lazyOpts.lazy).toBeDefined();
    expect(Array.isArray(lazyOpts.lazy!.replay)).toBe(true);
    expect(lazyOpts.captureRelations).toBeUndefined();
    const m = lazy2!.materialise!();
    expect(m.committedIds).toEqual(['sofa']);
    expect(m.seating).toMatchObject({ committedRank: 2 });
  });

  it('single group, ALREADY_GOOD early return: today is offered and the untried ranks are still registered lazily (experimental)', async () => {
    state.plan = plan({ gate: verdict(true, 'solver'), committed: [sofaAt(0.05)], alternatives: [{ rank: 2, items: [sofaAt(0.1)] }] });
    const exp = new RecordingPool('experimental');
    const out = await groups(exp);
    expect(out.seating.outcome).toBe('ALREADY_GOOD');
    expect(exp.added.map((e) => e.origin)).toEqual(['single:today']);
    expect(exp.lazy.map((l) => l.origin)).toEqual(['single:gen:1', 'single:gen:2']);
    const e = await exp.lazy[0]!.thunk({ note: vi.fn() });
    expect(e!.materialise!().seating).not.toHaveProperty('attempts'); // no attempts list exists after the early return
  });

  it('single group, kept input: the input rank is offered as single:input:0', async () => {
    state.plan = plan({ gate: verdict(true, 'input'), committed: [sofaAt(0.05)], inputGroup: [INPUT_SOFA] });
    const pool = new RecordingPool('shadow');
    const out = await groups(pool);
    expect(out.seating.notes).toContain('INPUT_KEPT');
    expect(pool.added.map((e) => e.origin)).toEqual(['single:today', 'single:input:0']);
  });

  it('bedroom gate: today and the kept-input rest-solve are offered (bedroom:today, bedroom:input)', async () => {
    state.plan = { record: { flag: true, requested: 'auto', intent: 'tv', outcome: 'NOT_APPLICABLE', reasons: ['NO_SEATING'], fallbackReason: 'NO_SEATING' },
      bedroom: { gate: () => verdict(true, 'input'), inputGroup: [INPUT_SOFA] } };
    const pool = new RecordingPool('shadow');
    await groups(pool);
    expect(pool.added.map((e) => e.origin)).toEqual(['bedroom:today', 'bedroom:input']);
  });

  it('a pool that keeps the legacy winner changes nothing: same result as no pool and as qualityOff()', async () => {
    for (const p of [
      plan({ gate: verdict(false, null), committed: [sofaAt(0.05)], alternatives: [{ rank: 2, items: [sofaAt(0.1)] }] }),
      plan({ gate: verdict(true, 'solver'), committed: [sofaAt(0.05)] }),
      plan({ gate: verdict(true, 'input'), committed: [sofaAt(0.05)], inputGroup: [INPUT_SOFA] }),
    ]) {
      state.plan = p;
      const preA: PreUnplaced[] = [], preB: PreUnplaced[] = [], preC: PreUnplaced[] = [];
      const none = await wrapper(undefined, preA);
      const shadow = new RecordingPool('shadow'), exp = new RecordingPool('experimental');
      const withShadow = await wrapper(shadow, preB);
      const withExp = await wrapper(exp, preC);
      expect(JSON.stringify(withShadow)).toBe(JSON.stringify(none));
      expect(JSON.stringify(withExp)).toBe(JSON.stringify(none));
      expect([preB, preC]).toEqual([preA, preA]);
      expect([shadow.decided, exp.decided]).toEqual([1, 1]);
    }
    expect(qualityOff().pool).toBeUndefined();
  });

  it('P3: shadow never assigns; experimental ships the changed winner, its own pre list and the GLOBAL_SCORE record', async () => {
    state.plan = plan({ gate: verdict(false, null), committed: [sofaAt(0.05)] });
    const winner = solvedOf(sofaAt(0.2));
    const winnerPre: PreUnplaced[] = [{ slotId: 's9', itemId: 'x', category: 'sehpa', reason: 'ROOM_FULL', issueCodes: [] }];
    const script = (): PoolDecision => ({ selected: winner, pre: winnerPre, changed: true,
      result: { winner: { origins: ['single:gen:7'], payload: { origin: 'single:gen:7' } } } as never, legacy: { id: 'c:0000beef', origin: 'single:gen:1' } });
    const before: PreUnplaced = { slotId: 's0', itemId: 'keep', category: 'perde', reason: 'WINDOW_FULL', issueCodes: [] };

    const preShadow: PreUnplaced[] = [before];
    const shadowOut = await wrapper(new RecordingPool('shadow', script), preShadow);
    expect(shadowOut.result.scene.items.find((i) => i.id === 'sofa')).toEqual(sofaAt(0.05));
    expect(preShadow).toEqual([before]);

    const preExp: PreUnplaced[] = [before];
    const expOut = await wrapper(new RecordingPool('experimental', script), preExp);
    expect(expOut.result.scene.items.find((i) => i.id === 'sofa')).toEqual(sofaAt(0.2));
    expect(preExp).toEqual([before, ...winnerPre]); // entries from before the route are kept; the route's tail is the winner's
    expect(expOut.seating.notes).toEqual(['GLOBAL_SCORE:single:gen:7']);
    expect(expOut.seating.globalScore).toEqual({ mode: 'experimental', winner: 'single:gen:7', legacy: 'single:gen:1', legacyId: 'c:0000beef' });
  });
});

/*
 * End to end: the real pipeline, real pool, real engine selector, on the exact-7 floor-passing good start (flags on = the pipeline keeps the
 * start; flags off = the greedy solve wrecks it and experimental keeps the baseline).
 */
const strip = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (k, v) => (k === 'layoutScore' || /(^ms$|Ms$|elapsed|startedAt|timesMs)/.test(k) ? undefined : v)));
const e2e = (flags: FlagState, observe = true) => runCase('score-floor', GOOD_START_FLOOR(), GOOD_AS_SENT, flags, { observe });
const decideCalls = async (flags: FlagState, observe = true): Promise<{ run: Run; calls: number }> => {
  const spy = vi.spyOn(CandidatePool.prototype, 'decide');
  try {
    const run = await e2e(flags, observe);
    return { run, calls: spy.mock.calls.length };
  } finally { spy.mockRestore(); }
};

describe('AI-33 Phase 3 end to end (P2, P12): construction, observer independence, shadow identity', () => {
  it('off never constructs a pool; shadow without an observer neither; shadow with one and experimental (either way) do', async () => {
    expect((await decideCalls('on')).calls).toBe(0);
    expect((await decideCalls('on-score-shadow', false)).calls).toBe(0);
    expect((await decideCalls('on-score-shadow')).calls).toBe(1);
    expect((await decideCalls('on-score-exp')).calls).toBe(1);
    expect((await decideCalls('on-score-exp', false)).calls).toBe(1);
  });

  it.each(['on', 'off'] as const)('shadow with an observer (%s): response and every non-trace event equal to the flag off', async (base) => {
    const off = await e2e(base), shadow = await e2e(`${base}-score-shadow`);
    expect(JSON.stringify(shadow.final)).toBe(JSON.stringify(off.final));
    expect(shadow.unplaced).toEqual(off.unplaced);
    expect(shadow.warnings).toEqual(off.warnings);
    expect(shadow.failure).toBe(off.failure);
    expect(strip(shadow.events)).toEqual(strip(off.events));
    expect(tracedScore(off)).toBeNull();
    expect(tracedScore(shadow)).toMatchObject({ v: 1, mode: 'shadow' });
  });

  it.each(['on', 'off'] as const)('experimental (%s) is observer-independent: the same scene, unplaced list and warnings with and without one', async (base) => {
    const seen = await e2e(`${base}-score-exp`), blind = await e2e(`${base}-score-exp`, false);
    expect(JSON.stringify(blind.final)).toBe(JSON.stringify(seen.final));
    expect(blind.unplaced).toEqual(seen.unplaced);
    expect(blind.warnings).toEqual(seen.warnings);
    expect(blind.events).toEqual([]);
    expect(tracedScore(seen)).toMatchObject({ v: 1, mode: 'experimental' });
  });
});
