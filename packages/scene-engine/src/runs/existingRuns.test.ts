/**
 * CV3-05a §5.2 (05a1b) — the planner helpers for stored runs: `planRunFill` (`fillRun`, `setCorner`'s freed spans) and
 * `planWallRunsFor` (`addWallRun`). K2 (§4.5): an L in a 3.00 × 2.40 room, Q = w0 (vertex 0 at its start), P = w3.
 */
import { describe, expect, it } from 'vitest';
import type { SceneDocument } from '@keyif/scene-schema';
import { alongInterval } from './frame';
import { layoutRuns } from './layout';
import { planRunFill, planWallRunsFor, sceneWithPlan, type KitchenPlan } from './plan';
import { LINE_ID, ok, plan, request, sceneFor } from './plan.testkit';
import { CATALOG, lineDims } from './parts.testkit';
import { rectRoom } from './runs.testkit';
import { validateScene } from '../validation';

const room = rectRoom(3, 2.4, { ceilingHeight: 2.6 });
const w = (id: string) => ({ wallId: id });
const opts = { lineId: LINE_ID, dims: lineDims };

function k2(): { p: KitchenPlan; scene: SceneDocument } {
  const p = ok(plan(room, request({ picks: [w('w3'), w('w0')] })));
  return { p, scene: sceneWithPlan(room, sceneFor(room), p.runs, p.members, CATALOG, lineDims) };
}
const runOf = (scene: SceneDocument, wallId: string, kind: 'BASE' | 'WALL') =>
  scene.kitchenRuns!.find((r) => r.kind === kind && 'wallId' in r.wall && r.wall.wallId === wallId)!;
/** Members of `runId` as `width@[u0, u1]` (cm widths, wall metres). */
function along(scene: SceneDocument, runId: string): string[] {
  const l = layoutRuns(room, scene, lineDims, CATALOG).runs.get(runId)!;
  return l.members.map((m) => {
    const [a, b] = alongInterval(l.frame!, m.t0, m.t1);
    return `${Math.round(m.width * 1000) / 10}@[${Math.round(a * 1000) / 1000}, ${Math.round(b * 1000) / 1000}]`;
  }).sort((x, y) => Number(x.split('[')[1]!.split(',')[0]) - Number(y.split('[')[1]!.split(',')[0]));
}
const withMembers = (scene: SceneDocument, members: { id: string; runId: string; productId: string; runOffset: number; config: never }[]) =>
  sceneWithPlan(room, scene, [], members as never, CATALOG, lineDims);
const issuesOf = (scene: SceneDocument) => validateScene(room, scene, lineDims, { skipWalkway: true, templates: CATALOG }).issues.map((i) => `${i.code}:${i.severity}`);

describe('planRunFill', () => {
  it('fills a gap between members with the planner’s fill (a 60 where the drawer was); members stay', () => {
    const { scene } = k2();
    const p = runOf(scene, 'w3', 'BASE');
    const drawer = layoutRuns(room, scene, lineDims, CATALOG).runs.get(p.id)!.members.find((m) => m.moduleType === 'BASE_DRAWER')!;
    const gap = { ...scene, items: scene.items.filter((i) => i.id !== drawer.item.id) };
    const fill = planRunFill(room, gap, CATALOG, p.id, opts);
    if ('refused' in fill) throw new Error(fill.refused);
    expect(fill.members.map((m) => [m.role, m.config.width, m.runOffset])).toEqual([['baseFill', 0.6, 1.3]]);
    const filled = withMembers({ ...gap, kitchenRuns: gap.kitchenRuns }, fill.members as never);
    expect(along(filled, p.id)).toEqual(['5@[0, 0.05]', '45@[0.05, 0.5]', '60@[0.5, 1.1]', '40@[1.1, 1.5]']);
    expect(issuesOf(filled)).toEqual([]);
  });

  it('a run end without a corner never grows (a solo fridge gap may lie beyond); `spans` restricts the fill', () => {
    const { scene } = k2();
    const q = runOf(scene, 'w0', 'BASE');
    const none = planRunFill(room, scene, CATALOG, q.id, opts);
    expect(none).toEqual({ members: [], free: [] });
    // P after L → NONE (its reserve 0.90 → 0.60): the corner side may fill up to the new limit, only inside `spans`.
    const p = runOf(scene, 'w3', 'BASE');
    const qMembers = layoutRuns(room, scene, lineDims, CATALOG).runs.get(q.id)!.members;
    const plain = {
      ...scene,
      items: scene.items
        .filter((i) => i.id !== qMembers.find((m) => m.moduleType === 'BASE_CORNER_L')!.item.id)
        .map((i) => (i.runId === q.id ? { ...i, runOffset: i.runOffset! - 0.9 } : i)),
    };
    const outside = planRunFill(room, plain, CATALOG, p.id, { ...opts, spans: [{ t0: 2.5, t1: 2.6 }] });
    expect(outside).toEqual({ members: [], free: [] });
    const freed = planRunFill(room, plain, CATALOG, p.id, { ...opts, spans: [{ t0: 0.6, t1: 0.9 }] });
    if ('refused' in freed) throw new Error(freed.refused);
    expect(freed.members.map((m) => [m.config.width, m.runOffset])).toEqual([[0.3, 0.6]]);
  });

  it('refuses a detached run and a line without the fill roles', () => {
    const { scene } = k2();
    const q = runOf(scene, 'w0', 'BASE');
    const detached = { ...scene, kitchenRuns: scene.kitchenRuns!.map((r) => (r.id === q.id ? { ...r, wall: { wallId: 'gone' } } : r)) };
    expect(planRunFill(room, detached, CATALOG, q.id, opts)).toEqual({ refused: 'detached' });
    expect(planRunFill(room, scene, CATALOG, q.id, { ...opts, lineId: 'other' })).toEqual({ refused: 'unavailable' });
  });
});

describe('planWallRunsFor', () => {
  it('reproduces the planner’s K2 wall units from the stored base runs (chain, corner, heights, P7)', () => {
    const { p, scene } = k2();
    const wallRunIds = new Set(p.runs.filter((r) => r.kind === 'WALL').map((r) => r.id));
    const base = { ...scene, items: scene.items.filter((i) => !wallRunIds.has(i.runId ?? '')), kitchenRuns: scene.kitchenRuns!.filter((r) => !wallRunIds.has(r.id)) };
    const out = planWallRunsFor(room, base, CATALOG, runOf(base, 'w0', 'BASE').id, {}, opts);
    if ('refused' in out) throw new Error(out.refused);
    expect(out.runs.map((r) => [r.kind, (r.wall as { wallId: string }).wallId, r.fixedEnd, r.inset])).toEqual([
      ['WALL', 'w3', 'END', 0], ['WALL', 'w0', 'START', 0],
    ]);
    const next = sceneWithPlan(room, base, out.runs, out.members, CATALOG, lineDims);
    expect(along(next, runOf(next, 'w0', 'WALL').id)).toEqual(along(scene, runOf(scene, 'w0', 'WALL').id));
    expect(along(next, runOf(next, 'w3', 'WALL').id)).toEqual(along(scene, runOf(scene, 'w3', 'WALL').id));
    expect(runOf(next, 'w0', 'WALL').corners).toEqual({ start: runOf(next, 'w3', 'WALL').id });
    expect(issuesOf(next)).toEqual([]);
    expect(out.warnings).toEqual([]);
  });

  it('hasRun when wall units stand over the base run; detached and wall-too-low refusals; the limits', () => {
    const { p, scene } = k2();
    expect(planWallRunsFor(room, scene, CATALOG, runOf(scene, 'w0', 'BASE').id, {}, opts)).toEqual({ refused: 'hasRun' });
    const wallRunIds = new Set(p.runs.filter((r) => r.kind === 'WALL').map((r) => r.id));
    const base = { ...scene, items: scene.items.filter((i) => !wallRunIds.has(i.runId ?? '')), kitchenRuns: scene.kitchenRuns!.filter((r) => !wallRunIds.has(r.id)) };
    const low = rectRoom(3, 2.4, { ceilingHeight: 1.8 });
    expect(planWallRunsFor(low, base, CATALOG, runOf(base, 'w0', 'BASE').id, {}, opts)).toEqual({ refused: 'wallTooLow' });
    expect(planWallRunsFor(room, base, CATALOG, 'nope', {}, opts)).toEqual({ refused: 'detached' });
    expect(planWallRunsFor(room, base, CATALOG, runOf(base, 'w0', 'BASE').id, {}, { ...opts, maxRuns: 3 })).toEqual({ refused: 'limit.runs' });
  });
});

describe('cornerChangePlan obstacles (05a1b review mn5/n5)', () => {
  it('refuses `obstacle` when the ripple would push a module into a hard span; without obstacles the plan is as before', async () => {
    const { cornerChangePlan } = await import('./cornerChange');
    const { runObstacles } = await import('./obstacles');
    const { scene } = k2();
    // A low window (sill 0.50) just past Q's end panel (u 2.20–2.218): the blind corner shifts Q by 0.155.
    const windowed = rectRoom(3, 2.4, { ceilingHeight: 2.6, openings: [{ id: 'low', wallIndex: 0, type: 'WINDOW', offset: 2.25, width: 0.5, sillHeight: 0.5, height: 1, swing: 'NONE' }] });
    const layout = layoutRuns(windowed, scene, lineDims, CATALOG);
    const choice = { type: 'BLIND' as const, owner: 'Q' as const };
    expect(cornerChangePlan(layout, 0, 'BASE', choice)).toMatchObject({ ok: true });
    const obstacles = new Map([...layout.runs.keys()].map((id) => [id, runObstacles(layout, id, scene, lineDims, { room: windowed })] as const));
    expect(cornerChangePlan(layout, 0, 'BASE', choice, { obstacles })).toEqual({ ok: false, reason: 'obstacle' });
    expect(cornerChangePlan(layoutRuns(room, scene, lineDims, CATALOG), 0, 'BASE', choice, { obstacles: new Map() })).toMatchObject({ ok: true });
  });
});

describe('planKitchen beside an existing run (05a2)', () => {
  it('a second straight kitchen on the next wall stops a plain-corner reserve short: no collision, no BLOCK', () => {
    const first = ok(plan(room, request({ picks: [w('w0')], fridge: { kind: 'NONE' } })));
    const scene = sceneWithPlan(room, sceneFor(room), first.runs, first.members, CATALOG, lineDims);
    const second = ok(plan(room, request({ picks: [w('w3')], fridge: { kind: 'NONE' } }), scene));
    const next = sceneWithPlan(room, scene, second.runs, second.members, CATALOG, lineDims);
    expect(issuesOf(next).filter((i) => i.endsWith(':BLOCK'))).toEqual([]);
    // w3 runs from (0, 2.4) to the vertex at (0, 0): its base modules end at least 0.62 m from it.
    const base = runOf(next, 'w3', 'BASE');
    const ends = along(next, base.id).map((x) => Number(x.split(', ')[1]!.replace(']', '')));
    expect(Math.max(...ends)).toBeLessThanOrEqual(2.4 - 0.62 + 1e-9);
  });

  it('the lo end (a second kitchen on w1 after w0) and the wall units keep the reserve too', () => {
    const first = ok(plan(room, request({ picks: [w('w0')], fridge: { kind: 'NONE' } })));
    const scene = sceneWithPlan(room, sceneFor(room), first.runs, first.members, CATALOG, lineDims);
    const second = ok(plan(room, request({ picks: [w('w1')], fridge: { kind: 'NONE' } }), scene));
    const next = sceneWithPlan(room, scene, second.runs, second.members, CATALOG, lineDims);
    expect(issuesOf(next).filter((i) => i.endsWith(':BLOCK'))).toEqual([]);
    // w1 starts at vertex 1 (3, 0): its base modules start at least 0.62 m along it, its wall units 0.35 m.
    const starts = (kind: 'BASE' | 'WALL') => Math.min(...along(next, runOf(next, 'w1', kind).id).map((x) => Number(x.split('[')[1]!.split(',')[0])));
    expect(starts('BASE')).toBeGreaterThanOrEqual(0.62 - 1e-9);
    expect(starts('WALL')).toBeGreaterThanOrEqual(0.35 - 1e-9);
  });

  it('no reserve when the neighbour run stops short of the vertex', () => {
    // A first kitchen on w0 that ends 1.0 m before vertex 1 (a door there).
    const doorRoom = rectRoom(3, 2.4, { ceilingHeight: 2.6, openings: [{ id: 'd', wallIndex: 0, type: 'DOOR', offset: 2.1, width: 0.8, sillHeight: 0, height: 2, swing: 'NONE' }] });
    const first = ok(plan(doorRoom, request({ picks: [w('w0')], fridge: { kind: 'NONE' }, wallUnits: false })));
    const scene = sceneWithPlan(doorRoom, sceneFor(doorRoom), first.runs, first.members, CATALOG, lineDims);
    const alone = ok(plan(doorRoom, request({ picks: [w('w1')], fridge: { kind: 'NONE' }, wallUnits: false })));
    const beside = ok(plan(doorRoom, request({ picks: [w('w1')], fridge: { kind: 'NONE' }, wallUnits: false }), scene));
    const offsets = (p: typeof alone) => p.members.map((m) => [m.role, m.config.width, m.runOffset]).sort();
    expect(offsets(beside)).toEqual(offsets(alone));
  });
});

