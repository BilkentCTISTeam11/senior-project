import { roomPolygonKey, sharedWalls, type DollhouseInput } from '@keyif/scene-engine';
import type { RoomDocument } from '@keyif/scene-schema';

/**
 * LV-8f-4 (spec §13.7): the ids of the room's walls that it shares with a neighbour room of the same home (`sharedWalls` bodies), for
 * `addDesignWallOpening`'s `sharedWallIds` (a hole in one design's wall is solid in the neighbour's view, so such a wall is refused with `WALL_SHARED`).
 *
 * The editor already loads the room's home for the stairs (`useEditorHomeStairs`); it registers that home here (a plain reference, no work). The shared
 * walls are computed on demand, once per home version, only when something asks (the first designed opening). A standalone room (no home) has no
 * neighbours: `undefined`, so nothing is refused. The home's stored polygon of the room must equal the live one (the stale-frame rule of the stairs view),
 * otherwise the wall indices do not match and nothing is claimed.
 */
interface Entry {
  spaceId: string;
  home: DollhouseInput & { updatedAt?: string };
  /** Memo: home version -> wall indices of this room that are shared. */
  memo?: { key: string; indices: ReadonlySet<number> };
}
const entries = new Map<string, Entry>();
const CACHE_MAX = 8;

export function registerEditorHome(roomId: string | null | undefined, spaceId: string | null | undefined, home: (DollhouseInput & { updatedAt?: string }) | undefined): void {
  if (!roomId) return;
  if (!home || !spaceId) {
    entries.delete(roomId);
    return;
  }
  entries.delete(roomId); // re-inserted last: the Map's order is the recency order
  entries.set(roomId, { spaceId, home });
  while (entries.size > CACHE_MAX) entries.delete(entries.keys().next().value as string);
}

/** Test seam. */
export function resetEditorHomes(): void {
  entries.clear();
}

/** Never throws: a failing engine means "no neighbours known" (undefined). */
export function sharedWallIdsOf(roomId: string | null | undefined, room: Pick<RoomDocument, 'floorPolygon' | 'walls'> | null | undefined): ReadonlySet<string> | undefined {
  const entry = roomId ? entries.get(roomId) : undefined;
  if (!entry || !room?.walls) return undefined;
  try {
    const space = entry.home.spaces.find((s) => s.id === entry.spaceId);
    if (!space || roomPolygonKey(space.room.floorPolygon) !== roomPolygonKey(room.floorPolygon)) return undefined;
    const key = `${entry.home.updatedAt ?? ''}|${entry.spaceId}`;
    if (!entry.memo || entry.memo.key !== key || entry.home.updatedAt === undefined) {
      const indices = new Set<number>();
      for (const body of sharedWalls(entry.home).bodies) {
        if (body.a.spaceId === entry.spaceId) indices.add(body.a.wallIndex);
        if (body.b.spaceId === entry.spaceId) indices.add(body.b.wallIndex);
      }
      entry.memo = { key, indices };
    }
    const ids = new Set<string>();
    for (const i of entry.memo.indices) {
      const wall = room.walls[i];
      if (wall) ids.add(wall.id);
    }
    return ids;
  } catch {
    return undefined;
  }
}
