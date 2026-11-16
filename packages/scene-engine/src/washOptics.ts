import { type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { wallsOf, type WallSegment } from './polygon';
import { spotOptics, type SpotOptics } from './spotOptics';

/**
 * CV2-20 20a2 (spec 6.3, 6.4, 14.15.3): the pure geometry of the WASH and OVAL optics. Nothing here is called by `resolveFixtureLights`
 * yet: the render (aimed cone, cookies) arrives with 20b, so a stored WASH or OVAL still draws as the bare spot. Wash eligibility uses only
 * the room's outer walls (`wallsOf(room.floorPolygon)`); columns and partitions (`room.structures`) are ignored (14.11).
 */

/** A ceiling spot washes only when its nearest outer wall is at most this far away (XZ, metres). */
export const WASH_MAX_WALL_DISTANCE = 0.9;
/**
 * A spot closer than this (metres) to the wall is not eligible: the wall point 0.25 m below it is then nearly in its own plane, the
 * edge ray is almost horizontal and the aim axis degenerates.
 */
export const WASH_MIN_WALL_DISTANCE = 0.05;
/** The aim point sits at this fraction of the light's height on the wall. */
export const WASH_AIM_HEIGHT_FACTOR = 0.5;
/** The cone must reach the wall this far (metres) below the light. */
export const WASH_TOP_REACH = 0.25;
/** Margin added to the edge ray's angle (degrees); the half-angle is then clamped to `WASH_HALF_ANGLE_MIN_DEG`..`MAX`. */
export const WASH_HALF_ANGLE_MARGIN_DEG = 3;
export const WASH_HALF_ANGLE_MIN_DEG = 30;
export const WASH_HALF_ANGLE_MAX_DEG = 60;
/** Two wall candidates this close in distance (metres) tie, and the lowest wall index wins. */
const TIE_EPS = 1e-9;

/** P9 rule thresholds (metres), see `pickDefaultWashers`. */
/** A spot must have a neighbour at least this far (metres) inward to count as having a row behind it. */
const INNER_ROW_MIN_STEP = 0.3;
/** The default pitch is 1.2..1.5 m (2.0 while no merge is needed): an inner row farther than this is not the next row. */
const INNER_ROW_MAX_PITCH = 2.1;
/** How far sideways (along the wall) the inner neighbour may be. */
const INNER_ROW_ALIGN = 0.45;
/** Points whose coordinate along a frame axis differs by less than this are the same row / column. */
const ROW_TOLERANCE = 0.3;

const degrees = (radians: number) => (radians * 180) / Math.PI;

export interface WashGeometry {
  /** Index of the nearest outer wall (`wallsOf` order). */
  wallIndex: number;
  /** XZ distance from the light to that wall segment (metres). */
  distance: number;
  /** The light's aim point on the wall: the nearest point of the segment, at `WASH_AIM_HEIGHT_FACTOR` of the light's height. */
  target: [number, number, number];
  /** Angle between the aim axis and straight down, degrees. */
  axisTiltDeg: number;
  /** The cone's half-angle, degrees: the edge ray to the wall `WASH_TOP_REACH` below the light, plus the margin, clamped 30..60. */
  halfAngleDeg: number;
}

export interface NearestWall {
  wall: WallSegment;
  distance: number;
  /** The nearest point of the segment (x, z). */
  point: Vec2;
}

function closestOnSegment(a: Vec2, b: Vec2, p: readonly [number, number]): Vec2 {
  const abx = b[0] - a[0];
  const abz = b[1] - a[1];
  const len2 = abx * abx + abz * abz;
  const raw = len2 === 0 ? 0 : ((p[0] - a[0]) * abx + (p[1] - a[1]) * abz) / len2;
  const t = Math.max(0, Math.min(1, raw));
  return [a[0] + t * abx, a[1] + t * abz];
}

/** The nearest outer wall of a point (XZ); ties go to the lowest wall index. `null` for a room without walls. */
export function nearestWall(
  room: Pick<RoomDocument, 'floorPolygon'>,
  at: readonly [number, number],
): NearestWall | null {
  let best: NearestWall | null = null;
  if (!Number.isFinite(at[0]) || !Number.isFinite(at[1])) return null;
  for (const wall of wallsOf(room.floorPolygon)) {
    // A zero-length or non-finite wall has no direction: it can never be the wall a light washes.
    if (!(wall.length > 0) || ![...wall.start, ...wall.end].every(Number.isFinite)) continue;
    const point = closestOnSegment(wall.start, wall.end, at);
    const distance = Math.hypot(at[0] - point[0], at[1] - point[1]);
    if (best === null || distance < best.distance - TIE_EPS) best = { wall, distance, point };
  }
  return best;
}

/**
 * Whether a spot at `position` (x, y, z; y is the light's height) can wash a wall, and how it would aim (spec 6.4). Eligible: a CEILING
 * item whose XZ distance to the nearest outer wall is at most `WASH_MAX_WALL_DISTANCE`. Deterministic for a given position (ties: lowest
 * wall index), no hysteresis. Not eligible: `null` (the optic then falls back to CLEAR; the stored `WASH` is never changed).
 * Example: wall 0.5 m away, light at 2.58 m: axis 21.2 degrees from the vertical, edge ray 63.4, half-angle 45.2.
 */
export function washGeometry(
  room: Pick<RoomDocument, 'floorPolygon'>,
  item: { anchor: string },
  position: readonly [number, number, number],
): WashGeometry | null {
  if (item.anchor !== 'CEILING' || !position.every(Number.isFinite)) return null;
  const nearest = nearestWall(room, [position[0], position[2]]);
  if (
    !nearest ||
    !(nearest.distance <= WASH_MAX_WALL_DISTANCE + TIE_EPS) ||
    nearest.distance < WASH_MIN_WALL_DISTANCE
  )
    return null;
  const { wall, distance, point } = nearest;
  const targetY = WASH_AIM_HEIGHT_FACTOR * position[1];
  const target: [number, number, number] = [point[0], targetY, point[1]];
  // Angles in the vertical plane through the light and the wall point (the XZ part is the distance to the wall).
  const axisTilt = Math.atan2(distance, position[1] - targetY);
  const edge = Math.atan2(distance, WASH_TOP_REACH);
  const halfAngleDeg = Math.max(
    WASH_HALF_ANGLE_MIN_DEG,
    Math.min(
      WASH_HALF_ANGLE_MAX_DEG,
      degrees(Math.abs(edge - axisTilt)) + WASH_HALF_ANGLE_MARGIN_DEG,
    ),
  );
  return { wallIndex: wall.index, distance, target, axisTiltDeg: degrees(axisTilt), halfAngleDeg };
}

/** The WASH cone of an eligible spot: `spotOptics` with the half-angle of the geometry. `null` when the spot is not eligible. */
export function washOptics(
  room: Pick<RoomDocument, 'floorPolygon'>,
  item: { anchor: string },
  position: readonly [number, number, number],
  beamDeg = 100,
): { geometry: WashGeometry; optics: SpotOptics } | null {
  const geometry = washGeometry(room, item, position);
  if (!geometry) return null;
  return {
    geometry,
    optics: spotOptics({ beamDeg, optic: 'WASH', wash: { halfAngleDeg: geometry.halfAngleDeg } }),
  };
}

/** The target offset (metres) that fixes the oval map's axes: a vertical aim is degenerate in `lookAt`, so the target moves this far sideways. */
export const OVAL_TARGET_OFFSET = 1e-3;

/**
 * Spec 6.3: the long axis of an OVAL follows the item's yaw (`placedItemRotationY`), along its local X: `(cos yaw, -sin yaw)` in (x, z).
 * The cone target is `position - OVAL_TARGET_OFFSET * (sin yaw, cos yaw)` (the spike's `pos - off`, `off = (sin, cos) * eps`), perpendicular to that axis, so lookAt's u axis is +(cos yaw, -sin yaw)
 * (S0: axis ratio 1.997..1.999, axis error 0.0 degrees at yaw 0/45/90/135, on desktop and iPhone).
 */
export function ovalAim(
  position: readonly [number, number, number],
  rotationY: number,
): { longAxis: Vec2; target: [number, number, number] } {
  const longAxis: Vec2 = [Math.cos(rotationY), -Math.sin(rotationY)];
  return {
    longAxis,
    target: [
      position[0] + longAxis[1] * OVAL_TARGET_OFFSET,
      0,
      position[2] - longAxis[0] * OVAL_TARGET_OFFSET,
    ],
  };
}

/**
 * Spec 14.15.3 (P9 wash rule, pure; used by 20f2): which of the default spots `points` (the layout, in order) get a WASH.
 * - only a perimeter spot (within `WASH_MAX_WALL_DISTANCE` of a wall) that has an inner row behind it may wash: another spot farther
 *   from that wall along the wall's inward normal, within `INNER_ROW_MAX_PITCH`, and lined up with it within `INNER_ROW_ALIGN`;
 * - a corner spot (within reach of two non-parallel walls) never washes;
 * - no wash in a room whose point grid has fewer than 3 rows or 3 columns (grid of the room's longest wall, `ROW_TOLERANCE`);
 * - at most `min(cookieSlots, floor(n / 3))` washers, spread along the walls by farthest-point sampling over the perimeter (seed: the
 *   first eligible spot; ties: the lower index, i.e. the lower item id).
 * Returns the indices, ascending. `cookieSlots` is the runtime `COOKIE_SLOTS` (touch 2, desktop 3 as measured in S0); it is an
 * argument, never a schema field.
 */
export function pickDefaultWashers(
  room: Pick<RoomDocument, 'floorPolygon'>,
  points: readonly (readonly [number, number])[],
  cookieSlots: number,
): number[] {
  if (!Number.isFinite(cookieSlots)) return [];
  const limit = Math.min(Math.floor(cookieSlots), Math.floor(points.length / 3));
  if (limit <= 0 || points.length < 3) return [];
  const walls = wallsOf(room.floorPolygon);
  if (walls.length < 3) return [];
  if (gridCounts(room, points).some((count) => count < 3)) return [];
  const perimeter = walls.reduce((sum, wall) => sum + wall.length, 0);
  // The arc length at which each wall starts, going around the room.
  const startOf = new Map<number, number>();
  let run = 0;
  for (const wall of walls) {
    startOf.set(wall.index, run);
    run += wall.length;
  }

  const eligible: { index: number; arc: number }[] = [];
  points.forEach((p, index) => {
    const near = nearestWall(room, p);
    if (
      !near ||
      !(near.distance <= WASH_MAX_WALL_DISTANCE + TIE_EPS) ||
      near.distance < WASH_MIN_WALL_DISTANCE
    )
      return;
    // Corner: another wall that is not parallel to the nearest one is also within reach.
    const corner = walls.some(
      (w) =>
        w.index !== near.wall.index &&
        Math.abs(w.dir[0] * near.wall.dir[1] - w.dir[1] * near.wall.dir[0]) > 1e-6 &&
        distanceToWall(w, p) <= WASH_MAX_WALL_DISTANCE + TIE_EPS,
    );
    if (corner) return;
    const n = near.wall.inwardNormal;
    const hasInner = points.some((q, other) => {
      if (other === index) return false;
      const dx = q[0] - p[0];
      const dz = q[1] - p[1];
      const along = dx * n[0] + dz * n[1];
      const lateral = Math.abs(dx * near.wall.dir[0] + dz * near.wall.dir[1]);
      return (
        along > INNER_ROW_MIN_STEP && along <= INNER_ROW_MAX_PITCH && lateral <= INNER_ROW_ALIGN
      );
    });
    if (!hasInner) return;
    const t = Math.hypot(near.point[0] - near.wall.start[0], near.point[1] - near.wall.start[1]);
    eligible.push({ index, arc: (startOf.get(near.wall.index) ?? 0) + t });
  });
  if (eligible.length === 0) return [];

  const circular = (a: number, b: number) => {
    const d = Math.abs(a - b);
    return Math.min(d, perimeter - d);
  };
  const chosen = [eligible[0]!];
  while (chosen.length < limit && chosen.length < eligible.length) {
    let best: { entry: (typeof eligible)[number]; gap: number } | null = null;
    for (const entry of eligible) {
      if (chosen.includes(entry)) continue;
      const gap = Math.min(...chosen.map((c) => circular(c.arc, entry.arc)));
      if (best === null || gap > best.gap + TIE_EPS) best = { entry, gap };
    }
    chosen.push(best!.entry);
  }
  return chosen.map((c) => c.index).sort((a, b) => a - b);
}

function distanceToWall(wall: WallSegment, p: readonly [number, number]): number {
  const q = closestOnSegment(wall.start, wall.end, p);
  return Math.hypot(p[0] - q[0], p[1] - q[1]);
}

/** Number of distinct rows and columns of `points` in the frame of the room's longest wall. */
function gridCounts(
  room: Pick<RoomDocument, 'floorPolygon'>,
  points: readonly (readonly [number, number])[],
): [number, number] {
  const walls = wallsOf(room.floorPolygon);
  let longest = walls[0]!;
  for (const wall of walls) if (wall.length > longest.length + TIE_EPS) longest = wall;
  const clusters = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    let count = 0;
    let last = -Infinity;
    for (const value of sorted) {
      if (value - last > ROW_TOLERANCE) count += 1;
      last = value;
    }
    return count;
  };
  const [ux, uz] = longest.dir;
  return [
    clusters(points.map((p) => p[0] * ux + p[1] * uz)),
    clusters(points.map((p) => -p[0] * uz + p[1] * ux)),
  ];
}
