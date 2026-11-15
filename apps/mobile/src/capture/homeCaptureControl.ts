import { deleteAllHomeCaptures, stripHomeCaptureDetector } from './homeCapture';

/**
 * Light-weight stop/purge control of the home-capture uploader, importable from consent and settings code without
 * pulling in the api client. `homeUploader.ts` registers its handlers here.
 */
let generation = 0;
const stopHandlers = new Set<() => void>();
const purgeHandlers = new Set<(ownerKey: string) => void>();
const detectorStripHandlers = new Set<(ownerKey: string) => void>();

export function homeUploadGeneration(): number {
  return generation;
}
export function onHomeUploadsStopped(handler: () => void): () => void {
  stopHandlers.add(handler);
  return () => stopHandlers.delete(handler);
}
export function onHomeCapturesPurged(handler: (ownerKey: string) => void): () => void {
  purgeHandlers.add(handler);
  return () => purgeHandlers.delete(handler);
}

/** The uploader drops its parsed room files of an owner after a detector strip (they still hold the detected items). */
export function onHomeDetectorStripped(handler: (ownerKey: string) => void): () => void {
  detectorStripHandlers.add(handler);
  return () => detectorStripHandlers.delete(handler);
}

/** Stops every queue (sign-out, consent withdrawal); files stay until retention or purge. */
export function stopHomeUploads() {
  generation += 1;
  stopHandlers.forEach((handler) => handler());
}

/** Consent withdrawal: stop the queues and delete the owner's pending home scans (privacy review P5). */
export async function purgeHomeCaptures(ownerKey: string, beforeEpochMs?: number): Promise<void> {
  stopHomeUploads();
  await deleteAllHomeCaptures(ownerKey, beforeEpochMs);
  purgeHandlers.forEach((handler) => handler(ownerKey));
}

/**
 * M9-2 D11 / J3: strips the detector's share from the owner's pending home scans (`stripHomeCaptureDetector`) and then tells the uploader to
 * forget its cached room files, so a later pass (after a re-grant, say) cannot post detections that were stripped on disk. The queues are NOT stopped:
 * the room files stay, only their `marks` lose the detected items. A rejection (storage) leaves the caches alone and is retried by the caller.
 */
export async function stripHomeDetector(ownerKey: string, beforeEpochMs?: number): Promise<void> {
  await stripHomeCaptureDetector(ownerKey, beforeEpochMs);
  detectorStripHandlers.forEach((handler) => handler(ownerKey));
}
