/**
 * OC-17 part A4: the entry file of the thread that finishes a DETAILED build's GLB (`finishAgentGlb`: clearcoat, the photo
 * swatches' tiles and box UVs; loops over pixels and triangles). Like the check thread it takes one request, answers once
 * and is done, so the API's event loop never runs it and whoever started the thread can end it at its time limit (D1).
 *
 * Never import this file: `photo-model-builder.ts` starts a Worker on it. On the main thread it does nothing.
 */
import { parentPort } from 'node:worker_threads';
import { finishAgentGlb, type AgentFinishInput, type AgentFinishOutput } from './agent-finish';
import { pickMaterials, type MaterialPickInput, type MaterialPickOutput } from './material-pick';

export type FinishThreadReply = { ok: true; output: AgentFinishOutput } | { ok: false; message: string };
/** OC-30 step 2: the same thread picks a build's library materials (loops over the photos' pixels) when asked `{ pick }`. */
export interface PickThreadRequest { pick: MaterialPickInput }
export type PickThreadReply = { ok: true; picks: MaterialPickOutput } | { ok: false; message: string };

const port = parentPort;
if (port) {
  port.once('message', (input: AgentFinishInput | PickThreadRequest) => {
    if ('pick' in input) {
      pickMaterials(input.pick).then(
        (picks) => port.postMessage({ ok: true, picks } satisfies PickThreadReply),
        (error: unknown) => port.postMessage({ ok: false, message: error instanceof Error ? error.message : String(error) } satisfies PickThreadReply),
      );
      return;
    }
    finishAgentGlb(input).then(
      (output) => port.postMessage({ ok: true, output } satisfies FinishThreadReply),
      (error: unknown) => port.postMessage({ ok: false, message: error instanceof Error ? error.message : String(error) } satisfies FinishThreadReply),
    );
  });
}
