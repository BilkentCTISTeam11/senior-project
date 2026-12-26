import { Worker } from 'node:worker_threads';

const DEFAULT_START_TIMEOUT_MS = 30_000;

/** Why a pooled task did not return a result. Callers map these to their own error path (see `solver-runner.ts`). */
export type SolverFailure =
  /** The task ran longer than `timeoutMs`; its worker was terminated and replaced. */
  | 'TIMEOUT'
  /** The worker died (crash, out of memory, cannot start) or the pool is disabled after repeated start failures. */
  | 'CRASH'
  /** Every worker is busy and the queue is full. */
  | 'QUEUE_FULL'
  /** The pool was destroyed. */
  | 'SHUTDOWN';

export class SolverPoolError extends Error {
  constructor(readonly kind: SolverFailure, detail?: string) {
    super(detail ? `${kind}: ${detail}` : kind);
    this.name = 'SolverPoolError';
  }
}

export interface SolverPoolOptions {
  /** Number of worker threads (at least 1; callers run inline for 0). */
  size: number;
  /** Absolute path of the worker script (the protocol is described in `solver-worker.ts`). */
  workerFile: string;
  /** Node flags of the worker, e.g. a TypeScript loader for source runs. Never inherited from the parent (vitest sets its own). */
  execArgv?: string[];
  /** Longest a task may run on a worker (queue time and the worker's start not included). */
  timeoutMs: number;
  /** Longest a new worker may take to become ready while a task waits for it (default 30 s); then it is a start failure. */
  startTimeoutMs?: number;
  /** Tasks that may wait for a free worker; one more is refused with `QUEUE_FULL`. */
  maxQueue: number;
  /** Consecutive workers that died before they were ready which disable the pool for `disableMs`. */
  maxStartFailures?: number;
  disableMs?: number;
  /** Called with a content-free event name for each timeout, crash and disable (the caller logs it). */
  onEvent?: (event: 'timeout' | 'crash' | 'start-failure' | 'disabled' | 'worker-error', detail?: string) => void;
  now?: () => number;
}

interface Task<I, O> {
  id: number; input: I; deadlineMs?: number; resolve: (value: O) => void; reject: (error: Error) => void; timer?: ReturnType<typeof setTimeout>;
}
interface Slot<I, O> { worker: Worker | null; ready: boolean; task: Task<I, O> | null }
type Reply<O> = { ready: true } | { id: number; ok: true; result: O } | { id: number; ok: false; error: { name?: string; message?: string } };

/**
 * A small FIFO pool of worker threads for CPU-bound, synchronous work (the layout solver). One task per worker at a time; a task
 * is a structured-clone message, so it must not hold functions or class instances (Maps and Sets are fine).
 *
 * - Workers start on demand (or at `warm()`); an idle worker is `unref`ed so the pool never keeps the process alive.
 * - A task that exceeds `timeoutMs` terminates its worker, which is replaced at the next task. The clock starts when the worker is
 *   ready: a cold start is not the task's time (a worker not ready within `startTimeoutMs` is a `CRASH`). A task's absolute
 *   `deadlineMs` covers both.
 * - A worker that dies fails only its own task (`CRASH`); the slot respawns at the next task. After `maxStartFailures` workers in a
 *   row die before they were ready (a bad path, a broken build) the pool refuses with `CRASH` for `disableMs` instead of looping.
 * - An error thrown by the work itself comes back as a plain `Error`, exactly as an inline call would throw it; the worker stays.
 */
export class SolverPool<I, O> {
  private readonly slots: Slot<I, O>[];
  private readonly queue: Task<I, O>[] = [];
  private readonly retiring = new Set<Promise<unknown>>();
  private readonly now: () => number;
  private nextId = 1;
  private closed = false;
  private startFailures = 0;
  private disabledUntil = 0;

  constructor(private readonly options: SolverPoolOptions) {
    if (!Number.isInteger(options.size) || options.size < 1) throw new RangeError('SolverPool size must be an integer >= 1');
    this.slots = Array.from({ length: options.size }, () => ({ worker: null, ready: false, task: null }));
    this.now = options.now ?? Date.now;
  }

  get size(): number { return this.slots.length; }
  /** For tests and diagnostics: tasks running and tasks waiting. */
  get load(): { running: number; queued: number } { return { running: this.slots.filter((s) => s.task).length, queued: this.queue.length }; }

  /** Starts every worker now (the first task then does not pay the module load). */
  warm(): void {
    if (this.closed || this.disabled()) return;
    for (const slot of this.slots) if (!slot.worker) this.spawn(slot);
  }

  run(input: I, deadlineMs?: number): Promise<O> {
    if (this.closed) return Promise.reject(new SolverPoolError('SHUTDOWN'));
    if (this.disabled()) return Promise.reject(new SolverPoolError('CRASH', 'pool disabled after repeated start failures'));
    return new Promise<O>((resolve, reject) => {
      const task: Task<I, O> = { id: this.nextId++, input, deadlineMs, resolve, reject };
      const free = this.slots.find((s) => !s.task);
      if (free) this.start(free, task);
      else if (deadlineMs !== undefined || this.queue.length >= this.options.maxQueue) reject(new SolverPoolError('QUEUE_FULL'));
      else this.queue.push(task);
    });
  }

  /** Rejects queued and running tasks with `SHUTDOWN`, terminates the workers and waits for them. */
  async destroy(): Promise<void> {
    if (this.closed) { await Promise.allSettled([...this.retiring]); return; }
    this.closed = true;
    const shutdown = () => new SolverPoolError('SHUTDOWN');
    for (const task of this.queue.splice(0)) task.reject(shutdown());
    for (const slot of this.slots) {
      const { worker, task } = slot;
      slot.worker = null; slot.task = null;
      if (task) { clearTimeout(task.timer); task.reject(shutdown()); }
      if (worker) this.retire(worker);
    }
    await Promise.allSettled([...this.retiring]);
  }

  private disabled(): boolean { return this.now() < this.disabledUntil; }

  private retire(worker: Worker): void {
    const done = worker.terminate().catch(() => undefined).finally(() => this.retiring.delete(done));
    this.retiring.add(done);
  }

  private spawn(slot: Slot<I, O>): Worker {
    const worker = new Worker(this.options.workerFile, { execArgv: this.options.execArgv ?? [] });
    worker.unref();
    slot.worker = worker; slot.ready = false;
    worker.on('message', (reply: Reply<O>) => this.onReply(slot, worker, reply));
    worker.on('error', (error) => { this.options.onEvent?.('worker-error', error.name); this.onDeath(slot, worker, error.message); });
    worker.on('exit', (code) => this.onDeath(slot, worker, `exit ${code}`));
    return worker;
  }

  private start(slot: Slot<I, O>, task: Task<I, O>): void {
    const worker = slot.worker ?? this.spawn(slot);
    slot.task = task;
    worker.ref();
    this.arm(slot, worker, task);
    try {
      worker.postMessage({ id: task.id, input: task.input });
    } catch (error) {
      // A DataCloneError: the input is not structured-cloneable. A programming error, not a worker fault; the worker stays.
      clearTimeout(task.timer); slot.task = null; worker.unref();
      task.reject(error instanceof Error ? error : new Error(String(error)));
      this.pump();
    }
  }

  /** The task's one timer: the start limit until the worker is ready, then the solve limit; never past the task's deadline. */
  private arm(slot: Slot<I, O>, worker: Worker, task: Task<I, O>): void {
    clearTimeout(task.timer);
    const limit = slot.ready ? this.options.timeoutMs : this.options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
    const left = Math.max(1, (task.deadlineMs ?? Infinity) - this.now());
    const startOnly = !slot.ready && limit < left;
    task.timer = setTimeout(
      () => (startOnly ? this.onDeath(slot, worker, `not ready after ${limit} ms`) : this.onTimeout(slot, worker, task)),
      Math.min(limit, left),
    );
  }

  private onReply(slot: Slot<I, O>, worker: Worker, reply: Reply<O>): void {
    if (slot.worker !== worker) return;
    if ('ready' in reply) {
      slot.ready = true; this.startFailures = 0;
      if (slot.task) this.arm(slot, worker, slot.task);
      return;
    }
    const task = slot.task;
    if (!task || task.id !== reply.id) return;
    clearTimeout(task.timer); slot.task = null; worker.unref();
    if (reply.ok) task.resolve(reply.result);
    else task.reject(Object.assign(new Error(reply.error.message ?? 'solver error'), { name: reply.error.name ?? 'Error' }));
    this.pump();
  }

  private onTimeout(slot: Slot<I, O>, worker: Worker, task: Task<I, O>): void {
    if (slot.worker !== worker || slot.task !== task) return;
    slot.worker = null; slot.task = null; slot.ready = false;
    this.retire(worker);
    this.options.onEvent?.('timeout');
    task.reject(new SolverPoolError('TIMEOUT', `${this.options.timeoutMs} ms`));
    this.pump();
  }

  private onDeath(slot: Slot<I, O>, worker: Worker, detail: string): void {
    if (slot.worker !== worker) return; // already retired (timeout, shutdown) or reported by the other event
    const task = slot.task, wasReady = slot.ready;
    slot.worker = null; slot.task = null; slot.ready = false;
    this.retire(worker);
    if (!wasReady) {
      this.options.onEvent?.('start-failure', detail);
      if (++this.startFailures >= (this.options.maxStartFailures ?? 3)) {
        this.startFailures = 0; this.disabledUntil = this.now() + (this.options.disableMs ?? 30_000);
        this.options.onEvent?.('disabled');
      }
    } else this.options.onEvent?.('crash', detail);
    if (task) { clearTimeout(task.timer); task.reject(new SolverPoolError('CRASH', detail)); }
    this.pump();
  }

  /** Hands queued tasks to free slots; while the pool is disabled it fails them rather than wait. */
  private pump(): void {
    if (this.closed) return;
    if (this.disabled()) {
      for (const task of this.queue.splice(0)) task.reject(new SolverPoolError('CRASH', 'pool disabled after repeated start failures'));
      return;
    }
    for (const slot of this.slots) {
      if (slot.task) continue;
      const next = this.queue.shift();
      if (!next) return;
      this.start(slot, next);
    }
  }
}
