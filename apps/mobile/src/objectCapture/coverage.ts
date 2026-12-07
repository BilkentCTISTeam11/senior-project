import type { AiFace } from './captureAi';
import type { ProductCaptureFace, ProductCaptureSide, ProductCaptureSize, ProductCaptureTemplateId } from './depthCapture';
import { MIN_SHARPNESS } from './guidance';
import { angleDelta, TEMPLATE_PARTS, VIEW_DISTANCE_FACTOR, VIEW_DISTANCE_MIN_M, type ShotStep } from './shotPlan';

/**
 * OC-12 §20.2 (docs/tasks/capture/OC-12-measured-skeleton.md): the adaptive capture's coverage, consistency and stop rules.
 * Pure: the guided controller feeds it every stored still (its pose to the product box, its sharpness, whether its mask
 * lies inside the frame, the raw depth box measured with it and, when the guidance call answered, the AI's judgement) and
 * asks for the next view or part. Every threshold is an *assumption* (D6) until the device tests set it.
 *
 * Product frame (as ProductCaptureMath.swift): azimuth from the front axis (0 front, +90: the right of a person standing
 * in front of the product, facing it, ±180 the back), elevation above the box centre. A side's outward normal: front +z,
 * back -z, right +x, left -x, top +y.
 *
 * OC-12 §21.2 (capture flow v3): a still's label (its manifest `face`) is the AI's face when its confidence is at least
 * AI_FACE_MIN_CONFIDENCE, else the phone's own estimate (`phoneFace`: in turn mode the product-frame azimuth, in walk mode
 * the world azimuth to the locked box), else `unknown`. The sides count by these labels; the geometric cone test is a
 * second signal: when it disagrees with an AI label under AI_FACE_SURE_CONFIDENCE, the still counts for neither.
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
/**
 * OC-12 §23 P1.1: the top is seen from this elevation up, for the phone's label, the credit and the shutter alike (device
 * test 5: the shutter fired at 48°, the credit wanted 50° and the cone test 40°).
 */
export const TOP_FACE_ELEVATION_DEG = 50;
/** P1.3: a requested pose keeps the camera at least this far above the floor (m); the credit does not need it. */
export const MIN_CAMERA_FLOOR_CLEARANCE_M = 0.15;

/**
 * OC-12 §23 P1.1, the one predicate: whether a pose sees a side. The shutter (guidance.ts `guide`, "this pose fills the
 * request") and the credit (`sidesOfStill`, "this still counts") both ask it, with the same thresholds:
 * - the distance from the box centre within SIDE_DISTANCE_M;
 * - P1.2: the top from TOP_FACE_ELEVATION_DEG up and the bottom from BOTTOM_MAX_ELEVATION_DEG down, from the elevation and
 *   the distance alone (the azimuth is not needed);
 * - a horizontal side with its azimuth known, the camera within SIDE_MAX_ANGLE_DEG of its outward normal (the cone test).
 * Whether the bottom is required (the form's "bottom visible") is the caller's.
 */
export function poseSeesSide(side: ProductCaptureSide, pose: CoveragePose, azimuthKnown = true): boolean {
  if (![pose.elevation, pose.distance].every(Number.isFinite)) return false;
  if (pose.distance < SIDE_DISTANCE_M[0] || pose.distance > SIDE_DISTANCE_M[1]) return false;
  if (side === 'top') return pose.elevation >= TOP_FACE_ELEVATION_DEG;
  if (side === 'bottom') return pose.elevation <= BOTTOM_MAX_ELEVATION_DEG;
  if (!azimuthKnown || !Number.isFinite(pose.azimuth)) return false;
  const az = rad(pose.azimuth), el = rad(pose.elevation);
  const toCamera = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)] as const;
  const n = NORMALS[side];
  return toCamera[0] * n[0] + toCamera[1] * n[1] + toCamera[2] * n[2] >= Math.cos(rad(SIDE_MAX_ANGLE_DEG)) - 1e-12;
}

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
  /** OC-14 Finding A: an AI left/right counts (`trusted`, the default) or not (`ignored`, walk mode). */
  aiLeftRight?: AiLeftRight;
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

/**
 * §21.2: the phone's own face for a still: the top from TOP_FACE_ELEVATION_DEG up (P1.2: whether or not the azimuth is
 * known), else the side whose quarter of the azimuth the camera stands in (front within ±45°, right 45-135°, ...). Null
 * without a pose, or for a horizontal side with its azimuth unknown. Never the bottom: the phone's pose credits it through
 * `poseSeesSide` (the manifest's faces have the bottom since P1 follow-up 3, but only the AI's label names it).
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

/** The sides a pose sees by the one predicate (`poseSeesSide`), in SIDE_ORDER; the bottom only when it is visible. */
function geometricSides(pose: CoveragePose, azimuthKnown: boolean, bottomVisible: boolean): ProductCaptureSide[] {
  return SIDE_ORDER.filter((side) => (side !== 'bottom' || bottomVisible) && poseSeesSide(side, pose, azimuthKnown));
}

/**
 * The sides one still sees. It must count (sharp, not judged blurred) and its mask must lie inside the frame (§20.2). Then:
 * - with a pose, the sides `poseSeesSide` credits (P1.2: the top and the bottom from the elevation and the distance, also
 *   with the azimuth unknown);
 * - §21.2 / P1.1: an AI label may add its side, never take away a side the geometry credits. It adds its side when the
 *   geometry already sees it, when the still has no pose or its azimuth is not known, or when the AI is sure
 *   (AI_FACE_SURE_CONFIDENCE); a less sure label that disagrees adds nothing. The bottom is added only when it is visible.
 * - without a pose an earlier epoch's stored phone label counts alone (flow v3 review, finding 3).
 * OC-14 Finding A: with `aiLeftRight: 'ignored'` an AI left/right is not the label, so it adds no side.
 */
export function sidesOfStill(still: CoverageStill, bottomVisible: boolean, aiLeftRight: AiLeftRight = 'trusted'): ProductCaptureSide[] {
  const pose = still.pose;
  if (!stillCounts(still) || !still.maskInside) return [];
  const label = stillLabel(still, aiLeftRight);
  const ai = label.source === 'ai' ? (label.face as Exclude<AiFace, 'unknown'>) : null;
  const aiSide: ProductCaptureSide | null = ai === 'bottom' && !bottomVisible ? null : ai;
  // Flow v3 review (finding 3): without a pose a label counts alone: the AI's, or an earlier epoch's stored phone label.
  const alone = aiSide ?? (label.source === 'phone' && still.storedFace ? still.storedFace : null);
  if (!pose || ![pose.elevation, pose.distance].every(Number.isFinite)) return alone ? [alone] : [];
  if (pose.distance < SIDE_DISTANCE_M[0] || pose.distance > SIDE_DISTANCE_M[1]) return [];
  const geometry = geometricSides(pose, still.azimuthKnown !== false, bottomVisible);
  if (!aiSide || geometry.includes(aiSide)) return geometry;
  const azimuthKnown = still.azimuthKnown !== false && Number.isFinite(pose.azimuth);
  const adds = !azimuthKnown || (label.confidence ?? 0) >= AI_FACE_SURE_CONFIDENCE;
  return adds ? SIDE_ORDER.filter((side) => side === aiSide || geometry.includes(side)) : geometry;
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
    const sides = sidesOfStill(still, options.bottomVisible, options.aiLeftRight);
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
   * Device test 2 / OC-12 §23 P1.4: requests already shot once (by the auto-shutter, the 20 s fallback or a press) without
   * adding coverage. They come after the fresh ones (each is asked once more only when no fresh one is left).
   */
  tried?: readonly CoverageRequest[];
  /** P1.4: requests shot twice without adding coverage: never asked again (the caller also stops requiring them). */
  dropped?: readonly CoverageRequest[];
};

/**
 * The rules' next request (§20.2): the same one after a blurred still ("biraz daha sabit") unless it was dropped; else the
 * missing horizontal side nearest to where the camera stands (the least walking), then the top, then the bottom, then a
 * missing part; while the size or the view count is short, the nearest required side again. Null when the stop rule
 * holds. P1.4: a dropped request is never returned, and a tried one only once nothing fresh is left (`untried` never
 * falls back to the whole list).
 */
export function nextRequest(cov: Coverage, context: NextContext): CoverageRequest | null {
  const tried = context.tried ?? [];
  const dropped = context.dropped ?? [];
  const isIn = (list: readonly CoverageRequest[], request: CoverageRequest) => list.some((t) => sameRequest(t, request));
  if (context.last && !stillCounts(context.last) && context.lastRequest && !isIn(dropped, context.lastRequest)) return context.lastRequest;
  if (cov.done) return null;
  const sides = cov.missingSides.filter((side) => !isIn(dropped, { side }));
  const parts = cov.missingParts.filter((part) => !isIn(dropped, { part }));
  const untriedSides = sides.filter((side) => !isIn(tried, { side }));
  const untriedParts = parts.filter((part) => !isIn(tried, { part }));
  const nearest = (list: readonly ProductCaptureSide[]): ProductCaptureSide | null => {
    const horizontal = HORIZONTAL_SIDES.filter((side) => list.includes(side));
    if (horizontal.length === 0) return list[0] ?? null;
    if (context.azimuth === null || !Number.isFinite(context.azimuth)) return horizontal[0]!;
    const azimuth = context.azimuth;
    return [...horizontal].sort((a, b) => Math.abs(angleDelta(SIDE_AZIMUTH[a], azimuth)) - Math.abs(angleDelta(SIDE_AZIMUTH[b], azimuth)))[0]!;
  };
  // Fresh sides first, then fresh parts, then (once each) the tried sides and parts.
  const fresh = nearest(untriedSides);
  if (fresh) return { side: fresh };
  if (untriedParts.length > 0) return { part: untriedParts[0]! };
  const again = nearest(sides);
  if (again) return { side: again };
  if (parts.length > 0) return { part: parts[0]! };
  // Sides and parts are seen (or dropped), but the size is not consistent yet or too few views count: one more view,
  // close by. Not a missing-side request, so it is never dropped (the cap ends it).
  if (cov.missingSides.length > 0 || cov.missingParts.length > 0) return null;
  const more = nearest(cov.requiredSides) ?? 'front';
  return { side: more };
}

const SIDE_AZIMUTH: Readonly<Record<(typeof HORIZONTAL_SIDES)[number], number>> = { front: 0, right: 90, back: 180, left: -90 };

/**
 * A side's view: the azimuth of its normal and an elevation inside its cone. P1.2: the top and the bottom have no azimuth
 * (from above or below, any side); P1.3: the bottom from -20° (the floor clamp, `floorClampedTarget`, sets its distance).
 */
const SIDE_VIEWS: Readonly<Record<ProductCaptureSide, { azimuth: number | null; elevation: number }>> = {
  front: { azimuth: 0, elevation: 15 }, right: { azimuth: 90, elevation: 10 }, back: { azimuth: 180, elevation: 15 },
  left: { azimuth: -90, elevation: 10 }, top: { azimuth: null, elevation: 55 }, bottom: { azimuth: null, elevation: -20 },
};

/**
 * OC-12 §23 P1.3: a view target the camera can reach: with a negative elevation the distance is cut so the camera stays at
 * least MIN_CAMERA_FLOOR_CLEARANCE_M above the floor (`centreHeight`: the box centre above the floor, m), never under
 * VIEW_DISTANCE_MIN_M; when that is too near, the elevation rises towards the floor-clear one. Null when no such target
 * still lies inside the credit (the bottom from BOTTOM_MAX_ELEVATION_DEG down): the bottom of a low box cannot be shot.
 */
export function floorClampedTarget(elevation: number, distance: number, centreHeight: number): { elevation: number; distance: number } | null {
  if (!(elevation < 0) || ![elevation, distance, centreHeight].every(Number.isFinite)) return { elevation, distance };
  const room = centreHeight - MIN_CAMERA_FLOOR_CLEARANCE_M;
  const below = (el: number, d: number) => d * Math.sin(rad(-el));
  if (below(elevation, distance) <= room) return { elevation, distance };
  const reach = room > 0 ? room / Math.sin(rad(-elevation)) : 0;
  if (reach >= VIEW_DISTANCE_MIN_M) return { elevation, distance: reach };
  // Too near at this elevation: the farthest elevation that clears the floor at the nearest view distance.
  const ratio = room / VIEW_DISTANCE_MIN_M;
  const raised = ratio > 0 ? -(Math.asin(Math.min(1, ratio)) * 180) / Math.PI : 0;
  if (elevation <= BOTTOM_MAX_ELEVATION_DEG && raised > BOTTOM_MAX_ELEVATION_DEG) return null;
  return { elevation: raised, distance: VIEW_DISTANCE_MIN_M };
}

/**
 * The manifest target a request's still is labelled with (the shared closed vocabulary, §12.3): front, side, top, the
 * opening's three-quarter, a part's detail close-up. §21.2: no view still is `manual` any more (the 20 s fallback and a
 * manual press keep the request's target); the back and the bottom, which the vocabulary has no target for, are `side`
 * (the server reads a target only against the role; the frame's `face` says which side it shows).
 */
export function requestTarget(request: CoverageRequest): ShotStep['target'] {
  if ('opening' in request) return 'three_quarter';
  if ('part' in request) return 'closeup_detail';
  switch (request.side) {
    case 'front': return 'front';
    case 'top': return 'top';
    default: return 'side';
  }
}

/**
 * The not-shot targets for sides that were skipped or never seen: front, side (left or right) and top. The back and the
 * bottom have none of their own (`side` would say the left or right is missing), so they are labelled only through
 * `declaredUnseen`.
 */
export function notShotTargetsOf(sides: readonly ProductCaptureSide[]): ShotStep['target'][] {
  const targets: ShotStep['target'][] = [];
  for (const side of sides) {
    if (side === 'back' || side === 'bottom') continue;
    const target = requestTarget({ side });
    if (!targets.includes(target)) targets.push(target);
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
  return { id: request.side, target: requestTarget(request), role: 'view', part: null, azimuth: view.azimuth,
    elevation: view.elevation, distanceFactor: request.side === 'top' ? 1.2 : VIEW_DISTANCE_FACTOR, maxDistance: REQUEST_MAX_DISTANCE_M,
    side: request.side };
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
