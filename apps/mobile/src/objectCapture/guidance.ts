import { CLOSEUP_DISTANCE_M, surfaceDistance } from './shotPlan';
import type { ProductCaptureSize } from './depthCapture';

/**
 * OC-40 (docs/tasks/capture/OC-40-free-capture.md §2): the guided capture follows the vendor, it does not command. Pure:
 * the native session (ProductDepthCapture.swift) sends signals about five times a second; this says whether a photo can be
 * taken now (`gatesOf`), which real problem there is, if any (`problemOf`, shown through `settleProblem` so that a line
 * never flickers), and keeps the auto-shutter's state. It knows no plan, no target and no next step.
 *
 * Every threshold here is an *assumption* to be set in D6 on the phone.
 */

/** Faster turning than this blurs a still and loosens tracking (deg/s): no photo is taken by itself. *Assumption* (D6). */
export const MAX_ANGULAR_RATE_DEG_S = 20;
/** The same for the camera's own movement (m/s). *Assumption* (D6). */
export const MAX_CAMERA_SPEED_M_S = 0.25;
/** Only from here is it a problem worth a line: ordinary walking and turning is not. *Assumption* (D6). */
export const TOO_FAST_DEG_S = 60;
export const TOO_FAST_M_S = 1;
/** ARKit's ambient intensity (lumens; 1000 is neutral) below which the room is too dark. *Assumption* (D6). */
export const MIN_AMBIENT_INTENSITY = 250;
/** An exposure longer than this blurs a hand-held still (s): 1/30 is an ordinary room, so it is no problem. *Assumption* (D6). */
export const MAX_EXPOSURE_DURATION_S = 1 / 20;
/** The product's mask must stay this share of the frame away from every edge. *Assumption* (D6). */
export const MIN_MASK_MARGIN = 0.01;
/** A mask older than this (s) says nothing about the current framing. *Assumption* (D6). */
export const MAX_MASK_AGE_S = 1.5;
/** The Laplacian variance (grey copy, 320 px) from which a frame is sharp whatever it shows. *Assumption* (D6). */
export const MIN_SHARPNESS = 100;
/** A plain, matt product never reaches MIN_SHARPNESS: it is sharp from this share of what the camera has shown lately. */
export const SHARPNESS_SHARE = 0.5;
/** The live sharpness is compared with the last this many ms. */
export const SHARPNESS_WINDOW_MS = 6000;
/** Every gate held this long before the auto-shutter fires (ms). *Assumption* (D6). */
export const HOLD_MS = 600;
/** After a stored still, the shutter rests this long (ms). *Assumption* (D6). */
export const STORED_PAUSE_MS = 800;

export type TrackingState = 'normal' | 'limited' | 'not_available';
/**
 * OC-12 §21.3: how the host takes the product: `both` (the default) tracks its turn, `walk` takes it as staying where it is
 * (OC-40: the vendor's "Ürün yerinden oynamaz"), `turn` is an older draft's choice.
 */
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
  /** The raw depth box's size (never the confirmed one), kept for the recorder; null without one. */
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
  /**
   * OC-40: how the product looks now: the mean brightness of an 8×8 grid laid over its own rectangle in the frame. Two grids
   * say whether it was turned or handled when the turn itself cannot be followed; null or absent from an older host.
   */
  look?: number[] | null;
  declaredDifference: { width: number; depth: number; height: number; disagrees: boolean } | null;
  timestamp: number;
};

// MARK: - Can a photo be taken now?

export type Gates = { tracking: boolean; motion: boolean; light: boolean; box: boolean; framing: boolean; sharpness: boolean };
/** What the signals alone do not say: the camera's speed (m/s; null unknown) and the sharpness a frame needs here. */
export type LiveFacts = { speed: number | null; floor: number };

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The sharpness a photo needs: MIN_SHARPNESS, or half of what these frames usually have when that is less. */
export function sharpnessFloor(values: readonly number[]): number {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0) return MIN_SHARPNESS;
  return Math.min(MIN_SHARPNESS, SHARPNESS_SHARE * sorted[Math.floor(sorted.length / 2)]!);
}

const enoughLight = (s: CaptureSignals) => (s.ambientIntensity === null || s.ambientIntensity >= MIN_AMBIENT_INTENSITY)
  && (s.exposureDurationS === null || s.exposureDurationS <= MAX_EXPOSURE_DURATION_S);
const freshMask = (s: CaptureSignals) => isFiniteNumber(s.maskAgeS) && s.maskAgeS <= MAX_MASK_AGE_S && isFiniteNumber(s.maskMargin);

/** The camera is as near as for a close detail. */
export function isNear(s: CaptureSignals): boolean {
  return s.box !== null && s.pose !== null && surfaceDistance(s.pose, s.box.size) <= CLOSEUP_DISTANCE_M[1];
}
/** The whole product is inside the frame. */
export function isFramed(s: CaptureSignals): boolean {
  return freshMask(s) && (s.maskMargin as number) >= MIN_MASK_MARGIN;
}

export function gatesOf(s: CaptureSignals, facts: LiveFacts): Gates {
  return {
    tracking: s.tracking === 'normal',
    motion: isFiniteNumber(s.angularRate) && s.angularRate <= MAX_ANGULAR_RATE_DEG_S && (facts.speed === null || facts.speed <= MAX_CAMERA_SPEED_M_S),
    light: enoughLight(s),
    box: s.box !== null && s.pose !== null && s.measure !== 'measuring',
    framing: isFramed(s),
    sharpness: isFiniteNumber(s.sharpness) && s.sharpness >= facts.floor,
  };
}

// MARK: - The line: a setup step, a real problem, or nothing

/** What the session needs before the first photo (the host's own steps: the floor, the tap, the measure lines). */
export type SetupKey = 'find_floor' | 'pick_product' | 'find_product' | 'measure';
export function setupOf(s: CaptureSignals): SetupKey | null {
  if (!s.floorFound) return 'find_floor';
  if (!s.productPicked) return 'pick_product';
  if (!s.box || !s.pose) return 'find_product';
  return s.measure === 'measuring' ? 'measure' : null;
}

/**
 * The real problems, named by the diagnostics' words: tracking lost, too fast, too dark, the product does not fit the frame
 * (`back`), it is out of the frame (`reframe`), the picture is not sharp (`steady`).
 */
export type ProblemKey = 'tracking' | 'slow_down' | 'more_light' | 'back' | 'reframe' | 'steady';
/** A mask not seen for this long (s) means the product is out of the frame. *Assumption* (D6). */
export const OUT_OF_FRAME_AGE_S = 3;

export function problemOf(s: CaptureSignals, facts: LiveFacts): ProblemKey | null {
  // Starting up is no problem: the setup line stands meanwhile.
  if (s.tracking !== 'normal' && s.trackingReason === 'initializing') return null;
  if (s.tracking !== 'normal') return s.trackingReason === 'excessive_motion' ? 'slow_down' : 'tracking';
  if ((s.angularRate ?? 0) > TOO_FAST_DEG_S || (facts.speed ?? 0) > TOO_FAST_M_S) return 'slow_down';
  if (!enoughLight(s)) return 'more_light';
  if (setupOf(s) !== null) return null;
  if (freshMask(s)) {
    if (!isFramed(s)) return 'back';
  } else if (s.maskAgeS === null || s.maskAgeS > OUT_OF_FRAME_AGE_S) return isNear(s) ? 'back' : 'reframe';
  const gates = gatesOf(s, facts);
  return gates.motion && !gates.sharpness && s.sharpness !== null ? 'steady' : null;
}

/**
 * Why no photo comes by itself although nothing is wrong, each with what works: only "Deklanşör" does (the bound, the retries of
 * a blurred view, or a product that looks the same from every side), the product must rest, or no photo fits any more.
 */
export type HoldKey = 'only_press' | 'at_rest' | 'full';

/** A problem is shown once it has lasted this long (ms): a passing one never is. */
export const PROBLEM_SHOW_MS: Readonly<Record<ProblemKey | HoldKey, number>> = { tracking: 1000, slow_down: 600, more_light: 1000, back: 1000, reframe: 1000, steady: 2000,
  only_press: 1500, at_rest: 500, full: 0 };
/** A shown line stays at least this long, and goes once its problem has been gone for PROBLEM_CLEAR_MS. */
export const PROBLEM_MIN_SHOWN_MS = 1500;
export const PROBLEM_CLEAR_MS = 700;

export type ProblemState<K extends ProblemKey | HoldKey = ProblemKey> = { shown: K | null; shownAt: number; seenAt: number; next: K | null; nextSince: number };
export const NO_PROBLEM: ProblemState<never> = { shown: null, shownAt: 0, seenAt: 0, next: null, nextSince: 0 };

/** One step of the line's hysteresis: `raw` is the problem now; `shown` in the result is what the line says. */
export function settleProblem<K extends ProblemKey | HoldKey>(state: ProblemState<K>, raw: K | null, now: number): ProblemState<K> {
  const next = raw === state.next ? state : { ...state, next: raw, nextSince: now };
  const seen = raw !== null && raw === next.shown ? { ...next, seenAt: now } : next;
  const due = raw !== null && now - seen.nextSince >= PROBLEM_SHOW_MS[raw];
  if (seen.shown === null) return due ? { ...seen, shown: raw, shownAt: now, seenAt: now } : seen;
  if (raw === seen.shown || now - seen.shownAt < PROBLEM_MIN_SHOWN_MS) return seen;
  if (due) return { ...seen, shown: raw, shownAt: now, seenAt: now };
  return now - seen.seenAt >= PROBLEM_CLEAR_MS ? { ...seen, shown: null } : seen;
}

// MARK: - The auto-shutter: ready → all gates held for HOLD_MS → capturing → stored

export type ShutterPhase = 'ready' | 'holding' | 'capturing' | 'stored';
export type ShutterState = { phase: ShutterPhase; since: number; auto: boolean };
export type ShutterEvent =
  | { type: 'signals'; ready: boolean; now: number }
  | { type: 'manual'; now: number }
  | { type: 'stored'; now: number }
  | { type: 'failed'; now: number };
/** `fire` asks for one still (`auto` false for the manual shutter). */
export type ShutterStep = { state: ShutterState; fire: null | { auto: boolean } };

export const SHUTTER_START: ShutterState = { phase: 'ready', since: 0, auto: false };

/**
 * One step of the auto-shutter. A new still never starts while one is in flight (`capturing`); the manual shutter skips
 * the hold but not that rule. A failed still goes back to `ready`; a stored one after STORED_PAUSE_MS.
 */
export function shutter(state: ShutterState, event: ShutterEvent): ShutterStep {
  const stay = (next: ShutterState = state): ShutterStep => ({ state: next, fire: null });
  switch (event.type) {
    case 'manual':
      if (state.phase === 'capturing') return stay();
      return { state: { phase: 'capturing', since: event.now, auto: false }, fire: { auto: false } };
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
            ? { state: { phase: 'ready', since: event.now, auto: false }, fire: null } : stay();
        case 'ready':
          return event.ready ? stay({ phase: 'holding', since: event.now, auto: false }) : stay();
        case 'holding':
          if (!event.ready) return stay({ phase: 'ready', since: event.now, auto: false });
          return event.now - state.since >= HOLD_MS
            ? { state: { phase: 'capturing', since: event.now, auto: true }, fire: { auto: true } } : stay();
      }
  }
}

// MARK: - How the product looks (OC-40): was it turned or handled?

export const LOOK_CELLS = 64;
/** Two looks differ by less than this while nothing moves, and by more than LOOK_NEW when another side shows. *Assumption* (D6). */
export const LOOK_STILL = 0.2;
export const LOOK_NEW = 0.45;

/** The mean difference of two looks, each brought to mean 0 and deviation 1 (the light does not count); null when either is missing. */
export function lookDifference(a: readonly number[] | null | undefined, b: readonly number[] | null | undefined): number | null {
  if (!a || !b || a.length !== b.length || a.length === 0) return null;
  const normal = (values: readonly number[]) => {
    const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
    // A nearly even surface has no pattern to compare: its noise is not blown up.
    const deviation = Math.max(4, Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length));
    return values.map((v) => (v - mean) / deviation);
  };
  const [x, y] = [normal(a), normal(b)];
  return x.reduce((sum, v, i) => sum + Math.abs(v - y[i]!), 0) / x.length;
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
    ...(Array.isArray(v.look) && v.look.length === LOOK_CELLS && v.look.every(isFiniteNumber) ? { look: [...v.look] as number[] } : {}),
    declaredDifference, measure, measuredSize, timestamp: v.timestamp,
    segment: Number.isInteger(v.segment) && (v.segment as number) >= 0 ? v.segment as number : null,
    turnMode, turn,
    ...(typeof v.wallBehind === 'boolean' ? { wallBehind: v.wallBehind } : {}),
    ...(Number.isInteger(v.turnGeneration) && (v.turnGeneration as number) >= 0 ? { turnGeneration: v.turnGeneration as number } : {}),
  };
}
