import { deleteAllHomeCaptures } from './homeCapture';

/**
 * Light-weight stop/purge control of the home-capture uploader, importable from consent and settings code without
 * pulling in the api client. `homeUploader.ts` registers its handlers here.
 */
let generation = 0;
const stopHandlers = new Set<() => void>();
const purgeHandlers = new Set<(ownerKey: string) => void>();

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
