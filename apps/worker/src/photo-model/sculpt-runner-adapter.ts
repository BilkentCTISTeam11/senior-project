/**
 * OC-17 part B2 (spec §8): the `runner` adapter of `SculptRunner`, the worker's side of the `sculpt` sidecar
 * (infra/docker/sculpt-runner.py, the `sculpt` service of infra/docker-compose.prod.yml). Mandatory in production.
 *
 * The channel is a Unix socket on the small tmpfs volume `sculpt-socket` (no network on either side of it). The sidecar
 * listens; its directory is 0750 for the sidecar's uid and the worker's group, so the uid the steps run under cannot reach
 * it, and only the sidecar can have bound it. One connection carries one step, and the sidecar takes one connection at a
 * time (the next waits in its backlog):
 *
 *   worker -> sidecar:  H the token (SCULPT_RUNNER_TOKEN)        -- the sidecar checks it before it reads anything else
 *   sidecar -> worker:  V {protocol, forma: {version, sha256}, python}   -- the forma sha as the sidecar hashed it just now
 *   worker -> sidecar:  J {kind, wallMs[, view]}, S the input (<= 256 KiB)
 *   sidecar -> worker:  R {exit, killed, stdout, file, stderrTail}, then O stdout and O the file (out.glb / out.png) if any
 *
 * Frames: kind (1 ASCII byte) | length (uint32 BE) | payload. The sidecar runs model-written code, so it is treated as
 * hostile: every length is checked against the cap of the frame expected next before a byte of it is buffered, the
 * result header is typed field by field against the step that was sent, the O frames must have exactly the declared
 * lengths, a killed step may carry no payload, and a file is handed on only as a GLB (magic, version, length) or a
 * 768 x 768 PNG. Anything else is `SculptUnavailableError` (the job's `SCULPT_UNAVAILABLE`): a sidecar that breaks the
 * protocol is not a sandbox to trust, whatever the step did.
 *
 * The caller's stop (its budget, the row deadline, shutdown) closes the connection; the sidecar kills the step and cleans
 * up before it accepts the next one. Steps of this process take turns (`onStart` is called when the sidecar has answered
 * the hello, so a step's clock never counts another step's time).
 *
 * Node's `net` module is used for this Unix socket only (eslint allows it in this file alone); the path must be absolute.
 */
import { connect, type Socket } from 'node:net';
import { PHOTO_MODEL_PREVIEW_VIEWS, PHOTO_MODEL_SCULPT_FILE_MAX_BYTES, PHOTO_MODEL_SCULPT_KILLS, type PhotoModelSculptKill } from '@keyif/jobs/photo-model';
import { FORMA_BINARY_SHA256, FORMA_VERSION } from './sculpt-local.js';
import { isPreviewPng } from './sculpt-report.js';
import {
  SCULPT_INPUT_MAX_BYTES, SCULPT_LIMITS, SCULPT_PREVIEW_SIZE, SCULPT_STDERR_MAX_BYTES, SculptUnavailableError,
  type SculptJob, type SculptJobKind, type SculptResult, type SculptRunner,
} from './sculpt-types.js';

export const SIDECAR_PROTOCOL = 1;
export const SIDECAR_LIMITS = {
  /** SCULPT_RUNNER_TOKEN in bytes (the sidecar's TOKEN_MIN/TOKEN_MAX). */
  tokenBytes: { min: 32, max: 256 },
  /** The V frame (a short JSON object). */
  helloBytes: 1024,
  /** The R frame: a 64 KiB stderr tail, JSON-escaped (at most 6 bytes a character), and the rest. */
  resultBytes: 6 * SCULPT_STDERR_MAX_BYTES + 1024,
} as const;

export interface SidecarSculptOptions {
  /** Absolute path of the sidecar's socket (SCULPT_SOCKET_PATH). */
  socketPath: string;
  /** SCULPT_RUNNER_TOKEN; never logged, never part of a message. */
  token: string;
  /** From connecting to the sidecar's hello answer (it may be cleaning up after the step before). */
  helloTimeoutMs?: number;
  /** Added to a step's wall limit for the transfer and the sidecar's own kill before the worker gives up on it. */
  marginMs?: number;
}

const HEAD = 5;
const DEFAULT_HELLO_MS = 20_000;
const DEFAULT_MARGIN_MS = 15_000;
const SMOKE_MS = 60_000;
const PYTHON_VERSION = /^\d{1,2}\.\d{1,3}\.\d{1,3}$/;

export function encodeFrame(kind: string, payload: Buffer): Buffer {
  const head = Buffer.alloc(HEAD);
  head.write(kind, 0, 1, 'ascii');
  head.writeUInt32BE(payload.length, 1);
  return Buffer.concat([head, payload]);
}

const fileCapOf = (kind: SculptJobKind): number =>
  kind === 'eval' ? PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['out.glb'] : kind === 'render' ? PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['front.png'] : 0;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);
const hasExactly = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));

function parseJson(payload: Buffer): unknown {
  try { return JSON.parse(payload.toString('utf8')); } catch { return undefined; }
}

const isGlb = (bytes: Buffer): boolean => bytes.length >= 20 && bytes.toString('latin1', 0, 4) === 'glTF' && bytes.readUInt32LE(4) === 2 && bytes.readUInt32LE(8) === bytes.length;

/** The V frame: the sidecar's protocol, and the forma it is about to run being the pinned one. Returns the reason it is refused, or null. */
export function checkHello(payload: Buffer): string | null {
  const value = parseJson(payload);
  if (!isRecord(value) || !hasExactly(value, ['forma', 'protocol', 'python'])) return 'the sidecar\'s hello is not one';
  if (value.protocol !== SIDECAR_PROTOCOL) return 'the sidecar speaks another protocol';
  if (typeof value.python !== 'string' || !PYTHON_VERSION.test(value.python)) return 'the sidecar\'s hello is not one';
  const forma = value.forma;
  if (!isRecord(forma) || !hasExactly(forma, ['sha256', 'version'])) return 'the sidecar\'s hello is not one';
  if (forma.sha256 !== FORMA_BINARY_SHA256 || forma.version !== FORMA_VERSION) return 'the forma binary is not the pinned one';
  return null;
}

export interface SidecarResultHeader { exit: number | null; killed: PhotoModelSculptKill | null; stdout: number; file: number | null; stderrTail: string }

/** The R frame, typed field by field against the step that was sent; null when anything is off. */
export function parseResultHeader(payload: Buffer, kind: SculptJobKind): SidecarResultHeader | null {
  const value = parseJson(payload);
  if (!isRecord(value) || !hasExactly(value, ['exit', 'file', 'killed', 'stderrTail', 'stdout'])) return null;
  const { exit, file, killed, stderrTail, stdout } = value;
  if (killed !== null && !(PHOTO_MODEL_SCULPT_KILLS as readonly unknown[]).includes(killed)) return null;
  if (typeof stderrTail !== 'string' || stderrTail.length > SCULPT_STDERR_MAX_BYTES) return null;
  if (!isInt(stdout) || stdout < 0 || stdout > SCULPT_LIMITS[kind].stdoutBytes) return null;
  if (file !== null && (kind === 'python' || !isInt(file) || file < 1 || file > fileCapOf(kind))) return null;
  if (killed !== null) {
    // A step the sidecar ended itself hands nothing on.
    if (exit !== null || stdout !== 0 || file !== null) return null;
  } else if (!isInt(exit) || exit < 0 || exit > 255) {
    return null;
  }
  return { exit: exit as number | null, killed: killed as PhotoModelSculptKill | null, stdout, file: file as number | null, stderrTail };
}

/** What the reader accepts next. */
interface Expect { kind: string; cap: number; exact?: number }

/** Incremental frame reader: a wrong kind or a length above the cap is refused before anything is allocated. */
class FrameReader {
  private head = Buffer.alloc(HEAD);
  private headFill = 0;
  private body: Buffer | null = null;
  private bodyFill = 0;
  private kind = '';

  constructor(private readonly expect: () => Expect | null, private readonly onFrame: (kind: string, payload: Buffer) => void) {}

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
        if (!next) throw new SculptUnavailableError('the sidecar sent more than its answer');
        if (this.kind !== next.kind) throw new SculptUnavailableError('the sidecar sent a frame out of order');
        if (length > next.cap || (next.exact !== undefined && length !== next.exact)) throw new SculptUnavailableError('the sidecar sent a frame of a refused length');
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

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolvePromise, reject) => {
    const onAbort = (): void => reject(signal.reason);
    if (signal.aborted) { onAbort(); return; }
    signal.addEventListener('abort', onAbort, { once: true });
    work.then((value) => { signal.removeEventListener('abort', onAbort); resolvePromise(value); },
      (error: unknown) => { signal.removeEventListener('abort', onAbort); reject(error); });
  });
}

export class SidecarSculptRunner implements SculptRunner {
  private tail: Promise<void> = Promise.resolve();
  private readonly token: Buffer;
  private readonly helloTimeoutMs: number;
  private readonly marginMs: number;

  constructor(private readonly options: SidecarSculptOptions) {
    this.token = Buffer.from(options.token, 'utf8');
    this.helloTimeoutMs = options.helloTimeoutMs ?? DEFAULT_HELLO_MS;
    this.marginMs = options.marginMs ?? DEFAULT_MARGIN_MS;
  }

  /** The boot check: the token's shape, then one trivial build through the whole sidecar (its hello checks the forma pin). */
  async prepare(signal?: AbortSignal): Promise<void> {
    if (!this.options.socketPath.startsWith('/')) throw new SculptUnavailableError('the sidecar socket must be an absolute path');
    if (this.token.length < SIDECAR_LIMITS.tokenBytes.min || this.token.length > SIDECAR_LIMITS.tokenBytes.max) throw new SculptUnavailableError('SCULPT_RUNNER_TOKEN is not set to 32 to 256 bytes');
    const stop = signal ? AbortSignal.any([signal, AbortSignal.timeout(SMOKE_MS)]) : AbortSignal.timeout(SMOKE_MS);
    const smoke = await this.run({ kind: 'eval', script: 'a = box(1, 1, 1)\n' }, stop);
    if (smoke.exit !== 0 || !smoke.files.glb) throw new SculptUnavailableError('the sidecar did not build its test model');
  }

  /** Every step's hello checks the pin again; nothing is cached on this side to go stale. */
  async verify(): Promise<void> { /* see runOne */ }

  async run(job: SculptJob, signal: AbortSignal, onStart?: () => void): Promise<SculptResult> {
    const previous = this.tail;
    let done!: () => void;
    const mine = new Promise<void>((resolvePromise) => { done = resolvePromise; });
    this.tail = previous.then(() => mine);
    try {
      await abortable(previous, signal);
      signal.throwIfAborted();
      return await this.runOne(job, signal, onStart);
    } finally {
      done();
    }
  }

  private runOne(job: SculptJob, signal: AbortSignal, onStart?: () => void): Promise<SculptResult> {
    const kind = job.kind;
    const limits = SCULPT_LIMITS[kind];
    const input = Buffer.from(kind === 'python' ? job.code : job.script, 'utf8');
    if (input.length > SCULPT_INPUT_MAX_BYTES) return Promise.reject(new RangeError('sculpt: the input is larger than a step takes'));
    if (kind === 'render' && !PHOTO_MODEL_PREVIEW_VIEWS.includes(job.view)) return Promise.reject(new RangeError('sculpt: unknown preview view'));
    if (!this.options.socketPath.startsWith('/') || this.token.length < SIDECAR_LIMITS.tokenBytes.min || this.token.length > SIDECAR_LIMITS.tokenBytes.max) {
      return Promise.reject(new SculptUnavailableError('the sidecar is not configured'));
    }
    const header = Buffer.from(JSON.stringify(kind === 'render' ? { kind, view: job.view, wallMs: limits.wallMs } : { kind, wallMs: limits.wallMs }), 'utf8');

    signal.throwIfAborted();
    return new Promise<SculptResult>((resolvePromise, reject) => {
      const socket: Socket = connect({ path: this.options.socketPath });
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      let phase: 'hello' | 'result' | 'stdout' | 'file' | 'done' = 'hello';
      let result: SidecarResultHeader | undefined;
      let stdout = Buffer.alloc(0);

      const settle = (outcome: { value: SculptResult } | { error: unknown }): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        socket.destroy();
        if ('value' in outcome) resolvePromise(outcome.value); else reject(outcome.error);
      };
      const fail = (message: string): void => settle({ error: new SculptUnavailableError(message) });
      function onAbort(): void { settle({ error: signal.reason }); }
      const arm = (ms: number, message: string): void => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => fail(message), ms);
      };

      const finish = (file: Buffer | null): void => {
        phase = 'done';
        const head = result!;
        const files: SculptResult['files'] = {};
        if (file && kind === 'eval' && isGlb(file)) files.glb = file;
        if (file && kind === 'render' && isPreviewPng(file, SCULPT_PREVIEW_SIZE)) files.png = file;
        settle({ value: { exit: head.exit, killed: head.killed, stdout: head.killed ? Buffer.alloc(0) : stdout, stderrTail: head.stderrTail, files } });
      };

      const expect = (): Expect | null => {
        if (phase === 'hello') return { kind: 'V', cap: SIDECAR_LIMITS.helloBytes };
        if (phase === 'result') return { kind: 'R', cap: SIDECAR_LIMITS.resultBytes };
        if (phase === 'stdout') return { kind: 'O', cap: result!.stdout, exact: result!.stdout };
        if (phase === 'file') return { kind: 'O', cap: result!.file!, exact: result!.file! };
        return null;
      };
      const onFrame = (_kind: string, payload: Buffer): void => {
        if (phase === 'hello') {
          const refused = checkHello(payload);
          if (refused) { fail(refused); return; }
          phase = 'result';
          arm(limits.wallMs + this.marginMs, 'the sidecar did not answer in time');
          try { onStart?.(); } catch (error) { settle({ error }); return; }
          socket.write(Buffer.concat([encodeFrame('J', header), encodeFrame('S', input)]));
          return;
        }
        if (phase === 'result') {
          result = parseResultHeader(payload, kind) ?? undefined;
          if (!result) { fail('the sidecar sent a result that is not one'); return; }
          if (result.killed) { finish(null); return; }
          phase = 'stdout';
          return;
        }
        if (phase === 'stdout') {
          stdout = Buffer.from(payload);
          if (result!.file === null) { finish(null); return; }
          phase = 'file';
          return;
        }
        if (phase === 'file') finish(Buffer.from(payload));
      };
      const reader = new FrameReader(expect, onFrame);

      signal.addEventListener('abort', onAbort, { once: true });
      arm(this.helloTimeoutMs, 'the sidecar did not answer the hello in time');
      socket.on('connect', () => { socket.write(encodeFrame('H', this.token)); });
      socket.on('data', (chunk: Buffer) => {
        if (settled) return;
        try { reader.push(chunk); } catch (error) {
          fail(error instanceof SculptUnavailableError ? error.message : 'the sidecar sent something unreadable');
        }
      });
      socket.on('error', () => { fail(phase === 'hello' ? 'the sidecar is not reachable' : 'the connection to the sidecar was lost'); });
      socket.on('close', () => { fail(phase === 'hello' ? 'the sidecar refused the connection' : 'the sidecar closed the connection before its answer'); });
    });
  }
}
