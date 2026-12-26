/** GENEL-27: a model from outside is worked on in a process of its own, with limits, and nothing of it stays behind. */
import { fork } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildParametricBox, inspectGlb, readGlb } from './glb.js';
import { inModelChild, MODEL_LIMITS } from './model-child.js';
import type { UploadJob } from './model-steps.js';

vi.setConfig({ testTimeout: 60_000 });
const linux = process.platform === 'linux';
const declared = { width: 1, depth: 1, height: 1 };
const budget = { maxTriangles: 50_000, maxFileBytes: 5 * 1024 * 1024, maxTexturePx: 2048 };
const upload = (raw: Buffer, format: UploadJob['format'] = 'GLB'): UploadJob =>
  ({ kind: 'upload', raw, format, declared, closedSide: true, budget, mobileBudget: { maxTriangles: 25_000, maxTexturePx: 1024 } });
const tooComplex = { name: 'GlbRefusedError', code: 'GLB_TOO_COMPLEX', message: 'The model is too large to process.' };

let dir: string, box: Buffer;
const old = process.env.TMPDIR;
/** A process that follows the protocol and then does `work` with the job. */
const entry = (name: string, work: string, ready = 'process.send({ ready: true });') => {
  const path = join(dir, `${name}.mjs`);
  writeFileSync(path, `import { writeFileSync } from 'node:fs';\nprocess.on('message', async ({ job, dir }) => { ${work} });\n${ready}\n`);
  return path;
};
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// (tsx keeps a cache of its own there; the built worker does not use it.)
const leftovers = () => readdirSync(join(dir, 'tmp')).filter((name) => !name.startsWith('tsx-'));
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'model-child-test-'));
  mkdirSync(join(dir, 'tmp'));
  process.env.TMPDIR = join(dir, 'tmp');
  box = await buildParametricBox(declared);
});
afterAll(() => {
  if (old === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = old;
  rmSync(dir, { recursive: true, force: true });
});

describe('the steps of an uploaded model in a process of their own', () => {
  it('gives back what the pipeline stores: the model, its figures, the height map and the phone copy', async () => {
    const result = await inModelChild(upload(box));
    expect(result).toMatchObject({ issues: [], source: { hasDefaultScene: true }, report: { triangleCount: 12 }, heightMap: { n: 16 } });
    expect(Buffer.isBuffer(result.bytes) && result.bytes.length).toBe(result.size);
    expect(result.closedSide).toHaveProperty('signals');
    expect((await inspectGlb(await readGlb(result.bytes!))).triangleCount).toBe(12);
    expect((await inspectGlb(await readGlb((result.mobile as { buffer: Buffer }).buffer))).triangleCount).toBe(12);
    expect(leftovers()).toEqual([]);
  });

  it('converts an OBJ there, and removes what the conversion wrote', async () => {
    const obj = Buffer.from('v 0 0 0\nv 1 0 0\nv 0 1 1\nf 1 2 3\n');
    expect(await inModelChild(upload(obj, 'OBJ'))).toMatchObject({ issues: [], report: { triangleCount: 1 } });
    await expect(inModelChild(upload(Buffer.from('v 0 0 0'), 'OBJ'))).rejects.toMatchObject({ name: 'ConversionError', code: 'OBJ_CONVERSION', detail: expect.stringMatching(/.+/) });
    expect(leftovers()).toEqual([]);
  });

  it('measures a scan', async () => {
    expect(await inModelChild({ kind: 'scan', raw: box, format: 'GLB', declared })).toMatchObject({ ok: true, measure: { size: { verdict: 'MATCH' } } });
  });

  it('keeps the code and the sentence of a refusal, and passes any other error on as an error of ours', async () => {
    await expect(inModelChild(upload(Buffer.from('no model')))).rejects.toMatchObject({ name: 'ConversionError', code: 'GLB_INVALID', message: 'The file is not a valid glTF binary.' });
    await expect(inModelChild({ kind: 'scan', raw: box, format: 'GLB', declared: { ...declared, width: Number.NaN } })).rejects.toThrow('declared');
  });
});

describe('what the process may use', () => {
  it('its time: after it the model is refused, the process is gone, and this process stayed responsive', async () => {
    let ticks = 0;
    const clock = setInterval(() => { ticks++; }, 20);
    const pidFile = join(dir, 'pid');
    const started = Date.now();
    await expect(inModelChild(upload(box), { entry: entry('busy', `writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); writeFileSync(dir + '/left', 'x'); for (;;);`), limits: { timeMs: 1_000 } }))
      .rejects.toMatchObject({ ...tooComplex, detail: expect.stringContaining('time') });
    clearInterval(clock);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(ticks).toBeGreaterThan(20);
    expect(alive(Number(readFileSync(pidFile, 'utf8')))).toBe(false);
    expect(leftovers()).toEqual([]);
  });

  it.runIf(linux)('its memory, also outside the JavaScript heap', async () => {
    await expect(inModelChild(upload(box), { entry: entry('memory', 'const all = []; for (;;) { all.push(new Uint8Array(20e6).fill(1)); await new Promise((r) => setTimeout(r, 5)); }'), limits: { memoryMb: 300 } }))
      .rejects.toMatchObject({ ...tooComplex, detail: expect.stringContaining('memory') });
  });

  it.each([['a crash', 'process.abort();'], ['a heap that is full', 'const all = []; for (;;) all.push(new Array(1e5).fill(all.length + 0.5));'], ['an error nobody catches', "throw new Error('x');"]])('%s while it works refuses the model', async (name, work) => {
    await expect(inModelChild(upload(box), { entry: entry(name.replaceAll(' ', '-'), work), limits: { heapMb: 100 } })).rejects.toMatchObject(tooComplex);
  });

  it('a real model that takes longer than its time is refused', async () => {
    await expect(inModelChild(upload(box), { limits: { timeMs: 1 } })).rejects.toMatchObject(tooComplex);
  });

  it.runIf(linux)('it is the first the system ends when memory runs out, and gets no secret from the environment', async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://secret');
    const run = inModelChild(upload(box), { entry: entry('env', "process.send({ result: { env: Object.keys(process.env) } });") });
    const { env } = await run as unknown as { env: string[] };
    vi.unstubAllEnvs();
    expect(env.filter((name) => !['NODE_ENV', 'PATH', 'TMPDIR', 'UV_THREADPOOL_SIZE', 'NODE_CHANNEL_FD', 'NODE_CHANNEL_SERIALIZATION_MODE'].includes(name))).toEqual([]);
  });
});

describe('a fault that is ours', () => {
  const failureOf = async (path: string, limits = {}) => {
    const failure = await inModelChild(upload(box), { entry: path, limits }).catch((e: unknown) => e) as Error;
    expect(failure).toBeInstanceOf(Error);
    expect(failure.name).toBe('Error');
    return failure.message;
  };

  it('a kill that did not come from here (the system was short of memory) is an ordinary error, and the next try works', async () => {
    expect(await failureOf(entry('killed-outside', "process.kill(process.pid, 'SIGKILL');"))).toMatch(/SIGKILL/);
    expect((await inModelChild(upload(box))).issues).toEqual([]);
  });

  it.runIf(linux)('time that is up when the process had hardly any of the processor', async () => {
    expect(await failureOf(entry('starved', ''), { timeMs: 2_000 })).toMatch(/of the processor/);
  });

  it.each([['null', 'null'], ['text', "'x'"], ['a number', '1']])('a message that is no object: %s, before and after it is ready', async (name, message) => {
    expect(await failureOf(entry(`says-${name}-first`, '', `process.send(${message});`))).toMatch(/message/);
    expect(await failureOf(entry(`says-${name}`, `process.send(${message});`))).toMatch(/message/);
  });

  it.each([['ends before it is ready', 'process.exit(3);'], ['never gets ready', 'setInterval(() => {}, 1000);']])('a process that %s is an ordinary error, not a refusal', async (name, ready) => {
    const failure = await inModelChild(upload(box), { entry: entry(name.replaceAll(' ', '-'), '', ready), limits: { startMs: 1_500 } }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).name).toBe('Error');
    expect((failure as Error).message).toMatch(/model process/);
  });

  it('a file system error in there as well', async () => {
    const work = "const { mkdtemp } = await import('node:fs/promises'); try { await mkdtemp('/nowhere/at/all/x'); } catch (e) { process.send({ error: { name: e.name, message: e.message } }); }";
    const failure = await inModelChild(upload(box), { entry: entry('disk', work) }).catch((e: unknown) => e);
    expect((failure as Error).name).toBe('Error');
  });
});

describe('one at a time, and never left behind', () => {
  it('a second model waits for the first', async () => {
    const log = join(dir, 'order');
    const path = entry('order', `writeFileSync(${JSON.stringify(log)}, 'start ', { flag: 'a' }); await new Promise((r) => setTimeout(r, 300)); writeFileSync(${JSON.stringify(log)}, 'end ', { flag: 'a' }); process.send({ result: 1 });`);
    await Promise.all([inModelChild(upload(box), { entry: path }), inModelChild(upload(box), { entry: path })]);
    expect(readFileSync(log, 'utf8')).toBe('start end start end ');
  });

  it('a caller that stops gets its own reason, and the next model still runs', async () => {
    const stop = new AbortController(), reason = new Error('deadline');
    const run = inModelChild(upload(box), { entry: entry('stopped', 'for (;;);'), signal: stop.signal });
    setTimeout(() => stop.abort(reason), 800);
    await expect(run).rejects.toBe(reason);
    await expect(inModelChild(upload(box), { signal: stop.signal })).rejects.toBe(reason);
    expect((await inModelChild(upload(box))).issues).toEqual([]);
  });

  /** A worker with one model whose process never pauses; `end` is how the worker goes away once the model is being worked on. */
  const workerThatEnds = async (name: string, end: string) => {
    const pidFile = join(dir, name);
    // The real program, and then a step without an end.
    const busy = entry(`${name}-busy`, `writeFileSync(${JSON.stringify(pidFile)}, process.pid + ' ' + dir); for (;;);`, `await import(${JSON.stringify(new URL('./model-child-entry.ts', import.meta.url).href)});`);
    const parent = join(dir, `${name}.mts`);
    writeFileSync(parent, `import { existsSync } from 'node:fs';
const { inModelChild } = await import(${JSON.stringify(new URL('./model-child.ts', import.meta.url).href)});
void inModelChild({}, { entry: ${JSON.stringify(busy)} });
setInterval(() => { if (existsSync(${JSON.stringify(pidFile)})) ${end}; }, 50);`);
    const worker = fork(parent, [], { cwd: fileURLToPath(new URL('..', import.meta.url)), execArgv: ['--import', 'tsx'], stdio: 'ignore' });
    await new Promise((done) => worker.on('exit', done));
    const [pid, files] = readFileSync(pidFile, 'utf8').split(' ') as [string, string];
    try {
      await vi.waitFor(() => expect(alive(Number(pid))).toBe(false), 3_000);
    } finally {
      if (alive(Number(pid))) process.kill(Number(pid), 'SIGKILL');
    }
    return files;
  };

  it('when the worker exits, the process and its files go with it', async () => {
    expect(existsSync(await workerThatEnds('exits', 'process.exit(0)'))).toBe(false);
  });

  it('when the worker is killed, the process ends by itself', async () => {
    rmSync(await workerThatEnds('killed', "process.kill(process.pid, 'SIGKILL')"), { recursive: true, force: true });
  });
});

it('the limits leave this process room and stay below the time after which the queue calls a job lost', () => {
  expect(MODEL_LIMITS.timeMs).toBeLessThan(30_000);
  expect(MODEL_LIMITS.memoryMb).toBeLessThanOrEqual(1_300);
});
