#if DEBUG
import ARKit
import CoreVideo
import QuartzCore
import RoomPlan

enum RoomProbeSetup: String {
  case off, `default`, customSession, customSessionRerun
  var code: Int {
    switch self { case .off: return 0; case .default: return 1; case .customSession: return 2; case .customSessionRerun: return 3 }
  }
}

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
  private var rerun: [String: Any] = ["status": 0, "sceneDepthSupported": false, "smoothedSceneDepthSupported": false]
  private var errors: [[String: Any]] = []
  private var started = false
  private var processingSucceeded = false
  private var instructionTransitions = 0
  private var previousFrameTimestamp: Double?
  @MainActor private var timer: Timer?

  init(setup: RoomProbeSetup) { self.setup = setup }

  @MainActor func start(tap: RoomFrameTap) {
    locked { startedAt = CACurrentMediaTime() }
    recordSecond(rate: tap.effectiveRate, thermal: RoomFrameTap.thermal.rawValue)
    let timer = Timer(timeInterval: 1, repeats: true) { [weak self, weak tap] _ in
      MainActor.assumeIsolated {
        guard let tap else { return }
        self?.recordSecond(rate: tap.effectiveRate, thermal: RoomFrameTap.thermal.rawValue)
      }
    }
    RunLoop.main.add(timer, forMode: .common)
    self.timer = timer
  }

  @MainActor func stop(tap: RoomFrameTap) {
    timer?.invalidate(); timer = nil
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
    guard setup == .customSessionRerun else { return }
    guard let copy = session.configuration?.copy() else {
      locked { rerun["status"] = 2 }; NSLog("Room probe rerun skipped: 2"); return
    }
    guard let configuration = copy as? ARWorldTrackingConfiguration else {
      locked { rerun["status"] = 3 }; NSLog("Room probe rerun skipped: 3"); return
    }
    let depth = type(of: configuration).supportsFrameSemantics(.sceneDepth)
    let smoothed = type(of: configuration).supportsFrameSemantics(.smoothedSceneDepth)
    if depth { configuration.frameSemantics.insert(.sceneDepth) }
    if smoothed { configuration.frameSemantics.insert(.smoothedSceneDepth) }
    session.run(configuration, options: [])
    locked { rerun = ["status": 1, "sceneDepthSupported": depth, "smoothedSceneDepthSupported": smoothed] }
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
    room.walls.map { wall in
      let t = wall.transform
      return RoomWallSnapshot(identifier: wall.identifier.uuidString,
        x: Double(t.columns.3.x), y: Double(t.columns.3.y), z: Double(t.columns.3.z),
        yaw: atan2(-Double(t.columns.0.z), Double(t.columns.0.x)),
        width: Double(wall.dimensions.x), height: Double(wall.dimensions.y), depth: Double(wall.dimensions.z))
    }.filter { $0.isFinite }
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
    return locked {
      let duration = finite(max(0, (stoppedAt ?? CACurrentMediaTime()) - startedAt))
      let seconds = rows.keys.sorted().map { index -> [String: Any] in
        var value = rows[index]!
        value["durationSeconds"] = min(1, max(0, duration - Double(index)))
        return value
      }
      return ["setup": setup.code, "durationSeconds": duration, "configurations": configurations,
              "rerun": rerun, "seconds": seconds, "pixelBuffer": pixelBuffer, "walls": walls,
              "outcome": ["started": started, "processingSucceeded": processingSucceeded,
                          "instructionTransitions": instructionTransitions,
                          "deviceTooHot": errors.contains { $0["roomPlanCode"] as? Int == 2 }, "errors": errors]]
    }
  }

  private func finite(_ value: Double) -> Double { value.isFinite ? value : 0 }
  private func median(_ values: [Double]) -> Double {
    guard !values.isEmpty else { return 0 }
    let mid = values.count / 2
    return values.count.isMultiple(of: 2) ? values[mid - 1] / 2 + values[mid] / 2 : values[mid]
  }
}

/// RoomPlan updates arrive off-main. Only the latest COW room is retained under
/// the lock; no main hop is needed. Done atomically closes the mailbox and extracts walls once.
final class RoomProbeLatestRoom: @unchecked Sendable {
  private let lock = NSLock()
  private var latest: CapturedRoom?
  private var closed = false
  func offer(_ room: CapturedRoom) {
    lock.lock(); defer { lock.unlock() }
    guard !closed else { return }
    latest = room
  }
  func close() -> CapturedRoom? {
    lock.lock(); defer { lock.unlock() }
    closed = true
    defer { latest = nil }
    return latest
  }
}
#endif
