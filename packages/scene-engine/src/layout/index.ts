export * from './types';
export {
  DESIGN_STANDARDS, degToRad, diningChairFrontTargetM, diningPulloutTravelM, diningTuckLimitM, tvScreenWidthM, tvViewingDistance,
  type ChairTuckGeometry, type DesignStandards, type Range, type TieredRange, type TvViewingDistance,
} from './designStandards';
export { chairAtTable, diningChairFacingRad, seatSideOf, tableFrameOf, type ChairAtTable, type DiningTableFrame, type SeatSide } from './diningMeasure';
export * from './relations';
export { solveLayout } from './coffeeFront';
export {
  layoutUnreachableOpenings,
  layoutFloorObstacles,
  keepWithImportance,
  essentialTradeOk,
  isUnsafeLayoutIssue,
  appendLayoutVolumeIssues,
} from './solve';
export { hasImportance, importanceOf, counts, better, type RequestImportance } from './importance';
export * from './kinds';
export * from './rules';
export * from './quality';
export * from './groups';
export * from './density';
export {
  groupCohesion,
  convexIntersectionArea,
  COHESION_LIMITS,
  type CohesionTrace,
  type GroupCohesion,
} from './cohesion';
export {
  COMFORT_OPTIONS,
  USE_ZONE_LIMITS,
  USE_ZONE_OPTIONS,
  useZoneBlockedArea,
  useZoneExemptions,
  useZoneOverlap,
  useZoneShape,
  type ComfortOptions,
  type UseZoneOptions,
  type UseZoneShape,
} from './useZones';
export { backWallIndex, pointRelationDistance } from './scoring';
export { AXIS_SNAP_RAD, axisSnapped, diningSeatPair, preferredFacingAngle, VIEWING_ANGLE_RAD, VIEWING_BAND } from './effective';
export {
  floatingSeatRetarget,
  livingPairRetarget,
  viewingOf,
  wallFacing,
  type LivingPairChange,
  type LivingPairOption,
  type LivingPairOptions,
} from './livingPair';
export {
  INTENT_WEIGHTS,
  LONE_ZONE_CLEAR_M,
  RUG_PAST_GROUP_M,
  evaluateSeatingLayout,
  rayDistance,
  tvAvailableDepthM,
  seatingArchetypesWithReasons,
  type SeatingCandidate,
  type SeatingGeneration,
  type SeatingLayoutEvaluation,
  type SeatingOptions,
  type SeatingReason,
} from './seatingArchetypes';
export {
  BEDROOM_BED,
  BEDROOM_NIGHTSTAND,
  BEDROOM_WARDROBE,
  evaluateBedroomLayout,
  hasBedroomBed,
  type BedroomEvaluation,
} from './bedroomScoring';
export {
  DINING_CHAIR,
  DINING_RUG,
  DINING_TABLE,
  MAX_DINING_CHAIRS,
  MIN_DINING_CHAIRS,
  chairPulloutM,
  diningArchetypesWithReasons,
  evaluateDiningLayout,
  type DiningCandidate,
  type DiningGeneration,
  type DiningLayoutEvaluation,
  type DiningOptions,
  type DiningReason,
} from './diningArchetypes';
export {
  CORNER_GAP,
  FLOOR_LAMP_SLUG,
  INPUT_MARGIN,
  SPOT_SLUG,
  lampCost,
  placeAccents,
  type AccentArgs,
  type AccentTrace,
  type LampCost,
  type LampDecision,
} from './accentPlacement';
export { orphanRoomTypeOk, placeOrphanCoffee, ORPHAN_NO_SPOT, ORPHAN_NOT_APPLICABLE, type OrphanCoffeeInput, type OrphanCoffeeResult } from './orphanCoffee';
export { kitchenRunsFromScene } from './rules/servingSources';
export {
  QUALITY_RULE_IDS,
  baselineQuality,
  compareLayoutQuality,
  evaluateLayoutQuality,
  type LayoutQualityReport,
  type QualityContext,
  type QualityMode,
  type QualityRuleId,
  type QualitySeverity,
  type QualityUnit,
  type QualityViolation,
} from './functionalQuality';
// AI-33 Phase 2: the Spatial Relationship Graph (shadow only; nothing in the engine's placement reads it).
export {
  buildRelationGraph, evaluateRelationGraph, capabilitiesOf, candidateRoles, roleEntryOf, populationOf, ROLE_REGISTRY, VALIDATOR_ONLY_SLUGS,
  POPULATIONS, POPULATION_SETS, RELATION_TEMPLATES, TEMPLATE_INDEX, templateById, toLayoutGroups, edgeIdOf, diffQualityReports, type LegacyDiffContext,
  PROVENANCE_RANK, LEGACY_GRAPH_OPTIONS, DEFAULT_GRAPH_OPTIONS,
  type Role, type SeatClass, type SupportClass, type RoleConfidence, type UnknownReason, type Capabilities, type RoleEntry, type CandidateRoles,
  type Provenance, type EvidenceCode, type RoleAssignment, type RelationTemplate, type GroupKind, type GraphMode, type GraphIntent,
  type GraphEntity, type NodeScope, type Pose2, type GraphNode, type IntendedEdge, type GraphGroup, type GraphGroupMember, type Unresolved,
  type UnresolvedCode, type GraphOptions, type RelationGraph, type BuildRelationGraphArgs, type EdgeResult, type EdgeEvaluation,
  type GraphEvalContext, type GraphViolation, type GraphExtraViolation, type AnyGraphViolation, isGraphExtra, type GraphEvaluation, type DiffReason, type QualityDiff, type RegistryEntry,
  type CandidateAnchor, type CandidateAnchorGenerator, type GroupMoveSet, type GroupTransform, type LayoutComparison, type LayoutObjective,
  type ObjectiveTerm, type PreservationPolicy,
  // AI-33 Phase 3 (M0 contract; objective / selector are stubs until agents A / B land).
  layoutObjectiveOf, compareLayouts, prepareObjective, OBJECTIVE_CONFIG, familyOf, selectLayout, poseHashOf, candidateIdOf,
  compareObjectiveKeys, comfortTiebreakEpsilonOf, type SelectLayoutOptions, type GraphMismatch, type SelectionResultWithGraphs, type ObjectiveEpsilonExt,
  type ObjectiveFamily, type ObjectiveDemotion, type ObjectiveKey, type ObjectiveCell, type ObjectiveBreakdown, type ObjectiveLevel,
  type ObjectiveRationale, type ObjectiveConfig, type CompletenessSpec, type CandidateInput, type ObjectiveContext, type PreparedObjective,
  type SelectionUnresolved, type RankedCandidate, type SelectionResult, type LockedSet,
  intentOutcomeOf, preferredStepM, TARGET_PROGRESS_M, DISTANCE_TOLERANCE_M, destinationOffsets, adaptiveDestinationOffsets, destinationCandidates, adaptiveDestinationCandidates, ROTATE_TOLERANCE_RAD, wrapAngle, type DestinationCandidate, evaluateDestination, type IntentMeasure, type IntentOutcome, type IntentStatus,
} from './graph';
export { blockedPoses, oppositeBlockedBy, wallBlockedBy, freeBesideSides, resolveOpeningSide, resolveBesideSide, resolveAgainstWall, type SlotRoom } from './graph/resolveSlots';
export { optimizeLayout, DEFAULT_SEARCH_BUDGET, type OptimizationRequest, type OptimizationResult, type SearchBudget, type SearchStats } from './search/optimizer';

export { DESIGN_KNOWLEDGE_V1, compileDesignKnowledge, type DesignKnowledgeVersion, type DesignKnowledgeInputs, type DesignRule,
  type DesignKnowledgeSource, type DesignThreshold } from './design-knowledge/catalog';
export { assessDesignKnowledge, type AssessmentContext, type AssessmentLimit, type DesignAssessment, type DesignAssessmentReport,
  type DesignAssessmentStatus, type DesignAssessmentTier, type DesignMeasurement, type DesignSuggestionEvidence } from './design-knowledge/assessment';

export { SPATIAL_KNOWLEDGE_V1, type SpatialFinding, type SpatialState, type SpatialRule } from './functional-zoning/knowledge';
export { analyzeFunctionalZoning, type FunctionalZoningInput, type FunctionalZoningOptions, type FunctionalZoningReport,
  type SpatialSuggestionEvidence } from './functional-zoning/analysis';
export { type FunctionalHierarchy, type ActivityZone, type FunctionalZoneGroup, type UseRegion } from './functional-zoning/hierarchy';
export { type CirculationOptions, type CirculationReport, type SpatialConnection, type RouteProbe } from './functional-zoning/circulation';
export * from './visual-composition';
export * from './preferences';
export * from './alternatives';

export { itemOpeningGap, openingGeo, nearOpening, reachesSill, blocksDoor, openingGap, type OpeningGeo } from './graph/openingTarget';
export { convexCorners, oppositeFeasible, wallBehindGapM } from './graph/placementKinds';
