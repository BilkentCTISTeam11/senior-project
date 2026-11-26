import type { ProductCaptureSide, ProductCaptureSize, ProductCaptureTemplateId } from './depthCapture';
import { MIN_SHARPNESS } from './guidance';
import { angleDelta, TEMPLATE_PARTS, VIEW_DISTANCE_FACTOR, type ShotStep } from './shotPlan';

/**
 * OC-12 §20.2 (docs/tasks/capture/OC-12-measured-skeleton.md): the adaptive capture's coverage, consistency and stop rules.
 * Pure: the guided controller feeds it every stored still (its pose to the product box, its sharpness, whether its mask
 * lies inside the frame, the raw depth box measured with it and, when the guidance call answered, the AI's judgement) and
 * asks for the next view or part. Every threshold is an *assumption* (D6) until the device tests set it.
 *
 * Product frame (as ProductCaptureMath.swift): azimuth from the front axis (0 front, +90 the product's right, ±180 the
 * back), elevation above the box centre. A side's outward normal: front +z, back -z, right +x, left -x, top +y.
 */

/** A side counts as seen when the direction from the box centre to the camera is within this angle of its outward normal. */
export const SIDE_MAX_ANGLE_DEG = 50;
/** ...and the camera is this far from the box centre (m). */
export const SIDE_DISTANCE_M: readonly [number, number] = [0.5, 2.5];
/** The bottom (only with "bottom visible") is seen from at least this far below the box centre's height (degrees). */
export const BOTTOM_MAX_ELEVATION_DEG = -15;
/** The last SIZE_WINDOW depth boxes agree within this share per axis (max - min <= share x mean). */
export const SIZE_CONSISTENCY_SHARE = 0.03;
export const SIZE_WINDOW = 3;
/** The capture stops only with at least this many view stills that count. */
export const MIN_VIEW_STILLS = 4;
/** The capture ends at this many stills (blurred ones included), whatever is missing then labelled "not shot". */
export const MAX_STILLS = 24;
/** A side view the loop asks for stands at most this far (m): inside SIDE_DISTANCE_M with the guidance's ±10 cm. */
export const REQUEST_MAX_DISTANCE_M = SIDE_DISTANCE_M[1] - 0.2;

export const HORIZONTAL_SIDES = ['front', 'right', 'back', 'left'] as const;
const SIDE_ORDER: readonly ProductCaptureSide[] = ['front', 'right', 'back', 'left', 'top', 'bottom'];

export type CoveragePose = { azimuth: number; elevation: number; distance: number };

export type CoverageStill = {
  index: number;
  role: 'view' | 'closeup';
  sharpness: number;
  /** The still's product mask lies wholly inside the frame (its margin above 0). */
  maskInside: boolean;
  /** The camera relative to the product box at the still; null while the box is not known. */
  pose: CoveragePose | null;
  /** The raw depth box measured with the still (never the confirmed size); null without one. */
  measuredSize: ProductCaptureSize | null;
  /** The guidance call's judgement of this still; null or absent when it did not answer. */
  ai?: { blurred: boolean; partsSeen: readonly string[] } | null;
};

export type CoverageOptions = {
  againstWall: boolean;
  bottomVisible: boolean;
  /** The size was confirmed in AR ("Doğru"): the consistency is then reported, not required. */
  sizeConfirmed: boolean;
  /** The template whose part sides the offline part rule uses; null before one is chosen. */
  templateId: ProductCaptureTemplateId | null;
  /** The parts to see: the AI's named parts, or the template's. */
  parts: readonly string[];
  /** Sides and parts the vendor marked "Çekilmedi": no longer required. */
  skippedSides?: readonly ProductCaptureSide[];
  skippedParts?: readonly string[];
  /**
   * The AI is off for the rest of the capture: the sides of stills it judged (and did not judge blurred) count as offline
   * evidence too, so the part rule does not wait for answers that will not come.
   */
  aiOff?: boolean;
  /** The index of the still whose guidance answer is still out: never offline evidence while it may be judged blurred. */
  aiPending?: number | null;
};

export type Coverage = {
  sidesSeen: ProductCaptureSide[];
  requiredSides: ProductCaptureSide[];
  missingSides: ProductCaptureSide[];
  /** The last SIZE_WINDOW depth boxes agree (false with fewer). */
  sizeConsistent: boolean;
  /** Consistent, or confirmed in AR. */
  sizeReady: boolean;
  partsSeen: string[];
  missingParts: string[];
  /** Stills that count (sharp, not judged blurred) with the view role. */
  viewStills: number;
  stills: number;
  /** The stop rule holds. */
  done: boolean;
  /** The cap is reached. */
  capped: boolean;
};

const rad = (deg: number) => (deg * Math.PI) / 180;
const NORMALS: Readonly<Record<Exclude<ProductCaptureSide, 'bottom'>, readonly [number, number, number]>> = {
  front: [0, 0, 1], back: [0, 0, -1], right: [1, 0, 0], left: [-1, 0, 0], top: [0, 1, 0],
};

/** Whether a still counts at all: sharp enough and not judged blurred by the AI. A blurred still counts for nothing. */
export function stillCounts(still: CoverageStill): boolean {
  return Number.isFinite(still.sharpness) && still.sharpness >= MIN_SHARPNESS && still.ai?.blurred !== true;
}

/** The sides one still sees (§20.2): it counts, its mask is inside the frame and it stands 0.5-2.5 m from the box centre. */
export function sidesOfStill(still: CoverageStill, bottomVisible: boolean): ProductCaptureSide[] {
  const pose = still.pose;
  if (!stillCounts(still) || !still.maskInside || !pose) return [];
  if (![pose.azimuth, pose.elevation, pose.distance].every(Number.isFinite)) return [];
  if (pose.distance < SIDE_DISTANCE_M[0] || pose.distance > SIDE_DISTANCE_M[1]) return [];
  // The direction from the box centre to the camera (the side faces the camera), product frame.
  const az = rad(pose.azimuth), el = rad(pose.elevation);
  const toCamera = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)] as const;
  const limit = Math.cos(rad(SIDE_MAX_ANGLE_DEG));
  const seen = (Object.keys(NORMALS) as (keyof typeof NORMALS)[]).filter((side) => {
    const n = NORMALS[side];
    return toCamera[0] * n[0] + toCamera[1] * n[1] + toCamera[2] * n[2] >= limit - 1e-12;
  });
  const sides: ProductCaptureSide[] = SIDE_ORDER.filter((side) => side !== 'bottom' && (seen as ProductCaptureSide[]).includes(side));
  // The bottom has its own rule: from below the box centre by BOTTOM_MAX_ELEVATION_DEG, and only when it is visible.
  if (bottomVisible && pose.elevation <= BOTTOM_MAX_ELEVATION_DEG) sides.push('bottom');
  return sides;
}

/** The sides the stop rule requires: front, left, right, top; the back unless against a wall; the bottom only when visible. */
export function requiredSides(options: Pick<CoverageOptions, 'againstWall' | 'bottomVisible' | 'skippedSides'>): ProductCaptureSide[] {
  const skipped = options.skippedSides ?? [];
  return SIDE_ORDER.filter((side) => (side !== 'back' || !options.againstWall) && (side !== 'bottom' || options.bottomVisible) && !skipped.includes(side));
}

/** The last SIZE_WINDOW depth boxes of counting stills agree within SIZE_CONSISTENCY_SHARE per axis. */
export function sizeConsistent(stills: readonly CoverageStill[]): boolean {
  const sizes = stills.filter((s) => stillCounts(s) && s.measuredSize).map((s) => s.measuredSize!).slice(-SIZE_WINDOW);
  if (sizes.length < SIZE_WINDOW) return false;
  return (['width', 'depth', 'height'] as const).every((axis) => {
    const values = sizes.map((size) => size[axis]);
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    return mean > 0 && Math.max(...values) - Math.min(...values) <= SIZE_CONSISTENCY_SHARE * mean + 1e-12;
  });
}

/** The sides a part lies on, from the chosen template (or the first template that has the role). */
function partSides(part: string, templateId: ProductCaptureTemplateId | null): readonly ProductCaptureSide[] | null {
  if (templateId && TEMPLATE_PARTS[templateId][part]) return TEMPLATE_PARTS[templateId][part]!;
  for (const parts of Object.values(TEMPLATE_PARTS)) if (parts[part]) return parts[part]!;
  return null;
}

export function coverage(stills: readonly CoverageStill[], options: CoverageOptions): Coverage {
  const required = requiredSides(options);
  const seen = new Set<ProductCaptureSide>();
  // Sides seen in stills the AI did not judge (or in any counting still once the AI is off), never in one whose answer is
  // out: the offline part rule's evidence.
  const seenOffline = new Set<ProductCaptureSide>();
  const partsByAi = new Set<string>();
  const pending = options.aiPending ?? null;
  for (const still of stills) {
    const sides = sidesOfStill(still, options.bottomVisible);
    for (const side of sides) seen.add(side);
    if ((!still.ai || options.aiOff === true) && still.index !== pending) for (const side of sides) seenOffline.add(side);
    if (still.ai && stillCounts(still)) for (const part of still.ai.partsSeen) partsByAi.add(part);
  }
  const sidesSeen = SIDE_ORDER.filter((side) => seen.has(side));
  const missingSides = required.filter((side) => !seen.has(side));
  const consistent = sizeConsistent(stills);
  const skippedParts = options.skippedParts ?? [];
  const wanted = options.parts.filter((part, i, all) => all.indexOf(part) === i && !skippedParts.includes(part));
  // Offline, a part is seen when every one of its sides the capture requires was seen (in the offline evidence above).
  const offlineSeen = (part: string) => {
    const sides = partSides(part, options.templateId);
    if (!sides) return false;
    const needed = sides.filter((side) => required.includes(side));
    return needed.length > 0 && needed.every((side) => seenOffline.has(side));
  };
  const partsSeen = wanted.filter((part) => partsByAi.has(part) || offlineSeen(part));
  const missingParts = wanted.filter((part) => !partsSeen.includes(part));
  const viewStills = stills.filter((s) => s.role === 'view' && stillCounts(s)).length;
  const sizeReady = consistent || options.sizeConfirmed;
  return {
    sidesSeen, requiredSides: required, missingSides, sizeConsistent: consistent, sizeReady, partsSeen, missingParts, viewStills,
    stills: stills.length,
    done: missingSides.length === 0 && sizeReady && missingParts.length === 0 && viewStills >= MIN_VIEW_STILLS,
    capped: stills.length >= MAX_STILLS,
  };
}

// MARK: - The next request

export type CoverageRequest = { side: ProductCaptureSide } | { part: string } | { opening: 'three_quarter' };

/** Where the loop stands for its next request: the camera's azimuth now, and whether the last still counted. */
export type NextContext = {
  azimuth: number | null; last: CoverageStill | null; lastRequest: CoverageRequest | null;
  /**
   * Device test 2: requests already shot "from here" after the 20 s fallback and still missing. They come after the
   * others (each is asked again only when every other missing one was tried too), so the loop moves on; the cap ends it.
   */
  tried?: readonly CoverageRequest[];
};

/**
 * The rules' next request (§20.2): the same one after a blurred still ("biraz daha sabit"); else the missing horizontal
 * side nearest to where the camera stands (the least walking), then the top, then the bottom, then a missing part; while
 * the size or the view count is short, the nearest required side again. Null when the stop rule holds.
 */
export function nextRequest(cov: Coverage, context: NextContext): CoverageRequest | null {
  if (context.last && !stillCounts(context.last) && context.lastRequest) return context.lastRequest;
  if (cov.done) return null;
  const tried = context.tried ?? [];
  const untried = <T>(list: readonly T[], request: (item: T) => CoverageRequest): T[] => {
    const fresh = list.filter((item) => !tried.some((t) => sameRequest(t, request(item))));
    return fresh.length > 0 ? fresh : [...list];
  };
  const missingSides = untried(cov.missingSides, (side) => ({ side }));
  const missingParts = untried(cov.missingParts, (part) => ({ part }));
  const nearest = (sides: readonly ProductCaptureSide[]): ProductCaptureSide | null => {
    const horizontal = HORIZONTAL_SIDES.filter((side) => sides.includes(side));
    if (horizontal.length === 0) return null;
    if (context.azimuth === null || !Number.isFinite(context.azimuth)) return horizontal[0]!;
    const azimuth = context.azimuth;
    return [...horizontal].sort((a, b) => Math.abs(angleDelta(SIDE_AZIMUTH[a], azimuth)) - Math.abs(angleDelta(SIDE_AZIMUTH[b], azimuth)))[0]!;
  };
  // Every missing side tried "from here" already while a part was never asked: the part first.
  const sidesTried = missingSides.every((side) => tried.some((t) => sameRequest(t, { side })));
  const partsFresh = missingParts.some((part) => !tried.some((t) => sameRequest(t, { part })));
  if (!(sidesTried && partsFresh && missingSides.length > 0)) {
    const side = nearest(missingSides) ?? missingSides[0] ?? null;
    if (side) return { side };
  }
  if (missingParts.length > 0) return { part: missingParts[0]! };
  const side = nearest(missingSides) ?? missingSides[0] ?? null;
  if (side) return { side };
  // Sides and parts are seen, but the size is not consistent yet or too few views count: one more view, close by.
  const again = nearest(cov.requiredSides) ?? cov.requiredSides[0] ?? 'front';
  return { side: again };
}

const SIDE_AZIMUTH: Readonly<Record<(typeof HORIZONTAL_SIDES)[number], number>> = { front: 0, right: 90, back: 180, left: -90 };

/** A side's view: the azimuth of its normal and an elevation inside its cone; the top from above the front, the bottom from below. */
const SIDE_VIEWS: Readonly<Record<ProductCaptureSide, { azimuth: number; elevation: number }>> = {
  front: { azimuth: 0, elevation: 15 }, right: { azimuth: 90, elevation: 10 }, back: { azimuth: 180, elevation: 15 },
  left: { azimuth: -90, elevation: 10 }, top: { azimuth: 0, elevation: 55 }, bottom: { azimuth: 0, elevation: -25 },
};

/**
 * The manifest target a request's still is labelled with (the shared closed vocabulary, §12.3): front, side (left or
 * right), top; the back and the bottom have no target and are `manual`; a part is its detail close-up.
 */
export function requestTarget(request: CoverageRequest): ShotStep['target'] | 'manual' {
  if ('opening' in request) return 'three_quarter';
  if ('part' in request) return 'closeup_detail';
  switch (request.side) {
    case 'front': return 'front';
    case 'left': case 'right': return 'side';
    case 'top': return 'top';
    default: return 'manual';
  }
}

/** The not-shot targets for sides that were skipped or never seen (the back and the bottom have none; see `requestTarget`). */
export function notShotTargetsOf(sides: readonly ProductCaptureSide[]): ShotStep['target'][] {
  const targets: ShotStep['target'][] = [];
  for (const side of sides) {
    const target = requestTarget({ side });
    if (target !== 'manual' && !targets.includes(target)) targets.push(target);
  }
  return targets;
}

/**
 * The step the guidance engine (guidance.ts) aims the camera at for a request. Its id is the side, `three_quarter` or
 * `closeup_detail:<part>`. A view never asks to stand beyond REQUEST_MAX_DISTANCE_M.
 */
export function requestStep(request: CoverageRequest): ShotStep {
  if ('opening' in request) {
    return { id: 'three_quarter', target: 'three_quarter', role: 'view', part: null, azimuth: -45, elevation: 20,
      distanceFactor: VIEW_DISTANCE_FACTOR, maxDistance: REQUEST_MAX_DISTANCE_M };
  }
  if ('part' in request) {
    return { id: `closeup_detail:${request.part}`, target: 'closeup_detail', role: 'closeup', part: request.part, azimuth: null, elevation: null,
      distanceFactor: null };
  }
  const view = SIDE_VIEWS[request.side];
  return { id: request.side, target: requestTarget(request) as ShotStep['target'], role: 'view', part: null, azimuth: view.azimuth,
    elevation: view.elevation, distanceFactor: request.side === 'top' ? 1.2 : VIEW_DISTANCE_FACTOR, maxDistance: REQUEST_MAX_DISTANCE_M };
}

export function sameRequest(a: CoverageRequest | null, b: CoverageRequest | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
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
