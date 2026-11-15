import Foundation
import CoreGraphics
import simd

struct PlacementRay {
  let origin: simd_float3
  let direction: simd_float3
}
enum PlacementSurfaceKind: String { case wall, floor, ceiling
  var anchor: String { rawValue.uppercased() }
}
/// `detector`: a fused detector cluster synthesised into a hit at Done (M9-1a), never a live ray.
enum PlacementMethod: String { case capturedRoom, arRaycast, detector }
struct SurfaceHit {
  let kind: PlacementSurfaceKind
  let surfaceId: UUID?
  let worldPoint: simd_float3
  let normal: simd_float3
  let local: simd_float2
  let distance: Float
  var method: PlacementMethod = .capturedRoom
}
func placementPlaneHit(_ ray: PlacementRay, point: simd_float3, normal: simd_float3) -> simd_float3? {
  guard simd_length(ray.direction) > 0, (ray.origin.array + ray.direction.array).allSatisfy({ $0.isFinite }) else { return nil }
  let direction = simd_normalize(ray.direction), denominator = simd_dot(direction, normal)
  guard abs(denominator) > 1e-6 else { return nil }
  let distance = simd_dot(point - ray.origin, normal) / denominator
  guard distance >= 0, distance <= 8 else { return nil }
  return ray.origin + direction * distance
}
private extension SIMD3 where Scalar == Float {
  var array: [Float] { [x, y, z] }
}
func placementWallPoint(_ point: simd_float3, wall: RoomWallSnapshot) -> simd_float3 {
  let c = Float(cos(wall.yaw)), s = Float(sin(wall.yaw))
  let centre = simd_float3(Float(wall.x), Float(wall.y), Float(wall.z))
  let axis = simd_float3(c, 0, -s)
  let along = min(Float(wall.width / 2), max(-Float(wall.width / 2), simd_dot(point - centre, axis)))
  let up = min(Float(wall.height / 2), max(-Float(wall.height / 2), point.y - centre.y))
  return centre + along * axis + simd_float3(0, up, 0)
}
func placementWallHit(_ ray: PlacementRay, wall: RoomWallSnapshot) -> SurfaceHit? {
  guard wall.isFinite, wall.width > 0, wall.height > 0 else { return nil }
  let normal = simd_float3(Float(sin(wall.yaw)), 0, Float(cos(wall.yaw)))
  let centre = simd_float3(Float(wall.x), Float(wall.y), Float(wall.z))
  guard let point = placementPlaneHit(ray, point: centre, normal: normal),
    simd_distance(point, placementWallPoint(point, wall: wall)) < 0.001 else { return nil }
  return SurfaceHit(kind: .wall, surfaceId: UUID(uuidString: wall.identifier), worldPoint: point, normal: normal,
    local: simd_float2(simd_dot(point - centre, simd_float3(normal.z, 0, -normal.x)), point.y - centre.y),
    distance: simd_distance(point, ray.origin))
}
func placementNearest(_ hits: [SurfaceHit]) -> SurfaceHit? { hits.min { $0.distance < $1.distance } }
func placementAllows(anchors: [String], surface: PlacementSurfaceKind) -> Bool { anchors.contains(surface.anchor) }
func foldPlacementText(_ text: String) -> String {
  let map: [Character: String] = ["İ":"i", "I":"i", "ı":"i", "Ş":"s", "ş":"s", "Ğ":"g", "ğ":"g", "Ç":"c", "ç":"c", "Ö":"o", "ö":"o", "Ü":"u", "ü":"u", "â":"a", "Â":"a", "î":"i", "Î":"i", "û":"u", "Û":"u"]
  return text.precomposedStringWithCanonicalMapping.map { map[$0] ?? String($0) }.joined().lowercased()
}
func placementFitPoint(_ point: simd_float3, fit: RoomRigidFit) -> simd_float3 {
  let c = Float(cos(fit.yaw)), s = Float(sin(fit.yaw))
  return simd_float3(c * point.x + s * point.z + Float(fit.translationX), point.y + Float(fit.translationY),
    -s * point.x + c * point.z + Float(fit.translationZ))
}
/// The fit's rotation alone, for horizontal directions (x, z).
func placementFitDirection(_ direction: SIMD2<Float>, fit: RoomRigidFit) -> SIMD2<Float> {
  let c = Float(cos(fit.yaw)), s = Float(sin(fit.yaw))
  return SIMD2(c * direction.x + s * direction.y, -s * direction.x + c * direction.y)
}
func reseatPlacementWall(_ point: simd_float3, match: RoomWallMatch?, fit: RoomRigidFit?) -> (simd_float3, Bool) {
  guard let match else { return (point, false) }
  let transformed = fit.map { placementFitPoint(point, fit: $0) } ?? point
  return (placementWallPoint(transformed, wall: match.processed), true)
}

enum PlacementWallLookup: String { case identifier, nearest, none }
/// A live identifier may have changed between the tap and Done. Only absent ids use geometry fallback.
func placementWallMatch(_ point: simd_float3, surfaceId: String?, live: [RoomWallSnapshot],
                        matches: [RoomWallMatch]) -> (match: RoomWallMatch?, lookup: PlacementWallLookup) {
  if let id = surfaceId, live.contains(where: { $0.identifier == id }) {
    return (matches.first { $0.live.identifier == id }, .identifier)
  }
  let nearest = live.filter { $0.isFinite && $0.width > 0 && $0.height > 0 }
    .map { ($0, simd_distance(point, placementWallPoint(point, wall: $0))) }
    .filter { $0.1.isFinite && $0.1 <= 0.3 }
    .min { $0.1 < $1.1 }
  guard let nearest else { return (nil, .none) }
  return (matches.first { $0.live.identifier == nearest.0.identifier }, .nearest)
}

/// Image-space ray shared by the viewport adapter and the colour projection round-trip tests.
func placementImageRay(u: Float, v: Float, intrinsics: simd_float3x3, cameraTransform: simd_float4x4) -> PlacementRay {
  let k = intrinsics
  let camera = simd_float4((u - k.columns.2.x) / k.columns.0.x, -(v - k.columns.2.y) / k.columns.1.y, -1, 0)
  let world = cameraTransform * camera
  return PlacementRay(origin: simd_float3(cameraTransform.columns.3.x, cameraTransform.columns.3.y, cameraTransform.columns.3.z), direction: simd_normalize(simd_float3(world.x, world.y, world.z)))
}

/// M9-6 S1-core: the viewport -> image-pixel step of the marking ray, moved out of the `#if canImport(RoomPlan)` block unchanged (same operations, same
/// order) so the host tests can round-trip it with `placementImageRay`. `display` is `ARFrame.displayTransform(for:viewportSize:)` (normalised image to
/// normalised viewport); the point is divided by the viewport, mapped through its inverse and scaled to the image resolution.
func placementViewportToImage(_ point: CGPoint, viewSize: CGSize, display: CGAffineTransform, resolution: CGSize) -> (u: Float, v: Float) {
  let viewport = CGPoint(x: point.x / viewSize.width, y: point.y / viewSize.height)
  let image = viewport.applying(display.inverted())
  return (Float(image.x * resolution.width), Float(image.y * resolution.height))
}

typealias PlacementEdge = (simd_float2, simd_float2)
func placementPolygonEdges(_ corners: [simd_float2]) -> [PlacementEdge] {
  guard corners.count >= 3 else { return [] }
  return corners.indices.map { (corners[$0], corners[($0 + 1) % corners.count]) }
}
func placementPolygonArea(_ corners: [simd_float2]) -> Float {
  guard corners.count >= 3, corners.allSatisfy({ $0.x.isFinite && $0.y.isFinite }) else { return 0 }
  // Translate to the first corner to avoid cancellation far from the world origin.
  let origin = corners[0]
  return abs(corners.indices.reduce(Float(0)) { sum, i in
    let a = corners[i] - origin, b = corners[(i + 1) % corners.count] - origin
    return sum + a.x * b.y - b.x * a.y
  }) / 2
}
func placementPolygonUsable(_ corners: [simd_float2]) -> Bool {
  let area = placementPolygonArea(corners)
  return corners.count >= 3 && area.isFinite && area >= 0.5
}
func placementPolygonContains(_ point: simd_float2, edges: [PlacementEdge]) -> Bool {
  var inside = false
  for (a, b) in edges where (a.y > point.y) != (b.y > point.y) {
    if point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x { inside.toggle() }
  }
  return inside
}
func placementPolygonEdgeDistance(_ point: simd_float2, edges: [PlacementEdge]) -> Float {
  edges.reduce(Float.infinity) { nearest, edge in
    let (a, b) = edge, direction = b - a
    let squared = simd_length_squared(direction)
    let t = squared > 0 ? min(1, max(0, simd_dot(point - a, direction) / squared)) : 0
    return min(nearest, simd_distance(point, a + t * direction))
  }
}
enum PlacementPlaneAcceptance: String { case polygon, walls, margin }
struct PlacementPlaneIntersection {
  let hit: SurfaceHit
  let acceptedBy: PlacementPlaneAcceptance?
  let edgeDistance: Float
}

struct PlacementRoom {
  let walls: [RoomWallSnapshot]
  let floor: Float
  let ceiling: Float
  let edges: [PlacementEdge]
  let wallEdges: [PlacementEdge]
  let floors: Int
  let floorCorners: Int
  let floorArea: Float
  let polygonSource: String
  /// Pure initializer shared by the live RoomPlan adapter and the host harness.
  init(walls: [RoomWallSnapshot], floorCorners corners: [simd_float3] = [], floors: Int = 0) {
    self.walls = walls
    self.floors = floors
    floorCorners = corners.count
    let polygon = corners.map { simd_float2($0.x, $0.z) }
    floorArea = placementPolygonArea(polygon)
    wallEdges = walls.map { wall in
      let centre = simd_float2(Float(wall.x), Float(wall.z))
      let axis = simd_float2(Float(cos(wall.yaw)), -Float(sin(wall.yaw))) * Float(wall.width / 2)
      return (centre - axis, centre + axis)
    }
    let tops = walls.map { Float($0.y + $0.height / 2) }.sorted()
    ceiling = tops.isEmpty ? 0 : (tops[(tops.count - 1) / 2] + tops[tops.count / 2]) / 2
    if placementPolygonUsable(polygon), corners.allSatisfy({ $0.y.isFinite }) {
      floor = corners.reduce(0) { $0 + $1.y } / Float(corners.count)
      edges = placementPolygonEdges(polygon)
      polygonSource = "floor"
    } else {
      floor = walls.map { Float($0.y - $0.height / 2) }.min() ?? 0
      edges = wallEdges
      polygonSource = "walls"
    }
  }
  func contains(_ point: simd_float3) -> Bool {
    placementPolygonContains(simd_float2(point.x, point.z), edges: edges)
  }
  /// Keep rejected intersections as numeric geometry for DEBUG diagnostics as well as accepted hits.
  func planeIntersections(_ ray: PlacementRay) -> [PlacementPlaneIntersection] {
    [PlacementSurfaceKind.floor, .ceiling].compactMap { kind in
      let normal = simd_float3(0, kind == .floor ? 1 : -1, 0)
      guard let point = placementPlaneHit(ray, point: simd_float3(0, kind == .floor ? floor : ceiling, 0), normal: normal) else { return nil }
      let horizontal = simd_float2(point.x, point.z)
      let distance = min(placementPolygonEdgeDistance(horizontal, edges: edges),
        placementPolygonEdgeDistance(horizontal, edges: wallEdges))
      let acceptedBy: PlacementPlaneAcceptance?
      if contains(point) { acceptedBy = polygonSource == "floor" ? .polygon : .walls }
      else if placementPolygonContains(horizontal, edges: wallEdges) { acceptedBy = .walls }
      else { acceptedBy = distance <= 0.30 ? .margin : nil }
      let hit = SurfaceHit(kind: kind, surfaceId: nil, worldPoint: point, normal: normal,
        local: horizontal, distance: simd_distance(ray.origin, point))
      return PlacementPlaneIntersection(hit: hit, acceptedBy: acceptedBy, edgeDistance: distance)
    }
  }
  func planes(_ ray: PlacementRay) -> [SurfaceHit] {
    planeIntersections(ray).compactMap { $0.acceptedBy == nil ? nil : $0.hit }
  }
  func snap(_ point: simd_float3, origin: simd_float3) -> SurfaceHit? {
    var hits = walls.map { wall -> SurfaceHit in
      let p = placementWallPoint(point, wall: wall)
      return SurfaceHit(kind: .wall, surfaceId: UUID(uuidString: wall.identifier), worldPoint: p,
        normal: simd_float3(Float(sin(wall.yaw)), 0, Float(cos(wall.yaw))), local: .zero, distance: simd_distance(point, p), method: .arRaycast)
    }
    for kind in [PlacementSurfaceKind.floor, .ceiling] {
      let p = simd_float3(point.x, kind == .floor ? floor : ceiling, point.z)
      if contains(p) { hits.append(SurfaceHit(kind: kind, surfaceId: nil, worldPoint: p, normal: simd_float3(0, kind == .floor ? 1 : -1, 0), local: simd_float2(p.x, p.z), distance: simd_distance(point, p), method: .arRaycast)) }
    }
    guard let hit = placementNearest(hits), hit.distance <= 0.25, simd_distance(origin, hit.worldPoint) <= 8 else { return nil }
    return SurfaceHit(kind: hit.kind, surfaceId: hit.surfaceId, worldPoint: hit.worldPoint, normal: hit.normal,
      local: hit.local, distance: simd_distance(origin, hit.worldPoint), method: .arRaycast)
  }
}

#if canImport(RoomPlan)
import ARKit
import RoomPlan
import UIKit

/// Latest COW room, usable by production marking and the DEBUG probe. Never retains a session/frame.
final class LiveRoomMailbox: @unchecked Sendable {
  private let lock = NSLock()
  private var latest: CapturedRoom?
  private var closed = false
  func offer(_ room: CapturedRoom) { lock.lock(); defer { lock.unlock() }; if !closed { latest = room } }
  func peek() -> CapturedRoom? { lock.lock(); defer { lock.unlock() }; return closed ? nil : latest }
  func close() -> CapturedRoom? {
    lock.lock(); defer { lock.unlock() }; closed = true; defer { latest = nil }; return latest
  }
}
func placementWalls(_ room: CapturedRoom) -> [RoomWallSnapshot] {
  room.walls.map { wall in
    let t = wall.transform
    return RoomWallSnapshot(identifier: wall.identifier.uuidString, x: Double(t.columns.3.x),
      y: Double(t.columns.3.y), z: Double(t.columns.3.z), yaw: atan2(-Double(t.columns.0.z), Double(t.columns.0.x)),
      width: Double(wall.dimensions.x), height: Double(wall.dimensions.y), depth: Double(wall.dimensions.z))
  }.filter { $0.isFinite }
}
extension PlacementRoom {
  init(_ room: CapturedRoom) {
    var corners: [simd_float3] = []
    var floors = 0
    if #available(iOS 17.0, *) {
      floors = room.floors.count
      if let surface = room.floors.max(by: { $0.dimensions.x * $0.dimensions.z < $1.dimensions.x * $1.dimensions.z }) {
        corners = surface.polygonCorners.map {
          let p = surface.transform * simd_float4($0, 1)
          return simd_float3(p.x, p.y, p.z)
        }
      }
    }
    self.init(walls: placementWalls(room), floorCorners: corners, floors: floors)
  }
}
protocol SurfacePlacer { func place(_ ray: PlacementRay, room: CapturedRoom?, frame: FrameMetadata?) -> SurfaceHit? }
struct CapturedRoomSurfacePlacer: SurfacePlacer {
  func place(_ ray: PlacementRay, room: CapturedRoom?, frame: FrameMetadata?) -> SurfaceHit? {
    guard let room else { return nil }
    return place(ray, snapshot: PlacementRoom(room))
  }
  func place(_ ray: PlacementRay, snapshot: PlacementRoom?) -> SurfaceHit? {
    guard let snapshot else { return nil }
    return placementNearest(snapshot.walls.compactMap { placementWallHit(ray, wall: $0) } + snapshot.planes(ray))
  }
}
func placementRay(screenPoint: CGPoint, viewSize: CGSize, frame: FrameMetadata) -> PlacementRay {
  let (u, v) = placementViewportToImage(screenPoint, viewSize: viewSize, display: frame.displayTransform, resolution: frame.imageResolution)
  return placementImageRay(u: u, v: v, intrinsics: frame.intrinsics, cameraTransform: frame.cameraTransform)
}
struct RoomMarkKey: Decodable { let key: String; let name: String; let anchors: [String]; let terms: [String] }
#endif

/// Payloads without `origin` are manual (M8-19 raw scans).
enum RoomMarkOrigin: String { case manual, detected }
/// M9-1d C4 rev 2.5: two candidates of different classes read the same object (a chandelier and a ceiling fan; a "vacuum cleaner" box and a plant). Neither is dropped:
/// both stay candidate marks and share `group`; `preferred` marks the default preselection and `alternatives` lists the other members, so the review can ask "Hangisi?".
struct RoomMarkConflict: Equatable {
  /// `clusterId` is nil and `meanScore` set for a rev 2.6 alternative (a second-choice class, no cluster of its own).
  struct Alternative: Equatable {
    let key: String; let cls: String; let clusterId: String?; let n: Int; var meanScore: Float? = nil
    var json: [String: Any] {
      var j: [String: Any] = ["key": key, "cls": cls, "n": n]
      if let clusterId { j["clusterId"] = clusterId }
      if let meanScore { j["meanScore"] = meanScore }
      return j
    }
  }
  let rule: String
  let group: String
  let preferred: Bool
  let alternatives: [Alternative]
  /// Rev 2.6 (`source` = "alt"): `defaultCls` is the class to preselect (this mark's own when `preferred`, else the alternative's) and `decidedBy` the rule that chose it.
  var source: String? = nil
  var defaultCls: String? = nil
  var decidedBy: String? = nil
  var json: [String: Any] {
    var j: [String: Any] = ["rule": rule, "group": group, "default": preferred, "alternatives": alternatives.map(\.json)]
    if let source { j["source"] = source }
    if let defaultCls { j["defaultCls"] = defaultCls }
    if let decidedBy { j["decidedBy"] = decidedBy }
    return j
  }
}

struct RoomMark {
  let id = UUID()
  var colorHex: String? = nil
  let key: String
  let hit: SurfaceHit
  var position: simd_float3
  var reseated = false
  let arDeltaCm: Float?
  var origin: RoomMarkOrigin = .manual
  /// Detected only: the cluster's median upright size in metres, its max score and its observation count.
  var size: SIMD2<Float>? = nil
  var score: Float? = nil
  var observations: Int? = nil
  /// Detected only: the mean horizontal view direction (x, z), rotated with the mark by the reseat fit.
  var view: SIMD2<Float>? = nil
  /// Detected only: the fused cluster's stable id (the saved object's sourceId is `det:<clusterId>`).
  var clusterId: String? = nil
  /// Detected only (M9-1d A1c): `low` with `overlap` = `roomPlan` / `roomPlanEdge` when the point lies inside / within 0.15 m of a live RoomPlan box.
  var tier: String? = nil
  var overlap: String? = nil
  /// Detected only (rev 2.5, C4 enabled only): the "Hangisi?" group this mark belongs to.
  var conflict: RoomMarkConflict? = nil
  var isFinite: Bool {
    let numbers = position.array + hit.worldPoint.array + hit.normal.array
      + [hit.local.x, hit.local.y, hit.distance] + (arDeltaCm.map { [$0] } ?? [])
      + (size.map { [$0.x, $0.y] } ?? []) + (score.map { [$0] } ?? []) + (view.map { [$0.x, $0.y] } ?? [])
    return numbers.allSatisfy { $0.isFinite }
  }
  var json: [String: Any] {
    var value: [String: Any] = ["key": key, "anchor": hit.kind.anchor, "surface": hit.kind.rawValue,
      "position": [position.x, position.y, position.z], "method": hit.method.rawValue, "reseated": reseated,
      "origin": origin.rawValue]
    if let colorHex, roomColorHexValid(colorHex) { value["colorHex"] = colorHex }
    if let id = hit.surfaceId { value["surfaceId"] = id.uuidString }
    if let delta = arDeltaCm, delta.isFinite { value["arDeltaCm"] = delta }
    if origin == .detected {
      if let size, size.x.isFinite, size.y.isFinite { value["size"] = [size.x, size.y] }
      if let score, score.isFinite { value["score"] = score }
      if let observations { value["n"] = observations }
      if let view, view.x.isFinite, view.y.isFinite { value["view"] = [view.x, view.y] }
      if let clusterId, UUID(uuidString: clusterId) != nil { value["clusterId"] = clusterId }
      if tier == "low" { value["tier"] = "low" }
      if let overlap, overlap == "roomPlan" || overlap == "roomPlanEdge" { value["overlap"] = overlap }
      if let conflict { value["conflict"] = conflict.json }
    }
    return value
  }
}
