import CoreImage
import ImageIO
import Foundation
import simd

// OC-12 S4R-2: host checks of ProductCaptureMath.swift (and the manifest v2 records of ProductDepthCaptureStore.swift).
// Synthetic data only; no files. Built by tests/run-host-tests.sh productcapture together with CaptureUtilities.swift,
// HomeCaptureStore.swift (homeCaptureISO), RoomScanStore.swift, the store and the maths.

func check(_ condition: Bool, _ message: String, line: Int = #line) {
  if !condition { fatalError("FAIL line \(line): \(message)") }
}
func near(_ a: Double, _ b: Double, _ tolerance: Double = 1e-6) -> Bool { abs(a - b) <= tolerance }

/// A product's surface points: a box of `size` turned by `yaw` about its centre, standing on a floor at `floorY`, plus
/// floor points around it.
func boxPoints(centre: SIMD2<Double>, size: ProductCaptureSize, yaw: Double, floorY: Double) -> [SIMD3<Double>] {
  var out: [SIMD3<Double>] = []
  let n = 14
  for i in 0...n {
    for j in 0...n {
      let a = Double(i) / Double(n) - 0.5, b = Double(j) / Double(n) - 0.5
      // Local (x right, z front) on the four sides and the top; the turn by yaw as in the maths' convention.
      let locals: [(Double, Double, Double)] = [
        (a * size.width, floorY + (b + 0.5) * size.height, size.depth / 2), (a * size.width, floorY + (b + 0.5) * size.height, -size.depth / 2),
        (size.width / 2, floorY + (b + 0.5) * size.height, a * size.depth), (-size.width / 2, floorY + (b + 0.5) * size.height, a * size.depth),
        (a * size.width, floorY + size.height, b * size.depth),
      ]
      for (x, y, z) in locals {
        out.append(SIMD3(centre.x + x * cos(yaw) + z * sin(yaw), y, centre.y - x * sin(yaw) + z * cos(yaw)))
      }
    }
  }
  for i in 0..<200 { out.append(SIMD3(centre.x + Double(i % 20) * 0.1 - 1, floorY + 0.002, centre.y + Double(i / 20) * 0.1 - 1)) }
  return out
}


/// OC-12 §21.3: an armchair (seat, two arms, a back at its rear; product frame x right, z front, y up, floor 0) seen by a
/// fixed camera `toCamera` (a horizontal unit vector in the product frame) from 25° above: the surface points on a 1 cm grid
/// that face the camera and that no part hides (a parallel ray towards the camera), with ±3 mm noise. Returned in the world
/// frame of a product turned by `yaw` about `centre` and then shifted by `shift` (x, z).
func turnedArmchairPoints(yaw: Double, shift: SIMD2<Double>, centre: SIMD2<Double>, seed: UInt64) -> [SIMD3<Double>] {
  typealias Part = (lo: SIMD3<Double>, hi: SIMD3<Double>)
  let parts: [Part] = [
    (SIMD3(-0.3, 0.1, -0.25), SIMD3(0.3, 0.45, 0.4)), (SIMD3(-0.4, 0.1, -0.4), SIMD3(-0.3, 0.65, 0.4)),
    (SIMD3(0.3, 0.1, -0.4), SIMD3(0.4, 0.65, 0.4)), (SIMD3(-0.4, 0.1, -0.4), SIMD3(0.4, 0.95, -0.25)),
  ]
  // The camera stays at world +z of the centre: in the product frame it is turned back by the product's yaw.
  let horizontal = productCaptureTurnRotate(SIMD2(0, 1), -yaw)
  let elevation = 25 * Double.pi / 180
  let toCamera = SIMD3(horizontal.x * cos(elevation), sin(elevation), horizontal.y * cos(elevation))
  let hidden = { (p: SIMD3<Double>) -> Bool in
    parts.contains { part in
      var t0 = 1e-4, t1 = Double.infinity
      for axis in 0..<3 {
        let o = p[axis], d = toCamera[axis]
        if abs(d) < 1e-12 { if o <= part.lo[axis] || o >= part.hi[axis] { return false }; continue }
        var a = (part.lo[axis] - o) / d, b = (part.hi[axis] - o) / d
        if a > b { swap(&a, &b) }
        t0 = max(t0, a); t1 = min(t1, b)
        if t0 >= t1 { return false }
      }
      return true
    }
  }
  var state = seed
  let noise = { () -> Double in
    state = state &* 6364136223846793005 &+ 1442695040888963407
    return (Double(state >> 11) / Double(1 << 53) - 0.5) * 0.006
  }
  var out: [SIMD3<Double>] = []
  let step = 0.01
  for part in parts {
    // The five faces (no bottom): outward normal and the two axes the face spans.
    let faces: [(normal: SIMD3<Double>, fixed: Int, value: Double, u: Int, v: Int)] = [
      (SIMD3(0, 1, 0), 1, part.hi.y, 0, 2), (SIMD3(1, 0, 0), 0, part.hi.x, 1, 2), (SIMD3(-1, 0, 0), 0, part.lo.x, 1, 2),
      (SIMD3(0, 0, 1), 2, part.hi.z, 0, 1), (SIMD3(0, 0, -1), 2, part.lo.z, 0, 1),
    ]
    for face in faces where simd_dot(face.normal, toCamera) > 0.05 {
      var a = part.lo[face.u]
      while a <= part.hi[face.u] + 1e-9 {
        var b = part.lo[face.v]
        while b <= part.hi[face.v] + 1e-9 {
          var local = SIMD3<Double>(0, 0, 0)
          local[face.fixed] = face.value; local[face.u] = a; local[face.v] = b
          if !hidden(local + face.normal * 1e-6) {
            let flat = productCaptureTurnRotate(SIMD2(local.x, local.z), yaw) + centre + shift
            out.append(SIMD3(flat.x + noise(), local.y + noise(), flat.y + noise()))
          }
          b += step
        }
        a += step
      }
    }
  }
  return out
}

/// Flow v3 review (finding 4): a filled, flat-topped product (an ottoman, a cabinet) as LiDAR sees its top from above:
/// the top on a 1 cm grid, turned by `yaw` about `centre` (the maths' convention), its front edge seen too.
func flatTopPoints(centre: SIMD2<Double>, width: Double, depth: Double, height: Double, yaw: Double) -> [SIMD3<Double>] {
  var out: [SIMD3<Double>] = []
  var x = -width / 2
  while x <= width / 2 + 1e-9 {
    var z = -depth / 2
    while z <= depth / 2 + 1e-9 {
      let flat = productCaptureTurnRotate(SIMD2(x, z), yaw) + centre
      out.append(SIMD3(flat.x, height, flat.y))
      z += 0.01
    }
    x += 0.01
  }
  return out
}

@main
struct ProductCaptureMathTests {
  static func main() {
// MARK: - Box

do {
  let size = ProductCaptureSize(width: 0.8, depth: 0.4, height: 0.9)
  let yaw = 30 * Double.pi / 180
  let points = boxPoints(centre: SIMD2(1, -2), size: size, yaw: yaw, floorY: -1.4)
  // The camera stands in front of the product (along its front axis).
  let viewer = SIMD3(1 + 2 * sin(yaw), -0.2, -2 + 2 * cos(yaw))
  guard let box = productCaptureBox(points: points, floorY: -1.4, viewer: viewer, previousYaw: nil) else { fatalError("FAIL: no box") }
  check(near(box.size.width, 0.8, 0.02) && near(box.size.depth, 0.4, 0.02) && near(box.size.height, 0.9, 0.02), "size \(box.size)")
  check(near(box.yaw, yaw, 1.5 * .pi / 180), "yaw \(box.yaw * 180 / .pi)")
  check(near(box.centre[0], 1, 0.01) && near(box.centre[2], -2, 0.01) && near(box.centre[1], -1.4 + 0.45, 0.01), "centre \(box.centre)")
  check(box.floorY == -1.4, "floor")

  // Seen from the product's right side first, the front is that side: width and depth swap and yaw turns by 90°.
  let side = SIMD3(1 + 2 * cos(yaw), -0.2, -2 - 2 * sin(yaw))
  guard let turned = productCaptureBox(points: points, floorY: -1.4, viewer: side, previousYaw: nil) else { fatalError("FAIL: no box") }
  check(near(productCaptureWrap(turned.yaw - yaw), .pi / 2, 1.5 * .pi / 180), "turned yaw \(turned.yaw * 180 / .pi)")
  check(near(turned.size.width, 0.4, 0.02) && near(turned.size.depth, 0.8, 0.02), "turned size \(turned.size)")

  // Re-found from the side with the previous yaw, the front stays.
  guard let kept = productCaptureBox(points: points, floorY: -1.4, viewer: side, previousYaw: box.yaw) else { fatalError("FAIL: no box") }
  check(near(kept.yaw, box.yaw, 1.5 * .pi / 180) && near(kept.size.width, 0.8, 0.02), "kept \(kept.yaw)")

  // Floor points alone, or too few points, make no box.
  check(productCaptureBox(points: points.filter { $0.y < -1.39 }, floorY: -1.4, viewer: viewer, previousYaw: nil) == nil, "floor only")
  check(productCaptureBox(points: Array(points.prefix(10)), floorY: -1.4, viewer: viewer, previousYaw: nil) == nil, "too few")

  // A declared box faces the viewer.
  guard let declared = productCaptureDeclaredBox(seed: SIMD3(0, -1, -2), floorY: -1.4, declared: size, viewer: SIMD3(0, 0, 0)) else {
    fatalError("FAIL: no declared box")
  }
  check(near(declared.yaw, 0) && near(declared.centre[1], -1.4 + 0.45), "declared \(declared)")
}

// MARK: - Pose, aim, rate

do {
  let box = ProductCaptureBox(centre: [0, 0.5, 0], size: ProductCaptureSize(width: 0.5, depth: 0.5, height: 1), yaw: .pi / 2, floorY: 0)
  // yaw 90°: the front looks along world +x, the product's right side along world -z.
  let front = productCapturePose(camera: SIMD3(2, 0.5, 0), box: box)!
  check(near(front.azimuth, 0) && near(front.elevation, 0) && near(front.distance, 2), "front \(front)")
  let right = productCapturePose(camera: SIMD3(0, 0.5, -2), box: box)!
  check(near(right.azimuth, 90), "right \(right)")
  let left = productCapturePose(camera: SIMD3(0, 0.5, 2), box: box)!
  check(near(left.azimuth, -90), "left \(left)")
  let back = productCapturePose(camera: SIMD3(-2, 0.5, 0), box: box)!
  check(near(abs(back.azimuth), 180), "back \(back)")
  let above = productCapturePose(camera: SIMD3(1, 1.5, 0), box: box)!
  check(near(above.elevation, 45) && near(above.distance, 2.squareRoot()), "above \(above)")
  check(productCapturePose(camera: SIMD3(0, 0.5, 0), box: box) == nil, "at the centre")

  let ahead = productCaptureAim(camera: SIMD3(0, 0, 0), forward: SIMD3(0, 0, -1), target: SIMD3(0, 0, -2))!
  check(near(ahead.pitch, 0) && near(ahead.yaw, 0), "ahead")
  let up = productCaptureAim(camera: SIMD3(0, 0, 0), forward: SIMD3(0, 0, -1), target: SIMD3(0, 2, -2))!
  check(near(up.pitch, 45) && near(up.yaw, 0), "up \(up)")
  let toRight = productCaptureAim(camera: SIMD3(0, 0, 0), forward: SIMD3(0, 0, -1), target: SIMD3(2, 0, -2))!
  check(near(toRight.yaw, 45), "right \(toRight)")

  let identity: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  let a = 10 * Double.pi / 180
  let turned: [Double] = [cos(a), 0, -sin(a), 0, 0, 1, 0, 0, sin(a), 0, cos(a), 0, 0.3, 0, 0, 1]
  check(near(productCaptureAngularRate(identity, turned, dt: 0.5)!, 20, 1e-6), "rate")
  check(productCaptureAngularRate(identity, turned, dt: 0) == nil, "dt 0")
  check(near(productCaptureAngularRate(identity, identity, dt: 0.1)!, 0), "still")

  // Projection: a point 2 m ahead lands on the principal point; one 1 m right on +fx/2.
  let k: [Double] = [1000, 1000, 960, 720]
  let centre = productCaptureProject(SIMD3(0, 0, -2), transform: identity, intrinsics: k)!
  check(near(centre.u, 960) && near(centre.v, 720), "project centre")
  let rightPoint = productCaptureProject(SIMD3(1, 1, -2), transform: identity, intrinsics: k)!
  check(near(rightPoint.u, 1460) && near(rightPoint.v, 220), "project right/up \(rightPoint)")
  check(productCaptureProject(SIMD3(0, 0, 2), transform: identity, intrinsics: k) == nil, "behind")
}

// MARK: - Depth points, masks, labels, sizes, grey

do {
  let identity: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  let depth: [Float] = [1, 1, 0.1, 5, 1, 1]
  let confidence: [UInt8] = [2, 1, 2, 2, 2, 2]
  let points = productCapturePoints(depth: depth, confidence: confidence, width: 3, height: 2, intrinsics: [2, 2, 1.5, 1],
                                    transform: identity) { u, _ in u != 2 }
  // Pixel 0 kept; 1 low confidence; 2 too near; 3 too far; 4 kept; 5 refused by `keep`.
  check(points.count == 2, "points \(points.count)")
  check(near(points[0].x, -0.5) && near(points[0].y, 0.25) && near(points[0].z, -1), "point 0 \(points[0])")
  check(productCapturePoints(depth: depth, confidence: [2], width: 3, height: 2, intrinsics: [2, 2, 1.5, 1], transform: identity) { _, _ in true }.isEmpty,
        "malformed confidence")

  var mask = [UInt8](repeating: 0, count: 10 * 10)
  for y in 2...6 { for x in 3...7 { mask[y * 10 + x] = 255 } }
  let placement = productCaptureMaskPlacement(mask, width: 10, height: 10)!
  check(near(placement.coverage, 0.25) && near(placement.margin, 0.2), "placement \(placement)")
  mask[0] = 255
  check(productCaptureMaskPlacement(mask, width: 10, height: 10)!.margin == 0, "touches the edge")
  check(productCaptureMaskPlacement([UInt8](repeating: 0, count: 4), width: 2, height: 2) == nil, "empty mask")

  var labels = [UInt8](repeating: 0, count: 8 * 4)
  for y in 0..<4 { for x in 4..<8 { labels[y * 8 + x] = 2 } }
  labels[0] = 1
  let reduced = productCaptureMask(labels: labels, width: 8, height: 4, label: 2, maxEdge: 4)!
  check(reduced.width == 4 && reduced.height == 2 && reduced.mask == [0, 0, 255, 255, 0, 0, 255, 255], "reduced \(reduced)")
  check(productCaptureMask(labels: labels, width: 8, height: 4, label: 0, maxEdge: 4) == nil, "label 0")
  check(productCaptureLabel(at: (5, 1), labels: labels, width: 8, height: 4, radius: 0) == 2, "label at")
  check(productCaptureLabel(at: (2.5, 1), labels: labels, width: 8, height: 4, radius: 2) == 2, "nearest label")
  check(productCaptureLabel(at: (2, 3), labels: labels, width: 8, height: 4, radius: 1) == 0, "no label near")
  check(productCaptureLabel(at: (-50, -50), labels: labels, width: 8, height: 4, radius: 2) == 0, "outside")

  let declared = ProductCaptureSize(width: 0.5, depth: 0.5, height: 0.8)
  let close = productCaptureDeclaredDifference(measured: ProductCaptureSize(width: 0.51, depth: 0.49, height: 0.8), declared: declared)
  check(!close.disagrees && near(close.width, 0.02), "2 % agrees")
  check(productCaptureDeclaredDifference(measured: ProductCaptureSize(width: 0.5, depth: 0.5, height: 0.83), declared: declared).disagrees, "3.75 % disagrees")

  // The live question's own tolerance (§19): 8 % agrees, 12 % does not; the 3 % rule is the default (the server card).
  let soft = ProductCaptureSize(width: 0.54, depth: 0.5, height: 0.8)
  check(productCaptureDeclaredDifference(measured: soft, declared: declared).disagrees, "8 % disagrees at 3 %")
  check(!productCaptureDeclaredDifference(measured: soft, declared: declared, tolerance: ProductCaptureMathLimits.liveDeclaredTolerance).disagrees,
        "8 % agrees live")
  check(productCaptureDeclaredDifference(measured: ProductCaptureSize(width: 0.56, depth: 0.5, height: 0.8), declared: declared,
                                         tolerance: ProductCaptureMathLimits.liveDeclaredTolerance).disagrees, "12 % disagrees live")

  let plane: [UInt8] = (0..<(8 * 6)).map { UInt8($0 % 8 * 30) }
  let grey = plane.withUnsafeBufferPointer { productCaptureGrey($0, width: 6, height: 6, bytesPerRow: 8, maxEdge: 3) }!
  check(grey.width == 3 && grey.height == 3 && grey.grey[0] == 0 && grey.grey[1] == 60, "grey \(grey)")
  check(plane.withUnsafeBufferPointer { productCaptureGrey($0, width: 9, height: 6, bytesPerRow: 8, maxEdge: 3) } == nil, "short rows")
  // OC-40: the product's look, a grid over its mask's rectangle: the same when it stands elsewhere in the frame, another
  // when what it shows changes; nil without it.
  do {
    let side = 40
    func scene(at offset: Int, dark: Bool) -> (grey: [UInt8], labels: [UInt8]) {
      var grey = [UInt8](repeating: 90, count: side * side), labels = [UInt8](repeating: 0, count: side * side)
      for y in 0..<16 { for x in 0..<16 {
        let i = (y + offset) * side + x + offset
        labels[i] = 2
        grey[i] = (x < 8) == dark ? 20 : 220
      } }
      return (grey, labels)
    }
    func look(_ s: (grey: [UInt8], labels: [UInt8]), label: UInt8 = 2) -> [Double]? {
      productCaptureLook(grey: s.grey, width: side, height: side, labels: s.labels, labelsWidth: side, labelsHeight: side, label: label)
    }
    let first = look(scene(at: 2, dark: true))
    check(first?.count == 64 && first?[0] == 20 && first?[7] == 220, "the look is the grid's means: \(String(describing: first))")
    check(look(scene(at: 20, dark: true)) == first, "the look follows the product in the frame")
    check(look(scene(at: 2, dark: false)) != first, "another side looks different")
    check(look(scene(at: 2, dark: true), label: 3) == nil, "no product, no look")
  }
}

// MARK: - §19 device test 1: a crowded room (the seed-neighbourhood filter)

do {
  // A brown armchair 80 x 85 x 100 cm facing the camera (+z), on the floor at y = 0, in a narrow room: a neighbouring
  // chair 0.5 m to its right, a loose cushion on the seat sticking 4 cm out at the front, a rug 0.8 cm high under and
  // around it, and a step behind it. Vision's instance under the tap holds all of them (the merged instance), and the
  // mask's edge takes a strip of the wall behind.
  let floorY = 0.0
  let armchair = ProductCaptureSize(width: 0.8, depth: 0.85, height: 1.0)
  var points = boxPoints(centre: SIMD2(0, 0), size: armchair, yaw: 0, floorY: floorY)
  // The neighbour: 0.5 m of gap from the armchair's right side (x = 0.4), a 50 x 50 x 90 cm chair.
  points += boxPoints(centre: SIMD2(0.4 + 0.5 + 0.25, 0.05), size: ProductCaptureSize(width: 0.5, depth: 0.5, height: 0.9), yaw: 0, floorY: floorY)
  // The cushion on the seat (45 cm high), 60 x 60 x 15 cm, its front 4 cm past the armchair's front.
  for i in 0...12 { for j in 0...12 {
    points.append(SIMD3(-0.3 + 0.6 * Double(i) / 12, 0.45 + 0.15, 0.425 + 0.04 - 0.6 * Double(j) / 12))
    points.append(SIMD3(-0.3 + 0.6 * Double(i) / 12, 0.45 + 0.15 * Double(j) / 12, 0.425 + 0.04))
  } }
  // The rug: 0.8 cm above the floor, 2.4 x 2 m.
  for i in 0..<40 { for j in 0..<30 { points.append(SIMD3(-1.2 + Double(i) * 0.06, floorY + 0.008, -1 + Double(j) * 0.066)) } }
  // The step behind: 1.6 m wide, 30 cm deep, 18 cm high, from z = -0.95.
  points += boxPoints(centre: SIMD2(-0.2, -1.1), size: ProductCaptureSize(width: 1.6, depth: 0.3, height: 0.18), yaw: 0, floorY: floorY)
  // The wall behind seen through the mask's edge: a strip 1.4 m back.
  for i in 0..<30 { for j in 0..<10 { points.append(SIMD3(-0.6 + Double(i) * 0.04, 0.2 + Double(j) * 0.08, -1.4)) } }

  let viewer = SIMD3(0.1, 1.3, 2.2)
  let live = ProductCaptureMathLimits.liveDeclaredTolerance
  guard let merged = productCaptureBox(points: points, floorY: floorY, viewer: viewer, previousYaw: nil) else { fatalError("FAIL: merged box") }
  check(productCaptureDeclaredDifference(measured: merged.size, declared: armchair, tolerance: live).disagrees,
        "before the filter the merged box disagrees even at 10 %: \(merged.size)")
  check(merged.size.width > 1.2 || merged.size.depth > 1.2, "the merged box takes the neighbour or the step: \(merged.size)")
  print("crowded room, merged instance: box \(merged.size)")

  // Two taps: on the front face and on the seat (the near surface either way).
  for seed in [SIMD3(0.05, 0.5, 0.425), SIMD3(-0.1, 0.6, 0.1)] {
    let kept = productCaptureNearSeed(points, seed: seed, floorY: floorY, declared: armchair)
    check(near(kept.radius, 0.6 * 0.85 + 0.15), "radius \(kept.radius)")
    guard let box = productCaptureBox(points: kept.points, floorY: floorY, viewer: viewer, previousYaw: nil) else { fatalError("FAIL: filtered box") }
    let d = productCaptureDeclaredDifference(measured: box.size, declared: armchair, tolerance: live)
    check(!d.disagrees, "after the filter the box agrees within 10 % (seed \(seed)): \(box.size) \(d)")
    print("crowded room, seed \(seed): \(points.count) -> \(kept.points.count) points, box \(box.size), difference \(d)")
    check(kept.points.allSatisfy { $0.x < 0.9 && $0.z > -0.95 }, "neither the neighbour nor the step is kept (seed \(seed))")
  }
  // Without a typed size the radius is 1.2 m around the seed, and the centre is not pushed.
  let loose = productCaptureNearSeed(points, seed: SIMD3(0, 0.5, 0.425), floorY: floorY, declared: nil)
  check(loose.radius == ProductCaptureMathLimits.seedRadius && loose.centre == SIMD2(0, 0.425), "without a size: 1.2 m around the seed")
  check(!loose.points.contains { $0.z < -1.3 }, "the wall strip is not kept without a size either")
  // A neighbour merged into the instance never drags the centre more than half the typed longer side from the seed.
  let crowded = points + (0..<4000).map { SIMD3(0.75 + Double($0 % 40) * 0.01, 0.5, 0.1 + Double($0 / 40) * 0.003) }
  let dragged = productCaptureNearSeed(crowded, seed: SIMD3(0.05, 0.5, 0.425), floorY: floorY, declared: armchair)
  check(simd_length(dragged.centre - SIMD2(0.05, 0.425)) <= 0.425 + 1e-9, "clamped centre \(dragged.centre)")
  check(productCaptureNearSeed([], seed: SIMD3(0, 0, 0), floorY: 0, declared: armchair).points.isEmpty, "no points")
}

// MARK: - Manifest v2 records (the readers' fixture shape)

do {
  let id = "0b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b"
  let options: [String: Any] = ["templateId": "cantilever_chair", "againstWall": false, "bottomVisible": true,
    "declared": ["width": 0.52, "depth": 0.58, "height": 0.82], "materialHints": ["seat": "black leather"], "declaredUnseen": ["back"]]
  guard var header = ProductCaptureHeader.fromOptions(options, captureId: id, createdAt: Date(timeIntervalSince1970: 0), deviceModel: "iPhone15,3") else {
    fatalError("FAIL: header")
  }
  check(header.declared == ProductCaptureSize(width: 0.52, depth: 0.58, height: 0.82), "declared")
  for bad: [String: Any] in [
    options.merging(["templateId": "sofa"]) { $1 }, options.merging(["declared": ["width": 0, "depth": 1, "height": 1]]) { $1 },
    options.merging(["declaredUnseen": ["back", "back"]]) { $1 }, options.merging(["materialHints": ["../seat": "oak"]]) { $1 },
    options.merging(["declared": "big"]) { $1 }, options.filter { $0.key != "againstWall" },
  ] {
    check(ProductCaptureHeader.fromOptions(bad, captureId: id, createdAt: Date(), deviceModel: "iPhone15,3") == nil, "bad options \(bad)")
  }
  check(ProductCaptureHeader.fromOptions(options.merging(["declared": NSNull()]) { $1 }, captureId: id, createdAt: Date(), deviceModel: "x")?.declared == nil,
        "null declared")
  header.notShot = ["closeup_foot"]
  let pose: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.1, -0.2, -0.4, 1]
  let frame = ProductCaptureFrameRecord(index: 0, segment: 0, role: "view", target: "front", part: nil, imageWidth: 4032, imageHeight: 3024,
    highResolution: true, depth: ProductCaptureDepthRecord(width: 256, height: 192, intrinsics: [212.9, 212.9, 127.6, 95.8], transform: pose,
    timestamp: 81234.5, hasConfidence: true), maskWidth: 512, maskHeight: 384, intrinsics: [3352.6, 3352.6, 2011.4, 1508.7], transform: pose,
    light: (940.5, 4810.2), exposure: (0.0166, -0.25), sharpness: 412.7, timestamp: 81234.52, auto: true)
  check(frame.isValid, "frame valid")
  let json = frame.json
  check((json["image"] as? [String: Any])?["source"] as? String == "high_resolution", "source")
  check((json["confidence"] as? [String: Any])?["file"] as? String == "000.conf" && (json["mask"] as? [String: Any])?["file"] as? String == "000.mask", "files")
  check((json["part"] is NSNull) && (json["depth"] as? [String: Any])?["timestamp"] as? Double == 81234.5, "part null, depth pose")
  // §19: a high-resolution still's exposure 0 and colour temperature 0 are written as nulls, not a failed frame.
  let zeroLight = productCaptureLightRecord(ambientIntensity: 812, colorTemperature: 0)
  let zeroExposure = productCaptureExposureRecord(durationS: 0, offsetEV: 0)
  check(zeroLight == nil && zeroExposure == nil, "zero metadata becomes nil")
  check(productCaptureLightRecord(ambientIntensity: .nan, colorTemperature: 5000) == nil && productCaptureExposureRecord(durationS: 0.01, offsetEV: .infinity) == nil,
        "non-finite metadata becomes nil")
  check(productCaptureLightRecord(ambientIntensity: 812, colorTemperature: 4800)! == (812, 4800)
    && productCaptureExposureRecord(durationS: 0.01, offsetEV: -0.5)! == (0.01, -0.5), "good metadata kept")
  let zeroed = ProductCaptureFrameRecord(index: 0, segment: 0, role: "view", target: "front", part: nil, imageWidth: 4032, imageHeight: 3024,
    highResolution: true, depth: nil, maskWidth: nil, maskHeight: nil, intrinsics: [3352.6, 3352.6, 2011.4, 1508.7], transform: pose,
    light: zeroLight, exposure: zeroExposure, sharpness: 0, timestamp: 81234.52, auto: true)
  check(zeroed.isValid && zeroed.invalidReason == nil, "the zeroed still is a valid frame")
  check(zeroed.json["light"] is NSNull && zeroed.json["exposure"] is NSNull, "written with light and exposure null")
  // Unsanitised zeros would fail the frame; the reason names the check.
  let raw = ProductCaptureFrameRecord(index: 0, segment: 0, role: "view", target: "front", part: nil, imageWidth: 4032, imageHeight: 3024,
    highResolution: true, depth: nil, maskWidth: nil, maskHeight: nil, intrinsics: [3352.6, 3352.6, 2011.4, 1508.7], transform: pose,
    light: (812, 4800), exposure: (0, 0), sharpness: 0, timestamp: 81234.52, auto: true)
  check(raw.invalidReason == "exposure", "reason \(raw.invalidReason ?? "nil")")
  // OC-12 §21.3: a turn-mode still carries its `productYaw` (radians); without one the key is absent; a non-finite one fails.
  check(frame.json["productYaw"] == nil, "no productYaw without the turn")
  var turnedFrame = frame
  turnedFrame.productYaw = 1.2217
  check(turnedFrame.isValid && turnedFrame.json["productYaw"] as? Double == 1.2217, "productYaw written")
  turnedFrame.productYaw = .nan
  check(turnedFrame.invalidReason == "productYaw", "a NaN productYaw fails")
  let badK = ProductCaptureFrameRecord(index: 0, segment: 0, role: "view", target: "front", part: nil, imageWidth: 4032, imageHeight: 3024,
    highResolution: true, depth: nil, maskWidth: nil, maskHeight: nil, intrinsics: [0, 1, 0, 0], transform: pose,
    light: nil, exposure: nil, sharpness: 0, timestamp: 1, auto: true)
  check(badK.invalidReason == "intrinsics", "reason \(badK.invalidReason ?? "nil")")
  let closeupAsView = ProductCaptureFrameRecord(index: 1, segment: 0, role: "view", target: "closeup_detail", part: "seat", imageWidth: 10,
    imageHeight: 10, highResolution: false, depth: nil, maskWidth: nil, maskHeight: nil, intrinsics: [1, 1, 0, 0], transform: pose, light: nil,
    exposure: nil, sharpness: 0, timestamp: 0, auto: false)
  check(!closeupAsView.isValid, "close-up target needs the close-up role")
  guard let manifest = productCaptureManifest(header, frames: [json]) else { fatalError("FAIL: manifest") }
  check(manifest["schemaVersion"] as? Int == 2 && (manifest["notShot"] as? [String]) == ["closeup_foot"] && manifest["box"] is NSNull, "manifest")
  check(productCaptureManifest(header, frames: []) == nil, "no frames")
  var wrongIndex = json; wrongIndex["index"] = 3
  check(productCaptureManifest(header, frames: [wrongIndex]) == nil, "index order")
  // A draft round-trips to its header, frames and session count; it never keeps the box.
  header.box = ProductCaptureBox(centre: [0, 0, 0], size: ProductCaptureSize(width: 1, depth: 1, height: 1), yaw: 0, floorY: 0)
  guard let draft = productCaptureDraft(header, frames: [json], segments: 2),
    let data = try? JSONSerialization.data(withJSONObject: draft),
    let reread = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
    let resumed = productCaptureResume(reread) else { fatalError("FAIL: draft round trip") }
  check(draft["box"] is NSNull && draft["status"] as? String == "draft", "draft shape")
  check(resumed.segments == 2 && resumed.frames.count == 1 && resumed.header.notShot == ["closeup_foot"], "resumed")
  check(resumed.header.captureId == id && resumed.header.templateId == "cantilever_chair" && resumed.header.box == nil, "resumed header")
  check(resumed.header.declared == ProductCaptureSize(width: 0.52, depth: 0.58, height: 0.82), "resumed declared")
  check(productCaptureDraft(header, frames: [], segments: 1) != nil, "an empty draft")
  check(productCaptureDraft(header, frames: [json], segments: 0) == nil, "no session")
  var wrongStatus = reread; wrongStatus["status"] = "finished"
  check(productCaptureResume(wrongStatus) == nil, "only drafts resume")
  var badShot = reread; badShot["notShot"] = ["rear"]
  check(productCaptureResume(badShot) == nil, "bad not-shot")
  var nullDeclared = reread; nullDeclared["declared"] = NSNull()
  check(productCaptureResume(nullDeclared)?.header.declared == nil, "null declared resumes")
  header.notShot = ["manual"]
  check(productCaptureManifest(header, frames: [json]) == nil, "manual is never not-shot")
  header.notShot = ["closeup_foot"]

  // Flow v3 review (findings 2, 3, 7): the shared contract. The manifest's `captureMode` (the start choice, "both" by
  // default); a frame's `turnEpoch` with the turn tracked, and `productYaw` / `productShift` only from an accepted turn.
  check(header.captureMode == "both" && productCaptureManifest(header, frames: [json])?["captureMode"] as? String == "both", "captureMode by default")
  let accepted = ProductCaptureTurnResult(yaw: 0.61, shift: SIMD2(0.012, -0.004), rms: 0.008, inlierShare: 0.95, iterations: 9, accepted: true,
                                          outlineShare: 0.9)
  let walked = productCaptureTurnRecord(accepted, epoch: nil)
  check(walked.epoch == nil && walked.yaw == nil && walked.shift == nil, "walking writes no turn field")
  let refused = ProductCaptureTurnResult(yaw: 1.4, shift: SIMD2(0.3, 0.2), rms: 0.03, inlierShare: 0.4, iterations: 30, accepted: false)
  check(productCaptureTurnRecord(refused, epoch: 1) == ProductCaptureTurnRecord(epoch: 1, unresolved: true), "refused: the epoch, unresolved")
  var ambiguousTurn = accepted; ambiguousTurn.ambiguous = true
  check(productCaptureTurnRecord(ambiguousTurn, epoch: 1) == ProductCaptureTurnRecord(epoch: 1, unresolved: true), "ambiguous: the epoch, unresolved")
  check(productCaptureTurnRecord(nil, epoch: 3) == ProductCaptureTurnRecord(epoch: 3, unresolved: true), "no alignment (too few points): the epoch, unresolved")
  // Flow v3 review round 2 (findings 5-7): with the turn tracked a frame has exactly one of productYaw or turnUnresolved;
  // `turnPivot` is the pivot the alignment used (absent without a lock, left out when not finite); walking writes nothing.
  let pivot = SIMD2<Double>(0.42, -1.3)
  let reference = ProductCaptureTurnResult(yaw: 0, shift: SIMD2(0, 0), rms: 0, inlierShare: 1, iterations: 0, accepted: true)
  check(productCaptureTurnRecord(reference, epoch: 0, pivot: pivot) == ProductCaptureTurnRecord(epoch: 0, yaw: 0, shift: [0, 0], pivot: [0.42, -1.3]),
        "the reference still: yaw 0 and the pivot, never unresolved")
  let turnedRecord = productCaptureTurnRecord(accepted, epoch: 2, pivot: pivot)
  check(turnedRecord == ProductCaptureTurnRecord(epoch: 2, yaw: 0.61, shift: [0.012, -0.004], pivot: [0.42, -1.3]),
        "accepted: yaw, shift and pivot")
  for (name, result) in [("refused", refused as ProductCaptureTurnResult?), ("ambiguous", ambiguousTurn), ("no alignment", nil)] {
    let record = productCaptureTurnRecord(result, epoch: 4, pivot: pivot)
    check(record == ProductCaptureTurnRecord(epoch: 4, pivot: [0.42, -1.3], unresolved: true), "\(name): unresolved with the pivot")
    check(record.unresolved != (record.yaw != nil), "\(name): exactly one of productYaw or turnUnresolved")
  }
  check(productCaptureTurnRecord(nil, epoch: 4) == ProductCaptureTurnRecord(epoch: 4, unresolved: true), "no lock yet: unresolved, no pivot")
  check(productCaptureTurnRecord(accepted, epoch: 1, pivot: SIMD2(.nan, 0)) == ProductCaptureTurnRecord(epoch: 1, unresolved: true),
        "an invalid pivot cannot produce a tracked yaw")
  let nonFinite = ProductCaptureTurnResult(yaw: .infinity, shift: SIMD2(0, 0), rms: 0, inlierShare: 1, iterations: 1, accepted: true)
  check(productCaptureTurnRecord(nonFinite, epoch: 1, pivot: pivot).unresolved, "a non-finite yaw is unresolved, never a failed still")
  check(productCaptureTurnRecord(refused, epoch: nil, pivot: pivot) == ProductCaptureTurnRecord(), "walking: nothing, also no pivot")
  check(productCaptureTurnRecord(refused, epoch: -1, pivot: pivot) == ProductCaptureTurnRecord(), "a negative epoch: nothing")
  var epochFrame = frame
  epochFrame.productYaw = turnedRecord.yaw; epochFrame.turnEpoch = turnedRecord.epoch; epochFrame.productShift = turnedRecord.shift
  epochFrame.turnPivot = turnedRecord.pivot
  check(epochFrame.isValid && epochFrame.json["turnEpoch"] as? Int == 2 && epochFrame.json["productShift"] as? [Double] == [0.012, -0.004], "frame turn fields")
  check(frame.json["turnEpoch"] == nil && frame.json["productShift"] == nil, "absent without the turn")
  var badEpoch = epochFrame; badEpoch.turnEpoch = -1
  check(badEpoch.invalidReason == "turnEpoch", "a negative epoch fails")
  // Round 2: the pivot and the unresolved flag on the frame (absent stays absent; only a literal true is written).
  var unresolvedFrame = frame
  let unresolvedRecord = productCaptureTurnRecord(refused, epoch: 2, pivot: pivot)
  unresolvedFrame.turnEpoch = unresolvedRecord.epoch; unresolvedFrame.turnPivot = unresolvedRecord.pivot
  unresolvedFrame.turnUnresolved = unresolvedRecord.unresolved
  check(unresolvedFrame.isValid && unresolvedFrame.json["turnUnresolved"] as? Bool == true && unresolvedFrame.json["turnPivot"] as? [Double] == [0.42, -1.3]
    && unresolvedFrame.json["productYaw"] == nil, "an unresolved frame: epoch, pivot, the flag")
  check(frame.json["turnUnresolved"] == nil && frame.json["turnPivot"] == nil && epochFrame.json["turnUnresolved"] == nil, "absent stays absent")
  var pivotFrame = epochFrame; pivotFrame.turnPivot = [0.42, -1.3]
  check(pivotFrame.isValid && pivotFrame.json["turnPivot"] as? [Double] == [0.42, -1.3], "an accepted frame carries its pivot")
  pivotFrame.turnPivot = [0.1]
  check(pivotFrame.invalidReason == "turnPivot", "a pivot needs x and z")
  pivotFrame.turnPivot = [0.1, .nan]
  check(pivotFrame.invalidReason == "turnPivot", "a non-finite pivot fails")
  var both = epochFrame; both.turnUnresolved = true
  check(both.invalidReason == "turnUnresolved", "never productYaw and turnUnresolved together")
  var noEpoch = frame; noEpoch.turnUnresolved = true
  check(noEpoch.invalidReason == "turnUnresolved", "turnUnresolved needs an epoch")
  var badShift = epochFrame; badShift.productShift = [0.1]
  check(badShift.invalidReason == "productShift", "a shift needs x and z")
  badShift.productShift = [0.1, .infinity]
  check(badShift.invalidReason == "productShift", "a non-finite shift fails")
  // A still shot under "İkisi" before the vendor chose walking: a "walk" manifest drops its turn fields.
  var walkHeader = header
  walkHeader.captureMode = "walk"
  guard let walkManifest = productCaptureManifest(walkHeader, frames: [epochFrame.json]), let walkFrame = (walkManifest["frames"] as? [[String: Any]])?.first else {
    fatalError("FAIL: walk manifest")
  }
  check(walkManifest["captureMode"] as? String == "walk" && walkFrame["productYaw"] == nil && walkFrame["turnEpoch"] == nil && walkFrame["productShift"] == nil,
        "walk: no turn fields \(walkFrame.keys.sorted())")
  let walkUnresolved = (productCaptureManifest(walkHeader, frames: [unresolvedFrame.json, epochFrame.json.merging(["index": 1]) { $1 }])?["frames"] as? [[String: Any]]) ?? []
  check(walkUnresolved.count == 2 && walkUnresolved.allSatisfy { $0["turnUnresolved"] == nil && $0["turnPivot"] == nil && $0["turnEpoch"] == nil },
        "walk: no turnUnresolved, no turnPivot")
  var bothHeader = header
  bothHeader.captureMode = "both"
  let bothFrame = (productCaptureManifest(bothHeader, frames: [unresolvedFrame.json])?["frames"] as? [[String: Any]])?.first
  check(bothFrame?["turnUnresolved"] as? Bool == true && bothFrame?["turnPivot"] as? [Double] == [0.42, -1.3] && bothFrame?["turnEpoch"] as? Int == 2,
        "both: the unresolved frame keeps its fields")
  var turnHeader = header
  turnHeader.captureMode = "turn"
  let turnFrame = (productCaptureManifest(turnHeader, frames: [epochFrame.json])?["frames"] as? [[String: Any]])?.first
  check(turnFrame?["productYaw"] as? Double == 0.61 && turnFrame?["turnEpoch"] as? Int == 2, "turn: the fields stay")
  turnHeader.captureMode = "spin"
  check(productCaptureManifest(turnHeader, frames: [json]) == nil, "an unknown mode is no manifest")
  // The draft keeps the choice and the frames' epochs (a walk draft too: the resume knows the old epoch); a resume restores
  // it, and starts past the highest epoch stored.
  guard let walkDraft = productCaptureDraft(walkHeader, frames: [epochFrame.json], segments: 1),
    let walkData = try? JSONSerialization.data(withJSONObject: walkDraft),
    let walkReread = (try? JSONSerialization.jsonObject(with: walkData)) as? [String: Any], let walkResumed = productCaptureResume(walkReread) else {
    fatalError("FAIL: walk draft")
  }
  check(walkDraft["captureMode"] as? String == "walk" && walkResumed.header.captureMode == "walk", "the draft keeps the choice")
  check(walkResumed.frames.first?["turnEpoch"] as? Int == 2, "the draft keeps the epoch")
  check(productCaptureNextTurnEpoch(walkResumed.frames) == 3 && productCaptureNextTurnEpoch([]) == 0
    && productCaptureNextTurnEpoch([json, ["turnEpoch": 0], ["turnEpoch": 4]]) == 5, "a resume starts a new epoch")
  check(productCaptureNextTurnEpoch([["productYaw": 0.3]]) == 1, "an older draft's turned frame is epoch 0")
  // Round 2 (finding 6): the host's epochs. Every tracked still is stamped (also one the tracker cannot run on) and marks
  // the epoch used; walking stamps nothing; a restart moves on only past a used epoch; a resume or an append starts past
  // the draft's highest epoch.
  var epochs = ProductCaptureTurnEpochs()
  check(epochs.current == 0 && !epochs.used, "a new capture starts at epoch 0")
  epochs.restart()
  check(epochs.current == 0, "a restart before any still keeps the epoch")
  check(epochs.stamp(tracks: false) == nil && !epochs.used, "walking: no epoch, not used")
  epochs.restart()
  check(epochs.current == 0, "a walked still does not use the epoch")
  check(epochs.stamp(tracks: true) == 0 && epochs.stamp(tracks: true) == 0 && epochs.used, "two stills of one epoch (the first may be before the lock)")
  epochs.restart()
  check(epochs.current == 1 && !epochs.used, "a restart after a still: a new epoch")
  epochs.restart(); epochs.restart()
  check(epochs.current == 1, "restarts with no still in between: one epoch")
  check(epochs.stamp(tracks: true) == 1, "the next still is in the new epoch")
  check(ProductCaptureTurnEpochs(frames: walkResumed.frames).current == 3 && ProductCaptureTurnEpochs(frames: [unresolvedFrame.json]).current == 3,
        "a resume (or an append) starts past the draft's epochs, an unresolved frame counts")
  var noMode = walkReread; noMode.removeValue(forKey: "captureMode")
  check(productCaptureResume(noMode)?.header.captureMode == "both", "an older draft: both")
  var badMode = walkReread; badMode["captureMode"] = "spin"
  check(productCaptureResume(badMode) == nil, "an unknown mode is no draft")
}

// OC-12 S7b: the files the skeleton route takes, from a finished capture only.
do {
  for name in ["000.depth", "000.conf", "039.depth", "039.conf"] { check(isProductDepthUploadFile(name), "upload file \(name)") }
  for name in ["040.depth", "000.jpg", "000.mask", "a00.depth", "000.depth.bak", "00.depth", "../000.depth", "manifest.json", "world.map"] {
    check(!isProductDepthUploadFile(name), "not an upload file \(name)")
  }
  // The run's own TMPDIR (run-host-tests.sh is run with it inside the ignored ios/build-oc12): FileManager's
  // temporaryDirectory ignores TMPDIR on macOS and would write outside the checkout. Without TMPDIR the run FAILS (S7b
  // review: a skip printed OK and proved nothing); run-host-tests.sh always exports it.
  let tmp = ProcessInfo.processInfo.environment["TMPDIR"] ?? ""
  check(!tmp.isEmpty, "TMPDIR is required for the S7b store check (run it through run-host-tests.sh)")
  let root = URL(fileURLWithPath: tmp, isDirectory: true).appendingPathComponent("product-depth-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let store = ProductDepthCaptureStore(root: root)
  let owner = "vendor-user-1"
  let id = "0b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b"
  let folder = try store.create(owner, captureId: id)
  for name in ["000.jpg", "000.depth", "000.conf", "000.mask", "002.jpg", "002.depth", "draft.json", "world.map"] {
    try Data([1, 2, 3]).write(to: folder.appendingPathComponent(name))
  }
  // S7b review: a depth file that is a symbolic link to a file outside the capture is never listed, nor one inside
  // a subfolder, nor a name with a trailing newline.
  let outside = root.appendingPathComponent("outside.depth")
  try Data([9]).write(to: outside)
  try FileManager.default.createSymbolicLink(at: folder.appendingPathComponent("001.depth"), withDestinationURL: outside)
  try FileManager.default.createDirectory(at: folder.appendingPathComponent("003.depth"), withIntermediateDirectories: false)
  check(!isProductDepthUploadFile("000.depth\n"), "a trailing newline is not a file name")
  do { _ = try store.listFiles(owner, captureId: id); check(false, "listed while the host writes") }
  catch { check((error as? ProductDepthStoreError) == .busy, "busy while active: \(error)") }
  // Owner follow-up (2026-11-28): only the manifest's frames are listed (here three: 000-002); wave 1 Code Review (M2): only
  // the files they name (the symbolic link 001.depth is named and still never listed; 003.depth is named by no frame).
  try ProductDepthCaptureStore.writeManifest(in: folder, ["schemaVersion": 2, "frames": [
    ["depth": ["file": "000.depth"], "confidence": ["file": "000.conf"]], ["depth": ["file": "001.depth"]], ["depth": ["file": "002.depth"]],
  ]])
  store.release(folder, discard: false)
  let files = try store.listFiles(owner, captureId: id)
  check(files.map { $0["name"]! } == ["000.conf", "000.depth", "002.depth"], "listed \(files)")
  check(files.allSatisfy { $0["uri"]!.hasPrefix("file://") && $0["uri"]!.hasSuffix($0["name"]!) }, "file URIs \(files)")
  // A draft (no manifest yet) is not listed.
  let draftId = "1b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b"
  let draftFolder = try store.create(owner, captureId: draftId)
  try Data([1]).write(to: draftFolder.appendingPathComponent("000.depth"))
  store.release(draftFolder, discard: false)
  do { _ = try store.listFiles(owner, captureId: draftId); check(false, "a draft was listed") }
  catch { check((error as? ProductDepthStoreError) == .notFound, "draft: \(error)") }
  do { _ = try store.listFiles(owner, captureId: "../\(id)"); check(false, "a path was accepted") }
  catch { check((error as? ProductDepthStoreError) == .invalidArgument, "bad id: \(error)") }
  do { _ = try store.listFiles("other-owner", captureId: id); check(false, "another owner's capture was listed") }
  catch { check((error as? ProductDepthStoreError) == .notFound, "other owner: \(error)") }
} catch {
  check(false, "store test threw \(error)")
}

// OC-12 S7 (the one request): one more still appended to a FINISHED capture keeps every earlier frame, file and order.
do {
  let tmp = ProcessInfo.processInfo.environment["TMPDIR"] ?? ""
  check(!tmp.isEmpty, "TMPDIR is required for the append check (run it through run-host-tests.sh)")
  let root = URL(fileURLWithPath: tmp, isDirectory: true).appendingPathComponent("product-append-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let store = ProductDepthCaptureStore(root: root)
  let owner = "vendor-user-1", id = "2b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b"
  let options: [String: Any] = ["templateId": "box_cabinet", "againstWall": false, "bottomVisible": false, "declared": NSNull(), "materialHints": [String: String](), "declaredUnseen": [String]()]
  guard let header = ProductCaptureHeader.fromOptions(options, captureId: id, createdAt: Date(timeIntervalSince1970: 0), deviceModel: "iPhone15,3") else { fatalError("FAIL: append header") }
  let pose: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  func record(_ index: Int, _ segment: Int, _ target: String) -> [String: Any] {
    ProductCaptureFrameRecord(index: index, segment: segment, role: "view", target: target, part: nil, imageWidth: 8, imageHeight: 6, highResolution: true,
      depth: ProductCaptureDepthRecord(width: 2, height: 2, intrinsics: [1, 1, 1, 1], transform: pose, timestamp: Double(index), hasConfidence: false),
      maskWidth: nil, maskHeight: nil, intrinsics: [1, 1, 1, 1], transform: pose, light: nil, exposure: nil, sharpness: 1, timestamp: Double(index), auto: true).json
  }
  // The first session: two frames, finished (manifest written, the world map kept, the draft removed).
  let folder = try store.create(owner, captureId: id)
  try ProductDepthCaptureStore.writeFrame(in: folder, index: 0, jpeg: Data([1]), depth: [1, 1, 1, 1], confidence: nil, mask: nil)
  try ProductDepthCaptureStore.writeFrame(in: folder, index: 1, jpeg: Data([2]), depth: [2, 2, 2, 2], confidence: nil, mask: nil)
  try ProductDepthCaptureStore.writeWorldMap(in: folder, Data([7, 7]))
  guard let first = productCaptureManifest(header, frames: [record(0, 0, "front"), record(1, 0, "side")]) else { fatalError("FAIL: append manifest") }
  try ProductDepthCaptureStore.writeManifest(in: folder, first)
  ProductDepthCaptureStore.removeDraft(in: folder)
  store.release(folder, discard: false)
  check(ProductDepthCaptureStore.readWorldMap(in: folder) == Data([7, 7]), "the world map is kept at the finish")
  let before = try ["000.jpg", "000.depth", "001.jpg", "001.depth", "manifest.json"].map { try Data(contentsOf: folder.appendingPathComponent($0)) }
  // A finished capture does not reopen without prepareAppend.
  do { _ = try store.reopen(owner, captureId: id); check(false, "a finished capture reopened") }
  catch { check((error as? ProductDepthStoreError) == .notFound, "reopen of a finished capture: \(error)") }
  let draft = try store.prepareAppend(owner, captureId: id)
  check(draft["status"] as? String == "draft" && draft["append"] as? Bool == true && draft["segments"] as? Int == 1, "append draft \(draft["segments"] ?? "nil")")
  check((draft["frames"] as? [[String: Any]])?.map { $0["index"] as? Int } == [0, 1], "the draft keeps the frames in order")
  let after = try ["000.jpg", "000.depth", "001.jpg", "001.depth", "manifest.json"].map { try Data(contentsOf: folder.appendingPathComponent($0)) }
  check(before == after, "preparing an append changes no earlier file")
  check(try store.list(owner).first?["status"] as? String == "finished", "still listed as finished while the append is prepared")
  // The second session (what the host does on resume): reopen, one more still, the manifest rewritten with all frames.
  let reopened = try store.reopen(owner, captureId: id)
  guard let resumed = productCaptureResume(reopened.draft) else { fatalError("FAIL: append resume") }
  check(resumed.frames.count == 2 && resumed.segments == 1, "resumed with 2 frames in session 1")
  do { _ = try store.prepareAppend(owner, captureId: id); check(false, "prepared while a host writes") }
  catch { check((error as? ProductDepthStoreError) == .busy, "busy while active: \(error)") }
  try ProductDepthCaptureStore.writeFrame(in: reopened.folder, index: 2, jpeg: Data([3]), depth: [3, 3, 3, 3], confidence: nil, mask: nil)
  guard let second = productCaptureManifest(header, frames: resumed.frames + [record(2, resumed.segments, "manual")]) else { fatalError("FAIL: second manifest") }
  try ProductDepthCaptureStore.writeManifest(in: reopened.folder, second)
  ProductDepthCaptureStore.removeDraft(in: reopened.folder)
  store.release(reopened.folder, discard: false)
  guard let text = try? store.readManifest(owner, captureId: id), let reread = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any],
    let frames = reread["frames"] as? [[String: Any]] else { fatalError("FAIL: reread") }
  check(frames.map { $0["index"] as? Int } == [0, 1, 2] && frames.map { $0["segment"] as? Int } == [0, 0, 1], "3 frames in order, the new one in session 1")
  check(try ["000.jpg", "000.depth", "001.jpg", "001.depth"].map { try Data(contentsOf: folder.appendingPathComponent($0)) } == Array(before.prefix(4)), "earlier files untouched")
  check(try store.listFiles(owner, captureId: id).map { $0["name"]! } == ["000.depth", "001.depth", "002.depth"], "the new depth is listed")
  // No world map (a capture finished before this change): no append.
  let old = "3b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b"
  let oldFolder = try store.create(owner, captureId: old)
  try ProductDepthCaptureStore.writeManifest(in: oldFolder, first.merging(["captureId": old]) { $1 })
  store.release(oldFolder, discard: false)
  do { _ = try store.prepareAppend(owner, captureId: old); check(false, "appended without a world map") }
  catch { check((error as? ProductDepthStoreError) == .notFound, "no world map: \(error)") }
} catch {
  check(false, "append test threw \(error)")
}

// OC-12 §22.3 (W1.1, device test 4): a capture finished in one go writes the world map fetched at the finish (no map is
// seeded beforehand), so its one request can append a still; the append draft (`box: null`) of a rich manifest (a confirmed
// box, the typed and confirmed size, "turn" stills) resumes, stays an append draft when paused, and the map never leaves
// the phone and goes with the capture.
do {
  let tmp = ProcessInfo.processInfo.environment["TMPDIR"] ?? ""
  check(!tmp.isEmpty, "TMPDIR is required for the W1.1 check (run it through run-host-tests.sh)")
  let root = URL(fileURLWithPath: tmp, isDirectory: true).appendingPathComponent("product-w11-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let store = ProductDepthCaptureStore(root: root)
  let owner = "vendor-user-1", id = "4b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b", bare = "5b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b"
  let options: [String: Any] = ["templateId": "four_leg_chair", "againstWall": false, "bottomVisible": false,
                                "declared": ["width": 0.45, "depth": 0.5, "height": 0.9], "materialHints": ["seat": "deri"],
                                "declaredUnseen": ["bottom"], "templateConfirmed": true, "sizeConfirmed": true, "captureMode": "turn"]
  guard var header = ProductCaptureHeader.fromOptions(options, captureId: id, createdAt: Date(timeIntervalSince1970: 0), deviceModel: "iPhone15,3")
  else { fatalError("FAIL: W1.1 header") }
  header.box = ProductCaptureBox(centre: [0.1, 0.45, -1.2], size: ProductCaptureSize(width: 0.45, depth: 0.5, height: 0.9), yaw: 0.3, floorY: 0)
  header.boxSource = "confirmed"
  let pose: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  func turned(_ index: Int, _ yaw: Double?) -> [String: Any] {
    var record = ProductCaptureFrameRecord(index: index, segment: 0, role: "view", target: index == 0 ? "front" : "manual", part: nil, imageWidth: 8,
      imageHeight: 6, highResolution: true,
      depth: ProductCaptureDepthRecord(width: 2, height: 2, intrinsics: [1, 1, 1, 1], transform: pose, timestamp: Double(index), hasConfidence: false),
      maskWidth: nil, maskHeight: nil, intrinsics: [1, 1, 1, 1], transform: pose, light: nil, exposure: nil, sharpness: 1, timestamp: Double(index), auto: true)
    record.turnEpoch = 0
    if let yaw { record.productYaw = yaw; record.productShift = [0, 0] } else { record.turnUnresolved = true }
    check(record.isValid, "W1.1 frame \(index) valid: \(record.invalidReason ?? "")")
    return record.json
  }
  let frames = [turned(0, 0), turned(1, 1.57), turned(2, nil)]
  guard let manifest = productCaptureManifest(header, frames: frames) else { fatalError("FAIL: W1.1 manifest") }
  check((manifest["box"] as? [String: Any])?["source"] as? String == "confirmed", "the manifest's box is the confirmed one")
  // The finish, as `settle()` does it: the map fetched at the finish, then the manifest; nothing seeded the map before.
  let folder = try store.create(owner, captureId: id)
  for i in 0..<3 { try ProductDepthCaptureStore.writeFrame(in: folder, index: i, jpeg: Data([UInt8(i)]), depth: [1, 1, 1, 1], confidence: nil, mask: nil) }
  guard let draftNow = productCaptureDraft(header, frames: frames, segments: 1) else { fatalError("FAIL: W1.1 draft") }
  try ProductDepthCaptureStore.writeDraft(in: folder, draftNow)
  check(ProductDepthCaptureStore.readWorldMap(in: folder) == nil, "no map before the finish")
  try ProductDepthCaptureStore.writeFinished(in: folder, manifest: manifest, worldMap: Data([5, 4, 3]))
  store.release(folder, discard: false)
  check(ProductDepthCaptureStore.readWorldMap(in: folder) == Data([5, 4, 3]), "the finish wrote the fetched map")
  check(!ProductDepthCaptureStore.hasDraft(in: folder), "the finish removed the draft")
  // The append (the one request) then works, and its draft (`box: null`) resumes with everything the manifest held.
  let draft = try store.prepareAppend(owner, captureId: id)
  check(draft["box"] is NSNull && draft["append"] as? Bool == true, "append draft: no box, append")
  let reopened = try store.reopen(owner, captureId: id)
  guard let resumed = productCaptureResume(reopened.draft) else { fatalError("FAIL: the append draft does not resume") }
  check(resumed.header.append && resumed.header.sizeConfirmed && resumed.header.templateConfirmed && resumed.header.captureMode == "turn"
        && resumed.header.declared == ProductCaptureSize(width: 0.45, depth: 0.5, height: 0.9) && resumed.header.box == nil
        && resumed.header.materialHints == ["seat": "deri"] && resumed.frames.count == 3 && resumed.segments == 1, "append resume \(resumed.header)")
  check(resumed.frames[1]["productYaw"] as? Double == 1.57 && resumed.frames[2]["turnUnresolved"] as? Bool == true, "turn fields kept")
  // The append session pauses after a still: its rewritten draft is still an append draft, so it reopens (the manifest exists).
  guard let paused = productCaptureDraft(resumed.header, frames: resumed.frames + [turned(3, 0.4)], segments: resumed.segments + 1)
  else { fatalError("FAIL: paused append draft") }
  check(paused["append"] as? Bool == true, "a paused append session's draft keeps append")
  try ProductDepthCaptureStore.writeDraft(in: reopened.folder, paused)
  store.release(reopened.folder, discard: false)
  let again = try store.reopen(owner, captureId: id)
  check(productCaptureResume(again.draft)?.frames.count == 4, "the paused append reopens with its new still")
  store.release(again.folder, discard: false)
  // A plain draft (no append) never carries the key.
  var plain = resumed.header; plain.append = false
  check(productCaptureDraft(plain, frames: resumed.frames, segments: 1)?["append"] == nil, "a plain draft has no append key")
  // Privacy (CLO): the map never leaves the phone: never in the skeleton route's files.
  let names = try store.listFiles(owner, captureId: id).map { $0["name"]! }
  check(!names.contains("world.map") && names == ["000.depth", "001.depth", "002.depth"], "listed \(names)")
  // Without a map at the finish the capture still finishes; it only cannot append (NOT_FOUND).
  let bareFolder = try store.create(owner, captureId: bare)
  try ProductDepthCaptureStore.writeFrame(in: bareFolder, index: 0, jpeg: Data([1]), depth: [1, 1, 1, 1], confidence: nil, mask: nil)
  try ProductDepthCaptureStore.writeFinished(in: bareFolder, manifest: manifest.merging(["captureId": bare]) { $1 }, worldMap: nil)
  store.release(bareFolder, discard: false)
  check(try store.list(owner).contains { $0["captureId"] as? String == bare && $0["status"] as? String == "finished" }, "finished without a map")
  do { _ = try store.prepareAppend(owner, captureId: bare); check(false, "appended without a map") }
  catch { check((error as? ProductDepthStoreError)?.code == "NOT_FOUND", "no map: NOT_FOUND \(error)") }
  // BUSY while a host writes (the code JS shows).
  let busy = try store.reopen(owner, captureId: id)
  do { _ = try store.prepareAppend(owner, captureId: id); check(false, "appended while a host writes") }
  catch { check((error as? ProductDepthStoreError)?.code == "BUSY", "busy: \(error)") }
  store.release(busy.folder, discard: false)
  // The diagnostics line of each outcome: `{event: "append", ok, code?}`.
  let at = Date(timeIntervalSince1970: 1_795_000_000)
  let okLine = productDiagnosticsLine(event: "append", fields: productDepthAppendFields(code: nil), at: at) ?? ""
  let refused = productDiagnosticsLine(event: "append", fields: productDepthAppendFields(code: "NOT_FOUND"), at: at) ?? ""
  check(okLine == "{\"event\":\"append\",\"ok\":true,\"t\":\"2026-11-18T11:06:40.000Z\"}", "ok line \(okLine)")
  check(refused == "{\"code\":\"NOT_FOUND\",\"event\":\"append\",\"ok\":false,\"t\":\"2026-11-18T11:06:40.000Z\"}", "refused line \(refused)")
  // §22.3 (W1.1 follow-up): "Vazgeç" in an append session (what the host's release does for an append header) drops
  // only the session's new stills and its draft; the manifest, the earlier stills and world.map stay as they were.
  let keptNames = ["000.jpg", "000.depth", "001.jpg", "001.depth", "002.jpg", "002.depth", "manifest.json", "world.map"]
  let keptBefore = try keptNames.map { try Data(contentsOf: folder.appendingPathComponent($0)) }
  _ = try store.prepareAppend(owner, captureId: id)
  let session = try store.reopen(owner, captureId: id)
  check(productCaptureResume(session.draft)?.header.append == true, "an append session")
  try ProductDepthCaptureStore.writeFrame(in: session.folder, index: 3, jpeg: Data([9]), depth: [9, 9, 9, 9], confidence: [2, 2, 2, 2], mask: [255])
  try ProductDepthCaptureStore.writeFrame(in: session.folder, index: 4, jpeg: Data([8]), depth: nil, confidence: nil, mask: nil)
  _ = try ProductDepthCaptureStore.writeAiImage(in: session.folder, index: 4, Data([1]))
  try ProductDepthCaptureStore.writeDraft(in: session.folder, paused)
  ProductDepthCaptureStore.discardAppend(in: session.folder)
  store.release(session.folder, discard: false)
  let left = try FileManager.default.contentsOfDirectory(atPath: folder.path).sorted()
  check(left == keptNames.sorted(), "only the finished capture is left \(left)")
  check(try keptNames.map { try Data(contentsOf: folder.appendingPathComponent($0)) } == keptBefore, "the finished capture's files are unchanged")
  check(try store.list(owner).contains { $0["captureId"] as? String == id && $0["status"] as? String == "finished" && $0["frameCount"] as? Int == 3 },
        "still listed as finished with its 3 stills")
  check((try? store.prepareAppend(owner, captureId: id)) != nil, "and it can be appended to again")
  ProductDepthCaptureStore.removeDraft(in: folder)
  // An unreadable manifest: no still is removed (only the draft).
  let odd = root.appendingPathComponent("odd", isDirectory: true)
  try FileManager.default.createDirectory(at: odd, withIntermediateDirectories: true)
  try Data("{".utf8).write(to: odd.appendingPathComponent("manifest.json"))
  try Data([1]).write(to: odd.appendingPathComponent("005.jpg"))
  try Data([1]).write(to: odd.appendingPathComponent("draft.json"))
  ProductDepthCaptureStore.discardAppend(in: odd)
  check(FileManager.default.fileExists(atPath: odd.appendingPathComponent("005.jpg").path) && !ProductDepthCaptureStore.hasDraft(in: odd),
        "an unreadable manifest keeps every still")
  try FileManager.default.removeItem(at: odd)
  // The map goes with the capture's delete...
  try store.delete(owner, captureId: id)
  check(!FileManager.default.fileExists(atPath: folder.appendingPathComponent("world.map").path) && !FileManager.default.fileExists(atPath: folder.path),
        "delete removes the map with the capture")
  // ...and with the 14-day prune (a finished capture with a map, 15 days on).
  let pruned = "6b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b"
  let prunedFolder = try store.create(owner, captureId: pruned)
  try ProductDepthCaptureStore.writeFinished(in: prunedFolder, manifest: manifest.merging(["captureId": pruned]) { $1 }, worldMap: Data([1]))
  store.release(prunedFolder, discard: false)
  store.prune(now: Date())
  check(FileManager.default.fileExists(atPath: prunedFolder.appendingPathComponent("world.map").path), "kept within 14 days")
  store.prune(now: Date().addingTimeInterval(15 * 24 * 60 * 60))
  check(!FileManager.default.fileExists(atPath: prunedFolder.appendingPathComponent("world.map").path)
        && !FileManager.default.fileExists(atPath: prunedFolder.path), "the prune removes the map with the capture")
} catch {
  check(false, "W1.1 test threw \(error)")
}

// MARK: - §19 the diagnostics lines (only whitelisted keys and closed values)

do {
  let at = Date(timeIntervalSince1970: 1_795_000_000)
  let parse = { (line: String?) -> [String: Any] in
    guard let line, let object = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] else { return [:] }
    return object
  }
  let allowed = Set(ProductDiagnosticsVocabulary.schema.keys).union(["event", "t"])
  let line = productDiagnosticsLine(event: "box", fields: [
    "boxWidth": 0.81234567, "disagrees": true, "tracking": "normal", "step": "closeup_detail:seat", "code": "STILL_INVALID", "check": "exposure",
    // Not whitelisted: dropped.
    "ownerKey": "vendor-user-1", "userId": "u1", "hint": "siyah deri", "image": [1, 2, 3], "depthMap": [0.5, 0.6],
    // Whitelisted keys with free text or the wrong kind: dropped.
    "prompt": "siyah deri", "shutter": "anything", "trackingReason": "because", "seedSet": 1, "frameCount": true, "label": Double.nan,
    "target": "front; rm", "role": "VIEW",
  ], at: at)
  let object = parse(line)
  check(line != nil && Set(object.keys).isSubset(of: allowed), "only whitelisted keys \(object.keys)")
  check(object["event"] as? String == "box" && object["t"] as? String == "2026-11-18T11:06:40.000Z", "event and time \(object)")
  check(object["boxWidth"] as? Double == 0.8123 && object["disagrees"] as? Bool == true && object["tracking"] as? String == "normal"
    && object["step"] as? String == "closeup_detail:seat" && object["code"] as? String == "STILL_INVALID" && object["check"] as? String == "exposure",
        "kept values \(object)")
  for dropped in ["ownerKey", "userId", "hint", "image", "depthMap", "prompt", "shutter", "trackingReason", "seedSet", "frameCount", "label", "target", "role"] {
    check(object[dropped] == nil, "\(dropped) dropped")
  }
  check(!(line ?? "").contains("siyah") && !(line ?? "").contains("vendor-user"), "no free text, no owner")
  check(productDiagnosticsLine(event: "selfie", fields: [:], at: at) == nil, "unknown event")
  check(parse(productDiagnosticsLine(event: "prompt", fields: ["step": "closeup_detail:oak_veneer"], at: at))["step"] == nil, "an unknown part is dropped")
  check(productDiagnosticsLine(event: "end", fields: ["event": "start", "t": "x"], at: at).map(parse)?["event"] as? String == "end", "event not overridden")

  // JS's lines are refused whole on any key or value outside its whitelist, over the field count or the size cap.
  let js = parse(productDiagnosticsJSLine(["event": "prompt", "prompt": "size_check", "shutter": "ready", "step": "front"], at: at))
  check(js["by"] as? String == "js" && js["prompt"] as? String == "size_check" && Set(js.keys) == ["event", "t", "by", "prompt", "shutter", "step"], "js line \(js)")
  check(productDiagnosticsJSLine(["event": "stillFailed", "code": "STILL_WRITE_FAILED", "step": "side"], at: at) != nil, "js still failed")
  for refused: [String: Any] in [
    ["event": "prompt", "prompt": "hold", "line": "Önden: kıpırdama"], ["event": "prompt", "prompt": "Önden (siyah deri)"],
    ["event": "box", "boxWidth": 1], ["prompt": "hold"], ["event": "prompt", "ownerKey": "u"], ["event": "prompt", "code": "lower case"],
    ["event": "prompt", "prompt": "hold", "shutter": "ready", "step": "front", "code": "A", "by": "native"],
  ] {
    check(productDiagnosticsJSLine(refused, at: at) == nil, "refused \(refused)")
  }

  // The day files and the 7-day prune.
  let now = Date(timeIntervalSince1970: 1_795_000_000)  // 2026-11-18 UTC
  check(productDiagnosticsFileName(now) == "2026-11-18.jsonl", "file name \(productDiagnosticsFileName(now))")
  check(!productDiagnosticsExpired("2026-11-12.jsonl", now: now) && productDiagnosticsExpired("2026-11-11.jsonl", now: now), "7 days kept")
  check(!productDiagnosticsExpired("notes.txt", now: now) && !productDiagnosticsExpired("2026-11-01.jsonl.bak", now: now), "other names left")

  let tmp = ProcessInfo.processInfo.environment["TMPDIR"] ?? ""
  check(!tmp.isEmpty, "run with TMPDIR (inside the ignored ios/build-oc12)")
  let folder = URL(fileURLWithPath: tmp).appendingPathComponent("diagnostics-\(UUID().uuidString)", isDirectory: true)
  try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  let diagnostics = ProductDepthDiagnostics(folder: folder)
  diagnostics.append("start", ["resumed": false, "frameCount": 0], now: now)
  diagnostics.append("end", ["endKind": "paused", "ownerKey": "x"], now: now)
  check(diagnostics.appendJS(["event": "prompt", "prompt": "hold", "shutter": "holding"], now: now), "js appended")
  check(!diagnostics.appendJS(["event": "prompt", "hint": "oak"], now: now), "js refused")
  try? Data("old\n".utf8).write(to: folder.appendingPathComponent("2026-11-01.jsonl"))
  diagnostics.flush()
  let text = (try? String(contentsOf: folder.appendingPathComponent("2026-11-18.jsonl"), encoding: .utf8)) ?? ""
  let lines = text.split(separator: "\n").map { parse(String($0)) }
  check(lines.count == 3 && lines.map { $0["event"] as? String } == ["start", "end", "prompt"] && lines[1]["ownerKey"] == nil, "file lines \(text)")
  diagnostics.prune(now: now)
  check(!FileManager.default.fileExists(atPath: folder.appendingPathComponent("2026-11-01.jsonl").path)
    && FileManager.default.fileExists(atPath: folder.appendingPathComponent("2026-11-18.jsonl").path), "pruned the old day only")
  try? FileManager.default.removeItem(at: folder)
}

// MARK: - §19 the bottom buttons (two rows, one line each)

do {
  let tr = ["notShot": "Çekilmedi", "pause": "Ara ver", "cancel": "Vazgeç", "shutter": "Deklanşör", "finish": "Bitir"]
  let en = ["notShot": "Not shot", "pause": "Pause", "cancel": "Cancel", "shutter": "Shutter", "finish": "Finish"]
  for labels in [tr, en] {
    check(labels.values.allSatisfy { $0.count <= ProductCaptureControlLimits.maxLabelLength }, "labels at most 10 characters")
    // The narrowest phone (320 pt) at the largest accessibility size (AX5 body, 53 pt) and at the default size.
    for (width, preferred) in [(320.0, 53.0), (320.0, 17.0), (393.0, 53.0), (440.0, 17.0)] {
      let layout = productCaptureButtonLayout(width: width, preferredFontSize: preferred, labels: labels)
      check(layout.rows.map { $0.map(\.key) } == [["notShot", "pause", "cancel"], ["shutter", "finish"]], "rows")
      check(near(layout.rows[1][0].width, 2 * layout.rows[1][1].width), "the shutter is twice Bitir")
      check(near(layout.rows[0].map(\.width).reduce(0, +) + 2 * ProductCaptureControlLimits.spacing, width - 2 * ProductCaptureControlLimits.sideMargin),
            "the top row fills the width")
      check(layout.fontSize <= preferred && layout.fontSize >= ProductCaptureControlLimits.minFontSize, "size \(layout.fontSize)")
      for slot in layout.rows.joined() {
        check(productCaptureButtonFits(labels[slot.key]!, slot: slot, fontSize: layout.fontSize), "\(labels[slot.key]!) fits at \(width) pt, \(preferred) pt")
      }
    }
    // The default size stays 17 pt even at 320 pt: no label needs to shrink there.
    check(productCaptureButtonLayout(width: 320, preferredFontSize: 17, labels: labels).fontSize == 17, "17 pt kept at 320 pt")
  }
  // A 10-character label still keeps 17 pt at 320 pt; a longer one makes the titles smaller.
  let ten = tr.merging(["notShot": "Çekilmedii"]) { $1 }
  check(productCaptureButtonLayout(width: 320, preferredFontSize: 17, labels: ten).fontSize == 17, "10 characters keep 17 pt")
  check(productCaptureButtonLayout(width: 320, preferredFontSize: 17, labels: tr.merging(["notShot": "Çekilmedi diye"]) { $1 }).fontSize < 17,
        "14 characters shrink")
}

// MARK: - OC-12 §22.3 (W1.6) the width from the widest band

do {
  // Device test 4: a dining chair whose dense, narrow backrest (33-38 cm, most of the points) trimmed the pooled 2nd-98th
  // percentile width to 38.8 cm under its 45 cm seat front edge. Product frame (x right, z front, y up above the floor):
  // the backrest's front face at z = -0.20 from 0.50 to 0.90 m, 0.38 m wide at the bottom to 0.33 m at the top (5 mm grid);
  // the seat's front edge, 0.45 m wide at z = +0.225, 0.38-0.44 m (wave 1 Code Review: it spans two bands, 0.35-0.40 and
  // 0.40-0.45, as the band-pair rule needs; 5 mm rows below 0.40, 1 cm above, 5 mm points along x), with its two side
  // edges at 0.3875 and 0.425 (one row in each band; 2 cm steps, where it was one row at 1 cm, so the pooled width stays
  // the backrest's); four thin legs (2 cm) at the seat's corners, one point every 5 cm (never a band of their own).
  let yaw = 25 * Double.pi / 180, centre = SIMD2(0.4, -1.3), floorY = -0.9
  var local: [SIMD3<Double>] = []
  var y = 0.50
  while y <= 0.90 + 1e-9 {
    let half = (0.38 - (y - 0.50) / 0.40 * 0.05) / 2
    var x = -half
    while x <= half + 1e-9 { local.append(SIMD3(x, y, -0.20)); x += 0.005 }
    y += 0.005
  }
  for row in [0.3825, 0.3875, 0.3925, 0.3975, 0.415, 0.425, 0.435] {
    var x = -0.225
    while x <= 0.225 + 1e-9 { local.append(SIMD3(x, row, 0.225)); x += 0.005 }
  }
  var z = -0.225
  while z <= 0.225 + 1e-9 {
    for edge in [0.3875, 0.425] { local.append(SIMD3(-0.225, edge, z)); local.append(SIMD3(0.225, edge, z)) }
    z += 0.02
  }
  for (lx, lz) in [(-0.215, -0.215), (0.215, -0.215), (-0.215, 0.215), (0.215, 0.215)] {
    var ly = 0.02
    while ly <= 0.40 + 1e-9 { local.append(SIMD3(lx, ly, lz)); ly += 0.05 }
  }
  let world = local.map { p -> SIMD3<Double> in
    let flat = SIMD2(p.x * cos(yaw) + p.z * sin(yaw), -p.x * sin(yaw) + p.z * cos(yaw)) + centre
    return SIMD3(flat.x, floorY + p.y, flat.y)
  }
  // The fixture reproduces the bug: the pooled 2nd-98th percentile width (at the true turn) is the backrest's.
  let pooled = world.map { $0.x * cos(yaw) - $0.z * sin(yaw) }.sorted()
  let pooledWidth = productCapturePercentile(pooled, 0.98)! - productCapturePercentile(pooled, 0.02)!
  check(pooledWidth < 0.40, "the pooled width is the backrest's \(pooledWidth)")
  let viewer = SIMD3(centre.x + 2 * sin(yaw), floorY + 1.2, centre.y + 2 * cos(yaw))
  guard let measured = productCaptureMeasuredBox(points: world, floorY: floorY, viewer: viewer, previousYaw: nil) else { fatalError("FAIL: chair box") }
  let chair = measured.box
  print("W1.6 chair: \(world.count) points, pooled width \(pooledWidth), box \(chair.size), yaw \(chair.yaw * 180 / .pi)°, centre \(chair.centre), lines \(measured.lines)")
  check(near(chair.size.width, 0.45, 0.01), "width from the seat edge band: \(chair.size.width)")
  check(near(productCaptureWrap(chair.yaw - yaw), 0, 1.5 * .pi / 180), "yaw \(chair.yaw * 180 / .pi)")
  check(near(chair.size.height, 0.9, 0.02), "height \(chair.size.height)")
  // The centre along the width is the band's middle (the product's centre line).
  let off = productCaptureLocal(SIMD3(chair.centre[0], 0, chair.centre[2]) - SIMD3(centre.x, 0, centre.y), yaw: chair.yaw)
  check(abs(off.x) < 0.005, "the centre across is the band's middle \(off)")
  // The width line stands at the seat edge's band pair's lower band (wave 1 Code Review: 0.35-0.40 m, its middle 0.375).
  check(near(measured.lines.width, floorY + 0.375, 1e-9), "width line at its band \(measured.lines.width)")
  guard let frame = productCaptureMeasureFrame(chair, lines: measured.lines) else { fatalError("FAIL: chair frame") }
  check(near(frame.line(.width, lengths: chair.size).start.y, floorY + 0.375), "drawn at its band")
  // `productCaptureBox` is the same box (the live box and the lock take it).
  check(productCaptureBox(points: world, floorY: floorY, viewer: viewer, previousYaw: nil) == chair, "the box alone is the same")
  // Coordinator decision (W1.6 review): per axis the larger of the widest band and the pooled extent. Seen face-on only
  // (the seat edge's front face, no side edges), every band's depth is near 0; the depth stays the pooled one (the
  // backrest behind the seat's front, about 0.42 m), its line on the floor, and the width still comes from the band.
  let faceOnly = world.enumerated().filter { item in
    let p = local[item.offset]
    return !(abs(abs(p.x) - 0.225) < 1e-9 && (abs(p.y - 0.425) < 1e-9 || abs(p.y - 0.3875) < 1e-9) && abs(p.z - 0.225) > 1e-9)
  }.map { $0.element }
  let pooledDepths = faceOnly.map { $0.x * sin(yaw) + $0.z * cos(yaw) }.sorted()
  let pooledDepth = productCapturePercentile(pooledDepths, 0.98)! - productCapturePercentile(pooledDepths, 0.02)!
  guard let face = productCaptureMeasuredBox(points: faceOnly, floorY: floorY, viewer: viewer, previousYaw: nil) else { fatalError("FAIL: face-only box") }
  print("W1.6 face only: \(faceOnly.count) points, pooled depth \(pooledDepth), box \(face.box.size), lines \(face.lines)")
  check(near(face.box.size.depth, pooledDepth, 1e-9) && near(face.box.size.depth, 0.42, 0.01), "face-only depth is the pooled one: \(face.box.size.depth)")
  check(near(face.box.size.width, 0.44, 0.01), "face-only width from the band: \(face.box.size.width)")
  // (Wave 1 Code Review: the width line at the pair's lower band, 0.375, no longer 0.425.)
  check(near(face.lines.depth, floorY) && near(face.lines.width, floorY + 0.375, 1e-9), "the pooled depth's line on the floor \(face.lines)")
  // Never narrower than the pooled extents on either axis (the old box).
  for (name, points) in [("chair", world), ("face only", faceOnly)] {
    guard let b = productCaptureBox(points: points, floorY: floorY, viewer: viewer, previousYaw: nil) else { fatalError("FAIL: \(name)") }
    let us = points.filter { $0.y > floorY + 0.01 }.map { $0.x * cos(b.yaw) - $0.z * sin(b.yaw) }.sorted()
    let vs = points.filter { $0.y > floorY + 0.01 }.map { $0.x * sin(b.yaw) + $0.z * cos(b.yaw) }.sorted()
    check(b.size.width >= productCapturePercentile(us, 0.98)! - productCapturePercentile(us, 0.02)! - 1e-9
          && b.size.depth >= productCapturePercentile(vs, 0.98)! - productCapturePercentile(vs, 0.02)! - 1e-9, "\(name): never narrower than pooled \(b.size)")
  }
  // A band with too few points does not count: without the seat edge (only the legs below the backrest) the width is the
  // backrest's widest band pair. (Wave 1 Code Review: the tapered backrest's lowest pair is the narrower of its two bands,
  // 0.359 m, where the single lowest band gave 0.365; the lower bound goes from 0.36 to 0.35.)
  let backOnly = world.enumerated().filter { local[$0.offset].y >= 0.5 || abs(local[$0.offset].x) == 0.215 }.map { $0.element }
  guard let narrow = productCaptureBox(points: backOnly, floorY: floorY, viewer: viewer, previousYaw: nil) else { fatalError("FAIL: back box") }
  check(narrow.size.width < 0.39 && narrow.size.width > 0.35, "the legs make no band: \(narrow.size.width)")
  // A product lower than the first band (under 10 cm): the pooled extents stay.
  let low = boxPoints(centre: SIMD2(0, 0), size: ProductCaptureSize(width: 0.6, depth: 0.3, height: 0.08), yaw: 0, floorY: 0)
  guard let flat = productCaptureMeasuredBox(points: low, floorY: 0, viewer: SIMD3(0, 1, 2), previousYaw: nil) else { fatalError("FAIL: low box") }
  check(near(flat.box.size.width, 0.6, 0.02) && near(flat.box.size.depth, 0.3, 0.02) && flat.lines == ProductCaptureBandHeights(width: 0, depth: 0),
        "a low product: pooled, lines on the floor \(flat)")
}

// MARK: - OC-12 §22.3 (W1.7) the live turn log

do {
  func live(_ accepted: Bool, ambiguous: Bool = false) -> ProductCaptureTurnResult {
    ProductCaptureTurnResult(yaw: 0.5, shift: SIMD2(0.01234, -0.5), rms: 0.01, inlierShare: 0.91, iterations: 12, accepted: accepted,
                             outlineShare: 0.62, ambiguous: ambiguous)
  }
  var log = ProductCaptureTurnLiveLog()
  // Vision passes every 0.2 s: the first gets a line, then one a second; a change of accepted or ambiguous at once.
  let passes: [(Double, ProductCaptureTurnResult)] = [(10.0, live(false)), (10.2, live(false)), (10.4, live(false)), (10.6, live(true)),
                                                      (10.8, live(true)), (11.4, live(true)), (11.6, live(true)), (11.8, live(false, ambiguous: true)),
                                                      (12.0, live(false, ambiguous: true)), (12.8, live(false, ambiguous: true)), (13.0, live(false))]
  let taken = passes.map { log.take($0.1, at: $0.0) }
  check(taken == [true, false, false, true, false, false, true, true, false, true, true], "throttle \(taken)")
  // At most one a second when nothing changes.
  var steady = ProductCaptureTurnLiveLog()
  let lines = stride(from: 0.0, to: 10.0, by: 0.1).filter { steady.take(live(true), at: $0) }.count
  check(lines == 10, "one a second over 10 s: \(lines)")
  // Cleared with the turn: the next one is logged at once.
  steady.clear()
  check(steady.take(live(true), at: 9.95), "a line after the turn is cleared")
  // The line holds every field (`yaw` in degrees, the shift as "x,z").
  let line = productDiagnosticsLine(event: "turnLive", fields: productCaptureTurnLiveFields(live(true, ambiguous: false)),
                                    at: Date(timeIntervalSince1970: 1_795_000_000)) ?? ""
  guard let object = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] else { fatalError("FAIL: turnLive line \(line)") }
  check(Set(object.keys) == ["event", "t", "yaw", "accepted", "ambiguous", "inliers", "outline", "iterations", "shift"], "turnLive keys \(object.keys)")
  check(object["event"] as? String == "turnLive" && near(object["yaw"] as? Double ?? 0, 28.6479, 1e-4) && object["accepted"] as? Bool == true
        && object["ambiguous"] as? Bool == false && object["inliers"] as? Double == 0.91 && object["outline"] as? Double == 0.62
        && object["iterations"] as? Double == 12 && object["shift"] as? String == "0.0123,-0.5000", "turnLive line \(line)")
  // JS cannot write it.
  check(productDiagnosticsJSLine(["event": "turnLive", "accepted": true], at: Date()) == nil, "turnLive is native only")
}

// MARK: - OC-12 wave 1 Code Review (M7): a nil alignment for too few points

do {
  let accepted = ProductCaptureTurnResult(yaw: 0.5, shift: SIMD2(0, 0), rms: 0.01, inlierShare: 0.91, iterations: 12, accepted: true,
                                          outlineShare: 0.62, ambiguous: false)
  // Only a count under minPoints is "too few points" (the alignment's own nil rule).
  check(productCaptureTurnLiveTooFewPoints(0) && productCaptureTurnLiveTooFewPoints(ProductCaptureTurnLimits.minPoints - 1)
        && !productCaptureTurnLiveTooFewPoints(ProductCaptureTurnLimits.minPoints), "too few points below minPoints")
  check(productCaptureTurnAlign(reference: ProductCaptureTurnReference((0..<40).map { ProductCaptureFloorPoint(p: SIMD2(Double($0) * 0.03, 0), height: 0.5) }),
                                points: (0..<(ProductCaptureTurnLimits.minPoints - 1)).map { ProductCaptureFloorPoint(p: SIMD2(Double($0) * 0.03, 0), height: 0.5) },
                                centre: SIMD2(0, 0), previousYaw: 0) == nil, "the alignment is nil with minPoints - 1 points")
  // The same throttle: one a second while the points stay too few, at once on a change to or from it.
  var log = ProductCaptureTurnLiveLog()
  let passes: [(Double, ProductCaptureTurnResult?)] = [(10.0, nil), (10.2, nil), (10.8, nil), (11.0, nil), (11.2, accepted), (11.4, accepted),
                                                       (11.6, nil), (11.8, nil), (12.7, nil)]
  let taken = passes.map { pass in pass.1.map { log.take($0, at: pass.0) } ?? log.takePoints(at: pass.0) }
  check(taken == [true, false, false, true, true, false, true, false, true], "points throttle \(taken)")
  log.clear()
  check(log.takePoints(at: 12.75), "a points line after the turn is cleared")
  // The line: `reason: "points"` and the count, whitelisted; native only.
  let line = productDiagnosticsLine(event: "turnLive", fields: productCaptureTurnLivePointsFields(12), at: Date(timeIntervalSince1970: 1_795_000_000)) ?? ""
  guard let object = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] else { fatalError("FAIL: turnLive points line \(line)") }
  check(Set(object.keys) == ["event", "t", "reason", "turnPoints"] && object["event"] as? String == "turnLive"
        && object["reason"] as? String == "points" && object["turnPoints"] as? Double == 12, "turnLive points line \(line)")
  check(productDiagnosticsJSLine(["event": "turnLive", "reason": "points"], at: Date()) == nil, "the points line is native only")
}

// MARK: - OC-12 §20.1 the AR measure lines

do {
  let l = ProductCaptureMeasureLimits.self
  // The lines' frame: the footprint centre on the floor, width along +x, depth to the back (-z), height up. Without band
  // heights the width runs along the bottom front edge, the depth along the bottom left edge, the height up the
  // front-left corner.
  let box = ProductCaptureBox(centre: [1, 0.5, -2], size: ProductCaptureSize(width: 0.8, depth: 0.9, height: 1.0), yaw: 0, floorY: 0)
  guard let frame = productCaptureMeasureFrame(box) else { fatalError("FAIL: measure frame") }
  check(simd_length(frame.centre - SIMD3(1, 0, -2)) < 1e-9 && frame.widthY == 0 && frame.depthY == 0, "centre \(frame.centre)")
  check(simd_length(frame.width - SIMD3(1, 0, 0)) < 1e-9 && simd_length(frame.depth - SIMD3(0, 0, -1)) < 1e-9 && frame.height == SIMD3(0, 1, 0), "axes")
  let boxLengths = box.size
  check(simd_length(frame.line(.width, lengths: boxLengths).start - SIMD3(0.6, 0, -1.55)) < 1e-9
        && simd_length(frame.end(.width, lengths: boxLengths) - SIMD3(1.4, 0, -1.55)) < 1e-9, "width on the bottom front edge")
  check(simd_length(frame.line(.depth, lengths: boxLengths).start - SIMD3(0.6, 0, -1.55)) < 1e-9
        && simd_length(frame.end(.depth, lengths: boxLengths) - SIMD3(0.6, 0, -2.45)) < 1e-9, "depth on the bottom left edge")
  check(simd_length(frame.line(.height, lengths: boxLengths).start - SIMD3(0.6, 0, -1.55)) < 1e-9
        && simd_length(frame.end(.height, lengths: boxLengths) - SIMD3(0.6, 1, -1.55)) < 1e-9, "height up the front-left corner")
  // A turned box: yaw 90° turns the front to world +x; the front-left corner is at (0.3, 0, 0.4).
  let turned = ProductCaptureBox(centre: [0, 0.5, 0], size: ProductCaptureSize(width: 0.8, depth: 0.6, height: 1.0), yaw: .pi / 2, floorY: 0)
  guard let tf = productCaptureMeasureFrame(turned) else { fatalError("FAIL: turned frame") }
  check(simd_length(tf.line(.height, lengths: turned.size).start - SIMD3(0.3, 0, 0.4)) < 1e-9 && simd_length(tf.width - SIMD3(0, 0, -1)) < 1e-9
        && simd_length(tf.depth - SIMD3(-1, 0, 0)) < 1e-9, "turned corner width \(tf.width) depth \(tf.depth)")
  // OC-12 §22.3 (W1.6): with band heights the width and the depth lines stand at them (kept within the box).
  guard let banded = productCaptureMeasureFrame(box, lines: ProductCaptureBandHeights(width: 0.425, depth: 2.0)) else { fatalError("FAIL: banded frame") }
  check(near(banded.line(.width, lengths: boxLengths).start.y, 0.425) && near(banded.end(.width, lengths: boxLengths).y, 0.425), "width line at its band")
  check(near(banded.line(.depth, lengths: boxLengths).start.y, 1.0), "a band height above the box is kept at its top")
  check(near(banded.line(.height, lengths: boxLengths).start.y, 0), "the height still stands on the floor")
  check(productCaptureMeasureFrame(box, lines: ProductCaptureBandHeights(width: .nan, depth: 0)) == nil, "a NaN band height: no frame")
  check(productCaptureMeasureFrame(ProductCaptureBox(centre: [0, 0, 0], size: ProductCaptureSize(width: 0, depth: 1, height: 1), yaw: 0, floorY: 0)) == nil,
        "no frame for an invalid box")

  // Axis-constrained drag: the ray from a camera through a point 0.95 m along the width line (from its start) hits t = 0.95.
  let corner = frame.line(.width, lengths: boxLengths).start
  let camera = SIMD3(1.0, 1.4, 0.0)
  let target = corner + frame.width * 0.95
  guard let t = productCaptureAxisDrag(rayOrigin: camera, rayDirection: target - camera, origin: corner, direction: frame.width) else { fatalError("FAIL: drag") }
  check(near(t, 0.95, 1e-9), "drag along the width \(t)")
  // A ray passing beside the line (5 cm above it) still moves the end to the nearest point along the line.
  let beside = corner + SIMD3(0, 0.55, 0)
  guard let th = productCaptureAxisDrag(rayOrigin: camera, rayDirection: beside - SIMD3(camera.x, camera.y, camera.z), origin: corner, direction: frame.height)
  else { fatalError("FAIL: height drag") }
  check(th > 0.5 && th < 0.6, "height drag near 0.55 \(th)")
  // OC-12 §22.3 (W1.6, device test 4): dragging an end changes the length about the fixed centre. The width's end dragged
  // to 0.95 m makes the line 0.95 m long with both ends moved, the centre where it was (on the phone a drag moved it
  // -0.137 -> -0.098 m); the confirmed box keeps the centre.
  let widthEnd = frame.anchor(.width, lengths: boxLengths) + frame.width * (0.95 / 2)
  guard let asked = productCaptureMeasureDrag(frame, .width, lengths: boxLengths, rayOrigin: camera, rayDirection: widthEnd - camera) else { fatalError("FAIL: centred drag") }
  check(near(asked, 0.95, 1e-9), "centred width drag \(asked)")
  let dragged = productCaptureMeasureSize(boxLengths, .width, productCaptureMeasureLength(asked, measured: boxLengths.width))
  let draggedLine = frame.line(.width, lengths: dragged)
  check(near((draggedLine.start.x + draggedLine.end.x) / 2, 1, 1e-9) && near(draggedLine.start.x, 0.525, 1e-9), "both ends move, the middle stays \(draggedLine)")
  let depthEnd = frame.anchor(.depth, lengths: boxLengths) + frame.depth * 0.3
  check(near(productCaptureMeasureDrag(frame, .depth, lengths: boxLengths, rayOrigin: camera, rayDirection: depthEnd - camera) ?? 0, 0.6, 1e-9), "centred depth drag")
  check(near(productCaptureMeasureDrag(frame, .height, lengths: boxLengths, rayOrigin: camera, rayDirection: beside - camera) ?? 0, th, 1e-9), "height from the floor")
  guard let draggedBox = productCaptureConfirmedBox(frame, size: dragged) else { fatalError("FAIL: dragged box") }
  check(near(draggedBox.centre[0], 1) && near(draggedBox.centre[2], -2) && near(draggedBox.size.width, 0.95), "the dragged box keeps the centre \(draggedBox)")
  // Parallel to the line, or the nearest point behind the camera: nothing moves.
  check(productCaptureAxisDrag(rayOrigin: SIMD3(0, 0, 0), rayDirection: SIMD3(1, 0, 0), origin: SIMD3(0, 1, 0), direction: SIMD3(1, 0, 0)) == nil, "parallel")
  check(productCaptureAxisDrag(rayOrigin: camera, rayDirection: camera - target, origin: corner, direction: frame.width) == nil, "behind the camera")

  // Clamping (5 cm to 3x the measured) and 1 mm steps.
  check(near(productCaptureMeasureLength(0.52349, measured: 0.5), 0.523), "rounded to 1 mm")
  check(near(productCaptureMeasureLength(0.5236, measured: 0.5), 0.524), "rounded up to 1 mm")
  check(near(productCaptureMeasureLength(0.01, measured: 0.5), l.minLength), "never below 5 cm")
  check(near(productCaptureMeasureLength(-3, measured: 0.5), l.minLength), "a negative drag stays at 5 cm")
  check(near(productCaptureMeasureLength(2.0, measured: 0.5), 1.5), "never above 3x measured")
  check(near(productCaptureMeasureLength(.nan, measured: 0.5), l.minLength), "NaN")
  // Device test 2: the start is always the measured (LiDAR) box, rounded to 1 mm; a typed size is a reference beside it.
  let measured = ProductCaptureSize(width: 0.9612, depth: 0.88, height: 1.0084)
  let start = productCaptureMeasureStart(measured: measured)
  check(near(start.width, 0.961) && near(start.depth, 0.88) && near(start.height, 1.008), "measured start \(start)")
  // The phone's second measure: LiDAR 0.38×0.50×0.97 with the form's 50×60×101 typed: the lines start at the LiDAR size.
  let lidar = productCaptureMeasureStart(measured: ProductCaptureSize(width: 0.3804, depth: 0.5013, height: 0.9654))
  check(near(lidar.width, 0.380) && near(lidar.depth, 0.501) && near(lidar.height, 0.965), "the LiDAR size, not the form's \(lidar)")
  check(productCaptureMeasureLabel("G {value} cm", length: 0.380, typedLabel: "(formda {value})", typed: 0.5, decimal: ",") == "G 38,0 cm (formda 50,0)",
        "the typed size beside, as a reference")
  check(productCaptureMeasureLabel("W {value} cm", length: 0.380, typedLabel: "(form {value})", typed: nil, decimal: ".") == "W 38.0 cm", "no typed size")
  check(productCaptureMeasureLabel("W {value} cm", length: 0.380, typedLabel: "", typed: 0.5, decimal: ".") == "W 38.0 cm", "an older label set")
  check(productCaptureMeasureSize(start, .depth, 0.7) == ProductCaptureSize(width: start.width, depth: 0.7, height: start.height), "one axis replaced")
  check(productCaptureMeasureValue(start, .height) == start.height, "value of an axis")
  // After "Doğru": the live box keeps its footprint centre, turn and floor and takes the confirmed size.
  let resized = productCaptureResizedBox(box, size: ProductCaptureSize(width: 0.5, depth: 0.6, height: 1.01))
  check(resized.centre == [1, 0.505, -2] && resized.yaw == 0 && resized.floorY == 0 && resized.size.height == 1.01, "resized \(resized)")

  // Device test 2: "Doğru" locks the box as the lines stood (their turn and the confirmed lengths). W1.6: about their
  // fixed footprint centre (it was the corner before).
  let confirmedSize = ProductCaptureSize(width: 0.5, depth: 0.6, height: 1.01)
  let liveTurned = ProductCaptureBox(centre: [0.2, 0.48, -1.46], size: ProductCaptureSize(width: 0.38, depth: 0.51, height: 0.96), yaw: 0.4, floorY: 0)
  guard let liveFrame = productCaptureMeasureFrame(liveTurned), let fromLines = productCaptureConfirmedBox(liveFrame, size: confirmedSize)
  else { fatalError("FAIL: confirmed box") }
  check(near(fromLines.yaw, 0.4) && near(fromLines.floorY, 0) && fromLines.size == confirmedSize && near(fromLines.centre[1], 0.505), "confirmed box \(fromLines)")
  // Its footprint centre is the lines' centre (the live box's).
  guard let lockedFrame = productCaptureMeasureFrame(fromLines) else { fatalError("FAIL: locked frame") }
  check(simd_length(lockedFrame.centre - liveFrame.centre) < 1e-9 && near(fromLines.centre[0], 0.2) && near(fromLines.centre[2], -1.46), "the centre stays")
  // The same size: the same box.
  guard let same = productCaptureConfirmedBox(liveFrame, size: liveTurned.size) else { fatalError("FAIL: same box") }
  check(zip(same.centre, liveTurned.centre).allSatisfy { near($0, $1) } && near(same.yaw, liveTurned.yaw), "round trip \(same)")
  check(productCaptureConfirmedBox(liveFrame, size: ProductCaptureSize(width: 0, depth: 1, height: 1)) == nil, "invalid size")

  // The replay: after "Doğru" the phone's live box went 0.38×0.51 → 0.10×0.34 → 0.44×0.23 → 0.33×0.09 → 0.81×0.30 m, its
  // centre ~0.15 m (the turns below are an assumption: the file does not log them). The box in use stays the locked one and
  // a still camera's azimuth, elevation and distance to it do not move; to the old box (the live one re-sized) they did.
  let lives: [(Double, Double, Double, Double, Double)] = [(0.38, 0.51, -0.02, -1.46, 0), (0.10, 0.34, 0.08, -1.40, 0.6), (0.44, 0.23, -0.10, -1.55, -0.5),
                                                           (0.33, 0.09, 0.13, -1.36, 1.1), (0.81, 0.30, -0.05, -1.60, -0.9)]
  let liveBoxes = lives.map { ProductCaptureBox(centre: [$0.2, 0.48, $0.3], size: ProductCaptureSize(width: $0.0, depth: $0.1, height: 0.96), yaw: $0.4, floorY: 0) }
  var lock = ProductCaptureBoxLock()
  check(lock.used(live: liveBoxes[0], sizeConfirmed: false) == liveBoxes[0], "before Doğru: the live box")
  guard let firstFrame = productCaptureMeasureFrame(liveBoxes[0]) else { fatalError("FAIL: first frame") }
  lock.confirm(frame: firstFrame, live: liveBoxes[0], size: confirmedSize)
  guard let locked = lock.box else { fatalError("FAIL: no lock") }
  let still = SIMD3(0.3, 1.2, -0.1)
  guard let lockedPose = productCapturePose(camera: still, box: locked) else { fatalError("FAIL: pose") }
  var oldAzimuths: [Double] = []
  for live in liveBoxes {
    check(lock.follow(live: live, confirmed: confirmedSize) == false, "a lock is never replaced by a live box")
    let used = lock.used(live: live, sizeConfirmed: true)
    check(used == locked, "the locked box in use while the live one jumps")
    guard let pose = productCapturePose(camera: still, box: used!) else { fatalError("FAIL: pose") }
    check(near(pose.azimuth, lockedPose.azimuth) && near(pose.elevation, lockedPose.elevation) && near(pose.distance, lockedPose.distance), "pose stays")
    oldAzimuths.append(productCapturePose(camera: still, box: productCaptureResizedBox(live, size: confirmedSize))!.azimuth)
  }
  check((oldAzimuths.max()! - oldAzimuths.min()!) > 60, "the old box's azimuth swung \(oldAzimuths)")
  // A confirmed size without a lock (a resumed draft, a retry, a new tap): the first live box found locks, re-sized.
  lock.clear()
  check(lock.used(live: liveBoxes[2], sizeConfirmed: true) == nil, "no box until it is found again")
  check(lock.follow(live: nil, confirmed: confirmedSize) == false, "no live box: no lock")
  check(lock.follow(live: liveBoxes[2], confirmed: confirmedSize) == true && lock.box == productCaptureResizedBox(liveBoxes[2], size: confirmedSize), "relocked")
  check(lock.follow(live: liveBoxes[3], confirmed: confirmedSize) == false && lock.box == productCaptureResizedBox(liveBoxes[2], size: confirmedSize), "kept")
  // A lock on the three-miss typed-size box (no depth box yet) takes the first depth box once; never a declared one again.
  var standIn = ProductCaptureBoxLock()
  check(standIn.follow(live: liveBoxes[0], confirmed: confirmedSize, declared: true) && standIn.onDeclared, "locked on the declared box")
  check(standIn.follow(live: liveBoxes[1], confirmed: confirmedSize, declared: true) == false, "another declared box does not replace it")
  check(standIn.follow(live: liveBoxes[2], confirmed: confirmedSize) && !standIn.onDeclared
        && standIn.box == productCaptureResizedBox(liveBoxes[2], size: confirmedSize), "the first depth box replaces it")
  check(standIn.follow(live: liveBoxes[3], confirmed: confirmedSize) == false, "then it stays")
  // Without the lines' frame (none at "Doğru"): the live box re-sized.
  var bare = ProductCaptureBoxLock()
  bare.confirm(frame: nil, live: liveBoxes[1], size: confirmedSize)
  check(bare.box == productCaptureResizedBox(liveBoxes[1], size: confirmedSize), "no frame: the live box re-sized")
  // The handle under a finger (44 pt target), the nearest of two.
  let handles: [(axis: ProductCaptureMeasureAxis, point: SIMD2<Double>)] = [(.width, SIMD2(100, 100)), (.height, SIMD2(120, 100))]
  check(productCaptureNearestHandle(SIMD2(112, 104), handles: handles) == .height, "nearest handle")
  check(productCaptureNearestHandle(SIMD2(100, 140), handles: handles) == nil, "no handle 40 pt away")
  // Labels: one decimal (1 mm), the locale's separator.
  check(productCaptureCentimetres(0.5234, decimal: ",") == "52,3" && productCaptureCentimetres(1.0, decimal: ".") == "100.0"
        && productCaptureCentimetres(0.0555, decimal: ",") == "5,6", "cm labels")
}

// MARK: - OC-12 §20.3 the AI crops

do {
  // The mask box (mask pixels, the mask covers the image) to image pixels with 10 % on every side, kept in the image.
  var mask = [UInt8](repeating: 0, count: 100 * 50)
  for y in 10..<30 { for x in 40..<60 { mask[y * 100 + x] = 255 } }
  guard let bounds = productCaptureMaskBounds(mask, width: 100, height: 50) else { fatalError("FAIL: mask bounds") }
  check(bounds == ProductCapturePixelRect(x: 40, y: 10, width: 20, height: 20), "bounds \(bounds)")
  check(productCaptureMaskBounds([UInt8](repeating: 0, count: 4), width: 2, height: 2) == nil && productCaptureMaskBounds([1], width: 2, height: 2) == nil, "empty, malformed")
  let crop = productCaptureAiCropRect(maskBounds: bounds, maskWidth: 100, maskHeight: 50, imageWidth: 1000, imageHeight: 500)
  check(crop == ProductCapturePixelRect(x: 380, y: 80, width: 240, height: 240), "crop \(String(describing: crop))")
  let edge = productCaptureAiCropRect(maskBounds: ProductCapturePixelRect(x: 0, y: 0, width: 100, height: 50), maskWidth: 100, maskHeight: 50,
                                      imageWidth: 1000, imageHeight: 500)
  check(edge == ProductCapturePixelRect(x: 0, y: 0, width: 1000, height: 500), "a mask at the edges stays inside the image")
  // CLO row (c): only crops of the product. No mask box: no crop at all (never the whole frame).
  check(productCaptureAiCropRect(maskBounds: nil, maskWidth: 0, maskHeight: 0, imageWidth: 640, imageHeight: 480) == nil, "no mask: refused")
  check(productCaptureAiCropRect(maskBounds: nil, maskWidth: 100, maskHeight: 50, imageWidth: 640, imageHeight: 480) == nil, "no mask box: refused")
  check(productCaptureAiCropRect(maskBounds: ProductCapturePixelRect(x: 0, y: 0, width: 0, height: 0), maskWidth: 100, maskHeight: 50,
                                 imageWidth: 640, imageHeight: 480) == nil, "an empty box: refused")
  // Upright: the world's up seen in the camera. Landscape (camera +y is up): no turn; camera +x up (portrait upside down,
  // the USB port on top): one counter-clockwise turn; upside down: two; camera -x up (the phone held upright in portrait,
  // as device test 4's 8 stills, the owner follow-up below): three, one 90° clockwise turn.
  func pose(cameraUp: SIMD3<Double>) -> [Double] {
    // Camera axes in world: x, y, z columns; world up (0,1,0) seen in the camera is the matrix's second row.
    let x: SIMD3<Double>, y: SIMD3<Double>
    switch cameraUp {
    case SIMD3(0, 1, 0): x = SIMD3(1, 0, 0); y = SIMD3(0, 1, 0)
    case SIMD3(1, 0, 0): x = SIMD3(0, 1, 0); y = SIMD3(-1, 0, 0)
    case SIMD3(0, -1, 0): x = SIMD3(-1, 0, 0); y = SIMD3(0, -1, 0)
    default: x = SIMD3(0, -1, 0); y = SIMD3(1, 0, 0)
    }
    let z = simd_cross(x, y)
    return [x.x, x.y, x.z, 0, y.x, y.y, y.z, 0, z.x, z.y, z.z, 0, 0, 1.2, 0, 1]
  }
  check(productCaptureUprightTurns(pose(cameraUp: SIMD3(0, 1, 0))) == 0, "landscape upright")
  check(productCaptureUprightTurns(pose(cameraUp: SIMD3(1, 0, 0))) == 1, "portrait upside down: one turn")
  check(productCaptureUprightTurns(pose(cameraUp: SIMD3(0, -1, 0))) == 2, "upside down: two")
  check(productCaptureUprightTurns(pose(cameraUp: SIMD3(-1, 0, 0))) == 3, "portrait held upright: three")
  check(productCaptureUprightTurns([1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1]) == 0, "looking straight down: no turn")
  check(productCaptureUprightTurns([1, 2]) == 0, "malformed transform")
  let size = productCaptureAiOutputSize(crop: ProductCapturePixelRect(x: 0, y: 0, width: 3000, height: 2000), turns: 1)
  check(size.width == 512 && size.height == 768, "768 px on the long side, turned \(size)")
  let small = productCaptureAiOutputSize(crop: ProductCapturePixelRect(x: 0, y: 0, width: 300, height: 200), turns: 0)
  check(small.width == 300 && small.height == 200, "never enlarged \(small)")

  // The real encode on the host: a 400 x 200 JPEG with the product in its right half, a mask for it, a portrait (upside
  // down) pose.
  let context = CIContext()
  let picture = CIImage(color: CIColor(red: 0.2, green: 0.4, blue: 0.6)).cropped(to: CGRect(x: 0, y: 0, width: 400, height: 200))
  guard let space = CGColorSpace(name: CGColorSpace.sRGB), let jpeg = context.jpegRepresentation(of: picture, colorSpace: space, options: [:])
  else { fatalError("FAIL: test jpeg") }
  var still = [UInt8](repeating: 0, count: 40 * 20)
  for y in 5..<15 { for x in 25..<35 { still[y * 40 + x] = 255 } }
  guard case .success(let ai) = productCaptureAiImage(jpeg: jpeg, mask: Data(still), maskWidth: 40, maskHeight: 20, transform: pose(cameraUp: SIMD3(1, 0, 0)),
                                                       context: context),
    let decoded = CIImage(data: ai.data) else { fatalError("FAIL: AI crop") }
  // The crop is 100 x 100 plus 10 % a side = 120 x 120, turned (square): 120 x 120, never enlarged.
  check(ai.width == 120 && ai.height == 120 && Int(decoded.extent.width) == 120 && Int(decoded.extent.height) == 120, "crop size \(ai.width)x\(ai.height)")
  // CLO row (c): a still without a mask, or with an empty one, is refused NO_MASK: the whole frame never goes to the AI.
  func failure(_ result: Result<ProductCaptureAiJpeg, ProductCaptureAiImageError>) -> ProductCaptureAiImageError? {
    if case .failure(let error) = result { return error } else { return nil }
  }
  let noMask = failure(productCaptureAiImage(jpeg: jpeg, mask: nil, maskWidth: nil, maskHeight: nil, transform: pose(cameraUp: SIMD3(1, 0, 0)), context: context))
  check(noMask == .noMask && noMask?.code == "NO_MASK", "no mask: refused NO_MASK, not the whole frame")
  check(failure(productCaptureAiImage(jpeg: jpeg, mask: Data(still), maskWidth: nil, maskHeight: nil, transform: [], context: context)) == .noMask,
        "a mask without its size: refused NO_MASK")
  check(failure(productCaptureAiImage(jpeg: jpeg, mask: Data(repeating: 0, count: 40 * 20), maskWidth: 40, maskHeight: 20, transform: [], context: context))
        == .noMask, "an empty mask: refused NO_MASK")
  check(failure(productCaptureAiImage(jpeg: Data([1, 2, 3]), mask: Data(still), maskWidth: 40, maskHeight: 20, transform: [], context: context)) == .failed,
        "not a JPEG")
  check(failure(productCaptureAiImage(jpeg: jpeg, mask: Data([1]), maskWidth: 40, maskHeight: 20, transform: [], context: context)) == .failed,
        "a mask of the wrong size")
  check(ProductCaptureAiImageError.failed.code == "AI_IMAGE_FAILED" && ProductCaptureAiImageError.notFound.code == "NOT_FOUND"
        && ProductCaptureAiImageError.storage.code == "STORAGE_FAILED", "error codes")
  // The crop file name and its removal at the end.
  check(ProductDepthCaptureStore.aiImageName(3) == "003.ai.jpg" && ProductDepthCaptureStore.aiImageName(40) == nil, "crop names")
  check(!isProductDepthUploadFile("003.ai.jpg"), "a crop never goes with the skeleton route's files")
  let tmp = ProcessInfo.processInfo.environment["TMPDIR"] ?? ""
  check(!tmp.isEmpty, "TMPDIR is required for the crop store check")
  let folder = URL(fileURLWithPath: tmp, isDirectory: true).appendingPathComponent("product-ai-\(UUID().uuidString)", isDirectory: true)
  try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: folder) }
  do {
    try ProductDepthCaptureStore.writeFrame(in: folder, index: 0, jpeg: jpeg, depth: nil, confidence: nil, mask: still)
    let read = try ProductDepthCaptureStore.readFrameImage(in: folder, index: 0, mask: true)
    check(read.jpeg == jpeg && read.mask == Data(still), "the still and its mask read back")
    let url = try ProductDepthCaptureStore.writeAiImage(in: folder, index: 0, ai.data)
    check(url.lastPathComponent == "000.ai.jpg" && FileManager.default.fileExists(atPath: url.path), "crop written")
    ProductDepthCaptureStore.removeAiImages(in: folder)
    check(!FileManager.default.fileExists(atPath: url.path) && FileManager.default.fileExists(atPath: folder.appendingPathComponent("000.jpg").path),
          "the crop goes at the end, the still stays")
  } catch { check(false, "crop store threw \(error)") }
}

// MARK: - OC-12 §20 the header: armchair, the confirmations, the box source and the skipped sides

do {
  let options: [String: Any] = ["templateId": "armchair", "againstWall": true, "bottomVisible": false, "declared": NSNull(),
                                "materialHints": ["general": "kahve kumaş"], "declaredUnseen": ["back"]]
  guard var header = ProductCaptureHeader.fromOptions(options, captureId: "4b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b", createdAt: Date(timeIntervalSince1970: 0),
                                                      deviceModel: "iPhone18,1") else { fatalError("FAIL: armchair header") }
  check(!header.templateConfirmed && !header.sizeConfirmed, "a new capture confirms nothing yet")
  header.templateId = "four_leg_chair"; header.templateConfirmed = true
  header.declared = ProductCaptureSize(width: 0.8, depth: 0.85, height: 1.0); header.sizeConfirmed = true
  header.declaredUnseen = ["back", "bottom"]
  header.box = ProductCaptureBox(centre: [0, 0.5, -1], size: ProductCaptureSize(width: 0.8, depth: 0.85, height: 1.0), yaw: 0, floorY: 0)
  header.boxSource = "confirmed"
  check(header.isValid, "a valid confirmed header")
  let pose: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  let frame = ProductCaptureFrameRecord(index: 0, segment: 0, role: "view", target: "front", part: nil, imageWidth: 8, imageHeight: 6, highResolution: true,
    depth: nil, maskWidth: nil, maskHeight: nil, intrinsics: [1, 1, 1, 1], transform: pose, light: nil, exposure: nil, sharpness: 1, timestamp: 0, auto: true).json
  guard let manifest = productCaptureManifest(header, frames: [frame]) else { fatalError("FAIL: manifest") }
  check(manifest["templateId"] as? String == "four_leg_chair" && manifest["templateConfirmed"] as? Bool == true && manifest["sizeConfirmed"] as? Bool == true,
        "manifest confirmations")
  check((manifest["box"] as? [String: Any])?["source"] as? String == "confirmed", "the box's source")
  check((manifest["declared"] as? [String: Any])?["width"] as? Double == 0.8 && manifest["declaredUnseen"] as? [String] == ["back", "bottom"], "declared and unseen")
  // The draft keeps both flags and a resume reads them back.
  guard let draft = productCaptureDraft(header, frames: [frame], segments: 1), let resumed = productCaptureResume(draft) else { fatalError("FAIL: draft") }
  check(resumed.header.templateConfirmed && resumed.header.sizeConfirmed && resumed.header.templateId == "four_leg_chair"
        && resumed.header.declaredUnseen == ["back", "bottom"], "resumed confirmations")
  // OC-12 §23 P1 follow-up 2: the dropped sides: absent when none, written when some, kept by the draft, never unseen.
  check(manifest["droppedRequests"] == nil && draft["droppedRequests"] == nil, "no droppedRequests key without a dropped side")
  var droppedHeader = header; droppedHeader.droppedRequests = ["bottom", "left"]
  guard let droppedManifest = productCaptureManifest(droppedHeader, frames: [frame]),
    let droppedDraft = productCaptureDraft(droppedHeader, frames: [frame], segments: 1) else { fatalError("FAIL: dropped manifest") }
  check(droppedManifest["droppedRequests"] as? [String] == ["bottom", "left"] && droppedManifest["declaredUnseen"] as? [String] == ["back", "bottom"],
        "droppedRequests written, declaredUnseen unchanged")
  check(productCaptureResume(droppedDraft)?.header.droppedRequests == ["bottom", "left"], "the draft keeps droppedRequests")
  for bad in [["side"], ["left", "left"]] {
    var invalid = header; invalid.droppedRequests = bad
    check(!invalid.isValid, "droppedRequests \(bad) refused")
  }
  var badDraft = droppedDraft; badDraft["droppedRequests"] = "left"
  check(productCaptureResume(badDraft) == nil, "a malformed droppedRequests refuses the draft")
  // A draft from before §20 (no flags) resumes unconfirmed; an unknown box source is never written.
  var old = draft; old.removeValue(forKey: "templateConfirmed"); old.removeValue(forKey: "sizeConfirmed")
  check(productCaptureResume(old).map { !$0.header.templateConfirmed && !$0.header.sizeConfirmed } == true, "old draft")
  header.boxSource = "guess"
  check((productCaptureManifest(header, frames: [frame])?["box"] as? [String: Any])?["source"] == nil, "an unknown source is left out")
  header.templateId = "sofa"
  check(!header.isValid, "an unknown template")
}

// MARK: - OC-12 §20 the diagnostics: the AI line, side step ids, the measure lines

do {
  let at = Date(timeIntervalSince1970: 1_795_000_000)
  let parse = { (line: String?) -> [String: Any] in
    guard let line, let object = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] else { return [:] }
    return object
  }
  let ai = parse(productDiagnosticsJSLine(["event": "ai", "kind": "recognise", "ok": true, "ms": 1203.4, "usd": 0.00031, "template": "armchair"], at: at))
  check(ai["kind"] as? String == "recognise" && ai["ok"] as? Bool == true && ai["ms"] as? Double == 1203.4 && near(ai["usd"] as? Double ?? 0, 0.00031, 1e-9)
        && ai["template"] as? String == "armchair", "ai line \(ai)")
  check(productDiagnosticsJSLine(["event": "ai", "kind": "guide", "ok": false, "ms": 4000, "code": "TIMEOUT"], at: at) != nil, "a failed call")
  for refused: [String: Any] in [
    ["event": "ai", "kind": "recognise", "ok": true, "product": "Berjer"], ["event": "ai", "kind": "recognise", "template": "sofa"],
    ["event": "ai", "kind": "describe"], ["event": "ai", "kind": "guide", "ok": "true"], ["event": "ai", "kind": "guide", "reason": "the arm"],
    // Over the field limit (16 beside the event since §21.6).
    ["event": "ai", "kind": "guide", "ok": true, "ms": 1, "usd": 0, "template": "none", "code": "X", "status": 1, "detail": "x", "azimuth": 1,
     "elevation": 1, "distance": 1, "targetAzimuth": 1, "targetDistance": 1, "targetElevation": 1, "confidence": 1, "face": "top", "frame": 1],
  ] {
    check(productDiagnosticsJSLine(refused, at: at) == nil, "refused \(refused)")
  }
  // The adaptive loop's step ids: a side, the three-quarter view, a part's close-up; never a free word.
  for step in ["left", "back", "bottom", "three_quarter", "closeup_detail:arm", "closeup_detail:cushion"] {
    check(parse(productDiagnosticsJSLine(["event": "prompt", "prompt": "hold", "step": step], at: at))["step"] as? String == step, "step \(step)")
  }
  for step in ["left:arm", "behind", "closeup_detail:sofa"] {
    check(productDiagnosticsJSLine(["event": "prompt", "prompt": "hold", "step": step], at: at) == nil, "refused step \(step)")
  }
  for prompt in ["measure", "blurred", "recognising", "proposal", "choose_template", "no_template", "finishing"] {
    check(productDiagnosticsJSLine(["event": "prompt", "prompt": prompt], at: at) != nil, "prompt \(prompt)")
  }
  let measure = parse(productDiagnosticsLine(event: "measure", fields: ["measureAction": "confirm", "confirmedWidth": 0.8, "axis": "width",
                                                                         "boxSource": "confirmed", "label": "52,3 cm"], at: at))
  check(measure["measureAction"] as? String == "confirm" && measure["confirmedWidth"] as? Double == 0.8 && measure["boxSource"] as? String == "confirmed"
        && measure["label"] == nil, "measure line \(measure)")
  check(parse(productDiagnosticsLine(event: "template", fields: ["template": "armchair"], at: at))["template"] as? String == "armchair", "template line")

  // Device test 2: a failed request's status and reason; a prompt's pose, target and why; the skeleton/submit requests.
  let failed = parse(productDiagnosticsJSLine(["event": "ai", "kind": "recognise", "ok": false, "ms": 35, "code": "NETWORK",
                                               "detail": "Could not connect to the server."], at: at))
  check(failed["detail"] as? String == "Could not connect to the server." && failed["code"] as? String == "NETWORK", "ai failure line \(failed)")
  check(productDiagnosticsJSLine(["event": "request", "kind": "skeleton", "ok": false, "ms": 60000, "code": "TIMEOUT", "detail": "deadline 60000 ms"], at: at) != nil,
        "skeleton line")
  check(productDiagnosticsJSLine(["event": "request", "kind": "submit", "ok": false, "ms": 120, "code": "SUBMIT_NOT_OPEN", "status": 403, "detail": "HTTP 403"], at: at) != nil,
        "submit line")
  let prompt = parse(productDiagnosticsJSLine(["event": "prompt", "prompt": "left", "shutter": "ready", "step": "back", "azimuth": -168.04, "elevation": 15.2,
                                               "distance": 1.41, "targetAzimuth": 180, "targetElevation": 15, "targetDistance": 1.41, "why": "missing_side"], at: at))
  check(prompt["azimuth"] as? Double == -168.04 && prompt["targetAzimuth"] as? Double == 180 && prompt["why"] as? String == "missing_side", "prompt line \(prompt)")
  check(productDiagnosticsJSLine(["event": "prompt", "prompt": "shoot_here", "step": "front"], at: at) != nil, "the fallback's prompt")
  // The reason is checked here too: no URL, no bearer token, no control or bidi character, at most 120 characters, trimmed.
  for detail in ["see https://api.example/x?y=1", "Bearer eyJhbGc", "two\nlines", "x\u{202E}y", String(repeating: "x", count: 121), " padded", ""] {
    check(productDiagnosticsJSLine(["event": "ai", "kind": "guide", "ok": false, "code": "NETWORK", "detail": detail], at: at) == nil, "refused detail \(detail)")
  }
  check(productDiagnosticsDetailAllowed("Bearer <token>") && productDiagnosticsDetailAllowed("İnternet bağlantısı çevrimdışı görünüyor."), "kept details")
  check(productDiagnosticsJSLine(["event": "prompt", "prompt": "hold", "why": "because"], at: at) == nil, "a free why")
  // The lock line (native).
  let lockLine = parse(productDiagnosticsLine(event: "measure", fields: ["measureAction": "lock", "boxWidth": 0.5, "lockCentreX": 0.1, "lockCentreZ": -1.46,
                                                                          "yaw": 0.4, "boxSource": "confirmed"], at: at))
  check(lockLine["measureAction"] as? String == "lock" && lockLine["lockCentreZ"] as? Double == -1.46 && lockLine["yaw"] as? Double == 0.4, "lock line \(lockLine)")
}

// MARK: - OC-12 §20.1 the measure row fits its labels at the two rows' title size

do {
  let rows: [[String: String]] = [
    ["notShot": "Çekilmedi", "pause": "Ara ver", "cancel": "Vazgeç", "shutter": "Deklanşör", "finish": "Bitir", "measureAgain": "Yeniden ölç", "measureConfirm": "Doğru"],
    ["notShot": "Not shot", "pause": "Pause", "cancel": "Cancel", "shutter": "Shutter", "finish": "Finish", "measureAgain": "Measure again", "measureConfirm": "Correct"],
  ]
  for labels in rows {
    for (width, preferred) in [(320.0, 53.0), (320.0, 17.0), (393.0, 53.0)] {
      let layout = productCaptureButtonLayout(width: width, preferredFontSize: preferred, labels: labels)
      let slots = productCaptureEqualRow(width: width, keys: ["measureAgain", "measureConfirm"])
      check(slots.count == 2 && near(slots[0].width * 2 + ProductCaptureControlLimits.spacing, width - 2 * ProductCaptureControlLimits.sideMargin), "row widths")
      let size = productCaptureRowFontSize(slots, labels: labels, fontSize: layout.fontSize)
      check(size <= layout.fontSize && size >= ProductCaptureControlLimits.minFontSize, "row size \(size)")
      // At the default text size the row keeps the two rows' size.
      if preferred == 17 { check(size == layout.fontSize, "17 pt kept in the measure row at \(width) pt") }
      for slot in slots {
        check(productCaptureButtonFits(labels[slot.key]!, slot: slot, fontSize: size), "\(labels[slot.key]!) fits at \(width) pt, \(preferred) pt")
      }
    }
  }
  check(productCaptureEqualRow(width: 320, keys: []).isEmpty, "no keys")
}

// MARK: - OC-12 §21.6 the AI lines with the answer's template, parts, confidence, faces and reason; the label line

do {
  let at = Date(timeIntervalSince1970: 1_795_000_000)
  let parse = { (line: String?) -> [String: Any] in
    guard let line, let object = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] else { return [:] }
    return object
  }
  // The exact lines guidedController.ts writes (objectCaptureFaces.test.ts checks the JS side of the same fields).
  let reason = "Upholstered bergère on four short wooden legs with a loose seat cushion and padded arms."
  let recognise: [String: Any] = ["event": "ai", "kind": "recognise", "ok": true, "ms": 2009, "usd": 0.000246, "template": "four_leg_chair",
    "parts": "leg,seat,back", "confidence": 0.62, "faces": "front,left", "faceConfidences": "0.9,0.55", "aiReason": reason]
  let line = parse(productDiagnosticsJSLine(recognise, at: at))
  check(line["parts"] as? String == "leg,seat,back" && line["confidence"] as? Double == 0.62 && line["faces"] as? String == "front,left"
    && line["faceConfidences"] as? String == "0.9,0.55" && line["aiReason"] as? String == reason && line["template"] as? String == "four_leg_chair",
    "recognise line \(line)")
  let guide: [String: Any] = ["event": "ai", "kind": "guide", "ok": true, "ms": 1307, "usd": 0.000161, "parts": "seat,arm", "face": "right",
    "faceYaw": 88.5, "faceConfidence": 0.71, "aiReason": "The left side has not been seen yet."]
  check(parse(productDiagnosticsJSLine(guide, at: at))["face"] as? String == "right", "guide line")
  // Two images may show the same face (the opening's front and three-quarter both "front"): the line is kept whole.
  for faces in ["front,front", "unknown,unknown", "left"] {
    let same = parse(productDiagnosticsJSLine(recognise.merging(["faces": faces, "faceConfidences": "0.9,0.8"]) { $1 }, at: at))
    check(same["faces"] as? String == faces && same["aiReason"] as? String == reason && same["template"] as? String == "four_leg_chair", "faces \(faces): \(same)")
  }
  let label = parse(productDiagnosticsJSLine(["event": "label", "frame": 0, "face": "front", "labelSource": "phone"], at: at))
  check(label["frame"] as? Double == 0 && label["labelSource"] as? String == "phone", "label line \(label)")
  // A reason of 120 characters of Turkish text fits the line's byte limit.
  let long = String(repeating: "ğ", count: 120)
  check(productDiagnosticsJSLine(recognise.merging(["aiReason": long]) { $1 }, at: at) != nil, "a 120-character reason fits")
  for refused: [String: Any] in [
    recognise.merging(["parts": "leg,headrest"]) { $1 }, recognise.merging(["parts": "leg,leg"]) { $1 }, recognise.merging(["parts": ""]) { $1 },
    recognise.merging(["faces": "front,under"]) { $1 }, recognise.merging(["faces": "front,front,front,front,front"]) { $1 },
    recognise.merging(["faceConfidences": "0.9,high"]) { $1 },
    recognise.merging(["faceConfidences": "1,2,3,4,5"]) { $1 }, recognise.merging(["aiReason": String(repeating: "x", count: 121)]) { $1 },
    recognise.merging(["aiReason": "see https://x.example"]) { $1 }, recognise.merging(["aiReason": "line\nbreak"]) { $1 },
    recognise.merging(["aiReason": "trailing "]) { $1 }, guide.merging(["face": "inside"]) { $1 },
    ["event": "label", "frame": 0, "face": "front", "labelSource": "guess"],
    // The interruption's `reason` is a closed word and never takes the model's text.
    ["event": "ai", "kind": "guide", "reason": "the arm"],
  ] {
    check(productDiagnosticsJSLine(refused, at: at) == nil, "refused \(refused)")
  }
  // OC-12 §23 P1.7: the bottom is a face of the diagnostics lines too.
  check(productDiagnosticsJSLine(recognise.merging(["faces": "front,bottom"]) { $1 }, at: at) != nil, "a bottom face is logged")
  // The still line's turn fields (native) and the start choice.
  let still = parse(productDiagnosticsLine(event: "still", fields: productCaptureTurnFields(
    ProductCaptureTurnResult(yaw: .pi / 2, shift: SIMD2(0.01, 0), rms: 0.0081, inlierShare: 0.93, iterations: 14, accepted: true), mode: .turn), at: at))
  check(near(still["turnYaw"] as? Double ?? 0, 90) && still["turnRms"] as? Double == 0.0081 && still["turnInliers"] as? Double == 0.93
    && still["turnIterations"] as? Double == 14 && still["turnAccepted"] as? Bool == true && still["turnMode"] as? String == "turn", "still turn \(still)")
  check(parse(productDiagnosticsLine(event: "still", fields: productCaptureTurnFields(nil, mode: .walk), at: at)).keys.sorted() == ["event", "t", "turnMode"],
    "a still without a turn")
  check(parse(productDiagnosticsLine(event: "turnMode", fields: ["turnMode": "both", "frameCount": 0], at: at))["turnMode"] as? String == "both", "mode line")
  // Flow v3 review: the outline, the ambiguity and the epoch on the still line (the native whitelist takes them).
  let reviewed = parse(productDiagnosticsLine(event: "still", fields: productCaptureTurnFields(
    ProductCaptureTurnResult(yaw: 0.2, shift: SIMD2(0, 0), rms: 0.009, inlierShare: 0.9, iterations: 8, accepted: false, outlineShare: 0.81, ambiguous: true),
    mode: .both, epoch: 2), at: at))
  check(reviewed["turnOutline"] as? Double == 0.81 && reviewed["turnAmbiguous"] as? Bool == true && reviewed["turnEpoch"] as? Double == 2, "reviewed still \(reviewed)")
  // Round 2: the still line's unresolved flag.
  var unresolvedFields = productCaptureTurnFields(nil, mode: .both, epoch: 3)
  unresolvedFields["turnUnresolved"] = true
  let unresolvedLine = parse(productDiagnosticsLine(event: "still", fields: unresolvedFields, at: at))
  check(unresolvedLine["turnUnresolved"] as? Bool == true && unresolvedLine["turnEpoch"] as? Double == 3, "unresolved still line \(unresolvedLine)")
  let turnJSON = productCaptureTurnJSON(ProductCaptureTurnResult(yaw: 0.2, shift: SIMD2(0, 0), rms: 0.009, inlierShare: 0.9, iterations: 8, accepted: false,
                                                             outlineShare: 0.81, ambiguous: true))
  check(turnJSON["ambiguous"] as? Bool == true && turnJSON["outline"] as? Double == 0.81, "JS gets the ambiguity")
  check(productCaptureTurnJSON(ProductCaptureTurnResult(yaw: 0.1, shift: SIMD2(0, 0), rms: .infinity, inlierShare: 0, iterations: 3, accepted: false))["rms"] is NSNull,
    "an infinite RMS is null for JS")
}

// MARK: - OC-12 §21.3 turn mode: the floor-plane ICP on a turning armchair

do {
  let centre = SIMD2(0.2, -1.3)
  let radius = 0.6 * 0.8 + 0.15
  let floor = { (yaw: Double, shift: SIMD2<Double>, seed: UInt64) in
    productCaptureFloorPoints(turnedArmchairPoints(yaw: yaw, shift: shift, centre: centre, seed: seed), floorY: 0, centre: centre, radius: radius)
  }
  // The owner's turning sequence: 0°, 70°, 150°, 230° (steps of at most 80°), with a few centimetres of drift.
  let degrees = [0.0, 70, 150, 230]
  let shifts = [SIMD2(0.0, 0.0), SIMD2(0.01, -0.005), SIMD2(-0.008, 0.012), SIMD2(0.015, 0.004)]
  var tracker = ProductCaptureTurnTracker()
  for (i, degree) in degrees.enumerated() {
    let truth = degree * .pi / 180
    let points = floor(truth, shifts[i], UInt64(i + 1))
    check(points.count >= ProductCaptureTurnLimits.minPoints, "points at \(degree)°: \(points.count)")
    guard let result = tracker.still(points, centre: centre) else { check(false, "no result at \(degree)°"); continue }
    let error = abs(productCaptureWrap(result.yaw - truth)) * 180 / .pi
    check(result.accepted, "accepted at \(degree)°: rms \(result.rms), inliers \(result.inlierShare), yaw \(result.yaw * 180 / .pi)")
    check(error <= 3, "yaw at \(degree)° within 3°: off \(error)°")
    check(simd_length(result.shift - shifts[i]) <= 0.02, "shift at \(degree)°: \(result.shift) vs \(shifts[i])")
    check(result.iterations <= ProductCaptureTurnLimits.maxIterations, "iterations")
    // Flow v3 review (finding 4): the armchair's back and arms tell its front from its back: never ambiguous.
    check(!result.ambiguous && (i == 0 || result.outlineShare >= ProductCaptureTurnLimits.minOutlineShare), "outline at \(degree)°: \(result.outlineShare)")
    print("turn \(Int(degree))°: \(points.count) points, yaw \(String(format: "%.2f", result.yaw * 180 / .pi))° (off \(String(format: "%.2f", error))°), rms \(String(format: "%.4f", result.rms)) m, inliers \(String(format: "%.2f", result.inlierShare)), outline \(String(format: "%.2f", result.outlineShare)), \(result.iterations) iterations")
    check(near(tracker.yaw, result.yaw) && !tracker.lost, "the tracker takes the accepted turn")
  }
  // The first still is the reference: turn 0, accepted, no ICP.
  var first = ProductCaptureTurnTracker()
  let reference = first.still(floor(0, SIMD2(0, 0), 9), centre: centre)
  check(reference == ProductCaptureTurnResult(yaw: 0, shift: SIMD2(0, 0), rms: 0, inlierShare: 1, iterations: 0, accepted: true), "reference still")
  check(first.hasReference, "reference kept")
  // A turn of 150° in one step (over 120°) is not accepted: the tracker keeps its yaw and is lost.
  let jump = first.still(floor(150 * .pi / 180, SIMD2(0, 0), 10), centre: centre)
  check(jump != nil && !jump!.accepted, "a 150° step is refused: \(String(describing: jump))")
  check(first.yaw == 0 && first.lost, "a refused still leaves the yaw, lost")
  // OC-40: a live pass that cannot be measured leaves the last yaw, unknown, until the next alignment; before a reference nothing.
  var missed = ProductCaptureTurnTracker()
  missed.missed()
  check(!missed.lost, "nothing to lose before a reference")
  _ = missed.still(floor(0, SIMD2(0, 0), 9), centre: centre)
  _ = missed.still(floor(70 * .pi / 180, SIMD2(0, 0), 10), centre: centre)
  let before = missed.yaw
  missed.missed()
  check(missed.lost && missed.yaw == before, "a pass without a measure: the yaw stays, lost")
  _ = missed.still(floor(75 * .pi / 180, SIMD2(0, 0), 11), centre: centre)
  check(!missed.lost, "the next alignment finds it again")
  // Another product (a low wide table, 75 cm high: no height of the armchair's) does not align with it.
  var other = ProductCaptureTurnTracker()
  _ = other.still(floor(0, SIMD2(0, 0), 11), centre: centre)
  let table = boxPoints(centre: centre, size: ProductCaptureSize(width: 1.1, depth: 0.6, height: 0.78), yaw: 0.3, floorY: 0)
  let stranger = other.still(productCaptureFloorPoints(table, floorY: 0, centre: centre, radius: radius), centre: centre)
  check(stranger != nil && !stranger!.accepted, "a table is not the armchair: \(String(describing: stranger))")
  // Too few points: no result, nothing changes.
  check(other.still(Array(floor(0, SIMD2(0, 0), 12).prefix(5)), centre: centre) == nil, "too few points")
  // The sign: a product turned by -90° shows its right side to a camera that stays at its old front, and the turned box
  // puts that camera at azimuth +90 (the right side), in productCapturePose as in coverage.ts's poseFromPosition.
  let locked = ProductCaptureBox(centre: [centre.x, 0.475, centre.y], size: ProductCaptureSize(width: 0.8, depth: 0.8, height: 0.95), yaw: 0, floorY: 0)
  let camera = SIMD3(centre.x, 1.0, centre.y + 1.4)
  check(near(productCapturePose(camera: camera, box: locked)!.azimuth, 0, 1e-9), "front before the turn")
  let turned = productCaptureTurnedBox(locked, yaw: -.pi / 2, shift: SIMD2(0.01, 0))
  check(near(productCapturePose(camera: camera, box: turned)!.azimuth, 90, 1.0), "right side after a -90° turn: \(productCapturePose(camera: camera, box: turned)!.azimuth)")
  check(turned.size == locked.size && near(turned.centre[0], centre.x + 0.01) && turned.floorY == 0, "the turned box keeps its size")
  var right = ProductCaptureTurnTracker()
  _ = right.still(floor(0, SIMD2(0, 0), 13), centre: centre)
  let quarter = right.still(floor(-.pi / 2, SIMD2(0, 0), 14), centre: centre)
  check(quarter?.accepted == true && abs(productCaptureWrap(quarter!.yaw + .pi / 2)) <= 3 * .pi / 180, "a -90° turn is found as -90°: \(String(describing: quarter))")
  // Flow v3 review (finding 4): the gates on a filled, flat-topped footprint (an ottoman, 0.8 x 0.8 x 0.45 m). A pose 29°
  // off pairs most of its top with the reference's (the all-cells gates pass) but not its outline: rejected.
  let ottoman = { (yaw: Double) in
    productCaptureFloorPoints(flatTopPoints(centre: centre, width: 0.8, depth: 0.8, height: 0.45, yaw: yaw), floorY: 0, centre: centre, radius: radius)
  }
  let ottomanReference = ProductCaptureTurnReference(ottoman(0))
  let ottomanTurned = ottoman(0.5)
  let truePose = productCaptureTurnEvaluate(reference: ottomanReference, points: ottomanTurned, centre: centre, yaw: 0.5, shift: SIMD2(0, 0), previousYaw: 0)
  check(truePose.accepted, "the true pose is accepted: \(truePose)")
  let off = productCaptureTurnEvaluate(reference: ottomanReference, points: ottomanTurned, centre: centre, yaw: 0.5 + 29 * .pi / 180,
                                       shift: SIMD2(0, 0), previousYaw: 0)
  // The gates before the review (RMS, the inlier share of all cells, the step) would accept it.
  check(off.rms <= ProductCaptureTurnLimits.maxRms && off.inlierShare >= ProductCaptureTurnLimits.minInlierShare, "the old gates pass 29° off: \(off)")
  check(!off.accepted && off.outlineShare < ProductCaptureTurnLimits.minOutlineShare, "29° off is rejected by its outline: \(off)")
  print("ottoman: true pose inliers \(String(format: "%.2f", truePose.inlierShare)) outline \(String(format: "%.2f", truePose.outlineShare)); 29° off inliers \(String(format: "%.2f", off.inlierShare)) outline \(String(format: "%.2f", off.outlineShare)) rms \(String(format: "%.4f", off.rms))")
  // A footprint that repeats every 180° (a cabinet 1.1 x 0.6 m, one height), turned 150° between alignments: within the
  // starts' window it fits at -30° as well as at 150°, so it is ambiguous (the AI's face decides), never flipped.
  let cabinet = { (yaw: Double) in
    productCaptureFloorPoints(flatTopPoints(centre: centre, width: 1.1, depth: 0.6, height: 0.8, yaw: yaw), floorY: 0, centre: centre, radius: 0.75)
  }
  var symmetric = ProductCaptureTurnTracker()
  _ = symmetric.still(cabinet(0), centre: centre)
  guard let flip = symmetric.still(cabinet(150 * .pi / 180), centre: centre) else { fatalError("FAIL: no cabinet result") }
  check(flip.ambiguous && !flip.accepted, "a 180°-symmetric footprint is ambiguous, not flipped: \(flip)")
  check(symmetric.yaw == 0 && symmetric.lost && symmetric.ambiguous, "the tracker keeps its turn and is lost, ambiguous")
  check(!first.ambiguous, "a refused (not ambiguous) step is lost, not ambiguous")
  check(productCaptureTurnRecord(flip, epoch: 0) == ProductCaptureTurnRecord(epoch: 0, unresolved: true), "no productYaw for an ambiguous still: unresolved")
  // Flow v3 review round 2 (finding 6): the epoch's reference is the first still the tracker could use. A still before it
  // (too few floor points: a hand in the mask, no depth) is unresolved; the next usable one is the reference (yaw 0).
  var late = ProductCaptureTurnTracker()
  let early = late.still(Array(cabinet(0).prefix(ProductCaptureTurnLimits.minPoints - 1)), centre: centre)
  check(early == nil && !late.hasReference, "too few points: no result, no reference")
  check(productCaptureTurnRecord(early, epoch: 5, pivot: centre).unresolved, "the still before the reference is unresolved")
  let lateReference = late.still(cabinet(0), centre: centre)
  let lateRecord = productCaptureTurnRecord(lateReference, epoch: 5, pivot: centre)
  check(late.hasReference && lateRecord.yaw == 0 && !lateRecord.unresolved && lateRecord.pivot == [centre.x, centre.y],
        "the first usable still is the reference: yaw 0 with its pivot")
  late.clear()
  let movedCentre = centre + SIMD2(0.12, -0.08)
  let movedPoints = cabinet(0).map { ProductCaptureFloorPoint(p: $0.p + movedCentre - centre, height: $0.height) }
  let moved = productCaptureTurnRecord(late.still(movedPoints, centre: movedCentre), epoch: 6, pivot: movedCentre)
  check(moved == ProductCaptureTurnRecord(epoch: 6, yaw: 0, shift: [0, 0], pivot: [movedCentre.x, movedCentre.y]),
        "a lock change clears the reference and captures the new centre")
  print("cabinet turned 150°: yaw \(String(format: "%.1f", flip.yaw * 180 / .pi))°, ambiguous \(flip.ambiguous)")
  // The same cabinet not turned at all (the vendor walks under "İkisi"): 0° and 180° fit alike, so it is ambiguous too
  // (a decision for the owner: see the phone doc's "Flow v3 review fixes").
  var walkedCabinet = ProductCaptureTurnTracker()
  _ = walkedCabinet.still(cabinet(0), centre: centre)
  let still = walkedCabinet.still(cabinet(0), centre: centre)
  check(still?.ambiguous == true && still?.accepted == false, "a static symmetric cabinet is ambiguous: \(String(describing: still))")
  // The armchair turned 150° in steps (70°, then 150°) is not ambiguous (above).
  // The face label the manifest keeps.
  check(productCaptureFrameLabel(face: "front", confidence: 0.82)?["faceConfidence"] as? Double == 0.82, "AI label")
  check(productCaptureFrameLabel(face: "left", confidence: nil)?["faceConfidence"] == nil, "phone label")
  check(productCaptureFrameLabel(face: "side", confidence: 0.9) == nil && productCaptureFrameLabel(face: "top", confidence: 1.2) == nil
    && productCaptureFrameLabel(face: "top", confidence: .nan) == nil, "label refusals")
  // OC-12 §23 P1.7: the bottom is a manifest face (the server's reader takes it since 3d4ef84d).
  check(productCaptureFrameLabel(face: "bottom", confidence: 0.9)?["face"] as? String == "bottom", "a bottom label")
}

// MARK: - OC-12 §23 P1b: the quarter turn's prior, the centroid start and the ±90° rivals (synthetic footprints)

do {
  let centre = SIMD2(0.2, -1.3)
  typealias Region = (lo: SIMD2<Double>, hi: SIMD2<Double>, height: Double)
  // A top-view footprint on a 1 cm grid (product frame x right, z front), turned by `yaw` about the pivot and shifted; a
  // later region over an earlier one wins its cells (the floor points keep a cell's highest point).
  let footprint = { (regions: [Region], yaw: Double, shift: SIMD2<Double>) -> [ProductCaptureFloorPoint] in
    var points: [SIMD3<Double>] = []
    for region in regions {
      var x = region.lo.x
      while x <= region.hi.x + 1e-9 {
        var z = region.lo.y
        while z <= region.hi.y + 1e-9 {
          let flat = productCaptureTurnRotate(SIMD2(x, z), yaw) + centre + shift
          points.append(SIMD3(flat.x, region.height, flat.y))
          z += 0.01
        }
        x += 0.01
      }
    }
    return productCaptureFloorPoints(points, floorY: 0, centre: centre + shift, radius: 0.6)
  }
  let degree = Double.pi / 180
  // Test 5's chair: a near-square seat (48 x 50 cm, 45 cm high) and its back (4 cm deep, 101 cm high) at the rear. The front
  // still (the reference) sees both; a side view shares only the seat cells with it (§2.1).
  let seat: Region = (SIMD2(-0.24, -0.25), SIMD2(0.24, 0.25), 0.45)
  let back: Region = (SIMD2(-0.24, -0.25), SIMD2(0.24, -0.21), 1.01)
  let chairReference = footprint([seat, back], 0, SIMD2(0, 0))
  let sideView = footprint([seat], 90 * degree, SIMD2(0, 0))
  // Without a prior the 90° turn is never accepted: its 0° alias fits (it is the answer, or the ±90° rival of the truth).
  var unaided = ProductCaptureTurnTracker()
  _ = unaided.still(chairReference, centre: centre)
  let referenceCells = unaided.reference.points.count
  guard let blind = unaided.still(sideView, centre: centre) else { fatalError("FAIL: no chair result") }
  print("P1b chair 90° without a prior: yaw \(String(format: "%.1f", blind.yaw / degree))°, accepted \(blind.accepted), ambiguous \(blind.ambiguous), inliers \(String(format: "%.2f", blind.inlierShare)), outline \(String(format: "%.2f", blind.outlineShare))")
  check(!blind.accepted, "P1b: the near-square chair turned 90° is not accepted without a prior: \(blind)")
  check(unaided.reference.points.count == referenceCells && unaided.yaw == 0, "P1b: a refused alignment leaves the reference and the yaw")
  let alias = productCaptureTurnEvaluate(reference: unaided.reference, points: sideView, centre: centre, yaw: 0, shift: SIMD2(0, 0), previousYaw: 0)
  print("P1b chair 0° alias: inliers \(String(format: "%.2f", alias.inlierShare)), outline \(String(format: "%.2f", alias.outlineShare)), passes the gates \(alias.accepted)")
  // With the prior (the vendor's "Çevirdim" after "çeyrek tur sağa": +90°) the truth is accepted and the alias is refused.
  var aided = ProductCaptureTurnTracker()
  _ = aided.still(chairReference, centre: centre)
  check(aided.turned(by: 90 * degree, replace: false) && near(aided.expectedYaw!, 90 * degree), "P1b: the tap sets the expected yaw")
  guard let truth = aided.still(sideView, centre: centre) else { fatalError("FAIL: no aided chair result") }
  print("P1b chair 90° with the prior: yaw \(String(format: "%.1f", truth.yaw / degree))°, accepted \(truth.accepted), inliers \(String(format: "%.2f", truth.inlierShare)), outline \(String(format: "%.2f", truth.outlineShare))")
  check(truth.accepted && !truth.ambiguous && abs(productCaptureWrap(truth.yaw - 90 * degree)) <= 3 * degree, "P1b: the truth is accepted with the prior: \(truth)")
  // The same side view with the back's top edge in it (seen from 25° above): with the prior the truth again.
  var aidedBack = ProductCaptureTurnTracker()
  _ = aidedBack.still(chairReference, centre: centre)
  aidedBack.turned(by: 90 * degree, replace: false)
  let withBack = aidedBack.still(footprint([seat, back], 90 * degree, SIMD2(0, 0)), centre: centre)
  print("P1b chair 90° (seat and back) with the prior: \(String(describing: withBack))")
  check(withBack?.accepted == true && abs(productCaptureWrap(withBack!.yaw - 90 * degree)) <= 3 * degree, "P1b: seat and back, with the prior: \(String(describing: withBack))")
  let aliasWithPrior = productCaptureTurnEvaluate(reference: unaided.reference, points: sideView, centre: centre, yaw: 0, shift: SIMD2(0, 0),
                                                  previousYaw: 0, expectedYaw: 90 * degree)
  check(!aliasWithPrior.accepted, "P1b: the 0° alias is refused with the prior: \(aliasWithPrior)")
  // A chip ("Ne kadar çevirdin?" → "Çevirmedim") resets the expected yaw from the tap's base and restores the reference.
  var corrected = ProductCaptureTurnTracker()
  _ = corrected.still(chairReference, centre: centre)
  let cells = corrected.reference.points.count
  corrected.turned(by: -90 * degree, replace: false)
  _ = corrected.still(footprint([seat, back], -90 * degree, SIMD2(0, 0)), centre: centre)
  corrected.turned(by: 0, replace: true)
  check(near(corrected.expectedYaw!, 0) && corrected.reference.points.count == cells, "P1b: a chip resets the expected yaw and the reference")
  // Native Code Review I5: the vendor turned the seat half a turn but tapped a quarter one (+90°). Its quarter alias lies in
  // the window and passes the gates; the half-turn rival (the seat repeats about its own centre) fits as well, so the
  // alignment is ambiguous, not accepted, and leaves the reference and the yaw.
  var wrongTap = ProductCaptureTurnTracker()
  _ = wrongTap.still(chairReference, centre: centre)
  let wrongCells = wrongTap.reference.points.count
  wrongTap.turned(by: 90 * degree, replace: false)
  guard let wrongResult = wrongTap.still(footprint([seat], 180 * degree, SIMD2(0, 0)), centre: centre) else { fatalError("FAIL: no wrong-tap result") }
  let windowAlias = productCaptureTurnEvaluate(reference: ProductCaptureTurnReference(chairReference), points: footprint([seat], 180 * degree, SIMD2(0, 0)),
                                               centre: centre, yaw: wrongResult.yaw, shift: wrongResult.shift, previousYaw: 0, expectedYaw: 90 * degree)
  print("I5 seat turned 180° tapped 90°: yaw \(String(format: "%.1f", wrongResult.yaw / degree))°, accepted \(wrongResult.accepted), ambiguous \(wrongResult.ambiguous), the alias alone passes \(windowAlias.accepted)")
  check(windowAlias.accepted && abs(productCaptureWrap(wrongResult.yaw - 90 * degree)) <= ProductCaptureTurnLimits.priorWindow,
        "I5: the quarter alias inside the window passes the gates on its own: \(windowAlias)")
  check(wrongResult.ambiguous && !wrongResult.accepted, "I5: a half turn tapped as a quarter is ambiguous, not accepted: \(wrongResult)")
  check(wrongTap.reference.points.count == wrongCells && wrongTap.yaw == 0 && wrongTap.lost, "I5: the ambiguous alignment leaves the reference and the yaw")

  // Native Code Review I1: a chip voids what was accepted under the wrong prior. A +90° tap and a still accepted at about
  // +92°, then the chip "half turn" (180°) with no still after it: the yaw (and the box in use) is the corrected 180°, the
  // shift and the reference are the tap's, and the next +90° tap adds to 180° (-90°), not to the 92° the chip voided.
  var chipped = ProductCaptureTurnTracker()
  _ = chipped.still(chairReference, centre: centre)
  let chippedCells = chipped.reference.points.count
  chipped.turned(by: 90 * degree, replace: false)
  guard let ninetyTwo = chipped.still(footprint([seat, back], 92 * degree, SIMD2(0, 0)), centre: centre) else { fatalError("FAIL: no 92° result") }
  print("I1 chair 92° under the +90° tap: yaw \(String(format: "%.1f", ninetyTwo.yaw / degree))°, accepted \(ninetyTwo.accepted)")
  check(ninetyTwo.accepted && abs(productCaptureWrap(ninetyTwo.yaw - 92 * degree)) <= 3 * degree && chipped.reference.points.count > chippedCells,
        "I1: the still is accepted at about +92° and joins the reference: \(ninetyTwo)")
  check(chipped.turned(by: .pi, replace: true), "I1: the chip is taken")
  check(near(abs(chipped.expectedYaw!), .pi) && near(abs(chipped.yaw), .pi) && chipped.shift == SIMD2(0, 0) && !chipped.lost
        && chipped.reference.points.count == chippedCells, "I1: the chip sets the yaw to 180° and restores the tap's shift and reference: \(chipped.yaw)")
  let chippedBox = productCaptureTurnedBox(ProductCaptureBox(centre: [centre.x, 0.45, centre.y], size: ProductCaptureSize(width: 0.48, depth: 0.5, height: 0.9), yaw: 0, floorY: 0),
                                           yaw: chipped.yaw, shift: chipped.shift)
  check(near(abs(chippedBox.yaw), .pi), "I1: the box in use follows the corrected yaw: \(chippedBox.yaw)")
  chipped.turned(by: 90 * degree, replace: false)
  print("I1 next tap after the chip: expected \(String(format: "%.1f", chipped.expectedYaw! / degree))°")
  check(near(chipped.expectedYaw!, -90 * degree, 1e-9), "I1: the next tap's base is the corrected 180°, not 92°: \(chipped.expectedYaw! / degree)°")
  // Two taps with nothing accepted between them add up (-90° then -90°: a half turn).
  var twice = ProductCaptureTurnTracker()
  _ = twice.still(chairReference, centre: centre)
  twice.turned(by: -90 * degree, replace: false); twice.turned(by: -90 * degree, replace: false)
  check(near(abs(twice.expectedYaw!), .pi), "P1b: two quarter turns make a half turn: \(twice.expectedYaw!)")
  var empty = ProductCaptureTurnTracker()
  check(!empty.turned(by: 1, replace: false) && empty.expectedYaw == nil, "P1b: no tap before a reference")

  // A turned product that moved 8-19 cm (test 5's chair did) is accepted from the centroid-matched start.
  let radius = 0.6 * 0.8 + 0.15
  let armchair = { (yaw: Double, shift: SIMD2<Double>, seed: UInt64) in
    productCaptureFloorPoints(turnedArmchairPoints(yaw: yaw, shift: shift, centre: centre, seed: seed), floorY: 0, centre: centre + shift, radius: radius)
  }
  for (name, yaw, shift) in [("8 cm", 40 * degree, SIMD2(0.08, 0.0)), ("19 cm", -35 * degree, SIMD2(0.12, -0.147))] {
    var moved = ProductCaptureTurnTracker()
    _ = moved.still(armchair(0, SIMD2(0, 0), 21), centre: centre)
    guard let result = moved.still(armchair(yaw, shift, 22), centre: centre) else { check(false, "P1b: no result for \(name)"); continue }
    print("P1b moved \(name): yaw \(String(format: "%.1f", result.yaw / degree))° (truth \(String(format: "%.0f", yaw / degree))°), shift \(result.shift), accepted \(result.accepted)")
    check(result.accepted && abs(productCaptureWrap(result.yaw - yaw)) <= 3 * degree && simd_length(result.shift - shift) <= 0.02,
          "P1b: a turn with a \(name) shift is accepted from the centroid start: \(result)")
    let start = productCaptureTurnCentroidShift(armchair(yaw, shift, 22), reference: moved.reference, centre: centre, yaw: yaw)
    check(simd_length(start - shift) <= 0.1, "P1b: the centroid start is near the shift (\(name)): \(start)")
  }

  // A quarter-turn rival without a prior: a square seat with posts at three corners (front right, rear right, rear left);
  // the still sees the seat and the two right posts. It fits at 0° (the truth) and a quarter turn away ({FR, RR} onto
  // {RR, RL}), never half a turn (onto {RL, FL}): only the ±90° test makes it ambiguous.
  let square: Region = (SIMD2(-0.25, -0.25), SIMD2(0.25, 0.25), 0.45)
  let post = { (x: Double, z: Double) -> Region in (SIMD2(x - 0.1, z - 0.1), SIMD2(x + 0.1, z + 0.1), 1.0) }
  let (fr, rr, rl) = (post(0.15, 0.15), post(0.15, -0.15), post(-0.15, -0.15))
  let postsReference = footprint([square, fr, rr, rl], 0, SIMD2(0, 0))
  let twoPosts = footprint([square, fr, rr], 0, SIMD2(0, 0))
  var rivalled = ProductCaptureTurnTracker()
  _ = rivalled.still(postsReference, centre: centre)
  guard let quarterRival = rivalled.still(twoPosts, centre: centre) else { fatalError("FAIL: no posts result") }
  let postsRef = ProductCaptureTurnReference(postsReference)
  let atTruth = productCaptureTurnEvaluate(reference: postsRef, points: twoPosts, centre: centre, yaw: 0, shift: SIMD2(0, 0), previousYaw: 0)
  let fits = [90.0, -90, 180].map { d -> Bool in
    let alt = productCaptureTurnEvaluate(reference: postsRef, points: twoPosts, centre: centre, yaw: d * degree, shift: SIMD2(0, 0), previousYaw: d * degree)
    return alt.accepted && alt.inlierShare >= atTruth.inlierShare - ProductCaptureTurnLimits.ambiguityMargin
      && alt.outlineShare >= atTruth.outlineShare - ProductCaptureTurnLimits.ambiguityMargin
  }
  print("P1b posts: yaw \(String(format: "%.1f", quarterRival.yaw / degree))°, ambiguous \(quarterRival.ambiguous); +90 fits \(fits[0]), -90 fits \(fits[1]), 180 fits \(fits[2])")
  check((fits[0] || fits[1]) && !fits[2], "P1b: the posts fit a quarter turn away, never half a turn: \(fits)")
  check(quarterRival.ambiguous && !quarterRival.accepted, "P1b: the ±90° rival marks the alignment ambiguous without a prior: \(quarterRival)")
  check(rivalled.reference.points.count == postsRef.points.count && rivalled.yaw == 0 && rivalled.lost, "P1b: an ambiguous alignment leaves the reference")
}

// MARK: - Owner follow-up (2026-11-28) A: the atomic append (the manifest is the one commit point)

// Cancelling or a crash during an append never damages the finished capture: every file is written atomically (a temporary
// file renamed over the old one, none left behind), the manifest is serialised before anything is written, the append's new
// stills are referenced only by the new manifest, the finished capture's map is replaced only after it, and the draft goes
// only after it.
do {
  let tmp = ProcessInfo.processInfo.environment["TMPDIR"] ?? ""
  check(!tmp.isEmpty, "TMPDIR is required for the atomic append check (run it through run-host-tests.sh)")
  let root = URL(fileURLWithPath: tmp, isDirectory: true).appendingPathComponent("product-atomic-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let store = ProductDepthCaptureStore(root: root)
  let owner = "vendor-user-1", id = "7b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b", fresh = "8b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b"
  let options: [String: Any] = ["templateId": "four_leg_chair", "againstWall": false, "bottomVisible": false,
                                "declared": ["width": 0.45, "depth": 0.5, "height": 0.9], "declaredUnseen": ["bottom"]]
  guard let header = ProductCaptureHeader.fromOptions(options, captureId: id, createdAt: Date(timeIntervalSince1970: 0), deviceModel: "iPhone15,3")
  else { fatalError("FAIL: atomic header") }
  let pose: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  func still(_ index: Int, segment: Int) -> [String: Any] {
    let record = ProductCaptureFrameRecord(index: index, segment: segment, role: "view", target: index == 0 ? "front" : "manual", part: nil,
      imageWidth: 8, imageHeight: 6, highResolution: true,
      depth: ProductCaptureDepthRecord(width: 2, height: 2, intrinsics: [1, 1, 1, 1], transform: pose, timestamp: Double(index), hasConfidence: true),
      maskWidth: nil, maskHeight: nil, intrinsics: [1, 1, 1, 1], transform: pose, light: nil, exposure: nil, sharpness: 1, timestamp: Double(index), auto: true)
    check(record.isValid, "atomic frame \(index) valid: \(record.invalidReason ?? "")")
    return record.json
  }
  // The full listing (dotfiles included: `contentsOfDirectory(atPath:)` hides nothing) and every file's bytes.
  func names(_ folder: URL) -> [String] { ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []).sorted() }
  func bytes(_ folder: URL) -> [String: Data] {
    Dictionary(uniqueKeysWithValues: names(folder).map { ($0, (try? Data(contentsOf: folder.appendingPathComponent($0))) ?? Data()) })
  }
  func storeError(_ body: () throws -> Void) -> ProductDepthStoreError? {
    do { try body(); return nil } catch { return error as? ProductDepthStoreError }
  }
  let stems = ["000", "001", "002"]
  let finishedNames = (stems.flatMap { ["\($0).conf", "\($0).depth", "\($0).jpg"] } + ["manifest.json", "world.map"]).sorted()
  let sessionNames = ["003.conf", "003.depth", "003.jpg", "003.mask", "draft.json"]

  // The finished capture: three stills, its draft, then the finish (map, manifest, the draft goes).
  let folder = try store.create(owner, captureId: id)
  for i in 0..<3 { try ProductDepthCaptureStore.writeFrame(in: folder, index: i, jpeg: Data([UInt8(i)]), depth: [1, 1, 1, 1], confidence: [2, 2, 2, 2], mask: nil) }
  let old = (0..<3).map { still($0, segment: 0) }
  guard let oldDraft = productCaptureDraft(header, frames: old, segments: 1), let oldManifest = productCaptureManifest(header, frames: old)
  else { fatalError("FAIL: atomic draft/manifest") }
  try ProductDepthCaptureStore.writeDraft(in: folder, oldDraft)
  try ProductDepthCaptureStore.writeFinished(in: folder, manifest: oldManifest, worldMap: Data([5, 4, 3]))
  store.release(folder, discard: false)
  // (c) no temporary file is left after the writes: exactly the stills, the manifest and the map.
  check(names(folder) == finishedNames, "(c) after the finish, no leftover file: \(names(folder))")
  let finished = bytes(folder)
  let listedBefore = try store.listFiles(owner, captureId: id).map { $0["name"]! }
  check(listedBefore == ["000.conf", "000.depth", "001.conf", "001.depth", "002.conf", "002.depth"], "listed before \(listedBefore)")
  let manifestBefore = try store.readManifest(owner, captureId: id)

  // An append session: one new still (index 3, the next session) and its rewritten draft, as the host writes them.
  _ = try store.prepareAppend(owner, captureId: id)
  let session = try store.reopen(owner, captureId: id)
  guard let resumed = productCaptureResume(session.draft), resumed.header.append else { fatalError("FAIL: atomic append resume") }
  try ProductDepthCaptureStore.writeFrame(in: session.folder, index: 3, jpeg: Data([9]), depth: [9, 9, 9, 9], confidence: [2, 2, 2, 2], mask: [255])
  let appended = resumed.frames + [still(3, segment: resumed.segments)]
  guard let appendDraft = productCaptureDraft(resumed.header, frames: appended, segments: resumed.segments + 1),
    let newManifest = productCaptureManifest(resumed.header, frames: appended) else { fatalError("FAIL: atomic append draft/manifest") }
  try ProductDepthCaptureStore.writeDraft(in: session.folder, appendDraft)
  // A pause or the app leaving the foreground in an append session writes no map: the finished capture's stays.
  try ProductDepthCaptureStore.writeSessionWorldMap(in: session.folder, Data([7, 7]), append: true)
  check(ProductDepthCaptureStore.readWorldMap(in: session.folder) == Data([5, 4, 3]), "an append session's pause keeps the finished map")
  let sessionState = bytes(session.folder)
  func unchanged(_ what: String) {
    check(names(session.folder) == (finishedNames + sessionNames).sorted(), "(c) \(what): no leftover file \(names(session.folder))")
    check(finishedNames.allSatisfy { bytes(session.folder)[$0] == finished[$0] }, "\(what): the finished capture is byte-identical")
    check(bytes(session.folder) == sessionState, "\(what): the session's stills and draft are as they were (still resumable)")
  }
  // (a) a finish whose manifest does not serialise (NaN): INVALID_ARGUMENT, nothing is written, not even the map.
  var broken = newManifest
  broken["notJSON"] = Double.nan
  check(storeError { try ProductDepthCaptureStore.writeFinished(in: session.folder, manifest: broken, worldMap: Data([6, 6, 6])) } == .invalidArgument,
        "(a) an unserialisable manifest throws INVALID_ARGUMENT")
  unchanged("(a) unserialisable")
  // (a) a finish whose manifest cannot be written (a read-only folder): STORAGE_FAILED, the earlier manifest and map stay.
  try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: session.folder.path)
  let unwritable = storeError { try ProductDepthCaptureStore.writeFinished(in: session.folder, manifest: newManifest, worldMap: Data([6, 6, 6])) }
  try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: session.folder.path)
  check(unwritable == .storage, "(a) an unwritable manifest throws STORAGE_FAILED: \(String(describing: unwritable))")
  unchanged("(a) unwritable")
  // (a) only the manifest cannot be replaced (an immutable manifest.json; the folder and world.map stay writable): the
  // append's finish fails before the map, so the finished capture's map is not replaced either.
  let manifestPath = session.folder.appendingPathComponent("manifest.json").path
  try FileManager.default.setAttributes([.immutable: true], ofItemAtPath: manifestPath)
  let locked = storeError { try ProductDepthCaptureStore.writeFinished(in: session.folder, manifest: newManifest, worldMap: Data([6, 6, 6])) }
  try FileManager.default.setAttributes([.immutable: false], ofItemAtPath: manifestPath)
  check(locked == .storage, "(a) a manifest that cannot be replaced throws STORAGE_FAILED: \(String(describing: locked))")
  unchanged("(a) manifest not replaceable")
  // (b) the crash between the new stills and the manifest: the process ends (the host's hold goes with it). The finished
  // capture reads exactly as before: listed as finished with its 3 stills, the same manifest, and the orphan still 003
  // is never listed for the skeleton route (nothing references it).
  store.release(session.folder, discard: false)
  check(try store.list(owner).contains { $0["captureId"] as? String == id && $0["status"] as? String == "finished" && $0["frameCount"] as? Int == 3 },
        "(b) still listed as finished with its 3 stills")
  check(try store.readManifest(owner, captureId: id) == manifestBefore, "(b) the manifest reads as before")
  check(try store.listFiles(owner, captureId: id).map { $0["name"]! } == listedBefore, "(b) the orphan still is not listed")
  // ...then "Vazgeç" (discardAppend): the folder is the finished capture again, byte for byte.
  ProductDepthCaptureStore.discardAppend(in: folder)
  check(names(folder) == finishedNames && bytes(folder) == finished, "(b) after discardAppend the finished capture is byte-identical: \(names(folder))")

  // The append that finishes: the new manifest, then the map is replaced, then the draft goes; no leftover file.
  _ = try store.prepareAppend(owner, captureId: id)
  let again = try store.reopen(owner, captureId: id)
  try ProductDepthCaptureStore.writeFrame(in: again.folder, index: 3, jpeg: Data([9]), depth: [9, 9, 9, 9], confidence: [2, 2, 2, 2], mask: [255])
  try ProductDepthCaptureStore.writeDraft(in: again.folder, appendDraft)
  try ProductDepthCaptureStore.writeFinished(in: again.folder, manifest: newManifest, worldMap: Data([6, 6, 6]))
  store.release(again.folder, discard: false)
  check(names(folder) == (finishedNames + ["003.conf", "003.depth", "003.jpg", "003.mask"]).sorted(), "(c) after the append's finish: \(names(folder))")
  check(ProductDepthCaptureStore.readWorldMap(in: folder) == Data([6, 6, 6]), "the append's finish replaced the map after the manifest")
  check(try store.listFiles(owner, captureId: id).map { $0["name"]! } == listedBefore + ["003.conf", "003.depth"], "the new still is listed once committed")
  check(stems.allSatisfy { bytes(folder)["\($0).jpg"] == finished["\($0).jpg"] && bytes(folder)["\($0).depth"] == finished["\($0).depth"] },
        "the earlier stills are untouched")

  // A first finish whose manifest does not serialise writes nothing either (not the map); the draft stays.
  let freshFolder = try store.create(owner, captureId: fresh)
  try ProductDepthCaptureStore.writeFrame(in: freshFolder, index: 0, jpeg: Data([1]), depth: [1, 1, 1, 1], confidence: [2, 2, 2, 2], mask: nil)
  try ProductDepthCaptureStore.writeDraft(in: freshFolder, oldDraft)
  check(storeError { try ProductDepthCaptureStore.writeFinished(in: freshFolder, manifest: ["notJSON": Double.nan], worldMap: Data([1])) } == .invalidArgument,
        "a first finish with an unserialisable manifest throws")
  check(names(freshFolder) == ["000.conf", "000.depth", "000.jpg", "draft.json"], "nothing written, the draft stays: \(names(freshFolder))")
  // Outside an append the session map is written as before (a paused capture resumes relocalising to it).
  try ProductDepthCaptureStore.writeSessionWorldMap(in: freshFolder, Data([4]), append: false)
  check(ProductDepthCaptureStore.readWorldMap(in: freshFolder) == Data([4]) && names(freshFolder).count == 5, "a plain pause writes its map")
  store.release(freshFolder, discard: false)
} catch {
  check(false, "atomic append test threw \(error)")
}

// MARK: - OC-12 wave 1 Code Review (M2): stale frame files after a crashed append

// A crashed append leaves 003.depth, 003.conf and 003.mask unreferenced; the next append's still 3 has none of them. The
// write removes them, and listFiles names only what the manifest's frames name (`depth.file`, `confidence.file`).
do {
  let tmp = ProcessInfo.processInfo.environment["TMPDIR"] ?? ""
  check(!tmp.isEmpty, "TMPDIR is required for the stale files check (run it through run-host-tests.sh)")
  let root = URL(fileURLWithPath: tmp, isDirectory: true).appendingPathComponent("product-stale-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let store = ProductDepthCaptureStore(root: root)
  let owner = "vendor-user-1", id = "9b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b"
  let options: [String: Any] = ["templateId": "four_leg_chair", "againstWall": false, "bottomVisible": false,
                                "declared": ["width": 0.45, "depth": 0.5, "height": 0.9], "declaredUnseen": ["bottom"]]
  guard let header = ProductCaptureHeader.fromOptions(options, captureId: id, createdAt: Date(timeIntervalSince1970: 0), deviceModel: "iPhone15,3")
  else { fatalError("FAIL: stale header") }
  let pose: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  func still(_ index: Int, depth: Bool, confidence: Bool) -> [String: Any] {
    ProductCaptureFrameRecord(index: index, segment: 0, role: "view", target: index == 0 ? "front" : "manual", part: nil, imageWidth: 8,
      imageHeight: 6, highResolution: true,
      depth: depth ? ProductCaptureDepthRecord(width: 2, height: 2, intrinsics: [1, 1, 1, 1], transform: pose, timestamp: Double(index),
                                               hasConfidence: confidence) : nil,
      maskWidth: nil, maskHeight: nil, intrinsics: [1, 1, 1, 1], transform: pose, light: nil, exposure: nil, sharpness: 1, timestamp: Double(index), auto: true).json
  }
  func names(_ folder: URL) -> [String] { ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []).sorted() }
  let folder = try store.create(owner, captureId: id)
  for i in 0..<3 { try ProductDepthCaptureStore.writeFrame(in: folder, index: i, jpeg: Data([UInt8(i)]), depth: [1, 1, 1, 1], confidence: [2, 2, 2, 2], mask: nil) }
  // The crashed append's still 3: depth, confidence and a mask, never in a manifest.
  try ProductDepthCaptureStore.writeFrame(in: folder, index: 3, jpeg: Data([9]), depth: [9, 9, 9, 9], confidence: [2, 2, 2, 2], mask: [255])
  check(names(folder).filter { $0.hasPrefix("003.") } == ["003.conf", "003.depth", "003.jpg", "003.mask"], "the crashed still's files")
  // The later still 3 without depth, confidence or a mask: only its JPEG is left at that index.
  try ProductDepthCaptureStore.writeFrame(in: folder, index: 3, jpeg: Data([7]), depth: nil, confidence: nil, mask: nil)
  check(names(folder).filter { $0.hasPrefix("003.") } == ["003.jpg"], "writeFrame removes the stale depth, conf and mask: \(names(folder))")
  // Depth without confidence removes only a stale conf; a mask is written again.
  try ProductDepthCaptureStore.writeFrame(in: folder, index: 2, jpeg: Data([6]), depth: [6, 6, 6, 6], confidence: nil, mask: [255])
  check(names(folder).filter { $0.hasPrefix("002.") } == ["002.depth", "002.jpg", "002.mask"], "depth without confidence: no stale conf \(names(folder))")
  try ProductDepthCaptureStore.writeFrame(in: folder, index: 2, jpeg: Data([6]), depth: [6, 6, 6, 6], confidence: nil, mask: nil)
  check(names(folder).filter { $0.hasPrefix("002.") } == ["002.depth", "002.jpg"], "a still without a mask removes the stale mask \(names(folder))")
  // A file nobody names (another crash's leftover written straight to disk) is never listed.
  try Data([1, 2, 3, 4]).write(to: folder.appendingPathComponent("001.conf"))
  try Data([1, 2, 3, 4]).write(to: folder.appendingPathComponent("003.depth"))
  try Data([1, 2, 3, 4]).write(to: folder.appendingPathComponent("003.conf"))
  let frames = [still(0, depth: true, confidence: true), still(1, depth: true, confidence: false), still(2, depth: true, confidence: false),
                still(3, depth: false, confidence: false)]
  guard let manifest = productCaptureManifest(header, frames: frames) else { fatalError("FAIL: stale manifest") }
  try ProductDepthCaptureStore.writeFinished(in: folder, manifest: manifest, worldMap: nil)
  store.release(folder, discard: false)
  let listed = try store.listFiles(owner, captureId: id).map { $0["name"]! }
  check(listed == ["000.conf", "000.depth", "001.depth", "002.depth"], "listFiles lists only the manifest's depth.file and confidence.file: \(listed)")
  // A named file that is missing is skipped, not listed.
  try FileManager.default.removeItem(at: folder.appendingPathComponent("001.depth"))
  check(try store.listFiles(owner, captureId: id).map { $0["name"]! } == ["000.conf", "000.depth", "002.depth"], "a missing named file is skipped")
} catch {
  check(false, "stale files test threw \(error)")
}

// MARK: - Owner follow-up (2026-11-28) B: bands that must NOT win the widest-band rule

// Fixtures with the product frame pinned (yaw 0, the viewer on +z, so width is world x and depth world z, never swapped),
// floor at 0. The base: a dense column 0.30 x 0.30 m from 0.10 to 0.80 m and a seat edge 0.46 m wide at 0.395-0.435 m (4
// rows, the widest real band pair; wave 1 Code Review: the seat's top row moved from 0.4425 to 0.3975 so it spans the bands
// 0.35-0.40 and 0.40-0.45, as the band-pair rule needs, with as many points as before, so every width line below is the pair's lower band, 0.375, where it was 0.425). Each case adds points that the
// rule must ignore; size, centre and line heights are checked each time.
do {
  let viewer = SIMD3<Double>(0, 1.0, 3.0)
  /// The outline of a rectangle (x0...x1, z0...z1) at height y, on a 1 cm grid.
  func ring(x0: Double, x1: Double, z0: Double, z1: Double, y: Double, step: Double = 0.01) -> [SIMD3<Double>] {
    var out: [SIMD3<Double>] = []
    let nx = Int(((x1 - x0) / step).rounded()), nz = Int(((z1 - z0) / step).rounded())
    for i in 0...nx { let x = x0 + Double(i) * step; out.append(SIMD3(x, y, z0)); out.append(SIMD3(x, y, z1)) }
    for j in 1..<nz { let z = z0 + Double(j) * step; out.append(SIMD3(x0, y, z)); out.append(SIMD3(x1, y, z)) }
    return out
  }
  /// Rows every 5 mm from `from` (rows in the middle of their half-centimetre, so none sits on a band edge).
  func rows(_ from: Double, _ to: Double) -> [Double] { stride(from: from + 0.0025, to: to, by: 0.005).map { $0 } }
  let column = rows(0.10, 0.80).flatMap { ring(x0: -0.15, x1: 0.15, z0: -0.15, z1: 0.15, y: $0) }
  let seat = [0.3975, 0.4125, 0.4225, 0.4325].flatMap { ring(x0: -0.23, x1: 0.23, z0: -0.15, z1: 0.15, y: $0) }
  let base = column + seat
  func measure(_ points: [SIMD3<Double>], _ name: String) -> (box: ProductCaptureBox, lines: ProductCaptureBandHeights) {
    guard let m = productCaptureMeasuredBox(points: points, floorY: 0, viewer: viewer, previousYaw: nil) else { fatalError("FAIL: \(name) box") }
    print("B \(name): \(points.count) points, size \(m.box.size), centre \(m.box.centre), yaw \(m.box.yaw), lines \(m.lines)")
    check(near(m.box.yaw, 0, 1e-9), "\(name): yaw pinned at 0 \(m.box.yaw)")
    return m
  }
  func pooledWidth(_ points: [SIMD3<Double>]) -> Double {
    let xs = points.filter { $0.y > 0.01 }.map { $0.x }.sorted()
    return productCapturePercentile(xs, 0.98)! - productCapturePercentile(xs, 0.02)!
  }
  let b = measure(base, "base")
  check(pooledWidth(base) < 0.31, "the base's pooled width is the column's \(pooledWidth(base))")
  check(near(b.box.size.width, 0.46, 1e-6) && near(b.box.centre[0], 0, 1e-6) && near(b.lines.width, 0.375, 1e-9), "base: width from the seat band \(b)")
  check(near(b.box.size.depth, 0.30, 1e-6) && near(b.box.centre[2], 0, 1e-6) && near(b.lines.depth, 0, 1e-9), "base: depth pooled, on the floor \(b)")
  check(near(b.box.size.height, 0.79, 0.01) && near(b.box.centre[1], b.box.size.height / 2, 1e-9), "base: height \(b.box.size.height)")

  // 1. A stray sparse band pair (a reflection, a hand) at 0.825 and 0.875 m, 1.2 m wide: each band fewer points than
  // max(30, 3 % of the points). (Wave 1 Code Review: two bands, so the threshold,
  // not the pair rule, is what keeps it out; 100 points each where it was one band of 200, so the pooled tails stay.)
  let need = { (n: Int) in max(ProductCaptureMathLimits.minBandPoints, Int((ProductCaptureMathLimits.minBandShare * Double(n)).rounded(.up))) }
  let stray = [0.825, 0.875].flatMap { y in (0..<100).map { SIMD3(-0.60 + Double($0) * 1.2 / 99, y, 0.0) } }
  check(stray.count / 2 >= 30 && stray.count / 2 < need(base.count + stray.count), "the stray bands are sparse: \(stray.count / 2) < \(need(base.count + stray.count))")
  let s = measure(base + stray, "stray sparse band")
  check(near(s.box.size.width, 0.46, 1e-6) && near(s.box.centre[0], 0, 1e-6) && near(s.lines.width, 0.375, 1e-9), "1: the stray band does not win \(s)")
  check(near(s.box.size.depth, 0.30, 1e-6) && near(s.box.centre[2], 0, 1e-6) && near(s.lines.depth, 0, 1e-9), "1: depth as the base \(s)")
  check(near(s.box.size.height, b.box.size.height, 0.006), "1: the stray band does not raise the height \(s.box.size.height)")
  // The fixture would break the rule without the threshold: the same bands with enough points win (1.2 m, the line at the
  // lower band's middle, 0.825 m; wave 1 Code Review: it was one band at 0.875).
  let dense = [0.825, 0.875].flatMap { y in (0..<700).map { SIMD3(-0.60 + Double($0) * 1.2 / 699, y, 0.0) } }
  check(dense.count / 2 >= need(base.count + dense.count), "the dense copy holds enough points")
  let d = measure(base + dense, "the same band dense")
  check(d.box.size.width > 1.1 && near(d.lines.width, 0.825, 1e-9), "the dense copy wins: the sparse threshold is what keeps case 1 out \(d)")

  // 2. A band below 0.10 m (a foot, a castor, the floor's edge) wider than the body: a 1.0 m ring at 5 cm, dense enough to
  // count as a band were it higher, few enough not to reach the pooled 2 %/98 % tails.
  let feet = ring(x0: -0.50, x1: 0.50, z0: -0.15, z1: 0.15, y: 0.05, step: 0.004)
  check(feet.count >= need(base.count + feet.count), "the low ring is dense: \(feet.count)")
  let f = measure(base + feet, "low band")
  check(near(f.box.size.width, 0.46, 1e-6) && near(f.box.centre[0], 0, 1e-6) && near(f.lines.width, 0.375, 1e-9), "2: the low band does not win \(f)")
  check(near(f.box.size.depth, 0.30, 1e-6) && near(f.box.centre[2], 0, 1e-6) && near(f.lines.depth, 0, 1e-9), "2: depth as the base \(f)")
  check(near(f.box.size.height, b.box.size.height, 0.006), "2: height as the base \(f.box.size.height)")
  // The same ring at 0.1125 m (the first band) and 0.1625 m (the second; wave 1 Code Review: a pair, where it was one band)
  // would win: the 0.10 m start is what keeps case 2 out.
  let raised = measure(base + [0.1125, 0.1625].flatMap { y in feet.map { SIMD3($0.x, y, $0.z) } }, "the low band raised")
  check(raised.box.size.width > 0.9 && near(raised.lines.width, 0.125, 1e-9), "raised to the first band it wins \(raised)")

  // 3. Bands narrower than the pooled extent, off centre: a lower slab at x -0.30...0.10 (0.10-0.45 m) and an upper one at
  // x -0.10...0.30 (0.45-0.80 m). Every band is 0.40 m wide with its middle at x -0.10 or +0.10; pooled, the product is
  // 0.60 m wide about x 0. The pooled extent wins: its size, its centre (0, not a band's ±0.10) and the floor line.
  let lower = rows(0.10, 0.45).flatMap { ring(x0: -0.30, x1: 0.10, z0: -0.15, z1: 0.15, y: $0) }
  let upper = rows(0.45, 0.80).flatMap { ring(x0: -0.10, x1: 0.30, z0: -0.15, z1: 0.15, y: $0) }
  let o = measure(lower + upper, "offset slabs")
  check(near(pooledWidth(lower + upper), 0.60, 1e-6), "pooled 0.60 \(pooledWidth(lower + upper))")
  check(near(o.box.size.width, 0.60, 1e-6) && near(o.box.centre[0], 0, 1e-6) && near(o.lines.width, 0, 1e-9), "3: pooled width and centre win \(o)")
  check(near(o.box.size.depth, 0.30, 1e-6) && near(o.box.centre[2], 0, 1e-6) && near(o.lines.depth, 0, 1e-9), "3: pooled depth \(o)")
  check(near(o.box.size.height, 0.79, 0.01), "3: height \(o.box.size.height)")
  let bands = productCaptureBands((lower + upper).filter { $0.y > 0.01 }, floorY: 0, angle: 0)
  check(!bands.isEmpty && bands.allSatisfy { near($0.a.1 - $0.a.0, 0.40, 1e-6) && near(abs(($0.a.0 + $0.a.1) / 2), 0.10, 1e-6) },
        "3: every band is 0.40 m wide, off centre by 0.10 m")
}

// MARK: - OC-12 wave 1 Code Review: one band's outliers do not widen the box (the band-pair rule)

do {
  // The reviewer's probe: a clean 0.40 x 0.40 m column (its outline every 2 cm, rows every 5 mm from 0.10 to 0.80 m, yaw 0,
  // the viewer on +z) and 20 stray points 0.30 m out (x = 0.50) within one band (0.40-0.45 m), 0.18 % of the cloud.
  var column: [SIMD3<Double>] = []
  for y in stride(from: 0.1025, to: 0.80, by: 0.005) {
    for i in 0...20 { let x = -0.20 + Double(i) * 0.02; column.append(SIMD3(x, y, -0.20)); column.append(SIMD3(x, y, 0.20)) }
    for j in 1..<20 { let z = -0.20 + Double(j) * 0.02; column.append(SIMD3(-0.20, y, z)); column.append(SIMD3(0.20, y, z)) }
  }
  let strays: [SIMD3<Double>] = (0..<20).map { (i: Int) -> SIMD3<Double> in
    let y: Double = 0.4125 + Double(i % 4) * 0.01, z: Double = -0.19 + Double(i) * 0.02
    return SIMD3(0.50, y, z)
  }
  let cloud = column + strays
  // The fixture reproduces the finding: that band alone is 0.70 m wide (the old widest-band rule's width).
  let alone = productCaptureBands(cloud, floorY: 0, angle: 0).first { $0.k == 6 }
  check(alone.map { near($0.a.1 - $0.a.0, 0.70, 1e-6) } == true, "the stray band alone is 0.70 m wide \(String(describing: alone))")
  guard let probe = productCaptureMeasuredBox(points: cloud, floorY: 0, viewer: SIMD3(0, 1, 3), previousYaw: nil) else { fatalError("FAIL: probe box") }
  print("wave 1 probe: \(cloud.count) points (\(Double(strays.count) / Double(cloud.count) * 100) % stray), box \(probe.box.size), centre \(probe.box.centre), lines \(probe.lines)")
  check(near(probe.box.yaw, 0, 1e-9), "probe yaw \(probe.box.yaw)")
  check(near(probe.box.size.width, 0.40, 0.01) && abs(probe.box.centre[0]) <= 0.01, "the strays do not widen the column: \(probe.box.size.width) at \(probe.box.centre[0])")
  check(near(probe.box.size.depth, 0.40, 0.01) && abs(probe.box.centre[2]) <= 0.01, "nor its depth: \(probe.box.size.depth) at \(probe.box.centre[2])")
  // A pair is two ADJACENT qualifying bands: the same wide extent in bands 0.10-0.15 and 0.20-0.25 (the band between them
  // empty of it) makes no pair, so it does not win; in two adjacent bands it does.
  func slab(_ y0: Double) -> [SIMD3<Double>] {
    stride(from: y0 + 0.0025, to: y0 + 0.05, by: 0.005).flatMap { y in (0...60).map { SIMD3(-0.30 + Double($0) * 0.01, y, 0.0) } }
  }
  let apart = productCaptureMeasuredBox(points: column + slab(0.10) + slab(0.20), floorY: 0, viewer: SIMD3(0, 1, 3), previousYaw: nil)
  let adjacent = productCaptureMeasuredBox(points: column + slab(0.10) + slab(0.15), floorY: 0, viewer: SIMD3(0, 1, 3), previousYaw: nil)
  print("wave 1 pairs: apart \(String(describing: apart?.box.size)) \(String(describing: apart?.lines)), adjacent \(String(describing: adjacent?.box.size)) \(String(describing: adjacent?.lines))")
  check(apart.map { near($0.box.size.width, 0.40, 0.01) && $0.lines.width == 0 } == true, "two wide bands apart make no pair")
  check(adjacent.map { $0.box.size.width > 0.55 && near($0.lines.width, 0.125, 1e-9) } == true, "two adjacent wide bands win, the line at the lower one")
}

// MARK: - OC-12 wave 1 Code Review: a finished append keeps the manifest's box

do {
  let tmp = ProcessInfo.processInfo.environment["TMPDIR"] ?? ""
  check(!tmp.isEmpty, "TMPDIR is required for the append box check (run it through run-host-tests.sh)")
  let root = URL(fileURLWithPath: tmp, isDirectory: true).appendingPathComponent("product-appendbox-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let store = ProductDepthCaptureStore(root: root)
  let owner = "vendor-user-1"
  let options: [String: Any] = ["templateId": "four_leg_chair", "againstWall": false, "bottomVisible": false,
                                "declared": ["width": 0.45, "depth": 0.5, "height": 0.9], "templateConfirmed": true, "sizeConfirmed": true]
  let pose: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  func still(_ index: Int) -> [String: Any] {
    ProductCaptureFrameRecord(index: index, segment: 0, role: "view", target: index == 0 ? "front" : "manual", part: nil, imageWidth: 8,
      imageHeight: 6, highResolution: true,
      depth: ProductCaptureDepthRecord(width: 2, height: 2, intrinsics: [1, 1, 1, 1], transform: pose, timestamp: Double(index), hasConfidence: false),
      maskWidth: nil, maskHeight: nil, intrinsics: [1, 1, 1, 1], transform: pose, light: nil, exposure: nil, sharpness: 1, timestamp: Double(index), auto: true).json
  }
  /// A capture finished with `box` (nil: null), appended to once with the session's own box at another yaw (as `settle()`
  /// sets `finished.box = referenceBox`), paused and resumed in between; returns the box JSON before and after, sorted keys.
  func appended(_ id: String, box: ProductCaptureBox?) throws -> (before: Data, after: Data, draftBox: Any?) {
    guard var header = ProductCaptureHeader.fromOptions(options, captureId: id, createdAt: Date(timeIntervalSince1970: 0), deviceModel: "iPhone15,3")
    else { fatalError("FAIL: append box header") }
    header.box = box; header.boxSource = box == nil ? nil : "confirmed"
    let folder = try store.create(owner, captureId: id)
    for i in 0..<2 { try ProductDepthCaptureStore.writeFrame(in: folder, index: i, jpeg: Data([UInt8(i)]), depth: [1, 1, 1, 1], confidence: nil, mask: nil) }
    guard let manifest = productCaptureManifest(header, frames: [still(0), still(1)]) else { fatalError("FAIL: append box manifest") }
    try ProductDepthCaptureStore.writeFinished(in: folder, manifest: manifest, worldMap: Data([7]))
    store.release(folder, discard: false)
    let boxBytes = { (url: URL) throws -> Data in
      let object = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any]
      return try JSONSerialization.data(withJSONObject: ["box": object?["box"] ?? "missing"], options: [.sortedKeys, .fragmentsAllowed])
    }
    let before = try boxBytes(folder.appendingPathComponent("manifest.json"))
    let draft = try store.prepareAppend(owner, captureId: id)
    check(draft["box"] is NSNull, "\(id): the append draft's own box stays null")
    // The session pauses after one still (its draft rewritten from the header) and resumes.
    let first = try store.reopen(owner, captureId: id)
    guard var session = productCaptureResume(first.draft)?.header else { fatalError("FAIL: append box resume") }
    try ProductDepthCaptureStore.writeFrame(in: first.folder, index: 2, jpeg: Data([2]), depth: [2, 2, 2, 2], confidence: nil, mask: nil)
    guard let paused = productCaptureDraft(session, frames: [still(0), still(1), still(2)], segments: 2) else { fatalError("FAIL: paused draft") }
    try ProductDepthCaptureStore.writeDraft(in: first.folder, paused)
    store.release(first.folder, discard: false)
    let second = try store.reopen(owner, captureId: id)
    guard let resumed = productCaptureResume(second.draft) else { fatalError("FAIL: append box second resume") }
    session = resumed.header
    // The finish: this session's lock, at another yaw and size, is what `referenceBox` would give.
    session.box = ProductCaptureBox(centre: [0.3, 0.4, -1.0], size: ProductCaptureSize(width: 0.5, depth: 0.55, height: 0.8), yaw: 1.2, floorY: 0)
    session.boxSource = "depth"
    try ProductDepthCaptureStore.writeFrame(in: second.folder, index: 3, jpeg: Data([3]), depth: [3, 3, 3, 3], confidence: nil, mask: nil)
    guard let finished = productCaptureManifest(session, frames: resumed.frames + [still(3)]) else { fatalError("FAIL: append box finish") }
    try ProductDepthCaptureStore.writeFinished(in: second.folder, manifest: finished, worldMap: nil)
    store.release(second.folder, discard: false)
    return (before, try boxBytes(folder.appendingPathComponent("manifest.json")), paused["appendBox"])
  }
  let original = ProductCaptureBox(centre: [0.1, 0.45, -1.2], size: ProductCaptureSize(width: 0.45, depth: 0.5, height: 0.9), yaw: 0.3, floorY: 0)
  let kept = try appended("6b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b", box: original)
  print("append box: before \(String(decoding: kept.before, as: UTF8.self)), after \(String(decoding: kept.after, as: UTF8.self))")
  check(kept.before == kept.after && String(decoding: kept.after, as: UTF8.self).contains("\"source\":\"confirmed\""),
        "a finished append keeps the manifest's box byte for byte")
  check((kept.draftBox as? [String: Any]).flatMap(productCaptureBoxFromJSON) == original, "the paused append draft carries the box")
  let none = try appended("7b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b", box: nil)
  check(none.before == none.after && String(decoding: none.after, as: UTF8.self) == "{\"box\":null}", "a null box stays null after an append \(String(decoding: none.after, as: UTF8.self))")
  // A malformed `appendBox` does not resume (an append draft is only ever written with a valid one or null).
  guard let header = ProductCaptureHeader.fromOptions(options, captureId: "8b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b", createdAt: Date(timeIntervalSince1970: 0),
    deviceModel: "iPhone15,3"), var bad = productCaptureDraft(header, frames: [still(0)], segments: 1) else { fatalError("FAIL: bad draft") }
  bad["append"] = true
  bad["appendBox"] = ["centre": [0, 0], "size": ["width": 1, "depth": 1, "height": 1], "yaw": 0, "floorY": 0]
  check(productCaptureResume(bad) == nil, "a malformed appendBox does not resume")
  bad["appendBox"] = NSNull()
  check(productCaptureResume(bad).map { $0.header.appendBox == nil } == true, "a null appendBox resumes with none")
} catch {
  check(false, "append box test threw \(error)")
}

// MARK: - Owner follow-up (2026-11-28) C: the upright turn of device test 4's 8 real stills

// tests/fixtures/device-test-4-rotations.json: only each still's camera-to-world rotation (no translation, no image, no id),
// column-major as the manifest. The phone was held upright in portrait: the camera's +x (the sensor image's right) points
// down, the world's up is the sensor image's LEFT, so each still needs three counter-clockwise quarter turns (one 90°
// clockwise turn). packages/photo-model/experiments/oc12/experiments.test.ts checks `d6UprightTurns` against the same values.
do {
  let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("fixtures/device-test-4-rotations.json")
  guard let data = try? Data(contentsOf: url), let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
    let rotations = object["rotations"] as? [[Double]], rotations.count == 8, rotations.allSatisfy({ $0.count == 9 })
  else { fatalError("FAIL: the rotations fixture") }
  func transform(_ r: [Double], at c: SIMD3<Double> = .zero) -> [Double] { [r[0], r[1], r[2], 0, r[3], r[4], r[5], 0, r[6], r[7], r[8], 0, c.x, c.y, c.z, 1] }
  // The layout guard (a transposed rebuild would read the camera's y axis and give 1): x1 is the camera +x's world up part.
  check(rotations.allSatisfy { $0[1] < -0.8 && abs($0[4]) < 0.1 }, "portrait: the camera's +x points down in every still")
  let expectedTurns = [3, 3, 3, 3, 3, 3, 3, 3]
  let turns = rotations.map { productCaptureUprightTurns(transform($0)) }
  check(turns == expectedTurns, "device test 4's upright turns \(turns)")

  // The crop as the vendor saw it, independent of the turn's formula: in each real pose, a red mark painted where a point
  // to the camera's LEFT projects (left = up x forward, as the vendor facing the product sees it) and a blue one where a
  // point above the view's centre projects. After `productCaptureAiImage` the red mark is in the crop's left half and the
  // blue one in its top half: a "front edge left" answer is the direction the vendor sees as left on the portrait screen.
  let width = 160, height = 120
  let intrinsics: [Double] = [120, 120, 80, 60]
  let context = CIContext()
  guard let space = CGColorSpace(name: CGColorSpace.sRGB) else { fatalError("FAIL: sRGB") }
  for (index, r) in rotations.enumerated() {
    let camera = SIMD3<Double>(0, 1.2, 0)
    let pose = transform(r, at: camera)
    let forward = -simd_normalize(SIMD3(r[6], r[7], r[8])), up = SIMD3<Double>(0, 1, 0)
    let left = simd_normalize(simd_cross(up, forward))
    let viewUp = simd_normalize(up - simd_dot(up, forward) * forward)
    let target = camera + forward
    guard let l = productCaptureProject(target + 0.25 * left, transform: pose, intrinsics: intrinsics),
      let u = productCaptureProject(target + 0.25 * viewUp, transform: pose, intrinsics: intrinsics) else { fatalError("FAIL: projection \(index)") }
    // The sensor image (top-left origin, rows top first), grey with the two 9 x 9 marks.
    var rgba = [UInt8](repeating: 128, count: width * height * 4)
    for (mark, colour) in [(l, (255, 0, 0)), (u, (0, 0, 255))] {
      for y in max(0, Int(mark.v) - 4)...min(height - 1, Int(mark.v) + 4) {
        for x in max(0, Int(mark.u) - 4)...min(width - 1, Int(mark.u) + 4) {
          let i = (y * width + x) * 4
          rgba[i] = UInt8(colour.0); rgba[i + 1] = UInt8(colour.1); rgba[i + 2] = UInt8(colour.2); rgba[i + 3] = 255
        }
      }
    }
    for i in stride(from: 3, to: rgba.count, by: 4) { rgba[i] = 255 }
    guard let provider = CGDataProvider(data: Data(rgba) as CFData),
      let sensor = CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4, space: space,
                           bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue), provider: provider, decode: nil,
                           shouldInterpolate: false, intent: .defaultIntent),
      let jpeg = context.jpegRepresentation(of: CIImage(cgImage: sensor), colorSpace: space, options: [:]) else { fatalError("FAIL: sensor jpeg \(index)") }
    // The whole frame is the product (the crop is the image), so only the turn moves the marks.
    guard case .success(let ai) = productCaptureAiImage(jpeg: jpeg, mask: Data(repeating: 255, count: 16 * 12), maskWidth: 16, maskHeight: 12,
                                                         transform: pose, context: context),
      let source = CGImageSourceCreateWithData(ai.data as CFData, nil), let decoded = CGImageSourceCreateImageAtIndex(source, 0, nil)
    else { fatalError("FAIL: AI crop \(index)") }
    check(ai.width == height && ai.height == width && decoded.width == height && decoded.height == width, "portrait crop \(ai.width)x\(ai.height)")
    var out = [UInt8](repeating: 0, count: decoded.width * decoded.height * 4)
    guard let bitmap = CGContext(data: &out, width: decoded.width, height: decoded.height, bitsPerComponent: 8, bytesPerRow: decoded.width * 4,
                                 space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { fatalError("FAIL: bitmap") }
    bitmap.draw(decoded, in: CGRect(x: 0, y: 0, width: decoded.width, height: decoded.height))
    func centroid(_ test: (UInt8, UInt8, UInt8) -> Bool) -> SIMD2<Double>? {
      var sum = SIMD2<Double>(0, 0), n = 0.0
      for y in 0..<decoded.height { for x in 0..<decoded.width {
        let i = (y * decoded.width + x) * 4
        if test(out[i], out[i + 1], out[i + 2]) { sum += SIMD2(Double(x), Double(y)); n += 1 }
      } }
      return n > 0 ? sum / n : nil
    }
    guard let red = centroid({ $0 > 180 && $1 < 90 && $2 < 90 }), let blue = centroid({ $0 < 90 && $1 < 90 && $2 > 180 }) else { fatalError("FAIL: marks \(index)") }
    let w = Double(decoded.width), h = Double(decoded.height)
    check(red.x < w / 2 - 15 && abs(red.y - h / 2) < 10, "still \(index): the camera's left is the crop's left \(red) in \(w)x\(h)")
    check(blue.y < h / 2 - 15 && abs(blue.x - w / 2) < 10, "still \(index): up is the crop's top \(blue) in \(w)x\(h)")
  }
}

// MARK: - OC-12 P2.1: the silhouette's edges widen the bands and the height

do {
  // A camera at the origin (camera -z along world -z) sees a 0.50 m wide, 0.90 m tall product standing on a floor at -0.6:
  // a front 1.5 m away up to 0 m and a back 1.8 m away above it (so the box has a depth). Its outer 4.5 cm (three depth
  // pixels) at the sides and the top is low confidence with a far depth (the seat front of §2.6); the wall behind (3 m) is
  // high confidence but outside the mask. The mask is at twice the depth map's resolution. `roll` turns the camera 90°
  // about its axis (the sensor image's rows then run along world vertical, as on the device).
  let floorY = -0.6, dw = 128, dh = 96, intrinsics = [100.0, 100, 64, 48]
  let render = { (roll: Bool, blob: Bool) -> (depth: [Float], conf: [UInt8], mask: [UInt8], transform: [Double]) in
    // Column-major camera-to-world: rolled, camera x is world -y and camera y is world +x.
    let transform: [Double] = roll ? [0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    let world = { (u: Double, v: Double, d: Double) -> (x: Double, y: Double) in
      let cx = (u - 64) / 100 * d, cy = -(v - 48) / 100 * d
      return roll ? (cy, -cx) : (cx, cy)
    }
    // The product's depth at an image point (nil: not the product). With `blob`, a 0.2 m spill to the right of the front
    // over 3 cm of height inside one 5 cm band (band 6: -0.2 to -0.15 m).
    let surface = { (u: Double, v: Double) -> (depth: Double, rim: Bool)? in
      let f = world(u, v, 1.5)
      if abs(f.x) <= 0.25 && f.y >= floorY && f.y <= 0 { return (1.5, 0.25 - abs(f.x) < 0.045) }
      if blob && f.x > 0.25 && f.x <= 0.45 && f.y >= -0.19 && f.y <= -0.16 { return (1.5, false) }
      let b = world(u, v, 1.8)
      if abs(b.x) <= 0.25 && b.y > 0 && b.y <= 0.3 { return (1.8, 0.25 - abs(b.x) < 0.045 || 0.3 - b.y < 0.045) }
      return nil
    }
    var depth = [Float](repeating: 3, count: dw * dh), conf = [UInt8](repeating: 2, count: dw * dh)
    for v in 0..<dh {
      for u in 0..<dw {
        guard let s = surface(Double(u) + 0.5, Double(v) + 0.5) else { continue }
        depth[v * dw + u] = s.rim ? 3 : Float(s.depth); conf[v * dw + u] = s.rim ? 1 : 2
      }
    }
    var mask = [UInt8](repeating: 0, count: dw * dh * 4)
    for y in 0..<(dh * 2) {
      for x in 0..<(dw * 2) where surface((Double(x) + 0.5) / 2, (Double(y) + 0.5) / 2) != nil { mask[y * dw * 2 + x] = 255 }
    }
    return (depth, conf, mask, transform)
  }
  for roll in [false, true] {
    let r = render(roll, false)
    let keep = { (u: Int, v: Int) in r.mask[min(dh * 2 - 1, v * 2) * dw * 2 + min(dw * 2 - 1, u * 2)] != 0 }
    let points = productCapturePoints(depth: r.depth, confidence: r.conf, width: dw, height: dh, intrinsics: intrinsics, transform: r.transform, keep: keep)
    let edges = productCaptureSilhouettePoints(depth: r.depth, confidence: r.conf, width: dw, height: dh, intrinsics: intrinsics, transform: r.transform,
                                               mask: r.mask, maskWidth: dw * 2, maskHeight: dh * 2, label: 255)
    check(!edges.isEmpty, "roll \(roll): edge points")
    // Confidence < 2 never gives an edge its depth: every edge lies at the plate's 1.5 m, none at the rim's 3 m.
    check(edges.allSatisfy { abs($0.z + 1.5) < 1e-6 || abs($0.z + 1.8) < 1e-6 }, "roll \(roll): edges at the interior depth")
    let viewer = SIMD3(0.0, 0, 0)
    guard let before = productCaptureMeasuredBox(points: points, floorY: floorY, viewer: viewer, previousYaw: nil),
      let after = productCaptureMeasuredBox(points: points, edges: edges, floorY: floorY, viewer: viewer, previousYaw: nil),
      let empty = productCaptureMeasuredBox(points: points, edges: [], floorY: floorY, viewer: viewer, previousYaw: nil) else { fatalError("FAIL: plate box") }
    // The points alone lose the low-confidence rim (and the trim): about 0.40 wide, 0.85 tall.
    check(before.box.size.width < 0.44 && before.box.size.height < 0.87, "roll \(roll): points-only box \(before.box.size)")
    check(near(after.box.size.width, 0.50, 0.015), "roll \(roll): silhouette width \(after.box.size.width)")
    check(near(after.box.size.height, 0.90, 0.015), "roll \(roll): silhouette height \(after.box.size.height)")
    // Empty edges give the box as before.
    check(empty.box == before.box && empty.lines == before.lines, "roll \(roll): empty edges change nothing")
  }
  // A mask spill 0.2 m out over 3 cm of height (one band) does not widen the box: the adjacent pair's intersection.
  let b = render(false, true)
  let keep = { (u: Int, v: Int) in b.mask[min(dh * 2 - 1, v * 2) * dw * 2 + min(dw * 2 - 1, u * 2)] != 0 }
  let points = productCapturePoints(depth: b.depth, confidence: b.conf, width: dw, height: dh, intrinsics: intrinsics, transform: b.transform, keep: keep)
  let edges = productCaptureSilhouettePoints(depth: b.depth, confidence: b.conf, width: dw, height: dh, intrinsics: intrinsics, transform: b.transform,
                                             mask: b.mask, maskWidth: dw * 2, maskHeight: dh * 2, label: 255)
  guard let blob = productCaptureMeasuredBox(points: points, edges: edges, floorY: floorY, viewer: SIMD3(0, 0, 0), previousYaw: nil) else { fatalError("FAIL: blob box") }
  check(near(blob.box.size.width, 0.50, 0.015), "a one-band spill does not widen the box: \(blob.box.size.width)")
  // An edge at a depth the band's points do not have (a mask spilt onto the wall behind) is not used.
  let wallEdges = (0..<40).map { i in SIMD3(0.6, -0.3 + Double(i) * 0.01, -2.95) }
  let r = render(false, false)
  let rkeep = { (u: Int, v: Int) in r.mask[min(dh * 2 - 1, v * 2) * dw * 2 + min(dw * 2 - 1, u * 2)] != 0 }
  let rpoints = productCapturePoints(depth: r.depth, confidence: r.conf, width: dw, height: dh, intrinsics: intrinsics, transform: r.transform, keep: rkeep)
  guard let plain = productCaptureMeasuredBox(points: rpoints, floorY: floorY, viewer: SIMD3(0, 0, 0), previousYaw: nil),
    let wall = productCaptureMeasuredBox(points: rpoints, edges: wallEdges, floorY: floorY, viewer: SIMD3(0, 0, 0), previousYaw: nil) else { fatalError("FAIL: wall box") }
  check(near(wall.box.size.width, plain.box.size.width) && near(wall.box.size.depth, plain.box.size.depth), "wall-depth edges ignored: \(wall.box.size)")
  // OC-12 P2 Code Review I4: a mask spilt up the wall behind the product (t5 still 0's backrest top) gives edges above the
  // product's top at the wall's depth (here 60, 8 % of the edges or more, up to 0.45 m: 15 cm above the 0.30 m top). They do not
  // raise the height: their distance along the view axis is outside the top qualifying band's points'. The plate's own
  // low-confidence top rim (edges at its 1.8 m back) still raises it to 0.90 (with the spill as without).
  let redges = productCaptureSilhouettePoints(depth: r.depth, confidence: r.conf, width: dw, height: dh, intrinsics: intrinsics, transform: r.transform,
                                              mask: r.mask, maskWidth: dw * 2, maskHeight: dh * 2, label: 255)
  let spill: [SIMD3<Double>] = (0..<60).map { (i: Int) -> SIMD3<Double> in
    let x: Double = -0.2 + Double(i % 20) * 0.02, y: Double = 0.31 + Double(i / 20) * 0.07
    return SIMD3(x, y, -2.95)
  }
  check(spill.count * 50 > redges.count, "the spill is over 2 % of the edges: \(spill.count) of \(redges.count + spill.count)")
  guard let rim = productCaptureMeasuredBox(points: rpoints, edges: redges, floorY: floorY, viewer: SIMD3(0, 0, 0), previousYaw: nil),
    let spilt = productCaptureMeasuredBox(points: rpoints, edges: redges + spill, floorY: floorY, viewer: SIMD3(0, 0, 0), previousYaw: nil)
  else { fatalError("FAIL: spill box") }
  check(plain.box.size.height < 0.87 && near(rim.box.size.height, 0.90, 0.015), "the true top rim raises the height: \(plain.box.size.height) -> \(rim.box.size.height)")
  check(near(spilt.box.size.height, rim.box.size.height), "a wall-depth spill above the top does not raise the height: \(spilt.box.size.height) vs \(rim.box.size.height)")
  check(near(spilt.box.size.width, rim.box.size.width) && near(spilt.box.size.depth, rim.box.size.depth), "the spill leaves width and depth: \(spilt.box.size)")
  // The same spill at the product's own depth (the top edge the band's points vouch for) is counted. The flat back's points
  // all lie at the depth map's Float 1.8 m (a zero-width distance window), so the edges take that depth too.
  let back = -Double(Float(1.8))
  let ownDepth: [SIMD3<Double>] = spill.map { SIMD3($0.x, $0.y, back) }
  guard let raised = productCaptureMeasuredBox(points: rpoints, edges: redges + ownDepth, floorY: floorY, viewer: SIMD3(0, 0, 0), previousYaw: nil)
  else { fatalError("FAIL: own-depth box") }
  check(raised.box.size.height > rim.box.size.height + 0.1, "edges at the top band's depth still raise the height: \(raised.box.size.height)")
  // The live box keeps only the edges near the product, above the floor.
  let kept = productCaptureNearSeedEdges([SIMD3(0, 0, 0), SIMD3(2, 0, 0), SIMD3(0, floorY + 0.005, 0)], centre: SIMD2(0, 0), radius: 1, floorY: floorY)
  check(kept == [SIMD3(0, 0, 0)], "near-seed edges \(kept)")
}

// MARK: - OC-12 P2.3: the wall behind the locked box, and setDropped replacing the list

do {
  // A 0.8 x 0.4 x 0.9 m cabinet, its front towards the phone at the origin (1.3 m up), on a floor at y 0.
  let box = ProductCaptureBox(centre: [0, 0.45, -2], size: ProductCaptureSize(width: 0.8, depth: 0.4, height: 0.9), yaw: 0, floorY: 0)
  let camera = SIMD3<Double>(0, 1.3, 0)
  // A ray from the camera to `p` is hidden when it passes through the box (the slab test on its axis-aligned bounds).
  let hidden = { (p: SIMD3<Double>) -> Bool in
    let lo = SIMD3(-0.4, 0, -2.2), hi = SIMD3(0.4, 0.9, -1.8), d = p - camera
    var t0 = 0.0, t1 = 0.999
    for k in 0..<3 {
      if abs(d[k]) < 1e-12 { if camera[k] < lo[k] || camera[k] > hi[k] { return false }; continue }
      var a = (lo[k] - camera[k]) / d[k], b = (hi[k] - camera[k]) / d[k]
      if a > b { swap(&a, &b) }
      t0 = max(t0, a); t1 = min(t1, b)
      if t0 > t1 { return false }
    }
    return true
  }
  // What the phone sees behind and beside the box: a wall at `wallZ` (nil: none) and the floor up to it, 2.5 cm apart.
  let scene = { (wallZ: Double?) -> [SIMD3<Double>] in
    var out: [SIMD3<Double>] = []
    let end = wallZ ?? -4
    for i in 0...120 {
      let x = -1.5 + Double(i) * 0.025
      if let wallZ { for j in 0...96 { out.append(SIMD3(x, Double(j) * 0.025, wallZ)) } }
      for k in 0...Int((-1.0 - end) / 0.025) { out.append(SIMD3(x, 0, -1.0 - Double(k) * 0.025)) }
    }
    return out.filter { p in !(abs(p.x) <= 0.4 && p.y <= 0.9 && p.z >= -2.2 && p.z <= -1.8) && !hidden(p) }
  }
  check(productCaptureWallVerdict(points: scene(-2.25), camera: camera, box: box) == true, "a wall 5 cm behind: true")
  check(productCaptureWallVerdict(points: scene(-2.29), camera: camera, box: box) == true, "a wall 9 cm behind: true")
  check(productCaptureWallVerdict(points: scene(-2.201), camera: camera, box: box) == true, "a flush wall: true")
  check(productCaptureWallVerdict(points: scene(-2.18), camera: camera, box: box) == true, "a wall 2 cm inside the estimated back (the box's error): true")
  // Nothing within the depth range behind (a large room): from the front the box hides the floor behind it, so unknown.
  check(productCaptureWallVerdict(points: scene(nil), camera: camera, box: box) == nil, "floor only, seen from the front: nil")
  // Free-standing in the room: the room's wall 1.6 m behind, seen over and beside the box.
  check(productCaptureWallVerdict(points: scene(-3.8), camera: camera, box: box) == false, "free-standing: false")
  check(productCaptureWallVerdict(points: scene(-3.0), camera: camera, box: box) == false, "a wall 80 cm behind: false")
  // A wall behind only one side (30 % of the width), the room's wall beyond the rest, is not across the box: false.
  let partial = scene(-2.25).filter { $0.z != -2.25 || $0.x >= 0.16 } + scene(-3.8).filter { $0.z == -3.8 && $0.x < 0.16 }
  check(productCaptureWallVerdict(points: partial, camera: camera, box: box) == false, "a wall across 30 % of the width: false")
  // The back never in view (only the box's front and the floor in front of it): absent.
  var front: [SIMD3<Double>] = []
  for i in 0...40 { for j in 0...20 { front.append(SIMD3<Double>(-0.5 + Double(i) * 0.025, 0, -1.0 - Double(j) * 0.025)) } }
  check(productCaptureWallVerdict(points: front, camera: camera, box: box) == nil, "the back not in view: nil")
  check(productCaptureWallVerdict(points: [], camera: camera, box: box) == nil, "no points: nil")
  // The box turned by 90° (its back to the -x side), the scene turned with it: the same verdicts.
  let turn = { (p: SIMD3<Double>) -> SIMD3<Double> in
    let o = p - SIMD3(0, 0, -2); return SIMD3(-o.z, o.y, o.x) + SIMD3(0, 0, -2)
  }
  let turnedBox = ProductCaptureBox(centre: [0, 0.45, -2], size: box.size, yaw: -.pi / 2, floorY: 0)
  let turnedCamera = turn(camera)
  check(productCaptureLocal(turn(SIMD3(0, 0, -2.25)) - SIMD3(0, 0, -2), yaw: turnedBox.yaw).z < -0.2, "the turned back is behind")
  check(productCaptureWallVerdict(points: scene(-2.25).map(turn), camera: turnedCamera, box: turnedBox) == true, "turned: a wall behind")
  check(productCaptureWallVerdict(points: scene(-3.8).map(turn), camera: turnedCamera, box: turnedBox) == false, "turned: free-standing")
  // A surface leaning back 0.3 m per metre (a ramp, not a wall) leaves the slab: not a wall.
  var ramp: [SIMD3<Double>] = []
  for i in 0...120 {
    for j in 0...40 {
      let x = -1.5 + Double(i) * 0.025, y = Double(j) * 0.04
      if !(abs(x) <= 0.4 && y <= 0.9) { ramp.append(SIMD3<Double>(x, y, -2.2 - y * 0.3)) }
    }
  }
  check(productCaptureWallVerdict(points: ramp, camera: camera, box: box) != true, "a leaning surface is not a wall")

  // The vote: the same verdict 3 passes running; a pass without one neither counts nor breaks the run.
  var vote = ProductCaptureWallVote()
  check(!vote.add(true) && !vote.add(nil) && !vote.add(true) && vote.stable == nil, "two passes: not yet")
  check(vote.add(true) && vote.stable == true, "three passes: true")
  check(!vote.add(false) && !vote.add(false) && vote.stable == true, "two false passes keep true")
  check(!vote.add(true) && !vote.add(false) && !vote.add(false) && vote.stable == true, "a broken run starts again")
  check(vote.add(false) && vote.stable == false, "three false passes: false")
  check(!vote.add(false) && vote.stable == false, "the same verdict again: no change")
  // The diagnostics keep it.
  check(ProductDiagnosticsVocabulary.schema["wallBehind"] != nil, "wallBehind in the diagnostics schema")
}

do {
  // setDropped replaces the list: JS sends the full current one; [] (the bottom taken back) removes the key.
  let options: [String: Any] = ["templateId": "armchair", "againstWall": true, "bottomVisible": false, "declared": NSNull(),
                                "materialHints": ["general": "kahve kumaş"], "declaredUnseen": ["back"]]
  guard var header = ProductCaptureHeader.fromOptions(options, captureId: "5c6d8b3f-4a52-4e7c-8b9f-2d3e4f5a6b7c", createdAt: Date(timeIntervalSince1970: 0),
                                                      deviceModel: "iPhone18,1") else { fatalError("FAIL: dropped header") }
  let pose: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  let frame = ProductCaptureFrameRecord(index: 0, segment: 0, role: "view", target: "front", part: nil, imageWidth: 8, imageHeight: 6, highResolution: true,
    depth: nil, maskWidth: nil, maskHeight: nil, intrinsics: [1, 1, 1, 1], transform: pose, light: nil, exposure: nil, sharpness: 1, timestamp: 0, auto: true).json
  header.droppedRequests = ["bottom", "left"]
  guard let replaced = productCaptureReplacingDropped(header, with: ["left", "left", "top"]) else { fatalError("FAIL: replace") }
  check(replaced.droppedRequests == ["left", "top"], "the list replaced, repeats removed: \(replaced.droppedRequests)")
  guard let cleared = productCaptureReplacingDropped(replaced, with: []) else { fatalError("FAIL: clear") }
  check(cleared.droppedRequests.isEmpty, "[] clears the list")
  check(productCaptureReplacingDropped(header, with: ["sideways"]) == nil, "a word that is not a side is refused")
  guard let manifest = productCaptureManifest(cleared, frames: [frame]), let draft = productCaptureDraft(cleared, frames: [frame], segments: 1),
    let kept = productCaptureManifest(replaced, frames: [frame]) else { fatalError("FAIL: dropped records") }
  check(manifest["droppedRequests"] == nil && draft["droppedRequests"] == nil, "an empty list leaves the key out of the manifest and the draft")
  check(kept["droppedRequests"] as? [String] == ["left", "top"], "the replaced list in the manifest")
  check(productCaptureResume(draft)?.header.droppedRequests == [], "a resumed draft has no dropped sides")
}

// OC-12 P2.5: the capture recorder (store side; the ARKit side is compile-checked only).
do {
  let tmp = ProcessInfo.processInfo.environment["TMPDIR"] ?? ""
  check(!tmp.isEmpty, "TMPDIR is required for the recorder check (run it through run-host-tests.sh)")
  let base = URL(fileURLWithPath: tmp, isDirectory: true).appendingPathComponent("p25-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: base) }
  let store = ProductDepthCaptureStore(root: base.appendingPathComponent("ProductDepth", isDirectory: true))
  let recordings = base.appendingPathComponent("ProductDepthRecordings", isDirectory: true)
  check(store.recordingsRoot.standardizedFileURL == recordings.standardizedFileURL, "recordings beside the captures: \(store.recordingsRoot)")
  let owner = "vendor-user-1"
  let off = "2b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b"
  let on = "3b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b"
  func eventLines(_ folder: URL) -> [[String: Any]] {
    guard let text = try? String(contentsOf: folder.appendingPathComponent("events.jsonl"), encoding: .utf8) else { return [] }
    return text.split(separator: "\n").map { line in
      guard let object = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] else { fatalError("FAIL: a line is not JSON: \(line)") }
      return object
    }
  }

  // Recording off: a capture without `record: true` writes nothing, and a JS event is a no-op returning false.
  let offFolder = try store.create(owner, captureId: off)
  try Data([1]).write(to: offFolder.appendingPathComponent("000.depth"))
  store.release(offFolder, discard: false)
  check(!store.recordEvent(owner, captureId: off, event: ["event": "prompt", "key": "front"]), "an unrecorded capture's event is refused")
  check(!FileManager.default.fileExists(atPath: recordings.path), "recording off: no ProductDepthRecordings folder at all")

  // Recording on: frames at most 2 Hz (60 Hz offered for 2 s: 0, 0.5, 1, 1.5, 2), each with a json that reads back.
  let capture = try store.create(owner, captureId: on)
  let recorder = try store.openRecording(owner, captureId: on)
  recorder.freeBytes = { 1 << 40 }
  check(recorder.folder.path.hasPrefix(recordings.path), "the recording folder under ProductDepthRecordings: \(recorder.folder.path)")
  check(recorder.folder.lastPathComponent == on && recorder.folder.deletingLastPathComponent().lastPathComponent.count == 64,
        "<sha256(owner)>/<captureId>: \(recorder.folder.path)")
  check((try? recorder.folder.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup) == true, "excluded from backup")
  check((try? recordings.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup) == true, "the root excluded from backup")
  var recorded: [Int] = []
  for step in 0...120 {
    let t = 100 + Double(step) / 60
    guard recorder.isDue(at: t) else { continue }
    guard let index = recorder.reserve(at: t) else { continue }
    recorded.append(index)
    let json: [String: Any] = ["t": t, "transform": [Double](repeating: 0, count: 16), "intrinsics": [1, 1, 0.5, 0.5], "depthSize": [2, 2],
                               "box": ["centre": [0, 0, 0]], "signals": ["tracking": "normal"]]
    check(recorder.writeFrame(index: index, json: json, jpeg: Data([0xFF, 0xD8]), depth: [1, 2, 3, 4], confidence: [2, 2, 1, 0],
                              mask: [UInt8](repeating: 255, count: 4)), "frame \(index) written")
  }
  check(recorded == [0, 1, 2, 3, 4], "2 Hz over 2 s at 60 Hz: \(recorded)")
  let frameNames = try FileManager.default.contentsOfDirectory(atPath: recorder.folder.appendingPathComponent("frames").path).sorted()
  check(frameNames.filter { $0.hasSuffix(".json") } == (0...4).map { String(format: "%05d.json", $0) }, "five-digit frame names: \(frameNames)")
  for kind in ["depth", "conf", "mask", "jpg"] { check(frameNames.contains("00000.\(kind)"), "frame 0 has its .\(kind)") }
  let depthData = try Data(contentsOf: recorder.folder.appendingPathComponent("frames/00002.depth"))
  check(depthData.count == 16 && depthData.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) } == [1, 2, 3, 4], "Float32 depth as the stills")
  var times: [Double] = []
  for index in 0...4 {
    let data = try Data(contentsOf: recorder.folder.appendingPathComponent(String(format: "frames/%05d.json", index)))
    guard let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let t = json["t"] as? Double,
      (json["transform"] as? [Double])?.count == 16, (json["intrinsics"] as? [Double])?.count == 4, json["depthSize"] != nil else {
      fatalError("FAIL: frame \(index) json")
    }
    times.append(t)
  }
  check(zip(times, times.dropFirst()).allSatisfy { $1 - $0 >= 0.5 - 1e-6 }, "at most one frame per 0.5 s: \(times)")
  // Cost: never more than two frames on the writer queue; a third due frame is dropped, the next is due 0.5 s later.
  guard let a = recorder.reserve(at: 200) else { fatalError("FAIL: first in flight") }
  guard let b = recorder.reserve(at: 200.5) else { fatalError("FAIL: second in flight") }
  check(recorder.reserve(at: 201) == nil && recorder.dropped == 1, "a third frame in flight is dropped")
  check(recorder.reserve(at: 201.2) == nil, "the dropped frame's slot counts: not due again before 201.5")
  recorder.finish()
  guard let c = recorder.reserve(at: 201.5) else { fatalError("FAIL: a slot freed") }
  check(a == 5 && b == 6 && c == 7, "indices go on past a drop: \(a) \(b) \(c)")
  recorder.finish(); recorder.finish()
  // A json that is not JSON is refused (no frame).
  check(!recorder.writeFrame(index: 8, json: ["t": Double.nan], jpeg: nil, depth: nil, confidence: nil, mask: nil), "a NaN json refused")
  check(!FileManager.default.fileExists(atPath: recorder.folder.appendingPathComponent("frames/00008.json").path), "no frame 8")

  // Events append: native and js lines, in order, each a JSON object with t and source; the caller cannot set source.
  check(recorder.event("start", ["segment": 0], t: 100), "native start")
  check(store.recordEvent(owner, captureId: on, event: ["event": "prompt", "key": "front", "source": "native", "t": -1], t: 101), "js prompt")
  check(store.recordEvent(owner, captureId: on, event: ["event": "aiAnswer", "answer": ["parts": ["seat", "back"], "ok": true]], t: 102), "js answer")
  check(!store.recordEvent(owner, captureId: on, event: ["key": "no event name"]), "an event without a name is refused")
  check(!store.recordEvent(owner, captureId: on, event: ["event": "big", "text": String(repeating: "x", count: ProductDepthRecordingLimits.maxEventBytes)]),
        "an over-long line is refused")
  check(!store.recordEvent(owner, captureId: "../\(on)", event: ["event": "x"]) && !store.recordEvent("../x", captureId: on, event: ["event": "x"]),
        "a bad id or owner is refused")
  check(!store.recordEvent("other-owner", captureId: on, event: ["event": "x"]), "another owner's capture has no recording")
  check(recorder.event("still", ["index": 0, "auto": true], t: 103), "native still")
  let lines = eventLines(recorder.folder)
  check(lines.map { $0["event"] as? String ?? "" } == ["start", "prompt", "aiAnswer", "still"], "events in order: \(lines)")
  check(lines.map { $0["source"] as? String ?? "" } == ["native", "js", "js", "native"], "sources")
  check(lines.map { $0["t"] as? Double ?? -9 } == [100, 101, 102, 103], "t is the session clock's, never the caller's")
  check(((lines[2]["answer"] as? [String: Any])?["parts"] as? [String]) == ["seat", "back"], "the parsed answer kept")

  // Never uploaded: the capture's file list holds only its own manifest files, nothing from ProductDepthRecordings.
  try Data([1]).write(to: capture.appendingPathComponent("000.depth"))
  try ProductDepthCaptureStore.writeManifest(in: capture, ["schemaVersion": 2, "frames": [["depth": ["file": "000.depth"]]]])
  store.release(capture, discard: false)
  let listed = try store.listFiles(owner, captureId: on)
  check(listed.map { $0["name"]! } == ["000.depth"], "listFiles: \(listed)")
  check(listed.allSatisfy { !$0["uri"]!.contains("ProductDepthRecordings") && !$0["uri"]!.contains("/frames/") }, "no recording file is listed")
  check(try store.list(owner).allSatisfy { entry in !"\(entry)".contains("ProductDepthRecordings") }, "list names no recording")

  // Prune: an active recording stays; once closed, it goes after 7 days (and not before).
  let old = Date().addingTimeInterval(-8 * 24 * 3600)
  try FileManager.default.setAttributes([.creationDate: old], ofItemAtPath: recorder.folder.path)
  store.prune()
  check(FileManager.default.fileExists(atPath: recorder.folder.path), "an active recording is never pruned")
  store.closeRecording(recorder)
  store.prune(now: Date().addingTimeInterval(-2 * 24 * 3600))
  check(FileManager.default.fileExists(atPath: recorder.folder.path), "6 days old: kept")
  store.prune()
  check(!FileManager.default.fileExists(atPath: recorder.folder.path), "8 days old: pruned")
  check(FileManager.default.fileExists(atPath: capture.path), "the capture itself (14-day rule) is not pruned with its recording")
  check(!store.recordEvent(owner, captureId: on, event: ["event": "late"]), "a pruned recording takes no event")

  // Delete removes the recording with the capture; a resumed recording continues its numbering.
  let again = try store.openRecording(owner, captureId: on)
  again.freeBytes = { 1 << 40 }
  _ = again.reserve(at: 0).map { again.writeFrame(index: $0, json: ["t": 0], jpeg: nil, depth: nil, confidence: nil, mask: nil) }
  store.closeRecording(again)
  check(ProductDepthRecorder(folder: again.folder).reserve(at: 0) == 1, "a resume continues at the next frame")
  check(again.event("end"), "an event after the host closed still appends to an existing recording")
  try store.delete(owner, captureId: on)
  check(!FileManager.default.fileExists(atPath: again.folder.path), "the capture's delete removes its recording")
  check(!FileManager.default.fileExists(atPath: capture.path), "and the capture")
  check(productDepthRecordingScaled([1000, 1000, 960, 720], from: CGSize(width: 1920, height: 1440), to: 512, 384) == [1000 * 512 / 1920, 1000 * 384 / 1440, 256, 192],
        "intrinsics scaled to the recorded JPEG")

  // OC-12 P2.5 review M1: the byte budget (1 GB) and the store's free-space floor, as pure checks.
  let gb = ProductDepthRecordingLimits.maxBytes, floor = ProductDepthLimits.minFreeBytes
  check(gb == 1 << 30 && floor == 500 * 1024 * 1024, "1 GB budget, the stills' 500 MB floor")
  check(productDepthRecordingMayWrite(written: 0, frameBytes: 1000, freeBytes: floor), "at the floor: written")
  check(!productDepthRecordingMayWrite(written: 0, frameBytes: 1000, freeBytes: floor - 1), "under the floor: not written")
  check(!productDepthRecordingMayWrite(written: 0, frameBytes: 1000, freeBytes: nil), "unknown free space: not written")
  check(productDepthRecordingMayWrite(written: gb - 1000, frameBytes: 1000, freeBytes: 1 << 40), "exactly the budget: written")
  check(!productDepthRecordingMayWrite(written: gb - 999, frameBytes: 1000, freeBytes: 1 << 40), "one byte past the budget: not written")
  check(!productDepthRecordingMayWrite(written: 0, frameBytes: -1, freeBytes: 1 << 40), "a negative size refused")
  check(productDepthRecordingEventFits(existing: ProductDepthRecordingLimits.maxEventsBytes - 10, lineBytes: 10)
        && !productDepthRecordingEventFits(existing: ProductDepthRecordingLimits.maxEventsBytes - 10, lineBytes: 11)
        && ProductDepthRecordingLimits.maxEventsBytes == 20 * 1024 * 1024, "events.jsonl at most 20 MB")

  // The recorder: the bytes written are counted (a resume counts its frames on disk); low space writes nothing and drops.
  let budgetId = "4b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b"
  let budget = try store.openRecording(owner, captureId: budgetId)
  budget.freeBytes = { 1 << 40 }
  let frameJSON: [String: Any] = ["t": 1]
  let jsonBytes = Int64(try JSONSerialization.data(withJSONObject: frameJSON, options: [.sortedKeys, .withoutEscapingSlashes]).count)
  guard let first = budget.reserve(at: 0) else { fatalError("FAIL: budget first frame") }
  check(budget.writeFrame(index: first, json: frameJSON, jpeg: Data(count: 100), depth: [1, 2], confidence: [1, 1], mask: [255, 255, 255]),
        "a frame written with space")
  check(budget.bytesWritten == 100 + 8 + 2 + 3 + jsonBytes, "the frame's bytes counted: \(budget.bytesWritten)")
  let afterFirst = budget.bytesWritten
  budget.freeBytes = { floor - 1 }
  let droppedBefore = budget.dropped
  guard let low = budget.reserve(at: 1) else { fatalError("FAIL: budget low frame") }
  check(!budget.writeFrame(index: low, json: frameJSON, jpeg: Data(count: 100), depth: nil, confidence: nil, mask: nil), "under the floor: refused")
  check(budget.dropped == droppedBefore + 1 && budget.bytesWritten == afterFirst, "the stop counts in dropped, no bytes added")
  check(!FileManager.default.fileExists(atPath: budget.folder.appendingPathComponent(String(format: "frames/%05d.json", low)).path)
        && !FileManager.default.fileExists(atPath: budget.folder.appendingPathComponent(String(format: "frames/%05d.jpg", low)).path),
        "nothing of the refused frame on disk")
  budget.freeBytes = { nil }
  guard let unknown = budget.reserve(at: 2) else { fatalError("FAIL: budget unknown frame") }
  check(!budget.writeFrame(index: unknown, json: frameJSON, jpeg: nil, depth: nil, confidence: nil, mask: nil) && budget.dropped == droppedBefore + 2,
        "unknown free space: refused and dropped")
  check(ProductDepthRecorder(folder: budget.folder).bytesWritten == afterFirst, "a resume starts from the frames' bytes on disk")
  // events.jsonl stops at 20 MB (a sparse file just under it): the next line is refused and the native one drops.
  check(budget.event("start", t: 0), "a first native line")
  let events = budget.folder.appendingPathComponent("events.jsonl")
  let handle = try FileHandle(forWritingTo: events)
  try handle.truncate(atOffset: UInt64(ProductDepthRecordingLimits.maxEventsBytes - 20))
  try handle.close()
  let eventsDropped = budget.dropped
  check(!budget.event("still", ["index": 1], t: 1) && budget.dropped == eventsDropped + 1, "a native line past 20 MB refused and dropped")
  check(!store.recordEvent(owner, captureId: budgetId, event: ["event": "prompt"]), "a js line past 20 MB refused")
  check((try? events.resourceValues(forKeys: [.fileSizeKey]).fileSize) == Int(ProductDepthRecordingLimits.maxEventsBytes - 20), "nothing appended")

  // OC-12 P2.5 review I2: a discarded capture's recording goes (the host's release, by the capture folder); an active one
  // stays until its host closes it; a folder outside the root is a no-op.
  let cancelled = try store.create(owner, captureId: budgetId)
  store.removeRecording(captureFolder: cancelled)
  check(FileManager.default.fileExists(atPath: budget.folder.path), "an active recording is not removed by the folder")
  store.closeRecording(budget)
  store.removeRecording(captureFolder: base.appendingPathComponent("x/\(budgetId)"))
  check(FileManager.default.fileExists(atPath: budget.folder.path), "a folder outside the capture root: no-op")
  store.release(cancelled, discard: true)
  store.removeRecording(captureFolder: cancelled)
  check(!FileManager.default.fileExists(atPath: budget.folder.path), "the cancelled capture's recording removed")
  // The prune: an orphan capture (neither manifest nor draft) goes with its recording; a capture with a manifest keeps its own.
  let orphanId = "5b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b", keptId = "6b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b"
  let orphan = try store.create(owner, captureId: orphanId)
  store.release(orphan, discard: false)
  let orphanRecording = try store.openRecording(owner, captureId: orphanId)
  store.closeRecording(orphanRecording)
  let kept = try store.create(owner, captureId: keptId)
  try ProductDepthCaptureStore.writeManifest(in: kept, ["schemaVersion": 2, "frames": []])
  store.release(kept, discard: false)
  let keptRecording = try store.openRecording(owner, captureId: keptId)
  store.closeRecording(keptRecording)
  store.prune()
  check(!FileManager.default.fileExists(atPath: orphan.path) && !FileManager.default.fileExists(atPath: orphanRecording.folder.path),
        "an orphan capture pruned with its recording")
  check(FileManager.default.fileExists(atPath: kept.path) && FileManager.default.fileExists(atPath: keptRecording.folder.path),
        "a capture with a manifest and its recent recording kept")

  // OC-12 P2.5 review I3: deleteProductDepthRecordings removes the owner's recordings folder only.
  let otherRecording = try store.openRecording("vendor-user-2", captureId: keptId)
  store.closeRecording(otherRecording)
  check(!store.deleteRecordings("../x") && !store.deleteRecordings(""), "an invalid owner: false")
  check(FileManager.default.fileExists(atPath: keptRecording.folder.path), "an invalid owner removes nothing")
  check(store.deleteRecordings(owner), "the owner's recordings removed: true")
  check(!FileManager.default.fileExists(atPath: keptRecording.folder.deletingLastPathComponent().path), "the <sha256(owner)> folder is gone")
  check(FileManager.default.fileExists(atPath: otherRecording.folder.path), "another owner's recording kept")
  check(FileManager.default.fileExists(atPath: kept.path), "the captures themselves untouched")
  check(store.deleteRecordings(owner), "no recordings left: still true")
} catch {
  check(false, "recorder test threw \(error)")
}

// MARK: - OC-14 Finding B: the capture's front across ARKit sessions (walk mode)

do {
  // productCaptureFrontYaw with `previous` keeps the prior front (and says whether width and depth swap), whatever the viewer.
  let rectangle = 0.3, prior = productCaptureWrap(0.3 + .pi / 2)
  let centre = SIMD3(0.2, 0.48, -1.3)
  // The camera 90° from the prior front (world +z of the centre): the viewer rule alone picks the rectangle's own yaw.
  let viewerAt90 = centre + SIMD3(0, 0, 1.5)
  let viewerFront = productCaptureFrontYaw(rectangle, centre: centre, viewer: viewerAt90, previous: nil)
  let kept = productCaptureFrontYaw(rectangle, centre: centre, viewer: viewerAt90, previous: prior)
  check(near(kept.yaw, prior) && kept.swapped, "previous keeps the prior front with the swap: \(kept)")
  check(near(viewerFront.yaw, rectangle) && !viewerFront.swapped, "the viewer alone picks another front: \(viewerFront)")
  let live = ProductCaptureBox(centre: [0.2, 0.48, -1.3], size: ProductCaptureSize(width: 0.5, depth: 0.8, height: 0.96), yaw: rectangle, floorY: 0)
  let fronted = productCaptureFronted(live, previous: prior)
  check(near(fronted.yaw, prior) && fronted.size == ProductCaptureSize(width: 0.8, depth: 0.5, height: 0.96) && fronted.centre == live.centre,
        "fronted: the prior's yaw, width and depth swapped")
  check(productCaptureFronted(fronted, previous: prior) == fronted, "a fronted box stays as it is")
  // The three-miss declared box takes the prior's yaw when given one, the viewer's without.
  let declared = ProductCaptureSize(width: 0.74, depth: 0.78, height: 0.96)
  check(productCaptureDeclaredBox(seed: centre, floorY: 0, declared: declared, viewer: viewerAt90, previous: prior).map { near($0.yaw, prior) } == true,
        "declared box with the prior's yaw")
  check(productCaptureDeclaredBox(seed: centre, floorY: 0, declared: declared, viewer: viewerAt90).map { near($0.yaw, 0) } == true,
        "declared box facing the viewer")

  // The draft round trip: `priorBox` present, missing, malformed, and an append draft (whose prior is `appendBox`).
  let options: [String: Any] = ["templateId": "armchair", "againstWall": false, "bottomVisible": false,
                                "declared": ["width": 0.74, "depth": 0.78, "height": 0.96], "sizeConfirmed": true, "captureMode": "walk"]
  guard var header = ProductCaptureHeader.fromOptions(options, captureId: "4b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b", createdAt: Date(timeIntervalSince1970: 0),
                                                      deviceModel: "iPhone18,1") else { fatalError("FAIL: OC-14 header") }
  let pose: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  let frame = ProductCaptureFrameRecord(index: 0, segment: 0, role: "view", target: "front", part: nil, imageWidth: 8, imageHeight: 6, highResolution: true,
    depth: nil, maskWidth: nil, maskHeight: nil, intrinsics: [1, 1, 1, 1], transform: pose, light: nil, exposure: nil, sharpness: 1, timestamp: 0, auto: true).json
  guard let bare = productCaptureDraft(header, frames: [frame], segments: 1), let bareResumed = productCaptureResume(bare) else { fatalError("FAIL: OC-14 bare draft") }
  check(bare["priorBox"] == nil && bareResumed.header.priorBox == nil && productCapturePrior(bareResumed.header) == nil, "no lock yet: no priorBox")
  header.priorBox = ProductCapturePriorBox(box: live)
  guard let draft = productCaptureDraft(header, frames: [frame], segments: 1),
    let data = try? JSONSerialization.data(withJSONObject: draft), let reread = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
    let resumed = productCaptureResume(reread) else { fatalError("FAIL: OC-14 draft round trip") }
  check(resumed.header.priorBox == ProductCapturePriorBox(centre: [0.2, 0.48, -1.3], yaw: rectangle), "priorBox round trip")
  check(productCapturePrior(resumed.header) == resumed.header.priorBox, "a resume's prior is its priorBox")
  check(productCaptureManifest(header, frames: [frame])?["priorBox"] == nil, "the manifest never carries priorBox")
  var malformed = reread; malformed["priorBox"] = ["centre": [0, 0], "yaw": 0]
  check(productCaptureResume(malformed).map { $0.header.priorBox == nil } == true, "a malformed priorBox resumes with none")
  var append = header; append.append = true
  append.appendBox = ProductCaptureBox(centre: [0.25, 0.48, -1.2], size: declared, yaw: prior, floorY: 0).json
  guard let appendDraft = productCaptureDraft(append, frames: [frame], segments: 2), let appendResumed = productCaptureResume(appendDraft) else {
    fatalError("FAIL: OC-14 append draft")
  }
  check(productCapturePrior(appendResumed.header) == ProductCapturePriorBox(centre: [0.25, 0.48, -1.2], yaw: prior), "an append's prior is appendBox")

  // The gate: walk, a resume with the map, relocalised, the centre within 0.35 m: `prior`.
  let priorBox = ProductCapturePriorBox(centre: [0.2, 0.48, -1.3], yaw: prior)
  var gate = ProductCaptureFrontGate(prior: priorBox, walk: true, segment: 1, hasMap: true)
  check(gate.decided == nil && gate.previousYaw == nil, "the lock waits; no prior yaw before a decision")
  gate.track(state: "limited", reason: "relocalizing", at: 1)
  check(gate.box(centre: [0.3, 0.48, -1.2], at: 1.5) == nil, "a box before the relocalisation decides nothing")
  gate.track(state: "normal", reason: nil, at: 2)
  check(gate.previousYaw == nil, "relocalised but not yet checked: no prior yaw")
  check(gate.box(centre: [0.4, 0.48, -1.1], at: 2.5) == .prior && gate.decided == .prior, "0.28 m off: prior")
  check(gate.previousYaw == prior, "prior decided: Vision keeps the prior front")
  check(gate.fronted(live) == fronted, "the live box takes the prior's front")
  gate.track(state: "limited", reason: "excessive_motion", at: 20)
  check(gate.decided == .prior, "a decision stands")
  // Each failure gives the viewer: no map, the centre 0.5 m off, the relocalisation timeout.
  check(ProductCaptureFrontGate(prior: priorBox, walk: true, segment: 1, hasMap: false).decided == .viewer, "no map: viewer")
  var far = ProductCaptureFrontGate(prior: priorBox, walk: true, segment: 1, hasMap: true)
  far.track(state: "limited", reason: "relocalizing", at: 1); far.track(state: "normal", reason: nil, at: 2)
  check(far.box(centre: [0.7, 0.48, -1.3], at: 3) == .viewer && far.previousYaw == nil && far.fronted(live) == live, "0.5 m off: viewer")
  // ...and the stand-in made then faces the viewer, never the prior.
  check(productCaptureDeclaredBox(seed: centre, floorY: 0, declared: declared, viewer: viewerAt90, previous: far.previousYaw).map { near($0.yaw, 0) } == true,
        "0.5 m off: the box's yaw is the viewer's")
  // Relocalised, but no box after it within 10 s (Vision finds none again): viewer, the lock never waits forever.
  var silent = ProductCaptureFrontGate(prior: priorBox, walk: true, segment: 1, hasMap: true)
  silent.track(state: "limited", reason: "relocalizing", at: 0.5)
  check(silent.box(centre: [0.2, 0.48, -1.3], at: 1) == nil, "a box before the relocalisation")
  silent.track(state: "normal", reason: nil, at: 2)
  silent.track(state: "normal", reason: nil, at: 11.9)
  check(silent.decided == nil, "not yet 10 s after the relocalisation")
  silent.track(state: "normal", reason: nil, at: 12)
  check(silent.decided == .viewer, "no box 10 s after the relocalisation: viewer")
  // A box (a tap's seed) from before the relocalisation, fed after it with its own time, decides nothing, even 0.0 m off.
  var stale = ProductCaptureFrontGate(prior: priorBox, walk: true, segment: 1, hasMap: true)
  stale.track(state: "limited", reason: "relocalizing", at: 1)
  stale.track(state: "normal", reason: nil, at: 3)
  check(stale.box(centre: [0.2, 0.48, -1.3], at: 2) == nil && stale.box(centre: [0.2, 0.48, -1.3], at: 2) == nil, "a pre-relocalisation box, fed late")
  check(stale.decided == nil && stale.previousYaw == nil, "no prior from it")
  stale.track(state: "normal", reason: nil, at: 13)
  check(stale.decided == .viewer, "then the timeout: viewer")
  var late = ProductCaptureFrontGate(prior: priorBox, walk: true, segment: 1, hasMap: true)
  late.track(state: "limited", reason: "relocalizing", at: 0.5)
  check(late.box(centre: [0.2, 0.48, -1.3], at: 1) == nil, "waiting for the relocalisation")
  late.track(state: "limited", reason: "relocalizing", at: 10.9)
  check(late.decided == nil, "not yet 10 s after the first box")
  late.track(state: "limited", reason: "relocalizing", at: 11)
  check(late.decided == .viewer, "no relocalisation 10 s after the first box: viewer")
  late.track(state: "normal", reason: nil, at: 12)
  check(late.decided == .viewer && late.previousYaw == nil, "a late relocalisation changes nothing")
  // Turn and "İkisi" mode, a first session and no prior: always the viewer; a mode change while waiting declines.
  for (walk, segment, box) in [(false, 1, Optional(priorBox)), (true, 0, Optional(priorBox)), (true, 1, nil)] as [(Bool, Int, ProductCapturePriorBox?)] {
    check(ProductCaptureFrontGate(prior: box, walk: walk, segment: segment, hasMap: true).decided == .viewer, "viewer: walk \(walk) segment \(segment)")
  }
  var declined = ProductCaptureFrontGate(prior: priorBox, walk: true, segment: 1, hasMap: true)
  declined.decline()
  check(declined.decided == .viewer, "turn or both chosen while waiting: viewer")
  // A lock's front: `prior` only once decided so and when the box already has the prior's front ("Doğru" made while the
  // gate waited, or a box still facing the viewer, keeps `viewer`).
  check(gate.source(of: fronted) == .prior && gate.source(of: live) == .viewer, "the lock's front: prior only with the prior's front")
  check(far.source(of: fronted) == .viewer && declined.source(of: fronted) == .viewer, "a viewer gate: viewer")
  // A resume without the draft's map drops the earlier world's priorBox; with the map, a first session or an append keeps it.
  check(productCaptureSessionPriorBox(priorBox, segment: 1, hasMap: false, append: false) == nil, "no map: the old prior goes")
  check(productCaptureSessionPriorBox(priorBox, segment: 1, hasMap: true, append: false) == priorBox, "with the map: kept")
  check(productCaptureSessionPriorBox(priorBox, segment: 0, hasMap: false, append: false) == priorBox, "a first session: kept")
  check(productCaptureSessionPriorBox(priorBox, segment: 2, hasMap: false, append: true) == priorBox, "an append: its own rule")
  // The first lock becomes the prior only while every stored still is of this session, never in an append.
  let seg0: [String: Any] = ["index": 0, "segment": 0], seg1: [String: Any] = ["index": 1, "segment": 1]
  check(productCaptureMayKeepPrior(frames: [], segment: 0, append: false), "no still yet: the first lock is the prior")
  check(productCaptureMayKeepPrior(frames: [seg0], segment: 0, append: false), "stills of this session: yes")
  check(!productCaptureMayKeepPrior(frames: [seg0], segment: 1, append: false), "an older draft resumed: a later world's lock is not the prior")
  check(!productCaptureMayKeepPrior(frames: [seg0, seg1], segment: 1, append: false), "stills of an earlier world: no")
  check(!productCaptureMayKeepPrior(frames: [], segment: 0, append: true), "an append never writes it")
  check(ProductDiagnosticsVocabulary.schema["frontSource"] != nil, "the diagnostics take frontSource")
}

// MARK: - OC-14 template optional: `templateNone` (the fixture the jest parser test reads too)

do {
  let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("fixtures/product-capture-template-none.json")
  guard let data = try? Data(contentsOf: url), let shared = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
    let withNone = shared["withTemplateNone"] as? [String: Any], let without = shared["withoutTemplateNone"] as? [String: Any],
    let none = productCaptureResume(withNone), let plain = productCaptureResume(without) else { fatalError("FAIL: template-none fixture") }
  check(none.header.templateNone && !none.header.templateConfirmed && none.header.templateId == "armchair", "the fixture's draft goes on without a template")
  check(!plain.header.templateNone, "absent: false")
  // The draft, the manifest and a resume keep it.
  guard let draft = productCaptureDraft(none.header, frames: [], segments: 1), let again = productCaptureResume(draft) else { fatalError("FAIL: none round trip") }
  check(draft["templateNone"] as? Bool == true && again.header.templateNone, "draft round trip")
  check(productCaptureDraft(plain.header, frames: [], segments: 1)?["templateNone"] as? Bool == false, "written false without it")
  let pose: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  let frame = ProductCaptureFrameRecord(index: 0, segment: 0, role: "view", target: "front", part: nil, imageWidth: 8, imageHeight: 6, highResolution: true,
    depth: nil, maskWidth: nil, maskHeight: nil, intrinsics: [1, 1, 1, 1], transform: pose, light: nil, exposure: nil, sharpness: 1, timestamp: 0, auto: true).json
  guard let manifest = productCaptureManifest(none.header, frames: [frame]) else { fatalError("FAIL: none manifest") }
  check(manifest["templateNone"] as? Bool == true && manifest["templateConfirmed"] as? Bool == false && manifest["templateId"] as? String == "armchair",
        "the manifest: templateNone with the placeholder unconfirmed")
  // setNoTemplate / setTemplate: a template clears the flag; "none" is refused after a template.
  guard let goneOn = productCaptureWithNoTemplate(plain.header), goneOn.templateNone else { fatalError("FAIL: setNoTemplate") }
  guard let templated = productCaptureWithTemplate(goneOn, "four_leg_chair") else { fatalError("FAIL: setTemplate") }
  check(templated.templateConfirmed && !templated.templateNone && templated.templateId == "four_leg_chair", "setTemplate clears templateNone")
  check(productCaptureWithNoTemplate(templated) == nil, "setNoTemplate refused after setTemplate")
  check(productCaptureWithTemplate(goneOn, "sofa") == nil, "an unknown template refused")
  // A draft claiming both reads as templated (never "none" with a confirmed template).
  var both = withNone; both["templateConfirmed"] = true
  check(productCaptureResume(both).map { $0.header.templateConfirmed && !$0.header.templateNone } == true, "confirmed wins over templateNone")
}

// MARK: - OC-15 P2 §4 (C3): the photo set's stills, their upload copies and the bound product

do {
  // The still names: only NNN.jpg of a frame index (`\z`: no trailing line break).
  for name in ["000.jpg", "039.jpg"] { check(isProductDepthStillFile(name), "still file \(name)") }
  for name in ["040.jpg", "000.ai.jpg", "000.depth", "00.jpg", "000.jpeg", "000.JPG", "../000.jpg", "upload/000.jpg", "000.jpg\n"] {
    check(!isProductDepthStillFile(name), "not a still file \(name)")
  }
  // The pure size rule (fake encoder: bytes by scale and quality).
  let cap = ProductCaptureUploadLimits.maxBytes, target = ProductCaptureUploadLimits.targetBytes
  check(cap == 2_048_000 && ProductCaptureUploadLimits.qualities.first == 0.85 && ProductCaptureUploadLimits.longEdge == 2048, "limits")
  var asked: [(Double, CGFloat)] = []
  let first = productCaptureFitJpeg(longEdge: 2048) { scale, quality in asked.append((scale, quality)); return Data(count: quality > 0.8 ? target + 1 : target) }
  check(first?.scale == 1 && first?.data.count == target && asked.count == 2, "the first quality at the target is taken: \(asked)")
  asked = []
  let underCap = productCaptureFitJpeg(longEdge: 2048) { scale, quality in asked.append((scale, quality)); return Data(count: quality > 0.8 ? cap : cap + 1) }
  check(underCap?.scale == 1 && underCap?.data.count == cap && asked.count == ProductCaptureUploadLimits.qualities.count,
        "no quality at the target: the best one under the cap")
  let scaled = productCaptureFitJpeg(longEdge: 2048) { scale, _ in Data(count: scale > 0.9 ? cap + 1 : target) }
  check(scaled.map { near($0.scale, 0.85) } == true, "nothing under the cap at full size: scaled by 0.85 \(String(describing: scaled?.scale))")
  check(productCaptureFitJpeg(longEdge: 2048) { _, _ in Data(count: cap + 1) } == nil, "nothing ever fits: nil (the loop ends)")
  check(productCaptureFitJpeg(longEdge: 2048) { _, _ in nil } == nil, "nothing encodes: nil")

  // A JPEG's frame marker, walking the segments up to the scan (a byte search could hit one inside an ICC payload).
  func frameMarker(_ data: Data) -> UInt8? {
    let b = [UInt8](data)
    guard b.count > 4, b[0] == 0xFF, b[1] == 0xD8 else { return nil }
    var i = 2
    while i + 3 < b.count {
      guard b[i] == 0xFF else { return nil }
      let marker = b[i + 1]
      if marker == 0xFF { i += 1; continue }
      if (0xC0...0xCF).contains(marker) && marker != 0xC4 && marker != 0xC8 && marker != 0xCC { return marker }
      if marker == 0xDA { return nil }
      i += 2 + (Int(b[i + 2]) << 8 | Int(b[i + 3]))
    }
    return nil
  }
  func properties(_ data: Data) -> [String: Any] {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
      let values = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [String: Any] else { return [:] }
    return values
  }
  func noMetadata(_ data: Data) -> Bool {
    let values = properties(data)
    let tiff = values[kCGImagePropertyTIFFDictionary as String] as? [String: Any]
    return values[kCGImagePropertyGPSDictionary as String] == nil && values[kCGImagePropertyMakerAppleDictionary as String] == nil
      && tiff?[kCGImagePropertyTIFFMake as String] == nil && tiff?[kCGImagePropertyTIFFModel as String] == nil
  }
  func pose(cameraUp: SIMD3<Double>) -> [Double] {
    let x: SIMD3<Double>, y: SIMD3<Double>
    switch cameraUp {
    case SIMD3(0, 1, 0): x = SIMD3(1, 0, 0); y = SIMD3(0, 1, 0)
    case SIMD3(1, 0, 0): x = SIMD3(0, 1, 0); y = SIMD3(-1, 0, 0)
    case SIMD3(0, -1, 0): x = SIMD3(-1, 0, 0); y = SIMD3(0, -1, 0)
    default: x = SIMD3(0, -1, 0); y = SIMD3(1, 0, 0)
    }
    let z = simd_cross(x, y)
    return [x.x, x.y, x.z, 0, y.x, y.y, y.z, 0, z.x, z.y, z.z, 0, 0, 1.2, 0, 1]
  }
  let context = CIContext()
  guard let space = CGColorSpace(name: CGColorSpace.sRGB) else { fatalError("FAIL: sRGB") }
  // A 12 MP still of noise (so the quality ladder and the scale step really run), as the camera stores it.
  guard let noise = CIFilter(name: "CIRandomGenerator")?.outputImage?.cropped(to: CGRect(x: 0, y: 0, width: 4032, height: 3024)),
    let noisy = context.jpegRepresentation(of: noise, colorSpace: space, options: [:]) else { fatalError("FAIL: noise still") }
  // A small still written WITH GPS and maker data: none of it may reach the upload copy.
  let flat = CIImage(color: CIColor(red: 0.3, green: 0.5, blue: 0.2)).cropped(to: CGRect(x: 0, y: 0, width: 400, height: 200))
  guard let flatPixels = context.createCGImage(flat, from: flat.extent, format: .RGBA8, colorSpace: space) else { fatalError("FAIL: flat pixels") }
  let tagged = NSMutableData()
  guard let destination = CGImageDestinationCreateWithData(tagged, "public.jpeg" as CFString, 1, nil) else { fatalError("FAIL: tagged") }
  let tags: [CFString: Any] = [
    kCGImageDestinationLossyCompressionQuality: 0.9,
    kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 41.0, kCGImagePropertyGPSLatitudeRef: "N",
                                    kCGImagePropertyGPSLongitude: 29.0, kCGImagePropertyGPSLongitudeRef: "E"] as [CFString: Any],
    kCGImagePropertyTIFFDictionary: [kCGImagePropertyTIFFMake: "Apple", kCGImagePropertyTIFFModel: "iPhone 15 Pro"] as [CFString: Any],
  ]
  CGImageDestinationAddImage(destination, flatPixels, tags as CFDictionary)
  check(CGImageDestinationFinalize(destination), "tagged still written")
  let small = tagged as Data
  check(!noMetadata(small), "the test still does carry GPS and maker data")

  // The encode alone: a 12 MP flat still held upright in portrait (turns 3) is 1536 x 2048 (fits at full size); the small
  // one turned once swaps its sides and is never enlarged.
  let big = CIImage(color: CIColor(red: 0.6, green: 0.4, blue: 0.2)).cropped(to: CGRect(x: 0, y: 0, width: 4032, height: 3024))
  guard let bigJpeg = context.jpegRepresentation(of: big, colorSpace: space, options: [:]),
    let upright = productCaptureUploadImage(jpeg: bigJpeg, turns: 3, context: context) else { fatalError("FAIL: upright encode") }
  check(upright.width == 1536 && upright.height == 2048, "12 MP portrait: 1536 x 2048 \(upright.width)x\(upright.height)")
  guard let swapped = productCaptureUploadImage(jpeg: small, turns: 1, context: context), let swappedImage = CIImage(data: swapped.data)
  else { fatalError("FAIL: swapped encode") }
  check(swapped.width == 200 && swapped.height == 400 && Int(swappedImage.extent.width) == 200 && Int(swappedImage.extent.height) == 400,
        "turns 1 swaps width and height, never enlarged \(swapped.width)x\(swapped.height)")
  check(frameMarker(swapped.data) == 0xC0 && noMetadata(swapped.data), "baseline (SOF0), no GPS or maker data copied")
  check(productCaptureUploadImage(jpeg: Data([1, 2, 3]), turns: 0, context: context) == nil, "not a JPEG")

  // The store.
  let tmp = ProcessInfo.processInfo.environment["TMPDIR"] ?? ""
  check(!tmp.isEmpty, "TMPDIR is required for the photo-set store check (run it through run-host-tests.sh)")
  let root = URL(fileURLWithPath: tmp, isDirectory: true).appendingPathComponent("product-stills-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let store = ProductDepthCaptureStore(root: root)
  let owner = "vendor-user-1", id = "5c6d7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b", product = "9A1B2C3D-4E5F-4A6B-8C7D-0E1F2A3B4C5D"
  let options: [String: Any] = ["templateId": "box_cabinet", "againstWall": false, "bottomVisible": false, "declared": NSNull(),
                                "materialHints": [String: String](), "declaredUnseen": [String](), "templateNone": true, "productId": product]
  guard let header = ProductCaptureHeader.fromOptions(options, captureId: id, createdAt: Date(timeIntervalSince1970: 0), deviceModel: "iPhone15,3")
  else { fatalError("FAIL: stills header") }
  // §14.2: the product, lowercased; anything but a UUID string is dropped and the start still goes on.
  check(header.productId == product.lowercased(), "productId lowercased \(String(describing: header.productId))")
  let bads: [Any] = ["not-a-uuid", "../\(product)", 42, NSNull()]
  for bad in bads {
    let dropped = ProductCaptureHeader.fromOptions(options.merging(["productId": bad]) { $1 }, captureId: id, createdAt: Date(), deviceModel: "x")
    check(dropped != nil && dropped?.productId == nil, "a bad productId is dropped, the header kept: \(bad)")
  }
  var noProduct = options; noProduct.removeValue(forKey: "productId")
  check(ProductCaptureHeader.fromOptions(noProduct, captureId: id, createdAt: Date(), deviceModel: "x")?.productId == nil, "absent: nil")
  guard let draft = productCaptureDraft(header, frames: [], segments: 1), let resumed = productCaptureResume(draft) else { fatalError("FAIL: productId draft") }
  check(draft["productId"] as? String == product.lowercased() && resumed.header.productId == product.lowercased(), "draft round trip")
  var plain = header; plain.productId = nil
  check(productCaptureDraft(plain, frames: [], segments: 1)?["productId"] == nil, "absent from the draft without one")
  func record(_ index: Int, _ transform: [Double], width: Int, height: Int) -> [String: Any] {
    ProductCaptureFrameRecord(index: index, segment: 0, role: "view", target: "manual", part: nil, imageWidth: width, imageHeight: height, highResolution: true,
      depth: nil, maskWidth: nil, maskHeight: nil, intrinsics: [1, 1, 1, 1], transform: transform, light: nil, exposure: nil, sharpness: 0.5,
      timestamp: Double(index), auto: false).json
  }
  // Frames 0 (noise, portrait held upright), 1 (small, landscape) and 2 (a symbolic link to a file outside); 003.jpg is in
  // no frame.
  guard let manifest = productCaptureManifest(header, frames: [record(0, pose(cameraUp: SIMD3(-1, 0, 0)), width: 4032, height: 3024),
                                                               record(1, pose(cameraUp: SIMD3(0, 1, 0)), width: 400, height: 200),
                                                               record(2, pose(cameraUp: SIMD3(0, 1, 0)), width: 400, height: 200)])
  else { fatalError("FAIL: stills manifest") }
  check(manifest["productId"] as? String == product.lowercased(), "the manifest keeps the product")
  let folder = try store.create(owner, captureId: id)
  try ProductDepthCaptureStore.writeFrame(in: folder, index: 0, jpeg: noisy, depth: nil, confidence: nil, mask: nil)
  try ProductDepthCaptureStore.writeFrame(in: folder, index: 1, jpeg: small, depth: nil, confidence: nil, mask: nil)
  let outside = root.appendingPathComponent("outside.jpg")
  try small.write(to: outside)
  try FileManager.default.createSymbolicLink(at: folder.appendingPathComponent("002.jpg"), withDestinationURL: outside)
  try small.write(to: folder.appendingPathComponent("003.jpg"))
  try ProductDepthCaptureStore.writeFinished(in: folder, manifest: manifest, worldMap: Data([7]))
  do { _ = try store.listStills(owner, captureId: id); check(false, "listed while the host writes") }
  catch { check((error as? ProductDepthStoreError) == .busy, "list busy while active: \(error)") }
  do { _ = try store.prepareUploadStills(owner, captureId: id, indices: [0]); check(false, "prepared while the host writes") }
  catch { check((error as? ProductDepthStoreError) == .busy, "prepare busy while active: \(error)") }
  do { try store.clearUploadStills(owner, captureId: id); check(false, "cleared while the host writes") }
  catch { check((error as? ProductDepthStoreError) == .busy, "clear busy while active: \(error)") }
  store.release(folder, discard: false)
  let stills = try store.listStills(owner, captureId: id)
  check(stills.map { $0["index"] as? Int } == [0, 1], "only the manifest's regular stills (no link, no 003): \(stills.map { $0["name"] ?? "" })")
  check(stills.map { $0["turns"] as? Int } == [3, 0], "turns: portrait held upright 3, landscape 0")
  check(stills.allSatisfy { ($0["uri"] as? String)?.hasPrefix("file://") == true && ($0["uri"] as? String)?.hasSuffix("/\(id)/\($0["name"] as? String ?? "?")") == true },
        "file URIs of the originals")
  check(stills.first?["width"] as? Int == 4032 && stills.first?["role"] as? String == "view" && stills.first?["auto"] as? Bool == false
        && stills.first?["face"] == nil, "row fields")
  check(try store.list(owner).first?["productId"] as? String == product.lowercased(), "list() returns the product")
  // Guards: a path id, another owner, a draft.
  do { _ = try store.listStills(owner, captureId: "../\(id)"); check(false, "a path was accepted") }
  catch { check((error as? ProductDepthStoreError) == .invalidArgument, "bad id: \(error)") }
  do { _ = try store.listStills("other-owner", captureId: id); check(false, "another owner's capture was listed") }
  catch { check((error as? ProductDepthStoreError) == .notFound, "other owner: \(error)") }
  let draftId = "6c6d7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b"
  let draftFolder = try store.create(owner, captureId: draftId)
  try ProductDepthCaptureStore.writeFrame(in: draftFolder, index: 0, jpeg: small, depth: nil, confidence: nil, mask: nil)
  store.release(draftFolder, discard: false)
  do { _ = try store.listStills(owner, captureId: draftId); check(false, "a draft was listed") }
  catch { check((error as? ProductDepthStoreError) == .notFound, "draft list: \(error)") }
  do { _ = try store.prepareUploadStills(owner, captureId: draftId, indices: [0]); check(false, "a draft was prepared") }
  catch { check((error as? ProductDepthStoreError) == .notFound, "draft prepare: \(error)") }

  // Prepare: the copies in the order asked, upright, inside 2048 px, under the cap, baseline, no metadata.
  let upload = folder.appendingPathComponent("upload", isDirectory: true)
  let copies = try store.prepareUploadStills(owner, captureId: id, indices: [1, 0], context: context)
  check(copies.map { $0["index"] as? Int } == [1, 0], "in the order asked")
  for copy in copies {
    guard let uri = copy["uri"] as? String, let url = URL(string: uri), let data = try? Data(contentsOf: url), let bytes = copy["bytes"] as? Int,
      let width = copy["width"] as? Int, let height = copy["height"] as? Int, let decoded = CIImage(data: data) else { check(false, "copy \(copy)"); continue }
    check(uri.hasSuffix("/\(id)/upload/\(String(format: "%03d", copy["index"] as? Int ?? -1)).jpg"), "upload URI \(uri)")
    check(bytes == data.count && bytes <= ProductCaptureUploadLimits.maxBytes, "under the cap: \(bytes)")
    check(max(width, height) <= 2048 && Int(decoded.extent.width) == width && Int(decoded.extent.height) == height, "inside 2048 px: \(width)x\(height)")
    check(frameMarker(data) == 0xC0, "baseline SOF0")
    check(noMetadata(data), "no GPS or maker data")
  }
  check(copies.first?["width"] as? Int == 400 && copies.first?["height"] as? Int == 200, "landscape small still: as it is, never enlarged")
  check((copies.last?["width"] as? Int ?? 0) < (copies.last?["height"] as? Int ?? 0), "portrait still turned upright")
  check(try store.listFiles(owner, captureId: id).isEmpty, "upload/ is not in listFiles")
  check(try store.listStills(owner, captureId: id).count == 2, "upload/ is not in listStills")
  // A new prepare clears the earlier copies first.
  _ = try store.prepareUploadStills(owner, captureId: id, indices: [1], context: context)
  check(!FileManager.default.fileExists(atPath: upload.appendingPathComponent("000.jpg").path)
        && FileManager.default.fileExists(atPath: upload.appendingPathComponent("001.jpg").path), "prepare clears upload/ first")
  // Bad indices (a link, a still in no frame, ...) are refused before anything is touched: the earlier copy stays.
  let kept = try Data(contentsOf: upload.appendingPathComponent("001.jpg"))
  for bad in [[Int](), [1, 1], [2], [0, 2], [3], [40], Array(0..<13)] {
    do { _ = try store.prepareUploadStills(owner, captureId: id, indices: bad, context: context); check(false, "prepared \(bad)") }
    catch { check((error as? ProductDepthStoreError) == .invalidArgument, "bad indices \(bad): \(error)") }
  }
  check((try? Data(contentsOf: upload.appendingPathComponent("001.jpg"))) == kept, "refused indices leave the earlier copies untouched")
  // A listed still that does not decode (here not a JPEG) is ENCODE_FAILED and leaves no upload/.
  let original1 = try Data(contentsOf: folder.appendingPathComponent("001.jpg"))
  try Data([1, 2, 3]).write(to: folder.appendingPathComponent("001.jpg"))
  do { _ = try store.prepareUploadStills(owner, captureId: id, indices: [1], context: context); check(false, "prepared a broken still") }
  catch { check((error as? ProductDepthStoreError) == .encodeFailed && !FileManager.default.fileExists(atPath: upload.path), "broken still: \(error)") }
  try original1.write(to: folder.appendingPathComponent("001.jpg"))
  // A symbolic link named upload (to a folder outside) is unlinked itself, never followed: clear and prepare still work.
  let elsewhere = root.appendingPathComponent("elsewhere", isDirectory: true)
  try FileManager.default.createDirectory(at: elsewhere, withIntermediateDirectories: true)
  try Data([5]).write(to: elsewhere.appendingPathComponent("keep.txt"))
  try FileManager.default.createSymbolicLink(at: upload, withDestinationURL: elsewhere)
  try store.clearUploadStills(owner, captureId: id)
  check((try? FileManager.default.attributesOfItem(atPath: upload.path)) == nil
        && FileManager.default.fileExists(atPath: elsewhere.appendingPathComponent("keep.txt").path), "clear unlinks the link, the target untouched")
  try FileManager.default.createSymbolicLink(at: upload, withDestinationURL: elsewhere)
  _ = try store.prepareUploadStills(owner, captureId: id, indices: [1], context: context)
  check((try? FileManager.default.attributesOfItem(atPath: upload.path))?[.type] as? FileAttributeType == .typeDirectory
        && !FileManager.default.fileExists(atPath: elsewhere.appendingPathComponent("001.jpg").path), "prepare replaces the link with a real folder")
  // Clear removes upload/; clearing again is fine.
  _ = try store.prepareUploadStills(owner, captureId: id, indices: [1], context: context)
  try store.clearUploadStills(owner, captureId: id)
  check(!FileManager.default.fileExists(atPath: upload.path), "clear removes upload/")
  try store.clearUploadStills(owner, captureId: id)
  // An append clears upload/ too.
  _ = try store.prepareUploadStills(owner, captureId: id, indices: [1], context: context)
  let appended = try store.prepareAppend(owner, captureId: id)
  check(!FileManager.default.fileExists(atPath: upload.path), "prepareAppend clears upload/")
  check(appended["productId"] as? String == product.lowercased(), "the append draft keeps the product")
} catch {
  check(false, "photo-set store test threw \(error)")
}

print("ProductCaptureMathTests: OK")
  }
}
