import { readFile } from 'node:fs/promises';
import { blenderWorkspace } from '../convert.js';
import { boundsSchema, VIEWS, VIEW_DIRECTIONS, type AnalysisReport, type View } from './contracts.js';
export { VIEW_DIRECTIONS };
export async function renderScan(glb: Buffer, bounds: AnalysisReport['bounds'], signal?: AbortSignal): Promise<Record<View,Buffer>> {
  const frame = boundsSchema.parse(bounds);
  const python = await readFile(new URL('./render.py',import.meta.url),'utf8');
  const outputs = await blenderWorkspace(glb,'glb',python,VIEWS.map(v => `${v}.png` as const),[JSON.stringify(frame)],signal);
  return Object.fromEntries(VIEWS.map(v => [v,outputs[`${v}.png`]!])) as Record<View,Buffer>;
}
/** glTF Y-up to Blender Z-up: (x,y,z) -> (x,-z,y). */
export const gltfToBlender = ([x,y,z]:readonly number[]):number[] => [x!,-z!,y!];
