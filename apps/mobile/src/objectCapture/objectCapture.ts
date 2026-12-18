import { requireOptionalNativeModule } from 'expo';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import i18n from '../i18n';
import { posesBuildEnabled, type CaptureFactsRecord } from './captureFacts';

export type ObjectCaptureSupport = 'supported' | 'unsupported';
export type ObjectCaptureMeta = { productId: string; productName: string; vendorId: string };
export type ObjectCaptureResult = { captureId: string; imageCount: number };
/** OC-06 06c: a reference frame kept beside a scan (a small JPEG in the capture's `Evidence/` folder). */
export type EvidenceFrame = { uri: string; bytes: number };
/** Who the frames were selected for. Frames are sent only while that user is signed in and still consents (06b). */
export type EvidenceOwner = { evidenceUserId?: string; evidenceConsentVersion?: string; evidenceGrantedAt?: string };
/**
 * The consenting user, the consent's version and when that grant was given, passed with a reconstruction that should
 * select frames. `grantedAt` tells one grant from the next: frames of a withdrawn grant are never sent under a new one.
 */
export type EvidenceRequest = { userId: string; consentVersion: number; grantedAt: string };
/** Mirrors the native retention rule: a capture folder is deleted 14 days after it was made. */
export const OBJECT_CAPTURE_MAX_AGE_DAYS = 14;
/** OC-07 07e: the capture facts travel as strings beside the owner keys; absent with a dev client older than this bundle. */
export type ObjectReconstructionResult = { uri: string; bytes: number; evidence?: EvidenceFrame[] } & EvidenceOwner & CaptureFactsRecord;
export type StoredObjectCapture = ObjectCaptureResult & {
  hasModel: boolean;
  bytes: number;
  createdAt: string;
  meta: ObjectCaptureMeta & EvidenceOwner & CaptureFactsRecord;
  // Absent with a dev client older than this bundle (bridge contract): then there are no frames.
  evidenceCount?: number;
  evidence?: EvidenceFrame[];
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
  // OC-06 06c. Never in `functions` below: an older dev client lacks them and must keep its vendor card. Each is
  // checked where it is used.
  // `poses: '1'`: OC-11 rule 34(a) spike, the camera poses of the kept frames (a native build before it ignores the key).
  reconstructObjectWithEvidence?(captureId: string, options: { userId: string; consentVersion: string; grantedAt: string; poses?: '1' }): Promise<ObjectReconstructionResult>;
  listObjectCapturesBrief?(): Promise<StoredObjectCapture[]>;
  trimObjectCaptureToEvidence?(captureId: string): Promise<void>;
  removeObjectCaptureEvidence?(captureId: string): Promise<void>;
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
/** As `reconstructObject`, and selects the reference frames first. Without the native function: no frames, as before. */
export function reconstructObjectWithEvidence(captureId: string, request: EvidenceRequest): Promise<ObjectReconstructionResult> {
  return invoke((native) => typeof native.reconstructObjectWithEvidence === 'function'
    ? native.reconstructObjectWithEvidence(captureId, { userId: request.userId, consentVersion: String(request.consentVersion),
      grantedAt: request.grantedAt, ...(posesBuildEnabled() ? { poses: '1' as const } : {}) })
    : native.reconstructObject(captureId));
}
/** The stored captures without their folder sizes (`bytes` is 0): cheap enough for every return to the foreground. */
export function listObjectCapturesBrief(): Promise<StoredObjectCapture[]> {
  return invoke((native) => typeof native.listObjectCapturesBrief === 'function' ? native.listObjectCapturesBrief() : native.listObjectCaptures());
}
/** After the model was accepted, while the frames still wait: everything but the frames is deleted. */
export function trimObjectCaptureToEvidence(captureId: string): Promise<void> {
  return invoke(async (native) => { await native.trimObjectCaptureToEvidence?.(captureId); });
}
/** Deletes a capture's frames; its images and model stay. */
export function removeObjectCaptureEvidence(captureId: string): Promise<void> {
  return invoke(async (native) => { await native.removeObjectCaptureEvidence?.(captureId); });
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
