import {
  areaOutline, convexPolygonsOverlap, DEFAULT_INTERIOR_WALL_THICKNESS, ensureCounterClockwise, HANGING_DROP_LIMITS, interiorWallAxis, interiorWallFromAttachment,
  isHangingWall, MAX_STRUCTURES, MIN_HEADROOM, structureCorners, validateStructureOpenings, validateStructures, wallsOf, type StructureIssue,
  type StructureOpeningIssue, type WallSegment,
} from '@keyif/scene-engine';
import {
  effectiveOpeningKind, kindAllowed, type CapturedObject, type OpeningCaptureConfidence, type OpeningKind, type RoomDocument, type RoomStructure, type StructureOpening, type Vec2,
} from '@keyif/scene-schema';
import { foldingPositionOf, kindType, type CapturedOpening, type FoldingPosition } from './openingEdits';
import { structureOf, trimOf } from './interiorWalls';
import { isChecked } from './openingReview';

/**
 * P3-2g-f part A (f1/f2): pure helpers for the interior walls of a saved home-review room: numbering, removing a wall
 * or one of its openings, the kind of an interior-wall opening, its "to check" reasons, and the Save checks.
 */

/** "İn" numbers: WALL structures in `structures` order, 1-based (§3). Columns get none. */
export function interiorWallNumbers(structures: readonly Pick<RoomStructure, 'id' | 'kind'>[]): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const structure of structures) if (structure.kind === 'WALL') numbers.set(structure.id, numbers.size + 1);
  return numbers;
}

/** §4: the wall and every opening on it leave the draft; `removedOpenings` counts the openings that went with it. */
export function removeInteriorWall(
  structures: readonly RoomStructure[], structureOpenings: readonly StructureOpening[], id: string,
): { structures: RoomStructure[]; structureOpenings: StructureOpening[]; removedOpenings: number } | null {
  if (!structures.some((structure) => structure.id === id)) return null;
  const kept = structureOpenings.filter((opening) => opening.structureId !== id);
  return {
    structures: structures.filter((structure) => structure.id !== id),
    structureOpenings: kept,
    removedOpenings: structureOpenings.length - kept.length,
  };
}

/** §4: only that opening leaves the draft; null when it is not there. */
export function removeStructureOpening(structureOpenings: readonly StructureOpening[], id: string): StructureOpening[] | null {
  return structureOpenings.some((opening) => opening.id === id) ? structureOpenings.filter((opening) => opening.id !== id) : null;
}

/** As `openingEdits` (currentFoldingPosition): already folding glazing, the position follows the type. */
function foldingPositionNow(opening: Pick<StructureOpening, 'type' | 'kind' | 'sillHeight'>): FoldingPosition {
  return effectiveOpeningKind(opening) === 'FOLDING_GLAZING' ? opening.type === 'WINDOW' ? 'parapet' : 'floor'
    : foldingPositionOf(opening as Pick<CapturedOpening, 'type' | 'sillHeight'>);
}
const PARAPET_DEFAULT_SILL = 0.9;

/**
 * §12 item 5: the kind of an interior-wall opening, by the outer openings' rules without a `wallIndex`: the type
 * follows `kindType`, a type change resets sill and swing as `editedOpening` does (a door stands on the floor, windows
 * and passages never swing, a passage has no sill), sliding and folding kinds never swing, and folding glazing on a
 * parapet keeps its sill or gets 0.90 m. The width and offset never change.
 */
export function structureOpeningWithKind(
  opening: StructureOpening, kind: OpeningKind, position: FoldingPosition = foldingPositionNow(opening),
): StructureOpening {
  const type = kindType(kind, position);
  const next: StructureOpening = { ...opening, type, kind };
  if (type === 'DOOR') next.sillHeight = 0;
  if (type === 'WINDOW') next.swing = 'NONE';
  if (type === 'OPENING') { next.swing = 'NONE'; next.sillHeight = 0; }
  if (kind === 'SLIDING_DOOR' || kind === 'FOLDING_GLAZING') next.swing = 'NONE';
  if (kind === 'FOLDING_GLAZING') {
    next.sillHeight = position === 'floor' ? 0
      : foldingPositionNow(opening) === 'parapet' ? opening.sillHeight ?? PARAPET_DEFAULT_SILL : PARAPET_DEFAULT_SILL;
  }
  return next;
}

/**
 * §4 / §12 item 6: an interior-wall opening is "to check" when its RoomPlan confidence is low or medium and it has no
 * explicit kind that fits its type. Returned by id, low confidence first, then the widest; ties keep the list order.
 */
export function interiorOpeningsToCheck(
  structureOpenings: readonly Pick<StructureOpening, 'id' | 'type' | 'kind' | 'width' | 'captureConfidence'>[],
): { id: string; level: Exclude<OpeningCaptureConfidence, 'high'> }[] {
  return structureOpenings
    .map((opening, index) => ({ opening, index }))
    .filter(({ opening }) => !isChecked(opening) && (opening.captureConfidence === 'low' || opening.captureConfidence === 'medium'))
    .sort((a, b) => Number(b.opening.captureConfidence === 'low') - Number(a.opening.captureConfidence === 'low')
      || b.opening.width - a.opening.width || a.index - b.index)
    .map(({ opening }) => ({ id: opening.id, level: opening.captureConfidence as Exclude<OpeningCaptureConfidence, 'high'> }));
}

type OuterOpening = Pick<CapturedOpening, 'type' | 'wallIndex' | 'width' | 'height' | 'offset' | 'sillHeight' | 'swing' | 'kind'> & { id?: string };

/** P3-2g-i R8: the room fields `validateStructures` needs; the floor and ceiling areas default to none. */
export interface StructureCheckRoom {
  floorPolygon: Vec2[]; ceilingHeight: number;
  raisedAreas?: RoomDocument['raisedAreas']; ceilingAreas?: RoomDocument['ceilingAreas']; ceilingFrame?: RoomDocument['ceilingFrame'];
}
// P3-2g-i i3: callers pass the loaded room's raisedAreas and ceilingAreas (headroom under a hanging wall and the
// hidden-by-ceiling note depend on them); only a caller without a loaded room leaves them out.
export const structureCheckRoom = (room: StructureCheckRoom) => ({
  ceilingHeight: room.ceilingHeight, raisedAreas: room.raisedAreas ?? [], ceilingAreas: room.ceilingAreas ?? [], ceilingFrame: room.ceilingFrame,
});

const engineOpenings = (openings: readonly OuterOpening[]) => openings.map((opening, i) => ({
  ...opening, id: opening.id ?? `draft-${i}`, sillHeight: opening.sillHeight ?? 0, swing: opening.swing ?? 'NONE',
})) as Parameters<typeof validateStructures>[0]['openings'];

/**
 * §12 item 7: the scene-engine checks the API runs on a PATCH that sends `structures` and `structureOpenings`, against
 * the sheet's draft (outer openings included, for the doors and windows a wall may cover).
 */
export function interiorDraftIssues(
  room: StructureCheckRoom, openings: readonly OuterOpening[],
  structures: readonly RoomStructure[], structureOpenings: readonly StructureOpening[],
): { structures: StructureIssue[]; openings: StructureOpeningIssue[] } {
  return {
    structures: validateStructures({ floorPolygon: room.floorPolygon, ...structureCheckRoom(room), openings: engineOpenings(openings), structures: [...structures] }),
    openings: validateStructureOpenings({ ceilingHeight: room.ceilingHeight, structures: [...structures], structureOpenings: [...structureOpenings] }),
  };
}

/** The PATCH `structureOpenings`: ids re-sent (finishes stay attached), a kind only when it fits, never the confidence. */
export function structureOpeningsPatchBody(structureOpenings: readonly StructureOpening[]) {
  return structureOpenings.map((opening) => ({
    id: opening.id, structureId: opening.structureId, type: opening.type, width: opening.width, height: opening.height,
    sillHeight: opening.sillHeight ?? 0, offset: opening.offset, swing: opening.swing ?? 'NONE',
    ...(opening.kind && kindAllowed(opening.kind, opening.type) ? { kind: opening.kind } : {}),
  }));
}

/**
 * The PATCH `structures`: each stored structure as it is, ids kept (stored verbatim, §12 A1). P3-2g-i R3/I4: it is spread,
 * not rebuilt from a key list, so a field such as `drop` survives a save; a structure without `drop` (the switch was
 * turned off) sends none.
 */
export function structuresPatchBody(structures: readonly RoomStructure[]) {
  return structures.map((structure) => {
    const body = { ...structure };
    if (body.drop === undefined) delete body.drop;
    return body;
  });
}

/* ---------------------------------------------------------------------------------------------------------------
 * P3-2g-i (i3): walls hanging from the ceiling.
 * ------------------------------------------------------------------------------------------------------------- */

/** The drop stepper, whole centimetres: 10–90 cm in 5 cm steps, 40 cm to start. */
export const DROP_STEP_CM = 5;
export const MIN_DROP_CM = Math.round(HANGING_DROP_LIMITS.min * 100);
export const MAX_DROP_CM = Math.round(HANGING_DROP_LIMITS.max * 100);
export const DEFAULT_DROP_CM = 40;

/**
 * R1: the largest drop (whole 5 cm steps, at most 90 cm) that keeps `h − drop − highest raised floor under the wall ≥ 1.80 m`.
 * The raised floor is the highest area whose outline (`areaOutline`) overlaps the wall's footprint; without a wall yet,
 * the highest raised area of the room. Below the 10 cm minimum there is no valid drop (the result is under `MIN_DROP_CM`).
 */
export function maxDropCm(room: Pick<StructureCheckRoom, 'ceilingHeight' | 'raisedAreas'>, wall?: Pick<RoomStructure, 'x' | 'z' | 'width' | 'depth' | 'rotationY' | 'shape'> | null): number {
  const corners = wall ? structureCorners(wall as RoomStructure) : null;
  const floor = (room.raisedAreas ?? []).reduce((max, area) =>
    area.elevation > max && (!corners || convexPolygonsOverlap(corners, areaOutline(area))) ? area.elevation : max, 0);
  const headroom = room.ceilingHeight - MIN_HEADROOM - floor;
  return Math.min(MAX_DROP_CM, Math.floor((headroom * 100 + 1e-6) / DROP_STEP_CM) * DROP_STEP_CM);
}

/** The wall with a `drop` of `cm`, or without any when `cm` is null (the switch is off: `drop` is removed explicitly). */
export function withDrop(wall: RoomStructure, cm: number | null): RoomStructure {
  const { drop: _drop, ...rest } = wall;
  return cm === null ? rest : { ...rest, drop: Math.round(cm) / 100 };
}

/** Wall rows: the drop in whole centimetres, or null for a wall that does not hang. */
export const dropCmOf = (wall: Pick<RoomStructure, 'kind' | 'drop'>): number | null => isHangingWall(wall) ? Math.round(wall.drop! * 100) : null;

/* ---------------------------------------------------------------------------------------------------------------
 * P3-2g-f part B (f3): add an interior wall from two taps (§5 with §12 items 2–4).
 * ------------------------------------------------------------------------------------------------------------- */

/** §5: a new wall is 0.10 m thick (as in 2g) and at least 0.30 m long. */
export const NEW_WALL_THICKNESS = DEFAULT_INTERIOR_WALL_THICKNESS;
export const MIN_NEW_WALL = 0.3;
/** An end within 2 mm of a room wall's line counts as on it (`wallAttachmentOf` reads 3 mm). */
const ON_LINE = 0.002;
/** Square to a room wall: as `wallAttachmentOf` reads it. */
const SQUARE_COS = 1 - 1e-4;
const DIRECTION_SNAP = (3 * Math.PI) / 180;
const EPS = 1e-9;

type P = Vec2;
const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1]];
const add = (a: P, b: P, t = 1): P => [a[0] + b[0] * t, a[1] + b[1] * t];
const dot = (a: P, b: P) => a[0] * b[0] + a[1] * b[1];
const cross = (a: P, b: P) => a[0] * b[1] - a[1] * b[0];
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** §5 snap distance: `min(0.15, max(0.05, 8·mpp))` metres, `mpp` the plan's metres per screen point. */
export function snapTolerance(metresPerPoint: number): number {
  return Math.min(0.15, Math.max(0.05, 8 * (Number.isFinite(metresPerPoint) ? metresPerPoint : 0)));
}

/** A segment an end snaps onto: a room wall or an interior wall's centre line. */
export interface SnapLine { a: Vec2; b: Vec2 }
/** A marked end: the point, and the line it was snapped onto (the direction snap keeps it there). */
export interface MarkedEnd { point: Vec2; snap: 'wall' | 'corner' | null; line?: SnapLine }

/** The room walls (zero-length ones left out) and the interior walls' centre lines, apart. */
function snapLines(polygon: readonly Vec2[], structures: readonly RoomStructure[]): { outer: SnapLine[]; inner: SnapLine[] } {
  const outer = wallsOf(ensureCounterClockwise(polygon)).filter((wall) => wall.length > EPS).map((wall) => ({ a: wall.start, b: wall.end }));
  const inner = structures.filter((structure) => structure.kind === 'WALL').map((structure) => {
    const axis = interiorWallAxis(structure);
    return { a: axis.start, b: add(axis.start, axis.dir, axis.length) };
  });
  return { outer, inner };
}
function footOn(line: SnapLine, point: Vec2): Vec2 {
  const d = sub(line.b, line.a);
  const length2 = dot(d, d);
  const t = length2 > EPS ? clamp(dot(sub(point, line.a), d) / length2, 0, 1) : 0;
  return add(line.a, d, t);
}
const distance = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/**
 * §5 snapping, steps 1–2: an end within the snap distance of a room wall or an interior wall's line goes onto it (the
 * perpendicular foot); within the same distance of a corner (a room corner, or an interior wall's end) it goes there.
 */
export function snapInteriorPoint(polygon: readonly Vec2[], structures: readonly RoomStructure[], raw: Vec2, metresPerPoint: number): MarkedEnd {
  const tolerance = snapTolerance(metresPerPoint);
  const { outer, inner } = snapLines(polygon, structures);
  const lines = [...outer, ...inner];
  const corners = [...polygon.map((corner): Vec2 => [corner[0], corner[1]]), ...inner.flatMap((line) => [line.a, line.b])];
  const corner = corners.map((point) => ({ point, gap: distance(point, raw) })).filter(({ gap }) => gap <= tolerance + EPS)
    .sort((a, b) => a.gap - b.gap)[0];
  if (corner) return { point: corner.point, snap: 'corner' };
  const line = lines.map((candidate) => ({ line: candidate, foot: footOn(candidate, raw) }))
    .map((entry) => ({ ...entry, gap: distance(entry.foot, raw) })).filter(({ gap }) => gap <= tolerance + EPS)
    .sort((a, b) => a.gap - b.gap)[0];
  return line ? { point: line.foot, snap: 'wall', line: line.line } : { point: raw, snap: null };
}

/**
 * §5 snapping, step 3: the direction from `pivot` to `moving` turns to the nearest multiple of 90° relative to the
 * longest room wall when within 3°. The moving end keeps its distance, or stays on the line it was snapped onto; a
 * corner end is kept (it is already exact).
 */
export function snapDirection(polygon: readonly Vec2[], pivot: Vec2, moving: MarkedEnd): MarkedEnd {
  if (moving.snap === 'corner') return moving;
  const walls = wallsOf(ensureCounterClockwise(polygon));
  const longest = walls.reduce<WallSegment | undefined>((best, wall) => (!best || wall.length > best.length ? wall : best), undefined);
  const v = sub(moving.point, pivot);
  const length = Math.hypot(v[0], v[1]);
  if (!longest || length < EPS) return moving;
  const reference = Math.atan2(longest.dir[1], longest.dir[0]);
  const relative = Math.atan2(v[1], v[0]) - reference;
  const quarter = Math.round(relative / (Math.PI / 2));
  const delta = relative - quarter * (Math.PI / 2);
  if (Math.abs(delta) > DIRECTION_SNAP + EPS || Math.abs(delta) < 1e-12) return moving;
  const angle = reference + quarter * (Math.PI / 2);
  const dir: Vec2 = [Math.cos(angle), Math.sin(angle)];
  if (moving.line) {
    const edge = sub(moving.line.b, moving.line.a);
    const denom = cross(dir, edge);
    if (Math.abs(denom) > 1e-9) {
      const w = sub(moving.line.a, pivot);
      const t = cross(w, edge) / denom, u = cross(w, dir) / denom;
      if (t > 0 && u >= -EPS && u <= 1 + EPS) return { ...moving, point: add(pivot, dir, t) };
    }
    return moving;
  }
  return { ...moving, point: add(pivot, dir, length) };
}

/** The room walls an end lies on (within 2 mm of the line, inside the segment). */
function wallsAt(walls: readonly WallSegment[], point: Vec2): WallSegment[] {
  return walls.filter((wall) => wall.length > EPS && Math.abs(dot(sub(point, wall.start), wall.inwardNormal)) <= ON_LINE
    && dot(sub(point, wall.start), wall.dir) >= -ON_LINE && dot(sub(point, wall.start), wall.dir) <= wall.length + ON_LINE);
}

/**
 * §5 result, §12 item 2: the WALL structure between the marked ends, 0.10 m thick. An end on a room wall it meets
 * square is built with `interiorWallFromAttachment` (kept clear of the corner by half the thickness), so
 * `wallAttachmentOf` / `reanchorStructures` keep it attached when the room is reshaped; the start end first, else the
 * far end as a `flipped` attachment, so the local −X end is always the first mark. An end that meets a room wall at an
 * angle gets the capture's corner trim (`trimOf`, with the 2 mm inset); any other end is used as marked
 * (`structureOf`). Null for coincident ends or nothing left after the trims.
 */
export function newInteriorWall(
  polygon: readonly Vec2[], start: Vec2, end: Vec2, id: string, thickness = NEW_WALL_THICKNESS, dropCm: number | null = null,
): RoomStructure | null {
  const wall = builtInteriorWall(polygon, start, end, id, thickness);
  return wall && dropCm !== null ? withDrop(wall, dropCm) : wall;
}

function builtInteriorWall(polygon: readonly Vec2[], start: Vec2, end: Vec2, id: string, thickness: number): RoomStructure | null {
  const walls = wallsOf(ensureCounterClockwise(polygon));
  const v = sub(end, start);
  const marked = Math.hypot(v[0], v[1]);
  if (!(marked > 1e-6)) return null;
  const dir: Vec2 = [v[0] / marked, v[1] / marked];
  const back: Vec2 = [-dir[0], -dir[1]];
  // A room wall the new wall runs along (an end in a corner lies on both) is not met by that end.
  const met = (on: WallSegment[]) => on.filter((wall) => Math.abs(cross(dir, wall.dir)) > 1e-3);
  const startWalls = met(wallsAt(walls, start)), endWalls = met(wallsAt(walls, end));
  const squareStart = startWalls.find((wall) => dot(dir, wall.inwardNormal) >= SQUARE_COS);
  const squareEnd = endWalls.find((wall) => dot(back, wall.inwardNormal) >= SQUARE_COS);
  // In a corner the end touches two walls: the larger trim keeps the wall's corners inside both.
  const trim = (on: readonly WallSegment[], along: Vec2) => Math.max(0, ...on.map((wall) => trimOf(along, { kind: 'edge', wall }, thickness).total));
  /**
   * An end square to its room wall is rebuilt along that wall's normal `n` (up to 0.8° off the marks): the length is
   * measured along `n` to the far mark, less the far end's trim in that direction, so it neither overshoots the far
   * wall nor drifts sideways.
   */
  const anchored = (wall: WallSegment, at: Vec2, other: Vec2, otherWalls: readonly WallSegment[], flipped: boolean) => {
    const n = wall.inwardNormal;
    const length = dot(sub(other, at), n) - trim(otherWalls.filter((candidate) => dot(n, candidate.inwardNormal) < SQUARE_COS
      && dot([-n[0], -n[1]], candidate.inwardNormal) < SQUARE_COS), n);
    if (!(length > 1e-6)) return null;
    return interiorWallFromAttachment(polygon, {
      wallIndex: wall.index,
      offset: clamp(dot(sub(at, wall.start), wall.dir), thickness / 2, Math.max(thickness / 2, wall.length - thickness / 2)),
      ...(flipped ? { flipped: true as const } : {}),
    }, { length, thickness }, id);
  };
  if (squareStart) return anchored(squareStart, start, end, endWalls, false);
  if (squareEnd) return anchored(squareEnd, end, start, startWalls, true);
  const t0 = trim(startWalls, dir), t1 = trim(endWalls, dir);
  const length = marked - t0 - t1;
  if (!(length > 1e-6)) return null;
  return structureOf(add(start, dir, t0), dir, length, thickness, id);
}

/** §5 length stepper: the end moves along the wall's direction so the marked length becomes `length`. */
export function withMarkedLength(start: Vec2, end: Vec2, length: number): Vec2 {
  const v = sub(end, start);
  const marked = Math.hypot(v[0], v[1]);
  if (!(marked > EPS) || !(length > 0)) return end;
  return add(start, v, length / marked);
}

/** §12 item 4 perpendicular nudge: both ends move `by` metres across the wall's direction (left of start → end). */
export function nudgedMarks(start: Vec2, end: Vec2, by: number): [Vec2, Vec2] {
  const v = sub(end, start);
  const marked = Math.hypot(v[0], v[1]);
  if (!(marked > EPS)) return [start, end];
  const normal: Vec2 = [-v[1] / marked, v[0] / marked];
  return [add(start, normal, by), add(end, normal, by)];
}

/**
 * §12 item 4 side shift, keeping attachments: both ends move `by` metres across the wall; an end that was on a room
 * wall or an interior wall's line (snapped there, or lying on one) is put back on that line along the wall's own
 * direction, so an angled end stays attached and the direction does not change.
 */
export function nudgedEnds(
  polygon: readonly Vec2[], structures: readonly RoomStructure[], ends: readonly [MarkedEnd, MarkedEnd], by: number,
): [MarkedEnd, MarkedEnd] {
  const [a, b] = ends;
  const v = sub(b.point, a.point);
  const marked = Math.hypot(v[0], v[1]);
  if (!(marked > EPS)) return [a, b];
  const dir: Vec2 = [v[0] / marked, v[1] / marked];
  const { outer, inner } = snapLines(polygon, structures);
  const across = (line: SnapLine) => {
    const edge = sub(line.b, line.a);
    const length = Math.hypot(edge[0], edge[1]);
    return length > EPS ? Math.abs(cross(dir, edge)) / length : 0;
  };
  const move = (end: MarkedEnd): MarkedEnd => {
    const shifted = add(end.point, [-dir[1], dir[0]], by);
    const on = end.line ? [end.line] : [...outer, ...inner].filter((line) => distance(footOn(line, end.point), end.point) <= ON_LINE);
    const line = on.filter((candidate) => across(candidate) > 1e-3).sort((p, q) => across(q) - across(p))[0];
    if (!line) return { point: shifted, snap: null };
    const edge = sub(line.b, line.a);
    const t = cross(sub(line.a, shifted), edge) / cross(dir, edge);
    return { point: add(shifted, dir, t), snap: 'wall', line };
  };
  return [move(a), move(b)];
}

export type NewWallReason =
  | 'COUNT' | 'LENGTH' | 'OUTSIDE' | 'CROSSING' | 'ON_WALL' | 'COLUMN' | 'BLOCKS_OPENING' | 'DOOR_SWING' | 'HEADROOM' | 'SIZE' | 'JUNCTION' | 'OPENING';
const CROSS_MARGIN = 0.01;
const ON_WALL_SIN = Math.sin((3 * Math.PI) / 180);
const ON_WALL_OVERLAP = 0.02;

type Bar = Pick<RoomStructure, 'x' | 'z' | 'width' | 'depth' | 'rotationY'>;

/**
 * True when `b` lies along wall `a`, on top of it: within 3°, centre lines closer than `(d1 + d2) / 2 + margin`
 * (footprints touching when `margin` is 0), and more than 2 cm in common along `a`. P3-2g-g B2 uses it with a 4 cm
 * margin for an object built into a wall.
 */
export function lyingOn(a: Bar, b: Bar, margin = 0): boolean {
  const p = interiorWallAxis(a), q = interiorWallAxis(b);
  if (Math.abs(cross(p.dir, q.dir)) > ON_WALL_SIN) return false;
  const mid = add(q.start, q.dir, q.length / 2);
  if (Math.abs(cross(p.dir, sub(mid, p.start))) >= (p.thickness + q.thickness) / 2 + margin) return false;
  const u0 = dot(sub(q.start, p.start), p.dir), u1 = dot(sub(add(q.start, q.dir, q.length), p.start), p.dir);
  return Math.min(p.length, Math.max(u0, u1)) - Math.max(0, Math.min(u0, u1)) > ON_WALL_OVERLAP;
}

/** True when the two walls' centre lines cross through each other's interior (an L or T meeting at an end is fine). */
function crossesThrough(a: RoomStructure, b: RoomStructure): boolean {
  const p = interiorWallAxis(a), q = interiorWallAxis(b);
  const denom = cross(p.dir, q.dir);
  if (Math.abs(denom) < 1e-9) return false;
  const w = sub(q.start, p.start);
  const s = cross(w, q.dir) / denom, u = cross(w, p.dir) / denom;
  const sMargin = q.thickness / 2 + CROSS_MARGIN, uMargin = p.thickness / 2 + CROSS_MARGIN;
  return s > sMargin && s < p.length - sMargin && u > uMargin && u < q.length - uMargin;
}

/**
 * §5 checks (§12 items 3 and A3): why the new wall cannot be applied, in a stable order; empty when it can. The
 * crossing rule is client-only (the API allows L/T junctions); the rest are the scene-engine checks the API runs, on
 * the draft with the new wall, counting only the structure-opening issues the new wall causes.
 */
export function newInteriorWallReasons(
  room: StructureCheckRoom, openings: readonly OuterOpening[],
  structures: readonly RoomStructure[], structureOpenings: readonly StructureOpening[], wall: RoomStructure,
): NewWallReason[] {
  const reasons = new Set<NewWallReason>();
  if (structures.length + 1 > MAX_STRUCTURES) reasons.add('COUNT');
  if (wall.width < MIN_NEW_WALL - 1e-9) reasons.add('LENGTH');
  const next = [...structures, wall];
  for (const issue of validateStructures({ floorPolygon: room.floorPolygon, ...structureCheckRoom(room), openings: engineOpenings(openings), structures: next })) {
    if (issue.code === 'TOO_MANY_STRUCTURES') reasons.add('COUNT');
    else if (issue.structureId !== wall.id) continue;
    else if (issue.code === 'STRUCTURE_OUTSIDE') reasons.add('OUTSIDE');
    else if (issue.code === 'STRUCTURE_BLOCKS_OPENING') reasons.add('BLOCKS_OPENING');
    else if (issue.code === 'STRUCTURE_DOOR_SWING') reasons.add('DOOR_SWING');
    else if (issue.code === 'STRUCTURE_DROP_HEADROOM') reasons.add('HEADROOM');
    else reasons.add('SIZE');
  }
  // P3-2g-i R7: a hanging wall may cross a full wall or a column (and the other way round): the three rules below apply
  // only between two walls that both hang or both stand full height; a column never hangs.
  const hanging = isHangingWall(wall);
  if (structures.some((other) => other.kind === 'WALL' && isHangingWall(other) === hanging && crossesThrough(wall, other))) reasons.add('CROSSING');
  if (structures.some((other) => other.kind === 'WALL' && isHangingWall(other) === hanging && lyingOn(wall, other))) reasons.add('ON_WALL');
  const corners = structureCorners(wall);
  if (!hanging && structures.some((other) => other.kind === 'COLUMN' && convexPolygonsOverlap(corners, structureCorners(other)))) reasons.add('COLUMN');
  const key = (issue: StructureOpeningIssue) => `${issue.openingId}:${issue.code}`;
  const before = new Set(validateStructureOpenings({ ceilingHeight: room.ceilingHeight, structures: [...structures], structureOpenings: [...structureOpenings] }).map(key));
  for (const issue of validateStructureOpenings({ ceilingHeight: room.ceilingHeight, structures: next, structureOpenings: [...structureOpenings] })) {
    if (!before.has(key(issue))) reasons.add(issue.code === 'STRUCTURE_OPENING_JUNCTION' ? 'JUNCTION' : 'OPENING');
  }
  const order: NewWallReason[] = ['COUNT', 'LENGTH', 'OUTSIDE', 'CROSSING', 'ON_WALL', 'COLUMN', 'BLOCKS_OPENING', 'DOOR_SWING', 'HEADROOM', 'SIZE', 'JUNCTION', 'OPENING'];
  return order.filter((reason) => reasons.has(reason));
}

/* ---------------------------------------------------------------------------------------------------------------
 * P3-2g-f part C (f4): turn a captured object that is really a wall into an interior wall (§6 with §12 item 1).
 * ------------------------------------------------------------------------------------------------------------- */

/** §6 / §12 "Also": categories that are often built into a wall (verified in the capture registry). */
export const WALL_CANDIDATE_CATEGORIES: readonly string[] = [
  'kitchen.tall_cabinet', 'storage.cabinet', 'storage.wardrobe', 'storage.shelf', 'storage.bookcase', 'storage.built_in_wardrobe', 'storage.wall_unit',
];
type ObjectFootprint = Pick<CapturedObject, 'category' | 'width' | 'depth' | 'height' | 'position' | 'rotationY'>;

const WALL_DEPTH = { min: 0.1, max: 0.5 } as const;
/** P3-2g-g B2: an object's centre line may be this much further from a wall's than the two half depths and still lie on it. */
const BUILT_IN_MARGIN = 0.04;

/** P3-2g-g B2: the object's footprint as a bar (the longer side as its length, the depth as measured, never clamped). */
function objectBar(object: ObjectFootprint): Bar {
  const turned = object.depth > object.width;
  return {
    x: object.position.x, z: object.position.z, width: turned ? object.depth : object.width, depth: turned ? object.width : object.depth,
    rotationY: object.rotationY + (turned ? Math.PI / 2 : 0),
  };
}

/**
 * P3-2g-g B2/B3 (R14): a visible object whose footprint lies on one of the room's draft WALL structures (scanned, added
 * or made from an object) is built into that wall: a cabinet in the wall, kept as an object. A hidden object (already
 * turned into a wall, or hidden before) is never "built in", so "Eşyayı geri getir" stays reachable.
 */
export function isBuiltIntoWall(object: ObjectFootprint & { visible?: boolean }, structures: readonly RoomStructure[]): boolean {
  if (object.visible === false) return false;
  const bar = objectBar(object);
  return structures.some((structure) => structure.kind === 'WALL' && !isHangingWall(structure) && lyingOn(structure, bar, BUILT_IN_MARGIN));
}

/**
 * §6: a candidate category at least 1.5 m tall (base cabinets, islands and TV units stay out), or any footprint ≥ 0.6 m
 * long, ≥ 1.8 m tall and at most a wall's 0.50 m deep (P3-2g-g B1). Appliances never are (B1), nor an object built into
 * one of `structures` (B2/B3, `isBuiltIntoWall`).
 */
export function isWallCandidate(object: ObjectFootprint & { visible?: boolean }, structures: readonly RoomStructure[] = []): boolean {
  if (object.category === 'appliances' || object.category.startsWith('appliances.')) return false;
  const shaped = (WALL_CANDIDATE_CATEGORIES.includes(object.category) && object.height >= 1.5 - 1e-9)
    || (Math.max(object.width, object.depth) >= 0.6 - 1e-9 && Math.min(object.width, object.depth) <= WALL_DEPTH.max + 1e-9 && object.height >= 1.8 - 1e-9);
  return shaped && !isBuiltIntoWall(object, structures);
}
const MAX_OBJECT_SHIFT = 0.05;
const SHIFT_STEP = 0.01;
/** Issues a 5 cm shift may cure (§12 item 1). */
const SHIFTABLE: readonly NewWallReason[] = ['OUTSIDE', 'BLOCKS_OPENING', 'DOOR_SWING'];

/**
 * §12 item 1: the WALL on an object's footprint, before the shift: centre at the object's centre, the longer side as
 * the length (local X; a deeper-than-wide object turns by +π/2), the shorter one clamped to [0.10, 0.50] m, the yaw
 * snapped parallel or square to a room wall within 3°.
 */
export function wallOnObject(polygon: readonly Vec2[], object: ObjectFootprint, id: string): RoomStructure {
  const turned = object.depth > object.width;
  const width = turned ? object.depth : object.width;
  const depth = clamp(turned ? object.width : object.depth, WALL_DEPTH.min, WALL_DEPTH.max);
  let rotationY = object.rotationY + (turned ? Math.PI / 2 : 0);
  // Local X in world is (cos r, −sin r); its angle is −r.
  const angle = -rotationY;
  let best: number | null = null;
  for (const wall of wallsOf(ensureCounterClockwise(polygon))) {
    if (!(wall.length > EPS)) continue;
    const relative = angle - Math.atan2(wall.dir[1], wall.dir[0]);
    const delta = relative - Math.round(relative / (Math.PI / 2)) * (Math.PI / 2);
    if (Math.abs(delta) <= DIRECTION_SNAP + EPS && (best === null || Math.abs(delta) < Math.abs(best))) best = delta;
  }
  if (best !== null) rotationY += best;
  return { id, kind: 'WALL', shape: 'RECT', x: object.position.x, z: object.position.z, width, depth, rotationY };
}

export type ObjectWallResult = { ok: true; structure: RoomStructure; shifted: number } | { ok: false; reasons: NewWallReason[] };

/**
 * §6 / §12 item 1: the wall for "İç duvar yap". When it pokes outside the room, covers an outer opening or blocks a
 * door swing, it is moved by up to 5 cm (1 cm steps, along and across itself, the smallest move first); when that is
 * not enough it is refused with the reasons. Then the part B checks (`newInteriorWallReasons`) decide.
 */
export function wallFromObject(
  room: StructureCheckRoom, openings: readonly OuterOpening[],
  structures: readonly RoomStructure[], structureOpenings: readonly StructureOpening[], object: ObjectFootprint, id: string,
): ObjectWallResult {
  const base = wallOnObject(room.floorPolygon, object, id);
  const reasonsOf = (wall: RoomStructure) => newInteriorWallReasons(room, openings, structures, structureOpenings, wall);
  const first = reasonsOf(base);
  if (!first.some((reason) => SHIFTABLE.includes(reason))) return first.length ? { ok: false, reasons: first } : { ok: true, structure: base, shifted: 0 };
  const axis = interiorWallAxis(base);
  const directions: Vec2[] = [axis.normal, [-axis.normal[0], -axis.normal[1]], axis.dir, [-axis.dir[0], -axis.dir[1]]];
  const diagonal = Math.SQRT1_2;
  directions.push(...[[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([a, b]): Vec2 => [
    (axis.normal[0] * a! + axis.dir[0] * b!) * diagonal, (axis.normal[1] * a! + axis.dir[1] * b!) * diagonal]));
  for (let step = 1; step * SHIFT_STEP <= MAX_OBJECT_SHIFT + EPS; step++) {
    for (const direction of directions) {
      const by = step * SHIFT_STEP;
      const moved = { ...base, x: base.x + direction[0] * by, z: base.z + direction[1] * by };
      if (!reasonsOf(moved).length) return { ok: true, structure: moved, shifted: by };
    }
  }
  return { ok: false, reasons: first };
}
