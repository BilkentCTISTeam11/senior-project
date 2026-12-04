/**
 * Worker-thread entry of the layout solver pool (`solver-pool.ts`). Deliberately self-contained: it imports only the public solver
 * and `node:worker_threads`, so it loads the same way from `dist` (compiled by `nest build`) and from source (through tsx).
 *
 * Protocol: the parent sends `{ id, input }`; the reply is `{ id, ok: true, result }` or `{ id, ok: false, error }`. After the
 * modules are loaded it sends `{ ready: true }` once, so the pool can tell a worker that cannot start from one that crashed on a task.
 */
import { parentPort } from 'node:worker_threads';
import { optimizeLayout, solveLayout, type LayoutInput, type OptimizationRequest } from '@keyif/scene-engine';

/** Plain layout inputs retain the solve protocol. Optimization runs as one task on the same worker. */
export type OptimizeTask = { operation: 'optimize'; request: OptimizationRequest };
export type SolverTask = LayoutInput | OptimizeTask;

if (!parentPort) throw new Error('solver-worker must run in a worker thread');
const port = parentPort;

port.on('message', (message: { id: number; input: SolverTask }) => {
  try {
    const { input } = message;
    const result = 'operation' in input ? optimizeLayout(input.request) : solveLayout(input);
    port.postMessage({ id: message.id, ok: true, result });
  } catch (error) {
    const e = error instanceof Error ? error : new Error(String(error));
    port.postMessage({ id: message.id, ok: false, error: { name: e.name, message: e.message } });
  }
});
port.postMessage({ ready: true });
