import Foundation
import CoreGraphics
import simd

enum RoomDetectorMode: String {
  case off, ane, gpu
  /// The GPU switch is a DEBUG experiment; Release runs the Neural Engine mode (compute units `.all`) only.
  init(option: String?) {
    let mode = option.flatMap(RoomDetectorMode.init(rawValue:)) ?? .off
    #if DEBUG
    self = mode
    #else
    self = mode == .gpu ? .ane : mode
    #endif
  }
}
struct RoomDetectorClass: Decodable {
  let cls: String
  let key: String?
  let name: String
  let anchors: [String]
  let roomPlanDuplicate: Bool
  /// Per-class mark score from `detectorClasses.ts`; missing or invalid values use the default.
  var threshold: Float? = nil
}
let detectorDefaultMarkScore: Float = 0.7
/// 0.5 is the placement score: below it nothing is fused, so a lower threshold would mean nothing.
let detectorMinimumMarkScore: Float = 0.5
extension RoomDetectorClass {
  /// Clamped to [0.5, 1]; missing or nonfinite values use the 0.7 default. Every suggestion still needs "Ekle".
  var markThreshold: Float {
    guard let threshold, threshold.isFinite else { return detectorDefaultMarkScore }
    return min(1, max(detectorMinimumMarkScore, threshold))
  }
}
/// The taxonomy family (`lighting` for `lighting.chandelier`): related keys are one object to manual proximity.
func detectorKeyFamily(_ key: String) -> Substring { key.split(separator: ".", maxSplits: 1).first ?? Substring(key) }
func detectorClassesFromJSON(_ json: String?) -> [RoomDetectorClass]? {
  guard let json, let data = json.data(using: .utf8), data.count <= 65536 else { return nil }
  return try? JSONDecoder().decode([RoomDetectorClass].self, from: data)
}
/// All coordinates here are top-left pixels. UIKit/CI adapters live in RoomDetector.swift.
enum DetectorOrientation: CaseIterable { case portrait, upsideDown, landscapeRight, landscapeLeft }
struct DetectorGeometry {
  let sensor: CGSize
  let transform: CGAffineTransform
  let imageRect: CGRect
  let scale: CGFloat
  let swapsAxes: Bool
  init(width: Int, height: Int, orientation: DetectorOrientation) {
    let w = CGFloat(width), h = CGFloat(height)
    sensor = CGSize(width: w, height: h)
    let rotation: CGAffineTransform
    let upright: CGSize
    switch orientation {
    case .portrait: rotation = CGAffineTransform(a: 0, b: 1, c: -1, d: 0, tx: h, ty: 0); upright = CGSize(width: h, height: w)
    case .upsideDown: rotation = CGAffineTransform(a: 0, b: -1, c: 1, d: 0, tx: 0, ty: w); upright = CGSize(width: h, height: w)
    case .landscapeRight: rotation = .identity; upright = sensor
    case .landscapeLeft: rotation = CGAffineTransform(a: -1, b: 0, c: 0, d: -1, tx: w, ty: h); upright = sensor
    }
    scale = 640 / max(upright.width, upright.height)
    swapsAxes = orientation == .portrait || orientation == .upsideDown
    transform = rotation.concatenating(CGAffineTransform(scaleX: scale, y: scale))
    imageRect = CGRect(origin: .zero, size: CGSize(width: upright.width * scale, height: upright.height * scale))
  }
  var ciTransform: CGAffineTransform {
    CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: 0, ty: sensor.height)
      .concatenating(transform).concatenating(CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: 0, ty: 640))
  }
  /// Image resolution/intrinsics are sensor-axis values; rotate their axes along with the image.
  func uprightSize(_ box: CGRect, distance: Float, resolution: CGSize, fx: Float, fy: Float) -> SIMD2<Float> {
    let sensorFx = fx * Float(sensor.width / resolution.width)
    let sensorFy = fy * Float(sensor.height / resolution.height)
    let uprightFx = swapsAxes ? sensorFy : sensorFx
    let uprightFy = swapsAxes ? sensorFx : sensorFy
    return SIMD2(Float(box.width / scale) * distance / uprightFx, Float(box.height / scale) * distance / uprightFy)
  }
  func sensorBox(_ box: CGRect) -> CGRect { box.applying(transform.inverted()) }
  func sensorAnchor(_ box: CGRect, key: String?, anchor: String?) -> CGPoint {
    let flat = ["lighting.ceiling", "lighting.spotlight", "lighting.track", "textiles.rug"].contains(key ?? "")
    let y = flat ? box.midY : anchor == "CEILING" ? box.minY : anchor == "FLOOR" ? box.maxY : box.midY
    return CGPoint(x: box.midX, y: y).applying(transform.inverted())
  }
}
func detectorFreshness(effectiveRate: Double) -> Double {
  effectiveRate.isFinite && effectiveRate > 0 ? max(1, 1.5 / effectiveRate) : 1
}
func detectorResultFresh(timestamp: Double, now: Double, effectiveRate: Double = 2) -> Bool {
  timestamp.isFinite && now.isFinite && now >= timestamp && now - timestamp <= detectorFreshness(effectiveRate: effectiveRate)
}
/// Numeric rows only. Each new threshold spends half the remaining budget, then doubles
/// frame stride and thins existing batches on that stride so late scans always have room.
struct DetectorRowLog {
  let capacity: Int
  private struct Batch { let frame: Int; let rows: [[String: Any]] }
  private var batches: [Batch] = []
  private(set) var interval = 1
  private(set) var rowsDropped = 0
  private var threshold: Int
  private var count = 0
  init(capacity: Int) { precondition(capacity > 1); self.capacity = capacity; threshold = capacity / 2 }
  var rows: [[String: Any]] { batches.flatMap(\.rows) }
  mutating func append(frame: Int, rows: [[String: Any]]) {
    guard !rows.isEmpty else { return }
    guard frame % interval == 0 else { rowsDropped += rows.count; return }
    let kept = Array(rows.prefix(max(0, capacity - count)))
    rowsDropped += rows.count - kept.count
    if !kept.isEmpty { batches.append(Batch(frame: frame, rows: kept)); count += kept.count }
    if count >= threshold, interval <= Int.max / 2 {
      interval *= 2
      batches.removeAll { batch in
        if batch.frame % interval == 0 { return false }
        count -= batch.rows.count; rowsDropped += batch.rows.count; return true
      }
      threshold = count + max(1, (capacity - count) / 2)
    }
  }
}
/// Retain both early and late diagnostics when the byte budget forces further thinning.
func detectorThinRows(_ rows: [Any], limit: Int) -> [Any] {
  guard rows.count > limit else { return rows }
  guard limit > 1 else { return limit == 1 ? Array(rows.suffix(1)) : [] }
  return (0..<limit).map { rows[$0 * (rows.count - 1) / (limit - 1)] }
}
/// Queue-owned, bounded numeric placement diagnostics. No frame or buffer references.
struct DetectorPlacementDebug {
  private(set) var rays = 0, floorPlaneHits = 0, floorAccepted = 0
  private(set) var ceilingPlaneHits = 0, ceilingAccepted = 0, wallHits = 0, noHit = 0
  private(set) var acceptedBy = ["polygon": 0, "walls": 0, "margin": 0]
  private(set) var liveRooms: [[String: Any]] = []
  private(set) var rejectedRays: [[String: Any]] = []
  private var lastSample: Double?
  mutating func sample(_ room: PlacementRoom, t: Double) {
    guard t.isFinite, liveRooms.count < 40, lastSample.map({ t - $0 >= 10 }) ?? true else { return }
    lastSample = t
    liveRooms.append(["t": t, "floors": room.floors, "floorCorners": room.floorCorners,
      "floorArea": room.floorArea, "edges": room.edges.count, "wallEdges": room.wallEdges.count,
      "floorY": room.floor, "ceilingY": room.ceiling, "walls": room.walls.count,
      "polygonSource": room.polygonSource])
  }
  mutating func record(t: Double, cls: String, intersections: [PlacementPlaneIntersection],
                       wallHits: Int, selected: SurfaceHit?) {
    rays += 1
    self.wallHits += wallHits
    if selected == nil { noHit += 1 }
    for intersection in intersections {
      let floor = intersection.hit.kind == .floor
      if floor { floorPlaneHits += 1 } else { ceilingPlaneHits += 1 }
      if let reason = intersection.acceptedBy {
        if floor { floorAccepted += 1 } else { ceilingAccepted += 1 }
        acceptedBy[reason.rawValue, default: 0] += 1
      } else if rejectedRays.count < 40 {
        let p = intersection.hit.worldPoint
        rejectedRays.append(["t": t, "cls": cls, "surface": intersection.hit.kind.rawValue,
          "point": [p.x, p.y, p.z],
          "edgeDistance": intersection.edgeDistance.isFinite ? intersection.edgeDistance as Any : NSNull()])
      }
    }
  }
  var json: [String: Any] {
    ["rays": rays, "floorPlaneHits": floorPlaneHits, "floorAccepted": floorAccepted,
      "ceilingPlaneHits": ceilingPlaneHits, "ceilingAccepted": ceilingAccepted,
      "wallHits": wallHits, "acceptedBy": acceptedBy, "noHit": noHit,
      "liveRooms": liveRooms, "rejectedRays": rejectedRays]
  }
}
struct DetectorBox {
  let cls: Int
  let score: Float
  let rect: CGRect
}
func detectorIoU(_ a: CGRect, _ b: CGRect) -> CGFloat {
  let i = a.intersection(b)
  let area = i.isNull ? 0 : i.width * i.height
  let union = a.width * a.height + b.width * b.height - area
  return union > 0 ? area / union : 0
}
func detectorNMS(_ candidates: [DetectorBox]) -> [DetectorBox] {
  var kept: [DetectorBox] = []
  for box in candidates.sorted(by: { $0.score > $1.score }) {
    if !kept.contains(where: { $0.cls == box.cls && detectorIoU($0.rect, box.rect) > 0.5 }) { kept.append(box) }
    if kept.count == 20 { break }
  }
  return kept
}
/// Readers are stride/type-aware in the Core ML adapter. Best class per anchor only.
func detectorDecode(anchors: Int, classes: Int, image: CGRect,
                    box: (Int, Int) -> Float, score: (Int, Int) -> Float) -> [DetectorBox] {
  detectorDecodeBest(anchors: anchors, image: image, box: box) { a in
    var best: (Int, Float)?
    for c in 0..<max(0, classes) {
      let s = score(a, c)
      if s.isFinite && (best == nil || s > best!.1) { best = (c, s) }
    }
    return best
  }
}
/// Both tensor paths share box validation, padding-centre filtering, threshold and NMS.
func detectorDecodeBest(anchors: Int, image: CGRect, box: (Int, Int) -> Float,
                        best: (Int) -> (Int, Float)?) -> [DetectorBox] {
  guard anchors > 0 else { return [] }
  var candidates: [DetectorBox] = []
  for a in 0..<anchors {
    guard let (cls, s) = best(a), s >= 0.25 else { continue }
    let values = (0..<4).map { box(a, $0) }
    guard values.allSatisfy({ $0.isFinite }), values[2] > 0, values[3] > 0,
      image.contains(CGPoint(x: CGFloat(values[0]), y: CGFloat(values[1]))) else { continue }
    let rect = CGRect(x: CGFloat(values[0] - values[2] / 2), y: CGFloat(values[1] - values[3] / 2),
      width: CGFloat(values[2]), height: CGFloat(values[3]))
    candidates.append(DetectorBox(cls: cls, score: s, rect: rect))
  }
  return detectorNMS(candidates)
}
func detectorContract(labels: [String], inputSize: String?, letterbox: String?, image: [Int], boxes: [Int], scores: [Int]) -> Bool {
  !labels.isEmpty && Set(labels).count == labels.count && labels.allSatisfy { !$0.isEmpty && $0.utf8.count <= 128 }
    && inputSize == "640x640" && letterbox == "bottom-right, padding 114" && image == [640, 640]
    && boxes.count == 3 && scores.count == 3 && boxes[0] == 1 && scores[0] == 1
    && boxes[1] > 0 && boxes[1] == scores[1] && boxes[2] == 4 && scores[2] == labels.count
}
func detectorPercentile(_ values: [Double], _ fraction: Double) -> Double? {
  let sorted = values.filter { $0.isFinite && $0 >= 0 }.sorted()
  guard !sorted.isEmpty else { return nil }
  return sorted[min(sorted.count - 1, max(0, Int(ceil(Double(sorted.count) * fraction)) - 1))]
}
struct DetectorManualPoint { let key: String; let position: SIMD3<Float> }
struct DetectorCluster {
  let cls: String
  let entry: RoomDetectorClass
  let surface: String
  let surfaceId: String?
  var n = 0
  var maxScore: Float = 0
  var points: [SIMD3<Float>] = []
  var sizes: [SIMD2<Float>] = []
  /// Horizontal unit directions from the camera to each hit (x, z), kept like `points`.
  var views: [SIMD2<Float>] = []
  var position: SIMD3<Float> {
    SIMD3(median(points.map(\.x)), median(points.map(\.y)), median(points.map(\.z)))
  }
  var size: SIMD2<Float> { SIMD2(median(sizes.map(\.x)), median(sizes.map(\.y))) }
  private func median(_ values: [Float]) -> Float {
    let s = values.sorted(); return s.isEmpty ? 0 : (s[(s.count - 1) / 2] + s[s.count / 2]) / 2
  }
  /// The mean viewing direction on the floor plane: a floor item's fused point is its front-bottom edge, so the
  /// normaliser moves the centre half a depth further along it.
  var view: SIMD2<Float>? {
    let sum = views.reduce(SIMD2<Float>.zero, +)
    let length = simd_length(sum)
    return length.isFinite && length > 1e-3 ? sum / length : nil
  }
  mutating func add(point: SIMD3<Float>, size: SIMD2<Float>, score: Float, view: SIMD2<Float>? = nil) {
    n += 1; maxScore = max(maxScore, score); points.append(point); sizes.append(size)
    if let view, view.x.isFinite, view.y.isFinite, simd_length(view) > 1e-3 { views.append(simd_normalize(view)) }
    if points.count > 30 { points.removeFirst(); sizes.removeFirst() }
    if views.count > 30 { views.removeFirst() }
  }
  /// Rules that need no other cluster. The per-class threshold runs here, before any limit slot is taken.
  func reason(manual: [DetectorManualPoint], slots: Int) -> String {
    guard let key = entry.key else { return "unmapped" }
    if entry.roomPlanDuplicate { return "roomPlanDuplicate" }
    if n < 3 { return "observations" }
    if maxScore < entry.markThreshold { return "score" }
    if !entry.anchors.contains(surface.uppercased()) { return "surface" }
    let family = detectorKeyFamily(key)
    if manual.contains(where: { detectorKeyFamily($0.key) == family && simd_distance($0.position, position) < 0.5 }) { return "manualProximity" }
    if slots <= 0 { return "limit" }
    return "eligible"
  }
}
func detectorClusterRadius(_ surface: String) -> Float { surface == "ceiling" ? 0.35 : surface == "wall" ? 0.4 : 0.6 }
/// Reasons in input order. Clusters are visited by score (ties keep input order): the single-cluster rules; then the
/// live surface (a wall cluster whose wall cannot be resolved is `unplaceable`); then the cross-class duplicate pass
/// (the same object often flips class: a lower-scoring eligible cluster on the same resolved surface within the
/// cluster radius of a kept one becomes `duplicate`); then the limit, in which the manual marks hold the first
/// slots. Neither `unplaceable` nor `duplicate` takes a slot.
func detectorMarkReasons(_ clusters: [DetectorCluster], manual: [DetectorManualPoint], liveWalls: [RoomWallSnapshot],
                         limit: Int = 40) -> [String] {
  let order = clusters.indices.sorted { clusters[$0].maxScore > clusters[$1].maxScore || (clusters[$0].maxScore == clusters[$1].maxScore && $0 < $1) }
  var reasons = Array(repeating: "", count: clusters.count)
  // Walls compare by the resolved live wall, not the id of the first observation (RoomPlan re-identifies walls).
  var kept: [(kind: PlacementSurfaceKind, wall: UUID?, position: SIMD3<Float>)] = []
  var slots = max(0, limit - manual.count)
  for index in order {
    let cluster = clusters[index]
    var reason = cluster.reason(manual: manual, slots: 1)
    if reason == "eligible" {
      let position = cluster.position, radius = detectorClusterRadius(cluster.surface)
      if let hit = detectorSurfaceHit(surface: cluster.surface, surfaceId: cluster.surfaceId, position: position, liveWalls: liveWalls) {
        if kept.contains(where: { $0.kind == hit.kind && $0.wall == hit.surfaceId && simd_distance($0.position, position) <= radius }) {
          reason = "duplicate"
        } else {
          kept.append((hit.kind, hit.surfaceId, position))
          if slots <= 0 { reason = "limit" } else { slots -= 1 }
        }
      } else { reason = "unplaceable" }
    }
    reasons[index] = reason
  }
  return reasons
}
/// The cluster's live surface as a hit for the shared mark reseat: floor +Y, ceiling -Y, a wall its own normal.
/// A wall cluster needs its live wall (by id, else the nearest within 0.3 m); without one, or with any
/// nonfinite value, there is no hit.
func detectorSurfaceHit(surface: String, surfaceId: String?, position: SIMD3<Float>, liveWalls: [RoomWallSnapshot]) -> SurfaceHit? {
  guard let kind = PlacementSurfaceKind(rawValue: surface), (0..<3).allSatisfy({ position[$0].isFinite }) else { return nil }
  guard kind == .wall else {
    return SurfaceHit(kind: kind, surfaceId: nil, worldPoint: position, normal: SIMD3(0, kind == .floor ? 1 : -1, 0),
      local: SIMD2(position.x, position.z), distance: 0, method: .detector)
  }
  let usable = liveWalls.filter { $0.isFinite && $0.width > 0 && $0.height > 0 }
  let byId = surfaceId.flatMap { id in usable.first { $0.identifier == id } }
  let nearest = usable.map { ($0, simd_distance(position, placementWallPoint(position, wall: $0))) }
    .filter { $0.1.isFinite && $0.1 <= 0.3 }.min { $0.1 < $1.1 }?.0
  guard let wall = byId ?? nearest else { return nil }
  let normal = SIMD3(Float(sin(wall.yaw)), 0, Float(cos(wall.yaw)))
  let centre = SIMD3(Float(wall.x), Float(wall.y), Float(wall.z))
  let hit = SurfaceHit(kind: .wall, surfaceId: UUID(uuidString: wall.identifier), worldPoint: position, normal: normal,
    local: SIMD2(simd_dot(position - centre, SIMD3(normal.z, 0, -normal.x)), position.y - centre.y), distance: 0, method: .detector)
  return [hit.normal.x, hit.normal.y, hit.normal.z, hit.local.x, hit.local.y].allSatisfy({ $0.isFinite }) ? hit : nil
}
/// An eligible cluster as a detected mark (origin, size, score, n); nil when it has no key or no finite hit.
func detectorRoomMark(_ cluster: DetectorCluster, liveWalls: [RoomWallSnapshot]) -> RoomMark? {
  guard let key = cluster.entry.key,
    let hit = detectorSurfaceHit(surface: cluster.surface, surfaceId: cluster.surfaceId, position: cluster.position, liveWalls: liveWalls) else { return nil }
  let mark = RoomMark(key: key, hit: hit, position: hit.worldPoint, arDeltaCm: nil, origin: .detected,
    size: cluster.size, score: cluster.maxScore, observations: cluster.n, view: cluster.view)
  return mark.isFinite ? mark : nil
}
func detectorFuse(_ clusters: inout [DetectorCluster], cls: String, entry: RoomDetectorClass,
                  point: SIMD3<Float>, size: SIMD2<Float>, score: Float, surface: String, surfaceId: String?,
                  view: SIMD2<Float>? = nil) {
  guard (0..<3).allSatisfy({ point[$0].isFinite }), size.x.isFinite, size.y.isFinite, score.isFinite else { return }
  let radius = detectorClusterRadius(surface)
  let nearest = clusters.indices.filter { clusters[$0].cls == cls && clusters[$0].entry.key == entry.key && clusters[$0].surface == surface }
    .min { simd_distance(clusters[$0].position, point) < simd_distance(clusters[$1].position, point) }
  if let i = nearest, simd_distance(clusters[i].position, point) <= radius {
    clusters[i].add(point: point, size: size, score: score, view: view)
  } else if clusters.count < 3000 {
    var c = DetectorCluster(cls: cls, entry: entry, surface: surface, surfaceId: surfaceId)
    c.add(point: point, size: size, score: score, view: view); clusters.append(c)
  }
}
/// Keep live coordinates for comparison; add processed coordinates using the marking fit.
/// A missing fit is explicit null. Invalid input/output points are never serialized.
func detectorApplyFit(rows: [[String: Any]], fit: RoomRigidFit?) -> [[String: Any]] {
  func apply(_ value: [String: Any]) -> [String: Any] {
    var value = value
    value.removeValue(forKey: "processedPosition")
    guard let coordinates = value["position"] as? [NSNumber], coordinates.count == 3,
      coordinates.allSatisfy({ CFGetTypeID($0) != CFBooleanGetTypeID() }) else { return value }
    let point = SIMD3(coordinates[0].floatValue, coordinates[1].floatValue, coordinates[2].floatValue)
    guard (0..<3).allSatisfy({ point[$0].isFinite }) else {
      value.removeValue(forKey: "position")
      return value
    }
    if let fit {
      let processed = placementFitPoint(point, fit: fit)
      if (0..<3).allSatisfy({ processed[$0].isFinite }) {
        value["processedPosition"] = [processed.x, processed.y, processed.z]
      }
    } else { value["processedPosition"] = NSNull() }
    return value
  }
  return rows.map { row in
    var result = apply(row)
    if let placed = row["placed"] as? [String: Any] { result["placed"] = apply(placed) }
    return result
  }
}
/// Strict numeric/string-only whitelist at the JSON boundary; never accepts arbitrary objects or buffers.
func detectorJSONValue(_ value: Any) -> Any? {
  if let n = value as? NSNumber { return n.doubleValue.isFinite ? n : nil }
  if let s = value as? String { return String(s.prefix(256)) }
  if value is NSNull { return NSNull() }
  if let array = value as? [Any] { return array.compactMap(detectorJSONValue) }
  if let dict = value as? [String: Any] { return dict.compactMapValues(detectorJSONValue) }
  return nil
}
func detectorBoundedJSON(_ value: [String: Any]) -> [String: Any]? {
  guard var result = detectorJSONValue(value) as? [String: Any] else { return nil }
  func thin(_ key: String, limit: Int) {
    guard let rows = result[key] as? [Any], rows.count > limit else { return }
    result[key] = detectorThinRows(rows, limit: limit)
    if key == "frames" || key == "detections" {
      var stats = result["stats"] as? [String: Any] ?? [:]
      let counter = key == "frames" ? "frameRowsDropped" : "detectionRowsDropped"
      stats[counter] = (stats[counter] as? Int ?? 0) + rows.count - limit
      result["stats"] = stats
    }
  }
  for key in ["frames", "detections", "clusters"] { thin(key, limit: key == "frames" ? 1500 : 3000) }
  // Truncate rows before refusing; leave ample room below the 1 MB ceiling.
  while let data = try? JSONSerialization.data(withJSONObject: result), data.count >= 1_000_000 {
    let keys = ["detections", "frames", "clusters"]
    guard let key = keys.max(by: { ((result[$0] as? [Any])?.count ?? 0) < ((result[$1] as? [Any])?.count ?? 0) }),
      let rows = result[key] as? [Any], !rows.isEmpty else { return nil }
    thin(key, limit: rows.count / 2)
  }
  return JSONSerialization.isValidJSONObject(result) ? result : nil
}
