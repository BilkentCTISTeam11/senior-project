#if DEBUG
import ARKit
import CoreVideo
import QuartzCore
import RoomPlan

enum RoomProbeSetup: String {
  case off, `default`, customSession, customSessionRerun, customSessionMesh
  var code: Int {
    switch self {
    case .off: return 0; case .default: return 1; case .customSession: return 2
    case .customSessionRerun: return 3; case .customSessionMesh: return 4
    }
  }
  /// Setups 2-4 inject an un-run ARSession into RoomCaptureView.
  var injectsSession: Bool { self == .customSession || self == .customSessionRerun || self == .customSessionMesh }
  var reruns: Bool { self == .customSessionRerun || self == .customSessionMesh }
}

/// The probe timer must not keep RoomPlan's session alive.
private struct WeakSession: @unchecked Sendable { weak var value: ARSession? }

enum RoomProbeTick { case dropped, nilFrame, duplicate }

/// Lock protects numeric-only state shared with the serial utility consumer. The
/// timer's lifecycle is MainActor-owned. No image, depth, ARFrame or buffer is kept.
final class ProbeConsumer: RoomFrameConsumer, @unchecked Sendable {
  private let lock = NSLock()
  private let setup: RoomProbeSetup
  private var startedAt = CACurrentMediaTime()
  private var stoppedAt: Double?
  private var rows: [Int: [String: Any]] = [:]
  private var pixelBuffer: [String: Any] = ["available": false, "format": 0, "width": 0, "height": 0]
  private var configurations: [[String: Any]] = []
  private var rerun: [String: Any] = ["status": 0, "sceneDepthSupported": false, "smoothedSceneDepthSupported": false,
                                       "delaySeconds": 0.0, "sceneReconstructionBefore": 0, "sceneReconstructionApplied": 0]
  private var didRerun = false
  // LV-0b: numbers only. The depth stash is one tightly packed copy, consumed on the tap queue and then dropped.
  private var depthStash: DepthFrameCopy?
  private var depthAccumulator = DepthAccumulator()
  private var depthCopyMs: [Double] = []
  private var depthProcessMs: [Double] = []
  private var depthSkippedFormat = 0
  private var meshBase: [String: Any]?
  private var meshUp: [LevelBin] = []
  private var meshDown: [LevelBin] = []
  @MainActor private weak var tap: RoomFrameTap?
  private var errors: [[String: Any]] = []
  private var started = false
  private var processingSucceeded = false
  private var instructionTransitions = 0
  private var previousFrameTimestamp: Double?
  @MainActor private var timer: Timer?

  init(setup: RoomProbeSetup) { self.setup = setup }

  /// Idempotent: a second call neither adds a timer nor resets the re-run state. The session is held weakly.
  @MainActor func start(tap: RoomFrameTap, session: ARSession, scanning: @escaping () -> Bool) {
    guard timer == nil else { return }
    self.tap = tap
    locked { startedAt = CACurrentMediaTime() }
    recordSecond(rate: tap.effectiveRate, thermal: RoomFrameTap.thermal.rawValue)
    let weakSession = WeakSession(value: session)
    let timer = Timer(timeInterval: 1, repeats: true) { [weak self, weak tap] _ in
      MainActor.assumeIsolated {
        guard let tap else { return }
        self?.recordSecond(rate: tap.effectiveRate, thermal: RoomFrameTap.thermal.rawValue)
        guard let session = weakSession.value else { return }
        self?.recordAnchors(session: session)
        self?.rerunIfReady(session, scanning: scanning())
      }
    }
    RunLoop.main.add(timer, forMode: .common)
    self.timer = timer
  }

  @MainActor func stop(tap: RoomFrameTap) {
    timer?.invalidate(); timer = nil
    // Scan ended before the re-run happened (status 6).
    if setup.reruns { locked { if !didRerun { didRerun = true; rerun["status"] = 6 } } }
    // Teardown after preview must not replace the final scanning thermal state.
    guard locked({ stoppedAt == nil }) else { return }
    recordSecond(rate: tap.effectiveRate, thermal: RoomFrameTap.thermal.rawValue)
    locked { if stoppedAt == nil { stoppedAt = CACurrentMediaTime() } }
  }

  private func locked<T>(_ body: () -> T) -> T {
    lock.lock(); defer { lock.unlock() }
    return body()
  }

  // Called only inside locked { }, including both timestamp reads.
  private func second() -> Int { Int(max(0, (stoppedAt ?? CACurrentMediaTime()) - startedAt)) }

  private func row(_ second: Int) -> [String: Any] {
    rows[second] ?? [
      "second": second, "durationSeconds": 0.0, "rateHz": 0.0, "thermal": 0,
      "sampled": 0, "dropped": 0, "nilFrames": 0, "duplicates": 0,
      "sceneDepth": 0, "smoothedSceneDepth": 0,
      "tracking": ["normal": 0, "unavailable": 0, "initializing": 0, "excessiveMotion": 0,
                   "insufficientFeatures": 0, "relocalizing": 0, "unknown": 0],
      "slowSamples": 0, "maxProcessingMs": 0.0, "maxFrameGapMs": 0.0,
      "meshAnchors": 0, "meshFaces": 0, "planeAnchors": 0, "planeFloor": 0, "planeCeiling": 0, "planeOther": 0,
      "anchorReadMs": 0.0,
    ]
  }

  private func increment(_ key: String, in row: inout [String: Any]) {
    row[key] = (row[key] as? Int ?? 0) + 1
  }

  func recordSecond(rate: Double, thermal: Int) {
    locked {
      let index = second()
      var value = row(index)
      value["rateHz"] = finite(rate)
      value["thermal"] = thermal
      rows[index] = value
    }
  }

  func recordTick(_ tick: RoomProbeTick) {
    locked {
      let index = second()
      var value = row(index)
      let key: String
      switch tick { case .dropped: key = "dropped"; case .nilFrame: key = "nilFrames"; case .duplicate: key = "duplicates" }
      increment(key, in: &value)
      rows[index] = value
    }
  }

  func recordSample(_ sample: FrameSample) {
    locked {
      let index = second()
      var value = row(index)
      increment("sampled", in: &value)
      if sample.hasSceneDepth { increment("sceneDepth", in: &value) }
      if sample.hasSmoothedSceneDepth { increment("smoothedSceneDepth", in: &value) }
      var tracking = value["tracking"] as? [String: Int] ?? [:]
      let key: String
      switch sample.trackingState {
      case .normal: key = "normal"
      case .notAvailable: key = "unavailable"
      case .limited(let reason):
        switch reason {
        case .initializing: key = "initializing"
        case .excessiveMotion: key = "excessiveMotion"
        case .insufficientFeatures: key = "insufficientFeatures"
        case .relocalizing: key = "relocalizing"
        @unknown default: key = "unknown"
        }
      }
      tracking[key, default: 0] += 1
      value["tracking"] = tracking
      if let previous = previousFrameTimestamp {
        value["maxFrameGapMs"] = max(value["maxFrameGapMs"] as? Double ?? 0,
                                     finite(max(0, sample.timestamp - previous) * 1000))
      }
      previousFrameTimestamp = sample.timestamp
      rows[index] = value
    }
  }

  func roomFrameTap(didSample frame: FrameSample) {
    locked {
      guard pixelBuffer["available"] as? Bool != true else { return }
      pixelBuffer = ["available": true, "format": CVPixelBufferGetPixelFormatType(frame.capturedImage),
                     "width": CVPixelBufferGetWidth(frame.capturedImage), "height": CVPixelBufferGetHeight(frame.capturedImage)]
    }
    processDepth()
  }

  // MARK: LV-0b depth usefulness (channel B)

  /// Called by RoomFrameTap.tick() on main before the queue hop, under the tap's gates. Copies sceneDepth row by row
  /// (rows are padded) and never keeps the frame; no copy after stop or while tracking is not normal.
  @MainActor func copyDepth(_ frame: ARFrame) {
    guard locked({ stoppedAt == nil }), frame.camera.trackingState == .normal, let depth = frame.sceneDepth,
          let confidence = depth.confidenceMap else { return }
    let start = CACurrentMediaTime()
    let map = depth.depthMap
    let width = CVPixelBufferGetWidth(map), height = CVPixelBufferGetHeight(map)
    guard CVPixelBufferGetPixelFormatType(map) == kCVPixelFormatType_DepthFloat32,
          CVPixelBufferGetPixelFormatType(confidence) == kCVPixelFormatType_OneComponent8,
          CVPixelBufferGetWidth(confidence) == width, CVPixelBufferGetHeight(confidence) == height else {
      locked { depthSkippedFormat += 1 }
      return
    }
    CVPixelBufferLockBaseAddress(map, .readOnly); CVPixelBufferLockBaseAddress(confidence, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(confidence, .readOnly); CVPixelBufferUnlockBaseAddress(map, .readOnly) }
    guard let depthBase = CVPixelBufferGetBaseAddress(map), let confidenceBase = CVPixelBufferGetBaseAddress(confidence) else { return }
    let values = levelCopyPaddedRows(base: depthBase, width: width, height: height,
                                     bytesPerRow: CVPixelBufferGetBytesPerRow(map), as: Float.self)
    let levels = levelCopyPaddedRows(base: confidenceBase, width: width, height: height,
                                     bytesPerRow: CVPixelBufferGetBytesPerRow(confidence), as: UInt8.self)
    guard values.count == width * height, levels.count == width * height else { return }
    let copy = DepthFrameCopy(depth: values, confidence: levels, width: width, height: height,
                              intrinsics: frame.camera.intrinsics, imageWidth: Double(frame.camera.imageResolution.width),
                              imageHeight: Double(frame.camera.imageResolution.height), transform: frame.camera.transform)
    let milliseconds = finite((CACurrentMediaTime() - start) * 1000)
    locked {
      depthStash = copy
      if depthCopyMs.count < 4000 { depthCopyMs.append(milliseconds) }
    }
  }

  /// Runs on the tap's serial queue; the stash is taken (and so dropped) here.
  private func processDepth() {
    guard let stash = locked({ () -> DepthFrameCopy? in let value = depthStash; depthStash = nil; return value }) else { return }
    let start = CACurrentMediaTime()
    var local = DepthAccumulator()
    local.accumulate(stash)
    let milliseconds = finite((CACurrentMediaTime() - start) * 1000)
    locked {
      depthAccumulator.merge(local)
      if depthProcessMs.count < 4000 { depthProcessMs.append(milliseconds) }
    }
  }

  func recordProcessing(milliseconds: Double) {
    locked {
      let index = second()
      var value = row(index)
      if milliseconds > 150 { increment("slowSamples", in: &value) }
      value["maxProcessingMs"] = max(value["maxProcessingMs"] as? Double ?? 0, finite(milliseconds))
      rows[index] = value
    }
  }

  @MainActor func recordConfiguration(_ session: ARSession) {
    // Snapshot a copy; never modify RoomPlan's configuration in place.
    let configuration = session.configuration?.copy() as? ARConfiguration
    let seconds = locked { finite(CACurrentMediaTime() - startedAt) }
    var value: [String: Any] = [
      "seconds": seconds, "available": configuration != nil,
      "worldTracking": false, "frameSemantics": 0, "planeDetection": 0, "sceneReconstruction": 0,
      "videoWidth": 0, "videoHeight": 0, "videoFps": 0,
    ]
    if let configuration {
      value["frameSemantics"] = configuration.frameSemantics.rawValue
      value["videoWidth"] = finite(configuration.videoFormat.imageResolution.width)
      value["videoHeight"] = finite(configuration.videoFormat.imageResolution.height)
      value["videoFps"] = configuration.videoFormat.framesPerSecond
      if let world = configuration as? ARWorldTrackingConfiguration {
        value["worldTracking"] = true
        value["planeDetection"] = world.planeDetection.rawValue
        value["sceneReconstruction"] = world.sceneReconstruction.rawValue
      }
    }
    locked { configurations.append(value) }
  }

  @MainActor func didStart(session: ARSession) {
    locked { started = true }
    recordConfiguration(session)
  }

  /// LV-0a showed `session.configuration` is nil in didStart, so the re-run (setups 3 and 4) waits for the first
  /// 1 Hz tick where it is readable. `didRerun` is set before `run`; never after the host left `.scanning`.
  /// Setup 4 inserts the mesh option into RoomPlan's own sceneReconstruction bits (union, never assignment).
  @MainActor private func rerunIfReady(_ session: ARSession, scanning: Bool) {
    guard setup.reruns, !locked({ didRerun }) else { return }
    guard scanning else {
      locked { didRerun = true; rerun["status"] = 6 }; NSLog("Room probe rerun skipped: 6"); return
    }
    let delay = locked { finite(CACurrentMediaTime() - startedAt) }
    guard let copy = session.configuration?.copy() else {
      if delay > 15 { locked { didRerun = true; rerun["status"] = 5; rerun["delaySeconds"] = delay }; NSLog("Room probe rerun skipped: 5") }
      return
    }
    locked { didRerun = true; rerun["delaySeconds"] = delay }
    guard let configuration = copy as? ARWorldTrackingConfiguration else {
      locked { rerun["status"] = 3 }; NSLog("Room probe rerun skipped: 3"); return
    }
    let before = configuration.sceneReconstruction.rawValue
    let depth = type(of: configuration).supportsFrameSemantics(.sceneDepth)
    let smoothed = type(of: configuration).supportsFrameSemantics(.smoothedSceneDepth)
    if setup == .customSessionMesh {
      let classified = type(of: configuration).supportsSceneReconstruction(.meshWithClassification)
      guard classified || type(of: configuration).supportsSceneReconstruction(.mesh) else {
        locked { rerun["status"] = 4; rerun["sceneReconstructionBefore"] = before; rerun["sceneReconstructionApplied"] = before }
        NSLog("Room probe rerun skipped: 4"); return
      }
      configuration.sceneReconstruction.insert(classified ? .meshWithClassification : .mesh)
    } else {
      if depth { configuration.frameSemantics.insert(.sceneDepth) }
      if smoothed { configuration.frameSemantics.insert(.smoothedSceneDepth) }
    }
    let applied = configuration.sceneReconstruction.rawValue
    session.run(configuration, options: [])
    locked {
      rerun["status"] = 1; rerun["sceneDepthSupported"] = depth; rerun["smoothedSceneDepthSupported"] = smoothed
      rerun["sceneReconstructionBefore"] = before; rerun["sceneReconstructionApplied"] = applied
    }
  }

  /// Counts only (no vertex buffers); the frame reference does not outlive the function.
  @MainActor func recordAnchors(session: ARSession) {
    let start = CACurrentMediaTime()
    var mesh = 0, faces = 0, planes = 0, floor = 0, ceiling = 0, other = 0
    if let anchors = session.currentFrame?.anchors {
      for anchor in anchors {
        if let meshAnchor = anchor as? ARMeshAnchor { mesh += 1; faces += meshAnchor.geometry.faces.count }
        else if let plane = anchor as? ARPlaneAnchor {
          planes += 1
          switch plane.classification { case .floor: floor += 1; case .ceiling: ceiling += 1; default: other += 1 }
        }
      }
    }
    let milliseconds = finite((CACurrentMediaTime() - start) * 1000)
    locked {
      let index = second()
      var value = row(index)
      value["meshAnchors"] = mesh; value["meshFaces"] = faces; value["planeAnchors"] = planes
      value["planeFloor"] = floor; value["planeCeiling"] = ceiling; value["planeOther"] = other
      value["anchorReadMs"] = max(value["anchorReadMs"] as? Double ?? 0, milliseconds)
      rows[index] = value
    }
  }

  // MARK: LV-0b final mesh snapshot (channel A)

  private final class MeshReduction: @unchecked Sendable {
    var accumulator = MeshAccumulator()
    var processMs = 0.0
  }

  /// Copies ONE mesh anchor at a time into plain Data on main, reduces it on the tap's serial queue and waits, so
  /// copies never overlap in memory and the host's `whenIdle` join is trivially satisfied. Only 1-D Y histograms and
  /// counts survive; the Data and the anchors are dropped before returning.
  @MainActor func snapshotMesh(session: ARSession) {
    guard locked({ meshBase == nil }) else { return }
    let before = Self.megabytes(capturePhysFootprint())
    var peak = before
    var copyMs = 0.0
    let reduction = MeshReduction()
    // Totals as of the last anchor whose reduction finished; `reduction` is never read after a timeout.
    var completed = MeshAccumulator()
    var completedProcessMs = 0.0
    var timedOut = false
    let anchors = (session.currentFrame?.anchors ?? []).compactMap { $0 as? ARMeshAnchor }
    let queueHop = tap
    for anchor in anchors {
      let start = CACurrentMediaTime()
      let copy = autoreleasepool { Self.copyMeshAnchor(anchor) }
      copyMs += (CACurrentMediaTime() - start) * 1000
      guard let copy else { continue }
      peak = max(peak, Self.megabytes(capturePhysFootprint()))
      let work: @Sendable () -> Void = {
        let reduceStart = CACurrentMediaTime()
        reduction.accumulator.reduce(copy)
        reduction.processMs += (CACurrentMediaTime() - reduceStart) * 1000
      }
      if let queueHop {
        let done = DispatchSemaphore(value: 0)
        queueHop.probeAsync { work(); done.signal() }
        if done.wait(timeout: .now() + 2) == .timedOut { timedOut = true; break }
      } else { work() }
      completed = reduction.accumulator; completedProcessMs = reduction.processMs
    }
    let after = Self.megabytes(capturePhysFootprint())
    let m = completed
    let up = m.up.pruned(minWeight: 0.05), down = m.down.pruned(minWeight: 0.05)
    let base: [String: Any] = [
      "available": m.anchors > 0, "anchors": m.anchors, "faces": m.faces, "vertices": m.vertices, "bytes": m.bytes,
      "copyMs": finite(copyMs), "processMs": finite(completedProcessMs), "timedOut": timedOut,
      "footprintBeforeMb": before, "footprintPeakMb": peak, "footprintAfterMb": after,
      "classificationAvailable": m.classificationAvailable, "classes": m.classes,
      "upFaces": m.upFaces, "downFaces": m.downFaces, "verticalFaces": m.verticalFaces,
    ]
    locked { meshBase = base; meshUp = up; meshDown = down }
  }

  private static func megabytes(_ bytes: UInt64?) -> Double { Double(bytes ?? 0) / 1_048_576 }

  @MainActor private static func copyMeshAnchor(_ anchor: ARMeshAnchor) -> MeshAnchorCopy? {
    let geometry = anchor.geometry
    let vertices = geometry.vertices, faces = geometry.faces
    guard vertices.format == .float3, vertices.stride >= 12, faces.indexCountPerPrimitive == 3,
          faces.bytesPerIndex == 2 || faces.bytesPerIndex == 4 else { return nil }
    let vertexBytes = max(0, min(vertices.stride * vertices.count, vertices.buffer.length - vertices.offset))
    let faceBytes = max(0, min(faces.count * 3 * faces.bytesPerIndex, faces.buffer.length))
    let vertexData = Data(bytes: vertices.buffer.contents() + vertices.offset, count: vertexBytes)
    let faceData = Data(bytes: faces.buffer.contents(), count: faceBytes)
    var classData: Data?
    var classStride = 0
    if let source = geometry.classification, source.count == faces.count, source.stride >= 1 {
      let bytes = max(0, min(source.stride * source.count, source.buffer.length - source.offset))
      classData = Data(bytes: source.buffer.contents() + source.offset, count: bytes)
      classStride = source.stride
    }
    return MeshAnchorCopy(vertexData: vertexData, vertexStride: vertices.stride, vertexCount: vertices.count,
                          faceData: faceData, bytesPerIndex: faces.bytesPerIndex, faceCount: faces.count,
                          classificationData: classData, classificationStride: classStride, transform: anchor.transform)
  }

  func recordInstructionTransition() { locked { instructionTransitions += 1 } }
  func didProcess() { locked { processingSucceeded = true } }

  func recordError(code: Int, roomPlanCode: Int) {
    locked {
      errors.append(["seconds": finite(CACurrentMediaTime() - startedAt), "code": code, "roomPlanCode": roomPlanCode])
    }
    // Errors may terminate capture before a shareable raw scan exists.
    NSLog("Room probe error: %ld RoomPlan: %ld", code, roomPlanCode)
  }

  @MainActor static func walls(_ room: CapturedRoom) -> [RoomWallSnapshot] {
    placementWalls(room)
  }

  @MainActor func result(live: [RoomWallSnapshot], processed: CapturedRoom) -> [String: Any] {
    let finalWalls = Self.walls(processed)
    let pairs = matchRoomWalls(live: live, processed: finalWalls)
    let distances = pairs.map { finite($0.distance * 100) }.sorted()
    let angles = pairs.map { finite($0.yawDifference * 180 / .pi) }.sorted()
    let fit = fitRoomWalls(pairs)
    let walls: [String: Any] = [
      "liveCount": live.count, "processedCount": finalWalls.count,
      "matchedByIdentifier": pairs.filter { $0.byIdentifier }.count,
      "unmatchedLive": live.count - pairs.count, "unmatchedProcessed": finalWalls.count - pairs.count,
      "pairs": pairs.map { ["byIdentifier": $0.byIdentifier, "centroidCm": finite($0.distance * 100),
                             "yawDegrees": finite($0.yawDifference * 180 / .pi)] as [String: Any] },
      "medianCentroidCm": median(distances), "maxCentroidCm": distances.last ?? 0,
      "medianYawDegrees": median(angles), "maxYawDegrees": angles.last ?? 0,
      "fit": ["available": fit != nil, "yawDegrees": finite((fit?.yaw ?? 0) * 180 / .pi),
              "translationXCm": finite((fit?.translationX ?? 0) * 100),
              "translationYCm": finite((fit?.translationY ?? 0) * 100),
              "translationZCm": finite((fit?.translationZ ?? 0) * 100), "rmsCm": finite((fit?.rms ?? 0) * 100)],
    ]
    // DEBUG numeric evidence for M8-11b: world-space mean y and horizontal area,
    // without RoomPlan identifiers or a second-floor production conversion.
    let floors: [[String: Double]] = processed.floors.map { floor in
      let corners = floor.polygonCorners.map { corner in
        floor.transform * SIMD4<Float>(corner.x, corner.y, corner.z, 1)
      }
      let y = corners.isEmpty ? Double(floor.transform.columns.3.y)
        : corners.reduce(0.0) { $0 + Double($1.y) } / Double(corners.count)
      var twiceArea = 0.0
      if corners.count >= 3 {
        for index in corners.indices {
          let a = corners[index], b = corners[(index + 1) % corners.count]
          twiceArea += Double(a.x) * Double(b.z) - Double(b.x) * Double(a.z)
        }
      }
      return ["y": finite(y), "area": finite(abs(twiceArea) / 2)]
    }
    let floorYs = floors.compactMap { $0["y"] }
    return locked {
      let duration = finite(max(0, (stoppedAt ?? CACurrentMediaTime()) - startedAt))
      let seconds = rows.keys.sorted().map { index -> [String: Any] in
        var value = rows[index]!
        value["durationSeconds"] = min(1, max(0, duration - Double(index)))
        return value
      }
      return ["setup": setup.code, "durationSeconds": duration, "configurations": configurations,
              "rerun": rerun, "seconds": seconds, "pixelBuffer": pixelBuffer, "walls": walls, "floors": floors,
              "depth": depthJSON(floorYs: floorYs), "mesh": meshJSON(floorYs: floorYs),
              "outcome": ["started": started, "processingSucceeded": processingSucceeded,
                          "instructionTransitions": instructionTransitions,
                          "deviceTooHot": errors.contains { $0["roomPlanCode"] as? Int == 2 }, "errors": errors]]
    }
  }

  // Called inside locked { }.
  private func depthJSON(floorYs: [Double]) -> [String: Any] {
    let up = depthAccumulator.up.pruned(minWeight: 200), down = depthAccumulator.down.pruned(minWeight: 200)
    func stats(_ values: [Double]) -> [String: Double] {
      let s = levelDurationStats(values)
      return ["p50": finite(s.p50), "p95": finite(s.p95), "max": finite(s.max)]
    }
    func counts(_ bins: [LevelBin]) -> [[String: Double]] { bins.map { ["y": finite($0.y), "count": $0.weight] } }
    func levels(_ bins: [LevelBin]) -> [[String: Double]] { bins.map { ["cm": finite($0.y), "count": $0.weight] } }
    return ["available": depthAccumulator.framesUsed > 0, "framesUsed": depthAccumulator.framesUsed,
            "pointsUsed": depthAccumulator.pointsUsed, "skippedFormat": depthSkippedFormat, "normalAngleP50Deg": finite(depthAccumulator.normalAngleP50Deg),
            "copyMs": stats(depthCopyMs), "processMs": stats(depthProcessMs),
            "upHeights": counts(up), "downHeights": counts(down),
            "floorDeltaCm": levelFloorDeltaCm(bins: up, floorYs: floorYs),
            "upLevelsCm": levels(levelUpLevelsCm(bins: up, floorYs: floorYs)),
            "downLevelsCm": levels(levelDownLevelsCm(bins: down))]
  }

  // Called inside locked { }. Zeros (never omitted) when no snapshot ran or no mesh anchor existed.
  private func meshJSON(floorYs: [Double]) -> [String: Any] {
    var value = meshBase ?? [
      "available": false, "timedOut": false, "anchors": 0, "faces": 0, "vertices": 0, "bytes": 0, "copyMs": 0.0, "processMs": 0.0,
      "footprintBeforeMb": 0.0, "footprintPeakMb": 0.0, "footprintAfterMb": 0.0,
      "classificationAvailable": false, "classes": [Int](repeating: 0, count: 8),
      "upFaces": 0, "downFaces": 0, "verticalFaces": 0,
    ]
    value["upHeights"] = meshUp.map { ["y": finite($0.y), "areaM2": finite($0.weight)] }
    value["downHeights"] = meshDown.map { ["y": finite($0.y), "areaM2": finite($0.weight)] }
    value["floorDeltaCm"] = levelFloorDeltaCm(bins: meshUp, floorYs: floorYs)
    value["upLevelsCm"] = levelUpLevelsCm(bins: meshUp, floorYs: floorYs).map { ["cm": finite($0.y), "areaM2": finite($0.weight)] }
    return value
  }

  private func finite(_ value: Double) -> Double { value.isFinite ? value : 0 }
  private func median(_ values: [Double]) -> Double {
    guard !values.isEmpty else { return 0 }
    let mid = values.count / 2
    return values.count.isMultiple(of: 2) ? values[mid - 1] / 2 + values[mid] / 2 : values[mid]
  }
}

#endif
