import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { evaluateLayoutQuality, qualityGateMode, type ProductDims, type RuleMode } from '@keyif/scene-engine';
import { arrangeIntentOf } from './arrange-intent';
import { ProposalPipeline } from './pipeline';
import { QualityRun } from './quality-gate';
import type { GateVerdict, SeatingPlan } from './seating-group';

/*
 * AI-32 Phase 1 (design D2 sections 5-7): the functional quality gate at the single-group rearrange route and in the response. The planner and
 * the solver are stubbed (`planSeatingGroup`, the private `arrangeAndSolveCore` / `screenFit`) so each candidate's layout is chosen here; the
 * gate itself is the real engine evaluation of those layouts. Living fixture: TV unit + TV on the north wall, a sofa whose pose varies.
 */
const state = vi.hoisted(() => ({ plan: undefined as unknown, evaluations: 0 }));
vi.mock('./seating-group', async (importOriginal) => {
  const real = await importOriginal<typeof import('./seating-group')>();
  return { ...real, planSeatingGroup: () => state.plan };
});
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const real = await importOriginal<typeof import('@keyif/scene-engine')>();
  return { ...real, evaluateLayoutQuality: (...a: Parameters<typeof real.evaluateLayoutQuality>) => { state.evaluations++; return real.evaluateLayoutQuality(...a); } };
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
/** The sofa 3.35 m in front of the screen, turned `off` radians away from it. */
const sofaAt = (off: number, x = 3) => item('sofa', 'sofa', x, 4.4, PI + off);
const tvItems = [item('unit', 'unit', 3, 0.4, 0), item('tv', 'tv', 3, 0.4, 0, { anchor: 'SURFACE', parentItemId: 'unit', position: { x: 3, y: 0.5, z: 0.4 } })];
const INPUT_SOFA = sofaAt(PI / 2, 1.5); // the input: facing a side wall (a floor violation, exempt while it stays there)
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
/** Today's solver result puts the sofa at `todaySofa`; a rest-solve keeps the committed sofa (the base scene's). */
const solvedOf = (sofa: PlacedItem) => ({
  result: { status: 'COMPLETE', scene: { ...working, items: [sofa, ...tvItems] }, placed: [], unplaced: [], validation: { ok: true, issues: [], clearances: [] }, unreachableOpeningIds: [] },
  repairSkipped: false, relationLog: { dropped: [], trimmed: [] }, tvRetargeted: [], relations: { items: [] },
});
let todaySofa: PlacedItem;

type Out = { seating: Record<string, unknown> & { attempts?: { rank: number; reason?: string }[]; notes?: string[] }; result: { scene: SceneDocument }; committedIds?: string[] };
const run = async (mode: RuleMode) => {
  const quality = new QualityRun(arrangeIntentOf({ mode: 'PLACE_ONLY', allowMoveManual: true, working }, instances as never), room, products, undefined, mode);
  const pipeline = new ProposalPipeline({} as never) as unknown as { arrangeAndSolveGroups: (...a: unknown[]) => Promise<Out> };
  const out = await pipeline.arrangeAndSolveGroups({ timeLeftMs: () => 60_000 }, input, instances, [], catalog, null, [], quality);
  return { out, quality, sofa: out.result.scene.items.find((i) => i.id === 'sofa')! };
};

beforeEach(() => {
  vi.stubEnv('AI_SEATING_GROUPS', 'true');
  state.evaluations = 0;
  todaySofa = sofaAt(PI);
  (vi.spyOn(ProposalPipeline.prototype as never, 'screenFit' as never) as unknown as ReturnType<typeof vi.fn>).mockImplementation(((i: unknown, inst: unknown) => ({ input: i, instances: inst, removed: 0 })) as never);
  (vi.spyOn(ProposalPipeline.prototype as never, 'arrangeAndSolveCore' as never) as unknown as ReturnType<typeof vi.fn>).mockImplementation((async (...a: unknown[]) => {
    const opts = a[7] as { baseScene?: SceneDocument } | undefined;
    return solvedOf(opts?.baseScene?.items.find((i) => i.id === 'sofa') ?? todaySofa);
  }) as never);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('AI-32 quality gate: single-group rearrange route', () => {
  it('active: an ALREADY_GOOD today and a rank-1 candidate below the floor are skipped; rank 2 (passes) is committed', async () => {
    state.plan = plan({ gate: verdict(true, 'solver'), committed: [sofaAt(PI / 2)], alternatives: [{ rank: 2, items: [sofaAt(0.1)] }] });
    const { out, sofa, quality } = await run('active');
    expect(out.seating.committedRank).toBe(2);
    expect(out.seating.attempts).toEqual([{ rank: 0, reason: 'QUALITY_FLOOR' }, { rank: 1, reason: 'QUALITY_FLOOR' }, { rank: 2 }]);
    expect(sofa.rotationY).toBeCloseTo(PI + 0.1, 9);
    expect(quality.entries.map((e) => [e.rank, e.gate, e.action])).toEqual([[0, 'fail', 'rejected'], [1, 'fail', 'rejected'], [2, 'pass', undefined]]);
  });
  it('active: nothing passes and the input group exists: the input is kept (its own defect is exempt at its input pose)', async () => {
    state.plan = plan({ gate: verdict(false, null), committed: [sofaAt(PI / 2)], alternatives: [{ rank: 2, items: [sofaAt(-PI / 2)] }], inputGroup: [INPUT_SOFA] });
    const { out, sofa } = await run('active');
    expect(out.seating.committedRank).toBe(0);
    expect(out.seating.notes).toContain('INPUT_KEPT');
    expect(sofa).toEqual(INPUT_SOFA);
  });
  it('active: nothing passes and no input group: the least bad evaluated candidate ships (never a new one)', async () => {
    todaySofa = sofaAt(PI); // facing the back wall: 180 deg off
    state.plan = plan({ gate: verdict(false, null), committed: [sofaAt(PI / 2)], alternatives: [{ rank: 2, items: [sofaAt(PI / 4 + 0.1)] }] });
    const { out, sofa, quality } = await run('active');
    expect(out.seating.committedRank).toBe(2);
    expect(out.seating.notes).toContain('QUALITY_FLOOR_LEAST_BAD');
    expect(sofa.rotationY).toBeCloseTo(PI + PI / 4 + 0.1, 9);
    expect(quality.entries.at(-1)).toMatchObject({ rank: 2, action: 'least-bad' });
  });
  it('shadow: the same layouts change no decision (today ships as ALREADY_GOOD); the verdicts are only recorded', async () => {
    state.plan = plan({ gate: verdict(true, 'solver'), committed: [sofaAt(PI / 2)], alternatives: [{ rank: 2, items: [sofaAt(0.1)] }] });
    todaySofa = sofaAt(PI / 2);
    const { out, sofa, quality } = await run('shadow');
    expect(out.seating.outcome).toBe('ALREADY_GOOD');
    expect(sofa).toEqual(todaySofa);
    expect(quality.entries).toHaveLength(1);
    expect(quality.entries[0]).toMatchObject({ route: 'single', rank: 0, gate: 'fail' });
    expect(quality.entries[0]!.action).toBeUndefined();
    expect(quality.entries[0]!.floor).toContain('seating.focalFacing:sofa');
  });
  it('off: the gate never evaluates (zero cost) and the decision is unchanged', async () => {
    state.plan = plan({ gate: verdict(true, 'solver'), committed: [sofaAt(PI / 2)] });
    todaySofa = sofaAt(PI / 2);
    const { out, quality } = await run('off');
    expect(out.seating.outcome).toBe('ALREADY_GOOD');
    expect(quality.entries).toEqual([]);
    expect(state.evaluations).toBe(0);
  });
});

describe('D3 follow-up: a today result that loses an item is never ALREADY_GOOD', () => {
  it('single group: the gate keeps `input` with no input group and today lost the moved sofa: a generated candidate ships, not today', async () => {
    (vi.spyOn(ProposalPipeline.prototype as never, 'arrangeAndSolveCore' as never) as unknown as ReturnType<typeof vi.fn>).mockImplementation((async (...a: unknown[]) => {
      const base = (a[7] as { baseScene?: SceneDocument } | undefined)?.baseScene?.items.find((i) => i.id === 'sofa');
      if (base) return solvedOf(base);
      const lost = solvedOf(todaySofa);
      return { ...lost, result: { ...lost.result, status: 'PARTIAL', scene: { ...working, items: tvItems }, unplaced: [{ itemId: 'sofa', reason: 'NO_FIT', issueCodes: [] }] } };
    }) as never);
    const gate = vi.fn((_candidates: { label: string }[]) => verdict(true, 'input'));
    state.plan = { ...plan({ gate: verdict(true, 'input'), committed: [sofaAt(0)] }), gate };
    const { out, sofa } = await run('off');
    expect(gate.mock.calls[0]![0].map((c) => c.label)).toEqual(['input']);
    expect(out.seating.outcome).not.toBe('ALREADY_GOOD');
    expect(out.seating.committedRank).toBe(1);
    expect(sofa).toEqual(sofaAt(0));
  });
  it('single group: the same `input` verdict with a today that keeps every item still returns today as ALREADY_GOOD', async () => {
    state.plan = plan({ gate: verdict(true, 'input'), committed: [sofaAt(0)] });
    const { out, sofa } = await run('off');
    expect(out.seating.outcome).toBe('ALREADY_GOOD');
    expect(sofa).toEqual(todaySofa);
  });

  // FULL_ROOM: sofa + TV unit + TV are the virtual group; a lamp is an optional extra the ordinary solver places.
  const fullProducts = new Map<string, ProductDims>([...products, ['lamp', dims('lamp', 0.4, 0.4, 1.6, 'lambader')]]);
  const fullInstances = [
    { requestId: 'sofa', productId: 'sofa', category: 'kanepe' }, { requestId: 'unit', productId: 'unit', category: 'tv-unitesi' },
    { requestId: 'tv', productId: 'tv', category: 'televizyon', primaryAnchor: 'SURFACE' }, { requestId: 'lamp', productId: 'lamp', category: 'lambader' },
  ].map((i) => ({ variantId: null, assetVersion: 1, primaryAnchor: 'FLOOR', priority: 5, instance: 1, keep: false, ...i }));
  const fullRun = async (todayUnplaced: string) => {
    vi.stubEnv('AI_SEATING_GENERATOR', 'true');
    const lampItem = item('lamp', 'lamp', 5.5, 4.5);
    const all = [todaySofa, ...tvItems, lampItem];
    (vi.spyOn(ProposalPipeline.prototype as never, 'arrangeAndSolveCore' as never) as unknown as ReturnType<typeof vi.fn>).mockImplementation((async (...a: unknown[]) => {
      const base = (a[7] as { baseScene?: SceneDocument } | undefined)?.baseScene;
      const items = base ? [...base.items, lampItem] : all.filter((i) => i.id !== todayUnplaced);
      const solved = solvedOf(todaySofa);
      return { ...solved, result: { ...solved.result, status: base ? 'COMPLETE' : 'PARTIAL', scene: { ...working, items }, placed: items,
        unplaced: base ? [] : [{ itemId: todayUnplaced, reason: 'NO_FIT', issueCodes: [] }] } };
    }) as never);
    state.plan = plan({ gate: verdict(true, 'solver'), committed: [sofaAt(0), ...tvItems] });
    const fullInput = { room, working: { ...working, items: [] }, mode: 'FULL_ROOM' } as never;
    const quality = new QualityRun(arrangeIntentOf(fullInput, fullInstances as never), room, fullProducts, undefined, 'off');
    const pipeline = new ProposalPipeline({} as never) as unknown as { arrangeAndSolveGroups: (...a: unknown[]) => Promise<Out> };
    return pipeline.arrangeAndSolveGroups({ timeLeftMs: () => 60_000 }, fullInput, fullInstances, [], { dims: fullProducts, fixtures: new Map() }, null, [], quality);
  };
  it('FULL_ROOM: an optional item that fits nowhere does not stop a good today from being ALREADY_GOOD', async () => {
    const out = await fullRun('lamp');
    expect(out.seating.outcome).toBe('ALREADY_GOOD');
    expect(out.result.scene.items.map((i) => i.id)).not.toContain('lamp');
  });
  it('FULL_ROOM: a today that left a seating-group item (the sofa) unplaced is not ALREADY_GOOD; the generated group ships', async () => {
    const out = await fullRun('sofa');
    expect(out.seating.outcome).toBe('COMMITTED');
    expect(out.result.scene.items.map((i) => i.id)).toContain('sofa');
  });
});

describe('AI-32 quality gate: mode flag and response warning', () => {
  it('qualityGateMode: off unless AI_DESIGN_RULES is set; shadow by default; active only through the quality.floor override', () => {
    expect(qualityGateMode({})).toBe('off');
    expect(qualityGateMode({ AI_DESIGN_RULES: 'off', AI_DESIGN_RULES_OVERRIDES: 'quality.floor:active' })).toBe('off');
    expect(qualityGateMode({ AI_DESIGN_RULES: 'shadow' })).toBe('shadow');
    expect(qualityGateMode({ AI_DESIGN_RULES: 'active' })).toBe('shadow');
    expect(qualityGateMode({ AI_DESIGN_RULES: 'active', AI_DESIGN_RULES_OVERRIDES: 'seating.allSeatsView:shadow,quality.floor:active' })).toBe('active');
    expect(qualityGateMode({ AI_DESIGN_RULES: 'shadow', AI_DESIGN_RULES_OVERRIDES: 'quality.floor:active' })).toBe('active');
  });
  const respond = (qualityFloor?: ReturnType<typeof evaluateLayoutQuality>) => (new ProposalPipeline({} as never) as unknown as { respond: (s: unknown) => { warnings: { code: string; itemIds: string[] }[] } }).respond({
    input: { pinned: [], mode: 'PLACE_ONLY', designId: 'd', baseVersion: 1, priceBand: null }, brief: null, scene: working, picks: [], finalPicks: [], rationale: new Map(), dropped: new Map(),
    plan: { slots: [] }, downgrades: [], placedIds: [], placedBySlot: new Map(), result: null, instanceOf: new Map(), preSolveUnplaced: [], repairSkipped: false,
    relationLog: { dropped: [], trimmed: [] }, evaluated: { validation: { ok: true, issues: [], clearances: [] }, cost: { unpriced: [] } }, addedTotal: 0, openingResizes: [], overCapacity: false, tvRetargeted: [],
    ...(qualityFloor ? { qualityFloor } : {}),
  }).warnings;
  it('LAYOUT_QUALITY_FLOOR: only for an enforced report with an unresolved floor violation, naming its items', () => {
    const bad = evaluateLayoutQuality({ ...working, items: [sofaAt(PI / 2), ...tvItems] }, { room, products, mode: 'full', geometric: false });
    const good = evaluateLayoutQuality({ ...working, items: [sofaAt(0), ...tvItems] }, { room, products, mode: 'full', geometric: false });
    expect(respond(bad)).toEqual([{ code: 'LAYOUT_QUALITY_FLOOR', itemIds: ['sofa', 'unit'] }]);
    expect(respond(good)).toEqual([]);
    expect(respond()).toEqual([]);
  });
});
