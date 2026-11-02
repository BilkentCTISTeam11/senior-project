import { describe, expect, it } from 'vitest';
import { type Vec2 } from '@keyif/scene-schema';
import { wallsOf } from './polygon';
import {
  ceilingVisible,
  HIDE_BELOW,
  nextWallVisibility,
  roomMeasureAlpha,
  SHOW_ABOVE,
  surfaceVisible,
  wallSideDistance,
} from './visibility';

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

  it.each([
    ['ceiling', 'below' as const],
    ['floor', 'above' as const],
  ])('keeps a %s visible only from its room side', (_, roomSide) => {
    const surfaceY = 2.7;
    const insideY = roomSide === 'below' ? surfaceY - 1 : surfaceY + 1;
    const outsideY = roomSide === 'below' ? surfaceY + 1 : surfaceY - 1;
    expect(surfaceVisible(insideY, surfaceY, roomSide, false)).toBe(true);
    expect(surfaceVisible(outsideY, surfaceY, roomSide, true)).toBe(false);
    for (const offset of [-0.02, 0, 0.02]) {
      const cameraY = surfaceY + (roomSide === 'below' ? -offset : offset);
      expect(surfaceVisible(cameraY, surfaceY, roomSide, true)).toBe(true);
      expect(surfaceVisible(cameraY, surfaceY, roomSide, false)).toBe(false);
    }
    const visibleBeyondMargin = surfaceY + (roomSide === 'below' ? -SHOW_ABOVE - 0.001 : SHOW_ABOVE + 0.001);
    const hiddenBeyondMargin = surfaceY + (roomSide === 'below' ? HIDE_BELOW + 0.001 : -HIDE_BELOW - 0.001);
    expect(surfaceVisible(visibleBeyondMargin, surfaceY, roomSide, false)).toBe(true);
    expect(surfaceVisible(hiddenBeyondMargin, surfaceY, roomSide, true)).toBe(false);
  });

  it('57-C: hides the ceiling as soon as the camera is above it, with hysteresis only below', () => {
    for (const previous of [true, false]) {
      expect(ceilingVisible(2.7001, 2.7, previous)).toBe(false);
      expect(ceilingVisible(2.75, 2.7, previous)).toBe(false);
      expect(ceilingVisible(3.5, 2.7, previous)).toBe(false);
      expect(ceilingVisible(1.6, 2.7, previous)).toBe(true);
      expect(ceilingVisible(2.7 - SHOW_ABOVE - 0.001, 2.7, previous)).toBe(true);
    }
    // Just below the ceiling it keeps its state, so crossing back down does not flicker.
    expect(ceilingVisible(2.68, 2.7, true)).toBe(true);
    expect(ceilingVisible(2.68, 2.7, false)).toBe(false);
    expect(ceilingVisible(2.7, 2.7, true)).toBe(true);
  });

  it('uses the room ceiling plane for walkthrough and orbit visibility', () => {
    expect(surfaceVisible(1.6, 2.7, 'below', false)).toBe(true);
    expect(surfaceVisible(3.5, 2.7, 'below', true)).toBe(false);
    expect(surfaceVisible(2.68, 2.7, 'below', false)).toBe(false);
    expect(surfaceVisible(2.72, 2.7, 'below', true)).toBe(true);
  });
});

describe('roomMeasureAlpha', () => {
  const room = { floorPolygon: rectangle, ceilingHeight: 2.7 };
  const outside: [number, number] = [-1, 2]; // clear of the 0..6 × 0..4 rectangle
  const inside: [number, number] = [3, 2];

  it('fades the wall-length badges in linearly between 40% and 90% of ceiling height', () => {
    expect(roomMeasureAlpha({ x: 3, y: 0.27, z: 2 }, room, false).wallLabels).toBe(0); // 10%
    expect(roomMeasureAlpha({ x: 3, y: 1.08, z: 2 }, room, false).wallLabels).toBe(0); // 40%
    expect(roomMeasureAlpha({ x: 3, y: 1.755, z: 2 }, room, false).wallLabels).toBeCloseTo(0.5); // 65%
    expect(roomMeasureAlpha({ x: 3, y: 2.43, z: 2 }, room, false).wallLabels).toBe(1); // 90%
    expect(roomMeasureAlpha({ x: 3, y: 4.05, z: 2 }, room, false).wallLabels).toBe(1); // 150%
  });

  it('offers the ceiling-height badge only from roughly eye level, outside the room', () => {
    const eyeLevelY = 1.215; // 45% of 2.7 m
    expect(
      roomMeasureAlpha({ x: outside[0], y: eyeLevelY, z: outside[1] }, room, false).ceilingLabel,
    ).toBe(true);
    expect(
      roomMeasureAlpha({ x: inside[0], y: eyeLevelY, z: inside[1] }, room, false).ceilingLabel,
    ).toBe(false); // same height, still inside the room
    expect(
      roomMeasureAlpha({ x: outside[0], y: 0.135, z: outside[1] }, room, false).ceilingLabel,
    ).toBe(false); // 5%: peeking up from near the floor
    expect(
      roomMeasureAlpha({ x: outside[0], y: 2.295, z: outside[1] }, room, false).ceilingLabel,
    ).toBe(false); // 85%: nearly top-down
  });

  it('retains the previous ceiling-label state inside the hysteresis band around each threshold', () => {
    const lowerBoundaryY = 0.405; // 15% of 2.7 m, the eye-level band's lower edge
    expect(
      roomMeasureAlpha({ x: outside[0], y: lowerBoundaryY, z: outside[1] }, room, true)
        .ceilingLabel,
    ).toBe(true);
    expect(
      roomMeasureAlpha({ x: outside[0], y: lowerBoundaryY, z: outside[1] }, room, false)
        .ceilingLabel,
    ).toBe(false);
  });
});
