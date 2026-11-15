import Foundation
import simd

// M9-2 N1 host tests (target `homepipe`): the pure core of the home-capture detector pipeline (RoomCapturePipelineMath.swift). Synthetic data only.
// Not named Home*: the crop guard token-scans every Home* file.

func check(_ condition: Bool, _ message: String = "", line: Int = #line) {
  if !condition { fatalError("FAIL line \(line): \(message)") }
}
func near(_ a: Float, _ b: Float, _ tolerance: Float = 1e-4) -> Bool { abs(a - b) <= tolerance }

/// A mailbox for the join's `dispatch`: the test drains it, so "always async" is observable.
final class DispatchBox {
  var queue: [() -> Void] = []
  func drain() { let work = queue; queue.removeAll(); work.forEach { $0() } }
}

func makeState(_ box: DispatchBox) -> HomeRoomRunState { HomeRoomRunState(dispatch: { box.queue.append($0) }) }

final class Counter { var value = 0 }

func wallHit(_ id: UUID?, _ point: simd_float3) -> SurfaceHit {
  SurfaceHit(kind: .wall, surfaceId: id, worldPoint: point, normal: simd_float3(0, 0, 1), local: simd_float2(0.1, 0.2), distance: 1.5, method: .capturedRoom)
}
func planeHit(_ kind: PlacementSurfaceKind, _ point: simd_float3) -> SurfaceHit {
  SurfaceHit(kind: kind, surfaceId: nil, worldPoint: point, normal: simd_float3(0, kind == .floor ? 1 : -1, 0), local: simd_float2(point.x, point.z), distance: 1, method: .capturedRoom)
}
func manualMark(_ key: String, _ hit: SurfaceHit) -> RoomMark { RoomMark(key: key, hit: hit, position: hit.worldPoint, arDeltaCm: 1.5) }
func detectedMark(_ key: String, _ hit: SurfaceHit, cluster: String = UUID().uuidString) -> RoomMark {
  RoomMark(key: key, hit: hit, position: hit.worldPoint, arDeltaCm: nil, origin: .detected, size: SIMD2(0.5, 0.4), score: 0.9, observations: 7, view: SIMD2(0, 1), clusterId: cluster)
}

@main
struct RoomCapturePipelineTests {
  static func main() throws {
    try startOptions()
    runState()
    identifierLatch()
    marksField()
    rawScan()
    reseatParity()
    print("RoomCapturePipeline tests passed (start options, run state and the always-firing join, marks field bounds, home raw scan, reseat parity)")
  }

  // MARK: Start options

  /// The single-room parsing of `CapabilitiesModule.startCapture` (:381-389), written out, as the reference.
  static func reference(_ options: [String: String]) -> (mode: RoomDetectorMode, classes: Int?, limits: [String: Int], version: String?, markKeys: String?) {
    var mode = RoomDetectorMode(option: options["detector"])
    var classes = mode == .off ? nil : detectorClassesFromJSON(options["detectorClasses"])
    let limits = mode == .off ? [:] : detectorKeyLimitsFromJSON(options["detectorKeyLimits"])
    let version = options["detectorVersion"]
    if let version, !detectorVersionValid(version) { mode = .off; classes = nil }
    var markKeys: String?
    if let json = options["markKeys"], let data = json.data(using: .utf8), data.count <= 65536 { markKeys = json }
    return (mode, classes?.count, limits, version, markKeys)
  }

  static func startOptions() throws {
    let classes = #"[{"cls":"chair","key":"seating.chair","name":"Sandalye","anchors":["FLOOR"],"roomPlanDuplicate":false}]"#
    let limits = #"{"lighting.chandelier":2,"bad key":3,"x":99}"#
    let big = String(repeating: "a", count: 65537), edge = String(repeating: "b", count: 65536)
    let matrix: [[String: String]] = [
      [:], ["detector": "ane"], ["detector": "off"], ["detector": "bogus"], ["detector": "gpu"],
      ["detector": "ane", "detectorClasses": classes, "detectorKeyLimits": limits, "detectorVersion": "v1.2-a"],
      ["detector": "ane", "detectorClasses": classes, "detectorKeyLimits": limits, "detectorVersion": "BAD!"],
      ["detector": "ane", "detectorClasses": classes, "detectorVersion": ""],
      ["detector": "ane", "detectorClasses": "not json", "detectorKeyLimits": "[1]"],
      ["detector": "off", "detectorClasses": classes, "detectorKeyLimits": limits],
      ["detector": "ane", "markKeys": big], ["detector": "ane", "markKeys": edge], ["markKeys": "[]"],
    ]
    for options in matrix {
      let got = roomDetectorStartOptions(options), want = reference(options)
      check(got.mode == want.mode && got.classes?.count == want.classes && got.keyLimits == want.limits
        && got.version == want.version && got.markKeys == want.markKeys, "options \(options.keys.sorted())")
    }
    let parsed = roomDetectorStartOptions(["detector": "ane", "detectorClasses": classes, "detectorKeyLimits": limits, "detectorVersion": "v1.2-a", "markKeys": "[]"])
    check(parsed.mode == .ane && parsed.classes?.count == 1 && parsed.keyLimits == ["lighting.chandelier": 2, "x": 40] && parsed.version == "v1.2-a" && parsed.markKeys == "[]", "ane")
    check(roomDetectorStartOptions([:]).mode == .off && roomDetectorStartOptions(["detector": "ane", "detectorVersion": "BAD!"]).mode == .off, "off and invalid version")
    check(roomDetectorStartOptions(["detector": "ane", "markKeys": big]).markKeys == nil, "oversized mark keys are refused")
    check(roomDetectorStartOptions(["detector": "ane", "markKeys": edge]).markKeys == edge, "64 kB exactly is kept as text, not decoded")
  }

  // MARK: Run state

  static func runState() {
    // Start: idempotent per generation, stale ignored, a newer generation after a closed run opens a fresh one.
    let box = DispatchBox()
    var s = makeState(box)
    check(s.roomStarted(generation: 1) == .create(discardingPrevious: false), "first start")
    check(s.roomStarted(generation: 1) == .repeated && s.roomStarted(generation: 1) == .repeated && s.run?.didStartRepeats == 2, "didStart twice is counted, not a second run")
    check(s.roomStarted(generation: 0) == .ignored, "stale start")
    check(s.endRoom(generation: 0) == false && s.endRoom(generation: 2) == false, "stale or unknown end is ignored")
    check(s.endRoom(generation: 1) && !s.endRoom(generation: 1), "end applies once")
    check(s.roomStarted(generation: 1) == .ignored, "a restart report after the end does not reopen the run")
    check(s.commitRoom(generation: 2) == nil && s.commitRoom(generation: 0) == nil, "commit without a run for the generation is nil")
    let c1 = s.commitRoom(generation: 1)
    check(c1 == HomeRoomCommit(snapshotArrived: false, deadlinePassed: false, didStartRepeats: 2), "commit facts")
    check(s.commitRoom(generation: 1) == nil && !s.discardRoom(generation: 1), "a closed run commits and discards no more")
    check(s.roomStarted(generation: 2) == .create(discardingPrevious: false), "next generation after a close")
    // A newer generation while the old run is still open: the old one is discarded by the state.
    check(s.roomStarted(generation: 3) == .create(discardingPrevious: true) && s.run?.generation == 3, "older open run is discarded")
    check(s.commitRoom(generation: 3) == nil, "an open run (never ended) cannot be committed")
    check(!s.discardRoom(generation: 2) && !s.discardRoom(generation: 4), "discard for another generation is a no-op")
    check(s.discardRoom(generation: 3) && s.run?.phase == .closed, "discard closes")

    // Join on arrival: waits, fires once through the dispatch (not inline), a repeat arrival is dropped.
    var j = makeState(box); box.queue.removeAll()
    let fired = Counter()
    _ = j.roomStarted(generation: 1); _ = j.endRoom(generation: 1)
    j.joinRoom(generation: 1) { fired.value += 1 }
    check(j.joinPending && box.queue.isEmpty && fired.value == 0, "the join waits for the snapshot")
    check(j.snapshotArrived(generation: 1) && !j.joinPending, "arrival is kept and releases the join")
    check(box.queue.count == 1 && fired.value == 0, "the join is dispatched, never run inline")
    box.drain(); check(fired.value == 1, "fired once")
    check(!j.snapshotArrived(generation: 1) && !j.deadlineElapsed(generation: 1), "no second arrival, no deadline after the answer")
    box.drain(); check(fired.value == 1, "still once")
    check(j.commitRoom(generation: 1) == HomeRoomCommit(snapshotArrived: true, deadlinePassed: false, didStartRepeats: 0), "committed with its snapshot")

    // Join after the answer is already known: at once (async).
    var k = makeState(box); box.queue.removeAll(); fired.value = 0
    _ = k.roomStarted(generation: 1); _ = k.endRoom(generation: 1)
    check(k.snapshotArrived(generation: 1), "snapshot before the build ends")
    k.joinRoom(generation: 1) { fired.value += 1 }
    check(box.queue.count == 1 && fired.value == 0, "known answer fires at once, async")
    box.drain(); check(fired.value == 1, "once")

    // The deadline: releases a waiting join, the snapshot after it is dropped, the commit says late.
    var d = makeState(box); box.queue.removeAll(); fired.value = 0
    _ = d.roomStarted(generation: 1); _ = d.endRoom(generation: 1)
    d.joinRoom(generation: 1) { fired.value += 1 }
    check(d.deadlineElapsed(generation: 1), "deadline marks the room late")
    box.drain(); check(fired.value == 1, "deadline fired the join once")
    check(!d.snapshotArrived(generation: 1), "a late arrival after the deadline is dropped")
    box.drain(); check(fired.value == 1, "and does not fire again")
    check(d.commitRoom(generation: 1) == HomeRoomCommit(snapshotArrived: false, deadlinePassed: true, didStartRepeats: 0), "late commit")
    // A join called after the deadline fires at once as late.
    var d2 = makeState(box); box.queue.removeAll(); fired.value = 0
    _ = d2.roomStarted(generation: 1); _ = d2.endRoom(generation: 1)
    check(d2.deadlineElapsed(generation: 1) && !d2.joinPending, "deadline with no join waiting")
    d2.joinRoom(generation: 1) { fired.value += 1 }
    check(box.queue.count == 1); box.drain(); check(fired.value == 1, "join after the deadline fires at once")
    check(d2.commitRoom(generation: 1)?.deadlinePassed == true, "late")

    // No run for the generation (`.didStart` arrived while `.stopping`): the join fires at once, end and commit do nothing.
    var n = makeState(box); box.queue.removeAll(); fired.value = 0
    n.joinRoom(generation: 2) { fired.value += 1 }
    check(box.queue.count == 1 && fired.value == 0, "no run: async at once"); box.drain(); check(fired.value == 1, "no run: fired")
    _ = n.roomStarted(generation: 1); _ = n.endRoom(generation: 1); _ = n.commitRoom(generation: 1)
    n.joinRoom(generation: 2) { fired.value += 1 }  // run is for generation 1, the join asks for 2
    box.drain(); check(fired.value == 2, "another generation: at once")
    check(!n.endRoom(generation: 2) && n.commitRoom(generation: 2) == nil, "end and commit for a generation without a run")

    // Discard while pending fires once; a join after a discard fires at once.
    var x = makeState(box); box.queue.removeAll(); fired.value = 0
    _ = x.roomStarted(generation: 1); _ = x.endRoom(generation: 1)
    x.joinRoom(generation: 1) { fired.value += 1 }
    check(x.discardRoom(generation: 1), "discard closes the waiting run")
    box.drain(); check(fired.value == 1, "discard fired the join once")
    check(!x.snapshotArrived(generation: 1), "an arrival after the discard is dropped"); box.drain(); check(fired.value == 1, "no second fire")
    x.joinRoom(generation: 1) { fired.value += 1 }; box.drain(); check(fired.value == 2, "join after a discard: at once")

    // tearDown while pending fires once, and again is harmless; also without any run.
    var t = makeState(box); box.queue.removeAll(); fired.value = 0
    _ = t.roomStarted(generation: 1); _ = t.endRoom(generation: 1)
    t.joinRoom(generation: 1) { fired.value += 1 }
    t.tearDown(); t.tearDown()
    box.drain(); check(fired.value == 1 && t.run?.phase == .closed, "tearDown fired the join once and closed the run")
    var empty = makeState(box); empty.tearDown(); check(box.queue.isEmpty, "tearDown with nothing open")

    // A second waiter for the same room fires at once; the first still gets exactly one call.
    var w = makeState(box); box.queue.removeAll(); fired.value = 0
    let first = Counter(), second = Counter()
    _ = w.roomStarted(generation: 1); _ = w.endRoom(generation: 1)
    w.joinRoom(generation: 1) { first.value += 1 }
    w.joinRoom(generation: 1) { second.value += 1 }
    box.drain(); check(first.value == 0 && second.value == 1, "the second waiter does not replace the first")
    check(w.snapshotArrived(generation: 1)); box.drain(); check(first.value == 1 && second.value == 1, "each closure exactly once")

    // A newer generation while a join waits: the join fires once (the old room is gone), the new run is clean.
    var r = makeState(box); box.queue.removeAll(); fired.value = 0
    _ = r.roomStarted(generation: 1); _ = r.endRoom(generation: 1)
    r.joinRoom(generation: 1) { fired.value += 1 }
    check(r.roomStarted(generation: 2) == .create(discardingPrevious: true), "restart while a join waits")
    box.drain(); check(fired.value == 1 && !r.joinPending, "the old join fired once")
    check(!r.snapshotArrived(generation: 1) && r.run?.generation == 2 && r.run?.phase == .open, "the old room's snapshot cannot reach the new run")

    // A late room keeps what the host needs: the run stays committable after the deadline (manual marks are reseated by the caller).
    var late = makeState(box); box.queue.removeAll()
    _ = late.roomStarted(generation: 7); _ = late.endRoom(generation: 7); _ = late.deadlineElapsed(generation: 7)
    check(late.commitRoom(generation: 7) != nil, "a late run can still be committed")
  }

  // MARK: Identifier latch (L2) and the deadline without a coordinator run (M2)

  static func identifierLatch() {
    var latch = HomeRoomIdentifierLatch<Int>()
    check(latch.accept(7) && latch.accept(7) && latch.latched == 7 && latch.drops == 0, "first identifier latches")
    check(!latch.accept(3) && !latch.accept(4) && latch.drops == 2, "another room's updates are dropped and counted")
    check(latch.accept(7) && latch.relatches == 0, "the room's own update resets the run of differences")
    // A difference that lasts relatchAfter updates in a row is the real room: the latch moves (the identifier may not be stable inside a run).
    for _ in 0..<(HomeRoomIdentifierLatch<Int>.relatchAfter - 1) { check(!latch.accept(9)) }
    check(latch.accept(9) && latch.latched == 9 && latch.relatches == 1, "sustained difference relatches")
    check(latch.accept(9) && !latch.accept(7), "the old identifier is now the stranger")
    // M2: the state ends a room and arms nothing by itself; the coordinator arms the deadline whenever endRoom returned true, so the deadline alone must release
    // a waiting join (also when the coordinator holds no run), and a later commit or discard of that generation is harmless.
    let box = DispatchBox(); var s = makeState(box); let fired = Counter()
    _ = s.roomStarted(generation: 4)
    check(s.endRoom(generation: 4), "ended")
    s.joinRoom(generation: 4) { fired.value += 1 }
    check(s.deadlineElapsed(generation: 4), "the deadline releases the join with no snapshot and no coordinator run")
    box.drain(); check(fired.value == 1, "fired once")
    check(s.commitRoom(generation: 4)?.deadlinePassed == true && s.commitRoom(generation: 4) == nil && !s.discardRoom(generation: 4), "late commit, then nothing")
    check(!s.deadlineElapsed(generation: 4) && s.roomStarted(generation: 5) == .create(discardingPrevious: false), "next room opens clean")
  }

  // MARK: Marks field

  static func marksField() {
    let wallId = UUID()
    let manual = (0..<5).map { manualMark("textiles.rug\($0)", planeHit(.floor, simd_float3(Float($0), -1.4, 0))) }
    let detected = (0..<70).map { detectedMark("lighting.spot\($0)", planeHit(.ceiling, simd_float3(Float($0) * 0.05, 1.1, 0.5))) }
    // Merge: manual first, the detected share is 60 minus the manual marks.
    let merged = homeRoomMergeMarks(manual: manual, detected: detected)
    check(merged.count == 60 && merged.prefix(5).allSatisfy { $0.origin == .manual } && merged.dropFirst(5).allSatisfy { $0.origin == .detected }, "merge keeps the manual slots")
    check(homeRoomMergeMarks(manual: (0..<40).map { _ in manual[0] }, detected: detected).count == 60, "40 manual + 20 detected")
    check(homeRoomMergeMarks(manual: (0..<61).map { _ in manual[0] }, detected: detected).count == 61, "no detected slot when manual fills the limit")

    // Field shape and bounds.
    let field = homeRoomMarksField(marks: detected + manual, state: .committed, detectorStatus: nil,
      surfaceSuggestions: [["cls": "lamp", "items": [["id": "a", "at": [1.2, 3.4]]]]], rawScanId: "1700000000000-AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE")
    check(field["version"] as? Int == 1 && field["state"] as? String == "committed" && field["detectorStatus"] is NSNull, "header")
    let items = field["items"] as! [[String: Any]]
    check(items.count == 60 && items.prefix(5).allSatisfy { ($0["origin"] as? String) == "manual" } && items.dropFirst(5).allSatisfy { ($0["origin"] as? String) == "detected" }, "manual first, detected share 60 - manual")
    check(field["rawScanId"] as? String == "1700000000000-AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE" && (field["surfaceSuggestions"] as? [[String: Any]])?.count == 1, "raw scan id and lane rows")
    // Only the documented keys; no pose-like member anywhere in the encoded field.
    check(Set(field.keys) == ["version", "state", "detectorStatus", "items", "surfaceSuggestions", "rawScanId"], "field keys")
    let encoded = try! JSONSerialization.data(withJSONObject: field)
    check(encoded.count < homeRoomMarksByteLimit && JSONSerialization.isValidJSONObject(field), "valid and under 64 kB")
    func keys(_ value: Any) -> Set<String> {
      if let d = value as? [String: Any] { return Set(d.keys).union(d.values.flatMap { keys($0) }) }
      if let a = value as? [Any] { return Set(a.flatMap { keys($0) }) }
      return []
    }
    let forbidden: Set<String> = ["poses", "camera", "t", "intrinsics", "cameraTransform", "transform"]
    check(keys(field).isDisjoint(with: forbidden), "no camera pose or timing member")
    // Without lane rows the member is omitted; states and status.
    let failed = homeRoomMarksField(marks: manual, state: .failed, detectorStatus: "MODEL_MISSING", surfaceSuggestions: [], rawScanId: nil)
    check(failed["state"] as? String == "failed" && failed["detectorStatus"] as? String == "MODEL_MISSING" && failed["surfaceSuggestions"] == nil && failed["rawScanId"] is NSNull, "failed")
    check(homeRoomMarksField(marks: [], state: .late, detectorStatus: nil, surfaceSuggestions: [], rawScanId: nil)["state"] as? String == "late", "late")
    // Non-finite marks are dropped, never written.
    var bad = manual[0]; bad.position.x = .nan
    let finite = homeRoomMarksField(marks: [bad, manual[1]], state: .committed, detectorStatus: nil, surfaceSuggestions: [], rawScanId: nil)
    check((finite["items"] as! [Any]).count == 1, "nonfinite dropped")
    // Even a hostile caller (200 marks, 40 manual cap, huge lane rows) gets valid JSON under 64 kB: lane rows go first, then detected rows, then manual rows.
    let hugeRows: [[String: Any]] = [["cls": "x", "items": (0..<4000).map { ["id": "item-\($0)", "at": [Double($0), Double($0)], "note": String(repeating: "z", count: 40)] as [String: Any] }]]
    let huge = homeRoomMarksField(marks: manual + detected + detected, state: .committed, detectorStatus: nil, surfaceSuggestions: hugeRows, rawScanId: nil)
    check(JSONSerialization.isValidJSONObject(huge) && (try! JSONSerialization.data(withJSONObject: huge)).count <= homeRoomMarksByteLimit, "huge input still fits")
    check(huge["surfaceSuggestions"] == nil && (huge["items"] as! [[String: Any]]).count == 60, "lane rows are shed before any mark")
    // A mark with a very long key forces mark shedding: the tail (detected) goes first and the manual head stays.
    let fat = manual.map { m -> RoomMark in RoomMark(key: String(repeating: "k", count: 2000), hit: m.hit, position: m.position, arDeltaCm: 1) }
    let fatDetected = detected.prefix(40).map { m -> RoomMark in RoomMark(key: String(repeating: "d", count: 2000), hit: m.hit, position: m.position, arDeltaCm: nil, origin: .detected, size: m.size, score: m.score, observations: m.observations, view: m.view, clusterId: m.clusterId) }
    let shed = homeRoomMarksField(marks: fat + fatDetected, state: .committed, detectorStatus: nil, surfaceSuggestions: [], rawScanId: nil)
    let shedItems = shed["items"] as! [[String: Any]]
    check((try! JSONSerialization.data(withJSONObject: shed)).count <= homeRoomMarksByteLimit && shedItems.count < 45 && shedItems.count >= 5, "marks shed from the tail until the field fits")
    check(shedItems.prefix(5).allSatisfy { ($0["origin"] as? String) == "manual" }, "the manual marks are the last to go")
    // A wall mark carries its surface id and survives the round trip as JSON text.
    let wallMark = manualMark("textiles.curtain", wallHit(wallId, simd_float3(1, 1, 0)))
    let wall = (homeRoomMarksField(marks: [wallMark], state: .committed, detectorStatus: nil, surfaceSuggestions: [], rawScanId: nil)["items"] as! [[String: Any]])[0]
    check(wall["surfaceId"] as? String == wallId.uuidString && wall["anchor"] as? String == "WALL" && wall["origin"] as? String == "manual", "wall item shape")
  }

  // MARK: Raw scan

  static func rawScan() {
    let marks = [manualMark("textiles.rug", planeHit(.floor, simd_float3(1, -1.4, 0))), detectedMark("lighting.spot", planeHit(.ceiling, simd_float3(0, 1.1, 0)))]
    let scan: [String: Any] = ["version": 2, "walls": [["a": 1]], "session": ["durationSeconds": 12.5]]
    let sessionId = "0198f1a2-3b4c-4d5e-8f60-123456789abc"
    let raw = homeRoomRawScan(scan: scan, marks: marks, laneRows: [["cls": "lamp"]], detector: ["status": NSNull(), "stats": ["n": 1]], sessionId: sessionId, sessionStartedAtMs: 1_790_000_000_000, index: 3, captureKey: "ck")!
    check((raw["walls"] as? [Any])?.count == 1 && raw["version"] as? Int == 2 && (raw["marks"] as? [[String: Any]])?.count == 2, "scan keys and marks")
    check((raw["surfaceSuggestions"] as? [Any])?.count == 1 && raw["detector"] != nil, "lane rows and detector")
    let home = raw["homeCapture"] as! [String: Any]
    check(home["sessionId"] as? String == sessionId && home["index"] as? Int == 3 && home["captureKey"] as? String == "ck" && (home["sessionStartedAtMs"] as? Double) == 1_790_000_000_000, "homeCapture link, session id verbatim")
    check(RoomScanStore.homeRoomIndex(raw) == 3, "the list label reads the index")
    check(RoomScanStore.homeSessionStripDue(raw, beforeEpochMs: 1_790_000_001_000) && !RoomScanStore.homeSessionStripDue(raw, beforeEpochMs: 1_789_999_999_999), "the session start decides the strip")
    // An invalid detector block is removed first, never the scan; an empty lane list adds no member.
    let corrupt = homeRoomRawScan(scan: scan, marks: marks, laneRows: [], detector: ["bad": Double.nan], sessionId: sessionId, sessionStartedAtMs: 1, index: 0, captureKey: "ck")!
    check(corrupt["detector"] == nil && corrupt["surfaceSuggestions"] == nil && corrupt["homeCapture"] != nil && (corrupt["marks"] as? [Any])?.count == 2, "invalid detector block dropped, scan kept")
    check(homeRoomRawScan(scan: ["bad": Double.nan], marks: [], laneRows: [], detector: nil, sessionId: sessionId, sessionStartedAtMs: 1, index: 0, captureKey: "ck") == nil, "an invalid scan is refused")
    // No detector (a failed or late room): the key is absent here; the caller decides what block to pass.
    check(homeRoomRawScan(scan: scan, marks: [], laneRows: [], detector: nil, sessionId: sessionId, sessionStartedAtMs: 1, index: 0, captureKey: "ck")!["detector"] == nil, "no detector")
  }

  // MARK: Reseat

  /// `RoomCaptureHost.reseatMarks` copied literally (without its DEBUG log), as the reference for the pure function.
  static func hostReseat(_ input: [RoomMark], liveWalls: [RoomWallSnapshot], snapshot: PlacementRoom) -> [RoomMark] {
    var marks = input
    let matches = matchRoomWalls(live: liveWalls, processed: snapshot.walls)
    let fit = fitRoomWalls(matches)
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

  static func reseatParity() {
    // A 5 x 4 m room, floor at -1.4, 2.5 m high; the built room is the live one turned 4 degrees and moved.
    let height = 2.5, y = -1.4 + height / 2
    let ids = (0..<4).map { _ in UUID() }
    let live = [
      RoomWallSnapshot(identifier: ids[0].uuidString, x: 0, y: y, z: -2, yaw: 0, width: 5, height: height, depth: 0.1),
      RoomWallSnapshot(identifier: ids[1].uuidString, x: 0, y: y, z: 2, yaw: 0, width: 5, height: height, depth: 0.1),
      RoomWallSnapshot(identifier: ids[2].uuidString, x: -2.5, y: y, z: 0, yaw: .pi / 2, width: 4, height: height, depth: 0.1),
      RoomWallSnapshot(identifier: ids[3].uuidString, x: 2.5, y: y, z: 0, yaw: .pi / 2, width: 4, height: height, depth: 0.1),
    ]
    let turn = 4.0 * .pi / 180, shift = (x: 0.8, y: 0.05, z: -0.6)
    func moved(_ w: RoomWallSnapshot, id: String) -> RoomWallSnapshot {
      let c = cos(turn), s = sin(turn)
      return RoomWallSnapshot(identifier: id, x: c * w.x + s * w.z + shift.x, y: w.y + shift.y, z: -s * w.x + c * w.z + shift.z, yaw: w.yaw + turn, width: w.width, height: w.height, depth: w.depth)
    }
    let byId = live.map { moved($0, id: $0.identifier) }
    let byGeometry = live.map { moved($0, id: UUID().uuidString) }
    let corners: [simd_float3] = [simd_float3(-2.5, -1.4, -2), simd_float3(2.5, -1.4, -2), simd_float3(2.5, -1.4, 2), simd_float3(-2.5, -1.4, 2)]
    let marks: [RoomMark] = [
      manualMark("textiles.curtain", wallHit(ids[0], simd_float3(1, 0, -2))),
      manualMark("art.frame", wallHit(ids[2], simd_float3(-2.5, 0.2, 0.5))),
      detectedMark("seating.chair", planeHit(.floor, simd_float3(0.5, -1.4, 0.5))),
      detectedMark("lighting.chandelier", planeHit(.ceiling, simd_float3(0, 1.1, 0))),
      manualMark("lighting.spot", planeHit(.ceiling, simd_float3(-1, 1.1, 1))),
      manualMark("textiles.rug", planeHit(.floor, simd_float3(1.2, -1.4, -0.7))),
      // a wall mark whose wall has no live counterpart in the list: no match
      manualMark("art.poster", wallHit(UUID(), simd_float3(9, 0, 9))),
    ]
    var cases: [(String, [RoomWallSnapshot], PlacementRoom)] = []
    cases.append(("by identifier", byId, PlacementRoom(walls: byId, floorCorners: corners.map { c in
      let r = moved(RoomWallSnapshot(identifier: "p", x: Double(c.x), y: Double(c.y), z: Double(c.z), yaw: 0, width: 1, height: 1, depth: 0.1), id: "p")
      return simd_float3(Float(r.x), Float(r.y), Float(r.z)) }, floors: 1)))
    cases.append(("by geometry", byGeometry, PlacementRoom(walls: byGeometry)))
    cases.append(("single wall, no fit", [byId[0]], PlacementRoom(walls: [byId[0]])))
    cases.append(("no processed walls", [], PlacementRoom(walls: [])))
    for (name, processedWalls, snapshot) in cases {
      let want = hostReseat(marks, liveWalls: live, snapshot: snapshot)
      let got = roomReseatMarkPositions(marks, liveWalls: live, processed: snapshot)
      check(want.count == got.count, name)
      for index in want.indices {
        check(want[index].position == got[index].position && want[index].reseated == got[index].reseated && want[index].view == got[index].view, "\(name): mark \(index)")
      }
      _ = processedWalls
    }
    // Sanity on the by-identifier case: a floor mark takes the built floor height and moves with the fit; manual marks keep their key and origin.
    let result = roomReseatMarkPositions(marks, liveWalls: live, processed: cases[0].2)
    check(near(result[5].position.y, cases[0].2.floor) && result[5].reseated && result[5].origin == .manual && result[2].origin == .detected, "floor mark")
    check(near(result[3].position.y, cases[0].2.ceiling) && result[0].reseated && !result[6].reseated, "ceiling mark, matched wall, unmatched wall")
    let turned = result[2].view!, original = marks[2].view!
    check(!near(turned.x, original.x, 1e-3) && near(simd_length(turned), 1, 1e-3), "the detected view direction turns with the fit")
  }
}
