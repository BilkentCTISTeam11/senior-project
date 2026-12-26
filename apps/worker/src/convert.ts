/**
 * Format conversion to GLB (FR-AST-02): OBJ via obj2gltf in-process, FBX via Blender
 * headless (the runner container on the live server, a sibling Docker container, a local
 * binary on a dev machine, or disabled).
 */
import { withBlenderDevice } from './blender/gpu.js';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { config } from './config.js';
import { GlbRefusedError, requireDeclaredDataFits, requireParsableJson } from './glb-limits.js';
import { BlenderInfrastructureError, BlenderRunnerHost, RUNNER_LIMITS, RUNNER_OUTPUTS, RUNNER_PREVIEW_PNG_BYTES, runnerOutputCap } from './blender-runner/runner-link.js';

export { BlenderInfrastructureError };

const execFileAsync = promisify(execFile);

export class ConversionError extends Error {
  constructor(
    message: string,
    /** What went wrong, for the screens: OBJ_CONVERSION, FBX_CONVERSION, FBX_UNAVAILABLE, GLTF_UNREADABLE, GLB_INVALID. */
    readonly code = 'CONVERSION_FAILED',
    readonly userFacing = true,
    /** The cause as the converter gave it (commands, paths): for the worker's log only, never on the asset. */
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'ConversionError';
  }

  /**
   * Set when a Blender run failed for a reason that is not the file's: it ran out of time, could not be started, was
   * stopped, or the disk failed. `code` and the message stay what they were, so `process-asset` and the screens are
   * unchanged; the scan measurement (OC-10a part 3a) reads this to try again instead of calling the scan unreadable.
   */
  plumbing?: 'TIMEOUT' | 'SPAWN' | 'ABORTED' | 'IO';
}

/**
 * Why a failed Blender run was not the file's fault, or undefined when it may have been (Blender ran and exited with
 * an error, or wrote an output that does not pass). Read from what `execFile` and the file system put on the error.
 */
export function plumbingFailure(err: unknown): ConversionError['plumbing'] {
  const e = err as { name?: unknown; code?: unknown; killed?: unknown; signal?: unknown } | null;
  if (!e || typeof e !== 'object') return undefined;
  if (e.name === 'AbortError' || e.code === 'ABORT_ERR') return 'ABORTED';
  // Only a run WE ended at its time limit: `execFile` sets `killed` on the child it killed itself (the runner link sets
  // the same on a run that timed out). A Blender that died by a signal of its own (a crash, SIGSEGV; `killed` false) is
  // Blender's verdict on the file, and a child killed for flooding its output buffer is not a time limit either.
  if (e.name === 'TimeoutError' || (e.killed === true && e.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')) return 'TIMEOUT';
  if (typeof e.code !== 'string') return undefined;
  if (['ENOENT', 'EACCES', 'EPERM', 'EAGAIN', 'E2BIG', 'ENOEXEC'].includes(e.code)) return 'SPAWN';
  if (['ENOSPC', 'EDQUOT', 'EIO', 'EMFILE', 'ENFILE', 'ENOMEM', 'EROFS', 'ETIMEDOUT'].includes(e.code)) return 'IO';
  return undefined;
}

export async function objToGlb(obj: Buffer): Promise<Buffer> {
  // obj2gltf is CommonJS with a function default export.
  const mod = (await import('obj2gltf')) as unknown as { default?: (p: string, o?: object) => Promise<Buffer> } & ((p: string, o?: object) => Promise<Buffer>);
  const obj2gltf = mod.default ?? mod;
  const dir = await mkdtemp(join(tmpdir(), 'keyif-obj-'));
  try {
    const path = join(dir, 'model.obj');
    await writeFile(path, obj);
    // Materials/textures referenced by the OBJ are not part of a single-file upload; obj2gltf falls back to defaults.
    const glb = await obj2gltf(path, { binary: true, checkTransparency: false, unlit: false, secure: true });
    return Buffer.from(glb);
  } catch (err) {
    throw new ConversionError('The OBJ file could not be converted.', 'OBJ_CONVERSION', true, String((err as Error).message));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const BLENDER_SCRIPT = `
import bpy, sys
argv = sys.argv[sys.argv.index('--') + 1:]
src, dst = argv[0], argv[1]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=src)
bpy.ops.export_scene.gltf(filepath=dst, export_format='GLB', export_apply=True, export_yup=True)
`;

export async function fbxToGlb(fbx: Buffer, signal?: AbortSignal): Promise<Buffer> {
  if (config.BLENDER_MODE === 'off') {
    throw new ConversionError(
      'FBX conversion is not available in this environment. Export your scan as GLB or OBJ, or contact support.',
      'FBX_UNAVAILABLE',
    );
  }
  return blenderConvert(fbx, 'fbx', 'glb', BLENDER_SCRIPT, 'FBX_CONVERSION', [], signal);
}

const USDZ_IMPORT_SCRIPT = `
import bpy, sys, json
from pxr import Usd, UsdGeom
argv = sys.argv[sys.argv.index('--') + 1:]
src, dst = argv[0], argv[1]
max_triangles, max_texture_px = int(argv[2]), int(argv[3])
bpy.ops.wm.read_factory_settings(use_empty=True)
stage = Usd.Stage.Open(src)
if not stage:
    raise RuntimeError('USD stage could not be opened')
mpu = float(UsdGeom.GetStageMetersPerUnit(stage))
up_axis = str(UsdGeom.GetStageUpAxis(stage))
print('KEYIF_USDZ_SOURCE ' + json.dumps(dict(metersPerUnit=mpu, upAxis=up_axis)), flush=True)
# USD's unauthored unit defaults to 0.01. Apply it exactly once on both Blender versions.
options = dict(filepath=src, scale=mpu)
if 'apply_unit_conversion_scale' in bpy.ops.wm.usd_import.get_rna_type().properties:
    options['apply_unit_conversion_scale'] = False
bpy.ops.wm.usd_import(**options)
meshes = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH']
count = 0
for obj in meshes:
    obj.data.calc_loop_triangles()
    count += len(obj.data.loop_triangles)
if count > max_triangles:
    for obj in meshes:
        modifier = obj.modifiers.new(name='Keyif triangle budget', type='DECIMATE')
        modifier.decimate_type = 'COLLAPSE'
        modifier.ratio = 0.98 * max_triangles / count
for img in bpy.data.images:
    if img.type in {'RENDER_RESULT', 'COMPOSITING'}:
        continue
    width, height = img.size
    if max(width, height) > max_texture_px:
        ratio = max_texture_px / max(width, height)
        img.scale(max(1, int(width * ratio)), max(1, int(height * ratio)))
        img.pack()
bpy.ops.export_scene.gltf(filepath=dst, export_format='GLB', export_apply=True, export_yup=True, export_image_format='JPEG')
`;

export async function usdzToGlb(usdz: Buffer, signal?: AbortSignal): Promise<Buffer> {
  if (config.BLENDER_MODE === 'off') {
    throw new ConversionError('USDZ uploads need the 3D converter, which is not available here. Upload a GLB instead.', 'USDZ_SOURCE_UNAVAILABLE');
  }
  return blenderConvert(usdz, 'usdz', 'glb', USDZ_IMPORT_SCRIPT, 'USDZ_SOURCE_CONVERSION',
    [String(config.ASSET_MAX_TRIANGLES), String(config.ASSET_MAX_TEXTURE_PX)], signal);
}

const USDZ_SCRIPT = `
import bpy, sys, os
argv = sys.argv[sys.argv.index('--') + 1:]
src, dst = argv[0], argv[1]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
# Quick Look cannot read WebP or other non-PNG/JPEG texture formats.
for index, image in enumerate(bpy.data.images):
    if image.type in {'RENDER_RESULT', 'COMPOSITING'}:
        continue
    extension = os.path.splitext(image.filepath)[1].lower()
    if image.file_format not in {'PNG', 'JPEG'} or extension not in {'.png', '.jpg', '.jpeg'}:
        image.file_format = 'PNG'
        image.filepath_raw = os.path.join(os.path.dirname(dst), 'texture_' + str(index) + '.png')
        image.save()
        if image.packed_file:
            image.unpack(method='REMOVE')
        image.reload()
bpy.context.scene.unit_settings.scale_length = 1.0
options = dict(filepath=dst, convert_orientation=True, export_global_forward_selection='NEGATIVE_Z', export_global_up_selection='Y')
# Blender 4.2 derives metersPerUnit from scene units; 5.x also exposes this setting.
if 'meters_per_unit' in bpy.ops.wm.usd_export.get_rna_type().properties:
    options['meters_per_unit'] = 1.0
bpy.ops.wm.usd_export(**options)
`;

/** Immutable public objects and the app's URL cache must change when the content changes. */
export function usdzObjectKey(assetId: string, productId: string, usdz: Buffer): string {
  const hash = createHash('sha256').update(usdz).digest('hex').slice(0, 12);
  return `products/${productId}/assets/${assetId}.${hash}.usdz`;
}

/** Full GLBs are immutable: identical content reuses a key, new bytes get a new URL. */
export function fullGlbObjectKey(assetId: string, productId: string, buffer: Buffer): string {
  const hash = createHash('sha256').update(buffer).digest('hex').slice(0, 12);
  return `products/${productId}/assets/${assetId}.${hash}.glb`;
}

/** Mobile GLBs are immutable too: identical content reuses a key, new bytes get a new URL. */
export function mobileGlbObjectKey(assetId: string, productId: string, buffer: Buffer): string {
  const hash = createHash('sha256').update(buffer).digest('hex').slice(0, 12);
  return `products/${productId}/assets/${assetId}.mobile.${hash}.glb`;
}

/** Blender imports glTF into Z-up internally; explicitly export Y-up, in metres. */
export async function glbToUsdz(glb: Buffer, signal?: AbortSignal): Promise<Buffer> {
  if (config.BLENDER_MODE === 'off') {
    throw new ConversionError('USDZ conversion is unavailable.', 'USDZ_UNAVAILABLE', false);
  }
  return blenderConvert(glb, 'glb', 'usdz', USDZ_SCRIPT, 'USDZ_CONVERSION', [], signal);
}

/** The closed list of output names, one list for every mode (runner-link.ts; the runner has the same in blender-runner.py). */
export type BlenderOutput = (typeof RUNNER_OUTPUTS)[number];
const ALLOWED_OUTPUTS = new Set<string>(RUNNER_OUTPUTS);
/** The sides, in pixels, a job may ask its PNG outputs to have: previews and review renders, and the photo model's views. */
export const BLENDER_PNG_SIZES = [256, 768] as const;
/** What a job may set beside its outputs. Everything else about a run is fixed. */
export interface BlenderJobLimits {
  /** Every PNG output must be a square of exactly this many pixels. One of BLENDER_PNG_SIZES; 256 when not given. */
  pngSize?: (typeof BLENDER_PNG_SIZES)[number];
  /** How long Blender may run, in whole seconds within the runner's own range. 180 when not given (120 for a local binary). */
  timeoutSeconds?: number;
}
let blenderTail: Promise<unknown> = Promise.resolve();

/**
 * The longest a caller waits for the line before it goes on regardless: one photo-model render at its time limit
 * (480 s), the runner link's margin (120 s) and a minute.
 */
export const BLENDER_LINE_WAIT_MS = 660_000;

/**
 * OC-10a part 3c ("one Blender at a time"): resolves when every Blender job that is in the line NOW has ended, or after
 * `maxMs`, or when `signal` aborts, whichever is first; never rejects (a caller that was stopped looks at its own
 * signal afterwards). A caller with a wall-clock budget over several Blender runs (the scan checkpoint) waits here
 * first and starts its clock afterwards, so the wait behind a slow render no longer counts against it. It reserves
 * nothing: a job that joins the line meanwhile is waited for under the caller's own budget, as before. So above
 * `WORKER_CONCURRENCY` 1 a checkpoint can take up to this wait plus its own timeout. The photo-model queue's jobs do not
 * join the line while an asset job is in flight (`QueueGate`, photo-model-queue.ts), so they do not land inside that budget
 * unless their wait reached its cap (`REPAIR_TASK_TIMEOUT_MS`).
 */
export async function blenderLineIdle(maxMs: number = BLENDER_LINE_WAIT_MS, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    await Promise.race([
      blenderTail.then(() => {}, () => {}),
      new Promise<void>((done) => { timer = setTimeout(done, maxMs); timer.unref(); }),
      new Promise<void>((done) => { onAbort = () => done(); signal?.addEventListener('abort', onAbort, { once: true }); }),
    ]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}

let runnerHost: Promise<BlenderRunnerHost> | undefined;
/**
 * BLENDER_MODE=runner (OC-02): bind the Blender socket once per process. The worker calls this at start so the runner
 * container connects (and reports healthy) before the first job; a job calls it too. A failed bind is retried by the
 * next job. Only a connection that presents BLENDER_RUNNER_TOKEN is the runner (runner-link.ts). A second process (the USDZ backfill) cannot take the worker's socket and gets a BlenderInfrastructureError.
 */
export function startBlenderRunner(log: (message: string) => void = message => console.info(message)): Promise<BlenderRunnerHost> {
  if (!runnerHost) {
    // config.ts requires the token in runner mode; listen() refuses a missing or short one as a plumbing error.
    runnerHost = BlenderRunnerHost.listen({ socketPath: config.BLENDER_SOCKET_PATH, token: config.BLENDER_RUNNER_TOKEN ?? '', log });
    runnerHost.catch(() => { runnerHost = undefined; });
  }
  return runnerHost;
}

/** Runner mode: the same job, its result checked exactly as the other modes check their files. */
async function runnerWorkspace(input: Buffer, from: string, python: string, outputs: BlenderOutput[], extraArgs: string[], signal: AbortSignal | undefined, limits: BlenderJobLimits): Promise<Partial<Record<BlenderOutput, Buffer>>> {
  const host = await startBlenderRunner();
  const timeoutSeconds = limits.timeoutSeconds ?? 180;
  const run = await host.run({ input: `model.${from}`, outputs, args: extraArgs, timeoutSeconds, threads: config.BLENDER_THREADS,
    script: Buffer.from(python, 'utf8'), data: input }, signal);
  // Blender's own verdict: plain errors, as execFile gives them in the other modes (blenderConvert wraps them).
  const stderr = run.stderrTail ? `\n${run.stderrTail}` : '';
  // `killed`, as execFile sets it on a run it ended at its time limit: `plumbingFailure` reads a timeout from it in every mode.
  if (run.timedOut) throw Object.assign(new Error(`Command failed: blender timed out after ${timeoutSeconds} s${stderr}`), { killed: true });
  if (run.exitCode !== 0 || run.signal) throw withBlenderDevice(new Error(`Command failed: blender exited with ${run.signal ?? `code ${run.exitCode}`}${stderr}`), run.lines);
  for (const line of run.lines) if (line.startsWith('KEYIF_USDZ_SOURCE ') || line.startsWith('KEYIF_BLENDER_DEVICE ')) console.info(line);
  const result: Partial<Record<BlenderOutput,Buffer>> = {};
  for (const name of outputs) {
    const bytes = run.outputs.get(name);
    if (!bytes) throw new Error(`Invalid or oversized Blender output: ${name}`);
    validateBlenderOutput(name, bytes, limits.pngSize);
    result[name] = bytes;
  }
  return result;
}

/**
 * Serialize external Blender processes, including source analysis and previews. `limits` are the two things a job may
 * choose (OC-10a part 3b): the side of its PNG outputs and its time limit; both are checked here, in every mode.
 */
export async function blenderWorkspace(input: Buffer, from: string, python: string, outputs: BlenderOutput[], extraArgs: string[] = [], signal?: AbortSignal, limits: BlenderJobLimits = {}): Promise<Partial<Record<BlenderOutput, Buffer>>> {
  if (config.BLENDER_MODE === 'off') throw new ConversionError('Blender is unavailable', 'BLENDER_UNAVAILABLE', false);
  if (input.length > 60 * 1024 * 1024) throw new Error('Blender input exceeds 60 MiB');
  if (!['glb','fbx','usdz'].includes(from) || outputs.length === 0 || outputs.some(n => !ALLOWED_OUTPUTS.has(n)) || new Set(outputs).size !== outputs.length) throw new Error('Invalid Blender workspace contract');
  if (limits.pngSize !== undefined && !(BLENDER_PNG_SIZES as readonly number[]).includes(limits.pngSize)) throw new Error('Invalid Blender workspace contract: PNG size');
  const { min, max } = RUNNER_LIMITS.timeoutSeconds;
  if (limits.timeoutSeconds !== undefined && !(Number.isSafeInteger(limits.timeoutSeconds) && limits.timeoutSeconds >= min && limits.timeoutSeconds <= max)) throw new Error('Invalid Blender workspace contract: time limit');
  const run = blenderTail.catch(() => {}).then(async () => {
    signal?.throwIfAborted();
    if (config.BLENDER_MODE === 'runner') return runnerWorkspace(input, from, python, outputs, extraArgs, signal, limits);
    await mkdir(resolve(config.WORKER_TMP_DIR), { recursive: true });
    const dir = await mkdtemp(join(resolve(config.WORKER_TMP_DIR), `${from}-`));
    const containerName = `keyif-blender-${randomUUID()}`;
    const docker = config.BLENDER_MODE === 'docker';
    try {
      const src = join(dir, `model.${from}`);
      const script = join(dir, 'convert.py');
      await writeFile(src, input);
      await writeFile(script, python);
      const destination = outputs[0]!;
      // --python-exit-code: a Python exception must fail the run (exit 1), not leave a missing/empty output file behind.
      const args = ['--background', '--python-exit-code', '1', '--python', script, '--', src, join(dir, destination), ...extraArgs];
      const options = { timeout: (limits.timeoutSeconds ?? (config.BLENDER_MODE === 'local' ? 120 : 180)) * 1000, maxBuffer: 16 * 1024 * 1024, ...(signal ? { signal } : {}) };
      const { stdout } = await (config.BLENDER_MODE === 'local'
        ? execFileAsync('blender', args, options)
        : execFileAsync('docker', ['run','--rm','--name',containerName,'--network','none','-v', `${dir}:/work`,config.BLENDER_DOCKER_IMAGE,'blender','--background','--python-exit-code','1','--python','/work/convert.py','--',`/work/model.${from}`,`/work/${destination}`,...extraArgs], options))
        .catch((err: unknown) => { throw withBlenderDevice(err, String((err as { stdout?: unknown }).stdout ?? '').split('\n')); });
      for (const line of (stdout ?? '').split('\n')) if (line.startsWith('KEYIF_USDZ_SOURCE ') || line.startsWith('KEYIF_BLENDER_DEVICE ')) console.info(line);
      const stats = await Promise.all(outputs.map(n => lstat(join(dir,n))));
      if (stats.reduce((sum,s) => sum + s.size,0) > RUNNER_LIMITS.totalOutputBytes) throw new Error('Blender outputs exceed total byte cap');
      for (let i=0;i<outputs.length;i++) {
        const name=outputs[i]!, st=stats[i]!;
        if (!st.isFile() || st.isSymbolicLink() || st.size > runnerOutputCap(name, outputs)) throw new Error(`Invalid or oversized Blender output: ${name}`);
      }
      const result: Partial<Record<BlenderOutput,Buffer>> = {};
      for (const name of outputs) {
        const bytes = await readFile(join(dir,name));
        validateBlenderOutput(name,bytes,limits.pngSize);
        result[name]=bytes;
      }
      return result;
    } finally {
      // Killing the docker client does not stop its detached daemon-side process.
      if (docker) await execFileAsync('docker',['rm','-f',containerName],{timeout:5_000,maxBuffer:16*1024*1024}).catch(() => {});
      await rm(dir,{recursive:true,force:true});
    }
  });
  blenderTail = run;
  return run;
}
/**
 * Throws unless `bytes` is what its name says. A PNG must be a square of exactly `pngSize` pixels (256 unless the job
 * says 768), and a 256 px PNG at most 1 MiB as it always was: only a 768 px job gets the larger cap.
 */
export function validateBlenderOutput(name: BlenderOutput, bytes: Buffer, pngSize: number = 256): void {
  if (name.endsWith('.png') && pngSize === 256 && bytes.length > RUNNER_PREVIEW_PNG_BYTES) throw new Error(`Invalid or oversized Blender output: ${name}`);
  if (name.endsWith('.glb') && (bytes.length < 20 || bytes.toString('ascii',0,4) !== 'glTF' || bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== bytes.length)) throw new Error('Malformed GLB output');
  if (name.endsWith('.usdz') && (bytes.length < 4 || bytes.readUInt32LE(0) !== 0x04034b50)) throw new Error('Malformed USDZ output');
  if (name.endsWith('.json')) JSON.parse(bytes.toString('utf8'));
  if (name.endsWith('.png') && (bytes.length < 33 || !bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || bytes.toString('ascii',12,16) !== 'IHDR' || bytes.readUInt32BE(16) !== pngSize || bytes.readUInt32BE(20) !== pngSize)) throw new Error('Malformed PNG output');
}
async function blenderConvert(input: Buffer, from: string, to: string, python: string, code: string, extraArgs: string[] = [], signal?: AbortSignal): Promise<Buffer> {
  try {
    const name = `model.${to}` as BlenderOutput;
    return (await blenderWorkspace(input,from,python,[name],extraArgs,signal))[name]!;
  } catch (err) {
    // A plumbing failure is not the file's fault: it must end FAILED and be retried, never REJECTED.
    if (err instanceof ConversionError || err instanceof BlenderInfrastructureError) throw err;
    const failure = new ConversionError(`The ${from.toUpperCase()} file could not be converted to ${to.toUpperCase()}.`, code, true, (err as Error).message);
    const plumbing = plumbingFailure(err);
    if (plumbing) failure.plumbing = plumbing;
    throw failure;
  }
}

/** glTF (JSON) with external buffers cannot be resolved from a single upload; embedded/base64 files work. */
export async function gltfJsonToGlb(gltf: Buffer): Promise<Buffer> {
  const { NodeIO } = await import('@gltf-transform/core');
  const { ALL_EXTENSIONS } = await import('@gltf-transform/extensions');
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  try {
    requireParsableJson(gltf);
    const json = JSON.parse(gltf.toString('utf8'));
    requireDeclaredDataFits({ json, resources: {} });
    const doc = await io.readJSON({ json, resources: {} });
    return Buffer.from(await io.writeBinary(doc));
  } catch (err) {
    if (err instanceof GlbRefusedError) throw err;
    throw new ConversionError(
      'The glTF file could not be read. Upload a .glb, or a .gltf with embedded buffers and textures.',
      'GLTF_UNREADABLE', true, (err as Error).message,
    );
  }
}
