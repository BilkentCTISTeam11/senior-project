import { requireOptionalNativeModule } from 'expo';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import i18n from '../i18n';

export type ObjectCaptureSupport = 'supported' | 'unsupported';
export type ObjectCaptureMeta = { productId: string; productName: string; vendorId: string };
export type ObjectCaptureResult = { captureId: string; imageCount: number };
export type ObjectReconstructionResult = { uri: string; bytes: number };
export type StoredObjectCapture = ObjectCaptureResult & {
  hasModel: boolean;
  bytes: number;
  createdAt: string;
  meta: ObjectCaptureMeta;
};
export type ObjectReconstructionProgress = { captureId: string; fraction: number };

type ObjectCaptureModule = {
  getObjectCaptureSupport(): ObjectCaptureSupport;
  startObjectCapture(labels: Record<string, string>, meta: ObjectCaptureMeta & { minShots: string }): Promise<ObjectCaptureResult>;
  reconstructObject(captureId: string): Promise<ObjectReconstructionResult>;
  cancelReconstruction(captureId: string): Promise<void>;
  discardObjectCapture(captureId: string): Promise<void>;
  listObjectCaptures(): Promise<StoredObjectCapture[]>;
  addListener(event: 'onObjectReconstructionProgress', listener: (event: ObjectReconstructionProgress) => void): { remove(): void };
};
const functions = ['getObjectCaptureSupport', 'startObjectCapture', 'reconstructObject',
  'cancelReconstruction', 'discardObjectCapture', 'listObjectCaptures', 'addListener'] as const;

function nativeModule(): ObjectCaptureModule | null {
  if (Platform.OS !== 'ios') return null;
  const native = requireOptionalNativeModule<ObjectCaptureModule>('KeyifCapabilities');
  return native && functions.every((key) => typeof native[key] === 'function') ? native : null;
}

export function getObjectCaptureSupport(): ObjectCaptureSupport {
  try { return nativeModule()?.getObjectCaptureSupport() === 'supported' ? 'supported' : 'unsupported'; }
  catch { return 'unsupported'; }
}

const errorKeys = {
  UNSUPPORTED: 'unsupported', CAMERA_DENIED: 'cameraDenied', STORAGE_FULL: 'storageFull',
  CANCELLED: 'cancelled', INTERRUPTED: 'interrupted', BUSY: 'busy', CAPTURE_FAILED: 'captureFailed',
  NOT_FOUND: 'notFound', RECONSTRUCTION_FAILED: 'reconstructionFailed', FINISH_FAILED: 'finishFailed',
} as const;

export function objectCaptureErrorMessage(error: unknown): string {
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code : '';
  const key = errorKeys[code as keyof typeof errorKeys] ?? 'captureFailed';
  return i18n.t(`objectCapture.errors.${key}`);
}

async function invoke<T>(operation: (native: ObjectCaptureModule) => Promise<T>): Promise<T> {
  try {
    const native = nativeModule();
    if (!native) throw { code: 'UNSUPPORTED' };
    return await operation(native);
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code : 'CAPTURE_FAILED';
    throw Object.assign(new Error(objectCaptureErrorMessage({ code })), { code });
  }
}

export const objectCaptureLabelKeys = [
  'cancel', 'detect', 'start', 'reset', 'manualShot', 'newPass', 'flip', 'confirmFlip', 'cancelFlip', 'finish',
  'initializing', 'ready', 'detecting', 'capturing', 'finishing', 'images', 'trackingUnavailable',
  'trackingInitializing', 'trackingLost', 'trackingFeatures', 'cameraTimeout', 'tooClose', 'tooFar',
  'movingTooFast', 'lowLight', 'tooDark', 'outOfView', 'notFlippable', 'overCapturing', 'notDetected',
  'detectHint', 'detectionRetry', 'warmup', 'passComplete', 'walkHint', 'flipHint',
  'finishLocked', 'finishAnytime', 'cancelConfirmTitle', 'cancelConfirmDelete', 'cancelConfirmKeep',
] as const;

/** Fixed-product mode: Finish unlocks after this many images even without a completed pass (tunable without a native change). */
export const OBJECT_CAPTURE_MIN_SHOTS = 20;

export function objectCaptureLabels(): Record<string, string> {
  return Object.fromEntries(objectCaptureLabelKeys.map((key) => [key, i18n.t(`objectCapture.native.${key}`)]));
}
export function startObjectCapture(meta: ObjectCaptureMeta): Promise<ObjectCaptureResult> {
  return invoke((native) => native.startObjectCapture(objectCaptureLabels(), { ...meta, minShots: String(OBJECT_CAPTURE_MIN_SHOTS) }));
}
export function reconstructObject(captureId: string): Promise<ObjectReconstructionResult> {
  return invoke((native) => native.reconstructObject(captureId));
}
export function cancelReconstruction(captureId: string): Promise<void> {
  return invoke((native) => native.cancelReconstruction(captureId));
}
export function discardObjectCapture(captureId: string): Promise<void> {
  return invoke((native) => native.discardObjectCapture(captureId));
}
export function listObjectCaptures(): Promise<StoredObjectCapture[]> {
  return invoke((native) => native.listObjectCaptures());
}

/** Follows only this capture; detaches on id change and unmount. Unsupported clients have no subscription. */
export function useObjectReconstructionProgress(captureId: string | null): number {
  const [progress, setProgress] = useState<{ captureId: string | null; fraction: number }>({ captureId, fraction: 0 });
  if (progress.captureId !== captureId) setProgress({ captureId, fraction: 0 });
  useEffect(() => {
    if (!captureId) return;
    let active = true;
    const subscription = nativeModule()?.addListener('onObjectReconstructionProgress', (event) => {
      if (active && event.captureId.toLowerCase() === captureId.toLowerCase() && Number.isFinite(event.fraction)) {
        setProgress({ captureId, fraction: Math.min(1, Math.max(0, event.fraction)) });
      }
    });
    return () => { active = false; subscription?.remove(); };
  }, [captureId]);
  return progress.captureId === captureId ? progress.fraction : 0;
}
