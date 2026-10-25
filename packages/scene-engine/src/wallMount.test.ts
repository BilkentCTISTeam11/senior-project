import { describe, expect, it } from 'vitest';
import { type Vec2 } from '@keyif/scene-schema';
import { wallsOf } from './polygon';
import {
  alongWall,
  backFaceMidpoint,
  clampPointToPolygon,
  nearestMountWall,
  wallMountPoint,
} from './wallMount';

const rectangle: Vec2[] = [
  [0, 0],
  [4, 0],
  [4, 3],
  [0, 3],
];
// An L: the bottom arm spans x 0..4 (z 0..2), the left arm z 0..4 (x 0..2). Walls 2 and 3 meet at
// the inner corner (2, 2); wall 2 (z = 2, x 4 → 2) is only 2 m long.
const lShape: Vec2[] = [
  [0, 0],
  [4, 0],
  [4, 2],
  [2, 2],
  [2, 4],
  [0, 4],
];

describe('backFaceMidpoint', () => {
  it('lies depth/2 behind the centre, opposite the +Z front', () => {
    const [x, z] = backFaceMidpoint(2, 1, 0, 0.4);
    expect(x).toBeCloseTo(2);
    expect(z).toBeCloseTo(0.8);
    const [tx, tz] = backFaceMidpoint(2, 1, Math.PI / 2, 0.4); // front faces +x
    expect(tx).toBeCloseTo(1.8);
    expect(tz).toBeCloseTo(1);
  });
});

describe('nearestMountWall', () => {
  it('picks the wall nearest to the back face, not to the centre', () => {
    const walls = wallsOf(rectangle);
    // A 1 m deep item centred at (1.2, 1.4): facing +x its back is at x = 0.7, nearest wall 3
    // (x = 0); facing −z (rotation π) its back is at z = 1.9, nearer wall 2 (z = 3) than wall 3.
    expect(nearestMountWall(walls, [1.2, 1.4], backFaceMidpoint(1.2, 1.4, Math.PI / 2, 1), 0.5)?.index).toBe(3);
    expect(nearestMountWall(walls, [1.2, 1.4], backFaceMidpoint(1.2, 1.4, Math.PI, 1), 0.5)?.index).toBe(2);
  });

  it('breaks a tie within 1 cm by the lowest wall index', () => {
    const walls = wallsOf(rectangle);
    // Back point near the corner: 0.500 m from wall 0 (z = 0) and 0.505 m or 0.495 m from wall 1
    // (x = 4) is a tie either way; 0.52 m against 0.495 m is not.
    expect(nearestMountWall(walls, [3.4, 0.6], [3.495, 0.5], 0.5)?.index).toBe(0);
    expect(nearestMountWall(walls, [3.4, 0.6], [3.505, 0.5], 0.5)?.index).toBe(0);
    expect(nearestMountWall(walls, [3.4, 0.6], [3.505, 0.52], 0.5)?.index).toBe(1);
  });

  it('skips walls shorter than the item and walls whose inward side does not hold the centre', () => {
    const walls = wallsOf(lShape);
    // Item in the bottom arm right next to the short inner wall 2 (z = 2): a 1.5 m item fits it…
    expect(nearestMountWall(walls, [3, 1.7], [3, 1.9], 1.5)?.index).toBe(2);
    // …a 2.5 m one does not, and falls back to the 4 m wall 0 behind it.
    expect(nearestMountWall(walls, [3, 1.7], [3, 1.9], 2.5)?.index).toBe(0);
    // Wall 3 (x = 2, facing −x) is nearest to this back point, but the centre (in the bottom arm)
    // is on its outer side: the inner wall 2 it does face wins.
    expect(nearestMountWall(walls, [2.4, 1.8], [2.1, 2.3], 0.5)?.index).toBe(2);
  });

  it('returns null when no wall is long enough', () => {
    expect(nearestMountWall(wallsOf(rectangle), [2, 1.5], [2, 1.3], 5)).toBeNull();
  });
});

describe('wallMountPoint', () => {
  it('puts the back face on the wall and keeps the item inside its ends', () => {
    const [wall] = wallsOf(rectangle);
    expect(wallMountPoint(wall!, 2, { width: 1, depth: 0.2 })).toEqual({ x: 2, z: 0.1 });
    expect(wallMountPoint(wall!, 3.9, { width: 1, depth: 0.2 })).toEqual({ x: 3.5, z: 0.1 });
    expect(alongWall(wall!, 3.5, 0.1)).toBeCloseTo(3.5);
  });
});

describe('drag snap with the pointer clamped into the room (CV2-07b C2)', () => {
  const pick = (polygon: Vec2[], pointer: Vec2, width = 0.5) =>
    nearestMountWall(
      wallsOf(polygon),
      clampPointToPolygon(pointer, polygon),
      backFaceMidpoint(pointer[0], pointer[1], 0, 0.1),
      width,
    )?.index;

  it('keeps a pointer just past a wall on that wall instead of hopping to a side wall', () => {
    expect(clampPointToPolygon([2, -0.5], rectangle)).toEqual([2, 0]);
    expect(pick(rectangle, [2, -0.5])).toBe(0);
    expect(pick(rectangle, [4.6, 1.5])).toBe(1);
  });

  it('reaches the L-room inner wall as soon as the pointer is in the arm it faces', () => {
    // The item may still sit on wall 0 in the bottom arm; the pointer in the left arm next to wall 3
    // (x = 2, facing −x) is what decides — one move, no detour over another wall.
    expect(clampPointToPolygon([1.8, 3], lShape)).toEqual([1.8, 3]); // inside: unchanged
    expect(pick(lShape, [1.8, 3])).toBe(3);
    // A pointer beyond the inner corner wall 3 (outside the room) is pulled back onto it.
    expect(clampPointToPolygon([2.3, 3.2], lShape)).toEqual([2, 3.2]);
    expect(pick(lShape, [2.3, 3.2])).toBe(3);
  });
});
