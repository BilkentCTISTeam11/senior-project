import { describe, expect, it } from 'vitest';
import { isWallItemFlipped, placedItemRotationY } from './geometry';

const polygon: [number, number][] = [
  [0, 0],
  [4, 0],
  [4, 3],
  [0, 3],
];

describe('wall item flip', () => {
  it('adds exactly one half turn only for explicit wall flips', () => {
    const wall = (rotationY: number) => ({ anchor: 'WALL' as const, wallIndex: 0, rotationY });
    expect(placedItemRotationY(wall(0), polygon)).toBeCloseTo(0);
    expect(placedItemRotationY(wall(Math.PI), polygon)).toBeCloseTo(Math.PI);
    expect(placedItemRotationY(wall(Math.PI + 0.05), polygon)).toBeCloseTo(Math.PI);
    for (const legacy of [0.26, Math.PI * 2 - 0.05, 1.9]) {
      expect(isWallItemFlipped(legacy)).toBe(false);
      expect(placedItemRotationY(wall(legacy), polygon)).toBeCloseTo(0);
    }
  });

  it('leaves non-wall rotation unchanged', () => {
    expect(placedItemRotationY({ anchor: 'FLOOR', rotationY: 1.9 }, polygon)).toBe(1.9);
  });
});
