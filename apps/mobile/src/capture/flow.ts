import { ApiError, type Me } from '@keyif/api-client';
import { createDesign } from '../rooms/rooms.api';
import { createCaptureRoom } from './capture.api';
import { useSession } from '../auth/session';
import { upsertCaptureSummary } from './summaryStorage';
import { pairSavedObjects, uploadObjectCrops } from './objectCropUpload';
import { suggestedObjectIndices, useCaptureStore } from './store';
import { validateCapturedOpenings } from '../rooms/configurator';
import { CAPTURE_CONSENT_TEXT_VERSION } from '../i18n';
import { stripCaptureColors } from './colors';
import { deriveLevel } from './levels';
import { deriveRoomStructure } from './structures';
import { roomPlanBaseKey } from '@keyif/scene-schema';

export function hasActiveCaptureConsent(consents: Me['consents'] | undefined) {
  return !!consents?.some((c) => c.type === 'CAPTURE' && c.withdrawnAt === null);
}
export function hasCurrentCaptureConsent(consents: Me['consents'] | undefined, required: number) {
  // Legacy rows accepted v2; this fallback must stay 2 when the displayed text advances.
  return !!consents?.some((c) => c.type === 'CAPTURE' && c.withdrawnAt === null && (c.textVersion ?? 2) >= required);
}
export function captureConsentRequiredVersion(me: Partial<Pick<Me, 'consentRequirements'>> | undefined) {
  return Math.max(me?.consentRequirements?.CAPTURE ?? CAPTURE_CONSENT_TEXT_VERSION, CAPTURE_CONSENT_TEXT_VERSION);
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
export function captureErrorRoute(error: unknown): 'capture' | 'quota' | 'consent' | 'outdated' | 'geometry' | null {
  if (!(error instanceof ApiError)) return null;
  if (['RAISED_AREA_INVALID', 'STRUCTURE_INVALID', 'CEILING_AREA_INVALID'].includes(error.code)) return 'geometry';
  if (error.code === 'FEATURE_NOT_IN_PLAN') return 'capture';
  if (error.code === 'QUOTA_EXCEEDED') return 'quota';
  if (error.code === 'CAPTURE_CONSENT_REQUIRED') return 'consent';
  if (error.code === 'CAPTURE_CONSENT_OUTDATED') return 'outdated';
  return null;
}
export async function saveCapture(): Promise<string | null> {
  const state = useCaptureStore.getState();
  if (!state.input || state.saving || state.colorStripPending) return null;
  if (!state.name.trim() || validateCapturedOpenings(state.input.floorPolygon, state.input.openings, state.input.ceilingHeight).some((issue) => issue.blocking)) return null;
  const level = deriveLevel(state.input, state.meta, state.level);
  if (!state.roomId && level.level?.enabled && level.reason) return null;
  const principalId = useSession.getState().principal?.id;
  useCaptureStore.setState({ saving: true });
  try {
    let roomId = state.roomId;
    if (!roomId) {
      const derived = deriveRoomStructure(state.input, state.meta, state.typeConfirmed, state.structureOptOut, level.savedArea);
      // Suggestions the user did not add are never uploaded.
      const convertedIds = [...derived.convertedIds, ...level.convertedIds,
        ...suggestedObjectIndices(state.meta, state.input.capturedObjects.length)];
      const payloadInput = state.saveColors ? state.input : stripCaptureColors(state.input);
      const remaining = payloadInput.capturedObjects.filter((_, index) => !convertedIds.includes(index));
      const room = await createCaptureRoom({
        ...payloadInput,
        capturedObjects: remaining,
        ...(derived.structures.length ? { structures: derived.structures } : {}),
        ...(derived.ceilingAreas.length ? { ceilingAreas: derived.ceilingAreas } : {}),
        ...(level.savedArea ? { raisedAreas: [level.savedArea] } : {}),
        name: state.name.trim(),
        ...(state.consent ? { consent: true, consentVersion: CAPTURE_CONSENT_TEXT_VERSION } : {}),
      });
      if (useCaptureStore.getState().input !== state.input) return null;
      roomId = room.id;
      useCaptureStore.setState({ roomId });
      if (principalId && state.rawScanId) {
        // M9-1b3: after the save only, flagged accounts only (checked inside), never awaited and never failing the save.
        // Uploaded under the saved object ids; the server keeps the order of `remaining`.
        const sent = payloadInput.capturedObjects.flatMap((object, index) =>
          convertedIds.includes(index) ? [] : [{ sourceId: state.meta?.objects[index]?.sourceId, category: object.category }]);
        const keptObjects = pairSavedObjects(sent, room.document);
        void uploadObjectCrops({ roomId, rawScanId: state.rawScanId, ownerKey: principalId, keptObjects, ...(state.meta?.frame ? { frame: state.meta.frame } : {}) }).catch(() => {});
      }
      if (principalId) {
        void upsertCaptureSummary(principalId, {
          roomId, savedAt: Date.now(), hints: state.hints, warnings: state.warnings,
          objects: state.input.capturedObjects.flatMap((object, index) => {
            if (convertedIds.includes(index)) return [];
            const attrs = state.meta?.objects[index]?.attributes;
            // V1 raw scans have no attributes; older stored objects also lack rawCategory.
            return [{
              category: object.category,
              ...(attrs && object.rawCategory !== undefined && (object.category === roomPlanBaseKey(object.rawCategory, attrs)
                || object.category === state.meta?.objects[index]?.classification?.key)
                ? { attributes: attrs } : {}),
            }];
          }),
        }).catch(() => {});
      }
    }
    const design = await createDesign(roomId, state.name.trim());
    return useCaptureStore.getState().input === state.input ? design.id : null;
  } finally {
    useCaptureStore.setState({ saving: false });
  }
}
