import { describe, expect, it } from 'vitest';
import { type Vec2 } from '@keyif/scene-schema';
import { offsetPolygon } from './offset';
import { polygonArea, wallsOf } from './polygon';

const lShape: Vec2[] = [
  [0, 0],
  [6, 0],
  [6, 3],
  [3, 3],
  [3, 5],
  [0, 5],
];

describe('offsetPolygon', () => {
  it('offsets a rectangle at exact mitred corners', () => {
    expect(
      offsetPolygon(
        [
          [0, 0],
          [4, 0],
          [4, 3],
          [0, 3],
        ],
        0.1,
      ),
    ).toEqual([
      [-0.1, -0.1],
      [4.1, -0.1],
      [4.1, 3.1],
      [-0.1, 3.1],
    ]);
  });

  it('handles reflex L-shape corners while retaining an exact parallel offset on every edge', () => {
    const distance = 0.1;
    const offset = offsetPolygon(lShape, distance);
    expect(offset[3]).toEqual([3.1, 3.1]);
    expect(polygonArea(offset) - polygonArea(lShape)).toBeCloseTo(2.24, 8);

    const sourceWalls = wallsOf(lShape);
    for (let i = 0; i < sourceWalls.length; i++) {
      const wall = sourceWalls[i]!;
      const start = offset[i]!;
      const end = offset[(i + 1) % offset.length]!;
      const dx = end[0] - start[0];
      const dz = end[1] - start[1];
      expect(dx * wall.dir[1] - dz * wall.dir[0]).toBeCloseTo(0, 8);
      const distanceFromSource =
        (start[0] - wall.start[0]) * -wall.inwardNormal[0] +
        (start[1] - wall.start[1]) * -wall.inwardNormal[1];
      expect(distanceFromSource).toBeCloseTo(distance, 8);
    }
  });

  it('returns equivalent vertices at zero distance', () => {
    const offset = offsetPolygon(lShape, 0);
    expect(offset).toEqual(lShape);
    expect(offset).not.toBe(lShape);
  });

  it('clamps a very sharp mitre to twice the requested distance', () => {
    const distance = 0.1;
    const sharp: Vec2[] = [
      [0, 0],
      [5, 0],
      [0.076, 0.868],
      [0, 2],
    ];
    const offset = offsetPolygon(sharp, distance);
    expect(Math.hypot(offset[1]![0] - sharp[1]![0], offset[1]![1] - sharp[1]![1])).toBeCloseTo(
      distance * 2,
      8,
    );
  });
});
