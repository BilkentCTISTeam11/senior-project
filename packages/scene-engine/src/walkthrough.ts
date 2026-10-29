/**
 * First-person walkthrough helpers (pure, XZ metres). The walker is a point that must stay
 * inside the room polygon with a small margin from every wall; furniture is not an obstacle.
 */
import { type Vec2 } from '@keyif/scene-schema';
import { distancePointToSegment } from './geometry';
import { pointInPolygon, wallsOf } from './polygon';

/** Default distance kept between the walker and any wall (metres). */
export const WALK_MARGIN = 0.25;

/** True when the point is inside the polygon and at least `margin` away from every edge. */
export function insidePolygonWithMargin(
  point: Vec2,
  polygon: readonly Vec2[],
  margin = WALK_MARGIN,
): boolean {
  if (!pointInPolygon(point, polygon)) return false;
  if (margin <= 0) return true;
  const n = polygon.length;
  for (let i = 0; i < n; i++) {
    if (distancePointToSegment(point, polygon[i]!, polygon[(i + 1) % n]!) < margin - 1e-9)
      return false;
  }
  return true;
}

/** True when the point keeps `margin` from a convex obstacle outline (and is not inside it). */
function clearOfObstacle(point: Vec2, obstacle: readonly Vec2[], margin: number): boolean {
  if (pointInPolygon(point, obstacle)) return false;
  for (let i = 0; i < obstacle.length; i++) {
    if (
      distancePointToSegment(point, obstacle[i]!, obstacle[(i + 1) % obstacle.length]!) <
      margin - 1e-9
    )
      return false;
  }
  return true;
}

/**
 * Constrain a move from `from` (assumed valid) to `to`. Returns `to` when it is inside the
 * margin-shrunk room and clear of every obstacle (columns and interior walls, task 40); otherwise
 * tries sliding the motion along each wall or obstacle edge direction (so walking diagonally into a
 * wall glides along it) and returns the best valid candidate, or `from`.
 */
export function clampMoveToPolygon(
  from: Vec2,
  to: Vec2,
  polygon: readonly Vec2[],
  margin = WALK_MARGIN,
  obstacles: readonly (readonly Vec2[])[] = [],
): Vec2 {
  const valid = (p: Vec2) =>
    insidePolygonWithMargin(p, polygon, margin) &&
    obstacles.every((o) => clearOfObstacle(p, o, margin));
  if (valid(to)) return to;
  const dx = to[0] - from[0];
  const dz = to[1] - from[1];
  const wanted = Math.hypot(dx, dz);
  if (wanted < 1e-9) return from;
  let best: Vec2 = from;
  let bestProgress = 0;
  const directions: Vec2[] = [
    ...wallsOf(polygon).map((w) => w.dir),
    ...obstacles.flatMap((o) => wallsOf(o).map((w) => w.dir)),
  ];
  for (const dir of directions) {
    // Slide: keep only the motion component along this wall.
    const along = dx * dir[0] + dz * dir[1];
    if (Math.abs(along) < 1e-9) continue;
    const candidate: Vec2 = [from[0] + dir[0] * along, from[1] + dir[1] * along];
    if (!valid(candidate)) continue;
    // Progress = how much of the intended direction the slide preserves.
    const progress = (along * along) / wanted;
    if (progress > bestProgress) {
      bestProgress = progress;
      best = candidate;
    }
  }
  return best;
}

export interface WalkthroughSpawn {
  /** Eye position on the floor plane. */
  position: Vec2;
  /** Unit look direction on the floor plane. */
  look: Vec2;
}

/**
 * Where a walkthrough starts: just inside the first door (if any), otherwise the polygon's
 * bounding-box centre, looking towards the room centre. Always returns a valid, in-margin point.
 */
export function walkthroughSpawn(
  polygon: readonly Vec2[],
  openings: readonly { wallIndex: number; offset: number; width: number; type: string }[],
  margin = WALK_MARGIN,
): WalkthroughSpawn {
  const xs = polygon.map((p) => p[0]);
  const zs = polygon.map((p) => p[1]);
  const centre: Vec2 = [
    (Math.min(...xs) + Math.max(...xs)) / 2,
    (Math.min(...zs) + Math.max(...zs)) / 2,
  ];
  const walls = wallsOf(polygon);
  const door = openings.find((o) => o.type === 'DOOR' && walls[o.wallIndex]);
  if (door) {
    const w = walls[door.wallIndex]!;
    const inset = Math.max(margin * 2, 0.6);
    const mid = door.offset + door.width / 2;
    const position: Vec2 = [
      w.start[0] + w.dir[0] * mid + w.inwardNormal[0] * inset,
      w.start[1] + w.dir[1] * mid + w.inwardNormal[1] * inset,
    ];
    if (insidePolygonWithMargin(position, polygon, margin)) {
      return { position, look: unitTowards(position, centre) ?? w.inwardNormal };
    }
  }
  // Centre fallback; look along the longest axis so the first view is not a wall in the face.
  const wide = Math.max(...xs) - Math.min(...xs) >= Math.max(...zs) - Math.min(...zs);
  return { position: centre, look: wide ? [1, 0] : [0, 1] };
}

function unitTowards(from: Vec2, to: Vec2): Vec2 | null {
  const dx = to[0] - from[0];
  const dz = to[1] - from[1];
  const len = Math.hypot(dx, dz);
  return len < 1e-6 ? null : [dx / len, dz / len];
}
