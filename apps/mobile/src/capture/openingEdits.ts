import { capturedWalls, validateCapturedOpenings } from '../rooms/configurator';
import type { CaptureRoomInput } from './types';

export type CapturedOpening = CaptureRoomInput['openings'][number];
export type OpeningPatch = Partial<CapturedOpening>;
export interface OpeningSplit { doorWidth: number; doorSide: 'start' | 'end' }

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

/** Return the source remainder first, door second to preserve the existing entrance order. */
export function splitCapturedOpening(
  input: Pick<CaptureRoomInput, 'floorPolygon' | 'ceilingHeight'>, original: CapturedOpening, split: OpeningSplit,
): [CapturedOpening, CapturedOpening] | null {
  if (!['WINDOW', 'OPENING'].includes(original.type) || !Number.isFinite(split.doorWidth)
    || !['start', 'end'].includes(split.doorSide) || split.doorWidth < 0.3
    || original.width - split.doorWidth < 0.3 - 1e-9) return null;
  // Decimal subtraction (e.g. 1.2 - 0.9) can be a fraction below the DTO minimum.
  const remainderWidth = Math.max(0.3, original.width - split.doorWidth);
  const remainder: CapturedOpening = {
    ...original, width: remainderWidth, swing: 'NONE',
    sillHeight: original.type === 'OPENING' ? 0 : original.sillHeight,
    offset: original.offset + (split.doorSide === 'start' ? split.doorWidth : 0),
  };
  const door: CapturedOpening = {
    wallIndex: original.wallIndex, type: 'DOOR', width: split.doorWidth,
    height: Math.min(Math.max(original.height, 2), input.ceilingHeight - 0.05),
    sillHeight: 0, swing: 'NONE',
    offset: original.offset + (split.doorSide === 'end' ? remainderWidth : 0),
  };
  if (validateCapturedOpenings(input.floorPolygon, [remainder, door], input.ceilingHeight).some((issue) => issue.blocking)) return null;
  return [remainder, door];
}
