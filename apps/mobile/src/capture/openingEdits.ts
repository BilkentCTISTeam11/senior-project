import { effectiveOpeningKind, type OpeningKind } from '@keyif/scene-schema';
import { capturedWalls, validateCapturedOpenings } from '../rooms/configurator';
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
  const type: CapturedOpening['type'] = kind === 'PASSAGE' ? 'OPENING'
    : kind === 'WINDOW' || kind === 'FIXED_GLAZING' || (kind === 'FOLDING_GLAZING' && position === 'parapet') ? 'WINDOW' : 'DOOR';
  const next = { ...editedOpening(polygon, draft, { type }), kind };
  if (kind === 'SLIDING_DOOR' || kind === 'FOLDING_GLAZING') next.swing = 'NONE';
  if (kind === 'FOLDING_GLAZING') {
    next.sillHeight = position === 'floor' ? 0
      : currentFoldingPosition(draft) === 'parapet' ? draft.sillHeight ?? PARAPET_DEFAULT_SILL : PARAPET_DEFAULT_SILL;
  }
  return next;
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
