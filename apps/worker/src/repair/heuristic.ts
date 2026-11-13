import { analysisReportSchema, analysisReportV2Schema, type AnalysisReport, type AnalysisReportV2, type Operation } from './contracts.js';
export const REPAIR_LIMITS = { triangles: 500_000, loops: 128, samples: 10_000, weldEpsilon: 1e-5, holeDiagonalFraction: 0.05, holeDiameter: 0.05, newAreaFraction: 0.05, baseResidual: 0.002, mirrorScore: 0.95, mirrorCoverage: 0.9, mirrorMissingArea: 0.15 } as const;
export function selectStrategy(input: AnalysisReport): AnalysisReport {
  const r = analysisReportSchema.parse(input);
  r.operations = []; r.strategy = { strategy: 'none' };
  if (r.safetyLimitsHit || r.triangleCount > REPAIR_LIMITS.triangles || r.omittedLoopCount || r.nonManifoldEdgeCount || r.branchedBoundaryCount) {
    r.skipReasons.push({ code: 'UNSAFE_TOPOLOGY', message: 'Truncated, branched or non-manifold geometry requires manual review.' });
    return r;
  }
  const { base, hole } = flatLoops(r);
  const planes = (['x','z'] as const).filter(p => { const s = r.symmetry[p]; return s.score !== null && s.score >= REPAIR_LIMITS.mirrorScore && s.matchedFraction !== null && s.matchedFraction >= REPAIR_LIMITS.mirrorCoverage && s.missingSide !== null && s.missingAreaFraction !== null && s.missingAreaFraction > 0 && s.missingAreaFraction <= REPAIR_LIMITS.mirrorMissingArea; }).sort((a,b) => (r.symmetry[b].score! - r.symmetry[a].score!) || (a === 'x' ? -1 : 1));
  if (planes[0]) r.operations.push(`mirror_${planes[0]}`);
  else r.skipReasons.push({ code: 'MIRROR_UNCERTAIN', message: 'No reliable one-sided missing patch.' });
  if (hole) r.operations.push('fill_holes');
  if (base) r.operations.push('cap_base');
  r.strategy = { strategy: r.operations.length > 1 ? 'combo' : r.operations[0] ?? 'none' };
  return r;
}
/** Whether a flat floor-level loop and a small flat hole exist: rules that do not depend on how the scan is turned. */
function flatLoops(r: Pick<AnalysisReport, 'bounds' | 'loops' | 'surfaceArea'>): { base: boolean; hole: boolean } {
  const diagonal = Math.hypot(r.bounds.width, r.bounds.height, r.bounds.depth);
  const safe = r.loops.filter(l => l.simple && l.vertexCount >= 3);
  const base = safe.some(l => l.baseCandidate && l.planeResidual <= REPAIR_LIMITS.baseResidual);
  let area = 0;
  const holes = safe.filter(l => !l.baseCandidate && l.diameter <= REPAIR_LIMITS.holeDiameter && l.diameter <= diagonal * REPAIR_LIMITS.holeDiagonalFraction && l.planeResidual <= REPAIR_LIMITS.baseResidual).sort((a,b) => a.id.localeCompare(b.id));
  const hole = holes.some(l => { area += l.area; return area <= r.surfaceArea * REPAIR_LIMITS.newAreaFraction; });
  return { base, hole };
}
export type RepairQualityCode = 'REPAIR_TOPOLOGY_WORSENED' | 'REPAIR_SOURCE_CHANGED' | 'REPAIR_BOUNDS_CHANGED' | 'NO_IMPROVEMENT';
/** A deterministic quality rejection of a repaired child (never an infrastructure failure, never retried). */
export class RepairQualityError extends Error {
  constructor(readonly code: RepairQualityCode, detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'RepairQualityError';
  }
}
/**
 * The single post-repair gate shared by the production pipeline and the Blender integration test.
 * A repair must not make topology worse, must keep (not shrink or drop) the source surface, must keep the
 * bounds, and must MEASURABLY improve the boundary: fewer boundary edges, fewer loops or a shorter total
 * boundary. Anything else is a no-op or a regression and the child is rejected.
 */
export function assertRepairQuality(before: AnalysisReport, after: AnalysisReport): void {
  assertUnturnedRepair(before, after);
}
type Measured = Pick<AnalysisReport, 'safetyLimitsHit' | 'omittedLoopCount' | 'nonManifoldEdgeCount' | 'boundaryEdgeCount' | 'branchedBoundaryCount' | 'componentCount' | 'triangleCount' | 'surfaceArea' | 'loops' | 'bounds'>;
/** The v1 rules: for a repair that neither turns the scan nor adds a panel. */
function assertUnturnedRepair(before: Measured, after: Measured): void {
  assertSourceKept(before, after);
  for (const dimension of ['width', 'depth', 'height'] as const) {
    if (Math.abs(after.bounds[dimension] - before.bounds[dimension]) > Math.max(0.005, before.bounds[dimension] * 0.02)) {
      throw new RepairQualityError('REPAIR_BOUNDS_CHANGED', 'repair changed bounds excessively');
    }
  }
  assertBoundaryReduced(before, after);
}
function assertSourceKept(before: Measured, after: Measured): void {
  if (after.safetyLimitsHit || after.omittedLoopCount > 0 || after.nonManifoldEdgeCount > before.nonManifoldEdgeCount ||
      after.boundaryEdgeCount > before.boundaryEdgeCount || after.branchedBoundaryCount > before.branchedBoundaryCount ||
      after.componentCount > before.componentCount) {
    throw new RepairQualityError('REPAIR_TOPOLOGY_WORSENED', 'repair worsened topology');
  }
  if (after.triangleCount < before.triangleCount || after.surfaceArea < before.surfaceArea * (1 - 1e-3)) {
    throw new RepairQualityError('REPAIR_SOURCE_CHANGED', 'repair removed or shrank source surface');
  }
}
function assertBoundaryReduced(before: Measured, after: Measured): void {
  const totalPerimeter = (r: Measured): number => r.loops.reduce((sum, l) => sum + l.perimeter, 0);
  const improved = after.boundaryEdgeCount < before.boundaryEdgeCount || after.loops.length < before.loops.length ||
    totalPerimeter(after) < totalPerimeter(before) - 1e-9;
  if (!improved) throw new RepairQualityError('NO_IMPROVEMENT', 'repair did not reduce the number or length of boundary loops');
}
export const expandedOperations = (r: AnalysisReport): Operation[] => selectStrategy(r).operations;

// ---- OC-07 (heuristic-v2) --------------------------------------------------------------------------------------
export const REPAIR_V2_LIMITS = { sizeRatio: 1.1, sizeWorse: 0.02, alignedYaw: (1 * Math.PI) / 180, backArea: 1.25, baseArea: 1.21 } as const;
/**
 * v2: the scan is turned to the declared box and its missing back is closed with a panel; small holes and a flat open
 * base are closed as in v1 (those rules do not depend on the turn). Mirroring is not part of v2.
 */
export function selectStrategyV2(input: AnalysisReportV2): AnalysisReportV2 {
  const r = analysisReportV2Schema.parse(input);
  r.operations = []; r.strategy = { strategy: 'none' };
  if (r.safetyLimitsHit || r.triangleCount > REPAIR_LIMITS.triangles || r.omittedLoopCount || r.nonManifoldEdgeCount || r.branchedBoundaryCount) {
    r.skipReasons.push({ code: 'UNSAFE_TOPOLOGY', message: 'Truncated, branched or non-manifold geometry requires manual review.' });
    return r;
  }
  if (!r.alignment || r.alignment.uncertain) {
    if (r.alignment?.opening) r.skipReasons.push({ code: 'ALIGNMENT_UNCERTAIN', message: 'The scan cannot be turned to the declared footprint with confidence.' });
  } else if (r.openBack) r.operations.push('cap_back');
  if (r.unsupported.length > 0) {
    r.skipReasons.push({ code: 'OPEN_FACE_UNSUPPORTED', message: `Large openings are left as they are: ${r.unsupported.map((u) => `${u.facing} ${u.area.toFixed(2)} m²`).join(', ')}.` });
  }
  const { base, hole } = flatLoops(r);
  if (hole) r.operations.push('fill_holes');
  if (base) r.operations.push('cap_base');
  r.strategy = { strategy: r.operations.length > 1 ? 'combo' : r.operations[0] ?? 'none' };
  return r;
}
/**
 * The gate of a v2 child. Everything is measured by the analyses of the scan before and of the model after; nothing
 * the repair says about itself is used. The model after must face +Z, fit the declared box, have gained no more
 * surface than the panels it was allowed, and have less open boundary.
 */
export function assertRepairQualityV2(before: AnalysisReportV2, after: AnalysisReportV2): void {
  const declared = before.declared;
  // A scan that could not be aligned is not turned and gets no panel: only v1's operations ran, so v1's rules judge.
  if (!before.alignment || before.alignment.uncertain) {
    assertUnturnedRepair(before, after);
    return;
  }
  assertSourceKept(before, after);
  if (!after.alignment || after.alignment.width === null || after.alignment.depth === null) {
    throw new RepairQualityError('REPAIR_BOUNDS_CHANGED', 'the repaired model has no alignment');
  }
  const turned = Math.abs(after.alignment.yaw) % Math.PI;
  if (Math.min(turned, Math.PI - turned) > REPAIR_V2_LIMITS.alignedYaw) throw new RepairQualityError('REPAIR_BOUNDS_CHANGED', 'the repaired model is not aligned');
  const sizes: [string, number, number, number][] = [
    ['width', before.alignment.width ?? before.bounds.width, after.bounds.width, declared.width],
    ['depth', before.alignment.depth ?? before.bounds.depth, after.bounds.depth, declared.depth],
    ['height', before.bounds.height, after.bounds.height, declared.height],
  ];
  for (const [name, was, is, wanted] of sizes) {
    if (is / wanted > REPAIR_V2_LIMITS.sizeRatio + 1e-6) throw new RepairQualityError('REPAIR_BOUNDS_CHANGED', `${name} exceeds the declared size`);
    if (Math.abs(is / wanted - 1) > Math.abs(was / wanted - 1) + REPAIR_V2_LIMITS.sizeWorse) throw new RepairQualityError('REPAIR_BOUNDS_CHANGED', `${name} moved away from the declared size`);
  }
  let allowed = before.surfaceArea * REPAIR_LIMITS.newAreaFraction;
  if (before.operations.includes('cap_back') && before.openBack) allowed += REPAIR_V2_LIMITS.backArea * declared.width * declared.height + before.openBack.perimeter * before.openBack.maxGap;
  if (before.operations.includes('cap_base')) allowed += REPAIR_V2_LIMITS.baseArea * declared.width * declared.depth;
  if (after.surfaceArea - before.surfaceArea > allowed) throw new RepairQualityError('REPAIR_BOUNDS_CHANGED', 'the repair added more surface than its panels allow');
  assertBoundaryReduced(before, after);
}
