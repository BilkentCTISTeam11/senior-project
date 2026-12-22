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
import { assertRunnerJob, encodeFrame, FrameReader, RUNNER_LIMITS, RUNNER_OUTPUTS, RUNNER_PNG_BYTES, RUNNER_PREVIEW_PNG_BYTES, RUNNER_VIEW_OUTPUTS, runnerOutputCap } from './blender-runner/runner-link.js';
import { config } from './config.js';
import { PHOTO_MODEL_DETAILED_LOOK, PHOTO_MODEL_DETAILED_TOP_LIGHT, PHOTO_MODEL_LIGHT_CANDIDATES, PHOTO_MODEL_RENDER, PHOTO_MODEL_RENDER_OUTPUTS, photoModelRenderFailure, renderPhotoModelViews } from './photo-model-render.js';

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

  it('OC-22: a DETAILED version adds its look\'s fixed token, the seventh argument (a FAST one sends the six above)', async () => {
    const pending = renderPhotoModelViews(glb, SIZE, undefined, 'DETAILED');
    const job = await nextJob();
    expect(job.header.args).toEqual(['views', '768', '48', '0.82', '0.7', '0.8', 'look=detailed']);
    expect(PHOTO_MODEL_DETAILED_LOOK).toBe('look=detailed');
    expect(() => assertRunnerJob({ input: 'model.glb', outputs: PHOTO_MODEL_RENDER_OUTPUTS, args: job.header.args as string[],
      timeoutSeconds: PHOTO_MODEL_RENDER.timeoutSeconds, threads: 2, script: Buffer.from('x'), data: glb })).not.toThrow();
    views(VIEW_NAMES.map(() => png(768)));
    await pending;
    const fast = renderPhotoModelViews(glb, SIZE, undefined, 'FAST');
    expect((await nextJob()).header.args).toEqual(['views', '768', '48', '0.82', '0.7', '0.8']);
    views(VIEW_NAMES.map(() => png(768)));
    await fast;
  });

  it('OC-27: PHOTO_MODEL_DETAILED_TOP_LIGHT=on adds the top light\'s fixed token to a DETAILED version only (eight arguments, within the runner\'s limit)', async () => {
    const settings = config as { PHOTO_MODEL_DETAILED_TOP_LIGHT?: string };
    settings.PHOTO_MODEL_DETAILED_TOP_LIGHT = 'on';
    try {
      const pending = renderPhotoModelViews(glb, SIZE, undefined, 'DETAILED');
      const job = await nextJob();
      expect(job.header.args).toEqual(['views', '768', '48', '0.82', '0.7', '0.8', 'look=detailed', 'light=top']);
      expect(PHOTO_MODEL_DETAILED_TOP_LIGHT).toBe('light=top');
      expect((job.header.args as string[]).length).toBe(RUNNER_LIMITS.maxArgs);
      expect(() => assertRunnerJob({ input: 'model.glb', outputs: PHOTO_MODEL_RENDER_OUTPUTS, args: job.header.args as string[],
        timeoutSeconds: PHOTO_MODEL_RENDER.timeoutSeconds, threads: 2, script: Buffer.from('x'), data: glb })).not.toThrow();
      views(VIEW_NAMES.map(() => png(768)));
      await pending;
      const fast = renderPhotoModelViews(glb, SIZE, undefined, 'FAST');
      expect((await nextJob()).header.args).toEqual(['views', '768', '48', '0.82', '0.7', '0.8']);
      views(VIEW_NAMES.map(() => png(768)));
      await fast;
      settings.PHOTO_MODEL_DETAILED_TOP_LIGHT = 'off';
      const off = renderPhotoModelViews(glb, SIZE, undefined, 'DETAILED');
      expect((await nextJob()).header.args).toEqual(['views', '768', '48', '0.82', '0.7', '0.8', 'look=detailed']);
      views(VIEW_NAMES.map(() => png(768)));
      await off;
    } finally {
      delete settings.PHOTO_MODEL_DETAILED_TOP_LIGHT;
    }
  });

  it('OC-27: render.py reads the top light only as that token of a DETAILED look, and adds it to the three lights', async () => {
    const script = await readFile(new URL('./photo-model/render.py', import.meta.url), 'utf8');
    expect(script).toContain(`DETAILED_TOP = '${PHOTO_MODEL_DETAILED_TOP_LIGHT}'`);
    expect(script).toContain('detailed_top = detailed and DETAILED_TOP in argv[6:]');
    expect(script).toContain('argv = argv[:6] + [value for value in argv[6:] if value != DETAILED_TOP]');
    expect(script).toContain('DETAILED_LIGHTS + ((DETAILED_TOP_LIGHT,) if detailed_top else ())');
  });

  it('OC-30: a light candidate is sent only when asked for, in the top light\'s place, and only for a DETAILED version', async () => {
    const settings = config as { PHOTO_MODEL_DETAILED_TOP_LIGHT?: string };
    settings.PHOTO_MODEL_DETAILED_TOP_LIGHT = 'on';
    try {
      const pending = renderPhotoModelViews(glb, SIZE, undefined, 'DETAILED', 'balanced+room');
      const job = await nextJob();
      expect(job.header.args).toEqual(['views', '768', '48', '0.82', '0.7', '0.8', 'look=detailed', 'light=balanced+room']);
      expect(() => assertRunnerJob({ input: 'model.glb', outputs: PHOTO_MODEL_RENDER_OUTPUTS, args: job.header.args as string[],
        timeoutSeconds: PHOTO_MODEL_RENDER.timeoutSeconds, threads: 2, script: Buffer.from('x'), data: glb })).not.toThrow();
      views(VIEW_NAMES.map(() => png(768)));
      await pending;
    } finally {
      delete settings.PHOTO_MODEL_DETAILED_TOP_LIGHT;
    }
    await expect(renderPhotoModelViews(glb, SIZE, undefined, 'FAST', 'mild')).rejects.toThrow('DETAILED render only');
  });

  it('OC-30: render.py knows exactly those candidates, `today` changes nothing, and without the token the look is today\'s', async () => {
    const script = await readFile(new URL('./photo-model/render.py', import.meta.url), 'utf8');
    const table = /^DETAILED_BALANCES = \{\n([\s\S]*?)^\}/m.exec(script)![1]!;
    expect([...table.matchAll(/^ {4}'(\w+)':/gm)].map((match) => match[1])).toEqual([...PHOTO_MODEL_LIGHT_CANDIDATES]);
    expect(table).toContain("    'today': {},\n");
    expect(script).toContain('balance, detailed_room = {}, False\nif balance_token is not None:');
    // Each value of the look falls back to today's constant (and a factor of 1).
    expect(script).toContain("place, power = balance.get('lights', {}).get(name, (place, power))");
    expect(script).toContain("data.energy = power * balance.get('power', 1) * scale * scale");
    expect(script).toContain("balance.get('world', DETAILED_WORLD_STRENGTH) * balance.get('power', 1)");
    expect(script).toContain("(*[balance.get('floor', 0.5)] * 3, 1)");
    expect(script).toContain('room_for_reflections(rays, background) if detailed_room else background.outputs[0]');
    // An unknown name fails the render instead of falling back to a look.
    expect(script).toContain("if balance_name not in DETAILED_BALANCES or (plus and extra != 'room'):\n        raise SystemExit('unknown light')");
  });

  it('OC-30: glass lets light through only with a light other than today\'s, by material and for shadow rays alone', async () => {
    const script = await readFile(new URL('./photo-model/render.py', import.meta.url), 'utf8');
    expect(script.match(/light_through_glass\(\)/g)).toHaveLength(2); // its definition and one call
    expect(script).toContain('    if balance:\n        light_through_glass()\n    floor_and_cameras(detailed_lights)');
    expect(script).toContain("transmission.default_value < GLASS_MIN_TRANSMISSION or metallic.default_value >= 0.5");
    expect(script).toContain("shaders.links.new(path.outputs['Is Shadow Ray'], either.inputs[0])");
    expect(script).not.toContain('visible_shadow');
  });

  it('OC-22: render.py reads the look only as that token after the size, and keeps the close-up list the seventh argument', async () => {
    const script = await readFile(new URL('./photo-model/render.py', import.meta.url), 'utf8');
    expect(script).toContain(`DETAILED_LOOK = '${PHOTO_MODEL_DETAILED_LOOK}'`);
    expect(script).toContain("detailed = mode == 'views' and DETAILED_LOOK in argv[6:]");
    expect(script).toContain('argv = argv[:6] + [value for value in argv[6:] if value != DETAILED_LOOK]');
  });

  it('is a job the runner\'s contract accepts, within its limits', () => {
    expect(PHOTO_MODEL_RENDER_OUTPUTS.every((name) => (RUNNER_OUTPUTS as readonly string[]).includes(name))).toBe(true);
    expect((BLENDER_PNG_SIZES as readonly number[]).includes(PHOTO_MODEL_RENDER.sizePx)).toBe(true);
    expect(PHOTO_MODEL_RENDER.timeoutSeconds).toBeLessThanOrEqual(RUNNER_LIMITS.timeoutSeconds.max);
    expect(() => assertRunnerJob({ input: 'model.glb', outputs: PHOTO_MODEL_RENDER_OUTPUTS, args: ['views', '768', '48', '0.82', '0.7', '0.8'],
      timeoutSeconds: PHOTO_MODEL_RENDER.timeoutSeconds, threads: 2, script: Buffer.from('x'), data: glb })).not.toThrow();
    // Six views at their cap fit the runner's total with room to spare.
    for (const name of PHOTO_MODEL_RENDER_OUTPUTS) expect(runnerOutputCap(name, PHOTO_MODEL_RENDER_OUTPUTS)).toBe(RUNNER_PNG_BYTES);
    expect(6 * RUNNER_PNG_BYTES).toBeLessThan(RUNNER_LIMITS.totalOutputBytes);
    // A close-up is still not a name a job may ask for.
    expect(() => assertRunnerJob({ input: 'model.glb', outputs: ['closeup_0.png'], args: [], timeoutSeconds: 10, threads: 2, script: Buffer.from('x'), data: glb })).toThrow(/outputs/);
  });

  const refused: [string, () => void, RegExp][] = [
    ['a view of another size', () => views(VIEW_NAMES.map((_, i) => png(i === 3 ? 256 : 768))), /Malformed PNG output/],
    ['a view that is not a PNG', () => views(VIEW_NAMES.map((_, i) => (i === 5 ? Buffer.alloc(64, 1) : png(768)))), /Malformed PNG output/],
    ['a view the runner refused (missing, a link, over its cap)', () => reply({ exitCode: 0, signal: null, timedOut: false, lines: [], stderrTail: '',
      outputs: PHOTO_MODEL_RENDER_OUTPUTS.map((name, i) => ({ name, size: i === 1 ? null : 64 })) }, VIEW_NAMES.slice(1).map(() => png(768))), /Invalid or oversized Blender output: front_left.png/],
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
    expect(photoModelRenderFailure(Object.assign(new ConversionError('other', 'USDZ_CONVERSION'), { plumbing: 'IO' as const }))).toBe('BLENDER_UNAVAILABLE');
    expect(photoModelRenderFailure(new Error('Malformed PNG output'))).toBe('RENDER_FAILED');
    const aborted = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    expect(() => photoModelRenderFailure(aborted)).toThrow(aborted);
  });

  it('throws the job\'s own stop on instead of recording it, whatever the signal\'s reason is', async () => {
    // The reasons a signal really carries: a TimeoutError (AbortSignal.timeout), any error given to abort(), a DOMException.
    const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    const reasons: unknown[] = [timeout, new Error('the worker is shutting down'), 'stop'];
    for (const reason of reasons) {
      // Stopped before its turn: convert.ts throws the reason itself.
      const before = new AbortController();
      before.abort(reason);
      const early = await renderPhotoModelViews(glb, SIZE, before.signal).catch((e: unknown) => e);
      expect(early).toBe(reason);
      expect(() => photoModelRenderFailure(early, before.signal)).toThrow();
      try { photoModelRenderFailure(early, before.signal); } catch (thrown) { expect(thrown).toBe(reason); }
      // Stopped while Blender runs: the runner link throws an AbortError that carries the reason.
      const during = new AbortController();
      const pending = renderPhotoModelViews(glb, SIZE, during.signal);
      await nextJob();
      during.abort(reason);
      const late = await pending.catch((e: unknown) => e);
      expect(late).toMatchObject({ name: 'AbortError' });
      expect(() => photoModelRenderFailure(late, during.signal)).toThrow('The operation was aborted');
      if (!socket.destroyed) await new Promise(resolve => socket.once('close', resolve));
      await connectRunner();
    }
    expect(jobs).toHaveLength(0);
  });

  it('does not blame the model for a time limit, a binary that cannot be started or a full disk', async () => {
    // The runner ended Blender at the job's time limit.
    const pending = renderPhotoModelViews(glb, SIZE);
    await nextJob();
    reply({ exitCode: null, signal: 'SIGKILL', timedOut: true, lines: [], stderrTail: '', outputs: [] });
    const timedOut = await pending.catch((e: unknown) => e);
    expect((timedOut as Error).message).toMatch(/timed out after 480 s/);
    expect(photoModelRenderFailure(timedOut)).toBe('BLENDER_UNAVAILABLE');
    // What execFile puts on its errors in docker and local mode: no binary, a run killed at its timeout, no space.
    expect(photoModelRenderFailure(Object.assign(new Error('spawn blender ENOENT'), { code: 'ENOENT', syscall: 'spawn blender' }))).toBe('BLENDER_UNAVAILABLE');
    expect(photoModelRenderFailure(Object.assign(new Error('spawn docker EACCES'), { code: 'EACCES' }))).toBe('BLENDER_UNAVAILABLE');
    expect(photoModelRenderFailure(Object.assign(new Error('Command failed: blender'), { killed: true, signal: 'SIGTERM', code: null }))).toBe('BLENDER_UNAVAILABLE');
    expect(photoModelRenderFailure(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }))).toBe('BLENDER_UNAVAILABLE');
    // A timeout that is not the job's own stop (no signal given, or a signal that was not aborted) is still not the model's.
    expect(photoModelRenderFailure(new DOMException('timeout', 'TimeoutError'), new AbortController().signal)).toBe('BLENDER_UNAVAILABLE');
    // Blender's own exit with an error is the model's: a non-zero exit carries a number, not a signal.
    expect(photoModelRenderFailure(Object.assign(new Error('Command failed: blender'), { code: 1, killed: false, signal: null }))).toBe('RENDER_FAILED');
  });

  it('refuses a size that is not a positive number before anything is sent', async () => {
    await expect(renderPhotoModelViews(glb, { width: 0.8, depth: Number.NaN, height: 0.8 })).rejects.toThrow(/declared size/);
    await expect(renderPhotoModelViews(glb, { width: 0, depth: 0.7, height: 0.8 })).rejects.toThrow(/declared size/);
    expect(jobs).toHaveLength(0);
  });
});

describe('the two sides of the closed lists agree', () => {
  it('reads the runner\'s outputs and PNG caps from blender-runner.py and finds the worker\'s', async () => {
    const python = await readFile(new URL('../../../infra/docker/blender-runner.py', import.meta.url), 'utf8');
    const tuple = (name: string) => {
      const found = new RegExp(`^${name} = \\(([^)]*)\\)`, 'm').exec(python);
      expect(found, name).not.toBeNull();
      return [...found![1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
    };
    const product = (name: string) => {
      const found = new RegExp(`^${name} = ([0-9]+(?: \\* [0-9]+)*)$`, 'm').exec(python);
      expect(found, name).not.toBeNull();
      return found![1]!.split(' * ').reduce((n, factor) => n * Number(factor), 1);
    };
    expect(tuple('OUTPUTS')).toEqual([...RUNNER_OUTPUTS]);
    expect(tuple('VIEW_OUTPUTS')).toEqual([...RUNNER_VIEW_OUTPUTS]);
    expect(product('PNG_CAP')).toBe(RUNNER_PNG_BYTES);
    expect(product('PREVIEW_PNG_CAP')).toBe(RUNNER_PREVIEW_PNG_BYTES);
    expect(tuple('INPUTS')).toEqual(['model.glb', 'model.fbx', 'model.usdz']);
  });
});

describe('what a Blender job may choose (OC-10a part 3b)', () => {
  it('keeps the 1 MiB cap for a 256 px PNG and gives 1.5 MiB only to a job that asks for a photo-model view', async () => {
    const preview = ['front.png', 'back.png', 'left.png', 'right.png', 'top.png', 'bottom.png'];
    for (const name of preview) expect(runnerOutputCap(name, preview)).toBe(1024 * 1024);
    expect(runnerOutputCap('front.png')).toBe(1024 * 1024);
    expect(runnerOutputCap('front.png', PHOTO_MODEL_RENDER_OUTPUTS)).toBe(1536 * 1024);
    // The worker's own check: a 256 px PNG over 1 MiB is refused whatever let it through; a 768 px one is not.
    expect(() => validateBlenderOutput('front.png', png(256, 1024 * 1024))).not.toThrow();
    expect(() => validateBlenderOutput('front.png', png(256, 1024 * 1024 + 1))).toThrow(/Invalid or oversized Blender output: front.png/);
    expect(() => validateBlenderOutput('front.png', png(768, 1024 * 1024 + 1), 768)).not.toThrow();
    // Through the runner: a 256 px job whose runner says 1 MiB + 1 is refused at the header, before a byte is read.
    const pending = blenderWorkspace(glb, 'glb', 'x', ['front.png', 'left.png']);
    await nextJob();
    reply({ exitCode: 0, signal: null, timedOut: false, lines: [], stderrTail: '', outputs: [{ name: 'front.png', size: 1024 * 1024 + 1 }, { name: 'left.png', size: 64 }] });
    await expect(pending).rejects.toBeInstanceOf(BlenderInfrastructureError);
    if (!socket.destroyed) await new Promise(resolve => socket.once('close', resolve));
    await connectRunner();
    // A view job's PNG between 1 and 1.5 MiB comes through.
    const big = VIEW_NAMES.map((_, i) => png(768, i === 0 ? RUNNER_PNG_BYTES : 1024 * 1024 + 1));
    const render = renderPhotoModelViews(glb, SIZE);
    await nextJob();
    views(big);
    expect((await render).front.length).toBe(RUNNER_PNG_BYTES);
  });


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
