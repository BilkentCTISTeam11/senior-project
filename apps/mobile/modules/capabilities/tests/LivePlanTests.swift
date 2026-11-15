import Foundation
import CoreGraphics
import QuartzCore
import simd

// M9-6 S1-core live-plan host tests (synthetic numbers only; no frame, image, ARKit, RoomPlan or model):
// 1. the equivalence the live plan relies on: `detectorMarkPlan(c4: nil)` and the snapshot's disabled C4 context give identical reasons and clusters;
// 2. see = get: the live boxes are exactly the clusters the Done snapshot would save at that moment (minus the outside-room rule), the dashed ones exactly
//    the clusters `detectorFlagRoomPlanOverlaps` flags tier low;
// 3-7. RoomPlan overlap style, manual proximity, the outside-room rule, wall merges, no live cap;
// 8. the cadence rule and the statistics block.
// Build: see tests/run-host-tests.sh (`liveplan`).

func check(_ condition: Bool, _ message: String) { if !condition { print("FAIL: " + message); exit(1) } }

let lpRoom = PlacementRoom(walls: perfWalls, floorCorners: [SIMD3(-4, 0, -3), SIMD3(4, 0, -3), SIMD3(4, 0, 3), SIMD3(-4, 0, 3)], floors: 1)
let lpWallRoom = PlacementRoom(walls: perfWalls)
func lpTranslation(_ t: SIMD3<Float>) -> simd_float4x4 { var m = matrix_identity_float4x4; m.columns.3 = SIMD4(t.x, t.y, t.z, 1); return m }
let lpObjects = [RoomColorObject(id: "sofa", category: "sofa", transform: lpTranslation(SIMD3(-1, 0.45, 1)), size: SIMD3(2, 0.9, 1)),
  RoomColorObject(id: "storage", category: "storage", transform: lpTranslation(SIMD3(2, 1, -1)), size: SIMD3(1.5, 2, 1)),
  RoomColorObject(id: "table", category: "table", transform: lpTranslation(SIMD3(0.5, 0.4, -2)), size: SIMD3(1.2, 0.8, 1.2))]

/// A cluster seen `n` times at `point` with the given score and size.
func lpCluster(_ e: RoomDetectorClass, _ surface: String, _ point: SIMD3<Float>, wall: RoomWallSnapshot? = nil, n: Int = 5, score: Float = 0.9,
               size: SIMD2<Float> = SIMD2(0.4, 0.5), view: SIMD2<Float>? = nil) -> DetectorCluster {
  var c = DetectorCluster(cls: e.cls, entry: e, surface: surface, surfaceId: wall?.identifier)
  for i in 0..<n { c.add(point: point, size: size, score: i == 0 ? score : 0.6, view: view) }
  return c
}
func lpWallPoint(_ wall: RoomWallSnapshot, local: Float, y: Float) -> SIMD3<Float> {
  let normal = SIMD3(Float(sin(wall.yaw)), 0, Float(cos(wall.yaw))), axis = SIMD3(normal.z, 0, -normal.x)
  return SIMD3(Float(wall.x), Float(wall.y), Float(wall.z)) + axis * local + SIMD3(0, y - Float(wall.y), 0)
}
/// The snapshot's side (`RoomDetector.snapshot`): the plan with a disabled C4 context, the overlap flags, the eligible clusters by rank.
func lpSnapshot(_ clusters: [DetectorCluster], manual: [DetectorManualPoint] = perfManual, room: PlacementRoom = lpRoom, objects: [RoomColorObject] = lpObjects,
                keyLimits: [String: Int] = [:]) -> (plan: DetectorMarkPlan, marked: [DetectorCluster], eligible: [DetectorCluster]) {
  let ctx = DetectorC4Context(enabled: false, floor: room.floor, ceiling: room.ceiling, walls: perfWalls, openings: perfOpenings, objects: objects, footprint: room.edges)
  let plan = detectorMarkPlan(clusters, manual: manual, liveWalls: perfWalls, liveOpenings: perfOpenings, keyLimits: keyLimits, c4: ctx)
  var marked = plan.clusters
  detectorFlagRoomPlanOverlaps(&marked, reasons: plan.reasons, objects: objects)
  return (plan, marked, detectorRankOrder(marked).filter { plan.reasons[$0] == "eligible" }.map { marked[$0] })
}
func lpLive(_ clusters: [DetectorCluster], manual: [DetectorManualPoint] = perfManual, room: PlacementRoom = lpRoom, objects: [RoomColorObject] = lpObjects,
            keyLimits: [String: Int] = [:]) -> (plan: DetectorMarkPlan, output: RoomLiveBoxPlanOutput) {
  let plan = detectorMarkPlan(clusters, manual: manual, liveWalls: perfWalls, liveOpenings: perfOpenings, keyLimits: keyLimits, c4: nil)
  return (plan, detectorLiveBoxes(plan: plan, walls: perfWalls, room: room, objects: objects, ceilingHeight: 2.7))
}
/// The provisional box of a plan cluster as the production box builder makes it (nil for a wall cluster without a live wall).
func lpReferenceBox(_ c: DetectorCluster) -> DetectorClusterBox? {
  let normal: SIMD3<Float>? = c.surface == "wall" ? detectorSurfaceHit(surface: c.surface, surfaceId: c.surfaceId, position: c.position, liveWalls: perfWalls)?.normal : nil
  return detectorClusterBox(clusterId: c.clusterId, key: c.entry.key!, surface: c.surface, position: c.position, size: c.size, view: c.view, wallNormal: normal,
    ceilingHeight: 2.7, confidence: c.maxScore, observations: c.n)
}
/// Distance outside the 8 x 6 m rectangle (0 inside), independent of the polygon code under test.
func lpOutside(_ x: Float, _ z: Float) -> Float { hypot(max(abs(x) - 4, 0), max(abs(z) - 3, 0)) }

@main
struct LivePlanTests {
  static func main() {
    // The fixture: fuse-grown clusters plus extra clusters outside the floor polygon and an item inside each RoomPlan box.
    var clusters = perfFuseGrown(target: 300, seed: 0xF1A7_012C)
    // The fourth floor lamp is fused 0.25 m outside but is wide (0.8 m, so a 0.6 m deep box) and seen from inside the room: its box centre lies 0.3 m further
    // out, 0.55 m outside, so the rule (which tests the box centre, as JS tests the shifted xz) hides it although its fused point is within 0.5 m.
    let outsideFloor = [lpCluster(perfFloorLamp, "floor", SIMD3(5.2, 0, 0.5)), lpCluster(perfFloorLamp, "floor", SIMD3(4.3, 0, -1.8)),
      lpCluster(perfChandelier, "ceiling", SIMD3(6, 2.7, 1)), lpCluster(perfSpot, "ceiling", SIMD3(-4.3, 2.7, -2)),
      lpCluster(perfFloorLamp, "floor", SIMD3(4.25, 0, 1.9), size: SIMD2(0.8, 1.2), view: SIMD2(1, 0))]
    let insideRoomPlan = [lpCluster(perfPlant, "floor", SIMD3(-1, 0, 1)), lpCluster(perfFloorLamp, "floor", SIMD3(0.1, 0, 1), score: 0.95),
      lpCluster(perfRug, "floor", SIMD3(0.5, 0, -2), size: SIMD2(1.6, 1.2))]
    clusters += outsideFloor + insideRoomPlan

    // 1. The live plan equals the snapshot's plan with C4 off.
    let snapshot = lpSnapshot(clusters)
    let live = lpLive(clusters), plan = live.plan
    check(plan.reasons == snapshot.plan.reasons, "c4 nil and a disabled C4 context give identical reasons")
    check(plan.clusters.count == snapshot.plan.clusters.count && zip(plan.clusters, snapshot.plan.clusters).allSatisfy { a, b in
      a.clusterId == b.clusterId && a.position == b.position && a.size == b.size && a.n == b.n && a.merged == b.merged && a.surface == b.surface }, "and identical clusters (ids, positions, sizes)")
    let kinds = Set(plan.reasons)
    check(kinds.count >= 5 && kinds.contains("eligible") && kinds.contains("merged"), "the fixture reaches merges, duplicates and limits: \(kinds.sorted())")
    print("equivalence: \(plan.reasons.count) clusters, \(kinds.sorted())")

    // 2. See = get.
    let eligible = snapshot.eligible
    let hiddenByRule = eligible.filter { c in
      guard c.surface != "wall", let box = lpReferenceBox(c) else { return false }
      return lpOutside(box.center.x, box.center.z) > 0.5 + 1e-6  // the box centre, not the fused point
    }
    let shiftedLamp = eligible.first { $0.entry.key == "lighting.floor_lamp" && $0.position.x == 4.25 }
    check(shiftedLamp.map { lpOutside($0.position.x, $0.position.z) < 0.5 && lpReferenceBox($0).map { lpOutside($0.center.x, $0.center.z) > 0.5 } == true } == true
      && hiddenByRule.contains { $0.position.x == 4.25 }, "the fixture has a lamp whose fused point is inside the 0.5 m band but whose box centre is outside it")
    var refused = 0
    for c in eligible where c.surface == "wall" {
      var normal: SIMD3<Float>?
      normal = detectorSurfaceHit(surface: c.surface, surfaceId: c.surfaceId, position: c.position, liveWalls: perfWalls)?.normal
      if normal == nil { refused += 1 }
    }
    let expected = eligible.map(\.clusterId).filter { id in !hiddenByRule.contains { $0.clusterId == id } }
    check(!eligible.isEmpty && hiddenByRule.count >= 3, "the fixture has eligible clusters and some outside the room: \(eligible.count), \(hiddenByRule.count) outside")
    check(live.output.boxes.map(\.id) == expected && refused == 0, "the live box ids equal the snapshot's eligible cluster ids in rank order, minus the outside-room ones: \(live.output.boxes.count) vs \(expected.count)")
    check(live.output.hiddenOutside == hiddenByRule.count, "and the outside-room clusters are counted: \(live.output.hiddenOutside) vs \(hiddenByRule.count)")
    let flaggedIds = Set(snapshot.eligible.filter { $0.tier == "low" }.map(\.clusterId))
    let dashedIds = Set(live.output.boxes.filter { $0.style == .dashed }.map(\.id))
    check(!dashedIds.isEmpty && dashedIds == flaggedIds.subtracting(hiddenByRule.map(\.clusterId)), "every dashed box is exactly a cluster detectorFlagRoomPlanOverlaps flags: \(dashedIds.count) vs \(flaggedIds.count)")
    let byId = Dictionary(uniqueKeysWithValues: plan.clusters.map { ($0.clusterId, $0) })
    check(live.output.boxes.allSatisfy { $0.kind == .detector && $0.size.x > 0 && $0.size.y > 0 && $0.size.z > 0 && $0.label == byId[$0.id]?.entry.name }, "boxes are detector boxes labelled with the class name")
    var boxesMatch = true
    for box in live.output.boxes {
      let c = byId[box.id]!
      var normal: SIMD3<Float>?
      if c.surface == "wall" { normal = detectorSurfaceHit(surface: c.surface, surfaceId: c.surfaceId, position: c.position, liveWalls: perfWalls)?.normal }
      let reference = detectorClusterBox(clusterId: c.clusterId, key: c.entry.key!, surface: c.surface, position: c.position, size: c.size, view: c.view, wallNormal: normal,
        ceilingHeight: 2.7, confidence: c.maxScore, observations: c.n)!
      if reference.center != box.center || reference.size != box.size || reference.yaw != box.yaw || reference.anchor != box.anchor || box.normal != normal { boxesMatch = false }
    }
    check(boxesMatch, "each live box is the provisional box of its cluster (detectorClusterBox), with the wall normal on wall boxes")
    print("see = get: \(live.output.boxes.count) boxes (\(dashedIds.count) dashed), \(live.output.hiddenOutside) outside, \(live.output.hiddenManualIds.count) manual-hidden")

    // 3. RoomPlan overlap style: inside and at the edge are dashed; a wall item and a flat key are solid.
    do {
      let plant = lpCluster(perfPlant, "floor", SIMD3(-1, 0, 1))
      let atEdge = lpCluster(perfFloorLamp, "floor", SIMD3(0.1, 0, 1))  // 0.1 m outside the sofa: `edge`
      let far = lpCluster(perfPlant, "floor", SIMD3(-3, 0, -2))
      let rug = lpCluster(perfRug, "floor", SIMD3(0.5, 0, -2), size: SIMD2(1.6, 1.2))  // inside the table box but a flat key
      let curtain = lpCluster(perfCurtain, "wall", lpWallPoint(perfWalls[1], local: 0, y: 1.4), wall: perfWalls[1], size: SIMD2(1.2, 2))
      let out = lpLive([plant, atEdge, far, rug, curtain], manual: []).output
      check(out.boxes.count == 5, "all five are drawn: \(out.boxes.count)")
      check(out.boxes.first { $0.key == "decor.plant" && $0.center.x < -2 }?.style == .solid, "a plant far from every RoomPlan box is solid")
      check(out.boxes.filter { $0.style == .dashed }.count == 2, "a floor item inside a RoomPlan box (inside) and one 0.1 m from it (edge) are dashed")
      check(out.boxes.first { $0.key == "textiles.rug" }?.style == .solid && out.boxes.first { $0.key == "textiles.curtain" }?.style == .solid, "a flat key and a wall item are solid")
      // Style follows the flag: no RoomPlan objects means no dashed box.
      check(lpLive([plant, atEdge], manual: [], objects: []).output.boxes.allSatisfy { $0.style == .solid }, "without RoomPlan objects nothing is dashed")
    }

    // 4. Manual proximity: a manual point of the same family within 0.5 m removes the box and lists its id.
    do {
      let curtain = lpCluster(perfCurtain, "wall", lpWallPoint(perfWalls[0], local: -1, y: 1.4), wall: perfWalls[0], size: SIMD2(1.2, 2))
      let chandelier = lpCluster(perfChandelier, "ceiling", SIMD3(0, 2.7, 0))
      let bare = lpLive([curtain, chandelier], manual: []).output
      check(bare.boxes.count == 2 && bare.hiddenManualIds.isEmpty, "without manual marks both are drawn")
      let marked = lpLive([curtain, chandelier], manual: [DetectorManualPoint(key: "textiles.curtain", position: curtain.position + SIMD3(0.3, 0, 0))]).output
      check(marked.boxes.map(\.key) == ["lighting.chandelier"] && marked.hiddenManualIds == [curtain.clusterId], "a manual curtain within 0.5 m removes the curtain box and lists its id: \(marked.hiddenManualIds)")
      let family = lpLive([curtain, chandelier], manual: [DetectorManualPoint(key: "lighting.pendant", position: SIMD3(0.2, 2.6, 0))]).output
      check(family.boxes.map(\.key) == ["textiles.curtain"] && family.hiddenManualIds == [chandelier.clusterId], "the family counts: a manual pendant hides the chandelier box")
      let distant = lpLive([curtain, chandelier], manual: [DetectorManualPoint(key: "textiles.curtain", position: curtain.position + SIMD3(0.7, 0, 0))]).output
      check(distant.boxes.count == 2, "a manual mark 0.7 m away hides nothing")
      // The same ids come out of the snapshot as `manualProximity`.
      let snap = lpSnapshot([curtain, chandelier], manual: [DetectorManualPoint(key: "textiles.curtain", position: curtain.position + SIMD3(0.3, 0, 0))])
      check(snap.plan.reasons.contains("manualProximity") && !snap.eligible.contains { $0.clusterId == curtain.clusterId }, "the snapshot drops the same cluster as manualProximity")
    }

    // 5. Outside the room: only with a floor polygon, only FLOOR and CEILING, beyond 0.5 m.
    do {
      let near = lpCluster(perfFloorLamp, "floor", SIMD3(4.3, 0, 0))
      let far = lpCluster(perfFloorLamp, "floor", SIMD3(4.8, 0, -2))
      let ceiling = lpCluster(perfChandelier, "ceiling", SIMD3(0, 2.7, 3.7))
      let inside = lpCluster(perfPlant, "floor", SIMD3(0, 0, 0))
      let withFloor = lpLive([near, far, ceiling, inside], manual: [])
      check(lpRoom.polygonSource == "floor" && lpWallRoom.polygonSource == "walls", "the rooms have the polygon sources the test needs")
      check(withFloor.output.boxes.map(\.key).sorted() == ["decor.plant", "lighting.floor_lamp"], "the plant and the lamp 0.3 m outside stay: \(withFloor.output.boxes.map(\.key))")
      check(withFloor.output.boxes.contains { $0.center.x == 4.3 } && !withFloor.output.boxes.contains { $0.center.x > 4.6 }, "a floor lamp 0.3 m outside is shown, one 0.8 m outside is hidden")
      check(!withFloor.output.boxes.contains { $0.key == "lighting.chandelier" }, "a ceiling chandelier 0.7 m outside is hidden")
      check(withFloor.output.hiddenOutside == 2, "and both hidden ones are counted: \(withFloor.output.hiddenOutside)")
      // The rule tests the box centre: a wide lamp fused 0.25 m outside, seen from the room, is 0.55 m outside; the same lamp seen from outside is shown.
      let wide = lpCluster(perfFloorLamp, "floor", SIMD3(4.25, 0, 1.9), size: SIMD2(0.8, 1.2), view: SIMD2(1, 0))
      let wideOut = lpLive([wide], manual: []).output
      check(wideOut.boxes.isEmpty && wideOut.hiddenOutside == 1, "a box whose centre is 0.55 m outside is hidden although its fused point is 0.25 m outside")
      let wideIn = lpCluster(perfFloorLamp, "floor", SIMD3(4.25, 0, 1.9), size: SIMD2(0.8, 1.2), view: SIMD2(-1, 0))
      check(lpLive([wideIn], manual: []).output.boxes.count == 1, "the same lamp seen from the other side has its centre 0.05 m inside and is shown")
      let withWalls = lpLive([near, far, ceiling, inside], manual: [], room: lpWallRoom)
      check(withWalls.output.boxes.count == 4 && withWalls.output.hiddenOutside == 0, "with a wall-derived polygon no outside rule applies")
      // A wall item beside the room is never hidden by the rule.
      let wallItem = lpCluster(perfCurtain, "wall", lpWallPoint(perfWalls[0], local: 0, y: 1.4), wall: perfWalls[0], size: SIMD2(1.2, 2))
      check(lpLive([wallItem], manual: []).output.boxes.count == 1, "wall boxes keep the clamp and are not subject to the rule")
    }

    // 6. Merge: two overlapping curtain fragments on one wall give one merged box (the lead's id).
    do {
      let a = lpCluster(perfCurtain, "wall", lpWallPoint(perfWalls[0], local: -0.5, y: 1.4), wall: perfWalls[0], n: 6, score: 0.95, size: SIMD2(1.2, 2.2))
      let b = lpCluster(perfCurtain, "wall", lpWallPoint(perfWalls[0], local: 0.4, y: 1.4), wall: perfWalls[0], n: 4, score: 0.9, size: SIMD2(1.2, 2.2))
      let out = lpLive([a, b], manual: []).output
      check(out.boxes.count == 1 && out.boxes[0].id == a.clusterId, "overlapping fragments give one box with the lead's id: \(out.boxes.map(\.id))")
      check(out.boxes[0].size.x > 1.9, "the merged box spans both fragments: \(out.boxes[0].size.x)")
      let alone = lpLive([a], manual: []).output.boxes
      check(alone.count == 1 && alone[0].size.x < 1.3, "a lone fragment keeps its own width")
    }

    // 7. No live cap beyond the plan's own limit.
    do {
      let keys = ["decor.plant", "lighting.floor_lamp", "furniture.shelf", "decor.vase", "decor.sculpture", "decor.clock", "decor.basket", "decor.candle", "decor.bust"]
      var many: [DetectorCluster] = []
      for (k, key) in keys.enumerated() {
        let e = perfEntry("cls\(k)", key, ["FLOOR"])
        for j in 0..<5 { many.append(lpCluster(e, "floor", SIMD3(-3.6 + Float(k) * 0.9, 0, -2.6 + Float(j) * 1.3), size: SIMD2(0.3, 0.4))) }
      }
      check(many.count == 45, "45 clusters")
      let all = lpLive(many, manual: [], room: lpWallRoom, objects: [])
      check(all.output.boxes.count == 45 && all.plan.reasons.allSatisfy { $0 == "eligible" }, "45 eligible clusters give 45 boxes, no cap of 30: \(all.output.boxes.count), \(Set(all.plan.reasons))")
      let manual = (0..<20).map { DetectorManualPoint(key: "textiles.rug", position: SIMD3(100 + Float($0) * 3, 0, 100)) }
      let capped = lpLive(many, manual: manual, room: lpWallRoom, objects: [])
      check(capped.output.boxes.count == detectorMarkLimit - 20, "with 20 manual marks the plan's limit leaves 40 boxes: \(capped.output.boxes.count)")
      let snap = lpSnapshot(many, manual: manual, room: lpWallRoom, objects: [])
      check(snap.eligible.map(\.clusterId) == capped.output.boxes.map(\.id), "and they are the snapshot's eligible clusters, in rank order")
      // The per-key limit still applies: seven plants of one key keep six.
      let plants = (0..<7).map { lpCluster(perfPlant, "floor", SIMD3(-3.5 + Float($0) * 1.1, 0, 2)) }
      check(lpLive(plants, manual: [], room: lpWallRoom, objects: []).output.boxes.count == 6, "the per-key limit (6) applies")
    }

    // 8. The cadence rule and the statistics block.
    do {
      for (ms, interval) in [(1.0, 0.9), (40.0, 1.0), (100.0, 2.5), (400.0, 5.0)] as [(Double, Double)] {
        check(abs(detectorLivePlanInterval(lastPlanMs: ms) - interval) < 1e-9, "interval for \(ms) ms is \(interval) s")
      }
      var stats = RoomLivePlanStats()
      check(stats.plans == 0 && (stats.json["planMs"] as? [String: Any])?["p95"] is NSNull, "empty stats have null latency")
      stats.record(planMs: 2, interval: 0.9, clusters: 300, output: live.output)
      stats.record(planMs: 40, interval: 1.0, clusters: 310, output: RoomLiveBoxPlanOutput(boxes: [], laneBoxes: [], hiddenManualIds: ["a", "b"], hiddenOutside: 3))
      let json = stats.json
      let latency = json["planMs"] as! [String: Any]
      check(json["plans"] as? Int == 2 && json["intervalMax"] as? Double == 1.0 && json["clustersMax"] as? Int == 310 && json["boxesMax"] as? Int == live.output.boxes.count
        && json["dashedMax"] as? Int == dashedIds.count && json["hiddenManualMax"] as? Int == 2 && json["hiddenOutsideMax"] as? Int == max(live.output.hiddenOutside, 3)
        && json["laneBoxesMax"] as? Int == 0 && latency["max"] as? Double == 40, "the statistics keep the maxima and the latency: \(json)")
      check(detectorJSONValue(json) != nil && JSONSerialization.isValidJSONObject(json), "the block is numbers only and passes the JSON whitelist")
      for (key, value) in json where key != "planMs" { check(value is Int || value is Double, "\(key) is a number") }
    }

    // Informational: the cost of the conversion (box builder, flag copy, rank order) next to the plan on the fuse-grown 1200 fixture.
    do {
      let big = perfFuseGrown(target: 1200, seed: 0xF1A7_04B0)
      let planStart = CACurrentMediaTime()
      let bigPlan = detectorMarkPlan(big, manual: perfManual, liveWalls: perfWalls, liveOpenings: perfOpenings, keyLimits: [:], c4: nil)
      let planMs = (CACurrentMediaTime() - planStart) * 1000
      var samples: [Double] = []
      for _ in 0..<5 {
        let start = CACurrentMediaTime()
        _ = detectorLiveBoxes(plan: bigPlan, walls: perfWalls, room: lpRoom, objects: lpObjects, ceilingHeight: 2.7)
        samples.append((CACurrentMediaTime() - start) * 1000)
      }
      print("COST detectorLiveBoxes (1200 clusters, -Onone, informational): \(String(format: "%.3f", detectorPercentile(samples, 0.5)!)) ms; the plan itself \(String(format: "%.1f", planMs)) ms")
    }
    print("LivePlanTests OK")
  }
}
