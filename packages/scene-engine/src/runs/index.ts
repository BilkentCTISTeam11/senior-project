/** CV3-03 — the kitchen run engine (ADR-03-1): frames, layout and derived poses, corners, openings, operations, issues. */
export * from './constants';
export * from './types';
export * from './sweep';
export { alongInterval, fixedSideOf, freeSideOf, runFrame, runMemoryOf, runOwnedPredicate } from './frame';
export { isDoorLike, openingSpans } from './openings';
export {
  PLANNED_CORNER_LEGS, blindSideOf, cornerOffsets, cornerSideOf, cornerVertex, endMember, isCornerModule, planCorner, resolveCorners,
  type CornerChoice, type CornerLeg,
} from './corners';
export { applyRunPoses, deriveRuns, gapSuggestion, layoutRuns } from './layout';
export * from './ops';
export { itemWallSegment } from './walls';
export { cornerModuleMisplaced, runKindAccepts, runStructuralIssues, type PlacedRunMember } from './structural';
export { RUN_GEOMETRIC_CODES, runIssues } from './issues';
export { cutsCross, runParts, type RunOpenEnd, type RunPart, type RunPartRole, type RunPartsResult } from './parts';
export { runPartGroup, runPartMesh, runPartsToMeshData } from './partsMesh';
export {
  frontHeightMm,
  optionTier,
  priceDelta,
  referencePrice,
  tierRate,
  toMm,
  type ReferencePrice,
  type ReferencePriceBand,
  type ReferencePriceDelta,
  type ReferencePriceLine,
} from './referencePrice';
export { runCostLines, runCostLinesOf, worktopJoints, type RunCostLine } from './runCost';
export * from './obstacles';
export * from './fill';
export * from './drag';
export * from './plan';
export * from './cornerChange';
