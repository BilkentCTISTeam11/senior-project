import { analysisReportSchema, type AnalysisReport, type Operation } from './contracts.js';
export const REPAIR_LIMITS = { triangles: 500_000, loops: 128, samples: 10_000, weldEpsilon: 1e-5, holeDiagonalFraction: 0.05, holeDiameter: 0.05, newAreaFraction: 0.05, baseResidual: 0.002, mirrorScore: 0.95, mirrorCoverage: 0.9, mirrorMissingArea: 0.15 } as const;
export function selectStrategy(input: AnalysisReport): AnalysisReport {
  const r = analysisReportSchema.parse(input);
  r.operations = []; r.strategy = { strategy: 'none' };
  if (r.safetyLimitsHit || r.triangleCount > REPAIR_LIMITS.triangles || r.omittedLoopCount || r.nonManifoldEdgeCount || r.branchedBoundaryCount) {
    r.skipReasons.push({ code: 'UNSAFE_TOPOLOGY', message: 'Truncated, branched or non-manifold geometry requires manual review.' });
    return r;
  }
  const diagonal = Math.hypot(r.bounds.width, r.bounds.height, r.bounds.depth);
  const safe = r.loops.filter(l => l.simple && l.vertexCount >= 3);
  const base = safe.some(l => l.baseCandidate && l.planeResidual <= REPAIR_LIMITS.baseResidual);
  let area = 0;
  const holes = safe.filter(l => !l.baseCandidate && l.diameter <= REPAIR_LIMITS.holeDiameter && l.diameter <= diagonal * REPAIR_LIMITS.holeDiagonalFraction && l.planeResidual <= REPAIR_LIMITS.baseResidual).sort((a,b) => a.id.localeCompare(b.id));
  const hole = holes.some(l => { area += l.area; return area <= r.surfaceArea * REPAIR_LIMITS.newAreaFraction; });
  const planes = (['x','z'] as const).filter(p => { const s = r.symmetry[p]; return s.score !== null && s.score >= REPAIR_LIMITS.mirrorScore && s.matchedFraction !== null && s.matchedFraction >= REPAIR_LIMITS.mirrorCoverage && s.missingSide !== null && s.missingAreaFraction !== null && s.missingAreaFraction > 0 && s.missingAreaFraction <= REPAIR_LIMITS.mirrorMissingArea; }).sort((a,b) => (r.symmetry[b].score! - r.symmetry[a].score!) || (a === 'x' ? -1 : 1));
  if (planes[0]) r.operations.push(`mirror_${planes[0]}`);
  else r.skipReasons.push({ code: 'MIRROR_UNCERTAIN', message: 'No reliable one-sided missing patch.' });
  if (hole) r.operations.push('fill_holes');
  if (base) r.operations.push('cap_base');
  r.strategy = { strategy: r.operations.length > 1 ? 'combo' : r.operations[0] ?? 'none' };
  return r;
}
export type RepairQualityCode = 'REPAIR_TOPOLOGY_WORSENED' | 'REPAIR_SOURCE_CHANGED' | 'REPAIR_BOUNDS_CHANGED' | 'NO_IMPROVEMENT';
/** A deterministic quality rejection of a repaired child (never an infrastructure failure, never retried). */
export class RepairQualityError extends Error {
  constructor(readonly code: RepairQualityCode, detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'RepairQualityError';
  }
}
const totalPerimeter = (r: AnalysisReport): number => r.loops.reduce((sum, l) => sum + l.perimeter, 0);
/**
 * The single post-repair gate shared by the production pipeline and the Blender integration test.
 * A repair must not make topology worse, must keep (not shrink or drop) the source surface, must keep the
 * bounds, and must MEASURABLY improve the boundary: fewer boundary edges, fewer loops or a shorter total
 * boundary. Anything else is a no-op or a regression and the child is rejected.
 */
export function assertRepairQuality(before: AnalysisReport, after: AnalysisReport): void {
  if (after.safetyLimitsHit || after.omittedLoopCount > 0 || after.nonManifoldEdgeCount > before.nonManifoldEdgeCount ||
      after.boundaryEdgeCount > before.boundaryEdgeCount || after.branchedBoundaryCount > before.branchedBoundaryCount ||
      after.componentCount > before.componentCount) {
    throw new RepairQualityError('REPAIR_TOPOLOGY_WORSENED', 'repair worsened topology');
  }
  if (after.triangleCount < before.triangleCount || after.surfaceArea < before.surfaceArea * (1 - 1e-3)) {
    throw new RepairQualityError('REPAIR_SOURCE_CHANGED', 'repair removed or shrank source surface');
  }
  for (const dimension of ['width', 'depth', 'height'] as const) {
    if (Math.abs(after.bounds[dimension] - before.bounds[dimension]) > Math.max(0.005, before.bounds[dimension] * 0.02)) {
      throw new RepairQualityError('REPAIR_BOUNDS_CHANGED', 'repair changed bounds excessively');
    }
  }
  const improved = after.boundaryEdgeCount < before.boundaryEdgeCount || after.loops.length < before.loops.length ||
    totalPerimeter(after) < totalPerimeter(before) - 1e-9;
  if (!improved) throw new RepairQualityError('NO_IMPROVEMENT', 'repair did not reduce the number or length of boundary loops');
}
export const expandedOperations = (r: AnalysisReport): Operation[] => selectStrategy(r).operations;
