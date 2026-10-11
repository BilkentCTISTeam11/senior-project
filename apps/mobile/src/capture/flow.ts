import { ApiError, type Me } from '@keyif/api-client';
import { createDesign } from '../rooms/rooms.api';
import { createCaptureRoom } from './capture.api';
import { useSession } from '../auth/session';
import { upsertCaptureSummary } from './summaryStorage';
import { useCaptureStore } from './store';
import { validateCapturedOpenings } from '../rooms/configurator';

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
  if (!state.name.trim() || validateCapturedOpenings(state.input.floorPolygon, state.input.openings, state.input.ceilingHeight).some((issue) => issue.blocking)) return null;
  const principalId = useSession.getState().principal?.id;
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
      if (principalId) {
        void upsertCaptureSummary(principalId, {
          roomId, savedAt: Date.now(), hints: state.hints, warnings: state.warnings,
          objects: state.input.capturedObjects.map((object, index) => ({
            category: object.category,
            ...(state.meta?.objects[index]?.attributes ? { attributes: state.meta.objects[index]!.attributes } : {}),
          })),
        }).catch(() => {});
      }
    }
    const design = await createDesign(roomId, state.name.trim());
    return useCaptureStore.getState().input === state.input ? design.id : null;
  } finally {
    useCaptureStore.setState({ saving: false });
  }
}
