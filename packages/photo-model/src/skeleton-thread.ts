/**
 * OC-12 S7a review finding 1: the entry file of the measured-skeleton `worker_threads` thread. It takes one capture
 * (manifest v2 and its depth files), runs `skeletonResultOf`, answers once and is done. Started by
 * `run-skeleton-in-thread.ts`; never import this file. On the main thread it does nothing.
 */
import { parentPort } from 'node:worker_threads';
import { fitToGlb } from './fit/blueprint.js';
import { CaptureDepthError, skeletonResultOf } from './fit/skeleton.js';
import type { SkeletonThreadInput, SkeletonThreadReply } from './skeleton-thread-protocol.js';

const port = parentPort;
if (port) {
  port.once('message', (input: SkeletonThreadInput) => {
    let reply: SkeletonThreadReply;
    try {
      const files = new Map(input.files);
      const run = skeletonResultOf(input.manifest, (name) => files.get(name));
      // The preview's model only for a done, matching fit (§12.4: a non-matching template is never shown).
      const glb = input.withGlb && run.report && run.result.stage === 'done' && run.result.templateMatch ? new Uint8Array(fitToGlb(run.report).glb) : null;
      reply = { ok: true, result: run.result, glb, ...(run.fusion ? { fusionFrames: run.fusion.frames } : {}), ...(run.fusion?.front ? { fusionFront: run.fusion.front } : {}) };
    } catch (error) {
      reply = error instanceof CaptureDepthError
        ? { ok: false, code: error.code, message: error.message }
        : { ok: false, code: 'FAILED', message: error instanceof Error ? error.message : String(error) };
    }
    port.postMessage(reply, reply.ok && reply.glb ? [reply.glb.buffer as ArrayBuffer] : []);
  });
}
