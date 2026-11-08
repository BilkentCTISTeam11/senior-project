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
  /// Reflects the room through glass (mirror, frame, air conditioner, chandelier): inside a live door or window it is a reflection.
  var glassProne: Bool? = nil
}
extension RoomDetectorClass {
  private enum CodingKeys: String, CodingKey { case cls, key, name, anchors, roomPlanDuplicate, threshold, glassProne }
  /// `threshold` and `glassProne` decode leniently: a wrong type means absent and must never switch the detector off.
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    cls = try c.decode(String.self, forKey: .cls)
    key = try c.decodeIfPresent(String.self, forKey: .key)
    name = try c.decode(String.self, forKey: .name)
    anchors = try c.decode([String].self, forKey: .anchors)
    roomPlanDuplicate = try c.decode(Bool.self, forKey: .roomPlanDuplicate)
    threshold = (try? c.decodeIfPresent(Float.self, forKey: .threshold)) ?? nil
    glassProne = (try? c.decodeIfPresent(Bool.self, forKey: .glassProne)) ?? nil
  }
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
/// One key (not one class) takes at most this many suggestions unless `detectorKeyLimits` says otherwise.
let detectorDefaultKeyLimit = 6
let detectorMaxKeyLimit = 40
/// `{ captureKey: cap }`. Each value is clamped to [1, 40]; a missing, nonfinite or wrong-typed value means the default.
func detectorKeyLimitsFromJSON(_ json: String?) -> [String: Int] {
  guard let json, let data = json.data(using: .utf8), data.count <= 65536,
    let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
  var result: [String: Int] = [:]
  // Bounded keys and count keep `settings.keyLimits` in the raw scan small; sorted so the first 128 are deterministic.
  func valid(_ key: String) -> Bool {
    (1...64).contains(key.utf8.count) && key.utf8.allSatisfy { ($0 >= 97 && $0 <= 122) || ($0 >= 48 && $0 <= 57) || $0 == 95 || $0 == 46 || $0 == 45 }
  }
  for (key, value) in object.sorted(by: { $0.key < $1.key }) where valid(key) {
    guard result.count < 128 else { break }
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(), number.doubleValue.isFinite else { continue }
    result[key] = Int(min(Double(detectorMaxKeyLimit), max(1, number.doubleValue.rounded())))
  }
  return result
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
  /// Set on a wall box that absorbed its neighbours (`detectorMergeWallBoxes`): the union rectangle's centre, size and view.
  var merged = false
  var mergedFrom = 1
  var positionOverride: SIMD3<Float>?
  var sizeOverride: SIMD2<Float>?
  var viewOverride: SIMD2<Float>?
  /// Minted at the cluster's first fuse and never changed (a wall merge keeps its lead's id); `det:<clusterId>` is the saved object's sourceId.
  var clusterId = UUID().uuidString.lowercased()
  var position: SIMD3<Float> {
    positionOverride ?? SIMD3(median(points.map(\.x)), median(points.map(\.y)), median(points.map(\.z)))
  }
  var size: SIMD2<Float> { sizeOverride ?? SIMD2(median(sizes.map(\.x)), median(sizes.map(\.y))) }
  private func median(_ values: [Float]) -> Float {
    let s = values.sorted(); return s.isEmpty ? 0 : (s[(s.count - 1) / 2] + s[s.count / 2]) / 2
  }
  /// The mean viewing direction on the floor plane: a floor item's fused point is its front-bottom edge, so the
  /// normaliser moves the centre half a depth further along it.
  var view: SIMD2<Float>? {
    if merged { return viewOverride }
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
/// One ranking for the mark order and the raw-scan rows: the best score, weighted by up to 10 observations.
func detectorRank(_ cluster: DetectorCluster) -> Float { cluster.maxScore * Float(min(cluster.n, 10)) }
/// Indices by rank, best first; ties keep input order.
func detectorRankOrder(_ clusters: [DetectorCluster]) -> [Int] {
  let ranks = clusters.map(detectorRank)
  return clusters.indices.sorted { ranks[$0] > ranks[$1] || (ranks[$0] == ranks[$1] && $0 < $1) }
}
/// Wall-local coordinates with the basis of `detectorSurfaceHit`: x along (n.z, 0, -n.x) from the wall centre, y up.
func detectorWallLocal(_ p: SIMD3<Float>, wall: RoomWallSnapshot) -> SIMD2<Float> {
  let normal = SIMD3(Float(sin(wall.yaw)), 0, Float(cos(wall.yaw)))
  let centre = SIMD3(Float(wall.x), Float(wall.y), Float(wall.z))
  return SIMD2(simd_dot(p - centre, SIMD3(normal.z, 0, -normal.x)), p.y - centre.y)
}
/// Whether a wall-local point lies inside a live door, window or opening of that wall, grown by `margin`.
/// An opening belongs to the wall by its parent id, or without a parent by facing (modulo pi) and 0.3 m of plane distance.
/// Openings with nonfinite or zero dimensions are ignored.
func detectorInOpening(_ local: SIMD2<Float>, wall: RoomWallSnapshot, openings: [RoomOpeningSnapshot], margin: Float = 0.10) -> Bool {
  let normal = SIMD3(Float(sin(wall.yaw)), 0, Float(cos(wall.yaw)))
  let centre = SIMD3(Float(wall.x), Float(wall.y), Float(wall.z))
  for opening in openings where opening.isFinite && wall.isFinite {
    let p = SIMD3(Float(opening.x), Float(opening.y), Float(opening.z))
    if let parent = opening.parent {
      guard parent.uppercased() == wall.identifier.uppercased() else { continue }
    } else {
      guard roomWallYawDifference(opening.yaw, wall.yaw) <= .pi / 12, abs(simd_dot(p - centre, normal)) <= 0.3 else { continue }
    }
    let at = detectorWallLocal(p, wall: wall)
    if abs(at.x - local.x) <= Float(opening.width) / 2 + margin && abs(at.y - local.y) <= Float(opening.height) / 2 + margin { return true }
  }
  return false
}
func detectorLiveWall(_ hit: SurfaceHit, liveWalls: [RoomWallSnapshot]) -> RoomWallSnapshot? {
  hit.kind == .wall ? hit.surfaceId.flatMap { id in liveWalls.first { UUID(uuidString: $0.identifier) == id } } : nil
}
/// Keys whose wall box is one rectangle the detector may see in pieces. Lamps and spots are never merged.
/// Value: the largest union (width, height) a merge may reach, the upper measured range of `markDefaults.ts`. A chain of
/// overlapping boxes (a wall of window glass read as mirrors) that grows past it is not one object, so nothing merges.
let detectorMergeKeys: [String: SIMD2<Float>] = ["decor.mirror": SIMD2(3, 2.5), "decor.wall_art": SIMD2(3, 2), "textiles.curtain": SIMD2(4, 3.2),
  "climate.radiator": SIMD2(2.5, 1), "appliances.range_hood": SIMD2(1.5, 1.2)]
let detectorMergeGap: Float = 0.10
/// Suggestions per scan (manual marks hold the first slots). 40 → 60 after the 2026-11-08 home scan (16 plants, fixes C1).
let detectorMarkLimit = 60
let detectorMirrorKey = "decor.mirror"
let detectorReflectionKey = "decor.wall_art"
/// Merges same-key wall boxes on one resolved live wall whose local rectangles overlap or lie within 10 cm. Eligible
/// clusters always join; a fragment that failed only `observations` or `score` joins when the merged n >= 3 and the merged
/// max score reaches the threshold. When a component has eligible members, only they set the merged extent: a weak
/// fragment joins only if it lies inside that extent (plus the gap), so a chain of noisy fragments cannot stretch one mirror
/// to 2.9 m (fixes C2); weak fragments outside it are left as they are. The merged cluster replaces the best-ranked member;
/// the others are `absorbed`.
func detectorMergeWallBoxes(_ clusters: inout [DetectorCluster], absorbed: inout Set<Int>, manual: [DetectorManualPoint],
                            liveWalls: [RoomWallSnapshot], liveOpenings: [RoomOpeningSnapshot]) {
  struct Candidate { let index: Int; let hit: SurfaceHit; let rect: CGRect; let whole: Bool }
  var groups: [String: [Candidate]] = [:], groupOrder: [String] = []
  for index in clusters.indices {
    let c = clusters[index]
    guard let key = c.entry.key, c.surface == "wall", detectorMergeKeys[key] != nil, !c.entry.roomPlanDuplicate else { continue }
    let base = c.reason(manual: manual, slots: 1)
    let whole = base == "eligible"
    if !whole {
      var probe = c; probe.n = max(3, probe.n); probe.maxScore = 1
      guard base == "observations" || base == "score", probe.reason(manual: manual, slots: 1) == "eligible" else { continue }
    }
    guard let hit = detectorSurfaceHit(surface: c.surface, surfaceId: c.surfaceId, position: c.position, liveWalls: liveWalls),
      let wallId = hit.surfaceId, c.size.x.isFinite, c.size.y.isFinite else { continue }
    if c.entry.glassProne == true, let wall = detectorLiveWall(hit, liveWalls: liveWalls),
      detectorInOpening(hit.local, wall: wall, openings: liveOpenings) { continue }
    let id = "\(key)|\(wallId.uuidString)"
    if groups[id] == nil { groupOrder.append(id) }
    groups[id, default: []].append(Candidate(index: index, hit: hit,
      rect: CGRect(x: CGFloat(hit.local.x - c.size.x / 2), y: CGFloat(hit.local.y - c.size.y / 2), width: CGFloat(c.size.x), height: CGFloat(c.size.y)), whole: whole))
  }
  let rank = detectorRankOrder(clusters)
  let position = Dictionary(uniqueKeysWithValues: rank.enumerated().map { ($1, $0) })
  let tolerance = CGFloat(detectorMergeGap) + 1e-4
  /// Groups of boxes that overlap or lie within the gap, transitively; each group in input order.
  func connected(_ items: [Candidate]) -> [[Candidate]] {
    var parent = Array(items.indices)
    func root(_ i: Int) -> Int { var i = i; while parent[i] != i { parent[i] = parent[parent[i]]; i = parent[i] }; return i }
    for i in items.indices { for j in items.indices where j > i {
      let a = items[i].rect, b = items[j].rect
      let gapX = abs(a.midX - b.midX) - (a.width + b.width) / 2, gapY = abs(a.midY - b.midY) - (a.height + b.height) / 2
      if gapX <= tolerance && gapY <= tolerance { parent[root(j)] = root(i) }
    } }
    var components: [Int: [Candidate]] = [:]
    for i in items.indices { components[root(i), default: []].append(items[i]) }
    return components.values.sorted(by: { $0[0].index < $1[0].index })
  }
  for id in groupOrder {
    let items = groups[id] ?? []
    guard items.count > 1 else { continue }
    var members: [[Candidate]] = []
    for component in connected(items) where component.count > 1 {
      let wholes = component.filter(\.whole)
      guard !wholes.isEmpty else { members.append(component); continue }
      // Weak fragments outside the wholes' extent drop out; connectivity is rebuilt without them, so two wholes joined
      // only through a dropped fragment stay apart.
      let extent = wholes.dropFirst().reduce(wholes[0].rect) { $0.union($1.rect) }.insetBy(dx: -tolerance, dy: -tolerance)
      members += connected(component.filter { $0.whole || extent.contains($0.rect) }).filter { $0.count > 1 && $0.contains(where: \.whole) }
    }
    for member in members {
      let ordered = member.sorted { position[$0.index]! < position[$1.index]! }
      let lead = ordered.first(where: \.whole) ?? ordered[0]
      let n = ordered.reduce(0) { $0 + clusters[$1.index].n }
      let score = ordered.map { clusters[$0.index].maxScore }.max() ?? 0
      guard n >= 3, score >= clusters[lead.index].entry.markThreshold else { continue }
      let minX = ordered.map(\.rect.minX).min()!, maxX = ordered.map(\.rect.maxX).max()!
      let minY = ordered.map(\.rect.minY).min()!, maxY = ordered.map(\.rect.maxY).max()!
      guard let limit = clusters[lead.index].entry.key.flatMap({ detectorMergeKeys[$0] }),
        Float(maxX - minX) <= limit.x + 1e-4, Float(maxY - minY) <= limit.y + 1e-4 else { continue }
      let centre = SIMD2(Float((minX + maxX) / 2), Float((minY + maxY) / 2))
      let axis = SIMD3(lead.hit.normal.z, 0, -lead.hit.normal.x)
      var viewSum = SIMD2<Float>.zero
      for item in ordered { if let v = clusters[item.index].view { viewSum += v * Float(clusters[item.index].n) } }
      var m = clusters[lead.index]
      m.n = n; m.maxScore = score; m.merged = true; m.mergedFrom = ordered.count
      m.positionOverride = m.position + axis * (centre.x - lead.hit.local.x) + SIMD3(0, centre.y - lead.hit.local.y, 0)
      m.sizeOverride = SIMD2(Float(maxX - minX), Float(maxY - minY))
      m.viewOverride = simd_length(viewSum) > 1e-3 ? simd_normalize(viewSum) : nil
      clusters[lead.index] = m
      for item in ordered where item.index != lead.index { absorbed.insert(item.index) }
    }
  }
}
/// `clusters` is the input with merged wall boxes in place of their best member; absorbed members keep their own data.
struct DetectorMarkPlan { let reasons: [String]; let clusters: [DetectorCluster] }
/// Reasons in input order. First the wall boxes of box-like keys merge (`merged` for the absorbed ones). Clusters are then
/// visited by `detectorRank` (ties keep input order): the single-cluster rules; then the live surface (a wall cluster whose
/// wall cannot be resolved is `unplaceable`); for glass-prone wall classes, a point inside a live door or window is an
/// `opening` (never kept, so it suppresses nothing); then the cross-class duplicate pass (a lower-ranked eligible cluster
/// on the same resolved surface within the cluster radius of a kept one becomes `duplicate` when both share a taxonomy
/// family, or, on a wall, their local boxes overlap with IoU >= 0.5); then the global limit, in which the manual marks hold
/// the first slots, and the per-key cap (`keyLimit`, default 6; manual marks do not count). `limit` wins over `keyLimit`.
/// Mirror clusters are visited before every other key (rank order within each group, fixes C3). A `decor.wall_art` wall
/// cluster whose wall-local centre lies inside the box of a mirror that took a slot, on the same live wall, is a
/// `reflection`; it is checked after `opening` and before `duplicate`, and is never kept.
/// None of `unplaceable`, `opening`, `duplicate`, `keyLimit`, `merged` or `reflection` takes a global slot.
func detectorMarkPlan(_ input: [DetectorCluster], manual: [DetectorManualPoint], liveWalls: [RoomWallSnapshot],
                      liveOpenings: [RoomOpeningSnapshot] = [], keyLimits: [String: Int] = [:], limit: Int = detectorMarkLimit) -> DetectorMarkPlan {
  var clusters = input, absorbed = Set<Int>()
  detectorMergeWallBoxes(&clusters, absorbed: &absorbed, manual: manual, liveWalls: liveWalls, liveOpenings: liveOpenings)
  var reasons = Array(repeating: "", count: clusters.count)
  for index in absorbed { reasons[index] = "merged" }
  // Walls compare by the resolved live wall, not the id of the first observation (RoomPlan re-identifies walls).
  var kept: [(kind: PlacementSurfaceKind, wall: UUID?, position: SIMD3<Float>, family: Substring, box: CGRect?)] = []
  var slots = max(0, limit - manual.count)
  var perKey: [String: Int] = [:]
  // Mirrors that took a slot; they are visited first so a reflection can never outrank its mirror (fixes C3).
  var mirrorBoxes: [(wall: UUID, box: CGRect)] = []
  let ranked = detectorRankOrder(clusters)
  let order = ranked.filter { clusters[$0].entry.key == detectorMirrorKey } + ranked.filter { clusters[$0].entry.key != detectorMirrorKey }
  for index in order where !absorbed.contains(index) {
    let cluster = clusters[index]
    var reason = cluster.reason(manual: manual, slots: 1)
    if reason == "eligible" {
      let position = cluster.position, radius = detectorClusterRadius(cluster.surface)
      if let hit = detectorSurfaceHit(surface: cluster.surface, surfaceId: cluster.surfaceId, position: position, liveWalls: liveWalls) {
        let key = cluster.entry.key ?? "", family = detectorKeyFamily(key)
        let size = cluster.size
        let box: CGRect? = hit.kind == .wall && size.x.isFinite && size.y.isFinite
          ? CGRect(x: CGFloat(hit.local.x - size.x / 2), y: CGFloat(hit.local.y - size.y / 2), width: CGFloat(size.x), height: CGFloat(size.y)) : nil
        if cluster.entry.glassProne == true, let wall = detectorLiveWall(hit, liveWalls: liveWalls),
          detectorInOpening(hit.local, wall: wall, openings: liveOpenings) {
          reason = "opening"
        } else if key == detectorReflectionKey, let wall = hit.surfaceId,
          mirrorBoxes.contains(where: { $0.wall == wall && $0.box.contains(CGPoint(x: CGFloat(hit.local.x), y: CGFloat(hit.local.y))) }) {
          reason = "reflection"
        } else if kept.contains(where: { other in
          other.kind == hit.kind && other.wall == hit.surfaceId && simd_distance(other.position, position) <= radius
            && (other.family == family || ((other.box.flatMap { a in box.map { detectorIoU(a, $0) } } ?? 0) >= 0.5))
        }) {
          reason = "duplicate"
        } else {
          kept.append((hit.kind, hit.surfaceId, position, family, box))
          if slots <= 0 { reason = "limit" }
          else if perKey[key, default: 0] >= (keyLimits[key] ?? detectorDefaultKeyLimit) { reason = "keyLimit" }
          else {
            slots -= 1; perKey[key, default: 0] += 1
            if key == detectorMirrorKey, let wall = hit.surfaceId, let box { mirrorBoxes.append((wall, box)) }
          }
        }
      } else { reason = "unplaceable" }
    }
    reasons[index] = reason
  }
  return DetectorMarkPlan(reasons: reasons, clusters: clusters)
}
func detectorMarkReasons(_ clusters: [DetectorCluster], manual: [DetectorManualPoint], liveWalls: [RoomWallSnapshot],
                         liveOpenings: [RoomOpeningSnapshot] = [], keyLimits: [String: Int] = [:], limit: Int = detectorMarkLimit) -> [String] {
  detectorMarkPlan(clusters, manual: manual, liveWalls: liveWalls, liveOpenings: liveOpenings, keyLimits: keyLimits, limit: limit).reasons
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
    size: cluster.size, score: cluster.maxScore, observations: cluster.n, view: cluster.view, clusterId: cluster.clusterId)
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
    if let lead = row["lead"] as? [String: Any] { result["lead"] = apply(lead) }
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
