#if DEBUG
import ARKit
import CoreVideo
import QuartzCore
import RoomPlan

enum RoomProbeSetup: String {
  case off, `default`, customSession, customSessionRerun, customSessionMesh
  /// LV-1: the 5 cm height grid and wall registration on RoomPlan's default session; the number is the sampling stride.
  case level2, level3, level4
  var code: Int {
    switch self {
    case .off: return 0; case .default: return 1; case .customSession: return 2
    case .customSessionRerun: return 3; case .customSessionMesh: return 4
    case .level2: return 5; case .level3: return 6; case .level4: return 7
    }
  }
  var isLevel: Bool { levelStride != nil }
  /// Depth lattice stride of the level grid (the normal baseline stays 4 px); nil for the other setups.
  var levelStride: Int? {
    switch self {
    case .level2: return 2; case .level3: return 3; case .level4: return 4
    default: return nil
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
  // LV-1b. The grid, the pose memory and the level timings are confined to the tap's serial queue and are touched
  // OUTSIDE `locked {}` (the lock is also taken on main by recordTick/recordSample; the grid work takes ~10 ms).
  // They are read at Done only through `buildLevel`, which runs on that same queue after `whenIdle`.
  private var levelGrid: LevelGrid?
  private var levelTick = 0
  private var levelPreviousPose: simd_float4x4?
  private var levelPreviousTimestamp: Double?
  /// Frame timestamp of the first frame that reached the grid: the zero of the wall store's time buckets.
  private var levelFirstTimestamp: Double?
  private var levelProcessMs: [Double] = []
  private var levelFrameMs: [Double] = []
  private var levelPoints: [Double] = []
  private var levelFramesSkippedAfterInterrupt = 0
  private var levelFootprintPeakMb = 0.0
  // Shared with main: guarded by `lock`.
  private var levelTracker = LevelInterruptionTracker()
  private var levelFootprintStartMb = 0.0
  private var levelResult: [String: Any]?
  /// LV-2b: the `architecture` block built beside `levelResult` (guarded by `lock`); nil when the extractor did not run, overran or failed.
  private var levelArchitectureBlock: [String: Any]?
  /// LV-2b: the finished `architecture` block for `RoomCaptureHost.completeScan`, which sets it as the TOP-LEVEL `result.architecture` (LV-2 4), not
  /// under `probe`. nil when the extractor did not run, overran its budget or failed.
  var architectureBlock: [String: Any]? { locked { levelArchitectureBlock } }
  @MainActor private weak var tap: RoomFrameTap?
  private var errors: [[String: Any]] = []
  private var started = false
  private var processingSucceeded = false
  private var instructionTransitions = 0
  private var previousFrameTimestamp: Double?
  @MainActor private var timer: Timer?

  init(setup: RoomProbeSetup) {
    self.setup = setup
    if setup.isLevel { levelGrid = LevelGrid() }
  }

  var levelEnabled: Bool { setup.isLevel }

  /// Idempotent: a second call neither adds a timer nor resets the re-run state. The session is held weakly.
  @MainActor func start(tap: RoomFrameTap, session: ARSession, scanning: @escaping () -> Bool) {
    guard timer == nil else { return }
    self.tap = tap
    locked { startedAt = CACurrentMediaTime() }
    if setup.isLevel { let footprint = Self.megabytes(capturePhysFootprint()); locked { levelFootprintStartMb = footprint } }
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
      if setup.isLevel {
        var isNormal = false
        if case .normal = sample.trackingState { isNormal = true }
        levelTracker.observe(trackingNormal: isNormal, timestamp: sample.timestamp, second: index)
      }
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
    processDepth(sample: frame)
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

  /// Runs on the tap's serial queue; the stash is taken (and so dropped) here. Level setups also fold the frame into
  /// the level grid, after (and outside) the lock.
  private func processDepth(sample: FrameSample) {
    if setup.isLevel { levelTick += 1 }
    let taken = locked { () -> (DepthFrameCopy, Bool)? in
      guard let value = depthStash else { return nil }
      depthStash = nil
      return (value, levelTracker.interrupted)
    }
    guard let (stash, interrupted) = taken else { return }
    let start = CACurrentMediaTime()
    var local = DepthAccumulator()
    local.accumulate(stash)
    let milliseconds = finite((CACurrentMediaTime() - start) * 1000)
    locked {
      depthAccumulator.merge(local)
      if depthProcessMs.count < 4000 { depthProcessMs.append(milliseconds) }
    }
    if setup.isLevel, let stride = setup.levelStride {
      feedLevel(stash, sample: sample, stride: stride, interrupted: interrupted, legacyMs: milliseconds)
    }
  }

  /// Tap queue only. Angular speed comes from the camera poses of consecutive accepted frames; after an
  /// interruption (tracking loss over 2 s or a RoomPlan restart) frames are no longer folded in.
  private func feedLevel(_ frame: DepthFrameCopy, sample: FrameSample, stride: Int, interrupted: Bool, legacyMs: Double) {
    var speed = Double.nan
    if let pose = levelPreviousPose, let timestamp = levelPreviousTimestamp {
      speed = levelAngularSpeedDegPerSec(from: pose, to: frame.transform, dt: sample.timestamp - timestamp) ?? .nan
    }
    levelPreviousPose = frame.transform; levelPreviousTimestamp = sample.timestamp
    guard !interrupted else { levelFramesSkippedAfterInterrupt += 1; return }
    // Time buckets run on the frame clock only: zero at the first frame that reaches the grid.
    if levelFirstTimestamp == nil { levelFirstTimestamp = sample.timestamp }
    let start = CACurrentMediaTime()
    let used = levelGrid?.accumulate(frame, stride: stride, tick: levelTick, seconds: max(0, sample.timestamp - (levelFirstTimestamp ?? sample.timestamp)),
                                     angularSpeed: speed) ?? 0
    let milliseconds = finite((CACurrentMediaTime() - start) * 1000)
    if levelProcessMs.count < 4000 { levelProcessMs.append(milliseconds); levelFrameMs.append(finite(milliseconds + legacyMs)); levelPoints.append(Double(used)) }
    levelFootprintPeakMb = max(levelFootprintPeakMb, Self.megabytes(capturePhysFootprint()))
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

  /// A second RoomPlan start (the session was restarted): the level result is flagged and frames stop being folded in.
  @MainActor func recordRestart() {
    guard setup.isLevel else { return }
    locked { levelTracker.restart(second: second()) }
  }

  // MARK: LV-1b level grid and registration (docs/tasks/mobile/LV-1-calibration-capture.md §3.3-3.5)

  /// RoomPlan's surfaces as plain values for `levelWalls` (doors, windows and openings travel as openings).
  @MainActor static func levelSurfaces(_ room: CapturedRoom) -> (walls: [LevelSurfaceInput], openings: [LevelSurfaceInput]) {
    func input(_ surface: CapturedRoom.Surface) -> LevelSurfaceInput {
      LevelSurfaceInput(identifier: surface.identifier.uuidString, parentIdentifier: surface.parentIdentifier?.uuidString,
                        transform: surface.transform, dimensions: surface.dimensions, curved: surface.curve != nil)
    }
    return (room.walls.map(input), (room.doors + room.windows + room.openings).map(input))
  }

  /// The pure, Sendable input of the build: wall values, the app's live -> processed fit and the processed floor.
  @MainActor static func levelBuildInput(live liveRoom: CapturedRoom?, liveWalls: [RoomWallSnapshot], processed: CapturedRoom) -> LevelBuildInput {
    var input = LevelBuildInput()
    if let liveRoom {
      let surfaces = levelSurfaces(liveRoom)
      let converted = levelWalls(walls: surfaces.walls, openings: surfaces.openings)
      input.liveWalls = converted.walls
    }
    let surfaces = levelSurfaces(processed)
    let converted = levelWalls(walls: surfaces.walls, openings: surfaces.openings)
    input.processedWalls = converted.walls
    // The existing live -> processed fit (same convention as reseatMarks): p' = R p + t, translationY as dy.
    let matches = matchRoomWalls(live: liveWalls, processed: walls(processed))
    let fit = fitRoomWalls(matches)
    if let fit {
      input.liveToProcessed = LevelRigid2D(yaw: fit.yaw, pivot: SIMD2(0, 0), translation: SIMD2(fit.translationX, fit.translationZ))
      input.liveToProcessedDy = fit.translationY
    }
    input.liveToProcessedInfo = ["available": fit != nil, "matchedWalls": matches.count,
      "byIdentifier": matches.filter { $0.byIdentifier }.count,
      "yawDeg": (fit?.yaw ?? 0) * 180 / .pi,
      "translationCm": [(fit?.translationX ?? 0) * 100, (fit?.translationY ?? 0) * 100, (fit?.translationZ ?? 0) * 100],
      "rmsCm": (fit?.rms ?? 0) * 100]
    let room = Self.levelPlacementRoom(processed)
    let edges = room.edges
    input.floorY = Double(room.floor)
    // Only the floor polygon has a meaningful area; the wall-edge fallback does not (coverage fraction is then omitted).
    let fromFloor = room.polygonSource == "floor"
    input.floorPolygonSource = fromFloor ? 1 : 2
    input.floorAreaM2 = fromFloor ? Double(placementPolygonArea(edges.map { $0.0 })) : 0
    input.insideProcessed = { x, z in placementPolygonContains(simd_float2(Float(x), Float(z)), edges: edges) }
    // LV-2b: the extractor needs the polygon itself (only the real floor polygon) and the objects' footprints.
    if fromFloor { input.floorPolygon = edges.map { SIMD2(Double($0.0.x), Double($0.0.y)) } }
    input.floorObjects = levelFloorObjects(processed)
    return input
  }

  /// The processed room as `PlacementRoom`, with the floor of the largest polygon AREA when RoomPlan returns several (LV-2 4; `PlacementRoom(_:)` picks by
  /// the bounding-box product of the dimensions, which a long thin or rotated floor wins). Only this probe uses it: placement elsewhere is unchanged.
  @MainActor static func levelPlacementRoom(_ room: CapturedRoom) -> PlacementRoom {
    var polygons: [[simd_float3]] = []
    if #available(iOS 17.0, *) {
      polygons = room.floors.map { surface in
        surface.polygonCorners.map { let p = surface.transform * simd_float4($0, 1); return simd_float3(p.x, p.y, p.z) }
      }
    }
    let pick = levelFloorLargestPolygon(polygons.map { $0.map { LevelFloorPoint(Double($0.x), Double($0.z)) } })
    return PlacementRoom(walls: placementWalls(room), floorCorners: pick.map { polygons[$0] } ?? [], floors: polygons.count)
  }

  /// RoomPlan objects as footprints in the processed frame (LV-2b; the same rule as replay.scan_objects: the footprint comes from the transform's
  /// X and Z columns and the dimensions, counter-clockwise; elements with a non-finite pose or a dimension of 1 mm or less are skipped).
  @MainActor static func levelFloorObjects(_ room: CapturedRoom) -> [LevelFloorObject] {
    var out: [LevelFloorObject] = []
    for o in room.objects {
      let t = o.transform, d = o.dimensions
      let ex0 = Double(t.columns.0.x), ez0 = Double(t.columns.0.z), ex2 = Double(t.columns.2.x), ez2 = Double(t.columns.2.z)
      let cx = Double(t.columns.3.x), cz = Double(t.columns.3.z)
      guard [ex0, ez0, ex2, ez2, cx, cz, Double(d.x), Double(d.y), Double(d.z)].allSatisfy({ $0.isFinite }), min(d.x, d.y, d.z) > 1e-3 else { continue }
      let lx = hypot(ex0, ez0), lz = hypot(ex2, ez2)
      guard lx > 1e-6, lz > 1e-6 else { continue }
      let hx = Double(d.x) / 2, hz = Double(d.z) / 2
      var rect: [LevelFloorPoint] = [(1.0, 1.0), (-1.0, 1.0), (-1.0, -1.0), (1.0, -1.0)].map { sx, sz in
        LevelFloorPoint(cx + sx * hx * ex0 / lx + sz * hz * ex2 / lz, cz + sx * hx * ez0 / lx + sz * hz * ez2 / lz)
      }
      var twiceArea = 0.0
      for i in rect.indices { let a = rect[i], b = rect[(i + 1) % rect.count]; twiceArea += a.x * b.z - b.x * a.z }
      if twiceArea < 0 { rect.reverse() }
      out.append(LevelFloorObject(category: RoomCaptureSerializer.category(o.category), centre: LevelFloorPoint(cx, cz), height: Double(d.y), rect: rect, top: Double(t.columns.3.y) + Double(d.y) / 2))
    }
    return out
  }

  /// Done, after the tap is idle: converts the walls on main, then builds the level output (registration, histograms,
  /// coverage, serialized grid) on the tap's serial queue, off main, and calls `completion` on main. The output is kept
  /// for `result(live:processed:)`. Never throws: a setup without a grid, or a missing tap, still completes.
  @MainActor func buildLevel(live liveRoom: CapturedRoom?, liveWalls: [RoomWallSnapshot], processed: CapturedRoom,
                             completion: @escaping @MainActor () -> Void) {
    guard setup.isLevel else { completion(); return }
    let input = Self.levelBuildInput(live: liveRoom, liveWalls: liveWalls, processed: processed)
    let work: @Sendable () -> Void = { [self] in
      let built = autoreleasepool { assembleLevel(input) }
      locked { levelResult = built }
      DispatchQueue.main.async { MainActor.assumeIsolated { completion() } }
    }
    if let tap { tap.probeAsync(work) } else { DispatchQueue.global(qos: .userInitiated).async(execute: work) }
  }

  /// Tap queue (or, without a tap, a queue that nothing else uses any more).
  private func assembleLevel(_ input: LevelBuildInput) -> [String: Any] {
    let begin = CACurrentMediaTime()
    func stats(_ values: [Double]) -> [String: Double] {
      let s = levelDurationStats(values)
      return ["p50": finite(s.p50), "p95": finite(s.p95), "max": finite(s.max)]
    }
    var level: [String: Any] = [:]
    var assembled: LevelAssembled?
    if let grid = levelGrid {
      let full = levelAssembleFull(grid: grid, input: input)
      assembled = full
      level = full.level
    } else { level["gridDropped"] = true }
    let (interrupted, atSecond, reasonCode, restarts, startMb, duration) = locked {
      (levelTracker.interrupted, levelTracker.atSecond, levelTracker.reasonCode, levelTracker.restarts, levelFootprintStartMb,
       finite(max(0, (stoppedAt ?? CACurrentMediaTime()) - startedAt)))
    }
    // LV-2b: the architecture block (floor extractor) from the same grid and fits; kept beside the level output, never inside it.
    var architecture: [String: Any]?
    if let grid = levelGrid, let assembled {
      let sampling = LevelFloorSampling(cell: levelGridCell, stride: Double(setup.levelStride ?? 0), frames: Double(grid.framesUsed), seconds: duration,
                                        reducedRateSeconds: 0, segments: restarts >= 0 && restarts <= 1000 ? Double(1 + restarts) : (interrupted ? 2 : 1),
                                        cellCapHit: grid.cellCapHit > 0)
      let built = levelArchitecture(grid: grid, input: input, assembled: assembled, sampling: sampling)
      architecture = built.block
      level["architectureMs"] = finite(built.ms)
      level["architectureBudgetMs"] = levelFloorBudgetSeconds * 1000
    }
    locked { levelArchitectureBlock = architecture }
    let footprintAfter = Self.megabytes(capturePhysFootprint())   // after the extractor's copy of the cells, so the peak includes it
    level["version"] = 1
    level["available"] = levelGrid != nil
    level["cell"] = levelGridCell
    level["stride"] = setup.levelStride ?? 0
    level["normalBaselinePx"] = levelNormalBaselinePx
    level["interrupted"] = interrupted
    // Numbers and booleans only (JS whitelist): keys without a value are omitted, never null.
    // interruptedReason: 0 none, 1 tracking loss over 2 s, 2 RoomPlan restart.
    if let atSecond { level["interruptedAtSecond"] = atSecond }
    level["interruptedReason"] = reasonCode
    level["restarts"] = restarts
    level["framesSkippedAfterInterrupt"] = levelFramesSkippedAfterInterrupt
    level["durationSeconds"] = duration
    level["framesProcessed"] = levelProcessMs.count
    level["processMs"] = stats(levelProcessMs)
    level["frameTotalMs"] = stats(levelFrameMs)
    level["pointsPerFrame"] = stats(levelPoints)
    level["footprintStartMb"] = startMb
    level["footprintPeakMb"] = max(levelFootprintPeakMb, footprintAfter)
    level["footprintAfterMb"] = footprintAfter
    level["buildMs"] = finite((CACurrentMediaTime() - begin) * 1000)
    // Validated once here, off main (the grid is integers; the summary was sanitised). If the grid is the problem the
    // summary survives without it; the main thread then never walks the grid for validity.
    if !JSONSerialization.isValidJSONObject(level) {
      level.removeValue(forKey: "grid"); level["gridDropped"] = true
      if !JSONSerialization.isValidJSONObject(level) { return ["version": 1, "available": false, "invalid": true] }
    }
    return level
  }

  /// Teardown: the grid (tens of MB at the cap) and the kept output are released behind the last consumer.
  @MainActor func releaseLevel() {
    guard setup.isLevel else { return }
    let work: @Sendable () -> Void = { [self] in
      levelGrid = nil; levelPreviousPose = nil
      locked { levelResult = nil; levelArchitectureBlock = nil }
    }
    if let tap { tap.probeAsync(work) } else { work() }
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
      var value: [String: Any] = ["setup": setup.code, "durationSeconds": duration, "configurations": configurations,
              "rerun": rerun, "seconds": seconds, "pixelBuffer": pixelBuffer, "walls": walls, "floors": floors,
              "depth": depthJSON(floorYs: floorYs), "mesh": meshJSON(floorYs: floorYs),
              "outcome": ["started": started, "processingSucceeded": processingSucceeded,
                          "instructionTransitions": instructionTransitions,
                          "deviceTooHot": errors.contains { $0["roomPlanCode"] as? Int == 2 }, "errors": errors]]
      // The level output was built off main by buildLevel; without it (no Done build) the key says so.
      if setup.isLevel { value["level"] = levelResult ?? ["version": 1, "available": false] }
      return value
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
