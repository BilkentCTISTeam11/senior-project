/** CV3-03 — the kitchen run engine (ADR-03-1): frames, layout and derived poses, corners, openings, operations, issues. */
export * from './constants';
export * from './types';
export * from './sweep';
export { alongInterval, fixedSideOf, freeSideOf, runFrame, runMemoryOf, runOwnedPredicate } from './frame';
export { isDoorLike, openingSpans } from './openings';
export { blindSideOf, cornerSideOf, endMember, isCornerModule, resolveCorners } from './corners';
export { applyRunPoses, deriveRuns, gapSuggestion, layoutRuns } from './layout';
export * from './ops';
export { itemWallSegment } from './walls';
export { runKindAccepts, runStructuralIssues } from './structural';
export { RUN_GEOMETRIC_CODES, runIssues } from './issues';
export { cutsCross, runParts, type RunOpenEnd, type RunPart, type RunPartRole, type RunPartsResult } from './parts';
export { runPartGroup, runPartMesh, runPartsToMeshData } from './partsMesh';
export { runCostLines, runCostLinesOf, worktopJoints, type RunCostLine } from './runCost';
