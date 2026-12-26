import { type RoomDocument, type RoomWall, type Vec2 } from '@keyif/scene-schema';
import { type WallSegment, wallsOf } from './polygon';
import { interiorWallFaces } from './structureOpenings';

/**
 * CV3-01a: stable room wall ids (`RoomDocument.walls`). The server applies these rules on every room
 * write; clients use the topology helpers so an edit that adds or removes a corner keeps the ids of
 * the walls it did not touch. Polygons here are in one frame (the stored one) and counter-clockwise.
 */
export type MintWallId = () => string;
/**
 * A UUID where the platform has one. Hermes (mobile) and insecure browser contexts (LAN testing over
 * http) lack `crypto.randomUUID`; the fallback still matches `WALL_ID_PATTERN`, and the server re-mints
 * any sent id that is not already a wall of the room, so a client id never needs to be unguessable.
 */
export const mintWallId: MintWallId = () =>
  typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export interface WallIdReconciliation {
  walls: RoomWall[];
  /** Ids created by this call. */
  minted: string[];
  /** Ids of the old walls that no longer exist. */
  retired: string[];
}

/** Coordinates are rounded to millimetres before they are compared; ±1 mm still counts as unchanged. */
const SAME_POINT = 0.001 + 1e-9;
const samePoint = (a: Vec2, b: Vec2) =>
  Math.abs(a[0] - b[0]) <= SAME_POINT && Math.abs(a[1] - b[1]) <= SAME_POINT;

/** Ids for a new room: one per edge. */
export function mintWallIds(count: number, mint: MintWallId = mintWallId): RoomWall[] {
  return Array.from({ length: count }, () => ({ id: mint() }));
}

/**
 * The walls of `newPolygon`, given the stored `oldPolygon` and its `oldWalls` (absent for a room saved
 * before wall ids: everything is minted).
 *
 * - With `sentIds` (one per new edge): a sent id is kept when it names an old wall and is not repeated
 *   (the opening-id rule); anything else is minted.
 * - Without (older clients): ids carry over by index only when the vertex count is equal, no cyclic
 *   shift of the vertices fits the old ring better than none, and every edge still points within 45° of
 *   its old direction. Otherwise only edges whose both endpoints are unchanged (±1 mm) keep their id.
 *   There is no other geometric matching.
 */
export function reconcileWallIds(
  oldPolygon: readonly Vec2[],
  oldWalls: readonly RoomWall[] | undefined,
  newPolygon: readonly Vec2[],
  sentIds?: readonly string[],
  mint: MintWallId = mintWallId,
): WallIdReconciliation {
  const known =
    oldWalls && oldWalls.length === oldPolygon.length ? oldWalls.map((wall) => wall.id) : [];
  // LV-8k: the walls keep their other fields (`thickness`) with their id: ids are tracked as old-wall indices.
  let kept: (number | null)[];
  if (sentIds) {
    if (sentIds.length !== newPolygon.length)
      throw new RangeError('Send exactly one wall id per polygon edge.');
    const existing = new Map(known.map((id, k) => [id, k] as const));
    const used = new Set<string>();
    kept = sentIds.map((id) => {
      const k = existing.get(id);
      if (k === undefined || used.has(id)) return null;
      used.add(id);
      return k;
    });
  } else if (known.length === 0) {
    kept = newPolygon.map(() => null);
  } else if (carriesByIndex(oldPolygon, newPolygon)) {
    kept = known.map((_, k) => k);
  } else {
    kept = unchangedEdgeIndices(oldPolygon, newPolygon);
  }
  const minted: string[] = [];
  const walls = kept.map((k) => {
    if (k !== null) return { ...oldWalls![k]!, id: known[k]! };
    const fresh = mint();
    minted.push(fresh);
    return { id: fresh };
  });
  const keptIds = new Set(walls.map((wall) => wall.id));
  const retired = (oldWalls ?? []).map((wall) => wall.id).filter((id) => !keptIds.has(id));
  return { walls, minted, retired };
}

function carriesByIndex(oldPolygon: readonly Vec2[], newPolygon: readonly Vec2[]): boolean {
  const n = oldPolygon.length;
  if (newPolygon.length !== n) return false;
  const displacement = (shift: number) =>
    newPolygon.reduce((sum, p, i) => {
      const q = oldPolygon[(i + shift) % n]!;
      return sum + Math.hypot(p[0] - q[0], p[1] - q[1]);
    }, 0);
  const unshifted = displacement(0);
  // A tie with another shift is ambiguous, so it does not carry either.
  for (let shift = 1; shift < n; shift++) if (displacement(shift) <= unshifted + 1e-9) return false;
  for (let i = 0; i < n; i++) {
    const a = edgeVector(oldPolygon, i);
    const b = edgeVector(newPolygon, i);
    const lengths = Math.hypot(a[0], a[1]) * Math.hypot(b[0], b[1]);
    if (!(lengths > 0) || (a[0] * b[0] + a[1] * b[1]) / lengths < Math.SQRT1_2 - 1e-9) return false;
  }
  return true;
}

function edgeVector(polygon: readonly Vec2[], i: number): Vec2 {
  const a = polygon[i]!;
  const b = polygon[(i + 1) % polygon.length]!;
  return [b[0] - a[0], b[1] - a[1]];
}

function unchangedEdgeIndices(
  oldPolygon: readonly Vec2[],
  newPolygon: readonly Vec2[],
): (number | null)[] {
  const used = new Set<number>();
  return newPolygon.map((start, j) => {
    const end = newPolygon[(j + 1) % newPolygon.length]!;
    const k = oldPolygon.findIndex(
      (oldStart, i) =>
        !used.has(i) &&
        samePoint(oldStart, start) &&
        samePoint(oldPolygon[(i + 1) % oldPolygon.length]!, end),
    );
    if (k < 0) return null;
    used.add(k);
    return k;
  });
}

// ───────────────────────────── topology edits ─────────────────────────────

/** A polygon edit with the walls that follow it. Clients send `walls` as `wallIds` with the polygon. */
export interface WallTopologyEdit {
  polygon: Vec2[];
  walls: RoomWall[];
  minted: string[];
  retired: string[];
}

function assertParallel(polygon: readonly Vec2[], walls: readonly RoomWall[], index: number) {
  if (walls.length !== polygon.length)
    throw new RangeError('There must be one wall per polygon edge.');
  if (!Number.isInteger(index) || index < 0 || index >= polygon.length)
    throw new RangeError(`No polygon edge or vertex ${index}.`);
}

/**
 * Splits wall `index` at `point` (a new corner after vertex `index`). The part that holds the wall's
 * original start keeps the id; the other part gets a new one. Inserting a corner is the same edit.
 */
export function splitWall(
  polygon: readonly Vec2[],
  walls: readonly RoomWall[],
  index: number,
  point: Vec2,
  mint: MintWallId = mintWallId,
): WallTopologyEdit {
  assertParallel(polygon, walls, index);
  const fresh = mint();
  return {
    polygon: [...polygon.slice(0, index + 1), point, ...polygon.slice(index + 1)],
    walls: [...walls.slice(0, index + 1), { id: fresh }, ...walls.slice(index + 1)],
    minted: [fresh],
    retired: [],
  };
}

export const insertVertex = splitWall;

/**
 * Removes corner `vertex`, which joins wall `vertex − 1` to wall `vertex`. The merged wall starts where
 * the wall before the corner started and keeps its id; the id of the wall after the corner is retired.
 */
export function deleteVertex(
  polygon: readonly Vec2[],
  walls: readonly RoomWall[],
  vertex: number,
): WallTopologyEdit {
  assertParallel(polygon, walls, vertex);
  if (polygon.length <= 3) throw new RangeError('A room needs at least three corners.');
  return {
    polygon: polygon.filter((_, i) => i !== vertex),
    walls: walls.filter((_, i) => i !== vertex),
    minted: [],
    retired: [walls[vertex]!.id],
  };
}

/**
 * Collapses wall `index` to one corner at `point` (its midpoint by default). Its id is retired; the
 * walls on either side keep theirs.
 */
export function collapseWall(
  polygon: readonly Vec2[],
  walls: readonly RoomWall[],
  index: number,
  point?: Vec2,
): WallTopologyEdit {
  assertParallel(polygon, walls, index);
  if (polygon.length <= 3) throw new RangeError('A room needs at least three corners.');
  const end = (index + 1) % polygon.length;
  const a = polygon[index]!;
  const b = polygon[end]!;
  const corner: Vec2 = point ?? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  // The corner replaces the wall's start; the wall that left its end now leaves the corner.
  return {
    polygon: polygon.flatMap((p, i) => (i === end ? [] : [i === index ? corner : p])),
    walls: walls.flatMap((wall, i) => (i === end ? [] : [i === index ? walls[end]! : wall])),
    minted: [],
    retired: [walls[index]!.id],
  };
}

// ───────────────────────────── references ─────────────────────────────

/** A reference to one wall face: a room wall by id, or one side of an interior wall (`structures`). */
export type WallRef = { wallId: string } | { structureId: string; side: 'A' | 'B' };

/**
 * The wall a reference names now, or null when it is gone. A room wall resolves to its edge; an
 * interior wall's side `A` is `interiorWallFaces(s)[0]` and `B` is `[1]` (indices negative, as there).
 * For an interior face `index` is positional (it shifts when an earlier interior wall is removed) and
 * valid only for this room snapshot: callers store `{ structureId, side }`, never the index.
 */
export function resolveWall(
  room: Pick<RoomDocument, 'floorPolygon' | 'walls' | 'structures'>,
  ref: WallRef,
): { index: number; segment: WallSegment } | null {
  if ('wallId' in ref) {
    if (!room.walls || room.walls.length !== room.floorPolygon.length) return null;
    const index = room.walls.findIndex((wall) => wall.id === ref.wallId);
    const segment = index < 0 ? undefined : wallsOf(room.floorPolygon)[index];
    return segment ? { index, segment } : null;
  }
  const interior = (room.structures ?? []).filter((s) => s.kind === 'WALL');
  const key = interior.findIndex((s) => s.id === ref.structureId);
  if (key < 0) return null;
  const segment = interiorWallFaces(interior[key]!, key)[ref.side === 'A' ? 0 : 1];
  return { index: segment.index, segment };
}

/** A wall face as it is drawn: `segment` runs from the left to the right of whoever stands in front of it. */
export interface FacedWall {
  index: number;
  segment: WallSegment;
  /** A stored distance along `resolveWall(room, ref).segment` as the distance from the viewer's left. For something from `a` to `a + width` the left end is the smaller of the two. */
  alongOf: (along: number) => number;
}

/**
 * The wall a reference names, seen from in front of it; the one rule for left and right in every drawing of a wall. Offsets, places in runs and
 * points on a wall stay stored along `resolveWall(room, ref).segment`. That is left to right for a wall of the room and for side `A` of an
 * interior wall, but right to left for side `B`, because both faces run like the axis.
 */
export function facedWall(room: Parameters<typeof resolveWall>[0], ref: WallRef): FacedWall | null {
  const resolved = resolveWall(room, ref);
  if (!resolved) return null;
  const { index, segment } = resolved, { start, end, dir, inwardNormal, length } = segment;
  if (dir[0] * inwardNormal[1] - dir[1] * inwardNormal[0] > 0) return { index, segment, alongOf: (along) => along };
  return { index, segment: { ...segment, start: end, end: start, dir: [-dir[0], -dir[1]] }, alongOf: (along) => length - along };
}
