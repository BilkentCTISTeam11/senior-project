import { kindAllowed, type RoomOpening } from '@keyif/scene-schema';
import type { OpeningInput } from '../rooms/rooms.api';

/**
 * The PATCH body of one outer-wall opening (P3-2f §3.4, shared by StyleSheets and, from 2f5, DimensionsTab).
 * `kind` is sent only when it is set and fits the type, so an in-editor type change can never cause
 * OPENING_KIND_INVALID: without it the API keeps the stored kind while it still fits. `captureConfidence` is
 * never sent (the API keeps the stored value by id).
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
    ...(o.kind && kindAllowed(o.kind, o.type) ? { kind: o.kind } : {}),
  };
}
