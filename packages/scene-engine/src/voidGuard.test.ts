import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { homeOf, LEVELS, meshBox, rect, space } from './roomStairTestKit';
import type { DollhouseSpace } from './homeDollhouse';
import { spaceVoids, type SpaceVoid } from './homeVoids';
import { VOID_GUARD_HEIGHT, voidGuards, type VoidGuardRoom } from './voidGuard';

/**
 * P3-6q S3: the gallery guard stands on the cut edges that lie inside an upper room. Gallery layout of homeDollhouseVoids.test.ts: a 6 x 4
 * tall room R (0..6 x 0..4, 5.6 m high) on L0 and an upper room U (5 x 4, home x -2.6..2.4) over 40 % of it on L1: the cut is x 0..2.4,
 * its only edge off U's boundary is x = 0 (4 m long), and U's floor lies at x < 0 there.
 */

type Over = Partial<Omit<DollhouseSpace, 'room'>> & { room?: Partial<DollhouseSpace['room']> };
const at = (id: string, levelId: string, w: number, d: number, x: number, z: number, over: Over = {}): DollhouseSpace =>
  space(id, levelId, { x, z, ...over, room: { name: id, floorPolygon: rect(w, d), ...(over.room ?? {}) } });

const R = at('R', 'L0', 6, 4, 0, 0, { room: { ceilingHeight: 5.6 } });
const U = at('U', 'L1', 5, 4, -2.6, 0);
const B = at('B', 'L1', 4, 4, -6.6, 0);
const FLOOR_Y = 2.8;
const U_ROOM: VoidGuardRoom = { id: 'U', levelId: 'L1', floorY: FLOOR_Y, polygon: [[-2.6, 0], [2.4, 0], [2.4, 4], [-2.6, 4]] };

const gallery = () => homeOf([R, U, B], [], LEVELS.slice(0, 2));

const len = (pts: readonly Vec2[]): number => pts.reduce((s, p, i) => (i === 0 ? 0 : s + Math.hypot(p[0] - pts[i - 1]![0], p[1] - pts[i - 1]![1])), 0);
/** A synthetic void with one cut in the room 'Q' of level L1. */
const voidWith = (...rings: Vec2[][]): SpaceVoid => ({
  id: 'SPACE:T:L1', levelId: 'L1', lowerLevelId: 'L0', spaceId: 'T',
  rings, cuts: [{ spaceId: 'Q', rings, area: 1 }],
});
const room = (polygon: Vec2[], floorY = 3): VoidGuardRoom => ({ id: 'Q', levelId: 'L1', floorY, polygon });
const BIG: Vec2[] = [[0, 0], [6, 0], [6, 6], [0, 6]];

describe('voidGuards: the gallery layout', () => {
  const voids = spaceVoids(gallery()).voids;
  const guards = voidGuards(voids, [U_ROOM]);

  it('is one guard for the one cut, standing in the upper room', () => {
    expect(voids).toHaveLength(1);
    expect(guards).toHaveLength(1);
    expect(guards[0]).toMatchObject({ voidId: 'SPACE:R:L1', spaceId: 'U', levelId: 'L1' });
  });

  it('has one run along the cut edge inside the room, as long as that edge', () => {
    const { runs } = guards[0]!;
    expect(runs).toHaveLength(1);
    expect(runs[0]!.every((p) => Math.abs(p[0]) < 1e-9)).toBe(true);
    expect(len(runs[0]!)).toBeCloseTo(4, 6);
    expect(runs[0]!.map((p) => p[1]).sort((a, b) => a - b)).toEqual([0, 4]);
  });

  it('has no run along the upper room\'s own boundary edges', () => {
    for (const run of guards[0]!.runs) for (const p of run) expect(Math.abs(p[0] - 2.4) > 1e-6 || Math.abs(p[1] - 2) > 1e-6).toBe(true);
    // The three edges z = 0, z = 4 and x = 2.4 of the cut are U's boundary: no run point lies on x = 2.4.
    expect(guards[0]!.runs.flat().some((p) => Math.abs(p[0] - 2.4) < 1e-6)).toBe(false);
  });

  it('stands at the room floor, VOID_GUARD_HEIGHT high, set back 0.05 m from the hole edge onto the remaining floor', () => {
    expect(VOID_GUARD_HEIGHT).toBe(1.1);
    const b = meshBox(guards[0]!.mesh);
    expect(b.y0).toBeCloseTo(FLOOR_Y, 6);
    expect(b.y1).toBeCloseTo(FLOOR_Y + VOID_GUARD_HEIGHT, 6);
    // The hole is at x > 0; the remaining floor at x < 0. The rail is centred 0.05 m back; nothing reaches the hole edge.
    expect(b.x1).toBeLessThan(0);
    expect((b.x0 + b.x1) / 2).toBeCloseTo(-0.05, 2);
    // Along the edge: from z = 0 to z = 4 (the end posts are centred on the ends).
    expect(b.z0).toBeGreaterThan(-0.05);
    expect(b.z1).toBeLessThan(4.05);
  });

  it('takes a height option', () => {
    const b = meshBox(voidGuards(voids, [U_ROOM], { height: 1.3 })[0]!.mesh);
    expect(b.y1).toBeCloseTo(FLOOR_Y + 1.3, 6);
  });

  it('a room not in the list, or one on another level, gets no guard', () => {
    expect(voidGuards(voids, [])).toEqual([]);
    expect(voidGuards(voids, [{ ...U_ROOM, id: 'B' }])).toEqual([]);
  });
});

describe('voidGuards: run rules', () => {
  it('an L-shaped cut gives one run with corners, only on the interior edges', () => {
    const l: Vec2[] = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 6]];
    const g = voidGuards([voidWith(l)], [room(BIG)]);
    expect(g).toHaveLength(1);
    expect(g[0]!.runs).toHaveLength(1);
    expect(g[0]!.runs[0]).toEqual([[4, 0], [4, 2], [2, 2], [2, 4], [0, 6]]);
    expect(len(g[0]!.runs[0]!)).toBeCloseTo(6 + Math.hypot(2, 2), 6);
  });

  it('a cut that touches the room boundary on three sides has only the interior side', () => {
    const g = voidGuards([voidWith([[0, 0], [3, 0], [3, 6], [0, 6]])], [room(BIG)]);
    expect(g[0]!.runs).toEqual([[[3, 0], [3, 6]]]);
  });

  it('two interior edges round a ring corner join into one run even when the ring starts inside it', () => {
    const notch: Vec2[] = [[4, 1], [6, 1], [6, 6], [4, 6]];
    // (4,1)-(6,1) and (4,6)-(4,1) are interior, the other two lie on the room's boundary: one run over the first ring vertex.
    const g = voidGuards([voidWith(notch)], [room(BIG)]);
    expect(g[0]!.runs).toEqual([[[4, 6], [4, 1], [6, 1]]]);
  });

  it('drops a run shorter than 0.30 m and keeps one of 0.40 m', () => {
    const tiny: Vec2[] = [[0, 1], [0.05, 1], [0.05, 1.1], [0, 1.1]];
    expect(voidGuards([voidWith(tiny)], [room(BIG)])).toEqual([]);
    const ok: Vec2[] = [[0, 1], [0.1, 1], [0.1, 1.2], [0, 1.2]];
    const g = voidGuards([voidWith(ok)], [room(BIG)]);
    expect(g).toHaveLength(1);
    expect(len(g[0]!.runs[0]!)).toBeCloseTo(0.4, 6);
  });

  it('a cut wholly inside the room is guarded all round: one closed run', () => {
    const g = voidGuards([voidWith([[2, 1], [4, 1], [4, 3], [2, 3]])], [room(BIG)]);
    expect(g[0]!.runs).toHaveLength(1);
    const run = g[0]!.runs[0]!;
    expect(run[0]).toEqual(run[run.length - 1]);
    expect(len(run)).toBeCloseTo(8, 6);
    const b = meshBox(g[0]!.mesh);
    // Set back onto the floor all round: the rail loop is 5 cm outside the hole.
    expect(b.x0).toBeLessThan(2 - 0.04);
    expect(b.x1).toBeGreaterThan(4 + 0.04);
  });

  it('a ring given clockwise is guarded on the same side (the floor side)', () => {
    const cw: Vec2[] = [[0, 6], [3, 6], [3, 0], [0, 0]];
    const g = voidGuards([voidWith(cw)], [room(BIG)]);
    const b = meshBox(g[0]!.mesh);
    expect(b.x0).toBeGreaterThan(3);
  });

  it('a cut edge within 2 cm of the boundary counts as the boundary (a wall)', () => {
    const near: Vec2[] = [[0, 0], [5.985, 0], [5.985, 6], [0, 6]];
    // x = 5.985 is 1.5 cm from the room's x = 6 edge: a wall; the other three are on the boundary too.
    expect(voidGuards([voidWith(near)], [room(BIG)])).toEqual([]);
  });

  describe('an edge with void on both sides is not guarded', () => {
    const A: Vec2[] = [[1, 1], [3, 1], [3, 3], [1, 3]];
    const B: Vec2[] = [[3, 1], [5, 1], [5, 3], [3, 3]];
    const onSeam = (run: readonly Vec2[]) => run.some((p, i) => i > 0 && p[0] === 3 && run[i - 1]![0] === 3);

    it('two voids side by side in one room: no run on the shared edge, the open sides are guarded', () => {
      const g = voidGuards([voidWith(A), { ...voidWith(B), id: 'SPACE:T2:L1', spaceId: 'T2' }], [room(BIG)]);
      expect(g.map((x) => x.voidId)).toEqual(['SPACE:T:L1', 'SPACE:T2:L1']);
      for (const x of g) {
        expect(x.runs).toHaveLength(1);
        expect(x.runs.some(onSeam)).toBe(false);
        expect(len(x.runs[0]!)).toBeCloseTo(6, 6);
      }
    });

    it('a cut given as two pieces that share a seam (a hole split open): no run on the seam', () => {
      const g = voidGuards([voidWith(A, B)], [room(BIG)]);
      expect(g).toHaveLength(1);
      expect(g[0]!.runs).toHaveLength(2);
      expect(g[0]!.runs.some(onSeam)).toBe(false);
      expect(g[0]!.runs.reduce((sum, r) => sum + len(r), 0)).toBeCloseTo(12, 6);
    });

    it('a seam that is only part of an edge: the rest of the edge keeps its rail', () => {
      const tall: Vec2[] = [[3, 1], [5, 1], [5, 2], [3, 2]];
      const g = voidGuards([voidWith(A, tall)], [room(BIG)]);
      // A's edge x = 3 (z 1..3) is shared with `tall` for z 1..2 only: z 2..3 is open on one side and guarded.
      expect(g[0]!.runs).toHaveLength(2);
      expect(g[0]!.runs).toContainEqual([[3, 2], [3, 3], [1, 3], [1, 1], [3, 1]]);
    });
  });

  it('no voids, a void without cuts and a cut with no rings give []', () => {
    expect(voidGuards([], [room(BIG)])).toEqual([]);
    expect(voidGuards([{ ...voidWith([[0, 0], [1, 0], [1, 1]]), cuts: [] }], [room(BIG)])).toEqual([]);
    expect(voidGuards([voidWith()], [room(BIG)])).toEqual([]);
  });

  it('is deterministic: the same output twice, whatever the order of the rooms; voids keep their order', () => {
    const a = voidWith([[2, 1], [4, 1], [4, 3], [2, 3]]);
    const b: SpaceVoid = { ...voidWith([[0, 0], [3, 0], [3, 4], [0, 4]]), id: 'SPACE:T2:L1', spaceId: 'T2' };
    const rooms = [room(BIG), { ...room(BIG), id: 'Z' }];
    const x = voidGuards([a, b], rooms);
    expect(x.map((g) => g.voidId)).toEqual(['SPACE:T:L1', 'SPACE:T2:L1']);
    expect(voidGuards([a, b], [...rooms].reverse())).toEqual(x);
    expect(voidGuards([a, b], rooms)).toEqual(x);
  });
});
