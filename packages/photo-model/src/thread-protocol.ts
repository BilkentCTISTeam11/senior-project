/** What crosses the thread boundary of one build (`run-in-thread.ts` ↔ `thread.ts`): plain data only. */
import type { BlueprintSize } from '@keyif/scene-engine/blueprint';
import type { PhotoModelBuildOptions, PhotoModelDraftOutput } from './build.js';

export interface PhotoModelBuildInput {
  /** The model's draft, as parsed JSON. */
  draft: unknown;
  /** The declared size in metres. */
  size: BlueprintSize;
  /** The product's photos as files, in the order the draft numbers them. The thread is given copies. */
  photos: readonly Uint8Array[];
  options: PhotoModelBuildOptions;
}

export type ThreadReply = { ok: true; output: PhotoModelDraftOutput } | { ok: false; message: string };
