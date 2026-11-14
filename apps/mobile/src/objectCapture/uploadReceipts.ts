import AsyncStorage from '@react-native-async-storage/async-storage';
import { isScanId } from './model';
import { discardObjectCapture } from './objectCapture';

/**
 * OC-06 06c-2: frames that still wait to be sent for an accepted model (the state machine's EVIDENCE_PENDING). `userId` and
 * `consentVersion` are the consenting user's; the text's hash and locale travel with the grant, not with the frames.
 */
export type EvidenceReceipt = { state: 'PENDING'; attempts: number; firstAt: number; userId: string; consentVersion: number };
export type UploadReceipt = { assetId: string; productId: string; evidence?: EvidenceReceipt };
function evidenceReceipt(value: unknown): EvidenceReceipt | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { state, attempts, firstAt, userId, consentVersion } = value as Record<string, unknown>;
  return state === 'PENDING' && typeof attempts === 'number' && Number.isFinite(attempts) &&
    typeof firstAt === 'number' && Number.isFinite(firstAt) && typeof userId === 'string' && !!userId &&
    typeof consentVersion === 'number' && Number.isFinite(consentVersion)
    ? { state, attempts, firstAt, userId, consentVersion } : undefined;
}
const key = (captureId: string) => `keyif.object-capture.uploaded.${captureId}`;
// Keep an accepted upload protected in this process even if storage temporarily fails.
const pending = new Map<string, UploadReceipt>();
const uncertain = new Map<string, number>();
const attemptKey = (captureId: string) => `keyif.object-capture.uncertain.${captureId}`;

export async function readUncertainUpload(captureId: string): Promise<number | null> {
  if (uncertain.has(captureId)) return uncertain.get(captureId)!;
  const value = await AsyncStorage.getItem(attemptKey(captureId));
  if (value === null) return null;
  const startedAt: unknown = JSON.parse(value);
  if (typeof startedAt !== 'number' || !Number.isFinite(startedAt)) throw new Error('Invalid upload attempt');
  return startedAt;
}

export async function rememberUncertainUpload(captureId: string, startedAt: number): Promise<void> {
  uncertain.set(captureId, startedAt);
  await AsyncStorage.setItem(attemptKey(captureId), JSON.stringify(startedAt));
  uncertain.delete(captureId);
}

export async function clearUncertainUpload(captureId: string): Promise<void> {
  await AsyncStorage.removeItem(attemptKey(captureId));
  uncertain.delete(captureId);
}

export async function readUploadReceipt(captureId: string): Promise<UploadReceipt | null> {
  const receipt = pending.get(captureId);
  if (receipt) return receipt;
  const value = await AsyncStorage.getItem(key(captureId));
  if (value === null) return null;
  const parsed: unknown = JSON.parse(value);
  if (!parsed || typeof parsed !== 'object' || !('assetId' in parsed) || !('productId' in parsed) ||
    typeof parsed.assetId !== 'string' || typeof parsed.productId !== 'string' ||
    !isScanId(parsed.assetId) || !isScanId(parsed.productId)) throw new Error('Invalid upload receipt');
  // An older receipt has no `evidence`; a malformed one is read as a plain receipt (the capture is then discarded as before).
  const evidence = 'evidence' in parsed ? evidenceReceipt(parsed.evidence) : undefined;
  return { assetId: parsed.assetId, productId: parsed.productId, ...(evidence ? { evidence } : {}) };
}

export async function rememberUpload(captureId: string, receipt: UploadReceipt): Promise<void> {
  pending.set(captureId, receipt);
  await AsyncStorage.setItem(key(captureId), JSON.stringify(receipt));
  pending.delete(captureId);
}

export async function discardSavedCapture(captureId: string, receipt?: UploadReceipt): Promise<void> {
  // A failed storage write must not delete the only recoverable local copy.
  if (receipt) await rememberUpload(captureId, receipt);
  await discardObjectCapture(captureId);
  await clearUncertainUpload(captureId);
  await AsyncStorage.removeItem(key(captureId));
  pending.delete(captureId);
}
