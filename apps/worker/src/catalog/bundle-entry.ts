/** Single-file distribution entry; never loads the normal worker entrypoint/environment. */
import { runCli } from './cli.js';
import { listenForInspection } from './inspect-child.js';
import { inspectionCode } from './errors.js';
import { INSPECTION_CHILD_ARG } from './runtime.js';
if (process.argv[2] === INSPECTION_CHILD_ARG) {
  if (!process.send) throw new Error('inspection_ipc_required');
  listenForInspection();
} else {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(inspectionCode(error));
      process.exitCode = 1;
    });
}
