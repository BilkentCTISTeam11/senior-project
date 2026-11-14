import { describe, expect, it } from 'vitest';
import { type RaisedArea, type RoomStructure, type Vec2 } from '@keyif/scene-schema';
import { footprintCorners, convexPolygonsOverlap, footprintInsidePolygon, type Footprint } from './geometry';
import {
  FLOOR_PLACEMENT,
  createLevelIndex,
  levelOfFootprint,
  resolveFloorPlacement,
  type FloorPlacement,
  type FloorPlacementInput,
} from './floorPlacement';
import { EDGE_TOL, floorElevationAt, footprintTouchesBothLevels, reachesInto, validateRaisedAreas } from './raisedAreas';
import { MANY_CAPS, L_ROOM, RECT_5X4, rectArea, room as stepRoom } from './areaTestKit';
import { wallProjection, SNAP_INSET } from './snap';
import { structureCorners, isHangingWall } from './structures';

// ---------------------------------------------------------------------------------------------------------------------
// Helpers

const R6X4: Vec2[] = [[0, 0], [6, 0], [6, 4], [0, 4]];
const rect = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const polyArea = (id: string, pts: Vec2[], elevation: number, extra: Partial<RaisedArea> = {}): RaisedArea => {
  const xs = pts.map((p) => p[0]);
  const zs = pts.map((p) => p[1]);
  return {
    id,
    x: Math.min(...xs),
    z: Math.min(...zs),
    width: Math.max(...xs) - Math.min(...xs),
    depth: Math.max(...zs) - Math.min(...zs),
    elevation,
    polygon: pts,
    ...extra,
  };
};
const column = (id: string, x: number, z: number, size: number): RoomStructure => ({
  id, kind: 'COLUMN', shape: 'RECT', x, z, width: size, depth: size, rotationY: 0,
});
const fp = (cx: number, cz: number, width = 1, depth = 1, rotationY = 0): Footprint => ({ cx, cz, width, depth, rotationY });

type TestRoom = FloorPlacementInput['room'];
const mkRoom = (areas: RaisedArea[], floorPolygon: Vec2[] = R6X4, structures?: RoomStructure[]): TestRoom => ({
  floorPolygon,
  raisedAreas: areas,
  ...(structures ? { structures } : {}),
});
const run = (room: TestRoom, footprint: Footprint, extra: Partial<FloorPlacementInput> = {}): FloorPlacement =>
  resolveFloorPlacement({ room, footprint, ...extra });

/** A podium on the right half of the 6 x 4 room (edge at x = 3). */
const PODIUM = rectArea('P', 3, 0, 3, 4, 0.15);
const podiumRoom = mkRoom([PODIUM]);

const valid = (r: TestRoom) =>
  validateRaisedAreas({ floorPolygon: r.floorPolygon, ceilingHeight: 2.7, raisedAreas: r.raisedAreas }, MANY_CAPS).length === 0;

/** Small seeded generator (mulberry32): a failure reproduces. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as object)) deepFreeze(v);
  }
  return o;
}

/** A random valid room: 0 to 6 areas in several layouts (rectangles, touching strips, rings, diagonals, equal-height pairs, L room). */
function genRoom(r: () => number): TestRoom {
  for (;;) {
    const u = (a: number, b: number) => a + (b - a) * r();
    const kind = Math.floor(r() * 9);
    let floorPolygon = R6X4;
    let areas: RaisedArea[] = [];
    const e = () => Math.round(u(0.08, 0.45) * 100) / 100;
    const cm = (v: number) => Math.round(v * 100) / 100;
    if (kind === 1) {
      const x0 = cm(u(0.4, 3.4)), z0 = cm(u(0, 1.5));
      areas = [rectArea('a', x0, z0, cm(u(1, 2.5)), cm(u(1.5, 4 - z0)), e())];
    } else if (kind === 2) {
      const s = cm(u(2, 4));
      const e1 = e();
      const e2 = cm(e1 + u(0.05, 0.2));
      areas = [rectArea('a', 1, 0.5, cm(s - 1), 3, e1), rectArea('b', s, 0.5, cm(5.5 - s), 3, e2)];
    } else if (kind === 3) {
      const hx = cm(u(1.2, 3.2)), hz = cm(u(0.9, 1.6));
      areas = [
        polyArea('ring', rect(0.4, 0.4, 5.6, 3.6), 0.2, {
          holes: [rect(hx, hz, cm(hx + u(0.8, 1.8)), cm(hz + u(0.8, 1.4)))],
        }),
      ];
    } else if (kind === 4) {
      areas = [rectArea('s1', 2, 0, 2, 4, 0.15), rectArea('s2', 4, 0, 2, 4, 0.3)];
    } else if (kind === 5) {
      const k = cm(u(0.5, 1.5));
      areas = [polyArea('d', [[3, 0], [6, 0], [6, 4], [cm(3 + k), 4]], e())];
    } else if (kind === 6) {
      areas = [rectArea('x', 0.5, 0.5, 1.5, 3, 0.15), rectArea('y', 3.5, 0.5, 2, 3, 0.15)];
    } else if (kind === 7) {
      floorPolygon = L_ROOM;
      areas = [rectArea('l', 0.5, 0.5, 2, 3, e())];
    } else if (kind === 8) {
      areas = [
        polyArea('n', [[3, 0], [6, 0], [6, 4], [4.5, 4], [4.5, 2], [3, 2]], e()),
        rectArea('m', 0.4, 0.4, 1.5, 1.5, cm(e() + 0.3)),
      ];
    }
    const structures = r() < 0.3 ? [column('c', cm(u(0.5, 5.5)), cm(u(0.5, 3.5)), 0.4)] : undefined;
    const room = mkRoom(areas, floorPolygon, structures);
    if (valid(room)) return room;
  }
}

function genFootprint(r: () => number): Footprint {
  const u = (a: number, b: number) => a + (b - a) * r();
  const q = r();
  const rotationY = q < 0.5 ? 0 : q < 0.75 ? Math.PI / 2 : u(0, Math.PI);
  return fp(u(0.3, 5.7), u(0.3, 3.7), u(0.3, 1.5), u(0.3, 1.5), rotationY);
}

const hasHoles = (room: TestRoom) => room.raisedAreas.some((a) => (a.holes?.length ?? 0) > 0);
const elevationOf = (room: TestRoom, id: string | null) => (id === null ? 0 : room.raisedAreas.find((a) => a.id === id)!.elevation);
const same = (a: number, b: number) => Object.is(a, b);
const CASES = Number(process.env.LV8H_CASES ?? 500);
const moved = (f: Footprint, p: Vec2): Footprint => ({ ...f, cx: p[0], cz: p[1] });

// ---------------------------------------------------------------------------------------------------------------------

describe('LV-8h constants', () => {
  it('are the decided values', () => {
    expect(FLOOR_PLACEMENT.EDGE_TOL).toBe(0.002);
    expect(FLOOR_PLACEMENT.EDGE_TOL).toBe(EDGE_TOL);
    expect(FLOOR_PLACEMENT.MAGNET_RANGE).toBe(0.03);
    expect(FLOOR_PLACEMENT.FLUSH_INSET).toBe(0.0005);
    expect(FLOOR_PLACEMENT.FLUSH_INSET).toBe(SNAP_INSET);
    expect(FLOOR_PLACEMENT.HINT_BAND).toBe(0.05);
  });
});

describe('fixed cases A1-A21', () => {
  it('A1 flat room: FLAT, the input numbers verbatim', () => {
    const f = fp(2.123456789, 1.987654321);
    const r = run(mkRoom([]), f);
    expect(r).toEqual({ y: 0, position: [2.123456789, 1.987654321], levelId: null, reason: 'FLAT' });
    expect(same(r.position[0], f.cx) && same(r.position[1], f.cz)).toBe(true);
  });

  it('A2 single step: flush then pushed 1 cm / 10 cm / past -> held, held, STEPPED_UP', () => {
    const from: Vec2 = [2.0, 2];
    const flush = run(podiumRoom, fp(2.5, 2), { from, previous: { levelId: null } });
    expect(flush.reason).toBe('ON_LEVEL'); // right face exactly at the edge
    for (const cx of [2.51, 2.6]) {
      const r = run(podiumRoom, fp(cx, 2), { from, previous: { levelId: null } });
      expect(r).toMatchObject({ reason: 'SNAPPED_TO_EDGE', levelId: null, y: 0, edge: { areaId: 'P' } });
      expect(r.position).toEqual([3 - 0.5 - FLOOR_PLACEMENT.FLUSH_INSET, 2]);
    }
    const up = run(podiumRoom, fp(3.5, 2), { from, previous: { levelId: null } });
    expect(up).toMatchObject({ reason: 'STEPPED_UP', levelId: 'P', y: 0.15 });
    expect(up.position).toEqual([3.5, 2]);
  });

  it('A3 push up refused: the upper strip is narrower than the footprint -> held on its side, never STEPPED_UP, no teleport', () => {
    const strip = mkRoom([rectArea('S', 3, 0, 1, 4, 0.15)]);
    for (const cx of [3.2, 3.5, 3.8]) {
      const r = run(strip, fp(cx, 2, 1.2, 1), { from: [2, 2], previous: { levelId: null } });
      expect(r.reason).toBe('SNAPPED_TO_EDGE');
      expect(r.levelId).toBeNull();
      expect(r.position[0]).toBeLessThan(3); // the side it came from, not across the strip
    }
    // from the other side: held on that side
    const back = run(strip, fp(3.5, 2, 1.2, 1), { from: [5, 2], previous: { levelId: null } });
    expect(back.position[0]).toBeGreaterThan(4);
    // a free position beyond the strip is reached by the pointer: no tunnelling check needed (B2)
    expect(run(strip, fp(5, 2, 1.2, 1), { from: [2, 2], previous: { levelId: null } }).reason).toBe('ON_LEVEL');
  });

  it('A4 step down: held on the upper level, then STEPPED_DOWN when fully off', () => {
    const held = run(podiumRoom, fp(3.4, 2), { from: [3.5, 2], previous: { levelId: 'P' } });
    expect(held).toMatchObject({ reason: 'SNAPPED_TO_EDGE', levelId: 'P', y: 0.15 });
    expect(held.position[0]).toBeCloseTo(3.5005, 9);
    const down = run(podiumRoom, fp(2.5, 2), { from: [3.5, 2], previous: { levelId: 'P' } });
    expect(down).toMatchObject({ reason: 'STEPPED_DOWN', levelId: null, y: 0 });
  });

  it('A5 ring: hole fits the floor, band fits the ring level, over the hole edge is held (both sides)', () => {
    const ring = polyArea('ring', rect(0.4, 0.4, 5.6, 3.6), 0.3, { holes: [rect(2, 1, 4, 3)] });
    const r = mkRoom([ring]);
    expect(run(r, fp(3, 2))).toMatchObject({ levelId: null, y: 0, reason: 'ON_LEVEL' });
    expect(run(r, fp(1, 2))).toMatchObject({ levelId: 'ring', y: 0.3, reason: 'ON_LEVEL' });
    const heldOnBand = run(r, fp(2.2, 2), { from: [1, 2], previous: { levelId: 'ring' } });
    expect(heldOnBand).toMatchObject({ levelId: 'ring', y: 0.3, reason: 'SNAPPED_TO_EDGE', edge: { areaId: 'ring', ring: 1 } });
    expect(heldOnBand.position[0]).toBeCloseTo(2 - 0.5 - 0.0005, 9);
    const heldInHole = run(r, fp(2.2, 2), { from: [3, 2], previous: { levelId: null } });
    expect(heldInHole).toMatchObject({ levelId: null, y: 0, reason: 'SNAPPED_TO_EDGE', edge: { areaId: 'ring', ring: 1 } });
    expect(heldInHole.position[0]).toBeCloseTo(2 + 0.5 + 0.0005, 9);
  });

  it('A6 three levels (0 / 0.15 / 0.30) up and down in sequence; a shared edge holds the level it came from', () => {
    const r = mkRoom([rectArea('s1', 2, 0, 2, 4, 0.15), rectArea('s2', 4, 0, 2, 4, 0.3)]);
    let prev: string | null = null;
    let at: Vec2 = [1, 2];
    const seq: string[] = [];
    for (const cx of [1, 1.7, 2.5, 3, 3.5, 4.3, 5, 5.5, 4.6, 4.2, 3.5, 2.6, 1.5]) {
      const x = run(r, fp(cx, 2), { from: at, previous: { levelId: prev } });
      if (x.levelId !== prev) seq.push(`${x.reason}:${x.levelId}:${x.y}`);
      prev = x.levelId;
      at = x.position;
    }
    expect(seq).toEqual([
      'STEPPED_UP:s1:0.15',
      'STEPPED_UP:s2:0.3',
      'STEPPED_DOWN:s1:0.15',
      'STEPPED_DOWN:null:0',
    ]);
    // straddling the shared edge from s1 stays on s1
    const edge = run(r, fp(4.0, 2), { from: [3.3, 2], previous: { levelId: 's1' } });
    expect(edge).toMatchObject({ levelId: 's1', y: 0.15, reason: 'SNAPPED_TO_EDGE' });
    expect(edge.position[0]).toBeCloseTo(3.4995, 9);
  });

  it('A7 diagonal edge, rotated footprint', () => {
    const diag = mkRoom([polyArea('D', [[3, 0], [6, 0], [6, 4], [4, 4]], 0.15)]);
    const f = fp(3.4, 2, 0.8, 0.6, 0.3);
    expect(footprintTouchesBothLevels(diag, f)).toBe(true);
    const r = run(diag, f, { from: [2, 2], previous: { levelId: null } });
    expect(r).toMatchObject({ reason: 'SNAPPED_TO_EDGE', levelId: null, y: 0 });
    expect(footprintTouchesBothLevels(diag, moved(f, r.position))).toBe(false);
    expect(levelOfFootprint(diag, moved(f, r.position)).levelId).toBeNull();
    // and up
    const up = run(diag, fp(5, 2, 0.8, 0.6, 0.3), { from: [2, 2], previous: { levelId: null } });
    expect(up).toMatchObject({ reason: 'STEPPED_UP', levelId: 'D' });
  });

  it('A8 observedBaseY only breaks ties: 0.15 +/- 0.05 chooses the podium when it fits, a 0.5 m hint is ignored, nothing moves', () => {
    for (const hint of [0.15, 0.2, 0.1, 0.5]) {
      const r = run(podiumRoom, fp(4, 2), { observedBaseY: hint });
      expect(r).toMatchObject({ levelId: 'P', y: 0.15, reason: 'ON_LEVEL', position: [4, 2] });
    }
    // two areas that both fit by the 5 mm overlap tolerance: the hint decides
    const twin = mkRoom([rectArea('hi', 1, 1, 2, 2, 0.3), rectArea('lo', 1.004, 1, 2, 2, 0.15)]);
    expect(run(twin, fp(2, 2), { observedBaseY: 0.15 }).levelId).toBe('lo');
    expect(run(twin, fp(2, 2), { observedBaseY: 0.3 }).levelId).toBe('hi');
  });

  it('A9 BLOCKED_STRADDLE without previous or from: input unchanged, the lower level; budget decides small slides', () => {
    const f = fp(2.6, 2); // 10 cm over the edge
    const r = run(podiumRoom, f);
    expect(r).toMatchObject({ reason: 'BLOCKED_STRADDLE', levelId: null, y: 0, position: [2.6, 2] });
    // a straddler whose centre is on the podium still gets the LOWER level (nothing lifted)
    expect(run(podiumRoom, fp(3.2, 2))).toMatchObject({ reason: 'BLOCKED_STRADDLE', levelId: null, y: 0 });
    // the small automatic slide of a new item: 1 cm over fits the 3 cm budget, 10 cm does not
    const small = run(podiumRoom, fp(2.51, 2), { slideBudget: FLOOR_PLACEMENT.MAGNET_RANGE });
    expect(small.reason).toBe('SNAPPED_TO_EDGE');
    expect(run(podiumRoom, f, { slideBudget: FLOOR_PLACEMENT.MAGNET_RANGE }).reason).toBe('BLOCKED_STRADDLE');
  });

  it('A10 BLOCKED_WALL (between a wall and a riser, 1 cm too narrow) and BLOCKED_COLUMN', () => {
    const narrow = mkRoom([rectArea('P', 1, 0, 5, 4, 0.15)]);
    const wall = run(narrow, fp(0.6, 2, 1.01, 1), { from: [0.5, 2], previous: { levelId: null } });
    expect(wall).toMatchObject({ reason: 'BLOCKED_WALL', levelId: null, y: 0, position: [0.6, 2] });
    const col = column('c', 2, 2, 0.5);
    const colRoom = mkRoom([PODIUM], R6X4, [col]);
    const f = fp(3.2, 2, 1.2, 1);
    const blocked = run(colRoom, f, { from: [2.6, 3.5], previous: { levelId: null } });
    expect(blocked).toMatchObject({ reason: 'BLOCKED_COLUMN', levelId: null, y: 0, position: [3.2, 2] });
    // A11 rug: only the room outline blocks, so the same move slides
    const rug = run(colRoom, f, { from: [2.6, 3.5], previous: { levelId: null }, ignoreStructures: true });
    expect(rug).toMatchObject({ reason: 'SNAPPED_TO_EDGE', levelId: null });
  });

  it('A12 modular set (L shape): one level or nothing; moved rigidly', () => {
    const p1 = fp(4, 1, 1, 1);
    const p2 = fp(5, 2, 1, 1);
    const bounding = fp(4.5, 1.5, 2, 2);
    expect(run(podiumRoom, bounding, { parts: [p1, p2] })).toMatchObject({ levelId: 'P', y: 0.15, reason: 'ON_LEVEL' });
    // p1 on the floor, p2 on the podium: slid as one onto the floor next to the edge
    const q1 = fp(2.5, 1, 1, 1);
    const q2 = fp(3.5, 2, 1, 1);
    const b2 = fp(3, 1.5, 2, 2);
    const r = run(podiumRoom, b2, { parts: [q1, q2], from: [1.5, 1.5] });
    expect(r.reason).toBe('SNAPPED_TO_EDGE');
    expect(r.levelId).toBeNull();
    const dx = r.position[0] - b2.cx;
    const dz = r.position[1] - b2.cz;
    expect(dz).toBe(0);
    for (const q of [q1, q2]) {
      const m = { ...q, cx: q.cx + dx, cz: q.cz + dz };
      expect(levelOfFootprint(podiumRoom, m).levelId).toBeNull();
      expect(footprintTouchesBothLevels(podiumRoom, m)).toBe(false);
    }
    // a set that spans both levels without a way out keeps no level: budget 0 -> BLOCKED_STRADDLE at the lower level
    expect(run(podiumRoom, b2, { parts: [q1, q2] })).toMatchObject({ reason: 'BLOCKED_STRADDLE', levelId: null, y: 0 });
  });

  it('A13 two disjoint areas of equal height are two levels', () => {
    const r = mkRoom([rectArea('X', 0.5, 0.5, 1.5, 3, 0.15), rectArea('Y', 3.5, 0.5, 2, 3, 0.15)]);
    expect(run(r, fp(4.5, 2))).toMatchObject({ levelId: 'Y', y: 0.15 });
    expect(run(r, fp(1.2, 2))).toMatchObject({ levelId: 'X', y: 0.15 });
    expect(run(r, fp(2.7, 2))).toMatchObject({ levelId: null, y: 0 });
    const hop = run(r, fp(4.5, 2), { previous: { levelId: 'X' }, from: [1.2, 2] });
    expect(hop.levelId).toBe('Y');
    expect(hop.reason).toBe('ON_LEVEL'); // equal heights are no step: the new level id is kept
  });

  it('A14 corner of an edge and a wall: both flush, nothing overlaps (C1)', () => {
    const f = fp(2.48, 0.5); // z face on the wall z = 0, 2 cm from the riser at x = 3
    const r = run(podiumRoom, f, { attract: true });
    expect(r.reason).toBe('SNAPPED_TO_EDGE');
    expect(r.position[0]).toBeCloseTo(2.4995, 9);
    expect(r.position[1]).toBe(0.5);
    expect(footprintInsidePolygon(footprintCorners(moved(f, r.position)), R6X4)).toBe(true);
    expect(footprintTouchesBothLevels(podiumRoom, moved(f, r.position))).toBe(false);
  });

  it('A15 concave notch in a polygon area', () => {
    const notch = mkRoom([polyArea('N', [[3, 0], [6, 0], [6, 4], [4.5, 4], [4.5, 2], [3, 2]], 0.15)]);
    expect(run(notch, fp(3.6, 3))).toMatchObject({ levelId: null }); // inside the notch: floor
    const f = fp(4.3, 3); // crosses the notch's inner wall at x = 4.5
    expect(footprintTouchesBothLevels(notch, f)).toBe(true);
    const r = run(notch, f, { from: [3.6, 3], previous: { levelId: null } });
    expect(r).toMatchObject({ reason: 'SNAPPED_TO_EDGE', levelId: null });
    expect(r.position[0]).toBeCloseTo(4.5 - 0.5 - 0.0005, 9);
  });

  it('A16 a ring hole bigger than the footprint fits the floor; one smaller than it is a straddle', () => {
    const ring = mkRoom([polyArea('ring', rect(0.4, 0.4, 5.6, 3.6), 0.3, { holes: [rect(2, 1, 4, 3)] })]);
    expect(run(ring, fp(3, 2, 1, 1)).levelId).toBeNull();
    expect(run(ring, fp(3, 2, 2.5, 2.5))).toMatchObject({ reason: 'BLOCKED_STRADDLE', levelId: null, y: 0 });
  });

  it('A17 a podium strip narrower than the footprint: both candidates exist, `from` decides, no oscillation', () => {
    const strip = mkRoom([rectArea('S', 2.5, 0, 1, 4, 0.15)]);
    const f = fp(3, 2, 1.4, 1);
    const left = run(strip, f, { from: [1.5, 2], previous: { levelId: null } });
    const right = run(strip, f, { from: [4.5, 2], previous: { levelId: null } });
    expect(left.position[0]).toBeLessThan(2.5);
    expect(right.position[0]).toBeGreaterThan(3.5);
    // repeating from the held position gives the same answer (no oscillation)
    expect(run(strip, f, { from: left.position, previous: { levelId: null } })).toEqual(left);
    // without a side (no from) and no budget it is blocked
    expect(run(strip, f).reason).toBe('BLOCKED_STRADDLE');
  });

  it('A18 touching areas of equal height: the seam is flagged (straddle) but attracts no magnet', () => {
    const seam = mkRoom([rectArea('U', 2, 0.5, 1.5, 3, 0.15), rectArea('V', 3.5, 0.5, 1.5, 3, 0.15)]);
    const f = fp(3.5, 2);
    expect(footprintTouchesBothLevels(seam, f)).toBe(true);
    const r = run(seam, f, { from: [2.6, 2], previous: { levelId: 'U' } });
    expect(r).toMatchObject({ reason: 'SNAPPED_TO_EDGE', levelId: 'U' });
    expect(r.position[0]).toBeCloseTo(3.0 - 0.0005, 9);
    // a magnet drop 2 cm from the seam does nothing
    expect(run(seam, fp(2.98, 2), { attract: true })).toMatchObject({ reason: 'ON_LEVEL', levelId: 'U', position: [2.98, 2] });
  });

  it('A19 a previous level that is gone is treated as absent', () => {
    const r = run(podiumRoom, fp(1.5, 2), { previous: { levelId: 'ghost' } });
    expect(r.reason).toBe('ON_LEVEL');
    const s = run(podiumRoom, fp(2.6, 2), { previous: { levelId: 'ghost' } });
    expect(s.reason).toBe('BLOCKED_STRADDLE'); // no usable previous, no from: budget 0
  });

  it('A20 the magnet never beats a wall: flush to a wall that opposes the shift, the corner stays a corner', () => {
    // a diagonal riser whose pull has a component toward the top wall z = 4
    const diag = mkRoom([polyArea('Q', [[2, 0], [6, 0], [6, 4], [1, 4]], 0.15)]);
    const e = { start: [1, 4] as Vec2, end: [2, 0] as Vec2 };
    const len = Math.hypot(1, 4);
    const dir: Vec2 = [(e.end[0] - e.start[0]) / len, (e.end[1] - e.start[1]) / len];
    const face = { index: 0, start: e.start, end: e.end, length: len, dir, inwardNormal: [dir[1], -dir[0]] as Vec2 };
    const flushItem = fp(0.77939, 3.8, 0.4, 0.4);
    const gap = wallProjection(flushItem.cx, flushItem.cz, flushItem, face).gap;
    expect(gap).toBeGreaterThan(FLOOR_PLACEMENT.FLUSH_INSET);
    expect(gap).toBeLessThanOrEqual(FLOOR_PLACEMENT.MAGNET_RANGE);
    const r = run(diag, flushItem, { attract: true });
    expect(r.reason).toBe('ON_LEVEL');
    expect(r.position).toEqual([0.77939, 3.8]);
    // 10 cm off the wall the same pull applies
    const free = fp(0.80439, 3.7, 0.4, 0.4);
    expect(run(diag, free, { attract: true }).reason).toBe('SNAPPED_TO_EDGE');
  });

  it('A21 the magnet attracts from the upper side too', () => {
    const r = run(podiumRoom, fp(3.52, 2), { attract: true });
    expect(r).toMatchObject({ reason: 'SNAPPED_TO_EDGE', levelId: 'P', y: 0.15, edge: { areaId: 'P' } });
    expect(r.position[0]).toBeCloseTo(3.5005, 9);
    const lower = run(podiumRoom, fp(2.48, 2), { attract: true });
    expect(lower).toMatchObject({ reason: 'SNAPPED_TO_EDGE', levelId: null, y: 0 });
    expect(lower.position[0]).toBeCloseTo(2.4995, 9);
    // idempotent on axis-aligned edges
    expect(run(podiumRoom, moved(fp(2.48, 2), lower.position), { attract: true })).toMatchObject({ position: lower.position, reason: 'ON_LEVEL' });
    // outside the 3 cm range nothing happens
    expect(run(podiumRoom, fp(2.4, 2), { attract: true })).toMatchObject({ reason: 'ON_LEVEL', position: [2.4, 2] });
  });
});

describe('the validator\'s counter-example (P8)', () => {
  it('a 0.5 x 2 m footprint overlapping the podium by 5 mm along its 2 m side is a straddle in both', () => {
    const f = fp(3.005 - 0.25, 2, 0.5, 2);
    expect(footprintTouchesBothLevels(podiumRoom, f)).toBe(true);
    expect(run(podiumRoom, f).reason).toBe('BLOCKED_STRADDLE');
    const flush = fp(3 - 0.25, 2, 0.5, 2);
    expect(footprintTouchesBothLevels(podiumRoom, flush)).toBe(false);
    expect(run(podiumRoom, flush).reason).toBe('ON_LEVEL');
  });
});

describe('property tests (seeded, 500 cases each)', () => {
  it('P0 identity: no areas = the old path bit for bit; unchanged branches return the input numbers verbatim', () => {
    const r = rng(1 + Number(process.env.LV8H_SEED ?? 0));
    for (let i = 0; i < CASES; i++) {
      const f = genFootprint(r);
      const empty = mkRoom([]);
      const res = run(empty, f, { attract: true, previous: { levelId: null }, from: [f.cx, f.cz] });
      expect(res.reason).toBe('FLAT');
      expect(res.y).toBe(0);
      expect(res.y).toBe(floorElevationAt(empty, f.cx, f.cz));
      expect(same(res.position[0], f.cx) && same(res.position[1], f.cz)).toBe(true);
      // with areas: a non-straddling input without magnet or slide keeps its numbers and gets the centre's height
      const room = genRoom(r);
      const out = run(room, f);
      if (out.reason !== 'BLOCKED_STRADDLE') {
        expect(same(out.position[0], f.cx) && same(out.position[1], f.cz)).toBe(true);
        // (not with holes: the validator's corner test lets a footprint that bridges a narrow hole pass as wholly on the ring)
        if (!hasHoles(room)) expect(out.y).toBe(floorElevationAt(room, f.cx, f.cz));
        expect(out.reason).toBe(room.raisedAreas.length ? 'ON_LEVEL' : 'FLAT');
      }
    }
  });

  it('P1 idempotence: resolving the result again changes nothing', () => {
    const r = rng(2 + Number(process.env.LV8H_SEED ?? 0));
    let slid = 0;
    for (let i = 0; i < CASES; i++) {
      const room = genRoom(r);
      const f = genFootprint(r);
      const fromFp = genFootprint(r);
      const from: Vec2 = [fromFp.cx, fromFp.cz];
      const prev = levelOfFootprint(room, { ...f, cx: from[0], cz: from[1] }).levelId;
      const input = { from, previous: { levelId: prev } };
      const r1 = run(room, f, input);
      if (r1.reason === 'SNAPPED_TO_EDGE') slid++;
      const r2 = run(room, moved(f, r1.position), { from, previous: { levelId: r1.levelId } });
      expect(r2.position).toEqual(r1.position);
      expect(r2.levelId).toBe(r1.levelId);
      expect(r2.y).toBe(r1.y);
    }
    expect(slid).toBeGreaterThan(5); // the generator does exercise the slide
  });

  it('P2 no straddle: a non-blocked result rests on exactly one level and agrees with the validator', () => {
    const r = rng(3 + Number(process.env.LV8H_SEED ?? 0));
    for (let i = 0; i < CASES; i++) {
      const room = genRoom(r);
      const f = genFootprint(r);
      const from = genFootprint(r);
      const res = run(room, f, { from: [from.cx, from.cz], attract: r() < 0.5 });
      if (res.reason.startsWith('BLOCKED')) continue;
      const at = moved(f, res.position);
      expect(footprintTouchesBothLevels(room, at)).toBe(false);
      const lv = levelOfFootprint(room, at);
      expect(lv.levelId).toBe(res.levelId);
      expect(res.y).toBe(elevationOf(room, res.levelId));
    }
  });

  it('P3 a changed position is inside the room and clear of columns and interior walls', () => {
    const r = rng(4 + Number(process.env.LV8H_SEED ?? 0));
    let changed = 0;
    for (let i = 0; i < CASES; i++) {
      const room = genRoom(r);
      const f = genFootprint(r);
      const from = genFootprint(r);
      const ignore = r() < 0.25;
      const res = run(room, f, { from: [from.cx, from.cz], attract: true, ignoreStructures: ignore });
      if (same(res.position[0], f.cx) && same(res.position[1], f.cz)) continue;
      changed++;
      const corners = footprintCorners(moved(f, res.position));
      expect(footprintInsidePolygon(corners, room.floorPolygon)).toBe(true);
      if (!ignore) {
        for (const s of room.structures ?? []) {
          if (isHangingWall(s)) continue;
          expect(convexPolygonsOverlap(corners, structureCorners(s))).toBe(false);
        }
      }
    }
    expect(changed).toBeGreaterThan(20);
  });

  it('P4 BLOCKED returns the input exactly, at the level\'s elevation', () => {
    const r = rng(5 + Number(process.env.LV8H_SEED ?? 0));
    let blocked = 0;
    for (let i = 0; i < CASES; i++) {
      const room = genRoom(r);
      const f = genFootprint(r);
      const from = genFootprint(r);
      const res = run(room, f, r() < 0.5 ? { from: [from.cx, from.cz] } : {});
      if (!res.reason.startsWith('BLOCKED')) continue;
      blocked++;
      expect(same(res.position[0], f.cx) && same(res.position[1], f.cz)).toBe(true);
      expect(res.y).toBe(elevationOf(room, res.levelId));
      // the reported level is one the footprint touches (never a level it does not reach: it would float or bury the item)
      if (res.levelId !== null) expect(reachesInto(footprintCorners(f), room.raisedAreas.find((a) => a.id === res.levelId)!)).toBe(true);
    }
    expect(blocked).toBeGreaterThan(10);
  });

  it('P5 hysteresis: sweeping in 1 cm steps changes the level only when the raw footprint fits the other level', () => {
    const rooms = [
      podiumRoom,
      mkRoom([rectArea('s1', 2, 0, 2, 4, 0.15), rectArea('s2', 4, 0, 2, 4, 0.3)]),
      mkRoom([polyArea('ring', rect(0.4, 0.4, 5.6, 3.6), 0.3, { holes: [rect(2, 1, 4, 3)] })]),
      mkRoom([rectArea('S', 2.5, 0, 1, 4, 0.15)]),
    ];
    for (const room of rooms) {
      for (const f of [fp(0, 2, 1, 1), fp(0, 2, 1.4, 1), fp(0, 2, 0.6, 2, 0.4)]) {
        const sweep = (): string[] => {
          const seq: string[] = [];
          let prev: string | null = levelOfFootprint(room, moved(f, [0.5, 2])).levelId;
          let at: Vec2 = [0.5, 2];
          const xs = [...Array.from({ length: 501 }, (_, i) => 0.5 + i * 0.01), ...Array.from({ length: 501 }, (_, i) => 5.5 - i * 0.01)];
          for (const x of xs) {
            const raw = moved(f, [x, 2]);
            const res = resolveFloorPlacement({ room, footprint: raw, from: at, previous: { levelId: prev } });
            if (res.levelId !== prev) {
              expect(footprintTouchesBothLevels(room, raw), JSON.stringify({ x, f, prev, res, areas: room.raisedAreas.map((a) => a.id) })).toBe(false);
              expect(levelOfFootprint(room, raw).levelId).toBe(res.levelId);
              seq.push(`${res.reason}:${res.levelId}`);
            }
            // oracle: whenever the raw footprint stands on one level, that is the level
            if (!footprintTouchesBothLevels(room, raw)) expect(res.levelId).toBe(levelOfFootprint(room, raw).levelId);
            prev = res.levelId;
            at = res.position;
          }
          return seq;
        };
        const a = sweep();
        expect(a.length).toBeLessThanOrEqual(8);
      }
    }
  });

  it('P6 determinism and purity: frozen inputs, shuffled area order, cache hit == miss', () => {
    const r = rng(6 + Number(process.env.LV8H_SEED ?? 0));
    for (let i = 0; i < 200; i++) {
      const room = deepFreeze(genRoom(r));
      const f = deepFreeze(genFootprint(r));
      const from = genFootprint(r);
      const input = { from: [from.cx, from.cz] as Vec2, attract: true, previous: { levelId: null } };
      const miss = run(room, f, input);
      const hit = run(room, f, input);
      expect(hit).toEqual(miss);
      const shuffled = [...room.raisedAreas].sort(() => r() - 0.5);
      const copy: TestRoom = { ...room, raisedAreas: shuffled };
      expect(run(copy, f, input)).toEqual(miss);
      const batch = resolveFloorPlacement({ ...input, room, footprint: f, index: createLevelIndex(room) });
      expect(batch).toEqual(miss);
    }
    const room = genRoom(r);
    expect(createLevelIndex(room)).toBe(createLevelIndex(room));
    // the cache is keyed on the areas array only
    expect(createLevelIndex({ raisedAreas: room.raisedAreas })).toBe(createLevelIndex(room));
  });

  it('P7 legacy overlap: an input that already overlaps a column and needs no move is returned unchanged', () => {
    const col = column('c', 1.5, 2, 0.6);
    const room = mkRoom([PODIUM], R6X4, [col]);
    const f = fp(1.5, 2, 1, 1); // sits on the column
    for (const extra of [{}, { attract: true }, { from: [1.5, 2] as Vec2, previous: { levelId: null } }]) {
      const res = run(room, f, extra);
      expect(res.reason).toBe('ON_LEVEL');
      expect(res.reason).not.toBe('BLOCKED_COLUMN');
      expect(res.position).toEqual([1.5, 2]);
    }
  });

  it('P8 consistency with the validator: "straddles" == BLOCKED_STRADDLE without budget', () => {
    const r = rng(8 + Number(process.env.LV8H_SEED ?? 0));
    let straddles = 0;
    for (let i = 0; i < CASES; i++) {
      const room = genRoom(r);
      const f = genFootprint(r);
      const touches = footprintTouchesBothLevels(room, f);
      if (touches) straddles++;
      const res = run(room, f);
      expect(res.reason === 'BLOCKED_STRADDLE').toBe(touches);
      // the non-straddler's level is the one under its centre (writers can rely on it)
      if (!touches && !hasHoles(room)) expect(levelOfFootprint(room, f).y).toBe(floorElevationAt(room, f.cx, f.cz));
      else expect(levelOfFootprint(room, f).y).toBe(res.y);
    }
    expect(straddles).toBeGreaterThan(30);
  });

  it('P9 the writers\' rule (engine part): a straddler keeps the lowest straddled level, everything else the level under its centre', () => {
    expect(levelOfFootprint(podiumRoom, fp(3.2, 2))).toEqual({ levelId: null, y: 0 }); // centre on the podium, body over the edge
    expect(levelOfFootprint(podiumRoom, fp(4, 2))).toEqual({ levelId: 'P', y: 0.15 });
    const strips = mkRoom([rectArea('s1', 2, 0, 2, 4, 0.15), rectArea('s2', 4, 0, 2, 4, 0.3)]);
    expect(levelOfFootprint(strips, fp(4, 2))).toEqual({ levelId: 's1', y: 0.15 }); // spans two raised levels: the lower one
    expect(levelOfFootprint(mkRoom([]), fp(4, 2))).toEqual({ levelId: null, y: 0 });
    // the store writers (settleFloorItems, relevelForRoom, applyCompositionLayout) are switched in step 3 and tested there
  });

  it('P10 distance bound: no previous/from and no budget = no move; with a budget the move is within it', () => {
    const r = rng(10 + Number(process.env.LV8H_SEED ?? 0));
    for (let i = 0; i < CASES; i++) {
      const room = genRoom(r);
      const f = genFootprint(r);
      const none = run(room, f);
      expect(same(none.position[0], f.cx) && same(none.position[1], f.cz)).toBe(true);
      const from = genFootprint(r);
      const b = r() * 0.2;
      const res = run(room, f, { from: [from.cx, from.cz], slideBudget: b });
      expect(Math.hypot(res.position[0] - f.cx, res.position[1] - f.cz)).toBeLessThanOrEqual(b + 2e-6);
    }
  });
});

describe('review fixes', () => {
  it('BLOCKED_STRADDLE never reports a level the footprint does not touch', () => {
    const r = mkRoom([rectArea('P', 0.2, 0.2, 1, 3.6, 0.3), rectArea('Q', 3, 0, 3, 4, 0.15)]);
    for (const extra of [{ from: [0.7, 2] as Vec2, previous: { levelId: 'P' } }, { from: [0.7, 2] as Vec2 }, {}]) {
      const res = run(r, fp(2.7, 2), extra);
      expect(res.levelId).toBeNull();
      expect(res.y).toBe(0);
    }
  });

  it('a slot hole crossing the footprint with no vertex inside it is a straddle (validator gap)', () => {
    const slot = mkRoom([polyArea('ring', rect(0.4, 0.4, 5.6, 3.6), 0.2, { holes: [rect(2.9, 1, 3.1, 3)] })]);
    const f = fp(3, 2, 1, 1);
    expect(footprintTouchesBothLevels(slot, f)).toBe(true);
    expect(run(slot, f).reason).toBe('BLOCKED_STRADDLE');
    // a through-slit notch in a polygon area without holes
    const slit = mkRoom([polyArea('C', [[0.4, 0.4], [5.6, 0.4], [5.6, 3.6], [3.1, 3.6], [3.1, 1], [2.9, 1], [2.9, 3.6], [0.4, 3.6]], 0.2)]);
    expect(footprintTouchesBothLevels(slit, fp(3, 2.5, 1, 0.8))).toBe(true);
    expect(footprintTouchesBothLevels(slit, fp(1.5, 2, 1, 1))).toBe(false);
  });

  it('the magnet also applies after a slide: attract:true is idempotent (repro and seeded runs)', () => {
    const s = 3.4;
    const room = mkRoom([rectArea('a', 1, 0.5, s - 1, 3, 0.15), rectArea('b', s, 0.5, 5.5 - s, 3, 0.3)]);
    const f = fp(5.16, 1.377, 1.68, 1.75);
    const input = { from: [5.13, 1.3] as Vec2, previous: { levelId: 'b' }, attract: true };
    const r1 = run(room, f, input);
    const r2 = run(room, moved(f, r1.position), input);
    expect(r2.position).toEqual(r1.position);
    const r = rng(77 + Number(process.env.LV8H_SEED ?? 0));
    let bad = 0;
    for (let i = 0; i < CASES; i++) {
      const rm = genRoom(r);
      const g = genFootprint(r);
      const fr = genFootprint(r);
      const from: Vec2 = [fr.cx, fr.cz];
      const inp = { from, previous: { levelId: levelOfFootprint(rm, { ...g, cx: from[0], cz: from[1] }).levelId }, attract: true };
      const a = run(rm, g, inp);
      const b = run(rm, moved(g, a.position), inp);
      if (b.position[0] !== a.position[0] || b.position[1] !== a.position[1]) { bad++; if (process.env.LV8H_DEBUG) process.stderr.write(JSON.stringify({ rm, g, inp, a, b }) + '\n'); }
    }
    expect(bad).toBe(0);
  });

  it('with previous alone the slide default is the small automatic one; from gives the unlimited hold', () => {
    expect(run(podiumRoom, fp(2.6, 2), { previous: { levelId: null } }).reason).toBe('BLOCKED_STRADDLE');
    expect(run(podiumRoom, fp(2.51, 2), { previous: { levelId: null } }).reason).toBe('SNAPPED_TO_EDGE');
    expect(run(podiumRoom, fp(2.6, 2), { from: [2, 2] }).reason).toBe('SNAPPED_TO_EDGE');
  });
});

describe('level index', () => {
  it('lists every ring edge with its outward normal and marks risers', () => {
    const idx = createLevelIndex(mkRoom([rectArea('U', 2, 0.5, 1.5, 3, 0.15), rectArea('V', 3.5, 0.5, 1.5, 3, 0.15), rectArea('W', 0.5, 0.5, 1, 1, 0.3)]));
    expect(idx.levels.map((l) => l.id)).toEqual(['U', 'V', 'W']);
    const u = idx.levels[0]!;
    expect(u.edges).toHaveLength(4);
    const seam = u.edges.find((e) => e.a[0] === 3.5 && e.b[0] === 3.5)!;
    expect(seam.normal[0]).toBeCloseTo(1, 12);
    expect(seam.riser).toBe(false); // equal height, no riser
    expect(u.edges.filter((e) => e.riser)).toHaveLength(3);
  });
});
