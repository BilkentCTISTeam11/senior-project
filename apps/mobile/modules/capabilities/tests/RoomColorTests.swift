import Foundation
import simd
@main
struct RoomColorTests {
  static func main() throws {
    for (y, cb, cr, expected) in [(0.0, 128.0, 128.0, SIMD3<Float>(0, 0, 0)), (255, 128, 128, SIMD3(1, 1, 1)),
      (128, 128, 128, SIMD3(repeating: 128 / 255)), (76, 85, 255, SIMD3(1, 0, 0)),
      (150, 44, 21, SIMD3(0, 1, 0)), (29, 255, 107, SIMD3(0, 0, 1))] {
      let result = roomColorYCbCr(Float(y), Float(cb), Float(cr))
      assert(simd_length(result - expected) * 255 < 2)
    }
    // Distinct row strides and half-resolution chroma catch padding/plane-addressing mistakes.
    var luma = Array(repeating: UInt8(255), count: 16 * 12), chroma = Array(repeating: UInt8(0), count: 16 * 6)
    for row in 0..<12 { for col in 0..<12 { luma[row * 16 + col] = 128 } }
    for row in 0..<6 { for col in 0..<6 { chroma[row * 16 + col * 2] = 128; chroma[row * 16 + col * 2 + 1] = 128 } }
    func patch(_ u: Int, _ v: Int) -> SIMD3<Float>? {
      luma.withUnsafeBufferPointer { y in chroma.withUnsafeBufferPointer { uv in
        roomColorPatch(u: u, v: v, y: y.baseAddress!, yWidth: 12, yHeight: 12, yStride: 16,
          uv: uv.baseAddress!, uvWidth: 6, uvHeight: 6, uvStride: 16)
      } }
    }
    assert(roomColorHex(patch(6, 6)!) == "#808080" && patch(0, 0) == nil)
    for y in [UInt8(15), UInt8(246)] {
      luma = Array(repeating: y, count: 16 * 12); assert(patch(6, 6) == nil)
    }
    var accumulator = RoomColorAccumulator()
    for i in 0..<23 { accumulator.add(SIMD3(repeating: roomColorLinear(128 / 255)), frame: Double(i % 3)) }
    assert(accumulator.hex == nil)
    accumulator.add(SIMD3(repeating: roomColorLinear(128 / 255)), frame: 3)
    assert(accumulator.hex == "#808080")
    var oneFrame = RoomColorAccumulator()
    for _ in 0..<100 { oneFrame.add(SIMD3(repeating: 0.5), frame: 1) }
    assert(oneFrame.hex == nil)
    var trimmed = RoomColorAccumulator()
    for i in 0..<100 { trimmed.add(SIMD3(repeating: i < 15 ? 0 : i >= 85 ? 1 : roomColorLinear(128 / 255)), frame: Double(i / 30)) }
    assert(trimmed.hex == "#808080")
    for i in 100..<1000 { trimmed.add(SIMD3(repeating: roomColorLinear(128 / 255)), frame: Double(i)) }
    assert(trimmed.samples.count == 256)
    let k = simd_float3x3(columns: (SIMD3(500, 0, 0), SIMD3(0, 500, 0), SIMD3(320, 240, 1)))
    var camera = matrix_identity_float4x4; camera.columns.3 = SIMD4(1, 2, 3, 1)
    for uv in [SIMD2<Float>(100, 150), SIMD2(320, 240), SIMD2(500, 350)] {
      let ray = placementImageRay(u: uv.x, v: uv.y, intrinsics: k, cameraTransform: camera)
      let projected = roomColorProject(ray.origin + ray.direction * 2, cameraInverse: camera.inverse, intrinsics: k, resolution: SIMD2(640, 480), planeSize: SIMD2(640, 480))!
      assert(simd_distance(uv, projected) < 0.001)
      let scaled = roomColorProject(ray.origin + ray.direction * 2, cameraInverse: camera.inverse, intrinsics: k, resolution: SIMD2(640, 480), planeSize: SIMD2(320, 240))!
      assert(simd_distance(uv / 2, scaled) < 0.001)
    }
    for p in [SIMD3<Float>(0, 0, 2), SIMD3(10, 0, -2), SIMD3(0, 10, -2)] {
      assert(roomColorProject(p, cameraInverse: matrix_identity_float4x4, intrinsics: k, resolution: SIMD2(640, 480), planeSize: SIMD2(640, 480)) == nil)
    }
    let point = RoomColorPoint(position: SIMD3(0, 0, -2), normal: SIMD3(0, 0, 1))
    assert(roomColorIncidence(point, camera: .zero))
    assert(!roomColorIncidence(point, camera: SIMD3(0, 0, -1.9)))
    assert(!roomColorIncidence(RoomColorPoint(position: point.position, normal: SIMD3(1, 0, 0)), camera: .zero))
    var boxTransform = matrix_identity_float4x4; boxTransform.columns.3 = SIMD4(0, 0, -1, 1)
    let box = RoomColorObject(id: "box", category: "sofa", transform: boxTransform, size: SIMD3(repeating: 0.5))
    assert(roomColorOccluded(point.position, camera: .zero, ownObject: nil, skipObjects: false, objects: [box], walls: []))
    assert(!roomColorOccluded(SIMD3(0, 0, -0.75), camera: .zero, ownObject: "box", skipObjects: false, objects: [box], walls: []))
    assert(!roomColorOccluded(point.position, camera: .zero, ownObject: nil, skipObjects: true, objects: [box], walls: []))
    let wall = RoomWallSnapshot(identifier: "wall", x: 0, y: 1.5, z: 0, yaw: 0, width: 4, height: 3, depth: 0.1)
    let opening = RoomWallSnapshot(identifier: "door", x: 0, y: 1, z: 0, yaw: 0, width: 1, height: 2, depth: 0.1)
    let mark = RoomColorMark(id: UUID(), position: SIMD3(1, 1, 0), normal: SIMD3(0, 0, 1), kind: .wall)
    let grid = roomColorWallGrid(wall, openings: [opening], floor: 0, marks: [mark])
    assert(!grid.isEmpty && grid.allSatisfy { $0.position.y >= 0.12 && !(abs($0.position.x) <= 0.55 && $0.position.y <= 2.05) && simd_distance($0.position, mark.position) >= 0.3 })
    let disk = roomColorMarkDisk(mark)
    assert(disk.count == 7 && simd_distance(disk[0].position, mark.position) == 0)
    assert(disk.dropFirst().allSatisfy { abs(simd_distance($0.position, mark.position) - 0.1) < 1e-5 })
    assert(roomColorObjectFaces(RoomColorObject(id: "chair", category: "chair", transform: boxTransform, size: box.size), camera: .zero).isEmpty)
    let faces = roomColorObjectFaces(box, camera: SIMD3(2, 2, 0))
    assert(faces.count == 18 && faces.allSatisfy { abs($0.normal.y) < 0.001 })
    let table = RoomColorObject(id: "table", category: "table", transform: boxTransform, size: box.size)
    assert(roomColorObjectFaces(table, camera: SIMD3(2, 2, 0)).count == 27)
    let processed = RoomColorObject(id: "new", category: box.category, transform: boxTransform, size: box.size)
    assert(roomColorObjectMatches(live: [box], processed: [box, processed], fit: nil)[box.id] == box.id)
    assert(roomColorObjectMatches(live: [box], processed: [processed], fit: nil)[box.id] == "new")
    var far = boxTransform; far.columns.3.x = 2
    assert(roomColorObjectMatches(live: [box], processed: [RoomColorObject(id: "far", category: box.category, transform: far, size: box.size)], fit: nil).isEmpty)
    let nearestWall = RoomWallSnapshot(identifier: "new", x: 0.1, y: 1.5, z: 0.1, yaw: 0, width: 4, height: 3, depth: 0.1)
    assert(matchRoomWalls(live: [wall], processed: [wall]).first!.byIdentifier)
    assert(!matchRoomWalls(live: [wall], processed: [nearestWall]).first!.byIdentifier)
    assert(matchRoomWalls(live: [wall], processed: []).isEmpty)
    let hex = RoomColorValue(hex: "#123456", accepted: 24, frames: 3)
    var colors = RoomColorResult(); colors.walls["wall"] = hex; colors.floor = hex
    let raw: [String: Any] = ["version": 2, "walls": [["identifier": "wall"], ["identifier": "missing"]], "objects": [["identifier": "box"]]]
    let result = applyRoomColors(result: raw, colors: colors)
    assert(JSONSerialization.isValidJSONObject(result))
    let output = result["walls"] as! [[String: Any]]
    assert(output[0]["colorHex"] as? String == hex.hex && output[1]["colorHex"] == nil)
    assert((result["objects"] as! [[String: Any]])[0]["colorHex"] == nil)
    assert((result["surfaceColors"] as! [String: String])["floor"] == hex.hex)
    let hit = SurfaceHit(kind: .wall, surfaceId: nil, worldPoint: mark.position, normal: mark.normal, local: .zero, distance: 1)
    var a = RoomMark(key: "textiles.curtain", hit: hit, position: mark.position, arDeltaCm: nil)
    let undone = RoomMark(key: a.key, hit: hit, position: mark.position, arDeltaCm: nil)
    let replacement = RoomMark(key: a.key, hit: hit, position: mark.position, arDeltaCm: nil)
    let aKey = "mark:" + a.id.uuidString, undoneKey = "mark:" + undone.id.uuidString, replacementKey = "mark:" + replacement.id.uuidString
    var markAccumulators = [aKey: accumulator, undoneKey: accumulator, "wall:wall": accumulator]
    var markCursors = [aKey: 2, undoneKey: 7, "mark:" + UUID().uuidString: 3]
    pruneRoomColorMarks(accumulators: &markAccumulators, cursors: &markCursors, ids: [a.id, replacement.id])
    assert(markAccumulators[undoneKey] == nil && markCursors[undoneKey] == nil && markCursors.count == 1)
    assert(markAccumulators["wall:wall"] != nil && markAccumulators[replacementKey] == nil)
    colors.marks = roomColorMarkResults(accumulators: markAccumulators, ids: [a.id, replacement.id])
    assert(colors.marks[replacement.id] == nil && colors.marks[a.id]?.hex == "#808080")
    a.colorHex = colors.marks[a.id]?.hex
    assert(a.json["colorHex"] as? String == "#808080" && replacement.json["colorHex"] == nil)
    func inspect(_ value: Any) {
      let type = String(reflecting: Swift.type(of: value))
      for forbidden in ["CVPixelBuffer", "ARFrame", "Data", "SIMD", "Array"] { assert(!type.contains(forbidden), type) }
      for child in Mirror(reflecting: value).children { inspect(child.value) }
    }
    inspect(colors)
    // Changed identifiers must not map a wall across a 1.8 m corridor.
    let opposite = RoomWallSnapshot(identifier: "opposite", x: 0, y: 1.5, z: 1.8, yaw: 0, width: 4, height: 3, depth: 0.1)
    let corridor = matchRoomWalls(live: [wall], processed: [opposite])
    assert(corridor.count == 1 && !corridor[0].byIdentifier)
    assert(roomColorWallMatches(corridor, fit: fitRoomWalls(corridor)).isEmpty)
    assert(roomColorWallMatches(matchRoomWalls(live: [wall], processed: [wall]), fit: nil).count == 1)
    assert(roomColorWallMatches(matchRoomWalls(live: [wall], processed: [nearestWall]), fit: nil).count == 1)
    let rigid = RoomRigidFit(yaw: 0, translationX: 0, translationY: 0, translationZ: 1.8, rms: 0)
    assert(roomColorWallMatches(corridor, fit: rigid).count == 1) // legitimate whole-room rigid shift
    // Identical geometry reuses a cache; IDs/dimensions/transforms/marks invalidate it.
    var cache = RoomColorCache<[RoomColorPoint]>()
    var revision = RoomColorRevision(identifiers: [box.id], geometry: [box.size.x, box.centre.z])
    var builds = 0
    func build() -> [RoomColorPoint] { builds += 1; return roomColorObjectFaceGrid(box) }
    _ = cache.value(revision: revision, build: build)
    _ = cache.value(revision: revision, build: build)
    assert(builds == 1 && cache.builds == 1)
    revision.geometry[0] += 0.1; _ = cache.value(revision: revision, build: build)
    revision.geometry[1] += 0.1; _ = cache.value(revision: revision, build: build)
    revision.identifiers[0] = "changed"; _ = cache.value(revision: revision, build: build)
    revision.marks = [mark]; _ = cache.value(revision: revision, build: build)
    assert(builds == 5 && cache.builds == 5)
    cache.clear(); _ = cache.value(revision: revision, build: build)
    assert(builds == 6 && cache.builds == 1)
    let skinny = roomColorGrid(width: 0.3, height: 90, inset: 0.1, step: 0.25, limit: 16)
    assert(!skinny.isEmpty && skinny.count <= 16)
    assert(Set(skinny.map(\.x)).count == 1 && skinny.last!.y > 30)
    let sideways = roomColorGrid(width: 90, height: 0.3, inset: 0.1, step: 0.25, limit: 16)
    assert(sideways.count <= 16 && sideways.last!.x > 30 && Set(sideways.map(\.y)).count == 1)
    // Shared scheduler never exceeds 600, rotates incomplete rounds fairly and covers short targets.
    var totals = Array(repeating: 0, count: 7)
    for frame in 0..<7 {
      let schedule = roomColorPointSchedule(counts: Array(repeating: 1000, count: 7), offset: frame)
      assert(schedule.count == 600)
      for target in schedule { totals[target] += 1 }
    }
    assert(totals.allSatisfy { $0 == 600 })
    let mixed = roomColorPointSchedule(counts: [1000, 7, 0, 3], offset: 2)
    assert(mixed.count == 600 && mixed.filter { $0 == 1 }.count == 7 && mixed.filter { $0 == 3 }.count == 3 && !mixed.contains(2))
    assert(roomColorPointSchedule(counts: [], offset: 0).isEmpty)
    let tooMany = roomColorPointSchedule(counts: Array(repeating: 1, count: 700), offset: 600)
    assert(tooMany.count == 600 && tooMany.contains(699) && tooMany.contains(0))
    // Inline wall/floor/ceiling occlusion and rejection-reason helpers.
    assert(roomColorViewRejection(point, camera: SIMD3(0, 0, -1.9)) == .range)
    assert(roomColorViewRejection(RoomColorPoint(position: point.position, normal: SIMD3(1, 0, 0)), camera: .zero) == .angle)
    let polygon = [SIMD2<Float>(-3, -3), SIMD2(3, -3), SIMD2(3, 3), SIMD2(-3, 3)]
    let planes = RoomColorPlanes(floor: 0, ceiling: 3, edges: polygon.indices.map { (polygon[$0], polygon[($0 + 1) % polygon.count]) })
    assert(roomColorOccluded(SIMD3(0, -1, 0), camera: SIMD3(0, 1, 0), ownObject: nil, skipObjects: false, objects: [], walls: [], planes: planes))
    assert(!roomColorOccluded(SIMD3(0, 0, 0), camera: SIMD3(0, 1, 0), ownObject: nil, skipObjects: false, objects: [], walls: [], planes: planes))
    assert(roomColorOccluded(SIMD3(0, 4, 0), camera: SIMD3(0, 1, 0), ownObject: nil, skipObjects: false, objects: [], walls: [], planes: planes))
    assert(roomColorOccluded(SIMD3(0, 1, -1), camera: SIMD3(0, 1, 1), ownObject: nil, skipObjects: false, objects: [], walls: [RoomColorWallPlane(wall)]))
    luma = Array(repeating: 15, count: 16 * 12)
    luma.withUnsafeBufferPointer { y in chroma.withUnsafeBufferPointer { uv in
      if case .rejected(.dark) = roomColorReadPatch(u: 6, v: 6, y: y.baseAddress!, yWidth: 12, yHeight: 12, yStride: 16, uv: uv.baseAddress!, uvWidth: 6, uvHeight: 6, uvStride: 16) {} else { assertionFailure() }
    } }
    print("Review: cache reuse/invalidation/clear, corridor wall filter, pure undo mapping/pruning, skinny grids, 600-point budget/fairness, allocation-free occlusion and rejection reasons passed")
    print("Colour math, projection/ray round-trip, geometry, accumulation, stable IDs, mapping, pure serializer and result privacy passed")
  }
}
