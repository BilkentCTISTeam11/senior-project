export { VISUAL_KNOWLEDGE_V2, VISUAL_V2_MEASURE_IDS, type MeasureId, type MeasureDef, type MeasureOrientation, type MeasureTier, type MeasureUnit } from './knowledge-v2';
export {
  assessV2Stage1, assessV2Stage2, VisualV2Cache, type V2Report, type V2Measure, type V2Input, type V2Unavailable, type MeasureBasis, type V2Counters as V2CacheCounters,
} from './assessment-v2';
export type { FocalDeclaration, FocalKind, SymmetryDeclaration, ResolvedFocal } from './measures-v2';
export { profileComparisonOf, NEUTRAL_PROFILE, type ProfileComparison, type PreferenceEntry, type DroppedMeasure, type ProfileOptions } from './profile-comparison';
export {
  compareCandidatesV2, type CompareV2Input, type V2ComparisonResult, type V2Budget, type V2ComparisonCounters, type V2Outcome, type V2Reason, type V2Exclusion,
  type DimensionComparison, type CandidateMeasures,
} from './ranking';
export { describeMeasure, describeV2Measures, SYMMETRY_APPLICABILITY, type V2Line } from './explanation-v2';
export { v2Comparator, v2Measurements, buildV2Suggestion, type BridgeContext, type V2MeasurementSet, type V2SuggestionResult } from './alternatives-bridge';
