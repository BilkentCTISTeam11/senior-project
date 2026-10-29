/** Provisional scan guidance thresholds; tune after the owner's first real v2 scan. */
export const hintThresholds = {
  stairsLevelChangeMaxHeight: 0.6,
  stairsBelowFloorMaxTop: 0.05,
  openPlanMinSections: 2,
  openPlanMinArea: 40,
  wideWindowMinWidth: 2.4,
  lowConfidenceOpeningsMinCount: 1,
  bulkheadCeilingGap: 0.15,
  bulkheadMinBottom: 1.8,
  bulkheadMaxHeight: 0.8,
  instructionMinSeconds: 3,
} as const;
