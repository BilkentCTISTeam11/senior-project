import Foundation
import simd

// P3-2b home capture (docs/tasks/mobile/P3-2-multi-room-capture.md §3.2): pure, host-testable maths and the
// scanner phase machine. Foundation only (no RoomPlan, no UIKit), numbers only. Walls are RoomWallSnapshot
// values; no image, depth, mesh, CapturedRoomData or ARWorldMap ever reaches these types.
//
// Transform convention (RoomRigidFit, CaptureUtilities.swift): (x, z) -> (c·x + s·z + tx, −s·x + c·z + tz),
// y -> y + ty, yaw in radians. This is `rotateY` of packages/scene-schema/src/home.ts plus a translation.

/// Fits of rooms whose RMS is above this, and centroid-fallback matches, are `estimated` (§3.2, R6).
let homeCaptureEstimatedRms = 0.25

func homeCaptureNormalizedYaw(_ yaw: Double) -> Double {
  let value = yaw.remainder(dividingBy: 2 * .pi)
  return value <= -.pi ? value + 2 * .pi : value
}

/// Applies a rigid transform to a point (x, y, z).
func homeCaptureApply(_ fit: RoomRigidFit, x: Double, y: Double, z: Double) -> (x: Double, y: Double, z: Double) {
  let c = cos(fit.yaw), s = sin(fit.yaw)
  return (c * x + s * z + fit.translationX, y + fit.translationY, -s * x + c * z + fit.translationZ)
}

/// Moves walls by a rigid transform; the wall yaw turns by the same angle.
func homeCaptureTransformWalls(_ walls: [RoomWallSnapshot], _ fit: RoomRigidFit) -> [RoomWallSnapshot] {
  walls.map { wall in
    let p = homeCaptureApply(fit, x: wall.x, y: wall.y, z: wall.z)
    return RoomWallSnapshot(identifier: wall.identifier, x: p.x, y: p.y, z: p.z,
                            yaw: homeCaptureNormalizedYaw(wall.yaw + fit.yaw),
                            width: wall.width, height: wall.height, depth: wall.depth)
  }
}

/// g ∘ f: first f, then g. Y rotations commute, so the yaws add. The RMS kept is f's (the room's own fit).
func homeCaptureCompose(_ g: RoomRigidFit, _ f: RoomRigidFit) -> RoomRigidFit {
  let t = homeCaptureApply(g, x: f.translationX, y: f.translationY, z: f.translationZ)
  return RoomRigidFit(yaw: homeCaptureNormalizedYaw(g.yaw + f.yaw), translationX: t.x, translationY: t.y,
                      translationZ: t.z, rms: f.rms)
}

let homeCaptureIdentity = RoomRigidFit(yaw: 0, translationX: 0, translationY: 0, translationZ: 0, rms: 0)

/// Rounds for JSON and maps non-finite values to null so a layout always serializes.
func homeCaptureNumber(_ value: Double, scale: Double = 1000) -> Any {
  guard value.isFinite else { return NSNull() }
  return (value * scale).rounded() / scale
}

// MARK: - Room <-> structure room matching (§3.2)

/// One room's fit "room frame -> structure frame" for one StructureBuilder run.
struct HomeCaptureRoomFit {
  let fit: RoomRigidFit
  /// The structure room that holds most of the matched walls (its `story` is the room's storey).
  let structureRoom: Int
  let byIdentifier: Int
  let matchedWalls: Int
  /// Matched only through the centroid pre-translation fallback.
  let fallback: Bool
  var estimated: Bool { fallback || !(fit.rms <= homeCaptureEstimatedRms) }
}

private func homeCaptureCentroid(_ walls: [RoomWallSnapshot]) -> (x: Double, y: Double, z: Double)? {
  guard !walls.isEmpty else { return nil }
  let n = Double(walls.count)
  return (walls.reduce(0) { $0 + $1.x } / n, walls.reduce(0) { $0 + $1.y } / n, walls.reduce(0) { $0 + $1.z } / n)
}

/// Identifier-first matching of every built room (walls in its own frame) to the structure rooms (walls in the
/// structure frame).
/// - Identifier path: the room's wall identifiers are looked up across all structure rooms (a merged corridor +
///   stairs room still serves both inputs). At least 2 identifier matches are needed for a rigid fit.
/// - Fallback, for a room without such a fit: its walls are pre-translated so their centroid sits on a candidate
///   structure room's wall centroid, then nearest-wall matching (2 m / 15°) runs. The result is accepted only with
///   at least 3 matched walls and RMS <= 0.25 m. Candidates are structure rooms not already holding an
///   identifier-matched room; assignment is one-to-one, best (most walls, then lowest RMS) first.
/// - Otherwise the room is absent from the result (`fit: null`).
func homeCaptureFitRooms(rooms: [Int: [RoomWallSnapshot]], structure: [[RoomWallSnapshot]]) -> [Int: HomeCaptureRoomFit] {
  var byId: [String: (wall: RoomWallSnapshot, room: Int)] = [:]
  for (k, walls) in structure.enumerated() {
    for wall in walls where wall.isFinite && byId[wall.identifier] == nil { byId[wall.identifier] = (wall, k) }
  }
  var result: [Int: HomeCaptureRoomFit] = [:]
  var claimed = Set<Int>()
  var remaining: [Int] = []
  for index in rooms.keys.sorted() {
    let walls = (rooms[index] ?? []).filter(\.isFinite)
    var matches: [RoomWallMatch] = []
    var counts: [Int: Int] = [:]
    var seen = Set<String>()
    for wall in walls where !seen.contains(wall.identifier) {
      seen.insert(wall.identifier)
      guard let hit = byId[wall.identifier] else { continue }
      matches.append(RoomWallMatch(live: wall, processed: hit.wall, byIdentifier: true))
      counts[hit.room, default: 0] += 1
    }
    if matches.count >= 2, let fit = fitRoomWalls(matches),
      let primary = counts.max(by: { $0.value != $1.value ? $0.value < $1.value : $0.key > $1.key })?.key {
      result[index] = HomeCaptureRoomFit(fit: fit, structureRoom: primary, byIdentifier: matches.count,
                                         matchedWalls: matches.count, fallback: false)
      claimed.insert(primary)
    } else {
      remaining.append(index)
    }
  }
  struct Candidate { let room: Int; let structureRoom: Int; let fit: RoomRigidFit; let count: Int }
  var candidates: [Candidate] = []
  for index in remaining {
    let walls = (rooms[index] ?? []).filter(\.isFinite)
    guard walls.count >= 3, let own = homeCaptureCentroid(walls) else { continue }
    var originals: [String: RoomWallSnapshot] = [:]
    for wall in walls where originals[wall.identifier] == nil { originals[wall.identifier] = wall }
    for (k, target) in structure.enumerated() where !claimed.contains(k) {
      let target = target.filter(\.isFinite)
      guard target.count >= 3, let centre = homeCaptureCentroid(target) else { continue }
      let shift = RoomRigidFit(yaw: 0, translationX: centre.x - own.x, translationY: centre.y - own.y,
                               translationZ: centre.z - own.z, rms: 0)
      let moved = homeCaptureTransformWalls(walls, shift)
      // Re-pair with the untranslated walls so the fit is the full room -> structure transform.
      let pairs = matchRoomWalls(live: moved, processed: target).compactMap { match -> RoomWallMatch? in
        originals[match.live.identifier].map { RoomWallMatch(live: $0, processed: match.processed, byIdentifier: false) }
      }
      guard pairs.count >= 3, let fit = fitRoomWalls(pairs), fit.rms <= homeCaptureEstimatedRms else { continue }
      candidates.append(Candidate(room: index, structureRoom: k, fit: fit, count: pairs.count))
    }
  }
  candidates.sort {
    if $0.count != $1.count { return $0.count > $1.count }
    if $0.fit.rms != $1.fit.rms { return $0.fit.rms < $1.fit.rms }
    return ($0.room, $0.structureRoom) < ($1.room, $1.structureRoom)
  }
  var usedRooms = Set<Int>()
  for candidate in candidates where !usedRooms.contains(candidate.room) && !claimed.contains(candidate.structureRoom) {
    usedRooms.insert(candidate.room); claimed.insert(candidate.structureRoom)
    result[candidate.room] = HomeCaptureRoomFit(fit: candidate.fit, structureRoom: candidate.structureRoom,
                                                byIdentifier: 0, matchedWalls: candidate.count, fallback: true)
  }
  return result
}

// MARK: - Frame gauge (§3.2)

struct HomeCaptureGauge {
  /// G_k: structure_k frame -> home frame.
  let transform: RoomRigidFit
  let rooms: [Int]
  let walls: Int
  /// Only estimated rooms (stairs, fallback) could anchor this run.
  let estimated: Bool
}

/// G_k from every room that has both a fit in run k and an earlier home placement: walls placed by F_i^k
/// (structure frame) are fitted onto the same walls placed by P_i (home frame), paired by identifier inside each
/// room. Estimated fits (RMS > 0.25 m, centroid fallback) are left out. Only when the others give fewer than 2 walls
/// are identifier fits with RMS > 0.25 m used (room 1 = Merdiven would otherwise never anchor a run), and the gauge is
/// then `estimated`; centroid-fallback fits never anchor. Nil when fewer than 2 walls pair up in total.
func homeCaptureGauge(walls: [Int: [RoomWallSnapshot]], placements: [Int: RoomRigidFit],
                      fits: [Int: HomeCaptureRoomFit]) -> HomeCaptureGauge? {
  func attempt(includeEstimated: Bool) -> HomeCaptureGauge? {
    var matches: [RoomWallMatch] = []
    var used: [Int] = []
    for index in fits.keys.sorted() {
      guard let fit = fits[index], let placement = placements[index], !fit.fallback,
        includeEstimated || !fit.estimated else { continue }
      let own = (walls[index] ?? []).filter(\.isFinite)
      let inStructure = homeCaptureTransformWalls(own, fit.fit)
      let inHome = homeCaptureTransformWalls(own, placement)
      let pairs = zip(inStructure, inHome).map { RoomWallMatch(live: $0, processed: $1, byIdentifier: true) }
      guard !pairs.isEmpty else { continue }
      matches += pairs
      used.append(index)
    }
    guard matches.count >= 2, let transform = fitRoomWalls(matches) else { return nil }
    return HomeCaptureGauge(transform: transform, rooms: used, walls: matches.count, estimated: includeEstimated)
  }
  return attempt(includeEstimated: false) ?? attempt(includeEstimated: true)
}

// MARK: - Layout state (§3.2, §3.3 layout.json)

struct HomeCaptureRoomPlacement {
  /// Room frame -> home frame; nil while the room has never been placed.
  var placement: RoomRigidFit?
  var story: Int?
  var rms: Double?
  var estimated = false
}

/// The phone-side layout, in the fixed home frame (room 1's own frame). Rooms keep their placement across runs; a
/// run only replaces the placements of the rooms it fitted (`P_i = G_k ∘ F_i^k`).
struct HomeCaptureLayout {
  private(set) var revision = 0
  private(set) var ok = true
  private(set) var error: String?
  /// Room 1's floor y in room 1's own frame; home y = 0. Never recomputed while a placed room remains.
  private(set) var datumY: Double?
  private(set) var anchor: Int?
  private(set) var rooms: [Int: HomeCaptureRoomPlacement] = [:]
  /// Rooms fitted by the latest successful run (the anchor alone before the first run): their stories count.
  private(set) var storyRooms = Set<Int>()

  /// A newly built room enters unplaced. When no live room is placed (the first room, or every placed room was
  /// removed), the earliest live room becomes the anchor: identity placement, story 0, datumY = its floor.
  mutating func add(_ index: Int, liveFloorY: [Int: Double]) {
    if rooms[index] == nil { rooms[index] = HomeCaptureRoomPlacement() }
    reanchorIfNeeded(liveFloorY: liveFloorY)
  }

  mutating func remove(_ index: Int, liveFloorY: [Int: Double]) {
    rooms.removeValue(forKey: index)
    storyRooms.remove(index)
    reanchorIfNeeded(liveFloorY: liveFloorY)
  }

  private mutating func reanchorIfNeeded(liveFloorY: [Int: Double]) {
    guard !rooms.values.contains(where: { $0.placement != nil }), let first = rooms.keys.min(),
      let floor = liveFloorY[first], floor.isFinite else { return }
    anchor = first
    datumY = floor
    rooms[first] = HomeCaptureRoomPlacement(placement: homeCaptureIdentity, story: 0, rms: 0, estimated: false)
    storyRooms = [first]
  }

  /// Applies one successful StructureBuilder run. Returns false (and records the error) when the run cannot be
  /// gauged; earlier placements are kept and the new rooms stay unplaced.
  @discardableResult
  mutating func apply(walls: [Int: [RoomWallSnapshot]], structure: [[RoomWallSnapshot]], structureStories: [Int]) -> Bool {
    let live = walls.filter { rooms[$0.key] != nil }
    let fits = homeCaptureFitRooms(rooms: live, structure: structure)
    let placements = rooms.compactMapValues(\.placement)
    guard let gauge = homeCaptureGauge(walls: live, placements: placements, fits: fits) else {
      fail("GAUGE_FAILED")
      return false
    }
    for (index, fit) in fits {
      let story = fit.structureRoom < structureStories.count ? structureStories[fit.structureRoom] : nil
      rooms[index] = HomeCaptureRoomPlacement(placement: homeCaptureCompose(gauge.transform, fit.fit), story: story,
                                              rms: fit.fit.rms, estimated: fit.estimated || gauge.estimated)
    }
    storyRooms = Set(fits.keys)
    ok = true
    error = nil
    revision += 1
    return true
  }

  /// A failed run (StructureBuilder error or no gauge): placements stay, the layout says why.
  mutating func fail(_ code: String) {
    ok = false
    error = code
    revision += 1
  }

  /// A new revision without a run (a room was added or removed).
  mutating func touch() { revision += 1 }

  /// Home-frame floor height of a placed room, relative to the datum.
  func floorY(_ index: Int, roomFloorY: [Int: Double]) -> Double? {
    guard let placement = rooms[index]?.placement, let datumY, let local = roomFloorY[index], local.isFinite else {
      return nil
    }
    return local + placement.translationY - datumY
  }

  /// §3.2 storey floors over the latest run's rooms: the median floor of the non-stair rooms of each story; a
  /// story with only stair rooms uses their lowest floor.
  func stories(roomFloorY: [Int: Double], stairs: Set<Int>) -> [(story: Int, floorY: Double)] {
    var groups: [Int: (rooms: [Double], stairs: [Double])] = [:]
    for index in storyRooms {
      guard let story = rooms[index]?.story, let y = floorY(index, roomFloorY: roomFloorY) else { continue }
      if stairs.contains(index) { groups[story, default: ([], [])].stairs.append(y) }
      else { groups[story, default: ([], [])].rooms.append(y) }
    }
    return groups.keys.sorted().compactMap { story in
      let group = groups[story]!
      if let median = homeCaptureMedian(group.rooms) { return (story, median) }
      return group.stairs.min().map { (story, $0) }
    }
  }

  /// The story layout.json gives a placed room: its own from the latest run, else the story whose floor is nearest.
  private func resolvedStory(_ index: Int, floorY y: Double, stories: [(story: Int, floorY: Double)]) -> Int? {
    if storyRooms.contains(index), let story = rooms[index]?.story { return story }
    return stories.min(by: { abs($0.floorY - y) < abs($1.floorY - y) })?.story
  }

  /// Placement and story of every placed room, exactly as layout.json states them (P3-2k preview).
  func placedRooms(roomFloorY: [Int: Double], stairs: Set<Int>) -> [Int: HomeCapturePreviewPlacement] {
    let stories = stories(roomFloorY: roomFloorY, stairs: stairs)
    var result: [Int: HomeCapturePreviewPlacement] = [:]
    for (index, room) in rooms {
      guard let placement = room.placement, let y = floorY(index, roomFloorY: roomFloorY) else { continue }
      result[index] = HomeCapturePreviewPlacement(placement: placement,
                                                  story: resolvedStory(index, floorY: y, stories: stories))
    }
    return result
  }

  /// layout.json. Heights are home-frame metres relative to the datum; yaw is radians; x and z are the placement
  /// translation, so home = rotateY(p, yaw) + (x, z). A placed room outside the latest run takes the story whose
  /// floor is nearest to its own.
  func json(roomFloorY: [Int: Double], stairs: Set<Int>) -> [String: Any] {
    let stories = stories(roomFloorY: roomFloorY, stairs: stairs)
    let entries: [[String: Any]] = rooms.keys.sorted().map { index in
      let room = rooms[index]!
      var entry: [String: Any] = ["index": index, "placement": NSNull(), "story": NSNull(), "rms": NSNull(),
                                  "estimated": room.estimated]
      guard let placement = room.placement, let y = floorY(index, roomFloorY: roomFloorY) else { return entry }
      entry["placement"] = ["yaw": homeCaptureNumber(placement.yaw, scale: 1_000_000),
                            "x": homeCaptureNumber(placement.translationX), "z": homeCaptureNumber(placement.translationZ),
                            "floorY": homeCaptureNumber(y)]
      entry["rms"] = room.rms.map { homeCaptureNumber($0) } ?? NSNull()
      if let story = resolvedStory(index, floorY: y, stories: stories) { entry["story"] = story }
      return entry
    }
    var value: [String: Any] = [
      "version": 1, "revision": revision, "ok": ok, "datumY": datumY.map { homeCaptureNumber($0) } ?? NSNull(),
      "anchor": anchor ?? NSNull(), "rooms": entries,
      "stories": stories.map { ["story": $0.story, "floorY": homeCaptureNumber($0.floorY)] as [String: Any] },
    ]
    if let error { value["error"] = error }
    return value
  }
}

func homeCaptureMedian(_ values: [Double]) -> Double? {
  let sorted = values.filter(\.isFinite).sorted()
  guard !sorted.isEmpty else { return nil }
  let middle = sorted.count / 2
  return sorted.count % 2 == 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

// MARK: - Chips (§2.2, D2)

/// Capture chips in display order; JS maps each to HomeSpace kind/roomType. `Bahçe` is not a chip (D2).
let homeCaptureChips = ["living", "kitchen", "dining", "bedroom", "kids", "study", "bathroom", "wc", "laundry",
                        "corridor", "stairs", "balcony", "storage", "other"]

/// Pre-selection from RoomCaptureSerializer section labels.
func homeCaptureChip(forSectionLabels labels: [String]) -> String? {
  let map = ["livingRoom": "living", "kitchen": "kitchen", "bedroom": "bedroom", "bathroom": "bathroom",
             "diningRoom": "dining"]
  return labels.lazy.compactMap { map[$0] }.first
}

// MARK: - Phase machine (§2.2, §2.3)

/// `preview` (P3-2k): the session has ended and its durable end work is done; only "Devam", an end request or an
/// interrupt leaves it.
enum HomeCapturePhase: String { case ready, scanning, stopping, building, between, finishing, preview, closed }

/// End reasons after which the merged preview may open (P3-2k R6); never background, thermal or restartFailed.
let homeCapturePreviewReasons: Set<String> = ["finished", "trackingFailure"]

enum HomeCaptureEvent: Equatable {
  /// The host is on screen and the scene is active: the first room starts.
  case begin
  case didStart
  case finishRoom
  /// RoomCaptureSession ended; `error` is a mapped code (SCENE_TOO_LARGE, TOO_HOT, TRACKING_LOST, INTERRUPTED).
  case sessionEnded(error: String?)
  /// The detached RoomBuilder run returned and the room file was written (`ok`), or either failed.
  case built(ok: Bool, code: String?)
  case nextRoom
  /// Ends the home. `keepRoom`: a room still being scanned is finished and built first (Evi bitir, thermal
  /// critical); otherwise it is discarded (background, tracking lost, restart failed).
  case requestEnd(String, keepRoom: Bool)
  case stopWatchdog
  case restartTimeout
  /// About 2 s after that room's didStartWith (re-review A): a late end of the abandoned session would have arrived
  /// by now, so a later end is the current room's own and must count.
  case abandonGraceElapsed(generation: Int)
  /// P3-2k R5: the durable end work (session end, inactive, layout nudge) is done. `preview`: the host can show one.
  case endWorkDone(reason: String, preview: Bool)
  /// "Devam" in the preview.
  case closePreview
  /// A StructureBuilder run returned (P3-2k R4: ignored during the preview).
  case structureBuilt
}

enum HomeCaptureAction: Equatable {
  /// run() the capture session for the next room; `gate` arms the 5 s didStartWith restart gate.
  case runSession(gate: Bool)
  case cancelGate
  /// stop(pauseARSession: false), so the next room shares the world frame.
  case stopSession
  case armStopWatchdog
  case cancelStopWatchdog
  /// Schedule `.abandonGraceElapsed(generation:)` about 2 s from now.
  case armAbandonGrace(generation: Int)
  case build
  /// This room could not be saved; the host is back in `between`.
  case roomLost(String)
  /// The room is saved; the host is back in `between`.
  case roomSaved
  /// Final work (final StructureBuilder run, session end) then close with the reason.
  case end(String)
  /// Close before any room started (no session to keep).
  case fail(String)
  /// P3-2k: open the merged preview (the end work is already done).
  case showPreview
  /// P3-2k: resolve with the ended session (after the end work, with or without a preview).
  case complete
  /// Fold the StructureBuilder result into the layout.
  case applyStructure
}

/// Pure scanner state machine; the host performs the actions. Every ending keeps the rooms already built.
struct HomeCapturePhaseMachine {
  private(set) var phase: HomeCapturePhase = .ready
  private(set) var pendingEnd: String?
  private(set) var gateArmed = false
  /// Per-room generation token (iOS review 6): bumped on every run(); `startedGeneration` is the room whose
  /// didStartWith arrived. A didEndWith of an abandoned stop (the watchdog gave up) or one arriving after a restart
  /// but before that room's didStartWith belongs to the previous session and is dropped, so it cannot end the next room.
  private(set) var roomGeneration = 0
  private(set) var startedGeneration = 0
  private(set) var abandonedEnd = false

  mutating func handle(_ event: HomeCaptureEvent) -> [HomeCaptureAction] {
    switch (event, phase) {
    case (.begin, .ready):
      phase = .scanning
      roomGeneration += 1
      return [.runSession(gate: false)]
    case (.nextRoom, .between):
      phase = .scanning
      roomGeneration += 1
      gateArmed = true
      return [.runSession(gate: true)]
    case (.didStart, .scanning), (.didStart, .stopping):
      startedGeneration = roomGeneration
      var actions: [HomeCaptureAction] = abandonedEnd ? [.armAbandonGrace(generation: roomGeneration)] : []
      guard gateArmed else { return actions }
      gateArmed = false
      actions.insert(.cancelGate, at: 0)
      return actions
    case (.abandonGraceElapsed(let generation), _):
      if generation == roomGeneration { abandonedEnd = false }
      return []
    case (.restartTimeout, .scanning), (.restartTimeout, .stopping):
      guard gateArmed else { return [] }
      gateArmed = false
      return end("restartFailed")
    case (.finishRoom, .scanning):
      phase = .stopping
      return [.stopSession, .armStopWatchdog]
    case (.sessionEnded(let error), .scanning), (.sessionEnded(let error), .stopping):
      let wasStopping = phase == .stopping
      if !wasStopping {
        // A late end of the previous room's session: never ends the room being scanned.
        if abandonedEnd { abandonedEnd = false; return [] }
        if roomGeneration > 1 && startedGeneration != roomGeneration { return [] }
      }
      abandonedEnd = false
      var actions: [HomeCaptureAction] = [.cancelStopWatchdog]
      if gateArmed { gateArmed = false; actions.append(.cancelGate) }
      if error == "TOO_HOT" { return actions + end("deviceTooHot") }
      if let error {
        if let pending = pendingEnd { return actions + end(pending) }
        phase = .between
        return actions + [.roomLost(error)]
      }
      guard wasStopping else {
        // Stopped without "Odayı bitir": nothing to build.
        phase = .between
        return actions + [.roomLost("INTERRUPTED")]
      }
      phase = .building
      return actions + [.build]
    case (.stopWatchdog, .stopping):
      // didEndWith never arrived: the room is lost; a late one is dropped.
      abandonedEnd = true
      if let pending = pendingEnd { return end(pending) }
      phase = .between
      return [.roomLost("INTERRUPTED")]
    case (.built(let ok, let code), .building):
      if let pending = pendingEnd { return end(pending) }
      phase = .between
      return ok ? [.roomSaved] : [.roomLost(code ?? "BUILD_FAILED")]
    case (.requestEnd, .ready):
      phase = .closed
      return [.fail("INTERRUPTED")]
    case (.requestEnd(let reason, let keepRoom), .scanning):
      guard keepRoom else { return end(reason) }
      phase = .stopping
      pendingEnd = reason
      return [.stopSession, .armStopWatchdog]
    case (.requestEnd(let reason, _), .stopping), (.requestEnd(let reason, _), .building):
      // The room just finished is on its way (didEndWith, then the build): keep it, end afterwards.
      if pendingEnd == nil { pendingEnd = reason }
      return []
    case (.requestEnd(let reason, _), .between):
      return end(reason)
    case (.endWorkDone(let reason, let preview), .finishing):
      guard preview && homeCapturePreviewReasons.contains(reason) else { phase = .closed; return [.complete] }
      phase = .preview
      return [.showPreview]
    case (.closePreview, .preview), (.requestEnd, .preview):
      // Background, thermal or a second end request close the preview; the session already has its end.
      phase = .closed
      return [.complete]
    case (.structureBuilt, let current):
      return current == .preview || current == .closed ? [] : [.applyStructure]
    default:
      return []
    }
  }

  /// The host closed (after the end work or a failure).
  mutating func close() { phase = .closed }

  private mutating func end(_ reason: String) -> [HomeCaptureAction] {
    phase = .finishing
    pendingEnd = nil
    var actions: [HomeCaptureAction] = []
    if gateArmed { gateArmed = false; actions.append(.cancelGate) }
    return actions + [.end(reason)]
  }
}

// MARK: - Merged preview box model (P3-2k §8 R1–R3, R10)

// Numbers only, in memory only: the host turns each CapturedRoom into plain surfaces (kind, 4×4 transform, size)
// and a floor polygon right after the room is built; this reduction places them with the layout.json placements.
// Nothing here writes a file, encodes, exports or touches images.

/// Most boxes plus floor slabs in one preview (§3 K1). Drop order over the cap: objects, then doors/windows/openings,
/// then slabs, then walls.
let homeCapturePreviewCap = 2000
/// Walls, doors, windows and openings move this far into their own room so shared walls do not z-fight (R3).
let homeCapturePreviewInset = 0.01
/// Gap between the placed home and the unplaced side strip, and between strip rooms (R1).
let homeCapturePreviewStripGap = 2.0
let homeCapturePreviewStripSpacing = 1.0

enum HomeCapturePreviewKind: String, Sendable { case wall, door, window, opening, object }

/// One RoomPlan surface or object in its room's own frame.
struct HomeCapturePreviewSurface: Sendable {
  let kind: HomeCapturePreviewKind
  let transform: simd_double4x4
  /// width, height, depth (RoomPlan `dimensions`).
  let size: SIMD3<Double>
}

/// One live room in its own frame: surfaces, the floor polygon (room-frame points) and its floor y.
struct HomeCapturePreviewRoom: Sendable {
  let index: Int
  let floorY: Double
  let surfaces: [HomeCapturePreviewSurface]
  let floorPolygon: [SIMD3<Double>]
}

/// A placed room's layout.json placement (room frame -> home frame) and story.
struct HomeCapturePreviewPlacement: Sendable {
  let placement: RoomRigidFit
  let story: Int?
}

struct HomeCapturePreviewBox: Sendable {
  let kind: HomeCapturePreviewKind
  /// Capture room index (colour tint, R3).
  let room: Int
  /// nil for a room in the unplaced side strip.
  let story: Int?
  let unplaced: Bool
  /// Home frame, metres above the datum.
  let transform: simd_double4x4
  let size: SIMD3<Double>
}

/// A floor slab: the room's floor polygon in the home frame (x, z), its top at `y`.
struct HomeCapturePreviewSlab: Sendable {
  let room: Int
  let story: Int?
  let unplaced: Bool
  let points: [SIMD2<Double>]
  let y: Double
}

struct HomeCapturePreviewModel: Sendable {
  let boxes: [HomeCapturePreviewBox]
  let slabs: [HomeCapturePreviewSlab]
  /// Every live room in the model, and those drawn in the side strip.
  let rooms: [Int]
  let unplacedRooms: [Int]
  /// Stories of the placed rooms, ascending.
  let stories: [Int]
  /// Items left out by the cap.
  let dropped: Int

  static let empty = HomeCapturePreviewModel(boxes: [], slabs: [], rooms: [], unplacedRooms: [], stories: [], dropped: 0)

  var isEmpty: Bool { boxes.isEmpty && slabs.isEmpty }
  /// Some rooms could not be placed: status "Bazı odalar yerleştirilemedi" (R2).
  var partial: Bool { !unplacedRooms.isEmpty }
  var levels: Int { max(1, stories.count) }

  /// The level toggle: one story's rooms plus the side strip; nil shows everything.
  func boxes(onStory story: Int?) -> [HomeCapturePreviewBox] {
    guard let story else { return boxes }
    return boxes.filter { $0.unplaced || $0.story == story }
  }

  func slabs(onStory story: Int?) -> [HomeCapturePreviewSlab] {
    guard let story else { return slabs }
    return slabs.filter { $0.unplaced || $0.story == story }
  }

  /// Axis-aligned home-frame bounds of what one story shows (nil: everything); nil when nothing is shown.
  func bounds(onStory story: Int?) -> (min: SIMD3<Double>, max: SIMD3<Double>)? {
    var points: [SIMD3<Double>] = []
    for box in boxes(onStory: story) { points += homeCapturePreviewCorners(box.transform, box.size) }
    for slab in slabs(onStory: story) { points += slab.points.map { SIMD3($0.x, slab.y, $0.y) } }
    return homeCapturePreviewBounds(points)
  }
}

/// RoomRigidFit as a 4×4 matrix: (x, z) -> (c·x + s·z + tx, −s·x + c·z + tz), y -> y + ty.
func homeCapturePreviewMatrix(_ fit: RoomRigidFit) -> simd_double4x4 {
  let c = cos(fit.yaw), s = sin(fit.yaw)
  return simd_double4x4(columns: (SIMD4(c, 0, -s, 0), SIMD4(0, 1, 0, 0), SIMD4(s, 0, c, 0),
                                  SIMD4(fit.translationX, fit.translationY, fit.translationZ, 1)))
}

func homeCapturePreviewTranslation(_ x: Double, _ y: Double, _ z: Double) -> simd_double4x4 {
  var matrix = matrix_identity_double4x4
  matrix.columns.3 = SIMD4(x, y, z, 1)
  return matrix
}

func homeCapturePreviewCorners(_ transform: simd_double4x4, _ size: SIMD3<Double>) -> [SIMD3<Double>] {
  var corners: [SIMD3<Double>] = []
  for sx in [-0.5, 0.5] { for sy in [-0.5, 0.5] { for sz in [-0.5, 0.5] {
    let p = transform * SIMD4(sx * size.x, sy * size.y, sz * size.z, 1)
    corners.append(SIMD3(p.x, p.y, p.z))
  } } }
  return corners
}

func homeCapturePreviewBounds(_ points: [SIMD3<Double>]) -> (min: SIMD3<Double>, max: SIMD3<Double>)? {
  guard var low = points.first else { return nil }
  var high = low
  for point in points.dropFirst() { low = simd_min(low, point); high = simd_max(high, point) }
  return (low, high)
}

/// P3-2l F1: the preview camera's elevation above the horizontal plane through the orbit target stays within these
/// bounds (degrees), so the home is never seen from below nor flipped over the top.
let homeCapturePreviewMinElevationDegrees = 10.0
let homeCapturePreviewMaxElevationDegrees = 85.0

/// Moves `eye` about `target` on the vertical plane through both so the elevation of `eye - target` lies within
/// [`min`, `max`] degrees. Distance and azimuth are kept; an `eye` already in range (or a non-finite or zero-length
/// offset) is returned unchanged. Straight above or below has no azimuth: the +z side is used.
func homeCapturePreviewClampElevation(eye: SIMD3<Double>, target: SIMD3<Double>,
                                      min lowDegrees: Double = homeCapturePreviewMinElevationDegrees,
                                      max highDegrees: Double = homeCapturePreviewMaxElevationDegrees) -> SIMD3<Double> {
  let offset = eye - target
  let distance = simd_length(offset)
  guard offset.x.isFinite, offset.y.isFinite, offset.z.isFinite, distance.isFinite, distance > 1e-9,
        lowDegrees <= highDegrees else { return eye }
  let horizontal = (offset.x * offset.x + offset.z * offset.z).squareRoot()
  let elevation = atan2(offset.y, horizontal) * 180 / .pi
  // 0.01 degrees of slack: a Float round trip of a clamped eye must not clamp again (no redraw loop).
  if elevation >= lowDegrees - 0.01 && elevation <= highDegrees + 0.01 { return eye }
  let clamped = Swift.min(Swift.max(elevation, lowDegrees), highDegrees) * .pi / 180
  let azimuth = horizontal > 1e-9 ? SIMD2<Double>(offset.x, offset.z) / horizontal : SIMD2<Double>(0, 1)
  let newHorizontal = distance * cos(clamped)
  return target + SIMD3<Double>(azimuth.x * newHorizontal, distance * sin(clamped), azimuth.y * newHorizontal)
}

/// P3-2l F1: two-finger pan moves the orbit target; its height stays between the floor and the top of the shown
/// bounds (x and z are free). A non-finite target is returned unchanged.
func homeCapturePreviewClampTarget(_ target: SIMD3<Double>, floorY: Double, ceilingY: Double) -> SIMD3<Double> {
  guard target.y.isFinite, floorY.isFinite, ceilingY.isFinite, floorY <= ceilingY else { return target }
  // 1e-4 m of slack, for the same reason as the elevation.
  if target.y >= floorY - 1e-4 && target.y <= ceilingY + 1e-4 { return target }
  var result = target
  result.y = Swift.min(Swift.max(target.y, floorY), ceilingY)
  return result
}

private func homeCapturePreviewFinite(_ matrix: simd_double4x4) -> Bool {
  [matrix.columns.0, matrix.columns.1, matrix.columns.2, matrix.columns.3].allSatisfy {
    $0.x.isFinite && $0.y.isFinite && $0.z.isFinite && $0.w.isFinite
  }
}

private func homeCapturePreviewFinite(_ value: SIMD3<Double>) -> Bool {
  value.x.isFinite && value.y.isFinite && value.z.isFinite
}

/// How far either side of a wall the interior test looks (R3); larger than the inset so a wall a few millimetres off
/// the floor polygon's edge still finds its side.
let homeCapturePreviewSideProbe = 0.05

/// Even-odd point-in-polygon on the floor plane (x, z).
func homeCapturePreviewContains(_ polygon: [SIMD3<Double>], x: Double, z: Double) -> Bool {
  guard polygon.count >= 3 else { return false }
  var inside = false
  var j = polygon.count - 1
  for i in polygon.indices {
    let a = polygon[i], b = polygon[j]
    if (a.z > z) != (b.z > z) && x < (b.x - a.x) * (z - a.z) / (b.z - a.z) + a.x { inside.toggle() }
    j = i
  }
  return inside
}

/// R3: a wall-bound surface moves `inset` along its horizontal normal into its own room. The side is the one whose
/// probe point (centre ± probe · normal) lies inside the floor polygon, so inner-corner walls of L-shaped rooms go
/// the right way; when the polygon cannot decide (missing, or both or neither probe inside), the side facing the
/// room's centroid is used.
private func homeCapturePreviewInset(_ surface: HomeCapturePreviewSurface, polygon: [SIMD3<Double>],
                                     centroid: SIMD3<Double>, inset: Double) -> simd_double4x4 {
  guard surface.kind != .object, inset > 0 else { return surface.transform }
  var normal = SIMD3(surface.transform.columns.2.x, 0, surface.transform.columns.2.z)
  let length = simd_length(normal)
  guard length > 1e-6 else { return surface.transform }
  normal /= length
  let centre = SIMD3(surface.transform.columns.3.x, 0, surface.transform.columns.3.z)
  let probe = max(inset, homeCapturePreviewSideProbe)
  let plus = centre + probe * normal, minus = centre - probe * normal
  let plusInside = homeCapturePreviewContains(polygon, x: plus.x, z: plus.z)
  let minusInside = homeCapturePreviewContains(polygon, x: minus.x, z: minus.z)
  let towardPlus: Bool
  if plusInside != minusInside { towardPlus = plusInside }
  else { towardPlus = simd_dot(normal, SIMD3(centroid.x, 0, centroid.z) - centre) >= 0 }
  let shift = (towardPlus ? inset : -inset) * normal
  var moved = surface.transform
  moved.columns.3 += SIMD4(shift.x, 0, shift.z, 0)
  return moved
}

/// R1–R3: every live room's surfaces and floor slab in the home frame.
/// - A placed room uses its layout.json placement; heights are relative to `datumY` (home y = 0 is the datum).
/// - A room without a placement (or every room, while there is no datum) goes to a side strip beyond +X of the
///   placed rooms, its floor at y = 0, with `story` nil.
/// - Over `cap`, the drop order is objects, then doors/windows/openings, then slabs, then walls; inside a kind the
///   latest rooms lose theirs first.
func homeCapturePreviewModel(rooms: [HomeCapturePreviewRoom], placements: [Int: HomeCapturePreviewPlacement],
                             datumY: Double?, cap: Int = homeCapturePreviewCap,
                             inset: Double = homeCapturePreviewInset) -> HomeCapturePreviewModel {
  struct Local { let room: HomeCapturePreviewRoom; let surfaces: [(HomeCapturePreviewSurface, simd_double4x4)]
                 let polygon: [SIMD3<Double>] }
  var locals: [Local] = []
  for room in rooms.sorted(by: { $0.index < $1.index }) {
    let surfaces = room.surfaces.filter { homeCapturePreviewFinite($0.transform) && homeCapturePreviewFinite($0.size) }
    let polygon = room.floorPolygon.filter(homeCapturePreviewFinite)
    let anchors = polygon.count >= 3 ? polygon
      : surfaces.filter { $0.kind == .wall }.map { SIMD3($0.transform.columns.3.x, 0, $0.transform.columns.3.z) }
    let centroid = anchors.isEmpty ? SIMD3<Double>(0, 0, 0) : anchors.reduce(SIMD3<Double>(0, 0, 0), +) / Double(anchors.count)
    let placed = surfaces.map {
      ($0, homeCapturePreviewInset($0, polygon: polygon, centroid: centroid, inset: inset))
    }
    guard !placed.isEmpty || polygon.count >= 3 else { continue }
    locals.append(Local(room: room, surfaces: placed, polygon: polygon))
  }

  var boxes: [HomeCapturePreviewBox] = []
  var slabs: [HomeCapturePreviewSlab] = []
  func emit(_ local: Local, _ transform: simd_double4x4, story: Int?, unplaced: Bool) {
    for (surface, matrix) in local.surfaces {
      boxes.append(HomeCapturePreviewBox(kind: surface.kind, room: local.room.index, story: story, unplaced: unplaced,
                                         transform: transform * matrix, size: surface.size))
    }
    guard local.polygon.count >= 3 else { return }
    let points = local.polygon.map { transform * SIMD4($0.x, $0.y, $0.z, 1) }
    let top = (transform * SIMD4(0, local.room.floorY.isFinite ? local.room.floorY : 0, 0, 1)).y
    slabs.append(HomeCapturePreviewSlab(room: local.room.index, story: story, unplaced: unplaced,
                                        points: points.map { SIMD2($0.x, $0.z) }, y: top))
  }

  var unplaced: [Local] = []
  var stories = Set<Int>()
  for local in locals {
    guard let datumY, datumY.isFinite, let entry = placements[local.room.index] else { unplaced.append(local); continue }
    let fit = entry.placement
    let home = homeCapturePreviewMatrix(RoomRigidFit(yaw: fit.yaw, translationX: fit.translationX,
                                                     translationY: fit.translationY - datumY,
                                                     translationZ: fit.translationZ, rms: fit.rms))
    guard homeCapturePreviewFinite(home) else { unplaced.append(local); continue }
    emit(local, home, story: entry.story, unplaced: false)
    if let story = entry.story { stories.insert(story) }
  }

  // The side strip starts beyond the placed home, centred on its depth (bounds only needed when there is a strip).
  var placedPoints: [SIMD3<Double>] = []
  if !unplaced.isEmpty {
    for box in boxes { placedPoints += homeCapturePreviewCorners(box.transform, box.size) }
    for slab in slabs { placedPoints += slab.points.map { SIMD3($0.x, slab.y, $0.y) } }
  }
  let placedBounds = homeCapturePreviewBounds(placedPoints)
  var cursor = placedBounds.map { $0.max.x + homeCapturePreviewStripGap } ?? 0
  let stripZ = placedBounds.map { ($0.min.z + $0.max.z) / 2 } ?? 0
  for local in unplaced {
    var points: [SIMD3<Double>] = []
    for (surface, matrix) in local.surfaces { points += homeCapturePreviewCorners(matrix, surface.size) }
    points += local.polygon
    guard let extent = homeCapturePreviewBounds(points) else { continue }
    let floor = local.room.floorY.isFinite ? local.room.floorY : extent.min.y
    let shift = homeCapturePreviewTranslation(cursor - extent.min.x, -floor, stripZ - (extent.min.z + extent.max.z) / 2)
    emit(local, shift, story: nil, unplaced: true)
    cursor += (extent.max.x - extent.min.x) + homeCapturePreviewStripSpacing
  }

  // The cap, in drop order: objects, then doors/windows/openings, then slabs, then walls; later rooms first.
  let limit = max(0, cap)
  let total = boxes.count + slabs.count
  if total > limit {
    func tier(_ kind: HomeCapturePreviewKind) -> Int {
      switch kind {
      case .wall: return 0
      case .door, .window, .opening: return 2
      case .object: return 3
      }
    }
    var budget = limit
    func keep<T>(_ items: [T], room: (T) -> Int) -> [T] {
      let ordered = items.enumerated().sorted { (room($0.element), $0.offset) < (room($1.element), $1.offset) }
      let taken = ordered.prefix(budget).sorted { $0.offset < $1.offset }.map(\.element)
      budget -= taken.count
      return taken
    }
    let walls = keep(boxes.filter { tier($0.kind) == 0 }) { $0.room }
    slabs = keep(slabs) { $0.room }
    let openings = keep(boxes.filter { tier($0.kind) == 2 }) { $0.room }
    let objects = keep(boxes.filter { tier($0.kind) == 3 }) { $0.room }
    boxes = walls + openings + objects
  }
  return HomeCapturePreviewModel(boxes: boxes, slabs: slabs, rooms: locals.map(\.room.index),
                                 unplacedRooms: unplaced.map(\.room.index), stories: stories.sorted(),
                                 dropped: total - boxes.count - slabs.count)
}
