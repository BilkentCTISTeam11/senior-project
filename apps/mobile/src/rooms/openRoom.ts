import { ApiError, type Design, type Room } from '@keyif/api-client';
import { router } from 'expo-router';
import { queryClient } from '../api/queryClient';
import { createDesign, designsKey, designsQuery } from './rooms.api';

import type { EditorLinkOptions } from '../editor/bridge';

type RoomIdentity = Pick<Room, 'id' | 'name'>;
const opening = new Map<string, { task: Promise<void>; options: EditorLinkOptions }>();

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
      const latestForRoom = (designs: Design[] = []) => designs.filter((design) => design.roomId === room.id)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
      // Existing designs open immediately, including offline. An empty cache needs a fresh read before creation.
      let latest = newDesign ? undefined : latestForRoom(queryClient.getQueryData<Design[]>(designsKey));
      if (!newDesign && !latest) latest = latestForRoom(await queryClient.fetchQuery({ ...designsQuery, staleTime: 0 }));
      const design = latest ?? await createDesign(room.id, room.name);
      router.push({ pathname: '/editor/[designId]', params: { designId: design.id, ...intent.options } });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'QUOTA_EXCEEDED') {
        router.push({ pathname: '/plans', params: { reason: 'quota' } });
      } else throw error;
    }
  })().finally(() => { opening.delete(operationKey); });
  opening.set(operationKey, Object.assign(intent, { task }));
  return task;
}
