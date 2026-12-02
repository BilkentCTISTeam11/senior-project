/**
 * AI-33 Phase 2 (design section 6): the Phase 3/4 interfaces, TYPES ONLY. Nothing in Phase 2 produces or consumes them; they live in the
 * frozen contract (./types.ts) and are re-exported here so a Phase 3 candidate generator / objective can import one stable module.
 */
export type {
  CandidateAnchor, CandidateAnchorGenerator, GroupMoveSet, GroupTransform, LayoutComparison, LayoutObjective, LockedSet, ObjectiveTerm,
  PreservationPolicy,
} from './types';
