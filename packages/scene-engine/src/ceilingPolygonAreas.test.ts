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
  const s = CURTAIN_RAIL_STANDOFF;
  const rail: Pick<CurtainRail, 'wallIndex' | 'offset' | 'length'> = { wallIndex: 0, offset: 0.2, length: 3 };
  it('a triangle tip that pokes just over the rod line (between every old sample) lowers the rail', () => {
    // Apex (2.2, s - 0.02): the rod line x 0.2..3.2 at z = s cuts only a ~1.4 cm sliver of the tip. The ends, midpoint (1.7) and the
    // bounding box edges (x = 1 and 3) are all outside the triangle, so only the hypotenuse crossings find it.
    const tri = polyArea([[1, 3], [3, 3], [2.2, s - 0.02]]);
    expect(railLocalCeiling(rail, room([tri]))).toBeCloseTo(2.3);
  });
  it('an L-shaped polygon: the rod runs through the notch (inside the bounding box) and sees only the arm it crosses', () => {
    const l = polyArea([[1, 0], [3, 0], [3, 0.4], [2, 0.4], [2, 3], [1, 3]]);
    // The rod is at z = 0.22 (< 0.4): it runs along the L's foot (x 1..3), so the rail is lowered; a rod past the foot is not.
    expect(s).toBeLessThan(0.4);
    expect(railLocalCeiling(rail, room([l]))).toBeCloseTo(2.3);
    const notch = polyArea([[1, 1], [3, 1], [3, 3], [2, 3], [2, 1.5], [1, 1.5]]);
    expect(railLocalCeiling(rail, room([notch]))).toBe(2.7);
  });
  it('a rod outside the triangle but inside its bounding box does not see the drop', () => {
    const tri = polyArea([[1, 3], [3, 3], [1, 1.5]]); // bbox z 1.5..3, the rod is at z = s < 1.5
    expect(s).toBeLessThan(1.5);
    expect(railLocalCeiling(rail, room([tri]))).toBe(2.7);
    const rail2: Pick<CurtainRail, 'wallIndex' | 'offset' | 'length'> = { wallIndex: 2, offset: 0.2, length: 3 };
    // On the far wall (z = 3 - s) the rod is inside the bounding box but past the hypotenuse for x > 1 + small: crosses it.
    expect(railLocalCeiling(rail2, room([tri]))).toBeCloseTo(2.3);
  });
  it('rectangle areas are unchanged', () => {
    const rect = { id: 'r', x: 1, z: 0, width: 1, depth: 3, elevation: 0.4 } as CeilingArea;
    expect(railLocalCeiling(rail, room([rect]))).toBeCloseTo(2.3);
    expect(railLocalCeiling({ ...rail, offset: 2.2, length: 1.5 }, room([rect]))).toBe(2.7);
  });
});

describe('defaultSpots: clearance is kept from the polygon area\'s real edges', () => {
  it('no spot sits within the clearance of a triangle\'s hypotenuse', () => {
    const r = room([polyArea([[1, 1], [6, 1], [1, 5]])], 7, 6);
    const edges: [Vec2, Vec2][] = [[[1, 1], [6, 1]], [[6, 1], [1, 5]], [[1, 5], [1, 1]]];
    const clearance = DEFAULT_SPOT_CLEARANCE.footprintRadius + DEFAULT_SPOT_CLEARANCE.ceilingEdge;
    const { points } = defaultSpotLayout(r);
    expect(points.length).toBeGreaterThan(0);
    for (const p of points) for (const [a, b] of edges) expect(distancePointToSegment(p, a, b)).toBeGreaterThanOrEqual(clearance - 1e-9);
  });
});
