import CoreGraphics
import Foundation
import simd

// M9-1f B2 surface lane. SURFACE-first classes (cushion, table lamp, small appliance, ...) never fuse to a wall/floor/ceiling hit, so they
// have no cluster and no mark. This lane counts them from the depth at the box centre and publishes boxes for MATCH-grade thumbnails.
// Pure (no ARKit / RoomPlan / UIKit) so the host runner tests it. It owns its own accumulator: `DetectorCluster`, marks, C4, the 60 limit,
// key limits, A1c tiers and `detectorDepthCandidateAllowed` are untouched, and nothing here is ever a placement.

/// Per-class cap on the items one scan lists (owner Q4 b: the misplaced classes are listed until CV2-22 remaps their keys).
/// Mirrored by `DETECTOR_SURFACE_LANE_CLASSES` in `detectorClasses.ts` and `tools/m9-replay` (parity tests).
let detectorSurfaceLaneClasses: [String: Int] = [
  "decoration": 6, "cushion": 6, "table_lamp": 4, "small_appliance": 3, "microwave": 1, "hob": 1,
  "trash_can": 2, "box": 3, "security_camera": 2, "smoke_detector": 2,
]
let detectorSurfaceClassLimitDefault = 4
/// Classes whose count-only entry shows no number (too noisy): the row only.
let detectorSurfaceNoCountClasses: Set<String> = ["decoration", "box"]
/// Per scan: at most this many class rows (owner Q3).
let detectorSurfaceRowLimit = 12
let detectorSurfaceFuseRadius: Float = 0.20
let detectorSurfaceMergeRadius: Float = 0.30
let detectorSurfaceMinObservations = 3
let detectorSurfaceMaxClusters = 200
let detectorSurfaceMaxPoints = 30
let detectorSurfacePeakFrames = 5
let detectorSurfaceMaxBoxes = 40
let detectorSurfaceCostBudgetMs = 1.5

func detectorSurfaceClassLimit(_ cls: String) -> Int { detectorSurfaceLaneClasses[cls] ?? detectorSurfaceClassLimitDefault }
/// Allowlisted, a resolved SURFACE-first key, neither a RoomPlan duplicate nor label-only: anything else is a normal mark path or nothing.
func detectorSurfaceLaneAllows(cls: String, entry: RoomDetectorClass?) -> Bool {
  guard detectorSurfaceLaneClasses[cls] != nil, let entry, let key = entry.key, !entry.roomPlanDuplicate,
    !detectorLabelOnlyKeys.contains(key), entry.anchors.first == "SURFACE" else { return false }
  return true
}

/// One lane detection of one frame: the sensor-normalised box and the upright size at 1 m (scaled by the measured depth).
struct DetectorSurfaceDetection {
  let cls: String
  let entry: RoomDetectorClass
  let score: Float
  let rect: CGRect
  let sizeAtUnit: SIMD2<Float>
}
struct DetectorSurfaceFrame {
  let camera: RoomCropCamera
  let raw: RoomDepthMap?
  let smoothed: RoomDepthMap?
  let detections: [DetectorSurfaceDetection]
  /// Thermal serious or critical: the lane skips the frame (and counts it), like the depth shadow.
  let hot: Bool
}

struct DetectorSurfaceCluster {
  /// A UUID minted at the first fuse and never changed; the merged cluster keeps its best member's id.
  let id: String
  let cls: String
  let entry: RoomDetectorClass
  var n = 0
  var maxScore: Float = 0
  var points: [SIMD3<Float>] = []
  var sizes: [SIMD2<Float>] = []
  /// Median of `points` / `sizes`, refreshed on every add (the fuse reads them for every detection of the class).
  var centre = SIMD3<Float>.zero
  var size = SIMD2<Float>.zero
  var rank: Float { maxScore * Float(min(n, 10)) }
  mutating func add(point: SIMD3<Float>, size newSize: SIMD2<Float>, score: Float) {
    n += 1; maxScore = max(maxScore, score)
    points.append(point); sizes.append(newSize)
    if points.count > detectorSurfaceMaxPoints { points.removeFirst(); sizes.removeFirst() }
    centre = SIMD3(Self.median(points.map(\.x)), Self.median(points.map(\.y)), Self.median(points.map(\.z)))
    size = SIMD2(Self.median(sizes.map(\.x)), Self.median(sizes.map(\.y)))
  }
  static func median(_ values: [Float]) -> Float {
    let s = values.sorted(); return s.isEmpty ? 0 : (s[(s.count - 1) / 2] + s[s.count / 2]) / 2
  }
}

/// The best count of lane detections at threshold score seen in one frame, and in how many frames that count was reached.
struct DetectorSurfacePeak {
  var key = ""
  var count = 0
  var frames = 0
  var score: Float = 0
}

struct DetectorSurfaceLane {
  private(set) var clusters: [DetectorSurfaceCluster] = []
  private var byClass: [String: [Int]] = [:]
  private(set) var peaks: [String: DetectorSurfacePeak] = [:]
  private(set) var framesProcessed = 0, thermalSkips = 0, detectionsSeen = 0, noDepth = 0, clusterCapDropped = 0, clusterEvicted = 0
  /// `selection()` is recomputed only after a frame changed something (it sorts and merges up to 200 clusters).
  private var cachedSelection: DetectorSurfaceSelection?
  private let makeId: () -> String
  /// `makeId` is injectable so tests get deterministic ids; production uses lower-case UUIDs.
  init(makeId: @escaping () -> String = { UUID().uuidString.lowercased() }) { self.makeId = makeId }

  mutating func process(_ frame: DetectorSurfaceFrame) {
    if frame.hot { thermalSkips += 1; return }
    framesProcessed += 1
    cachedSelection = nil
    var perClass: [String: (count: Int, score: Float, key: String)] = [:]
    for d in frame.detections {
      detectionsSeen += 1
      if d.score.isFinite, d.score >= d.entry.markThreshold {
        let seen = perClass[d.cls] ?? (0, 0, d.entry.key ?? "")
        perClass[d.cls] = (seen.count + 1, max(seen.score, d.score), seen.key)
      }
      fuse(d, frame: frame)
    }
    for (cls, seen) in perClass {
      var peak = peaks[cls] ?? DetectorSurfacePeak()
      peak.key = seen.key
      if seen.count > peak.count { peak.count = seen.count; peak.frames = 1 } else if seen.count == peak.count { peak.frames += 1 }
      peak.score = max(peak.score, seen.score)
      peaks[cls] = peak
    }
  }

  /// A detection fuses only with a valid depth reading; without one it has counted toward the peak and nothing else.
  private mutating func fuse(_ d: DetectorSurfaceDetection, frame: DetectorSurfaceFrame) {
    guard d.score.isFinite, d.score >= 0.5 else { return }
    guard let point = Self.point(d, frame: frame) else { noDepth += 1; return }
    let size = point.size
    var nearest: (index: Int, distance: Float)?
    for index in byClass[d.cls] ?? [] {
      let distance = simd_distance(clusters[index].centre, point.centre)
      if nearest == nil || distance < nearest!.distance { nearest = (index, distance) }
    }
    if let nearest, nearest.distance <= detectorSurfaceFuseRadius {
      clusters[nearest.index].add(point: point.centre, size: size, score: d.score)
    } else if clusters.count < detectorSurfaceMaxClusters {
      var cluster = DetectorSurfaceCluster(id: makeId(), cls: d.cls, entry: d.entry)
      cluster.add(point: point.centre, size: size, score: d.score)
      byClass[d.cls, default: []].append(clusters.count)
      clusters.append(cluster)
    } else if let slot = evictionSlot(for: d.cls) {
      // At the cap a class with fewer clusters than the fullest class takes the lowest-ranked slot of that class, so one noisy class
      // (a sofa full of cushions) cannot starve the others.
      var cluster = DetectorSurfaceCluster(id: makeId(), cls: d.cls, entry: d.entry)
      cluster.add(point: point.centre, size: size, score: d.score)
      byClass[clusters[slot].cls]?.removeAll { $0 == slot }
      byClass[d.cls, default: []].append(slot)
      clusters[slot] = cluster
      clusterEvicted += 1
    } else { clusterCapDropped += 1 }
  }

  /// The slot to reuse for a new cluster of `cls` when all 200 are taken: the lowest-ranked cluster of the fullest other class, only
  /// while `cls` holds fewer clusters than that class (ties between classes: the lower name; ties of rank: the lower slot).
  private func evictionSlot(for cls: String) -> Int? {
    let counts = byClass.mapValues(\.count)
    guard let fullest = counts.filter({ $0.key != cls }).max(by: { $0.value != $1.value ? $0.value < $1.value : $0.key > $1.key }),
      (counts[cls] ?? 0) < fullest.value else { return nil }
    return (byClass[fullest.key] ?? []).min { clusters[$0].rank != clusters[$1].rank ? clusters[$0].rank < clusters[$1].rank : $0 < $1 }
  }

  /// The box centre: the near-mode point on the box (raw depth, else smoothed) plus half the estimated depth along the view ray.
  /// Depth is 0.8 x the measured width, clamped 0.05-0.6 m. nil without a valid depth statistic.
  static func point(_ d: DetectorSurfaceDetection, frame: DetectorSurfaceFrame) -> (centre: SIMD3<Float>, size: SIMD2<Float>)? {
    var depth: Float?
    if let raw = frame.raw {
      let stat = roomDepthStat(raw, box: d.rect, keepNear: false)
      if stat.ok { depth = stat.d }
    }
    if depth == nil, let smoothed = frame.smoothed {
      let stat = roomDepthStat(smoothed, box: d.rect, keepNear: false)
      if stat.ok { depth = stat.d }
    }
    guard let depth, depth.isFinite, depth > 0 else { return nil }
    let camera = frame.camera
    let u = Float(d.rect.midX) * camera.resolution.x, v = Float(d.rect.midY) * camera.resolution.y
    let near = roomDepthBackProject(u: u, v: v, depth: depth, intrinsics: camera.intrinsics, cameraTransform: camera.transform)
    let size = SIMD2(d.sizeAtUnit.x * depth, d.sizeAtUnit.y * depth)
    let ray = near - camera.position
    let length = simd_length(ray)
    guard length.isFinite, length > 1e-4, size.x.isFinite, size.y.isFinite, size.x > 0, size.y > 0 else { return nil }
    let half = min(0.6, max(0.05, 0.8 * size.x)) / 2
    let centre = near + ray / length * half
    guard (0..<3).allSatisfy({ centre[$0].isFinite }) else { return nil }
    return (centre, size)
  }
}

// MARK: - Snapshot: eligibility, merge, caps

struct DetectorSurfaceItem {
  let id: String
  let score: Float
  let observations: Int
  let size: SIMD2<Float>
  /// The crop box and, as the internal `world` x/z of `json`, the input of `detectorSurfaceRoomLocal`; never in the scan result.
  let centre: SIMD3<Float>
  let rank: Float
}
struct DetectorSurfaceSuggestion {
  let cls: String
  let key: String
  let count: Int
  let approx: Bool
  let score: Float
  let items: [DetectorSurfaceItem]
  /// The snapshot row. Each item carries an INTERNAL session-frame `world` [x, z] that never reaches the scan result: the host passes every
  /// row through `detectorSurfaceRoomLocal`, which strips it and (when the room frame is known) adds the room-local `at`.
  var json: [String: Any] {
    var row: [String: Any] = ["cls": cls, "key": key, "count": count, "approx": approx, "score": score]
    row["items"] = items.map { ["id": $0.id, "score": $0.score, "observations": $0.observations, "size": [$0.size.x, $0.size.y], "world": [$0.centre.x, $0.centre.z]] as [String: Any] }
    return row
  }
}

// MARK: - Room-local position (M9-1f rev 3)

/// The room frame `normalizeCapture` (JS) builds from the scan: the largest floor polygon, rotated by its longest undirected edge
/// (ties: the smaller angle) and shifted so the polygon's minimum is the origin. Mirrored exactly so a lane item lands where the review plan
/// draws it; `RoomLocalFrameTests` in RoomSurfaceLaneTests and `captureSurfaceLane.test.ts` pin the same numbers.
struct DetectorRoomFrame {
  let cos: Double, sin: Double, minX: Double, minZ: Double
  private static func number(_ value: Any?) -> Double? { (value as? NSNumber).map { $0.doubleValue }.flatMap { $0.isFinite ? $0 : nil } }
  init?(floors: Any?) {
    guard let floors = floors as? [[String: Any]] else { return nil }
    var best: (corners: [(x: Double, z: Double)], area: Double)?
    for floor in floors {
      guard let m = (floor["transform"] as? [Any])?.map({ Self.number($0) }), m.count == 16, m.allSatisfy({ $0 != nil }),
        let corners = floor["polygonCorners"] as? [[String: Any]] else { return nil }
      let m16 = m.map { $0! }
      var points: [(x: Double, z: Double)] = []
      for corner in corners {
        guard let x = Self.number(corner["x"]), let y = Self.number(corner["y"]), let z = Self.number(corner["z"]) else { return nil }
        points.append((m16[0] * x + m16[4] * y + m16[8] * z + m16[12], m16[2] * x + m16[6] * y + m16[10] * z + m16[14]))
      }
      var twice = 0.0
      for i in points.indices { let a = points[i], b = points[(i + 1) % points.count]; twice += a.x * b.z - b.x * a.z }
      let area = abs(twice) / 2
      if best == nil || area > best!.area { best = (points, area) }
    }
    guard let corners = best?.corners, corners.count >= 3 else { return nil }
    var edges: [(length: Double, angle: Double)] = []
    for i in corners.indices {
      let p = corners[i], q = corners[(i + 1) % corners.count]
      var dx = q.x - p.x, dz = q.z - p.z
      if dx < 0 || (abs(dx) < 1e-12 && dz < 0) { dx = -dx; dz = -dz }
      edges.append((hypot(dx, dz), atan2(dz, dx)))
    }
    edges.sort { $0.length != $1.length ? $0.length > $1.length : $0.angle < $1.angle }
    let rotation = edges[0].angle
    let c = Foundation.cos(rotation), s = Foundation.sin(rotation)
    let rotated = corners.map { (x: $0.x * c + $0.z * s, z: -$0.x * s + $0.z * c) }
    cos = c; sin = s; minX = rotated.map(\.x).min()!; minZ = rotated.map(\.z).min()!
  }
  func local(x: Double, z: Double) -> (x: Double, z: Double) { (x * cos + z * sin - minX, -x * sin + z * cos - minZ) }
}

/// The scan-result form of the lane rows: the internal session-frame `world` of every item is removed and, when `floors` give a room frame,
/// replaced by `at` [x, z] in room-local metres rounded to the centimetre (the review plan's frame; no height, no session or absolute
/// coordinate). An item without a usable position simply has no `at` (the row stays).
func detectorSurfaceRoomLocal(_ rows: [[String: Any]], floors: Any?) -> [[String: Any]] {
  let frame = DetectorRoomFrame(floors: floors)
  return rows.map { row in
    var row = row
    row["items"] = (row["items"] as? [[String: Any]])?.map { item in
      var item = item
      let world = (item.removeValue(forKey: "world") as? [Any])?.compactMap { ($0 as? NSNumber)?.doubleValue }
      if let frame, let world, world.count == 2, world.allSatisfy(\.isFinite) {
        let p = frame.local(x: world[0], z: world[1])
        let cm = { (v: Double) in (v * 100).rounded() / 100 }
        if p.x.isFinite, p.z.isFinite, abs(p.x) < 1000, abs(p.z) < 1000 { item["at"] = [cm(p.x), cm(p.z)] }
      }
      return item
    }
    return row
  }
}
struct DetectorSurfaceSelection {
  let suggestions: [DetectorSurfaceSuggestion]
  /// Per lane cluster, in `clusters` order: observations | score | classLimit | rowLimit | merged | eligible.
  let reasons: [String]
  let mergedInto: [String?]
}

func detectorSurfaceSelect(_ clusters: [DetectorSurfaceCluster], peaks: [String: DetectorSurfacePeak], rowLimit: Int = detectorSurfaceRowLimit) -> DetectorSurfaceSelection {
  var reasons = [String](repeating: "observations", count: clusters.count)
  var mergedInto = [String?](repeating: nil, count: clusters.count)
  var candidates: [Int] = []
  for (i, c) in clusters.enumerated() {
    if c.n < detectorSurfaceMinObservations { reasons[i] = "observations" }
    else if c.maxScore < c.entry.markThreshold { reasons[i] = "score" }
    else { reasons[i] = "eligible"; candidates.append(i) }
  }
  // Rank order (ties to the lower index): the best member of a group leads it and its id survives, whatever the input order.
  candidates.sort { clusters[$0].rank > clusters[$1].rank || (clusters[$0].rank == clusters[$1].rank && $0 < $1) }
  struct Lead { var index: Int; var n: Int; var score: Float }
  var leads: [Lead] = []
  var absorbed = Set<Int>()
  for (position, i) in candidates.enumerated() where !absorbed.contains(i) {
    var lead = Lead(index: i, n: clusters[i].n, score: clusters[i].maxScore)
    for j in candidates[(position + 1)...] where !absorbed.contains(j) && clusters[j].cls == clusters[i].cls
      && simd_distance(clusters[i].centre, clusters[j].centre) <= detectorSurfaceMergeRadius {
      absorbed.insert(j); reasons[j] = "merged"; mergedInto[j] = clusters[i].id
      lead.n += clusters[j].n; lead.score = max(lead.score, clusters[j].maxScore)
    }
    leads.append(lead)
  }
  // Class limits, best first inside the class.
  var kept: [String: [DetectorSurfaceItem]] = [:]
  for lead in leads {
    let c = clusters[lead.index]
    if kept[c.cls, default: []].count >= detectorSurfaceClassLimit(c.cls) { reasons[lead.index] = "classLimit"; continue }
    kept[c.cls, default: []].append(DetectorSurfaceItem(id: c.id, score: lead.score, observations: lead.n, size: c.size, centre: c.centre,
      rank: lead.score * Float(min(lead.n, 10))))
  }
  // Row limit: classes by their best item, then the count-only classes; the first 12 rows survive.
  var rows: [DetectorSurfaceSuggestion] = []
  let ranked = kept.sorted { a, b in
    let ra = a.value.first!.rank, rb = b.value.first!.rank
    return ra != rb ? ra > rb : a.key < b.key
  }
  for (cls, items) in ranked {
    guard let key = clusters.first(where: { $0.cls == cls })?.entry.key else { continue }
    rows.append(DetectorSurfaceSuggestion(cls: cls, key: key, count: items.count, approx: false, score: items[0].score, items: items))
  }
  let countOnly = peaks.filter { kept[$0.key] == nil && $0.value.count >= 1 && $0.value.frames >= detectorSurfacePeakFrames }
    .sorted { $0.value.count != $1.value.count ? $0.value.count > $1.value.count : $0.key < $1.key }
  var onlyRows: [DetectorSurfaceSuggestion] = []
  for (cls, peak) in countOnly {
    guard !peak.key.isEmpty else { continue }
    let key = peak.key
    onlyRows.append(DetectorSurfaceSuggestion(cls: cls, key: key, count: detectorSurfaceNoCountClasses.contains(cls) ? 0 : peak.count, approx: true, score: peak.score, items: []))
  }
  rows += onlyRows
  if rows.count > rowLimit {
    let dropped = Set(rows[rowLimit...].map(\.cls))
    for (i, c) in clusters.enumerated() where reasons[i] == "eligible" && dropped.contains(c.cls) { reasons[i] = "rowLimit" }
    rows = Array(rows[..<rowLimit])
  }
  return DetectorSurfaceSelection(suggestions: rows, reasons: reasons, mergedInto: mergedInto)
}

// MARK: - Raw-scan log and the result member

extension DetectorSurfaceLane {
  mutating func selection() -> DetectorSurfaceSelection {
    if let cachedSelection { return cachedSelection }
    let fresh = detectorSurfaceSelect(clusters, peaks: peaks)
    cachedSelection = fresh
    return fresh
  }
  /// Absorbed cluster id -> the lead whose id survived the 0.30 m merge (for the thumbnail hand-over at commit).
  func mergedLeads(_ selection: DetectorSurfaceSelection) -> [String: String] {
    var map: [String: String] = [:]
    for (i, c) in clusters.enumerated() { if let into = selection.mergedInto[i] { map[c.id] = into } }
    return map
  }
  /// `detector.surfaceClusters`: every lane cluster with its centre and reason, for `tools/m9-replay` and B1 tuning. Raw scan only.
  func logRows(_ selection: DetectorSurfaceSelection) -> [[String: Any]] {
    clusters.enumerated().map { i, c in
      var row: [String: Any] = ["id": c.id, "cls": c.cls, "n": c.n, "maxScore": c.maxScore, "position": [c.centre.x, c.centre.y, c.centre.z],
        "size": [c.size.x, c.size.y], "reason": selection.reasons[i]]
      if let into = selection.mergedInto[i] { row["mergedInto"] = into }
      return row
    }
  }
  func statsJSON(costMs: [String: Any]) -> [String: Any] {
    var peakRows: [String: Any] = [:]
    for (cls, p) in peaks { peakRows[cls] = ["count": p.count, "frames": p.frames, "score": p.score] as [String: Any] }
    return ["frames": framesProcessed, "thermalSkips": thermalSkips, "detections": detectionsSeen, "noDepth": noDepth, "clusters": clusters.count,
      "clusterCapDropped": clusterCapDropped, "clusterEvicted": clusterEvicted, "peaks": peakRows, "costMs": costMs]
  }
}

// MARK: - Boxes for the crop recorder

/// A kept lane cluster as a world box for MATCH-grade thumbnails (+z is its front; yaw 0, the camera frames it from any side).
struct DetectorSurfaceBox {
  let clusterId: String
  let key: String
  let center: SIMD3<Float>
  /// Width, height, depth in metres.
  let size: SIMD3<Float>
  let confidence: Float
  let observations: Int
  var transform: simd_float4x4 {
    var m = matrix_identity_float4x4
    m.columns.3 = SIMD4(center.x, center.y, center.z, 1)
    return m
  }
}
/// The cluster centre and size clamped to 0.05-1.0 m (depth 0.8 x width, like the centre estimate). nil for non-finite input.
func detectorSurfaceBox(clusterId: String, key: String, centre: SIMD3<Float>, size: SIMD2<Float>, confidence: Float, observations: Int) -> DetectorSurfaceBox? {
  guard (0..<3).allSatisfy({ centre[$0].isFinite }), size.x.isFinite, size.y.isFinite, size.x > 0, size.y > 0, confidence.isFinite else { return nil }
  func clamp(_ v: Float) -> Float { min(1.0, max(0.05, v)) }
  let w = clamp(size.x)
  return DetectorSurfaceBox(clusterId: clusterId, key: key, center: centre, size: SIMD3(w, clamp(size.y), clamp(0.8 * w)), confidence: confidence, observations: observations)
}
func detectorSurfaceBoxes(_ selection: DetectorSurfaceSelection) -> [DetectorSurfaceBox] {
  var boxes: [DetectorSurfaceBox] = []
  for row in selection.suggestions {
    for item in row.items {
      if let box = detectorSurfaceBox(clusterId: item.id, key: row.key, centre: item.centre, size: item.size, confidence: item.score, observations: item.observations) { boxes.append(box) }
    }
  }
  return Array(boxes.prefix(detectorSurfaceMaxBoxes))
}
/// Read-only latest lane boxes, separate from the GEN cluster mailbox: the detector queue offers, the crop recorder peeks.
final class DetectorSurfaceBoxMailbox: @unchecked Sendable {
  private let lock = NSLock()
  private var latest: [DetectorSurfaceBox] = []
  private var closed = false
  func offer(_ boxes: [DetectorSurfaceBox]) { lock.lock(); defer { lock.unlock() }; if !closed { latest = boxes } }
  func peek() -> [DetectorSurfaceBox] { lock.lock(); defer { lock.unlock() }; return closed ? [] : latest }
  func close() { lock.lock(); closed = true; latest = []; lock.unlock() }
}

/// The RoomPlan object whose top face carries the box (the box bottom within 0.15 m of the object's top and its centre over the footprint):
/// occlusion ignores it, so a table never hides what stands on it.
func detectorSurfaceCarrier(_ box: DetectorSurfaceBox, objects: [RoomColorObject]) -> String? {
  let bottom = box.center.y - box.size.y / 2
  var best: (id: String, gap: Float)?
  for object in objects {
    let local = object.inverse * SIMD4(box.center, 1)
    guard abs(local.x) <= object.size.x / 2 + 0.05, abs(local.z) <= object.size.z / 2 + 0.05 else { continue }
    let top = (object.transform * SIMD4(0, object.size.y / 2, 0, 1)).y
    let gap = abs(bottom - top)
    if gap <= 0.15, best == nil || gap < best!.gap { best = (object.id, gap) }
  }
  return best?.id
}

// MARK: - Recorder gates and the lane crop floor

/// Consent gates of the recorder. The lane needs OBJECT_PHOTOS only (and the flag the caller already applied); it never touches GEN.
/// `objectPhotosGen` is nil until the GEN consent is wired (M9-3): GEN is then unchanged.
struct RoomCropGates: Equatable {
  let genOff: Bool
  let laneOff: Bool
  init(genEnvOff: Bool, objectPhotos: Bool, objectPhotosGen: Bool? = nil) {
    genOff = genEnvOff || objectPhotosGen == false
    laneOff = !objectPhotos
  }
}
struct RoomCropFramePlan: Equatable {
  let match: Bool
  let gen: Bool
  let lane: Bool
  var any: Bool { match || gen || lane }
}
/// Which passes one frame runs. The early return is "no RoomPlan candidates, no GEN clusters and no lane boxes".
func roomCropFramePlan(candidates: Int, clusters: Int, laneBoxes: Int, gates: RoomCropGates) -> RoomCropFramePlan {
  let anyGen = candidates > 0 || clusters > 0
  return RoomCropFramePlan(match: candidates > 0, gen: !gates.genOff && anyGen, lane: !gates.laneOff && laneBoxes > 0)
}
enum RoomSurfaceCropLimits {
  /// The lane's smallest short side (MATCH uses 160). Between this and 160 px the crop is a thumbnail only.
  static let minShortSide: Float = 96
  static let perCluster = 3
  /// Occlusion ray sets per frame (each is 27 points per face against every live object).
  static let occlusionTests = 6
  static func thumbOnly(shortSide: Float) -> Bool { shortSide < RoomCropLimits.minShortSide }
  /// At most 3 crops per cluster: a new bin is refused once three are kept (a better crop of a kept bin still replaces it).
  /// `queued` are the bins of this cluster whose encode is still pending: they count toward the three like the kept ones.
  static func admits(kept: RoomCropBins, bin: Int, score: Float, queued: Set<Int> = []) -> Bool {
    guard kept.gain(bin: bin, score: score) != nil else { return false }
    let bins = Set(kept.entries.keys).union(queued)
    return bins.contains(bin) || bins.count < perCluster
  }
  /// Who owns which lane thumbnails at commit. A cluster in the final suggestions keeps its own; a cluster absorbed by the 0.30 m merge hands its
  /// crops (the one with most) to its surviving lead when the lead has none, so thumbnails are not lost silently. Everything else is dropped.
  static func owners(crops: [String: Int], surfaceIds: Set<String>, merged: [String: String]) -> (owners: [(liveId: String, processedId: String)], dropped: Int) {
    var owners: [(liveId: String, processedId: String)] = []
    var dropped = 0
    let ids = crops.keys.sorted().filter { (crops[$0] ?? 0) > 0 }
    for id in ids where surfaceIds.contains(id) { owners.append((id, id)) }
    let own = Set(owners.map(\.processedId))
    var best: [String: (liveId: String, count: Int)] = [:]
    for id in ids where !surfaceIds.contains(id) {
      guard let lead = merged[id], surfaceIds.contains(lead), !own.contains(lead) else { dropped += 1; continue }
      if let b = best[lead], b.count >= crops[id]! { dropped += 1; continue }
      if best[lead] != nil { dropped += 1 }
      best[lead] = (id, crops[id]!)
    }
    for lead in best.keys.sorted() { owners.append((best[lead]!.liveId, lead)) }
    return (owners, dropped)
  }
}
