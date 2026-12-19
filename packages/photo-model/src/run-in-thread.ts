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
 *    photos of at most `MAX_PHOTO_BYTES` each; a photo of more than `STORED_PHOTO_PIXELS` pixels (2048 x 2048,
 *    12.6 MB raw) is refused, and at most `HELD_PHOTO_PIXELS` decoded pixels (50 MB raw) are kept at one time
 *    (`photos.ts`; both can be set in the build's options). A hard ceiling for the whole of it can only be the
 *    container's.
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
  /** Called once, when the thread has ended (with its exit code), before the build's promise settles. For logs and tests. */
  onThreadExit?: (exitCode: number) => void;
}

/**
 * `INPUT`: the request itself is unusable (too many or too large photos, data that cannot be handed to a thread).
 * `QUEUE_FULL`: a queue would not take another build. `FAILED` carries the build's own error.
 */
export type PhotoModelBuildErrorCode = 'INPUT' | 'QUEUE_FULL' | 'TIMEOUT' | 'MEMORY' | 'ABORTED' | 'FAILED';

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
 * photos (the caller keeps its own); the GLB comes back without a copy. The promise settles only after the thread has
 * ended, whatever the outcome: when it settles, the build's memory is gone and no timer is left.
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
    let worker: Worker;
    try {
      worker = new Worker(entry, { execArgv: [...execArgv], resourceLimits: { maxOldGenerationSizeMb: maxHeapMb }, stdout: false, stderr: false });
    } catch (error) {
      // No thread was started (an option Node refuses): nothing to end, no timer set yet.
      reject(new PhotoModelBuildError('FAILED', `The build thread could not be started: ${error instanceof Error ? error.message : String(error)}`, { cause: error }));
      return;
    }
    let settled = false;
    const finish = (error: PhotoModelBuildError | null, output?: PhotoModelDraftOutput) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      limits.signal?.removeEventListener('abort', onAbort);
      const settle = () => {
        if (error) reject(error);
        else resolve(output!);
      };
      // Ending the thread is what frees its memory; a thread that already exited is not harmed by it. The caller
      // hears the outcome once the thread is gone (its 'exit' has been emitted by then).
      worker.terminate().then(settle, settle);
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
    worker.once('exit', (code) => {
      limits.onThreadExit?.(code);
      finish(new PhotoModelBuildError('FAILED', `The build thread ended without an answer (exit ${code})`));
    });
    try {
      // Each photo is copied here and the copy is handed over (transferred), not cloned by `postMessage`: cloning a
      // list of large buffers into a thread was measured to leave their memory behind after the thread ended (about
      // the size of the photo files per build, without bound; Node 24 on macOS), handing them over does not.
      const photos = input.photos.map((photo) => new Uint8Array(photo));
      worker.postMessage({ ...input, photos } satisfies PhotoModelBuildInput, photos.map((photo) => photo.buffer));
    } catch (error) {
      // The request could not be handed over (a draft holding something that is not data): the thread is ended.
      finish(new PhotoModelBuildError('INPUT', `The build's input could not be handed to its thread: ${error instanceof Error ? error.message : String(error)}`, { cause: error }));
    }
  });
}

export interface PhotoModelBuildQueue {
  /**
   * Builds after every build asked for before it has ended: one build at a time. Rejects at once with `QUEUE_FULL`
   * when `maxWaiting` builds are already waiting. `timeoutMs` is the build's own time: the wait in the queue is not
   * part of it, so a caller with a deadline of its own passes a `signal`: a build aborted while it waits is not
   * started when its turn comes, and rejects then.
   */
  build(input: PhotoModelBuildInput, signal?: AbortSignal): Promise<PhotoModelDraftOutput>;
  /** Builds waiting for their turn (the one that is running is not counted). */
  readonly waiting: number;
}

export interface PhotoModelQueueLimits extends Omit<PhotoModelThreadLimits, 'signal'> {
  /** How many builds may wait behind the running one. Default 8: with a 30 s limit each, the last waits four minutes at most. */
  maxWaiting?: number;
}

/** One build at a time, each in its own thread, all under the same limits. The queue is the object's, not the module's. */
export function photoModelBuildQueue(limits: PhotoModelQueueLimits = {}): PhotoModelBuildQueue {
  const { maxWaiting = 8, ...thread } = limits;
  let tail: Promise<unknown> = Promise.resolve();
  let running = false;
  let waiting = 0;
  return {
    get waiting() {
      return waiting;
    },
    build(input, signal) {
      const queued = running || waiting > 0;
      if (queued && waiting >= maxWaiting) return Promise.reject(new PhotoModelBuildError('QUEUE_FULL', `${waiting} builds are already waiting; this one was not taken`));
      if (queued) waiting += 1;
      else running = true;
      const run = tail.then(() => {
        if (queued) waiting -= 1;
        running = true;
        return runPhotoModelBuild(input, { ...thread, ...(signal ? { signal } : {}) });
      });
      tail = run.then(
        () => { running = waiting > 0; },
        () => { running = waiting > 0; },
      );
      return run;
    },
  };
}
