/**
 * OC-12 S7a review finding 1: the entry file of the measured-skeleton `worker_threads` thread. It takes one capture
 * (manifest v2 and its depth files), runs `skeletonResultOf`, answers once and is done. Started by
 * `run-skeleton-in-thread.ts`; never import this file. On the main thread it does nothing.
 */
import { parentPort } from 'node:worker_threads';
import { CaptureDepthError, skeletonResultOf } from './fit/skeleton.js';
import type { SkeletonThreadInput, SkeletonThreadReply } from './skeleton-thread-protocol.js';

const port = parentPort;
if (port) {
  port.once('message', (input: SkeletonThreadInput) => {
    let reply: SkeletonThreadReply;
    try {
      const files = new Map(input.files);
      reply = { ok: true, result: skeletonResultOf(input.manifest, (name) => files.get(name)).result };
    } catch (error) {
      reply = error instanceof CaptureDepthError
        ? { ok: false, code: error.code, message: error.message }
        : { ok: false, code: 'FAILED', message: error instanceof Error ? error.message : String(error) };
    }
    port.postMessage(reply);
  });
}
