import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SolverPool, SolverPoolError, type SolverPoolOptions } from './solver-pool';

const FIXTURES = join(__dirname, '__fixtures__');
const WORKER = join(FIXTURES, 'pool-test-worker.mjs');
type Op = { op: string; value?: number; ms?: number; message?: string };
type Out = { value?: number; threadId?: number };

const pools: SolverPool<Op, Out>[] = [];
const make = (over: Partial<SolverPoolOptions> = {}) => {
  const pool = new SolverPool<Op, Out>({ size: 1, workerFile: WORKER, timeoutMs: 5_000, maxQueue: 4, ...over });
  pools.push(pool);
  return pool;
};
afterEach(async () => { await Promise.all(pools.splice(0).map((p) => p.destroy())); });

const kindOf = async (promise: Promise<unknown>) => {
  try { await promise; } catch (error) { expect(error).toBeInstanceOf(SolverPoolError); return (error as SolverPoolError).kind; }
  return 'RESOLVED';
};

describe('SolverPool', () => {
  it('runs a task on a worker thread and returns its result', async () => {
    const pool = make();
    const out = await pool.run({ op: 'echo', value: 7 });
    expect(out.value).toBe(7);
    expect(out.threadId).toBeGreaterThan(0);
  });

  it('runs tasks in parallel up to its size', async () => {
    const pool = make({ size: 2 });
    const a = pool.run({ op: 'sleep', value: 1, ms: 150 }), b = pool.run({ op: 'sleep', value: 2, ms: 150 }), c = pool.run({ op: 'echo', value: 3 });
    expect(pool.load).toEqual({ running: 2, queued: 1 });
    const [ra, rb, rc] = await Promise.all([a, b, c]);
    expect(ra.threadId).not.toBe(rb.threadId);
    expect(rc.value).toBe(3);
  });

  it('queues in FIFO order', async () => {
    const pool = make({ size: 1 });
    const done: number[] = [];
    await Promise.all([40, 30, 20, 10].map((ms, i) => pool.run({ op: 'sleep', value: i, ms }).then((r) => { done.push(r.value!); })));
    expect(done).toEqual([0, 1, 2, 3]);
  });

  it('refuses a task over the queue bound with QUEUE_FULL and keeps serving the ones it accepted', async () => {
    const pool = make({ maxQueue: 1 });
    const running = pool.run({ op: 'sleep', value: 1, ms: 100 });
    const queued = pool.run({ op: 'echo', value: 2 });
    expect(await kindOf(pool.run({ op: 'echo', value: 3 }))).toBe('QUEUE_FULL');
    expect((await running).value).toBe(1);
    expect((await queued).value).toBe(2);
    expect((await pool.run({ op: 'echo', value: 4 })).value).toBe(4);
  });

  it('times out a stuck task, terminates its worker and serves the next task on a fresh one', async () => {
    const events: string[] = [];
    const pool = make({ timeoutMs: 200, onEvent: (e) => events.push(e) });
    const first = await pool.run({ op: 'echo', value: 1 });
    const queuedBehind = pool.run({ op: 'echo', value: 3 });
    const started = performance.now();
    const hung = pool.run({ op: 'hang' });
    // The hung task waits its turn behind `queuedBehind`; it then holds the only worker until the timeout.
    expect(await kindOf(hung)).toBe('TIMEOUT');
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(events).toContain('timeout');
    const after = await pool.run({ op: 'echo', value: 2 });
    expect(after.value).toBe(2);
    expect(after.threadId).not.toBe(first.threadId);
    expect((await queuedBehind).value).toBe(3);
  });

  it('does not bill a cold start to the task: the solve limit starts when the worker is ready', async () => {
    const events: string[] = [];
    const pool = make({ workerFile: join(FIXTURES, 'pool-slow-start-worker.mjs'), timeoutMs: 1_000, onEvent: (e) => events.push(e) });
    expect((await pool.run({ op: 'echo', value: 1 })).value).toBe(1);
    expect(events).toEqual([]);
  });

  it('a worker that is not ready within the start limit is a CRASH (a start failure), never a TIMEOUT', async () => {
    const events: string[] = [];
    const pool = make({ workerFile: join(FIXTURES, 'pool-slow-start-worker.mjs'), startTimeoutMs: 100, onEvent: (e) => events.push(e) });
    expect(await kindOf(pool.run({ op: 'echo', value: 1 }))).toBe('CRASH');
    expect(events).toEqual(['start-failure']);
    expect(pool.load).toEqual({ running: 0, queued: 0 });
  });

  it('a task deadline still covers the worker start', async () => {
    const pool = make({ workerFile: join(FIXTURES, 'pool-slow-start-worker.mjs') });
    expect(await kindOf(pool.run({ op: 'echo', value: 1 }, Date.now() + 100))).toBe('TIMEOUT');
  });

  it.each(['exit', 'crash'])('a worker that dies on a task (%s) fails only that task and is replaced', async (op) => {
    const events: string[] = [];
    const pool = make({ onEvent: (e) => events.push(e) });
    const first = await pool.run({ op: 'echo', value: 1 });
    const dying = pool.run({ op });
    const behind = pool.run({ op: 'echo', value: 2 });
    expect(await kindOf(dying)).toBe('CRASH');
    expect(events).toContain('crash');
    const next = await behind; // the task queued behind the crash still runs, on a new worker
    expect(next.value).toBe(2);
    expect(next.threadId).not.toBe(first.threadId);
  });

  it('returns an error thrown by the work as a plain Error with its name, and keeps the worker', async () => {
    const pool = make();
    const first = await pool.run({ op: 'echo', value: 1 });
    const failure = await pool.run({ op: 'throw', message: 'nope' }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(SolverPoolError);
    expect(failure).toMatchObject({ name: 'RangeError', message: 'nope' });
    expect((await pool.run({ op: 'echo', value: 2 })).threadId).toBe(first.threadId);
  });

  it('rejects an input that cannot be structured-cloned (a function) as a plain Error, not a crash', async () => {
    const pool = make();
    const failure = await pool.run({ op: 'echo', value: (() => 1) as never }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(SolverPoolError);
    expect((await pool.run({ op: 'echo', value: 5 })).value).toBe(5);
    expect(pool.load).toEqual({ running: 0, queued: 0 });
  });

  it('stops respawning a worker that cannot start: after 3 failures in a row it refuses with CRASH until the cool-down passes', async () => {
    let now = 1_000;
    const events: string[] = [];
    const pool = make({ workerFile: join(FIXTURES, 'pool-boot-fail-worker.mjs'), now: () => now, disableMs: 10_000, onEvent: (e) => events.push(e) });
    const first = pool.run({ op: 'echo', value: 1 }); // the first run spawns a worker that dies while loading
    const queued = [pool.run({ op: 'echo', value: 2 }), pool.run({ op: 'echo', value: 3 })];
    expect(await kindOf(first)).toBe('CRASH');
    for (const q of queued) expect(await kindOf(q)).toBe('CRASH'); // each queued task got one fresh worker, the third failure disables the pool
    expect(events.filter((e) => e === 'start-failure')).toHaveLength(3);
    expect(events).toContain('disabled');
    expect(await kindOf(pool.run({ op: 'echo', value: 4 }))).toBe('CRASH'); // refused at once, nothing spawned
    expect(events.filter((e) => e === 'start-failure')).toHaveLength(3);
    now += 10_001; // cool-down over: it tries again
    expect(await kindOf(pool.run({ op: 'echo', value: 5 }))).toBe('CRASH');
    expect(events.filter((e) => e === 'start-failure')).toHaveLength(4);
  });

  it('warm() starts the workers before the first task', async () => {
    const pool = make({ size: 2 });
    pool.warm();
    const [a, b] = await Promise.all([pool.run({ op: 'sleep', value: 1, ms: 100 }), pool.run({ op: 'sleep', value: 2, ms: 100 })]);
    expect(a.threadId).not.toBe(b.threadId);
  });

  it('destroy() rejects running and queued tasks with SHUTDOWN, refuses new ones and is idempotent', async () => {
    const pool = make();
    const running = pool.run({ op: 'hang' });
    const queued = pool.run({ op: 'echo', value: 1 });
    await new Promise((r) => setTimeout(r, 100)); // let the worker pick the task up
    const closing = pool.destroy();
    expect(await kindOf(running)).toBe('SHUTDOWN');
    expect(await kindOf(queued)).toBe('SHUTDOWN');
    await closing;
    expect(await kindOf(pool.run({ op: 'echo', value: 2 }))).toBe('SHUTDOWN');
    await expect(pool.destroy()).resolves.toBeUndefined();
    expect(pool.load).toEqual({ running: 0, queued: 0 });
  });

  it('rejects a size below 1', () => {
    expect(() => new SolverPool<Op, Out>({ size: 0, workerFile: WORKER, timeoutMs: 1, maxQueue: 1 })).toThrow(RangeError);
  });
});
