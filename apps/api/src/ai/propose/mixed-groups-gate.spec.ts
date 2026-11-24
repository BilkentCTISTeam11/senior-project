import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlacedItem } from '@keyif/scene-schema';
import { ProposalPipeline } from './pipeline';
import type { GateVerdict, SeatingPlan } from './seating-group';

/*
 * AI-31 T7: the branches of `mixedGroupsGate` that a bench scene does not reach. The planner and the solver are stubbed (the pipeline's
 * private `arrangeAndSolveCore` and `planSeatingGroup`), so these tests pin the DECISIONS: which group is kept, left to the solver,
 * generated or dropped, and what the record says. Geometry is real (footprints and the overlap test).
 */
const state = vi.hoisted(() => ({ plans: {} as Record<'dining' | 'seating', unknown> }));
vi.mock('./seating-group', async (importOriginal) => {
  const real = await importOriginal<typeof import('./seating-group')>();
  return { ...real, planSeatingGroup: (args: { requests: { productId: string }[] }) => (args.requests.some((r) => ['table', 'chair'].includes(r.productId)) ? state.plans.dining : state.plans.seating) };
});

const item = (id: string, productId: string, x: number, z: number, extra: Partial<PlacedItem> = {}): PlacedItem =>
  ({ id, productId, variantId: null, assetVersion: 1, anchor: 'FLOOR', origin: 'MANUAL', position: { x, y: 0, z }, rotationY: 0, ...extra }) as PlacedItem;
const dims = (categorySlug: string, width: number, depth: number) => ({ productId: categorySlug, categorySlug, width, depth, height: 0.8, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'] });
const catalog = { dims: new Map([['table', dims('yemek-masasi', 1.6, 0.9)], ['chair', dims('sandalye', 0.45, 0.45)], ['sofa', dims('kanepe', 2, 0.9)], ['rug', dims('hali', 2.4, 1.6)]]), fixtures: new Map() };

const table = item('table', 'table', 1.5, 1.5), sofa = item('sofa', 'sofa', 1.5, 5), rug = item('rug', 'rug', 1.5, 5.4);
const working = { items: [table, sofa, rug] };
const input = { room: { floorPolygon: [[0, 0], [3, 0], [3, 7], [0, 7]] }, working, mode: 'PLACE_ONLY', allowMoveManual: true } as never;
const instances = ['table', 'sofa', 'rug'].map((id) => ({ requestId: id, moved: working.items.find((i) => i.id === id) })) as never;
const requests = [{ itemId: 'table', productId: 'table' }, { itemId: 'sofa', productId: 'sofa' }, { itemId: 'rug', productId: 'rug' }] as never;
const record = { flag: true, requested: 'auto', intent: 'tv', outcome: 'FALLBACK', reasons: ['MIXED_GROUPS'], fallbackReason: 'MIXED_GROUPS' } as never;

const verdict = (good: boolean, label: string | null): GateVerdict => ({ good, label, evaluations: [] });
/** A sub-plan whose gate answers `answers` in order (the third and later calls repeat the last one). */
function plan(group: 'dining' | 'seating', over: { gate: GateVerdict[]; committed?: PlacedItem[]; inputGroup?: PlacedItem[]; alternatives?: { rank: number; items: PlacedItem[] }[]; notes?: string[] }): SeatingPlan {
  const answers = [...over.gate];
  return {
    record: { flag: true, requested: 'auto', intent: 'tv', outcome: 'COMMITTED', reasons: [], candidates: [{ score: 1, moved: false, metrics: {} }] as never, ...(over.notes ? { notes: over.notes } : {}) },
    committed: over.committed ?? over.inputGroup, inputGroup: over.inputGroup, ...(over.alternatives ? { alternatives: over.alternatives } : {}),
    gate: () => (answers.length > 1 ? answers.shift()! : answers[0]!),
  } as SeatingPlan;
}
const solved = (status = 'COMPLETE', unplaced: { itemId: string }[] = []) => ({ result: { status, scene: { items: working.items }, placed: [], unplaced }, seating: undefined }) as never;

let core: ReturnType<typeof vi.fn>;
const run = async () => {
  const pre: never[] = [];
  const out = await (new ProposalPipeline({} as never) as unknown as { mixedGroupsGate: (...a: unknown[]) => Promise<{ seating: Record<string, unknown> & { groups: Record<string, { outcome: string }> }; committedIds?: string[] }> })
    .mixedGroupsGate({}, input, instances, [], catalog, null, pre, {}, requests, record);
  return { out, pre };
};
beforeEach(() => { core = vi.spyOn(ProposalPipeline.prototype as never, 'arrangeAndSolveCore' as never) as never; });
afterEach(() => { vi.restoreAllMocks(); });

describe('AI-31 T7 mixedGroupsGate: the non-kept branches', () => {
  it('(a) every keeper is the solver: today is returned as ALREADY_GOOD, no second solve', async () => {
    state.plans.dining = plan('dining', { gate: [verdict(true, 'solver')], inputGroup: [table] });
    state.plans.seating = plan('seating', { gate: [verdict(true, 'solver')], inputGroup: [sofa, rug] });
    core.mockImplementation(async (...a: unknown[]) => { (a[6] as unknown[]).push({ itemId: 'x' }); return solved(); });
    const { out, pre } = await run();
    expect(core).toHaveBeenCalledTimes(1);
    expect(out.seating).toMatchObject({ outcome: 'ALREADY_GOOD', fallbackReason: 'ALREADY_GOOD', group: 'mixed' });
    expect(out.seating.groups).toMatchObject({ dining: { outcome: 'SOLVER_LEFT' }, seating: { outcome: 'SOLVER_LEFT' } });
    expect(pre).toEqual([{ itemId: 'x' }]);
    expect(out.committedIds).toBeUndefined();
  });

  it('(b) a solver-left group that no longer qualifies on the rest-solve result falls back, with the reason', async () => {
    state.plans.dining = plan('dining', { gate: [verdict(true, 'input')], inputGroup: [table] });
    // approved on today's layout, rejected on the rest-solve layout
    state.plans.seating = plan('seating', { gate: [verdict(true, 'solver'), verdict(false, null)], inputGroup: [sofa, rug] });
    core.mockImplementation(async () => solved());
    const { out } = await run();
    expect(core).toHaveBeenCalledTimes(3); // today, rest-solve, ghost fix
    expect(core.mock.calls[2]![7]).toEqual({ ghostFixOnly: true });
    expect(out.seating).toMatchObject({ outcome: 'FALLBACK', fallbackReason: 'SOLVER_GROUP_REGATE', reasons: ['SOLVER_GROUP_REGATE'], attempts: [{ rank: 0, reason: 'SOLVER_GROUP_REGATE' }] });
    expect(out.seating.groups).toMatchObject({ dining: { outcome: 'FALLBACK' }, seating: { outcome: 'FALLBACK' } });
  });

  it('(b2) a solver-left group that still qualifies ships with the rest-solve: COMMITTED, SOLVER_LEFT', async () => {
    state.plans.dining = plan('dining', { gate: [verdict(true, 'input')], inputGroup: [table], notes: ['TABLE_AGAINST_WALL'] });
    state.plans.seating = plan('seating', { gate: [verdict(true, 'solver')], inputGroup: [sofa, rug] });
    core.mockImplementation(async () => solved());
    const { out } = await run();
    expect(out.seating).toMatchObject({ outcome: 'COMMITTED', group: 'mixed', committedRank: 0, reasons: [] });
    expect(out.seating.notes).toEqual(['INPUT_KEPT:dining', 'TABLE_AGAINST_WALL']);
    expect(out.seating.groups).toMatchObject({ dining: { outcome: 'INPUT_KEPT' }, seating: { outcome: 'SOLVER_LEFT' } });
    expect(out.committedIds).toEqual(['table']);
  });

  it('(c) two generated groups that overlap move to the next attempt', async () => {
    const onSofa = item('table', 'table', 1.5, 4.6), clear = item('table', 'table', 1.5, 1.5);
    const seatingCandidate = [item('sofa', 'sofa', 1.5, 5), item('rug', 'rug', 1.5, 5.4)];
    state.plans.dining = plan('dining', { gate: [verdict(false, null)], committed: [onSofa], alternatives: [{ rank: 2, items: [clear] }] });
    state.plans.seating = plan('seating', { gate: [verdict(false, null)], committed: seatingCandidate });
    core.mockImplementation(async () => solved());
    const { out } = await run();
    expect(core).toHaveBeenCalledTimes(2); // today, then ONE rest-solve (the first attempt never reached the solver)
    expect(out.seating).toMatchObject({ outcome: 'COMMITTED', committedRank: 2, attempts: [{ rank: 1, reason: 'GROUP_OVERLAP' }, { rank: 2 }] });
    expect(out.seating.notes).toEqual(['COMMITTED:dining:rank2', 'COMMITTED:seating:rank1']);
    expect(out.seating.groups).toMatchObject({ dining: { outcome: 'GENERATED', rank: 2 }, seating: { outcome: 'GENERATED', rank: 1 } });
  });

  it('(c2) a seating rug under the dining table counts as an overlap even when no solid item touches', async () => {
    const sofaAt = item('sofa', 'sofa', 1.5, 5.2), rugAt = item('rug', 'rug', 1.5, 4.9); // rug z 4.1..5.7, sofa z 4.75..5.65
    const onRug = item('table', 'table', 1.5, 3.6); // table z 3.15..4.05 (+5 cm = 4.10): touches the rug only
    state.plans.dining = plan('dining', { gate: [verdict(false, null)], committed: [onRug], alternatives: [{ rank: 2, items: [item('table', 'table', 1.5, 1.5)] }] });
    state.plans.seating = plan('seating', { gate: [verdict(false, null)], committed: [sofaAt, rugAt] });
    core.mockImplementation(async () => solved());
    const { out } = await run();
    expect(out.seating.attempts).toEqual([{ rank: 1, reason: 'GROUP_OVERLAP' }, { rank: 2 }]);
  });

  it('(d) every attempt lost: FALLBACK whose fallbackReason is the last REST_* reason (not MIXED_GROUPS)', async () => {
    state.plans.dining = plan('dining', { gate: [verdict(true, 'input')], inputGroup: [table] });
    state.plans.seating = plan('seating', { gate: [verdict(false, null)], committed: [sofa, rug] });
    core.mockImplementation(async (...a: unknown[]) => ((a[7] as { ghostFixOnly?: boolean } | undefined)?.ghostFixOnly || (a[3] as unknown[]).length === 0 ? solved() : solved('COMPLETE', [{ itemId: 'sofa' }])));
    const { out } = await run();
    expect(out.seating).toMatchObject({ outcome: 'FALLBACK', fallbackReason: 'REST_ITEM_UNPLACED', reasons: ['REST_ITEM_UNPLACED'], attempts: [{ rank: 1, reason: 'REST_ITEM_UNPLACED' }] });
    expect(out.seating.groups).toMatchObject({ dining: { outcome: 'FALLBACK' }, seating: { outcome: 'FALLBACK' } });
    expect(core.mock.calls.at(-1)![7]).toEqual({ ghostFixOnly: true });
  });
});
