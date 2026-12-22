import { Injectable } from '@nestjs/common';
import { extname, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import {
  PhotoModelBuildError, photoModelBuildQueue, type CheckTable, type PhotoModelBuildInput, type PhotoModelBuildQueue, type PhotoModelDraftOutput,
  type VersionCheckInput,
} from '@keyif/photo-model';
import type { AgentFinishInput, AgentFinishOutput } from './agent-finish';
import type { CheckThreadReply } from './check-thread';
import type { FinishThreadReply, PickThreadReply, PickThreadRequest } from './finish-thread';
import type { MaterialPickInput, MaterialPickOutput } from './material-pick';

/** D1: a build, and the checks of one version, each get this long in their thread. */
export const PHOTO_MODEL_BUILD_TIMEOUT_MS = 30_000;
export const PHOTO_MODEL_CHECK_TIMEOUT_MS = 30_000;
/** OC-17 A4: the finish of a DETAILED build's GLB (clearcoat, swatch tiles, box UVs) gets this long in its thread. */
export const PHOTO_MODEL_FINISH_TIMEOUT_MS = 30_000;
/** V8 heap of either thread in MB; decoded pixels live outside it and are bounded by the photo set (12 photos of at most 2048 px). */
const THREAD_HEAP_MB = 256;

/**
 * What the runner needs built and checked. The real one (`ThreadedPhotoModelBuilder`) runs both off the event loop; a test
 * may give its own.
 */
export interface PhotoModelBuilder {
  build(input: PhotoModelBuildInput, signal?: AbortSignal): Promise<PhotoModelDraftOutput>;
  check(input: VersionCheckInput, signal?: AbortSignal): Promise<CheckTable>;
  /** OC-17 A4: a DETAILED build's GLB finished for its version (`finishAgentGlb`). */
  finish(input: AgentFinishInput, signal?: AbortSignal): Promise<AgentFinishOutput>;
  /** OC-30 step 2: the library material of each of a build's materials (`pickMaterials`), in the finish's thread. */
  pick(input: MaterialPickInput, signal?: AbortSignal): Promise<MaterialPickOutput>;
}
export const PHOTO_MODEL_BUILDER = Symbol('PHOTO_MODEL_BUILDER');

/**
 * Runs the checks of one version in a thread of its own and returns the table. As the build's runner
 * (`runPhotoModelBuild`): the thread gets copies of the photos and of the GLB, handed over rather than cloned; it is ended
 * with its answer, at its time limit or on abort; the promise settles only after the thread is gone. Errors are
 * `PhotoModelBuildError` with the build's codes (`TIMEOUT`, `MEMORY`, `ABORTED`, `FAILED`).
 */
export function runPhotoModelChecks(
  input: VersionCheckInput,
  limits: { timeoutMs?: number; maxHeapMb?: number; signal?: AbortSignal; entry?: string } = {},
): Promise<CheckTable> {
  const timeoutMs = limits.timeoutMs ?? PHOTO_MODEL_CHECK_TIMEOUT_MS;
  if (limits.signal?.aborted) return Promise.reject(new PhotoModelBuildError('ABORTED', 'The checks were aborted'));
  // Beside this file, as it is run: `check-thread.js` in the built API, `check-thread.ts` under vitest (loaded through tsx).
  const entry = limits.entry ?? join(__dirname, `check-thread${extname(__filename)}`);
  return new Promise<CheckTable>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(entry, {
        execArgv: entry.endsWith('.ts') ? ['--import', 'tsx'] : [],
        resourceLimits: { maxOldGenerationSizeMb: limits.maxHeapMb ?? THREAD_HEAP_MB },
        stdout: false,
        stderr: false,
      });
    } catch (error) {
      reject(new PhotoModelBuildError('FAILED', `The check thread could not be started: ${error instanceof Error ? error.message : String(error)}`));
      return;
    }
    let settled = false;
    const finish = (error: PhotoModelBuildError | null, table?: CheckTable) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      limits.signal?.removeEventListener('abort', onAbort);
      const settle = () => (error ? reject(error) : resolve(table!));
      worker.terminate().then(settle, settle);
    };
    const onAbort = () => finish(new PhotoModelBuildError('ABORTED', 'The checks were aborted'));
    const timer = setTimeout(() => finish(new PhotoModelBuildError('TIMEOUT', `The checks did not finish within ${timeoutMs} ms`)), timeoutMs);
    limits.signal?.addEventListener('abort', onAbort, { once: true });
    worker.once('message', (reply: CheckThreadReply) => (reply.ok ? finish(null, reply.table) : finish(new PhotoModelBuildError('FAILED', reply.message))));
    worker.once('error', (error: Error & { code?: string }) => finish(new PhotoModelBuildError(error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'MEMORY' : 'FAILED', error.message)));
    worker.once('exit', (code) => finish(new PhotoModelBuildError('FAILED', `The check thread ended without an answer (exit ${code})`)));
    try {
      const photos = input.photos.map((photo) => new Uint8Array(photo));
      const glb = input.output.glb ? new Uint8Array(input.output.glb) : null;
      const message: VersionCheckInput = { ...input, photos, output: { ...input.output, glb } };
      worker.postMessage(message, [...photos.map((photo) => photo.buffer), ...(glb ? [glb.buffer] : [])]);
    } catch (error) {
      finish(new PhotoModelBuildError('INPUT', `The checks' input could not be handed to their thread: ${error instanceof Error ? error.message : String(error)}`));
    }
  });
}

/**
 * OC-17 A4: `finishAgentGlb` in a thread of its own, as the checks (`runPhotoModelChecks`): the GLB and the photos are copied
 * and handed over, the thread is ended with its answer, at its time limit or on abort, and the promise settles only after
 * the thread is gone. Errors are `PhotoModelBuildError` (`TIMEOUT`, `MEMORY`, `ABORTED`, `FAILED`, `INPUT`).
 */
export function runAgentFinish(input: AgentFinishInput, limits: FinishThreadLimits = {}): Promise<AgentFinishOutput> {
  return runFinishThread<FinishThreadReply & { ok: true }, AgentFinishOutput>(() => {
    // Copies (each its own buffer), handed over rather than cloned.
    const glb = new Uint8Array(input.glb);
    const swatches = input.swatches.map((swatch) => ({ ...swatch, photo: swatch.photo ? new Uint8Array(swatch.photo) : null }));
    const buffers: ArrayBuffer[] = [glb.buffer, ...swatches.flatMap((swatch) => (swatch.photo ? [swatch.photo.buffer] : []))];
    return { message: { ...input, glb, swatches } satisfies AgentFinishInput, buffers };
  }, (reply) => ({ glb: new Uint8Array(reply.output.glb), report: reply.output.report }), limits);
}

/** OC-30 step 2: `pickMaterials` in the same kind of thread, under the same limits and errors. */
export function runMaterialPick(input: MaterialPickInput, limits: FinishThreadLimits = {}): Promise<MaterialPickOutput> {
  return runFinishThread<PickThreadReply & { ok: true }, MaterialPickOutput>(() => ({ message: { pick: { ...input, glb: new Uint8Array(input.glb) } } satisfies PickThreadRequest, buffers: [] }), (reply) => reply.picks, limits);
}

export interface FinishThreadLimits { timeoutMs?: number; maxHeapMb?: number; signal?: AbortSignal; entry?: string }

function runFinishThread<Reply extends { ok: true }, Output>(request: () => { message: unknown; buffers: ArrayBuffer[] }, read: (reply: Reply) => Output, limits: FinishThreadLimits): Promise<Output> {
  const timeoutMs = limits.timeoutMs ?? PHOTO_MODEL_FINISH_TIMEOUT_MS;
  if (limits.signal?.aborted) return Promise.reject(new PhotoModelBuildError('ABORTED', 'The finish was aborted'));
  const entry = limits.entry ?? join(__dirname, `finish-thread${extname(__filename)}`);
  return new Promise<Output>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(entry, {
        execArgv: entry.endsWith('.ts') ? ['--import', 'tsx'] : [],
        resourceLimits: { maxOldGenerationSizeMb: limits.maxHeapMb ?? THREAD_HEAP_MB },
        stdout: false,
        stderr: false,
      });
    } catch (error) {
      reject(new PhotoModelBuildError('FAILED', `The finish thread could not be started: ${error instanceof Error ? error.message : String(error)}`));
      return;
    }
    let settled = false;
    const finish = (error: PhotoModelBuildError | null, output?: Output) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      limits.signal?.removeEventListener('abort', onAbort);
      const settle = () => (error ? reject(error) : resolve(output!));
      worker.terminate().then(settle, settle);
    };
    const onAbort = () => finish(new PhotoModelBuildError('ABORTED', 'The finish was aborted'));
    const timer = setTimeout(() => finish(new PhotoModelBuildError('TIMEOUT', `The finish did not end within ${timeoutMs} ms`)), timeoutMs);
    limits.signal?.addEventListener('abort', onAbort, { once: true });
    worker.once('message', (reply: Reply | { ok: false; message: string }) => (reply.ok
      ? finish(null, read(reply))
      : finish(new PhotoModelBuildError('FAILED', reply.message))));
    worker.once('error', (error: Error & { code?: string }) => finish(new PhotoModelBuildError(error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'MEMORY' : 'FAILED', error.message)));
    worker.once('exit', (code) => finish(new PhotoModelBuildError('FAILED', `The finish thread ended without an answer (exit ${code})`)));
    try {
      const { message, buffers } = request();
      worker.postMessage(message, buffers);
    } catch (error) {
      finish(new PhotoModelBuildError('INPUT', `The finish's input could not be handed to its thread: ${error instanceof Error ? error.message : String(error)}`));
    }
  });
}

/**
 * The build (`runPhotoModelBuild` behind a queue of one: a build at a time, 30 s, a memory ceiling) and the checks, each in
 * a `worker_threads` thread: never on the API's event loop (spec D1).
 */
@Injectable()
export class ThreadedPhotoModelBuilder implements PhotoModelBuilder {
  private readonly queue: PhotoModelBuildQueue = photoModelBuildQueue({ timeoutMs: PHOTO_MODEL_BUILD_TIMEOUT_MS, maxHeapMb: THREAD_HEAP_MB });

  build(input: PhotoModelBuildInput, signal?: AbortSignal): Promise<PhotoModelDraftOutput> {
    return this.queue.build(input, signal);
  }

  check(input: VersionCheckInput, signal?: AbortSignal): Promise<CheckTable> {
    return runPhotoModelChecks(input, signal ? { signal } : {});
  }

  finish(input: AgentFinishInput, signal?: AbortSignal): Promise<AgentFinishOutput> {
    return runAgentFinish(input, signal ? { signal } : {});
  }

  pick(input: MaterialPickInput, signal?: AbortSignal): Promise<MaterialPickOutput> {
    return runMaterialPick(input, signal ? { signal } : {});
  }
}
