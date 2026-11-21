import { describe, expect, it } from 'vitest';
import type { CeilingArea, RaisedArea, Vec2 } from '@keyif/scene-schema';
import { extrudeRoom, type MeshData } from './extrude';
import { freeEdgeIntervals, ceilingAreaOutline, droppedCeilingWallCaps } from './ceilingAreas';
import { raisedRiserSegments, raisedWallCapSegments } from './floorProfile';
import { raisedOutline } from './raisedAreas';
import { applyStairwellCut } from './roomStairwell';
import { mergeIntervals } from './wallCoincidence';

const H = 2.7;
const rect: Vec2[] = [[0, 0], [5, 0], [5, 4], [0, 4]];
const room = { floorPolygon: rect, ceilingHeight: H };

const raised = (over: Partial<RaisedArea> = {}): RaisedArea =>
  ({ id: 'r', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3, ...over }) as RaisedArea;
const dropped = (over: Partial<CeilingArea> = {}): CeilingArea =>
  ({ id: 'a', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3, ...over }) as CeilingArea;

const verts = (m: MeshData) =>
  Array.from({ length: m.positions.length / 3 }, (_, i) => [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!] as const);
/** Geometric normal of every triangle agrees (dot > 0) with the stored horizontal normal. */
function windingFacesNormal(m: MeshData): boolean {
  const p = verts(m);
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => p[m.indices[t + k]!]!) as [readonly number[], readonly number[], readonly number[]];
    const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
    const v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
    const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    if (Math.hypot(n[0]!, n[1]!, n[2]!) < 1e-9) continue; // a degenerate (zero-area) triangle faces nowhere
    if (n[0]! * m.normals[0]! + n[2]! * m.normals[2]! <= 1e-12) return false;
  }
  return true;
}
const yRange = (m: MeshData) => {
  const ys = verts(m).map((v) => v[1]);
  return [Math.min(...ys), Math.max(...ys)] as const;
};
/** Every vertex within 1 mm of the vertical plane `axis` = `value`. */
const onWall = (m: MeshData, axis: 0 | 2, value: number) => verts(m).every((v) => Math.abs(v[axis] - value) < 1e-3);
const capLength = (m: MeshData) => {
  const p = verts(m);
  return Math.max(...p.map((a) => Math.max(...p.map((b) => Math.hypot(a[0] - b[0], a[2] - b[2])))));
};

describe('raised wall caps (LV-8c)', () => {
  it('against one wall: one cap on the wall line, 0..elevation, facing into the room', () => {
    const g = extrudeRoom({ ...room, raisedAreas: [raised({ x: 0, z: 1 })] });
    expect(g.raisedWallCaps).toHaveLength(1);
    const cap = g.raisedWallCaps[0]!;
    expect(onWall(cap, 0, 0)).toBe(true);
    expect(yRange(cap)).toEqual([0, expect.closeTo(0.3, 6)]);
    expect(capLength(cap)).toBeCloseTo(1.5, 6);
    expect([cap.normals[0], cap.normals[2]]).toEqual([1, 0]);
    expect(windingFacesNormal(cap)).toBe(true);
  });

  it('in a corner: a cap on each of the two walls', () => {
    const g = extrudeRoom({ ...room, raisedAreas: [raised({ x: 0, z: 0 })] });
    expect(g.raisedWallCaps).toHaveLength(2);
    const onX = g.raisedWallCaps.find((c) => onWall(c, 0, 0))!;
    const onZ = g.raisedWallCaps.find((c) => onWall(c, 2, 0))!;
    expect(onX && onZ).toBeTruthy();
    expect(capLength(onX)).toBeCloseTo(1.5, 6);
    expect(capLength(onZ)).toBeCloseTo(2, 6);
    expect(onZ.normals[0]).toBeCloseTo(0, 9);
    expect(onZ.normals[2]).toBe(1);
    for (const c of g.raisedWallCaps) expect(windingFacesNormal(c)).toBe(true);
  });

  it('property: risers + caps = the full outline length; a free-standing platform has no cap', () => {
    const cases: RaisedArea[] = [
      raised(), raised({ x: 0, z: 1 }), raised({ x: 0, z: 0 }), raised({ x: 0, z: 0, width: 5, depth: 4 }),
      raised({ x: 3, z: 2, width: 2, depth: 2 }),
    ];
    for (const a of cases) {
      const risers = raisedRiserSegments(rect, [a]).reduce((s, r) => s + (r.to - r.from), 0);
      const caps = raisedWallCapSegments(rect, [a]).reduce((s, r) => s + (r.to - r.from), 0);
      const outline = raisedOutline(a);
      const perimeter = outline.reduce((s, p, i) => {
        const q = outline[(i + 1) % outline.length]!;
        return s + Math.hypot(q[0] - p[0], q[1] - p[1]);
      }, 0);
      expect(Math.abs(risers + caps - perimeter)).toBeLessThan(1e-5);
    }
    expect(extrudeRoom({ ...room, raisedAreas: [raised()] }).raisedWallCaps).toHaveLength(0);
  });

  it('merges overlapping covered intervals and keeps raisedRisers unchanged', () => {
    expect(mergeIntervals([{ from: 2, to: 3 }, { from: 0, to: 1.5 }, { from: 1, to: 2.5 }])).toEqual([{ from: 0, to: 3 }]);
    const geo = extrudeRoom({ ...room, raisedAreas: [raised({ x: 0, z: 0 })] });
    expect(geo.raisedRisers).toHaveLength(2); // the two free edges only, as before
  });
});

describe('dropped ceiling wall caps (LV-8c)', () => {
  const sum = (caps: ReturnType<typeof droppedCeilingWallCaps>) =>
    caps.reduce((s, c) => s + Math.hypot(c.points[1][0] - c.points[0][0], c.points[1][2] - c.points[0][2]), 0);

  it('vertical step against a wall: a rectangle from h down to the dropped height', () => {
    const g = extrudeRoom({ ...room, ceilingAreas: [dropped({ x: 0, z: 1 })] });
    expect(g.droppedCeilingWallCaps).toHaveLength(1);
    const cap = g.droppedCeilingWallCaps[0]!;
    expect(onWall(cap, 0, 0)).toBe(true);
    expect(yRange(cap)[0]).toBeCloseTo(H - 0.3, 6);
    expect(yRange(cap)[1]).toBeCloseTo(H, 6);
    expect(capLength(cap)).toBeCloseTo(1.5, 6);
    expect(windingFacesNormal(cap)).toBe(true);
    expect(g.droppedCeilingRisers).toHaveLength(3);
    // property: free risers + caps = perimeter
    const a = dropped({ x: 0, z: 1 });
    const free = freeEdgeIntervals(rect, ceilingAreaOutline(a)).reduce((s, e) => s + e.free.reduce((t, f) => t + f.to - f.from, 0), 0);
    expect(Math.abs(free + sum(droppedCeilingWallCaps(rect, a, H)) - 7)).toBeLessThan(1e-5);
  });

  it('a free-standing dropped area has no cap', () => {
    expect(extrudeRoom({ ...room, ceilingAreas: [dropped()] }).droppedCeilingWallCaps).toHaveLength(0);
  });

  it('CHAMFER against a wall: one trapezoid in the wall plane, between the inclined band ends', () => {
    const a = dropped({ x: 0, z: 1, transition: { kind: 'CHAMFER', run: 0.5 } });
    const g = extrudeRoom({ ...room, ceilingAreas: [a] });
    expect(g.droppedCeilingRisers).toHaveLength(0);
    expect(g.droppedCeilingWallCaps).toHaveLength(1);
    const cap = g.droppedCeilingWallCaps[0]!;
    expect(onWall(cap, 0, 0)).toBe(true);
    const p = verts(cap);
    expect(p.filter((v) => Math.abs(v[1] - H) < 1e-6)).toHaveLength(2);
    // The bottom edge is the flat remainder on the wall line: inset by the run at both free neighbours.
    const bottom = p.filter((v) => Math.abs(v[1] - (H - 0.3)) < 1e-6);
    expect(bottom).toHaveLength(2);
    expect(Math.min(...bottom.map((v) => v[2]))).toBeCloseTo(1.5, 5);
    expect(Math.max(...bottom.map((v) => v[2]))).toBeCloseTo(2.0, 5);
    expect(windingFacesNormal(cap)).toBe(true);
  });

  it('CHAMFER with two wall edges (corner): two caps', () => {
    const a = dropped({ x: 0, z: 0, transition: { kind: 'CHAMFER', run: 0.5 } });
    const g = extrudeRoom({ ...room, ceilingAreas: [a] });
    expect(g.droppedCeilingWallCaps).toHaveLength(2);
    for (const c of g.droppedCeilingWallCaps) expect(windingFacesNormal(c)).toBe(true);
  });

  it('FULL split ending on two walls: two caps tapering from h at the cut to the full drop', () => {
    const a = dropped({
      x: 0, z: 0, width: 5, depth: 4, elevation: 0.3,
      polygon: [[0, 0], [5, 4], [0, 4]],
      split: { a: [0, 0], b: [5, 4], side: 1 },
      transition: { kind: 'FULL' },
    });
    const g = extrudeRoom({ ...room, ceilingAreas: [a] });
    expect(g.droppedCeilingRisers).toHaveLength(0);
    expect(g.droppedCeilingWallCaps).toHaveLength(2);
    const left = g.droppedCeilingWallCaps.find((c) => onWall(c, 0, 0))!;
    const top = g.droppedCeilingWallCaps.find((c) => onWall(c, 2, 4))!;
    expect(left && top).toBeTruthy();
    // On x = 0 the plane runs from h at z = 0 (on the cut) to the full drop at z = 4.
    const lowest = verts(left).reduce((m, v) => (v[1] < m[1] ? v : m));
    expect(lowest[2]).toBeCloseTo(4, 6);
    expect(lowest[1]).toBeCloseTo(H - 0.3, 6);
    expect(verts(left).filter((v) => Math.abs(v[1] - H) < 1e-6).length).toBeGreaterThanOrEqual(2);
    expect(windingFacesNormal(left)).toBe(true);
    expect(windingFacesNormal(top)).toBe(true);
    expect([left.normals[0], left.normals[2]]).toEqual([1, 0]);
    expect(top.normals[0]).toBeCloseTo(0, 9);
    expect(top.normals[2]).toBe(-1);
  });

  it('a ceiling frame produces no cap (its lip riser already spans the perimeter)', () => {
    const g = extrudeRoom({ ...room, ceilingFrame: { width: 0.4, elevation: 0.2 } });
    expect(g.droppedCeilingWallCaps).toHaveLength(0);
    expect(g.ceilingFrameRisers.length).toBeGreaterThan(0);
  });
});

describe('wall caps and the stairwell cut (LV-8c)', () => {
  const live = { ...room, raisedAreas: [raised({ x: 0, z: 1 })], ceilingAreas: [dropped({ x: 0, z: 1 })] };
  const capBounds = (caps: MeshData[]) => {
    const zs = caps.flatMap((m) => verts(m).map((v) => v[2]));
    return [Math.min(...zs), Math.max(...zs)] as const;
  };

  it('a hole off the wall leaves the caps as they are', () => {
    const geo = extrudeRoom(live);
    const cut = applyStairwellCut(geo, live, [[[0.5, 1.2], [1.5, 1.2], [1.5, 2.2], [0.5, 2.2]]]);
    expect(cut).not.toBe(geo);
    expect(cut.raisedWallCaps).toHaveLength(1);
    expect(cut.raisedWallCaps[0]).toBe(geo.raisedWallCaps[0]);
    expect(cut.droppedCeilingWallCaps).toBe(geo.droppedCeilingWallCaps);
  });

  it('a hole touching the wall removes the platform cap where it reaches the wall, keeping the rest', () => {
    const geo = extrudeRoom(live); // the cap spans z 1..2.5 on x = 0
    const cut = applyStairwellCut(geo, live, [[[0, 1.5], [1, 1.5], [1, 2], [0, 2]]]);
    expect(cut.raisedWallCaps).toHaveLength(2);
    const bounds = cut.raisedWallCaps.map((m) => capBounds([m])).sort((a, b) => a[0] - b[0]);
    expect(bounds[0]![0]).toBeCloseTo(1, 6);
    expect(bounds[0]![1]).toBeCloseTo(1.5, 6);
    expect(bounds[1]![0]).toBeCloseTo(2, 6);
    expect(bounds[1]![1]).toBeCloseTo(2.5, 6);
    for (const m of cut.raisedWallCaps) {
      expect(onWall(m, 0, 0)).toBe(true);
      expect(windingFacesNormal(m)).toBe(true);
    }
    // The ceiling caps are not affected by a floor opening.
    expect(cut.droppedCeilingWallCaps).toBe(geo.droppedCeilingWallCaps);
  });

  it('a hole covering the whole cap removes it', () => {
    const geo = extrudeRoom(live);
    const cut = applyStairwellCut(geo, live, [[[0, 0.8], [1, 0.8], [1, 2.8], [0, 2.8]]]);
    expect(cut.raisedWallCaps).toHaveLength(0);
  });
});

describe('wall caps on polygon rooms, openings and frames (LV-8c)', () => {
  // A collinear vertex at (2, 0) and a diagonal wall from (3, 4) to (0, 2).
  const poly: Vec2[] = [[0, 0], [2, 0], [5, 0], [5, 4], [3, 4], [0, 2]];
  const finite = (g: ReturnType<typeof extrudeRoom>) =>
    [...g.raisedWallCaps, ...g.droppedCeilingWallCaps].every((m) =>
      [...m.positions, ...m.normals, ...m.uvs].every(Number.isFinite),
    );
  /** Distance of every vertex of `m` from the infinite line a-b, in plan. */
  const offLine = (m: MeshData, a: Vec2, b: Vec2) => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return Math.max(...verts(m).map((v) => Math.abs((b[0] - a[0]) * (v[2] - a[1]) - (b[1] - a[1]) * (v[0] - a[0])) / len));
  };

  it('a collinear vertex merges the two covered intervals into one cap [0, 5]', () => {
    const area = raised({ x: 0, z: 0, width: 5, depth: 1 });
    const segs = raisedWallCapSegments(poly, [area]).filter((s) => s.dir[0] === 1);
    expect(segs.map((s) => [s.from, s.to])).toEqual([[0, 5]]);
    const g = extrudeRoom({ floorPolygon: poly, ceilingHeight: H, raisedAreas: [area] });
    const bottom = g.raisedWallCaps.find((c) => onWall(c, 2, 0))!;
    expect(capLength(bottom)).toBeCloseTo(5, 6);
    expect(finite(g)).toBe(true);
  });

  it('a polygon area against the diagonal wall: vertical step cap on the diagonal, facing into the room', () => {
    const a = dropped({ x: 0, z: 0, width: 5, depth: 4, polygon: [[0, 2], [3, 4], [3, 1], [0, 1]] });
    const caps = droppedCeilingWallCaps(poly, a, H);
    const diagonal = caps.filter((c) => Math.abs(c.normal[0]) > 0.1 && Math.abs(c.normal[1]) > 0.1);
    expect(diagonal).toHaveLength(1);
    const q = diagonal[0]!;
    expect(Math.hypot(q.normal[0], q.normal[1])).toBeCloseTo(1, 9);
    // The room interior lies to the lower-left of the diagonal: the normal points toward (0, 0) from the wall midpoint.
    expect(q.normal[0] * (0 - 1.5) + q.normal[1] * (0 - 3)).toBeGreaterThan(0);
    const g = extrudeRoom({ floorPolygon: poly, ceilingHeight: H, ceilingAreas: [a] });
    expect(finite(g)).toBe(true);
    const mesh = g.droppedCeilingWallCaps.find((m) => offLine(m, [0, 2], [3, 4]) < 1e-3)!;
    expect(mesh).toBeTruthy();
    expect(windingFacesNormal(mesh)).toBe(true);
  });

  it('CHAMFER on the diagonal: the flat corners sit on the wall line', () => {
    const a = dropped({ x: 0, z: 0, width: 5, depth: 4, polygon: [[0, 2], [3, 4], [3, 1], [0, 1]], transition: { kind: 'CHAMFER', run: 0.4 } });
    const g = extrudeRoom({ floorPolygon: poly, ceilingHeight: H, ceilingAreas: [a] });
    expect(g.droppedCeilingRisers).toHaveLength(0); // a valid CHAMFER, not the legacy fallback
    const mesh = g.droppedCeilingWallCaps.find((m) => offLine(m, [0, 2], [3, 4]) < 1e-3)!;
    expect(mesh).toBeTruthy();
    const ys = verts(mesh).map((v) => v[1]);
    expect(Math.min(...ys)).toBeCloseTo(H - 0.3, 6);
    expect(Math.max(...ys)).toBeCloseTo(H, 6);
    expect(offLine(mesh, [0, 2], [3, 4])).toBeLessThan(1e-3);
    expect(finite(g)).toBe(true);
  });

  it('a FULL split cutting through the room: caps on the three wall edges, none on the cut, no NaN', () => {
    const a = dropped({
      x: 0, z: 0, width: 5, depth: 4, polygon: rect, split: { a: [2, 0], b: [2, 4], side: 1 }, transition: { kind: 'FULL' },
    });
    const g = extrudeRoom({ ...room, ceilingAreas: [a] });
    expect(g.droppedCeilingRisers).toHaveLength(0);
    expect(g.droppedCeilingWallCaps).toHaveLength(3);
    expect(finite(g)).toBe(true);
    // Nothing stands on the cut line x = 2.
    expect(g.droppedCeilingWallCaps.some((m) => onWall(m, 0, 2))).toBe(false);
    // The region is the side x <= 2: the far wall x = 0 carries the full drop.
    const far = g.droppedCeilingWallCaps.find((m) => onWall(m, 0, 0))!;
    expect(yRange(far)[0]).toBeCloseTo(H - 0.3, 6);
    for (const m of g.droppedCeilingWallCaps) expect(windingFacesNormal(m)).toBe(true);
  });

  it('a door in the cap\'s wall: the cap fills the lowest part of the opening (accepted, spec §3.7)', () => {
    // Wall 3 is x = 0 running (0,4) -> (0,0); offset 1.6 / width 0.9 puts the door at z 1.5..2.4, inside the platform's z 1..2.5.
    const door = { id: 'd', wallIndex: 3, type: 'DOOR', width: 0.9, height: 2.0, sillHeight: 0, offset: 1.6, swing: 'NONE' } as never;
    const g = extrudeRoom({ ...room, openings: [door], raisedAreas: [raised({ x: 0, z: 1 })] });
    expect(g.raisedWallCaps).toHaveLength(1);
    const cap = g.raisedWallCaps[0]!;
    const zs = verts(cap).map((v) => v[2]);
    expect(Math.min(...zs)).toBeLessThanOrEqual(1.5);
    expect(Math.max(...zs)).toBeGreaterThanOrEqual(2.4);
    expect(yRange(cap)[0]).toBe(0);
    expect(yRange(cap)[1]).toBeCloseTo(0.3, 6);
  });

  it('a ceiling frame plus a dropped area: the frame adds no cap, only the area\'s own', () => {
    const area = dropped({ x: 0, z: 1 });
    const withFrame = extrudeRoom({ ...room, ceilingAreas: [area], ceilingFrame: { width: 0.4, elevation: 0.2 } });
    const without = extrudeRoom({ ...room, ceilingAreas: [area] });
    expect(withFrame.ceilingFrameRisers.length).toBeGreaterThan(0);
    expect(withFrame.droppedCeilingWallCaps).toHaveLength(without.droppedCeilingWallCaps.length);
    expect(withFrame.droppedCeilingWallCaps).toHaveLength(1);
  });
});
