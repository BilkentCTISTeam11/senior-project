import type { ProductCapturePlannedTarget, ProductCaptureSide, ProductCaptureSize, ProductCaptureTemplateId } from './depthCapture';

/**
 * OC-12 S4R-3 (docs/tasks/capture/OC-12-measured-skeleton.md §12.1.4): the shot plan per template, in the product's own
 * frame. A view is an azimuth from the product's front axis (0 front, +90 its right side, -90 its left), an elevation
 * above the box centre and a distance; a close-up only asks to come near. Not 360°: only the views the engine needs.
 *
 * Every number below is an *assumption* until D6 sets it on the phone (§12.1.6); D4-pose measures the precision.
 */

/** Degrees either side of a view's azimuth and elevation (§10: the ±10° target). *Assumption* (D6). */
export const VIEW_ANGLE_TOLERANCE_DEG = 10;
/** Metres either side of a view's distance (§12.1.5: the ±10 cm target). *Assumption* (D6). */
export const VIEW_DISTANCE_TOLERANCE_M = 0.1;
/**
 * A view's distance is this many times the box's largest side, so the product fills the frame with a margin: a phone's
 * horizontal field of view held upright is about 50° (tan 25° ≈ 0.47), and 1.4 leaves roughly a 25 % margin. *Assumption*.
 */
export const VIEW_DISTANCE_FACTOR = 1.4;
/** A view never asks to stand nearer or farther than this (m). *Assumption*. */
export const VIEW_DISTANCE_MIN_M = 0.6;
export const VIEW_DISTANCE_MAX_M = 3.5;
/**
 * A close-up is taken between these distances from the product's surface (m), approximated as the distance to the box
 * centre less half the box's smaller footprint side (`closeupDistance`). *Assumption* (D6).
 */
export const CLOSEUP_DISTANCE_M: readonly [number, number] = [0.15, 0.5];

export type ShotStep = {
  /** Unique within the plan: the target, and the part for a material close-up (`closeup_detail:seat`). */
  id: string;
  target: ProductCapturePlannedTarget;
  role: 'view' | 'closeup';
  /** The material part a close-up shows (a key of the manifest's `materialHints`), or null. */
  part: string | null;
  /** Degrees from the front axis; null for a close-up (any side). */
  azimuth: number | null;
  /** Degrees above the box centre; null for a close-up. */
  elevation: number | null;
  /** A view's distance as a share of the box's largest side (see `stepDistance`); null for a close-up. */
  distanceFactor: number | null;
  /**
   * OC-12 §20.2: a view the adaptive loop asks for never asks to stand farther than this (m), so the view it asks for
   * lies inside the distance a side counts as seen at (coverage.ts). Absent: VIEW_DISTANCE_MAX_M.
   */
  maxDistance?: number;
  /**
   * OC-12 §23 P1.1: the side an adaptive request's view is for; the shutter then fires only where the credit's predicate
   * (coverage.ts `poseSeesSide`) sees it. Absent for the fixed plan's steps.
   */
  side?: ProductCaptureSide;
};

/** The material parts the vendor gives a hint for, per template: one close-up each (§12.1.8). */
const MATERIAL_PARTS: Readonly<Record<ProductCaptureTemplateId, readonly string[]>> = {
  // `frame` is the tubes or legs (the engine's runner, bend, upright, arm and leg roles).
  cantilever_chair: ['frame', 'seat', 'back'],
  four_leg_chair: ['frame', 'seat', 'back'],
  box_cabinet: ['body', 'door', 'plinth'],
  // OC-12 §20.4: the bergère's legs, seat base, loose cushion, back and arms.
  armchair: ['leg', 'seat', 'cushion', 'back', 'arm'],
};

/**
 * OC-12 §20.2: the parts of each template by role and the product sides each lies on (as the fit templates' `sides` in
 * packages/photo-model/src/fit/templates.ts; a role with parts on both sides, as the arms, has both). Offline, a part counts
 * as seen when every one of its sides that the capture requires is seen.
 */
export const TEMPLATE_PARTS: Readonly<Record<ProductCaptureTemplateId, Readonly<Record<string, readonly ProductCaptureSide[]>>>> = {
  cantilever_chair: {
    runner: ['left', 'right', 'bottom'], bend: ['front', 'bottom'], upright: ['front', 'left', 'right'], arm: ['left', 'right', 'top'],
    seat: ['top', 'front', 'left', 'right'], back: ['back', 'top', 'left', 'right'],
  },
  four_leg_chair: {
    leg: ['front', 'back', 'left', 'right', 'bottom'], seat: ['top', 'front', 'left', 'right'], back: ['back', 'top', 'left', 'right'],
  },
  box_cabinet: {
    body: ['front', 'back', 'left', 'right', 'top', 'bottom'], plinth: ['front', 'back', 'left', 'right', 'bottom'], door: ['front'],
  },
  armchair: {
    leg: ['front', 'back', 'left', 'right', 'bottom'], seat: ['top', 'front', 'left', 'right'], cushion: ['top', 'front'],
    back: ['back', 'top', 'left', 'right'], arm: ['left', 'right', 'top'],
  },
};

/** The roles of a template's parts, in the order above. */
export function templateRoles(templateId: ProductCaptureTemplateId): string[] {
  return Object.keys(TEMPLATE_PARTS[templateId]);
}

const view = (target: ProductCapturePlannedTarget, azimuth: number, elevation: number, distanceFactor = VIEW_DISTANCE_FACTOR): ShotStep => (
  { id: target, target, role: 'view', part: null, azimuth, elevation, distanceFactor });
const closeup = (target: ProductCapturePlannedTarget, part: string | null = null): ShotStep => (
  { id: part ? `${target}:${part}` : target, target, role: 'closeup', part, azimuth: null, elevation: null, distanceFactor: null });

const VIEWS: Readonly<Record<ProductCaptureTemplateId, readonly ShotStep[]>> = {
  // Front, the side profile, the front-left three-quarter and the seat from above; a tube joint and a runner.
  cantilever_chair: [view('front', 0, 15), view('side', 90, 10), view('three_quarter', -45, 20), view('seat_top', 0, 60, 1.2),
    closeup('closeup_joint'), closeup('closeup_foot')],
  // The same with a joint of the frame and a leg's foot.
  four_leg_chair: [view('front', 0, 15), view('side', 90, 10), view('three_quarter', -45, 20), view('seat_top', 0, 60, 1.2),
    closeup('closeup_joint'), closeup('closeup_foot')],
  // Front, side and top; the door or handle close-up is the door's material close-up.
  box_cabinet: [view('front', 0, 10), view('side', 90, 10), view('top', 0, 65, 1.2)],
  // As the chairs: the legs' feet stand in for the joint.
  armchair: [view('front', 0, 15), view('side', 90, 10), view('three_quarter', -45, 20), view('seat_top', 0, 60, 1.2), closeup('closeup_foot')],
};

export function materialParts(templateId: ProductCaptureTemplateId): readonly string[] {
  return MATERIAL_PARTS[templateId];
}

/** The ordered plan: the views, the structural close-ups, then one material close-up per part. */
export function shotPlan(templateId: ProductCaptureTemplateId): ShotStep[] {
  const steps = [...VIEWS[templateId], ...MATERIAL_PARTS[templateId].map((part) => closeup('closeup_detail', part))];
  return steps.map((step) => ({ ...step }));
}

/** A view's distance (m) for a box: its factor times the box's largest side, kept within the view limits. */
export function stepDistance(step: ShotStep, size: ProductCaptureSize): number | null {
  if (step.distanceFactor === null) return null;
  const largest = Math.max(size.width, size.depth, size.height);
  return Math.min(step.maxDistance ?? VIEW_DISTANCE_MAX_M, Math.max(VIEW_DISTANCE_MIN_M, step.distanceFactor * largest));
}

/** The camera's approximate distance to the product's surface for a close-up (m), never below 0. */
export function closeupDistance(centreDistance: number, size: ProductCaptureSize): number {
  return Math.max(0, centreDistance - Math.min(size.width, size.depth) / 2);
}

/** The signed difference a − b of two angles in degrees, in (−180, 180]. */
export function angleDelta(a: number, b: number): number {
  const d = (((a - b) % 360) + 360) % 360;
  return d > 180 ? d - 360 : d;
}
