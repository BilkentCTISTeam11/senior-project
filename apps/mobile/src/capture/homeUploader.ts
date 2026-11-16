import { ApiError, unwrap, type Me } from '@keyif/api-client';
import { HOME_ROOMS_LIMIT } from './savedHomes';
import { interiorWallAxis } from '@keyif/scene-engine';
import { compensateOriginShift, RoomStructureSchema, StructureOpeningSchema, type SpaceKind, type Vec2 } from '@keyif/scene-schema';
import { CAPTURE_BLOCKS_CAPABILITY, fetchServerCapabilities } from '../api/serverCapabilities';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import i18n from '../i18n';
import { refreshRooms } from '../rooms/rooms.api';
import { buildCapturePayload, CaptureOpeningConflictError, interiorWallRetries, isInteriorWallRejection } from './flow';
import { isWithdrawalInFlight } from './detectorState';
import { countDetectorObjects, detectionsAllowed, planHomeDetections, withoutDetectorObjects, withRoomMarks, type DetectionReason, type HomeDetectionPlan, type LedgerDetections } from './homeDetections';
import { acceptDetectedSuggestions } from './store';
import { describeScanOpenings, excludeScanOpenings, originalOpeningIndex, remainingScanOpenings, sanitizeExcluded, type ScanOpeningDescription } from './openingExclusions';
import { homeUploadGeneration, onHomeCapturesPurged, onHomeDetectorStripped, onHomeUploadsStopped, stopHomeUploads } from './homeCaptureControl';
import {
  deleteHomeCapture,
  listHomeCaptures,
  markHomeCaptureUploaded,
  readHomeCaptureJSON,
  writeHomeCaptureLedger,
  type HomeCaptureChip,
  type HomeCaptureLayoutFile,
  type HomeCaptureRoomFile,
  type HomeCaptureSessionEntry,
  type HomeCaptureSessionFile,
} from './homeCapture';
import {
  fetchHome,
  homeKey,
  postCaptureHomeRoom,
  putCaptureLayout,
  type CaptureHomeRoomBody,
  type CaptureHomeRoomResult,
  type CaptureLayoutBody,
  type HomeDetail,
} from './homeCapture.api';
import { captureConnections, type DoorOpening, type DoorSpace } from './homeDoors';
import { forgetResumeIntent, pruneResumeIntents, clearResumeIntents, readResumeIntent, type ResumeIntent } from './resumeIntents';
import { finalLayoutDelivered, useHomeCaptureStore } from './homeCaptureStore';
import { chipSpace, defaultLevelName, distinctElevations, applyResumeGroup, layoutPlacement, roomName, type CaptureFrame, type HomeRoomPlacement, type ResumeGroup } from './homePlacement';
import { normalizeCapture } from './normalizeCapture';
import { CaptureNormalizationError, DROP_REASONS, DROPPED_OPENING_TYPES, HOST_ISSUES, MAX_DROPPED_ITEMS, type CaptureResult, type DroppedOpening } from './types';

/**
 * P3-2 §5.5 uploader: one sequential queue per session, driven by the JS-owned ledger `upload.json`. Write order per
 * room: POST → ledger (`saved`, ids) → `markHomeCaptureUploaded`. After each saved room and at the end, the layout
 * over the `saved` keys only (R5). No PUT once the session has ended and its final revision is acknowledged (R4).
 */

export type LedgerRoomState = 'pending' | 'saved' | 'failed' | 'removed' | 'deleted';
export interface LedgerRoom {
  captureKey: string;
  state: LedgerRoomState;
  roomId?: string;
  spaceId?: string;
  error?: string;
  /** Kept here because the tombstone drops them. */
  chip?: HomeCaptureChip | null;
  storyHint?: 1 | -1;
  name?: string;
  /** normalizeCapture's frame (§4.2): needed to re-place the room after its scan is gone. */
  frame?: Pick<CaptureFrame, 'rotation' | 'minX' | 'minZ'>;
  /** Minimum corner of the submitted polygon: the server's origin shift for the stored polygon. */
  origin?: Vec2;
  /** A failed room the user dismissed (terminal). */
  dismissed?: boolean;
  /**
   * P3-2f6f: RoomPlan openings `normalizeCapture` could not import (its `OPENINGS_DROPPED` warning), kept for the
   * review badge because the scan is gone after upload. Lost when the ledger is rebuilt from the room files.
   */
  openingsDropped?: number;
  /** P3-2f7d: what was dropped and why (at most 20); written and deleted with `openingsDropped`. Read via `droppedItemsOf`. */
  openingsDroppedItems?: DroppedOpening[];
  /**
   * E22c: scanned openings that overlap with another type; the room is held back until the user leaves one out
   * (`excludedOpenings`, raw scan entry numbers) and retries. Local only, never uploaded.
   */
  openingConflicts?: ScanOpeningDescription[];
  /** The conflict named no scanned entry (a manual mark is involved): `openingConflicts` then lists every scanned opening of the room. */
  openingConflictsAll?: boolean;
  /** Why the room is held back, `capture.openings.reasons.*` keys; read via `conflictReasonsOf`. */
  openingConflictReasons?: string[];
  excludedOpenings?: number[];
  /** "Son odayı sil" after an upload: failed DELETE attempts (non-404 4xx), and the code once given up. */
  deleteAttempts?: number;
  removeFailed?: string;
  /**
   * M9-2 §5.4: the detector's share of the room, written in the `saved` or `failed` write only for a room whose file carried the pipeline's `marks`.
   * `included` is counted from the POST response; `reason` is why detected items were left out in the pass that built the body.
   */
  detections?: LedgerDetections;
}
export interface HomeCaptureLedger {
  version: 1;
  sessionId: string;
  homeId: string | null;
  homeName: string;
  /** Consent text version the user accepted when starting this scan (or in the review's consent card). */
  consentVersion?: number | null;
  /** When that consent was accepted: a withdrawal at or after this time stops the queue. */
  consentAcceptedAt?: string | null;
  /** A POST carrying that consent succeeded, so the server holds the consent row. */
  consentRecorded?: boolean;
  rooms: Record<string, LedgerRoom>;
  /**
   * P3-5a: this session adds rooms to an existing home (the owner chose "Odaya devam / oda ekle"). `levels` is a best-effort snapshot
   * of that home's level elevations for naming new levels; `group` (session frame → home frame) is written by the placement step
   * of P3-5b. Without a group the session's rooms are saved unplaced and the user places them by hand.
   * `baseElevation`: the home's level the scan starts on (chosen before the scan; the session's first storey sits there, later ones above or
   * below it); absent in ledgers of older builds, whose rooms went to the home's lowest level. `homeGone`: the home was deleted (404), so the
   * queue holds until the user chooses to save the session as a new home (`saveResumedAsNewHome`).
   */
  resume?: { homeId: string; baseElevation?: number; homeGone?: boolean; levels?: number[]; group?: ResumeGroup };
  layout: {
    sentRevision: number | null;
    /** layout.json `anchor` the level mapping belongs to; a change resets it (P3-2b iOS review 2). */
    anchor?: number | null;
    /** Level names already chosen for elevations (D3), reused while the anchor holds. */
    levels?: { elevation: number; name: string }[];
    /** A room was saved since the last PUT. */
    dirty?: boolean;
    /** A PUT failed for good at this revision (not retried until the revision or the rooms change). */
    errorRevision?: number | null;
    error?: string;
    /**
     * Review 2 minor 4: the last PUT of a resumed session without a group went out WITHOUT block fields (the API did not list `capture-blocks@1`).
     * It counts as sent for the queue but not as delivered (`finalLayoutDelivered`); a later pass re-reads the capabilities and sends the poses once
     * the API lists them. Cleared by a PUT that carried them.
     */
    degraded?: boolean;
  };
  /** The user closed the review ("Bitti"): the folder may go once every room is terminal. */
  reviewed?: boolean;
}
/** `rooms`: the server's per-home room cap (HOME_LIMIT with `details.what === 'rooms'`); `limit`: any other home limit. */
export type HomeUploadPause = 'quota' | 'limit' | 'rooms' | 'consent' | 'outdated' | 'capture';
export interface HomeSessionView {
  ownerKey: string;
  sessionId: string;
  entry: HomeCaptureSessionEntry;
  session: HomeCaptureSessionFile | null;
  layout: HomeCaptureLayoutFile | null;
  ledger: HomeCaptureLedger;
  paused: HomeUploadPause | null;
  /** The server's limit behind a `rooms` pause (30 today); null for any other pause. Memory only, never stored. */
  pausedLimit?: number | null;
  retrying: boolean;
  running: boolean;
  /** Skipped layout entries of the last PUT (logged, never shown). */
  skipped: number;
  /** A local failure (storage, unexpected error) the queue gave up on after retries. */
  localError?: string | null;
}
// P3-5b: the store and the two pure session predicates live in `homeCaptureStore.ts` (no network, no session module), so a screen can read them without
// loading the whole upload queue; they are re-exported here, where every other module imports them from.
export { finalLayoutAcknowledged, finalLayoutDelivered, sessionEnded, useHomeCaptureStore } from './homeCaptureStore';

class Stopped extends Error {}
const running = new Map<string, Promise<void>>();
const again = new Set<string>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const attempts = new Map<string, number>();
/** Local (non-API) failures per room or per pass; capped, then given up and logged. */
const localErrors = new Map<string, number>();
const LOCAL_ERROR_LIMIT = 3;
const DELETE_ATTEMPT_LIMIT = 3;
/** Review edits waiting for the queue: applied at the start of the next pass, so no write is lost. */
const pendingMutations = new Map<string, ((ledger: HomeCaptureLedger) => void)[]>();
/** Sessions whose queued re-run was requested by a user action: it runs even when the pass set a backoff. */
const forced = new Set<string>();
/** Parsed room files of sessions that no native writer touches any more (not active), by index. */
const fileCache = new Map<string, Map<number, HomeCaptureRoomFile>>();
const RETRY_BASE_MS = 2_000;
const RETRY_MAX_MS = 60_000;
const jobKey = (ownerKey: string, sessionId: string) => `${ownerKey}:${sessionId}`;
/** The session left this phone (its folder is gone): it no longer holds a pending block back. */
const forgetLocalSession = (state: { localSessions: string[] | null }, sessionId: string): { localSessions: string[] | null } =>
  ({ localSessions: state.localSessions?.filter((id) => id !== sessionId.toLowerCase()) ?? null });

export { purgeHomeCaptures, stopHomeUploads } from './homeCaptureControl';
onHomeUploadsStopped(() => {
  timers.forEach((timer) => clearTimeout(timer));
  timers.clear();
  attempts.clear();
  again.clear();
  localErrors.clear();
  forced.clear();
  fileCache.clear();
  // Whose folders are on the phone is unknown again until the next (account's) listing.
  useHomeCaptureStore.setState({ localSessions: null });
  // Queued review edits survive a stop (sign-out); a purge drops only the purged owner's (below).
});
onHomeDetectorStripped(forgetHomeCaptureFiles);
onHomeCapturesPurged((ownerKey) => {
  void clearResumeIntents(ownerKey).catch(() => {});
  for (const key of [...pendingMutations.keys()]) if (key.startsWith(`${ownerKey}:`)) pendingMutations.delete(key);
  useHomeCaptureStore.setState((state) => ({
    sessions: Object.fromEntries(Object.entries(state.sessions).filter(([, view]) => view.ownerKey !== ownerKey)),
  }));
});

/**
 * Runs (or re-runs after the current pass) the queue of one session. A nudge never cancels a pending backoff: it
 * queues a pass only when none is waiting. `force` (a user action) runs now and keeps the attempt count.
 */
export function scheduleHomeUpload(ownerKey: string, sessionId: string, options: { force?: boolean } = {}): Promise<void> {
  const key = jobKey(ownerKey, sessionId);
  const timer = timers.get(key);
  if (timer) {
    if (!options.force) return running.get(key) ?? Promise.resolve();
    clearTimeout(timer);
    timers.delete(key);
  }
  const current = running.get(key);
  if (current) {
    again.add(key);
    if (options.force) forced.add(key);
    return current;
  }
  const job = (async () => {
    for (;;) {
      again.delete(key);
      forced.delete(key);
      await runOnce(ownerKey, sessionId);
      if (!again.has(key)) break;
      // A pass that ended in a backoff is not re-run by a nudge that arrived meanwhile; a user action still is.
      const backoff = timers.get(key);
      if (backoff && !forced.has(key)) {
        again.delete(key);
        break;
      }
      if (backoff) {
        clearTimeout(backoff);
        timers.delete(key);
      }
    }
  })().finally(() => running.delete(key));
  running.set(key, job);
  return job;
}

function retryLater(ownerKey: string, sessionId: string, gen: number) {
  const key = jobKey(ownerKey, sessionId);
  if (gen !== homeUploadGeneration() || timers.has(key)) return;
  const attempt = attempts.get(key) ?? 0;
  attempts.set(key, attempt + 1);
  const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt);
  timers.set(key, setTimeout(() => {
    timers.delete(key);
    if (gen === homeUploadGeneration()) void scheduleHomeUpload(ownerKey, sessionId);
  }, delay));
}

/** Network, rate limit and server errors: retried with backoff. A non-ApiError is a local bug, never this. */
const isRetryable = (error: unknown) =>
  error instanceof ApiError && (error.code === 'NETWORK_ERROR' || error.statusCode === 0 || error.statusCode === 429 || error.statusCode >= 500);
/** Counts a local failure; true once the limit is reached (give up). Always logged. */
function localFailure(key: string, error: unknown): boolean {
  const count = (localErrors.get(key) ?? 0) + 1;
  localErrors.set(key, count);
  console.warn('home capture upload: local failure', count, error);
  return count >= LOCAL_ERROR_LIMIT;
}

const HOME_ROOMS_CAP = HOME_ROOMS_LIMIT;
/**
 * The per-home room cap of a HOME_LIMIT error, or null for any other home limit. Older servers send no `what`: those
 * stay a plain `limit` pause.
 */
function homeRoomsCap(error: ApiError): number | null {
  const details = error.details;
  if (error.code !== 'HOME_LIMIT' || !details || typeof details !== 'object' || (details as { what?: unknown }).what !== 'rooms') return null;
  const limit = (details as { limit?: unknown }).limit;
  return typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? limit : HOME_ROOMS_CAP;
}

function pauseFor(error: ApiError): HomeUploadPause | null {
  switch (error.code) {
    case 'QUOTA_EXCEEDED': return 'quota';
    case 'HOME_LIMIT': return homeRoomsCap(error) === null ? 'limit' : 'rooms';
    case 'CAPTURE_CONSENT_REQUIRED': return 'consent';
    case 'CAPTURE_CONSENT_OUTDATED': return 'outdated';
    case 'FEATURE_NOT_IN_PLAN': return 'capture';
    default: return null;
  }
}

/**
 * M9-2 H3: the one POST of a home room. A detection must never fail a room, so a 400 that may be caused by the DETECTOR objects is retried ONCE
 * with them removed: only `VALIDATION_FAILED` (the API's code for a body that fails validation) that is not a pause code (the CAPTURE consent
 * codes pause the queue), not an interior-wall rejection (the caller's own retries), and only when the body sends DETECTOR objects. A 400 stores
 * nothing, so the `captureKey` replay never sees the first body. The detection-free body becomes `send.body` before it is posted, so the caller's
 * interior-wall retries continue from it, also when that retry is the one that fails. Any other error is rethrown unchanged.
 * Wraps every `postCaptureHomeRoom` call of the queue: the first POST and each interior-wall retry.
 */
async function postRoom(send: { body: CaptureHomeRoomBody; reason?: DetectionReason }): Promise<CaptureHomeRoomResult> {
  try {
    return await postCaptureHomeRoom(send.body);
  } catch (error) {
    const bare = error instanceof ApiError && error.statusCode === 400 && error.code === 'VALIDATION_FAILED' && pauseFor(error) === null
      && !isInteriorWallRejection(error) ? withoutDetectorObjects(send.body) : null;
    if (!bare) throw error;
    console.warn('home capture upload: the API refused the body, retrying without the detected items', (error as ApiError).code);
    send.body = bare;
    send.reason = 'API_400';
    return await postCaptureHomeRoom(bare);
  }
}

const inRange = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
/**
 * P3-2f7d: a ledger room's dropped-opening items, sanitised on read (`validLedger` checks only the ledger's shape): at
 * most 20 entries. Only an unknown type or reason drops an entry; a width that is not a number in 0–30 m becomes null,
 * and diagnostics outside their range are left out.
 */
export function droppedItemsOf(room: Pick<LedgerRoom, 'openingsDroppedItems'>): DroppedOpening[] {
  const items: unknown = room.openingsDroppedItems;
  if (!Array.isArray(items)) return [];
  return items.flatMap((item: unknown): DroppedOpening[] => {
    if (!item || typeof item !== 'object') return [];
    const { type, width, reason, edgeDistance, angle, onBoundary, hostIssue } = item as Record<string, unknown>;
    if (!(DROPPED_OPENING_TYPES as readonly unknown[]).includes(type) || !(DROP_REASONS as readonly unknown[]).includes(reason)) return [];
    return [{
      type: type as DroppedOpening['type'], width: inRange(width, 0, 30) ? width : null, reason: reason as DroppedOpening['reason'],
      ...(inRange(edgeDistance, 0, 100) ? { edgeDistance } : {}),
      ...(inRange(angle, 0, 90) ? { angle } : {}),
      ...(onBoundary === null || typeof onBoundary === 'boolean' ? { onBoundary } : {}),
      // P3-2g §4.8: an unknown host issue drops only the field.
      ...((HOST_ISSUES as readonly unknown[]).includes(hostIssue) ? { hostIssue: hostIssue as DroppedOpening['hostIssue'] } : {}),
    }];
  }).slice(0, MAX_DROPPED_ITEMS);
}

/** E22c: a failed room's conflicting scanned openings, sanitised on read (at most 20, finite sizes, known types). */
export function conflictsOf(room: Pick<LedgerRoom, 'openingConflicts'>): ScanOpeningDescription[] {
  const items: unknown = room.openingConflicts;
  if (!Array.isArray(items)) return [];
  return items.flatMap((item: unknown): ScanOpeningDescription[] => {
    if (!item || typeof item !== 'object') return [];
    const { index, type, width, height } = item as Record<string, unknown>;
    if (!Number.isInteger(index) || (index as number) < 0 || !(DROPPED_OPENING_TYPES as readonly unknown[]).includes(type)
      || !inRange(width, 0, 30) || !inRange(height, 0, 30)) return [];
    return [{ index: index as number, type: type as ScanOpeningDescription['type'], width: width as number, height: height as number }];
  }).slice(0, MAX_DROPPED_ITEMS);
}

const CONFLICT_REASONS = ['WALL', 'RANGE', 'FIT', 'SWING', 'COUNT', 'OVERLAP', 'HEIGHT', 'STRUCTURE'] as const;
/** E22c: the reasons of a failed room's opening conflict, sanitised on read; never empty (the plain overlap is the default). */
export function conflictReasonsOf(room: Pick<LedgerRoom, 'openingConflictReasons'>): string[] {
  const items: unknown = room.openingConflictReasons;
  const known = Array.isArray(items) ? [...new Set(items.filter((item): item is string => (CONFLICT_REASONS as readonly unknown[]).includes(item)))] : [];
  return known.length ? known : ['OVERLAP'];
}

/** The ledger's drop count and items (P3-2f6f, 2f7d), or neither when nothing was dropped. */
function recordDrops(room: LedgerRoom, count: number, items: readonly DroppedOpening[]) {
  if (count > 0) {
    room.openingsDropped = count;
    if (items.length) room.openingsDroppedItems = items.slice(0, MAX_DROPPED_ITEMS);
    else delete room.openingsDroppedItems;
  } else {
    delete room.openingsDropped;
    delete room.openingsDroppedItems;
  }
}

function emptyLedger(session: HomeCaptureSessionFile | null, sessionId: string): HomeCaptureLedger {
  return { version: 1, sessionId, homeId: null, homeName: session?.homeName ?? '', rooms: {}, layout: { sentRevision: null } };
}
function validLedger(value: unknown, sessionId: string): value is HomeCaptureLedger {
  if (!value || typeof value !== 'object') return false;
  const ledger = value as Partial<HomeCaptureLedger>;
  return ledger.version === 1 && ledger.sessionId === sessionId && typeof ledger.rooms === 'object' && ledger.rooms !== null
    && typeof ledger.layout === 'object' && ledger.layout !== null && (ledger.homeId === null || typeof ledger.homeId === 'string');
}

/**
 * Brings the ledger in line with the room files. A lost or corrupt ledger is rebuilt (R3): a tombstone with ids is
 * `saved` locally (no replay), a file that still has its scan is `pending` (replayed by POST with its key).
 */
export function reconcileLedger(
  stored: unknown,
  session: HomeCaptureSessionFile | null,
  sessionId: string,
  files: readonly HomeCaptureRoomFile[],
  /** P3-5a: the stored "add rooms to this home" intent of the session; restores `resume` when the ledger lost it (never overrides one). */
  intent?: ResumeIntent | null,
): HomeCaptureLedger {
  const ledger: HomeCaptureLedger = validLedger(stored, sessionId) ? structuredCloneJSON(stored) : emptyLedger(session, sessionId);
  if (intent && !ledger.resume) {
    ledger.resume = { homeId: intent.homeId, ...(intent.baseElevation !== undefined ? { baseElevation: intent.baseElevation } : {}) };
    if (!ledger.homeId) ledger.homeId = intent.homeId;
  }
  for (const file of files) {
    let entry = ledger.rooms[file.index];
    if (!entry || entry.captureKey !== file.captureKey) {
      entry = { captureKey: file.captureKey, state: file.removed && !file.uploaded ? 'removed' : 'pending' };
      ledger.rooms[file.index] = entry;
    }
    if (file.uploaded && file.roomId && file.spaceId && entry.state === 'pending') {
      entry.state = 'saved';
      entry.roomId = file.roomId;
      entry.spaceId = file.spaceId;
      if (!ledger.homeId && file.homeId) ledger.homeId = file.homeId;
    }
    if (file.scan) {
      entry.chip = file.chip ?? null;
      if (file.storyHint === 1 || file.storyHint === -1) entry.storyHint = file.storyHint;
    }
  }
  return ledger;
}
function structuredCloneJSON<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

async function readRooms(ownerKey: string, sessionId: string, count: number, active: boolean, check: () => void): Promise<HomeCaptureRoomFile[]> {
  const key = jobKey(ownerKey, sessionId);
  // While a host writes the session (chips, final, removed) every file is read; afterwards only this queue changes
  // them (the mark, which drops the cached entry), so parsed files are reused across passes.
  const cache = active ? new Map<number, HomeCaptureRoomFile>() : fileCache.get(key) ?? new Map<number, HomeCaptureRoomFile>();
  // M9-2 J3: a detector strip that lands while this read is in flight rewrote files this pass may already have parsed; the cache is then not written
  // back (the next pass reads the disk again).
  const stripGeneration = detectorStripGeneration(ownerKey);
  const files: HomeCaptureRoomFile[] = [];
  // Indices are contiguous (index = rooms built so far); tolerate a gap by reading a little past the count.
  for (let index = 0; files.length < count && index < count + 5 && index < 1000; index++) {
    let file = cache.get(index) ?? null;
    if (!file) {
      file = await readHomeCaptureJSON<HomeCaptureRoomFile>(ownerKey, sessionId, `room-${index}.json`);
      check();
      if (file && typeof file.captureKey === 'string' && file.index === index) cache.set(index, file);
      else file = null;
    }
    if (file) files.push(file);
  }
  if (active || stripGeneration !== detectorStripGeneration(ownerKey)) fileCache.delete(key);
  else fileCache.set(key, cache);
  return files;
}
/** Bumped per owner by every detector strip (`forgetHomeCaptureFiles`); a room read that straddles a bump does not fill the cache. */
const stripGenerations = new Map<string, number>();
const detectorStripGeneration = (ownerKey: string) => stripGenerations.get(ownerKey) ?? 0;
function forgetRoomFile(ownerKey: string, sessionId: string, index: number) {
  fileCache.get(jobKey(ownerKey, sessionId))?.delete(index);
}
/** M9-2 J3: drops the parsed room files of every session of `ownerKey` (a detector strip rewrote their `marks` on disk); the next pass reads them again. */
export function forgetHomeCaptureFiles(ownerKey: string) {
  stripGenerations.set(ownerKey, detectorStripGeneration(ownerKey) + 1);
  for (const key of [...fileCache.keys()]) if (key.startsWith(`${ownerKey}:`)) fileCache.delete(key);
}

/** A HomeDetail space for a room just posted, from the POST response (its stored document), for door matching. */
function postedSpace(result: CaptureHomeRoomResult, body: CaptureHomeRoomBody): HomeDetail['spaces'][number] | null {
  const document = result.room.document as { floorPolygon?: unknown; openings?: unknown; structures?: unknown; structureOpenings?: unknown } | undefined;
  if (!document || !Array.isArray(document.floorPolygon) || !Array.isArray(document.openings)) return null;
  return {
    id: result.spaceId, kind: body.kind, roomType: body.roomType ?? null, levelId: result.levelId, x: 0, z: 0, rotationY: 0,
    elevation: 0, placed: body.placed !== false, scanPose: null,
    sessionPose: null, captureManaged: true,
    room: {
      id: result.room.id, name: result.room.name, ceilingHeight: result.room.ceilingHeight,
      floorPolygon: document.floorPolygon as number[][], openings: document.openings as Record<string, unknown>[],
      // P3-2g-d: both from the stored document; an API without 2g-a omits them.
      structureOpenings: Array.isArray(document.structureOpenings) ? document.structureOpenings as Record<string, unknown>[] : [],
      structures: Array.isArray(document.structures) ? document.structures as never : [], raisedAreas: [], invalid: false,
      // P3-6k/6l: a freshly posted room is read for the door match only: no scanned stairs yet.
      hasCapturedStairs: false, stairObjects: [],
    },
  };
}

async function ensureMe(): Promise<Me> {
  try {
    return await queryClient.fetchQuery({ queryKey: ['me'], queryFn: () => unwrap<Me>(client.GET('/api/v1/users/me')), staleTime: 30_000 });
  } catch (error) {
    // Offline: the cached account still answers the consent gate; without one, retry later.
    const cached = queryClient.getQueryData<Me>(['me']);
    if (cached) return cached;
    throw error;
  }
}

/**
 * The queue runs only while capture consent is active, or a consent was accepted for this scan and no withdrawal
 * happened at or after that acceptance (`consentAcceptedAt`; the scan start for a ledger without it).
 */
export function consentAllows(consents: Me['consents'] | undefined, ledger: Pick<HomeCaptureLedger, 'consentVersion' | 'consentAcceptedAt'>, startedAt: string | null | undefined): boolean {
  const rows = (consents ?? []).filter((consent) => consent.type === 'CAPTURE');
  if (rows.some((consent) => consent.withdrawnAt === null)) return true;
  if (!ledger.consentVersion) return false;
  const acceptedAt = ledger.consentAcceptedAt ?? startedAt;
  const accepted = acceptedAt ? Date.parse(acceptedAt) : NaN;
  return !rows.some((consent) => consent.withdrawnAt !== null
    && (!Number.isFinite(accepted) || Date.parse(consent.withdrawnAt) >= accepted));
}

function levelName(ledger: HomeCaptureLedger, layout: HomeCaptureLayoutFile | null, elevation: number): string {
  const levels = ledger.layout.levels ?? [];
  const known = levels.find((level) => Math.abs(level.elevation - elevation) <= 0.5);
  if (known) return known.name;
  // P3-5a G2: a resumed session names by the home's levels (and its own storeys moved into the home frame), not by its own datum.
  const resume = ledger.resume;
  const all = resume
    ? [...(resume.levels ?? []), ...(layout?.stories ?? []).map((story) => story.floorY + (resume.group?.dy ?? resume.baseElevation ?? 0)), ...levels.map((level) => level.elevation)]
    : [...(layout?.stories ?? []).map((story) => story.floorY), ...levels.map((level) => level.elevation)];
  const name = defaultLevelName(elevation, all, (key, options) => i18n.t(key, options));
  ledger.layout.levels = [...levels, { elevation, name }];
  return name;
}

/** Elevation of the last placed room before `index` (its storey), else 0 (the datum level). */
function fallbackElevation(layout: HomeCaptureLayoutFile | null, index: number): number {
  const before = (layout?.rooms ?? []).filter((room) => room.index < index && room.placement).sort((a, b) => b.index - a.index)[0];
  if (!before?.placement || !layout) return 0;
  return layoutPlacement(layout, before.index, { rotation: 0, minX: 0, minZ: 0, floorY: 0 }).levelElevation;
}

/**
 * P3-5b: a resumed room without a group stays `placed: false`, but when its layout fit exists it carries the pose it has in the session's own frame
 * (`session`: the unoverridden `layoutPlacement`, in the submitted frame like a placed item) and its floor offset; the home frame is unknown until the
 * user places the block, so the server keeps the pose (`session_pose`) for that.
 */
type UploadPlacement = Extract<HomeRoomPlacement, { placed: true }> | { placed: false; levelElevation: number; session?: { x: number; z: number; rotationY: number; elevation: number } };

function placementOf(layout: HomeCaptureLayoutFile | null, index: number, room: LedgerRoom, resume?: HomeCaptureLedger['resume']): UploadPlacement {
  const own = layoutPlacement(layout, index, room.frame ? { ...room.frame, floorY: 0 } : null, fallbackElevation(layout, index));
  if (!resume) return own;
  // P3-5a G2: the session's own frame is not the home's; without a group its rooms stay unplaced (stored at the home origin, user places them).
  if (resume.group) return applyResumeGroup(own, resume.group);
  // The session's own elevations are relative to its datum, the floor of its first room (layout.json `datumY`, the anchor), so the
  // level a room lands on is the level the scan started on plus its own storey offset: day two on the first floor stays on the first floor,
  // and a stair climbed during the scan puts the next storey one storey above it.
  if (resume.baseElevation !== undefined) {
    const levelElevation = Math.round((resume.baseElevation + own.levelElevation) * 1000) / 1000;
    return own.placed ? { placed: false, levelElevation, session: { x: own.x, z: own.z, rotationY: own.rotationY, elevation: own.elevation } } : { placed: false, levelElevation };
  }
  // Ledgers of older builds have no base level: their rooms went to the home's lowest level (ground when the levels are not known yet).
  return { placed: false, levelElevation: resume.levels?.length ? Math.min(...resume.levels) : 0 };
}

function liveRoomsForNames(ledger: HomeCaptureLedger) {
  return Object.entries(ledger.rooms)
    .filter(([, room]) => room.state !== 'removed' && room.state !== 'deleted')
    .map(([index, room]) => ({ index: Number(index), chip: room.chip }))
    .sort((a, b) => a.index - b.index);
}

/** Terminal: saved, deleted, removed, or failed and dismissed. */
export function roomTerminal(room: LedgerRoom): boolean {
  // A saved room whose removal was refused still needs the user (retry) and its tombstone: not terminal.
  if (room.state === 'saved' && room.removeFailed) return false;
  return room.state === 'saved' || room.state === 'deleted' || room.state === 'removed' || (room.state === 'failed' && !!room.dismissed);
}
function publish(ownerKey: string, sessionId: string, patch: Partial<HomeSessionView> & Pick<HomeSessionView, 'entry' | 'ledger'>) {
  useHomeCaptureStore.setState((state) => {
    const previous = state.sessions[sessionId];
    const next: HomeSessionView = {
      ownerKey, sessionId, session: null, layout: null, paused: null, retrying: false, running: false, skipped: 0,
      ...previous, ...patch, ledger: structuredCloneJSON(patch.ledger),
    };
    return { sessions: { ...state.sessions, [sessionId]: next } };
  });
}

/** Opening records of a server room (`HomeSpaceRoomResponse.openings` are loosely typed). */
export function doorOpenings(
  openings: readonly Record<string, unknown>[],
  /** P3-2g-d: the room's interior-wall openings and their hosts (both may be absent on an API without 2g-a). */
  structureOpenings: readonly unknown[] = [],
  structures: readonly unknown[] = [],
): DoorOpening[] {
  const outer = openings.flatMap((opening): DoorOpening[] => typeof opening.id === 'string' && typeof opening.type === 'string'
    && typeof opening.wallIndex === 'number' && typeof opening.offset === 'number' && typeof opening.width === 'number'
    ? [{ id: opening.id, type: opening.type, wallIndex: opening.wallIndex, offset: opening.offset, width: opening.width }]
    : []);
  if (!structureOpenings.length || !structures.length) return outer;
  const hosts = new Map(structures.flatMap((structure) => {
    const parsed = RoomStructureSchema.safeParse(structure);
    return parsed.success && parsed.data.kind === 'WALL' ? [[parsed.data.id, interiorWallAxis(parsed.data)] as const] : [];
  }));
  const inner = structureOpenings.flatMap((value): DoorOpening[] => {
    const parsed = StructureOpeningSchema.safeParse(value);
    const axis = parsed.success ? hosts.get(parsed.data.structureId) : undefined;
    return parsed.success && axis
      ? [{ id: parsed.data.id, type: parsed.data.type, host: 'structure', start: axis.start, dir: axis.dir, length: axis.length, offset: parsed.data.offset, width: parsed.data.width }]
      : [];
  });
  return [...outer, ...inner];
}

/**
 * Review 2 P3: the layout cannot be built without deleting links: a CAPTURE link of the server that touches a room whose connections the ledger cannot
 * compute cannot be named by capture keys (its other end is not a saved room of this session). Nothing is sent and nothing is marked as sent.
 */
export class LayoutUnprovable extends Error {}

/** Options of `buildLayoutBody`: what the server accepts. */
export interface LayoutBodyOptions {
  /** `capture-blocks@1`: a resumed room without a group sends its session pose, level and floor offset, and the connections among the session's rooms. */
  captureBlocks?: boolean;
}

/**
 * The full desired layout over the `saved` keys (§5.3).
 *
 * P3-5b (Rev 2, D3, D8): with `captureBlocks` a resumed session without a group sends every room that has a layout fit as `placed: false` WITH its
 * session pose (key = the session id, lower case: iOS writes upper-case UUIDs and the server groups blocks by the exact string), its level and floor
 * offset, and its levels join `levels`. The doors and stairs among the session's own rooms are matched in the session frame (rigid, so the frame does
 * not matter) and sent on EVERY PUT, so a later PUT (a review edit after the final acknowledgement) repeats them and the scoped diff of the server
 * keeps them. Only this session's rooms are ever named, so earlier sessions' links are never offered for deletion. A room without a layout fit sends
 * neither a pose nor connections and stays manual. Without the option the body is what it was before 5b.
 */
export function buildLayoutBody(ledger: HomeCaptureLedger, layout: HomeCaptureLayoutFile | null, home: HomeDetail, options: LayoutBodyOptions = {}): CaptureLayoutBody {
  const blocks = options.captureBlocks === true && !!ledger.resume && !ledger.resume.group;
  const sessionKey = ledger.sessionId.toLowerCase();
  const saved = Object.entries(ledger.rooms)
    .filter(([, room]) => room.state === 'saved')
    .map(([index, room]) => ({ index: Number(index), room, placement: placementOf(layout, Number(index), room, ledger.resume) }))
    .sort((a, b) => a.index - b.index);
  const sessionOf = (placement: UploadPlacement) => (blocks && !placement.placed ? placement.session : undefined);
  const spaces: CaptureLayoutBody['spaces'] = saved.map(({ room, placement }) => {
    if (placement.placed) {
      return { captureKey: room.captureKey, placed: true, levelElevation: placement.levelElevation, x: placement.x, z: placement.z, rotationY: placement.rotationY, elevation: placement.elevation };
    }
    const session = sessionOf(placement);
    return session
      ? { captureKey: room.captureKey, placed: false, levelElevation: placement.levelElevation, elevation: session.elevation, sessionPose: { key: sessionKey, x: session.x, z: session.z, rotationY: session.rotationY } }
      : { captureKey: room.captureKey, placed: false };
  });
  const elevations = distinctElevations(saved.flatMap(({ placement }) => placement.placed || sessionOf(placement) ? [placement.levelElevation] : []));
  const levels = elevations.map((elevation) => ({ elevation, name: levelName(ledger, layout, elevation) }));
  const keyBySpace = new Map(saved.flatMap(({ room }) => room.spaceId ? [[room.spaceId, room.captureKey] as const] : []));
  const held = new Set(home.connections.filter((connection) => connection.source === 'USER').flatMap((connection) => [
    ...(connection.openingAId && keyBySpace.has(connection.spaceAId) ? [`${keyBySpace.get(connection.spaceAId)}:${connection.openingAId}`] : []),
    ...(connection.openingBId && connection.spaceBId && keyBySpace.has(connection.spaceBId) ? [`${keyBySpace.get(connection.spaceBId)}:${connection.openingBId}`] : []),
  ]));
  const serverSpaces = new Map(home.spaces.map((space) => [space.id, space]));
  const doorSpaces: DoorSpace[] = saved.flatMap(({ room, placement }) => {
    const server = room.spaceId ? serverSpaces.get(room.spaceId) : undefined;
    const session = sessionOf(placement);
    if ((!placement.placed && !session) || !server || server.room.invalid) return [];
    const pose = placement.placed ? { x: placement.x, z: placement.z, rotationY: placement.rotationY } : { x: session!.x, z: session!.z, rotationY: session!.rotationY };
    const elevation = placement.placed ? placement.elevation : session!.elevation;
    const stored = compensateOriginShift(pose, [0, 0], room.origin ?? [0, 0]);
    return [{
      captureKey: room.captureKey,
      kind: server.kind as SpaceKind,
      levelElevation: placement.levelElevation,
      floorY: placement.levelElevation + elevation,
      placement: stored,
      polygon: server.room.floorPolygon.map(([x, z]) => [x!, z!] as Vec2),
      openings: doorOpenings(server.room.openings, server.room.structureOpenings ?? [], server.room.structures ?? []),
    }];
  });
  const connections = captureConnections(doorSpaces, held);
  // Review 2 P3: the server diffs the CAPTURE links of every space the body NAMES against `connections`. A saved room without its frame (the ledger was
  // rebuilt from the tombstones, `reconcileLedger`) or a lost layout.json cannot be matched, so naming it with an empty list would delete its door and
  // stair links, also after the block was placed. What the ledger cannot prove it repeats from the server's own rows instead (those links are kept).
  const unprovable = new Set(saved.flatMap(({ room }) => (room.spaceId && (!room.frame || !layout) ? [room.spaceId] : [])));
  if (unprovable.size > 0) {
    const live = new Set(home.spaces.map((space) => space.id));
    const named = (spaceId: string, openingId: string | null | undefined) => {
      const captureKey = keyBySpace.get(spaceId);
      if (!captureKey) throw new LayoutUnprovable(`connection endpoint ${spaceId} is not a saved room of this session`);
      return { captureKey, ...(openingId ? { openingId } : {}) };
    };
    for (const link of home.connections) {
      if (link.source !== 'CAPTURE' || !link.spaceBId) continue;
      if (!unprovable.has(link.spaceAId) && !unprovable.has(link.spaceBId)) continue;
      // A link whose room is gone is not repeated: the server drops it with the room.
      if (!live.has(link.spaceAId) || !live.has(link.spaceBId)) continue;
      if (link.kind !== 'DOOR' && link.kind !== 'OPENING' && link.kind !== 'STAIR') throw new LayoutUnprovable(`connection kind ${String(link.kind)}`);
      connections.push({ kind: link.kind, a: named(link.spaceAId, link.openingAId), b: named(link.spaceBId, link.openingBId) });
    }
  }
  return { levels, spaces, connections };
}

/** M9-2 §5.4: the ledger note of a room whose file carried the pipeline's marks (a room without them keeps a ledger byte-identical to today's). */
function noteDetections(room: LedgerRoom, plan: HomeDetectionPlan, included: number, reason: DetectionReason | undefined, manualDropped = 0) {
  if (!plan.present) {
    delete room.detections;
    return;
  }
  room.detections = { included, ...(reason ? { reason } : {}), ...(manualDropped > 0 ? { manualDropped } : {}) };
}

/**
 * M9-2 §6.3: the room's payload with its marks merged into a COPY of the scan (hard rule H3: `file.scan` is never changed; `excludeScanOpenings`
 * and `describeScanOpenings` keep reading it for the E22c numbering). Every detected suggestion is accepted (Q-O1, visible). A detection must never
 * fail a room: an error that is not the scan's own (`CaptureNormalizationError`) nor a manual mark's opening conflict is retried without the detected
 * items, then without any mark (`BUILD_ERROR`), so a bug in the marks handling costs the marks and never the room. Without marks it is today's build.
 */
const SCAN_LEVEL_ERRORS: readonly string[] = ['NO_FLOOR', 'TOO_COMPLEX', 'INVALID_POLYGON', 'NO_WALLS', 'UNSUPPORTED_VERSION'];
function buildRoomPayload(scan: CaptureResult, plan: HomeDetectionPlan) {
  const attempts = [{ items: [...plan.manual, ...plan.detected], fallback: false }];
  if (plan.detected.length) attempts.push({ items: plan.manual, fallback: true });
  if (plan.manual.length) attempts.push({ items: [], fallback: true });
  for (const [position, attempt] of attempts.entries()) {
    try {
      const normalized = normalizeCapture(withRoomMarks(scan, attempt.items));
      const built = buildCapturePayload({ input: normalized.input, meta: acceptDetectedSuggestions(normalized.meta), level: null, saveColors: false });
      return { normalized, built, ...(attempt.fallback ? { reason: 'BUILD_ERROR' as const } : {}), manualDropped: attempt.items.length === 0 ? plan.manual.length : 0 };
    } catch (error) {
      const withDetected = attempt.items.some((mark) => mark.origin === 'detected');
      // Only the scan's own failures stop the room; INVALID_SCAN is also what a bad mark position or a mark-derived object raises, so it falls back.
      const scanLevel = error instanceof CaptureNormalizationError && SCAN_LEVEL_ERRORS.includes(error.code);
      if (position === attempts.length - 1 || scanLevel || (error instanceof CaptureOpeningConflictError && !withDetected)) throw error;
      console.warn('home capture upload: building the room with its marks failed, retrying without them', error);
    }
  }
  throw new Error('unreachable');
}

/** One pass over a session: rooms in order, then the layout. Every await is followed by a principal re-check. */
async function runOnce(ownerKey: string, sessionId: string): Promise<void> {
  const gen = homeUploadGeneration();
  const key = jobKey(ownerKey, sessionId);
  const check = () => {
    const session = useSession.getState();
    if (gen !== homeUploadGeneration() || session.status !== 'authenticated' || session.principal?.id !== ownerKey) throw new Stopped();
  };
  try {
    check();
    const entries = await listHomeCaptures(ownerKey);
    check();
    const entry = entries.find((candidate) => candidate.sessionId === sessionId.toLowerCase());
    if (!entry) {
      fileCache.delete(key);
      pendingMutations.delete(key);
      useHomeCaptureStore.setState((state) => {
        const { [sessionId]: _gone, ...sessions } = state.sessions;
        const { [sessionId]: _resume, ...resume } = state.resume;
        return { sessions, resume, ...forgetLocalSession(state, sessionId) };
      });
      return;
    }
    const session = await readHomeCaptureJSON<HomeCaptureSessionFile>(ownerKey, sessionId, 'session.json');
    check();
    const layout = await readHomeCaptureJSON<HomeCaptureLayoutFile>(ownerKey, sessionId, 'layout.json');
    check();
    const files = await readRooms(ownerKey, sessionId, entry.rooms, entry.active, check);
    const stored = await readHomeCaptureJSON<HomeCaptureLedger>(ownerKey, sessionId, 'upload.json');
    check();
    // P3-5a: a session started on an existing home posts its rooms into that home. The intent comes from the store (this app run) or from
    // the stored copy written when the scan was started (an app kill or reload before this pass, or a lost ledger); a failed read fails
    // the pass (retried) rather than posting the rooms into a second home.
    const resumeStart = useHomeCaptureStore.getState().resume[sessionId];
    const hadResume = validLedger(stored, sessionId) && !!stored.resume;
    const intent = resumeStart ?? (hadResume ? null : await readResumeIntent(ownerKey, sessionId));
    check();
    const ledger = reconcileLedger(stored, session, sessionId, files, intent);
    const accepted = useHomeCaptureStore.getState().consent[sessionId];
    if (accepted && !ledger.consentVersion) {
      ledger.consentVersion = accepted.version;
      ledger.consentAcceptedAt = accepted.at;
    }
    const save = async () => {
      await writeHomeCaptureLedger(ownerKey, sessionId, ledger);
      check();
    };
    // The intent is written to the ledger before any room is posted (the session folder only exists once the scan has started, so
    // this is the earliest point). The stored copy stays until the session is gone: a lost ledger is rebuilt from it (`reconcileLedger`).
    if (intent && !hadResume) await save();
    if (resumeStart) {
      useHomeCaptureStore.setState((state) => {
        const { [sessionId]: _taken, ...resume } = state.resume;
        return { resume };
      });
    }
    // Review edits are applied here, inside the queue, so a pass never overwrites them with an older ledger. They
    // are saved at once; if that fails (storage, sign-out), they go back on the queue for the next pass.
    const mutations = pendingMutations.get(key) ?? [];
    pendingMutations.delete(key);
    if (mutations.length) {
      try {
        for (const mutation of mutations) mutation(ledger);
        await save();
      } catch (error) {
        pendingMutations.set(key, [...mutations, ...(pendingMutations.get(key) ?? [])]);
        throw error;
      }
    }
    const before = mutations.length ? JSON.stringify(ledger) : JSON.stringify(stored);
    publish(ownerKey, sessionId, { entry, session, layout, ledger, running: true, retrying: false });

    const me = await ensureMe();
    check();
    if (!consentAllows(me.consents, ledger, session?.startedAt)) {
      if (JSON.stringify(ledger) !== before) await save();
      publish(ownerKey, sessionId, { entry, ledger, paused: 'consent', running: false });
      return;
    }
    if ((ledger.layout.anchor ?? null) !== (layout?.anchor ?? null)) {
      // The datum was re-measured (no placed room remained): earlier level names belong to another frame.
      ledger.layout.anchor = layout?.anchor ?? null;
      ledger.layout.levels = [];
      ledger.layout.dirty = true;
    }
    if (JSON.stringify(ledger) !== before) await save();

    let paused: HomeUploadPause | null = null;
    let pausedLimit: number | null = null;
    let retry = false;
    let resets = 0;
    /** The home as the server last answered it in this pass: one GET at most, then PUT results and POSTs. */
    const cache: { home: HomeDetail | null } = { home: null };
    const reset = async () => {
      // 404 HOME_NOT_FOUND: the home was soft-deleted (last room deleted, or moved away). Start a new home.
      ledger.homeId = null;
      cache.home = null;
      for (const room of Object.values(ledger.rooms)) if (room.state === 'saved') room.state = 'deleted';
      ledger.layout = { sentRevision: null, anchor: ledger.layout.anchor ?? null, levels: [] };
      resets += 1;
      await save();
    };

    const ended = !!session?.end || !entry.active;
    const sendLayout = async (): Promise<void> => {
      for (let tries = 0; tries < 5; tries++) {
        if (!ledger.homeId || paused === 'consent' || ledger.resume?.homeGone) return;
        if (!Object.values(ledger.rooms).some((room) => room.state === 'saved')) return;
        const revision = layout?.revision ?? 0;
        const blockSession = !!ledger.resume && !ledger.resume.group;
        // Review 2 minor 4: the last body went out without block fields (an API without `capture-blocks@1`). The capability list is cached for the app
        // run, so ask once more (at most every 30 s, `fetchServerCapabilities`): when the server has been upgraded the poses are sent now.
        if (blockSession && ledger.layout.degraded && ledger.layout.sentRevision === revision && !ledger.layout.dirty) {
          try {
            const keys = await fetchServerCapabilities({ refresh: true });
            check();
            if (keys.includes(CAPTURE_BLOCKS_CAPABILITY)) ledger.layout.dirty = true;
          } catch (refreshError) {
            if (refreshError instanceof Stopped) throw refreshError;
            // A failed read changes nothing: the session stays "sent, not delivered" and the next pass asks again.
          }
        }
        if (ledger.layout.sentRevision === revision && !ledger.layout.dirty) return;
        if (ledger.layout.errorRevision === revision && !ledger.layout.dirty) return;
        try {
          if (!cache.home || cache.home.id !== ledger.homeId) {
            cache.home = await fetchHome(ledger.homeId);
            check();
          }
          // P3-5b: a resumed session without a group sends its session poses only to an API that lists `capture-blocks@1`. A failed
          // capability read is NOT "an old API": the degraded body would be marked as sent, the final acknowledgement would pass and the
          // scan files would go, so the pose would be lost for good. The pass retries instead.
          let captureBlocks = false;
          if (blockSession) {
            try {
              captureBlocks = (await (ledger.layout.degraded ? fetchServerCapabilities({ refresh: true }) : fetchServerCapabilities())).includes(CAPTURE_BLOCKS_CAPABILITY);
            } catch (capabilityError) {
              check();
              console.warn('home capture upload: server capabilities unavailable, layout held', capabilityError);
              retry = true;
              return;
            }
            check();
          }
          const body = buildLayoutBody(ledger, layout, cache.home, { captureBlocks });
          const result = await putCaptureLayout(ledger.homeId, body);
          check();
          cache.home = result;
          ledger.layout.sentRevision = revision;
          ledger.layout.dirty = false;
          if (blockSession && !captureBlocks) ledger.layout.degraded = true;
          else delete ledger.layout.degraded;
          ledger.layout.errorRevision = null;
          delete ledger.layout.error;
          attempts.delete(key);
          localErrors.delete(`${key}:layout`);
          await save();
          if (result.skipped.length && __DEV__) console.info('home capture layout skipped', result.skipped);
          queryClient.setQueryData(homeKey(result.id), result);
          publish(ownerKey, sessionId, { entry, ledger, skipped: result.skipped.length });
          return;
        } catch (error) {
          if (error instanceof Stopped) throw error;
          if (error instanceof LayoutUnprovable) {
            // Review 2 P3: the server's links of the rooms this ledger cannot match cannot be repeated by name: send nothing, mark nothing, keep the folder.
            console.warn('home capture upload: layout held, its connections cannot be proven', error.message);
            return;
          }
          const giveUp = (code: string) => {
            ledger.layout.errorRevision = revision;
            ledger.layout.error = code;
            ledger.layout.dirty = false;
          };
          if (!(error instanceof ApiError)) {
            if (localFailure(`${key}:layout`, error)) { giveUp('LOCAL_ERROR'); await save(); } else retry = true;
            return;
          }
          if (isRetryable(error)) { retry = true; return; }
          // A resumed home that is gone is never replaced silently by a new one (P3-5 §3.4): the queue holds and the review asks the user.
          if (error.code === 'HOME_NOT_FOUND' && !ledger.resume) { await reset(); return; }
          if (error.code === 'HOME_NOT_FOUND' && ledger.resume) { ledger.resume.homeGone = true; await save(); return; }
          const staleKey = error.code === 'CAPTURE_SPACE_NOT_FOUND' && error.details && typeof error.details === 'object'
            && 'captureKey' in error.details ? String((error.details as { captureKey: unknown }).captureKey) : null;
          const stale = staleKey ? Object.values(ledger.rooms).find((room) => room.captureKey === staleKey && room.state === 'saved') : undefined;
          if (stale) {
            // That room was deleted on the server (404 here, 410 on a POST replay): drop it and send again.
            stale.state = 'deleted';
            ledger.layout.dirty = true;
            await save();
            continue;
          }
          // Settled (e.g. HOME_LIMIT, CONNECTION_INVALID): the review shows it and offers a retry.
          giveUp(error.code);
          await save();
          return;
        }
      }
    };

    if (ledger.resume && !ledger.resume.levels) {
      // Best effort, once: the home's level elevations name the levels this session adds (G2). A failure only costs the better names.
      try {
        const existing = await fetchHome(ledger.resume.homeId);
        check();
        cache.home = existing;
        ledger.resume.levels = existing.levels.map((level) => level.elevation);
        await save();
      } catch (error) {
        if (error instanceof Stopped) throw error;
        // `levels` stays unset: a later pass tries again (nothing is persisted for a failure).
        if (error instanceof ApiError && error.code === 'HOME_NOT_FOUND') {
          ledger.resume.homeGone = true;
          await save();
        }
      }
    }

    const indices = files.map((file) => file.index).sort((a, b) => a - b);
    for (let position = 0; position < indices.length; position++) {
      const index = indices[position]!;
      const file = files.find((candidate) => candidate.index === index)!;
      const room = ledger.rooms[index]!;
      if (file.removed) {
        if (room.state === 'saved' && room.roomId && !room.removeFailed) {
          // "Son odayı sil" after an upload: delete the server room.
          try {
            await unwrap(client.DELETE('/api/v1/rooms/{id}', { params: { path: { id: room.roomId } } }));
            check();
            room.state = 'deleted';
            ledger.layout.dirty = true;
            await save();
          } catch (error) {
            if (error instanceof Stopped) throw error;
            if (isRetryable(error)) { retry = true; break; }
            if (error instanceof ApiError && error.statusCode === 404) {
              room.state = 'deleted';
            } else {
              // A refused delete is retried a few times, then shown in the review (with its own retry).
              room.deleteAttempts = (room.deleteAttempts ?? 0) + 1;
              if (room.deleteAttempts >= DELETE_ATTEMPT_LIMIT) {
                room.removeFailed = error instanceof ApiError ? error.code : 'LOCAL_ERROR';
                if (!(error instanceof ApiError)) console.warn('home capture upload: delete failed', error);
              } else retry = true;
            }
            await save();
          }
        } else if (room.state === 'pending' || room.state === 'failed') {
          room.state = 'removed';
          await save();
        }
        continue;
      }
      if (room.state === 'saved' && file.scan && !file.uploaded && room.roomId && room.spaceId && ledger.homeId) {
        // The ledger was written but the mark failed: mark now (write order POST → ledger → mark).
        await markHomeCaptureUploaded(ownerKey, sessionId, index, { homeId: ledger.homeId, roomId: room.roomId, spaceId: room.spaceId });
        forgetRoomFile(ownerKey, sessionId, index);
        check();
        continue;
      }
      if (room.state !== 'pending' || paused) continue;
      // The chip stays editable until "Sonraki oda": only final rooms, or every room of a session no longer active.
      if (!file.final && entry.active) continue;
      if (!file.scan) {
        room.state = 'failed';
        room.error = 'NO_SCAN';
        await save();
        continue;
      }
      if (ledger.resume?.homeGone) {
        // The home is gone: nothing is posted (no new home without the user's tap); the scan file stays for "save as a new home".
        room.state = 'failed';
        room.error = 'HOME_NOT_FOUND';
        await save();
        continue;
      }
      let body: CaptureHomeRoomBody;
      let wallIds: { hostIds: string[]; plainIds: string[] } = { hostIds: [], plainIds: [] };
      // M9-2 §6.3: DETECTOR must still be current at POST time (from this pass's `/me`), or only the manual marks go; the server tripwire is the last line.
      // Re-checked for every room of the pass, not once per pass: a withdrawal can land between two rooms (`detectionsAllowed`).
      const detection = planHomeDetections(file.marks, detectionsAllowed({
        passMe: me, cachedMe: queryClient.getQueryData<Me>(['me']), withdrawalInFlight: isWithdrawalInFlight(), sessionStartedAt: session?.startedAt,
      }));
      let buildReason: DetectionReason | undefined;
      let manualDropped = 0;
      try {
        const excluded = sanitizeExcluded(file.scan, room.excludedOpenings);
        const { normalized, built, reason, manualDropped: lostMarks } = buildRoomPayload(excludeScanOpenings(file.scan, excluded), detection);
        buildReason = reason;
        manualDropped = lostMarks;
        const frame = normalized.meta.frame!;
        const dropped = normalized.warnings.find((warning) => warning.code === 'OPENINGS_DROPPED');
        const { payload } = built;
        wallIds = { hostIds: built.hostIds, plainIds: built.plainIds };
        // P3-2g §6.1: interior-wall openings the save re-check left out join the scan's drops.
        recordDrops(room, (dropped?.code === 'OPENINGS_DROPPED' ? dropped.params.count : 0) + built.interiorDropped.length,
          [...(dropped?.code === 'OPENINGS_DROPPED' ? dropped.params.items ?? [] : []), ...built.interiorDropped]);
        room.frame = { rotation: frame.rotation, minX: frame.minX, minZ: frame.minZ };
        room.origin = [
          Math.min(...payload.floorPolygon.map((p) => p[0])),
          Math.min(...payload.floorPolygon.map((p) => p[1])),
        ];
        const placement = placementOf(layout, index, room, ledger.resume);
        const space = chipSpace(room.chip);
        room.name ??= roomName(liveRoomsForNames(ledger), index, (k, options) => i18n.t(k, options)).slice(0, 80);
        body = {
          ...payload,
          name: room.name,
          captureKey: room.captureKey,
          ...(ledger.homeId ? { homeId: ledger.homeId } : ledger.homeName ? { homeName: ledger.homeName.slice(0, 80) } : {}),
          levelElevation: placement.levelElevation,
          levelName: levelName(ledger, layout, placement.levelElevation),
          kind: space.kind,
          roomType: space.roomType,
          ...(placement.placed
            ? { placed: true, x: placement.x, z: placement.z, rotationY: placement.rotationY, elevation: placement.elevation }
            : { placed: false }),
          ...(ledger.consentVersion && !ledger.consentRecorded ? { consent: true, consentVersion: ledger.consentVersion } : {}),
        };
      } catch (error) {
        room.state = 'failed';
        if (error instanceof CaptureNormalizationError) room.error = error.code;
        else if (error instanceof CaptureOpeningConflictError) {
          room.error = 'OPENING_CONFLICT';
          // The sources number the scan after earlier exclusions; the review works with the original entry numbers.
          const scan = file.scan;
          const excluded = scan ? sanitizeExcluded(scan, room.excludedOpenings) : [];
          const named = scan ? describeScanOpenings(scan, error.sources.map((source) => originalOpeningIndex(source, excluded))) : [];
          // No scanned entry named (a manual mark or an interior opening is involved): offer every scanned opening of the room instead.
          const listed = named.length ? named : scan ? remainingScanOpenings(scan, excluded) : [];
          room.openingConflicts = listed;
          if (named.length) delete room.openingConflictsAll; else room.openingConflictsAll = true;
          room.openingConflictReasons = error.reasons;
        }
        else {
          room.error = 'LOCAL_ERROR';
          console.warn('home capture upload: payload failed', error);
        }
        noteDetections(room, detection, 0, detection.reason);
        await save();
        continue;
      }
      let result: CaptureHomeRoomResult;
      // The body and the reason of the detections (`API_400` when the helper had to strip them) travel together: the interior-wall retries below
      // continue from `send.body`, which is already detection-free once the helper stripped it.
      const startReason = buildReason ?? detection.reason;
      const send: { body: CaptureHomeRoomBody; reason?: DetectionReason } = { body, ...(startReason ? { reason: startReason } : {}) };
      try {
        try {
          result = await postRoom(send);
        } catch (error) {
          // P3-2g §6.4, P3-2g-g R9: the API refused the interior walls (or does not know them yet): retry without the
          // plain walls, then without every scanned interior wall. The openings a retry leaves out are recorded as
          // dropped (`API`) before it is sent; a refusal of the last retry takes the usual paths below.
          const retries = isInteriorWallRejection(error) ? interiorWallRetries(send.body, wallIds) : [];
          if (!retries.length) throw error;
          console.warn('home capture upload: interior walls refused, retrying without them', (error as ApiError).code);
          let posted: CaptureHomeRoomResult | undefined;
          for (const [i, retry] of retries.entries()) {
            check();
            if (retry.dropped.length) {
              recordDrops(room, (room.openingsDropped ?? 0) + retry.dropped.length, [...droppedItemsOf(room), ...retry.dropped]);
              await save();
            }
            // Once the detections were stripped (API_400) the retries continue from the detection-free body: the retry bodies were all derived
            // before that and still carry them.
            send.body = send.reason === 'API_400' ? withoutDetectorObjects(retry.body) ?? retry.body : retry.body;
            try {
              posted = await postRoom(send);
              break;
            } catch (retryError) {
              if (i === retries.length - 1 || !isInteriorWallRejection(retryError)) throw retryError;
            }
          }
          result = posted!;
        }
      } catch (error) {
        check();
        if (!(error instanceof ApiError)) {
          // A local bug, not the network: a few tries, then the room fails and the queue moves on.
          if (localFailure(`${key}:${room.captureKey}`, error)) {
            room.state = 'failed';
            room.error = 'LOCAL_ERROR';
            noteDetections(room, detection, 0, send.reason);
            await save();
            continue;
          }
          retry = true;
          break;
        }
        if (isRetryable(error)) { retry = true; break; }
        const pause = pauseFor(error);
        if (pause) { paused = pause; pausedLimit = pause === 'rooms' ? homeRoomsCap(error) : null; continue; }
        if (error.code === 'HOME_NOT_FOUND' && resets < 2 && !ledger.resume) {
          await reset();
          position -= 1; // post this room again, without homeId
          continue;
        }
        if (error.code === 'HOME_NOT_FOUND' && ledger.resume) ledger.resume.homeGone = true;
        if (error.code === 'CAPTURE_ROOM_DELETED') room.state = 'deleted';
        else {
          room.state = 'failed';
          room.error = error.code;
          noteDetections(room, detection, 0, send.reason);
        }
        await save();
        continue;
      }
      check();
      body = send.body;
      noteDetections(room, detection, countDetectorObjects(result.room.document), send.reason, manualDropped);
      room.state = 'saved';
      room.roomId = result.room.id;
      room.spaceId = result.spaceId;
      delete room.error;
      localErrors.delete(`${key}:${room.captureKey}`);
      if (!ledger.homeId) ledger.homeId = result.homeId;
      if (ledger.consentVersion && !ledger.consentRecorded) {
        ledger.consentRecorded = true;
        void queryClient.invalidateQueries({ queryKey: ['me'] });
      }
      ledger.layout.dirty = true;
      attempts.delete(key);
      await save();
      await markHomeCaptureUploaded(ownerKey, sessionId, index, { homeId: result.homeId, roomId: result.room.id, spaceId: result.spaceId });
      forgetRoomFile(ownerKey, sessionId, index);
      check();
      // The posted room joins the cached home, so the next layout needs no new GET.
      const posted = postedSpace(result, body);
      const cached = cache.home;
      if (cached && cached.id === result.homeId && posted) cache.home = { ...cached, spaces: [...cached.spaces.filter((s) => s.id !== posted.id), posted] };
      else if (cached && !posted) cache.home = null;
      void queryClient.invalidateQueries({ queryKey: homeKey(result.homeId) });
      void refreshRooms().catch(() => {});
      publish(ownerKey, sessionId, { entry, ledger, paused: null });
      await sendLayout();
    }
    if (!retry) await sendLayout();
    if (retry) retryLater(ownerKey, sessionId, gen);
    localErrors.delete(`${key}:pass`);
    const view = { session, entry, layout, ledger };
    publish(ownerKey, sessionId, { ...view, paused, pausedLimit, retrying: retry, running: false, localError: null });
    if (!retry && ended && ledger.reviewed && Object.values(ledger.rooms).every(roomTerminal)
      && (finalLayoutDelivered(view) || !Object.values(ledger.rooms).some((room) => room.state === 'saved'))) {
      await deleteHomeCapture(ownerKey, sessionId).catch(() => {});
      fileCache.delete(key);
      useHomeCaptureStore.setState((state) => forgetLocalSession(state, sessionId));
    }
  } catch (error) {
    if (error instanceof Stopped) return;
    // Storage or unexpected failures: keep the files; retry a few times, then stop and say so.
    const giveUp = localFailure(`${key}:pass`, error);
    if (!giveUp) retryLater(ownerKey, sessionId, gen);
    useHomeCaptureStore.setState((state) => {
      const view = state.sessions[sessionId];
      return view ? { sessions: { ...state.sessions, [sessionId]: { ...view, running: false, retrying: !giveUp, localError: giveUp ? 'LOCAL_ERROR' : null } } } : state;
    });
  }
}

/**
 * Queues a change to the ledger (review actions); the queue applies it at the start of its next pass, so a pass in
 * flight cannot overwrite it. Resolves once that pass is done.
 */
export async function updateHomeLedger(ownerKey: string, sessionId: string, change: (ledger: HomeCaptureLedger) => void): Promise<void> {
  const key = jobKey(ownerKey, sessionId);
  pendingMutations.set(key, [...(pendingMutations.get(key) ?? []), change]);
  // An optimistic view for the screen; the pass publishes the stored result.
  const view = useHomeCaptureStore.getState().sessions[sessionId];
  if (view) {
    const ledger = structuredCloneJSON(view.ledger);
    change(ledger);
    publish(ownerKey, sessionId, { entry: view.entry, ledger });
  }
  await scheduleHomeUpload(ownerKey, sessionId, { force: true });
}

const resumed = new Set<string>();
/**
 * App start and foreground: resume the signed-in owner's sessions. A session that is not being scanned and still has
 * pending rooms shows "Saving an unfinished home scan" once per app run.
 */
export async function resumeHomeUploads(ownerKey: string, notify?: (message: string) => void): Promise<void> {
  let listed = true;
  const entries = await listHomeCaptures(ownerKey).catch(() => { listed = false; return [] as HomeCaptureSessionEntry[]; });
  if (useSession.getState().principal?.id !== ownerKey) return;
  // Review 2 minor 5: the folders on this phone are known from here on (the home screen's "scan still running" gate waits for this). A failed listing
  // leaves the answer as it was: unknown stays unknown, so the gate stays closed until a later foreground lists successfully.
  if (listed) useHomeCaptureStore.setState({ localSessions: entries.map((entry) => entry.sessionId.toLowerCase()) });
  // Stored resume intents of sessions that no longer exist (only after a successful listing).
  if (listed) await pruneResumeIntents(ownerKey, entries.map((entry) => entry.sessionId)).catch(() => {});
  for (const entry of entries) {
    const key = jobKey(ownerKey, entry.sessionId);
    if (!entry.active && entry.pendingRooms > 0 && !resumed.has(key) && !running.has(key)) {
      resumed.add(key);
      notify?.(i18n.t('capture.home.resuming'));
    }
    resumed.add(key);
    void scheduleHomeUpload(ownerKey, entry.sessionId);
  }
}


/**
 * "Yeni ev olarak kaydet" for a resumed session whose home was deleted: the session becomes an ordinary one (no `resume`, no `homeId`), its
 * held rooms are pending again and the queue saves them as a new home, placed by the session's own layout. Only the user's tap calls this.
 * The stored intent goes first, or a rebuilt ledger would make the session a resumed one again. Rooms already saved into the deleted home
 * are `deleted` (their scans are gone), as `reset()` does for a normal session.
 */
export async function saveResumedAsNewHome(ownerKey: string, sessionId: string): Promise<void> {
  await forgetResumeIntent(ownerKey, sessionId);
  await updateHomeLedger(ownerKey, sessionId, (ledger) => {
    delete ledger.resume;
    ledger.homeId = null;
    for (const room of Object.values(ledger.rooms)) {
      if (room.state === 'saved') room.state = 'deleted';
      else if (room.state === 'failed' && room.error === 'HOME_NOT_FOUND') {
        room.state = 'pending';
        delete room.error;
      }
    }
    ledger.layout = { sentRevision: null, anchor: ledger.layout.anchor ?? null, levels: [] };
  });
}

/** Test seam: forget module state between tests. */
export function resetHomeUploaderForTests() {
  stopHomeUploads();
  running.clear();
  resumed.clear();
  localErrors.clear();
  pendingMutations.clear();
  stripGenerations.clear();
  useHomeCaptureStore.setState({ sessions: {}, consent: {}, resume: {}, localSessions: null });
}
