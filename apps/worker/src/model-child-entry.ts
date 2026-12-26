/** The process model-child.ts starts: it does the steps of one model and stays until it is ended. */
import { writeFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import type { ConversionError } from './model-convert.js';
import { runModelSteps, type ModelJob } from './model-steps.js';

// Linux: when memory runs out, the system ends this process and not the worker.
try { writeFileSync('/proc/self/oom_score_adj', '1000'); } catch { /* another system: the limits of model-child.ts are what there is */ }
// A signal meant for the whole group is the worker's to handle: it ends this process when it exits itself.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => {});
// If the worker is killed and cannot do that, this process has a new parent. Watched beside the steps, which may not pause.
new Worker(`setInterval(() => { if (process.ppid !== ${process.ppid}) process.kill(process.pid, 'SIGKILL'); }, 500)`, { eval: true });

process.on('message', async ({ job, dir }: { job: ModelJob; dir: string }) => {
  process.env.TMPDIR = dir;
  try {
    process.send!({ result: await runModelSteps(job) });
  } catch (err) {
    const { name, message, code, detail } = err as ConversionError;
    // A library may quote the file in its message.
    process.send!({ error: { name, message: String(message).slice(0, 500), code, detail: detail?.slice(0, 500) } });
  }
});
process.send!({ ready: true });
