import Foundation
import CoreGraphics
import QuartzCore
import simd

// M9-1f B2 surface lane host tests (synthetic numbers only; no frame, pixel buffer, ARKit or model): the allowlist, the box-centre point and
// the 0.20 m fuse, the gates (observations, score, the 5-frame count-only rule, no count for decoration and box), the 0.30 m merge that keeps the
// best member's id whatever the input order, class and row limits, the thermal skip, the bounded result JSON with no world point, the lane box
// builder and the 96 px thumbnail floor, the recorder gates, the carrier, "marks and clusters identical with the lane on and off" (also through the
// byte budget), and the lane cost (p95 per inferred frame, budget 1.5 ms, checked in the -O build).
// Build: see tests/run-host-tests.sh (`lane`, `laneopt`).

func check(_ condition: Bool, _ message: String) { if !condition { print("FAIL: " + message); exit(1) } }

let intrinsics = simd_float3x3(columns: (SIMD3(1000, 0, 0), SIMD3(0, 1000, 0), SIMD3(960, 720, 1)))
func laneCamera(_ transform: simd_float4x4 = matrix_identity_float4x4) -> RoomCropCamera {
  RoomCropCamera(transform: transform, intrinsics: intrinsics, resolution: SIMD2(1920, 1440))
}
func flatMap(_ depth: Float, width: Int = 256, height: Int = 192) -> RoomDepthMap {
  RoomDepthMap(width: width, height: height, depth: [Float](repeating: depth, count: width * height), confidence: nil)!
}
func laneEntry(_ cls: String, _ key: String, threshold: Float? = nil, anchors: [String] = ["SURFACE"], duplicate: Bool = false) -> RoomDetectorClass {
  RoomDetectorClass(cls: cls, key: key, name: cls, anchors: anchors, roomPlanDuplicate: duplicate, threshold: threshold)
}
let cushion = laneEntry("cushion", "textiles.cushion")
let lamp = laneEntry("table_lamp", "lighting.table_lamp")
let decoration = laneEntry("decoration", "decor")
let box = laneEntry("box", "decor")
let microwave = laneEntry("microwave", "appliances.microwave", threshold: 0.85)
let plant = laneEntry("potted_plant", "decor.plant", anchors: ["FLOOR", "SURFACE"])
let chandelier = laneEntry("chandelier", "lighting.chandelier", anchors: ["CEILING"])

/// A detection whose box is `midX`/`midY` (sensor-normalised, 0.1 wide); `unit` is its upright size at 1 m.
func det(_ entry: RoomDetectorClass, score: Float = 0.9, midX: CGFloat = 0.5, midY: CGFloat = 0.5, unit: SIMD2<Float> = SIMD2(0.2, 0.2)) -> DetectorSurfaceDetection {
  DetectorSurfaceDetection(cls: entry.cls, entry: entry, score: score, rect: CGRect(x: midX - 0.05, y: midY - 0.05, width: 0.1, height: 0.1), sizeAtUnit: unit)
}
func frame(_ detections: [DetectorSurfaceDetection], depth: RoomDepthMap? = flatMap(2), smoothed: RoomDepthMap? = nil, hot: Bool = false) -> DetectorSurfaceFrame {
  DetectorSurfaceFrame(camera: laneCamera(), raw: depth, smoothed: smoothed, detections: detections, hot: hot)
}
var idCounter = 0
func nextId() -> String { idCounter += 1; return String(format: "00000000-0000-0000-0000-%012d", idCounter) }
func cluster(_ id: String, _ e: RoomDetectorClass, at p: SIMD3<Float>, n: Int, score: Float) -> DetectorSurfaceCluster {
  var c = DetectorSurfaceCluster(id: id, cls: e.cls, entry: e)
  for _ in 0..<n { c.add(point: p, size: SIMD2(0.4, 0.4), score: score) }
  return c
}
/// A 4 x 3 floor whose edges run at 30 degrees in the session frame (world = rotate(+30 deg) of the room frame, then moved by (5, 2)); the polygon
/// is a decoy-free single floor plus a smaller second floor that must not win.
func roomFrameFloors() -> [[String: Any]] {
  let a = 30.0 * Double.pi / 180, c = Float(cos(a)), s = Float(sin(a))
  func corner(_ x: Float, _ z: Float) -> [String: Any] { ["x": x * c - z * s + 5, "y": Float(0.1), "z": x * s + z * c + 2] }
  let identity: [Float] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  let big: [String: Any] = ["transform": identity, "polygonCorners": [corner(0, 0), corner(4, 0), corner(4, 3), corner(0, 3)]]
  let small: [String: Any] = ["transform": identity, "polygonCorners": [corner(10, 10), corner(11, 10), corner(11, 11)]]
  return [small, big]
}
func containsKey(_ value: Any, _ names: Set<String>) -> Bool {
  if let dict = value as? [String: Any] { return dict.contains { names.contains($0.key) || containsKey($0.value, names) } }
  if let array = value as? [Any] { return array.contains { containsKey($0, names) } }
  return false
}

@main
struct RoomSurfaceLaneTests {
  static func main() {
    // Allowlist: the ten classes, SURFACE-first and resolved only; duplicates, label-only keys and other anchors never enter.
    check(detectorSurfaceLaneClasses.count == 10, "ten lane classes")
    check(detectorSurfaceLaneClasses == ["decoration": 6, "cushion": 6, "table_lamp": 4, "small_appliance": 3, "microwave": 1, "hob": 1,
      "trash_can": 2, "box": 3, "security_camera": 2, "smoke_detector": 2], "class limits table")
    check(detectorSurfaceLaneAllows(cls: "cushion", entry: cushion) && detectorSurfaceLaneAllows(cls: "microwave", entry: microwave), "allowed")
    check(!detectorSurfaceLaneAllows(cls: "cushion", entry: laneEntry("cushion", "textiles.cushion", duplicate: true)), "a RoomPlan duplicate never enters")
    check(!detectorSurfaceLaneAllows(cls: "cushion", entry: laneEntry("cushion", "structure.skirting")), "a label-only key never enters")
    check(!detectorSurfaceLaneAllows(cls: "cushion", entry: laneEntry("cushion", "textiles.cushion", anchors: ["FLOOR", "SURFACE"])), "not SURFACE-first: a normal mark path")
    check(!detectorSurfaceLaneAllows(cls: "potted_plant", entry: plant) && !detectorSurfaceLaneAllows(cls: "sofa", entry: nil), "not allowlisted / no entry")
    check(!detectorSurfaceLaneAllows(cls: "cushion", entry: RoomDetectorClass(cls: "cushion", key: nil, name: "c", anchors: ["SURFACE"], roomPlanDuplicate: false)), "unresolved key")
    check(detectorSurfaceClassLimit("unknown") == 4 && detectorSurfaceRowLimit == 12, "default class limit 4, 12 rows")
    // The mark path stays closed to SURFACE-first keys (unchanged from RoomDetectorTests.swift:238-239).
    check(!detectorDepthCandidateAllowed(key: "decor", anchors: ["SURFACE"]) && detectorDepthCandidateAllowed(key: "decor.mirror", anchors: ["WALL"]), "depth candidates unchanged")

    // The point: near point on the box centre ray plus half the estimated depth. depth 2 m, size 0.2 x 2 m at 1 m = 0.4 m wide -> depth 0.32 m -> +0.16 m.
    let one = frame([det(cushion)])
    let p = DetectorSurfaceLane.point(one.detections[0], frame: one)!
    check(simd_distance(p.centre, SIMD3(0, 0, -2.16)) < 1e-4 && abs(p.size.x - 0.4) < 1e-5, "box-centre point \(p.centre)")
    let clampedHigh = frame([det(cushion, unit: SIMD2(1, 1))])
    check(abs(DetectorSurfaceLane.point(clampedHigh.detections[0], frame: clampedHigh)!.centre.z + 2.3) < 1e-4, "depth clamps at 0.6 m (half 0.3)")
    let clampedLow = frame([det(cushion, unit: SIMD2(0.01, 0.01))])
    check(abs(DetectorSurfaceLane.point(clampedLow.detections[0], frame: clampedLow)!.centre.z + 2.025) < 1e-4, "depth clamps at 0.05 m (half 0.025)")
    check(DetectorSurfaceLane.point(det(cushion), frame: frame([det(cushion)], depth: nil, smoothed: nil)) == nil, "no depth, no point")
    check(DetectorSurfaceLane.point(det(cushion), frame: frame([det(cushion)], depth: nil, smoothed: flatMap(2))) != nil, "raw else smoothed")
    check(DetectorSurfaceLane.point(det(cushion), frame: frame([det(cushion)], depth: flatMap(0.1), smoothed: flatMap(2))) != nil, "an invalid raw reading falls back to smoothed")

    // Fuse within 0.20 m (0.15 m = 75 px = 0.0390625 normalised at 2 m), a new cluster beyond; the id never changes.
    var lane = DetectorSurfaceLane(makeId: nextId)
    let shift = CGFloat(75.0 / 1920.0), far = CGFloat(125.0 / 1920.0)
    lane.process(frame([det(cushion)]))
    let firstId = lane.clusters[0].id
    lane.process(frame([det(cushion, midX: 0.5 + shift)]))
    check(lane.clusters.count == 1 && lane.clusters[0].n == 2 && lane.clusters[0].id == firstId, "0.15 m fuses")
    lane.process(frame([det(cushion, midX: 0.5 + far * 2.4)]))
    check(lane.clusters.count == 2, "0.30 m apart starts a cluster")
    lane.process(frame([det(lamp)]))
    check(lane.clusters.count == 3 && lane.clusters[2].cls == "table_lamp", "a class never fuses with another")

    // Gates: n >= 3, max score >= the class threshold, the 5-frame count-only rule, no number for decoration and box.
    var gates = DetectorSurfaceLane(makeId: nextId)
    for _ in 0..<2 { gates.process(frame([det(cushion)])) }
    check(gates.selection().suggestions.isEmpty && gates.selection().reasons == ["observations"], "two observations are not enough")
    gates.process(frame([det(cushion)]))
    var sel = gates.selection()
    check(sel.suggestions.count == 1 && sel.suggestions[0].count == 1 && !sel.suggestions[0].approx && sel.reasons == ["eligible"], "three observations")
    var weak = DetectorSurfaceLane(makeId: nextId)
    for _ in 0..<4 { weak.process(frame([det(microwave, score: 0.8)])) }
    check(weak.selection().reasons == ["score"] && weak.selection().suggestions.isEmpty, "below the class threshold (microwave 0.85) is not eligible")
    weak.process(frame([det(microwave, score: 0.9)]))
    check(weak.selection().reasons == ["eligible"], "the best score counts")
    var noDepth = DetectorSurfaceLane(makeId: nextId)
    for _ in 0..<4 { noDepth.process(frame([det(cushion), det(cushion, midX: 0.3)], depth: nil)) }
    check(noDepth.clusters.isEmpty && noDepth.selection().suggestions.isEmpty && noDepth.noDepth == 8, "four frames without depth: no entry")
    noDepth.process(frame([det(cushion), det(cushion, midX: 0.3)], depth: nil))
    sel = noDepth.selection()
    check(sel.suggestions.count == 1 && sel.suggestions[0].approx && sel.suggestions[0].count == 2 && sel.suggestions[0].items.isEmpty && sel.suggestions[0].key == "textiles.cushion",
      "five frames at the same peak: a count-only entry (approx, no id, no crop)")
    var quiet = DetectorSurfaceLane(makeId: nextId)
    for _ in 0..<5 { quiet.process(frame([det(decoration), det(box)], depth: nil)) }
    sel = quiet.selection()
    check(sel.suggestions.count == 2 && sel.suggestions.allSatisfy { $0.approx && $0.count == 0 && $0.items.isEmpty }, "decoration and box: the row, no count")
    var peakTrail = DetectorSurfaceLane(makeId: nextId)
    for i in 0..<9 { peakTrail.process(frame(i < 4 ? [det(cushion)] : [det(cushion), det(cushion, midX: 0.3)], depth: nil)) }
    check(peakTrail.peaks["cushion"]!.count == 2 && peakTrail.peaks["cushion"]!.frames == 5, "peak 2 reached in 5 frames")
    var lowScore = DetectorSurfaceLane(makeId: nextId)
    for _ in 0..<6 { lowScore.process(frame([det(microwave, score: 0.8)], depth: nil)) }
    check(lowScore.selection().suggestions.isEmpty, "below-threshold detections never make a count-only entry")

    // The 0.30 m merge keeps the best-ranked member's id, whatever the input order (untied ranks).
    let a = cluster("aaaaaaaa-0000-0000-0000-000000000001", cushion, at: SIMD3(0, 0.7, -2), n: 6, score: 0.8)    // rank 4.8
    let b = cluster("bbbbbbbb-0000-0000-0000-000000000002", cushion, at: SIMD3(0.25, 0.7, -2), n: 9, score: 0.9) // rank 8.1: leads
    let c = cluster("cccccccc-0000-0000-0000-000000000003", cushion, at: SIMD3(2, 0.7, -2), n: 4, score: 0.75)   // apart
    let l = cluster("dddddddd-0000-0000-0000-000000000004", lamp, at: SIMD3(0.1, 0.7, -2), n: 5, score: 0.9)     // other class: never merged
    func ids(_ s: DetectorSurfaceSelection) -> [String] { s.suggestions.flatMap { $0.items.map(\.id) } }
    let orders: [[DetectorSurfaceCluster]] = [[a, b, c, l], [l, c, b, a], [b, l, a, c], [c, a, l, b]]
    let reference = ids(detectorSurfaceSelect(orders[0], peaks: [:]))
    check(reference == ["bbbbbbbb-0000-0000-0000-000000000002", "cccccccc-0000-0000-0000-000000000003", "dddddddd-0000-0000-0000-000000000004"],
      "the absorbed id is gone, the leader survives, rows by best rank (cushion 9.0, lamp 4.5), items best first: \(reference)")
    for order in orders {
      let s = detectorSurfaceSelect(order, peaks: [:])
      check(ids(s) == reference, "ids and order are independent of the input order: \(ids(s))")
      let reasonById = Dictionary(uniqueKeysWithValues: zip(order.map(\.id), s.reasons))
      check(reasonById[a.id] == "merged" && reasonById[b.id] == "eligible", "reasons follow the clusters: \(reasonById)")
      let cushionRow = s.suggestions.first { $0.cls == "cushion" }!
      check(cushionRow.count == 2 && cushionRow.items[0].observations == 15 && abs(cushionRow.items[0].score - 0.9) < 1e-6, "merged item sums observations")
    }
    check(detectorSurfaceSelect(orders[0], peaks: [:]).mergedInto[0] == b.id, "mergedInto names the survivor")
    // 0.31 m apart does not merge.
    check(ids(detectorSurfaceSelect([a, cluster("eeeeeeee-0000-0000-0000-000000000005", cushion, at: SIMD3(0.31, 0.7, -2), n: 5, score: 0.8)], peaks: [:])).count == 2, "0.31 m stays two")

    // Class limits (cushion 6) and the row limit.
    let many = (0..<9).map { cluster(String(format: "00000000-0000-0000-0000-%012d", 100 + $0), cushion, at: SIMD3(Float($0), 0.7, -2), n: 4 + $0, score: 0.8) }
    let limited = detectorSurfaceSelect(many, peaks: [:])
    check(limited.suggestions[0].count == 6 && limited.reasons.filter { $0 == "classLimit" }.count == 3 && limited.reasons.filter { $0 == "eligible" }.count == 6, "cushion limit 6")
    check(limited.suggestions[0].items.map(\.observations) == [10, 11, 12, 9, 8, 7], "best ranked first (rank caps at 10 observations; ties keep the lower index): \(limited.suggestions[0].items.map(\.observations))")
    let mw = [cluster(nextId(), microwave, at: SIMD3(0, 0.7, -2), n: 5, score: 0.9), cluster(nextId(), microwave, at: SIMD3(3, 0.7, -2), n: 4, score: 0.9)]
    check(detectorSurfaceSelect(mw, peaks: [:]).suggestions[0].count == 1, "microwave limit 1")
    let classes = [cushion, lamp, decoration, box, microwave]
    let spread = classes.enumerated().map { cluster(nextId(), $0.element, at: SIMD3(Float($0.offset), 0.7, -2), n: 10 - $0.offset, score: 0.95) }
    let cut = detectorSurfaceSelect(spread, peaks: [:], rowLimit: 3)
    check(cut.suggestions.map(\.cls) == ["cushion", "table_lamp", "decoration"] && cut.reasons == ["eligible", "eligible", "eligible", "rowLimit", "rowLimit"], "best three classes survive: \(cut.reasons)")
    check(detectorSurfaceSelect(spread, peaks: [:]).suggestions.count == 5, "five rows under the limit of 12")

    // Thermal skip: nothing fused or counted, only counted as skipped.
    var hot = DetectorSurfaceLane(makeId: nextId)
    hot.process(frame([det(cushion)], hot: true))
    check(hot.clusters.isEmpty && hot.thermalSkips == 1 && hot.framesProcessed == 0 && hot.peaks.isEmpty, "serious or critical thermal skips the lane")

    // Bounds: 200 clusters, 30 points and sizes per cluster.
    var heavy = DetectorSurfaceLane(makeId: nextId)
    for _ in 0..<80 { heavy.process(frame([det(cushion)])) }
    check(heavy.clusters[0].n == 80 && heavy.clusters[0].points.count == 30 && heavy.clusters[0].sizes.count == 30, "points and sizes capped at 30")
    var capped = DetectorSurfaceLane(makeId: nextId)
    for i in 0..<(detectorSurfaceMaxClusters + 20) {
      // The camera moves 0.3 m per frame, so every frame's detection is a new spot (> 0.20 m from any other).
      var pose = matrix_identity_float4x4; pose.columns.3 = SIMD4(Float(i) * 0.3, 0, 0, 1)
      capped.process(DetectorSurfaceFrame(camera: laneCamera(pose), raw: flatMap(2), smoothed: nil, detections: [det(cushion)], hot: false))
    }
    check(capped.clusters.count == detectorSurfaceMaxClusters && capped.clusterCapDropped > 0, "the 200 cluster cap drops and counts: \(capped.clusters.count) \(capped.clusterCapDropped)")
    // At the cap a class with fewer clusters takes the lowest-ranked slot of the fullest class; the fullest class itself is dropped and counted.
    let before = capped.clusterCapDropped
    var pose = matrix_identity_float4x4; pose.columns.3 = SIMD4(500, 0, 0, 1)
    capped.process(DetectorSurfaceFrame(camera: laneCamera(pose), raw: flatMap(2), smoothed: nil, detections: [det(lamp)], hot: false))
    check(capped.clusters.count == detectorSurfaceMaxClusters && capped.clusterEvicted == 1 && capped.clusterCapDropped == before, "a new class evicts from the fullest class: \(capped.clusterEvicted)")
    check(capped.clusters.filter { $0.cls == "table_lamp" }.count == 1 && capped.clusters.filter { $0.cls == "cushion" }.count == detectorSurfaceMaxClusters - 1, "the lamp holds a slot, a cushion gave it up")
    pose.columns.3 = SIMD4(600, 0, 0, 1)
    capped.process(DetectorSurfaceFrame(camera: laneCamera(pose), raw: flatMap(2), smoothed: nil, detections: [det(cushion)], hot: false))
    check(capped.clusterEvicted == 1 && capped.clusterCapDropped == before + 1, "the fullest class cannot evict itself: dropped and counted")
    check(capped.selection().reasons.count == capped.clusters.count, "the selection follows the cluster list after an eviction")

    // The result member: bounded, finite, keys and numbers only, no world point of any kind.
    var rich = DetectorSurfaceLane(makeId: nextId)
    for i in 0..<6 { rich.process(frame([det(cushion), det(lamp, midX: 0.3), det(cushion, midX: 0.5 + 0.1 * CGFloat(i % 2 + 1))])) }
    let rows = detectorJSONValue(rich.selection().suggestions.map(\.json)) as! [[String: Any]]
    check(!rows.isEmpty && JSONSerialization.isValidJSONObject(rows), "valid JSON")
    for row in rows {
      check(Set(row.keys) == ["cls", "key", "count", "approx", "score", "items"], "suggestion keys \(row.keys)")
      for item in row["items"] as! [[String: Any]] { check(Set(item.keys) == ["id", "score", "observations", "size", "world"] && (item["size"] as! [Double]).count == 2, "item keys \(item.keys)") }
    }
    check(!containsKey(rows, ["position", "centre", "center", "point", "x", "y", "z", "positions"]), "no named position in the snapshot rows")
    // Rev 3: the scan result form. The internal session-frame `world` is always stripped; `at` is a room-local x/z in whole centimetres.
    // Floors: a 4 x 3 room whose longest edge runs along a rotated world direction; the same numbers are pinned in captureSurfaceLane.test.ts.
    let floors = roomFrameFloors()
    let frame = DetectorRoomFrame(floors: floors)
    check(frame != nil, "a room frame from the floors")
    let local = detectorSurfaceRoomLocal(rows, floors: floors)
    check(!containsKey(local, ["world", "position", "centre", "center", "point", "x", "y", "z", "positions"]), "no world-frame coordinate in the result")
    for row in local { for item in row["items"] as! [[String: Any]] {
      let at = item["at"] as? [Double]
      check(at?.count == 2 && at!.allSatisfy { $0.isFinite && abs($0 * 100 - ($0 * 100).rounded()) < 1e-6 }, "at is a finite x/z in cm \(String(describing: at))")
      check(Set(item.keys) == ["id", "score", "observations", "size", "at"], "result item keys \(item.keys)")
    } }
    check(JSONSerialization.isValidJSONObject(local), "the result form is valid JSON")
    // Known numbers: room point (1, 1) of that floor is world (5.366, 3.366).
    let known = detectorSurfaceRoomLocal([["cls": "cushion", "items": [["id": "a", "world": [Float(5.366), Float(3.366)]]]]], floors: floors)
    let knownAt = ((known[0]["items"] as! [[String: Any]])[0]["at"] as! [Double])
    check(knownAt == [1.0, 1.0], "room-local position of a known world point: \(knownAt)")
    // No usable floors: the row stays, the item has no position and no world either.
    for bad in [nil, [] as [[String: Any]], [["transform": [1.0], "polygonCorners": []]] as [[String: Any]]] as [Any?] {
      let none = detectorSurfaceRoomLocal(rows, floors: bad)
      check(none.count == rows.count && !containsKey(none, ["world", "at"]), "no frame: positionless items, no leak")
    }
    // A count-only row (no items) passes through untouched.
    let countOnly = detectorSurfaceRoomLocal([["cls": "decoration", "key": "decor", "count": 0, "approx": true, "score": 0.6, "items": [] as [[String: Any]]]], floors: floors)
    check((countOnly[0]["items"] as! [[String: Any]]).isEmpty && countOnly[0]["approx"] as? Bool == true, "a count-only row is unchanged")
    let poisoned = [DetectorSurfaceSuggestion(cls: "cushion", key: "textiles.cushion", count: 1, approx: false, score: .nan,
      items: [DetectorSurfaceItem(id: "x", score: .infinity, observations: 3, size: SIMD2(.nan, 1), centre: .zero, rank: 1)])]
    let cleaned = detectorJSONValue(poisoned.map(\.json)) as! [[String: Any]]
    check(JSONSerialization.isValidJSONObject(cleaned) && cleaned[0]["score"] == nil, "non-finite numbers are dropped, the rest stays valid")
    let log = rich.logRows(rich.selection())
    check(log.count == rich.clusters.count && log.allSatisfy { ["observations", "score", "classLimit", "rowLimit", "merged", "eligible"].contains($0["reason"] as! String) }, "log rows carry the centre and a reason")

    // Boxes for the recorder: clamped to 0.05-1.0 m, finite only, best first, at most 40.
    let b1 = detectorSurfaceBox(clusterId: "id", key: "textiles.cushion", centre: SIMD3(1, 0.7, 2), size: SIMD2(0.4, 0.3), confidence: 0.9, observations: 5)!
    check(simd_distance(b1.size, SIMD3(0.4, 0.3, 0.32)) < 1e-5 && b1.transform.columns.3 == SIMD4(1, 0.7, 2, 1), "box from centre and size")
    let b2 = detectorSurfaceBox(clusterId: "id", key: "decor", centre: .zero, size: SIMD2(3, 0.001), confidence: 0.9, observations: 5)!
    check(simd_distance(b2.size, SIMD3(1, 0.05, 0.8)) < 1e-6, "clamped 0.05-1.0 m: \(b2.size)")
    check(detectorSurfaceBox(clusterId: "id", key: "decor", centre: SIMD3(.nan, 0, 0), size: SIMD2(1, 1), confidence: 1, observations: 3) == nil, "non-finite refused")
    check(detectorSurfaceBoxes(detectorSurfaceSelect(spread, peaks: [:])).count == 5, "one box per kept item")
    let mailbox = DetectorSurfaceBoxMailbox()
    mailbox.offer([b1]); check(mailbox.peek().count == 1, "mailbox peek")
    mailbox.close(); mailbox.offer([b1]); check(mailbox.peek().isEmpty, "closed mailbox is empty")

    // The 96 px floor: a crop of 96-159 px short side passes the lane gate and is a thumbnail only; MATCH keeps 160.
    func laneObject(size: Float) -> RoomColorObject { RoomColorObject(id: "o", category: "decor", transform: matrix_identity_float4x4 * simd_float4x4(columns: (SIMD4(1, 0, 0, 0), SIMD4(0, 1, 0, 0), SIMD4(0, 0, 1, 0), SIMD4(0, 0, -2, 1))), size: SIMD3(size, size, size)) }
    let small = laneObject(size: 0.24)   // ~ 1000 * 0.24 / 2 = 120 px
    if case .failure(let r) = roomCropGeometry(small, camera: laneCamera()) { check(r == .small, "MATCH refuses 120 px") } else { check(false, "MATCH must refuse 120 px") }
    guard case .success(let thumb) = roomCropGeometry(small, camera: laneCamera(), minShortSide: RoomSurfaceCropLimits.minShortSide) else { check(false, "lane accepts 120 px"); return }
    check(RoomSurfaceCropLimits.thumbOnly(shortSide: thumb.shortSide) && thumb.shortSide >= 96 && thumb.shortSide < 160, "120 px is thumbOnly")
    check(RoomSurfaceCropLimits.thumbOnly(shortSide: 159) && !RoomSurfaceCropLimits.thumbOnly(shortSide: 160) && RoomSurfaceCropLimits.minShortSide == 96, "thumbOnly below 160")
    if case .failure(let r) = roomCropGeometry(laneObject(size: 0.18), camera: laneCamera(), minShortSide: 96) { check(r == .small, "below 96 px is refused") } else { check(false, "90 px must be refused") }
    var entry = RoomCropEntry(bin: 1, score: 1, sharpness: 5, visibility: 1, distance: 2, boxInCrop: CGRect(x: 0, y: 0, width: 1, height: 1), frameTime: 1, ambientColorTemperature: nil)
    check(entry.json["thumbOnly"] == nil, "a MATCH crop has no thumbOnly key")
    entry.thumbOnly = true
    check(entry.json["thumbOnly"] as? Bool == true, "a thumbnail says so in the manifest")
    // At most three crops per cluster (a better crop of a kept bin still replaces).
    var bins = RoomCropBins()
    for bin in 0..<3 { bins.keep(RoomCropEntry(bin: bin, score: 1, sharpness: 5, visibility: 1, distance: 2, boxInCrop: .zero, frameTime: 1, ambientColorTemperature: nil)) }
    check(RoomSurfaceCropLimits.admits(kept: RoomCropBins(), bin: 4, score: 1, queued: [0, 1]) && !RoomSurfaceCropLimits.admits(kept: RoomCropBins(), bin: 4, score: 1, queued: [0, 1, 2]), "pending encodes count toward the three")
    check(RoomSurfaceCropLimits.admits(kept: bins, bin: 1, score: 2, queued: [1]) && !RoomSurfaceCropLimits.admits(kept: RoomCropBins(), bin: 5, score: 1, queued: [0, 1, 2]), "a queued bin can still be replaced by a better crop")
    check(!RoomSurfaceCropLimits.admits(kept: bins, bin: 4, score: 2) && RoomSurfaceCropLimits.admits(kept: bins, bin: 1, score: 2) && !RoomSurfaceCropLimits.admits(kept: bins, bin: 1, score: 0.5), "three crops per cluster")
    check(RoomSurfaceCropLimits.admits(kept: RoomCropBins(), bin: 5, score: 1), "an empty cluster admits")

    // The carrier: the RoomPlan object whose top holds the box never occludes it.
    func table(_ id: String, at p: SIMD3<Float>) -> RoomColorObject {
      RoomColorObject(id: id, category: "table", transform: simd_float4x4(columns: (SIMD4(1, 0, 0, 0), SIMD4(0, 1, 0, 0), SIMD4(0, 0, 1, 0), SIMD4(p.x, p.y, p.z, 1))), size: SIMD3(1.2, 0.7, 0.6))
    }
    let onTable = DetectorSurfaceBox(clusterId: "c", key: "decor", center: SIMD3(0.1, 0.85, -2), size: SIMD3(0.2, 0.3, 0.2), confidence: 1, observations: 4)  // bottom at 0.70
    check(detectorSurfaceCarrier(onTable, objects: [table("t1", at: SIMD3(0, 0.35, -2)), table("far", at: SIMD3(5, 0.35, -2))]) == "t1", "the table under the box carries it")
    check(detectorSurfaceCarrier(onTable, objects: [table("low", at: SIMD3(0, 0.2, -2))]) == nil && detectorSurfaceCarrier(onTable, objects: []) == nil, "a table whose top is far below, or none, carries nothing")

    // Commit ownership: own crops stay; an absorbed cluster hands its crops to a lead that has none; the rest is dropped.
    let lead = "11111111-0000-0000-0000-000000000001", absorbed = "22222222-0000-0000-0000-000000000002", absorbed2 = "33333333-0000-0000-0000-000000000003", stray = "44444444-0000-0000-0000-000000000004"
    let handOver = RoomSurfaceCropLimits.owners(crops: [absorbed: 2, absorbed2: 3, stray: 1], surfaceIds: [lead], merged: [absorbed: lead, absorbed2: lead])
    check(handOver.owners.count == 1 && handOver.owners[0].liveId == absorbed2 && handOver.owners[0].processedId == lead && handOver.dropped == 2, "the absorbed cluster with most crops hands them to the lead: \(handOver)")
    let own = RoomSurfaceCropLimits.owners(crops: [lead: 1, absorbed: 2], surfaceIds: [lead], merged: [absorbed: lead])
    check(own.owners.count == 1 && own.owners[0].liveId == lead && own.dropped == 1, "a lead with its own crops keeps them; the absorbed ones are dropped")
    check(RoomSurfaceCropLimits.owners(crops: [absorbed: 2], surfaceIds: [], merged: [absorbed: lead]).owners.isEmpty, "a lead that is not in the result takes nothing")

    // Recorder gates (the pure decision of `RoomCropRecorder`): the lane needs OBJECT_PHOTOS only and never GEN.
    let only = RoomCropGates(genEnvOff: false, objectPhotos: true, objectPhotosGen: false)
    check(!only.laneOff && only.genOff, "OBJECT_PHOTOS only: lane on, GEN off")
    let planOnly = roomCropFramePlan(candidates: 0, clusters: 0, laneBoxes: 3, gates: only)
    check(planOnly == RoomCropFramePlan(match: false, gen: false, lane: true) && planOnly.any, "OBJECT_PHOTOS only: a lane-only frame records lane crops and nothing else")
    check(roomCropFramePlan(candidates: 2, clusters: 2, laneBoxes: 3, gates: only) == RoomCropFramePlan(match: true, gen: false, lane: true), "with RoomPlan objects too: MATCH + lane, never GEN")
    let none = RoomCropGates(genEnvOff: false, objectPhotos: false)
    check(none.laneOff && roomCropFramePlan(candidates: 0, clusters: 0, laneBoxes: 3, gates: none) == RoomCropFramePlan(match: false, gen: false, lane: false), "no consent: no lane crops, nothing to do on a lane-only frame")
    check(!roomCropFramePlan(candidates: 0, clusters: 0, laneBoxes: 3, gates: none).any, "the early return holds without consent")
    check(roomCropFramePlan(candidates: 1, clusters: 1, laneBoxes: 0, gates: none) == RoomCropFramePlan(match: true, gen: true, lane: false), "GEN on with the lane off: unchanged")
    check(RoomCropGates(genEnvOff: true, objectPhotos: true).genOff && !RoomCropGates(genEnvOff: false, objectPhotos: false, objectPhotosGen: nil).genOff, "debug env switches GEN off; an unwired GEN consent leaves it as it was")
    check(roomCropFramePlan(candidates: 0, clusters: 0, laneBoxes: 0, gates: none) == RoomCropFramePlan(match: false, gen: false, lane: false), "nothing to record")

    marksUnchanged()
    byteBudgetUnchanged()
    cost()
    print("RoomSurfaceLaneTests OK")
  }

  /// The detector's marks and clusters with the lane fed alongside: byte-identical to the run without it (the lane owns its own accumulator).
  static func marksUnchanged() {
    let walls = [RoomWallSnapshot(identifier: "W", x: 0, y: 1.25, z: -2, yaw: 0, width: 4, height: 2.5, depth: 0.1)]
    func run(lane withLane: Bool) -> (marks: [String], clusters: String) {
      var clusters: [DetectorCluster] = []
      var lane = DetectorSurfaceLane(makeId: nextId)
      for i in 0..<60 {
        let jitter = Float(i % 5) * 0.01
        detectorFuse(&clusters, cls: "potted_plant", entry: plant, point: SIMD3(1 + jitter, 0, -1), size: SIMD2(0.5, 0.9), score: 0.9, surface: "floor", surfaceId: nil)
        detectorFuse(&clusters, cls: "potted_plant", entry: plant, point: SIMD3(-1, 0, 1 + jitter), size: SIMD2(0.5, 0.9), score: 0.85, surface: "floor", surfaceId: nil)
        detectorFuse(&clusters, cls: "chandelier", entry: chandelier, point: SIMD3(0, 2.5, 0 + jitter), size: SIMD2(0.6, 0.7), score: 0.95, surface: "ceiling", surfaceId: nil)
        if withLane {
          lane.process(frame([det(cushion, midX: 0.5 + CGFloat(jitter) / 10), det(lamp, midX: 0.3), det(decoration, midX: 0.7), det(microwave, score: 0.9)]))
          _ = detectorSurfaceBoxes(lane.selection())
        }
      }
      let plan = detectorMarkPlan(clusters, manual: [], liveWalls: walls)
      let ranked = detectorRankOrder(plan.clusters)
      let rows = detectorClusterRows(clusters, marked: plan.clusters, reasons: plan.reasons, ranked: ranked, c4: plan.c4)
      let json = String(data: try! JSONSerialization.data(withJSONObject: rows, options: [.sortedKeys]), encoding: .utf8)!
        .replacingOccurrences(of: "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", with: "ID", options: .regularExpression)
      let marks = ranked.filter { plan.reasons[$0] == "eligible" }.map { i -> String in
        let c = plan.clusters[i]; return "\(c.cls)|\(c.n)|\(c.maxScore)|\(c.position)|\(c.size)|\(String(describing: c.tier))"
      }
      if withLane { check(!lane.selection().suggestions.isEmpty, "the lane did run") }
      return (marks, json)
    }
    let off = run(lane: false), on = run(lane: true)
    check(off.marks.count >= 2, "the harness marks something: \(off.marks.count)")
    check(off.marks == on.marks, "marks identical with the lane on and off")
    check(off.clusters == on.clusters, "cluster rows byte-identical with the lane on and off")
  }

  /// A block at the byte ceiling thins exactly as it does without the lane: the lane's members go first, `clusters` and `detections` never change.
  static func byteBudgetUnchanged() {
    // Row arrays stay within their caps (3000 rows), so only the padding decides how close to the 1 MB ceiling the block is.
    func block(lane: Bool, pad: Int, tune: [Int] = [], detections rows: Int = 3000, laneRows: Int = 200) -> [String: Any] {
      let clusterRows = (0..<2500).map { i -> [String: Any] in ["cls": "potted_plant", "n": i, "maxScore": 0.9, "reason": "eligible", "clusterId": "id-\(i)"] }
      let padding = String(repeating: "x", count: pad)
      let detections = (0..<rows).map { i -> [String: Any] in ["t": Double(i), "cls": "potted_plant", "score": 0.9, "box": [0.1, 0.2, 0.3, 0.4], "note": padding] }
      var stats: [String: Any] = ["inferred": 1]
      for (i, n) in tune.enumerated() { stats["tune\(i)"] = String(repeating: "y", count: n) }
      var b: [String: Any] = ["stats": stats, "clusters": clusterRows, "detections": detections]
      if lane {
        b["surfaceClusters"] = (0..<laneRows).map { i -> [String: Any] in ["id": UUID().uuidString, "cls": "cushion", "n": i, "maxScore": 0.9, "position": [1.0, 2.0, 3.0], "size": [0.4, 0.4], "reason": "eligible"] }
        stats["surfaceLane"] = ["frames": 300, "peaks": ["cushion": ["count": 3]]] as [String: Any]; b["stats"] = stats
      }
      return b
    }
    func size(_ b: [String: Any]) -> Int { (try? JSONSerialization.data(withJSONObject: detectorJSONValue(b) as Any).count) ?? 0 }
    func data(_ v: Any?) -> Data { try! JSONSerialization.data(withJSONObject: v as Any, options: [.sortedKeys]) }
    var pad = 255
    while pad > 0 && size(block(lane: false, pad: pad)) >= detectorByteCeiling { pad -= 1 }
    check(pad > 0 && size(block(lane: false, pad: pad)) < detectorByteCeiling && size(block(lane: true, pad: pad)) >= detectorByteCeiling,
      "the harness block straddles the ceiling: pad \(pad), off \(size(block(lane: false, pad: pad))), on \(size(block(lane: true, pad: pad)))")
    // Fine-tune the lane-off block to within a few bytes of the ceiling (whole 255-character strings first, then one string to the byte).
    var tune: [Int] = []
    while size(block(lane: false, pad: pad, tune: tune + [255])) < detectorByteCeiling { tune.append(255) }
    var last = 0
    while last < 255 && size(block(lane: false, pad: pad, tune: tune + [last + 1])) < detectorByteCeiling { last += 1 }
    tune.append(last)
    let edge = size(block(lane: false, pad: pad, tune: tune))
    check(edge < detectorByteCeiling && detectorByteCeiling - edge <= 12, "lane-off block sits within 12 bytes of the ceiling: \(edge)")
    // The old design wrote `surfaceLaneDropped` into the block it measured: 26 bytes more than lane-off, which could thin `clusters`. The lane
    // members are set aside now, so the lane-on run is the lane-off run, whatever the margin.
    for lane in [200, 1] {
      let off = detectorBoundedJSON(block(lane: false, pad: pad, tune: tune))!, on = detectorBoundedJSON(block(lane: true, pad: pad, tune: tune, laneRows: lane))!
      check(data(off["clusters"]) == data(on["clusters"]) && data(off["detections"]) == data(on["detections"]), "clusters and detections identical at the ceiling edge (lane rows \(lane))")
      check(data(off["stats"]) == data((on["stats"] as! [String: Any]).filter { $0.key != "surfaceLaneDropped" }), "no other stats member differs")
      check(on["surfaceClusters"] == nil && (on["stats"] as! [String: Any])["surfaceLaneDropped"] as? Bool == true, "the lane log did not fit and was dropped last (lane rows \(lane))")
      check((on["stats"] as! [String: Any])["membersDropped"] == nil && (on["stats"] as! [String: Any])["detectionRowsDropped"] == nil, "nothing else was dropped for the lane")
    }
    // One byte under the ceiling for lane-off, the block just past it for lane-on is irrelevant now; lane-off already at/over the ceiling thins the same way.
    let bigOff = detectorBoundedJSON(block(lane: false, pad: 255))!, bigOn = detectorBoundedJSON(block(lane: true, pad: 255))!
    check(data(bigOff["clusters"]) == data(bigOn["clusters"]) && data(bigOff["detections"]) == data(bigOn["detections"]), "identical thinning when both are over the ceiling")
    check(size(bigOn) < detectorByteCeiling, "the lane members are put back only where the thinned block still fits (here: below the ceiling)")
    let under = detectorBoundedJSON(block(lane: true, pad: 5, detections: 100))!
    check((under["surfaceClusters"] as? [Any])?.count == 200 && (under["stats"] as! [String: Any])["surfaceLaneDropped"] == nil && (under["stats"] as! [String: Any])["surfaceLane"] != nil, "under the ceiling the lane log stays whole")
    // A block with a lane log that fits keeps it through the second call `completeScan` makes (`detectorFinishBlock` then the bound again).
    let again = detectorBoundedJSON(under)!
    check(data(again["surfaceClusters"]) == data(under["surfaceClusters"]), "the second bounding call keeps the lane log")
  }

  /// Worst case per inferred frame: 20 allowlisted detections against 200 live clusters and full raw + smoothed depth maps, with the box publish.
  static func cost() {
    var lane = DetectorSurfaceLane(makeId: nextId)
    let classes = [cushion, lamp, decoration, box, microwave, laneEntry("hob", "appliances.hob"), laneEntry("small_appliance", "appliances.small"),
      laneEntry("trash_can", "decor"), laneEntry("security_camera", "electronics"), laneEntry("smoke_detector", "electronics")]
    let raw = RoomDepthMap(width: 256, height: 192, depth: (0..<(256 * 192)).map { 1.5 + Float($0 % 97) * 0.005 }, confidence: [UInt8](repeating: 2, count: 256 * 192))!
    let smoothed = flatMap(2)
    // 200 clusters: 10 classes x 20 spots (the camera moves 0.3 m per frame, so every spot is a new cluster).
    func pose(_ x: Float) -> simd_float4x4 { var m = matrix_identity_float4x4; m.columns.3 = SIMD4(x, 0, 0, 1); return m }
    for k in 0..<20 {
      lane.process(DetectorSurfaceFrame(camera: laneCamera(pose(Float(k) * 0.3)), raw: raw, smoothed: smoothed, detections: classes.map { det($0, unit: SIMD2(0.05, 0.05)) }, hot: false))
    }
    check(lane.clusters.count == 200, "the cost run starts with 200 live clusters: \(lane.clusters.count)")
    var samples: [Double] = [], processSamples: [Double] = []
    for i in 0..<3000 {
      // 20 detections: two per class, both fusing into that spot's cluster (a search over the class's 20 clusters each).
      let frameDetections = classes.flatMap { e in [det(e, score: 0.85, midX: 0.5, unit: SIMD2(0.05, 0.05)), det(e, score: 0.9, midX: 0.53, unit: SIMD2(0.05, 0.05))] }
      let f = DetectorSurfaceFrame(camera: laneCamera(pose(Float(i % 20) * 0.3)), raw: raw, smoothed: smoothed, detections: frameDetections, hot: false)
      let start = CACurrentMediaTime()
      lane.process(f)
      let mid = CACurrentMediaTime()
      let mailbox = detectorSurfaceBoxes(lane.selection())
      samples.append((CACurrentMediaTime() - start) * 1000)
      processSamples.append((mid - start) * 1000)
      if i == 0 { check(lane.clusters.count == 200 && !mailbox.isEmpty, "the frames fuse into the 200 live clusters: \(lane.clusters.count)") }
    }
    let p50 = detectorPercentile(samples, 0.5)!, p95 = detectorPercentile(samples, 0.95)!, worst = samples.max()!
    let optimised = ProcessInfo.processInfo.environment["KEYIF_HOST_OPTIMISED"] != nil
    // The default -Onone build is far slower than the shipped code and only prints; the budget is checked in the -O build (`laneopt`).
    let limit = optimised ? detectorSurfaceCostBudgetMs : Double.greatestFiniteMagnitude
    print("COST surface lane (20 detections, \(lane.clusters.count) clusters, 256x192 raw+smoothed, selection and box publish included, \(optimised ? "-O" : "-Onone")): p50=\(String(format: "%.3f", p50)) ms p95=\(String(format: "%.3f", p95)) ms max=\(String(format: "%.3f", worst)) ms; process alone p95=\(String(format: "%.3f", detectorPercentile(processSamples, 0.95)!)) ms (budget \(optimised ? "\(limit) ms" : "none, -Onone"))")
    check(p95 <= limit, "lane p95 \(p95) ms over \(limit)")
  }
}
