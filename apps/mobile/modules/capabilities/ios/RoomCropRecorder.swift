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

/// M9-1b1 live-crop recorder, single-room capture only. Constructed by `RoomCaptureHost.installDetector` only when the
/// detector feature is on (mode != .off), so flag-off scans never create it or any directory.
/// On the shared tap queue it does geometry and, for at most one winning object per frame, a vImage downscale of
/// that region and a sharpness check (budget p95 <= 8 ms). RGB conversion, rotation, JPEG and disk writes run on its
/// own bounded serial queue. Never retains the sample or its pixel buffer. Pauses while thermal state is serious or worse
/// (the 11-08 scan spent 200 of 321 s at fair, which a fair stop turned into 7 of 41 objects; its cost is p95 2.4 ms).
final class RoomCropRecorder: RoomFrameConsumer, @unchecked Sendable {
  private let room: LiveRoomMailbox
  private let orientation: @Sendable () -> DetectorOrientation
  private let session = UUID().uuidString
  private let encoder = DispatchQueue(label: "com.keyif.room-crop-encoder", qos: .utility)
  private let pending = RoomCropPending()
  private let base: URL?
  private let ledger = RoomCropLedger()
  private let state = NSLock()
  private var cost = RoomCropCostLog()
  private var cropCost = RoomCropCostLog()
  private var rejections = Dictionary(uniqueKeysWithValues: RoomCropRejection.allCases.map { ($0.rawValue, 0) })
  private var queued = 0
  private var committed = false
  private var isClosed: Bool { state.lock(); defer { state.unlock() }; return committed }

  init(room: LiveRoomMailbox, orientation: @escaping @Sendable () -> DetectorOrientation) {
    self.room = room; self.orientation = orientation
    base = try? RoomCropStore.supportDirectory()
    RoomCropStore.register(session: session)
  }
  deinit {
    // Cancel/teardown: the session's tmp crops never outlive the capture. Behind any pending write.
    let session = self.session, base = self.base
    encoder.async {
      if let base { RoomCropStore.discard(base: base, session: session) }
      RoomCropStore.unregister(session: session)
    }
  }

  private func reject(_ reason: RoomCropRejection) { rejections[reason.rawValue, default: 0] += 1 }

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
    guard !candidates.isEmpty else { return }
    if pending.full { reject(.pending); return }
    let camera = RoomCropCamera(transform: frame.cameraTransform, intrinsics: frame.intrinsics,
      resolution: SIMD2(Float(frame.imageResolution.width), Float(frame.imageResolution.height)))
    var walls: [RoomColorWallPlane]?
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
      let planes = walls ?? placementWalls(live).map(RoomColorWallPlane.init)
      walls = planes
      let share = roomCropVisibleShare(roomCropFacePoints(object, camera: camera.position)) {
        roomColorOccluded($0, camera: camera.position, ownObject: object.id, skipObjects: false, objects: all, walls: planes)
      }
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

  /// Cancel/teardown without a saved scan: stops recording and removes the session's tmp crops behind any pending write.
  func discard() {
    state.lock(); let already = committed; committed = true; state.unlock()
    guard !already else { return }  // commit owns the cleanup once it ran
    let session = self.session, base = self.base
    encoder.async {
      if let base { RoomCropStore.discard(base: base, session: session) }
      RoomCropStore.unregister(session: session)
    }
  }

  /// Called once on the main queue after the stopped tap's whenIdle barrier, right after `RoomScanStore.save`.
  /// Maps live -> processed ids like `RoomColorSampler.result` on the frozen live room, drops unmatched objects,
  /// then moves the tmp crops behind any pending write. Without a saved scan the tmp crops are discarded.
  func commit(live: CapturedRoom?, processed: CapturedRoom, ownerKey: String, scanId: String?) {
    state.lock(); let already = committed; committed = true; state.unlock()
    guard !already else { return }
    let ledger = self.ledger
    let session = self.session, base = self.base
    guard let base, let scanId, let live else {
      encoder.async {
        if let base { RoomCropStore.discard(base: base, session: session) }
        RoomCropStore.unregister(session: session)
      }
      return
    }
    let mapping = roomCropProcessedIds(live: roomCropObjects(live), processed: roomCropObjects(processed),
      liveWalls: placementWalls(live), processedWalls: placementWalls(processed))
    let costJSON = cost.json, cropCostJSON = cropCost.json, queuedCount = queued, dropped = pending.dropped, rejected = rejections
    encoder.async {
      // Behind every pending write: only crops whose JPEG is on disk are in the ledger.
      var objects: [RoomCropStore.Object] = []
      var unmatched = 0
      for (liveId, entries) in ledger.snapshot().sorted(by: { $0.key < $1.key }) where !entries.entries.isEmpty {
        guard let processedId = mapping[liveId] else { unmatched += 1; continue }
        objects.append(RoomCropStore.Object(liveId: liveId, processedId: processedId,
          crops: entries.sorted.map { RoomCropStore.Crop(bin: $0.bin, meta: $0.json) }))
      }
      let stats: [String: Any] = ["recorder": ["consumerCostMs": costJSON, "cropCostMs": cropCostJSON, "queued": queuedCount,
        "droppedPending": dropped, "rejections": rejected, "objectsUnmatched": unmatched, "objectsMatched": objects.count]]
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

private func roomCropObjects(_ room: CapturedRoom) -> [RoomColorObject] {
  room.objects.map { RoomColorObject(id: $0.identifier.uuidString, category: RoomCaptureSerializer.category($0.category), transform: $0.transform, size: $0.dimensions) }
}
