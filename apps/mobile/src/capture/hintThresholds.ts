/** Provisional scan guidance thresholds; tune after the owner's first real v2 scan. */
export const hintThresholds = {
  stairsLevelChangeMaxHeight: 0.6,
  stairsBelowFloorMaxTop: 0.05,
  openPlanMinSections: 2,
  openPlanMinArea: 40,
  wideWindowMinWidth: 2.4,
  lowConfidenceOpeningsMinCount: 1,
  /** P3-2f §4: first guesses from P3-1 (Q8); run 2 may adjust them. */
  wideOpeningReviewMinWidth: 1.5,
  adjacentOpeningMaxGap: 0.3,
  bulkheadCeilingGap: 0.15,
  bulkheadMinBottom: 1.8,
  bulkheadMaxHeight: 0.8,
  instructionMinSeconds: 3,
} as const;
