/**
 * CV2-07b — which wall a wall item goes on and where on it. One pure definition shared by the
 * editor's wall drag snap and the floor ↔ wall mount switch, so both pick the same wall (D3).
 */
import { type Vec2 } from '@keyif/scene-schema';
import { distancePointToSegment } from './geometry';
import { pointInPolygon, wallsOf, type WallSegment } from './polygon';

/** Metres: walls whose distances differ by less than this are equally near; the lower index wins. */
export const WALL_TIE_TOLERANCE = 0.01;
const EPSILON = 1e-6;

/** Metres along the wall from its start to the foot of the point on the wall line. */
export function alongWall(wall: WallSegment, x: number, z: number): number {
  return (x - wall.start[0]) * wall.dir[0] + (z - wall.start[1]) * wall.dir[1];
}

/**
 * The point itself when it is inside the room polygon, else the nearest point on the room's outline
 * (exact for concave rooms too). A drag pointer just past a wall lands on that wall.
 */
export function clampPointToPolygon(point: Vec2, polygon: readonly Vec2[]): Vec2 {
  if (pointInPolygon(point, polygon)) return point;
  let best: Vec2 = point;
  let bestDistance = Infinity;
  for (const wall of wallsOf(polygon)) {
    const t = Math.max(0, Math.min(wall.length, alongWall(wall, point[0], point[1])));
    const foot: Vec2 = [wall.start[0] + wall.dir[0] * t, wall.start[1] + wall.dir[1] * t];
    const distance = Math.hypot(foot[0] - point[0], foot[1] - point[1]);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = foot;
    }
  }
  return best;
}

/** The middle of an item's back face (its local −Z side; the front is +Z, see the asset contract). */
export function backFaceMidpoint(
  cx: number,
  cz: number,
  rotationY: number,
  depth: number,
): Vec2 {
  return [cx - Math.sin(rotationY) * (depth / 2), cz - Math.cos(rotationY) * (depth / 2)];
}

/**
 * The wall an item of `width` would mount on: among the walls long enough for it whose inward side
 * holds `centre`, the one nearest to `back` (the item's back-face midpoint). Walls within
 * {@link WALL_TIE_TOLERANCE} of the nearest count as a tie and the lowest index wins, so the choice
 * never flickers between two corner walls. Null when no wall qualifies.
 */
export function nearestMountWall(
  walls: readonly WallSegment[],
  centre: Vec2,
  back: Vec2,
  width: number,
): WallSegment | null {
  const candidates = walls
    .filter(
      (wall) =>
        wall.length >= width - EPSILON &&
        (centre[0] - wall.start[0]) * wall.inwardNormal[0] +
          (centre[1] - wall.start[1]) * wall.inwardNormal[1] >=
          -EPSILON,
    )
    .map((wall) => ({ wall, distance: distancePointToSegment(back, wall.start, wall.end) }));
  if (candidates.length === 0) return null;
  const nearest = Math.min(...candidates.map((candidate) => candidate.distance));
  return candidates
    .filter((candidate) => candidate.distance <= nearest + WALL_TIE_TOLERANCE)
    .reduce((best, candidate) => (candidate.wall.index < best.wall.index ? candidate : best)).wall;
}

/**
 * Where a wall item of this size sits on `wall` at `along` metres from its start: kept whole inside
 * the wall's ends, its centre `depth / 2` in front of the wall so the back face is flush.
 */
export function wallMountPoint(
  wall: WallSegment,
  along: number,
  size: { width: number; depth: number },
): { x: number; z: number } {
  const t = Math.max(size.width / 2, Math.min(wall.length - size.width / 2, along));
  return {
    x: wall.start[0] + wall.dir[0] * t + wall.inwardNormal[0] * (size.depth / 2),
    z: wall.start[1] + wall.dir[1] * t + wall.inwardNormal[1] * (size.depth / 2),
  };
}
