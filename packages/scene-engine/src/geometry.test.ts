import { describe, expect, it } from 'vitest';
import { placedItemRotationY } from './geometry';

const polygon: [number, number][] = [
  [0, 0],
  [4, 0],
  [4, 3],
  [0, 3],
];

describe('wall item orientation', () => {
  const wall = (wallIndex: number, rotationY: number) => ({ anchor: 'WALL' as const, wallIndex, rotationY });
  // -π and π are the same direction.
  const expectAngle = (actual: number, expected: number) => {
    const turn = (((actual - expected) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    expect(Math.min(turn, Math.PI * 2 - turn)).toBeCloseTo(0);
  };

  it('always faces into the room, whatever rotationY was stored', () => {
    // Wall 0 (z = 0): inward is +z, the model's front (+Z) points into the room.
    for (const stored of [0, Math.PI, Math.PI + 0.05, 0.26, 1.9, -1, Math.PI * 2 - 0.05])
      expectAngle(placedItemRotationY(wall(0, stored), polygon), 0);
    // Wall 2 (z = 3): inward is -z.
    expectAngle(placedItemRotationY(wall(2, 0), polygon), Math.PI);
    expectAngle(placedItemRotationY(wall(2, Math.PI), polygon), Math.PI);
  });

  it('gives a wall item with no wall an angle of zero', () => {
    expect(placedItemRotationY({ anchor: 'WALL', rotationY: 2 }, polygon)).toBe(0);
  });

  it('leaves non-wall rotation unchanged', () => {
    expect(placedItemRotationY({ anchor: 'FLOOR', rotationY: 1.9 }, polygon)).toBe(1.9);
  });
});
