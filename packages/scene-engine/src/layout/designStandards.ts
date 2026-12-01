/**
 * AI-32 Phase 1 (design D1): the single source of the design numbers that the solver defaults, the group generators, the rules, the
 * metrics and the API gates share. Leaf module: it imports nothing, so every layout module (and apps/api through @keyif/scene-engine)
 * may import it without a cycle. Distances in metres, angles in degrees (convert with `degToRad`). Changing a number here changes
 * behaviour: `designStandards.test.ts` pins every value and checks that each migrated module still exports the same number.
 *
 * Tiers (the same rule often has several numbers; they are tiers of one rule, not copies):
 *   hard       geometric / feasibility limit: a generated candidate breaking it is never produced.
 *   floor      minimum functional requirement: a committed layout must pass it (absolute gate).
 *   preferred  zero-cost band, comfort walkway: inside it nothing is charged, outside it costs points.
 *   target     one ideal value, used as a default pose (solver offsets, generator mid-band).
 *   metric     legacy diagnostic band that feeds a keep decision (cohesion, seat re-target). Kept as is so that no decision changes.
 *
 * Why differing numbers stay distinct (design D1 section 3; "consolidated" = one number, every copy now imports it):
 *   C1 TV distance     preserved as tiers: floor 1.5-3.5 m (living floor, solver VIEWING_BAND, cohesion), preferred 1.8-3.5 m (guard
 *                      comfort), generator band in TV diagonals (1.5-2.5 x d, soft 1.2-3.5 x d). The diagonal band can leave the metre
 *                      floor for TVs wider than 1.218 m or narrower than 0.87 m; clipping the generator is open decision B4. Only the
 *                      new gate's comfort tier uses the clipped band (`tvPreferredDistanceM`).
 *   C2 Coffee gap      preserved as nested tiers of one range: hard >= 0.30 (generated), floor 0.30-0.55, preferred 0.35-0.50 (generator +
 *                      guard), target 0.45 (solver), metric 0.3-0.6 (cohesion: drives the seat re-target keep, so it is not narrowed).
 *   C3 Rug oversize    consolidated to the generator (owner decision 2026-11-30): at most 0.5 m past the group on each side, so at most
 *                      2 x 0.5 per axis. rugCoversSeats used a stale 0.3 m per axis total (B1, report-only change).
 *   C4 Chair facing    two tiers: floor 30 deg as min(angle to table centre, angle to side normal) (cohesion / new gate); preferred
 *                      cos >= 0.95 against the side normal (generator). The API guard keeps its centre-only angle (open decision B3).
 *   C5 Chair tuck      preserved: three different measures. Generator 0.06 m and guard 0.30 m are EDGE gaps (target / floorMax); the
 *                      solver's 0.1 m is the chair CENTRE outside the table edge (tucked). Unifying them changes every flag-off dining
 *                      layout (owner decision, not Phase 1).
 *   C6 Zone separation number consolidated (0.9 m preferred), populations preserved: generators measure solids only, the API guard
 *                      and joint zoning include the living rug. Chat place keeps its own 0.45 m (raising it rejects accepted layouts).
 *   C7 Walkway         consolidated: hard 0.6, comfort 0.8, generous 0.9 and the ladder 0.9/0.8/0.7/0.6. validation.ts (a lower
 *                      layer) keeps its literal, guarded by a parity test.
 *   C8 Viewing angle   consolidated: 30 (tv floor) / 60 (conversation, seat faces away) / 90 (turned away).
 *   C9 Nightstand gap  preserved as tiers: target 0.05 (solver), preferredMax 0.10 (bedroom cost), metric 0.15 (cohesion).
 *   C10 Wall contact   consolidated 0.12 (quality); snap.ts (lower layer) keeps its literal, guarded by a parity test.
 */
export type Range = readonly [min: number, max: number];
export interface TieredRange {
  readonly hard?: Range;
  readonly floor?: Range;
  readonly preferred?: Range;
  readonly target?: number;
  readonly metric?: Range;
}

/** Bit-identical to the existing `(deg * Math.PI) / 180` expressions (same operation order). */
export const degToRad = (deg: number): number => (deg * Math.PI) / 180;

const deepFreeze = <T>(o: T): T => {
  for (const v of Object.values(o as object)) if (v && typeof v === 'object') deepFreeze(v);
  return Object.freeze(o);
};

export const DESIGN_STANDARDS = deepFreeze({
  tvViewing: {
    /** Seat front-edge centre (or seat edge gap) to the TV unit front. floor = LIVING_FLOOR_LIMITS / VIEWING_BAND / COHESION focal. */
    distanceM: { floor: [1.5, 3.5], preferred: [1.8, 3.5], target: 2.0, toleranceM: 0.1 },
    /** Generator band in TV diagonals (diagonal = width / widthPerDiagonal; unknown TV: defaultDiagonalM). */
    distanceInDiagonals: { preferred: [1.5, 2.5], soft: [1.2, 3.5], target: 2.0, targetSlope: 1.5, widthPerDiagonal: 0.87, defaultDiagonalM: 1.4 },
    /** Fireplace / bare wall focal (generator). */
    nonTvDistanceM: { preferred: [2.0, 3.0], soft: [1.6, 3.6] },
    angleDeg: {
      /** tv intent: the viewing seat within this of the screen (floor + generator hard + solver F1 + allSeatsView free). */
      floor: 30,
      /** conversation intent: the main seat within this (generator hard). Also the allSeatsView cap. */
      conversationFloor: 60,
      /** A seat turned more than this from both its table and its focal is not part of a designed group (generator hard). */
      facesAwayDeg: 60,
      /** Armchair comfortable view (flag aimArmchairs). */
      armchairFree: 20,
      /** Solver: a non-TV target is "turned away" beyond this. */
      turnedAway: 90,
    },
    /** Coffee table to TV unit front (generator): hard minimum and cost-free from. Seat to TV unit air. */
    tableToUnitM: { hardMin: 0.35, preferredMin: 0.6 },
    seatToUnitMinM: 0.5,
    /** Gate only (new): an ungrouped floor item at least this tall crossing the sight line blocks it. Items of another group always do. */
    sightLineBlockerMinHeightM: 1.0,
    /** rules/tv.ts (shadow): screen-centre height band, unit width as a multiple of the TV width, and the unit's minimum extra width. */
    screenCentreHeightM: [1.0, 1.2],
    unitWidthRatio: [1.3, 1.8],
    unitMinSlackM: 0.2,
  },
  coffeeTable: {
    /** Seat-to-coffee footprint (edge) gap. */
    gapM: { hard: [0.30, Number.POSITIVE_INFINITY], floor: [0.30, 0.55], preferred: [0.35, 0.50], target: 0.45, metric: [0.3, 0.6] },
    existingHardMinM: 0.25,
    comfortMinM: 0.40,
    comfortTargetM: 0.42,
    compactTargetM: 0.425,
    /** Generator: groups wider than this keep a flatter cost. */
    wideGapM: 0.9,
    /** Guard: coffee centre off the sofa axis before it costs. */
    lateralFreeM: 0.2,
    /** Cohesion: an armchair belongs to the coffee table within this reach and angle (metric, feeds the re-target keep). */
    armchairMetric: { reachM: 2.5, angleDeg: 45 },
  },
  rug: {
    /** Owner decision 2026-11-30: a rug reaches at most this past the group footprint on each side (so at most 2x per axis). */
    pastGroupPerSideM: 0.5,
    onSeatMaxM: 0.35,
    frontLegLateral: 0.35,
    frontLegInsetM: 0.1,
    /** Solver default seating rug: reach past the coffee table. */
    solverMarginM: 0.1,
    /** rugCoversSeats advised-size margin around the front-leg box. */
    advisedMarginM: 0.3,
    diningMarginM: 0.6,
    coverage: { metric: { coffeeShare: 0.8, sofaShare: 0.15 } },
  },
  dining: {
    /** Chair front to table edge (edge gap). target = generator pose; preferredMax = cost-free; floorMax = membership and floor. */
    chairEdgeGapM: { target: 0.06, preferredMax: 0.12, floorMax: 0.30 },
    /** Solver default: the chair CENTRE this far outside the table edge (tucked; a different measure from chairEdgeGapM). */
    tuckCentreOutsideEdgeM: 0.1,
    seatToleranceM: 0.1,
    /** Chair facing: min(angle to the table centre, angle to its side normal). preferredMinCos is the generator's `toward` test. */
    chairFacing: { floorDeg: 30, preferredMinCos: 0.95 },
    pulloutM: { hard: 0.6, preferred: 0.75, target: 0.9 },
    laneM: 0.6,
    seatPitchM: 0.6,
    chairSpacingExtraM: 0.08,
  },
  zones: {
    /**
     * Footprint gap between two functional groups. floor (new, gate only) = the hard walkway; preferred = the comfortable walkway kept
     * by the generators and joint zoning (solids-only in the generators, rug included in the API guard; populations are preserved).
     */
    separationM: { floor: 0.6, preferred: 0.9 },
    /** Chat place (place-mixed-dining.ts): table to living seats and their rugs. Legacy, kept distinct (see contradiction C6). */
    placeMinGapM: 0.45,
    kitchenRun: { diningFaceGapM: 0.9, livingFaceGapM: 1.0, diningCentreFromFaceM: 1.75 },
    loneSofaFrontMinM: 1.5,
  },
  circulation: {
    walkwayM: { hard: 0.6, comfort: 0.8, generous: 0.9 },
    /** Widest first; the last one is the hard minimum. */
    walkwayLadderM: [0.9, 0.8, 0.7, 0.6],
  },
  wall: {
    flushM: 0.02,
    contactM: 0.12,
    angleDeg: 10,
    sofaAgainstMaxM: 0.2,
    sofaFloatMinM: 0.9,
    loneBackMaxM: 0.05,
    loneWallAirM: 0.02,
    seatEndClearM: 0.3,
    windowFrontM: 0.4,
  },
  alignment: { axisSnapDeg: 15, orientationDeg: 10 },
  bed: {
    /**
     * Free strip beside the foot half of the bed. The strip actually tested is `stripWidthM` wide: width minus toleranceM per side,
     * written out because 0.6 - 2 x 0.02 is not exactly 0.56 in floating point.
     */
    sideAccessM: { width: 0.6, length: 0.9, toleranceM: 0.02, stripWidthM: 0.56 },
    nightstandGapM: { target: 0.05, preferredMax: 0.10, metric: [0, 0.15] },
    nightstandHeadMetricM: 0.3,
    wardrobeFrontMinM: 0.6,
  },
} as const);
export type DesignStandards = typeof DESIGN_STANDARDS;

/** The comfort viewing band of a TV of `widthM` in metres: the diagonal band clipped to the metre floor (gate comfort tier only). */
export function tvPreferredDistanceM(widthM: number | undefined): Range {
  const t = DESIGN_STANDARDS.tvViewing, d = widthM ? widthM / t.distanceInDiagonals.widthPerDiagonal : t.distanceInDiagonals.defaultDiagonalM;
  const lo = Math.max(t.distanceM.floor[0], t.distanceInDiagonals.preferred[0] * d), hi = Math.min(t.distanceM.floor[1], t.distanceInDiagonals.preferred[1] * d);
  return lo <= hi ? [lo, hi] : [t.distanceM.floor[0], t.distanceM.floor[1]];
}
