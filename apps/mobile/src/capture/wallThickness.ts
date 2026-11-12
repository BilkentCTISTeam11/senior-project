import {
  convexPolygonsOverlap, interiorWallAxis, isHangingWall, STRUCTURE_LIMITS, structureCorners, validateStructureOpenings, validateStructures,
  type StructureIssue, type StructureOpeningIssue,
} from '@keyif/scene-engine';
import type { RoomStructure, StructureOpening, Vec2 } from '@keyif/scene-schema';
import {
  dropCmOf, lyingOn, MAX_DROP_CM, maxDropCm, MIN_DROP_CM, newInteriorWallReasons, structureCheckRoom, withDrop, type NewWallReason,
  type StructureCheckRoom,
} from './interiorWallEdits';
import type { CapturedOpening } from './openingEdits';

/**
 * P3-2g-h B4 (§10 R8): the manual thickness of an existing interior wall in the home openings sheet. One face stays
 * where it is ("Sabit yüz"), the other moves with the thickness; the wall's length, direction and its openings' offsets
 * never change (the centre moves only across the wall). Walls whose end meets the moved face (a T or an L) follow it.
 */

/** Face 1 is the face on the wall's local +Z side (`interiorWallAxis(...).normal`, `interiorWallFaces`' first), face 2 the other. */
export type WallFace = 1 | 2;
export const MIN_THICKNESS_CM = Math.round(STRUCTURE_LIMITS.WALL.minDepth * 100);
export const MAX_THICKNESS_CM = Math.round(STRUCTURE_LIMITS.WALL.maxDepth * 100);
export const THICKNESS_STEPS = [-5, -1, 1, 5] as const;

const sideOf = (face: WallFace) => (face === 1 ? 1 : -1);
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];

/** The polygon's area centroid (the mean of its corners when it has no area). */
export function polygonCentroid(polygon: readonly Vec2[]): Vec2 {
  let area = 0, cx = 0, cz = 0;
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length]!;
    const f = a[0] * b[1] - b[0] * a[1];
    area += f; cx += (a[0] + b[0]) * f; cz += (a[1] + b[1]) * f;
  });
  if (Math.abs(area) < 1e-9) {
    const n = Math.max(1, polygon.length);
    return [polygon.reduce((s, p) => s + p[0], 0) / n, polygon.reduce((s, p) => s + p[1], 0) / n];
  }
  return [cx / (3 * area), cz / (3 * area)];
}

/** R8: in a saved room the default fixed face is the one looking toward the room's centroid (face 1 on a tie). */
export function defaultFixedFace(polygon: readonly Vec2[], wall: Pick<RoomStructure, 'x' | 'z' | 'width' | 'depth' | 'rotationY'>): WallFace {
  const axis = interiorWallAxis(wall);
  return dot(sub(polygonCentroid(polygon), [wall.x, wall.z]), axis.normal) >= 0 ? 1 : 2;
}

/** The line of a face, from the wall's local −X end to its +X end (the plan draws the fixed one). */
export function wallFaceLine(wall: Pick<RoomStructure, 'x' | 'z' | 'width' | 'depth' | 'rotationY'>, face: WallFace): [Vec2, Vec2] {
  const axis = interiorWallAxis(wall);
  const side = (sideOf(face) * axis.thickness) / 2;
  const at = (along: number): Vec2 => [axis.start[0] + axis.dir[0] * along + axis.normal[0] * side, axis.start[1] + axis.dir[1] * along + axis.normal[1] * side];
  return [at(0), at(axis.length)];
}

/** The thickness after a step, whole centimetres within 5–50 cm; null when it would not change (at a limit). */
export function steppedThicknessCm(depth: number, stepCm: number): number | null {
  const current = Math.round(depth * 100);
  const next = Math.min(MAX_THICKNESS_CM, Math.max(MIN_THICKNESS_CM, current + stepCm));
  return Math.abs(next / 100 - depth) < 1e-9 ? null : next;
}

/** The wall at `depth` with `face` kept in place: only the centre moves, across the wall. */
export function withThickness<T extends Pick<RoomStructure, 'x' | 'z' | 'width' | 'depth' | 'rotationY'>>(wall: T, depth: number, face: WallFace): T {
  const { normal } = interiorWallAxis(wall);
  const shift = (sideOf(face) * (wall.depth - depth)) / 2;
  return { ...wall, depth, x: wall.x + normal[0] * shift, z: wall.z + normal[1] * shift };
}

/** A T/L end counts as on the moved face within 3 cm of it; a T from the moved side also up to half the thickness inside. */
const TEE_OUTSIDE = 0.03;
/** Square to the edited wall within 5° (the 2026-11-01 salon's S2 is 3° off S1). */
const TEE_COS = Math.cos((5 * Math.PI) / 180);
const TEE_ALONG_MARGIN = 0.01;

/**
 * R8: walls whose end meets the moved face follow it, so a T keeps its join (a thinner wall would leave a gap, a
 * thicker one bury the end). `reanchorStructures` only re-attaches walls to the room's outline, so this is the
 * interior-to-interior counterpart: the end keeps its distance to the moved face, the other end stays, and when the
 * moved end is the wall's local −X end its openings' offsets move with it so they stay where they were. A wall from
 * the fixed side whose end would poke out of the thinner wall (a join at the centre line) is pulled back to the new
 * moved face.
 */
export function retrimmedTees(
  structures: readonly RoomStructure[], structureOpenings: readonly StructureOpening[], before: RoomStructure, after: RoomStructure, face: WallFace,
): { structures: RoomStructure[]; structureOpenings: StructureOpening[]; retrimmed: string[] } {
  const axis = interiorWallAxis(before);
  const moved = -sideOf(face);
  const delta = after.depth - before.depth;
  // Measured along the moved side from the old centre line, as `side` below.
  const newFace = before.depth / 2 + delta;
  const centre: Vec2 = [before.x, before.z];
  const retrimmed: string[] = [];
  const shifts = new Map<string, number>();
  const next = structures.map((other) => {
    if (other.id === before.id || other.kind !== 'WALL' || Math.abs(delta) < 1e-12) return other;
    // P3-2g-i R7: a full wall and a beam do not share a face, so thickening one never moves the other.
    if (isHangingWall(other) !== isHangingWall(before)) return other;
    const o = interiorWallAxis(other);
    const across = dot(o.dir, axis.normal);
    if (Math.abs(across) < TEE_COS) return other;
    const ends: Vec2[] = [o.start, [o.start[0] + o.dir[0] * o.length, o.start[1] + o.dir[1] * o.length]];
    const side = (p: Vec2) => moved * dot(sub(p, centre), axis.normal);
    for (const k of [0, 1] as const) {
      const p = ends[k]!, far = ends[1 - k]!;
      const q = side(p) - before.depth / 2;
      const u = dot(sub(p, axis.start), axis.dir);
      const margin = other.depth / 2 + TEE_ALONG_MARGIN;
      if (u < -margin || u > axis.length + margin) continue;
      // An end on the moved face follows it from either side (an L through the corner); an end inside the wall only
      // when its wall comes from the moved side (a T into it).
      const onFace = Math.abs(q) <= TEE_OUTSIDE + 1e-9;
      const fromMovedSide = side(far) > side(p) && q >= -before.depth / 2 - 1e-9 && q <= TEE_OUTSIDE + 1e-9;
      // An end inside the wall, from the fixed side, that the new moved face no longer covers is pulled back onto it.
      const poking = side(far) < side(p) && Math.abs(side(p)) <= before.depth / 2 + 1e-9 && side(p) > newFace + 1e-9;
      if (!onFace && !fromMovedSide && !poking) continue;
      // How far the end moves toward the moved side: with the face (as far from the new face as from the old one),
      // or back onto the new face. Along the other wall that is `shift / (moved · across)`.
      const shift = onFace || fromMovedSide ? delta : newFace - side(p);
      const tau = (moved * shift) / across;
      const start: Vec2 = k === 0 ? [o.start[0] + o.dir[0] * tau, o.start[1] + o.dir[1] * tau] : o.start;
      const length = k === 0 ? o.length - tau : o.length + tau;
      if (k === 0) shifts.set(other.id, tau);
      retrimmed.push(other.id);
      return { ...other, width: length, x: start[0] + (o.dir[0] * length) / 2, z: start[1] + (o.dir[1] * length) / 2 };
    }
    return other;
  });
  return {
    structures: next,
    structureOpenings: structureOpenings.map((opening) => shifts.has(opening.structureId)
      ? { ...opening, offset: opening.offset - shifts.get(opening.structureId)! } : opening),
    retrimmed,
  };
}

type OuterOpening = Pick<CapturedOpening, 'type' | 'wallIndex' | 'width' | 'height' | 'offset' | 'sillHeight' | 'swing' | 'kind'> & { id?: string };
const engineOpenings = (openings: readonly OuterOpening[]) => openings.map((opening, i) => ({
  ...opening, id: opening.id ?? `draft-${i}`, sillHeight: opening.sillHeight ?? 0, swing: opening.swing ?? 'NONE',
})) as Parameters<typeof validateStructures>[0]['openings'];

/** Why a step was refused: an i18n key under `capture.openings` and its code. */
export interface ThicknessRefusal { group: 'structureReasons' | 'structureOpeningReasons' | 'addWall.reasons'; code: string }
export type ThicknessResult =
  | { ok: true; structures: RoomStructure[]; structureOpenings: StructureOpening[]; depth: number; retrimmed: string[] }
  | { ok: false; reason: ThicknessRefusal };

/**
 * R8: one thickness step on wall `id`, re-validated with the checks the API runs (structures against the room and its
 * outer openings, the interior-wall openings with their junctions) plus the add-wall rules a thicker wall may newly
 * break (lying on another interior wall, covering a column). Only issues the step causes refuse it, so a room that
 * already had one can still be edited; the first new one is the reason, and the draft keeps its previous value.
 */
export function wallThicknessStep(
  room: StructureCheckRoom, openings: readonly OuterOpening[],
  structures: readonly RoomStructure[], structureOpenings: readonly StructureOpening[], id: string, stepCm: number, face: WallFace,
  stored?: { structures: readonly RoomStructure[]; structureOpenings: readonly StructureOpening[] },
): ThicknessResult | null {
  const before = structures.find((structure) => structure.id === id);
  if (!before || before.kind !== 'WALL') return null;
  const cm = steppedThicknessCm(before.depth, stepCm);
  if (cm === null) return null;
  // Back at the stored wall's rounded thickness with its same face in place: the stored wall itself, so the draft
  // matches the loaded room exactly again (a 32.36 cm wall stepped +1 and −1 is 32.36 cm, not 32).
  const original = stored?.structures.find((structure) => structure.id === id);
  const sameFace = !!original && wallFaceLine(original, face).every((point, i) => {
    const mine = wallFaceLine(before, face)[i]!;
    return Math.hypot(point[0] - mine[0], point[1] - mine[1]) < SNAP;
  });
  const after = original && sameFace && Math.round(original.depth * 100) === cm && original.width === before.width && original.rotationY === before.rotationY
    ? original : withThickness(before, cm / 100, face);
  const replaced = structures.map((structure) => structure.id === id ? after : structure);
  const tees = snapped(retrimmedTees(replaced, structureOpenings, before, after, face), stored);
  const outer = engineOpenings(openings);
  const structureKey = (issue: StructureIssue) => `${issue.structureId ?? ''}:${issue.code}`;
  const openingKey = (issue: StructureOpeningIssue) => `${issue.openingId}:${issue.code}`;
  const known = new Set(validateStructures({ floorPolygon: room.floorPolygon, ...structureCheckRoom(room), openings: outer, structures: [...structures] }).map(structureKey));
  const added = validateStructures({ floorPolygon: room.floorPolygon, ...structureCheckRoom(room), openings: outer, structures: tees.structures })
    .find((issue) => !known.has(structureKey(issue)));
  if (added) return { ok: false, reason: { group: 'structureReasons', code: added.code } };
  const knownOpenings = new Set(validateStructureOpenings({ ceilingHeight: room.ceilingHeight, structures: [...structures], structureOpenings: [...structureOpenings] }).map(openingKey));
  const addedOpening = validateStructureOpenings({ ceilingHeight: room.ceilingHeight, structures: tees.structures, structureOpenings: tees.structureOpenings })
    .find((issue) => !knownOpenings.has(openingKey(issue)));
  if (addedOpening) return { ok: false, reason: { group: 'structureOpeningReasons', code: addedOpening.code } };
  // The engine only checks the far end; an offset below 0 (a re-trimmed −X end passing the opening) fails the schema.
  if (tees.structureOpenings.some((opening, i) => opening.offset < -1e-9 && opening !== structureOpenings[i])) {
    return { ok: false, reason: { group: 'structureOpeningReasons', code: 'STRUCTURE_OPENING_FIT' } };
  }
  // Only the edited wall is checked against the others as they were: the walls `retrimmedTees` moved are square to it
  // (never lying on it), and their own changes went through `validateStructures` above.
  const others = structures.filter((structure) => structure.id !== id);
  if (others.some((other) => other.kind === 'WALL' && isHangingWall(other) === isHangingWall(after) && lyingOn(after, other) && !lyingOn(before, other))) {
    return { ok: false, reason: { group: 'addWall.reasons', code: 'ON_WALL' } };
  }
  const columns = isHangingWall(after) ? [] : others.filter((other) => other.kind === 'COLUMN');
  if (columns.some((column) => convexPolygonsOverlap(structureCorners(after), structureCorners(column))
    && !convexPolygonsOverlap(structureCorners(before), structureCorners(column)))) {
    return { ok: false, reason: { group: 'addWall.reasons', code: 'COLUMN' } };
  }
  return { ok: true, structures: tees.structures, structureOpenings: tees.structureOpenings, depth: after.depth, retrimmed: tees.retrimmed };
}

/** Within 1 mm counts as the stored position (rounding after a step and its undo). */
const SNAP = 1e-3;
const near = (a: number, b: number) => Math.abs(a - b) < SNAP;

/** Re-trimmed walls and openings back within 1 mm of their stored values take the stored values exactly. */
function snapped<T extends { structures: RoomStructure[]; structureOpenings: StructureOpening[] }>(
  result: T, stored?: { structures: readonly RoomStructure[]; structureOpenings: readonly StructureOpening[] },
): T {
  if (!stored) return result;
  return {
    ...result,
    structures: result.structures.map((structure) => {
      const original = stored.structures.find((candidate) => candidate.id === structure.id);
      return original && original !== structure && original.rotationY === structure.rotationY
        && [[original.x, structure.x], [original.z, structure.z], [original.width, structure.width], [original.depth, structure.depth]].every(([a, b]) => near(a!, b!))
        ? original : structure;
    }),
    structureOpenings: result.structureOpenings.map((opening) => {
      const original = stored.structureOpenings.find((candidate) => candidate.id === opening.id);
      return original && original !== opening && near(original.offset, opening.offset) && JSON.stringify({ ...original, offset: 0 }) === JSON.stringify({ ...opening, offset: 0 })
        ? original : opening;
    }),
  };
}

/**
 * P3-2e e2 (R4): the height of a saved interior wall in the home openings sheet. `{ stepCm }` moves a hanging wall's
 * drop by ±5 cm within 10 cm to the room's headroom limit (`maxDropCm` over the raised floor under the wall);
 * `{ dropCm: null }` makes it full height again; `{ dropCm: n }` makes a full wall hang `n` cm (clamped to the
 * headroom). Only the wall's `drop` changes: its length, thickness and position stay, so no neighbour is re-trimmed
 * (a full wall and a hanging wall never share a face, `retrimmedTees`). The new wall is checked with the add-wall
 * rules against the list WITHOUT it (`newInteriorWallReasons`, as a new wall of its kind), then against the room's
 * checks; only reasons the change brings refuse it, so a room that already had one can still be edited. A change back
 * to the stored drop returns the stored wall itself, so the draft equals the loaded room again.
 */
export type HeightChange = { stepCm: number } | { dropCm: number | null };
export type HeightResult =
  | { ok: true; structures: RoomStructure[]; structureOpenings: StructureOpening[]; dropCm: number | null }
  | { ok: false; reason: ThicknessRefusal };

export function wallHeightStep(
  room: StructureCheckRoom, openings: readonly OuterOpening[],
  structures: readonly RoomStructure[], structureOpenings: readonly StructureOpening[], id: string, change: HeightChange,
  stored?: { structures: readonly RoomStructure[]; structureOpenings: readonly StructureOpening[] },
): HeightResult | null {
  const before = structures.find((structure) => structure.id === id);
  if (!before || before.kind !== 'WALL') return null;
  const current = dropCmOf(before);
  const limit = Math.min(MAX_DROP_CM, maxDropCm(room, before));
  let target: number | null;
  if ('stepCm' in change) {
    if (current === null) return null;
    target = current + change.stepCm;
    if (target < MIN_DROP_CM || target > Math.max(limit, current)) return null;
  } else if (change.dropCm === null) {
    if (current === null) return null;
    target = null;
  } else {
    if (current !== null) return null;
    // A door or window cannot go in a hanging wall; the wall's own openings would leave their host.
    if (structureOpenings.some((opening) => opening.structureId === id)) return { ok: false, reason: { group: 'addWall.reasons', code: 'OPENING' } };
    if (limit < MIN_DROP_CM) return { ok: false, reason: { group: 'addWall.reasons', code: 'HEADROOM' } };
    target = Math.min(Math.max(Math.round(change.dropCm), MIN_DROP_CM), limit);
  }
  const original = stored?.structures.find((structure) => structure.id === id);
  const after = original && dropCmOf(original) === target && JSON.stringify(withDrop(original, null)) === JSON.stringify(withDrop(before, null))
    ? original : withDrop(before, target);
  const others = structures.filter((structure) => structure.id !== id);
  // COUNT and LENGTH are limits on adding a wall; an existing wall (0.20 m or more) is not subject to them here.
  // Reasons are compared as (code, scope) pairs, the scope being the other wall, outer opening or interior-wall opening
  // involved, so a same-code reason caused by the change (a crossing with another wall) still refuses.
  const keysOf = (wall: RoomStructure): string[] => {
    const run = (list: readonly RoomStructure[], outer: readonly OuterOpening[], inner: readonly StructureOpening[], scope: string, only?: readonly NewWallReason[]) =>
      newInteriorWallReasons(room, outer, list, inner, wall)
        .filter((reason) => reason !== 'COUNT' && reason !== 'LENGTH' && (!only || only.includes(reason))).map((reason) => `${reason}:${scope}`);
    return [
      ...newInteriorWallReasons(room, openings, others, structureOpenings, wall).filter((reason) => reason !== 'COUNT' && reason !== 'LENGTH').map((reason) => `${reason}:`),
      ...others.flatMap((other) => run([other], [], [], `wall ${other.id}`, ['CROSSING', 'ON_WALL', 'COLUMN'])),
      ...openings.flatMap((outer, i) => run(others, [outer], structureOpenings, `outer ${outer.id ?? i}`, ['BLOCKS_OPENING', 'DOOR_SWING'])),
      ...structureOpenings.flatMap((inner) => run(others, openings, [inner], `inner ${inner.id}`, ['OPENING', 'JUNCTION'])),
    ];
  };
  const known = new Set(keysOf(before));
  const added = keysOf(after).find((key) => !known.has(key));
  if (added) return { ok: false, reason: { group: 'addWall.reasons', code: added.split(':')[0]! } };
  return { ok: true, structures: structures.map((structure) => structure.id === id ? after : structure), structureOpenings: [...structureOpenings], dropCm: target };
}

/** The drop stepper's range for a hanging wall: the smallest and the largest drop it may have, or `max` below `min` when no headroom is left. */
export const dropRangeCm = (room: StructureCheckRoom, wall: RoomStructure): { min: number; max: number } =>
  ({ min: MIN_DROP_CM, max: Math.min(MAX_DROP_CM, maxDropCm(room, wall)) });
