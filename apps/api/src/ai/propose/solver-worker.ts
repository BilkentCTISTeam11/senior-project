/**
 * Worker-thread entry of the layout solver pool (`solver-pool.ts`). Deliberately self-contained: it imports only the public solver
 * and `node:worker_threads`, so it loads the same way from `dist` (compiled by `nest build`) and from source (through tsx).
 *
 * Protocol: the parent sends `{ id, input }`; the reply is `{ id, ok: true, result }` or `{ id, ok: false, error }`. After the
 * modules are loaded it sends `{ ready: true }` once, so the pool can tell a worker that cannot start from one that crashed on a task.
 */
import { parentPort } from 'node:worker_threads';
import { solveLayout, type LayoutInput } from '@keyif/scene-engine';

if (!parentPort) throw new Error('solver-worker must run in a worker thread');
const port = parentPort;

port.on('message', (message: { id: number; input: LayoutInput }) => {
  try {
    port.postMessage({ id: message.id, ok: true, result: solveLayout(message.input) });
  } catch (error) {
    const e = error instanceof Error ? error : new Error(String(error));
    port.postMessage({ id: message.id, ok: false, error: { name: e.name, message: e.message } });
  }
});
port.postMessage({ ready: true });
