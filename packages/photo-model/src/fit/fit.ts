/**
 * OC-12 S1 — the fitter: a category template's numbers fitted to a declared size and a metric point cloud.
 *
 * Cost of a set of numbers (lower is better):
 *
 *   E = (1/N) Σ_points fitHuber(distance to the nearest part surface)  +  Σ_axis λ_axis · ((model_axis − declared_axis) / declared_axis)²
 *
 * - `fitHuber(d)` is ½d² for d ≤ δ and δ(d − ½δ) beyond, δ = 1 cm, so a stray point pulls no harder than a 1 cm one.
 * - λ = fitHuber(1 cm) / (1 %)² = 0.5: a model 1 % off the declared size on one axis costs as much as every point lying
 *   1 cm off its surface.
 * - The search is a deterministic coordinate search: each number in turn is stepped up, then down, inside its bounds;
 *   a step that lowers E is kept, a number whose two steps both fail has its step halved, and the search ends when
 *   every step is below its floor or the evaluation budget is spent. No randomness.
 *
 * Following the points instead of the declared size (rule, per axis width/height/depth):
 *   1. The points' own extent on the axis differs from the declared size by more than 3 %, and
 *   2. a second fit, with λ on those axes lowered to λ · 1e-4 and started from the points' extent, puts at least 2 % of
 *      the points on each of the axis's two opposite faces (see `faceCoverage`), and
 *   3. that second fit explains the points clearly better: its point term is at most half the declared-size fit's.
 *   Then the axis keeps the lowered λ. λ/100 is not enough: at a 20 % miss the size term's pull (≈ 2λ·0.2/declared)
 *   still beats the pull of the ~30 % of points on the moved faces (whose Huber slope is capped at δ), and the fit stops
 *   several centimetres short of the points; at λ · 1e-4 the leftover offset is well under a millimetre.
 *   Condition 3 is what tells a wrong declared size from a partial view: a 90° arc that sees only the front face of a
 *   chair's back slab also has a smaller extent than declared, but there the declared size fits the points as well.
 *
 * `declaredDisagrees` is set when an axis follows the points, or when the points reach further than the declared size
 * on an axis by more than 3 % (seen from one side only, a bigger extent is still a contradiction; a smaller one is not).
 */
import { MATERIAL_LOOKS } from '@keyif/scene-engine/blueprint';
import { materialFor, type FitMaterial } from './materials.js';
import { checkSilhouetteView, measureTubeRadius, type SilhouetteRadius, type SilhouetteView } from './silhouette.js';
import { geometryBounds, outwardNormal, signedDistance, unionBounds, type FitBox, type FitGeometry, type FitVec3 } from './primitives.js';
import {
  FIT_SIDES,
  FIT_SIZE_PARAMS,
  FIT_TEMPLATES,
  type FitParams,
  type FitPart,
  type FitPartRole,
  type FitSide,
  type FitSize,
  type FitTemplate,
  type FitTemplateId,
  type FitTemplateOptions,
} from './templates.js';

/** The Huber threshold (m). */
export const FIT_HUBER_DELTA = 0.01;
/** The size weight: fitHuber(1 cm) / (1 %)² — a 1 % size miss on one axis costs as much as a 1 cm residual on every point. */
export const FIT_SIZE_WEIGHT = (0.5 * FIT_HUBER_DELTA * FIT_HUBER_DELTA) / (0.01 * 0.01);
/** The factor λ is lowered by on an axis that follows the points (see the rule above). */
export const FIT_FOLLOW_POINTS_FACTOR = 1e-4;
/** The share of disagreement between the points' extent (or the model) and the declared size that counts. */
export const FIT_DISAGREE_SHARE = 0.03;
/** A face is unseen when fewer than this share of the points lie on it. */
export const FIT_UNSEEN_SHARE = 0.02;
/** A point lies on a face when it is within this of a part's surface whose outward direction there faces that way. */
export const FIT_FACE_DISTANCE = 0.02;
export const FIT_DEFAULT_MAX_EVALUATIONS = 4000;
/** More points than this are thinned (every k-th point, in order) for the search; RMS and coverage use all. */
export const FIT_DEFAULT_MAX_SEARCH_POINTS = 3000;
/** A parameter this share of its bound range (max − min) from its min or max is on its bound (OC-12 §12.4). */
export const FIT_BOUND_SHARE = 0.005;

/**
 * The parameters of `template` that lie on their bounds, or that a constraint between parameters holds inside `parts`
 * (`FitTemplate.clamped`), in the template's order (see `FitReport.boundSaturated`).
 */
export function boundSaturated(template: FitTemplate, params: FitParams, options?: FitTemplateOptions): string[] {
  const held = new Set(template.clamped(params, options));
  return template.params
    .filter((s) => {
      const v = params[s.name];
      if (v === undefined || !Number.isFinite(v)) return false;
      const margin = FIT_BOUND_SHARE * (s.max - s.min);
      return v - s.min <= margin || s.max - v <= margin || held.has(s.name);
    })
    .map((s) => s.name);
}

/** The median of a list of numbers (the mean of the two middle ones for an even count); null when empty. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? (sorted[mid] as number) : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

export type FitAxis = keyof FitSize;
const AXES: readonly FitAxis[] = ['width', 'height', 'depth'];
const AXIS_COORD: Readonly<Record<FitAxis, 'x' | 'y' | 'z'>> = { width: 'x', height: 'y', depth: 'z' };
const AXIS_SIDES: Readonly<Record<FitAxis, readonly [FitSide, FitSide]>> = {
  width: ['left', 'right'],
  height: ['bottom', 'top'],
  depth: ['back', 'front'],
};

export interface FitOptions {
  /** The evaluation budget over every pass (default: the template's own, else 4000). */
  maxEvaluations?: number;
  maxSearchPoints?: number;
  /** Material hints by part id or by part role (an id wins). */
  materialHints?: Readonly<Record<string, string>>;
  template?: FitTemplateOptions;
}

export interface FitInput {
  declared: FitSize;
  points?: readonly FitVec3[];
  /**
   * S5c: product masks with poses in the fit's frame. When present, each tube radius the template has (`radii`) is
   * measured on them along the fitted tubes, replaces the point-fitted value, and the rest is fitted again with it fixed.
   */
  silhouettes?: readonly SilhouetteView[];
  opts?: FitOptions;
}

export interface FitRadiusReport {
  param: string;
  value: number;
  /** 'silhouette': measured on the masks; 'points': fitted to the points; 'declared': the template's start (no data). */
  source: 'silhouette' | 'points' | 'declared';
  /** The mask measurement, when there was one (also when it was outside the bounds and clamped into them). */
  silhouette: SilhouetteRadius | null;
}

export interface FitAxisReport {
  declared: number;
  fitted: number;
  /** fitted − declared (m). */
  difference: number;
  /** (fitted − declared) / declared. */
  relative: number;
  /** The points' own extent on this axis (m), when there are points. */
  points: number | null;
  /** (points − declared) / declared, when there are points. */
  pointsRelative: number | null;
  /** True when this axis followed the points rather than the declared size. */
  followsPoints: boolean;
  /** Where this axis's size comes from: the points (both ends seen) or the declared size (an end unseen, or no points). */
  source: 'points' | 'declared';
  /** The ends of this axis no point was seen on (the height's lower end is the floor and is never listed). */
  unseenEnds: FitSide[];
  /** The λ this axis was fitted with. */
  weight: number;
}

export interface FitReportPart {
  id: string;
  role: FitPartRole;
  kind: FitGeometry['kind'];
  geometry: FitGeometry;
  sides: readonly FitSide[];
  /** The part's faces that are in `unseen`: what the template filled in and the label covers. */
  unseenSides: FitSide[];
  material: FitMaterial;
}

export interface FitReport {
  template: FitTemplateId;
  params: Record<string, number>;
  size: Record<FitAxis, FitAxisReport>;
  bounds: FitBox;
  pointCount: number;
  /** Root mean square of the point distances to the nearest part surface (m); null without points. */
  residualRms: number | null;
  /** The median of the same distances (m); null without points. */
  residualMedian: number | null;
  /** The mean of the same (absolute) distances (m); null without points. */
  residualMean: number | null;
  /**
   * The parameters whose fitted value lies within 0.5 % of their bound range (max − min) of their min or max, in the
   * template's order. OC-12 §12.4: a non-empty list means "the template does not match"; such a fit is never shown to a
   * vendor. Without points the parameters are the template's starting values and are still checked.
   */
  boundSaturated: string[];
  declaredDisagrees: boolean;
  /** Share of the points on each face (see `faceCoverage`). */
  coverage: Record<FitSide, number>;
  /** Faces with fewer than 2 % of the points on them; with no points, all six. */
  unseen: FitSide[];
  parts: FitReportPart[];
  evaluations: number;
  maxEvaluations: number;
  /** True when a search pass stopped because the budget ran out rather than because every step got small enough. */
  budgetExhausted: boolean;
  /** Each tube radius of the template and where it came from (S5c). */
  radii: FitRadiusReport[];
}

export function fitHuber(d: number, delta = FIT_HUBER_DELTA): number {
  const a = Math.abs(d);
  return a <= delta ? 0.5 * a * a : delta * (a - 0.5 * delta);
}

/** The index of the nearest part's surface and the distance to it. */
function nearest(parts: readonly FitPart[], p: FitVec3): { index: number; distance: number } {
  let index = -1;
  let distance = Infinity;
  for (let i = 0; i < parts.length; i++) {
    const d = Math.abs(signedDistance((parts[i] as FitPart).geometry, p));
    if (d < distance) {
      distance = d;
      index = i;
    }
  }
  return { index, distance };
}

export function partsBounds(parts: readonly FitPart[]): FitBox {
  return unionBounds(parts.map((p) => geometryBounds(p.geometry)));
}

const extentOf = (b: FitBox, axis: FitAxis): number => b.max[AXIS_COORD[axis]] - b.min[AXIS_COORD[axis]];

/** The face a unit direction mostly points to (its largest component; ties go x, then y, then z). */
export function dominantSide(n: FitVec3): FitSide {
  const ax = Math.abs(n.x);
  const ay = Math.abs(n.y);
  const az = Math.abs(n.z);
  if (ax >= ay && ax >= az) return n.x < 0 ? 'left' : 'right';
  if (ay >= az) return n.y < 0 ? 'bottom' : 'top';
  return n.z < 0 ? 'back' : 'front';
}

/**
 * The share of the points on each face of the model. A point is on face F when it lies within 2 cm of its nearest
 * part's surface and that part's outward direction at the nearest surface point mostly points to F (`dominantSide`):
 * a box's face normal, or a tube's direction from its centre line to the point. So a chair's back face is the rear of
 * its back slab, the rear halves of its tubes and so on, not everything within 2 cm of the rear bounding plane (the
 * front of a thin back slab is there too, and is seen from the front).
 */
export function faceCoverage(parts: readonly FitPart[], points: readonly FitVec3[]): Record<FitSide, number> {
  const counts: Record<FitSide, number> = { front: 0, back: 0, left: 0, right: 0, top: 0, bottom: 0 };
  for (const p of points) {
    const { index, distance } = nearest(parts, p);
    if (index < 0 || distance > FIT_FACE_DISTANCE) continue;
    counts[dominantSide(outwardNormal((parts[index] as FitPart).geometry, p))] += 1;
  }
  const n = points.length;
  const out = { ...counts };
  for (const s of FIT_SIDES) out[s] = n === 0 ? 0 : counts[s] / n;
  return out;
}

function pointsBounds(points: readonly FitVec3[]): FitBox {
  return unionBounds(points.map((p) => ({ min: p, max: p })));
}

function thin(points: readonly FitVec3[], max: number): readonly FitVec3[] {
  if (points.length <= max) return points;
  const stride = points.length / max;
  const out: FitVec3[] = [];
  for (let i = 0; i < max; i++) out.push(points[Math.floor(i * stride)] as FitVec3);
  return out;
}

interface SearchResult {
  values: number[];
  cost: number;
  dataCost: number;
  evaluations: number;
  /** The budget ran out before every step got below its floor. */
  exhausted: boolean;
}

function toParams(template: FitTemplate, values: readonly number[]): Record<string, number> {
  const out: Record<string, number> = {};
  template.params.forEach((s, i) => (out[s.name] = values[i] as number));
  return out;
}

function costParts(
  parts: readonly FitPart[],
  points: readonly FitVec3[],
  declared: FitSize,
  weights: Readonly<Record<FitAxis, number>>,
): { cost: number; data: number } {
  let data = 0;
  for (const p of points) data += fitHuber(nearest(parts, p).distance);
  data = points.length ? data / points.length : 0;
  const b = partsBounds(parts);
  let size = 0;
  for (const axis of AXES) size += weights[axis] * ((extentOf(b, axis) - declared[axis]) / declared[axis]) ** 2;
  return { cost: data + size, data };
}

function search(
  template: FitTemplate,
  start: FitParams,
  points: readonly FitVec3[],
  declared: FitSize,
  weights: Readonly<Record<FitAxis, number>>,
  options: FitTemplateOptions | undefined,
  budget: number,
  frozen: ReadonlySet<string> = new Set(),
): SearchResult {
  const specs = template.params;
  const clampTo = (i: number, v: number) => Math.max((specs[i] as (typeof specs)[number]).min, Math.min((specs[i] as (typeof specs)[number]).max, v));
  const values = specs.map((s, i) => clampTo(i, start[s.name] ?? (s.min + s.max) / 2));
  // A frozen number keeps its start (S5c: a radius measured from photo boundaries).
  const steps = specs.map((s) => (frozen.has(s.name) ? 0 : s.step));
  const evaluate = (v: readonly number[]) => costParts(template.parts(toParams(template, v), options), points, declared, weights);
  let best = evaluate(values);
  let evaluations = 1;
  // Without points the size term alone decides, and the start is already its minimum for the overall size; the other
  // numbers have no pull either way, so the search would only spend evaluations.
  if (points.length === 0) return { values, cost: best.cost, dataCost: best.data, evaluations, exhausted: false };
  outer: while (evaluations < budget) {
    let active = false;
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i] as (typeof specs)[number];
      const step = steps[i] as number;
      if (step < spec.minStep) continue;
      active = true;
      let moved = false;
      for (const dir of [1, -1]) {
        const current = values[i] as number;
        const candidate = clampTo(i, current + dir * step);
        if (candidate === current) continue;
        if (evaluations >= budget) break outer;
        const trial = values.slice();
        trial[i] = candidate;
        const result = evaluate(trial);
        evaluations += 1;
        if (result.cost < best.cost) {
          best = result;
          values[i] = candidate;
          moved = true;
          break;
        }
      }
      if (!moved) steps[i] = step / 2;
    }
    if (!active) return { values, cost: best.cost, dataCost: best.data, evaluations, exhausted: false };
  }
  return { values, cost: best.cost, dataCost: best.data, evaluations, exhausted: true };
}

/** Fits a template to a declared size and (optionally) a metric point cloud in the product's frame. */
export function fit(templateId: FitTemplateId, input: FitInput): FitReport {
  const template = FIT_TEMPLATES[templateId];
  if (!template) throw new Error(`Unknown template ${String(templateId)}`);
  const { declared } = input;
  for (const axis of AXES) {
    if (!(Number.isFinite(declared[axis]) && declared[axis] > 0)) throw new Error(`The declared ${axis} must be a positive number`);
  }
  const allPoints = input.points ?? [];
  if (allPoints.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z))) {
    throw new Error('Every point must have finite coordinates');
  }
  const opts = input.opts ?? {};
  const maxEvaluations = Math.max(1, Math.floor(opts.maxEvaluations ?? template.maxEvaluations ?? FIT_DEFAULT_MAX_EVALUATIONS));
  const searchPoints = thin(allPoints, Math.max(1, Math.floor(opts.maxSearchPoints ?? FIT_DEFAULT_MAX_SEARCH_POINTS)));
  const templateOptions = opts.template;

  const fullWeights: Record<FitAxis, number> = { width: FIT_SIZE_WEIGHT, height: FIT_SIZE_WEIGHT, depth: FIT_SIZE_WEIGHT };
  const initial = template.initial(declared);
  let evaluations = 0;
  let budgetExhausted = false;
  const run = (start: FitParams, weights: Record<FitAxis, number>, frozen?: ReadonlySet<string>) => {
    const result = search(template, start, searchPoints, declared, weights, templateOptions, maxEvaluations - evaluations, frozen);
    evaluations += result.evaluations;
    budgetExhausted ||= result.exhausted;
    return result;
  };

  // Pass 1: the declared size at full weight.
  let chosen = run(initial, fullWeights);
  let weights = fullWeights;

  const ptsBounds = allPoints.length ? pointsBounds(allPoints) : null;
  const pointsExtent = (axis: FitAxis) => (ptsBounds ? extentOf(ptsBounds, axis) : null);

  // Pass 2 (S1b, 2026-11-26). An axis follows the points when (a) the points' own extent agrees with the declared size
  // within 3 % (a seen edge refines a slightly wrong listing: a box's front face shows its whole width, its side its whole
  // depth), or (b) it disagrees by more and both of its end faces are seen on a model built at the points' extent (the
  // points then span the product on that axis). Otherwise the axis keeps the declared size and reports its unseen ends:
  // a partial scan whose back is missing is short on that axis and is not measured there. The height's extent is the
  // points' top (the floor is y = 0 by contract) and its lower end is never listed.
  const pointsRel = (axis: FitAxis): number | null => {
    if (!ptsBounds) return null;
    const extent = axis === 'height' ? ptsBounds.max.y : extentOf(ptsBounds, axis);
    return (extent - declared[axis]) / declared[axis];
  };
  const axisEnds = (axis: FitAxis): readonly FitSide[] => (axis === 'height' ? ['top'] : AXIS_SIDES[axis]);
  const atPoints: Record<string, number> = { ...toParams(template, chosen.values) };
  if (ptsBounds) for (const axis of AXES) atPoints[FIT_SIZE_PARAMS[axis]] = axis === 'height' ? ptsBounds.max.y : (pointsExtent(axis) as number);
  const spanCoverage = ptsBounds ? faceCoverage(template.parts(atPoints, templateOptions), allPoints) : null;
  const endsUnseenAtPoints = (axis: FitAxis): FitSide[] => axisEnds(axis).filter((side) => !spanCoverage || spanCoverage[side] < FIT_UNSEEN_SHARE);
  const followed = AXES.filter((axis) => {
    const rel = pointsRel(axis);
    if (rel === null) return false;
    return Math.abs(rel) <= FIT_DISAGREE_SHARE || endsUnseenAtPoints(axis).length === 0;
  });
  const unseenEnds = (axis: FitAxis): FitSide[] => (followed.includes(axis) ? [] : ptsBounds ? endsUnseenAtPoints(axis) : [...axisEnds(axis)]);
  if (followed.length > 0 && evaluations < maxEvaluations) {
    const followWeights = { ...fullWeights };
    const start: Record<string, number> = { ...toParams(template, chosen.values) };
    for (const axis of followed) {
      followWeights[axis] = FIT_SIZE_WEIGHT * FIT_FOLLOW_POINTS_FACTOR;
      start[FIT_SIZE_PARAMS[axis]] = atPoints[FIT_SIZE_PARAMS[axis]] as number;
    }
    const follow = run(start, followWeights);
    // Kept unless it fits the points worse than pass 1.
    if (follow.dataCost <= chosen.dataCost) {
      chosen = follow;
      weights = followWeights;
    }
  }

  // S5c: tube radii from the masks, then the rest fitted again around them.
  const radiusParams = Object.entries(template.radii ?? {});
  const measured = new Map<string, SilhouetteRadius>();
  if (input.silhouettes && input.silhouettes.length > 0) {
    for (const view of input.silhouettes) checkSilhouetteView(view);
    const current = template.parts(toParams(template, chosen.values), templateOptions);
    for (const [param, roles] of radiusParams) {
      const paths = current.filter((p) => roles.includes(p.role) && p.geometry.kind === 'tube').map((p) => (p.geometry.kind === 'tube' ? p.geometry.tube.path : []));
      const spec = template.params.find((s) => s.name === param);
      const result = paths.length && spec ? measureTubeRadius(paths, input.silhouettes, 2 * spec.max) : null;
      if (result) measured.set(param, result);
    }
    if (measured.size > 0) {
      const start: Record<string, number> = { ...toParams(template, chosen.values) };
      for (const [param, result] of measured) start[param] = result.radius;
      if (allPoints.length > 0 && evaluations < maxEvaluations) {
        chosen = run(start, weights, new Set(measured.keys()));
      } else {
        const specs = template.params;
        chosen = { ...chosen, values: specs.map((s) => Math.max(s.min, Math.min(s.max, start[s.name] as number))) };
      }
    }
  }

  const params = toParams(template, chosen.values);
  const parts = template.parts(params, templateOptions);
  const bounds = partsBounds(parts);
  const coverage = faceCoverage(parts, allPoints);
  // A face is unseen when few points lie on it, or when it is the unmeasured end of an axis (S1b: a back part that was
  // never shot leaves back-facing surfaces of the front parts seen, yet the back of the product was not).
  const unmeasuredEnds = new Set(AXES.flatMap((axis) => unseenEnds(axis)));
  const unseen = FIT_SIDES.filter((s) => allPoints.length === 0 || coverage[s] < FIT_UNSEEN_SHARE || unmeasuredEnds.has(s));

  const distances = allPoints.map((p) => nearest(parts, p).distance);
  let sq = 0;
  for (const d of distances) sq += d * d;
  const residualRms = allPoints.length ? Math.sqrt(sq / allPoints.length) : null;
  const residualMedian = median(distances);
  const residualMean = allPoints.length ? distances.reduce((s, d) => s + d, 0) / allPoints.length : null;

  const size = {} as Record<FitAxis, FitAxisReport>;
  let declaredDisagrees = false;
  for (const axis of AXES) {
    const fitted = extentOf(bounds, axis);
    const pts = pointsExtent(axis);
    const pointsRelative = pts === null ? null : (pts - declared[axis]) / declared[axis];
    const followsPoints = weights[axis] < FIT_SIZE_WEIGHT;
    const relative = (fitted - declared[axis]) / declared[axis];
    // The declared size disagrees with what was measured: a followed axis more than 3 % off it, or points beyond it.
    if ((followsPoints && Math.abs(relative) > FIT_DISAGREE_SHARE) || (pointsRelative !== null && pointsRelative > FIT_DISAGREE_SHARE)) declaredDisagrees = true;
    size[axis] = {
      declared: declared[axis],
      fitted,
      difference: fitted - declared[axis],
      relative,
      points: pts,
      pointsRelative,
      followsPoints,
      source: followsPoints ? 'points' : 'declared',
      unseenEnds: unseenEnds(axis),
      weight: weights[axis],
    };
  }

  const hints = opts.materialHints ?? {};
  const reportParts: FitReportPart[] = parts.map((part) => {
    const material = materialFor(part.role, hints[part.id] ?? hints[part.role], template.materialDefaults?.[part.role]);
    if (!(material.preset in MATERIAL_LOOKS)) throw new Error(`Material ${material.preset} is not in the material list`);
    return {
      id: part.id,
      role: part.role,
      kind: part.geometry.kind,
      geometry: part.geometry,
      sides: part.sides,
      unseenSides: part.sides.filter((s) => unseen.includes(s)),
      material,
    };
  });

  return {
    template: template.id,
    params,
    size,
    bounds,
    pointCount: allPoints.length,
    residualRms,
    residualMedian,
    residualMean,
    boundSaturated: boundSaturated(template, params, templateOptions),
    declaredDisagrees,
    coverage,
    unseen,
    parts: reportParts,
    evaluations,
    maxEvaluations,
    budgetExhausted,
    radii: radiusParams.map(([param]) => ({
      param,
      value: params[param] as number,
      source: measured.has(param) ? 'silhouette' : allPoints.length > 0 ? 'points' : 'declared',
      silhouette: measured.get(param) ?? null,
    })),
  };
}
