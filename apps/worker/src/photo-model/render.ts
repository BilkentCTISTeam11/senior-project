/** OC-01 — renders of a photo-model GLB through the local Blender runner (`render.py`), and what is measured on them. */
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import type { BlueprintSize } from '@keyif/scene-engine/blueprint';
import { runBlenderLocal, type BlenderLocalRun } from '../blender/runner.js';
import { blenderGpuSettingsFromEnv, runWithBlenderGpu, type BlenderGpuSettings } from '../blender/gpu.js';
import { buildParametricBox, normalizeGlb, readGlb, writeGlb } from '../glb.js';
import { closeupArgument, type CloseupFrame } from './closeups.js';

export const VIEW_NAMES = ['front', 'front_left', 'front_right', 'left', 'top_front', 'back_left'] as const;
export type ViewName = (typeof VIEW_NAMES)[number];
export const MASK_VIEWS = ['front', 'side', 'top'] as const;

export interface RenderOptions {
  tmpRoot: string;
  /** Square image size in pixels. */
  sizePx: number;
  samples: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Cycles device (default: BLENDER_GPU / BLENDER_GPU_DEVICES / BLENDER_GPU_MIN_FREE_MB from the environment). */
  gpu?: BlenderGpuSettings;
}

const script = () => readFile(new URL('./render.py', import.meta.url), 'utf8');

/** One Blender run of `render.py` on the GPU when BLENDER_GPU allows it; a failed GPU run is repeated once on the CPU. */
async function runRender(run: Omit<BlenderLocalRun, 'script'>, gpu: BlenderGpuSettings | undefined, label: string): Promise<Record<string, Buffer>> {
  return runWithBlenderGpu(await script(), gpu ?? blenderGpuSettingsFromEnv(), (source) => runBlenderLocal({ ...run, script: source }), label, run.signal);
}
const sizeArgs = (size: BlueprintSize) => [String(size.width), String(size.depth), String(size.height)];

/** Six perspective views of the model in a neutral studio, framed on the declared box. */
export async function renderViews(glb: Buffer, size: BlueprintSize, options: RenderOptions): Promise<Record<ViewName, Buffer>> {
  return (await renderViewsAndCloseups(glb, size, [], options)).views;
}

/**
 * The six views and, in the same studio and the same Blender run, one orthographic close-up per frame (in the order
 * given). `glb` is the normalised model; the frames already carry its offset (`closeupFrame`).
 */
export async function renderViewsAndCloseups(
  glb: Buffer,
  size: BlueprintSize,
  frames: readonly CloseupFrame[],
  options: RenderOptions,
): Promise<{ views: Record<ViewName, Buffer>; closeups: Buffer[] }> {
  // The runner's file names have no hyphen and a close-up id may: the files are numbered here and named by the caller.
  const names = frames.map((_, index) => `closeup_${index}.png`);
  const outputs = await runRender({
    tmpRoot: options.tmpRoot,
    inputs: { 'model.glb': glb },
    outputs: [...VIEW_NAMES.map((view) => `${view}.png`), ...names],
    args: ['views', String(options.sizePx), String(options.samples), ...sizeArgs(size), ...(frames.length > 0 ? [closeupArgument(frames)] : [])],
    timeoutMs: options.timeoutMs ?? 900_000,
    ...(options.signal ? { signal: options.signal } : {}),
  }, options.gpu, 'photo-model views');
  return {
    views: Object.fromEntries(VIEW_NAMES.map((view) => [view, outputs[`${view}.png`]!])) as Record<ViewName, Buffer>,
    closeups: names.map((name) => outputs[name]!),
  };
}

const maskName = (yaw: number, view: string) => `mask_${yaw}_${view}.png`;

/**
 * Orthographic silhouettes from the front, the side and above, for each yaw of the model: alpha is the silhouette,
 * the red channel is depth (see `render.py`).
 */
export async function renderMasks(
  glb: Buffer,
  size: BlueprintSize,
  options: Omit<RenderOptions, 'samples'> & { yaws: readonly number[] },
): Promise<Record<string, Buffer>> {
  return runRender({
    tmpRoot: options.tmpRoot,
    inputs: { 'model.glb': glb },
    outputs: options.yaws.flatMap((yaw) => MASK_VIEWS.map((view) => maskName(yaw, view))),
    args: ['masks', String(options.sizePx), '1', ...sizeArgs(size), options.yaws.join(',')],
    timeoutMs: options.timeoutMs ?? 600_000,
    ...(options.signal ? { signal: options.signal } : {}),
  }, options.gpu, 'photo-model masks');
}

/** Red (depth) and alpha of a mask as 16-bit samples. */
async function maskPixels(png: Buffer): Promise<{ depth: Uint16Array; alpha: Uint16Array; pixels: number }> {
  const { data, info } = await sharp(png).ensureAlpha().toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer({ resolveWithObject: true });
  const samples = new Uint16Array(data.buffer, data.byteOffset, data.byteLength / 2);
  const pixels = info.width * info.height;
  const depth = new Uint16Array(pixels);
  const alpha = new Uint16Array(pixels);
  for (let i = 0; i < pixels; i++) {
    depth[i] = samples[i * info.channels]!;
    alpha[i] = samples[i * info.channels + info.channels - 1]!;
  }
  return { depth, alpha, pixels };
}

export interface MaskComparison {
  /** Intersection over union of the two silhouettes; a pixel counts when its alpha is above 10 %. */
  iou: number;
  /** Mean absolute depth difference, in metres, over the pixels both silhouettes cover fully; null when there are none. */
  depth: number | null;
}

/** Compares two masks of the same size. `radius` is half the diagonal of the declared box (the depth scale). */
export async function compareMasks(a: Buffer, b: Buffer, radius: number): Promise<MaskComparison> {
  const [ma, mb] = await Promise.all([maskPixels(a), maskPixels(b)]);
  if (ma.pixels !== mb.pixels) throw new Error('Masks differ in size');
  let intersection = 0;
  let union = 0;
  let solid = 0;
  let difference = 0;
  for (let i = 0; i < ma.pixels; i++) {
    const inA = ma.alpha[i]! > 6553;
    const inB = mb.alpha[i]! > 6553;
    if (inA && inB) intersection++;
    if (inA || inB) union++;
    // Edge pixels blend the surface with the empty background, so depth is read only where both are solid.
    if (ma.alpha[i]! > 64880 && mb.alpha[i]! > 64880) {
      solid++;
      difference += Math.abs(ma.depth[i]! - mb.depth[i]!);
    }
  }
  return {
    iou: union === 0 ? 0 : intersection / union,
    depth: solid === 0 ? null : (difference / solid / 65535) * 2 * radius,
  };
}

export interface SilhouetteScore {
  /** Mean silhouette IoU over the three views. */
  iou: number;
  /** Mean absolute error of the front depth map in centimetres: fronts, recesses, legs and which side is the front. */
  frontDepthCm: number | null;
  views: Record<(typeof MASK_VIEWS)[number], number>;
}

const radiusOf = (size: BlueprintSize) => 0.5 * Math.hypot(size.width, size.depth, size.height);
const normalised = async (glb: Buffer) => writeGlb(await normalizeGlb(await readGlb(glb)));

async function scoreAgainst(mine: Record<string, Buffer>, theirs: Record<string, Buffer>, size: BlueprintSize): Promise<SilhouetteScore> {
  const views = { front: 0, side: 0, top: 0 };
  let frontDepth: number | null = null;
  for (const view of MASK_VIEWS) {
    const compared = await compareMasks(mine[maskName(0, view)]!, theirs[maskName(0, view)]!, radiusOf(size));
    views[view] = compared.iou;
    if (view === 'front') frontDepth = compared.depth;
  }
  return { iou: (views.front + views.side + views.top) / 3, frontDepthCm: frontDepth === null ? null : frontDepth * 100, views };
}

export interface ReferenceScore extends SilhouetteScore {
  /** The same measures for a plain box of the declared size: what a model must beat to have said anything. */
  box: Pick<SilhouetteScore, 'iou' | 'frontDepthCm'>;
}

/**
 * Compares a built model with a reference model of the same declared size. Both are normalised first (centred, on
 * the floor) and compared as they stand: the reference must already face +Z. Searching for the reference's best turn
 * would hide a model built back to front, and would measure the box against whichever side of the reference is flat.
 */
export async function silhouetteScore(
  built: Buffer,
  reference: Buffer,
  size: BlueprintSize,
  options: Omit<RenderOptions, 'samples'>,
): Promise<ReferenceScore> {
  const masks = async (glb: Buffer) => renderMasks(await normalised(glb), size, { ...options, yaws: [0] });
  const theirs = await masks(reference);
  const score = await scoreAgainst(await masks(built), theirs, size);
  const baseline = await scoreAgainst(await masks(await buildParametricBox(size)), theirs, size);
  return { ...score, box: { iou: baseline.iou, frontDepthCm: baseline.frontDepthCm } };
}
