import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import {
  fitsInside,
  HUMAN_HEIGHT,
  HUMAN_RADIUS,
  humanSpot,
  roomSpot,
  type HumanTarget,
} from './humanReference';
import { buildHumanGeometry, humanReferenceShown } from './HumanReference';

const square: Vec2[] = [
  [0, 0],
  [4, 0],
  [4, 4],
  [0, 4],
];
// An L-shaped room whose bounding-box centre (2, 2) lies outside the floor.
const ell: Vec2[] = [
  [0, 0],
  [4, 0],
  [4, 1],
  [1, 1],
  [1, 4],
  [0, 4],
];

const target = (patch: Partial<HumanTarget>): HumanTarget => ({
  x: 2,
  z: 2,
  rotationY: 0,
  anchor: 'FLOOR',
  width: 1,
  depth: 0.5,
  ...patch,
});

describe('HUMAN-01: the human figure geometry', () => {
  it('stands on the floor and is exactly 165 cm tall', () => {
    const geometry = buildHumanGeometry();
    const box = geometry.boundingBox!;
    expect(box.min.y).toBeCloseTo(0, 6);
    expect(box.max.y).toBeCloseTo(1.65, 6);
    expect(HUMAN_HEIGHT).toBe(1.65);
    // Narrower than its floor disc, so a spot that fits keeps the whole body inside the room.
    expect(Math.max(-box.min.x, box.max.x, -box.min.z, box.max.z)).toBeLessThanOrEqual(
      HUMAN_RADIUS,
    );
    geometry.dispose();
  });
});

describe('HUMAN-01: where the figure is shown', () => {
  it('only with the toggle on, outside the walkthrough, the 2D plan and presentation mode', () => {
    expect(humanReferenceShown('ORBIT', true, false)).toBe(true);
    expect(humanReferenceShown('DOLLHOUSE', true, false)).toBe(true);
    expect(humanReferenceShown('ORBIT', false, false)).toBe(false);
    expect(humanReferenceShown('ORBIT', true, true)).toBe(false);
    expect(humanReferenceShown('WALKTHROUGH', true, false)).toBe(false);
    expect(humanReferenceShown('FLOOR_PLAN', true, false)).toBe(false);
  });
});

describe('HUMAN-01: where the figure stands', () => {
  it('needs its whole floor disc inside the room', () => {
    expect(fitsInside([2, 2], square)).toBe(true);
    expect(fitsInside([0.1, 2], square)).toBe(false);
    expect(fitsInside([5, 2], square)).toBe(false);
  });

  it('stands at the room centre with nothing selected, and inside an L-shaped room', () => {
    expect(humanSpot(square, null)).toEqual({ x: 2, z: 2, rotationY: 0 });
    const spot = roomSpot(ell)!;
    expect(fitsInside(spot, ell)).toBe(true);
  });

  it('stands directly under a ceiling item', () => {
    expect(humanSpot(square, target({ anchor: 'CEILING', x: 1.5, z: 2.5 }))).toMatchObject({
      x: 1.5,
      z: 2.5,
    });
  });

  it('stands in front of a wall item, facing it', () => {
    // A wall cabinet on the z = 0 wall, facing +Z into the room.
    const spot = humanSpot(square, target({ anchor: 'WALL', x: 2, z: 0.2, depth: 0.4 }))!;
    expect(spot.x).toBeCloseTo(2);
    expect(spot.z).toBeCloseTo(0.2 + 0.2 + 0.05 + HUMAN_RADIUS);
    // Facing the item means facing -Z.
    expect(Math.abs(spot.rotationY)).toBeCloseTo(Math.PI);
  });

  it('stands beside a floor item, following its rotation, and tries the other side near a wall', () => {
    expect(humanSpot(square, target({}))).toMatchObject({ x: 2 + 0.5 + 0.05 + HUMAN_RADIUS, z: 2 });
    const turned = humanSpot(square, target({ rotationY: Math.PI / 2 }))!;
    // Local +X turned a quarter about +Y points to world -Z.
    expect(turned.x).toBeCloseTo(2);
    expect(turned.z).toBeCloseTo(2 - 0.8);
    // A sofa against the x = 4 wall: the right side does not fit, so the left side is used.
    const nearWall = humanSpot(square, target({ x: 3.4 }))!;
    expect(nearWall.x).toBeCloseTo(3.4 - 0.8);
  });

  it('tries the front first for a kitchen run member (its sides touch the next modules)', () => {
    const spot = humanSpot(square, target({ inRow: true, x: 2, z: 0.3, depth: 0.6 }))!;
    expect(spot.x).toBeCloseTo(2);
    expect(spot.z).toBeCloseTo(0.3 + 0.3 + 0.05 + HUMAN_RADIUS);
  });

  it('falls back to the room spot when nothing around the item fits', () => {
    const tiny: Vec2[] = [
      [0, 0],
      [1.2, 0],
      [1.2, 1.2],
      [0, 1.2],
    ];
    expect(humanSpot(tiny, target({ x: 0.6, z: 0.6, width: 1.1, depth: 1.1 }))).toEqual({
      x: 0.6,
      z: 0.6,
      rotationY: 0,
    });
  });
});
