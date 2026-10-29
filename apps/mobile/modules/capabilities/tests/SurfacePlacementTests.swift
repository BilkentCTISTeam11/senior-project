import Foundation
import simd
@main
struct SurfacePlacementTests {
  static func main() throws {
    let wall = RoomWallSnapshot(identifier: UUID().uuidString, x: 0, y: 1.5, z: 0, yaw: 0, width: 4, height: 3, depth: 0.1)
    let ray = PlacementRay(origin: simd_float3(1, 1, 2), direction: simd_float3(0, 0, -2))
    let hit = placementWallHit(ray, wall: wall)!
    assert(simd_distance(hit.worldPoint, simd_float3(1, 1, 0)) < 1e-6 && hit.distance == 2)
    assert(placementPlaneHit(PlacementRay(origin: .zero, direction: simd_float3(1, 0, 0)), point: simd_float3(0, 1, 0), normal: simd_float3(0, 1, 0)) == nil)
    assert(placementWallHit(PlacementRay(origin: simd_float3(3, 1, 2), direction: ray.direction), wall: wall) == nil)
    assert(placementWallHit(PlacementRay(origin: simd_float3(1, 4, 2), direction: ray.direction), wall: wall) == nil)
    assert(placementWallHit(PlacementRay(origin: simd_float3(1, 1, 9), direction: ray.direction), wall: wall) == nil)
    assert(placementPlaneHit(PlacementRay(origin: simd_float3(0, 1, 0), direction: simd_float3(0, -1, 0)), point: .zero, normal: simd_float3(0, 1, 0)) == .zero)
    let distant = SurfaceHit(kind: .ceiling, surfaceId: nil, worldPoint: .zero, normal: .zero, local: .zero, distance: 3)
    assert(placementNearest([distant, hit])!.kind == .wall)
    assert(placementNearest([]) == nil)
    assert(placementAllows(anchors: ["CEILING"], surface: .ceiling))
    assert(!placementAllows(anchors: ["FLOOR"], surface: .wall))
    let processed = RoomWallSnapshot(identifier: wall.identifier, x: 2, y: 1.5, z: 1, yaw: .pi, width: 4, height: 3, depth: 0.1)
    let match = RoomWallMatch(live: wall, processed: processed, byIdentifier: true)
    let (flipped, reseated) = reseatPlacementWall(hit.worldPoint, match: match, fit: nil)
    assert(reseated && simd_distance(flipped, simd_float3(1, 1, 1)) < 1e-5)
    // The processed wall extends one metre to the right; its new centre must not move the mark along it.
    let extended = RoomWallSnapshot(identifier: wall.identifier, x: 0.5, y: 1.5, z: 0.1, yaw: 0, width: 5, height: 3, depth: 0.1)
    let (unchangedAlong, projected) = reseatPlacementWall(hit.worldPoint,
      match: RoomWallMatch(live: wall, processed: extended, byIdentifier: true), fit: nil)
    assert(projected && simd_distance(unchangedAlong, simd_float3(1, 1, 0.1)) < 1e-5)
    let changedID = UUID().uuidString
    let updatedWall = RoomWallSnapshot(identifier: changedID, x: 0, y: 1.5, z: 0.15, yaw: 0, width: 4, height: 3, depth: 0.1)
    let updatedMatch = RoomWallMatch(live: updatedWall, processed: extended, byIdentifier: false)
    let fallback = placementWallMatch(hit.worldPoint, surfaceId: wall.identifier, live: [updatedWall], matches: [updatedMatch])
    assert(fallback.lookup == .nearest && fallback.match?.live.identifier == changedID)
    let (fallbackPoint, fallbackReseated) = reseatPlacementWall(hit.worldPoint, match: fallback.match, fit: nil)
    assert(fallbackReseated && simd_distance(fallbackPoint, unchangedAlong) < 1e-5)
    let byID = placementWallMatch(hit.worldPoint, surfaceId: wall.identifier, live: [updatedWall, wall], matches: [updatedMatch, match])
    assert(byID.lookup == .identifier && byID.match?.live.identifier == wall.identifier)
    let tooFar = placementWallMatch(simd_float3(1, 1, 0.5), surfaceId: wall.identifier, live: [updatedWall], matches: [updatedMatch])
    assert(tooFar.lookup == .none && tooFar.match == nil)
    let missingMatch = placementWallMatch(hit.worldPoint, surfaceId: wall.identifier, live: [updatedWall], matches: [])
    assert(missingMatch.lookup == .nearest && missingMatch.match == nil)
    let validMark = RoomMark(key: "textiles.curtain", hit: hit, position: hit.worldPoint, arDeltaCm: 2)
    var badPosition = validMark; badPosition.position.x = .nan
    let badDelta = RoomMark(key: "textiles.curtain", hit: hit, position: hit.worldPoint, arDeltaCm: .infinity)
    let badHit = SurfaceHit(kind: .wall, surfaceId: hit.surfaceId, worldPoint: hit.worldPoint, normal: hit.normal, local: .zero, distance: .nan)
    let badDistance = RoomMark(key: "textiles.curtain", hit: badHit, position: hit.worldPoint, arDeltaCm: nil)
    let finiteMarks = [badPosition, validMark, badDelta, badDistance].filter { $0.isFinite }
    assert(finiteMarks.count == 1 && JSONSerialization.isValidJSONObject(finiteMarks.map { $0.json }))
    let fit = RoomRigidFit(yaw: .pi / 2, translationX: 2, translationY: 0.5, translationZ: 1, rms: 0)
    let transformed = placementFitPoint(simd_float3(1, 1, 2), fit: fit)
    assert(simd_distance(transformed, simd_float3(4, 1.5, 0)) < 1e-5)
    let fittedWall = RoomWallSnapshot(identifier: wall.identifier, x: 2, y: 2, z: 1, yaw: .pi / 2, width: 4, height: 3, depth: 0.1)
    let (fitted, ok) = reseatPlacementWall(hit.worldPoint, match: RoomWallMatch(live: wall, processed: fittedWall, byIdentifier: true), fit: fit)
    assert(ok && simd_distance(fitted, simd_float3(2, 1.5, 0)) < 1e-5)
    let (unmatched, failed) = reseatPlacementWall(hit.worldPoint, match: nil, fit: fit)
    assert(!failed && unmatched == hit.worldPoint)
    let folding = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: "/tmp/keyif-m8-19-fold.json"))) as! [[String]]
    for pair in folding { assert(foldPlacementText(pair[0]) == pair[1]) }
    print("SurfacePlacement tests passed (intersection, finite walls/range, nearest, anchors, single-match projection, changed ids, finite marks, flipped wall, fit, unmatched, JS folding parity)")
  }
}
