import type { HomeSummary } from './homes.api';
import type { RoomView } from './rooms.api';

/** P3-3b: web copy of the mobile `groupRoomsByHome` (P3-2e R3). */
export interface HomeSection {
  home: HomeSummary;
  rooms: RoomView[];
}
export interface RoomGroups {
  sections: HomeSection[];
  /** Rooms of one-space homes, legacy rooms and everything the homes list does not cover, in the original order. */
  plain: RoomView[];
}

/**
 * A home with more than one space is a section (membership by `room.homeId`, rooms by name, most recently updated
 * home first). Everything else stays plain. With no homes list (loading or failed) every room is plain.
 */
export function groupRoomsByHome(rooms: readonly RoomView[], homes: readonly HomeSummary[] | undefined, locale?: string): RoomGroups {
  const multi = new Map((homes ?? []).filter((home) => home.spaceCount > 1).map((home) => [home.id, home] as const));
  const byHome = new Map<string, RoomView[]>();
  const plain: RoomView[] = [];
  for (const room of rooms) {
    const home = room.homeId ? multi.get(room.homeId) : undefined;
    if (!home) { plain.push(room); continue; }
    byHome.set(home.id, [...(byHome.get(home.id) ?? []), room]);
  }
  const sections = [...byHome.entries()]
    .map(([id, list]) => ({ home: multi.get(id)!, rooms: [...list].sort((a, b) => a.name.localeCompare(b.name, locale)) }))
    .sort((a, b) => b.home.updatedAt.localeCompare(a.home.updatedAt));
  return { sections, plain };
}
