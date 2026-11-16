import { mkdtemp, rm, stat, writeFile, chmod } from 'node:fs/promises';
import { connect, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BlenderInfrastructureError, BlenderRunnerHost, encodeFrame, FrameReader, RUNNER_LIMITS, type RunnerJob } from './runner-link.js';

interface Job { header: Record<string, unknown>; script: Buffer; data: Buffer }

/** A test value, never a real secret. */
const TOKEN = 'unit-test-token-0123456789abcdefghijklmnop';
const hello = (token: string = TOKEN) => encodeFrame('H', Buffer.from(token));

/**
 * A runner stand-in on a real Unix socket: says hello with the token (unless a test passes other first bytes, or
 * none), reads the worker's J/S/I frames and replies with whatever a test writes. `received` counts every byte the
 * worker sent to this connection.
 */
class FakeRunner {
  readonly jobs: Job[] = [];
  private waiting: ((job: Job) => void)[] = [];
  readonly closed: Promise<void>;
  received = 0;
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
    socket.on('data', chunk => { this.received += chunk.length; reader.push(chunk); });
    socket.on('error', () => {});
    this.closed = new Promise(resolve => socket.once('close', () => resolve()));
  }
  static connect(path: string, first: Buffer | null = hello()): Promise<FakeRunner> {
    return new Promise((resolve, reject) => {
      const socket = connect(path);
      socket.once('connect', () => { if (first) socket.write(first); resolve(new FakeRunner(socket)); });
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
/** A connection that is not the runner: other first bytes, or none. */
const stranger = async (first: Buffer | null) => { const r = await FakeRunner.connect(path, first); runners.push(r); return r; };
async function connectedTo(h: BlenderRunnerHost) { for (let i = 0; i < 200 && !h.connected; i++) await new Promise(r => setTimeout(r, 5)); }
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** True when the promise settles within the time. */
const within = (promise: Promise<unknown>, ms: number) => Promise.race([promise.then(() => true), sleep(ms).then(() => false)]);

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
    host = await BlenderRunnerHost.listen({ socketPath: path, token: TOKEN });
    expect((await stat(path)).mode & 0o777).toBe(0o666);
  });
  it('refuses a directory that others can write to', async () => {
    await chmod(dir, 0o777);
    await expect(BlenderRunnerHost.listen({ socketPath: path, token: TOKEN })).rejects.toBeInstanceOf(BlenderInfrastructureError);
  });
  it('replaces a stale socket file but never one a live process listens on', async () => {
    const stale = createServer();
    await new Promise<void>(r => stale.listen(path, r));
    // Live: a second process (the USDZ backfill) must not take the worker's socket.
    await expect(BlenderRunnerHost.listen({ socketPath: path, token: TOKEN })).rejects.toThrow(/Another process already owns the Blender socket/);
    // Stale: the listener is gone but the file stays (as after a crash).
    (stale as unknown as { _handle: { close(): void } })._handle.close();
    host = await BlenderRunnerHost.listen({ socketPath: path, token: TOKEN });
    const r = await runner();
    expect(host.connected).toBe(true);
    r.socket.destroy();
  });
  it('refuses a path that is not a socket', async () => {
    await writeFile(path, 'x');
    await expect(BlenderRunnerHost.listen({ socketPath: path, token: TOKEN })).rejects.toThrow(/not a socket/);
  });
  it.each([['missing', ''], ['shorter than 32 bytes', 'short-secret-value-0123456789'], ['longer than 256 bytes', 'x'.repeat(257)]])(
    'refuses to listen with a token that is %s, as a plumbing error that does not show it', async (_what, token) => {
      const error = await BlenderRunnerHost.listen({ socketPath: path, token }).then(() => null, (e: unknown) => e as Error);
      expect(error).toBeInstanceOf(BlenderInfrastructureError);
      expect(error?.message).toBe('BLENDER_RUNNER_TOKEN must be 32 to 256 bytes long');
      await expect(stat(path)).rejects.toThrow();
    });
});

describe('who is the runner', () => {
  const HELLO_MS = 150;
  const logs: string[] = [];
  beforeEach(async () => {
    logs.length = 0;
    host = await BlenderRunnerHost.listen({ socketPath: path, token: TOKEN, connectWaitMs: 400, helloTimeoutMs: HELLO_MS, log: m => logs.push(m) });
  });
  const reply = (r: FakeRunner, text: string) => r.reply(ok([{ name: 'analysis.json', size: text.length }]), [Buffer.from(text)]);
  /** What a process left behind by a hostile job would answer if it were ever handed a job. */
  const forge = (r: FakeRunner) => r.socket.on('data', () => reply(r, '{"forged":true}'));
  const wrongToken = TOKEN.slice(0, -1) + 'X';

  it('a connection is not the runner until it has said hello with the token', async () => {
    const silent = await stranger(null);
    await sleep(30);
    expect(host!.connected).toBe(false);
    const r = await runner();
    expect(host!.connected).toBe(true);
    const pending = host!.run(job());
    await r.nextJob();
    reply(r, '{}');
    expect((await pending).outputs.get('analysis.json')).toEqual(Buffer.from('{}'));
    expect(silent.received).toBe(0);
  });

  it('accepts a hello that arrives in pieces within the deadline', async () => {
    const frame = hello();
    const r = await stranger(frame.subarray(0, 3));
    await sleep(20);
    r.socket.write(frame.subarray(3, 20));
    await sleep(20);
    expect(host!.connected).toBe(false);
    r.socket.write(frame.subarray(20));
    await connectedTo(host!);
    expect(host!.connected).toBe(true);
  });

  const refused: [string, Buffer][] = [
    ['a wrong token of the same length', hello(wrongToken)],
    ['a token that only starts right', hello(TOKEN + 'x')],
    ['an empty hello', encodeFrame('H', Buffer.alloc(0))],
    ['a job result as the first frame', encodeFrame('R', Buffer.from(JSON.stringify(ok([{ name: 'analysis.json', size: null }]))))],
    ['one wrong byte', Buffer.from('J')],
    ['a hello followed by more bytes', Buffer.concat([hello(), Buffer.from('R')])],
    ['two hellos at once', Buffer.concat([hello(), hello()])],
  ];
  it.each(refused)('closes a connection that opens with %s, at once', async (_what, first) => {
    const r = await stranger(first);
    expect(await within(r.closed, HELLO_MS / 2)).toBe(true);
    expect(host!.connected).toBe(false);
    expect(r.received).toBe(0);
    expect(logs.join('\n')).not.toContain(TOKEN);
    expect(logs.join('\n')).not.toContain(wrongToken);
  });

  it('refuses an oversized hello from its length alone, before the payload arrives', async () => {
    const head = Buffer.alloc(5);
    head.write('H');
    head.writeUInt32BE(RUNNER_LIMITS.tokenBytes.max + 1, 1);
    const r = await stranger(head);
    expect(await within(r.closed, HELLO_MS / 2)).toBe(true);
    const flood = await stranger(Buffer.concat([Buffer.from('H'), Buffer.alloc(64 * 1024, 0x41)]));
    expect(await within(flood.closed, HELLO_MS / 2)).toBe(true);
    expect(host!.connected).toBe(false);
  });

  it('closes a connection that has not finished its hello by the deadline', async () => {
    const started = Date.now();
    const silent = await stranger(null);
    const stalling = await stranger(hello().subarray(0, 12));
    expect(await within(Promise.all([silent.closed, stalling.closed]), HELLO_MS * 4)).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(HELLO_MS - 20);
    expect(host!.connected).toBe(false);
    expect(silent.received + stalling.received).toBe(0);
  });

  it('reads a hello that arrived while the worker was busy before it applies the deadline', async () => {
    const r = await FakeRunner.connect(path);
    runners.push(r);
    // The event loop is held past the deadline with the hello already in the socket (the worker does mesh work on this thread).
    const until = Date.now() + HELLO_MS * 2;
    while (Date.now() < until) { /* busy */ }
    await connectedTo(host!);
    expect(host!.connected).toBe(true);
    expect(r.socket.destroyed).toBe(false);
  });

  it('keeps at most eight connections waiting to say hello and closes any further one at once', async () => {
    expect(RUNNER_LIMITS.pendingConnections).toBe(8);
    const waiting = await Promise.all(Array.from({ length: 8 }, () => stranger(null)));
    await sleep(20);
    const extras = await Promise.all(Array.from({ length: 20 }, () => stranger(null)));
    // Long before the hello deadline, which is what frees the eight.
    expect(await within(Promise.all(extras.map(e => e.closed)), HELLO_MS / 3)).toBe(true);
    expect(waiting.every(w => !w.socket.destroyed)).toBe(true);
    expect(await within(Promise.all(waiting.map(w => w.closed)), HELLO_MS * 4)).toBe(true);
    // Once they are gone the runner gets in.
    const r = await runner();
    expect(host!.connected).toBe(true);
    r.socket.destroy();
  });

  it('after a cancelled job, connectors that get in first without the token never see the next job', async () => {
    const r = await runner();
    const controller = new AbortController();
    const first = host!.run(job(), controller.signal);
    await r.nextJob();
    controller.abort(new Error('worker cancels the job'));
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    await r.closed;
    expect(host!.connected).toBe(false);
    // The cancelled job left processes behind; they connect before the real runner has killed them and reconnected.
    const silent = await stranger(null);
    const wrong = await stranger(hello(wrongToken));
    const stalling = await stranger(hello().subarray(0, 9));
    const guessing = await stranger(encodeFrame('R', Buffer.from(JSON.stringify(ok([{ name: 'analysis.json', size: 15 }])))));
    for (const hostile of [silent, wrong, stalling, guessing]) forge(hostile);
    // The next job is queued at once, as convert.ts queues it behind the cancelled one.
    const next = host!.run(job({ data: Buffer.from('the next vendor\'s model') }));
    await sleep(60);
    expect(host!.connected).toBe(false);
    expect([silent, wrong, stalling, guessing].map(h => h.received)).toEqual([0, 0, 0, 0]);
    const real = await runner();
    expect((await real.nextJob()).data.toString()).toBe('the next vendor\'s model');
    reply(real, '{"honest":true}');
    expect((await next).outputs.get('analysis.json')?.toString()).toBe('{"honest":true}');
    await Promise.all([silent, wrong, stalling, guessing].map(h => h.closed));
    expect([silent, wrong, stalling, guessing].map(h => [h.received, h.jobs.length])).toEqual([[0, 0], [0, 0], [0, 0], [0, 0]]);
  });

  it('needs the hello again after a reconnect', async () => {
    const r = await runner();
    r.socket.destroy();
    await r.closed;
    for (let i = 0; i < 100 && host!.connected; i++) await sleep(5);
    expect(host!.connected).toBe(false);
    const again = await stranger(null);
    forge(again);
    const pending = host!.run(job());
    await expect(pending).rejects.toThrow(/No Blender runner connected/);
    expect(again.received).toBe(0);
    expect(host!.connected).toBe(false);
  });

  it('replaces an idle held connection when the runner proves itself again', async () => {
    const stale = await runner();
    const fresh = await FakeRunner.connect(path);
    runners.push(fresh);
    await stale.closed;
    expect(host!.connected).toBe(true);
    const pending = host!.run(job());
    await fresh.nextJob();
    reply(fresh, '{}');
    await expect(pending).resolves.toBeTruthy();
    expect(stale.received).toBe(0);
  });

  it('during a job, closes a second authenticated connection and leaves the job alone', async () => {
    const held = await runner();
    const pending = host!.run(job());
    await held.nextJob();
    const second = await FakeRunner.connect(path);
    runners.push(second);
    expect(await within(second.closed, HELLO_MS / 2)).toBe(true);
    expect(second.received).toBe(0);
    expect(held.socket.destroyed).toBe(false);
    reply(held, '{"from":"held"}');
    expect((await pending).outputs.get('analysis.json')?.toString()).toBe('{"from":"held"}');
  });

  it('does not log every refused connection', async () => {
    for (let i = 0; i < 30; i++) await (await stranger(Buffer.from('J'))).closed;
    expect(logs.filter(l => l.includes('refused')).length).toBe(1);
  });
});

describe('a job on the runner connection', () => {
  beforeEach(async () => { host = await BlenderRunnerHost.listen({ socketPath: path, token: TOKEN, connectWaitMs: 300, helloTimeoutMs: 150 }); });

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

  it('refuses a second connection without the token while the runner is connected', async () => {
    const first = await runner();
    const second = await stranger(null);
    await second.closed;
    expect(second.received).toBe(0);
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
