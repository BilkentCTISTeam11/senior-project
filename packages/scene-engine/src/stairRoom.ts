import { toCaptureKey } from '@keyif/scene-schema';
import type { HomePlanInput, HomePlanSpace } from './homePlan';

/**
 * P3-6k: where may a stair start? A stair's LOWER space is a stair room: its kind is `STAIR_HALL`, or RoomPlan saw a stair
 * in it (a visible captured object whose capture key is `structure.stairs`). The upper space is not restricted.
 *
 * The server derives `room.hasCapturedStairs` from the room document (the home read does not carry the captured
 * objects); an absent flag counts as "no captured stairs".
 */
export interface StairRoomSpace {
  kind: string;
  room: { hasCapturedStairs?: boolean };
}

/** True when the space may be the lower end of a stair. */
export function stairRoomEligible(space: StairRoomSpace | null | undefined): boolean {
  return !!space && (space.kind === 'STAIR_HALL' || space.room.hasCapturedStairs === true);
}

/**
 * Does a room hold a captured stair? The category is resolved like every captured record (`toCaptureKey`): a RoomPlan
 * label (`stairs`) and the registry key (`structure.stairs`) both count; `structure.step` does not. A hidden object
 * (the user deleted it, or it became a raised floor level) does not count.
 */
export function hasCapturedStairs(objects: readonly unknown[]): boolean {
  return objects.some((item) => {
    if (typeof item !== 'object' || item === null) return false;
    const o = item as { category?: unknown; rawCategory?: unknown; visible?: unknown };
    if (typeof o.category !== 'string' || o.visible === false) return false;
    const raw = typeof o.rawCategory === 'string' ? o.rawCategory : undefined;
    return toCaptureKey(o.category, undefined, raw) === 'structure.stairs';
  });
}

const finite = (n: number) => Number.isFinite(n);
const usable = (s: HomePlanSpace): boolean =>
  (s as { placed?: boolean }).placed !== false && !s.room.invalid && s.room.floorPolygon.length >= 3 && finite(s.elevation);

/**
 * The two spaces "Merdiven ekle" starts with (pure). The lower space is the first usable stair room (kind STAIR_HALL
 * first, then a room with a captured stair), by level, preferring one no STAIR connection starts in yet; without any
 * stair room it is the first usable room of the lowest level (the editor then shows the "no stair here" error and the
 * "make it a stair room" button). The upper space is a usable room of the next level up that has one, a stair room first.
 * Levels are ordered by elevation, then `sortOrder`.
 */
export function defaultStairSpaces(ctx: HomePlanInput): { lowerSpaceId: string | null; upperSpaceId: string | null } {
  const levels = [...ctx.levels].sort((a, b) => a.elevation - b.elevation || a.sortOrder - b.sortOrder);
  const rooms = (levelId: string) => ctx.spaces.filter((s) => s.levelId === levelId && usable(s));
  const withRooms = levels.filter((l) => rooms(l.id).length > 0);
  // A stair needs a level above its lower space.
  const lowerLevels = withRooms.slice(0, -1);
  const rank = (s: HomePlanSpace) => (s.kind === 'STAIR_HALL' ? 0 : 1);
  const startsIn = new Set(ctx.connections.filter((c) => c.kind === 'STAIR').map((c) => c.spaceAId));
  const eligible = lowerLevels.flatMap((l) => rooms(l.id).filter(stairRoomEligible).sort((a, b) => rank(a) - rank(b)));
  const lower = eligible.find((s) => !startsIn.has(s.id)) ?? eligible[0] ?? (withRooms[0] ? rooms(withRooms[0].id).sort((a, b) => rank(a) - rank(b))[0] : undefined);
  if (!lower) return { lowerSpaceId: null, upperSpaceId: null };
  const at = withRooms.findIndex((l) => l.id === lower.levelId);
  const next = at >= 0 ? withRooms[at + 1] : undefined;
  const upper = next ? (rooms(next.id).sort((a, b) => rank(a) - rank(b) || Number(b.room.hasCapturedStairs === true) - Number(a.room.hasCapturedStairs === true))[0] ?? null) : null;
  return { lowerSpaceId: lower.id, upperSpaceId: upper?.id ?? null };
}
