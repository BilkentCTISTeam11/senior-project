import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { useSession } from '../auth/session';
import { capabilityClass } from '../capabilities';

/**
 * Detector state shared by capture and the model sync. No API imports: the root layout loads this module at start
 * so sign-out and account switches clear the model even if the capture screen never opened.
 *
 * `off`: capture passes no detector option. `pending`/`ready`: capture passes the detector; native loads the cached
 * model (of `version` when known) or logs MODEL_MISSING and scans without it. Capture never waits for a download.
 */
export type DetectorReadiness = { state: 'off' } | { state: 'pending' | 'ready'; version?: string };
export interface DetectorModelStatus {
  state: 'ready' | 'downloading' | 'missing' | 'error';
  version?: string;
  code?: string;
}
/** M9-1g: Core ML compute units a registry model may require; native refuses any other value (INVALID_REQUEST). */
export type DetectorComputeUnits = 'all' | 'cpuAndGPU' | 'cpuOnly' | 'cpuAndNeuralEngine';
export interface DetectorModelRequest {
  version: string;
  sha256: string;
  bytes: number;
  classOrderSha256: string;
  /** Present only when the registry row names it; absent = the phone default (older models and older APIs). */
  computeUnits?: DetectorComputeUnits;
  url: string;
}
export interface DetectorModelModule {
  ensureDetectorModel(request: DetectorModelRequest): Promise<DetectorModelStatus>;
  detectorModelStatus(): Promise<DetectorModelStatus>;
  clearDetectorModel(): Promise<void>;
}

let readiness: DetectorReadiness = { state: 'off' };
let scansRunning = 0;
/** A native single-room scan is running: the consent sweep must not touch the scan's sidecar folders meanwhile. */
export const isScanRunning = () => scansRunning > 0;
let withdrawalsInFlight = 0;
/** A consent withdrawal is between its cache mark and its API answer: the cache holds a provisional withdrawn row, the sweep must wait. */
export const isWithdrawalInFlight = () => withdrawalsInFlight > 0;
export const withdrawalStarted = () => { withdrawalsInFlight += 1; };
export const withdrawalEnded = () => { withdrawalsInFlight = Math.max(0, withdrawalsInFlight - 1); };
export const scanStarted = () => { scansRunning += 1; };
export const scanEnded = () => { scansRunning = Math.max(0, scansRunning - 1); };
let generation = 0;

export function detectorReadiness(): DetectorReadiness {
  return readiness;
}
export function setDetectorReadiness(next: DetectorReadiness): void {
  readiness = next;
}
/** Bumped by every clear; a sync started under an older generation never writes state again. */
export function detectorGeneration(): number {
  return generation;
}

/**
 * M9-3c: this device can run the on-device detector at all (iOS, capability class A: the one check `detectorModelNative` and the scan
 * start already use). The consent cards and the grant actions are shown only here; withdrawing an existing grant never depends on it.
 */
export const detectorDeviceSupported = (): boolean => Platform.OS === 'ios' && capabilityClass === 'A';

export function detectorModelNative(): DetectorModelModule | null {
  if (!detectorDeviceSupported()) return null;
  const module = requireOptionalNativeModule<Partial<DetectorModelModule>>('KeyifCapabilities');
  // Older dev clients lack the store; they only run the detector through the DEBUG switch.
  return module?.ensureDetectorModel && module.detectorModelStatus && module.clearDetectorModel
    ? (module as DetectorModelModule)
    : null;
}

/** Kill switch: forget the answer and remove the cached model (flag gone, DISABLED/NONE, sign-out, account switch). */
export async function clearDetectorModel(): Promise<void> {
  generation += 1;
  readiness = { state: 'off' };
  try {
    await detectorModelNative()?.clearDetectorModel();
  } catch {
    // The next capture-screen open clears again.
  }
}

let unsubscribe: (() => void) | null = null;
/** Called once from the root layout. App start (no previous principal) and token refreshes do not clear. */
export function installDetectorModelSessionClear(): () => void {
  if (!unsubscribe) {
    const stop = useSession.subscribe((state, previous) => {
      const was = previous.principal?.id;
      if (was && was !== state.principal?.id) void clearDetectorModel();
    });
    // Unsubscribing resets the hook, so a later install listens again.
    const remove = () => { stop(); if (unsubscribe === remove) unsubscribe = null; };
    unsubscribe = remove;
  }
  return unsubscribe;
}
