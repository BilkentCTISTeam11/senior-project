import AsyncStorage from '@react-native-async-storage/async-storage';
import { sweepMarkerKey } from '../capture/detectorConsent';
import { clearDetectorModel } from '../capture/detectorState';
import { purgeHomeCaptures } from '../capture/homeCaptureControl';
import { deleteObjectCrops } from '../capture/objectCrops';
import { deleteRoomScans } from '../capture/rawScans';
import { clearResumeIntents } from '../capture/resumeIntents';
import { deleteProductDepthRecordings } from '../objectCapture/depthCapture';
import { onSessionExpired, useSession } from '../auth/session';

/**
 * M9-3D: the phone's own copies of an account's data (raw scans, home scans waiting for their upload, product capture
 * recordings, object-crop sidecars, the detector model) must go when the account is deleted, even if the app is killed between
 * the server accepting the request and the wipe. The owner is written down BEFORE the request. A mark is cleared when the server
 * definitely refused (wrong password, unsupported) or when the account turns out to be alive (a later session for that owner
 * started). It is acted on only when the session ends with the server's explicit ACCOUNT_DELETED answer (on refresh); any other
 * expiry, and any network failure, keeps the marker and the data (a live account must never lose scans because a request did
 * not arrive).
 */
const KEY = 'pendingWipe';

async function read(): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}
const write = (owners: string[]) => (owners.length ? AsyncStorage.setItem(KEY, JSON.stringify(owners)) : AsyncStorage.removeItem(KEY));

export async function markPendingWipe(ownerKey: string): Promise<void> {
  const owners = await read();
  if (!owners.includes(ownerKey)) await write([...owners, ownerKey]).catch(() => {});
}
export async function clearPendingWipe(ownerKey: string): Promise<void> {
  await write((await read()).filter((o) => o !== ownerKey)).catch(() => {});
}

/** Everything this phone keeps for one account. Best effort: one failing part never stops the others. */
export async function wipeLocalData(ownerKey: string): Promise<void> {
  // First, because it also stops the upload queue: nothing may be sent for an account that is gone (z8tj1ht2tn).
  await purgeHomeCaptures(ownerKey).catch(() => {});
  await clearResumeIntents(ownerKey).catch(() => {});
  await deleteRoomScans(ownerKey).catch(() => {});
  await deleteProductDepthRecordings(ownerKey);
  await deleteObjectCrops(ownerKey).catch(() => {});
  await clearDetectorModel();
  await AsyncStorage.removeItem(sweepMarkerKey(ownerKey)).catch(() => {});
}

let running: Promise<void> | null = null;
/** Wipes every marked owner and clears the marks. Safe to call repeatedly. */
export function runPendingWipes(): Promise<void> {
  running ??= (async () => {
    for (const owner of await read()) {
      await wipeLocalData(owner);
      await clearPendingWipe(owner);
    }
  })().finally(() => { running = null; });
  return running;
}

onSessionExpired((reason) => { if (reason === 'deleted') void runPendingWipes().catch(() => {}); });
// A session that starts for a marked owner means the account still exists: the request never went through.
useSession.subscribe((state, previous) => {
  const id = state.principal?.id;
  if (id && id !== previous.principal?.id) void clearPendingWipe(id);
});
