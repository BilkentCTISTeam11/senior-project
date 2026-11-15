import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';
import type { Me } from '@keyif/api-client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { consentCurrent, detectorAccountFlagged, sweepMarkerKey, type ConsentMe, type DetectorConsentType } from './detectorConsent';
import { clearDetectorModel, isScanRunning, isWithdrawalInFlight } from './detectorState';
import { stripHomeDetector } from './homeCaptureControl';
import { deleteObjectCrops } from './objectCrops';
import { stripRoomScansDetector } from './rawScans';
import { clearTakenBackMarks, withoutTakenBackMarks } from './withdrawalMarks';

/**
 * M9-3c: what the phone removes when a detector consent is withdrawn or missing (spec M9-3 §4, phone column). Everything here is
 * idempotent, never throws, and runs for flagged accounts (the sweep also for a withdrawn DETECTOR row after the flag is gone). M9-2 D11: pending
 * home scans are stripped too: `stripHomeDetector` removes the detected items from the `marks` of the room files still waiting for upload (manual
 * items stay) and the detector block of the home raw scans, by the session's own start; an active session is skipped natively and is covered by the
 * sweep that `capture.tsx` runs when the scan ends.
 */

/** Settled results: true when every job succeeded. */
const allDone = (results: PromiseSettledResult<unknown>[]) => results.every((result) => result.status === 'fulfilled');

/**
 * In-app withdrawal, before the API call (the CAPTURE pattern). OBJECT_PHOTOS_GEN removes nothing here: its views sit in the
 * OBJECT_PHOTOS sidecar and the phone has no per-kind delete (the upload stops through the `/me` cache, see `markWithdrawnInCache`).
 * OBJECT_PHOTOS removes the crop folders (MATCH, GEN and surface-lane thumbnails share the sidecar) and the model (the detector runs only
 * with OBJECT_PHOTOS too). DETECTOR also strips the detector data from the raw scans (the room scans stay).
 */
export async function purgeLocalForWithdrawal(ownerKey: string, type: DetectorConsentType): Promise<boolean> {
  if (type === 'OBJECT_PHOTOS_GEN') return true;
  const before = Date.now();
  const jobs: Promise<unknown>[] = [deleteObjectCrops(ownerKey), clearDetectorModel()];
  if (type === 'DETECTOR') jobs.push(stripRoomScansDetector(ownerKey, before), stripHomeDetector(ownerKey, before));
  return allDone(await Promise.allSettled(jobs));
}

/** Crops the native recorder wrote for a scan whose OBJECT_PHOTOS consent is not current are removed again. */
export async function purgeCropsWithoutConsent(ownerKey: string): Promise<void> {
  // A withdrawal in flight leaves a provisional mark in the cache: if it fails nothing may have been deleted.
  if (useSession.getState().principal?.id !== ownerKey || isScanRunning() || isWithdrawalInFlight()) return;
  const me = queryClient.getQueryData<Me>(['me']);
  if (!detectorAccountFlagged(me) || consentCurrent(me, 'OBJECT_PHOTOS')) return;
  await deleteObjectCrops(ownerKey).catch(() => {});
}
/**
 * The sidecar is committed behind the encoder queues, after the scan result, so there is no attempt at 0 s (it could delete under the
 * encoders): retried at 5, 20 and 60 s (also after a failed scan). `DetectorConsentSweep` repeats it when the app returns to the foreground.
 */
export const CROP_PURGE_DELAYS_MS = [5_000, 20_000, 60_000] as const;
export function schedulePurgeCropsWithoutConsent(ownerKey: string): void {
  for (const delay of CROP_PURGE_DELAYS_MS) {
    {
      const timer = setTimeout(() => void purgeCropsWithoutConsent(ownerKey), delay) as unknown as { unref?: () => void };
      timer.unref?.(); // never keeps a test process alive
    }
  }
}

const SWEEP_MARGIN_MS = 5 * 60 * 1000; // the CAPTURE purge's skew margin (server time vs the phone's clock)
const markerKey = sweepMarkerKey;

/**
 * The raw-scan cutoff of one withdrawal: scans made before it carry detector data. `withdrawnAt` is a server time and scan ids carry the
 * phone's clock, so a 5-minute margin is added; a later re-grant caps it, so a scan made under the new consent is never removed.
 */
export function withdrawalCutoff(me: ConsentMe | undefined, withdrawnAt: number): number {
  const regrants = (me?.consents ?? []).filter((c) => c.type === 'DETECTOR' && !c.withdrawnAt && Date.parse(c.grantedAt) > withdrawnAt).map((c) => Date.parse(c.grantedAt));
  return Math.min(withdrawnAt + SWEEP_MARGIN_MS, ...regrants);
}

const swept = new Map<string, string>();
useSession.subscribe((state, previous) => {
  if (state.principal?.id !== previous.principal?.id) { swept.clear(); clearTakenBackMarks(); }
});

/**
 * The same removals, driven by `/me` (a withdrawal made on another phone or the web, or a failed local purge): at every signed-in
 * launch and `/me` change. No current DETECTOR or OBJECT_PHOTOS (the detector needs both) clears the model; no current OBJECT_PHOTOS clears
 * the crop folders. Each DETECTOR
 * withdrawal also strips the detector data from the raw scans made before it, exactly once per owner and withdrawal (a persisted marker), whatever the
 * current state is (the person may have granted again on another device first). Never for a person who has not withdrawn: old test
 * scans stay. Skipped while a scan runs.
 */
export async function sweepDetectorData(captured: Me | undefined, ownerKey: string): Promise<void> {
  if (isScanRunning() || isWithdrawalInFlight()) return;
  // `captured` can be a `/me` from a render made while a withdrawal's provisional mark was in the cache, run after that withdrawal failed.
  const me = captured && withoutTakenBackMarks(captured);
  // A person who withdrew and then lost the flag still gets the purge T5 promised; people who never held a DETECTOR row are not touched.
  if (!detectorAccountFlagged(me) && !(me?.consents ?? []).some((c) => c.type === 'DETECTOR')) return;
  const detectorOk = consentCurrent(me, 'DETECTOR');
  const photosOk = consentCurrent(me, 'OBJECT_PHOTOS');
  const withdrawals = (me?.consents ?? []).filter((c) => c.type === 'DETECTOR' && c.withdrawnAt).map((c) => Date.parse(c.withdrawnAt!)).filter(Number.isFinite);
  const withdrawnAt = withdrawals.length ? Math.max(...withdrawals) : undefined;
  const marker = Number(await AsyncStorage.getItem(markerKey(ownerKey)).catch(() => null)) || 0;
  const scansDue = withdrawnAt !== undefined && withdrawnAt > marker;
  if (detectorOk && photosOk && !scansDue) {
    swept.delete(ownerKey); // everything granted: a later withdrawal of the same shape must run again
    return;
  }
  const key = `${detectorOk ? 'd' : '-'}${photosOk ? 'p' : '-'}:${scansDue ? withdrawnAt : ''}`;
  if (swept.get(ownerKey) === key) return;
  const jobs: Promise<unknown>[] = [];
  // `photosOk` implies `detectorOk` (the chain): one missing link means the detector does not run, so no model is kept.
  if (!photosOk) jobs.push(clearDetectorModel(), deleteObjectCrops(ownerKey));
  if (scansDue) {
    const cutoff = withdrawalCutoff(me, withdrawnAt);
    jobs.push(stripRoomScansDetector(ownerKey, cutoff), stripHomeDetector(ownerKey, cutoff));
  }
  const results = await Promise.allSettled(jobs);
  if (useSession.getState().principal?.id !== ownerKey) return;
  // A failed job is retried at the next `/me` change or launch.
  if (allDone(results)) {
    swept.set(ownerKey, key);
    if (scansDue) await AsyncStorage.setItem(markerKey(ownerKey), String(withdrawnAt)).catch(() => {});
  }
}

/**
 * For screens that list or share raw scans: runs the sweep and reports true once it has settled for this `/me` (a failed attempt settles
 * too, like the CAPTURE purge, and is retried by the next sweep), so nothing is listed or shared before the detector data is stripped.
 */
export function useDetectorSweepSettled(me: Me | undefined): boolean {
  const ownerKey = useSession((state) => state.principal?.id);
  const [settledFor, setSettledFor] = useState<Me | null>(null);
  useEffect(() => {
    if (!me || !ownerKey) return;
    let live = true;
    void sweepDetectorData(me, ownerKey).catch(() => {}).then(() => { if (live) setSettledFor(me); });
    return () => { live = false; };
  }, [me, ownerKey]);
  return !!me && settledFor === me;
}
