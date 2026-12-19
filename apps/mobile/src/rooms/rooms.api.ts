import { unwrap, type Design, type DesignListItem, type Room } from '@keyif/api-client';
import { useQuery, type UseQueryOptions } from '@tanstack/react-query';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { capabilityClass, getCapabilityClass } from '../capabilities';
import type { RoomOpening, RoomStructure, Vec2 } from '@keyif/scene-schema';
import { CLIENT_TIMEOUT_HEADER } from '../api/nativeFetch';
import { useSession } from '../auth/session';
import { removeCaptureSummary } from '../capture/summaryStorage';
import { openingInput } from './configurator';

export const roomsKey = ['rooms'] as const;
export const designsKey = ['designs'] as const;
export const useRooms = (enabled = true) => useQuery({ queryKey: roomsKey, queryFn: () => unwrap<Room[]>(client.GET('/api/v1/rooms')), enabled });
export const useRoom = (id: string, enabled = true, options: Pick<UseQueryOptions<Room>, 'refetchInterval' | 'refetchIntervalInBackground'> = {}) => useQuery({ ...options, queryKey: [...roomsKey, id], queryFn: () => unwrap<Room>(client.GET('/api/v1/rooms/{id}', { params: { path: { id } } })), enabled: enabled && !!id });
export const designsQuery = { queryKey: designsKey, queryFn: () => unwrap<DesignListItem[]>(client.GET('/api/v1/designs')) };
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
export async function createConfiguredRoom(input: { mode: 'quick' | 'freeform'; name: string; ceilingHeight: number; width: number; depth: number; floorPolygon: Vec2[]; openings: RoomOpening[]; structures?: RoomStructure[] }) {
  const body = { name: input.name, ceilingHeight: input.ceilingHeight, originClass: getCapabilityClass(), openings: input.openings.map(openingInput),
    // AI-13: columns and interior walls of an AI draft; the configurator has no editor for them.
    ...(input.structures?.length ? { structures: input.structures } : {}) };
  const room = input.mode === 'quick'
    ? await unwrap<Room>(client.POST('/api/v1/rooms/rect', { body: { ...body, width: input.width, depth: input.depth } }))
    : await unwrap<Room>(client.POST('/api/v1/rooms/polygon', { body: { ...body, floorPolygon: input.floorPolygon } }));
  await refreshRooms();
  return room;
}

/** `POST /rooms/ai/draft` request (AI-05). Nothing is saved by the call. */
export interface AiRoomDraftInput {
  /** 3-2000 characters, Turkish or English. */
  text: string;
  locale?: 'tr' | 'en';
  /** Unit of bare numbers in `text`; omitted = the model infers it. */
  units?: 'm' | 'cm';
}
/** A server-made assumption or warning: a code the app localises, plus its numbers/words. */
export interface AiDraftNotice {
  code: string;
  params?: Record<string, number | string>;
}
/** `id` is optional on draft openings: the server leaves it out; the configurator assigns `ai-open-<draft>-<n>`. */
export type DraftOpening = Omit<RoomOpening, 'id'> & { id?: string };
/** `POST /rooms/ai/draft` response: `draft.body` is the body of the matching create endpoint. */
export interface AiRoomDraftResponse {
  operationId: string;
  draft:
    | { kind: 'RECT'; body: { name: string; ceilingHeight: number; width: number; depth: number; openings: DraftOpening[]; structures?: RoomStructure[] } }
    | { kind: 'POLYGON'; body: { name: string; ceilingHeight: number; floorPolygon: Vec2[]; openings: DraftOpening[]; structures?: RoomStructure[] } };
  summary: string;
  assumptions: AiDraftNotice[];
  warnings: AiDraftNotice[];
  notes: string[];
}
/** Up to two model calls of 60 s each run server-side; the default 20 s client timeout would abort a healthy draft. */
export const AI_DRAFT_TIMEOUT_MS = 130_000;
type DraftPost = (path: '/api/v1/rooms/ai/draft', init: { body: AiRoomDraftInput; headers: Record<string, string>; signal?: AbortSignal }) =>
  Promise<{ data?: AiRoomDraftResponse; error?: unknown; response?: Response }>;
/**
 * Text to room draft. The AI paths are not in the generated client yet, so the path is cast; the call still goes
 * through `client.POST` (auth and 401 refresh). No cache invalidation: it neither creates a room nor debits the plan.
 */
export function draftRoom(input: AiRoomDraftInput, signal?: AbortSignal) {
  const post = client.POST.bind(client) as unknown as DraftPost;
  return unwrap<AiRoomDraftResponse>(post('/api/v1/rooms/ai/draft', { body: input, headers: { [CLIENT_TIMEOUT_HEADER]: String(AI_DRAFT_TIMEOUT_MS) }, ...(signal ? { signal } : {}) }));
}
export async function renameRoom(id: string, name: string) {
  await unwrap(client.PATCH('/api/v1/rooms/{id}', { params: { path: { id } }, body: { name } }));
  await refreshRooms();
  // A rename now bumps the home's version on the server (it can change the home's shown name): a cached home detail would
  // carry a stale base and answer 409 on its next write.
  await queryClient.invalidateQueries({ queryKey: ['homes'] });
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
