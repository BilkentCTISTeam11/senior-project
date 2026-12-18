import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon } from '@keyif/scene-schema';
import {
  ensureCounterClockwise,
  isCounterClockwise,
  pointInPolygon,
  polygonArea,
  validatePolygon,
  wallsOf,
} from './polygon';

describe('polygon', () => {
  const rect = rectangularRoomPolygon(4.2, 3.6);

  it('rectangular helper is counter-clockwise with the expected area', () => {
    expect(isCounterClockwise(rect)).toBe(true);
    expect(polygonArea(rect)).toBeCloseTo(15.12, 6);
  });

  it('accepts a simple polygon', () => {
    expect(validatePolygon(rect)).toEqual([]);
  });

  it('rejects fewer than three vertices', () => {
    expect(
      validatePolygon([
        [0, 0],
        [1, 0],
      ]).map((i) => i.code),
    ).toEqual(['TOO_FEW_VERTICES']);
  });

  it('rejects a bow-tie (self-intersecting) polygon', () => {
    const bowtie = [
      [0, 0],
      [2, 2],
      [2, 0],
      [0, 2],
    ] as const;
    const codes = validatePolygon(bowtie.map(([x, z]) => [x, z])).map((i) => i.code);
    expect(codes).toContain('SELF_INTERSECTING');
  });

  it('rejects duplicated corners', () => {
    const dup = [
      [0, 0],
      [0, 0],
      [3, 0],
      [3, 3],
    ] as const;
    expect(validatePolygon(dup.map(([x, z]) => [x, z])).map((i) => i.code)).toEqual([
      'DEGENERATE_EDGE',
    ]);
  });

  it('normalises clockwise input to counter-clockwise', () => {
    const cw = [...rect].reverse();
    expect(isCounterClockwise(cw)).toBe(false);
    expect(isCounterClockwise(ensureCounterClockwise(cw))).toBe(true);
  });

  it('classifies points inside, outside and on the boundary', () => {
    expect(pointInPolygon([1, 1], rect)).toBe(true);
    expect(pointInPolygon([5, 1], rect)).toBe(false);
    expect(pointInPolygon([0, 1.5], rect)).toBe(true);
  });

  it('computes walls with inward normals', () => {
    const walls = wallsOf(rect);
    expect(walls).toHaveLength(4);
    expect(walls[0]!.length).toBeCloseTo(4.2);
    // Wall 0 runs along +X at z=0; the room lies at z>0, so the inward normal points +Z.
    expect(walls[0]!.inwardNormal[0]).toBeCloseTo(0);
    expect(walls[0]!.inwardNormal[1]).toBeCloseTo(1);
  });
});

import { minAreaRect } from './polygon';
describe('minAreaRect', () => {
  it('axis-aligned rectangle', () => {
    const r = minAreaRect([[0, 0], [3, 0], [3, 1.64], [0, 1.64]]);
    expect(r.length).toBeCloseTo(3, 9);
    expect(r.width).toBeCloseTo(1.64, 9);
    expect(r.angle).toBeCloseTo(0, 9);
    expect(r.centre[0]).toBeCloseTo(1.5, 9);
    expect(r.centre[1]).toBeCloseTo(0.82, 9);
  });
  it('tall rectangle: long axis is z (angle π/2)', () => {
    const r = minAreaRect([[0, 0], [1, 0], [1, 4], [0, 4]]);
    expect(r.length).toBeCloseTo(4, 9);
    expect(r.width).toBeCloseTo(1, 9);
    expect(Math.abs(r.angle)).toBeCloseTo(Math.PI / 2, 9);
  });
  it('rotated rectangle keeps its size and axis', () => {
    const a = 0.5;
    const rot = ([x, z]: [number, number]): [number, number] => [x * Math.cos(a) - z * Math.sin(a) + 5, x * Math.sin(a) + z * Math.cos(a) - 2];
    const r = minAreaRect([rot([0, 0]), rot([4, 0]), rot([4, 2]), rot([0, 2])]);
    expect(r.length).toBeCloseTo(4, 9);
    expect(r.width).toBeCloseTo(2, 9);
    expect(r.angle).toBeCloseTo(a, 9);
    const c = rot([2, 1]);
    expect(r.centre[0]).toBeCloseTo(c[0], 9);
    expect(r.centre[1]).toBeCloseTo(c[1], 9);
  });
  it('concave L shape is bounded by its hull box', () => {
    const r = minAreaRect([[0, 0], [4, 0], [4, 1], [1, 1], [1, 3], [0, 3]]);
    expect(r.length).toBeCloseTo(4, 9);
    expect(r.width).toBeCloseTo(3, 9);
  });
  it('degenerate input gives a zero rect', () => {
    expect(minAreaRect([]).length).toBe(0);
    expect(minAreaRect([[1, 1], [2, 2]]).width).toBe(0);
  });
});

describe('minAreaRect determinism', () => {
  it('a square gives angle 0 in either vertex order (and clockwise)', () => {
    const sq: [number, number][] = [[0, 0], [2, 0], [2, 2], [0, 2]];
    for (const poly of [sq, [...sq].reverse(), [sq[2]!, sq[3]!, sq[0]!, sq[1]!], [sq[1]!, sq[2]!, sq[3]!, sq[0]!]]) {
      const r = minAreaRect(poly);
      expect(r.angle).toBe(0);
      expect(r.length).toBeCloseTo(2, 9);
    }
  });
  it('a rotated square takes the axis closest to 0', () => {
    const a = 0.3;
    const rot = ([x, z]: [number, number]): [number, number] => [x * Math.cos(a) - z * Math.sin(a), x * Math.sin(a) + z * Math.cos(a)];
    expect(minAreaRect([[0, 0], [2, 0], [2, 2], [0, 2]].map((p) => rot(p as [number, number]))).angle).toBeCloseTo(0.3, 9);
    const b = 1.2; // axes at 1.2 and -0.37: the second is closer to 0
    const rot2 = ([x, z]: [number, number]): [number, number] => [x * Math.cos(b) - z * Math.sin(b), x * Math.sin(b) + z * Math.cos(b)];
    expect(minAreaRect([[0, 0], [2, 0], [2, 2], [0, 2]].map((p) => rot2(p as [number, number]))).angle).toBeCloseTo(1.2 - Math.PI / 2, 9);
  });
  it('collinear and duplicate vertices change nothing', () => {
    const r = minAreaRect([[0, 0], [1.5, 0], [3, 0], [3, 0], [3, 1], [3, 1.64], [0, 1.64], [0, 0.8]]);
    expect(r.length).toBeCloseTo(3, 9);
    expect(r.width).toBeCloseTo(1.64, 9);
    expect(r.angle).toBe(0);
  });
});

describe('UT-SCN-17 corners that are almost on top of each other', () => {
  const withGap = (gap: number): [number, number][] => [[0, 0], [gap, 0], [3, 0], [3, 3], [0, 3]];

  it('UT-SCN-17 a 0.5 mm edge is rejected as DEGENERATE_EDGE', () => {
    expect(validatePolygon(withGap(0.0005)).map((i) => i.code)).toEqual(['DEGENERATE_EDGE']);
  });

  it.each([
    ['1 mm (the limit itself)', 0.001],
    ['2 mm', 0.002],
  ])('UT-SCN-17 an edge of %s is accepted', (_label, gap) => {
    expect(validatePolygon(withGap(gap))).toEqual([]);
  });
});

describe('UT-SCN-16 bow-tie boundary', () => {
  it('UT-SCN-16 is rejected as SELF_INTERSECTING and the message says the walls cross', () => {
    const issues = validatePolygon([[0, 0], [2, 2], [2, 0], [0, 2]]);
    expect(issues).toContainEqual(expect.objectContaining({ code: 'SELF_INTERSECTING', message: 'Walls cross each other.' }));
  });
});
