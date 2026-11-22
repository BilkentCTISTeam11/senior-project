import { readFile } from 'node:fs/promises';
import { blenderWorkspace } from '../convert.js';
import { config } from '../config.js';
import { parseBlenderGpuDevices, withBlenderGpu, type BlenderGpuSettings } from '../blender/gpu.js';
import { boundsSchema, VIEWS, type AnalysisReport, type View } from './contracts.js';

/** From the validated config; a config without the GPU fields (older env, partial test doubles) means "off". */
export const blenderGpuSettings = (): BlenderGpuSettings => {
  const c = config as Partial<typeof config>;
  if (c.BLENDER_GPU !== 'auto') return { mode: 'off', devices: ['OPTIX', 'CUDA'], minFreeMb: 0 };
  return { mode: 'auto', devices: parseBlenderGpuDevices(c.BLENDER_GPU_DEVICES ?? 'OPTIX,CUDA'), minFreeMb: c.BLENDER_GPU_MIN_FREE_MB ?? 2048 };
};

/**
 * The six review previews (Cycles). With BLENDER_GPU=auto the render may run on the GPU; a GPU run that fails (for example
 * out of memory because the shared GPU filled up during the job) is repeated once on the CPU, so the GPU can only make a
 * preview faster, never make it fail.
 */
export async function renderScan(glb: Buffer, bounds: AnalysisReport['bounds'], signal?: AbortSignal, gpu: BlenderGpuSettings = blenderGpuSettings()): Promise<Record<View,Buffer>> {
  const frame = boundsSchema.parse(bounds);
  const python = await readFile(new URL('./render.py',import.meta.url),'utf8');
  const run = (script: string) => blenderWorkspace(glb,'glb',script,VIEWS.map(v => `${v}.png` as const),[JSON.stringify(frame)],signal);
  let outputs;
  try {
    outputs = await run(withBlenderGpu(python, gpu));
  } catch (error) {
    if (gpu.mode === 'off' || signal?.aborted) throw error;
    console.warn(`repair render failed with BLENDER_GPU=auto; retrying on the CPU: ${(error as Error).message}`);
    outputs = await run(python);
  }
  return Object.fromEntries(VIEWS.map(v => [v,outputs[`${v}.png`]!])) as Record<View,Buffer>;
}
/** glTF Y-up to Blender Z-up: (x,y,z) -> (x,-z,y). */
export const gltfToBlender = ([x,y,z]:readonly number[]):number[] => [x!,-z!,y!];
export const VIEW_DIRECTIONS: Record<View,readonly number[]> = {front:[0,0,-1],back:[0,0,1],left:[-1,0,0],right:[1,0,0],top:[0,1,0],bottom:[0,-1,0]};
