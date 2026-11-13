/** BLENDER_MODE=runner through convert.ts: the same results and the same errors as the other modes, plus the new plumbing error. */
import { rmSync } from 'node:fs';
import type * as FsModule from 'node:fs';
import type * as OsModule from 'node:os';
import { connect, type Socket } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const paths = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('node:fs') as typeof FsModule;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof OsModule;
  const dir = fs.mkdtempSync(`${os.tmpdir()}/oc02-conv-`);
  fs.chmodSync(dir, 0o755);
  return { dir, socket: `${dir}/blender.sock`, token: 'unit-test-token-0123456789abcdefghijklmnop' };
});
vi.mock('./config.js', () => ({ config: { BLENDER_MODE: 'runner', BLENDER_SOCKET_PATH: paths.socket, BLENDER_RUNNER_TOKEN: paths.token, BLENDER_THREADS: 2,
  WORKER_TMP_DIR: '/nonexistent-never-used', BLENDER_DOCKER_IMAGE: 'unused', ASSET_MAX_TRIANGLES: 50_000, ASSET_MAX_TEXTURE_PX: 2048 } }));
import { BlenderInfrastructureError, blenderWorkspace, ConversionError, fbxToGlb, glbToUsdz, startBlenderRunner, usdzToGlb } from './convert.js';
import { encodeFrame, FrameReader } from './blender-runner/runner-link.js';

interface Job { header: Record<string, unknown>; script: string; data: Buffer }
let socket: Socket;
let jobs: Job[] = [];
let waiting: ((job: Job) => void)[] = [];
async function connectRunner() {
  socket = connect(paths.socket);
  await new Promise(resolve => socket.once('connect', resolve));
  // The first frame of every connection: without it the worker sends this connection nothing.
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
const success = (name: string, bytes: Buffer, lines: string[] = []) => reply({ exitCode: 0, signal: null, timedOut: false, lines, stderrTail: '',
  outputs: [{ name, size: bytes.length }] }, [bytes]);
const glb = (() => { const b = Buffer.alloc(20); b.write('glTF', 0, 'ascii'); b.writeUInt32LE(2, 4); b.writeUInt32LE(20, 8); return b; })();
const usdz = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2]);

beforeAll(async () => { await startBlenderRunner(() => {}); await connectRunner(); });
afterEach(async () => {
  if (socket.destroyed) await connectRunner();
  jobs = []; waiting = [];
  vi.restoreAllMocks();
});
afterAll(async () => { socket.destroy(); await (await startBlenderRunner()).close(); rmSync(paths.dir, { recursive: true, force: true }); });

describe('runner mode in convert.ts', () => {
  it('converts GLB to USDZ with the same job the other modes run', async () => {
    const pending = glbToUsdz(Buffer.from('glb'));
    const job = await nextJob();
    expect(job.header).toEqual({ input: 'model.glb', outputs: ['model.usdz'], args: [], timeoutSeconds: 180, threads: 2 });
    expect(job.script).toContain('bpy.ops.wm.usd_export(**options)');
    expect(job.data).toEqual(Buffer.from('glb'));
    success('model.usdz', usdz);
    expect(await pending).toEqual(usdz);
  });

  it('passes the USDZ source line on as the other modes do', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const pending = usdzToGlb(Buffer.from('usdz'));
    const job = await nextJob();
    expect(job.header).toMatchObject({ input: 'model.usdz', outputs: ['model.glb'], args: ['50000', '2048'] });
    success('model.glb', glb, ['KEYIF_USDZ_SOURCE {"metersPerUnit":1}', 'KEYIF_OTHER x']);
    expect(await pending).toEqual(glb);
    expect(info).toHaveBeenCalledExactlyOnceWith('KEYIF_USDZ_SOURCE {"metersPerUnit":1}');
  });

  const failures: [string, () => void, RegExp][] = [
    ['a non-zero exit', () => reply({ exitCode: 1, signal: null, timedOut: false, lines: [], stderrTail: 'Traceback', outputs: [] }), /exited with code 1/],
    ['a timeout', () => reply({ exitCode: null, signal: 'SIGKILL', timedOut: true, lines: [], stderrTail: '', outputs: [] }), /timed out after 180 s/],
    ['a killed Blender', () => reply({ exitCode: null, signal: 'SIGKILL', timedOut: false, lines: [], stderrTail: '', outputs: [] }), /exited with SIGKILL/],
    ['a missing or refused output', () => reply({ exitCode: 0, signal: null, timedOut: false, lines: [], stderrTail: '', outputs: [{ name: 'model.usdz', size: null }] }), /Invalid or oversized Blender output: model.usdz/],
    ['a malformed output', () => success('model.usdz', Buffer.from('nope')), /Malformed USDZ output/],
  ];
  it.each(failures)('turns %s into the same errors as local mode', async (_what, answer, message) => {
    const direct = blenderWorkspace(Buffer.from('glb'), 'glb', 'x', ['model.usdz']);
    await nextJob(); answer();
    const error = await direct.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ConversionError);
    expect(error).not.toBeInstanceOf(BlenderInfrastructureError);
    expect((error as Error).message).toMatch(message);
    const converted = glbToUsdz(Buffer.from('glb'));
    await nextJob(); answer();
    await expect(converted).rejects.toMatchObject({ name: 'ConversionError', code: 'USDZ_CONVERSION' });
  });

  it('lets a plumbing failure through as BlenderInfrastructureError, never as a ConversionError', async () => {
    const pending = fbxToGlb(Buffer.from('fbx'));
    await nextJob();
    socket.destroy();
    const error = await pending.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BlenderInfrastructureError);
    expect(error).not.toBeInstanceOf(ConversionError);
  });

  it('runs one job at a time on the connection', async () => {
    const first = blenderWorkspace(Buffer.from('a'), 'glb', 'x', ['analysis.json']);
    const second = blenderWorkspace(Buffer.from('b'), 'glb', 'x', ['analysis.json']);
    expect((await nextJob()).data).toEqual(Buffer.from('a'));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(jobs).toHaveLength(0);
    success('analysis.json', Buffer.from('{}'));
    expect((await nextJob()).data).toEqual(Buffer.from('b'));
    success('analysis.json', Buffer.from('[]'));
    expect((await first)['analysis.json']).toEqual(Buffer.from('{}'));
    expect((await second)['analysis.json']).toEqual(Buffer.from('[]'));
  });
});

