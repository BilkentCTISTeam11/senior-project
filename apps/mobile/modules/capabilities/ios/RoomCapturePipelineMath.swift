import Foundation
import simd

// M9-2 N1: the pure core of the home-capture detector pipeline (docs/tasks/mobile/M9-2-home-capture-detector-spec.md rev 5, section 4).
// Foundation and simd only, so the host tests compile it (target `homepipe`): the per-room run state with its always-firing join, the
// room file's `marks` field, the raw scan of a home room, the reseat of marks into the built room's frame and the parsing of the
// detector start options. Numbers and JSON only: nothing here touches a frame, a pixel buffer, depth, a file or the network.

// MARK: - Start options

/// The detector options of a start call, parsed with the single-room rules (`CapabilitiesModule.startCapture`): the same keys, the same
/// `RoomDetectorMode(option:)`, the same invalid-version handling. `markKeys` is the size-checked JSON text, not decoded keys: `RoomMarkKey`
/// exists only where RoomPlan does, so the module decodes it.
struct RoomDetectorStartOptions {
  var mode: RoomDetectorMode
  var classes: [RoomDetectorClass]?
  var keyLimits: [String: Int]
  var version: String?
  var markKeys: String?
}

func roomDetectorStartOptions(_ options: [String: String]) -> RoomDetectorStartOptions {
  var mode = RoomDetectorMode(option: options["detector"])
  var classes = mode == .off ? nil : detectorClassesFromJSON(options["detectorClasses"])
  let keyLimits = mode == .off ? [:] : detectorKeyLimitsFromJSON(options["detectorKeyLimits"])
  let version = options["detectorVersion"]
  // The single-room quirk is kept: an invalid version turns the detector off and drops the classes, the key limits stay parsed.
  if let version, !detectorVersionValid(version) { mode = .off; classes = nil }
  var markKeys: String?
  if let json = options["markKeys"], json.utf8.count <= 65536 { markKeys = json }
  return RoomDetectorStartOptions(mode: mode, classes: classes, keyLimits: keyLimits, version: version, markKeys: markKeys)
}

// MARK: - Per-room run state

/// What `joinRoom`'s caller is told when the run is committed.
struct HomeRoomCommit: Equatable {
  let snapshotArrived: Bool
  let deadlinePassed: Bool
  let didStartRepeats: Int
}

/// The lifecycle of one room's pipeline run, as decisions. Main-actor use only (the host and the coordinator call it on the main thread; it
/// holds no lock). The join closure is the one effect it owns: `joinRoom` calls its `then` EXACTLY ONCE, always through `dispatch`
/// (`DispatchQueue.main.async` in production), so it never runs inside the caller: at once when there is no run for the generation (for
/// example `.didStart` arrived while `.stopping`) or the run is closed, on the snapshot's arrival, at the 3 s deadline, and from a discard or
/// `tearDown` while it waits. A join that never fired would freeze the home (`.building` has no watchdog, review B2).
struct HomeRoomRunState {
  enum Phase: Equatable { case open, ended, closed }
  enum Start: Equatable {
    /// A new run opens; `discardingPrevious` when an older run was neither committed nor discarded (the state already closed it).
    case create(discardingPrevious: Bool)
    /// A second `didStartWith` of the same generation (RoomPlan restart path): counted, nothing else changes.
    case repeated
    /// A stale generation, or a generation whose run already ended or closed.
    case ignored
  }
  struct Run: Equatable {
    let generation: Int
    var phase: Phase = .open
    var didStartRepeats = 0
    var snapshotArrived = false
    var deadlinePassed = false
  }

  /// Seconds from `endRoom` to the deadline after which a room is saved without its snapshot.
  static let joinDeadlineSeconds = 3.0
  /// H2: the longest a room's model load waits (off the main thread) for the previous room's detector queue to drain.
  static let loadWaitSeconds = 2.0

  private(set) var run: Run?
  private var pending: (generation: Int, then: () -> Void)?
  private let dispatch: (@escaping () -> Void) -> Void

  init(dispatch: @escaping (@escaping () -> Void) -> Void = { work in DispatchQueue.main.async(execute: work) }) {
    self.dispatch = dispatch
  }

  /// A join is waiting for a snapshot (or the deadline).
  var joinPending: Bool { pending != nil }

  private mutating func fireJoin() {
    guard let waiting = pending else { return }
    pending = nil
    dispatch(waiting.then)
  }

  private mutating func close() {
    run?.phase = .closed
    fireJoin()
  }

  mutating func roomStarted(generation: Int) -> Start {
    guard let current = run else { run = Run(generation: generation); return .create(discardingPrevious: false) }
    if generation < current.generation { return .ignored }
    if generation == current.generation {
      guard current.phase == .open else { return .ignored }
      run?.didStartRepeats += 1
      return .repeated
    }
    let discarding = current.phase != .closed
    if discarding { close() }
    run = Run(generation: generation)
    return .create(discardingPrevious: discarding)
  }

  /// `.stopSession`: the run stops sampling and freezes. False for a stale generation, no run, or a run that already ended.
  mutating func endRoom(generation: Int) -> Bool {
    guard let current = run, current.generation == generation, current.phase == .open else { return false }
    run?.phase = .ended
    return true
  }

  /// The detector's snapshot arrived. True when it is kept; a snapshot after the deadline, for a closed run or a stale generation is dropped.
  mutating func snapshotArrived(generation: Int) -> Bool {
    guard let current = run, current.generation == generation, current.phase == .ended,
      !current.snapshotArrived, !current.deadlinePassed else { return false }
    run?.snapshotArrived = true
    fireJoin()
    return true
  }

  /// `joinDeadlineSeconds` after `endRoom`. True when it marks the room late (no snapshot yet); a later snapshot is then dropped.
  mutating func deadlineElapsed(generation: Int) -> Bool {
    guard let current = run, current.generation == generation, current.phase == .ended,
      !current.snapshotArrived, !current.deadlinePassed else { return false }
    run?.deadlinePassed = true
    fireJoin()
    return true
  }

  mutating func joinRoom(generation: Int, then: @escaping () -> Void) {
    guard let current = run, current.generation == generation, current.phase == .ended,
      !current.snapshotArrived, !current.deadlinePassed, pending == nil else {
      // No run for the generation, a closed run, an answer that is already known, or a second waiter: nothing to wait for.
      dispatch(then)
      return
    }
    pending = (generation, then)
  }

  /// The room is saved: the run closes and its facts are returned. Nil when there is no ended run for the generation (the host writes no `marks`).
  mutating func commitRoom(generation: Int) -> HomeRoomCommit? {
    guard let current = run, current.generation == generation, current.phase == .ended else { return nil }
    let commit = HomeRoomCommit(snapshotArrived: current.snapshotArrived, deadlinePassed: current.deadlinePassed, didStartRepeats: current.didStartRepeats)
    close()
    return commit
  }

  /// A lost or abandoned room. True when an open or ended run was closed; a stale generation or a closed run is a no-op.
  mutating func discardRoom(generation: Int) -> Bool {
    guard let current = run, current.generation == generation, current.phase != .closed else { return false }
    close()
    return true
  }

  mutating func tearDown() {
    guard run != nil else { fireJoin(); return }
    close()
  }
}

// MARK: - Live room identifier latch (L2)

/// One `RoomCaptureSession` serves every room, so a late `didUpdate` of the previous room can reach the new run. The router latches the first
/// `CapturedRoom.identifier` per run and drops updates of another one. Whether RoomPlan keeps the identifier stable inside one run is not verified,
/// so a difference that lasts `relatchAfter` updates in a row is taken as the real room (a late burst is shorter): the latch moves and counts it.
struct HomeRoomIdentifierLatch<ID: Equatable> {
  static var relatchAfter: Int { 8 }
  private(set) var latched: ID?
  private(set) var drops = 0
  private(set) var relatches = 0
  private var consecutive = 0
  /// True when the update belongs to the run's room.
  mutating func accept(_ id: ID) -> Bool {
    guard let current = latched else { latched = id; return true }
    if id == current { consecutive = 0; return true }
    drops += 1; consecutive += 1
    if consecutive >= Self.relatchAfter { latched = id; consecutive = 0; relatches += 1; return true }
    return false
  }
}

// MARK: - Marks

/// 40 manual marks at most (the single-room limit); the detected share is `detectorMarkLimit` minus the manual ones.
let homeRoomManualMarkLimit = 40
let homeRoomMarksItemLimit = 100
let homeRoomMarksByteLimit = 64 * 1024

/// Manual marks keep the first slots (the snapshot already counted them), detected ones fill the rest (`RoomCaptureHost.captureView(didPresent:)`).
func homeRoomMergeMarks(manual: [RoomMark], detected: [RoomMark], limit: Int = detectorMarkLimit) -> [RoomMark] {
  manual + detected.prefix(max(0, limit - manual.count))
}

enum HomeRoomMarksState: String {
  /// The snapshot joined.
  case committed
  /// The deadline passed: manual marks only.
  case late
  /// The detector model was refused or missing: manual marks only, with `detectorStatus`.
  case failed
}

/// The room file's new top-level field `marks` (spec 5.1): `{ version: 1, state, detectorStatus, items, surfaceSuggestions?, rawScanId }`.
/// `items` are `RoomMark.json` rows, manual first, then detected; finite only; at most 100 (the detected share never above 60 minus the manual
/// marks); the whole field under 64 kB. Positions are in the built room's frame (call after the reseat). It never holds a camera pose.
/// Always valid JSON: on overflow detected items go before manual ones, then the lane rows, because `HomeCaptureStore.write` throws on invalid JSON
/// and a bad field would lose the room.
func homeRoomMarksField(marks: [RoomMark], state: HomeRoomMarksState, detectorStatus: String?,
                        surfaceSuggestions: [[String: Any]], rawScanId: String?) -> [String: Any] {
  let finite = marks.filter { $0.isFinite }
  let manual = Array(finite.filter { $0.origin == .manual }.prefix(homeRoomManualMarkLimit))
  let detected = Array(finite.filter { $0.origin == .detected }.prefix(max(0, detectorMarkLimit - manual.count)))
  var rows = (manual + detected).prefix(homeRoomMarksItemLimit).map(\.json)
  var lane = surfaceSuggestions
  func field() -> [String: Any] {
    var value: [String: Any] = ["version": 1, "state": state.rawValue, "detectorStatus": detectorStatus as Any? ?? NSNull(),
      "items": Array(rows), "rawScanId": rawScanId as Any? ?? NSNull()]
    if !lane.isEmpty { value["surfaceSuggestions"] = lane }
    return value
  }
  func fits(_ value: [String: Any]) -> Bool {
    JSONSerialization.isValidJSONObject(value) && ((try? JSONSerialization.data(withJSONObject: value).count) ?? Int.max) <= homeRoomMarksByteLimit
  }
  if !fits(field()) { lane = [] }
  while !fits(field()), !rows.isEmpty {
    // Drop from the tail: the detected rows first, in steps (one row per round would be quadratic for 100 rows), then the manual ones.
    let step = max(1, rows.count / 4)
    rows.removeLast(min(step, rows.count))
  }
  return field()
}

/// The raw scan of one home room (spec 5.2): the single-room raw-scan shape (v2 scan keys, `marks`, `surfaceSuggestions`, `detector`) plus
/// `homeCapture: { sessionId, sessionStartedAtMs, index, captureKey }`. The session id is copied verbatim (hard rule H1). A `detector` block that
/// is not valid JSON is removed first (as `RoomCaptureHost.completeScan`), never the scan. Nil when even the scan is not valid JSON.
func homeRoomRawScan(scan: [String: Any], marks: [RoomMark], laneRows: [[String: Any]], detector: [String: Any]?,
                     sessionId: String, sessionStartedAtMs: Double, index: Int, captureKey: String) -> [String: Any]? {
  var result = scan
  result["marks"] = marks.filter { $0.isFinite }.map(\.json)
  if !laneRows.isEmpty, JSONSerialization.isValidJSONObject(laneRows) { result["surfaceSuggestions"] = laneRows }
  if let detector { result["detector"] = detector }
  result["homeCapture"] = ["sessionId": sessionId, "sessionStartedAtMs": sessionStartedAtMs.isFinite ? sessionStartedAtMs : 0,
    "index": index, "captureKey": captureKey] as [String: Any]
  if !JSONSerialization.isValidJSONObject(result) { result.removeValue(forKey: "detector") }
  return JSONSerialization.isValidJSONObject(result) ? result : nil
}

/// `RoomCaptureHost.reseatMarks` as a pure function (the single-room host stays unchanged): wall marks follow their matched wall through the
/// rigid fit, floor and ceiling marks take the built room's floor or ceiling height. `liveWalls` are the frozen live room's walls.
func roomReseatMarkPositions(_ marks: [RoomMark], liveWalls: [RoomWallSnapshot], processed snapshot: PlacementRoom) -> [RoomMark] {
  let matches = matchRoomWalls(live: liveWalls, processed: snapshot.walls)
  let fit = fitRoomWalls(matches)
  var marks = marks
  for index in marks.indices {
    let mark = marks[index]
    if mark.hit.kind == .wall {
      let selection = placementWallMatch(mark.position, surfaceId: mark.hit.surfaceId?.uuidString, live: liveWalls, matches: matches)
      let match = selection.match
      let (point, reseated) = reseatPlacementWall(mark.position, match: match, fit: fit)
      marks[index].position = point; marks[index].reseated = reseated
      if let view = mark.view, let fit { marks[index].view = placementFitDirection(view, fit: fit) }
    } else {
      var point = fit.map { placementFitPoint(mark.position, fit: $0) } ?? mark.position
      point.y = mark.hit.kind == .floor ? snapshot.floor : snapshot.ceiling
      marks[index].position = point; marks[index].reseated = fit != nil
      if let view = mark.view, let fit { marks[index].view = placementFitDirection(view, fit: fit) }
    }
  }
  return marks
}
