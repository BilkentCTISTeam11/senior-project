/**
 * OC-10a part 1b — one build in one `worker_threads` thread, for a process that must not build on its event loop (the
 * API: a build is seconds of JavaScript loops over pixels, in a container that serves every request).
 *
 * A thread is started per build and ended with it. That costs a start (measured by `scripts/measure.ts`) and buys
 * three things: the build's memory goes back when it ends, a build over its time limit is simply ended, and nothing
 * of one product's photos is left where the next build runs.
 *
 * What the limits cover, exactly:
 *  - `timeoutMs`: the thread is terminated; the caller gets `PhotoModelBuildError` with code `TIMEOUT`.
 *  - `maxHeapMb`: V8's heap of the thread (`resourceLimits`). It does NOT cover pixel buffers: decoded photos and
 *    what libvips allocates live outside V8's heap. Those are bounded by the input instead: at most `MAX_PHOTOS`
 *    photos of at most `MAX_PHOTO_BYTES` each, each decoded once and at most `MAX_PHOTO_PIXELS` pixels
 *    (`photos.ts`). A hard ceiling for the whole of it can only be the container's.
 */
import 'sharp';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { PhotoModelDraftOutput } from './build.js';
import type { PhotoModelBuildInput, ThreadReply } from './thread-protocol.js';

export type { PhotoModelBuildInput } from './thread-protocol.js';

/** A build takes at most this many photos (the photo set's own limit, OC-10a D2). */
export const MAX_PHOTOS = 12;
/** One photo file is at most this large (a stored photo is under 2 MB; this leaves room for a PNG in tooling). */
export const MAX_PHOTO_BYTES = 16 * 1024 * 1024;

export interface PhotoModelThreadLimits {
  /** The build is ended after this long. Default 30 s (OC-10a D1). */
  timeoutMs?: number;
  /** V8 heap of the thread in MB. Default 256. See the header for what it does not cover. */
  maxHeapMb?: number;
  signal?: AbortSignal;
  /** The thread's entry file. Default: `thread` beside this file, as built (`dist/thread.js` or `.cjs`). */
  entry?: string;
  /** Node options of the thread. Default: none, or the TypeScript loader when the entry is a `.ts` file (tests). */
  execArgv?: readonly string[];
}

export type PhotoModelBuildErrorCode = 'INPUT' | 'TIMEOUT' | 'MEMORY' | 'ABORTED' | 'FAILED';

/** The build did not finish. `FAILED` carries the build's own error; a draft that cannot be built is not an error. */
export class PhotoModelBuildError extends Error {
  readonly code: PhotoModelBuildErrorCode;
  constructor(code: PhotoModelBuildErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PhotoModelBuildError';
    this.code = code;
  }
}

function defaultEntry(): string {
  const here = fileURLToPath(import.meta.url);
  return join(dirname(here), `thread${extname(here)}`);
}

/**
 * Runs one build in a thread of its own and returns what `buildPhotoModelGlb` returns. The thread gets copies of the
 * photos (the caller keeps its own); the GLB comes back without a copy.
 */
export function runPhotoModelBuild(input: PhotoModelBuildInput, limits: PhotoModelThreadLimits = {}): Promise<PhotoModelDraftOutput> {
  const timeoutMs = limits.timeoutMs ?? 30_000;
  const maxHeapMb = limits.maxHeapMb ?? 256;
  if (input.photos.length > MAX_PHOTOS) return Promise.reject(new PhotoModelBuildError('INPUT', `A build takes at most ${MAX_PHOTOS} photos`));
  if (input.photos.some((photo) => !(photo instanceof Uint8Array) || photo.byteLength > MAX_PHOTO_BYTES)) {
    return Promise.reject(new PhotoModelBuildError('INPUT', `A photo must be bytes of at most ${MAX_PHOTO_BYTES / (1024 * 1024)} MiB`));
  }
  if (limits.signal?.aborted) return Promise.reject(new PhotoModelBuildError('ABORTED', 'The build was aborted', { cause: limits.signal.reason }));
  const entry = limits.entry ?? defaultEntry();
  const execArgv = limits.execArgv ?? (entry.endsWith('.ts') ? ['--import', 'tsx'] : []);
  return new Promise<PhotoModelDraftOutput>((resolve, reject) => {
    const worker = new Worker(entry, { execArgv: [...execArgv], resourceLimits: { maxOldGenerationSizeMb: maxHeapMb }, stdout: false, stderr: false });
    let settled = false;
    const finish = (error: PhotoModelBuildError | null, output?: PhotoModelDraftOutput) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      limits.signal?.removeEventListener('abort', onAbort);
      // Ending the thread is what frees its memory; a thread that already exited is not harmed by it.
      void worker.terminate();
      if (error) reject(error);
      else resolve(output!);
    };
    const onAbort = () => finish(new PhotoModelBuildError('ABORTED', 'The build was aborted', { cause: limits.signal?.reason }));
    const timer = setTimeout(() => finish(new PhotoModelBuildError('TIMEOUT', `The build did not finish within ${timeoutMs} ms`)), timeoutMs);
    limits.signal?.addEventListener('abort', onAbort, { once: true });
    worker.once('message', (reply: ThreadReply) => {
      if (reply.ok) finish(null, reply.output);
      else finish(new PhotoModelBuildError('FAILED', reply.message));
    });
    worker.once('error', (error: Error & { code?: string }) => {
      finish(new PhotoModelBuildError(error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'MEMORY' : 'FAILED', error.message, { cause: error }));
    });
    worker.once('exit', (code) => finish(new PhotoModelBuildError('FAILED', `The build thread ended without an answer (exit ${code})`)));
    // Each photo is copied here and the copy is handed over (transferred), not cloned by `postMessage`: cloning a list
    // of large buffers into a thread was measured to leave their memory behind after the thread ended (about the
    // size of the photo files per build, without bound; Node 24 on macOS), handing them over does not.
    const photos = input.photos.map((photo) => new Uint8Array(photo));
    worker.postMessage({ ...input, photos } satisfies PhotoModelBuildInput, photos.map((photo) => photo.buffer));
  });
}

export interface PhotoModelBuildQueue {
  /** Builds after every build asked for before it has ended: one build at a time. */
  build(input: PhotoModelBuildInput, signal?: AbortSignal): Promise<PhotoModelDraftOutput>;
}

/** One build at a time, each in its own thread, all under the same limits. The queue is the object's, not the module's. */
export function photoModelBuildQueue(limits: Omit<PhotoModelThreadLimits, 'signal'> = {}): PhotoModelBuildQueue {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    build(input, signal) {
      const run = tail.then(() => runPhotoModelBuild(input, { ...limits, ...(signal ? { signal } : {}) }));
      tail = run.catch(() => {});
      return run;
    },
  };
}
