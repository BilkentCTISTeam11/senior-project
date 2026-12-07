import { floorClampedTarget, poseSeesSide, SIDE_DISTANCE_M } from './coverage';
import type { ProductCaptureSize } from './depthCapture';
import { angleDelta, CLOSEUP_DISTANCE_M, closeupDistance, stepDistance, VIEW_ANGLE_TOLERANCE_DEG, VIEW_DISTANCE_TOLERANCE_M, type ShotStep } from './shotPlan';

/**
 * OC-12 S4R-4 (docs/tasks/capture/OC-12-measured-skeleton.md §12.1.5-12.1.6): the guided capture's rule engine and its
 * auto-shutter. Pure: the native session (ProductDepthCapture.swift) sends signals about five times a second; this
 * decides the one prompt to show and whether to take a still. Guidance compares the camera to the product (azimuth,
 * elevation, distance from the re-found box), never the absolute pose (ARKit drift, §12.1.5).
 *
 * Every threshold here is an *assumption* to be set in D6 on the phone.
 */

/** Faster turning than this blurs a still and loosens tracking (deg/s). *Assumption* (D6). */
export const MAX_ANGULAR_RATE_DEG_S = 20;
/** ARKit's ambient intensity (lumens; 1000 is neutral) below which the room is too dark. *Assumption* (D6). */
export const MIN_AMBIENT_INTENSITY = 250;
/** An exposure longer than this blurs a hand-held still (s). *Assumption* (D6). */
export const MAX_EXPOSURE_DURATION_S = 1 / 30;
/** The product's mask must stay this share of the frame away from every edge. *Assumption* (D6). */
export const MIN_MASK_MARGIN = 0.03;
/** A mask older than this (s) says nothing about the current framing. *Assumption* (D6). */
export const MAX_MASK_AGE_S = 1.5;
/** The Laplacian variance (grey copy, 320 px) below which a frame is blurred. *Assumption* (D6). */
export const MIN_SHARPNESS = 100;
/** The camera must point within this many degrees of the box centre. *Assumption* (D6). */
export const AIM_TOLERANCE_DEG = 12;
/** Every gate held this long before the auto-shutter fires (ms). *Assumption* (D6). */
export const HOLD_MS = 600;
/** After a stored still, the line says so this long before the next target (ms). *Assumption* (D6). */
export const STORED_PAUSE_MS = 800;

export type TrackingState = 'normal' | 'limited' | 'not_available';
/** OC-12 §21.3: the start choice after "Doğru": walk around the product, turn it, or either ("İkisi", the default). */
export type TurnMode = 'walk' | 'turn' | 'both';
export const TURN_MODES: readonly TurnMode[] = ['walk', 'turn', 'both'];
/**
 * OC-12 §21.3: the product's tracked turn since the reference still: its yaw (radians, about +y through the locked box
 * centre, world frame) and its shift on the floor (m); `lost` when the last alignment failed (the yaw is the last accepted).
 */
export type SignalTurn = {
  yaw: number; shiftX: number; shiftZ: number; lost: boolean; reference: boolean;
  /** Flow v3 review follow-up: lost because half a turn away fit as well (absent from an older host: false). */
  ambiguous?: boolean;
};
export type SignalBox = {
  centre: [number, number, number]; size: ProductCaptureSize; yaw: number; floorY: number; source: 'depth' | 'declared' | 'confirmed';
  /**
   * OC-14 Finding B: on the locked box, where its front came from: `prior` (a walk-mode resume or append relocalised into
   * the draft's map kept the capture's first front) or `viewer` (turned to the camera); absent from an older host.
   */
  frontSource?: 'prior' | 'viewer';
};

export type CaptureSignals = {
  tracking: TrackingState;
  trackingReason: string | null;
  angularRate: number | null;
  ambientIntensity: number | null;
  colorTemperature: number | null;
  exposureDurationS: number | null;
  exposureOffsetEV: number | null;
  floorFound: boolean;
  productPicked: boolean;
  capturing: boolean;
  frameCount: number;
  /**
   * `confirmed` (OC-12 §20.1): the size the vendor confirmed with the AR measure lines' "Doğru". Device test 2: from
   * "Doğru" on this is the box locked in the world frame (its centre, size, turn and floor as confirmed); the live one
   * is `liveBox`.
   */
  box: SignalBox | null;
  /** Device test 2: the live Vision/LiDAR box (framing only, never guidance); null without one or from an older host. */
  liveBox?: SignalBox | null;
  /** Device test 2: the camera's world position (m); null from an older host. */
  camera?: [number, number, number] | null;
  /**
   * OC-12 §20.1: the AR measure lines. `measuring` while they are up (no still is taken until "Doğru"), `confirmed` after
   * it, `none` before a box is found; null from an older host without them.
   */
  measure?: 'none' | 'measuring' | 'confirmed' | null;
  /** The raw depth box's size (never the confirmed one), for the size consistency rule (coverage.ts); null without one. */
  measuredSize?: ProductCaptureSize | null;
  /**
   * OC-12 §20 review: the host's ARKit session number ("Tekrar dene" after a failure starts the next, in a new world
   * frame); null from an older host.
   */
  segment?: number | null;
  /** §21.3: the host's mode and the product's tracked turn (null while it is not tracked); absent from an older host. */
  turnMode?: TurnMode | null;
  turn?: SignalTurn | null;
  /** Changes when the native turn reference is reset, including replacement of a temporary lock. */
  turnGeneration?: number;
  /**
   * OC-12 §12 P2.3: depth (or a vertical ARKit plane) sees a wall within 10 cm behind the box across ≥ 60 % of its width:
   * true, false, or null when it cannot tell; absent from a host without it (read as null: unknown).
   */
  wallBehind?: boolean | null;
  pose: { azimuth: number; elevation: number; distance: number } | null;
  aim: { pitch: number; yaw: number } | null;
  maskCoverage: number | null;
  maskMargin: number | null;
  maskAgeS: number | null;
  sharpness: number | null;
  declaredDifference: { width: number; depth: number; height: number; disagrees: boolean } | null;
  timestamp: number;
};

/**
 * The prompt keys, in the order the engine checks them. The movement keys are the §12.1.5 ones: `back` / `closer`
 * (distance), `left` / `right` (walk around the product), `lower` / `higher` (the phone's height), `tilt_up` /
 * `tilt_down` (point the phone); `pan_left` / `pan_right` turn the phone towards the product. The others are the
 * preconditions the session needs first.
 */
export const PROMPT_KEYS = ['tracking', 'slow_down', 'more_light', 'find_floor', 'pick_product', 'find_product', 'measure', 'size_check',
  'back', 'closer', 'right', 'left', 'higher', 'lower', 'tilt_up', 'tilt_down', 'pan_left', 'pan_right', 'reframe', 'steady',
  'hold', 'capturing', 'stored'] as const;
export type PromptKey = (typeof PROMPT_KEYS)[number];

export type Gates = {
  tracking: boolean; motion: boolean; light: boolean; box: boolean; distance: boolean; azimuth: boolean; elevation: boolean;
  aim: boolean; framing: boolean; sharpness: boolean;
};

/**
 * `target`: where the step wants the camera (azimuth, elevation, distance from the box centre; null for a close-up's angles),
 * `pose` the camera now; both for the diagnostics line (device test 2).
 */
export type Guidance = {
  prompt: PromptKey; gates: Gates; ready: boolean;
  target: { azimuth: number | null; elevation: number | null; distance: number | null } | null;
  pose: { azimuth: number; elevation: number; distance: number } | null;
};

// MARK: - Device test 2: hysteresis (docs/tasks/capture/OC-12-flow-v2-phone.md "Device test 2")

/** A pose gate passed on the last signals enters at its tolerance and leaves only past it plus a margin. *Assumption* (D6). */
export const AZIMUTH_LEAVE_DEG = VIEW_ANGLE_TOLERANCE_DEG + 5;
export const ELEVATION_LEAVE_DEG = VIEW_ANGLE_TOLERANCE_DEG + 5;
/** The distance gate: enters within VIEW_DISTANCE_TOLERANCE_M (±10 cm), leaves past it plus this (±20 cm). */
export const DISTANCE_LEAVE_MARGIN_M = 0.1;
/** A close-up's distance band widens by this on each side once inside it. */
export const CLOSEUP_LEAVE_MARGIN_M = 0.05;
/** A direction prompt is shown at least this long before another direction replaces it (ms). *Assumption* (D6). */
export const PROMPT_MIN_HOLD_MS = 1500;
/** A target not reached in this time (while the vendor is being directed) is shot from where the camera is (ms). */
export const TARGET_FALLBACK_MS = 20_000;

/** Which pose gates passed on the last signals (they then use the wider leave tolerance). */
export type PoseLatch = { distance: boolean; azimuth: boolean; elevation: boolean };
export const NO_LATCH: PoseLatch = { distance: false, azimuth: false, elevation: false };

/**
 * `latch`: the pose gates that passed last time (device test 2: they hold until the error is past the tolerance plus a
 * margin, so a pose at the edge does not flip the prompt and reset the hold). `waivePose`: the 20 s fallback, the pose
 * gates pass wherever the camera is (the still is shot "from here"); tracking, light, aim, framing and sharpness stay.
 */
export type GuideOptions = {
  latch?: PoseLatch; waivePose?: boolean;
  /**
   * OC-12 §23 P1.1: whether the live pose's azimuth is known (false: the product's turn is tracked and lost). The
   * request's side is then checked as the credit checks a still with its azimuth unknown. Absent: known.
   */
  azimuthKnown?: boolean;
};

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * The prompt and the gates for one plan step. The first failing check gives the prompt; with every gate passed it is
 * `hold`. `acceptedSizeCheck` is true once the vendor answered the size question (a box more than 3 % off the typed size
 * is asked about at once, §12.1.3).
 */
export function guide(step: ShotStep, s: CaptureSignals, acceptedSizeCheck = false, options: GuideOptions = {}): Guidance {
  const latch = options.latch ?? NO_LATCH;
  const tracking = s.tracking === 'normal';
  const motion = isFiniteNumber(s.angularRate) && s.angularRate <= MAX_ANGULAR_RATE_DEG_S;
  const light = (s.ambientIntensity === null || s.ambientIntensity >= MIN_AMBIENT_INTENSITY)
    && (s.exposureDurationS === null || s.exposureDurationS <= MAX_EXPOSURE_DURATION_S);
  const box = s.box !== null && s.pose !== null;
  let distance = false, azimuth = false, elevation = false;
  let distanceError = 0, azimuthError = 0, elevationError = 0;
  let target: Guidance['target'] = null;
  if (s.box && s.pose) {
    if (step.role === 'view') {
      // P1.3: a target below the box centre keeps the camera above the floor (coverage.ts `floorClampedTarget`).
      const planned = { elevation: step.elevation!, distance: stepDistance(step, s.box.size)! };
      const reachable = floorClampedTarget(planned.elevation, planned.distance, s.box.centre[1] - s.box.floorY) ?? planned;
      const targetDistance = reachable.distance;
      // P1.2: the top and the bottom have no azimuth (any side from above or below).
      target = { azimuth: step.azimuth, elevation: reachable.elevation, distance: targetDistance };
      distanceError = s.pose.distance - targetDistance;
      distance = Math.abs(distanceError) <= VIEW_DISTANCE_TOLERANCE_M + (latch.distance ? DISTANCE_LEAVE_MARGIN_M : 0);
      azimuthError = step.azimuth === null ? 0 : angleDelta(step.azimuth, s.pose.azimuth);
      azimuth = Math.abs(azimuthError) <= (latch.azimuth ? AZIMUTH_LEAVE_DEG : VIEW_ANGLE_TOLERANCE_DEG);
      elevationError = reachable.elevation - s.pose.elevation;
      elevation = Math.abs(elevationError) <= (latch.elevation ? ELEVATION_LEAVE_DEG : VIEW_ANGLE_TOLERANCE_DEG);
      // P1.1: the one predicate. The pose fills the request only where the credit would count the still for its side,
      // with no latch widening: the gate that fails says which way (out of reach: the distance; the top or the bottom:
      // the elevation; a horizontal side: the azimuth).
      if (step.side && !options.waivePose && distance && azimuth && elevation && !poseSeesSide(step.side, s.pose, options.azimuthKnown !== false)) {
        if (s.pose.distance < SIDE_DISTANCE_M[0] || s.pose.distance > SIDE_DISTANCE_M[1]) distance = false;
        else if (step.side === 'top' || step.side === 'bottom') elevation = false;
        else azimuth = false;
      }
    } else {
      const near = closeupDistance(s.pose.distance, s.box.size);
      const widen = latch.distance ? CLOSEUP_LEAVE_MARGIN_M : 0;
      const [low, high] = [CLOSEUP_DISTANCE_M[0] - widen, CLOSEUP_DISTANCE_M[1] + widen];
      target = { azimuth: null, elevation: null, distance: (CLOSEUP_DISTANCE_M[0] + CLOSEUP_DISTANCE_M[1]) / 2 };
      distanceError = near > high ? near - high : near < low ? near - low : 0;
      distance = distanceError === 0;
      azimuth = true;
      elevation = true;
    }
    if (options.waivePose) { distance = true; azimuth = true; elevation = true; }
  }
  // A close-up looks at a part, not at the box centre, and fills the frame: no aim or framing gate.
  const aim = step.role === 'closeup' || (s.aim !== null && Math.abs(s.aim.pitch) <= AIM_TOLERANCE_DEG && Math.abs(s.aim.yaw) <= AIM_TOLERANCE_DEG);
  const freshMask = isFiniteNumber(s.maskAgeS) && s.maskAgeS <= MAX_MASK_AGE_S && isFiniteNumber(s.maskMargin);
  const framing = step.role === 'closeup' || (freshMask && (s.maskMargin as number) >= MIN_MASK_MARGIN);
  const sharpness = isFiniteNumber(s.sharpness) && s.sharpness >= MIN_SHARPNESS;
  const gates: Gates = { tracking, motion, light, box, distance, azimuth, elevation, aim, framing, sharpness };
  const sizeQuestion = s.declaredDifference?.disagrees === true && !acceptedSizeCheck;

  let prompt: PromptKey;
  if (s.capturing) prompt = 'capturing';
  else if (!tracking) prompt = s.trackingReason === 'excessive_motion' ? 'slow_down' : 'tracking';
  else if (!light) prompt = 'more_light';
  else if (!s.floorFound) prompt = 'find_floor';
  else if (!s.productPicked) prompt = 'pick_product';
  else if (!box) prompt = 'find_product';
  else if (s.measure === 'measuring') prompt = 'measure';
  else if (sizeQuestion) prompt = 'size_check';
  else if (!distance) prompt = distanceError > 0 ? 'closer' : 'back';
  else if (!azimuth) prompt = azimuthError > 0 ? 'right' : 'left';
  else if (!elevation) prompt = elevationError > 0 ? 'higher' : 'lower';
  else if (!aim && s.aim && Math.abs(s.aim.pitch) > AIM_TOLERANCE_DEG) prompt = s.aim.pitch > 0 ? 'tilt_up' : 'tilt_down';
  else if (!aim && s.aim && Math.abs(s.aim.yaw) > AIM_TOLERANCE_DEG) prompt = s.aim.yaw > 0 ? 'pan_right' : 'pan_left';
  else if (!aim) prompt = 'find_product';
  else if (!framing) prompt = freshMask ? 'back' : 'reframe';
  else if (!motion || !sharpness) prompt = 'steady';
  else prompt = 'hold';
  // Ready exactly when nothing is left to say: every gate, the floor, the pick, the size answer and no still in flight.
  const ready = prompt === 'hold' && Object.values(gates).every(Boolean);
  return { prompt, gates, ready, target, pose: s.box ? s.pose : null };
}

/** The prompts that send the vendor somewhere (a direction): only these are held against each other. */
export const DIRECTION_PROMPTS: ReadonlySet<PromptKey> = new Set<PromptKey>(['back', 'closer', 'right', 'left', 'higher', 'lower',
  'tilt_up', 'tilt_down', 'pan_left', 'pan_right']);

export type ShownPrompt = { prompt: PromptKey | null; since: number };
export const NO_PROMPT: ShownPrompt = { prompt: null, since: 0 };

/**
 * Device test 2: the prompt shown. A direction prompt stays at least PROMPT_MIN_HOLD_MS before another direction replaces
 * it; anything else (a precondition, `hold`, the shutter's own keys) is shown at once, and a direction after it too.
 */
export function steadyPrompt(shown: ShownPrompt, next: PromptKey, now: number): ShownPrompt {
  if (shown.prompt === next) return shown;
  if (shown.prompt !== null && DIRECTION_PROMPTS.has(shown.prompt) && DIRECTION_PROMPTS.has(next) && now - shown.since < PROMPT_MIN_HOLD_MS) return shown;
  return { prompt: next, since: now };
}

/** The pose gates to latch after a guidance: a view's three, a close-up's distance (the others are not checked there). */
export function latchOf(guidance: Guidance, step: ShotStep): PoseLatch {
  if (!guidance.gates.box) return NO_LATCH;
  return step.role === 'view'
    ? { distance: guidance.gates.distance, azimuth: guidance.gates.azimuth, elevation: guidance.gates.elevation }
    : { distance: guidance.gates.distance, azimuth: false, elevation: false };
}

// MARK: - The auto-shutter (§12.1.6): ready → all gates held for HOLD_MS → capturing → stored → next target

export type ShutterPhase = 'ready' | 'holding' | 'capturing' | 'stored';
export type ShutterState = { phase: ShutterPhase; since: number; auto: boolean };
export type ShutterEvent =
  | { type: 'signals'; ready: boolean; now: number }
  | { type: 'manual'; now: number }
  | { type: 'stored'; now: number }
  | { type: 'failed'; now: number };
/** `fire` asks for one still (`auto` false for the manual shutter); `advance` moves the plan to its next target. */
export type ShutterStep = { state: ShutterState; fire: null | { auto: boolean }; advance: boolean };

export const SHUTTER_START: ShutterState = { phase: 'ready', since: 0, auto: false };

/**
 * One step of the auto-shutter. A new still never starts while one is in flight (`capturing`); the manual shutter skips
 * the hold but not that rule. A failed still goes back to `ready`; a stored one pauses for STORED_PAUSE_MS, then
 * advances the plan.
 */
export function shutter(state: ShutterState, event: ShutterEvent): ShutterStep {
  const stay = (next: ShutterState = state): ShutterStep => ({ state: next, fire: null, advance: false });
  switch (event.type) {
    case 'manual':
      if (state.phase === 'capturing') return stay();
      return { state: { phase: 'capturing', since: event.now, auto: false }, fire: { auto: false }, advance: false };
    case 'stored':
      return state.phase === 'capturing' ? stay({ phase: 'stored', since: event.now, auto: state.auto }) : stay();
    case 'failed':
      return state.phase === 'capturing' ? stay({ phase: 'ready', since: event.now, auto: false }) : stay();
    case 'signals':
      switch (state.phase) {
        case 'capturing':
          return stay();
        case 'stored':
          return event.now - state.since >= STORED_PAUSE_MS
            ? { state: { phase: 'ready', since: event.now, auto: false }, fire: null, advance: true } : stay();
        case 'ready':
          return event.ready ? stay({ phase: 'holding', since: event.now, auto: false }) : stay();
        case 'holding':
          if (!event.ready) return stay({ phase: 'ready', since: event.now, auto: false });
          return event.now - state.since >= HOLD_MS
            ? { state: { phase: 'capturing', since: event.now, auto: true }, fire: { auto: true }, advance: false } : stay();
      }
  }
}

/** The line's key while the shutter is busy: `capturing` and `stored` override the engine's prompt. */
export function promptFor(guidance: Guidance, state: ShutterState): PromptKey {
  if (state.phase === 'capturing') return 'capturing';
  if (state.phase === 'stored') return 'stored';
  return guidance.prompt;
}

// MARK: - Signals from native

const num = (v: unknown): number | null => (isFiniteNumber(v) ? v : null);
const rec = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** The native signals, checked; null when the shape is wrong (an older client). Unknown keys are dropped. */
function boxOf(value: unknown): SignalBox | null {
  const boxValue = rec(value), size = rec(boxValue?.size);
  const centre = Array.isArray(boxValue?.centre) && boxValue.centre.length === 3 && boxValue.centre.every(isFiniteNumber)
    ? boxValue.centre as [number, number, number] : null;
  if (!boxValue || !centre || !size || ![size.width, size.depth, size.height, boxValue.yaw, boxValue.floorY].every(isFiniteNumber)) return null;
  return { centre: [...centre] as [number, number, number], size: { width: size.width as number, depth: size.depth as number, height: size.height as number },
    yaw: boxValue.yaw as number, floorY: boxValue.floorY as number,
    source: boxValue.source === 'declared' || boxValue.source === 'confirmed' ? boxValue.source as 'declared' | 'confirmed' : 'depth' as const,
    ...(boxValue.frontSource === 'prior' || boxValue.frontSource === 'viewer' ? { frontSource: boxValue.frontSource } : {}) };
}

export function parseSignals(value: unknown): CaptureSignals | null {
  const v = rec(value);
  if (!v || (v.tracking !== 'normal' && v.tracking !== 'limited' && v.tracking !== 'not_available') || !isFiniteNumber(v.timestamp)) return null;
  if (typeof v.floorFound !== 'boolean' || typeof v.productPicked !== 'boolean' || typeof v.capturing !== 'boolean') return null;
  const poseValue = rec(v.pose), aimValue = rec(v.aim), diff = rec(v.declaredDifference);
  const box = boxOf(v.box);
  const measured = rec(v.measuredSize);
  const measuredSize = measured && [measured.width, measured.depth, measured.height].every((n) => isFiniteNumber(n) && n > 0)
    ? { width: measured.width as number, depth: measured.depth as number, height: measured.height as number } : null;
  const measure = v.measure === 'none' || v.measure === 'measuring' || v.measure === 'confirmed' ? v.measure : null;
  const pose = poseValue && [poseValue.azimuth, poseValue.elevation, poseValue.distance].every(isFiniteNumber)
    ? { azimuth: poseValue.azimuth as number, elevation: poseValue.elevation as number, distance: poseValue.distance as number } : null;
  const aim = aimValue && isFiniteNumber(aimValue.pitch) && isFiniteNumber(aimValue.yaw) ? { pitch: aimValue.pitch, yaw: aimValue.yaw } : null;
  const declaredDifference = diff && [diff.width, diff.depth, diff.height].every(isFiniteNumber) && typeof diff.disagrees === 'boolean'
    ? { width: diff.width as number, depth: diff.depth as number, height: diff.height as number, disagrees: diff.disagrees } : null;
  const camera = Array.isArray(v.camera) && v.camera.length === 3 && v.camera.every(isFiniteNumber) ? [...v.camera] as [number, number, number] : null;
  const turnValue = rec(v.turn);
  const turn = turnValue && [turnValue.yaw, turnValue.shiftX, turnValue.shiftZ].every(isFiniteNumber) && typeof turnValue.lost === 'boolean'
    ? { yaw: turnValue.yaw as number, shiftX: turnValue.shiftX as number, shiftZ: turnValue.shiftZ as number, lost: turnValue.lost,
      reference: turnValue.reference === true, ...(turnValue.ambiguous === true ? { ambiguous: true } : {}) } : null;
  const turnMode = (TURN_MODES as readonly unknown[]).includes(v.turnMode) ? v.turnMode as TurnMode : null;
  return {
    tracking: v.tracking, trackingReason: typeof v.trackingReason === 'string' ? v.trackingReason : null,
    angularRate: num(v.angularRate), ambientIntensity: num(v.ambientIntensity), colorTemperature: num(v.colorTemperature),
    exposureDurationS: num(v.exposureDurationS), exposureOffsetEV: num(v.exposureOffsetEV),
    floorFound: v.floorFound, productPicked: v.productPicked, capturing: v.capturing,
    frameCount: Number.isInteger(v.frameCount) ? v.frameCount as number : 0,
    box, liveBox: boxOf(v.liveBox), camera, pose: box ? pose : null, aim: box ? aim : null,
    maskCoverage: num(v.maskCoverage), maskMargin: num(v.maskMargin), maskAgeS: num(v.maskAgeS), sharpness: num(v.sharpness),
    declaredDifference, measure, measuredSize, timestamp: v.timestamp,
    segment: Number.isInteger(v.segment) && (v.segment as number) >= 0 ? v.segment as number : null,
    turnMode, turn,
    ...(typeof v.wallBehind === 'boolean' ? { wallBehind: v.wallBehind } : {}),
    ...(Number.isInteger(v.turnGeneration) && (v.turnGeneration as number) >= 0 ? { turnGeneration: v.turnGeneration as number } : {}),
  };
}
