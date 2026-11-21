/**
 * OC-11 slice 2a: the step checks of the refinement layer (R6.2), deterministic and measured on the candidate, never taken
 * from what an operation says about itself. Pure: the caller measures (glb.ts `inspectGlb`, refine.py's metrics) and stores
 * the answer with the step.
 *
 *  - size: `validateGlb` with the declared size is clean, and no axis is further from the declared size than in the step's
 *    input (in the input's own best orientation, direct or turned);
 *  - bounds: each axis within 2 cm of the step's input, except that a removal may shrink the axis it removed from (without
 *    limit where a removed component set the input's bound on that axis, a floor or wall slab by up to 5 cm on its cut axis);
 *  - topology: open boundary edges and non-manifold edges not more than in the input (refine.py's welded counts);
 *  - untouched: the source faces left are exactly the input's minus those of the removed components (no other face moved or
 *    went: refine.py deletes whole components and adds separate patches).
 *
 * Deviation from R6.2, written down in the as-built: bounds are compared with the step's input, not the root: v2's own
 * strategy in PREPARE may turn the scan to the declared footprint (cap_back), after which the root's axes are not the
 * candidate's. Each accepted step was itself checked against its input, so the chain is checked end to end.
 */
import type { ValidationIssue } from '../glb.js';
import type { DeclaredSize } from './contracts.js';
import type { RefineMetrics } from './refine-contracts.js';

export type Size = { width: number; depth: number; height: number };
export const REFINE_BOUNDS_TOLERANCE = 0.02;
/** How far a floor or wall slab cut may shorten its axis (the floor measurement's own `FLOOR_MAX_TOP`). */
export const REFINE_SLAB_MAX = 0.05;
/** Rounding slack when comparing distances to the declared size. */
const DECLARED_SLACK = 0.005;

export interface RefineCheck { code: string; ok: boolean; detail?: string }

/**
 * Slice 3 (T3, `replace_tube`): the limits of a replaced tube, in metres, shares and degrees. Sent to `tube.py`, which refuses
 * an operation that breaks one (so one bad tube does not cost the step), and applied again here to what it measured.
 *  - sliceRms: a cross-section is kept when its circle fits within this rms (R4: 2 mm; the owner's chrome uprights keep all
 *    their sections at it, and a synthetic +-2 mm jittered tube passes while +-6 mm does not, as-built 12.3);
 *  - fitRms: the kept sections' rms together (R4: <= 3 mm RMS); radiusSpread: p90 - p10 of the kept radii after the taper;
 *  - minCoverage: kept sections cover at least this share of the span (R4: 40 %);
 *  - maxBridge: an unkept run longer than this ends the tube there; maxGap: at most this much of the span with no surface at
 *    all (a broken-off piece is bridged only between kept ends seen in the scan); maxBridgeTurn: a bridge's end tangents turn
 *    at most this far from its chord (no invented bend);
 *  - min/maxRadius: what a tube, rod, leg or rail is here;
 *  - envelopeTol, minEnvelopeShare: where old surface existed, the new tube's vertices lie inside it or within the tolerance
 *    of it (the new tube stays inside the old one);
 *  - joinStep: at each end, the cut loop's median radial mismatch with the new tube (R4: the join's gap <= 3 mm);
 *  - maxRemovalShare: the step's replaced surface at most 25 % of the model (R4: "more than 25 % of the surface" refused);
 *  - twinRadius / twinShare: two tubes of one part kind in a step agree in radius within max(2 mm, 20 %).
 */
export const TUBE_LIMITS = {
  sliceRms: 0.002, fitRms: 0.003, radiusSpread: 0.003, minCoverage: 0.4, maxBridge: 0.15, maxGap: 0.06, maxBridgeTurn: 60,
  minRadius: 0.004, maxRadius: 0.04, envelopeTol: 0.004, minEnvelopeShare: 0.95, joinStep: 0.003, joinStepMax: 0.008,
  maxRemovalShare: 0.25, twinRadius: 0.002, twinShare: 0.2,
  // Rule 38 (the sound-part fit): the lenient trace through swollen surface, what counts as the same tube's sound part,
  // and how swollen an end may be where the new tube widens to meet it.
  traceRms: 0.006, traceLength: 1.0, soundRms: 0.002, soundMin: 8, soundSpread: 0.0015, joinRatio: 1.5,
} as const;

type Fit = NonNullable<RefineMetrics['operations'][number]['fit']>;
type Region = { view: string; box: readonly number[] };
type Frame = { min: readonly number[]; max: readonly number[]; width: number; height: number; depth: number };
/** The view axes as refine.py's camera has them: the glTF axis (and sign) of the render's x (right) and y (down). */
const VIEW_IMAGE_AXES: Record<string, { x: [number, number]; y: [number, number] }> = {
  front: { x: [0, -1], y: [1, -1] }, back: { x: [0, 1], y: [1, -1] }, left: { x: [2, 1], y: [1, -1] }, right: { x: [2, -1], y: [1, -1] },
  top: { x: [0, 1], y: [2, 1] }, bottom: { x: [0, -1], y: [2, 1] },
};
/** refine.py's `BOX_SLACK`: how far outside its box a point may project. */
const BOX_SLACK = 0.02;
/**
 * Whether an axis-aligned extent lies inside every cited region (its orthographic projection on an axis-aligned view is the
 * rectangle of its two axes), with refine.py's slack. The step check's own measurement, independent of tube.py's.
 */
export function extentInRegions(extent: { min: readonly number[]; max: readonly number[] }, regions: readonly Region[], frame: Frame): boolean {
  const centre = frame.min.map((v, i) => (v + frame.max[i]!) / 2);
  const scale = Math.max(frame.width, frame.height, frame.depth, 0.01) * 1.15;
  const fraction = (axis: [number, number], value: number) => 0.5 + (axis[1] * (value - centre[axis[0]]!)) / scale;
  return regions.every((region) => {
    const axes = VIEW_IMAGE_AXES[region.view];
    if (!axes) return false;
    const xs = [fraction(axes.x, extent.min[axes.x[0]]!), fraction(axes.x, extent.max[axes.x[0]]!)];
    const ys = [fraction(axes.y, extent.min[axes.y[0]]!), fraction(axes.y, extent.max[axes.y[0]]!)];
    return Math.min(...xs) >= region.box[0]! - BOX_SLACK && Math.max(...xs) <= region.box[2]! + BOX_SLACK
      && Math.min(...ys) >= region.box[1]! - BOX_SLACK && Math.max(...ys) <= region.box[3]! + BOX_SLACK;
  });
}

/**
 * The checks of the applied `replace_tube` operations (on what tube.py measured; a missing number fails). `context`: the
 * cited regions per operation and the frame they refer to (TUBE_IN_REGION also projects each removal's extent into every
 * cited region), and the surface already replaced by earlier accepted steps of the run with the run's surface (the 25 %
 * limit is per scan, R4).
 */
export function tubeChecks(metrics: RefineMetrics, context: { regions?: Record<string, readonly Region[]>; frame?: Frame; priorRemoved?: number; scanSurface?: number } = {}): RefineCheck[] {
  const tubes = metrics.operations.filter((o) => o.op === 'replace_tube' && o.status === 'APPLIED');
  if (tubes.length === 0) return [];
  const failed = (test: (fit: Fit, id: string) => boolean) => tubes.filter((o) => !o.fit || !test(o.fit, o.id)).map((o) => o.id);
  const L = TUBE_LIMITS;
  const eps = 1e-9;
  const fitOk = (f: Fit) => {
    const radius = (f.radius ?? 0) >= L.minRadius && (f.radius ?? Infinity) <= L.maxRadius;
    if (f.mode === 'SOUND_PART') {
      // Rule 38: the radius is the same tube's sound part (long enough, tight, agreeing), and neither end is swollen past the limit.
      const sound = f.soundPart;
      return radius && !!sound && sound.sections >= L.soundMin && sound.rms <= L.soundRms + eps && sound.spread <= L.soundSpread + eps
        && Math.abs(sound.radius - f.radius!) <= eps && (f.endRatios ?? []).length === 2 && f.endRatios!.every((r) => r <= L.joinRatio + eps);
    }
    return radius && f.kept >= 4 && (f.rmsKept ?? Infinity) <= L.fitRms + eps && (f.radiusSpread ?? Infinity) <= L.radiusSpread + eps
      && (f.coverage ?? 0) >= L.minCoverage;
  };
  const rows: [string, string[]][] = [
    ['TUBE_FIT', failed(fitOk)],
    ['TUBE_ENVELOPE', failed((f) => (f.envelopeShare ?? 0) >= L.minEnvelopeShare && (f.gap ?? Infinity) <= L.maxGap + eps)],
    ['TUBE_JOINS', failed((f) => f.cutLoops === 2 && f.joins?.length === 2
      && f.joins.every((j) => j.step <= L.joinStep + eps && j.max <= L.joinStepMax + eps && j.penetration <= j.radius + eps))],
    ['TUBE_CLEAR', failed((f) => f.crossings === 0 && f.insideFaces === 0 && f.details === 0)],
    ['TUBE_IN_REGION', failed((f, id) => f.removedOutsideRegion === 0 && !!f.removedExtent
      && (!context.regions || !context.frame || extentInRegions(f.removedExtent, context.regions[id] ?? [], context.frame)))],
  ];
  const surface = context.scanSurface || metrics.before.surfaceArea || 1;
  const removed = (context.priorRemoved ?? 0) + tubes.reduce((sum, o) => sum + o.removedArea, 0);
  return [
    ...rows.map(([code, ids]) => ({ code, ok: ids.length === 0, ...(ids.length ? { detail: ids.join(',') } : {}) })),
    { code: 'TUBE_REMOVAL_SHARE', ok: removed <= L.maxRemovalShare * surface },
  ];
}

const ratio = (a: number, b: number) => Math.max(a, b) / Math.max(1e-6, Math.min(a, b));
/** Per axis (width, depth, height) the ratio to the declared size, in the orientation that fits `size` best. */
function declaredRatios(size: Size, declared: DeclaredSize, turned?: boolean): { turned: boolean; ratios: [number, number, number] } {
  const direct: [number, number, number] = [ratio(size.width, declared.width), ratio(size.depth, declared.depth), ratio(size.height, declared.height)];
  const rotated: [number, number, number] = [ratio(size.width, declared.depth), ratio(size.depth, declared.width), ratio(size.height, declared.height)];
  const useTurned = turned ?? Math.max(...rotated) < Math.max(...direct);
  return { turned: useTurned, ratios: useTurned ? rotated : direct };
}

export function refineStepChecks(input: {
  declared: DeclaredSize;
  base: Size;
  candidate: Size;
  issues: readonly ValidationIssue[];
  /** refine.py's metrics, when the step ran refine.py. */
  metrics?: RefineMetrics;
  /** The extents (glTF min/max, in the input's coordinates) of the components refine.py removed. */
  removed?: readonly { min: readonly number[]; max: readonly number[] }[];
  /** The input's own min/max (its render frame), against which a removed component is found to have set a bound. */
  baseExtent?: { min: readonly number[]; max: readonly number[] };
  /** A floor or wall slab was cut: the axis it shortened (`height` for a floor). */
  slabAxis?: keyof Size;
  /** Slice 3: the context of the tube checks (cited regions per operation, their frame, the run's earlier replaced surface). */
  tube?: Parameters<typeof tubeChecks>[1];
}): RefineCheck[] {
  const checks: RefineCheck[] = [];
  checks.push({ code: 'SIZE_VALID', ok: input.issues.length === 0, ...(input.issues.length ? { detail: input.issues.map((i) => i.code).join(',') } : {}) });
  const base = declaredRatios(input.base, input.declared);
  const candidate = declaredRatios(input.candidate, input.declared, base.turned);
  const worse = candidate.ratios.some((r, i) => r > base.ratios[i]! * (1 + DECLARED_SLACK));
  checks.push({ code: 'SIZE_NOT_FURTHER', ok: !worse });
  const axes: (keyof Size)[] = ['width', 'depth', 'height'];
  const axisIndex: Record<keyof Size, number> = { width: 0, height: 1, depth: 2 };
  const failed: string[] = [];
  for (const axis of axes) {
    const grown = input.candidate[axis] - input.base[axis];
    let shrinkAllowed = REFINE_BOUNDS_TOLERANCE;
    if (input.slabAxis === axis) shrinkAllowed += REFINE_SLAB_MAX;
    // A removed component that set the input's bound on this axis explains any shrink there: nothing else was removed or
    // moved (FACES_OUTSIDE_UNCHANGED), so the new bound is the kept surface's own.
    const i = axisIndex[axis];
    const extent = input.baseExtent;
    if (extent && (input.removed ?? []).some((piece) => (piece.max[i] ?? -Infinity) >= extent.max[i]! - REFINE_BOUNDS_TOLERANCE / 2
      || (piece.min[i] ?? Infinity) <= extent.min[i]! + REFINE_BOUNDS_TOLERANCE / 2)) shrinkAllowed = Infinity;
    if (grown > REFINE_BOUNDS_TOLERANCE || -grown > shrinkAllowed) failed.push(axis);
  }
  checks.push({ code: 'BOUNDS_VS_INPUT', ok: failed.length === 0, ...(failed.length ? { detail: failed.join(',') } : {}) });
  if (input.metrics) {
    const { before, after, sourceFaces } = input.metrics;
    checks.push({ code: 'WATERTIGHT_NOT_WORSE', ok: after.boundaryEdges <= before.boundaryEdges && after.nonManifoldEdges <= before.nonManifoldEdges });
    checks.push({ code: 'FACES_OUTSIDE_UNCHANGED', ok: sourceFaces.after === sourceFaces.before - sourceFaces.removed });
    checks.push({ code: 'SOMETHING_APPLIED', ok: input.metrics.operations.some((o) => o.status === 'APPLIED') });
    checks.push(...tubeChecks(input.metrics, input.tube));
  }
  return checks;
}

export const checksPassed = (checks: readonly RefineCheck[]): boolean => checks.every((c) => c.ok);
