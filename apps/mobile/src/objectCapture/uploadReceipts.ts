import AsyncStorage from '@react-native-async-storage/async-storage';
import { isScanId } from './model';
import { discardObjectCapture } from './objectCapture';

export type UploadReceipt = { assetId: string; productId: string };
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
  return { assetId: parsed.assetId, productId: parsed.productId };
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
