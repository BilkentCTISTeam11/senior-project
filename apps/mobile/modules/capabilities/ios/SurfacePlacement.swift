import Foundation
import simd

struct PlacementRay {
  let origin: simd_float3
  let direction: simd_float3
}
enum PlacementSurfaceKind: String { case wall, floor, ceiling
  var anchor: String { rawValue.uppercased() }
}
enum PlacementMethod: String { case capturedRoom, arRaycast }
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
struct PlacementRoom {
  let walls: [RoomWallSnapshot]
  let floor: Float
  let ceiling: Float
  let edges: [(simd_float2, simd_float2)]
  init(_ room: CapturedRoom) {
    walls = placementWalls(room)
    let tops = walls.map { Float($0.y + $0.height / 2) }.sorted()
    ceiling = tops.isEmpty ? 0 : (tops[(tops.count - 1) / 2] + tops[tops.count / 2]) / 2
    if #available(iOS 17.0, *), let surface = room.floors.max(by: { $0.dimensions.x * $0.dimensions.z < $1.dimensions.x * $1.dimensions.z }) {
      let corners = surface.polygonCorners.map { surface.transform * simd_float4($0, 1) }
      floor = corners.isEmpty ? surface.transform.columns.3.y : corners.reduce(0) { $0 + $1.y } / Float(corners.count)
      edges = corners.indices.map { i in
        let a = corners[i], b = corners[(i + 1) % corners.count]
        return (simd_float2(a.x, a.z), simd_float2(b.x, b.z))
      }
    } else {
      floor = walls.map { Float($0.y - $0.height / 2) }.min() ?? 0
      edges = walls.map { wall in
        let centre = simd_float2(Float(wall.x), Float(wall.z))
        let axis = simd_float2(Float(cos(wall.yaw)), -Float(sin(wall.yaw))) * Float(wall.width / 2)
        return (centre - axis, centre + axis)
      }
    }
  }
  func contains(_ point: simd_float3) -> Bool {
    var inside = false
    for (a, b) in edges where (a.y > point.z) != (b.y > point.z) {
      if point.x < (b.x - a.x) * (point.z - a.y) / (b.y - a.y) + a.x { inside.toggle() }
    }
    return inside
  }
  func planes(_ ray: PlacementRay) -> [SurfaceHit] {
    [PlacementSurfaceKind.floor, .ceiling].compactMap { kind in
      let normal = simd_float3(0, kind == .floor ? 1 : -1, 0)
      guard let point = placementPlaneHit(ray, point: simd_float3(0, kind == .floor ? floor : ceiling, 0), normal: normal), contains(point) else { return nil }
      return SurfaceHit(kind: kind, surfaceId: nil, worldPoint: point, normal: normal, local: simd_float2(point.x, point.z), distance: simd_distance(ray.origin, point))
    }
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
  let viewport = CGPoint(x: screenPoint.x / viewSize.width, y: screenPoint.y / viewSize.height)
  let image = viewport.applying(frame.displayTransform.inverted())
  let u = Float(image.x * frame.imageResolution.width), v = Float(image.y * frame.imageResolution.height)
  return placementImageRay(u: u, v: v, intrinsics: frame.intrinsics, cameraTransform: frame.cameraTransform)
}
struct RoomMarkKey: Decodable { let key: String; let name: String; let anchors: [String]; let terms: [String] }
#endif

struct RoomMark {
  let id = UUID()
  var colorHex: String? = nil
  let key: String
  let hit: SurfaceHit
  var position: simd_float3
  var reseated = false
  let arDeltaCm: Float?
  var isFinite: Bool {
    let numbers = position.array + hit.worldPoint.array + hit.normal.array
      + [hit.local.x, hit.local.y, hit.distance] + (arDeltaCm.map { [$0] } ?? [])
    return numbers.allSatisfy { $0.isFinite }
  }
  var json: [String: Any] {
    var value: [String: Any] = ["key": key, "anchor": hit.kind.anchor, "surface": hit.kind.rawValue,
      "position": [position.x, position.y, position.z], "method": hit.method.rawValue, "reseated": reseated]
    if let colorHex, roomColorHexValid(colorHex) { value["colorHex"] = colorHex }
    if let id = hit.surfaceId { value["surfaceId"] = id.uuidString }
    if let delta = arDeltaCm, delta.isFinite { value["arDeltaCm"] = delta }
    return value
  }
}
