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

/// The exact number of golden fixtures; `tools/m9-replay/test_replay.py` asserts the same number, so a fixture added to one side only fails both.
let expectedFixtureCount = 41

func loadFixtures(directory: String = "c4-fixtures", count: Int? = expectedFixtureCount, only: String? = nil) -> [Fixture] {
  let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(directory)
  let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path))?.filter { $0.hasSuffix(".json") && (only == nil || $0 == only) }.sorted() ?? []
  if let count { check(names.count == count, "fixtures found: \(names.count), expected \(count)") }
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
      // Rev 2.6: the cluster mean top score and its second-choice classes (`alt` = {cls, key, n, meanScore}).
      if let mean = row["meanScore"] as? NSNumber { c.scoreSum = mean.floatValue * Float(n) }
      for a in row["alt"] as? [[String: Any]] ?? [] {
        c.altStats[a["cls"] as! String] = DetectorAltStat(key: a["key"] as! String, n: (a["n"] as! NSNumber).intValue, sum: floatValue(a["meanScore"]) * Float((a["n"] as! NSNumber).intValue))
      }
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

/// Every stored field of every cluster (size, positionOverride, mergedFrom, tier, evidence, ids...) and every reason, by reflection, so a new field is compared without a test change.
func markPlansEqual(_ a: DetectorMarkPlan, _ b: DetectorMarkPlan) -> Bool {
  a.reasons == b.reasons && a.clusters.count == b.clusters.count && zip(a.clusters, b.clusters).allSatisfy { String(reflecting: $0) == String(reflecting: $1) }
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
        if want.keys.contains("conflictDefault") { check((want["conflictDefault"] as? Bool) == v.conflictDefault, "\(fx.name)/\(id): conflictDefault \(String(describing: v.conflictDefault))") }
        if want.keys.contains("relabel") { check((want["relabel"] as? String) == v.relabel, "\(fx.name)/\(id): relabel \(v.relabel ?? "nil")") }
        if want.keys.contains("l4") { check((want["l4"] as? String) == v.l4, "\(fx.name)/\(id): l4 \(v.l4 ?? "nil")") }
        for (gate, state) in want["gates"] as? [String: String] ?? [:] { check(v.gates[gate] == state, "\(fx.name)/\(id): gate \(gate) \(v.gates[gate] ?? "nil") != \(state)"); asserted += 1 }
        asserted += 1
      }
      if let groups = fx.json["conflictGroups"] as? [[String: Any]] {
        // Rev 2.5: the groups (plants included, which have no verdict) as the enabled plan attaches them to the clusters.
        var ctx = fx.ctx; ctx.enabled = true
        let on = detectorMarkPlan(fx.clusters, manual: [], liveWalls: fx.walls, liveOpenings: ctx.openings, c4: ctx)
        var got: [String: (rule: String, members: Set<String>, preferred: Set<String>)] = [:]
        for (i, c) in on.clusters.enumerated() {
          guard let conflict = c.conflict else { continue }
          var g = got[conflict.group] ?? (conflict.rule, [], [])
          g.members.insert(fx.ids[i]); if conflict.preferred { g.preferred.insert(fx.ids[i]) }
          got[conflict.group] = g
          if conflict.source == "alt" { continue }
          let want = "cg-" + ([c.clusterId] + conflict.alternatives.compactMap(\.clusterId)).map { String($0.prefix(8)) }.sorted().joined(separator: "-")
          check(conflict.group == want, "\(fx.name): group id \(conflict.group) != \(want)")
        }
        func canon(_ rule: String, _ m: Set<String>, _ d: Set<String>) -> String { rule + "|" + m.sorted().joined(separator: ",") + "|" + d.sorted().joined(separator: ",") }
        let have = got.values.map { canon($0.rule, $0.members, $0.preferred) }.sorted()
        let wantGroups = groups.map { canon($0["rule"] as! String, Set($0["members"] as! [String]), Set($0["default"] as! [String])) }.sorted()
        check(have == wantGroups, "\(fx.name): conflict groups \(have) != \(wantGroups)")
        check(on.reasons.enumerated().allSatisfy { $0.element == "eligible" || on.clusters[$0.offset].conflict == nil }, "\(fx.name): a conflict member was dropped")
        asserted += groups.count
      }
      // Rev 2.6 (L8): the groups from the second-choice classes, computed on every cluster (`eligible` = all) and compared by id.
      if let alts = fx.json["altConflicts"] as? [[String: Any]] {
        let got = detectorC4AltConflicts(fx.clusters, eligible: Array(fx.clusters.indices), ctx: fx.ctx)
        for want in alts {
          let id = want["id"] as! String, i = fx.ids.firstIndex(of: id)!
          guard let c = got[i] else { check(false, "\(fx.name)/\(id): no alt conflict"); continue }
          check(c.preferred == (want["default"] as! Bool) && c.defaultCls == want["defaultCls"] as? String && c.decidedBy == want["decidedBy"] as? String && c.source == "alt"
            && c.group == "ca-" + String(fx.clusters[i].clusterId.prefix(8)) && c.alternatives.count == 1 && c.alternatives[0].clusterId == nil && c.alternatives[0].meanScore != nil,
            "\(fx.name)/\(id): alt conflict \(c.preferred) \(c.defaultCls ?? "nil") \(c.decidedBy ?? "nil")")
          asserted += 1
        }
        for id in fx.json["noAltConflict"] as? [String] ?? [] { check(got[fx.ids.firstIndex(of: id)!] == nil, "\(fx.name)/\(id): must not conflict"); asserted += 1 }
        // The enabled plan applies the group to the cluster and the mark / row JSON carry it; a disabled plan sets nothing.
        var on = fx.ctx; on.enabled = true
        let planOn = detectorMarkPlan(fx.clusters, manual: [], liveWalls: fx.walls, liveOpenings: on.openings, c4: on)
        let h1 = fx.ids.firstIndex(of: "H1")!
        let json = planOn.clusters[h1].conflict?.json
        check(json?["source"] as? String == "alt" && json?["defaultCls"] as? String == "air_conditioner" && json?["default"] as? Bool == false
          && (json?["alternatives"] as? [[String: Any]])?.first?["cls"] as? String == "air_conditioner" && planOn.reasons[h1] == "eligible", "enabled H1 conflict JSON: \(String(describing: json))")
        let rows = detectorClusterRows(fx.clusters, marked: planOn.clusters, reasons: planOn.reasons, ranked: detectorRankOrder(planOn.clusters), c4: planOn.c4)
        let h1Row = rows[detectorRankOrder(planOn.clusters).firstIndex(of: h1)!]
        check((h1Row["alternatives"] as? [[String: Any]])?.first?["cls"] as? String == "air_conditioner" && h1Row["meanScore"] != nil, "cluster row carries alternatives and meanScore")
        check(detectorMarkPlan(fx.clusters, manual: [], liveWalls: fx.walls, liveOpenings: on.openings, c4: fx.ctx).clusters.allSatisfy { $0.conflict == nil }, "disabled: no alt conflict applied")
        let off = detectorClusterRows(fx.clusters, marked: fx.clusters, reasons: planOn.reasons, ranked: detectorRankOrder(fx.clusters), c4: [])
        check(off.allSatisfy { $0["alternatives"] == nil && $0["meanScore"] == nil }, "no C4 members, no alternatives in the rows")
        asserted += 4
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
      check(markPlansEqual(old, logged), "\(fx.name): disabled C4 changed the plan")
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
    // 3b. Rev 2.3, enabled: relabel and L4 stay logged (a lone spot or an unlocated light is NOT demoted), M2 with M1 undecidable demotes instead of rejecting,
    // L2 gates only same-key ceiling lights.
    do {
      func enabledPlan(_ name: String, manual: [DetectorManualPoint] = []) -> (Fixture, DetectorMarkPlan) {
        let fx = fixtures.first { $0.name == name }!
        var ctx = fx.ctx; ctx.enabled = true
        return (fx, detectorMarkPlan(fx.clusters, manual: manual, liveWalls: fx.walls, liveOpenings: fx.ctx.openings, c4: ctx))
      }
      let (lone, lonePlan) = enabledPlan("spot-lone")
      check(lonePlan.c4[0]?.relabel == "lighting.spotlight" && lonePlan.c4[0]?.l4 == "low" && lonePlan.c4[0]?.tierReasons == ["loneSpot"], "the lone spot is still logged: \(lonePlan.c4[0]?.json ?? [:])")
      check(lonePlan.reasons == ["eligible"] && lonePlan.clusters[0].tier == nil && lonePlan.clusters[0].entry.key == lone.clusters[0].entry.key && lonePlan.c4[0]?.tierLow == false,
        "enabled: a small chandelier read as a lone spot is not demoted and keeps its key: \(lonePlan.clusters[0].tier ?? "nil")")
      let (_, spotPlan) = enabledPlan("spot-relabel")
      check(spotPlan.clusters.allSatisfy { $0.tier == nil && $0.entry.key == "lighting.chandelier" }, "enabled: a spot grid (L4 high) changes no key and no tier")
      var noDepth = fixtures.first { $0.name == "tall-chandelier" }!.clusters[0]
      noDepth.c4 = DetectorC4Evidence(); noDepth.n = 9
      let unlocatedFx = fixtures.first { $0.name == "tall-chandelier" }!
      var unlocatedCtx = unlocatedFx.ctx; unlocatedCtx.enabled = true
      let unlocated = detectorMarkPlan([noDepth], manual: [], liveWalls: unlocatedFx.walls, c4: unlocatedCtx)
      check(unlocated.c4[0]?.tierReasons == ["unlocated"] && unlocated.c4[0]?.gates["L4gap"] == "undecidable" && unlocated.clusters[0].tier == nil, "enabled: unlocated is logged, not demoting: \(unlocated.c4[0]?.json ?? [:])")
      let (_, undecidable) = enabledPlan("m2-undecidable-overlap")
      check(undecidable.reasons == ["eligible"] && undecidable.clusters[0].tier == "low" && undecidable.c4[0]?.reject == nil && undecidable.c4[0]?.tierReasons == ["storageOverlap"],
        "enabled: M2 with M1 undecidable is tier low storageOverlap, never glassFront: \(undecidable.reasons)")
      let (_, failed) = enabledPlan("m2-cabinet")
      check(failed.reasons == ["glassFront"], "enabled: M2 with M1 failing still rejects glassFront: \(failed.reasons)")
      // L2 scope: two ceiling clusters of another key (a track light, never a C4 light key) merge by the old rules even though their rays never meet.
      let l2 = fixtures.first { $0.name == "l2-two-chandeliers" }!
      var l2Ctx = l2.ctx; l2Ctx.enabled = true
      let trackEntry = RoomDetectorClass(cls: "track_light", key: "lighting.track", name: "Ray spot", anchors: ["CEILING"], roomPlanDuplicate: false, threshold: 0.7, glassProne: false)
      let tracks = [0.0, 0.1].map { x -> DetectorCluster in
        var c = DetectorCluster(cls: "track_light", entry: trackEntry, surface: "ceiling", surfaceId: nil)
        for i in 0..<6 { c.add(point: SIMD3(Float(x), 2.7, 1.5), size: SIMD2(0.4, 0.4), score: i == 0 ? 0.95 : 0.3) }
        return c
      }
      check(detectorMarkPlan(tracks, manual: [], liveWalls: l2.walls).reasons.contains("merged"), "the old rules merge the two track lights")
      check(detectorMarkPlan(tracks, manual: [], liveWalls: l2.walls, c4: l2Ctx).reasons.contains("merged"), "enabled: an undecidable L2 gate does not block another ceiling class")
      check(detectorMarkPlan(tracks, manual: [], liveWalls: l2.walls, c4: l2Ctx).c4.compactMap { $0 }.allSatisfy { $0.gates.keys.allSatisfy { $0 == "L6" } && $0.reject == nil }, "rev 2.5: lighting.track has an L6 verdict only (never L1-L4), undecidable without evidence")
    }
    // 3b. Rev 2.5 enabled behaviour: L6 rejects as `reflection`, L7 demotes, L5 / L7b reject nothing and ship `conflict` in the mark JSON.
    do {
      func enabled(_ name: String) -> (Fixture, DetectorMarkPlan) {
        let fx = fixtures.first { $0.name == name }!
        var ctx = fx.ctx; ctx.enabled = true
        return (fx, detectorMarkPlan(fx.clusters, manual: [], liveWalls: fx.walls, liveOpenings: ctx.openings, c4: ctx))
      }
      let (l6, l6On) = enabled("l6-reflection")
      let l6Off = detectorMarkPlan(l6.clusters, manual: [], liveWalls: l6.walls, c4: l6.ctx)
      let reflected = Set(["S_out", "C_out", "T_out", "L_out"])
      for (i, id) in l6.ids.enumerated() {
        check((l6On.reasons[i] == "reflection") == reflected.contains(id), "enabled L6: \(id) -> \(l6On.reasons[i])")
        check(l6Off.reasons[i] != "reflection", "disabled L6 changes nothing: \(id)")
      }
      let (l7, l7On) = enabled("l7-vacuum-plant")
      let v1 = l7.ids.firstIndex(of: "V1")!, v2 = l7.ids.firstIndex(of: "V2")!, p1 = l7.ids.firstIndex(of: "P1")!
      check(l7On.reasons[v1] == "eligible" && l7On.clusters[v1].tier == "low" && l7On.clusters[v2].tier == nil, "enabled L7: tall vacuum is tier low, never rejected")
      check(l7On.clusters[v1].conflict?.preferred == false && l7On.clusters[p1].conflict?.preferred == true && l7On.reasons[p1] == "eligible", "L7b: both stay, the plant is the default")
      let (l5, l5On) = enabled("l5-conflict-groups")
      let l5Off = detectorMarkPlan(l5.clusters, manual: [], liveWalls: l5.walls, c4: l5.ctx)
      check(l5Off.clusters.allSatisfy { $0.conflict == nil }, "disabled: no conflict field on any cluster")
      let a = l5.ids.firstIndex(of: "AC")!, f = l5.ids.firstIndex(of: "AF")!
      let mark = detectorRoomMark(l5On.clusters[f], liveWalls: l5.walls)!.json
      let conflict = mark["conflict"] as? [String: Any]
      check(l5On.reasons[a] == "eligible" && l5On.reasons[f] == "eligible" && conflict?["rule"] as? String == "fanChandelierTwin" && conflict?["default"] as? Bool == false
        && (conflict?["group"] as? String)?.hasPrefix("cg-") == true && (conflict?["alternatives"] as? [[String: Any]])?.first?["key"] as? String == "lighting.chandelier", "conflict JSON shape: \(mark)")
      check(detectorRoomMark(l5Off.clusters[f], liveWalls: l5.walls)!.json["conflict"] == nil, "disabled mark has no conflict")
      let rows = detectorClusterRows(l5.clusters, marked: l5On.clusters, reasons: l5On.reasons, ranked: detectorRankOrder(l5On.clusters), c4: l5On.c4)
      check(rows.filter { $0["conflict"] != nil }.count == 6, "cluster rows carry the conflict")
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
      // Rev 2.3 margin: with no C4 row at all, `settings.c4` and `stats.c4` (about 1 KB) alone push a block over the cap. They are shed (stats.c4 first,
      // then settings.c4) before any older member is thinned or dropped.
      let c4Stats: [String: Any] = ["clusters": 12, "wouldReject": ["glassFront": 2, "tooLow": 1], "wouldDemote": 5, "enabled": false]
      // `pad` bytes of older members as placementDebug rows (strings are capped at 256 characters, so many rows).
      func marginBlock(withC4: Bool, pad: Int) -> [String: Any] {
        var settingsBlock: [String: Any] = ["score": 0.25, "keyLimits": ["decor.mirror": 3]]
        var statsBlock: [String: Any] = ["framesSeen": 10]
        if withC4 { settingsBlock["c4"] = settings; statsBlock["c4"] = c4Stats }
        let fat = (0..<(pad / 270)).map { ["t": $0, "pad": String(repeating: "x", count: 250)] as [String: Any] }
        return ["settings": settingsBlock, "stats": statsBlock, "clusters": (0..<10).map { ["cls": "pad", "n": $0] as [String: Any] },
          "placementDebug": fat + [["t": -1, "pad": String(repeating: "y", count: min(pad % 270, 250))] as [String: Any]]]
      }
      // Sizes are those of the rounded block (`detectorBoundedJSON` rounds floats first).
      func rounded(_ block: [String: Any]) -> Int { size(detectorJSONValue(block) as! [String: Any]) }
      /// A pad with which the block without C4 members is exactly `target` bytes (within 1-2 bytes): bisect the pad.
      func pad(for target: Int) -> Int {
        var lo = 0, hi = 2_000_000
        while lo < hi { let mid = (lo + hi) / 2; if rounded(marginBlock(withC4: false, pad: mid)) < target { lo = mid + 1 } else { hi = mid } }
        return lo
      }
      let c4Cost = rounded(marginBlock(withC4: true, pad: 0)) - rounded(marginBlock(withC4: false, pad: 0))
      check(c4Cost > 700 && c4Cost < 2000, "settings.c4 + stats.c4 cost: \(c4Cost) B")
      for target in [detectorByteCeiling - 500, detectorByteCeiling - 100] {   // without C4: 500 B / 100 B under the cap; with it: about 0.5 KB / 0.9 KB over
        let padding = pad(for: target)
        let over = marginBlock(withC4: true, pad: padding)
        check(rounded(over) >= detectorByteCeiling && rounded(marginBlock(withC4: false, pad: padding)) < detectorByteCeiling, "margin block: over with C4 (\(rounded(over))), under without (\(rounded(marginBlock(withC4: false, pad: padding))))")
        let out = detectorBoundedJSON(over)!
        let outStats = out["stats"] as? [String: Any] ?? [:], outSettings = out["settings"] as? [String: Any] ?? [:]
        check(outStats["c4"] == nil && outSettings["c4"] == nil && outStats["c4Dropped"] as? Bool == true && outStats["membersDropped"] == nil && outStats["framesSeen"] as? Int == 10,
          "margin: both c4 members shed, c4Dropped recorded, nothing older touched: \(outStats.keys.sorted())")
        check((out["placementDebug"] as? [[String: Any]])?.count == padding / 270 + 1 && (out["clusters"] as? [Any])?.count == 10 && outSettings["keyLimits"] != nil, "margin: the older members are intact")
        check(size(out) < detectorByteCeiling, "margin: the result is under the cap: \(size(out))")
      }
      // stats.c4 goes before settings.c4: a block that only needs the (smaller) stats.c4 gone keeps settings.c4.
      var statsOnly = marginBlock(withC4: false, pad: 0); (statsOnly["stats"] as? [String: Any]).map { var m = $0; m["c4"] = c4Stats; statsOnly["stats"] = m }
      let statsCost = rounded(statsOnly) - rounded(marginBlock(withC4: false, pad: 0))
      // With both c4 members the block is over the cap by about 20 B. The pad size has small gaps (a full row jumps by 270 B, the last row is `min(pad % 270, 250)`
      // characters) and the bisection assumes it is monotonic, so it can land off whenever the c4 settings change size (rev 2.4 added two M3 constants):
      // take the first pad in a window around it that is 0-40 B over the cap.
      let partialStart = pad(for: detectorByteCeiling - c4Cost + 20)
      let found = ((max(0, partialStart - 600))..<(partialStart + 600)).first { let o = rounded(marginBlock(withC4: true, pad: $0)) - detectorByteCeiling; return o >= 0 && o <= 40 }
      check(found != nil, "partial block: a padding with 0-40 B over the cap exists near the bisection result \(partialStart)")
      let partialPad = found ?? partialStart
      let partial = marginBlock(withC4: true, pad: partialPad)
      check(rounded(partial) >= detectorByteCeiling && rounded(partial) - detectorByteCeiling < statsCost - 30, "partial block: over the cap by less than stats.c4 alone (\(statsCost) B): \(rounded(partial))")
      let partialOut = detectorBoundedJSON(partial)!
      check((partialOut["stats"] as? [String: Any])?["c4"] == nil && (partialOut["settings"] as? [String: Any])?["c4"] != nil, "stats.c4 is shed first; settings.c4 survives when that is enough")
    }
    // 6. Snapshot golden: the `clusters` rows of the raw-scan block for a realistic input (merging mirror boxes, a window opening, a ground-merged pair,
    // an A1c overlap, ...) with the `c4` members stripped equal the rows the code BEFORE C4 wrote (`c4-golden/pre-c4-rows.json`, regenerated by `regen.sh`
    // from ad492e1e~1), with no context, with a disabled one and with evidence on the clusters.
    do {
      let input = loadFixtures(directory: "c4-golden", count: nil, only: "snapshot-input.json")[0]
      let goldenURL = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("c4-golden/pre-c4-rows.json")
      let golden = (try! JSONSerialization.jsonObject(with: Data(contentsOf: goldenURL)) as! [String: Any])["clusters"] as! NSArray
      check(golden.count == input.clusters.count, "golden rows: \(golden.count) for \(input.clusters.count) clusters")
      func evidence() -> DetectorC4Evidence {
        var e = DetectorC4Evidence()
        var s = RoomDepthEvidenceSample(clusterIndex: 0); s.depthOk = true; s.roiSamples = 40; s.roiBehind = 20; s.roiImage = 12; s.nearPts = 12; s.front = 6
        s.topY = 2.6; s.size = 0.3; s.depthM = 2.5; s.point = SIMD3(0.5, 2.0, 1.5); s.view = DetectorC4View(cam: SIMD3(0, 1.5, 3), ray: SIMD3(0, 0, -1))
        for _ in 0..<4 { e.add(s) }
        return e
      }
      for (label, context, withEvidence) in [("no context", false, false), ("disabled context", true, false), ("disabled context with evidence", true, true)] {
        var clusters = input.clusters
        for i in clusters.indices { clusters[i].clusterId = "c\(i)"; if withEvidence { clusters[i].c4 = evidence() } }
        let c4 = context ? input.ctx : nil
        let plan = detectorMarkPlan(clusters, manual: [], liveWalls: input.walls, liveOpenings: input.ctx.openings, c4: c4)
        var marked = plan.clusters
        _ = detectorFlagRoomPlanOverlaps(&marked, reasons: plan.reasons, objects: input.ctx.objects)
        let rows = detectorClusterRows(clusters, marked: marked, reasons: plan.reasons, ranked: detectorRankOrder(marked), c4: plan.c4)
        let rowsWithC4 = rows.filter { $0["c4"] != nil }.count
        check(context || withEvidence ? rowsWithC4 > 0 : rowsWithC4 == 0, "\(label): C4 rows present only with a context or evidence (\(rowsWithC4))")
        if withEvidence { check(rowsWithC4 >= 6, "\(label): the rows carry c4 members to strip: \(rowsWithC4)") }
        let block = detectorBoundedJSON(["clusters": rows])!
        let stripped = (block["clusters"] as! [[String: Any]]).map { var r = $0; r.removeValue(forKey: "c4"); return r } as NSArray
        check(stripped.isEqual(golden), "\(label): rows without c4 differ from the pre-C4 golden")
      }
    }
    print("C4 fixtures: \(fixtures.count) files, \(asserted) assertions")
    print("RoomC4 tests passed (golden fixtures, disabled neutrality, enabled behaviour, evidence counters/merge/serialisation/byte cap)")
  }
}
