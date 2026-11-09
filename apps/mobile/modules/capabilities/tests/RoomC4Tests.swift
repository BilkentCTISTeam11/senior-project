import Foundation
import CoreGraphics
import simd

// M9-1d C4 host tests (false mirror / chandelier / air-conditioner marks): the golden fixtures in `c4-fixtures/` (shared with
// `tools/m9-replay/test_replay.py`), neutrality when disabled, the enabled behaviour, the evidence counters (merge, serialisation, byte cap) and
// the ROI / box-top counters of `RoomDepthShadow.process`. Build: see tests/run-host-tests.sh (`c4`).

func check(_ condition: Bool, _ message: String) { if !condition { print("FAIL: " + message); exit(1) } }
func floatValue(_ any: Any?) -> Float { (any as? NSNumber)?.floatValue ?? 0 }
func vec3(_ any: Any?) -> SIMD3<Float> { let a = (any as? [NSNumber]) ?? []; return SIMD3(a[0].floatValue, a[1].floatValue, a[2].floatValue) }

struct Fixture {
  let name: String
  let json: [String: Any]
  let ctx: DetectorC4Context
  let walls: [RoomWallSnapshot]
  let clusters: [DetectorCluster]
  let ids: [String]
  var expect: [String: Any] { json["expect"] as? [String: Any] ?? [:] }
}

func loadFixtures() -> [Fixture] {
  let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("c4-fixtures")
  let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path))?.filter { $0.hasSuffix(".json") }.sorted() ?? []
  check(names.count >= 15, "fixtures found: \(names.count)")
  return names.map { file in
    let json = try! JSONSerialization.jsonObject(with: Data(contentsOf: dir.appendingPathComponent(file))) as! [String: Any]
    let room = json["room"] as! [String: Any]
    let walls = (room["walls"] as! [[String: Any]]).map {
      RoomWallSnapshot(identifier: $0["id"] as! String, x: Double(floatValue($0["x"])), y: Double(floatValue($0["y"])), z: Double(floatValue($0["z"])),
        yaw: Double(floatValue($0["yaw"])), width: Double(floatValue($0["width"])), height: Double(floatValue($0["height"])), depth: 0.1)
    }
    let openings = (room["openings"] as? [[String: Any]] ?? []).map {
      RoomOpeningSnapshot(identifier: $0["id"] as! String, parent: $0["parent"] as? String, x: Double(floatValue($0["x"])), y: Double(floatValue($0["y"])), z: Double(floatValue($0["z"])),
        yaw: Double(floatValue($0["yaw"])), width: Double(floatValue($0["width"])), height: Double(floatValue($0["height"])))
    }
    let objects = (room["objects"] as? [[String: Any]] ?? []).map { o -> RoomColorObject in
      let yaw = floatValue(o["yaw"]), c = vec3(o["center"])
      let t = simd_float4x4(columns: (SIMD4(cos(yaw), 0, -sin(yaw), 0), SIMD4(0, 1, 0, 0), SIMD4(sin(yaw), 0, cos(yaw), 0), SIMD4(c, 1)))
      return RoomColorObject(id: o["id"] as! String, category: o["category"] as! String, transform: t, size: vec3(o["size"]))
    }
    let ctx = DetectorC4Context(enabled: false, floor: floatValue(room["floor"]), ceiling: floatValue(room["ceiling"]), walls: walls, openings: openings, objects: objects)
    let classes = (json["classes"] as! [String: [String: Any]]).mapValues { c in
      (c["key"] as! String, (c["anchors"] as! [String]), c["glassProne"] as? Bool ?? false, floatValue(c["threshold"]))
    }
    var clusters: [DetectorCluster] = [], ids: [String] = []
    for row in json["clusters"] as! [[String: Any]] {
      let cls = row["cls"] as! String, spec = classes[cls]!
      let entry = RoomDetectorClass(cls: cls, key: spec.0, name: cls, anchors: spec.1, roomPlanDuplicate: false, threshold: spec.3, glassProne: spec.2)
      let surface = row["surface"] as! String
      var c = DetectorCluster(cls: cls, entry: entry, surface: surface, surfaceId: surface == "wall" ? walls[(row["wall"] as! NSNumber).intValue].identifier : nil)
      let p = vec3(row["position"]), size = (row["size"] as! [NSNumber]).map(\.floatValue)
      let n = (row["n"] as! NSNumber).intValue, score = floatValue(row["maxScore"])
      for i in 0..<n { c.add(point: p, size: SIMD2(size[0], size[1]), score: i == 0 ? score : 0.3) }
      if let ev = row["ev"] as? [String: Any] {
        var e = DetectorC4Evidence()
        func int(_ k: String) -> Int { (ev[k] as? NSNumber)?.intValue ?? 0 }
        e.obs = int("obs"); e.depthOk = int("depthOk"); e.invalid = int("invalid"); e.vetoed = int("vetoed")
        e.roiSamples = int("roiSamples"); e.roiBehind = int("roiBehind"); e.roiImage = int("roiImage"); e.nearPts = int("nearPts"); e.front = int("front")
        e.tops = (ev["tops"] as? [NSNumber] ?? []).map(\.floatValue); e.sizes = (ev["sizes"] as? [NSNumber] ?? []).map(\.floatValue)
        e.depths = (ev["depths"] as? [NSNumber] ?? []).map(\.floatValue); e.points = (ev["points"] as? [Any] ?? []).map(vec3)
        e.views = (ev["views"] as? [[String: Any]] ?? []).map { DetectorC4View(cam: vec3($0["cam"]), ray: vec3($0["ray"])) }
        c.c4 = e
      }
      clusters.append(c); ids.append(row["id"] as! String)
    }
    return Fixture(name: (file as NSString).deletingPathExtension, json: json, ctx: ctx, walls: walls, clusters: clusters, ids: ids)
  }
}

@main
struct RoomC4Tests {
  static func main() {
    let fixtures = loadFixtures()
    // 1. Golden fixtures (disabled mode: the log verdicts).
    var asserted = 0
    for fx in fixtures {
      let plan = detectorMarkPlan(fx.clusters, manual: [], liveWalls: fx.walls, liveOpenings: fx.ctx.openings, c4: fx.ctx)
      for (id, any) in fx.expect {
        let want = any as! [String: Any], index = fx.ids.firstIndex(of: id)!
        guard let v = plan.c4[index] else { check(false, "\(fx.name)/\(id): no verdict (old reason \(plan.reasons[index]))"); continue }
        if want.keys.contains("reject") { check((want["reject"] as? String) == v.reject, "\(fx.name)/\(id): reject \(v.reject ?? "nil") != \(want["reject"] ?? "nil")") }
        if let tiers = want["tierReasons"] as? [String] { check(Set(tiers) == Set(v.tierReasons), "\(fx.name)/\(id): tierReasons \(v.tierReasons) != \(tiers)") }
        if want.keys.contains("relabel") { check((want["relabel"] as? String) == v.relabel, "\(fx.name)/\(id): relabel \(v.relabel ?? "nil")") }
        if want.keys.contains("l4") { check((want["l4"] as? String) == v.l4, "\(fx.name)/\(id): l4 \(v.l4 ?? "nil")") }
        for (gate, state) in want["gates"] as? [String: String] ?? [:] { check(v.gates[gate] == state, "\(fx.name)/\(id): gate \(gate) \(v.gates[gate] ?? "nil") != \(state)"); asserted += 1 }
        asserted += 1
      }
      for pair in fx.json["merge"] as? [[String: Any]] ?? [] {
        let a = fx.clusters[fx.ids.firstIndex(of: pair["a"] as! String)!], b = fx.clusters[fx.ids.firstIndex(of: pair["b"] as! String)!]
        let state = detectorC4CeilingMerge(a, b, ctx: fx.ctx).state
        check(state == pair["state"] as? String, "\(fx.name): merge \(pair["a"]!)/\(pair["b"]!) \(state) != \(pair["state"]!)"); asserted += 1
      }
    }
    // 2. Neutrality: with C4 disabled the reasons, tiers and clusters are those of the old rules.
    for fx in fixtures {
      let old = detectorMarkPlan(fx.clusters, manual: [], liveWalls: fx.walls, liveOpenings: fx.ctx.openings)
      let logged = detectorMarkPlan(fx.clusters, manual: [], liveWalls: fx.walls, liveOpenings: fx.ctx.openings, c4: fx.ctx)
      check(old.reasons == logged.reasons, "\(fx.name): disabled C4 changed reasons \(old.reasons) -> \(logged.reasons)")
      check(zip(old.clusters, logged.clusters).allSatisfy { $0.tier == $1.tier && $0.n == $1.n && $0.position == $1.position && $0.clusterId.count == $1.clusterId.count }, "\(fx.name): disabled C4 changed clusters")
      check(old.c4.isEmpty && !logged.c4.isEmpty, "\(fx.name): verdicts only with a context")
    }
    // 3. Enabled: the rejects act before a slot is taken, a tier reason demotes, the C4 key limits apply, L2 gates the ceiling merge.
    do {
      let fx = fixtures.first { $0.name == "m5-m6" }!
      var ctx = fx.ctx; ctx.enabled = true
      let off = detectorMarkPlan(fx.clusters, manual: [], liveWalls: fx.walls, c4: fx.ctx), on = detectorMarkPlan(fx.clusters, manual: [], liveWalls: fx.walls, c4: ctx)
      let i = { (id: String) in fx.ids.firstIndex(of: id)! }
      check(on.reasons[i("M2")] == "duplicate" && on.reasons[i("GM")] == "glassFront" && on.reasons[i("RAC")] == "reflection", "enabled acts: \(on.reasons)")
      check(off.reasons[i("GM")] != "glassFront", "disabled does not: \(off.reasons)")
      check(on.reasons[i("GAC")] == "eligible" && on.clusters[i("GAC")].tier == "low", "a rejected mirror suppresses nothing; tier low from lowMount: \(on.reasons[i("GAC")]) \(on.clusters[i("GAC")].tier ?? "nil")")
      check(off.clusters.allSatisfy { $0.tier == nil }, "disabled sets no tier")
      // The TV no longer takes the mirror slot (keyLimit 2): 3 mirror-like walls, real ones win.
      let tv = fixtures.first { $0.name == "m3-tv" }!
      var tvCtx = tv.ctx; tvCtx.enabled = true
      check(detectorMarkPlan(tv.clusters, manual: [], liveWalls: tv.walls, c4: tvCtx).reasons == ["screen"], "enabled: the TV is a screen")
      check(detectorMarkPlan(tv.clusters, manual: [], liveWalls: tv.walls, c4: tv.ctx).reasons == ["eligible"], "disabled: the TV stays a mirror mark")
      // keyLimits: AC 4 -> 2 and chandelier 6 -> 3 only when enabled.
      let acs = fixtures.first { $0.name == "ac-a2" }!
      var acCtx = acs.ctx; acCtx.enabled = true
      let limited = detectorMarkPlan(acs.clusters, manual: [], liveWalls: acs.walls, keyLimits: ["climate.air_conditioner": 4], c4: acCtx)
      check(limited.reasons == ["eligible", "eligible", "eligible"] && limited.clusters.map(\.tier) == [nil, "low", "low"], "enabled: the verified AC is visible, the unverified and the 3-observation ones tier low: \(limited.reasons) \(limited.clusters.map { $0.tier ?? "-" })")
      let unlimited = detectorMarkPlan(acs.clusters, manual: [], liveWalls: acs.walls, keyLimits: ["climate.air_conditioner": 4], c4: acs.ctx).reasons
      check(unlimited.allSatisfy { $0 == "eligible" || $0 == "duplicate" }, "disabled keeps the old limit: \(unlimited)")
      // Rev 2.2: tier-low marks do not consume the C4 key limit (3 chandeliers): 4 clean ones take 3 slots, 2 near-wall ones (higher rank) stay out of them.
      let flush = fixtures.first { $0.name == "flush-crystal-chandelier" }!
      func moved(_ c: DetectorCluster, _ x: Float, z: Float, n: Int, keepEvidence: Bool) -> DetectorCluster {
        var m = DetectorCluster(cls: c.cls, entry: c.entry, surface: "ceiling", surfaceId: nil)
        for i in 0..<n { m.add(point: SIMD3(x, 2.7, z), size: SIMD2(0.55, 0.55), score: i == 0 ? 0.95 : 0.3) }
        if keepEvidence { m.c4 = c.c4 }
        return m
      }
      var chandeliers = (0..<4).map { moved(flush.clusters[0], Float($0) - 1.5, z: 1.5, n: 9, keepEvidence: true) }
      chandeliers += [moved(flush.clusters[0], -2.8, z: 0.3, n: 10, keepEvidence: false), moved(flush.clusters[0], 2.8, z: 0.3, n: 10, keepEvidence: false)]
      var flushCtx = flush.ctx; flushCtx.enabled = true
      let capped = detectorMarkPlan(chandeliers, manual: [], liveWalls: flush.walls, c4: flushCtx)
      check(capped.reasons == ["eligible", "eligible", "eligible", "keyLimit", "eligible", "eligible"] && capped.clusters[4].tier == "low" && capped.clusters[0].tier == nil,
        "enabled: 3 visible slots for the clean chandeliers, tier-low ones outside them: \(capped.reasons)")
      check(detectorMarkPlan(chandeliers, manual: [], liveWalls: flush.walls, c4: flush.ctx).reasons.filter { $0 == "keyLimit" }.isEmpty, "disabled: the old limit of 6 holds")
      // L2 gate: two ceiling chandeliers the old rules merge stay apart when enabled and their rays do not meet.
      let l2 = fixtures.first { $0.name == "l2-two-chandeliers" }!
      var l2Ctx = l2.ctx; l2Ctx.enabled = true
      let near = [l2.clusters[0], { var c = l2.clusters[1]; c.points = [SIMD3(0.5, 2.7, 1.5)]; return c }()]
      let merged = detectorMarkPlan(near, manual: [], liveWalls: l2.walls, c4: l2.ctx)
      check(merged.reasons.contains("merged"), "old rules merge the pair: \(merged.reasons)")
      check(!detectorMarkPlan(near, manual: [], liveWalls: l2.walls, c4: l2Ctx).reasons.contains("merged"), "enabled: L2 refuses a merge without meeting rays")
      check(merged.c4[0]?.l2 != nil || merged.c4[1]?.l2 != nil, "the logged verdict carries the L2 state: \(merged.c4.map { $0?.l2 ?? "nil" })")
    }
    // 4. Evidence: counters, vetoed observations, view admission, caps, merge, summary, serialisation size.
    do {
      var e = DetectorC4Evidence()
      let ray = SIMD3<Float>(0, 0, -1)
      func sample(_ i: Int, vetoed: Bool = false, cam: SIMD3<Float> = .zero, rayDir: SIMD3<Float> = SIMD3(0, 0, -1)) -> RoomDepthEvidenceSample {
        var s = RoomDepthEvidenceSample(clusterIndex: i); s.vetoed = vetoed; s.depthOk = !vetoed; s.roiSamples = 10; s.roiBehind = 4; s.roiImage = 3
        s.nearPts = 5; s.front = 2; s.topY = 2.4; s.size = 0.3; s.depthM = 2; s.point = SIMD3(1, 1.5, 2); s.view = DetectorC4View(cam: cam, ray: rayDir); return s
      }
      e.add(sample(0)); e.add(sample(0, vetoed: true)); e.add(sample(0, cam: SIMD3(0.1, 0, 0))); e.add(sample(0, cam: SIMD3(1, 0, 0), rayDir: simd_normalize(SIMD3(0.5, 0, -1))))
      let s = e.summary
      check(s.obs == 3 && s.vetoed == 1 && s.roiSamples == 30 && s.roiBehind == 12 && s.roiImage == 9 && s.nearPts == 15 && s.front == 6, "unvetoed counters, vetoed only counted: \(s.json)")
      check(s.views == 2 && s.spreadDeg > 20 && s.spreadDeg < 40, "a 0.1 m step with the same ray is no new view; the second is: \(s.views) \(s.spreadDeg)")
      check(s.topY == 2.4 && s.size == 0.3 && s.point != nil && s.residual == 0, "medians: \(s.json)")
      for i in 0..<40 { e.add(sample(0, cam: SIMD3(Float(i), 0, 0))) }
      check(e.tops.count <= DetectorC4.maxSamples && e.points.count <= DetectorC4.maxSamples && e.views.count <= DetectorC4.maxViews, "bounded lists")
      let back = DetectorC4Summary(json: s.json)
      check(back.obs == s.obs && back.roiBehind == s.roiBehind && back.views == s.views && back.point == s.point && abs((back.topY ?? 0) - 2.4) < 1e-4, "summary round trip")
      let bytes = (try? JSONSerialization.data(withJSONObject: detectorJSONValue(s.json) as Any).count) ?? 0
      check(bytes <= 260, "summary JSON size: \(bytes) B (about 100 B of counters plus the medians)")
      var other = DetectorC4Evidence(); other.add(sample(1, cam: SIMD3(0, 0, 3), rayDir: simd_normalize(SIMD3(0, 0.1, -1))))
      var sum = e; sum.merge(other)
      check(sum.obs == e.obs + 1 && sum.roiSamples == e.roiSamples + 10 && sum.views.count >= e.views.count, "merge sums the counters")
      _ = ray
      // A merged wall cluster carries the sum of its members' evidence.
      let wall = RoomWallSnapshot(identifier: UUID().uuidString, x: 0, y: 1.35, z: 0, yaw: 0, width: 6, height: 2.7, depth: 0.1)
      let mirrorEntry = RoomDetectorClass(cls: "mirror", key: "decor.mirror", name: "Ayna", anchors: ["WALL"], roomPlanDuplicate: false, threshold: 0.7, glassProne: false)
      func mirrorAt(_ x: Float, obs: Int) -> DetectorCluster {
        var c = DetectorCluster(cls: "mirror", entry: mirrorEntry, surface: "wall", surfaceId: wall.identifier)
        for _ in 0..<5 { c.add(point: SIMD3(x, 1.4, 0), size: SIMD2(0.6, 1.0), score: 0.9) }
        for _ in 0..<obs { c.c4.add(sample(0)) }
        return c
      }
      let plan = detectorMarkPlan([mirrorAt(0, obs: 3), mirrorAt(0.5, obs: 2)], manual: [], liveWalls: [wall])
      check(plan.reasons == ["eligible", "merged"] && plan.clusters[0].c4.obs == 5 && plan.clusters[0].c4.roiSamples == 50, "wall merge sums evidence: \(plan.reasons) \(plan.clusters[0].c4.obs)")
      var fused: [DetectorCluster] = []
      let first = detectorFuse(&fused, cls: "mirror", entry: mirrorEntry, point: .zero, size: SIMD2(1, 1), score: 0.9, surface: "wall", surfaceId: "w")
      let again = detectorFuse(&fused, cls: "mirror", entry: mirrorEntry, point: SIMD3(0.1, 0, 0), size: SIMD2(1, 1), score: 0.9, surface: "wall", surfaceId: "w")
      let apart = detectorFuse(&fused, cls: "mirror", entry: mirrorEntry, point: SIMD3(5, 0, 0), size: SIMD2(1, 1), score: 0.9, surface: "wall", surfaceId: "w")
      let bad = detectorFuse(&fused, cls: "mirror", entry: mirrorEntry, point: SIMD3(.nan, 0, 0), size: SIMD2(1, 1), score: 0.9, surface: "wall", surfaceId: "w")
      check(first == 0 && again == 0 && apart == 1 && bad == nil, "detectorFuse returns the cluster index")
    }
    // 5. Serialisation: the row, the byte cap sheds C4 rows first, the settings.
    do {
      let fx = fixtures.first { $0.name == "m1-behind-image" }!
      let plan = detectorMarkPlan(fx.clusters, manual: [], liveWalls: fx.walls, c4: fx.ctx)
      let row = detectorC4Row(plan.clusters[0], verdict: plan.c4[0])!
      check((row["ev"] as? [String: Any])?["roiBehind"] as? Int == 60 && ((row["would"] as? [String: Any])?["gates"] as? [String: String])?["M1"] == "pass", "row: \(row)")
      check(detectorC4Row(DetectorCluster(cls: "x", entry: RoomDetectorClass(cls: "x", key: "textiles.rug", name: "x", anchors: ["FLOOR"], roomPlanDuplicate: false), surface: "floor", surfaceId: nil), verdict: nil) == nil, "no row for other keys or n < 3")
      var rows: [[String: Any]] = (0..<400).map { _ in ["cls": "mirror", "n": 9, "c4": row] }
      rows += (0..<10).map { ["cls": "pad", "n": $0] }
      let fat = String(repeating: "x", count: 250)
      func size(_ block: [String: Any]) -> Int { (try? JSONSerialization.data(withJSONObject: block).count) ?? 0 }
      var block: [String: Any] = ["clusters": rows, "stats": [String: Any](), "placementDebug": [[String: Any]]()]
      let noC4 = ["clusters": rows.map { var r = $0; r.removeValue(forKey: "c4"); return r }, "stats": [String: Any](), "placementDebug": [[String: Any]]()] as [String: Any]
      let c4Bytes = size(block) - size(noC4)
      check(c4Bytes > 20_000, "the C4 rows are worth shedding: \(c4Bytes) B")
      // Padding so that the block is 1 KB over the cap with C4 rows and 10 KB under it without them.
      let count = (detectorByteCeiling - size(noC4) - 10_000) / 270
      block["placementDebug"] = (0..<count).map { ["t": $0, "pad": fat] as [String: Any] }
      check(size(block) >= detectorByteCeiling && size(["clusters": noC4["clusters"]!, "stats": [String: Any](), "placementDebug": block["placementDebug"]!]) < detectorByteCeiling, "fixture block: over the cap with C4 rows, under it without: \(size(block))")
      let bounded = detectorBoundedJSON(block)!
      let kept = bounded["clusters"] as! [[String: Any]]
      check(kept.count == rows.count && kept.allSatisfy { $0["c4"] == nil } && (bounded["stats"] as? [String: Any])?["c4Dropped"] as? Bool == true, "over the cap: C4 rows go first, no cluster row is lost")
      check((bounded["placementDebug"] as? [Any])?.count == count && (bounded["stats"] as? [String: Any])?["membersDropped"] == nil, "no other member was shed when dropping the C4 rows was enough")
      let settings = DetectorC4.settingsJSON(enabled: false)
      check(settings["enabled"] as? Bool == false && (settings["keyLimits"] as? [String: Int])?["decor.mirror"] == 2 && detectorJSONValue(settings) != nil, "settings.c4")
    }
    print("C4 fixtures: \(fixtures.count) files, \(asserted) assertions")
    print("RoomC4 tests passed (golden fixtures, disabled neutrality, enabled behaviour, evidence counters/merge/serialisation/byte cap)")
  }
}
