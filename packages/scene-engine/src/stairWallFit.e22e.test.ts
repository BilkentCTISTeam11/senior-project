import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { defaultStairParams } from './stairDefaults';
import { fitStairBest } from './stairFitBest';
import { stairLayout } from './stairs';
import { polygonArea } from './polygon';
import { polygonIntersectionArea } from './stairOverlap';

const hall: Vec2[] = [[0, 0], [8, 0], [8, 4], [0, 4]];
describe('E22e wall fit', () => {
  it('seats a fixed-size stair on a wall, remains stable and respects avoidance', () => {
    const p = { ...defaultStairParams('STRAIGHT', 2.8), origin: [2, 2] as Vec2 };
    const f = fitStairBest(p, hall, 0, 2.8);
    expect(f.fits).toBe(true);
    const fitted = { ...p, origin: f.origin, direction: f.direction };
    const fp = stairLayout(fitted, 0, 2.8).footprint;
    expect(polygonIntersectionArea(fp, hall)).toBeCloseTo(Math.abs(polygonArea(fp)), 6);
    expect(fp.some(([x, z]) => Math.abs(x) < 1e-6 || Math.abs(z) < 1e-6 || Math.abs(x - 8) < 1e-6 || Math.abs(z - 4) < 1e-6)).toBe(true);
    expect(fitStairBest(fitted, hall, 0, 2.8)).toMatchObject({ origin: f.origin, direction: f.direction });
    expect(fitStairBest(p, hall, 0, 2.8, () => true).fits).toBe(false);
    expect(fitted.width).toBe(p.width);
    expect(fitted.treadDepth).toBe(p.treadDepth);
  });
});

function contactLength(fp: readonly Vec2[], polygon: readonly Vec2[]): number {
  let longest = 0;
  for (let i = 0; i < fp.length; i++) for (let j = 0; j < polygon.length; j++) {
    const a = fp[i]!, b = fp[(i + 1) % fp.length]!, c = polygon[j]!, d = polygon[(j + 1) % polygon.length]!;
    const dx = d[0] - c[0], dz = d[1] - c[1], len = Math.hypot(dx, dz);
    if (!len) continue;
    const cross = (p: Vec2) => Math.abs(dx * (p[1] - c[1]) - dz * (p[0] - c[0])) / len;
    if (cross(a) > 1e-6 || cross(b) > 1e-6) continue;
    const along = (p: Vec2) => ((p[0] - c[0]) * dx + (p[1] - c[1]) * dz) / len;
    longest = Math.max(longest, Math.min(len, Math.max(along(a), along(b))) - Math.max(0, Math.min(along(a), along(b))));
  }
  return longest;
}

describe('E22e geometric boundaries', () => {
  it.each(['L', 'U'] as const)('seats fixed-size %s in a rotated narrow hall', (type) => {
    const angle = 0.41, cs = Math.cos(angle), sn = Math.sin(angle);
    const transform = ([x, z]: Vec2): Vec2 => [5 + x * cs - z * sn, -2 + x * sn + z * cs];
    const room = ([[0, 0], [5, 0], [5, 2.8], [0, 2.8]] as Vec2[]).map(transform);
    const p = { ...defaultStairParams(type, 2.8), width: 0.7, treadDepth: 0.2, riserCount: 12, origin: transform([2, 1.4]), direction: -angle };
    const f = fitStairBest(p, room, 0, 2.8);
    expect(f.fits).toBe(true);
    const fitted = { ...p, origin: f.origin, direction: f.direction };
    const fp = stairLayout(fitted, 0, 2.8).footprint;
    expect(polygonIntersectionArea(fp, room)).toBeCloseTo(Math.abs(polygonArea(fp)), 6);
    expect(contactLength(fp, room)).toBeGreaterThan(0.1);
    expect(fitted.width).toBe(p.width);
    expect(fitted.riserCount).toBe(p.riserCount);
  });
  it('transforms coherently under rotation and translation', () => {
    const angle = 0.37, cs = Math.cos(angle), sn = Math.sin(angle);
    const transform = ([x, z]: Vec2): Vec2 => [10 + cs * x - sn * z, -3 + sn * x + cs * z];
    const p = { ...defaultStairParams('STRAIGHT', 2.8), origin: [2, 1] as Vec2 };
    const f = fitStairBest(p, hall, 0, 2.8);
    const turned = fitStairBest({ ...p, origin: transform(p.origin), direction: p.direction - angle }, hall.map(transform), 0, 2.8);
    expect(turned.fits).toBe(true);
    const expected = transform(f.origin);
    expect(turned.origin[0]).toBeCloseTo(expected[0], 6);
    expect(turned.origin[1]).toBeCloseTo(expected[1], 6);
    expect(turned.direction).toBeCloseTo(f.direction - angle, 6);
  });
  it('prefers a flight side over a nearby terminal edge', () => {
    const p = { ...defaultStairParams('STRAIGHT', 2.8), origin: [3.8, 2] as Vec2 };
    const f = fitStairBest(p, hall, 0, 2.8);
    const fp = stairLayout({ ...p, origin: f.origin, direction: f.direction }, 0, 2.8).footprint;
    expect(f.fits).toBe(true);
    expect(fp.filter(([, z]) => Math.abs(z) < 1e-6 || Math.abs(z - 4) < 1e-6).length).toBeGreaterThanOrEqual(2);
  });
  it('returns the valid current pose when all other candidates are blocked', () => {
    const p = { ...defaultStairParams('STRAIGHT', 2.8), origin: [2, 2] as Vec2 };
    const f = fitStairBest(p, hall, 0, 2.8, (c) => Math.hypot(c.origin[0] - 2, c.origin[1] - 2) > 0.01);
    expect(f.fits).toBe(true);
    expect(f.origin).toEqual(p.origin);
  });
  it('never bridges a narrow concave notch', () => {
    const room: Vec2[] = [[0, 0], [6, 0], [6, 4], [3.02, 4], [3.02, 1.8], [2.98, 1.8], [2.98, 4], [0, 4]];
    const p = { ...defaultStairParams('STRAIGHT', 2.8), origin: [2, 2] as Vec2 };
    const f = fitStairBest(p, room, 0, 2.8);
    expect(f.fits).toBe(true);
    const fp = stairLayout({ ...p, origin: f.origin, direction: f.direction }, 0, 2.8).footprint;
    expect(polygonIntersectionArea(fp, room)).toBeCloseTo(Math.abs(polygonArea(fp)), 6);
  });
});

describe('E22e heading retention', () => {
  it('keeps the current heading when a seated pose exists at it (an L in a 6 x 3 hall stays on heading 0)', () => {
    const room: Vec2[] = [[0, 0], [6, 0], [6, 3], [0, 3]];
    const base = { ...defaultStairParams('STRAIGHT', 2.8), width: 0.9, riserCount: 16, treadDepth: 0.27 };
    const l = { ...defaultStairParams('L', 2.8, base), origin: [0.2, 0.5] as Vec2, direction: 0 };
    const f = fitStairBest(l, room, 0, 2.8);
    expect(f.fits).toBe(true);
    expect(f.direction).toBeCloseTo(0, 9);
    const fp = stairLayout({ ...l, origin: f.origin, direction: f.direction }, 0, 2.8).footprint;
    expect(contactLength(fp, room)).toBeGreaterThan(0.1);
  });
});
