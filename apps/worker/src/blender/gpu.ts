/**
 * Cycles on the GPU (BLENDER_GPU). The `blender` service gets the host's NVIDIA GPU through CDI
 * (infra/docker-compose.prod.yml); the worker decides per job whether a Cycles render uses it, by putting a short
 * prelude in front of the render script. The runner and its sandbox stay as they are (OC-02): Blender still starts
 * with --factory-startup and an environment built from scratch, so the settings travel inside the prelude.
 *
 * The prelude is the shared helper `keyif_blender_gpu.py` (also used by the offline catalogue render tools), loaded as
 * a module, plus one `enable_gpu(...)` call: the first available device of BLENDER_GPU_DEVICES (OPTIX, then CUDA) when
 * the GPU has at least BLENDER_GPU_MIN_FREE_MB free (or when free memory cannot be read), else the CPU. The chosen
 * device is printed as a `KEYIF_BLENDER_DEVICE {json}` line, which the worker logs.
 */
import { readFileSync } from 'node:fs';

export type BlenderGpuMode = 'auto' | 'off';
export const BLENDER_GPU_KINDS = ['OPTIX', 'CUDA'] as const;
export type BlenderGpuKind = (typeof BLENDER_GPU_KINDS)[number];
export const BLENDER_GPU_DEFAULT_MIN_FREE_MB = 2048;

export interface BlenderGpuSettings {
  mode: BlenderGpuMode;
  devices: readonly BlenderGpuKind[];
  minFreeMb: number;
}

let helperSource: string | undefined;
/** `keyif_blender_gpu.py` next to this module (src, or dist where the build copies it). */
export const blenderGpuHelperSource = (): string =>
  (helperSource ??= readFileSync(new URL('./keyif_blender_gpu.py', import.meta.url), 'utf8'));

export function blenderGpuPrelude(settings: Pick<BlenderGpuSettings, 'devices' | 'minFreeMb'>): string {
  const devices = settings.devices.filter((d) => (BLENDER_GPU_KINDS as readonly string[]).includes(d));
  if (devices.length === 0) throw new Error('BLENDER_GPU_DEVICES must name OPTIX and/or CUDA');
  if (!Number.isInteger(settings.minFreeMb) || settings.minFreeMb < 0) throw new Error('BLENDER_GPU_MIN_FREE_MB must be a non-negative integer');
  const order = devices.map((d) => `'${d}'`).join(', ');
  // JSON string literals are valid Python string literals: the helper's source is carried verbatim.
  return `# KEYIF Blender GPU prelude (BLENDER_GPU=auto): picks the Cycles device for this job, else the CPU.
def _keyif_blender_gpu():
    import sys, types
    module = types.ModuleType('keyif_blender_gpu')
    module.__file__ = 'keyif_blender_gpu.py'
    try:
        exec(compile(${JSON.stringify(blenderGpuHelperSource())}, 'keyif_blender_gpu.py', 'exec'), module.__dict__)
        sys.modules['keyif_blender_gpu'] = module
        module.enable_gpu(mode='auto', devices=(${order},), min_free_mb=${settings.minFreeMb})
    except Exception as error:
        print('KEYIF_BLENDER_DEVICE {"device": "CPU", "freeMb": null, "reason": "prelude: ' + type(error).__name__ + '"}', flush=True)
_keyif_blender_gpu()
del _keyif_blender_gpu
`;
}

/** The render script as Blender should get it: unchanged when the GPU is off. */
export function withBlenderGpu(script: string, settings: BlenderGpuSettings): string {
  return settings.mode === 'off' ? script : blenderGpuPrelude(settings) + script;
}

/** BLENDER_GPU_DEVICES: a comma-separated list such as "OPTIX,CUDA". */
export function parseBlenderGpuDevices(value: string): BlenderGpuKind[] {
  const kinds = value.split(',').map((v) => v.trim().toUpperCase()).filter(Boolean);
  const bad = kinds.filter((k) => !(BLENDER_GPU_KINDS as readonly string[]).includes(k));
  if (bad.length || kinds.length === 0) throw new Error(`BLENDER_GPU_DEVICES: expected OPTIX and/or CUDA, got "${value}"`);
  return [...new Set(kinds)] as BlenderGpuKind[];
}

/**
 * The settings from an environment, for callers without the worker's validated config (the OC-01 photo-model CLI).
 * Anything malformed turns the GPU off rather than failing the run.
 */
export function blenderGpuSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): BlenderGpuSettings {
  const off: BlenderGpuSettings = { mode: 'off', devices: [...BLENDER_GPU_KINDS], minFreeMb: BLENDER_GPU_DEFAULT_MIN_FREE_MB };
  if ((env.BLENDER_GPU ?? 'auto').trim().toLowerCase() !== 'auto') return off;
  const minFreeMb = Number(env.BLENDER_GPU_MIN_FREE_MB ?? BLENDER_GPU_DEFAULT_MIN_FREE_MB);
  if (!Number.isInteger(minFreeMb) || minFreeMb < 0 || minFreeMb > 65_536) return off;
  try {
    return { mode: 'auto', devices: parseBlenderGpuDevices(env.BLENDER_GPU_DEVICES ?? 'OPTIX,CUDA'), minFreeMb };
  } catch {
    return off;
  }
}

/** Logs the `KEYIF_BLENDER_DEVICE` lines of a Blender run's stdout. */
export function logBlenderDevice(lines: Iterable<string>, label: string): void {
  for (const line of lines) if (line.startsWith('KEYIF_BLENDER_DEVICE ')) console.info(`${label}: ${line}`);
}

/**
 * Runs a Blender job with the GPU prelude; a GPU run that fails (for example out of memory because the shared GPU
 * filled up during the job) is repeated once on the CPU, without the prelude, so the GPU can only make a render faster,
 * never make it fail. No retry with the GPU off or after an abort.
 */
export async function runWithBlenderGpu<T>(
  script: string,
  settings: BlenderGpuSettings,
  run: (script: string) => Promise<T>,
  label: string,
  signal?: AbortSignal,
): Promise<T> {
  try {
    return await run(withBlenderGpu(script, settings));
  } catch (error) {
    if (settings.mode === 'off' || signal?.aborted) throw error;
    console.warn(`${label} failed with BLENDER_GPU=auto; retrying on the CPU: ${(error as Error).message.split('\n')[0]}`);
    return run(script);
  }
}
