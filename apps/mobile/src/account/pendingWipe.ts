import AsyncStorage from '@react-native-async-storage/async-storage';
import { sweepMarkerKey } from '../capture/detectorConsent';
import { clearDetectorModel } from '../capture/detectorState';
import { purgeHomeCaptures } from '../capture/homeCaptureControl';
import { deleteObjectCrops } from '../capture/objectCrops';
import { deleteRoomScans } from '../capture/rawScans';
import { clearResumeIntents } from '../capture/resumeIntents';
import { deleteProductDepthRecordings } from '../objectCapture/depthCapture';
import { onSessionExpired } from '../auth/session';

/**
 * M9-3D: the phone's own copies of an account's data (raw scans, home scans waiting for their upload, product capture recordings,
 * object-crop sidecars, the detector model) must go when the account is deleted. Only the server's word starts that: its answer to
 * the deletion request, or ACCOUNT_DELETED when that account's session is refreshed (the answer never arrived, the app was killed,
 * or the account was deleted on the web or another phone). It covers the one account the server named; a network failure and any
 * other end of a session delete nothing, because a live account must never lose scans that wait for their upload.
 *
 * The account is written down first and taken off the list only when every part succeeded, so a wipe that was cut short or failed
 * (a locked device) is tried again at the next start of the app.
 */
const KEY = 'confirmedWipe';
/** Older versions: accounts that had only tried to delete themselves. Never act on it. */
const OLD_KEY = 'pendingWipe';

/** Rejects when the storage cannot be read: an unread list must not be written over. */
async function read(): Promise<string[]> {
  const raw = await AsyncStorage.getItem(KEY);
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}
const write = (owners: string[]) =>
  (owners.length ? AsyncStorage.setItem(KEY, JSON.stringify(owners)) : AsyncStorage.removeItem(KEY)).catch(() => {});

/** Everything this phone keeps for one account. One failing part never stops the others; false when one failed. */
async function wipeLocalData(ownerKey: string): Promise<boolean> {
  let complete = true;
  const part = (work: Promise<unknown>) => work.catch(() => { complete = false; });
  // The home scans first, because that also stops the upload queue: nothing may be sent for an account that is gone.
  await part(purgeHomeCaptures(ownerKey));
  await part(clearResumeIntents(ownerKey));
  await part(deleteRoomScans(ownerKey));
  await deleteProductDepthRecordings(ownerKey); // never rejects; false also means a build without them
  await part(deleteObjectCrops(ownerKey));
  await clearDetectorModel();
  await part(AsyncStorage.removeItem(sweepMarkerKey(ownerKey)));
  return complete;
}

let last: Promise<void> = Promise.resolve();
/** One after the other, so two of them never lose each other's entry in the list. */
function next(work: () => Promise<void>): Promise<void> {
  last = last.then(work).catch(() => {});
  return last;
}

/** The server said this account is deleted. Never rejects. */
export function wipeDeletedAccount(ownerKey: string): Promise<void> {
  return next(async () => {
    const owners = await read().catch(() => null);
    if (owners && !owners.includes(ownerKey)) await write([...owners, ownerKey]);
    if (await wipeLocalData(ownerKey) && owners) await write(owners.filter((o) => o !== ownerKey));
  });
}

/** At the start of the app: wipes that did not finish. Never rejects. */
export function finishWipes(): Promise<void> {
  return next(async () => {
    await AsyncStorage.removeItem(OLD_KEY).catch(() => {});
    const left: string[] = [];
    for (const owner of await read()) if (!(await wipeLocalData(owner))) left.push(owner);
    await write(left);
  });
}

onSessionExpired((reason, ownerKey) => { if (reason === 'deleted' && ownerKey) void wipeDeletedAccount(ownerKey); });
