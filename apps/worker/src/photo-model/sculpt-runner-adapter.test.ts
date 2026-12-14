/**
 * OC-17 part B2: the worker's side of the sculpt sidecar against a scripted stand-in on a real Unix socket. The sidecar runs
 * model-written code, so every way it can answer wrongly is a `SculptUnavailableError`, never a result. The real sidecar:
 * `test/sculpt-runner.docker-check.ts` (infra/docker/sculpt-it.sh).
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FORMA_BINARY_SHA256 } from './sculpt-local.js';
import { SIDECAR_LIMITS, SidecarSculptRunner, checkHello, encodeFrame, parseResultHeader } from './sculpt-runner-adapter.js';
import { SCULPT_INPUT_MAX_BYTES, SCULPT_LIMITS, SculptUnavailableError, type SculptJob } from './sculpt-types.js';

const TOKEN = 'unit-test-token-0123456789abcdefghijklmnop';
const HELLO = { protocol: 1, forma: { version: '0.4.6', sha256: FORMA_BINARY_SHA256 }, python: '3.11.2' };
const json = (value: unknown): Buffer => Buffer.from(JSON.stringify(value));
const glb = (): Buffer => {
  const bytes = Buffer.alloc(32);
  bytes.write('glTF', 0, 'latin1');
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(32, 8);
  return bytes;
};
const png = (side: number): Buffer => {
  const bytes = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'latin1');
  bytes.writeUInt32BE(side, 16);
  bytes.writeUInt32BE(side, 20);
  return bytes;
};

/** What the stand-in does once it has read the worker's hello (and, if it answers, the step). */
type Script = (socket: Socket, got: { hello: Buffer; header?: Record<string, unknown>; input?: Buffer }) => void;

let dir: string;
let path: string;
let server: Server;
let script: Script;
let connections: number;
let firstBytes: Buffer[];

/** Reads frames off the socket for the stand-in: H, then J and S. */
function serve(socket: Socket): void {
  connections += 1;
  let buffer = Buffer.alloc(0);
  const got: { hello?: Buffer; header?: Record<string, unknown>; input?: Buffer } = {};
  let first = true;
  socket.on('data', (chunk: Buffer) => {
    if (first) { firstBytes.push(Buffer.from(chunk)); first = false; }
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 5 && buffer.length >= 5 + buffer.readUInt32BE(1)) {
      const kind = String.fromCharCode(buffer[0]!);
      const payload = buffer.subarray(5, 5 + buffer.readUInt32BE(1));
      buffer = buffer.subarray(5 + payload.length);
      if (kind === 'H') { got.hello = Buffer.from(payload); script(socket, { hello: got.hello }); }
      if (kind === 'J') got.header = JSON.parse(payload.toString()) as Record<string, unknown>;
      if (kind === 'S') { got.input = Buffer.from(payload); script(socket, { hello: got.hello!, header: got.header!, input: got.input }); }
    }
  });
  socket.on('error', () => { /* the worker closed it */ });
}

/** The well-behaved sidecar: hello answer, then the result of the step (stdout `out`, and `file`). */
const answer = (result: Record<string, unknown>, outputs: Buffer[], hello: unknown = HELLO): Script => (socket, got) => {
  if (!got.input) { socket.write(encodeFrame('V', json(hello))); return; }
  socket.write(Buffer.concat([encodeFrame('R', json(result)), ...outputs.map((output) => encodeFrame('O', output))]));
  socket.end();
};
const ok = (stdout: string, file?: Buffer): Script => answer({ exit: 0, killed: null, stdout: Buffer.byteLength(stdout), file: file ? file.length : null, stderrTail: '' }, file ? [Buffer.from(stdout), file] : [Buffer.from(stdout)]);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sc-'));
  path = join(dir, 's.sock');
  connections = 0;
  firstBytes = [];
  script = ok('a = box(1,1,1)\n');
  server = createServer(serve);
  await new Promise<void>((resolvePromise) => server.listen(path, resolvePromise));
});
afterEach(async () => {
  await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
  rmSync(dir, { recursive: true, force: true });
});

const never = new AbortController().signal;
const runner = (options: { helloTimeoutMs?: number; marginMs?: number } = {}) => new SidecarSculptRunner({ socketPath: path, token: TOKEN, ...options });
const PY: SculptJob = { kind: 'python', code: 'print("a = box(1,1,1)")' };

describe('a step', () => {
  it('sends the token first, then the step; the result is handed on', async () => {
    const result = await runner().run(PY, never);
    expect(result).toEqual({ exit: 0, killed: null, stdout: Buffer.from('a = box(1,1,1)\n'), stderrTail: '', files: {} });
    // The first bytes on the wire are the hello with the token, and nothing of the step.
    expect(firstBytes[0]!.subarray(0, 5 + TOKEN.length)).toEqual(encodeFrame('H', Buffer.from(TOKEN)));
  });

  it('asks for the kind\'s wall limit and only a closed-list view', async () => {
    let seen: Record<string, unknown> | undefined;
    script = (socket, got) => { if (got.header) seen = got.header; ok('', png(768))(socket, got); };
    const result = await runner().run({ kind: 'render', script: 'a = box(1,1,1)', view: 'iso' }, never);
    expect(seen).toEqual({ kind: 'render', view: 'iso', wallMs: SCULPT_LIMITS.render.wallMs });
    expect(result.files.png).toEqual(png(768));
    await expect(runner().run({ kind: 'render', script: 'x', view: 'top' as never }, never)).rejects.toBeInstanceOf(RangeError);
    await expect(runner().run({ kind: 'python', code: 'x'.repeat(SCULPT_INPUT_MAX_BYTES + 1) }, never)).rejects.toBeInstanceOf(RangeError);
  });

  it('hands on a GLB of an eval only when it is one, and a PNG only at 768 x 768', async () => {
    script = ok('{}', glb());
    expect((await runner().run({ kind: 'eval', script: 'a = box(1,1,1)' }, never)).files).toEqual({ glb: glb() });
    const broken = glb();
    broken.writeUInt32LE(31, 8);
    script = ok('{}', broken);
    expect((await runner().run({ kind: 'eval', script: 'a = box(1,1,1)' }, never)).files).toEqual({});
    script = ok('', png(512));
    expect((await runner().run({ kind: 'render', script: 'a', view: 'front' }, never)).files).toEqual({});
  });

  it('a step the sidecar killed is a result with no output', async () => {
    script = answer({ exit: null, killed: 'TIMEOUT', stdout: 0, file: null, stderrTail: 'late' }, []);
    expect(await runner().run(PY, never)).toEqual({ exit: null, killed: 'TIMEOUT', stdout: Buffer.alloc(0), stderrTail: 'late', files: {} });
  });

  it('steps take turns, and the second step\'s clock (onStart) begins when the sidecar answers its hello', async () => {
    const order: string[] = [];
    script = (socket, got) => {
      if (!got.input) { order.push('hello'); socket.write(encodeFrame('V', json(HELLO))); return; }
      order.push('step');
      setTimeout(() => ok('done')(socket, got), 200);
    };
    const mine = runner();
    await Promise.all([0, 1].map((index) => mine.run(PY, never, () => order.push(`start${index}`))));
    expect(order).toEqual(['hello', 'start0', 'step', 'hello', 'start1', 'step']);
  });

  it('the caller\'s stop closes the connection and rejects with its reason; a stop before the turn connects nothing', async () => {
    script = (socket, got) => { if (!got.input) socket.write(encodeFrame('V', json(HELLO))); };
    const stop = new AbortController();
    const reason = new Error('budget');
    setTimeout(() => stop.abort(reason), 100);
    await expect(runner().run(PY, stop.signal)).rejects.toBe(reason);
    const before = connections;
    const stopped = new AbortController();
    stopped.abort(new Error('already'));
    await expect(runner().run(PY, stopped.signal)).rejects.toThrow('already');
    expect(connections).toBe(before);
  });
});

describe('a sidecar that is not there, or not to be trusted, is SCULPT_UNAVAILABLE', () => {
  const unavailable = async (make: Script, job: SculptJob = PY, options = {}) => {
    script = make;
    const error = await runner(options).run(job, never).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(SculptUnavailableError);
    return (error as Error).message;
  };

  it('no socket, a closed connection, silence', async () => {
    await expect(new SidecarSculptRunner({ socketPath: join(dir, 'none.sock'), token: TOKEN }).run(PY, never)).rejects.toBeInstanceOf(SculptUnavailableError);
    expect(await unavailable((socket) => socket.destroy())).toBe('the sidecar refused the connection');
    expect(await unavailable(() => {}, PY, { helloTimeoutMs: 200 })).toBe('the sidecar did not answer the hello in time');
    expect(await unavailable((socket, got) => { if (!got.input) socket.write(encodeFrame('V', json(HELLO))); }, PY, { marginMs: -SCULPT_LIMITS.python.wallMs + 200 }))
      .toBe('the sidecar did not answer in time');
    expect(await unavailable((socket, got) => { if (!got.input) socket.write(encodeFrame('V', json(HELLO))); else socket.end(); })).toBe('the sidecar closed the connection before its answer');
  });

  it('a hello answer that names another forma, another protocol, or is not one', async () => {
    expect(await unavailable(answer({}, [], { ...HELLO, forma: { version: '0.4.6', sha256: '0'.repeat(64) } }))).toBe('the forma binary is not the pinned one');
    expect(await unavailable(answer({}, [], { ...HELLO, forma: { version: '0.4.7', sha256: FORMA_BINARY_SHA256 } }))).toBe('the forma binary is not the pinned one');
    expect(await unavailable(answer({}, [], { ...HELLO, protocol: 2 }))).toBe('the sidecar speaks another protocol');
    expect(await unavailable(answer({}, [], { ...HELLO, extra: 1 }))).toBe('the sidecar\'s hello is not one');
    expect(await unavailable((socket) => socket.write(encodeFrame('V', Buffer.alloc(SIDECAR_LIMITS.helloBytes + 1))))).toBe('the sidecar sent a frame of a refused length');
    expect(await unavailable((socket) => socket.write(encodeFrame('R', json({})))))
      .toBe('the sidecar sent a frame out of order');
  });

  const base = { exit: 0, killed: null, stdout: 2, file: null, stderrTail: '' };
  it.each([
    ['an extra field', { ...base, more: 1 }, [Buffer.from('ab')]],
    ['a missing field', { exit: 0, killed: null, stdout: 2, file: null }, [Buffer.from('ab')]],
    ['an unknown kill', { ...base, exit: null, killed: 'OOPS', stdout: 0 }, []],
    ['a killed step with output', { ...base, exit: null, killed: 'TIMEOUT' }, [Buffer.from('ab')]],
    ['a killed step with an exit code', { ...base, exit: 1, killed: 'RLIMIT', stdout: 0 }, []],
    ['no exit code without a kill', { ...base, exit: null }, [Buffer.from('ab')]],
    ['an exit code out of range', { ...base, exit: 256 }, [Buffer.from('ab')]],
    ['stdout over the kind\'s cap', { ...base, stdout: SCULPT_LIMITS.python.stdoutBytes + 1 }, []],
    ['a file for a python step', { ...base, file: 2 }, [Buffer.from('ab'), Buffer.from('cd')]],
    ['an O frame shorter than declared', { ...base, stdout: 3 }, [Buffer.from('ab')]],
    ['an O frame longer than declared', base, [Buffer.from('abc')]],
    ['a stderr tail over its cap', { ...base, stderrTail: 'x'.repeat(64 * 1024 + 1) }, [Buffer.from('ab')]],
  ])('a result with %s', async (_what, result, outputs) => {
    script = (socket, got) => {
      if (!got.input) { socket.write(encodeFrame('V', json(HELLO))); return; }
      socket.write(Buffer.concat([encodeFrame('R', json(result)), ...outputs.map((output) => encodeFrame('O', output))]));
      // Kept open: a short frame must not wait for the margin.
      setTimeout(() => socket.end(), 50);
    };
    await expect(runner().run(PY, never)).rejects.toBeInstanceOf(SculptUnavailableError);
  });

  it('a file over its kind\'s cap', async () => {
    expect(parseResultHeader(json({ exit: 0, killed: null, stdout: 0, file: 16 * 1024 * 1024 + 1, stderrTail: '' }), 'eval')).toBeNull();
    expect(parseResultHeader(json({ exit: 0, killed: null, stdout: 0, file: 2 * 1024 * 1024 + 1, stderrTail: '' }), 'render')).toBeNull();
    expect(parseResultHeader(json({ exit: 0, killed: null, stdout: 0, file: 16 * 1024 * 1024, stderrTail: '' }), 'eval')).not.toBeNull();
    expect(checkHello(json(HELLO))).toBeNull();
  });

  it('a token that is not 32 to 256 bytes never reaches the socket', async () => {
    for (const token of ['short', 'x'.repeat(257)]) {
      await expect(new SidecarSculptRunner({ socketPath: path, token }).run(PY, never)).rejects.toBeInstanceOf(SculptUnavailableError);
      await expect(new SidecarSculptRunner({ socketPath: path, token }).prepare()).rejects.toBeInstanceOf(SculptUnavailableError);
    }
    await expect(new SidecarSculptRunner({ socketPath: 'relative.sock', token: TOKEN }).run(PY, never)).rejects.toBeInstanceOf(SculptUnavailableError);
    expect(connections).toBe(0);
  });

  it('the boot check builds the test model through the sidecar', async () => {
    script = ok('{}', glb());
    await expect(runner().prepare()).resolves.toBeUndefined();
    script = ok('{}');
    await expect(runner().prepare()).rejects.toThrow('the sidecar did not build its test model');
  });
});

describe('the sidecar\'s own limits', () => {
  const runnerFile = readFileSync(fileURLToPath(new URL('../../../../infra/docker/sculpt-runner.py', import.meta.url)), 'utf8');
  it('are spec §8\'s table, the same as SCULPT_LIMITS', () => {
    const MIB = 1024 * 1024;
    const row = (kind: string) => new RegExp(`'${kind}': \\{'wall': (\\d+), 'cpu': (\\d+), 'address': (\\d+) \\* MIB, 'fsize': (\\d+) \\* MIB, 'stdout': (\\d+) \\* (KIB|MIB)`).exec(runnerFile.replace(/\n\s+/g, ' '));
    for (const kind of ['python', 'eval', 'render'] as const) {
      const match = row(kind);
      expect(match, kind).not.toBeNull();
      const [wall, cpu, address, fsize, stdout] = match!.slice(1, 6).map(Number);
      const stdoutUnit = match![6] === 'MIB' ? MIB : 1024;
      expect({ wallMs: wall! * 1000, cpuSeconds: cpu, addressSpaceBytes: address! * MIB, fileSizeBytes: fsize! * MIB, stdoutBytes: stdout! * stdoutUnit }).toEqual(SCULPT_LIMITS[kind]);
    }
  });
  it('pin the same forma, and the same caps for the input, the stderr tail, the token and the files', () => {
    expect(runnerFile).toContain(`FORMA_SHA256 = '${FORMA_BINARY_SHA256}'`);
    expect(runnerFile).toContain(`INPUT_CAP = ${SCULPT_INPUT_MAX_BYTES / 1024} * KIB`);
    expect(runnerFile).toContain('STDERR_CAP = 64 * KIB');
    expect(runnerFile).toContain(`TOKEN_MIN = ${SIDECAR_LIMITS.tokenBytes.min}`);
    expect(runnerFile).toContain(`TOKEN_MAX = ${SIDECAR_LIMITS.tokenBytes.max}`);
    expect(runnerFile.replace(/\n\s+/g, ' ')).toContain("'file': ('out.glb', 16 * MIB)");
    expect(runnerFile.replace(/\n\s+/g, ' ')).toContain("'file': ('out.png', 2 * MIB)");
  });
});
