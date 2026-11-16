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
  /// RoomPlan object categories whose box this class may label (M9-1d A2 compatibility matrix), e.g. wardrobe -> `storage`.
  /// Only meaningful for `roomPlanDuplicate` classes; missing means the class casts no label vote.
  var roomPlanCategories: [String]? = nil
  /// M9-7b P1: the per-class switch-on of the depth-measured 3D proxy box (decoded, off by default). P1 only carries and logs it (`settings.proxy.classesOn`);
  /// the box a class gets is not changed by it until P2.
  var proxyBox: Bool? = nil
}
extension RoomDetectorClass {
  private enum CodingKeys: String, CodingKey { case cls, key, name, anchors, roomPlanDuplicate, threshold, glassProne, roomPlanCategories, proxyBox }
  /// `threshold`, `glassProne`, `roomPlanCategories` and `proxyBox` decode leniently: a wrong type means absent and must never switch the detector off.
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    cls = try c.decode(String.self, forKey: .cls)
    key = try c.decodeIfPresent(String.self, forKey: .key)
    name = try c.decode(String.self, forKey: .name)
    anchors = try c.decode([String].self, forKey: .anchors)
    roomPlanDuplicate = try c.decode(Bool.self, forKey: .roomPlanDuplicate)
    threshold = (try? c.decodeIfPresent(Float.self, forKey: .threshold)) ?? nil
    glassProne = (try? c.decodeIfPresent(Bool.self, forKey: .glassProne)) ?? nil
    roomPlanCategories = (try? c.decodeIfPresent([String].self, forKey: .roomPlanCategories)) ?? nil
    proxyBox = (try? c.decodeIfPresent(Bool.self, forKey: .proxyBox)) ?? nil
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
/// Rev 2.6: the best OTHER class at the same anchor (second argmax over the class scores); kept only when it qualifies (`DetectorC4.altMinRatio` of the top, floor `altFloor`).
struct DetectorAlt: Equatable { let cls: Int; let score: Float }
struct DetectorBox {
  let cls: Int
  let score: Float
  let rect: CGRect
  var alt: DetectorAlt? = nil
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
  detectorDecodeBest(anchors: anchors, image: image, box: box, best: { a in
    var best: (Int, Float)?
    for c in 0..<max(0, classes) {
      let s = score(a, c)
      if s.isFinite && (best == nil || s > best!.1) { best = (c, s) }
    }
    return best
  }, second: { a, top in detectorSecondBest(classes: classes, excluding: top) { score(a, $0) } })
}
/// Rev 2.6: the best finite score among the classes other than `top` (ties keep the lower index); nil without one.
func detectorSecondBest(classes: Int, excluding top: Int, score: (Int) -> Float) -> (Int, Float)? {
  var best: (Int, Float)?
  for c in 0..<max(0, classes) where c != top {
    let s = score(c)
    if s.isFinite && (best == nil || s > best!.1) { best = (c, s) }
  }
  return best
}
/// Both tensor paths share box validation, padding-centre filtering, threshold and NMS.
func detectorDecodeBest(anchors: Int, image: CGRect, box: (Int, Int) -> Float,
                        best: (Int) -> (Int, Float)?, second: (Int, Int) -> (Int, Float)? = { _, _ in nil }) -> [DetectorBox] {
  guard anchors > 0 else { return [] }
  var candidates: [DetectorBox] = []
  for a in 0..<anchors {
    guard let (cls, s) = best(a), s >= 0.25 else { continue }
    let values = (0..<4).map { box(a, $0) }
    guard values.allSatisfy({ $0.isFinite }), values[2] > 0, values[3] > 0,
      image.contains(CGPoint(x: CGFloat(values[0]), y: CGFloat(values[1]))) else { continue }
    let rect = CGRect(x: CGFloat(values[0] - values[2] / 2), y: CGFloat(values[1] - values[3] / 2),
      width: CGFloat(values[2]), height: CGFloat(values[3]))
    var alt: DetectorAlt?
    if let (altCls, altScore) = second(a, cls), altScore >= max(DetectorC4.altFloor, DetectorC4.altMinRatio * s) { alt = DetectorAlt(cls: altCls, score: altScore) }
    candidates.append(DetectorBox(cls: cls, score: s, rect: rect, alt: alt))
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
struct DetectorAltObservation { let cls: String; let key: String; let score: Float }
struct DetectorAltStat { let key: String; var n: Int; var sum: Float }
struct DetectorAlternative { let cls: String; let key: String; let meanScore: Float; let n: Int }
struct DetectorManualPoint { let key: String; let position: SIMD3<Float> }
struct DetectorCluster {
  let cls: String
  let entry: RoomDetectorClass
  let surface: String
  let surfaceId: String?
  var n = 0
  var maxScore: Float = 0
  /// M9-6 S0: the medians are cached and recomputed by the `didSet` observers, so a direct assignment (a test, a merge) is seen too.
  /// A property observer does not run inside an initialiser, so the explicit `init` below computes both caches itself.
  var points: [SIMD3<Float>] = [] { didSet { medianPosition = Self.medianPoint(points) } }
  var sizes: [SIMD2<Float>] = [] { didSet { medianSize = Self.medianSize(sizes) } }
  /// The cached `position` / `size` medians; read-only outside the struct.
  private(set) var medianPosition = SIMD3<Float>.zero
  private(set) var medianSize = SIMD2<Float>.zero
  /// Horizontal unit directions from the camera to each hit (x, z), kept like `points`.
  var views: [SIMD2<Float>] = []
  /// Set on a wall box that absorbed its neighbours (`detectorMergeWallBoxes`): the union rectangle's centre, size and view.
  var merged = false
  var mergedFrom = 1
  var positionOverride: SIMD3<Float>?
  var sizeOverride: SIMD2<Float>?
  var viewOverride: SIMD2<Float>?
  /// A1c, set at snapshot only: `roomPlan` (point inside a live RoomPlan box) or `roomPlanEdge` (within 0.15 m of one), with tier `low`.
  var overlap: String?
  var tier: String?
  /// M9-1d C4 rev 2.5 (set at snapshot only, C4 enabled only): the "Hangisi?" conflict group of this cluster; both members stay candidate marks.
  var conflict: RoomMarkConflict?
  /// Rev 2.6: the second-choice classes seen at this cluster's observations (`obsN` = fuses of this cluster's own track, `scoreSum` their top scores; a wall merge keeps its lead's).
  var obsN = 0
  var scoreSum: Float = 0
  var altStats: [String: DetectorAltStat] = [:]
  /// M9-1d C4: depth counters of this cluster's observations (summed on every merge); read by `detectorC4Verdict`, logged beside the old reasons.
  var c4 = DetectorC4Evidence()
  /// Minted at the cluster's first fuse and never changed (a wall merge keeps its lead's id); `det:<clusterId>` is the saved object's sourceId.
  var clusterId = UUID().uuidString.lowercased()
  /// The memberwise initialiser the struct had before the cache (same labels, order and defaults), plus the cache: `points` and `sizes` passed here are
  /// median-ed once, which the `didSet` observers cannot do inside an initialiser.
  init(cls: String, entry: RoomDetectorClass, surface: String, surfaceId: String?, n: Int = 0, maxScore: Float = 0, points: [SIMD3<Float>] = [], sizes: [SIMD2<Float>] = [],
       views: [SIMD2<Float>] = [], merged: Bool = false, mergedFrom: Int = 1, positionOverride: SIMD3<Float>? = nil, sizeOverride: SIMD2<Float>? = nil,
       viewOverride: SIMD2<Float>? = nil, overlap: String? = nil, tier: String? = nil, conflict: RoomMarkConflict? = nil, obsN: Int = 0, scoreSum: Float = 0,
       altStats: [String: DetectorAltStat] = [:], c4: DetectorC4Evidence = DetectorC4Evidence(), clusterId: String = UUID().uuidString.lowercased()) {
    self.cls = cls; self.entry = entry; self.surface = surface; self.surfaceId = surfaceId
    self.n = n; self.maxScore = maxScore; self.points = points; self.sizes = sizes; self.views = views
    self.merged = merged; self.mergedFrom = mergedFrom; self.positionOverride = positionOverride; self.sizeOverride = sizeOverride; self.viewOverride = viewOverride
    self.overlap = overlap; self.tier = tier; self.conflict = conflict; self.obsN = obsN; self.scoreSum = scoreSum; self.altStats = altStats; self.c4 = c4; self.clusterId = clusterId
    medianPosition = Self.medianPoint(points); medianSize = Self.medianSize(sizes)
  }
  var position: SIMD3<Float> { positionOverride ?? medianPosition }
  var size: SIMD2<Float> { sizeOverride ?? medianSize }
  /// The per-axis median of the observations, exactly the arithmetic the computed `position` / `size` used before the cache (empty is 0).
  static func medianPoint(_ points: [SIMD3<Float>]) -> SIMD3<Float> {
    SIMD3(median(points.map(\.x)), median(points.map(\.y)), median(points.map(\.z)))
  }
  static func medianSize(_ sizes: [SIMD2<Float>]) -> SIMD2<Float> { SIMD2(median(sizes.map(\.x)), median(sizes.map(\.y))) }
  private static func median(_ values: [Float]) -> Float {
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
  /// Rev 2.6: second-choice classes seen in at least `altShare` of the observations, most frequent first: `meanScore` is the mean of their own scores.
  var alternatives: [DetectorAlternative] {
    guard obsN > 0 else { return [] }
    return altStats.filter { Float($0.value.n) >= DetectorC4.altShare * Float(obsN) }
      .map { DetectorAlternative(cls: $0.key, key: $0.value.key, meanScore: $0.value.sum / Float($0.value.n), n: $0.value.n) }
      .sorted { $0.n != $1.n ? $0.n > $1.n : $0.cls < $1.cls }
  }
  var meanScore: Float? { obsN > 0 ? scoreSum / Float(obsN) : nil }
  mutating func add(point: SIMD3<Float>, size: SIMD2<Float>, score: Float, view: SIMD2<Float>? = nil, alt: DetectorAltObservation? = nil) {
    obsN += 1; scoreSum += score
    if let alt, alt.score.isFinite, !alt.key.isEmpty {
      if var stat = altStats[alt.cls] { stat.n += 1; stat.sum += alt.score; altStats[alt.cls] = stat }
      else if altStats.count < DetectorC4.altMaxClasses { altStats[alt.cls] = DetectorAltStat(key: alt.key, n: 1, sum: alt.score) }
    }
    n += 1; maxScore = max(maxScore, score); points.append(point); sizes.append(size)
    if let view, view.x.isFinite, view.y.isFinite, simd_length(view) > 1e-3 { views.append(simd_normalize(view)) }
    if points.count > 30 { points.removeFirst(); sizes.removeFirst() }
    if views.count > 30 { views.removeFirst() }
  }
  /// Rules that need no other cluster. The per-class threshold runs here, before any limit slot is taken.
  func reason(manual: [DetectorManualPoint], slots: Int) -> String {
    guard let key = entry.key else { return "unmapped" }
    if detectorLabelOnlyKeys.contains(key) { return "labelOnly" }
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
/// Keys a class may label but that never become a suggestion (M9-1e): skirting is an editor property, an opening comes from RoomPlan.
/// Mirrors `DETECTOR_LABEL_ONLY_KEYS` in detectorClasses.ts and `LABEL_ONLY_KEYS` in tools/m9-replay/replay.py.
let detectorLabelOnlyKeys: Set<String> = ["structure.skirting", "openings.glass_door"]
/// The depth shadow observes only keys that can become a mark: SURFACE-first and label-only keys are skipped, so it never logs them as eligible.
func detectorDepthCandidateAllowed(key: String, anchors: [String]) -> Bool { anchors.first != "SURFACE" && !detectorLabelOnlyKeys.contains(key) }
let detectorReflectionKey = "decor.wall_art"
/// Merges same-key wall boxes on one resolved live wall whose local rectangles overlap or lie within 10 cm. Eligible
/// clusters always join; a fragment that failed only `observations` or `score` joins when the merged n >= 3 and the merged
/// max score reaches the threshold. When a component has eligible members, only they set the merged extent: a weak
/// fragment joins only if it lies inside that extent (plus the gap), so a chain of noisy fragments cannot stretch one mirror
/// to 2.9 m (fixes C2); weak fragments outside it are left as they are. The merged cluster replaces the best-ranked member;
/// the others are `absorbed`.
func detectorMergeWallBoxes(_ clusters: inout [DetectorCluster], absorbed: inout Set<Int>, manual: [DetectorManualPoint],
                            liveWalls: [RoomWallSnapshot], liveOpenings: [RoomOpeningSnapshot]) {
  var leadOf: [Int: Int] = [:]
  detectorMergeWallBoxes(&clusters, absorbed: &absorbed, manual: manual, liveWalls: liveWalls, liveOpenings: liveOpenings, leadOf: &leadOf)
}
/// `leadOf` maps each absorbed index to its lead's (M9-6: the live display hands a box over only along a real merge).
func detectorMergeWallBoxes(_ clusters: inout [DetectorCluster], absorbed: inout Set<Int>, manual: [DetectorManualPoint],
                            liveWalls: [RoomWallSnapshot], liveOpenings: [RoomOpeningSnapshot], leadOf: inout [Int: Int]) {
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
      // M9-1d A1b: a weak fragment whose centre lies inside one whole's own rectangle joins too, even where it sticks out of
      // the extent (the small curtain against the large one). A bridge between two wholes (centre in neither) still drops out.
      members += connected(component.filter { c in c.whole || extent.contains(c.rect)
        || wholes.contains { $0.rect.contains(CGPoint(x: c.rect.midX, y: c.rect.midY)) } }).filter { $0.count > 1 && $0.contains(where: \.whole) }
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
      for item in ordered where item.index != lead.index { m.c4.merge(clusters[item.index].c4) }
      m.positionOverride = m.position + axis * (centre.x - lead.hit.local.x) + SIMD3(0, centre.y - lead.hit.local.y, 0)
      m.sizeOverride = SIMD2(Float(maxX - minX), Float(maxY - minY))
      m.viewOverride = simd_length(viewSum) > 1e-3 ? simd_normalize(viewSum) : nil
      clusters[lead.index] = m
      for item in ordered where item.index != lead.index { absorbed.insert(item.index); leadOf[item.index] = lead.index }
    }
  }
}
let detectorFlatKeys: Set<String> = ["textiles.rug", "lighting.ceiling", "lighting.spotlight", "lighting.track"]
/// M9-1d A1b size gate: the smallest (width, height) a measured cluster may have, (width, depth) for flat keys. Below it the cluster is `tiny`.
let detectorDefaultMinSize = SIMD2<Float>(0.10, 0.10)
let detectorMinSizes: [String: SIMD2<Float>] = ["textiles.curtain": SIMD2(0.3, 0.5), "decor.plant": SIMD2(0.15, 0.2),
  "lighting.ceiling": SIMD2(0.05, 0.05), "lighting.spotlight": SIMD2(0.05, 0.05), "lighting.track": SIMD2(0.05, 0.05)]
func detectorIsTiny(_ cluster: DetectorCluster) -> Bool {
  guard let key = cluster.entry.key else { return false }
  let minimum = detectorMinSizes[key] ?? detectorDefaultMinSize, size = cluster.size
  return size.x < minimum.x || size.y < minimum.y
}
/// Largest footprint extent (m) a ground merge may reach, per key; the upper widths of `detectorBoxSpecs` / `markDefaults.ts`.
let detectorGroundCaps: [String: Float] = ["decor.plant": 1.5, "lighting.chandelier": 1.5, "textiles.rug": 4, "decor.mirror": 1,
  "climate.air_conditioner": 0.8, "climate.radiator": 2.5]
let detectorGroundCapDefault: Float = 2
let detectorGroundGap: Float = 0.15
/// Horizontal footprint (x extent, z extent): size x size for an upright key, width x depth for a flat one.
func detectorFootprint(_ cluster: DetectorCluster) -> SIMD2<Float> {
  let size = cluster.size
  return detectorFlatKeys.contains(cluster.entry.key ?? "") ? SIMD2(size.x, size.y) : SIMD2(size.x, size.x)
}
/// Same-key ground clusters are one object when the centre distance is within max(class radius, half the larger footprint
/// diagonal), their footprints overlap or lie within 0.15 m, or one's centre lies inside the other's footprint; levels apart
/// (> 0.5 m in y) never relate.
func detectorGroundRelated(_ a: DetectorCluster, _ b: DetectorCluster) -> Bool {
  let pa = a.position, pb = b.position
  guard abs(pa.y - pb.y) <= 0.5 else { return false }
  let fa = detectorFootprint(a), fb = detectorFootprint(b)
  let dx = abs(pa.x - pb.x), dz = abs(pa.z - pb.z)
  let diagonal = max(simd_length(fa), simd_length(fb))
  if hypot(dx, dz) <= max(detectorClusterRadius(a.surface), diagonal / 2) { return true }
  let tolerance = detectorGroundGap + 1e-4
  if dx - (fa.x + fb.x) / 2 <= tolerance && dz - (fa.y + fb.y) / 2 <= tolerance { return true }
  return (dx <= fb.x / 2 && dz <= fb.y / 2) || (dx <= fa.x / 2 && dz <= fa.y / 2)
}
/// Transitive components of `count` items under `related`, each in input order, ordered by their first item.
func detectorComponents(count: Int, related: (Int, Int) -> Bool) -> [[Int]] {
  var parent = Array(0..<count)
  func root(_ i: Int) -> Int { var i = i; while parent[i] != i { parent[i] = parent[parent[i]]; i = parent[i] }; return i }
  for i in 0..<count { for j in (i + 1)..<max(i + 1, count) where related(i, j) { parent[root(j)] = root(i) } }
  var components: [Int: [Int]] = [:]
  for i in 0..<count { components[root(i), default: []].append(i) }
  return components.values.sorted { $0[0] < $1[0] }
}
/// M9-1d A1b: re-merges split floor and ceiling clusters of one key (the n=20 / n=5 plant, five chandelier marks for two
/// fixtures). Same candidate rules as the wall pass: eligible clusters always join, a fragment that failed only `observations`
/// or `score` joins when the merged n >= 3 and the merged max score reaches the threshold. The lead (best-ranked eligible
/// member) keeps its `clusterId` and height; the box is centred on the union extent; n sums, the size is the union of the footprints (height: the tallest member)
/// and must stay within `detectorGroundCaps`, otherwise the component splits greedily around its best members. Absorbed
/// members are `merged`. Never touches RoomPlan classes.
func detectorMergeGroundClusters(_ clusters: inout [DetectorCluster], absorbed: inout Set<Int>, manual: [DetectorManualPoint]) {
  var leadOf: [Int: Int] = [:]
  detectorMergeGroundClusters(&clusters, absorbed: &absorbed, manual: manual, gate: nil, leadOf: &leadOf)
}
/// `gate` (M9-1d C4 L2, only when C4 is enabled) can forbid relating two clusters; `leadOf` maps each absorbed index to its lead's.
func detectorMergeGroundClusters(_ clusters: inout [DetectorCluster], absorbed: inout Set<Int>, manual: [DetectorManualPoint],
                                 gate: ((DetectorCluster, DetectorCluster) -> Bool)?, leadOf: inout [Int: Int]) {
  struct Candidate { let index: Int; let whole: Bool }
  var groups: [String: [Candidate]] = [:], order: [String] = []
  for index in clusters.indices where !absorbed.contains(index) {
    let c = clusters[index]
    guard let key = c.entry.key, c.surface == "floor" || c.surface == "ceiling", !c.entry.roomPlanDuplicate,
      (0..<3).allSatisfy({ c.position[$0].isFinite }), c.size.x.isFinite, c.size.y.isFinite else { continue }
    let base = c.reason(manual: manual, slots: 1)
    let whole = base == "eligible"
    if !whole {
      var probe = c; probe.n = max(3, probe.n); probe.maxScore = 1
      guard base == "observations" || base == "score", probe.reason(manual: manual, slots: 1) == "eligible" else { continue }
    }
    let id = "\(key)|\(c.surface)"
    if groups[id] == nil { order.append(id) }
    groups[id, default: []].append(Candidate(index: index, whole: whole))
  }
  let rank = detectorRankOrder(clusters)
  let position = Dictionary(uniqueKeysWithValues: rank.enumerated().map { ($1, $0) })
  func extent(_ indices: [Int]) -> (min: SIMD2<Float>, max: SIMD2<Float>) {
    var lo = SIMD2<Float>(repeating: .infinity), hi = SIMD2<Float>(repeating: -.infinity)
    for i in indices {
      let p = clusters[i].position, f = detectorFootprint(clusters[i])
      lo = simd_min(lo, SIMD2(p.x - f.x / 2, p.z - f.y / 2)); hi = simd_max(hi, SIMD2(p.x + f.x / 2, p.z + f.y / 2))
    }
    return (lo, hi)
  }
  for id in order {
    let items = groups[id] ?? []
    guard items.count > 1 else { continue }
    let cap = items.first.flatMap { clusters[$0.index].entry.key.flatMap { detectorGroundCaps[$0] } } ?? detectorGroundCapDefault
    func fits(_ indices: [Int]) -> Bool { let e = extent(indices); let d = e.max - e.min; return max(d.x, d.y) <= cap + 1e-4 }
    var parts: [[Int]] = []
    func related(_ a: Int, _ b: Int) -> Bool {
      detectorGroundRelated(clusters[a], clusters[b]) && (gate.map { clusters[a].surface != "ceiling" || $0(clusters[a], clusters[b]) } ?? true)
    }
    for component in detectorComponents(count: items.count, related: { related(items[$0].index, items[$1].index) }) where component.count > 1 {
      let indices = component.map { items[$0].index }.sorted { position[$0]! < position[$1]! }
      if fits(indices) { parts.append(indices); continue }
      // Over the cap: best-ranked members each gather the unassigned ones directly related to them while the union fits.
      var taken = Set<Int>()
      for lead in indices where !taken.contains(lead) {
        var part = [lead]; taken.insert(lead)
        for other in indices where !taken.contains(other) && related(lead, other) && fits(part + [other]) {
          part.append(other); taken.insert(other)
        }
        if part.count > 1 { parts.append(part) }
      }
    }
    let wholes = Set(items.filter(\.whole).map(\.index))
    for part in parts {
      let n = part.reduce(0) { $0 + clusters[$1].n }, score = part.map { clusters[$0].maxScore }.max() ?? 0
      let lead = part.first(where: { wholes.contains($0) }) ?? part[0]
      guard n >= 3, score >= clusters[lead].entry.markThreshold else { continue }
      let e = extent(part), d = e.max - e.min
      var viewSum = SIMD2<Float>.zero
      for i in part { if let v = clusters[i].view { viewSum += v * Float(clusters[i].n) } }
      var m = clusters[lead]
      // Centred on the union extent, as the wall pass does; the height stays the lead's.
      let centre = (e.min + e.max) / 2
      m.positionOverride = SIMD3(centre.x, m.position.y, centre.y)
      m.n = n; m.maxScore = score; m.merged = true; m.mergedFrom = part.count
      for i in part where i != lead { m.c4.merge(clusters[i].c4) }
      let flat = detectorFlatKeys.contains(m.entry.key ?? "")
      m.sizeOverride = flat ? SIMD2(d.x, d.y) : SIMD2(max(d.x, d.y), part.map { clusters[$0].size.y }.max() ?? m.size.y)
      m.viewOverride = simd_length(viewSum) > 1e-3 ? simd_normalize(viewSum) : nil
      clusters[lead] = m
      for i in part where i != lead { absorbed.insert(i); leadOf[i] = lead }
    }
  }
}
/// M9-1d A1c: how a point relates to live RoomPlan boxes. `inside`: within the box grown by 0.05 m; `edge`: outside that but within 0.15 m.
enum DetectorOverlap: String { case inside = "roomPlan", edge = "roomPlanEdge" }
func detectorRoomPlanOverlap(_ point: SIMD3<Float>, objects: [RoomColorObject]) -> (overlap: DetectorOverlap, objectId: String)? {
  guard (0..<3).allSatisfy({ point[$0].isFinite }) else { return nil }
  var best: (DetectorOverlap, String, Float)?
  for object in objects where (0..<3).allSatisfy({ object.size[$0].isFinite && object.size[$0] > 0 }) {
    let l = object.inverse * SIMD4(point, 1)
    let outside = SIMD3(max(0, abs(l.x) - object.size.x / 2), max(0, abs(l.y) - object.size.y / 2), max(0, abs(l.z) - object.size.z / 2))
    let grown = SIMD3(max(0, outside.x - 0.05), max(0, outside.y - 0.05), max(0, outside.z - 0.05))
    let found: DetectorOverlap?
    if simd_length(grown) == 0 { found = .inside } else if simd_length(outside) <= 0.15 { found = .edge } else { found = nil }
    guard let found else { continue }
    let distance = simd_length(outside)
    if best == nil || (found == .inside && best!.0 == .edge) || (found == best!.0 && distance < best!.2) { best = (found, object.id, distance) }
  }
  return best.map { ($0.0, $0.1) }
}
/// M9-6 S0: seconds between two live mark plans (spec 4.2): 25 x the last plan's wall time (0.025 s per ms), which keeps a plan within 4 % of the detector queue
/// (the 0.9 s floor makes it smaller below 36 ms; only the 5 s cap, from plans of 200 ms or more, can exceed 4 %).
/// 0.9 and not 1.0, so a 1 Hz tap with timer tolerance does not skip every other frame. A nonfinite time takes the cap.
func detectorLivePlanInterval(lastPlanMs: Double) -> Double {
  guard lastPlanMs.isFinite else { return 5 }
  return min(5, max(0.9, 0.025 * lastPlanMs))
}
/// `clusters` is the input with merged wall boxes in place of their best member; absorbed members keep their own data.
/// `c4` (M9-1d C4): the verdict of every cluster that reached the C4 rules, by index; they only act when `DetectorC4Context.enabled`.
/// `mergedInto` (M9-6): absorbed (`merged`) index -> the index of the lead that absorbed it, wall and ground merges alike; it changes no reason or cluster.
struct DetectorMarkPlan { let reasons: [String]; let clusters: [DetectorCluster]; var c4: [DetectorC4Verdict?] = []; var mergedInto: [Int: Int] = [:] }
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
/// M9-1d C4: with a `c4` context the C4 rules run after `tiny` and before `duplicate` and are LOGGED in `DetectorMarkPlan.c4`; only when
/// `c4.enabled` does a C4 reject become the reason (before it can take a slot or suppress another mark), a C4 tier reason set the
/// cluster's tier to `low`, the C4 key limits apply and L2 gates the ceiling merge. Disabled (the default), reasons and clusters are
/// exactly those of the old rules.
func detectorMarkPlan(_ input: [DetectorCluster], manual: [DetectorManualPoint], liveWalls: [RoomWallSnapshot],
                      liveOpenings: [RoomOpeningSnapshot] = [], keyLimits: [String: Int] = [:], limit: Int = detectorMarkLimit,
                      c4: DetectorC4Context? = nil) -> DetectorMarkPlan {
  var clusters = input, absorbed = Set<Int>()
  let c4On = c4?.enabled == true
  var leadOf: [Int: Int] = [:]
  detectorMergeWallBoxes(&clusters, absorbed: &absorbed, manual: manual, liveWalls: liveWalls, liveOpenings: liveOpenings, leadOf: &leadOf)
  detectorMergeGroundClusters(&clusters, absorbed: &absorbed, manual: manual,
    gate: c4On ? { a, b in
      // L2 gates only same-key ceiling lights; any other ceiling class (an undecidable gate included) merges by the old rules.
      guard a.entry.key == b.entry.key, DetectorC4.lightKeys.contains(a.entry.key ?? "") else { return true }
      return detectorC4CeilingMerge(a, b, ctx: c4!).state == "allow"
    } : nil, leadOf: &leadOf)
  var reasons = Array(repeating: "", count: clusters.count)
  for index in absorbed { reasons[index] = "merged" }
  // Walls compare by the resolved live wall, not the id of the first observation (RoomPlan re-identifies walls).
  var kept: [(kind: PlacementSurfaceKind, wall: UUID?, position: SIMD3<Float>, family: Substring, box: CGRect?)] = []
  var slots = max(0, limit - manual.count)
  var perKey: [String: Int] = [:]
  // Mirrors that took a slot; they are visited first so a reflection can never outrank its mirror (fixes C3).
  var mirrorBoxes: [(wall: UUID, box: CGRect)] = []
  // C4: mirrors that survived M1-M3 and M5 (rev 2.1 M6): only these suppress reflections.
  var c4Mirrors: [(wall: UUID, box: CGRect)] = []
  var c4KeptMirrors = Set<Int>(), c4RejectedMirrors = Set<Int>()
  var verdicts = [DetectorC4Verdict?](repeating: nil, count: clusters.count)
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
        } else if detectorIsTiny(cluster) {
          reason = "tiny"
        } else {
          var verdict: DetectorC4Verdict?
          if let c4, DetectorC4.keys.contains(key) || DetectorC4.sizeClasses.contains(cluster.cls) {
            var v = detectorC4Verdict(index: index, clusters: clusters, excluded: absorbed, hit: hit, ctx: c4, keptMirrors: c4KeptMirrors, rejectedMirrors: c4RejectedMirrors)
            detectorC4MirrorRules(&v, key: key, cluster: cluster, hit: hit, box: box, mirrors: &c4Mirrors)
            // `box != nil` (a finite size) is Swift-only: the Python port takes finite sizes for granted, so this is not a parity gap.
            if key == detectorMirrorKey, v.reject == nil, hit.kind == .wall, box != nil, v.gates["M1"] == "pass" { c4KeptMirrors.insert(index) }
            // Rev 2.4 (A3): a mirror rejected by M1-M3 (not an M5 duplicate, whose twin is a kept mirror) makes a coincident painting frame the same false object.
            if key == detectorMirrorKey, let r = v.reject, r != "duplicate" { c4RejectedMirrors.insert(index) }
            verdicts[index] = v; verdict = v
          }
          if c4On, let rejected = verdict?.reject {
            reason = rejected
          } else if kept.contains(where: { other in
            other.kind == hit.kind && other.wall == hit.surfaceId && simd_distance(other.position, position) <= radius
              && (other.family == family || ((other.box.flatMap { a in box.map { detectorIoU(a, $0) } } ?? 0) >= 0.5))
          }) {
            reason = "duplicate"
          } else {
            kept.append((hit.kind, hit.surfaceId, position, family, box))
            // Rev 2.2: the C4 key limit counts the marks that stay visible; tier-low marks (hidden by default) keep the scan's own limit separately, so
            // a demoted neighbour (a wall-top fixture, a few observations) can never push a real mark out of the capped slots.
            let low = c4On && verdict?.tierLow == true
            let jsCap = keyLimits[key] ?? detectorDefaultKeyLimit
            let cap = c4On && !low ? min(jsCap, DetectorC4.keyLimits[key] ?? .max) : jsCap
            let counter = low ? key + "#low" : key
            if slots <= 0 { reason = "limit" }
            else if perKey[counter, default: 0] >= cap { reason = "keyLimit" }
            else {
              slots -= 1; perKey[counter, default: 0] += 1
              if key == detectorMirrorKey, let wall = hit.surfaceId, let box { mirrorBoxes.append((wall, box)) }
            }
          }
        }
      } else { reason = "unplaceable" }
    }
    reasons[index] = reason
  }
  if let c4 {
    // L2 (logged): would the old ceiling merge have passed the C4 gate? Then L4: spot repetition over the would-be relabels.
    for (member, lead) in leadOf where clusters[lead].surface == "ceiling" && DetectorC4.lightKeys.contains(clusters[lead].entry.key ?? "") {
      let state = detectorC4CeilingMerge(input[member], input[lead], ctx: c4).state
      guard let old = verdicts[lead] else { continue }
      // The worst pair wins: deny, then undecidable, then allow.
      let rank = ["allow": 0, "undecidable": 1, "deny": 2]
      if old.l2 == nil || rank[state, default: 0] > rank[old.l2!, default: 0] { verdicts[lead]?.l2 = state }
    }
    let spots = verdicts.indices.filter { verdicts[$0]?.relabel == "lighting.spotlight" && reasons[$0] == "eligible" }
    // L4: three or more relabelled spots in one room are a real grid (tier high); a lone one is tier low (`loneSpot`); two are left as they are.
    for i in spots {
      if spots.count >= 3 { verdicts[i]?.l4 = "high" } else if spots.count == 1 { verdicts[i]?.l4 = "low"; verdicts[i]?.tierReasons.append("loneSpot") }
    }
    // Rev 2.5: the "Hangisi?" conflict groups among the marks that stay eligible; logged always, applied to the clusters (and so the marks) only when enabled.
    let eligibleIndices = reasons.indices.filter { reasons[$0] == "eligible" }
    let clusterConflicts = detectorC4Conflicts(clusters, eligible: eligibleIndices)
    for (i, conflict) in clusterConflicts {
      let gate = conflict.rule == "fanChandelierTwin" ? "L5" : "L7b"
      verdicts[i]?.gates[gate] = "conflict"; verdicts[i]?.conflict = conflict.rule; verdicts[i]?.conflictDefault = conflict.preferred
      if c4On { clusters[i].conflict = conflict }
    }
    // Rev 2.6 (L8): a cluster that is not in a group above and whose second-choice class is its confusable twin asks "Hangisi?" too (also for clusters without a C4 key).
    for (i, conflict) in detectorC4AltConflicts(clusters, eligible: eligibleIndices.filter { clusterConflicts[$0] == nil }, ctx: c4) {
      var v = verdicts[i] ?? DetectorC4Verdict()
      v.gates["L8"] = "conflict"; v.conflict = conflict.rule; v.conflictDefault = conflict.preferred; verdicts[i] = v
      if c4On { clusters[i].conflict = conflict }
    }
    if c4On {
      for i in clusters.indices where reasons[i] == "eligible" && verdicts[i]?.tierLow == true { clusters[i].tier = "low" }
    }
  }
  return DetectorMarkPlan(reasons: reasons, clusters: clusters, c4: c4 == nil ? [] : verdicts, mergedInto: leadOf)
}
/// The `clusters` rows of the raw-scan block, best rank first (`ranked`); `clusters` are the plan's input (a merged row's `lead` is its lead's own
/// observation), `marked` its output. Pure so the host tests can compare it with and without C4 (the only C4 member is `c4`).
func detectorClusterRows(_ clusters: [DetectorCluster], marked: [DetectorCluster], reasons: [String], ranked: [Int], c4: [DetectorC4Verdict?]) -> [[String: Any]] {
  ranked.map { index -> [String: Any] in
    let c = marked[index], reason = reasons[index]
    var row: [String: Any] = ["cls": c.cls, "key": c.entry.key ?? "", "n": c.n, "maxScore": c.maxScore,
      "position": [c.position.x, c.position.y, c.position.z], "size": [c.size.x, c.size.y], "surface": c.surface, "wouldMark": reason == "eligible", "reason": reason]
    if let id = c.surfaceId { row["surfaceId"] = id }
    row["clusterId"] = c.clusterId
    if let overlap = c.overlap { row["overlap"] = overlap }
    if let tier = c.tier { row["tier"] = tier }
    if let conflict = c.conflict { row["conflict"] = conflict.json }
    // Rev 2.6 (logged with the C4 members only): the second-choice classes and the mean top score they are compared with.
    if !c4.isEmpty, let mean = c.meanScore, !c.alternatives.isEmpty {
      row["meanScore"] = mean
      row["alternatives"] = c.alternatives.map { ["cls": $0.cls, "key": $0.key, "meanScore": $0.meanScore, "n": $0.n] as [String: Any] }
    }
    if let c4Row = detectorC4Row(c, verdict: index < c4.count ? c4[index] : nil) { row["c4"] = c4Row }
    if c.merged {
      row["mergedFrom"] = c.mergedFrom
      // The lead's own observation before the merge, so a replay can rebuild the merge (fixes C2).
      let lead = clusters[index]
      row["lead"] = ["n": lead.n, "size": [lead.size.x, lead.size.y], "position": [lead.position.x, lead.position.y, lead.position.z]]
    }
    return row
  }
}
func detectorMarkReasons(_ clusters: [DetectorCluster], manual: [DetectorManualPoint], liveWalls: [RoomWallSnapshot],
                         liveOpenings: [RoomOpeningSnapshot] = [], keyLimits: [String: Int] = [:], limit: Int = detectorMarkLimit,
                         c4: DetectorC4Context? = nil) -> [String] {
  detectorMarkPlan(clusters, manual: manual, liveWalls: liveWalls, liveOpenings: liveOpenings, keyLimits: keyLimits, limit: limit, c4: c4).reasons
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
    size: cluster.size, score: cluster.maxScore, observations: cluster.n, view: cluster.view, clusterId: cluster.clusterId,
    tier: cluster.tier, overlap: cluster.overlap, conflict: cluster.conflict)
  return mark.isFinite ? mark : nil
}
/// Returns the index of the cluster the detection joined or started (M9-1d C4 links its depth evidence to it); nil when nothing was fused.
@discardableResult
func detectorFuse(_ clusters: inout [DetectorCluster], cls: String, entry: RoomDetectorClass,
                  point: SIMD3<Float>, size: SIMD2<Float>, score: Float, surface: String, surfaceId: String?,
                  view: SIMD2<Float>? = nil, alt: DetectorAltObservation? = nil) -> Int? {
  guard (0..<3).allSatisfy({ point[$0].isFinite }), size.x.isFinite, size.y.isFinite, score.isFinite else { return nil }
  let radius = detectorClusterRadius(surface)
  let nearest = clusters.indices.filter { clusters[$0].cls == cls && clusters[$0].entry.key == entry.key && clusters[$0].surface == surface }
    .min { simd_distance(clusters[$0].position, point) < simd_distance(clusters[$1].position, point) }
  if let i = nearest, simd_distance(clusters[i].position, point) <= radius {
    clusters[i].add(point: point, size: size, score: score, view: view, alt: alt)
    return i
  } else if clusters.count < 3000 {
    var c = DetectorCluster(cls: cls, entry: entry, surface: surface, surfaceId: surfaceId)
    c.add(point: point, size: size, score: score, view: view, alt: alt); clusters.append(c)
    return clusters.count - 1
  }
  return nil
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
/// Decimals kept per member at the JSON boundary (M9-1d A4): 3 by default (metres, seconds, scores), 4 for quaternions and
/// matrices, 6 for the rigid fit. Children inherit their parent's rule.
let detectorJSONDecimals: [String: Int] = ["q": 4, "transform": 4, "fit": 6]
/// M9-1d A1c at snapshot: every eligible, non-wall, non-flat cluster whose point lies inside (or within 0.15 m of) a live
/// RoomPlan box gets tier `low` and the overlap kind; nothing is dropped. Wall items (curtains, art) are tested against
/// their wall only, flat keys (rug, ceiling lights, spots) are exempt. Returns the number flagged.
@discardableResult
func detectorFlagRoomPlanOverlaps(_ clusters: inout [DetectorCluster], reasons: [String], objects: [RoomColorObject]) -> Int {
  var flagged = 0
  for index in clusters.indices where reasons[index] == "eligible" {
    guard let key = clusters[index].entry.key, clusters[index].surface != "wall", !detectorFlatKeys.contains(key),
      let hit = detectorRoomPlanOverlap(clusters[index].position, objects: objects) else { continue }
    clusters[index].overlap = hit.overlap.rawValue; clusters[index].tier = "low"; flagged += 1
  }
  return flagged
}
/// M9-1d A1: a detection of a RoomPlan category is never ray-cast or fused into a cluster; it only votes a label (A2) and is logged.
func detectorFusesDetection(_ entry: RoomDetectorClass?) -> Bool { entry?.roomPlanDuplicate != true }
/// Strict numeric/string-only whitelist at the JSON boundary; never accepts arbitrary objects or buffers.
/// Non-integer floating values are rounded (`detectorJSONDecimals`); integers and booleans are untouched.
func detectorJSONValue(_ value: Any, decimals: Int = 3) -> Any? {
  if let n = value as? NSNumber {
    guard n.doubleValue.isFinite else { return nil }
    guard CFGetTypeID(n) != CFBooleanGetTypeID(), CFNumberIsFloatType(n as CFNumber) else { return n }
    let scale = pow(10, Double(decimals)), rounded = (n.doubleValue * scale).rounded() / scale
    return rounded.isFinite ? NSNumber(value: rounded) : nil
  }
  if let s = value as? String { return String(s.prefix(256)) }
  if value is NSNull { return NSNull() }
  if let array = value as? [Any] { return array.compactMap { detectorJSONValue($0, decimals: decimals) } }
  if let dict = value as? [String: Any] {
    var result: [String: Any] = [:]
    for (key, child) in dict { if let kept = detectorJSONValue(child, decimals: detectorJSONDecimals[key] ?? decimals) { result[key] = kept } }
    return result
  }
  return nil
}
/// Row-array members the byte budget may thin, with their row caps and the stats counter that records dropped rows.
let detectorThinnable: [(key: String, limit: Int, counter: String?)] = [
  ("frames", 1500, "frameRowsDropped"), ("detections", 3000, "detectionRowsDropped"), ("clusters", 3000, nil),
  ("voteRows", 2000, "voteRowsDropped"), ("poses", 1200, "poseRowsDropped"), ("observations", 1000, "observationRowsDropped"),
  ("depthTracks", 150, nil), ("liveObjects", 11, nil)]  // liveObjects: 10 periodic snapshots plus the final one
/// Optional members the byte budget may shed before the block is ever refused: the row arrays above thin to nothing, the rest drop whole.
let detectorOptionalMembers = ["liveObjects", "observations", "depthTracks", "poses", "voteRows", "roomPlanVotes", "liveWalls", "placementDebug"]
let detectorByteCeiling = 1_000_000
/// M9-1f: the surface lane's log members (`surfaceClusters`, `stats.surfaceLane`) never take part in the byte budget. They are set aside, the
/// unchanged algorithm runs on the rest (so every thinning decision, and with it `clusters`, `detections`, ..., is exactly the lane-off one), and
/// each member is put back only if the finished block still fits under the ceiling (`stats.surfaceLaneDropped` otherwise, set after the fact).
func detectorBoundedJSON(_ value: [String: Any]) -> [String: Any]? {
  let log = value["surfaceClusters"], stats = (value["stats"] as? [String: Any])?["surfaceLane"]
  guard log != nil || stats != nil else { return detectorBoundedJSONCore(value) }
  var rest = value
  rest.removeValue(forKey: "surfaceClusters")
  if var s = rest["stats"] as? [String: Any] { s.removeValue(forKey: "surfaceLane"); rest["stats"] = s }
  guard var result = detectorBoundedJSONCore(rest) else { return nil }
  func fits(_ candidate: [String: Any]) -> Bool {
    (try? JSONSerialization.data(withJSONObject: candidate).count).map { $0 < detectorByteCeiling } ?? false
  }
  var dropped = false
  func attach(_ key: String, _ member: Any?, into target: inout [String: Any], statsMember: Bool) {
    guard let member, let kept = detectorJSONValue(member) else { return }
    var candidate = target
    if statsMember { var s = candidate["stats"] as? [String: Any] ?? [:]; s["surfaceLane"] = kept; candidate["stats"] = s } else { candidate[key] = kept }
    if fits(candidate) { target = candidate } else { dropped = true }
  }
  attach("surfaceLane", stats, into: &result, statsMember: true)
  attach("surfaceClusters", log, into: &result, statsMember: false)
  if dropped, var s = result["stats"] as? [String: Any] { s["surfaceLaneDropped"] = true; result["stats"] = s }
  return JSONSerialization.isValidJSONObject(result) ? result : nil
}
func detectorBoundedJSONCore(_ value: [String: Any]) -> [String: Any]? {
  guard var result = detectorJSONValue(value) as? [String: Any] else { return nil }
  func thin(_ key: String, limit: Int) {
    guard let rows = result[key] as? [Any], rows.count > limit else { return }
    result[key] = detectorThinRows(rows, limit: limit)
    if let counter = detectorThinnable.first(where: { $0.key == key })?.counter {
      var stats = result["stats"] as? [String: Any] ?? [:]
      stats[counter] = (stats[counter] as? Int ?? 0) + rows.count - limit
      result["stats"] = stats
    }
  }
  for item in detectorThinnable { thin(item.key, limit: item.limit) }
  // The member with the most bytes goes first: row arrays lose half their rows, optional members that are not row arrays
  // (votes, walls, placement diagnostics) are dropped whole. Only when nothing is left to shrink is the block refused.
  let wholeOnly = detectorOptionalMembers.filter { name in !detectorThinnable.contains { $0.key == name } }
  // Rev 2.6: the per-detection `alt` pairs (about 25 B a row) go before anything else; the cluster rows keep the aggregated `alternatives`.
  func shedAlt() -> Bool {
    guard let rows = result["detections"] as? [[String: Any]], rows.contains(where: { $0["alt"] != nil }) else { return false }
    result["detections"] = rows.map { var row = $0; row.removeValue(forKey: "alt"); return row }
    var stats = result["stats"] as? [String: Any] ?? [:]
    stats["altDropped"] = true; result["stats"] = stats
    return true
  }
  /// M9-7b P1: the shadow proxy members (about 40 KB: the cluster rows' `proxy`, `stats.proxy`, `settings.proxy`) are shed LAST among the optional members: only when none of
  /// them is left to drop and before a core row array is thinned; nothing changes when no proxy member is present.
  /// Shed order with the shadow on (L3): `alt` pairs, then the C4 members, then the optional members (largest first), then the proxy members, then the core row arrays thin.
  func hasProxy() -> Bool {
    (result["clusters"] as? [[String: Any]])?.contains(where: { $0["proxy"] != nil }) == true || (result["stats"] as? [String: Any])?["proxy"] != nil
      || (result["settings"] as? [String: Any])?["proxy"] != nil
  }
  func shedProxy() -> Bool {
    var stats = result["stats"] as? [String: Any] ?? [:]
    if let rows = result["clusters"] as? [[String: Any]], rows.contains(where: { $0["proxy"] != nil }) {
      result["clusters"] = rows.map { var row = $0; row.removeValue(forKey: "proxy"); return row }
    } else if stats["proxy"] != nil {
      stats.removeValue(forKey: "proxy")
    } else if var settings = result["settings"] as? [String: Any], settings["proxy"] != nil {
      settings.removeValue(forKey: "proxy"); result["settings"] = settings
    } else { return false }
    stats["proxyDropped"] = true
    result["stats"] = stats
    return true
  }
  func shedC4() -> Bool {
    var stats = result["stats"] as? [String: Any] ?? [:]
    if let rows = result["clusters"] as? [[String: Any]], rows.contains(where: { $0["c4"] != nil || $0["alternatives"] != nil }) {
      result["clusters"] = rows.map { var row = $0; row.removeValue(forKey: "c4"); row.removeValue(forKey: "alternatives"); row.removeValue(forKey: "meanScore"); return row }
    } else if stats["c4"] != nil {
      stats.removeValue(forKey: "c4")
    } else if var settings = result["settings"] as? [String: Any], settings["c4"] != nil {
      settings.removeValue(forKey: "c4"); result["settings"] = settings
    } else { return false }
    stats["c4Dropped"] = true
    result["stats"] = stats
    return true
  }
  while let data = try? JSONSerialization.data(withJSONObject: result), data.count >= detectorByteCeiling {
    // M9-1d C4 members go first, before any pre-existing member or row loses data: the cluster rows (about 100-200 B per C4 cluster), then
    // `stats.c4` and `settings.c4` (about 1.3 KB together, never part of the pre-C4 block).
    if shedAlt() { continue }
    if shedC4() { continue }
    var candidates: [(key: String, thin: Bool, rows: Int, bytes: Int)] = []
    for item in detectorThinnable {
      if let rows = result[item.key] as? [Any], !rows.isEmpty, let bytes = try? JSONSerialization.data(withJSONObject: rows).count {
        candidates.append((item.key, true, rows.count, bytes))
      }
    }
    for name in wholeOnly {
      if let value = result[name], let bytes = try? JSONSerialization.data(withJSONObject: [value]).count { candidates.append((name, false, 0, bytes)) }
    }
    var pool = candidates
    if hasProxy() {
      let optional = pool.filter { c in detectorOptionalMembers.contains(c.key) }
      if optional.isEmpty { if shedProxy() { continue } } else { pool = optional }
    }
    guard let largest = pool.max(by: { $0.bytes < $1.bytes }) else { return nil }
    if largest.thin { thin(largest.key, limit: largest.rows / 2); continue }
    result.removeValue(forKey: largest.key)
    var stats = result["stats"] as? [String: Any] ?? [:]
    stats["membersDropped"] = ((stats["membersDropped"] as? [Any]) ?? []) + [largest.key]
    result["stats"] = stats
  }
  return JSONSerialization.isValidJSONObject(result) ? result : nil
}

// MARK: - M9-1d C4: false mirror / chandelier / air-conditioner marks
// Evidence (per-cluster depth counters), the rules M1-M6, L1-L4, A1-A4 as pure functions, and the per-cluster verdict. LOGGED ONLY: nothing
// here changes a mark unless `DetectorC4Context.enabled` (default false; spec `M9-1d-C4-false-marks-spec.md` rev 2.3, acceptance on >= 2 more homes).
// The rules read the serialisable `DetectorC4Summary` only, so `tools/m9-replay/replay.py` can evaluate the same rules from a raw scan; the golden
// fixtures in `tests/c4-fixtures/` are shared by `RoomDetectorTests.swift` and `test_replay.py`.

enum DetectorC4 {
  /// Keys whose clusters collect evidence and get a verdict.
  /// Rev 2.5: `climate.ceiling_fan` (L5 twin rule) and `lighting.track` (L6 only) join; neither is a `lightKeys` member, so L1-L4 and the L2 merge gate never apply to them.
  static let keys: Set<String> = ["decor.mirror", "climate.air_conditioner", "lighting.chandelier", "lighting.spotlight", "lighting.ceiling", fanKey, trackKey]
  static let fanKey = "climate.ceiling_fan", trackKey = "lighting.track"
  /// Rev 2.5 (L7): floor classes (not the whole `appliances` key) that get a size sanity verdict.
  static let sizeClasses: Set<String> = ["vacuum_cleaner", "robot_vacuum"]
  /// Keys whose clusters can be rejected for being a reflection (L6): ceiling lights, track lights included.
  static let reflectionKeys: Set<String> = lightKeys.union([trackKey])
  static let lightKeys: Set<String> = ["lighting.chandelier", "lighting.spotlight", "lighting.ceiling"]
  /// Tier reasons that are recorded only (they never demote, enabled or not): `flushReading` (a flush chandelier stays a chandelier), `loneSpot`
  /// (L4 is logged only until relabel is applied) and `unlocated` (a light without 3 depth-valid observations is not evidence against it).
  static let informational: Set<String> = ["flushReading", "loneSpot", "unlocated"]
  // Evidence caps. The view admission mirrors `RoomDepth` (0.4 m / 12 degrees); this file cannot see the depth module.
  static let maxViews = 8, maxSamples = 16
  static let viewMoveM: Float = 0.4, viewAngleDeg: Float = 12
  // M1-M3 [phys] unless tagged; the 0.3 behind share is a [1-scan] placeholder until device counters exist.
  static let minObs = 3, minViews = 2, minRoiSamples = 10
  static let behindShare: Float = 0.3, imageShare: Float = 0.5
  static let frontShare: Float = 0.5, frontM: Float = 0.2, minNearPoints = 10
  static let storageGrowM: Float = 0.05, storageDepthM: Float = 0.15
  static let storageCategories: Set<String> = ["storage", "refrigerator", "oven"]
  static let screenIoU: Float = 0.3, screenPlaneM: Float = 0.3
  /// Rev 2.4 (M3) [1-scan]: a television may stand up to `screenWallM` in front of the wall plane (console, RoomPlan wall offset; a test scan: 0.305 m), and a
  /// mirror-class rectangle within `screenMarginM` of the television rectangle (touching or overlapping included) is its frame or reflection.
  /// `screenPlaneM` is no longer M3's plane gate: it stays the on-surface radius of the depth shadow.
  static let screenWallM: Float = 0.5, screenMarginM: Float = 0.15
  static let mirrorGapM: Float = 0.5
  /// Rev 2.4 (A3): a painting frame whose rectangle has this IoU with a C4-rejected mirror is that mirror's twin and no glass of its own.
  static let paintingTwinIoU: Float = 0.5
  // L1-L4
  static let flushGapM: Float = 0.25, spotSizeM: Float = 0.35, gapMinObs = 3
  static let nearWallM: Float = 0.5, fixtureReachM: Float = 1.2, fixtureTopM: Float = 0.35
  static let chandelierMinN = 5, tooLowBelowCeilingM: Float = 1.6, plantReachM: Float = 0.6
  static let mergeMeetM: Float = 0.35, mergeAngleDeg: Float = 15, mergeApartM: Float = 0.6, mergeAboveFloorM: Float = 1.2
  /// Rev 2.5 [1-scan] placeholders. L5: a chandelier and a ceiling fan overlap (footprint IoU or centre distance on the ceiling) and only one stays: the
  /// chandelier unless the fan has `fanDominance` times its observations. L6: a located light whose depth point lies this far outside a closed footprint (>= 3 walls or a
  /// floor polygon) is a reflection (the margin is the depth shadow's CEILING one). L7: a vacuum taller than `vacuumMaxHeightM`, or a robot wider than `robotMaxWidthM`.
  static let twinIoU: Float = 0.5, twinCentreM: Float = 0.4, fanDominance = 2, plantReachConflictM: Float = 0.8
  static let reflectionMarginM: Float = 0.05, footprintMinWalls = 3
  static let vacuumMaxHeightM: Float = 1.4, robotMaxWidthM: Float = 0.6
  /// Rev 2.6 (L8, confusable pairs): the model is torn between classes and the app kept only the argmax. YOLOX scores are objectness x class score and the second-class
  /// score is uncalibrated, so the decisions use RATIOS and the observation share; the two floors are PROVISIONAL until second-class scores are measured on device scans.
  /// `altMinRatio` / `altFloor` gate a per-detection alternative (>= 0.5 x the top score and >= 0.2); `altShare`: a class is a cluster alternative when it was the second choice in
  /// that share of the cluster's observations; `altDefaultRatio`: the alternative is preselected when its mean score is >= this x the top's mean; `altMaxClasses`: distinct
  /// second-choice classes kept per cluster. The hood rule: a range hood needs a cooking appliance (RoomPlan stove / oven) within `hoodCookReachM` (horizontal), else the AC
  /// is the default when the box is wall-mounted more than `hoodMountM` above the floor. A RoomPlan television overlapping a mirror/TV cluster makes the television the default.
  static let altMinRatio: Float = 0.5, altFloor: Float = 0.2, altShare: Float = 0.4, altDefaultRatio: Float = 0.85, altMaxClasses = 6
  static let hoodCookReachM: Float = 1.2, hoodMountM: Float = 1.6
  static let cookingCategories: Set<String> = ["stove", "oven"]
  static let confusablePairs: [(String, String)] = [
    ("mirror", "television"), ("mirror", "painting_frame"), ("television", "tv_unit"), ("air_conditioner", "range_hood"), ("chandelier", "ceiling_fan"),
    ("chandelier", "pendant_light"), ("vacuum_cleaner", "potted_plant"), ("cushion", "rug"), ("spotlight", "track_light"), ("radiator", "heater"), ("sink", "bathtub")]
  static func isConfusable(_ a: String, _ b: String) -> Bool { confusablePairs.contains { ($0.0 == a && $0.1 == b) || ($0.0 == b && $0.1 == a) } }
  // A1-A4
  static let acMinN = 5, acMinViews = 3, acSpreadDeg: Float = 20, acMountM: Float = 1.6
  static let acResidualBase: Float = 0.15, acResidualShare: Float = 0.05
  /// Applied (as a cap beside the JS key limit) only when C4 is enabled.
  static let keyLimits: [String: Int] = ["decor.mirror": 2, "lighting.chandelier": 3, "climate.air_conditioner": 2]
  static func settingsJSON(enabled: Bool) -> [String: Any] {
    ["enabled": enabled, "keys": keys.sorted(), "keyLimits": keyLimits,
     "m1": ["minObs": minObs, "minViews": minViews, "minRoiSamples": minRoiSamples, "behindShare": behindShare, "imageShare": imageShare],
     "m2": ["frontShare": frontShare, "frontM": frontM, "minNearPoints": minNearPoints, "growM": storageGrowM, "depthM": storageDepthM],
     "m3": ["iou": screenIoU, "planeM": screenPlaneM, "wallM": screenWallM, "marginM": screenMarginM], "m5GapM": mirrorGapM, "a3TwinIoU": paintingTwinIoU,
     "light": ["flushGapM": flushGapM, "spotSizeM": spotSizeM, "nearWallM": nearWallM, "fixtureReachM": fixtureReachM, "fixtureTopM": fixtureTopM,
       "chandelierMinN": chandelierMinN, "tooLowBelowCeilingM": tooLowBelowCeilingM, "plantReachM": plantReachM,
       "merge": ["meetM": mergeMeetM, "angleDeg": mergeAngleDeg, "apartM": mergeApartM, "aboveFloorM": mergeAboveFloorM]],
     "ac": ["minN": acMinN, "minViews": acMinViews, "spreadDeg": acSpreadDeg, "mountM": acMountM],
     "l5": ["iou": twinIoU, "centreM": twinCentreM, "dominance": fanDominance, "plantReachM": plantReachConflictM],
     "l6": ["marginM": reflectionMarginM, "minWalls": footprintMinWalls],
     "l7": ["maxHeightM": vacuumMaxHeightM, "robotMaxWidthM": robotMaxWidthM, "classes": sizeClasses.sorted()],
     "l8": ["altMinRatio": altMinRatio, "altFloor": altFloor, "altShare": altShare, "defaultRatio": altDefaultRatio, "maxClasses": altMaxClasses, "hoodCookReachM": hoodCookReachM,
       "hoodMountM": hoodMountM, "cooking": cookingCategories.sorted(), "pairs": confusablePairs.map { "\($0.0)/\($0.1)" }.joined(separator: ","), "provisional": true]]
  }
}

struct DetectorC4View { let cam: SIMD3<Float>; let ray: SIMD3<Float> }
func detectorC4AngleDeg(_ a: SIMD3<Float>, _ b: SIMD3<Float>) -> Float {
  acos(min(1, max(-1, simd_dot(a, b)))) * 180 / .pi
}
func detectorC4Median(_ values: [Float]) -> Float? {
  guard !values.isEmpty else { return nil }
  let s = values.sorted(); return (s[(s.count - 1) / 2] + s[s.count / 2]) / 2
}

/// One depth observation of a cluster, built by `RoomDepthShadow.process` (B-shadow code path, no extra depth read for non-mirror keys).
struct RoomDepthEvidenceSample {
  let clusterIndex: Int
  var vetoed = false, depthOk = false, invalid = false
  /// ROI counters over the strided samples (mirror keys only): valid samples with a wall crossing, those more than 0.3 m past the wall and
  /// outside any opening, those whose mirror image lands within 0.3 m of a room surface, the valid near-mode points and those 0.2 m or more in front of the wall.
  var roiSamples = 0, roiBehind = 0, roiImage = 0, nearPts = 0, front = 0
  var topY: Float?, size: Float?, point: SIMD3<Float>?, depthM: Float?
  var view: DetectorC4View?
}

/// Raw accumulators of one cluster (about 100 B of counters plus bounded sample lists); summed when clusters merge.
struct DetectorC4Evidence {
  var obs = 0, depthOk = 0, invalid = 0, vetoed = 0
  var roiSamples = 0, roiBehind = 0, roiImage = 0, nearPts = 0, front = 0
  var tops: [Float] = [], sizes: [Float] = [], depths: [Float] = [], points: [SIMD3<Float>] = []
  var views: [DetectorC4View] = []
  private func admits(_ cam: SIMD3<Float>, _ ray: SIMD3<Float>) -> Bool {
    views.allSatisfy { simd_distance($0.cam, cam) >= DetectorC4.viewMoveM || detectorC4AngleDeg($0.ray, ray) >= DetectorC4.viewAngleDeg }
  }
  private static func cap<T>(_ array: inout [T], _ value: T) {
    array.append(value); if array.count > DetectorC4.maxSamples { array.removeFirst() }
  }
  /// Vetoed observations only count as `vetoed`: every other counter is unvetoed.
  mutating func add(_ s: RoomDepthEvidenceSample) {
    if s.vetoed { vetoed += 1; return }
    obs += 1; if s.depthOk { depthOk += 1 }; if s.invalid { invalid += 1 }
    roiSamples += s.roiSamples; roiBehind += s.roiBehind; roiImage += s.roiImage; nearPts += s.nearPts; front += s.front
    if let v = s.topY, v.isFinite { Self.cap(&tops, v) }
    if let v = s.size, v.isFinite { Self.cap(&sizes, v) }
    if let v = s.depthM, v.isFinite { Self.cap(&depths, v) }
    if let v = s.point, (0..<3).allSatisfy({ v[$0].isFinite }) { Self.cap(&points, v) }
    if let v = s.view, views.count < DetectorC4.maxViews, admits(v.cam, v.ray) { views.append(v) }
  }
  mutating func merge(_ o: DetectorC4Evidence) {
    obs += o.obs; depthOk += o.depthOk; invalid += o.invalid; vetoed += o.vetoed
    roiSamples += o.roiSamples; roiBehind += o.roiBehind; roiImage += o.roiImage; nearPts += o.nearPts; front += o.front
    for v in o.tops { Self.cap(&tops, v) }; for v in o.sizes { Self.cap(&sizes, v) }
    for v in o.depths { Self.cap(&depths, v) }; for v in o.points { Self.cap(&points, v) }
    for v in o.views where views.count < DetectorC4.maxViews && admits(v.cam, v.ray) { views.append(v) }
  }
  var summary: DetectorC4Summary {
    var s = DetectorC4Summary()
    s.obs = obs; s.depthOk = depthOk; s.invalid = invalid; s.vetoed = vetoed
    s.roiSamples = roiSamples; s.roiBehind = roiBehind; s.roiImage = roiImage; s.nearPts = nearPts; s.front = front
    s.views = views.count
    for i in views.indices { for j in views.indices where j > i { s.spreadDeg = max(s.spreadDeg, detectorC4AngleDeg(views[i].ray, views[j].ray)) } }
    s.topY = detectorC4Median(tops); s.size = detectorC4Median(sizes); s.depthM = detectorC4Median(depths)
    if points.count >= 2 {
      let m = SIMD3(detectorC4Median(points.map(\.x))!, detectorC4Median(points.map(\.y))!, detectorC4Median(points.map(\.z))!)
      s.point = m
      s.residual = (points.reduce(Float(0)) { $0 + simd_length_squared($1 - m) } / Float(points.count)).squareRoot()
    } else if let p = points.first { s.point = p }
    return s
  }
}

/// The serialised form (`clusters[].c4.ev`): what the rules read, and what the replay reads from a raw scan.
struct DetectorC4Summary {
  var obs = 0, depthOk = 0, invalid = 0, vetoed = 0
  var roiSamples = 0, roiBehind = 0, roiImage = 0, nearPts = 0, front = 0, views = 0
  var spreadDeg: Float = 0
  var topY: Float?, size: Float?, residual: Float?, depthM: Float?
  var point: SIMD3<Float>?
  init() {}
  init(json: [String: Any]) {
    func int(_ k: String) -> Int { (json[k] as? NSNumber)?.intValue ?? 0 }
    func float(_ k: String) -> Float? { (json[k] as? NSNumber)?.floatValue }
    obs = int("obs"); depthOk = int("depthOk"); invalid = int("invalid"); vetoed = int("vetoed")
    roiSamples = int("roiSamples"); roiBehind = int("roiBehind"); roiImage = int("roiImage"); nearPts = int("nearPts"); front = int("front"); views = int("views")
    spreadDeg = float("spreadDeg") ?? 0; topY = float("topY"); size = float("size"); residual = float("residual"); depthM = float("depthM")
    if let p = json["point"] as? [NSNumber], p.count == 3 { point = SIMD3(p[0].floatValue, p[1].floatValue, p[2].floatValue) }
  }
  /// Zero and absent values are left out (about 100 B per cluster).
  var json: [String: Any] {
    var j: [String: Any] = [:]
    for (k, v) in [("obs", obs), ("depthOk", depthOk), ("invalid", invalid), ("vetoed", vetoed), ("roiSamples", roiSamples), ("roiBehind", roiBehind),
      ("roiImage", roiImage), ("nearPts", nearPts), ("front", front), ("views", views)] where v != 0 { j[k] = v }
    if spreadDeg > 0 { j["spreadDeg"] = spreadDeg }
    if let topY { j["topY"] = topY }; if let size { j["size"] = size }; if let residual { j["residual"] = residual }; if let depthM { j["depthM"] = depthM }
    if let point { j["point"] = [point.x, point.y, point.z] }
    return j
  }
}

/// The frozen live room for the rules: per-point local ceiling comes from the nearest wall top (the ceiling drifts about 0.1 m during a scan).
struct DetectorC4Context {
  var enabled = false
  var floor: Float
  var ceiling: Float
  var walls: [RoomWallSnapshot]
  var openings: [RoomOpeningSnapshot] = []
  var objects: [RoomColorObject] = []
  /// Floor / ceiling footprint (xz edges, `PlacementRoom.edges`) for the ROI image test; empty falls back to the wall centre lines.
  var footprint: [PlacementEdge] = []
}

struct DetectorC4Verdict {
  /// The would-be reason (a reject); nil keeps the old reason.
  var reject: String?
  var tierReasons: [String] = []
  /// Gate name -> `pass`, `fail` (the rule would reject or demote) or `undecidable` (not enough evidence).
  var gates: [String: String] = [:]
  /// The key the ceiling light would be relabelled to (logged only; never applied).
  var relabel: String?
  var l2: String?
  var l4: String?
  /// Rev 2.5: the conflict rule (`fanChandelierTwin`, `vacuumPlant`) this cluster is part of and whether it is the default preselection (logged beside the gates `L5` / `L7b`).
  var conflict: String?
  var conflictDefault: Bool?
  var tierLow: Bool { tierReasons.contains { !DetectorC4.informational.contains($0) } }
  var json: [String: Any] {
    var j: [String: Any] = ["reason": reject ?? "eligible", "gates": gates]
    if tierLow { j["tier"] = "low" }
    if !tierReasons.isEmpty { j["tierReasons"] = tierReasons }
    if let relabel { j["relabel"] = relabel }
    if let l2 { j["l2"] = l2 }
    if let l4 { j["l4"] = l4 }
    if let conflict, let conflictDefault { j["conflict"] = ["rule": conflict, "default": conflictDefault] as [String: Any] }
    return j
  }
}

func detectorC4WallDistanceXZ(_ p: SIMD3<Float>, wall: RoomWallSnapshot) -> Float {
  let axis = SIMD2(Float(cos(wall.yaw)), -Float(sin(wall.yaw))), centre = SIMD2(Float(wall.x), Float(wall.z)), half = Float(wall.width / 2)
  let xz = SIMD2(p.x, p.z), along = min(half, max(-half, simd_dot(xz - centre, axis)))
  return simd_distance(xz, centre + axis * along)
}
/// Horizontal distance to the nearest live wall (centre line) and that wall's top; `ceiling` when there is no usable wall.
func detectorC4NearestWall(_ p: SIMD3<Float>, ctx: DetectorC4Context) -> (distance: Float, top: Float) {
  var best: (Float, Float)?
  for w in ctx.walls where w.isFinite && w.width > 0 && w.height > 0 {
    let d = detectorC4WallDistanceXZ(p, wall: w)
    if best == nil || d < best!.0 { best = (d, Float(w.y + w.height / 2)) }
  }
  return best.map { (distance: $0.0, top: $0.1) } ?? (distance: .infinity, top: ctx.ceiling)
}

/// M2 geometry: the wall-local centre lies inside the face of a RoomPlan storage, refrigerator or oven box: within 0.05 m in the two face
/// axes, 0.15 m along the box axis most aligned with the wall normal (RoomPlan walls and boxes rarely touch exactly).
func detectorC4StorageOverlap(_ p: SIMD3<Float>, normal: SIMD3<Float>, objects: [RoomColorObject]) -> Bool {
  for o in objects where DetectorC4.storageCategories.contains(o.category) && (0..<3).allSatisfy({ o.size[$0].isFinite && o.size[$0] > 0 }) {
    let l = o.inverse * SIMD4(p, 1), n4 = o.inverse * SIMD4(normal, 0)
    let nl = SIMD3(abs(n4.x), abs(n4.y), abs(n4.z))
    let axis = nl.x >= nl.y && nl.x >= nl.z ? 0 : (nl.y >= nl.z ? 1 : 2)
    var inside = true
    for i in 0..<3 where max(0, abs(l[i]) - o.size[i] / 2) > (i == axis ? DetectorC4.storageDepthM : DetectorC4.storageGrowM) { inside = false }
    if inside { return true }
  }
  return false
}
/// M3: a RoomPlan television on the same wall (a corner within `screenWallM` of the plane) whose wall-local rectangle holds the cluster's centre, has
/// IoU >= 0.3, or lies within `screenMarginM` of the cluster rectangle (rev 2.4).
func detectorC4ScreenOverlap(rect: CGRect, wall: RoomWallSnapshot, objects: [RoomColorObject]) -> Bool {
  let normal = SIMD3(Float(sin(wall.yaw)), 0, Float(cos(wall.yaw))), centre = SIMD3(Float(wall.x), Float(wall.y), Float(wall.z))
  for o in objects where o.category == "television" && (0..<3).allSatisfy({ o.size[$0].isFinite && o.size[$0] > 0 }) {
    var lo = SIMD2<Float>(repeating: .infinity), hi = SIMD2<Float>(repeating: -.infinity), plane = Float.infinity
    for sx in [Float(-1), 1] { for sy in [Float(-1), 1] { for sz in [Float(-1), 1] {
      let w4 = o.transform * SIMD4(sx * o.size.x / 2, sy * o.size.y / 2, sz * o.size.z / 2, 1), w = SIMD3(w4.x, w4.y, w4.z)
      let l = detectorWallLocal(w, wall: wall)
      lo = simd_min(lo, l); hi = simd_max(hi, l); plane = min(plane, abs(simd_dot(w - centre, normal)))
    } } }
    guard plane <= DetectorC4.screenWallM else { continue }
    let tv = CGRect(x: CGFloat(lo.x), y: CGFloat(lo.y), width: CGFloat(hi.x - lo.x), height: CGFloat(hi.y - lo.y))
    if tv.contains(CGPoint(x: rect.midX, y: rect.midY)) || detectorIoU(rect, tv) >= CGFloat(DetectorC4.screenIoU)
      || detectorC4RectGap(rect, tv) <= DetectorC4.screenMarginM { return true }
  }
  return false
}
func detectorC4RectGap(_ a: CGRect, _ b: CGRect) -> Float {
  let dx = max(0, abs(a.midX - b.midX) - (a.width + b.width) / 2), dy = max(0, abs(a.midY - b.midY) - (a.height + b.height) / 2)
  return Float(hypot(dx, dy))
}
/// M5 and M6 (rev 2.1), after M1-M3: one kept mirror per location, and only kept mirrors (an M1 pass or tier low) suppress a reflection
/// (`decor.wall_art` and wall-anchored air conditioners on the same wall; never chandeliers, which have no wall-local position).
func detectorC4MirrorRules(_ v: inout DetectorC4Verdict, key: String, cluster: DetectorCluster, hit: SurfaceHit, box: CGRect?,
                           mirrors: inout [(wall: UUID, box: CGRect)]) {
  guard hit.kind == .wall, let wall = hit.surfaceId, let box else { return }
  if key == detectorMirrorKey {
    guard v.reject == nil else { return }
    if mirrors.contains(where: { $0.wall == wall && detectorC4RectGap($0.box, box) <= DetectorC4.mirrorGapM }) { v.reject = "duplicate"; v.gates["M5"] = "fail" }
    else { mirrors.append((wall, box)); v.gates["M5"] = "pass" }
  } else if key == detectorReflectionKey || key == "climate.air_conditioner" {
    guard v.reject == nil else { return }
    if mirrors.contains(where: { $0.wall == wall && $0.box.contains(CGPoint(x: CGFloat(hit.local.x), y: CGFloat(hit.local.y))) }) { v.reject = "reflection"; v.gates["M6"] = "fail" }
    else if !mirrors.isEmpty { v.gates["M6"] = "pass" }
  }
}

/// Closest approach of two rays: the midpoint, the gap and the angle; nil when parallel or when the closest points lie behind an origin.
func detectorC4RayMeet(_ a: DetectorC4View, _ b: DetectorC4View) -> (point: SIMD3<Float>, gap: Float, angleDeg: Float)? {
  guard simd_length(a.ray) > 0, simd_length(b.ray) > 0 else { return nil }
  let d1 = simd_normalize(a.ray), d2 = simd_normalize(b.ray), w = a.cam - b.cam
  let bb = simd_dot(d1, d2), d = simd_dot(d1, w), e = simd_dot(d2, w), denom = 1 - bb * bb
  guard abs(denom) > 1e-4 else { return nil }
  let s = (bb * e - d) / denom, t = (e - bb * d) / denom
  guard s > 0, t > 0, s.isFinite, t.isFinite else { return nil }
  let p1 = a.cam + d1 * s, p2 = b.cam + d2 * t
  return ((p1 + p2) / 2, simd_distance(p1, p2), detectorC4AngleDeg(d1, d2))
}
/// L2: whether two same-key ceiling clusters may merge: `allow` (each has >= 2 views, the best ray pair meets within 0.35 m at >= 15 degrees,
/// between floor + 1.2 m and the local ceiling), `deny` (both located and > 0.6 m apart, or no pair qualifies) or `undecidable` (too few views).
func detectorC4CeilingMerge(_ a: DetectorCluster, _ b: DetectorCluster, ctx: DetectorC4Context) -> (state: String, point: SIMD3<Float>?) {
  let sa = a.c4.summary, sb = b.c4.summary
  if let pa = sa.point, let pb = sb.point, simd_distance(pa, pb) > DetectorC4.mergeApartM { return ("deny", nil) }
  guard a.c4.views.count >= 2, b.c4.views.count >= 2 else { return ("undecidable", nil) }
  for va in a.c4.views { for vb in b.c4.views {
    guard let m = detectorC4RayMeet(va, vb), m.gap <= DetectorC4.mergeMeetM, m.angleDeg >= DetectorC4.mergeAngleDeg else { continue }
    if m.point.y >= ctx.floor + DetectorC4.mergeAboveFloorM, m.point.y <= detectorC4NearestWall(m.point, ctx: ctx).top { return ("allow", m.point) }
  } }
  return ("deny", nil)
}

/// The C4 verdict of one cluster against the frozen live room. `excluded` holds the absorbed indices (they are not neighbours).
/// `hit` is the cluster's live surface hit (a wall hit for wall clusters). `rejectedMirrors` (rev 2.4): mirror clusters rejected by M1-M3 (never an M5 duplicate).
/// `keptMirrors` (rev 2.4): the indices of the mirror clusters that survived M1-M3 and M5 AND whose M1 gate is `pass`; only those can conflict an AC (A3).
func detectorC4Verdict(index: Int, clusters: [DetectorCluster], excluded: Set<Int>, hit: SurfaceHit, ctx: DetectorC4Context,
                       keptMirrors: Set<Int> = [], rejectedMirrors: Set<Int> = []) -> DetectorC4Verdict {
  let cluster = clusters[index]
  var v = DetectorC4Verdict()
  let key = cluster.entry.key ?? "", s = cluster.c4.summary, p = cluster.position, size = cluster.size
  func reject(_ r: String) { if v.reject == nil { v.reject = r } }
  func demote(_ r: String) { if !v.tierReasons.contains(r) { v.tierReasons.append(r) } }
  if key == detectorMirrorKey, hit.kind == .wall, let wall = detectorLiveWall(hit, liveWalls: ctx.walls) {
    // M1 reflection evidence.
    let m1: String
    if s.obs < DetectorC4.minObs || s.views < DetectorC4.minViews || s.roiSamples < DetectorC4.minRoiSamples { m1 = "undecidable" }
    else {
      let behind = Float(s.roiBehind) / Float(s.roiSamples), image = s.roiBehind > 0 ? Float(s.roiImage) / Float(s.roiBehind) : 0
      m1 = behind >= DetectorC4.behindShare && image >= DetectorC4.imageShare ? "pass" : "fail"
    }
    v.gates["M1"] = m1
    // M3 screen.
    let rect = CGRect(x: CGFloat(hit.local.x - size.x / 2), y: CGFloat(hit.local.y - size.y / 2), width: CGFloat(size.x), height: CGFloat(size.y))
    let screen = detectorC4ScreenOverlap(rect: rect, wall: wall, objects: ctx.objects)
    v.gates["M3"] = screen ? "fail" : "pass"
    if screen { reject("screen") }
    // M2 storage overlap: only an M1 pass keeps a mirrored wardrobe.
    let front = s.nearPts >= DetectorC4.minNearPoints && Float(s.front) / Float(s.nearPts) >= DetectorC4.frontShare
    let overlap = detectorC4StorageOverlap(p, normal: hit.normal, objects: ctx.objects) || front
    v.gates["M2"] = overlap ? "fail" : (s.nearPts >= DetectorC4.minNearPoints ? "pass" : "undecidable")
    // Rev 2.3: `glassFront` only when M1 FAILS; with M1 undecidable (no ROI evidence) the mark is demoted, never rejected.
    if overlap { if m1 == "fail" { reject("glassFront") } else { demote("storageOverlap") } }
    if v.reject == nil, m1 == "fail" { demote("noReflection") }
  } else if key == detectorMirrorKey {
    // Rev 2.4: a mirror that is not on a live wall (a floor-standing reading) has no M1 evidence at all; it is shown only as tier low, `noWall`.
    v.gates["M1"] = "undecidable"
    demote("noWall")
  } else if DetectorC4.lightKeys.contains(key), cluster.surface == "ceiling" {
    let local = detectorC4NearestWall(p, ctx: ctx), ceilingLocal = local.top.isFinite ? local.top : ctx.ceiling
    // L1 wall-top fixture: near a wall AND next to a wall-anchored AC or curtain whose top reaches the local ceiling.
    if local.distance <= DetectorC4.nearWallM {
      let neighbour = clusters.indices.contains { j in
        let o = clusters[j]
        guard j != index, !excluded.contains(j), o.surface == "wall", o.n >= 3, o.entry.key == "climate.air_conditioner" || o.entry.key == "textiles.curtain" else { return false }
        let q = o.position
        return q.y + o.size.y / 2 >= detectorC4NearestWall(q, ctx: ctx).top - DetectorC4.fixtureTopM && hypot(q.x - p.x, q.z - p.z) <= DetectorC4.fixtureReachM
      }
      v.gates["L1"] = "fail"
      // Rev 2.2: a single-scan geometry threshold [1-scan] demotes (tier low), it never rejects.
      demote(neighbour ? "wallFixture" : "nearWall")
    } else { v.gates["L1"] = "pass" }
    // L3 evidence. The depth point (not the plane hit) decides `tooLow` and `plantConflict`.
    if key == "lighting.chandelier" {
      v.gates["L3n"] = cluster.n >= DetectorC4.chandelierMinN ? "pass" : "fail"
      if cluster.n < DetectorC4.chandelierMinN { demote("fewObservations") }
    }
    if let point = s.point, s.obs >= DetectorC4.minObs {
      let low = point.y < detectorC4NearestWall(point, ctx: ctx).top - DetectorC4.tooLowBelowCeilingM
      v.gates["L3tooLow"] = low ? "fail" : "pass"
      if low { reject("tooLow") }
      let plant = clusters.indices.contains { j in
        let o = clusters[j]
        guard !excluded.contains(j), o.entry.key == "decor.plant", o.surface == "floor", o.n >= 3 else { return false }
        let q = o.position
        return hypot(q.x - point.x, q.z - point.z) <= DetectorC4.plantReachM && q.y + o.size.y >= point.y - 0.1
      }
      v.gates["L3plant"] = plant ? "fail" : "pass"
      if plant { demote("plantConflict") }
    } else { v.gates["L3tooLow"] = "undecidable"; v.gates["L3plant"] = "undecidable" }
    detectorC4ReflectionRule(&v, summary: s, ctx: ctx)
    // Relabel by the ceiling gap (logged only).
    if s.depthOk >= DetectorC4.gapMinObs, let top = s.topY {
      let gap = ceilingLocal - top, extent = s.size ?? max(size.x, size.y)
      v.gates["L4gap"] = "pass"
      if gap < DetectorC4.flushGapM {
        if extent <= DetectorC4.spotSizeM { v.relabel = "lighting.spotlight" }
        else if (cluster.cls == "chandelier" || cluster.cls == "pendant_light") && cluster.n >= DetectorC4.chandelierMinN { demote("flushReading") }
        else { v.relabel = "lighting.ceiling" }
      } else { v.relabel = "lighting.chandelier" }
      if v.relabel == key { v.relabel = nil }
    } else { v.gates["L4gap"] = "undecidable"; demote("unlocated") }
  } else if key == DetectorC4.trackKey, cluster.surface == "ceiling" {
    // Rev 2.5: a track light has L6 only (no L1-L4: the track is a long fixture, not a point light).
    detectorC4ReflectionRule(&v, summary: s, ctx: ctx)
  } else if DetectorC4.sizeClasses.contains(cluster.cls), cluster.surface == "floor" {
    // Rev 2.5 L7: a vacuum cleaner or robot of an impossible size is a mislabelled object; tier low (hidden by default), never a reject.
    let bad = size.y > DetectorC4.vacuumMaxHeightM || (cluster.cls == "robot_vacuum" && size.x > DetectorC4.robotMaxWidthM)
    v.gates["L7"] = bad ? "fail" : "pass"
    if bad { demote("implausibleSize") }
  } else if key == "climate.air_conditioner", cluster.surface == "wall", hit.kind == .wall {
    v.gates["A1"] = cluster.n >= DetectorC4.acMinN ? "pass" : "fail"
    if cluster.n < DetectorC4.acMinN { demote("fewObservations") }
    // A2: depth evidence from >= 3 views, spread >= 20 degrees and residual within twice the limit.
    if s.obs == 0 { v.gates["A2"] = "undecidable" }
    else {
      let limit = max(DetectorC4.acResidualBase, DetectorC4.acResidualShare * (s.depthM ?? 0))
      let ok = s.views >= DetectorC4.acMinViews && s.spreadDeg >= DetectorC4.acSpreadDeg && (s.residual.map { $0 <= 2 * limit } ?? false)
      v.gates["A2"] = ok ? "pass" : "fail"
      if !ok { demote("unverified") }
    }
    // A3: a mirror or picture frame on the same wall within 0.5 m with at least as many observations. Rev 2.4: a picture frame is not glass when it is a screen
    // overlap (the television read as a painting) or coincides (IoU >= 0.5) with a mirror cluster C4 rejected (the same false object, e.g. a cabinet front).
    let rect = CGRect(x: CGFloat(hit.local.x - size.x / 2), y: CGFloat(hit.local.y - size.y / 2), width: CGFloat(size.x), height: CGFloat(size.y))
    let glass = clusters.indices.contains { j in
      let o = clusters[j]
      guard j != index, !excluded.contains(j), (o.cls == "mirror" && keptMirrors.contains(j)) || o.cls == "painting_frame", o.surface == "wall", o.n >= cluster.n,
        let other = detectorSurfaceHit(surface: o.surface, surfaceId: o.surfaceId, position: o.position, liveWalls: ctx.walls), other.surfaceId == hit.surfaceId else { return false }
      let r = CGRect(x: CGFloat(other.local.x - o.size.x / 2), y: CGFloat(other.local.y - o.size.y / 2), width: CGFloat(o.size.x), height: CGFloat(o.size.y))
      guard detectorC4RectGap(rect, r) <= DetectorC4.mirrorGapM else { return false }
      if o.cls == "painting_frame" {
        if let otherWall = detectorLiveWall(other, liveWalls: ctx.walls), detectorC4ScreenOverlap(rect: r, wall: otherWall, objects: ctx.objects) { return false }
        let twin = rejectedMirrors.contains { k in
          let m = clusters[k]
          guard !excluded.contains(k), m.surface == "wall", let mh = detectorSurfaceHit(surface: m.surface, surfaceId: m.surfaceId, position: m.position, liveWalls: ctx.walls),
            mh.surfaceId == other.surfaceId else { return false }
          let mr = CGRect(x: CGFloat(mh.local.x - m.size.x / 2), y: CGFloat(mh.local.y - m.size.y / 2), width: CGFloat(m.size.x), height: CGFloat(m.size.y))
          return detectorIoU(r, mr) >= CGFloat(DetectorC4.paintingTwinIoU)
        }
        if twin { return false }
      }
      return true
    }
    v.gates["A3"] = glass ? "fail" : "pass"
    if glass { reject("glassConflict") }
    // A4: mounted lower than 1.6 m above the floor.
    v.gates["A4"] = p.y - ctx.floor < DetectorC4.acMountM ? "fail" : "pass"
    if p.y - ctx.floor < DetectorC4.acMountM { demote("lowMount") }
  }
  return v
}

/// The footprint the L6 test uses: the live floor polygon when the context has one, else the wall centre lines when at least 3 usable walls close a room (a single
/// wall or an open pair is no footprint: every point would be "outside").
func detectorC4Footprint(_ ctx: DetectorC4Context) -> [PlacementEdge]? {
  if !ctx.footprint.isEmpty { return ctx.footprint }
  let usable = ctx.walls.filter { $0.isFinite && $0.width > 0 && $0.height > 0 }
  guard usable.count >= DetectorC4.footprintMinWalls else { return nil }
  return PlacementRoom(walls: usable).edges
}
/// Rev 2.5 L6 (spotlight reflections in glass and mirrors): LiDAR returns the glass, so most reflections still land inside the room; the ones whose depth point lies
/// outside the footprint (the depth shadow logs them as `outside` / `beyondWall`; both are one reject here) are the reflection of a light that is not in this room.
/// `undecidable` without a located point (>= 3 observations) or a closed footprint. Horizontal only: the point is tested in x and z.
func detectorC4ReflectionRule(_ v: inout DetectorC4Verdict, summary s: DetectorC4Summary, ctx: DetectorC4Context) {
  guard let point = s.point, s.obs >= DetectorC4.minObs, let edges = detectorC4Footprint(ctx) else { v.gates["L6"] = "undecidable"; return }
  let xz = SIMD2(point.x, point.z)
  let outside = !placementPolygonContains(xz, edges: edges) && placementPolygonEdgeDistance(xz, edges: edges) > DetectorC4.reflectionMarginM
  v.gates["L6"] = outside ? "fail" : "pass"
  if outside, v.reject == nil { v.reject = "reflection" }
}

/// `clusters[].c4`: the evidence summary and the would-be verdict of a cluster with n >= 3 and a C4 key; nil otherwise.
func detectorC4Row(_ cluster: DetectorCluster, verdict: DetectorC4Verdict?) -> [String: Any]? {
  guard cluster.n >= 3, let key = cluster.entry.key, DetectorC4.keys.contains(key) || DetectorC4.sizeClasses.contains(cluster.cls) else { return nil }
  var row: [String: Any] = [:]
  let ev = cluster.c4.summary
  if ev.obs + ev.vetoed > 0 { row["ev"] = ev.json }
  if let verdict { row["would"] = verdict.json }
  return row.isEmpty ? nil : row
}

/// Rev 2.5 "Hangisi?" groups. Pairs among the `eligible` clusters (the marks that stay): L5, a ceiling chandelier and a ceiling fan (each n >= 3) whose footprints overlap
/// (IoU >= 0.5) or whose centres lie within 0.4 m; the chandelier is the default unless the fan has at least twice its observations. L7b, a `vacuum_cleaner` / `robot_vacuum`
/// floor box that L7 finds implausibly tall and a `decor.plant` floor cluster (n >= 3) whose centre lies within 0.8 m or whose footprint overlaps; the plant is the default.
/// Pairs join into groups (connected components); the group id is `cg-` and the sorted first 8 characters of the members' cluster ids. A member is `preferred` when it wins
/// every pair it is in. Nothing is rejected: all members keep their reason and tier.
/// Rev 2.6 (L8) "Hangisi?" from the second-choice class. Per eligible cluster not in a rev 2.5 group: the first alternative (most frequent) whose mean score is >= `altMinRatio` x the
/// cluster's mean and >= `altFloor`, and which forms a confusable pair with the cluster's class. Default: the cluster's own class unless the alternative's mean >= `altDefaultRatio` x the
/// top's mean; rules that decide better: a hood / air-conditioner pair with no cooking appliance within `hoodCookReachM` and a wall box more than `hoodMountM` above the floor defaults to
/// the air conditioner (`hoodNoCooktop`); a mirror / television pair with an overlapping RoomPlan television defaults to the television (`tvOverlap`). Nothing is rejected; the group id is `ca-` + first 8 of the cluster id.
func detectorC4AltConflicts(_ clusters: [DetectorCluster], eligible: [Int], ctx: DetectorC4Context) -> [Int: RoomMarkConflict] {
  var result: [Int: RoomMarkConflict] = [:]
  for i in eligible {
    let c = clusters[i]
    guard let mean = c.meanScore, mean.isFinite,
      let alt = c.alternatives.first(where: { DetectorC4.isConfusable(c.cls, $0.cls) && $0.meanScore >= max(DetectorC4.altFloor, DetectorC4.altMinRatio * mean) }) else { continue }
    var altWins = alt.meanScore >= DetectorC4.altDefaultRatio * mean, decidedBy = "ratio"
    let pair = Set([c.cls, alt.cls])
    if pair == ["air_conditioner", "range_hood"] {
      let cooking = ctx.objects.contains { DetectorC4.cookingCategories.contains($0.category) && hypot($0.centre.x - c.position.x, $0.centre.z - c.position.z) <= DetectorC4.hoodCookReachM }
      if !cooking, c.surface == "wall", c.position.y - ctx.floor > DetectorC4.hoodMountM { altWins = alt.cls == "air_conditioner"; decidedBy = "hoodNoCooktop" }
    } else if pair == ["mirror", "television"], detectorRoomPlanOverlap(c.position, objects: ctx.objects.filter { $0.category == "television" }) != nil {
      altWins = alt.cls == "television"; decidedBy = "tvOverlap"
    }
    result[i] = RoomMarkConflict(rule: "confusablePair", group: "ca-" + String(c.clusterId.prefix(8)), preferred: !altWins,
      alternatives: [RoomMarkConflict.Alternative(key: alt.key, cls: alt.cls, clusterId: nil, n: alt.n, meanScore: alt.meanScore)],
      source: "alt", defaultCls: altWins ? alt.cls : c.cls, decidedBy: decidedBy)
  }
  return result
}
func detectorC4Conflicts(_ clusters: [DetectorCluster], eligible: [Int]) -> [Int: RoomMarkConflict] {
  func rect(_ c: DetectorCluster) -> CGRect {
    let f = detectorFootprint(c)
    return CGRect(x: CGFloat(c.position.x - f.x / 2), y: CGFloat(c.position.z - f.y / 2), width: CGFloat(f.x), height: CGFloat(f.y))
  }
  var pairs: [(a: Int, b: Int, rule: String, winner: Int)] = []   // winner: the default of the pair
  for a in eligible { for b in eligible where a < b {
    let ca = clusters[a], cb = clusters[b]
    let centre = hypot(ca.position.x - cb.position.x, ca.position.z - cb.position.z)
    for (x, y) in [(a, b), (b, a)] {
      let cx = clusters[x], cy = clusters[y]
      if cx.entry.key == "lighting.chandelier", cy.entry.key == DetectorC4.fanKey, cx.surface == "ceiling", cy.surface == "ceiling", cx.n >= 3, cy.n >= 3,
        centre <= DetectorC4.twinCentreM || detectorIoU(rect(cx), rect(cy)) >= CGFloat(DetectorC4.twinIoU) {
        pairs.append((a, b, "fanChandelierTwin", cy.n >= DetectorC4.fanDominance * cx.n ? y : x))
      }
      if DetectorC4.sizeClasses.contains(cx.cls), cy.entry.key == "decor.plant", cx.surface == "floor", cy.surface == "floor", cy.n >= 3, cx.size.y > DetectorC4.vacuumMaxHeightM,
        centre <= DetectorC4.plantReachConflictM || detectorIoU(rect(cx), rect(cy)) > 0 {
        pairs.append((a, b, "vacuumPlant", y))
      }
    }
  } }
  var parent: [Int: Int] = [:]
  func root(_ i: Int) -> Int { var i = i; while let p = parent[i], p != i { i = p }; return i }
  for p in pairs { parent[p.a] = parent[p.a] ?? p.a; parent[p.b] = parent[p.b] ?? p.b; parent[root(p.b)] = root(p.a) }
  var result: [Int: RoomMarkConflict] = [:]
  let members = Dictionary(grouping: parent.keys, by: { root($0) })
  for (_, group) in members {
    let id = "cg-" + group.map { String(clusters[$0].clusterId.prefix(8)) }.sorted().joined(separator: "-")
    for i in group {
      let mine = pairs.filter { $0.a == i || $0.b == i }
      let alternatives = group.filter { $0 != i }.sorted().map { j in
        RoomMarkConflict.Alternative(key: clusters[j].entry.key ?? "", cls: clusters[j].cls, clusterId: clusters[j].clusterId, n: clusters[j].n)
      }
      result[i] = RoomMarkConflict(rule: mine[0].rule, group: id, preferred: mine.allSatisfy { $0.winner == i }, alternatives: alternatives)
    }
  }
  return result
}
