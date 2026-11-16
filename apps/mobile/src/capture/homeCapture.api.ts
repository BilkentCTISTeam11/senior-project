import { ApiError, unwrap, type ApiPaths } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import type { RoomDocument } from '@keyif/scene-schema';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { refreshRooms } from '../rooms/rooms.api';
import { postWithCaptureQuality } from './captureQuality';

/** P3-2 §5.2 / §5.3 endpoints through the regenerated api-client, plus the review's home edits (§2.4). */

type JsonBody<T> = T extends { requestBody?: { content: { 'application/json': infer B } } } ? B : never;
type JsonOk<T, S extends number> = T extends { responses: { [K in S]: { content: { 'application/json': infer R } } } } ? R : never;

export type CaptureHomeRoomBody = JsonBody<ApiPaths['/api/v1/homes/capture/rooms']['post']>;
export type CaptureHomeRoomResult = JsonOk<ApiPaths['/api/v1/homes/capture/rooms']['post'], 201>;
export type CaptureLayoutBody = JsonBody<ApiPaths['/api/v1/homes/{id}/capture-layout']['put']>;
export type CaptureLayoutResult = JsonOk<ApiPaths['/api/v1/homes/{id}/capture-layout']['put'], 200>;
export type HomeDetail = JsonOk<ApiPaths['/api/v1/homes/{id}']['get'], 200>;
export type HomeSpaceView = HomeDetail['spaces'][number];
export type HomeLevelView = HomeDetail['levels'][number];
export type HomeConnectionView = HomeDetail['connections'][number];
export type UpdateSpaceBody = JsonBody<ApiPaths['/api/v1/homes/{id}/spaces/{spaceId}']['patch']>;

export const homeKey = (id: string) => ['homes', id] as const;
export const homesKey = ['homes', 'list'] as const;
export type HomeSummary = JsonOk<ApiPaths['/api/v1/homes']['get'], 200>[number];

/**
 * P3-2e R2: `GET /homes` runs the server's sweep (a write on a read path), so it is cached for 60 s and not refetched
 * on every tab focus. `refreshRooms` invalidates it after any room or home edit.
 */
export const useHomes = (enabled = true) =>
  useQuery({ queryKey: homesKey, queryFn: () => unwrap<HomeSummary[]>(client.GET('/api/v1/homes')), enabled, staleTime: 60_000 });

/** 201 created or 200 replay: both resolve with the original ids. */
export async function postCaptureHomeRoom(body: CaptureHomeRoomBody): Promise<CaptureHomeRoomResult> {
  // M9-7b S2: `captureQuality` only goes to an API that lists `capture-quality@1` (a home capture room is the same DTO).
  return postWithCaptureQuality(body, (shaped) => unwrap<CaptureHomeRoomResult>(client.POST('/api/v1/homes/capture/rooms', { body: shaped })));
}
export function putCaptureLayout(homeId: string, body: CaptureLayoutBody): Promise<CaptureLayoutResult> {
  return unwrap<CaptureLayoutResult>(client.PUT('/api/v1/homes/{id}/capture-layout', { params: { path: { id: homeId } }, body }));
}
export function fetchHome(homeId: string): Promise<HomeDetail> {
  return unwrap<HomeDetail>(client.GET('/api/v1/homes/{id}', { params: { path: { id: homeId } } }));
}
export const useHome = (homeId: string | null | undefined) =>
  useQuery({ queryKey: homeKey(homeId ?? ''), queryFn: () => fetchHome(homeId!), enabled: !!homeId, staleTime: 60_000 });

async function afterHomeEdit(homeId: string) {
  // `refreshRooms` invalidates only the exact homes list, so the detail is refetched once, here.
  await Promise.all([queryClient.invalidateQueries({ queryKey: homeKey(homeId) }), refreshRooms()]);
}
/** Chip change and "move to level"; the server hands the space to the user (captureManaged = false, R4). */
export async function updateHomeSpace(homeId: string, spaceId: string, body: UpdateSpaceBody) {
  await unwrap(client.PATCH('/api/v1/homes/{id}/spaces/{spaceId}', { params: { path: { id: homeId, spaceId } }, body }));
  await afterHomeEdit(homeId);
}
/** Renames the home itself; a stale `baseUpdatedAt` answers 409 HOME_CHANGED (the caller reloads). */
export async function renameHome(homeId: string, name: string, baseUpdatedAt: string) {
  await unwrap(client.PATCH('/api/v1/homes/{id}', { params: { path: { id: homeId } }, body: { name, baseUpdatedAt } }));
  await afterHomeEdit(homeId);
}
/** `baseUpdatedAt` (the home's `updatedAt`) guards the write: stale answers 409 HOME_CHANGED. */
export async function renameHomeLevel(homeId: string, levelId: string, name: string, baseUpdatedAt?: string) {
  await unwrap(client.PATCH('/api/v1/homes/{id}/levels/{levelId}', { params: { path: { id: homeId, levelId } }, body: { name, ...(baseUpdatedAt ? { baseUpdatedAt } : {}) } }));
  await afterHomeEdit(homeId);
}
export async function renameHomeRoom(homeId: string, roomId: string, name: string) {
  await unwrap(client.PATCH('/api/v1/rooms/{id}', { params: { path: { id: roomId } }, body: { name } }));
  await afterHomeEdit(homeId);
}

export type RoomDetail = JsonOk<ApiPaths['/api/v1/rooms/{id}']['get'], 200>;
export type RoomOpeningsBody = NonNullable<JsonBody<ApiPaths['/api/v1/rooms/{id}']['patch']>['openings']>;
/** P3-2f §5.4: the room behind a home-review card, with the `updatedAt` its openings PATCH is guarded by. */
export function fetchReviewRoom(roomId: string): Promise<RoomDetail> {
  return unwrap<RoomDetail>(client.GET('/api/v1/rooms/{id}', { params: { path: { id: roomId } } }));
}
/**
 * P3-2g-f §12 item 7: the interior walls and their openings, sent together (ids kept) whenever either changed; §12 A2:
 * `capturedObjectVisibility` (objects turned into walls, or shown again), only when a visibility changed. P3-2g-h A4:
 * `ceilingAreas: []` when "Bu bir dolap" removed the dropped ceiling.
 */
type RoomPatchBody = JsonBody<ApiPaths['/api/v1/rooms/{id}']['patch']>;
/**
 * LV-8a: the phone's own typing of the area lists (the generated client predates `holes`, `bandSplit`, `groupId`, `preset`
 * and `shapes`). `ceilingAreas` is the room's FULL list, every area exactly as loaded (never `[]` while others stay);
 * `shapes: 2` marks "this client sends full lists" and is sent only when the stored list holds more than one area, so a room
 * with 0 or 1 areas sends exactly what it did before. The call always adds `baseUpdatedAt` (the marked path requires it).
 */
export type RoomInteriorBody = Pick<RoomPatchBody, 'structures' | 'structureOpenings' | 'capturedObjectVisibility'>
  & { ceilingAreas?: readonly RoomDocument['ceilingAreas'][number][]; shapes?: number };
/**
 * Full-replace openings PATCH (ids kept), guarded by `baseUpdatedAt` (409 ROOM_CHANGED); the home is refetched after.
 * `interior` (P3-2g-f) replaces the structures and their openings, and sets object visibility; omitted, the server keeps them.
 */
export async function saveRoomOpenings(
  homeId: string, roomId: string, openings: RoomOpeningsBody, baseUpdatedAt: string, interior?: RoomInteriorBody,
): Promise<RoomDetail> {
  const room = await unwrap<RoomDetail>(client.PATCH('/api/v1/rooms/{id}', { params: { path: { id: roomId } }, body: { openings, ...interior, baseUpdatedAt } as RoomPatchBody }));
  await afterHomeEdit(homeId);
  return room;
}

// ---- P3-4d: a room scanned inside another one becomes a zone of it ("Tek oda yap") ----------------------------------
export type MergeResult = JsonOk<ApiPaths['/api/v1/homes/{id}/spaces/{spaceId}/merge']['post'], 200>;
export type MergeSummary = NonNullable<MergeResult['merge']>;
const MERGE_PATH = '/api/v1/homes/{id}/spaces/{spaceId}/merge' as const;

/** Dry run: every check, no lock, nothing written; the answer is the data of the confirmation (so nothing is refetched). `spaceId` is the smaller room. */
export function previewMergeHomeSpace(homeId: string, spaceId: string, intoSpaceId: string): Promise<MergeResult> {
  return unwrap<MergeResult>(client.POST(MERGE_PATH, { params: { path: { id: homeId, spaceId } }, body: { intoSpaceId, dryRun: true } }));
}
/** The real merge (not undoable), guarded by the home's `updatedAt` (409 HOME_CHANGED); `replay: true` is the retry of a merge that already happened. */
export async function mergeHomeSpace(homeId: string, spaceId: string, intoSpaceId: string, baseUpdatedAt: string): Promise<MergeResult> {
  const result = await unwrap<MergeResult>(client.POST(MERGE_PATH, { params: { path: { id: homeId, spaceId } }, body: { intoSpaceId, baseUpdatedAt } }));
  await afterHomeEdit(homeId);
  return result;
}

// ---- P3-3d: place rooms by hand (PUT /homes/:id/placements) ------------------------------------------------------
export type PlacementsBody = JsonBody<ApiPaths['/api/v1/homes/{id}/placements']['put']>;

/**
 * One atomic write of the poses of the rooms the user placed by hand. The server compares each pose with the stored one and
 * answers the home detail, which goes straight into the query cache (no refetch). 409 HOME_CHANGED = stale `baseUpdatedAt`.
 */
export async function putHomePlacements(homeId: string, body: PlacementsBody): Promise<HomeDetail> {
  const home = await unwrap<HomeDetail>(client.PUT('/api/v1/homes/{id}/placements', { params: { path: { id: homeId } }, body }));
  queryClient.setQueryData(homeKey(homeId), home);
  void refreshRooms().catch(() => undefined);
  return home;
}

export type PlacementsWriteError = 'changed' | 'stairOverlap' | 'stairParams' | 'stairSolid' | 'stairSolidUnresolved' | 'gone' | 'invalid' | 'other';
/** `error.code` first: STAIR_OVERLAP and HOME_CHANGED are both 409. 422 STAIR_PARAMS, 404 (home or space gone), 400. */
export function placementsWriteError(error: unknown): PlacementsWriteError {
  if (!(error instanceof ApiError)) return 'other';
  if (error.code === 'STAIR_OVERLAP') return 'stairOverlap';
  if (error.code === 'HOME_CHANGED') return 'changed';
  if (error.code === 'STAIR_PARAMS') return 'stairParams';
  // E22d: a stair would run into a wall/column (409) or its geometry cannot be verified (422): not "home changed", no reload loop.
  if (error.code === 'STAIR_GEOMETRY_CONFLICT') return 'stairSolid';
  if (error.code === 'STAIR_GEOMETRY_UNRESOLVED') return 'stairSolidUnresolved';
  if (error.statusCode === 404) return 'gone';
  if (error.statusCode === 400) return 'invalid';
  if (error.statusCode === 409) return 'changed';
  return 'other';
}

// ---- P3-5b: place a pending scan (block) of a resumed capture session ----------------------------------------------
const BLOCK_PATH = '/api/v1/homes/{id}/capture-blocks/{sessionKey}/placement' as const;
export type BlockPlacementBody = JsonBody<ApiPaths[typeof BLOCK_PATH]['put']>;

/**
 * `PUT /homes/:id/capture-blocks/:sessionKey/placement`: the poses (never deltas) of EVERY member of the block, in one transaction (409 BLOCK_CHANGED when the
 * set is not exactly the block's live unplaced members, 409 HOME_CHANGED on a stale `baseUpdatedAt`; the stair errors are those of `PUT /placements`). The answer is
 * the home, which goes straight into the query cache like `putHomePlacements` does.
 */
export async function placeCaptureBlock(homeId: string, sessionKey: string, body: BlockPlacementBody): Promise<HomeDetail> {
  const home = await unwrap<HomeDetail>(client.PUT(BLOCK_PATH, { params: { path: { id: homeId, sessionKey } }, body }));
  queryClient.setQueryData(homeKey(homeId), home);
  void refreshRooms().catch(() => undefined);
  return home;
}

export type BlockWriteError = PlacementsWriteError | 'blockChanged';
/** `BLOCK_CHANGED` first (it is a 409 like HOME_CHANGED, but the block, not the home version, is what moved); everything else is the placements mapping. */
export function blockWriteError(error: unknown): BlockWriteError {
  if (error instanceof ApiError && error.code === 'BLOCK_CHANGED') return 'blockChanged';
  return placementsWriteError(error);
}

// ---- P3-5c: a door link made by the user (USER DOOR / OPENING connection; capture layouts never touch it) ---------------
export type AddDoorBody = Omit<JsonBody<ApiPaths['/api/v1/homes/{id}/connections']['post']>, 'kind' | 'params' | 'acknowledgeConflicts'> & { kind: 'DOOR' | 'OPENING' };
/** POST: both openings are named; 409 OPENING_IN_USE when either already belongs to a connection, 422 OPENING_UNKNOWN. The home is refetched after the write. */
export async function addDoorConnection(homeId: string, body: AddDoorBody): Promise<void> {
  await unwrap(client.POST('/api/v1/homes/{id}/connections', { params: { path: { id: homeId } }, body }));
  await afterHomeEdit(homeId);
}
export type DoorLinkError = 'inUse' | 'unknown' | 'changed' | 'gone' | 'other';
export function doorLinkError(error: unknown): DoorLinkError {
  if (!(error instanceof ApiError)) return 'other';
  if (error.code === 'OPENING_IN_USE') return 'inUse';
  if (error.code === 'OPENING_UNKNOWN') return 'unknown';
  if (error.statusCode === 404) return 'gone';
  if (error.statusCode === 409) return 'changed';
  return 'other';
}

// ---- P3-6c c2a: stairs (STAIR connections) ------------------------------------------------------------------------
export type AddStairBody = Omit<JsonBody<ApiPaths['/api/v1/homes/{id}/connections']['post']>, 'kind' | 'openingAId' | 'openingBId'>;
export type UpdateStairBody = JsonBody<ApiPaths['/api/v1/homes/{id}/connections/{connectionId}']['patch']>;

/** POST: the API orders the pair lower → A / upper → B by floor height. The home is refetched after the write. */
export async function addStair(homeId: string, body: AddStairBody): Promise<void> {
  await unwrap(client.POST('/api/v1/homes/{id}/connections', { params: { path: { id: homeId } }, body: { ...body, kind: 'STAIR' } }));
  await afterHomeEdit(homeId);
}
/** PATCH params and/or spaces (a CAPTURE stair becomes USER); a stale `baseUpdatedAt` answers 409 HOME_CHANGED. */
export async function updateStair(homeId: string, connectionId: string, body: UpdateStairBody): Promise<void> {
  await unwrap(client.PATCH('/api/v1/homes/{id}/connections/{connectionId}', { params: { path: { id: homeId, connectionId } }, body }));
  await afterHomeEdit(homeId);
}
/** DELETE takes the home lock but no `baseUpdatedAt` (last write wins). */
export async function deleteStair(homeId: string, connectionId: string): Promise<void> {
  await unwrap(client.DELETE('/api/v1/homes/{id}/connections/{connectionId}', { params: { path: { id: homeId, connectionId } } }));
  await afterHomeEdit(homeId);
}

export type StairWriteError =
  | { kind: 'params'; path: (string | number)[] }
  | { kind: 'floorHeight' }
  /** P3-6k: 409 STAIR_OVERLAP (checked before the generic 409, which means "reload"). */
  | { kind: 'overlap' }
  /** P3-6k: 422 STAIR_ROOM_NOT_ELIGIBLE. */
  | { kind: 'roomNotEligible' }
  /** E22d: 409 STAIR_GEOMETRY_CONFLICT (a wall, column or other solid is in the way; not a reload) / 422 STAIR_GEOMETRY_UNRESOLVED. */
  | { kind: 'solid' }
  | { kind: 'solidUnresolved' }
  /** P3-6n: 422 STAIR_FOOTPRINT_OUTSIDE_ROOM (the footprint is not inside the lower room). */
  | { kind: 'footprintOutside' }
  | { kind: 'invalid' }
  | { kind: 'gone' }
  | { kind: 'conflict' }
  | { kind: 'downgrade' }
  | { kind: 'other' };
/** R5 error mapping: 422 STAIR_PARAMS (field path), 422 STAIR_FLOOR_HEIGHT, 422 STAIR_ROOM_NOT_ELIGIBLE, 409 STAIR_OVERLAP, 400, 404 (close + reload), 409 (reload, keep the draft). */
export function stairWriteError(error: unknown): StairWriteError {
  if (!(error instanceof ApiError)) return { kind: 'other' };
  if (error.statusCode === 422 && error.code === 'STAIR_PARAMS') {
    // The API sends a dotted string ("steps.2.rise"); an array is accepted too. Numeric parts become numbers.
    const raw = (error.details as { path?: unknown } | undefined)?.path;
    const parts = typeof raw === 'string' ? (raw === '' ? [] : raw.split('.')) : Array.isArray(raw) ? raw : [];
    return { kind: 'params', path: parts.map((p) => (typeof p === 'string' && /^\d+$/.test(p) ? Number(p) : p)) as (string | number)[] };
  }
  if (error.statusCode === 422 && error.code === 'STAIR_FLOOR_HEIGHT') return { kind: 'floorHeight' };
  if (error.statusCode === 422 && error.code === 'STAIR_ROOM_NOT_ELIGIBLE') return { kind: 'roomNotEligible' };
  if (error.statusCode === 409 && error.code === 'STAIR_OVERLAP') return { kind: 'overlap' };
  if (error.statusCode === 409 && error.code === 'STAIR_GEOMETRY_CONFLICT') return { kind: 'solid' };
  if (error.statusCode === 422 && error.code === 'STAIR_GEOMETRY_UNRESOLVED') return { kind: 'solidUnresolved' };
  if (error.statusCode === 422 && error.code === 'STAIR_FOOTPRINT_OUTSIDE_ROOM') return { kind: 'footprintOutside' };
  if (error.statusCode === 400) return { kind: 'invalid' };
  if (error.statusCode === 404) return { kind: 'gone' };
  if (error.statusCode === 409 && error.code === 'STAIR_VERSION_DOWNGRADE') return { kind: 'downgrade' };
  if (error.statusCode === 409) return { kind: 'conflict' };
  return { kind: 'other' };
}
