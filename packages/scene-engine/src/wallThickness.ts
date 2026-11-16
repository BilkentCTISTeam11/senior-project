import {
  WALL_NICHE_MAX,
  WALL_THICKNESS_DEFAULT,
  WALL_THICKNESS_MAX,
  WALL_THICKNESS_MIN,
  type RoomWall,
  type Vec2,
} from '@keyif/scene-schema';
import { ensureCounterClockwise, isCounterClockwise, segmentsIntersect, signedArea, wallsOf } from './polygon';

/** LV-8k: the valid range (metres) of a typed wall thickness; 0.10 is also the default and the minimum. */
export const WALL_THICKNESS_RANGE = { min: WALL_THICKNESS_MIN, max: WALL_THICKNESS_MAX } as const;

/** LV-8k: the back wall a niche leaves (metres). */
export const NICHE_BACK = 0.02;

const TOLERANCE = 1e-9;

/** The rooms these readers need: the polygon and, when the room has wall ids, the walls (each may carry a `thickness`). */
export interface WallThicknessRoom {
  floorPolygon: readonly Vec2[];
  walls?: readonly Pick<RoomWall, 'thickness'>[] | undefined;
}

/**
 * LV-8k: the thickness of wall `wallIndex` (the only reader of `RoomWall.thickness`): the stored value when it is a number inside
 * `WALL_THICKNESS_RANGE`, else the default 0.10. Never throws: stored garbage (a string, NaN, a negative, a value over the range, `walls`
 * of another length) reads as the default.
 */
export function wallThicknessOf(room: WallThicknessRoom, wallIndex: number): number {
  const walls = room.walls;
  if (!Array.isArray(walls) || walls.length !== room.floorPolygon.length) return WALL_THICKNESS_DEFAULT;
  const stored: unknown = walls[wallIndex]?.thickness;
  if (typeof stored !== 'number' || !Number.isFinite(stored)) return WALL_THICKNESS_DEFAULT;
  if (stored < WALL_THICKNESS_MIN - TOLERANCE || stored > WALL_THICKNESS_MAX + TOLERANCE) return WALL_THICKNESS_DEFAULT;
  return Math.min(WALL_THICKNESS_MAX, Math.max(WALL_THICKNESS_MIN, stored));
}

/** LV-8k: `wallThicknessOf` for every edge, in edge order (the array `ExtrudeOptions.wallThicknesses` takes). */
export function wallThicknessesOf(room: WallThicknessRoom): number[] {
  return room.floorPolygon.map((_, i) => wallThicknessOf(room, i));
}

/** True when no wall of `thicknesses` differs from the default (the legacy uniform shell). */
export const isDefaultThickness = (value: number): boolean => Math.abs(value - WALL_THICKNESS_DEFAULT) < TOLERANCE;

/**
 * LV-8k: the deepest niche (metres) of a wall = its body less the 2 cm back wall, capped by the schema's niche bound. 0.08 on a default
 * wall, 0.23 on a 25 cm wall, 0.08 everywhere when the room's thicknesses cannot be drawn (`wallShellFallsBack`). `LV-8f`'s `nicheMax` is this function.
 */
export function nicheDepthMax(room: WallThicknessRoom, wallIndex: number): number {
  // A room whose thicknesses cannot be drawn gets the uniform shell, so a niche is never asked deeper than the shell that is drawn.
  const body = wallShellFallsBack(room) ? WALL_THICKNESS_DEFAULT : wallThicknessOf(room, wallIndex);
  const cap = Math.min(body - NICHE_BACK, WALL_NICHE_MAX);
  return Math.round(cap * 1e6) / 1e6;
}

/** How two neighbouring wall bodies meet at a polygon vertex. */
export type WallJoinKind = 'CONVEX' | 'REFLEX' | 'FLAT';

/**
 * One vertex `v` (the end of wall `v - 1`, the start of wall `v`). `prevEnd` / `nextStart` are where the outer faces of the two walls end;
 * `tip` is the corner of the outer outline: at a convex join the apex of the corner block (the exact meeting of the two offset lines, or
 * the midpoint of `prevEnd`..`nextStart` when `chord`), at a reflex join the point both walls end on.
 */
export interface WallJoin {
  vertex: number;
  kind: WallJoinKind;
  prevEnd: Vec2;
  nextStart: Vec2;
  tip: Vec2;
  /** The apex fell back to the chord between the two square ends (a step, an acute corner, an unbounded meeting). */
  chord: boolean;
}

export type WallOuterResult =
  | { ok: true; outer: Vec2[]; joins: WallJoin[] }
  | { ok: false; reason: 'NOT_CCW' | 'DEGENERATE' | 'SELF_INTERSECTING' };

/** Joins that bend by less than this (the sine of the turn, about 0.06 degrees) count as collinear: square ends, no corner block. */
const CROSS_EPSILON = 1e-3;

/**
 * LV-8k: the outer outline of wall bodies of per-wall thickness around the inner polygon `poly` (counter-clockwise; `thicknesses[i]` is
 * the body of edge `i`, metres). Pure; the room editor's `extrudeRoom` and the room PATCH check both use it.
 *
 * - Every wall ends square at `inner corner + outward * T` at a convex or (near-)collinear join.
 * - Convex join: the corner block's apex is the exact meeting of the two offset lines when it lies ahead of both square ends and within
 *   `2 * max(Tp, Tn)` of the corner; otherwise the CHORD, the midpoint of the two square ends (the corner is then cut flat; between
 *   walls of different thickness the exposed step face is that chord).
 * - Reflex join: both walls end on the exact meeting of the offset lines when it is within the same bound, else on the chord (which then
 *   fails the simple-outline check).
 * - `{ ok: false }` when the polygon is clockwise or degenerate, or when the outline is not simple (an overshooting short wall, bodies that
 *   run into each other): callers then draw the uniform shell.
 */
export function wallOuterPolygon(poly: readonly Vec2[], thicknesses: readonly number[]): WallOuterResult {
  const n = poly.length;
  if (n < 3 || thicknesses.length !== n) return { ok: false, reason: 'DEGENERATE' };
  if (!poly.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))) return { ok: false, reason: 'DEGENERATE' };
  if (!thicknesses.every((t) => Number.isFinite(t) && t > 0)) return { ok: false, reason: 'DEGENERATE' };
  if (!(signedArea(poly) > 0)) return { ok: false, reason: 'NOT_CCW' };
  const walls = wallsOf(poly);
  if (!walls.every((w) => Number.isFinite(w.length) && w.length > 1e-9 && Number.isFinite(w.dir[0]) && Number.isFinite(w.dir[1])))
    return { ok: false, reason: 'DEGENERATE' };
  const joins: WallJoin[] = [];
  for (let v = 0; v < n; v++) {
    const prev = walls[(v - 1 + n) % n]!;
    const next = walls[v]!;
    const tp = thicknesses[prev.index]!;
    const tn = thicknesses[next.index]!;
    const c = poly[v]!;
    const outP: Vec2 = [-prev.inwardNormal[0], -prev.inwardNormal[1]];
    const outN: Vec2 = [-next.inwardNormal[0], -next.inwardNormal[1]];
    const prevSquare: Vec2 = [c[0] + outP[0] * tp, c[1] + outP[1] * tp];
    const nextSquare: Vec2 = [c[0] + outN[0] * tn, c[1] + outN[1] * tn];
    const mid: Vec2 = [(prevSquare[0] + nextSquare[0]) / 2, (prevSquare[1] + nextSquare[1]) / 2];
    const cross = prev.dir[0] * next.dir[1] - prev.dir[1] * next.dir[0];
    const kind: WallJoinKind = cross > CROSS_EPSILON ? 'CONVEX' : cross < -CROSS_EPSILON ? 'REFLEX' : 'FLAT';
    if (kind === 'FLAT') {
      // A reversing join (a spike) has no outline.
      if (prev.dir[0] * next.dir[0] + prev.dir[1] * next.dir[1] < 0) return { ok: false, reason: 'DEGENERATE' };
      joins.push({ vertex: v, kind, prevEnd: prevSquare, nextStart: nextSquare, tip: mid, chord: true });
      continue;
    }
    // The meeting of the two offset lines: (X - c) . outP = tp and (X - c) . outN = tn (outP x outN = cross).
    const meet: Vec2 = [c[0] + (tp * outN[1] - tn * outP[1]) / cross, c[1] + (outP[0] * tn - outN[0] * tp) / cross];
    const bounded = Math.hypot(meet[0] - c[0], meet[1] - c[1]) <= 2 * Math.max(tp, tn) + 1e-9;
    if (kind === 'CONVEX') {
      const ahead =
        (meet[0] - prevSquare[0]) * prev.dir[0] + (meet[1] - prevSquare[1]) * prev.dir[1] > 1e-9 &&
        (nextSquare[0] - meet[0]) * next.dir[0] + (nextSquare[1] - meet[1]) * next.dir[1] > 1e-9;
      joins.push(
        bounded && ahead
          ? { vertex: v, kind, prevEnd: prevSquare, nextStart: nextSquare, tip: meet, chord: false }
          : { vertex: v, kind, prevEnd: prevSquare, nextStart: nextSquare, tip: mid, chord: true },
      );
    } else if (bounded) {
      joins.push({ vertex: v, kind, prevEnd: meet, nextStart: meet, tip: meet, chord: false });
    } else {
      // The offset lines meet too far away (a slight bend between different thicknesses): the two square ends would overlap in a thin sliver. The previous wall
      // keeps its square end; the next wall's body is cut by that end plane, so the bodies neither overlap nor leave a gap and the step is one flat face.
      const along = outP[0] * outN[0] + outP[1] * outN[1];
      if (along > 1e-3) {
        const s = tn / along;
        const trimmed: Vec2 = [c[0] + outP[0] * s, c[1] + outP[1] * s];
        joins.push({ vertex: v, kind, prevEnd: prevSquare, nextStart: trimmed, tip: [(prevSquare[0] + trimmed[0]) / 2, (prevSquare[1] + trimmed[1]) / 2], chord: true });
      } else joins.push({ vertex: v, kind, prevEnd: prevSquare, nextStart: nextSquare, tip: mid, chord: true });
    }
  }
  // Each wall's outer face must run forward (a short wall between two reflex joins can be eaten by its neighbours' bodies).
  for (const w of walls) {
    const a = joins[w.index]!.nextStart;
    const b = joins[(w.index + 1) % n]!.prevEnd;
    if ((b[0] - a[0]) * w.dir[0] + (b[1] - a[1]) * w.dir[1] <= 1e-6) return { ok: false, reason: 'SELF_INTERSECTING' };
  }
  // The whole outline must be simple.
  const ring: Vec2[] = [];
  const push = (p: Vec2) => {
    const last = ring[ring.length - 1];
    if (!last || Math.hypot(last[0] - p[0], last[1] - p[1]) > 1e-9) ring.push(p);
  };
  for (const j of joins) {
    push(j.prevEnd);
    push(j.tip);
    push(j.nextStart);
  }
  while (ring.length > 1 && Math.hypot(ring[0]![0] - ring[ring.length - 1]![0], ring[0]![1] - ring[ring.length - 1]![1]) <= 1e-9) ring.pop();
  const m = ring.length;
  if (m < 3) return { ok: false, reason: 'DEGENERATE' };
  for (let i = 0; i < m; i++) {
    for (let k = i + 1; k < m; k++) {
      if (k === i + 1 || (i === 0 && k === m - 1)) continue;
      if (segmentsIntersect(ring[i]!, ring[(i + 1) % m]!, ring[k]!, ring[(k + 1) % m]!)) return { ok: false, reason: 'SELF_INTERSECTING' };
    }
  }
  if (!(signedArea(ring) > signedArea(poly))) return { ok: false, reason: 'SELF_INTERSECTING' };
  return { ok: true, outer: joins.map((j) => j.tip), joins };
}

/**
 * LV-8k: the per-wall shell `extrudeRoom` draws for `ExtrudeOptions.wallThicknesses`, or null for the uniform shell (the legacy geometry):
 * no array, an array of another length or with a value that is not a positive number, every value equal to `scalar`, or an outline that is
 * not simple. `given` is indexed by the STORED edges; a clockwise ring is reversed by `ensureCounterClockwise`, so edge `j` of the reversed
 * ring is stored edge `n - 2 - j` (and the returned `thicknesses` / `joins` are in the counter-clockwise order the extrusion works in).
 */
export function wallShellOf(
  stored: readonly Vec2[],
  given: readonly number[] | undefined,
  scalar: number = WALL_THICKNESS_DEFAULT,
): { thicknesses: number[]; joins: WallJoin[] } | null {
  const n = stored.length;
  if (!Array.isArray(given) || given.length !== n) return null;
  if (!given.every((t) => typeof t === 'number' && Number.isFinite(t) && t > 0)) return null;
  const clamped = given.map((t) => Math.min(WALL_THICKNESS_MAX, t));
  const thicknesses = isCounterClockwise(stored) ? clamped : clamped.map((_, j) => clamped[(n - 2 - j + n) % n]!);
  if (thicknesses.every((t) => Math.abs(t - scalar) < TOLERANCE)) return null;
  const outer = wallOuterPolygon(ensureCounterClockwise(stored), thicknesses);
  return outer.ok ? { thicknesses, joins: outer.joins } : null;
}

/** True when the room stores thicknesses the editor cannot draw (the bodies do not make a simple outline): the shell then stays uniform. */
export function wallShellFallsBack(room: WallThicknessRoom): boolean {
  const thicknesses = wallThicknessesOf(room);
  return !thicknesses.every(isDefaultThickness) && wallShellOf(room.floorPolygon, thicknesses) === null;
}
