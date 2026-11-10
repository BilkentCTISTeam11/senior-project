/**
 * CV2-07b — which wall a wall item goes on and where on it. One pure definition shared by the
 * editor's wall drag snap and the floor ↔ wall mount switch, so both pick the same wall (D3).
 */
import { type AnchorType, type Vec2 } from '@keyif/scene-schema';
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
export function backFaceMidpoint(cx: number, cz: number, rotationY: number, depth: number): Vec2 {
  return [cx - Math.sin(rotationY) * (depth / 2), cz - Math.cos(rotationY) * (depth / 2)];
}

/**
 * The wall an item of `width` would mount on: among the walls long enough for it whose inward side
 * holds `centre`, the one nearest to `back` (the item's back-face midpoint). Walls within
 * {@link WALL_TIE_TOLERANCE} of the nearest count as a tie and the lowest index wins, so the choice
 * never flickers between two corner walls. Null when no wall qualifies. `usable` (task 64) drops a wall the caller knows cannot
 * take the item, for example one whose free stretch is blocked by a column or interior wall (`wallHasRoomFor`).
 */
export function nearestMountWall(
  walls: readonly WallSegment[],
  centre: Vec2,
  back: Vec2,
  width: number,
  usable?: (wall: WallSegment) => boolean,
): WallSegment | null {
  const candidates = walls
    .filter(
      (wall) =>
        (!usable || usable(wall)) &&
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

/** Metres: a rule-granted wall item must be shallower than this (base units and beds are not wall items). */
export const WALL_GUARD_MAX_DEPTH = 0.6;
/** Metres: a rule-granted wall item must leave more than this much room between its top and the ceiling (a 2.10 m unit under a 2.70 m ceiling is refused). */
export const WALL_GUARD_CEILING_CLEARANCE = 0.6;
/**
 * Metres: the ceiling the tall-item rule assumes at most, however high the room is. A 2.10 m kitchen tall unit is refused in a
 * 3.0 m room too, so the guard does not change with the room (until the per-product override of 12d replaces it).
 */
export const WALL_GUARD_CEILING_CAP = 2.7;
/** Metres: measured heights within 1 mm of the limit count as at the limit (the boundary is inclusive). */
export const WALL_GUARD_HEIGHT_MARGIN = 1e-3;
/**
 * Categories whose wall mount needs a stand-less variant of the product (CV2-12, owner decision 2): the TV
 * with its stand visible is never hung on a wall. Interim list until the product family offers a MOUNT member (12g).
 */
export const WALL_VARIANT_CATEGORIES: ReadonlySet<string> = new Set(['televizyon', 'monitor']);

export type WallMountRefusalReason = 'needsVariant' | 'tooDeep' | 'tooTall' | 'noWall';
export type WallMountRefusal = { ok: true } | { ok: false; reason: WallMountRefusalReason };

/**
 * CV2-12a wall guard. Whether `product` may be put on a wall, judged on its measured size.
 * The size rules (`needsVariant`, `tooDeep`, `tooTall`) apply ONLY to a WALL that the category rule grants;
 * a product that is itself a wall product (`anchorType === 'WALL'`: mirrors, awnings, long shelves, kitchen
 * wall units) is never refused for its size. `noWall` (when `walls` is given: no wall is long enough) applies
 * to every product, so nothing is ever placed in mid-air.
 */
export function wallMountRefusal(
  product: { anchorType: AnchorType | null },
  categorySlug: string | undefined,
  size: { width: number; depth: number; height: number },
  ceilingHeight: number,
  options: { hasWallVariant?: boolean; walls?: readonly WallSegment[] } = {},
): WallMountRefusal {
  if (product.anchorType !== 'WALL') {
    if (categorySlug && WALL_VARIANT_CATEGORIES.has(categorySlug) && !options.hasWallVariant)
      return { ok: false, reason: 'needsVariant' };
    if (size.depth >= WALL_GUARD_MAX_DEPTH - EPSILON) return { ok: false, reason: 'tooDeep' };
    // `ceilingHeight` is the LOCAL ceiling where the item would hang; the absolute cap keeps tall units refused in high rooms.
    if (
      size.height >
      Math.min(ceilingHeight, WALL_GUARD_CEILING_CAP) -
        WALL_GUARD_CEILING_CLEARANCE -
        WALL_GUARD_HEIGHT_MARGIN
    )
      return { ok: false, reason: 'tooTall' };
  }
  if (options.walls && !options.walls.some((wall) => wall.length >= size.width - EPSILON))
    return { ok: false, reason: 'noWall' };
  return { ok: true };
}
