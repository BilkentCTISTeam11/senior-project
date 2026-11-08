import { unwrap, type Design, type Room } from '@keyif/api-client';
import { useQuery, type UseQueryOptions } from '@tanstack/react-query';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { capabilityClass, getCapabilityClass } from '../capabilities';
import type { RoomOpening, Vec2 } from '@keyif/scene-schema';
import { useSession } from '../auth/session';
import { removeCaptureSummary } from '../capture/summaryStorage';
import { openingInput } from './configurator';

export const roomsKey = ['rooms'] as const;
export const designsKey = ['designs'] as const;
export const useRooms = (enabled = true) => useQuery({ queryKey: roomsKey, queryFn: () => unwrap<Room[]>(client.GET('/api/v1/rooms')), enabled });
export const useRoom = (id: string, enabled = true, options: Pick<UseQueryOptions<Room>, 'refetchInterval' | 'refetchIntervalInBackground'> = {}) => useQuery({ ...options, queryKey: [...roomsKey, id], queryFn: () => unwrap<Room>(client.GET('/api/v1/rooms/{id}', { params: { path: { id } } })), enabled: enabled && !!id });
export const designsQuery = { queryKey: designsKey, queryFn: () => unwrap<Design[]>(client.GET('/api/v1/designs')) };
export const useDesigns = (enabled = true) => useQuery({ ...designsQuery, enabled });
export async function confirmCaptureCheck(id: string, key: string, checkedAt: string) {
  // openapi-fetch path serialization encodes the raw key, including corner fingerprints.
  await unwrap(client.POST('/api/v1/rooms/{id}/capture-checks/{key}/confirm', { params: { path: { id, key } }, body: { checkedAt } }));
  await queryClient.invalidateQueries({ queryKey: roomsKey });
}
/** Retypes a captured object for every design of the room; resolves with the updated room (its new `updatedAt`). */
export async function changeCapturedObjectType(id: string, objectId: string, category: string): Promise<Room> {
  const room = await unwrap<Room>(client.PATCH('/api/v1/rooms/{id}/captured-objects/{objectId}', { params: { path: { id, objectId } }, body: { category } }));
  await queryClient.invalidateQueries({ queryKey: roomsKey });
  return room;
}
export const useTemplates = () => useQuery({ queryKey: ['room-templates'], queryFn: () => unwrap<Room[]>(client.GET('/api/v1/rooms/templates')), staleTime: 300_000 });
export async function refreshRooms() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: roomsKey }),
    queryClient.invalidateQueries({ queryKey: designsKey }),
    queryClient.invalidateQueries({ queryKey: ['homes', 'list'], exact: true }),
    queryClient.invalidateQueries({ queryKey: ['me'] }),
  ]);
}
export async function markMobileOnboardingSeen() {
  await unwrap(client.PATCH('/api/v1/users/me/onboarding', { body: { seen: true, client: 'mobile' } }));
  queryClient.setQueryData(['me'], (me: Record<string, unknown> | undefined) => me ? { ...me, onboardingSeenMobile: true } : me);
}
export async function createFromTemplate(templateKey: string) {
  const room = await unwrap<Room>(client.POST('/api/v1/rooms/from-template', { body: { templateKey, originClass: capabilityClass } }));
  await refreshRooms();
  return room;
}
export async function createDesign(roomId: string, name: string) {
  const design = await unwrap<Design>(client.POST('/api/v1/designs', { body: { roomId, name } }));
  await refreshRooms();
  return design;
}
export async function createConfiguredRoom(input: { mode: 'quick' | 'freeform'; name: string; ceilingHeight: number; width: number; depth: number; floorPolygon: Vec2[]; openings: RoomOpening[] }) {
  const body = { name: input.name, ceilingHeight: input.ceilingHeight, originClass: getCapabilityClass(), openings: input.openings.map(openingInput) };
  const room = input.mode === 'quick'
    ? await unwrap<Room>(client.POST('/api/v1/rooms/rect', { body: { ...body, width: input.width, depth: input.depth } }))
    : await unwrap<Room>(client.POST('/api/v1/rooms/polygon', { body: { ...body, floorPolygon: input.floorPolygon } }));
  await refreshRooms();
  return room;
}
export async function renameRoom(id: string, name: string) {
  await unwrap(client.PATCH('/api/v1/rooms/{id}', { params: { path: { id } }, body: { name } }));
  await refreshRooms();
}
export async function deleteRoom(id: string) {
  const owner = useSession.getState().principal?.id;
  await unwrap(client.DELETE('/api/v1/rooms/{id}', { params: { path: { id } } }));
  if (owner) await removeCaptureSummary(owner, id).catch(() => {});
  await refreshRooms();
}
export async function renameDesign(id: string, name: string) {
  await unwrap(client.PATCH('/api/v1/designs/{id}', { params: { path: { id } }, body: { name } }));
  await refreshRooms();
}
export async function duplicateDesign(id: string) {
  await unwrap(client.POST('/api/v1/designs/{id}/duplicate', { params: { path: { id } } }));
  await refreshRooms();
}
export async function deleteDesign(id: string) {
  await unwrap(client.DELETE('/api/v1/designs/{id}', { params: { path: { id } } }));
  await refreshRooms();
}
