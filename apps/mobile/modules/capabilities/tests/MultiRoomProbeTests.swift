import Foundation

// Standalone host-side checks for the P3-1 multi-room probe; outside the pod's ios source glob (no XCTest
// target). Synthetic data only; temporary files go to a task-specific /tmp folder, never Application Support.
// Build with -D DEBUG together with CaptureUtilities.swift, MultiRoomProbeMath.swift and MultiRoomProbeStore.swift.

func check(_ condition: Bool, _ message: String, line: Int = #line) {
  if !condition { fatalError("FAIL line \(line): \(message)") }
}
func near(_ a: Double, _ b: Double, _ tolerance: Double = 1e-6) -> Bool { abs(a - b) <= tolerance }
func number(_ value: Any?) -> Double { (value as? Double) ?? Double(value as? Int ?? -999) }

@main
struct MultiRoomProbeTests {
  static func door(_ room: Int, _ id: String, door: Bool = true, at c: ProbeVector,
                   normal: ProbeVector = ProbeVector(0, 0, 1), tangent: ProbeVector? = nil, width: Double = 0.9) -> ProbeDoor {
    let t = tangent ?? ProbeVector(normal.z, 0, -normal.x)
    return ProbeDoor(room: room, identifier: id, isDoor: door, center: c, tangent: t, normal: normal, width: width, height: 2.0)
  }

  static func wall(_ id: String, _ x: Double, _ z: Double, yaw: Double, width: Double = 4) -> RoomWallSnapshot {
    RoomWallSnapshot(identifier: id, x: x, y: 1.25, z: z, yaw: yaw, width: width, height: 2.5, depth: 0)
  }

  /// A 4 x 3 m room centred on (cx, cz), rotated by `rotation` about Y.
  static func room(_ prefix: String, cx: Double = 0, cz: Double = 0, rotation: Double = 0) -> [RoomWallSnapshot] {
    let local: [(Double, Double, Double)] = [(0, -1.5, 0), (0, 1.5, 0), (-2, 0, .pi / 2), (2, 0, .pi / 2)]
    let c = cos(rotation), s = sin(rotation)
    return local.enumerated().map { index, item in
      let (x, z, yaw) = item
      // Positive yaw rotates X toward -Z (RoomRigidFit convention): x' = c x + s z, z' = -s x + c z.
      return wall("\(prefix)\(index)", cx + c * x + s * z, cz - s * x + c * z, yaw: yaw + rotation)
    }
  }

  static func main() throws {
    doorMatching()
    loopClosure()
    mergeMovement()
    accumulator()
    try runFile()
    print("MultiRoomProbeTests: all checks passed")
  }

  static func doorMatching() {
    // Doors of rooms 0 and 1 share a doorway: facing opposite ways (anti-parallel normals are parallel).
    let a = door(0, "a", at: ProbeVector(1, 1, 0))
    let b = door(1, "b", at: ProbeVector(1.05, 1.02, 0.12), normal: ProbeVector(0, 0, -1), width: 0.85)
    // Room 2's door is close to both but farther than the a-b pair: mutual nearest leaves it unmatched.
    let c = door(2, "c", at: ProbeVector(1.3, 1, 0.1))
    var result = matchProbeDoors([a, b, c])
    check(result.pairs.count == 1, "one mutual-nearest pair")
    let pair = result.pairs[0]
    check(pair.a.identifier == "a" && pair.b.identifier == "b", "a pairs with b")
    // a's tangent is (1, 0, -0) for normal +Z: offsets split into tangential, normal and vertical parts.
    check(near(pair.tangential, 0.05) && near(pair.normal, 0.12) && near(pair.vertical, 0.02), "offset split")
    check(near(pair.widthDifference, -0.05), "width difference")
    check(near(pair.angleDegrees, 0, 1e-4), "anti-parallel normals fold to 0 degrees")
    check(result.unmatchedDoors == 1 && result.doorCount == 3, "c unmatched")

    // Door against opening pairs (one room may classify the gap differently); opening-opening never pairs.
    let opening = door(1, "o", door: false, at: ProbeVector(0.1, 1, 0.05))
    result = matchProbeDoors([door(0, "d", at: ProbeVector(0, 1, 0)), opening])
    check(result.pairs.count == 1 && result.unmatchedOpenings == 0, "door-opening pair")
    result = matchProbeDoors([door(0, "o1", door: false, at: ProbeVector(0, 1, 0)), opening])
    check(result.pairs.isEmpty && result.unmatchedOpenings == 2 && result.unmatchedDoors == 0, "opening-opening rejected")

    // Same room never pairs; distance limit is 0.6 m.
    check(matchProbeDoors([door(0, "x", at: ProbeVector(0, 1, 0)), door(0, "y", at: ProbeVector(0.1, 1, 0))]).pairs.isEmpty, "same room")
    check(matchProbeDoors([door(0, "x", at: ProbeVector(0, 1, 0)), door(1, "y", at: ProbeVector(0.61, 1, 0))]).pairs.isEmpty, "too far")
    check(matchProbeDoors([door(0, "x", at: ProbeVector(0, 1, 0)), door(1, "y", at: ProbeVector(0.59, 1, 0))]).pairs.count == 1, "within 0.6 m")

    // Parallel-normal filter: |cos| must exceed 0.9 (about 25.8 degrees).
    func rotated(_ degrees: Double) -> ProbeVector { ProbeVector(sin(degrees * .pi / 180), 0, cos(degrees * .pi / 180)) }
    check(matchProbeDoors([door(0, "x", at: ProbeVector(0, 1, 0)), door(1, "y", at: ProbeVector(0.1, 1, 0), normal: rotated(30))]).pairs.isEmpty, "30 degrees rejected")
    let tilted = matchProbeDoors([door(0, "x", at: ProbeVector(0, 1, 0)), door(1, "y", at: ProbeVector(0.1, 1, 0), normal: rotated(190))])
    check(tilted.pairs.count == 1 && near(tilted.pairs[0].angleDegrees, 10, 1e-6), "190 degrees folds to 10 modulo 180")

    // Non-finite input is ignored, and JSON stays serializable.
    let bad = door(1, "nan", at: ProbeVector(.nan, 1, 0))
    let withBad = matchProbeDoors([a, b, bad])
    check(withBad.pairs.count == 1 && withBad.doorCount == 2, "non-finite ignored")
    check(JSONSerialization.isValidJSONObject(withBad.json), "door JSON valid")
    // Post-merge mode: one door element shared by two structure rooms is skipped and counted, not paired.
    let shared = matchProbeDoors([door(0, "same", at: ProbeVector(0, 1, 0)), door(1, "same", at: ProbeVector(0, 1, 0)),
                                  door(1, "p", at: ProbeVector(3, 1, 0)), door(2, "q", at: ProbeVector(3.1, 1, 0))],
                                 skipSharedIdentifiers: true)
    check(shared.sharedDoors == 1 && shared.pairs.count == 1 && shared.pairs[0].a.identifier == "p"
          && shared.doorCount == 2 && shared.unmatchedDoors == 0, "shared identifiers skipped")
    check(matchProbeDoors([door(0, "same", at: ProbeVector(0, 1, 0)), door(1, "same", at: ProbeVector(0, 1, 0))]).pairs.count == 1,
          "identical identifiers still pair before the merge")
    check((shared.json["sharedDoors"] as? Int) == 1, "sharedDoors reported")
    let json = withBad.json
    check((json["pairs"] as? [[String: Any]])?.first?["tangentialCm"] as? Double == 5, "tangential reported in cm")
  }

  static func loopClosure() {
    let original = room("o")
    // The re-scan lands 3 cm along +Z and 1 degree rotated; identifiers differ.
    let rescan = room("r", cx: 0, cz: 0.03, rotation: 1 * .pi / 180)
    let closure = probeLoopClosure(original: original, rescan: rescan)
    check(closure.walls.count == 4, "all four walls fitted")
    let offsets = closure.walls.map(\.planeOffset).sorted()
    // Walls facing Z move ~3 cm along their normal; walls facing X move ~3.5 cm (rotation lever arm) at most.
    check(offsets.allSatisfy { $0 < 0.06 }, "plane offsets small")
    check(closure.walls.allSatisfy { near($0.yawDegrees, 1, 1e-6) }, "yaw 1 degree")
    guard let fit = closure.fit else { return check(false, "fit exists") }
    // The fit maps the re-scan back onto the original, so it undoes the +1 degree rotation.
    check(near(fit.yaw * 180 / .pi, -1, 1e-6), "rigid fit yaw")
    // Identical identifiers must not short-circuit the geometric match.
    let shuffled = probeLoopClosure(original: original, rescan: room("o", cz: 0.03).reversed())
    check(shuffled.walls.count == 4 && shuffled.walls.allSatisfy { $0.planeOffset < 0.031 }, "nearest parallel fit")
    check(JSONSerialization.isValidJSONObject(closure.json), "loop JSON valid")
    let empty = probeLoopClosure(original: original, rescan: [])
    check(empty.walls.isEmpty && empty.fit == nil && JSONSerialization.isValidJSONObject(empty.json), "empty rescan")
  }

  static func mergeMovement() {
    let living = room("living")
    let bedroom = room("bed", cx: 6, cz: 0)
    // StructureBuilder output in a different order: bedroom with new IDs, rotated 2 degrees about its centre;
    // living keeps its wall IDs and moves 10 cm along X.
    let movedBedroom = room("new", cx: 6, cz: 0, rotation: 2 * .pi / 180)
    let movedLiving = living.map { RoomWallSnapshot(identifier: $0.identifier, x: $0.x + 0.1, y: $0.y, z: $0.z,
                                                    yaw: $0.yaw, width: $0.width, height: $0.height, depth: $0.depth) }
    let result = probeMergeMovement(inputs: [living, bedroom], structure: [movedBedroom, movedLiving])
    check(result.count == 2, "one row per input")
    check(result[0].structureRoom == 1 && result[0].byIdentifier == 4, "living matched by identifier")
    check(near(result[0].translation ?? -1, 0.1, 1e-9) && near(result[0].rotationDegrees ?? -1, 0, 1e-9), "living moved 10 cm")
    check(result[1].structureRoom == 0 && result[1].byIdentifier == 0 && result[1].matchedWalls == 4, "bedroom by nearest walls")
    check(near(result[1].rotationDegrees ?? -1, 2, 1e-6) && (result[1].translation ?? 1) < 1e-6, "bedroom rotated in place")
    // A structure missing a room leaves that input unmatched.
    let missing = probeMergeMovement(inputs: [living, bedroom], structure: [movedLiving])
    check(missing[1].structureRoom == nil && missing[1].translation == nil, "unmatched input")
    check(JSONSerialization.isValidJSONObject(missing.map(\.json)), "merge JSON valid")
  }

  static func accumulator() {
    var acc = MultiRoomSessionAccumulator()
    acc.add(t: 0, room: 0, phase: "scanning", thermal: "nominal", footprint: 100 << 20, available: 900 << 20, tracking: "limited.initializing")
    acc.add(t: 1, room: 0, phase: "scanning", thermal: "nominal", footprint: 300 << 20, available: 700 << 20, tracking: "normal")
    acc.add(t: 2, room: 0, phase: "scanning", thermal: "fair", footprint: 200 << 20, available: 800 << 20, tracking: "limited.relocalizing")
    acc.add(t: 4, room: nil, phase: "between", thermal: "fair", footprint: nil, available: nil, tracking: "notAvailable")
    check(acc.notAvailableSeconds(at: 9.5) == 5.5, "not-available duration")
    // Not-available time from before the current room's scan start (e.g. between rooms) does not count.
    check(acc.notAvailableSeconds(at: 9.5, notBefore: 8) == 1.5, "tracking timer starts at scan start")
    acc.add(t: 10, room: 1, phase: "scanning", thermal: "serious", footprint: 250 << 20, available: 750 << 20, tracking: "normal")
    check(acc.notAvailableSeconds(at: 11) == 0, "reset after recovery")
    acc.finish(at: 12)
    acc.add(t: 13, room: 1, phase: "scanning", thermal: "critical", footprint: 1, available: 1, tracking: "normal")
    check(acc.samples.count == 5, "no samples after finish")
    check(acc.thermalSeconds == ["nominal": 2, "fair": 8, "serious": 2], "thermal time per state")
    check(acc.peakFootprint == 300 << 20 && acc.minAvailable == 700 << 20, "memory extremes")
    check(acc.limitedIntervals.count == 2 && acc.relocalizingIntervals.count == 1 && acc.notAvailableIntervals.count == 1, "intervals")
    check(number(acc.relocalizingIntervals[0]["seconds"]) == 2 && acc.relocalizingIntervals[0]["room"] as? Int == 0, "relocalising timestamped")
    check(JSONSerialization.isValidJSONObject(acc.json) && JSONSerialization.isValidJSONObject(acc.samples), "accumulator JSON valid")
  }

  static func runFile() throws {
    var document = MultiRoomRunDocument(device: "iPhone18,1", osVersion: "27.0", startedAt: "2026-10-29T10:00:00.000Z", mode: "roomBuilder")
    let created = document.json
    check(JSONSerialization.isValidJSONObject(created), "initial document valid")
    check(created["end"] is NSNull && created["version"] as? Int == 1 && created["buildConfig"] as? String == "Debug", "end: null before room 1")
    for key in ["device", "osVersion", "startedAt", "rooms", "samples", "doorResiduals", "loopClosure", "mergeMovement",
                "structure", "structureScaling", "restartGate", "end"] {
      check(created.keys.contains(key), "shape has \(key)")
    }
    // Crash detection from the bytes actually written: end null lists as crashed.
    let data = try JSONSerialization.data(withJSONObject: created, options: [.sortedKeys])
    check(String(decoding: data, as: UTF8.self).contains("\"end\":null"), "end serialized as null")
    let reread = try JSONSerialization.jsonObject(with: data) as! [String: Any]
    check(multiRoomRunListEntry(name: "run-0000000000001.json", json: reread)["endReason"] as? String == "crashed", "crashed")
    check(multiRoomRunListEntry(name: "run-0000000000001.json", json: reread, active: true)["endReason"] as? String == "running", "active run")
    check(multiRoomRunListEntry(name: "run-0000000000001.json", json: [:])["endReason"] as? String == "crashed", "missing end")

    document.rooms = [["name": "salon", "metrics": ["index": 0], "room": ["version": 2]],
                      ["name": NSNull(), "metrics": ["index": 1, "buildError": "internalError"], "room": NSNull()]]
    document.structure = ["ok": true]
    document.session = ["charging": true]
    document.end = ("finished", "2026-10-29T10:30:00.000Z")
    let entry = multiRoomRunListEntry(name: "run-0000000000002.json", json: document.json)
    check(entry["endReason"] as? String == "finished" && entry["rooms"] as? Int == 2 && entry["builtRooms"] as? Int == 1, "summary counts")
    check(entry["endPending"] as? Bool == false, "finished run is not pending")
    var pending = document
    pending.endPending = true
    let pendingJSON = pending.json
    check((pendingJSON["end"] as? [String: Any])?["pending"] as? Bool == true, "end pending written")
    let pendingEntry = multiRoomRunListEntry(name: "run-0000000000002.json", json: pendingJSON)
    check(pendingEntry["endReason"] as? String == "finished" && pendingEntry["endPending"] as? Bool == true,
          "an end-pending run lists with its reason, not as crashed")
    check(entry["structureOk"] as? Bool == true && entry["charging"] as? Bool == true && entry["id"] as? String == "run-0000000000002", "summary flags")

    check(multiRoomRunFileName(epochMillis: 1_791_547_200_000) == "run-1791547200000.json", "file name")
    check(isMultiRoomRunFileName("run-1791547200000.json") && !isMultiRoomRunFileName("run-1.json")
          && !isMultiRoomRunFileName("../run-1791547200000.json") && !isMultiRoomRunFileName("run-1791547200000.json.tmp"), "name filter")

    let folder = URL(fileURLWithPath: "/tmp/keyif-p3-1-store-tests-" + UUID().uuidString, isDirectory: true)
    try MultiRoomProbeStore.prepare(folder)
    defer { try? FileManager.default.removeItem(at: folder) }
    var crashed = MultiRoomRunDocument(device: "d", osVersion: "o", startedAt: "s", mode: "roomBuilder")
    crashed.rooms = [["name": "kitchen", "metrics": [:], "room": NSNull()]]
    _ = try MultiRoomProbeStore.write(crashed.json, name: "run-0000000000001.json", in: folder)
    _ = try MultiRoomProbeStore.write(document.json, name: "run-0000000000002.json", in: folder)
    _ = try MultiRoomProbeStore.write(crashed.json, name: "run-0000000000003.json", in: folder)
    try Data("ignored".utf8).write(to: folder.appendingPathComponent("notes.txt"))
    do { _ = try MultiRoomProbeStore.write([:], name: "../escape.json", in: folder); check(false, "bad name accepted") } catch {}
    MultiRoomProbeStore.setActive("run-0000000000003.json")
    let listed = MultiRoomProbeStore.list(in: folder)
    check(listed.map { $0["id"] as? String ?? "" } == ["run-0000000000003", "run-0000000000002", "run-0000000000001"], "newest first")
    check(listed.map { $0["endReason"] as? String ?? "" } == ["running", "finished", "crashed"], "end reasons")
    check(listed.allSatisfy { ($0["fileUrl"] as? String)?.hasPrefix("file://") == true }, "file URLs")
    check(MultiRoomProbeStore.deleteAll(in: folder) == 0, "delete all")
    let left = try FileManager.default.contentsOfDirectory(atPath: folder.path).sorted()
    check(left == ["notes.txt", "run-0000000000003.json"], "active run and foreign files kept")
    MultiRoomProbeStore.setActive(nil)
    check(MultiRoomProbeStore.list(in: folder).first?["endReason"] as? String == "crashed", "inactive end:null is crashed")
    let excluded = try folder.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup
    check(excluded == true, "excluded from backup")
  }
}
