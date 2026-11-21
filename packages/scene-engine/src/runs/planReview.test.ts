/** CV3-05a1a review fixes: R2, MJ1–MJ3, mn2/mn3, P4, note 20 and `cornerChangePlan` (n3). */
import { describe, expect, it } from 'vitest';
import type { PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { validateScene } from '../validation';
import { cornerChangePlan, type CornerChange } from './cornerChange';
import { wallEndClearance, type CornerChoice } from './corners';
import { applyRunPoses, deriveRuns } from './layout';
import { runParts } from './parts';
import { CATALOG, lineDims, lineMember } from './parts.testkit';
import { door, issuesOf, ok, onWall, plan, request, sceneFor, window } from './plan.testkit';
import { sceneWithPlan, type KitchenPlan } from './plan';
import { cornerRoom, rectRoom, run, sceneOf } from './runs.testkit';

const w = (id: string) => ({ wallId: id });
const blocks = (room: RoomDocument, p: KitchenPlan, scene = sceneFor(room)) =>
  issuesOf(room, p, scene).filter((i) => i.severity === 'BLOCK').map((i) => `${i.code}:${i.itemIds.join(',')}`);
const spans = (room: RoomDocument, p: KitchenPlan, wallId: string) =>
  onWall(room, p, wallId, 'BASE').map((t) => /\[([\d.]+), ([\d.]+)\]/.exec(t)!.slice(1).map(Number) as [number, number]);

describe('R2 — near-90° wall ends stay closed', () => {
  it.each([89, 87])('%s°: the forced filler stands at the clearance and the parts see a closed end', (deg) => {
    const room = { ...cornerRoom(deg), ceilingHeight: 2.6 };
    const p = ok(plan(room, request({ picks: [w('w1')], fridge: { kind: 'NONE' } })));
    const clearance = wallEndClearance(room.floorPolygon, 1, 'start', 0.6);
    expect(clearance).toBeGreaterThan(0.005);
    const first = onWall(room, p, 'w1', 'BASE')[0]!;
    expect(first).toMatch(/^F\d+ \[/);
    expect(Number(/\[([\d.]+),/.exec(first)![1])).toBeCloseTo(Math.ceil(clearance * 1000) / 1000, 3);
    const scene = sceneWithPlan(room, sceneFor(room), p.runs, p.members, CATALOG, lineDims);
    const { layout } = deriveRuns(room, scene, lineDims, CATALOG);
    const base = p.runs.find((r) => r.kind === 'BASE')!;
    const ends = runParts(room, scene, layout, CATALOG, lineDims).runs.get(base.id)!.openEnds;
    expect(ends.filter((e) => e.u < 0.2)).toEqual([]);
    expect(blocks(room, p)).toEqual([]);
  });
});

describe('MJ1/MJ2 — floor steps and structures', () => {
  it('MJ1: no module straddles a raised-area edge (no STEP_STRADDLE)', () => {
    const room = rectRoom(4, 2.7, { ceilingHeight: 2.6, raisedAreas: [{ id: 'ra', x: 2, z: 0, width: 1, depth: 0.8, elevation: 0.15 }] });
    const p = ok(plan(room, request({ picks: [w('w3'), w('w0')], fridge: { kind: 'NONE' } })));
    for (const [a, b] of spans(room, p, 'w0')) for (const edge of [2, 3]) expect(a < edge - 1e-6 && b > edge + 1e-6, `${a}-${b}`).toBe(false);
    expect(blocks(room, p)).toEqual([]);
  });

  it('MJ2: a column against the wall splits the run (no STRUCTURE_COLLISION), base and wall units', () => {
    const room = rectRoom(4.2, 3, { ceilingHeight: 2.6, structures: [{ id: 'c', kind: 'COLUMN', shape: 'RECT', x: 2.0, z: 0.15, width: 0.3, depth: 0.3, rotationY: 0 }] });
    const p = ok(plan(room, request({ picks: [w('w0')], fridge: { kind: 'NONE' }, doorSegments: ['w:w0@0'] })));
    for (const kind of ['BASE', 'WALL'] as const)
      for (const t of onWall(room, p, 'w0', kind)) {
        const [a, b] = /\[([\d.]+), ([\d.]+)\]/.exec(t)!.slice(1).map(Number) as [number, number];
        expect(Math.min(b, 2.15) - Math.max(a, 1.85) > 1e-6, t).toBe(false);
      }
    expect(blocks(room, p)).toEqual([]);
  });
});

describe('MJ3 — partition faces', () => {
  const room = rectRoom(4, 4, { ceilingHeight: 2.6, structures: [{ id: 's', kind: 'WALL', shape: 'RECT', x: 2, z: 2, width: 2.4, depth: 0.1, rotationY: 0 }] });
  it.each(['A', 'B'] as const)('face %s: members face the run, both free ends get panels, no BLOCK without a memory', (side) => {
    const p = ok(plan(room, request({ picks: [{ structureId: 's', side }], fridge: { kind: 'NONE' } })));
    expect(p.runs.length).toBeGreaterThan(0);
    expect(p.members.filter((m) => m.role === 'endPanel')).toHaveLength(2);
    const scene = sceneWithPlan(room, sceneFor(room), p.runs, p.members, CATALOG, lineDims);
    expect([...deriveRuns(room, scene, lineDims, CATALOG).layout.runs.values()].every((l) => l.frame && !l.detach)).toBe(true);
    expect(blocks(room, p)).toEqual([]);
  });
});

describe('mn2/mn3 and P4', () => {
  it('mn2: a wall nothing fits on is refused; "Boş başla" tries every interval', () => {
    expect(plan(rectRoom(1.2, 3, { openings: [door('d', 0, 0.2)] }), request({ picks: [w('w0')], fridge: { kind: 'NONE' }, wallUnits: false }))).toMatchObject({ refused: 'nothing' });
    const room = rectRoom(3.6, 3, { ceilingHeight: 2.6, openings: [window('lo', 0, 0.3, 0.8, 0.5)] });
    const p = ok(plan(room, request({ picks: [w('w0')], fridge: { kind: 'NONE' }, autoFill: false })));
    expect(p.members.length).toBeGreaterThan(0);
  });

  it('mn3: a field passed as undefined keeps its default', () => {
    const room = rectRoom(4.2, 3, { ceilingHeight: 2.6 });
    const req = request({ picks: [w('w0')] });
    expect(plan(room, { ...req, wallUnits: undefined, autoFill: undefined, endPanels: undefined, ceilingClose: undefined })).toEqual(plan(room, req));
  });

  it('P4: a radiator under the U back window splits that wall; both L corners stay; the summary says what was planned', () => {
    const room = rectRoom(3, 3, { ceilingHeight: 2.6, openings: [window('win', 0, 1.0, 1.0, 0.95)] });
    const dims = new Map([...lineDims, ['petek', { productId: 'petek', width: 0.9, depth: 0.1, height: 0.6, anchorType: 'WALL' as const, categorySlug: 'petek' }]]);
    const rad: PlacedItem = { id: 'rad', productId: 'petek', variantId: null, assetVersion: 1, position: { x: 1.5, y: 0.1, z: 0.05 }, rotationY: 0, anchor: 'WALL', origin: 'MANUAL', wallIndex: 0 };
    const scene = sceneFor(room, [rad]);
    const p = ok(plan(room, request({ picks: [w('w3'), w('w0'), w('w1')], fridge: { kind: 'NONE' } }), scene, { dims }));
    expect(p.summary.corners.map((c) => c.planned?.type)).toEqual(['L', 'L']);
    expect(p.summary.warnings).toContainEqual({ code: 'noGo', category: 'petek', itemId: 'rad', kind: 'BASE', note: 'petekMove' });
    for (const [a, b] of spans(room, p, 'w0')) expect(Math.min(b, 2.0) - Math.max(a, 1.0) > 1e-6).toBe(false);
    const issues = validateScene(room, sceneWithPlan(room, scene, p.runs, p.members, CATALOG, dims), dims, { skipWalkway: true, templates: CATALOG }).issues;
    expect(issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code)).toEqual([]);
  });
});

describe('re-check follow-ups — Q1, Q2', () => {
  it('Q1: a U 2.20 wide gets its cooking zone on the leg facing the sink (aisle ≥ 0.90, leg ≤ 2.70)', () => {
    const room = rectRoom(2.2, 3, { ceilingHeight: 2.6 });
    const p = ok(plan(room, request({ picks: [w('w3'), w('w0'), w('w1')] })));
    expect(p.summary.cookingZone).toBe(true);
    const sinkRun = p.members.find((m) => m.role === 'sinkBase')!.runId;
    const zoneRun = p.members.find((m) => m.role === 'drawerBase')!.runId;
    const wallOf = (id: string) => (p.runs.find((r) => r.id === id)!.wall as { wallId: string }).wallId;
    expect([wallOf(sinkRun), wallOf(zoneRun)].sort()).toEqual(['w1', 'w3']);
    expect(blocks(room, p)).toEqual([]);
  });

  it('Q1: the radiator U gets a cooking zone too', () => {
    const room = rectRoom(3, 3, { ceilingHeight: 2.6, openings: [window('win', 0, 1.0, 1.0, 0.95)] });
    const dims = new Map([...lineDims, ['petek', { productId: 'petek', width: 0.9, depth: 0.1, height: 0.6, anchorType: 'WALL' as const, categorySlug: 'petek' }]]);
    const rad: PlacedItem = { id: 'rad', productId: 'petek', variantId: null, assetVersion: 1, position: { x: 1.5, y: 0.1, z: 0.05 }, rotationY: 0, anchor: 'WALL', origin: 'MANUAL', wallIndex: 0 };
    const p = ok(plan(room, request({ picks: [w('w3'), w('w0'), w('w1')], fridge: { kind: 'NONE' } }), sceneFor(room, [rad]), { dims }));
    expect(p.summary.cookingZone).toBe(true);
    // R2: no fixed module flush against a side wall.
    expect(onWall(room, p, 'w3', 'BASE')[0]).toMatch(/^F\d+ \[0, /);
  });

  it('Q2: the tall unit keeps a 5 cm scribe; the rest goes to the base modules', () => {
    const room = rectRoom(2.4, 3, { ceilingHeight: 2.6, openings: [window('win', 0, 0.75, 0.9, 0.95)] });
    const p = ok(plan(room, request({ picks: [w('w0')], fridge: { kind: 'BUILT_IN' } })));
    expect(onWall(room, p, 'w0', 'BASE')).toEqual(['F5 [0, 0.05]', 'fridge 60 [0.05, 0.65]', 'sink 80 [0.65, 1.45]', '90 [1.45, 2.35]', 'F5 [2.35, 2.4]']);
    expect(blocks(room, p)).toEqual([]);
  });
});

describe('note 20 — an implicit corner split by a door', () => {
  it('a door between one run and the vertex: no WORKTOP_CORNER_OPEN; without it the warning stays', () => {
    const codes = (r: RoomDocument) => {
      const s = sceneOf([lineMember('a', 'A', 0.6), lineMember('b', 'A', 1.2), lineMember('c', 'B', 0)], [run('A', 'w0'), run('B', 'w1')]);
      return validateScene(r, s, lineDims, { skipWalkway: true, templates: CATALOG }).issues.map((i) => i.code);
    };
    expect(codes(rectRoom(3, 3, { openings: [door('d', 0, 1.95, 0.6)] }))).not.toContain('WORKTOP_CORNER_OPEN');
    expect(codes(rectRoom(3, 3))).toContain('WORKTOP_CORNER_OPEN');
  });
});

describe('n3 — cornerChangePlan', () => {
  const ROLE_PRODUCT = { cornerL: 'cornerL', cornerBlind: 'blind', wallCorner: 'wallCorner' } as const;
  function applyChange(room: RoomDocument, scene: SceneDocument, change: CornerChange): SceneDocument {
    const height = (runId: string) => scene.items.find((i) => i.runId === runId && i.config)?.config?.height;
    const items: PlacedItem[] = scene.items
      .filter((i) => !change.remove.includes(i.id) && !change.removeFillers.includes(i.id))
      .map((i) => {
        const t = change.offsets.get(i.id), width = change.widths.get(i.id);
        return t === undefined && width === undefined ? i : { ...i, ...(t !== undefined ? { runOffset: t } : {}), ...(width !== undefined ? { config: { ...i.config!, width } } : {}) };
      });
    if (change.add) {
      const kind = scene.kitchenRuns!.find((r) => r.id === change.add!.runId)!.kind;
      items.push(lineMember('new', change.add.runId, change.add.runOffset, ROLE_PRODUCT[change.add.role], {
        options: change.add.options, ...(kind === 'WALL' ? { size: { height: height(change.add.runId) } } : {}),
      }));
    }
    return applyRunPoses(room, { ...scene, items }, lineDims, CATALOG);
  }
  const corner = (room: RoomDocument, scene: SceneDocument, kind: 'BASE' | 'WALL', vertex: number, choice: CornerChoice) => {
    const { layout } = deriveRuns(room, scene, lineDims, CATALOG);
    return cornerChangePlan(layout, vertex, kind, choice);
  };
    const blockCodes = (room: RoomDocument, s: SceneDocument) =>
    validateScene(room, s, lineDims, { skipWalkway: true, templates: CATALOG }).issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code);

  it.each<[string, CornerChoice]>([
    ['BLIND-Q', { type: 'BLIND', owner: 'Q' }], ['BLIND-P', { type: 'BLIND', owner: 'P' }], ['NONE-Q', { type: 'NONE', owner: 'Q' }],
    ['NONE-P', { type: 'NONE', owner: 'P' }], ['L', { type: 'L', owner: 'Q' }],
  ])('90°, BASE L → %s and back to L: valid, no BLOCK', (_label, choice) => {
    const room = rectRoom(3.4, 2.8, { ceilingHeight: 2.6 });
    // Room to ripple at both far ends (a blind owner needs 1.055 at the corner, an L joiner 0.90).
    const scene = applyRunPoses(room, sceneOf(
      [lineMember('l', 'q', 0, 'cornerL'), lineMember('q1', 'q', 0.9), lineMember('q2', 'q', 1.5), lineMember('p1', 'p', 0.9), lineMember('p2', 'p', 1.5)],
      [run('p', 'w3', { fixedEnd: 'END', corners: { end: 'q' } }), run('q', 'w0', { corners: { start: 'p' } })],
    ), lineDims, CATALOG);
    const change = corner(room, scene, 'BASE', 0, choice);
    if (!change.ok) throw new Error(change.reason);
    const next = applyChange(room, scene, change);
    expect(blockCodes(room, next)).toEqual([]);
    const back = corner(room, next, 'BASE', 0, { type: 'L', owner: 'Q' });
    if (!back.ok) throw new Error(back.reason);
    expect(blockCodes(room, applyChange(room, next, back))).toEqual([]);
  });

  it('90°, WALL: corner unit → NONE (Q, P) and back', () => {
    const room = rectRoom(3.4, 2.8, { ceilingHeight: 2.6 });
    const p = ok(plan(room, request({ picks: [w('w3'), w('w0')], fridge: { kind: 'NONE' } })));
    const scene = sceneWithPlan(room, sceneFor(room), p.runs, p.members, CATALOG, lineDims);
    for (const owner of ['Q', 'P'] as const) {
      const change = corner(room, scene, 'WALL', 0, { type: 'NONE', owner });
      if (!change.ok) throw new Error(change.reason);
      const next = applyChange(room, scene, change);
      expect(blockCodes(room, next)).toEqual([]);
      const back = corner(room, next, 'WALL', 0, { type: 'L', owner: 'Q' });
      if (!back.ok) throw new Error(back.reason);
      expect(blockCodes(room, applyChange(room, next, back))).toEqual([]);
    }
  });

  it('87°: NONE P ↔ NONE Q valid; 80° (outside ±5°): a corner module is refused', () => {
    const room = { ...cornerRoom(87), ceilingHeight: 2.6 };
    const scene = applyRunPoses(room, sceneOf(
      [lineMember('q1', 'q', 0.1), lineMember('q2', 'q', 0.7), lineMember('p1', 'p', 0.75), lineMember('p2', 'p', 1.35)],
      [run('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } }), run('q', 'w1', { corners: { start: 'p' } })],
    ), lineDims, CATALOG);
    const wide = { ...cornerRoom(80), ceilingHeight: 2.6 };
    const q = ok(plan(wide, request({ picks: [w('w0'), w('w1')], fridge: { kind: 'NONE' } })));
    const wideScene = sceneWithPlan(wide, sceneFor(wide), q.runs, q.members, CATALOG, lineDims);
    expect(corner(wide, wideScene, 'BASE', 1, { type: 'L', owner: 'Q' })).toEqual({ ok: false, reason: 'notAllowed' });
    for (const owner of ['P', 'Q'] as const) {
      const change = corner(room, scene, 'BASE', 1, { type: 'NONE', owner });
      if (!change.ok) throw new Error(change.reason);
      expect(blockCodes(room, applyChange(room, scene, change))).toEqual([]);
    }
  });

  it('R-mn1: L → NONE on a planned 3.0 × 2.4 L keeps both runs at their far walls and frees the corner span', () => {
    const room = rectRoom(3, 2.4, { ceilingHeight: 2.6 });
    const p = ok(plan(room, request({ picks: [w('w3'), w('w0')], fridge: { kind: 'NONE' } })));
    const scene = sceneWithPlan(room, sceneFor(room), p.runs, p.members, CATALOG, lineDims);
    const change = corner(room, scene, 'BASE', 0, { type: 'NONE', owner: 'Q' });
    if (!change.ok) throw new Error(change.reason);
    expect(change.offsets.size).toBe(0);
    const base = p.runs.filter((r) => r.kind === 'BASE');
    expect(change.freed.map((f) => [f.runId, f.t0, f.t1]).sort()).toEqual([
      [base.find((r) => (r.wall as { wallId: string }).wallId === 'w0')!.id, 0, 0.9],
      [base.find((r) => (r.wall as { wallId: string }).wallId === 'w3')!.id, 0.6, 0.9],
    ].sort());
    expect(blockCodes(room, applyChange(room, scene, change))).toEqual([]);
  });

  it('a shift that overflows narrows the far filler, then refuses', () => {
    const room = rectRoom(3.4, 2.8, { ceilingHeight: 2.6 });
    // Q: plain run to the far wall with a forced filler; going to L needs 0.90 at the corner.
    const s = sceneOf(
      [
        lineMember('q1', 'q', 0.6), lineMember('q2', 'q', 1.2, 'base', { size: { width: 0.9 } }), lineMember('q3', 'q', 2.1, 'base', { size: { width: 0.9 } }),
        lineMember('q4', 'q', 3.0, 'base', { size: { width: 0.3 } }), lineMember('qf', 'q', 3.3, 'filler', { size: { width: 0.1 } }), lineMember('p1', 'p', 0),
      ],
      [run('p', 'w3', { fixedEnd: 'END', corners: { end: 'q' } }), run('q', 'w0', { corners: { start: 'p' } })],
    );
    const scene = applyRunPoses(room, s, lineDims, CATALOG);
    expect(corner(room, scene, 'BASE', 0, { type: 'L', owner: 'Q' })).toEqual({ ok: false, reason: 'overflow' });
  });
});
