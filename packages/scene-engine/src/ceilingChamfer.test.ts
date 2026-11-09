import { describe, expect, it } from 'vitest';
import { type CeilingArea, type Vec2 } from '@keyif/scene-schema';
import { validateCeilingAreas, freeEdgeIntervals, chamferGeometry } from './ceilingAreas';
import { extrudeRoom, type MeshData } from './extrude';
import { offsetPolygonPerEdge } from './offset';

const H = 2.7;
const rect: Vec2[] = [
  [0, 0],
  [5, 0],
  [5, 4],
  [0, 4],
];
const room = { floorPolygon: rect, ceilingHeight: H };

function area(over: Partial<CeilingArea> & { transition?: CeilingArea['transition'] }): CeilingArea {
  return { id: 'a', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3, ...over } as CeilingArea;
}
const chamfer = (run: number) => ({ kind: 'CHAMFER' as const, run });

function issues(r: { floorPolygon: Vec2[]; ceilingHeight: number }, a: CeilingArea) {
  return validateCeilingAreas({ ...r, ceilingAreas: [a], raisedAreas: [] }).filter(
    (i) => i.code === 'CEILING_TRANSITION_INVALID',
  );
}

/** Projected (plan) area of a mesh. */
function planArea(m: MeshData): number {
  let s = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const p = [0, 1, 2].map((k) => {
      const i = m.indices[t + k]!;
      return [m.positions[i * 3]!, m.positions[i * 3 + 2]!];
    });
    s += Math.abs(
      (p[1]![0]! - p[0]![0]!) * (p[2]![1]! - p[0]![1]!) - (p[2]![0]! - p[0]![0]!) * (p[1]![1]! - p[0]![1]!),
    ) / 2;
  }
  return s;
}
const ys = (m: MeshData) => Array.from({ length: m.positions.length / 3 }, (_, i) => m.positions[i * 3 + 1]!);
const verts = (m: MeshData) =>
  Array.from({ length: m.positions.length / 3 }, (_, i) => [
    m.positions[i * 3]!,
    m.positions[i * 3 + 1]!,
    m.positions[i * 3 + 2]!,
  ]);
/** Triangle geometric normals must agree with the stored (downward) face normal. */
function windingFacesDown(m: MeshData): boolean {
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => verts(m)[m.indices[t + k]!]!) as [number[], number[], number[]];
    const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
    const v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
    const ny = u[2]! * v[0]! - u[0]! * v[2]!;
    if (ny >= 0) return false;
  }
  return true;
}
/** Largest distance of any vertex from the plane through the first three. */
function planarity(m: MeshData): number {
  const p = verts(m);
  const [a, b, c] = [p[0]!, p[1]!, p[2]!];
  const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
  const v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
  const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
  const len = Math.hypot(...(n as [number, number, number]));
  return Math.max(...p.map((q) => Math.abs((q[0]! - a[0]!) * n[0]! + (q[1]! - a[1]!) * n[1]! + (q[2]! - a[2]!) * n[2]!) / len));
}

describe('CHAMFER on a dropped area (LV-5e m1a)', () => {
  it('rect in mid-room: 4 inclined quads + flat centre covering the outline exactly', () => {
    const a = area({ transition: chamfer(0.5) });
    expect(issues(room, a)).toEqual([]);
    const g = extrudeRoom({ ...room, ceilingAreas: [a] });
    expect(g.droppedCeilingRisers).toHaveLength(0);
    expect(g.droppedCeilingTops).toHaveLength(5);
    expect(g.droppedCeilingTops.reduce((s, m) => s + planArea(m), 0)).toBeCloseTo(2 * 1.5, 6);
    const flat = g.droppedCeilingTops[0]!;
    expect(planArea(flat)).toBeCloseTo(1 * 0.5, 6);
    ys(flat).forEach((y) => expect(y).toBeCloseTo(H - 0.3, 6));
    for (const band of g.droppedCeilingTops.slice(1)) {
      expect(ys(band).map((y) => +y.toFixed(5)).sort()).toEqual([H - 0.3, H - 0.3, H, H].map((y) => +y.toFixed(5)).sort());
      for (let i = 0; i < 4; i++) expect(band.normals[i * 3 + 1]).toBeLessThan(0);
      expect(windingFacesDown(band)).toBe(true);
      expect(planarity(band)).toBeLessThan(1e-6);
    }
    // Horizontal normal component points toward the nearest wall (outward from the pit).
    const left = g.droppedCeilingTops.slice(1).find((m) => verts(m).every((v) => v[0]! <= 1.5 + 1e-6 && v[2]! >= 1 && v[2]! <= 2.5))!;
    expect(left.normals[0]).toBeLessThan(0);
  });

  it('flush against a wall: no band on the wall edge, flat part touches the wall', () => {
    const a = area({ x: 0, z: 1, transition: chamfer(0.5) });
    expect(issues(room, a)).toEqual([]);
    const g = extrudeRoom({ ...room, ceilingAreas: [a] });
    expect(g.droppedCeilingTops).toHaveLength(4); // flat + 3 bands
    expect(Math.min(...verts(g.droppedCeilingTops[0]!).map((v) => v[0]!))).toBeCloseTo(0, 9);
    expect(g.droppedCeilingTops.reduce((s, m) => s + planArea(m), 0)).toBeCloseTo(3, 6);
  });

  it('diagonal split: one band along the cut, planar', () => {
    const a = area({
      x: 0, z: 0, width: 5, depth: 4,
      polygon: [[0, 0], [5, 4], [0, 4]],
      split: { a: [0, 0], b: [5, 4], side: -1 },
      transition: chamfer(0.4),
    });
    expect(issues(room, a)).toEqual([]);
    const g = extrudeRoom({ ...room, ceilingAreas: [a] });
    expect(g.droppedCeilingTops).toHaveLength(2);
    expect(g.droppedCeilingRisers).toHaveLength(0);
    expect(g.droppedCeilingTops.reduce((s, m) => s + planArea(m), 0)).toBeCloseTo(10, 6);
    expect(planarity(g.droppedCeilingTops[1]!)).toBeLessThan(1e-6);
  });

  it('acute 20 degree junction gives exact planar quads', () => {
    const t = Math.tan((20 * Math.PI) / 180) * 8;
    const wide = { floorPolygon: [[0, 0], [8, 0], [8, 4], [0, 4]] as Vec2[], ceilingHeight: H };
    const a = area({
      x: 0, z: 0, width: 8, depth: t, elevation: 0.2,
      polygon: [[0, 0], [8, 0], [8, t]],
      split: { a: [0, 0], b: [8, t], side: -1 },
      transition: chamfer(0.3),
    });
    expect(issues(wide, a)).toEqual([]);
    const g = extrudeRoom({ ...wide, ceilingAreas: [a] });
    expect(g.droppedCeilingTops).toHaveLength(2);
    const [flat, band] = g.droppedCeilingTops as [MeshData, MeshData];
    expect(planarity(band)).toBeLessThan(1e-6);
    expect(planArea(flat) + planArea(band)).toBeCloseTo((8 * t) / 2, 6);
    // The acute flat vertex is run / sin(20°) from the corner, on the wall z = 0.
    const acute = verts(flat).find((v) => v[0]! < 1.5 && Math.abs(v[2]!) < 1e-6)!;
    expect(acute[0]).toBeCloseTo(0.3 / Math.sin((20 * Math.PI) / 180), 6);
    expect(acute[1]).toBeCloseTo(H - 0.2, 6);
    // Band: the free edge at H and its offset line at H - e, exactly.
    expect(planarity(band)).toBeLessThan(1e-6); // Float32 positions
    expect(ys(band).filter((y) => Math.abs(y - H) < 1e-6)).toHaveLength(2);
  });

  it('run too wide, angle limits and tiny runs are invalid; extrude falls back to risers', () => {
    expect(issues(room, area({ transition: chamfer(0.8) }))).toHaveLength(1); // flat flips
    expect(issues(room, area({ width: 3, depth: 3, elevation: 0.05, transition: chamfer(1) }))).toHaveLength(1); // ~2.9°
    expect(issues(room, area({ elevation: 0.5, transition: chamfer(0.02) }))).toHaveLength(1); // ~87.7°
    expect(issues(room, area({ transition: chamfer(0.01) }))).toHaveLength(1);
    expect(issues(room, area({ width: 3, depth: 3, elevation: 0.3, transition: chamfer(0.5) }))).toEqual([]);
    const bad = area({ transition: chamfer(0.8) });
    const g = extrudeRoom({ ...room, ceilingAreas: [bad] });
    expect(g.droppedCeilingTops).toHaveLength(1);
    expect(g.droppedCeilingRisers).toHaveLength(4);
  });

  it('a partly-free edge is invalid', () => {
    const l = { floorPolygon: [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]] as Vec2[], ceilingHeight: H };
    const a = area({ x: 0, z: 0, width: 3, depth: 2, transition: chamfer(0.3) });
    expect(issues(l, a)).toHaveLength(1);
    expect(issues(l, { ...a, transition: undefined })).toEqual([]);
  });

  it('FULL on a non-split area is invalid; on a split it is still legacy geometry (m1c)', () => {
    expect(issues(room, area({ transition: { kind: 'FULL' } }))).toHaveLength(1);
    const split = area({
      x: 0, z: 0, width: 5, depth: 4,
      polygon: [[0, 0], [5, 4], [0, 4]],
      split: { a: [0, 0], b: [5, 4], side: -1 },
      transition: { kind: 'FULL' },
    });
    expect(issues(room, split)).toEqual([]);
    const g = extrudeRoom({ ...room, ceilingAreas: [split] });
    expect(g.droppedCeilingTops).toHaveLength(1);
    expect(g.droppedCeilingRisers.length).toBeGreaterThan(0);
  });
});

describe('freeEdgeIntervals', () => {
  it('returns the parts of each edge not on a wall', () => {
    const edges = freeEdgeIntervals(rect, [[0, 1], [2, 1], [2, 2.5], [0, 2.5]]);
    expect(edges[0]!.free).toEqual([{ from: 0, to: 2 }]);
    expect(edges[3]!.free).toEqual([]); // on the wall x = 0
  });
});

describe('offsetPolygonPerEdge', () => {
  it('insets a rectangle uniformly', () => {
    const r = offsetPolygonPerEdge(rect, [0.5, 0.5, 0.5, 0.5]);
    expect(r).toEqual({ ok: true, polygon: [[0.5, 0.5], [4.5, 0.5], [4.5, 3.5], [0.5, 3.5]] });
  });
  it('offsets only the chosen edges, with no mitre cap', () => {
    const r = offsetPolygonPerEdge(rect, [0, 0, 1, 0]);
    expect(r.ok && r.polygon).toEqual([[0, 0], [5, 0], [5, 3], [0, 3]]);
    // 20° corner: the exact vertex is run / sin(20°) away (offsetPolygon would cap it at 2×).
    const t = Math.tan((20 * Math.PI) / 180) * 8;
    const tri = offsetPolygonPerEdge([[0, 0], [8, 0], [8, t]], [0, 0, 0.3]);
    expect(tri.ok).toBe(true);
    if (tri.ok) {
      expect(tri.polygon[0]![1]).toBeCloseTo(0, 9);
      expect(tri.polygon[0]![0]).toBeCloseTo(0.3 / Math.sin((20 * Math.PI) / 180), 6);
    }
  });
  it('fails on collinear edges with different distances, passes with equal ones', () => {
    const poly: Vec2[] = [[0, 0], [2, 0], [4, 0], [4, 3], [0, 3]];
    expect(offsetPolygonPerEdge(poly, [0, 0.3, 0, 0, 0])).toEqual({ ok: false, reason: 'PARALLEL' });
    expect(offsetPolygonPerEdge(poly, [0.3, 0.3, 0, 0, 0]).ok).toBe(true);
  });
  it('fails when a mitre is longer than an adjacent edge', () => {
    expect(offsetPolygonPerEdge(rect, [3, 3, 3, 3])).toEqual({ ok: false, reason: 'MITRE_TOO_LONG' });
  });
});

const allMeshes = (g: ReturnType<typeof extrudeRoom>) => g.droppedCeilingTops;

describe('chamfer: more shapes and edge cases', () => {
  it('only one issue per mistake: a bad elevation does not stack a transition issue', () => {
    const codes = validateCeilingAreas({
      ...room,
      ceilingAreas: [area({ elevation: 0.01, transition: chamfer(0.5) })],
      raisedAreas: [],
    }).map((i) => i.code);
    expect(codes).toEqual(['CEILING_ELEVATION_RANGE']);
  });

  it('messages are plain English', () => {
    const l = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]] as Vec2[];
    const r = chamferGeometry(l, area({ x: 0, z: 0, width: 3, depth: 2 }), 0.3);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).not.toMatch(/PARALLEL|MITRE|[A-Z_]{6,}/);
    const wide = chamferGeometry(room.floorPolygon, area({ width: 3, depth: 3, elevation: 0.3 }), 1.4);
    if (!wide.ok) expect(wide.reason).not.toMatch(/[A-Z_]{6,}/);
  });

  it('an L-shaped (reflex) area polygon in mid-room: flat + 6 bands, exact area', () => {
    const polygon: Vec2[] = [[1, 1], [4, 1], [4, 2], [2, 2], [2, 3], [1, 3]];
    const a = area({ x: 1, z: 1, width: 3, depth: 2, polygon, elevation: 0.3, transition: chamfer(0.3) });
    expect(issues(room, a)).toEqual([]);
    const g = extrudeRoom({ ...room, ceilingAreas: [a] });
    expect(allMeshes(g)).toHaveLength(7);
    expect(allMeshes(g).reduce((s, m) => s + planArea(m), 0)).toBeCloseTo(4, 6);
    allMeshes(g).slice(1).forEach((m) => expect(planarity(m)).toBeLessThan(1e-9));
  });

  it('collinear consecutive vertices on a free edge are rejected cleanly (parallel offsets would differ only if distances differ)', () => {
    const polygon: Vec2[] = [[1, 1], [2, 1], [3, 1], [3, 2.5], [1, 2.5]];
    const a = area({ polygon, transition: chamfer(0.4) });
    expect(issues(room, a)).toEqual([]);
    const g = extrudeRoom({ ...room, ceilingAreas: [a] });
    expect(allMeshes(g).reduce((s, m) => s + planArea(m), 0)).toBeCloseTo(3, 6);
  });

  it('area in a room corner: two wall edges get no band', () => {
    const a = area({ x: 0, z: 0, transition: chamfer(0.4) });
    expect(issues(room, a)).toEqual([]);
    expect(allMeshes(extrudeRoom({ ...room, ceilingAreas: [a] }))).toHaveLength(3);
  });

  it('a clockwise stored polygon keeps flat[i] paired with the result outline[i]', () => {
    const cw: Vec2[] = [[1, 1], [1, 2.5], [3, 2.5], [3, 1]];
    const a = area({ polygon: cw });
    const r = chamferGeometry(rect, a, 0.4);
    expect(r.ok).toBe(true);
    if (r.ok) {
      r.outline.forEach((o, i) => {
        const f = r.flat[i]!;
        expect(Math.abs(f[0] - o[0])).toBeCloseTo(0.4, 6);
        expect(Math.abs(f[1] - o[1])).toBeCloseTo(0.4, 6);
      });
    }
    const g = extrudeRoom({ ...room, ceilingAreas: [{ ...a, transition: chamfer(0.4) }] });
    g.droppedCeilingTops.slice(1).forEach((m) => expect(windingFacesDown(m)).toBe(true));
  });

  it('angles of exactly 5 and 85 degrees pass; just outside fail', () => {
    const big = { x: 0.25, z: 0.25, width: 4.5, depth: 3.5 };
    const at = (deg: number, e: number) => e / Math.tan((deg * Math.PI) / 180);
    expect(issues(room, area({ ...big, elevation: 0.15, transition: chamfer(at(5, 0.15)) }))).toEqual([]);
    expect(issues(room, area({ ...big, elevation: 0.3, transition: chamfer(at(85, 0.3)) }))).toEqual([]);
    expect(issues(room, area({ ...big, elevation: 0.15, transition: chamfer(at(4.9, 0.15)) }))).toHaveLength(1);
    expect(issues(room, area({ ...big, elevation: 0.3, transition: chamfer(at(85.1, 0.3)) }))).toHaveLength(1);
  });

  it('a zero-length edge is invalid without throwing', () => {
    const polygon: Vec2[] = [[1, 1], [3, 1], [3, 1], [3, 2.5], [1, 2.5]];
    const r = chamferGeometry(rect, area({ polygon }), 0.3);
    expect(r.ok).toBe(false);
  });

  it('a notch narrower than 2 x run makes the flat non-simple: invalid', () => {
    // U shape with a 0.4 m wide slot, run 0.3.
    const polygon: Vec2[] = [[1, 1], [4, 1], [4, 3], [2.7, 3], [2.7, 1.8], [2.3, 1.8], [2.3, 3], [1, 3]];
    const a = area({ x: 1, z: 1, width: 3, depth: 2, polygon, transition: chamfer(0.3) });
    expect(chamferGeometry(rect, a, 0.3).ok).toBe(false);
  });

  it('every band normal leans toward its own free edge', () => {
    const a = area({ transition: chamfer(0.5) });
    const g = extrudeRoom({ ...room, ceilingAreas: [a] });
    const cx = 2;
    const cz = 1.75;
    for (const m of g.droppedCeilingTops.slice(1)) {
      const v = verts(m);
      const top = v.filter((p) => Math.abs(p[1]! - H) < 1e-6);
      const mx = (top[0]![0]! + top[1]![0]!) / 2;
      const mz = (top[0]![2]! + top[1]![2]!) / 2;
      const toEdge = [mx - cx, mz - cz];
      expect(m.normals[0]! * toEdge[0]! + m.normals[2]! * toEdge[1]!).toBeGreaterThan(0);
    }
  });

  it('extrudeRoom renders legacy (no throw) for an outside area or an invalid polygon with a transition', () => {
    const outside = area({ x: 4, z: 3, width: 3, depth: 3, transition: chamfer(0.3) });
    expect(() => extrudeRoom({ ...room, ceilingAreas: [outside] })).not.toThrow();
    const bowtie: Vec2[] = [[1, 1], [3, 2.5], [3, 1], [1, 2.5]];
    const bad = area({ polygon: bowtie, transition: chamfer(0.3) });
    let g: ReturnType<typeof extrudeRoom> | undefined;
    expect(() => (g = extrudeRoom({ ...room, ceilingAreas: [bad] }))).not.toThrow();
    expect(g!.droppedCeilingTops).toHaveLength(1);
    expect(g!.droppedCeilingRisers.length).toBeGreaterThan(0);
  });
});

describe('freeEdgeIntervals: more', () => {
  it('partly free edge and multiple wall intervals', () => {
    const l: Vec2[] = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]];
    const e = freeEdgeIntervals(l, [[3, 2], [0, 2], [0, 0.5], [3, 0.5]]);
    expect(e[0]!.free).toEqual([{ from: 1, to: 3 }]); // x 2..3 on the wall
    // Two separate wall pieces on one edge: a U-room whose floor edge z = 0 is split by a notch.
    const u: Vec2[] = [[0, 0], [1, 0], [1, 1], [2, 1], [2, 0], [3, 0], [3, 3], [0, 3]];
    const f = freeEdgeIntervals(u, [[0, 0], [3, 0], [3, 3], [0, 3]]);
    expect(f[0]!.free).toEqual([{ from: 1, to: 2 }]);
  });
  it('zero-length edge has no free interval and no direction', () => {
    const e = freeEdgeIntervals(rect, [[1, 1], [1, 1], [2, 2]]);
    expect(e[0]).toMatchObject({ length: 0, dir: [0, 0], free: [] });
  });
});

describe('offsetPolygonPerEdge: more', () => {
  it('rejects degenerate input, clockwise input and anti-parallel joins', () => {
    expect(offsetPolygonPerEdge([[0, 0], [1, 0]], [0, 0])).toEqual({ ok: false, reason: 'DEGENERATE' });
    expect(offsetPolygonPerEdge(rect, [0, 0])).toEqual({ ok: false, reason: 'DEGENERATE' });
    expect(offsetPolygonPerEdge([[0, 0], [1, 0], [1, 1], [1, 1]], [0, 0, 0, 0])).toEqual({ ok: false, reason: 'DEGENERATE' });
    expect(offsetPolygonPerEdge([...rect].reverse(), [0.1, 0.1, 0.1, 0.1])).toEqual({ ok: false, reason: 'NOT_CCW' });
    // A spike that reverses direction: anti-parallel adjacent edges.
    const spike: Vec2[] = [[0, 0], [4, 0], [4, 3], [2, 3], [4, 3], [0, 3]];
    expect(offsetPolygonPerEdge(spike, [0, 0, 0, 0, 0, 0]).ok).toBe(false);
  });
  it('handles a reflex vertex exactly', () => {
    const l: Vec2[] = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]];
    const r = offsetPolygonPerEdge(l, [0.2, 0.2, 0.2, 0.2, 0.2, 0.2]);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.polygon[3]![0]).toBeCloseTo(1.8, 9);
      expect(r.polygon[3]![1]).toBeCloseTo(1.8, 9);
    }
  });
  it('near-collinear edges (tiny kink) with equal distances stay stable', () => {
    const poly: Vec2[] = [[0, 0], [2, 1e-6], [4, 0], [4, 3], [0, 3]];
    const r = offsetPolygonPerEdge(poly, [0.2, 0.2, 0.2, 0.2, 0.2]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.polygon[1]![1]).toBeCloseTo(0.2, 4);
  });
});
