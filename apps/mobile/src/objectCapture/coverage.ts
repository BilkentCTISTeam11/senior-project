import type { AiFace } from './captureAi';
import type { ProductCaptureFace } from './depthCapture';
import { MIN_SHARPNESS } from './guidance';
import { angleDelta } from './shotPlan';

/**
 * OC-12 §20.2 (docs/tasks/capture/OC-12-measured-skeleton.md): a stored still's pose, whether it counts and its face label
 * (the manifest's `face`). Pure. OC-40: nothing here asks for a next side or ends the capture any more; the views the
 * vendor sees are in views.ts.
 *
 * Product frame (as ProductCaptureMath.swift): azimuth from the front axis (0 front, +90: the right of a person standing
 * in front of the product, facing it, ±180 the back), elevation above the box centre.
 *
 * OC-12 §21.2 (capture flow v3): a still's label is the AI's face when its confidence is at least AI_FACE_MIN_CONFIDENCE,
 * else the phone's own estimate (`phoneFace`), else `unknown`.
 */

/** The bottom is seen from at least this far below the box centre's height (degrees). */
export const BOTTOM_MAX_ELEVATION_DEG = -15;

export type CoveragePose = { azimuth: number; elevation: number; distance: number };

export type CoverageStill = {
  index: number;
  role: 'view' | 'closeup';
  sharpness: number;
  /** The camera relative to the product box at the still; null while the box is not known. */
  pose: CoveragePose | null;
  /** The guidance call's judgement of this still; null or absent when it did not answer. */
  ai?: { blurred: boolean; partsSeen: readonly string[] } | null;
  /**
   * §21.3: false when the product's turn at this still is not known (turn tracking on and the still did not align): its
   * azimuth then says nothing (its distance and elevation still do). Absent: known.
   */
  azimuthKnown?: boolean;
  /** §21.2: the AI's face for this still (from `recognise` or `guide`); null or absent without one. */
  aiFace?: { face: AiFace; confidence: number } | null;
  /**
   * Flow v3 review (finding 3): a resumed still of an earlier turn epoch keeps the phone's label its manifest frame holds:
   * its pose against the new lock would say nothing (the product may have turned since), so it has none, and the label
   * counts alone.
   */
  storedFace?: Exclude<AiFace, 'unknown'> | null;
};

/** §21.2: an AI face counts as the still's label from this confidence, and against the geometry from AI_FACE_SURE_CONFIDENCE. */
export const AI_FACE_MIN_CONFIDENCE = 0.6;
export const AI_FACE_SURE_CONFIDENCE = 0.8;
/** OC-12 §23 P1.1: the top is seen from this elevation up. */
export const TOP_FACE_ELEVATION_DEG = 50;

export type LabelSource = 'ai' | 'phone' | 'unknown';
/**
 * OC-14 Finding A (docs/tasks/capture/OC-14-flow-fix-spec.md §2): whether an AI `left`/`right` may label a still and credit
 * its side. Test 6 and 7's side views: 5 of 9 AI left/right answers were wrong at 0.8-0.85 confidence (chance level), while
 * front, back and top were right every time. `ignored` (walk mode, where the azimuth is always known): an AI left/right is
 * neither the label nor a side; its other faces keep the rule below. `trusted` (the default): today's behaviour.
 */
export type AiLeftRight = 'trusted' | 'ignored';
/** A still's label: its face, the AI's confidence when the face is the AI's, and where it came from. */
export type StillLabel = { face: AiFace; confidence: number | null; source: LabelSource };

/** Whether a still counts at all: sharp enough (`floor`: guidance.ts `sharpnessFloor`) and not judged blurred by the AI. */
export function stillCounts(still: Pick<CoverageStill, 'sharpness' | 'ai'>, floor = MIN_SHARPNESS): boolean {
  return Number.isFinite(still.sharpness) && still.sharpness >= floor && still.ai?.blurred !== true;
}

/**
 * §21.2: the phone's own face for a still: the top from TOP_FACE_ELEVATION_DEG up (P1.2: whether or not the azimuth is
 * known), else the side whose quarter of the azimuth the camera stands in (front within ±45°, right 45-135°, ...). Null
 * without a pose, or for a horizontal side with its azimuth unknown. Never the bottom: only the
 * AI's label (or the vendor) names it.
 */
export function phoneFace(still: Pick<CoverageStill, 'pose' | 'azimuthKnown'>): Exclude<ProductCaptureFace, 'unknown'> | null {
  const pose = still.pose;
  if (!pose || !Number.isFinite(pose.elevation)) return null;
  if (pose.elevation >= TOP_FACE_ELEVATION_DEG) return 'top';
  if (still.azimuthKnown === false || !Number.isFinite(pose.azimuth)) return null;
  const a = angleDelta(pose.azimuth, 0);
  if (Math.abs(a) <= 45) return 'front';
  if (Math.abs(a) >= 135) return 'back';
  return a > 0 ? 'right' : 'left';
}

/**
 * §21.2: the AI's face when it is sure enough (and names a side), else the phone's estimate, else unknown. OC-14 Finding A:
 * with `aiLeftRight: 'ignored'` an AI left/right is never the label (the phone's, else the stored one, else unknown).
 */
export function stillLabel(still: Pick<CoverageStill, 'pose' | 'azimuthKnown' | 'aiFace' | 'storedFace'>, aiLeftRight: AiLeftRight = 'trusted'): StillLabel {
  const ai = still.aiFace;
  const ignored = aiLeftRight === 'ignored' && (ai?.face === 'left' || ai?.face === 'right');
  if (ai && ai.face !== 'unknown' && ai.confidence >= AI_FACE_MIN_CONFIDENCE && !ignored) return { face: ai.face, confidence: ai.confidence, source: 'ai' };
  // Flow v3 review: an earlier epoch's phone label stands as it was written.
  if (still.storedFace) return { face: still.storedFace, confidence: null, source: 'phone' };
  const phone = phoneFace(still);
  return phone ? { face: phone, confidence: null, source: 'phone' } : { face: 'unknown', confidence: null, source: 'unknown' };
}

/**
 * The camera relative to a box from a still's camera-to-world transform (16 numbers, column-major; the camera's position
 * is the last column), as `productCapturePose` in ProductCaptureMath.swift. Null for a malformed transform or a camera at
 * the centre.
 */
export function poseFromTransform(transform: readonly number[], box: { centre: readonly [number, number, number]; yaw: number }): CoveragePose | null {
  if (transform.length !== 16 || !transform.every(Number.isFinite)) return null;
  return poseFromPosition([transform[12]!, transform[13]!, transform[14]!], box);
}

/** The camera relative to a box from its world position (as `productCapturePose`); null at the centre or for a bad position. */
export function poseFromPosition(camera: readonly number[], box: { centre: readonly [number, number, number]; yaw: number }): CoveragePose | null {
  if (camera.length !== 3 || !camera.every(Number.isFinite)) return null;
  const dx = camera[0]! - box.centre[0], dy = camera[1]! - box.centre[1], dz = camera[2]! - box.centre[2];
  const x = dx * Math.cos(box.yaw) - dz * Math.sin(box.yaw);
  const z = dx * Math.sin(box.yaw) + dz * Math.cos(box.yaw);
  const distance = Math.hypot(dx, dy, dz);
  if (!(distance > 1e-6)) return null;
  return { azimuth: (Math.atan2(x, z) * 180) / Math.PI, elevation: (Math.atan2(dy, Math.hypot(x, z)) * 180) / Math.PI, distance };
}
