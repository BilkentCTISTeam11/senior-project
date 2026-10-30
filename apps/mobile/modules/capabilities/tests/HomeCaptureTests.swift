import Foundation

// Standalone host-side checks for P3-2b home capture (docs/tasks/mobile/P3-2-multi-room-capture.md §8.1); outside
// the pod's ios source glob (no XCTest target). Synthetic data only; temporary files go to a task-specific /tmp
// folder, never Application Support. Build without -D DEBUG (production sources) together with
// CaptureUtilities.swift, RoomScanStore.swift, HomeCaptureMath.swift and HomeCaptureStore.swift.

func check(_ condition: Bool, _ message: String, line: Int = #line) {
  if !condition { fatalError("FAIL line \(line): \(message)") }
}
func near(_ a: Double, _ b: Double, _ tolerance: Double = 1e-6) -> Bool { abs(a - b) <= tolerance }
func expectError(_ expected: HomeCaptureStoreError, line: Int = #line, _ work: () throws -> Void) {
  do { try work(); fatalError("FAIL line \(line): expected \(expected.code)") }
  catch let error as HomeCaptureStoreError { check(error == expected, "got \(error.code), expected \(expected.code)", line: line) }
  catch { fatalError("FAIL line \(line): unexpected \(error)") }
}

func fit(_ yawDegrees: Double, _ x: Double, _ y: Double, _ z: Double) -> RoomRigidFit {
  RoomRigidFit(yaw: yawDegrees * .pi / 180, translationX: x, translationY: y, translationZ: z, rms: 0)
}

/// A 6 x 4 m room in its own frame (floor at y = -1.4) with one long wall split 1 m + 5 m, so it has no symmetry.
func room(_ prefix: String, width: Double = 6, depth: Double = 4) -> [RoomWallSnapshot] {
  let h = 2.5, y = -1.4 + h / 2
  let items: [(String, Double, Double, Double, Double)] = [
    ("s1", -width / 2 + 0.5, -depth / 2, 0, 1), ("s2", 0.5, -depth / 2, 0, width - 1),
    ("n", 0, depth / 2, 0, width), ("w", -width / 2, 0, .pi / 2, depth), ("e", width / 2, 0, .pi / 2, depth),
  ]
  return items.map { RoomWallSnapshot(identifier: prefix + $0.0, x: $0.1, y: y, z: $0.2, yaw: $0.3, width: $0.4,
                                      height: h, depth: 0) }
}

func renamed(_ walls: [RoomWallSnapshot], _ prefix: String) -> [RoomWallSnapshot] {
  walls.map { RoomWallSnapshot(identifier: prefix + $0.identifier, x: $0.x, y: $0.y, z: $0.z, yaw: $0.yaw,
                               width: $0.width, height: $0.height, depth: $0.depth) }
}

func samePlacement(_ a: RoomRigidFit?, _ b: RoomRigidFit, _ tolerance: Double = 0.001, line: Int = #line) {
  guard let a else { fatalError("FAIL line \(line): no placement") }
  check(near(homeCaptureNormalizedYaw(a.yaw - b.yaw), 0, tolerance), "yaw \(a.yaw) vs \(b.yaw)", line: line)
  check(near(a.translationX, b.translationX, tolerance) && near(a.translationY, b.translationY, tolerance)
        && near(a.translationZ, b.translationZ, tolerance),
        "t (\(a.translationX), \(a.translationY), \(a.translationZ)) vs (\(b.translationX), \(b.translationY), \(b.translationZ))",
        line: line)
}

@main
struct HomeCaptureTests {
  static func main() throws {
    try math()
    try gauge()
    try layoutAnchorAndStories()
    phases()
    try store()
    print("HomeCaptureTests: all checks passed")
  }

  // MARK: - Matching and fit

  static func math() throws {
    // Compose and apply: the sign convention of RoomRigidFit / rotateY (positive yaw turns +X toward -Z).
    let quarter = fit(90, 0, 0, 0)
    let p = homeCaptureApply(quarter, x: 1, y: 0, z: 0)
    check(near(p.x, 0, 1e-12) && near(p.z, -1, 1e-12), "rotateY(+90°) maps +X to -Z")
    let a = fit(30, 1, 0.5, -2), b = fit(-75, 3, 1, 4)
    let composed = homeCaptureCompose(b, a)
    let direct = homeCaptureApply(b, x: homeCaptureApply(a, x: 0.7, y: 0.2, z: -1.1).x,
                                  y: homeCaptureApply(a, x: 0.7, y: 0.2, z: -1.1).y,
                                  z: homeCaptureApply(a, x: 0.7, y: 0.2, z: -1.1).z)
    let viaCompose = homeCaptureApply(composed, x: 0.7, y: 0.2, z: -1.1)
    check(near(direct.x, viaCompose.x, 1e-12) && near(direct.y, viaCompose.y, 1e-12) && near(direct.z, viaCompose.z, 1e-12),
          "compose = apply twice")

    // Identifier path recovers a known psi and t.
    let walls = room("a-")
    let truth = fit(37, 6, -1.5, 3)
    let placed = homeCaptureTransformWalls(walls, truth)
    let fits = homeCaptureFitRooms(rooms: [0: walls], structure: [placed])
    let f = fits[0]!
    check(!f.fallback && f.byIdentifier == 5 && f.structureRoom == 0 && !f.estimated, "identifier path")
    samePlacement(f.fit, truth, 1e-9)
    check(f.fit.rms < 1e-9, "exact rms")

    // A merged structure room (corridor + stairs) still fits both rooms by identifier.
    let b2 = homeCaptureTransformWalls(room("b-", width: 3, depth: 2), fit(0, 5, 0, 0))
    let merged = homeCaptureTransformWalls(walls + b2, truth)
    let mergedFits = homeCaptureFitRooms(rooms: [0: walls, 1: room("b-", width: 3, depth: 2)],
                                         structure: [merged, homeCaptureTransformWalls(room("x-"), fit(0, 40, 0, 0))])
    check(mergedFits.count == 2 && mergedFits[1]?.structureRoom == 0, "merged structure room serves both inputs")
    samePlacement(mergedFits[1]?.fit, homeCaptureCompose(truth, fit(0, 5, 0, 0)), 1e-9)

    // Fallback, accept: fresh identifiers, moved 8 m and turned 4° (inside the 15° window).
    let moved = renamed(homeCaptureTransformWalls(walls, fit(4, 8, 0.2, -3)), "new-")
    let fallback = homeCaptureFitRooms(rooms: [0: walls], structure: [moved])[0]
    check(fallback?.fallback == true && fallback?.byIdentifier == 0 && fallback?.matchedWalls == 5, "fallback accepted")
    check(fallback?.estimated == true, "fallback is estimated")
    samePlacement(fallback?.fit, fit(4, 8, 0.2, -3), 1e-6)

    // Fallback, reject: only 2 walls in the candidate; a deformed candidate (RMS > 0.25 m); nothing at all.
    check(homeCaptureFitRooms(rooms: [0: walls], structure: [Array(moved.prefix(2))]).isEmpty, "fewer than 3 walls")
    let deformed = moved.enumerated().map { i, w in
      RoomWallSnapshot(identifier: w.identifier, x: w.x + (i % 2 == 0 ? 0.6 : -0.6), y: w.y, z: w.z + (i % 3 == 0 ? 0.5 : -0.4),
                       yaw: w.yaw, width: w.width, height: w.height, depth: w.depth)
    }
    check(homeCaptureFitRooms(rooms: [0: walls], structure: [deformed]).isEmpty, "fallback rms > 0.25 rejected")
    check(homeCaptureFitRooms(rooms: [0: walls], structure: []).isEmpty, "no structure: fit null")
    check(homeCaptureFitRooms(rooms: [0: []], structure: [placed]).isEmpty, "no walls: fit null")
    // One identifier match is not enough for a rigid fit; with 2 walls the fallback cannot accept either.
    check(homeCaptureFitRooms(rooms: [0: Array(walls.prefix(1))], structure: [placed]).isEmpty, "one id match: fit null")

    // A fallback candidate already holding an identifier-matched room is not reused.
    let claimed = homeCaptureFitRooms(rooms: [0: walls, 1: renamed(walls, "dup-")], structure: [placed])
    check(claimed.count == 1 && claimed[0] != nil, "claimed structure room is not offered to the fallback")
    print("Home capture matching and fit: OK")
  }

  // MARK: - Frame gauge across runs

  static func gauge() throws {
    // Truth in the home frame (room 0's frame): A identity, B beside it, C one storey up (+2.8 m).
    let wallsA = room("a-"), wallsB = room("b-", width: 4, depth: 3), wallsC = room("c-", width: 5, depth: 5)
    let truthB = fit(-20, 5.5, 0.05, 1.2), truthC = fit(70, 1, 2.8, -0.5)
    let floor: [Int: Double] = [0: -1.4, 1: -1.4, 2: -1.4]
    func structure(_ frame: RoomRigidFit, _ rooms: [(walls: [RoomWallSnapshot], truth: RoomRigidFit)]) -> [[RoomWallSnapshot]] {
      rooms.map { homeCaptureTransformWalls(homeCaptureTransformWalls($0.walls, $0.truth), frame) }
    }
    var layout = HomeCaptureLayout()
    layout.add(0, liveFloorY: [0: -1.4])
    check(layout.anchor == 0 && layout.datumY == -1.4 && layout.revision == 0, "room 1 anchors the home frame")
    layout.add(1, liveFloorY: [0: -1.4, 1: -1.4])
    check(layout.rooms[1]?.placement == nil, "a new room is unplaced until a run fits it")

    // Run 2 in its own frame.
    let run2 = structure(fit(123, -7, 0.4, 11), [(wallsA, homeCaptureIdentity), (wallsB, truthB)])
    check(layout.apply(walls: [0: wallsA, 1: wallsB], structure: run2, structureStories: [0, 0]), "run 2 gauged")
    samePlacement(layout.rooms[0]?.placement, homeCaptureIdentity)
    samePlacement(layout.rooms[1]?.placement, truthB)
    let afterRun2 = layout.rooms[1]!.placement!

    // Run 3 in a different frame, with C added: the same home placements within 1 mm.
    layout.add(2, liveFloorY: floor)
    let run3 = structure(fit(-48, 3, -0.7, -2), [(wallsA, homeCaptureIdentity), (wallsB, truthB), (wallsC, truthC)])
    check(layout.apply(walls: [0: wallsA, 1: wallsB, 2: wallsC], structure: run3, structureStories: [0, 0, 1]), "run 3")
    samePlacement(layout.rooms[1]?.placement, afterRun2)
    samePlacement(layout.rooms[2]?.placement, truthC)
    let afterRun3 = layout.rooms[2]!.placement!
    check(layout.revision == 2, "one revision per run")

    // Run 4: C has fresh identifiers and a far-off shape (fit null) and keeps its run 3 placement.
    let run4 = structure(fit(10, 1, 0, 1), [(wallsA, homeCaptureIdentity), (wallsB, truthB)])
      + [renamed(Array(wallsC.prefix(2)), "zz-")]
    check(layout.apply(walls: [0: wallsA, 1: wallsB, 2: wallsC], structure: run4, structureStories: [0, 0, 1]), "run 4")
    samePlacement(layout.rooms[2]?.placement, afterRun3, 1e-9)
    samePlacement(layout.rooms[1]?.placement, afterRun2)

    // Storey floors relative to the datum; a fitted room's story comes from its structure room.
    let stories = layout.stories(roomFloorY: floor, stairs: [])
    check(stories.count == 1 && stories[0].story == 0 && near(stories[0].floorY, 0.025, 0.001),
          "run 4 has story 0 only: the median of A (0) and B (0.05)")
    let json = layout.json(roomFloorY: floor, stairs: [])
    let rooms = json["rooms"] as! [[String: Any]]
    check(rooms.count == 3 && (rooms[2]["story"] as? Int) == 0, "unfitted room takes the nearest story")
    let c = rooms[2]["placement"] as! [String: Any]
    check(near(c["floorY"] as! Double, 2.8, 0.001), "C floor 2.8 m above the datum")
    check(json["ok"] as? Bool == true && json["datumY"] as? Double == -1.4 && json["anchor"] as? Int == 0, "layout keys")
    check(JSONSerialization.isValidJSONObject(json), "layout serializes")

    // A run that cannot be gauged: placements stay, the layout says why, new rooms stay unplaced.
    layout.add(3, liveFloorY: floor.merging([3: -1.4]) { a, _ in a })
    // Same shape as A, fresh identifiers: A matches only through the centroid fallback, which never anchors G_k.
    let unrelated = [homeCaptureTransformWalls(room("q-"), fit(0, 50, 0, 50))]
    check(homeCaptureFitRooms(rooms: [0: wallsA], structure: unrelated)[0]?.fallback == true, "A by fallback only")
    check(!layout.apply(walls: [0: wallsA, 1: wallsB, 2: wallsC, 3: room("d-")], structure: unrelated,
                        structureStories: [0]), "no shared room: gauge fails")
    check(layout.ok == false && layout.error == "GAUGE_FAILED", "failed layout")
    samePlacement(layout.rooms[2]?.placement, afterRun3, 1e-9)
    check(layout.rooms[3]?.placement == nil, "new room stays unplaced")

    // Estimated rooms are left out of G_k: a stair room whose own fit is poor does not pull the gauge.
    var stairs = HomeCaptureLayout()
    stairs.add(0, liveFloorY: [0: -1.4]); stairs.add(1, liveFloorY: [0: -1.4, 1: -1.4])
    let good = structure(fit(15, 2, 0, 2), [(wallsA, homeCaptureIdentity), (wallsB, truthB)])
    check(stairs.apply(walls: [0: wallsA, 1: wallsB], structure: good, structureStories: [0, 0]), "stairs setup")
    let poorB = homeCaptureTransformWalls(homeCaptureTransformWalls(wallsB, truthB), fit(15, 2, 0, 2)).enumerated().map { i, w in
      RoomWallSnapshot(identifier: w.identifier, x: w.x + (i % 2 == 0 ? 0.5 : -0.5), y: w.y, z: w.z, yaw: w.yaw,
                       width: w.width, height: w.height, depth: w.depth)
    }
    let goodA = homeCaptureTransformWalls(wallsA, fit(15, 2, 0, 2))
    let fitsPoor = homeCaptureFitRooms(rooms: [0: wallsA, 1: wallsB], structure: [goodA, poorB])
    check(fitsPoor[1]?.estimated == true && fitsPoor[0]?.estimated == false, "rms > 0.25 is estimated")
    let g = homeCaptureGauge(walls: [0: wallsA, 1: wallsB], placements: stairs.rooms.compactMapValues(\.placement), fits: fitsPoor)
    check(g?.rooms == [0] && g?.estimated == false, "estimated room left out of the gauge")
    check(stairs.apply(walls: [0: wallsA, 1: wallsB], structure: [goodA, poorB], structureStories: [0, 0]), "apply poor")
    check(stairs.rooms[1]?.estimated == true && stairs.rooms[0]?.estimated == false, "badge flags")
    // Only an estimated room overlaps the earlier placements: the gauge uses it and is estimated.
    let onlyPoor = homeCaptureGauge(walls: [1: wallsB], placements: stairs.rooms.compactMapValues(\.placement),
                                    fits: [1: fitsPoor[1]!])
    check(onlyPoor?.estimated == true, "estimated-only gauge is flagged")
    print("Home capture frame gauge: OK")
  }

  // MARK: - Datum, anchor, storey floors

  static func layoutAnchorAndStories() throws {
    let wallsB = room("b-"), wallsS = room("s-", width: 2, depth: 3), wallsU = room("u-")
    // Room 1 is a stair room; B on its floor; U one storey up; S2 a stairs-only storey further up.
    let truthB = fit(0, 7, 0, 0), truthS = fit(0, 0, 0, 0), truthU = fit(0, 0, 3.0, 0), truthS2 = fit(0, 3, 6.2, 0)
    let floor: [Int: Double] = [0: -1.4, 1: -1.5, 2: -1.4, 3: -1.4]
    var layout = HomeCaptureLayout()
    layout.add(0, liveFloorY: [0: -1.4])
    for index in 1...3 { layout.add(index, liveFloorY: floor) }
    let frame = fit(33, 1, 0, 1)
    let structure = [(wallsS, truthS), (wallsB, truthB), (wallsU, truthU), (renamed(wallsS, "2"), truthS2)].map {
      homeCaptureTransformWalls(homeCaptureTransformWalls($0.0, $0.1), frame)
    }
    check(layout.apply(walls: [0: wallsS, 1: wallsB, 2: wallsU, 3: renamed(wallsS, "2")], structure: structure,
                       structureStories: [0, 0, 1, 2]), "apply")
    // Stairs (0, 3) are excluded from a storey with other rooms; story 2 holds only stairs.
    let stories = layout.stories(roomFloorY: floor, stairs: [0, 3])
    check(stories.count == 3, "three stories")
    check(near(stories[0].floorY, -0.1, 0.001), "story 0 = B's floor (-1.5 + 1.4), the stair room left out")
    check(near(stories[1].floorY, 3.0, 0.001) && near(stories[2].floorY, 6.2, 0.001), "stairs-only story uses its floor")
    check(near(homeCaptureMedian([3, 1, 2, 10])!, 2.5) && homeCaptureMedian([]) == nil, "median")

    // R2: the datum never moves while a placed room remains, even when room 1 is removed.
    layout.remove(0, liveFloorY: [1: -1.5, 2: -1.4, 3: -1.4])
    check(layout.datumY == -1.4 && layout.anchor == 0, "datum fixed after room 1 removal")
    samePlacement(layout.rooms[2]?.placement, truthU)
    // When no placed room remains, the earliest live room re-anchors the home.
    var lone = HomeCaptureLayout()
    lone.add(0, liveFloorY: [0: -1.4])
    lone.add(1, liveFloorY: [0: -1.4, 1: -1.3])
    lone.remove(0, liveFloorY: [1: -1.3])
    check(lone.anchor == 1 && lone.datumY == -1.3, "re-anchored on room 2")
    samePlacement(lone.rooms[1]?.placement, homeCaptureIdentity, 1e-12)
    lone.remove(1, liveFloorY: [:])
    check(lone.rooms.isEmpty && lone.anchor == 1, "empty layout keeps the last anchor id")

    // Chips and pre-selection.
    check(homeCaptureChips.count == 14 && !homeCaptureChips.contains("garden"), "14 chips, no garden (D2)")
    check(homeCaptureChip(forSectionLabels: ["unidentified", "diningRoom", "kitchen"]) == "dining", "first known label")
    check(homeCaptureChip(forSectionLabels: ["unidentified"]) == nil, "no pre-selection")
    print("Home capture datum and storeys: OK")
  }

  // MARK: - Phase machine

  static func phases() {
    var m = HomeCapturePhaseMachine()
    check(m.handle(.begin) == [.runSession(gate: false)] && m.phase == .scanning, "begin")
    check(m.handle(.finishRoom) == [.stopSession, .armStopWatchdog] && m.phase == .stopping, "finish room")
    check(m.handle(.sessionEnded(error: nil)) == [.cancelStopWatchdog, .build] && m.phase == .building, "build")
    check(m.handle(.built(ok: true, code: nil)) == [.roomSaved] && m.phase == .between, "saved")
    check(m.handle(.nextRoom) == [.runSession(gate: true)] && m.gateArmed, "next room arms the gate")
    check(m.handle(.didStart) == [.cancelGate] && !m.gateArmed, "didStartWith cancels the gate")
    // A RoomPlan error on one room: lost, back to between.
    check(m.handle(.sessionEnded(error: "SCENE_TOO_LARGE")) == [.cancelStopWatchdog, .roomLost("SCENE_TOO_LARGE")]
          && m.phase == .between, "error back to between")
    // Restart gate: no didStartWith within 5 s ends the home.
    _ = m.handle(.nextRoom)
    check(m.handle(.restartTimeout) == [.end("restartFailed")] && m.phase == .finishing, "restart gate")
    check(m.handle(.requestEnd("finished", keepRoom: true)).isEmpty, "finishing ignores further ends")

    // Finish home during a build: the room is kept, then the home ends.
    m = HomeCapturePhaseMachine()
    _ = m.handle(.begin); _ = m.handle(.finishRoom); _ = m.handle(.sessionEnded(error: nil))
    check(m.handle(.requestEnd("finished", keepRoom: true)).isEmpty && m.pendingEnd == "finished", "pending end")
    check(m.handle(.built(ok: true, code: nil)) == [.end("finished")], "end after the build")

    // Finish home while scanning: the room is finished and built first.
    m = HomeCapturePhaseMachine()
    _ = m.handle(.begin)
    check(m.handle(.requestEnd("finished", keepRoom: true)) == [.stopSession, .armStopWatchdog] && m.phase == .stopping,
          "Evi bitir finishes the scanned room")
    check(m.handle(.sessionEnded(error: nil)) == [.cancelStopWatchdog, .build], "then builds it")
    check(m.handle(.built(ok: false, code: "BUILD_FAILED")) == [.end("finished")], "a failed build still ends")

    // Background during stopping: the stopped room is kept; background while scanning discards it.
    m = HomeCapturePhaseMachine()
    _ = m.handle(.begin); _ = m.handle(.finishRoom)
    check(m.handle(.requestEnd("background", keepRoom: false)).isEmpty && m.pendingEnd == "background", "bg stopping")
    check(m.handle(.stopWatchdog) == [.end("background")], "watchdog ends a stuck stop")
    m = HomeCapturePhaseMachine()
    _ = m.handle(.begin)
    check(m.handle(.requestEnd("background", keepRoom: false)) == [.end("background")], "bg scanning discards")

    // Thermal critical is an automatic "Evi bitir"; RoomPlan's deviceTooHot ends the home.
    m = HomeCapturePhaseMachine()
    _ = m.handle(.begin)
    check(m.handle(.requestEnd("thermal", keepRoom: true)) == [.stopSession, .armStopWatchdog], "thermal critical")
    check(m.handle(.sessionEnded(error: "TOO_HOT")) == [.cancelStopWatchdog, .end("deviceTooHot")], "deviceTooHot")

    // An unexpected stop while scanning, a lost didEndWith, an end before start.
    m = HomeCapturePhaseMachine()
    _ = m.handle(.begin)
    check(m.handle(.sessionEnded(error: nil)) == [.cancelStopWatchdog, .roomLost("INTERRUPTED")], "unexpected stop")
    _ = m.handle(.nextRoom); _ = m.handle(.didStart); _ = m.handle(.finishRoom)
    check(m.handle(.stopWatchdog) == [.roomLost("INTERRUPTED")] && m.phase == .between, "watchdog without end")
    check(m.handle(.requestEnd("finished", keepRoom: true)) == [.end("finished")], "end from between")
    var fresh = HomeCapturePhaseMachine()
    check(fresh.handle(.requestEnd("background", keepRoom: false)) == [.fail("INTERRUPTED")] && fresh.phase == .closed,
          "end before start")
    check(fresh.handle(.begin).isEmpty, "closed stays closed")

    // Generation token (iOS review 6): a late didEndWith of the previous session never ends the next room.
    m = HomeCapturePhaseMachine()
    _ = m.handle(.begin); _ = m.handle(.didStart); _ = m.handle(.finishRoom)
    _ = m.handle(.stopWatchdog) // gave up on room 1's end
    _ = m.handle(.nextRoom); _ = m.handle(.didStart)
    check(m.handle(.sessionEnded(error: nil)).isEmpty && m.phase == .scanning && !m.abandonedEnd, "abandoned end dropped")
    check(m.handle(.sessionEnded(error: "SCENE_TOO_LARGE")) == [.cancelStopWatchdog, .roomLost("SCENE_TOO_LARGE")],
          "the next real end counts")
    _ = m.handle(.nextRoom) // generation 3, no didStartWith yet
    check(m.handle(.sessionEnded(error: nil)).isEmpty && m.phase == .scanning && m.gateArmed, "end before didStart dropped")
    check(m.handle(.restartTimeout) == [.end("restartFailed")], "the restart gate still ends a dead restart")
    // Re-review A: the abandoned-end flag clears ~2 s after the next room's didStartWith, so a real mid-scan error
    // of that room is not dropped.
    m = HomeCapturePhaseMachine()
    _ = m.handle(.begin); _ = m.handle(.didStart); _ = m.handle(.finishRoom); _ = m.handle(.stopWatchdog)
    _ = m.handle(.nextRoom)
    check(m.handle(.didStart) == [.cancelGate, .armAbandonGrace(generation: 2)], "didStart arms the grace")
    _ = m.handle(.abandonGraceElapsed(generation: 1))
    check(m.abandonedEnd, "a stale grace (older generation) changes nothing")
    _ = m.handle(.abandonGraceElapsed(generation: 2))
    check(!m.abandonedEnd, "grace elapsed clears the flag")
    check(m.handle(.sessionEnded(error: "TRACKING_LOST")) == [.cancelStopWatchdog, .roomLost("TRACKING_LOST")],
          "a real mid-scan error after the grace counts")
    var plain = HomeCapturePhaseMachine()
    _ = plain.handle(.begin)
    check(plain.handle(.didStart).isEmpty, "no grace without an abandoned stop")
    m = HomeCapturePhaseMachine()
    _ = m.handle(.begin)
    check(m.roomGeneration == 1 && m.handle(.sessionEnded(error: "TRACKING_LOST")) == [.cancelStopWatchdog,
          .roomLost("TRACKING_LOST")], "room 1 has no previous session: an early error counts")
    print("Home capture phase machine: OK")
  }

  // MARK: - Store and bridge validation

  static func store() throws {
    let base = URL(fileURLWithPath: "/tmp/keyif-p3-2b-store-tests-" + UUID().uuidString, isDirectory: true)
    defer { try? FileManager.default.removeItem(at: base) }
    let store = HomeCaptureStore(root: base.appendingPathComponent("home-captures", isDirectory: true))
    let owner = "user_1-ABC"
    let session = "0F8FAD5B-D9CB-469F-A165-70867728950E"
    let lower = session.lowercased()

    // Validation helpers.
    check(homeCaptureSessionId(session) == lower && homeCaptureSessionId(lower) == lower, "canonical uuid")
    for bad in ["", "not-a-uuid", "0F8FAD5BD9CB469FA16570867728950E", "../0F8FAD5B-D9CB-469F-A165-70867728950E",
                "0F8FAD5B-D9CB-469F-A165-70867728950E ", "{0F8FAD5B-D9CB-469F-A165-70867728950E}"] {
      check(homeCaptureSessionId(bad) == nil, "bad session id \(bad)")
    }
    for good in ["room-0.json", "room-7.json", "room-999.json", "layout.json", "session.json", "upload.json"] {
      check(isHomeCaptureFileName(good), good)
    }
    for bad in ["room-1000.json", "room-01.json", "room-.json", "../layout.json", "layout.json/..", "Room-1.json",
                "room-\u{0661}.json", "room-1.json\n", "upload.json.bak", "x/upload.json", ".json", "scan.usdz"] {
      check(!isHomeCaptureFileName(bad), "bad name \(bad)")
    }
    check(homeCaptureIndex(3) == 3 && homeCaptureIndex(999) == 999, "index")
    for bad in [-1.0, 1000, 1.5, .nan, .infinity] { check(homeCaptureIndex(bad) == nil, "bad index \(bad)") }
    check(homeCaptureHomeName("  Evim ") == "Evim" && homeCaptureHomeName("") == nil
          && homeCaptureHomeName(String(repeating: "a", count: 81)) == nil && homeCaptureHomeName("a\u{0007}b") == nil,
          "home name")
    expectError(.invalidArgument) { try homeCaptureValidateOwner("../owner") }

    // Session creation; an existing session id is refused.
    expectError(.invalidArgument) { try store.createSession("../x", sessionId: session, homeName: "Evim") }
    expectError(.invalidArgument) { try store.createSession(owner, sessionId: "nope", homeName: "Evim") }
    try store.createSession(owner, sessionId: session, homeName: "Evim")
    expectError(.invalidArgument) { try store.createSession(owner, sessionId: lower, homeName: "Evim") }
    let folder = try store.sessionFolder(owner, sessionId: session)
    check(folder.lastPathComponent == lower, "lowercase folder")
    check(!folder.path.contains(owner), "owner key is hashed")
    let backup = try store.root.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup
    check(backup == true, "root excluded from backup")

    // Room file, chip update, finalisation; reads go through the whitelist.
    let scan: [String: Any] = ["version": 2, "walls": [["identifier": "w"]], "story": 0]
    try store.writeRoom(owner, sessionId: session, index: 0, json: ["version": 1, "index": 0,
      "captureKey": "9b2c1f7e-3d4a-4b5c-8d6e-7f8091a2b3c4", "chip": NSNull(), "final": false, "scan": scan])
    try store.updateRoom(owner, sessionId: session, index: 0, fields: ["chip": "kitchen", "final": true])
    let text = try store.read(owner, sessionId: session, name: "room-0.json")!
    let roomJSON = try JSONSerialization.jsonObject(with: Data(text.utf8)) as! [String: Any]
    check(roomJSON["chip"] as? String == "kitchen" && roomJSON["final"] as? Bool == true && roomJSON["scan"] != nil, "room")
    let leftovers = try FileManager.default.contentsOfDirectory(atPath: folder.path).filter { !isHomeCaptureFileName($0) }
    check(leftovers.isEmpty, "atomic writes leave no temporary files: \(leftovers)")
    check(try store.read(owner, sessionId: session, name: "upload.json") == nil, "absent file reads as nil")
    expectError(.invalidArgument) { _ = try store.read(owner, sessionId: session, name: "../session.json") }
    expectError(.invalidArgument) { _ = try store.read(owner, sessionId: "../x", name: "session.json") }
    expectError(.invalidArgument) { _ = try store.read("bad owner", sessionId: session, name: "session.json") }
    expectError(.notFound) { _ = try store.read(owner, sessionId: UUID().uuidString, name: "session.json") }
    expectError(.notFound) { _ = try store.read("someone_else", sessionId: session, name: "session.json") }

    // Ledger: JS-owned, a JSON object of at most 256 kB.
    try store.writeLedger(owner, sessionId: session, json: "{\"version\":1,\"homeId\":null,\"rooms\":{}}")
    check(try store.read(owner, sessionId: session, name: "upload.json")?.contains("\"version\":1") == true, "ledger read")
    expectError(.invalidArgument) { try store.writeLedger(owner, sessionId: session, json: "[1,2]") }
    expectError(.invalidArgument) { try store.writeLedger(owner, sessionId: session, json: "{oops") }
    let big = "{\"pad\":\"" + String(repeating: "x", count: homeCaptureLedgerLimit) + "\"}"
    expectError(.invalidArgument) { try store.writeLedger(owner, sessionId: session, json: big) }
    expectError(.notFound) { try store.writeLedger(owner, sessionId: UUID().uuidString, json: "{}") }

    // Mark uploaded keeps a tombstone with the ids (R3); bad ids are refused.
    let ids = ["homeId": UUID().uuidString, "roomId": UUID().uuidString, "spaceId": UUID().uuidString]
    expectError(.invalidArgument) { try store.markUploaded(owner, sessionId: session, index: 0, ids: ["homeId": "x"]) }
    expectError(.invalidArgument) {
      try store.markUploaded(owner, sessionId: session, index: 0, ids: ids.merging(["roomId": "../1"]) { _, b in b })
    }
    expectError(.notFound) { try store.markUploaded(owner, sessionId: session, index: 5, ids: ids) }
    try store.markUploaded(owner, sessionId: session, index: 0, ids: ids)
    let tomb = try JSONSerialization.jsonObject(with: Data(try store.read(owner, sessionId: session, name: "room-0.json")!.utf8))
      as! [String: Any]
    check(tomb["scan"] == nil && tomb["uploaded"] as? Bool == true && tomb["captureKey"] as? String != nil
          && tomb["roomId"] as? String == ids["roomId"]!.lowercased() && tomb["homeId"] != nil && tomb["spaceId"] != nil,
          "tombstone")
    try store.updateRoom(owner, sessionId: session, index: 0, fields: ["scan": scan])
    check(try store.read(owner, sessionId: session, name: "room-0.json")?.contains("walls") == false, "tombstone stays")

    // The removed flag drops the scan; a removed tombstone keeps its ids for the server delete.
    try store.writeRoom(owner, sessionId: session, index: 1, json: ["version": 1, "index": 1,
      "captureKey": UUID().uuidString.lowercased(), "chip": "bedroom", "final": false, "scan": scan])
    try store.markRemoved(owner, sessionId: session, index: 1)
    let removed = try JSONSerialization.jsonObject(with: Data(try store.read(owner, sessionId: session, name: "room-1.json")!.utf8))
      as! [String: Any]
    check(removed["removed"] as? Bool == true && removed["scan"] == nil && removed["captureKey"] != nil, "removed")
    try store.markRemoved(owner, sessionId: session, index: 0)
    let removedTomb = try store.read(owner, sessionId: session, name: "room-0.json")!
    check(removedTomb.contains("\"removed\":true") && removedTomb.contains(ids["roomId"]!.lowercased()), "removed tombstone")

    // Layout, end, list.
    try store.writeLayout(owner, sessionId: session, json: ["version": 1, "revision": 3, "ok": true])
    try store.endSession(owner, sessionId: session, reason: "finished")
    let listed = try store.list(owner)
    check(listed.count == 1, "one session")
    let entry = listed[0]
    check(entry["sessionId"] as? String == lower && entry["rooms"] as? Int == 2 && entry["pendingRooms"] as? Int == 0
          && entry["removedRooms"] as? Int == 2 && entry["uploadedRooms"] as? Int == 1 && entry["layoutRevision"] as? Int == 3
          && entry["hasLedger"] as? Bool == true && entry["active"] as? Bool == true, "list entry \(entry)")
    check((entry["end"] as? [String: Any])?["reason"] as? String == "finished", "session end")
    check(try store.list("someone_else").isEmpty, "owners are isolated")

    // The active session cannot be deleted or pruned; after the host lets go it can.
    expectError(.busy) { try store.delete(owner, sessionId: session) }
    let future = Date().addingTimeInterval(20 * 24 * 3600)
    store.prune(now: future)
    check((try? store.sessionFolder(owner, sessionId: session)) != nil, "active session survives retention")
    store.setActive(owner, sessionId: session, false)
    try store.delete(owner, sessionId: session)
    expectError(.notFound) { _ = try store.sessionFolder(owner, sessionId: session) }
    expectError(.notFound) { try store.delete(owner, sessionId: session) }

    // 14-day retention by session.json startedAt (and the future grace).
    let old = UUID().uuidString, recent = UUID().uuidString, ahead = UUID().uuidString
    let now = Date()
    try store.createSession(owner, sessionId: old, homeName: "Old", startedAt: now.addingTimeInterval(-15 * 24 * 3600))
    try store.createSession(owner, sessionId: recent, homeName: "Recent", startedAt: now.addingTimeInterval(-13 * 24 * 3600))
    try store.createSession(owner, sessionId: ahead, homeName: "Ahead", startedAt: now.addingTimeInterval(2 * 24 * 3600))
    for id in [old, recent, ahead] { store.setActive(owner, sessionId: id, false) }
    store.prune(now: now)
    check((try? store.sessionFolder(owner, sessionId: old)) == nil, "15 days old is pruned")
    check((try? store.sessionFolder(owner, sessionId: recent)) != nil, "13 days old is kept")
    check((try? store.sessionFolder(owner, sessionId: ahead)) == nil, "beyond the future grace is pruned")
    // Reads never prune (iOS review 7): an expired session stays readable until list/OnCreate prunes it.
    let stale = UUID().uuidString
    try store.createSession(owner, sessionId: stale, homeName: "Stale", startedAt: now.addingTimeInterval(-20 * 24 * 3600))
    store.setActive(owner, sessionId: stale, false)
    check(try store.read(owner, sessionId: stale, name: "session.json") != nil, "read does not prune")
    _ = try store.list(owner)
    check((try? store.sessionFolder(owner, sessionId: stale)) == nil, "list prunes")

    // Re-review B: interrupt only inside the cutoff.
    check(homeCaptureWithinPurge(startedAt: now, beforeEpochMs: nil), "no cutoff: always")
    check(homeCaptureWithinPurge(startedAt: nil, beforeEpochMs: 1), "not started yet: inside")
    check(homeCaptureWithinPurge(startedAt: Date(timeIntervalSince1970: 10), beforeEpochMs: 10_001), "before cutoff")
    check(!homeCaptureWithinPurge(startedAt: Date(timeIntervalSince1970: 10), beforeEpochMs: 10_000), "at/after cutoff")

    // Withdrawal purge (privacy review P5).
    let s1 = UUID().uuidString, s2 = UUID().uuidString, live = UUID().uuidString
    try store.createSession(owner, sessionId: s1, homeName: "One", startedAt: now.addingTimeInterval(-3 * 24 * 3600))
    try store.createSession(owner, sessionId: s2, homeName: "Two", startedAt: now.addingTimeInterval(-1 * 24 * 3600))
    for id in [s1, s2] { store.setActive(owner, sessionId: id, false) }
    try store.createSession("other_owner", sessionId: s1, homeName: "Other")
    store.setActive("other_owner", sessionId: s1, false)
    expectError(.invalidArgument) { try store.deleteAll(owner, beforeEpochMs: .nan) }
    expectError(.invalidArgument) { try store.deleteAll("../x") }
    try store.deleteAll(owner, beforeEpochMs: now.addingTimeInterval(-2 * 24 * 3600).timeIntervalSince1970 * 1000)
    check((try? store.sessionFolder(owner, sessionId: s1)) == nil && (try? store.sessionFolder(owner, sessionId: s2)) != nil,
          "beforeEpochMs keeps newer sessions")
    try store.createSession(owner, sessionId: live, homeName: "Live") // active: a host is scanning it
    try store.deleteAll(owner)
    check((try? store.sessionFolder(owner, sessionId: s2)) == nil, "deleteAll removes every inactive session")
    check((try? store.sessionFolder(owner, sessionId: live)) != nil, "the active session is not removed under the host")
    store.setActive(owner, sessionId: live, false)
    check((try? store.sessionFolder(owner, sessionId: live)) == nil, "and is deleted when the host releases it")
    check((try? store.sessionFolder("other_owner", sessionId: s1)) != nil, "other owners untouched")
    try store.deleteAll("never_used_owner") // no folder: nothing to do
    // Fails loudly when a folder cannot be removed.
    let locked = UUID().uuidString
    try store.createSession("locked_owner", sessionId: locked, homeName: "Locked")
    store.setActive("locked_owner", sessionId: locked, false)
    let lockedOwner = try store.sessionFolder("locked_owner", sessionId: locked).deletingLastPathComponent()
    try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: lockedOwner.path)
    expectError(.storage) { try store.deleteAll("locked_owner") }
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: lockedOwner.path)
    try store.deleteAll("locked_owner")
    check(HomeCaptureStore.isExpired(0, now: HomeCaptureStore.retentionMillis + 1)
          && !HomeCaptureStore.isExpired(1, now: HomeCaptureStore.retentionMillis), "isExpired bounds")
    print("Home capture store and bridge validation: OK")
  }
}
