import { describe, expect, it } from 'vitest';
import { boundsOf, degToRad, footprintPolygons, labelPoint, radToDeg, unitFootprintToBuilding } from './footprint';

const square: [number, number][] = [[0, 0], [2, 0], [2, 1], [0, 1]];
const close = (a: readonly (readonly number[])[], b: readonly (readonly number[])[]) => {
  expect(a).toHaveLength(b.length);
  a.forEach((p, i) => { expect(p[0]).toBeCloseTo(b[i]![0]!, 9); expect(p[1]).toBeCloseTo(b[i]![1]!, 9); });
};

describe('unitFootprintToBuilding', () => {
  it('translates with no rotation', () => {
    close(unitFootprintToBuilding(square, { bx: 10, bz: -4, bRotationY: 0 })!, [[10, -4], [12, -4], [12, -3], [10, -3]]);
  });
  it('rotates about +Y first (x\' = x cos + z sin, z\' = -x sin + z cos), then translates', () => {
    // 90 degrees: (x, z) -> (z, -x)
    close(unitFootprintToBuilding(square, { bx: 5, bz: 5, bRotationY: Math.PI / 2 })!, [[5, 5], [5, 3], [6, 3], [6, 5]]);
  });
  it('returns null for an unplaced unit', () => {
    expect(unitFootprintToBuilding(square, null)).toBeNull();
  });
  it('maps an empty outline to an empty one', () => {
    expect(unitFootprintToBuilding([], { bx: 1, bz: 1, bRotationY: 1 })).toEqual([]);
  });
});

describe('plan helpers', () => {
  const unit = { homeId: 'h1', by: 0, fallback: false, placement: { bx: 1, bz: 1, bRotationY: 0 }, outline: [[square, [[0.5, 0.25], [1, 0.25], [1, 0.75]]]] };
  it('keeps holes after the outer ring and computes bounds and a label point', () => {
    const polys = footprintPolygons([unit]);
    expect(polys).toHaveLength(1);
    expect(polys[0]!.rings).toHaveLength(2);
    expect(boundsOf(polys)).toEqual({ minX: 1, minZ: 1, maxX: 3, maxZ: 2 });
    close([labelPoint(polys)!], [[2, 1.5]]);
  });
  it('has no bounds for no polygons', () => {
    expect(boundsOf([])).toBeNull();
    expect(labelPoint([])).toBeNull();
  });
  it('converts degrees and radians', () => {
    expect(radToDeg(Math.PI)).toBeCloseTo(180);
    expect(degToRad(90)).toBeCloseTo(Math.PI / 2);
  });
});
