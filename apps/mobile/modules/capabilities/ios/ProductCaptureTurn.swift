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
                                      ambiguous: Bool = false) -> ProductCaptureTurnResult {
  let score = productCaptureTurnScore(aligned, reference: reference, yaw: yaw, shift: shift, centre: centre)
  let outlineShare = outline.count >= ProductCaptureTurnLimits.minOutlinePoints
    ? productCaptureTurnScore(outline, reference: reference, yaw: yaw, shift: shift, centre: centre).share : 0
  let stepOK = abs(productCaptureWrap(yaw - previousYaw)) <= ProductCaptureTurnLimits.maxStep + 1e-9
  let candidate = ProductCaptureTurnResult(yaw: yaw, shift: shift, rms: score.rms, inlierShare: score.share, iterations: iterations, accepted: false,
                                           outlineShare: outlineShare, ambiguous: ambiguous)
  return ProductCaptureTurnResult(yaw: yaw, shift: shift, rms: score.rms, inlierShare: score.share, iterations: iterations,
                                  accepted: !ambiguous && stepOK && productCaptureTurnFits(candidate), outlineShare: outlineShare, ambiguous: ambiguous)
}

/// Flow v3 review (finding 4): a fixed turn scored by the same gates as an alignment (no ICP, no ambiguity check). For the
/// host tests: a pose 29° off on a filled footprint passes the old all-cells gates and fails the outline's.
func productCaptureTurnEvaluate(reference: ProductCaptureTurnReference, points: [ProductCaptureFloorPoint], centre: SIMD2<Double>,
                                yaw: Double, shift: SIMD2<Double>, previousYaw: Double) -> ProductCaptureTurnResult {
  productCaptureTurnResult(aligned: productCaptureTurnThin(points, ProductCaptureTurnLimits.alignedPoints),
                           outline: productCaptureTurnThin(productCaptureTurnOutline(points), ProductCaptureTurnLimits.alignedPoints),
                           reference: reference, centre: centre, yaw: yaw, shift: shift, previousYaw: previousYaw, iterations: 0)
}

/// OC-12 §21.3: the product's turn since the reference from its floor-plane points.
/// - The starts: the previous yaw, then every `startStep` within `maxStep` of it, each turning about `centre` with no shift,
///   scored on about `scoredPoints` of the points; the best `refinedStarts` are refined by the ICP (at most `maxIterations`
///   each, on at most `alignedPoints`: pairs within `pairDistance` of a like height, a rigid 2D fit, until it no longer moves).
/// - The refinement with the most inliers (then the lowest RMS) is the answer; it is accepted when its RMS is at most
///   `maxRms`, its inlier share at least `minInlierShare`, its outline's share at least `minOutlineShare` and its turn from
///   the previous yaw at most `maxStep`.
/// - Flow v3 review (finding 4): the turn half a turn from it (outside the starts' window) is refined too, from the same
///   shift and from the one that keeps the matched points' centre; when one fits within `ambiguityMargin` of the answer
///   (or better), the answer is ambiguous and not accepted.
/// Nil with fewer than `minPoints` points or an empty reference.
func productCaptureTurnAlign(reference: ProductCaptureTurnReference, points: [ProductCaptureFloorPoint], centre: SIMD2<Double>,
                             previousYaw: Double) -> ProductCaptureTurnResult? {
  guard points.count >= ProductCaptureTurnLimits.minPoints, !reference.isEmpty, previousYaw.isFinite else { return nil }
  let sample = productCaptureTurnThin(points, ProductCaptureTurnLimits.scoredPoints)
  let aligned = productCaptureTurnThin(points, ProductCaptureTurnLimits.alignedPoints)
  let outline = productCaptureTurnThin(productCaptureTurnOutline(points), ProductCaptureTurnLimits.alignedPoints)
  let steps = Int((ProductCaptureTurnLimits.maxStep / ProductCaptureTurnLimits.startStep).rounded(.down))
  let offsets = [0] + (1...steps).flatMap { [$0, -$0] }
  let starts = offsets.map { k -> (yaw: Double, cost: Double) in
    let yaw = productCaptureWrap(previousYaw + Double(k) * ProductCaptureTurnLimits.startStep)
    return (yaw, productCaptureTurnScore(sample, reference: reference, yaw: yaw, shift: SIMD2(0, 0), centre: centre).cost)
  }
  // Stable: an equal cost keeps the start nearer the previous yaw.
  let best = starts.enumerated().sorted { $0.element.cost != $1.element.cost ? $0.element.cost < $1.element.cost : $0.offset < $1.offset }
    .prefix(ProductCaptureTurnLimits.refinedStarts).map { $0.element.yaw }
  let better = { (a: ProductCaptureTurnResult, b: ProductCaptureTurnResult) -> Bool in
    a.inlierShare > b.inlierShare + 1e-9 || (abs(a.inlierShare - b.inlierShare) <= 1e-9 && a.rms < b.rms)
  }
  var chosen: ProductCaptureTurnResult?
  for start in best {
    let refined = productCaptureTurnRefine(aligned, reference: reference, centre: centre, yaw: start, shift: SIMD2(0, 0))
    let result = productCaptureTurnResult(aligned: aligned, outline: outline, reference: reference, centre: centre, yaw: refined.yaw,
                                          shift: refined.shift, previousYaw: previousYaw, iterations: refined.iterations)
    if let current = chosen { if better(result, current) { chosen = result } } else { chosen = result }
  }
  guard let answer = chosen, answer.accepted else { return chosen }
  // Half a turn away. Turning by π about the pivot moves the matched points' centre m to 2c - m; the second start's shift
  // 2 R(yaw)(m - c) puts it back (a footprint symmetric about its own centre, not the pivot).
  let matched = aligned.map { productCaptureTurnUndo($0, yaw: answer.yaw, shift: answer.shift, centre: centre).p }
  let mean = matched.reduce(SIMD2(0, 0), +) / Double(max(1, matched.count))
  let flipped = productCaptureWrap(answer.yaw + .pi)
  let alternatives = [answer.shift, answer.shift + 2 * productCaptureTurnRotate(mean - centre, answer.yaw)].map { shift -> ProductCaptureTurnResult in
    let refined = productCaptureTurnRefine(aligned, reference: reference, centre: centre, yaw: flipped, shift: shift)
    return productCaptureTurnResult(aligned: aligned, outline: outline, reference: reference, centre: centre, yaw: refined.yaw,
                                    shift: refined.shift, previousYaw: previousYaw, iterations: refined.iterations)
  }
  let margin = ProductCaptureTurnLimits.ambiguityMargin
  let rival = alternatives.contains { alt in
    // The refinement must stay about half a turn away (not slide back to the answer) and fit as well.
    abs(productCaptureWrap(alt.yaw - answer.yaw)) >= .pi / 2 && productCaptureTurnFits(alt)
      && alt.inlierShare >= answer.inlierShare - margin && alt.outlineShare >= answer.outlineShare - margin
  }
  guard rival else { return answer }
  return productCaptureTurnResult(aligned: aligned, outline: outline, reference: reference, centre: centre, yaw: answer.yaw, shift: answer.shift,
                                  previousYaw: previousYaw, iterations: answer.iterations, ambiguous: true)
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

  var hasReference: Bool { !reference.isEmpty }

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
    guard let result = productCaptureTurnAlign(reference: reference, points: points, centre: centre, previousYaw: yaw) else { return nil }
    apply(result)
    if result.accepted {
      reference.add(points.map { productCaptureTurnUndo($0, yaw: result.yaw, shift: result.shift, centre: centre) })
    }
    return result
  }

  /// A live alignment (a Vision pass, against a reference that may be older): sets the turn when accepted.
  mutating func apply(_ result: ProductCaptureTurnResult) {
    if result.accepted { yaw = result.yaw; shift = result.shift; lost = false; ambiguous = false } else { lost = true; ambiguous = result.ambiguous }
  }
}

// MARK: - The faces (§21.2)

enum ProductCaptureFaceVocabulary {
  /// The AI's faces and the manifest frame's `face` (no bottom: the AI names what a person facing the front would).
  static let faces: Set<String> = ["front", "back", "left", "right", "top", "unknown"]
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
