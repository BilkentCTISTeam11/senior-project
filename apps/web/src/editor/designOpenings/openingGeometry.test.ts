import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { alignedRotation, openingCorners, resizeFromCorner, rotateKnob, rotateTowards, snapToClearance, wallRotations } from './openingGeometry';

const square = (n: number): Vec2[] => [[0, 0], [n, 0], [n, n], [0, n]];
const near = (a: number, b: number, d = 1e-9) => expect(Math.abs(a - b)).toBeLessThan(d);
const o = { x: 3, z: 3, width: 1, depth: 1, rotationY: 0 };

describe('handle math (plan metres)', () => {
  it('corners follow the engine footprint order and rotation', () => {
    expect(openingCorners(o)).toEqual([[2.5, 2.5], [3.5, 2.5], [3.5, 3.5], [2.5, 3.5]]);
    const r = openingCorners({ ...o, rotationY: Math.PI / 2 });
    near(r[1]![0], 2.5);
    near(r[1]![1], 2.5); // u = (0, -1), v = (1, 0): corner 1 = centre + u*hw - v*hd
  });
  it('resizing a corner keeps the opposite corner, rounds to 1 cm and clamps to 0.30-3.00 m', () => {
    const r = resizeFromCorner(o, 2, [4.2, 3.9]);
    expect(r).toMatchObject({ x: 3.35, z: 3.2, width: 1.7, depth: 1.4, rotationY: 0 });
    expect(openingCorners(r)[0]).toEqual([2.5, 2.5]);
    const tiny = resizeFromCorner(o, 2, [2.6, 2.6]);
    expect(tiny).toMatchObject({ width: 0.3, depth: 0.3 });
    expect(openingCorners(tiny)[0]).toEqual([2.5, 2.5]);
    expect(resizeFromCorner(o, 2, [9, 9])).toMatchObject({ width: 3, depth: 3 });
  });
  it('resizing a rotated rectangle works in its own axes', () => {
    const rot = { ...o, rotationY: Math.PI / 2 };
    const opposite = openingCorners(rot)[0]!;
    const r = resizeFromCorner(rot, 2, [opposite[0] + 0.5, opposite[1] + 0.5]);
    near(openingCorners(r)[0]![0], opposite[0], 1e-2);
    expect(r.width).toBeGreaterThanOrEqual(0.3);
  });
  it('the rotate knob sits beyond the middle of the +width edge', () => {
    expect(rotateKnob(o, 0.3)).toEqual([3.8, 3]);
  });
  it('rotating towards a point: 15 degree steps, or a wall direction within 5 degrees', () => {
    const p = (deg: number): Vec2 => [3 + Math.cos((deg * Math.PI) / 180), 3 - Math.sin((deg * Math.PI) / 180)];
    near(rotateTowards(o, p(32), square(6), true), (30 * Math.PI) / 180, 1e-3);
    near(rotateTowards(o, p(2), square(6), true), 0, 1e-3);
    near(rotateTowards(o, p(32), square(6), false), (32 * Math.PI) / 180, 1e-3);
    expect(wallRotations(square(6)).every((r) => Math.abs(r) < 1e-9)).toBe(true);
  });
  it('align picks the wall direction nearest the centre, mod 90 degrees', () => {
    const tilted: Vec2[] = [[0, 0], [6, 1], [5, 7], [-1, 6]]; // a slightly rotated room
    const r = alignedRotation({ ...o, x: 3, z: 0.5 }, tilted);
    expect(Math.abs(r)).toBeLessThan(Math.PI / 4);
    near(alignedRotation({ ...o, rotationY: 0.2 }, square(6)), 0, 1e-6);
  });
  it('a moved opening snaps to the 0.50 m clearance line within the tolerance, never otherwise', () => {
    const near1 = snapToClearance({ ...o, x: 1.03, z: 3 }, square(6), 0.1); // left edge 0.53 from the wall at x = 0
    expect(near1.x).toBe(1);
    const far = snapToClearance({ ...o, x: 1.3, z: 3 }, square(6), 0.1);
    expect(far.x).toBe(1.3);
    const corner = snapToClearance({ ...o, x: 1.04, z: 1.06 }, square(6), 0.1); // both axes
    expect(corner).toMatchObject({ x: 1, z: 1 });
  });
});
