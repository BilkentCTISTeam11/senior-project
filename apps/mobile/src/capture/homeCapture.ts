import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { capabilityClass } from '../capabilities';
import i18n from '../i18n';
import type { HomeDetectorOptions } from './homeStartOptions';
import type { CaptureMark, CaptureResult } from './types';

/**
 * P3-2c native wrapper for the multi-room home capture (docs/tasks/mobile/P3-2-multi-room-capture.md §3.4, bridge
 * contract in P3-2b-verification.md). The files are the source of truth; events are only nudges.
 */

/** Capture chips in display order (HomeCaptureMath.swift `homeCaptureChips`); `Bahçe` is not a chip (D2). */
export const HOME_CAPTURE_CHIPS = [
  'living', 'kitchen', 'dining', 'bedroom', 'kids', 'study', 'bathroom', 'wc', 'laundry', 'corridor', 'stairs',
  'balcony', 'storage', 'other',
] as const;
export type HomeCaptureChip = (typeof HOME_CAPTURE_CHIPS)[number];

export type HomeCaptureEndReason =
  | 'finished' | 'background' | 'restartFailed' | 'trackingFailure' | 'deviceTooHot' | 'thermal' | 'interrupted';

export interface HomeCaptureStartResult {
  sessionId: string;
  rooms: number;
  endReason: HomeCaptureEndReason | string;
}
export interface HomeCaptureSessionEntry {
  sessionId: string;
  startedAt: string | null;
  homeName: string | null;
  end: { reason: string; at: string } | null;
  rooms: number;
  pendingRooms: number;
  removedRooms: number;
  uploadedRooms: number;
  layoutRevision: number | null;
  hasLedger: boolean;
  active: boolean;
}
export interface HomeCaptureSessionFile {
  version: 1;
  sessionId: string;
  startedAt: string;
  homeName: string;
  end: { reason: string; at: string } | null;
}
/**
 * M9-2 §5.1: the room file's top-level `marks` field, written natively with the room (no camera poses; positions in the built room's frame).
 * `committed`: the detector snapshot joined; `late`/`failed`: manual items only; `stripped`: after a DETECTOR withdrawal. The field is gone from the
 * tombstone of an uploaded room. Read through `homeRoomMarks` in the uploader, never trusted as typed.
 */
export interface HomeRoomMarks {
  version: 1;
  state: 'committed' | 'late' | 'failed' | 'stripped';
  detectorStatus?: string | null;
  items: CaptureMark[];
  surfaceSuggestions?: unknown[];
  rawScanId?: string | null;
}
/** A room file, or its tombstone once uploaded (`uploaded: true`, ids, no `scan`, no chip). */
export interface HomeCaptureRoomFile {
  version: 1;
  index: number;
  captureKey: string;
  chip?: HomeCaptureChip | null;
  final?: boolean;
  storyHint?: 1 | -1;
  removed?: boolean;
  uploaded?: boolean;
  homeId?: string;
  roomId?: string;
  spaceId?: string;
  scan?: CaptureResult;
  /** M9-2: the room's manual marks and detector items; absent for a scan without the detector and in a tombstone. */
  marks?: HomeRoomMarks;
}
export interface HomeCapturePlacement {
  /** Radians; home = rotateY(p, yaw) + (x, z). */
  yaw: number;
  x: number;
  z: number;
  /** Datum-relative home-frame floor height, metres. */
  floorY: number;
}
export interface HomeCaptureLayoutRoom {
  index: number;
  placement: HomeCapturePlacement | null;
  story: number | null;
  rms: number | null;
  estimated: boolean;
}
export interface HomeCaptureLayoutFile {
  version: 1;
  revision: number;
  ok: boolean;
  error?: string;
  datumY: number | null;
  anchor: number | null;
  rooms: HomeCaptureLayoutRoom[];
  stories: { story: number; floorY: number }[];
}
export type HomeCaptureFileName = `room-${number}.json` | 'layout.json' | 'session.json' | 'upload.json';
export interface HomeCaptureUploadedIds {
  homeId: string;
  roomId: string;
  spaceId: string;
}

interface HomeCaptureModule {
  startHomeCapture(
    labels: Record<string, string>,
    options: { ownerKey: string; sessionId: string; homeName: string } & HomeDetectorOptions,
  ): Promise<HomeCaptureStartResult>;
  listHomeCaptures(ownerKey: string): Promise<HomeCaptureSessionEntry[]>;
  readHomeCaptureFile(ownerKey: string, sessionId: string, name: string): Promise<string | null>;
  writeHomeCaptureLedger(ownerKey: string, sessionId: string, json: string): Promise<void>;
  markHomeCaptureUploaded(ownerKey: string, sessionId: string, index: number, ids: HomeCaptureUploadedIds): Promise<void>;
  deleteHomeCapture(ownerKey: string, sessionId: string): Promise<void>;
  deleteAllHomeCaptures(ownerKey: string, beforeEpochMs: number | null): Promise<void>;
  /** M9-2 N4: not in `FUNCTIONS` (an older client keeps home capture without it); see `stripHomeCaptureDetector`. */
  stripHomeCaptureDetector?(ownerKey: string, beforeEpochMs: number | null): Promise<void>;
  addListener?(
    event: 'onHomeCaptureRoom' | 'onHomeCaptureLayout',
    listener: (event: { sessionId: string; index?: number; revision?: number }) => void,
  ): { remove(): void };
}
const FUNCTIONS = [
  'startHomeCapture', 'listHomeCaptures', 'readHomeCaptureFile', 'writeHomeCaptureLedger', 'markHomeCaptureUploaded',
  'deleteHomeCapture', 'deleteAllHomeCaptures',
] as const;

/** Native labels (P3-2b-verification.md "Label keys"); native fills `{n}`-style placeholders itself. */
const NATIVE_LABELS = [
  'finishHome', 'finishRoom', 'nextRoom', 'changeFloor', 'changeFloorHint', 'floorUp', 'floorDown', 'cancel',
  'removeLastRoom', 'scanning', 'processing', 'roomSaved', 'roomNumbered', 'roomLost', 'roomRemoved', 'removeFailed',
  'storyHintUp', 'storyHintDown', 'finishing', 'markLimit', 'warningRooms', 'warningThermal',
  // P3-2k merged preview after "Evi bitir".
  'previewContinue', 'previewSummary', 'previewNotSaved', 'previewPartial', 'previewLevel', 'previewAllLevels',
  'previewLevelPicker',
] as const;
const NATIVE_ERRORS = ['SCENE_TOO_LARGE', 'TRACKING_LOST', 'INTERRUPTED', 'BUILD_FAILED', 'STORAGE_FAILED', 'TOO_MANY_ROOMS'] as const;
const PLACEHOLDERS = { n: '{n}', k: '{k}', name: '{name}', reason: '{reason}' };

function unsupported(): Error {
  return Object.assign(new Error('UNSUPPORTED'), { code: 'UNSUPPORTED' });
}

/**
 * The native module, only on iOS class A with every home-capture function present (an old dev client without them
 * hides the entry, as capture.ts does for startCapture).
 */
function native(): HomeCaptureModule | null {
  if (Platform.OS !== 'ios' || capabilityClass !== 'A') return null;
  const mod = requireOptionalNativeModule<Partial<HomeCaptureModule>>('KeyifCapabilities');
  return mod && FUNCTIONS.every((name) => typeof mod[name] === 'function') ? (mod as HomeCaptureModule) : null;
}

/** D4 release gate: on in dev and test builds, else only with EXPO_PUBLIC_HOME_CAPTURE=1. */
export function homeCaptureFlagEnabled(): boolean {
  return __DEV__ || process.env.EXPO_PUBLIC_HOME_CAPTURE === '1';
}

/** The "Evi tara" entry: the release flag plus the native capability (iOS, class A, a client with the bridge). */
export function isHomeCaptureAvailable(): boolean {
  return homeCaptureFlagEnabled() && native() !== null;
}

/** Whether the bridge exists, regardless of the release flag (purges and resumes must still run). */
export function hasHomeCaptureStore(): boolean {
  return native() !== null;
}

export function homeCaptureLabels(): Record<string, string> {
  return {
    ...Object.fromEntries(NATIVE_LABELS.map((key) => [key, i18n.t(`capture.home.native.${key}`, PLACEHOLDERS)])),
    ...Object.fromEntries(HOME_CAPTURE_CHIPS.map((chip) => [`chip.${chip}`, i18n.t(`capture.home.chips.${chip}`)])),
    ...Object.fromEntries(NATIVE_ERRORS.map((code) => [`error.${code}`, i18n.t(`capture.home.native.errors.${code}`)])),
  };
}

/** A random v4 UUID for the session folder (the room capture keys are made natively). */
export function newSessionId(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string; getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID().toLowerCase();
  const bytes = new Uint8Array(16);
  if (typeof cryptoApi?.getRandomValues === 'function') cryptoApi.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * M9-2: the detector and mark keys are optional strings (omitted when the detector does not run, so an old native build and an unflagged account get
 * today's home scan). `markLabels` are the mark-flow labels, merged into the home labels (a home label of the same name wins) and never sent as an option.
 */
export type HomeCaptureStartOptions = { ownerKey: string; sessionId: string; homeName: string; markLabels?: Record<string, string> } & HomeDetectorOptions;

export async function startHomeCapture(options: HomeCaptureStartOptions): Promise<HomeCaptureStartResult> {
  const mod = native();
  if (!mod) throw unsupported();
  const { markLabels, ...nativeOptions } = options;
  return mod.startHomeCapture({ ...markLabels, ...homeCaptureLabels() }, nativeOptions);
}

export async function listHomeCaptures(ownerKey: string): Promise<HomeCaptureSessionEntry[]> {
  const mod = native();
  return mod ? mod.listHomeCaptures(ownerKey) : [];
}

/** Parsed JSON object, or null when the file is missing or corrupt (the caller rebuilds, e.g. the ledger). */
export async function readHomeCaptureJSON<T>(ownerKey: string, sessionId: string, name: HomeCaptureFileName): Promise<T | null> {
  const mod = native();
  if (!mod) throw unsupported();
  const text = await mod.readHomeCaptureFile(ownerKey, sessionId, name);
  if (text === null || text === undefined) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as T) : null;
  } catch {
    return null;
  }
}

export async function writeHomeCaptureLedger(ownerKey: string, sessionId: string, ledger: object): Promise<void> {
  const mod = native();
  if (!mod) throw unsupported();
  await mod.writeHomeCaptureLedger(ownerKey, sessionId, JSON.stringify(ledger));
}

export async function markHomeCaptureUploaded(ownerKey: string, sessionId: string, index: number, ids: HomeCaptureUploadedIds): Promise<void> {
  const mod = native();
  if (!mod) throw unsupported();
  await mod.markHomeCaptureUploaded(ownerKey, sessionId, index, ids);
}

export async function deleteHomeCapture(ownerKey: string, sessionId: string): Promise<void> {
  const mod = native();
  if (!mod) throw unsupported();
  await mod.deleteHomeCapture(ownerKey, sessionId);
}

/** Consent-withdrawal purge (privacy review P5). A client without the bridge has nothing to delete. */
export async function deleteAllHomeCaptures(ownerKey: string, beforeEpochMs?: number): Promise<void> {
  const mod = native();
  if (!mod) return;
  await mod.deleteAllHomeCaptures(ownerKey, beforeEpochMs ?? null);
}

/**
 * M9-2 D11: a DETECTOR withdrawal removes what the detector contributed to the home scans still on the phone: the detected items, the lane rows and
 * the raw-scan id from the `marks` field of every inactive session of the owner started before `beforeEpochMs` (manual items stay), and the detector
 * block of the home raw scans of those sessions. An active session is skipped natively, so the caller runs it again when the scan ends. Feature-detected:
 * a client without the function (an older native build) has nothing to strip, so this resolves. Rejects `STORAGE_FAILED` when a file could not be handled
 * (callers retry). Call it through `stripHomeDetector` (homeCaptureControl), which also drops the uploader's cached room files.
 */
export async function stripHomeCaptureDetector(ownerKey: string, beforeEpochMs?: number): Promise<void> {
  const mod = native();
  if (!mod?.stripHomeCaptureDetector) return;
  await mod.stripHomeCaptureDetector(ownerKey, beforeEpochMs ?? null);
}

/** Subscribes to the room/layout nudges; a no-op without the bridge. */
export function addHomeCaptureListener(listener: (event: { sessionId: string }) => void): () => void {
  const mod = native();
  if (!mod?.addListener) return () => {};
  const subscriptions = (['onHomeCaptureRoom', 'onHomeCaptureLayout'] as const).map((event) => mod.addListener!(event, listener));
  return () => subscriptions.forEach((subscription) => subscription.remove());
}
