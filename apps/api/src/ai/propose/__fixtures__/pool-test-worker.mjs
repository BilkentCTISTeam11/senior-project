/* global setTimeout, setImmediate, process */
// A scriptable worker for solver-pool.spec.ts: the same protocol as solver-worker.ts, with an `op` per task.
import { parentPort, threadId } from 'node:worker_threads';

parentPort.on('message', ({ id, input }) => {
  const ok = (result) => parentPort.postMessage({ id, ok: true, result });
  switch (input.op) {
    case 'echo': ok({ value: input.value, threadId }); break;
    case 'sleep': setTimeout(() => ok({ value: input.value, threadId }), input.ms); break;
    case 'hang': for (;;) { /* a stuck solver: never replies, never yields */ }
    case 'exit': process.exit(3); break;
    case 'crash': setImmediate(() => { throw new Error('boom'); }); break;
    case 'throw': parentPort.postMessage({ id, ok: false, error: { name: 'RangeError', message: input.message ?? 'bad input' } }); break;
    default: ok({ unknown: input.op });
  }
});
parentPort.postMessage({ ready: true });
