import { describe, expect, it } from 'vitest';
import { intersectConvexSolids, intersectSolidSurface, type ConvexSolid } from './stairConvexSolids';
function box(x0: number, x1: number, y0 = 0, y1 = 1, z0 = 0, z1 = 1): ConvexSolid {
  return { vertices: [[x0,y0,z0],[x1,y0,z0],[x1,y0,z1],[x0,y0,z1],[x0,y1,z0],[x1,y1,z0],[x1,y1,z1],[x0,y1,z1]], faces: [[0,1,2,3],[4,7,6,5],[0,4,5,1],[1,5,6,2],[2,6,7,3],[3,7,4,0]] };
}
describe('3D convex solid intersection', () => {
  it('handles containment, touch, and the linear tolerance', () => {
    expect(intersectConvexSolids(box(0,1), box(0.2,0.3))).not.toBeNull();
    expect(intersectConvexSolids(box(0,1), box(1,2))).toBeNull();
    expect(intersectConvexSolids(box(0,1), box(0.9995,2))).toBeNull();
    const w = intersectConvexSolids(box(0,1), box(0.998,2))!;
    expect(w[0]).toBeGreaterThan(0.998); expect(w[0]).toBeLessThan(1);
  });
  it('handles a sloping convex rail against a box', () => {
    const slope = box(0,2,0,0.1,0,0.1);
    const rail: ConvexSolid = { ...slope, vertices: slope.vertices.map(([x,y,z]) => [x,y+x,z]) };
    const hit = intersectConvexSolids(rail, box(1,1.2,1.05,1.3,0.02,0.08));
    expect(hit).not.toBeNull();
    expect(intersectConvexSolids(rail, box(1,1.2,0,0.5,0.02,0.08))).toBeNull();
  });
  it('clips a zero-thickness sheet to the inset obstacle interior', () => {
    const surface = [[0.2, 0.5, 0.5], [0.8, 0.5, 0.5], [0.5, 0.8, 0.5]] as const;
    expect(intersectSolidSurface(surface, box(0, 1))).not.toBeNull();
    expect(intersectSolidSurface([[0,0.2,0.2], [0,0.8,0.2], [0,0.5,0.8]], box(0, 1))).toBeNull();
    expect(intersectSolidSurface([[0.0005,0.2,0.2], [0.0005,0.8,0.2], [0.0005,0.5,0.8]], box(0, 1))).toBeNull();
  });
  it('rejects malformed solids rather than returning clear', () => {
    expect(() => intersectConvexSolids({ vertices: [[0,0,0]], faces: [] }, box(0,1))).toThrow('SOLID_INVALID');
  });
});
