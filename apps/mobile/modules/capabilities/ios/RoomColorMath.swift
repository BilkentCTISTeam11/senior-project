import Foundation
import simd

func roomColorHexValid(_ hex: String) -> Bool {
  hex.count == 7 && hex.range(of: "^#[0-9a-f]{6}$", options: .regularExpression) != nil
}
func roomColorLinear(_ value: Float) -> Float { value <= 0.04045 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4) }
func roomColorSRGB(_ value: Float) -> Float { value <= 0.0031308 ? value * 12.92 : 1.055 * pow(value, 1 / 2.4) - 0.055 }
func roomColorYCbCr(_ y: Float, _ cb: Float, _ cr: Float) -> SIMD3<Float> {
  let r = y + 1.402 * (cr - 128), g = y - 0.344136 * (cb - 128) - 0.714136 * (cr - 128), b = y + 1.772 * (cb - 128)
  return SIMD3(r, g, b).clamped(lowerBound: .zero, upperBound: SIMD3(repeating: 255)) / 255
}
func roomColorHex(_ linear: SIMD3<Float>) -> String {
  let values = [linear.x, linear.y, linear.z].map { Int((min(1, max(0, roomColorSRGB($0))) * 255).rounded()) }
  return String(format: "#%02x%02x%02x", values[0], values[1], values[2])
}
struct RoomColorAccumulator {
  private(set) var samples: [SIMD3<Float>] = []
  private(set) var accepted = 0
  private(set) var frames = 0
  private var lastFrame: Double?
  private var random: UInt64 = 0x4b65796966
  mutating func add(_ rgb: SIMD3<Float>, frame: Double) {
    guard rgb.x.isFinite, rgb.y.isFinite, rgb.z.isFinite, frame.isFinite else { return }
    accepted += 1
    if lastFrame != frame { frames += 1; lastFrame = frame }
    if samples.count < 256 { samples.append(rgb) }
    else {
      random = random &* 6364136223846793005 &+ 1
      let index = Int(random % UInt64(accepted))
      if index < 256 { samples[index] = rgb }
    }
  }
  var hex: String? {
    guard accepted >= 24, frames >= 3 else { return nil }
    let sorted = samples.sorted { simd_dot($0, SIMD3(0.2126, 0.7152, 0.0722)) < simd_dot($1, SIMD3(0.2126, 0.7152, 0.0722)) }
    let trim = Int(Float(sorted.count) * 0.15)
    let kept = sorted[trim..<(sorted.count - trim)]
    return roomColorHex(kept.reduce(.zero, +) / Float(kept.count))
  }
}
/// Public result contains only IDs, aggregate counters and hex. No frame, pixel, Data or RGB arrays.
struct RoomColorValue {
  let hex: String
  let accepted: Int
  let frames: Int
}
struct RoomColorResult {
  var walls: [String: RoomColorValue] = [:]
  var objects: [String: RoomColorValue] = [:]
  var marks: [UUID: RoomColorValue] = [:]
  var floor: RoomColorValue?
  var ceiling: RoomColorValue?
}
struct RoomColorObject {
  let id: String
  let category: String
  let transform: simd_float4x4
  let size: SIMD3<Float>
  let inverse: simd_float4x4
  init(id: String, category: String, transform: simd_float4x4, size: SIMD3<Float>) {
    self.id = id; self.category = category; self.transform = transform; self.size = size; inverse = transform.inverse
  }
  var centre: SIMD3<Float> { SIMD3(transform.columns.3.x, transform.columns.3.y, transform.columns.3.z) }
}
struct RoomColorMark: Equatable {
  let id: UUID
  let position: SIMD3<Float>
  let normal: SIMD3<Float>
  let kind: PlacementSurfaceKind
}
final class RoomColorMarkMailbox: @unchecked Sendable {
  private let lock = NSLock()
  private var marks: [RoomColorMark] = []
  func offer(_ value: [RoomColorMark]) { lock.lock(); defer { lock.unlock() }; marks = value }
  func peek() -> [RoomColorMark] { lock.lock(); defer { lock.unlock() }; return marks }
}
struct RoomColorPoint {
  let position: SIMD3<Float>
  let normal: SIMD3<Float>
}
/// Inverse of placementRay, in camera image space. Intrinsics are scaled for the actual luma plane.
func roomColorProject(_ point: SIMD3<Float>, cameraInverse: simd_float4x4, intrinsics: simd_float3x3,
                      resolution: SIMD2<Float>, planeSize: SIMD2<Float>) -> SIMD2<Float>? {
  guard resolution.x > 0, resolution.y > 0, planeSize.x > 0, planeSize.y > 0 else { return nil }
  let p = cameraInverse * SIMD4(point, 1)
  guard p.z < 0 else { return nil }
  let u = (intrinsics.columns.2.x + intrinsics.columns.0.x * p.x / -p.z) * planeSize.x / resolution.x
  let v = (intrinsics.columns.2.y - intrinsics.columns.1.y * p.y / -p.z) * planeSize.y / resolution.y
  guard u.isFinite, v.isFinite, u >= planeSize.x * 0.05, u <= planeSize.x * 0.95,
    v >= planeSize.y * 0.05, v <= planeSize.y * 0.95 else { return nil }
  return SIMD2(u, v)
}
enum RoomColorRejection: String, CaseIterable {
  case peekNil, tracking, pixelFormat, planeCount, margin, range, angle, occluded, dark, bright
}
func roomColorViewRejection(_ point: RoomColorPoint, camera: SIMD3<Float>, twoSided: Bool = false) -> RoomColorRejection? {
  let ray = camera - point.position, distance = simd_length(ray), length = simd_length(point.normal)
  guard distance.isFinite, distance >= 0.3, distance <= 5 else { return .range }
  guard length.isFinite, length > 0 else { return .angle }
  let dot = simd_dot(ray / distance, point.normal / length)
  return (twoSided ? abs(dot) : dot) > Float(cos(70 * Double.pi / 180)) ? nil : .angle
}
func roomColorIncidence(_ point: RoomColorPoint, camera: SIMD3<Float>, twoSided: Bool = false) -> Bool {
  roomColorViewRejection(point, camera: camera, twoSided: twoSided) == nil
}
func roomColorBoxHit(_ ray: PlacementRay, object: RoomColorObject) -> Float? {
  let inverse = object.inverse
  let o = inverse * SIMD4(ray.origin, 1), d = inverse * SIMD4(ray.direction, 0)
  var near: Float = 0, far = Float.infinity
  for axis in 0..<3 {
    let half = object.size[axis] / 2
    guard half.isFinite, half > 0 else { return nil }
    if abs(d[axis]) < 1e-6 { if abs(o[axis]) > half { return nil }; continue }
    let a = (-half - o[axis]) / d[axis], b = (half - o[axis]) / d[axis]
    near = max(near, min(a, b)); far = min(far, max(a, b))
    if near > far { return nil }
  }
  return far >= 0 ? near : nil
}
/// Precomputed finite wall rectangle for allocation-free ray tests.
struct RoomColorWallPlane {
  let centre: SIMD3<Float>
  let normal: SIMD3<Float>
  let axis: SIMD3<Float>
  let halfWidth: Float
  let halfHeight: Float
  init(_ wall: RoomWallSnapshot) {
    centre = SIMD3(Float(wall.x), Float(wall.y), Float(wall.z))
    normal = SIMD3(Float(sin(wall.yaw)), 0, Float(cos(wall.yaw)))
    axis = SIMD3(normal.z, 0, -normal.x)
    halfWidth = Float(wall.width / 2); halfHeight = Float(wall.height / 2)
  }
  func blocks(_ ray: PlacementRay, before distance: Float) -> Bool {
    let denominator = simd_dot(ray.direction, normal)
    guard abs(denominator) > 1e-6, halfWidth > 0, halfHeight > 0 else { return false }
    let t = simd_dot(centre - ray.origin, normal) / denominator
    guard t >= 0, t < distance - 0.03 else { return false }
    let delta = ray.origin + ray.direction * t - centre
    return abs(simd_dot(delta, axis)) <= halfWidth + 0.001 && abs(delta.y) <= halfHeight + 0.001
  }
}
struct RoomColorPlanes {
  let floor: Float
  let ceiling: Float
  let edges: [(SIMD2<Float>, SIMD2<Float>)]
  func contains(_ point: SIMD3<Float>) -> Bool {
    var inside = false
    for (a, b) in edges where (a.y > point.z) != (b.y > point.z) {
      if point.x < (b.x - a.x) * (point.z - a.y) / (b.y - a.y) + a.x { inside.toggle() }
    }
    return inside
  }
  func blocks(_ ray: PlacementRay, height: Float, before distance: Float) -> Bool {
    guard abs(ray.direction.y) > 1e-6 else { return false }
    let t = (height - ray.origin.y) / ray.direction.y
    return t >= 0 && t < distance - 0.03 && contains(ray.origin + ray.direction * t)
  }
}
func roomColorOccluded(_ point: SIMD3<Float>, camera: SIMD3<Float>, ownObject: String?, skipObjects: Bool,
                       objects: [RoomColorObject], walls: [RoomColorWallPlane], planes: RoomColorPlanes? = nil) -> Bool {
  let distance = simd_distance(point, camera)
  guard distance > 0 else { return true }
  let ray = PlacementRay(origin: camera, direction: (point - camera) / distance)
  if !skipObjects && objects.contains(where: { object in
    object.id != ownObject && roomColorBoxHit(ray, object: object).map { $0 < distance - 0.03 } == true
  }) { return true }
  if walls.contains(where: { $0.blocks(ray, before: distance) }) { return true }
  if let planes {
    return planes.blocks(ray, height: planes.floor, before: distance)
      || planes.blocks(ray, height: planes.ceiling, before: distance)
  }
  return false
}
func roomColorNearMark(_ point: SIMD3<Float>, kind: PlacementSurfaceKind, marks: [RoomColorMark]) -> Bool {
  marks.contains { $0.kind == kind && simd_distance($0.position, point) < 0.3 }
}
/// Bounded row/column grid spanning the plane; strides are independent, including skinny grids.
func roomColorGrid(width: Float, height: Float, inset: Float, step: Float, limit: Int = 600) -> [SIMD2<Float>] {
  guard width.isFinite, height.isFinite, width > 2 * inset, height > 2 * inset, step.isFinite, step > 0, limit > 0 else { return [] }
  let nx = Int(min(400, floor((width - 2 * inset) / step) + 1)), ny = Int(min(400, floor((height - 2 * inset) / step) + 1))
  let count = nx * ny, s = max(1, Int(ceil(sqrt(Double(count) / Double(limit)))))
  var sx = min(nx, s), sy = min(ny, s)
  // A one-row grid cannot thin rows; redistribute that stride along its longer dimension.
  while ((nx + sx - 1) / sx) * ((ny + sy - 1) / sy) > limit {
    if (nx + sx - 1) / sx >= (ny + sy - 1) / sy { sx += 1 } else { sy += 1 }
  }
  var points: [SIMD2<Float>] = []
  for row in stride(from: 0, to: ny, by: sy) {
    for col in stride(from: 0, to: nx, by: sx) {
      points.append(SIMD2(-width / 2 + inset + Float(col) * step, -height / 2 + inset + Float(row) * step))
    }
  }
  return points
}
func roomColorWallGrid(_ wall: RoomWallSnapshot, openings: [RoomWallSnapshot], floor: Float, marks: [RoomColorMark]) -> [RoomColorPoint] {
  let normal = SIMD3<Float>(Float(sin(wall.yaw)), 0, Float(cos(wall.yaw)))
  let axis = SIMD3<Float>(normal.z, 0, -normal.x), centre = SIMD3<Float>(Float(wall.x), Float(wall.y), Float(wall.z))
  return roomColorGrid(width: Float(wall.width), height: Float(wall.height), inset: 0.1, step: 0.25).compactMap { local in
    let point = centre + axis * local.x + SIMD3(0, local.y, 0)
    guard point.y >= floor + 0.12, !roomColorNearMark(point, kind: .wall, marks: marks) else { return nil }
    if openings.contains(where: { opening in
      let c = SIMD3<Float>(Float(opening.x), Float(opening.y), Float(opening.z))
      let delta = point - c
      return abs(simd_dot(delta, normal)) <= 0.1 && abs(simd_dot(delta, axis)) <= Float(opening.width / 2) + 0.05
        && abs(delta.y) <= Float(opening.height / 2) + 0.05
    }) { return nil }
    return RoomColorPoint(position: point, normal: normal)
  }
}
func roomColorMarkDisk(_ mark: RoomColorMark) -> [RoomColorPoint] {
  guard simd_length(mark.normal) > 0 else { return [] }
  let normal = simd_normalize(mark.normal)
  let u = simd_normalize(simd_cross(normal, abs(normal.y) < 0.9 ? SIMD3(0, 1, 0) : SIMD3(1, 0, 0)))
  let v = simd_cross(normal, u)
  return [RoomColorPoint(position: mark.position, normal: normal)] + (0..<6).map { i in
    let angle = Float(i) * Float.pi / 3
    return RoomColorPoint(position: mark.position + 0.1 * (cos(angle) * u + sin(angle) * v), normal: normal)
  }
}
/// Cache all permitted faces. View-angle gates select facing faces as the camera moves without rebuilding.
func roomColorObjectFaceGrid(_ object: RoomColorObject) -> [RoomColorPoint] {
  guard !["chair", "stairs", "fireplace"].contains(object.category),
    object.size.x.isFinite, object.size.y.isFinite, object.size.z.isFinite,
    object.size.x > 0, object.size.y > 0, object.size.z > 0 else { return [] }
  var points: [RoomColorPoint] = []
  for axis in 0..<3 {
    if axis == 1 && !["table", "bed"].contains(object.category) { continue }
    for sign in [Float(-1), Float(1)] {
      if axis == 1 && sign < 0 { continue }
      let a = (axis + 1) % 3, b = (axis + 2) % 3
      var n = SIMD4<Float>.zero; n[axis] = sign
      let worldNormal = object.transform * n
      for x in -1...1 { for y in -1...1 {
        var p = SIMD4<Float>(0, 0, 0, 1)
        p[axis] = sign * object.size[axis] / 2
        p[a] = Float(x) * object.size[a] * 0.25; p[b] = Float(y) * object.size[b] * 0.25
        let world = object.transform * p
        points.append(RoomColorPoint(position: SIMD3(world.x, world.y, world.z), normal: SIMD3(worldNormal.x, worldNormal.y, worldNormal.z)))
      } }
    }
  }
  return points
}
func roomColorObjectFaces(_ object: RoomColorObject, camera: SIMD3<Float>) -> [RoomColorPoint] {
  roomColorObjectFaceGrid(object).filter { simd_dot(camera - $0.position, $0.normal) > 0 }
}
func roomColorObjectMatches(live: [RoomColorObject], processed: [RoomColorObject], fit: RoomRigidFit?) -> [String: String] {
  var matches: [String: String] = [:], used = Set<String>()
  for object in live {
    if let same = processed.first(where: { $0.id == object.id }), !used.contains(same.id) {
      matches[object.id] = same.id; used.insert(same.id)
    }
  }
  for object in live where matches[object.id] == nil {
    let centre = fit.map { placementFitPoint(object.centre, fit: $0) } ?? object.centre
    if let nearest = processed.filter({ $0.category == object.category && !used.contains($0.id) && simd_distance($0.centre, centre) <= 0.3 })
      .min(by: { simd_distance($0.centre, centre) < simd_distance($1.centre, centre) }) {
      matches[object.id] = nearest.id; used.insert(nearest.id)
    }
  }
  return matches
}
/// Additive pure raw-v2 serializer step; mark colours were attached by stable ID before finite filtering.
func applyRoomColors(result: [String: Any], colors: RoomColorResult) -> [String: Any] {
  var value = result
  for (key, mapped) in [("walls", colors.walls), ("objects", colors.objects)] {
    if let entries = value[key] as? [[String: Any]] {
      value[key] = entries.map { entry in
        var e = entry
        if let id = e["identifier"] as? String, let hex = mapped[id]?.hex, roomColorHexValid(hex) { e["colorHex"] = hex }
        return e
      }
    }
  }
  var surfaces: [String: String] = [:]
  if let hex = colors.floor?.hex, roomColorHexValid(hex) { surfaces["floor"] = hex }
  if let hex = colors.ceiling?.hex, roomColorHexValid(hex) { surfaces["ceiling"] = hex }
  if !surfaces.isEmpty { value["surfaceColors"] = surfaces }
  return value
}

/// Reads padded bi-planar full-range bytes only while the caller holds a read-only buffer lock.
func roomColorReadPatch(u: Int, v: Int, y: UnsafePointer<UInt8>, yWidth: Int, yHeight: Int, yStride: Int,
                    uv: UnsafePointer<UInt8>, uvWidth: Int, uvHeight: Int, uvStride: Int) -> RoomColorPatchResult {
  let cu = u / 2, cv = v / 2
  guard yStride >= yWidth, uvStride >= uvWidth * 2, u >= 2, v >= 2, u < yWidth - 2, v < yHeight - 2,
    cu >= 1, cv >= 1, cu < uvWidth - 1, cv < uvHeight - 1 else { return .rejected(.margin) }
  var luma: Float = 0, cb: Float = 0, cr: Float = 0
  for row in (v - 2)...(v + 2) { for col in (u - 2)...(u + 2) { luma += Float(y[row * yStride + col]) } }
  luma /= 25
  if luma < 16 { return .rejected(.dark) }
  if luma > 245 { return .rejected(.bright) }
  for row in (cv - 1)...(cv + 1) { for col in (cu - 1)...(cu + 1) {
    cb += Float(uv[row * uvStride + col * 2]); cr += Float(uv[row * uvStride + col * 2 + 1])
  } }
  let rgb = roomColorYCbCr(luma, cb / 9, cr / 9)
  return .color(SIMD3(roomColorLinear(rgb.x), roomColorLinear(rgb.y), roomColorLinear(rgb.z)))
}

/// Geometry-only revisions never contain frames or buffers. Confidence changes do not invalidate grids.
struct RoomColorRevision: Equatable {
  var identifiers: [String] = []
  var geometry: [Float] = []
  var marks: [RoomColorMark] = []
}
struct RoomColorCache<Value> {
  private var revision: RoomColorRevision?
  private var stored: Value?
  private(set) var builds = 0
  mutating func value(revision next: RoomColorRevision, build: () -> Value) -> Value {
    if revision == next, let stored { return stored }
    let value = build(); revision = next; stored = value; builds += 1
    return value
  }
  mutating func clear() { revision = nil; stored = nil; builds = 0 }
}
func roomColorWallMatches(_ matches: [RoomWallMatch], fit: RoomRigidFit?) -> [RoomWallMatch] {
  matches.filter { match in
    if match.byIdentifier { return true }
    let centre = SIMD3<Float>(Float(match.live.x), Float(match.live.y), Float(match.live.z))
    let fitted = fit.map { placementFitPoint(centre, fit: $0) } ?? centre
    return simd_distance(fitted, placementWallPoint(fitted, wall: match.processed)) <= 0.3
  }
}
func roomColorValue(_ accumulator: RoomColorAccumulator?) -> RoomColorValue? {
  guard let accumulator, let hex = accumulator.hex else { return nil }
  return RoomColorValue(hex: hex, accepted: accumulator.accepted, frames: accumulator.frames)
}
/// Pure ID-based lifecycle helpers, shared by the queue consumer and standalone undo tests.
func pruneRoomColorMarks(accumulators: inout [String: RoomColorAccumulator], cursors: inout [String: Int], ids: [UUID]) {
  let keys = Set(ids.map { "mark:" + $0.uuidString })
  for key in Array(accumulators.keys) where key.hasPrefix("mark:") && !keys.contains(key) { accumulators.removeValue(forKey: key) }
  for key in Array(cursors.keys) where key.hasPrefix("mark:") && !keys.contains(key) { cursors.removeValue(forKey: key) }
}
func roomColorMarkResults(accumulators: [String: RoomColorAccumulator], ids: [UUID]) -> [UUID: RoomColorValue] {
  var values: [UUID: RoomColorValue] = [:]
  for id in ids { values[id] = roomColorValue(accumulators["mark:" + id.uuidString]) }
  return values
}
/// One index per attempted point, at most 600 per frame; offsets rotate priority under an incomplete round.
func roomColorPointSchedule(counts: [Int], offset: Int, limit: Int = 600) -> [Int] {
  guard !counts.isEmpty, limit > 0 else { return [] }
  let limit = min(600, limit), start = ((offset % counts.count) + counts.count) % counts.count
  var taken = Array(repeating: 0, count: counts.count), result: [Int] = []
  while result.count < limit {
    var advanced = false
    for j in counts.indices {
      if result.count == limit { break }
      let i = (j + start) % counts.count
      if taken[i] < counts[i] { result.append(i); taken[i] += 1; advanced = true }
    }
    if !advanced { break }
  }
  return result
}

enum RoomColorPatchResult { case color(SIMD3<Float>), rejected(RoomColorRejection) }
func roomColorPatch(u: Int, v: Int, y: UnsafePointer<UInt8>, yWidth: Int, yHeight: Int, yStride: Int,
                    uv: UnsafePointer<UInt8>, uvWidth: Int, uvHeight: Int, uvStride: Int) -> SIMD3<Float>? {
  if case .color(let rgb) = roomColorReadPatch(u: u, v: v, y: y, yWidth: yWidth, yHeight: yHeight, yStride: yStride,
    uv: uv, uvWidth: uvWidth, uvHeight: uvHeight, uvStride: uvStride) { return rgb }
  return nil
}
