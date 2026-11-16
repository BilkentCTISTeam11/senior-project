import { interiorWallAxis, pointInPolygon, polygonArea, wallsOf } from '@keyif/scene-engine';
import { compensateOriginShift, RoomOpeningSchema, RoomStructureSchema, spaceToHome, StructureOpeningSchema, type RoomOpening, type SpaceKind, type StructureOpening, type Vec2 } from '@keyif/scene-schema';
import type { HomeCaptureChip, HomeCaptureLayoutFile } from './homeCapture';
import type { HomeDetail } from './homeCapture.api';
import { DOOR_MATCH, WIDTH_MISMATCH } from './homeDoors';
import { layoutPlacement, spaceChip, type RoomType } from './homePlacement';
import type { ScanOpeningDescription } from './openingExclusions';
import { conflictReasonsOf, conflictsOf, droppedItemsOf, finalLayoutAcknowledged, sessionEnded, type HomeSessionView } from './homeUploader';
import { interiorOpeningsToCheck } from './interiorWallEdits';
import { openingReviewReasons } from './openingReview';
import type { DroppedOpening } from './types';

/**
 * P3-2f7d: which hint the drop badge shows: a door or passage that found no wall (P3-2g: or whose interior wall could
 * not be kept), did not fit or was covered by a window → "a door or passage was not imported"; only slivers (all TOO_SMALL) → the "thin slivers" text; anything else,
 * and an old ledger without items → the generic text.
 */
export function droppedHintKey(items: readonly DroppedOpening[]): 'openingsDroppedDoor' | 'openingsDropped' | 'openingsDroppedGeneric' {
  if (items.some((item) => (item.type === 'DOOR' || item.type === 'OPENING') && ['NO_WALL', 'INTERIOR_WALL', 'OFF_WALL', 'COVERED'].includes(item.reason))) {
    return 'openingsDroppedDoor';
  }
  return items.length && items.every((item) => item.reason === 'TOO_SMALL') ? 'openingsDropped' : 'openingsDroppedGeneric';
}

/** P3-2 §2.4 review model: rooms grouped by level (lowest first), upload states and badges. Pure. */

export type ReviewBadge = 'unplaced' | 'story' | 'duplicate' | 'estimated' | 'openingsDropped';
export interface ReviewRoom {
  index: number;
  captureKey: string;
  name: string;
  chip: HomeCaptureChip | null;
  state: 'saved' | 'pending' | 'failed';
  error?: string;
  area: number | null;
  badges: ReviewBadge[];
  roomId?: string;
  spaceId?: string;
  levelId?: string;
  /** "Tekrar dene": hidden where a retry cannot help (409 CAPTURE_KEY_CONFLICT). */
  canRetry: boolean;
  /** "Listeden kaldır": only for a room that never reached the server. */
  canDismiss: boolean;
  /** P3-2f §5.4: the saved room's openings, and how many of them the review rule flags. */
  openings: number;
  openingsToCheck: number;
  /** P3-2f6f: RoomPlan openings the import dropped (the `openingsDropped` badge's count). */
  openingsDropped: number;
  /** P3-2f7d: what was dropped and why (sanitised); empty for an old ledger that only has the count. */
  openingsDroppedItems: DroppedOpening[];
  /** M9-2: marks the person placed with "Eşya ekle" that the build fallback left out (`detections.manualDropped` of the ledger note); 0 normally. */
  marksDropped: number;
  /** E22c: scanned openings in conflict that hold the room back until one is left out (home review only). */
  openingConflicts: ScanOpeningDescription[];
  /** The conflict named no scanned entry, so `openingConflicts` lists every scanned opening of the room (a manual mark is involved). */
  openingConflictsAll: boolean;
  /** Why the room is held back, `capture.openings.reasons.*` keys; empty when there is no opening conflict. */
  openingConflictReasons: string[];
  /** P3-2f6f: unlinked doors of neighbouring rooms close to one of this room's walls with no opening there. */
  neighbourDoors: number;
  /** P3-2h §3: linked doors measured at different widths from the two rooms. */
  widthMismatches: number;
  /** P3-5a: the room belongs to a session that adds rooms to an existing home: the server holds it unplaced until the user places it. */
  resumed: boolean;
}
export interface ReviewLevel {
  id: string;
  name: string;
  elevation: number;
  rooms: ReviewRoom[];
}
export interface ReviewModel {
  levels: ReviewLevel[];
  /** Rooms not (yet) in the home: pending, failed, or saved but not loaded. */
  waiting: ReviewRoom[];
  /** Rooms still waiting to be sent (pending). */
  pendingRooms: number;
  /** Rooms that could not be saved (failed, not dismissed) or whose removal failed. */
  failedRooms: number;
  /** A layout PUT that failed for good at the current revision (shown with a retry). */
  layoutError: string | null;
  /** P3-5a: the home this session adds rooms to was deleted: the review asks whether to save the session as a new home. */
  homeGone: boolean;
  doorLinks: number;
  savedRooms: number;
  ended: boolean;
  interrupted: boolean;
  unlocked: boolean;
}

const SAME_LEVEL = 0.5;

/** A server room's openings (`HomeSpaceRoomResponse.openings` are loosely typed); unreadable entries are skipped. */
export function roomOpeningsOf(openings: readonly unknown[]): RoomOpening[] {
  return openings.flatMap((opening) => {
    const parsed = RoomOpeningSchema.safeParse(opening);
    return parsed.success ? [parsed.data] : [];
  });
}

/** P3-2g: a server room's interior-wall openings (absent from an API without P3-2g); unreadable entries are skipped. */
export function roomStructureOpeningsOf(openings: readonly unknown[] | undefined): StructureOpening[] {
  return (openings ?? []).flatMap((opening) => {
    const parsed = StructureOpeningSchema.safeParse(opening);
    return parsed.success ? [parsed.data] : [];
  });
}

/**
 * The ids of a space's openings in a live `HomeConnection` (P3-2f §5.4). A stale connection already lost its link
 * (the API cleared the vanished side), so it protects nothing.
 */
export function connectedOpeningIds(home: Pick<HomeDetail, 'connections'> | undefined, spaceId: string | undefined): string[] {
  if (!home || !spaceId) return [];
  return [...new Set(home.connections.filter((connection) => !connection.stale).flatMap((connection) => [
    ...(connection.spaceAId === spaceId && connection.openingAId ? [connection.openingAId] : []),
    ...(connection.spaceBId === spaceId && connection.openingBId ? [connection.openingBId] : []),
  ]))];
}
const DUPLICATE_SHARE = 0.6;

/** P3-2f6f: a door of another room that may be missing on this room's side. */
export interface NeighbourDoorHint {
  /** This room's wall, metres along it (the other door's centre), and the other door's width. */
  wallIndex: number;
  along: number;
  width: number;
  roomName: string;
}
type Point = [number, number];
const homePoint = (space: Parameters<typeof spaceToHome>[0], elevation: number, local: Point): Point => {
  const point = spaceToHome(space, elevation, local);
  return [point.x, point.z];
};
const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1];

/** P3-2g-d: a space's interior-wall openings as two end points (home frame) and the host direction; unreadable ones skipped. */
function structureDoorFrames(space: Parameters<typeof spaceToHome>[0] & Pick<HomeDetail['spaces'][number], 'room'>, elevation: number):
  { id: string; type: string; width: number; a: Point; b: Point; dir: Point }[] {
  const hosts = new Map((space.room.structures ?? []).flatMap((structure) => {
    const parsed = RoomStructureSchema.safeParse(structure);
    return parsed.success && parsed.data.kind === 'WALL' ? [[parsed.data.id, interiorWallAxis(parsed.data)] as const] : [];
  }));
  return roomStructureOpeningsOf(space.room.structureOpenings).flatMap((opening) => {
    const axis = hosts.get(opening.structureId);
    if (!axis || !(axis.length > 0)) return [];
    const at = (distance: number): Point => homePoint(space, elevation, [axis.start[0] + axis.dir[0] * distance, axis.start[1] + axis.dir[1] * distance]);
    const start = at(0), end = at(axis.length);
    return [{ id: opening.id, type: opening.type, width: opening.width, a: at(opening.offset), b: at(opening.offset + opening.width),
      dir: [(end[0] - start[0]) / axis.length, (end[1] - start[1]) / axis.length] as Point }];
  });
}

/** P3-5a: a session that adds rooms to an existing home and has no group: its rooms are saved unplaced (the user places them by hand). */
const resumedUnplaced = (ledger: Pick<HomeSessionView['ledger'], 'resume'>) => !!ledger.resume && !ledger.resume.group;

/**
 * P3-2f6f: the home's spaces that have a placement: every space except those of this scan's ledger rooms whose layout
 * entry has none (an unplaced room sits at the origin, so its walls would match by chance). Spaces from other scans
 * count as placed, unless the server holds them unplaced (an earlier resumed session). All rooms of a resumed session without a group are
 * unplaced: layout.json describes the session's own frame, but the server stores them at the origin.
 */
export function placedSpaceIds(view: Pick<HomeSessionView, 'ledger' | 'layout'>, home: Pick<HomeDetail, 'spaces'> | undefined): Set<string> {
  const resumed = resumedUnplaced(view.ledger);
  const unplaced = new Set(Object.entries(view.ledger.rooms).flatMap(([index, room]) =>
    room.spaceId && (resumed || !view.layout?.rooms.find((entry) => entry.index === Number(index))?.placement) ? [room.spaceId] : []));
  return new Set((home?.spaces ?? []).filter((space) => (space as { placed?: boolean }).placed !== false).map((space) => space.id).filter((id) => !unplaced.has(id)));
}

/**
 * P3-2f6f: doors (DOOR / OPENING) of other rooms on the same level, in no live connection, whose wall runs along one of
 * this room's walls (parallel, the other wall line within `DOOR_MATCH.centre` at the door centre) with the door centre
 * inside that wall, and where `roomOpenings` (the live draft) has no DOOR / OPENING within ±`DOOR_MATCH.tangential`
 * of it. Every point is taken to the home frame with `spaceToHome` from room-local points; the math is done there.
 */
export function neighbourDoorHints(
  home: Pick<HomeDetail, 'spaces' | 'levels' | 'connections'> | undefined, spaceId: string | undefined,
  roomOpenings: readonly Pick<RoomOpening, 'type' | 'wallIndex' | 'offset' | 'width'>[],
  /** `placedSpaceIds`: this room and the other rooms must be placed; without it every space counts. */
  placed?: ReadonlySet<string>,
): NeighbourDoorHint[] {
  if (placed && spaceId && !placed.has(spaceId)) return [];
  const space = spaceId ? home?.spaces.find((candidate) => candidate.id === spaceId) : undefined;
  const level = space ? home!.levels.find((candidate) => candidate.id === space.levelId) : undefined;
  if (!home || !space || !level || space.room.invalid || space.room.floorPolygon.length < 3) return [];
  const floorY = level.elevation + space.elevation;
  const local = space.room.floorPolygon.map(([x, z]) => [x!, z!] as Point);
  const walls = wallsOf(local).map((wall) => {
    const start = homePoint(space, level.elevation, wall.start), end = homePoint(space, level.elevation, wall.end);
    const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
    return { index: wall.index, start, length, dir: [(end[0] - start[0]) / length, (end[1] - start[1]) / length] as Point };
  }).filter((wall) => wall.length > 0);
  const linked = new Set(home.connections.filter((connection) => !connection.stale)
    .flatMap((connection) => [connection.openingAId, connection.openingBId]).filter((id): id is string => !!id));
  const isDoor = (type: string) => type === 'DOOR' || type === 'OPENING';
  const hints: NeighbourDoorHint[] = [];
  const myStructureDoors = structureDoorFrames(space, level.elevation).filter((door) => isDoor(door.type))
    .map((door) => ({ centre: [(door.a[0] + door.b[0]) / 2, (door.a[1] + door.b[1]) / 2] as Point }));
  for (const other of home.spaces) {
    if (other.id === space.id || other.room.invalid || other.room.floorPolygon.length < 3 || (placed && !placed.has(other.id))) continue;
    const otherLevel = home.levels.find((candidate) => candidate.id === other.levelId);
    if (!otherLevel || Math.abs(otherLevel.elevation + other.elevation - floorY) > DOOR_MATCH.level) continue;
    const polygon = other.room.floorPolygon.map(([x, z]) => [x!, z!] as Point);
    // Outer-wall doors and (P3-2g-d) doors kept on interior walls: each as its two ends and wall direction, home frame.
    const sources: { id: string; type: string; width: number; a: Point; b: Point; otherDir: Point }[] = [];
    for (const opening of roomOpeningsOf(other.room.openings)) {
      const wall = wallsOf(polygon)[opening.wallIndex];
      if (!wall || !(wall.length > 0)) continue;
      const at = (distance: number): Point => homePoint(other, otherLevel.elevation, [wall.start[0] + wall.dir[0] * distance, wall.start[1] + wall.dir[1] * distance]);
      const wallStart = homePoint(other, otherLevel.elevation, wall.start), wallEnd = homePoint(other, otherLevel.elevation, wall.end);
      const otherLength = Math.hypot(wallEnd[0] - wallStart[0], wallEnd[1] - wallStart[1]);
      if (!(otherLength > 0)) continue;
      sources.push({ id: opening.id, type: opening.type, width: opening.width, a: at(opening.offset), b: at(opening.offset + opening.width),
        otherDir: [(wallEnd[0] - wallStart[0]) / otherLength, (wallEnd[1] - wallStart[1]) / otherLength] });
    }
    for (const door of structureDoorFrames(other, otherLevel.elevation)) sources.push({ ...door, otherDir: door.dir });
    for (const { id, type, width, a, b, otherDir } of sources) {
      if (!isDoor(type) || linked.has(id)) continue;
      const centre: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      let best: { hint: NeighbourDoorHint; distance: number; mine: (typeof walls)[number] } | null = null;
      for (const mine of walls) {
        if (Math.abs(dot(mine.dir, otherDir)) <= DOOR_MATCH.parallel) continue;
        const offset = sub(centre, mine.start);
        // The other wall line passes through the door centre: its distance to this wall line, measured there.
        const distance = Math.abs(offset[0] * mine.dir[1] - offset[1] * mine.dir[0]);
        const along = dot(offset, mine.dir);
        if (distance > DOOR_MATCH.centre || along < 0 || along > mine.length) continue;
        if (!best || distance < best.distance) best = { hint: { wallIndex: mine.index, along, width, roomName: other.room.name }, distance, mine };
      }
      if (!best) continue;
      const { wallIndex, along } = best.hint;
      const lo = along - width / 2 - DOOR_MATCH.tangential, hi = along + width / 2 + DOOR_MATCH.tangential;
      const covered = roomOpenings.some((mine) => isDoor(mine.type) && mine.wallIndex === wallIndex
        && mine.offset < hi && mine.offset + mine.width > lo)
        // P3-2g-d: a door kept on this room's own interior wall at the same spot also answers the hint (±0.35 m).
        || myStructureDoors.some((mine) => {
          const offset = sub(mine.centre, best!.mine.start);
          return Math.abs(offset[0] * best!.mine.dir[1] - offset[1] * best!.mine.dir[0]) <= DOOR_MATCH.centre
            && Math.abs(dot(offset, best!.mine.dir) - along) <= DOOR_MATCH.tangential;
        });
      if (!covered) hints.push(best.hint);
    }
  }
  return hints;
}

/** P3-2h §3: one door of a live link measured at two widths, from this room's side. */
export interface WidthMismatch {
  connectionId: string;
  /** This room's opening (looked up by id in the draft). */
  openingId: string;
  otherRoomName: string;
  mineWidth: number;
  otherWidth: number;
  /** Which side this room is on. */
  side: 'wide' | 'narrow';
  /** The other opening's span projected onto this opening's wall (offset from this wall's start, millimetres, clamped). */
  otherSpan: { offset: number; width: number };
  /** P3-2h §10 R1, R2, R6: what the reconcile takes from the other side. */
  other: Pick<RoomOpening, 'type' | 'kind' | 'height'>;
}
const roundMm = (value: number) => Math.round(value * 1000) / 1000;

/**
 * P3-2h §3 (§10 R4): live DOOR / OPENING connections of `spaceId` whose two openings differ in width by more than
 * `WIDTH_MISMATCH`. This room's opening comes from `draft` (by id, so an applied action clears the mismatch at once),
 * the other from `home`. Both ends of the other opening are taken to the home frame (`spaceToHome`) and projected onto
 * this opening's wall line (min/max: the walls run anti-parallel). None when the walls are not parallel or their lines
 * are more than `DOOR_MATCH.centre` apart (the draft opening moved to another wall). `placed` as in `neighbourDoorHints`.
 */
export function widthMismatches(
  home: Pick<HomeDetail, 'spaces' | 'levels' | 'connections'> | undefined, spaceId: string | undefined,
  draft: readonly (Pick<RoomOpening, 'type' | 'wallIndex' | 'offset' | 'width'> & { id?: string })[],
  placed?: ReadonlySet<string>,
): WidthMismatch[] {
  if (!home || !spaceId || (placed && !placed.has(spaceId))) return [];
  const frame = (id: string) => {
    const space = home.spaces.find((candidate) => candidate.id === id);
    const level = space ? home.levels.find((candidate) => candidate.id === space.levelId) : undefined;
    if (!space || !level || space.room.invalid || space.room.floorPolygon.length < 3 || (placed && !placed.has(id))) return null;
    const walls = wallsOf(space.room.floorPolygon.map(([x, z]) => [x!, z!] as Point));
    /** A wall in the home frame: start, unit direction, length. */
    const wall = (index: number) => {
      const local = walls[index];
      if (!local) return null;
      const start = homePoint(space, level.elevation, local.start), end = homePoint(space, level.elevation, local.end);
      const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
      return length > 0 ? { start, length, dir: [(end[0] - start[0]) / length, (end[1] - start[1]) / length] as Point } : null;
    };
    return { space, wall };
  };
  const mine = frame(spaceId);
  if (!mine) return [];
  const result: WidthMismatch[] = [];
  for (const connection of home.connections) {
    if (connection.stale || (connection.kind !== 'DOOR' && connection.kind !== 'OPENING')
      || !connection.openingAId || !connection.openingBId) continue;
    const isA = connection.spaceAId === spaceId;
    if (!isA && connection.spaceBId !== spaceId) continue;
    const [myId, otherSpaceId, otherId] = isA ? [connection.openingAId, connection.spaceBId, connection.openingBId]
      : [connection.openingBId, connection.spaceAId, connection.openingAId];
    const opening = draft.find((candidate) => candidate.id === myId);
    const other = otherSpaceId ? frame(otherSpaceId) : null;
    const theirs = other ? roomOpeningsOf(other.space.room.openings).find((candidate) => candidate.id === otherId) : undefined;
    if (!opening || !other || !theirs || Math.abs(opening.width - theirs.width) <= WIDTH_MISMATCH) continue;
    const wall = mine.wall(opening.wallIndex), otherWall = other.wall(theirs.wallIndex);
    if (!wall || !otherWall || Math.abs(dot(wall.dir, otherWall.dir)) <= DOOR_MATCH.parallel) continue;
    const at = (distance: number): Point => [otherWall.start[0] + otherWall.dir[0] * distance, otherWall.start[1] + otherWall.dir[1] * distance];
    const ends = [at(theirs.offset), at(theirs.offset + theirs.width)].map((point) => sub(point, wall.start));
    const centre: Point = [(ends[0]![0] + ends[1]![0]) / 2, (ends[0]![1] + ends[1]![1]) / 2];
    if (Math.abs(centre[0] * wall.dir[1] - centre[1] * wall.dir[0]) > DOOR_MATCH.centre) continue;
    const along = ends.map((point) => Math.max(0, Math.min(wall.length, dot(point, wall.dir))));
    const lo = roundMm(Math.min(...along)), hi = roundMm(Math.max(...along));
    result.push({
      connectionId: connection.id, openingId: myId, otherRoomName: other.space.room.name,
      mineWidth: opening.width, otherWidth: theirs.width, side: opening.width > theirs.width ? 'wide' : 'narrow',
      otherSpan: { offset: lo, width: roundMm(hi - lo) },
      other: { type: theirs.type, ...(theirs.kind ? { kind: theirs.kind } : {}), height: theirs.height },
    });
  }
  return result;
}

interface HomePolygon { polygon: Vec2[]; floorY: number; area: number }

/** Share of the smaller polygon covered by the other (grid sampling, ~1600 samples), 0 when they do not touch. */
export function overlapShare(a: readonly Vec2[], b: readonly Vec2[]): number {
  const areaA = polygonArea(a), areaB = polygonArea(b);
  if (!(areaA > 0) || !(areaB > 0)) return 0;
  const [small, large] = areaA <= areaB ? [a, b] : [b, a];
  const xs = small.map((p) => p[0]), zs = small.map((p) => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
  // Bounding boxes that do not meet cannot overlap: skip the sampling.
  const lxs = large.map((p) => p[0]), lzs = large.map((p) => p[1]);
  if (Math.min(...lxs) >= maxX || Math.max(...lxs) <= minX || Math.min(...lzs) >= maxZ || Math.max(...lzs) <= minZ) return 0;
  const step = Math.max(0.02, Math.max(maxX - minX, maxZ - minZ) / 40);
  let inside = 0, shared = 0;
  for (let x = minX + step / 2; x < maxX; x += step) {
    for (let z = minZ + step / 2; z < maxZ; z += step) {
      if (!pointInPolygon([x, z], small)) continue;
      inside += 1;
      if (pointInPolygon([x, z], large)) shared += 1;
    }
  }
  return inside ? shared / inside : 0;
}

function homePolygon(home: HomeDetail, spaceId: string | undefined, session?: { layout: HomeCaptureLayoutFile | null; index: number; room: HomeSessionView['ledger']['rooms'][string] }): HomePolygon | null {
  const space = spaceId ? home.spaces.find((candidate) => candidate.id === spaceId) : undefined;
  const level = space ? home.levels.find((candidate) => candidate.id === space.levelId) : undefined;
  if (!space || !level || space.room.invalid || space.room.floorPolygon.length < 3) return null;
  const local = space.room.floorPolygon.map(([x, z]) => [x!, z!] as Vec2);
  const area = polygonArea(local);
  if (session) {
    // P3-5a: a resumed room is stored unplaced, so its pose is taken from the session's own layout (its own frame, as `buildLayoutBody`
    // does for the door match): rooms of the same session can still be compared with each other. Without a layout pose only the area is
    // kept; its NaN floor height never counts as "same level", so no duplicate is claimed from the server pose.
    const { layout, index, room } = session;
    const own = layoutPlacement(layout, index, room.frame ? { ...room.frame, floorY: 0 } : null);
    if (!own.placed) return { polygon: [], floorY: Number.NaN, area };
    const pose = compensateOriginShift({ x: own.x, z: own.z, rotationY: own.rotationY }, [0, 0], room.origin ?? [0, 0]);
    const polygon = local.map((p) => {
      const point = spaceToHome({ ...pose, elevation: own.elevation }, own.levelElevation, p);
      return [point.x, point.z] as Vec2;
    });
    return { polygon, floorY: own.levelElevation + own.elevation, area };
  }
  const polygon = local.map((p) => {
    const point = spaceToHome(space, level.elevation, p);
    return [point.x, point.z] as Vec2;
  });
  return { polygon, floorY: level.elevation + space.elevation, area };
}

/** A floor hint (+1 / −1 from "Kat değiştir") that the structure's storeys contradict. */
function storyConflict(layout: HomeCaptureLayoutFile | null, previous: number | undefined, index: number, hint: 1 | -1 | undefined): boolean {
  if (!hint || previous === undefined || !layout) return false;
  const current = layout.rooms.find((room) => room.index === index)?.placement;
  const before = layout.rooms.find((room) => room.index === previous)?.placement;
  if (!current || !before) return false;
  const rise = current.floorY - before.floorY;
  return hint === 1 ? rise <= SAME_LEVEL : rise >= -SAME_LEVEL;
}

export function buildReviewModel(view: HomeSessionView, home: HomeDetail | undefined, unnamed: (index: number) => string): ReviewModel {
  const { ledger, layout } = view;
  const live = Object.entries(ledger.rooms)
    .map(([index, room]) => ({ index: Number(index), room }))
    .filter(({ room }) => room.state === 'saved' || room.state === 'pending' || (room.state === 'failed' && !room.dismissed))
    .sort((a, b) => a.index - b.index);
  const polygons = new Map<number, HomePolygon>();
  const resumed = resumedUnplaced(ledger);
  if (home) for (const { index, room } of live) {
    const polygon = room.state === 'saved' ? homePolygon(home, room.spaceId, resumed ? { layout, index, room } : undefined) : null;
    if (polygon) polygons.set(index, polygon);
  }
  const placed = placedSpaceIds(view, home);
  const levels: ReviewLevel[] = (home?.levels ?? [])
    .slice().sort((a, b) => a.elevation - b.elevation || a.sortOrder - b.sortOrder)
    .map((level) => ({ id: level.id, name: level.name, elevation: level.elevation, rooms: [] }));
  const waiting: ReviewRoom[] = [];
  live.forEach(({ index, room }, position) => {
    const layoutRoom = layout?.rooms.find((candidate) => candidate.index === index);
    const badges: ReviewBadge[] = [];
    if (resumed || !layoutRoom?.placement) badges.push('unplaced');
    else if (layoutRoom.estimated) badges.push('estimated');
    if (storyConflict(layout, live[position - 1]?.index, index, room.storyHint)) badges.push('story');
    const mine = polygons.get(index);
    if (mine && [...polygons].some(([other, theirs]) => other !== index && Math.abs(theirs.floorY - mine.floorY) <= SAME_LEVEL
      && overlapShare(mine.polygon, theirs.polygon) > DUPLICATE_SHARE)) badges.push('duplicate');
    if ((room.openingsDropped ?? 0) > 0) badges.push('openingsDropped');
    const space = room.state === 'saved' && room.spaceId ? home?.spaces.find((candidate) => candidate.id === room.spaceId) : undefined;
    const removeFailed = room.state === 'saved' && !!room.removeFailed;
    const error = removeFailed ? room.removeFailed : room.error;
    const row: ReviewRoom = {
      index,
      captureKey: room.captureKey,
      name: space?.room.name ?? room.name ?? unnamed(index),
      chip: space ? spaceChip(space.kind as SpaceKind, space.roomType as RoomType | null, room.chip) : room.chip ?? null,
      state: removeFailed || room.state === 'failed' ? 'failed' : room.state === 'saved' ? 'saved' : 'pending',
      ...(error ? { error } : {}),
      // HOME_NOT_FOUND: a retry cannot help; the deleted-home card offers "save as a new home".
      canRetry: (removeFailed || room.state === 'failed') && error !== 'CAPTURE_KEY_CONFLICT' && error !== 'OPENING_CONFLICT' && error !== 'HOME_NOT_FOUND',
      canDismiss: room.state === 'failed',
      area: mine ? Math.round(mine.area * 10) / 10 : null,
      badges,
      openings: 0,
      openingsToCheck: 0,
      openingsDropped: room.openingsDropped ?? 0,
      openingsDroppedItems: droppedItemsOf(room),
      marksDropped: room.state === 'saved' && room.detections?.reason === 'BUILD_ERROR' && Number.isInteger(room.detections.manualDropped) ? Math.max(0, room.detections.manualDropped!) : 0,
      openingConflicts: room.state === 'failed' && room.error === 'OPENING_CONFLICT' ? conflictsOf(room) : [],
      openingConflictsAll: room.state === 'failed' && room.error === 'OPENING_CONFLICT' && room.openingConflictsAll === true,
      openingConflictReasons: room.state === 'failed' && room.error === 'OPENING_CONFLICT' ? conflictReasonsOf(room) : [],
      neighbourDoors: 0,
      widthMismatches: 0,
      resumed,
      ...(room.roomId ? { roomId: room.roomId } : {}),
      ...(room.spaceId ? { spaceId: room.spaceId } : {}),
      ...(space ? { levelId: space.levelId } : {}),
    };
    const level = space ? levels.find((candidate) => candidate.id === space.levelId) : undefined;
    const openings = space && !space.room.invalid ? roomOpeningsOf(space.room.openings) : [];
    // P3-2g §6.3: interior-wall openings count too; P3-2g-f §12 item 6: and their low/medium-confidence ones are to check.
    const interior = space && !space.room.invalid ? roomStructureOpeningsOf(space.room.structureOpenings) : [];
    row.openings = openings.length + interior.length;
    row.openingsToCheck = openingReviewReasons(openings).filter((reasons) => reasons.length).length + interiorOpeningsToCheck(interior).length;
    if (space && home) row.neighbourDoors = neighbourDoorHints(home, space.id, openings, placed).length;
    // P3-2h §3: the saved room on the server (no draft here).
    if (space && home) row.widthMismatches = widthMismatches(home, space.id, openings, placed).length;
    if (level) level.rooms.push(row);
    else waiting.push(row);
  });
  const ended = sessionEnded(view);
  const savedRooms = live.filter(({ room }) => room.state === 'saved').length;
  const layoutRevision = layout?.revision ?? 0;
  return {
    levels: levels.filter((level) => level.rooms.length),
    waiting,
    pendingRooms: live.filter(({ room }) => room.state === 'pending').length,
    failedRooms: live.filter(({ room }) => room.state === 'failed' || (room.state === 'saved' && !!room.removeFailed)).length,
    layoutError: ledger.layout.error && ledger.layout.errorRevision === layoutRevision && !ledger.layout.dirty ? ledger.layout.error : null,
    homeGone: ledger.resume?.homeGone === true,
    // P3-2f6e: only live links; a hidden linked door leaves its connection stale.
    doorLinks: (home?.connections ?? []).filter((connection) => !connection.stale && (connection.kind === 'DOOR' || connection.kind === 'OPENING')).length,
    savedRooms,
    ended,
    interrupted: ended && !!view.session?.end && view.session.end.reason !== 'finished',
    // R4: edits unlock once the session ended and its final layout is acknowledged (no later PUT for it).
    unlocked: finalLayoutAcknowledged(view) && !view.running,
  };
}
