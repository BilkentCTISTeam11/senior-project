import { requireOptionalNativeModule } from 'expo';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import type { Me } from '@keyif/api-client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { purgeCaptureSummaries } from './summaryStorage';
import { purgeHomeCaptures } from './homeCaptureControl';
import { deleteProductDepthRecordings } from '../objectCapture/depthCapture';
import './objectCrops';
import { serialized } from './serial';
import { useCaptureStore } from './store';

export interface RawScanRecord {
  id: string;
  createdAt: string;
  bytes: number;
}
export interface RawScanEntry extends RawScanRecord {
  /** Unavailable if the protected JSON cannot be read or has no recognized version. */
  version: 1 | 2 | null;
  summary?: { walls: number; openings: number; objects: number; marks?: number };
}
interface RawScansModule {
  stripRoomScanColors?: (ownerKey: string, id: string) => Promise<void>;
  listRoomScans?: (ownerKey: string) => Promise<RawScanEntry[]>;
  roomScanFileURL?: (ownerKey: string, id: string) => Promise<string>;
  deleteRoomScan?: (ownerKey: string, id: string) => Promise<void>;
  deleteRoomScans?: (ownerKey: string, beforeEpochMs: number | null) => Promise<void>;
  /** M9-3c: removes only the detector block and surface-lane rows of one scan (needs a build that has it). */
  stripRoomScanDetector?: (ownerKey: string, id: string) => Promise<void>;
}
function native() {
  return Platform.OS === 'ios'
    ? requireOptionalNativeModule<RawScansModule>('KeyifCapabilities')
    : null;
}
/** Native strips and deletes of one owner's raw scans never overlap (the consent purge, the sweep and the CAPTURE purge can coincide). */
const scanFiles = (ownerKey: string) => `scans:${ownerKey}`;
export const stripRoomScanColors = (ownerKey: string, id: string): Promise<void> =>
  serialized(scanFiles(ownerKey), () => stripColors(ownerKey, id));
async function stripColors(ownerKey: string, id: string): Promise<void> {
  const module = native();
  if (Platform.OS === 'ios' && !module?.stripRoomScanColors) throw new Error('UNSUPPORTED');
  await module?.stripRoomScanColors?.(ownerKey, id);
  await queryClient.invalidateQueries({ queryKey: ['rawScans', ownerKey] });
}
export function listRoomScans(ownerKey: string): Promise<RawScanEntry[]> {
  return native()?.listRoomScans?.(ownerKey) ?? Promise.resolve([]);
}
export function roomScanFileURL(ownerKey: string, id: string): Promise<string> {
  return (
    native()?.roomScanFileURL?.(ownerKey, id) ??
    Promise.reject(Object.assign(new Error('UNSUPPORTED'), { code: 'UNSUPPORTED' }))
  );
}
async function afterDelete(ownerKey: string, removed: (id: string) => boolean) {
  if (useSession.getState().principal?.id === ownerKey) {
    const id = useCaptureStore.getState().rawScanId;
    if (id && removed(id)) useCaptureStore.setState({ rawScanId: null });
  }
  await queryClient.invalidateQueries({ queryKey: ['rawScans', ownerKey] });
}
export const deleteRoomScan = (ownerKey: string, id: string): Promise<void> =>
  serialized(scanFiles(ownerKey), () => deleteOneScan(ownerKey, id));
async function deleteOneScan(ownerKey: string, id: string): Promise<void> {
  try {
    await native()?.deleteRoomScan?.(ownerKey, id);
  } finally {
    await afterDelete(ownerKey, (current) => current === id);
  }
}
export const deleteRoomScans = (ownerKey: string, beforeEpochMs?: number): Promise<void> =>
  serialized(scanFiles(ownerKey), () => deleteScansBefore(ownerKey, beforeEpochMs));
async function deleteScansBefore(ownerKey: string, beforeEpochMs?: number): Promise<void> {
  try {
    await native()?.deleteRoomScans?.(ownerKey, beforeEpochMs ?? null);
  } finally {
    try {
      await purgeCaptureSummaries(ownerKey, beforeEpochMs);
    } finally {
      await afterDelete(
        ownerKey,
        (id) => beforeEpochMs === undefined || Number(id.split('-')[0]) < beforeEpochMs,
      );
    }
  }
}

/**
 * The scan carries detector data (the `detector` block with camera poses, or the surface-lane rows). A body that cannot be parsed
 * counts as yes (unusable, and it may hold anything); a read that fails (locked device, transient error) throws, so the caller retries
 * instead of deleting a scan that may hold no detector data.
 */
async function carriesDetectorData(ownerKey: string, id: string): Promise<boolean> {
  const response = await fetch(await roomScanFileURL(ownerKey, id));
  let json: unknown;
  try {
    json = await response.json();
  } catch {
    return true;
  }
  return typeof json !== 'object' || json === null || 'detector' in json || 'surfaceSuggestions' in json;
}
/**
 * M9-3c: removes what the on-device detector contributed (the detector block with camera poses and the surface-lane rows) from the
 * owner's raw scans made before `beforeEpochMs`; the room scan, its geometry, marks and boxes stay (Q4). A build with the native
 * `stripRoomScanDetector` strips the file. A build without it (JS cannot write the protected file) deletes only the scans that carry
 * detector data, and keeps the others. Rejects when any scan could not be handled (callers retry). Scan ids start with their epoch ms.
 */
export const stripRoomScansDetector = (ownerKey: string, beforeEpochMs: number): Promise<void> =>
  serialized(scanFiles(ownerKey), () => stripScansDetector(ownerKey, beforeEpochMs));
async function stripScansDetector(ownerKey: string, beforeEpochMs: number): Promise<void> {
  const module = native();
  const failures: unknown[] = [];
  const deleted = new Set<string>();
  try {
    for (const entry of await listRoomScans(ownerKey)) {
      if (!(Number(entry.id.split('-')[0]) < beforeEpochMs)) continue;
      try {
        if (module?.stripRoomScanDetector) await module.stripRoomScanDetector(ownerKey, entry.id);
        else if (await carriesDetectorData(ownerKey, entry.id)) {
          await module?.deleteRoomScan?.(ownerKey, entry.id);
          deleted.add(entry.id);
        }
      } catch (error) {
        failures.push(error);
      }
    }
  } finally {
    // Like `deleteRoomScan`: a pending review that points at a deleted scan forgets it.
    await afterDelete(ownerKey, (id) => deleted.has(id));
  }
  if (failures.length) throw failures[0];
}

// A Settings remount is still the same login session. Logout/account switches reset this
// marker without deleting any files; token refreshes do not reset it.
const purgedOwners = new Set<string>();
const purgeJobs = new Map<string, Promise<void>>();
let purgeSession = 0;
useSession.subscribe((state, previous) => {
  if (state.principal?.id !== previous.principal?.id || state.status !== previous.status) {
    purgedOwners.clear();
    purgeJobs.clear();
    purgeSession += 1;
  }
});
export function usePurgeWithdrawnRoomScans(consents: Me['consents'] | undefined) {
  const ownerKey = useSession((state) => state.principal?.id);
  const active = consents?.some(
    (consent) => consent.type === 'CAPTURE' && consent.withdrawnAt === null,
  );
  const cutoff =
    Math.max(
      ...(consents ?? [])
        .filter((consent) => consent.type === 'CAPTURE' && consent.withdrawnAt !== null)
        .map((consent) => Date.parse(consent.withdrawnAt!))
        .filter(Number.isFinite),
    ) -
    5 * 60 * 1000;
  const key =
    ownerKey && !active && Number.isFinite(cutoff) ? `${purgeSession}:${ownerKey}:${cutoff}` : null;
  const [settledKey, setSettledKey] = useState<string | null>(null);
  useEffect(() => {
    if (!key || !ownerKey || purgedOwners.has(ownerKey)) return;
    let disposed = false;
    const session = purgeSession;
    let job = purgeJobs.get(key);
    if (!job) {
      // Keep a skew margin so a new scan made around withdrawal is not accidentally removed.
      // P3-2c: the withdrawal purge also removes pending home scans (privacy review P5).
      // OC-12 P2.5 review I3: and every product capture recording of this owner.
      job = Promise.allSettled([deleteRoomScans(ownerKey, cutoff), purgeHomeCaptures(ownerKey, cutoff), deleteProductDepthRecordings(ownerKey)]).then((results) => {
        const failed = results.find((result) => result.status === 'rejected');
        if (failed) throw failed.reason;
      }).then(() => {
        if (session === purgeSession && useSession.getState().principal?.id === ownerKey) {
          purgedOwners.add(ownerKey);
        }
      });
      purgeJobs.set(key, job);
      const removeJob = () => {
        if (purgeJobs.get(key) === job) purgeJobs.delete(key);
      };
      void job.then(removeJob, removeJob);
    }
    const settle = () => {
      if (!disposed) setSettledKey(key);
    };
    void job.then(settle, settle);
    return () => {
      disposed = true;
    };
  }, [key, ownerKey, cutoff]);
  // A failed attempt settles this mount but is not remembered as a successful session purge.
  return !key || (!!ownerKey && purgedOwners.has(ownerKey)) || settledKey === key;
}
