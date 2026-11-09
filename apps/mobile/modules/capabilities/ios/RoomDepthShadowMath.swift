import CoreGraphics
import Foundation
import simd

// M9-1d Part B-shadow (B0 to B4): LiDAR depth observations of the non-RoomPlan classes, tracks next to the old plane clusters,
// the triangulation fallback and the mirror/glass/screen verdicts. SHADOW ONLY: everything here is computed and logged beside the
// old path; no mark, mailbox entry or placement reads it. Pure (no ARKit, RoomPlan or UIKit) so the host runner tests it.
// CON-12: a depth map exists only as `RoomDepthMap`, a copy held by the tap's FrameSample for one consumer call. Per detection only
// scalars (near-mode depth, q50, near/valid share) and the derived world point reach the log; no depth, confidence or pixel
// buffer is stored, logged or sent.

enum RoomDepth {
  /// Strided reads per detection and map: bounds the per-frame cost whatever the box size.
  static let maxSamples = 400
  /// C4: at most this many of those reads feed the ROI counters of a mirror candidate, and at most `roiCandidates` mirror candidates per frame
  /// (the best scores; the others still count as observations). Bounds the logged-only evidence to well under 1 ms per frame.
  static let roiSamples = 150
  static let roiCandidates = 4
  static let centralShare: Float = 0.6
  static let minDepth: Float = 0.3, maxDepth: Float = 8
  static let minValidShare: Float = 0.30
  static let nearPercentile: Float = 0.20
  static let nearBand: Float = 0.25
  static let minNearShare: Float = 0.15
  /// ARConfidenceLevel: 0 low, 1 medium, 2 high. Medium and up count.
  static let minConfidence: UInt8 = 1
  static let maxObservationsPerFrame = 8
  static let maxTracks = 400
  static let maxTrackPoints = 30
  static let maxViews = 16
  static let viewMoveM: Float = 0.4, viewAngleDeg: Float = 12
  static let triMinSpreadDeg: Float = 15
  static let triMinViews = 3
  static let residualBase: Float = 0.15, residualShare: Float = 0.05
  static let lowViews = 3, lowSpreadDeg: Float = 20
  static let highViews = 4, highSpreadDeg: Float = 25, highResidual: Float = 0.12, highScoreMargin: Float = 0.1
  static let minObservations = 3
  static let wallHugMargin: Float = 0.15, footprintMargin: Float = 0.05, floorCeilingMargin: Float = 0.1
  static let reflectionWallM: Float = 0.2, reflectionBehindM: Float = 0.3
  static let offWallM: Float = 0.25, tooLowBelowCeilingM: Float = 1.6, floatingM: Float = 0.3
  /// An opening only vetoes an observation that is not clearly nearer than the opening itself.
  static let openingDepthSlack: Float = 0.3
  static let maxTrackRows = 100
  static let maxDeltaSamples = 500
  static let mergeFactor: Float = 1.5
  /// A merged group's reference points span at most twice the link distance (a chain of plants 0.4 m apart never becomes one object).
  static func mergeExtent(_ key: String) -> Float { 2 * (radius[key] ?? defaultRadius) * mergeFactor }
  /// Full-box floor check: near-mode samples within this band of `d`, all rows of the box (a tall lamp's base is outside the central 60 %).
  static let floorBandM: Float = 0.3
  static let floorMinSamples = 5
  static let defaultRadius: Float = 0.3
  /// Track radius (m) per key; curtains, rugs, mirrors and other big or wall-spread items get more room.
  static let radius: [String: Float] = ["textiles.curtain": 0.6, "textiles.rug": 0.8, "decor.mirror": 0.5, "decor.wall_art": 0.4,
    "climate.radiator": 0.6, "climate.air_conditioner": 0.4, "appliances.range_hood": 0.4]
  static let mirrorKey = "decor.mirror"
  static let flatKeys = detectorFlatKeys
  static var settingsJSON: [String: Any] {
    ["maxSamples": maxSamples, "centralShare": centralShare, "depthRange": [minDepth, maxDepth], "minValidShare": minValidShare,
     "nearPercentile": nearPercentile, "nearBand": nearBand, "minNearShare": minNearShare, "minConfidence": Int(minConfidence),
     "maxObservationsPerFrame": maxObservationsPerFrame, "maxTracks": maxTracks, "maxTrackPoints": maxTrackPoints, "maxViews": maxViews,
     "view": ["moveM": viewMoveM, "angleDeg": viewAngleDeg], "triangulation": ["minSpreadDeg": triMinSpreadDeg, "minViews": triMinViews],
     "residual": ["base": residualBase, "share": residualShare], "low": ["views": lowViews, "spreadDeg": lowSpreadDeg],
     "high": ["views": highViews, "spreadDeg": highSpreadDeg, "residual": highResidual, "scoreMargin": highScoreMargin],
     "minObservations": minObservations, "footprint": ["wallHugM": wallHugMargin, "marginM": footprintMargin, "floorCeilingM": floorCeilingMargin],
     "reflection": ["wallM": reflectionWallM, "behindM": reflectionBehindM], "offWallM": offWallM, "tooLowBelowCeilingM": tooLowBelowCeilingM,
     "floatingM": floatingM, "openingDepthSlackM": openingDepthSlack, "radius": radius, "defaultRadius": defaultRadius, "mergeFactor": mergeFactor, "floorBandM": floorBandM,
     "maxTrackRows": maxTrackRows]
  }
}

// MARK: - B0 depth access

/// A copy of one LiDAR depth map: planar metres, row-major, aligned with the camera image (sensor axes, any resolution; the
/// code maps normalised coordinates, never pixel indices). `confidence` is 0 low / 1 medium / 2 high when the map has one.
struct RoomDepthMap {
  let width: Int
  let height: Int
  let depth: [Float]
  let confidence: [UInt8]?
  init?(width: Int, height: Int, depth: [Float], confidence: [UInt8]?) {
    guard width > 0, height > 0, width <= 4096, height <= 4096, depth.count == width * height,
      confidence == nil || confidence!.count == width * height else { return nil }
    self.width = width; self.height = height; self.depth = depth; self.confidence = confidence
  }
}

// MARK: - B1 per-detection observation

struct RoomDepthStat {
  /// `ok`, `sparse` (no near cluster) or `invalid` (too few valid pixels).
  var reason = "invalid"
  var d: Float = 0
  var q50: Float = 0
  var nearShare: Float = 0
  var validShare: Float = 0
  var samples = 0
  var valid = 0
  /// Sensor-normalised (x, y, planar depth) of the near cluster's samples; transient, never logged.
  var near: [SIMD3<Float>] = []
  /// Every valid sample (same layout), only when asked for (M9-1d C4 ROI counters of a mirror candidate); transient, never logged.
  var all: [SIMD3<Float>] = []
  var ok: Bool { reason == "ok" }
  /// `{d, q50, nearShare, validShare}` rounded where it is serialised; the reason only when the statistic is unusable.
  var json: [String: Any] {
    var row: [String: Any] = ["d": d, "q50": q50, "nearShare": nearShare, "validShare": validShare]
    if !ok { row["reason"] = reason }
    return row
  }
}

func roomDepthPercentile(_ sorted: [Float], _ fraction: Float) -> Float {
  guard !sorted.isEmpty else { return 0 }
  return sorted[min(sorted.count - 1, max(0, Int((Float(sorted.count - 1) * fraction).rounded(.down))))]
}

/// Near-mode statistic over the central 60 % of a sensor-normalised box: at most `maxSamples` strided reads, valid = finite,
/// within [0.3, 8] m and confidence >= medium; needs >= 30 % valid. `d` is the 20th percentile of the valid depths (a median would
/// measure the background behind a sparse chandelier or plant), the near cluster is every valid depth within +-0.25 m of `d` (one-sided it would always hold the 20 % nearer than `d` and `sparse` could never occur) and must
/// hold >= 15 % of the valid pixels, otherwise `sparse`.
func roomDepthStat(_ map: RoomDepthMap, box: CGRect, keepNear: Bool = true, keepAll: Bool = false) -> RoomDepthStat {
  var stat = RoomDepthStat()
  guard box.width > 0, box.height > 0, box.minX.isFinite, box.minY.isFinite, box.width.isFinite, box.height.isFinite else { return stat }
  let w = Float(RoomDepth.centralShare)
  let cx = Float(box.midX), cy = Float(box.midY), hw = Float(box.width) * w / 2, hh = Float(box.height) * w / 2
  let x0 = max(0, Int(((cx - hw) * Float(map.width)).rounded(.down))), x1 = min(map.width - 1, Int(((cx + hw) * Float(map.width)).rounded(.up)))
  let y0 = max(0, Int(((cy - hh) * Float(map.height)).rounded(.down))), y1 = min(map.height - 1, Int(((cy + hh) * Float(map.height)).rounded(.up)))
  guard x1 >= x0, y1 >= y0 else { return stat }
  let cells = (x1 - x0 + 1) * (y1 - y0 + 1)
  let stride = max(1, Int(ceil(sqrt(Double(cells) / Double(RoomDepth.maxSamples)))))
  var samples: [SIMD3<Float>] = []
  var count = 0
  var y = y0
  while y <= y1 {
    var x = x0
    while x <= x1 {
      count += 1
      let i = y * map.width + x
      let d = map.depth[i]
      if d.isFinite, d >= RoomDepth.minDepth, d <= RoomDepth.maxDepth, map.confidence.map({ $0[i] >= RoomDepth.minConfidence }) ?? true {
        samples.append(SIMD3((Float(x) + 0.5) / Float(map.width), (Float(y) + 0.5) / Float(map.height), d))
      }
      x += stride
    }
    y += stride
  }
  stat.samples = count; stat.valid = samples.count
  if keepAll { stat.all = samples }
  stat.validShare = count > 0 ? Float(samples.count) / Float(count) : 0
  guard stat.validShare >= RoomDepth.minValidShare, !samples.isEmpty else { return stat }
  let depths = samples.map(\.z).sorted()
  stat.q50 = roomDepthPercentile(depths, 0.5)
  stat.d = roomDepthPercentile(depths, RoomDepth.nearPercentile)
  let nearCount = depths.reduce(0) { $0 + (abs($1 - stat.d) <= RoomDepth.nearBand ? 1 : 0) }
  stat.nearShare = Float(nearCount) / Float(samples.count)
  guard stat.nearShare >= RoomDepth.minNearShare else { stat.reason = "sparse"; return stat }
  if keepNear { stat.near = samples.filter { abs($0.z - stat.d) <= RoomDepth.nearBand } }
  stat.reason = "ok"
  return stat
}

/// Lowest world height of the object whose near-mode depth is `d`: every row of the FULL box (a 1.6 m floor lamp's base lies outside
/// the central 60 % the statistic reads), strided to at most `maxSamples`, samples within +-0.3 m of `d`, 5th percentile of their world
/// heights (orientation-agnostic: no sensor row is assumed to be "down"). nil with fewer than 5 such samples.
func roomDepthBottomY(_ map: RoomDepthMap, box: CGRect, d: Float, camera: RoomCropCamera) -> Float? {
  roomDepthExtremeY(map, box: box, d: d, camera: camera, fraction: 0.05)
}
/// M9-1d C4: the highest world height (95th percentile) of the same samples: the depth back-projection of the box top row, for the ceiling gap.
func roomDepthTopY(_ map: RoomDepthMap, box: CGRect, d: Float, camera: RoomCropCamera) -> Float? {
  roomDepthExtremeY(map, box: box, d: d, camera: camera, fraction: 0.95)
}
func roomDepthExtremeY(_ map: RoomDepthMap, box: CGRect, d: Float, camera: RoomCropCamera, fraction: Float) -> Float? {
  guard box.width > 0, box.height > 0, box.width.isFinite, box.height.isFinite, d.isFinite else { return nil }
  let x0 = max(0, Int((Float(box.minX) * Float(map.width)).rounded(.down))), x1 = min(map.width - 1, Int((Float(box.maxX) * Float(map.width)).rounded(.up)))
  let y0 = max(0, Int((Float(box.minY) * Float(map.height)).rounded(.down))), y1 = min(map.height - 1, Int((Float(box.maxY) * Float(map.height)).rounded(.up)))
  guard x1 >= x0, y1 >= y0 else { return nil }
  let stride = max(1, Int(ceil(sqrt(Double((x1 - x0 + 1) * (y1 - y0 + 1)) / Double(RoomDepth.maxSamples)))))
  var heights: [Float] = []
  var y = y0
  while y <= y1 {
    var x = x0
    while x <= x1 {
      let i = y * map.width + x, z = map.depth[i]
      if z.isFinite, abs(z - d) <= RoomDepth.floorBandM, map.confidence.map({ $0[i] >= RoomDepth.minConfidence }) ?? true {
        heights.append(roomDepthBackProject(u: (Float(x) + 0.5) / Float(map.width) * camera.resolution.x, v: (Float(y) + 0.5) / Float(map.height) * camera.resolution.y,
          depth: z, intrinsics: camera.intrinsics, cameraTransform: camera.transform).y)
      }
      x += stride
    }
    y += stride
  }
  guard heights.count >= RoomDepth.floorMinSamples else { return nil }
  return roomDepthPercentile(heights.sorted(), fraction)
}

/// Planar depth of a world point (camera-space z along the viewing axis), the same quantity as the depth map: compare it with `d`, never
/// the ray length (off-axis the ray is longer by 1 / cos).
func roomDepthPlanarDistance(_ point: SIMD3<Float>, camera: RoomCropCamera) -> Float {
  -(camera.inverse * SIMD4(point, 1)).z
}

/// Planar depth back-projection (ARKit depth runs along the camera axis, not along the ray): u, v in image-resolution pixels.
func roomDepthBackProject(u: Float, v: Float, depth: Float, intrinsics: simd_float3x3, cameraTransform: simd_float4x4) -> SIMD3<Float> {
  let k = intrinsics
  let local = SIMD4((u - k.columns.2.x) / k.columns.0.x * depth, -(v - k.columns.2.y) / k.columns.1.y * depth, -depth, 1)
  let world = cameraTransform * local
  return SIMD3(world.x, world.y, world.z)
}

// MARK: - M9-1d C4 ROI counters

/// The frozen room of one frame, prepared once for the ROI counters: everything that does not depend on the sample (wall trigonometry, box
/// inverses, the floor polygon) is computed here, not per sample. Built lazily by `RoomDepthShadow.process` for the first mirror candidate.
struct RoomDepthC4Prep {
  struct Wall { let snapshot: RoomWallSnapshot; let origin: SIMD3<Float>, normal: SIMD3<Float>, axis: SIMD3<Float>; let halfWidth: Float, halfHeight: Float }
  struct Box { let inverse: simd_float4x4; let half: SIMD3<Float> }
  let floor: Float, ceiling: Float
  let walls: [Wall]
  let boxes: [Box]
  /// Floor / ceiling footprint (xz): `DetectorC4Context.footprint`, else the wall centre lines.
  let edges: [PlacementEdge]
  let openings: [RoomOpeningSnapshot]
  init(_ ctx: DetectorC4Context) {
    floor = ctx.floor; ceiling = ctx.ceiling; openings = ctx.openings
    let usable = ctx.walls.filter { $0.isFinite && $0.width > 0 && $0.height > 0 }
    walls = usable.map { w in
      Wall(snapshot: w, origin: SIMD3(Float(w.x), Float(w.y), Float(w.z)), normal: SIMD3(Float(sin(w.yaw)), 0, Float(cos(w.yaw))),
        axis: SIMD3(Float(cos(w.yaw)), 0, -Float(sin(w.yaw))), halfWidth: Float(w.width) / 2, halfHeight: Float(w.height) / 2)
    }
    boxes = ctx.objects.filter { o in (0..<3).allSatisfy { o.size[$0].isFinite && o.size[$0] > 0 } }.map { Box(inverse: $0.inverse, half: $0.size / 2) }
    edges = !ctx.footprint.isEmpty ? ctx.footprint : walls.map { w in
      let c = SIMD2(w.origin.x, w.origin.z), a = SIMD2(w.axis.x, w.axis.z) * w.halfWidth
      return (c - a, c + a)
    }
  }
  /// Whether a (mirrored) point lies within 0.3 m of a room surface: a live wall, a RoomPlan box, or the floor / ceiling plane INSIDE the footprint
  /// (rev 2.3: through-glass samples whose image lands on the infinite plane outside the room, a terrace floor or the sky, do not count).
  func onSurface(_ p: SIMD3<Float>) -> Bool {
    let r = DetectorC4.screenPlaneM
    if abs(p.y - floor) <= r || abs(p.y - ceiling) <= r {
      let xz = SIMD2(p.x, p.z)
      if placementPolygonContains(xz, edges: edges) || placementPolygonEdgeDistance(xz, edges: edges) <= r { return true }
    }
    for w in walls {
      let d = p - w.origin
      let along = min(w.halfWidth, max(-w.halfWidth, simd_dot(d, w.axis))), up = min(w.halfHeight, max(-w.halfHeight, d.y))
      if simd_distance_squared(d, w.axis * along + SIMD3(0, up, 0)) <= r * r { return true }
    }
    for o in boxes {
      let l = o.inverse * SIMD4(p, 1)
      let out = SIMD3(max(0, abs(l.x) - o.half.x), max(0, abs(l.y) - o.half.y), max(0, abs(l.z) - o.half.z))
      if simd_length_squared(out) <= r * r { return true }
    }
    return false
  }
}

/// Indices of at most `RoomDepth.roiSamples` of `count` strided reads. A plain `count / 150` stride can repeat the same image columns row after
/// row (the reads are a row-major grid); instead the picks walk `i * step mod count` with `step` close to count / golden ratio and coprime with
/// `count`, so the picks are distinct and spread over all rows and columns (a Kronecker sequence). All indices when `count <= roiSamples`.
func roomDepthC4RoiIndices(count: Int) -> [Int] {
  guard count > RoomDepth.roiSamples else { return Array(0..<max(0, count)) }
  func gcd(_ a: Int, _ b: Int) -> Int { b == 0 ? a : gcd(b, a % b) }
  var step = max(1, Int((Double(count) * 0.6180339887).rounded()))
  while gcd(step, count) != 1 { step += 1 }
  step %= count
  var index = 0
  return (0..<RoomDepth.roiSamples).map { _ in defer { index = (index + step) % count }; return index }
}

/// C4 M1/M2 counters of one mirror candidate. The wall is the one the box-centre ray crosses first; at most `RoomDepth.roiSamples` of the
/// strided valid samples are compared with the plane of that wall along their own rays (one plane intersection per sample). A sample is `behind`
/// when its ray range exceeds the wall crossing by more than 0.3 m and the crossing lies inside no live opening; its mirror image across the wall
/// plane is `image` when it lands within 0.3 m of a room surface. `front`: a near-mode point 0.2 m or more nearer than the wall.
/// The per-sample work is the ray (three multiply-adds on the camera basis), the plane crossing and, for behind samples, the image test; the wall,
/// the openings of that wall and the room are prepared once (`RoomDepthC4Prep`).
func roomDepthC4Roi(stat: RoomDepthStat, cam: SIMD3<Float>, centreRay: SIMD3<Float>, camera: RoomCropCamera, prep: RoomDepthC4Prep)
  -> (samples: Int, behind: Int, image: Int, nearPts: Int, front: Int) {
  var out = (samples: 0, behind: 0, image: 0, nearPts: 0, front: 0)
  let centre = PlacementRay(origin: cam, direction: centreRay)
  guard !stat.all.isEmpty,
    let first = prep.walls.compactMap({ w in placementWallHit(centre, wall: w.snapshot).map { (w, $0.distance) } }).min(by: { $0.1 < $1.1 }) else { return out }
  let wall = first.0
  let wallNormal = wall.normal, wallOrigin = wall.origin, wallAxis = wall.axis
  // Openings of this wall as wall-local rectangles grown by the 0.1 m margin of `detectorInOpening`.
  let openings: [(x: Float, y: Float, hw: Float, hh: Float)] = prep.openings.filter { o in
    guard o.isFinite, wall.snapshot.isFinite else { return false }
    if let parent = o.parent { return parent.uppercased() == wall.snapshot.identifier.uppercased() }
    return roomWallYawDifference(o.yaw, wall.snapshot.yaw) <= .pi / 12 && abs(simd_dot(SIMD3(Float(o.x), Float(o.y), Float(o.z)) - wallOrigin, wallNormal)) <= 0.3
  }.map { o in
    let at = detectorWallLocal(SIMD3(Float(o.x), Float(o.y), Float(o.z)), wall: wall.snapshot)
    return (at.x, at.y, Float(o.width) / 2 + 0.1, Float(o.height) / 2 + 0.1)
  }
  let t = camera.transform
  let c0 = SIMD3(t.columns.0.x, t.columns.0.y, t.columns.0.z), c1 = SIMD3(t.columns.1.x, t.columns.1.y, t.columns.1.z), c2 = SIMD3(t.columns.2.x, t.columns.2.y, t.columns.2.z)
  let k = camera.intrinsics, fx = k.columns.0.x, fy = k.columns.1.y, cx = k.columns.2.x, cy = k.columns.2.y
  let resolution = camera.resolution, forward = -c2
  let numerator = simd_dot(wallOrigin - cam, wallNormal)
  stat.all.withUnsafeBufferPointer { all in
    for index in roomDepthC4RoiIndices(count: all.count) {
      let sample = all[index]
      // The unnormalised world ray of the pixel (`placementImageRay` before its normalisation).
      let ray = c0 * ((sample.x * resolution.x - cx) / fx) + c1 * (-(sample.y * resolution.y - cy) / fy) - c2
      let length = simd_length(ray)
      guard length > 0 else { continue }
      let cosine = simd_dot(ray, forward) / length, denominator = simd_dot(ray, wallNormal) / length
      guard cosine > 0.2, abs(denominator) > 1e-3 else { continue }
      let tWall = numerator / denominator, range = sample.z / cosine
      guard tWall > 0.1, tWall <= 12 else { continue }
      let dir = ray / length, crossing = cam + dir * tWall, d = crossing - wallOrigin
      let localX = simd_dot(d, wallAxis), localY = d.y
      guard abs(localX) <= wall.halfWidth + 0.1, abs(localY) <= wall.halfHeight + 0.1 else { continue }
      out.samples += 1
      if stat.ok, abs(sample.z - stat.d) <= RoomDepth.nearBand {
        out.nearPts += 1
        if tWall - range >= DetectorC4.frontM { out.front += 1 }
      }
      guard range - tWall > RoomDepth.reflectionBehindM, !openings.contains(where: { abs($0.x - localX) <= $0.hw && abs($0.y - localY) <= $0.hh }) else { continue }
      out.behind += 1
      let point = cam + dir * range, image = point - 2 * simd_dot(point - wallOrigin, wallNormal) * wallNormal
      if prep.onSurface(image) { out.image += 1 }
    }
  }
  return out
}

// MARK: - B1/B4 one observation

/// One non-RoomPlan detection of a frame. `rect` is normalised by the sensor size; `sizeAtUnit` is the upright box size in metres at 1 m
/// (size scales linearly with distance); `planePoint` is the old path's plane/wall hit for the same detection, if any.
struct RoomDepthCandidate {
  let id: Int
  let cls: String
  let entry: RoomDetectorClass
  let key: String
  let score: Float
  let rect: CGRect
  let sizeAtUnit: SIMD2<Float>
  let planePoint: SIMD3<Float>?
  /// M9-1d C4: the cluster the old path fused this detection into (`detectorFuse`'s result); nil when it was not fused.
  var clusterIndex: Int? = nil
}

struct RoomDepthVetoRect { let id: Int; let cls: String; let rect: CGRect }

struct RoomDepthFrame {
  let t: Double
  let camera: RoomCropCamera
  let raw: RoomDepthMap?
  let smoothed: RoomDepthMap?
  let candidates: [RoomDepthCandidate]
  /// Same-frame mirror/frame/glass detections with score >= 0.7.
  let vetoes: [RoomDepthVetoRect]
  /// Projected rects of live doors, windows and openings with the PLANAR depth of the opening's centre (`roomDepthPlanarDistance`), the
  /// same quantity as the observation's `d`.
  let openings: [(rect: CGRect, distance: Float)]
  /// Projected rects of live RoomPlan television boxes.
  let screens: [CGRect]
  /// M9-1d C4: the frozen live room for the per-cluster evidence; nil switches the evidence off.
  var c4: DetectorC4Context? = nil
}

struct RoomDepthObservation {
  let t: Double
  let cls: String
  let key: String
  let entry: RoomDetectorClass
  let score: Float
  let cam: SIMD3<Float>
  /// Unit direction of the ray through the box centre (the B3 triangulation input).
  let centreRay: SIMD3<Float>
  /// Primary statistic (raw, else smoothed) and the world point it back-projects to.
  let src: String
  let stat: RoomDepthStat?
  let alt: (src: String, stat: RoomDepthStat)?
  let position: SIMD3<Float>?
  let bottomY: Float?
  let topY: Float?
  let size: SIMD2<Float>?
  let planePoint: SIMD3<Float>?
  let veto: String?
}

// MARK: - B2 tracks

func roomDepthCap<T>(_ array: inout [T], _ limit: Int) { if array.count > limit { array.removeFirst(array.count - limit) } }
struct RoomDepthView { let cam: SIMD3<Float>; let ray: SIMD3<Float> }

func roomDepthMedian(_ values: [Float]) -> Float {
  let s = values.sorted(); return s.isEmpty ? 0 : (s[(s.count - 1) / 2] + s[s.count / 2]) / 2
}
func roomDepthMedian(_ points: [SIMD3<Float>]) -> SIMD3<Float> {
  SIMD3(roomDepthMedian(points.map(\.x)), roomDepthMedian(points.map(\.y)), roomDepthMedian(points.map(\.z)))
}
func roomDepthAngleDeg(_ a: SIMD3<Float>, _ b: SIMD3<Float>) -> Float {
  acos(min(1, max(-1, simd_dot(a, b)))) * 180 / .pi
}
/// A view is new when it differs from every counted one: camera moved >= 0.4 m, or the ray turned >= 12 degrees.
func roomDepthAdmitsView(_ views: [RoomDepthView], cam: SIMD3<Float>, ray: SIMD3<Float>) -> Bool {
  views.allSatisfy { simd_distance($0.cam, cam) >= RoomDepth.viewMoveM || roomDepthAngleDeg($0.ray, ray) >= RoomDepth.viewAngleDeg }
}
func roomDepthSpreadDeg(_ views: [RoomDepthView]) -> Float {
  var best: Float = 0
  for i in views.indices { for j in views.indices where j > i { best = max(best, roomDepthAngleDeg(views[i].ray, views[j].ray)) } }
  return best
}
func roomDepthBaseline(_ views: [RoomDepthView]) -> Float {
  var best: Float = 0
  for i in views.indices { for j in views.indices where j > i { best = max(best, simd_distance(views[i].cam, views[j].cam)) } }
  return best
}

/// B3: the least-squares closest point to a set of rays (needs rays that are not parallel) and its RMS distance to them.
/// nil when the rays are near parallel, nonfinite or the point lies behind any ray's origin.
func roomDepthTriangulate(_ rays: [RoomDepthView]) -> (point: SIMD3<Float>, residual: Float)? {
  guard rays.count >= 2 else { return nil }
  var a = simd_float3x3(diagonal: SIMD3<Float>(repeating: 0)), b = SIMD3<Float>(repeating: 0)
  for r in rays {
    guard simd_length(r.ray) > 0, (0..<3).allSatisfy({ r.ray[$0].isFinite && r.cam[$0].isFinite }) else { return nil }
    let d = simd_normalize(r.ray)
    let m = matrix_identity_float3x3 - simd_float3x3(columns: (d * d.x, d * d.y, d * d.z))
    a += m; b += m * r.cam
  }
  let det = simd_determinant(a)
  guard det.isFinite, abs(det) > 1e-3 * Float(rays.count) else { return nil }
  let p = a.inverse * b
  guard (0..<3).allSatisfy({ p[$0].isFinite }) else { return nil }
  var sum: Float = 0
  for r in rays {
    let d = simd_normalize(r.ray), v = p - r.cam
    guard simd_dot(v, d) > 0 else { return nil }
    sum += simd_length_squared(v - d * simd_dot(v, d))
  }
  return (p, (sum / Float(rays.count)).squareRoot())
}

struct RoomDepthTrack {
  let cls: String
  let entry: RoomDetectorClass
  let key: String
  /// A depth track is keyed by depth world points; a plane track (no usable depth) by the old path's plane hits.
  let depthBasis: Bool
  var n = 0
  var maxScore: Float = 0
  var points: [SIMD3<Float>] = []
  var depths: [Float] = [], q50s: [Float] = [], nearShares: [Float] = [], validShares: [Float] = []
  var bottoms: [Float] = [], tops: [Float] = [], sizes: [SIMD2<Float>] = []
  var views: [RoomDepthView] = []
  var lastCam = SIMD3<Float>(repeating: 0)
  var merged = 1
  var ref = SIMD3<Float>(repeating: 0)
  let trackId = UUID().uuidString.lowercased()
  var radius: Float { RoomDepth.radius[key] ?? RoomDepth.defaultRadius }

  init(cls: String, entry: RoomDetectorClass, key: String, depthBasis: Bool) {
    self.cls = cls; self.entry = entry; self.key = key; self.depthBasis = depthBasis
  }
  mutating func add(_ o: RoomDepthObservation) {
    n += 1; maxScore = max(maxScore, o.score); lastCam = o.cam
    let point = depthBasis ? o.position : o.planePoint
    if let point { points.append(point); roomDepthCap(&points, RoomDepth.maxTrackPoints); ref = roomDepthMedian(points) }
    if depthBasis, let stat = o.stat {
      depths.append(stat.d); q50s.append(stat.q50); nearShares.append(stat.nearShare); validShares.append(stat.validShare)
      roomDepthCap(&depths, RoomDepth.maxTrackPoints); roomDepthCap(&q50s, RoomDepth.maxTrackPoints); roomDepthCap(&nearShares, RoomDepth.maxTrackPoints); roomDepthCap(&validShares, RoomDepth.maxTrackPoints)
      if let b = o.bottomY { bottoms.append(b); roomDepthCap(&bottoms, RoomDepth.maxTrackPoints) }
      if let t = o.topY { tops.append(t); roomDepthCap(&tops, RoomDepth.maxTrackPoints) }
      if let s = o.size { sizes.append(s); roomDepthCap(&sizes, RoomDepth.maxTrackPoints) }
    }
    if views.count < RoomDepth.maxViews, roomDepthAdmitsView(views, cam: o.cam, ray: o.centreRay) { views.append(RoomDepthView(cam: o.cam, ray: o.centreRay)) }
  }
}

struct RoomDepthShadowStats {
  var frames = 0, candidates = 0, skippedThermal = 0
  var rawOk = 0, smoothedOk = 0, rawMissing = 0, smoothedMissing = 0
  var okObservations = 0, sparse = 0, invalid = 0, noDepth = 0
  var vetoed: [String: Int] = [:]
  var unplaced = 0, tracksDropped = 0, observationsTracked = 0
  var width = 0, height = 0
  var deltas: [Float] = []
}

struct RoomDepthShadow {
  private(set) var tracks: [RoomDepthTrack] = []
  private(set) var stats = RoomDepthShadowStats()
  /// M9-1d C4: evidence samples of the last `process` call (cluster index, counters); drained by the detector.
  private(set) var evidence: [RoomDepthEvidenceSample] = []
  mutating func takeEvidence() -> [RoomDepthEvidenceSample] { defer { evidence = [] }; return evidence }

  /// One tap frame: stats of both maps per candidate (best `maxObservationsPerFrame` by score), the veto, and the track update.
  /// Returns the observation rows for the raw-scan log. Vetoed observations are logged (with their depth, so a mirror's or window's
  /// LiDAR return is on record, O4) but never join a track.
  mutating func process(_ f: RoomDepthFrame) -> [[String: Any]] {
    stats.frames += 1
    evidence = []
    if let raw = f.raw { stats.width = raw.width; stats.height = raw.height } else if let s = f.smoothed { stats.width = s.width; stats.height = s.height }
    if f.raw == nil { stats.rawMissing += 1 }
    if f.smoothed == nil { stats.smoothedMissing += 1 }
    var rows: [[String: Any]] = []
    let camera = f.camera, resolution = camera.resolution
    var roiBudget = RoomDepth.roiCandidates
    var roiPrep: RoomDepthC4Prep?
    for c in f.candidates.sorted(by: { $0.score != $1.score ? $0.score > $1.score : $0.id < $1.id }).prefix(RoomDepth.maxObservationsPerFrame) {
      stats.candidates += 1
      // The near samples (position, bottom) are only built for the map that becomes primary: raw when present.
      let wantRoi = f.c4 != nil && c.clusterIndex != nil && c.key == RoomDepth.mirrorKey && roiBudget > 0
      if wantRoi { roiBudget -= 1 }
      let rawStat = f.raw.map { roomDepthStat($0, box: c.rect, keepAll: wantRoi) }, smoothStat = f.smoothed.map { roomDepthStat($0, box: c.rect, keepNear: f.raw == nil, keepAll: wantRoi) }
      if rawStat?.ok == true { stats.rawOk += 1 }
      if smoothStat?.ok == true { stats.smoothedOk += 1 }
      if let a = rawStat, a.ok, let b = smoothStat, b.ok, stats.deltas.count < RoomDepth.maxDeltaSamples { stats.deltas.append(abs(a.d - b.d)) }
      var src = "none", primary: RoomDepthStat?, alt: (String, RoomDepthStat)?
      if let a = rawStat, a.ok { src = "raw"; primary = a; if let b = smoothStat { alt = ("smoothed", b) } }
      else if let b = smoothStat, b.ok { src = "smoothed"; primary = b; if let a = rawStat { alt = ("raw", a) } }
      else if let a = rawStat { src = "raw"; primary = a; if let b = smoothStat { alt = ("smoothed", b) } }
      else if let b = smoothStat { src = "smoothed"; primary = b }
      if let p = primary, !p.ok { if p.reason == "sparse" { stats.sparse += 1 } else { stats.invalid += 1 } } else if primary == nil { stats.noDepth += 1 }
      var position: SIMD3<Float>?, bottomY: Float?, size: SIMD2<Float>?
      let centre = camera.transform * SIMD4<Float>(0, 0, 0, 1)
      let cam = SIMD3(centre.x, centre.y, centre.z)
      func pixel(_ x: Float, _ y: Float) -> (Float, Float) { (x * resolution.x, y * resolution.y) }
      let (cu, cv) = pixel(Float(c.rect.midX), Float(c.rect.midY))
      let ray = placementImageRay(u: cu, v: cv, intrinsics: camera.intrinsics, cameraTransform: camera.transform).direction
      if let p = primary, p.ok, !p.near.isEmpty {
        stats.okObservations += 1
        let mean = p.near.reduce(SIMD3<Float>(repeating: 0), +) / Float(p.near.count)
        let (u, v) = pixel(mean.x, mean.y)
        position = roomDepthBackProject(u: u, v: v, depth: p.d, intrinsics: camera.intrinsics, cameraTransform: camera.transform)
        // The floor check needs the lowest point of the whole box, not of the central 60 % the statistic reads.
        if c.entry.anchors.first == "FLOOR", let map = src == "smoothed" ? f.smoothed : f.raw { bottomY = roomDepthBottomY(map, box: c.rect, d: p.d, camera: camera) }
        size = SIMD2(c.sizeAtUnit.x * p.d, c.sizeAtUnit.y * p.d)
      }
      // B4 2D veto, applied to every non-RoomPlan class: inside a same-frame mirror/glass detection (own class excluded), a live
      // opening's projected rect (unless the item is clearly nearer than the opening: a curtain in front of a window is real) or a
      // RoomPlan television's rect (a plant or lamp shown on a screen).
      let centrePoint = CGPoint(x: c.rect.midX, y: c.rect.midY)
      var veto: String?
      if f.vetoes.contains(where: { $0.id != c.id && $0.cls != c.cls && $0.rect.contains(centrePoint) }) { veto = "mirror" }
      else if let hit = f.openings.filter({ $0.rect.contains(centrePoint) }).min(by: { $0.distance < $1.distance }),
        position == nil || (primary?.d ?? 0) >= hit.distance - RoomDepth.openingDepthSlack { veto = "opening" }
      else if f.screens.contains(where: { $0.contains(centrePoint) }) { veto = "screen" }
      let o = RoomDepthObservation(t: f.t, cls: c.cls, key: c.key, entry: c.entry, score: c.score, cam: cam, centreRay: ray, src: src, stat: primary,
        alt: alt.map { ($0.0, $0.1) }, position: position, bottomY: bottomY, topY: nil, size: size, planePoint: c.planePoint, veto: veto)
      if let veto { stats.vetoed[veto, default: 0] += 1 } else { track(o) }
      if let ctx = f.c4, let clusterIndex = c.clusterIndex, DetectorC4.keys.contains(c.key) {
        var e = RoomDepthEvidenceSample(clusterIndex: clusterIndex)
        e.vetoed = veto != nil
        e.depthOk = primary?.ok == true
        e.invalid = primary.map { !$0.ok && $0.reason == "invalid" } ?? true
        e.view = DetectorC4View(cam: cam, ray: ray)
        if let p = primary, !e.vetoed {
          if wantRoi {
            let prep = roiPrep ?? RoomDepthC4Prep(ctx)
            roiPrep = prep
            let roi = roomDepthC4Roi(stat: p, cam: cam, centreRay: ray, camera: camera, prep: prep)
            e.roiSamples = roi.samples; e.roiBehind = roi.behind; e.roiImage = roi.image; e.nearPts = roi.nearPts; e.front = roi.front
          }
          if p.ok {
            e.depthM = p.d; e.point = position; e.size = size.map { max($0.x, $0.y) }
            if c.entry.anchors.first == "CEILING", let map = src == "smoothed" ? f.smoothed : f.raw { e.topY = roomDepthTopY(map, box: c.rect, d: p.d, camera: camera) }
          }
        }
        evidence.append(e)
      }
      rows.append(row(o))
    }
    return rows
  }

  /// Joins the nearest same-class track of the same basis within its radius, else starts one (at most 400).
  private mutating func track(_ o: RoomDepthObservation) {
    let depthBasis = o.position != nil
    guard let point = depthBasis ? o.position : o.planePoint, (0..<3).allSatisfy({ point[$0].isFinite }) else { stats.unplaced += 1; return }
    var best: (Int, Float)?
    for (i, t) in tracks.enumerated() where t.cls == o.cls && t.key == o.key && t.depthBasis == depthBasis {
      let distance = simd_distance(t.ref, point)
      if distance <= t.radius, best == nil || distance < best!.1 { best = (i, distance) }
    }
    stats.observationsTracked += 1
    if let (i, _) = best { tracks[i].add(o); return }
    guard tracks.count < RoomDepth.maxTracks else { stats.tracksDropped += 1; return }
    var t = RoomDepthTrack(cls: o.cls, entry: o.entry, key: o.key, depthBasis: depthBasis)
    t.add(o); tracks.append(t)
  }

  private func row(_ o: RoomDepthObservation) -> [String: Any] {
    var row: [String: Any] = ["t": o.t, "cls": o.cls, "score": o.score, "cam": [o.cam.x, o.cam.y, o.cam.z]]
    if o.src != "raw" { row["src"] = o.src }
    if let s = o.stat {
      row["reason"] = s.ok ? "ok" : s.reason
      row["d"] = s.d; row["q50"] = s.q50; row["nearShare"] = s.nearShare; row["validShare"] = s.validShare
    } else { row["reason"] = "none" }
    if let p = o.position { row["position"] = [p.x, p.y, p.z] }
    if let b = o.bottomY { row["bottomY"] = b }
    // The other map, compact: enough to choose raw or smoothed from data (depth, near share, why it failed).
    if let a = o.alt {
      var alt: [String: Any] = ["src": a.src, "d": a.stat.d, "nearShare": a.stat.nearShare]
      if !a.stat.ok { alt["reason"] = a.stat.reason }
      row["alt"] = alt
    }
    if let p = o.planePoint, o.position == nil { row["plane"] = [p.x, p.y, p.z] }
    if let v = o.veto { row["veto"] = v }
    return row
  }
}

// MARK: - B2/B3/B4/B5 verdicts (computed at snapshot against the frozen live room)

/// Same-class tracks of one basis whose references lie within 1.5 x the track radius are one object, single-link but with the group's
/// reference points spanning at most `RoomDepth.mergeExtent` (the split-cluster re-merge of A1b with its extent cap, applied to tracks): the larger track keeps its id and absorbs the others' points, counts and viewpoints. Returns the merged
/// tracks and how many were absorbed.
func roomDepthMergeTracks(_ input: [RoomDepthTrack]) -> (tracks: [RoomDepthTrack], absorbed: Int) {
  var groups: [String: [Int]] = [:], order: [String] = []
  for (i, t) in input.enumerated() {
    let id = "\(t.cls)|\(t.key)|\(t.depthBasis)"
    if groups[id] == nil { order.append(id) }
    groups[id, default: []].append(i)
  }
  var absorbed = Set<Int>(), result = input
  for id in order {
    let items = groups[id] ?? []
    guard items.count > 1 else { continue }
    let cap = RoomDepth.mergeExtent(input[items[0]].key)
    func fits(_ indices: [Int]) -> Bool {
      let refs = indices.map { input[$0].ref }
      return (0..<3).allSatisfy { axis in (refs.map { $0[axis] }.max() ?? 0) - (refs.map { $0[axis] }.min() ?? 0) <= cap + 1e-4 }
    }
    func related(_ a: Int, _ b: Int) -> Bool {
      simd_distance(input[a].ref, input[b].ref) <= max(input[a].radius, input[b].radius) * RoomDepth.mergeFactor
    }
    var parts: [[Int]] = []
    for component in detectorComponents(count: items.count, related: { related(items[$0], items[$1]) }) where component.count > 1 {
      let members = component.map { items[$0] }.sorted { input[$0].n > input[$1].n || (input[$0].n == input[$1].n && $0 < $1) }
      if fits(members) { parts.append(members); continue }
      // Over the extent cap: the best tracks each gather the unassigned ones directly related to them while the group still fits.
      var taken = Set<Int>()
      for lead in members where !taken.contains(lead) {
        var part = [lead]; taken.insert(lead)
        for other in members where !taken.contains(other) && related(lead, other) && fits(part + [other]) { part.append(other); taken.insert(other) }
        if part.count > 1 { parts.append(part) }
      }
    }
    for members in parts {
      var lead = input[members[0]]
      for other in members.dropFirst().map({ input[$0] }) {
        lead.n += other.n; lead.maxScore = max(lead.maxScore, other.maxScore); lead.merged += other.merged
        lead.points += other.points; lead.depths += other.depths; lead.q50s += other.q50s; lead.nearShares += other.nearShares
        lead.validShares += other.validShares; lead.bottoms += other.bottoms; lead.tops += other.tops; lead.sizes += other.sizes
        for v in other.views where lead.views.count < RoomDepth.maxViews && roomDepthAdmitsView(lead.views, cam: v.cam, ray: v.ray) { lead.views.append(v) }
      }
      if !lead.points.isEmpty { lead.ref = roomDepthMedian(lead.points) }
      result[members[0]] = lead
      for m in members.dropFirst() { absorbed.insert(m) }
    }
  }
  return (result.enumerated().filter { !absorbed.contains($0.offset) }.map(\.element), absorbed.count)
}

struct RoomDepthVerdict {
  var placement = "plane"
  var position = SIMD3<Float>(repeating: 0)
  /// `high`, `low`, or nil when the track is rejected.
  var tier: String?
  /// `eligible`, or the first failing gate (`observations`, `score`, then a geometric reject).
  var reason = "eligible"
  var rejects: [String] = []
  var tierReasons: [String] = []
  var evidence: [String: Any] = [:]
}

/// Outside-the-footprint distinction for the log: `beyondWall` when a live wall lies between the camera and the point (seen through
/// a wall or opening), `outside` otherwise.
func roomDepthBeyondWall(cam: SIMD3<Float>, point: SIMD3<Float>, walls: [RoomWallSnapshot]) -> Bool {
  let distance = simd_distance(cam, point)
  guard distance > 0.3, (0..<3).allSatisfy({ point[$0].isFinite && cam[$0].isFinite }) else { return false }
  let ray = PlacementRay(origin: cam, direction: (point - cam) / distance)
  return walls.contains { wall in placementWallHit(ray, wall: wall).map { $0.distance < distance - 0.3 } ?? false }
}

/// The nearest live wall to a point (distance to the wall rectangle) with its unit normal and centre.
func roomDepthNearestWall(_ p: SIMD3<Float>, walls: [RoomWallSnapshot]) -> (wall: RoomWallSnapshot, distance: Float, normal: SIMD3<Float>, centre: SIMD3<Float>)? {
  walls.filter { $0.isFinite && $0.width > 0 && $0.height > 0 }
    .map { wall in
      (wall, simd_distance(p, placementWallPoint(p, wall: wall)), SIMD3(Float(sin(wall.yaw)), 0, Float(cos(wall.yaw))), SIMD3(Float(wall.x), Float(wall.y), Float(wall.z)))
    }.min { $0.1 < $1.1 }.map { (wall: $0.0, distance: $0.1, normal: $0.2, centre: $0.3) }
}

/// B2-B5 for one track: the position (depth median, else the triangulated point, else the plane hits), the footprint, RoomPlan-box,
/// reflection, ceiling/wall/floor checks and the tier. Nothing here changes a mark.
func roomDepthVerdict(_ track: RoomDepthTrack, room: PlacementRoom?, objects: [RoomColorObject], mirrorWalls: Set<String>) -> RoomDepthVerdict {
  var v = RoomDepthVerdict()
  let spread = roomDepthSpreadDeg(track.views), baseline = roomDepthBaseline(track.views), views = track.views.count
  var evidence: [String: Any] = ["views": views, "spreadDeg": spread, "baselineM": baseline, "points": track.points.count]
  let tri = views >= 2 && spread >= RoomDepth.triMinSpreadDeg ? roomDepthTriangulate(track.views) : nil
  let depthD = roomDepthMedian(track.depths)
  var residual: Float?
  if track.depthBasis, !track.points.isEmpty {
    v.placement = "depth"; v.position = roomDepthMedian(track.points)
    residual = (track.points.reduce(Float(0)) { $0 + simd_length_squared($1 - v.position) } / Float(track.points.count)).squareRoot()
    evidence["depthNear"] = depthD; evidence["q50"] = roomDepthMedian(track.q50s); evidence["nearShare"] = roomDepthMedian(track.nearShares)
    evidence["depthValid"] = roomDepthMedian(track.validShares)
  } else if let tri {
    v.placement = "triangulation"; v.position = tri.point; residual = tri.residual
  } else {
    v.placement = "plane"; v.position = track.points.isEmpty ? track.ref : roomDepthMedian(track.points)
    v.tierReasons.append("plane")
  }
  if let tri { evidence["triangulated"] = [tri.point.x, tri.point.y, tri.point.z]; evidence["triResidualM"] = tri.residual }
  if let residual { evidence["residualM"] = residual }
  let limit = max(RoomDepth.residualBase, RoomDepth.residualShare * (track.depthBasis ? depthD : 0))
  evidence["residualLimitM"] = limit
  let p = v.position
  let located = v.placement != "plane"
  if let residual, located {
    if residual > 2 * limit { v.rejects.append("residual") } else if residual > limit { v.tierReasons.append("residual") }
  }
  if views < RoomDepth.lowViews { v.tierReasons.append("views") }
  else if spread < RoomDepth.lowSpreadDeg { v.tierReasons.append("spread") }
  let anchor = track.entry.anchors.first ?? ""
  var strictlyInside = false
  if located, let room, !room.walls.isEmpty {
    let xz = SIMD2(p.x, p.z)
    let inside = room.contains(p)
    let edge = placementPolygonEdgeDistance(xz, edges: room.edges)
    strictlyInside = inside
    let margin = anchor == "WALL" ? RoomDepth.wallHugMargin : RoomDepth.footprintMargin
    evidence["edgeM"] = inside ? edge : -edge
    if !inside && edge > margin { v.rejects.append(roomDepthBeyondWall(cam: track.lastCam, point: p, walls: room.walls) ? "beyondWall" : "outside") }
    else if p.y < room.floor - RoomDepth.floorCeilingMargin || p.y > room.ceiling + RoomDepth.floorCeilingMargin { v.rejects.append("outside") }
    // B4 reflection: LiDAR returns the mirror surface, so a reflection's depth point lies ON the wall; only the triangulated virtual
    // point behind the wall gives it away. Without >= 3 views and a spread no cross-check exists: a track on a mirror's wall is `low`.
    if let nearest = roomDepthNearestWall(p, walls: room.walls), nearest.distance <= RoomDepth.reflectionWallM {
      evidence["wallDistM"] = nearest.distance
      if track.depthBasis, views >= RoomDepth.triMinViews, spread >= RoomDepth.triMinSpreadDeg, let tri {
        let side: Float = simd_dot(track.lastCam - nearest.centre, nearest.normal) >= 0 ? 1 : -1
        let behind = -simd_dot(tri.point - nearest.centre, nearest.normal) * side
        evidence["triBehindM"] = behind
        if behind > RoomDepth.reflectionBehindM, track.key != RoomDepth.mirrorKey { v.rejects.append("reflection") }
      } else if mirrorWalls.contains(nearest.wall.identifier), track.key != RoomDepth.mirrorKey { v.tierReasons.append("mirrorWall") }
    }
    // B5 per anchor.
    if anchor == "CEILING" {
      let h = track.sizes.isEmpty ? 0 : roomDepthMedian(track.sizes.map(\.y))
      let hang = max(0, room.ceiling - (p.y + h / 2))
      evidence["hang"] = hang
      if p.y < room.ceiling - RoomDepth.tooLowBelowCeilingM { v.rejects.append("tooLow") }
    } else if anchor == "WALL", let nearest = roomDepthNearestWall(p, walls: room.walls) {
      evidence["offWallM"] = nearest.distance
      if nearest.distance > RoomDepth.offWallM, track.key != RoomDepth.mirrorKey, track.entry.anchors == ["WALL"] { v.rejects.append("offWall") }
    } else if anchor == "FLOOR", track.depthBasis, !track.bottoms.isEmpty {
      let bottom = roomDepthMedian(track.bottoms)
      evidence["bottomAboveFloorM"] = bottom - room.floor
      if abs(bottom - room.floor) > RoomDepth.floatingM { v.rejects.append("floating") }
    }
  } else if located { v.tierReasons.append("noRoom") }
  // A point inside a live RoomPlan box (grown 0.05 m) is not a free-standing item; on its top face it is (the point is above the box).
  if located, anchor != "WALL", !RoomDepth.flatKeys.contains(track.key), let hit = detectorRoomPlanOverlap(p, objects: objects) {
    evidence["roomPlan"] = hit.overlap.rawValue
    if hit.overlap == .inside { v.rejects.append("insideRoomPlan") } else { v.tierReasons.append("roomPlanEdge") }
  }
  // Tier. The old rules' non-geometric gates keep their precedence (the old `reason()` order) so the logs compare.
  if track.n < RoomDepth.minObservations { v.reason = "observations" }
  else if track.maxScore < track.entry.markThreshold { v.reason = "score" }
  else if let first = v.rejects.first { v.reason = first }
  if v.rejects.isEmpty {
    let high = located && views >= RoomDepth.highViews && spread >= RoomDepth.highSpreadDeg && (residual ?? 1) <= RoomDepth.highResidual
      && strictlyInside && track.maxScore >= track.entry.markThreshold + RoomDepth.highScoreMargin && v.tierReasons.isEmpty
    v.tier = high ? "high" : "low"
  }
  v.evidence = evidence
  return v
}

/// The old path's cluster nearest to a track (same class, horizontal distance <= 1.5 m): the comparison key of the next scan.
func roomDepthOldMatch(position: SIMD3<Float>, cls: String, clusters: [DetectorCluster], reasons: [String]) -> (index: Int, distance: Float)? {
  var best: (Int, Float)?
  for (i, c) in clusters.enumerated() where c.cls == cls && i < reasons.count && reasons[i] != "merged" {
    let p = c.position, d = hypot(p.x - position.x, p.z - position.z)
    if d <= 1.5, best == nil || d < best!.1 { best = (i, d) }
  }
  return best.map { (index: $0.0, distance: $0.1) }
}

extension RoomDepthShadow {
  /// The snapshot step: re-merge, verdicts, rows (at most 200, by rank) and the counters. `clusters`/`reasons` are the old path's marked
  /// clusters and their reasons, for the side-by-side `old` member of every row.
  func snapshotJSON(room: PlacementRoom?, objects: [RoomColorObject], clusters: [DetectorCluster], reasons: [String],
                    costMs: [String: Any], copyMs: [String: Any]) -> (rows: [[String: Any]], stats: [String: Any], depthStats: [String: Any]) {
    let merged = roomDepthMergeTracks(tracks)
    // Walls that carry a mirror track (>= 3 observations): any other track on such a wall is only `low` without a triangulation cross-check.
    var mirrorWalls = Set<String>()
    if let room { for t in merged.tracks where t.key == RoomDepth.mirrorKey && t.n >= RoomDepth.minObservations && !t.points.isEmpty {
      if let w = roomDepthNearestWall(roomDepthMedian(t.points), walls: room.walls), w.distance <= RoomDepth.reflectionWallM { mirrorWalls.insert(w.wall.identifier) }
    } }
    var scored: [(Float, [String: Any])] = []
    var byReason: [String: Int] = [:], byPlacement: [String: Int] = [:]
    var eligible = 0, high = 0, low = 0
    for t in merged.tracks {
      let v = roomDepthVerdict(t, room: room, objects: objects, mirrorWalls: mirrorWalls)
      byReason[v.reason, default: 0] += 1; byPlacement[v.placement, default: 0] += 1
      if v.reason == "eligible" { eligible += 1; if v.tier == "high" { high += 1 } else { low += 1 } }
      var row: [String: Any] = ["trackId": t.trackId, "cls": t.cls, "key": t.key, "n": t.n, "maxScore": t.maxScore, "placement": v.placement,
        "position": [v.position.x, v.position.y, v.position.z], "reason": v.reason, "wouldMark": v.reason == "eligible", "evidence": v.evidence]
      if t.merged > 1 { row["mergedFrom"] = t.merged }
      if let tier = v.tier { row["tier"] = tier }
      if !v.rejects.isEmpty { row["rejects"] = v.rejects }
      if !v.tierReasons.isEmpty { row["tierReasons"] = v.tierReasons }
      if let size = t.sizes.isEmpty ? nil : SIMD2(roomDepthMedian(t.sizes.map(\.x)), roomDepthMedian(t.sizes.map(\.y))) { row["size"] = [size.x, size.y] }
      if let old = roomDepthOldMatch(position: v.position, cls: t.cls, clusters: clusters, reasons: reasons) {
        row["old"] = ["clusterId": clusters[old.index].clusterId, "reason": reasons[old.index], "distanceM": old.distance, "n": clusters[old.index].n] as [String: Any]
      }
      scored.append((t.maxScore * Float(min(t.n, 10)), row))
    }
    let ranked = scored.enumerated().sorted { $0.element.0 > $1.element.0 || ($0.element.0 == $1.element.0 && $0.offset < $1.offset) }.map(\.element.1)
    let rows = Array(ranked.prefix(RoomDepth.maxTrackRows))
    let s = stats
    func latency(_ values: [Float]) -> [String: Any] {
      let d = values.map(Double.init)
      return ["n": values.count, "p50": detectorPercentile(d, 0.5) as Any? ?? NSNull(), "p95": detectorPercentile(d, 0.95) as Any? ?? NSNull(), "max": d.max() as Any? ?? NSNull()]
    }
    let trackStats: [String: Any] = ["total": merged.tracks.count, "eligible": eligible, "high": high, "low": low, "rejected": byReason.filter { $0.key != "eligible" },
      "placement": byPlacement, "merged": merged.absorbed, "logged": rows.count, "vetoed": s.vetoed, "unplaced": s.unplaced, "dropped": s.tracksDropped,
      "observationsTracked": s.observationsTracked]
    var depthStats: [String: Any] = ["width": s.width, "height": s.height, "shadowFrames": s.frames, "candidates": s.candidates, "okObservations": s.okObservations,
      "sparse": s.sparse, "invalid": s.invalid, "noDepth": s.noDepth, "rawOk": s.rawOk, "smoothedOk": s.smoothedOk, "rawMissing": s.rawMissing,
      "smoothedMissing": s.smoothedMissing, "skippedThermal": s.skippedThermal, "costMs": costMs, "copyMs": copyMs,
      "rawVsSmoothedM": latency(s.deltas)]
    depthStats["mirrorWalls"] = mirrorWalls.count
    return (rows, trackStats, depthStats)
  }
  mutating func countThermalSkip() { stats.skippedThermal += 1 }
}
