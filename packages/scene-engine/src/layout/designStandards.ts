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
 *   C1 TV distance     owner decision 2026-12-01 (D4, was open B4): screen-size-aware, see `tvViewingDistance`. The gate (focalDistance),
 *                      the living guard (livingFloorCheck floor, livingDesignerScore preferred), cohesion (focal) and the generator
 *                      (tvDistance cost: floor = soft band, preferred = zero-cost band, target = mid-band pull) all read it. Only the
 *                      flags-off solver keeps the legacy fixed 1.5-3.5 m band (`solverBandM`: VIEWING_BAND / viewGap), because there it
 *                      is a candidate heuristic (which wall can carry the TV, where a free TV stands) evaluated before the TV product
 *                      is known to the pair, not a quality judgement.
 *   C2 Coffee gap      preserved as nested tiers of one range: hard >= 0.30 (generated), floor 0.30-0.55, preferred 0.35-0.50 (generator +
 *                      guard), target 0.45 (solver), metric 0.3-0.6 (cohesion: drives the seat re-target keep, so it is not narrowed).
 *   C3 Rug oversize    consolidated to the generator (owner decision 2026-11-30): at most 0.5 m past the group on each side, so at most
 *                      2 x 0.5 per axis. rugCoversSeats used a stale 0.3 m per axis total (B1, report-only change).
 *   C4 Chair facing    two tiers: floor 30 deg as min(angle to table centre, angle to its table side's normal), preferred cos >= 0.95
 *                      against the side normal (generator). Owner decision 2026-12-01 (D5, was open B3): the API guard uses the same
 *                      measure as cohesion and the gate (`diningChairFacingRad` in diningMeasure.ts, one helper for all three).
 *   C5 Chair tuck      owner decision 2026-12-01 (D3): ONE measure everywhere, `dining.chairFrontOffsetM` (see there): the signed
 *                      offset of the chair's front-edge centre from the table edge of its side (negative = under the table top).
 *                      Solver default, generator pose, gate, guard and cohesion all use it; the pose target is partially tucked
 *                      when the furniture geometry permits (`diningChairFrontTargetM`), else pulled out (the old generator pose).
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
    /**
     * Owner decision 2026-12-01 (D4): the seat-to-TV distance (seat front-edge centre to the TV unit / screen front) in screen
     * diagonals, see `tvViewingDistance`. diagonal = screen width / widthPerDiagonal (16:9); unknown screen: defaultDiagonalM (55");
     * a TV unit without a TV carries a screen of unit width / unitWidthPerScreen. targetSlope: generator cost per diagonal off target.
     */
    distanceInDiagonals: { floor: [1.2, 3.5], preferred: [1.5, 2.5], target: 2.0, targetSlope: 1.5, widthPerDiagonal: 0.87, defaultDiagonalM: 1.4, unitWidthPerScreen: 1.5 },
    /** Absolute bounds of the floor ends (tiny / huge screens): floor min within floorMin, floor max within floorMax. */
    distanceClampM: { floorMin: [1.5, 2.0], floorMax: [3.0, 5.0] },
    /** Legacy fixed band of the flags-off solver only (VIEWING_BAND, PAIR_OFFSETS.viewGap; see C1). Not a quality limit. */
    solverBandM: { floor: [1.5, 3.5], target: 2.0, toleranceM: 0.1 },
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
    /**
     * Owner decision 2026-12-01 (D3): the ONE chair-to-table measure (solver, generator, gate, guard, cohesion). The signed offset of
     * the chair's front-edge centre from the table edge of the chair's side, along that side's outward normal: positive = a gap in
     * front of the chair, negative = the front edge that far under the table top.
     *   tuckedTarget     default pose when the geometry permits (`diningTuckLimitM` > 0): neatly, partially tucked (8 cm under).
     *   pulledOutTarget  the fallback pose and the seated reference pose of the pull-out clearance (the former generator gap 0.06).
     *   preferredMax     cost-free up to here (pulled out stays a supported alternative); beyond it: comfort / generator cost.
     *   floorMax         membership and floor: a chair further out is not at its table.
     * The allowed band is [-diningTuckLimitM, preferredMax]; tucking deeper than the limit is a comfort defect (not a floor one: the
     * validator's "chair centre outside the table top" rule is the geometric limit and stays in force).
     */
    chairFrontOffsetM: { tuckedTarget: -0.08, pulledOutTarget: 0.06, preferredMax: 0.12, floorMax: 0.30 },
    /**
     * Owner decision 2026-12-01 (D3): when the furniture geometry permits a tuck (`diningTuckLimitM`). Only catalogue data exists
     * (width / depth / height, kinds); seat, arm and apron heights and the leg positions are unknown, so the rule is conservative:
     *   minTableHeightM    the table is at dining / desk height (a coffee or side table never takes a chair seat);
     *   maxDepthFraction   at most this share of the chair depth goes under (arms / apron unknown);
     *   seatCentreMarginM  the chair centre stays this far outside the table edge (validator seat-centre rule, backrest clear);
     *   legInsetM          the chair's whole width lies at least this far inside the side's ends: leg positions are unknown, so the chair
     *                      must at least clear a corner leg of a typical 4-6 cm section (a chair reaching the table end is pulled out).
     *                      PROVISIONAL (Phase 3 owner decision 4, 2026-12-02): a judgement value, not a design standard; it stays until
     *                      the catalogue carries leg / armrest / apron data. While those are unknown the conservative pulled-out pose
     *                      (chairFrontOffsetM.pulledOutTarget) remains an alternative in the generator and the solver whenever the tucked
     *                      pose is rejected (diningArchetypes / solve tests "pulled-out fallback");
     *   overTuckToleranceM measuring slack before a deeper tuck counts as a defect.
     */
    tuck: { minTableHeightM: 0.65, maxDepthFraction: 0.3, seatCentreMarginM: 0.05, legInsetM: 0.05, overTuckToleranceM: 0.02 },
    seatToleranceM: 0.1,
    /** Chair facing: min(angle to the table centre, angle to its side normal). preferredMinCos is the generator's `toward` test. */
    chairFacing: { floorDeg: 30, preferredMinCos: 0.95 },
    /**
     * Clear length behind the chair to pull it out to a seated position, measured from the chair's back edge AT THE SEATED REFERENCE
     * POSE (front edge at chairFrontOffsetM.pulledOutTarget): a tucked chair also needs its travel back to that pose clear, so the
     * table-edge-to-wall requirement is the same for a tucked and a pulled-out chair (owner decision 2026-12-01, D3).
     */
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
  /** AI-33 Phase 2 (relation graph, shadow only; graph-only templates, design 2.4). */
  reading: {
    /** A reading lamp within reach of its reading seat (footprint edge gap): one hard walkway (circulation.walkwayM.hard). */
    lampReachM: 0.6,
  },
  targeted: {
    /** "Next to" in a targeted move (footprint edge gap): one hard walkway; anything farther has a walkway between the two items. */
    nextToMaxGapM: 0.6,
    /**
     * S1.2 (owner decision): how far a VAGUE comparative or directional request moves, in metres of footprint-gap progress ("closer",
     * "farther") or of displacement ("a bit to the left"), keyed by the clause's `amount` (absent = `default`). PROVISIONAL preference
     * targets, NOT hard minimums: the request is met at TARGET_PROGRESS_M (5 mm) of progress; the selector merely prefers the candidate
     * whose achieved movement is closest to the target, after restrictions, completeness and the floor, before comfort. Explicit numeric
     * requests ("10 cm", "1.5 m away") never use these values.
     */
    comparativeStepM: { slight: 0.05, little: 0.10, default: 0.20, significant: 0.30 },
    /** An achieved movement below this share of the preferred target is reported `reduced` (the request is still met). */
    reducedBelowShare: 0.8,
  },
} as const);
export type DesignStandards = typeof DESIGN_STANDARDS;

/**
 * The screen width (m) a TV focal carries: the TV product's width, else a TV unit's width / unitWidthPerScreen (the generator's long-
 * standing assumption), else undefined (unknown: `tvViewingDistance` then uses the default 55" diagonal).
 */
export function tvScreenWidthM(tvWidthM: number | undefined, unitWidthM?: number): number | undefined {
  if (tvWidthM && tvWidthM > 0) return tvWidthM;
  return unitWidthM && unitWidthM > 0 ? unitWidthM / DESIGN_STANDARDS.tvViewing.distanceInDiagonals.unitWidthPerScreen : undefined;
}

export interface TvViewingDistance {
  diagonalM: number;
  /** Minimum functional requirement (absolute gate). Never clipped by the room. */
  floor: Range;
  /** Comfort band (zero cost), inside the floor; clipped to the available depth when the room is shallower than it. */
  preferred: Range;
  /** The ideal distance, inside `preferred`. */
  target: number;
  /** True when `preferred` was clipped to `availableDepthM`. */
  clipped: boolean;
}

/**
 * Owner decision 2026-12-01 (D4): the seat-to-TV distance band of a screen `screenWidthM` wide (seat front-edge centre to the screen /
 * TV unit front), optionally in a room that offers at most `availableDepthM` of it.
 *
 * Basis: the horizontal field of view the screen fills (16:9, width = 0.87 x diagonal D; angle = 2 atan(0.435 D / distance)):
 *   floor      1.2 D .. 3.5 D  ~ 40 .. 14 deg. Closer than 1.2 D the screen exceeds THX's 40 deg maximum (eyes and head have to scan);
 *              beyond 3.5 D it fills under 14 deg and detail is lost. Absolute bounds: the floor minimum stays within 1.5-2.0 m (1.5 m is
 *              the former universal minimum, so a small screen is never judged weaker than before; a huge one never demands more than
 *              2 m) and the floor maximum within 3.0-5.0 m (a small screen is not "watchable" from across a big room; no TV beyond 5 m).
 *   preferred  1.5 D .. 2.5 D  ~ 32 .. 20 deg (the generator's long-standing band; SMPTE's 30 deg reference lies at 1.63 D), inside
 *              the floor.
 *   target     2.0 D (~24.5 deg), inside preferred.
 * When the room cannot fit the preferred band (`availableDepthM` below its upper end) the preferred band is clipped to the available
 * depth, never below the floor minimum; the floor itself stays (a room too shallow for the floor still fails it).
 *
 * | screen | D (m) | floor (m)   | preferred (m) | target | old universal floor / guard comfort |
 * | 32"    | 0.81  | 1.50-3.00   | 1.50-2.03     | 1.63   | 1.5-3.5 / 1.8-3.5 |
 * | 43"    | 1.09  | 1.50-3.82   | 1.64-2.73     | 2.18   |                   |
 * | 55"    | 1.40  | 1.68-4.89   | 2.10-3.49     | 2.79   |                   |
 * | 65"    | 1.65  | 1.98-5.00   | 2.48-4.13     | 3.30   |                   |
 * | 75"    | 1.91  | 2.00-5.00   | 2.86-4.76     | 3.81   |                   |
 * | 85"    | 2.16  | 2.00-5.00   | 3.24-5.00     | 4.32   |                   |
 */
export function tvViewingDistance(screenWidthM?: number, availableDepthM?: number): TvViewingDistance {
  const t = DESIGN_STANDARDS.tvViewing.distanceInDiagonals, c = DESIGN_STANDARDS.tvViewing.distanceClampM;
  const clamp = (v: number, [lo, hi]: Range) => Math.min(hi, Math.max(lo, v));
  const diagonalM = screenWidthM && screenWidthM > 0 ? screenWidthM / t.widthPerDiagonal : t.defaultDiagonalM;
  const floor: Range = [clamp(t.floor[0] * diagonalM, c.floorMin), clamp(t.floor[1] * diagonalM, c.floorMax)];
  let lo = clamp(t.preferred[0] * diagonalM, floor), hi = clamp(t.preferred[1] * diagonalM, floor), clipped = false;
  if (availableDepthM !== undefined && Number.isFinite(availableDepthM) && availableDepthM < hi) {
    hi = Math.max(floor[0], availableDepthM);
    lo = Math.min(lo, hi);
    clipped = true;
  }
  return { diagonalM, floor, preferred: [lo, hi], target: clamp(t.target * diagonalM, [lo, hi]), clipped };
}

export interface ChairTuckGeometry {
  /** Validator kinds permit a tuck at all: the seat is a 'chair' and the target a 'table' (`productKind`). */
  tucks: boolean;
  chairDepthM: number;
  tableHeightM: number;
  /**
   * Side half-length minus (|chair centre along the side| + chair half width): how far the chair's width stays inside the side's ends.
   * Undefined when the position along the side is not known yet (then only the depth / height bounds apply).
   */
  lateralSlackM?: number;
}

/** Owner decision 2026-12-01 (D3): how deep (m, >= 0) the chair front may go under the table top; 0 = no tuck (see `dining.tuck`). */
export function diningTuckLimitM(g: ChairTuckGeometry): number {
  const k = DESIGN_STANDARDS.dining.tuck;
  if (!g.tucks || g.tableHeightM < k.minTableHeightM - 1e-9) return 0;
  if (g.lateralSlackM !== undefined && g.lateralSlackM < k.legInsetM - 1e-9) return 0;
  return Math.max(0, Math.min(k.maxDepthFraction * g.chairDepthM, g.chairDepthM / 2 - k.seatCentreMarginM));
}

/** Owner decision 2026-12-01 (D3): the default chair pose as a `chairFrontOffsetM` value: partially tucked when permitted, else pulled out. */
export function diningChairFrontTargetM(g: ChairTuckGeometry): number {
  const limit = diningTuckLimitM(g), o = DESIGN_STANDARDS.dining.chairFrontOffsetM;
  return limit > 0 ? Math.max(o.tuckedTarget, -limit) : o.pulledOutTarget;
}

/** The travel (m) from a chair at front offset `offsetM` back to the seated reference pose; the pull-out strip starts behind it. */
export function diningPulloutTravelM(offsetM: number): number {
  return Math.max(0, DESIGN_STANDARDS.dining.chairFrontOffsetM.pulledOutTarget - offsetM);
}
