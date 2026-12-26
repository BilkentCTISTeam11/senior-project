/**
 * The process of its own in which a model from outside is worked on (GENEL-27), so that a file can cost no more than the
 * limits below, and the worker stays free to renew its jobs meanwhile. The steps are in model-steps.ts.
 *
 *  - A model over a limit, or one its process does not survive, is refused with GLB_TOO_COMPLEX: the next try would end the same.
 *  - A process that does not start, is killed from outside (the system was short of memory) or hardly got the processor is an
 *    ordinary error: the job fails and is tried again.
 *  - One model at a time, whatever the queues' concurrency, so that the memory limit holds for the worker as a whole.
 */
import { fork, type ChildProcess } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GlbRefusedError, tooComplex } from './glb-limits.js';
import { ConversionError } from './model-convert.js';
import type { ModelJob, ModelResult } from './model-steps.js';

export const MODEL_LIMITS = {
  /** From the start of the process until it is ready for the model. */
  startMs: 30_000,
  /** For all steps of a model. */
  timeMs: 20_000,
  /** The JavaScript heap of the process. */
  heapMb: 768,
  /** All its memory, the buffers too, which the heap's limit leaves out. Read from /proc; without it (macOS) this one is not kept. */
  memoryMb: 1_200,
};
const MEMORY_CHECK_MS = 50;

type Reply = { ready?: true; result?: unknown; error?: { name: string; message: string; code: string; detail?: string } };
interface Options { signal?: AbortSignal; /** For tests: other limits, another program. */ limits?: Partial<typeof MODEL_LIMITS>; entry?: string }

const running = new Map<ChildProcess, string>();
process.on('exit', () => {
  for (const [child, dir] of running) {
    child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

let line: Promise<unknown> = Promise.resolve();
export function inModelChild<J extends ModelJob>(job: J, options: Options = {}): Promise<ModelResult<J>> {
  const run = line.then(async () => {
    options.signal?.throwIfAborted();
    // The process writes its temporary files here, so that none is left when it is ended in the middle.
    const dir = await mkdtemp(join(tmpdir(), 'keyif-model-'));
    try {
      return await runChild(job, dir, options) as ModelResult<J>;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  line = run.catch(() => {});
  return run;
}

function residentMb(pid: number | undefined): number {
  try { return Number(/^VmRSS:\s*(\d+) kB/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0) / 1024; } catch { return 0; }
}

/** Processor time of all its threads so far, in ticks of 10 ms. Without /proc it is not known, and the time alone decides. */
function processorMs(pid: number | undefined): number {
  try {
    // The fields after the name, which is in brackets and may hold spaces.
    const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ');
    return (Number(fields[11]) + Number(fields[12])) * 10;
  } catch { return Infinity; }
}

function errorOf({ name, message, code, detail }: NonNullable<Reply['error']>): Error {
  if (name === 'GlbRefusedError') return new GlbRefusedError(code as GlbRefusedError['code'], message, detail);
  if (name === 'ConversionError') return new ConversionError(message, code, true, detail);
  return new Error(message);
}

function runChild(job: ModelJob, dir: string, { signal, limits, entry }: Options): Promise<unknown> {
  const { startMs, timeMs, heapMb, memoryMb } = { ...MODEL_LIMITS, ...limits };
  const source = import.meta.url.endsWith('.ts');
  // Nothing of the worker's settings: they hold the keys of the database and the storage.
  const env: NodeJS.ProcessEnv = { UV_THREADPOOL_SIZE: '1' }; // one image is decoded at a time
  for (const name of ['NODE_ENV', 'PATH', 'TMPDIR']) if (process.env[name] !== undefined) env[name] = process.env[name];
  return new Promise((resolve, reject) => {
    const child = fork(entry ?? fileURLToPath(new URL(source ? './model-child-entry.ts' : './model-child-entry.js', import.meta.url)), [], {
      cwd: fileURLToPath(new URL('..', import.meta.url)), env, serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      execArgv: [`--max-old-space-size=${heapMb}`, ...(source ? ['--import', 'tsx/esm'] : [])],
    });
    running.set(child, dir);
    let working = false;
    let settle: (() => void) | undefined;
    // The first outcome counts; it is given out once the process is gone.
    const end = (outcome: () => void) => {
      if (settle) return;
      settle = outcome;
      clearTimeout(timer);
      clearInterval(watch);
      signal?.removeEventListener('abort', stop);
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) gone();
      else child.kill('SIGKILL');
    };
    const gone = () => { running.delete(child); settle!(); };
    const stop = () => end(() => reject(signal!.reason));
    let timer = setTimeout(() => end(() => reject(new Error(`the model process was not ready after ${startMs} ms`))), startMs);
    const watch = setInterval(() => {
      const used = residentMb(child.pid);
      if (working && used > memoryMb) end(() => reject(tooComplex(`over its memory: ${Math.round(used)} MB`)));
    }, MEMORY_CHECK_MS);
    signal?.addEventListener('abort', stop, { once: true });

    const timeIsUp = () => {
      const used = processorMs(child.pid);
      end(() => reject(used < timeMs / 2 ? new Error(`the model process had only ${used} ms of the processor in ${timeMs} ms`) : tooComplex(`over its time: ${timeMs} ms`)));
    };

    child.on('message', (message: unknown) => {
      if (typeof message !== 'object' || message === null) return end(() => reject(new Error('the model process sent a message that is no object')));
      const { ready, result, error } = message as Reply;
      if (!ready) return end(() => (error ? reject(errorOf(error)) : resolve(result)));
      working = true;
      clearTimeout(timer);
      timer = setTimeout(timeIsUp, timeMs);
      child.send({ job, dir }, () => { /* a process that is gone is seen by 'exit' */ });
    });
    child.on('error', (err) => { if (!working) end(() => reject(new Error(`the model process did not start: ${err.message}`))); });
    child.on('exit', (code, by) => {
      const how = by ?? `code ${code}`;
      if (settle) gone();
      else if (!working) end(() => reject(new Error(`the model process ended before it was ready: ${how}`)));
      // Not our own kill, which has settled already. A full heap ends with SIGABRT.
      else end(() => reject(by === 'SIGKILL' ? new Error(`the model process was killed from outside: ${how}`) : tooComplex(`its process ended by itself: ${how}`)));
    });
  });
}
