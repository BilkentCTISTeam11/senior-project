import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import i18n from '../i18n';

/** P3-1 dev-only multi-room probe (docs/tasks/mobile/P3-1-multi-room-probe.md). Never used in Release. */
export const MULTI_ROOM_NAMES = ['salon', 'kitchen', 'bedroom', 'bathroom', 'corridor', 'stairs', 'other'] as const;
const NATIVE_LABELS = [
  'finishRoom', 'nextRoom', 'rescanFirst', 'finishHome', 'scaleTest', 'close', 'scanning', 'rescanning', 'processing',
  'restartFailed', 'roomSaved', 'finishingAfterBuild', 'finishing', 'ended', 'scaling', 'scaled', 'structureOk',
  'structureFailed',
] as const;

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

export function multiRoomProbeLabels(): Record<string, string> {
  return {
    ...Object.fromEntries(NATIVE_LABELS.map((key) => [key, i18n.t(`dev.multiroom.native.${key}`)])),
    ...Object.fromEntries(MULTI_ROOM_NAMES.map((name) => [`room.${name}`, i18n.t(`dev.multiroom.rooms.${name}`)])),
  };
}

export async function startMultiRoomProbe(options: { presentFallback: boolean }): Promise<MultiRoomProbeResult> {
  const mod = native();
  if (!mod) throw unsupported();
  return mod.startMultiRoomProbe(multiRoomProbeLabels(), { presentFallback: options.presentFallback ? '1' : '0' });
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
