import { Plane, type Ray, Vector3 } from 'three';

/** LV-8h: what a FLOOR drag follows. `levelY` is the committed height of the item the offset was measured at. */
export interface FloorGrab {
  /** Height of the item's base when `offset` was taken (the committed `position.y` of the store item). */
  levelY: number;
  /** The grabbed point's height above the item's base. */
  grabHeight: number;
  /** Item centre minus the ray's hit on the plane at `levelY + grabHeight` (x and z). */
  offset: Vector3;
}

const UP = new Vector3(0, 1, 0);
const scratch = new Plane();

/**
 * The ray's hit on the drag plane of a FLOOR item: the plane at the item's COMMITTED height plus the grab height, on every level
 * (not the first raised area only, and not decided from the pointer: that fed the plane back into the level test and
 * flip-flopped at an edge). The plane changes only after a level change is committed to the store; at that move the grab
 * offset is recomputed from the same ray, so the grabbed point stays under the cursor (no jump from parallax), and the
 * item is not moved by that pointer event. Returns the hit to follow (`hit + offset` is the requested centre), or null.
 */
export function floorDragHit(
  ray: Ray,
  grab: FloorGrab,
  committed: { x: number; y: number; z: number },
  target: Vector3 = new Vector3(),
): Vector3 | null {
  scratch.set(UP, -(committed.y + grab.grabHeight));
  if (!ray.intersectPlane(scratch, target)) return null;
  if (Math.abs(committed.y - grab.levelY) > 1e-6) {
    // The level was committed after the last move: re-anchor the grab on the new plane.
    grab.levelY = committed.y;
    grab.offset.set(committed.x - target.x, 0, committed.z - target.z);
  }
  return target;
}
