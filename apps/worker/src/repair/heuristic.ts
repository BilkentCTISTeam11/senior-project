import { analysisReportSchema, analysisReportV2Schema, type AnalysisReport, type AnalysisReportV2, type DeclaredSize, type Operation } from './contracts.js';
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
export type RepairQualityCode = 'REPAIR_TOPOLOGY_WORSENED' | 'REPAIR_SOURCE_CHANGED' | 'REPAIR_BOUNDS_CHANGED' | 'NO_IMPROVEMENT' |
  /** OC-11 floor removal: a projection of the product above the layer shrank or grew. */ 'REPAIR_PART_LOST' |
  /** OC-11 floor removal: the child was not measured, or a fused floor is still found in it. */ 'FLOOR_NOT_REMOVED';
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
  // OC-11 floor removal: only from the measured evidence (present only when the analysis was asked for it), and exclusive.
  if (r.fusedFloor) {
    const floor = detectFusedFloor(r);
    if (floor.detected) {
      r.operations = ['remove_floor']; r.strategy = { strategy: 'remove_floor' };
      return r;
    }
    if (r.fusedFloor.layer) r.skipReasons.push({ code: 'FLOOR_KEPT', message: `The bottom layer is not taken for a fused floor: ${floor.reasons.join(', ')}.` });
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
  // OC-11: removing a floor takes surface away and turns nothing; it has rules of its own, and the rules below stay as they were.
  if (before.operations.includes('remove_floor')) {
    assertFloorRemoval(before, after);
    return;
  }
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

// ---- OC-11 floor removal (docs/tasks/capture/OC-11-floor-removal.md) -------------------------------------------
/**
 * When a measured bottom layer is a fused floor. CALIBRATION WARNING: set on ONE real scan, the owner's cantilever chair of
 * 2026-11-16 (layer 0.275 m², core 0.207 m², top 23.4 mm, spread 2.3 mm, tilt 0.2°, underside p50 12.9 mm and p90 − p10
 * 9.8 mm, 515 support cells of 0.0129 m², no stray contact). The hallway chair of 2026-11-15 has a "layer" of 3 cells. Every
 * rule must hold.
 */
export const FLOOR_LIMITS = {
  /** The layer covers at least this much, and this share of the bounding footprint. */
  minArea: 0.05, minFootprintShare: 0.15,
  /** What is left after eroding the layer by 3 cm: a sheet, not a strip such as a runner. */
  minCoreArea: 0.02,
  /** Low: its top at most this high, and at most this share of the model's height. */
  maxTop: 0.05, maxTopShare: 0.08,
  /** Flat: p90 − p10 of its top, and the tilt of a plane through it (degrees). */
  maxTopSpread: 0.005, maxTilt: 1.5,
  /** A product stands above it: the model is at least this tall, and this many times the cut height. */
  minHeight: 0.15, heightPerCut: 8,
  /** It holds supports, and is much larger than where they stand in it. */
  minSupportCells: 1, supportRatio: 2,
  /** Its underside is the reconstruction's, not a made base standing flat on the floor: p50 at least this far up, or p90 − p10 at least this. */
  undersideMedian: 0.004, undersideSpread: 0.006,
  /** No other contact with the floor that the cut would trim. */
  maxStrayCells: 0,
} as const;
export type FloorDecision = { detected: boolean; reasons: string[] };
/** The decision on `analyse.py`'s measurement of a bottom layer. No layer, or one rule failing: not a fused floor. */
export function detectFusedFloor(r: Pick<AnalysisReportV2, 'fusedFloor' | 'bounds' | 'boundaryEdgeCount' | 'nonManifoldEdgeCount'>): FloorDecision {
  const floor = r.fusedFloor;
  if (!floor || !floor.measured) return { detected: false, reasons: [floor?.reason ?? 'FLOOR_NOT_MEASURED'] };
  const layer = floor.layer;
  if (!layer || !floor.above) return { detected: false, reasons: [floor.reason ?? 'FLOOR_NO_LAYER'] };
  const L = FLOOR_LIMITS;
  const reasons: string[] = [];
  // 2026-11-26: an open model is allowed only when every open edge lies below the cut (the capture box's slit in the floor):
  // the cut removes them, so the child must come out closed (`assertFloorRemoval`).
  if (r.nonManifoldEdgeCount || (r.boundaryEdgeCount && !(typeof floor.openTop === 'number' && floor.openTop < layer.cut))) reasons.push('FLOOR_OPEN_MESH');
  if (layer.area < Math.max(L.minArea, L.minFootprintShare * floor.footprintArea)) reasons.push('FLOOR_SMALL');
  if (layer.coreArea < L.minCoreArea) reasons.push('FLOOR_NOT_A_SHEET');
  if (layer.top > L.maxTop || layer.top > L.maxTopShare * r.bounds.height) reasons.push('FLOOR_NOT_LOW');
  if (layer.topSpread > L.maxTopSpread || layer.tilt === null || layer.tilt > L.maxTilt) reasons.push('FLOOR_NOT_FLAT');
  if (r.bounds.height < Math.max(L.minHeight, L.heightPerCut * layer.cut)) reasons.push('FLOOR_NOTHING_ABOVE');
  if (layer.supportCells < L.minSupportCells || layer.area < L.supportRatio * layer.supportArea) reasons.push('FLOOR_NO_SUPPORTS');
  if (layer.underside.p50 < L.undersideMedian && layer.underside.p90 - layer.underside.p10 < L.undersideSpread) reasons.push('FLOOR_FLAT_UNDERSIDE');
  if (layer.strayLowCells > L.maxStrayCells) reasons.push('FLOOR_OTHER_CONTACT');
  return { detected: reasons.length === 0, reasons };
}
export const FLOOR_GATE = {
  /** Surface the removal may take: this many times the layer's area (its top, underside and rim), plus this share of the root's. */
  removedPerLayerArea: 2.5, removedSlack: 0.02,
  /**
   * The child's new lowest point (root height − child height, above the root's lowest) is back at the supports' own
   * undersides: at most their p50 + `bottomAbove` and below the cut by `belowCut`, at least their p10 − `bottomBelow`.
   */
  bottomAbove: 0.003, belowCut: 0.002, bottomBelow: 0.005,
  /** Level faces left at the bottom: no strip wider than the supports' height (a lying tube's diameter), and at most this share of the cut's section. */
  flatShare: 0.25,
  /** Width and depth: not larger than the root's (+grow), not smaller than the extents above the cut (−shrink). */
  grow: 0.002, shrink: 0.005,
  /** Each projection of the child above 1 cm is within this share of the root's above the cut + 1 cm. */
  projection: 0.03,
  sizeRatio: REPAIR_V2_LIMITS.sizeRatio,
} as const;
/** The dimensions against the declared size in the footprint turn that fits better (the file is not turned for this operation). */
function declaredRatios(bounds: AnalysisReportV2['bounds'], declared: DeclaredSize): number[] {
  const straight = [bounds.width / declared.width, bounds.depth / declared.depth];
  const quarter = [bounds.width / declared.depth, bounds.depth / declared.width];
  const misfit = (ratios: number[]) => ratios.reduce((sum, ratio) => sum + Math.abs(ratio - 1), 0);
  return [...(misfit(quarter) < misfit(straight) ? quarter : straight), bounds.height / declared.height];
}
/**
 * The gate of a `remove_floor` child (rule 19), from the analyses only: the floor is gone, the product above it is all
 * there, nothing was added, the model is as watertight as before, the tubes it swallowed are closed round (no level strip
 * wider than a tube, little level surface at all) and the model stands on their own undersides again.
 */
export function assertFloorRemoval(before: AnalysisReportV2, after: AnalysisReportV2): void {
  const G = FLOOR_GATE;
  const layer = before.fusedFloor?.layer;
  const above = before.fusedFloor?.above;
  if (!layer || !above || !layer.supportBottom || layer.supportHeight === null || !detectFusedFloor(before).detected) {
    throw new RepairQualityError('REPAIR_SOURCE_CHANGED', 'the root holds no measured fused floor');
  }
  const profile = after.fusedFloor?.profile;
  const flat = after.fusedFloor?.flatBottom;
  if (!after.fusedFloor?.measured || !profile || !flat) throw new RepairQualityError('FLOOR_NOT_REMOVED', 'the repaired model was not measured for a floor');
  if (detectFusedFloor(after).detected) throw new RepairQualityError('FLOOR_NOT_REMOVED', 'a fused floor is still found in the repaired model');
  // The root's open edges all lay below the cut (detectFusedFloor): the cut took them, so none may be left.
  if (before.boundaryEdgeCount > 0 && after.boundaryEdgeCount > 0) throw new RepairQualityError('FLOOR_NOT_REMOVED', 'the open edges below the cut are still open');
  if (after.safetyLimitsHit || after.omittedLoopCount > 0 || after.nonManifoldEdgeCount > before.nonManifoldEdgeCount ||
      after.boundaryEdgeCount > before.boundaryEdgeCount || after.branchedBoundaryCount > before.branchedBoundaryCount ||
      after.componentCount > before.componentCount) {
    throw new RepairQualityError('REPAIR_TOPOLOGY_WORSENED', 'floor removal worsened topology');
  }
  if (after.surfaceArea > before.surfaceArea) throw new RepairQualityError('REPAIR_SOURCE_CHANGED', 'floor removal added surface');
  if (before.surfaceArea - after.surfaceArea > G.removedPerLayerArea * layer.area + G.removedSlack * before.surfaceArea) {
    throw new RepairQualityError('REPAIR_SOURCE_CHANGED', 'floor removal took more surface than the layer holds');
  }
  // Nothing above the cut moved, so the child's height says where its new lowest point is on the root's scale.
  const lowest = before.bounds.height - after.bounds.height;
  if (lowest > Math.min(layer.cut - G.belowCut, layer.supportBottom.p50 + G.bottomAbove)) {
    throw new RepairQualityError('FLOOR_NOT_REMOVED', 'the swallowed parts were not closed down to their own undersides');
  }
  if (lowest < Math.max(0, layer.supportBottom.p10 - G.bottomBelow)) throw new RepairQualityError('REPAIR_BOUNDS_CHANGED', 'the closure reaches below the supports\' undersides');
  if (flat.width > layer.supportHeight || flat.area > G.flatShare * layer.cutSection) {
    throw new RepairQualityError('FLOOR_NOT_REMOVED', 'a level strip is left where the swallowed parts were cut');
  }
  for (const [name, is, was, kept] of [['width', after.bounds.width, before.bounds.width, above.width], ['depth', after.bounds.depth, before.bounds.depth, above.depth]] as const) {
    if (is > was + G.grow) throw new RepairQualityError('REPAIR_BOUNDS_CHANGED', `${name} grew`);
    if (is < kept - G.shrink) throw new RepairQualityError('REPAIR_PART_LOST', `${name} is smaller than the product above the floor`);
  }
  const wanted = declaredRatios(after.bounds, before.declared);
  const was = declaredRatios(before.bounds, before.declared);
  wanted.forEach((ratio, i) => {
    if (ratio > G.sizeRatio + 1e-6 && ratio > was[i]! + 1e-6) throw new RepairQualityError('REPAIR_BOUNDS_CHANGED', 'a dimension exceeds the declared size');
  });
  // The root's areas above its cut + 1 cm against the child's at the same height (its own scale starts at its new lowest).
  const level = Math.round((above.level - lowest) / profile.step);
  if (level < 0 || level >= profile.top.length) throw new RepairQualityError('REPAIR_PART_LOST', 'the child was not measured at the root\'s level');
  for (const view of ['top', 'front', 'side'] as const) {
    const now = profile[view][level]!;
    if (Math.abs(now - above[view]) > G.projection * above[view]) throw new RepairQualityError('REPAIR_PART_LOST', `the ${view} projection above the floor changed`);
  }
}
