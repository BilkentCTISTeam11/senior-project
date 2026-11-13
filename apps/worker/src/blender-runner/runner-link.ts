/**
 * OC-02: the worker's side of the Blender runner socket (`BLENDER_MODE=runner`).
 *
 * The worker listens on a Unix socket; the runner (infra/docker/blender-runner.py, in the locked-down `blender`
 * container) connects and runs one job at a time. Only one runner connection is kept; every other connection is
 * closed at once. Frames in both directions are `kind (1 ASCII byte) | length (uint32 BE) | payload`, and every
 * length is checked against the cap of the frame expected next before a byte of it is buffered. The runner is less
 * trusted than the worker (it runs Blender on uploads), so everything read from it is bounded and typed here.
 *
 * Node built-ins only and erasable TypeScript only, no relative imports: infra/docker/blender-runner-it.sh runs this
 * file with plain Node (type stripping) in a container on the socket volume.
 */
import { chmod, lstat, unlink } from 'node:fs/promises';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { dirname } from 'node:path';

/** Plumbing, not Blender's verdict: no runner, a lost connection, a frame that cannot be read. Never a ConversionError. */
export class BlenderInfrastructureError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'BlenderInfrastructureError';
  }
}

export const RUNNER_INPUTS = ['model.glb', 'model.fbx', 'model.usdz'] as const;
export const RUNNER_OUTPUTS = ['model.glb', 'model.usdz', 'analysis.json', 'metrics.json', 'front.png', 'back.png', 'left.png', 'right.png', 'top.png', 'bottom.png'] as const;
export const RUNNER_LIMITS = {
  maxArgs: 8,
  /** Linux refuses a longer single argument; the other modes have the same limit. */
  argBytes: 131_071,
  /** 64 kB for the header plus its args (each up to argBytes, doubled for JSON escaping); see blender-runner.py. */
  jobHeaderBytes: 64 * 1024 + 2 * 8 * 131_071,
  scriptBytes: 1024 * 1024,
  inputBytes: 60 * 1024 * 1024,
  /** 64 lines of 1 kB and a 4 kB stderr tail, JSON-escaped (at most 6 bytes per character). */
  resultHeaderBytes: 512 * 1024,
  totalOutputBytes: 70 * 1024 * 1024,
  lines: 64,
  lineChars: 1024,
  stderrChars: 4096,
  timeoutSeconds: { min: 1, max: 600 },
  threads: { min: 1, max: 16 },
} as const;

/** The same caps as the other modes apply to each output. */
export function runnerOutputCap(name: string): number {
  return name.endsWith('.json') ? 2 * 1024 * 1024 : name.endsWith('.png') ? 1024 * 1024 : 60 * 1024 * 1024;
}

export interface RunnerJob {
  input: string;
  outputs: readonly string[];
  args: readonly string[];
  timeoutSeconds: number;
  threads: number;
  script: Buffer;
  data: Buffer;
}

export interface RunnerResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  lines: string[];
  stderrTail: string;
  /** For a run that exited 0: every requested output, with its bytes or null when the runner refused it. */
  outputs: Map<string, Buffer | null>;
}

export interface RunnerHostOptions {
  socketPath: string;
  /** How long a job waits for a runner to be connected. */
  connectWaitMs?: number;
  /** Added to the job's own timeout for transfer and teardown before the worker gives up on the runner. */
  jobMarginMs?: number;
  log?: (message: string) => void;
}

const HEAD = 5;

export function encodeFrame(kind: string, payload: Buffer): Buffer {
  const head = Buffer.alloc(HEAD);
  head.write(kind, 0, 1, 'ascii');
  head.writeUInt32BE(payload.length, 1);
  return Buffer.concat([head, payload]);
}

/** What the reader accepts next: a frame kind and the exact size or the cap of its payload. */
interface Expect { kind: string; cap: number; exact?: number }

/**
 * Incremental frame reader. `expect()` names the next frame; a wrong kind or a length above the cap is an error
 * before anything is allocated, and a payload buffer is only ever allocated with the checked length.
 */
export class FrameReader {
  private head = Buffer.alloc(HEAD);
  private headFill = 0;
  private body: Buffer | null = null;
  private bodyFill = 0;
  private kind = '';
  private readonly expect: () => Expect | null;
  private readonly onFrame: (kind: string, payload: Buffer) => void;

  constructor(expect: () => Expect | null, onFrame: (kind: string, payload: Buffer) => void) {
    this.expect = expect;
    this.onFrame = onFrame;
  }

  push(chunk: Buffer): void {
    let offset = 0;
    while (offset < chunk.length) {
      if (this.body === null) {
        const take = Math.min(HEAD - this.headFill, chunk.length - offset);
        chunk.copy(this.head, this.headFill, offset, offset + take);
        this.headFill += take;
        offset += take;
        if (this.headFill < HEAD) return;
        const next = this.expect();
        this.kind = String.fromCharCode(this.head[0]!);
        const length = this.head.readUInt32BE(1);
        if (!next) throw new BlenderInfrastructureError('Blender runner sent an unexpected frame');
        if (this.kind !== next.kind) throw new BlenderInfrastructureError(`Blender runner sent frame ${JSON.stringify(this.kind)}, expected ${next.kind}`);
        if (length > next.cap || (next.exact !== undefined && length !== next.exact)) {
          throw new BlenderInfrastructureError(`Blender runner frame ${next.kind} has a length of ${length} bytes, refused`);
        }
        this.headFill = 0;
        this.body = Buffer.allocUnsafe(length);
        this.bodyFill = 0;
      }
      const take = Math.min(this.body.length - this.bodyFill, chunk.length - offset);
      chunk.copy(this.body, this.bodyFill, offset, offset + take);
      this.bodyFill += take;
      offset += take;
      if (this.bodyFill === this.body.length) {
        const payload = this.body;
        this.body = null;
        this.onFrame(this.kind, payload);
      }
    }
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);
const sameKeys = (value: Record<string, unknown>, keys: readonly string[]) => {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(value, k));
};

interface ResultHeader {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  lines: string[];
  stderrTail: string;
  outputs: { name: string; size: number | null }[];
}

/** The runner's result header, typed field by field against the job that was sent. */
export function parseResultHeader(payload: Buffer, requested: readonly string[]): ResultHeader {
  const bad = (what: string) => new BlenderInfrastructureError(`Blender runner result header refused: ${what}`);
  let value: unknown;
  try { value = JSON.parse(payload.toString('utf8')); } catch { throw bad('not JSON'); }
  if (!isRecord(value) || !sameKeys(value, ['exitCode', 'signal', 'timedOut', 'lines', 'stderrTail', 'outputs'])) throw bad('fields');
  const { exitCode, signal, timedOut, lines, stderrTail, outputs } = value;
  if (exitCode !== null && !(isInt(exitCode) && exitCode >= 0 && exitCode <= 255)) throw bad('exitCode');
  if (signal !== null && !(typeof signal === 'string' && /^SIG[A-Z0-9]{1,12}$/.test(signal))) throw bad('signal');
  if (typeof timedOut !== 'boolean') throw bad('timedOut');
  if (!Array.isArray(lines) || lines.length > RUNNER_LIMITS.lines
    || !lines.every(l => typeof l === 'string' && l.length <= RUNNER_LIMITS.lineChars)) throw bad('lines');
  if (typeof stderrTail !== 'string' || stderrTail.length > RUNNER_LIMITS.stderrChars) throw bad('stderrTail');
  if (!Array.isArray(outputs)) throw bad('outputs');
  const succeeded = exitCode === 0 && signal === null && !timedOut;
  if (!succeeded && outputs.length !== 0) throw bad('outputs of a failed run');
  if (succeeded && outputs.length !== requested.length) throw bad('outputs do not match the job');
  let total = 0;
  const typed = outputs.map((o: unknown, i) => {
    if (!isRecord(o) || !sameKeys(o, ['name', 'size']) || o.name !== requested[i]) throw bad('output name');
    const size = o.size;
    if (size !== null && !(isInt(size) && size >= 0 && size <= runnerOutputCap(requested[i]!))) throw bad('output size');
    total += size ?? 0;
    return { name: requested[i]!, size: size as number | null };
  });
  if (total > RUNNER_LIMITS.totalOutputBytes) throw bad('outputs exceed the total byte cap');
  return { exitCode: exitCode as number | null, signal: signal as string | null, timedOut, lines: lines as string[], stderrTail, outputs: typed };
}

/** The job's own contract, checked before anything is sent (a breach is a programming error, not plumbing). */
export function assertRunnerJob(job: RunnerJob): void {
  const fail = (what: string) => { throw new Error(`Invalid Blender runner job: ${what}`); };
  if (!(RUNNER_INPUTS as readonly string[]).includes(job.input)) fail('input');
  if (job.outputs.length < 1 || new Set(job.outputs).size !== job.outputs.length
    || !job.outputs.every(o => (RUNNER_OUTPUTS as readonly string[]).includes(o))) fail('outputs');
  if (job.args.length > RUNNER_LIMITS.maxArgs || !job.args.every(a => typeof a === 'string' && !a.includes('\0') && Buffer.byteLength(a) <= RUNNER_LIMITS.argBytes)) fail('args');
  const { timeoutSeconds: t, threads: n } = RUNNER_LIMITS;
  if (!isInt(job.timeoutSeconds) || job.timeoutSeconds < t.min || job.timeoutSeconds > t.max) fail('timeoutSeconds');
  if (!isInt(job.threads) || job.threads < n.min || job.threads > n.max) fail('threads');
  if (job.script.length > RUNNER_LIMITS.scriptBytes) fail('script too large');
  if (job.data.length > RUNNER_LIMITS.inputBytes) fail('input too large');
}

function abortError(signal: AbortSignal): Error {
  const error = new Error('The operation was aborted', { cause: signal.reason });
  error.name = 'AbortError';
  return error;
}

interface ActiveJob {
  data: (chunk: Buffer) => void;
  lost: () => void;
}

/** Owns the socket; one per process. */
export class BlenderRunnerHost {
  private readonly server: Server;
  private readonly options: Required<RunnerHostOptions>;
  private runner: Socket | null = null;
  private active: ActiveJob | null = null;
  private waiters = new Set<() => void>();
  private closed = false;

  private constructor(server: Server, options: RunnerHostOptions) {
    this.server = server;
    this.options = { connectWaitMs: 30_000, jobMarginMs: 120_000, log: () => {}, ...options };
    server.on('connection', socket => this.accept(socket));
  }

  /** Binds the socket. Refuses a directory others could write to, and a socket another live process listens on. */
  static async listen(options: RunnerHostOptions): Promise<BlenderRunnerHost> {
    const path = options.socketPath;
    const dir = await lstat(dirname(path)).catch((err: unknown) => {
      throw new BlenderInfrastructureError(`Blender socket directory ${dirname(path)} is missing`, { cause: err });
    });
    const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
    if (!dir.isDirectory() || (uid !== undefined && dir.uid !== uid) || (dir.mode & 0o022) !== 0) {
      throw new BlenderInfrastructureError(`Blender socket directory ${dirname(path)} must be a directory of this user that nobody else can write to`);
    }
    const server = createServer({ allowHalfOpen: false, pauseOnConnect: false });
    server.maxConnections = 8;
    try {
      await bind(server, path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw new BlenderInfrastructureError(`Blender socket ${path} could not be bound`, { cause: err });
      const existing = await lstat(path);
      if (!existing.isSocket()) throw new BlenderInfrastructureError(`${path} exists and is not a socket`);
      if (await answers(path)) {
        throw new BlenderInfrastructureError(`Another process already owns the Blender socket ${path}. In BLENDER_MODE=runner only the worker process can submit Blender jobs.`);
      }
      await unlink(path);
      await bind(server, path).catch((cause: unknown) => { throw new BlenderInfrastructureError(`Blender socket ${path} could not be bound`, { cause }); });
    }
    // The runner (another uid) must be able to connect; the directory (0755, ours) keeps it from replacing the file.
    await chmod(path, 0o666);
    return new BlenderRunnerHost(server, options);
  }

  get connected(): boolean { return this.runner !== null; }

  private accept(socket: Socket): void {
    if (this.closed || this.runner) {
      this.options.log(this.closed ? 'Blender runner connection after close refused' : 'second Blender runner connection refused');
      socket.destroy();
      return;
    }
    this.runner = socket;
    this.options.log('Blender runner connected');
    socket.on('data', chunk => {
      if (this.active) this.active.data(chunk);
      else {
        // Nothing may arrive between jobs.
        this.options.log('Blender runner sent data outside a job; connection closed');
        this.drop(socket);
      }
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      if (this.runner === socket) this.runner = null;
      this.options.log('Blender runner disconnected');
      this.active?.lost();
    });
    for (const wake of [...this.waiters]) wake();
  }

  private drop(socket: Socket): void {
    if (this.runner === socket) this.runner = null;
    socket.destroy();
  }

  private waitForRunner(signal?: AbortSignal): Promise<Socket> {
    if (this.runner?.destroyed) this.runner = null;
    if (this.runner) return Promise.resolve(this.runner);
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(wake);
        signal?.removeEventListener('abort', onAbort);
      };
      const wake = () => { if (this.runner) { done(); resolve(this.runner); } };
      const onAbort = () => { done(); reject(abortError(signal!)); };
      const timer = setTimeout(() => {
        done();
        reject(new BlenderInfrastructureError(`No Blender runner connected within ${Math.round(this.options.connectWaitMs / 1000)} s`));
      }, this.options.connectWaitMs);
      this.waiters.add(wake);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** One job on the runner connection. Callers serialise jobs (convert.ts `blenderTail`); a second concurrent call is refused. */
  async run(job: RunnerJob, signal?: AbortSignal): Promise<RunnerResult> {
    assertRunnerJob(job);
    if (this.closed) throw new BlenderInfrastructureError('Blender runner host is closed');
    if (this.active) throw new Error('A Blender runner job is already running in this process');
    signal?.throwIfAborted();
    const socket = await this.waitForRunner(signal);
    const header = Buffer.from(JSON.stringify({ input: job.input, outputs: job.outputs, args: job.args, timeoutSeconds: job.timeoutSeconds, threads: job.threads }));
    if (header.length > RUNNER_LIMITS.jobHeaderBytes) throw new Error('Invalid Blender runner job: header too large');
    return new Promise<RunnerResult>((resolve, reject) => {
      let result: ResultHeader | null = null;
      let pending: { name: string; size: number }[] = [];
      const bytes = new Map<string, Buffer | null>();
      let settled = false;
      const finish = (error: Error | null, value?: RunnerResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (this.active === active) this.active = null;
        if (error) {
          // Whatever the reason, the runner must stop this job: closing the connection is the cancel. The next job waits
          // for the runner to connect again (its 'close' event comes later; this connection must not be handed out).
          this.drop(socket);
          reject(error);
        } else resolve(value!);
      };
      const reader = new FrameReader(
        () => (result === null ? { kind: 'R', cap: RUNNER_LIMITS.resultHeaderBytes }
          : pending.length ? { kind: 'O', cap: pending[0]!.size, exact: pending[0]!.size } : null),
        (kind, payload) => {
          if (kind === 'R') {
            result = parseResultHeader(payload, job.outputs);
            for (const o of result.outputs) bytes.set(o.name, null);
            pending = result.outputs.filter((o): o is { name: string; size: number } => o.size !== null);
          } else {
            bytes.set(pending.shift()!.name, payload);
          }
          if (result && pending.length === 0) {
            finish(null, { exitCode: result.exitCode, signal: result.signal, timedOut: result.timedOut, lines: result.lines,
              stderrTail: result.stderrTail, outputs: bytes });
          }
        },
      );
      const active: ActiveJob = {
        data: chunk => {
          if (settled) { this.drop(socket); return; }
          try { reader.push(chunk); } catch (err) {
            // Bytes after a complete reply are a breach as well: the connection goes, the next job waits for a new one.
            if (settled) this.drop(socket);
            else finish(err instanceof BlenderInfrastructureError ? err : new BlenderInfrastructureError('Blender runner reply unreadable', { cause: err }));
          }
        },
        lost: () => finish(new BlenderInfrastructureError('Blender runner connection lost during a job')),
      };
      const onAbort = () => finish(abortError(signal!));
      const timer = setTimeout(() => finish(new BlenderInfrastructureError(
        `Blender runner did not answer within ${job.timeoutSeconds} s plus ${Math.round(this.options.jobMarginMs / 1000)} s`)),
      job.timeoutSeconds * 1000 + this.options.jobMarginMs);
      this.active = active;
      signal?.addEventListener('abort', onAbort, { once: true });
      if (socket.destroyed || this.runner !== socket) { active.lost(); return; }
      socket.write(encodeFrame('J', header));
      socket.write(encodeFrame('S', job.script));
      socket.write(encodeFrame('I', job.data));
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.runner?.destroy();
    await new Promise<void>(resolve => this.server.close(() => resolve()));
  }
}

function bind(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => { server.off('listening', onListening); reject(err); };
    const onListening = () => { server.off('error', onError); resolve(); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(path);
  });
}

/** True when some process accepts connections on the socket (a stale file refuses them). */
function answers(path: string): Promise<boolean> {
  return new Promise(resolve => {
    const probe = connect(path);
    const timer = setTimeout(() => { probe.destroy(); resolve(true); }, 1_000);
    probe.once('connect', () => { clearTimeout(timer); probe.destroy(); resolve(true); });
    probe.once('error', () => { clearTimeout(timer); resolve(false); });
  });
}
