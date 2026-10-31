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
    shapeFit()
    cameraInRoom()
    frameVerdict()
    poseAndTransforms()
    residualFrames()
    structureLoopClosure()
    detectorMarks()
    exteriorPreconditions()
    exteriorLiveValues()
    exteriorRecords()
    try fitParity()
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
    // P3-1c: rows carry the signed fit (the Mac script applies it); the existing keys are unchanged.
    let living0 = result[0].json, bed1 = result[1].json
    let fit0 = living0["fit"] as? [String: Any], fit1 = bed1["fit"] as? [String: Any]
    check(number((fit0?["translationCm"] as? [String: Any])?["x"]) == 10 && number(fit0?["yawDegrees"]) == 0, "living fit signed +10 cm x")
    check(near(number(fit1?["yawDegrees"]), 2, 0.01), "bedroom fit signed yaw")
    for key in ["input", "structureRoom", "byIdentifier", "matchedWalls", "translationCm", "rotationDegrees", "rmsCm"] {
      check(living0.keys.contains(key), "merge row keeps \(key)")
    }
    let living10 = room("l2").map { RoomWallSnapshot(identifier: "m" + $0.identifier, x: $0.x - 0.25, y: $0.y, z: $0.z + 0.4,
                                                     yaw: $0.yaw, width: $0.width, height: $0.height, depth: $0.depth) }
    let signed = probeMergeMovement(inputs: [room("l2")], structure: [living10])[0]
    check(near(signed.fit?.translationX ?? 0, -0.25, 1e-9) && near(signed.fit?.translationZ ?? 0, 0.4, 1e-9), "negative components kept")
    let missing = probeMergeMovement(inputs: [living, bedroom], structure: [movedLiving])
    check(missing[1].structureRoom == nil && missing[1].translation == nil, "unmatched input")
    check(missing[1].json["fit"] is NSNull, "unmatched row fit is null")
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
    // P3-1c sample fields: ext (null outside a segment), planes in a segment, battery only when read (every 60 s).
    check(acc.samples[0]["ext"] is NSNull && acc.samples[0]["planes"] == nil && acc.samples[0]["battery"] == nil, "v2 rows plus ext null")
    var ext = MultiRoomSessionAccumulator()
    ext.add(t: 0, room: nil, phase: "exterior", thermal: "fair", footprint: nil, available: nil, tracking: "normal", ext: 1, planes: 12,
            battery: 0.876)
    check(ext.samples[0]["ext"] as? Int == 1 && ext.samples[0]["planes"] as? Int == 12 && number(ext.samples[0]["battery"]) == 0.88,
          "exterior sample fields")
  }

  /// Asymmetric 4 x 3 m room: the -Z wall is split into a 1 m and a 3 m segment, so 180 degrees is not a symmetry.
  static func asymmetricRoom(_ prefix: String, cx: Double = 0, cy: Double = 0, cz: Double = 0, rotation: Double = 0) -> [RoomWallSnapshot] {
    let local: [(Double, Double, Double, Double)] = [(-1.5, -1.5, 0, 1), (0.5, -1.5, 0, 3), (0, 1.5, 0, 4),
                                                     (-2, 0, .pi / 2, 3), (2, 0, .pi / 2, 3)]
    let c = cos(rotation), s = sin(rotation)
    return local.enumerated().map { index, item in
      let (x, z, yaw, width) = item
      return RoomWallSnapshot(identifier: "\(prefix)\(index)", x: cx + c * x + s * z, y: 1.25 + cy, z: cz - s * x + c * z,
                              yaw: yaw + rotation, width: width, height: 2.5, depth: 0)
    }
  }

  static func shapeFit() {
    let reference = asymmetricRoom("ref")
    // Same room in an unrelated frame: rotated 37 degrees, moved (6, -1.5, 3) m, fresh identifiers.
    let rotation = 37 * Double.pi / 180
    let moving = asymmetricRoom("mov", cx: 6, cy: -1.5, cz: 3, rotation: rotation)
    guard let fit = probeShapeFit(reference: reference, moving: moving) else { return check(false, "shape fit exists") }
    check(fit.method == "search" && fit.matched == 5 && !fit.ambiguous, "search fit, all walls")
    check(fit.fit.rms < 0.01, "rms under 1 cm")
    check(probeYawDifferenceDegrees(fit.fit.yaw * 180 / .pi, -37) < 0.1, "yaw recovered")
    let back = probeApplyFit(fit.fit, ProbeVector(6, -1.5 + 1.25, 3))
    check(probeLength(back - ProbeVector(0, 1.25, 0)) < 0.01, "translation recovered")
    check(JSONSerialization.isValidJSONObject(fit.json), "shape JSON valid")
    // Identifier matching is preferred.
    let sameIds = asymmetricRoom("ref", cx: 0.04, rotation: 0.5 * .pi / 180)
    let byId = probeShapeFit(reference: reference, moving: sameIds)
    check(byId?.method == "identifier" && byId?.byIdentifier == 5, "identifier path")
    // A square room is 90-degree symmetric: a perfect fit, flagged ambiguous.
    let square: [RoomWallSnapshot] = [wall("s0", 0, -2, yaw: 0), wall("s1", 0, 2, yaw: 0), wall("s2", -2, 0, yaw: .pi / 2),
                                      wall("s3", 2, 0, yaw: .pi / 2)]
    let squareMoved = square.map { RoomWallSnapshot(identifier: "m" + $0.identifier, x: $0.x + 5, y: $0.y, z: $0.z - 3,
                                                    yaw: $0.yaw, width: $0.width, height: $0.height, depth: $0.depth) }
    let squareFit = probeShapeFit(reference: square, moving: squareMoved)
    check(squareFit?.ambiguous == true && (squareFit?.fit.rms ?? 1) < 1e-6, "square ambiguous")
    // Partial rescan: a 6 x 4 m room with one long wall missing still fits.
    let big: [RoomWallSnapshot] = [wall("b0", 0, -2, yaw: 0, width: 6), wall("b1", 1, 2, yaw: 0, width: 4),
                                   wall("b1b", -2.5, 2, yaw: 0, width: 1), wall("b2", -3, 0, yaw: .pi / 2),
                                   wall("b3", 3, 0, yaw: .pi / 2)]
    let r = 20 * Double.pi / 180, c = cos(r), s = sin(r)
    let partial = big.filter { $0.identifier != "b0" }.map { w in
      RoomWallSnapshot(identifier: "p" + w.identifier, x: 4 + c * w.x + s * w.z, y: w.y, z: -7 - s * w.x + c * w.z,
                       yaw: w.yaw + r, width: w.width, height: w.height, depth: w.depth)
    }
    let partialFit = probeShapeFit(reference: big, moving: partial)
    check(partialFit?.matched == 4 && (partialFit?.fit.rms ?? 1) < 0.01, "partial rescan fits")
    check(probeYawDifferenceDegrees((partialFit?.fit.yaw ?? 0) * 180 / .pi, -20) < 0.1, "partial yaw")
    // Too little input.
    check(probeShapeFit(reference: reference, moving: []) == nil && probeShapeFit(reference: [], moving: moving) == nil
          && probeShapeFit(reference: reference, moving: [moving[0]]) == nil, "empty or single wall")
  }

  static func cameraInRoom() {
    let walls = room("c") // all walls are 4 m wide: endpoints span x and z in [-2, 2]
    let inside = [ProbeVector(0, 1.4, 0), ProbeVector(1, 1.4, 1), ProbeVector(-1.9, 1.4, -1.4), ProbeVector(2.4, 1.4, 0)]
    check(probeCameraInRoom(inside, walls: walls) == 1, "inside with 0.5 m margin")
    let mixed = inside + [ProbeVector(8, 1.4, 0), ProbeVector(0, 1.4, 2.6), ProbeVector(.nan, 0, 0)]
    check(near(probeCameraInRoom(mixed, walls: walls) ?? -1, 4.0 / 6.0), "outside points counted, non-finite dropped")
    check(probeCameraInRoom([ProbeVector(0, 1, 0), ProbeVector(0, 1, 0)], walls: walls) == nil, "fewer than 3 samples")
    check(probeCameraInRoom(inside, walls: []) == nil, "no walls")
    check(probeCameraInRoom(inside, walls: room("far", cx: 10)) == 0, "room elsewhere")
  }

  static func pose(_ x: Double, _ y: Double, _ z: Double, yawDegrees: Double = 0) -> ProbePose {
    // Camera looking along -Z rotated by yaw about Y (heading toward +X at +90).
    let a = yawDegrees * .pi / 180
    let back = ProbeVector(-sin(a), 0, cos(a)) // Z column = -heading
    let right = ProbeVector(cos(a), 0, sin(a))
    return ProbePose(matrix: [right.x, right.y, right.z, 0, 0, 1, 0, 0, back.x, back.y, back.z, 0, x, y, z, 1])!
  }

  static func frameVerdict() {
    let identity = RoomRigidFit(yaw: 0, translationX: 0.02, translationY: 0, translationZ: 0, rms: 0.01)
    let moved = RoomRigidFit(yaw: 0, translationX: 2, translationY: 0, translationZ: 0, rms: 0.01)
    // Continuous world and the camera inside the built room.
    var v = probeFrameVerdict(index: 2, preRun: pose(5, 0.1, 3, yawDegrees: 40), postStart: pose(5.05, 0.1, 3, yawDegrees: 41),
                              liveToBuilt: identity, cameraInBuilt: 0.95, cameraSamples: 30)
    check(v.verdict == "world" && v.continuous == true && v.sessionReset == false && v.builderReframed == false, "world")
    check(near(v.continuityCm ?? -1, 5, 1e-6), "continuity cm")
    // Reset: preRun far from the origin, postStart at the origin heading -Z.
    v = probeFrameVerdict(index: 1, preRun: pose(5, 0.1, 3, yawDegrees: 40), postStart: pose(0.01, 0, 0.02, yawDegrees: 1),
                          liveToBuilt: identity, cameraInBuilt: 0.9, cameraSamples: 30)
    check(v.verdict == "sessionReset" && v.sessionReset == true && v.continuous == false, "sessionReset")
    // Blocker case: ARKit continuous, but the room is in its own frame (camera outside it).
    v = probeFrameVerdict(index: 3, preRun: pose(5, 0.1, 3), postStart: pose(5, 0.1, 3), liveToBuilt: identity,
                          cameraInBuilt: 0.05, cameraSamples: 30)
    check(v.verdict == "roomLocal" && v.builderReframed == false, "roomLocal")
    v = probeFrameVerdict(index: 1, preRun: pose(5, 0.1, 3, yawDegrees: 40), postStart: pose(0, 0, 0),
                          liveToBuilt: moved, cameraInBuilt: 0.1, cameraSamples: 30)
    check(v.verdict == "both" && v.builderReframed == true, "both, builder reframed")
    // Between the thresholds, or missing data: unknown.
    v = probeFrameVerdict(index: 1, preRun: nil, postStart: pose(0, 0, 0), liveToBuilt: nil, cameraInBuilt: 0.9, cameraSamples: 30)
    check(v.verdict == "unknown" && v.continuous == nil && v.builderReframed == nil, "missing preRun")
    v = probeFrameVerdict(index: 1, preRun: pose(5, 0, 3), postStart: pose(5.35, 0, 3), liveToBuilt: nil, cameraInBuilt: 0.9, cameraSamples: 30)
    check(v.verdict == "unknown" && v.continuous == false && v.sessionReset == false, "35 cm is neither")
    v = probeFrameVerdict(index: 2, preRun: pose(5, 0, 3), postStart: pose(5, 0, 3), liveToBuilt: nil, cameraInBuilt: 0.5, cameraSamples: 30)
    check(v.verdict == "unknown" && v.roomInWorld == nil, "camera fraction inconclusive")
    v = probeFrameVerdict(index: 2, preRun: pose(5, 0, 3), postStart: pose(5, 0, 3), liveToBuilt: nil, cameraInBuilt: 1, cameraSamples: 2)
    check(v.verdict == "unknown", "too few camera samples")
    // Room 0 cannot tell a world frame from a room-local one (both centre on its own start): undetermined.
    let room0 = probeFrameVerdict(index: 0, preRun: nil, postStart: pose(0, 0, 0), liveToBuilt: identity, cameraInBuilt: 0.9,
                                  cameraSamples: 10)
    check(room0.verdict == "undetermined" && room0.roomInWorld == true && room0.builderReframed == false, "room 0 undetermined")
    check(probeFrameVerdict(index: 0, preRun: nil, postStart: nil, liveToBuilt: nil, cameraInBuilt: 0.1,
                            cameraSamples: 10).verdict == "undetermined", "room 0 never local")
    check(JSONSerialization.isValidJSONObject(v.json), "verdict JSON valid")
    // P3-1c: room 0 after an exterior segment has a preRun and is judged like any other room.
    var r0 = probeFrameVerdict(index: 0, preRun: pose(3, 0.1, 0, yawDegrees: 40), postStart: pose(0.01, 0, 0.02, yawDegrees: 1),
                               liveToBuilt: identity, cameraInBuilt: 0.9, cameraSamples: 30, hasPreRun: true)
    check(r0.verdict == "sessionReset" && r0.sessionReset == true && near(r0.continuityCm ?? 0, 300, 3), "room 0 3 m shift: sessionReset")
    r0 = probeFrameVerdict(index: 0, preRun: pose(5, 0.1, 3, yawDegrees: 40), postStart: pose(5.02, 0.1, 3, yawDegrees: 40.5),
                           liveToBuilt: identity, cameraInBuilt: 0.95, cameraSamples: 30, hasPreRun: true)
    check(r0.verdict == "world" && r0.continuous == true, "room 0 continuous with the camera in the room: world")
    r0 = probeFrameVerdict(index: 0, preRun: nil, postStart: pose(0, 0, 0), liveToBuilt: identity, cameraInBuilt: 0.9,
                           cameraSamples: 30, hasPreRun: false)
    check(r0.verdict == "undetermined" && r0.continuityCm == nil, "room 0 without a preRun stays undetermined")
    let withRoom0 = probeFrameDiagnosis(["sessionReset", "world"])
    check(withRoom0["sharedFrame"] as? Bool == false && (withRoom0["counts"] as? [String: Int])?["sessionReset"] == 1,
          "a judged room 0 counts towards sharedFrame")
    check(probeFrameDiagnosis(["world", "world"])["sharedFrame"] as? Bool == true, "room 0 world counts")
    let diagnosis = probeFrameDiagnosis(["undetermined", "world", "world"])
    check(diagnosis["sharedFrame"] as? Bool == true && (diagnosis["counts"] as? [String: Int])?["undetermined"] == 1, "shared from rooms >= 1")
    check(probeFrameDiagnosis(["undetermined", "sessionReset"])["sharedFrame"] as? Bool == false, "not shared")
    check(probeFrameDiagnosis(["world", "unknown"])["sharedFrame"] is NSNull && probeFrameDiagnosis([])["sharedFrame"] is NSNull
          && probeFrameDiagnosis(["undetermined"])["sharedFrame"] is NSNull, "undecided")
    check(JSONSerialization.isValidJSONObject(diagnosis), "diagnosis JSON valid")
  }

  static func poseAndTransforms() {
    check(near(pose(0, 0, 0).yawDegrees, 0, 1e-9) && near(pose(0, 0, 0, yawDegrees: 90).yawDegrees, 90, 1e-9)
          && near(pose(0, 0, 0, yawDegrees: -90).yawDegrees, -90, 1e-9), "pose yaw")
    let json = probePoseJSON(pose(1.23456, 1.4, -2, yawDegrees: 30).matrix, extra: ["stale": true])
    check((json?["position"] as? [Double]) == [1.235, 1.4, -2] && json?["stale"] as? Bool == true, "pose rounding")
    check(probePoseJSON([Double](repeating: .nan, count: 16)) == nil && probePoseJSON([1, 2]) == nil, "non-finite pose")
    check(near(probeYawDifferenceDegrees(170, -170), 20, 1e-9), "yaw difference wraps")
    // Hidden transforms: both rooms placed by a pose (forward); the rescan lands 12 cm off.
    let a = 30 * Double.pi / 180
    func m(_ tx: Double, _ tz: Double, _ angle: Double) -> [Double] {
      // Rotation about Y by angle (X toward -Z for positive angle), column-major.
      [cos(angle), 0, -sin(angle), 0, 0, 1, 0, 0, sin(angle), 0, cos(angle), 0, tx, 0, tz, 1]
    }
    let local = asymmetricRoom("h")
    let placed = probeTransformWalls(local, m(3, 4, a))
    check(near(placed[2].x, 3 + sin(a) * 1.5, 1e-9) && near(placed[2].yaw, a, 1e-9), "transform walls")
    let roundTrip = probeTransformWalls(placed, m(3, 4, a), inverse: true)
    check(zip(roundTrip, local).allSatisfy { near($0.x, $1.x, 1e-9) && near($0.z, $1.z, 1e-9) && near($0.yaw, $1.yaw, 1e-9) }, "inverse")
    let rescanLocal = asymmetricRoom("r", cx: 0.12)
    var hidden = probeHiddenFit(original: local, originalTransforms: ["referenceOriginTransform": m(3, 4, a)],
                                rescan: rescanLocal, rescanTransforms: ["referenceOriginTransform": m(3, 4, a)])
    check(hidden?["direction"] as? String == "forward" && number(hidden?["translationAbsCm"]) == 12
          && hidden?["matchedWalls"] as? Int == 5, "hidden fit forward")
    // Transforms stored the other way (world -> room) are recovered with the inverse.
    let worldOriginal = asymmetricRoom("w", cx: 4, cz: -2, rotation: 0.4)
    let worldRescan = asymmetricRoom("v", cx: 4.12, cz: -2, rotation: 0.4)
    let toRoomA = m(-1, 2, -0.7), toRoomB = m(2, -1, 0.3)
    hidden = probeHiddenFit(original: probeTransformWalls(worldOriginal, toRoomA), originalTransforms: ["t": toRoomA],
                            rescan: probeTransformWalls(worldRescan, toRoomB), rescanTransforms: ["t": toRoomB])
    check(hidden?["direction"] as? String == "inverse" && number(hidden?["translationAbsCm"]) == 12, "hidden fit inverse")
    check(probeHiddenFit(original: local, originalTransforms: ["a": m(0, 0, 0)], rescan: rescanLocal,
                         rescanTransforms: ["b": m(0, 0, 0)]) == nil, "no shared key")
    check(JSONSerialization.isValidJSONObject(hidden ?? [:]), "hidden JSON valid")
  }

  static func residualFrames() {
    let a = door(0, "a", at: ProbeVector(1, 1, 0)), b = door(1, "b", at: ProbeVector(1.2, 1, 0.1), normal: ProbeVector(0, 0, -1))
    let far = door(2, "c", at: ProbeVector(5, 1, 0)), farB = door(3, "d", at: ProbeVector(5.4, 1, 0))
    let residuals = matchProbeDoors([a, b, far, farB])
    let pre = probeTagResiduals(residuals, frame: "perRoom", excluded: true)
    check(pre["frame"] as? String == "perRoom" && pre["excluded"] as? Bool == true && pre["tangentialAbsCm"] is NSNull
          && pre["withinTangential35Cm"] is NSNull && (pre["pairs"] as? [[String: Any]])?.count == 2,
          "pre-merge excluded, pairs kept, no summary counts")
    let after = probeTagResiduals(residuals, frame: "structure")
    check(after["frame"] as? String == "structure" && after["optional"] == nil && after["excluded"] == nil
          && after["withinTangential35Cm"] as? Int == 1 && (after["tangentialAbsCm"] as? [String: Any])?["count"] as? Int == 2,
          "after-merge primary")
  }

  static func structureLoopClosure() {
    let living = room("living"), bedroom = room("bed", cx: 6)
    let rescan = room("again")
    // Structure output in one frame: living as is, bedroom, and the rescan 12 cm / 1.5 degrees off living.
    let rescanPlaced = room("again", cx: 0.12, rotation: 1.5 * .pi / 180)
    let value = probeStructureLoopClosure(inputs: [living, bedroom, rescan], structure: [living, bedroom, rescanPlaced],
                                          original: 0, rescan: 2)
    let fit = value["fit"] as? [String: Any]
    check(value["merged"] as? Bool == false && value["matchedWalls"] as? Int == 4, "structure rooms paired")
    check(near(number(fit?["yawDegrees"]), -1.5, 0.01) && number(fit?["rmsCm"]) < 1, "structure loop fit")
    let merged = probeStructureLoopClosure(inputs: [living, bedroom, rescan], structure: [living, bedroom], original: 0, rescan: 2)
    check(merged["merged"] as? Bool == true && merged["fit"] is NSNull, "merged rescan is a valid outcome")
    check(JSONSerialization.isValidJSONObject(value) && JSONSerialization.isValidJSONObject(merged), "structure JSON valid")
  }

  static func detectorMarks() {
    var marks = ProbeDetectorRoomMarks()
    var row = marks.take(seen: 10, inferred: 8, skippedBusy: 2, unplaced: 1, inference: [10, 20, 30, 40])
    check(row["framesSeen"] as? Int == 10 && row["inferred"] as? Int == 8 && number(row["inferenceP95Ms"]) == 40
          && number(row["inferenceP50Ms"]) == 20, "first room")
    row = marks.take(seen: 15, inferred: 12, skippedBusy: 2, unplaced: 1, inference: [10, 20, 30, 40, 50, 60])
    check(row["framesSeen"] as? Int == 5 && row["inferred"] as? Int == 4 && row["skippedBusy"] as? Int == 0
          && number(row["inferenceP95Ms"]) == 60 && number(row["inferenceP50Ms"]) == 50, "second room uses only its slice")
    // After stop() cleared the arrays: clamp, no trap, no latency.
    row = marks.take(seen: 15, inferred: 12, skippedBusy: 2, unplaced: 1, inference: [])
    check(row["inferred"] as? Int == 0 && row["inferenceP95Ms"] is NSNull, "after stop")
    row = marks.take(seen: 16, inferred: 13, skippedBusy: 2, unplaced: 1, inference: [7])
    check(row["inferred"] as? Int == 1 && number(row["inferenceP95Ms"]) == 7, "marks follow the cleared array")
    check(JSONSerialization.isValidJSONObject(row), "marks JSON valid")
  }

  static func exteriorPreconditions() {
    typealias P = ProbeExteriorPrecondition
    // World alignment: no configuration yet (exterior first) or gravity; anything else refused.
    check(probeExteriorPreconditions(alignment: nil, isRunStart: false, battery: 0.9, thermal: "nominal") == .ok, "nil configuration")
    check(probeExteriorPreconditions(alignment: "gravity", isRunStart: false, battery: 0.9, thermal: "nominal") == .ok, "gravity")
    for alignment in ["gravityAndHeading", "camera"] {
      check(probeExteriorPreconditions(alignment: alignment, isRunStart: false, battery: 0.9, thermal: "nominal").refused == "worldAlignment",
            "\(alignment) refused")
    }
    // Run start: battery >= 80 %, thermal nominal or fair.
    check(probeExteriorPreconditions(alignment: nil, isRunStart: true, battery: 0.79, thermal: "nominal").refused == "battery", "79 % at start")
    check(probeExteriorPreconditions(alignment: nil, isRunStart: true, battery: 0.95, thermal: "serious").refused == "thermal", "serious at start")
    check(probeExteriorPreconditions(alignment: nil, isRunStart: true, battery: 0.8, thermal: "fair") == .ok, "80 % fair at start")
    // Later segments: >= 25 %, serious with a warning, critical refused.
    check(probeExteriorPreconditions(alignment: "gravity", isRunStart: false, battery: 0.3, thermal: "serious")
          == P(refused: nil, warning: "thermal"), "30 % serious accepted with a warning")
    check(probeExteriorPreconditions(alignment: "gravity", isRunStart: false, battery: 0.24, thermal: "nominal").refused == "battery", "24 % refused")
    check(probeExteriorPreconditions(alignment: "gravity", isRunStart: false, battery: 0.9, thermal: "critical").refused == "thermal", "critical")
    check(probeExteriorPreconditions(alignment: nil, isRunStart: true, battery: nil, thermal: "nominal") == .ok, "unknown battery does not refuse")
    // An unknown thermal state (a future iOS case) never ends or blocks a later segment; it is not a run-start pass.
    check(probeExteriorPreconditions(alignment: "gravity", isRunStart: false, battery: 0.5, thermal: "unknown") == .ok, "unknown later")
    check(probeExteriorPreconditions(alignment: nil, isRunStart: true, battery: 0.9, thermal: "unknown").refused == "thermal", "unknown at start")
  }

  static func exteriorLiveValues() {
    check(near(probeHorizontalDistance(ProbeVector(0, 5, 0), ProbeVector(3, -2, 4)), 5), "horizontal distance ignores y")
    // 1 m steps at 1 Hz, one 6 m jump in 1 s (excluded and counted), a 3 s gap with a 4 m step (kept).
    let points: [(Double, Double)] = [(0, 0), (1, 1), (2, 2), (3, 8), (4, 9), (7, 13)]
    let samples = points.map { ProbePathSample(t: $0.0, position: ProbeVector($0.1, 1.4, 0)) }
    let path = probePathLength(samples: samples)
    check(near(path.lengthM, 1 + 1 + 1 + 4) && path.jumps == 1, "path length with a 6 m jump excluded")
    check(probePathLength(samples: []).lengthM == 0 && probePathLength(samples: [samples[0]]).jumps == 0, "empty path")
    // Start return: last checkpoint tap against the first, in cm.
    check(near(probeStartReturn(taps: [ProbeVector(1, 0, 1), ProbeVector(9, 0, 9), ProbeVector(1.03, 0, 1.04)]) ?? 0, 5, 1e-9), "start return")
    check(probeStartReturn(taps: [ProbeVector(1, 0, 1)]) == nil, "one tap: no return")
  }

  static func exteriorRecords() {
    func tap(_ id: Int, _ label: String, group: Int, at p: ProbeVector?, repeatOf: Int? = nil) -> ProbeExteriorTap {
      ProbeExteriorTap(id: id, label: label, group: group, side: label == "facadeCorner" ? "street" : nil, target: nil,
                       cladding: nil, t: Double(id), ext: 0, tracking: "normal", rayOrigin: ProbeVector(0, 1.5, 0),
                       rayDirection: ProbeVector(0, 0, -1), hits: p.map { [ProbeExteriorHit(method: "estimatedPlane", point: $0, distance: 2)] } ?? [],
                       point: p, camera: ProbeVector(0, 1.5, 0), cameraYawDegrees: 0, repeatOf: repeatOf,
                       anchorName: p == nil ? nil : "p3c-0000000000001-\(id)")
    }
    var segment = ProbeExteriorSegment(index: 0, startedAt: 2, afterRooms: 0)
    segment.taps = [tap(1, "checkpoint", group: 1, at: ProbeVector(0, 0, 0)), tap(2, "baseline", group: 2, at: ProbeVector(0, 0, -1)),
                    tap(3, "baseline", group: 2, at: ProbeVector(6.004, 0, -1)), tap(4, "baseline", group: 2, at: ProbeVector(0.01, 0, -1), repeatOf: 2),
                    tap(5, "facadeCorner", group: 3, at: ProbeVector(10, 0, 0)), tap(6, "floorLine", group: 4, at: nil),
                    tap(7, "checkpoint", group: 1, at: ProbeVector(0.06, 0, 0.08), repeatOf: 1)]
    segment.taps[4].anchorPoint = ProbeVector(10.03, 0, 0.04)
    check(near(segment.taps[4].anchorShiftCm ?? 0, 5, 1e-9) && segment.taps[5].anchorShiftCm == nil, "anchor shift")
    check(near(segment.lastBaselineM ?? 0, 6.004, 1e-9), "last baseline from the first two non-repeat taps")
    segment.path = [ProbePathSample(t: 0, position: ProbeVector(0, 0, 0)), ProbePathSample(t: 1, position: ProbeVector(3, 0, 4))]
    let live = segment.live
    check(live["taps"] as? Int == 7 && number(live["pathLengthM"]) == 5 && number(live["startReturnCm"]) == 10
          && number(live["lastBaselineM"]) == 6.004, "live values")
    // A repeat refers to the nearest original of its label (D2 after the loop, D4 in a later segment), not the first.
    let originals = [tap(10, "facadeCorner", group: 5, at: ProbeVector(0, 0, 0)), tap(11, "facadeCorner", group: 5, at: ProbeVector(8, 0, 0)),
                     tap(12, "facadeCorner", group: 6, at: ProbeVector(8, 0, 6)), tap(13, "facadeCorner", group: 5, at: ProbeVector(0.1, 0, 0), repeatOf: 10)]
    check(probeExteriorRepeatOriginal(label: "facadeCorner", point: ProbeVector(7.9, 0, 0.2), taps: originals)?.id == 11, "nearest original")
    check(probeExteriorRepeatOriginal(label: "facadeCorner", point: ProbeVector(0.05, 0, 0), taps: originals)?.id == 10, "repeat taps never originals")
    check(probeExteriorRepeatOriginal(label: "floorLine", point: nil, taps: [tap(20, "floorLine", group: 7, at: nil), tap(21, "floorLine", group: 8, at: nil)])?.id == 20,
          "no point: first original")
    check(probeExteriorRepeatOriginal(label: "checkpoint", point: ProbeVector(0, 0, 0), taps: originals) == nil, "no original: not a repeat")
    // Planes: the far one (more than 3 m from every facade tap) is dropped, then the cap keeps the earliest.
    let near1 = ProbeExteriorPlane(index: 0, alignment: "vertical", classification: "wall", center: ProbeVector(10.5, 1, 1),
                                   normal: ProbeVector(1, 0, 0), extent: [3, 2], t: 4)
    var near2 = ProbeExteriorPlane(index: 1, alignment: "horizontal", classification: "floor", center: ProbeVector(12.9, 0, 0),
                                   normal: ProbeVector(0, 1, 0), extent: [2, 2], t: 3)
    let far = ProbeExteriorPlane(index: 2, alignment: "vertical", classification: "none", center: ProbeVector(30, 1, 0),
                                 normal: ProbeVector(0, 0, 1), extent: [5, 3], t: 1)
    check(near1.yawDegrees.map { near($0, 90, 1e-9) } == true && near2.yawDegrees == nil, "normal yaw, none for horizontal")
    near2.update(alignment: "horizontal", classification: "floor", center: ProbeVector(12.9, 0, 0), normal: ProbeVector(0, 1, 0),
                 extent: [2, 2], t: 5)
    check(near2.updates == 1 && near2.lastUpdated == 3, "unchanged poll is not an update")
    near2.update(alignment: "horizontal", classification: "floor", center: ProbeVector(12.9, 0, 0), normal: ProbeVector(0, 1, 0),
                 extent: [2.5, 2], t: 6)
    check(near2.updates == 2 && near2.lastUpdated == 6, "changed poll is an update")
    let facade = [ProbeVector(10, 0, 0)]
    let kept = probeExteriorKeptPlanes([near1, near2, far], facadeTaps: facade)
    check(kept.kept.map(\.index) == [1, 0] && kept.droppedFar == 1 && kept.droppedPlanes == 0, "far plane dropped, earliest first")
    let capped = probeExteriorKeptPlanes([near1, near2, far], facadeTaps: facade, cap: 1)
    check(capped.kept.map(\.index) == [1] && capped.droppedPlanes == 1, "cap")
    check(probeExteriorKeptPlanes([near1], facadeTaps: []).kept.isEmpty, "no facade taps: nothing kept")
    segment.planes = kept.kept
    segment.endedAt = 60; segment.endedBy = "finishExterior"
    let json = segment.json
    check(JSONSerialization.isValidJSONObject(json), "segment JSON valid")
    for key in ["index", "startedAtSeconds", "endedAtSeconds", "endedBy", "afterRooms", "refused", "configSource", "original",
                "applied", "entry", "previewMode", "delegateUnchanged", "overlayDetachFramesAdvance", "tracking", "thermalSeconds",
                "batteryStart", "batteryEnd", "persistMsMax", "live", "taps", "planes", "droppedFar", "droppedPlanes", "anchorsLeft"] {
      check(json.keys.contains(key), "segment has \(key)")
    }
    let tapJSON = (json["taps"] as? [[String: Any]])?[4] ?? [:]
    for key in ["id", "label", "group", "side", "target", "cladding", "t", "tracking", "ray", "hits", "point", "camera",
                "repeatOf", "anchorName", "anchorPoint", "anchorShiftCm", "ext"] {
      check(tapJSON.keys.contains(key), "tap has \(key)")
    }
    check((tapJSON["point"] as? [Double]) == [10, 0, 0] && tapJSON["side"] as? String == "street", "tap values")
    check(((json["taps"] as? [[String: Any]])?[5]["point"]) is NSNull, "far tap keeps the ray only")
    // CON-12: numbers only. No boundary, image, mesh or location keys anywhere in the record.
    let text = String(decoding: try! JSONSerialization.data(withJSONObject: json, options: [.sortedKeys]), as: UTF8.self)
    for forbidden in ["boundary", "vertices", "image", "mesh", "texture", "latitude", "longitude", "gps", "heading\""] {
      check(!text.lowercased().contains(forbidden), "no \(forbidden) in the segment")
    }
    let planeJSON = (json["planes"] as? [[String: Any]])?.first ?? [:]
    check(Set(planeJSON.keys) == ["index", "alignment", "classification", "center", "yawDegrees", "extent", "firstSeen",
                                  "lastUpdated", "updates"], "plane keys")
  }

  /// §8.3 parity: the Swift fit application on the synthetic fixture the Python test also reproduces (to 1 mm).
  static func fitParity() throws {
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let url = root.appendingPathComponent("tools/p3/fixtures/apply_fit_parity.json")
    let fixture = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
    let fitJSON = fixture["fit"] as! [String: Any], t = fitJSON["translationCm"] as! [String: Double]
    let fit = RoomRigidFit(yaw: (fitJSON["yawDegrees"] as! Double) * .pi / 180, translationX: t["x"]! / 100,
                           translationY: t["y"]! / 100, translationZ: t["z"]! / 100, rms: (fitJSON["rmsCm"] as! Double) / 100)
    let walls = (fixture["walls"] as! [[String: Double]]).enumerated().map { index, w in
      RoomWallSnapshot(identifier: "w\(index)", x: w["x"]!, y: w["y"]!, z: w["z"]!, yaw: w["yaw"]!, width: w["width"]!, height: 2.6, depth: 0)
    }
    let expected = fixture["expected"] as! [[String: Double]]
    let moved = probeApplyFitToWalls(fit, walls)
    check(moved.count == expected.count && expected.count >= 4, "parity fixture size")
    for (wall, want) in zip(moved, expected) {
      check(abs(wall.x - want["x"]!) <= 0.001 && abs(wall.y - want["y"]!) <= 0.001 && abs(wall.z - want["z"]!) <= 0.001
            && abs(wall.yaw - want["yaw"]!) <= 1e-6, "fit parity \(wall.identifier)")
    }
    // The fixture's fit is what probeFitJSON writes for that fit (signed, rounded).
    let written = probeFitJSON(fit)
    check(number(written["yawDegrees"]) == fitJSON["yawDegrees"] as? Double
          && (written["translationCm"] as? [String: Double]) == t, "fixture fit round-trips through probeFitJSON")
  }

  static func runFile() throws {
    var document = MultiRoomRunDocument(device: "iPhone18,1", osVersion: "27.0", startedAt: "2026-10-29T10:00:00.000Z", mode: "roomBuilder")
    let created = document.json
    check(JSONSerialization.isValidJSONObject(created), "initial document valid")
    check(created["end"] is NSNull && created["version"] as? Int == 3 && created["buildConfig"] as? String == "Debug", "end: null before room 1")
    for key in ["device", "osVersion", "startedAt", "rooms", "samples", "doorResiduals", "loopClosure", "mergeMovement",
                "structure", "structureScaling", "restartGate", "end", "frameDiagnosis", "doorResidualsPreMerge",
                "structureFit", "detector", "exterior"] {
      check(created.keys.contains(key), "shape has \(key)")
    }
    let exterior = created["exterior"] as? [String: Any]
    check((exterior?["options"] as? [String: String]) == ["startWith": "room", "overlay": "0"]
          && (exterior?["segments"] as? [[String: Any]])?.isEmpty == true, "v3 exterior block, room start by default")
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
    check(entry["version"] as? Int == 3 && entry["sharedFrame"] is NSNull && entry["detector"] as? String == "off"
          && entry["exteriorSegments"] as? Int == 0, "v3 defaults")
    var v3 = document
    v3.exteriorOptions = ["startWith": "exterior", "overlay": "1"]
    var ran = ProbeExteriorSegment(index: 0, startedAt: 1, afterRooms: 0); ran.endedAt = 30; ran.endedBy = "finishExterior"
    var refusedSegment = ProbeExteriorSegment(index: 1, startedAt: 40, afterRooms: 2); refusedSegment.refused = "battery"
    let ran2 = ProbeExteriorSegment(index: 2, startedAt: 50, afterRooms: 2)
    v3.exteriorSegments = [ran.json, refusedSegment.json, ran2.json]
    let v3Data = try JSONSerialization.data(withJSONObject: v3.json, options: [.sortedKeys])
    let v3Entry = multiRoomRunListEntry(name: "run-0000000000005.json",
                                        json: try JSONSerialization.jsonObject(with: v3Data) as! [String: Any])
    check(v3Entry["exteriorSegments"] as? Int == 2 && v3Entry["version"] as? Int == 3, "v3 entry counts segments that ran")
    var v3Crashed = v3; v3Crashed.end = nil
    check(multiRoomRunListEntry(name: "run-0000000000005.json", json: v3Crashed.json)["endReason"] as? String == "crashed",
          "v3 end null is crashed")
    // A version 2 file (P3-1b, no exterior block) keeps its parsing.
    let v2File: [String: Any] = ["version": 2, "startedAt": "2026-10-30T13:17:00.000Z", "mode": "roomBuilder", "rooms": [],
      "frameDiagnosis": ["sharedFrame": false], "detector": ["mode": "ane"], "end": ["reason": "finished", "at": "x"]]
    let v2FileEntry = multiRoomRunListEntry(name: "run-0000000000006.json", json: v2File)
    check(v2FileEntry["version"] as? Int == 2 && v2FileEntry["sharedFrame"] as? Bool == false && v2FileEntry["detector"] as? String == "ane"
          && v2FileEntry["exteriorSegments"] as? Int == 0 && v2FileEntry["endReason"] as? String == "finished", "v2 file entry")
    var v2 = document
    v2.frameDiagnosis = probeFrameDiagnosis(["world", "roomLocal"])
    v2.detector = ["mode": "ane", "status": NSNull()]
    let v2Entry = multiRoomRunListEntry(name: "run-0000000000002.json", json: v2.json)
    check(v2Entry["sharedFrame"] as? Bool == false && v2Entry["detector"] as? String == "ane", "v2 entry")
    // A version 1 file (written by P3-1, no new keys) keeps its v1 parsing.
    let v1: [String: Any] = ["version": 1, "startedAt": "2026-10-30T13:17:00.000Z", "mode": "roomBuilder",
      "rooms": [["name": "salon", "room": ["version": 2]], ["name": "stairs", "room": NSNull()]],
      "structure": ["ok": true], "session": ["charging": false], "doorResiduals": ["pairs": []],
      "mergeMovement": ["doorResidualsAfterMerge": ["optional": true]], "end": ["reason": "finished", "at": "x"]]
    let v1Entry = multiRoomRunListEntry(name: "run-0000000000004.json", json: v1)
    check(v1Entry["version"] as? Int == 1 && v1Entry["sharedFrame"] is NSNull && v1Entry["detector"] as? String == "off"
          && v1Entry["endReason"] as? String == "finished" && v1Entry["rooms"] as? Int == 2 && v1Entry["builtRooms"] as? Int == 1
          && v1Entry["structureOk"] as? Bool == true && v1Entry["exteriorSegments"] as? Int == 0, "v1 entry")
    var v1Crashed = v1; v1Crashed["end"] = NSNull()
    check(multiRoomRunListEntry(name: "run-0000000000004.json", json: v1Crashed)["endReason"] as? String == "crashed", "v1 crashed")
    check(multiRoomRunListEntry(name: "run-0000000000004.json", json: ["rooms": []])["version"] as? Int == 1, "missing version is 1")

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
