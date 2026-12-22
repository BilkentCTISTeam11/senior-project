import { quotaParams, ApiError, type DesignListItem, type Room } from '@keyif/api-client';
import { router } from 'expo-router';
import { queryClient } from '../api/queryClient';
import { createDesign, designsKey, designsQuery } from './rooms.api';

import type { EditorLinkOptions } from '../editor/bridge';

type RoomIdentity = Pick<Room, 'id' | 'name'>;
const opening = new Map<string, { task: Promise<void>; options: EditorLinkOptions }>();

const latestForRoom = (roomId: string, designs: DesignListItem[] = []) => designs.filter((design) => design.roomId === roomId)
  .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
/** An exhausted design quota ends on the plans screen, like every other design creation. */
const goToPlans = (error: ApiError) => { router.push({ pathname: '/plans', params: quotaParams(error.details) }); };

/** The room's latest design from the cache, else from a fresh read (same decision as `openRoom`); undefined when it has none. */
export async function findLatestDesign(roomId: string): Promise<DesignListItem | undefined> {
  const cached = latestForRoom(roomId, queryClient.getQueryData<DesignListItem[]>(designsKey));
  if (cached) return cached;
  return latestForRoom(roomId, await queryClient.fetchQuery({ ...designsQuery, staleTime: 0 }));
}

/**
 * P3-3e: creates a design with a name the user chose and opens it in the editor (a room without a design asks for the
 * name first; `openRoom` keeps creating one named after the room for its other callers). `QUOTA_EXCEEDED` goes to the
 * plans screen and resolves; any other failure rejects so the caller can keep its dialog open.
 */
export async function createNamedDesignAndOpen(room: RoomIdentity, name: string, options: EditorLinkOptions = {}): Promise<void> {
  try {
    const design = await createDesign(room.id, name);
    router.push({ pathname: '/editor/[designId]', params: { designId: design.id, ...options } });
  } catch (error) {
    if (error instanceof ApiError && error.code === 'QUOTA_EXCEEDED') goToPlans(error);
    else throw error;
  }
}

/** Share the in-flight decision across the list and check card, including rapid taps. */
export function openRoom(room: RoomIdentity, newDesign = false, options: EditorLinkOptions = {}): Promise<void> {
  const operationKey = `${room.id}:${newDesign ? 'new' : 'open'}`;
  const existing = opening.get(operationKey);
  if (existing) {
    existing.options = { ...options };
    return existing.task;
  }
  const intent = { options: { ...options } };
  const task = (async () => {
    try {
      // Existing designs open immediately, including offline. An empty cache needs a fresh read before creation.
      let latest = newDesign ? undefined : latestForRoom(room.id, queryClient.getQueryData<DesignListItem[]>(designsKey));
      if (!newDesign && !latest) latest = latestForRoom(room.id, await queryClient.fetchQuery({ ...designsQuery, staleTime: 0 }));
      const design = latest ?? await createDesign(room.id, room.name);
      router.push({ pathname: '/editor/[designId]', params: { designId: design.id, ...intent.options } });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'QUOTA_EXCEEDED') goToPlans(error);
      else throw error;
    }
  })().finally(() => { opening.delete(operationKey); });
  opening.set(operationKey, Object.assign(intent, { task }));
  return task;
}
