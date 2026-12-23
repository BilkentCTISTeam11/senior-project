import { type RoomOpening, type Vec2 } from '@keyif/scene-schema';
import { type DraftStructures } from './aiDraft';

/** Everything the person entered in the room configurator. */
export interface RoomDraft {
  mode: 'quick' | 'freeform';
  name: string;
  ceilingCm: string;
  widthCm: string;
  depthCm: string;
  quickOpenings: RoomOpening[];
  points: Vec2[];
  closed: boolean;
  freeformOpenings: RoomOpening[];
  structures: DraftStructures | null;
}

const KEY = 'keyif.rooms.draft.v1';

/**
 * GENEL-02: a drawing the API refused because the room quota is full, so that looking at the plans or deleting a room does
 * not cost it. Tab-local, and it carries its owner: another account in the same tab never reads it.
 * False when nothing could be kept (no user, storage blocked or full).
 */
export function writeRoomDraft(userId: string | null, draft: RoomDraft): boolean {
  if (!userId) return false;
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ userId, draft }));
    return true;
  } catch {
    return false;
  }
}

export function readRoomDraft(userId: string | null): RoomDraft | null {
  if (!userId) return null;
  try {
    const entry = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as { userId: string; draft: RoomDraft } | null;
    if (!entry) return null;
    if (entry.userId === userId) return entry.draft;
  } catch {
    /* unreadable: removed below */
  }
  clearRoomDraft();
  return null;
}

export function clearRoomDraft(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* storage may be blocked; there is nothing to clear then */
  }
}
