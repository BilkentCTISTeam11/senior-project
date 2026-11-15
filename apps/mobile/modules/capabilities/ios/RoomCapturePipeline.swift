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
  /// Forwards to the open run's mailbox; dropped when no run is open (between rooms, after `endRoom`).
  func offer(_ room: CapturedRoom) {
    lock.lock(); let target = mailbox; lock.unlock()
    target?.offer(room)
  }
  fileprivate func open(_ target: LiveRoomMailbox) { lock.lock(); mailbox = target; lock.unlock() }
  fileprivate func closeSlot() { lock.lock(); mailbox = nil; lock.unlock() }
}

/// The only M9 surface the `Home*` files see.
@MainActor protocol HomeRoomPipeline: AnyObject {
  /// Created with the pipeline; the host stores it as `private nonisolated let liveRouter`.
  var liveRouter: HomeRoomLiveRouter { get }
  /// The room's three mark buttons (add, centre, undo); the host places them, the flow owns their state.
  var markControls: [UIView] { get }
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

/// Nil unless `options` is set (D8): then the host behaves exactly as without the detector. `announce` shows a mark-flow message in the host's status
/// line; nil restores the room's own status.
@MainActor
func homeRoomPipeline(options: HomeRoomPipelineOptions?, labels: [String: String], ownerKey: String, sessionId: String,
                      announce: @escaping (String?) -> Void) -> HomeRoomPipeline? {
  guard let options, options.detector.mode != .off else { return nil }
  return HomeRoomCoordinator(options: options, labels: labels, ownerKey: ownerKey, sessionId: sessionId, announce: announce)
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
  // The kept snapshot (empty until it arrives in time).
  var snapshotJSON: [String: Any]?
  var detected: [RoomMark] = []
  var surface: [[String: Any]] = []

  init(generation: Int, mailbox: LiveRoomMailbox, detector: RoomDetector) {
    self.generation = generation; self.mailbox = mailbox; self.detector = detector
  }

  /// Idempotent. Everything this room held is released; `detector.stop()` releases its model lease and clears its state.
  func release() {
    open = false; closed = true
    tap.stop()
    overlay?.stop(); overlay = nil
    detector.stop()
    _ = mailbox.close()
    manualMarks.removeAll(); manualPoints.removeAll(); frozenLive = nil
    liveWalls.removeAll(); liveOpenings.removeAll(); liveObjects.removeAll()
    liveDisplay = nil; snapshotJSON = nil; detected.removeAll(); surface.removeAll()
  }
}

@MainActor
private final class HomeRoomCoordinator: HomeRoomPipeline {
  let liveRouter = HomeRoomLiveRouter()
  var markControls: [UIView] { [] }
  private let options: HomeRoomPipelineOptions
  private let labels: [String: String]
  private let ownerKey: String
  private let sessionId: String
  private let announce: (String?) -> Void
  private var state = HomeRoomRunState()
  private var run: HomeRoomRun?
  /// The session's model lease (sha256), held from the first room to `tearDown` so a model sync between rooms cannot remove the pinned folder (M2).
  private var leasedModel: String?
  /// Raw scan id by room index, for "Son odayı sil" and a failed room-file write.
  private var rawScanIds: [Int: String] = [:]

  init(options: HomeRoomPipelineOptions, labels: [String: String], ownerKey: String, sessionId: String, announce: @escaping (String?) -> Void) {
    self.options = options; self.labels = labels; self.ownerKey = ownerKey; self.sessionId = sessionId; self.announce = announce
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
    detector.start()
    current.tap.start(session: session) { [weak current] in current?.open == true }
    current.overlay?.start()
  }

  // MARK: End, join

  func endRoom(generation: Int) {
    guard state.endRoom(generation: generation), let current = run, current.generation == generation else { return }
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
    DispatchQueue.main.asyncAfter(deadline: .now() + HomeRoomRunState.joinDeadlineSeconds) { [weak self] in
      MainActor.assumeIsolated { _ = self?.state.deadlineElapsed(generation: generation) }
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

  // MARK: Commit (N2b)

  func commitRoom(generation: Int, index: Int, built: CapturedRoom, scan: [String: Any], captureKey: String, sessionStartedAtMs: Double) -> [String: Any]? { nil }
  func commitFailed(index: Int) {}
  func roomRemoved(index: Int) {}

  // MARK: Discard, teardown

  func discardRoom(generation: Int) {
    guard state.discardRoom(generation: generation), let current = run, current.generation == generation else { return }
    closeRun()
  }

  /// Closes the open run, if any (idempotent): the router slot, the tap, the overlay, the detector and the mailbox.
  private func closeRun() {
    liveRouter.closeSlot()
    run?.release()
    run = nil
  }

  func transition(_ active: Bool) { run?.overlay?.setTransitioning(active) }
  func layoutChanged(_ orientation: UIInterfaceOrientation) { run?.detector.setOrientation(orientation) }

  func tearDown() {
    state.tearDown()
    closeRun()
    if let sha = leasedModel { DetectorModelLease.release(sha); leasedModel = nil }
    // The raw scans stay under their own retention; only the ids are forgotten.
    rawScanIds.removeAll()
  }
}
