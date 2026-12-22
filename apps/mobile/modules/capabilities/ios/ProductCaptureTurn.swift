import Foundation
import simd

// OC-12 §21.3 (capture flow v3, docs/tasks/capture/OC-12-measured-skeleton.md): "Ürünü çevireceğim". The vendor turns the
// product in place while the phone stays; the product's turn (its yaw about +y through the locked box centre, world frame)
// is tracked by aligning its masked LiDAR points, projected on the floor plane, to the first still's with a 2D ICP over yaw
// and translation. Pure maths, no camera and no UI: tests/ProductCaptureMathTests.swift runs it on the host.
// Rotation about +y by `a` in the (x, z) plane: x' = x cos a + z sin a, z' = -x sin a + z cos a (it turns the front
// (sin yaw, cos yaw) to (sin(yaw + a), cos(yaw + a)), so a box turned by `a` has yaw + a).

enum ProductCaptureTurnLimits {
  /// The floor-plane grid the points are thinned on and looked up in (m).
  static let grid = 0.02
  /// At most this many ICP iterations from one start.
  static let maxIterations = 30
  /// Accepted when the inliers' RMS is at most this (m), at least `minInlierShare` of the points are inliers and the
  /// turn from the previous still is at most `maxStep`.
  static let maxRms = 0.02
  static let minInlierShare = 0.6
  static let maxStep = 120 * Double.pi / 180
  /// Flow v3 review (finding 4): the outline gate. A filled footprint's interior pairs with itself under almost any small
  /// turn (a near-square seat 29° off still has ~90 % of its cells on reference cells), so the inlier share of all cells
  /// says little. Its outline does not: the still's outline cells (a cell with an empty 4-neighbour) must lie on the
  /// reference (within `inlierDistance`, a like height) for at least this share. 29° off leaves about 55 % there.
  static let minOutlineShare = 0.75
  /// The outline needs at least this many cells to say anything.
  static let minOutlinePoints = 12
  /// Flow v3 review (finding 4): the turn half a turn away (yaw ± 180°) is refined too; when it scores within this much of
  /// the best (inlier and outline shares) and passes the same gates, the alignment is ambiguous: a footprint that repeats
  /// every 180° (a box, a table) cannot tell its front from its back. It is then not accepted (the azimuth is unknown and
  /// the AI's face decides).
  static let ambiguityMargin = 0.05
  /// OC-12 §23 P1b (device test 5, §2.1): the rivals tested without a prior: a quarter turn either way and half a turn. A
  /// near-square seat seen from a side shares only its seat cells with the front's reference, so the 0° alias of a 90°
  /// turn fit better than the truth (stills 1 and 2 of test 5); a rival that fits within `ambiguityMargin` makes the
  /// alignment ambiguous (never accepted). A refined rival must stay within `rivalSlack` of its own offset (not slide
  /// back to the answer). Native Code Review I5: with a prior only the half turn (`priorRivalOffsets`) is tested.
  static let rivalOffsets = [Double.pi / 2, -Double.pi / 2, Double.pi]
  /// Native Code Review I5: the rivals tested after a tap. The tap tells a quarter turn from none (a near-square seat's ±90°
  /// aliases fit as well as its truth or better, so they would refuse every right tap), but not a footprint that repeats
  /// about its own centre: a vendor who turned it half a turn and tapped a quarter one gets the seat's quarter alias inside
  /// the window, and only its half-turn rival shows it.
  static let priorRivalOffsets = [Double.pi]
  static let rivalSlack = 30 * Double.pi / 180
  /// P1b: after the vendor's "Çevirdim" the product's yaw is known to about this (radians): the alignment's starts and its
  /// acceptance stay within it of the expected yaw (replacing the `maxStep` window from the previous yaw); the tap tells the
  /// quarter-turn rivals apart, the half-turn one is still tested (`priorRivalOffsets`).
  static let priorWindow = 20 * Double.pi / 180
  /// A point within this of a reference point is an inlier (m).
  static let inlierDistance = 0.03
  /// Correspondences are paired up to this distance (m): two grid cells, and only with a reference point whose height is
  /// within `heightTolerance` (m).
  static let pairDistance = 0.04
  static let heightTolerance = 0.08
  /// The starts tried around the previous yaw: every `startStep` within `maxStep` (the previous yaw first).
  static let startStep = 5 * Double.pi / 180
  /// The best starts refined by the ICP.
  static let refinedStarts = 3
  /// Fewer floor points than this align nothing.
  static let minPoints = 30
  /// The reference keeps at most this many grid points (the first still's and those of accepted stills).
  static let maxReferencePoints = 6000
  /// The starts are scored on about this many of the points, and the ICP runs on at most `alignedPoints` of them.
  static let scoredPoints = 200
  static let alignedPoints = 800
}

/// The start choice after "Doğru": walk around the product, turn it, or either ("İkisi", the default).
enum ProductCaptureTurnMode: String {
  case walk, turn, both
  /// Whether the product's turn is tracked (walking alone leaves it at 0).
  var tracks: Bool { self != .walk }
}

/// One alignment: the product's turn since the reference (radians, about +y through `centre`), its shift on the floor
/// (x, z metres), the inliers' RMS, the inlier share, the iterations of the refinement chosen and whether it is accepted.
/// Flow v3 review (finding 4): also the outline's inlier share and whether the turn half a turn away fits as well
/// (`ambiguous`, never accepted).
struct ProductCaptureTurnResult: Equatable {
  let yaw: Double
  let shift: SIMD2<Double>
  let rms: Double
  let inlierShare: Double
  let iterations: Int
  let accepted: Bool
  var outlineShare: Double = 1
  var ambiguous = false
}

/// Rotation about +y by `a` of a floor-plane (x, z) vector (see the header).
func productCaptureTurnRotate(_ v: SIMD2<Double>, _ a: Double) -> SIMD2<Double> {
  SIMD2(v.x * cos(a) + v.y * sin(a), -v.x * sin(a) + v.y * cos(a))
}

private struct ProductCaptureTurnCell: Hashable {
  let x: Int
  let z: Int
  init(_ p: SIMD2<Double>) {
    x = Int((p.x / ProductCaptureTurnLimits.grid).rounded(.down)); z = Int((p.y / ProductCaptureTurnLimits.grid).rounded(.down))
  }
  init(x: Int, z: Int) { self.x = x; self.z = z }
}

/// A floor-plane point of the product: (x, z) in world metres and the height of the highest product point above it (m
/// above the floor). Only the position is turned and shifted; the height keeps a pair honest (the back's top never pairs
/// with the seat), which a filled, near-square footprint needs: its outline alone repeats every 90°.
struct ProductCaptureFloorPoint: Equatable {
  var p: SIMD2<Double>
  var height: Double
}

/// The product's floor-plane points: those more than `floorClearance` above `floorY` and within `radius` (horizontally)
/// of `centre`, one per 2 cm grid cell (the cell's mean position and its highest point), in a fixed order.
func productCaptureFloorPoints(_ points: [SIMD3<Double>], floorY: Double, centre: SIMD2<Double>, radius: Double) -> [ProductCaptureFloorPoint] {
  var cells: [ProductCaptureTurnCell: (sum: SIMD2<Double>, count: Int, top: Double)] = [:]
  for p in points where p.x.isFinite && p.y.isFinite && p.z.isFinite && p.y > floorY + ProductCaptureMathLimits.floorClearance {
    let flat = SIMD2(p.x, p.z)
    guard simd_length(flat - centre) <= radius else { continue }
    let cell = ProductCaptureTurnCell(flat)
    let entry = cells[cell] ?? (SIMD2(0, 0), 0, -Double.infinity)
    cells[cell] = (entry.sum + flat, entry.count + 1, max(entry.top, p.y - floorY))
  }
  return cells.sorted { $0.key.x != $1.key.x ? $0.key.x < $1.key.x : $0.key.z < $1.key.z }
    .map { ProductCaptureFloorPoint(p: $0.value.sum / Double($0.value.count), height: $0.value.top) }
}

/// The reference points on the 2 cm grid, for nearest-point lookups within two cells.
struct ProductCaptureTurnReference {
  private(set) var points: [ProductCaptureFloorPoint] = []
  private var cells: [ProductCaptureTurnCell: ProductCaptureFloorPoint] = [:]

  init(_ points: [ProductCaptureFloorPoint] = []) { add(points) }

  var isEmpty: Bool { points.isEmpty }

  /// Adds points (already in the reference frame); a point in a cell that holds one already is left out.
  mutating func add(_ more: [ProductCaptureFloorPoint]) {
    for point in more where point.p.x.isFinite && point.p.y.isFinite && point.height.isFinite
      && points.count < ProductCaptureTurnLimits.maxReferencePoints {
      let cell = ProductCaptureTurnCell(point.p)
      guard cells[cell] == nil else { continue }
      cells[cell] = point
      points.append(point)
    }
  }

  /// The nearest reference point within `limit` whose height is within `heightTolerance`, and its distance; nil when none.
  func nearest(_ point: ProductCaptureFloorPoint, limit: Double = ProductCaptureTurnLimits.pairDistance) -> (point: SIMD2<Double>, distance: Double)? {
    let centre = ProductCaptureTurnCell(point.p)
    let reach = Int((limit / ProductCaptureTurnLimits.grid).rounded(.up))
    var best: (point: SIMD2<Double>, distance: Double)?
    for dx in -reach...reach {
      for dz in -reach...reach {
        guard let q = cells[ProductCaptureTurnCell(x: centre.x + dx, z: centre.z + dz)],
          abs(q.height - point.height) <= ProductCaptureTurnLimits.heightTolerance else { continue }
        let d = simd_length(q.p - point.p)
        if d <= limit && (best == nil || d < best!.distance) { best = (q.p, d) }
      }
    }
    return best
  }
}

/// A current point moved into the reference frame: the product turned by `yaw` about `centre` and then shifted, so a
/// current point p came from R(-yaw)(p - centre - shift) + centre.
func productCaptureTurnUndo(_ point: ProductCaptureFloorPoint, yaw: Double, shift: SIMD2<Double>, centre: SIMD2<Double>) -> ProductCaptureFloorPoint {
  ProductCaptureFloorPoint(p: productCaptureTurnRotate(point.p - centre - shift, -yaw) + centre, height: point.height)
}

/// The rigid 2D fit (Kabsch) that moves `from` onto `to` (paired): the rotation `a` (about +y, as `productCaptureTurnRotate`)
/// and the translation, so to ≈ R(a) from + t. Nil with fewer than 3 pairs.
private func productCaptureRigid2D(_ from: [SIMD2<Double>], _ to: [SIMD2<Double>]) -> (a: Double, t: SIMD2<Double>)? {
  guard from.count >= 3, from.count == to.count else { return nil }
  let n = Double(from.count)
  let mf = from.reduce(SIMD2(0, 0), +) / n, mt = to.reduce(SIMD2(0, 0), +) / n
  var sxx = 0.0, sxz = 0.0
  for (f, g) in zip(from, to) {
    let p = f - mf, q = g - mt
    // R(a) p = (px cos a + pz sin a, -px sin a + pz cos a): sum q·R(a)p = cos a (px qx + pz qz) + sin a (pz qx - px qz).
    sxx += p.x * q.x + p.y * q.y
    sxz += p.y * q.x - p.x * q.y
  }
  let a = atan2(sxz, sxx)
  return (a, mt - productCaptureTurnRotate(mf, a))
}

/// How well `points` moved by the turn (`yaw`, `shift`) lie on the reference: the inlier share, the inliers' RMS (m)
/// and the mean truncated squared distance (the starts' score).
private func productCaptureTurnScore(_ points: [ProductCaptureFloorPoint], reference: ProductCaptureTurnReference, yaw: Double,
                                     shift: SIMD2<Double>, centre: SIMD2<Double>) -> (share: Double, rms: Double, cost: Double) {
  guard !points.isEmpty else { return (0, .infinity, .infinity) }
  let cap = ProductCaptureTurnLimits.pairDistance
  var inliers = 0, inlierSquares = 0.0, cost = 0.0
  for point in points {
    let d = reference.nearest(productCaptureTurnUndo(point, yaw: yaw, shift: shift, centre: centre), limit: cap)?.distance ?? cap
    cost += min(d, cap) * min(d, cap)
    if d <= ProductCaptureTurnLimits.inlierDistance { inliers += 1; inlierSquares += d * d }
  }
  let n = Double(points.count)
  return (Double(inliers) / n, inliers > 0 ? (inlierSquares / Double(inliers)).squareRoot() : .infinity, cost / n)
}

/// Flow v3 review (finding 4): the floor points on the outline of their own footprint: a point whose cell has an empty
/// 4-neighbour (the footprint's edge, and the edge of what the still saw).
func productCaptureTurnOutline(_ points: [ProductCaptureFloorPoint]) -> [ProductCaptureFloorPoint] {
  let cells = Set(points.map { ProductCaptureTurnCell($0.p) })
  return points.filter { point in
    let c = ProductCaptureTurnCell(point.p)
    return [(1, 0), (-1, 0), (0, 1), (0, -1)].contains { !cells.contains(ProductCaptureTurnCell(x: c.x + $0.0, z: c.z + $0.1)) }
  }
}

/// Every `limit`-th point, at most about `limit` of them, in order.
private func productCaptureTurnThin(_ points: [ProductCaptureFloorPoint], _ limit: Int) -> [ProductCaptureFloorPoint] {
  let every = max(1, Int((Double(points.count) / Double(limit)).rounded(.up)))
  return Swift.stride(from: 0, to: points.count, by: every).map { points[$0] }
}

/// The ICP from one start: pairs within `pairDistance` of a like height, a rigid 2D fit, until it no longer moves (at most
/// `maxIterations`). The yaw, the shift and the iterations.
private func productCaptureTurnRefine(_ aligned: [ProductCaptureFloorPoint], reference: ProductCaptureTurnReference, centre: SIMD2<Double>,
                                      yaw start: Double, shift startShift: SIMD2<Double>) -> (yaw: Double, shift: SIMD2<Double>, iterations: Int) {
  var yaw = start, shift = startShift, iterations = 0
  while iterations < ProductCaptureTurnLimits.maxIterations {
    iterations += 1
    // Pairs: each point moved into the reference frame and its nearest reference point of a like height.
    var from: [SIMD2<Double>] = [], to: [SIMD2<Double>] = []
    for point in aligned {
      let moved = productCaptureTurnUndo(point, yaw: yaw, shift: shift, centre: centre)
      if let q = reference.nearest(moved) { from.append(moved.p); to.append(q.point) }
    }
    guard let step = productCaptureRigid2D(from, to) else { break }
    // The step S(m) = R(a) m + t composes with the map M(p) = R(-yaw)(p - c - s) + c: S(M(p)) = R(-yaw')(p - c - s') + c
    // with R(-yaw') = R(a) R(-yaw), so yaw' = yaw - a, and s' = s + R(yaw')(c - R(a) c - t).
    let nextYaw = productCaptureWrap(yaw - step.a)
    let nextShift = shift + productCaptureTurnRotate(centre - productCaptureTurnRotate(centre, step.a) - step.t, nextYaw)
    let moved = abs(productCaptureWrap(nextYaw - yaw)) + simd_length(nextShift - shift)
    yaw = nextYaw; shift = nextShift
    if moved < 1e-6 { break }
  }
  return (yaw, shift, iterations)
}

/// The gates without the step limit and the ambiguity: the RMS, the inlier share and the outline's share.
private func productCaptureTurnFits(_ result: ProductCaptureTurnResult) -> Bool {
  result.rms <= ProductCaptureTurnLimits.maxRms && result.inlierShare >= ProductCaptureTurnLimits.minInlierShare
    && result.outlineShare >= ProductCaptureTurnLimits.minOutlineShare
}

/// One turn (`yaw`, `shift`) scored: the inlier share and RMS on `aligned`, the outline's share on `outline`, and whether
/// it is accepted (the gates and the step from `previousYaw`; never when `ambiguous`).
private func productCaptureTurnResult(aligned: [ProductCaptureFloorPoint], outline: [ProductCaptureFloorPoint], reference: ProductCaptureTurnReference,
                                      centre: SIMD2<Double>, yaw: Double, shift: SIMD2<Double>, previousYaw: Double, iterations: Int,
                                      ambiguous: Bool = false, expectedYaw: Double? = nil) -> ProductCaptureTurnResult {
  let score = productCaptureTurnScore(aligned, reference: reference, yaw: yaw, shift: shift, centre: centre)
  let outlineShare = outline.count >= ProductCaptureTurnLimits.minOutlinePoints
    ? productCaptureTurnScore(outline, reference: reference, yaw: yaw, shift: shift, centre: centre).share : 0
  // P1b: with a prior the turn must stay within `priorWindow` of the expected yaw; without one, within `maxStep` of the last.
  let stepOK = expectedYaw.map { abs(productCaptureWrap(yaw - $0)) <= ProductCaptureTurnLimits.priorWindow + 1e-9 }
    ?? (abs(productCaptureWrap(yaw - previousYaw)) <= ProductCaptureTurnLimits.maxStep + 1e-9)
  let candidate = ProductCaptureTurnResult(yaw: yaw, shift: shift, rms: score.rms, inlierShare: score.share, iterations: iterations, accepted: false,
                                           outlineShare: outlineShare, ambiguous: ambiguous)
  return ProductCaptureTurnResult(yaw: yaw, shift: shift, rms: score.rms, inlierShare: score.share, iterations: iterations,
                                  accepted: !ambiguous && stepOK && productCaptureTurnFits(candidate), outlineShare: outlineShare, ambiguous: ambiguous)
}

/// Flow v3 review (finding 4): a fixed turn scored by the same gates as an alignment (no ICP, no ambiguity check). For the
/// host tests: a pose 29° off on a filled footprint passes the old all-cells gates and fails the outline's.
func productCaptureTurnEvaluate(reference: ProductCaptureTurnReference, points: [ProductCaptureFloorPoint], centre: SIMD2<Double>,
                                yaw: Double, shift: SIMD2<Double>, previousYaw: Double, expectedYaw: Double? = nil) -> ProductCaptureTurnResult {
  productCaptureTurnResult(aligned: productCaptureTurnThin(points, ProductCaptureTurnLimits.alignedPoints),
                           outline: productCaptureTurnThin(productCaptureTurnOutline(points), ProductCaptureTurnLimits.alignedPoints),
                           reference: reference, centre: centre, yaw: yaw, shift: shift, previousYaw: previousYaw, iterations: 0,
                           expectedYaw: expectedYaw)
}

/// P1b: the shift that puts the points' centre on the reference's for a start turned by `yaw` about `centre`: a current
/// point p came from R(-yaw)(p - centre - shift) + centre, so the shift is mean(p) - centre - R(yaw)(mean(reference) - centre).
/// Test 5's chair moved 8-19 cm while it was turned, past the pairs' reach from a zero shift.
func productCaptureTurnCentroidShift(_ points: [ProductCaptureFloorPoint], reference: ProductCaptureTurnReference, centre: SIMD2<Double>,
                                     yaw: Double) -> SIMD2<Double> {
  guard !points.isEmpty, !reference.isEmpty else { return SIMD2(0, 0) }
  let mean = points.reduce(SIMD2(0, 0)) { $0 + $1.p } / Double(points.count)
  let referenceMean = reference.points.reduce(SIMD2(0, 0)) { $0 + $1.p } / Double(reference.points.count)
  return mean - centre - productCaptureTurnRotate(referenceMean - centre, yaw)
}

/// OC-12 §21.3: the product's turn since the reference from its floor-plane points.
/// - The starts: without a prior, the previous yaw, then every `startStep` within `maxStep` of it; P1b: with a prior
///   (`expectedYaw`, after "Çevirdim"), the expected yaw and every `startStep` within `priorWindow` of it. Each start is
///   scored on about `scoredPoints` of the points at two shifts, none and the centroid-matched one (P1b), and keeps the
///   cheaper; the best `refinedStarts` are refined by the ICP from that shift (at most `maxIterations` each, on at most
///   `alignedPoints`: pairs within `pairDistance` of a like height, a rigid 2D fit, until it no longer moves).
/// - The refinement with the most inliers (then the lowest RMS) is the answer; it is accepted when its RMS is at most
///   `maxRms`, its inlier share at least `minInlierShare`, its outline's share at least `minOutlineShare` and its turn
///   within `maxStep` of the previous yaw (with a prior: within `priorWindow` of the expected yaw).
/// - Without a prior (flow v3 review, finding 4; P1b): the turns a quarter turn either way and half a turn from it
///   (`rivalOffsets`) are refined too, from the same shift, the centroid-matched one and (half a turn) the one that keeps
///   the matched points' centre; when one fits within `ambiguityMargin` of the answer (or better), the answer is
///   ambiguous and not accepted. Native Code Review I5: with a prior only the half-turn rival (`priorRivalOffsets`) is
///   tested, the same way: a wrong tap on a footprint that repeats about its own centre is ambiguous, not accepted.
/// Nil with fewer than `minPoints` points or an empty reference.
func productCaptureTurnAlign(reference: ProductCaptureTurnReference, points: [ProductCaptureFloorPoint], centre: SIMD2<Double>,
                             previousYaw: Double, expectedYaw: Double? = nil) -> ProductCaptureTurnResult? {
  guard points.count >= ProductCaptureTurnLimits.minPoints, !reference.isEmpty, previousYaw.isFinite else { return nil }
  let prior = expectedYaw.flatMap { $0.isFinite ? productCaptureWrap($0) : nil }
  let sample = productCaptureTurnThin(points, ProductCaptureTurnLimits.scoredPoints)
  let aligned = productCaptureTurnThin(points, ProductCaptureTurnLimits.alignedPoints)
  let outline = productCaptureTurnThin(productCaptureTurnOutline(points), ProductCaptureTurnLimits.alignedPoints)
  let window = prior == nil ? ProductCaptureTurnLimits.maxStep : ProductCaptureTurnLimits.priorWindow
  let middle = prior ?? previousYaw
  let steps = Int((window / ProductCaptureTurnLimits.startStep + 1e-9).rounded(.down))
  let offsets = [0] + (1...max(1, steps)).flatMap { [$0, -$0] }
  let starts = offsets.map { k -> (yaw: Double, shift: SIMD2<Double>, cost: Double) in
    let yaw = productCaptureWrap(middle + Double(k) * ProductCaptureTurnLimits.startStep)
    let centroid = productCaptureTurnCentroidShift(aligned, reference: reference, centre: centre, yaw: yaw)
    let none = productCaptureTurnScore(sample, reference: reference, yaw: yaw, shift: SIMD2(0, 0), centre: centre).cost
    let matched = productCaptureTurnScore(sample, reference: reference, yaw: yaw, shift: centroid, centre: centre).cost
    return matched < none ? (yaw, centroid, matched) : (yaw, SIMD2(0, 0), none)
  }
  // Stable: an equal cost keeps the start nearer the middle.
  let best = starts.enumerated().sorted { $0.element.cost != $1.element.cost ? $0.element.cost < $1.element.cost : $0.offset < $1.offset }
    .prefix(ProductCaptureTurnLimits.refinedStarts).map { $0.element }
  let better = { (a: ProductCaptureTurnResult, b: ProductCaptureTurnResult) -> Bool in
    a.inlierShare > b.inlierShare + 1e-9 || (abs(a.inlierShare - b.inlierShare) <= 1e-9 && a.rms < b.rms)
  }
  var chosen: ProductCaptureTurnResult?
  for start in best {
    let refined = productCaptureTurnRefine(aligned, reference: reference, centre: centre, yaw: start.yaw, shift: start.shift)
    let result = productCaptureTurnResult(aligned: aligned, outline: outline, reference: reference, centre: centre, yaw: refined.yaw,
                                          shift: refined.shift, previousYaw: previousYaw, iterations: refined.iterations, expectedYaw: prior)
    if let current = chosen { if better(result, current) { chosen = result } } else { chosen = result }
  }
  guard let answer = chosen, answer.accepted else { return chosen }
  let rivals = productCaptureTurnRivals(answer, aligned: aligned, outline: outline, reference: reference, centre: centre, previousYaw: previousYaw,
                                        offsets: prior == nil ? ProductCaptureTurnLimits.rivalOffsets : ProductCaptureTurnLimits.priorRivalOffsets)
  guard !rivals.isEmpty else { return answer }
  return productCaptureTurnResult(aligned: aligned, outline: outline, reference: reference, centre: centre, yaw: answer.yaw, shift: answer.shift,
                                  previousYaw: previousYaw, iterations: answer.iterations, ambiguous: true)
}

/// P1b: the rival offsets (`offsets`: `rivalOffsets`, or `priorRivalOffsets` after a tap; radians from the answer) whose refinement stays near its own offset and fits
/// within `ambiguityMargin` of the answer (inlier and outline shares) under the same gates. Each is refined from the
/// answer's shift, the centroid-matched one and the one that keeps the matched points' centre (turning by `offset` about
/// the pivot moves the matched centre m to c + R(offset)(m - c); the shift R(yaw)(m - c) - R(yaw + offset)(m - c) puts it
/// back: a footprint symmetric about its own centre, not the pivot).
private func productCaptureTurnRivals(_ answer: ProductCaptureTurnResult, aligned: [ProductCaptureFloorPoint], outline: [ProductCaptureFloorPoint],
                                      reference: ProductCaptureTurnReference, centre: SIMD2<Double>, previousYaw: Double,
                                      offsets: [Double]) -> [Double] {
  let matched = aligned.map { productCaptureTurnUndo($0, yaw: answer.yaw, shift: answer.shift, centre: centre).p }
  let mean = matched.reduce(SIMD2(0, 0), +) / Double(max(1, matched.count))
  let margin = ProductCaptureTurnLimits.ambiguityMargin
  return offsets.filter { offset in
    let nominal = productCaptureWrap(answer.yaw + offset)
    let keep = answer.shift + productCaptureTurnRotate(mean - centre, answer.yaw) - productCaptureTurnRotate(mean - centre, nominal)
    let shifts = [answer.shift, keep, productCaptureTurnCentroidShift(aligned, reference: reference, centre: centre, yaw: nominal)]
    return shifts.contains { shift in
      let refined = productCaptureTurnRefine(aligned, reference: reference, centre: centre, yaw: nominal, shift: shift)
      let alt = productCaptureTurnResult(aligned: aligned, outline: outline, reference: reference, centre: centre, yaw: refined.yaw,
                                         shift: refined.shift, previousYaw: previousYaw, iterations: refined.iterations)
      // The refinement must stay about its offset away (not slide back to the answer) and fit as well.
      return abs(productCaptureWrap(alt.yaw - nominal)) <= ProductCaptureTurnLimits.rivalSlack && productCaptureTurnFits(alt)
        && alt.inlierShare >= answer.inlierShare - margin && alt.outlineShare >= answer.outlineShare - margin
    }
  }
}

/// The locked box turned with the product: the same size and floor, its centre shifted and its yaw turned.
func productCaptureTurnedBox(_ box: ProductCaptureBox, yaw: Double, shift: SIMD2<Double>) -> ProductCaptureBox {
  guard box.isValid, yaw.isFinite, shift.x.isFinite, shift.y.isFinite else { return box }
  return ProductCaptureBox(centre: [box.centre[0] + shift.x, box.centre[1], box.centre[2] + shift.y], size: box.size,
                           yaw: productCaptureWrap(box.yaw + yaw), floorY: box.floorY)
}

/// The tracked turn of a capture: the reference (the first still's floor points, then those of accepted stills moved into
/// its frame) and the last accepted turn. Cleared by a new world frame (a retry, a new tap, a resume).
struct ProductCaptureTurnTracker {
  private(set) var reference = ProductCaptureTurnReference()
  private(set) var yaw = 0.0
  private(set) var shift = SIMD2<Double>(0, 0)
  /// The last alignment failed: the yaw is the last accepted one, but the product may have turned since.
  private(set) var lost = false
  /// Flow v3 review follow-up: the last alignment was lost because half a turn away fit as well (a symmetric footprint).
  /// Walking ("walk", "both") then keeps the world azimuth to the locked box; only "turn" leaves it unknown.
  private(set) var ambiguous = false
  /// OC-12 §23 P1b: the yaw the vendor's last "Çevirdim" implies (radians, the tracker's convention), the yaw it was added
  /// to and the reference as it stood then (a chip that says the turn was another one restores it: a still aligned under a
  /// wrong prior must not stay in the reference). Nil before the first tap: the alignment then searches within `maxStep`
  /// of the last yaw and tests all the rivals (after a tap: the half-turn one, `priorRivalOffsets`).
  private(set) var expectedYaw: Double?
  private var priorBase = 0.0
  private var priorReference: ProductCaptureTurnReference?
  /// Native Code Review I1: the shift, `lost` and `ambiguous` as they stood at the last tap (a chip restores them with the
  /// reference: an alignment accepted under the wrong prior must not move the box in use).
  private var priorShift = SIMD2<Double>(0, 0)
  private var priorLost = false
  private var priorAmbiguous = false
  private var acceptedSinceTap = false

  var hasReference: Bool { !reference.isEmpty }

  /// P1b: the vendor's "Çevirdim" (`replace` false: the product turned by `delta` since the last accepted yaw, or since the
  /// last tap's expected yaw when nothing was accepted after it) or the answer to "Ne kadar çevirdin?" (`replace` true: the
  /// last tap's turn was `delta`, from the same base; the reference goes back to the one at that tap). False for a
  /// non-finite delta or before a reference.
  /// Native Code Review I1: a chip also voids what was accepted since that tap: the yaw becomes the corrected expected yaw
  /// (the box in use, `usedBox`, follows it), the shift, `lost` and `ambiguous` go back to the tap's, and nothing counts
  /// as accepted since the tap, so the next tap adds to the corrected yaw (native and JS stay on the same base).
  @discardableResult
  mutating func turned(by delta: Double, replace: Bool) -> Bool {
    guard delta.isFinite, hasReference else { return false }
    if replace, expectedYaw != nil {
      if let saved = priorReference { reference = saved }
      shift = priorShift; lost = priorLost; ambiguous = priorAmbiguous
      acceptedSinceTap = false
      expectedYaw = productCaptureWrap(priorBase + delta)
      yaw = expectedYaw!
      return true
    }
    priorBase = expectedYaw.map { acceptedSinceTap ? yaw : $0 } ?? yaw
    priorReference = reference
    priorShift = shift; priorLost = lost; priorAmbiguous = ambiguous
    acceptedSinceTap = false
    expectedYaw = productCaptureWrap(priorBase + delta)
    return true
  }

  /// The alignment of a still's or a live pass's floor points against the reference (with the prior after a tap); nothing
  /// changes.
  func align(_ points: [ProductCaptureFloorPoint], centre: SIMD2<Double>) -> ProductCaptureTurnResult? {
    productCaptureTurnAlign(reference: reference, points: points, centre: centre, previousYaw: yaw, expectedYaw: expectedYaw)
  }

  mutating func clear() { self = ProductCaptureTurnTracker() }

  /// A still's floor points: the first with enough points becomes the reference (turn 0, accepted); a later one is aligned
  /// and, when accepted, joins the reference and sets the turn. Nil when the still has too few points.
  mutating func still(_ points: [ProductCaptureFloorPoint], centre: SIMD2<Double>) -> ProductCaptureTurnResult? {
    guard points.count >= ProductCaptureTurnLimits.minPoints else { return nil }
    guard hasReference else {
      reference.add(points)
      yaw = 0; shift = SIMD2(0, 0); lost = false; ambiguous = false
      return ProductCaptureTurnResult(yaw: 0, shift: SIMD2(0, 0), rms: 0, inlierShare: 1, iterations: 0, accepted: true)
    }
    guard let result = align(points, centre: centre) else { return nil }
    apply(result)
    // P1b: only an accepted, unambiguous alignment joins the reference (a false accept would pin the yaw: test 5).
    if result.accepted && !result.ambiguous {
      reference.add(points.map { productCaptureTurnUndo($0, yaw: result.yaw, shift: result.shift, centre: centre) })
    }
    return result
  }

  /// OC-40: a live pass that could not be aligned at all (too few floor points, or the product not seen): the yaw stays the
  /// last accepted one, but the product may have turned since. Nothing to lose before a reference.
  mutating func missed() { if hasReference { lost = true; ambiguous = false } }

  /// A live alignment (a Vision pass, against a reference that may be older): sets the turn when accepted.
  mutating func apply(_ result: ProductCaptureTurnResult) {
    if result.accepted && !result.ambiguous { acceptedSinceTap = true; yaw = result.yaw; shift = result.shift; lost = false; ambiguous = false } else { lost = true; ambiguous = result.ambiguous }
  }
}

// MARK: - The faces (§21.2)

enum ProductCaptureFaceVocabulary {
  /// The AI's faces and the manifest frame's `face`. OC-12 §23 P1.7: with the bottom (a still from below the seat).
  static let faces: Set<String> = ["front", "back", "left", "right", "top", "bottom", "unknown"]
}

/// A frame's label as the manifest keeps it: a face of the closed list and, for the AI's label, its confidence (0-1).
/// Nil when either is out of range.
func productCaptureFrameLabel(face: String, confidence: Double?) -> [String: Any]? {
  guard ProductCaptureFaceVocabulary.faces.contains(face) else { return nil }
  if let confidence {
    guard confidence.isFinite, (0...1).contains(confidence) else { return nil }
    return ["face": face, "faceConfidence": confidence]
  }
  return ["face": face]
}

// MARK: - What JS and the diagnostics get

/// A still's turn for JS (`captureProductStill`'s `turn`): the yaw (radians), the shift (m), the inliers' RMS (m), the
/// inlier share, the iterations, whether it is accepted and (flow v3 review) the outline's share and whether it is ambiguous.
func productCaptureTurnJSON(_ result: ProductCaptureTurnResult) -> [String: Any] {
  ["yaw": result.yaw, "shiftX": result.shift.x, "shiftZ": result.shift.y, "rms": result.rms.isFinite ? result.rms : NSNull(),
   "inliers": result.inlierShare, "iterations": result.iterations, "accepted": result.accepted, "outline": result.outlineShare,
   "ambiguous": result.ambiguous]
}

/// The `still` diagnostics line's turn fields (§21.3): the mode, the still's turn epoch when the turn is tracked and, when
/// the still was aligned, its yaw in degrees, the RMS, the inlier and outline shares, the iterations, whether it was
/// accepted and whether it was ambiguous.
func productCaptureTurnFields(_ result: ProductCaptureTurnResult?, mode: ProductCaptureTurnMode, epoch: Int? = nil) -> [String: Any] {
  var fields: [String: Any] = ["turnMode": mode.rawValue]
  if let epoch { fields["turnEpoch"] = epoch }
  guard let result else { return fields }
  fields["turnYaw"] = result.yaw * 180 / .pi
  if result.rms.isFinite { fields["turnRms"] = result.rms }
  fields["turnInliers"] = result.inlierShare
  fields["turnOutline"] = result.outlineShare
  fields["turnIterations"] = result.iterations
  fields["turnAccepted"] = result.accepted
  fields["turnAmbiguous"] = result.ambiguous
  return fields
}

/// OC-12 §22.3 (W1.7, device test 4: 5 of 8 stills unresolved, and nothing said how the live alignments went): the live
/// turn alignments' diagnostics line (`turnLive`): the yaw in degrees, whether it was accepted or ambiguous, the inlier
/// and outline shares, the iterations and the shift on the floor ("x,z" in metres, 4 decimals).
func productCaptureTurnLiveFields(_ result: ProductCaptureTurnResult) -> [String: Any] {
  let shift = [result.shift.x, result.shift.y].map { $0.isFinite ? String(format: "%.4f", $0) : "0" }.joined(separator: ",")
  return ["yaw": result.yaw * 180 / .pi, "accepted": result.accepted, "ambiguous": result.ambiguous, "inliers": result.inlierShare,
          "outline": result.outlineShare, "iterations": result.iterations, "shift": shift]
}

/// OC-12 wave 1 Code Review (M7): a live pass whose alignment is nil because the product had fewer than `minPoints` floor
/// points gets a `turnLive` line too (`reason: "points"` and the count), so a silent stretch reads as "too few points".
func productCaptureTurnLivePointsFields(_ count: Int) -> [String: Any] {
  ["reason": "points", "turnPoints": max(0, count)]
}

/// Whether a live pass's nil alignment was for too few points (the only nil the `turnLive` line reports).
func productCaptureTurnLiveTooFewPoints(_ count: Int) -> Bool { count < ProductCaptureTurnLimits.minPoints }

/// W1.7: the `turnLive` line's throttle: at most one line a second (by the frames' timestamps), plus one at once whenever
/// accepted or ambiguous changes against the last line. Cleared with the turn (a new reference, mode or world frame).
/// Wave 1 Code Review (M7): "too few points" is a state of its own in the same throttle (a change to or from it is a line
/// at once).
struct ProductCaptureTurnLiveLog {
  static let interval = 1.0
  private enum State: Equatable { case aligned(accepted: Bool, ambiguous: Bool), points }
  private var lastAt: Double?
  private var last: State?

  /// Whether the live alignment at `time` (s) gets a line; when it does, it becomes the last line.
  mutating func take(_ result: ProductCaptureTurnResult, at time: Double) -> Bool {
    take(.aligned(accepted: result.accepted, ambiguous: result.ambiguous), at: time)
  }

  /// Whether a live pass at `time` (s) whose alignment was nil for too few points gets a line.
  mutating func takePoints(at time: Double) -> Bool { take(.points, at: time) }

  private mutating func take(_ state: State, at time: Double) -> Bool {
    guard last != state || lastAt.map({ time - $0 >= Self.interval || time < $0 }) ?? true else { return false }
    lastAt = time; last = state
    return true
  }

  mutating func clear() { self = ProductCaptureTurnLiveLog() }
}

// MARK: - The manifest's turn fields (flow v3 review, findings 2 and 3)

/// A frame's turn fields (the shared contract). Flow v3 review round 2 (findings 5, 6, 7): with the turn tracked (`epoch`
/// set: "turn" or "both") a frame carries `turnEpoch` and exactly one of
/// - `productYaw` (radians, relative to the epoch's reference still, the first still of the epoch the tracker could use) and
///   `productShift` ([x, z] m, the tracker's floor-plane shift in the same convention), from an accepted, not ambiguous
///   alignment (the reference still itself is yaw 0);
/// - `turnUnresolved: true`: the tracker ran on the still (or should have: no lock yet, no Vision mask, too few floor points,
///   no depth) but did not accept, or the alignment was ambiguous.
/// `turnPivot` ([x, z] world m) is the pivot that alignment used (the lock box centre of the epoch); absent without a lock.
/// Walking (no epoch) writes none of them. Non-finite numbers are left out, never a failed still.
struct ProductCaptureTurnRecord: Equatable {
  var epoch: Int?
  var yaw: Double?
  var shift: [Double]?
  var pivot: [Double]?
  var unresolved = false
}

func productCaptureTurnRecord(_ result: ProductCaptureTurnResult?, epoch: Int?, pivot: SIMD2<Double>? = nil) -> ProductCaptureTurnRecord {
  guard let epoch, epoch >= 0 else { return ProductCaptureTurnRecord() }
  let pivotXZ = pivot.flatMap { $0.x.isFinite && $0.y.isFinite ? [$0.x, $0.y] : nil }
  guard let result, result.accepted, !result.ambiguous, result.yaw.isFinite, result.shift.x.isFinite, result.shift.y.isFinite,
        let pivotXZ else {
    return ProductCaptureTurnRecord(epoch: epoch, pivot: pivotXZ, unresolved: true)
  }
  return ProductCaptureTurnRecord(epoch: epoch, yaw: result.yaw, shift: [result.shift.x, result.shift.y], pivot: pivotXZ)
}

/// Flow v3 review round 2 (finding 6): the host's turn epochs. A still requested with the turn tracked is stamped with the
/// current epoch, whether or not the tracker can run on it, and marks it used; walking stamps nothing. Every restart of the
/// tracker's reference (a retry, a tap, "Doğru", "Yeniden ölç", a re-lock, a mode change to or from walking) moves the epoch
/// on, once a still used it. A host starts past a draft's highest epoch (a resume, an append).
struct ProductCaptureTurnEpochs {
  private(set) var current: Int
  private(set) var used = false

  init(frames: [[String: Any]] = []) { current = productCaptureNextTurnEpoch(frames) }

  /// A still requested now: its epoch with the turn tracked, nil walking.
  mutating func stamp(tracks: Bool) -> Int? {
    guard tracks else { return nil }
    used = true
    return current
  }

  /// The tracker restarts its reference: a new epoch once a still used this one.
  mutating func restart() {
    if used { current += 1; used = false }
  }
}

/// The first turn epoch of a host: one past the highest a stored frame carries (a resume or an append starts a new one),
/// else 0. A frame of an older draft with `productYaw` but no `turnEpoch` counts as epoch 0.
func productCaptureNextTurnEpoch(_ frames: [[String: Any]]) -> Int {
  let epochs = frames.compactMap { frame -> Int? in
    if let epoch = frame["turnEpoch"] as? Int, epoch >= 0 { return epoch }
    return frame["productYaw"] != nil ? 0 : nil
  }
  return epochs.max().map { $0 + 1 } ?? 0
}

// MARK: - The dial (§21.3)

/// The dial's segments: the four sides as wedges around the top's disc, seen from above with the front at the bottom
/// (towards the vendor), the right on the right. Angles in radians, UIKit's (0 to the right, clockwise as y grows down).
enum ProductCaptureDial {
  static let sides = ["front", "right", "back", "left", "top"]
  /// The states JS sends: seen (filled), missing (outlined) or off (not required, faint).
  static let states: Set<String> = ["seen", "missing", "off"]
  static func centreAngle(_ side: String) -> Double? {
    switch side {
    case "front": return .pi / 2
    case "right": return 0
    case "back": return -.pi / 2
    case "left": return .pi
    default: return nil
    }
  }
  /// Each wedge spans this much (radians), leaving a gap between neighbours.
  static let wedge = 80 * Double.pi / 180
}
