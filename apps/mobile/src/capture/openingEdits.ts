import { effectiveOpeningKind, type OpeningKind } from '@keyif/scene-schema';
import { capturedWalls, validateCapturedOpenings } from '../rooms/configurator';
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

/** The two add buttons of P3-2f §5.3: a door, or part of the wall turned into a passage. */
export type AddMode = 'opening' | 'passage';
const MIN_WIDTH = 0.3;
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
 */
export function newReviewOpening(
  input: Pick<CaptureRoomInput, 'floorPolygon' | 'ceilingHeight'>, openings: readonly Pick<CapturedOpening, 'wallIndex' | 'offset' | 'width'>[],
  wallIndex: number, mode: AddMode, along?: number,
): CapturedOpening | null {
  const wall = capturedWalls(input.floorPolygon)[wallIndex];
  if (!wall) return null;
  const type: CapturedOpening['type'] = mode === 'passage' ? 'OPENING' : 'DOOR';
  const size = defaultOpeningSize(type, wall.length, input.ceilingHeight);
  const offset = placeOnWall(input.floorPolygon, openings, wallIndex, size.width, along);
  if (offset === null) return null;
  return { wallIndex, type, kind: mode === 'passage' ? 'PASSAGE' : 'DOOR', ...size, offset, swing: 'NONE' };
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
