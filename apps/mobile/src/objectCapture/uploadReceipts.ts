import AsyncStorage from '@react-native-async-storage/async-storage';
import { isScanId } from './model';
import { discardObjectCapture } from './objectCapture';

/**
 * OC-06 06c-2: frames that still wait to be sent for an accepted model (the state machine's EVIDENCE_PENDING). `userId`,
 * `consentVersion` and `grantedAt` name the grant the frames were selected under; they are sent only while exactly that
 * grant is still the user's current one. The text's hash and locale travel with the grant, not with the frames.
 */
/**
 * `SENT` (06c-3 with 06f): the set is stored on the server and the frames are kept only while the status screen may still
 * add a close-up to them; the next outbox run deletes them once that screen lets go (`evidenceUpload.ts`).
 */
export type EvidenceReceipt = { state: 'PENDING' | 'SENT'; attempts: number; firstAt: number; userId: string; consentVersion: number; grantedAt: string };
export type UploadReceipt = { assetId: string; productId: string; evidence?: EvidenceReceipt };
function evidenceReceipt(value: unknown): EvidenceReceipt | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { state, attempts, firstAt, userId, consentVersion, grantedAt } = value as Record<string, unknown>;
  return (state === 'PENDING' || state === 'SENT') && typeof attempts === 'number' && Number.isFinite(attempts) &&
    typeof firstAt === 'number' && Number.isFinite(firstAt) && typeof userId === 'string' && !!userId &&
    typeof consentVersion === 'number' && Number.isFinite(consentVersion) && typeof grantedAt === 'string' && !!grantedAt
    ? { state, attempts, firstAt, userId, consentVersion, grantedAt } : undefined;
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
  // The outbox and the scan screen can both come to delete an accepted capture: one of them finds it already gone.
  try { await discardObjectCapture(captureId); }
  catch (error) { if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'NOT_FOUND') throw error; }
  await clearUncertainUpload(captureId);
  await AsyncStorage.removeItem(key(captureId));
  pending.delete(captureId);
}

/**
 * Removes the receipt and uncertain-upload keys of captures that are no longer on the phone (pruned by age, or deleted
 * while a key could not be removed). `captureIds` is the full native listing.
 */
export async function sweepUploadKeys(captureIds: string[]): Promise<void> {
  const listed = new Set(captureIds.map((id) => id.toLowerCase()));
  const prefixes = [key(''), attemptKey('')];
  const stale = (await AsyncStorage.getAllKeys()).filter((name) => {
    const prefix = prefixes.find((candidate) => name.startsWith(candidate));
    if (prefix === undefined) return false;
    const id = name.slice(prefix.length);
    return !listed.has(id.toLowerCase()) && !pending.has(id) && !uncertain.has(id);
  });
  if (stale.length) await AsyncStorage.multiRemove(stale);
}
