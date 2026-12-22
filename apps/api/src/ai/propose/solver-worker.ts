/**
 * Worker-thread entry of the layout solver pool (`solver-pool.ts`). Deliberately self-contained: it imports only the public solver
 * and `node:worker_threads`, so it loads the same way from `dist` (compiled by `nest build`) and from source (through tsx).
 *
 * Protocol: the parent sends `{ id, input }`; the reply is `{ id, ok: true, result }` or `{ id, ok: false, error }`. After the
 * modules are loaded it sends `{ ready: true }` once, so the pool can tell a worker that cannot start from one that crashed on a task.
 */
import { parentPort } from 'node:worker_threads';
import { runVerifyTask, type VerifyTaskInput } from '../layout-alternatives/layout-alternatives.verify-task';
import { generateLayoutAlternatives, optimizeLayout, solveLayout, type LayoutAlternativesInput, type LayoutInput, type OptimizationRequest } from '@keyif/scene-engine';

/** Plain layout inputs retain the solve protocol. Optimization runs as one task on the same worker. */
export type OptimizeTask = { operation: 'optimize'; request: OptimizationRequest };
/** S4.5 Phase B: the materialized layout-alternatives pipeline as one task (structured-clone safe in and out; every engine brand is used inside the call). */
export type AlternativesTask = { operation: 'layoutAlternatives'; input: LayoutAlternativesInput };
/** S4.5 Phase B: the approve-time re-verification of one candidate (kept off the event loop). */
export type VerifyCandidateTask = { operation: 'verifyCandidate'; input: VerifyTaskInput };
export type SolverTask = LayoutInput | OptimizeTask | AlternativesTask | VerifyCandidateTask;

if (!parentPort) throw new Error('solver-worker must run in a worker thread');
const port = parentPort;

port.on('message', (message: { id: number; input: SolverTask }) => {
  try {
    const { input } = message;
    const result = !('operation' in input) ? solveLayout(input) : input.operation === 'layoutAlternatives' ? generateLayoutAlternatives(input.input) : input.operation === 'verifyCandidate' ? runVerifyTask(input.input) : optimizeLayout(input.request);
    port.postMessage({ id: message.id, ok: true, result });
  } catch (error) {
    const e = error instanceof Error ? error : new Error(String(error));
    port.postMessage({ id: message.id, ok: false, error: { name: e.name, message: e.message } });
  }
});
port.postMessage({ ready: true });
