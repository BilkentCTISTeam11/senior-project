import ARKit
import RoomPlan
import UIKit

// M9-2 home-capture detector pipeline (docs/tasks/mobile/M9-2-home-capture-detector-spec.md rev 5, section 4). A fresh pipeline per room: the host
// (`HomeCaptureHost`) names only `HomeRoomPipeline`, `HomeRoomPipelineOptions`, `HomeRoomLiveRouter` and `homeRoomPipeline(`; every detector,
// frame-tap, live-room and overlay object lives here. Each room's tap, detector, live-room mailbox and live-box overlay are created at its
// `.didStart` and released at its commit or discard, because every `run` of the capture session resets the ARKit origin and every mailbox close is
// terminal. The pure parts (run state with the always-firing join, the room file's `marks` field, the reseat) are in RoomCapturePipelineMath.swift.
// CON-12: numbers only. No crop recorder, no depth copy, no pixel is stored here; the full detector block (with camera poses) goes to a RoomScanStore
// raw scan under its own retention, never into the session folder.

/// What `HomeCaptureHost` hands the pipeline factory: the parsed detector options and the decoded mark keys (the host cannot name them).
struct HomeRoomPipelineOptions {
  let detector: RoomDetectorStartOptions
  let markKeys: [RoomMarkKey]
  /// Nil unless the options carry a detector mode: an old JS bundle, an unflagged account or a DEBUG-off start gets today's home scan.
  init?(_ options: [String: String]) {
    let parsed = roomDetectorStartOptions(options)
    guard parsed.mode != .off else { return nil }
    detector = parsed
    markKeys = parsed.markKeys.flatMap { try? JSONDecoder().decode([RoomMarkKey].self, from: Data($0.utf8)) } ?? []
  }
}

/// Lock-protected and `@unchecked Sendable` (the `LiveRoomMailbox` pattern): the only object the host's nonisolated `didUpdate` touches. One
/// `RoomCaptureSession` serves every room, so `offer` has no generation: the slot opens only in `roomStarted` and closes in `endRoom` and discard.
final class HomeRoomLiveRouter: @unchecked Sendable {
  private let lock = NSLock()
  private var mailbox: LiveRoomMailbox?
  private var latch = HomeRoomIdentifierLatch<UUID>()
  /// Forwards to the open run's mailbox; dropped when no run is open (between rooms, after `endRoom`) or when it belongs to another room than the one
  /// the run latched (a late update of the previous room, L2).
  func offer(_ room: CapturedRoom) {
    lock.lock()
    let target = mailbox
    let accepted = target != nil && latch.accept(room.identifier)
    lock.unlock()
    if accepted { target?.offer(room) }
  }
  fileprivate func open(_ target: LiveRoomMailbox) { lock.lock(); mailbox = target; latch = HomeRoomIdentifierLatch<UUID>(); lock.unlock() }
  /// The dropped updates and latch moves of the current (or last) run.
  fileprivate var identifierStats: (drops: Int, relatches: Int) { lock.lock(); defer { lock.unlock() }; return (latch.drops, latch.relatches) }
  fileprivate func closeSlot() { lock.lock(); mailbox = nil; lock.unlock() }
}

/// The only M9 surface the `Home*` files see.
@MainActor protocol HomeRoomPipeline: AnyObject {
  /// Created with the pipeline; the host stores it as `private nonisolated let liveRouter`.
  var liveRouter: HomeRoomLiveRouter { get }
  /// The room's three mark buttons (add, centre, undo); the host places them, the flow owns their state.
  var markControls: [UIView] { get }
  /// Shows a mark-flow message in the host's status line; nil restores the room's own status. Set by the host once its views exist.
  var announce: ((String?) -> Void)? { get set }
  /// At `.didStart` while the machine is `.scanning`; idempotent for the same generation (a repeat is counted).
  func roomStarted(generation: Int, session: ARSession, captureView: UIView, in view: UIView)
  /// At `.stopSession`, before `stop(pauseARSession: false)`: tap and overlay stop, marks freeze, the snapshot starts.
  func endRoom(generation: Int)
  /// In `roomBuilt(.success)`: calls `then` EXACTLY ONCE, always via `DispatchQueue.main.async`: at once without a run (or after a discard), on the
  /// snapshot's arrival, 3 s after `endRoom`, or from `discardRoom`/`tearDown` while pending.
  func joinRoom(generation: Int, then: @escaping @MainActor () -> Void)
  /// In `saveRoom`, synchronously, after its refusals: reseat, raw-scan save and the room file's `marks` field. Nil when no run exists for the generation
  /// (for example `.didStart` arrived while `.stopping`): the host writes no `marks`.
  func commitRoom(generation: Int, index: Int, built: CapturedRoom, scan: [String: Any], captureKey: String, sessionStartedAtMs: Double) -> [String: Any]?
  /// The room file write failed after the commit: that room's raw scan is deleted.
  func commitFailed(index: Int)
  /// A lost or abandoned room (`roomLost`, build failure, stop watchdog, `performEnd` while scanning, interrupt).
  func discardRoom(generation: Int)
  /// "Son odayı sil": that room's raw scan is deleted.
  func roomRemoved(index: Int)
  func transition(_ active: Bool)
  func layoutChanged(_ orientation: UIInterfaceOrientation)
  func tearDown()
}

/// Nil unless `options` is set (D8): then the host behaves exactly as without the detector. `ownerKey` and `sessionId` are the host's own, used verbatim
/// (hard rule H1): the pipeline never creates or re-cases a session id.
@MainActor
func homeRoomPipeline(options: HomeRoomPipelineOptions?, labels: [String: String], ownerKey: String, sessionId: String) -> HomeRoomPipeline? {
  guard let options, options.detector.mode != .off else { return nil }
  return HomeRoomCoordinator(options: options, labels: labels, ownerKey: ownerKey, sessionId: sessionId)
}

/// One room's objects. Created at `.didStart`, closed at the commit or discard.
@MainActor
private final class HomeRoomRun {
  let generation: Int
  let mailbox: LiveRoomMailbox
  let tap = RoomFrameTap()
  let detector: RoomDetector
  var overlay: RoomLiveBoxOverlay?
  /// Sampling is allowed (the tap's `scanning` predicate).
  var open = true
  var closed = false
  // Frozen at `endRoom`, synchronously, so a late room still reseats its manual marks (review H4).
  var manualMarks: [RoomMark] = []
  var manualPoints: [DetectorManualPoint] = []
  var frozenLive: CapturedRoom?
  var liveWalls: [RoomWallSnapshot] = []
  var liveOpenings: [RoomOpeningSnapshot] = []
  var liveObjects: [RoomColorObject] = []
  var liveDisplay: [String: Any]?
  /// H2 and L2 numbers for the raw-scan block's `home` member.
  var loadWaitedMs = 0.0
  var loadOverlap = false
  var loadWaitTimedOut = false
  var routerDrops = 0
  var routerRelatches = 0
  /// Left when the detector's queue has drained past its final `stop()` (H2): the next room's model load waits on it.
  let drained = DispatchGroup()
  private var drainArmed = false
  // The kept snapshot (empty until it arrives in time).
  var snapshotJSON: [String: Any]?
  var detected: [RoomMark] = []
  var surface: [[String: Any]] = []

  init(generation: Int, mailbox: LiveRoomMailbox, detector: RoomDetector) {
    self.generation = generation; self.mailbox = mailbox; self.detector = detector
  }

  /// Call right after a `detector.stop()`: the group leaves once the queue ran the stop's clearing block (so also a model load that was in flight). Once.
  func armDrain() {
    guard !drainArmed else { return }
    drainArmed = true
    drained.enter()
    detector.whenQueueDrained { [drained] in drained.leave() }
  }

  /// Idempotent. Everything this room held is released; `detector.stop()` releases its model lease and clears its state.
  func release() {
    open = false; closed = true
    tap.stop()
    overlay?.stop(); overlay = nil
    detector.stop()
    armDrain()
    _ = mailbox.close()
    manualMarks.removeAll(); manualPoints.removeAll(); frozenLive = nil
    liveWalls.removeAll(); liveOpenings.removeAll(); liveObjects.removeAll()
    liveDisplay = nil; snapshotJSON = nil; detected.removeAll(); surface.removeAll()
  }
}

@MainActor
private final class HomeRoomCoordinator: HomeRoomPipeline {
  let liveRouter = HomeRoomLiveRouter()
  /// The mark flow (N5): only with mark keys; its three buttons are the host's fourth row.
  private var flow: RoomMarkFlow?
  var markControls: [UIView] { flow?.controls ?? [] }
  var announce: ((String?) -> Void)?
  private let options: HomeRoomPipelineOptions
  private let labels: [String: String]
  private let ownerKey: String
  private let sessionId: String
  private var state = HomeRoomRunState()
  private var run: HomeRoomRun?
  /// The previous room's drain group (H2) and the duration of its raw-scan save, reported in the next room's block.
  private var lastDrain: DispatchGroup?
  private var lastSaveMs: Double?
  /// The session's model lease (sha256), held from the first room to `tearDown` so a model sync between rooms cannot remove the pinned folder (M2).
  private var leasedModel: String?
  /// Raw scan id by room index, for "Son odayı sil" and a failed room-file write.
  private var rawScanIds: [Int: String] = [:]

  init(options: HomeRoomPipelineOptions, labels: [String: String], ownerKey: String, sessionId: String) {
    self.options = options; self.labels = labels; self.ownerKey = ownerKey; self.sessionId = sessionId
    if !options.markKeys.isEmpty {
      flow = RoomMarkFlow(keys: options.markKeys, labels: labels, message: { [weak self] text in self?.announce?(text) },
        onChange: { [weak self] marks in self?.marksChanged(marks) })
    }
  }

  // MARK: Start

  func roomStarted(generation: Int, session: ARSession, captureView: UIView, in view: UIView) {
    switch state.roomStarted(generation: generation) {
    case .ignored, .repeated:
      return
    case .create(let discardingPrevious):
      // The state already closed the older run; release its objects (the host's discard normally came first, so this is the rare path).
      if discardingPrevious { closeRun() }
    }
    let settings = options.detector
    guard settings.mode != .off else { return }
    if leasedModel == nil {
      leasedModel = DetectorModelLease.acquire(in: try? DetectorModelStore.defaultRoot(create: false), version: settings.version)?.sha256
    }
    // A fresh pipeline per room (D1): the single-room wiring (`RoomCaptureHost.installDetector`, `viewDidLoad`, `viewDidAppear`) run once per room.
    let mailbox = LiveRoomMailbox()
    let detector = RoomDetector(mode: settings.mode, classes: settings.classes, room: mailbox, modelVersion: settings.version, keyLimits: settings.keyLimits)
    let current = HomeRoomRun(generation: generation, mailbox: mailbox, detector: detector)
    run = current
    current.tap.register(detector)
    let orientation = { [weak view] in view?.window?.windowScene?.interfaceOrientation ?? UIInterfaceOrientation.portrait }
    if RoomLiveBoxes.detectorEnabled || RoomLiveBoxes.manualEnabled {
      // Transparent, non-interactive, pinned to the capture view; the host's button stacks (added after the capture view) stay on top.
      let overlay = RoomLiveBoxOverlay(session: session, orientation: orientation)
      overlay.translatesAutoresizingMaskIntoConstraints = false
      view.insertSubview(overlay, aboveSubview: captureView)
      NSLayoutConstraint.activate([overlay.leadingAnchor.constraint(equalTo: captureView.leadingAnchor),
        overlay.trailingAnchor.constraint(equalTo: captureView.trailingAnchor), overlay.topAnchor.constraint(equalTo: captureView.topAnchor),
        overlay.bottomAnchor.constraint(equalTo: captureView.bottomAnchor)])
      current.overlay = overlay
      if RoomLiveBoxes.detectorEnabled {
        // Before `start()`: a detector nobody watches never runs the live plan.
        detector.setLiveBoxesWanted(true)
        overlay.setDetectorSource(detector.liveBoxMailbox)
      }
    }
    liveRouter.open(mailbox)
    detector.setOrientation(orientation())
    startDetector(current, after: lastDrain)
    current.tap.start(session: session) { [weak current] in current?.open == true }
    current.overlay?.start()
    flow?.begin(session: session, captureView: captureView, in: view, mailbox: mailbox, orientation: orientation)
  }

  /// H2: a short room can end while its detector queue is still inside `MLModel(contentsOf:)`; this room's model must not load beside it. Normally the
  /// previous queue drained long ago and the detector starts at once. Otherwise the start waits, off the main thread and at most `loadWaitSeconds`, so the
  /// room's `didStart` handling and the UI are never delayed (frames are simply not admitted until the model is ready, as during any load).
  private func startDetector(_ current: HomeRoomRun, after previous: DispatchGroup?) {
    guard let previous, previous.wait(timeout: .now()) != .success else { current.detector.start(); return }
    current.loadOverlap = true
    let began = CACurrentMediaTime()
    DispatchQueue.global(qos: .utility).async { [weak current] in
      let result = previous.wait(timeout: .now() + HomeRoomRunState.loadWaitSeconds)
      let waited = (CACurrentMediaTime() - began) * 1000
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          guard let current, !current.closed else { return }
          current.loadWaitedMs = waited; current.loadWaitTimedOut = result == .timedOut
          current.detector.start()
        }
      }
    }
  }

  /// Every mark and every undo: the live plan's manual mailbox (the detector drops a cluster at a hand-marked item as `manualProximity`, exactly as the
  /// Done snapshot does) and the live overlay's markers get the same list through the one mapping, so a removed mark leaves at once.
  private func marksChanged(_ marks: [RoomMark]) {
    guard let current = run, current.open, !current.closed else { return }
    current.detector.manualMailbox.offer(manualPoints(of: marks))
    if RoomLiveBoxes.manualEnabled {
      current.overlay?.setManual(marks.map { mark in roomLiveManualBox(mark, label: options.markKeys.first { $0.key == mark.key }?.name ?? mark.key) })
    }
  }

  // MARK: End, join

  func endRoom(generation: Int) {
    guard state.endRoom(generation: generation) else { return }
    // The deadline arms whenever the state ended the room, also if the coordinator holds no matching run: a join that waits must always be released (M2).
    DispatchQueue.main.asyncAfter(deadline: .now() + HomeRoomRunState.joinDeadlineSeconds) { [weak self] in
      MainActor.assumeIsolated { _ = self?.state.deadlineElapsed(generation: generation) }
    }
    guard let current = run, current.generation == generation else { return }
    // Mark mode closes and the room's manual marks freeze (they keep the first slots of the room's marks).
    current.manualMarks = flow?.end() ?? []
    (current.routerDrops, current.routerRelatches) = liveRouter.identifierStats
    liveRouter.closeSlot()
    current.open = false
    current.tap.stop()
    current.liveDisplay = current.overlay?.statsJSON  // before stop() discards the overlay
    current.overlay?.stop(); current.overlay = nil
    current.detector.finishSampling()
    current.manualPoints = manualPoints(of: current.manualMarks)
    // Synchronous (H4): close() is lock-protected, a tap sample in flight just peeks nil. The frozen walls stay on the run for the reseat, also when late.
    current.frozenLive = current.mailbox.close()
    if let live = current.frozenLive {
      current.liveWalls = placementWalls(live); current.liveOpenings = placementOpenings(live); current.liveObjects = roomCropObjects(live)
    }
    // `whenIdle` only orders the snapshot after the last sample the tap queue still holds.
    current.tap.whenIdle { [weak self, weak current] in
      guard let self, let current, !current.closed, current.generation == generation else { return }
      current.detector.snapshot(manual: current.manualPoints, liveWalls: current.liveWalls, liveOpenings: current.liveOpenings, liveObjects: current.liveObjects,
        placementRoom: current.frozenLive.map(PlacementRoom.init)) { [weak self] snapshot in
        DispatchQueue.main.async { [weak self] in
          MainActor.assumeIsolated { self?.snapshotArrived(generation: generation, snapshot) }
        }
      }
      // The detector queue is serial: the snapshot reads the full state before `stop()`'s clearing block runs, and the model is freed during the build,
      // so two models never coexist (review M1).
      current.detector.stop()
      current.armDrain()
    }
  }

  private func snapshotArrived(generation: Int, _ snapshot: DetectorSnapshot) {
    guard state.snapshotArrived(generation: generation), let current = run, current.generation == generation, !current.closed else { return }
    var json = snapshot.json
    if let display = current.liveDisplay, let clean = detectorJSONValue(display) as? [String: Any] { json?["liveDisplay"] = clean }
    // Wall resolution already ran in the ranking (`unplaceable`); this only drops nonfinite leftovers.
    let marks = snapshot.eligible.compactMap { detectorRoomMark($0, liveWalls: current.liveWalls) }
    if marks.count < snapshot.eligible.count { json?["marksNonfinite"] = snapshot.eligible.count - marks.count }
    current.detected = marks
    current.surface = snapshot.surface
    current.snapshotJSON = json
  }

  func joinRoom(generation: Int, then: @escaping @MainActor () -> Void) {
    state.joinRoom(generation: generation) { MainActor.assumeIsolated { then() } }
  }

  /// The one mapping from marks to the detector's manual points: the live plan's mailbox and the Done snapshot read exactly the same values.
  private func manualPoints(of marks: [RoomMark]) -> [DetectorManualPoint] {
    marks.map { DetectorManualPoint(key: $0.key, position: $0.position) }
  }

  // MARK: Commit

  /// The detector statuses that mean no detection could run: the room is `failed` with its manual marks only.
  private static let refusedStatuses: Set<String> = ["MODEL_MISSING", "LOAD_FAILED", "MODEL_CONTRACT", "CLASSES_INVALID"]

  /// Mirrors `RoomCaptureHost.completeScan` for one room, without colours or crops (D5, D7), synchronously on the main actor: the marks (manual first, then
  /// the detected ones that fill the rest) are reseated into the built room's frame, the detector block is finished (rows get their processed position),
  /// the raw scan is saved once and the room file's `marks` field is returned. The room file itself is written by the host, once.
  func commitRoom(generation: Int, index: Int, built: CapturedRoom, scan: [String: Any], captureKey: String, sessionStartedAtMs: Double) -> [String: Any]? {
    guard let commit = state.commitRoom(generation: generation) else { return nil }
    guard let current = run, current.generation == generation else {
      // The state ended and closed the room but the coordinator's run is another one (a stale leftover): release it, write no marks (M2).
      closeRun()
      return nil
    }
    defer { closeRun() }
    let began = CACurrentMediaTime()
    let builtRoom = PlacementRoom(built)
    // A refused model (L6, also CLASSES_INVALID, which does not refuse frames) detected nothing: no detected items and no lane rows reach `marks`.
    let status = commit.snapshotArrived ? current.snapshotJSON?["status"] as? String : nil
    let refused = status.map { Self.refusedStatuses.contains($0) } ?? false
    let detected = commit.snapshotArrived && !refused ? current.detected : []
    let merged = homeRoomMergeMarks(manual: current.manualMarks, detected: detected)
    let marks = roomReseatMarkPositions(merged, liveWalls: current.liveWalls, processed: builtRoom).filter { $0.isFinite }
    // Keys, counts, sizes and a room-local x/z per item (cm; the review plan's frame, never a session or absolute point).
    let laneRows = commit.snapshotArrived && !refused ? detectorSurfaceRoomLocal(current.surface, floors: scan["floors"]) : []
    var home: [String: Any] = ["index": index, "generation": generation, "didStartRepeats": commit.didStartRepeats,
      "loadWaitedMs": current.loadWaitedMs, "loadOverlap": current.loadOverlap, "loadWaitTimedOut": current.loadWaitTimedOut,
      "routerDrops": current.routerDrops, "routerRelatches": current.routerRelatches]
    if let lastSaveMs { home["previousSaveMs"] = lastSaveMs }
    var display: [String: Any]?
    if let live = current.liveDisplay, let clean = detectorJSONValue(live) as? [String: Any] { display = clean }
    var detector: [String: Any]?
    if commit.snapshotArrived, var json = current.snapshotJSON {
      let matches = matchRoomWalls(live: current.liveWalls, processed: builtRoom.walls)
      let fit = fitRoomWalls(matches)
      let mapping = current.frozenLive == nil ? [:] : roomCropProcessedIds(live: current.liveObjects, processed: roomCropObjects(built),
        liveWalls: current.liveWalls, processedWalls: builtRoom.walls)
      json = detectorFinishBlock(json, matches: matches, fit: fit, liveToProcessed: mapping)
      home["commitMs"] = (CACurrentMediaTime() - began) * 1000  // reseat and block assembly; the save itself is `previousSaveMs` of the next room
      json["home"] = home
      detector = detectorBoundedJSON(json)
    } else if commit.snapshotArrived {
      // The snapshot came but its block could not be bounded: say so, as the late stub does.
      detector = ["status": "BLOCK_UNAVAILABLE", "home": home]
    } else {
      // The 3 s deadline passed first (or no snapshot reached the run): a late snapshot is dropped, never counted anywhere persistent.
      var stub: [String: Any] = ["status": "SNAPSHOT_LATE", "late": true, "home": home]
      if let display { stub["liveDisplay"] = display }
      detector = stub
    }
    var rawScanId: String?
    if let raw = homeRoomRawScan(scan: scan, marks: marks, laneRows: laneRows, detector: detector, sessionId: sessionId,
      sessionStartedAtMs: sessionStartedAtMs, index: index, captureKey: captureKey) {
      // The raw scan stays on the main actor, in this call: its id goes into the field the host writes right after, and the room save must not wait for or
      // race a background write (a failed room write deletes the scan in order). `previousSaveMs` reports the hitch on the phone.
      let saveBegan = CACurrentMediaTime()
      // A locked phone cannot write the protected file: the room keeps its `marks`, only the raw scan is lost (D9).
      do { rawScanId = try RoomScanStore.save(ownerKey, json: raw)["id"] as? String }
      catch { NSLog("Home room raw scan could not be stored") }
      lastSaveMs = (CACurrentMediaTime() - saveBegan) * 1000
    } else {
      NSLog("Home room raw scan is not valid JSON")
    }
    if let rawScanId { rawScanIds[index] = rawScanId }
    let marksState: HomeRoomMarksState
    if !commit.snapshotArrived { marksState = .late }
    else if refused { marksState = .failed }
    else { marksState = .committed }
    return homeRoomMarksField(marks: marks, state: marksState, detectorStatus: refused ? status : nil, surfaceSuggestions: laneRows, rawScanId: rawScanId)
  }

  /// The room file write failed after the commit: the raw scan of that room goes too.
  func commitFailed(index: Int) { removeRawScan(index) }
  /// "Son odayı sil".
  func roomRemoved(index: Int) { removeRawScan(index) }
  private func removeRawScan(_ index: Int) {
    guard let id = rawScanIds.removeValue(forKey: index) else { return }
    try? RoomScanStore.delete(ownerKey, id: id)
  }

  // MARK: Discard, teardown

  func discardRoom(generation: Int) {
    guard state.discardRoom(generation: generation) else { return }
    // The state closed its run; the coordinator's matching run goes with it (a stale leftover of an older generation too, never a newer one).
    if let current = run, current.generation <= generation { closeRun() }
  }

  /// Closes the open run, if any (idempotent): the router slot, the tap, the overlay, the detector and the mailbox.
  private func closeRun() {
    liveRouter.closeSlot()
    flow?.discard()
    if let current = run { current.release(); lastDrain = current.drained }
    run = nil
  }

  func transition(_ active: Bool) { run?.overlay?.setTransitioning(active) }
  func layoutChanged(_ orientation: UIInterfaceOrientation) { run?.detector.setOrientation(orientation) }

  func tearDown() {
    state.tearDown()
    closeRun()
    flow = nil
    if let sha = leasedModel { DetectorModelLease.release(sha); leasedModel = nil }
    // The raw scans stay under their own retention; only the ids are forgotten.
    rawScanIds.removeAll()
  }
}
