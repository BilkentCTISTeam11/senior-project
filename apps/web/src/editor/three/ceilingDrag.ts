import { Plane, type Ray, Vector3 } from 'three';

/** A ray this close to parallel with a horizontal plane hits it absurdly far away (or not at all). */
const MIN_FACING = 0.02;

const scratchPlane = new Plane();
const UP = new Vector3(0, 1, 0);

/**
 * Where a ceiling item (spot, chandelier, pendant) goes while it is dragged: straight above the floor
 * point under the cursor (task 42). The user aims at the floor — that is where the light lands — so
 * following the pointer on a horizontal plane at the item's own height (~2.7 m) ran away from the
 * cursor, more the farther it went, and soon left the room and stuck on its edge.
 *
 * Falls back to the plane at the item's height when the ray cannot reach the floor (a camera below
 * the floor plane, or a ray almost parallel to it). Returns null when neither plane is under the
 * pointer; the caller then keeps the item where it is.
 */
export function ceilingDragTarget(
  ray: Ray,
  floorY: number,
  itemY: number,
  target: Vector3 = new Vector3(),
): Vector3 | null {
  for (const y of [floorY, itemY]) {
    if (Math.abs(ray.direction.dot(UP)) < MIN_FACING) continue;
    scratchPlane.set(UP, -y);
    if (ray.intersectPlane(scratchPlane, target)) return target;
  }
  return null;
}
