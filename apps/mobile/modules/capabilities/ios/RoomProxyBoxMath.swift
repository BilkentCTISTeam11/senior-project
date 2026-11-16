import CoreGraphics
import Foundation
import simd

// M9-7b P1: the LiDAR-measured 3D proxy box of a fused detector cluster, SHADOW ONLY. Per cluster the depth pixels inside the detection's 2D box are
// back-projected over the frames that saw the object, the room around it (walls, floor, ceiling, RoomPlan box faces) is rejected, the rest is kept as a
// bounded voxel summary, and a fit gives an oriented box (centre, size, yaw) with a status per axis (`measured`, `clamped`, `default`).
// Nothing here changes a mark, a live box, a crop or the saved box: the result is logged next to the ray box (`clusters[].proxy`, `stats.proxy`).
// CON-12: a depth map is read for one `observe` call only. Voxels live in detector-queue memory and die with `stop()`. Only the box numbers, statuses and
// counters of `proxyRow` and `RoomProxyStores.snapshot` leave this file; no pixel, depth value, voxel or sample is stored in a row, a log or a file. Pure (Foundation, CoreGraphics and
// simd only) so the host runner tests it; the deterministic storage (flat arrays, fixed hash, no Dictionary iteration) keeps every output reproducible.

enum RoomProxy {
  /// Code-level switch of the shadow (default of `RoomDetector.proxyShadow`), build-scoped: on in DEBUG builds (the owner's dev client is the scan-day build), off in Release.
  /// Not wired to JS, and the raw-scan block it adds stays where today's block is (local, dev-shared); there is no upload path.
  #if DEBUG
  static let shadowEnabled = true
  #else
  static let shadowEnabled = false
  #endif
  static let voxelM: Float = 0.04, coarseVoxelM: Float = 0.08
  static let maxVoxels = 1024, indexSlots = 2048, maxViews = 16, maxStores = 96
  /// Samples count in [0.3, 4] m (precision falls with range); the foreground band starts 0.10 m in front of the near mode.
  static let minDepth: Float = 0.3, maxDepth: Float = 4, bandBehindM: Float = 0.10
  static let maxReads = 256, fairReads = 128
  static let shadowCandidates = 8, maxDetections = 6, fairDetections = 4
  /// Rejection band around every known surface: epsilon = 3 cm + 1 % of the sample's range.
  static let epsBaseM: Float = 0.03, epsRange: Float = 0.01
  static let minFrames = 3, minSupportFrames = 2
  static let barMin: Float = 12, barShare: Float = 0.15
  static let podiumMinM: Float = 0.12, snapExtraM: Float = 0.04
  static let wallBackM: Float = 0.08, wallBackAngleDeg: Float = 15, spreadDeg: Float = 35
  /// Rectangles within this share of the smallest area compete on how many voxels lie on their sides (the L of two visible faces has several near-equal ones).
  static let areaTie: Float = 0.2
  static let hysteresisDeg: Float = 10, wallSnapDeg: Float = 12, roundAspect: Float = 1.25, hullMin = 8
  static let extentLo: Float = 0.03, extentHi: Float = 0.97
  /// The vertical extent uses 1 % / 99 %: a 3 % trim of a 1 m item cuts 3 cm off its bottom, which defeated the support snap (ε + 4 cm) and the floor and ceiling snaps.
  static let verticalLo: Float = 0.01, verticalHi: Float = 0.99
  static let footprintMarginM: Float = 0.1, maxBoxesPerDetection = 4
  static let evictAfterS = 5.0, fitIntervalS = 1.0, fitBudgetMs = 5.0, aspectTolerance = 0.01
  /// The fit tick always fits this many dirty stores (oldest first) before the time budget applies.
  static let minFitsPerTick = 2
  /// The Done refit's wall-clock budget (ms): oldest dirty first, the rest keep their last fit (`snapshotDeferred`). A log-only shadow must never delay the real marks (3 s Done timeout).
  static let snapshotBudgetMs = 250.0, sceneMoveM: Float = 0.02
  /// A store that took this many detections and never reached `minFrames` (flush items: all samples fall in the rejection band) stops competing for the
  /// per-frame slots, so six ceiling spots cannot starve the plants.
  static let hopelessAttempts = 12
  static let oversizeShare: Float = 0.98
  /// The third axis of a free-standing floor or ceiling item: the voxels more than 2 voxels behind the front face (`rest`) must be at least max(8, 10 % of the supported ones)
  /// and, for non-round keys, the views must spread 35 degrees; a round key needs its camera azimuths about the item to cover this many degrees.
  static let restGapVoxels: Float = 2, restPercentile: Float = 0.05, restShare: Float = 0.10, restMin = 8
  static let roundAzimuthDeg: Float = 150
  /// The foreground band behind the near mode is capped at 1.2 x the cluster width (at least 0.35 m), so furniture behind a small item stays out.
  static let bandWidthShare: Float = 1.2, bandMinM: Float = 0.35
  /// A fitted width over 1.2 x the ray width + 3 cm is flagged `touching` (a FLAG only: the ray width is often under-read by frame-edge truncation, occlusion or an oblique view).
  static let touchingShare: Float = 1.2, touchingSlackM: Float = 0.03
  /// An item narrower than this many voxels (ray width) is flagged `slender` (flag only).
  static let slenderVoxels: Float = 3
  /// Only a curtain reaches the floor and the ceiling; every other wall item keeps its measured bottom and top.
  static let wallSnapKeys: Set<String> = ["textiles.curtain"]
  /// The drift reference follows the cluster median with this gain per observation.
  static let refGain: Float = 0.25
  /// Items thin on their own surface: depth cannot separate them from it, so they stay `ray` and their third axis is the class constant (`clamped`).
  static let thinKeys: Set<String> = detectorFlatKeys.union(["decor.mirror", "decor.wall_art"])
  /// Round items: the fallback of an unmeasured horizontal depth is their measured width.
  static let roundKeys: Set<String> = ["decor.plant", "lighting.chandelier", "climate.ceiling_fan", "lighting.pendant"]
  /// How far behind the near mode (m) a sample may lie and still belong to the item (its own depth along the ray).
  static let extentM: [String: Float] = ["textiles.curtain": 0.8, "climate.radiator": 0.5, "climate.air_conditioner": 0.6, "appliances.range_hood": 0.8,
    "decor.plant": 1.5, "lighting.chandelier": 1.5, "climate.ceiling_fan": 1.5, "lighting.pendant": 1.2]
  static let defaultExtentM: Float = 1.0
  static func extent(_ key: String) -> Float { extentM[key] ?? defaultExtentM }
  /// How far behind the near mode the foreground band reaches: the class extent, capped at max(0.35 m, 1.2 x the cluster width, the class's largest measurable depth). A cap built
  /// on the width alone is unsound (a 0.3 m wide item seen from the side is 0.8 m deep along the ray: reading d 0.51 `measured`, centre 17 cm off), so the largest depth the fit
  /// may report is always inside it; with the class table that makes the cap inert (`capped` false), and it stays as a guard for a class added with a larger extent. When it does
  /// cut, the samples that touch it are counted and the third axis is not measured (`bandCapped`).
  static func bandBehind(key: String, anchor: String, width: Float) -> (behind: Float, capped: Bool) {
    let e = extent(key)
    guard width > 0 else { return (e, false) }
    let upper = depthRange(key: key, anchor: anchor, widthUpper: detectorClassRanges(key: key, anchor: anchor, ceilingHeight: 2.6).width.upperBound).upperBound
    let cap = max(bandMinM, bandWidthShare * width, upper)
    return (min(e, cap), cap < e)
  }
  static func quantile(_ values: [Float], _ q: Float) -> Float { proxyQuantile(values.sorted(), q) }
  static func epsilon(_ range: Float) -> Float { epsBaseM + epsRange * range }
  /// The measurable range of the third axis: the standoff of a wall item, the horizontal depth of a floor or ceiling item.
  static func depthRange(key: String, anchor: String, widthUpper: Float) -> ClosedRange<Float> { anchor == "WALL" ? 0.02...1.0 : 0.05...max(0.6, widthUpper) }
  /// The only row members (numbers, statuses and counters). `raw` is the fit before any clamp or snap: size [w, h, d] and bottom, top above the floor.
  static let rowKeys: Set<String> = ["src", "box", "axes", "frames", "voxels", "views", "spreadDeg", "yawSource", "facing", "flags", "defaultFrom", "baseAboveFloor",
    "standoff", "snap", "fit", "deltaVsRay", "on", "raw", "frontN", "restN", "azimuthDeg", "highShare", "rangeM", "capDrops", "coarse", "smearM", "driftResets", "union", "wallBacked", "componentN", "supportedN", "rayWidth", "rayWidthP90"]
  /// `round`: a declared round class (plant, chandelier, ceiling fan, pendant) took the wall-direction yaw; `lowAspect`: any other class whose footprint is under 1.25 : 1
  /// (or under 8 cells) did the same; `noSeed`: no near-mode voxel was marked, so the whole store was used.
  static let flagVocabulary: Set<String> = ["oversize", "lowBase", "wallBacked", "coarse", "capDrop", "thin", "round", "lowAspect", "noSeed", "bandCapped", "touching", "slender", "snapFloor", "snapCeiling"]
  static var settingsJSON: [String: Any] {
    ["voxelM": voxelM, "coarseVoxelM": coarseVoxelM, "maxVoxels": maxVoxels, "maxStores": maxStores, "maxViews": maxViews, "sampleDepthM": [minDepth, maxDepth],
     "bandBehindM": bandBehindM, "reads": [maxReads, fairReads], "detections": [maxDetections, fairDetections], "epsilon": [epsBaseM, epsRange],
     "minFrames": minFrames, "minSupportFrames": minSupportFrames, "bar": [barMin, barShare], "podiumMinM": podiumMinM, "snapExtraM": snapExtraM,
     "wallBackM": wallBackM, "spreadDeg": spreadDeg, "hysteresisDeg": hysteresisDeg, "wallSnapDeg": wallSnapDeg, "roundAspect": roundAspect, "areaTie": areaTie,
     "extentPercentiles": [extentLo, extentHi], "verticalPercentiles": [verticalLo, verticalHi], "evictAfterS": evictAfterS, "fitIntervalS": fitIntervalS, "driftRefGain": refGain, "fitBudgetMs": fitBudgetMs, "minFitsPerTick": minFitsPerTick, "snapshotBudgetMs": snapshotBudgetMs, "sceneMoveM": sceneMoveM,
     "shadowEnabled": shadowEnabled, "extentM": extentM, "defaultExtentM": defaultExtentM, "roundKeys": roundKeys.sorted(), "thinKeys": thinKeys.sorted(),
     "depthRange": ["wall": [0.02, 1.0], "other": [0.05, "max(0.6, class width upper bound)"]], "rest": ["gapVoxels": 2, "pct": 0.05, "minShare": 0.10, "min": 8], "azimuthDeg": roundAzimuthDeg,
     "bandCap": ["share": bandWidthShare, "minM": bandMinM], "touching": [touchingShare, touchingSlackM], "slenderVoxels": slenderVoxels, "snapBandExtra": "eps + voxel + 4 cm", "wallSnapKeys": ["textiles.curtain"]]
  }
}

// MARK: - Frozen room of one frame

/// The live room, prepared once per frame: wall trigonometry, RoomPlan box inverses and the floor polygon.
struct RoomProxyScene {
  struct Wall { let id: String; let origin: SIMD3<Float>, normal: SIMD3<Float>, axis: SIMD3<Float>; let halfWidth: Float, halfHeight: Float }
  struct Box { let object: RoomColorObject; let half: SIMD3<Float>; let top: Float }
  let floor: Float, ceiling: Float
  let walls: [Wall]
  let boxes: [Box]
  let edges: [PlacementEdge]
  init(walls live: [RoomWallSnapshot], floor: Float, ceiling: Float, edges: [PlacementEdge], objects: [RoomColorObject]) {
    self.floor = floor; self.ceiling = ceiling; self.edges = edges
    walls = live.filter { $0.isFinite && $0.width > 0 && $0.height > 0 }.map { w in
      Wall(id: w.identifier, origin: SIMD3(Float(w.x), Float(w.y), Float(w.z)), normal: SIMD3(Float(sin(w.yaw)), 0, Float(cos(w.yaw))),
        axis: SIMD3(Float(cos(w.yaw)), 0, -Float(sin(w.yaw))), halfWidth: Float(w.width) / 2, halfHeight: Float(w.height) / 2)
    }
    boxes = objects.filter { o in (0..<3).allSatisfy { o.size[$0].isFinite && o.size[$0] > 0 } }.map { Box(object: $0, half: $0.size / 2, top: $0.centre.y + $0.size.y / 2) }
  }
  /// The wall of a wall cluster: by id, else the nearest within 0.3 m (as `detectorSurfaceHit`).
  func wall(id: String?, position: SIMD3<Float>) -> Int? {
    if let id, let i = walls.firstIndex(where: { $0.id == id }) { return i }
    var best: (Int, Float)?
    for (i, w) in walls.enumerated() {
      let d = position - w.origin
      let along = min(w.halfWidth, max(-w.halfWidth, simd_dot(d, w.axis))), up = min(w.halfHeight, max(-w.halfHeight, d.y))
      let distance = simd_length(d - w.axis * along - SIMD3(0, up, 0))
      if distance.isFinite, distance <= 0.3, best == nil || distance < best!.1 { best = (i, distance) }
    }
    return best?.0
  }
}

// MARK: - Input

/// A shadow candidate that was fused into a cluster. `rect` is normalised by the sensor size, `position` the cluster's current median, `faceArea` the area (m2)
/// of the cluster's ray box face (the support bar scales with it).
struct RoomProxyDetection {
  let id: Int
  let clusterId: String
  let key: String
  let anchor: String
  let surfaceId: String?
  let score: Float
  let rect: CGRect
  let position: SIMD3<Float>
  let radius: Float
  let faceArea: Float
  let clusterN: Int
  /// The cluster's ray width (m): caps the foreground band. 0 = no cap.
  var width: Float = 0
}
struct RoomProxyFrame {
  let t: Double
  let camera: RoomCropCamera
  /// The raw LiDAR map only: the temporally smoothed one lags while the phone moves and smears voxels (a frame with only the smoothed map is counted `noRaw`).
  let raw: RoomDepthMap?
  let detections: [RoomProxyDetection]
  let scene: RoomProxyScene
  let fair: Bool
}

// MARK: - Fit result

enum RoomProxyAxis: String { case measured, clamped, `default` }
struct RoomProxyFit {
  var src = "ray"
  var center = SIMD3<Float>.zero
  var size = SIMD3<Float>.zero
  var yaw: Float = 0
  var axes: [RoomProxyAxis] = [.default, .default, .default]
  var frames = 0, voxels = 0, views = 0
  var spreadDeg: Float = 0
  var yawSource = "none", facing = "none"
  var flags: [String] = []
  var defaultFrom: String?
  var baseAboveFloor: Float?
  var standoff: Float?
  var snap: String?
  var memberHash: UInt64 = 0
  /// The fit before any clamp or snap: size, and bottom and top above the floor.
  var rawSize = SIMD3<Float>.zero
  var rawBottom: Float = 0, rawTop: Float = 0
  /// The front face's n position relative to the voxel centroid, the voxels behind it (`rest`), the azimuth coverage of the cameras about the item (degrees), the
  /// store's high-confidence sample share, its mean sample range, `capDrops`, the smear (|cluster median - expected centre|) and the drift resets of the store.
  var frontN: Float = 0
  var restN = 0
  var azimuthDeg: Float = 0
  var highShare: Float = 0, rangeM: Float = 0
  var capDrops = 0
  var coarse = false
  var smearM: Float = 0
  var driftResets = 0
  var unionOf = 0
  /// Supported voxels before and after the own-component filter.
  var supportedN = 0, componentN = 0
  var rayWidth: Float = 0, rayWidthP90: Float = 0
}

// MARK: - The store

struct RoomProxyVoxel { var x: Int16, y: Int16, z: Int16; var hits: UInt16; var last: UInt16; var frames: UInt8; var seed: UInt8 = 0 }

/// `seed` is 1 on a voxel that took a near-mode sample from the central part of the detection box (the item's own front surface).
/// One cluster's bounded voxel summary: a flat array of 12 B records in insertion order plus an open-addressing index (a fixed multiplicative hash, no `Hasher`
/// seed), at most `maxVoxels` records. At the cap it coarsens once to 8 cm; after that new voxels are dropped and counted.
struct RoomProxyStore {
  let clusterId: String
  let key: String
  let anchor: String
  var surfaceId: String?
  var origin: SIMD3<Float>
  /// The drift reference: the cluster position at anchoring or reset, then following the median (gain `RoomProxy.refGain`); a jump away from it clears an established store.
  var ref: SIMD3<Float>
  var voxelSize = RoomProxy.voxelM
  var voxels = ContiguousArray<RoomProxyVoxel>()
  var index = [UInt16](repeating: 0, count: RoomProxy.indexSlots)
  var views: [RoomDepthView] = []
  var frames = 0
  var lastFrame = -1
  var attempts = 0
  var capDrops = 0
  var driftResets = 0
  var highN = 0, samplesN = 0, capTouch = 0
  var rangeSum: Float = 0
  var rangeN = 0
  var faceArea: Float = 0
  /// The cluster's ray width (m), from the detection: the own-component filter cannot tell a surface touching the item from the item (a sofa 5 cm beside a plant), so a fitted width
  /// well over the ray width is flagged `touching`.
  var rayWidths: [Float] = []
  var rayWidth: Float {
    get { RoomProxy.quantile(rayWidths, 0.5) }
    set { rayWidths = newValue > 0 ? [newValue] : [] }
  }
  var rayWidthP90: Float { RoomProxy.quantile(rayWidths, 0.9) }
  /// The scene the last fit used: floor, ceiling and the own wall's centre (x, z); a store whose room moved more than 2 cm since is refitted at Done.
  var fitScene: SIMD4<Float>?
  var outsideSince: Double?
  var dirtySince: Double?
  var yaw: Float?
  var yawSource = "none"
  var yawPending = 0
  var latched = false
  var lastFit: RoomProxyFit?
  var coarse: Bool { voxelSize > RoomProxy.voxelM + 1e-6 }
  init(clusterId: String, key: String, anchor: String, surfaceId: String?, position: SIMD3<Float>) {
    self.clusterId = clusterId; self.key = key; self.anchor = anchor; self.surfaceId = surfaceId; origin = position; ref = position
    voxels.reserveCapacity(RoomProxy.maxVoxels); views.reserveCapacity(RoomProxy.maxViews)
  }
  var bytes: Int {
    voxels.capacity * MemoryLayout<RoomProxyVoxel>.stride + index.count * MemoryLayout<UInt16>.stride + views.capacity * MemoryLayout<RoomDepthView>.stride
  }
  static func slot(_ x: Int, _ y: Int, _ z: Int) -> Int {
    var h = UInt32(truncatingIfNeeded: x) &* 0x9E37_79B1
    h ^= UInt32(truncatingIfNeeded: y) &* 0x85EB_CA6B
    h ^= UInt32(truncatingIfNeeded: z) &* 0xC2B2_AE35
    h ^= h >> 15; h = h &* 0x2C1B_3C6D; h ^= h >> 13
    return Int(h & UInt32(RoomProxy.indexSlots - 1))
  }
  func find(_ x: Int, _ y: Int, _ z: Int) -> Int? {
    var slot = Self.slot(x, y, z)
    while true {
      let entry = Int(index[slot])
      if entry == 0 { return nil }
      let v = voxels[entry - 1]
      if Int(v.x) == x, Int(v.y) == y, Int(v.z) == z { return entry - 1 }
      slot = (slot + 1) & (RoomProxy.indexSlots - 1)
    }
  }
  private mutating func insert(_ voxel: RoomProxyVoxel) {
    voxels.append(voxel)
    var slot = Self.slot(Int(voxel.x), Int(voxel.y), Int(voxel.z))
    while index[slot] != 0 { slot = (slot + 1) & (RoomProxy.indexSlots - 1) }
    index[slot] = UInt16(voxels.count)
  }
  func cell(_ p: SIMD3<Float>) -> (Int, Int, Int)? {
    let q = (p - origin) / voxelSize
    guard q.x.isFinite, q.y.isFinite, q.z.isFinite, abs(q.x) < 30000, abs(q.y) < 30000, abs(q.z) < 30000 else { return nil }
    return (Int(q.x.rounded(.down)), Int(q.y.rounded(.down)), Int(q.z.rounded(.down)))
  }
  func centre(_ v: RoomProxyVoxel) -> SIMD3<Float> {
    origin + (SIMD3(Float(v.x), Float(v.y), Float(v.z)) + 0.5) * voxelSize
  }
  /// Adds one accepted sample (`frame` is the admitted-frame id, compared modulo 2^16).
  mutating func add(_ p: SIMD3<Float>, frame: UInt16, seed: Bool = false) { merge(p, hits: 1, last: frame, frames: 1, seed: seed ? 1 : 0) }
  /// Adds a record at world point `p`. A voxel last seen in the same frame keeps the larger frame count, otherwise the counts add (a new sample is the record
  /// `(1 hit, this frame, 1 frame)`, so a repeated hit in one frame counts the frame once). Also the union of merged stores.
  mutating func merge(_ p: SIMD3<Float>, hits: UInt16, last: UInt16, frames count: UInt8, seed: UInt8 = 0) {
    guard var c = cell(p) else { return }
    if find(c.0, c.1, c.2) == nil, voxels.count >= RoomProxy.maxVoxels {
      guard !coarse else { capDrops += 1; return }
      coarsen()
      guard let c2 = cell(p) else { return }
      c = c2
      if find(c.0, c.1, c.2) == nil, voxels.count >= RoomProxy.maxVoxels { capDrops += 1; return }
    }
    if let i = find(c.0, c.1, c.2) {
      voxels[i].hits = UInt16(min(UInt32(voxels[i].hits) + UInt32(hits), UInt32(UInt16.max)))
      if voxels[i].last == last { voxels[i].frames = max(voxels[i].frames, count) }
      else { voxels[i].frames = UInt8(min(Int(voxels[i].frames) + Int(count), 255)); voxels[i].last = last }
      voxels[i].seed |= seed
    } else { insert(RoomProxyVoxel(x: Int16(c.0), y: Int16(c.1), z: Int16(c.2), hits: hits, last: last, frames: count, seed: seed)) }
  }
  /// 4 cm to 8 cm, once: coordinates halve (an arithmetic shift is a floor), records merge in insertion order. Frames add when the two records last saw
  /// different frames and take the larger when it was the same frame.
  mutating func coarsen() {
    let old = voxels
    voxels.removeAll(keepingCapacity: true)
    for i in index.indices { index[i] = 0 }
    voxelSize = RoomProxy.coarseVoxelM
    for v in old {
      let x = Int(v.x) >> 1, y = Int(v.y) >> 1, z = Int(v.z) >> 1
      if let i = find(x, y, z) {
        let hits = UInt32(voxels[i].hits) + UInt32(v.hits)
        voxels[i].hits = UInt16(min(hits, UInt32(UInt16.max)))
        if voxels[i].last == v.last { voxels[i].frames = max(voxels[i].frames, v.frames) }
        else { voxels[i].frames = UInt8(min(Int(voxels[i].frames) + Int(v.frames), 255)); voxels[i].last = v.last }
        voxels[i].seed |= v.seed
      } else { insert(RoomProxyVoxel(x: Int16(x), y: Int16(y), z: Int16(z), hits: v.hits, last: v.last, frames: v.frames, seed: v.seed)) }
    }
  }
  /// Clears the voxels (a relocalisation smear) and re-anchors at `position`; the last fit and the yaw state stay.
  mutating func reset(at position: SIMD3<Float>) {
    voxels.removeAll(keepingCapacity: true)
    for i in index.indices { index[i] = 0 }
    voxelSize = RoomProxy.voxelM
    origin = position; ref = position; views.removeAll(keepingCapacity: true)
    frames = 0; lastFrame = -1; rangeSum = 0; rangeN = 0; capDrops = 0; highN = 0; samplesN = 0; capTouch = 0
  }
  mutating func admitView(cam: SIMD3<Float>, ray: SIMD3<Float>) {
    if views.count < RoomProxy.maxViews, roomDepthAdmitsView(views, cam: cam, ray: ray) { views.append(RoomDepthView(cam: cam, ray: ray)) }
  }
}

// MARK: - Maths helpers

func proxyQuantile(_ sorted: [Float], _ q: Float) -> Float {
  guard !sorted.isEmpty else { return 0 }
  let position = Float(sorted.count - 1) * min(1, max(0, q)), low = Int(position.rounded(.down)), high = min(sorted.count - 1, low + 1)
  return sorted[low] + (sorted[high] - sorted[low]) * (position - Float(low))
}
/// Smallest absolute difference of two angles (radians), in [0, pi].
func proxyAngleDiff(_ a: Float, _ b: Float) -> Float {
  var d = (a - b).truncatingRemainder(dividingBy: 2 * .pi)
  if d > .pi { d -= 2 * .pi } else if d < -.pi { d += 2 * .pi }
  return abs(d)
}
func proxyConvexHull(_ input: [SIMD2<Float>]) -> [SIMD2<Float>] {
  let points = input.sorted { $0.x != $1.x ? $0.x < $1.x : $0.y < $1.y }
  var unique: [SIMD2<Float>] = []
  for p in points where unique.last != p { unique.append(p) }
  guard unique.count > 2 else { return unique }
  func cross(_ o: SIMD2<Float>, _ a: SIMD2<Float>, _ b: SIMD2<Float>) -> Float { (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x) }
  var lower: [SIMD2<Float>] = [], upper: [SIMD2<Float>] = []
  for p in unique { while lower.count >= 2, cross(lower[lower.count - 2], lower[lower.count - 1], p) <= 0 { lower.removeLast() }; lower.append(p) }
  for p in unique.reversed() { while upper.count >= 2, cross(upper[upper.count - 2], upper[upper.count - 1], p) <= 0 { upper.removeLast() }; upper.append(p) }
  lower.removeLast(); upper.removeLast()
  return lower + upper
}
/// The minimum-area enclosing rectangle of a convex hull over the hull edge directions. `angle` is the direction of the first axis in (x, z); near ties (within 20 %
/// of the smallest area: the quantised legs against the hypotenuse of the L-shaped hull of two visible faces) go to the direction with the most points on the rectangle's
/// sides, then to the smaller angle.
func proxyMinAreaRect(hull: [SIMD2<Float>], points: [SIMD2<Float>], edge: Float, areaTie: Float = RoomProxy.areaTie) -> (angle: Float, e1: Float, e2: Float)? {
  guard hull.count >= 3 else { return nil }
  struct Candidate { let angle: Float; let e1: Float; let e2: Float; let lo1: Float; let lo2: Float; var area: Float { e1 * e2 } }
  var all: [Candidate] = []
  for i in hull.indices {
    let a = hull[i], b = hull[(i + 1) % hull.count], d = b - a, length = simd_length(d)
    guard length > 1e-6 else { continue }
    let u = d / length, n = SIMD2(-u.y, u.x)
    var lo1 = Float.infinity, hi1 = -Float.infinity, lo2 = Float.infinity, hi2 = -Float.infinity
    for p in hull { let s = simd_dot(p, u), t = simd_dot(p, n); lo1 = min(lo1, s); hi1 = max(hi1, s); lo2 = min(lo2, t); hi2 = max(hi2, t) }
    all.append(Candidate(angle: atan2(u.y, u.x), e1: hi1 - lo1, e2: hi2 - lo2, lo1: lo1, lo2: lo2))
  }
  guard let smallest = all.map(\.area).min() else { return nil }
  let near = all.filter { $0.area <= smallest * (1 + areaTie) + 1e-9 }
  func support(_ c: Candidate) -> Int {
    let u = SIMD2(cos(c.angle), sin(c.angle)), n = SIMD2(-u.y, u.x)
    var count = 0
    for p in points {
      let s = simd_dot(p, u) - c.lo1, t = simd_dot(p, n) - c.lo2
      if min(s, c.e1 - s, t, c.e2 - t) <= edge { count += 1 }
    }
    return count
  }
  var best = near[0], bestSupport = near.count > 1 ? support(near[0]) : 0
  if near.count > 1 {
    for c in near.dropFirst() { let s = support(c); if s > bestSupport || (s == bestSupport && c.angle < best.angle) { best = c; bestSupport = s } }
  }
  return (best.angle, best.e1, best.e2)
}
/// FNV-1a over the sorted member ids: the key of a merged lead's cached fit.
func proxyMemberHash(_ ids: [String]) -> UInt64 {
  var h: UInt64 = 0xcbf2_9ce4_8422_2325
  for id in ids.sorted() { for b in id.utf8 { h ^= UInt64(b); h = h &* 0x0000_0100_0000_01b3 }; h ^= 0xff; h = h &* 0x0000_0100_0000_01b3 }
  return h
}


// MARK: - Fit

extension RoomProxyStore {
  /// The yaw of the frame: a wall item takes its wall's front normal (the side the camera is on); a floor or ceiling item takes the minimum-area rectangle of the
  /// supported voxels in xz (snapped to the nearest wall direction within 12 degrees, modulo 90), or the nearest wall's direction when it is round or has fewer than
  /// 8 cells. The rectangle's width axis is the one most perpendicular to the mean viewing direction (the face the camera saw) and the front is the side of the
  /// other axis that faces the mean camera position, as `detectorClusterBox` faces its box. Hysteresis keeps the old yaw until a new one differs by more than 10
  /// degrees on two consecutive fits (a wall-to-hull change adopts at once).
  private mutating func chooseYaw(centres: [SIMD3<Float>], centroid: SIMD3<Float>, scene: RoomProxyScene, camMean: SIMD3<Float>, viewDir: SIMD2<Float>,
                                  flags: inout [String], vote: Bool) -> (wall: Int?, facing: String)? {
    let vs = voxelSize
    var candidate: Float = 0, source = "wall", facing = "none", wallIndex: Int?
    if anchor == "WALL" {
      wallIndex = scene.wall(id: surfaceId, position: ref)
      guard let wi = wallIndex else { return nil }
      let w = scene.walls[wi]
      let f = w.normal * (simd_dot(camMean - w.origin, w.normal) >= 0 ? 1 : -1)
      candidate = atan2(f.x, f.z); facing = "wall"
    } else {
      var best: (Int, Float)?
      for (i, w) in scene.walls.enumerated() {
        let d = centroid - w.origin
        let along = min(w.halfWidth, max(-w.halfWidth, simd_dot(d, w.axis)))
        let distance = simd_length(SIMD2(d.x, d.z) - SIMD2(w.axis.x, w.axis.z) * along)
        if best == nil || distance < best!.1 { best = (i, distance) }
      }
      wallIndex = best?.0
      let wallYaw: Float = wallIndex.map { atan2(scene.walls[$0].normal.x, scene.walls[$0].normal.z) } ?? 0
      let wallAngle: Float? = wallIndex.map { atan2(scene.walls[$0].normal.z, scene.walls[$0].normal.x) }
      let points = centres.map { SIMD2($0.x, $0.z) }
      var cells = Set<Int64>()
      for p in points { cells.insert(Int64((p.x / vs).rounded(.down)) << 32 | Int64(UInt32(bitPattern: Int32((p.y / vs).rounded(.down))))) }
      var axisAngle: Float?
      // Declared round classes (plant, chandelier, ceiling fan, pendant) never take a hull yaw: the rectangle of a half circle seen from the front has no meaning.
      if !RoomProxy.roundKeys.contains(key), cells.count >= RoomProxy.hullMin, let rect = proxyMinAreaRect(hull: proxyConvexHull(points), points: points, edge: vs) {
        let aspect = max(rect.e1 + vs, rect.e2 + vs) / max(min(rect.e1 + vs, rect.e2 + vs), 1e-3)
        if aspect >= RoomProxy.roundAspect {
          axisAngle = rect.angle; source = "hull"
          if let wallAngle {
            var diff = (rect.angle - wallAngle).truncatingRemainder(dividingBy: .pi / 2)
            if diff > .pi / 4 { diff -= .pi / 2 } else if diff < -.pi / 4 { diff += .pi / 2 }
            if abs(diff) * 180 / .pi <= RoomProxy.wallSnapDeg { axisAngle = rect.angle - diff; source = "wallSnap" }
          }
        }
      }
      if let axisAngle {
        let a1 = SIMD2(cos(axisAngle), sin(axisAngle)), a2 = SIMD2(-a1.y, a1.x)
        let viewLength = simd_length(viewDir)
        let u = viewLength > 1e-3 && abs(simd_dot(a2, viewDir)) < abs(simd_dot(a1, viewDir)) ? a2 : a1
        var n = SIMD2(-u.y, u.x)
        if simd_dot(n, SIMD2(camMean.x - centroid.x, camMean.z - centroid.z)) < 0 { n = -n }
        candidate = atan2(n.x, n.y); facing = "view"
      } else {
        // The wall-direction fallback has no front of its own: it takes the wall direction (modulo 90 degrees) whose normal points most at the cameras (the wall normal flipped by pi
        // when it points away from them, or turned by a quarter when the nearest wall is a side wall), so the `default` box hangs on the visible face, not on the far or a side one. The
        // facing stays `none`.
        var yawW = wallYaw
        let toCam = SIMD2(camMean.x - centroid.x, camMean.z - centroid.z)
        if simd_length(toCam) > 1e-3 {
          var bestDot = -Float.infinity
          for k in 0..<4 {
            let candidateYaw = wallYaw + Float(k) * .pi / 2
            let dot = sin(candidateYaw) * toCam.x + cos(candidateYaw) * toCam.y
            if dot > bestDot + 1e-4 { bestDot = dot; yawW = candidateYaw }
          }
        }
        candidate = atan2(sin(yawW), cos(yawW)); source = "wall"; facing = "none"
        flags.append(RoomProxy.roundKeys.contains(key) ? "round" : "lowAspect")
      }
    }
    var used = candidate
    if let current = yaw {
      if yawSource == "wall" && source != "wall" { yawPending = 0 }
      else if proxyAngleDiff(candidate, current) * 180 / .pi <= RoomProxy.hysteresisDeg { used = current; if vote { yawPending = 0 } }
      else if !vote { used = current }
      else { yawPending += 1; if yawPending >= 2 { yawPending = 0 } else { used = current } }
    }
    if used == candidate { yawSource = source }
    yaw = used
    return (wallIndex, facing)
  }

  /// Trimmed extent of sorted values with the unbiased estimator: the span between the `lo` and `hi` quantiles divided by their share (the occupied voxel centres of a
  /// dense interval are unbiased at both ends, so the old "+ one voxel" over-read short axes by 3 cm at 0.12 m), centred on their midpoint.
  static func trimmed(_ sorted: [Float], _ lo: Float, _ hi: Float) -> (mid: Float, span: Float) {
    let a = proxyQuantile(sorted, lo), b = proxyQuantile(sorted, hi)
    return ((a + b) / 2, (b - a) / (hi - lo))
  }
  /// The coverage (degrees) of the cameras' azimuths about `centre` in xz: 360 minus the largest gap between them.
  static func azimuthCoverage(views: [RoomDepthView], about centre: SIMD3<Float>) -> Float {
    let az = views.map { atan2($0.cam.z - centre.z, $0.cam.x - centre.x) }.sorted()
    guard az.count >= 2 else { return 0 }
    var gap = 2 * Float.pi - (az.last! - az.first!)
    for i in 1..<az.count { gap = max(gap, az[i] - az[i - 1]) }
    return max(0, (2 * .pi - gap) * 180 / .pi)
  }

  /// The component of the voxels that took a near-mode sample in the central part of the detection box (the item's own front surface), connected through 12 cm cells (26
  /// neighbours on that coarser grid, which bridges the 1-2 voxel gaps of a thinly sampled or grazing face): furniture behind the item (a sofa, a wall of shelves) is another
  /// component and stays out. With no seed voxel every voxel counts (flag `noSeed`). Membership only: the result does not depend on the order of any container.
  func ownComponent(cellMetres: Float = 0.12) -> [Bool]? {
    let size = max(1, Int((cellMetres / voxelSize).rounded()))
    func floorDiv(_ a: Int) -> Int { a >= 0 ? a / size : -((-a + size - 1) / size) }
    func key(_ x: Int, _ y: Int, _ z: Int) -> Int64 { (Int64(x + 1 << 20) << 42) | (Int64(y + 1 << 20) << 21) | Int64(z + 1 << 20) }
    var cellOf = [Int64](repeating: 0, count: voxels.count)
    var occupied = Set<Int64>(), visited = Set<Int64>(), stack: [(Int, Int, Int)] = []
    for i in voxels.indices {
      let v = voxels[i]
      let cx = floorDiv(Int(v.x)), cy = floorDiv(Int(v.y)), cz = floorDiv(Int(v.z))
      let k = key(cx, cy, cz)
      cellOf[i] = k; occupied.insert(k)
      if v.seed != 0, visited.insert(k).inserted { stack.append((cx, cy, cz)) }
    }
    guard !stack.isEmpty else { return nil }
    while let (cx, cy, cz) = stack.popLast() {
      for dx in -1...1 { for dy in -1...1 { for dz in -1...1 where dx != 0 || dy != 0 || dz != 0 {
        let k = key(cx + dx, cy + dy, cz + dz)
        if occupied.contains(k), visited.insert(k).inserted { stack.append((cx + dx, cy + dy, cz + dz)) }
      } } }
    }
    return cellOf.map { visited.contains($0) }
  }

  /// Fits the store (see `chooseYaw`): the own component's supported voxels, robust extents in the box frame (unbiased trimmed spans: 3 % / 97 % horizontal, 1 % / 99 %
  /// vertical), the support snap of the bottom, the status per axis and the source. Mutates only the yaw state (hysteresis; `vote: false` refits without counting as
  /// another consecutive vote, for the Done refit of a store that has no new data). The support bar scales with the cluster's ray face area.
  mutating func fit(scene: RoomProxyScene, ceilingHeight: Float, vote: Bool = true) -> RoomProxyFit {
    let vs = voxelSize
    var result = RoomProxyFit()
    result.frames = frames; result.views = views.count; result.spreadDeg = spread()
    result.capDrops = capDrops; result.coarse = coarse; result.driftResets = driftResets
    result.highShare = samplesN > 0 ? Float(highN) / Float(samplesN) : 0
    fitScene = SIMD4(scene.floor, scene.ceiling, 0, 0)
    if anchor == "WALL", let wi = scene.wall(id: surfaceId, position: ref) { fitScene = SIMD4(scene.floor, scene.ceiling, scene.walls[wi].origin.x, scene.walls[wi].origin.z) }
    result.rangeM = rangeN > 0 ? rangeSum / Float(rangeN) : 0
    if coarse { result.flags.append("coarse") }
    if capDrops > 0 { result.flags.append("capDrop") }
    if RoomProxy.thinKeys.contains(key) { result.flags.append("thin"); result.axes[2] = .clamped }
    // Support: in the item's own component, seen in two frames and with a supported neighbour (flying pixels and passers-by are single-frame).
    let component = ownComponent()
    if component == nil { result.flags.append("noSeed") }
    var centres: [SIMD3<Float>] = []
    centres.reserveCapacity(voxels.count)
    let minFrames = UInt8(RoomProxy.minSupportFrames)
    var supportedAll = 0
    for i in voxels.indices where voxels[i].frames >= minFrames {
      let v = voxels[i]
      var neighbour = false
      search: for dx in -1...1 { for dy in -1...1 { for dz in -1...1 where dx != 0 || dy != 0 || dz != 0 {
        if let j = find(Int(v.x) + dx, Int(v.y) + dy, Int(v.z) + dz), voxels[j].frames >= minFrames { neighbour = true; break search }
      } } }
      if neighbour { supportedAll += 1; if component?[i] ?? true { centres.append(centre(v)) } }
    }
    let supported = centres.count
    result.voxels = supported; result.supportedN = supportedAll; result.componentN = supported
    if capTouch >= max(3, samplesN / 50) { result.flags.append("bandCapped") }
    guard supported >= 3 else { return result }
    let spec = detectorClassRanges(key: key, anchor: anchor, ceilingHeight: ceilingHeight)
    let bar = max(RoomProxy.barMin, RoomProxy.barShare * faceArea / (vs * vs))
    let gate = frames >= RoomProxy.minFrames && Float(supported) >= bar
    let eps = RoomProxy.epsilon(result.rangeM > 0 ? result.rangeM : 2)
    var camMean = SIMD3<Float>.zero, viewDir = SIMD2<Float>.zero, centroid = SIMD3<Float>.zero
    for v in views {
      camMean += v.cam
      let xz = SIMD2(v.ray.x, v.ray.z), l = simd_length(xz)
      if l > 1e-4 { viewDir += xz / l }
    }
    if !views.isEmpty { camMean /= Float(views.count) }
    let viewLength = simd_length(viewDir)
    if viewLength > 1e-3 { viewDir /= viewLength }
    for c in centres { centroid += c }
    centroid /= Float(supported)
    result.azimuthDeg = Self.azimuthCoverage(views: views, about: centroid)
    guard let frame = chooseYaw(centres: centres, centroid: centroid, scene: scene, camMean: camMean, viewDir: viewDir, flags: &result.flags, vote: vote) else { return result }
    let yawUsed = yaw ?? 0
    result.yaw = yawUsed; result.yawSource = yawSource; result.facing = frame.facing
    let cosY = cos(yawUsed), sinY = sin(yawUsed)

    // Extents in the box frame: u along the width, n towards the camera (the front), up.
    var us: [Float] = [], ns: [Float] = [], ys: [Float] = []
    us.reserveCapacity(supported); ns.reserveCapacity(supported); ys.reserveCapacity(supported)
    for c in centres { us.append(c.x * cosY - c.z * sinY); ns.append(c.x * sinY + c.z * cosY); ys.append(c.y) }
    us.sort(); ns.sort(); ys.sort()
    let uExt = Self.trimmed(us, RoomProxy.extentLo, RoomProxy.extentHi)
    let yLo = proxyQuantile(ys, RoomProxy.verticalLo), yHi = proxyQuantile(ys, RoomProxy.verticalHi)
    let yExt = Self.trimmed(ys, RoomProxy.verticalLo, RoomProxy.verticalHi)
    let widthM = uExt.span, uMid = uExt.mid
    var bottom = yExt.mid - yExt.span / 2, top = yExt.mid + yExt.span / 2
    result.rawBottom = bottom - scene.floor; result.rawTop = top - scene.floor
    // A snap band of epsilon + one voxel + 4 cm: the lowest kept sample sits epsilon above its support and its voxel centre up to a voxel and some noise above that.
    let snapBand = eps + vs + RoomProxy.snapExtraM
    switch anchor {
    case "FLOOR":
      // Support snap: within the band of the highest support plane below the bottom (the floor, or the top face of a RoomPlan box under the item), the bottom IS that
      // plane; otherwise it stays measured (a podium), but never under 12 cm above the rejection band (then it is the floor, `lowBase`).
      var support = scene.floor, snap = "floor"
      for box in scene.boxes where box.top <= yLo + 0.03 && box.top > support {
        let l = box.object.inverse * SIMD4(centroid.x, box.top, centroid.z, 1)
        if abs(l.x) <= box.half.x, abs(l.z) <= box.half.z { support = box.top; snap = "box" }
      }
      if yLo - support <= snapBand { bottom = support; result.snap = snap }
      else if yLo - scene.floor - eps < RoomProxy.podiumMinM { bottom = scene.floor; result.snap = "floor"; result.flags.append("lowBase") }
      result.baseAboveFloor = max(0, bottom - scene.floor)
    case "CEILING":
      top = scene.ceiling
    default:
      // Only a curtain reaches the floor and the ceiling; any other wall item (an air conditioner 7 cm under the ceiling) keeps its measured bottom and top.
      if RoomProxy.wallSnapKeys.contains(key) {
        if yLo - scene.floor <= snapBand { bottom = scene.floor; result.flags.append("snapFloor") }
        if scene.ceiling - yHi <= snapBand { top = scene.ceiling; result.flags.append("snapCeiling") }
      }
    }
    let heightM = top - bottom
    // The third axis: the standoff of a wall item (back = the wall plane, one view is enough) or the horizontal depth of a floor or ceiling item. A free-standing one is
    // measured only from voxels behind the front face (`rest`), and only with the evidence below; otherwise it is the class constant (or w for a round class), `default`.
    var depth: Float, nMid: Float, front: Float = 0, nWall: Float = 0, depthMeasurable = gate
    if anchor == "WALL", let wi = frame.wall {
      let w = scene.walls[wi]
      nWall = w.origin.x * sinY + w.origin.z * cosY
      // The standoff is the front face's voxel centre (p97). In a coarse (8 cm) store the noise tail fills the next cell out and that centre reads up to 6 cm too far (0.200 for a
      // 0.14 curtain): half a voxel is taken off, which keeps the error under the 5 cm target.
      depth = max(0, proxyQuantile(ns.map { $0 - nWall }.sorted(), RoomProxy.extentHi) - (coarse ? vs / 2 : 0)); nMid = nWall + depth / 2
      result.frontN = depth
    } else {
      let nExt = Self.trimmed(ns, RoomProxy.extentLo, RoomProxy.extentHi)
      front = nExt.mid + nExt.span / 2
      var back = nExt.mid - nExt.span / 2
      let centroidN = centroid.x * sinY + centroid.z * cosY
      result.frontN = front - centroidN
      let band = max(RoomProxy.wallBackM, eps + vs)
      var wallBacked: Float?
      for w in scene.walls {
        guard abs(w.normal.x * sinY + w.normal.z * cosY) >= cos(RoomProxy.wallBackAngleDeg * .pi / 180) else { continue }
        let plane = w.origin.x * sinY + w.origin.z * cosY
        guard plane <= back + 0.02, back - plane <= band, plane < front - 0.05 else { continue }
        if wallBacked == nil || abs(back - plane) < abs(back - wallBacked!) { wallBacked = plane }
      }
      let rest = ns.filter { $0 < front - RoomProxy.restGapVoxels * vs }
      result.restN = rest.count
      let restEnough = rest.count >= max(RoomProxy.restMin, Int((RoomProxy.restShare * Float(supported)).rounded(.up)))
      if let plane = wallBacked { back = plane; result.flags.append("wallBacked"); result.facing = "wall" }
      else if RoomProxy.roundKeys.contains(key) {
        if result.azimuthDeg < RoomProxy.roundAzimuthDeg || rest.count < RoomProxy.restMin { depthMeasurable = false }
        else { back = Self.restEdge(rest) }
      } else if result.spreadDeg < RoomProxy.spreadDeg || !restEnough { depthMeasurable = false }
      else { back = Self.restEdge(rest) }
      depth = front - back; nMid = (front + back) / 2
    }
    // `roomHigh`: the range's upper bound is the ceiling, not a class maximum: an item as tall as the room (a floor-to-ceiling curtain) is not "two objects fused".
    func status(_ value: inout Float, _ range: ClosedRange<Float>, _ measurable: Bool, roomHigh: Bool = false) -> RoomProxyAxis {
      guard measurable else { return .default }
      if value < range.lowerBound { value = range.lowerBound; return .clamped }
      if roomHigh { if value > range.upperBound + 0.02 { value = range.upperBound; return .clamped }; return .measured }
      if value >= range.upperBound * RoomProxy.oversizeShare { value = min(value, range.upperBound); return .clamped }
      return .measured
    }
    result.rawSize = SIMD3(widthM, top - bottom, depth)
    if rayWidth > 0, widthM > RoomProxy.touchingShare * rayWidth + RoomProxy.touchingSlackM { result.flags.append("touching") }
    // Slender: an item narrower than 3 voxels (a lamp pole) is below the resolution, and its nearer upper part falls outside the foreground band (a tall thin item seen
    // from above reads half its height): no axis is measured.
    let slender = rayWidth > 0 && rayWidth < RoomProxy.slenderVoxels * vs
    if slender { result.flags.append("slender") }
    result.rayWidth = rayWidth; result.rayWidthP90 = rayWidthP90
    var w = widthM, h = heightM, d = depth
    // Only a curtain can be as tall as the room; a cabinet that reaches the ceiling is `clamped` and `oversize` in any room height.
    let heightIsRoom = RoomProxy.wallSnapKeys.contains(key) && abs(spec.height.upperBound - ceilingHeight) < 1e-3
    let wStatus = status(&w, spec.width, gate)
    let hStatus = status(&h, spec.height, gate, roomHigh: heightIsRoom)
    if (wStatus == .clamped && widthM >= spec.width.upperBound * RoomProxy.oversizeShare) || (hStatus == .clamped && !heightIsRoom && heightM >= spec.height.upperBound * RoomProxy.oversizeShare) {
      result.flags.append("oversize")
    }
    if result.flags.contains("bandCapped") { depthMeasurable = false }
    var dStatus = status(&d, RoomProxy.depthRange(key: key, anchor: anchor, widthUpper: spec.width.upperBound), depthMeasurable)
    if RoomProxy.thinKeys.contains(key) {
      dStatus = .clamped; d = detectorClassDepth(key: key, anchor: anchor, width: w)
    } else if dStatus == .default {
      let round = RoomProxy.roundKeys.contains(key)
      d = round ? w : detectorClassDepth(key: key, anchor: anchor, width: w); result.defaultFrom = round ? "round" : "class"
      nMid = anchor == "WALL" ? nWall + d / 2 : front - d / 2
    }
    result.axes = [wStatus, hStatus, dStatus]
    result.size = SIMD3(w, h, d)
    if anchor == "WALL" { result.standoff = d }
    result.center = SIMD3(uMid * cosY + nMid * sinY, (bottom + top) / 2, -uMid * sinY + nMid * cosY)
    // The smear: how far the fitted centre lies from where the cluster's own point puts it (a wall item's box stands off its wall point by d / 2, a floor item's cluster point
    // is its front-bottom edge, a ceiling item's is its centre in xz).
    let front2 = SIMD2(sinY, cosY)
    switch anchor {
    case "WALL": result.smearM = simd_distance(result.center, ref + SIMD3(front2.x, 0, front2.y) * (d / 2))
    case "FLOOR": result.smearM = simd_distance(SIMD2(result.center.x, result.center.z), SIMD2(ref.x, ref.z) - front2 * (d / 2))
    default: result.smearM = simd_distance(SIMD2(result.center.x, result.center.z), SIMD2(ref.x, ref.z))
    }
    let measured = wStatus == .measured && hStatus == .measured
    let kept = latched && wStatus != .default && hStatus != .default
    result.src = (measured || kept) && !RoomProxy.thinKeys.contains(key) ? "depth" : "ray"
    return result
  }
  /// The back face from the `rest` voxels (sorted): their 5 % quantile, extended by the trimmed share (the unbiased lower edge of the 5 % / 95 % span).
  static func restEdge(_ rest: [Float]) -> Float {
    let q = RoomProxy.restPercentile
    let lo = proxyQuantile(rest, q), hi = proxyQuantile(rest, 1 - q)
    return lo - q / (1 - 2 * q) * (hi - lo)
  }
  /// The largest horizontal angle between two admitted views' centre rays (degrees): looking up or down does not count.
  func spread() -> Float {
    var best: Float = 0
    for i in views.indices { for j in views.indices where j > i {
      let a = SIMD2(views[i].ray.x, views[i].ray.z), b = SIMD2(views[j].ray.x, views[j].ray.z)
      guard simd_length(a) > 1e-4, simd_length(b) > 1e-4 else { continue }
      best = max(best, proxyAngleDiff(atan2(a.y, a.x), atan2(b.y, b.x)) * 180 / .pi)
    } }
    return best
  }
}

// MARK: - The stores (observation, tick, snapshot)

struct RoomProxyStats {
  var frames = 0, detections = 0, noRaw = 0, aspectSkip = 0, noDepth = 0, rejected = 0, noWall = 0, thermalSkipped = 0
  var denied = 0, evicted = 0, driftReset = 0, fitDeferred = 0, fitTicks = 0
  /// Detections that got no store, by class key (the 96-store cap with nothing evictable).
  var deniedByKey: [String: Int] = [:]
  var bytesMax = 0, storesMax = 0
}

/// Queue-owned: the per-cluster stores (outside `DetectorCluster`, which every mark plan copies), keyed by `clusterId`. Slots keep insertion order, so every
/// iteration is deterministic; the dictionary is only ever a lookup.
struct RoomProxyStores {
  private(set) var slots: [RoomProxyStore] = []
  private var lookup: [String: Int] = [:]
  private(set) var stats = RoomProxyStats()
  private var frameCounter = 0
  private var lastScene: RoomProxyScene?
  private var lastTick: Double?
  private(set) var observeMs: [Double] = [], fitMs: [Double] = []
  var count: Int { slots.count }
  var bytes: Int { slots.reduce(0) { $0 + $1.bytes } }
  func store(_ clusterId: String) -> RoomProxyStore? { lookup[clusterId].map { slots[$0] } }
  #if DEBUG
  /// Host tests only: adopts a prepared store (the cost fixtures fill 96 stores without rendering).
  mutating func adoptForTest(_ s: RoomProxyStore) { lookup[s.clusterId] = slots.count; slots.append(s) }
  #endif
  mutating func countThermalSkip() { stats.thermalSkipped += 1 }
  /// Whether `tick` would run at frame time `t` (the caller builds the rank list only then).
  func tickDue(_ t: Double) -> Bool { lastTick.map { t - $0 >= RoomProxy.fitIntervalS } ?? true }
  mutating func recordCost(observe ms: Double) { observeMs.append(ms) }

  /// The slot of a cluster's store: the existing one, a new one while there is room, or the one of a cluster that has been outside the best 96 for 5 s or more and has
  /// no `depth` fit (evicted, counted). nil (counted `denied`) otherwise.
  private mutating func slot(for d: RoomProxyDetection, t: Double) -> Int? {
    if let i = lookup[d.clusterId] { return i }
    let fresh = RoomProxyStore(clusterId: d.clusterId, key: d.key, anchor: d.anchor, surfaceId: d.surfaceId, position: d.position)
    if slots.count < RoomProxy.maxStores { slots.append(fresh); lookup[d.clusterId] = slots.count - 1; stats.storesMax = max(stats.storesMax, slots.count); return slots.count - 1 }
    var victim: Int?
    for i in slots.indices {
      guard let since = slots[i].outsideSince, t - since >= RoomProxy.evictAfterS, !slots[i].latched else { continue }
      if victim == nil || since < slots[victim!].outsideSince! { victim = i }
    }
    guard let v = victim else { stats.denied += 1; stats.deniedByKey[d.key, default: 0] += 1; return nil }
    lookup.removeValue(forKey: slots[v].clusterId)
    slots[v] = fresh; lookup[d.clusterId] = v; stats.evicted += 1
    return v
  }

  /// One frame: at most 6 detections (4 at `fair`) of the shadow's best 8, chosen by need first (stores under 3 frames, then under 8, then the rest; a store that took 12
  /// detections and never reached 3 frames goes last), ties by score. Raw depth only; a frame whose depth and image aspects differ by more than 1 % is skipped.
  mutating func observe(_ f: RoomProxyFrame) {
    stats.frames += 1; frameCounter += 1
    lastScene = f.scene
    guard let map = f.raw else { stats.noRaw += 1; return }
    let depthAspect = Double(map.width) / Double(map.height), imageAspect = Double(f.camera.resolution.x / f.camera.resolution.y)
    guard imageAspect.isFinite, imageAspect > 0, abs(depthAspect / imageAspect - 1) <= RoomProxy.aspectTolerance else { stats.aspectSkip += 1; return }
    let frameId = UInt16(truncatingIfNeeded: frameCounter)
    let shadow = f.detections.sorted { $0.score != $1.score ? $0.score > $1.score : $0.id < $1.id }.prefix(RoomProxy.shadowCandidates)
    func need(_ d: RoomProxyDetection) -> Int {
      guard let i = lookup[d.clusterId] else { return 0 }
      let s = slots[i]
      if s.attempts >= RoomProxy.hopelessAttempts && s.frames < RoomProxy.minFrames { return 3 }
      return s.frames < RoomProxy.minFrames ? 0 : s.frames < 8 ? 1 : 2
    }
    let ordered = shadow.sorted { let a = need($0), b = need($1); return a != b ? a < b : $0.score != $1.score ? $0.score > $1.score : $0.id < $1.id }
    let cap = f.fair ? RoomProxy.fairDetections : RoomProxy.maxDetections
    var taken = 0
    var rects: [CGRect?]?
    let camera = f.camera, cam = camera.position
    for d in ordered where taken < cap {
      let stat = roomDepthStat(map, box: d.rect, keepNear: false)
      guard stat.ok else { stats.noDepth += 1; continue }
      var wall: Int?
      if d.anchor == "WALL" {
        wall = f.scene.wall(id: d.surfaceId, position: d.position)
        guard wall != nil else { stats.noWall += 1; continue }
      }
      guard let si = slot(for: d, t: f.t) else { continue }
      taken += 1; stats.detections += 1
      slots[si].attempts += 1
      // Drift: an established store (3 frames or more) is cleared when the cluster median jumps more than half the fuse radius away from the reference point. The
      // reference follows the median with a gain of 0.25, so a median that wanders gradually (a floor item's front-bottom hit moves round it as the owner walks; a young
      // cluster's median is still settling) never clears a store; only a jump does. A young store only follows.
      if slots[si].frames >= RoomProxy.minFrames, simd_distance(d.position, slots[si].ref) > 0.5 * d.radius {
        slots[si].reset(at: d.position); slots[si].driftResets += 1; stats.driftReset += 1
      } else { slots[si].ref += (d.position - slots[si].ref) * RoomProxy.refGain }
      // The RoomPlan boxes whose projection meets the 2D box, nearest first, at most 4: their faces (not their volume) are rejected.
      if rects == nil { rects = f.scene.boxes.map { roomVoteProjectedRect($0.object, camera: camera) } }
      var boxes: [(Int, Float)] = []
      for (i, r) in rects!.enumerated() { if let r, r.intersects(d.rect) { boxes.append((i, simd_distance(cam, f.scene.boxes[i].object.centre))) } }
      boxes.sort { $0.1 != $1.1 ? $0.1 < $1.1 : $0.0 < $1.0 }
      let boxIndices = boxes.prefix(RoomProxy.maxBoxesPerDetection).map(\.0)
      let accepted = sample(map: map, camera: camera, detection: d, near: stat.d, scene: f.scene, wall: wall, boxes: boxIndices, fair: f.fair, store: si, frameId: frameId)
      if accepted == 0 { stats.rejected += 1; continue }
      if slots[si].lastFrame != frameCounter { slots[si].frames += 1; slots[si].lastFrame = frameCounter }
      slots[si].faceArea = d.faceArea; if d.width > 0 { slots[si].rayWidths.append(d.width); if slots[si].rayWidths.count > 32 { slots[si].rayWidths.removeFirst() } }
      let centre = placementImageRay(u: Float(d.rect.midX) * camera.resolution.x, v: Float(d.rect.midY) * camera.resolution.y, intrinsics: camera.intrinsics, cameraTransform: camera.transform)
      slots[si].admitView(cam: cam, ray: centre.direction)
      if slots[si].dirtySince == nil { slots[si].dirtySince = f.t }
    }
  }

  /// The strided full-box pass of one detection (own pass: the shadow's statistics stay byte-identical): at most 256 reads (128 at `fair`), starting at a pixel
  /// phase that moves with the frame counter so successive frames read different pixels. Returns the number of samples that joined the store.
  private mutating func sample(map: RoomDepthMap, camera: RoomCropCamera, detection d: RoomProxyDetection, near: Float, scene: RoomProxyScene, wall: Int?, boxes: [Int],
                               fair: Bool, store si: Int, frameId: UInt16) -> Int {
    let rect = d.rect, w = map.width, h = map.height
    guard rect.width > 0, rect.height > 0, rect.width.isFinite, rect.height.isFinite else { return 0 }
    let x0 = max(0, Int((Float(rect.minX) * Float(w)).rounded(.down))), x1 = min(w - 1, Int((Float(rect.maxX) * Float(w)).rounded(.up)))
    let y0 = max(0, Int((Float(rect.minY) * Float(h)).rounded(.down))), y1 = min(h - 1, Int((Float(rect.maxY) * Float(h)).rounded(.up)))
    guard x1 >= x0, y1 >= y0 else { return 0 }
    let reads = fair ? RoomProxy.fairReads : RoomProxy.maxReads
    let stride = max(1, Int(ceil(sqrt(Double((x1 - x0 + 1) * (y1 - y0 + 1)) / Double(reads)))))
    let phaseX = frameCounter % stride, phaseY = (frameCounter / stride) % stride
    // Behind the near mode: the class's own depth along the ray (`bandBehind`); furniture behind the item is kept out by the own-component filter of the fit.
    let band = RoomProxy.bandBehind(key: d.key, anchor: d.anchor, width: d.width)
    let behind = band.behind
    let lo = max(RoomProxy.minDepth, near - RoomProxy.bandBehindM), hi = min(RoomProxy.maxDepth, near + behind)
    // Seed voxels: near-mode samples (within the near band) of the central 60 % of the box, the item's own front surface.
    let cxn = Float(rect.midX) * Float(w), cyn = Float(rect.midY) * Float(h), hwx = Float(rect.width) * RoomDepth.centralShare * Float(w) / 2, hhy = Float(rect.height) * RoomDepth.centralShare * Float(h) / 2
    let t = camera.transform, k = camera.intrinsics, res = camera.resolution
    let c0 = SIMD3(t.columns.0.x, t.columns.0.y, t.columns.0.z), c1 = SIMD3(t.columns.1.x, t.columns.1.y, t.columns.1.z), c2 = SIMD3(t.columns.2.x, t.columns.2.y, t.columns.2.z)
    let cam = camera.position, fx = k.columns.0.x, fy = k.columns.1.y, cx = k.columns.2.x, cy = k.columns.2.y
    let wallPlane = wall.map { scene.walls[$0] }
    let side: Float = wallPlane.map { simd_dot(cam - $0.origin, $0.normal) >= 0 ? 1 : -1 } ?? 1
    let boxList = boxes.map { scene.boxes[$0] }
    let confidence = map.confidence
    var accepted = 0, high = 0, capTouch = 0
    var rangeSum: Float = 0
    var y = y0 + phaseY
    while y <= y1 {
      var x = x0 + phaseX
      while x <= x1 {
        defer { x += stride }
        let i = y * w + x, z = map.depth[i]
        guard z.isFinite, z >= lo, z <= hi else { continue }
        if let confidence, confidence[i] < RoomDepth.minConfidence { continue }
        let u = (Float(x) + 0.5) / Float(w) * res.x, v = (Float(y) + 0.5) / Float(h) * res.y
        let p = c0 * ((u - cx) / fx * z) + c1 * (-(v - cy) / fy * z) - c2 * z + cam
        let eps = RoomProxy.epsilon(z)
        // The floor and ceiling planes (the item's own surface included: within epsilon, or beyond it).
        if p.y <= scene.floor + eps || p.y >= scene.ceiling - eps { continue }
        // Outside the live floor polygon by more than 10 cm (a terrace seen through glass, the sky).
        if !scene.edges.isEmpty {
          let xz = SIMD2(p.x, p.z)
          if !placementPolygonContains(xz, edges: scene.edges), placementPolygonEdgeDistance(xz, edges: scene.edges) > RoomProxy.footprintMarginM { continue }
        }
        // The cluster's own wall: within epsilon of it or behind it (a mirror's reflection, the view through glass).
        if let own = wallPlane, side * simd_dot(p - own.origin, own.normal) < eps { continue }
        var onWall = false
        for wl in scene.walls {
          let dv = p - wl.origin
          let along = min(wl.halfWidth, max(-wl.halfWidth, simd_dot(dv, wl.axis))), up = min(wl.halfHeight, max(-wl.halfHeight, dv.y))
          if simd_length_squared(dv - wl.axis * along - SIMD3(0, up, 0)) <= eps * eps { onWall = true; break }
        }
        if onWall { continue }
        // The faces of a RoomPlan box (a cabinet top the plant stands on, a sofa front): the surface, not the volume.
        var onBox = false
        for b in boxList {
          let l = b.object.inverse * SIMD4(p, 1)
          let out = SIMD3(abs(l.x) - b.half.x, abs(l.y) - b.half.y, abs(l.z) - b.half.z)
          let distance = max(out.x, max(out.y, out.z)) <= 0 ? -max(out.x, max(out.y, out.z)) : simd_length(simd_max(out, .zero))
          if distance <= eps { onBox = true; break }
        }
        if onBox { continue }
        let seed = abs(z - near) <= RoomDepth.nearBand && abs(Float(x) + 0.5 - cxn) <= hwx && abs(Float(y) + 0.5 - cyn) <= hhy
        slots[si].add(p, frame: frameId, seed: seed)
        accepted += 1; rangeSum += z
        if band.capped, z >= hi - 0.04 { capTouch += 1 }
        if let confidence, confidence[i] >= 2 { high += 1 }
      }
      y += stride
    }
    if accepted > 0 { slots[si].rangeSum += rangeSum; slots[si].rangeN += accepted; slots[si].samplesN += accepted; slots[si].highN += high; slots[si].capTouch += capTouch }
    return accepted
  }

  /// At most once per second (frame time): rank bookkeeping (when each store fell outside the best 96) and the fit of the dirty stores, oldest first, within 5 ms;
  /// the rest wait for the next tick (`fitDeferred`). A latched `depth` fit is never replaced by a `ray` one.
  mutating func tick(t: Double, topIds: [String]) {
    if let last = lastTick, t - last < RoomProxy.fitIntervalS { return }
    lastTick = t
    guard let scene = lastScene else { return }
    stats.fitTicks += 1
    let top = Set(topIds)
    for i in slots.indices {
      if top.contains(slots[i].clusterId) { slots[i].outsideSince = nil } else if slots[i].outsideSince == nil { slots[i].outsideSince = t }
    }
    let dirty = slots.indices.filter { slots[$0].dirtySince != nil }.sorted { (slots[$0].dirtySince!, $0) < (slots[$1].dirtySince!, $1) }
    let start = ProcessInfo.processInfo.systemUptime
    var done = 0
    for i in dirty {
      // At least `minFitsPerTick` stores a tick whatever the clock says (a -Onone dev build is 10-25 x slower, and a pure time budget starved it: 499 deferred), then the time budget.
      if done >= RoomProxy.minFitsPerTick, (ProcessInfo.processInfo.systemUptime - start) * 1000 >= RoomProxy.fitBudgetMs { stats.fitDeferred += dirty.count - done; break }
      let fit = slots[i].fit(scene: scene, ceilingHeight: scene.ceiling - scene.floor)
      apply(fit, to: i)
      done += 1
    }
    if done > 0 { fitMs.append((ProcessInfo.processInfo.systemUptime - start) * 1000) }
    stats.bytesMax = max(stats.bytesMax, bytes)
  }
  private mutating func apply(_ fit: RoomProxyFit, to i: Int) {
    slots[i].dirtySince = nil
    if slots[i].latched && fit.src != "depth" { slots[i].lastFit?.flags = fit.flags; slots[i].lastFit?.rayWidth = fit.rayWidth; slots[i].lastFit?.rayWidthP90 = fit.rayWidthP90; return }
    slots[i].lastFit = fit
    if fit.src == "depth" { slots[i].latched = true }
  }

  /// A merged lead's fit: the union of its members' stores (read-only), re-keyed on the lead's grid at the coarser of the members' resolutions. Voxels that fall
  /// together add their hits and combine their frames as in one store; the union is capped like one store. Views admit in member order; the frame count is the
  /// largest of the members (they saw the same frames).
  func union(lead leadId: String, members: [String], faceArea: Float, rayWidth: Float = 0) -> RoomProxyStore? {
    let ids = [leadId] + members
    let parts = ids.compactMap { store($0) }
    guard let base = parts.first else { return nil }
    var out = RoomProxyStore(clusterId: leadId, key: base.key, anchor: base.anchor, surfaceId: base.surfaceId, position: base.origin)
    out.voxelSize = parts.map(\.voxelSize).max() ?? RoomProxy.voxelM
    out.yaw = base.yaw; out.yawSource = base.yawSource; out.yawPending = base.yawPending; out.latched = base.latched
    out.faceArea = faceArea; out.rayWidth = rayWidth
    for part in parts {
      for v in part.voxels { out.merge(part.centre(v), hits: v.hits, last: v.last, frames: v.frames, seed: v.seed) }
      out.frames = max(out.frames, part.frames); out.rangeSum += part.rangeSum; out.rangeN += part.rangeN; out.attempts += part.attempts
      out.highN += part.highN; out.samplesN += part.samplesN; out.driftResets += part.driftResets
      for view in part.views { out.admitView(cam: view.cam, ray: view.ray) }
    }
    return out
  }
}

// MARK: - Rows (the only thing that leaves this file)

func proxyRow(_ fit: RoomProxyFit, ray: DetectorClusterBox?, on: Bool) -> [String: Any] {
  var row: [String: Any] = ["src": fit.src, "axes": fit.axes.map(\.rawValue), "frames": fit.frames, "voxels": fit.voxels, "views": fit.views,
    "spreadDeg": fit.spreadDeg, "yawSource": fit.yawSource, "facing": fit.facing, "flags": fit.flags]
  if on { row["on"] = true }
  if fit.unionOf > 1 { row["union"] = fit.unionOf }
  if fit.size.x > 0 || fit.restN > 0 || fit.voxels > 0 {
    row["raw"] = ["size": [fit.rawSize.x, fit.rawSize.y, fit.rawSize.z], "bottom": fit.rawBottom, "top": fit.rawTop] as [String: Any]
    row["frontN"] = fit.frontN; row["restN"] = fit.restN; row["azimuthDeg"] = fit.azimuthDeg; row["smearM"] = fit.smearM
    row["componentN"] = fit.componentN; row["supportedN"] = fit.supportedN; row["rayWidth"] = fit.rayWidth; row["rayWidthP90"] = fit.rayWidthP90
  }
  row["highShare"] = fit.highShare; row["rangeM"] = fit.rangeM; row["capDrops"] = fit.capDrops; row["coarse"] = fit.coarse; row["driftResets"] = fit.driftResets
  row["wallBacked"] = fit.flags.contains("wallBacked")
  if let defaultFrom = fit.defaultFrom { row["defaultFrom"] = defaultFrom }
  if let base = fit.baseAboveFloor { row["baseAboveFloor"] = base }
  if let standoff = fit.standoff { row["standoff"] = standoff }
  if let snap = fit.snap { row["snap"] = snap }
  func box(_ center: SIMD3<Float>, _ size: SIMD3<Float>, _ yaw: Float) -> [String: Any] { ["center": [center.x, center.y, center.z], "size": [size.x, size.y, size.z], "yaw": yaw] }
  let fitted = fit.size.x > 0
  if fit.src == "depth" {
    row["box"] = box(fit.center, fit.size, fit.yaw)
    if let ray {
      row["deltaVsRay"] = ["center": simd_distance(fit.center, ray.center), "size": [fit.size.x - ray.size.x, fit.size.y - ray.size.y, fit.size.z - ray.size.z],
        "yaw": proxyAngleDiff(fit.yaw, ray.yaw) * 180 / .pi] as [String: Any]
    }
  } else {
    if let ray { row["box"] = box(ray.center, ray.size, ray.yaw) }
    if fitted { row["fit"] = box(fit.center, fit.size, fit.yaw) }
  }
  return row
}
/// The ray box of a (marked) cluster exactly as the crop recorder builds it, for `deltaVsRay`.
func proxyRayBox(_ c: DetectorCluster, liveWalls: [RoomWallSnapshot], ceilingHeight: Float) -> DetectorClusterBox? {
  guard let key = c.entry.key else { return nil }
  var normal: SIMD3<Float>?
  if c.surface == "wall" {
    guard let hit = detectorSurfaceHit(surface: c.surface, surfaceId: c.surfaceId, position: c.position, liveWalls: liveWalls) else { return nil }
    normal = hit.normal
  }
  return detectorClusterBox(clusterId: c.clusterId, key: key, surface: c.surface, position: c.position, size: c.size, view: c.view, wallNormal: normal,
    ceilingHeight: ceilingHeight, confidence: c.maxScore, observations: c.n)
}
/// Adds `proxy` to the rows by `clusterId`. With no proxy rows the input comes back unchanged (the shadow switch off: the block is exactly the old one).
func proxyAttachRows(_ rows: [[String: Any]], proxy: [String: [String: Any]]) -> [[String: Any]] {
  guard !proxy.isEmpty else { return rows }
  return rows.map { row in
    guard let id = row["clusterId"] as? String, let p = proxy[id] else { return row }
    var out = row; out["proxy"] = p; return out
  }
}

struct RoomProxySnapshot {
  var rows: [String: [String: Any]] = [:]
  var stats: [String: Any] = [:]
}
extension RoomProxyStores {
  /// At Done, off the per-frame path: every store is fitted once (all at most 96), then each merged lead (`mergedInto`: absorbed index -> lead index of `clusters`,
  /// the plan's own map) gets the fit of the union of its members' stores. `clusters` are the plan's output (a lead carries the union size). Returns the rows by
  /// `clusterId` and `stats.proxy`.
  mutating func snapshot(clusters: [DetectorCluster], mergedInto: [Int: Int], scene: RoomProxyScene, liveWalls: [RoomWallSnapshot],
                         costMs: [String: Any], fitCostMs: [String: Any]) -> RoomProxySnapshot {
    let start = ProcessInfo.processInfo.systemUptime
    let height = scene.ceiling - scene.floor
    // Only the dirty stores are refitted (the cached fit of every other store is reused): a dev build at -Onone spent 274 ms refitting 96 full stores, which eats into the 3 s
    // Done timeout. A store that never got a fit is fitted too (cheap: it has no supported voxels).
    var refit = 0, deferred = 0
    // Candidates: dirty stores, stores never fitted, and stores whose room moved more than 2 cm since their last fit; oldest dirty first (the others after, by slot).
    func stale(_ s: RoomProxyStore) -> Bool {
      guard let f = s.fitScene else { return true }
      if abs(f.x - scene.floor) > RoomProxy.sceneMoveM || abs(f.y - scene.ceiling) > RoomProxy.sceneMoveM { return true }
      if s.anchor == "WALL", let wi = scene.wall(id: s.surfaceId, position: s.ref) {
        return simd_distance(SIMD2(f.z, f.w), SIMD2(scene.walls[wi].origin.x, scene.walls[wi].origin.z)) > RoomProxy.sceneMoveM
      }
      return false
    }
    let candidates = slots.indices.filter { slots[$0].dirtySince != nil || slots[$0].lastFit == nil || stale(slots[$0]) }
      .sorted { (slots[$0].dirtySince ?? .infinity, $0) < (slots[$1].dirtySince ?? .infinity, $1) }
    for i in candidates {
      if refit > 0, (ProcessInfo.processInfo.systemUptime - start) * 1000 >= RoomProxy.snapshotBudgetMs { deferred += 1; continue }
      refit += 1
      let fit = slots[i].fit(scene: scene, ceilingHeight: height, vote: slots[i].dirtySince != nil)
      apply(fit, to: i)
    }
    var fits: [String: RoomProxyFit] = [:]
    for s in slots { if let fit = s.lastFit { fits[s.clusterId] = fit } }
    // Merged leads: the union of the members' stores (absorbed indices ascending, so the order is the plan's).
    var members: [Int: [Int]] = [:]
    for absorbed in mergedInto.keys.sorted() { members[mergedInto[absorbed]!, default: []].append(absorbed) }
    var unions = 0
    for lead in members.keys.sorted() where lead < clusters.count {
      let ids = members[lead]!.filter { $0 < clusters.count }.map { clusters[$0].clusterId }
      let leadCluster = clusters[lead]
      guard var u = union(lead: leadCluster.clusterId, members: ids, faceArea: leadCluster.size.x * leadCluster.size.y, rayWidth: leadCluster.size.x) else { continue }
      var fit = u.fit(scene: scene, ceilingHeight: height)
      fit.memberHash = proxyMemberHash([leadCluster.clusterId] + ids)
      fit.unionOf = 1 + ids.filter { store($0) != nil }.count
      if let own = fits[leadCluster.clusterId], own.src == "depth", fit.src != "depth" { fit = own }
      fits[leadCluster.clusterId] = fit; unions += 1
    }
    var out = RoomProxySnapshot()
    var measured: [String: [Int]] = [:]
    for c in clusters {
      guard let fit = fits[c.clusterId] else { continue }
      out.rows[c.clusterId] = proxyRow(fit, ray: proxyRayBox(c, liveWalls: liveWalls, ceilingHeight: height), on: c.entry.proxyBox == true)
    }
    // Measured share per anchor, over the stores' own fits (one count per store, in slot order).
    for s in slots {
      guard let fit = s.lastFit else { continue }
      var row = measured[s.anchor] ?? [0, 0, 0, 0, 0]
      row[0] += 1
      if fit.src == "depth" { row[1] += 1 }
      for (axis, status) in fit.axes.enumerated() where status == .measured { row[2 + min(axis, 2)] += 1 }
      measured[s.anchor] = row
    }
    var stats: [String: Any] = ["stores": slots.count, "evicted": self.stats.evicted, "denied": self.stats.denied, "noDepth": self.stats.noDepth, "noRaw": self.stats.noRaw,
      "rejected": self.stats.rejected, "noWall": self.stats.noWall, "aspectSkip": self.stats.aspectSkip, "fitDeferred": self.stats.fitDeferred, "driftReset": self.stats.driftReset,
      "thermalSkipped": self.stats.thermalSkipped, "frames": self.stats.frames, "detections": self.stats.detections, "fitTicks": self.stats.fitTicks,
      "bytesMax": max(self.stats.bytesMax, bytes), "storesMax": self.stats.storesMax, "unions": unions, "snapshotRefits": refit, "snapshotDeferred": deferred, "deniedByKey": self.stats.deniedByKey, "costMs": costMs, "fitMs": fitCostMs]
    var share: [String: Any] = [:]
    for anchor in measured.keys.sorted() { let r = measured[anchor]!; share[anchor] = ["stores": r[0], "depth": r[1], "w": r[2], "h": r[3], "d": r[4]] as [String: Int] }
    stats["measuredShare"] = share
    stats["snapshotMs"] = (ProcessInfo.processInfo.systemUptime - start) * 1000
    out.stats = stats
    return out
  }
}
