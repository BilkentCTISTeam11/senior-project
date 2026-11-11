import Foundation
import AppleArchive
import CoreGraphics
import CoreML
import CoreVideo
import System
import simd

/// M9-1d C4 neutrality (every marking case in this file): each plan runs twice, without a C4 context (the pre-C4 call) and with a DISABLED non-nil
/// context (the production path), and every reason and every stored field of every cluster (size, positionOverride, mergedFrom, tier, ids...) must
/// be identical. The pre-C4 result is returned, so the case assertions below still judge the old rules.
var markNeutralityRuns = 0
func markPlan(_ clusters: [DetectorCluster], manual: [DetectorManualPoint], liveWalls: [RoomWallSnapshot], liveOpenings: [RoomOpeningSnapshot] = [],
              keyLimits: [String: Int] = [:], limit: Int = detectorMarkLimit) -> DetectorMarkPlan {
  let old = detectorMarkPlan(clusters, manual: manual, liveWalls: liveWalls, liveOpenings: liveOpenings, keyLimits: keyLimits, limit: limit)
  func box(_ id: String, _ category: String, _ x: Float, _ y: Float, _ z: Float, _ size: SIMD3<Float>) -> RoomColorObject {
    RoomColorObject(id: id, category: category, transform: simd_float4x4(columns: (SIMD4(1, 0, 0, 0), SIMD4(0, 1, 0, 0), SIMD4(0, 0, 1, 0), SIMD4(x, y, z, 1))), size: size)
  }
  let top = liveWalls.map { Float($0.y + $0.height / 2) }.max() ?? 2.7
  // A storage box and a television so the M2 / M3 geometry runs too (logged only: nothing below may change).
  let ctx = DetectorC4Context(enabled: false, floor: 0, ceiling: top, walls: liveWalls, openings: liveOpenings,
    objects: [box("neutral-storage", "storage", 0, 1, 0, SIMD3(1, 2, 0.6)), box("neutral-tv", "television", 0.5, 1.2, 0, SIMD3(1, 0.6, 0.1))])
  let logged = detectorMarkPlan(clusters, manual: manual, liveWalls: liveWalls, liveOpenings: liveOpenings, keyLimits: keyLimits, limit: limit, c4: ctx)
  assert(old.reasons == logged.reasons, "disabled C4 changed the reasons \(old.reasons) -> \(logged.reasons)")
  assert(old.clusters.count == logged.clusters.count && zip(old.clusters, logged.clusters).allSatisfy { String(reflecting: $0) == String(reflecting: $1) }, "disabled C4 changed a cluster")
  assert(old.c4.isEmpty && logged.c4.count == clusters.count, "verdicts only with a context")
  markNeutralityRuns += 1
  return old
}
func markReasons(_ clusters: [DetectorCluster], manual: [DetectorManualPoint], liveWalls: [RoomWallSnapshot], liveOpenings: [RoomOpeningSnapshot] = [],
                 keyLimits: [String: Int] = [:], limit: Int = detectorMarkLimit) -> [String] {
  markPlan(clusters, manual: manual, liveWalls: liveWalls, liveOpenings: liveOpenings, keyLimits: keyLimits, limit: limit).reasons
}

@main
struct RoomDetectorTests {
  static func main() async throws {
    func near(_ a: CGPoint, _ b: CGPoint) { assert(abs(a.x - b.x) < 0.001 && abs(a.y - b.y) < 0.001) }
    let expected = [CGPoint(x: 240, y: 80), CGPoint(x: 80, y: 560), CGPoint(x: 80, y: 80), CGPoint(x: 560, y: 240)]
    for (index, orientation) in DetectorOrientation.allCases.enumerated() {
      let g = DetectorGeometry(width: 8, height: 4, orientation: orientation)
      let marker = CGPoint(x: 1, y: 1)
      near(marker.applying(g.transform), expected[index])
      near(marker.applying(g.transform).applying(g.transform.inverted()), marker)
      let box = CGRect(x: 20, y: 40, width: 60, height: 100)
      near(g.sensorAnchor(box, key: "lighting.chandelier", anchor: "CEILING").applying(g.transform), CGPoint(x: 50, y: 40))
      near(g.sensorAnchor(box, key: "seating.chair", anchor: "FLOOR").applying(g.transform), CGPoint(x: 50, y: 140))
      near(g.sensorAnchor(box, key: "decor.mirror", anchor: "WALL").applying(g.transform), CGPoint(x: 50, y: 90))
      for key in ["lighting.ceiling", "lighting.spotlight", "lighting.track", "textiles.rug"] {
        near(g.sensorAnchor(box, key: key, anchor: "CEILING").applying(g.transform), CGPoint(x: 50, y: 90))
      }
    }
    assert(detectorResultFresh(timestamp: 10, now: 10.5))
    assert(!detectorResultFresh(timestamp: 10, now: 12))
    assert(!detectorResultFresh(timestamp: .nan, now: 12))
    assert(detectorFreshness(effectiveRate: 2) == 1)
    assert(detectorFreshness(effectiveRate: 1) == 1.5)
    assert(detectorFreshness(effectiveRate: 0) == 1)
    assert(detectorResultFresh(timestamp: 10, now: 11.25, effectiveRate: 1))
    assert(!detectorResultFresh(timestamp: 10, now: 11.25, effectiveRate: 2))
    assert(!detectorResultFresh(timestamp: 10, now: 11.6, effectiveRate: 1))
    assert(detectorClassesFromJSON(nil) == nil)
    assert(detectorClassesFromJSON("not json") == nil)
    assert(detectorClassesFromJSON(String(repeating: " ", count: 65537)) == nil)
    assert(detectorClassesFromJSON("[]")?.count == 0)
    assert(detectorClassesFromJSON("[{\"cls\":\"spotlight\",\"key\":\"lighting.spotlight\",\"name\":\"Spot\",\"anchors\":[\"CEILING\"],\"roomPlanDuplicate\":false}]")?.count == 1)
    // Non-square box + asymmetric intrinsics/resolution catch swapped sensor-axis sizes.
    for orientation in DetectorOrientation.allCases {
      let g = DetectorGeometry(width: 800,height: 400,orientation: orientation)
      let fx: Float = 1000, fy: Float = 600
      let box = CGRect(x: 0,y: 0,width: 80,height: 160)
      let size = g.uprightSize(box, distance: 2, resolution: CGSize(width: 1600,height: 800),fx: fx,fy: fy)
      let expected = g.swapsAxes ? SIMD2<Float>(2.0 / 3, 0.8) : SIMD2<Float>(0.4, 4.0 / 3)
      assert(simd_length(size - expected) < 0.0001)
    }
    // Adaptive frame sampling must retain late rows far beyond the caps, with exact drop counts.
    for (capacity, batchSize) in [(16,1), (60,7), (1500,1), (3000,20)] {
      var log = DetectorRowLog(capacity: capacity)
      let totalFrames = 20000
      for frame in 1...totalFrames {
        log.append(frame: frame, rows: (0..<batchSize).map { ["t": frame, "n": $0, "post": 2.5] })
        assert(log.rows.count <= capacity)
        if frame < capacity / (2 * batchSize) { assert(log.interval == 1 && log.rowsDropped == 0) }
      }
      let rows = log.rows
      let times = rows.map { $0["t"] as! Int }
      assert(log.interval > 1 && times.min()! < totalFrames / 2 && times.max()! > totalFrames * 3 / 4)
      assert(log.rowsDropped == totalFrames * batchSize - rows.count)
      assert(rows.allSatisfy { $0["post"] as? Double == 2.5 })
    }
    // Optional arguments: a compiled model path, and `--bundle <dir>` holding a real `.aar` + model.json (read-only).
    let arguments = Array(CommandLine.arguments.dropFirst())
    let bundleIndex = arguments.firstIndex(of: "--bundle")
    let bundle = bundleIndex.flatMap { arguments.indices.contains($0 + 1) ? arguments[$0 + 1] : nil }
    if let modelPath = arguments.first, !modelPath.hasPrefix("--") {
      let config = MLModelConfiguration(); config.computeUnits = .cpuOnly
      let model = try MLModel(contentsOf: URL(fileURLWithPath: modelPath), configuration: config)
      guard let names = detectorModelLabels(model.modelDescription) else { fatalError("MODEL_CONTRACT") }
      print("Local model contract passed; class count: \(names.count)")
    }
    assert(!detectorContract(labels: ["chair"], inputSize: "640x640", letterbox: nil, image: [640,640], boxes: [1,1,4], scores: [1,1,1]))
    let contractLabels = ["chair", "table"]
    assert(detectorContract(labels: contractLabels, inputSize: "640x640", letterbox: "bottom-right, padding 114", image: [640, 640], boxes: [1, 8400, 4], scores: [1, 8400, 2]))
    for (labels, input, image, boxes, scores) in [([], "640x640", [640,640], [1,8400,4], [1,8400,2]),
      (contractLabels,"320x320",[640,640],[1,8400,4],[1,8400,2]), (contractLabels,"640x640",[],[1,8400,4],[1,8400,2]),
      (contractLabels,"640x640",[640,640],[],[1,8400,2]), (contractLabels,"640x640",[640,640],[1,8400,4],[1,8400,3]),
      (contractLabels,"640x640",[640,640],[1,8400,4],[1,8401,2])] {
      assert(!detectorContract(labels: labels, inputSize: input, letterbox: "bottom-right, padding 114", image: image, boxes: boxes, scores: scores))
    }
    assert(detectorPercentile([], 0.95) == nil)
    assert(detectorPercentile([.nan, .infinity], 0.5) == nil)
    assert(detectorPercentile((1...100).map(Double.init), 0.95) == 95)
    let rawBoxes: [[Float]] = [[50,50,40,40],[51,50,40,40],[50,50,40,40],[500,500,10,10],[20,20,-1,10]]
    let rawScores: [[Float]] = [[0.9,0.8],[0.8,0.2],[0.1,0.7],[0.9,0.1],[0.9,0.1]]
    let decoded = detectorDecode(anchors: 5, classes: 2, image: CGRect(x: 0,y: 0,width: 640,height: 320), box: { rawBoxes[$0][$1] }, score: { rawScores[$0][$1] })
    assert(decoded.count == 2 && decoded.map(\.cls) == [0,1])
    // Rev 2.6: the best other class rides along only when it is >= 0.5 x the top and >= 0.2 (anchor 1: 0.2 < 0.4; anchor 2: 0.1 < 0.2); never the top class itself.
    assert(decoded[0].alt == DetectorAlt(cls: 1, score: 0.8) && decoded[1].alt == nil)
    let fused3 = [[0.6,0.45,0.1],[0.6,0.29,0.1],[0.6,0.3,0.31],[0.19,0.1,0.18]].map { $0.map(Float.init) }
    let altDecoded = (0..<4).map { a in detectorDecode(anchors: 1, classes: 3, image: CGRect(x: 0,y: 0,width: 640,height: 320), box: { _, i in [50, 50, 40, 40][i] }, score: { _, c in fused3[a][c] }).first }
    assert(altDecoded[0]?.alt == DetectorAlt(cls: 1, score: 0.45) && altDecoded[1]?.alt == nil && altDecoded[2]?.alt == DetectorAlt(cls: 2, score: 0.31)
      && altDecoded[2]?.alt?.cls != altDecoded[2]?.cls && altDecoded[3] == nil, "ratio gate 0.5 x top, floor 0.2")
    // Cluster aggregation: a second choice counts as an alternative from 40 % of the observations; the mean uses the alternative's own scores.
    do {
      let tv = RoomDetectorClass(cls: "mirror", key: "decor.mirror", name: "Ayna", anchors: ["WALL"], roomPlanDuplicate: false)
      var cs: [DetectorCluster] = []
      for i in 0..<10 {
        let alt: DetectorAltObservation? = i < 4 ? DetectorAltObservation(cls: "television", key: "electronics.television", score: i == 0 ? 0.6 : 0.5) : (i == 4 ? DetectorAltObservation(cls: "painting_frame", key: "decor.wall_art", score: 0.4) : nil)
        detectorFuse(&cs, cls: tv.cls, entry: tv, point: .zero, size: SIMD2(1, 1), score: 0.8, surface: "wall", surfaceId: "w", alt: alt)
      }
      let a = cs[0].alternatives
      assert(a.count == 1 && a[0].cls == "television" && a[0].n == 4 && abs(a[0].meanScore - 0.525) < 1e-5 && abs(cs[0].meanScore! - 0.8) < 1e-5, "alternatives \(a)")
    }
    // Byte budget: the per-detection `alt` pairs are shed first (stats.altDropped), the rest of the block stays as it was.
    do {
      let rows: [[String: Any]] = (0..<3000).map { ["t": $0, "cls": String(repeating: "x", count: 120), "score": 0.5, "alt": ["television", 0.5], "box": [0.1, 0.2, 0.3, 0.4]] }
      let big = detectorBoundedJSON(["detections": rows, "frames": (0..<1500).map { ["t": $0, "p": String(repeating: "y", count: 70), "q": String(repeating: "z", count: 70)] }])!
      let kept = big["detections"] as! [[String: Any]]
      assert(kept.count == 3000 && kept.allSatisfy { $0["alt"] == nil } && (big["stats"] as? [String: Any])?["altDropped"] as? Bool == true, "alt shed first")
      let small = detectorBoundedJSON(["detections": rows.prefix(100).map { $0 }])!
      assert((small["detections"] as! [[String: Any]]).allSatisfy { ($0["alt"] as? [Any])?.count == 2 } && small["stats"] == nil, "alt kept when the block fits")
    }
    assert(detectorNMS((0..<30).map { DetectorBox(cls: $0, score: 1, rect: CGRect(x: 0,y: 0,width: 1,height: 1)) }).count == 20)
    let entry = RoomDetectorClass(cls: "chandelier", key: "lighting.chandelier", name: "Avize", anchors: ["CEILING"], roomPlanDuplicate: false)
    for (surface, radius) in [("ceiling", Float(0.35)), ("wall",0.4),("floor",0.6)] {
      var c: [DetectorCluster] = []
      detectorFuse(&c, cls: entry.cls, entry: entry, point: .zero, size: SIMD2(1,2), score: 0.6, surface: surface, surfaceId: "wall-id")
      detectorFuse(&c, cls: entry.cls, entry: entry, point: SIMD3(radius - 0.01,0,0), size: SIMD2(3,4), score: 0.8, surface: surface, surfaceId: "wall-id")
      assert(c.count == 1 && c[0].n == 2 && c[0].size == SIMD2(2,3))
      detectorFuse(&c, cls: entry.cls, entry: entry, point: SIMD3(2 * radius,0,0), size: .zero, score: 0.7, surface: surface, surfaceId: nil)
      assert(c.count == 2)
    }
    var c = DetectorCluster(cls: entry.cls, entry: entry, surface: "ceiling", surfaceId: nil)
    c.add(point: .zero,size: .zero,score: 0.8)
    assert(c.reason(manual: [],slots: 40) == "observations")
    c.add(point: .zero,size: .zero,score: 0.4); c.add(point: .zero,size: .zero,score: 0.4)
    assert(c.reason(manual: [],slots: 40) == "eligible")
    assert(c.reason(manual: [],slots: 0) == "limit")
    assert(c.reason(manual: [DetectorManualPoint(key: entry.key!,position: SIMD3(0.49,0,0))],slots: 40) == "manualProximity")
    assert(c.reason(manual: [DetectorManualPoint(key: entry.key!,position: SIMD3(0.51,0,0))],slots: 40) == "eligible")
    c.maxScore = 0.69; assert(c.reason(manual: [],slots: 40) == "score"); c.maxScore = 0.8
    // M9-1e: label-only keys never become a suggestion, however strong the cluster.
    for key in ["structure.skirting", "openings.glass_door"] {
      let labelOnly = RoomDetectorClass(cls: "x", key: key, name: "X", anchors: ["WALL"], roomPlanDuplicate: false)
      var lc = DetectorCluster(cls: "x", entry: labelOnly, surface: "wall", surfaceId: nil)
      for _ in 0..<5 { lc.add(point: .zero, size: SIMD2(1, 1), score: 0.95) }
      assert(lc.reason(manual: [], slots: 40) == "labelOnly")
    }
    let duplicate = RoomDetectorClass(cls: "chair", key: "seating.chair", name: "Chair", anchors: ["FLOOR"], roomPlanDuplicate: true)
    var d = DetectorCluster(cls: "chair",entry: duplicate,surface: "floor",surfaceId: nil)
    for _ in 0..<40 { d.add(point: .zero,size: .zero,score: 0.9) }
    assert(d.points.count == 30 && d.n == 40 && d.reason(manual: [],slots: 40) == "roomPlanDuplicate")
    let wrongSurface = DetectorCluster(cls: entry.cls,entry: entry,surface: "floor",surfaceId: nil,n: 3,maxScore: 0.8)
    assert(wrongSurface.reason(manual: [],slots: 40) == "surface")
    // M9-1a §7: per-class thresholds (from the JSON) run inside reason(), before a limit slot is taken.
    let classesJSON = #"[{"cls":"ceiling_fan","key":"climate.ceiling_fan","name":"Fan","anchors":["CEILING"],"roomPlanDuplicate":false,"threshold":0.85},"# +
      #"{"cls":"chandelier","key":"lighting.chandelier","name":"Avize","anchors":["CEILING"],"roomPlanDuplicate":false}]"#
    let decodedClasses = detectorClassesFromJSON(classesJSON)!
    assert(decodedClasses[0].threshold == 0.85 && decodedClasses[0].markThreshold == 0.85)
    assert(decodedClasses[1].threshold == nil && decodedClasses[1].markThreshold == 0.7)
    // Clamped to [0.5, 1]; nonfinite uses the 0.7 default.
    for (value, expected) in [(Float(0.5), Float(0.5)), (0.3, 0.5), (-1, 0.5), (0.6, 0.6), (1.5, 1), (.nan, 0.7), (.infinity, 0.7)] {
      let threshold = RoomDetectorClass(cls: "x", key: "x.y", name: "x", anchors: ["CEILING"], roomPlanDuplicate: false, threshold: value).markThreshold
      assert(threshold == expected, "\(value) -> \(threshold)")
    }
    func cluster(_ e: RoomDetectorClass, _ surface: String, _ surfaceId: String?, _ point: SIMD3<Float>, score: Float, n: Int = 3) -> DetectorCluster {
      var c = DetectorCluster(cls: e.cls, entry: e, surface: surface, surfaceId: surfaceId)
      for i in 0..<n { c.add(point: point, size: SIMD2(0.5, 0.4), score: i == 0 ? score : 0.3) }
      return c
    }
    let fan = decodedClasses[0], chandelier = decodedClasses[1]
    let fanHigh = cluster(fan, "ceiling", nil, SIMD3(0, 2.7, 0), score: 0.84)
    assert(fanHigh.reason(manual: [], slots: 40) == "score")
    assert(cluster(fan, "ceiling", nil, .zero, score: 0.85).reason(manual: [], slots: 40) == "eligible")
    let thirtyNine = (0..<39).map { DetectorManualPoint(key: "lighting.spotlight", position: SIMD3(Float($0), 9, 9)) }
    // The fan scores highest but is below its 0.85 threshold, so it never takes the one remaining slot.
    let farChandelier = cluster(chandelier, "ceiling", nil, SIMD3(3, 2.7, 3), score: 0.8)
    assert(markReasons([fanHigh, farChandelier], manual: thirtyNine, liveWalls: [], limit: 40) == ["score", "eligible"])
    // Manual marks come first in the limit (default detectorMarkLimit = 60).
    let forty = (0..<40).map { DetectorManualPoint(key: "lighting.spotlight", position: SIMD3(Float($0), 9, 9)) }
    assert(markReasons([farChandelier], manual: forty, liveWalls: [], limit: 40) == ["limit"])
    let sixty = (0..<detectorMarkLimit).map { DetectorManualPoint(key: "lighting.spotlight", position: SIMD3(Float($0), 9, 9)) }
    assert(markReasons([farChandelier], manual: forty, liveWalls: []) == ["eligible"] && markReasons([farChandelier], manual: sixty, liveWalls: []) == ["limit"])
    // Manual proximity covers the key's family: a manual pendant suppresses a detected chandelier; a mirror does not.
    assert(farChandelier.reason(manual: [DetectorManualPoint(key: "lighting.pendant", position: SIMD3(3.2, 2.6, 3))], slots: 40) == "manualProximity")
    assert(farChandelier.reason(manual: [DetectorManualPoint(key: "decor.mirror", position: SIMD3(3.2, 2.6, 3))], slots: 40) == "eligible")
    assert(farChandelier.reason(manual: [DetectorManualPoint(key: "lighting.pendant", position: SIMD3(3.6, 2.7, 3))], slots: 40) == "eligible")
    assert(detectorKeyFamily("lighting.chandelier") == "lighting" && detectorKeyFamily("tables") == "tables")
    // Cross-class duplicates: same surface within the cluster radius keeps the higher score; ties keep input order.
    let lamp = RoomDetectorClass(cls: "led_panel", key: "lighting.ceiling", name: "Panel", anchors: ["CEILING"], roomPlanDuplicate: false)
    let near = cluster(lamp, "ceiling", nil, SIMD3(3.3, 2.7, 3), score: 0.9)
    assert(markReasons([farChandelier, near], manual: [], liveWalls: []) == ["duplicate", "eligible"])
    assert(markReasons([cluster(lamp, "ceiling", nil, SIMD3(3.36, 2.7, 3), score: 0.9), farChandelier], manual: [], liveWalls: []) == ["eligible", "eligible"])
    let twin = cluster(lamp, "ceiling", nil, SIMD3(3, 2.7, 3), score: 0.8)
    assert(markReasons([farChandelier, twin], manual: [], liveWalls: []) == ["eligible", "duplicate"])
    // A duplicate takes no slot.
    assert(markReasons([near, farChandelier, cluster(lamp, "ceiling", nil, SIMD3(-3, 2.7, 0), score: 0.7)], manual: thirtyNine, liveWalls: [], limit: 40) == ["eligible", "duplicate", "limit"])
    // Walls compare by the resolved live wall: a corner's two walls are never duplicates; a re-identified wall is.
    let wallA = RoomWallSnapshot(identifier: UUID().uuidString, x: 0, y: 1.35, z: 0, yaw: 0, width: 4, height: 2.7, depth: 0.1)
    let wallB = RoomWallSnapshot(identifier: UUID().uuidString, x: 2, y: 1.35, z: 2, yaw: .pi / 2, width: 4, height: 2.7, depth: 0.1)
    let mirrorClass = RoomDetectorClass(cls: "mirror", key: "decor.mirror", name: "Ayna", anchors: ["WALL"], roomPlanDuplicate: false, threshold: 0.85)
    let artClass = RoomDetectorClass(cls: "painting_frame", key: "decor.wall_art", name: "Tablo", anchors: ["WALL"], roomPlanDuplicate: false, threshold: 0.85)
    let onA = cluster(mirrorClass, "wall", wallA.identifier, SIMD3(1.9, 1.5, 0), score: 0.95)
    let onB = cluster(artClass, "wall", wallB.identifier, SIMD3(2, 1.5, 0.1), score: 0.9)
    assert(markReasons([onA, onB], manual: [], liveWalls: [wallA, wallB]) == ["eligible", "eligible"])
    let staleId = cluster(artClass, "wall", UUID().uuidString, SIMD3(1.6, 1.5, 0), score: 0.9) // Resolves to wall A by distance.
    assert(markReasons([onA, staleId], manual: [], liveWalls: [wallA, wallB]) == ["eligible", "duplicate"])
    // A wall cluster without a live wall is `unplaceable` before the limit and takes no slot.
    let lost = cluster(mirrorClass, "wall", UUID().uuidString, SIMD3(0, 1.5, 5), score: 0.99)
    assert(markReasons([lost, farChandelier], manual: thirtyNine, liveWalls: [wallA], limit: 40) == ["unplaceable", "eligible"])
    // M9-1a fixes part A (A0-A5). Wall A: centre (0, 1.35, 0), yaw 0, so world x = local x and local y = world y - 1.35.
    do {
      func wallBox(_ e: RoomDetectorClass, _ wall: RoomWallSnapshot, x: Float, y: Float = 1.5, z: Float = 0, size: SIMD2<Float> = SIMD2(0.5, 0.4),
                   score: Float = 0.9, n: Int = 3, id: String? = nil, view: SIMD2<Float>? = nil) -> DetectorCluster {
        var c = DetectorCluster(cls: e.cls, entry: e, surface: "wall", surfaceId: id ?? wall.identifier)
        for i in 0..<n { c.add(point: SIMD3(x, y, z), size: size, score: i == 0 ? score : 0.3, view: view) }
        return c
      }
      func ceilingAt(_ e: RoomDetectorClass, _ x: Float, score: Float = 0.9, n: Int = 3, z: Float = 0) -> DetectorCluster {
        var c = DetectorCluster(cls: e.cls, entry: e, surface: "ceiling", surfaceId: nil)
        for i in 0..<n { c.add(point: SIMD3(x, 2.7, z), size: SIMD2(0.2, 0.2), score: i == 0 ? score : 0.3) }
        return c
      }
      let glass = RoomDetectorClass(cls: "mirror", key: "decor.mirror", name: "Ayna", anchors: ["WALL"], roomPlanDuplicate: false, threshold: 0.85, glassProne: true)
      let art = RoomDetectorClass(cls: "painting_frame", key: "decor.wall_art", name: "Tablo", anchors: ["WALL"], roomPlanDuplicate: false, threshold: 0.85, glassProne: true)
      let radiator = RoomDetectorClass(cls: "radiator", key: "climate.radiator", name: "Radyator", anchors: ["WALL"], roomPlanDuplicate: false)
      let spot = RoomDetectorClass(cls: "spotlight", key: "lighting.spotlight", name: "Spot", anchors: ["CEILING"], roomPlanDuplicate: false)
      let surfaceSpot = RoomDetectorClass(cls: "surface_spotlight", key: "lighting.spotlight", name: "Spot", anchors: ["CEILING"], roomPlanDuplicate: false)
      let panel = RoomDetectorClass(cls: "led_panel", key: "lighting.ceiling", name: "Panel", anchors: ["CEILING"], roomPlanDuplicate: false)
      let hang = RoomDetectorClass(cls: "chandelier", key: "lighting.chandelier", name: "Avize", anchors: ["CEILING"], roomPlanDuplicate: false)
      func door(parent: String?, x: Double = 0, z: Double = 0, yaw: Double = 0, width: Double = 1, height: Double = 2.1) -> RoomOpeningSnapshot {
        RoomOpeningSnapshot(identifier: UUID().uuidString, parent: parent, x: x, y: 1.05, z: z, yaw: yaw, width: width, height: height)
      }
      let manualOf = { (count: Int, key: String) in (0..<count).map { DetectorManualPoint(key: key, position: SIMD3(Float($0) * 2, 9, 9)) } }
      // A1: the opening spans local x in [-0.5, 0.5] and local y in [-1.35, 0.75] (world y 0 to 2.1); grown by 0.10.
      let parented = door(parent: wallA.identifier)
      func reasonsFor(_ x: Float, y: Float = 1.5, openings: [RoomOpeningSnapshot], e: RoomDetectorClass = glass) -> String {
        markReasons([wallBox(e, wallA, x: x, y: y)], manual: [], liveWalls: [wallA, wallB], liveOpenings: openings)[0]
      }
      // M9-1e: a label-only cluster (skirting) takes no global slot, so with limit 1 the mirror after it still marks; the depth shadow skips it.
      let skirting = RoomDetectorClass(cls: "skirting_board", key: "structure.skirting", name: "Supurgelik", anchors: ["WALL"], roomPlanDuplicate: false)
      let labelOnlyPlan = markReasons([wallBox(skirting, wallA, x: -1.5, n: 5), wallBox(glass, wallA, x: 1.5, score: 0.95)], manual: [], liveWalls: [wallA, wallB], limit: 1)
      assert(labelOnlyPlan == ["labelOnly", "eligible"], "labelOnly takes no slot: \(labelOnlyPlan)")
      assert(!detectorDepthCandidateAllowed(key: "structure.skirting", anchors: ["WALL"]) && !detectorDepthCandidateAllowed(key: "openings.glass_door", anchors: ["WALL"]))
      assert(!detectorDepthCandidateAllowed(key: "decor", anchors: ["SURFACE"]) && detectorDepthCandidateAllowed(key: "decor.mirror", anchors: ["WALL"]))
      assert(reasonsFor(0.59, openings: [parented]) == "opening")
      assert(reasonsFor(0.61, openings: [parented]) == "eligible")
      assert(reasonsFor(0, y: 2.19, openings: [parented]) == "opening" && reasonsFor(0, y: 2.21, openings: [parented]) == "eligible")
      assert(reasonsFor(0.2, openings: []) == "eligible")
      assert(reasonsFor(0.2, openings: [parented], e: RoomDetectorClass(cls: "mirror", key: "decor.mirror", name: "Ayna", anchors: ["WALL"], roomPlanDuplicate: false, threshold: 0.85)) == "eligible")
      // The same world point on another wall's opening does not count; a parentless one belongs to its wall by facing and distance.
      assert(reasonsFor(0.2, openings: [door(parent: wallB.identifier)]) == "eligible")
      assert(reasonsFor(0.2, openings: [door(parent: nil, z: 0.1)]) == "opening")
      assert(reasonsFor(0.2, openings: [door(parent: nil, z: 0.5)]) == "eligible")
      assert(reasonsFor(0.2, openings: [door(parent: nil, yaw: .pi / 2)]) == "eligible")
      assert(reasonsFor(0.2, openings: [door(parent: nil, yaw: .pi)]) == "opening")
      // Nonfinite or zero-size openings are ignored.
      for bad in [door(parent: wallA.identifier, width: .nan), door(parent: wallA.identifier, height: 0), door(parent: wallA.identifier, width: -1), door(parent: wallA.identifier, x: .infinity)] {
        assert(reasonsFor(0.2, openings: [bad]) == "eligible")
      }
      // An opening cluster is never kept: it suppresses no neighbour and takes no slot. The ceiling is not a wall: no rule.
      let nearReal = wallBox(art, wallA, x: 0.9, score: 0.88)
      assert(markReasons([wallBox(glass, wallA, x: 0.55, score: 0.99), nearReal], manual: [], liveWalls: [wallA], liveOpenings: [parented]) == ["opening", "eligible"])
      assert(markReasons([wallBox(glass, wallA, x: 0.55, score: 0.99), nearReal], manual: [], liveWalls: [wallA]) == ["eligible", "duplicate"])
      assert(markReasons([wallBox(glass, wallA, x: 0.55, score: 0.99), nearReal], manual: thirtyNine, liveWalls: [wallA], liveOpenings: [parented], limit: 40) == ["opening", "eligible"])
      // A2: the cap is per capture key, not per class; keyLimit takes no global slot and the manual marks do not count.
      let spots = (0..<8).map { ceilingAt(spot, Float($0) * 1.5) }
      assert(markReasons(spots, manual: [], liveWalls: []) == Array(repeating: "eligible", count: 6) + ["keyLimit", "keyLimit"])
      assert(markReasons(spots, manual: [], liveWalls: [], keyLimits: ["lighting.spotlight": 20]) == Array(repeating: "eligible", count: 8))
      assert(markReasons(spots, manual: [], liveWalls: [], keyLimits: ["lighting.spotlight": 3]).filter { $0 == "keyLimit" }.count == 5)
      let tail = ceilingAt(hang, 20, score: 0.8)
      assert(markReasons(spots + [tail], manual: manualOf(36, "decor.mirror"), liveWalls: [], keyLimits: ["lighting.spotlight": 3], limit: 40) == Array(repeating: "eligible", count: 3) + Array(repeating: "keyLimit", count: 5) + ["eligible"])
      assert(markReasons(Array(spots.prefix(4)), manual: manualOf(2, "lighting.spotlight"), liveWalls: [], keyLimits: ["lighting.spotlight": 3]) == ["eligible", "eligible", "eligible", "keyLimit"])
      assert(markReasons(Array(spots.prefix(2)), manual: manualOf(40, "decor.mirror"), liveWalls: [], keyLimits: ["lighting.spotlight": 1], limit: 40) == ["limit", "limit"])
      let shared = [ceilingAt(spot, 0), ceilingAt(surfaceSpot, 2), ceilingAt(spot, 4), ceilingAt(surfaceSpot, 6)]
      assert(markReasons(shared, manual: [], liveWalls: [], keyLimits: ["lighting.spotlight": 2]) == ["eligible", "eligible", "keyLimit", "keyLimit"])
      // A keyLimit cluster is kept, so a lower neighbour of another class still counts as its duplicate.
      assert(markReasons([ceilingAt(spot, 0), ceilingAt(spot, 5, score: 0.8), ceilingAt(panel, 5.1, score: 0.7)], manual: [], liveWalls: [], keyLimits: ["lighting.spotlight": 1]) == ["eligible", "keyLimit", "duplicate"])
      // Wrong limits are clamped or ignored.
      let limits = detectorKeyLimitsFromJSON(#"{"lighting.spotlight":20,"a.low":0,"a.high":99,"a.round":2.6,"a.text":"x","a.null":null,"a.bool":true}"#)
      assert(limits == ["lighting.spotlight": 20, "a.low": 1, "a.high": 40, "a.round": 3])
      assert(detectorKeyLimitsFromJSON(nil).isEmpty && detectorKeyLimitsFromJSON("[1]").isEmpty && detectorKeyLimitsFromJSON("nope").isEmpty)
      assert(detectorKeyLimitsFromJSON(#"{"a.b":2}"# + String(repeating: " ", count: 65537)).isEmpty)
      // A3: the rank is score x min(n, 10); ties keep input order, and it drives the duplicate winner.
      let steady = ceilingAt(hang, 0, score: 0.8, n: 8), sharp = ceilingAt(panel, 0.1, score: 0.9, n: 3)
      assert(abs(detectorRank(steady) - 6.4) < 1e-5 && abs(detectorRank(sharp) - 2.7) < 1e-5 && abs(detectorRank(ceilingAt(hang, 0, score: 0.8, n: 25)) - 8) < 1e-5)
      assert(detectorRankOrder([sharp, steady]) == [1, 0])
      assert(detectorRankOrder([sharp, ceilingAt(hang, 5, score: 0.9, n: 3), steady, ceilingAt(hang, 9, score: 0.9, n: 3)]) == [2, 0, 1, 3])
      assert(markReasons([sharp, steady], manual: [], liveWalls: []) == ["duplicate", "eligible"])
      // Same family merges as before; a different family needs a wall box IoU >= 0.5; floor and ceiling use the family only.
      assert(markReasons([wallBox(glass, wallA, x: 0), wallBox(art, wallA, x: 0.1, score: 0.88)], manual: [], liveWalls: [wallA]) == ["eligible", "reflection"]) // C3: centred inside the mirror
      assert(markReasons([wallBox(glass, wallA, x: 0), wallBox(art, wallA, x: 0.3, score: 0.88)], manual: [], liveWalls: [wallA]) == ["eligible", "duplicate"]) // same family, outside the box
      assert(markReasons([wallBox(glass, wallA, x: 0), wallBox(radiator, wallA, x: 0.1, score: 0.88)], manual: [], liveWalls: [wallA]) == ["eligible", "duplicate"]) // IoU 0.67
      assert(markReasons([wallBox(glass, wallA, x: 0), wallBox(radiator, wallA, x: 0.2, score: 0.88)], manual: [], liveWalls: [wallA]) == ["eligible", "eligible"]) // IoU 0.43
      assert(markReasons([wallBox(glass, wallA, x: 0), wallBox(radiator, wallA, x: 0.0, size: SIMD2(2, 1.5), score: 0.88)], manual: [], liveWalls: [wallA]) == ["eligible", "eligible"])
      var cornerRadiator = wallBox(radiator, wallB, x: 2, z: 0.1); cornerRadiator.n = 3
      assert(markReasons([wallBox(glass, wallA, x: 1.9), cornerRadiator], manual: [], liveWalls: [wallA, wallB]) == ["eligible", "eligible"])
      let plantClass = RoomDetectorClass(cls: "potted_plant", key: "decor.plant", name: "Bitki", anchors: ["FLOOR"], roomPlanDuplicate: false)
      let stove = RoomDetectorClass(cls: "hob", key: "appliances.hob", name: "Ocak", anchors: ["FLOOR"], roomPlanDuplicate: false)
      func floorAt(_ e: RoomDetectorClass, score: Float) -> DetectorCluster {
        var c = DetectorCluster(cls: e.cls, entry: e, surface: "floor", surfaceId: nil)
        for i in 0..<3 { c.add(point: SIMD3(1, 0, 1), size: SIMD2(0.5, 0.4), score: i == 0 ? score : 0.3) }
        return c
      }
      assert(markReasons([floorAt(plantClass, score: 0.9), floorAt(stove, score: 0.8)], manual: [], liveWalls: []) == ["eligible", "eligible"])
      // M9-1d A1b: two same-key floor clusters at one spot are one split object now, not a duplicate: the weaker is absorbed.
      assert(markReasons([floorAt(plantClass, score: 0.9), floorAt(plantClass, score: 0.8)], manual: [], liveWalls: []) == ["eligible", "merged"])
      // A5: three adjacent boxes become one union box; absorbed ones are `merged` and the plan carries the merged cluster.
      let trio = [wallBox(glass, wallA, x: 0), wallBox(glass, wallA, x: 0.5), wallBox(glass, wallA, x: 1)]
      let plan = markPlan(trio, manual: [], liveWalls: [wallA])
      assert(plan.reasons == ["eligible", "merged", "merged"])
      let union = plan.clusters[0]
      assert(union.merged && union.mergedFrom == 3 && union.n == 9 && abs(union.maxScore - 0.9) < 1e-6)
      assert(abs(union.size.x - 1.5) < 1e-4 && abs(union.size.y - 0.4) < 1e-4 && abs(union.position.x - 0.5) < 1e-4 && abs(union.position.y - 1.5) < 1e-4)
      let unionMark = detectorRoomMark(union, liveWalls: [wallA])!
      assert(unionMark.size == union.size && unionMark.observations == 9 && abs(unionMark.position.x - 0.5) < 1e-4 && unionMark.isFinite)
      assert(JSONSerialization.isValidJSONObject(["marks": [unionMark.json]]) && unionMark.json["origin"] as? String == "detected")
      assert(!trio[0].merged && trio[0].n == 3 && trio[0].size == SIMD2(0.5, 0.4)) // the input is untouched
      // A gap of exactly 0.10 m merges; 0.11 m does not. A second wall's box never joins.
      assert(markReasons([wallBox(glass, wallA, x: 0), wallBox(glass, wallA, x: 0.6)], manual: [], liveWalls: [wallA]) == ["eligible", "merged"])
      assert(markReasons([wallBox(glass, wallA, x: 0), wallBox(glass, wallA, x: 0.61)], manual: [], liveWalls: [wallA]) == ["eligible", "eligible"])
      assert(markReasons([wallBox(glass, wallA, x: 1.9), wallBox(glass, wallB, x: 2, z: 0.1)], manual: [], liveWalls: [wallA, wallB]) == ["eligible", "eligible"])
      // First-observation ids that RoomPlan re-identified still resolve to the same live wall.
      assert(markReasons([wallBox(glass, wallA, x: 0), wallBox(glass, wallA, x: 0.5, id: UUID().uuidString), wallBox(glass, wallA, x: 1, id: "gone")], manual: [], liveWalls: [wallA]) == ["eligible", "merged", "merged"])
      // A chain whose union passes the key's largest measured size (mirror 3.0 x 2.5 m) is not one object: nothing merges.
      let chain = (-3...3).map { wallBox(glass, wallA, x: Float($0) * 0.5) }
      assert(markPlan(chain, manual: [], liveWalls: [wallA], keyLimits: ["decor.mirror": 20]).reasons.allSatisfy { $0 == "eligible" })
      assert(markPlan(Array(chain.prefix(6)), manual: [], liveWalls: [wallA]).reasons == ["eligible"] + Array(repeating: "merged", count: 5)) // 3.0 m is allowed
      // Only box-like keys merge: wall lamps stay separate.
      let sconce = RoomDetectorClass(cls: "table_lamp", key: "lighting.table_lamp", name: "Lamba", anchors: ["WALL"], roomPlanDuplicate: false)
      assert(markReasons([wallBox(sconce, wallA, x: 0), wallBox(sconce, wallA, x: 0.5, score: 0.88)], manual: [], liveWalls: [wallA]) == ["eligible", "eligible"])
      // Fragments: n < 3 or a low score joins only when the merged n >= 3 and the merged max score reaches the threshold.
      let pieces = [wallBox(glass, wallA, x: 0, n: 1), wallBox(glass, wallA, x: 0.5, n: 1), wallBox(glass, wallA, x: 1, n: 1)]
      assert(markPlan(pieces, manual: [], liveWalls: [wallA]).reasons == ["eligible", "merged", "merged"])
      assert(markPlan(pieces, manual: [], liveWalls: [wallA]).clusters[0].n == 3)
      assert(markReasons(Array(pieces.prefix(2)), manual: [], liveWalls: [wallA]) == ["observations", "observations"])
      let weak = [wallBox(glass, wallA, x: 0, score: 0.7), wallBox(glass, wallA, x: 0.5, score: 0.7)]
      assert(markReasons(weak, manual: [], liveWalls: [wallA]) == ["score", "score"])
      // C2: a weak fragment beside an eligible box no longer stretches it; one inside its extent still joins.
      assert(markReasons([wallBox(glass, wallA, x: 0), wallBox(glass, wallA, x: 0.5, score: 0.7, n: 1)], manual: [], liveWalls: [wallA]) == ["eligible", "observations"])
      assert(markReasons([wallBox(glass, wallA, x: 0), wallBox(glass, wallA, x: 0.05, size: SIMD2(0.3, 0.3), score: 0.7, n: 1)], manual: [], liveWalls: [wallA]) == ["eligible", "merged"])
      // A fragment that failed for another reason (here a manual mark next to it) does not join.
      let nearManual = [DetectorManualPoint(key: "decor.mirror", position: SIMD3(0.5, 1.5, 0.2))]
      assert(markReasons([wallBox(glass, wallA, x: 0), wallBox(glass, wallA, x: 0.5, n: 1)], manual: nearManual, liveWalls: [wallA]) == ["eligible", "observations"])
      // A merged box takes one global slot and one key-cap slot; limit wins over keyLimit.
      let far = wallBox(glass, wallA, x: 1.8)
      assert(markReasons(trio + [far], manual: [], liveWalls: [wallA], keyLimits: ["decor.mirror": 1]) == ["eligible", "merged", "merged", "keyLimit"])
      assert(markReasons(trio + [far], manual: [], liveWalls: [wallA], keyLimits: ["decor.mirror": 2]) == ["eligible", "merged", "merged", "eligible"])
      assert(markReasons(trio + [far], manual: thirtyNine, liveWalls: [wallA], keyLimits: ["decor.mirror": 1], limit: 40) == ["eligible", "merged", "merged", "limit"])
      // The merged view is the n-weighted mean of the members' views; a reflection inside an opening never joins.
      let viewed = markPlan([wallBox(glass, wallA, x: 0, view: SIMD2(0, 1)), wallBox(glass, wallA, x: 0.5, view: SIMD2(0, 1))], manual: [], liveWalls: [wallA]).clusters[0]
      assert(viewed.view == SIMD2(0, 1) && detectorRoomMark(viewed, liveWalls: [wallA])?.view == SIMD2(0, 1))
      assert(markReasons([wallBox(glass, wallA, x: 1), wallBox(glass, wallA, x: 0.5)], manual: [], liveWalls: [wallA], liveOpenings: [parented]) == ["eligible", "opening"])
      // Rotated wall B (yaw pi/2, local x = 2 - z): a parented and a parentless opening both reject inside, accept outside.
      let doorB = door(parent: wallB.identifier, x: 2, z: 2), doorBFree = door(parent: nil, x: 2.05, z: 2, yaw: .pi / 2)
      for d in [doorB, doorBFree] {
        assert(markReasons([wallBox(glass, wallB, x: 2, z: 2.2)], manual: [], liveWalls: [wallA, wallB], liveOpenings: [d]) == ["opening"])
        assert(markReasons([wallBox(glass, wallB, x: 2, z: 1.5)], manual: [], liveWalls: [wallA, wallB], liveOpenings: [d]) == ["opening"])
        assert(markReasons([wallBox(glass, wallB, x: 2, z: 1.3)], manual: [], liveWalls: [wallA, wallB], liveOpenings: [d]) == ["eligible"])
      }
      assert(markReasons([wallBox(glass, wallB, x: 2, z: 2.2)], manual: [], liveWalls: [wallA, wallB], liveOpenings: [door(parent: nil, x: 2.05, z: 2, yaw: 0)]) == ["eligible"])
      // The union guard leaves every member of an over-long chain unmerged (mirror limit 3.0 m wide).
      let longChain = markPlan(chain, manual: [], liveWalls: [wallA], keyLimits: ["decor.mirror": 20])
      assert(longChain.clusters.allSatisfy { !$0.merged && $0.n == 3 } && !longChain.reasons.contains("merged"))
      // A merged lead can still be `keyLimit` or `opening`; its absorbed members stay `merged` either way.
      let strong = wallBox(glass, wallA, x: -1.8, score: 0.99, n: 10)
      assert(markReasons(trio + [strong], manual: [], liveWalls: [wallA], keyLimits: ["decor.mirror": 1]) == ["keyLimit", "merged", "merged", "eligible"])
      let wide = SIMD2<Float>(1.4, 0.4)
      let straddle = [wallBox(glass, wallA, x: -0.65, size: wide), wallBox(glass, wallA, x: 0.65, size: wide)]
      assert(markReasons(straddle, manual: [], liveWalls: [wallA]) == ["eligible", "merged"])
      assert(markReasons(straddle, manual: [], liveWalls: [wallA], liveOpenings: [parented]) == ["opening", "merged"])
      // C2: eligible members set the merged extent; a weak fragment outside it is not absorbed and never stretches the box.
      let core = [wallBox(glass, wallA, x: 0), wallBox(glass, wallA, x: 0.5)]
      let weakTail = wallBox(glass, wallA, x: 1.0, n: 1)
      let coreTail = markPlan(core + [weakTail], manual: [], liveWalls: [wallA])
      assert(coreTail.reasons == ["eligible", "merged", "observations"] && abs(coreTail.clusters[0].size.x - 1.0) < 1e-4)
      let inner = wallBox(glass, wallA, x: 0.25, size: SIMD2(0.3, 0.3), n: 1)
      let coreInner = markPlan(core + [inner], manual: [], liveWalls: [wallA])
      assert(coreInner.reasons == ["eligible", "merged", "merged"] && abs(coreInner.clusters[0].size.x - 1.0) < 1e-4 && coreInner.clusters[0].n == 7)
      // C2: two wholes 0.4 m apart, bridged only by a taller weak fragment that is dropped, stay apart.
      let bridged = [wallBox(glass, wallA, x: 0.25), wallBox(glass, wallA, x: 1.15), wallBox(glass, wallA, x: 0.7, size: SIMD2(0.6, 1.0), n: 1)]
      assert(markReasons(bridged, manual: [], liveWalls: [wallA], keyLimits: ["decor.mirror": 5]) == ["eligible", "eligible", "observations"])
      // C3: wall art centred inside a mirror that took a slot is a reflection, even when it ranks above the mirror.
      let artC3 = RoomDetectorClass(cls: "painting_frame", key: "decor.wall_art", name: "Tablo", anchors: ["WALL"], roomPlanDuplicate: false)
      let bigMirror = wallBox(glass, wallA, x: 0, size: SIMD2(1.2, 2), n: 4)
      let reflected = wallBox(artC3, wallA, x: 0.3, y: 1.6, size: SIMD2(0.6, 0.5), score: 0.99, n: 10)
      assert(markReasons([reflected, bigMirror], manual: [], liveWalls: [wallA]) == ["reflection", "eligible"])
      assert(markReasons([wallBox(artC3, wallA, x: 1.2, score: 0.99), bigMirror], manual: [], liveWalls: [wallA]) == ["eligible", "eligible"])
      assert(markReasons([wallBox(artC3, wallB, x: 2, z: 0.3, score: 0.99), bigMirror], manual: [], liveWalls: [wallA, wallB]) == ["eligible", "eligible"])
      // A merged mirror's union box is the one that suppresses (art centred in the union, outside every member).
      let halves = [wallBox(glass, wallA, x: -0.3, size: SIMD2(0.6, 1.2)), wallBox(glass, wallA, x: 0.35, size: SIMD2(0.6, 1.2))]
      assert(markReasons(halves + [wallBox(artC3, wallA, x: 0.02, size: SIMD2(0.2, 0.2), score: 0.99, n: 10)], manual: [], liveWalls: [wallA]) == ["eligible", "merged", "reflection"])
      // Only wall art: a radiator inside the mirror box stays; a mirror that lost its slot suppresses nothing.
      let radiatorC3 = RoomDetectorClass(cls: "radiator", key: "climate.radiator", name: "Radyatör", anchors: ["WALL"], roomPlanDuplicate: false)
      assert(markReasons([wallBox(radiatorC3, wallA, x: 0.3, y: 1.6, score: 0.99), bigMirror], manual: [], liveWalls: [wallA]) == ["eligible", "eligible"])
      assert(markReasons([reflected, bigMirror], manual: [], liveWalls: [wallA], keyLimits: ["decor.mirror": 1, "decor.wall_art": 6], limit: 1) == ["reflection", "eligible"]) // mirrors take slots first
      let edgeArt = wallBox(artC3, wallA, x: 0.5, y: 1.6, size: SIMD2(0.3, 0.3), score: 0.99, n: 10) // inside the capped mirror's box, 0.51 m from its centre: only a mirror that took a slot suppresses
      assert(markPlan([edgeArt, bigMirror, wallBox(glass, wallA, x: 2.5, score: 0.99, n: 10)], manual: [], liveWalls: [wallA], keyLimits: ["decor.mirror": 1]).reasons == ["eligible", "keyLimit", "eligible"])
      // Key limits: only short lowercase keys, at most 128 entries.
      let longKey = String(repeating: "a", count: 65)
      assert(detectorKeyLimitsFromJSON(#"{"ok.key_1-x":3,"Upper.case":3,"has space":3,"semi;colon":3,"":3,"\#(longKey)":3,"\#(String(repeating: "b", count: 64))":2}"#) == ["ok.key_1-x": 3, String(repeating: "b", count: 64): 2])
      let many = "{" + (0..<300).map { "\"k\($0)\":2" }.joined(separator: ",") + "}"
      let manyLimits = detectorKeyLimitsFromJSON(many)
      assert(manyLimits.count == 128 && manyLimits.values.allSatisfy { $0 == 2 })
      // Backward compatibility: no new fields gives today's reasons; wrong-typed new fields never disable the detector.
      let old = detectorClassesFromJSON(#"[{"cls":"mirror","key":"decor.mirror","name":"Ayna","anchors":["WALL"],"roomPlanDuplicate":false,"threshold":0.85}]"#)!
      assert(old[0].glassProne == nil && old[0].threshold == 0.85)
      assert(markReasons([wallBox(old[0], wallA, x: 0.2)], manual: [], liveWalls: [wallA], liveOpenings: [parented]) == ["eligible"])
      let typed = detectorClassesFromJSON(#"[{"cls":"mirror","key":"decor.mirror","name":"Ayna","anchors":["WALL"],"roomPlanDuplicate":false,"glassProne":true},"# +
        #"{"cls":"a","key":null,"name":"A","anchors":[],"roomPlanDuplicate":false,"glassProne":"yes"},"# +
        #"{"cls":"b","key":"x.y","name":"B","anchors":[],"roomPlanDuplicate":false,"glassProne":{"v":1},"threshold":0.6}]"#)!
      let badThreshold = detectorClassesFromJSON(#"[{"cls":"a","key":"x.y","name":"A","anchors":["WALL"],"roomPlanDuplicate":false,"threshold":"high"},"# +
        #"{"cls":"b","key":"x.z","name":"B","anchors":["WALL"],"roomPlanDuplicate":false,"threshold":{"v":1}}]"#)
      assert(badThreshold?.count == 2 && badThreshold?[0].threshold == nil && badThreshold?[0].markThreshold == 0.7 && badThreshold?[1].threshold == nil)
      assert(typed.count == 3 && typed[0].glassProne == true && typed[1].glassProne == nil && typed[2].glassProne == nil && typed[2].threshold == 0.6 && typed[1].key == nil)
      assert(markReasons([wallBox(typed[0], wallA, x: 0.2, score: 0.69)], manual: [], liveWalls: [wallA]) == ["score"])
    }
    // M9-1d Part A: ground re-merge (A1b), size gate, wall containment, RoomPlan classes, vote matrix decoding.
    do {
      let plant = RoomDetectorClass(cls: "potted_plant", key: "decor.plant", name: "Bitki", anchors: ["FLOOR"], roomPlanDuplicate: false)
      let chandelier = RoomDetectorClass(cls: "chandelier", key: "lighting.chandelier", name: "Avize", anchors: ["CEILING"], roomPlanDuplicate: false)
      let spotlight = RoomDetectorClass(cls: "spotlight", key: "lighting.spotlight", name: "Spot", anchors: ["CEILING"], roomPlanDuplicate: false)
      let curtain = RoomDetectorClass(cls: "curtain", key: "textiles.curtain", name: "Perde", anchors: ["WALL", "CEILING"], roomPlanDuplicate: false)
      let sofaClass = RoomDetectorClass(cls: "sofa", key: "seating.sofa", name: "Koltuk", anchors: ["FLOOR"], roomPlanDuplicate: true)
      func ground(_ e: RoomDetectorClass, _ surface: String, _ p: SIMD3<Float>, size: SIMD2<Float>, n: Int, score: Float = 0.9) -> DetectorCluster {
        var c = DetectorCluster(cls: e.cls, entry: e, surface: surface, surfaceId: nil)
        for i in 0..<n { c.add(point: p, size: size, score: i == 0 ? score : 0.3) }
        return c
      }
      // The owner's scan: a plant n=20 (0.71 x 0.89) and an n=5 (0.39 x 1.01) 0.69 m away are one plant; the lead keeps its id and position.
      let big = ground(plant, "floor", SIMD3(5.54, 0, -4.85), size: SIMD2(0.71, 0.89), n: 20, score: 0.94)
      let small = ground(plant, "floor", SIMD3(6.23, 0, -4.85), size: SIMD2(0.39, 1.01), n: 5, score: 0.8)
      let split = markPlan([small, big], manual: [], liveWalls: [])
      assert(split.reasons == ["merged", "eligible"])
      let lead = split.clusters[1]
      assert(lead.merged && lead.n == 25 && lead.mergedFrom == 2 && lead.clusterId == big.clusterId)
      // The merged box is centred on the union extent (x 5.185 .. 6.425, z -5.205 .. -4.495), at the lead's height.
      assert(simd_distance(lead.position, SIMD3(5.805, 0, -4.85)) < 1e-4)
      assert(abs(lead.size.x - 1.24) < 1e-4 && abs(lead.size.y - 1.01) < 1e-4) // union of the footprints (x 5.185 .. 6.425 is wider than 0.71 alone), tallest member
      // Two n=3 plants 0.61 m apart (just past the 0.6 radius) are one plant as well.
      let pair = [ground(plant, "floor", SIMD3(1.56, 0, -5.89), size: SIMD2(0.7, 1.0), n: 3, score: 0.8), ground(plant, "floor", SIMD3(1.86, 0, -5.36), size: SIMD2(0.66, 1.0), n: 3, score: 0.79)]
      let pairPlan = markPlan(pair, manual: [], liveWalls: [])
      assert(pairPlan.reasons == ["eligible", "merged"] && pairPlan.clusters[0].n == 6)
      // Far apart plants stay two; footprints 0.2 m apart (beyond the 0.15 gap) and further than the radius stay two.
      let apart = [ground(plant, "floor", SIMD3(0, 0, 0), size: SIMD2(0.4, 1), n: 5), ground(plant, "floor", SIMD3(1.0, 0, 0), size: SIMD2(0.4, 1), n: 5)]
      assert(markReasons(apart, manual: [], liveWalls: []) == ["eligible", "eligible"])
      // Levels apart (0.8 m in y) never merge; a different key never merges.
      let stairs = [ground(plant, "floor", SIMD3(0, -1.8, 0), size: SIMD2(0.5, 1), n: 5), ground(plant, "floor", SIMD3(0.1, -1.0, 0), size: SIMD2(0.5, 1), n: 5)]
      assert(markReasons(stairs, manual: [], liveWalls: []) == ["eligible", "eligible"])
      // Weak fragments (n = 1 each) that together reach n >= 3 become one eligible cluster.
      let fragments = (0..<3).map { ground(plant, "floor", SIMD3(Float($0) * 0.1, 0, 0), size: SIMD2(0.5, 0.9), n: 1, score: 0.9) }
      let fragmentPlan = markPlan(fragments, manual: [], liveWalls: [])
      assert(fragmentPlan.reasons.filter { $0 == "merged" }.count == 2 && fragmentPlan.reasons.filter { $0 == "eligible" }.count == 1 && fragmentPlan.clusters.first(where: { $0.merged })!.n == 3)
      // Five chandeliers in a chain of 0.4 m (union 2.2 m, over the 1.5 m cap) split greedily instead of merging into one fixture.
      let chain = (0..<5).map { ground(chandelier, "ceiling", SIMD3(Float($0) * 0.4, 2.7, 0), size: SIMD2(0.6, 0.7), n: 4, score: 0.95) }
      let chainPlan = markPlan(chain, manual: [], liveWalls: [], keyLimits: ["lighting.chandelier": 10])
      assert(chainPlan.reasons == ["eligible", "merged", "eligible", "merged", "eligible"])
      assert(chainPlan.clusters.indices.allSatisfy { chainPlan.clusters[$0].size.x <= 1.5 + 1e-4 })
      // Flat keys merge by their width x depth footprint; RoomPlan classes are never touched.
      let spots = [ground(spotlight, "ceiling", SIMD3(0, 2.7, 0), size: SIMD2(0.12, 0.12), n: 4), ground(spotlight, "ceiling", SIMD3(0.1, 2.7, 0), size: SIMD2(0.12, 0.12), n: 4)]
      assert(markReasons(spots, manual: [], liveWalls: []) == ["eligible", "merged"])
      let sofas = [ground(sofaClass, "floor", SIMD3(0, 0, 0), size: SIMD2(1, 1), n: 9), ground(sofaClass, "floor", SIMD3(0.1, 0, 0), size: SIMD2(1, 1), n: 9)]
      assert(markReasons(sofas, manual: [], liveWalls: []) == ["roomPlanDuplicate", "roomPlanDuplicate"])
      assert(!detectorFusesDetection(sofaClass) && detectorFusesDetection(plant) && detectorFusesDetection(nil))
      // Size gate: the 2 x 6 cm curtain (n = 14), a 10 cm plant, but not a 12 cm ceiling spot.
      var needle = DetectorCluster(cls: curtain.cls, entry: curtain, surface: "wall", surfaceId: UUID().uuidString)
      for _ in 0..<14 { needle.add(point: SIMD3(0, 1.5, 0), size: SIMD2(0.02, 0.06), score: 0.9) }
      let needleWall = RoomWallSnapshot(identifier: needle.surfaceId!, x: 0, y: 1.35, z: 0, yaw: 0, width: 4, height: 2.7, depth: 0.1)
      assert(detectorIsTiny(needle) && markReasons([needle], manual: [], liveWalls: [needleWall]) == ["tiny"])
      assert(detectorIsTiny(ground(plant, "floor", .zero, size: SIMD2(0.1, 0.5), n: 3)) && !detectorIsTiny(ground(plant, "floor", .zero, size: SIMD2(0.2, 0.5), n: 3)))
      assert(!detectorIsTiny(ground(spotlight, "ceiling", SIMD3(0, 2.7, 0), size: SIMD2(0.12, 0.08), n: 3)))
      assert(detectorIsTiny(ground(chandelier, "ceiling", SIMD3(0, 2.7, 0), size: SIMD2(0.09, 0.5), n: 3)))
      assert(markReasons([ground(plant, "floor", .zero, size: SIMD2(0.1, 0.5), n: 3)], manual: [], liveWalls: []) == ["tiny"])
      // A tiny cluster takes no slot and suppresses no neighbour.
      assert(markReasons([ground(plant, "floor", .zero, size: SIMD2(0.1, 0.5), n: 3, score: 0.99), ground(plant, "floor", SIMD3(2, 0, 0), size: SIMD2(0.6, 0.9), n: 3)], manual: [], liveWalls: []) == ["tiny", "eligible"])
      // Wall pass containment: a weak fragment whose centre lies inside a whole joins, one that bridges two wholes does not.
      let curtainWall = RoomWallSnapshot(identifier: UUID().uuidString, x: 0, y: 1.35, z: 0, yaw: 0, width: 6, height: 2.7, depth: 0.1)
      func curtainAt(_ x: Float, size: SIMD2<Float>, n: Int) -> DetectorCluster {
        var c = DetectorCluster(cls: curtain.cls, entry: curtain, surface: "wall", surfaceId: curtainWall.identifier)
        for i in 0..<n { c.add(point: SIMD3(x, 1.5, 0), size: size, score: i == 0 ? 0.9 : 0.3) }
        return c
      }
      let hugging = markPlan([curtainAt(0, size: SIMD2(1, 1), n: 6), curtainAt(0.45, size: SIMD2(0.6, 0.6), n: 1)], manual: [], liveWalls: [curtainWall])
      assert(hugging.reasons == ["eligible", "merged"] && hugging.clusters[0].n == 7)
      // Vote matrix: decoded, lenient on wrong types, absent means no votes.
      let classes = detectorClassesFromJSON(#"[{"cls":"wardrobe","key":"storage.wardrobe","name":"Gardirop","anchors":["FLOOR"],"roomPlanDuplicate":true,"roomPlanCategories":["storage"]},"# +
        #"{"cls":"sofa","key":"seating.sofa","name":"Koltuk","anchors":["FLOOR"],"roomPlanDuplicate":true,"roomPlanCategories":"storage"},"# +
        #"{"cls":"plant","key":"decor.plant","name":"Bitki","anchors":["FLOOR"],"roomPlanDuplicate":false}]"#)!
      assert(classes.count == 3 && classes[0].roomPlanCategories == ["storage"] && classes[1].roomPlanCategories == nil && classes[2].roomPlanCategories == nil)
      // A detected mark carries the A1c tier and overlap into the raw-scan mark; an ordinary one carries neither.
      var overlapped = ground(plant, "floor", SIMD3(1, 0, 1), size: SIMD2(0.5, 0.9), n: 5)
      let markWall = RoomWallSnapshot(identifier: UUID().uuidString, x: 0, y: 1.35, z: -5, yaw: 0, width: 4, height: 2.7, depth: 0.1)
      assert(detectorRoomMark(overlapped, liveWalls: [markWall])!.json["tier"] == nil)
      overlapped.tier = "low"; overlapped.overlap = "roomPlan"
      let markJSON = detectorRoomMark(overlapped, liveWalls: [markWall])!.json
      assert(markJSON["tier"] as? String == "low" && markJSON["overlap"] as? String == "roomPlan")
      overlapped.overlap = "somethingElse"
      assert(detectorRoomMark(overlapped, liveWalls: [markWall])!.json["overlap"] == nil)
      assert(markNeutralityRuns >= 60, "the marking cases ran through the disabled-C4 neutrality check: \(markNeutralityRuns)")
      print("RoomDetector M9-1d Part A tests passed (ground re-merge, size gate, wall containment, RoomPlan classes, vote matrix, mark tier); \(markNeutralityRuns) marking plans compared with a disabled C4 context")
    }
    // A finite synthesised SurfaceHit per surface, with the new `detector` method.
    let liveWall = RoomWallSnapshot(identifier: UUID().uuidString, x: 0, y: 1.35, z: -2, yaw: 0, width: 4, height: 2.7, depth: 0.1)
    let floorHit = detectorSurfaceHit(surface: "floor", surfaceId: nil, position: SIMD3(1, 0, 1), liveWalls: [liveWall])!
    assert(floorHit.kind == .floor && floorHit.normal == SIMD3(0, 1, 0) && floorHit.method == .detector && floorHit.surfaceId == nil)
    let ceilingHit = detectorSurfaceHit(surface: "ceiling", surfaceId: nil, position: SIMD3(1, 2.7, 1), liveWalls: [])!
    assert(ceilingHit.normal == SIMD3(0, -1, 0) && ceilingHit.local == SIMD2(1, 1))
    let wallHit = detectorSurfaceHit(surface: "wall", surfaceId: liveWall.identifier, position: SIMD3(0.5, 1.5, -2), liveWalls: [liveWall])!
    assert(wallHit.kind == .wall && wallHit.surfaceId?.uuidString == liveWall.identifier && abs(wallHit.normal.z - 1) < 1e-6)
    assert(abs(wallHit.local.x - 0.5) < 1e-5 && abs(wallHit.local.y - 0.15) < 1e-5)
    for hit in [floorHit, ceilingHit, wallHit] {
      assert([hit.worldPoint.x, hit.worldPoint.y, hit.worldPoint.z, hit.normal.x, hit.normal.y, hit.normal.z, hit.local.x, hit.local.y, hit.distance].allSatisfy { $0.isFinite })
    }
    // A changed live id falls back to the nearest wall within 0.3 m; otherwise there is no hit.
    assert(detectorSurfaceHit(surface: "wall", surfaceId: "gone", position: SIMD3(0.5, 1.5, -1.75), liveWalls: [liveWall])?.surfaceId?.uuidString == liveWall.identifier)
    assert(detectorSurfaceHit(surface: "wall", surfaceId: "gone", position: SIMD3(0.5, 1.5, -1.6), liveWalls: [liveWall]) == nil)
    assert(detectorSurfaceHit(surface: "floor", surfaceId: nil, position: SIMD3(.nan, 0, 0), liveWalls: []) == nil)
    assert(detectorSurfaceHit(surface: "surface", surfaceId: nil, position: .zero, liveWalls: []) == nil)
    // `origin` serialization: manual marks say so and carry no detector numbers; detected marks carry size/score/n/view.
    let manualJSON = RoomMark(key: "lighting.chandelier", hit: ceilingHit, position: ceilingHit.worldPoint, arDeltaCm: nil).json
    assert(manualJSON["origin"] as? String == "manual" && manualJSON["size"] == nil && manualJSON["score"] == nil && manualJSON["n"] == nil && manualJSON["view"] == nil)
    let detectedMark = detectorRoomMark(cluster(mirrorClass, "wall", liveWall.identifier, SIMD3(0.5, 1.5, -2), score: 0.95, n: 4), liveWalls: [liveWall])!
    let detectedJSON = detectedMark.json
    assert(detectedMark.isFinite && detectedJSON["origin"] as? String == "detected" && detectedJSON["method"] as? String == "detector")
    assert((detectedJSON["size"] as? [Float]) == [0.5, 0.4] && detectedJSON["score"] as? Float == 0.95 && detectedJSON["n"] as? Int == 4)
    assert(detectedJSON["anchor"] as? String == "WALL" && detectedJSON["surfaceId"] as? String == liveWall.identifier && detectedJSON["view"] == nil)
    assert(JSONSerialization.isValidJSONObject(["marks": [manualJSON, detectedJSON]]))
    assert(detectorRoomMark(cluster(RoomDetectorClass(cls: "sink", key: nil, name: "sink", anchors: [], roomPlanDuplicate: false), "floor", nil, .zero, score: 0.9), liveWalls: []) == nil)
    var nonfinite = detectedMark; nonfinite.size = SIMD2(.nan, 1)
    assert(!nonfinite.isFinite)
    // The view direction: the normalised mean of horizontal camera→hit directions, serialized and turned by the fit.
    let plant = RoomDetectorClass(cls: "potted_plant", key: "decor.plant", name: "Bitki", anchors: ["FLOOR"], roomPlanDuplicate: false)
    var viewed = DetectorCluster(cls: plant.cls, entry: plant, surface: "floor", surfaceId: nil)
    for view in [SIMD2<Float>(2, 0), SIMD2(0, 3), nil, SIMD2(.nan, 1), SIMD2(0, 0)] { viewed.add(point: SIMD3(1, 0, 1), size: SIMD2(0.5, 0.8), score: 0.9, view: view) }
    assert(viewed.views.count == 2 && abs(viewed.view!.x - 0.7071) < 1e-3 && abs(viewed.view!.y - 0.7071) < 1e-3)
    assert(DetectorCluster(cls: plant.cls, entry: plant, surface: "floor", surfaceId: nil).view == nil)
    var fused: [DetectorCluster] = []
    detectorFuse(&fused, cls: plant.cls, entry: plant, point: SIMD3(1, 0, 1), size: SIMD2(0.5, 0.8), score: 0.9, surface: "floor", surfaceId: nil, view: SIMD2(0, -1))
    assert(fused[0].view == SIMD2(0, -1))
    let floorMark = detectorRoomMark(viewed, liveWalls: [])!
    assert((floorMark.json["view"] as? [Float]).map { abs($0[0] - 0.7071) < 1e-3 && abs($0[1] - 0.7071) < 1e-3 } == true)
    var badView = floorMark; badView.view = SIMD2(.infinity, 0)
    assert(!badView.isFinite)
    let turn = RoomRigidFit(yaw: .pi / 2, translationX: 5, translationY: 0, translationZ: -1, rms: 0)
    let turned = placementFitDirection(SIMD2(1, 0), fit: turn)
    let expectedTurn = placementFitPoint(SIMD3(1, 0, 0), fit: turn) - placementFitPoint(.zero, fit: turn)
    assert(abs(turned.x - expectedTurn.x) < 1e-5 && abs(turned.y - expectedTurn.z) < 1e-5)
    // Only synthetic buffers: never a camera sample. Inspect assertions only; no pixel output/artifacts.
    var source: CVPixelBuffer?
    assert(CVPixelBufferCreate(nil, 8, 4, kCVPixelFormatType_32BGRA, [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &source) == kCVReturnSuccess)
    let input = source!
    CVPixelBufferLockBaseAddress(input, [])
    let bytes = CVPixelBufferGetBaseAddress(input)!.assumingMemoryBound(to: UInt8.self), stride = CVPixelBufferGetBytesPerRow(input)
    for y in 0..<4 { for x in 0..<8 {
      let offset = y * stride + 4 * x
      bytes[offset] = 0; bytes[offset+1] = 0; bytes[offset+2] = x == 1 && y == 1 ? 255 : 0; bytes[offset+3] = 255
    } }
    CVPixelBufferUnlockBaseAddress(input, [])
    let renderer = DetectorRenderer()
    for orientation in DetectorOrientation.allCases {
      let geometry = DetectorGeometry(width: 8,height: 4,orientation: orientation)
      let output = renderer.render(input,geometry: geometry)!
      CVPixelBufferLockBaseAddress(output, .readOnly)
      let p = CVPixelBufferGetBaseAddress(output)!.assumingMemoryBound(to: UInt8.self), rowStride = CVPixelBufferGetBytesPerRow(output)
      let marker = CGPoint(x: 1.5,y: 1.5).applying(geometry.transform)
      let offset = Int(marker.y) * rowStride + Int(marker.x) * 4
      assert(p[offset+2] > 240 && p[offset] < 5)
      let padding = 600 * rowStride + 600 * 4
      for channel in 0..<3 { assert(abs(Int(p[padding+channel]) - 114) <= 1) }
      CVPixelBufferUnlockBaseAddress(output, .readOnly)
    }
    // Live floors can exist with no usable corners. Exercise the production geometry on the host.
    let corners: [simd_float3] = [SIMD3(-2,-1.5,-2), SIMD3(2,-1.5,-2), SIMD3(2,-1.5,2), SIMD3(-2,-1.5,2)]
    let polygon = corners.map { SIMD2($0.x, $0.z) }
    let edges = placementPolygonEdges(polygon)
    assert(placementPolygonArea(polygon) == 16 && placementPolygonUsable(polygon))
    assert(placementPolygonArea(polygon.reversed()) == 16)
    assert(placementPolygonContains(.zero, edges: edges))
    assert(!placementPolygonContains(SIMD2(2.2,0), edges: edges))
    assert(abs(placementPolygonEdgeDistance(SIMD2(2.2,0), edges: edges) - 0.2) < 0.0001)
    assert(placementPolygonEdgeDistance(SIMD2(3,0), edges: edges) == 1)
    assert(!placementPolygonContains(.zero, edges: []))
    assert(placementPolygonEdgeDistance(.zero, edges: []).isInfinite)
    assert(placementPolygonEdgeDistance(SIMD2(1,0), edges: [(.zero,.zero)]) == 1)
    for invalid in [Array(polygon.prefix(2)), [SIMD2<Float>(0,0),SIMD2(1,0),SIMD2(2,0)],
                    [SIMD2<Float>(0,0),SIMD2(0.4,0),SIMD2(0,0.4)],
                    [SIMD2<Float>(.nan,0),SIMD2(1,0),SIMD2(0,1)]] {
      assert(!placementPolygonUsable(invalid))
    }
    assert(placementPolygonUsable([SIMD2<Float>(0,0),SIMD2(1,0),SIMD2(0,1)])) // Exactly 0.5 m².
    let walls = [(0.0,-2.0,0.0), (2.0,0.0,Double.pi / 2), (0.0,2.0,0.0), (-2.0,0.0,Double.pi / 2)].map { x,z,yaw in
      RoomWallSnapshot(identifier: UUID().uuidString, x: x, y: 0, z: z, yaw: yaw, width: 4, height: 3, depth: 0.1)
    }
    let validRoom = PlacementRoom(walls: walls, floorCorners: corners, floors: 1)
    for invalid in [[], Array(corners.prefix(1)), Array(corners.prefix(2)),
                    [SIMD3<Float>(0,-8,0),SIMD3(0.4,-8,0),SIMD3(0,-8,0.4)]] {
      let room = PlacementRoom(walls: walls, floorCorners: invalid, floors: 1)
      assert(room.polygonSource == "walls" && room.edges.count == 4 && room.wallEdges.count == 4)
      assert(room.floor == -1.5 && room.ceiling == 1.5 && room.contains(.zero))
      for direction: Float in [-1,1] {
        let hits = room.planes(PlacementRay(origin: .zero, direction: SIMD3(0,direction,0)))
        assert(hits.count == 1 && hits[0].kind == (direction < 0 ? .floor : .ceiling))
        assert(room.planeIntersections(PlacementRay(origin: .zero, direction: SIMD3(0,direction,0)))[0].acceptedBy == .walls)
      }
    }
    let smallRoom = PlacementRoom(walls: walls, floorCorners: corners.map { SIMD3($0.x / 2,$0.y,$0.z / 2) }, floors: 1)
    assert(smallRoom.polygonSource == "floor" && smallRoom.wallEdges.count == 4)
    func vertical(_ x: Float, _ up: Bool = false) -> PlacementRay {
      PlacementRay(origin: SIMD3(x,0,0), direction: SIMD3(0,up ? 1 : -1,0))
    }
    assert(validRoom.planeIntersections(vertical(0))[0].acceptedBy == .polygon)
    assert(smallRoom.planeIntersections(vertical(1.5))[0].acceptedBy == .walls)
    for up in [false,true] {
      assert(validRoom.planeIntersections(vertical(2.2,up))[0].acceptedBy == .margin)
      assert(validRoom.planes(vertical(3,up)).isEmpty)
      assert(PlacementRoom(walls: []).planes(vertical(0,up)).isEmpty)
    }
    // snap still requires the primary polygon and its existing 0.25 m tolerance.
    assert(validRoom.snap(SIMD3(0,-1.4,0), origin: .zero)?.kind == .floor)
    assert(smallRoom.snap(SIMD3(1.5,-1.4,0), origin: .zero) == nil)
    assert(validRoom.snap(SIMD3(0,-1.2,0), origin: .zero) == nil)
    var debug = DetectorPlacementDebug()
    for t in 0..<1000 { debug.sample(validRoom, t: Double(t)) }
    assert(debug.liveRooms.count == 40)
    assert(debug.liveRooms.first!["t"] as! Double == 0 && debug.liveRooms.last!["t"] as! Double == 390)
    for pair in zip(debug.liveRooms,debug.liveRooms.dropFirst()) {
      assert((pair.1["t"] as! Double) - (pair.0["t"] as! Double) >= 10)
    }
    for (room,x,up) in [(validRoom,Float(0),false),(smallRoom,1.5,false),(validRoom,2.2,true)] {
      let intersections = room.planeIntersections(vertical(x,up))
      debug.record(t: 1, cls: "chair", intersections: intersections, wallHits: 1, selected: intersections[0].hit)
    }
    for t in 0..<100 {
      debug.record(t: Double(t), cls: "chair", intersections: validRoom.planeIntersections(vertical(3,t % 2 == 0)), wallHits: 0, selected: nil)
    }
    assert(debug.rays == 103 && debug.floorPlaneHits == 52 && debug.ceilingPlaneHits == 51)
    assert(debug.floorAccepted == 2 && debug.ceilingAccepted == 1 && debug.wallHits == 3 && debug.noHit == 100)
    assert(debug.acceptedBy == ["polygon":1,"walls":1,"margin":1] && debug.rejectedRays.count == 40)
    assert(debug.rejectedRays.first!["edgeDistance"] as! Float == 1)
    assert(JSONSerialization.isValidJSONObject(detectorBoundedJSON(["placementDebug": debug.json])!))
    // Synthetic tensors only: independent dtypes, padded strides and IOSurface backing.
    func tensor(_ values: [[Float]], type: MLMultiArrayDataType, pixelBacked: Bool = false) throws -> MLMultiArray {
      let array: MLMultiArray
      if pixelBacked {
        var buffer: CVPixelBuffer?
        assert(CVPixelBufferCreate(nil,values[0].count,values.count,kCVPixelFormatType_OneComponent16Half,
          [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary,&buffer) == kCVReturnSuccess)
        array = MLMultiArray(pixelBuffer: buffer!,shape: [1,NSNumber(value: values.count),NSNumber(value: values[0].count)])
      } else {
        let storage = UnsafeMutableRawPointer.allocate(byteCount: 512, alignment: 8)
        storage.initializeMemory(as: UInt8.self, repeating: 0, count: 512)
        array = try MLMultiArray(dataPointer: storage, shape: [1,NSNumber(value: values.count),NSNumber(value: values[0].count)],dataType: type,strides: [64,16,3],deallocator: { $0.deallocate() })
      }
      array.withUnsafeMutableBytes { bytes, strides in
        for a in values.indices { for c in values[a].indices {
          let offset = a * strides[1] + c * strides[2]
          if type == .float16 { bytes.baseAddress!.assumingMemoryBound(to: UInt16.self)[offset] = Float16(values[a][c]).bitPattern }
          else { bytes.baseAddress!.assumingMemoryBound(to: Float.self)[offset] = values[a][c] }
        } }
      }
      return array
    }
    for boxType in [MLMultiArrayDataType.float16,.float32] { for scoreType in [MLMultiArrayDataType.float16,.float32] {
      let b = try tensor([[50,50,40,40],[51,50,40,40]],type: boxType)
      let s = try tensor([[0.2,0.75],[0.1,0.6]],type: scoreType)
      let result = detectorDecodeArrays(boxes: b,scores: s,classes: 2,image: CGRect(x: 0,y: 0,width: 640,height: 320))
      assert(result.count == 1 && result[0].cls == 1 && result[0].score == 0.75)
    } }
    let pixelBoxes = try tensor([[50,50,40,40],[51,50,40,40]],type: .float16,pixelBacked: true)
    let pixelScores = try tensor([[0.2,0.75],[0.1,0.6]],type: .float16,pixelBacked: true)
    let pixelDecoded = detectorDecodeArrays(boxes: pixelBoxes,scores: pixelScores,classes: 2,image: CGRect(x: 0,y: 0,width: 640,height: 320))
    assert(pixelDecoded.count == 1 && pixelDecoded[0].score == 0.75)
    // Contiguous vector path must match the scalar decoder, including ties/nonfinite scores.
    func contiguous(_ values: [[Float]], type: MLMultiArrayDataType) throws -> MLMultiArray {
      let result = try MLMultiArray(shape: [1,NSNumber(value: values.count),NSNumber(value: values[0].count)], dataType: type)
      result.withUnsafeMutableBytes { bytes, strides in
        for a in values.indices { for c in values[a].indices {
          let i = a * strides[1] + c * strides[2]
          if type == .float16 { bytes.baseAddress!.assumingMemoryBound(to: UInt16.self)[i] = Float16(values[a][c]).bitPattern }
          else { bytes.baseAddress!.assumingMemoryBound(to: Float.self)[i] = values[a][c] }
        } }
      }
      return result
    }
    let decodeImage = CGRect(x: 0,y: 0,width: 640,height: 320)
    let decoder = DetectorArrayDecoder()
    for type in [MLMultiArrayDataType.float16,.float32] {
      for scoreRows: [[Float]] in [rawScores, [[0.75,0.75],[0.5,0.25],[0.25,0.25],[0.9,0.1],[0.9,0.1]],
        [[.nan,0.75],[.infinity,0.5],[0.25,-.infinity],[.nan,.nan],[0.9,0.1]]] {
        let b = try contiguous(rawBoxes,type: type), s = try contiguous(scoreRows,type: type)
        let reference = detectorDecode(anchors: 5,classes: 2,image: decodeImage,box: { rawBoxes[$0][$1] },score: { scoreRows[$0][$1] })
        let actual = detectorDecodeArrays(boxes: b,scores: s,classes: 2,image: decodeImage,decoder: decoder)
        assert(actual.count == reference.count)
        for (a,b) in zip(actual,reference) { assert(a.cls == b.cls && a.rect == b.rect && abs(a.score - b.score) < 0.001) }
      }
    }
    // Timing excludes synthetic tensor creation and includes bulk Float16 conversion + NMS.
    let largeBoxes = (0..<8400).map { a -> [Float] in [Float(a % 32) * 20 + 10,Float(a / 32 % 16) * 20 + 10,8,8] }
    let largeScores = (0..<8400).map { a -> [Float] in
      var row = [Float](repeating: 0.125, count: 61)
      if a % 37 == 0 { row[a % 61] = 0.75 }
      return row
    }
    let timingBoxes = try contiguous(largeBoxes,type: .float16), timingScores = try contiguous(largeScores,type: .float16)
    let expectedLarge = detectorDecode(anchors: 8400,classes: 61,image: decodeImage,box: { largeBoxes[$0][$1] },score: { largeScores[$0][$1] })
    var timings: [Double] = []
    for _ in 0..<10 {
      let start = ProcessInfo.processInfo.systemUptime
      let actual = detectorDecodeArrays(boxes: timingBoxes,scores: timingScores,classes: 61,image: decodeImage,decoder: decoder)
      timings.append((ProcessInfo.processInfo.systemUptime - start) * 1000)
      assert(actual.count == 20 && actual.map(\.cls) == expectedLarge.map(\.cls))
    }
    let maximumMs = timings.max()!
    print(String(format: "Synthetic Float16 1×8400×61 decode, -Onone: max %.3f ms (10 runs; limit 15 ms)", maximumMs))
    assert(maximumMs <= 15)
    // Different detector classes sharing a taxonomy key must remain separate.
    var spots: [DetectorCluster] = []
    let spotlight = RoomDetectorClass(cls: "spotlight",key: "lighting.spotlight",name: "Spot",anchors: ["CEILING"],roomPlanDuplicate: false)
    let surfaceSpotlight = RoomDetectorClass(cls: "surface_spotlight",key: "lighting.spotlight",name: "Spot",anchors: ["CEILING"],roomPlanDuplicate: false)
    for e in [spotlight,surfaceSpotlight,spotlight] {
      detectorFuse(&spots,cls: e.cls,entry: e,point: .zero,size: SIMD2(1,2),score: 0.8,surface: "ceiling",surfaceId: nil)
    }
    assert(spots.count == 2 && spots[0].n == 2 && spots[1].n == 1)
    // Live -> processed positions reuse the real mark fit, for clusters and placed detections.
    let fit = RoomRigidFit(yaw: .pi / 2, translationX: 10, translationY: 2, translationZ: -3, rms: 0)
    let liveRows: [[String: Any]] = [
      ["cls": "spotlight", "position": [Float(1), 2, 3]],
      ["t": 1, "placed": ["surface": "ceiling", "position": [Double(1), 2, 3]]],
      ["position": [NSNumber(value: 1), NSNumber(value: 2), NSNumber(value: 3)]],
      ["cls": "unplaced"], ["position": [1, 2]], ["position": [true, false, true]],
    ]
    let fitted = detectorApplyFit(rows: liveRows, fit: fit)
    for row in [fitted[0], fitted[1]["placed"] as! [String: Any], fitted[2]] {
      let processed = row["processedPosition"] as! [Float]
      assert(simd_length(SIMD3(processed[0], processed[1], processed[2]) - SIMD3(13, 4, -4)) < 0.0001)
      assert((row["position"] as! [NSNumber]).map(\.intValue) == [1, 2, 3])
    }
    assert(fitted[0]["cls"] as? String == "spotlight")
    assert((fitted[1]["placed"] as! [String: Any])["surface"] as? String == "ceiling")
    for row in fitted.suffix(3) { assert(row["processedPosition"] == nil) }
    let unfitted = detectorApplyFit(rows: liveRows, fit: nil)
    assert(unfitted[0]["processedPosition"] is NSNull)
    assert((unfitted[1]["placed"] as! [String: Any])["processedPosition"] is NSNull)
    for bad in [Double.nan, Double.infinity, -Double.infinity, Double.greatestFiniteMagnitude] {
      let rows = detectorApplyFit(rows: [["position": [1, bad, 3],
        "placed": ["position": [bad, 2, 3]], "processedPosition": [1, 2, 3]]], fit: fit)
      assert(rows[0]["position"] == nil && rows[0]["processedPosition"] == nil)
      let placed = rows[0]["placed"] as! [String: Any]
      assert(placed["position"] == nil && placed["processedPosition"] == nil)
      assert(JSONSerialization.isValidJSONObject(rows))
    }
    let overflowFit = RoomRigidFit(yaw: 0, translationX: Double(Float.greatestFiniteMagnitude),
      translationY: 0, translationZ: 0, rms: 0)
    let overflow = detectorApplyFit(rows: [["position": [Float.greatestFiniteMagnitude, 0, 0]]], fit: overflowFit)
    assert(overflow[0]["position"] != nil && overflow[0]["processedPosition"] == nil)
    let processedBlock = detectorBoundedJSON(["clusters": fitted, "detections": unfitted, "bad": Double.nan])!
    assert(processedBlock["bad"] == nil && JSONSerialization.isValidJSONObject(processedBlock))
    let bounded = detectorBoundedJSON(["frames": Array(repeating: ["t": 1], count: 2000), "detections": Array(repeating: ["cls": String(repeating: "x",count: 256)],count: 4000), "bad": Double.nan, "stats": ["p95": NSNull()]])!
    assert(bounded["bad"] == nil && (bounded["frames"] as! [Any]).count <= 1500)
    let sampled = detectorBoundedJSON(["frames": (1...2000).map { ["t": $0] },"stats": ["frameRowsDropped": 7]])!
    let sampledRows = sampled["frames"] as! [[String: Any]]
    assert(sampledRows.first!["t"] as! Int == 1 && sampledRows.last!["t"] as! Int == 2000)
    assert((sampled["stats"] as! [String: Any])["frameRowsDropped"] as! Int == 507)
    assert((bounded["stats"] as! [String: Any])["detectionRowsDropped"] as! Int >= 1000)
    let boundedData = try JSONSerialization.data(withJSONObject: bounded)
    assert(boundedData.count < 1_000_000)
    #if DEBUG
    assert(RoomDetectorMode(option: "gpu") == .gpu)
    #else
    assert(RoomDetectorMode(option: "gpu") == .ane) // The GPU switch is DEBUG-only; Release runs compute units .all.
    #endif
    assert(RoomDetectorMode(option: "ane") == .ane && RoomDetectorMode(option: nil) == .off && RoomDetectorMode(option: "x") == .off)
    print("RoomDetector tests passed (geometry/render, decode/NMS, contract, fusion/gates, per-class thresholds, duplicates, detected marks/origin, statistics, bounded JSON, strided tensors)")
    try await modelStoreTests(bundle: bundle)
  }
}

/// M9-1a Part 2: the downloaded-model store. Only temporary folders under /tmp; never Application Support or the network.
extension RoomDetectorTests {
  final class Counter: @unchecked Sendable {
    private let lock = NSLock(); private var value = 0
    func next() -> Int { lock.lock(); defer { lock.unlock() }; value += 1; return value }
    var count: Int { lock.lock(); defer { lock.unlock() }; return value }
  }
  struct Entry { let type: UInt32; let path: String; var data: Data? = nil; var link: String? = nil; var xattrs: Data? = nil }
  static let D = ArchiveHeader.EntryType.directory.rawValue, F = ArchiveHeader.EntryType.regularFile.rawValue

  /// Writes an lzfse Apple Archive with arbitrary (also hostile) headers, as `aa archive` would encode them.
  static func makeArchive(_ entries: [Entry], at url: URL) throws {
    guard let file = ArchiveByteStream.fileStream(path: FilePath(url.path), mode: .writeOnly, options: [.create, .truncate],
        permissions: FilePermissions(rawValue: 0o644)),
      let compressed = ArchiveByteStream.compressionStream(using: .lzfse, writingTo: file),
      let encoder = ArchiveStream.encodeStream(writingTo: compressed) else { fatalError("archive streams") }
    for entry in entries {
      let header = ArchiveHeader()
      header.append(.uint(key: ArchiveHeader.FieldKey("TYP"), value: UInt64(entry.type)))
      header.append(.string(key: ArchiveHeader.FieldKey("PAT"), value: entry.path))
      if let link = entry.link { header.append(.string(key: ArchiveHeader.FieldKey("LNK"), value: link)) }
      if let data = entry.data { header.append(.blob(key: ArchiveHeader.FieldKey("DAT"), size: UInt64(data.count))) }
      if let xattrs = entry.xattrs { header.append(.blob(key: ArchiveHeader.FieldKey("XAT"), size: UInt64(xattrs.count))) }
      try encoder.writeHeader(header)
      // Blobs follow the header in field order.
      if let data = entry.data { try data.withUnsafeBytes { try encoder.writeBlob(key: ArchiveHeader.FieldKey("DAT"), from: $0) } }
      if let xattrs = entry.xattrs { try xattrs.withUnsafeBytes { try encoder.writeBlob(key: ArchiveHeader.FieldKey("XAT"), from: $0) } }
    }
    try encoder.close(); try compressed.close(); try file.close()
  }
  static func digest(_ url: URL) throws -> String { try detectorFileSha256(url) }
  static func request(version: String = "m9-test", sha256: String, bytes: Int64, classOrder: String = String(repeating: "c", count: 64)) -> DetectorModelRequest {
    DetectorModelRequest(["version": version, "sha256": sha256, "bytes": NSNumber(value: bytes), "classOrderSha256": classOrder,
      "url": "https://bucket.example.test/models/detector/\(version).aar?X-Amz-Signature=secret"], httpOrigin: nil)!
  }

  static func modelStoreTests(bundle: String?) async throws {
    let scratch = URL(fileURLWithPath: "/tmp/keyif-m9-1a-store-" + UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: scratch) }
    let sha = String(repeating: "a", count: 64), classOrder = String(repeating: "b", count: 64)
    let valid: [String: Any] = ["version": "m42-2026-10-30", "sha256": sha, "bytes": 16_598_384, "classOrderSha256": classOrder,
      "url": "https://account.r2.cloudflarestorage.com/renoda-private/models/detector/m42-2026-10-30.aar?X-Amz-Signature=x"]

    // 1. Input validation runs before any path: sha, version, bytes, https (http only for the Debug dev origin).
    assert(DetectorModelRequest(valid, httpOrigin: nil)?.bytes == 16_598_384)
    func with(_ key: String, _ value: Any?) -> [String: Any] { var copy = valid; copy[key] = value; return copy }
    for bad in ["A" + String(repeating: "a", count: 63), String(repeating: "a", count: 63), String(repeating: "a", count: 65),
                String(repeating: "g", count: 64), "../" + String(repeating: "a", count: 61), ""] {
      assert(DetectorModelRequest(with("sha256", bad), httpOrigin: nil) == nil)
      assert(DetectorModelRequest(with("classOrderSha256", bad), httpOrigin: nil) == nil)
    }
    for bad in ["", "M42", "-m42", ".m42", "m42/x", "m42 x", "m42\n", "ä", String(repeating: "a", count: 65), "../m42"] {
      assert(DetectorModelRequest(with("version", bad), httpOrigin: nil) == nil)
    }
    for good in ["a", "m42-2026-10-30", "m9.yolox-s.e150", String(repeating: "a", count: 64)] {
      assert(DetectorModelRequest(with("version", good), httpOrigin: nil) != nil)
    }
    for bad: Any? in [0, -1, 1.5, Double(DetectorModelRequest.maxBytes) + 1, Double.nan, Double.infinity, NSNumber(value: true), "10", nil] {
      assert(DetectorModelRequest(with("bytes", bad), httpOrigin: nil) == nil)
    }
    assert(DetectorModelRequest(with("bytes", NSNumber(value: DetectorModelRequest.maxBytes)), httpOrigin: nil) != nil)
    for bad in ["http://account.r2.cloudflarestorage.com/x.aar", "file:///tmp/x.aar", "https://user:pass@host.test/x.aar",
                "ftp://host.test/x.aar", "https:///x.aar", "not a url", "/tmp/x.aar"] {
      assert(DetectorModelRequest(with("url", bad), httpOrigin: nil) == nil)
    }
    assert(DetectorModelRequest(with("url", nil), httpOrigin: nil) == nil && DetectorModelRequest(with("version", nil), httpOrigin: nil) == nil)
    let origin = URL(string: "http://192.168.1.20:9000")!
    assert(DetectorModelRequest(with("url", "http://192.168.1.20:9000/keyif-m9-private/x.aar"), httpOrigin: origin) != nil)
    assert(DetectorModelRequest(with("url", "http://192.168.1.20:9001/x.aar"), httpOrigin: origin) == nil)
    assert(DetectorModelRequest(with("url", "http://192.168.1.21:9000/x.aar"), httpOrigin: origin) == nil)
    assert(!detectorDownloadAllowed(URL(string: "http://192.168.1.20:9000/x")!, httpOrigin: URL(string: "https://192.168.1.20:9000")!))
    assert(detectorDebugHTTPOrigin() == nil) // No Info.plist origin on the host; Release never reads it.

    // 1b. M9-1g: computeUnits is optional and additive; an unknown or mistyped value fails closed (never a silent `.all`).
    assert(DetectorModelRequest(valid, httpOrigin: nil)?.computeUnits == nil)
    assert(DetectorModelRequest(with("computeUnits", NSNull()), httpOrigin: nil)?.computeUnits == nil)
    for name in ["all", "cpuAndGPU", "cpuOnly", "cpuAndNeuralEngine"] {
      assert(DetectorModelRequest(with("computeUnits", name), httpOrigin: nil)?.computeUnits == name)
    }
    for bad: Any in ["ane", "GPU", "cpuandgpu", "", " all", "all\n", 3, true, ["all"]] {
      assert(DetectorModelRequest(with("computeUnits", bad), httpOrigin: nil) == nil)
    }
    let plainRequest = DetectorModelRequest(valid, httpOrigin: nil)!, gpuRequest0 = DetectorModelRequest(with("computeUnits", "cpuAndGPU"), httpOrigin: nil)!
    assert(!plainRequest.sameModel(gpuRequest0) && plainRequest.identity != gpuRequest0.identity)
    assert(detectorComputeUnits(named: "all") == .all && detectorComputeUnits(named: "cpuAndGPU") == .cpuAndGPU
      && detectorComputeUnits(named: "cpuOnly") == .cpuOnly && detectorComputeUnits(named: "cpuAndNeuralEngine") == .cpuAndNeuralEngine
      && detectorComputeUnits(named: "ane") == nil && detectorComputeUnits(named: "") == nil)
    // Today's behaviour without a model value; the registry's value wins in every mode (a model that fails parity on the ANE stays off it).
    for mode in [RoomDetectorMode.off, .ane] {
      let none = detectorEffectiveComputeUnits(model: nil, mode: mode)
      assert(none.units == .all && none.name == "all" && none.source == "mode")
    }
    let debugGPU = detectorEffectiveComputeUnits(model: nil, mode: .gpu)
    assert(debugGPU.units == .cpuAndGPU && debugGPU.name == "cpuAndGPU" && debugGPU.source == "mode")
    for mode in [RoomDetectorMode.off, .ane, .gpu] {
      let chosen = detectorEffectiveComputeUnits(model: "cpuAndGPU", mode: mode)
      assert(chosen.units == .cpuAndGPU && chosen.name == "cpuAndGPU" && chosen.source == "model")
    }
    assert(detectorEffectiveComputeUnits(model: "all", mode: .gpu).units == .all && detectorEffectiveComputeUnits(model: "cpuOnly", mode: .gpu).units == .cpuOnly)
    assert(detectorEffectiveComputeUnits(model: "bogus", mode: .off).source == "mode") // Unreachable from a request or pin; defensive.

    // 2. Archive decoding: only D/F entries under the package root, no traversal, caps before reading.
    let defaults = DetectorArchiveLimits()
    assert(defaults.entries == 200 && defaults.totalBytes == 128 * 1024 * 1024 && defaults.fileBytes == 64 * 1024 * 1024)
    let root = "RenodaDetector.mlpackage"
    let good: [Entry] = [Entry(type: D, path: root), Entry(type: D, path: root + "/Data"),
      Entry(type: F, path: root + "/Data/weight.bin", data: Data([1, 2, 3, 4, 5])), Entry(type: F, path: root + "/Manifest.json", data: Data("{}".utf8)),
      Entry(type: F, path: root + "/Data/empty.bin")]
    func unpack(_ entries: [Entry], limits: DetectorArchiveLimits = DetectorArchiveLimits()) throws -> (URL, URL) {
      let folder = scratch.appendingPathComponent(UUID().uuidString, isDirectory: true)
      let destination = folder.appendingPathComponent("package", isDirectory: true)
      try FileManager.default.createDirectory(at: destination, withIntermediateDirectories: true)
      let archive = folder.appendingPathComponent("model.aar")
      try makeArchive(entries, at: archive)
      return (try detectorUnpackArchive(archive, into: destination, limits: limits), folder)
    }
    let (package, _) = try unpack(good)
    assert(package.lastPathComponent == root)
    let weights = try Data(contentsOf: package.appendingPathComponent("Data/weight.bin"))
    let empty = try Data(contentsOf: package.appendingPathComponent("Data/empty.bin"))
    assert(weights == Data([1, 2, 3, 4, 5]) && empty.isEmpty)
    let permissions = try FileManager.default.attributesOfItem(atPath: package.appendingPathComponent("Manifest.json").path)[.posixPermissions] as! NSNumber
    assert(permissions.intValue == 0o644)
    func refused(_ entries: [Entry], limits: DetectorArchiveLimits = DetectorArchiveLimits(), _ label: String) {
      do { _ = try unpack(entries, limits: limits); fatalError("accepted hostile archive: \(label)") }
      catch let failure as DetectorModelFailure { assert(failure.code == "ARCHIVE_INVALID", label) }
      catch { fatalError("unexpected error for \(label): \(error)") }
    }
    // The path rule itself; AppleArchive's decoder already refuses most of these before our checks run.
    assert(detectorArchivePathComponents(root + "/Data/weight.bin") == [root, "Data", "weight.bin"])
    assert(detectorArchivePathComponents(root) == [root])
    for bad in [root + "/../evil", root + "/Data/../../evil", root + "/..", "/" + root, root + "//x", root + "/./x", root + "/x/",
                "Other.mlpackage/x", "", "..", root + "/a\0b", root + "/" + String(repeating: "a", count: 1024),
                ([root] + Array(repeating: "a", count: 32)).joined(separator: "/")] {
      assert(detectorArchivePathComponents(bad) == nil, bad)
    }
    let base = Array(good.prefix(2))
    refused(base + [Entry(type: F, path: root + "/../evil", data: Data([1]))], "traversal")
    refused(base + [Entry(type: F, path: root + "/Data/../../evil", data: Data([1]))], "dotdot component")
    refused(base + [Entry(type: D, path: root + "/..")], "dotdot directory")
    refused(base + [Entry(type: F, path: "/tmp/keyif-m9-1a-evil", data: Data([1]))], "absolute path")
    refused(base + [Entry(type: F, path: root + "//x", data: Data([1]))], "empty component")
    refused(base + [Entry(type: F, path: root + "/./x", data: Data([1]))], "dot component")
    refused(base + [Entry(type: F, path: root + "/x/", data: Data([1]))], "trailing slash")
    refused(base + [Entry(type: F, path: "Other.mlpackage/x", data: Data([1]))], "foreign root")
    refused([Entry(type: F, path: root + "/x", data: Data([1]))], "file before root")
    refused([Entry(type: D, path: root + "/Data")], "root not first")
    refused(base + [Entry(type: ArchiveHeader.EntryType.link.rawValue, path: root + "/link", link: "/etc/passwd")], "symlink")
    refused(base + [Entry(type: 72, path: root + "/hard", link: root + "/Data")], "hard link")
    refused(base + [Entry(type: ArchiveHeader.EntryType.fifo.rawValue, path: root + "/fifo")], "unknown type")
    refused(base + [Entry(type: D, path: root + "/withData", data: Data([1]))], "directory with data")
    // Security review #2: only DAT may carry bytes (the reviewer's probe declared a 512 MB XAT on the root entry).
    refused([Entry(type: D, path: root, xattrs: Data(repeating: 0, count: 64))] + Array(good.dropFirst()), "xattr blob on the root")
    refused(base + [Entry(type: F, path: root + "/Data/x", data: Data([1]), xattrs: Data([0]))], "xattr blob on a file")
    refused(base + [Entry(type: F, path: root + "/Data/a", data: Data([1])), Entry(type: F, path: root + "/Data/a", data: Data([2]))], "duplicate")
    refused(base + [Entry(type: F, path: root + "/Missing/a", data: Data([1]))], "missing parent")
    refused(good, limits: DetectorArchiveLimits(entries: 4, totalBytes: 1 << 20, fileBytes: 1 << 20), "entry cap")
    _ = try unpack(good, limits: DetectorArchiveLimits(entries: 5, totalBytes: 7, fileBytes: 5)) // Exactly at every cap.
    refused(good, limits: DetectorArchiveLimits(entries: 5, totalBytes: 1 << 20, fileBytes: 4), "per-file cap")
    refused(good, limits: DetectorArchiveLimits(entries: 5, totalBytes: 6, fileBytes: 5), "total cap")
    refused([], "empty archive")
    let garbage = scratch.appendingPathComponent("garbage.aar")
    try Data((0..<4096).map { UInt8(truncatingIfNeeded: $0 &* 31) }).write(to: garbage)
    let garbageDestination = scratch.appendingPathComponent("garbage", isDirectory: true)
    try FileManager.default.createDirectory(at: garbageDestination, withIntermediateDirectories: true)
    do { _ = try detectorUnpackArchive(garbage, into: garbageDestination); fatalError("garbage accepted") }
    catch let failure as DetectorModelFailure { assert(failure.code == "ARCHIVE_INVALID") }
    assert(!FileManager.default.fileExists(atPath: scratch.appendingPathComponent("evil").path))
    assert(!FileManager.default.fileExists(atPath: "/tmp/keyif-m9-1a-evil"))

    // 3. Fetch, size and sha are checked before a single header is decoded.
    let hostile = scratch.appendingPathComponent("hostile.aar")
    try makeArchive(base + [Entry(type: F, path: root + "/../evil", data: Data([1]))], at: hostile)
    let hostileBytes = try (FileManager.default.attributesOfItem(atPath: hostile.path)[.size] as! NSNumber).int64Value
    func copying(_ source: URL, counter: Counter, delay: UInt64 = 0) -> DetectorModelFetch {
      { _, destination in
        _ = counter.next()
        if delay > 0 { try? await Task.sleep(nanoseconds: delay) }
        do { try FileManager.default.copyItem(at: source, to: destination); return nil } catch { return "DOWNLOAD_FAILED" }
      }
    }
    func storeRoot() -> URL { scratch.appendingPathComponent("store-" + UUID().uuidString, isDirectory: true) }
    func store(_ root: URL, _ fetch: @escaping DetectorModelFetch) -> DetectorModelStore {
      DetectorModelStore(root: { try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true); return root },
        fetch: fetch, computeUnits: .cpuOnly)
    }
    func leftovers(_ root: URL) -> [String] { (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? [] }
    var counter = Counter()
    var folder = storeRoot()
    var subject = store(folder, copying(hostile, counter: counter))
    var status = await subject.ensure(request(sha256: String(repeating: "0", count: 64), bytes: hostileBytes))
    assert(status == DetectorModelStatus(state: .error, version: "m9-test", code: "SHA_MISMATCH") && counter.count == 1)
    assert(leftovers(folder).isEmpty && !FileManager.default.fileExists(atPath: folder.deletingLastPathComponent().appendingPathComponent("evil").path))
    let shaStatus = await subject.status()
    assert(shaStatus == DetectorModelStatus(state: .error, version: "m9-test", code: "SHA_MISMATCH"))
    status = await subject.ensure(request(sha256: try digest(hostile), bytes: hostileBytes + 1))
    assert(status.code == "SIZE_MISMATCH" && leftovers(folder).isEmpty)
    status = await subject.ensure(request(sha256: try digest(hostile), bytes: hostileBytes))
    assert(status.code == "ARCHIVE_INVALID" && leftovers(folder).isEmpty) // Correct digest: only now are headers decoded.
    subject = store(folder, { _, _ in "DOWNLOAD_FAILED" })
    let fetchCode = await subject.ensure(request(sha256: sha, bytes: 10)).code
    assert(fetchCode == "DOWNLOAD_FAILED")

    // 4. Single flight: concurrent callers share one download; clear() cancels it and removes the cache.
    counter = Counter()
    folder = storeRoot()
    let single = store(folder, copying(hostile, counter: counter, delay: 300_000_000))
    let shared = request(sha256: try digest(hostile), bytes: hostileBytes)
    let relinked = DetectorModelRequest(["version": shared.version, "sha256": shared.sha256, "bytes": NSNumber(value: shared.bytes),
      "classOrderSha256": shared.classOrderSha256, "url": "https://bucket.example.test/fresh-link.aar"], httpOrigin: nil)!
    assert(relinked != shared && relinked.sameModel(shared))
    async let first = single.ensure(shared)
    async let second = single.ensure(relinked) // A fresh link for the same model joins the running flight.
    try await Task.sleep(nanoseconds: 100_000_000)
    let inFlight = await single.status()
    assert(inFlight == DetectorModelStatus(state: .downloading, version: "m9-test"))
    let results = await [first, second]
    assert(counter.count == 1 && results[0] == results[1] && results[0].code == "ARCHIVE_INVALID")
    counter = Counter()
    let cancelling = store(folder, copying(hostile, counter: counter, delay: 500_000_000))
    async let cancelled = cancelling.ensure(shared)
    try await Task.sleep(nanoseconds: 100_000_000)
    await cancelling.clear()
    let cancelledCode = await cancelled.code
    assert(cancelledCode == "CANCELLED" && counter.count == 1)
    let afterClear = await cancelling.status()
    assert(afterClear == DetectorModelStatus(state: .missing))
    assert(!FileManager.default.fileExists(atPath: folder.path) || leftovers(folder).isEmpty)
    // Review fix 2: archive failures are remembered per model identity for the process; a new sha256 tries again.
    counter = Counter()
    folder = storeRoot()
    let remembering = store(folder, copying(hostile, counter: counter))
    let broken = request(sha256: try digest(hostile), bytes: hostileBytes)
    for _ in 0..<3 {
      let again = await remembering.ensure(broken)
      assert(again == DetectorModelStatus(state: .error, version: "m9-test", code: "ARCHIVE_INVALID"))
    }
    assert(counter.count == 1)
    await remembering.clear() // Sign-out does not forget a broken archive either.
    let afterSignOut = await remembering.ensure(broken)
    assert(afterSignOut.code == "ARCHIVE_INVALID" && counter.count == 1)
    let rememberedStatus = await remembering.status()
    assert(rememberedStatus == DetectorModelStatus(state: .error, version: "m9-test", code: "ARCHIVE_INVALID"))
    let fixedEntry = await remembering.ensure(request(version: "m9-fixed", sha256: String(repeating: "1", count: 64), bytes: hostileBytes))
    assert(fixedEntry.code == "SHA_MISMATCH" && counter.count == 2)
    let fetchFailure = store(folder, { _, _ in "DOWNLOAD_FAILED" })
    for _ in 0..<2 { _ = await fetchFailure.ensure(broken) } // Network failures are not terminal: both calls try.
    // Review fix 4: a cached model that fails to load is LOAD_FAILED and kept; it is not MODEL_CONTRACT.
    folder = storeRoot()
    let unloadable = folder.appendingPathComponent(String(repeating: "d", count: 64), isDirectory: true)
    try FileManager.default.createDirectory(at: unloadable.appendingPathComponent("RenodaDetector.mlmodelc"), withIntermediateDirectories: true)
    try JSONSerialization.data(withJSONObject: ["version": "m9-test", "sha256": unloadable.lastPathComponent, "classOrderSha256": classOrder])
      .write(to: unloadable.appendingPathComponent("model.json"))
    counter = Counter()
    let loading = store(folder, copying(hostile, counter: counter))
    let loadFailed = await loading.ensure(request(sha256: unloadable.lastPathComponent, bytes: 10, classOrder: classOrder))
    assert(loadFailed.code == "LOAD_FAILED" && counter.count == 0)
    assert(DetectorModelStore.cachedModel(in: folder)?.sha256 == unloadable.lastPathComponent)
    // Security review #5: a crash's staging folder is removed when the store starts.
    try FileManager.default.createDirectory(at: folder.appendingPathComponent(".staging-crashed/package"), withIntermediateDirectories: true)
    _ = store(folder, copying(hostile, counter: counter))
    assert(leftovers(folder) == [unloadable.lastPathComponent])
    // Fix-review 1 (the reviewer's probe): a leased folder pinned to v1 survives ensure(v2, same sha) whose fetch fails.
    folder = storeRoot()
    let leasedFolder = folder.appendingPathComponent(sha, isDirectory: true)
    try FileManager.default.createDirectory(at: leasedFolder.appendingPathComponent("RenodaDetector.mlmodelc"), withIntermediateDirectories: true)
    try JSONSerialization.data(withJSONObject: ["version": "v1", "sha256": sha, "classOrderSha256": classOrder])
      .write(to: leasedFolder.appendingPathComponent("model.json"))
    let probeLease = DetectorModelLease.acquire(in: folder, version: "v1")
    assert(probeLease?.sha256 == sha)
    let probe = await store(folder, { _, _ in "DOWNLOAD_FAILED" }).ensure(request(version: "v2", sha256: sha, bytes: 10, classOrder: classOrder))
    assert(probe.code == "DOWNLOAD_FAILED" && FileManager.default.fileExists(atPath: leasedFolder.appendingPathComponent("RenodaDetector.mlmodelc").path))
    assert(DetectorModelStore.cachedModel(in: folder, version: "v1")?.sha256 == sha)
    // Unleased, a failed download still keeps the only usable cache.
    DetectorModelLease.release(sha)
    _ = await store(folder, { _, _ in "DOWNLOAD_FAILED" }).ensure(request(version: "v2", sha256: sha, bytes: 10, classOrder: classOrder))
    assert(DetectorModelStore.cachedModel(in: folder, version: "v1")?.sha256 == sha)
    // The lease primitives: replace and removeIfUnheld never touch a held folder.
    let staged = folder.appendingPathComponent(".staging-x/version", isDirectory: true)
    try FileManager.default.createDirectory(at: staged, withIntermediateDirectories: true)
    _ = DetectorModelLease.acquire(in: folder, version: "v1")
    let heldReplace = try DetectorModelLease.replace(staged: staged, destination: leasedFolder)
    assert(!heldReplace && !DetectorModelLease.removeIfUnheld(leasedFolder))
    assert(FileManager.default.fileExists(atPath: staged.path) && FileManager.default.fileExists(atPath: leasedFolder.path))
    DetectorModelLease.release(sha)
    let freeReplace = try DetectorModelLease.replace(staged: staged, destination: leasedFolder)
    assert(freeReplace && !FileManager.default.fileExists(atPath: staged.path))
    assert(DetectorModelStore.cachedModel(in: folder) == nil) // The staged folder (no model) replaced the old one.
    assert(DetectorModelLease.removeIfUnheld(leasedFolder) && !FileManager.default.fileExists(atPath: leasedFolder.path))
    // Fix-review 2: local disk and I/O errors are STORAGE_FAILED, never remembered; a duplicate entry stays ARCHIVE_INVALID.
    assert(!DetectorModelStore.terminalCodes.contains("STORAGE_FAILED") && !DetectorModelStore.terminalCodes.contains("IN_USE"))
    assert(detectorIsStorageError(Errno.noSpace) && detectorIsStorageError(Errno.diskQuotaExceeded) && !detectorIsStorageError(Errno.fileExists))
    let nested = NSError(domain: "com.apple.CoreML", code: 0, userInfo: [NSUnderlyingErrorKey: NSError(domain: NSCocoaErrorDomain, code: 1,
      userInfo: [NSUnderlyingErrorKey: NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC))])])
    assert(detectorIsStorageError(nested) && detectorIsStorageError(CocoaError(.fileWriteOutOfSpace)))
    assert(!detectorIsStorageError(NSError(domain: "com.apple.CoreML", code: 3)) && !detectorIsStorageError(DetectorModelFailure(code: "COMPILE_FAILED")))
    assert(detectorWriteFailure(Errno.fileExists).code == "ARCHIVE_INVALID" && detectorWriteFailure(CocoaError(.fileWriteFileExists)).code == "ARCHIVE_INVALID")
    assert(detectorWriteFailure(Errno.noSpace).code == "STORAGE_FAILED" && detectorWriteFailure(CocoaError(.fileWriteNoPermission)).code == "STORAGE_FAILED")
    let readOnly = scratch.appendingPathComponent("read-only", isDirectory: true)
    try FileManager.default.createDirectory(at: readOnly, withIntermediateDirectories: true)
    let readOnlyArchive = scratch.appendingPathComponent("read-only.aar")
    try makeArchive(good, at: readOnlyArchive)
    try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: readOnly.path)
    do { _ = try detectorUnpackArchive(readOnlyArchive, into: readOnly); fatalError("unpacked into a read-only folder") }
    catch let failure as DetectorModelFailure { assert(failure.code == "STORAGE_FAILED", failure.code) }
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: readOnly.path)
    // M9-1g: the pin file carries the units; a cache entry written before the field has none; an unknown value makes the entry unusable.
    folder = storeRoot()
    func pinnedEntry(_ digit: String, units: String?) throws {
      let entry = folder.appendingPathComponent(String(repeating: digit, count: 64), isDirectory: true)
      try FileManager.default.createDirectory(at: entry.appendingPathComponent("RenodaDetector.mlmodelc"), withIntermediateDirectories: true)
      var pin = ["version": "u-" + digit, "sha256": entry.lastPathComponent, "classOrderSha256": classOrder]
      if let units { pin["computeUnits"] = units }
      try JSONSerialization.data(withJSONObject: pin).write(to: entry.appendingPathComponent("model.json"))
    }
    try pinnedEntry("1", units: nil); try pinnedEntry("2", units: "cpuAndGPU"); try pinnedEntry("3", units: "ane"); try pinnedEntry("4", units: "cpuOnly")
    assert(DetectorModelStore.cachedModel(in: folder, version: "u-1")?.computeUnits == nil && DetectorModelStore.cachedModel(in: folder, version: "u-1") != nil)
    assert(DetectorModelStore.cachedModel(in: folder, version: "u-2")?.computeUnits == "cpuAndGPU")
    assert(DetectorModelStore.cachedModel(in: folder, version: "u-4")?.computeUnits == "cpuOnly")
    assert(DetectorModelStore.cachedModel(in: folder, version: "u-3") == nil)
    let leasedUnits = DetectorModelLease.acquire(in: folder, version: "u-2")
    assert(leasedUnits?.computeUnits == "cpuAndGPU") // What RoomDetector.start() reads.
    DetectorModelLease.release(String(repeating: "2", count: 64))
    print("DetectorModelStore tests passed (validation, archive decoding/caps, sha before unpack, single flight, clear, terminal failures, LOAD_FAILED, staging cleanup, lease-safe replace, STORAGE_FAILED)")
    try downloadDelegateTests(scratch)

    // 5. End to end with the real bundle (read-only source): download → sha → unpack → compile → pin → ready.
    guard let bundle else { print("DetectorModelStore real-bundle test skipped (no --bundle)"); return }
    let bundleFolder = URL(fileURLWithPath: bundle, isDirectory: true)
    let sidecar = try JSONSerialization.jsonObject(with: Data(contentsOf: bundleFolder.appendingPathComponent("model.json"))) as! [String: Any]
    let archiveName = try FileManager.default.contentsOfDirectory(atPath: bundle).first { $0.hasSuffix(".aar") }!
    let archive = bundleFolder.appendingPathComponent(archiveName)
    let real = DetectorModelRequest(["version": sidecar["version"]!, "sha256": sidecar["archiveSha256"]!, "bytes": sidecar["bytes"]!,
      "classOrderSha256": sidecar["classOrderSha256"]!, "url": "https://bucket.example.test/x.aar"], httpOrigin: nil)!
    let archiveDigest = try digest(archive)
    assert(archiveDigest == real.sha256)
    // A wrong class-order pin is MODEL_CONTRACT, and nothing is cached.
    counter = Counter()
    folder = storeRoot()
    subject = store(folder, copying(archive, counter: counter))
    let wrongPin = request(version: real.version, sha256: real.sha256, bytes: real.bytes, classOrder: String(repeating: "f", count: 64))
    status = await subject.ensure(wrongPin)
    assert(status == DetectorModelStatus(state: .error, version: real.version, code: "MODEL_CONTRACT") && leftovers(folder).isEmpty)
    assert(DetectorModelStore.cachedModel(in: folder) == nil)
    // An older version and a stale staging folder are removed once the new model is published.
    let older = folder.appendingPathComponent(String(repeating: "e", count: 64), isDirectory: true)
    try FileManager.default.createDirectory(at: older.appendingPathComponent("RenodaDetector.mlmodelc"), withIntermediateDirectories: true)
    try JSONSerialization.data(withJSONObject: ["version": "m1-old", "sha256": older.lastPathComponent, "classOrderSha256": real.classOrderSha256])
      .write(to: older.appendingPathComponent("model.json"))
    try FileManager.default.createDirectory(at: folder.appendingPathComponent(".staging-stale"), withIntermediateDirectories: true)
    assert(DetectorModelStore.cachedModel(in: folder)?.version == "m1-old")
    let started = Date()
    status = await subject.ensure(real)
    print(String(format: "Real bundle %@: unpack + compile + contract load %.1f s", real.version, Date().timeIntervalSince(started)))
    assert(status == DetectorModelStatus(state: .ready, version: real.version) && counter.count == 2)
    assert(leftovers(folder) == [real.sha256])
    let cached = DetectorModelStore.cachedModel(in: folder, version: real.version)!
    assert(cached.sha256 == real.sha256 && cached.classOrderSha256 == real.classOrderSha256)
    assert(DetectorModelStore.cachedModel(in: folder, version: "m1-old") == nil)
    let versionFolder = cached.url.deletingLastPathComponent()
    let backup = try versionFolder.resourceValues(forKeys: [.isExcludedFromBackupKey])
    assert(backup.isExcludedFromBackup == true)
    assert(Set(leftovers(versionFolder)) == ["RenodaDetector.mlmodelc", "model.json"])
    let configuration = MLModelConfiguration(); configuration.computeUnits = .cpuOnly
    let loaded = try MLModel(contentsOf: cached.url, configuration: configuration)
    assert(detectorModelLabels(loaded.modelDescription)?.count == (sidecar["labels"] as! [String]).count)
    assert(detectorClassOrderMatches(loaded.modelDescription, pin: real.classOrderSha256))
    assert(!detectorClassOrderMatches(loaded.modelDescription, pin: String(repeating: "f", count: 64)))
    assert(!detectorClassOrderMatches(loaded.modelDescription, pin: "not-a-sha"))
    // Review fix 3: a leased (in-use) folder survives a publish and is removed by a later sync once released.
    let inUse = folder.appendingPathComponent(String(repeating: "9", count: 64), isDirectory: true)
    try FileManager.default.createDirectory(at: inUse.appendingPathComponent("RenodaDetector.mlmodelc"), withIntermediateDirectories: true)
    try JSONSerialization.data(withJSONObject: ["version": "m2-scan", "sha256": inUse.lastPathComponent, "classOrderSha256": real.classOrderSha256])
      .write(to: inUse.appendingPathComponent("model.json"))
    let lease = DetectorModelLease.acquire(in: folder, version: "m2-scan")
    assert(lease?.sha256 == inUse.lastPathComponent && DetectorModelLease.acquire(in: folder, version: "absent") == nil)
    _ = await subject.ensure(real)
    assert(Set(leftovers(folder)) == [real.sha256, inUse.lastPathComponent])
    DetectorModelLease.release(inUse.lastPathComponent)
    _ = await subject.ensure(real)
    assert(leftovers(folder) == [real.sha256])
    // Ready again from the cache without a download; status reports the pinned version.
    status = await subject.ensure(real)
    assert(status.state == .ready && counter.count == 2)
    let readyStatus = await subject.status()
    assert(readyStatus == DetectorModelStatus(state: .ready, version: real.version))
    // A pin that no longer matches the cached copy is rebuilt (here: refused) and the stale copy removed.
    subject = store(folder, copying(archive, counter: counter))
    status = await subject.ensure(wrongPin)
    assert(status.code == "MODEL_CONTRACT" && DetectorModelStore.cachedModel(in: folder) == nil)
    let rememberedPin = await subject.ensure(wrongPin) // Remembered: no second download of a refused model.
    let fetches = counter.count
    assert(rememberedPin.code == "MODEL_CONTRACT")
    _ = await subject.ensure(wrongPin)
    assert(counter.count == fetches)
    status = await subject.ensure(real)
    assert(status.state == .ready)
    // M9-1g: the registry's compute units are pinned with the model. A copy cached without them is rebuilt when the registry adds
    // them (and back), never silently kept on the old setting; the same units are a cache hit.
    let gpuRequest = DetectorModelRequest(["version": real.version, "sha256": real.sha256, "bytes": NSNumber(value: real.bytes),
      "classOrderSha256": real.classOrderSha256, "computeUnits": "cpuAndGPU", "url": "https://bucket.example.test/x.aar"], httpOrigin: nil)!
    assert(!gpuRequest.sameModel(real))
    let beforeUnits = counter.count
    status = await subject.ensure(gpuRequest)
    assert(status == DetectorModelStatus(state: .ready, version: real.version) && counter.count == beforeUnits + 1)
    let gpuCached = DetectorModelStore.cachedModel(in: folder, version: real.version)!
    assert(gpuCached.computeUnits == "cpuAndGPU" && gpuCached.sha256 == real.sha256)
    let gpuPin = try JSONSerialization.jsonObject(with: Data(contentsOf: gpuCached.url.deletingLastPathComponent().appendingPathComponent("model.json"))) as! [String: String]
    assert(gpuPin["computeUnits"] == "cpuAndGPU" && gpuPin["version"] == real.version)
    status = await subject.ensure(gpuRequest)
    assert(status.state == .ready && counter.count == beforeUnits + 1)
    status = await subject.ensure(real) // The registry row without the field again (rollback): rebuilt without units.
    assert(status.state == .ready && counter.count == beforeUnits + 2)
    assert(DetectorModelStore.cachedModel(in: folder, version: real.version)?.computeUnits == nil)
    // Fix-review 1: while a scan holds the folder, the same archive under another pin is staged and discarded
    // (IN_USE, not remembered), and a refused pin never removes it; after release the next sync publishes.
    let held = DetectorModelLease.acquire(in: folder, version: real.version)!
    let relabel = request(version: "m9-relabel", sha256: real.sha256, bytes: real.bytes, classOrder: real.classOrderSha256)
    let relabelling = store(folder, copying(archive, counter: counter))
    status = await relabelling.ensure(relabel)
    assert(status.code == "IN_USE" && DetectorModelStore.cachedModel(in: folder, version: real.version)?.sha256 == real.sha256)
    assert(leftovers(folder) == [real.sha256])
    let refusing = await store(folder, copying(archive, counter: counter)).ensure(wrongPin)
    assert(refusing.code == "MODEL_CONTRACT" && DetectorModelStore.cachedModel(in: folder, version: real.version) != nil)
    DetectorModelLease.release(held.sha256)
    status = await relabelling.ensure(relabel)
    assert(status == DetectorModelStatus(state: .ready, version: "m9-relabel") && leftovers(folder) == [real.sha256])
    await subject.clear()
    assert(!FileManager.default.fileExists(atPath: folder.path) && DetectorModelStore.cachedModel(in: folder) == nil)
    let clearedStatus = await subject.status()
    assert(clearedStatus == DetectorModelStatus(state: .missing))
    print("DetectorModelStore real-bundle test passed (\(real.version), \(real.bytes) bytes)")
  }

  /// Review nit and security #3: the URLSession delegate, driven directly (no network, no resumed task).
  static func downloadDelegateTests(_ scratch: URL) throws {
    let original = request(sha256: String(repeating: "a", count: 64), bytes: 100)
    let session = URLSession(configuration: .ephemeral)
    defer { session.invalidateAndCancel() }
    let task = session.downloadTask(with: original.url)
    let response = HTTPURLResponse(url: original.url, statusCode: 302, httpVersion: nil, headerFields: nil)!
    func run(_ body: (DetectorModelDownload) -> Void, error: Error? = URLError(.cancelled)) -> String? {
      let download = DetectorModelDownload(request: original, destination: scratch.appendingPathComponent(UUID().uuidString), httpOrigin: nil)
      var result: String?? = .none
      assert(download.attach({ result = .some($0) }, session: nil))
      body(download)
      download.urlSession(session, task: task, didCompleteWithError: error)
      download.urlSession(session, task: task, didCompleteWithError: nil) // A second completion is ignored.
      guard case .some(let code) = result else { fatalError("no completion") }
      return code
    }
    func redirect(_ target: String) -> Bool {
      var followed = false
      _ = run { download in
        download.urlSession(session, task: task, willPerformHTTPRedirection: response,
          newRequest: URLRequest(url: URL(string: target)!)) { followed = $0 != nil }
      }
      return followed
    }
    assert(redirect("https://bucket.example.test/models/detector/other.aar"))
    assert(!redirect("https://evil.example.test/x.aar"))
    assert(!redirect("https://bucket.example.test:8443/x.aar"))
    assert(!redirect("http://bucket.example.test/x.aar"))
    assert(run { download in
      download.urlSession(session, task: task, willPerformHTTPRedirection: response,
        newRequest: URLRequest(url: URL(string: "https://evil.example.test/x.aar")!)) { _ in }
    } == "DOWNLOAD_FAILED")
    assert(detectorRedirectAllowed(URL(string: "http://192.168.1.20:9000/x")!, original: original.url, httpOrigin: URL(string: "http://192.168.1.20:9000")!))
    assert(!detectorRedirectAllowed(URL(string: "http://192.168.1.20:9000/x")!, original: original.url, httpOrigin: nil))
    // The byte cap applies while bytes arrive, before any file exists.
    assert(run { $0.urlSession(session, downloadTask: task, didWriteData: 1, totalBytesWritten: 101, totalBytesExpectedToWrite: -1) } == "SIZE_MISMATCH")
    assert(run { $0.urlSession(session, downloadTask: task, didWriteData: 1, totalBytesWritten: 1, totalBytesExpectedToWrite: 101) } == "SIZE_MISMATCH")
    assert(run({ $0.urlSession(session, downloadTask: task, didWriteData: 100, totalBytesWritten: 100, totalBytesExpectedToWrite: 100) }) == "DOWNLOAD_FAILED")
    let constrained = URLError(.notConnectedToInternet, userInfo: [NSURLErrorNetworkUnavailableReasonKey: URLError.NetworkUnavailableReason.constrained.rawValue])
    assert(run({ _ in }, error: constrained) == "NETWORK_CONSTRAINED")
    // Low Data Mode never downloads; ordinary cellular may.
    let configuration = DetectorModelDownload.configuration()
    assert(!configuration.allowsConstrainedNetworkAccess && configuration.allowsExpensiveNetworkAccess && configuration.urlCache == nil)
    // cancel() completes once; a start after cancel never touches the network.
    let cancelled = DetectorModelDownload(request: original, destination: scratch.appendingPathComponent("never"), httpOrigin: nil)
    var codes: [String?] = []
    assert(cancelled.attach({ codes.append($0) }, session: nil))
    cancelled.cancel(); cancelled.cancel()
    cancelled.start { codes.append($0) }
    assert(codes == ["CANCELLED", "CANCELLED"])
    print("DetectorModelDownload delegate tests passed (redirect host rule, byte cap, Low Data Mode, cancel)")
  }
}
