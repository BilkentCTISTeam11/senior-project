import { Plane, type Ray, Vector3 } from 'three';
import { type WallSegment } from '@keyif/scene-engine';

export interface WallDragHit {
  wall: WallSegment;
  /** Metres along the wall from its start, measured where the pointer meets the item's front plane. */
  along: number;
}

/** A ray that runs almost parallel to a wall plane says nothing about where on it the pointer is. */
const MIN_FACING = 0.02;

const scratchPlane = new Plane();
const scratchNormal = new Vector3();
const scratchPoint = new Vector3();
const scratchHit = new Vector3();

/**
 * Where a pointer ray lands on a wall. A wall item moves along its wall, so the pointer is followed on
 * the wall's own plane — the plane of the item's front face, `frontOffset` (the item's depth) in front
 * of the inner face. The point under the cursor and the item then move at exactly the same speed. A
 * horizontal plane at the item's base would not: the higher the pointer grabs the item, the more that
 * plane's hit runs away from the cursor.
 *
 * Only the inner faces the ray meets from inside the room count (a wall seen from behind is hidden),
 * within the wall's length and the room's height; the nearest wins, i.e. the one the user sees.
 * Returns null when no wall face is under the pointer (over the floor, or straight down in a top
 * view): the caller then falls back to the floor plane and the nearest wall.
 */
export function wallUnderRay(
  ray: Ray,
  walls: readonly WallSegment[],
  ceilingHeight: number,
  frontOffset: number,
): WallDragHit | null {
  let best: (WallDragHit & { distance: number }) | null = null;
  for (const wall of walls) {
    const hit = meet(ray, wall, frontOffset);
    if (!hit) continue;
    if (hit.along < 0 || hit.along > wall.length) continue;
    if (hit.y < 0 || hit.y > ceilingHeight) continue;
    if (!best || hit.distance < best.distance) best = { wall, along: hit.along, distance: hit.distance };
  }
  return best ? { wall: best.wall, along: best.along } : null;
}

/**
 * Where a pointer ray meets one wall's plane, in metres along it from its start, with no bounds:
 * past either end, above the ceiling, or from behind. A door/window being dragged stays on its
 * own wall, so the caller clamps this to the wall (task 50-C). Stopping whenever the pointer
 * leaves the wall face would freeze the drag partway along a long wall. Null only when the ray
 * runs parallel to the wall.
 */
export function alongWallPlane(ray: Ray, wall: WallSegment, frontOffset: number): number | null {
  return onWallPlane(ray, wall, frontOffset)?.along ?? null;
}

/** As `alongWallPlane`, with the height of the hit above the floor (a dragged window also moves up and down, GENEL-11). */
export function onWallPlane(ray: Ray, wall: WallSegment, frontOffset: number): { along: number; y: number } | null {
  const facing = ray.direction.x * wall.inwardNormal[0] + ray.direction.z * wall.inwardNormal[1];
  if (Math.abs(facing) < MIN_FACING) return null;
  scratchNormal.set(wall.inwardNormal[0], 0, wall.inwardNormal[1]);
  scratchPoint.set(
    wall.start[0] + wall.inwardNormal[0] * frontOffset,
    0,
    wall.start[1] + wall.inwardNormal[1] * frontOffset,
  );
  scratchPlane.setFromNormalAndCoplanarPoint(scratchNormal, scratchPoint);
  if (!ray.intersectPlane(scratchPlane, scratchHit)) return null;
  return {
    along: (scratchHit.x - wall.start[0]) * wall.dir[0] + (scratchHit.z - wall.start[1]) * wall.dir[1],
    y: scratchHit.y,
  };
}

function meet(
  ray: Ray,
  wall: WallSegment,
  frontOffset: number,
): { along: number; y: number; distance: number } | null {
  const facing = ray.direction.x * wall.inwardNormal[0] + ray.direction.z * wall.inwardNormal[1];
  if (facing > -MIN_FACING) return null; // parallel, or the wall's back
  scratchNormal.set(wall.inwardNormal[0], 0, wall.inwardNormal[1]);
  scratchPoint.set(
    wall.start[0] + wall.inwardNormal[0] * frontOffset,
    0,
    wall.start[1] + wall.inwardNormal[1] * frontOffset,
  );
  scratchPlane.setFromNormalAndCoplanarPoint(scratchNormal, scratchPoint);
  if (!ray.intersectPlane(scratchPlane, scratchHit)) return null;
  return {
    along: (scratchHit.x - wall.start[0]) * wall.dir[0] + (scratchHit.z - wall.start[1]) * wall.dir[1],
    y: scratchHit.y,
    distance: ray.origin.distanceTo(scratchHit),
  };
}
