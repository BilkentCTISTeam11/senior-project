import { type RoomOpening, type StructureOpening } from '@keyif/scene-schema';
import { type OpeningInput, type StructureOpeningInput } from '../rooms/rooms.api';

/**
 * The PATCH /rooms/:id body of one outer-wall opening. Its id is sent back unchanged, so its scene-level style/colour override
 * and fitted product (keyed by this id) stay attached. Shared by the openings sheet and the AI panel (AI-07 E6f).
 */
export function toOpeningInput(o: RoomOpening): OpeningInput {
  return {
    id: o.id,
    wallIndex: o.wallIndex,
    type: o.type,
    width: o.width,
    height: o.height,
    sillHeight: o.sillHeight,
    offset: o.offset,
    swing: o.swing,
  };
}

/** As `toOpeningInput`, for a door/window in an interior wall (task 50-E). */
export function toStructureOpeningInput(o: StructureOpening): StructureOpeningInput {
  return {
    id: o.id,
    structureId: o.structureId,
    type: o.type,
    width: o.width,
    height: o.height,
    sillHeight: o.sillHeight,
    offset: o.offset,
    swing: o.swing,
  };
}
