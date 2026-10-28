import { describe, expect, it } from 'vitest';
import { Ray, Vector3 } from 'three';
import { wallsOf } from '@keyif/scene-engine';
import { alongWallPlane, wallUnderRay } from './wallDrag';

// A 6 x 4 room; wall 0 runs along z = 0 from x = 0 to 6 and faces +z (into the room).
const walls = wallsOf([
  [0, 0],
  [6, 0],
  [6, 4],
  [0, 4],
]);
const CEILING = 2.7;
const DEPTH = 0.05;

/** A ray from `origin` through the world point `target`. */
const through = (origin: [number, number, number], target: [number, number, number]) =>
  new Ray(new Vector3(...origin), new Vector3(...target).sub(new Vector3(...origin)).normalize());

describe('wallUnderRay', () => {
  it('follows the point under the cursor at exactly the cursor speed, from a camera looking down at the wall', () => {
    // A camera high and in front of wall 0: the pointer slides along the mirror's front face,
    // 0.5 m of wall at a time, at two different grab heights.
    const camera: [number, number, number] = [3, 4, 5];
    for (const height of [0.4, 1.2, 2]) {
      const a = wallUnderRay(through(camera, [1.5, height, DEPTH]), walls, CEILING, DEPTH)!;
      const b = wallUnderRay(through(camera, [2.0, height, DEPTH]), walls, CEILING, DEPTH)!;
      expect(a.wall.index).toBe(0);
      expect(a.along).toBeCloseTo(1.5, 6);
      expect(b.along - a.along).toBeCloseTo(0.5, 6);
    }
  });

  it('lands on the inner face the user sees, not on a wall seen from behind', () => {
    // Camera outside the room beyond wall 2 (z = 4), looking toward wall 0: wall 2 is met from
    // behind and skipped, wall 0's inner face is the one under the pointer.
    const hit = wallUnderRay(through([3, 3, 9], [2, 1, DEPTH]), walls, CEILING, DEPTH)!;
    expect(hit.wall.index).toBe(0);
    expect(hit.along).toBeCloseTo(2, 6);
  });

  it('switches to the neighbouring wall when the pointer moves onto its face', () => {
    // Wall 1 is x = 6, facing -x. Aim at a point on it from the middle of the room.
    const hit = wallUnderRay(through([3, 1.6, 2], [6 - DEPTH, 1.2, 1]), walls, CEILING, DEPTH)!;
    expect(hit.wall.index).toBe(1);
    expect(hit.along).toBeCloseTo(1, 6);
  });

  it('says nothing when the pointer is over the floor or straight down, so the caller uses the floor plane', () => {
    // From a high camera outside the room, a ray to the floor meets wall 0's plane below the floor.
    expect(wallUnderRay(through([9, 6, 7], [5, 0, 3]), walls, CEILING, DEPTH)).toBeNull();
    const down = new Ray(new Vector3(3, 6, 2), new Vector3(0, -1, 0));
    expect(wallUnderRay(down, walls, CEILING, DEPTH)).toBeNull();
  });

  it('ignores hits above the ceiling or below the floor', () => {
    const above = wallUnderRay(through([3, 1.6, 4], [3, 3.5, DEPTH]), walls, CEILING, DEPTH);
    expect(above?.wall.index ?? -1).not.toBe(0);
  });
});

describe('alongWallPlane (task 50-C)', () => {
  const camera: [number, number, number] = [3, 4, 5];

  it('keeps following the pointer past both ends of the wall and above the ceiling', () => {
    // The old drag (wallUnderRay on the draft's own wall) gave up here: the pointer is off its face.
    expect(wallUnderRay(through(camera, [-1, 1, 0]), [walls[0]!], CEILING, 0)).toBeNull();
    expect(alongWallPlane(through(camera, [-1, 1, 0]), walls[0]!, 0)).toBeCloseTo(-1, 6);
    expect(alongWallPlane(through(camera, [7.5, 1, 0]), walls[0]!, 0)).toBeCloseTo(7.5, 6);
    expect(alongWallPlane(through(camera, [4, CEILING + 1, 0]), walls[0]!, 0)).toBeCloseTo(4, 6);
  });

  it('works for a wall seen from behind (faded in the dollhouse view)', () => {
    expect(alongWallPlane(through([3, 3, -6], [5, 1, 0]), walls[0]!, 0)).toBeCloseTo(5, 6);
  });

  it('returns null for a ray running along the wall', () => {
    expect(alongWallPlane(new Ray(new Vector3(0, 1, 1), new Vector3(1, 0, 0)), walls[0]!, 0)).toBeNull();
  });
});
