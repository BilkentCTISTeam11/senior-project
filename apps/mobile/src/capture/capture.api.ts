import { unwrap, type Room } from '@keyif/api-client';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { refreshRooms } from '../rooms/rooms.api';
import type { DetectionSummaryInput } from '@keyif/scene-schema';
import { postWithCaptureQuality } from './captureQuality';
import type { CaptureRoomInput } from './types';

export async function createCaptureRoom(
  body: CaptureRoomInput & { name: string; consent?: boolean; consentVersion?: number; detectionSummary?: DetectionSummaryInput },
) {
  // M9-1f B1: `detectionSummary` is added by the API's DTO; until the generated client type has it, the body variable is passed as is.
  // M9-7b S2: `captureQuality` only goes to an API that lists `capture-quality@1`.
  const room = await postWithCaptureQuality(body, (shaped) => unwrap<Room>(client.POST('/api/v1/rooms/capture', { body: shaped })));
  // Cache failures must never conceal a successful POST and cause a duplicate save.
  void refreshRooms().catch(() => {});
  return room;
}
export async function withdrawCaptureConsent() {
  await unwrap<void>(client.POST('/api/v1/users/me/consents/capture/withdraw'));
  await queryClient.invalidateQueries({ queryKey: ['me'] });
}
