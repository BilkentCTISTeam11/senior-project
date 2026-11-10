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
/// when it would just fit; that needs one-digit values everywhere and about 110 000 cells).
let levelGridBytesPerCell = 36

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
  var total: Int { Int(upCount) + Int(downCount) }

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
}

struct LevelGrid {
  let cellCap: Int
  var cells: [Int32: LevelGridCell] = [:]
  var walls: WallStore
  /// Camera Y of the first accepted frame; the zero of the stored heights.
  private(set) var originY: Double?
  private(set) var cellCapHit = 0, heightOutOfRange = 0
  private(set) var framesUsed = 0, pointsUsed = 0, skippedFrames = 0, rangeDropped = 0
  /// Samples with a valid normal inside the range cut, and how they were classified (15 degree classes).
  private(set) var validSamples = 0, upSamples = 0, downSamples = 0, wallSamples = 0

  init(cellCap: Int = levelGridCellCap, wallCap: Int = levelWallStoreCap) {
    self.cellCap = cellCap
    cells.reserveCapacity(min(cellCap, levelReserveCells))
    walls = WallStore(capacity: wallCap)
  }

  /// Folds one depth frame in. High-confidence pixels on a `stride` lattice; the normal always uses the 4 px
  /// neighbours. Bad frames (shape, non-finite pose or intrinsics) are skipped; returns the points taken: cell samples
  /// accepted by `addSample` plus wall-class points (a wall point already in the store still counts as taken).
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
        if n.y >= levelHorizontalCos {
          upSamples += 1
          if addSample(x: p.x, z: p.z, y: p.y, up: true, rangeM: range, incidenceDeg: incidence, tiltDeg: 0, tick: tick) { used += 1 }
        } else if n.y <= -levelHorizontalCos {
          downSamples += 1
          let tilt = acos(min(1, max(-1, -n.y))) * 180 / .pi
          if addSample(x: p.x, z: p.z, y: p.y, up: false, rangeM: range, incidenceDeg: incidence, tiltDeg: tilt, tick: tick) { used += 1 }
        } else if abs(n.y) <= levelVerticalSin {
          wallSamples += 1; used += 1
          walls.add(p, normal: n, seconds: seconds, angularSpeed: angularSpeed)
        }
      }
    }
    if used > 0 { framesUsed += 1; pointsUsed += used }
    return used
  }

  /// One classified sample into its 5 cm cell. False when refused: non-finite input, off the key range, a height
  /// beyond Int16 mm, or a new cell over the cap (`cellCapHit`).
  @discardableResult
  mutating func addSample(x: Double, z: Double, y: Double, up: Bool, rangeM: Double, incidenceDeg: Double,
                          tiltDeg: Double, tick: Int) -> Bool {
    guard x.isFinite, z.isFinite, y.isFinite, rangeM.isFinite, incidenceDeg.isFinite, tiltDeg.isFinite,
          abs(x) < 1500, abs(z) < 1500, let key = levelCellKey(ix: Int((x / levelGridCell).rounded(.down)),
                                                                iz: Int((z / levelGridCell).rounded(.down))) else { return false }
    if originY == nil { originY = 0 }
    let mm = ((y - originY!) * 1000).rounded()
    guard abs(mm) <= 32767 else { heightOutOfRange += 1; return false }
    if cells.index(forKey: key) == nil {
      guard cells.count < cellCap else { cellCapHit += 1; return false }
    }
    // In place: a copy of the cell would share its reservoirs and copy them on every write.
    cells[key, default: LevelGridCell(firstTick: Int32(clamping: tick))]
      .add(key: key, up: up, mm: Int16(mm), rangeM: rangeM, incidenceDeg: incidenceDeg, tiltDeg: tiltDeg, tick: tick)
    return true
  }

  /// Flat, row-major integer arrays for the cells kept; heights relative to `floorY` (the processed floor).
  /// Over `maxBytes` of JSON: cells with fewer than 3 samples go first, then the grid is dropped (summary stays).
  /// A set whose estimate (cells x `levelGridBytesPerCell`) is over the cap is not built at all
  /// (`gridBytes` is then that estimate, `gridBytesMeasured` false); anything nearer is built and measured.
  func serialized(floorY: Double, maxBytes: Int = levelGridMaxBytes) -> LevelGridOutput {
    let all = cells.map { (key: $0.key, index: levelCellIndex($0.key)) }
      .sorted { ($0.index.iz, $0.index.ix) < ($1.index.iz, $1.index.ix) }.map { $0.key }
    func obviouslyOver(_ n: Int) -> Bool { n * levelGridBytesPerCell > maxBytes }
    var keys = all
    var attempt: (grid: [String: Any], bytes: Int, kept: Int, nonFinite: Int)?
    if !obviouslyOver(keys.count) { attempt = build(keys, floorY: floorY) }
    if attempt == nil || attempt!.bytes > maxBytes {
      keys = all.filter { cells[$0]!.total >= 3 }
      attempt = obviouslyOver(keys.count) ? nil : build(keys, floorY: floorY)
    }
    guard let done = attempt, done.bytes <= maxBytes else {
      return LevelGridOutput(grid: nil, gridDropped: true, gridBytes: attempt?.bytes ?? keys.count * levelGridBytesPerCell,
                             gridBytesMeasured: attempt != nil, cellsKept: 0, cellsTotal: cells.count, nonFinite: attempt?.nonFinite ?? 0)
    }
    return LevelGridOutput(grid: done.grid, gridDropped: false, gridBytes: done.bytes, gridBytesMeasured: true,
                           cellsKept: done.kept, cellsTotal: cells.count, nonFinite: done.nonFinite)
  }

  private func build(_ keys: [Int32], floorY: Double) -> (grid: [String: Any], bytes: Int, kept: Int, nonFinite: Int) {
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
    for (key, index) in zip(keys, indices) {
      let c = cells[key]!, n = Double(c.total)
      let up = stats(c.upHeights), down = stats(c.downHeights)
      let values: [(String, Int)] = [
        ("ix", index.ix - ix0), ("iz", index.iz - iz0), ("upCount", Int(c.upCount)), ("upMedianMm", up.0), ("upMadMm", up.1),
        ("downCount", Int(c.downCount)), ("downMedianMm", down.0), ("downMadMm", down.1),
        ("downTiltDeciDeg", c.downCount > 0 ? int(Double(c.downTiltDegSum) / Double(c.downCount) * 10) : levelGridSentinel),
        ("rangeCm", int(Double(c.rangeCmSum) / n)), ("incidenceDeg", int(Double(c.incidenceDegSum) / n)),
        ("firstTick", Int(c.firstTick)), ("lastTick", Int(c.lastTick)),
      ]
      for (name, value) in values { columns[name]!.append(value) }
    }
    var grid: [String: Any] = ["origin": [ix0, iz0], "cols": cols, "rows": rows, "cells": keys.count, "nonFinite": bad]
    for (name, list) in columns { grid[name] = list }
    let bytes = JSONSerialization.isValidJSONObject(grid) ? ((try? JSONSerialization.data(withJSONObject: grid))?.count ?? Int.max) : Int.max
    return (grid, bytes, keys.count, bad)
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
}

let levelWallBandLow = 1.0, levelWallBandTopMargin = 0.3
let levelWallOpeningMargin = 0.1, levelWallSlack = 0.2
let levelCoarseRange = 1.5, levelCoarseBin = 0.02, levelFineWindow = 0.10
let levelNormalCos = cos(20.0 * Double.pi / 180)

private struct WallFrame {
  let id: Int
  let a: SIMD2<Double>, d: SIMD2<Double>, n: SIMD2<Double>
  let length: Double, floorY: Double, low: Double, high: Double
  let openings: [LevelWallOpening]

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

  /// Signed distance of a stored point to the wall when it is compatible: normal within 20 degrees, projection on
  /// the wall with 20 cm slack, inside the height band, outside the openings (10 cm margin), within the +-1.5 m search.
  func signedDistance(_ p: LevelWallPoint) -> Double? {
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
  var matched: Int { all.matched }
}

struct LevelRegistration {
  var walls: [LevelWallStats]
  var skippedWalls: Int
  var compatible: Int, matched: Int
  var matchedFraction: Double
  /// RMS distance to the wall lines of all matched points, cm.
  var rmsCm: Double
}

private typealias WallMatch = (wall: Int, point: Int, s: Double)

private func bucketStat(_ values: [Double]) -> LevelBucketStat {
  let median = levelMedian(values)
  return LevelBucketStat(matched: values.count, peakCm: median * 100, madCm: levelMAD(values, median: median) * 100)
}

/// Coarse then fine matching of every wall: the densest 22 cm window of the 2 cm histogram over +-1.5 m gives the
/// coarse offset, points within +-10 cm of it are the matches.
private func levelMatch(_ store: WallStore, frames: [WallFrame], collect: Bool) -> (stats: [LevelWallStats], matches: [WallMatch]) {
  var stats: [LevelWallStats] = [], matches: [WallMatch] = []
  let bins = Int((2 * levelCoarseRange / levelCoarseBin).rounded())
  for (wi, frame) in frames.enumerated() {
    var compatible: [(index: Int, s: Double)] = []
    var histogram = [Int](repeating: 0, count: bins)
    for (i, p) in store.points.enumerated() {
      guard let s = frame.signedDistance(p) else { continue }
      compatible.append((i, s))
      histogram[min(bins - 1, max(0, Int(((s + levelCoarseRange) / levelCoarseBin).rounded(.down))))] += 1
    }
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
    var all: [Double] = []
    var byTime = [[Double]](repeating: [], count: 4), bySpeed = [[Double]](repeating: [], count: 3)
    for (i, s) in compatible where abs(s - coarse) <= levelFineWindow {
      all.append(s)
      byTime[Int(store.points[i].timeBucket)].append(s); bySpeed[Int(store.points[i].speedBucket)].append(s)
      if collect { matches.append((wi, i, s)) }
    }
    stats.append(LevelWallStats(id: frame.id, compatible: compatible.count,
                                matchedFraction: compatible.isEmpty ? 0 : Double(all.count) / Double(compatible.count),
                                coarseOffsetCm: coarse * 100, all: bucketStat(all),
                                byTime: byTime.map(bucketStat), bySpeed: bySpeed.map(bucketStat)))
  }
  return (stats, matches)
}

private func registration(_ stats: [LevelWallStats], skipped: Int, matches: [WallMatch]) -> LevelRegistration {
  let compatible = stats.reduce(0) { $0 + $1.compatible }, matched = stats.reduce(0) { $0 + $1.matched }
  let rms = matches.isEmpty ? 0 : sqrt(matches.reduce(0) { $0 + $1.s * $1.s } / Double(matches.count)) * 100
  return LevelRegistration(walls: stats, skippedWalls: skipped, compatible: compatible, matched: matched,
                           matchedFraction: compatible == 0 ? 0 : Double(matched) / Double(compatible), rmsCm: rms)
}

/// Per-wall and whole-room matching statistics of the stored points against the walls (curved walls are skipped).
func levelRegister(_ store: WallStore, walls: [LevelWall]) -> LevelRegistration {
  let frames = walls.compactMap { WallFrame($0) }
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
}

let levelHuberDelta = 0.05, levelMaxIterations = 10, levelMinSpanDeg = 30.0, levelMinWallMatches = 20

/// 2D point-to-line ICP, depth -> walls: yaw about the centroid of the walls, then X/Z; matches are re-found each
/// iteration (coarse + fine window), Huber weights at 5 cm, at most 10 iterations. When the matched wall normals
/// span less than 30 degrees only yaw and the translation along their mean direction are solved.
func levelFit(_ store: WallStore, walls: [LevelWall], maxIterations: Int = levelMaxIterations,
              huberDelta: Double = levelHuberDelta) -> LevelFit {
  let frames = walls.compactMap { WallFrame($0) }
  let before = levelRegister(store, walls: walls)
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
                  normalSpanDeg: span, before: before, after: after)
}
#endif
