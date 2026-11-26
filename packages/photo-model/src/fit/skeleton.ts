/**
 * OC-12 S7a (docs/tasks/capture/OC-12-measured-skeleton.md §13.1, S7 targets): a guided capture's manifest v2 and its
 * depth files → the vendor's `SkeletonResult` (the contract the phone's `SkeletonResultCard` shows). Pure: it is given
 * the manifest and the files' bytes, it reads, stores and calls nothing.
 *
 * The phone reads the same contract with `parseSkeletonResult` (`apps/mobile/src/objectCapture/skeletonResult.ts`);
 * both are tested against `__fixtures__/skeleton-result.json` and `__fixtures__/skeleton-result.invalid.json`. A change
 * here is made there too.
 *
 * Rules (S7 decisions):
 * - The template map: the manifest's `cantilever_chair` is fitted with `cantilever_chair_v2` (§13.2).
 * - Without a declared size, the cloud's own extent is the fit's declared size; the result says `declared: null` and
 *   never disagrees.
 * - A fit with a parameter on its bound (`boundSaturated`, §12.4) is "template does not match": `fitted: null`.
 * - The bottom is never in `unseen` in v1 (the templates stand on the floor and the plan has no bottom view).
 * - Synchronous: `done`, or `failed` at the step it failed at.
 */
import { captureDepthFrames, type CaptureFileBytes, type CaptureManifest, type CaptureSide, type CaptureTemplateId } from './capture.js';
import { productCloud, type DepthFrame, type ProductCloud } from './depth.js';
import { fit, type FitReport } from './fit.js';
import type { FitTemplateId } from './templates.js';

export const SKELETON_STAGES = ['measured', 'parts', 'material', 'check', 'done', 'failed'] as const;
export type SkeletonStage = (typeof SKELETON_STAGES)[number];
export const SKELETON_STEPS = ['measured', 'parts', 'material', 'check'] as const;
export type SkeletonStep = (typeof SKELETON_STEPS)[number];
export interface SkeletonSize { width: number; depth: number; height: number }

/** The vendor's view of a measured-skeleton run. Sizes in metres. */
export interface SkeletonResult {
  stage: SkeletonStage;
  /** Only with `stage: 'failed'`: the step it failed at. */
  failedAt?: SkeletonStep;
  /** Null when the run failed or the template does not match (§12.4). */
  fitted: SkeletonSize | null;
  declared: SkeletonSize | null;
  unseen: CaptureSide[];
  declaredUnseen: CaptureSide[];
  bottomVisible: boolean;
  declaredDisagrees: boolean;
  templateMatch: boolean;
}

export const SKELETON_TEMPLATE: Readonly<Record<CaptureTemplateId, FitTemplateId>> = {
  cantilever_chair: 'cantilever_chair_v2',
  four_leg_chair: 'four_leg_chair',
  box_cabinet: 'box_cabinet',
  armchair: 'armchair',
};

/** Fewer product points than this is "not measured". */
export const SKELETON_MIN_POINTS = 200;
/**
 * Review finding 1 (S7a): the largest depth map one frame may have, ARKit's `sceneDepth` (256 × 192). A larger one is
 * refused before any pixel is read (`DEPTH_TOO_LARGE`): a 1 MB file of 512 × 512 Float32 was measured at 24 s for 40 frames.
 */
export const SKELETON_MAX_FRAME_DEPTH_PIXELS = 256 * 192;
/**
 * At most this many depth pixels are back-projected: the view frames with depth are taken in capture order (the planned
 * views come first) until the next would pass it; the rest are not used. 40 frames of 256 × 192 (1.97 M pixels) were
 * measured at 4.1 s and 1.18 GB; 12 such frames is 0.59 M. Every pixel of a used frame is kept: thinning the pixels
 * instead (every 2nd or 3rd) broke the product's isolation (2 cm voxels lose their neighbours; measured in the S7 tests).
 */
export const SKELETON_MAX_PROJECTED_PIXELS = 12 * 256 * 192;

/**
 * A depth or confidence file whose length does not match the size the manifest gives it (`DEPTH_INVALID`), or a depth
 * map larger than `SKELETON_MAX_FRAME_DEPTH_PIXELS` (`DEPTH_TOO_LARGE`). The route answers 400 with the code.
 */
export class CaptureDepthError extends Error {
  constructor(message: string, readonly code: 'DEPTH_INVALID' | 'DEPTH_TOO_LARGE' = 'DEPTH_INVALID') {
    super(message);
    this.name = 'CaptureDepthError';
  }
}

/** How many of these frames (pixels each, in order) are used: as many as fit under the cap, at least one. */
export function skeletonFramesWithin(pixels: readonly number[], cap = SKELETON_MAX_PROJECTED_PIXELS): number {
  let total = 0;
  let count = 0;
  for (const p of pixels) {
    if (count > 0 && total + p > cap) break;
    total += p;
    count += 1;
  }
  return count;
}

export interface SkeletonRun {
  result: SkeletonResult;
  /** The fit's report when the fit ran (for logs and tests; never sent to the vendor). */
  report: FitReport | null;
  /** The product points the fit was given. */
  pointCount: number;
  /** The depth frames the cloud was made from (`skeletonFramesWithin`). */
  framesUsed: number;
}

/** Test seam: the fit to run (default `fit`). */
export interface SkeletonDeps {
  fit?: typeof fit;
}

const SIDES: readonly CaptureSide[] = ['front', 'back', 'left', 'right', 'top', 'bottom'];

function extent(cloud: ProductCloud): SkeletonSize | null {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, maxY = -Infinity;
  for (const p of cloud.points) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z); maxY = Math.max(maxY, p.y);
  }
  const size = { width: maxX - minX, depth: maxZ - minZ, height: maxY };
  return size.width > 0 && size.depth > 0 && size.height > 0 ? size : null;
}

/**
 * The result of a capture. Throws `CaptureDepthError` when a depth or confidence file has the wrong length; every other
 * problem is a `failed` result. Only view frames (planned or manual) make the cloud: a close-up's depth is of a detail.
 */
export function skeletonResultOf(manifest: CaptureManifest, bytes: CaptureFileBytes, deps: SkeletonDeps = {}): SkeletonRun {
  const base = {
    fitted: null, declared: manifest.declared, unseen: [], declaredUnseen: [...manifest.declaredUnseen],
    bottomVisible: manifest.bottomVisible, declaredDisagrees: false, templateMatch: true,
  };
  let framesUsed = 0;
  const failed = (failedAt: SkeletonStep, pointCount = 0, report: FitReport | null = null): SkeletonRun =>
    ({ result: { stage: 'failed', failedAt, ...base }, report, pointCount, framesUsed });

  const views = { ...manifest, frames: manifest.frames.filter((frame) => frame.role === 'view') };
  const large = views.frames.find((frame) => frame.depth && frame.depth.width * frame.depth.height > SKELETON_MAX_FRAME_DEPTH_PIXELS);
  if (large) throw new CaptureDepthError(`${large.depth!.file} is larger than ${SKELETON_MAX_FRAME_DEPTH_PIXELS} pixels`, 'DEPTH_TOO_LARGE');
  let frames: DepthFrame[];
  try {
    frames = captureDepthFrames(views, bytes).map((entry) => entry.frame);
  } catch (error) {
    throw new CaptureDepthError(error instanceof Error ? error.message : 'A depth file is invalid');
  }
  if (frames.length === 0) return failed('measured');
  framesUsed = skeletonFramesWithin(frames.map((frame) => frame.depthWidth * frame.depthHeight));
  frames = frames.slice(0, framesUsed);

  let cloud: ProductCloud;
  try {
    cloud = productCloud(frames, 1, manifest.declared ? { width: manifest.declared.width, depth: manifest.declared.depth } : undefined);
  } catch {
    return failed('measured');
  }
  if (cloud.points.length < SKELETON_MIN_POINTS) return failed('measured', cloud.points.length);
  const declared = manifest.declared ?? extent(cloud);
  if (!declared) return failed('measured', cloud.points.length);

  let report: FitReport;
  try {
    report = (deps.fit ?? fit)(SKELETON_TEMPLATE[manifest.templateId], { declared, points: cloud.points, opts: { materialHints: manifest.materialHints } });
  } catch {
    return failed('parts', cloud.points.length);
  }
  const templateMatch = report.boundSaturated.length === 0;
  const done: SkeletonResult = {
      ...base,
      stage: 'done' as const,
      fitted: templateMatch ? { width: report.size.width.fitted, depth: report.size.depth.fitted, height: report.size.height.fitted } : null,
      unseen: SIDES.filter((side) => side !== 'bottom' && report.unseen.includes(side)),
      declaredDisagrees: manifest.declared !== null && report.declaredDisagrees,
      templateMatch,
  };
  // Review suspicion S1: the answer is checked against the contract the phone reads (a size over 10 m, say a wall taken
  // for the product, would be refused there); an answer outside it is "not measured".
  if (!skeletonResultValue(done)) return failed('measured', cloud.points.length, report);
  return { result: done, report, pointCount: cloud.points.length, framesUsed };
}

// MARK: - The contract's reader (the phone's rules; tested on the shared fixture)

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === 'string' && (list as readonly string[]).includes(value);
const KEYS = ['stage', 'fitted', 'declared', 'unseen', 'declaredUnseen', 'bottomVisible', 'declaredDisagrees', 'templateMatch'] as const;

function sizeOf(value: unknown): SkeletonSize | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 10;
  return ok(value.width) && ok(value.depth) && ok(value.height) ? { width: value.width, depth: value.depth, height: value.height } : undefined;
}
function sidesOf(value: unknown): CaptureSide[] | null {
  if (!Array.isArray(value) || !value.every((side) => oneOf(SIDES, side)) || new Set(value).size !== value.length) return null;
  return [...(value as CaptureSide[])];
}

/** A `SkeletonResult` from a parsed JSON value, strictly; null when it does not pass. Unknown keys are dropped. */
export function skeletonResultValue(value: unknown): SkeletonResult | null {
  if (!isRecord(value) || !KEYS.every((key) => Object.prototype.hasOwnProperty.call(value, key))) return null;
  if (!oneOf(SKELETON_STAGES, value.stage)) return null;
  const failedAt = value.failedAt;
  if (value.stage === 'failed' ? !oneOf(SKELETON_STEPS, failedAt) : failedAt !== undefined) return null;
  const fitted = sizeOf(value.fitted);
  const declared = sizeOf(value.declared);
  const unseen = sidesOf(value.unseen);
  const declaredUnseen = sidesOf(value.declaredUnseen);
  if (fitted === undefined || declared === undefined || !unseen || !declaredUnseen) return null;
  if (typeof value.bottomVisible !== 'boolean' || typeof value.declaredDisagrees !== 'boolean' || typeof value.templateMatch !== 'boolean') return null;
  // §12.4: the sizes of a non-matching template are never sent; a run that is not done has none.
  if (fitted !== null && (!value.templateMatch || value.stage !== 'done')) return null;
  return {
    stage: value.stage, ...(value.stage === 'failed' ? { failedAt: failedAt as SkeletonStep } : {}), fitted, declared, unseen, declaredUnseen,
    bottomVisible: value.bottomVisible, declaredDisagrees: value.declaredDisagrees, templateMatch: value.templateMatch,
  };
}
