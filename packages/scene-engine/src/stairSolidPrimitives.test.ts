import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { convexPieces, polygonIsConvex, intersectSolidPrisms, solidBoundsOverlap, solidPrismBounds, type SolidPrism } from './stairSolidPrimitives';
const box = (x0: number, z0: number, x1: number, z1: number, minY = 0, maxY = 2): SolidPrism => ({ polygon: [[x0, z0], [x1, z0], [x1, z1], [x0, z1]] as Vec2[], minY, maxY });
describe('solid prism kernel', () => {
  it('uses linear 1 mm penetration and allows contact', () => {
    const wall = box(0, 0, 1, 1);
    expect(intersectSolidPrisms(wall, box(1, 0, 2, 1))).toBeNull();
    expect(intersectSolidPrisms(wall, box(0.9995, 0, 2, 1))).toBeNull();
    const witness = intersectSolidPrisms(wall, box(0.998, 0, 2, 1));
    expect(witness).not.toBeNull();
    expect(witness![0]).toBeGreaterThan(0.998);
    expect(witness![0]).toBeLessThan(1);
  });
  it('detects full containment and respects elevation separation', () => {
    const solid = box(0, 0, 2, 2);
    expect(intersectSolidPrisms(solid, box(0.5, 0.5, 0.55, 0.55))).not.toBeNull();
    expect(intersectSolidPrisms(solid, box(0.5, 0.5, 1, 1, 2, 3))).toBeNull();
    expect(solidBoundsOverlap(solidPrismBounds(solid)!, solidPrismBounds(box(10, 10, 11, 11))!)).toBe(false);
  });
});

describe('convexPieces (E22d)', () => {
  const area = (p: readonly Vec2[]) => Math.abs(p.reduce((sum, a, i) => { const b = p[(i + 1) % p.length]!; return sum + a[0] * b[1] - b[0] * a[1]; }, 0)) / 2;
  it('keeps a convex polygon as it is', () => {
    const square: Vec2[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
    expect(convexPieces(square)).toEqual([square]);
  });
  it('splits a bow-tie into two convex lobes that cover both triangles', () => {
    const pieces = convexPieces([[0, 0], [2, 0], [0, 1], [2, 1]]);
    expect(pieces).toHaveLength(2);
    pieces.forEach((p) => expect(polygonIsConvex(p)).toBe(true));
    expect(pieces.reduce((s, p) => s + area(p), 0)).toBeCloseTo(1, 9);
  });
  it('ear-clips a simple concave polygon without losing area', () => {
    const l: Vec2[] = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]];
    const pieces = convexPieces(l);
    pieces.forEach((p) => expect(polygonIsConvex(p)).toBe(true));
    expect(pieces.reduce((s, p) => s + area(p), 0)).toBeCloseTo(3, 9);
  });
  it('returns nothing for a degenerate polygon', () => {
    expect(convexPieces([[0, 0], [1, 0], [2, 0]])).toEqual([]);
  });
});
