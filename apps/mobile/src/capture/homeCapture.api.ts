import { unwrap, type ApiPaths } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { refreshRooms } from '../rooms/rooms.api';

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
export function postCaptureHomeRoom(body: CaptureHomeRoomBody): Promise<CaptureHomeRoomResult> {
  return unwrap<CaptureHomeRoomResult>(client.POST('/api/v1/homes/capture/rooms', { body }));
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
export type RoomInteriorBody = Pick<JsonBody<ApiPaths['/api/v1/rooms/{id}']['patch']>, 'structures' | 'structureOpenings' | 'capturedObjectVisibility' | 'ceilingAreas'>;
/**
 * Full-replace openings PATCH (ids kept), guarded by `baseUpdatedAt` (409 ROOM_CHANGED); the home is refetched after.
 * `interior` (P3-2g-f) replaces the structures and their openings, and sets object visibility; omitted, the server keeps them.
 */
export async function saveRoomOpenings(
  homeId: string, roomId: string, openings: RoomOpeningsBody, baseUpdatedAt: string, interior?: RoomInteriorBody,
): Promise<RoomDetail> {
  const room = await unwrap<RoomDetail>(client.PATCH('/api/v1/rooms/{id}', { params: { path: { id: roomId } }, body: { openings, ...interior, baseUpdatedAt } }));
  await afterHomeEdit(homeId);
  return room;
}
