import Foundation
import CoreGraphics
import simd

// Generator of `pre-c4-rows.json`: the `clusters` rows of the raw-scan snapshot computed by the code BEFORE M9-1d C4 (ad492e1e~1) for
// `snapshot-input.json`. Built by `regen.sh` against that commit's RoomDetectorMath.swift (it has no `c4` anywhere); the row code below is a copy of
// the inline closure in that commit's RoomDetector.snapshot. Not part of the host test run.

func f(_ any: Any?) -> Float { (any as? NSNumber)?.floatValue ?? 0 }
func v3(_ any: Any?) -> SIMD3<Float> { let a = (any as? [NSNumber]) ?? []; return SIMD3(a[0].floatValue, a[1].floatValue, a[2].floatValue) }

@main
struct PreC4Rows {
  static func main() {
    let url = URL(fileURLWithPath: CommandLine.arguments[1])
    let json = try! JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
    let room = json["room"] as! [String: Any]
    let walls = (room["walls"] as! [[String: Any]]).map {
      RoomWallSnapshot(identifier: $0["id"] as! String, x: Double(f($0["x"])), y: Double(f($0["y"])), z: Double(f($0["z"])), yaw: Double(f($0["yaw"])), width: Double(f($0["width"])), height: Double(f($0["height"])), depth: 0.1)
    }
    let openings = (room["openings"] as? [[String: Any]] ?? []).map {
      RoomOpeningSnapshot(identifier: $0["id"] as! String, parent: $0["parent"] as? String, x: Double(f($0["x"])), y: Double(f($0["y"])), z: Double(f($0["z"])), yaw: Double(f($0["yaw"])), width: Double(f($0["width"])), height: Double(f($0["height"])))
    }
    let objects = (room["objects"] as? [[String: Any]] ?? []).map { o -> RoomColorObject in
      let yaw = f(o["yaw"]), c = v3(o["center"])
      return RoomColorObject(id: o["id"] as! String, category: o["category"] as! String,
        transform: simd_float4x4(columns: (SIMD4(cos(yaw), 0, -sin(yaw), 0), SIMD4(0, 1, 0, 0), SIMD4(sin(yaw), 0, cos(yaw), 0), SIMD4(c, 1))), size: v3(o["size"]))
    }
    let classes = (json["classes"] as! [String: [String: Any]])
    var clusters: [DetectorCluster] = []
    for (i, row) in (json["clusters"] as! [[String: Any]]).enumerated() {
      let cls = row["cls"] as! String, spec = classes[cls]!
      let entry = RoomDetectorClass(cls: cls, key: spec["key"] as? String, name: cls, anchors: spec["anchors"] as! [String], roomPlanDuplicate: false, threshold: f(spec["threshold"]), glassProne: spec["glassProne"] as? Bool ?? false)
      let surface = row["surface"] as! String
      var c = DetectorCluster(cls: cls, entry: entry, surface: surface, surfaceId: surface == "wall" ? walls[(row["wall"] as! NSNumber).intValue].identifier : nil)
      let p = v3(row["position"]), size = (row["size"] as! [NSNumber]).map(\.floatValue)
      for k in 0..<(row["n"] as! NSNumber).intValue { c.add(point: p, size: SIMD2(size[0], size[1]), score: k == 0 ? f(row["maxScore"]) : 0.3) }
      c.clusterId = "c\(i)"
      clusters.append(c)
    }
    let plan = detectorMarkPlan(clusters, manual: [], liveWalls: walls, liveOpenings: openings)
    let reasons = plan.reasons
    var marked = plan.clusters
    detectorFlagRoomPlanOverlaps(&marked, reasons: reasons, objects: objects)
    let ranked = detectorRankOrder(marked)
    let rows = ranked.map { index -> [String: Any] in
      let c = marked[index], reason = reasons[index]
      var row: [String: Any] = ["cls": c.cls, "key": c.entry.key ?? "", "n": c.n, "maxScore": c.maxScore,
        "position": [c.position.x, c.position.y, c.position.z], "size": [c.size.x, c.size.y], "surface": c.surface, "wouldMark": reason == "eligible", "reason": reason]
      if let id = c.surfaceId { row["surfaceId"] = id }
      row["clusterId"] = c.clusterId
      if let overlap = c.overlap { row["overlap"] = overlap }
      if let tier = c.tier { row["tier"] = tier }
      if c.merged {
        row["mergedFrom"] = c.mergedFrom
        let lead = clusters[index]
        row["lead"] = ["n": lead.n, "size": [lead.size.x, lead.size.y], "position": [lead.position.x, lead.position.y, lead.position.z]]
      }
      return row
    }
    let block = detectorBoundedJSON(["clusters": rows])!
    let data = try! JSONSerialization.data(withJSONObject: block, options: [.prettyPrinted, .sortedKeys])
    print(String(decoding: data, as: UTF8.self))
  }
}
