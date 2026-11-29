/**
 * OC-12 S7a review finding 1: one measured-skeleton run in one `worker_threads` thread, so the API's event loop never runs
 * the back-projection and the fit (seconds of JavaScript over up to 1.97 M depth pixels). As `run-in-thread.ts` does for
 * the photo build: a thread per run, ended with it, so its memory goes back and a run over its time limit is just ended.
 *
 * `skeletonRunner` admits one run at a time and refuses the next with `BUSY` (no queue: the phone asks again later).
 */
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { CaptureManifest } from './fit/capture.js';
import type { SkeletonResult } from './fit/skeleton.js';
import type { SkeletonThreadInput, SkeletonThreadReply } from './skeleton-thread-protocol.js';
import type { Fusion, FusionFrameSummary } from './fit/fusion.js';

export type SkeletonRunErrorCode = 'DEPTH_INVALID' | 'DEPTH_TOO_LARGE' | 'BUSY' | 'TIMEOUT' | 'MEMORY' | 'FAILED';

export class SkeletonRunError extends Error {
  constructor(readonly code: SkeletonRunErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'SkeletonRunError';
  }
}

export interface SkeletonThreadLimits {
  /** The run is ended after this long. Default 20 s. */
  timeoutMs?: number;
  /** V8 heap of the thread in MB. Default 512 (40 frames at the pixel cap stay far below it). */
  maxHeapMb?: number;
  /** The thread's entry file. Default: `skeleton-thread` beside this file, as built. */
  entry?: string;
  /** Node options of the thread. Default: none, or the TypeScript loader when the entry is a `.ts` file (tests). */
  execArgv?: readonly string[];
}

function defaultEntry(): string {
  const here = fileURLToPath(import.meta.url);
  return join(dirname(here), `skeleton-thread${extname(here)}`);
}

/** One run in a thread of its own. The files are copied and the copies handed over; the promise settles after the thread ended. */
/** A run's answer: the vendor's result and, when asked for and the fit is done and matches, the model as GLB bytes. */
export interface SkeletonRunOutput { result: SkeletonResult; glb: Uint8Array | null; fusionFrames?: FusionFrameSummary[]; /** §22.8 P2.2: the fused front's source. */ fusionFront?: Fusion['front'] }

export function runSkeletonInThread(manifest: CaptureManifest, files: ReadonlyMap<string, Uint8Array>, limits: SkeletonThreadLimits = {}, withGlb = false): Promise<SkeletonRunOutput> {
  const timeoutMs = limits.timeoutMs ?? 20_000;
  const entry = limits.entry ?? defaultEntry();
  const execArgv = limits.execArgv ?? (entry.endsWith('.ts') ? ['--import', 'tsx'] : []);
  return new Promise<SkeletonRunOutput>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(entry, { execArgv: [...execArgv], resourceLimits: { maxOldGenerationSizeMb: limits.maxHeapMb ?? 512 }, stdout: false, stderr: false });
    } catch (error) {
      reject(new SkeletonRunError('FAILED', `The skeleton thread could not be started: ${error instanceof Error ? error.message : String(error)}`, { cause: error }));
      return;
    }
    let settled = false;
    const finish = (error: SkeletonRunError | null, result?: SkeletonRunOutput) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const settle = () => (error ? reject(error) : resolve(result!));
      worker.terminate().then(settle, settle);
    };
    const timer = setTimeout(() => finish(new SkeletonRunError('TIMEOUT', `The skeleton run did not finish within ${timeoutMs} ms`)), timeoutMs);
    worker.once('message', (reply: SkeletonThreadReply) => {
      if (reply.ok) finish(null, { result: reply.result, glb: reply.glb, ...(reply.fusionFrames ? { fusionFrames: reply.fusionFrames } : {}), ...(reply.fusionFront ? { fusionFront: reply.fusionFront } : {}) });
      else finish(new SkeletonRunError(reply.code, reply.message));
    });
    worker.once('error', (error: Error & { code?: string }) => {
      finish(new SkeletonRunError(error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'MEMORY' : 'FAILED', error.message, { cause: error }));
    });
    worker.once('exit', (code) => finish(new SkeletonRunError('FAILED', `The skeleton thread ended without an answer (exit ${code})`)));
    try {
      const copies: [string, Uint8Array][] = [...files].map(([name, bytes]) => [name, new Uint8Array(bytes)]);
      worker.postMessage({ manifest, files: copies, withGlb } satisfies SkeletonThreadInput, copies.map(([, bytes]) => bytes.buffer as ArrayBuffer));
    } catch (error) {
      finish(new SkeletonRunError('FAILED', `The capture could not be handed to its thread: ${error instanceof Error ? error.message : String(error)}`, { cause: error }));
    }
  });
}

export interface SkeletonRunner {
  /** Rejects at once with `BUSY` while another run is going. */
  run(manifest: CaptureManifest, files: ReadonlyMap<string, Uint8Array>, options?: { withGlb?: boolean }): Promise<SkeletonRunOutput>;
  readonly running: boolean;
}

/** One run at a time, each in its own thread, under the same limits. The state is the object's, not the module's. */
export function skeletonRunner(limits: SkeletonThreadLimits = {}): SkeletonRunner {
  let running = false;
  return {
    get running() { return running; },
    run(manifest, files, options) {
      if (running) return Promise.reject(new SkeletonRunError('BUSY', 'A skeleton run is already going'));
      running = true;
      return runSkeletonInThread(manifest, files, limits, options?.withGlb ?? false).finally(() => { running = false; });
    },
  };
}
