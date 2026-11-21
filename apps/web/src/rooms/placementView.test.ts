import { describe, expect, it } from 'vitest';
import { ALIGN_BIG_MOVE_M, ALIGN_BIG_TURN_DEG, homePlan, placementPivot, placementToHome, rotatePlanPoint, sharedWalls, type PlacementAlignResidual, type PlacementAlignResidualReason, type PlacementPose, type PlanRoom } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { fit } from './HomePlanSvg';
import type { HomeDetail } from './homes.api';
import { pruneDraft } from './HomePlacementPanel';
import {
  ALIGN_RESIDUAL_KEY,
  alignMoveView,
  alignResidualLines,
  displayPose,
  frozenStripPlan,
  ghostLevelId,
  hitRoom,
  moveMatrix,
  movePoint,
  moveRoomPose,
  movedDistance,
  normaliseRotation,
  placementFitExtent,
  shiftParts,
  shiftView,
  stripPoseOf,
  thicknessMove,
} from './placementView';

const deg = (d: number) => (d * Math.PI) / 180;
const rect = (w: number, d: number): [number, number][] => [[0, 0], [w, 0], [w, d], [0, d]];
type Over = { x?: number; z?: number; rotationY?: number; placed?: boolean; levelId?: string; polygon?: [number, number][] };
const space = (id: string, o: Over = {}) => ({
  id, levelId: o.levelId ?? 'l0', kind: 'ROOM', roomType: null, x: o.x ?? 0, z: o.z ?? 0, rotationY: o.rotationY ?? 0, elevation: 0, placed: o.placed ?? true, scanPose: null,
  room: { id: `r-${id}`, name: id, ceilingHeight: 2.6, floorPolygon: o.polygon ?? rect(4, 3), invalid: false, openings: [], structureOpenings: [], structures: [], raisedAreas: [] },
});
const home = (spaces: ReturnType<typeof space>[]) => ({
  id: 'h', name: 'H', customName: null, createdAt: '', updatedAt: 'u1',
  levels: [{ id: 'l0', name: 'G', elevation: 0, sortOrder: 0 }, { id: 'l1', name: 'F', elevation: 2.8, sortOrder: 1 }],
  spaces, connections: [],
}) as unknown as HomeDetail;

describe('moveMatrix', () => {
  const parse = (m: string): number[] => /matrix\(([^)]*)\)/.exec(m)![1]!.split(' ').map(Number);
  const apply = (m: number[], p: Vec2): Vec2 => [m[0]! * p[0] + m[2]! * p[1] + m[4]!, m[1]! * p[0] + m[3]! * p[1] + m[5]!];

  for (const angle of [0, deg(-16), deg(37)]) {
    it(`carries the screen picture of a room from one pose to another (view angle ${Math.round((angle * 180) / Math.PI)} deg)`, () => {
      const f = fit({ minX: -1, minZ: -1, maxX: 9, maxZ: 6 }, angle);
      const local: Vec2[] = [[0, 0], [4, 0], [4, 3], [0, 3], [1.5, 0.7]];
      const from: PlacementPose = { x: 2, z: 1, rotationY: deg(10) };
      const to: PlacementPose = { x: 2.6, z: 0.7, rotationY: deg(14) }; // 4 degrees counter-clockwise, 60 cm right, 30 cm up
      const m = parse(moveMatrix(f.project, from, to));
      for (const p of local) {
        const drawn = f.project(placementToHome(from, p));
        const shown = f.project(placementToHome(to, p));
        const got = apply(m, drawn);
        expect(got[0]).toBeCloseTo(shown[0], 6);
        expect(got[1]).toBeCloseTo(shown[1], 6);
      }
    });
  }

  it('is the identity for an unchanged pose', () => {
    const f = fit({ minX: 0, minZ: 0, maxX: 5, maxZ: 5 }, deg(-10));
    const m = parse(moveMatrix(f.project, { x: 1, z: 1, rotationY: 0.3 }, { x: 1, z: 1, rotationY: 0.3 }));
    expect(m[0]).toBeCloseTo(1, 9);
    expect(m[1]).toBeCloseTo(0, 9);
    expect(m[2]).toBeCloseTo(0, 9);
    expect(m[3]).toBeCloseTo(1, 9);
    expect(m[4]).toBeCloseTo(0, 6);
    expect(m[5]).toBeCloseTo(0, 6);
  });
});

describe('hitRoom', () => {
  const plan = homePlan(home([space('big', { polygon: rect(8, 6) }), space('small', { polygon: rect(1, 1), x: 2, z: 2 })]), 'l0');
  it('takes the smallest polygon under the point', () => {
    expect(hitRoom(plan, [2.5, 2.5], null)).toBe('small');
    expect(hitRoom(plan, [6, 5], null)).toBe('big');
    expect(hitRoom(plan, [20, 20], null)).toBeNull();
  });
  it('takes the selected room first when it is under the point', () => {
    expect(hitRoom(plan, [2.5, 2.5], 'big')).toBe('big');
    expect(hitRoom(plan, [2.5, 2.5], 'small')).toBe('small');
    // The selected room is not under the point: the smallest one is.
    expect(hitRoom(plan, [6, 5], 'small')).toBe('big');
  });
  it('gives a small room a minimum hit target around it', () => {
    expect(hitRoom(plan, [3.05, 2.5], null)).toBe('big'); // inside big
    const lone = homePlan(home([space('tiny', { polygon: rect(0.4, 0.4) })]), 'l0');
    expect(hitRoom(lone, [0.5, 0.2], null)).toBeNull();
    expect(hitRoom(lone, [0.5, 0.2], null, 0.15)).toBe('tiny');
  });
});

describe('shift readout', () => {
  const a = space('a');
  const poly = a.room.floorPolygon;
  it('reports centimetres on screen, mapped through the view angle', () => {
    const from: PlacementPose = { x: 0, z: 0, rotationY: 0 };
    // Home-frame move of 8 cm along the wall direction of a home turned by -16 degrees: on screen it is 8 cm to the right.
    const angle = deg(-16);
    const along = rotatePlanPoint([0.08, 0], -angle);
    const v = shiftView(from, { x: along[0], z: along[1], rotationY: 0 }, poly, angle);
    expect(v.right).toBeCloseTo(8, 6);
    expect(v.down).toBeCloseTo(0, 6);
    expect(shiftParts(v)).toEqual({ right: 8, down: 0, deg: 0 });
  });
  it('measures the shift at the centroid, so a pure turn about the centroid is no shift', () => {
    const c = placementPivot(poly.map((p) => [p[0], p[1]] as Vec2));
    const from: PlacementPose = { x: 0, z: 0, rotationY: 0 };
    const turned: PlacementPose = { x: 0, z: 0, rotationY: deg(0.4) };
    const [hx, hz] = placementToHome(turned, c);
    const fix: PlacementPose = { ...turned, x: c[0] - hx, z: c[1] - hz };
    const v = shiftView(from, fix, poly, 0);
    expect(Math.abs(v.right)).toBeLessThan(1e-6);
    expect(Math.abs(v.down)).toBeLessThan(1e-6);
    expect(shiftParts(v).deg).toBe(0.4);
  });
});

describe('thicknessMove', () => {
  // A at the origin, B 15 cm to its right: the faces are at x = 4 and x = 4.15.
  const h = home([space('a'), space('b', { x: 4.15 })]);
  const body = sharedWalls(h)!.bodies[0]!;
  it('translates the selected room along the faces normal so the gap becomes the target; the other room stays', () => {
    expect(body.thickness).toBeCloseTo(0.15, 6);
    const moveB = thicknessMove(body, 'b', 0.25)!;
    expect(moveB[0]).toBeCloseTo(0.1, 6);
    expect(moveB[1]).toBeCloseTo(0, 6);
    const moveA = thicknessMove(body, 'a', 0.25)!;
    expect(moveA[0]).toBeCloseTo(-0.1, 6);
    const shrink = thicknessMove(body, 'b', 0.1)!;
    expect(shrink[0]).toBeCloseTo(-0.05, 6);
    expect(thicknessMove(body, 'zzz', 0.2)).toBeNull();
  });
  it('gives a body with the gap the chip names after the move', () => {
    const m = thicknessMove(body, 'b', 0.3)!;
    const after = sharedWalls(home([space('a'), space('b', { x: 4.15 + m[0], z: m[1] })]))!;
    expect(after.bodies[0]!.thickness).toBeCloseTo(0.3, 6);
  });
});

describe('strip', () => {
  const h = home([space('a'), space('u', { placed: false, polygon: rect(2, 2) })]);
  const base = homePlan(h, 'l0');
  it('displayPose of an unplaced room is where the strip draws it, a pure translation', () => {
    const u = h.spaces.find((s) => s.id === 'u')!;
    const pose = displayPose(u, {}, base);
    const stripped = base.rooms.find((r) => r.spaceId === 'u')!;
    expect(pose.rotationY).toBe(0);
    expect(pose.x).toBeCloseTo(stripped.polygon[0]![0], 9);
    expect(pose.z).toBeCloseTo(stripped.polygon[0]![1], 9);
    expect(stripPoseOf(stripped.polygon, u.room.floorPolygon)).toEqual(pose);
    // A draft pose wins; a placed room uses its stored pose.
    expect(displayPose(u, { u: { x: 9, z: 9, rotationY: 1 } }, base)).toEqual({ x: 9, z: 9, rotationY: 1 });
    expect(displayPose(h.spaces[0]!, {}, base)).toEqual({ x: 0, z: 0, rotationY: 0 });
  });
  it('frozenStripPlan keeps still-unplaced rooms where the base drew them, even when the placed rooms move', () => {
    const moved = homePlan({ ...h, spaces: [space('a', { x: 10 }), h.spaces[1]!] } as HomeDetail, 'l0');
    const frozen = frozenStripPlan(base, moved);
    expect(moved.rooms.find((r) => r.spaceId === 'u')!.polygon).not.toEqual(base.rooms.find((r) => r.spaceId === 'u')!.polygon);
    expect(frozen.rooms.find((r) => r.spaceId === 'u')!.polygon).toEqual(base.rooms.find((r) => r.spaceId === 'u')!.polygon);
    expect(frozen.rooms.find((r) => r.spaceId === 'a')!.polygon[0]![0]).toBeCloseTo(10, 9);
  });
  it('the fit extent covers the strip and has a margin', () => {
    const e = placementFitExtent(base, 0, 0.5)!;
    const stripped = base.rooms.find((r) => r.spaceId === 'u')!;
    expect(e.maxX).toBeGreaterThanOrEqual(Math.max(...stripped.polygon.map((p) => p[0])) + 0.5 - 1e-9);
    expect(e.minX).toBeCloseTo(-0.5, 9);
  });
});

describe('small helpers', () => {
  it('ghostLevelId is the level below, else the one above', () => {
    const levels = [{ id: 'l1', sortOrder: 1 }, { id: 'l0', sortOrder: 0 }, { id: 'l2', sortOrder: 2 }];
    expect(ghostLevelId(levels, 'l1')).toBe('l0');
    expect(ghostLevelId(levels, 'l0')).toBe('l1');
    expect(ghostLevelId([{ id: 'only', sortOrder: 0 }], 'only')).toBeNull();
  });
  it('movedDistance is the centroid travel, rotation about the centroid costs nothing', () => {
    const poly = rect(4, 3);
    expect(movedDistance({ x: 0, z: 0, rotationY: 0 }, { x: 3, z: 4, rotationY: 0 }, poly)).toBeCloseTo(5, 9);
    const c = placementPivot(poly.map((p) => [p[0], p[1]] as Vec2));
    const turned: PlacementPose = { x: 0, z: 0, rotationY: deg(90) };
    const [hx, hz] = placementToHome(turned, c);
    expect(movedDistance({ x: 0, z: 0, rotationY: 0 }, { ...turned, x: c[0] - hx, z: c[1] - hz }, poly)).toBeCloseTo(0, 9);
  });
  it('pruneDraft keeps the poses whose base transform is unchanged', () => {
    const before = home([space('a'), space('b', { x: 5 }), space('u', { placed: false })]);
    const after = { ...before, updatedAt: 'u2', spaces: [space('a', { x: 0.3 }), space('b', { x: 5 }), space('u', { placed: true })] } as HomeDetail;
    const draft = { a: { x: 1, z: 0, rotationY: 0 }, b: { x: 5.1, z: 0, rotationY: 0 }, u: { x: 2, z: 2, rotationY: 0 }, gone: { x: 0, z: 0, rotationY: 0 } };
    const { kept, dropped } = pruneDraft(before, after, draft);
    expect(Object.keys(kept)).toEqual(['b']);
    expect(dropped).toBe(3);
  });
});

describe('placementFitExtent with the draft poses', () => {
  const base = home([space('a'), space('b', { x: 4.15 })]);
  const basePlan = homePlan(base, 'l0');
  const plain = placementFitExtent(basePlan, 0)!;

  it('is the base extent when the draft stays inside it, also for a room moved inwards', () => {
    const inside = homePlan(home([space('a'), space('b', { x: 4.0, z: 0.2 })]), 'l0');
    expect(placementFitExtent(basePlan, 0, 0.5, inside)).toEqual(plain);
  });

  it('grows past the margin where a draft room reaches beyond it, and only on that side', () => {
    const far = homePlan(home([space('a'), space('b', { x: 12 })]), 'l0');
    const grown = placementFitExtent(basePlan, 0, 0.5, far)!;
    expect(grown.maxX).toBeCloseTo(12 + 4 + 0.5, 9);
    expect(grown.minX).toBe(plain.minX);
    expect(grown.minZ).toBe(plain.minZ);
    expect(grown.maxZ).toBe(plain.maxZ);
  });
});

describe('normaliseRotation', () => {
  it('wraps to (-pi, pi] and leaves a plain angle alone', () => {
    expect(normaliseRotation(0.3)).toBe(0.3);
    expect(normaliseRotation(5 * Math.PI / 2)).toBeCloseTo(Math.PI / 2, 9);
    expect(normaliseRotation(-5 * Math.PI / 2)).toBeCloseTo(-Math.PI / 2, 9);
    expect(normaliseRotation(Math.PI)).toBe(Math.PI);
    expect(normaliseRotation(-Math.PI)).toBe(Math.PI);
    expect(normaliseRotation(2 * Math.PI)).toBe(0);
  });
});

describe('"Kaymalari duzelt" helpers', () => {
  const residual = (reason: PlacementAlignResidualReason, d: number | null, a = 'a', b = 'b', pairKey = `${a}:1|${b}:3`): PlacementAlignResidual => ({ pairKey, spaceIds: [a, b], wallIndexes: d === null ? null : [1, 3], d, reason });

  it('the big-move flag uses the engine thresholds (15 cm at the centroid, 1 degree)', () => {
    expect(alignMoveView({ spaceId: 'x', dx: ALIGN_BIG_MOVE_M, dz: 0, dRotationDeg: 0 }, 0).big).toBe(false);
    expect(alignMoveView({ spaceId: 'x', dx: ALIGN_BIG_MOVE_M + 0.001, dz: 0, dRotationDeg: 0 }, 0).big).toBe(true);
    expect(alignMoveView({ spaceId: 'x', dx: 0, dz: 0, dRotationDeg: ALIGN_BIG_TURN_DEG }, 0).big).toBe(false);
    expect(alignMoveView({ spaceId: 'x', dx: 0, dz: 0, dRotationDeg: -ALIGN_BIG_TURN_DEG - 0.01 }, 0).big).toBe(true);
  });

  it('every residual reason has its own text key', () => {
    const reasons: PlacementAlignResidualReason[] = ['NESTED', 'THICK', 'UNSOLVABLE', 'BOTH_FIXED', 'LIMIT', 'DOOR_OFFSET'];
    expect(Object.keys(ALIGN_RESIDUAL_KEY).sort()).toEqual([...reasons].sort());
    expect(new Set(Object.values(ALIGN_RESIDUAL_KEY)).size).toBe(reasons.length);
    expect(ALIGN_RESIDUAL_KEY.BOTH_FIXED).toBe('residualBothFixed');
    expect(ALIGN_RESIDUAL_KEY.LIMIT).toBe('residualLimit');
  });

  it('residual lines: one per room pair and reason; cm only for a gap and a door offset (at least 1)', () => {
    const lines = alignResidualLines([
      residual('THICK', 0.314),
      residual('THICK', 0.32, 'a', 'b', 'a:2|b:0'),
      residual('DOOR_OFFSET', -0.004, 'a', 'b', 'door:k'),
      residual('BOTH_FIXED', -0.02),
      residual('LIMIT', -0.3, 'b', 'c', 'b:1|c:3'),
      residual('UNSOLVABLE', -0.2, 'b', 'c', 'b:2|c:0'),
    ]);
    expect(lines).toEqual([
      { reason: 'THICK', spaceIds: ['a', 'b'], cm: 31 },
      { reason: 'DOOR_OFFSET', spaceIds: ['a', 'b'], cm: 1 },
      { reason: 'BOTH_FIXED', spaceIds: ['a', 'b'], cm: null },
      { reason: 'LIMIT', spaceIds: ['b', 'c'], cm: null },
      { reason: 'UNSOLVABLE', spaceIds: ['b', 'c'], cm: null },
    ]);
  });
});

describe('moveRoomPose (P3-4 S6: a dragged room carries its zones)', () => {
  it('moves the polygon, the label point and every zone polygon and label point with movePoint, and nothing else', () => {
    const room = {
      spaceId: 's', roomId: 'r', name: 'Salon', kind: 'ROOM', roomType: 'LIVING', polygon: rect(4, 3), labelPoint: [2, 1.5], area: 12, netArea: 12, invalid: false, placed: true, overlaps: false,
      zones: [{ id: 'z', name: 'Mutfak', roomType: 'KITCHEN', polygon: [[0, 0], [2, 0], [2, 3], [0, 3]], area: 6, labelPoint: [1, 1.5] }],
    } as unknown as PlanRoom;
    const from: PlacementPose = { x: 0, z: 0, rotationY: 0 }, to: PlacementPose = { x: 1.5, z: -0.5, rotationY: deg(90) };
    const moved = moveRoomPose(from, to, room);
    expect(moved.polygon).toEqual(room.polygon.map((p) => movePoint(from, to, p)));
    expect(moved.labelPoint).toEqual(movePoint(from, to, room.labelPoint!));
    expect(moved.zones[0]!.polygon).toEqual(room.zones[0]!.polygon.map((p) => movePoint(from, to, p)));
    expect(moved.zones[0]!.labelPoint).toEqual(movePoint(from, to, room.zones[0]!.labelPoint));
    expect(moved.zones[0]).toMatchObject({ id: 'z', name: 'Mutfak', area: 6 });
    expect(moved.name).toBe('Salon');
    expect(room.zones[0]!.polygon).toEqual([[0, 0], [2, 0], [2, 3], [0, 3]]);
    expect(moveRoomPose(from, to, { ...room, labelPoint: null, zones: [] }).labelPoint).toBeNull();
  });
});
