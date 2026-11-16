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
  }
  return checks;
}

export const checksPassed = (checks: readonly RefineCheck[]): boolean => checks.every((c) => c.ok);
