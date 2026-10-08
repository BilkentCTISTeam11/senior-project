import { ApiError, type Me } from '@keyif/api-client';
import { createDesign } from '../rooms/rooms.api';
import { createCaptureRoom } from './capture.api';
import { useCaptureStore } from './store';

export function hasCaptureConsent(consents: Me['consents'] | undefined) {
  return !!consents?.some((c) => c.type === 'CAPTURE' && c.withdrawnAt === null);
}
export function captureEntry(capability: 'A' | 'B' | 'C', enabled: boolean | undefined) {
  if (capability === 'A' && enabled === undefined) return 'hidden';
  return capability === 'A'
    ? enabled
      ? 'capture'
      : 'premium'
    : capability === 'B'
      ? 'depth'
      : 'hidden';
}
export function captureErrorRoute(error: unknown): 'capture' | 'quota' | 'consent' | null {
  if (!(error instanceof ApiError)) return null;
  if (error.code === 'FEATURE_NOT_IN_PLAN') return 'capture';
  if (error.code === 'QUOTA_EXCEEDED') return 'quota';
  if (error.code === 'CAPTURE_CONSENT_REQUIRED') return 'consent';
  return null;
}
export async function saveCapture(): Promise<string | null> {
  const state = useCaptureStore.getState();
  if (!state.input || state.saving) return null;
  useCaptureStore.setState({ saving: true });
  try {
    let roomId = state.roomId;
    if (!roomId) {
      const room = await createCaptureRoom({
        ...state.input,
        name: state.name.trim(),
        ...(state.consent ? { consent: true } : {}),
      });
      if (useCaptureStore.getState().input !== state.input) return null;
      roomId = room.id;
      useCaptureStore.setState({ roomId });
    }
    const design = await createDesign(roomId, state.name.trim());
    return useCaptureStore.getState().input === state.input ? design.id : null;
  } finally {
    useCaptureStore.setState({ saving: false });
  }
}
