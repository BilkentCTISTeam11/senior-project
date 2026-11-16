import { consentCurrent, latestDetectorWithdrawal, withdrawalCutoff, type ConsentMe } from './detectorConsent';
import type { HomeRoomMarks } from './homeCapture';
import type { CaptureMark, CaptureResult } from './types';

/**
 * M9-2 §6.3: the pure parts of the home uploader's detector handling (the room file's `marks` field, the merge into a copy of the scan, the
 * detection-free body, the response count). No network, no store; `homeUploader.ts` calls these.
 */

/** Why a room went up without (all of) its detector items: written to the ledger room's `detections.reason`. */
export type DetectionReason = 'NO_CONSENT' | 'API_400' | 'BUILD_ERROR' | 'LATE' | 'FAILED';
export interface LedgerDetections {
  /** DETECTOR objects of the stored room, counted from the POST response (a replay reports what the server holds). */
  included: number;
  reason?: DetectionReason;
  /** The build fallback had to leave the person's own marks out too (the last step of `BUILD_ERROR`): how many. The review says so. */
  manualDropped?: number;
}

/**
 * M9-2 D11: may this room still send its detected items? Re-checked per room, right before the room's payload is planned, because a pass can run
 * for minutes and `/me` changes meanwhile: DETECTOR must be current in the pass's `/me` AND in the cache now, no withdrawal may be between its cache
 * mark and the API answer, and the session must not have started before the latest DETECTOR withdrawal (the cutoff the native strip uses; defence
 * in depth for a strip that raced the pass's room read). The server tripwire is the last line.
 */
export function detectionsAllowed(input: { passMe: ConsentMe | undefined; cachedMe: ConsentMe | undefined; withdrawalInFlight: boolean; sessionStartedAt: string | null | undefined }): boolean {
  if (input.withdrawalInFlight) return false;
  if (!consentCurrent(input.passMe, 'DETECTOR') || !consentCurrent(input.cachedMe, 'DETECTOR')) return false;
  const started = input.sessionStartedAt ? Date.parse(input.sessionStartedAt) : NaN;
  if (!Number.isFinite(started)) return true;
  return ![input.passMe, input.cachedMe].some((me) => {
    const withdrawnAt = latestDetectorWithdrawal(me);
    return withdrawnAt !== undefined && started < withdrawalCutoff(me, withdrawnAt);
  });
}

/** The most items a room file's `marks` field may hold (40 manual + 60 detected, spec §5.1). */
export const HOME_MARKS_MAX_ITEMS = 100;

/**
 * The room file's `marks` field, or null when it is absent or not what native writes (`version === 1`, an `items` array of at most 100 plain
 * objects): anything else counts as absent, so a corrupt field costs the marks and never the room.
 */
export function homeRoomMarks(value: unknown): HomeRoomMarks | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const field = value as Partial<HomeRoomMarks>;
  if (field.version !== 1 || !Array.isArray(field.items) || field.items.length > HOME_MARKS_MAX_ITEMS) return null;
  if (!field.items.every((item) => !!item && typeof item === 'object' && !Array.isArray(item))) return null;
  return field as HomeRoomMarks;
}

export interface HomeDetectionPlan {
  /** The room file carried a valid `marks` field: the detector pipeline ran for this room (the ledger note is written only then). */
  present: boolean;
  manual: CaptureMark[];
  /** Detected items that may be sent: empty unless DETECTOR is current. */
  detected: CaptureMark[];
  /** Why detected items are missing: the consent, a late or failed snapshot, or a withdrawal strip. Absent when nothing is missing. */
  reason?: DetectionReason;
}

const isDetected = (mark: CaptureMark) => mark.origin === 'detected';

/**
 * What a room sends from its `marks`: manual items always, detected items only while `allowDetected` (DETECTOR current at upload time, re-checked
 * by the caller from `/me`). The server tripwire is the last line.
 */
export function planHomeDetections(value: unknown, allowDetected: boolean): HomeDetectionPlan {
  const marks = homeRoomMarks(value);
  if (!marks) return { present: false, manual: [], detected: [] };
  const manual = marks.items.filter((mark) => !isDetected(mark));
  const stored = marks.items.filter(isDetected);
  const detected = allowDetected ? stored : [];
  const reason: DetectionReason | undefined = !allowDetected && stored.length > 0 ? 'NO_CONSENT'
    : marks.state === 'stripped' ? 'NO_CONSENT'
      : marks.state === 'late' ? 'LATE'
        : marks.state === 'failed' ? 'FAILED' : undefined;
  return { present: true, manual, detected, ...(reason ? { reason } : {}) };
}

/**
 * A copy of the room's scan that also carries `items` as its `marks` (hard rule H3: the file's own scan is never changed). Only a v2 scan reads
 * marks. An existing `marks` array (a native scan has none in the room file) is kept in front.
 */
export function withRoomMarks<T extends CaptureResult>(scan: T, items: readonly CaptureMark[]): T {
  if (!items.length || scan.version !== 2) return scan;
  return { ...scan, marks: [...(scan.marks ?? []), ...items] };
}

/** `capturedObjects` of the stored room document, as the loosely typed response carries it (the `postedSpace` cast), counted by `source`. */
export function countDetectorObjects(document: unknown): number {
  const objects = (document as { capturedObjects?: unknown } | null | undefined)?.capturedObjects;
  return Array.isArray(objects) ? objects.filter((object) => (object as { source?: unknown } | null)?.source === 'DETECTOR').length : 0;
}

/** The body without its DETECTOR objects, or null when it sends none. */
export function withoutDetectorObjects<T extends { capturedObjects: { source?: string }[] }>(body: T): T | null {
  if (!body.capturedObjects.some((object) => object.source === 'DETECTOR')) return null;
  return { ...body, capturedObjects: body.capturedObjects.filter((object) => object.source !== 'DETECTOR') };
}
