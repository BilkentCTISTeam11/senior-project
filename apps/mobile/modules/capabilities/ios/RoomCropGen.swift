import CoreGraphics
import Foundation
import simd

// M9-1c2-a generation (GEN) photos. Pure (no RoomPlan/ARKit/UIKit) so the host-side runner tests it.
// Only geometry, numbers and our own downscaled crop buffers; never the camera sample.

enum RoomGenLimits {
  static let quadrants = 4
  static let maxViews = 4
  /// Runner-up views kept per object so an empty quadrant can borrow a neighbour's second-best view.
  static let spares = 2
  static let spareWeight: Float = 0.25
  /// A runner-up must differ from the kept view of its quadrant by at least this many degrees of azimuth.
  static let spareSeparation: Float = 20
  static let longSide = 1536
  static let topExtra: Float = 0.30
  static let padding: Float = 0.08
  static let jpegQualities: [CGFloat] = [0.8, 0.55]
  /// The server accepts 1 MB; stay below it.
  static let maxBytes = 1_000_000
  /// Admitted encodes: one at a time (the scan must keep the CPU; RoomPlan aborted under the old 3-deep queue).
  static let maxAdmitted = 1
  /// At most one GEN view per this many seconds at thermal nominal, and per `fairInterval` at fair.
  static let minInterval: Double = 1.5
  static let fairInterval: Double = 3
  /// Objects whose occlusion is ray-tested per GEN tick (best geometric bound first); clusters considered per tick.
  static let occlusionTests = 3
  static let maxClusters = 20
  /// Whole sidecar of one scan (MATCH + GEN + manifest); the lowest-score GEN views go first.
  static let sidecarCap = 60 * 1024 * 1024
  static let manifestReserve = 512 * 1024
}

/// Upright "up" expressed as a unit step in sensor pixels (x right, y down), from the rotation of `roomCropUprightTransform`.
func roomCropUpDirection(orientation: DetectorOrientation) -> SIMD2<Int> {
  let t = roomCropUprightTransform(width: 1000, height: 1000, orientation: orientation).transform
  // Upright pixels = M * sensor pixels with M = [[a, c], [b, d]]; M is a quarter-turn, so M^-1 = M^T.
  return SIMD2(Int((-t.b).rounded()), Int((-t.d).rounded()))
}

/// Camera azimuth around the object in its own XZ frame, degrees in [0, 360); same convention as `roomCropAzimuthBin`.
func roomCropAzimuthDegrees(_ object: RoomColorObject, camera: SIMD3<Float>) -> Float {
  let local = object.inverse * SIMD4(camera, 1)
  var angle = atan2(Double(local.x), Double(local.z)) * 180 / Double.pi
  if angle < 0 { angle += 360 }
  guard angle.isFinite else { return 0 }
  return Float(min(359.999, max(0, angle)))
}
/// 90-degree quadrant of the 45-degree bins (bins 2q and 2q + 1).
func roomGenQuadrant(bin: Int) -> Int { min(RoomGenLimits.quadrants - 1, max(0, bin / 2)) }
func roomGenAzimuthDistance(_ a: Float, _ b: Float) -> Float {
  let d = abs(a - b).truncatingRemainder(dividingBy: 360)
  return min(d, 360 - d)
}

/// The GEN crop region: the box padded by 8 % on every side and a further 30 % of the box extent on the upright top.
func roomGenRegion(box: CGRect, resolution: SIMD2<Float>, planeWidth: Int, planeHeight: Int, orientation: DetectorOrientation) -> RoomCropRegion? {
  roomCropRegion(box: box, resolution: resolution, planeWidth: planeWidth, planeHeight: planeHeight,
    padding: RoomGenLimits.padding, longSide: RoomGenLimits.longSide,
    topExtra: RoomGenLimits.topExtra, up: roomCropUpDirection(orientation: orientation))
}

struct RoomGenIntrinsics: Equatable {
  let fx: Float
  let fy: Float
  let cx: Float
  let cy: Float
  let width: Int
  let height: Int
}

/// Intrinsics in the final upright crop pixels plus the camera pose in the matching "upright camera" convention
/// (x right, y up, looking along -z of the upright image, so `u = cx + fx * x / -z`, `v = cy - fy * y / -z`).
/// Crop (offset and scale of the luma plane), then the quarter-turn of `roomCropRotate`.
func roomGenCameraModel(transform: simd_float4x4, intrinsics k: simd_float3x3, resolution: SIMD2<Float>, planeWidth: Int, planeHeight: Int,
                        region: RoomCropRegion, orientation: DetectorOrientation) -> (cameraToWorld: simd_float4x4, intrinsics: RoomGenIntrinsics)? {
  guard resolution.x > 0, resolution.y > 0, planeWidth > 0, planeHeight > 0, region.width > 0, region.height > 0 else { return nil }
  let px = Float(planeWidth) / resolution.x, py = Float(planeHeight) / resolution.y
  let sx = Float(region.targetWidth) / Float(region.width), sy = Float(region.targetHeight) / Float(region.height)
  let fx = k.columns.0.x * px * sx, fy = k.columns.1.y * py * sy
  let cx = (k.columns.2.x * px - Float(region.x)) * sx, cy = (k.columns.2.y * py - Float(region.y)) * sy
  let (t, size) = roomCropUprightTransform(width: region.targetWidth, height: region.targetHeight, orientation: orientation)
  let principal = CGPoint(x: CGFloat(cx), y: CGFloat(cy)).applying(t)
  let a = Float(t.a.rounded()), b = Float(t.b.rounded()), c = Float(t.c.rounded()), d = Float(t.d.rounded())
  let swaps = abs(a) < 0.5
  // Upright camera axes (x'', y'') as combinations of the sensor camera axes (x, y).
  let rotation: simd_float4x4
  let fxU: Float, fyU: Float
  if swaps {
    rotation = simd_float4x4(columns: (SIMD4(0, -b, 0, 0), SIMD4(-c, 0, 0, 0), SIMD4(0, 0, 1, 0), SIMD4(0, 0, 0, 1)))
    fxU = fy; fyU = fx
  } else {
    rotation = simd_float4x4(columns: (SIMD4(a, 0, 0, 0), SIMD4(0, d, 0, 0), SIMD4(0, 0, 1, 0), SIMD4(0, 0, 0, 1)))
    fxU = fx; fyU = fy
  }
  // x'' = row0 . (x, y), y'' = row1 . (x, y); world = C * R^T * upright.
  let uprightToWorld = transform * rotation.transpose
  let width = Int(size.width.rounded()), height = Int(size.height.rounded())
  let model = RoomGenIntrinsics(fx: fxU, fy: fyU, cx: Float(principal.x), cy: Float(principal.y), width: width, height: height)
  guard model.fx.isFinite, model.fy.isFinite, model.fx > 0, model.fy > 0, model.cx.isFinite, model.cy.isFinite, width > 0, height > 0,
    (0..<4).allSatisfy({ column in (0..<4).allSatisfy { uprightToWorld[column][$0].isFinite } }) else { return nil }
  return (uprightToWorld, model)
}

/// The live -> processed fit of the marking (yaw about Y and a translation) as a 4 x 4 matrix.
func roomGenFitMatrix(_ fit: RoomRigidFit) -> simd_float4x4 {
  let c = Float(cos(fit.yaw)), s = Float(sin(fit.yaw))
  return simd_float4x4(columns: (SIMD4(c, 0, -s, 0), SIMD4(0, 1, 0, 0), SIMD4(s, 0, c, 0),
    SIMD4(Float(fit.translationX), Float(fit.translationY), Float(fit.translationZ), 1)))
}

/// Everything the Mac needs from one GEN view except the room `frame`, which only the app's normalisation knows.
struct RoomGenView {
  var cameraToWorld: simd_float4x4
  let intrinsics: RoomGenIntrinsics
  var boxToWorld: simd_float4x4
  let boxSize: SIMD3<Float>
  /// The projected box (without the extra top) inside the upright crop, normalised (x, y, width, height).
  let objectRect: CGRect
  let ambientIntensity: Float?
  let colorTemperature: Float?
  let frameTime: Double
  let azimuthDeg: Float
  let quadrant: Int
  let visibility: Float
  let distance: Float
  /// Replaces both poses by `matrix * pose` (live -> processed world).
  func transformed(by matrix: simd_float4x4) -> RoomGenView {
    var copy = self
    copy.cameraToWorld = matrix * cameraToWorld
    copy.boxToWorld = matrix * boxToWorld
    return copy
  }
  func json(sharpness: Float, score: Float, fitApplied: Bool) -> [String: Any] {
    func r(_ v: Double, _ places: Double = 1000) -> Double { (v * places).rounded() / places }
    func flat(_ m: simd_float4x4) -> [Double] { (0..<16).map { r(Double(m[$0 / 4][$0 % 4]), 100_000) } }
    return ["kind": "GEN", "quadrant": quadrant, "azimuthDeg": r(Double(azimuthDeg), 10), "matrixOrder": "column-major",
      "cameraToWorld": flat(cameraToWorld), "boxToWorld": flat(boxToWorld), "boxSize": [boxSize.x, boxSize.y, boxSize.z].map { r(Double($0), 10_000) },
      "intrinsics": ["fx": r(Double(intrinsics.fx), 100), "fy": r(Double(intrinsics.fy), 100), "cx": r(Double(intrinsics.cx), 100), "cy": r(Double(intrinsics.cy), 100),
        "width": intrinsics.width, "height": intrinsics.height],
      "objectRectInCrop": [objectRect.minX, objectRect.minY, objectRect.width, objectRect.height].map { r(Double($0), 10_000) },
      "lightEstimate": ["ambientIntensity": ambientIntensity.map { r(Double($0)) } as Any? ?? NSNull(),
        "colorTemperature": colorTemperature.map { r(Double($0)) } as Any? ?? NSNull()],
      "frameTime": frameTime, "sharpness": r(Double(sharpness)), "visibility": r(Double(visibility)), "score": r(Double(score)),
      "cameraDistance": r(Double(distance)), "fitApplied": fitApplied]
  }
}

struct RoomGenEntry {
  /// `q0`...`q3` (best of a quadrant) or `s0`, `s1` (runner-ups).
  let slot: String
  let score: Float
  let sharpness: Float
  let bytes: Int
  let view: RoomGenView
  var quadrant: Int { view.quadrant }
  var azimuthDeg: Float { view.azimuthDeg }
}

/// Per object: the best view of each quadrant plus up to two runner-ups. A better score replaces the slot's view.
struct RoomGenSlots {
  private(set) var entries: [String: RoomGenEntry] = [:]
  private(set) var sharpness: [Float] = []
  static let spareSlots = (0..<RoomGenLimits.spares).map { "s\($0)" }
  static func primary(_ quadrant: Int) -> String { "q\(quadrant)" }
  static func validSlot(_ slot: String) -> Bool {
    slot.count == 2 && (slot.first == "q" && (0..<RoomGenLimits.quadrants).contains(Int(String(slot.last!)) ?? -1)
      || slot.first == "s" && (0..<RoomGenLimits.spares).contains(Int(String(slot.last!)) ?? -1))
  }

  /// The slot a view would take and its gain, or nil when it improves nothing.
  func plan(quadrant: Int, azimuth: Float, score: Float) -> (slot: String, gain: Float)? {
    guard score.isFinite, score > 0, azimuth.isFinite, (0..<RoomGenLimits.quadrants).contains(quadrant) else { return nil }
    let slot = Self.primary(quadrant)
    guard let primary = entries[slot] else { return (slot, score) }
    if score > primary.score { return (slot, score - primary.score) }
    guard roomGenAzimuthDistance(primary.azimuthDeg, azimuth) >= RoomGenLimits.spareSeparation else { return nil }
    let spares = Self.spareSlots.compactMap { name in entries[name].map { (name, $0) } }
    // A near-duplicate of a kept runner-up of the same quadrant only replaces it when better.
    if let twin = spares.first(where: { $0.1.quadrant == quadrant && roomGenAzimuthDistance($0.1.azimuthDeg, azimuth) < RoomGenLimits.spareSeparation }) {
      return score > twin.1.score ? (twin.0, (score - twin.1.score) * RoomGenLimits.spareWeight) : nil
    }
    if let free = Self.spareSlots.first(where: { entries[$0] == nil }) { return (free, score * RoomGenLimits.spareWeight) }
    guard let worst = spares.min(by: { $0.1.score < $1.1.score }), score > worst.1.score else { return nil }
    return (worst.0, (score - worst.1.score) * RoomGenLimits.spareWeight)
  }
  mutating func admitSharpness(_ value: Float) -> Bool {
    guard value.isFinite else { return false }
    let median = roomCropMedian(sharpness)
    sharpness.append(value)
    if sharpness.count > RoomCropLimits.sharpnessHistory { sharpness.removeFirst(sharpness.count - RoomCropLimits.sharpnessHistory) }
    return median.map { value >= $0 * RoomCropLimits.sharpnessFactor } ?? true
  }
  mutating func keep(_ entry: RoomGenEntry) { entries[entry.slot] = entry }
}

/// Same contract as `RoomCropLedger`, for GEN views: an entry joins the slots only after its JPEG was written.
final class RoomGenLedger: @unchecked Sendable {
  private let lock = NSLock()
  private var objects: [String: RoomGenSlots] = [:]
  func current(_ id: String) -> RoomGenSlots { lock.lock(); defer { lock.unlock() }; return objects[id] ?? RoomGenSlots() }
  func admitSharpness(_ id: String, _ value: Float) -> Bool {
    lock.lock(); defer { lock.unlock() }
    var kept = objects[id] ?? RoomGenSlots()
    let admitted = kept.admitSharpness(value)
    objects[id] = kept
    return admitted
  }
  /// Re-plans the slot against the committed state (a queued job may have been overtaken), runs `write(slot)` and only then
  /// records the entry. Call from the single GEN encoder queue.
  @discardableResult
  func commit(_ id: String, make: (String) -> RoomGenEntry, planFor: (quadrant: Int, azimuth: Float, score: Float), write: (String) throws -> Void) -> Bool {
    lock.lock(); let plan = (objects[id] ?? RoomGenSlots()).plan(quadrant: planFor.quadrant, azimuth: planFor.azimuth, score: planFor.score); lock.unlock()
    guard let plan else { return false }
    do { try write(plan.slot) } catch { return false }
    let entry = make(plan.slot)
    lock.lock(); defer { lock.unlock() }
    var kept = objects[id] ?? RoomGenSlots()
    kept.keep(entry)
    objects[id] = kept
    return true
  }
  func snapshot() -> [String: RoomGenSlots] { lock.lock(); defer { lock.unlock() }; return objects }
}

/// At most 4 views: the best of every covered quadrant, then each empty quadrant takes the best runner-up of a neighbour.
/// `covered` lists the quadrants that have a view of their own.
func roomGenSelect(_ entries: [String: RoomGenEntry]) -> (views: [RoomGenEntry], covered: [Int]) {
  var chosen: [RoomGenEntry] = []
  var covered: [Int] = []
  for quadrant in 0..<RoomGenLimits.quadrants {
    if let entry = entries[RoomGenSlots.primary(quadrant)] { chosen.append(entry); covered.append(quadrant) }
  }
  var spares = RoomGenSlots.spareSlots.compactMap { entries[$0] }.sorted { $0.score > $1.score }
  for quadrant in 0..<RoomGenLimits.quadrants where entries[RoomGenSlots.primary(quadrant)] == nil && chosen.count < RoomGenLimits.maxViews {
    guard let index = spares.firstIndex(where: { [1, 3].contains(($0.quadrant - quadrant + RoomGenLimits.quadrants) % RoomGenLimits.quadrants) }) else { continue }
    chosen.append(spares.remove(at: index))
  }
  return (chosen.sorted { $0.quadrant != $1.quadrant ? $0.quadrant < $1.quadrant : $0.score > $1.score }, covered)
}

/// Keys of the GEN views to drop so that `fixedBytes` + the rest stays within `cap`: lowest score first.
func roomGenTrim(_ candidates: [(key: String, bytes: Int, score: Float)], fixedBytes: Int, cap: Int) -> Set<String> {
  var total = fixedBytes + candidates.reduce(0) { $0 + $1.bytes }
  var dropped = Set<String>()
  for candidate in candidates.sorted(by: { $0.score < $1.score }) where total > cap {
    dropped.insert(candidate.key); total -= candidate.bytes
  }
  return dropped
}

/// Baseline JPEG of the upright crop; steps the quality down until it fits the upload limit (nil if even the lowest does not).
func roomGenJPEG(_ argb: [UInt8], width: Int, height: Int) -> Data? {
  for quality in RoomGenLimits.jpegQualities {
    guard let data = roomCropJPEG(argb, width: width, height: height, quality: quality) else { return nil }
    if data.count <= RoomGenLimits.maxBytes { return data }
  }
  return nil
}

/// Admission for GEN encodes: one at a time, one per `minInterval` (nominal) or `fairInterval` (fair).
final class RoomGenGate: @unchecked Sendable {
  private let lock = NSLock()
  private var admitted = 0
  private var last = -Double.infinity
  private(set) var dropped = 0
  func acquire(now: Double, fair: Bool) -> Bool {
    lock.lock(); defer { lock.unlock() }
    guard admitted < RoomGenLimits.maxAdmitted, now - last >= Self.interval(fair) else { dropped += 1; return false }
    admitted += 1; last = now
    return true
  }
  func release() { lock.lock(); admitted = max(0, admitted - 1); lock.unlock() }
  /// Cheap pre-check before any geometry or crop work.
  func available(now: Double, fair: Bool) -> Bool {
    lock.lock(); defer { lock.unlock() }
    return admitted < RoomGenLimits.maxAdmitted && now - last >= Self.interval(fair)
  }
  private static func interval(_ fair: Bool) -> Double { fair ? RoomGenLimits.fairInterval : RoomGenLimits.minInterval }
}

// MARK: - Detector clusters as boxes

/// A fused detector cluster as a world box (`transform` places the unit-centred box; +z is its front).
struct DetectorClusterBox {
  let clusterId: String
  let key: String
  let anchor: String
  let center: SIMD3<Float>
  /// Width, height, depth in metres.
  let size: SIMD3<Float>
  let yaw: Float
  let confidence: Float
  let observations: Int
  var transform: simd_float4x4 {
    var m = simd_float4x4(simd_quatf(angle: yaw, axis: SIMD3(0, 1, 0)))
    m.columns.3 = SIMD4(center.x, center.y, center.z, 1)
    return m
  }
}

/// Read-only latest cluster boxes, like `LiveRoomMailbox`: the detector queue offers, the crop recorder peeks.
final class DetectorClusterMailbox: @unchecked Sendable {
  private let lock = NSLock()
  private var latest: [DetectorClusterBox] = []
  private var closed = false
  func offer(_ boxes: [DetectorClusterBox]) { lock.lock(); defer { lock.unlock() }; if !closed { latest = boxes } }
  func peek() -> [DetectorClusterBox] { lock.lock(); defer { lock.unlock() }; return closed ? [] : latest }
  func close() { lock.lock(); closed = true; latest = []; lock.unlock() }
}

struct DetectorBoxSpec { let width: ClosedRange<Float>; let height: ClosedRange<Float>; let depth: Float }
/// Mirrors the measured ranges and depths of `markDefaults.ts` (`DETECTED_SIZES`); unlisted keys use the generic rule below.
let detectorBoxSpecs: [String: [String: DetectorBoxSpec]] = [
  "decor.plant": ["ANY": DetectorBoxSpec(width: 0.15...1.5, height: 0.2...2.8, depth: 0.5)],
  "decor.mirror": ["WALL": DetectorBoxSpec(width: 0.2...3, height: 0.2...2.5, depth: 0.05), "FLOOR": DetectorBoxSpec(width: 0.3...1, height: 0.5...2.2, depth: 0.05)],
  "decor.wall_art": ["ANY": DetectorBoxSpec(width: 0.1...3, height: 0.1...2, depth: 0.05)],
  "appliances.range_hood": ["ANY": DetectorBoxSpec(width: 0.4...1.5, height: 0.1...1.2, depth: 0.45)],
  "textiles.curtain": ["ANY": DetectorBoxSpec(width: 0.4...4, height: 1...3.2, depth: 0.15)],
  "climate.air_conditioner": ["WALL": DetectorBoxSpec(width: 0.5...1.4, height: 0.2...0.5, depth: 0.25), "FLOOR": DetectorBoxSpec(width: 0.3...0.8, height: 0.5...1.8, depth: 0.4)],
  "climate.radiator": ["ANY": DetectorBoxSpec(width: 0.3...2.5, height: 0.2...1, depth: 0.1)],
  "lighting.chandelier": ["ANY": DetectorBoxSpec(width: 0.25...1.5, height: 0.2...1.5, depth: 0.6)],
]
// Flat keys are shared with the detector maths: `detectorFlatKeys` (RoomDetectorMath.swift).

/// M9-7b P1: the class ranges and depth `detectorClusterBox` uses, for the proxy's per-axis status (`clamped` = outside the class range). It is the same table
/// and the same unlisted-key rule as below, read, never changed.
func detectorClassRanges(key: String, anchor: String, ceilingHeight: Float) -> (width: ClosedRange<Float>, height: ClosedRange<Float>) {
  let ceiling = ceilingHeight.isFinite && ceilingHeight > 1.5 ? ceilingHeight : 2.6
  if detectorFlatKeys.contains(key) { return (0.05...6, 0.05...6) }
  if let spec = detectorBoxSpecs[key]?[anchor] ?? detectorBoxSpecs[key]?["ANY"] { return (spec.width, spec.height.lowerBound...min(spec.height.upperBound, ceiling)) }
  return (0.1...2.5, 0.1...min(ceiling, 2.5))
}
/// The class constant third axis (m) for a measured `width`: the plane offset of a thin item, the default depth of a bulky one.
func detectorClassDepth(key: String, anchor: String, width: Float) -> Float {
  if detectorFlatKeys.contains(key) { return key == "textiles.rug" ? 0.02 : 0.05 }
  if let spec = detectorBoxSpecs[key]?[anchor] ?? detectorBoxSpecs[key]?["ANY"] { return max(0.05, spec.depth) }
  return anchor == "WALL" ? 0.15 : max(0.2, min(0.6, max(0.1, min(2.5, width)) * 0.8))
}

/// The provisional world box of a fused cluster. `position` is the fused surface point (a floor item's front-bottom edge,
/// a wall item's centre on the wall, a ceiling item's anchor), `size` its measured upright (width, height) or, for flat
/// keys, (width, depth). The final box is the saved object's; this one only has to frame the item in the photo.
/// Structures and openings have none.
func detectorClusterBox(clusterId: String, key: String, surface: String, position: SIMD3<Float>, size: SIMD2<Float>, view: SIMD2<Float>?,
                        wallNormal: SIMD3<Float>?, ceilingHeight: Float, confidence: Float, observations: Int) -> DetectorClusterBox? {
  guard !key.hasPrefix("structure."), !key.hasPrefix("openings."), (0..<3).allSatisfy({ position[$0].isFinite }),
    size.x.isFinite, size.y.isFinite, size.x > 0, size.y > 0 else { return nil }
  let anchor = surface.uppercased()
  guard ["WALL", "FLOOR", "CEILING"].contains(anchor) else { return nil }
  let ceiling = ceilingHeight.isFinite && ceilingHeight > 1.5 ? ceilingHeight : 2.6
  func within(_ value: Float, _ range: ClosedRange<Float>) -> Float { max(0.05, min(range.upperBound, max(range.lowerBound, value))) }
  var width: Float, height: Float, depth: Float
  if detectorFlatKeys.contains(key) {
    width = max(0.05, min(6, size.x)); depth = max(0.05, min(6, size.y)); height = key == "textiles.rug" ? 0.02 : 0.05
  } else if let spec = detectorBoxSpecs[key]?[anchor] ?? detectorBoxSpecs[key]?["ANY"] {
    width = within(size.x, spec.width); height = min(within(size.y, spec.height), ceiling); depth = max(0.05, spec.depth)
  } else {
    width = max(0.1, min(2.5, size.x)); height = max(0.1, min(min(ceiling, 2.5), size.y))
    depth = anchor == "WALL" ? 0.15 : max(0.2, min(0.6, width * 0.8))
  }
  var center = position
  var yaw: Float = 0
  switch anchor {
  case "WALL":
    guard let normal = wallNormal, normal.x.isFinite, normal.z.isFinite else { return nil }
    center = position + SIMD3(normal.x, 0, normal.z) * depth / 2
    yaw = atan2(normal.x, normal.z)
  case "CEILING":
    center.y = position.y - height / 2
  default:
    center.y = position.y + height / 2
    if !detectorFlatKeys.contains(key), let view, simd_length(view) > 1e-3 {
      // The fused point is the front-bottom edge, so the centre lies half a depth further along the viewing direction;
      // the item's front (+z) faces the camera.
      let unit = simd_normalize(view)
      center += SIMD3(unit.x, 0, unit.y) * depth / 2
      yaw = atan2(-unit.x, -unit.y)
    }
  }
  guard (0..<3).allSatisfy({ center[$0].isFinite }), yaw.isFinite else { return nil }
  return DetectorClusterBox(clusterId: clusterId, key: key, anchor: anchor, center: center, size: SIMD3(width, height, depth), yaw: yaw,
    confidence: confidence, observations: observations)
}
