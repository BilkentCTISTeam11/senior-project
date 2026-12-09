/**
 * AI-33 Phase 2: Spatial Relationship Graph (shadow only). Public surface of layout/graph, re-exported by layout/index.ts (explicit block).
 */
export * from './types';
export type * from './phase3';
export {
  capabilitiesOf, candidateRoles, roleEntryOf, populationOf, isSeatEntry, ROLE_REGISTRY, VALIDATOR_ONLY_SLUGS, POPULATIONS, POPULATION_SETS,
  type LightingClass, type PopulationName, type RegistryEntry,
} from './roles';
export { RELATION_TEMPLATES, TEMPLATE_INDEX, templateById, resolveDSPath, validateTemplates } from './templates';
export { buildRelationGraph, edgeIdOf } from './graph';
export { intentOutcomeOf, preferredStepM, TARGET_PROGRESS_M, DISTANCE_TOLERANCE_M, destinationOffsets, adaptiveDestinationOffsets, destinationCandidates, adaptiveDestinationCandidates, ROTATE_TOLERANCE_RAD, wrapAngle, type DestinationCandidate, evaluateDestination } from './intent';
export { blockedPoses, oppositeBlockedBy, wallBlockedBy, freeBesideSides, resolveOpeningSide, resolveBesideSide, resolveAgainstWall, type SlotRoom } from './resolveSlots';
export { toLayoutGroups } from './adapter';
export { evaluateRelationGraph, isGraphExtra } from './evaluate';
export { diffQualityReports, type LegacyDiffContext } from './diff';
export { fnv1a, stableJSON, hashOf } from './hash';
// AI-33 Phase 3 (design phase3 2.4): objective and selector (M0 stubs until agents A / B land).
export { layoutObjectiveOf, compareLayouts, prepareObjective, OBJECTIVE_CONFIG, familyOf } from './objective';
export { selectLayout, poseHashOf, candidateIdOf, compareObjectiveKeys, type SelectLayoutOptions, type GraphMismatch, type SelectionResultWithGraphs } from './select';
export { comfortTiebreakEpsilonOf, type ObjectiveEpsilonExt } from './objective.config';

export { itemOpeningGap, openingGeo, nearOpening, reachesSill, blocksDoor, openingGap, type OpeningGeo } from './openingTarget';
export { convexCorners, oppositeFeasible, wallBehindGapM } from './placementKinds';
