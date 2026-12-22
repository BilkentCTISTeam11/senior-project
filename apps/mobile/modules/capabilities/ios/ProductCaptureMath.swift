import Foundation
import simd

// OC-12 S4R-2 (docs/tasks/capture/OC-12-measured-skeleton.md §12.1.3-12.1.6): the guided product capture's pure
// arithmetic, no camera, no file and no UI, so tests/ProductCaptureMathTests.swift runs it on the host.
// World metres, ARKit axes (y up). The product frame: front +z, right +x, up +y; `yaw` turns product +z to world
// (sin yaw, 0, cos yaw), so product +x is world (cos yaw, 0, -sin yaw).

enum ProductCaptureMathLimits {
  /// Points this close above the floor are the floor (as `FLOOR_CLEARANCE` in packages/photo-model/src/fit/depth.ts).
  static let floorClearance = 0.01
  /// Depth used for the box: 0.2-4 m, high confidence only (as depth.ts).
  static let minDepth: Float = 0.2
  static let maxDepth: Float = 4
  static let minConfidence: UInt8 = 2
  /// Fewer points than this make no box (*assumption*, D6).
  static let minBoxPoints = 40
  /// The box's extents are the 2nd-98th percentiles of the points, so a few stray pixels do not grow it.
  static let lowPercentile = 0.02
  static let highPercentile = 0.98
  /// A measured size more than this share off the declared one is asked about at once (§12.1.3). The server's result
  /// card keeps this 3 % rule; the live question uses `liveDeclaredTolerance`.
  static let declaredTolerance = 0.03
  /// OC-12 §19 (device test 1): the live size question's tolerance. *Assumption* (D6): LiDAR (about ±1 cm), the mask's
  /// edge and the 2nd-98th percentile extents (which alone take about 4 % off a side seen face-on) put a soft armchair's
  /// live box well over 3 % off its typed size, so the question came at once; 10 % asks only about a real mismatch.
  static let liveDeclaredTolerance = 0.10
  /// OC-12 §19: the instance's points are kept within this horizontal radius of the product: 0.6 x the declared size's
  /// longer side + 0.15 m with a typed size, else `seedRadius`. *Assumption* (D6).
  static let seedRadiusShare = 0.6
  static let seedRadiusMargin = 0.15
  static let seedRadius = 1.2
  /// Steps from the tapped point to the product's centre (`productCaptureNearSeed`).
  static let seedCentrePasses = 3
  /// OC-12 §22.3 (W1.6, device test 4): the width and the depth come from horizontal bands this tall (m), from this height
  /// above the floor up (below it: the feet, castors and the floor's edge), each band holding at least the larger of
  /// `minBandPoints` and `minBandShare` of the box's points.
  static let bandHeight = 0.05
  static let bandStart = 0.10
  static let minBandPoints = 30
  static let minBandShare = 0.03
  /// OC-12 P2.1 (§12, §2.6): a silhouette edge pixel takes the median depth of the in-mask, high-confidence, in-range depth
  /// pixels within this many depth pixels (about 3.4 cm at 1.5 m on a 256 x 192 map; the seat front's low-confidence rim on
  /// t5 was about 2.4 cm wide). None that near: the edge pixel is dropped. *Assumption* (D6), not fitted to a capture.
  static let edgeDepthRadius = 4
}

/// OC-12 §22.3 (W1.6): the world heights the width and the depth lines are drawn at: the middle of the band each length
/// came from (the floor when the box took the pooled extents).
struct ProductCaptureBandHeights: Equatable {
  let width: Double
  let depth: Double
}

/// The angle (radians) in [-pi, pi).
func productCaptureWrap(_ angle: Double) -> Double {
  var a = angle.truncatingRemainder(dividingBy: 2 * .pi)
  if a >= .pi { a -= 2 * .pi }
  if a < -.pi { a += 2 * .pi }
  return a
}

/// The value at share `p` (0-1) of the sorted list (nearest rank); nil when empty.
func productCapturePercentile(_ sorted: [Double], _ p: Double) -> Double? {
  guard !sorted.isEmpty else { return nil }
  let rank = Int((p * Double(sorted.count - 1)).rounded())
  return sorted[min(max(rank, 0), sorted.count - 1)]
}

/// Product-frame coordinates (x right, z front) of a world offset from the box centre.
func productCaptureLocal(_ offset: SIMD3<Double>, yaw: Double) -> (x: Double, y: Double, z: Double) {
  (offset.x * cos(yaw) - offset.z * sin(yaw), offset.y, offset.x * sin(yaw) + offset.z * cos(yaw))
}

/// Of the four yaws that describe the same rectangle (yaw + k * 90°), the one whose front points most towards `viewer`
/// (the camera when the product was tapped); with `previous`, the one nearest it instead, so the front never flips
/// while the box is re-found. Returns the yaw and whether width and depth swap against the rectangle's first axis.
func productCaptureFrontYaw(_ yaw: Double, centre: SIMD3<Double>, viewer: SIMD3<Double>?, previous: Double?) -> (yaw: Double, swapped: Bool) {
  let candidates = (0..<4).map { k in (yaw: productCaptureWrap(yaw + Double(k) * .pi / 2), swapped: k % 2 == 1) }
  if let previous {
    return candidates.min { abs(productCaptureWrap($0.yaw - previous)) < abs(productCaptureWrap($1.yaw - previous)) }!
  }
  guard let viewer else { return candidates[0] }
  let toViewer = SIMD2(viewer.x - centre.x, viewer.z - centre.z)
  return candidates.max { simd_dot(SIMD2(sin($0.yaw), cos($0.yaw)), toViewer) < simd_dot(SIMD2(sin($1.yaw), cos($1.yaw)), toViewer) }!
}

/// OC-14 Finding B: the same rectangle with the front of its four yaws nearest `previous` (`productCaptureFrontYaw`), the
/// width and the depth swapped with a quarter turn. A box already fronted so comes back unchanged.
func productCaptureFronted(_ box: ProductCaptureBox, previous: Double) -> ProductCaptureBox {
  guard box.centre.count == 3 else { return box }
  let front = productCaptureFrontYaw(box.yaw, centre: SIMD3(box.centre[0], box.centre[1], box.centre[2]), viewer: nil, previous: previous)
  let size = front.swapped ? ProductCaptureSize(width: box.size.depth, depth: box.size.width, height: box.size.height) : box.size
  return ProductCaptureBox(centre: box.centre, size: size, yaw: front.yaw, floorY: box.floorY)
}

/// The product's box from its points: those more than `floorClearance` above `floorY`; the footprint's turn is the
/// least-area rectangle seen from above (1° steps over 90°, percentile extents of all the points pooled), the height runs
/// from the floor to the points' 98th percentile. The front faces `viewer` on the first estimate and stays nearest
/// `previousYaw` after. Nil with too few points.
/// OC-12 §22.3 (W1.6, device test 4): the width and the depth are no longer the pooled extents. On a dining chair the
/// dense, narrow backrest (54 % of the points, 33-38 cm wide) trimmed the 2nd-98th percentile of the pooled points to
/// 38.8 cm, under the 43-45 cm seat front edge. Each 5 cm band from 10 cm above the floor up that holds enough points
/// (`minBandPoints`, `minBandShare`) has its own 2nd-98th percentile extents along the rectangle's two axes; the width and
/// the depth are each the larger of the widest adjacent band pair's (the intersection of the two bands' extents, the
/// lowest of equal pairs; wave 1 review: one band's outliers do not widen it) and the pooled extent, the centre along each
/// axis that extent's middle. With no such pair (a low or sparse product) the pooled extents stay. `lines` are the
/// winning pairs' lower bands' heights (W1.6: the measure lines are drawn there; the floor where the pooled extent won).
/// OC-12 P2.1 (§12, §2.6, device test 5): `edges` are the product mask's silhouette edge points
/// (`productCaptureSilhouettePoints`: the mask's boundary back-projected at the nearest interior high-confidence depth). On
/// t5 the seat front's edge pixels fell below confidence 2 and the 2nd-98th percentile trimmed the rest: the band rule gave
/// 0.414 m for a 0.50 m chair. Edges only widen a band that already qualifies on its high-confidence points (to the
/// min/max of its percentile extents and its edge points); the rectangle's turn, the pooled extents and the bands'
/// qualification stay on `points`, so empty `edges` give the box as before. The adjacent pair's intersection still guards
/// a single band's outliers (an edge blob in one band does not widen the box). The height is the larger of the points'
/// 98th percentile and the edges' (the backrest's top edge, whose own pixels are often low confidence).
/// OC-12 P2 Code Review I4: an edge counts for the height only within the highest qualifying band's points' 2nd-98th
/// percentile distances along the horizontal view axis (`productCaptureViewDepthGuard`, the bands' guard): a mask spilt up
/// the wall behind (t5 still 0's backrest top) gave edges at the wall's depth above the product. No qualifying band: the
/// edges do not raise the height (they never make a band qualify either); no `viewer`: no guard, as the bands.
func productCaptureMeasuredBox(points: [SIMD3<Double>], edges: [SIMD3<Double>] = [], floorY: Double, viewer: SIMD3<Double>?,
                               previousYaw: Double?) -> (box: ProductCaptureBox, lines: ProductCaptureBandHeights)? {
  let above = points.filter { $0.x.isFinite && $0.y.isFinite && $0.z.isFinite && $0.y > floorY + ProductCaptureMathLimits.floorClearance }
  guard above.count >= ProductCaptureMathLimits.minBoxPoints else { return nil }
  let lo = ProductCaptureMathLimits.lowPercentile, hi = ProductCaptureMathLimits.highPercentile
  var best: (area: Double, angle: Double, a: (Double, Double), b: (Double, Double))?
  for step in 0..<90 {
    let angle = Double(step) * .pi / 180
    // The rectangle's first axis is world (cos angle, 0, -sin angle) and its second (sin angle, 0, cos angle).
    let us = above.map { $0.x * cos(angle) - $0.z * sin(angle) }.sorted()
    let vs = above.map { $0.x * sin(angle) + $0.z * cos(angle) }.sorted()
    guard let u0 = productCapturePercentile(us, lo), let u1 = productCapturePercentile(us, hi),
      let v0 = productCapturePercentile(vs, lo), let v1 = productCapturePercentile(vs, hi) else { return nil }
    let area = (u1 - u0) * (v1 - v0)
    if best == nil || area < best!.area - 1e-12 { best = (area, angle, (u0, u1), (v0, v1)) }
  }
  guard let rect = best else { return nil }
  let ys = above.map { $0.y }.sorted()
  guard var top = productCapturePercentile(ys, hi) else { return nil }
  let edgesAbove = edges.filter { $0.x.isFinite && $0.y.isFinite && $0.z.isFinite && $0.y > floorY + ProductCaptureMathLimits.floorClearance }
  // W1.6: the bands, on the pooled rectangle's turn (P2.1: widened by the silhouette's edges).
  let bands = productCaptureBands(above, floorY: floorY, angle: rect.angle, edges: edgesAbove, viewer: viewer)
  // I4: the height's edges, guarded on the highest qualifying band's points.
  if let topBand = bands.last {
    let group = above.filter { productCaptureBandIndex($0, floorY: floorY) == topBand.k }
    if let inView = productCaptureViewDepthGuard(group, viewer: viewer),
      let edgeTop = productCapturePercentile(edgesAbove.filter(inView).map { $0.y }.sorted(), hi) { top = max(top, edgeTop) }
  }
  let height = top - floorY
  // Coordinator decision (after the W1.6 review): per axis the larger of the widest band pair's extent and the pooled one,
  // so the rule only widens the box against the pooled one (a band seen face-on, or an L-shaped side profile such as a
  // backrest behind the seat, has a band depth near 0); the centre and the line's height come from the extent that won
  // (the pooled one: the floor).
  // OC-12 wave 1 Code Review (outliers): a single band's 2nd-98th percentile is not enough. 20 stray points (0.15 % of the
  // cloud) 0.30 m out within one band widened a 0.40 m column to 0.70 m. A length must hold in two adjacent qualifying
  // bands (k, k+1): the pair's extent is the intersection of their [lo, hi] (its length never more than the narrower
  // band's), its centre that intersection's middle, its line the lower band's middle; the widest pair wins (the lowest of
  // equal ones).
  let widest = { (pick: (ProductCaptureBand) -> (Double, Double), pooled: (Double, Double)) -> (extent: (Double, Double), y: Double) in
    var best: (extent: (Double, Double), y: Double)?
    for (lower, upper) in zip(bands, bands.dropFirst()) where upper.k == lower.k + 1 {
      let extent = (max(pick(lower).0, pick(upper).0), min(pick(lower).1, pick(upper).1))
      guard extent.1 > extent.0 else { continue }
      if best == nil || extent.1 - extent.0 > best!.extent.1 - best!.extent.0 { best = (extent, lower.y) }
    }
    guard let pair = best, pair.extent.1 - pair.extent.0 > pooled.1 - pooled.0 else { return (pooled, floorY) }
    return pair
  }
  let first = widest({ $0.a }, rect.a), second = widest({ $0.b }, rect.b)
  let a = first.extent, b = second.extent
  let firstY = first.y, secondY = second.y
  let u = (a.0 + a.1) / 2, v = (b.0 + b.1) / 2
  // Back from the rectangle's frame to world: x = u cos + v sin, z = -u sin + v cos.
  let centre = SIMD3(u * cos(rect.angle) + v * sin(rect.angle), floorY + height / 2, -u * sin(rect.angle) + v * cos(rect.angle))
  let front = productCaptureFrontYaw(rect.angle, centre: centre, viewer: viewer, previous: previousYaw)
  let along = a.1 - a.0, across = b.1 - b.0
  // With yaw = angle the product's x (width) is the rectangle's first axis and z (depth) its second.
  let size = ProductCaptureSize(width: front.swapped ? across : along, depth: front.swapped ? along : across, height: height)
  let box = ProductCaptureBox(centre: [centre.x, centre.y, centre.z], size: size, yaw: front.yaw, floorY: floorY)
  let lines = ProductCaptureBandHeights(width: front.swapped ? secondY : firstY, depth: front.swapped ? firstY : secondY)
  return box.isValid ? (box, lines) : nil
}

/// The box alone (`productCaptureMeasuredBox` without the lines' heights).
func productCaptureBox(points: [SIMD3<Double>], floorY: Double, viewer: SIMD3<Double>?, previousYaw: Double?) -> ProductCaptureBox? {
  productCaptureMeasuredBox(points: points, floorY: floorY, viewer: viewer, previousYaw: previousYaw)?.box
}

/// W1.6: the 5 cm bands from `bandStart` up that hold enough of `points` (all above the floor): each one's 2nd-98th
/// percentile extents along the rectangle's first axis (`a`) and second (`b`) at `angle`, its middle's world height and
/// its number from `bandStart` (`k`: two bands are adjacent when their numbers are), lowest band first.
typealias ProductCaptureBand = (y: Double, a: (Double, Double), b: (Double, Double), k: Int)

/// P2.1: `edges` (silhouette edge points) widen a qualifying band to the min/max of its percentile extents and the band's
/// edge points; they never make a band qualify. An edge carries the silhouette's sideways position only, its distance
/// being an interior depth: with a `viewer`, an edge whose distance along the horizontal view axis is outside the band's
/// points' 2nd-98th percentile distances along it is not used (a mask that spilt onto the wall behind put t5 still 0's backrest-top edges
/// at the wall's depth: the box 0.88 m deep).
func productCaptureBands(_ points: [SIMD3<Double>], floorY: Double, angle: Double, edges: [SIMD3<Double>] = [],
                         viewer: SIMD3<Double>? = nil) -> [ProductCaptureBand] {
  let l = ProductCaptureMathLimits.self
  let need = max(l.minBandPoints, Int((l.minBandShare * Double(points.count)).rounded(.up)))
  var groups: [Int: [SIMD3<Double>]] = [:], edgeGroups: [Int: [SIMD3<Double>]] = [:]
  for p in points { if let k = productCaptureBandIndex(p, floorY: floorY) { groups[k, default: []].append(p) } }
  for p in edges { if let k = productCaptureBandIndex(p, floorY: floorY) { edgeGroups[k, default: []].append(p) } }
  let alongA = { (p: SIMD3<Double>) in p.x * cos(angle) - p.z * sin(angle) }, alongB = { (p: SIMD3<Double>) in p.x * sin(angle) + p.z * cos(angle) }
  return groups.keys.sorted().compactMap { k in
    guard let group = groups[k], group.count >= need else { return nil }
    let us = group.map(alongA).sorted()
    let vs = group.map(alongB).sorted()
    guard var u0 = productCapturePercentile(us, l.lowPercentile), var u1 = productCapturePercentile(us, l.highPercentile),
      var v0 = productCapturePercentile(vs, l.lowPercentile), var v1 = productCapturePercentile(vs, l.highPercentile) else { return nil }
    guard let inView = productCaptureViewDepthGuard(group, viewer: viewer) else { return nil }
    for e in edgeGroups[k] ?? [] where inView(e) {
      let u = alongA(e), v = alongB(e)
      u0 = min(u0, u); u1 = max(u1, u); v0 = min(v0, v); v1 = max(v1, v)
    }
    return (floorY + l.bandStart + (Double(k) + 0.5) * l.bandHeight, (u0, u1), (v0, v1), k)
  }
}

/// W1.6: the number of the 5 cm band (from `bandStart` above the floor) a point is in; nil below `bandStart`.
func productCaptureBandIndex(_ p: SIMD3<Double>, floorY: Double) -> Int? {
  let l = ProductCaptureMathLimits.self, above = p.y - floorY - l.bandStart
  return above >= 0 ? Int((above / l.bandHeight).rounded(.down)) : nil
}

/// P2.1 (I4: shared by the bands and the height): whether an edge point lies within `points`' 2nd-98th percentile distances
/// along the horizontal view axis, from `viewer` to the points' mean (not to each point: an edge at the side is farther
/// from the viewer than the points at the same depth). No `viewer` (or the mean straight above it): every edge passes.
/// Nil with no points.
func productCaptureViewDepthGuard(_ points: [SIMD3<Double>], viewer: SIMD3<Double>?) -> ((SIMD3<Double>) -> Bool)? {
  guard !points.isEmpty else { return nil }
  let l = ProductCaptureMathLimits.self
  let mean = points.reduce(SIMD3<Double>(repeating: 0), +) / Double(points.count)
  let axis = viewer.map { SIMD2(mean.x - $0.x, mean.z - $0.z) }.flatMap { simd_length($0) > 1e-9 ? simd_normalize($0) : nil }
  let distance = { (p: SIMD3<Double>) in viewer.flatMap { o in axis.map { simd_dot(SIMD2(p.x - o.x, p.z - o.z), $0) } } ?? 0 }
  let ds = points.map(distance).sorted()
  guard let d0 = productCapturePercentile(ds, l.lowPercentile), let d1 = productCapturePercentile(ds, l.highPercentile) else { return nil }
  return { (d0...d1).contains(distance($0)) }
}

/// OC-12 P2.1 (§12, §2.6): the product mask's silhouette edge points in world metres. A mask (row-major, `maskWidth` x
/// `maskHeight`, over the whole image as the depth map is; `label` marks the product) pixel is an edge when a 4-neighbour
/// is outside the mask (the frame's border is not an edge: the product may go on beyond it). Its point lies on the
/// boundary (half a mask pixel towards the outside neighbours), back-projected with the depth map's `intrinsics` and
/// camera-to-world `transform` at the median depth of the depth pixels within `edgeDepthRadius` that are in the mask, at
/// high confidence and 0.2-4 m (the interior's depth: the one nearest the edge is the likeliest to be a mixed pixel of the
/// background, which on t5 still 0 put a backrest-top edge 0.4 m deep); never the edge pixel's own depth, and a
/// low-confidence pixel never gives the depth (an edge with none near is dropped). `confidence` nil: every in-range pixel counts, as `productCapturePoints`.
func productCaptureSilhouettePoints(depth: [Float], confidence: [UInt8]?, width: Int, height: Int, intrinsics: [Double], transform: [Double],
                                    mask: [UInt8], maskWidth: Int, maskHeight: Int, label: UInt8) -> [SIMD3<Double>] {
  guard width > 0, height > 0, depth.count == width * height, confidence.map({ $0.count == width * height }) ?? true,
    intrinsics.count == 4, intrinsics[0] > 0, intrinsics[1] > 0, transform.count == 16,
    maskWidth > 1, maskHeight > 1, mask.count == maskWidth * maskHeight, label != 0 else { return [] }
  let l = ProductCaptureMathLimits.self
  let inMask = { (x: Int, y: Int) in mask[y * maskWidth + x] == label }
  // A depth pixel usable for an edge's depth: its centre in the mask, high confidence, in range.
  var usable = [Bool](repeating: false, count: width * height)
  for v in 0..<height {
    let my = min(maskHeight - 1, (v * maskHeight) / height)
    for u in 0..<width {
      let i = v * width + u, d = depth[i]
      guard d >= l.minDepth, d <= l.maxDepth else { continue }
      if let confidence, confidence[i] < l.minConfidence { continue }
      usable[i] = inMask(min(maskWidth - 1, (u * maskWidth) / width), my)
    }
  }
  let r = l.edgeDepthRadius
  let sx = Double(width) / Double(maskWidth), sy = Double(height) / Double(maskHeight)
  let m = transform
  var out: [SIMD3<Double>] = []
  for y in 1..<(maskHeight - 1) {
    for x in 1..<(maskWidth - 1) where inMask(x, y) {
      let left = !inMask(x - 1, y), right = !inMask(x + 1, y), up = !inMask(x, y - 1), down = !inMask(x, y + 1)
      guard left || right || up || down else { continue }
      // The boundary point in mask pixels, then in depth pixels (continuous: pixel u covers [u, u + 1)).
      let bx = Double(x) + 0.5 + 0.5 * ((right ? 1 : 0) - (left ? 1 : 0)), by = Double(y) + 0.5 + 0.5 * ((down ? 1 : 0) - (up ? 1 : 0))
      let du = bx * sx, dv = by * sy
      let cu = min(width - 1, Int(du)), cv = min(height - 1, Int(dv))
      var near: [Float] = []
      for v in max(0, cv - r)...min(height - 1, cv + r) {
        for u in max(0, cu - r)...min(width - 1, cu + r) where usable[v * width + u] && (u - cu) * (u - cu) + (v - cv) * (v - cv) <= r * r {
          near.append(depth[v * width + u])
        }
      }
      guard !near.isEmpty else { continue }
      near.sort()
      let z = Double(near[near.count / 2])
      let cx = (du - intrinsics[2]) / intrinsics[0] * z, cy = -(dv - intrinsics[3]) / intrinsics[1] * z
      out.append(SIMD3(m[0] * cx + m[4] * cy + m[8] * -z + m[12], m[1] * cx + m[5] * cy + m[9] * -z + m[13], m[2] * cx + m[6] * cy + m[10] * -z + m[14]))
    }
  }
  return out
}

/// P2.1: the edge points the live box keeps, as `productCaptureNearSeed` keeps the points: above the floor and within
/// `radius` (horizontally) of `centre`.
func productCaptureNearSeedEdges(_ edges: [SIMD3<Double>], centre: SIMD2<Double>, radius: Double, floorY: Double) -> [SIMD3<Double>] {
  edges.filter { $0.x.isFinite && $0.y.isFinite && $0.z.isFinite && $0.y > floorY + ProductCaptureMathLimits.floorClearance
    && simd_length(SIMD2($0.x, $0.z) - centre) <= radius }
}

/// A box of the declared size standing on the floor at `seed` (the tapped point), its front towards `viewer`: the box
/// when the product's depth is too weak (chrome, glass, black) but its size was typed.
/// OC-14 Finding B: with `previous` (the capture's prior front, walk mode) the front takes that yaw instead of the viewer's.
func productCaptureDeclaredBox(seed: SIMD3<Double>, floorY: Double, declared: ProductCaptureSize, viewer: SIMD3<Double>,
                               previous: Double? = nil) -> ProductCaptureBox? {
  let yaw = previous ?? atan2(viewer.x - seed.x, viewer.z - seed.z)
  let box = ProductCaptureBox(centre: [seed.x, floorY + declared.height / 2, seed.z], size: declared, yaw: yaw, floorY: floorY)
  return box.isValid ? box : nil
}

/// The camera relative to the product (§12.1.5): azimuth from the front axis (0 front, +90 the product's right side,
/// -90 its left, ±180 the back), elevation above the box centre and the distance to it. Degrees and metres.
struct ProductCapturePose: Equatable {
  let azimuth: Double
  let elevation: Double
  let distance: Double
}

func productCapturePose(camera: SIMD3<Double>, box: ProductCaptureBox) -> ProductCapturePose? {
  guard box.isValid, camera.x.isFinite, camera.y.isFinite, camera.z.isFinite else { return nil }
  let centre = SIMD3(box.centre[0], box.centre[1], box.centre[2])
  let local = productCaptureLocal(camera - centre, yaw: box.yaw)
  let horizontal = (local.x * local.x + local.z * local.z).squareRoot()
  let distance = simd_length(camera - centre)
  guard distance > 1e-6 else { return nil }
  return ProductCapturePose(azimuth: atan2(local.x, local.z) * 180 / .pi, elevation: atan2(local.y, horizontal) * 180 / .pi,
                            distance: distance)
}

/// How far the camera must turn to look at the box centre, in degrees: `pitch` > 0 when the centre is above the view's
/// middle (tilt up), `yaw` > 0 when it is to the right. `forward` is the camera's viewing direction (its -z).
func productCaptureAim(camera: SIMD3<Double>, forward: SIMD3<Double>, target: SIMD3<Double>) -> (pitch: Double, yaw: Double)? {
  let to = target - camera
  guard simd_length(to) > 1e-6, simd_length(forward) > 1e-6 else { return nil }
  let pitchOf = { (v: SIMD3<Double>) in atan2(v.y, (v.x * v.x + v.z * v.z).squareRoot()) }
  let headingOf = { (v: SIMD3<Double>) in atan2(v.x, -v.z) }
  return ((pitchOf(to) - pitchOf(forward)) * 180 / .pi, productCaptureWrap(headingOf(to) - headingOf(forward)) * 180 / .pi)
}

/// The rotation between two camera-to-world matrices (column-major 16 numbers) per second, in degrees; nil when `dt`
/// is not positive or a matrix is malformed.
func productCaptureAngularRate(_ previous: [Double], _ current: [Double], dt: Double) -> Double? {
  guard previous.count == 16, current.count == 16, dt > 0, dt.isFinite else { return nil }
  let r = { (m: [Double]) in simd_double3x3(SIMD3(m[0], m[1], m[2]), SIMD3(m[4], m[5], m[6]), SIMD3(m[8], m[9], m[10])) }
  let delta = r(current) * r(previous).transpose
  let trace = delta[0][0] + delta[1][1] + delta[2][2]
  let angle = acos(min(1, max(-1, (trace - 1) / 2)))
  return angle * 180 / .pi / dt
}

/// A world point seen by a camera: pixel coordinates in an image of `width` x `height` with intrinsics [fx, fy, cx, cy]
/// in that image's pixels; nil behind the camera.
func productCaptureProject(_ point: SIMD3<Double>, transform: [Double], intrinsics: [Double]) -> (u: Double, v: Double)? {
  guard transform.count == 16, intrinsics.count == 4 else { return nil }
  let m = simd_double4x4(SIMD4(transform[0], transform[1], transform[2], transform[3]), SIMD4(transform[4], transform[5], transform[6], transform[7]),
                         SIMD4(transform[8], transform[9], transform[10], transform[11]), SIMD4(transform[12], transform[13], transform[14], transform[15]))
  let c = m.inverse * SIMD4(point.x, point.y, point.z, 1)
  guard c.z < -1e-6 else { return nil }
  return (intrinsics[0] * c.x / -c.z + intrinsics[2], intrinsics[1] * -c.y / -c.z + intrinsics[3])
}

/// The world points of a depth map (row-major metres, `width` x `height`) whose pixel `keep` accepts: high confidence,
/// 0.2-4 m. `intrinsics` are in depth pixels, `transform` camera-to-world column-major; every `step`-th pixel.
func productCapturePoints(depth: [Float], confidence: [UInt8]?, width: Int, height: Int, intrinsics: [Double], transform: [Double],
                          step: Int = 1, keep: (Int, Int) -> Bool) -> [SIMD3<Double>] {
  guard width > 0, height > 0, depth.count == width * height, confidence.map({ $0.count == width * height }) ?? true,
    intrinsics.count == 4, intrinsics[0] > 0, intrinsics[1] > 0, transform.count == 16, step > 0 else { return [] }
  let m = transform
  var out: [SIMD3<Double>] = []
  for v in stride(from: 0, to: height, by: step) {
    for u in stride(from: 0, to: width, by: step) {
      let i = v * width + u
      let d = depth[i]
      guard d >= ProductCaptureMathLimits.minDepth, d <= ProductCaptureMathLimits.maxDepth else { continue }
      if let confidence, confidence[i] < ProductCaptureMathLimits.minConfidence { continue }
      guard keep(u, v) else { continue }
      let z = Double(d)
      let x = (Double(u) + 0.5 - intrinsics[2]) / intrinsics[0] * z
      let y = -(Double(v) + 0.5 - intrinsics[3]) / intrinsics[1] * z
      out.append(SIMD3(m[0] * x + m[4] * y + m[8] * -z + m[12], m[1] * x + m[5] * y + m[9] * -z + m[13], m[2] * x + m[6] * y + m[10] * -z + m[14]))
    }
  }
  return out
}

/// Where a binary mask (row-major, nonzero = product) lies in its frame: the share of pixels set, and the margin, the
/// smallest gap between the mask's bounding box and a frame edge as a share of that side (0 when it touches an edge).
/// Nil when no pixel is set.
func productCaptureMaskPlacement(_ mask: [UInt8], width: Int, height: Int) -> (coverage: Double, margin: Double)? {
  guard width > 0, height > 0, mask.count == width * height else { return nil }
  var minX = width, minY = height, maxX = -1, maxY = -1, count = 0
  for y in 0..<height {
    for x in 0..<width where mask[y * width + x] != 0 {
      count += 1
      minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y)
    }
  }
  guard count > 0 else { return nil }
  let margins = [Double(minX) / Double(width), Double(width - 1 - maxX) / Double(width),
                 Double(minY) / Double(height), Double(height - 1 - maxY) / Double(height)]
  return (Double(count) / Double(width * height), margins.min()!)
}

/// A label map (row-major, `width` x `height`) reduced to a 0/255 mask of `label` with its long edge at most `maxEdge`
/// (nearest neighbour). Nil for a malformed map.
func productCaptureMask(labels: [UInt8], width: Int, height: Int, label: UInt8, maxEdge: Int) -> (mask: [UInt8], width: Int, height: Int)? {
  guard width > 0, height > 0, labels.count == width * height, maxEdge > 0, label != 0 else { return nil }
  let scale = min(1, Double(maxEdge) / Double(max(width, height)))
  let w = max(1, Int((Double(width) * scale).rounded())), h = max(1, Int((Double(height) * scale).rounded()))
  var out = [UInt8](repeating: 0, count: w * h)
  for y in 0..<h {
    let sy = min(height - 1, Int((Double(y) + 0.5) * Double(height) / Double(h)))
    for x in 0..<w {
      let sx = min(width - 1, Int((Double(x) + 0.5) * Double(width) / Double(w)))
      if labels[sy * width + sx] == label { out[y * w + x] = 255 }
    }
  }
  return (out, w, h)
}

/// The instance label at a pixel of a label map, or the label nearest to it within `radius` pixels; 0 when none.
func productCaptureLabel(at point: (x: Double, y: Double), labels: [UInt8], width: Int, height: Int, radius: Int) -> UInt8 {
  guard width > 0, height > 0, labels.count == width * height, point.x.isFinite, point.y.isFinite else { return 0 }
  let px = Int(point.x.rounded(.down)), py = Int(point.y.rounded(.down))
  let x0 = max(0, px - radius), x1 = min(width - 1, px + radius), y0 = max(0, py - radius), y1 = min(height - 1, py + radius)
  guard radius >= 0, x0 <= x1, y0 <= y1 else { return 0 }
  var best: (distance: Int, label: UInt8)?
  for y in y0...y1 {
    for x in x0...x1 {
      let label = labels[y * width + x]
      guard label != 0 else { continue }
      let d = (x - px) * (x - px) + (y - py) * (y - py)
      if d <= radius * radius && (best == nil || d < best!.distance) { best = (d, label) }
    }
  }
  return best?.label ?? 0
}

/// Per axis, the measured size's share off the declared one (|measured - declared| / declared), and whether any axis is
/// more than `tolerance` off (3 % by default, the server card's rule, §12.1.3; the live question passes
/// `liveDeclaredTolerance`).
func productCaptureDeclaredDifference(measured: ProductCaptureSize, declared: ProductCaptureSize,
                                      tolerance: Double = ProductCaptureMathLimits.declaredTolerance) -> (width: Double, depth: Double, height: Double, disagrees: Bool) {
  let share = { (m: Double, d: Double) in abs(m - d) / d }
  let w = share(measured.width, declared.width), d = share(measured.depth, declared.depth), h = share(measured.height, declared.height)
  return (w, d, h, [w, d, h].contains { $0 > tolerance })
}

/// OC-12 §19: the horizontal radius around the product that its points must fall in (see `seedRadiusShare`).
func productCaptureSeedRadius(declared: ProductCaptureSize?) -> Double {
  guard let declared, declared.isValid else { return ProductCaptureMathLimits.seedRadius }
  return ProductCaptureMathLimits.seedRadiusShare * max(declared.width, declared.depth) + ProductCaptureMathLimits.seedRadiusMargin
}

/// The middle of a list's 2nd-98th percentile extent (nil when empty): the centre of the points' spread, which a dense
/// front face does not hold back as a median would.
private func productCaptureMidExtent(_ values: [Double]) -> Double? {
  let sorted = values.sorted()
  guard let lo = productCapturePercentile(sorted, ProductCaptureMathLimits.lowPercentile),
    let hi = productCapturePercentile(sorted, ProductCaptureMathLimits.highPercentile) else { return nil }
  return (lo + hi) / 2
}

/// OC-12 §19 (device test 1, a crowded room): Vision's instance under the tap can hold a neighbouring chair, a loose
/// cushion, a rug's edge or a step, and the mask's edge pixels take the wall behind; all of them grew the box. Only the
/// points near the product are kept: within `productCaptureSeedRadius` (horizontally) of its centre.
/// - `seed` is the tapped point, on the product's near surface (its front, or its seat seen from above).
/// - With a typed size the centre is found from the seed in `seedCentrePasses` steps (each the middle of the 2nd-98th
///   percentile x and z extents of the points within the radius of the current centre), never more than half the typed
///   longer side from the seed, so a merged neighbour cannot drag it away; without one the centre is the seed.
/// Points up to `floorClearance` above `floorY` (the floor, a thin rug) go first, as in `productCaptureBox`, so they
/// cannot hold the centre at the seed.
func productCaptureNearSeed(_ points: [SIMD3<Double>], seed: SIMD3<Double>, floorY: Double,
                            declared: ProductCaptureSize?) -> (points: [SIMD3<Double>], centre: SIMD2<Double>, radius: Double) {
  let radius = productCaptureSeedRadius(declared: declared)
  let finite = points.filter { $0.x.isFinite && $0.y.isFinite && $0.z.isFinite && $0.y > floorY + ProductCaptureMathLimits.floorClearance }
  let within = { (centre: SIMD2<Double>) in finite.filter { simd_length(SIMD2($0.x, $0.z) - centre) <= radius } }
  let start = SIMD2(seed.x, seed.z)
  var centre = start
  if let declared, declared.isValid {
    let clamp = max(declared.width, declared.depth) / 2
    for _ in 0..<ProductCaptureMathLimits.seedCentrePasses {
      let kept = within(centre)
      guard let mx = productCaptureMidExtent(kept.map { $0.x }), let mz = productCaptureMidExtent(kept.map { $0.z }) else { break }
      var shift = SIMD2(mx, mz) - start
      if simd_length(shift) > clamp { shift = simd_normalize(shift) * clamp }
      centre = start + shift
    }
  }
  return (within(centre), centre, radius)
}

/// A grey copy of a luma plane (one byte a pixel, `bytesPerRow` a row) at most `maxEdge` on its long side, for the
/// Laplacian sharpness (`laplacianVariance`, CaptureUtilities.swift). Nearest neighbour; nil for a malformed plane.
func productCaptureGrey(_ plane: UnsafeBufferPointer<UInt8>, width: Int, height: Int, bytesPerRow: Int, maxEdge: Int) -> (grey: [UInt8], width: Int, height: Int)? {
  guard width > 0, height > 0, bytesPerRow >= width, plane.count >= bytesPerRow * (height - 1) + width, maxEdge > 0 else { return nil }
  let scale = min(1, Double(maxEdge) / Double(max(width, height)))
  let w = max(3, Int((Double(width) * scale).rounded())), h = max(3, Int((Double(height) * scale).rounded()))
  var out = [UInt8](repeating: 0, count: w * h)
  for y in 0..<h {
    let row = min(height - 1, y * height / h) * bytesPerRow
    for x in 0..<w { out[y * w + x] = plane[row + min(width - 1, x * width / w)] }
  }
  return (out, w, h)
}

/// OC-40: how the product looks in a frame: the mean grey (0-255, whole numbers) of each cell of an 8×8 grid laid over the
/// rectangle its mask fills, row by row. The rectangle moves with the product in the frame, so moving the phone a little
/// changes little; another side of the product (or hands on it) changes much. Nil without the label or for a tiny one.
func productCaptureLook(grey: [UInt8], width: Int, height: Int, labels: [UInt8], labelsWidth: Int, labelsHeight: Int, label: UInt8,
                        cells: Int = 8) -> [Double]? {
  guard width > 0, height > 0, grey.count >= width * height, labelsWidth > 0, labelsHeight > 0, labels.count >= labelsWidth * labelsHeight,
    cells > 0 else { return nil }
  var minX = labelsWidth, minY = labelsHeight, maxX = -1, maxY = -1
  for y in 0..<labelsHeight {
    for x in 0..<labelsWidth where labels[y * labelsWidth + x] == label {
      minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y)
    }
  }
  guard maxX >= minX, maxY >= minY else { return nil }
  // The rectangle in the grey copy (both cover the whole image).
  let left = minX * width / labelsWidth, right = min(width, (maxX + 1) * width / labelsWidth)
  let top = minY * height / labelsHeight, bottom = min(height, (maxY + 1) * height / labelsHeight)
  guard right - left >= cells, bottom - top >= cells else { return nil }
  var out: [Double] = []
  out.reserveCapacity(cells * cells)
  for row in 0..<cells {
    let y0 = top + (bottom - top) * row / cells, y1 = top + (bottom - top) * (row + 1) / cells
    for column in 0..<cells {
      let x0 = left + (right - left) * column / cells, x1 = left + (right - left) * (column + 1) / cells
      var sum = 0
      for y in y0..<y1 { for x in x0..<x1 { sum += Int(grey[y * width + x]) } }
      out.append((Double(sum) / Double((y1 - y0) * (x1 - x0))).rounded())
    }
  }
  return out
}

// MARK: - OC-12 P2.3: a wall behind the locked box, from depth

enum ProductCaptureWallLimits {
  /// The slab behind the box's back face (the face away from the phone in the locked box's frame, local -z) a wall is looked for in.
  static let behind = 0.10
  /// A flush wall's points land up to this in front of the estimated back face (the box's own error); the product's
  /// points are already left out by its mask.
  static let inFront = 0.03
  /// The share of the box width the wall must cover, and of the bins from the floor to half the box height.
  static let widthShare = 0.6
  static let heightShare = 0.8
  static let widthBins = 10
  static let heightBin = 0.05
  /// Beside the box (each side) the wall is seen past its edges; above it up to this much over its top.
  static let sideMargin = 0.30
  static let topMargin = 0.50
  /// Points within this of the floor are the floor, not the wall.
  static let floorBand = 0.03
  /// Points (or rays through) a bin needs to count.
  static let binCount = 3
  /// Near-vertical: the fitted surface leans at most this (local z per metre of height).
  static let maxLean = 0.27
  /// The same verdict this many passes running before it is reported.
  static let stablePasses = 3
}

/// OC-12 P2.3: one pass's verdict on a wall behind `box` from `points` (world, high-confidence depth outside the product
/// mask) seen from `camera`. True when the points in the 10 cm slab behind the back face form a near-vertical surface
/// across ≥ 60 % of the box width (any height up to 50 cm over its top) and over ≥ 80 % of the 5 cm bins from the floor
/// to half the box height (beside the box up to 30 cm out, where the box does not hide it). False when that much of the
/// slab was seen through instead (rays from the camera crossing it to a point beyond). Nil when the back was not in view
/// enough for either.
func productCaptureWallVerdict(points: [SIMD3<Double>], camera: SIMD3<Double>, box: ProductCaptureBox) -> Bool? {
  guard box.isValid, !points.isEmpty, camera.x.isFinite, camera.y.isFinite, camera.z.isFinite else { return nil }
  let l = ProductCaptureWallLimits.self
  let w = box.size.width, h = box.size.height
  let back = -box.size.depth / 2, far = back - l.behind, middle = back - l.behind / 2
  let origin = SIMD3(box.centre[0], box.floorY, box.centre[2])
  let heightBins = max(1, Int((h / 2 / l.heightBin).rounded(.up)))
  var wallX = [Int](repeating: 0, count: l.widthBins), seenX = wallX
  var wallY = [Int](repeating: 0, count: heightBins), seenY = wallY
  // Least squares z = a + b * y over the wall points (the lean).
  var n = 0.0, sy = 0.0, sz = 0.0, syy = 0.0, syz = 0.0
  let mark = { (x: Double, y: Double, xs: inout [Int], ys: inout [Int]) in
    guard y >= l.floorBand, y <= h + l.topMargin, abs(x) <= w / 2 + l.sideMargin else { return }
    if abs(x) < w / 2 { xs[min(l.widthBins - 1, Int((x + w / 2) / w * Double(l.widthBins)))] += 1 }
    if y < h / 2 { ys[min(heightBins - 1, Int(y / l.heightBin))] += 1 }
  }
  let c = productCaptureLocal(camera - origin, yaw: box.yaw)
  for point in points {
    let p = productCaptureLocal(point - origin, yaw: box.yaw)
    if p.z <= back + l.inFront && p.z >= far {
      mark(p.x, p.y, &wallX, &wallY)
      if p.y >= l.floorBand { n += 1; sy += p.y; sz += p.z; syy += p.y * p.y; syz += p.y * p.z }
    } else if p.z < far && c.z > middle {
      // Seen through: where the ray crosses the slab's middle.
      let t = (c.z - middle) / (c.z - p.z)
      mark(c.x + t * (p.x - c.x), c.y + t * (p.y - c.y), &seenX, &seenY)
    }
  }
  let share = { (bins: [Int]) in Double(bins.filter { $0 >= l.binCount }.count) / Double(bins.count) }
  let lean = n >= 2 && n * syy - sy * sy > 1e-9 ? abs((n * syz - sy * sz) / (n * syy - sy * sy)) : .infinity
  if share(wallX) >= l.widthShare && share(wallY) >= l.heightShare && lean <= l.maxLean { return true }
  let either = { (a: [Int], b: [Int]) in zip(a, b).map { $0 >= l.binCount || $1 >= l.binCount ? l.binCount : 0 } }
  if share(either(wallX, seenX)) >= l.widthShare && share(either(wallY, seenY)) >= l.heightShare { return false }
  return nil
}

/// OC-12 P2.3: the reported wall verdict, the same one on `stablePasses` passes running (a pass with no verdict neither
/// counts nor breaks the run). Nil until then.
struct ProductCaptureWallVote {
  private(set) var stable: Bool?
  private var last: Bool?
  private var run = 0
  /// Adds a pass's verdict; true when the stable verdict changed.
  mutating func add(_ verdict: Bool?) -> Bool {
    guard let verdict else { return false }
    run = verdict == last ? run + 1 : 1
    last = verdict
    guard run >= ProductCaptureWallLimits.stablePasses, stable != verdict else { return false }
    stable = verdict
    return true
  }
}
