/**
 * OC-17 part B1 (spec §8): the `local` adapter of `SculptRunner`, for the test stack only (`SCULPT_MODE=local`; the worker's
 * configuration refuses it with `NODE_ENV=production`, where the `sculpt` sidecar of part B2 is mandatory).
 *
 * The agent's Python is arbitrary model-written code, and forma's input is shaped by vendor photos. Neither runs under the
 * worker's uid, with its environment, its files or a network. Every step is one throw-away container:
 *
 *   docker create -i --pull never --network none --read-only --cap-drop ALL --security-opt no-new-privileges
 *     --pids-limit 32 --memory <AS> --memory-swap <AS> --cpus 1 --ulimit nofile=64 --ulimit core=0 --ulimit cpu=<CPU>
 *     --ulimit fsize=<FSIZE> --user 65534:65534 --tmpfs /w:rw,size=96m,mode=1777,noexec,nosuid,nodev --ipc none
 *     --log-driver none --no-healthcheck <image>@sha256:<pin> env -i PATH=… LANG=C.UTF-8 …
 *
 *  - NOTHING of the host is mounted writable. The input goes in on stdin, the output comes back on stdout; forma's files
 *    (`out.glb`, a PNG) are written to the container's own tmpfs and streamed out in one frame by a fixed shell wrapper. The
 *    only mount is the sha-checked forma binary, read-only. So there is no host directory a hostile process could fill,
 *    leave a symlink in or own files in.
 *  - The docker CLI itself gets a fixed two-variable environment; the container gets `env -i`. Nothing of the worker's
 *    environment reaches either.
 *  - No text of the model is ever an argument: argv holds constants, numbers and a closed-enum view only.
 *  - `--log-driver none`: the daemon keeps no copy of the output on the host's disk.
 *  - The wall clock is the host's: at the limit the container is killed by name (`docker kill`; killing the CLI alone would
 *    leave it running) and the CLI's process group after it. An in-container `timeout -s KILL` a little later is the backstop.
 *  - Whether the sandbox WORKED is read from the daemon (`docker inspect`: the container exited), never from an exit
 *    code: a script that exits 125, 126 or 127 (docker's own codes) is a failed build, not an unavailable sandbox, so
 *    model-written code cannot pause the engine.
 *  - One container at a time (`connections = 1`, as the sidecar at launch).
 */
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { isPreviewPng } from './sculpt-report.js';
import { dirname, join, resolve } from 'node:path';
import { PHOTO_MODEL_PREVIEW_VIEWS, PHOTO_MODEL_SCULPT_FILE_MAX_BYTES, type PhotoModelSculptKill } from '@keyif/jobs/photo-model';
import {
  SCULPT_INPUT_MAX_BYTES, SCULPT_LIMITS, SCULPT_PREVIEW_SIZE, SCULPT_STDERR_MAX_BYTES, SculptUnavailableError,
  type SculptJob, type SculptJobKind, type SculptLimits, type SculptResult, type SculptRunner,
} from './sculpt-types.js';

/** forma v0.4.6, linux x86_64 musl: the member `forma` of the release tarball (sha256 28716daf…cd4, spec §10), hashed from the archive. */
export const FORMA_VERSION = '0.4.6';
export const FORMA_TARBALL_SHA256 = '28716daf052b2cbb61773b75af420fb7f5ccf04e3617fb230baa583d2966fcd4';
export const FORMA_BINARY_SHA256 = 'e6d845b1abe43d9f451cdbc8d310b336783b13895e4e7dd2a5cb284b6d88067b';
const FORMA_MAX_BYTES = 64 * 1024 * 1024;

/** An image by digest only: a tag can move, a digest cannot. */
export const SCULPT_IMAGE_REF = /^[a-z0-9][a-z0-9._/-]{0,199}@sha256:[0-9a-f]{64}$/;
/** A path docker's `--mount` takes as it is (no comma, no quote, no whitespace). */
const MOUNT_SAFE_PATH = /^\/[A-Za-z0-9._/+@=-]+$/;

/** What the docker CLI gets, whatever the worker's own environment holds. */
const DOCKER_ENV: Readonly<Record<string, string>> = Object.freeze({ PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' });
const PYTHON_ENV = ['PATH=/usr/local/bin:/usr/bin:/bin', 'LANG=C.UTF-8'];
const FORMA_ENV = ['PATH=/bin', 'LANG=C.UTF-8'];

const DOCKER_CALL_MS = 15_000;
/** Every container of this adapter carries it; the boot check's sweep removes only stopped ones with it. */
const SCULPT_LABEL = 'keyif.sculpt=1';
/** A stopped container older than this belongs to no step in flight (a step lives 48 s at the most). */
const SWEEP_OLDER_THAN = '5m';
const PREPARE_MS = 60_000;
/** How much later than the host's clock the in-container `timeout` fires (it is the backstop, not the clock). */
const BACKSTOP_SECONDS = 3;
const FRAME_MAGIC = 'KEYIF-SCULPT-1';
const FRAME_HEADER_MAX = 96;
/** 128 + SIGKILL (the memory cgroup, or RLIMIT_CPU's hard limit), SIGXCPU, SIGXFSZ. */
const RLIMIT_EXITS = new Set([137, 152, 153]);

/**
 * The wrapper of a forma step: fixed text, its six values as positional arguments (kind, view, backstop seconds, stdout
 * cap, file cap, the pinned sha256 of forma). forma reads the script from stdin and writes its text to a tmpfs file; the frame is one header line
 * `KEYIF-SCULPT-1 <exit> <stdout bytes> <file bytes>` and then the two bodies, sent only when both fit their caps. A file
 * counts only as a regular non-symlink file. The host checks the lengths, the caps and the magic bytes again.
 */
/** The wrapper's exit when `/forma` is not the pinned binary: it ends before forma, or anything of the model, has run. */
const FORMA_MISMATCH_EXIT = 71;
const FORMA_WRAPPER = [
  'set -u',
  'cd /w || exit 70',
  // The binary about to run is the pinned one, checked inside the sandbox too (the host checked its copy before the mount).
  `if [ "$(sha256sum < /forma | cut -c1-64)" != "$6" ]; then exit ${FORMA_MISMATCH_EXIT}; fi`,
  'if [ "$1" = eval ]; then',
  '  f=/w/out.glb',
  '  timeout -s KILL "$3" /forma eval --scene --strict --critique --no-fs --json --unit mm --out "$f" - > /w/stdout',
  '  rc=$?',
  'else',
  '  f=/w/out.png',
  `  timeout -s KILL "$3" /forma render --scene --no-fs --view "$2" --size ${SCULPT_PREVIEW_SIZE} --out "$f" - > /w/stdout`,
  '  rc=$?',
  'fi',
  'o=0; n=0',
  'if [ -f /w/stdout ] && [ ! -L /w/stdout ]; then o=$(wc -c < /w/stdout); fi',
  'if [ -f "$f" ] && [ ! -L "$f" ]; then n=$(wc -c < "$f"); fi',
  `printf '${FRAME_MAGIC} %d %d %d\\n' "$rc" "$o" "$n"`,
  'if [ "$o" -le "$4" ] && [ "$n" -le "$5" ]; then',
  '  if [ "$o" -gt 0 ]; then cat /w/stdout; fi',
  '  if [ "$n" -gt 0 ]; then cat "$f"; fi',
  'fi',
  'exit 0',
].join('\n');

export interface LocalSculptOptions {
  /** Absolute path of the docker CLI. */
  dockerBin: string;
  /** `python:3.12-slim@sha256:…` and `busybox@sha256:…`: by digest, present locally (`--pull never`). */
  pythonImage: string;
  formaImage: string;
  /** The forma binary (it must hash to `FORMA_BINARY_SHA256`: the pin is this file's constant, no setting moves it), and a directory of the worker's own for the checked copy. */
  formaBin: string;
  workDir: string;
}

interface DockerCall { code: number | null; stdout: string }

/** The isolation of every step; `limits` is §8's row of the kind. Exported for the test that pins it. */
export function sandboxFlags(limits: SculptLimits): string[] {
  const memory = String(Math.floor(limits.addressSpaceBytes));
  return [
    '--pull', 'never', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--pids-limit', '32', '--memory', memory, '--memory-swap', memory, '--cpus', '1',
    '--ulimit', 'nofile=64', '--ulimit', 'core=0', '--ulimit', `cpu=${limits.cpuSeconds}`, '--ulimit', `fsize=${limits.fileSizeBytes}`,
    '--user', '65534:65534', '--tmpfs', '/w:rw,size=96m,mode=1777,noexec,nosuid,nodev', '--ipc', 'none',
    '--log-driver', 'none', '--no-healthcheck', '--workdir', '/w', '--hostname', 'sculpt', '--label', SCULPT_LABEL,
  ];
}

const fileCapOf = (kind: SculptJobKind): number =>
  kind === 'eval' ? PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['out.glb'] : kind === 'render' ? PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['front.png'] : 0;

const isGlb = (bytes: Buffer): boolean => bytes.length >= 20 && bytes.toString('latin1', 0, 4) === 'glTF' && bytes.readUInt32LE(4) === 2 && bytes.readUInt32LE(8) === bytes.length;

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** `work`, settled as soon as `signal` aborts (with its reason). */
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolvePromise, reject) => {
    const onAbort = (): void => reject(signal.reason);
    if (signal.aborted) { onAbort(); return; }
    signal.addEventListener('abort', onAbort, { once: true });
    work.then((value) => { signal.removeEventListener('abort', onAbort); resolvePromise(value); },
      (error: unknown) => { signal.removeEventListener('abort', onAbort); reject(error); });
  });
}

export class LocalSculptRunner implements SculptRunner {
  private tail: Promise<void> = Promise.resolve();
  /** The checked copy of the forma binary, set by `prepare`. */
  private forma: string | undefined;

  constructor(private readonly options: LocalSculptOptions) {}

  /**
   * The boot check: the forma binary is the pinned one (a private copy of exactly the checked bytes is what gets
   * mounted), docker answers, both images are here by digest, and one trivial build goes through the whole sandbox.
   * Rejects with `SculptUnavailableError`.
   */
  async prepare(signal?: AbortSignal): Promise<void> {
    const { options } = this;
    if (!SCULPT_IMAGE_REF.test(options.pythonImage) || !SCULPT_IMAGE_REF.test(options.formaImage)) throw new SculptUnavailableError('the sandbox images must be pinned by digest');
    if (!options.dockerBin.startsWith('/')) throw new SculptUnavailableError('the docker CLI must be an absolute path');
    this.forma = await this.checkedForma();
    const version = await this.docker(['version', '--format', '{{.Server.Version}}']);
    if (version.code !== 0 || version.stdout.trim() === '') throw new SculptUnavailableError('docker is not reachable');
    // What a worker that died in the middle of a step left behind: stopped containers of ours, old enough to be nobody's.
    await this.docker(['container', 'prune', '--force', '--filter', `label=${SCULPT_LABEL}`, '--filter', `until=${SWEEP_OLDER_THAN}`]);
    for (const image of [options.pythonImage, options.formaImage]) {
      const found = await this.docker(['image', 'inspect', '--format', '{{.Id}}', image]);
      if (found.code !== 0) throw new SculptUnavailableError('a pinned sandbox image is not present');
    }
    const smoke = await this.run({ kind: 'eval', script: 'a = box(1, 1, 1)\n' }, signal ? AbortSignal.any([signal, AbortSignal.timeout(PREPARE_MS)]) : AbortSignal.timeout(PREPARE_MS));
    if (smoke.exit !== 0 || !smoke.files.glb) throw new SculptUnavailableError('the sandbox did not build its test model');
  }

  /** Before a job: the mounted copy is still the pinned binary. */
  async verify(): Promise<void> {
    if (!this.forma) throw new SculptUnavailableError('the sandbox is not prepared');
    const bytes = await readPrivateCopy(this.forma);
    if (!bytes || sha256(bytes) !== FORMA_BINARY_SHA256) throw new SculptUnavailableError('the forma binary is not the pinned one');
  }

  /** `<absolute workDir>/sculpt-forma/<sha256>/forma`, 0555 in a 0700 directory, both the worker's own: written from the very bytes that were hashed. */
  private async checkedForma(): Promise<string> {
    const { formaBin, workDir } = this.options;
    const formaSha256 = FORMA_BINARY_SHA256;
    const source = await readRegular(formaBin, FORMA_MAX_BYTES);
    if (!source) throw new SculptUnavailableError('the forma binary is missing or not a regular file');
    if (sha256(source) !== formaSha256) throw new SculptUnavailableError('the forma binary is not the pinned one');
    const dir = join(resolve(workDir), 'sculpt-forma', formaSha256);
    const target = join(dir, 'forma');
    if (!MOUNT_SAFE_PATH.test(target)) throw new SculptUnavailableError('the worker\'s directory cannot be mounted');
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await chmod(dir, 0o700);
      const existing = await readPrivateCopy(target);
      if (!existing || sha256(existing) !== formaSha256) {
        const fresh = join(dir, `forma.${randomUUID()}`);
        await writeFile(fresh, source, { mode: 0o555, flag: 'wx' });
        await chmod(fresh, 0o555);
        await rename(fresh, target);
      }
      // Ours, 0700 around 0555, and the pinned bytes: anything else (another owner, a writable bit, a symlink) is refused.
      const copy = await readPrivateCopy(target);
      if (!copy || sha256(copy) !== formaSha256) throw new Error('not private');
    } catch {
      throw new SculptUnavailableError('the forma binary could not be copied');
    }
    return target;
  }

  /** One step, one container, one at a time. */
  async run(job: SculptJob, signal: AbortSignal, onStart?: () => void): Promise<SculptResult> {
    const previous = this.tail;
    let done!: () => void;
    const mine = new Promise<void>((resolvePromise) => { done = resolvePromise; });
    this.tail = previous.then(() => mine);
    try {
      await abortable(previous, signal);
      signal.throwIfAborted();
      onStart?.();
      return await this.runOne(job, signal);
    } finally {
      done();
    }
  }

  private command(job: SculptJob, limits: SculptLimits): string[] {
    const backstop = String(Math.ceil(limits.wallMs / 1000) + BACKSTOP_SECONDS);
    const flags = ['-i', ...sandboxFlags(limits)];
    if (job.kind === 'python') {
      return [...flags, '--entrypoint', '/usr/bin/env', this.options.pythonImage, '-i', ...PYTHON_ENV,
        '/usr/bin/timeout', '-s', 'KILL', backstop, '/usr/local/bin/python3', '-I', '-S', '-B', '-'];
    }
    if (!this.forma) throw new SculptUnavailableError('the sandbox is not prepared');
    // The view is one of a closed list; anything else never reaches argv.
    const view = job.kind === 'render' ? job.view : 'front';
    if (!PHOTO_MODEL_PREVIEW_VIEWS.includes(view)) throw new RangeError('sculpt: unknown preview view');
    return [...flags, '--mount', `type=bind,src=${this.forma},dst=/forma,readonly`, '--entrypoint', '/bin/env', this.options.formaImage, '-i', ...FORMA_ENV,
      '/bin/sh', '-c', FORMA_WRAPPER, 'sculpt', job.kind, view, backstop, String(limits.stdoutBytes), String(fileCapOf(job.kind)), FORMA_BINARY_SHA256];
  }

  private async runOne(job: SculptJob, signal: AbortSignal): Promise<SculptResult> {
    signal.throwIfAborted();
    const limits = SCULPT_LIMITS[job.kind];
    const input = Buffer.from(job.kind === 'python' ? job.code : job.script, 'utf8');
    if (input.length > SCULPT_INPUT_MAX_BYTES) throw new RangeError('sculpt: the input is larger than a step takes');
    const name = `keyif-sculpt-${randomUUID()}`;
    const created = await this.docker(['create', '--name', name, ...this.command(job, limits)]);
    if (created.code !== 0 || signal.aborted) {
      // Not created, or the caller stopped while it was being created: nothing is started, and nothing is left.
      const removed = await this.docker(['container', 'rm', '--force', '--volumes', name]);
      if (signal.aborted && (created.code !== 0 || removed.code === 0)) throw signal.reason;
      throw new SculptUnavailableError(created.code !== 0 ? 'the sandbox container could not be created' : 'the sandbox container could not be removed');
    }
    let attached: Attached | undefined;
    let state: DockerCall | undefined;
    let failure: unknown;
    try {
      attached = await this.attach(name, input, job.kind === 'python' ? limits.stdoutBytes : FRAME_HEADER_MAX + limits.stdoutBytes + fileCapOf(job.kind), limits.wallMs, signal);
      state = await this.docker(['inspect', '--format', '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}', name]);
    } catch (error) {
      failure = error;
    }
    // Nothing of a step outlives it. A container that cannot be removed is a sandbox that cannot be trusted to be empty.
    const removed = await this.docker(['container', 'rm', '--force', '--volumes', name]);
    if (removed.code !== 0) throw new SculptUnavailableError('the sandbox container could not be removed');
    if (failure !== undefined) throw failure;
    if (!attached || !state) throw new SculptUnavailableError('the sandbox container did not run');
    if (signal.aborted) throw signal.reason;
    const [status, exitText, oom] = state.stdout.trim().split(' ');
    const exitCode = Number(exitText);
    // The daemon says whether the process ran; an exit code alone never says "unavailable". A container this step stopped
    // itself (its time, its output cap) may still be on its way down when it is inspected: that is the script's doing, and
    // the forced removal above has ended it. Only one that never started, or ended without a record, is the sandbox's fault.
    if (state.code !== 0 || status === 'created') throw new SculptUnavailableError('the sandbox container did not run');
    // The wrapper's own refusal, before forma ran: `/forma` in the container is not the pinned binary.
    if (job.kind !== 'python' && !attached.stopped && exitCode === FORMA_MISMATCH_EXIT && attached.stdout.length === 0) throw new SculptUnavailableError('the forma binary is not the pinned one');
    if (!attached.stopped && (status !== 'exited' || !Number.isInteger(exitCode))) throw new SculptUnavailableError('the sandbox container did not run');

    const base = { stdout: Buffer.alloc(0), stderrTail: attached.stderrTail, files: {} };
    if (attached.stopped) return { ...base, exit: null, killed: attached.stopped };
    if (oom === 'true') return { ...base, exit: null, killed: 'RLIMIT' };
    if (job.kind === 'python') {
      if (RLIMIT_EXITS.has(exitCode)) return { ...base, exit: null, killed: 'RLIMIT' };
      return { ...base, exit: exitCode, killed: null, stdout: attached.stdout };
    }
    return this.unframe(job.kind, limits, attached, base);
  }

  /** A forma step's frame, checked: header, caps, lengths, then the file's magic bytes. */
  private unframe(kind: 'eval' | 'render', limits: SculptLimits, attached: Attached, base: Pick<SculptResult, 'stdout' | 'stderrTail' | 'files'>): SculptResult {
    const broken: SculptResult = { ...base, exit: 1, killed: null, stderrTail: `${attached.stderrTail}\n(the sandbox returned no usable frame)`.trim() };
    const end = attached.stdout.subarray(0, FRAME_HEADER_MAX).indexOf(0x0a);
    if (end < 0) return broken;
    const header = new RegExp(`^${FRAME_MAGIC} (\\d{1,3}) (\\d{1,12}) (\\d{1,12})$`).exec(attached.stdout.toString('latin1', 0, end));
    if (!header) return broken;
    const [rc, textBytes, fileBytes] = [Number(header[1]), Number(header[2]), Number(header[3])];
    if (RLIMIT_EXITS.has(rc)) return { ...base, exit: null, killed: 'RLIMIT' };
    if (textBytes > limits.stdoutBytes || fileBytes > fileCapOf(kind)) return { ...base, exit: null, killed: 'OUTPUT_TOO_LARGE' };
    const body = attached.stdout.subarray(end + 1);
    if (body.length !== textBytes + fileBytes || rc > 255) return broken;
    const file = Buffer.from(body.subarray(textBytes));
    const files: SculptResult['files'] = {};
    if (kind === 'eval' && isGlb(file)) files.glb = file;
    if (kind === 'render' && isPreviewPng(file, SCULPT_PREVIEW_SIZE)) files.png = file;
    return { exit: rc, killed: null, stdout: Buffer.from(body.subarray(0, textBytes)), stderrTail: attached.stderrTail, files };
  }

  /**
   * `docker start -ai`: the input, then stdin closed; stdout up to `stdoutCap`, the end of stderr. At the wall limit, at
   * the cap or at the caller's stop the container is killed by name and the CLI's process group after it.
   */
  private attach(name: string, input: Buffer, stdoutCap: number, wallMs: number, signal: AbortSignal): Promise<Attached> {
    // Stopped already: nothing is started (the caller removes the container and passes the stop on).
    if (signal.aborted) return Promise.resolve({ stdout: Buffer.alloc(0), stderrTail: '', stopped: null });
    return new Promise<Attached>((resolvePromise, reject) => {
      const child = spawn(this.options.dockerBin, ['start', '-ai', name], { env: { ...DOCKER_ENV }, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
      const out: Buffer[] = [];
      let outBytes = 0;
      const err: Buffer[] = [];
      let errBytes = 0;
      let stopped: PhotoModelSculptKill | null = null;
      let stopping: Promise<unknown> | undefined;
      const stop = (why: PhotoModelSculptKill | null): void => {
        if (stopping) return;
        stopped = why;
        stopping = this.docker(['kill', name]).finally(() => {
          try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { /* the group is gone already */ }
        });
      };
      const timer = setTimeout(() => stop('TIMEOUT'), wallMs);
      const onAbort = (): void => stop(null);
      signal.addEventListener('abort', onAbort, { once: true });
      // Stopped before the listener was there: the event will not come again.
      if (signal.aborted) onAbort();
      child.stdout.on('data', (chunk: Buffer) => {
        if (stopping) return;
        outBytes += chunk.length;
        if (outBytes > stdoutCap) { out.length = 0; stop('OUTPUT_TOO_LARGE'); return; }
        out.push(chunk);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        err.push(chunk);
        errBytes += chunk.length;
        while (err.length > 1 && errBytes - err[0]!.length >= SCULPT_STDERR_MAX_BYTES) errBytes -= err.shift()!.length;
      });
      child.stdin.on('error', () => { /* the process ended before it read its input */ });
      child.stdin.end(input);
      const finish = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        void Promise.resolve(stopping).then(() => {
          const tail = Buffer.concat(err);
          resolvePromise({ stdout: stopped ? Buffer.alloc(0) : Buffer.concat(out), stopped,
            stderrTail: tail.subarray(Math.max(0, tail.length - SCULPT_STDERR_MAX_BYTES)).toString('utf8') });
        });
      };
      child.on('error', () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        reject(new SculptUnavailableError('the docker CLI could not be started'));
      });
      child.on('close', finish);
    });
  }

  /** One short docker CLI call with the fixed environment. Never throws: a CLI that cannot run is `code: null`. */
  private docker(args: string[]): Promise<DockerCall> {
    return new Promise<DockerCall>((resolvePromise) => {
      execFile(this.options.dockerBin, args, { env: { ...DOCKER_ENV }, timeout: DOCKER_CALL_MS, killSignal: 'SIGKILL', maxBuffer: 64 * 1024, encoding: 'utf8' },
        (error, stdout) => resolvePromise({ code: error ? (typeof error.code === 'number' ? error.code : null) : 0, stdout: typeof stdout === 'string' ? stdout : '' }));
    });
  }
}

interface Attached { stdout: Buffer; stderrTail: string; stopped: PhotoModelSculptKill | null }

/**
 * The checked copy as it must be: a regular file of this process's uid with no write bit, in a directory of this uid that
 * nobody else can enter (0700). Null for anything else.
 */
async function readPrivateCopy(path: string): Promise<Buffer | null> {
  try {
    const uid = process.getuid?.();
    const [dir, file] = await Promise.all([lstat(dirname(path)), lstat(path)]);
    if (!dir.isDirectory() || dir.uid !== uid || (dir.mode & 0o777) !== 0o700) return null;
    if (!file.isFile() || file.uid !== uid || (file.mode & 0o222) !== 0 || file.size < 1 || file.size > FORMA_MAX_BYTES) return null;
    return await readFile(path);
  } catch {
    return null;
  }
}

/** The bytes of a regular, non-symlink file of at most `maxBytes`; null for anything else. */
async function readRegular(path: string, maxBytes: number): Promise<Buffer | null> {
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size < 1 || stat.size > maxBytes) return null;
    return await readFile(path);
  } catch {
    return null;
  }
}
