import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import i18n from '../i18n';
import type { detectorClassesJSON as BuildDetectorClassesJSON } from './detectorClasses';

/** P3-1 dev-only multi-room probe (docs/tasks/mobile/P3-1-multi-room-probe.md). Never used in Release. */
/** Same order as MultiRoomProbeHost.roomNames (a Jest test checks the parity). */
export const MULTI_ROOM_NAMES = [
  'salon', 'kitchen', 'bedroom', 'bathroom', 'corridor', 'stairs', 'balcony', 'storage', 'garden', 'entrance', 'other',
] as const;
/** P3-1b §7: the detector runs only to measure thermal/memory/battery; ANE only. */
export type MultiRoomDetectorMode = 'off' | 'ane';
const NATIVE_LABELS = [
  'finishRoom', 'nextRoom', 'rescanFirst', 'finishHome', 'scaleTest', 'close', 'scanning', 'rescanning', 'processing',
  'restartFailed', 'roomSaved', 'finishingAfterBuild', 'finishing', 'ended', 'scaling', 'scaled', 'structureOk',
  'structureFailed',
  // P3-1c exterior segments (docs/tasks/mobile/P3-1c-exterior-probe.md §10).
  'exterior', 'exteriorFinish', 'exteriorAdd', 'exteriorUndo', 'exteriorNewGroup', 'exteriorHoldStill', 'exteriorStatus',
  'exteriorNotNormal', 'exteriorMiss', 'exteriorTooFar', 'exteriorRayLine', 'exteriorRayPoint', 'exteriorThermalWarning',
  'exteriorTrackingLost', 'exteriorRefusedAlignment', 'exteriorRefusedThermal', 'exteriorRefusedBatteryStart',
  'exteriorRefusedBattery', 'exteriorEnded', 'previewLive', 'previewDark',
] as const;
/** P3-1c tap labels, same order as MultiRoomProbeHost.exteriorLabels (a Jest test checks the parity). */
export const EXTERIOR_LABELS = [
  'facadeCorner', 'gardenBoundary', 'pool', 'carPort', 'balconyOverhang', 'roofEdge', 'floorLine', 'sharedDoor',
  'checkpoint', 'baseline',
] as const;
/** P3-1c group attribute chips, same order as MultiRoomProbeHost.exteriorAttributes. */
export const EXTERIOR_ATTRIBUTES = [
  'side.street', 'side.garden', 'side.flank', 'target.s2', 'target.s3', 'target.s4', 'target.underside',
  'cladding.stone', 'cladding.render',
] as const;
/** P3-1c §5.1: the first segment of a run. */
export type MultiRoomStartWith = 'room' | 'exterior';

export interface MultiRoomProbeResult {
  fileUrl: string | null;
  rooms: number;
  /** Rooms with geometry (re-scans included), same as the list's builtRooms. */
  builtRooms: number;
  endReason: string;
}
export interface MultiRoomProbeRun {
  id: string;
  fileUrl: string;
  startedAt: string;
  rooms: number;
  builtRooms: number;
  endReason: string;
  structureOk: boolean;
  charging: boolean;
  mode: string;
  /** End reason known but StructureBuilder results not yet written (app died while finishing). */
  endPending: boolean;
  bytes: number;
  /** Run-file version: 1 (P3-1), 2 (P3-1b) or 3 (P3-1c). Native lists report 1 for files without a version. */
  version?: number;
  /** v2: whether every room shared one world frame; null when undecided or for v1 files. */
  sharedFrame?: boolean | null;
  detector?: string;
  /** v3: exterior segments that ran (refused ones excluded); 0 for v1/v2 files. */
  exteriorSegments?: number;
}
type ProbeModule = {
  startMultiRoomProbe?: (labels: Record<string, string>, options: Record<string, string>) => Promise<MultiRoomProbeResult>;
  listMultiRoomProbes?: () => Promise<MultiRoomProbeRun[]>;
  deleteMultiRoomProbes?: () => Promise<void>;
};

function unsupported(): Error {
  return Object.assign(new Error('UNSUPPORTED'), { code: 'UNSUPPORTED' });
}

/** The probe counts as unavailable unless a Debug native module exposes the start function. */
function native(): Required<ProbeModule> | null {
  if (!__DEV__ || Platform.OS !== 'ios') return null;
  const mod = requireOptionalNativeModule<ProbeModule>('KeyifCapabilities');
  return typeof mod?.startMultiRoomProbe === 'function' &&
    typeof mod.listMultiRoomProbes === 'function' &&
    typeof mod.deleteMultiRoomProbes === 'function'
    ? (mod as Required<ProbeModule>)
    : null;
}

export function isMultiRoomProbeAvailable(): boolean {
  return native() !== null;
}

export function multiRoomProbeLabels(detector: MultiRoomDetectorMode = 'off'): Record<string, string> {
  return {
    ...Object.fromEntries(NATIVE_LABELS.map((key) => [key, i18n.t(`dev.multiroom.native.${key}`)])),
    ...Object.fromEntries(MULTI_ROOM_NAMES.map((name) => [`room.${name}`, i18n.t(`dev.multiroom.rooms.${name}`)])),
    ...Object.fromEntries(EXTERIOR_LABELS.map((key) => [`exterior.label.${key}`, i18n.t(`dev.multiroom.exterior.labels.${key}`)])),
    ...Object.fromEntries(EXTERIOR_ATTRIBUTES.map((key) => [`exterior.${key}`, i18n.t(`dev.multiroom.exterior.${key}`)])),
    ...(detector === 'ane' ? { detectorStatus: i18n.t('capture.detector.status') } : {}),
  };
}

export async function startMultiRoomProbe(
  options: { presentFallback: boolean; detector?: MultiRoomDetectorMode; startWith?: MultiRoomStartWith; overlay?: boolean },
): Promise<MultiRoomProbeResult> {
  const mod = native();
  if (!mod) throw unsupported();
  const detector = options.detector === 'ane' ? 'ane' : 'off';
  const nativeOptions: Record<string, string> = {
    presentFallback: options.presentFallback ? '1' : '0',
    startWith: options.startWith === 'exterior' ? 'exterior' : 'room',
    overlay: options.overlay ? '1' : '0',
  };
  if (detector === 'ane') {
    // Same lazy, development-only require as capture.ts.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { detectorClassesJSON } = require('./detectorClasses') as { detectorClassesJSON: typeof BuildDetectorClassesJSON };
    nativeOptions.detector = 'ane';
    nativeOptions.detectorClasses = detectorClassesJSON(i18n.language.startsWith('tr') ? 'tr' : 'en');
  }
  return mod.startMultiRoomProbe(multiRoomProbeLabels(detector), nativeOptions);
}

export async function listMultiRoomProbes(): Promise<MultiRoomProbeRun[]> {
  const mod = native();
  return mod ? mod.listMultiRoomProbes() : [];
}

export async function deleteMultiRoomProbes(): Promise<void> {
  const mod = native();
  if (!mod) throw unsupported();
  await mod.deleteMultiRoomProbes();
}
