/**
 * OC-12 S1 — the category templates. A template is a small set of numbers with bounds (overall width, depth, height,
 * seat height, tube radius, slab thickness, ...) and a function from those numbers to its parts. Every part is a
 * primitive the fitter measures exact distance to (an axis-aligned box or a round tube along a polyline).
 *
 * Coordinates: glTF metres, y up, the product on y = 0, centred in x and z, its front facing +z; "left" is −x (the
 * left as seen from the front, the blueprint's face order). Every template is built so its parts' union bounds are
 * exactly width × height × depth: tube ends are round caps, so tube paths are inset by the radius.
 */
import { fitVec3, type FitGeometry } from './primitives.js';

export const FIT_TEMPLATE_IDS = ['cantilever_chair', 'four_leg_chair', 'box_cabinet'] as const;
export type FitTemplateId = (typeof FIT_TEMPLATE_IDS)[number];

/** The six faces of a product: front +z, back −z, left −x, right +x, top +y, bottom −y. */
export const FIT_SIDES = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;
export type FitSide = (typeof FIT_SIDES)[number];

export const FIT_PART_ROLES = ['runner', 'bend', 'upright', 'seat', 'back', 'leg', 'body', 'plinth', 'door'] as const;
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

const FOUR_LEG_PARAMS: readonly FitParamSpec[] = [
  ...sizeParams([0.3, 1.0], [0.3, 1.0], [0.5, 1.3]),
  { name: 'seatHeight', min: 0.25, max: 0.7, step: 0.02, minStep: 0.0002 },
  { name: 'legRadius', min: 0.006, max: 0.03, step: 0.002, minStep: 0.00005 },
  { name: 'seatThickness', min: 0.01, max: 0.1, step: 0.01, minStep: 0.0002 },
  { name: 'backThickness', min: 0.01, max: 0.08, step: 0.01, minStep: 0.0002 },
];

/** A four-leg chair: four round legs at the seat's corners, a seat slab, a back slab at the rear to the full height. */
export const FOUR_LEG_CHAIR: FitTemplate = {
  id: 'four_leg_chair',
  params: FOUR_LEG_PARAMS,
  clamped: (p) => {
    const get = (n: string) => read(FOUR_LEG_PARAMS, p, n);
    const out: string[] = [];
    const r = Math.min(get('legRadius'), get('width') / 4, get('depth') / 4);
    if (r < get('legRadius') - CLAMP_EPS) out.push('legRadius');
    if (heldBy(get('seatHeight'), 2 * r + get('seatThickness') + 0.01, get('height') - 0.05)) out.push('seatHeight');
    if (heldBy(get('backThickness'), 0, get('depth') / 2)) out.push('backThickness');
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
    const xl = w / 2 - r;
    const zl = d / 2 - r;
    const leg = (id: string, sx: number, sz: number, sides: FitSide[]): FitPart => ({
      id,
      role: 'leg',
      geometry: tube(r, [sx * xl, r, sz * zl], [sx * xl, hs - ts, sz * zl]),
      sides,
    });
    return [
      leg('leg_front_left', -1, 1, ['front', 'left', 'bottom']),
      leg('leg_front_right', 1, 1, ['front', 'right', 'bottom']),
      leg('leg_back_left', -1, -1, ['back', 'left', 'bottom']),
      leg('leg_back_right', 1, -1, ['back', 'right', 'bottom']),
      { id: 'seat', role: 'seat', geometry: box(-w / 2, hs - ts, -d / 2 + tb, w / 2, hs, d / 2), sides: ['top', 'front', 'left', 'right'] },
      { id: 'back', role: 'back', geometry: box(-w / 2, hs - ts, -d / 2, w / 2, h, -d / 2 + tb), sides: ['back', 'top', 'left', 'right'] },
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

export const FIT_TEMPLATES: Readonly<Record<FitTemplateId, FitTemplate>> = {
  cantilever_chair: CANTILEVER_CHAIR,
  four_leg_chair: FOUR_LEG_CHAIR,
  box_cabinet: BOX_CABINET,
};
