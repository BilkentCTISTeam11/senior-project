import type { Room } from '@keyif/api-client';
import { isDollhouseDrawable, type DollhouseInput } from '@keyif/scene-engine';
import type { HomeConnectionView, HomeDetail, HomeSummary } from './homeCapture.api';

/** P3-2e: pure helpers for My Rooms sections and the home screen. */

/** The API's live-room cap per home (HOME_LIMITS.rooms). */
export const HOME_ROOMS_LIMIT = 30;

export interface HomeSection {
  home: HomeSummary;
  rooms: Room[];
}
export interface RoomGroups {
  sections: HomeSection[];
  /** Rooms of one-space homes, legacy rooms and everything the homes list does not cover, in the original order. */
  plain: Room[];
}

/**
 * R3: a home with more than one space is a section (membership by `Room.homeId`, rooms by name, most recently updated
 * home first). Everything else stays plain. With no homes list (loading or failed) every room is plain.
 */
export function groupRoomsByHome(rooms: readonly Room[], homes: readonly HomeSummary[] | undefined, locale?: string): RoomGroups {
  const multi = new Map((homes ?? []).filter((home) => home.spaceCount > 1).map((home) => [home.id, home] as const));
  const byHome = new Map<string, Room[]>();
  const plain: Room[] = [];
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

/** Shoelace area of a floor polygon, square metres. */
export function polygonArea(polygon: readonly (readonly number[])[]): number {
  let sum = 0;
  for (let i = 0; i < polygon.length; i += 1) {
    const [x1 = 0, y1 = 0] = polygon[i]!;
    const [x2 = 0, y2 = 0] = polygon[(i + 1) % polygon.length]!;
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

/** R6: the connections that touch the space and are not stale. */
export function doorLinkCount(connections: readonly Pick<HomeConnectionView, 'spaceAId' | 'spaceBId' | 'stale'>[], spaceId: string): number {
  return connections.filter((connection) => !connection.stale && (connection.spaceAId === spaceId || connection.spaceBId === spaceId)).length;
}

export interface HomeScreenLevel {
  level: HomeDetail['levels'][number];
  spaces: HomeDetail["spaces"];
}
/** R6: levels by `sortOrder`, each with its spaces (by room name). */
export function levelsWithSpaces(home: Pick<HomeDetail, 'levels' | 'spaces'>, locale?: string): HomeScreenLevel[] {
  return [...home.levels].sort((a, b) => a.sortOrder - b.sortOrder).map((level) => ({
    level,
    spaces: home.spaces.filter((space) => space.levelId === level.id).sort((a, b) => a.room.name.localeCompare(b.room.name, locale)),
  }));
}

/** P3-3c: the 3B view needs at least one space the dollhouse would draw (same rule as `homeDollhouse`). */
export function hasDollhouseRooms(home: HomeDetail): boolean {
  const input = home as unknown as DollhouseInput;
  return input.spaces.some((s) => isDollhouseDrawable(s, input.levels));
}

/** P3-3e C8: placed, valid rooms the 3D view would draw. The home screen opens the overview from two of them up. */
export function dollhouseRoomCount(home: HomeDetail): number {
  const input = home as unknown as DollhouseInput;
  return input.spaces.filter((s) => isDollhouseDrawable(s, input.levels)).length;
}
