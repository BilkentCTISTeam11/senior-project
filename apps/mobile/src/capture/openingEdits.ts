import { footprintCorners, wallsOf } from '@keyif/scene-engine';
import { effectiveOpeningKind, kindAllowed, type OpeningKind, type Vec2 } from '@keyif/scene-schema';
import { capturedWalls, MAX_OPENINGS, validateCapturedOpenings, type CapturedOpeningIssue } from '../rooms/configurator';
import { adjacentOpenings } from './openingReview';
import type { CaptureRoomInput } from './types';

export type CapturedOpening = CaptureRoomInput['openings'][number];
export type OpeningPatch = Partial<CapturedOpening>;
export interface OpeningSplit { doorWidth: number; doorSide: 'start' | 'end' }

/** The picker order of P3-2f §5.2. */
export const OPENING_KINDS = ['DOOR', 'SLIDING_DOOR', 'WINDOW', 'FIXED_GLAZING', 'FOLDING_GLAZING', 'PASSAGE'] as const satisfies readonly OpeningKind[];
export type FoldingPosition = 'floor' | 'parapet';
const PARAPET_MIN_SILL = 0.3;
const PARAPET_DEFAULT_SILL = 0.9;

/** Shared by the draft editor and store, so centering/clamping is identical. */
export function editedOpening(polygon: CaptureRoomInput['floorPolygon'], original: CapturedOpening, patch: OpeningPatch): CapturedOpening {
  const next = { ...original, ...patch };
  if (patch.type === 'DOOR') next.sillHeight = 0;
  if (patch.type === 'WINDOW') next.swing = 'NONE';
  if (patch.type === 'OPENING') { next.swing = 'NONE'; next.sillHeight = 0; }
  const wall = capturedWalls(polygon)[next.wallIndex];
  if (wall && Number.isFinite(next.width) && patch.wallIndex !== undefined && patch.wallIndex !== original.wallIndex) {
    next.offset = Math.max(0, (wall.length - next.width) / 2);
  } else if (wall && Number.isFinite(next.width) && patch.width !== undefined && patch.width !== original.width) {
    next.offset = Math.max(0, Math.min(next.offset, wall.length - next.width));
  }
  return next;
}

/** The folding-glazing position an opening shows first: on a parapet from a 0.30 m sill. */
export function foldingPositionOf(opening: Pick<CapturedOpening, 'type' | 'sillHeight'>): FoldingPosition {
  return opening.type === 'WINDOW' && (opening.sillHeight ?? 0) >= PARAPET_MIN_SILL - 1e-9 ? 'parapet' : 'floor';
}

/** The position folding glazing has now (by type), or would get on switching into it (by sill). */
function currentFoldingPosition(opening: CapturedOpening): FoldingPosition {
  return effectiveOpeningKind(opening) === 'FOLDING_GLAZING' ? opening.type === 'WINDOW' ? 'parapet' : 'floor'
    : foldingPositionOf(opening);
}

/**
 * P3-2f §5.2: a kind sets the type through `editedOpening` (sill and swing reset as for a type change). Sliding doors
 * and folding glazing never swing. Folding glazing stands at floor level (DOOR, sill 0) or on a parapet (WINDOW). The
 * sill rule applies only on switching into folding glazing or onto a parapet: a parapet keeps its current sill, else
 * gets 0.90 m. Already folding glazing, the position follows the type.
 */
export function openingWithKind(
  polygon: CaptureRoomInput['floorPolygon'], draft: CapturedOpening, kind: OpeningKind,
  position: FoldingPosition = currentFoldingPosition(draft),
): CapturedOpening {
  const type = kindType(kind, position);
  const next = { ...editedOpening(polygon, draft, { type }), kind };
  if (kind === 'SLIDING_DOOR' || kind === 'FOLDING_GLAZING') next.swing = 'NONE';
  if (kind === 'FOLDING_GLAZING') {
    next.sillHeight = position === 'floor' ? 0
      : currentFoldingPosition(draft) === 'parapet' ? draft.sillHeight ?? PARAPET_DEFAULT_SILL : PARAPET_DEFAULT_SILL;
  }
  return next;
}

/** The type a kind gives an opening (P3-2f §5.2); folding glazing by its position. */
export function kindType(kind: OpeningKind, position: FoldingPosition = 'floor'): CapturedOpening['type'] {
  return kind === 'PASSAGE' ? 'OPENING'
    : kind === 'WINDOW' || kind === 'FIXED_GLAZING' || (kind === 'FOLDING_GLAZING' && position === 'parapet') ? 'WINDOW' : 'DOOR';
}

/**
 * P3-2f §5.4: an opening linked to another room (a `HomeConnection`) may not become a window kind (Pencere, Sabit cam,
 * Katlanır cam balkon on a parapet) or a passage: the capture layout PUT rebuilds door links from the server openings,
 * and the pair would break. Keeping its current type, or turning it into a door type, is always allowed.
 */
export function breaksConnection(fromType: CapturedOpening['type'], toType: CapturedOpening['type']): boolean {
  return toType !== fromType && toType !== 'DOOR';
}

/** Swing is a choice only for a plain door (P3-2f §5.2). */
export function showsSwing(opening: Pick<CapturedOpening, 'type' | 'kind'>): boolean {
  return opening.type === 'DOOR' && effectiveOpeningKind(opening) === 'DOOR';
}

/**
 * Return the source remainder first, door second to preserve the existing entrance order. Both parts keep the
 * original's outer edges; only the inner edge is new, and the part at the end is measured back from that end. The door
 * part is a DOOR kind, the remainder keeps the original's effective kind, so both count as checked (P3-2f §5.2).
 */
export function splitCapturedOpening(
  input: Pick<CaptureRoomInput, 'floorPolygon' | 'ceilingHeight'>, original: CapturedOpening, split: OpeningSplit,
): [CapturedOpening, CapturedOpening] | null {
  if (!['WINDOW', 'OPENING'].includes(original.type) || !Number.isFinite(split.doorWidth)
    || !['start', 'end'].includes(split.doorSide) || split.doorWidth < 0.3
    || original.width - split.doorWidth < 0.3 - 1e-9) return null;
  const start = original.offset, end = original.offset + original.width;
  // Decimal subtraction (e.g. 1.2 - 0.9) can be a fraction below the DTO minimum; the clamp moves the inner edge by
  // at most 1e-9 m, inside the shared overlap tolerance.
  const startWidth = Math.max(0.3, split.doorSide === 'start' ? split.doorWidth : original.width - split.doorWidth);
  const inner = start + startWidth;
  const endWidth = Math.max(0.3, end - inner);
  const doorSpan = split.doorSide === 'start' ? { offset: start, width: startWidth } : { offset: inner, width: endWidth };
  const remainderSpan = split.doorSide === 'start' ? { offset: inner, width: endWidth } : { offset: start, width: startWidth };
  const remainder: CapturedOpening = {
    ...original, ...remainderSpan, swing: 'NONE', kind: effectiveOpeningKind(original),
    sillHeight: original.type === 'OPENING' ? 0 : original.sillHeight,
  };
  const door: CapturedOpening = {
    wallIndex: original.wallIndex, type: 'DOOR', kind: 'DOOR', ...doorSpan,
    height: Math.min(Math.max(original.height, 2), input.ceilingHeight - 0.05),
    sillHeight: 0, swing: 'NONE',
  };
  if (validateCapturedOpenings(input.floorPolygon, [remainder, door], input.ceilingHeight).some((issue) => issue.blocking)) return null;
  return [remainder, door];
}

/** Which edge stays put when the width changes (P3-2f §5.3); `centre` is the default. */
export type ResizeAnchor = 'start' | 'centre' | 'end';
export const RESIZE_ANCHORS = ['start', 'centre', 'end'] as const satisfies readonly ResizeAnchor[];

/**
 * P3-2f §5.3: the opening `base` resized to `newWidth`, keeping its start edge, centre or end edge. It always starts from
 * `base` (the opening when the editor opened, or after the last wall, offset or anchor change), never from the previous
 * keystroke, so "1,67" → "" → "2,14" equals typing 2,14 at once. The offset is clamped to [0, wallLength − width]; a
 * width above the wall length stays at offset 0 and is a `FIT` error. A partial or empty width keeps the base offset.
 */
export function resizeAnchored<T extends Pick<CapturedOpening, 'offset' | 'width'>>(
  base: T, newWidth: number, anchor: ResizeAnchor, wallLength: number,
): T {
  if (!Number.isFinite(newWidth)) return { ...base, width: newWidth };
  const offset = anchor === 'start' ? base.offset
    : anchor === 'end' ? base.offset + base.width - newWidth : base.offset + (base.width - newWidth) / 2;
  return { ...base, width: newWidth, offset: Number.isFinite(wallLength) ? Math.max(0, Math.min(offset, wallLength - newWidth)) : offset };
}

const roundMm = (value: number) => Math.round(value * 1000) / 1000;
/** Down to millimetres (with float slack), so a merged span never grows past a neighbour, the wall or the ceiling. */
const floorMm = (value: number) => Math.floor(value * 1000 + 1e-6) / 1000;
/** Up to millimetres (with float slack): P3-2h's old start edge, rounded inwards. */
const ceilMm = (value: number) => Math.ceil(value * 1000 - 1e-6) / 1000;

/** The two add buttons of P3-2f §5.3: a door, or part of the wall turned into a passage. */
export type AddMode = 'opening' | 'passage';
/** An opening's minimum width (0.30 m): marks, drags, steppers and the plan's span handles. */
export const MIN_WIDTH = 0.3;
const SPAN_EPSILON = 1e-9;

/** P3-2f §5.3 defaults by type: door 0.90 × min(2.10, ceiling − 0.05); window 1.20 × 1.20 on a 0.90 m sill; passage 0.90 × (ceiling − 0.05). */
export function defaultOpeningSize(type: CapturedOpening['type'], wallLength: number, ceilingHeight: number):
  Pick<CapturedOpening, 'width' | 'height' | 'sillHeight'> {
  if (type === 'WINDOW') return { width: Math.min(1.2, wallLength), height: 1.2, sillHeight: PARAPET_DEFAULT_SILL };
  // Millimetres, as the API stores them (2.6 − 0.05 is 2.5500000000000003 in floating point).
  const belowCeiling = roundMm(ceilingHeight - 0.05);
  return { width: Math.min(0.9, wallLength), height: type === 'OPENING' ? belowCeiling : Math.min(2.1, belowCeiling), sillHeight: 0 };
}

/**
 * Where an opening of `width` goes on wall `wallIndex` without overlapping `others` (touching is fine): centred on
 * `along` and clamped to the wall, else moved to the nearest free spot; without `along`, centred in the largest free
 * span. `null` when nothing fits (P3-2f §5.3).
 */
export function placeOnWall(
  polygon: CaptureRoomInput['floorPolygon'], others: readonly Pick<CapturedOpening, 'wallIndex' | 'offset' | 'width'>[],
  wallIndex: number, width: number, along?: number,
): number | null {
  const length = capturedWalls(polygon)[wallIndex]?.length;
  if (!length || !Number.isFinite(width) || width < MIN_WIDTH - SPAN_EPSILON || width > length + SPAN_EPSILON) return null;
  const free: [number, number][] = [];
  let cursor = 0;
  for (const other of others.filter((o) => o.wallIndex === wallIndex).sort((a, b) => a.offset - b.offset)) {
    if (other.offset > cursor) free.push([cursor, Math.min(other.offset, length)]);
    cursor = Math.max(cursor, other.offset + other.width);
  }
  if (cursor < length) free.push([cursor, length]);
  const fitting = free.filter(([start, end]) => end - start >= width - SPAN_EPSILON);
  if (!fitting.length) return null;
  if (along === undefined || !Number.isFinite(along)) {
    const [start, end] = fitting.reduce((best, span) => span[1] - span[0] > best[1] - best[0] + SPAN_EPSILON ? span : best);
    return Math.max(start, start + (end - start - width) / 2);
  }
  const desired = Math.max(0, Math.min(along - width / 2, length - width));
  const candidates = fitting.map(([start, end]) => Math.max(start, Math.min(desired, end - width)));
  return candidates.reduce((best, offset) => Math.abs(offset - desired) < Math.abs(best - desired) - SPAN_EPSILON ? offset : best);
}

/**
 * P3-2f §5.3: the opening the add flow starts with on wall `wallIndex`: a door (kind Kapı) or, for `passage`, an open
 * passage of ceiling − 0.05 m, placed by `placeOnWall`. `null`: "Bu duvarda yeni açıklığa yer yok."
 * P3-2f6f: an optional `width` (a neighbour's door) is used when it fits a free span there (centred on `along`), else
 * the default width.
 */
export function newReviewOpening(
  input: Pick<CaptureRoomInput, 'floorPolygon' | 'ceilingHeight'>, openings: readonly Pick<CapturedOpening, 'wallIndex' | 'offset' | 'width'>[],
  wallIndex: number, mode: AddMode, along?: number, width?: number,
): CapturedOpening | null {
  const wall = capturedWalls(input.floorPolygon)[wallIndex];
  if (!wall) return null;
  const type: CapturedOpening['type'] = mode === 'passage' ? 'OPENING' : 'DOOR';
  let size = defaultOpeningSize(type, wall.length, input.ceilingHeight);
  let offset: number | null = null;
  if (width !== undefined && Number.isFinite(width)) {
    const wanted = floorMm(width);
    offset = placeOnWall(input.floorPolygon, openings, wallIndex, wanted, along);
    if (offset !== null) size = { ...size, width: wanted };
  }
  offset ??= placeOnWall(input.floorPolygon, openings, wallIndex, size.width, along);
  if (offset === null) return null;
  return { wallIndex, type, kind: mode === 'passage' ? 'PASSAGE' : 'DOOR', ...size, offset, swing: 'NONE' };
}

/**
 * P3-2f6c: whether opening `index` has a blocking issue in `openings` other than an `OVERLAP` with `neighbour` (that
 * overlap is what merging the two resolves). Checked on the list without the neighbour.
 */
export function blockedExceptOverlapWith(
  input: Pick<CaptureRoomInput, 'floorPolygon' | 'ceilingHeight'>, openings: readonly CapturedOpening[], index: number, neighbour: number,
): boolean {
  if (!openings[index] || !openings[neighbour] || index === neighbour) return true;
  const without = openings.filter((_, i) => i !== neighbour);
  const at = neighbour < index ? index - 1 : index;
  return validateCapturedOpenings(input.floorPolygon, without, input.ceilingHeight).some((issue) => issue.blocking && issue.index === at);
}

/**
 * P3-2f6c: the list a merge with the editor's draft starts from: `edited` in place of its opening, found by id, else
 * at index `a` (with `original`, only while `openings[a]` is still that opening). Null when it cannot be placed, or
 * when the draft has a blocking issue other than its overlap with `b`.
 */
export function substituteEditedOpening<T extends CapturedOpening & { id?: string }>(
  input: Pick<CaptureRoomInput, 'floorPolygon' | 'ceilingHeight'>, openings: readonly T[], a: number, b: number, edited: T, original?: T,
): { openings: T[]; index: number } | null {
  const at = edited.id ? openings.findIndex((opening) => opening.id === edited.id)
    : original === undefined || JSON.stringify(openings[a]) === JSON.stringify(original) ? a : -1;
  if (at < 0 || at === b || !openings[at] || !openings[b]) return null;
  const list = openings.map((opening, i) => i === at ? { ...edited } : opening);
  return blockedExceptOverlapWith(input, list, at, b) ? null : { openings: list, index: at };
}

export type MergeResult<T extends CapturedOpening> =
  | { ok: true; openings: T[]; index: number; removed: number; opening: T }
  /** `CONNECTED`: both are linked; `CONNECTED_KIND`: the linked one would become a window or passage (§5.4). */
  | { ok: false; reason: 'NOT_ADJACENT' | 'CONNECTED' | 'CONNECTED_KIND' | 'INVALID' };

/**
 * P3-2f §5.3: merges openings `a` and `b` (neighbours on one wall) into one, at the lower list index:
 * - span from the smaller offset to the larger end; sill = min(sill); height = max(sill + height) − min(sill), with the
 *   top capped at the ceiling;
 * - kind and type of the wider one (ties: the earlier offset), the kind set explicitly (checked); swing NONE;
 * - no RoomPlan `captureConfidence`: a merged opening is drawn in review (§3.2), and its kind is explicit anyway;
 * - width and height rounded down to millimetres, as the API stores them (never past a neighbour or the ceiling);
 * - the lower index's id; with `connectedIds` (home review), the other's id when only that one is linked, and blocked
 *   when both are, or when the linked one would take a window or passage type from the wider one (§5.4);
 * - blocked when the result does not fit the wall, is out of range or overlaps a third opening.
 */
export function mergeReviewOpenings<T extends CapturedOpening & { id?: string }>(
  input: Pick<CaptureRoomInput, 'floorPolygon' | 'ceilingHeight'>, openings: readonly T[], a: number, b: number,
  connectedIds: readonly string[] = [],
): MergeResult<T> {
  const lo = Math.min(a, b), hi = Math.max(a, b);
  const first = openings[lo], second = openings[hi];
  if (!first || !second || lo === hi || !adjacentOpenings(openings, lo).includes(hi)) return { ok: false, reason: 'NOT_ADJACENT' };
  const linked = (opening: T) => !!opening.id && connectedIds.includes(opening.id);
  if (linked(first) && linked(second)) return { ok: false, reason: 'CONNECTED' };
  const wider = second.width > first.width || (second.width === first.width && second.offset < first.offset) ? second : first;
  const start = Math.min(first.offset, second.offset);
  const end = Math.max(first.offset + first.width, second.offset + second.width);
  const sill = Math.min(first.sillHeight ?? 0, second.sillHeight ?? 0);
  const top = Math.min(input.ceilingHeight, Math.max((first.sillHeight ?? 0) + first.height, (second.sillHeight ?? 0) + second.height));
  const { captureConfidence: _confidence, ...base } = first;
  const id = !linked(first) && linked(second) ? second.id : first.id;
  // The linked one's id is kept, so its link stays only while the merged type does not break it (§5.4).
  const kept = linked(first) ? first : linked(second) ? second : null;
  if (kept && breaksConnection(kept.type, wider.type)) return { ok: false, reason: 'CONNECTED_KIND' };
  const opening = {
    ...base, ...(id !== undefined ? { id } : {}), type: wider.type, kind: effectiveOpeningKind(wider),
    offset: start, width: floorMm(end - start), sillHeight: sill, height: floorMm(top - sill), swing: 'NONE',
  } as T;
  const merged = openings.flatMap((value, i) => i === lo ? [opening] : i === hi ? [] : [value]);
  if (validateCapturedOpenings(input.floorPolygon, merged, input.ceilingHeight)
    .some((issue) => issue.blocking && issue.index === lo)) return { ok: false, reason: 'INVALID' };
  return { ok: true, openings: merged, index: lo, removed: hi, opening };
}

/** The object fields the P3-2f6g overlap check reads (a captured object, before or after save). */
export interface OverlapObject {
  id?: string;
  category: string;
  rawCategory?: string;
  width: number;
  depth: number;
  height: number;
  position: { x: number; y: number; z: number };
  rotationY: number;
  visible?: boolean;
}
/** How far in front of the wall a non-swinging opening is checked (m). */
const FRONT_BAND = 0.15;
const OVERLAP_AREA = 0.01;
const OVERLAP_HEIGHT = 0.05;

/** Sutherland–Hodgman: `polygon` clipped to the rectangle [u0, u1] × [v0, v1]. */
function clipToRect(polygon: Vec2[], u0: number, u1: number, v0: number, v1: number): Vec2[] {
  const edges: [(p: Vec2) => number][] = [[(p) => p[0] - u0], [(p) => u1 - p[0]], [(p) => p[1] - v0], [(p) => v1 - p[1]]];
  let out = polygon;
  for (const [inside] of edges) {
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i++) {
      const current = input[i]!, previous = input[(i + input.length - 1) % input.length]!;
      const dc = inside(current), dp = inside(previous);
      if (dc >= 0) {
        if (dp < 0) out.push(lerp(previous, current, dp / (dp - dc)));
        out.push(current);
      } else if (dp >= 0) out.push(lerp(previous, current, dp / (dp - dc)));
    }
    if (!out.length) break;
  }
  return out;
}
const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const shoelace = (polygon: readonly Vec2[]) => Math.abs(polygon.reduce((sum, p, i) => {
  const q = polygon[(i + 1) % polygon.length]!;
  return sum + p[0] * q[1] - q[0] * p[1];
}, 0)) / 2;

/**
 * P3-2f6g: the visible objects an opening may hit, in wall coordinates (u along the wall from its start, v into the
 * room). Each footprint is clipped to the opening's span × [−0.15 m, D], with D = 0.15 m, or the door width for an
 * inward-swinging door (the leaf sweeps that depth). An object counts when the clipped area exceeds 0.01 m² and its
 * height range overlaps the opening's [sill, sill + height] by more than 0.05 m. A warning only, never blocking.
 */
export function objectsAgainstOpening<T extends OverlapObject>(
  polygon: readonly Vec2[], opening: Pick<CapturedOpening, 'type' | 'wallIndex' | 'offset' | 'width' | 'height' | 'sillHeight' | 'swing'>,
  objects: readonly T[],
): T[] {
  const wall = polygon.length >= 3 ? wallsOf(polygon)[opening.wallIndex] : undefined;
  const sill = opening.sillHeight ?? 0;
  if (!wall || !wall.length || ![opening.offset, opening.width, opening.height, sill].every(Number.isFinite)) return [];
  const inward = opening.type === 'DOOR' && (opening.swing ?? 'NONE').startsWith('INWARD');
  const depth = inward ? opening.width : FRONT_BAND;
  const toWall = ([x, z]: Vec2): Vec2 => {
    const dx = x - wall.start[0], dz = z - wall.start[1];
    return [dx * wall.dir[0] + dz * wall.dir[1], dx * wall.inwardNormal[0] + dz * wall.inwardNormal[1]];
  };
  return objects.filter((object) => {
    if (object.visible === false) return false;
    const bottom = object.position.y, top = object.position.y + object.height;
    if (Math.min(top, sill + opening.height) - Math.max(bottom, sill) <= OVERLAP_HEIGHT) return false;
    const quad = footprintCorners({ cx: object.position.x, cz: object.position.z, width: object.width, depth: object.depth, rotationY: object.rotationY }).map(toWall);
    const clipped = clipToRect(quad, opening.offset, opening.offset + opening.width, -FRONT_BAND, depth);
    return clipped.length >= 3 && shoelace(clipped) > OVERLAP_AREA;
  });
}

/**
 * P3-2f7f: the edge-snap distance of mark mode: about 8 screen points at the current zoom, at least 5 cm and at most
 * 10 cm (an unzoomed plan would otherwise pull a tap 15 cm or more).
 */
export function markSnapDistance(metresPerPoint?: number): number {
  return Math.min(0.1, Math.max(0.05, 8 * (Number.isFinite(metresPerPoint) ? metresPerPoint! : 0)));
}

/**
 * P3-2f7f: a marked point on a wall: the 1 cm grid, clamped to the wall, then onto the nearest target (both wall
 * ends and `targets`: other openings' edges, the draft's own edges) within `snapDistance`.
 */
export function markSnap(along: number, wallLength: number, targets: readonly number[], snapDistance: number): number {
  const value = Math.max(0, Math.min(wallLength, Math.round(along * 100) / 100));
  let snapped = value, best = snapDistance + SPAN_EPSILON;
  for (const target of [0, wallLength, ...targets]) {
    const distance = Math.abs(target - value);
    if (Number.isFinite(target) && distance <= best) { best = distance; snapped = target; }
  }
  // A target past the wall (an edge of an opening that does not fit) never moves the mark off it.
  return Math.max(0, Math.min(wallLength, snapped));
}

/**
 * P3-2f7f: the span two marks give (taps may come end-first), snapped by `markSnap`; under 0.30 m it is too narrow.
 * Validated after snapping; the result then goes through the editor's normal checks.
 */
export function markedSpan(
  along1: number, along2: number, wallLength: number, targets: readonly number[], snapDistance: number,
): { ok: true; offset: number; width: number } | { ok: false; reason: 'TOO_NARROW' } {
  const a = markSnap(along1, wallLength, targets, snapDistance), b = markSnap(along2, wallLength, targets, snapDistance);
  const width = roundMm(Math.abs(b - a));
  if (width < MIN_WIDTH - SPAN_EPSILON) return { ok: false, reason: 'TOO_NARROW' };
  return { ok: true, offset: roundMm(Math.min(a, b)), width };
}

/**
 * P3-2f8c: a span dragged on the plan by its start bar, end bar or body. `along` is metres from the wall start with the
 * grab offset already removed (the dragged edge, or for the body the new start edge). `targets` are the other openings'
 * edges on that wall (never the span's own edges); the wall ends are always targets. Each value is rounded to
 * millimetres, then clamped; a span already narrower than 0.30 m keeps its own width as the minimum.
 */
export function dragSpan(
  span: { offset: number; width: number }, target: 'start' | 'end' | 'body', along: number, wallLength: number,
  targets: readonly number[], snapDistance: number,
): { offset: number; width: number } {
  const minWidth = Math.min(MIN_WIDTH, span.width);
  const end = span.offset + span.width;
  if (target === 'start') {
    const max = roundMm(end - minWidth);
    if (max < 0) return { offset: span.offset, width: span.width };
    const start = Math.max(0, Math.min(max, roundMm(markSnap(along, wallLength, targets, snapDistance))));
    return { offset: start, width: roundMm(end - start) };
  }
  if (target === 'end') {
    const min = roundMm(span.offset + minWidth);
    if (min > wallLength) return { offset: span.offset, width: span.width };
    const edge = Math.max(min, Math.min(wallLength, roundMm(markSnap(along, wallLength, targets, snapDistance))));
    return { offset: span.offset, width: roundMm(edge - span.offset) };
  }
  // The body: each edge may snap onto a real target (not the grid); the smaller move wins, a tie goes to the start.
  const nearest = (edge: number): number | null => {
    let best: number | null = null;
    for (const t of [0, wallLength, ...targets]) {
      const delta = t - edge;
      if (Number.isFinite(t) && Math.abs(delta) <= snapDistance + SPAN_EPSILON && (best === null || Math.abs(delta) < Math.abs(best))) best = delta;
    }
    return best;
  };
  const startDelta = nearest(along), endDelta = nearest(along + span.width);
  const delta = startDelta !== null && (endDelta === null || Math.abs(startDelta) <= Math.abs(endDelta)) ? startDelta : endDelta;
  const offset = delta !== null ? along + delta : Math.round(along * 100) / 100;
  return { offset: Math.max(0, Math.min(Math.max(0, wallLength - span.width), roundMm(offset))), width: span.width };
}

/** P3-2h §10 R6: the sill of the glazing beside a reconciled door (floor-standing; one constant pending Q1). */
export const GLAZING_SIDE_SILL = 0;
/** P3-2h §4: on the wide side, what the rest of the old span becomes: fixed glazing, or wall. */
export type ReconcileSides = 'glazing' | 'wall';
/** P3-2h §3: the other side of the link, as `widthMismatches` gives it. */
export interface ReconcileTarget {
  span: { offset: number; width: number };
  type: CapturedOpening['type'];
  kind?: OpeningKind | null;
  height: number;
}
export type ReconcileResult<T extends CapturedOpening> =
  | {
    ok: true; openings: T[];
    /** The changed range `[from, from + count)`: glazing before the door, the door, glazing after it. */
    from: number; count: number; opening: T;
    glazing: number;
    /** Widths (m) of remainders under 0.30 m, left as wall (also with `sides: 'wall'`). */
    wallPieces: number[];
    /** R3: the projected span was shifted into the old span. */
    moved: boolean;
    /** R5: glazing would pass `MAX_OPENINGS`, so the sides became wall. */
    countFallback: boolean;
  }
  | { ok: false; reason: CapturedOpeningIssue['reason'] };

/**
 * P3-2h §5 (§10 R1–R6): opening `index` takes the other side's span. It keeps its id (the link stays live) and is built
 * through `editedOpening`: type DOOR when the other side is a DOOR, else unchanged (R1); height from the other side,
 * sill 0 for a DOOR (R6). Kind (R2, owner decision on review): the other side's effective kind when the other side is
 * a DOOR, else this side's own effective kind, each only when it fits the type (else the type's default); it is set
 * through `openingWithKind`, so a sliding door or folding glazing gets swing NONE.
 * With `sides` (this room is the wide side) the span is first shifted inside the old span (R3). All edges are rounded
 * to millimetres (R4; the old outer edges inwards, so no part grows past the old span), and each remainder ≥ 0.30 m
 * becomes FIXED_GLAZING (`sides: 'glazing'`, sill `GLAZING_SIDE_SILL`, the old height, no id), else wall; the parts
 * store the rounded offsets and widths, so they tile exactly. A result whose parts are blocking is refused (R5), except
 * that glazing past `MAX_OPENINGS` falls back to wall on the sides. Pure.
 */
export function reconcileToSpan<T extends CapturedOpening & { id?: string }>(
  input: Pick<CaptureRoomInput, 'floorPolygon' | 'ceilingHeight'>, openings: readonly T[], index: number,
  target: ReconcileTarget, sides?: ReconcileSides,
): ReconcileResult<T> {
  const old = openings[index];
  if (!old || ![target.span.offset, target.span.width, target.height].every(Number.isFinite)) return { ok: false, reason: 'RANGE' };
  const outerStart = ceilMm(old.offset), outerEnd = floorMm(old.offset + old.width);
  const { width } = target.span;
  let offset = target.span.offset, moved = false;
  if (sides && width <= outerEnd - outerStart + SPAN_EPSILON) {
    const clamped = Math.max(outerStart, Math.min(offset, outerEnd - width));
    moved = Math.abs(clamped - offset) > 0.0005;
    offset = clamped;
  }
  const start = roundMm(offset), end = roundMm(offset + width);
  const type = target.type === 'DOOR' ? 'DOOR' : old.type;
  const wanted = target.type === 'DOOR' ? effectiveOpeningKind({ type: target.type, kind: target.kind ?? null }) : effectiveOpeningKind(old);
  const kind = kindAllowed(wanted, type) ? wanted : effectiveOpeningKind({ type });
  const resized = editedOpening(input.floorPolygon, old, { type, offset: start, width: roundMm(end - start), height: roundMm(target.height) });
  const opening = openingWithKind(input.floorPolygon, resized, kind, type === 'WINDOW' ? 'parapet' : 'floor') as T;
  const remainders: [number, number][] = sides ? [[outerStart, start], [end, outerEnd]] : [];
  const wide = remainders.filter(([a, b]) => roundMm(b - a) >= MIN_WIDTH - SPAN_EPSILON);
  const countFallback = sides === 'glazing' && openings.length + wide.length > MAX_OPENINGS;
  const glass = sides === 'glazing' && !countFallback ? wide : [];
  // Pieces under 0.30 m are named in the status (from half a centimetre, so rounding slack is never one).
  const wallPieces = remainders.filter((piece) => !wide.includes(piece) && piece[1] - piece[0] >= 0.005).map(([a, b]) => roundMm(b - a));
  const glazing = glass.map(([a, b]) => ({
    wallIndex: old.wallIndex, type: 'WINDOW', kind: 'FIXED_GLAZING', offset: a, width: roundMm(b - a),
    height: old.height, sillHeight: GLAZING_SIDE_SILL, swing: 'NONE',
  }) as T);
  const parts = [...glazing.filter((part) => part.offset < start), opening, ...glazing.filter((part) => part.offset >= end)];
  const list = openings.flatMap((value, i) => i === index ? parts : [value]);
  const issue = validateCapturedOpenings(input.floorPolygon, list, input.ceilingHeight)
    .find((candidate) => candidate.blocking && candidate.index >= index && candidate.index < index + parts.length);
  if (issue) return { ok: false, reason: issue.reason };
  return { ok: true, openings: list, from: index, count: parts.length, opening, glazing: glazing.length, wallPieces, moved, countFallback };
}
