import { describe, expect, it } from 'vitest';
import { type Vec2 } from '@keyif/scene-schema';
import { wallsOf } from './polygon';
import { HIDE_BELOW, nextWallVisibility, SHOW_ABOVE, wallSideDistance } from './visibility';

const rectangle: Vec2[] = [
  [0, 0],
  [6, 0],
  [6, 4],
  [0, 4],
];
const lShape: Vec2[] = [
  [0, 0],
  [6, 0],
  [6, 3],
  [3, 3],
  [3, 5],
  [0, 5],
];

describe('wall visibility', () => {
  it('keeps an inside camera on the visible side of every rectangular wall', () => {
    const walls = wallsOf(rectangle);
    expect(nextWallVisibility(walls, { x: 3, z: 2 }, [])).toEqual([true, true, true, true]);
  });

  it('hides only the wall whose outer side contains the camera', () => {
    const walls = wallsOf(rectangle);
    expect(nextWallVisibility(walls, { x: 3, z: -2 }, [])).toEqual([false, true, true, true]);
  });

  it('retains the last result in the hysteresis band and flips only beyond it', () => {
    const wall = wallsOf(rectangle)[0]!;
    expect(wallSideDistance(wall, { x: 3, z: 0.02 })).toBeCloseTo(0.02);
    for (const z of [-0.02, 0, 0.02]) {
      expect(nextWallVisibility([wall], { x: 3, z }, [false])).toEqual([false]);
      expect(nextWallVisibility([wall], { x: 3, z }, [true])).toEqual([true]);
    }
    expect(nextWallVisibility([wall], { x: 3, z: -HIDE_BELOW - 0.001 }, [true])).toEqual([false]);
    expect(nextWallVisibility([wall], { x: 3, z: SHOW_ABOVE + 0.001 }, [false])).toEqual([true]);
  });

  it('fixes the long-wall blind spot by using the wall plane instead of its midpoint', () => {
    const longWall = wallsOf([
      [0, 0],
      [10, 0],
      [10, 1],
      [0, 1],
    ])[0]!;
    expect(nextWallVisibility([longWall], { x: 9.5, z: -0.3 }, [true])).toEqual([false]);
  });

  it('handles concave rooms by evaluating every wall plane independently', () => {
    const walls = wallsOf(lShape);
    const leftArm = nextWallVisibility(walls, { x: 1.5, z: 4 }, []);
    // The camera is on the room side of walls 0, 1, 3, 4 and 5; wall 2's infinite plane is behind it.
    expect(leftArm).toEqual([true, true, false, true, true, true]);

    // The notch is outside the room, behind its horizontal (wall 2) and vertical (wall 3) inner faces.
    expect(nextWallVisibility(walls, { x: 4.5, z: 4.5 }, [])).toEqual([
      true,
      true,
      false,
      false,
      true,
      true,
    ]);
  });

  it('treats missing previous entries as visible inside the hysteresis band', () => {
    const walls = wallsOf(rectangle);
    expect(nextWallVisibility(walls, { x: 3, z: 0 }, [])).toEqual([true, true, true, true]);
  });
});
