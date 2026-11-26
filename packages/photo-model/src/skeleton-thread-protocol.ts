import type { CaptureManifest } from './fit/capture.js';
import type { SkeletonResult } from './fit/skeleton.js';

/** What the skeleton thread is given: the manifest and its files as [name, bytes] (the bytes are handed over). */
export interface SkeletonThreadInput {
  manifest: CaptureManifest;
  files: [string, Uint8Array][];
}

export type SkeletonThreadReply =
  | { ok: true; result: SkeletonResult }
  | { ok: false; code: 'DEPTH_INVALID' | 'DEPTH_TOO_LARGE' | 'FAILED'; message: string };
