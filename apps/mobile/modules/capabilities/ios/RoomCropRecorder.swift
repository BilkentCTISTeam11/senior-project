import ARKit
import CoreVideo
import QuartzCore
import RoomPlan
import simd

/// Pending-encode admission shared with the encoder queue (drop when more than 4 are pending).
private final class RoomCropPending: @unchecked Sendable {
  private let lock = NSLock()
  private var count = 0
  private(set) var dropped = 0
  func acquire() -> Bool {
    lock.lock(); defer { lock.unlock() }
    guard count < RoomCropLimits.maxPending else { dropped += 1; return false }
    count += 1; return true
  }
  func release() { lock.lock(); count = max(0, count - 1); lock.unlock() }
  var full: Bool { lock.lock(); defer { lock.unlock() }; return count >= RoomCropLimits.maxPending }
}

/// Per-frame scratch shared by the MATCH and GEN selection: the wall planes and each object's unoccluded share.
private struct RoomCropScratch {
  var walls: [RoomColorWallPlane]?
  var shares: [String: Float] = [:]
}

/// M9-1b1 live-crop recorder, single-room capture only. Constructed by `RoomCaptureHost.installDetector` only when the
/// detector feature is on (mode != .off), so flag-off scans never create it or any directory.
/// On the shared tap queue it does geometry and, for at most one winning object per frame, a vImage downscale of
/// that region and a sharpness check (budget p95 <= 8 ms). RGB conversion, rotation, JPEG and disk writes run on its
/// own bounded serial queue. Never retains the sample or its pixel buffer. Pauses while thermal state is serious or worse
/// (the 11-08 scan spent 200 of 321 s at fair, which a fair stop turned into 7 of 41 objects; its cost is p95 2.4 ms).
///
/// M9-1c2-a adds a second, generation-grade set (GEN): for the same RoomPlan objects and for the detector's clusters,
/// up to four 90-degree-quadrant views at up to 1536 px with the camera metadata. It has its own encoder queue (one running
/// and two waiting at most, one encode per frame, one per 2 s at thermal fair), so the matching crops are untouched.
///
/// M9-1f adds the surface lane: MATCH-grade thumbnails (448 px, at most 3 per cluster) of the B2 "Masa/raf üstü" suggestions, from their own
/// box mailbox and only with OBJECT_PHOTOS (`laneOff`, independent of GEN). They never upload and are purged with the raw scan.
final class RoomCropRecorder: RoomFrameConsumer, @unchecked Sendable {
  private let room: LiveRoomMailbox
  private let clusterBoxes: DetectorClusterMailbox?
  private let surfaceBoxes: DetectorSurfaceBoxMailbox?
  private let orientation: @Sendable () -> DetectorOrientation
  private let session = UUID().uuidString
  private let encoder = DispatchQueue(label: "com.keyif.room-crop-encoder", qos: .utility)
  private let genEncoder = DispatchQueue(label: "com.keyif.room-crop-gen-encoder", qos: .utility)
  private let pending = RoomCropPending()
  private let genGate = RoomGenGate()
  /// Debug A/B switch (launch env M9_GEN_OFF=1): no GEN work at all during the scan.
  /// `genOff` (debug env) and `laneOff` (no OBJECT_PHOTOS) are independent; the lane never records GEN.
  private let gates: RoomCropGates
  private var genOff: Bool { gates.genOff }
  private let base: URL?
  private let ledger = RoomCropLedger()
  private let genLedger = RoomGenLedger()
  private let state = NSLock()
  private var cost = RoomCropCostLog()
  private var cropCost = RoomCropCostLog()
  /// Written on the GEN encoder queue only; read by `commit` behind that queue's barrier.
  private var genEncodeCost = RoomCropCostLog()
  private var genCropCost = RoomCropCostLog()
  private var rejections = Dictionary(uniqueKeysWithValues: RoomCropRejection.allCases.map { ($0.rawValue, 0) })
  private var genRejections = Dictionary(uniqueKeysWithValues: RoomCropRejection.allCases.map { ($0.rawValue, 0) })
  private var queued = 0
  private var genQueued = 0
  /// Cluster ids that got a GEN request (tap queue only); tells a dropped cluster from an unmatched RoomPlan object.
  private var genClusterIds = Set<String>()
  /// Lane cluster ids that got a thumbnail request (tap queue only); `commit` keeps only those in the final suggestions.
  private var laneIds = Set<String>()
  private var laneQueued = 0
  /// Bins with a lane encode queued or done, per cluster (tap queue only): the 3-per-cluster cap counts pending encodes too.
  private var laneBins: [String: Set<Int>] = [:]
  private var laneCost = RoomCropCostLog()
  private var laneRejections = Dictionary(uniqueKeysWithValues: RoomCropRejection.allCases.map { ($0.rawValue, 0) })
  private var committed = false
  private var isClosed: Bool { state.lock(); defer { state.unlock() }; return committed }

  init(room: LiveRoomMailbox, clusters: DetectorClusterMailbox? = nil, surfaceBoxes: DetectorSurfaceBoxMailbox? = nil, objectPhotos: Bool = false,
       orientation: @escaping @Sendable () -> DetectorOrientation) {
    self.room = room; clusterBoxes = clusters; self.surfaceBoxes = surfaceBoxes; self.orientation = orientation
    gates = RoomCropGates(genEnvOff: ProcessInfo.processInfo.environment["M9_GEN_OFF"] == "1", objectPhotos: objectPhotos)
    base = try? RoomCropStore.supportDirectory()
    RoomCropStore.register(session: session)
  }
  deinit {
    // Cancel/teardown: the session's tmp crops never outlive the capture. Behind any pending write.
    let session = self.session, base = self.base, encoder = self.encoder
    genEncoder.async {
      encoder.async {
        if let base { RoomCropStore.discard(base: base, session: session) }
        RoomCropStore.unregister(session: session)
      }
    }
  }

  private func reject(_ reason: RoomCropRejection) { rejections[reason.rawValue, default: 0] += 1 }
  private func rejectGen(_ reason: RoomCropRejection) { genRejections[reason.rawValue, default: 0] += 1 }

  func roomFrameTap(didSample frame: FrameSample) {
    let start = CACurrentMediaTime()
    defer { cost.add((CACurrentMediaTime() - start) * 1000) }
    guard !isClosed, base != nil else { return }
    let thermal = ProcessInfo.processInfo.thermalState
    guard thermal == .nominal || thermal == .fair else { reject(.thermal); return }
    guard case .normal = frame.trackingState else { reject(.tracking); return }
    guard let live = room.peek() else { return }
    let buffer = frame.capturedImage
    guard CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
      CVPixelBufferGetPlaneCount(buffer) == 2 else { reject(.pixelFormat); return }
    let all = roomCropObjects(live)
    let candidates = all.filter { roomCropEligibleCategories.contains($0.category) }
    let clusters = gates.genOff ? [] : (clusterBoxes?.peek() ?? [])
    let laneBoxes = gates.laneOff ? [] : (surfaceBoxes?.peek() ?? [])
    let plan = roomCropFramePlan(candidates: candidates.count, clusters: clusters.count, laneBoxes: laneBoxes.count, gates: gates)
    guard plan.any else { return }
    let camera = RoomCropCamera(transform: frame.cameraTransform, intrinsics: frame.intrinsics,
      resolution: SIMD2(Float(frame.imageResolution.width), Float(frame.imageResolution.height)))
    var scratch = RoomCropScratch()
    if !candidates.isEmpty && !pending.full { recordMatch(frame, buffer: buffer, live: live, all: all, candidates: candidates, camera: camera, scratch: &scratch) }
    else if !candidates.isEmpty { reject(.pending) }
    if plan.gen { recordGen(frame, buffer: buffer, live: live, all: all, candidates: candidates, clusters: clusters, camera: camera, fair: thermal == .fair, scratch: &scratch) }
    if plan.lane { recordSurface(frame, buffer: buffer, live: live, all: all, boxes: laneBoxes, camera: camera, scratch: &scratch) }
  }

  /// Unoccluded share of the camera-facing faces, once per object and frame.
  private func visibleShare(_ object: RoomColorObject, camera: RoomCropCamera, live: CapturedRoom, all: [RoomColorObject], scratch: inout RoomCropScratch) -> Float {
    if let known = scratch.shares[object.id] { return known }
    let planes = scratch.walls ?? placementWalls(live).map(RoomColorWallPlane.init)
    scratch.walls = planes
    let share = roomCropVisibleShare(roomCropFacePoints(object, camera: camera.position)) {
      roomColorOccluded($0, camera: camera.position, ownObject: object.id, skipObjects: false, objects: all, walls: planes)
    }
    scratch.shares[object.id] = share
    return share
  }

  /// The matching crop (M9-1b1), unchanged: one winning RoomPlan object per frame, 448 px long side.
  private func recordMatch(_ frame: FrameSample, buffer: CVPixelBuffer, live: CapturedRoom, all: [RoomColorObject], candidates: [RoomColorObject],
                           camera: RoomCropCamera, scratch: inout RoomCropScratch) {
    var best: (geometry: RoomCropGeometry, visibility: Float, score: Float, gain: Float)?
    for object in candidates {
      let geometry: RoomCropGeometry
      switch roomCropGeometry(object, camera: camera) {
      case .failure(let reason): reject(reason); continue
      case .success(let value): geometry = value
      }
      let kept = ledger.current(object.id)
      // Upper bound before the occlusion rays: an unoccluded view must still beat the bin and the frame's best.
      guard let bound = kept.gain(bin: geometry.bin, score: roomCropScore(visibility: geometry.frameShare, shortSide: geometry.shortSide)),
        bound > (best?.gain ?? 0) else { reject(.bin); continue }
      let share = visibleShare(object, camera: camera, live: live, all: all, scratch: &scratch)
      guard share >= RoomCropLimits.minVisibleShare else { reject(.occluded); continue }
      let visibility = geometry.frameShare * share, score = roomCropScore(visibility: visibility, shortSide: geometry.shortSide)
      guard let gain = kept.gain(bin: geometry.bin, score: score), gain > (best?.gain ?? 0) else { reject(.bin); continue }
      best = (geometry, visibility, score, gain)
    }
    guard let best else { return }
    let cropStart = CACurrentMediaTime()
    defer { cropCost.add((CACurrentMediaTime() - cropStart) * 1000) }
    guard CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else { return }
    let scaled: (planes: RoomCropPlanes, region: RoomCropRegion)? = {
      defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
      guard let y = CVPixelBufferGetBaseAddressOfPlane(buffer, 0), let uv = CVPixelBufferGetBaseAddressOfPlane(buffer, 1) else { return nil }
      let yw = CVPixelBufferGetWidthOfPlane(buffer, 0), yh = CVPixelBufferGetHeightOfPlane(buffer, 0)
      let cw = CVPixelBufferGetWidthOfPlane(buffer, 1), ch = CVPixelBufferGetHeightOfPlane(buffer, 1)
      guard cw >= yw / 2, ch >= yh / 2,
        let region = roomCropRegion(box: best.geometry.box, resolution: camera.resolution, planeWidth: yw, planeHeight: yh),
        let planes = roomCropScalePlanes(region: region, y: UnsafeRawPointer(y), yStride: CVPixelBufferGetBytesPerRowOfPlane(buffer, 0),
          uv: UnsafeRawPointer(uv), uvStride: CVPixelBufferGetBytesPerRowOfPlane(buffer, 1)) else { return nil }
      return (planes, region)
    }()
    guard let scaled else { reject(.region); return }
    let planes = scaled.planes, region = scaled.region
    let sharpness = roomCropLaplacianVariance(planes.luma, width: planes.width, height: planes.height)
    let id = best.geometry.objectId
    // The sharpness history only grows for crops that can actually be queued.
    guard pending.acquire() else { reject(.pending); return }
    guard ledger.admitSharpness(id, sharpness) else { pending.release(); reject(.sharpness); return }
    let rotation = orientation()
    let entry = RoomCropEntry(bin: best.geometry.bin, score: best.score, sharpness: sharpness, visibility: best.visibility,
      distance: best.geometry.distance, boxInCrop: roomCropUprightRect(region.boxInRegion, orientation: rotation), frameTime: frame.timestamp,
      ambientColorTemperature: frame.ambientColorTemperature.map { Float($0) }.flatMap { $0.isFinite ? $0 : nil })
    queued += 1
    let session = self.session, base = self.base!, bin = best.geometry.bin, pending = self.pending, ledger = self.ledger
    encoder.async {
      defer { pending.release() }
      guard let argb = roomCropARGB(planes) else { return }
      let upright = roomCropRotate(argb, width: planes.width, height: planes.height, orientation: rotation)
      guard let data = roomCropJPEG(upright.pixels, width: upright.width, height: upright.height) else { return }
      // The bin entry commits only after the atomic write; a failure keeps the previous entry and its file.
      let stored = ledger.commit(id, entry) { try RoomCropStore.writeTmp(base: base, session: session, liveId: id, bin: bin, data: data) }
      if !stored { NSLog("RoomCropRecorder did not store a crop") }
    }
  }

  /// M9-1f surface lane: the best new thumbnail of one lane box per frame (MATCH grade: 448 px, bins, at most 3 per cluster). The carrier
  /// (the RoomPlan object whose top holds the box) never occludes it. 96-159 px short side is a thumbnail only, never uploaded.
  private func recordSurface(_ frame: FrameSample, buffer: CVPixelBuffer, live: CapturedRoom, all: [RoomColorObject], boxes: [DetectorSurfaceBox],
                             camera: RoomCropCamera, scratch: inout RoomCropScratch) {
    if pending.full { rejectLane(.pending); return }
    let started = CACurrentMediaTime()
    defer { laneCost.add((CACurrentMediaTime() - started) * 1000) }
    var best: (box: DetectorSurfaceBox, geometry: RoomCropGeometry, visibility: Float, score: Float, gain: Float, thumbOnly: Bool)?
    let wallPlanes = scratch.walls ?? placementWalls(live).map(RoomColorWallPlane.init)
    scratch.walls = wallPlanes
    var tested = 0
    for box in boxes {
      let object = RoomColorObject(id: box.clusterId, category: box.key, transform: box.transform, size: box.size)
      let geometry: RoomCropGeometry
      switch roomCropGeometry(object, camera: camera, minShortSide: RoomSurfaceCropLimits.minShortSide) {
      case .failure(let reason): rejectLane(reason); continue
      case .success(let value): geometry = value
      }
      let kept = ledger.current(object.id)
      // Upper bound before the occlusion rays, as MATCH: an unoccluded view must still beat the bin and the frame's best.
      let cheap = roomCropScore(visibility: geometry.frameShare, shortSide: geometry.shortSide)
      let queuedBins = laneBins[object.id] ?? []
      guard RoomSurfaceCropLimits.admits(kept: kept, bin: geometry.bin, score: cheap, queued: queuedBins), let bound = kept.gain(bin: geometry.bin, score: cheap),
        bound > (best?.gain ?? 0) else { rejectLane(.bin); continue }
      // The occlusion rays are the costly step: a few per frame, best boxes first.
      guard tested < RoomSurfaceCropLimits.occlusionTests else { break }
      tested += 1
      let carrier = detectorSurfaceCarrier(box, objects: all)
      let share = roomCropVisibleShare(roomCropFacePoints(object, camera: camera.position)) {
        roomColorOccluded($0, camera: camera.position, ownObject: carrier, skipObjects: false, objects: all, walls: wallPlanes)
      }
      guard share >= RoomCropLimits.minVisibleShare else { rejectLane(.occluded); continue }
      let visibility = geometry.frameShare * share, score = roomCropScore(visibility: visibility, shortSide: geometry.shortSide)
      guard RoomSurfaceCropLimits.admits(kept: kept, bin: geometry.bin, score: score, queued: queuedBins), let gain = kept.gain(bin: geometry.bin, score: score),
        gain > (best?.gain ?? 0) else { rejectLane(.bin); continue }
      best = (box, geometry, visibility, score, gain, RoomSurfaceCropLimits.thumbOnly(shortSide: geometry.shortSide))
    }
    guard let best else { return }
    guard CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else { return }
    let scaled: (planes: RoomCropPlanes, region: RoomCropRegion)? = {
      defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
      guard let y = CVPixelBufferGetBaseAddressOfPlane(buffer, 0), let uv = CVPixelBufferGetBaseAddressOfPlane(buffer, 1) else { return nil }
      let yw = CVPixelBufferGetWidthOfPlane(buffer, 0), yh = CVPixelBufferGetHeightOfPlane(buffer, 0)
      let cw = CVPixelBufferGetWidthOfPlane(buffer, 1), ch = CVPixelBufferGetHeightOfPlane(buffer, 1)
      guard cw >= yw / 2, ch >= yh / 2,
        let region = roomCropRegion(box: best.geometry.box, resolution: camera.resolution, planeWidth: yw, planeHeight: yh),
        let planes = roomCropScalePlanes(region: region, y: UnsafeRawPointer(y), yStride: CVPixelBufferGetBytesPerRowOfPlane(buffer, 0),
          uv: UnsafeRawPointer(uv), uvStride: CVPixelBufferGetBytesPerRowOfPlane(buffer, 1)) else { return nil }
      return (planes, region)
    }()
    guard let scaled else { rejectLane(.region); return }
    let planes = scaled.planes, region = scaled.region
    let sharpness = roomCropLaplacianVariance(planes.luma, width: planes.width, height: planes.height)
    let id = best.geometry.objectId
    guard pending.acquire() else { rejectLane(.pending); return }
    guard ledger.admitSharpness(id, sharpness) else { pending.release(); rejectLane(.sharpness); return }
    let rotation = orientation()
    var entry = RoomCropEntry(bin: best.geometry.bin, score: best.score, sharpness: sharpness, visibility: best.visibility,
      distance: best.geometry.distance, boxInCrop: roomCropUprightRect(region.boxInRegion, orientation: rotation), frameTime: frame.timestamp,
      ambientColorTemperature: frame.ambientColorTemperature.map { Float($0) }.flatMap { $0.isFinite ? $0 : nil })
    entry.thumbOnly = best.thumbOnly
    laneQueued += 1; laneIds.insert(id); laneBins[id, default: []].insert(best.geometry.bin)
    let session = self.session, base = self.base!, bin = best.geometry.bin, pending = self.pending, ledger = self.ledger
    encoder.async {
      defer { pending.release() }
      guard let argb = roomCropARGB(planes) else { return }
      let upright = roomCropRotate(argb, width: planes.width, height: planes.height, orientation: rotation)
      guard let data = roomCropJPEG(upright.pixels, width: upright.width, height: upright.height) else { return }
      let stored = ledger.commit(id, entry) { try RoomCropStore.writeTmp(base: base, session: session, liveId: id, bin: bin, data: data) }
      if !stored { NSLog("RoomCropRecorder did not store a surface crop") }
    }
  }
  private func rejectLane(_ reason: RoomCropRejection) { laneRejections[reason.rawValue, default: 0] += 1 }

  /// The generation photo: the best new view over RoomPlan objects and detector clusters, at most one per frame.
  private func recordGen(_ frame: FrameSample, buffer: CVPixelBuffer, live: CapturedRoom, all: [RoomColorObject], candidates: [RoomColorObject],
                         clusters: [DetectorClusterBox], camera: RoomCropCamera, fair: Bool, scratch: inout RoomCropScratch) {
    let now = CACurrentMediaTime()
    guard genGate.available(now: now, fair: fair) else { rejectGen(.pending); return }
    let objects = candidates + clusters.prefix(RoomGenLimits.maxClusters).map { RoomColorObject(id: $0.clusterId, category: $0.key, transform: $0.transform, size: $0.size) }
    // Cheap pass (projection only), then occlusion rays for the few best bounds: the per-tick cost stays flat with many objects.
    var bounded: [(object: RoomColorObject, geometry: RoomCropGeometry, azimuth: Float, quadrant: Int, bound: Float)] = []
    for object in objects {
      let geometry: RoomCropGeometry
      switch roomCropGeometry(object, camera: camera) {
      case .failure(let reason): rejectGen(reason); continue
      case .success(let value): geometry = value
      }
      let azimuth = roomCropAzimuthDegrees(object, camera: camera.position), quadrant = roomGenQuadrant(bin: geometry.bin)
      guard let bound = genLedger.current(object.id).plan(quadrant: quadrant, azimuth: azimuth,
        score: roomCropScore(visibility: geometry.frameShare, shortSide: geometry.shortSide)) else { rejectGen(.bin); continue }
      bounded.append((object, geometry, azimuth, quadrant, bound.gain))
    }
    bounded.sort { $0.bound > $1.bound }
    var best: (object: RoomColorObject, geometry: RoomCropGeometry, visibility: Float, score: Float, azimuth: Float, quadrant: Int, gain: Float)?
    // Up to `occlusionTests` visible candidates, at most twice that many ray tests: an occluded leader cannot starve the rest.
    var visible = 0, tested = 0
    for c in bounded {
      guard c.bound > (best?.gain ?? 0) else { rejectGen(.bin); continue }
      guard visible < RoomGenLimits.occlusionTests, tested < RoomGenLimits.occlusionTests * 2 else { break }
      if scratch.shares[c.object.id] == nil { tested += 1 }
      let share = visibleShare(c.object, camera: camera, live: live, all: all, scratch: &scratch)
      guard share >= RoomCropLimits.minVisibleShare else { rejectGen(.occluded); continue }
      visible += 1
      let visibility = c.geometry.frameShare * share, score = roomCropScore(visibility: visibility, shortSide: c.geometry.shortSide)
      guard let plan = genLedger.current(c.object.id).plan(quadrant: c.quadrant, azimuth: c.azimuth, score: score),
        plan.gain > (best?.gain ?? 0) else { rejectGen(.bin); continue }
      best = (c.object, c.geometry, visibility, score, c.azimuth, c.quadrant, plan.gain)
    }
    guard let best else { return }
    let cropStart = CACurrentMediaTime()
    defer { genCropCost.add((CACurrentMediaTime() - cropStart) * 1000) }
    let rotation = orientation()
    guard CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else { return }
    let scaled: (planes: RoomCropPlanes, region: RoomCropRegion, plane: (Int, Int))? = {
      defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
      guard let y = CVPixelBufferGetBaseAddressOfPlane(buffer, 0), let uv = CVPixelBufferGetBaseAddressOfPlane(buffer, 1) else { return nil }
      let yw = CVPixelBufferGetWidthOfPlane(buffer, 0), yh = CVPixelBufferGetHeightOfPlane(buffer, 0)
      let cw = CVPixelBufferGetWidthOfPlane(buffer, 1), ch = CVPixelBufferGetHeightOfPlane(buffer, 1)
      guard cw >= yw / 2, ch >= yh / 2,
        let region = roomGenRegion(box: best.geometry.box, resolution: camera.resolution, planeWidth: yw, planeHeight: yh, orientation: rotation),
        let planes = roomCropScalePlanes(region: region, y: UnsafeRawPointer(y), yStride: CVPixelBufferGetBytesPerRowOfPlane(buffer, 0),
          uv: UnsafeRawPointer(uv), uvStride: CVPixelBufferGetBytesPerRowOfPlane(buffer, 1)) else { return nil }
      return (planes, region, (yw, yh))
    }()
    guard let scaled, let model = roomGenCameraModel(transform: camera.transform, intrinsics: camera.intrinsics, resolution: camera.resolution,
      planeWidth: scaled.plane.0, planeHeight: scaled.plane.1, region: scaled.region, orientation: rotation) else { rejectGen(.region); return }
    guard genGate.acquire(now: now, fair: fair) else { rejectGen(.pending); return }
    let planes = scaled.planes
    let view = RoomGenView(cameraToWorld: model.cameraToWorld, intrinsics: model.intrinsics, boxToWorld: best.object.transform, boxSize: best.object.size,
      objectRect: roomCropUprightRect(scaled.region.boxInRegion, orientation: rotation),
      ambientIntensity: frame.ambientIntensity.map { Float($0) }.flatMap { $0.isFinite ? $0 : nil },
      colorTemperature: frame.ambientColorTemperature.map { Float($0) }.flatMap { $0.isFinite ? $0 : nil },
      frameTime: frame.timestamp, azimuthDeg: best.azimuth, quadrant: best.quadrant, visibility: best.visibility, distance: best.geometry.distance)
    genQueued += 1
    if clusters.contains(where: { $0.clusterId == best.object.id }) { genClusterIds.insert(best.object.id) }
    let session = self.session, base = self.base!, gate = self.genGate, ledger = self.genLedger, id = best.object.id, score = best.score
    // Encodes at background QoS; commit/discard hops stay utility so the sidecar finalises promptly after the save.
    genEncoder.async(qos: .background, flags: .enforceQoS) { [weak self] in
      defer { gate.release() }
      let started = CACurrentMediaTime()
      // Sharpness first (cheap, on luma): a blurry view never pays for the colour conversion and the JPEG.
      let sharpness = roomCropLaplacianVariance(planes.luma, width: planes.width, height: planes.height)
      guard ledger.admitSharpness(id, sharpness), let argb = roomCropARGB(planes) else { return }
      let upright = roomCropRotate(argb, width: planes.width, height: planes.height, orientation: rotation)
      guard let data = roomGenJPEG(upright.pixels, width: upright.width, height: upright.height) else { return }
      let stored = ledger.commit(id, make: { slot in RoomGenEntry(slot: slot, score: score, sharpness: sharpness, bytes: data.count, view: view) },
        planFor: (view.quadrant, view.azimuthDeg, score)) { slot in
        try RoomCropStore.writeTmpGen(base: base, session: session, liveId: id, slot: slot, data: data)
      }
      if !stored { NSLog("RoomCropRecorder did not store a generation view") }
      self?.genEncodeCost.add((CACurrentMediaTime() - started) * 1000)
    }
  }

  /// Cancel/teardown without a saved scan: stops recording and removes the session's tmp crops behind any pending write.
  func discard() {
    state.lock(); let already = committed; committed = true; state.unlock()
    guard !already else { return }  // commit owns the cleanup once it ran
    let session = self.session, base = self.base, encoder = self.encoder
    genEncoder.async {
      encoder.async {
        if let base { RoomCropStore.discard(base: base, session: session) }
        RoomCropStore.unregister(session: session)
      }
    }
  }

  /// Called once on the main queue after the stopped tap's whenIdle barrier, right after `RoomScanStore.save`.
  /// Maps live -> processed ids like `RoomColorSampler.result` on the frozen live room, drops unmatched objects,
  /// then moves the tmp crops behind any pending write. Without a saved scan the tmp crops are discarded.
  /// `detectedClusterIds` are the clusters that became detected marks of the saved scan; GEN views of any other cluster are dropped.
  /// `surfaceIds` are the lane items of the saved result (M9-1f): their thumbnails are kept as rows with `lane: "surface"`, others are dropped.
  func commit(live: CapturedRoom?, processed: CapturedRoom, ownerKey: String, scanId: String?, detectedClusterIds: Set<String> = [], surfaceIds: Set<String> = [], surfaceMerged: [String: String] = [:]) {
    state.lock(); let already = committed; committed = true; state.unlock()
    guard !already else { return }
    let ledger = self.ledger, genLedger = self.genLedger, encoder = self.encoder
    let session = self.session, base = self.base
    guard let base, let scanId, let live else {
      genEncoder.async {
        encoder.async {
          if let base { RoomCropStore.discard(base: base, session: session) }
          RoomCropStore.unregister(session: session)
        }
      }
      return
    }
    let mapped = roomCropLiveToProcessed(live: roomCropObjects(live), processed: roomCropObjects(processed),
      liveWalls: placementWalls(live), processedWalls: placementWalls(processed))
    let mapping = mapped.ids, fit = mapped.fit
    let costJSON = cost.json, cropCostJSON = cropCost.json, queuedCount = queued, dropped = pending.dropped, rejected = rejections
    let clusterIds = genClusterIds
    let laneSeen = laneIds, laneQueuedCount = laneQueued, laneRejected = laneRejections, laneCropJSON = laneCost.json
    let genQueuedCount = genQueued, genDropped = genGate.dropped, genRejected = genRejections, genCropJSON = genCropCost.json
    genEncoder.async { [self] in
      // Behind every pending GEN write, then behind every pending MATCH write: only views whose JPEG is on disk are in the ledgers.
      let genEncodeJSON = genEncodeCost.json
      encoder.async {
        var matches: [String: (liveId: String, crops: [RoomCropStore.Crop])] = [:]
        var unmatched = 0
        var lanes: [String: [RoomCropStore.Crop]] = [:]
        for (liveId, entries) in ledger.snapshot().sorted(by: { $0.key < $1.key }) where !entries.entries.isEmpty {
          if laneSeen.contains(liveId) { lanes[liveId] = entries.sorted.map { RoomCropStore.Crop(bin: $0.bin, meta: $0.json) }; continue }
          guard let processedId = mapping[liveId] else { unmatched += 1; continue }
          matches[processedId] = (liveId, entries.sorted.map { RoomCropStore.Crop(bin: $0.bin, meta: $0.json) })
        }
        let matrix = fit.map(roomGenFitMatrix)
        var gens: [String: (liveId: String, source: String?, covered: [Int], views: [RoomCropStore.GenCrop])] = [:]
        var genUnmatched = 0, clustersDropped = 0
        for (liveId, slots) in genLedger.snapshot().sorted(by: { $0.key < $1.key }) where !slots.entries.isEmpty {
          let processedId: String, source: String?
          if let mapped = mapping[liveId] { processedId = mapped; source = nil }
          else if detectedClusterIds.contains(liveId) { processedId = liveId; source = "det:" + liveId }
          else { if clusterIds.contains(liveId) { clustersDropped += 1 } else { genUnmatched += 1 }; continue }
          let picked = roomGenSelect(slots.entries)
          let views = picked.views.map { entry -> RoomCropStore.GenCrop in
            let view = matrix.map { entry.view.transformed(by: $0) } ?? entry.view
            return RoomCropStore.GenCrop(slot: entry.slot, quadrant: view.quadrant, score: entry.score,
              meta: view.json(sharpness: entry.sharpness, score: entry.score, fitApplied: matrix != nil))
          }
          gens[processedId] = (liveId, source, picked.covered, views)
        }
        var objects: [RoomCropStore.Object] = []
        // M9-1f: lane thumbnails; the cluster id is both ids and the manifest row carries `sourceId` "det:<id>" and `lane` "surface".
        let laneOwners = RoomSurfaceCropLimits.owners(crops: lanes.mapValues(\.count), surfaceIds: surfaceIds, merged: surfaceMerged)
        for owner in laneOwners.owners {
          objects.append(RoomCropStore.Object(liveId: owner.liveId, processedId: owner.processedId, crops: lanes[owner.liveId] ?? [], sourceId: "det:" + owner.processedId, lane: "surface"))
        }
        for processedId in Set(matches.keys).union(gens.keys).sorted() {
          let gen = gens[processedId]
          // Crop folders are the live ids: a RoomPlan object's MATCH and GEN files share one.
          let liveId = matches[processedId]?.liveId ?? gen?.liveId ?? processedId
          objects.append(RoomCropStore.Object(liveId: liveId, processedId: processedId, crops: matches[processedId]?.crops ?? [],
            gen: gen?.views ?? [], sourceId: gen?.source, coveredQuadrants: gen?.covered ?? []))
        }
        let genStats: [String: Any] = ["queued": genQueuedCount, "droppedGate": genDropped, "rejections": genRejected, "cropCostMs": genCropJSON,
          "encodeMs": genEncodeJSON, "objectsUnmatched": genUnmatched, "clustersDropped": clustersDropped, "fitApplied": matrix != nil]
        let laneStats: [String: Any] = ["queued": laneQueuedCount, "kept": laneOwners.owners.count, "dropped": laneOwners.dropped, "rejections": laneRejected, "cropCostMs": laneCropJSON]
        let stats: [String: Any] = ["recorder": ["consumerCostMs": costJSON, "cropCostMs": cropCostJSON, "queued": queuedCount,
          "droppedPending": dropped, "rejections": rejected, "objectsUnmatched": unmatched, "objectsMatched": matches.count, "gen": genStats, "lane": laneStats]]
        #if DEBUG
        NSLog("RoomCropRecorder stats=%@", String(describing: stats))
        #endif
        do { try RoomCropStore.commit(base: base, session: session, ownerKey: ownerKey, scanId: scanId, objects: objects, extra: stats) }
        catch { NSLog("RoomCropRecorder could not commit crops"); RoomCropStore.discard(base: base, session: session) }
        RoomCropStore.unregister(session: session)
        // A raw scan deleted between save and this move leaves an orphan; the prune sweep removes it.
        DispatchQueue.global(qos: .utility).async { RoomScanStore.prune() }
      }
    }
  }
}

/// Shared with the vote board (M9-1d A2) and the detector snapshot: the live RoomPlan objects as numeric boxes.
func roomCropObjects(_ room: CapturedRoom) -> [RoomColorObject] {
  room.objects.map { RoomColorObject(id: $0.identifier.uuidString, category: RoomCaptureSerializer.category($0.category), transform: $0.transform, size: $0.dimensions) }
}
