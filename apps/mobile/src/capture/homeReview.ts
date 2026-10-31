import { pointInPolygon, polygonArea } from '@keyif/scene-engine';
import { RoomOpeningSchema, spaceToHome, type RoomOpening, type SpaceKind, type Vec2 } from '@keyif/scene-schema';
import type { HomeCaptureChip, HomeCaptureLayoutFile } from './homeCapture';
import type { HomeDetail } from './homeCapture.api';
import { spaceChip, type RoomType } from './homePlacement';
import { finalLayoutAcknowledged, sessionEnded, type HomeSessionView } from './homeUploader';
import { openingReviewReasons } from './openingReview';

/** P3-2 §2.4 review model: rooms grouped by level (lowest first), upload states and badges. Pure. */

export type ReviewBadge = 'unplaced' | 'story' | 'duplicate' | 'estimated';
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

function homePolygon(home: HomeDetail, spaceId: string | undefined): HomePolygon | null {
  const space = spaceId ? home.spaces.find((candidate) => candidate.id === spaceId) : undefined;
  const level = space ? home.levels.find((candidate) => candidate.id === space.levelId) : undefined;
  if (!space || !level || space.room.invalid || space.room.floorPolygon.length < 3) return null;
  const local = space.room.floorPolygon.map(([x, z]) => [x!, z!] as Vec2);
  const polygon = local.map((p) => {
    const point = spaceToHome(space, level.elevation, p);
    return [point.x, point.z] as Vec2;
  });
  return { polygon, floorY: level.elevation + space.elevation, area: polygonArea(local) };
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
  if (home) for (const { index, room } of live) {
    const polygon = room.state === 'saved' ? homePolygon(home, room.spaceId) : null;
    if (polygon) polygons.set(index, polygon);
  }
  const levels: ReviewLevel[] = (home?.levels ?? [])
    .slice().sort((a, b) => a.elevation - b.elevation || a.sortOrder - b.sortOrder)
    .map((level) => ({ id: level.id, name: level.name, elevation: level.elevation, rooms: [] }));
  const waiting: ReviewRoom[] = [];
  live.forEach(({ index, room }, position) => {
    const layoutRoom = layout?.rooms.find((candidate) => candidate.index === index);
    const badges: ReviewBadge[] = [];
    if (!layoutRoom?.placement) badges.push('unplaced');
    else if (layoutRoom.estimated) badges.push('estimated');
    if (storyConflict(layout, live[position - 1]?.index, index, room.storyHint)) badges.push('story');
    const mine = polygons.get(index);
    if (mine && [...polygons].some(([other, theirs]) => other !== index && Math.abs(theirs.floorY - mine.floorY) <= SAME_LEVEL
      && overlapShare(mine.polygon, theirs.polygon) > DUPLICATE_SHARE)) badges.push('duplicate');
    const space = room.state === 'saved' && room.spaceId ? home?.spaces.find((candidate) => candidate.id === room.spaceId) : undefined;
    const removeFailed = room.state === 'saved' && !!room.removeFailed;
    const error = removeFailed ? room.removeFailed : room.error;
    const row: ReviewRoom = {
      index,
      captureKey: room.captureKey,
      name: space?.room.name ?? room.name ?? unnamed(index),
      chip: space ? spaceChip(space.kind as SpaceKind, space.roomType as RoomType | null) : room.chip ?? null,
      state: removeFailed || room.state === 'failed' ? 'failed' : room.state === 'saved' ? 'saved' : 'pending',
      ...(error ? { error } : {}),
      canRetry: (removeFailed || room.state === 'failed') && error !== 'CAPTURE_KEY_CONFLICT',
      canDismiss: room.state === 'failed',
      area: mine ? Math.round(mine.area * 10) / 10 : null,
      badges,
      openings: 0,
      openingsToCheck: 0,
      ...(room.roomId ? { roomId: room.roomId } : {}),
      ...(room.spaceId ? { spaceId: room.spaceId } : {}),
      ...(space ? { levelId: space.levelId } : {}),
    };
    const level = space ? levels.find((candidate) => candidate.id === space.levelId) : undefined;
    const openings = space && !space.room.invalid ? roomOpeningsOf(space.room.openings) : [];
    row.openings = openings.length;
    row.openingsToCheck = openingReviewReasons(openings).filter((reasons) => reasons.length).length;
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
    doorLinks: (home?.connections ?? []).filter((connection) => connection.kind === 'DOOR' || connection.kind === 'OPENING').length,
    savedRooms,
    ended,
    interrupted: ended && !!view.session?.end && view.session.end.reason !== 'finished',
    // R4: edits unlock once the session ended and its final layout is acknowledged (no later PUT for it).
    unlocked: finalLayoutAcknowledged(view) && !view.running,
  };
}
