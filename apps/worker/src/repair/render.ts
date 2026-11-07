import { readFile } from 'node:fs/promises';
import { blenderWorkspace } from '../convert.js';
import { boundsSchema, VIEWS, type AnalysisReport, type View } from './contracts.js';
export async function renderScan(glb: Buffer, bounds: AnalysisReport['bounds'], signal?: AbortSignal): Promise<Record<View,Buffer>> {
  const frame = boundsSchema.parse(bounds);
  const python = await readFile(new URL('./render.py',import.meta.url),'utf8');
  const outputs = await blenderWorkspace(glb,'glb',python,VIEWS.map(v => `${v}.png` as const),[JSON.stringify(frame)],signal);
  return Object.fromEntries(VIEWS.map(v => [v,outputs[`${v}.png`]!])) as Record<View,Buffer>;
}
/** glTF Y-up to Blender Z-up: (x,y,z) -> (x,-z,y). */
export const gltfToBlender = ([x,y,z]:readonly number[]):number[] => [x!,-z!,y!];
export const VIEW_DIRECTIONS: Record<View,readonly number[]> = {front:[0,0,-1],back:[0,0,1],left:[-1,0,0],right:[1,0,0],top:[0,1,0],bottom:[0,-1,0]};
