export { VISUAL_KNOWLEDGE_V1, VISUAL_RULE_IDS, type VisualRuleId, type VisualDimension, type EvidenceStatus, type VisualConfidence, type VisualUnit } from './knowledge';
export {
  assessVisualComposition, spatialEvidenceOf, VisualCompositionCache,
  type VisualCompositionInput, type VisualCompositionReport, type VisualObservation, type VisualPreferences, type BalanceIntent, type SpatialEvidence, type CacheCounters,
} from './assessment';
export { appearanceOf, appearanceAvailability, type AppearanceInput, type AppearanceTags, type AppearanceObservationV2 } from './appearance';
export { describeObservation, type Explanation, type Measurement, type ObservationStatus, type ObservationReason } from './explanation';
export {
  compareCandidatesVisual, RANKED_DIMENSIONS,
  type ComparisonInput, type ComparisonOptions, type VisualComparisonResult, type CandidateProfile, type ComparisonOutcome, type ComparisonReason, type ComparisonExclusion,
} from './candidate-comparison';
export * from './v2';
