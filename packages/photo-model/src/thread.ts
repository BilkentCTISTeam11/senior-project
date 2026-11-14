/**
 * OC-10a part 1b — the entry file of the build's `worker_threads` thread. It takes one `PhotoModelBuildInput`, builds,
 * answers once and is done: a thread serves one build, so nothing is left in it for the next, and whoever started it
 * can end it at any moment (a time limit, a memory ceiling; see `run-in-thread.ts`).
 *
 * Never import this file: start a Worker on it. On the main thread it does nothing.
 */
import { parentPort } from 'node:worker_threads';
import { buildPhotoModelGlb } from './build.js';
import type { PhotoModelBuildInput, ThreadReply } from './thread-protocol.js';

const port = parentPort;
if (port) {
  port.once('message', (input: PhotoModelBuildInput) => {
    buildPhotoModelGlb(input.draft, input.size, input.photos, input.options).then(
      (output) => {
        const reply: ThreadReply = { ok: true, output };
        // The GLB is handed over, not copied, when it owns its memory (it does: `blueprintGlb` allocates it whole).
        const glb = output.glb;
        const whole = glb !== null && glb.buffer instanceof ArrayBuffer && glb.byteOffset === 0 && glb.byteLength === glb.buffer.byteLength;
        port.postMessage(reply, whole ? [glb.buffer as ArrayBuffer] : []);
      },
      (error: unknown) => {
        const reply: ThreadReply = { ok: false, message: error instanceof Error ? error.message : String(error) };
        port.postMessage(reply);
      },
    );
  });
}
