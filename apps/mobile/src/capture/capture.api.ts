import { unwrap, type Room } from '@keyif/api-client';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { refreshRooms } from '../rooms/rooms.api';
import type { CaptureRoomInput } from './types';

export async function createCaptureRoom(
  body: CaptureRoomInput & { name: string; consent?: boolean; consentVersion?: number },
) {
  const room = await unwrap<Room>(client.POST('/api/v1/rooms/capture', { body }));
  // Cache failures must never conceal a successful POST and cause a duplicate save.
  void refreshRooms().catch(() => {});
  return room;
}
export async function withdrawCaptureConsent() {
  await unwrap<void>(client.POST('/api/v1/users/me/consents/capture/withdraw'));
  await queryClient.invalidateQueries({ queryKey: ['me'] });
}
