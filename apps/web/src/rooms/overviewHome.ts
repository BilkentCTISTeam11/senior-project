import { homeDollhouseRooms, homeStairs, isDollhouseDrawable, type DollhouseRooms } from '@keyif/scene-engine';
import type { HomeDetail } from './homes.api';
import { overviewHomeFrom, type OverviewHome } from './overviewStage';

/**
 * The home's extruded rooms, one set per saved version of the home (id + `updatedAt`). The page model and the canvas
 * (`HomeOverview`) both read their rooms from here, so a room the canvas cannot draw (its extrusion fails) is never offered by the
 * page either: there is exactly one "drawable room" rule. Single entry: the page shows one home at a time.
 */
let cached: { home: HomeDetail; rooms: DollhouseRooms } | null = null;
export function overviewRooms(home: HomeDetail): DollhouseRooms {
  // The same saved version: same id and `updatedAt`, and the spaces and levels are the very arrays (react-query keeps them across
  // a refetch that changed nothing). Anything else is extruded again.
  const same = cached && cached.home.id === home.id && cached.home.updatedAt === home.updatedAt && cached.home.spaces === home.spaces && cached.home.levels === home.levels;
  if (!cached || !same) cached = { home, rooms: homeDollhouseRooms(home) };
  return cached.rooms;
}

/**
 * The overview's home model for a page (ids, level elevations, room boxes and stair ends): a page only needs it to read and write
 * the stage (URL on the web page, component state in the embed), to name the parent stage and to list the stairs. Rooms come from
 * `overviewRooms`, the very set `HomeOverview` draws; the stairs are the ones that have a layout.
 */
export function pageOverviewHome(home: HomeDetail, viewAngle: number): OverviewHome {
  const stairs = homeStairs(home, (sp) => isDollhouseDrawable(sp, home.levels))
    .filter((s) => s.layout && s.params && s.lowerLevelId !== null && s.upperLevelId !== null)
    .map((s) => ({ connectionId: s.connectionId, lowerLevelId: s.lowerLevelId!, upperLevelId: s.upperLevelId! }));
  return overviewHomeFrom(overviewRooms(home).rooms, home.levels, stairs, viewAngle);
}
