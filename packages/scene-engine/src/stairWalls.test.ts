import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { stairLayout, type StairInput } from './stairs';
import {
  nearWallContact,
  stairContactWalls,
  stairWallContact,
  stairWallRanges,
  WALL_CONTACT_MIN_RUN,
  type StairContactRoom,
  type StairWallRange,
} from './stairWalls';

const H = 3.2;
const base = (over: Partial<StairInput> = {}): StairInput => ({ version: 2, type: 'STRAIGHT', origin: [0, 0], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25, ...over });
const U = (over: Partial<StairInput> = {}) => base({ type: 'U', turn: 'LEFT', flightSplit: 8, riserCount: 17, flightGap: 0.3, ...over });
const L = (over: Partial<StairInput> = {}) => base({ type: 'L', turn: 'LEFT', flightSplit: 7, ...over });
const WIND = { kind: 'WINDERS' as const, winderCount: 3 };

// The straight stair walks +X: its left edge is z = -0.5, its right edge z = +0.5, x runs 0 .. 3.25.
const rect = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const rev = (p: Vec2[]): Vec2[] => [...p].reverse();
const len = (rs: StairWallRange[]) => rs.reduce((a, r) => a + r.length, 0);

describe('stairContactWalls', () => {
  it('gives the inward normal of both windings, door gaps on the edge they belong to', () => {
    const ccw = rect(0, 0, 4, 3);
    for (const poly of [ccw, rev(ccw)]) {
      const walls = stairContactWalls([{ polygon: poly, openings: [{ wallIndex: 0, offset: 1, width: 0.9 }] }]);
      expect(walls).toHaveLength(4);
      for (const w of walls) {
        // every inward normal points at the room centre
        const mid: Vec2 = [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2];
        expect((2 - mid[0]) * w.inward[0] + (1.5 - mid[1]) * w.inward[1]).toBeGreaterThan(0);
      }
      expect(walls[0]!.gaps).toEqual([[1, 1.9]]);
      expect(walls[1]!.gaps).toBeUndefined();
    }
  });
  it('skips polygons with fewer than 3 vertices and zero-length edges', () => {
    expect(stairContactWalls([{ polygon: [[0, 0], [1, 1]] }])).toEqual([]);
    expect(stairContactWalls([{ polygon: [[0, 0], [0, 0], [4, 0], [4, 3]] }]).length).toBe(3);
  });
});

describe('straight stair', () => {
  const p = base();
  const layout = stairLayout(p, 0, H);
  const room = (z1: number, over: Partial<StairContactRoom> = {}): StairContactRoom => ({ polygon: rect(-1, -3, 5, z1), ...over });

  it('a wall 5 cm from the right edge: one range along the whole side, none on the left', () => {
    const c = stairWallContact(layout, p, stairContactWalls([room(0.55)]));
    expect(c.any).toBe(true);
    expect(c.flights[0]!.left).toEqual([]);
    expect(c.flights[0]!.right).toHaveLength(1);
    const r = c.flights[0]!.right[0]!;
    expect(r.pts[0]![0]).toBeCloseTo(0, 6);
    expect(r.pts[r.pts.length - 1]![0]).toBeCloseTo(3.25, 6);
    expect(r.length).toBeCloseTo(3.25, 6);
    r.pts.forEach((q) => expect(q[1]).toBeCloseTo(0.5, 9));
    r.outward.forEach((o) => {
      expect(o[0]).toBeCloseTo(0, 9);
      expect(o[1]).toBeCloseTo(1, 9);
    });
    // the surface follows the nosing line
    expect(r.surface[r.surface.length - 1]).toBeCloseTo(H, 9);
    expect(c.winders).toEqual([]);
    expect(c.landings).toEqual([]);
  });

  it('tolerance 0.09: 8 cm is on the wall, 10 cm is not', () => {
    expect(stairWallContact(layout, p, stairContactWalls([room(0.58)])).any).toBe(true);
    expect(stairWallContact(layout, p, stairContactWalls([room(0.6)])).any).toBe(false);
  });

  it('a free-standing stair has no contact', () => {
    const c = stairWallContact(layout, p, stairContactWalls([{ polygon: rect(-4, -4, 8, 4) }]));
    expect(c.any).toBe(false);
    expect(stairWallRanges(c)).toEqual([]);
    expect(stairWallContact(layout, p, []).any).toBe(false);
  });

  it('walls on both sides', () => {
    const c = stairWallContact(layout, p, stairContactWalls([{ polygon: rect(-1, -0.55, 5, 0.55) }]));
    expect(c.flights[0]!.left).toHaveLength(1);
    expect(c.flights[0]!.right).toHaveLength(1);
  });

  it('a wall that runs across the side (perpendicular) is rejected', () => {
    // west wall at x = -0.05: the stair's start corners are within 0.09 of it, but it faces +X, not the sides
    const c = stairWallContact(layout, p, stairContactWalls([{ polygon: rect(-0.05, -3, 8, 3) }]));
    expect(c.any).toBe(false);
  });

  it('a wall that faces away (the stair is outside the room) is rejected', () => {
    // room polygon on the other side of the right edge: inward normal points away from the stair
    const c = stairWallContact(layout, p, stairContactWalls([{ polygon: rect(-1, 0.55, 5, 3) }]));
    expect(c.any).toBe(false);
  });

  it('clockwise and counter-clockwise rooms give the same ranges', () => {
    const poly = rect(-1, -3, 5, 0.55);
    const a = stairWallContact(layout, p, stairContactWalls([{ polygon: poly }]));
    const b = stairWallContact(layout, p, stairContactWalls([{ polygon: rev(poly) }]));
    expect(b.flights[0]!.right).toEqual(a.flights[0]!.right);
    expect(a.flights[0]!.right.length).toBe(1);
  });

  it('a door in the wall splits the range; a leftover shorter than 0.30 m is dropped', () => {
    // the wall z = 0.55 is edge 2, running from x = 5 to x = -1; a door from x = 2.3 to x = 1.4 (offset 2.7, width 0.9)
    const c = stairWallContact(layout, p, stairContactWalls([room(0.55, { openings: [{ wallIndex: 2, offset: 2.7, width: 0.9 }] })]));
    const rs = c.flights[0]!.right;
    expect(rs).toHaveLength(2);
    expect(rs[0]!.pts[rs[0]!.pts.length - 1]![0]).toBeGreaterThan(1.3);
    expect(rs[0]!.pts[rs[0]!.pts.length - 1]![0]).toBeLessThan(1.45);
    expect(rs[1]!.pts[0]![0]).toBeGreaterThan(2.25);
    expect(rs[1]!.pts[0]![0]).toBeLessThan(2.4);
    // a door from x = 3.0 to 2.1: the piece after it (3.0 .. 3.25) is 0.25 m, under the minimum
    const d = stairWallContact(layout, p, stairContactWalls([room(0.55, { openings: [{ wallIndex: 2, offset: 2, width: 0.9 }] })]));
    expect(d.flights[0]!.right).toHaveLength(1);
    expect(len(d.flights[0]!.right)).toBeLessThan(2.2);
    expect(WALL_CONTACT_MIN_RUN).toBe(0.3);
  });

  it('a small gap in the wall (under 0.25 m) is bridged', () => {
    const c = stairWallContact(layout, p, stairContactWalls([room(0.55, { openings: [{ wallIndex: 2, offset: 2.7, width: 0.2 }] })]));
    expect(c.flights[0]!.right).toHaveLength(1);
  });

  it('a wall run shorter than 0.30 m is ignored', () => {
    // a tiny room whose wall along the stair is 0.1 m long (x 1 .. 1.1)
    const stub: Vec2[] = [[1, 0.2], [1.1, 0.2], [1.1, 0.55], [1, 0.55]];
    expect(stairWallContact(layout, p, stairContactWalls([{ polygon: stub }])).any).toBe(false);
  });

  it('nearWallContact tests a plan point against the ranges', () => {
    const c = stairWallContact(layout, p, stairContactWalls([room(0.55)]));
    expect(nearWallContact(c, [1, 0.47])).toBe(true);
    expect(nearWallContact(c, [1, -0.47])).toBe(false);
  });
});

describe('L and U stairs', () => {
  it('U with a flat landing: flight 2 outer side, landing outline', () => {
    const p = U();
    const layout = stairLayout(p, 0, H);
    // flight 1 runs +X at z in [-0.5, 0.5]; flight 2 runs back at z in [-1.8, -0.8]; the landing ends at x = uL + 1
    const f1 = layout.flights[0]!;
    const uL = f1.risers[f1.risers.length - 1]!.u;
    const room: Vec2[] = rect(-0.6, -1.85, uL + 1.05, 0.55);
    const c = stairWallContact(layout, p, stairContactWalls([{ polygon: room }]));
    // flight 1: the right side (z = +0.5) is the outer one; flight 2 walks -X so its right side (z = -1.8) is outer
    expect(c.flights[0]!.right).toHaveLength(1);
    expect(c.flights[0]!.left).toEqual([]);
    expect(c.flights[1]!.right).toHaveLength(1);
    expect(c.flights[1]!.left).toEqual([]);
    expect(c.landings.length).toBeGreaterThan(0);
    expect(c.winders).toEqual([]);
    // the landing range is a polyline around the corner: more than one segment direction
    const dirs = new Set(c.landings.flatMap((r) => r.outward.map((o) => `${o[0]},${o[1]}`)));
    expect(dirs.size).toBeGreaterThanOrEqual(2);
  });

  it('U with winders: the outer chain of the winders is reported', () => {
    const p = U({ landing: WIND, flightSplit: 5, riserCount: 17 });
    const layout = stairLayout(p, 0, H);
    expect(layout.winders.length).toBeGreaterThan(0);
    const xs = layout.footprint.map((q) => q[0]);
    const zs = layout.footprint.map((q) => q[1]);
    const room: Vec2[] = rect(Math.min(...xs) - 0.05, Math.min(...zs) - 0.05, Math.max(...xs) + 0.05, Math.max(...zs) + 0.05);
    const c = stairWallContact(layout, p, stairContactWalls([{ polygon: room }]));
    expect(c.winders.length).toBeGreaterThan(0);
    expect(len(c.winders)).toBeGreaterThan(1);
    c.winders.forEach((r) => expect(r.surface.every(Number.isFinite)).toBe(true));
    // a winder range stands on the stair's outer boundary: within 5 cm of the walls
    for (const r of c.winders) for (const q of r.pts) expect(Math.min(Math.abs(q[0] - (Math.max(...xs) + 0.05)), Math.abs(q[1] - (Math.min(...zs) - 0.05)), Math.abs(q[1] - (Math.max(...zs) + 0.05)))).toBeLessThan(0.1);
  });

  it('L: both outer sides against the walls of the room, none inside the turn', () => {
    const p = L();
    const layout = stairLayout(p, 0, H);
    const xs = layout.footprint.map((q) => q[0]);
    const zs = layout.footprint.map((q) => q[1]);
    const c = stairWallContact(layout, p, stairContactWalls([{ polygon: rect(Math.min(...xs) - 0.05, Math.min(...zs) - 0.05, Math.max(...xs) + 0.05, Math.max(...zs) + 0.05) }]));
    expect(c.any).toBe(true);
    expect(c.flights[0]!.right.length + c.flights[0]!.left.length).toBeGreaterThan(0);
    // inner side of flight 1 (left for turn LEFT) faces the open room corner: at most the part along the bounding box
    expect(stairWallRanges(c).every((r) => r.length >= WALL_CONTACT_MIN_RUN - 1e-9)).toBe(true);
  });
});

describe('radial stairs', () => {
  it('have no contact', () => {
    const p: StairInput = {
      version: 3, type: 'SPIRAL', origin: [0, 0], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25,
      radial: { outerRadius: 1, innerRadius: 0.1, totalAngle: 360, rotation: 'CW' },
    } as StairInput;
    const layout = stairLayout(p, 0, H);
    const c = stairWallContact(layout, p, stairContactWalls([{ polygon: rect(-1.05, -1.05, 1.05, 1.05) }]));
    expect(c.any).toBe(false);
    expect(c.flights).toEqual([]);
  });
});
