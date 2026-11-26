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
struct ProductCaptureTurnResult: Equatable {
  let yaw: Double
  let shift: SIMD2<Double>
  let rms: Double
  let inlierShare: Double
  let iterations: Int
  let accepted: Bool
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

/// OC-12 §21.3: the product's turn since the reference from its floor-plane points.
/// - The starts: the previous yaw, then every `startStep` within `maxStep` of it, each turning about `centre` with no shift,
///   scored on about `scoredPoints` of the points; the best `refinedStarts` are refined by the ICP (at most `maxIterations`
///   each, on at most `alignedPoints`: pairs within `pairDistance` of a like height, a rigid 2D fit, until it no longer moves).
/// - The refinement with the most inliers (then the lowest RMS) is the answer; it is accepted when its RMS is at most
///   `maxRms`, its inlier share at least `minInlierShare` and its turn from the previous yaw at most `maxStep`.
/// Nil with fewer than `minPoints` points or an empty reference.
func productCaptureTurnAlign(reference: ProductCaptureTurnReference, points: [ProductCaptureFloorPoint], centre: SIMD2<Double>,
                             previousYaw: Double) -> ProductCaptureTurnResult? {
  guard points.count >= ProductCaptureTurnLimits.minPoints, !reference.isEmpty, previousYaw.isFinite else { return nil }
  let thin = { (limit: Int) -> [ProductCaptureFloorPoint] in
    let every = max(1, Int((Double(points.count) / Double(limit)).rounded(.up)))
    return Swift.stride(from: 0, to: points.count, by: every).map { points[$0] }
  }
  let sample = thin(ProductCaptureTurnLimits.scoredPoints)
  let aligned = thin(ProductCaptureTurnLimits.alignedPoints)
  let steps = Int((ProductCaptureTurnLimits.maxStep / ProductCaptureTurnLimits.startStep).rounded(.down))
  let offsets = [0] + (1...steps).flatMap { [$0, -$0] }
  let starts = offsets.map { k -> (yaw: Double, cost: Double) in
    let yaw = productCaptureWrap(previousYaw + Double(k) * ProductCaptureTurnLimits.startStep)
    return (yaw, productCaptureTurnScore(sample, reference: reference, yaw: yaw, shift: SIMD2(0, 0), centre: centre).cost)
  }
  // Stable: an equal cost keeps the start nearer the previous yaw.
  let best = starts.enumerated().sorted { $0.element.cost != $1.element.cost ? $0.element.cost < $1.element.cost : $0.offset < $1.offset }
    .prefix(ProductCaptureTurnLimits.refinedStarts).map { $0.element.yaw }
  var chosen: ProductCaptureTurnResult?
  for start in best {
    var yaw = start, shift = SIMD2<Double>(0, 0), iterations = 0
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
    let score = productCaptureTurnScore(aligned, reference: reference, yaw: yaw, shift: shift, centre: centre)
    let stepOK = abs(productCaptureWrap(yaw - previousYaw)) <= ProductCaptureTurnLimits.maxStep + 1e-9
    let result = ProductCaptureTurnResult(yaw: yaw, shift: shift, rms: score.rms, inlierShare: score.share, iterations: iterations,
      accepted: score.rms <= ProductCaptureTurnLimits.maxRms && score.share >= ProductCaptureTurnLimits.minInlierShare && stepOK)
    if let current = chosen {
      let better = result.inlierShare > current.inlierShare + 1e-9
        || (abs(result.inlierShare - current.inlierShare) <= 1e-9 && result.rms < current.rms)
      if better { chosen = result }
    } else { chosen = result }
  }
  return chosen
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

  var hasReference: Bool { !reference.isEmpty }

  mutating func clear() { self = ProductCaptureTurnTracker() }

  /// A still's floor points: the first with enough points becomes the reference (turn 0, accepted); a later one is aligned
  /// and, when accepted, joins the reference and sets the turn. Nil when the still has too few points.
  mutating func still(_ points: [ProductCaptureFloorPoint], centre: SIMD2<Double>) -> ProductCaptureTurnResult? {
    guard points.count >= ProductCaptureTurnLimits.minPoints else { return nil }
    guard hasReference else {
      reference.add(points)
      yaw = 0; shift = SIMD2(0, 0); lost = false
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
    if result.accepted { yaw = result.yaw; shift = result.shift; lost = false } else { lost = true }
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
/// inlier share, the iterations and whether it is accepted.
func productCaptureTurnJSON(_ result: ProductCaptureTurnResult) -> [String: Any] {
  ["yaw": result.yaw, "shiftX": result.shift.x, "shiftZ": result.shift.y, "rms": result.rms.isFinite ? result.rms : NSNull(),
   "inliers": result.inlierShare, "iterations": result.iterations, "accepted": result.accepted]
}

/// The `still` diagnostics line's turn fields (§21.3): the mode and, when the still was aligned, its yaw in degrees, the
/// RMS, the inlier share, the iterations and whether it was accepted.
func productCaptureTurnFields(_ result: ProductCaptureTurnResult?, mode: ProductCaptureTurnMode) -> [String: Any] {
  var fields: [String: Any] = ["turnMode": mode.rawValue]
  guard let result else { return fields }
  fields["turnYaw"] = result.yaw * 180 / .pi
  if result.rms.isFinite { fields["turnRms"] = result.rms }
  fields["turnInliers"] = result.inlierShare
  fields["turnIterations"] = result.iterations
  fields["turnAccepted"] = result.accepted
  return fields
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
