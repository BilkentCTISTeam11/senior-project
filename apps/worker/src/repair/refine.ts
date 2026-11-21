/**
 * OC-11 slice 2a: the Blender side of the refinement layer's T1 operations, and the candidate's views.
 *
 *  - `applyRefineT1`: `refine.py` (remove_debris, remove_piece, close_hole, cap_tube_end) on one candidate.
 *  - `turnSideDown` / `turnBack`: the wall slab reuses slice 1's `remove_floor` unchanged: the candidate is turned so the
 *    named side faces down, measured and cut as a floor, then turned back (`refine-jobs.ts`).
 *  - `renderCandidate`: the six orthographic views of `render.py`, rendered at 768 px (a size the runner already admits) and
 *    reduced to 512 px with a light 10 x 10 grid, so the model can name a region by its fractions.
 */
import { readFile } from 'node:fs/promises';
import { type Document } from '@gltf-transform/core';
import { flatten } from '@gltf-transform/functions';
import sharp from 'sharp';
import { blenderWorkspace } from '../convert.js';
import { readGlb, writeGlb } from '../glb.js';
import { boundsSchema, parseReport, VIEWS, type AnalysisReport, type DeclaredSize, type View } from './contracts.js';
import { REFINE_RENDER_SIZE, refineMetricsSchema, type RefineMetrics, type RefinePyOp, type RefineRegion, type RefineTubeMaterial } from './refine-contracts.js';
import { MATERIAL_LOOKS } from '@keyif/scene-engine/blueprint';
import { TUBE_LIMITS } from './refine-checks.js';

/** The first line of repair.py's main section: everything before it is definitions and the header that reads the argv. */
export const REPAIR_MAIN_MARKER = '# OC-07: a v2 report carries the turn that puts the scan\'s front at +Z.';

/** repair.py's definitions and header only (its main section would export the model and stop). */
export function repairDefinitions(source: string): string {
  const at = source.indexOf(REPAIR_MAIN_MARKER);
  if (at < 0 || source.indexOf(REPAIR_MAIN_MARKER, at + 1) >= 0) throw new Error('repair.py main marker not found exactly once');
  return source.slice(0, at);
}

export interface RefinePyOperation {
  id: string; op: RefinePyOp; regions: readonly RefineRegion[];
  /** `replace_tube` only (slice 3): the part kind (twins of one kind are compared) and the replaced tube's surface. */
  part?: string; material?: RefineTubeMaterial;
}

/**
 * `refine.py` on one candidate (T1 operations, and since slice 3 the T3 `replace_tube` of `tube.py`). `frame` is the frame of
 * the renders the regions refer to; `closedSide` the 07e record's side, never acted on. The argument is one JSON entry with
 * fixed keys (repair.py's header reads `operations` and `surfaceArea`; neither is used here); `tubeLimits` are the step
 * checks' own limits (`TUBE_LIMITS`), so the operation refuses what the checks would refuse.
 */
export async function applyRefineT1(glb: Buffer, operations: readonly RefinePyOperation[], frame: AnalysisReport['bounds'],
  closedSide: View | null, signal?: AbortSignal): Promise<{ glb: Buffer; metrics: RefineMetrics }> {
  const helper = await readFile(new URL('./analyse.py', import.meta.url), 'utf8');
  // floor.py and tube.py only define functions (tube.py reuses floor.py's circle fit); refine.py's main section calls them.
  const floor = await readFile(new URL('./floor.py', import.meta.url), 'utf8');
  const repair = repairDefinitions(await readFile(new URL('./repair.py', import.meta.url), 'utf8'));
  const tube = await readFile(new URL('./tube.py', import.meta.url), 'utf8');
  const refine = await readFile(new URL('./refine.py', import.meta.url), 'utf8');
  // The chrome look is the editor's own (`MATERIAL_LOOKS.metal_chrome` of scene-engine), never a copy of its numbers.
  const chrome = { metallic: MATERIAL_LOOKS.metal_chrome.metallic, roughness: MATERIAL_LOOKS.metal_chrome.roughness };
  const report = { operations: [], surfaceArea: 0, refine: { frame: boundsSchema.parse(frame), closedSide, tubeLimits: TUBE_LIMITS, chrome,
    ops: operations.map((o) => ({ id: o.id, op: o.op, regions: o.regions.map((r) => ({ view: r.view, box: [...r.box] })),
      ...(o.part ? { part: o.part } : {}), ...(o.material ? { material: o.material } : {}) })) } };
  // All five sources are controlled package resources; the report is one argv entry, never Python source.
  const outputs = await blenderWorkspace(glb, 'glb', `${helper}\n${floor}\n${repair}\n${tube}\n${refine}`, ['model.glb', 'metrics.json'], [JSON.stringify(report)], signal);
  return { glb: outputs['model.glb']!, metrics: parseReport(outputs['metrics.json']!, refineMetricsSchema) };
}

/** The candidate's six views: 768 px from render.py, reduced to 512 px with the grid. PNG, in VIEWS order. */
export async function renderCandidate(glb: Buffer, frame: AnalysisReport['bounds'], signal?: AbortSignal): Promise<Record<View, Buffer>> {
  const python = await readFile(new URL('./render.py', import.meta.url), 'utf8');
  const outputs = await blenderWorkspace(glb, 'glb', python, VIEWS.map((v) => `${v}.png` as const), [JSON.stringify(boundsSchema.parse(frame)), '768'],
    signal, { pngSize: 768 });
  const result = {} as Record<View, Buffer>;
  for (const view of VIEWS) result[view] = await withGrid(outputs[`${view}.png`]!);
  return result;
}

/** A light 10 x 10 grid (thin, half-transparent lines) over a view reduced to 512 px. */
export async function withGrid(png: Buffer): Promise<Buffer> {
  const size = REFINE_RENDER_SIZE;
  const lines: string[] = [];
  for (let i = 1; i < 10; i++) {
    const at = (size * i) / 10;
    lines.push(`<line x1="${at}" y1="0" x2="${at}" y2="${size}"/>`, `<line x1="0" y1="${at}" x2="${size}" y2="${at}"/>`);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><g stroke="#ffffff" stroke-opacity="0.35" stroke-width="1">${lines.join('')}</g></svg>`;
  const gridded = await sharp(png).resize(size, size, { fit: 'fill' }).composite([{ input: Buffer.from(svg), top: 0, left: 0 }]).png().toBuffer();
  const full = await sharp(gridded).png({ compressionLevel: 9 }).toBuffer();
  // The API reads a review object of at most 512 KiB (`REVIEW_OBJECT_MAX_BYTES`): a busy view is stored with a palette instead.
  return full.length <= REFINE_PNG_MAX_BYTES ? full : sharp(gridded).png({ compressionLevel: 9, palette: true, colours: 256, dither: 0.5 }).toBuffer();
}

/** Under the API's review-object cap (512 KiB) with a margin. */
export const REFINE_PNG_MAX_BYTES = 480 * 1024;

/** A quarter turn (glTF axes) that takes the outward direction of `side` to -Y (down), as a unit quaternion [x, y, z, w]. */
export function sideDownRotation(side: 'front' | 'back' | 'left' | 'right'): [number, number, number, number] {
  const h = Math.SQRT1_2;
  switch (side) {
    // +Z (back) to -Y: +90 deg about X; -Z (front) to -Y: -90 deg about X.
    case 'back': return [h, 0, 0, h];
    case 'front': return [-h, 0, 0, h];
    // -X (left) to -Y: +90 deg about Z; +X (right) to -Y: -90 deg about Z.
    case 'left': return [0, 0, h, h];
    case 'right': return [0, 0, -h, h];
  }
}

const inverse = ([x, y, z, w]: [number, number, number, number]): [number, number, number, number] => [-x, -y, -z, w];

async function rotated(glb: Buffer, rotation: [number, number, number, number]): Promise<Buffer> {
  const doc: Document = await readGlb(glb);
  const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
  if (!scene) throw new Error('Candidate has no scene');
  const pivot = doc.createNode('keyif-refine-turn');
  for (const child of scene.listChildren()) {
    scene.removeChild(child);
    pivot.addChild(child);
  }
  pivot.setRotation(rotation);
  scene.addChild(pivot);
  await doc.transform(flatten());
  return writeGlb(doc);
}

/** The candidate turned so `side` faces down (the wall slab becomes a floor slab), and the declared size in that frame. */
export async function turnSideDown(glb: Buffer, side: 'front' | 'back' | 'left' | 'right', declared: DeclaredSize): Promise<{ glb: Buffer; declared: DeclaredSize }> {
  const turned = side === 'left' || side === 'right'
    ? { width: declared.height, depth: declared.depth, height: declared.width }
    : { width: declared.width, depth: declared.height, height: declared.depth };
  return { glb: await rotated(glb, sideDownRotation(side)), declared: turned };
}

/** The opposite turn of `turnSideDown`. */
export async function turnBack(glb: Buffer, side: 'front' | 'back' | 'left' | 'right'): Promise<Buffer> {
  return rotated(glb, inverse(sideDownRotation(side)));
}
