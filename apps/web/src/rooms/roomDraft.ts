import { Vec2Schema, type RoomOpening, type Vec2 } from '@keyif/scene-schema';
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

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isPoints = (value: unknown) => Array.isArray(value) && value.every((point) => Vec2Schema.safeParse(point).success);
const isOpenings = (value: unknown) => Array.isArray(value) && value.every((opening) => isRecord(opening) && typeof opening.id === 'string' &&
  ['wallIndex', 'width', 'height', 'sillHeight', 'offset'].every((key) => typeof opening[key] === 'number'));

/** Only what the page needs to render: a drawing that is not valid yet is still the person's work. */
function isRoomDraft(value: unknown): value is RoomDraft {
  return isRecord(value) && (value.mode === 'quick' || value.mode === 'freeform') && typeof value.closed === 'boolean' &&
    [value.name, value.ceilingCm, value.widthCm, value.depthCm].every((text) => typeof text === 'string') &&
    isPoints(value.points) && isOpenings(value.quickOpenings) && isOpenings(value.freeformOpenings) &&
    (value.structures === null || (isRecord(value.structures) && Array.isArray(value.structures.items) && value.structures.items.every(isRecord) && isPoints(value.structures.polygon)));
}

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
    const entry = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as { userId?: unknown; draft?: unknown } | null;
    if (!entry) return null;
    if (entry.userId === userId && isRoomDraft(entry.draft)) return entry.draft;
  } catch {
    /* not JSON: removed below, like a wrong shape or another account's entry */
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
