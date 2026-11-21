#if DEBUG
import Foundation

// LV-2b: the floor extractor of docs/tasks/mobile/LV-2-floor-extractor.md (sections 4, 4.1, 5) in Swift, DEBUG only (LV-2c moves it out
// of DEBUG with the sampler). A port of apps/mobile/scripts/lv1/lv2_floor.py (the reference): the same algorithm in the same order with
// the same named constants (`LevelFloorK`, compared with the module's own values by the parity test). Foundation only, pure: no clock, no
// I/O, no logging. Numbers, booleans, enums and polygons only (CON-12): the result is the `architecture` block as a JSON-compatible
// dictionary (nil values are NSNull). Every threshold is PROVISIONAL (calibrated in LV-1 on real scans).
//
// Input: the processed level grid as plain cell rows (`LevelFloorCell`: what the serialized grid gives the Python reader: Int mm medians
// and MADs relative to the processed floor, the LV-1c mode entries), the session -> processed transform, the floor polygon, walls and
// RoomPlan objects in the processed frame, the alignment report and the sampling numbers. Cells are never resampled or rotated.

// Constants: generated from lv2_floor.CONSTANT_NAMES (all Double). Re-tuning is a change of lv2_floor.py first.
enum LevelFloorK {
  static let cellMinCount: Double = 3.0
  static let cellMadMaxMm: Double = 15.0
  static let modeMinScaled: Double = 3.0
  static let bandMm: Double = 1200.0
  static let polyGrowM: Double = 0.1
  static let kdeSigmaMm: Double = 10.0
  static let kdeWeightCap: Double = 24.0
  static let levelMinCells: Double = 100.0
  static let levelSepMinMm: Double = 30.0
  static let levelSepNoiseK: Double = 3.0
  static let levelJoinMm: Double = 25.0
  static let levelJoinNoiseK: Double = 3.0
  static let levelValleyRatio: Double = 0.85
  static let noiseDiffCapMm: Double = 60.0
  static let noiseMinPairs: Double = 30.0
  static let noiseFloorMm: Double = 2.0
  static let noiseEdgeMargin: Double = 3.0
  static let baseMinAreaM2: Double = 1.0
  static let baseMinShare: Double = 0.1
  static let deltaWindowM: Double = 0.5
  static let mixedCellArea: Double = 0.5
  static let regionMinCells: Double = 100.0
  static let holeFillMaxCells: Double = 100.0
  static let rampMinCells: Double = 16.0
  static let rampMinBandCells: Double = 4.0
  static let rampMinCorr: Double = 0.85
  static let rampMinSpanShare: Double = 0.5
  static let rampTouchCells: Double = 3.0
  static let rampFootExcl: Double = 5.0
  static let belowNoiseK: Double = 2.0
  static let belowMinMm: Double = 8.0
  static let belowMinCells: Double = 12.0
  static let belowExclCells: Double = 2.0
  static let simplifyM: Double = 0.05
  static let snapDistM: Double = 0.075
  static let snapAngleDeg: Double = 10.0
  static let wallContactM: Double = 0.1
  static let edgeMinLenM: Double = 0.3
  static let edgeInlierM: Double = 0.1
  static let edgeGapM: Double = 1.0
  static let edgeAngleStepDeg: Double = 2.0
  static let edgeMaxPoints: Double = 2400.0
  static let edgeMaxLines: Double = 24.0
  static let edgeDupM: Double = 0.12
  static let edgeMinPoints: Double = 6.0
  static let edgeMinObserved: Double = 0.3
  static let edgeEndReachM: Double = 0.25
  static let edgePointWindow: Double = 1.0
  static let edgeBandDupM: Double = 0.35
  static let edgeBandDupAngleDeg: Double = 20.0
  static let coverageLevelTolMm: Double = 50.0
  static let edgeCoverM: Double = 0.1
  static let edgeShadowCells: Double = 8.0
  static let edgeObservedMin: Double = 0.7
  static let edgeExtMaxM: Double = 1.5
  static let edgeExtSideM: Double = 0.3
  static let edgeExtContraM: Double = 0.3
  static let edgeExtFillDepthM: Double = 0.5
  static let edgeMergeGapM: Double = 1.5
  static let edgeExtKeepObserved: Double = 0.5
  static let snapAxisDeg: Double = 12.0
  static let snapAxisMinDeg: Double = 0.5
  static let snapFaceDeg: Double = 3.0
  static let snapReachM: Double = 1.2
  static let snapOffsetM: Double = 0.6
  static let snapShiftMaxM: Double = 0.5
  static let faceMinM: Double = 0.5
  static let stubOnLineM: Double = 0.05
  static let obstacleEndTolM: Double = 0.05
  static let treadOverlapMin: Double = 0.15
  static let treadTopTolM: Double = 0.15
  static let boxFlatObservedMin: Double = 0.6
  static let boxFlatElevM: Double = 0.03
  static let pitMinShare: Double = 0.3
  static let pitMinAreaM2: Double = 3.0
  static let maxPlausibleRaisedM: Double = 0.4
  static let tooHighM: Double = 0.6
  static let narrowWidthM: Double = 1.0
  static let wallTouchMinLenM: Double = 0.6
  static let stairGapM: Double = 0.3
  static let reachMaxRiserM: Double = 0.45
  static let reachTouchCells: Double = 2.0
  static let lowObjectOverlap: Double = 0.5
  static let lowFloorBeneath: Double = 0.2
  static let lowCoverage: Double = 0.5
  static let lowSeatAreaM2: Double = 1.0
  static let lowSeatLoM: Double = 0.3
  static let lowSeatHiM: Double = 0.6
  static let freeStandingContact: Double = 0.05
  static let highCoverage: Double = 0.8
  static let highMadM: Double = 0.01
  static let highWallContact: Double = 0.2
  static let unknownMinCells: Double = 200.0
  static let boxMaxHeightM: Double = 0.5
  static let stairRunMin: Double = 3.0
  static let stairRiseLo: Double = 0.1
  static let stairRiseHi: Double = 0.25
  static let stairTreadMaxM2: Double = 0.8
  static let maxLevels: Double = 6.0
  static let maxRegions: Double = 8.0
  static let maxVerts: Double = 64.0
  static let maxHoles: Double = 4.0
  static let maxHoleVerts: Double = 32.0
  static let maxEdges: Double = 8.0
  static let maxRamps: Double = 4.0
  static let maxRampVerts: Double = 32.0
  static let maxUnknown: Double = 8.0
  static let maxUnknownVerts: Double = 32.0
  static let maxBoxes: Double = 12.0
  static let maxBlockBytes: Double = 65536.0
  static let gRPeakMaxM: Double = 0.03
  static let gRMadMaxM: Double = 0.03
  static let gRMatchedMin: Double = 0.5
  static let alignMinWallPoints: Double = 200.0
  static let alignInlierPeakMaxM: Double = 0.05
  static let alignInlierMadMaxM: Double = 0.04
  static let alignMinPointShare: Double = 0.6
  static let alignMedianPeakMaxM: Double = 0.03
  static let alignNormalSpanMinDeg: Double = 60.0
  static let alignAliasTolM: Double = 0.15
  static let alignAliasMinOffsetM: Double = 0.5
  static let alignAliasAngleDeg: Double = 20.0
  static let alignAliasMinOverlapM: Double = 0.2
}
/// The constants of lv2_floor.py by their Python names (the parity test compares them with the module's own values).
let levelFloorConstants: [String: Double] = [
    "CELL_MIN_COUNT": Double(LevelFloorK.cellMinCount),
    "CELL_MAD_MAX_MM": Double(LevelFloorK.cellMadMaxMm),
    "MODE_MIN_SCALED": Double(LevelFloorK.modeMinScaled),
    "BAND_MM": Double(LevelFloorK.bandMm),
    "POLY_GROW_M": Double(LevelFloorK.polyGrowM),
    "KDE_SIGMA_MM": Double(LevelFloorK.kdeSigmaMm),
    "KDE_WEIGHT_CAP": Double(LevelFloorK.kdeWeightCap),
    "LEVEL_MIN_CELLS": Double(LevelFloorK.levelMinCells),
    "LEVEL_SEP_MIN_MM": Double(LevelFloorK.levelSepMinMm),
    "LEVEL_SEP_NOISE_K": Double(LevelFloorK.levelSepNoiseK),
    "LEVEL_JOIN_MM": Double(LevelFloorK.levelJoinMm),
    "LEVEL_JOIN_NOISE_K": Double(LevelFloorK.levelJoinNoiseK),
    "LEVEL_VALLEY_RATIO": Double(LevelFloorK.levelValleyRatio),
    "NOISE_DIFF_CAP_MM": Double(LevelFloorK.noiseDiffCapMm),
    "NOISE_MIN_PAIRS": Double(LevelFloorK.noiseMinPairs),
    "NOISE_FLOOR_MM": Double(LevelFloorK.noiseFloorMm),
    "NOISE_EDGE_MARGIN": Double(LevelFloorK.noiseEdgeMargin),
    "BASE_MIN_AREA_M2": Double(LevelFloorK.baseMinAreaM2),
    "BASE_MIN_SHARE": Double(LevelFloorK.baseMinShare),
    "DELTA_WINDOW_M": Double(LevelFloorK.deltaWindowM),
    "MIXED_CELL_AREA": Double(LevelFloorK.mixedCellArea),
    "REGION_MIN_CELLS": Double(LevelFloorK.regionMinCells),
    "HOLE_FILL_MAX_CELLS": Double(LevelFloorK.holeFillMaxCells),
    "RAMP_MIN_CELLS": Double(LevelFloorK.rampMinCells),
    "RAMP_MIN_BAND_CELLS": Double(LevelFloorK.rampMinBandCells),
    "RAMP_MIN_CORR": Double(LevelFloorK.rampMinCorr),
    "RAMP_MIN_SPAN_SHARE": Double(LevelFloorK.rampMinSpanShare),
    "RAMP_TOUCH_CELLS": Double(LevelFloorK.rampTouchCells),
    "RAMP_FOOT_EXCL": Double(LevelFloorK.rampFootExcl),
    "BELOW_NOISE_K": Double(LevelFloorK.belowNoiseK),
    "BELOW_MIN_MM": Double(LevelFloorK.belowMinMm),
    "BELOW_MIN_CELLS": Double(LevelFloorK.belowMinCells),
    "BELOW_EXCL_CELLS": Double(LevelFloorK.belowExclCells),
    "SIMPLIFY_M": Double(LevelFloorK.simplifyM),
    "SNAP_DIST_M": Double(LevelFloorK.snapDistM),
    "SNAP_ANGLE_DEG": Double(LevelFloorK.snapAngleDeg),
    "WALL_CONTACT_M": Double(LevelFloorK.wallContactM),
    "EDGE_MIN_LEN_M": Double(LevelFloorK.edgeMinLenM),
    "EDGE_INLIER_M": Double(LevelFloorK.edgeInlierM),
    "EDGE_GAP_M": Double(LevelFloorK.edgeGapM),
    "EDGE_ANGLE_STEP_DEG": Double(LevelFloorK.edgeAngleStepDeg),
    "EDGE_MAX_POINTS": Double(LevelFloorK.edgeMaxPoints),
    "EDGE_MAX_LINES": Double(LevelFloorK.edgeMaxLines),
    "EDGE_DUP_M": Double(LevelFloorK.edgeDupM),
    "EDGE_MIN_POINTS": Double(LevelFloorK.edgeMinPoints),
    "EDGE_MIN_OBSERVED": Double(LevelFloorK.edgeMinObserved),
    "EDGE_END_REACH_M": Double(LevelFloorK.edgeEndReachM),
    "EDGE_POINT_WINDOW": Double(LevelFloorK.edgePointWindow),
    "EDGE_BAND_DUP_M": Double(LevelFloorK.edgeBandDupM),
    "EDGE_BAND_DUP_ANGLE_DEG": Double(LevelFloorK.edgeBandDupAngleDeg),
    "COVERAGE_LEVEL_TOL_MM": Double(LevelFloorK.coverageLevelTolMm),
    "EDGE_COVER_M": Double(LevelFloorK.edgeCoverM),
    "EDGE_SHADOW_CELLS": Double(LevelFloorK.edgeShadowCells),
    "EDGE_OBSERVED_MIN": Double(LevelFloorK.edgeObservedMin),
    "EDGE_EXT_MAX_M": Double(LevelFloorK.edgeExtMaxM),
    "EDGE_EXT_SIDE_M": Double(LevelFloorK.edgeExtSideM),
    "EDGE_EXT_CONTRA_M": Double(LevelFloorK.edgeExtContraM),
    "EDGE_EXT_FILL_DEPTH_M": Double(LevelFloorK.edgeExtFillDepthM),
    "EDGE_MERGE_GAP_M": Double(LevelFloorK.edgeMergeGapM),
    "EDGE_EXT_KEEP_OBSERVED": Double(LevelFloorK.edgeExtKeepObserved),
    "SNAP_AXIS_DEG": Double(LevelFloorK.snapAxisDeg),
    "SNAP_AXIS_MIN_DEG": Double(LevelFloorK.snapAxisMinDeg),
    "SNAP_FACE_DEG": Double(LevelFloorK.snapFaceDeg),
    "SNAP_REACH_M": Double(LevelFloorK.snapReachM),
    "SNAP_OFFSET_M": Double(LevelFloorK.snapOffsetM),
    "SNAP_SHIFT_MAX_M": Double(LevelFloorK.snapShiftMaxM),
    "FACE_MIN_M": Double(LevelFloorK.faceMinM),
    "STUB_ON_LINE_M": Double(LevelFloorK.stubOnLineM),
    "OBSTACLE_END_TOL_M": Double(LevelFloorK.obstacleEndTolM),
    "TREAD_OVERLAP_MIN": Double(LevelFloorK.treadOverlapMin),
    "TREAD_TOP_TOL_M": Double(LevelFloorK.treadTopTolM),
    "BOX_FLAT_OBSERVED_MIN": Double(LevelFloorK.boxFlatObservedMin),
    "BOX_FLAT_ELEV_M": Double(LevelFloorK.boxFlatElevM),
    "PIT_MIN_SHARE": Double(LevelFloorK.pitMinShare),
    "PIT_MIN_AREA_M2": Double(LevelFloorK.pitMinAreaM2),
    "MAX_PLAUSIBLE_RAISED_M": Double(LevelFloorK.maxPlausibleRaisedM),
    "TOO_HIGH_M": Double(LevelFloorK.tooHighM),
    "NARROW_WIDTH_M": Double(LevelFloorK.narrowWidthM),
    "WALL_TOUCH_MIN_LEN_M": Double(LevelFloorK.wallTouchMinLenM),
    "STAIR_GAP_M": Double(LevelFloorK.stairGapM),
    "REACH_MAX_RISER_M": Double(LevelFloorK.reachMaxRiserM),
    "REACH_TOUCH_CELLS": Double(LevelFloorK.reachTouchCells),
    "LOW_OBJECT_OVERLAP": Double(LevelFloorK.lowObjectOverlap),
    "LOW_FLOOR_BENEATH": Double(LevelFloorK.lowFloorBeneath),
    "LOW_COVERAGE": Double(LevelFloorK.lowCoverage),
    "LOW_SEAT_AREA_M2": Double(LevelFloorK.lowSeatAreaM2),
    "LOW_SEAT_LO_M": Double(LevelFloorK.lowSeatLoM),
    "LOW_SEAT_HI_M": Double(LevelFloorK.lowSeatHiM),
    "FREE_STANDING_CONTACT": Double(LevelFloorK.freeStandingContact),
    "HIGH_COVERAGE": Double(LevelFloorK.highCoverage),
    "HIGH_MAD_M": Double(LevelFloorK.highMadM),
    "HIGH_WALL_CONTACT": Double(LevelFloorK.highWallContact),
    "UNKNOWN_MIN_CELLS": Double(LevelFloorK.unknownMinCells),
    "BOX_MAX_HEIGHT_M": Double(LevelFloorK.boxMaxHeightM),
    "STAIR_RUN_MIN": Double(LevelFloorK.stairRunMin),
    "STAIR_RISE_LO": Double(LevelFloorK.stairRiseLo),
    "STAIR_RISE_HI": Double(LevelFloorK.stairRiseHi),
    "STAIR_TREAD_MAX_M2": Double(LevelFloorK.stairTreadMaxM2),
    "MAX_LEVELS": Double(LevelFloorK.maxLevels),
    "MAX_REGIONS": Double(LevelFloorK.maxRegions),
    "MAX_VERTS": Double(LevelFloorK.maxVerts),
    "MAX_HOLES": Double(LevelFloorK.maxHoles),
    "MAX_HOLE_VERTS": Double(LevelFloorK.maxHoleVerts),
    "MAX_EDGES": Double(LevelFloorK.maxEdges),
    "MAX_RAMPS": Double(LevelFloorK.maxRamps),
    "MAX_RAMP_VERTS": Double(LevelFloorK.maxRampVerts),
    "MAX_UNKNOWN": Double(LevelFloorK.maxUnknown),
    "MAX_UNKNOWN_VERTS": Double(LevelFloorK.maxUnknownVerts),
    "MAX_BOXES": Double(LevelFloorK.maxBoxes),
    "MAX_BLOCK_BYTES": Double(LevelFloorK.maxBlockBytes),
    "G_R_PEAK_MAX_M": Double(LevelFloorK.gRPeakMaxM),
    "G_R_MAD_MAX_M": Double(LevelFloorK.gRMadMaxM),
    "G_R_MATCHED_MIN": Double(LevelFloorK.gRMatchedMin),
    "ALIGN_MIN_WALL_POINTS": Double(LevelFloorK.alignMinWallPoints),
    "ALIGN_INLIER_PEAK_MAX_M": Double(LevelFloorK.alignInlierPeakMaxM),
    "ALIGN_INLIER_MAD_MAX_M": Double(LevelFloorK.alignInlierMadMaxM),
    "ALIGN_MIN_POINT_SHARE": Double(LevelFloorK.alignMinPointShare),
    "ALIGN_MEDIAN_PEAK_MAX_M": Double(LevelFloorK.alignMedianPeakMaxM),
    "ALIGN_NORMAL_SPAN_MIN_DEG": Double(LevelFloorK.alignNormalSpanMinDeg),
    "ALIGN_ALIAS_TOL_M": Double(LevelFloorK.alignAliasTolM),
    "ALIGN_ALIAS_MIN_OFFSET_M": Double(LevelFloorK.alignAliasMinOffsetM),
    "ALIGN_ALIAS_ANGLE_DEG": Double(LevelFloorK.alignAliasAngleDeg),
    "ALIGN_ALIAS_MIN_OVERLAP_M": Double(LevelFloorK.alignAliasMinOverlapM),
]

// MARK: - Types

struct LevelFloorPoint: Equatable {
  var x: Double, z: Double
  init(_ x: Double, _ z: Double) { self.x = x; self.z = z }
}

/// An absolute cell index of the session lattice (or a lattice vertex), ordered like Python's (i, j) tuples.
struct LevelFloorKey: Hashable, Comparable {
  var i: Int, j: Int
  init(_ i: Int, _ j: Int) { self.i = i; self.j = j }
  static func < (a: LevelFloorKey, b: LevelFloorKey) -> Bool { a.i != b.i ? a.i < b.i : a.j < b.j }
}

/// (mm, MAD mm, n) of one mode of a mixed cell (LV-1c).
struct LevelFloorMode { var mm: Double, mad: Double, n: Double }

/// One grid cell as the extractor reads it: absolute indices, the up-facing count, median and MAD (mm, whole numbers as serialized) and the
/// optional low / high modes of a mixed cell. nil = the cell holds no such value.
struct LevelFloorCell {
  var ix: Int, iz: Int
  var upCount: Double?, upMedianMm: Double?, upMadMm: Double?
  var low: LevelFloorMode?, high: LevelFloorMode?
}

/// p' = R(yaw) p + t (the session -> processed placement), same sense as the Python `Xform`.
struct LevelFloorTransform {
  var yaw: Double, tx: Double, tz: Double
  func apply(_ x: Double, _ z: Double) -> LevelFloorPoint {
    let c = cos(yaw), s = sin(yaw)
    return LevelFloorPoint(c * x + s * z + tx, -s * x + c * z + tz)
  }
  func inverse(_ x: Double, _ z: Double) -> LevelFloorPoint {
    let c = cos(yaw), s = sin(yaw)
    let a = x - tx, b = z - tz
    return LevelFloorPoint(c * a - s * b, s * a + c * b)
  }
  /// self first, then `other`.
  func then(_ other: LevelFloorTransform) -> LevelFloorTransform {
    let t = other.apply(tx, tz)
    return LevelFloorTransform(yaw: yaw + other.yaw, tx: t.x, tz: t.z)
  }
}

/// A RoomPlan object in the processed frame: category name, plan centre, height (dims y), the footprint (4 corners, counter-clockwise).
struct LevelFloorObject {
  var category: String
  var centre: LevelFloorPoint
  var height: Double?
  var rect: [LevelFloorPoint]
  /// Rev 8: the top of the object above the processed floor (the Python `y1`; nil: the height), and the flags of an object that is no obstacle.
  var top: Double?
  var vetoed = false, suggested = false
}

struct LevelFloorExcluded {
  var id: Int, reason: String, matched: Int
  var peak: Double?, partner: Int?
}

/// The `alignment` block as the extractor needs it (the gate's report plus the floor numbers); `floorDelta` is filled by the extraction.
struct LevelFloorAlign {
  var applied = "none"
  var wallPeak = 0.0, wallMad = 0.0, matchedFraction = 0.0
  var degenerate = false
  var floorY = 0.0, floorYSession = 0.0, liveToProcessedDy = 0.0
  var floorDelta: Double?
  var evidence = "none"
  var pointShare = 0.0, medianPeak = 0.0
  var wallsUsed = 0
  var normalSpan = 0.0
  var wallsExcluded: [LevelFloorExcluded] = []
  /// Rev 8: every gated candidate in order (evidence, passed, inlier share).
  var candidates: [(evidence: String, passed: Bool, share: Double)] = []
}

struct LevelFloorSampling {
  var cell = 0.05, stride = 0.0, frames = 0.0, seconds = 0.0, reducedRateSeconds = 0.0, segments = 1.0
  var cellCapHit = false
}

struct LevelFloorInput {
  var cells: [LevelFloorCell] = []
  var cell = 0.05
  var xf: LevelFloorTransform?
  var floorPolygon: [LevelFloorPoint]?
  var walls: [(LevelFloorPoint, LevelFloorPoint)] = []
  var objects: [LevelFloorObject] = []
  var align = LevelFloorAlign()
  var sampling = LevelFloorSampling()
  /// A deadline checked between the stages and per region (never inside one): true stops the extraction and gives no block (`error` "deadline").
  var expired: (() -> Bool)?
}

struct LevelFloorOutput {
  /// The `architecture` block, or nil when its serialization would exceed 64 kB or is not JSON.
  var block: [String: Any]?
  var error: String?
  var notes: [String] = []
  var dropped: [String] = []
  /// Stage numbers for the parity test (the Python diagnostics of the same names).
  var levelsMm: [Double] = [], baseMm: Double?, noiseMm: Double?, joinMm: Double?
  /// Per region (the order of the block): confidence rules that fired and caps.
  var regionLowRules: [[String]] = [], regionCaps: [[String]] = []
  /// Rev 8: the obstacle faces (type, a, b; rounded like the block), the Python `diag["obstacles"]`.
  var obstacles: [(type: String, a: [Double], b: [Double])] = []
}

/// The floor RoomPlan returns several of: the index of the polygon of the largest AREA (the first on a tie; polygons with fewer than 3 points or a
/// non-finite point are skipped), nil when none. The rule of the Python reference and of the normalizer (LV-2 4); a long thin floor loses to a compact larger one.
func levelFloorLargestPolygon(_ polygons: [[LevelFloorPoint]]) -> Int? {
  var best: (Int, Double)?
  for (i, p) in polygons.enumerated() where p.count >= 3 && p.allSatisfy({ $0.x.isFinite && $0.z.isFinite }) {
    var s = 0.0
    for k in 0..<p.count { let b = p[(k + 1) % p.count]; s += p[k].x * b.z - b.x * p[k].z }
    if best == nil || abs(s / 2) > best!.1 { best = (i, abs(s / 2)) }
  }
  return best?.0
}

// MARK: - Small helpers

private typealias P = LevelFloorPoint
private typealias Key = LevelFloorKey

private let lfN8: [(Int, Int)] = [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)]
private let lfN4: [(Int, Int)] = [(1, 0), (-1, 0), (0, 1), (0, -1)]
private let lfBlur: [(Int, Int, Double)] = {
  var out: [(Int, Int, Double)] = []
  for a in -1...1 { for b in -1...1 { out.append((a, b, Double((2 - abs(a)) * (2 - abs(b))))) } }
  return out
}()

/// sqrt(x^2 + z^2) correctly rounded (double-double with fma), like Python's math.hypot (3.10+), not the C library's hypot, which differs in the
/// last bit: a stair-stepped lattice ring is full of exact ties and Douglas-Peucker's first-wins rule must see the same bits as the reference.
private func lfHypot(_ x: Double, _ z: Double) -> Double {
  let ax = abs(x), az = abs(z)
  let m = max(ax, az)
  if !m.isFinite || m == 0 || m < 1e-100 || m > 1e100 { return Foundation.hypot(x, z) }
  let xx = ax * ax, ex = (-xx).addingProduct(ax, ax)    // ax*ax = xx + ex exactly
  let zz = az * az, ez = (-zz).addingProduct(az, az)
  let hi = xx + zz, bb = hi - xx
  let lo = (xx - (hi - bb)) + (zz - bb) + ex + ez        // two-sum error of the high parts plus the product errors
  let h0 = hi.squareRoot()
  let resid = hi.addingProduct(-h0, h0) + lo             // hi - h0^2 (exact via fma) + lo
  return h0 + resid / (2 * h0)
}

private func lfR(_ v: Double, _ nd: Int = 4) -> Double {
  let s = pow(10.0, Double(nd))
  let r = (v * s).rounded(.toNearestOrEven) / s
  return r == 0 ? 0 : r
}
private func lfRound(_ v: Double) -> Int { Int(v.rounded(.toNearestOrEven)) }
private func lfFloor(_ v: Double) -> Int { Int(v.rounded(.down)) }
private func lfCeil(_ v: Double) -> Int { Int(v.rounded(.up)) }
private func lfNum(_ v: Double?) -> Bool { v != nil && v!.isFinite }

private func lfMedian(_ v: [Double]) -> Double {
  let s = v.sorted(), n = s.count
  return n == 0 ? 0 : (n % 2 == 1 ? s[n / 2] : (s[n / 2 - 1] + s[n / 2]) / 2)
}
private func lfMad(_ v: [Double], _ m: Double? = nil) -> Double {
  let med = m ?? lfMedian(v)
  return lfMedian(v.map { abs($0 - med) })
}

private func lfArea(_ poly: [P]) -> Double {
  var s = 0.0
  for i in 0..<poly.count { let b = poly[(i + 1) % poly.count]; s += poly[i].x * b.z - b.x * poly[i].z }
  return s / 2
}
private func lfInPoly(_ poly: [P], _ x: Double, _ z: Double) -> Bool {
  var inside = false
  let n = poly.count
  for i in 0..<n {
    let a = poly[i], b = poly[(i + 1) % n]
    if (a.z > z) != (b.z > z) && x < a.x + (z - a.z) * (b.x - a.x) / (b.z - a.z) { inside.toggle() }
  }
  return inside
}
private func lfSegDist(_ p: P, _ a: P, _ b: P) -> Double {
  let vx = b.x - a.x, vz = b.z - a.z
  let d2 = vx * vx + vz * vz
  let t = d2 <= 1e-18 ? 0.0 : max(0.0, min(1.0, ((p.x - a.x) * vx + (p.z - a.z) * vz) / d2))
  return lfHypot(p.x - a.x - t * vx, p.z - a.z - t * vz)
}
private func lfPolyEdgeDist(_ poly: [P], _ p: P) -> Double {
  var best = Double.infinity
  for i in 0..<poly.count { best = min(best, lfSegDist(p, poly[i], poly[(i + 1) % poly.count])) }
  return best
}
private func lfInRect(_ rect: [P], _ x: Double, _ z: Double) -> Bool {
  let n = rect.count
  for i in 0..<n {
    let a = rect[i], b = rect[(i + 1) % n]
    if (b.x - a.x) * (z - a.z) - (b.z - a.z) * (x - a.x) < 0 { return false }
  }
  return true
}
private func lfCross(_ o: P, _ a: P, _ b: P) -> Double { (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x) }
private func lfSegsCross(_ a: P, _ b: P, _ c: P, _ d: P) -> Bool {
  lfCross(a, b, c) * lfCross(a, b, d) < 0 && lfCross(c, d, a) * lfCross(c, d, b) < 0
}
private func lfIsSimple(_ poly: [P]) -> Bool {
  let n = poly.count
  for i in 0..<n {
    var j = i + 2
    while j < n {
      if !(i == 0 && j == n - 1), lfSegsCross(poly[i], poly[(i + 1) % n], poly[j], poly[(j + 1) % n]) { return false }
      j += 1
    }
  }
  return true
}

/// Connected components of a set of cell keys, deterministic (sorted starts); each sorted.
private func lfComponents(_ keys: Set<Key>, conn: [(Int, Int)] = lfN8) -> [[Key]] {
  var left = keys
  var out: [[Key]] = []
  for start in keys.sorted() {
    guard left.contains(start) else { continue }
    left.remove(start)
    var comp = [start], head = 0
    while head < comp.count {
      let c = comp[head]; head += 1
      for (di, dj) in conn {
        let nb = Key(c.i + di, c.j + dj)
        if left.remove(nb) != nil { comp.append(nb) }
      }
    }
    out.append(comp.sorted())
  }
  return out
}
private func lfDilate(_ keys: Set<Key>, _ r: Int) -> Set<Key> {
  var out = keys
  for k in keys { for a in -r...r { for b in -r...r { out.insert(Key(k.i + a, k.j + b)) } } }
  return out
}

/// Stable sort (Python's sort is stable; Swift's is not guaranteed to be).
private func lfSorted<T>(_ a: [T], _ less: (T, T) -> Bool) -> [T] {
  a.enumerated().sorted { x, y in less(x.element, y.element) ? true : (less(y.element, x.element) ? false : x.offset < y.offset) }.map { $0.element }
}

private func lfHull(_ points: [P]) -> [P] {
  var seen = Set<[Double]>()
  var p: [P] = []
  for q in points where seen.insert([q.x, q.z]).inserted { p.append(q) }
  p.sort { $0.x != $1.x ? $0.x < $1.x : $0.z < $1.z }
  if p.count < 3 { return p }
  var lower: [P] = [], upper: [P] = []
  for q in p {
    while lower.count >= 2 && lfCross(lower[lower.count - 2], lower[lower.count - 1], q) <= 0 { lower.removeLast() }
    lower.append(q)
  }
  for q in p.reversed() {
    while upper.count >= 2 && lfCross(upper[upper.count - 2], upper[upper.count - 1], q) <= 0 { upper.removeLast() }
    upper.append(q)
  }
  return Array(lower.dropLast()) + Array(upper.dropLast())
}

// MARK: - Step 1: cell heights; steps 3-5: noise and levels

/// LV-2 5.1: the usable up heights of one cell [(mm, weight)]. A cell WITH a mixed entry is read through its modes (each usable when its scaled
/// count is >= MODE_MIN_SCALED and its MAD within the limit), never through its single median; other cells through their median.
private func lfCellHeights(_ row: LevelFloorCell) -> [(Double, Double)] {
  typealias C = LevelFloorK
  guard let n = row.upCount, n.isFinite, n >= C.cellMinCount else { return [] }
  if let lo = row.low, let hi = row.high, lo.n.isFinite, hi.n.isFinite, lo.n + hi.n > 0 {
    var out: [(Double, Double)] = []
    for m in [lo, hi] {
      let scaled = m.n / (lo.n + hi.n) * n
      if m.mm.isFinite && m.mad.isFinite && m.mad <= C.cellMadMaxMm && scaled >= C.modeMinScaled { out.append((m.mm, min(scaled, C.kdeWeightCap))) }
    }
    return out
  }
  if let mm = row.upMedianMm, let mad = row.upMadMm, mm.isFinite, mad.isFinite, mad <= C.cellMadMaxMm { return [(mm, min(n, C.kdeWeightCap))] }
  return []
}

private func lfPrelimNoise(_ singles: [Key: Double]) -> Double? {
  typealias C = LevelFloorK
  var diffs: [Double] = []
  for (k, h) in singles {
    for nb in [Key(k.i + 1, k.j), Key(k.i, k.j + 1)] {
      if let g = singles[nb], abs(h - g) < C.noiseDiffCapMm { diffs.append(abs(h - g)) }
    }
  }
  return diffs.count >= Int(C.noiseMinPairs) ? max(C.noiseFloorMm, lfMedian(diffs) / 2.0.squareRoot()) : nil
}

private func lfJoinWindow(_ noiseMadMm: Double) -> Double { max(LevelFloorK.levelJoinMm, LevelFloorK.levelJoinNoiseK * noiseMadMm) }

/// LV-2 5.4: levels from a count-weighted KDE over (mm, weight, area share). [(centre mm, cells)] ascending.
private func lfFindLevels(_ heights: [(h: Double, w: Double, a: Double)], noiseMadMm: Double) -> [(Double, Double)] {
  typealias C = LevelFloorK
  if heights.isEmpty { return [] }
  let pad = Int((3.5 * C.kdeSigmaMm).rounded(.up))
  let lo = lfFloor(heights.map { $0.h }.min()!)
  let n = lfFloor(heights.map { $0.h }.max()!) - lo + 1 + 2 * pad
  var hist = [Double](repeating: 0, count: n)
  for e in heights { hist[lfRound(e.h) - lo + pad] += e.w }
  var taps: [Double] = []
  for t in -pad...pad { taps.append(exp(-0.5 * pow(Double(t) / C.kdeSigmaMm, 2))) }
  var d = [Double](repeating: 0, count: n)
  for (i, wt) in hist.enumerated() where wt != 0 {
    for (t, k) in taps.enumerated() { d[i + t - pad] += wt * k }
  }
  var cand: [Int] = []
  if n > 2 { for i in 1..<(n - 1) where d[i] > 0 && d[i] > d[i - 1] && d[i] >= d[i + 1] { cand.append(i) } }
  cand.sort { d[$0] != d[$1] ? d[$0] > d[$1] : $0 < $1 }
  let sep = max(C.levelSepMinMm, C.levelSepNoiseK * noiseMadMm)
  let join = lfJoinWindow(noiseMadMm)
  var acc: [Int] = []
  for i in cand {
    if acc.contains(where: { Double(abs(i - $0)) < sep }) { continue }
    let left = acc.filter { $0 < i }.max(), right = acc.filter { $0 > i }.min()
    var reject = false
    for q in [left, right] {
      if let q = q, d[min(i, q)...max(i, q)].min()! > C.levelValleyRatio * min(d[i], d[q]) { reject = true }
    }
    if reject { continue }
    acc.append(i)
  }
  var centres = acc.map { Double($0 + lo - pad) }.sorted()
  var groups: [[(h: Double, a: Double)]] = []
  while true {
    groups = Array(repeating: [], count: centres.count)
    for e in heights {
      guard !centres.isEmpty else { break }
      var k = 0
      for q in 1..<max(1, centres.count) where abs(e.h - centres[q]) < abs(e.h - centres[k]) { k = q }
      if abs(e.h - centres[k]) <= join { groups[k].append((e.h, e.a)) }
    }
    var small: (Double, Int)?
    for (k, g) in groups.enumerated() {
      let s = g.reduce(0.0) { $0 + $1.a }
      if s < C.levelMinCells, small == nil || s < small!.0 { small = (s, k) }
    }
    guard let drop = small else { break }
    centres.remove(at: drop.1)
  }
  return groups.filter { !$0.isEmpty }.map { (lfMedian($0.map { $0.h }), $0.reduce(0.0) { $0 + $1.a }) }
}

// MARK: - Loops, simplification, snapping

private struct LFEdgeKey: Hashable { var a: Key, b: Key }

/// Boundary of a set of cells as closed loops of lattice vertices, interior on the left: counter-clockwise outer loops, clockwise holes.
/// At a diagonal pinch the leftmost turn is taken.
private func lfTraceLoops(_ cellset: Set<Key>) -> [[P]] {
  var out: [Key: [Key]] = [:]
  for c in cellset {
    let i = c.i, j = c.j
    if !cellset.contains(Key(i, j - 1)) { out[Key(i, j), default: []].append(Key(i + 1, j)) }
    if !cellset.contains(Key(i + 1, j)) { out[Key(i + 1, j), default: []].append(Key(i + 1, j + 1)) }
    if !cellset.contains(Key(i, j + 1)) { out[Key(i + 1, j + 1), default: []].append(Key(i, j + 1)) }
    if !cellset.contains(Key(i - 1, j)) { out[Key(i, j + 1), default: []].append(Key(i, j)) }
  }
  var used = Set<LFEdgeKey>()
  var loops: [[P]] = []
  for start in out.keys.sorted() {
    for first in out[start]!.sorted() {
      if used.contains(LFEdgeKey(a: start, b: first)) { continue }
      var loop = [start], a = start, b = first
      while !used.contains(LFEdgeKey(a: a, b: b)) {
        used.insert(LFEdgeKey(a: a, b: b))
        loop.append(b)
        let din = (b.i - a.i, b.j - a.j)
        let nxt = (out[b] ?? []).filter { !used.contains(LFEdgeKey(a: b, b: $0)) }
        if nxt.isEmpty { break }
        func turn(_ c: Key) -> Double {
          atan2(Double(din.0 * (c.j - b.j) - din.1 * (c.i - b.i)), Double(din.0 * (c.i - b.i) + din.1 * (c.j - b.j)))
        }
        var best = nxt[0]
        for c in nxt.dropFirst() where turn(c) > turn(best) { best = c }
        a = b; b = best
      }
      if loop.count > 3 && loop.last! == loop[0] {
        loop.removeLast()
        let m = loop.count
        var kept: [Key] = []
        for k in 0..<m {
          let p = loop[(k + m - 1) % m], q = loop[k], r = loop[(k + 1) % m]
          if (q.i - p.i) * (r.j - q.j) != (q.j - p.j) * (r.i - q.i) { kept.append(q) }
        }
        if kept.count >= 3 { loops.append(kept.map { P(Double($0.i), Double($0.j)) }) }
      }
    }
  }
  return loops
}

private struct LFCrossKey: Hashable, Comparable {
  var kind: Int, i: Int, j: Int   // 0 = "h", 1 = "v" (Python sorts "h" before "v")
  static func < (a: LFCrossKey, b: LFCrossKey) -> Bool {
    a.kind != b.kind ? a.kind < b.kind : (a.i != b.i ? a.i < b.i : a.j < b.j)
  }
}

/// Marching squares on a signed field {(i, j): value} (missing = -1) over the cell-centre lattice: closed loops of (i, j) positions in cell
/// units, the positive side on the left (outer loops counter-clockwise, holes clockwise). A saddle is joined by the value at its centre.
private func lfContourLoops(_ field: [Key: Double], _ i0: Int, _ i1: Int, _ j0: Int, _ j1: Int) -> [[P]] {
  func v(_ i: Int, _ j: Int) -> Double { field[Key(i, j)] ?? -1.0 }
  var nxt: [LFCrossKey: LFCrossKey] = [:], pos: [LFCrossKey: P] = [:]
  if i1 > i0 && j1 > j0 {
    for i in i0..<i1 {
      for j in j0..<j1 {
        let a = v(i, j), b = v(i + 1, j), c = v(i + 1, j + 1), d = v(i, j + 1)
        if a > 0 && b > 0 && c > 0 && d > 0 { continue }
        if !(a > 0 || b > 0 || c > 0 || d > 0) { continue }
        let sides: [(LFCrossKey, Double, Double, (Int, Int), (Int, Int))] = [
          (LFCrossKey(kind: 0, i: i, j: j), a, b, (i, j), (i + 1, j)),
          (LFCrossKey(kind: 1, i: i + 1, j: j), b, c, (i + 1, j), (i + 1, j + 1)),
          (LFCrossKey(kind: 0, i: i, j: j + 1), c, d, (i + 1, j + 1), (i, j + 1)),
          (LFCrossKey(kind: 1, i: i, j: j), d, a, (i, j + 1), (i, j))]
        var cr: [(LFCrossKey, Bool)] = []
        for (key, p, q, pa, pb) in sides where (p > 0) != (q > 0) {
          let t = p / (p - q)
          pos[key] = P(Double(pa.0) + t * Double(pb.0 - pa.0), Double(pa.1) + t * Double(pb.1 - pa.1))
          cr.append((key, p > 0))
        }
        let outs = cr.indices.filter { cr[$0].1 }
        if cr.count == 2 {
          nxt[cr[outs[0]].0] = cr[1 - outs[0]].0
        } else {   // saddle
          let centreIn = (a + b + c + d) / 4 > 0
          for k in outs { nxt[cr[k].0] = centreIn ? cr[(k + 1) % 4].0 : cr[(k + 3) % 4].0 }
        }
      }
    }
  }
  var loops: [[P]] = []
  var seen = Set<LFCrossKey>()
  for start in nxt.keys.sorted() {
    if seen.contains(start) { continue }
    var loop: [P] = [], k = start
    while !seen.contains(k), nxt[k] != nil {
      seen.insert(k)
      loop.append(pos[k]!)
      k = nxt[k]!
    }
    if k == start && loop.count >= 3 { loops.append(loop) }
  }
  return loops
}

private func lfDP(_ pts: [P], _ tol: Double) -> [P] {
  let n = pts.count
  var keep = [Bool](repeating: false, count: n)
  keep[0] = true; keep[n - 1] = true
  var stack = [(0, n - 1)]
  while let (a, b) = stack.popLast() {
    var far: Int?, fd = tol
    if b > a + 1 {
      for k in (a + 1)..<b {
        let dk = lfSegDist(pts[k], pts[a], pts[b])
        if dk > fd { far = k; fd = dk }
      }
    }
    if let f = far { keep[f] = true; stack.append((a, f)); stack.append((f, b)) }
  }
  return zip(pts, keep).filter { $0.1 }.map { $0.0 }
}

/// Douglas-Peucker on a closed ring; the tolerance grows by 1.5 x until at most `maxVerts` vertices remain.
private func lfSimplifyRing(_ ring: [P], _ maxVerts: Int, tol: Double? = nil) -> [P] {
  var tol = tol ?? LevelFloorK.simplifyM
  var out = ring
  for _ in 0..<40 {
    if ring.count <= 3 { return ring }
    var k = 0, kd = -1.0
    for i in ring.indices { let d = lfHypot(ring[i].x - ring[0].x, ring[i].z - ring[0].z); if d > kd { kd = d; k = i } }
    let first = Array(lfDP(Array(ring[0...k]), tol).dropLast())
    let second = Array(lfDP(Array(ring[k...]) + [ring[0]], tol).dropLast())
    out = first + second
    if out.count <= maxVerts && out.count >= 3 { return out }
    if out.count < 3 { return Array(ring.prefix(3)) }
    tol *= 1.5
  }
  return Array(out.prefix(maxVerts))
}

/// LV-2 5.8: a side within SNAP_ANGLE_DEG of a wall line with both ends within SNAP_DIST_M of it, and its middle over the wall's span, is moved
/// onto the line. (polygon, snapped vertex count); the original when the result would not be simple.
private func lfSnapToWalls(_ poly: [P], _ walls: [(P, P)]) -> ([P], Int) {
  typealias C = LevelFloorK
  var pts = poly, n = poly.count
  var snapped = Set<Int>()
  for i in 0..<n {
    let a = poly[i], b = poly[(i + 1) % n]
    let la = lfHypot(b.x - a.x, b.z - a.z)
    if la < 1e-9 { continue }
    for (wa, wb) in walls {
      let lw = lfHypot(wb.x - wa.x, wb.z - wa.z)
      if lw < 1e-9 { continue }
      let ux = (wb.x - wa.x) / lw, uz = (wb.z - wa.z) / lw
      if abs((b.x - a.x) * uz - (b.z - a.z) * ux) / la > sin(C.snapAngleDeg * .pi / 180) { continue }
      func perp(_ p: P) -> Double { (p.x - wa.x) * -uz + (p.z - wa.z) * ux }
      func along(_ p: P) -> Double { (p.x - wa.x) * ux + (p.z - wa.z) * uz }
      let mid = P((a.x + b.x) / 2, (a.z + b.z) / 2)
      if abs(perp(a)) <= C.snapDistM && abs(perp(b)) <= C.snapDistM && along(mid) >= -C.snapDistM && along(mid) <= lw + C.snapDistM {
        for (k, p) in [(i, a), ((i + 1) % n, b)] {
          pts[k] = P(p.x + perp(p) * uz, p.z - perp(p) * ux)
          snapped.insert(k)
        }
        break
      }
    }
  }
  n = pts.count
  var dedup: [P] = []
  for k in 0..<n {
    let prev = pts[(k + n - 1) % n]
    if lfHypot(pts[k].x - prev.x, pts[k].z - prev.z) > 1e-6 { dedup.append(pts[k]) }
  }
  if dedup.count < 3 || abs(lfArea(dedup)) < 1e-6 || !lfIsSimple(dedup) { return (poly, 0) }
  return (dedup, snapped.count)
}

// MARK: - Alignment gate (Rev 4)

/// One wall of a fit's registration section: the per-wall aggregates the consensus works on (nil: not a finite number).
struct LevelFloorGateWall {
  var id: Int?
  var matched: Double?
  var peakCm: Double?, madCm: Double?
}

struct LevelFloorGate {
  var passed: Bool
  var failed: [String]
  var share: Double, medianPeak: Double, maxPeak: Double, maxMad: Double, normalSpan: Double
  var used: [Int]
  var excluded: [LevelFloorExcluded]
}

/// The wall whose surface a matched cluster at signed distance `peakM` from wall `wallId` could be (information only). (partner id, distance) or nil.
private func lfAliasPartner(_ wallId: Int, _ peakM: Double, _ geometry: [Int: (P, P)]) -> (Int, Double)? {
  typealias C = LevelFloorK
  func frame(_ seg: (P, P)) -> (a: P, d: P, n: P, ln: Double)? {
    let ln = lfHypot(seg.1.x - seg.0.x, seg.1.z - seg.0.z)
    if ln < 1e-9 { return nil }
    let d = P((seg.1.x - seg.0.x) / ln, (seg.1.z - seg.0.z) / ln)
    return (seg.0, d, P(-d.z, d.x), ln)
  }
  guard let g = geometry[wallId], let me = frame(g) else { return nil }
  var best: (gap: Double, id: Int, dist: Double)?
  for j in geometry.keys.sorted() where j != wallId {
    guard let other = frame(geometry[j]!) else { continue }
    if abs(me.d.x * other.d.x + me.d.z * other.d.z) < cos(C.alignAliasAngleDeg * .pi / 180) { continue }
    let t0 = (other.a.x - me.a.x) * me.d.x + (other.a.z - me.a.z) * me.d.z
    let t1 = t0 + (other.d.x * me.d.x + other.d.z * me.d.z) * other.ln
    if min(max(t0, t1), me.ln) - max(min(t0, t1), 0.0) < C.alignAliasMinOverlapM { continue }
    let dist = abs((other.a.x + other.d.x * other.ln / 2 - me.a.x) * me.n.x + (other.a.z + other.d.z * other.ln / 2 - me.a.z) * me.n.z)
    let gap = abs(abs(peakM) - dist)
    if gap <= C.alignAliasTolM && (best == nil || gap < best!.gap) { best = (gap, j, dist) }
  }
  return best.map { ($0.id, $0.dist) }
}

/// Largest angle (degrees, 0..90) between the directions of walls.
private func lfDirectionSpan(_ segs: [(P, P)]) -> Double {
  var angs: [Double] = []
  for (a, b) in segs where lfHypot(b.x - a.x, b.z - a.z) > 1e-9 {
    var deg = (atan2(b.z - a.z, b.x - a.x) * 180 / .pi).truncatingRemainder(dividingBy: 180)
    if deg < 0 { deg += 180 }
    angs.append(deg)
  }
  var best = 0.0
  for p in angs { for q in angs { best = max(best, min(abs(p - q), 180 - abs(p - q))) } }
  return best
}

/// Rev 4: the G-R alignment gate as a CONSENSUS on per-wall aggregates of one fit; see lv2_floor.alignment_gate. Never traps.
func levelFloorAlignmentGate(walls: [LevelFloorGateWall], geometry: [Int: (LevelFloorPoint, LevelFloorPoint)]?, matchedFraction: Double?,
                             normalSpan: Double?) -> LevelFloorGate {
  typealias C = LevelFloorK
  var inl: [(id: Int, matched: Double, peakCm: Double, madCm: Double)] = []
  var excluded: [LevelFloorExcluded] = []
  var total = 0.0
  for w in walls {
    guard let wid = w.id else { continue }
    let n = (w.matched.map { $0.isFinite } ?? false) ? w.matched! : 0
    total += n
    let measured = lfNum(w.peakCm) && lfNum(w.madCm)
    var rec = LevelFloorExcluded(id: wid, reason: "", matched: Int(n), peak: lfNum(w.peakCm) ? lfR(w.peakCm! / 100) : nil, partner: nil)
    if !measured {
      rec.reason = "unmeasured"; excluded.append(rec)
    } else if n < C.alignMinWallPoints {
      rec.reason = "small"; excluded.append(rec)
    } else if abs(w.peakCm!) / 100 <= C.alignInlierPeakMaxM && w.madCm! / 100 <= C.alignInlierMadMaxM {
      inl.append((wid, n, w.peakCm!, w.madCm!))
    } else {
      var part: Int?
      if let geo = geometry, abs(w.peakCm!) / 100 >= C.alignAliasMinOffsetM, geo[wid] != nil {
        part = lfAliasPartner(wid, w.peakCm! / 100, geo)?.0
      }
      rec.reason = "outlier"; rec.partner = part; excluded.append(rec)
    }
  }
  let pts = inl.reduce(0.0) { $0 + $1.matched }
  let share = total > 0 ? pts / total : 0.0
  let peaks = inl.map { (abs($0.peakCm) / 100, $0.matched) }.sorted { $0.0 != $1.0 ? $0.0 < $1.0 : $0.1 < $1.1 }
  var median = 0.0, acc = 0.0
  for (p, n) in peaks {
    acc += n
    if acc * 2 >= pts { median = p; break }
  }
  let span: Double
  if let geo = geometry { span = lfDirectionSpan(inl.compactMap { geo[$0.id] }) } else { span = (normalSpan.map { $0.isFinite } ?? false) ? normalSpan! : 0.0 }
  var why: [String] = []
  if inl.isEmpty { why.append("no inlier") }
  if share < C.alignMinPointShare { why.append("inlier share") }
  if !inl.isEmpty && median > C.alignMedianPeakMaxM { why.append("median peak") }
  if span < C.alignNormalSpanMinDeg { why.append("normal span") }
  if let mf = matchedFraction, !(mf.isFinite && mf >= C.gRMatchedMin) { why.append("matched fraction") }
  return LevelFloorGate(passed: why.isEmpty, failed: why, share: lfR(share), medianPeak: lfR(median),
                        maxPeak: lfR(peaks.map { $0.0 }.max() ?? 0.0), maxMad: lfR(inl.map { $0.madCm / 100 }.max() ?? 0.0), normalSpan: lfR(span, 1),
                        used: inl.map { $0.id }.sorted(), excluded: excluded.sorted { $0.id < $1.id })
}

/// One fit the gate may accept (replay._gate_candidates): the placement it judges and the per-wall aggregates of its registration section.
struct LevelFloorGateCandidate {
  var applied: String            // "live" | "processed"
  var evidence: String           // "processed.before" | "live.after" | "processed.after"
  var xf: LevelFloorTransform
  var walls: [LevelFloorGateWall]
  var geometry: [Int: (LevelFloorPoint, LevelFloorPoint)]?
  var degenerate: Bool
  var matchedFraction: Double?
  var normalSpan: Double?
}

/// replay.regions_block's choice: every candidate is gated; Rev 8: a passing depth-refined (`processed`) candidate wins (the frame the consumer cuts in),
/// otherwise the passing one with the larger inlier share (a tie: the smaller median);
/// none passing gives `applied: none` with the numbers of the first candidate. Returns the transform to use (nil when there is no candidate and
/// no `fallback`) and the alignment (without `floorDelta`, which the extraction fills).
func levelFloorChooseAlignment(_ candidates: [LevelFloorGateCandidate], fallback xf0: LevelFloorTransform?, floorY: Double, floorYSession: Double,
                               liveToProcessedDy: Double) -> (xf: LevelFloorTransform?, align: LevelFloorAlign) {
  var first: (LevelFloorGate, LevelFloorGateCandidate)?, chosen: (LevelFloorGate, LevelFloorGateCandidate)?
  var seen: [(evidence: String, passed: Bool, share: Double)] = []
  func better(_ g: LevelFloorGate, _ c: LevelFloorGateCandidate, than o: (LevelFloorGate, LevelFloorGateCandidate)) -> Bool {
    let kc = c.applied == "processed", ko = o.1.applied == "processed"
    if kc != ko { return kc }
    return g.share > o.0.share || (g.share == o.0.share && -g.medianPeak > -o.0.medianPeak)
  }
  for c in candidates {
    let g = levelFloorAlignmentGate(walls: c.walls, geometry: c.geometry, matchedFraction: c.matchedFraction, normalSpan: c.normalSpan)
    if first == nil { first = (g, c) }
    seen.append((c.evidence, g.passed, g.share))
    if g.passed, chosen == nil || better(g, c, than: chosen!) { chosen = (g, c) }
  }
  let pick = chosen ?? first
  let xf: LevelFloorTransform? = chosen?.1.xf ?? (first == nil ? xf0 : first!.1.xf)
  var a = LevelFloorAlign()
  a.applied = chosen?.1.applied ?? "none"
  a.floorY = floorY; a.floorYSession = floorYSession; a.liveToProcessedDy = liveToProcessedDy
  a.candidates = seen
  if let (g, c) = pick {
    a.wallPeak = g.maxPeak; a.wallMad = g.maxMad
    a.matchedFraction = (c.matchedFraction.map { $0.isFinite } ?? false) ? c.matchedFraction! : 0.0
    a.degenerate = c.degenerate
    a.evidence = c.evidence
    a.pointShare = g.share; a.medianPeak = g.medianPeak; a.normalSpan = g.normalSpan
    a.wallsUsed = g.used.count; a.wallsExcluded = g.excluded
  }
  return (xf, a)
}

// MARK: - Ramps, below resolution, holes, reachability

private struct Ent {
  var h: Double          // mm
  var w: Double          // KDE weight
  var lv: Int?           // the level it joined
  var n: Double          // up-facing sample count of its cell
  var share: Double      // area share (1, or MIXED_CELL_AREA for a cell with two heights)
}

private struct LFRamp {
  var cells: Set<Key>
  var lowMm: Double, highMm: Double
  var polygon: [P]
}

/// LV-2 5.7: cells whose height lies between two adjacent levels in a connected band, monotonic along the slope and touching both levels.
private func lfRamps(_ E: [Key: [Ent]], _ centres: [Double], _ cell: Double, _ xf: LevelFloorTransform?, _ join: Double) -> [LFRamp] {
  typealias C = LevelFloorK
  var out: [LFRamp] = []
  let order = centres.sorted()
  var between: [Key: (h: Double, a: Double, b: Double)] = [:]
  for (k, v) in E where v.count == 1 && v[0].lv == nil {
    let h = v[0].h
    for q in 0..<max(0, order.count - 1) where order[q] + join < h && h < order[q + 1] - join { between[k] = (h, order[q], order[q + 1]) }
  }
  struct GKey: Hashable, Comparable {
    var a: Double, b: Double
    static func < (x: GKey, y: GKey) -> Bool { x.a != y.a ? x.a < y.a : x.b < y.b }
  }
  var groups: [GKey: Set<Key>] = [:]
  for (k, t) in between { groups[GKey(a: t.a, b: t.b), default: []].insert(k) }
  for gk in groups.keys.sorted() {
    for comp in lfComponents(groups[gk]!) {
      if Double(comp.count) < C.rampMinCells { continue }
      let hs = comp.map { between[$0]!.h }
      let n = Double(comp.count)
      let mx = comp.reduce(0.0) { $0 + Double($1.i) } / n, mz = comp.reduce(0.0) { $0 + Double($1.j) } / n, mh = hs.reduce(0, +) / n
      var sxx = 0.0, szz = 0.0, sxz = 0.0, sxh = 0.0, szh = 0.0
      for (k, h) in zip(comp, hs) {
        let dx = Double(k.i) - mx, dz = Double(k.j) - mz
        sxx += dx * dx; szz += dz * dz; sxz += dx * dz; sxh += dx * (h - mh); szh += dz * (h - mh)
      }
      let det = sxx * szz - sxz * sxz
      if abs(det) < 1e-9 { continue }
      let gx = (sxh * szz - szh * sxz) / det, gz = (szh * sxx - sxh * sxz) / det
      let g = lfHypot(gx, gz)
      if g < 1e-9 { continue }
      let ux = gx / g, uz = gz / g
      let proj = comp.map { (Double($0.i) - mx) * ux + (Double($0.j) - mz) * uz }
      let length = proj.max()! - proj.min()! + 1
      let vp = proj.reduce(0.0) { $0 + $1 * $1 }
      let vh = hs.reduce(0.0) { $0 + ($1 - mh) * ($1 - mh) }
      var cs = 0.0
      for (p, h) in zip(proj, hs) { cs += p * (h - mh) }
      let corr = vp > 0 && vh > 0 ? cs / (vp * vh).squareRoot() : 0.0
      let span = hs.max()! - hs.min()!
      if length < C.rampMinBandCells || corr < C.rampMinCorr || span < C.rampMinSpanShare * (gk.b - gk.a - 2 * join) { continue }
      var pts: [P] = []
      for k in comp.sorted() {
        for da in 0...1 { for db in 0...1 { pts.append(P(Double(k.i + da) * cell, Double(k.j + db) * cell)) } }
      }
      var hull = lfHull(pts)
      if let xf = xf { hull = hull.map { xf.apply($0.x, $0.z) } }
      out.append(LFRamp(cells: Set(comp), lowMm: gk.a, highMm: gk.b, polygon: lfSimplifyRing(hull, Int(C.maxRampVerts)).map { P(lfR($0.x), lfR($0.z)) }))
    }
  }
  return lfSorted(out) { $0.cells.count > $1.cells.count }
}

/// Count of coherent offsets from the base that are under the detectable minimum (door sill, rug, a tile change).
private func lfBelowResolution(_ E: [Key: [Ent]], _ baseI: Int, _ baseMm: Double, _ noiseMm: Double, _ rampCells: Set<Key>) -> Int {
  typealias C = LevelFloorK
  let sep = max(C.levelSepMinMm, C.levelSepNoiseK * noiseMm)
  let lo = max(C.belowMinMm, C.belowNoiseK * noiseMm)
  if lo >= sep { return 0 }
  var off: [Key: Double] = [:]
  for (k, v) in E {
    var best = v[0].h - baseMm
    for e in v.dropFirst() where abs(e.h - baseMm) < abs(best) { best = e.h - baseMm }
    off[k] = best
  }
  var real = Set<Key>()
  for (k, v) in E where v.contains(where: { $0.lv != nil && $0.lv! != baseI }) { real.insert(k) }
  var excl = lfDilate(real, Int(C.belowExclCells))
  if !rampCells.isEmpty { excl.formUnion(lfDilate(rampCells, Int(C.rampFootExcl))) }
  var cand = Set<Key>()
  for k in off.keys where !excl.contains(k) {
    var vals: [Double] = []
    for a in -1...1 { for b in -1...1 { if let o = off[Key(k.i + a, k.j + b)] { vals.append(o) } } }
    if vals.count >= 8 { let m = abs(lfMedian(vals)); if lo <= m && m < sep { cand.insert(k) } }
  }
  var count = 0
  for c in lfComponents(lfDilate(cand, 1)) where Double(c.filter { cand.contains($0) }.count) >= C.belowMinCells { count += 1 }
  return count
}

/// LV-2 5.8: holes under HOLE_FILL_MAX_CELLS cells are filled only when every cell of the hole is unobserved.
private func lfFillHoles(_ cset: Set<Key>, _ core: Set<Key>, _ obsAll: Set<Key>) -> Set<Key> {
  let i0 = cset.map { $0.i }.min()! - 1, i1 = cset.map { $0.i }.max()! + 1
  let j0 = cset.map { $0.j }.min()! - 1, j1 = cset.map { $0.j }.max()! + 1
  var outside: Set<Key> = [Key(i0, j0)]
  var queue = [Key(i0, j0)], head = 0
  while head < queue.count {
    let c = queue[head]; head += 1
    for (di, dj) in lfN4 {
      let n = Key(c.i + di, c.j + dj)
      if n.i >= i0 && n.i <= i1 && n.j >= j0 && n.j <= j1 && !cset.contains(n) && !outside.contains(n) { outside.insert(n); queue.append(n) }
    }
  }
  var enclosed = Set<Key>()
  for i in i0...i1 { for j in j0...j1 { let k = Key(i, j); if !cset.contains(k) && !outside.contains(k) { enclosed.insert(k) } } }
  var fill = Set<Key>()
  for hole in lfComponents(enclosed, conn: lfN4) where Double(hole.count) < LevelFloorK.holeFillMaxCells && hole.allSatisfy({ core.contains($0) && !obsAll.contains($0) }) {
    fill.formUnion(hole)
  }
  return fill
}

private struct LFRegionCells { var li: Int, set: Set<Key>, obs: Set<Key> }

/// LV-2 4.1 `reachable`: joined to the base by one riser of at most REACH_MAX_RISER_M or a chain of such, or through a ramp (no height limit).
private func lfReachable(_ regions: [LFRegionCells], _ E: [Key: [Ent]], _ baseI: Int, _ baseMm: Double, _ ramps: [LFRamp]) -> [Bool] {
  typealias C = LevelFloorK
  var byCell: [Key: Set<Int>] = [:]
  for (ri, r) in regions.enumerated() { for k in r.obs { byCell[k, default: []].insert(ri) } }
  var baseCells = Set<Key>()
  for (k, v) in E where v.contains(where: { $0.lv == baseI }) { baseCells.insert(k) }
  var height: [Int: Double] = [-1: baseMm]
  for (ri, r) in regions.enumerated() {
    var hs: [Double] = []
    for k in r.obs { for e in E[k]! where e.lv == r.li { hs.append(e.h) } }
    height[ri] = lfMedian(hs)
  }
  var touch: [Int: Set<Int>] = [:], link: [Int: Set<Int>] = [:]
  for x in -1..<regions.count { touch[x] = []; link[x] = [] }
  func near(_ keys: Set<Key>, _ radius: Int) -> Set<Int> {
    var found = Set<Int>()
    for k in keys {
      for a in -radius...radius {
        for b in -radius...radius {
          let c = Key(k.i + a, k.j + b)
          if baseCells.contains(c) { found.insert(-1) }
          if let s = byCell[c] { found.formUnion(s) }
        }
      }
    }
    return found
  }
  for (ri, r) in regions.enumerated() {
    for rj in near(r.obs, Int(C.reachTouchCells)) where rj != ri { touch[ri]!.insert(rj); touch[rj]!.insert(ri) }
  }
  for rp in ramps {
    let t = near(rp.cells, Int(C.rampTouchCells)).sorted()
    for x in t { link[x]!.formUnion(t.filter { $0 != x }) }
  }
  var seen: Set<Int> = [-1], queue = [-1], head = 0
  while head < queue.count {
    let x = queue[head]; head += 1
    var hops = touch[x]!.filter { abs(height[$0]! - height[x]!) <= C.reachMaxRiserM * 1000 }
    hops.formUnion(link[x]!)
    for y in hops.sorted() where !seen.contains(y) { seen.insert(y); queue.append(y) }
  }
  return regions.indices.map { seen.contains($0) }
}

// MARK: - The extraction

private struct LFEdge {
  var a: P, b: P
  var rms: Double, observed: Double, toElevation: Double
  var weight = 0.0            // observed x length: the order of the candidates
  var c = P(0, 0), u = P(1, 0)   // the fitted line: centroid and unit direction
  var t0 = 0.0, t1 = 0.0      // along-line extent of the boundary points
  var ov = P(0, 0)            // mean outward vector (towards the lower level)
  var pin = [false, false]    // an end pinned to a wall
  var observedLength: Double?, inferredLength: Double?, endKinds: [String]?
  var uid = 0
  /// Rev 8 (main edge only): set when the edge was snapped to an obstacle face, and the face of every end that is an `obstacle`.
  var snapped = false, snapAngleDeg = 0.0, snapShifts: [Double] = []
  var obstacleFaces: [[P]?]?, obstacleTypes: [String?]?
}

private struct LFRegion {
  var kind: String
  var elevation: Double, mad: Double
  var polygon: [P], holes: [[P]]
  var area: Double
  var samples: Int
  var coverage: Double
  var edges: [LFEdge]
  var wallContact: Double, objectOverlap: Double, floorBeneath: Double
  var reachable: Bool
  var confidence: String
  var outlineFallback = false
  var droppedOuterArea = 0.0
  var lowRules: [String] = [], caps: [String] = []
}

private func lfPt(_ p: P) -> [Double] { [lfR(p.x), lfR(p.z)] }

private func lfEdgeDict(_ e: LFEdge) -> [String: Any] {
  ["a": lfPt(e.a), "b": lfPt(e.b), "rms": e.rms, "observed": e.observed, "riser": NSNull(), "toElevation": e.toElevation,
   "observedLength": e.observedLength ?? 0.0, "inferredLength": e.inferredLength ?? 0.0, "endKinds": e.endKinds ?? ["observed", "observed"]]
    .merging(lfSnapKeys(e)) { a, _ in a }
}

private func lfSnapKeys(_ e: LFEdge) -> [String: Any] {
  var d: [String: Any] = [:]
  if e.snapped { d["snapped"] = true; d["snapAngleDeg"] = e.snapAngleDeg; d["snapShifts"] = e.snapShifts }
  if let faces = e.obstacleFaces, let types = e.obstacleTypes {
    d["obstacleFaces"] = faces.map { f -> Any in f.map { [lfPt($0[0]), lfPt($0[1])] } ?? NSNull() }
    d["obstacleTypes"] = types.map { t -> Any in t ?? NSNull() }
  }
  return d
}

private func lfRegionDict(_ r: LFRegion) -> [String: Any] {
  var d: [String: Any] = ["kind": r.kind, "elevation": lfR(r.elevation), "mad": lfR(r.mad), "polygon": r.polygon.map(lfPt), "holes": r.holes.map { $0.map(lfPt) },
                          "area": lfR(r.area), "samples": r.samples, "coverage": lfR(r.coverage), "edges": r.edges.map(lfEdgeDict),
                          "wallContact": lfR(r.wallContact), "objectOverlap": lfR(r.objectOverlap), "floorBeneath": lfR(r.floorBeneath),
                          "reachable": r.reachable, "confidence": r.confidence]
  if r.outlineFallback { d["outlineFallback"] = true }
  if r.droppedOuterArea > 0 { d["droppedOuterArea"] = lfR(r.droppedOuterArea) }
  return d
}

/// LV-2 4 and 5: the `architecture` block from the grid. Never traps; an internal inconsistency gives a block without `floor`.
func levelFloorExtract(_ input: LevelFloorInput) -> LevelFloorOutput {
  var out = LevelFloorOutput()
  var align = input.align
  var block: [String: Any] = ["version": 1, "frame": "processed"]
  let s = input.sampling
  func sn(_ v: Double, _ d: Double = 0) -> Double { v.isFinite ? lfR(v) : d }
  block["sampling"] = ["cell": sn(s.cell, 0.05), "stride": Int(sn(s.stride)), "frames": Int(sn(s.frames)), "seconds": sn(s.seconds),
                       "reducedRateSeconds": sn(s.reducedRateSeconds), "segments": max(1, Int(sn(s.segments, 1))), "cellCapHit": s.cellCapHit] as [String: Any]
  let floor = lfFloor(input, &align, &out)
  if out.error != nil { return out }   // the deadline passed: no block at all
  func an(_ v: Double) -> Double { v.isFinite ? lfR(v) : 0.0 }
  block["alignment"] = ["applied": ["live", "processed", "none"].contains(align.applied) ? align.applied : "none", "wallPeak": an(align.wallPeak),
                        "wallMad": an(align.wallMad), "matchedFraction": an(align.matchedFraction), "degenerate": align.degenerate,
                        "floorY": an(align.floorY), "floorYSession": an(align.floorYSession), "liveToProcessedDy": an(align.liveToProcessedDy),
                        "floorDelta": align.floorDelta.map { $0 as Any } ?? NSNull(), "evidence": align.evidence.count <= 32 ? align.evidence : "none",
                        "pointShare": an(align.pointShare), "medianPeak": an(align.medianPeak), "normalSpan": lfR(an(align.normalSpan), 1),
                        "wallsUsed": align.wallsUsed,
                        "wallsExcluded": align.wallsExcluded.prefix(64).map { e -> [String: Any] in
                          ["id": e.id, "reason": e.reason, "matched": e.matched, "peak": e.peak.map { $0 as Any } ?? NSNull(),
                           "aliasedWith": e.partner.map { $0 as Any } ?? NSNull()]
                        },
                        "candidates": align.candidates.prefix(4).filter { $0.evidence.count <= 32 }.map { c -> [String: Any] in ["evidence": c.evidence, "passed": c.passed, "share": an(c.share)] }] as [String: Any]
  if let f = floor { block["floor"] = f }
  if JSONSerialization.isValidJSONObject(block), let data = try? JSONSerialization.data(withJSONObject: block) {
    if data.count > Int(LevelFloorK.maxBlockBytes) {
      out.dropped.append("block over \(Int(LevelFloorK.maxBlockBytes)) bytes")
    } else { out.block = block }
  } else { out.error = "unserialisable" }
  return out
}

private func lfFloor(_ input: LevelFloorInput, _ alignment: inout LevelFloorAlign, _ out: inout LevelFloorOutput) -> [String: Any]? {
  typealias C = LevelFloorK
  let cell = input.cell
  guard !input.cells.isEmpty, cell.isFinite, cell > 0 else { out.notes.append("no cells"); return nil }
  let walls = input.walls, objects = input.objects
  let placed = alignment.applied != "none" && input.xf != nil
  var poly: [P]?
  if let fp = input.floorPolygon, fp.count >= 3, fp.allSatisfy({ $0.x.isFinite && $0.z.isFinite }), abs(lfArea(fp)) > 0.25 {
    poly = lfArea(fp) > 0 ? fp : Array(fp.reversed())
  }
  let unplaced = !placed || poly == nil
  out.notes.append(unplaced ? "unplaced: \(!placed ? "no usable fit" : "no floor polygon")" : "placed")
  let xfp: LevelFloorTransform? = unplaced ? nil : input.xf

  var cc: [Key: P] = [:]
  func centre(_ k: Key) -> P {
    if let c = cc[k] { return c }
    let c = xfp!.apply((Double(k.i) + 0.5) * cell, (Double(k.j) + 0.5) * cell)
    cc[k] = c
    return c
  }
  // lattice cells of the floor polygon (placed): `core` inside, `near` inside or within POLY_GROW_M
  var core: Set<Key>?, near: Set<Key>?
  if let xf = xfp, let pl = poly {
    let inv = pl.map { xf.inverse($0.x, $0.z) }
    let i0 = lfFloor(inv.map { $0.x }.min()! / cell) - 3, i1 = lfCeil(inv.map { $0.x }.max()! / cell) + 3
    let j0 = lfFloor(inv.map { $0.z }.min()! / cell) - 3, j1 = lfCeil(inv.map { $0.z }.max()! / cell) + 3
    var cs = Set<Key>(), ns = Set<Key>()
    for i in i0...i1 {
      for j in j0...j1 {
        let c = centre(Key(i, j))
        if lfInPoly(pl, c.x, c.z) { cs.insert(Key(i, j)); ns.insert(Key(i, j)) } else if lfPolyEdgeDist(pl, c) <= C.polyGrowM { ns.insert(Key(i, j)) }
      }
    }
    core = cs; near = ns
  }
  // steps 1-2: heights in the band, per cell
  var E: [Key: [Ent]] = [:]
  var order: [Key] = []
  for row in input.cells {
    let k = Key(row.ix, row.iz)
    if let nr = near, !nr.contains(k) { continue }
    let hs = lfCellHeights(row).filter { -C.bandMm <= $0.0 && $0.0 <= C.bandMm }
    if hs.isEmpty { continue }
    if E[k] == nil { order.append(k) }
    E[k] = hs.map { Ent(h: $0.0, w: $0.1, lv: nil, n: row.upCount ?? 0, share: hs.count == 1 ? 1.0 : C.mixedCellArea) }
  }
  if E.isEmpty { out.notes.append("no usable heights"); return nil }
  var singles: [Key: Double] = [:]
  for (k, v) in E where v.count == 1 { singles[k] = v[0].h }
  let noise0 = lfPrelimNoise(singles)
  let noiseForLevels = noise0 ?? C.noiseFloorMm
  let join = lfJoinWindow(noiseForLevels)
  out.joinMm = join
  var flat: [(h: Double, w: Double, a: Double)] = []
  for k in order { for e in E[k]! { flat.append((e.h, e.w, e.share)) } }
  let levels = lfFindLevels(flat, noiseMadMm: noiseForLevels)
  out.levelsMm = levels.map { lfR($0.0, 1) }
  if levels.isEmpty { out.notes.append("no level"); return nil }
  // step 3: the measured offset to RoomPlan's floor
  var nearest = levels[0]
  for l in levels.dropFirst() where abs(l.0) < abs(nearest.0) { nearest = l }
  alignment.floorDelta = abs(nearest.0) <= C.deltaWindowM * 1000 ? lfR(nearest.0 / 1000) : nil
  // step 5: the base is the LOWEST level with enough area (not a pit)
  let observedCells = order.filter { core == nil || core!.contains($0) }.count
  let need = max(C.baseMinAreaM2 / (cell * cell), C.baseMinShare * Double(observedCells))
  let qual = levels.indices.filter { levels[$0].1 >= need }
  if qual.isEmpty { out.notes.append("no level holds the base area"); return nil }
  var dominant = qual[0]
  for i in qual.dropFirst() where levels[i].1 > levels[dominant].1 { dominant = i }
  var baseI = dominant
  for i in qual {
    let n = levels[i].1
    if i == dominant || n / Double(max(1, observedCells)) >= C.pitMinShare || n * cell * cell >= C.pitMinAreaM2 { baseI = i; break }
  }
  let centres = levels.map { $0.0 }
  let baseMm = centres[baseI]
  out.baseMm = baseMm
  for k in order {
    for q in E[k]!.indices {
      let h = E[k]![q].h
      var kk = 0
      for c in 1..<max(1, centres.count) where abs(h - centres[c]) < abs(h - centres[kk]) { kk = c }
      E[k]![q].lv = abs(h - centres[kk]) <= join ? kk : nil
    }
  }
  // final noise: MAD of base cells (>= NOISE_EDGE_MARGIN cells from a non-base cell), as LV-1 G-N
  var baseKeys = Set<Key>(), other = Set<Key>()
  for (k, v) in E {
    if v.contains(where: { $0.lv == baseI }) { baseKeys.insert(k) }
    if v.contains(where: { $0.lv != nil && $0.lv! != baseI }) { other.insert(k) }
  }
  let margin = Int(C.noiseEdgeMargin)
  var far = Set<Key>()
  for k in baseKeys {
    var hit = false
    outer: for a in -margin...margin { for b in -margin...margin where other.contains(Key(k.i + a, k.j + b)) { hit = true; break outer } }
    if !hit { far.insert(k) }
  }
  let pool = far.count >= 30 ? far : baseKeys
  var bh: [Double] = []
  for k in pool { for e in E[k]! where e.lv == baseI { bh.append(e.h) } }
  let noiseMm = lfMad(bh, lfMedian(bh))
  out.noiseMm = noiseMm
  func elev(_ mm: Double) -> Double { (mm - baseMm) / 1000.0 }
  var lvCells: [Int: [Double]] = [:], lvArea: [Int: Double] = [:]
  for k in order { for e in E[k]! where e.lv != nil { lvCells[e.lv!, default: []].append(e.h); lvArea[e.lv!, default: 0] += e.share } }
  struct Lvl { var elevation: Double, mad: Double, area: Double }
  var levelOut = [Lvl(elevation: 0, mad: lfR(lfMad(lvCells[baseI]!) / 1000), area: lfR(lvArea[baseI]! * cell * cell))]
  let others = centres.indices.filter { $0 != baseI }.sorted { centres[$0] < centres[$1] }
  for i in others {
    levelOut.append(Lvl(elevation: lfR(elev(lfMedian(lvCells[i] ?? []))), mad: lfR(lfMad(lvCells[i] ?? []) / 1000), area: lfR((lvArea[i] ?? 0) * cell * cell)))
  }
  if levelOut.count > Int(C.maxLevels) {
    let keep = Array(lfSorted(Array(levelOut.dropFirst())) { $0.area > $1.area }.prefix(Int(C.maxLevels) - 1))
    levelOut = [levelOut[0]] + lfSorted(keep) { $0.elevation < $1.elevation }
    out.dropped.append("levels over \(Int(C.maxLevels))")
  }
  if input.expired?() == true { out.error = "deadline"; return nil }
  let ramps = lfRamps(E, centres, cell, xfp, join)
  var rampCells = Set<Key>()
  for r in ramps { rampCells.formUnion(r.cells) }
  let below = lfBelowResolution(E, baseI, baseMm, noiseMm, rampCells)
  var floor: [String: Any] = ["analysis": "lv2-1", "baseOffset": lfR(baseMm / 1000), "noiseMad": lfR(noiseMm / 1000), "coverage": 0.0, "coverageBaseAndTop": 0.0,
                              "unplaced": unplaced, "belowResolution": below, "regions": [] as [Any], "ramps": [] as [Any], "unknown": [] as [Any], "boxChecks": [] as [Any]]
  floor["levels"] = levelOut.map { ["elevation": $0.elevation, "mad": $0.mad, "area": $0.area] as [String: Any] }
  guard !unplaced, let xf = xfp, let core = core, let poly = poly else { return floor }

  // ---- placed: footprints, unknown, regions, boxes
  var fp = Set<Key>(), footNonStairs = Set<Key>()
  for o in objects where o.rect.count >= 3 {
    let inv = o.rect.map { xf.inverse($0.x, $0.z) }
    for i in (lfFloor(inv.map { $0.x }.min()! / cell) - 1)..<(lfCeil(inv.map { $0.x }.max()! / cell) + 2) {
      for j in (lfFloor(inv.map { $0.z }.min()! / cell) - 1)..<(lfCeil(inv.map { $0.z }.max()! / cell) + 2) {
        let c = centre(Key(i, j))
        if lfInRect(o.rect, c.x, c.z) { fp.insert(Key(i, j)); if o.category != "stairs" { footNonStairs.insert(Key(i, j)) } }
      }
    }
  }
  let obst = lfObstacles(walls, objects, poly, E, cell, xf, centre, baseMm, join)
  out.obstacles = obst.faces.map { (type: $0.type, a: lfPt($0.a), b: lfPt($0.b)) }
  let obsAll = Set(E.keys)
  let free = core.subtracting(fp)
  var unk = lfComponents(free.subtracting(obsAll)).filter { Double($0.count) >= C.unknownMinCells }
  unk = lfSorted(unk) { $0.count != $1.count ? $0.count > $1.count : $0[0] < $1[0] }
  var unknownOut: [[[Double]]] = []
  for comp in unk.prefix(Int(C.maxUnknown)) {
    let loops = lfTraceLoops(Set(comp)).filter { lfArea($0) > 0 }
    if var best = loops.first {
      for l in loops.dropFirst() where lfArea(l) > lfArea(best) { best = l }
      let ring = best.map { xf.apply($0.x * cell, $0.z * cell) }
      unknownOut.append(lfSimplifyRing(ring, Int(C.maxUnknownVerts)).map(lfPt))
    }
  }
  if unk.count > Int(C.maxUnknown) { out.dropped.append("unknown patches over \(Int(C.maxUnknown))") }
  floor["unknown"] = unknownOut

  // regions: per level other than the base
  var regions: [LFRegionCells] = []
  for li in others {
    var mask = Set<Key>()
    for (k, v) in E where core.contains(k) && v.contains(where: { $0.lv == li }) { mask.insert(k) }
    func warea(_ keys: [Key]) -> Double { keys.reduce(0.0) { acc, k in acc + E[k]!.filter { $0.lv == li }.reduce(0.0) { $0 + $1.share } } }
    let maskArea = warea(Array(mask))
    if maskArea < C.regionMinCells {
      if !mask.isEmpty { out.dropped.append("level \(li): \(Int(maskArea.rounded())) cells under the region minimum") }
      continue
    }
    var bridged = Set<Key>()
    for k in mask {
      for (di, dj) in lfN8 {
        let c = Key(k.i + di, k.j + dj)
        if core.contains(c) && !obsAll.contains(c) && !mask.contains(c) && !bridged.contains(c) {
          for (a, b) in [(1, 0), (0, 1), (1, 1), (1, -1)] where mask.contains(Key(k.i + di - a, k.j + dj - b)) && mask.contains(Key(k.i + di + a, k.j + dj + b)) {
            bridged.insert(c); break
          }
        }
      }
    }
    for comp in lfComponents(mask.union(bridged)) {
      let obs = comp.filter { mask.contains($0) }
      if warea(obs) < C.regionMinCells { out.dropped.append("level \(li): component of observed cells"); continue }
      let cset = Set(comp).union(lfFillHoles(Set(comp), core, obsAll))
      regions.append(LFRegionCells(li: li, set: cset, obs: Set(obs)))
    }
  }
  let reach = lfReachable(regions, E, baseI, baseMm, ramps)
  var wallLines = walls
  for q in 0..<poly.count { wallLines.append((poly[q], poly[(q + 1) % poly.count])) }
  var outRegions: [LFRegion] = []
  for (ri, r) in regions.enumerated() {
    if input.expired?() == true { out.error = "deadline"; return nil }
    if let rec = lfRegionBlock(r, reach[ri], E, centres, baseMm, baseI, cell, xf, walls, footNonStairs, core, rampCells, &out, wallLines, obst) { outRegions.append(rec) }
  }
  outRegions = lfSorted(outRegions) { $0.area != $1.area ? $0.area > $1.area : $0.elevation < $1.elevation }
  if outRegions.count > Int(C.maxRegions) { out.dropped.append("regions over \(Int(C.maxRegions))") }
  outRegions = Array(outRegions.prefix(Int(C.maxRegions)))
  lfStairRun(&outRegions)
  out.regionLowRules = outRegions.map { $0.lowRules }
  out.regionCaps = outRegions.map { $0.caps }
  floor["regions"] = outRegions.map(lfRegionDict)
  // coverage (Rev 4): share of the free floor with a usable height within COVERAGE_LEVEL_TOL_MM of a FLOOR level
  let offered = outRegions.filter { $0.confidence != "LOW" }
  func covered(_ levelMms: [Double]) -> Double {
    var hit = 0
    for k in free { if let v = E[k], v.contains(where: { e in levelMms.contains { abs(e.h - $0) <= C.coverageLevelTolMm } }) { hit += 1 } }
    return free.isEmpty ? 0.0 : lfR(Double(hit) / Double(free.count))
  }
  floor["coverage"] = covered([baseMm] + offered.map { baseMm + lfR($0.elevation) * 1000 })
  let largest = lfSorted(offered) { $0.area > $1.area }.prefix(1)
  floor["coverageBaseAndTop"] = covered([baseMm] + largest.map { baseMm + lfR($0.elevation) * 1000 })
  floor["ramps"] = ramps.prefix(Int(C.maxRamps)).map { ["polygon": $0.polygon.map { [$0.x, $0.z] }, "low": lfR(elev($0.lowMm)), "high": lfR(elev($0.highMm))] as [String: Any] }
  // step 13: boxes
  var boxes: [[String: Any]] = []
  for o in objects where o.category == "stairs" && (o.height ?? .infinity) < C.boxMaxHeightM && o.rect.count >= 3 && Double(boxes.count) < C.maxBoxes {
    boxes.append(lfBoxCheck(o, E, cell, xf, baseMm, centre, join))
  }
  floor["boxChecks"] = boxes
  return floor
}

/// LV-2a rule (spec 5.11 amendment): a run of >= STAIR_RUN_MIN small regions next to each other, each step up STAIR_RISE_LO..STAIR_RISE_HI (one
/// missing tread allowed), is part of a stair: LOW with reason `stairRun`, left for LV-6.
private func lfStairRun(_ regions: inout [LFRegion]) {
  typealias C = LevelFloorK
  func box(_ r: LFRegion) -> (Double, Double, Double, Double) {
    (r.polygon.map { $0.x }.min() ?? 0, r.polygon.map { $0.z }.min() ?? 0, r.polygon.map { $0.x }.max() ?? 0, r.polygon.map { $0.z }.max() ?? 0)
  }
  func near(_ a: (Double, Double, Double, Double), _ b: (Double, Double, Double, Double)) -> Bool {
    max(a.0 - b.2, b.0 - a.2, a.1 - b.3, b.1 - a.3) <= C.stairGapM
  }
  let ord = lfSorted(Array(regions.indices)) { regions[$0].elevation < regions[$1].elevation }
  var run: [Int] = []
  func close(_ run: [Int]) {
    if Double(run.count) >= C.stairRunMin { for k in run { regions[k].confidence = "LOW"; regions[k].lowRules.append("stairRun") } }
  }
  for i in ord {
    let small = regions[i].area <= C.stairTreadMaxM2 && regions[i].elevation > 0
    if let last = run.last, small {
      let rise = regions[i].elevation - regions[last].elevation
      if C.stairRiseLo <= rise && rise <= 2 * C.stairRiseHi && near(box(regions[last]), box(regions[i])) { run.append(i); continue }
    }
    close(run)
    run = small ? [i] : []
  }
  close(run)
}

/// LV-2 5.13 for one `stairs` box under BOX_MAX_HEIGHT_M: observed share of its footprint, the dominant elevation and the spread.
private func lfBoxCheck(_ o: LevelFloorObject, _ E: [Key: [Ent]], _ cell: Double, _ xf: LevelFloorTransform, _ baseMm: Double, _ centre: (Key) -> P, _ join: Double) -> [String: Any] {
  let inv = o.rect.map { xf.inverse($0.x, $0.z) }
  var cs: [Key] = []
  for i in (lfFloor(inv.map { $0.x }.min()! / cell) - 1)..<(lfCeil(inv.map { $0.x }.max()! / cell) + 2) {
    for j in (lfFloor(inv.map { $0.z }.min()! / cell) - 1)..<(lfCeil(inv.map { $0.z }.max()! / cell) + 2) {
      let c = centre(Key(i, j))
      if lfInRect(o.rect, c.x, c.z) { cs.append(Key(i, j)) }
    }
  }
  var hs: [Double] = []
  for k in cs { for e in E[k] ?? [] { hs.append(e.h) } }
  let observed = cs.isEmpty ? 0.0 : Double(Set(cs.filter { E[$0] != nil }).count) / Double(cs.count)
  var box: [String: Any] = ["centre": [lfR(o.centre.x), lfR(o.centre.z)], "height": lfR(o.height ?? 0), "observed": lfR(observed),
                            "elevation": NSNull(), "spread": NSNull()]
  if !hs.isEmpty {
    var bins: [Int: Int] = [:]
    for h in hs { bins[lfRound(h / 10), default: 0] += 1 }
    var mode = bins.keys.sorted()[0]
    for b in bins.keys.sorted() where bins[b]! > bins[mode]! { mode = b }
    let m = Double(mode * 10)
    let dom = hs.filter { abs($0 - m) <= join }
    box["elevation"] = lfR((lfMedian(dom) - baseMm) / 1000)
    box["spread"] = lfR(lfMad(dom) / 1000)
  }
  return box
}

// MARK: - Region: outline, evidence, confidence

private func lfIsAcross(_ e: Ent, _ centres: [Double], _ li: Int, _ pit: Bool) -> Bool {
  guard let l = e.lv else { return false }
  return pit ? centres[l] > centres[li] + 1e-9 : centres[l] < centres[li] - 1e-9
}

private func lfRingPoints(_ poly: [P], step: Double = 0.05) -> [P] {
  var pts: [P] = []
  for i in 0..<poly.count {
    let a = poly[i], b = poly[(i + 1) % poly.count]
    let n = max(1, Int(lfHypot(b.x - a.x, b.z - a.z) / step))
    for t in 0..<n { pts.append(P(a.x + (b.x - a.x) * Double(t) / Double(n), a.z + (b.z - a.z) * Double(t) / Double(n))) }
  }
  return pts
}

/// Smallest width of a polygon (rotating calipers on its convex hull), metres.
private func lfMinWidth(_ poly: [P]) -> Double {
  let hull = lfHull(poly)
  if hull.count < 3 { return 0 }
  var best = 1e9
  for i in 0..<hull.count {
    let a = hull[i], b = hull[(i + 1) % hull.count]
    let length = lfHypot(b.x - a.x, b.z - a.z)
    if length > 1e-9 { best = min(best, hull.map { abs(lfCross(a, b, $0)) }.max()! / length) }
  }
  return best
}

private func lfRegionBlock(_ r: LFRegionCells, _ reachable: Bool, _ E: [Key: [Ent]], _ centres: [Double], _ baseMm: Double, _ baseI: Int, _ cell: Double,
                           _ xf: LevelFloorTransform, _ walls: [(P, P)], _ foot: Set<Key>, _ core: Set<Key>, _ rampCells: Set<Key>,
                           _ out: inout LevelFloorOutput, _ wallLines: [(P, P)], _ obst: LFObstacles) -> LFRegion? {
  typealias C = LevelFloorK
  let li = r.li, cset = r.set, obs = r.obs
  let pit = centres[li] < centres[baseI] - 1e-9
  // LV-2 5.8 outline: marching squares on the region mask as a signed field (+1 region cell, 0 a region cell mixed with the level it steps to,
  // -1 every other cell), smoothed 3 x 3, the zero contour simplified.
  func outline(_ cset: Set<Key>) -> (outer: [P], holes: [[P]], area: Double, dropped: Double, fallback: Bool, nsnap: Int)? {
    let ci0 = cset.map { $0.i }.min()! - 3, ci1 = cset.map { $0.i }.max()! + 3
    let cj0 = cset.map { $0.j }.min()! - 3, cj1 = cset.map { $0.j }.max()! + 3
    var raw: [Key: Double] = [:]
    for i in ci0...ci1 {
      for j in cj0...cj1 {
        let k = Key(i, j)
        if cset.contains(k) { raw[k] = (E[k] ?? []).contains(where: { lfIsAcross($0, centres, li, pit) }) ? 0.0 : 1.0 } else { raw[k] = -1.0 }
      }
    }
    var smooth: [Key: Double] = [:]
    for i in (ci0 + 1)..<ci1 {
      for j in (cj0 + 1)..<cj1 {
        var s = 0.0
        for (a, b, w) in lfBlur { s += w * raw[Key(i + a, j + b)]! }
        smooth[Key(i, j)] = s / 16.0
      }
    }
    let loops = lfContourLoops(smooth, ci0 + 1, ci1 - 1, cj0 + 1, cj1 - 1)
    let outers = lfSorted(loops.filter { lfArea($0) > 0 }) { lfArea($0) > lfArea($1) }
    guard let first = outers.first else { return nil }
    func toP(_ loop: [P]) -> [P] { loop.map { xf.apply(($0.x + 0.5) * cell, ($0.z + 0.5) * cell) } }
    var pre = lfSimplifyRing(toP(first), Int(C.maxVerts))
    let fallback = pre.count < 3 || !lfIsSimple(pre)
    if fallback { pre = lfSimplifyRing(lfHull(toP(first)), Int(C.maxVerts)) }
    let dropped = outers.dropFirst().reduce(0.0) { $0 + lfArea($1) } * cell * cell
    let (outer, nsnap) = lfSnapToWalls(pre, walls)
    let holesL = Array(lfSorted(loops.filter { lfArea($0) < 0 }) { lfArea($0) < lfArea($1) }.prefix(Int(C.maxHoles)))
    let holes = holesL.map { lfSimplifyRing(toP($0), Int(C.maxHoleVerts)) }.filter { $0.count >= 3 }
    let area = abs(lfArea(outer)) - holes.reduce(0.0) { $0 + abs(lfArea($1)) }
    return (outer, holes, area, dropped, fallback, nsnap)
  }
  guard var res = outline(cset) else { out.dropped.append("region without an outline"); return nil }
  if res.fallback { out.notes.append("outline fell back to the convex hull") }
  var hs: [Double] = []
  for k in obs { for e in E[k]! where e.lv == li { hs.append(e.h) } }
  let med = lfMedian(hs)
  let elevation = (med - baseMm) / 1000
  let mad = lfMad(hs, med) / 1000
  let contactPts = lfRingPoints(res.outer)
  func nearWall(_ p: P, _ w: (P, P)) -> Bool { lfSegDist(p, w.0, w.1) <= C.wallContactM }
  let wallContact = (!contactPts.isEmpty && !walls.isEmpty) ? Double(contactPts.filter { p in walls.contains { nearWall(p, $0) } }.count) / Double(contactPts.count) : 0.0
  let wallsTouched = walls.filter { w in Double(contactPts.filter { nearWall($0, w) }.count) * 0.05 >= C.wallTouchMinLenM }.count
  let width = lfMinWidth(res.outer)
  let overlap = Double(obs.filter { foot.contains($0) }.count) / Double(obs.count)
  let interior = obs.filter { k in lfN8.allSatisfy { cset.contains(Key(k.i + $0.0, k.j + $0.1)) } }
  let beneath = interior.isEmpty ? 0.0 : Double(interior.filter { k in E[k]!.contains { $0.lv == baseI } }.count) / Double(interior.count)
  let coverage = Double(obs.count) / Double(cset.count)
  var edges = lfEdges(cset, li, E, cell, xf, core, rampCells, centres, baseMm, walls, pit)
  var low: [String] = [], caps: [String] = []
  if overlap >= C.lowObjectOverlap { low.append("objectOverlap") }
  if beneath >= C.lowFloorBeneath { low.append("floorBeneath") }
  if !reachable { low.append("notReachable") }
  if coverage < C.lowCoverage { low.append("coverage") }
  if wallContact < C.freeStandingContact && res.area < C.lowSeatAreaM2 && C.lowSeatLoM < abs(elevation) && abs(elevation) < C.lowSeatHiM { low.append("seatHeight") }
  if elevation > C.tooHighM { low.append("tooHighForFloor") }
  if elevation > C.maxPlausibleRaisedM { caps.append("maxElevation") }
  if width < C.narrowWidthM && wallsTouched <= 1 { caps.append("narrow") }
  if pit { caps.append("pit") }
  let bestObs = edges.map { $0.observed }.max() ?? 0.0
  let high = low.isEmpty && caps.isEmpty && coverage >= C.highCoverage && bestObs >= C.edgeObservedMin && mad <= C.highMadM && wallContact >= C.highWallContact
  var confidence = !low.isEmpty ? "LOW" : (high ? "HIGH" : "MEDIUM")
  // Rev 6: the confidence rests on the edges and the outline AS OBSERVED; the extension never raises it
  if confidence != "LOW" && !edges.isEmpty && !wallLines.isEmpty {
    let note = lfExtendMainEdge(&edges, cset, E, li, pit, centres, cell, xf, core, foot, wallLines, obst, elevation)
    if note.extended {
      let okKeep = note.bothWalls && edges[0].observed >= C.edgeExtKeepObserved
      if confidence == "HIGH" && !okKeep { confidence = "MEDIUM" }
      if !note.fill.isEmpty, let res2 = outline(cset.union(note.fill)) { res = res2 }
    }
  }
  for q in edges.indices where edges[q].observedLength == nil {   // an edge as fitted: nothing is inferred
    let ln = lfHypot(edges[q].b.x - edges[q].a.x, edges[q].b.z - edges[q].a.z)
    edges[q].observedLength = lfR(edges[q].observed * ln)
    edges[q].inferredLength = 0.0
    edges[q].endKinds = edges[q].pin.map { $0 ? "wall" : "observed" }
  }
  var samples = 0.0
  for k in obs { if let f = E[k]?.first { samples += f.n } }
  return LFRegion(kind: pit ? "pit" : (elevation > C.tooHighM ? "tooHighForFloor" : "raised"), elevation: lfR(elevation), mad: lfR(mad),
                  polygon: res.outer.map { P(lfR($0.x), lfR($0.z)) }, holes: res.holes.map { $0.map { P(lfR($0.x), lfR($0.z)) } }, area: lfR(res.area),
                  samples: Int(samples), coverage: lfR(coverage), edges: edges, wallContact: lfR(wallContact), objectOverlap: lfR(overlap),
                  floorBeneath: lfR(beneath), reachable: reachable, confidence: confidence, outlineFallback: res.fallback,
                  droppedOuterArea: res.dropped, lowRules: low, caps: caps)
}

// MARK: - Step edges (5.9) and their extension up to the walls (Rev 6)

private func lfTls(_ points: [P]) -> (c: P, u: P, rms: Double) {
  let n = Double(points.count)
  let mx = points.reduce(0.0) { $0 + $1.x } / n, mz = points.reduce(0.0) { $0 + $1.z } / n
  var sxx = 0.0, szz = 0.0, sxz = 0.0
  for p in points { sxx += (p.x - mx) * (p.x - mx); szz += (p.z - mz) * (p.z - mz); sxz += (p.x - mx) * (p.z - mz) }
  let ang = 0.5 * atan2(2 * sxz, sxx - szz)
  let u = P(cos(ang), sin(ang))
  var ss = 0.0
  for p in points { let r = (p.x - mx) * -u.z + (p.z - mz) * u.x; ss += r * r }
  return (P(mx, mz), u, (ss / n).squareRoot())
}

private struct LFItem { var p: P, cellK: Key, b: Key, found: [Ent] }

/// The entries of the nearest cell of the stepped-to level beyond the crack (outward side, within EDGE_SHADOW_CELLS, no region cell on the
/// straight way there), else [].
private func lfAcrossTheBand(_ cset: Set<Key>, _ b: Key, _ n: (Int, Int), _ E: [Key: [Ent]], _ core: Set<Key>, _ centres: [Double], _ li: Int, _ pit: Bool) -> [Ent] {
  let r = Int(LevelFloorK.edgeShadowCells)
  var best: (d2: Int, hit: [Ent])?
  for dj in -r...r {
    for di in -r...r {
      let a = Key(b.i + di, b.j + dj)
      let d2 = di * di + dj * dj
      if d2 > r * r || di * n.0 + dj * n.1 < 1 || !core.contains(a) || (best != nil && d2 >= best!.d2) { continue }
      let hit = (E[a] ?? []).filter { lfIsAcross($0, centres, li, pit) }
      if hit.isEmpty { continue }
      let steps = 2 * Int(Double(d2).squareRoot()) + 1
      var blocked = false
      for q in 1..<max(1, steps) where cset.contains(Key(b.i + lfRound(Double(di * q) / Double(steps)), b.j + lfRound(Double(dj * q) / Double(steps)))) { blocked = true; break }
      if blocked { continue }
      best = (d2, hit)
    }
  }
  return best?.hit ?? []
}

/// The line with most boundary points within EDGE_INLIER_M (a scan over directions, refined by total least squares), as the longest
/// contiguous run of its inliers: (members, centroid, direction, rms) or nil.
private func lfBestLine(_ items: [LFItem], _ used: Set<Int>) -> (keep: [Int], c: P, u: P, rms: Double)? {
  typealias C = LevelFloorK
  let free = items.indices.filter { !used.contains($0) }
  if free.count < Int(C.edgeMinPoints) { return nil }
  var best: (count: Int, lo: Int, hi: Int, offs: [(Double, Int)])?
  for step in 0..<Int(180 / C.edgeAngleStepDeg) {
    let th = Double(step) * C.edgeAngleStepDeg * .pi / 180
    let nx = -sin(th), nz = cos(th)
    let offs = free.map { (items[$0].p.x * nx + items[$0].p.z * nz, $0) }.sorted { $0.0 != $1.0 ? $0.0 < $1.0 : $0.1 < $1.1 }
    var lo = 0
    for hi in 0..<offs.count {
      while offs[hi].0 - offs[lo].0 > 2 * C.edgeInlierM { lo += 1 }
      if best == nil || hi - lo + 1 > best!.count { best = (hi - lo + 1, lo, hi, offs) }
    }
  }
  guard let b = best, b.count >= Int(C.edgeMinPoints) else { return nil }
  var members = b.offs[b.lo...b.hi].map { $0.1 }
  var c = P(0, 0), u = P(1, 0)
  for _ in 0..<3 {
    let fit = lfTls(members.map { items[$0].p })
    c = fit.c; u = fit.u
    members = free.filter { abs((items[$0].p.x - c.x) * -u.z + (items[$0].p.z - c.z) * u.x) <= C.edgeInlierM }
    if members.count < Int(C.edgeMinPoints) { return nil }
  }
  let along = members.map { ((items[$0].p.x - c.x) * u.x + (items[$0].p.z - c.z) * u.z, $0) }.sorted { $0.0 != $1.0 ? $0.0 < $1.0 : $0.1 < $1.1 }
  var runs: [[(Double, Int)]] = [], cur = [along[0]]
  for q in 1..<max(1, along.count) {
    if along[q].0 - along[q - 1].0 > C.edgeGapM { runs.append(cur); cur = [] }
    cur.append(along[q])
  }
  runs.append(cur)
  var run = runs[0]
  for r in runs.dropFirst() where r.count > run.count || (r.count == run.count && -r[0].0 > -run[0].0) { run = r }
  let keep = run.map { $0.1 }
  let fit = lfTls(keep.map { items[$0].p })
  return (keep, fit.c, fit.u, fit.rms)
}

/// One end of a fitted line (centroid c, unit direction u) at signed distance t along it: pinned to a wall line when the line meets one
/// within EDGE_END_REACH_M of that last boundary cell (and not at a flat angle), else the last boundary cell itself.
private func lfLineEnd(_ c: P, _ u: P, _ t: Double, _ walls: [(P, P)]) -> (P, Bool) {
  typealias C = LevelFloorK
  let last = P(c.x + t * u.x, c.z + t * u.z)
  var best: (d: Double, q: P)?
  for (wa, wb) in walls {
    let wx = wb.x - wa.x, wz = wb.z - wa.z
    let lw = lfHypot(wx, wz)
    let den = u.x * wz - u.z * wx
    if lw < 1e-9 || abs(den) / lw < sin(C.snapAngleDeg * .pi / 180) { continue }
    let sg = ((wa.x - c.x) * wz - (wa.z - c.z) * wx) / den
    let q = P(c.x + sg * u.x, c.z + sg * u.z)
    let w = ((q.x - wa.x) * wx + (q.z - wa.z) * wz) / (lw * lw)
    let d = lfHypot(q.x - last.x, q.z - last.z)
    if -0.1 / lw <= w && w <= 1 + 0.1 / lw && d <= C.edgeEndReachM && (best == nil || d < best!.d) { best = (d, q) }
  }
  return best.map { ($0.q, true) } ?? (last, false)
}

/// The candidate lies in the riser band of the stronger `k` (same side, about parallel and overlapping, or both ends near its segment).
private func lfSameBand(_ e: LFEdge, _ k: LFEdge) -> Bool {
  typealias C = LevelFloorK
  let cu = e.u, ku = k.u
  if e.ov.x * k.ov.x + e.ov.z * k.ov.z <= 0 { return false }
  let ce = e.c, ck = k.c
  let endsE = [e.t0, e.t1].map { P(ce.x + $0 * cu.x, ce.z + $0 * cu.z) }
  let endsK = [k.t0, k.t1].map { P(ck.x + $0 * ku.x, ck.z + $0 * ku.z) }
  if endsE.allSatisfy({ lfSegDist($0, endsK[0], endsK[1]) <= C.edgeBandDupM }) { return true }
  if abs(cu.x * ku.x + cu.z * ku.z) < cos(C.edgeBandDupAngleDeg * .pi / 180) { return false }
  let nk = P(-ku.z, ku.x)
  let te = endsE.map { ($0.x - ck.x) * ku.x + ($0.z - ck.z) * ku.z }.sorted()
  let lo = max(te[0], k.t0), hi = min(te[1], k.t1)
  let shorter = min(te[1] - te[0], k.t1 - k.t0)
  return hi - lo >= 0.5 * shorter && abs((ce.x - ck.x) * nk.x + (ce.z - ck.z) * nk.z) <= C.edgeBandDupM
}

/// LV-2 5.9: the straight pieces of the boundary against a LOWER level (a pit: a higher one); see lv2_floor._edges.
private func lfEdges(_ cset: Set<Key>, _ li: Int, _ E: [Key: [Ent]], _ cell: Double, _ xf: LevelFloorTransform, _ core: Set<Key>, _ rampCells: Set<Key>,
                     _ centres: [Double], _ baseMm: Double, _ walls: [(P, P)], _ pit: Bool) -> [LFEdge] {
  typealias C = LevelFloorK
  struct PK: Hashable, Comparable {
    var x: Int, z: Int
    static func < (a: PK, b: PK) -> Bool { a.x != b.x ? a.x < b.x : a.z < b.z }
  }
  var pts: [PK: LFItem] = [:]
  let win = Int(C.edgePointWindow)
  for ij in cset.sorted() {
    let i = ij.i, j = ij.j
    let mixed = (E[ij] ?? []).contains { lfIsAcross($0, centres, li, pit) }
    for (di, dj) in lfN4 {
      let b = Key(i + di, j + dj)
      if cset.contains(b) || !core.contains(b) || rampCells.contains(b) { continue }
      var found: [Ent] = []
      for dj2 in -win...win {
        for di2 in -win...win {
          let q = Key(b.i + di2, b.j + dj2)
          if core.contains(q) { found.append(contentsOf: (E[q] ?? []).filter { lfIsAcross($0, centres, li, pit) }) }
        }
      }
      if found.isEmpty && !mixed { found = lfAcrossTheBand(cset, b, (di, dj), E, core, centres, li, pit) }
      if found.isEmpty && !mixed { continue }
      let p = mixed ? xf.apply((Double(i) + 0.5) * cell, (Double(j) + 0.5) * cell)
                    : xf.apply((Double(i) + 0.5 + 0.5 * Double(di)) * cell, (Double(j) + 0.5 + 0.5 * Double(dj)) * cell)
      let key = PK(x: lfRound(p.x * 1e6), z: lfRound(p.z * 1e6))
      if pts[key] == nil { pts[key] = LFItem(p: p, cellK: ij, b: b, found: found) }
    }
  }
  var items = pts.keys.sorted().map { pts[$0]! }
  if items.count > Int(C.edgeMaxPoints) {
    let step = Int((Double(items.count) / C.edgeMaxPoints).rounded(.up))
    items = stride(from: 0, to: items.count, by: step).map { items[$0] }
  }
  var used = Set<Int>(), cands: [LFEdge] = []
  var searches = 0
  while Double(searches) < C.edgeMaxLines {
    searches += 1
    guard let line = lfBestLine(items, used) else { break }
    let c = line.c, u = line.u
    let along = line.keep.map { (items[$0].p.x - c.x) * u.x + (items[$0].p.z - c.z) * u.z }.sorted()
    let length = along.last! - along[0]
    used.formUnion(line.keep)
    if length < C.edgeMinLenM { continue }
    for (k, it) in items.enumerated() {   // a ragged edge leaves a second row of boundary points beside the line: the same edge
      let t = (it.p.x - c.x) * u.x + (it.p.z - c.z) * u.z
      if along[0] - cell <= t && t <= along.last! + cell && abs((it.p.x - c.x) * -u.z + (it.p.z - c.z) * u.x) <= C.edgeDupM { used.insert(k) }
    }
    var covered = 0.0, reach = along[0]
    for t in along {
      let lo = max(t - C.edgeCoverM, reach), hi = min(t + C.edgeCoverM, along.last!)
      if hi > lo { covered += hi - lo; reach = hi }
    }
    let observed = min(1.0, covered / length)
    let endsK = [lfLineEnd(c, u, along[0], walls), lfLineEnd(c, u, along.last!, walls)]
    var lowerLv: [Int] = [], lowerH: [Double] = [], anyLower = false
    for k in line.keep { for e in items[k].found { anyLower = true; lowerH.append(e.h); if let l = e.lv { lowerLv.append(l) } } }
    var to = 0.0
    if anyLower {
      var centre: Double
      if !lowerLv.isEmpty {
        var counts: [Int: Int] = [:]
        for l in lowerLv { counts[l, default: 0] += 1 }
        var mode = counts.keys.sorted()[0]
        for l in counts.keys.sorted() where counts[l]! > counts[mode]! { mode = l }
        centre = centres[mode]
      } else { centre = lfMedian(lowerH) }
      to = (centre - baseMm) / 1000
    }
    let origin = xf.apply(0, 0)
    var ovx = 0.0, ovz = 0.0
    for k in line.keep {
      let it = items[k]
      let v = xf.apply(Double(it.b.i - it.cellK.i) * cell, Double(it.b.j - it.cellK.j) * cell)
      ovx += v.x - origin.x; ovz += v.z - origin.z
    }
    let cnt = Double(line.keep.count)
    var e = LFEdge(a: P(lfR(endsK[0].0.x), lfR(endsK[0].0.z)), b: P(lfR(endsK[1].0.x), lfR(endsK[1].0.z)), rms: lfR(line.rms), observed: lfR(observed),
                   toElevation: lfR(to))
    e.weight = observed * length; e.c = c; e.u = u; e.t0 = along[0]; e.t1 = along.last!; e.ov = P(ovx / cnt, ovz / cnt)
    e.pin = [endsK[0].1, endsK[1].1]
    cands.append(e)
  }
  cands = lfSorted(cands) { $0.weight != $1.weight ? $0.weight > $1.weight : ($0.a.x != $1.a.x ? $0.a.x < $1.a.x : $0.a.z < $1.a.z) }
  var kept: [LFEdge] = []
  for e in cands where !kept.contains(where: { lfSameBand(e, $0) }) { kept.append(e) }
  var good = kept.filter { $0.observed >= C.edgeMinObserved }
  if good.isEmpty, let f = kept.first { good = [f] }
  good = Array(good.prefix(Int(C.maxEdges)))
  for q in good.indices { good[q].uid = q }
  return good
}

private enum LFCls { case skip, none, levels(Set<Int>) }

private struct LFExtension { var extended: Bool, bothWalls: Bool, fill: Set<Key> }

// MARK: - Obstacles (Rev 8)

/// One obstacle face: a RoomPlan wall, or a side of a stairs box / column (with the footprint `rect`, its object index and its top above the base).
private struct LFFace { var type: String, a: P, b: P, rect: [P]?, obj: Int, top: Double }

private struct LFObstacles { var faces: [LFFace] = [], poly: [P] = [] }

private func lfRectCells(_ rect: [P], _ cell: Double, _ xf: LevelFloorTransform, _ centre: (Key) -> P) -> Set<Key> {
  let inv = rect.map { xf.inverse($0.x, $0.z) }
  var out = Set<Key>()
  for i in (lfFloor(inv.map { $0.x }.min()! / cell) - 1)..<(lfCeil(inv.map { $0.x }.max()! / cell) + 2) {
    for j in (lfFloor(inv.map { $0.z }.min()! / cell) - 1)..<(lfCeil(inv.map { $0.z }.max()! / cell) + 2) {
      let c = centre(Key(i, j))
      if lfInRect(rect, c.x, c.z) { out.insert(Key(i, j)) }
    }
  }
  return out
}

/// Rev 8: lv2_floor._obstacles.
private func lfObstacles(_ walls: [(P, P)], _ objects: [LevelFloorObject], _ poly: [P], _ E: [Key: [Ent]], _ cell: Double, _ xf: LevelFloorTransform,
                         _ centre: (Key) -> P, _ baseMm: Double, _ join: Double) -> LFObstacles {
  typealias C = LevelFloorK
  var faces: [LFFace] = []
  for (a, b) in walls where lfHypot(a.x - b.x, a.z - b.z) >= C.faceMinM { faces.append(LFFace(type: "wall", a: a, b: b, rect: nil, obj: -1, top: 0.0)) }
  for (oi, o) in objects.enumerated() {
    let cat = o.category
    if (cat != "stairs" && cat != "column") || o.rect.count < 4 || o.vetoed || o.suggested { continue }
    let height = o.height ?? 0.0
    if cat == "stairs", let h = o.height, h < C.boxMaxHeightM {
      let chk = lfBoxCheck(o, E, cell, xf, baseMm, centre, join)       // the rounded numbers of the block, as the Python reference compares them
      if let ob = chk["observed"] as? Double, ob >= C.boxFlatObservedMin, let el = chk["elevation"] as? Double, abs(el) <= C.boxFlatElevM { continue }
    }
    let top = (o.top ?? height) - baseMm / 1000
    for q in 0..<o.rect.count {
      let a = o.rect[q], b = o.rect[(q + 1) % o.rect.count]
      if lfHypot(a.x - b.x, a.z - b.z) >= C.faceMinM { faces.append(LFFace(type: cat, a: a, b: b, rect: o.rect, obj: oi, top: top)) }
    }
  }
  return LFObstacles(faces: faces, poly: poly)
}

/// Share of a footprint (7 x 7 sample points) lying on the cells `cset`.
private func lfRectShare(_ rect: [P], _ cset: Set<Key>, _ cell: Double, _ xf: LevelFloorTransform) -> Double {
  let n = 7
  var inside = 0
  let p0 = rect[0], p1 = rect[1], p3 = rect[3]
  for i in 0..<n {
    for j in 0..<n {
      let fx = (Double(i) + 0.5) / Double(n), fz = (Double(j) + 0.5) / Double(n)
      let q = xf.inverse(p0.x + fx * (p1.x - p0.x) + fz * (p3.x - p0.x), p0.z + fx * (p1.z - p0.z) + fz * (p3.z - p0.z))
      if cset.contains(Key(lfFloor(q.x / cell), lfFloor(q.z / cell))) { inside += 1 }
    }
  }
  return Double(inside) / Double(n * n)
}

private struct LFSnap { var snapped = false, angle: Double?, shifts: [Double] = [], why = "" }

/// Rev 8 step 2: lv2_floor._snap_edge. Refits `e` (a, b, c, u) to the straight line of an obstacle face; a tie of the candidates keeps the first.
private func lfSnapEdge(_ e: inout LFEdge, _ obst: LFObstacles, _ isTread: (LFFace) -> Bool) -> LFSnap {
  typealias C = LevelFloorK
  let u = e.u
  let poly = obst.poly
  var best: (Double, P)?
  for q in 0..<poly.count {
    let a = poly[q], b = poly[(q + 1) % poly.count]
    if lfHypot(a.x - b.x, a.z - b.z) < 1.0 { continue }
    let dx = b.x - a.x, dz = b.z - a.z
    let l = lfHypot(dx, dz)
    let ang = acos(min(1.0, abs(dx * u.x + dz * u.z) / l)) * (180.0 / Double.pi)
    if best == nil || ang < best!.0 { best = (ang, P(dx / l, dz / l)) }
  }
  guard let bst = best, bst.0 <= C.snapAxisDeg, bst.0 >= C.snapAxisMinDeg else { return LFSnap(angle: best?.0) }
  var axis = bst.1
  if axis.x * u.x + axis.z * u.z < 0 { axis = P(-axis.x, -axis.z) }
  let nrm = P(-axis.z, axis.x)
  let ends = [e.a, e.b]
  var cands: [(o: Double, d: Double, f: LFFace)] = []
  for f in obst.faces {
    let fd = P(f.b.x - f.a.x, f.b.z - f.a.z)
    let fl = lfHypot(fd.x, fd.z)
    if acos(min(1.0, abs(fd.x * axis.x + fd.z * axis.z) / fl)) * (180.0 / Double.pi) > C.snapFaceDeg { continue }
    if f.type == "stairs" && isTread(f) { continue }
    for p in ends {
      let o = abs((p.x - f.a.x) * nrm.x + (p.z - f.a.z) * nrm.z)
      let t = max(0.0, min(1.0, ((p.x - f.a.x) * fd.x + (p.z - f.a.z) * fd.z) / (fl * fl)))
      let d = lfHypot(p.x - (f.a.x + t * fd.x), p.z - (f.a.z + t * fd.z))
      if d <= C.snapReachM && o <= C.snapOffsetM { cands.append((o, d, f)) }
    }
  }
  if cands.isEmpty { return LFSnap(angle: bst.0, why: "no face") }
  let f = lfSorted(cands) { $0.o != $1.o ? $0.o < $1.o : $0.d < $1.d }[0].f
  let coord = f.a.x * nrm.x + f.a.z * nrm.z
  let shifts = ends.map { abs(($0.x * nrm.x + $0.z * nrm.z) - coord) }
  if shifts.max()! > C.snapShiftMaxM { return LFSnap(angle: bst.0, why: "shift") }
  let proj = ends.map { p in P(p.x - ((p.x * nrm.x + p.z * nrm.z) - coord) * nrm.x, p.z - ((p.x * nrm.x + p.z * nrm.z) - coord) * nrm.z) }
  e.a = proj[0]; e.b = proj[1]
  e.u = axis; e.c = e.a
  return LFSnap(snapped: true, angle: bst.0, shifts: shifts)
}

/// Rev 6: the main edge (edges[0]) of an offered region is completed up to the walls it runs into; see lv2_floor._extend_main_edge. Edits
/// edges[0] in place and removes merged pieces from `edges`.
private func lfExtendMainEdge(_ edges: inout [LFEdge], _ cset: Set<Key>, _ E: [Key: [Ent]], _ li: Int, _ pit: Bool, _ centres: [Double], _ cell: Double,
                              _ xf: LevelFloorTransform, _ core: Set<Key>, _ foot: Set<Key>, _ wallLines: [(P, P)], _ obst: LFObstacles,
                              _ regionElev: Double) -> LFExtension {
  typealias C = LevelFloorK
  var e = edges[0]
  // Rev 8: snap first (the edge to an obstacle face's line), then extend; a tread box of this region is never a target or a stop
  var treads: [Int: Bool] = [:]
  func isTread(_ f: LFFace) -> Bool {
    guard f.type == "stairs", let rect = f.rect else { return false }
    if let t = treads[f.obj] { return t }
    let t = lfRectShare(rect, cset, cell, xf) >= C.treadOverlapMin && abs(f.top - regionElev) <= C.treadTopTolM
    treads[f.obj] = t
    return t
  }
  let snap = obst.faces.isEmpty ? LFSnap() : lfSnapEdge(&e, obst, isTread)
  let snapped = snap.snapped
  var treadCells = Set<Key>()
  if snapped {
    for f in obst.faces where f.type == "stairs" && isTread(f) {
      treadCells.formUnion(lfRectCells(f.rect!, cell, xf) { xf.apply((Double($0.i) + 0.5) * cell, (Double($0.j) + 0.5) * cell) })
    }
  }
  let c = e.c, u = e.u, ov = e.ov
  let n = P(-u.z, u.x)
  let outN = ov.x * n.x + ov.z * n.z >= 0 ? n : P(-n.x, -n.z)
  let regN = P(-outN.x, -outN.z)
  func al(_ q: P) -> Double { (q.x - c.x) * u.x + (q.z - c.z) * u.z }
  func perp(_ q: P) -> Double { abs((q.x - c.x) * n.x + (q.z - c.z) * n.z) }
  func across(_ x: Int) -> Bool { pit ? centres[x] > centres[li] + 1e-9 : centres[x] < centres[li] - 1e-9 }
  func cls(_ pt: P) -> LFCls {
    let q = xf.inverse(pt.x, pt.z)
    let k = Key(lfFloor(q.x / cell), lfFloor(q.z / cell))
    if foot.contains(k) || treadCells.contains(k) { return .skip }
    var lv = Set<Int>()
    for x in E[k] ?? [] { if let l = x.lv, l == li || across(l) { lv.insert(l) } }
    return lv.isEmpty ? .none : .levels(lv)
  }
  func contra(_ a: LFCls, _ b: LFCls) -> Bool {
    guard case .levels(let sa) = a, case .levels(let sb) = b else { return false }
    if sa.contains(li) && sa.contains(where: across) { return false }   // a mixed cell stands on the step itself
    if sb.contains(li) && sb.contains(where: across) { return false }
    return !sa.isDisjoint(with: sb) || (!sa.contains(li) && sb.contains(li))
  }
  /// Distance along d from p0 where a contradicting run (longer than EDGE_EXT_CONTRA_M) starts, else nil.
  func scan(_ p0: P, _ d: P, _ sMax: Double) -> Double? {
    var first: Double?, last = 0.0
    let steps = Int(sMax / cell + 1e-9)
    if steps < 1 { return nil }
    for k in 1...steps {
      let s = Double(k) * cell
      let q = P(p0.x + s * d.x, p0.z + s * d.z)
      let a = cls(P(q.x + C.edgeExtSideM * regN.x, q.z + C.edgeExtSideM * regN.z))
      let b = cls(P(q.x + C.edgeExtSideM * outN.x, q.z + C.edgeExtSideM * outN.z))
      switch (a, b) {
      case (.skip, _), (_, .skip), (.none, _), (_, .none): continue
      default: break
      }
      if contra(a, b) {
        if first == nil { first = s }
        last = s
        if last - first! > C.edgeExtContraM { return max(0.0, first! - cell) }
      } else { first = nil }
    }
    return nil
  }
  func wallDist(_ pt: P, _ d: P) -> Double? {
    var best: Double?
    for (wa, wb) in wallLines {
      let wx = wb.x - wa.x, wz = wb.z - wa.z
      let lw = lfHypot(wx, wz)
      let den = d.x * wz - d.z * wx
      if lw < 1e-9 || abs(den) / lw < sin(C.snapAngleDeg * .pi / 180) { continue }
      let sg = ((wa.x - pt.x) * wz - (wa.z - pt.z) * wx) / den
      let q = P(pt.x + sg * d.x, pt.z + sg * d.z)
      let w = ((q.x - wa.x) * wx + (q.z - wa.z) * wz) / (lw * lw)
      if sg >= -1e-6 && -0.1 / lw <= w && w <= 1 + 0.1 / lw && (best == nil || sg < best!) { best = max(0.0, sg) }
    }
    return best
  }
  func pt(_ t: Double) -> P { P(c.x + t * u.x, c.z + t * u.z) }
  var (ta, tb) = (min(al(e.a), al(e.b)), max(al(e.a), al(e.b)))
  var obsLen = e.observed * (tb - ta)
  var inferred = 0.0
  var pins = e.pin
  if snapped {      // an end pinned to a wall before the snap stays pinned only where the snapped line still meets a wall
    let ends = [pt(ta), pt(tb)]
    pins = (0..<2).map { i in pins[i] && wallLines.map { lfSegDist(ends[i], $0.0, $0.1) }.min()! <= C.snapDistM }
  }
  // 1. merge collinear pieces of the same region
  let others = lfSorted(Array(edges.dropFirst())) { $0.observed * lfHypot($0.a.x - $0.b.x, $0.a.z - $0.b.z) > $1.observed * lfHypot($1.a.x - $1.b.x, $1.a.z - $1.b.z) }
  var mergedIds = Set<Int>()
  for f in others {
    let fa = min(al(f.a), al(f.b)), fb = max(al(f.a), al(f.b))
    if abs(f.u.x * u.x + f.u.z * u.z) < cos(C.snapAngleDeg * .pi / 180) || max(perp(f.a), perp(f.b)) > C.edgeInlierM || f.ov.x * ov.x + f.ov.z * ov.z <= 0 { continue }
    let gap = fa > tb ? fa - tb : (fb < ta ? ta - fb : 0.0)
    if gap > C.edgeMergeGapM { continue }
    if gap > 0, scan(pt(fa > tb ? tb : ta), fa > tb ? u : P(-u.x, -u.z), gap) != nil { continue }
    obsLen = min(obsLen + f.observed * (fb - fa), max(tb, fb) - min(ta, fa))
    inferred += gap
    if fb > tb { tb = fb; pins[1] = abs(al(f.b) - fb) < abs(al(f.a) - fb) ? f.pin[1] : f.pin[0] }
    if fa < ta { ta = fa; pins[0] = abs(al(f.a) - fa) < abs(al(f.b) - fa) ? f.pin[0] : f.pin[1] }
    mergedIds.insert(f.uid)
  }
  var kinds = pins.map { $0 ? "wall" : "observed" }
  var ext = [0.0, 0.0]
  var faces: [LFFace?] = [nil, nil]
  let cosF = cos(C.snapFaceDeg * (Double.pi / 180)), sinF = sin(C.snapFaceDeg * (Double.pi / 180))
  /// Rev 8: (distance along d, face, orthogonal) of the first obstacle ahead of p0 on the snapped line (lv2_floor.obstacle_dist). Negative: p0 lies inside a
  /// collinear face, the end is drawn back to its near end. A box face across at another angle than 0 or 90 degrees blocks, it is no end.
  func obstacleDist(_ p0: P, _ d: P) -> (dist: Double, face: LFFace, ortho: Bool)? {
    var best: (dist: Double, face: LFFace, ortho: Bool)?
    for f in obst.faces {
      if isTread(f) { continue }
      let fa = f.a, fb = f.b
      let wx = fb.x - fa.x, wz = fb.z - fa.z
      let lw = lfHypot(wx, wz)
      let cosang = (wx * d.x + wz * d.z) / lw
      var ortho = true
      var dist: Double
      if abs(cosang) >= cosF {
        if max(perp(fa), perp(fb)) > C.stubOnLineM { continue }
        let s0 = (fa.x - p0.x) * d.x + (fa.z - p0.z) * d.z, s1 = (fb.x - p0.x) * d.x + (fb.z - p0.z) * d.z
        let lo = min(s0, s1), hi = max(s0, s1)
        if hi < -C.obstacleEndTolM { continue }
        dist = (lo < -C.obstacleEndTolM && hi > C.obstacleEndTolM) ? lo : max(0.0, lo)
      } else {
        if f.type == "wall" { continue }
        ortho = abs(cosang) <= sinF
        let den = d.x * wz - d.z * wx
        if abs(den) < 1e-12 { continue }
        let sg = ((fa.x - p0.x) * wz - (fa.z - p0.z) * wx) / den
        let q = P(p0.x + sg * d.x, p0.z + sg * d.z)
        let w = ((q.x - fa.x) * wx + (q.z - fa.z) * wz) / (lw * lw)
        if sg < -1e-6 || !(-C.obstacleEndTolM / lw <= w && w <= 1 + C.obstacleEndTolM / lw) { continue }
        dist = max(0.0, sg)
      }
      if best == nil || dist < best!.dist { best = (dist, f, ortho) }
    }
    return best
  }
  // 2. extend each end that is not on a wall yet
  for end in 0..<2 {
    if pins[end] { continue }
    let t0 = end == 0 ? ta : tb, d = end == 0 ? P(-u.x, -u.z) : u
    var sw = wallDist(pt(t0), d)
    if let w = sw, w > C.edgeExtMaxM { sw = nil }
    var kindHit = "wall"
    var face: LFFace?
    if snapped, let ob = obstacleDist(pt(t0), d), ob.dist <= C.edgeExtMaxM, sw == nil || ob.dist < sw! {
      if !ob.ortho { continue }       // a box across the line at an odd angle: the end stays as seen, nothing is inferred past it
      sw = ob.dist; kindHit = "obstacle"; face = ob.face
    }
    guard let dist = sw else { continue }
    if dist > 0, let stop = scan(pt(t0), d, dist) { ext[end] = stop; kinds[end] = "stopped" } else { ext[end] = dist; kinds[end] = kindHit; faces[end] = face }
  }
  for end in 0..<2 where ext[end] < 0 && tb + ext[1] - (ta - ext[0]) < C.edgeMinLenM {   // never draw an end back to a stub shorter than EDGE_MIN_LEN_M
    ext[end] = 0.0; kinds[end] = pins[end] ? "wall" : "observed"; faces[end] = nil
  }
  let newTa = ta - ext[0], newTb = tb + ext[1]
  inferred += max(0.0, ext[0]) + max(0.0, ext[1])
  obsLen = min(obsLen, newTb - newTa)
  let total = newTb - newTa
  var fill = Set<Key>()
  for end in 0..<2 {
    let (lo, hi) = end == 0 ? (newTa, ta) : (tb, newTb)
    if (kinds[end] != "wall" && kinds[end] != "obstacle") || hi - lo < cell { continue }
    var quad: [P] = []
    for dd in [0.0, C.edgeExtFillDepthM] { quad.append(P(pt(lo).x + dd * regN.x, pt(lo).z + dd * regN.z)) }
    for dd in [C.edgeExtFillDepthM, 0.0] { quad.append(P(pt(hi).x + dd * regN.x, pt(hi).z + dd * regN.z)) }
    let inv = quad.map { xf.inverse($0.x, $0.z) }
    var cand = Set<Key>()
    for i in (lfFloor(inv.map { $0.x }.min()! / cell) - 1)..<(lfCeil(inv.map { $0.x }.max()! / cell) + 2) {
      for j in (lfFloor(inv.map { $0.z }.min()! / cell) - 1)..<(lfCeil(inv.map { $0.z }.max()! / cell) + 2) {
        let k = Key(i, j)
        if cset.contains(k) || !core.contains(k) || (E[k] != nil && !foot.contains(k)) || (E[k] ?? []).contains(where: { $0.lv != nil && across($0.lv!) }) { continue }
        let p = xf.apply((Double(i) + 0.5) * cell, (Double(j) + 0.5) * cell)
        let dd = (p.x - c.x) * regN.x + (p.z - c.z) * regN.z
        if lo - 1e-9 <= al(p) && al(p) <= hi + 1e-9 && 0.0 <= dd && dd <= C.edgeExtFillDepthM { cand.insert(k) }
      }
    }
    var grown = true
    while grown && !cand.isEmpty {
      grown = false
      for k in cand.sorted() where lfN4.contains(where: { cset.contains(Key(k.i + $0.0, k.j + $0.1)) || fill.contains(Key(k.i + $0.0, k.j + $0.1)) }) {
        fill.insert(k); cand.remove(k); grown = true
      }
    }
  }
  let aPt = pt(newTa), bPt = pt(newTb)
  e.a = P(lfR(aPt.x), lfR(aPt.z)); e.b = P(lfR(bPt.x), lfR(bPt.z))
  e.observedLength = lfR(obsLen); e.inferredLength = lfR(inferred)
  e.observed = total > 0 ? lfR(min(1.0, obsLen / total)) : 0.0
  e.endKinds = kinds
  e.pin = kinds.map { $0 == "wall" }
  if snapped {
    e.snapped = true; e.snapAngleDeg = lfR(snap.angle ?? 0, 2); e.snapShifts = snap.shifts.map { lfR($0) }
  }
  if faces.contains(where: { $0 != nil }) {
    e.obstacleFaces = faces.map { f in f.map { [P(lfR($0.a.x), lfR($0.a.z)), P(lfR($0.b.x), lfR($0.b.z))] } }
    e.obstacleTypes = faces.map { $0?.type }
  }
  edges = [e] + edges.dropFirst().filter { !mergedIds.contains($0.uid) }
  return LFExtension(extended: inferred > 1e-9 || snapped, bothWalls: kinds == ["wall", "wall"], fill: fill)
}
#endif
