/**
 * OC-01 — a Blender runner that takes everything it needs as arguments, so a CLI can use it without the worker's
 * environment (`config.ts` needs a database and storage). Local binary only: the docker mode and its hardening flags
 * arrive when `convert.ts` moves onto this runner (OC-02 / OC-10).
 *
 * The script is always a file the repo controls. It receives the private work directory as its first argument, reads
 * the named inputs there and writes the named outputs there. Nothing a model or an upload wrote is executed.
 */
import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { logBlenderDevice, withBlenderDevice } from './gpu.js';

const execFileAsync = promisify(execFile);

const NAME = /^[a-z0-9_]{1,48}\.(glb|png|jpg|json)$/;
const INPUT_BYTES = 80 * 1024 * 1024;
const OUTPUT_CAPS: Readonly<Record<string, number>> = {
  glb: 60 * 1024 * 1024,
  png: 8 * 1024 * 1024,
  jpg: 8 * 1024 * 1024,
  json: 2 * 1024 * 1024,
};

export interface BlenderLocalRun {
  /** A private work directory is created under this directory and removed afterwards. */
  tmpRoot: string;
  /** Python source of a script from this repository. */
  script: string;
  inputs: Readonly<Record<string, Buffer>>;
  outputs: readonly string[];
  /** Passed to the script after the work directory. */
  args?: readonly string[];
  timeoutMs: number;
  binary?: string;
  signal?: AbortSignal;
}

/** Throws unless `bytes` looks like the file type its name claims. */
export function assertBlenderOutput(name: string, bytes: Buffer): void {
  const extension = name.slice(name.lastIndexOf('.') + 1);
  if (extension === 'glb') {
    if (bytes.length < 20 || bytes.toString('ascii', 0, 4) !== 'glTF' || bytes.readUInt32LE(8) !== bytes.length) {
      throw new Error(`Malformed GLB output: ${name}`);
    }
  } else if (extension === 'png') {
    if (bytes.length < 33 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
      throw new Error(`Malformed PNG output: ${name}`);
    }
  } else if (extension === 'jpg') {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error(`Malformed JPEG output: ${name}`);
  } else {
    JSON.parse(bytes.toString('utf8'));
  }
}

let tail: Promise<unknown> = Promise.resolve();

/** Runs one Blender process on the local binary; calls are serialised. Returns the named outputs. */
export function runBlenderLocal(run: BlenderLocalRun): Promise<Record<string, Buffer>> {
  const names = [...Object.keys(run.inputs), ...run.outputs];
  if (run.outputs.length === 0 || names.some((name) => !NAME.test(name)) || new Set(names).size !== names.length) {
    return Promise.reject(new Error('Invalid Blender run: file names'));
  }
  if (Object.values(run.inputs).reduce((sum, bytes) => sum + bytes.length, 0) > INPUT_BYTES) {
    return Promise.reject(new Error('Invalid Blender run: inputs exceed 80 MiB'));
  }
  if (!(run.timeoutMs > 0)) return Promise.reject(new Error('Invalid Blender run: timeout'));
  const job = tail
    .catch(() => {})
    .then(async () => {
      run.signal?.throwIfAborted();
      const root = resolve(run.tmpRoot);
      await mkdir(root, { recursive: true });
      const dir = await mkdtemp(join(root, 'blender-'));
      try {
        const script = join(dir, 'script.py');
        await writeFile(script, run.script);
        for (const [name, bytes] of Object.entries(run.inputs)) await writeFile(join(dir, name), bytes);
        // --factory-startup: no user preferences, add-ons or startup file. --offline-mode: Blender itself stays off the
        // network. --python-exit-code: a Python error fails the run.
        const args = ['--background', '--factory-startup', '--offline-mode', '--python-exit-code', '1', '--python', script, '--', dir, ...(run.args ?? [])];
        const { stdout } = await execFileAsync(run.binary ?? 'blender', args, {
          cwd: dir,
          // The caller's environment may hold keys (a live test loads them); Blender gets only what it needs to start.
          // Its user configuration and user scripts point into the work directory, so nothing of the user's is loaded.
          env: {
            PATH: process.env.PATH ?? '',
            HOME: process.env.HOME ?? '',
            TMPDIR: process.env.TMPDIR ?? '',
            BLENDER_USER_CONFIG: join(dir, 'user-config'),
            BLENDER_USER_SCRIPTS: join(dir, 'user-scripts'),
          },
          timeout: run.timeoutMs,
          maxBuffer: 16 * 1024 * 1024,
          ...(run.signal ? { signal: run.signal } : {}),
        }).catch((err: unknown) => { throw withBlenderDevice(err, String((err as { stdout?: unknown }).stdout ?? '').split('\n')); });
        logBlenderDevice(String(stdout ?? '').split('\n'), 'blender');
        const result: Record<string, Buffer> = {};
        for (const name of run.outputs) {
          const stat = await lstat(join(dir, name));
          const cap = OUTPUT_CAPS[name.slice(name.lastIndexOf('.') + 1)]!;
          if (!stat.isFile() || stat.isSymbolicLink() || stat.size > cap) throw new Error(`Invalid or oversized Blender output: ${name}`);
          const bytes = await readFile(join(dir, name));
          assertBlenderOutput(name, bytes);
          result[name] = bytes;
        }
        return result;
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  tail = job;
  return job;
}
