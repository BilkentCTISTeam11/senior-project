#if DEBUG
import Foundation
import simd

// LV-1a (docs/tasks/mobile/LV-1-calibration-capture.md §3.2-3.4): pure math for the 5 cm height grid and the
// horizontal registration of depth points against RoomPlan walls. Foundation + simd only, DEBUG only, host-tested.
// CON-12 exception (owner, own scans): the grid is world-aligned and stays in the raw scan on the phone.
// Nothing here logs; callers must not print grid or wall-store values.

let levelGridCell = 0.05
let levelGridCellCap = 120_000
let levelReservoirSize = 24
/// Normal baseline in depth pixels; fixed, so the stride only sets density.
let levelNormalBaselinePx = 4
let levelMaxRangeM = 5.0
let levelWallStoreCap = 150_000
let levelGridMaxBytes = 4_000_000
/// Written for a value that is not finite or does not exist (a surface a cell never saw).
let levelGridSentinel = -32768
/// Initial hash capacity (a typical room stays below it), so the dictionaries do not rehash in the scan.
let levelReserveCells = 30_000
/// JSON bytes per cell of the real encoding (13 integer columns), calibrated at the low end: measured 35 B for the
/// smallest values with both surfaces, 40-48 B for realistic cells (an absent surface is three 7-byte sentinels).
/// A cell set whose estimate is over the cap is not built (a grid with cells under 36 B on average could be dropped
/// when it would just fit; that needs one-digit values everywhere and about 110 000 cells). The sparse mixed/slope
/// sections (LV-1c) only add bytes, so the estimate stays a lower bound; the cap itself is checked on the real JSON.
let levelGridBytesPerCell = 36

// LV-1c (docs/tasks/mobile/LV-1c-grid-additions-stair-probe.md §2): mixed cells and the slope class.
/// Mixed-cell split: a reservoir needs this many heights, a MAD strictly over `levelSplitMadMm`, at least
/// `levelSplitMinSide` heights on each side and medians `levelSplitMinGapMm` or more apart. The two thresholds are low on
/// purpose: a surface seen twice with a 20-40 mm drift (a second pass of a walk-up scan) must split into its two passes
/// instead of being lost; the bimodality factor below, not these gates, keeps a wide unimodal spread from splitting.
let levelSplitMinHeights = 8
let levelSplitMinSide = 4
let levelSplitMadMm = 8.0
let levelSplitMinGapMm = 20.0
/// Bimodality: the side medians must be at least this many times the larger side MAD (floored at `levelSplitMinSpreadMm`)
/// apart; the two halves of one wide unimodal spread are only about 3-4 side MADs apart, two surfaces far more.
let levelSplitBimodalFactor = 6.0
let levelSplitMinSpreadMm = 3.0
/// The slope height reservoir starts at this slope sample (the first two cost counts and sums only, depth normals at a
/// 4 px baseline are noisy).
let levelSlopeReservoirFrom = 3
/// A cell serializes a slope record (and counts in `slopeCells`) from this many slope samples, so its reservoir holds
/// at least 3 heights (a one-height median would be noise).
let levelSlopeMinSamples = 5
/// Slope samples may create a cell only while the grid holds less than this share of the cap (percent), so they
/// cannot crowd out floor and ceiling cells.
let levelSlopeCellCapPercent = 80

// MARK: - Cell keys, reservoir hash

func levelCellKey(ix: Int, iz: Int) -> Int32? {
  guard ix >= -32768, ix <= 32767, iz >= -32768, iz <= 32767 else { return nil }
  let hi = UInt32(UInt16(bitPattern: Int16(ix))), lo = UInt32(UInt16(bitPattern: Int16(iz)))
  return Int32(bitPattern: (hi << 16) | lo)
}

func levelCellIndex(_ key: Int32) -> (ix: Int, iz: Int) {
  let u = UInt32(bitPattern: key)
  return (Int(Int16(bitPattern: UInt16(u >> 16))), Int(Int16(bitPattern: UInt16(u & 0xFFFF))))
}

/// splitmix64 finaliser: the reservoir slot depends only on (cell, surface, sample number), so replays match.
private func levelMix(_ x: UInt64) -> UInt64 {
  var z = x &+ 0x9E37_79B9_7F4A_7C15
  z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
  z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
  return z ^ (z >> 31)
}

private func levelMedian(_ values: [Double]) -> Double {
  guard !values.isEmpty else { return 0 }
  let s = values.sorted(), m = s.count / 2
  return s.count % 2 == 1 ? s[m] : (s[m - 1] + s[m]) / 2
}

private func levelMAD(_ values: [Double], median: Double) -> Double {
  levelMedian(values.map { abs($0 - median) })
}

private func levelFinite(_ m: simd_float4x4) -> Bool {
  [m.columns.0, m.columns.1, m.columns.2, m.columns.3].allSatisfy {
    $0.x.isFinite && $0.y.isFinite && $0.z.isFinite && $0.w.isFinite
  }
}

typealias LevelMode = (median: Double, mad: Double, n: Int)

/// The single definition of a mixed cell (shared by Swift and, on the serialized sections, Python): heights sorted,
/// every split k = 1..<n scored by the between-class variance (Otsu; compared exactly in integers, the FIRST maximum
/// wins on a tie), then the gates. nil unless the reservoir holds >= 8 heights (at most `levelReservoirSize`, which also
/// keeps the integer scores in range) with a MAD strictly over 8 mm, both sides hold >= 4 heights, their medians
/// (Double, can end in .5) differ by >= 20 mm and by >= 6 x max(madLow, madHigh, 3 mm) (bimodal, not one wide spread). A single far outlier takes the maximum alone and so is not a mixed cell.
func levelModeSplit(_ heights: [Int16]) -> (low: LevelMode, high: LevelMode)? {
  let n = heights.count
  guard n >= levelSplitMinHeights, n <= levelReservoirSize else { return nil }
  let sorted = heights.sorted().map { Int($0) }
  let values = sorted.map { Double($0) }
  guard levelMAD(values, median: levelMedian(values)) > levelSplitMadMm else { return nil }
  let total = sorted.reduce(0, +)
  // Score of the split at k: (wh*P - wl*(T-P))^2 / (wl*wh), P the sum of the lower k heights; the fraction is kept as
  // (numerator, denominator) so ties are exact.
  var best = 0, bestNum = -1, bestDen = 1, prefix = 0
  for k in 1..<n {
    prefix += sorted[k - 1]
    let wl = k, wh = n - k
    let d = wh * prefix - wl * (total - prefix)
    let num = d * d, den = wl * wh
    if num * bestDen > bestNum * den { best = k; bestNum = num; bestDen = den }
  }
  guard best >= levelSplitMinSide, n - best >= levelSplitMinSide else { return nil }
  func mode(_ part: ArraySlice<Double>) -> LevelMode {
    let m = levelMedian(Array(part))
    return (m, levelMAD(Array(part), median: m), part.count)
  }
  let low = mode(values[..<best]), high = mode(values[best...])
  let gap = high.median - low.median
  guard gap >= levelSplitMinGapMm, gap >= levelSplitBimodalFactor * max(low.mad, high.mad, levelSplitMinSpreadMm) else { return nil }
  return (low, high)
}

/// Class of a sample from its camera-facing unit normal's Y (spec LV-1c §2.2): up and down within 15 degrees of
/// vertical, wall within 15 degrees of horizontal, slope = faces down with a tilt from straight down of 15...75
/// degrees. An up-facing slanted surface is none of them (`other`).
enum LevelSurfaceClass { case up, down, slope, wall, other }

func levelClassify(ny: Double) -> LevelSurfaceClass {
  if ny >= levelHorizontalCos { return .up }
  if ny <= -levelHorizontalCos { return .down }
  if ny < -levelVerticalSin { return .slope }
  if abs(ny) <= levelVerticalSin { return .wall }
  return .other
}

/// Angle of the relative rotation between two camera poses over `dt` seconds, deg/s; nil for a bad pose or dt.
func levelAngularSpeedDegPerSec(from a: simd_float4x4, to b: simd_float4x4, dt: Double) -> Double? {
  guard dt > 0, dt.isFinite, levelFinite(a), levelFinite(b) else { return nil }
  func rot(_ m: simd_float4x4) -> simd_float3x3 {
    simd_float3x3(SIMD3(m.columns.0.x, m.columns.0.y, m.columns.0.z), SIMD3(m.columns.1.x, m.columns.1.y, m.columns.1.z),
                  SIMD3(m.columns.2.x, m.columns.2.y, m.columns.2.z))
  }
  let r = rot(b) * rot(a).transpose
  let cosAngle = min(1, max(-1, Double(r.columns.0.x + r.columns.1.y + r.columns.2.z - 1) / 2))
  return acos(cosAngle) * 180 / .pi / dt
}

// MARK: - Height grid

struct LevelGridCell {
  var upCount: Int32 = 0, downCount: Int32 = 0
  /// Reservoirs of up to 24 heights, Int16 mm relative to the first frame's camera Y.
  var upHeights: [Int16] = [], downHeights: [Int16] = []
  var rangeCmSum: Float = 0, incidenceDegSum: Float = 0, downTiltDegSum: Float = 0
  var firstTick: Int32 = 0, lastTick: Int32 = 0
  /// LV-1c slope class (faces down, 15...75 degrees from straight down): the count lives here (it fits the struct's
  /// padding, so a cell stays 48 B); sums and the reservoir live in `LevelGrid.slopes`, for slope cells only.
  var slopeCount: Int32 = 0
  /// Up, down and slope samples: the divisor of the range and incidence means, which include the slope samples.
  var total: Int { Int(upCount) + Int(downCount) + Int(slopeCount) }

  /// One sample: counts, the deterministic reservoir slot (cell key, sample number, surface), the means' sums, last tick.
  mutating func add(key: Int32, up: Bool, mm: Int16, rangeM: Double, incidenceDeg: Double, tiltDeg: Double, tick: Int) {
    let count = up ? upCount + 1 : downCount + 1
    let slot = levelMix((UInt64(UInt32(bitPattern: key)) << 33) ^ (UInt64(count) << 1) ^ (up ? 0 : 1)) % UInt64(count)
    func place(_ heights: inout [Int16]) {
      if heights.count < levelReservoirSize {
        if heights.isEmpty { heights.reserveCapacity(levelReservoirSize) }   // one exact allocation, no growth garbage
        heights.append(mm)
      } else if Int(slot) < levelReservoirSize { heights[Int(slot)] = mm }
    }
    if up { upCount = count; place(&upHeights) } else {
      downCount = count; place(&downHeights)
      downTiltDegSum += Float(tiltDeg)
    }
    rangeCmSum += Float(rangeM * 100)
    incidenceDegSum += Float(incidenceDeg)
    lastTick = Int32(clamping: tick)
  }

  /// The cell side of a slope sample: count, range and incidence sums, last tick. Returns the new slope count.
  mutating func addSlope(rangeM: Double, incidenceDeg: Double, tick: Int) -> Int32 {
    slopeCount += 1
    rangeCmSum += Float(rangeM * 100)
    incidenceDegSum += Float(incidenceDeg)
    lastTick = Int32(clamping: tick)
    return slopeCount
  }
}

/// Per slope cell (LV-1c), kept beside the cells so the 120 000-cell grid pays nothing for cells without slope samples.
/// The azimuth of the camera-facing normal is atan2(n.x, n.z): 0 degrees = +Z, +90 = +X; the sums hold n.x/h and n.z/h
/// (h = hypot(n.x, n.z)), i.e. sin and cos of that angle, so the mean azimuth is atan2(sinSum, cosSum) and is right
/// across the +-180 wrap. The height reservoir (24) starts at the third slope sample (the first two cost the sums only).
struct LevelSlopeRecord {
  var tiltDegSum: Float = 0, sinSum: Float = 0, cosSum: Float = 0
  var heights: [Int16] = []

  /// `count` is the cell's slope count including this sample. The reservoir slot is drawn from its own stream (the
  /// up/down hash mixed once more) over the samples that reach the reservoir.
  mutating func add(key: Int32, count: Int32, mm: Int16, tiltDeg: Double, sinAz: Double, cosAz: Double) {
    tiltDegSum += Float(tiltDeg)
    sinSum += Float(sinAz)
    cosSum += Float(cosAz)
    guard count >= Int32(levelSlopeReservoirFrom) else { return }
    let seen = UInt64(count) - UInt64(levelSlopeReservoirFrom) + 1   // 1 for the first reservoir sample
    let slot = levelMix(levelMix((UInt64(UInt32(bitPattern: key)) << 33) ^ (UInt64(count) << 1) ^ 1) ^ 0x51_0BE5) % seen
    if heights.count < levelReservoirSize {
      if heights.isEmpty { heights.reserveCapacity(levelReservoirSize) }
      heights.append(mm)
    } else if Int(slot) < levelReservoirSize { heights[Int(slot)] = mm }
  }
}

struct LevelGridOutput {
  /// nil when `gridDropped`.
  var grid: [String: Any]?
  var gridDropped: Bool
  var gridBytes: Int
  /// False when a drop was decided from the estimate without building the JSON.
  var gridBytesMeasured: Bool
  var cellsKept: Int
  var cellsTotal: Int
  /// Values that were not finite and were written as the sentinel.
  var nonFinite: Int
  /// Kept cells with a mixed up or down side (LV-1c); 0 when the grid was dropped or its sparse sections were.
  var mixedCells = 0
  /// The sparse sections (`mixedUp`, `mixedDown`, `slope`) were emptied to fit the cap (the 13 columns are intact).
  var sectionsDropped = false
}

struct LevelGrid {
  let cellCap: Int
  var cells: [Int32: LevelGridCell] = [:]
  /// Slope sums and reservoirs of the cells with slope samples (same keys as `cells`).
  var slopes: [Int32: LevelSlopeRecord] = [:]
  var walls: WallStore
  /// Camera Y of the first accepted frame; the zero of the stored heights.
  private(set) var originY: Double?
  private(set) var cellCapHit = 0, heightOutOfRange = 0
  /// Slope samples refused because a new cell would pass the 80 % share of the cap (not part of `cellCapHit`).
  private(set) var slopeSamplesRefused = 0
  private(set) var framesUsed = 0, pointsUsed = 0, skippedFrames = 0, rangeDropped = 0
  /// Samples with a valid normal inside the range cut, and how they were classified (15 degree classes).
  private(set) var validSamples = 0, upSamples = 0, downSamples = 0, wallSamples = 0
  /// LV-1c: down-facing samples tilted 15...75 degrees from straight down (classified, whether or not a cell took them).
  private(set) var slopeSamples = 0

  init(cellCap: Int = levelGridCellCap, wallCap: Int = levelWallStoreCap) {
    self.cellCap = cellCap
    cells.reserveCapacity(min(cellCap, levelReserveCells))
    walls = WallStore(capacity: wallCap)
  }

  /// Folds one depth frame in. High-confidence pixels on a `stride` lattice; the normal always uses the 4 px
  /// neighbours. Bad frames (shape, non-finite pose or intrinsics) are skipped; returns the points taken: cell samples
  /// accepted by `addSample` / `addSlopeSample` plus wall-class points (a wall point already in the store still counts as taken).
  @discardableResult
  mutating func accumulate(_ frame: DepthFrameCopy, stride: Int, tick: Int, seconds: Double = 0,
                           angularSpeed: Double = 0) -> Int {
    let w = frame.width, h = frame.height, base = levelNormalBaselinePx
    guard w > base, h > base, frame.depth.count >= w * h, frame.confidence.count >= w * h, levelFinite(frame.transform),
          let projection = DepthProjection(intrinsics: frame.intrinsics, imageWidth: frame.imageWidth,
                                           imageHeight: frame.imageHeight, depthWidth: w, depthHeight: h) else {
      skippedFrames += 1
      return 0
    }
    let m = frame.transform
    let t = simd_double4x4(columns: (SIMD4<Double>(m.columns.0), SIMD4<Double>(m.columns.1), SIMD4<Double>(m.columns.2),
                                     SIMD4<Double>(m.columns.3)))
    let camera = SIMD3(t.columns.3.x, t.columns.3.y, t.columns.3.z)
    if originY == nil { originY = camera.y }
    func point(_ u: Int, _ v: Int) -> SIMD3<Double>? {
      let i = v * w + u
      guard frame.confidence[i] == 2 else { return nil }
      let d = Double(frame.depth[i])
      guard d.isFinite, d > 0 else { return nil }
      let c = projection.camera(u: Double(u), v: Double(v), depth: d)
      let p = t * SIMD4(c.x, c.y, c.z, 1)
      return SIMD3(p.x, p.y, p.z)
    }
    var used = 0
    for v in Swift.stride(from: 0, to: h - base, by: max(1, stride)) {
      for u in Swift.stride(from: 0, to: w - base, by: max(1, stride)) {
        guard let p = point(u, v), let right = point(u + base, v), let below = point(u, v + base) else { continue }
        var n = simd_cross(right - p, below - p)
        let length = simd_length(n)
        let toCamera = camera - p, range = simd_length(toCamera)
        guard length > 1e-12, range > 1e-6, range.isFinite else { continue }
        guard range <= levelMaxRangeM else { rangeDropped += 1; continue }
        n /= length
        if simd_dot(n, toCamera) < 0 { n = -n }
        validSamples += 1
        let incidence = acos(min(1, max(-1, simd_dot(n, toCamera) / range))) * 180 / .pi
        switch levelClassify(ny: n.y) {
        case .up:
          upSamples += 1
          if addSample(x: p.x, z: p.z, y: p.y, up: true, rangeM: range, incidenceDeg: incidence, tiltDeg: 0, tick: tick) { used += 1 }
        case .down:
          downSamples += 1
          let tilt = acos(min(1, max(-1, -n.y))) * 180 / .pi
          if addSample(x: p.x, z: p.z, y: p.y, up: false, rangeM: range, incidenceDeg: incidence, tiltDeg: tilt, tick: tick) { used += 1 }
        case .slope:
          slopeSamples += 1
          let tilt = acos(min(1, max(-1, -n.y))) * 180 / .pi
          if addSlopeSample(x: p.x, z: p.z, y: p.y, rangeM: range, incidenceDeg: incidence, tiltDeg: tilt, nx: n.x, nz: n.z, tick: tick) { used += 1 }
        case .wall:
          wallSamples += 1; used += 1
          walls.add(p, normal: n, seconds: seconds, angularSpeed: angularSpeed)
        case .other: break
        }
      }
    }
    if used > 0 { framesUsed += 1; pointsUsed += used }
    return used
  }

  /// The cell key and the height (mm, relative to the first frame's camera Y) of a point; nil when off the key range
  /// or a height beyond Int16 mm (`heightOutOfRange`). Finite inputs only (callers check).
  private mutating func locate(x: Double, z: Double, y: Double) -> (key: Int32, mm: Int16)? {
    guard abs(x) < 1500, abs(z) < 1500, let key = levelCellKey(ix: Int((x / levelGridCell).rounded(.down)),
                                                               iz: Int((z / levelGridCell).rounded(.down))) else { return nil }
    if originY == nil { originY = 0 }
    let mm = ((y - originY!) * 1000).rounded()
    guard abs(mm) <= 32767 else { heightOutOfRange += 1; return nil }
    return (key, Int16(mm))
  }

  /// One classified sample into its 5 cm cell. False when refused: non-finite input, off the key range, a height
  /// beyond Int16 mm, or a new cell over the cap (`cellCapHit`).
  @discardableResult
  mutating func addSample(x: Double, z: Double, y: Double, up: Bool, rangeM: Double, incidenceDeg: Double,
                          tiltDeg: Double, tick: Int) -> Bool {
    guard x.isFinite, z.isFinite, y.isFinite, rangeM.isFinite, incidenceDeg.isFinite, tiltDeg.isFinite,
          let (key, mm) = locate(x: x, z: z, y: y) else { return false }
    if cells.index(forKey: key) == nil {
      guard cells.count < cellCap else { cellCapHit += 1; return false }
    }
    // In place: a copy of the cell would share its reservoirs and copy them on every write.
    cells[key, default: LevelGridCell(firstTick: Int32(clamping: tick))]
      .add(key: key, up: up, mm: mm, rangeM: rangeM, incidenceDeg: incidenceDeg, tiltDeg: tiltDeg, tick: tick)
    return true
  }

  /// One slope-class sample (down-facing, 15...75 degrees from straight down) with the horizontal part (nx, nz) of its
  /// camera-facing normal (any scale, but not zero). Like `addSample`, plus: a slope sample creates a cell only while
  /// the grid holds less than 80 % of the cap (`slopeSamplesRefused`, not `cellCapHit`); an existing cell always takes it.
  @discardableResult
  mutating func addSlopeSample(x: Double, z: Double, y: Double, rangeM: Double, incidenceDeg: Double, tiltDeg: Double,
                               nx: Double, nz: Double, tick: Int) -> Bool {
    let h = hypot(nx, nz)
    guard x.isFinite, z.isFinite, y.isFinite, rangeM.isFinite, incidenceDeg.isFinite, tiltDeg.isFinite, h.isFinite, h > 1e-9,
          let (key, mm) = locate(x: x, z: z, y: y) else { return false }
    if cells.index(forKey: key) == nil {
      guard cells.count * 100 < cellCap * levelSlopeCellCapPercent else { slopeSamplesRefused += 1; return false }
    }
    let count = cells[key, default: LevelGridCell(firstTick: Int32(clamping: tick))]
      .addSlope(rangeM: rangeM, incidenceDeg: incidenceDeg, tick: tick)
    slopes[key, default: LevelSlopeRecord()].add(key: key, count: count, mm: mm, tiltDeg: tiltDeg, sinAz: nx / h, cosAz: nz / h)
    return true
  }

  /// Cells with enough slope samples to serialize a slope record (prevalence of the class, all cells).
  var slopeCells: Int { cells.values.reduce(0) { $0 + ($1.slopeCount >= Int32(levelSlopeMinSamples) ? 1 : 0) } }

  /// Flat, row-major integer arrays for the cells kept; heights relative to `floorY` (the processed floor).
  /// Over `maxBytes` of JSON, in this order: cells with fewer than 3 samples go first, then the three sparse sections are
  /// emptied (still present, `sectionsDropped`), then the grid is dropped (summary stays). A key list is never built
  /// twice. A set whose estimate (cells x `levelGridBytesPerCell`) is over the cap is not built at all
  /// (`gridBytes` is then that estimate, `gridBytesMeasured` false); anything nearer is built and measured, with the
  /// sparse LV-1c sections inside the measured JSON.
  func serialized(floorY: Double, maxBytes: Int = levelGridMaxBytes) -> LevelGridOutput {
    let all = cells.map { (key: $0.key, index: levelCellIndex($0.key)) }
      .sorted { ($0.index.iz, $0.index.ix) < ($1.index.iz, $1.index.ix) }.map { $0.key }
    func obviouslyOver(_ n: Int) -> Bool { n * levelGridBytesPerCell > maxBytes }
    let thick = all.filter { cells[$0]!.total >= 3 }
    var last: (grid: [String: Any], bytes: Int, kept: Int, nonFinite: Int, mixed: Int)?
    var estimate = all.count * levelGridBytesPerCell
    // (keys, with sections); the filter step is skipped when it removes nothing, the section-less step when it cannot help.
    var plan: [(keys: [Int32], sections: Bool)] = [(all, true)]
    if thick.count != all.count { plan.append((thick, true)) }
    plan.append((thick, false))
    for step in plan {
      estimate = step.keys.count * levelGridBytesPerCell
      guard !obviouslyOver(step.keys.count) else { continue }
      let built = build(step.keys, floorY: floorY, sections: step.sections)
      last = built
      if built.bytes <= maxBytes {
        return LevelGridOutput(grid: built.grid, gridDropped: false, gridBytes: built.bytes, gridBytesMeasured: true,
                               cellsKept: built.kept, cellsTotal: cells.count, nonFinite: built.nonFinite, mixedCells: built.mixed,
                               sectionsDropped: !step.sections)
      }
    }
    return LevelGridOutput(grid: nil, gridDropped: true, gridBytes: last?.bytes ?? estimate, gridBytesMeasured: last != nil,
                           cellsKept: 0, cellsTotal: cells.count, nonFinite: last?.nonFinite ?? 0, mixedCells: 0)
  }

  /// `keys` is the final kept list of this attempt: the `row` of the sparse sections (`mixedUp`, `mixedDown`, `slope`)
  /// indexes it (so `ix[row]`, `iz[row]`), which is why they are built here and not before the cells are chosen. The
  /// sections are always present (empty arrays when nothing qualifies or `sections` is false); heights share the floor
  /// shift of the columns.
  private func build(_ keys: [Int32], floorY: Double, sections: Bool = true) -> (grid: [String: Any], bytes: Int, kept: Int, nonFinite: Int, mixed: Int) {
    var bad = 0
    func int(_ v: Double) -> Int {
      guard v.isFinite, abs(v) < 1e9 else { bad += 1; return levelGridSentinel }
      return Int(v.rounded())
    }
    let indices = keys.map { levelCellIndex($0) }
    let ix0 = indices.map { $0.ix }.min() ?? 0, iz0 = indices.map { $0.iz }.min() ?? 0
    let cols = (indices.map { $0.ix }.max() ?? ix0) - ix0 + 1, rows = (indices.map { $0.iz }.max() ?? iz0) - iz0 + 1
    let shiftMm = ((originY ?? 0) - floorY) * 1000
    var columns: [String: [Int]] = [:]
    for name in ["ix", "iz", "upCount", "upMedianMm", "upMadMm", "downCount", "downMedianMm", "downMadMm",
                 "downTiltDeciDeg", "rangeCm", "incidenceDeg", "firstTick", "lastTick"] { columns[name] = [] }
    func stats(_ heights: [Int16]) -> (Int, Int) {
      guard !heights.isEmpty else { return (levelGridSentinel, levelGridSentinel) }
      let values = heights.map { Double($0) }, median = levelMedian(values)
      return (int(median + shiftMm), int(levelMAD(values, median: median)))
    }
    let mixedNames = ["row", "lowMm", "lowMadMm", "lowN", "highMm", "highMadMm", "highN"]
    let slopeNames = ["row", "count", "medianMm", "madMm", "tiltDeciDeg", "azimuthDeg"]
    func empty(_ names: [String]) -> [String: [Int]] { Dictionary(uniqueKeysWithValues: names.map { ($0, [Int]()) }) }
    var mixedUp = empty(mixedNames), mixedDown = empty(mixedNames), slope = empty(slopeNames), mixedCells = 0
    func mixed(_ heights: [Int16], row: Int, into section: inout [String: [Int]]) -> Bool {
      guard let s = levelModeSplit(heights) else { return false }
      let values = [row, int(s.low.median + shiftMm), int(s.low.mad), s.low.n, int(s.high.median + shiftMm), int(s.high.mad), s.high.n]
      for (name, value) in zip(mixedNames, values) { section[name]!.append(value) }
      return true
    }
    for (row, (key, index)) in zip(keys, indices).enumerated() {
      let c = cells[key]!, n = Double(c.total)
      let up = stats(c.upHeights), down = stats(c.downHeights)
      let values: [(String, Int)] = [
        ("ix", index.ix - ix0), ("iz", index.iz - iz0), ("upCount", Int(c.upCount)), ("upMedianMm", up.0), ("upMadMm", up.1),
        ("downCount", Int(c.downCount)), ("downMedianMm", down.0), ("downMadMm", down.1),
        ("downTiltDeciDeg", c.downCount > 0 ? int(Double(c.downTiltDegSum) / Double(c.downCount) * 10) : levelGridSentinel),
        // rangeCm and incidenceDeg are means over every class of the cell (up, down and slope samples), n = `total`.
        ("rangeCm", int(Double(c.rangeCmSum) / n)), ("incidenceDeg", int(Double(c.incidenceDegSum) / n)),
        ("firstTick", Int(c.firstTick)), ("lastTick", Int(c.lastTick)),
      ]
      for (name, value) in values { columns[name]!.append(value) }
      guard sections else { continue }
      let isMixedUp = mixed(c.upHeights, row: row, into: &mixedUp), isMixedDown = mixed(c.downHeights, row: row, into: &mixedDown)
      if isMixedUp || isMixedDown { mixedCells += 1 }
      if c.slopeCount >= Int32(levelSlopeMinSamples) {
        let r = slopes[key] ?? LevelSlopeRecord(), heights = stats(r.heights)
        // Mean azimuth of the unit horizontal normals (0 = +Z, +90 = +X); a resultant of zero (opposite normals) reads 0.
        var azimuth = int(atan2(Double(r.sinSum), Double(r.cosSum)) * 180 / .pi)
        if azimuth == -180 { azimuth = 180 }
        let sv = [row, Int(c.slopeCount), heights.0, heights.1, int(Double(r.tiltDegSum) / Double(c.slopeCount) * 10), azimuth]
        for (name, value) in zip(slopeNames, sv) { slope[name]!.append(value) }
      }
    }
    var grid: [String: Any] = ["origin": [ix0, iz0], "cols": cols, "rows": rows, "cells": keys.count, "nonFinite": bad]
    for (name, list) in columns { grid[name] = list }
    grid["mixedUp"] = mixedUp; grid["mixedDown"] = mixedDown; grid["slope"] = slope   // before the bytes are measured
    let bytes = JSONSerialization.isValidJSONObject(grid) ? ((try? JSONSerialization.data(withJSONObject: grid))?.count ?? Int.max) : Int.max
    return (grid, bytes, keys.count, bad, mixedCells)
  }
}

// MARK: - Wall store

private struct WallKey: Hashable {
  let x: Int16, y: Int16, z: Int16
  let bucket: UInt8
}

struct LevelWallPoint {
  var x: Float, y: Float, z: Float
  /// Unit horizontal normal.
  var nx: Float, nz: Float
  var timeBucket: UInt8, speedBucket: UInt8
}

func levelTimeBucket(seconds: Double) -> UInt8 {
  guard seconds.isFinite, seconds > 0 else { return 0 }
  return UInt8(min(3.0, (seconds / 30).rounded(.down)))
}

/// < 20, 20...60 and > 60 deg/s; an unknown (non-finite) speed counts as the slowest bucket.
func levelSpeedBucket(_ degPerSec: Double) -> UInt8 {
  guard degPerSec.isFinite else { return 0 }
  return degPerSec < 20 ? 0 : (degPerSec <= 60 ? 1 : 2)
}

/// Wall-class points: first point per 5 cm voxel and 30 s time bucket. The cap is per time bucket (capacity / 4 each),
/// so a long scan keeps its late buckets.
struct WallStore {
  let capacity: Int
  private(set) var points: [LevelWallPoint] = []
  private var keys = Set<WallKey>()
  private var perBucket = [Int](repeating: 0, count: 4)
  /// Refused new keys per time bucket because that bucket was full.
  private(set) var capHitByBucket = [Int](repeating: 0, count: 4)
  /// Stored points whose angular speed was unknown (counted in the slowest speed bucket).
  private(set) var unknownSpeedCount = 0
  var capHit: Int { capHitByBucket.reduce(0, +) }

  init(capacity: Int = levelWallStoreCap) {
    self.capacity = capacity
    points.reserveCapacity(min(capacity, levelReserveCells))
    keys.reserveCapacity(min(capacity, levelReserveCells))
  }

  /// True when the point was stored (not a duplicate key, not over its bucket's cap, finite, mostly horizontal normal).
  @discardableResult
  mutating func add(_ p: SIMD3<Double>, normal n: SIMD3<Double>, seconds: Double, angularSpeed: Double) -> Bool {
    let horizontal = hypot(n.x, n.z)
    guard p.x.isFinite, p.y.isFinite, p.z.isFinite, horizontal.isFinite, horizontal > 0.5,
          abs(p.x) < 1500, abs(p.y) < 1500, abs(p.z) < 1500 else { return false }
    let bucket = levelTimeBucket(seconds: seconds)
    let key = WallKey(x: Int16((p.x / levelGridCell).rounded(.down)), y: Int16((p.y / levelGridCell).rounded(.down)),
                      z: Int16((p.z / levelGridCell).rounded(.down)), bucket: bucket)
    guard !keys.contains(key) else { return false }
    guard perBucket[Int(bucket)] < max(1, capacity / 4) else { capHitByBucket[Int(bucket)] += 1; return false }
    keys.insert(key)
    perBucket[Int(bucket)] += 1
    if !angularSpeed.isFinite { unknownSpeedCount += 1 }
    points.append(LevelWallPoint(x: Float(p.x), y: Float(p.y), z: Float(p.z), nx: Float(n.x / horizontal),
                                 nz: Float(n.z / horizontal), timeBucket: bucket, speedBucket: levelSpeedBucket(angularSpeed)))
    return true
  }

  /// A copy with the rigid transform applied to the stored positions and normals and `dy` added to every height (for
  /// chaining a live -> processed fit: RoomRigidFit has a Y translation, and the band and openings are heights).
  func applying(_ t: LevelRigid2D, dy: Double = 0) -> WallStore {
    var copy = self
    for i in copy.points.indices {
      let p = t.apply(SIMD2(Double(points[i].x), Double(points[i].z)))
      let n = t.rotate(SIMD2(Double(points[i].nx), Double(points[i].nz)))
      copy.points[i].x = Float(p.x); copy.points[i].z = Float(p.y)
      copy.points[i].y = Float(Double(points[i].y) + dy)
      copy.points[i].nx = Float(n.x); copy.points[i].nz = Float(n.y)
    }
    return copy
  }
}

// MARK: - Walls and registration

/// Rigid motion in the XZ plane about Y, same sense as `RoomRigidFit`: positive yaw rotates X toward -Z.
/// p' = pivot + R(yaw) (p - pivot) + translation (pivot zero gives RoomRigidFit's p' = R p + t).
struct LevelRigid2D: Equatable {
  var yaw = 0.0
  var pivot = SIMD2<Double>(0, 0)
  var translation = SIMD2<Double>(0, 0)

  func rotate(_ v: SIMD2<Double>) -> SIMD2<Double> {
    let c = cos(yaw), s = sin(yaw)
    return SIMD2(c * v.x + s * v.y, -s * v.x + c * v.y)
  }
  func apply(_ p: SIMD2<Double>) -> SIMD2<Double> { pivot + rotate(p - pivot) + translation }
  /// The same motion about the origin: p' = R(yaw) p + originTranslation, i.e. `apply(0)`. This is `RoomRigidFit`'s
  /// (translationX, translationZ); `translation` alone is the shift after rotating about `pivot`.
  var originTranslation: SIMD2<Double> { apply(SIMD2(0, 0)) }
  var originTranslationCm: SIMD2<Double> { originTranslation * 100 }
  var yawDeg: Double { yaw * 180 / .pi }
  var translationCm: SIMD2<Double> { translation * 100 }
}

/// An opening of a wall as intervals: along the wall from its start point `a`, and above the floor, metres.
struct LevelWallOpening {
  var from: Double, to: Double, bottom: Double, top: Double
}

/// A wall as plain values (XZ segment, floor Y, height) so registration is host-testable without RoomPlan.
struct LevelWall {
  var id: Int
  var a: SIMD2<Double>, b: SIMD2<Double>
  var floorY: Double, height: Double
  var openings: [LevelWallOpening] = []
  var curved = false
  /// LV-1d: +1 / -1 when the room lies on the +n / -n side (n = (-d.y, d.x)), known from the processed floor polygon;
  /// 0: infer it from the other walls (`levelFrames`).
  var roomSide = 0
}

let levelWallBandLow = 1.0, levelWallBandTopMargin = 0.3
let levelWallOpeningMargin = 0.1, levelWallSlack = 0.2
let levelCoarseRange = 1.5, levelCoarseBin = 0.02, levelFineWindow = 0.10
let levelNormalCos = cos(20.0 * Double.pi / 180)
/// LV-1d: a depth point belongs to a wall only on the room side of its plane within -0.25 m (behind) ... +0.25 m (in front).
/// The front limit must stay under the 31 cm cabinet face seen on L2 (the first value, 0.40, took it); the behind limit
/// is the same so a depth/wall misregistration of up to 25 cm still acquires. Larger start offsets (the 36 cm live ->
/// processed placement on L1) are not matched: solve them first (LV-2 section 14, Rev 5).
let levelSideBehind = 0.25, levelSideFront = 0.25

private struct WallFrame {
  let id: Int
  let a: SIMD2<Double>, d: SIMD2<Double>, n: SIMD2<Double>
  let length: Double, floorY: Double, low: Double, high: Double
  let openings: [LevelWallOpening]
  /// LV-1d: +1 when the room lies on the `n` side of the wall, -1 when on the other side (set by `levelFrames`).
  var roomSign = 1.0
  /// LV-1d: the room side was a guess (lone wall, or both sides hit walls at similar distances).
  var roomSideAmbiguous = false
  /// LV-1d: the side band in metres (behind, in front); the constants unless a test widens them.
  var bandBehind = levelSideBehind, bandFront = levelSideFront

  /// Planar walls with a usable length and a non-empty height band only.
  init?(_ w: LevelWall) {
    let v = w.b - w.a, length = simd_length(v)
    guard !w.curved, length.isFinite, length > 0.3, w.floorY.isFinite, w.height.isFinite,
          w.height - levelWallBandTopMargin > levelWallBandLow else { return nil }
    id = w.id; a = w.a; d = v / length; n = SIMD2(-d.y, d.x)
    self.length = length; floorY = w.floorY
    low = levelWallBandLow; high = w.height - levelWallBandTopMargin
    openings = w.openings
  }

  /// Legacy compatibility: normal within 20 degrees (either way), projection on the wall with 20 cm slack, inside the height
  /// band, outside the openings (10 cm margin), within the +-1.5 m search. Returns the signed distance along `n`.
  private func legacyDistance(_ p: LevelWallPoint) -> Double? {
    guard abs(Double(p.nx) * n.x + Double(p.nz) * n.y) >= levelNormalCos else { return nil }
    let height = Double(p.y) - floorY
    guard height >= low, height <= high else { return nil }
    let r = SIMD2(Double(p.x), Double(p.z)) - a
    let along = simd_dot(r, d), s = simd_dot(r, n)
    guard along >= -levelWallSlack, along <= length + levelWallSlack, abs(s) <= levelCoarseRange else { return nil }
    for o in openings where along >= o.from - levelWallOpeningMargin && along <= o.to + levelWallOpeningMargin
      && height >= o.bottom - levelWallOpeningMargin && height <= o.top + levelWallOpeningMargin { return nil }
    return s
  }

  /// LV-1d: nil when the point is not compatible at all; `ok` false when it passes the legacy tests but is on the wrong
  /// side (outside -0.10 ... +0.40 m on the room side) or its normal does not face the room (signed dot, not abs). The
  /// stored point always has a horizontal normal (WallStore.add), so no camera-direction fallback is needed.
  func match(_ p: LevelWallPoint) -> (s: Double, ok: Bool)? {
    guard let s = legacyDistance(p) else { return nil }
    let side = s * roomSign, facing = (Double(p.nx) * n.x + Double(p.nz) * n.y) * roomSign
    return (s, facing >= levelNormalCos && side >= -bandBehind && side <= bandFront)
  }
}

/// LV-1d: frames of the planar walls with their room side. A wall's own `roomSide` (from the processed floor polygon) wins.
/// Otherwise rays along +-n from its middle look for other walls 0.5 m or more away: one side hit -> the room is there;
/// both sides hit -> the nearer hit is inward, and the wall is `roomSideAmbiguous` when the two distances are within 40 %;
/// no hit -> +n (RoomPlan's z axis), ambiguous. Known limit: a free-standing partition gets one face as its room side.
private func levelFrames(_ walls: [LevelWall], band: (behind: Double, front: Double) = (levelSideBehind, levelSideFront)) -> [WallFrame] {
  var frames: [WallFrame] = [], explicit: [Int] = []
  for w in walls { if let f = WallFrame(w) { frames.append(f); explicit.append(w.roomSide) } }
  for i in frames.indices { frames[i].bandBehind = band.behind; frames[i].bandFront = band.front }
  func cross(_ u: SIMD2<Double>, _ v: SIMD2<Double>) -> Double { u.x * v.y - u.y * v.x }
  for i in frames.indices {
    if explicit[i] != 0 { frames[i].roomSign = explicit[i] > 0 ? 1 : -1; continue }
    let f = frames[i], mid = f.a + f.d * f.length / 2
    func hits(_ dir: SIMD2<Double>) -> (count: Int, nearest: Double) {
      var count = 0, nearest = Double.infinity
      for (j, g) in frames.enumerated() where j != i {
        let denom = cross(dir, g.d)
        guard abs(denom) > 1e-6 else { continue }
        let w = g.a - mid, t = cross(w, g.d) / denom, u = cross(w, dir) / denom
        if t > 0.5 && u >= -levelWallSlack && u <= g.length + levelWallSlack { count += 1; nearest = min(nearest, t) }
      }
      return (count, nearest)
    }
    let plus = hits(f.n), minus = hits(-f.n)
    if plus.count > 0 && minus.count == 0 { frames[i].roomSign = 1 }
    else if minus.count > 0 && plus.count == 0 { frames[i].roomSign = -1 }
    else if plus.count > 0 {
      frames[i].roomSign = plus.nearest <= minus.nearest ? 1 : -1
      frames[i].roomSideAmbiguous = min(plus.nearest, minus.nearest) > 0.6 * max(plus.nearest, minus.nearest)
    } else { frames[i].roomSign = 1; frames[i].roomSideAmbiguous = true }
  }
  return frames
}

/// LV-1d: sets each wall's `roomSide` from a point-in-polygon test of the processed floor polygon (probe 0.15 m either
/// side of the middle): exactly one side inside decides; otherwise the wall keeps 0 and the rays decide.
func levelRoomSides(_ walls: [LevelWall], inside: (Double, Double) -> Bool) -> [LevelWall] {
  walls.map { w in
    var out = w
    let v = w.b - w.a, length = simd_length(v)
    guard length > 1e-6, !w.curved else { return out }
    let d = v / length, n = SIMD2(-d.y, d.x), mid = (w.a + w.b) / 2
    let plus = inside(mid.x + n.x * 0.15, mid.y + n.y * 0.15), minus = inside(mid.x - n.x * 0.15, mid.y - n.y * 0.15)
    if plus != minus { out.roomSide = plus ? 1 : -1 }
    return out
  }
}

struct LevelBucketStat: Equatable {
  var matched = 0
  /// Median and MAD (not scaled) of the signed distance to the wall, cm.
  var peakCm = 0.0, madCm = 0.0
}

struct LevelWallStats {
  var id: Int
  var compatible: Int
  var matchedFraction: Double
  var coarseOffsetCm: Double
  var all: LevelBucketStat
  /// 0-30 s, 30-60 s, 60-90 s, after 90 s.
  var byTime: [LevelBucketStat]
  /// < 20, 20-60, > 60 deg/s.
  var bySpeed: [LevelBucketStat]
  /// LV-1d: points compatible under the old rules but refused (wrong side of the plane, outside the band, or the normal
  /// faces away from the room); points compatible here that a nearer wall took; +1/-1: the room side of the wall.
  var rejectedOppositeSide = 0
  var reassigned = 0
  var roomSide = 1
  var roomSideAmbiguous = false
  var matched: Int { all.matched }
  /// LV-1d: only walls with at least `levelMinWallMatches` matched points count in the fit and the totals.
  var counted: Bool { all.matched >= levelMinWallMatches }
}

struct LevelRegistration {
  var walls: [LevelWallStats]
  var skippedWalls: Int
  var compatible: Int, matched: Int
  var matchedFraction: Double
  /// LV-1d: walls with fewer than `levelMinWallMatches` matched points (reported per wall, not in the totals).
  var smallWalls = 0
  /// RMS distance to the wall lines of all matched points, cm.
  var rmsCm: Double
}

private typealias WallMatch = (wall: Int, point: Int, s: Double)

private func bucketStat(_ values: [Double]) -> LevelBucketStat {
  let median = levelMedian(values)
  return LevelBucketStat(matched: values.count, peakCm: median * 100, madCm: levelMAD(values, median: median) * 100)
}

/// Coarse then fine matching of every wall: the densest 22 cm window of the 2 cm histogram over +-1.5 m gives the
/// coarse offset, points within +-10 cm of it are the matches. LV-1d: a point is compatible only on the room side of a wall
/// (`WallFrame.match`) and goes to the NEAREST compatible wall only; `matches` hold the walls with enough points.
private func levelMatch(_ store: WallStore, frames: [WallFrame], collect: Bool) -> (stats: [LevelWallStats], matches: [WallMatch]) {
  var stats: [LevelWallStats] = [], matches: [WallMatch] = []
  let bins = Int((2 * levelCoarseRange / levelCoarseBin).rounded())
  var assigned = [[(index: Int, s: Double)]](repeating: [], count: frames.count)
  var rejected = [Int](repeating: 0, count: frames.count), reassigned = [Int](repeating: 0, count: frames.count)
  for (i, p) in store.points.enumerated() {
    var best: (wall: Int, s: Double)?, accepted: [Int] = []
    for (wi, frame) in frames.enumerated() {
      guard let m = frame.match(p) else { continue }
      if !m.ok { rejected[wi] += 1; continue }
      accepted.append(wi)
      if best == nil || abs(m.s) < abs(best!.s) { best = (wi, m.s) }
    }
    guard let b = best else { continue }
    assigned[b.wall].append((i, b.s))
    for wi in accepted where wi != b.wall { reassigned[wi] += 1 }
  }
  for (wi, frame) in frames.enumerated() {
    let compatible = assigned[wi]
    var histogram = [Int](repeating: 0, count: bins)
    for c in compatible { histogram[min(bins - 1, max(0, Int(((c.s + levelCoarseRange) / levelCoarseBin).rounded(.down))))] += 1 }
    // Densest 22 cm window of the histogram; among equal windows the middle of the tied run (no pull toward 0),
    // then recentred on the median of the points inside it.
    var bestSum = 0, firstTie = 0, lastTie = 0
    for centre in 0..<bins {
      let sum = histogram[max(0, centre - 5)...min(bins - 1, centre + 5)].reduce(0, +)
      if sum > bestSum { bestSum = sum; firstTie = centre; lastTie = centre } else if sum == bestSum && sum > 0 { lastTie = centre }
    }
    var coarse = 0.0
    if bestSum > 0 {
      let centre = (firstTie + lastTie) / 2
      let low = -levelCoarseRange + Double(centre - 5) * levelCoarseBin, high = -levelCoarseRange + Double(centre + 6) * levelCoarseBin
      coarse = levelMedian(compatible.map { $0.s }.filter { $0 >= low && $0 < high })
    }
    var all: [Double] = [], mine: [WallMatch] = []
    var byTime = [[Double]](repeating: [], count: 4), bySpeed = [[Double]](repeating: [], count: 3)
    for (i, s) in compatible where abs(s - coarse) <= levelFineWindow {
      all.append(s)
      byTime[Int(store.points[i].timeBucket)].append(s); bySpeed[Int(store.points[i].speedBucket)].append(s)
      if collect { mine.append((wi, i, s)) }
    }
    stats.append(LevelWallStats(id: frame.id, compatible: compatible.count,
                                matchedFraction: compatible.isEmpty ? 0 : Double(all.count) / Double(compatible.count),
                                coarseOffsetCm: coarse * 100, all: bucketStat(all),
                                byTime: byTime.map(bucketStat), bySpeed: bySpeed.map(bucketStat),
                                rejectedOppositeSide: rejected[wi], reassigned: reassigned[wi], roomSide: Int(frame.roomSign), roomSideAmbiguous: frame.roomSideAmbiguous))
    if all.count >= levelMinWallMatches { matches += mine }
  }
  return (stats, matches)
}

private func registration(_ stats: [LevelWallStats], skipped: Int, matches: [WallMatch]) -> LevelRegistration {
  let counted = stats.filter { $0.counted }
  let compatible = counted.reduce(0) { $0 + $1.compatible }, matched = counted.reduce(0) { $0 + $1.matched }
  let rms = matches.isEmpty ? 0 : sqrt(matches.reduce(0) { $0 + $1.s * $1.s } / Double(matches.count)) * 100
  return LevelRegistration(walls: stats, skippedWalls: skipped, compatible: compatible, matched: matched,
                           matchedFraction: compatible == 0 ? 0 : Double(matched) / Double(compatible),
                           smallWalls: stats.count - counted.count, rmsCm: rms)
}

/// Per-wall and whole-room matching statistics of the stored points against the walls (curved walls are skipped).
func levelRegister(_ store: WallStore, walls: [LevelWall], band: (behind: Double, front: Double) = (levelSideBehind, levelSideFront)) -> LevelRegistration {
  let frames = levelFrames(walls, band: band)
  let result = levelMatch(store, frames: frames, collect: true)
  return registration(result.stats, skipped: walls.count - frames.count, matches: result.matches)
}

struct LevelFit {
  /// Depth -> walls, about the room centroid (`transform.pivot`); `originTranslation` is the same motion about the origin.
  var transform: LevelRigid2D
  var originTranslation: SIMD2<Double> { transform.originTranslation }
  var iterations: Int
  var converged: Bool
  /// Matched wall normals span less than 30 degrees (or too few matches): the weak direction was not solved.
  var fitDegenerate: Bool
  var normalSpanDeg: Double
  var before: LevelRegistration
  var after: LevelRegistration
  /// LV-1d: the side band (m, behind = front) used for the matches and `before`; `after` is always the narrow band.
  var bandUsedM = levelSideFront
}

let levelHuberDelta = 0.05, levelMaxIterations = 10, levelMinSpanDeg = 30.0
/// LV-1d: a wall counts in the fit and in the reported totals with at least this many matched points (LV-1 section 7; was 20).
let levelMinWallMatches = 200

/// 2D point-to-line ICP, depth -> walls: yaw about the centroid of the walls, then X/Z; matches are re-found each
/// iteration (coarse + fine window), Huber weights at 5 cm, at most 10 iterations. When the matched wall normals
/// span less than 30 degrees only yaw and the translation along their mean direction are solved.
func levelFit(_ store: WallStore, walls: [LevelWall], maxIterations: Int = levelMaxIterations,
              huberDelta: Double = levelHuberDelta, bandM: Double = levelSideFront) -> LevelFit {
  let frames = levelFrames(walls, band: (bandM, bandM))
  let before = levelRegister(store, walls: walls, band: (bandM, bandM))
  let mids = walls.map { ($0.a + $0.b) / 2 }.filter { $0.x.isFinite && $0.y.isFinite }
  let pivot = mids.isEmpty ? SIMD2<Double>(0, 0) : mids.reduce(SIMD2<Double>(0, 0), +) / Double(mids.count)
  var transform = LevelRigid2D(yaw: 0, pivot: pivot, translation: SIMD2(0, 0))
  var iterations = 0, converged = false, degenerate = true, span = 0.0
  while iterations < maxIterations && !frames.isEmpty {
    let movedStore = store.applying(transform), moved = movedStore.points
    let (stats, matches) = levelMatch(movedStore, frames: frames, collect: true)
    guard matches.count >= 3 else { break }
    // Conditioning: line-direction span of the normals of walls with enough matches.
    let angles = zip(frames, stats).filter { $0.1.matched >= levelMinWallMatches }
      .map { atan2($0.0.n.y, $0.0.n.x).truncatingRemainder(dividingBy: .pi) }
    span = 0
    for a in angles { for b in angles {
      let d = abs(a - b).truncatingRemainder(dividingBy: .pi)
      span = max(span, min(d, .pi - d) * 180 / .pi)
    } }
    degenerate = span < levelMinSpanDeg
    var s2 = SIMD3<Double>(0, 0, 0)   // Sxx, Sxz, Szz of the weighted normals (strong direction)
    var rows: [(j: SIMD3<Double>, w: Double, s: Double, n: SIMD2<Double>)] = []
    for m in matches {
      let n = frames[m.wall].n, q = moved[m.point]
      let w = abs(m.s) <= huberDelta ? 1 : huberDelta / abs(m.s)
      let rel = SIMD2(Double(q.x), Double(q.z)) - pivot
      rows.append((SIMD3(n.x * rel.y - n.y * rel.x, n.x, n.y), w, m.s, n))
      s2 += w * SIMD3(n.x * n.x, n.x * n.y, n.y * n.y)
    }
    var delta = 0.0, shift = SIMD2<Double>(0, 0)
    var solved = false
    if !degenerate {
      var a = simd_double3x3(0), b = SIMD3<Double>(0, 0, 0)
      for r in rows { a += simd_double3x3(columns: (r.j * r.w * r.j.x, r.j * r.w * r.j.y, r.j * r.w * r.j.z)); b -= r.w * r.s * r.j }
      let trace = a.columns.0.x + a.columns.1.y + a.columns.2.z
      if abs(a.determinant) > 1e-9 * trace * trace * trace {
        let x = a.inverse * b
        delta = x.x; shift = SIMD2(x.y, x.z); solved = true
      } else { degenerate = true }
    }
    if degenerate {
      let angle = 0.5 * atan2(2 * s2.y, s2.x - s2.z), u = SIMD2(cos(angle), sin(angle))
      var a00 = 0.0, a01 = 0.0, a11 = 0.0, b0 = 0.0, b1 = 0.0
      for r in rows {
        let j1 = simd_dot(r.n, u)
        a00 += r.w * r.j.x * r.j.x; a01 += r.w * r.j.x * j1; a11 += r.w * j1 * j1
        b0 -= r.w * r.s * r.j.x; b1 -= r.w * r.s * j1
      }
      let det = a00 * a11 - a01 * a01
      if abs(det) > 1e-9 * (a00 + a11) * (a00 + a11) {
        delta = (b0 * a11 - b1 * a01) / det
        shift = u * ((a00 * b1 - a01 * b0) / det); solved = true
      }
    }
    guard solved, delta.isFinite, shift.x.isFinite, shift.y.isFinite else { break }
    var step = transform
    step.yaw = delta; step.translation = SIMD2(0, 0)
    transform.translation = step.rotate(transform.translation) + shift
    transform.yaw += delta
    iterations += 1
    if abs(delta) < 5e-5 && simd_length(shift) < 1e-4 { converged = true; break }
  }
  let after = levelRegister(store.applying(transform), walls: walls)
  return LevelFit(transform: transform, iterations: iterations, converged: converged, fitDegenerate: degenerate,
                  normalSpanDeg: span, before: before, after: after, bandUsedM: bandM)
}

/// LV-1d, PROCESSED candidate only: the live -> processed placement can start far off (36 cm on L1, about 0.9 m for a
/// 13 degree yaw at 4 m), beyond the narrow band. Bands 0.25 -> 0.6 -> 1.0 m (behind = front): the first band where a wall
/// reaches `levelMinWallMatches` AND the next wider band does not bring more such walls (a partial acquisition would
/// leave the weak directions unsolved) is solved with; facing, nearest wall and the minimum apply in every pass. `after` is
/// re-registered with the narrow band. nil when even 1.0 m acquires nothing.
let levelProcessedBands = [0.25, 0.6, 1.0]
func levelFitProcessed(_ store: WallStore, walls: [LevelWall]) -> LevelFit? {
  let counts = levelProcessedBands.map { band in levelRegister(store, walls: walls, band: (band, band)).walls.filter { $0.counted }.count }
  for (i, band) in levelProcessedBands.enumerated() where counts[i] > 0 && (i == counts.count - 1 || counts[i + 1] <= counts[i]) {
    return levelFit(store, walls: walls, bandM: band)
  }
  return nil
}

// MARK: - LV-1b: surfaces -> walls, interruption, bridge helpers, assembly (additive; no behaviour above changes)

/// A RoomPlan surface as plain values, so the conversion to `LevelWall` is host-testable without RoomPlan.
struct LevelSurfaceInput {
  var identifier: String
  var parentIdentifier: String?
  var transform: simd_float4x4
  /// RoomPlan `Surface.dimensions`: x width, y height, z depth.
  var dimensions: SIMD3<Float>
  var curved: Bool
}

private func levelSurfaceFinite(_ s: LevelSurfaceInput) -> Bool {
  levelFinite(s.transform) && s.dimensions.x.isFinite && s.dimensions.y.isFinite && s.dimensions.x > 0 && s.dimensions.y > 0
}

/// Walls as XZ segments (centre -/+ half the width along the wall's X axis), floor Y = centre Y - height / 2. Each
/// opening (door, window, opening) goes to its `parentIdentifier` wall when that is among the walls, else to the nearest
/// wall whose plane is within 30 cm of the opening's centre and whose span (20 cm slack) contains it; its along and
/// vertical intervals come from the four corners. Walls and openings with a non-finite pose are dropped; `identifiers`
/// is parallel to `walls` and `LevelWall.id` is the index.
func levelWalls(walls: [LevelSurfaceInput], openings: [LevelSurfaceInput]) -> (walls: [LevelWall], identifiers: [String]) {
  var out: [LevelWall] = [], ids: [String] = []
  for w in walls where levelSurfaceFinite(w) {
    let x = SIMD2(Double(w.transform.columns.0.x), Double(w.transform.columns.0.z)), length = simd_length(x)
    guard length > 1e-6 else { continue }
    let d = x / length, c = SIMD2(Double(w.transform.columns.3.x), Double(w.transform.columns.3.z)), half = Double(w.dimensions.x) / 2
    out.append(LevelWall(id: out.count, a: c - d * half, b: c + d * half,
                         floorY: Double(w.transform.columns.3.y) - Double(w.dimensions.y) / 2, height: Double(w.dimensions.y),
                         openings: [], curved: w.curved))
    ids.append(w.identifier)
  }
  for o in openings where levelSurfaceFinite(o) {
    let w = Double(o.dimensions.x) / 2, h = Double(o.dimensions.y) / 2
    let corners = [(-w, -h), (w, -h), (w, h), (-w, h)].map { o.transform * SIMD4<Float>(Float($0.0), Float($0.1), 0, 1) }
    let centre = SIMD3(Double(o.transform.columns.3.x), Double(o.transform.columns.3.y), Double(o.transform.columns.3.z))
    func position(_ wall: LevelWall) -> (along: Double, side: Double, length: Double)? {
      let v = wall.b - wall.a, length = simd_length(v)
      guard length > 1e-6 else { return nil }
      let d = v / length, r = SIMD2(centre.x, centre.z) - wall.a
      return (simd_dot(r, d), simd_dot(r, SIMD2(-d.y, d.x)), length)
    }
    var target: Int?
    if let parent = o.parentIdentifier, let index = ids.firstIndex(of: parent) { target = index } else {
      var best = Double.infinity
      for (i, wall) in out.enumerated() {
        guard let f = position(wall) else { continue }
        if abs(f.side) <= 0.3, f.along >= -levelWallSlack, f.along <= f.length + levelWallSlack, abs(f.side) < best {
          best = abs(f.side); target = i
        }
      }
    }
    guard let i = target else { continue }
    let wall = out[i], v = wall.b - wall.a, length = simd_length(v), d = v / length
    let alongs = corners.map { simd_dot(SIMD2(Double($0.x), Double($0.z)) - wall.a, d) }
    let heights = corners.map { Double($0.y) - wall.floorY }
    guard let from = alongs.min(), let to = alongs.max(), let bottom = heights.min(), let top = heights.max(),
          from.isFinite, to.isFinite, bottom.isFinite, top.isFinite else { continue }
    out[i].openings.append(LevelWallOpening(from: from, to: to, bottom: bottom, top: top))
  }
  return (out, ids)
}

/// Interruption rule (spec 3.1): a tracking loss longer than 2 s, or a RoomPlan restart. The first one counts; the
/// caller stops folding frames into the grid from then on (LV-1 never merges across it). Tracking that is still
/// initialising at scan start (not normal before the first normal sample, often 1-3 s) is not a loss: non-normal time
/// is ignored until the first normal sample.
struct LevelInterruptionTracker {
  static let lossSeconds = 2.0
  /// `reasonCode` values: 0 none, 1 tracking loss over 2 s, 2 RoomPlan restart.
  static let reasonNone = 0, reasonTracking = 1, reasonRestart = 2
  private var lossStart: Double?
  private var hadNormal = false
  private(set) var interrupted = false
  private(set) var atSecond: Int?
  private(set) var reasonCode = LevelInterruptionTracker.reasonNone
  private(set) var restarts = 0

  /// One tap sample: tracking state and its frame timestamp (s); `second` is the scan second for the report.
  mutating func observe(trackingNormal: Bool, timestamp: Double, second: Int) {
    guard timestamp.isFinite else { return }
    if trackingNormal {
      hadNormal = true
      if let start = lossStart, timestamp - start > Self.lossSeconds { mark(Self.reasonTracking, second: second) }
      lossStart = nil
    } else if hadNormal {
      if let start = lossStart { if timestamp - start > Self.lossSeconds { mark(Self.reasonTracking, second: second) } }
      else { lossStart = timestamp }
    }
  }

  mutating func restart(second: Int) { restarts += 1; mark(Self.reasonRestart, second: second) }

  private mutating func mark(_ code: Int, second: Int) {
    guard !interrupted else { return }
    interrupted = true; atSecond = second; reasonCode = code
  }
}

// MARK: Sanitizing, bridge split

/// Drops non-finite Float/Double values and counts them: a dictionary key with such a value is omitted, and an array
/// containing one is omitted whole (its indices carry meaning). Strings, integers and booleans pass through. The
/// summary the JS bridge sees is numbers and booleans only; the grid has its own -32768 sentinel.
func levelSanitize(_ value: Any, replaced: inout Int) -> Any? {
  switch value {
  case let d as Double: if d.isFinite { return d }; replaced += 1; return nil
  case let f as Float: if f.isFinite { return f }; replaced += 1; return nil
  case let dict as [String: Any]:
    var out: [String: Any] = [:]
    for (k, v) in dict { if let clean = levelSanitize(v, replaced: &replaced) { out[k] = clean } }
    return out
  case let list as [Any]:
    var out: [Any] = [], dropped = false
    for v in list { if let clean = levelSanitize(v, replaced: &replaced) { out.append(clean) } else { dropped = true } }
    return dropped ? nil : out
  default: return value
  }
}

/// The scan result as it may be stored and bridged (spec 3.4): when it is not valid JSON, the offending `probe` and
/// `detector` keys are removed instead of failing the scan. Each key is judged alone first (so a bad detector does
/// not cost the probe), then, if the result is still invalid, `probe` and `detector` are dropped one at a time.
/// Validity is judged with `probe.level.grid` set aside: the grid is integers by construction and was validated
/// where it was built (off main), so the main thread does not walk its 4 MB again. `valid` is that verdict for the
/// returned result, so the caller needs no second pass.
func levelScanResultForStorage(_ result: [String: Any]) -> (result: [String: Any], removed: [String], valid: Bool) {
  var out = result, removed: [String] = []
  func valid(_ r: [String: Any]) -> Bool { JSONSerialization.isValidJSONObject(levelBridgeCopy(r)) }
  guard !valid(out) else { return (out, removed, true) }
  let keys = ["probe", "detector", "architecture"]   // an invalid architecture block is removed, never the scan (it was validated where it was built)
  func judged(_ key: String, _ value: Any) -> Any { key == "probe" ? (levelBridgeCopy(["probe": value])["probe"] ?? value) : value }
  for key in keys {
    if let v = out[key], !JSONSerialization.isValidJSONObject([key: judged(key, v)]) { out.removeValue(forKey: key); removed.append(key) }
  }
  for key in keys where !valid(out) && out[key] != nil {
    out.removeValue(forKey: key); removed.append(key)
  }
  return (out, removed, valid(out))
}

/// The dictionary that goes to JS: the same result without `probe.level.grid` (the summary stays; the grid is only
/// in the raw scan on the phone).
func levelBridgeCopy(_ result: [String: Any]) -> [String: Any] {
  guard var probe = result["probe"] as? [String: Any], var level = probe["level"] as? [String: Any], level["grid"] != nil else { return result }
  level.removeValue(forKey: "grid")
  probe["level"] = level
  var copy = result
  copy["probe"] = probe
  return copy
}
// LV-2b: the top-level `architecture` block (LV-2 4) is deliberately NOT stripped: JS types declare it (the numbers-only whitelist applies to `probe`
// only) and the raw scan store keeps the result unchanged. It is never uploaded: only the normalizer's room document leaves the phone.

// MARK: Cell summaries, histograms, levels, coverage

struct LevelCellSummary {
  /// Absolute cell indices (session frame, 5 cm).
  var ix: Int, iz: Int
  var upCount: Int, downCount: Int
  /// Median height in mm relative to the reference floor Y; nil without samples of that surface.
  var upMedianMm: Double?, downMedianMm: Double?
  var rangeCm: Double, downTiltDeg: Double
}

extension LevelGrid {
  /// One summary per cell, heights relative to `floorY` (the same shift as `serialized`).
  func summaries(floorY: Double) -> [LevelCellSummary] {
    let shift = ((originY ?? 0) - floorY) * 1000
    func median(_ heights: [Int16]) -> Double? {
      heights.isEmpty ? nil : levelMedian(heights.map { Double($0) }) + shift
    }
    return cells.map { key, c in
      let index = levelCellIndex(key), n = Double(max(1, c.total))
      return LevelCellSummary(ix: index.ix, iz: index.iz, upCount: Int(c.upCount), downCount: Int(c.downCount),
                              upMedianMm: median(c.upHeights), downMedianMm: median(c.downHeights),
                              rangeCm: Double(c.rangeCmSum) / n,
                              downTiltDeg: c.downCount > 0 ? Double(c.downTiltDegSum) / Double(c.downCount) : 0)
    }
  }
}

let levelHistogramMaxBins = 600
let levelHeightBinMm = 20.0
let levelRangeBinCm = 25.0
let levelLevelMinCells = 100
let levelLevelToleranceMm = 50.0

private func levelHistogramRows(_ bins: [Int: Int], unit: Double, key: String) -> [[String: Any]] {
  var kept = bins.sorted { $0.value != $1.value ? $0.value > $1.value : $0.key < $1.key }
  if kept.count > levelHistogramMaxBins { kept = Array(kept.prefix(levelHistogramMaxBins)) }
  return kept.sorted { $0.key < $1.key }.map { [key: Double($0.key) * unit, "count": $0.value] }
}

struct LevelHistograms {
  /// 2 cm bins of the cell medians relative to the processed floor, weighted by the cell's sample count.
  var up: [Int: Int] = [:], down: [Int: Int] = [:]
  /// 25 cm bins of the cell's mean camera range; 1 degree bins of the down cells' mean tilt.
  var range: [Int: Int] = [:], tilt: [Int: Int] = [:]
}

func levelHistograms(_ cells: [LevelCellSummary]) -> LevelHistograms {
  var h = LevelHistograms()
  for c in cells {
    if c.upCount > 0, let m = c.upMedianMm, m.isFinite { h.up[Int((m / levelHeightBinMm).rounded(.down)), default: 0] += c.upCount }
    if c.downCount > 0, let m = c.downMedianMm, m.isFinite { h.down[Int((m / levelHeightBinMm).rounded(.down)), default: 0] += c.downCount }
    if c.rangeCm.isFinite, c.upCount + c.downCount > 0 { h.range[Int((c.rangeCm / levelRangeBinCm).rounded(.down)), default: 0] += c.upCount + c.downCount }
    if c.downCount > 0, c.downTiltDeg.isFinite { h.tilt[Int(c.downTiltDeg.rounded(.down)), default: 0] += c.downCount }
  }
  return h
}

func levelHistogramsJSON(_ h: LevelHistograms) -> [String: Any] {
  ["binCm": levelHeightBinMm / 10, "rangeBinCm": levelRangeBinCm,
   "upHeights": levelHistogramRows(h.up, unit: levelHeightBinMm / 10, key: "cm"),
   "downHeights": levelHistogramRows(h.down, unit: levelHeightBinMm / 10, key: "cm"),
   "range": levelHistogramRows(h.range, unit: levelRangeBinCm, key: "cm"),
   "downTilt": levelHistogramRows(h.tilt, unit: 1, key: "deg")]
}

/// Heaviest up bin within +-10 cm of the processed floor, as its centre in cm (spec 3.3 step 4); nil without one.
func levelFloorDeltaCm(upHeights: [Int: Int]) -> Double? {
  let near = upHeights.filter { abs((Double($0.key) + 0.5) * levelHeightBinMm) <= 100 }
  guard let best = near.max(by: { $0.value != $1.value ? $0.value < $1.value : $0.key > $1.key }) else { return nil }
  return (Double(best.key) + 0.5) * levelHeightBinMm / 10
}

/// Floor or ceiling levels (mm relative to the processed floor) for the coverage count: cells of `surface` with at
/// least 3 samples, 2 cm bins, a window of +-2 bins (about 5 cm) scored by cell count; the best window first, then
/// further ones more than 10 cm from the chosen levels with at least 100 cells (0.25 m2), up to `maxLevels`.
/// `range` limits where a level may sit (mm relative to the processed floor).
func levelPickLevels(_ cells: [LevelCellSummary], up: Bool, range: ClosedRange<Double>, maxLevels: Int = 3) -> [Double] {
  var bins: [Int: Int] = [:]
  for c in cells {
    guard let m = up ? c.upMedianMm : c.downMedianMm, (up ? c.upCount : c.downCount) >= 3, m.isFinite, range.contains(m) else { continue }
    bins[Int((m / levelHeightBinMm).rounded(.down)), default: 0] += 1
  }
  func score(_ b: Int) -> Int { (b - 2...b + 2).reduce(0) { $0 + (bins[$1] ?? 0) } }
  var levels: [Double] = []
  while levels.count < maxLevels {
    var best: (bin: Int, score: Int)?
    for b in bins.keys.sorted() {
      let centre = (Double(b) + 0.5) * levelHeightBinMm
      if levels.contains(where: { abs($0 - centre) <= 100 }) { continue }
      let s = score(b)
      if best == nil || s > best!.score { best = (b, s) }
    }
    guard let pick = best, pick.score >= (levels.isEmpty ? 1 : levelLevelMinCells) else { break }
    var weighted = 0.0, total = 0.0
    for b in (pick.bin - 2...pick.bin + 2) { let n = Double(bins[b] ?? 0); weighted += n * (Double(b) + 0.5) * levelHeightBinMm; total += n }
    levels.append(weighted / total)
  }
  return levels
}

struct LevelCoverage: Equatable {
  var cells: Int
  var areaM2: Double
  var fraction: Double
}

/// Cells inside the room whose `surface` has at least 3 samples and a median within 5 cm of one of `levels` (mm);
/// area = cells x 0.0025 m2 over `areaM2` (the processed floor polygon). `inside` takes the cell centre (session frame).
func levelCoverage(_ cells: [LevelCellSummary], up: Bool, levels: [Double], areaM2: Double, inside: (Double, Double) -> Bool) -> LevelCoverage {
  guard !levels.isEmpty else { return LevelCoverage(cells: 0, areaM2: 0, fraction: 0) }
  var count = 0
  for c in cells {
    guard let m = up ? c.upMedianMm : c.downMedianMm, (up ? c.upCount : c.downCount) >= 3, m.isFinite,
          levels.contains(where: { abs($0 - m) <= levelLevelToleranceMm }),
          inside((Double(c.ix) + 0.5) * levelGridCell, (Double(c.iz) + 0.5) * levelGridCell) else { continue }
    count += 1
  }
  let area = Double(count) * levelGridCell * levelGridCell
  return LevelCoverage(cells: count, areaM2: area, fraction: areaM2 > 0 ? area / areaM2 : 0)
}

// MARK: Whole-room buckets and JSON

struct LevelRoomBucket: Equatable {
  var matched = 0
  /// RMS and median of the absolute distance to the wall lines (cm): signed distances of different walls do not add.
  var rmsCm = 0.0, medianAbsCm = 0.0
}

/// Whole-room matched points split like the per-wall ones: 4 time buckets and 3 angular-speed buckets.
func levelRoomBuckets(_ store: WallStore, walls: [LevelWall], bandM: Double = levelSideFront) -> (byTime: [LevelRoomBucket], bySpeed: [LevelRoomBucket]) {
  let frames = levelFrames(walls, band: (bandM, bandM))
  let matches = levelMatch(store, frames: frames, collect: true).matches
  var time = [[Double]](repeating: [], count: 4), speed = [[Double]](repeating: [], count: 3)
  for m in matches {
    let p = store.points[m.point]
    time[Int(p.timeBucket)].append(abs(m.s)); speed[Int(p.speedBucket)].append(abs(m.s))
  }
  func stat(_ v: [Double]) -> LevelRoomBucket {
    LevelRoomBucket(matched: v.count, rmsCm: v.isEmpty ? 0 : sqrt(v.reduce(0) { $0 + $1 * $1 } / Double(v.count)) * 100,
                    medianAbsCm: levelMedian(v) * 100)
  }
  return (time.map(stat), speed.map(stat))
}

private func levelBucketJSON(_ b: LevelBucketStat) -> [String: Any] { ["matched": b.matched, "peakCm": b.peakCm, "madCm": b.madCm] }
private func levelRoomBucketJSON(_ b: LevelRoomBucket) -> [String: Any] { ["matched": b.matched, "rmsCm": b.rmsCm, "medianAbsCm": b.medianAbsCm] }

/// Numbers and booleans only (the probe is whitelisted on the JS side): walls are identified by their index `id`.
func levelRegistrationJSON(_ r: LevelRegistration, buckets: (byTime: [LevelRoomBucket], bySpeed: [LevelRoomBucket])) -> [String: Any] {
  ["walls": r.walls.map { w -> [String: Any] in
     ["id": w.id, "compatible": w.compatible,
      "matched": w.matched, "matchedFraction": w.matchedFraction, "coarseOffsetCm": w.coarseOffsetCm,
      "peakCm": w.all.peakCm, "madCm": w.all.madCm,
      "rejectedOppositeSide": w.rejectedOppositeSide, "reassigned": w.reassigned, "roomSide": w.roomSide, "roomSideAmbiguous": w.roomSideAmbiguous,
      "byTime": w.byTime.map(levelBucketJSON), "bySpeed": w.bySpeed.map(levelBucketJSON)]
   },
   "skippedWalls": r.skippedWalls, "smallWalls": r.smallWalls, "compatible": r.compatible, "matched": r.matched, "matchedFraction": r.matchedFraction,
   "rmsCm": r.rmsCm, "byTime": buckets.byTime.map(levelRoomBucketJSON), "bySpeed": buckets.bySpeed.map(levelRoomBucketJSON)]
}

/// One fit with its before/after registration. `pivot` in metres, translations in cm; `originTranslationCm` is
/// `RoomRigidFit`'s convention (p' = R p + t), `translationCm` the shift after rotating about the pivot.
func levelFitJSON(_ fit: LevelFit, store: WallStore, walls: [LevelWall]) -> [String: Any] {
  let t = fit.transform
  return ["available": true, "yawDeg": t.yawDeg, "originTranslationCm": [t.originTranslationCm.x, t.originTranslationCm.y],
          "translationCm": [t.translationCm.x, t.translationCm.y], "pivot": [t.pivot.x, t.pivot.y],
          "iterations": fit.iterations, "converged": fit.converged, "fitDegenerate": fit.fitDegenerate,
          "normalSpanDeg": fit.normalSpanDeg, "bandUsedM": fit.bandUsedM,
          "before": levelRegistrationJSON(fit.before, buckets: levelRoomBuckets(store, walls: walls, bandM: fit.bandUsedM)),
          "after": levelRegistrationJSON(fit.after, buckets: levelRoomBuckets(store.applying(t), walls: walls))]
}

func levelWallListJSON(_ walls: [LevelWall]) -> [[String: Any]] {
  walls.map { w in
    ["id": w.id,
     "lengthCm": simd_length(w.b - w.a) * 100, "heightCm": w.height * 100, "curved": w.curved, "openings": w.openings.count]
  }
}

// MARK: Assembly at Done

struct LevelBuildInput: @unchecked Sendable {
  var liveWalls: [LevelWall] = []
  var processedWalls: [LevelWall] = []
  /// The app's live -> processed fit (`fitRoomWalls`) in `LevelRigid2D` form (pivot 0), its Y translation, and a
  /// report dictionary for it. nil: no fit, the processed registration runs on the unmoved store.
  var liveToProcessed: LevelRigid2D?
  var liveToProcessedDy = 0.0
  var liveToProcessedInfo: [String: Any] = ["available": false]
  /// Processed floor Y, floor polygon area and a point-in-polygon test in the processed frame (x, z).
  /// `floorPolygonSource`: 0 unknown, 1 the floor polygon, 2 wall edges (a fallback whose area is meaningless:
  /// `floorAreaM2` must then be 0 and the coverage fraction is omitted).
  var floorY = 0.0
  var floorAreaM2 = 0.0
  var floorPolygonSource = 0
  var insideProcessed: (Double, Double) -> Bool = { _, _ in true }
  var maxGridBytes = levelGridMaxBytes
  /// LV-2b: the real processed floor polygon corners (x, z), only when `floorPolygonSource == 1` (the wall-edge fallback gives no polygon: the
  /// architecture block is then `unplaced`), and the RoomPlan objects' footprints in the processed frame.
  var floorPolygon: [SIMD2<Double>] = []
  var floorObjects: [LevelFloorObject] = []
}

/// Everything §3.3-3.5 asks for at Done, from the grid and the walls: registration against live then processed walls,
/// histograms, vertical check, coverage and the serialized grid. Heavy: call off the main thread. The grid heights are
/// relative to the processed floor (the session-frame floor is `floorY` minus the fit's Y translation).
func levelAssemble(grid: LevelGrid, input: LevelBuildInput) -> [String: Any] { levelAssembleFull(grid: grid, input: input).level }

/// The assembled `probe.level` summary with the two wall fits it was made from (LV-2b: the extractor's alignment gate judges them).
struct LevelAssembled {
  var level: [String: Any]
  var liveFit: LevelFit?
  var processedFit: LevelFit?
  /// The processed floor Y minus the fit's Y translation: the zero of the grid heights.
  var sessionFloorY: Double
}

func levelAssembleFull(grid: LevelGrid, input: LevelBuildInput) -> LevelAssembled {
  func now() -> Double { ProcessInfo.processInfo.systemUptime }
  let begin = now()
  var out: [String: Any] = [:]
  let store = grid.walls

  var registration: [String: Any] = [:]
  registration["liveWalls"] = levelWallListJSON(input.liveWalls)
  registration["processedWalls"] = levelWallListJSON(input.processedWalls)
  var liveFit: LevelFit?, processedFit: LevelFit?
  if input.liveWalls.isEmpty { registration["live"] = ["available": false] } else {
    let fit = levelFit(store, walls: input.liveWalls)
    liveFit = fit
    registration["live"] = levelFitJSON(fit, store: store, walls: input.liveWalls)
  }
  let chained = input.liveToProcessed.map { store.applying($0, dy: input.liveToProcessedDy) } ?? store
  var processed: [String: Any] = ["liveToProcessed": input.liveToProcessedInfo]
  if input.processedWalls.isEmpty { processed["available"] = false; processed["reasonCode"] = 1 } else {
    // LV-1d: the processed floor polygon (when it is the real one) decides each wall's room side.
    let pw = input.floorPolygonSource == 1 ? levelRoomSides(input.processedWalls, inside: input.insideProcessed) : input.processedWalls
    if let f = levelFitProcessed(chained, walls: pw) {
      processedFit = f
      for (k, v) in levelFitJSON(f, store: chained, walls: pw) { processed[k] = v }
    } else { processed["available"] = false; processed["reasonCode"] = 2 }
  }
  registration["processed"] = processed
  let registerMs = (now() - begin) * 1000

  let sessionFloorY = input.floorY - (input.liveToProcessed == nil ? 0 : input.liveToProcessedDy)
  let gridStart = now()
  let output = grid.serialized(floorY: sessionFloorY, maxBytes: input.maxGridBytes)
  let gridBuildMs = (now() - gridStart) * 1000

  let cells = grid.summaries(floorY: sessionFloorY)
  let histograms = levelHistograms(cells)
  let toProcessed: (Double, Double) -> Bool = { x, z in
    if let t = input.liveToProcessed { let p = t.apply(SIMD2(x, z)); return input.insideProcessed(p.x, p.y) }
    return input.insideProcessed(x, z)
  }
  let floorLevels = levelPickLevels(cells, up: true, range: -100...600)
  let ceilingLevels = levelPickLevels(cells, up: false, range: 1800...4500)
  let floorCoverage = levelCoverage(cells, up: true, levels: floorLevels, areaM2: input.floorAreaM2, inside: toProcessed)
  let ceilingCoverage = levelCoverage(cells, up: false, levels: ceilingLevels, areaM2: input.floorAreaM2, inside: toProcessed)
  func coverageJSON(_ c: LevelCoverage, _ levels: [Double]) -> [String: Any] {
    var value: [String: Any] = ["levelsCm": levels.map { $0 / 10 }, "cells": c.cells, "areaM2": c.areaM2,
                                "processedFloorAreaM2": input.floorAreaM2]
    if input.floorAreaM2 > 0 { value["fraction"] = c.fraction }   // no meaningful denominator: no fraction
    return value
  }

  out["registration"] = registration
  out["histograms"] = levelHistogramsJSON(histograms)
  var vertical: [String: Any] = [:]
  if let delta = levelFloorDeltaCm(upHeights: histograms.up) { vertical["floorDeltaCm"] = delta }   // omitted without a floor bin
  out["verticalCheck"] = vertical
  out["coverage"] = ["floor": coverageJSON(floorCoverage, floorLevels), "ceiling": coverageJSON(ceilingCoverage, ceilingLevels)]
  // Cell indices and heights are in the session world frame; `floorPolygonSource`: 0 unknown, 1 floor polygon, 2 wall edges.
  out["placement"] = ["floorYProcessed": input.floorY, "floorYSession": sessionFloorY, "cell": levelGridCell,
                      "floorPolygonSource": input.floorPolygonSource, "liveToProcessed": input.liveToProcessedInfo]
  out["wallStore"] = ["points": store.points.count, "capacity": store.capacity, "capHit": store.capHit,
                      "capHitByBucket": store.capHitByBucket, "unknownSpeedCount": store.unknownSpeedCount]
  out["gridStats"] = ["framesUsed": grid.framesUsed, "pointsUsed": grid.pointsUsed, "skippedFrames": grid.skippedFrames,
                      "rangeDropped": grid.rangeDropped, "validSamples": grid.validSamples, "upSamples": grid.upSamples,
                      "downSamples": grid.downSamples, "wallSamples": grid.wallSamples, "heightOutOfRange": grid.heightOutOfRange,
                      "slopeSamples": grid.slopeSamples, "slopeSamplesRefused": grid.slopeSamplesRefused]
  // LV-1c numbers for the JS summary: kept cells with a mixed side (0 when the grid was dropped), cells with >= 5 slope samples.
  out["mixedCells"] = output.mixedCells
  out["slopeCells"] = grid.slopeCells
  out["cellCapHit"] = grid.cellCapHit
  out["cellsTotal"] = output.cellsTotal
  out["cellsKept"] = output.cellsKept
  out["gridDropped"] = output.gridDropped
  out["gridBytes"] = output.gridBytes
  out["gridBytesMeasured"] = output.gridBytesMeasured
  out["gridSectionsDropped"] = output.sectionsDropped
  out["gridNonFinite"] = output.nonFinite
  out["gridBuildMs"] = gridBuildMs
  out["registerMs"] = registerMs
  var replaced = 0
  var clean: [String: Any] = [:]
  for (k, v) in out { if let value = levelSanitize(v, replaced: &replaced) { clean[k] = value } }
  clean["nonFiniteSummary"] = replaced
  if let grid = output.grid { clean["grid"] = grid }
  return LevelAssembled(level: clean, liveFit: liveFit, processedFit: processedFit, sessionFloorY: sessionFloorY)
}
// MARK: LV-2b: the floor extractor's input from the grid, and the `architecture` block

extension LevelGrid {
  /// The extractor's cell rows (LV-2b): what the serialized grid gives the Python reader, from the same reservoirs with the same shift and rounding
  /// (`build`: Int mm, away from zero), sorted (iz, ix) like the serialized grid. Cells with fewer than 3 up samples are left out (the extractor
  /// reads none of them). The full grid, not the 4 MB serialized subset.
  func floorCells(floorY: Double) -> [LevelFloorCell] {
    let shiftMm = ((originY ?? 0) - floorY) * 1000
    func int(_ v: Double) -> Double? { v.isFinite && abs(v) < 1e9 ? v.rounded() : nil }
    func mode(_ m: LevelMode) -> LevelFloorMode? {
      guard let mm = int(m.median + shiftMm), let mad = int(m.mad) else { return nil }
      return LevelFloorMode(mm: mm, mad: mad, n: Double(m.n))
    }
    let keys = cells.keys.map { (key: $0, index: levelCellIndex($0)) }.sorted { ($0.index.iz, $0.index.ix) < ($1.index.iz, $1.index.ix) }
    var out: [LevelFloorCell] = []
    out.reserveCapacity(keys.count)
    for (key, index) in keys.map({ ($0.key, $0.index) }) {
      let c = cells[key]!
      guard c.upCount >= 3, !c.upHeights.isEmpty else { continue }
      let values = c.upHeights.map { Double($0) }, median = levelMedian(values)
      var row = LevelFloorCell(ix: index.ix, iz: index.iz, upCount: Double(c.upCount), upMedianMm: int(median + shiftMm), upMadMm: int(levelMAD(values, median: median)))
      if let split = levelModeSplit(c.upHeights) { row.low = mode(split.low); row.high = mode(split.high) }
      out.append(row)
    }
    return out
  }
}

/// The extractor's time budget (LV-2 section 4): over it, the result is delivered without the block.
/// 0.3 s optimised; the Debug dev client builds the pod unoptimised (about 10x slower), where 4 s applies so the owner's test still shows a block.
/// `level.architectureMs` and `level.architectureBudgetMs` (numbers) record the elapsed time and the budget that applied.
let levelFloorBudgetSeconds: Double = {
  var seconds = 0.3
  assert({ seconds = 4.0; return true }())   // asserts are compiled out when optimised: the closure runs only in an unoptimised build
  return seconds
}()

/// LV-2b, DEBUG only: the `architecture` block of a finished level capture, from the grid, the wall fits `levelAssembleFull` made and the
/// processed room. Off main (the tap queue). `ms` is the extractor's own time. The block is sanitised, validated as JSON on its own and dropped
/// whole on overrun, so it cannot fail a scan.
func levelArchitecture(grid: LevelGrid, input: LevelBuildInput, assembled: LevelAssembled, sampling: LevelFloorSampling) -> (block: [String: Any]?, ms: Double, note: String?) {
  let begin = ProcessInfo.processInfo.systemUptime
  func gateWalls(_ r: LevelRegistration) -> [LevelFloorGateWall] {
    r.walls.map { LevelFloorGateWall(id: $0.id, matched: Double($0.matched), peakCm: $0.all.peakCm.isFinite ? $0.all.peakCm : nil, madCm: $0.all.madCm.isFinite ? $0.all.madCm : nil) }
  }
  func transform(_ t: LevelRigid2D) -> LevelFloorTransform { LevelFloorTransform(yaw: t.yaw, tx: t.originTranslation.x, tz: t.originTranslation.y) }
  let straight = input.processedWalls.filter { !$0.curved }
  var geometry: [Int: (LevelFloorPoint, LevelFloorPoint)] = [:]
  for w in straight { geometry[w.id] = (LevelFloorPoint(w.a.x, w.a.y), LevelFloorPoint(w.b.x, w.b.y)) }
  let xf0 = input.liveToProcessed.map(transform)
  // replay._gate_candidates, refine = None: A the app's fit judged against the processed walls, C the same placement judged in the live frame
  // (depth against the live walls after the depth fit), B the app's fit plus the depth-to-processed-walls refinement.
  var candidates: [LevelFloorGateCandidate] = []
  if let xf0 = xf0, let f = assembled.processedFit {
    candidates.append(LevelFloorGateCandidate(applied: "live", evidence: "processed.before", xf: xf0, walls: gateWalls(f.before), geometry: geometry,
                                              degenerate: f.fitDegenerate, matchedFraction: f.before.matchedFraction, normalSpan: f.normalSpanDeg))
  }
  if let xf0 = xf0, let f = assembled.liveFit {
    candidates.append(LevelFloorGateCandidate(applied: "live", evidence: "live.after", xf: xf0, walls: gateWalls(f.after), geometry: nil,
                                              degenerate: f.fitDegenerate, matchedFraction: f.after.matchedFraction, normalSpan: f.normalSpanDeg))
  }
  if let xf0 = xf0, let f = assembled.processedFit, !f.fitDegenerate {
    candidates.append(LevelFloorGateCandidate(applied: "processed", evidence: "processed.after", xf: xf0.then(transform(f.transform)), walls: gateWalls(f.after),
                                              geometry: geometry, degenerate: false, matchedFraction: f.after.matchedFraction, normalSpan: f.normalSpanDeg))
  }
  let dy = input.liveToProcessed == nil ? 0.0 : input.liveToProcessedDy
  let chosen = levelFloorChooseAlignment(candidates, fallback: xf0, floorY: input.floorY, floorYSession: assembled.sessionFloorY, liveToProcessedDy: dy)
  var floorInput = LevelFloorInput()
  floorInput.cells = grid.floorCells(floorY: assembled.sessionFloorY)
  floorInput.cell = levelGridCell
  floorInput.xf = chosen.xf
  if input.floorPolygonSource == 1, input.floorPolygon.count >= 3 { floorInput.floorPolygon = input.floorPolygon.map { LevelFloorPoint($0.x, $0.y) } }
  floorInput.walls = straight.map { (LevelFloorPoint($0.a.x, $0.a.y), LevelFloorPoint($0.b.x, $0.b.y)) }
  // Rev 8: the probe hands over the absolute processed top of every object (centre Y + height / 2); the extractor wants it above the floor (replay y1).
  floorInput.objects = input.floorObjects.map { o in var c = o; if let t = o.top { c.top = t - input.floorY }; return c }
  floorInput.align = chosen.align
  floorInput.sampling = sampling
  floorInput.expired = { ProcessInfo.processInfo.systemUptime - begin > levelFloorBudgetSeconds }
  let result = levelFloorExtract(floorInput)
  let ms = (ProcessInfo.processInfo.systemUptime - begin) * 1000
  guard var block = result.block else { return (nil, ms, result.error ?? result.dropped.first ?? "no block") }   // error "deadline": the budget passed between two stages
  if ms > levelFloorBudgetSeconds * 1000 { return (nil, ms, "over the time budget") }
  var replaced = 0
  if let clean = levelSanitize(block, replaced: &replaced) as? [String: Any] { block = clean } else { return (nil, ms, "not sanitisable") }
  guard JSONSerialization.isValidJSONObject(block) else { return (nil, ms, "not valid JSON") }
  return (block, ms, replaced > 0 ? "\(replaced) non-finite values removed" : nil)
}
#endif
