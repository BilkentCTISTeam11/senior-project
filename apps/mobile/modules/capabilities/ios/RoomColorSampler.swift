import ARKit
import CoreVideo
import QuartzCore
import RoomPlan
import simd

/// Queue-owned until the stopped tap's whenIdle barrier. Only geometry and numeric colour
/// aggregates (bounded linear-RGB reservoirs/counters) survive sampling, until cleared.
/// No sample, buffer, image, depth or per-point pixel values survive the consumer closure.
final class RoomColorSampler: RoomFrameConsumer, @unchecked Sendable {
  static let roomColorSamplingEnabled = true
  private let room: LiveRoomMailbox
  private let marks: RoomColorMarkMailbox
  private var accumulators: [String: RoomColorAccumulator] = [:]
  private var cursors: [String: Int] = [:]
  private var roundRobin = 0
  private var cache = RoomColorCache<Geometry>()
  #if DEBUG
  private var temperatures: [Float] = []
  private var sampledFrames = 0
  private var estimatedFrames = 0
  private var slowSamples = 0
  private var thermals: [Int: Int] = [:]
  private var rejections = Dictionary(uniqueKeysWithValues: RoomColorRejection.allCases.map { ($0.rawValue, 0) })
  #endif
  init(room: LiveRoomMailbox, marks: RoomColorMarkMailbox) { self.room = room; self.marks = marks }
  private struct Target {
    let key: String
    let points: [RoomColorPoint]
    var ownObject: String? = nil
    var skipObjects = false
    var twoSided = false
  }
  private struct Geometry {
    let targets: [Target]
    let objects: [RoomColorObject]
    let walls: [RoomColorWallPlane]
    let planes: RoomColorPlanes
  }
  private func geometry(_ live: CapturedRoom, marks currentMarks: [RoomColorMark]) -> Geometry {
    let snapshot = PlacementRoom(live), objects = roomColorObjects(live)
    let planes = RoomColorPlanes(floor: snapshot.floor, ceiling: snapshot.ceiling, edges: snapshot.edges)
    var targets: [Target] = []
    let allOpenings = placementWallsForColors(live.doors + live.windows + live.openings)
    for wall in snapshot.walls {
      let openings = allOpenings.filter { abs(cos($0.yaw - wall.yaw)) >= cos(Double.pi / 18) }
      targets.append(Target(key: "wall:" + wall.identifier,
        points: roomColorWallGrid(wall, openings: openings, floor: snapshot.floor, marks: currentMarks), twoSided: true))
    }
    for object in objects {
      let points = roomColorObjectFaceGrid(object)
      if !points.isEmpty { targets.append(Target(key: "object:" + object.id, points: points, ownObject: object.id)) }
    }
    // Floor/ceiling are inset from every edge, including concave outlines.
    let vertices = snapshot.edges.flatMap { [$0.0, $0.1] }
    if let minX = vertices.map(\.x).min(), let maxX = vertices.map(\.x).max(),
      let minZ = vertices.map(\.y).min(), let maxZ = vertices.map(\.y).max() {
      let grid = roomColorGrid(width: maxX - minX, height: maxZ - minZ, inset: 0.15, step: 0.4)
      for kind in [PlacementSurfaceKind.floor, .ceiling] {
        let points = grid.compactMap { local -> RoomColorPoint? in
          let p = SIMD3(local.x + (minX + maxX) / 2, kind == .floor ? snapshot.floor : snapshot.ceiling, local.y + (minZ + maxZ) / 2)
          guard planes.contains(p), !roomColorNearMark(p, kind: kind, marks: currentMarks),
            snapshot.edges.allSatisfy({ roomColorEdgeDistance(SIMD2(p.x, p.z), $0.0, $0.1) >= 0.15 }) else { return nil }
          if kind == .floor && objects.contains(where: { object in
            let local = object.inverse * SIMD4(p, 1)
            return abs(local.x) <= object.size.x / 2 && abs(local.z) <= object.size.z / 2
          }) { return nil }
          return RoomColorPoint(position: p, normal: SIMD3(0, kind == .floor ? 1 : -1, 0))
        }
        targets.append(Target(key: kind.rawValue, points: points))
      }
    }
    for mark in currentMarks { targets.append(Target(key: "mark:" + mark.id.uuidString, points: roomColorMarkDisk(mark), skipObjects: true, twoSided: mark.kind == .wall)) }
    return Geometry(targets: targets, objects: objects, walls: snapshot.walls.map(RoomColorWallPlane.init), planes: planes)
  }
  private func reject(_ reason: RoomColorRejection) {
    #if DEBUG
    rejections[reason.rawValue, default: 0] += 1
    #endif
  }
  /// Called after result at the idle barrier, or enqueued by tearDown behind any in-flight consumer.
  func clear() {
    accumulators.removeAll(); cursors.removeAll(); roundRobin = 0; cache.clear()
    #if DEBUG
    temperatures.removeAll(); sampledFrames = 0; estimatedFrames = 0; slowSamples = 0
    thermals.removeAll(); rejections = Dictionary(uniqueKeysWithValues: RoomColorRejection.allCases.map { ($0.rawValue, 0) })
    #endif
  }
  func roomFrameTap(didSample frame: FrameSample) {
    let start = CACurrentMediaTime()
    defer {
      let ms = (CACurrentMediaTime() - start) * 1000
      if ms > 25 {
        #if DEBUG
        slowSamples += 1
        #endif
        NSLog("RoomColorSampler slow: %.1f ms", ms)
      }
    }
    guard let live = room.peek() else { reject(.peekNil); return }
    let currentMarks = marks.peek()
    pruneRoomColorMarks(accumulators: &accumulators, cursors: &cursors, ids: currentMarks.map(\.id))
    guard case .normal = frame.trackingState else { reject(.tracking); return }
    guard CVPixelBufferGetPixelFormatType(frame.capturedImage) == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange else { reject(.pixelFormat); return }
    guard CVPixelBufferGetPlaneCount(frame.capturedImage) == 2 else { reject(.planeCount); return }
    let buffer = frame.capturedImage
    guard CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else { return }
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    guard let yBase = CVPixelBufferGetBaseAddressOfPlane(buffer, 0)?.assumingMemoryBound(to: UInt8.self),
      let uvBase = CVPixelBufferGetBaseAddressOfPlane(buffer, 1)?.assumingMemoryBound(to: UInt8.self) else { return }
    let yw = CVPixelBufferGetWidthOfPlane(buffer, 0), yh = CVPixelBufferGetHeightOfPlane(buffer, 0)
    let cw = CVPixelBufferGetWidthOfPlane(buffer, 1), ch = CVPixelBufferGetHeightOfPlane(buffer, 1)
    let ys = CVPixelBufferGetBytesPerRowOfPlane(buffer, 0), cs = CVPixelBufferGetBytesPerRowOfPlane(buffer, 1)
    guard yw >= 5, yh >= 5, cw >= 3, ch >= 3, ys >= yw, cs >= cw * 2 else { reject(.margin); return }
    let revision = roomColorRevision(live, marks: currentMarks)
    let geometry = cache.value(revision: revision) { self.geometry(live, marks: currentMarks) }
    let targets = geometry.targets
    for target in targets where accumulators[target.key] == nil { accumulators[target.key] = RoomColorAccumulator() }
    guard !targets.isEmpty else { return }
    let camera = SIMD3(frame.cameraTransform.columns.3.x, frame.cameraTransform.columns.3.y, frame.cameraTransform.columns.3.z)
    let inverse = frame.cameraTransform.inverse
    #if DEBUG
    sampledFrames += 1
    thermals[ProcessInfo.processInfo.thermalState.rawValue, default: 0] += 1
    if let temperature = frame.ambientColorTemperature, temperature.isFinite {
      estimatedFrames += 1
      if temperatures.count < 256 { temperatures.append(Float(temperature)) }
      else { let i = Int.random(in: 0..<estimatedFrames); if i < 256 { temperatures[i] = Float(temperature) } }
    }
    #endif
    let schedule = roomColorPointSchedule(counts: targets.map { $0.points.count }, offset: roundRobin)
    roundRobin += 1
    for i in schedule {
      let target = targets[i]
      let cursor = cursors[target.key, default: 0]
      let point = target.points[cursor % target.points.count]
      cursors[target.key] = cursor + 1
      if let reason = roomColorViewRejection(point, camera: camera, twoSided: target.twoSided) { reject(reason); continue }
      guard let image = roomColorProject(point.position, cameraInverse: inverse, intrinsics: frame.intrinsics,
        resolution: SIMD2(Float(frame.imageResolution.width), Float(frame.imageResolution.height)), planeSize: SIMD2(Float(yw), Float(yh))) else { reject(.margin); continue }
      if roomColorOccluded(point.position, camera: camera, ownObject: target.ownObject, skipObjects: target.skipObjects,
        objects: geometry.objects, walls: geometry.walls, planes: geometry.planes) { reject(.occluded); continue }
      switch roomColorReadPatch(u: Int(image.x.rounded()), v: Int(image.y.rounded()),
        y: yBase, yWidth: yw, yHeight: yh, yStride: ys, uv: uvBase, uvWidth: cw, uvHeight: ch, uvStride: cs) {
      case .color(let linear): accumulators[target.key, default: RoomColorAccumulator()].add(linear, frame: frame.timestamp)
      case .rejected(let reason): reject(reason)
      }
    }
  }
  /// Called only after whenIdle, using the frozen live room at Done.
  func result(live: CapturedRoom?, processed: CapturedRoom, marks: [RoomMark]) -> RoomColorResult {
    defer { clear() }
    guard let live else { return RoomColorResult() }
    let wallMatches = matchRoomWalls(live: placementWalls(live), processed: placementWalls(processed))
    let fit = fitRoomWalls(wallMatches)
    let objectMatches = roomColorObjectMatches(live: roomColorObjects(live), processed: roomColorObjects(processed), fit: fit)
    func value(_ key: String) -> RoomColorValue? { roomColorValue(accumulators[key]) }
    var result = RoomColorResult()
    for match in roomColorWallMatches(wallMatches, fit: fit) { result.walls[match.processed.identifier] = value("wall:" + match.live.identifier) }
    for (id, processedId) in objectMatches { result.objects[processedId] = value("object:" + id) }
    result.marks = roomColorMarkResults(accumulators: accumulators, ids: marks.map(\.id))
    result.floor = value("floor"); result.ceiling = value("ceiling")
    #if DEBUG
    let matched = result.walls.count + result.objects.count + result.marks.count + (result.floor == nil ? 0 : 1) + (result.ceiling == nil ? 0 : 1)
    let eligible = accumulators.values.filter { $0.hex != nil }.count
    let sorted = temperatures.sorted(), median = sorted.isEmpty ? "unavailable" : String((sorted[(sorted.count - 1) / 2] + sorted[sorted.count / 2]) / 2)
    NSLog("RoomColorSampler targets=%ld matched=%ld dropped=%ld slowSamples=%ld temperatureMedian=%@ estimateFrames=%ld/%ld", accumulators.count, matched, eligible - matched, slowSamples, median, estimatedFrames, sampledFrames)
    NSLog("RoomColorSampler gridRebuilds=%ld rejectionCounts=%@", cache.builds, String(describing: rejections))
    NSLog("RoomColorSampler thermal sampled-frame counts=%@; tap throttles fair to 1Hz, serious/critical to 0Hz", String(describing: thermals))
    for (key, accumulator) in accumulators.sorted(by: { $0.key < $1.key }) {
      NSLog("RoomColorSampler target=%@ accepted=%ld frames=%ld raw=%@ corrected=%@ (correction disabled)", key, accumulator.accepted, accumulator.frames, accumulator.hex ?? "unavailable", accumulator.hex ?? "unavailable")
    }
    #endif
    return result
  }
}
private func roomColorObjects(_ room: CapturedRoom) -> [RoomColorObject] {
  room.objects.map { RoomColorObject(id: $0.identifier.uuidString, category: RoomCaptureSerializer.category($0.category), transform: $0.transform, size: $0.dimensions) }
}
private func placementWallsForColors(_ surfaces: [CapturedRoom.Surface]) -> [RoomWallSnapshot] {
  surfaces.map { surface in
    let t = surface.transform
    return RoomWallSnapshot(identifier: surface.identifier.uuidString, x: Double(t.columns.3.x), y: Double(t.columns.3.y), z: Double(t.columns.3.z),
      yaw: atan2(-Double(t.columns.0.z), Double(t.columns.0.x)), width: Double(surface.dimensions.x), height: Double(surface.dimensions.y), depth: Double(surface.dimensions.z))
  }.filter { $0.isFinite }
}
private func roomColorEdgeDistance(_ p: SIMD2<Float>, _ a: SIMD2<Float>, _ b: SIMD2<Float>) -> Float {
  let d = b - a, length = simd_length_squared(d)
  let t = length > 0 ? min(1, max(0, simd_dot(p - a, d) / length)) : 0
  return simd_distance(p, a + t * d)
}

/// Compare capture identifiers, dimensions and full transforms; include polygons and marks, exclude confidence.
private func roomColorRevision(_ room: CapturedRoom, marks: [RoomColorMark]) -> RoomColorRevision {
  var revision = RoomColorRevision(marks: marks)
  for (kind, surfaces) in [("wall", room.walls), ("door", room.doors), ("window", room.windows), ("opening", room.openings)] {
    for surface in surfaces {
      revision.identifiers.append(kind + ":" + surface.identifier.uuidString)
      revision.geometry += RoomCaptureSerializer.matrix(surface.transform)
      revision.geometry += [surface.dimensions.x, surface.dimensions.y, surface.dimensions.z]
    }
  }
  for object in room.objects {
    revision.identifiers.append(object.identifier.uuidString + ":" + RoomCaptureSerializer.category(object.category))
    revision.geometry += RoomCaptureSerializer.matrix(object.transform)
    revision.geometry += [object.dimensions.x, object.dimensions.y, object.dimensions.z]
  }
  for (index, floor) in room.floors.enumerated() {
    revision.identifiers.append("floor:" + String(index) + ":" + String(floor.polygonCorners.count))
    revision.geometry += RoomCaptureSerializer.matrix(floor.transform)
    revision.geometry += [floor.dimensions.x, floor.dimensions.y, floor.dimensions.z]
    for point in floor.polygonCorners { revision.geometry += [point.x, point.y, point.z] }
  }
  return revision
}
