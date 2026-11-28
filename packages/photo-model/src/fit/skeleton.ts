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
 * - Synchronous: `done`, or `failed` at the step it failed at, with why (`failedReason`, §23 P1.9).
 * - §21.4/§21.9 (flow v3): a manifest with `captureMode`, or `face`, `productYaw`, `turnEpoch` or `productShift` on a
 *   view frame, is a v3 phone's. It is fused (`fusion.ts`: each frame brought into the first still's placement, the
 *   others left out) when `captureMode` is `turn`, or, in `both` (and when absent), only when a real turn is present: in
 *   some epoch a used frame's `productYaw` differs from the epoch's first by `SKELETON_MIN_TURN` or more, or its
 *   `productShift` by `SKELETON_MIN_SHIFT`. A `walk`, and a `both` capture with no real turn, keep the phone's world
 *   poses (the untouched `productCloud` path), and all their frames count as aligned: every v3 phone writes
 *   `productYaw` 0 on its first still, and a walk's views from opposite sides share too little to be aligned to each
 *   other, while ARKit already placed them. Fewer than `SKELETON_MIN_ALIGNED_FRAMES` aligned is `failed` at
 *   `measured`. A v3 result carries `alignedFrames`, `droppedFrames` and (when done) `estimatedSides`, and a done fused
 *   one a non-empty `droppedSides` (§22.3). A manifest without those fields (older phones) is read exactly as before and
 *   its result has none of these keys.
 */
import { captureDepthFrames, type CaptureFace, type CaptureFileBytes, type CaptureFrame, type CaptureManifest, type CaptureSide, type CaptureTemplateId } from './capture.js';
import { productCloud, toProductFrame, type DepthFrame, type ProductCloud } from './depth.js';
import { fit, type FitReport } from './fit.js';
import { FUSION_BOX_MARGIN, fuseFrames, fuseUnresolvedFrames, turnGroupKeys, type Fusion, type FusionFrame, type FusionOptions } from './fusion.js';
import type { FitVec3 } from './primitives.js';
import type { FitTemplateId } from './templates.js';

export const SKELETON_STAGES = ['measured', 'parts', 'material', 'check', 'done', 'failed'] as const;
export type SkeletonStage = (typeof SKELETON_STAGES)[number];
export const SKELETON_STEPS = ['measured', 'parts', 'material', 'check'] as const;
export type SkeletonStep = (typeof SKELETON_STEPS)[number];
export interface SkeletonSize { width: number; depth: number; height: number }
/**
 * OC-12 §23 P1.9: why a run failed, a closed code the phone turns into one sentence and one action (§10 P1.6).
 * `too_few_aligned`: fewer than `SKELETON_MIN_ALIGNED_FRAMES` view frames aligned (or, unfused, had depth);
 * `no_depth`: no view frame had depth; `template_mismatch`: the template's fit could not be run on the cloud;
 * `other`: anything else (too few product points, no extent, a result outside the contract, ...).
 */
export const SKELETON_FAILED_REASONS = ['too_few_aligned', 'no_depth', 'template_mismatch', 'other'] as const;
export type SkeletonFailedReason = (typeof SKELETON_FAILED_REASONS)[number];

/** The vendor's view of a measured-skeleton run. Sizes in metres. */
export interface SkeletonResult {
  stage: SkeletonStage;
  /** Only with `stage: 'failed'`: the step it failed at. */
  failedAt?: SkeletonStep;
  /**
   * §23 P1.9, optional (absent from older servers), only with `stage: 'failed'`: why it failed. Every failed run of this
   * server has it.
   */
  failedReason?: SkeletonFailedReason;
  /** Null when the run failed or the template does not match (§12.4). */
  fitted: SkeletonSize | null;
  declared: SkeletonSize | null;
  unseen: CaptureSide[];
  declaredUnseen: CaptureSide[];
  bottomVisible: boolean;
  declaredDisagrees: boolean;
  templateMatch: boolean;
  /** §21.4, only after a fusion: the view frames with depth that aligned (the first included) and that were left out. */
  alignedFrames?: number;
  droppedFrames?: number;
  /**
   * §21.4, only on a done fused run: sides the cloud is too thin on (so not in `unseen`) but a sharp still labels with
   * the AI's face at confidence ≥ 0.6: seen, geometry estimated. Never `bottom`, never also in `unseen`.
   */
  estimatedSides?: CaptureSide[];
  /**
   * §22.3 W1.5, only on a done fused run and only when not empty: sides in `unseen` that a sharp view frame the fusion
   * left out names with the AI's face at confidence ≥ `SKELETON_DROPPED_FACE_CONFIDENCE`: shot, but not measured. Wave 1
   * names only `SKELETON_DROPPED_FACES` (front, back). A subset of `unseen` (so never also in `estimatedSides`), never
   * `top` or `bottom`, in `front, back, left, right` order.
   */
  droppedSides?: CaptureSide[];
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
/** §21.4: a fused capture needs this many aligned view frames (the first included). */
export const SKELETON_MIN_ALIGNED_FRAMES = 3;
/** §21.2/§21.4: an AI face label counts from this confidence, on a still at least this sharp (the phone's MIN_SHARPNESS). */
export const SKELETON_MIN_FACE_CONFIDENCE = 0.6;
export const SKELETON_MIN_SHARPNESS = 100;
/**
 * §22.3 W1.5: a frame the fusion left out names a `droppedSides` side only with this AI face confidence, and in wave 1
 * only one of these faces (device test 4: the AI said `left` for every side view, never `right`).
 */
export const SKELETON_DROPPED_FACE_CONFIDENCE = 0.9;
export const SKELETON_DROPPED_FACES: readonly CaptureSide[] = ['front', 'back'];
/** §21.9: a real turn (in `both` mode): a frame's `productYaw` this far from its epoch's first, or its shift this far. */
export const SKELETON_MIN_TURN = (5 * Math.PI) / 180;
export const SKELETON_MIN_SHIFT = 0.05;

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
  /** §21.4: the fusion, when it ran (poses and alignments, for logs and tests). */
  fusion?: Fusion;
  /** Why a run failed, for the log (never sent to the vendor). */
  reason?: string;
}

/** Test seam: the fit to run (default `fit`). */
export interface SkeletonDeps {
  fit?: typeof fit;
}

const SIDES: readonly CaptureSide[] = ['front', 'back', 'left', 'right', 'top', 'bottom'];
/** §21.2: a horizontal face's camera angle around the product from its front (degrees, +90 the product's right). */
const FACE_YAW_DEG: Readonly<Partial<Record<CaptureFace, number>>> = { front: 0, right: 90, back: 180, left: -90 };
const labelled = (frame: CaptureFrame) => frame.face !== undefined && frame.face !== 'unknown'
  && (frame.faceConfidence ?? 0) >= SKELETON_MIN_FACE_CONFIDENCE && frame.sharpness >= SKELETON_MIN_SHARPNESS;

/**
 * §21.4: the fused product's front, as a world direction (x, z): from the aligned frames the AI labelled front, right,
 * back or left (each camera's direction turned back by its face's angle), else the first view frame's camera (the plan
 * starts at the front). The cameras' summed directions of `toProductFrame` would point beside a product turned in front
 * of a phone that stayed.
 */
function fusedFront(fusion: Fusion, frameAt: (position: number) => CaptureFrame, mean: { x: number; z: number }): { x: number; z: number } {
  const towards = (camera: FitVec3) => {
    const dx = camera.x - mean.x, dz = camera.z - mean.z, l = Math.hypot(dx, dz) || 1;
    return { x: dx / l, z: dz / l };
  };
  let x = 0, z = 0;
  for (const aligned of fusion.aligned) {
    if (aligned.alignment?.frontUnknown) continue;
    const frame = frameAt(aligned.position);
    const angle = frame.face === undefined ? undefined : FACE_YAW_DEG[frame.face];
    if (angle === undefined || !labelled(frame)) continue;
    // The camera sits at the face's angle from the front: turn its direction back by that angle (R_y(−angle)).
    const d = towards(aligned.camera), a = (-angle * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    x += d.x * c + d.z * s;
    z += -d.x * s + d.z * c;
  }
  if (Math.hypot(x, z) > 1e-6) return { x, z };
  return towards((fusion.aligned.find((aligned) => !aligned.alignment?.frontUnknown) ?? fusion.aligned[0]!).camera);
}

/**
 * §21.9/§21.10: a real turn among the used frames: in some turn group (`turnGroupKeys`: segment and `turnEpoch`) a
 * frame's `productYaw` differs from the group's first `productYaw` by `SKELETON_MIN_TURN` or more, or its `productShift`
 * from the first's by `SKELETON_MIN_SHIFT`.
 */
function realTurn(frames: readonly CaptureFrame[], hasTurnEpoch: boolean): boolean {
  const keys = turnGroupKeys(frames, hasTurnEpoch);
  const firstYaw = new Map<string, number>(), firstShift = new Map<string, readonly [number, number]>();
  for (const [i, frame] of frames.entries()) {
    const epoch = keys[i]!;
    if (frame.productYaw !== undefined) {
      const yaw0 = firstYaw.get(epoch);
      if (yaw0 === undefined) firstYaw.set(epoch, frame.productYaw);
      else if (Math.abs(Math.atan2(Math.sin(frame.productYaw - yaw0), Math.cos(frame.productYaw - yaw0))) >= SKELETON_MIN_TURN) return true;
    }
    if (frame.productShift !== undefined) {
      const shift0 = firstShift.get(epoch);
      if (shift0 === undefined) firstShift.set(epoch, frame.productShift);
      else if (Math.hypot(frame.productShift[0] - shift0[0], frame.productShift[1] - shift0[1]) >= SKELETON_MIN_SHIFT) return true;
    }
  }
  return false;
}

/**
 * §21.4/§21.10: the fusion's input as the route builds it: each used frame's depth with its phone fields (`productYaw`,
 * `productShift`, `turnEpoch`, `segment`, `turnPivot`) and trusted face label, the pivot (the locked box centre) and the
 * box (its circle and height). The tests call this too, so they test the route's own wiring.
 */
export function fusionInputOf(manifest: CaptureManifest, entries: readonly { index: number; frame: DepthFrame }[]): { frames: FusionFrame[]; pivot: { x: number; z: number } | null; options: FusionOptions } {
  const byIndex = new Map(manifest.frames.map((frame) => [frame.index, frame]));
  const box = manifest.box
    ? { x: manifest.box.centre[0], z: manifest.box.centre[2], radius: Math.hypot(manifest.box.size.width, manifest.box.size.depth) / 2 + FUSION_BOX_MARGIN, height: manifest.box.size.height }
    : null;
  const frames = entries.map((entry): FusionFrame => {
    const frame = byIndex.get(entry.index)!;
    const faceYawDeg = frame.face === undefined || !labelled(frame) ? undefined : FACE_YAW_DEG[frame.face];
    return {
      frame: entry.frame,
      segment: frame.segment,
      ...(frame.productYaw !== undefined ? { productYaw: frame.productYaw } : {}),
      ...(frame.productShift !== undefined ? { productShift: frame.productShift } : {}),
      ...(frame.turnEpoch !== undefined ? { turnEpoch: frame.turnEpoch } : {}),
      ...(frame.turnPivot !== undefined ? { turnPivot: frame.turnPivot } : {}),
      ...(frame.turnUnresolved ? { turnUnresolved: true } : {}),
      ...(faceYawDeg !== undefined ? { faceYawDeg } : {}),
    };
  });
  return { frames, pivot: box ? { x: box.x, z: box.z } : null, options: { box, hasTurnEpoch: manifest.frames.some((frame) => frame.turnEpoch !== undefined) } };
}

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
  let fusion: Fusion | undefined;
  let counted: { alignedFrames: number; droppedFrames: number } | undefined;
  const counts = () => counted ?? {};
  const failed = (failedAt: SkeletonStep, failedReason: SkeletonFailedReason, pointCount = 0, report: FitReport | null = null, reason?: string): SkeletonRun =>
    ({ result: { stage: 'failed', failedAt, failedReason, ...base, ...counts() }, report, pointCount, framesUsed, ...(fusion ? { fusion } : {}), ...(reason ? { reason } : {}) });

  const views = { ...manifest, frames: manifest.frames.filter((frame) => frame.role === 'view') };
  const large = views.frames.find((frame) => frame.depth && frame.depth.width * frame.depth.height > SKELETON_MAX_FRAME_DEPTH_PIXELS);
  if (large) throw new CaptureDepthError(`${large.depth!.file} is larger than ${SKELETON_MAX_FRAME_DEPTH_PIXELS} pixels`, 'DEPTH_TOO_LARGE');
  let entries: { index: number; frame: DepthFrame }[];
  try {
    entries = captureDepthFrames(views, bytes);
  } catch (error) {
    throw new CaptureDepthError(error instanceof Error ? error.message : 'A depth file is invalid');
  }
  if (entries.length === 0) return failed('measured', 'no_depth', 0, null, 'no view frame with depth');
  framesUsed = skeletonFramesWithin(entries.map((entry) => entry.frame.depthWidth * entry.frame.depthHeight));
  entries = entries.slice(0, framesUsed);
  const frames = entries.map((entry) => entry.frame);
  const declaredFootprint = manifest.declared ? { width: manifest.declared.width, depth: manifest.declared.depth } : undefined;
  // §21.4/§21.9: a v3 phone's manifest; fused in turn mode, or in both mode when a real turn is present.
  const v3 = manifest.captureMode !== undefined || views.frames.some((frame) => frame.face !== undefined || frame.productYaw !== undefined
    || frame.turnEpoch !== undefined || frame.productShift !== undefined || frame.turnUnresolved !== undefined || frame.turnPivot !== undefined);
  const byIndex = new Map(manifest.frames.map((frame) => [frame.index, frame]));
  const frameAt = (position: number) => byIndex.get(entries[position]!.index)!;
  const used = entries.map((entry) => byIndex.get(entry.index)!);
  const mode = manifest.captureMode ?? 'both';
  const hasTurnEpoch = manifest.frames.some((frame) => frame.turnEpoch !== undefined);
  const tracked = mode === 'turn' || (mode === 'both' && realTurn(used, hasTurnEpoch));
  const mayBeUnresolved = manifest.captureMode === 'both' && used.some((frame) => frame.turnUnresolved);

  let cloud: ProductCloud;
  try {
    if (tracked || mayBeUnresolved) {
      const input = fusionInputOf(manifest, entries);
      fusion = tracked ? fuseFrames(input.frames, input.pivot, input.options)
        : fuseUnresolvedFrames(input.frames, input.pivot, input.options) ?? undefined;
    }
    if (fusion) {
      counted = { alignedFrames: fusion.aligned.length, droppedFrames: fusion.dropped.length };
      if (fusion.aligned.length < SKELETON_MIN_ALIGNED_FRAMES) {
        return failed('measured', 'too_few_aligned', 0, null, `${fusion.aligned.length} view frames aligned, ${SKELETON_MIN_ALIGNED_FRAMES} needed (${fusion.dropped.length} left out)`);
      }
      // Each frame's product was isolated in its own depth map (§21.9); a second voxel fill would cut a top seen at a
      // grazing angle again.
      const product = fusion.aligned.flatMap((f) => f.points);
      let mx = 0, mz = 0;
      for (const p of product) { mx += p.x; mz += p.z; }
      const mean = { x: mx / (product.length || 1), z: mz / (product.length || 1) };
      const front = fusedFront(fusion, frameAt, mean);
      cloud = toProductFrame(product, fusion.floor, [{ x: mean.x + front.x, y: 0, z: mean.z + front.z }], declaredFootprint);
    } else {
      if (v3) {
        counted = { alignedFrames: frames.length, droppedFrames: 0 };
        if (frames.length < SKELETON_MIN_ALIGNED_FRAMES) return failed('measured', 'too_few_aligned', 0, null, `${frames.length} view frames with depth, ${SKELETON_MIN_ALIGNED_FRAMES} needed`);
      }
      cloud = productCloud(frames, 1, declaredFootprint);
    }
  } catch {
    return failed('measured', 'other', 0, null, 'the cloud could not be made');
  }
  if (cloud.points.length < SKELETON_MIN_POINTS) return failed('measured', 'other', cloud.points.length, null, `${cloud.points.length} product points`);
  const declared = manifest.declared ?? extent(cloud);
  if (!declared) return failed('measured', 'other', cloud.points.length, null, 'the cloud has no extent');

  let report: FitReport;
  try {
    report = (deps.fit ?? fit)(SKELETON_TEMPLATE[manifest.templateId], { declared, points: cloud.points, opts: { materialHints: manifest.materialHints } });
  } catch {
    return failed('parts', 'template_mismatch', cloud.points.length, null, 'the fit threw');
  }
  const templateMatch = report.boundSaturated.length === 0;
  const thin = SIDES.filter((side) => side !== 'bottom' && report.unseen.includes(side));
  // §21.4: a side the cloud is thin on but a sharp still of a frame that was not left out labels (AI face, ≥ 0.6) is
  // seen, geometry estimated. View frames without depth count too (their photo shows the side).
  const droppedIndex = new Set((fusion?.dropped ?? []).map((d) => entries[d.position]!.index));
  const labels = new Set(views.frames.filter((frame) => labelled(frame) && !droppedIndex.has(frame.index)).map((frame) => frame.face));
  const estimated = v3 ? thin.filter((side) => labels.has(side as CaptureFace)) : [];
  const unseen = thin.filter((side) => !estimated.includes(side));
  // §22.3 W1.5: an unseen side a left-out frame's sharp still names (front or back, AI face ≥ 0.9) was shot but not
  // measured. Only frames the fusion itself left out count; a frame past the pixel cap or without depth never entered it.
  const droppedFaces = new Set(views.frames.filter((frame) => droppedIndex.has(frame.index) && frame.sharpness >= SKELETON_MIN_SHARPNESS
    && (frame.faceConfidence ?? 0) >= SKELETON_DROPPED_FACE_CONFIDENCE).map((frame) => frame.face));
  const droppedSides = unseen.filter((side) => SKELETON_DROPPED_FACES.includes(side) && droppedFaces.has(side as CaptureFace));
  const done: SkeletonResult = {
      ...base,
      stage: 'done' as const,
      fitted: templateMatch ? { width: report.size.width.fitted, depth: report.size.depth.fitted, height: report.size.height.fitted } : null,
      unseen,
      declaredDisagrees: manifest.declared !== null && report.declaredDisagrees,
      templateMatch,
      ...counts(),
      ...(v3 ? { estimatedSides: estimated } : {}),
      ...(droppedSides.length > 0 ? { droppedSides } : {}),
  };
  // Review suspicion S1: the answer is checked against the contract the phone reads (a size over 10 m, say a wall taken
  // for the product, would be refused there); an answer outside it is "not measured".
  if (!skeletonResultValue(done)) return failed('measured', 'other', cloud.points.length, report, 'the result is outside the contract');
  return { result: done, report, pointCount: cloud.points.length, framesUsed, ...(fusion ? { fusion } : {}) };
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
const count = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;

/** A `SkeletonResult` from a parsed JSON value, strictly; null when it does not pass. Unknown keys are dropped. */
export function skeletonResultValue(value: unknown): SkeletonResult | null {
  if (!isRecord(value) || !KEYS.every((key) => Object.prototype.hasOwnProperty.call(value, key))) return null;
  if (!oneOf(SKELETON_STAGES, value.stage)) return null;
  const failedAt = value.failedAt;
  if (value.stage === 'failed' ? !oneOf(SKELETON_STEPS, failedAt) : failedAt !== undefined) return null;
  // §23 P1.9: optional, only on a failed run, one of the closed codes (null refused).
  const failedReason = value.failedReason;
  if (Object.prototype.hasOwnProperty.call(value, 'failedReason') && (value.stage !== 'failed' || !oneOf(SKELETON_FAILED_REASONS, failedReason))) return null;
  const fitted = sizeOf(value.fitted);
  const declared = sizeOf(value.declared);
  const unseen = sidesOf(value.unseen);
  const declaredUnseen = sidesOf(value.declaredUnseen);
  if (fitted === undefined || declared === undefined || !unseen || !declaredUnseen) return null;
  if (typeof value.bottomVisible !== 'boolean' || typeof value.declaredDisagrees !== 'boolean' || typeof value.templateMatch !== 'boolean') return null;
  // §12.4: the sizes of a non-matching template are never sent; a run that is not done has none.
  if (fitted !== null && (!value.templateMatch || value.stage !== 'done')) return null;
  // §21.4, optional: absent keys stay absent; a present key must be valid (null refused).
  const has = (key: string) => Object.prototype.hasOwnProperty.call(value, key);
  if (has('alignedFrames') && !count(value.alignedFrames)) return null;
  if (has('droppedFrames') && !count(value.droppedFrames)) return null;
  let estimatedSides: CaptureSide[] | undefined;
  if (has('estimatedSides')) {
    const sides = sidesOf(value.estimatedSides);
    if (!sides || sides.includes('bottom') || sides.some((side) => unseen.includes(side))) return null;
    estimatedSides = sides;
  }
  // §22.3 W1.5: shot but not measured, so a subset of `unseen` (and so never also estimated), never top or bottom.
  let droppedSides: CaptureSide[] | undefined;
  if (has('droppedSides')) {
    const sides = sidesOf(value.droppedSides);
    if (!sides || sides.includes('top') || sides.includes('bottom') || !sides.every((side) => unseen.includes(side))) return null;
    droppedSides = sides;
  }
  return {
    stage: value.stage, ...(value.stage === 'failed' ? { failedAt: failedAt as SkeletonStep } : {}),
    ...(failedReason !== undefined ? { failedReason: failedReason as SkeletonFailedReason } : {}), fitted, declared, unseen, declaredUnseen,
    bottomVisible: value.bottomVisible, declaredDisagrees: value.declaredDisagrees, templateMatch: value.templateMatch,
    ...(has('alignedFrames') ? { alignedFrames: value.alignedFrames as number } : {}),
    ...(has('droppedFrames') ? { droppedFrames: value.droppedFrames as number } : {}),
    ...(estimatedSides ? { estimatedSides } : {}),
    ...(droppedSides ? { droppedSides } : {}),
  };
}
