import { queryClient } from '../api/queryClient';
import { getSessionVersion, signOutSuspended, useSession } from '../auth/session';
import { API_URL } from '../config';
import i18n from '../i18n';
import { refetchVendorStatus } from '../vendor/status';
import type { CaptureFacts } from './captureFacts';
import { nextEvidenceState } from './evidence';
import { flushEvidence } from './evidenceUpload';
import { isScanId, type ScanAsset } from './model';
import { findSentScanAsset } from './products.api';
import { clearUncertainUpload, discardSavedCapture, rememberUncertainUpload, rememberUpload } from './uploadReceipts';

export class ScanUploadError extends Error {
  constructor(readonly code: string) { super(code); }
}
export class UploadUncertainError extends ScanUploadError {
  constructor(readonly startedAt: number) { super('UNCERTAIN'); }
}
export function uploadErrorMessage(error: unknown): string {
  const code = error instanceof ScanUploadError ? error.code : '';
  const key = ({ TOO_LARGE: 'tooLarge', ASSET_FORMAT: 'format', FORBIDDEN: 'forbidden', UNAUTHORIZED: 'unauthorized',
    CANCELLED: 'cancelled', TIMEOUT: 'timeout', NETWORK: 'network', ACCOUNT_CHANGED: 'accountChanged', UNCERTAIN: 'uncertain' } as Record<string, string>)[code] ?? 'failed';
  return i18n.t(`objectCapture.flow.uploadErrors.${key}`);
}

/**
 * `evidence` (OC-06 06c-2): the capture holds reference frames selected for `userId` under that user's consent. The
 * caller sets it only while that user is signed in and still consents; without it the frames are deleted with the capture.
 */
export type UploadInput = { captureId: string; productId: string; vendorId: string; uri: string; bytes: number;
  evidence?: { userId: string; consentVersion: number; grantedAt: string; frames: number };
  /** OC-07 07e: what the phone shot; absent for a capture made before the facts were kept (the server reads "unknown"). */
  captureFacts?: CaptureFacts };
type UploadResult = { asset: ScanAsset; cleanupFailed: boolean };

async function acceptUpload(input: UploadInput, asset: ScanAsset, onAccepted: (asset: ScanAsset) => void): Promise<UploadResult> {
  onAccepted(asset);
  const evidence = input.evidence;
  const owner = !!evidence && useSession.getState().principal?.id === evidence.userId;
  const sending = nextEvidenceState('MODEL_READY', { type: 'MODEL_ACCEPTED', frames: evidence?.frames ?? 0, owner }) === 'EVIDENCE_SENDING';
  const receipt = { assetId: asset.id, productId: input.productId,
    ...(sending && evidence ? { evidence: { state: 'PENDING' as const, attempts: 0, firstAt: Date.now(), userId: evidence.userId, consentVersion: evidence.consentVersion, grantedAt: evidence.grantedAt } } : {}) };
  let cleanupFailed = false;
  try {
    // Persist acceptance BEFORE deleting files. A relaunch never offers a marked capture for upload.
    await rememberUpload(input.captureId, receipt);
    // With frames waiting the folder stays until they are sent (or given up); the outbox deletes it then. The scan's
    // success never waits for that upload.
    if (sending) void flushEvidence();
    else await discardSavedCapture(input.captureId);
  } catch { cleanupFailed = true; }
  return { asset, cleanupFailed };
}

export async function recoverSentUpload(input: UploadInput, startedAt: number, onAccepted: (asset: ScanAsset) => void): Promise<UploadResult | null> {
  const principalId = useSession.getState().principal?.id;
  const asset = await findSentScanAsset(input.productId, input.bytes, startedAt);
  const session = useSession.getState();
  if (session.status !== 'authenticated' || session.principal?.id !== principalId || session.principal?.vendorId !== input.vendorId) {
    throw new ScanUploadError('ACCOUNT_CHANGED');
  }
  if (asset) return acceptUpload(input, asset, onAccepted);
  await clearUncertainUpload(input.captureId);
  return null;
}
export function uploadObjectCapture(input: UploadInput, options: {
  onProgress(fraction: number): void;
  onAccepted(asset: ScanAsset): void;
}): { promise: Promise<UploadResult>; cancel(): void } {
  let cancelled = false;
  let accepted = false;
  let completed = false;
  let bodySent = false;
  let startedAt = 0;
  let rejectCancellation!: (error: ScanUploadError) => void;
  const cancellation = new Promise<never>((_resolve, reject) => { rejectCancellation = reject; });
  let xhr: XMLHttpRequest | undefined;
  const principalId = useSession.getState().principal?.id;
  const checkActive = () => {
    if (cancelled) throw new ScanUploadError('CANCELLED');
    const session = useSession.getState();
    if (session.status !== 'authenticated' || session.principal?.id !== principalId ||
      session.principal?.role !== 'VENDOR_USER' || session.principal.vendorId !== input.vendorId) {
      throw new ScanUploadError('ACCOUNT_CHANGED');
    }
  };
  const send = (token: string) => new Promise<{ status: number; body: unknown; version: number }>((resolve, reject) => {
    checkActive();
    const version = getSessionVersion();
    const request = new XMLHttpRequest();
    xhr = request;
    let settled = false;
    const finish = (error?: ScanUploadError) => {
      if (settled) return;
      settled = true;
      xhr = undefined;
      request.onload = null; request.onerror = null; request.ontimeout = null; request.onabort = null;
      request.upload.onprogress = null;
      if (error) reject(error);
      else {
        let body: unknown = null;
        try { body = JSON.parse(request.responseText); } catch { /* errors can be plain text */ }
        resolve({ status: request.status, body, version });
      }
    };
    request.open('POST', `${API_URL.replace(/\/$/, '')}/vendor/products/${encodeURIComponent(input.productId)}/assets/upload`);
    request.timeout = 300_000;
    request.withCredentials = false;
    request.setRequestHeader('Authorization', `Bearer ${token}`);
    // React Native supplies the boundary; explicitly setting Content-Type would break multipart.
    const body = new FormData();
    // Before the file, so the server has the text field when the file arrives.
    if (input.captureFacts) body.append('captureFacts', JSON.stringify(input.captureFacts));
    body.append('file', { uri: input.uri, name: 'model.usdz', type: 'model/vnd.usdz+zip' } as unknown as Blob);
    request.upload.onprogress = (event) => {
      if (!cancelled && event.lengthComputable && event.total > 0) {
        const fraction = Math.min(1, Math.max(0, event.loaded / event.total));
        if (fraction === 1) bodySent = true;
        options.onProgress(fraction);
      }
    };
    request.onload = () => finish();
    request.onerror = () => finish(new ScanUploadError('NETWORK'));
    request.ontimeout = () => finish(new ScanUploadError('TIMEOUT'));
    request.onabort = () => finish(new ScanUploadError('CANCELLED'));
    bodySent = false;
    if (!startedAt) startedAt = Date.now();
    request.send(body);
  });
  const pipeline = (async () => {
    checkActive();
    let token: string | null;
    try { token = await useSession.getState().getValidAccessToken(); }
    catch { checkActive(); throw new ScanUploadError('NETWORK'); }
    checkActive();
    if (!token) { await useSession.getState().onUnauthorized(); throw new ScanUploadError('UNAUTHORIZED'); }
    let response = await send(token);
    checkActive();
    if (response.status === 401) {
      // This response explicitly rejected the request; it is not an ambiguous transport failure.
      bodySent = false;
      options.onProgress(0);
      try { token = await useSession.getState().refresh(); }
      catch { checkActive(); throw new ScanUploadError('NETWORK'); }
      // refresh may have already signed out; report failed refresh through the native auth handler.
      if (cancelled) throw new ScanUploadError('CANCELLED');
      const current = useSession.getState().principal;
      if (current && (current.id !== principalId || current.vendorId !== input.vendorId)) throw new ScanUploadError('ACCOUNT_CHANGED');
      if (!token) { await useSession.getState().onUnauthorized(); throw new ScanUploadError('UNAUTHORIZED'); }
      checkActive();
      options.onProgress(0);
      response = await send(token);
      checkActive();
      if (response.status === 401) { await useSession.getState().onUnauthorized(); throw new ScanUploadError('UNAUTHORIZED'); }
    }
    if (response.status === 403) {
      if (response.body && typeof response.body === 'object' && 'code' in response.body && response.body.code === 'ACCOUNT_SUSPENDED') {
        await signOutSuspended(response.version);
      } else if (response.version === getSessionVersion()) refetchVendorStatus(queryClient, 403, response.body);
      throw new ScanUploadError('FORBIDDEN');
    }
    if (response.status === 413) throw new ScanUploadError('TOO_LARGE');
    if (response.status === 400 && response.body && typeof response.body === 'object' &&
      'code' in response.body && response.body.code === 'ASSET_FORMAT') throw new ScanUploadError('ASSET_FORMAT');
    if (response.status !== 202 || !response.body || typeof response.body !== 'object' ||
      !('id' in response.body) || typeof response.body.id !== 'string' || !isScanId(response.body.id)) {
      throw new ScanUploadError('FAILED');
    }
    const asset = response.body as ScanAsset;
    accepted = true;
    return acceptUpload(input, asset, options.onAccepted);
  })().catch(async (error: unknown) => {
    if (bodySent && error instanceof ScanUploadError && (error.code === 'TIMEOUT' || error.code === 'NETWORK')) {
      checkActive();
      let recovered: UploadResult | null;
      try {
        recovered = await recoverSentUpload(input, startedAt, (asset) => { accepted = true; options.onAccepted(asset); });
      } catch (failure) {
        if (failure instanceof ScanUploadError && failure.code === 'ACCOUNT_CHANGED') throw failure;
        // Preserve the check requirement if the user goes Back or relaunches after an ambiguous failure.
        await rememberUncertainUpload(input.captureId, startedAt).catch(() => {});
        throw new UploadUncertainError(startedAt);
      }
      if (recovered) return recovered;
    }
    throw error;
  });
  const promise = Promise.race([pipeline, cancellation]).finally(() => { completed = true; });
  return { promise, cancel: () => {
    if (completed || accepted) return;
    // Cancel is hidden after sending, but confirmed navigation/unmount still aborts the work.
    // The server may already have accepted it: preserve reconciliation for the next resume.
    if (bodySent) void rememberUncertainUpload(input.captureId, startedAt).catch(() => {});
    cancelled = true;
    xhr?.abort();
    // Token lookup/refresh belongs to the session and may continue; this upload stops immediately.
    rejectCancellation(new ScanUploadError('CANCELLED'));
  } };
}
