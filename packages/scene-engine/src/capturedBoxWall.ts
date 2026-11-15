import type { Vec2 } from '@keyif/scene-schema';
import type { WallSegment } from './polygon';

/**
 * M9-7b: which polygon wall a captured WALL box belongs to. It is the nearest-wall rule of `buildPlacedItem` (apps/web, the pose path) with
 * the same tie-break: project the point onto each candidate wall (clamped to the wall), take the nearest, and on a tie within 1e-9 m prefer
 * the wall whose inward-normal yaw is closest to `rotationY`. The rule is the same; the input point differs: the hints pass the box's back
 * face (`capturedBoxBackPoint`), `buildPlacedItem` passes the pose centre. `buildPlacedItem` also filters its candidates by `wallHasRoomFor`
 * (columns and interior walls) and, for a box wider than its wall, centres it at L/2; neither is done here. It keeps its own copy until the web
 * slice (S1a-3) calls this one.
 *
 * `along` is the clamped projection and `rawAlong` the unclamped one (a box beyond a wall end). `walls` is the candidate list.
 */
export interface CapturedBoxWall {
  wall: WallSegment;
  along: number;
  rawAlong: number;
  /** Metres from the point to its clamped projection on the wall. */
  distance: number;
  /** Absolute yaw difference between `rotationY` and the wall's inward-normal yaw, 0..pi. */
  angularDistance: number;
}

export function wallForCapturedBox(
  walls: readonly WallSegment[],
  point: Vec2,
  rotationY: number,
): CapturedBoxWall | undefined {
  let best: CapturedBoxWall | undefined;
  for (const wall of walls) {
    const rawAlong = (point[0] - wall.start[0]) * wall.dir[0] + (point[1] - wall.start[1]) * wall.dir[1];
    const along = Math.max(0, Math.min(wall.length, rawAlong));
    const x = wall.start[0] + wall.dir[0] * along;
    const z = wall.start[1] + wall.dir[1] * along;
    const angle = Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]);
    const angularDistance = Math.abs(Math.atan2(Math.sin(rotationY - angle), Math.cos(rotationY - angle)));
    const next: CapturedBoxWall = { wall, along, rawAlong, distance: Math.hypot(point[0] - x, point[1] - z), angularDistance };
    if (!best) best = next;
    else if (next.distance < best.distance - 1e-9) best = next;
    else if (Math.abs(next.distance - best.distance) <= 1e-9 && next.angularDistance < best.angularDistance) best = next;
  }
  return best;
}

/**
 * The centre of a captured wall box's back face: the box centre moved half a depth against its facing (`rotationY` is the wall's inward
 * normal for a wall box, `atan2(nx, nz)`), which is where the box touches its wall.
 */
export function capturedBoxBackPoint(box: { x: number; z: number; depth: number; rotationY: number }): Vec2 {
  return [box.x - (Math.sin(box.rotationY) * box.depth) / 2, box.z - (Math.cos(box.rotationY) * box.depth) / 2];
}
