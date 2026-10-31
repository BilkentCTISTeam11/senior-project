import { ApiError, type Me } from '@keyif/api-client';
import { createDesign } from '../rooms/rooms.api';
import { createCaptureRoom } from './capture.api';
import { useSession } from '../auth/session';
import { upsertCaptureSummary } from './summaryStorage';
import { useCaptureStore } from './store';
import { validateCapturedOpenings } from '../rooms/configurator';
import { CAPTURE_CONSENT_TEXT_VERSION } from '../i18n';
import { stripCaptureColors } from './colors';
import { deriveLevel, type LevelState } from './levels';
import type { CaptureMeta, CaptureRoomInput } from './types';
import { deriveRoomStructure } from './structures';
import { kindAllowed, OpeningCaptureConfidenceSchema, OpeningKindSchema, roomPlanBaseKey } from '@keyif/scene-schema';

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
export interface CapturePayloadState {
  input: CaptureRoomInput;
  meta: CaptureMeta | null;
  level: LevelState | null;
  typeConfirmed?: readonly boolean[];
  structureOptOut?: readonly boolean[];
  saveColors: boolean;
}
/**
 * The capture body the single-room review saves (P3-2 §4.1): structures, ceiling areas and the raised area derived
 * from the review state; converted objects removed; colours only when kept. With a fresh state (no corrections, the
 * level candidate off by default) it is the "user changed nothing" payload a home-capture room is saved with. A
 * blocked raised-area candidate is dropped (never sent).
 */
export function buildCapturePayload(state: CapturePayloadState, level = deriveLevel(state.input, state.meta, state.level)) {
  const derived = deriveRoomStructure(state.input, state.meta, state.typeConfirmed ?? [], state.structureOptOut ?? [], level.savedArea);
  const convertedIds = [...derived.convertedIds, ...level.convertedIds];
  const payloadInput = state.saveColors ? state.input : stripCaptureColors(state.input);
  const remaining = payloadInput.capturedObjects.filter((_, index) => !convertedIds.includes(index));
  const payload: CaptureRoomInput = {
    ...payloadInput,
    openings: payloadInput.openings.map(captureOpeningInput),
    capturedObjects: remaining,
    ...(derived.structures.length ? { structures: derived.structures } : {}),
    ...(derived.ceilingAreas.length ? { ceilingAreas: derived.ceilingAreas } : {}),
    ...(level.savedArea ? { raisedAreas: [level.savedArea] } : {}),
  };
  return { payload, convertedIds };
}
/**
 * P3-2f §3.2: the opening's `kind` (the review's choice) and `captureConfidence` (RoomPlan's, set by
 * `normalizeCapture`) are sent when valid; a kind that does not fit the type is left out, so the API never answers
 * `OPENING_KIND_INVALID`.
 */
function captureOpeningInput(opening: CaptureRoomInput['openings'][number]): CaptureRoomInput['openings'][number] {
  const { kind, captureConfidence, ...rest } = opening;
  return {
    ...rest,
    ...(kind && OpeningKindSchema.safeParse(kind).success && kindAllowed(kind, opening.type) ? { kind } : {}),
    ...(captureConfidence && OpeningCaptureConfidenceSchema.safeParse(captureConfidence).success ? { captureConfidence } : {}),
  };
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
      const { payload, convertedIds } = buildCapturePayload({ ...state, input: state.input }, level);
      const room = await createCaptureRoom({
        ...payload,
        name: state.name.trim(),
        ...(state.consent ? { consent: true, consentVersion: CAPTURE_CONSENT_TEXT_VERSION } : {}),
      });
      if (useCaptureStore.getState().input !== state.input) return null;
      roomId = room.id;
      useCaptureStore.setState({ roomId });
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
