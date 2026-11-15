/**
 * OC-10a part 7: the entry file of the thread that runs a version's code checks (`checkPhotoModelVersion` of
 * `@keyif/photo-model`: geometry against geometry, tiles against photo patches, loops over pixels). Like the build's own
 * thread it takes one request, answers once and is done, so the API's event loop never runs a check and whoever started
 * the thread can end it at its time limit.
 *
 * Never import this file: `photo-model-builder.ts` starts a Worker on it. On the main thread it does nothing.
 */
import { parentPort } from 'node:worker_threads';
import { checkPhotoModelVersion, type CheckTable, type VersionCheckInput } from '@keyif/photo-model';

export type CheckThreadReply = { ok: true; table: CheckTable } | { ok: false; message: string };

const port = parentPort;
if (port) {
  port.once('message', (input: VersionCheckInput) => {
    checkPhotoModelVersion(input).then(
      ({ table }) => port.postMessage({ ok: true, table } satisfies CheckThreadReply),
      (error: unknown) => port.postMessage({ ok: false, message: error instanceof Error ? error.message : String(error) } satisfies CheckThreadReply),
    );
  });
}
