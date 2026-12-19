/**
 * OC-12 S1 — the category templates. A template is a small set of numbers with bounds (overall width, depth, height,
 * seat height, tube radius, slab thickness, ...) and a function from those numbers to its parts. Every part is a
 * primitive the fitter measures exact distance to (an axis-aligned box or a round tube along a polyline).
 *
 * Coordinates: glTF metres, y up, the product on y = 0, centred in x and z, its front facing +z; "left" is −x (the
 * left as seen from the front, the blueprint's face order). Every template is built so its parts' union bounds are
 * exactly width × height × depth: tube ends are round caps, so tube paths are inset by the radius.
 */
import type { MaterialPreset } from '@keyif/scene-engine/blueprint';
import { fitVec3, tiltedSlab, type FitGeometry } from './primitives.js';

export const FIT_TEMPLATE_IDS = ['cantilever_chair', 'cantilever_chair_v2', 'four_leg_chair', 'box_cabinet', 'armchair'] as const;
export type FitTemplateId = (typeof FIT_TEMPLATE_IDS)[number];

/** The six faces of a product: front +z, back −z, left −x, right +x, top +y, bottom −y. */
export const FIT_SIDES = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;
export type FitSide = (typeof FIT_SIDES)[number];

export const FIT_PART_ROLES = ['runner', 'bend', 'upright', 'arm', 'seat', 'back', 'leg', 'body', 'plinth', 'door', 'cushion'] as const;
export type FitPartRole = (typeof FIT_PART_ROLES)[number];

export interface FitPart {
  id: string;
  role: FitPartRole;
  geometry: FitGeometry;
  /** The product faces this part belongs to (for labelling a part whose faces were not shot). */
  sides: readonly FitSide[];
}

export interface FitSize {
  width: number;
  depth: number;
  height: number;
}

export interface FitParamSpec {
  name: string;
  min: number;
  max: number;
  /** The coordinate search's first step for this number. */
  step: number;
  /** The search stops refining this number once its step is below this. */
  minStep: number;
}

export type FitParams = Readonly<Record<string, number>>;

export interface FitTemplateOptions {
  /** box_cabinet only: the number of equal doors across the front (fixed, not fitted). 0 by default. */
  doors?: number;
  /** cantilever_chair_v2 only: arm rests at the seat's sides (fixed, not fitted). True by default. */
  arms?: boolean;
  /**
   * cantilever_chair_v2 only: where the runners are joined by a floor bar: across the rear ends (a closed sled, the
   * default) or across the uprights' feet (the S1 template's front bend).
   */
  crossBar?: 'rear' | 'front';
}

export interface FitTemplate {
  id: FitTemplateId;
  params: readonly FitParamSpec[];
  /** The starting numbers for a declared size: the size itself and typical values for the rest, inside the bounds. */
  initial(declared: FitSize): FitParams;
  parts(params: FitParams, options?: FitTemplateOptions): FitPart[];
  /**
   * The parameters `parts` does not use as given because a constraint between parameters holds them (a seat height
   * kept below the overall height, say). Such a value is pinned as surely as one on its bound, so the fit report lists
   * it in `boundSaturated` too (OC-12 §12.4).
   */
  clamped(params: FitParams, options?: FitTemplateOptions): string[];
  /** The tube radius parameters and the part roles each one sizes (S5c measures them from photo boundaries). */
  radii?: Readonly<Record<string, readonly FitPartRole[]>>;
  /** This template's evaluation budget when the caller gives none (a richer template needs more). */
  maxEvaluations?: number;
  /**
   * OC-12 §20.4: the preset a part of this role gets when its hint names none (instead of `materialFor`'s neutral
   * defaults), e.g. an armchair's upholstered arms are fabric, not the painted metal of a chair frame.
   */
  materialDefaults?: Readonly<Partial<Record<FitPartRole, MaterialPreset>>>;
}

/** A value held by a constraint: it differs from what `parts` uses by more than this (m or rad). */
const CLAMP_EPS = 1e-9;
const heldBy = (value: number, lo: number, hi: number): boolean => value < lo - CLAMP_EPS || value > hi + CLAMP_EPS;

/** Which number of every template is the overall size on each axis. */
export const FIT_SIZE_PARAMS: Readonly<Record<keyof FitSize, string>> = { width: 'width', depth: 'depth', height: 'height' };

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const SIZE_STEP = 0.02;
const SIZE_MIN_STEP = 0.0002;

const sizeParams = (w: [number, number], d: [number, number], h: [number, number]): FitParamSpec[] => [
  { name: 'width', min: w[0], max: w[1], step: SIZE_STEP, minStep: SIZE_MIN_STEP },
  { name: 'depth', min: d[0], max: d[1], step: SIZE_STEP, minStep: SIZE_MIN_STEP },
  { name: 'height', min: h[0], max: h[1], step: SIZE_STEP, minStep: SIZE_MIN_STEP },
];

/** Reads a number, clamped into its bounds (the search keeps them inside; a caller may not). */
function read(specs: readonly FitParamSpec[], params: FitParams, name: string): number {
  const spec = specs.find((s) => s.name === name);
  const value = params[name];
  if (!spec || value === undefined || !Number.isFinite(value)) throw new Error(`Template parameter ${name} is missing`);
  return clamp(value, spec.min, spec.max);
}

function initialFrom(specs: readonly FitParamSpec[], values: Record<string, number>): FitParams {
  const out: Record<string, number> = {};
  for (const s of specs) out[s.name] = clamp(values[s.name] ?? (s.min + s.max) / 2, s.min, s.max);
  return out;
}

const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): FitGeometry => ({
  kind: 'box',
  box: { min: fitVec3(x0, y0, z0), max: fitVec3(x1, y1, z1) },
});
const tube = (radius: number, ...path: [number, number, number][]): FitGeometry => ({
  kind: 'tube',
  tube: { radius, path: path.map(([x, y, z]) => fitVec3(x, y, z)) },
});

/** A typical seat height as a share of the overall height of a chair. */
const SEAT_SHARE = 0.56;

const CANTILEVER_PARAMS: readonly FitParamSpec[] = [
  ...sizeParams([0.3, 1.0], [0.3, 1.0], [0.5, 1.3]),
  { name: 'seatHeight', min: 0.25, max: 0.7, step: 0.02, minStep: 0.0002 },
  { name: 'tubeRadius', min: 0.006, max: 0.02, step: 0.002, minStep: 0.00005 },
  { name: 'seatThickness', min: 0.01, max: 0.1, step: 0.01, minStep: 0.0002 },
  { name: 'backThickness', min: 0.01, max: 0.08, step: 0.01, minStep: 0.0002 },
];

/**
 * A cantilever chair: two sled runners along z on the floor at x = ±(width/2 − r), joined at the front by a bend
 * across x; two uprights rising from the runners' front ends to the seat; a seat slab between the tubes; a back slab
 * at the rear from the seat's underside to the full height. The back is not tilted (backTilt is fixed at 0 in S1).
 */
export const CANTILEVER_CHAIR: FitTemplate = {
  id: 'cantilever_chair',
  params: CANTILEVER_PARAMS,
  radii: { tubeRadius: ['runner', 'bend', 'upright'] },
  clamped: (p) => {
    const get = (n: string) => read(CANTILEVER_PARAMS, p, n);
    const out: string[] = [];
    if (heldBy(get('seatHeight'), 2 * get('tubeRadius') + get('seatThickness') + 0.01, get('height') - 0.05)) out.push('seatHeight');
    if (heldBy(get('backThickness'), 0, get('depth') / 2)) out.push('backThickness');
    return out;
  },
  initial: (d) =>
    initialFrom(CANTILEVER_PARAMS, {
      width: d.width,
      depth: d.depth,
      height: d.height,
      seatHeight: SEAT_SHARE * d.height,
      tubeRadius: 0.0125,
      seatThickness: 0.03,
      backThickness: 0.025,
    }),
  parts: (p) => {
    const get = (n: string) => read(CANTILEVER_PARAMS, p, n);
    const w = get('width');
    const d = get('depth');
    const h = get('height');
    const r = get('tubeRadius');
    const ts = get('seatThickness');
    const tb = Math.min(get('backThickness'), d / 2);
    const hs = clamp(get('seatHeight'), 2 * r + ts + 0.01, h - 0.05);
    const xs = w / 2 - r;
    const zf = d / 2 - r;
    const zb = -d / 2 + r;
    const xi = w / 2 - 2 * r;
    return [
      { id: 'runner_left', role: 'runner', geometry: tube(r, [-xs, r, zb], [-xs, r, zf]), sides: ['left', 'bottom'] },
      { id: 'runner_right', role: 'runner', geometry: tube(r, [xs, r, zb], [xs, r, zf]), sides: ['right', 'bottom'] },
      { id: 'front_bend', role: 'bend', geometry: tube(r, [-xs, r, zf], [xs, r, zf]), sides: ['front', 'bottom'] },
      { id: 'upright_left', role: 'upright', geometry: tube(r, [-xs, r, zf], [-xs, hs - ts, zf]), sides: ['front', 'left'] },
      { id: 'upright_right', role: 'upright', geometry: tube(r, [xs, r, zf], [xs, hs - ts, zf]), sides: ['front', 'right'] },
      { id: 'seat', role: 'seat', geometry: box(-xi, hs - ts, -d / 2 + tb, xi, hs, d / 2), sides: ['top', 'front', 'left', 'right'] },
      { id: 'back', role: 'back', geometry: box(-xi, hs - ts, -d / 2, xi, h, -d / 2 + tb), sides: ['back', 'top', 'left', 'right'] },
    ];
  },
};

/**
 * OC-12 S5c: the rich cantilever chair. Its parameters and their bounds; a bound wider than the S1 template's is
 * marked and its physical reason given.
 */
const CANTILEVER_V2_PARAMS: readonly FitParamSpec[] = [
  ...sizeParams([0.3, 1.0], [0.3, 1.0], [0.5, 1.3]),
  /** The seat's top. */
  { name: 'seatHeight', min: 0.25, max: 0.7, step: 0.02, minStep: 0.0002 },
  /** Wider than S1 (0.10): an upholstered seat cushion is up to 15 cm thick. */
  { name: 'seatThickness', min: 0.01, max: 0.15, step: 0.01, minStep: 0.0002 },
  /** The seat's own width and depth, not the overall ones (frame tubes and arms stand outside it). */
  { name: 'seatWidth', min: 0.25, max: 1.0, step: 0.02, minStep: 0.0002 },
  { name: 'seatDepth', min: 0.25, max: 1.0, step: 0.02, minStep: 0.0002 },
  /** The frame tube (runners, cross bar, uprights); as S1: 12–40 mm across covers steel-tube chairs. */
  { name: 'tubeRadius', min: 0.006, max: 0.02, step: 0.002, minStep: 0.00005 },
  /**
   * The runner's path through measured joints: how far its middle and its rear end stand inside the foot (negative:
   * outside), and how far the rear bar's middle bows behind its ends (negative: in front). Each straight shape (0) lies
   * inside the bounds, so a straight runner is not on a bound.
   */
  { name: 'runnerMidInset', min: -0.1, max: 0.15, step: 0.01, minStep: 0.0002 },
  { name: 'runnerRearInset', min: -0.1, max: 0.15, step: 0.01, minStep: 0.0002 },
  { name: 'rearBow', min: -0.1, max: 0.2, step: 0.01, minStep: 0.0002 },
  /** The uprights' foot and top as distances behind the front (the measured joints). */
  { name: 'footSetback', min: 0, max: 0.5, step: 0.02, minStep: 0.0002 },
  { name: 'uprightTopSetback', min: 0, max: 0.5, step: 0.02, minStep: 0.0002 },
  /** The back's own width, its thickness (wider than S1's 0.08: an upholstered back is up to 12 cm), its lean. */
  { name: 'backWidth', min: 0.25, max: 1.0, step: 0.02, minStep: 0.0002 },
  { name: 'backThickness', min: 0.01, max: 0.12, step: 0.01, minStep: 0.0002 },
  /** Radians from upright, the top leaning back; 0–0.5 (0–29°) covers dining to lounge chairs. */
  { name: 'backTilt', min: 0, max: 0.5, step: 0.04, minStep: 0.0002 },
  /** The height of the back's lower rear edge. */
  { name: 'backBottom', min: 0.1, max: 1.0, step: 0.02, minStep: 0.0002 },
  /** How far the back's top rear edge stands in front of the chair's rear (the runners' rear ends). */
  { name: 'backRearGap', min: 0, max: 0.3, step: 0.01, minStep: 0.0002 },
  /** Arm rests: the height of the arm's centre line, its front end behind the front, its length, its inset. */
  { name: 'armHeight', min: 0.3, max: 1.1, step: 0.02, minStep: 0.0002 },
  { name: 'armFrontSetback', min: 0, max: 0.5, step: 0.02, minStep: 0.0002 },
  { name: 'armLength', min: 0.1, max: 0.8, step: 0.02, minStep: 0.0002 },
  { name: 'armInset', min: 0, max: 0.2, step: 0.01, minStep: 0.0002 },
  /** A tube or a padded arm: up to 6 cm across. */
  { name: 'armRadius', min: 0.006, max: 0.03, step: 0.002, minStep: 0.00005 },
];

/** Segments of a bent tube drawn as a sampled parabola (even, so its middle is a sample). */
const BEND_SEGMENTS = 6;
const bendSamples = (): number[] => Array.from({ length: BEND_SEGMENTS + 1 }, (_, i) => i / BEND_SEGMENTS);

/** The numbers `CANTILEVER_CHAIR_V2.parts` uses, after the constraints between parameters; `held` names those it moved. */
function cantileverV2Layout(p: FitParams, options?: FitTemplateOptions) {
  const get = (n: string) => read(CANTILEVER_V2_PARAMS, p, n);
  const held: string[] = [];
  const hold = (name: string, value: number, lo: number, hi: number): number => {
    const used = clamp(value, lo, Math.max(lo, hi));
    if (Math.abs(used - value) > CLAMP_EPS) held.push(name);
    return used;
  };
  const w = get('width');
  const d = get('depth');
  const h = get('height');
  const r = get('tubeRadius');
  // The runner: its foot, middle and rear end; the outermost of the three is the frame's side (x = w/2 − r).
  // A bent tube is smooth: the runner's side offset is the parabola through its rear end, middle and foot, sampled at
  // BEND_SEGMENTS + 1 points from the rear (t = 0) to the foot (t = 1).
  const midInset = get('runnerMidInset');
  const rearInset = get('runnerRearInset');
  const offsets = bendSamples().map((t) => -rearInset * 2 * (t - 0.5) * (t - 1) + midInset * 4 * t * (t - 1));
  const xs = w / 2 - r - Math.max(...offsets);
  const runnerX = offsets.map((o) => xs + o);
  const xRear = runnerX[0] as number;
  // The rear bar: a parabola across x whose middle bows `rearBow` behind its ends; its rearmost sample (the middle, or
  // the ends for a negative bow) is the chair's rear (z = −d/2 + r).
  const bow = get('rearBow');
  const zRearEnd = -d / 2 + r + Math.max(0, bow);
  const rearBarZ = bendSamples().map((t) => zRearEnd - bow * (1 - (2 * t - 1) ** 2));
  const ts = get('seatThickness');
  const hs = hold('seatHeight', get('seatHeight'), 2 * r + ts + 0.01, h - 0.05);
  const seatWidth = hold('seatWidth', get('seatWidth'), 0, w);
  const seatDepth = hold('seatDepth', get('seatDepth'), 0, d);
  const zFoot = d / 2 - hold('footSetback', get('footSetback'), 0, d / 2 - zRearEnd - 0.01);
  const runnerZ = bendSamples().map((t) => zRearEnd + t * (zFoot - zRearEnd));
  const zTop = d / 2 - hold('uprightTopSetback', get('uprightTopSetback'), 0, d - 2 * r);
  const backWidth = hold('backWidth', get('backWidth'), 0, w);
  const tilt = get('backTilt');
  const tb = get('backThickness');
  const backBottom = hold('backBottom', get('backBottom'), 0, h - tb * Math.sin(tilt) - 0.05);
  const backLength = (h - backBottom - tb * Math.sin(tilt)) / Math.cos(tilt);
  // The back's front lower edge stays inside the front.
  const gap = hold('backRearGap', get('backRearGap'), 0, d - backLength * Math.sin(tilt) - tb * Math.cos(tilt));
  // The rear-bottom edge sits forward of the top-rear edge by the lean.
  const zBackRearBottom = -d / 2 + gap + backLength * Math.sin(tilt);
  const arms = options?.arms ?? true;
  const ar = get('armRadius');
  const xa = w / 2 - ar - hold('armInset', get('armInset'), 0, w / 2 - ar);
  const ya = hold('armHeight', get('armHeight'), hs + ar, h - ar);
  const zArmFront = d / 2 - ar - hold('armFrontSetback', get('armFrontSetback'), 0, d - 2 * ar);
  const zArmBack = zArmFront - hold('armLength', get('armLength'), 0, zArmFront - (-d / 2 + ar));
  return { w, d, h, r, xs, runnerX, runnerZ, xRear, rearBarZ, ts, hs, seatWidth, seatDepth, zFoot, zTop, backWidth, tilt, tb, backBottom, backLength, zBackRearBottom,
    arms, ar, xa, ya, zArmFront, zArmBack, held: arms ? held : held.filter((n) => !n.startsWith('arm')) };
}

/**
 * A rich cantilever chair (OC-12 S5c, from the recorded 2026-11-16 chair): two runners on the floor, each a path from
 * its rear end through its middle to its foot, joined by a cross bar (across their rear ends by default, bowed at its
 * middle); two uprights rising from the runners at a measured foot to a measured top under
 * the seat; a seat with its own width and depth, its front the chair's front; a back with its own width, thickness and
 * lean, from a measured lower edge to the full height; optional arm rests, each a tube rising from the seat at the
 * arm's rear end, running forward at the arm's height and dropping back to the seat at its front end.
 *
 * Its union bounds are the overall size: the runners' outer sides and rear ends set the width and the rear, the seat's
 * front the front, the back's top the height. Arms with `arms: false` are not parts and their numbers have no pull.
 */
export const CANTILEVER_CHAIR_V2: FitTemplate = {
  id: 'cantilever_chair_v2',
  params: CANTILEVER_V2_PARAMS,
  radii: { tubeRadius: ['runner', 'bend', 'upright'], armRadius: ['arm'] },
  maxEvaluations: 12_000,
  initial: (d) => {
    const seatHeight = SEAT_SHARE * d.height;
    return initialFrom(CANTILEVER_V2_PARAMS, {
      width: d.width,
      depth: d.depth,
      height: d.height,
      seatHeight,
      seatThickness: 0.05,
      seatWidth: 0.85 * d.width,
      seatDepth: 0.85 * d.depth,
      tubeRadius: 0.0125,
      runnerMidInset: 0,
      runnerRearInset: 0,
      rearBow: 0,
      footSetback: 0.15 * d.depth,
      uprightTopSetback: 0.15 * d.depth,
      backWidth: 0.85 * d.width,
      backThickness: 0.04,
      backTilt: 0.17,
      backBottom: seatHeight - 0.05,
      backRearGap: 0.02,
      armHeight: seatHeight + 0.2,
      armFrontSetback: 0.1 * d.depth,
      armLength: 0.5 * d.depth,
      armInset: 0.02,
      armRadius: 0.015,
    });
  },
  clamped: (p, options) => cantileverV2Layout(p, options).held,
  parts: (p, options) => {
    const L = cantileverV2Layout(p, options);
    const { r, xs, hs, ts } = L;
    const seatFront = L.d / 2;
    const rearBar = (options?.crossBar ?? 'rear') === 'rear';
    const runner = (sx: number): [number, number, number][] => L.runnerX.map((x, i) => [sx * x, r, L.runnerZ[i] as number]);
    const rearBarPath = bendSamples().map((t, i): [number, number, number] => [(2 * t - 1) * L.xRear, r, L.rearBarZ[i] as number]);
    const parts: FitPart[] = [
      { id: 'runner_left', role: 'runner', geometry: tube(r, ...runner(-1)), sides: ['left', 'bottom'] },
      { id: 'runner_right', role: 'runner', geometry: tube(r, ...runner(1)), sides: ['right', 'bottom'] },
      rearBar
        ? { id: 'rear_bar', role: 'bend', geometry: tube(r, ...rearBarPath), sides: ['back', 'bottom'] }
        : { id: 'front_bend', role: 'bend', geometry: tube(r, [-xs, r, L.zFoot], [xs, r, L.zFoot]), sides: ['front', 'bottom'] },
      { id: 'upright_left', role: 'upright', geometry: tube(r, [-xs, r, L.zFoot], [-xs, hs - ts, L.zTop]), sides: ['front', 'left'] },
      { id: 'upright_right', role: 'upright', geometry: tube(r, [xs, r, L.zFoot], [xs, hs - ts, L.zTop]), sides: ['front', 'right'] },
      { id: 'seat', role: 'seat', geometry: box(-L.seatWidth / 2, hs - ts, seatFront - L.seatDepth, L.seatWidth / 2, hs, seatFront), sides: ['top', 'front', 'left', 'right'] },
      {
        id: 'back',
        role: 'back',
        geometry: { kind: 'slab', slab: tiltedSlab(fitVec3(0, L.backBottom, L.zBackRearBottom), L.backWidth, L.backLength, L.tb, L.tilt) },
        sides: ['back', 'top', 'left', 'right'],
      },
    ];
    if (L.arms) {
      for (const [id, sx, side] of [['arm_left', -1, 'left'], ['arm_right', 1, 'right']] as const) {
        parts.push({
          id,
          role: 'arm',
          geometry: tube(L.ar, [sx * L.xa, hs, L.zArmBack], [sx * L.xa, L.ya, L.zArmBack], [sx * L.xa, L.ya, L.zArmFront], [sx * L.xa, hs, L.zArmFront]),
          sides: [side, 'top'],
        });
      }
    }
    return parts;
  },
};

const FOUR_LEG_PARAMS: readonly FitParamSpec[] = [
  ...sizeParams([0.3, 1.0], [0.3, 1.0], [0.5, 1.3]),
  { name: 'seatHeight', min: 0.25, max: 0.7, step: 0.02, minStep: 0.0002 },
  // §22.10: up to 4 cm (8 cm across). Chair legs run from 1.2–2 cm metal tube to 3.5–5 cm square or turned wood, and a
  // turned leg's foot or a square leg's best round fit reaches 5–6 cm across; a farmhouse leg 7 cm. 0.03 (6 cm) was below
  // that. Thicker than 8 cm is a pedestal or a block base, another template.
  { name: 'legRadius', min: 0.006, max: 0.04, step: 0.002, minStep: 0.00005 },
  { name: 'seatThickness', min: 0.01, max: 0.1, step: 0.01, minStep: 0.0002 },
  { name: 'backThickness', min: 0.01, max: 0.08, step: 0.01, minStep: 0.0002 },
  // §22.10: how far the backrest's top is set back from where it meets the seat (m). A dining chair's back is raked
  // about 5–15° over a 40–55 cm backrest, 3–14 cm; 0.15 covers it (a deeper recline is a lounge chair or an armchair).
  // The minimum is below 0 so that an upright back (0) is inside the range, not on its bound (a saturated bound means a
  // template mismatch, §12.4): a small forward lean is modelled as such, so the fit's objective has its optimum at 0.
  { name: 'backLean', min: -0.02, max: 0.15, step: 0.02, minStep: 0.0002 },
];

/** Under this lean (m, either way) the back is an upright box (the turned slab of a zero tilt is the same solid). */
const NO_LEAN = 1e-4;

/**
 * The four-leg chair's back: the tilt that sets the top `lean` behind the bottom (negative: in front) with its highest
 * point `rise` above the bottom: up·length plus, leaning back, normal·thickness (its front top corner), by fixed-point
 * steps (the thickness term is small, so they converge at once).
 */
function leanTilt(lean: number, rise: number, thickness: number): number {
  let tilt = Math.atan2(lean, rise);
  for (let i = 0; i < 6; i++) tilt = Math.atan2(lean, rise - thickness * Math.max(0, Math.sin(tilt)));
  return tilt;
}

/**
 * A four-leg chair: four round legs at the seat's corners, a seat slab, a back slab at the rear to the full height. The
 * back may lean (§22.10 `backLean`): its rear top edge is at the rear of the depth, its foot `backLean` forward of it,
 * and the seat and the back legs start in front of that foot.
 */
export const FOUR_LEG_CHAIR: FitTemplate = {
  id: 'four_leg_chair',
  params: FOUR_LEG_PARAMS,
  radii: { legRadius: ['leg'] },
  clamped: (p) => {
    const get = (n: string) => read(FOUR_LEG_PARAMS, p, n);
    const out: string[] = [];
    const r = Math.min(get('legRadius'), get('width') / 4, get('depth') / 4);
    if (r < get('legRadius') - CLAMP_EPS) out.push('legRadius');
    if (heldBy(get('seatHeight'), 2 * r + get('seatThickness') + 0.01, get('height') - 0.05)) out.push('seatHeight');
    if (heldBy(get('backThickness'), 0, get('depth') / 2)) out.push('backThickness');
    // The lean leaves the seat at least half the depth (a constraint, so a value it holds is reported as on a bound).
    const tb = Math.min(get('backThickness'), get('depth') / 2);
    if (heldBy(get('backLean'), -Infinity, Math.max(0, get('depth') / 2 - tb))) out.push('backLean');
    return out;
  },
  initial: (d) =>
    initialFrom(FOUR_LEG_PARAMS, {
      width: d.width,
      depth: d.depth,
      height: d.height,
      seatHeight: SEAT_SHARE * d.height,
      legRadius: 0.018,
      seatThickness: 0.03,
      backThickness: 0.025,
      backLean: 0.03,
    }),
  parts: (p) => {
    const get = (n: string) => read(FOUR_LEG_PARAMS, p, n);
    const w = get('width');
    const d = get('depth');
    const h = get('height');
    const r = Math.min(get('legRadius'), w / 4, d / 4);
    const ts = get('seatThickness');
    const tb = Math.min(get('backThickness'), d / 2);
    const hs = clamp(get('seatHeight'), 2 * r + ts + 0.01, h - 0.05);
    const lean = Math.min(get('backLean'), Math.max(0, d / 2 - tb));
    // The back's foot: `lean` in front of the rear top edge leaning back; at the rear leaning forward.
    const zFoot = -d / 2 + Math.max(0, lean);
    const xl = w / 2 - r;
    const zFront = d / 2 - r, zRear = zFoot + r;
    const leg = (id: string, sx: number, z: number, sides: FitSide[]): FitPart => ({
      id,
      role: 'leg',
      geometry: tube(r, [sx * xl, r, z], [sx * xl, hs - ts, z]),
      sides,
    });
    const rise = h - (hs - ts);
    const back: FitGeometry = Math.abs(lean) < NO_LEAN
      ? box(-w / 2, hs - ts, -d / 2, w / 2, h, -d / 2 + tb)
      : (() => {
          const tilt = leanTilt(lean, rise, tb);
          return { kind: 'slab', slab: tiltedSlab(fitVec3(0, hs - ts, zFoot), w, lean / Math.sin(tilt), tb, tilt) };
        })();
    return [
      leg('leg_front_left', -1, zFront, ['front', 'left', 'bottom']),
      leg('leg_front_right', 1, zFront, ['front', 'right', 'bottom']),
      leg('leg_back_left', -1, zRear, ['back', 'left', 'bottom']),
      leg('leg_back_right', 1, zRear, ['back', 'right', 'bottom']),
      { id: 'seat', role: 'seat', geometry: box(-w / 2, hs - ts, zFoot + tb, w / 2, hs, d / 2), sides: ['top', 'front', 'left', 'right'] },
      { id: 'back', role: 'back', geometry: back, sides: ['back', 'top', 'left', 'right'] },
    ];
  },
};

const CABINET_PARAMS: readonly FitParamSpec[] = [
  ...sizeParams([0.2, 3.0], [0.2, 1.2], [0.2, 2.6]),
  { name: 'plinthHeight', min: 0, max: 0.2, step: 0.01, minStep: 0.0002 },
];
/** Below this the plinth is no part at all. */
const NO_PLINTH = 0.002;
/** The plinth is set in this much at the sides and back, and this much more at the front (a toe recess). */
const PLINTH_INSET = 0.01;
const PLINTH_FRONT_INSET = 0.04;
const DOOR_THICKNESS = 0.018;
const DOOR_GAP = 0.003;

/** A box cabinet: a box body on an optional recessed plinth, with an optional row of equal doors across its front. */
export const BOX_CABINET: FitTemplate = {
  id: 'box_cabinet',
  params: CABINET_PARAMS,
  clamped: (p) => (heldBy(read(CABINET_PARAMS, p, 'plinthHeight'), 0, read(CABINET_PARAMS, p, 'height') / 2) ? ['plinthHeight'] : []),
  initial: (d) => initialFrom(CABINET_PARAMS, { width: d.width, depth: d.depth, height: d.height, plinthHeight: 0.06 }),
  parts: (p, options) => {
    const get = (n: string) => read(CABINET_PARAMS, p, n);
    const w = get('width');
    const d = get('depth');
    const h = get('height');
    const ph = Math.min(get('plinthHeight'), h / 2);
    const plinth = ph >= NO_PLINTH;
    const bodyBottom = plinth ? ph : 0;
    const doors = Math.max(0, Math.floor(options?.doors ?? 0));
    const bodyFront = doors > 0 ? d / 2 - DOOR_THICKNESS : d / 2;
    const parts: FitPart[] = [
      { id: 'body', role: 'body', geometry: box(-w / 2, bodyBottom, -d / 2, w / 2, h, bodyFront), sides: ['front', 'back', 'left', 'right', 'top', 'bottom'] },
    ];
    if (plinth) {
      parts.push({
        id: 'plinth',
        role: 'plinth',
        geometry: box(-w / 2 + PLINTH_INSET, 0, -d / 2 + PLINTH_INSET, w / 2 - PLINTH_INSET, ph, d / 2 - PLINTH_FRONT_INSET),
        sides: ['front', 'back', 'left', 'right', 'bottom'],
      });
    }
    const doorWidth = (w - (doors + 1) * DOOR_GAP) / Math.max(doors, 1);
    for (let i = 0; i < doors; i++) {
      const x0 = -w / 2 + DOOR_GAP + i * (doorWidth + DOOR_GAP);
      parts.push({
        id: `door_${i + 1}`,
        role: 'door',
        geometry: box(x0, bodyBottom + DOOR_GAP, bodyFront, x0 + doorWidth, h - DOOR_GAP, d / 2),
        sides: ['front'],
      });
    }
    return parts;
  },
};

/**
 * OC-12 §20.4: the armchair's numbers. Bounds follow typical bergères and club chairs; the three the design names are
 * the seat height (the cushion's top, 0.38–0.50 m), the arm height (the arm's top, 0.55–0.75 m) and the leg height
 * (0.05–0.25 m). The overall height is the back's top (§20.4's "back height").
 *
 * Each horizontal surface has a number of its own, so the coordinate search moves one surface per step: the legs' top (the
 * base's underside) `legHeight`, the base's top (the cushion's underside, where the arms and the back start) `baseTop`, the
 * cushion's top `seatHeight`. §20.4's seat (base) and cushion thicknesses are their differences (`armchairThicknesses`):
 * fitted through them, not as numbers of their own. With the cushion's thickness as a number instead, a step of the seat
 * height moved the cushion's underside too, and a start 5 cm off stopped in a false minimum (seat 9 cm high, RMS 26 mm).
 */
const ARMCHAIR_PARAMS: readonly FitParamSpec[] = [
  ...sizeParams([0.45, 1.3], [0.45, 1.2], [0.6, 1.3]),
  { name: 'legHeight', min: 0.05, max: 0.25, step: 0.02, minStep: 0.0002 },
  /** Round legs, 16–70 mm across (a turned wooden foot to a thick block). */
  { name: 'legRadius', min: 0.008, max: 0.035, step: 0.002, minStep: 0.00005 },
  { name: 'seatHeight', min: 0.38, max: 0.5, step: 0.02, minStep: 0.0002 },
  /** The base's top: legs (0.05–0.25) plus a base of at least 3 cm, below a cushion of at least 4 cm. */
  { name: 'baseTop', min: 0.1, max: 0.46, step: 0.02, minStep: 0.0002 },
  /** An upholstered back: 5–30 cm deep. */
  { name: 'backThickness', min: 0.05, max: 0.3, step: 0.01, minStep: 0.0002 },
  /**
   * Radians from upright, the top leaning back; −0.1–0.45 (−6° to 26°). Slightly negative (leaning forward) is allowed so an
   * upright back (0) is not on a bound (§13.2's rule for straight shapes): club chairs stand nearly upright.
   */
  { name: 'backTilt', min: -0.1, max: 0.45, step: 0.04, minStep: 0.0002 },
  { name: 'armHeight', min: 0.55, max: 0.75, step: 0.02, minStep: 0.0002 },
  /** Each arm's width across x and its length back from the front. */
  { name: 'armWidth', min: 0.04, max: 0.3, step: 0.01, minStep: 0.0002 },
  { name: 'armDepth', min: 0.2, max: 1.2, step: 0.02, minStep: 0.0002 },
];
/** The legs stand this far in from the seat base's sides, front and rear (fixed, not fitted). */
const ARMCHAIR_LEG_INSET = 0.03;
/**
 * The cushion's front stands this far behind the base's front (fixed). It is also what makes the base's top, and so the
 * cushion's thickness, visible: flush, the cushion's lower edge would be a hidden seam and its thickness unmeasured.
 */
const ARMCHAIR_CUSHION_SETBACK = 0.02;
/** The least seat base thickness, cushion thickness, cushion depth, cushion width and back length the layout keeps (m). */
const ARMCHAIR_MIN_BASE = 0.03;
const ARMCHAIR_MIN_CUSHION = 0.04;
const ARMCHAIR_MIN_CUSHION_DEPTH = 0.15;
const ARMCHAIR_MIN_CUSHION_WIDTH = 0.2;
const ARMCHAIR_MIN_BACK = 0.1;

/** The numbers `ARMCHAIR.parts` uses, after the constraints between parameters; `held` names those it moved. */
function armchairLayout(p: FitParams) {
  const get = (n: string) => read(ARMCHAIR_PARAMS, p, n);
  const held: string[] = [];
  const hold = (name: string, value: number, lo: number, hi: number): number => {
    const used = clamp(value, lo, Math.max(lo, hi));
    if (Math.abs(used - value) > CLAMP_EPS) held.push(name);
    return used;
  };
  const w = get('width');
  const d = get('depth');
  const h = get('height');
  const r = hold('legRadius', get('legRadius'), 0, Math.min(w, d) / 8);
  const legHeight = get('legHeight');
  const seatHeight = hold('seatHeight', get('seatHeight'), 0, h - 0.05);
  // The seat base's top: the cushion sits on it, the arms rise from it, the back stands on its rear.
  const yb = hold('baseTop', get('baseTop'), legHeight + ARMCHAIR_MIN_BASE, seatHeight - ARMCHAIR_MIN_CUSHION);
  const tilt = get('backTilt');
  const tb = get('backThickness');
  // The back's highest edge is its top front edge when it leans back, its top rear edge when it leans forward.
  const backLength = Math.max(ARMCHAIR_MIN_BACK, (h - yb - tb * Math.max(0, Math.sin(tilt))) / Math.cos(tilt));
  if (backLength === ARMCHAIR_MIN_BACK) held.push('backThickness');
  // Its rearmost edge is the chair's rear (z = −d/2): the top rear edge when it leans back (the lower rear edge then stands
  // forward of it by the lean), the lower rear edge when it leans forward.
  let zBackRear = -d / 2 + backLength * Math.max(0, Math.sin(tilt));
  if (zBackRear > d / 2 - 0.2) {
    zBackRear = d / 2 - 0.2;
    held.push('backTilt');
  }
  const zCushionFront = d / 2 - ARMCHAIR_CUSHION_SETBACK;
  let zCushionRear = zBackRear + tb * Math.cos(tilt);
  if (zCushionRear > zCushionFront - ARMCHAIR_MIN_CUSHION_DEPTH) {
    zCushionRear = zCushionFront - ARMCHAIR_MIN_CUSHION_DEPTH;
    held.push('backThickness');
  }
  const armWidth = hold('armWidth', get('armWidth'), 0, (w - ARMCHAIR_MIN_CUSHION_WIDTH) / 2);
  const armHeight = hold('armHeight', get('armHeight'), seatHeight + 0.03, h - 0.02);
  const armDepth = hold('armDepth', get('armDepth'), 0, d);
  return { w, d, h, r, legHeight, seatHeight, yb, tilt, tb, backLength, zBackRear, zCushionFront, zCushionRear, armWidth, armHeight, armDepth, held: [...new Set(held)] };
}

/** §20.4's seat base and cushion thicknesses of a set of armchair numbers (as `ARMCHAIR.parts` uses them). */
export function armchairThicknesses(p: FitParams): { base: number; cushion: number } {
  const L = armchairLayout(p);
  return { base: L.yb - L.legHeight, cushion: L.seatHeight - L.yb };
}

/**
 * OC-12 §20.4: an armchair (a bergère or club chair). Four short round legs under a seat base; a loose seat cushion on
 * the base between the arms, set back a little from the base's front; a full-width upholstered back standing on the
 * base's rear, leaning back (its top rear edge the chair's rear) or slightly forward (its lower rear edge the chair's
 * rear); two arms on the base at the sides, from the front
 * backwards, from the base's top to the arm height.
 *
 * Its union bounds are the overall size: the base and the arms' outer sides set the width, the base's front the front, the
 * back's rearmost edge the rear, the back's highest edge the height, the legs the floor.
 */
export const ARMCHAIR: FitTemplate = {
  id: 'armchair',
  params: ARMCHAIR_PARAMS,
  radii: { legRadius: ['leg'] },
  maxEvaluations: 6000,
  materialDefaults: { leg: 'wood_matte', seat: 'fabric', cushion: 'fabric', back: 'fabric', arm: 'fabric' },
  initial: (d) =>
    initialFrom(ARMCHAIR_PARAMS, {
      width: d.width,
      depth: d.depth,
      height: d.height,
      legHeight: 0.12,
      legRadius: 0.018,
      seatHeight: 0.44,
      baseTop: 0.34,
      backThickness: 0.14,
      backTilt: 0.15,
      armHeight: 0.64,
      armWidth: 0.12,
      armDepth: 0.85 * d.depth,
    }),
  clamped: (p) => armchairLayout(p).held,
  parts: (p) => {
    const L = armchairLayout(p);
    const { w, d, r } = L;
    const xl = w / 2 - ARMCHAIR_LEG_INSET - r;
    const zFront = d / 2 - ARMCHAIR_LEG_INSET - r;
    const zRear = L.zBackRear + ARMCHAIR_LEG_INSET + r;
    const leg = (id: string, sx: number, z: number, sides: FitSide[]): FitPart => ({
      id, role: 'leg', geometry: tube(r, [sx * xl, r, z], [sx * xl, L.legHeight, z]), sides,
    });
    const xi = w / 2 - L.armWidth;
    const zArmRear = d / 2 - L.armDepth;
    return [
      leg('leg_front_left', -1, zFront, ['front', 'left', 'bottom']),
      leg('leg_front_right', 1, zFront, ['front', 'right', 'bottom']),
      leg('leg_back_left', -1, zRear, ['back', 'left', 'bottom']),
      leg('leg_back_right', 1, zRear, ['back', 'right', 'bottom']),
      { id: 'seat', role: 'seat', geometry: box(-w / 2, L.legHeight, L.zBackRear, w / 2, L.yb, d / 2), sides: ['front', 'left', 'right', 'back', 'bottom'] },
      { id: 'cushion', role: 'cushion', geometry: box(-xi, L.yb, L.zCushionRear, xi, L.seatHeight, L.zCushionFront), sides: ['top', 'front'] },
      {
        id: 'back',
        role: 'back',
        geometry: { kind: 'slab', slab: tiltedSlab(fitVec3(0, L.yb, L.zBackRear), w, L.backLength, L.tb, L.tilt) },
        sides: ['back', 'top', 'left', 'right'],
      },
      { id: 'arm_left', role: 'arm', geometry: box(-w / 2, L.yb, zArmRear, -xi, L.armHeight, d / 2), sides: ['left', 'top', 'front'] },
      { id: 'arm_right', role: 'arm', geometry: box(xi, L.yb, zArmRear, w / 2, L.armHeight, d / 2), sides: ['right', 'top', 'front'] },
    ];
  },
};

export const FIT_TEMPLATES: Readonly<Record<FitTemplateId, FitTemplate>> = {
  cantilever_chair: CANTILEVER_CHAIR,
  cantilever_chair_v2: CANTILEVER_CHAIR_V2,
  four_leg_chair: FOUR_LEG_CHAIR,
  box_cabinet: BOX_CABINET,
  armchair: ARMCHAIR,
};
