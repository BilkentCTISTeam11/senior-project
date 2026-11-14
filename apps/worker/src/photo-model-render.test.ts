/**
 * OC-10a part 3b: the photo model's six views through the production Blender path (`BLENDER_MODE=runner`), against a
 * stand-in for the runner on the real socket: the job that is sent, and what is accepted back.
 */
import { rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type * as FsModule from 'node:fs';
import type * as OsModule from 'node:os';
import { connect, type Socket } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const paths = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('node:fs') as typeof FsModule;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof OsModule;
  const dir = fs.mkdtempSync(`${os.tmpdir()}/oc10a-render-`);
  fs.chmodSync(dir, 0o755);
  return { dir, socket: `${dir}/blender.sock`, token: 'unit-test-token-0123456789abcdefghijklmnop' };
});
vi.mock('./config.js', () => ({ config: { BLENDER_MODE: 'runner', BLENDER_SOCKET_PATH: paths.socket, BLENDER_RUNNER_TOKEN: paths.token, BLENDER_THREADS: 2,
  WORKER_TMP_DIR: '/nonexistent-never-used', BLENDER_DOCKER_IMAGE: 'unused', ASSET_MAX_TRIANGLES: 50_000, ASSET_MAX_TEXTURE_PX: 2048 } }));
import { VIEW_NAMES } from '@keyif/photo-model';
import { BlenderInfrastructureError, BLENDER_PNG_SIZES, blenderWorkspace, ConversionError, startBlenderRunner, validateBlenderOutput } from './convert.js';
import { assertRunnerJob, encodeFrame, FrameReader, RUNNER_LIMITS, RUNNER_OUTPUTS, RUNNER_PNG_BYTES, runnerOutputCap } from './blender-runner/runner-link.js';
import { PHOTO_MODEL_RENDER, PHOTO_MODEL_RENDER_OUTPUTS, photoModelRenderFailure, renderPhotoModelViews } from './photo-model-render.js';

interface Job { header: Record<string, unknown>; script: string; data: Buffer }
let socket: Socket;
let jobs: Job[] = [];
let waiting: ((job: Job) => void)[] = [];
async function connectRunner() {
  socket = connect(paths.socket);
  await new Promise(resolve => socket.once('connect', resolve));
  socket.write(encodeFrame('H', Buffer.from(paths.token)));
  let stage = 0;
  let current: Partial<Job> = {};
  const reader = new FrameReader(() => ({ kind: 'JSI'[stage]!, cap: 128 * 1024 * 1024 }), (kind, payload) => {
    if (kind === 'J') current.header = JSON.parse(payload.toString()) as Record<string, unknown>;
    if (kind === 'S') current.script = payload.toString();
    if (kind === 'I') { current.data = payload; const j = current as Job; current = {}; const w = waiting.shift(); if (w) w(j); else jobs.push(j); }
    stage = (stage + 1) % 3;
  });
  socket.on('data', chunk => reader.push(chunk));
  socket.on('error', () => {});
  await new Promise(resolve => setTimeout(resolve, 20));
}
const nextJob = () => (jobs.length ? Promise.resolve(jobs.shift()!) : new Promise<Job>(resolve => waiting.push(resolve)));
const reply = (header: unknown, outputs: Buffer[] = []) => {
  socket.write(encodeFrame('R', Buffer.from(JSON.stringify(header))));
  for (const o of outputs) socket.write(encodeFrame('O', o));
};
/** The start of a PNG that says it is `side` pixels square, and `bytes` long in all. */
const png = (side: number, bytes = 64, tag = 0) => {
  const b = Buffer.alloc(bytes, tag);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(side, 16);
  b.writeUInt32BE(side, 20);
  return b;
};
const views = (files: Buffer[]) => reply({ exitCode: 0, signal: null, timedOut: false, lines: [], stderrTail: '',
  outputs: PHOTO_MODEL_RENDER_OUTPUTS.map((name, i) => ({ name, size: files[i]!.length })) }, files);
const SIZE = { width: 0.82, depth: 0.7, height: 0.8 };
const glb = Buffer.from('a normalised model');

beforeAll(async () => { await startBlenderRunner(() => {}); await connectRunner(); });
afterEach(async () => {
  if (socket.destroyed) await connectRunner();
  jobs = []; waiting = [];
});
afterAll(async () => { socket.destroy(); await (await startBlenderRunner()).close(); rmSync(paths.dir, { recursive: true, force: true }); });

describe('the photo model\'s views through the runner', () => {
  it('sends one job: the six views as outputs, numbers as arguments, its own time limit, the repository\'s script', async () => {
    const pending = renderPhotoModelViews(glb, SIZE);
    const job = await nextJob();
    expect(job.header).toEqual({
      input: 'model.glb',
      outputs: ['front.png', 'front_left.png', 'front_right.png', 'left.png', 'top_front.png', 'back_left.png'],
      args: ['views', '768', '48', '0.82', '0.7', '0.8'],
      timeoutSeconds: 480,
      threads: 2,
    });
    expect(job.script).toBe(await readFile(new URL('./photo-model/render.py', import.meta.url), 'utf8'));
    expect(job.data).toEqual(glb);
    const files = VIEW_NAMES.map((_, i) => png(768, 64 + i, i + 1));
    views(files);
    const out = await pending;
    expect(Object.keys(out)).toEqual([...VIEW_NAMES]);
    VIEW_NAMES.forEach((view, i) => expect(out[view]).toEqual(files[i]));
  });

  it('is a job the runner\'s contract accepts, within its limits', () => {
    expect(PHOTO_MODEL_RENDER_OUTPUTS.every((name) => (RUNNER_OUTPUTS as readonly string[]).includes(name))).toBe(true);
    expect((BLENDER_PNG_SIZES as readonly number[]).includes(PHOTO_MODEL_RENDER.sizePx)).toBe(true);
    expect(PHOTO_MODEL_RENDER.timeoutSeconds).toBeLessThanOrEqual(RUNNER_LIMITS.timeoutSeconds.max);
    expect(() => assertRunnerJob({ input: 'model.glb', outputs: PHOTO_MODEL_RENDER_OUTPUTS, args: ['views', '768', '48', '0.82', '0.7', '0.8'],
      timeoutSeconds: PHOTO_MODEL_RENDER.timeoutSeconds, threads: 2, script: Buffer.from('x'), data: glb })).not.toThrow();
    // Six views at their cap fit the runner's total with room to spare.
    expect(runnerOutputCap('front_left.png')).toBe(RUNNER_PNG_BYTES);
    expect(6 * RUNNER_PNG_BYTES).toBeLessThan(RUNNER_LIMITS.totalOutputBytes);
    // A close-up is still not a name a job may ask for.
    expect(() => assertRunnerJob({ input: 'model.glb', outputs: ['closeup_0.png'], args: [], timeoutSeconds: 10, threads: 2, script: Buffer.from('x'), data: glb })).toThrow(/outputs/);
  });

  const refused: [string, () => void, RegExp][] = [
    ['a view of another size', () => views(VIEW_NAMES.map((_, i) => png(i === 3 ? 256 : 768))), /Malformed PNG output/],
    ['a view that is not a PNG', () => views(VIEW_NAMES.map((_, i) => (i === 5 ? Buffer.alloc(64, 1) : png(768)))), /Malformed PNG output/],
    ['a view the runner refused (missing, a link, over its cap)', () => reply({ exitCode: 0, signal: null, timedOut: false, lines: [], stderrTail: '',
      outputs: PHOTO_MODEL_RENDER_OUTPUTS.map((name, i) => ({ name, size: i === 1 ? null : 64 })) }, VIEW_NAMES.slice(1).map(() => png(768))), /Invalid or oversized Blender output: front_left.png/],
    ['the time limit', () => reply({ exitCode: null, signal: 'SIGKILL', timedOut: true, lines: [], stderrTail: '', outputs: [] }), /timed out after 480 s/],
    ['a failed script', () => reply({ exitCode: 1, signal: null, timedOut: false, lines: [], stderrTail: 'Traceback', outputs: [] }), /exited with code 1/],
  ];
  it.each(refused)('fails the render on %s, as RENDER_FAILED', async (_what, answer, message) => {
    const pending = renderPhotoModelViews(glb, SIZE);
    await nextJob(); answer();
    const error = await pending.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(message);
    expect(photoModelRenderFailure(error)).toBe('RENDER_FAILED');
  });

  it('refuses a view above the PNG cap before a byte of it is read, and loses the runner for it', async () => {
    const pending = renderPhotoModelViews(glb, SIZE);
    await nextJob();
    reply({ exitCode: 0, signal: null, timedOut: false, lines: [], stderrTail: '', outputs: PHOTO_MODEL_RENDER_OUTPUTS.map((name) => ({ name, size: RUNNER_PNG_BYTES + 1 })) });
    const error = await pending.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BlenderInfrastructureError);
    expect(photoModelRenderFailure(error)).toBe('BLENDER_UNAVAILABLE');
    // The worker closed the connection: the stand-in sees that a moment later, and the next test connects again.
    if (!socket.destroyed) await new Promise(resolve => socket.once('close', resolve));
  });

  it('is BLENDER_UNAVAILABLE when the runner goes away (an older runner image closes on a name it does not know)', async () => {
    const pending = renderPhotoModelViews(glb, SIZE);
    await nextJob();
    socket.destroy();
    const error = await pending.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BlenderInfrastructureError);
    expect(photoModelRenderFailure(error)).toBe('BLENDER_UNAVAILABLE');
  });

  it('names the failure codes of the render job', () => {
    expect(photoModelRenderFailure(new ConversionError('Blender is unavailable', 'BLENDER_UNAVAILABLE', false))).toBe('BLENDER_UNAVAILABLE');
    expect(photoModelRenderFailure(new ConversionError('other', 'USDZ_CONVERSION'))).toBe('RENDER_FAILED');
    expect(photoModelRenderFailure(new Error('Malformed PNG output'))).toBe('RENDER_FAILED');
    const aborted = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    expect(() => photoModelRenderFailure(aborted)).toThrow(aborted);
  });

  it('refuses a size that is not a positive number before anything is sent', async () => {
    await expect(renderPhotoModelViews(glb, { width: 0.8, depth: Number.NaN, height: 0.8 })).rejects.toThrow(/declared size/);
    await expect(renderPhotoModelViews(glb, { width: 0, depth: 0.7, height: 0.8 })).rejects.toThrow(/declared size/);
    expect(jobs).toHaveLength(0);
  });
});

describe('what a Blender job may choose (OC-10a part 3b)', () => {
  it('keeps 256 px for every job that does not say otherwise', async () => {
    expect(() => validateBlenderOutput('front.png', png(256))).not.toThrow();
    expect(() => validateBlenderOutput('front.png', png(768))).toThrow(/Malformed PNG output/);
    expect(() => validateBlenderOutput('front_left.png', png(768), 768)).not.toThrow();
    expect(() => validateBlenderOutput('front_left.png', png(256), 768)).toThrow(/Malformed PNG output/);
    // A review render job (no limits given) still gets 180 s and 256 px.
    const pending = blenderWorkspace(glb, 'glb', 'x', ['front.png']);
    const job = await nextJob();
    expect(job.header).toMatchObject({ timeoutSeconds: 180, outputs: ['front.png'] });
    reply({ exitCode: 0, signal: null, timedOut: false, lines: [], stderrTail: '', outputs: [{ name: 'front.png', size: 64 }] }, [png(768)]);
    await expect(pending).rejects.toThrow(/Malformed PNG output/);
  });

  it('takes a PNG size and a time limit only from its closed ranges', async () => {
    const run = (limits: object) => blenderWorkspace(glb, 'glb', 'x', ['front.png'], [], undefined, limits as never);
    await expect(run({ pngSize: 640 })).rejects.toThrow(/PNG size/);
    await expect(run({ pngSize: 4096 })).rejects.toThrow(/PNG size/);
    for (const timeoutSeconds of [0, 601, 12.5, Number.NaN]) await expect(run({ timeoutSeconds })).rejects.toThrow(/time limit/);
    expect(jobs).toHaveLength(0);
    const pending = run({ timeoutSeconds: 600 });
    expect((await nextJob()).header).toMatchObject({ timeoutSeconds: 600 });
    reply({ exitCode: 0, signal: null, timedOut: false, lines: [], stderrTail: '', outputs: [{ name: 'front.png', size: 64 }] }, [png(256)]);
    await pending;
  });
});
