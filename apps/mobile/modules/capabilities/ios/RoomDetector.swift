import ARKit
import CoreImage
import CoreML
import CoreVideo
import QuartzCore
import RoomPlan
import UIKit

extension DetectorOrientation {
  init(_ value: UIInterfaceOrientation) {
    switch value {
    case .portraitUpsideDown: self = .upsideDown
    case .landscapeRight: self = .landscapeRight
    case .landscapeLeft: self = .landscapeLeft
    default: self = .portrait
    }
  }
}
/// Numbers only. `eligible` clusters live on the main queue only until they become detected marks.
struct DetectorSnapshot {
  let json: [String: Any]?
  let eligible: [DetectorCluster]
  /// M9-1f: the "Masa/raf üstü" rows (class, key, count, item ids and sizes; no position), already JSON-sanitised. Never marks.
  var surface: [[String: Any]] = []
  /// M9-1f: absorbed lane cluster id -> surviving lead id, so the recorder can hand the absorbed cluster's thumbnails to the lead.
  var surfaceMerged: [String: String] = [:]
}
/// Live doors, windows and openings for the glass rule; read only, RoomDocument openings are untouched.
func placementOpenings(_ room: CapturedRoom) -> [RoomOpeningSnapshot] {
  (room.doors + room.windows + room.openings).map { surface in
    let t = surface.transform
    return RoomOpeningSnapshot(identifier: surface.identifier.uuidString, parent: surface.parentIdentifier?.uuidString,
      x: Double(t.columns.3.x), y: Double(t.columns.3.y), z: Double(t.columns.3.z), yaw: atan2(-Double(t.columns.0.z), Double(t.columns.0.x)),
      width: Double(surface.dimensions.x), height: Double(surface.dimensions.y))
  }.filter { $0.isFinite }
}
struct DetectorOverlayResult {
  let timestamp: Double
  let sensor: CGSize
  let boxes: [(CGRect, String)]
  let frames: Int
  let p95: Double?
  let count: Int
  let status: String?
}
/// The lock protects admission/orientation/cancellation only. Model, clusters and statistics
/// belong exclusively to queue. The tap owns renderer; no camera sample escapes its call.
final class RoomDetector: RoomFrameConsumer, @unchecked Sendable {
  private let queue = DispatchQueue(label: "com.keyif.room-detector", qos: .utility)
  private let lock = NSLock()
  private var busy = false
  private var stopped = false
  private var ready = false
  /// Set when the model is missing or refused: frames are no longer admitted or counted.
  private var refused = false
  private var leased: String?
  private var orientation: DetectorOrientation = .portrait
  private let renderer = DetectorRenderer()
  private let decoder = DetectorArrayDecoder()
  private var placementDebug = DetectorPlacementDebug()
  private let mode: RoomDetectorMode
  private let classes: [String: RoomDetectorClass]
  private let classesValid: Bool
  private let keyLimits: [String: Int]
  /// M9-1d C4: the false-mark rules are computed and logged always (`clusters[].c4`, `stats.c4`); they change marks only when this is true
  /// (default false until the 2-home acceptance of `M9-1d-C4-false-marks-spec.md`). Not wired to JS: enabling needs a reviewed change.
  /// Enabling would change exactly: (1) the C4 rejects become the mark reason (`glassFront` when M1 fails, `screen`, M5 `duplicate`, M6
  /// `reflection`, `tooLow`, `glassConflict`); (2) a cluster with a non-informational C4 tier reason gets tier `low`; (3) the key limits mirror 2,
  /// chandelier 3, air conditioner 2 apply to visible marks (tier-low ones keep the scan's own limit); (4) L2 gates the merge of same-key ceiling
  /// lights (undecidable blocks it). It does NOT apply relabel (spot / plafonyer / chandelier by ceiling gap) or L4 spot repetition, and the
  /// informational reasons `flushReading`, `loneSpot` and `unlocated` never demote: those stay logged until a later step.
  private let c4Enabled: Bool
  /// M9-7b P1: the depth-measured 3D proxy box in SHADOW mode. Off by default (`RoomProxy.shadowEnabled`), not wired to JS: switched on only by a reviewed change, for the
  /// scan-day build. On, it logs `clusters[].proxy`, `stats.proxy` and `settings.proxy` and changes no mark, box, crop or placement; off, the raw-scan block is exactly the old one.
  private let proxyShadow: Bool
  private let room: LiveRoomMailbox
  private var model: MLModel?
  private var labels: [String] = []
  private var modelInfo: [String: Any] = [:]
  private var status: String?
  private var loadMs: Double = 0
  private var seen = 0, inferred = 0, skippedBusy = 0, unplacedTracking = 0
  private var preprocessing: [Double] = [], inference: [Double] = [], post: [Double] = []
  private var frameLog = DetectorRowLog(capacity: 1500)
  private var detectionLog = DetectorRowLog(capacity: 3000)
  /// M9-1d A4: RoomPlan-class detections (they no longer reach `detections`), one pose per inferred frame, the camera model,
  /// 30 s snapshots of the live RoomPlan objects and the vote board. Queue-owned, numbers only.
  private var voteLog = DetectorRowLog(capacity: 2000)
  private var poseLog = DetectorRowLog(capacity: 1500)
  private var cameraJSON: [String: Any]?
  private var liveObjectSnapshots: [[String: Any]] = []
  private var lastLiveObjectSnapshot: Double?
  private var votes = RoomObjectVoteBoard()
  private var voteCost: [Double] = []
  /// M9-1d B-shadow: depth observations, tracks and verdicts beside the old path. Logged only, except the B2 surface lane (M9-1f §3), which
  /// reads depth for counting and crop boxes, never for marks or placement.
  private var depthLog = DetectorRowLog(capacity: 800)
  private var depthShadow = RoomDepthShadow()
  private var depthCost: [Double] = [], depthCopy: [Double] = []
  private var depthCopyFailed = 0
  /// M9-7b P1 (shadow, queue-owned): the per-cluster voxel stores and the per-frame cost of the proxy pass. Reset in `stop()`; never serialised except as box numbers.
  private var proxyStores = RoomProxyStores()
  private var proxyCost: [Double] = []
  /// M9-1f B2 surface lane: its own accumulator (not `clusters`), its cost samples and the box mailbox the crop recorder peeks.
  private var surfaceLane = DetectorSurfaceLane()
  private var surfaceCost: [Double] = []
  let surfaceBoxMailbox = DetectorSurfaceBoxMailbox()
  private var suppressedRoomPlan = 0
  private var depthFrames = 0, depthSceneFrames = 0, depthSmoothedFrames = 0
  private var clusters: [DetectorCluster] = []
  private var thermalSeconds: [String: Double] = [:]
  private var thermalSince: Double?
  private var thermalState = "nominal"
  private var thermalObserver: NSObjectProtocol?
  #if DEBUG
  // P3-1b multi-room probe (DEBUG only, like the probe itself).
  private var roomMarks = ProbeDetectorRoomMarks()
  #endif
  var deliver: (@Sendable (DetectorOverlayResult) -> Void)?
  /// Read-only latest cluster boxes (M9-1c2); the crop recorder is the second consumer after the marking.
  let clusterMailbox = DetectorClusterMailbox()
  /// M9-6: the live mark plan's boxes for the display (a generation per plan) and the host's manual marks for its `manualProximity` rule. Created here like
  /// `clusterMailbox` and never reassigned; the plan runs only after the host opted in with `setLiveBoxesWanted(true)` before `start()`.
  let liveBoxMailbox = DetectorLiveBoxMailbox()
  let manualMailbox = DetectorManualMailbox()
  private var liveBoxesWanted = false
  /// Queue-owned live plan state: when the last plan ran (frame time), its wall time and the numbers logged under `stats.liveBoxes`.
  private var lastLivePlanAt: Double?
  private var lastPlanMs: Double = 0
  private var liveStats = RoomLivePlanStats()
  private var ceilingHeight: Float = 2.6

  private let modelVersion: String?
  /// `modelVersion` pins the downloaded model JS considers current; nil accepts the newest cached one.
  init(mode: RoomDetectorMode, classes: [RoomDetectorClass]?, room: LiveRoomMailbox, modelVersion: String? = nil, keyLimits: [String: Int] = [:], c4Enabled: Bool = false,
       proxyShadow: Bool = RoomProxy.shadowEnabled) {
    self.mode = mode; self.room = room; self.modelVersion = modelVersion; self.keyLimits = keyLimits; self.c4Enabled = c4Enabled; self.proxyShadow = proxyShadow
    classesValid = classes != nil
    modelInfo = ["classCount": NSNull(), "computeUnits": mode == .gpu ? "cpuAndGPU" : "all"]
    self.classes = Dictionary((classes ?? []).map { ($0.cls, $0) }, uniquingKeysWith: { first, _ in first })
  }
  func setOrientation(_ value: UIInterfaceOrientation) {
    lock.lock(); orientation = DetectorOrientation(value); lock.unlock()
  }
  /// M9-6: the host asks for live boxes (call before `start()`). A detector nobody watches never runs the live plan and adds nothing to the raw scan.
  func setLiveBoxesWanted(_ wanted: Bool) {
    lock.lock(); liveBoxesWanted = wanted; lock.unlock()
  }
  /// M9-1d B0: whether the tap should copy depth for the next sample: only while the detector is loaded, not refused, not stopped and not
  /// still busy with the previous frame (such a frame would be dropped anyway). Read on the main thread at the tick.
  var wantsDepth: Bool { lock.lock(); defer { lock.unlock() }; return ready && !stopped && !refused && !busy }
  /// Read on the tap queue by the crop recorder; the host sets it on layout like the detector's own input.
  var currentOrientation: DetectorOrientation { lock.lock(); defer { lock.unlock() }; return orientation }
  private var active: Bool { lock.lock(); defer { lock.unlock() }; return !stopped }
  private func thermal(_ state: ProcessInfo.ThermalState, at now: Double) {
    if let since = thermalSince { thermalSeconds[thermalState, default: 0] += max(0, now - since) }
    thermalSince = now
    switch state {
    case .nominal: thermalState = "nominal"
    case .fair: thermalState = "fair"
    case .serious: thermalState = "serious"
    case .critical: thermalState = "critical"
    @unknown default: thermalState = "critical"
    }
  }
  func start() {
    recordThermal()
    thermalObserver = NotificationCenter.default.addObserver(forName: ProcessInfo.thermalStateDidChangeNotification, object: nil, queue: nil) { [weak self] _ in self?.recordThermal() }
    queue.async { [self] in
      guard active else { return }
      if !classesValid { refuse("CLASSES_INVALID") }
      let start = CACurrentMediaTime()
      defer { loadMs = (CACurrentMediaTime() - start) * 1000 }
      // Source order: a DEBUG bundled model (KEYIF_DETECTOR=1, refused in Release by the guard), else the
      // downloaded model with the class order pinned by the endpoint.
      #if DEBUG
      let bundled = Bundle.main.url(forResource: "RenodaDetector", withExtension: "mlmodelc")
      #else
      let bundled: URL? = nil
      #endif
      // Leased until stop(): a model published meanwhile never removes the folder this scan loads.
      let cached = bundled == nil ? DetectorModelLease.acquire(in: try? DetectorModelStore.defaultRoot(create: false), version: modelVersion) : nil
      leased = cached?.sha256
      guard let url = bundled ?? cached?.url else { refuse("MODEL_MISSING"); return }
      do {
        // M9-1g: a downloaded model's own units (registry, pinned in its cache entry) win over the DEBUG switch. The DEBUG bundled model
        // (KEYIF_DETECTOR=1; `cached` is nil then) has no registry row, so its units come from the mode alone, exactly as before.
        let effective = detectorEffectiveComputeUnits(model: cached?.computeUnits, mode: mode)
        let config = MLModelConfiguration(); config.computeUnits = effective.units
        let loaded = try MLModel(contentsOf: url, configuration: config)
        let description = loaded.modelDescription
        let meta = description.metadata[.creatorDefinedKey] as? [String: String] ?? [:]
        guard let names = detectorModelLabels(description) else { refuse("MODEL_CONTRACT"); return }
        if let cached, !detectorClassOrderMatches(description, pin: cached.classOrderSha256) { refuse("MODEL_CONTRACT"); return }
        guard active else { return }
        model = loaded; labels = names
        modelInfo = ["run_id": meta["run_id"] ?? "", "epoch": meta["epoch"] ?? "", "class_order_sha256": meta["class_order_sha256"] ?? "", "classCount": names.count, "computeUnits": effective.name, "computeUnitsSource": effective.source,
          "source": cached == nil ? "bundled" : "downloaded", "version": cached?.version ?? ""]
        lock.lock(); ready = !stopped; lock.unlock()
      } catch { refuse("LOAD_FAILED") } // Memory pressure or a folder cleared meanwhile; only a mismatch is MODEL_CONTRACT.
    }
  }
  private func recordThermal() {
    let state = ProcessInfo.processInfo.thermalState, now = CACurrentMediaTime()
    queue.async { [self] in if active { thermal(state, at: now) } }
  }
  private func refuse(_ code: String) {
    status = code
    if code != "CLASSES_INVALID" { lock.lock(); refused = true; lock.unlock() }
    if active { deliver?(DetectorOverlayResult(timestamp: CACurrentMediaTime(), sensor: .zero, boxes: [], frames: inferred, p95: nil, count: 0, status: code)) }
  }
  func roomFrameTap(didSample sample: FrameSample) {
    lock.lock()
    let allowed = !stopped && ready && !busy
    let wasBusy = busy
    let rotation = orientation
    if allowed { busy = true }
    let running = !stopped && !refused
    let wantLive = liveBoxesWanted && RoomLiveBoxes.detectorEnabled
    lock.unlock()
    guard running else { return }
    queue.async { [self] in seen += 1; if wasBusy { skippedBusy += 1 } }
    guard allowed else { return }
    let normal: Bool
    if case .normal = sample.trackingState { normal = true } else { normal = false }
    let t = sample.timestamp, intrinsics = sample.intrinsics, camera = sample.cameraTransform, resolution = sample.imageResolution
    let hasDepth = sample.hasSceneDepth, hasSmoothed = sample.hasSmoothedSceneDepth
    let depthRaw = sample.depthRaw, depthSmoothed = sample.depthSmoothed, depthCopyMs = sample.depthCopyMs
    let trackingCode: Int
    switch sample.trackingState { case .normal: trackingCode = 0; case .limited: trackingCode = 1; case .notAvailable: trackingCode = 2 }
    let geometry = DetectorGeometry(width: CVPixelBufferGetWidth(sample.capturedImage), height: CVPixelBufferGetHeight(sample.capturedImage), orientation: rotation)
    let start = CACurrentMediaTime()
    // Synchronous copy/transform to OUR buffer, while tap owns the camera reference.
    let input = renderer.render(sample.capturedImage, geometry: geometry)
    let preprocessMs = (CACurrentMediaTime() - start) * 1000
    // Only geometry, numbers, a COW room and our derived model input survive. Never sample/capturedImage.
    let liveRoom = normal ? room.peek() : nil
    let snapshot = liveRoom.map(PlacementRoom.init)
    queue.async { [self, input] in
      defer { lock.lock(); busy = false; lock.unlock() }
      guard active, let model, let input else { return }
      let inferenceStart = CACurrentMediaTime()
      do {
        let provider = try MLDictionaryFeatureProvider(dictionary: ["image": MLFeatureValue(pixelBuffer: input)])
        let output = try model.prediction(from: provider)
        let ms = (CACurrentMediaTime() - inferenceStart) * 1000
        let postStart = CACurrentMediaTime()
        guard active, let boxes = output.featureValue(for: "boxes")?.multiArrayValue,
          let scores = output.featureValue(for: "scores")?.multiArrayValue,
          boxes.shape.count == 3, scores.shape.count == 3,
          boxes.shape[0].intValue == 1, scores.shape[0].intValue == 1,
          boxes.shape[2].intValue == 4, scores.shape[2].intValue == labels.count,
          boxes.shape[1].intValue == scores.shape[1].intValue,
          [.float16, .float32].contains(boxes.dataType), [.float16, .float32].contains(scores.dataType) else { return }
        let decoded = detectorDecodeArrays(boxes: boxes, scores: scores, classes: labels.count, image: geometry.imageRect, decoder: decoder)
        if let snapshot { placementDebug.sample(snapshot, t: t) }
        inferred += 1
        if !normal { unplacedTracking += 1 }
        depthFrames += 1; if hasDepth { depthSceneFrames += 1 }; if hasSmoothed { depthSmoothedFrames += 1 }
        if cameraJSON == nil {
          cameraJSON = ["fx": intrinsics.columns.0.x, "fy": intrinsics.columns.1.y, "cx": intrinsics.columns.2.x, "cy": intrinsics.columns.2.y,
            "imageW": resolution.width, "imageH": resolution.height, "sensorW": geometry.sensor.width, "sensorH": geometry.sensor.height,
            "orientation": String(describing: rotation)]
        }
        let q = simd_quatf(camera).vector
        poseLog.append(frame: inferred, rows: [["t": t, "p": [camera.columns.3.x, camera.columns.3.y, camera.columns.3.z], "q": [q.x, q.y, q.z, q.w], "tr": trackingCode]])
        // Numeric durations only: keep whole-scan percentiles/max even after log row caps.
        preprocessing.append(preprocessMs); inference.append(ms)
        var frameDetections: [[String: Any]] = [], frameVoteRows: [[String: Any]] = []
        var overlay: [(CGRect, String)] = []
        var voteDetections: [RoomVoteDetection] = [], vetoRects: [CGRect] = []
        var depthCandidates: [RoomDepthCandidate] = [], depthVetoes: [RoomDepthVetoRect] = []
        var surfaceDetections: [DetectorSurfaceDetection] = []
        for (index, detection) in decoded.enumerated() {
          let cls = labels[detection.cls], entry = classes[labels[detection.cls]]
          let rect = geometry.sensorBox(detection.rect).intersection(CGRect(origin: .zero, size: geometry.sensor))
          guard !rect.isNull, rect.width > 0, rect.height > 0 else { continue }
          // The overlay matches the product: RoomPlan categories get no box of their own (A1).
          let roomPlanClass = !detectorFusesDetection(entry)
          if deliver != nil, detection.score >= 0.7, !roomPlanClass { overlay.append((rect, "\(entry?.name ?? cls) \(Int(min(1, max(0, detection.score)) * 100))%")) }
          let normalised = CGRect(x: rect.minX / geometry.sensor.width, y: rect.minY / geometry.sensor.height, width: rect.width / geometry.sensor.width, height: rect.height / geometry.sensor.height)
          var row: [String: Any] = ["t": t, "cls": cls, "score": detection.score,
            "box": [rect.minX / geometry.sensor.width, rect.minY / geometry.sensor.height, rect.maxX / geometry.sensor.width, rect.maxY / geometry.sensor.height].map { ($0 * 1000).rounded() / 1000 }]
          var altObservation: DetectorAltObservation?
          if let alt = detection.alt, labels.indices.contains(alt.cls) {
            row["alt"] = [labels[alt.cls], alt.score] as [Any]
            altObservation = DetectorAltObservation(cls: labels[alt.cls], key: classes[labels[alt.cls]]?.key ?? "", score: alt.score)
          }
          if roomPlanClass {
            // A1: no ray-cast, no cluster. The detection only feeds the vote board and the replay log.
            if normal, detection.score >= 0.5, entry?.key != nil, snapshot != nil { suppressedRoomPlan += 1 }
            if normal, detection.score >= RoomVote.minScore, let entry, let key = entry.key {
              voteDetections.append(RoomVoteDetection(cls: cls, key: key, categories: Set(entry.roomPlanCategories ?? []), score: detection.score, rect: normalised))
            }
            frameVoteRows.append(row)
            continue
          }
          if RoomVote.vetoClasses.contains(cls), detection.score >= RoomVote.vetoScore { vetoRects.append(normalised); depthVetoes.append(RoomDepthVetoRect(id: index, cls: cls, rect: normalised)) }
          var planePoint: SIMD3<Float>?
          var fusedIndex: Int?
          if normal, detection.score >= 0.5, let entry, entry.key != nil,
            entry.anchors.first != "SURFACE", let snapshot {
            let point = geometry.sensorAnchor(detection.rect, key: entry.key, anchor: entry.anchors.first)
            let u = Float(point.x / geometry.sensor.width * resolution.width)
            let v = Float(point.y / geometry.sensor.height * resolution.height)
            let ray = placementImageRay(u: u, v: v, intrinsics: intrinsics, cameraTransform: camera)
            let walls = snapshot.walls.compactMap { placementWallHit(ray, wall: $0) }
            let intersections = snapshot.planeIntersections(ray)
            let hits = walls + intersections.compactMap { $0.acceptedBy == nil ? nil : $0.hit }
            let selected = placementNearest(hits.filter { placementAllows(anchors: entry.anchors, surface: $0.kind) })
            if entry.anchors.first == "FLOOR" || entry.anchors.first == "CEILING" {
              placementDebug.record(t: t, cls: cls, intersections: intersections, wallHits: walls.count, selected: selected)
            }
            planePoint = selected?.worldPoint
            if let hit = selected {
              let size = geometry.uprightSize(detection.rect, distance: hit.distance, resolution: resolution,
                fx: intrinsics.columns.0.x, fy: intrinsics.columns.1.y)
              fusedIndex = detectorFuse(&clusters, cls: cls, entry: entry, point: hit.worldPoint, size: size, score: detection.score, surface: hit.kind.rawValue, surfaceId: hit.surfaceId?.uuidString,
                view: SIMD2(ray.direction.x, ray.direction.z), alt: altObservation)
              row["placed"] = ["surface": hit.kind.rawValue, "position": [hit.worldPoint.x, hit.worldPoint.y, hit.worldPoint.z], "distance": hit.distance]
            }
          }
          if normal, detection.score >= 0.5, let entry, let key = entry.key, detectorDepthCandidateAllowed(key: key, anchors: entry.anchors) {
            let unit = geometry.uprightSize(detection.rect, distance: 1, resolution: resolution, fx: intrinsics.columns.0.x, fy: intrinsics.columns.1.y)
            depthCandidates.append(RoomDepthCandidate(id: index, cls: cls, entry: entry, key: key, score: detection.score, rect: normalised, sizeAtUnit: unit, planePoint: planePoint, clusterIndex: fusedIndex))
          }
          if normal, detection.score >= 0.5, detectorSurfaceLaneAllows(cls: cls, entry: entry), let entry {
            let unit = geometry.uprightSize(detection.rect, distance: 1, resolution: resolution, fx: intrinsics.columns.0.x, fy: intrinsics.columns.1.y)
            surfaceDetections.append(DetectorSurfaceDetection(cls: cls, entry: entry, score: detection.score, rect: normalised, sizeAtUnit: unit))
          }
          frameDetections.append(row)
        }
        if let snapshot { publishClusterBoxes(walls: snapshot.walls, height: snapshot.ceiling - snapshot.floor) }
        let cropCamera = RoomCropCamera(transform: camera, intrinsics: intrinsics, resolution: SIMD2(Float(resolution.width), Float(resolution.height)))
        var liveScene: RoomVoteScene?
        if let liveRoom {
          let voteStart = CACurrentMediaTime()
          let scene = RoomVoteScene(liveRoom)
          liveScene = scene
          votes.process(RoomVoteInput(t: t, camera: cropCamera,
            objects: scene.objects, walls: scene.walls, openings: scene.openings, votes: voteDetections, vetoRects: vetoRects))
          voteCost.append((CACurrentMediaTime() - voteStart) * 1000)
          if liveObjectSnapshots.count < 10, lastLiveObjectSnapshot.map({ t - $0 >= 30 }) ?? true, !scene.objects.isEmpty {
            lastLiveObjectSnapshot = t
            liveObjectSnapshots.append(["t": t, "objects": scene.objects.map(roomVoteObjectRow)])
          }
        }
        // M9-1d B-shadow, behind the same busy gate and on the same queue; skipped (and counted) when the phone runs hot, a few strided
        // reads per candidate otherwise. Its own cost is logged, and is part of `post`.
        if normal, !depthCandidates.isEmpty {
          if thermalState == "serious" || thermalState == "critical" { depthShadow.countThermalSkip(); if proxyShadow { proxyStores.countThermalSkip() } }
          else {
            let depthStart = CACurrentMediaTime()
            let openings: [(rect: CGRect, distance: Float)] = (liveScene?.openings ?? []).compactMap { o in
              roomVoteProjectedRect(o, camera: cropCamera).map { ($0, roomDepthPlanarDistance(o.centre, camera: cropCamera)) }
            }
            let screens = (liveScene?.objects ?? []).filter { $0.category == "television" }.compactMap { roomVoteProjectedRect($0, camera: cropCamera) }
            // C4: the frozen live room for the per-cluster counters, only when a candidate has a C4 key.
            var c4Frame: DetectorC4Context?
            if let snapshot, let liveRoom, depthCandidates.contains(where: { $0.clusterIndex != nil && DetectorC4.keys.contains($0.key) }) {
              c4Frame = DetectorC4Context(floor: snapshot.floor, ceiling: snapshot.ceiling, walls: snapshot.walls, openings: placementOpenings(liveRoom), objects: liveScene?.objects ?? [],
                footprint: snapshot.edges)
            }
            let rows = depthShadow.process(RoomDepthFrame(t: t, camera: cropCamera, raw: depthRaw, smoothed: depthSmoothed, candidates: depthCandidates,
              vetoes: depthVetoes, openings: openings, screens: screens, c4: c4Frame))
            for sample in depthShadow.takeEvidence() where sample.clusterIndex < clusters.count { clusters[sample.clusterIndex].c4.add(sample) }
            depthLog.append(frame: inferred, rows: rows)
            depthCost.append((CACurrentMediaTime() - depthStart) * 1000)
            if depthRaw != nil || depthSmoothed != nil { depthCopy.append(depthCopyMs) }
            if (hasDepth && depthRaw == nil) || (hasSmoothed && depthSmoothed == nil) { depthCopyFailed += 1 }
            // M9-7b P1 shadow: the proxy pass right after the B-shadow, same branch (normal tracking, not hot), its own timer (part of `post`).
            if proxyShadow, let snapshot { runProxyShadow(t: t, camera: cropCamera, raw: depthRaw, candidates: depthCandidates, snapshot: snapshot, objects: liveScene?.objects ?? []) }
          }
        }
        // M9-1f B2 surface lane: after the shadow, on the same queue, behind the same thermal gate. Part of `post`; its own cost is logged.
        if !surfaceDetections.isEmpty {
          let laneStart = CACurrentMediaTime()
          let hot = thermalState == "serious" || thermalState == "critical"
          surfaceLane.process(DetectorSurfaceFrame(camera: cropCamera, raw: depthRaw, smoothed: depthSmoothed, detections: surfaceDetections, hot: hot))
          if !hot { surfaceBoxMailbox.offer(detectorSurfaceBoxes(surfaceLane.selection())) }
          if !hot { surfaceCost.append((CACurrentMediaTime() - laneStart) * 1000) }  // a skipped frame costs nothing and would skew the p95
        }
        // M9-6: the live mark plan (the Done snapshot's own function with C4 off) for the display; inside `post`, at most once per `detectorLivePlanInterval`.
        if wantLive, normal, let snapshot, let liveRoom, let liveScene { publishLiveBoxes(snapshot: snapshot, liveRoom: liveRoom, scene: liveScene, t: t) }
        let postMs = (CACurrentMediaTime() - postStart) * 1000
        post.append(postMs)
        frameLog.append(frame: inferred, rows: [["t": t, "n": decoded.count, "ms": ms, "preprocess": preprocessMs, "post": postMs]])
        detectionLog.append(frame: inferred, rows: frameDetections)
        voteLog.append(frame: inferred, rows: frameVoteRows)
        if active { deliver?(DetectorOverlayResult(timestamp: t, sensor: geometry.sensor, boxes: overlay, frames: inferred, p95: detectorPercentile(inference, 0.95), count: decoded.count, status: status)) }
      } catch { /* Detection failure cannot fail or stop RoomPlan. */ }
    }
  }
  /// On `queue` (M9-7b P1, log-only): the fused shadow candidates become proxy detections, the pass reads the raw depth map for them, and at most once a second the dirty
  /// stores are fitted. Nothing here reaches a mark, a mailbox or a placement.
  private func runProxyShadow(t: Double, camera: RoomCropCamera, raw: RoomDepthMap?, candidates: [RoomDepthCandidate], snapshot: PlacementRoom, objects: [RoomColorObject]) {
    let start = CACurrentMediaTime()
    var detections: [RoomProxyDetection] = []
    for c in candidates {
      guard let index = c.clusterIndex, index < clusters.count else { continue }
      let cluster = clusters[index]
      guard cluster.n >= 2 else { continue }
      detections.append(RoomProxyDetection(id: c.id, clusterId: cluster.clusterId, key: c.key, anchor: cluster.surface.uppercased(), surfaceId: cluster.surfaceId, score: c.score, rect: c.rect,
        position: cluster.position, radius: detectorClusterRadius(cluster.surface), faceArea: cluster.size.x * cluster.size.y, clusterN: cluster.n, width: cluster.size.x))
    }
    let scene = RoomProxyScene(walls: snapshot.walls, floor: snapshot.floor, ceiling: snapshot.ceiling, edges: snapshot.edges, objects: objects)
    proxyStores.observe(RoomProxyFrame(t: t, camera: camera, raw: raw, detections: detections, scene: scene, fair: thermalState == "fair"))
    if proxyStores.tickDue(t) {
      let top = detectorRankOrder(clusters).prefix(RoomProxy.maxStores).map { clusters[$0].clusterId }
      proxyStores.tick(t: t, topIds: Array(top))
    }
    proxyCost.append((CACurrentMediaTime() - start) * 1000)
  }
  /// On `queue`: the best markable clusters (at most 60) as world boxes for the crop recorder. Clusters whose wall cannot be
  /// resolved, structures and openings have none.
  private func publishClusterBoxes(walls: [RoomWallSnapshot], height: Float) {
    if height.isFinite, height > 1.5, height < 6 { ceilingHeight = height }
    var boxes: [DetectorClusterBox] = []
    for index in detectorRankOrder(clusters) {
      let c = clusters[index]
      guard let key = c.entry.key, c.reason(manual: [], slots: 1) == "eligible", !detectorIsTiny(c) else { continue }
      var normal: SIMD3<Float>?
      if c.surface == "wall" {
        guard let hit = detectorSurfaceHit(surface: c.surface, surfaceId: c.surfaceId, position: c.position, liveWalls: walls) else { continue }
        normal = hit.normal
      }
      guard let box = detectorClusterBox(clusterId: c.clusterId, key: key, surface: c.surface, position: c.position, size: c.size, view: c.view,
        wallNormal: normal, ceilingHeight: ceilingHeight, confidence: c.maxScore, observations: c.n) else { continue }
      boxes.append(box)
      if boxes.count >= 60 { break }
    }
    clusterMailbox.offer(boxes)
  }
  /// On `queue`: the live mark plan as boxes for the display (M9-6 S1). It is `detectorMarkPlan` exactly as the Done snapshot calls it, with the live walls and
  /// openings, the host's manual marks and the snapshot's C4 context (none while C4 is disabled, where every acting branch is gated off), so the boxes are the clusters
  /// the snapshot would save at this moment. Runs after the lane block and at most once per `detectorLivePlanInterval(lastPlanMs:)`, which keeps it within about
  /// 4 % of the queue; the cached cluster medians (S0) make a plan cost 1.6 ms at 300 clusters and 22 ms at 1200 on a Mac.
  private func publishLiveBoxes(snapshot: PlacementRoom, liveRoom: CapturedRoom, scene: RoomVoteScene, t: Double) {
    if let last = lastLivePlanAt, t - last < detectorLivePlanInterval(lastPlanMs: lastPlanMs) { return }
    let start = CACurrentMediaTime()
    // The snapshot's own C4 context (frozen live room), so the boxes follow the saved marks if C4 is ever enabled; with C4 off (today) nothing acts, so none is built.
    let openings = placementOpenings(liveRoom)
    let c4Context = c4Enabled ? DetectorC4Context(enabled: true, floor: snapshot.floor, ceiling: snapshot.ceiling, walls: snapshot.walls, openings: openings,
      objects: scene.objects, footprint: snapshot.edges) : nil
    let plan = detectorMarkPlan(clusters, manual: manualMailbox.peek(), liveWalls: snapshot.walls, liveOpenings: openings, keyLimits: keyLimits, c4: c4Context)
    let output = detectorLiveBoxes(plan: plan, walls: snapshot.walls, room: snapshot, objects: scene.objects, ceilingHeight: ceilingHeight)
    liveBoxMailbox.offer(output)
    let ms = (CACurrentMediaTime() - start) * 1000
    lastPlanMs = ms; lastLivePlanAt = t
    liveStats.record(planMs: ms, interval: detectorLivePlanInterval(lastPlanMs: ms), clusters: clusters.count, output: output)
  }
  /// Call only after stopping and draining the tap. Queue barrier then snapshots all numeric state:
  /// the bounded raw-scan block and the eligible clusters (by score) that become detected marks.
  func snapshot(manual: [DetectorManualPoint], liveWalls: [RoomWallSnapshot], liveOpenings: [RoomOpeningSnapshot] = [],
                liveObjects: [RoomColorObject] = [], placementRoom: PlacementRoom? = nil, completion: @escaping @Sendable (DetectorSnapshot) -> Void) {
    queue.async { [self] in
      // C4 rules against the frozen live room: logged beside the old reasons, acting only when `c4Enabled`.
      let frozenRoom = placementRoom ?? (liveWalls.isEmpty ? nil : PlacementRoom(walls: liveWalls))
      let c4Context = frozenRoom.map { DetectorC4Context(enabled: c4Enabled, floor: $0.floor, ceiling: $0.ceiling, walls: liveWalls, openings: liveOpenings, objects: liveObjects, footprint: $0.edges) }
      let plan = detectorMarkPlan(clusters, manual: manual, liveWalls: liveWalls, liveOpenings: liveOpenings, keyLimits: keyLimits, c4: c4Context)
      let reasons = plan.reasons
      var marked = plan.clusters
      // A1c: low tier for detector marks inside (or within 0.15 m of) a live RoomPlan box; never dropped.
      detectorFlagRoomPlanOverlaps(&marked, reasons: reasons, objects: liveObjects)
      let ranked = detectorRankOrder(marked)
      let eligible = ranked.filter { reasons[$0] == "eligible" }.map { marked[$0] }
      let rows = detectorClusterRows(clusters, marked: marked, reasons: reasons, ranked: ranked, c4: plan.c4)
      let thresholds = Dictionary(classes.values.filter { $0.markThreshold != detectorDefaultMarkScore }.map { ($0.cls, $0.markThreshold) }, uniquingKeysWith: { first, _ in first })
      let glassProne = classes.values.filter { $0.glassProne == true }.map(\.cls).sorted()
      func latency(_ values: [Double]) -> [String: Any] {
        ["p50": detectorPercentile(values, 0.5) as Any? ?? NSNull(), "p95": detectorPercentile(values, 0.95) as Any? ?? NSNull(), "max": values.max() as Any? ?? NSNull()]
      }
      let voteRows = votes.rows(final: liveObjects)
      var finalObjects: [[String: Any]] = liveObjectSnapshots
      if !liveObjects.isEmpty { finalObjects.append(["final": true, "objects": liveObjects.map(roomVoteObjectRow)]) }
      let liveWallRows = liveWalls.map { ["id": $0.identifier, "x": $0.x, "y": $0.y, "z": $0.z, "yaw": $0.yaw, "width": $0.width, "height": $0.height, "depth": $0.depth] as [String: Any] }
      var settings: [String: Any] = ["score": 0.25, "nmsIoU": 0.5, "overlayScore": 0.7, "placementScore": 0.5, "maxDetections": 20, "ceilingRadius": 0.35, "wallRadius": 0.4, "floorRadius": 0.6, "minObservations": 3]
      settings["markScore"] = detectorDefaultMarkScore; settings["markThresholds"] = thresholds; settings["keyLimits"] = keyLimits
      settings["keyLimitDefault"] = detectorDefaultKeyLimit; settings["glassProneClasses"] = glassProne; settings["manualProximity"] = 0.5
      settings["markLimit"] = detectorMarkLimit; settings["maxFrames"] = 1500; settings["maxDetectionRows"] = 3000
      settings["c4"] = DetectorC4.settingsJSON(enabled: c4Enabled)
      settings["maxVoteRows"] = 2000; settings["maxPoseRows"] = 1500; settings["vote"] = RoomVote.settingsJSON
      settings["depth"] = RoomDepth.settingsJSON; settings["maxObservationRows"] = 800
      settings["groundMerge"] = ["gap": detectorGroundGap, "capDefault": detectorGroundCapDefault, "caps": detectorGroundCaps] as [String: Any]
      settings["minSize"] = ["default": [detectorDefaultMinSize.x, detectorDefaultMinSize.y], "keys": detectorMinSizes.mapValues { [$0.x, $0.y] }] as [String: Any]
      var stats: [String: Any] = ["framesSeen": seen, "inferred": inferred, "skippedBusy": skippedBusy, "unplacedTracking": unplacedTracking]
      stats["liveOpenings"] = liveOpenings.filter(\.isFinite).count
      stats["openingRejected"] = reasons.filter { $0 == "opening" }.count; stats["reflectionRejected"] = reasons.filter { $0 == "reflection" }.count
      stats["preprocess"] = latency(preprocessing); stats["inference"] = latency(inference); stats["post"] = latency(post)
      stats["frameRowsDropped"] = frameLog.rowsDropped; stats["detectionRowsDropped"] = detectionLog.rowsDropped
      stats["voteRowsDropped"] = voteLog.rowsDropped; stats["poseRowsDropped"] = poseLog.rowsDropped
      stats["thermalSeconds"] = thermalSeconds; stats["modelLoadMs"] = loadMs
      stats["tinyRejected"] = reasons.filter { $0 == "tiny" }.count; stats["groundMerged"] = reasons.filter { $0 == "merged" }.count
      stats["overlapLow"] = marked.indices.filter { reasons[$0] == "eligible" && marked[$0].tier == "low" }.count
      // B-shadow verdicts against the frozen live room (the floor polygon when the host has it, else the wall centre lines).
      let shadow = depthShadow.snapshotJSON(room: placementRoom ?? (liveWalls.isEmpty ? nil : PlacementRoom(walls: liveWalls)), objects: liveObjects, clusters: marked,
        reasons: reasons, costMs: latency(depthCost), copyMs: latency(depthCopy))
      var depthStats = shadow.depthStats
      depthStats["frames"] = depthFrames; depthStats["framesWithSceneDepth"] = depthSceneFrames; depthStats["framesWithSmoothed"] = depthSmoothedFrames
      depthStats["copyFailed"] = depthCopyFailed
      stats["observationRowsDropped"] = depthLog.rowsDropped
      stats["depth"] = depthStats
      stats["tracks"] = shadow.stats
      // C4 (logged): clusters with evidence, and what the would-be reasons say, by reason.
      let wouldReject = Dictionary(grouping: plan.c4.compactMap { $0?.reject }, by: { $0 }).mapValues(\.count)
      stats["c4"] = ["clusters": marked.filter { $0.c4.summary.obs + $0.c4.summary.vetoed > 0 }.count, "wouldReject": wouldReject,
        "wouldDemote": plan.c4.filter { $0?.tierLow == true }.count, "enabled": c4Enabled] as [String: Any]
      stats["votes"] = votes.statsJSON(rows: voteRows, suppressedRoomPlan: suppressedRoomPlan, costMs: latency(voteCost))
      var block: [String: Any] = ["model": modelInfo, "settings": settings, "stats": stats, "placementDebug": placementDebug.json]
      block["status"] = status as Any? ?? NSNull()
      // M9-7b P1 (shadow only): the proxy box of each cluster with a store next to its row, `stats.proxy` and `settings.proxy`. Switched off, the block has none of them.
      var clusterRows = rows
      if proxyShadow {
        var proxySettings = RoomProxy.settingsJSON
        proxySettings["shadow"] = true; proxySettings["classesOn"] = classes.values.filter { $0.proxyBox == true }.map(\.cls).sorted()
        settings["proxy"] = proxySettings; block["settings"] = settings
        if let frozen = frozenRoom {
          let scene = RoomProxyScene(walls: liveWalls, floor: frozen.floor, ceiling: frozen.ceiling, edges: frozen.edges, objects: liveObjects)
          let proxy = proxyStores.snapshot(clusters: marked, mergedInto: plan.mergedInto, scene: scene, liveWalls: liveWalls, costMs: latency(proxyCost), fitCostMs: latency(proxyStores.fitMs))
          clusterRows = proxyAttachRows(rows, proxy: proxy.rows)
          stats["proxy"] = proxy.stats
          // Next to the host's `late` flag: how long the Done refit took on this queue (a slow phone or a -Onone dev build).
          block["proxySnapshotMs"] = proxy.stats["snapshotMs"] ?? NSNull()
        } else { stats["proxy"] = ["noRoom": true] as [String: Any] }
      }
      block["frames"] = frameLog.rows; block["detections"] = detectionLog.rows; block["clusters"] = clusterRows
      block["camera"] = cameraJSON as Any? ?? NSNull(); block["poses"] = poseLog.rows; block["voteRows"] = voteLog.rows
      block["observations"] = depthLog.rows; block["depthTracks"] = shadow.rows
      block["liveObjects"] = finalObjects; block["liveWalls"] = liveWallRows; block["roomPlanVotes"] = voteRows
      block["roomPlanOrphans"] = votes.orphans; block["roomPlanOverlaps"] = detectorRoomPlanOverlaps(liveObjects)
      // M9-1f: the lane's rows and its log. The log members are the first the byte budget sheds; the rows are keys and numbers only.
      let laneSelection = surfaceLane.selection()
      stats["surfaceLane"] = surfaceLane.statsJSON(costMs: latency(surfaceCost))
      // M9-6: only when the host asked for live boxes, so a scan without them keeps today's block unchanged.
      lock.lock(); let liveWanted = liveBoxesWanted; lock.unlock()
      if liveWanted { stats["liveBoxes"] = liveStats.json }
      block["stats"] = stats
      block["surfaceClusters"] = surfaceLane.logRows(laneSelection)
      let json = detectorBoundedJSON(block)
      let laneRows = (detectorJSONValue(laneSelection.suggestions.map(\.json)) as? [[String: Any]]) ?? []
      completion(DetectorSnapshot(json: json, eligible: eligible, surface: laneRows, surfaceMerged: surfaceLane.mergedLeads(laneSelection)))
    }
  }
  #if DEBUG
  /// P3-1b multi-room probe only: numbers since the previous call (frame counts, inference p50/p95) plus status.
  /// Deliberately not gated on `active`: marks clamp to the current arrays, so a call queued after `stop()` cleared
  /// them never slices out of range. Never returns frames, detections or clusters.
  func roomStats(_ completion: @escaping @Sendable ([String: Any]) -> Void) {
    queue.async { [self] in
      var row = roomMarks.take(seen: seen, inferred: inferred, skippedBusy: skippedBusy, unplaced: unplacedTracking,
                               inference: inference)
      row["status"] = status as Any? ?? NSNull()
      row["modelLoadMs"] = probeNumber(loadMs)
      row["computeUnits"] = modelInfo["computeUnits"] ?? NSNull()
      completion(row)
    }
  }
  #endif
  func finishSampling() {
    if let observer = thermalObserver { NotificationCenter.default.removeObserver(observer) }; thermalObserver = nil
    let now = CACurrentMediaTime()
    queue.async { [self] in
      if let since = thermalSince { thermalSeconds[thermalState, default: 0] += max(0, now - since); thermalSince = nil }
    }
  }
  /// M9-2 H2: runs `completion` on the detector's serial queue after everything queued so far: a model load in flight, a snapshot, and the clearing block of a
  /// `stop()` called before this. The home pipeline waits on it (off main, bounded) so two rooms' models never load at once.
  func whenQueueDrained(_ completion: @escaping @Sendable () -> Void) { queue.async(execute: completion) }
  func stop() {
    lock.lock(); stopped = true; ready = false; lock.unlock()
    clusterMailbox.close()
    surfaceBoxMailbox.close()
    liveBoxMailbox.close()
    manualMailbox.close()
    finishSampling()
    queue.async { [self] in
      if let leased { DetectorModelLease.release(leased) }; leased = nil
      model = nil; placementDebug = DetectorPlacementDebug(); labels.removeAll(); clusters.removeAll(); frameLog = DetectorRowLog(capacity: 1500); detectionLog = DetectorRowLog(capacity: 3000); preprocessing.removeAll(); inference.removeAll(); post.removeAll()
      depthLog = DetectorRowLog(capacity: 800); depthShadow = RoomDepthShadow(); depthCost.removeAll(); depthCopy.removeAll(); depthCopyFailed = 0
      proxyStores = RoomProxyStores(); proxyCost.removeAll()
      surfaceLane = DetectorSurfaceLane(); surfaceCost.removeAll()
      lastLivePlanAt = nil; lastPlanMs = 0; liveStats = RoomLivePlanStats()
      voteLog = DetectorRowLog(capacity: 2000); poseLog = DetectorRowLog(capacity: 1500); cameraJSON = nil; liveObjectSnapshots.removeAll(); lastLiveObjectSnapshot = nil
      votes = RoomObjectVoteBoard(); voteCost.removeAll() }
  }
}

/// The live box overlay is a DEBUG tool; Release builds show no boxes during the scan.
#if DEBUG
@MainActor
final class RoomDetectorOverlay: UIView {
  private var boxes: [(CGRect, String)] = []
  private var lastTimestamp = -Double.infinity
  private var timer: Timer?
  /// M9-6: false once the live 3D overlay draws the same clusters; the status label stays.
  var drawsBoxes = true
  private let statusLabel = UILabel()
  private let template: String
  private let effectiveRate: () -> Double
  init(template: String, effectiveRate: @escaping () -> Double) {
    self.template = template; self.effectiveRate = effectiveRate
    super.init(frame: .zero)
    isOpaque = false; backgroundColor = .clear; isUserInteractionEnabled = false; isAccessibilityElement = false
    accessibilityElementsHidden = true
    statusLabel.font = .systemFont(ofSize: 12); statusLabel.textColor = .white; statusLabel.backgroundColor = UIColor.black.withAlphaComponent(0.6)
    statusLabel.numberOfLines = 2; statusLabel.translatesAutoresizingMaskIntoConstraints = false
    addSubview(statusLabel)
    NSLayoutConstraint.activate([statusLabel.topAnchor.constraint(equalTo: topAnchor, constant: 4), statusLabel.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 8), statusLabel.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -8)])
    timer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self, !detectorResultFresh(timestamp: self.lastTimestamp, now: CACurrentMediaTime(), effectiveRate: self.effectiveRate()) else { return }
        self.boxes.removeAll(); self.setNeedsDisplay()
      }
    }
  }
  required init?(coder: NSCoder) { nil }
  func update(_ result: DetectorOverlayResult, display: CGAffineTransform?) {
    guard result.timestamp >= lastTimestamp else { return }
    lastTimestamp = result.timestamp
    statusLabel.text = result.status ?? template.replacingOccurrences(of: "{n}", with: String(result.frames))
      .replacingOccurrences(of: "{ms}", with: result.p95.map { String(Int($0.rounded())) } ?? "—")
      .replacingOccurrences(of: "{k}", with: String(result.count))
    boxes = []
    if detectorResultFresh(timestamp: result.timestamp, now: CACurrentMediaTime(), effectiveRate: self.effectiveRate()), let display, result.sensor.width > 0, result.sensor.height > 0 {
      let transform = CGAffineTransform(scaleX: 1 / result.sensor.width, y: 1 / result.sensor.height)
        .concatenating(display).concatenating(CGAffineTransform(scaleX: bounds.width, y: bounds.height))
      boxes = result.boxes.map { ($0.0.applying(transform), $0.1) }
    }
    setNeedsDisplay()
  }
  override func draw(_ rect: CGRect) {
    guard drawsBoxes, let context = UIGraphicsGetCurrentContext() else { return }
    context.setStrokeColor(UIColor.systemYellow.cgColor); context.setLineWidth(2)
    for (box, label) in boxes {
      context.stroke(box)
      (label as NSString).draw(at: CGPoint(x: max(0, box.minX), y: max(30, box.minY)), withAttributes: [.font: UIFont.systemFont(ofSize: 12), .foregroundColor: UIColor.white, .backgroundColor: UIColor.black.withAlphaComponent(0.7)])
    }
  }
  func stop() { timer?.invalidate(); timer = nil; boxes.removeAll(); removeFromSuperview() }
}
#endif
