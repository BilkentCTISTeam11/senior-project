import Foundation
import CoreGraphics
import QuartzCore
import simd

// M9-1d Part A host tests: the RoomPlan vote board (projection, matching, occlusion, compatibility, conflicts, veto, orphans,
// decision and tiers, live -> processed remap), the detector-mark overlap rule (A1c), the RoomPlan-internal overlap log and
// the bounded JSON of the new raw-scan members. Synthetic numbers only; no frame, pixel or model.
// Build: see tests/run-host-tests.sh.

func check(_ condition: Bool, _ message: String) { if !condition { print("FAIL: " + message); exit(1) } }

func translation(_ x: Float, _ y: Float, _ z: Float, yaw: Float = 0) -> simd_float4x4 {
  var m = simd_float4x4(simd_quatf(angle: yaw, axis: SIMD3(0, 1, 0)))
  m.columns.3 = SIMD4(x, y, z, 1)
  return m
}
func object(_ id: String, _ category: String, at p: SIMD3<Float>, size: SIMD3<Float>, yaw: Float = 0) -> RoomColorObject {
  RoomColorObject(id: id, category: category, transform: translation(p.x, p.y, p.z, yaw: yaw), size: size)
}
let intrinsics = simd_float3x3(columns: (SIMD3(1000, 0, 0), SIMD3(0, 1000, 0), SIMD3(960, 720, 1)))
/// Camera at `from` looking at `to` (ARKit: the camera looks down its own -Z).
func lookAt(_ from: SIMD3<Float>, _ to: SIMD3<Float>) -> simd_float4x4 {
  let forward = simd_normalize(to - from)
  let right = simd_normalize(simd_cross(forward, SIMD3(0, 1, 0)))
  let up = simd_cross(right, forward)
  return simd_float4x4(columns: (SIMD4(right, 0), SIMD4(up, 0), SIMD4(-forward, 0), SIMD4(from, 1)))
}
func camera(_ transform: simd_float4x4 = matrix_identity_float4x4) -> RoomCropCamera {
  RoomCropCamera(transform: transform, intrinsics: intrinsics, resolution: SIMD2(1920, 1440))
}
func uuid(_ n: Int) -> String { String(format: "00000000-0000-0000-0000-%012d", n) }
let storage: Set<String> = ["storage"]

func detection(_ cls: String, _ key: String, _ categories: Set<String>, _ score: Float, _ rect: CGRect) -> RoomVoteDetection {
  RoomVoteDetection(cls: cls, key: key, categories: categories, score: score, rect: rect)
}
func input(_ cam: RoomCropCamera, objects: [RoomColorObject], votes: [RoomVoteDetection] = [], veto: [CGRect] = [],
           openings: [RoomColorObject] = [], walls: [RoomColorWallPlane] = [], t: Double = 0) -> RoomVoteInput {
  RoomVoteInput(t: t, camera: cam, objects: objects, walls: walls, openings: openings, votes: votes, vetoRects: veto)
}
/// Camera positions on a ring around `target`, so every azimuth bin gets visited.
func ring(_ target: SIMD3<Float>, radius: Float = 3, count: Int) -> [RoomCropCamera] {
  (0..<count).map { i in
    let a = Float(i) / Float(count) * 2 * .pi
    return camera(lookAt(target + SIMD3(radius * sin(a), 0.3, radius * cos(a)), target))
  }
}
func f(_ v: Any?) -> Float { (v as? NSNumber)?.floatValue ?? -1 }

@main
struct RoomObjectVoteTests {
  static func main() throws {
    // Projection of a known box: centred, partial view kept, behind-camera and range gates.
    let sofa = object(uuid(1), "storage", at: SIMD3(0, 0, -3), size: SIMD3(1, 1, 1))
    let cam = camera()
    let rect = roomVoteProjectedRect(sofa, camera: cam)!
    // Near face z = -2.5: half-width 1000 * 0.5 / 2.5 = 200 px of 1920; the far face is smaller, so the bound is the near face.
    check(abs(rect.midX - 0.5) < 1e-4 && abs(rect.midY - 0.5) < 1e-4, "projected rect is centred")
    check(abs(rect.width - CGFloat(400.0 / 1920)) < 1e-4 && abs(rect.height - CGFloat(400.0 / 1440)) < 1e-4, "projected rect size is the near face")
    check(roomVoteProjectedRect(object(uuid(2), "storage", at: SIMD3(0, 0, 3), size: SIMD3(1, 1, 1)), camera: cam) == nil, "behind the camera has no rect")
    check(roomVoteProjectedRect(object(uuid(3), "storage", at: SIMD3(0, 0, -7), size: SIMD3(1, 1, 1)), camera: cam) == nil, "beyond 6 m has no rect")
    check(roomVoteProjectedRect(object(uuid(4), "storage", at: SIMD3(0, 0, -0.3), size: SIMD3(0.2, 0.2, 0.2)), camera: cam) == nil, "closer than 0.5 m has no rect")
    // A box half outside the image still yields a clipped rect (a vote needs partial views; the crop geometry would refuse it).
    let half = object(uuid(5), "storage", at: SIMD3(2.3, 0, -3), size: SIMD3(1, 1, 1))
    let halfRect = roomVoteProjectedRect(half, camera: cam)!
    check(halfRect.maxX == 1 && halfRect.minX > 0.7 && halfRect.minX < 0.8, "partial view is clipped, not rejected")
    check(roomVoteProjectedRect(object(uuid(6), "storage", at: SIMD3(-6, 0, -3), size: SIMD3(1, 1, 1)), camera: cam) == nil, "fully outside the image has no rect")
    // 3 of 8 corners behind the camera -> fewer than 6 corners in front -> no rect.
    check(roomVoteProjectedRect(object(uuid(7), "storage", at: SIMD3(0, 0, -0.4), size: SIMD3(1, 1, 1)), camera: camera()) == nil, "straddling the camera plane has no rect")

    // Matching: IoU edge cases and containment.
    let a = CGRect(x: 0, y: 0, width: 1, height: 1)
    check(roomVoteMatch(detection: a, object: a).matched, "identical rects match")
    check(!roomVoteMatch(detection: a, object: CGRect(x: 5, y: 5, width: 1, height: 1)).matched, "disjoint rects do not match")
    // Two 1 x 1 rects offset by 0.5: IoU = 0.5 / 1.5 = 0.333 < 0.35 and containment 0.5 -> no match; offset 0.45 -> IoU 0.55/1.45 = 0.379 -> match.
    check(!roomVoteMatch(detection: a, object: CGRect(x: 0.5, y: 0, width: 1, height: 1)).matched, "IoU 0.333 is below 0.35")
    check(roomVoteMatch(detection: a, object: CGRect(x: 0.45, y: 0, width: 1, height: 1)).matched, "IoU 0.379 matches")
    // Small detection inside a large object: IoU 0.2 but containment 1 and area ratio 0.2 < 0.25 -> no; ratio 0.3 -> match.
    let large = CGRect(x: 0, y: 0, width: 1, height: 1)
    check(!roomVoteMatch(detection: CGRect(x: 0.1, y: 0.1, width: 0.4, height: 0.5), object: large).matched, "area ratio 0.2 is outside [0.25, 4]")
    check(roomVoteMatch(detection: CGRect(x: 0.1, y: 0.1, width: 0.5, height: 0.6), object: large).matched, "containment 1 with ratio 0.3 matches")
    check(roomVoteMatch(detection: CGRect(x: -0.5, y: -0.5, width: 2, height: 2), object: large).matched, "a detection 4x the object's area around it matches by containment")
    check(!roomVoteMatch(detection: CGRect(x: -1, y: -1, width: 3, height: 3), object: large).matched, "area ratio 9 is outside [0.25, 4]")

    // Decision: thresholds and tiers (pure state).
    func state(_ n: Int, weight: Float, bins: Int, score: Float = 0.9, conflictWeight: Float = 0, compatible: Bool = true) -> RoomObjectVoteState {
      var s = RoomObjectVoteState(category: "storage")
      var tally = RoomVoteKeyTally(compatible: compatible)
      tally.n = n; tally.weight = weight; tally.sumScore = score * Float(n); tally.maxScore = score; tally.bins = Set(0..<bins)
      s.tallies["storage.wardrobe"] = tally
      if conflictWeight > 0 { var c = RoomVoteKeyTally(compatible: false); c.n = 4; c.weight = conflictWeight; s.tallies["beds.bed"] = c }
      s.visibleFrames = 10
      return s
    }
    check(roomVoteDecide(state(2, weight: 2, bins: 2)).reason == "n", "n = 2 does not commit")
    check(roomVoteDecide(state(3, weight: 2, bins: 1)).reason == "bins", "one azimuth bin does not commit")
    check(roomVoteDecide(state(3, weight: 2, bins: 2, conflictWeight: 2)).reason == "share", "share 0.5 does not commit (conflicts count in the denominator)")
    check(roomVoteDecide(state(3, weight: 2, bins: 2, score: 0.55)).reason == "score", "mean score 0.55 does not commit")
    let low = roomVoteDecide(state(3, weight: 2, bins: 2))
    check(low.winner?.tier == "low" && low.reason == "committed", "n 3, bins 2 commits as low")
    check(roomVoteDecide(state(5, weight: 4, bins: 3)).winner?.tier == "high", "n 5, bins 3, share 1 is high")
    check(roomVoteDecide(state(5, weight: 4, bins: 2)).winner?.tier == "low", "bins 2 stays low")
    check(roomVoteDecide(state(5, weight: 4, bins: 3, conflictWeight: 2)).winner?.tier == "low", "share 0.667 stays low")
    check(roomVoteDecide(state(5, weight: 4, bins: 3, compatible: false)).reason == "noCompatible", "only conflicting keys never win")
    check(roomVoteDecide(RoomObjectVoteState(category: "storage")).reason == "notVisible", "no votes, never visible")
    var seen = RoomObjectVoteState(category: "storage"); seen.visibleFrames = 4
    check(roomVoteDecide(seen).reason == "noSupport", "visible but no votes is noSupport")

    // Board: wardrobe detections around a RoomPlan storage box, from a ring of viewpoints.
    let target = SIMD3<Float>(0, 0, -3)
    let box = object(uuid(10), "storage", at: target, size: SIMD3(1, 1.8, 0.6))
    var board = RoomObjectVoteBoard()
    let cams = ring(target, count: 16)
    for (i, c) in cams.enumerated() {
      let r = roomVoteProjectedRect(box, camera: c)!
      board.process(input(c, objects: [box], votes: [detection("wardrobe", "storage.wardrobe", storage, 0.9, r)], t: Double(i)))
    }
    let rows = board.rows(final: [box])
    let row = rows[0]
    check(rows.count == 1 && row["liveId"] as? String == uuid(10) && row["category"] as? String == "storage", "one row for the object")
    check((row["winner"] as? [String: Any])?["key"] as? String == "storage.wardrobe" && (row["winner"] as? [String: Any])?["tier"] as? String == "high", "wardrobe wins as high: \(row)")
    check((row["frames"] as? Int) == 16 && (row["visibleFrames"] as? Int) == 16 && (row["bins"] as? Int ?? 0) >= 3, "frames, visible frames, bins")
    check(board.stats.orphanFrames == 0 && board.stats.vetoed == 0 && board.stats.conflicts == 0, "no orphans, vetoes or conflicts")

    // One detection votes for one object: two boxes side by side, the detection sits on the better overlap.
    let left = object(uuid(11), "storage", at: SIMD3(-0.9, 0, -3), size: SIMD3(1, 1.8, 0.6))
    let right = object(uuid(12), "storage", at: SIMD3(0.4, 0, -3), size: SIMD3(1, 1.8, 0.6))
    var two = RoomObjectVoteBoard()
    let c0 = camera()
    let rightRect = roomVoteProjectedRect(right, camera: c0)!
    two.process(input(c0, objects: [left, right], votes: [detection("wardrobe", "storage.wardrobe", storage, 0.9, rightRect)]))
    let twoRows = two.rows(final: [left, right])
    check((twoRows.first { $0["liveId"] as? String == uuid(12) }?["keys"] as? [[String: Any]])?.count == 1, "the overlapping object took the vote")
    check((twoRows.first { $0["liveId"] as? String == uuid(11) }?["keys"] as? [[String: Any]])?.isEmpty == true, "the other object got none")
    // An object takes at most one vote per key per frame: two detections of the same key on it count once (the stronger).
    var once = RoomObjectVoteBoard()
    once.process(input(c0, objects: [right], votes: [detection("wardrobe", "storage.wardrobe", storage, 0.9, rightRect), detection("shelf", "storage.wardrobe", storage, 0.6, rightRect)]))
    check(once.stats.claimed == 1, "second vote for the same key in the frame is claimed away")
    check(f(((once.rows(final: [right])[0]["keys"] as? [[String: Any]])?[0])?["maxScore"]) > 0.89, "the stronger detection counts")

    // Different keys on the same object are separate tallies, and an incompatible class is conflict evidence.
    var mix = RoomObjectVoteBoard()
    mix.process(input(c0, objects: [right], votes: [
      detection("wardrobe", "storage.wardrobe", storage, 0.9, rightRect),
      detection("bed", "beds.bed", ["bed"], 0.8, rightRect)]))
    let mixRow = mix.rows(final: [right])[0]
    check((mixRow["keys"] as? [[String: Any]])?.count == 1 && (mixRow["conflicts"] as? [[String: Any]])?.count == 1, "wardrobe is a key, bed a conflict")
    check(mix.stats.conflicts == 1, "conflict counter")

    // Score floor: below 0.5 never votes (and is not counted as a detection).
    var floorBoard = RoomObjectVoteBoard()
    floorBoard.process(input(c0, objects: [right], votes: [detection("wardrobe", "storage.wardrobe", storage, 0.49, rightRect)]))
    check(floorBoard.stats.detections == 0 && (floorBoard.rows(final: [right])[0]["keys"] as? [[String: Any]])?.isEmpty == true, "score 0.49 does not vote")

    // Occlusion: a wide box in front hides the one behind; the hidden one gets no vote and no visible frame.
    let front = object(uuid(20), "sofa", at: SIMD3(0, 0, -2), size: SIMD3(3, 3, 0.5))
    let hidden = object(uuid(21), "storage", at: SIMD3(0, 0, -4), size: SIMD3(1, 1, 0.6))
    var occ = RoomObjectVoteBoard()
    let hiddenRect = roomVoteProjectedRect(hidden, camera: c0)!
    occ.process(input(c0, objects: [front, hidden], votes: [detection("wardrobe", "storage.wardrobe", storage, 0.9, hiddenRect)]))
    let occRows = occ.rows(final: [front, hidden])
    let hiddenRow = occRows.first { $0["liveId"] as? String == uuid(21) }!
    check((hiddenRow["visibleFrames"] as? Int) == 0 && (hiddenRow["keys"] as? [[String: Any]])?.isEmpty == true && hiddenRow["reason"] as? String == "notVisible", "occluded object: no visible frame, no vote")
    check(occ.stats.unmatched == 1 && occ.stats.orphanFrames == 1 && occ.orphans.count == 1, "its detection matched nothing: an orphan at score 0.9")
    // Walls occlude too.
    let wall = RoomColorWallPlane(RoomWallSnapshot(identifier: uuid(30), x: 0, y: 0, z: -2.5, yaw: 0, width: 6, height: 4, depth: 0.1))
    var walled = RoomObjectVoteBoard()
    walled.process(input(c0, objects: [hidden], votes: [detection("wardrobe", "storage.wardrobe", storage, 0.9, hiddenRect)], walls: [wall]))
    check(walled.rows(final: [hidden])[0]["visibleFrames"] as? Int == 0, "a wall between camera and object hides it")

    // Orphans: only >= 0.7 count, and at most 20 rows are kept.
    var orphan = RoomObjectVoteBoard()
    let elsewhere = CGRect(x: 0.1, y: 0.1, width: 0.2, height: 0.2)
    orphan.process(input(c0, objects: [], votes: [detection("sofa", "seating.sofa", ["sofa"], 0.65, elsewhere)]))
    check(orphan.stats.unmatched == 1 && orphan.stats.orphanFrames == 0, "score 0.65 is unmatched but not an orphan")
    for i in 0..<30 { orphan.process(input(c0, objects: [], votes: [detection("sofa", "seating.sofa", ["sofa"], 0.8, elsewhere)], t: Double(i))) }
    check(orphan.stats.orphanFrames == 30 && orphan.orphans.count == RoomVote.maxOrphanRows, "orphans are counted, the rows capped at 20")
    for i in 30..<600 { orphan.process(input(c0, objects: [], votes: [detection("sofa", "seating.sofa", ["sofa"], 0.8, elsewhere)], t: Double(i))) }
    let orphanTimes = orphan.orphans.compactMap { ($0["t"] as? Double) }
    check(orphan.orphans.count == 20 && orphanTimes.filter { $0 >= 300 }.count >= 4 && orphanTimes.filter { $0 < 300 }.count >= 4, "the 20 orphan rows are sampled across the whole scan, not its first seconds: \(orphanTimes.sorted())")
    check(JSONSerialization.isValidJSONObject(["orphans": orphan.orphans]), "orphan rows are plain JSON")

    // 2D veto: a mirror detection, a live opening and a RoomPlan television each veto a vote whose centre lies inside.
    var veto = RoomObjectVoteBoard()
    veto.process(input(c0, objects: [right], votes: [detection("wardrobe", "storage.wardrobe", storage, 0.9, rightRect)],
      veto: [CGRect(x: rightRect.minX - 0.01, y: rightRect.minY - 0.01, width: rightRect.width + 0.02, height: rightRect.height + 0.02)]))
    check(veto.stats.vetoed == 1 && veto.orphans.isEmpty && (veto.rows(final: [right])[0]["keys"] as? [[String: Any]])?.isEmpty == true, "mirror detection vetoes; a vetoed vote is not an orphan")
    // A live opening vetoes only when it is nearer to the camera than the matched object (a reflection sits behind the glass).
    let glassNear = roomVoteOpeningBox(id: uuid(40), transform: translation(0.4, 0, -2), dimensions: SIMD3(1.2, 2, 0))
    var doorBoard = RoomObjectVoteBoard()
    doorBoard.process(input(c0, objects: [right], votes: [detection("wardrobe", "storage.wardrobe", storage, 0.9, rightRect)], openings: [glassNear]))
    check(doorBoard.stats.vetoed == 1, "a vote seen through a window nearer than the object is vetoed")
    let windowBehind = roomVoteOpeningBox(id: uuid(42), transform: translation(0.4, 0, -3.6), dimensions: SIMD3(1.2, 2, 0))
    var wardrobeInFront = RoomObjectVoteBoard()
    wardrobeInFront.process(input(c0, objects: [right], votes: [detection("wardrobe", "storage.wardrobe", storage, 0.9, rightRect)], openings: [windowBehind]))
    check(wardrobeInFront.stats.vetoed == 0 && (wardrobeInFront.rows(final: [right])[0]["keys"] as? [[String: Any]])?.count == 1, "a wardrobe standing in front of a window still votes")
    var orphanInGlass = RoomObjectVoteBoard()
    orphanInGlass.process(input(c0, objects: [], votes: [detection("sofa", "seating.sofa", ["sofa"], 0.9, rightRect)], openings: [glassNear]))
    check(orphanInGlass.stats.vetoed == 1 && orphanInGlass.stats.orphanFrames == 0, "an unmatched detection inside a window is a reflection, not an orphan")
    let tv = object(uuid(41), "television", at: SIMD3(0.4, 0.1, -2.6), size: SIMD3(0.5, 0.4, 0.05))
    var tvBoard = RoomObjectVoteBoard()
    tvBoard.process(input(c0, objects: [right, tv], votes: [detection("tv_unit", "storage.tv_unit", storage, 0.9, rightRect)]))
    check(tvBoard.stats.vetoed == 0 && (tvBoard.rows(final: [right, tv])[0]["keys"] as? [[String: Any]])?.count == 1, "a TV unit under the television is not vetoed (storage keys are exempt)")
    var tvSofa = RoomObjectVoteBoard()
    tvSofa.process(input(c0, objects: [right, tv], votes: [detection("sofa", "seating.sofa", ["sofa"], 0.9, rightRect)]))
    check(tvSofa.stats.vetoed == 1, "a sofa detected on the television screen is vetoed")
    var tvSelf = RoomObjectVoteBoard()
    tvSelf.process(input(c0, objects: [tv], votes: [detection("television", RoomVote.televisionKey, ["television"], 0.9, roomVoteProjectedRect(tv, camera: c0)!)]))
    check(tvSelf.stats.vetoed == 0, "a television detection on the television is not vetoed")

    // Objects under 0.1 m high (RoomPlan stove) receive no votes and say so.
    let stove = object(uuid(50), "stove", at: SIMD3(0, 0, -3), size: SIMD3(0.6, 0.02, 0.6))
    let stoveRows = RoomObjectVoteBoard().rows(final: [stove])
    check(stoveRows[0]["reason"] as? String == "tooSmall", "a 2 cm stove is tooSmall")

    // Live -> processed remap (A3): ids rewritten, unmatched dropped and counted.
    let remapped = roomVoteRemap(rows: board.rows(final: [box, left]), mapping: [uuid(10): "PROCESSED-A"])
    check(remapped.rows.count == 1 && remapped.rows[0]["id"] as? String == "PROCESSED-A" && remapped.rows[0]["liveId"] as? String == uuid(10) && remapped.unmatched == 1, "remap adds the processed id and keeps the live id")
    // Through the same helper the recorder uses at Done, with a rigid fit between two wall sets.
    let liveWalls = [RoomWallSnapshot(identifier: "L1", x: 0, y: 1, z: 0, yaw: 0, width: 4, height: 2, depth: 0.1), RoomWallSnapshot(identifier: "L2", x: 2, y: 1, z: 2, yaw: .pi / 2, width: 4, height: 2, depth: 0.1)]
    let processedWalls = [RoomWallSnapshot(identifier: "P1", x: 1, y: 1, z: 0, yaw: 0, width: 4, height: 2, depth: 0.1), RoomWallSnapshot(identifier: "P2", x: 3, y: 1, z: 2, yaw: .pi / 2, width: 4, height: 2, depth: 0.1)]
    let liveObject = object(uuid(60), "storage", at: SIMD3(1, 0.9, 1), size: SIMD3(1, 1.8, 0.6))
    let processedObject = object("P-OBJ", "storage", at: SIMD3(2, 0.9, 1), size: SIMD3(1, 1.8, 0.6))
    let mapping = roomCropProcessedIds(live: [liveObject], processed: [processedObject], liveWalls: liveWalls, processedWalls: processedWalls)
    check(mapping[uuid(60)] == "P-OBJ", "live object maps to the processed one through the wall fit (shifted 1 m)")

    // A1c: detector marks against live RoomPlan boxes.
    let cabinet = object(uuid(70), "storage", at: SIMD3(2, 0.9, 1), size: SIMD3(1.95, 1.8, 0.6))
    check(detectorRoomPlanOverlap(SIMD3(2, 0, 1), objects: [cabinet])?.overlap == .inside, "a plant at the floor under a cabinet's footprint is inside (grown by 0.05)")
    check(detectorRoomPlanOverlap(SIMD3(2, -0.04, 1), objects: [cabinet])?.overlap == .inside, "0.04 m below the bottom is still inside the grown box")
    check(detectorRoomPlanOverlap(SIMD3(2, 0.9, 1.34), objects: [cabinet])?.overlap == .inside, "0.04 m past the front face is still inside the grown box")
    check(detectorRoomPlanOverlap(SIMD3(2, 0.9, 1.4), objects: [cabinet])?.overlap == .edge, "0.10 m outside the front face is an edge hit")
    check(detectorRoomPlanOverlap(SIMD3(2, 0.9, 1.6), objects: [cabinet]) == nil, "0.30 m outside is clear")
    check(detectorRoomPlanOverlap(SIMD3(0.4, 0, 1), objects: [cabinet]) == nil, "beside the box (0.575 m outside) is clear")
    let turned = object(uuid(71), "storage", at: SIMD3(0, 0.9, 0), size: SIMD3(2, 1.8, 0.4), yaw: .pi / 4)
    check(detectorRoomPlanOverlap(SIMD3(0.7, 0, -0.7), objects: [turned])?.overlap == .inside, "rotated boxes use the box frame (point on the rotated axis)")
    check(detectorRoomPlanOverlap(SIMD3(0.7, 0, 0.7), objects: [turned]) == nil, "...and a point off the rotated axis is clear")
    check(detectorRoomPlanOverlap(SIMD3(.nan, 0, 0), objects: [cabinet]) == nil, "nonfinite points never overlap")

    // RoomPlan-internal overlap log (oven + flat stove at one spot).
    let oven = object(uuid(80), "oven", at: SIMD3(1, 0.6, 1), size: SIMD3(0.63, 1.19, 0.62))
    let hob = object(uuid(81), "stove", at: SIMD3(1, 0, 1), size: SIMD3(0.63, 0.02, 0.62))
    let overlaps = detectorRoomPlanOverlaps([oven, hob, cabinet])
    check(overlaps.count == 1 && (overlaps[0]["categories"] as? [String]) == ["oven", "stove"], "oven + stove footprint IoU >= 0.8 is logged")

    // Bounded JSON with the new members: rounding, thinning counters, optional members dropped whole before nil.
    var big: [String: Any] = ["stats": ["frameRowsDropped": 0, "detectionRowsDropped": 0], "frames": [[String: Any]](), "detections": [[String: Any]](), "clusters": [[String: Any]]()]
    big["poses"] = (0..<1500).map { i in ["t": Double(i) + 0.123456789, "p": [Float(i) * 0.001234567, 1.5, 2.5], "q": [0.1234567, 0.2, 0.3, 0.9], "tr": 0] as [String: Any] }
    big["voteRows"] = (0..<2500).map { i in ["t": Double(i) * 0.5, "cls": "sofa", "score": Float(0.9123456), "box": [0.1, 0.2, 0.3, 0.4]] as [String: Any] }
    big["observations"] = (0..<1200).map { i in ["t": Double(i), "cls": "chandelier", "position": [1.0, 2.0, 3.0], "d": 2.5] as [String: Any] }
    big["liveObjects"] = (0..<12).map { i in ["t": Double(i * 30), "objects": (0..<36).map { _ in roomVoteObjectRow(sofa) }] as [String: Any] }
    big["fit"] = ["yaw": 0.123456789, "tx": 1.23456789]
    let bounded = detectorBoundedJSON(big)!
    check((bounded["poses"] as! [Any]).count <= 1200 && (bounded["voteRows"] as! [Any]).count <= 2000 && (bounded["observations"] as! [Any]).count <= 1000 && (bounded["liveObjects"] as! [Any]).count == 11, "new members are capped (10 periodic snapshots plus the final one survive)")
    let stats = bounded["stats"] as! [String: Any]
    check((stats["voteRowsDropped"] as? Int) == 500 && (stats["poseRowsDropped"] as? Int) == 300 && (stats["observationRowsDropped"] as? Int) == 200, "dropped-row counters: \(stats)")
    let pose = (bounded["poses"] as! [[String: Any]])[1]
    check(((pose["p"] as! [NSNumber])[0].doubleValue * 1000).rounded() == (pose["p"] as! [NSNumber])[0].doubleValue * 1000 && "\((pose["q"] as! [NSNumber])[0])" == "0.1235", "positions keep 3 decimals, quaternions 4")
    check("\(((bounded["fit"] as! [String: Any])["yaw"] as! NSNumber))" == "0.123457", "the fit keeps 6 decimals")
    check((try JSONSerialization.data(withJSONObject: bounded)).count < 1_000_000, "bounded block is under 1 MB")
    // Rows that cannot be thinned under the ceiling: optional members go whole, never the block.
    var heavy: [String: Any] = ["stats": [String: Any](), "clusters": [["cls": "x"]], "frames": [[String: Any]](), "detections": [[String: Any]]()]
    heavy["roomPlanVotes"] = [["blob": String(repeating: "a", count: 200)]]
    heavy["placementDebug"] = ["note": (0..<5000).map { _ in String(repeating: "b", count: 200) }]
    let kept = detectorBoundedJSON(heavy)
    check(kept != nil && kept?["placementDebug"] == nil && kept?["roomPlanVotes"] != nil && ((kept?["stats"] as? [String: Any])?["membersDropped"] as? [String]) == ["placementDebug"], "an over-ceiling optional member is dropped whole, the block survives")
    check(detectorBoundedJSON(["huge": String(repeating: "c", count: 10)]) != nil, "small required-only blocks pass")
    // A1c at snapshot: the same function RoomDetector.snapshot calls. Eligible floor/ceiling marks inside or next to a RoomPlan box
    // get tier low and the overlap kind; wall items, flat keys and non-eligible clusters are untouched.
    let plantC = RoomDetectorClass(cls: "potted_plant", key: "decor.plant", name: "Bitki", anchors: ["FLOOR"], roomPlanDuplicate: false)
    let rugC = RoomDetectorClass(cls: "rug", key: "textiles.rug", name: "Hali", anchors: ["FLOOR"], roomPlanDuplicate: false)
    let curtainC = RoomDetectorClass(cls: "curtain", key: "textiles.curtain", name: "Perde", anchors: ["WALL"], roomPlanDuplicate: false)
    let chandelierC = RoomDetectorClass(cls: "chandelier", key: "lighting.chandelier", name: "Avize", anchors: ["CEILING"], roomPlanDuplicate: false)
    func clusterAt(_ e: RoomDetectorClass, _ surface: String, _ p: SIMD3<Float>) -> DetectorCluster {
      var c = DetectorCluster(cls: e.cls, entry: e, surface: surface, surfaceId: nil); c.add(point: p, size: SIMD2(0.5, 0.5), score: 0.9); return c
    }
    var flagged = [clusterAt(plantC, "floor", SIMD3(2, 0, 1)), clusterAt(plantC, "floor", SIMD3(2, 0.9, 1.4)), clusterAt(plantC, "floor", SIMD3(0.4, 0, 1)),
      clusterAt(rugC, "floor", SIMD3(2, 0, 1)), clusterAt(curtainC, "wall", SIMD3(2, 0.9, 1)), clusterAt(plantC, "floor", SIMD3(2, 0, 1)),
      clusterAt(chandelierC, "ceiling", SIMD3(2, 1.0, 1))]
    let flagReasons = ["eligible", "eligible", "eligible", "eligible", "eligible", "duplicate", "eligible"]
    let count = detectorFlagRoomPlanOverlaps(&flagged, reasons: flagReasons, objects: [cabinet])
    check(count == 3, "flagged count: \(count)")
    check(flagged[0].tier == "low" && flagged[0].overlap == "roomPlan", "inside the cabinet: low / roomPlan")
    check(flagged[1].tier == "low" && flagged[1].overlap == "roomPlanEdge", "0.10 m beside it: low / roomPlanEdge")
    check(flagged[2].tier == nil && flagged[2].overlap == nil, "clear of the cabinet: untouched")
    check(flagged[3].tier == nil, "a rug is exempt (flat key)")
    check(flagged[4].tier == nil, "a wall item (curtain) is tested against its wall only")
    check(flagged[5].tier == nil, "a non-eligible cluster is not flagged")
    check(flagged[6].tier == "low", "a ceiling item inside a full-height box is flagged like any non-flat mark")
    check(detectorFlagRoomPlanOverlaps(&flagged, reasons: flagReasons, objects: []) == 0, "no live objects, nothing flagged")

    // A3 at Done: the pure step completeScan calls. Votes get their processed id next to the live id, unmatched ones are dropped
    // and counted; rows with world points get processedPosition; the fit itself is stored.
    let fitWallsLive = [RoomWallSnapshot(identifier: "L1", x: 0, y: 1, z: 0, yaw: 0, width: 4, height: 2, depth: 0.1), RoomWallSnapshot(identifier: "L2", x: 2, y: 1, z: 2, yaw: .pi / 2, width: 4, height: 2, depth: 0.1)]
    let fitWallsProcessed = [RoomWallSnapshot(identifier: "L1", x: 1, y: 1, z: 0, yaw: 0, width: 4, height: 2, depth: 0.1), RoomWallSnapshot(identifier: "L2", x: 3, y: 1, z: 2, yaw: .pi / 2, width: 4, height: 2, depth: 0.1)]
    let matches = matchRoomWalls(live: fitWallsLive, processed: fitWallsProcessed)
    let rigid = fitRoomWalls(matches)
    var block: [String: Any] = ["clusters": [["position": [1.0, 0.0, 1.0] as [Double], "cls": "x"]], "stats": ["votes": ["frames": 5]],
      "roomPlanVotes": [["liveId": "A", "reason": "committed"], ["liveId": "B", "reason": "noSupport"], ["liveId": "C", "reason": "noSupport"]],
      "poses": [["t": 1.0]], "liveObjects": [["final": true]]]
    block["observations"] = [["position": [0.0, 1.0, 2.0] as [Double]]]
    let done = detectorFinishBlock(block, matches: matches, fit: rigid, liveToProcessed: ["A": "P-A", "C": "P-C"])
    let doneVotes = done["roomPlanVotes"] as! [[String: Any]]
    check(doneVotes.map { $0["id"] as? String } == ["P-A", "P-C"] && doneVotes.map { $0["liveId"] as? String } == ["A", "C"], "votes carry id and liveId")
    check((((done["stats"] as! [String: Any])["votes"]) as! [String: Any])["votesUnmatched"] as? Int == 1 && ((done["stats"] as! [String: Any])["votes"] as! [String: Any])["frames"] as? Int == 5, "votesUnmatched counted, other vote stats kept")
    let doneFit = done["fit"] as! [String: Any]
    check(doneFit["applied"] as? Bool == true && doneFit["matchedWalls"] as? Int == 2 && abs((doneFit["tx"] as? Double ?? 0) - 1) < 1e-6 && abs(doneFit["yaw"] as? Double ?? 9) < 1e-9, "fit stored with yaw/tx/ty/tz: \(doneFit)")
    let movedPoint = ((done["clusters"] as! [[String: Any]])[0]["processedPosition"] as! [Float])
    check(abs(movedPoint[0] - 2) < 1e-5 && abs(movedPoint[2] - 1) < 1e-5, "cluster rows get processedPosition")
    check(((done["observations"] as! [[String: Any]])[0]["processedPosition"] as? [Float]).map { abs($0[0] - 1) < 1e-5 } == true, "observations get processedPosition too")
    check((done["poses"] as! [[String: Any]]).count == 1 && (done["liveObjects"] as! [[String: Any]]).count == 1, "poses and liveObjects are not transformed")
    let noFit = detectorFinishBlock(["roomPlanVotes": [["liveId": "A"]]], matches: [], fit: nil, liveToProcessed: [:])
    check((noFit["fit"] as! [String: Any])["applied"] as? Bool == false && (noFit["roomPlanVotes"] as! [Any]).isEmpty, "no fit and no mapping: every vote row is unmatched")

    // Cost: the vote board on a living-room-sized scene (36 objects, 12 detections) per frame.
    var scene: [RoomColorObject] = []
    for i in 0..<36 { scene.append(object(uuid(100 + i), i % 3 == 0 ? "storage" : "chair", at: SIMD3(Float(i % 9) * 0.8 - 3, 0.5, -2 - Float(i / 9) * 0.9), size: SIMD3(0.6, 1, 0.5))) }
    var cost = RoomObjectVoteBoard(), times: [Double] = []
    for frame in 0..<120 {
      let c = camera(lookAt(SIMD3(0, 1.3, 1), SIMD3(Float(frame % 20) * 0.2 - 2, 0.7, -3)))
      let dets = scene.prefix(12).compactMap { o in roomVoteProjectedRect(o, camera: c).map { detection("wardrobe", "storage.wardrobe", storage, 0.8, $0) } }
      let start = CACurrentMediaTime()
      cost.process(input(c, objects: scene, votes: dets, t: Double(frame)))
      times.append((CACurrentMediaTime() - start) * 1000)
    }
    print("COST host vote board (36 objects, 12 detections): p50=\(String(format: "%.2f", detectorPercentile(times, 0.5) ?? -1)) p95=\(String(format: "%.2f", detectorPercentile(times, 0.95) ?? -1)) ms")
    print("RoomObjectVote tests passed (projection, matching, occlusion, compatibility, conflicts, veto, orphans, decision/tiers, remap, A1c overlap, bounded JSON)")
  }
}
