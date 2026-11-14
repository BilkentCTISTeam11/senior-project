import { describe, expect, it } from 'vitest';
import { type CeilingArea, type CurtainRail, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { CURTAIN_RAIL_STANDOFF, railLocalCeiling } from './curtainRails';
import { DEFAULT_SPOT_CLEARANCE, defaultSpotLayout } from './defaultSpots';
import { distancePointToSegment } from './geometry';

// A polygon dropped-ceiling area (LV-5c): readers that sample edges must use its real outline, not its bounding box.
const box = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const room = (areas: CeilingArea[], w = 4, d = 3): RoomDocument =>
  ({
    schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: box(0, 0, w, d), ceilingHeight: 2.7,
    openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: areas,
  }) as RoomDocument;
const polyArea = (polygon: Vec2[]): CeilingArea => {
  const xs = polygon.map((p) => p[0]), zs = polygon.map((p) => p[1]);
  return { id: 'a', x: Math.min(...xs), z: Math.min(...zs), width: Math.max(...xs) - Math.min(...xs), depth: Math.max(...zs) - Math.min(...zs), elevation: 0.4, polygon } as CeilingArea;
};

describe('curtainRails: a polygon area contributes its real outline edges', () => {
  // Physical meaning: the rod hangs at the standoff line z = s and its local ceiling is the lowest ceiling anywhere on it. Where the
  // rod clips a lowered area, even a few cm of it, the rail must stay below that lower ceiling. The local ceiling is only sampled at the
  // ends, the middle and either side of every edge the rod crosses, so a missing edge is a missing sample and a missed drop.
  const s = CURTAIN_RAIL_STANDOFF;
  const rail: Pick<CurtainRail, 'wallIndex' | 'offset' | 'length'> = { wallIndex: 0, offset: 0.2, length: 3 };
  it('a triangle tip that clips the rod line by 1.4 cm (between every old sample point) still lowers the rail', () => {
    // Apex (2.2, s - 0.02): the rod x 0.2..3.2 at z = s cuts a ~1.4 cm sliver of the tip. Ends, middle (1.7) and the bounding box
    // edges (x = 1, 3) are all outside the triangle, so only the hypotenuse crossings find it. Old code: 2.7.
    expect(railLocalCeiling(rail, room([polyArea([[1, 3], [3, 3], [2.2, s - 0.02]])]))).toBeCloseTo(2.3);
  });
  it('a concave comb: a 4 cm bar of the polygon crosses the rod while the bounding box edges are elsewhere (old code: 2.7)', () => {
    const comb = polyArea([[2.1, 0], [2.14, 0], [2.14, 2], [3.5, 2], [3.5, 3], [0.5, 3], [0.5, 2], [2.1, 2]]);
    // The bar x 2.1..2.14 is the only part under the rod (z = 0.22 < 2); the bbox verticals (x 0.5, 3.5) never touch the rod or its samples.
    expect(railLocalCeiling(rail, room([comb]))).toBeCloseTo(2.3);
  });
  it('control (passes on old code too): a rod through the notch of a U sees both prongs, a rod outside the polygon sees nothing', () => {
    const u = polyArea([[1, 0], [1.5, 0], [1.5, 2], [2.5, 2], [2.5, 0], [3, 0], [3, 3], [1, 3]]);
    expect(railLocalCeiling(rail, room([u]))).toBeCloseTo(2.3);
    const farTriangle = polyArea([[1, 3], [3, 3], [1, 1.5]]); // bbox z 1.5..3; the rod at z = 0.22 never reaches it
    expect(railLocalCeiling(rail, room([farTriangle]))).toBe(2.7);
    // Wrong lowering cannot come from the old bbox edges: the height at each sample is read through the polygon-aware point test.
  });
  it('rectangle areas are unchanged', () => {
    const rect = { id: 'r', x: 1, z: 0, width: 1, depth: 3, elevation: 0.4 } as CeilingArea;
    expect(railLocalCeiling(rail, room([rect]))).toBeCloseTo(2.3);
    expect(railLocalCeiling({ ...rail, offset: 2.2, length: 1.5 }, room([rect]))).toBe(2.7);
  });
});

describe('defaultSpots: clearance is kept from the polygon area\'s real edges', () => {
  const clearance = DEFAULT_SPOT_CLEARANCE.footprintRadius + DEFAULT_SPOT_CLEARANCE.ceilingEdge;
  const keepsClear = (outline: Vec2[], w: number, d: number) => {
    const { points } = defaultSpotLayout(room([polyArea(outline)], w, d));
    expect(points.length).toBeGreaterThan(0);
    for (const p of points)
      outline.forEach((a, i) => expect(distancePointToSegment(p, a, outline[(i + 1) % outline.length]!)).toBeGreaterThanOrEqual(clearance - 1e-9));
  };
  it('a concave L: no spot within the clearance of the inner notch edges (old code: bounding box ring only)', () => {
    keepsClear([[1, 1], [6, 1], [6, 3], [3, 3], [3, 5], [1, 5]], 7, 6);
  });
  it('no spot sits within the clearance of a triangle\'s hypotenuse', () => {
    const r = room([polyArea([[1, 1], [6, 1], [1, 5]])], 7, 6);
    const edges: [Vec2, Vec2][] = [[[1, 1], [6, 1]], [[6, 1], [1, 5]], [[1, 5], [1, 1]]];
    const { points } = defaultSpotLayout(r);
    expect(points.length).toBeGreaterThan(0);
    for (const p of points) for (const [a, b] of edges) expect(distancePointToSegment(p, a, b)).toBeGreaterThanOrEqual(clearance - 1e-9);
  });
});
