import { mkdtemp, rm, stat, writeFile, chmod } from 'node:fs/promises';
import { connect, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BlenderInfrastructureError, BlenderRunnerHost, encodeFrame, FrameReader, RUNNER_LIMITS, type RunnerJob } from './runner-link.js';

interface Job { header: Record<string, unknown>; script: Buffer; data: Buffer }

/** A runner stand-in on a real Unix socket: reads the worker's J/S/I frames and replies with whatever a test writes. */
class FakeRunner {
  readonly jobs: Job[] = [];
  private waiting: ((job: Job) => void)[] = [];
  readonly closed: Promise<void>;
  private constructor(readonly socket: Socket) {
    let stage = 0;
    let current: Partial<Job> = {};
    const reader = new FrameReader(() => ({ kind: 'JSI'[stage]!, cap: 128 * 1024 * 1024 }), (kind, payload) => {
      if (kind === 'J') current.header = JSON.parse(payload.toString()) as Record<string, unknown>;
      if (kind === 'S') current.script = payload;
      if (kind === 'I') {
        current.data = payload;
        const job = current as Job;
        current = {};
        const waiter = this.waiting.shift();
        if (waiter) waiter(job); else this.jobs.push(job);
      }
      stage = (stage + 1) % 3;
    });
    socket.on('data', chunk => reader.push(chunk));
    socket.on('error', () => {});
    this.closed = new Promise(resolve => socket.once('close', () => resolve()));
  }
  static connect(path: string): Promise<FakeRunner> {
    return new Promise((resolve, reject) => {
      const socket = connect(path);
      socket.once('connect', () => resolve(new FakeRunner(socket)));
      socket.once('error', reject);
    });
  }
  nextJob(): Promise<Job> {
    const job = this.jobs.shift();
    return job ? Promise.resolve(job) : new Promise(resolve => this.waiting.push(resolve));
  }
  reply(header: unknown, outputs: Buffer[] = []): void {
    this.socket.write(encodeFrame('R', Buffer.from(JSON.stringify(header))));
    for (const o of outputs) this.socket.write(encodeFrame('O', o));
  }
}

const ok = (outputs: { name: string; size: number | null }[], extra: Record<string, unknown> = {}) =>
  ({ exitCode: 0, signal: null, timedOut: false, lines: [], stderrTail: '', outputs, ...extra });
const job = (over: Partial<RunnerJob> = {}): RunnerJob => ({ input: 'model.glb', outputs: ['analysis.json'], args: ['{"a":1}'],
  timeoutSeconds: 180, threads: 2, script: Buffer.from('print(1)'), data: Buffer.from('glb bytes'), ...over });

let dir: string;
let path: string;
let host: BlenderRunnerHost | undefined;
const runners: FakeRunner[] = [];
const runner = async () => { const r = await FakeRunner.connect(path); runners.push(r); await connectedTo(host!); return r; };
async function connectedTo(h: BlenderRunnerHost) { for (let i = 0; i < 200 && !h.connected; i++) await new Promise(r => setTimeout(r, 5)); }

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'oc02-link-'));
  await chmod(dir, 0o755);
  path = join(dir, 'blender.sock');
});
afterEach(async () => {
  for (const r of runners.splice(0)) r.socket.destroy();
  await host?.close();
  host = undefined;
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe('binding the socket', () => {
  it('makes the socket connectable for the runner uid (0666) in a directory only the worker writes', async () => {
    host = await BlenderRunnerHost.listen({ socketPath: path });
    expect((await stat(path)).mode & 0o777).toBe(0o666);
  });
  it('refuses a directory that others can write to', async () => {
    await chmod(dir, 0o777);
    await expect(BlenderRunnerHost.listen({ socketPath: path })).rejects.toBeInstanceOf(BlenderInfrastructureError);
  });
  it('replaces a stale socket file but never one a live process listens on', async () => {
    const stale = createServer();
    await new Promise<void>(r => stale.listen(path, r));
    // Live: a second process (the USDZ backfill) must not take the worker's socket.
    await expect(BlenderRunnerHost.listen({ socketPath: path })).rejects.toThrow(/Another process already owns the Blender socket/);
    // Stale: the listener is gone but the file stays (as after a crash).
    (stale as unknown as { _handle: { close(): void } })._handle.close();
    host = await BlenderRunnerHost.listen({ socketPath: path });
    const r = await runner();
    expect(host.connected).toBe(true);
    r.socket.destroy();
  });
  it('refuses a path that is not a socket', async () => {
    await writeFile(path, 'x');
    await expect(BlenderRunnerHost.listen({ socketPath: path })).rejects.toThrow(/not a socket/);
  });
});

describe('a job on the runner connection', () => {
  beforeEach(async () => { host = await BlenderRunnerHost.listen({ socketPath: path, connectWaitMs: 300 }); });

  it('sends header, script and input as frames and returns the checked result', async () => {
    const r = await runner();
    const pending = host!.run(job({ outputs: ['model.glb', 'metrics.json'] }));
    const sent = await r.nextJob();
    expect(sent.header).toEqual({ input: 'model.glb', outputs: ['model.glb', 'metrics.json'], args: ['{"a":1}'], timeoutSeconds: 180, threads: 2 });
    expect(sent.script.toString()).toBe('print(1)');
    expect(sent.data.toString()).toBe('glb bytes');
    r.reply(ok([{ name: 'model.glb', size: 3 }, { name: 'metrics.json', size: 2 }], { lines: ['KEYIF_X 1'], stderrTail: 'w' }),
      [Buffer.from('glb'), Buffer.from('{}')]);
    const result = await pending;
    expect(result).toMatchObject({ exitCode: 0, signal: null, timedOut: false, lines: ['KEYIF_X 1'], stderrTail: 'w' });
    expect([...result.outputs]).toEqual([['model.glb', Buffer.from('glb')], ['metrics.json', Buffer.from('{}')]]);
    // Two jobs in a row on the same connection.
    const second = host!.run(job());
    await r.nextJob();
    r.reply(ok([{ name: 'analysis.json', size: null }]));
    expect((await second).outputs.get('analysis.json')).toBeNull();
  });

  it('returns Blender failures as results (the caller turns them into the usual errors)', async () => {
    const r = await runner();
    const pending = host!.run(job());
    await r.nextJob();
    r.reply({ exitCode: null, signal: 'SIGKILL', timedOut: true, lines: [], stderrTail: 'killed', outputs: [] });
    expect(await pending).toMatchObject({ timedOut: true, signal: 'SIGKILL', exitCode: null });
  });

  it('closes the connection on abort', async () => {
    const r = await runner();
    const controller = new AbortController();
    const pending = host!.run(job(), controller.signal);
    await r.nextJob();
    controller.abort(new Error('deadline'));
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await r.closed;
  });

  it('after an abort, the next job waits for the runner to reconnect instead of using the closed connection', async () => {
    const r = await runner();
    const controller = new AbortController();
    const first = host!.run(job(), controller.signal);
    await r.nextJob();
    controller.abort();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    const next = host!.run(job());
    await r.closed;
    const again = await FakeRunner.connect(path);
    runners.push(again);
    await again.nextJob();
    again.reply(ok([{ name: 'analysis.json', size: 2 }]), [Buffer.from('{}')]);
    await expect(next).resolves.toBeTruthy();
  });

  it('refuses a second connection while the runner is connected', async () => {
    const first = await runner();
    const second = await FakeRunner.connect(path);
    runners.push(second);
    await second.closed;
    expect(first.socket.destroyed).toBe(false);
    const pending = host!.run(job());
    await first.nextJob();
    first.reply(ok([{ name: 'analysis.json', size: 2 }]), [Buffer.from('{}')]);
    await expect(pending).resolves.toBeTruthy();
  });

  it('fails with BlenderInfrastructureError when no runner connects within the wait', async () => {
    await expect(host!.run(job())).rejects.toBeInstanceOf(BlenderInfrastructureError);
  });

  it('waits for a runner that connects late', async () => {
    const pending = host!.run(job());
    const r = await FakeRunner.connect(path);
    runners.push(r);
    await r.nextJob();
    r.reply(ok([{ name: 'analysis.json', size: 2 }]), [Buffer.from('{}')]);
    await expect(pending).resolves.toBeTruthy();
  });

  it('fails with BlenderInfrastructureError when the connection is lost mid-job', async () => {
    const r = await runner();
    const pending = host!.run(job());
    await r.nextJob();
    r.socket.destroy();
    await expect(pending).rejects.toThrow(BlenderInfrastructureError);
    await expect(pending).rejects.toThrow(/connection lost/);
  });

  it('drops a runner that sends data between jobs', async () => {
    const r = await runner();
    r.socket.write('garbage');
    await r.closed;
    expect(host!.connected).toBe(false);
  });

  it('refuses an oversized frame from its length alone, without allocating it', async () => {
    const allocations = vi.spyOn(Buffer, 'allocUnsafe');
    const r = await runner();
    const pending = host!.run(job());
    await r.nextJob();
    const head = Buffer.alloc(5);
    head.write('R');
    head.writeUInt32BE(0xffffffff, 1);
    r.socket.write(head);
    await expect(pending).rejects.toThrow(/length of 4294967295 bytes, refused/);
    expect(allocations.mock.calls.every(([size]) => size <= RUNNER_LIMITS.resultHeaderBytes)).toBe(true);
    await r.closed;
  });

  const hostile: [string, unknown, Buffer[]?][] = [
    ['not JSON', 'x'],
    ['an extra field', { ...ok([{ name: 'analysis.json', size: 2 }]), env: {} }],
    ['a string exit code', { ...ok([]), exitCode: '0' }],
    ['a made-up signal', { ...ok([]), exitCode: null, signal: 'rm -rf' }],
    ['too many lines', ok([{ name: 'analysis.json', size: null }], { lines: Array(65).fill('KEYIF_') })],
    ['a line too long', ok([{ name: 'analysis.json', size: null }], { lines: ['K'.repeat(1025)] })],
    ['a stderr tail too long', ok([{ name: 'analysis.json', size: null }], { stderrTail: 'e'.repeat(4097) })],
    ['too many outputs', ok([{ name: 'analysis.json', size: null }, { name: 'model.glb', size: null }])],
    ['an output not asked for', ok([{ name: 'model.glb', size: 2 }])],
    ['an output above its cap', ok([{ name: 'analysis.json', size: 2 * 1024 * 1024 + 1 }])],
    ['a negative size', ok([{ name: 'analysis.json', size: -1 }])],
    ['outputs of a failed run', { ...ok([{ name: 'analysis.json', size: 2 }]), exitCode: 1 }],
    ['an output frame of the wrong length', ok([{ name: 'analysis.json', size: 2 }]), [Buffer.from('{}x')]],
  ];
  it.each(hostile)('refuses a reply with %s and closes the connection', async (_what, header, outputs) => {
    const r = await runner();
    const pending = host!.run(job());
    await r.nextJob();
    if (typeof header === 'string') r.socket.write(encodeFrame('R', Buffer.from(header)));
    else r.reply(header, outputs);
    await expect(pending).rejects.toBeInstanceOf(BlenderInfrastructureError);
    await r.closed;
  });

  it('refuses outputs above the total cap before reading them', async () => {
    const r = await runner();
    const pending = host!.run(job({ input: 'model.usdz', outputs: ['model.glb', 'model.usdz'] }));
    await r.nextJob();
    r.reply(ok([{ name: 'model.glb', size: 40 * 1024 * 1024 }, { name: 'model.usdz', size: 40 * 1024 * 1024 }]));
    await expect(pending).rejects.toThrow(/total byte cap/);
  });

  it('refuses a wrong frame kind and bytes after a complete reply', async () => {
    const r = await runner();
    const pending = host!.run(job());
    await r.nextJob();
    r.socket.write(encodeFrame('O', Buffer.from('{}')));
    await expect(pending).rejects.toThrow(/expected R/);
    const r2 = await runner();
    const next = host!.run(job());
    await r2.nextJob();
    r2.socket.write(Buffer.concat([encodeFrame('R', Buffer.from(JSON.stringify(ok([{ name: 'analysis.json', size: null }])))), Buffer.from('trailing')]));
    await expect(next).resolves.toBeTruthy();
    await r2.closed;
  });

  it('checks the job contract before sending anything', async () => {
    await runner();
    for (const bad of [job({ input: 'model.obj' }), job({ outputs: ['evil.txt'] }), job({ outputs: [] }), job({ args: Array(9).fill('a') }),
      job({ args: ['x'.repeat(131_072)] }), job({ timeoutSeconds: 0 }), job({ threads: 17 }), job({ data: Buffer.alloc(60 * 1024 * 1024 + 1) })]) {
      await expect(host!.run(bad)).rejects.toThrow(/Invalid Blender runner job/);
    }
  });
});
