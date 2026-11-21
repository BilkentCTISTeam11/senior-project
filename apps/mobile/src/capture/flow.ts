import { apertureRectanglesOverlap, validateStructureOpenings } from '@keyif/scene-engine';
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
import { deriveLevel, type LevelState } from './levels';
import type { FloorStepState } from './floorStep';
import { MAX_DROPPED_ITEMS, type CaptureMeta, type CaptureRoomInput, type CaptureWarning, type DroppedOpening, type SurfaceSuggestion } from './types';
import { deriveRoomStructure } from './structures';
import { apiDrops, recheckInteriorWalls, type StructureOpeningInput } from './interiorWalls';
import i18n from '../i18n';
import { toast } from '../ui/Toast';
import { kindAllowed, OpeningCaptureConfidenceSchema, OpeningKindSchema, roomPlanBaseKey } from '@keyif/scene-schema';
import type { DetectionSummaryInput } from '@keyif/scene-schema';
import { buildDetectionSummary, shownSurfaceRows } from './surfaceLane';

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
/**
 * E22c: scanned openings that overlap with another type (or a manual mark) are never merged away; the room is not sent
 * until the user fixes them. `sources` are the raw scan entries (doors, then windows, then openings) involved, so the
 * home review can offer to leave one out and retry. Local only.
 */
export class CaptureOpeningConflictError extends Error {
  readonly sources: number[];
  /** The reasons in words (`capture.openings.reasons.*` keys), always at least one. */
  readonly reasons: string[];
  constructor(message: string, sources: number[] = [], reasons: string[] = ['OVERLAP']) {
    super(message);
    this.sources = sources;
    this.reasons = reasons.length ? reasons : ['OVERLAP'];
  }
}
/** The interior (structure) openings with the defaults the engine's validators expect (id, sill, swing). */
export function structureOpeningsWithDefaults(input: Pick<CaptureRoomInput, 'structureOpenings'>) {
  return (input.structureOpenings ?? []).map((opening, i) => ({ ...opening, id: opening.id ?? `so-${i}`, sillHeight: opening.sillHeight ?? 0, swing: opening.swing ?? 'NONE' as const }));
}
/** Interior-opening overlaps of a captured room (each is a blocking review issue). */
export function structureOpeningOverlaps(input: Pick<CaptureRoomInput, 'ceilingHeight' | 'structures' | 'structureOpenings'>) {
  return validateStructureOpenings({ ceilingHeight: input.ceilingHeight, structures: input.structures ?? [], structureOpenings: structureOpeningsWithDefaults(input) })
    .filter((issue) => issue.code === 'STRUCTURE_OPENING_OVERLAP');
}
export interface CapturePayloadState {
  input: CaptureRoomInput;
  meta: CaptureMeta | null;
  level: LevelState | null;
  /** LV-3 part 2: the answer to the measured floor step; absent: not answered (nothing is sent). */
  floorStep?: FloorStepState | null;
  typeConfirmed?: readonly boolean[];
  structureOptOut?: readonly boolean[];
  saveColors: boolean;
  /**
   * M9-1f B1: the "Masa/raf üstü" rows to describe in the body's `detectionSummary` (the rows the card showed and the user did not dismiss).
   * The caller decides who may send one (ROOM_DETECTOR and an active DETECTOR consent); absent or empty sends none.
   */
  surfaceRows?: readonly SurfaceSuggestion[];
}
/** The capture body: the room input plus the optional detection summary (the generated client types it as an open object, so it is omitted from the room input and typed here). */
export type CaptureBody = CaptureRoomInput & { detectionSummary?: DetectionSummaryInput };
/**
 * The capture body the single-room review saves (P3-2 §4.1): structures, ceiling areas and the raised area derived
 * from the review state; converted objects removed; colours only when kept. With a fresh state (no corrections, the
 * level candidate off by default) it is the "user changed nothing" payload a home-capture room is saved with. A
 * blocked raised-area candidate is dropped (never sent).
 */
export function buildCapturePayload(state: CapturePayloadState, level = deriveLevel(state.input, state.meta, state.level, state.floorStep ?? null)) {
  const outerIssues = validateCapturedOpenings(state.input.floorPolygon, state.input.openings, state.input.ceilingHeight).filter((issue) => issue.blocking);
  const structureOpenings = structureOpeningsWithDefaults(state.input);
  const interiorOverlaps = structureOpeningOverlaps(state.input);
  if (outerIssues.length || interiorOverlaps.length) {
    const sources = new Set<number>();
    for (const issue of outerIssues) for (const source of state.meta?.openings[issue.index]?.sourceIndices ?? []) sources.add(source);
    // The overlap issue names only the later opening of a pair; both belong to the conflict.
    structureOpenings.forEach((a, i) => structureOpenings.slice(i + 1).forEach((b, k) => {
      if (a.structureId !== b.structureId || !apertureRectanglesOverlap(a, b)) return;
      for (const at of [i, i + 1 + k]) for (const source of state.meta?.structureOpeningSources?.[at] ?? []) sources.add(source);
    }));
    const reasons = [...new Set([...outerIssues.map((issue) => issue.reason as string), ...(interiorOverlaps.length ? ['OVERLAP'] : [])])];
    throw new CaptureOpeningConflictError('Opening conflict requires review', [...sources].sort((a, b) => a - b), reasons);
  }

  // P3-2g §6.1 defence re-check: the scanned interior walls against the current outer openings. The review gate
  // (§6.2) blocks such a save first; anything left out here is returned and recorded, never dropped quietly.
  const interior = recheckInteriorWalls({
    floorPolygon: state.input.floorPolygon, ceilingHeight: state.input.ceilingHeight, openings: state.input.openings,
    structures: state.input.structures ?? [], structureOpenings: state.input.structureOpenings ?? [],
  });
  const input: CaptureRoomInput = { ...state.input, structures: interior.structures, structureOpenings: interior.structureOpenings };
  const derived = deriveRoomStructure(input, state.meta, state.typeConfirmed ?? [], state.structureOptOut ?? [], level.reviewArea);
  // M9: detector suggestions the user did not add are never uploaded.
  const convertedIds = [...derived.convertedIds, ...level.convertedIds, ...suggestedObjectIndices(state.meta, state.input.capturedObjects.length)];
  const payloadInput = state.saveColors ? state.input : stripCaptureColors(state.input);
  // P3-2g-h A3/R4: a bulkhead made a ceiling area stays as a hidden object (the home sheet's "Bu bir dolap" shows it
  // again); columns and walls made from objects, and the level's source, are removed.
  const remaining = payloadInput.capturedObjects.flatMap((object, index) => derived.bulkheadIds.includes(index) ? [{ ...object, visible: false }]
    : convertedIds.includes(index) ? [] : [object]);
  // M9-1f B1: review index -> payload index of the objects that survive as visible, real RoomPlan objects (not converted, not suggested, not a
  // bulkhead kept hidden): the only ones a lane item may rest on. The one map both the summary's `carrierIndex` and the hand-off keys use.
  const carriers = new Map<number, number>();
  let position = 0;
  payloadInput.capturedObjects.forEach((object, index) => {
    if (derived.bulkheadIds.includes(index)) { position += 1; return; }
    if (convertedIds.includes(index)) return;
    if (object.visible !== false) carriers.set(index, position);
    position += 1;
  });
  const detectionSummary = state.surfaceRows?.length ? buildDetectionSummary(state.surfaceRows, state.input.capturedObjects, carriers) : undefined;
  const { structures: _hosts, structureOpenings: _hostOpenings, ...rest } = payloadInput;
  const structures = [...interior.structures, ...derived.structures];
  const payload: CaptureBody = {
    ...rest,
    openings: payloadInput.openings.map(captureOpeningInput),
    capturedObjects: remaining,
    // Sent only when non-empty, so an API without P3-2g never sees the key for a room without interior walls.
    ...(structures.length ? { structures } : {}),
    ...(interior.structureOpenings.length ? { structureOpenings: interior.structureOpenings.map(captureStructureOpeningInput) } : {}),
    ...(derived.ceilingAreas.length ? { ceilingAreas: derived.ceilingAreas } : {}),
    ...(level.savedArea ? { raisedAreas: [level.savedArea] } : {}),
    ...(detectionSummary ? { detectionSummary } : {}),
  };
  const hostIds = interior.structures.map((host) => host.id);
  return {
    payload, convertedIds, interiorDropped: interior.dropped,
    /** M9-1f B1: review index -> payload index of the objects a lane item may rest on (visible, kept, real objects). */
    carriers,
    /** P3-2g-h A3: the converted bulkheads, sent as hidden objects (so the scan summary keeps them too). */
    bulkheadIds: derived.bulkheadIds,
    /** Every scanned interior wall sent (hosts and plain walls); the last fallback removes them all (§6.4). */
    hostIds,
    /** P3-2g-g R9: the plain walls sent (no structure opening); the first fallback removes only these. */
    plainIds: hostIds.filter((id) => !interior.structureOpenings.some((opening) => opening.structureId === id)),
    /** P3-2g-g R7: plain walls the re-check left out (an outer door or window was moved into them). */
    wallsRemoved: interior.wallsRemoved,
  };
}

/**
 * M9-1f B1: review index -> payload index of the objects a lane item may rest on, for the state that was (or is about to be) saved. The
 * hand-off reads it after Save so that a keyed chip exists exactly where the summary linked a carrier; empty when the body cannot be built.
 */
export function captureCarriers(state: CapturePayloadState): ReadonlyMap<number, number> {
  try { return buildCapturePayload(state).carriers; } catch { return new Map(); }
}

/** P3-2g §6.1: as `captureOpeningInput`, for an interior-wall opening (a kind that does not fit is left out). */
function captureStructureOpeningInput(opening: StructureOpeningInput): StructureOpeningInput {
  const { kind, captureConfidence, ...rest } = opening;
  return {
    ...rest,
    ...(kind && OpeningKindSchema.safeParse(kind).success && kindAllowed(kind, opening.type) ? { kind } : {}),
    ...(captureConfidence && OpeningCaptureConfidenceSchema.safeParse(captureConfidence).success ? { captureConfidence } : {}),
  };
}

/**
 * P3-2g §6.4: whether the API refused a capture body because of its interior walls (or an API without P3-2g refused
 * the `structureOpenings` key), so the room is retried once without them.
 */
export function isInteriorWallRejection(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (['STRUCTURE_INVALID', 'STRUCTURE_OPENING_INVALID'].includes(error.code)) return true;
  const details: unknown[] = Array.isArray(error.details) ? error.details : [];
  // VALIDATION_FAILED only when it is about the structures: a class-validator message naming them, or a document
  // schema (zod) issue whose path starts with them. Any other invalid field is not retried.
  if (error.code === 'VALIDATION_FAILED') {
    return details.some((detail) => typeof detail === 'string' ? /structure/i.test(detail)
      : !!detail && typeof detail === 'object' && Array.isArray((detail as { path?: unknown }).path)
        && ['structures', 'structureOpenings'].includes(String((detail as { path: unknown[] }).path[0])));
  }
  // An API without P3-2g that answers in another shape: a 400 naming the non-whitelisted structure keys.
  return error.statusCode === 400 && [error.message, ...details]
    .some((text) => typeof text === 'string' && /should not exist/.test(text) && /structure/i.test(text));
}

/**
 * M9-1f B1: whether the API refused the body because of its `detectionSummary` (an API without the field answers a 400 "property
 * detectionSummary should not exist"), or a 413 (review N6: the summary pushed a large scan over the body limit), so the room is retried once
 * without it. Deliberately disjoint from `isInteriorWallRejection`: a 400 whose text or issue path names the field, or any 413.
 */
export function isDetectionSummaryRejection(error: unknown): boolean {
  if (error instanceof ApiError && error.statusCode === 413) return true;
  if (!(error instanceof ApiError) || error.statusCode !== 400) return false;
  const details: unknown[] = Array.isArray(error.details) ? error.details : [];
  return [error.message, ...details].some((text) => typeof text === 'string' ? /detectionSummary/.test(text)
    : !!text && typeof text === 'object' && Array.isArray((text as { path?: unknown }).path) && (text as { path: unknown[] }).path[0] === 'detectionSummary');
}

/**
 * P3-2g-g R9: the body without the plain interior walls (`plainIds`), keeping the hosts and their openings. Null when it
 * sends none.
 */
export function withoutPlainWalls<T extends Pick<CaptureRoomInput, 'structures' | 'structureOpenings'>>(body: T, plainIds: readonly string[]): T | null {
  const plain = new Set(plainIds);
  if (!(body.structures ?? []).some((structure) => plain.has(structure.id))) return null;
  const { structures, ...rest } = body;
  const kept = (structures ?? []).filter((structure) => !plain.has(structure.id));
  return { ...rest, ...(kept.length ? { structures: kept } : {}) } as T;
}

/**
 * P3-2g-g R9: the bodies to retry, in order, after the API refused a body for its interior walls: first without the
 * plain walls (when it sends any), then without every scanned interior wall and structure opening. Each comes with the
 * openings it leaves out (`INTERIOR_WALL` / `API`), the scanned walls it still sends and the plain walls it leaves out.
 */
export function interiorWallRetries<T extends Pick<CaptureRoomInput, 'structures' | 'structureOpenings'>>(body: T, ids: { hostIds: readonly string[]; plainIds: readonly string[] }):
  { body: T; dropped: DroppedOpening[]; wallsSent: number; plainRemoved: number }[] {
  const sent = (candidate: T) => (candidate.structures ?? []).filter((structure) => ids.hostIds.includes(structure.id)).length;
  const plainRemoved = (body.structures ?? []).filter((structure) => ids.plainIds.includes(structure.id)).length;
  const plainless = withoutPlainWalls(body, ids.plainIds);
  const bare = withoutInteriorWalls(plainless ?? body, ids.hostIds);
  return [
    ...(plainless ? [{ body: plainless, dropped: [], wallsSent: sent(plainless), plainRemoved }] : []),
    ...(bare ? [{ body: bare.body, dropped: bare.dropped, wallsSent: 0, plainRemoved }] : []),
  ];
}

/**
 * P3-2g §6.4: the body without the scanned interior walls (`hostIds`) and without every structure opening; object
 * structures are kept. `dropped` lists the removed openings as `INTERIOR_WALL` / `API`. Null when there is nothing to
 * remove (no retry).
 */
export function withoutInteriorWalls<T extends Pick<CaptureRoomInput, 'structures' | 'structureOpenings'>>(body: T, hostIds: readonly string[]):
  { body: T; dropped: DroppedOpening[] } | null {
  const hosts = new Set(hostIds);
  const structureOpenings = body.structureOpenings ?? [];
  if (!structureOpenings.length && !(body.structures ?? []).some((structure) => hosts.has(structure.id))) return null;
  const { structures, structureOpenings: _removed, ...rest } = body;
  const kept = (structures ?? []).filter((structure) => !hosts.has(structure.id));
  return { body: { ...rest, ...(kept.length ? { structures: kept } : {}) } as T, dropped: apiDrops(structureOpenings) };
}

/**
 * P3-2g: the stored scan warnings after interior-wall openings were left out at save: added to `OPENINGS_DROPPED`
 * (count and items, at most 20) and taken off `INTERIOR_OPENINGS`. P3-2g-g R8: with `walls`, `INTERIOR_WALLS_FOUND`
 * is lowered to the scanned walls actually saved (`saved`), and the plain walls left out at save (`removed`: by the
 * re-check, or by the API-refusal fallback) are reported as `INTERIOR_WALLS_REMOVED`.
 */
export function warningsWithInteriorDrops(warnings: readonly CaptureWarning[], dropped: readonly DroppedOpening[],
  walls?: { saved: number; removed: number }): CaptureWarning[] {
  const next = withOpeningDrops(warnings, dropped);
  if (!walls) return next;
  const counted = next.flatMap((warning): CaptureWarning[] => warning.code !== 'INTERIOR_WALLS_FOUND' ? [warning]
    : walls.saved > 0 ? [{ code: 'INTERIOR_WALLS_FOUND', params: { count: Math.min(warning.params.count, walls.saved) } }] : []);
  return walls.removed > 0 ? [...counted, { code: 'INTERIOR_WALLS_REMOVED', params: { count: walls.removed } }] : counted;
}
function withOpeningDrops(warnings: readonly CaptureWarning[], dropped: readonly DroppedOpening[]): CaptureWarning[] {
  if (!dropped.length) return [...warnings];
  const existing = warnings.find((warning) => warning.code === 'OPENINGS_DROPPED');
  const items = [...(existing?.code === 'OPENINGS_DROPPED' ? existing.params.items ?? [] : []), ...dropped].slice(0, MAX_DROPPED_ITEMS);
  const count = (existing?.code === 'OPENINGS_DROPPED' ? existing.params.count : 0) + dropped.length;
  const next: CaptureWarning[] = warnings.flatMap((warning): CaptureWarning[] => {
    if (warning.code === 'OPENINGS_DROPPED') return [{ code: 'OPENINGS_DROPPED', params: { count, items } }];
    if (warning.code === 'INTERIOR_OPENINGS') {
      const left = warning.params.count - dropped.length;
      return left > 0 ? [{ code: 'INTERIOR_OPENINGS', params: { count: left } }] : [];
    }
    return [warning];
  });
  return existing ? next : [{ code: 'OPENINGS_DROPPED', params: { count, items } }, ...next];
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
/**
 * `options.detection`: this account may send the surface lane's `detectionSummary` (ROOM_DETECTOR and an active DETECTOR consent, see
 * `detectionSummaryAllowed`); the review passes it from `me`. Without it (and for the home flow) no summary is built.
 */
export async function saveCapture(options: { detection?: boolean } = {}): Promise<string | null> {
  const state = useCaptureStore.getState();
  if (!state.input || state.saving || state.colorStripPending) return null;
  if (!state.name.trim()) return null;
  const blocking = validateCapturedOpenings(state.input.floorPolygon, state.input.openings, state.input.ceilingHeight).find((issue) => issue.blocking);
  if (blocking) {
    toast.show(i18n.t(`capture.openings.reasons.${blocking.reason}`));
    return null;
  }
  const level = deriveLevel(state.input, state.meta, state.level, state.floorStep);
  if (!state.roomId && level.added && level.reason) return null;
  if (structureOpeningOverlaps(state.input).length) {
    // The review screen shows the same reason and disables Save; this is the defence when it is reached another way.
    toast.show(i18n.t('capture.openings.reasons.OVERLAP'));
    return null;
  }
  const principalId = useSession.getState().principal?.id;
  useCaptureStore.setState({ saving: true });
  try {
    let roomId = state.roomId;
    if (!roomId) {
      const { payload, convertedIds, bulkheadIds, interiorDropped, hostIds, plainIds, wallsRemoved } = buildCapturePayload({
        ...state, input: state.input, ...(options.detection ? { surfaceRows: shownSurfaceRows(state) } : {}),
      }, level);
      const initial: CaptureBody & { name: string; consent?: boolean; consentVersion?: number } = {
        ...payload,
        name: state.name.trim(),
        ...(state.consent ? { consent: true, consentVersion: CAPTURE_CONSENT_TEXT_VERSION } : {}),
      };
      let body = initial;
      const dropped = [...interiorDropped];
      let wallsSent = hostIds.length;
      let wallsLeftOut = wallsRemoved;
      let room: Awaited<ReturnType<typeof createCaptureRoom>> | undefined;
      try {
        try {
          room = await createCaptureRoom(body);
        } catch (first) {
          // M9-1f B1: an API without `detectionSummary` refuses the unknown property; retry once without it, then carry on with the interior
          // wall fallbacks from that body (an API old enough to lack both refuses them in the same answer or one after the other).
          if (!body.detectionSummary || !isDetectionSummaryRejection(first)) throw first;
          console.warn('capture save: detectionSummary refused, retrying without it', (first as ApiError).code);
          const { detectionSummary: _refused, ...bare } = body;
          body = bare;
          room = await createCaptureRoom(body);
        }
      } catch (error) {
        // P3-2g §6.4, P3-2g-g R9: retry without the plain interior walls, then without every scanned interior wall
        // and its openings; a refusal for anything else, or of the last retry, is thrown.
        const retries = isInteriorWallRejection(error) ? interiorWallRetries(body, { hostIds, plainIds }) : [];
        if (!retries.length) throw error;
        console.warn('capture save: interior walls refused, retrying without them', (error as ApiError).code);
        for (const [i, retry] of retries.entries()) {
          try {
            room = await createCaptureRoom(retry.body);
            dropped.push(...retry.dropped);
            wallsSent = retry.wallsSent;
            wallsLeftOut += retry.plainRemoved;
            break;
          } catch (retryError) {
            if (i === retries.length - 1 || !isInteriorWallRejection(retryError)) throw retryError;
          }
        }
      }
      if (!room) return null;
      if (useCaptureStore.getState().input !== state.input) return null;
      roomId = room.id;
      useCaptureStore.setState({ roomId, detectionSent: !!body.detectionSummary });
      if (dropped.length) toast.show(i18n.t('capture.openings.interiorDroppedToast', { count: dropped.length }));
      if (principalId && state.rawScanId) {
        // M9-1b3: after the save only, flagged accounts only (checked inside), never awaited and never failing the save.
        // Uploaded under the saved object ids; the server keeps the order of the sent objects (a converted bulkhead is
        // sent as a hidden object, so it is kept in the pairing).
        const sent = state.input.capturedObjects.flatMap((object, index) =>
          convertedIds.includes(index) && !bulkheadIds.includes(index) ? [] : [{ sourceId: state.meta?.objects[index]?.sourceId, category: object.category }]);
        const keptObjects = pairSavedObjects(sent, room.document);
        void uploadObjectCrops({ roomId, rawScanId: state.rawScanId, ownerKey: principalId, keptObjects, ...(state.meta?.frame ? { frame: state.meta.frame } : {}) }).catch(() => {});
      }
      if (principalId) {
        void upsertCaptureSummary(principalId, {
          roomId, savedAt: Date.now(), hints: state.hints,
          warnings: warningsWithInteriorDrops(state.warnings, dropped, { saved: wallsSent, removed: wallsLeftOut }),
          objects: state.input.capturedObjects.flatMap((object, index) => {
            // Aligned with the saved objects: a bulkhead kept hidden (A3) stays, other converted objects are left out.
            if (convertedIds.includes(index) && !bulkheadIds.includes(index)) return [];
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
