import type { CaptureManifest } from './fit/capture.js';
import type { Fusion, FusionFrameSummary } from './fit/fusion.js';
import type { SkeletonResult } from './fit/skeleton.js';

/** What the skeleton thread is given: the manifest and its files as [name, bytes] (the bytes are handed over). */
export interface SkeletonThreadInput {
  manifest: CaptureManifest;
  files: [string, Uint8Array][];
  /** Also build the model (GLB) of a done, matching fit, for the preview. */
  withGlb?: boolean;
}

export type SkeletonThreadReply =
  | { ok: true; result: SkeletonResult; glb: Uint8Array | null; fusionFrames?: FusionFrameSummary[]; fusionFront?: Fusion['front'] }
  | { ok: false; code: 'DEPTH_INVALID' | 'DEPTH_TOO_LARGE' | 'FAILED'; message: string };
