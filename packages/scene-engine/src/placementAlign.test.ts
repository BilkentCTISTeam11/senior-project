import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import type { HomePlanConnection } from './homePlan';
import { applyPlacementDraft, placementToHome, type PlacementDraft, type PlacementPose } from './placementDraft';
import {
  proposeAlignment,
  PLACEMENT_ALIGN_MAX_ROTATION_DEG,
  type PlacementAlignInput,
  type PlacementAlignSpace,
} from './placementAlign';
import { PLACEMENT_DOOR_MATCH, placementDoorSegments } from './placementSnap';
import { sharedWalls } from './sharedWalls';
import { perfBudget } from './testing/perfBudget';

const deg = (d: number) => (d * Math.PI) / 180;
const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const cm = (m: number) => m * 100;

type Over = Partial<Omit<PlacementAlignSpace, 'room'>> & { room?: Partial<PlacementAlignSpace['room']> };
function space(id: string, over: Over = {}): PlacementAlignSpace {
  const { room, ...rest } = over;
  return {
    id, levelId: 'L0', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: { id: `r-${id}`, name: id, floorPolygon: rect(4, 3), ceilingHeight: 2.5, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false, ...room },
    ...rest,
  };
}
const levels = [
  { id: 'L0', sortOrder: 0, elevation: 0 },
  { id: 'L1', sortOrder: 1, elevation: 2.8 },
];
const home = (spaces: PlacementAlignSpace[], connections: HomePlanConnection[] = []): PlacementAlignInput => ({ levels, spaces, connections });
const door = (id: string, wallIndex: number, offset: number, width = 0.9) =>
  ({ id, wallIndex, type: 'DOOR', width, height: 2.1, sillHeight: 0, offset, swing: 'NONE' }) as PlacementAlignSpace['room']['openings'][number];
const doorLink = (id: string, a: string, oa: string, b: string, ob: string): HomePlanConnection => ({ id, kind: 'DOOR', spaceAId: a, openingAId: oa, spaceBId: b, openingBId: ob, stale: false });

/** The pose of a space after the proposal (the draft's, else its stored one). */
const poseAfter = (input: PlacementAlignInput, draft: PlacementDraft, id: string): PlacementPose => {
  const s = input.spaces.find((x) => x.id === id)!;
  return draft[id] ?? { x: s.x, z: s.z, rotationY: s.rotationY };
};
const bodiesOf = (input: PlacementAlignInput, draft: PlacementDraft) => sharedWalls(applyPlacementDraft(input, draft));

/** Rooms of 3 x 3 m on a grid of `cols` columns with 3 to 9 cm scan gaps that vary along each row and column, plus small offsets. */
function scanGrid(levelId: string, n: number, cols: number, tag: string): PlacementAlignSpace[] {
  const gx = (k: number) => 0.03 + 0.012 * ((k * 7) % 5);
  const gz = (k: number) => 0.04 + 0.01 * ((k * 3) % 4);
  const out: PlacementAlignSpace[] = [];
  for (let i = 0; i < n; i++) {
    const col = i % cols, row = Math.floor(i / cols);
    let x = col * 3, z = row * 3;
    for (let k = 0; k < col; k++) x += gx(k);
    for (let k = 0; k < row; k++) z += gz(k);
    out.push(space(`${tag}${String(i).padStart(3, '0')}`, { levelId, x: x + 0.01 * ((row * 5) % 3), z: z + 0.01 * ((col * 5) % 3), room: { floorPolygon: rect(3, 3) } }));
  }
  return out;
}

// ───────────────────────── a rounded, nameless copy of the ground floor of a scanned home ─────────────────────────

/**
 * Six rooms scanned separately (an L-shaped bathroom, a corridor, a living room, a stair hall nested in the corridor, a storage
 * room, a study). `hand` = placed by hand earlier (captureManaged false). `ref` = where a feasibility solve (SLSQP, the living room
 * and the stair hall anchored, least movement, band 0.11 to 0.29 m, 3 degrees) moved the room's pose origin, in cm.
 */
const GROUND = [
  { id: 'a', poly: [[0, 1.497], [0, 0], [2.477, 0], [2.477, 1.522], [2.318, 1.522], [2.318, 1.68], [0.109, 1.68], [0.109, 1.497]], x: -2.077, z: 2.209, rot: 0.2873, hand: false, ops: [{ id: 'oa0', type: 'DOOR', width: 0.669, height: 1.93, offset: 1.612, wallIndex: 1, sillHeight: 0, swing: 'NONE' }, { id: 'oa1', type: 'WINDOW', width: 0.463, height: 0.521, offset: 1.73, wallIndex: 5, sillHeight: 1.749, swing: 'NONE' }], ref: [-2.2, 2.7] },
  { id: 'b', poly: [[0, 0], [2.672, 0], [2.672, 2.434], [0, 2.434]], x: -0.498, z: -1.128, rot: -1.2853, hand: false, ops: [{ id: 'ob0', type: 'DOOR', width: 0.941, height: 2.295, offset: 0.748, wallIndex: 0, sillHeight: 0, swing: 'NONE' }, { id: 'ob1', type: 'DOOR', width: 0.712, height: 2.222, offset: 1.559, wallIndex: 3, sillHeight: 0, swing: 'NONE' }, { id: 'ob2', type: 'DOOR', width: 0.676, height: 2.242, offset: 0.131, wallIndex: 1, sillHeight: 0, swing: 'NONE' }], ref: [-5.0, 1.0] },
  { id: 'c', poly: [[0, 0], [6.58, 0], [6.58, 2.935], [0, 2.935]], x: 1.283, z: -5.693, rot: -1.2852, hand: false, ops: [{ id: 'oc0', type: 'OPENING', width: 1.361, height: 2.18, offset: 0.702, wallIndex: 2, sillHeight: 0, swing: 'NONE' }, { id: 'oc1', type: 'WINDOW', width: 1.939, height: 1.526, offset: 0.42, wallIndex: 3, sillHeight: 0.697, swing: 'NONE' }, { id: 'oc2', type: 'DOOR', width: 0.795, height: 2.301, offset: 1.988, wallIndex: 1, sillHeight: 0, swing: 'NONE' }], ref: [0, 0] },
  { id: 'd', poly: [[0, 0], [2.994, 0], [2.994, 0.194], [2.664, 0.194], [2.664, 1.637], [0, 1.637]], x: -1.315, z: -0.889, rot: -1.2904, hand: true, ops: [], ref: [0, 0.4] },
  { id: 'e', poly: [[0, 0], [2.913, 0], [2.913, 2.881], [0, 2.881]], x: 0.33, z: 1.448, rot: 0.2874, hand: false, ops: [{ id: 'oe0', type: 'DOOR', width: 0.75, height: 2.287, offset: 0.148, wallIndex: 0, sillHeight: 0, swing: 'NONE' }], ref: [6.3, 9.3] },
  { id: 'f', poly: [[0, 2.48], [0, 0], [3.748, 0], [3.748, 2.48]], x: -1.563, z: -4.818, rot: -1.2851, hand: false, ops: [{ id: 'of0', type: 'DOOR', width: 0.745, height: 1.989, offset: 0.184, wallIndex: 2, sillHeight: 0, swing: 'NONE' }, { id: 'of1', type: 'WINDOW', width: 0.509, height: 0.552, offset: 1.738, wallIndex: 0, sillHeight: 1.422, swing: 'NONE' }], ref: [-7.2, -0.2] },
];
const GROUND_DOORS: [string, string, string, string][] = [
  ['c', 'oc2', 'e', 'oe0'],
  ['c', 'oc0', 'b', 'ob0'],
  ['a', 'oa0', 'b', 'ob2'],
  ['f', 'of0', 'b', 'ob1'],
];
const ground = (reverse = false): PlacementAlignInput => {
  const spaces = GROUND.map((g) =>
    space(g.id, {
      x: g.x, z: g.z, rotationY: g.rot, captureManaged: !g.hand,
      room: { floorPolygon: g.poly as Vec2[], openings: g.ops as PlacementAlignSpace['room']['openings'] },
    }),
  );
  const connections = GROUND_DOORS.map(([a, oa, b, ob], i) => doorLink(`k${i}`, a, oa, b, ob));
  return home(reverse ? spaces.reverse() : spaces, reverse ? connections.reverse() : connections);
};

describe('proposeAlignment: the scanned ground floor', () => {
  const input = ground();
  const result = proposeAlignment(input);

  it('puts each pose origin within 2 cm of the reference and turns the rooms by under 0.3 degrees', () => {
    for (const g of GROUND) {
      const p = poseAfter(input, result.draft, g.id);
      expect(Math.abs(cm(p.x - g.x) - g.ref[0]!), `${g.id} x`).toBeLessThanOrEqual(2);
      expect(Math.abs(cm(p.z - g.z) - g.ref[1]!), `${g.id} z`).toBeLessThanOrEqual(2);
      expect(Math.abs(((p.rotationY - g.rot) * 180) / Math.PI), `${g.id} turn`).toBeLessThan(0.3);
    }
  });

  it('without the lined-up doors as constraints it is within 1 cm of the reference (the doors cost the corridor 1.8 cm)', () => {
    const free = proposeAlignment({ ...input, connections: [] });
    for (const g of GROUND) {
      const p = poseAfter(input, free.draft, g.id);
      expect(Math.abs(cm(p.x - g.x) - g.ref[0]!), `${g.id} x`).toBeLessThanOrEqual(1);
      expect(Math.abs(cm(p.z - g.z) - g.ref[1]!), `${g.id} z`).toBeLessThanOrEqual(1);
    }
  });

  it('anchors only the living room (largest); the hand-placed stair hall may move but costs 25 times more, so it stays', () => {
    expect(result.fixedSpaceIds).toEqual(['c']);
    expect(result.draft['c']).toBeUndefined();
    expect(result.draft['d']).toBeUndefined();
    expect(result.moves.map((m) => m.spaceId)).toEqual(['a', 'b', 'e', 'f']);
  });

  it('leaves no crossing but the notch of the stair hall, and lists the nested hall and the notch as residuals', () => {
    expect(result.before).toEqual({ crossings: 4, flagged: 3, overlaps: 1 });
    expect(result.after).toEqual({ crossings: 1, flagged: 0, overlaps: 1 });
    const sw = bodiesOf(input, result.draft);
    expect(sw.notes.filter((n) => n.kind === 'CROSSING').map((n) => [n.a.spaceId, n.b.spaceId].sort())).toEqual([['a', 'd']]);
    expect(sw.bodies.some((b) => b.placementFlag)).toBe(false);
    expect(result.residual.map((r) => [r.reason, r.pairKey])).toEqual([
      ['UNSOLVABLE', 'a:1|d:1'],
      ['NESTED', 'b|d'],
    ]);
    const notch = result.residual.find((r) => r.reason === 'UNSOLVABLE')!;
    expect(notch.d!).toBeLessThan(-0.1);
    expect(notch.d!).toBeGreaterThan(-0.3);
    expect(notch.wallIndexes).toEqual([1, 1]);
    expect(result.residual.find((r) => r.reason === 'NESTED')!.d).toBeNull();
  });

  it('puts every other pair into the 0.10 to 0.30 m band, parallel, and keeps the door that was lined up', () => {
    const sw = bodiesOf(input, result.draft);
    expect(sw.bodies.length).toBeGreaterThanOrEqual(7);
    for (const b of sw.bodies) {
      expect(b.thickness).toBeGreaterThanOrEqual(0.1);
      expect(b.thickness).toBeLessThanOrEqual(0.3);
    }
    // The door between the living room and the storage was lined up (within 2 cm) and stays so.
    const applied = applyPlacementDraft(input, result.draft);
    const [c, e] = [applied.spaces.find((s) => s.id === 'c')!, applied.spaces.find((s) => s.id === 'e')!];
    const segs = (s: PlacementAlignSpace) => placementDoorSegments(s.room);
    const cc = placementToHome(c, segs(c).get('oc2')!.centre), ec = placementToHome(e, segs(e).get('oe0')!.centre);
    const a = placementToHome(c, segs(c).get('oc2')!.a), b = placementToHome(c, segs(c).get('oc2')!.b);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const along = ((ec[0] - cc[0]) * (b[0] - a[0]) + (ec[1] - cc[1]) * (b[1] - a[1])) / len;
    expect(Math.abs(along)).toBeLessThanOrEqual(PLACEMENT_DOOR_MATCH);
  });

  it('is deterministic: the same home in the reverse order gives the same proposal', () => {
    const again = proposeAlignment(ground(true));
    expect(again).toEqual(result);
  });

  it('is converged: asking again from the proposal moves nothing (by more than 1 mm)', () => {
    const settled = proposeAlignment(applyPlacementDraft(input, result.draft));
    expect(settled.moves.filter((m) => Math.hypot(m.dx, m.dz) > 0.001 || Math.abs(m.dRotationDeg) > 0.01)).toEqual([]);
    expect(settled.after).toEqual(result.after);
    // Handing the proposal back as the user's draft does NOT fix those rooms (only the anchor and pinned rooms are fixed): they carry
    // the heavy weight, the second press re-solves around them and, with nothing left to fix, moves nothing.
    const again = proposeAlignment(input, result.draft);
    expect(again.fixedSpaceIds).toEqual(['c']);
    expect(again.moves).toEqual([]);
    expect(again.draft).toEqual(result.draft);
    expect(again.residual.map((r) => [r.reason, r.pairKey])).toEqual(result.residual.map((r) => [r.reason, r.pairKey]));
  });

  it('reports the shift of each moved room at its centroid, in the plan frame', () => {
    const storage = result.moves.find((m) => m.spaceId === 'e')!;
    expect(cm(storage.dx)).toBeGreaterThan(4);
    expect(cm(storage.dz)).toBeGreaterThan(7);
    expect(storage.dRotationDeg).toBeLessThan(0);
    for (const m of result.moves) expect(Math.abs(m.dRotationDeg)).toBeLessThanOrEqual(PLACEMENT_ALIGN_MAX_ROTATION_DEG + 1e-9);
  });
});

// ───────────────────────── small synthetic homes ─────────────────────────

describe('proposeAlignment: pairs and rules', () => {
  const a = space('a', { room: { floorPolygon: rect(4, 3) } });

  it('opens a gap of 3 cm to the band and does not move the anchor (the larger room)', () => {
    const b = space('b', { x: 4.03, room: { floorPolygon: rect(3, 3) } });
    const input = home([a, b]);
    const r = proposeAlignment(input);
    expect(r.fixedSpaceIds).toEqual(['a']);
    expect(r.moves.map((m) => m.spaceId)).toEqual(['b']);
    expect(r.moves[0]!.dx).toBeCloseTo(0.08, 3);
    expect(r.moves[0]!.dz).toBeCloseTo(0, 6);
    expect(r.after.crossings).toBe(0);
    expect(bodiesOf(input, r.draft).bodies[0]!.thickness).toBeCloseTo(0.11, 3);
    expect(r.residual).toEqual([]);
  });

  it('leaves a gap of 40 cm alone (a thick wall or a void) and reports it, never pulling the rooms in', () => {
    const b = space('b', { x: 4.4, room: { floorPolygon: rect(3, 3) } });
    const r = proposeAlignment(home([a, b]));
    expect(r.moves).toEqual([]);
    expect(r.draft).toEqual({});
    expect(r.residual).toHaveLength(1);
    expect(r.residual[0]).toMatchObject({ reason: 'THICK', pairKey: 'a:1|b:3', wallIndexes: [1, 3] });
    expect(r.residual[0]!.d).toBeCloseTo(0.4, 6);
  });

  it('never moves a pinned room, however far it is off (the other room moves instead)', () => {
    const b = space('b', { x: 3.95, room: { floorPolygon: rect(3, 3) } });
    const r = proposeAlignment(home([a, b]), {}, { pinned: ['b'] });
    expect(r.fixedSpaceIds).toEqual(['b']);
    expect(r.moves.map((m) => m.spaceId)).toEqual(['a']);
    expect(r.moves[0]!.dx).toBeCloseTo(-0.16, 3);
  });

  it('does not fix a draft room: the anchor (the larger room) stays and the draft room moves when the wall needs it', () => {
    const b = space('b', { x: 4.03, room: { floorPolygon: rect(3, 3) } });
    const draft = { b: { x: 4.03, z: 0, rotationY: 0 } };
    const r = proposeAlignment(home([a, b]), draft);
    expect(r.fixedSpaceIds).toEqual(['a']);
    expect(r.moves.map((m) => m.spaceId)).toEqual(['b']);
    expect(r.moves[0]!.dx).toBeCloseTo(0.08, 3);
    expect(r.draft['b']!.x).toBeCloseTo(4.11, 3);
    expect(r.draft['a']).toBeUndefined();
  });

  it('a pinned draft room is fixed (and no room is the anchor of its level): the other room moves', () => {
    const b = space('b', { x: 4.03, room: { floorPolygon: rect(3, 3) } });
    const draft = { b: { x: 4.03, z: 0, rotationY: 0 } };
    const r = proposeAlignment(home([a, b]), draft, { pinned: ['b'] });
    expect(r.fixedSpaceIds).toEqual(['b']);
    expect(r.moves.map((m) => m.spaceId)).toEqual(['a']);
    expect(r.draft['b']).toEqual(draft.b);
    expect(r.draft['a']!.x).toBeCloseTo(-0.08, 3);
  });

  it('moves a hand-placed room (captureManaged false) 25 times less than a free one, but still moves it', () => {
    const big = space('big', { room: { floorPolygon: rect(8, 6) }, x: 0, z: 20 });
    const b = space('b', { x: 4.03, room: { floorPolygon: rect(3, 3) } });
    const hand = space('b', { x: 4.03, captureManaged: false, room: { floorPolygon: rect(3, 3) } });
    const even = proposeAlignment(home([a, b, big]));
    const weighted = proposeAlignment(home([a, hand, big]));
    expect(even.fixedSpaceIds).toEqual(['big']);
    expect(weighted.fixedSpaceIds).toEqual(['big']);
    expect(Math.abs(even.moves.find((m) => m.spaceId === 'b')!.dx)).toBeCloseTo(0.04, 3);
    expect(Math.abs(weighted.moves.find((m) => m.spaceId === 'b')!.dx)).toBeCloseTo(0.08 / 26, 3);
    expect(Math.abs(weighted.moves.find((m) => m.spaceId === 'a')!.dx)).toBeCloseTo((0.08 * 25) / 26, 3);
    // The same with the room in the draft.
    const inDraft = proposeAlignment(home([a, b, big]), { b: { x: 4.03, z: 0, rotationY: 0 } });
    expect(Math.abs(inDraft.moves.find((m) => m.spaceId === 'b')!.dx)).toBeCloseTo(0.08 / 26, 3);
  });

  it('pressing again after dragging a room into its neighbour solves the crossing around the drag', () => {
    // The anchor a (6 x 4) with b and c to its right, 3 cm gaps.
    const anchor = space('a', { room: { floorPolygon: rect(6, 4) } });
    const b = space('b', { x: 6.03, room: { floorPolygon: rect(3, 4) } });
    const c = space('c', { x: 9.06, room: { floorPolygon: rect(3, 4) } });
    const input = home([anchor, b, c]);
    const first = proposeAlignment(input);
    expect(first.fixedSpaceIds).toEqual(['a']);
    expect(first.after.crossings).toBe(0);
    expect(first.residual).toEqual([]);
    // The user drags c 20 cm into b (a crossing of b and c) on top of the proposal.
    const dragged: PlacementDraft = { ...first.draft, c: { ...first.draft['c']!, x: first.draft['c']!.x - 0.2 } };
    const crossing = (draft: PlacementDraft) => sharedWalls(applyPlacementDraft(input, draft)).notes.filter((n) => n.kind === 'CROSSING');
    expect(crossing(dragged).map((n) => [n.a.spaceId, n.b.spaceId].sort())).toEqual([['b', 'c']]);
    const again = proposeAlignment(input, dragged);
    expect(again.fixedSpaceIds).toEqual(['a']);
    expect(again.moves.length).toBeGreaterThan(0);
    expect(again.after.crossings).toBe(0);
    expect(again.residual).toEqual([]);
    expect(crossing(again.draft)).toEqual([]);
    const sw = bodiesOf(input, again.draft);
    expect(sw.bodies).toHaveLength(2);
    for (const body of sw.bodies) {
      expect(body.thickness).toBeGreaterThanOrEqual(0.1);
      expect(body.thickness).toBeLessThanOrEqual(0.3);
    }
    // The anchor did not move and the proposal is a draft of finite poses.
    expect(again.draft['a']).toBeUndefined();
  });

  it('drops draft entries with a non-finite number (they are not poses): the room is then solved like any other', () => {
    const b = space('b', { x: 4.03, room: { floorPolygon: rect(3, 3) } });
    const draft = { b: { x: Number.NaN, z: 0, rotationY: 0 }, c: { x: 1, z: Number.POSITIVE_INFINITY, rotationY: 0 }, d: { x: 1, z: 1, rotationY: Number.NaN } };
    const r = proposeAlignment(home([a, b]), draft);
    expect(r.moves.map((m) => m.spaceId)).toEqual(['b']);
    expect(Object.keys(r.draft)).toEqual(['b']);
    expect(Number.isFinite(r.draft['b']!.x)).toBe(true);
    // Nothing moves: the returned draft is the finite part of the input draft.
    expect(proposeAlignment(home([a]), draft).draft).toEqual({});
  });

  it('moves two free rooms by half each when neither is the anchor', () => {
    const big = space('big', { room: { floorPolygon: rect(8, 6) }, x: 0, z: 20 });
    const b = space('b', { x: 4.03, room: { floorPolygon: rect(3, 3) } });
    const c = space('c', { x: 1000, room: { floorPolygon: rect(3, 3) } });
    const r = proposeAlignment(home([a, b, big, c]));
    // 'big' is the anchor of the level and is far from everyone: a and b share the correction.
    expect(r.fixedSpaceIds).toEqual(['big']);
    const ma = r.moves.find((m) => m.spaceId === 'a')!, mb = r.moves.find((m) => m.spaceId === 'b')!;
    expect(mb.dx - ma.dx).toBeCloseTo(0.08, 3);
    expect(ma.dx).toBeCloseTo(-0.04, 3);
  });

  it('turns a room by the angle that makes the wall pair parallel, at most 3 degrees', () => {
    const b = space('b', { x: 4.2, rotationY: deg(2), room: { floorPolygon: rect(3, 3) } });
    const input = home([a, b]);
    const r = proposeAlignment(input);
    const sw = bodiesOf(input, r.draft);
    expect(sw.bodies).toHaveLength(1);
    expect(sw.bodies[0]!.thickness).toBeGreaterThanOrEqual(0.1);
    expect(sw.bodies[0]!.thickness).toBeLessThanOrEqual(0.3);
    expect(Math.abs(r.moves.find((m) => m.spaceId === 'b')!.dRotationDeg)).toBeLessThanOrEqual(3 + 1e-9);
  });

  it('a pair that would need more than the rotation limit is left as LIMIT (the nearest allowed turn is not offered as a fix)', () => {
    // A 4.5 degree skew over 3 m cannot be removed with 1 degree of turn for the free room alone while the anchor is fixed.
    const b = space('b', { x: 4.1, rotationY: deg(4.5), room: { floorPolygon: rect(3, 3) } });
    const r = proposeAlignment(home([a, b]), {}, { maxRotationDeg: 1 });
    expect(r.residual.map((x) => x.reason)).toEqual(['LIMIT']);
    expect(r.residual[0]!.pairKey).toBe('a:1|b:3');
  });

  it('two pinned rooms (or a pinned room and the anchor of another level) that are too close are BOTH_FIXED: nothing moves', () => {
    const b = space('b', { x: 4.03, room: { floorPolygon: rect(3, 3) } });
    const r = proposeAlignment(home([a, b]), {}, { pinned: ['a', 'b'] });
    expect(r.moves).toEqual([]);
    expect(r.fixedSpaceIds).toEqual(['a', 'b']);
    expect(r.residual).toHaveLength(1);
    expect(r.residual[0]).toMatchObject({ reason: 'BOTH_FIXED', pairKey: 'a:1|b:3', spaceIds: ['a', 'b'] });
    // Only one pinned: the other is free, so it is not BOTH_FIXED (it moves instead).
    expect(proposeAlignment(home([a, b]), {}, { pinned: ['a'] }).residual).toEqual([]);
  });

  it('a pair squeezed between two pinned rooms is UNSOLVABLE (a conflict), not a limit and not both-fixed', () => {
    // pinned p (left) and q (right) leave a 6.2 m span for two 3 m rooms and three gaps of at least 0.11 m: it cannot hold.
    const p = space('p', { room: { floorPolygon: rect(3, 3) } });
    const m = space('m', { x: 3.04, room: { floorPolygon: rect(3, 3) } });
    const n = space('n', { x: 6.08, room: { floorPolygon: rect(3, 3) } });
    const q = space('q', { x: 9.12, room: { floorPolygon: rect(3, 3) } });
    const r = proposeAlignment(home([p, m, n, q]), {}, { pinned: ['p', 'q'] });
    expect(r.residual.length).toBeGreaterThan(0);
    for (const x of r.residual) expect(x.reason).toBe('UNSOLVABLE');
  });

  it('ignores rooms on other levels and honours `levelIds`', () => {
    const b = space('b', { x: 4.03, room: { floorPolygon: rect(3, 3) } });
    const upper = space('u', { levelId: 'L1', x: 4.03, room: { floorPolygon: rect(3, 3) } });
    const upperAnchor = space('v', { levelId: 'L1', room: { floorPolygon: rect(4, 3) } });
    const input = home([a, b, upper, upperAnchor]);
    expect(proposeAlignment(input).moves.map((m) => m.spaceId)).toEqual(['b', 'u']);
    expect(proposeAlignment(input, {}, { levelIds: ['L0'] }).moves.map((m) => m.spaceId)).toEqual(['b']);
    expect(proposeAlignment(input, {}, { levelIds: ['L1'] }).fixedSpaceIds).toEqual(['v']);
    // A room above does not constrain the one below (different levels share no wall pair even when they stack exactly).
    const stacked = home([a, space('s', { levelId: 'L1', x: 4.03, room: { floorPolygon: rect(3, 3) } })]);
    expect(proposeAlignment(stacked).moves).toEqual([]);
  });

  it('skips unplaced and invalid rooms and keeps the draft untouched when nothing moves', () => {
    const b = space('b', { x: 4.03, placed: false, room: { floorPolygon: rect(3, 3) } });
    const c = space('c', { x: 4.03, room: { floorPolygon: rect(3, 3), invalid: true } });
    const draft = { zz: { x: 1, z: 2, rotationY: 0.1 } };
    const r = proposeAlignment(home([a, b, c]), draft);
    expect(r.moves).toEqual([]);
    expect(r.draft).toEqual(draft);
    expect(r.before).toEqual(r.after);
  });

  it('a door that is lined up within 2 cm stays within 2 cm while the walls are corrected', () => {
    const sa = space('a', { room: { floorPolygon: rect(4, 3), openings: [door('da', 1, 1.0)] } });
    // b: door centre at the same z as a's door (z = 1.45), wall 3 offset so that it lands at 1.46.
    const sb = space('b', { x: 4.03, z: 0, rotationY: 0, room: { floorPolygon: rect(3, 3), openings: [door('db', 3, 3 - 1.46 - 0.45)] } });
    const input = home([sa, sb], [doorLink('k', 'a', 'da', 'b', 'db')]);
    const along = (draft: PlacementDraft) => {
      const applied = applyPlacementDraft(input, draft);
      const [p, q] = [applied.spaces[0]!, applied.spaces[1]!];
      const ca = placementToHome(p, placementDoorSegments(p.room).get('da')!.centre);
      const cb = placementToHome(q, placementDoorSegments(q.room).get('db')!.centre);
      return Math.abs(cb[1] - ca[1]);
    };
    expect(along({})).toBeLessThanOrEqual(PLACEMENT_DOOR_MATCH);
    const r = proposeAlignment(input);
    expect(r.moves).toHaveLength(1);
    expect(along(r.draft)).toBeLessThanOrEqual(PLACEMENT_DOOR_MATCH);
    expect(r.residual).toEqual([]);
  });

  it('is fast: thirty rooms on one level', () => {
    const input = home(scanGrid('L0', 30, 6, 'r'));
    const t0 = performance.now();
    const r = proposeAlignment(input);
    const ms = performance.now() - t0;
    expect(r.moves.length).toBeGreaterThan(20);
    expect(r.after.crossings).toBe(0);
    expect(r.after.flagged).toBe(0);
    expect(ms).toBeLessThan(perfBudget(1500)); // measured 8 to 27 ms on a loaded laptop; the spec asks for 150 ms on a desktop, so only a loose bound here
    expect(r.residual).toEqual([]);
  });
});

// ───────────────────────── cost ─────────────────────────

describe('proposeAlignment: cost', () => {
  const manyLevels = Array.from({ length: 8 }, (_, i) => ({ id: `L${i}`, sortOrder: i, elevation: i * 2.8 }));

  it('8 levels of 25 rooms with a third of them pinned: solved per component, nothing left but the pinned pairs', () => {
    const spaces = manyLevels.flatMap((l) => scanGrid(l.id, 25, 5, l.id));
    // The first 8 rooms of every level (rows 0 and 1 of the grid) are pinned; the rest can all be pushed away from them.
    const pinned = spaces.filter((_, i) => i % 25 < 8).map((s) => s.id);
    const input: PlacementAlignInput = { levels: manyLevels, spaces, connections: [] };
    proposeAlignment(input, {}, { pinned }); // warm-up
    const t0 = performance.now();
    const r = proposeAlignment(input, {}, { pinned });
    const ms = performance.now() - t0;
    // Spec: under 300 ms on this machine (measured 20 to 40 ms); a generous ceiling here.
    expect(ms).toBeLessThan(perfBudget(600));
    expect(r.moves.length).toBe(spaces.length - pinned.length);
    expect(r.fixedSpaceIds).toEqual([...pinned].sort());
    // What stays are the pinned rooms' own pairs (both ends fixed); every free room is in the band.
    expect(r.residual.length).toBeGreaterThan(0);
    for (const x of r.residual) {
      expect(x.reason).toBe('BOTH_FIXED');
      expect(pinned).toContain(x.spaceIds[0]);
      expect(pinned).toContain(x.spaceIds[1]);
    }
    // The order of the rooms and connections in the input does not change the answer (components are solved by smallest room id).
    expect(proposeAlignment({ ...input, spaces: [...spaces].reverse() }, {}, { pinned })).toEqual(r);
  });

  it('200 rooms on one level (one big component): in the band, nothing left over', () => {
    const input = home(scanGrid('L0', 200, 14, 'b'));
    proposeAlignment(input); // warm-up
    const t0 = performance.now();
    const r = proposeAlignment(input);
    const ms = performance.now() - t0;
    // Spec: under 600 ms on this machine (measured 150 to 220 ms); a generous ceiling here.
    expect(ms).toBeLessThan(perfBudget(1500));
    expect(r.moves.length).toBe(199);
    expect(r.fixedSpaceIds).toEqual(['b000']);
    expect(r.residual).toEqual([]);
    expect(r.after).toEqual({ crossings: 0, flagged: 0, overlaps: 0 });
  });

  it('a one-level home full of conflicts stops giving up groups one at a time and ends in bounded time', () => {
    const input = home(scanGrid('L0', 200, 14, 'b'));
    const pinned = input.spaces.filter((_, i) => i % 7 === 3).map((s) => s.id);
    const t0 = performance.now();
    const r = proposeAlignment(input, {}, { pinned });
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(perfBudget(3000)); // measured 300 to 400 ms: the work budget of a component, not the number of conflicts, bounds it
    expect(r.residual.length).toBeGreaterThan(0);
    for (const x of r.residual) expect(['BOTH_FIXED', 'UNSOLVABLE', 'LIMIT', 'NESTED']).toContain(x.reason);
  });
});

// ───────────────────────── stairs ─────────────────────────

describe('proposeAlignment: stairs ride their lower space', () => {
  const stair = (id: string, lower: string, upper: string, origin: Vec2): HomePlanConnection =>
    ({
      id, kind: 'STAIR', spaceAId: lower, spaceBId: upper, openingAId: null, openingBId: null, stale: false,
      params: { version: 1, type: 'STRAIGHT', origin, direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 },
    }) as HomePlanConnection;

  it('rewrites the stair of a moved lower room (the draft re-bases it) and offers the move', () => {
    const a = space('a', { room: { floorPolygon: rect(4, 3) } });
    const b = space('b', { x: 4.03, room: { floorPolygon: rect(3, 3) } });
    const up = space('up', { levelId: 'L1', x: 4.03, room: { floorPolygon: rect(3, 3) } });
    const input = home([a, b, up], [stair('s', 'b', 'up', [4.5, 1])]);
    const r = proposeAlignment(input);
    expect(r.moves.map((m) => m.spaceId)).toContain('b');
    expect(r.blocked).toEqual([]);
    const applied = applyPlacementDraft(input, r.draft);
    const moved = (applied.connections[0]!.params as { origin: Vec2 }).origin;
    expect(moved[0]).toBeCloseTo(4.5 + 0.08, 3);
  });

  it('holds a room back when its stair would then overlap another stair, and says which', () => {
    // b moves 8 cm to the right, toward a stair that starts 5 cm beyond the end of b's own stair.
    const a = space('a', { room: { floorPolygon: rect(4, 3) } });
    const b = space('b', { x: 4.03, room: { floorPolygon: rect(3, 3) } });
    const far = space('far', { x: 50, z: 50, room: { floorPolygon: rect(3, 3) } });
    const upB = space('upb', { levelId: 'L1', x: 40, z: 40, room: { floorPolygon: rect(3, 3) } });
    const upFar = space('upf', { levelId: 'L1', x: 60, z: 60, room: { floorPolygon: rect(3, 3) } });
    const own = stair('sb', 'b', 'upb', [4.2, 1.5]); // runs 13 x 0.25 = 3.25 m along +x
    const other = stair('sf', 'far', 'upf', [4.2 + 3.25 + 0.05, 1.5]);
    const input = home([a, b, far, upB, upFar], [own, other]);
    const r = proposeAlignment(input, {}, { pinned: ['a', 'far'] });
    expect(r.blocked).toEqual([{ spaceId: 'b', connectionId: 'sb' }]);
    expect(r.moves.find((m) => m.spaceId === 'b')).toBeUndefined();
    expect(r.draft['b']).toBeUndefined();
    // b is held back, so a pair that it still needs to move for has two fixed rooms (pinned a, held-back b).
    expect(r.residual.map((x) => x.reason)).toEqual(['BOTH_FIXED']);
    // Without the other stair the same move is fine.
    expect(proposeAlignment(home([a, b, far, upB, upFar], [own])).blocked).toEqual([]);
  });
});
