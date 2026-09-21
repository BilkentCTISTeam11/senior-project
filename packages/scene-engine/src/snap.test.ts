import { describe, expect, it } from 'vitest';
import { type Vec2 } from '@keyif/scene-schema';
import { type Footprint } from './geometry';
import { SNAP_INSET, snapFootprintToWalls } from './snap';

const rectangle: Vec2[] = [
  [0, 0],
  [6, 0],
  [6, 5],
  [0, 5],
];
const lShape: Vec2[] = [
  [0, 0],
  [6, 0],
  [6, 3],
  [3, 3],
  [3, 5],
  [0, 5],
];

const footprint = (cx: number, cz: number, rotationY = 0): Footprint => ({
  cx,
  cz,
  width: 1,
  depth: 1,
  rotationY,
});

describe('wall footprint snapping', () => {
  it('snaps an item eight centimetres from a wall to the inset clearance', () => {
    const result = snapFootprintToWalls(footprint(3, 0.58), rectangle);
    expect(result).toMatchObject({ cx: 3, walls: [0] });
    expect(result.cz).toBeCloseTo(0.5 + SNAP_INSET);
  });

  it('leaves an item fifteen centimetres from a wall untouched', () => {
    expect(snapFootprintToWalls(footprint(3, 0.65), rectangle)).toEqual({
      cx: 3,
      cz: 0.65,
      walls: [],
    });
  });

  it.each([Math.PI / 6, Math.PI / 4])('uses the rotated OBB extent at %d radians', (rotationY) => {
    const extent = 0.5 * Math.abs(Math.cos(rotationY)) + 0.5 * Math.abs(Math.sin(rotationY));
    const result = snapFootprintToWalls(footprint(3, extent + 0.08, rotationY), rectangle);
    expect(result.walls).toEqual([0]);
    expect(result.cz).toBeCloseTo(extent + SNAP_INSET);
  });

  it('snaps both walls at a corner in nearest-gap order', () => {
    const result = snapFootprintToWalls(footprint(0.58, 0.58), rectangle);
    expect(result.walls).toEqual([0, 3]);
    expect(result.cx).toBeCloseTo(0.5 + SNAP_INSET);
    expect(result.cz).toBeCloseTo(0.5 + SNAP_INSET);
  });

  it('does not move a footprint already overlapping a wall', () => {
    expect(snapFootprintToWalls(footprint(3, 0.4), rectangle)).toEqual({
      cx: 3,
      cz: 0.4,
      walls: [],
    });
  });

  it('honours a supplied snap threshold', () => {
    expect(snapFootprintToWalls(footprint(3, 0.58), rectangle, 0.05).walls).toEqual([]);
    expect(snapFootprintToWalls(footprint(3, 0.58), rectangle, 0.08).walls).toEqual([0]);
  });

  it('snaps only to the overlapping segment in an L-shaped room', () => {
    const nearNotchWall = snapFootprintToWalls(footprint(2.42, 4), lShape);
    expect(nearNotchWall.walls).toEqual([3]);
    expect(nearNotchWall.cx).toBeCloseTo(2.5 - SNAP_INSET);

    // This is equally close to wall 2's plane, but its footprint projection is
    // beyond that short segment's endpoint, so it must not snap to its extension.
    const beyondExtension = snapFootprintToWalls(footprint(1, 2.42), lShape);
    expect(beyondExtension.walls).not.toContain(2);
    expect(beyondExtension.cz).toBe(2.42);
  });
});
