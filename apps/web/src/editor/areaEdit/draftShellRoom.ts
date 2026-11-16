import type { RoomDocument } from '@keyif/scene-schema';
import type { PlanRoom } from './areaEditDraft';

/**
 * LV-8b step 4 (spec §1.7): the room the 3D shell draws while the area list is being edited: `room` with the DRAFT's raised /
 * ceiling lists and ceiling frame, i.e. the same areas the plan shows. Only those three fields are taken (the outline, the
 * openings and everything else stay the stored ones). The draft is published on commit / release only, so this runs once per
 * edit, never per pointer move. When the draft's areas equal the stored ones the SAME `room` object comes back, so opening the
 * list does not rebuild the shell.
 */
export function draftAreasOver<R extends Pick<RoomDocument, 'raisedAreas' | 'ceilingAreas' | 'ceilingFrame'>>(room: R, draft: PlanRoom): R {
  if (
    draft.raisedAreas === room.raisedAreas &&
    draft.ceilingAreas === room.ceilingAreas &&
    draft.ceilingFrame === room.ceilingFrame
  )
    return room;
  if (deepEqual(draft.raisedAreas, room.raisedAreas) && deepEqual(draft.ceilingAreas, room.ceilingAreas) && deepEqual(draft.ceilingFrame ?? null, room.ceilingFrame ?? null)) return room;
  return { ...room, raisedAreas: draft.raisedAreas, ceilingAreas: draft.ceilingAreas, ceilingFrame: draft.ceilingFrame };
}

/** Structural equality, independent of key order (a parsed draft and a stored document can order keys differently). */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}
