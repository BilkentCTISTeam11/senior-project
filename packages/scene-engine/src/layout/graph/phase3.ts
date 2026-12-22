/**
 * AI-33 Phase 2 (design section 6) and Phase 3 M0 (design phase3/design.md section 2.4): the Phase 3/4 interfaces, TYPES ONLY. They live
 * in the frozen contract (./types.ts) and are re-exported here so the Phase 3 objective / selector / API pool import one stable module.
 */
export type {
  CandidateAnchor, CandidateAnchorGenerator, GroupMoveSet, GroupTransform, LayoutComparison, LayoutObjective, LockedSet, ObjectiveTerm,
  PreservationPolicy,
  // Phase 3 M0 additions.
  CandidateInput, CompletenessSpec, ObjectiveBreakdown, ObjectiveCell, ObjectiveConfig, ObjectiveContext, ObjectiveDemotion,
  ObjectiveFamily, ObjectiveKey, ObjectiveLevel, ObjectiveRationale, PreparedObjective, RankedCandidate, SelectionResult,
  SelectionUnresolved,
} from './types';
