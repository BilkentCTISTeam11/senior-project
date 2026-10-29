import { Plane, type Ray, Vector3 } from 'three';

/** A ray this close to parallel with a horizontal plane hits it absurdly far away (or not at all). */
const MIN_FACING = 0.02;

const scratchPlane = new Plane();
const UP = new Vector3(0, 1, 0);

/** Intersect the frozen grab-height plane. Never project a ceiling drag onto the floor. */
export function ceilingDragTarget(
  ray: Ray,
  itemY: number,
  target: Vector3 = new Vector3(),
): Vector3 | null {
  if (Math.abs(ray.direction.dot(UP)) < MIN_FACING) return null;
  scratchPlane.set(UP, -itemY);
  return ray.intersectPlane(scratchPlane, target);
}
