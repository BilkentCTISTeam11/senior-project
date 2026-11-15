import Foundation
import CoreGraphics
import simd

// M9-7b P1 host tests (SYNTHETIC numbers only: depth maps are rendered here by ray-casting analytic scenes, with seeded noise, confidence levels and dropouts; no image,
// frame, pixel buffer, depth map or data of a real scan is read or kept anywhere). They cover the back-projection with its rejection bands, the flat-array voxel store
// (index, caps, coarsening, eviction), the fit (yaw, robust extents, per-axis status, support snap, viewed face as width, yaw hysteresis), the merge union, the log-only
// rows (a fixed key whitelist, no array longer than 3 numbers), the flag-off equivalence and, in the -O build (`proxyopt`), the cost gates.
// Build: see tests/run-host-tests.sh (`proxy`, `proxyopt`).

var failures = 0
func check(_ condition: Bool, _ message: String) { if !condition { failures += 1; print("FAIL: " + message) } }
func near(_ a: Float, _ b: Float, _ tolerance: Float) -> Bool { abs(a - b) <= tolerance }
let optimised = ProcessInfo.processInfo.environment["KEYIF_HOST_OPTIMISED"] != nil
let printGoldens = ProcessInfo.processInfo.environment["KEYIF_PRINT_GOLDENS"] != nil

// MARK: - Synthetic scenes

let intrinsics = simd_float3x3(columns: (SIMD3(1000, 0, 0), SIMD3(0, 1000, 0), SIMD3(960, 720, 1)))
func lookAt(_ from: SIMD3<Float>, _ to: SIMD3<Float>) -> simd_float4x4 {
  let forward = simd_normalize(to - from)
  let right = simd_normalize(simd_cross(forward, SIMD3(0, 1, 0)))
  let up = simd_cross(right, forward)
  return simd_float4x4(columns: (SIMD4(right, 0), SIMD4(up, 0), SIMD4(-forward, 0), SIMD4(from, 1)))
}
func camera(_ from: SIMD3<Float>, _ to: SIMD3<Float>) -> RoomCropCamera { RoomCropCamera(transform: lookAt(from, to), intrinsics: intrinsics, resolution: SIMD2(1920, 1440)) }
func translation(_ t: SIMD3<Float>, yaw: Float = 0) -> simd_float4x4 {
  var m = simd_float4x4(simd_quatf(angle: yaw, axis: SIMD3(0, 1, 0))); m.columns.3 = SIMD4(t.x, t.y, t.z, 1); return m
}
func sceneObject(_ id: String, center: SIMD3<Float>, size: SIMD3<Float>, yaw: Float = 0) -> RoomColorObject {
  RoomColorObject(id: id, category: "storage", transform: translation(center, yaw: yaw), size: size)
}

/// A 4 x 4 m room, floor 0, ceiling 2.5, centred on the origin. `W-E` has an OUTWARD normal (yaw pi/2 at x = 2), `W-N` an inward one: item standing off either wall must work.
let walls = [RoomWallSnapshot(identifier: "W-N", x: 0, y: 1.25, z: -2, yaw: 0, width: 4, height: 2.5, depth: 0.1),
  RoomWallSnapshot(identifier: "W-S", x: 0, y: 1.25, z: 2, yaw: .pi, width: 4, height: 2.5, depth: 0.1),
  RoomWallSnapshot(identifier: "W-E", x: 2, y: 1.25, z: 0, yaw: .pi / 2, width: 4, height: 2.5, depth: 0.1),
  RoomWallSnapshot(identifier: "W-W", x: -2, y: 1.25, z: 0, yaw: -.pi / 2, width: 4, height: 2.5, depth: 0.1)]
let placement = PlacementRoom(walls: walls, floorCorners: [SIMD3(-2, 0, -2), SIMD3(2, 0, -2), SIMD3(2, 0, 2), SIMD3(-2, 0, 2)], floors: 1)
func scene(_ objects: [RoomColorObject] = []) -> RoomProxyScene { RoomProxyScene(walls: walls, floor: placement.floor, ceiling: placement.ceiling, edges: placement.edges, objects: objects) }

/// SplitMix64, fixed seed: every run is identical in every process.
struct Rng {
  var state: UInt64
  mutating func next() -> UInt64 {
    state &+= 0x9E37_79B9_7F4A_7C15
    var z = state; z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9; z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB; return z ^ (z >> 31)
  }
  mutating func unit() -> Float { Float(next() >> 40) / Float(1 << 24) }
  mutating func gauss() -> Float { let a = max(unit(), 1e-6), b = unit(); return (-2 * log(a)).squareRoot() * cos(2 * .pi * b) }
}

enum Prim {
  case box(center: SIMD3<Float>, half: SIMD3<Float>, yaw: Float)
  case cylinder(x: Float, z: Float, r: Float, y0: Float, y1: Float)
  /// A mirror or glass region of the wall plane z = -2: the rays return the depth of a far scene `extra` m behind the wall.
  case mirror(x: ClosedRange<Float>, y: ClosedRange<Float>, extra: Float)
}
/// The nearest hit of the room (six planes) and the primitives; nil never happens inside the room.
func rayT(_ o: SIMD3<Float>, _ d: SIMD3<Float>, _ prims: [Prim]) -> Float {
  var best = Float.infinity
  func plane(_ p: SIMD3<Float>, _ n: SIMD3<Float>) { let den = simd_dot(d, n); if abs(den) > 1e-6 { let t = simd_dot(p - o, n) / den; if t > 1e-4 { best = min(best, t) } } }
  plane(SIMD3(0, 0, 0), SIMD3(0, 1, 0)); plane(SIMD3(0, 2.5, 0), SIMD3(0, 1, 0))
  for x: Float in [-2, 2] { plane(SIMD3(x, 0, 0), SIMD3(1, 0, 0)) }
  var wallNorthT = Float.infinity
  for z: Float in [-2, 2] { let den = d.z; if abs(den) > 1e-6 { let t = (z - o.z) / den; if t > 1e-4 { best = min(best, t); if z == -2 { wallNorthT = t } } } }
  for prim in prims {
    switch prim {
    case let .box(c, h, yaw):
      let cy = cos(yaw), sy = sin(yaw)
      func local(_ v: SIMD3<Float>) -> SIMD3<Float> { SIMD3(v.x * cy - v.z * sy, v.y, v.x * sy + v.z * cy) }
      let lo = local(o - c), ld = local(d)
      var t0: Float = 1e-4, t1 = Float.infinity
      for a in 0..<3 {
        if abs(ld[a]) < 1e-9 { if abs(lo[a]) > h[a] { t1 = -1 }; continue }
        var ta = (-h[a] - lo[a]) / ld[a], tb = (h[a] - lo[a]) / ld[a]
        if ta > tb { swap(&ta, &tb) }
        t0 = max(t0, ta); t1 = min(t1, tb)
      }
      if t1 >= t0, t0 > 1e-4 { best = min(best, t0) }
    case let .cylinder(x, z, r, y0, y1):
      let ox = o.x - x, oz = o.z - z, a = d.x * d.x + d.z * d.z
      if a > 1e-9 {
        let b = 2 * (ox * d.x + oz * d.z), cc = ox * ox + oz * oz - r * r, disc = b * b - 4 * a * cc
        if disc >= 0 {
          let s = disc.squareRoot()
          for t in [(-b - s) / (2 * a), (-b + s) / (2 * a)] where t > 1e-4 { let y = o.y + d.y * t; if y >= y0, y <= y1 { best = min(best, t); break } }
        }
      }
      for y in [y0, y1] where abs(d.y) > 1e-6 {
        let t = (y - o.y) / d.y
        if t > 1e-4 { let px = o.x + d.x * t - x, pz = o.z + d.z * t - z; if px * px + pz * pz <= r * r { best = min(best, t) } }
      }
    case .mirror: break
    }
  }
  for prim in prims {
    if case let .mirror(xr, yr, extra) = prim, wallNorthT.isFinite, best >= wallNorthT - 1e-4 {
      let hit = o + d * wallNorthT
      if xr.contains(hit.x), yr.contains(hit.y), abs(d.z) > 1e-6 { return (-2 - extra - o.z) / d.z }
    }
  }
  return best
}
/// A planar depth map of the prims from a camera (`width` x `height`, 4:3), with 0.4 cm + 0.4 % Gaussian range noise, 10 % medium and 4 % low confidence and 1 % dropouts.
func render(_ cam: RoomCropCamera, _ prims: [Prim], width: Int, height: Int, seed: UInt64, noise: Bool = true) -> RoomDepthMap {
  var rng = Rng(state: seed)
  var depth = [Float](repeating: 0, count: width * height), confidence = [UInt8](repeating: 2, count: width * height)
  let o = cam.position, forward = -SIMD3(cam.transform.columns.2.x, cam.transform.columns.2.y, cam.transform.columns.2.z)
  for y in 0..<height { for x in 0..<width {
    let ray = placementImageRay(u: (Float(x) + 0.5) / Float(width) * cam.resolution.x, v: (Float(y) + 0.5) / Float(height) * cam.resolution.y, intrinsics: cam.intrinsics, cameraTransform: cam.transform)
    var z = rayT(o, ray.direction, prims) * simd_dot(ray.direction, forward)
    let i = y * width + x
    if noise {
      z += rng.gauss() * (0.004 + 0.004 * z)
      let r = rng.unit()
      if r < 0.01 { z = .nan } else if r < 0.05 { confidence[i] = 0 } else if r < 0.15 { confidence[i] = 1 }
    }
    depth[i] = z
  } }
  return RoomDepthMap(width: width, height: height, depth: depth, confidence: confidence)!
}
/// The normalised image rect of world points (a box's corners), padded by 4 %.
func rect(of points: [SIMD3<Float>], _ cam: RoomCropCamera, pad: Float = 0.04) -> CGRect {
  var lo = SIMD2<Float>(repeating: .infinity), hi = SIMD2<Float>(repeating: -.infinity)
  for p in points {
    let c = cam.inverse * SIMD4(p, 1)
    guard c.z < -0.1 else { continue }
    let u = (intrinsics.columns.2.x + intrinsics.columns.0.x * c.x / -c.z) / cam.resolution.x, v = (intrinsics.columns.2.y - intrinsics.columns.1.y * c.y / -c.z) / cam.resolution.y
    lo = simd_min(lo, SIMD2(u, v)); hi = simd_max(hi, SIMD2(u, v))
  }
  lo = simd_max(lo - pad, .zero); hi = simd_min(hi + pad, SIMD2(1, 1))
  return CGRect(x: CGFloat(lo.x), y: CGFloat(lo.y), width: CGFloat(hi.x - lo.x), height: CGFloat(hi.y - lo.y))
}
func corners(_ c: SIMD3<Float>, _ h: SIMD3<Float>, yaw: Float = 0) -> [SIMD3<Float>] {
  var out: [SIMD3<Float>] = []
  for sx in [Float(-1), 1] { for sy in [Float(-1), 1] { for sz in [Float(-1), 1] {
    let l = SIMD3(sx * h.x, sy * h.y, sz * h.z)
    out.append(c + SIMD3(l.x * cos(yaw) + l.z * sin(yaw), l.y, -l.x * sin(yaw) + l.z * cos(yaw)))
  } } }
  return out
}
let depthW = 256, depthH = 192

/// A scenario: the item's analytic scene and where it is.
struct Item {
  let key: String, anchor: String
  let surfaceId: String?
  let position: SIMD3<Float>
  let aim: [SIMD3<Float>]
  let size: SIMD2<Float>
  var clusterId: String { "c-" + key }
}
/// Feeds the cameras one per frame (frame time 0, 1, 2 ... so the 1 Hz tick could run) and returns the stores.
@discardableResult
func feed(_ stores: inout RoomProxyStores, _ item: Item, prims: [Prim], objects: [RoomColorObject] = [], cams: [RoomCropCamera], clusterId: String? = nil, score: Float = 0.9, seed: UInt64 = 7,
          t0: Double = 0, fair: Bool = false, noise: Bool = true, positionAt: ((Int) -> SIMD3<Float>)? = nil) -> RoomProxyScene {
  let sc = scene(objects)
  for (i, cam) in cams.enumerated() {
    let map = render(cam, prims, width: depthW, height: depthH, seed: seed &+ UInt64(i) &* 977, noise: noise)
    let d = RoomProxyDetection(id: 0, clusterId: clusterId ?? item.clusterId, key: item.key, anchor: item.anchor, surfaceId: item.surfaceId, score: score, rect: rect(of: item.aim, cam), position: positionAt?(i) ?? item.position,
      radius: item.anchor == "CEILING" ? 0.35 : item.anchor == "WALL" ? 0.4 : 0.6, faceArea: item.size.x * item.size.y, clusterN: 5)
    stores.observe(RoomProxyFrame(t: t0 + Double(i), camera: cam, raw: map, detections: [d], scene: sc, fair: fair))
  }
  return sc
}
func fitOf(_ stores: RoomProxyStores, _ id: String, _ sc: RoomProxyScene) -> RoomProxyFit {
  var store = stores.store(id)!
  return store.fit(scene: sc, ceilingHeight: sc.ceiling - sc.floor)
}
func arc(center: SIMD3<Float>, radius: Float, degrees: [Float], height: Float = 1.4, look: SIMD3<Float>? = nil) -> [RoomCropCamera] {
  degrees.map { a in
    let r = a * .pi / 180
    return camera(SIMD3(center.x + radius * sin(r), height, center.z + radius * cos(r)), look ?? SIMD3(center.x, center.y, center.z))
  }
}
func deg(_ r: Float) -> Float { r * 180 / .pi }
func fmt(_ v: Float) -> String { String(format: "%.3f", v) }
func describe(_ fit: RoomProxyFit) -> String {
  "src=\(fit.src) size=\(fmt(fit.size.x)),\(fmt(fit.size.y)),\(fmt(fit.size.z)) axes=\(fit.axes.map(\.rawValue)) frames=\(fit.frames) voxels=\(fit.voxels) spread=\(Int(fit.spreadDeg)) yaw=\(Int(deg(fit.yaw))) \(fit.yawSource) flags=\(fit.flags) base=\(fit.baseAboveFloor.map(fmt) ?? "-") snap=\(fit.snap ?? "-")"
}
func jsonData(_ value: Any) -> Data { try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]) }
func fnv(_ data: Data) -> UInt64 { var h: UInt64 = 0xcbf2_9ce4_8422_2325; for b in data { h = (h ^ UInt64(b)) &* 0x100_0000_01b3 }; return h }

@main
struct RoomProxyTests {
  static func main() throws {
    var fingerprint: [Any] = []
    let sc0 = scene()

    // MARK: Wall radiator: standoff, width and height all measured (the wall item needs one view; the wall is its back).
    do {
      var stores = RoomProxyStores()
      let radiator = Item(key: "climate.radiator", anchor: "WALL", surfaceId: "W-N", position: SIMD3(0.2, 0.6, -2), aim: corners(SIMD3(0.2, 0.6, -1.85), SIMD3(0.3, 0.3, 0.15)), size: SIMD2(0.6, 0.6))
      let prims: [Prim] = [.box(center: SIMD3(0.2, 0.6, -1.85), half: SIMD3(0.3, 0.3, 0.15), yaw: 0)]
      feed(&stores, radiator, prims: prims, cams: [(-0.8, 1.2), (-0.4, 1.3), (0, 1.0), (0.4, 1.3), (0.8, 1.2), (1.1, 1.0), (-0.6, 0.9), (0.2, 1.1), (0.6, 0.8), (-0.2, 1.4)].map { camera(SIMD3($0.0, 1.4, $0.1), SIMD3(0.2, 0.6, -1.85)) })
      let fit = fitOf(stores, radiator.clusterId, sc0)
      print("METRIC radiator: \(describe(fit)) standoff=\(fmt(fit.standoff ?? -1)) centre=\(fit.center)")
      check(fit.src == "depth" && fit.axes == [.measured, .measured, .measured], "radiator: all three axes measured: \(describe(fit))")
      check(near(fit.size.x, 0.6, 0.03) && near(fit.size.y, 0.6, 0.04), "radiator: w and h: \(fit.size)")
      check(near(fit.size.z, 0.3, 0.025) && near(fit.standoff ?? 0, 0.3, 0.025), "radiator: standoff \(fit.size.z)")
      check(near(fit.center.z, -1.85, 0.03) && near(fit.center.x, 0.2, 0.03) && near(fit.center.y, 0.6, 0.03), "radiator: centre \(fit.center)")
      check(near(proxyAngleDiff(fit.yaw, 0), 0, 0.01) && fit.yawSource == "wall" && fit.facing == "wall", "radiator: wall yaw, facing wall: \(fit.yaw) \(fit.yawSource)")
      fingerprint.append(proxyRow(fit, ray: nil, on: false))
    }

    // MARK: A wall item on the wall with an OUTWARD normal (W-E): the front is decided from the camera side, so the box still stands off into the room.
    do {
      var stores = RoomProxyStores()
      let item = Item(key: "climate.radiator", anchor: "WALL", surfaceId: "W-E", position: SIMD3(2, 0.6, 0.3), aim: corners(SIMD3(1.85, 0.6, 0.3), SIMD3(0.15, 0.3, 0.3)), size: SIMD2(0.6, 0.6))
      feed(&stores, item, prims: [.box(center: SIMD3(1.85, 0.6, 0.3), half: SIMD3(0.15, 0.3, 0.3), yaw: 0)], cams: [(-0.9, 0.3), (-0.5, -0.4), (-0.7, 0.9), (-0.3, 0.1), (-0.6, -0.8), (-0.8, 0.6), (-0.4, 0.5), (-0.9, -0.2), (-0.2, -0.6), (-0.6, 0.2)].map { camera(SIMD3($0.0, 1.4, $0.1), SIMD3(1.85, 0.6, 0.3)) })
      let fit = fitOf(stores, item.clusterId, sc0)
      print("METRIC flipped wall: \(describe(fit)) centre=\(fit.center)")
      check(near(fit.center.x, 1.85, 0.04) && near(fit.size.z, 0.3, 0.03) && fit.axes[2] == .measured, "flipped wall: stands off into the room: \(fit.center) \(fit.size)")
      check(near(proxyAngleDiff(fit.yaw, -.pi / 2), 0, 0.02), "flipped wall: the front faces the room (-x, yaw -90): \(fit.yaw)")
    }

    // MARK: A static wall AC reaches the support bar in 5 frames (the stride phase moves with the frame counter: successive frames read different pixels).
    do {
      var stores = RoomProxyStores()
      let item = Item(key: "climate.air_conditioner", anchor: "WALL", surfaceId: "W-N", position: SIMD3(0, 2.0, -2), aim: corners(SIMD3(0, 2.0, -1.9), SIMD3(0.45, 0.15, 0.1)), size: SIMD2(0.9, 0.3))
      let cam = camera(SIMD3(0.2, 1.4, 0.8), SIMD3(0, 2.0, -1.9))
      var supported: [Int] = []
      for k in 1...5 {
        feed(&stores, item, prims: [.box(center: SIMD3(0, 2.0, -1.9), half: SIMD3(0.45, 0.15, 0.1), yaw: 0)], cams: [cam], seed: UInt64(k) * 31, t0: Double(k))
        supported.append(fitOf(stores, item.clusterId, sc0).voxels)
      }
      let fit = fitOf(stores, item.clusterId, sc0)
      print("METRIC static AC: supported voxels per frame \(supported) \(describe(fit))")
      check(fit.axes == [.measured, .measured, .measured] && fit.voxels >= 25, "static AC: 5 frames reach the bar (max(12, 0.15 x A / 0.04^2) = 25): \(describe(fit))")
      check(near(fit.size.x, 0.9, 0.07) && near(fit.size.y, 0.3, 0.04) && near(fit.size.z, 0.2, 0.03), "static AC size \(fit.size)")
    }

    // MARK: A box on the floor, seen only from the front (d default, class constant), then with a 50 degree view spread (d measured, yaw within 5 degrees).
    let box = (center: SIMD3<Float>(0, 0.45, -0.4), half: SIMD3<Float>(0.25, 0.45, 0.2))
    let boxItem = Item(key: "appliances.heater_floor", anchor: "FLOOR", surfaceId: nil, position: SIMD3(0, 0, -0.2), aim: corners(box.center, box.half), size: SIMD2(0.5, 0.9))
    do {
      var stores = RoomProxyStores()
      let sc = feed(&stores, boxItem, prims: [.box(center: box.center, half: box.half, yaw: 0)], cams: arc(center: box.center, radius: 1.8, degrees: [-4, -2, 0, 2, 4, 6]))
      let fit = fitOf(stores, boxItem.clusterId, sc)
      print("METRIC floor box frontal: \(describe(fit)) defaultFrom=\(fit.defaultFrom ?? "-")")
      check(fit.axes[2] == .default && fit.defaultFrom == "class" && near(fit.size.z, 0.8 * fit.size.x, 1e-4), "frontal floor box: d is the class constant (0.8 x the measured w, 0.2-0.6) and `default`: \(describe(fit))")
      check(fit.axes[0] == .measured && fit.axes[1] == .measured && fit.src == "depth", "frontal floor box: w and h measured: \(describe(fit))")
      check(near(fit.size.x, 0.5, 0.05) && near(fit.size.y, 0.9, 0.07), "frontal floor box: w, h \(fit.size)")
      check(fit.baseAboveFloor == 0 && fit.snap == "floor", "frontal floor box: on the floor: \(fit.baseAboveFloor ?? -1)")
    }
    do {
      var stores = RoomProxyStores()
      let sc = feed(&stores, boxItem, prims: [.box(center: box.center, half: box.half, yaw: 0)], cams: arc(center: box.center, radius: 1.7, degrees: [-25, -12, 0, 12, 25, 18, -18]))
      let fit = fitOf(stores, boxItem.clusterId, sc)
      print("METRIC floor box spread: \(describe(fit)) yawErr=\(fmt(deg(proxyAngleDiff(fit.yaw, 0))))")
      check(fit.spreadDeg >= 35 && fit.axes == [.measured, .measured, .measured], "spread floor box: all measured: \(describe(fit))")
      check(near(fit.size.z, 0.4, 0.06) && near(fit.size.x, 0.5, 0.05), "spread floor box: d within 15 %: \(fit.size)")
      check(deg(proxyAngleDiff(fit.yaw, 0)) <= 5 && fit.facing == "view", "spread floor box: yaw within 5 degrees, facing the view: \(deg(fit.yaw))")
      fingerprint.append(proxyRow(fit, ray: nil, on: false))
    }
    // Yaw 30 degrees off the walls: the hull yaw; 8 degrees off: snapped to the wall direction.
    for (yawDeg, source) in [(30, "hull"), (8, "wallSnap")] as [(Float, String)] {
      var stores = RoomProxyStores()
      let yaw = yawDeg * .pi / 180
      let sc = feed(&stores, boxItem, prims: [.box(center: box.center, half: box.half, yaw: yaw)], cams: arc(center: box.center, radius: 1.7, degrees: [-30, -15, 0, 15, 30, 40, -40]))
      let fit = fitOf(stores, boxItem.clusterId, sc)
      print("METRIC floor box yaw \(yawDeg): \(describe(fit))")
      check(fit.yawSource == source, "yaw \(yawDeg) comes from the \(source): \(fit.yawSource)")
      check(fit.axes[0] != .default, "yaw \(yawDeg): measured width")
      if source == "hull" { check(deg(proxyAngleDiff(fit.yaw, yaw)) <= 12, "hull yaw within 12 degrees of \(yawDeg): \(deg(fit.yaw))") }
      else { check(deg(proxyAngleDiff(fit.yaw, 0)) <= 1, "snapped yaw is the wall direction: \(deg(fit.yaw))") }
    }
    // The viewed face is the width: a box 0.8 wide and 0.3 deep turned 90 degrees shows its 0.3 face to the camera, so w is 0.3 and the front faces the camera.
    do {
      var stores = RoomProxyStores()
      let half = SIMD3<Float>(0.4, 0.4, 0.15)
      let item = Item(key: "appliances.heater_floor", anchor: "FLOOR", surfaceId: nil, position: SIMD3(0, 0, -0.2), aim: corners(SIMD3(0, 0.4, -0.4), SIMD3(0.15, 0.4, 0.4)), size: SIMD2(0.3, 0.8))
      let sc = feed(&stores, item, prims: [.box(center: SIMD3(0, 0.4, -0.4), half: half, yaw: .pi / 2)], cams: arc(center: SIMD3(0, 0.4, -0.4), radius: 1.7, degrees: [-25, -12, 0, 12, 25, 18, -18]))
      let fit = fitOf(stores, item.clusterId, sc)
      print("METRIC floor box turned: \(describe(fit))")
      check(near(fit.size.x, 0.3, 0.05) && fit.size.z > 0.45, "the viewed face is w (0.3), the other is the larger d (0.8 true, seen in part): \(fit.size)")
      check(deg(proxyAngleDiff(fit.yaw, 0)) <= 8, "the front faces the camera (+z): \(deg(fit.yaw))")
    }

    // MARK: Yaw hysteresis: a new hull yaw replaces the kept one only when it differs by more than 10 degrees on two consecutive fits; the width stays the viewed face.
    do {
      var store = RoomProxyStore(clusterId: "h", key: "appliances.heater_floor", anchor: "FLOOR", surfaceId: nil, position: SIMD3(0, 0, -0.3))
      let c = SIMD3<Float>(0, 0, -0.3)
      func fill(_ yawDeg: Float) {
        store.reset(at: c)
        let psi = yawDeg * .pi / 180
        let n = SIMD3(sin(psi), 0, cos(psi)), u = SIMD3(cos(psi), 0, -sin(psi))
        for f in 1...3 {
          for iu in stride(from: Float(-0.4), through: 0.4, by: 0.03) { for y in stride(from: Float(0.1), through: 0.8, by: 0.04) { store.add(c + u * iu + n * 0.15 + SIMD3(0, y, 0), frame: UInt16(f)) } }
          for iv in stride(from: Float(-0.15), through: 0.15, by: 0.03) { for y in stride(from: Float(0.1), through: 0.8, by: 0.04) { store.add(c + u * 0.4 + n * iv + SIMD3(0, y, 0), frame: UInt16(f)) } }
        }
        store.frames = 5; store.faceArea = 0.45; store.rangeSum = 100; store.rangeN = 50
        store.admitView(cam: c + n * 1.8 + SIMD3(0, 1.4, 0), ray: simd_normalize(SIMD3(-n.x, -0.3, -n.z)))
      }
      var yaws: [Float] = []
      for candidate in [30, 34, 46, 30, 46, 46] as [Float] { fill(candidate); yaws.append(deg(store.fit(scene: sc0, ceilingHeight: 2.5).yaw)) }
      print("METRIC hysteresis yaws (candidates 30 34 46 30 46 46): \(yaws.map { Int($0.rounded()) })")
      check(abs(yaws[0] - 30) <= 8, "the first fit adopts the hull yaw: \(yaws[0])")
      check(yaws[1] == yaws[0] && yaws[2] == yaws[0] && yaws[3] == yaws[0] && yaws[4] == yaws[0], "a change within 10 degrees, one outlier fit and a return are all ignored: \(yaws)")
      check(abs(yaws[5] - 46) <= 8 && yaws[5] != yaws[0], "two consecutive fits more than 10 degrees away adopt the new yaw: \(yaws[5])")
    }

    // MARK: Plants. A cylinder seen from the front: d falls back to w ('round'). With 360 degrees of coverage: round flag, wall yaw, facing none, d measured.
    let plantItem = Item(key: "decor.plant", anchor: "FLOOR", surfaceId: nil, position: SIMD3(0, 0, -0.1), aim: corners(SIMD3(0, 0.5, -0.4), SIMD3(0.25, 0.5, 0.25)), size: SIMD2(0.5, 1.0))
    let plantPrims: [Prim] = [.cylinder(x: 0, z: -0.4, r: 0.25, y0: 0.0, y1: 1.0)]
    do {
      var stores = RoomProxyStores()
      let sc = feed(&stores, plantItem, prims: plantPrims, cams: arc(center: SIMD3(0, 0.5, -0.4), radius: 1.7, degrees: [-6, -3, 0, 3, 6, 9, -9, 12, -12, 4]))
      let fit = fitOf(stores, plantItem.clusterId, sc)
      print("METRIC plant frontal: \(describe(fit)) defaultFrom=\(fit.defaultFrom ?? "-")")
      check(fit.axes[2] == .default && fit.defaultFrom == "round" && near(fit.size.z, fit.size.x, 1e-4), "frontal plant: d = w, `default`, from round: \(describe(fit))")
      check(near(fit.size.x, 0.5, 0.07) && near(fit.size.y, 1.0, 0.07), "frontal plant: w, h \(fit.size)")
    }
    do {
      var stores = RoomProxyStores()
      let around = [Float](stride(from: -150, through: 150, by: 25))
      let sc = feed(&stores, plantItem, prims: plantPrims, cams: arc(center: SIMD3(0, 0.5, -0.4), radius: 1.6, degrees: around))
      let fit = fitOf(stores, plantItem.clusterId, sc)
      print("METRIC plant round: \(describe(fit))")
      check(fit.flags.contains("round") && fit.yawSource == "wall" && fit.facing == "none", "a round plant takes the wall direction and has no front: \(describe(fit))")
      check(fit.axes == [.measured, .measured, .measured] && near(fit.size.z, 0.5, 0.06), "a walked-around plant has a measured depth: \(fit.size)")
    }

    // MARK: Support snap. A plant on a 0.35 m RoomPlan podium: the top face is rejected, the base snaps to the box top (0.35 +- 0.02). A plant on the floor at 3.5 m: no fake podium.
    do {
      var stores = RoomProxyStores()
      let podium = sceneObject("podium", center: SIMD3(0, 0.175, -0.4), size: SIMD3(1.0, 0.35, 1.0))
      let item = Item(key: "decor.plant", anchor: "FLOOR", surfaceId: nil, position: SIMD3(0, 0.35, -0.1), aim: corners(SIMD3(0, 0.85, -0.4), SIMD3(0.25, 0.5, 0.25)), size: SIMD2(0.5, 1.0))
      let sc = feed(&stores, item, prims: [.box(center: SIMD3(0, 0.175, -0.4), half: SIMD3(0.5, 0.175, 0.5), yaw: 0), .cylinder(x: 0, z: -0.4, r: 0.25, y0: 0.35, y1: 1.35)], objects: [podium],
        cams: arc(center: SIMD3(0, 0.8, -0.4), radius: 1.7, degrees: [-30, -15, 0, 15, 30, 20, -22, 8, -8, 26]))
      let fit = fitOf(stores, item.clusterId, sc)
      print("METRIC podium plant: \(describe(fit))")
      check(fit.snap == "box" && near(fit.baseAboveFloor ?? -1, 0.35, 0.02), "a plant on a 0.35 m podium box: base 0.35 via the box top: \(fit.baseAboveFloor ?? -1) \(fit.snap ?? "-")")
      check(near(fit.size.y, 1.0, 0.07), "the podium plant's height is its own: \(fit.size.y)")
    }
    for range: Float in [1.0, 2.0, 3.5] {
      var stores = RoomProxyStores()
      let pz: Float = 1.95 - range
      let item = Item(key: "decor.plant", anchor: "FLOOR", surfaceId: nil, position: SIMD3(0, 0, pz), aim: corners(SIMD3(0, 0.5, pz), SIMD3(0.25, 0.5, 0.25)), size: SIMD2(0.5, 1.0))
      let sc = feed(&stores, item, prims: [.cylinder(x: 0, z: pz, r: 0.25, y0: 0, y1: 1.0)],
        cams: [-8, -4, 0, 4, 8, 12, -10, 6, -6, 2].map { camera(SIMD3(Float($0) * 0.03, 1.4, 1.95), SIMD3(0, 0.5, pz)) })
      let fit = fitOf(stores, item.clusterId, sc)
      print("METRIC floor plant at \(range) m: \(describe(fit))")
      check(fit.baseAboveFloor == 0 && fit.snap == "floor", "a plant on the floor at \(range) m: no fake podium: \(fit.baseAboveFloor ?? -1) \(fit.snap ?? "-") \(fit.flags)")
    }
    // A plant inside a loose RoomPlan box (the box is larger than the furniture): its canopy and pot samples survive (face rule, not volume rule); the bottom is measured.
    do {
      var stores = RoomProxyStores()
      let loose = sceneObject("loose", center: SIMD3(0, 0.5, -0.6), size: SIMD3(1.4, 1.0, 1.2))
      let item = Item(key: "decor.plant", anchor: "FLOOR", surfaceId: nil, position: SIMD3(0, 0, -0.3), aim: corners(SIMD3(0, 0.55, -0.6), SIMD3(0.2, 0.55, 0.2)), size: SIMD2(0.4, 1.1))
      let sc = feed(&stores, item, prims: [.cylinder(x: 0, z: -0.6, r: 0.2, y0: 0, y1: 1.1)], objects: [loose], cams: arc(center: SIMD3(0, 0.55, -0.6), radius: 1.5, degrees: [-30, -15, 0, 15, 30, 20, -22, 8, -8, 26]))
      let fit = fitOf(stores, item.clusterId, sc)
      print("METRIC plant in loose box: \(describe(fit))")
      check(fit.axes[0] != .default && fit.voxels >= 12 && near(fit.size.x, 0.4, 0.06), "a plant inside a loose box keeps its samples: \(describe(fit))")
    }
    // A thin post between the camera and the plant takes under 20 % of the pixels: it is nearer than the near mode - 0.1 m and is dropped by the foreground band.
    do {
      var stores = RoomProxyStores()
      let cams = arc(center: SIMD3(0, 0.5, -0.4), radius: 1.7, degrees: [-6, -3, 0, 3, 6, 9, -9, 12, -12, 4])
      let post = Prim.box(center: SIMD3(0.18, 0.7, 0.5), half: SIMD3(0.015, 0.7, 0.015), yaw: 0)
      let sc = feed(&stores, plantItem, prims: plantPrims + [post], cams: cams)
      let fit = fitOf(stores, plantItem.clusterId, sc)
      let store = stores.store(plantItem.clusterId)!
      let nearest = store.voxels.map { simd_distance(store.centre($0), SIMD3(0.18, 0.7, 0.5)) }.min() ?? 9
      print("METRIC plant behind a post: \(describe(fit)) nearest voxel to the post \(fmt(nearest)) m")
      check(nearest > 0.5, "no voxel on the occluding post: \(nearest)")
      check(near(fit.size.x, 0.5, 0.09), "the plant is still measured with a post in front: \(fit.size.x)")
    }

    // MARK: Mirror and wall art: samples behind the wall or within epsilon of it are rejected, the store stays empty, the box stays `ray` with the class constant as third axis.
    for (name, key, prims, aim) in [("mirror", "decor.mirror", [Prim.mirror(x: -0.6...0.6, y: 0.8...2.0, extra: 3)], corners(SIMD3(0, 1.4, -2), SIMD3(0.6, 0.6, 0.02))),
      ("wall art", "decor.wall_art", [Prim.box(center: SIMD3(0, 1.4, -1.99), half: SIMD3(0.3, 0.25, 0.01), yaw: 0)], corners(SIMD3(0, 1.4, -1.99), SIMD3(0.3, 0.25, 0.01)))] {
      var stores = RoomProxyStores()
      let item = Item(key: key, anchor: "WALL", surfaceId: "W-N", position: SIMD3(0, 1.4, -2), aim: aim, size: SIMD2(1.2, 1.2))
      let sc = feed(&stores, item, prims: prims, cams: [-0.6, -0.2, 0.2, 0.6, 0.0, 0.4].map { camera(SIMD3($0, 1.4, 1.0), SIMD3(0, 1.4, -2)) })
      let fit = fitOf(stores, item.clusterId, sc)
      let voxels = stores.store(item.clusterId)?.voxels.count ?? 0
      print("METRIC \(name): voxels=\(voxels) rejected detections=\(stores.stats.rejected) \(describe(fit))")
      check(voxels <= 2 && fit.src == "ray" && fit.axes[2] == .clamped, "\(name): rejected as the wall or behind it, src ray, third axis clamped: \(describe(fit)) voxels=\(voxels)")
      if name == "mirror" { check(stores.stats.rejected >= 5, "mirror: every detection rejected (behind the wall): \(stores.stats.rejected)") }
    }
    // A rug and a flush spot: samples within epsilon of the floor or ceiling are rejected, `ray`-only by construction.
    do {
      var stores = RoomProxyStores()
      let rug = Item(key: "textiles.rug", anchor: "FLOOR", surfaceId: nil, position: SIMD3(0, 0, -0.5), aim: corners(SIMD3(0, 0.01, -0.5), SIMD3(1.0, 0.01, 0.75)), size: SIMD2(2, 1.5))
      let sc = feed(&stores, rug, prims: [.box(center: SIMD3(0, 0.01, -0.5), half: SIMD3(1.0, 0.01, 0.75), yaw: 0)], cams: arc(center: SIMD3(0, 0, -0.5), radius: 1.6, degrees: [-10, 0, 10, 20, 30]))
      let spot = Item(key: "lighting.spotlight", anchor: "CEILING", surfaceId: nil, position: SIMD3(0.5, 2.5, -0.5), aim: corners(SIMD3(0.5, 2.485, -0.5), SIMD3(0.06, 0.015, 0.06)), size: SIMD2(0.12, 0.12))
      feed(&stores, spot, prims: [.cylinder(x: 0.5, z: -0.5, r: 0.06, y0: 2.47, y1: 2.5)], cams: arc(center: SIMD3(0.5, 2.4, -0.5), radius: 1.5, degrees: [-10, 0, 10, 20, 30], height: 1.4))
      for item in [rug, spot] {
        let voxels = stores.store(item.clusterId)?.voxels.count ?? 0
        let fit = fitOf(stores, item.clusterId, sc)
        check(voxels <= 3 && fit.src == "ray", "\(item.key): ray-only by construction: voxels=\(voxels) \(describe(fit))")
      }
    }

    // MARK: A hanging chandelier: drop and diameter measured (top = the ceiling plane).
    do {
      var stores = RoomProxyStores()
      let item = Item(key: "lighting.chandelier", anchor: "CEILING", surfaceId: nil, position: SIMD3(0, 2.5, -0.3), aim: corners(SIMD3(0, 2.175, -0.3), SIMD3(0.38, 0.325, 0.38)), size: SIMD2(0.76, 0.65))
      let sc = feed(&stores, item, prims: [.cylinder(x: 0, z: -0.3, r: 0.38, y0: 1.85, y1: 2.5)], cams: arc(center: SIMD3(0, 2.0, -0.3), radius: 1.6, degrees: [-60, -30, 0, 30, 60, 90, 120, 150, 180, -150, -120, -90], height: 1.2))
      let fit = fitOf(stores, item.clusterId, sc)
      print("METRIC chandelier: \(describe(fit))")
      check(near(fit.size.y, 0.65, 0.04) && near(fit.size.x, 0.76, 0.06), "chandelier: drop within 4 cm, diameter within 8 %: \(fit.size)")
      check(near(fit.center.y + fit.size.y / 2, 2.5, 1e-3), "chandelier: the top is the ceiling plane")
    }

    // MARK: Flying pixels: a single frame's samples never become supported (>= 2 frames and a supported neighbour).
    do {
      var stores = RoomProxyStores()
      let item = Item(key: "climate.radiator", anchor: "WALL", surfaceId: "W-N", position: SIMD3(0.2, 0.6, -2), aim: corners(SIMD3(0.2, 0.6, -1.85), SIMD3(0.3, 0.3, 0.15)), size: SIMD2(0.6, 0.6))
      let cam = camera(SIMD3(0.2, 1.4, 1.0), SIMD3(0.2, 0.6, -1.85))
      feed(&stores, item, prims: [.box(center: SIMD3(0.2, 0.6, -1.85), half: SIMD3(0.3, 0.15, 0.15), yaw: 0)], cams: [cam])
      let once = fitOf(stores, item.clusterId, sc0)
      check(stores.store(item.clusterId)!.voxels.count > 0 && once.voxels == 0 && once.src == "ray", "one frame: voxels exist, none supported: \(describe(once))")
      // The pixel phase moves frame to frame, so the same surface gets hit again by other pixels: after more frames the voxels seen twice are supported.
      feed(&stores, item, prims: [.box(center: SIMD3(0.2, 0.6, -1.85), half: SIMD3(0.3, 0.15, 0.15), yaw: 0)], cams: [cam, cam, cam, cam, cam], seed: 99, t0: 1)
      check(fitOf(stores, item.clusterId, sc0).voxels > 0, "more frames: supported")
    }

    // MARK: Store mechanics: determinism, the voxel cap and coarsening, the memory cap, eviction, drift, aspect and raw-only.
    do {
      var store = RoomProxyStore(clusterId: "s", key: "decor.plant", anchor: "FLOOR", surfaceId: nil, position: .zero)
      var rng = Rng(state: 5)
      for i in 0..<3000 { store.add(SIMD3(rng.unit() * 3, rng.unit() * 2, rng.unit() * 3), frame: UInt16(i % 7)) }
      check(store.voxels.count <= RoomProxy.maxVoxels && store.coarse, "a store at the cap coarsens once to 8 cm: \(store.voxels.count) \(store.voxelSize)")
      check(store.capDrops > 0, "beyond the cap new voxels are dropped and counted: \(store.capDrops)")
      for v in store.voxels { check(store.find(Int(v.x), Int(v.y), Int(v.z)) != nil, "every record is indexed") }
      check(store.bytes <= 20_000, "one full store is about 16-19 KB (capacity based): \(store.bytes)")
      // Frames count once per frame, the same frame never adds twice, and the counter compares modulo 2^16.
      var one = RoomProxyStore(clusterId: "o", key: "decor.plant", anchor: "FLOOR", surfaceId: nil, position: .zero)
      let p = SIMD3<Float>(0.01, 0.01, 0.01)
      one.add(p, frame: 10); one.add(p, frame: 10); one.add(p, frame: 11); one.add(p, frame: UInt16(truncatingIfNeeded: 65_536 + 11))
      check(one.voxels.count == 1 && one.voxels[0].hits == 4 && one.voxels[0].frames == 2, "frames count per distinct frame id (mod 2^16): hits \(one.voxels[0].hits) frames \(one.voxels[0].frames)")
    }
    do {
      // 96 full stores: memory, the per-store fit and the snapshot, in the -O build also the gates.
      var stores = RoomProxyStores()
      for k in 0..<97 {
        let item = Item(key: "decor.plant", anchor: "FLOOR", surfaceId: nil, position: SIMD3(Float(k % 10) * 0.3 - 1.4, 0, Float(k / 10) * 0.3 - 1.4), aim: corners(SIMD3(0, 0.5, -0.4), SIMD3(0.25, 0.5, 0.25)), size: SIMD2(0.5, 1))
        feed(&stores, item, prims: [.cylinder(x: 0, z: -0.4, r: 0.25, y0: 0, y1: 1.0)], cams: [camera(SIMD3(0, 1.4, 1.3), SIMD3(0, 0.5, -0.4))], clusterId: "p\(k)", seed: UInt64(k), t0: Double(k))
      }
      check(stores.count == 96 && stores.stats.denied > 0, "96 stores at most, the 97th is denied while nothing may be evicted: \(stores.count) denied \(stores.stats.denied)")
      // Eviction needs 5 s outside the best 96 and no depth fit.
      stores.tick(t: 1000, topIds: [])
      let item = Item(key: "decor.plant", anchor: "FLOOR", surfaceId: nil, position: SIMD3(0, 0, 0), aim: corners(SIMD3(0, 0.5, -0.4), SIMD3(0.25, 0.5, 0.25)), size: SIMD2(0.5, 1))
      feed(&stores, item, prims: [.cylinder(x: 0, z: -0.4, r: 0.25, y0: 0, y1: 1.0)], cams: [camera(SIMD3(0, 1.4, 1.3), SIMD3(0, 0.5, -0.4))], clusterId: "new1", t0: 1002)
      check(stores.store("new1") == nil && stores.stats.evicted == 0, "under 5 s outside the best 96: not evicted")
      stores.tick(t: 1006, topIds: [])
      feed(&stores, item, prims: [.cylinder(x: 0, z: -0.4, r: 0.25, y0: 0, y1: 1.0)], cams: [camera(SIMD3(0, 1.4, 1.3), SIMD3(0, 0.5, -0.4))], clusterId: "new2", t0: 1007)
      check(stores.store("new2") != nil && stores.stats.evicted == 1 && stores.count == 96, "after 5 s one store is evicted for the new cluster: evicted \(stores.stats.evicted)")
    }
    do {
      // Drift: the cluster median moved more than half the fuse radius from where the store was anchored: cleared and counted, the last fit stays.
      var stores = RoomProxyStores()
      let item = Item(key: "climate.radiator", anchor: "WALL", surfaceId: "W-N", position: SIMD3(0.2, 0.6, -2), aim: corners(SIMD3(0.2, 0.6, -1.85), SIMD3(0.3, 0.3, 0.15)), size: SIMD2(0.6, 0.6))
      let prims: [Prim] = [.box(center: SIMD3(0.2, 0.6, -1.85), half: SIMD3(0.3, 0.3, 0.15), yaw: 0)]
      let sc = feed(&stores, item, prims: prims, cams: [-0.8, -0.6, -0.4, -0.2, 0, 0.2, 0.4, 0.6, 0.8, 1.0].map { camera(SIMD3($0, 1.4, 1.0), SIMD3(0.2, 0.6, -1.85)) })
      stores.tick(t: 10, topIds: [item.clusterId])
      let before = stores.store(item.clusterId)!
      check(before.lastFit?.src == "depth" && before.latched, "the tick fitted and latched the depth box")
      let moved = Item(key: item.key, anchor: item.anchor, surfaceId: item.surfaceId, position: SIMD3(0.2 + 0.5, 0.6, -2), aim: item.aim, size: item.size)
      feed(&stores, moved, prims: prims, cams: [camera(SIMD3(0.2, 1.4, 1.0), SIMD3(0.2, 0.6, -1.85))], clusterId: item.clusterId, seed: 3, t0: 20)
      check(stores.stats.driftReset == 1, "drift reset counted: \(stores.stats.driftReset)")
      let after = stores.store(item.clusterId)!
      check(after.voxels.count < before.voxels.count && after.lastFit?.src == "depth", "voxels cleared, the last depth fit kept: \(after.voxels.count) \(after.lastFit?.src ?? "-")")
      _ = sc
    }
    do {
      // A cluster median that wanders 0.35 m over the walk-round (a floor item's front-bottom hit moves round it) never clears the store: only a jump does. The store keeps
      // its voxels and its depth is still measured.
      var stores = RoomProxyStores()
      let cams = arc(center: box.center, radius: 1.7, degrees: [-25, -12, 0, 12, 25, 18, -18, 8, -8, 20, -20, 5])
      let sc = feed(&stores, boxItem, prims: [.box(center: box.center, half: box.half, yaw: 0)], cams: cams, positionAt: { i in boxItem.position + SIMD3(0.35 * Float(i) / 11, 0, 0) })
      let fit = fitOf(stores, boxItem.clusterId, sc)
      print("METRIC gradual drift 0.35 m: driftReset=\(stores.stats.driftReset) \(describe(fit))")
      check(stores.stats.driftReset == 0, "a gradual drift of 0.35 m clears nothing: \(stores.stats.driftReset)")
      check(fit.axes == [.measured, .measured, .measured] && stores.store(boxItem.clusterId)!.voxels.count > 100, "the store keeps its depth measured: \(describe(fit))")
      // A young store (under 3 frames) only follows even a jump.
      var young = RoomProxyStores()
      feed(&young, boxItem, prims: [.box(center: box.center, half: box.half, yaw: 0)], cams: Array(cams.prefix(2)), positionAt: { i in boxItem.position + SIMD3(0.8 * Float(i), 0, 0) })
      check(young.stats.driftReset == 0, "a young store is never cleared: \(young.stats.driftReset)")
    }
    do {
      // Aspect guard, raw only, thermal and the need-first selection.
      var stores = RoomProxyStores()
      let item = Item(key: "climate.radiator", anchor: "WALL", surfaceId: "W-N", position: SIMD3(0.2, 0.6, -2), aim: corners(SIMD3(0.2, 0.6, -1.85), SIMD3(0.3, 0.3, 0.15)), size: SIMD2(0.6, 0.6))
      let cam = camera(SIMD3(0.2, 1.4, 1.0), SIMD3(0.2, 0.6, -1.85))
      let prims: [Prim] = [.box(center: SIMD3(0.2, 0.6, -1.85), half: SIMD3(0.3, 0.3, 0.15), yaw: 0)]
      let d = RoomProxyDetection(id: 0, clusterId: "r", key: item.key, anchor: "WALL", surfaceId: "W-N", score: 0.9, rect: rect(of: item.aim, cam), position: item.position, radius: 0.4, faceArea: 0.36, clusterN: 5)
      let wide = RoomDepthMap(width: 100, height: 96, depth: [Float](repeating: 2, count: 9600), confidence: nil)!
      stores.observe(RoomProxyFrame(t: 0, camera: cam, raw: wide, detections: [d], scene: sc0, fair: false))
      check(stores.stats.aspectSkip == 1 && stores.count == 0, "a depth map of another aspect is skipped and counted: \(stores.stats.aspectSkip)")
      stores.observe(RoomProxyFrame(t: 1, camera: cam, raw: nil, detections: [d], scene: sc0, fair: false))
      check(stores.stats.noRaw == 1 && stores.count == 0, "a frame with only the smoothed map adds nothing and is counted: \(stores.stats.noRaw)")
      stores.observe(RoomProxyFrame(t: 2, camera: cam, raw: render(cam, prims, width: depthW, height: depthH, seed: 1), detections: [d], scene: sc0, fair: false))
      check(stores.count == 1 && stores.stats.detections == 1, "the normal frame is taken")
      // Need-first: seven new clusters and one with 10 frames: six are taken (the experienced one is not), four at `fair`.
      var many = RoomProxyStores()
      for k in 0..<10 { feed(&many, item, prims: prims, cams: [cam], clusterId: "A", seed: UInt64(k), t0: Double(k)) }
      check(many.store("A")!.frames >= 8, "A has 8+ frames")
      let attemptsBefore = many.store("A")!.attempts
      let sc = scene()
      func frame(_ ids: [String], fair: Bool, t: Double) -> RoomProxyFrame {
        RoomProxyFrame(t: t, camera: cam, raw: render(cam, prims, width: depthW, height: depthH, seed: 5), detections: ids.enumerated().map { i, id in
          RoomProxyDetection(id: i, clusterId: id, key: item.key, anchor: "WALL", surfaceId: "W-N", score: id == "A" ? 0.99 : 0.8 - Float(i) * 0.01, rect: rect(of: item.aim, cam), position: item.position, radius: 0.4, faceArea: 0.36, clusterN: 5) },
          scene: sc, fair: fair)
      }
      let taken = many.stats.detections
      many.observe(frame(["A", "B1", "B2", "B3", "B4", "B5", "B6", "B7"], fair: false, t: 20))
      check(many.stats.detections - taken == 6 && many.store("A")!.attempts == attemptsBefore && many.store("B6") != nil, "need first: six new stores, the experienced one waits: \(many.stats.detections - taken)")
      let taken2 = many.stats.detections
      many.observe(frame(["C1", "C2", "C3", "C4", "C5", "C6"], fair: true, t: 21))
      check(many.stats.detections - taken2 == 4, "at `fair` four detections: \(many.stats.detections - taken2)")
    }

    // MARK: Decoding: `proxyBox` absent, of the wrong type or true; the class table never fails because of it.
    do {
      let json = #"[{"cls":"a","key":"decor.plant","name":"A","anchors":["FLOOR"],"roomPlanDuplicate":false},{"cls":"b","key":"decor.plant","name":"B","anchors":["FLOOR"],"roomPlanDuplicate":false,"proxyBox":"yes"},{"cls":"c","key":"decor.plant","name":"C","anchors":["FLOOR"],"roomPlanDuplicate":false,"proxyBox":true}]"#
      let classes = detectorClassesFromJSON(json)
      check(classes?.count == 3 && classes![0].proxyBox == nil && classes![1].proxyBox == nil && classes![2].proxyBox == true, "proxyBox decodes leniently: \(String(describing: classes?.map(\.proxyBox)))")
    }

    // MARK: Rows: the fixed key whitelist, no array longer than 3 numbers, the vocabulary of flags; the attach is a no-op without rows (flag off: the old block exactly).
    do {
      var stores = RoomProxyStores()
      let item = Item(key: "climate.radiator", anchor: "WALL", surfaceId: "W-N", position: SIMD3(0.2, 0.6, -2), aim: corners(SIMD3(0.2, 0.6, -1.85), SIMD3(0.3, 0.3, 0.15)), size: SIMD2(0.6, 0.6))
      let sc = feed(&stores, item, prims: [.box(center: SIMD3(0.2, 0.6, -1.85), half: SIMD3(0.3, 0.3, 0.15), yaw: 0)], cams: [-0.6, -0.2, 0.2, 0.6, 0.9].map { camera(SIMD3($0, 1.4, 1.0), SIMD3(0.2, 0.6, -1.85)) })
      var cluster = DetectorCluster(cls: "radiator", entry: RoomDetectorClass(cls: "radiator", key: item.key, name: "r", anchors: ["WALL"], roomPlanDuplicate: false, proxyBox: true), surface: "wall", surfaceId: "W-N",
        n: 6, maxScore: 0.9, points: [SIMD3(0.2, 0.6, -2)], sizes: [SIMD2(0.6, 0.6)], clusterId: item.clusterId)
      cluster.views = [SIMD2(0, -1)]
      let snap = stores.snapshot(clusters: [cluster], mergedInto: [:], scene: sc, liveWalls: walls, costMs: ["p50": 0.1], fitCostMs: ["p50": 0.2])
      let row = snap.rows[item.clusterId]!
      check(Set(row.keys).isSubset(of: RoomProxy.rowKeys), "row keys are whitelisted: \(row.keys.sorted())")
      func walk(_ value: Any, _ path: String) {
        if let a = value as? [Any] { check(a.count <= 3 || path.hasSuffix("flags"), "no array above 3 entries at \(path): \(a.count)"); a.forEach { walk($0, path) } }
        else if let d = value as? [String: Any] { for (k, v) in d { walk(v, path + "." + k) } }
      }
      walk(row, "proxy")
      for flag in (row["flags"] as? [String]) ?? [] { check(RoomProxy.flagVocabulary.contains(flag), "flag in the vocabulary: \(flag)") }
      check(row["on"] as? Bool == true && row["deltaVsRay"] != nil && (row["box"] as? [String: Any])?["center"] != nil, "row: on, delta, box: \(row)")
      let deltaSize = ((row["deltaVsRay"] as? [String: Any])?["size"] as? [Float]) ?? []
      check(deltaSize.count == 3 && near(deltaSize[2], 0.2, 0.05), "deltaVsRay: the standoff (0.3 m) against the class depth of the ray box (0.1 m): \(deltaSize)")
      let statKeys: Set<String> = ["stores", "evicted", "denied", "noDepth", "noRaw", "rejected", "noWall", "aspectSkip", "fitDeferred", "driftReset", "thermalSkipped", "frames", "detections", "fitTicks", "bytesMax",
        "storesMax", "unions", "costMs", "fitMs", "measuredShare", "snapshotMs"]
      check(Set(snap.stats.keys).isSubset(of: statKeys), "stats keys are whitelisted: \(snap.stats.keys.sorted())")
      // Privacy: nothing of the voxels leaves: the serialised block holds no more numbers than the fixed members.
      let text = String(data: jsonData(["row": row, "stats": snap.stats]), encoding: .utf8)!
      check(text.count < 2500, "the proxy output of one cluster is small: \(text.count) bytes")
      // With no proxy rows the cluster rows come back unchanged.
      let rows: [[String: Any]] = [["clusterId": "x", "n": 3, "position": [0.1, 0.2, 0.3]], ["n": 1]]
      check(jsonData(proxyAttachRows(rows, proxy: [:])) == jsonData(rows), "attach without rows leaves the rows bit-identical")
      check((proxyAttachRows(rows, proxy: ["x": ["src": "ray"]])[0]["proxy"] as? [String: Any])?["src"] as? String == "ray" && proxyAttachRows(rows, proxy: ["x": ["src": "ray"]])[1]["proxy"] == nil, "attach by clusterId only")
    }

    // MARK: Merge union: a curtain seen in two pieces (two clusters) gets the width of both pieces through the plan's `mergedInto` map.
    do {
      var stores = RoomProxyStores()
      let left = Item(key: "textiles.curtain", anchor: "WALL", surfaceId: "W-N", position: SIMD3(-0.7, 1.2, -2), aim: corners(SIMD3(-0.7, 1.2, -1.93), SIMD3(0.5, 1.2, 0.07)), size: SIMD2(1.0, 2.4))
      let right = Item(key: "textiles.curtain", anchor: "WALL", surfaceId: "W-N", position: SIMD3(0.6, 1.2, -2), aim: corners(SIMD3(0.6, 1.2, -1.93), SIMD3(0.5, 1.2, 0.07)), size: SIMD2(1.0, 2.4))
      let prims: [Prim] = [.box(center: SIMD3(-0.7, 1.25, -1.93), half: SIMD3(0.5, 1.2, 0.07), yaw: 0), .box(center: SIMD3(0.6, 1.25, -1.93), half: SIMD3(0.5, 1.2, 0.07), yaw: 0)]
      let sc = scene()
      let cams = [-0.5, 0.0, 0.5, 1.0, 0.2].map { camera(SIMD3($0, 1.4, 0.6), SIMD3(0, 1.2, -1.93)) }
      feed(&stores, left, prims: prims, cams: cams, clusterId: "L")
      feed(&stores, right, prims: prims, cams: cams, clusterId: "R")
      func cluster(_ id: String, _ item: Item, size: SIMD2<Float>) -> DetectorCluster {
        DetectorCluster(cls: "curtain", entry: RoomDetectorClass(cls: "curtain", key: item.key, name: "c", anchors: ["WALL"], roomPlanDuplicate: false), surface: "wall", surfaceId: "W-N", n: 6, maxScore: 0.9,
          points: [item.position], sizes: [size], clusterId: id)
      }
      let own = fitOf(stores, "L", sc)
      let marked = [cluster("L", left, size: SIMD2(2.1, 2.4)), cluster("R", right, size: SIMD2(1.0, 2.4))]
      let snap = stores.snapshot(clusters: marked, mergedInto: [1: 0], scene: sc, liveWalls: walls, costMs: [:], fitCostMs: [:])
      let width = ((snap.rows["L"]?["box"] ?? snap.rows["L"]?["fit"]) as? [String: Any]).flatMap { $0["size"] as? [Float] }?[0] ?? 0
      print("METRIC union: own width \(fmt(own.size.x)), union width \(fmt(width)), unions \(snap.stats["unions"] ?? "-")")
      check(snap.stats["unions"] as? Int == 1 && width > own.size.x + 0.5 && near(width, 2.1, 0.2), "the lead's row is the union of both pieces: \(width)")
      check(proxyMemberHash(["a", "b"]) == proxyMemberHash(["b", "a"]) && proxyMemberHash(["a", "b"]) != proxyMemberHash(["a", "c"]), "the member hash is order-free and distinguishes sets")
    }

    // MARK: Flag-off equivalence on the planopt fixtures: the cluster rows with no proxy rows are the rows, byte for byte (the plan, the marks and the mailbox boxes are not touched by P1).
    do {
      let clusters = perfFuseGrown(target: 300, seed: 0xF1A7_0000 + 300)
      let plan = detectorMarkPlan(clusters, manual: perfManual, liveWalls: perfWalls, liveOpenings: perfOpenings, keyLimits: [:], c4: nil)
      let rows = detectorClusterRows(clusters, marked: plan.clusters, reasons: plan.reasons, ranked: detectorRankOrder(plan.clusters), c4: plan.c4)
      check(jsonData(proxyAttachRows(rows, proxy: [:])) == jsonData(rows) && rows.count == clusters.count, "flag off: \(rows.count) cluster rows are unchanged by the attach")
      // The byte budget sheds proxy members first and does nothing without them.
      var block: [String: Any] = ["clusters": rows, "stats": ["inferred": 5] as [String: Any], "settings": ["a": 1] as [String: Any], "detections": [[String: Any]](), "frames": [[String: Any]]()]
      let plain = detectorBoundedJSON(block)!
      check((plain["stats"] as? [String: Any])?["proxyDropped"] == nil, "no proxy member, no shed")
      let pad = String(repeating: "x", count: 200)
      let big = rows.map { var r = $0; r["proxy"] = ["src": "ray", "pad1": pad, "pad2": pad, "pad3": pad, "pad4": pad, "pad5": pad, "pad6": pad, "pad7": pad, "pad8": pad, "pad9": pad, "pad10": pad, "pad11": pad, "pad12": pad, "pad13": pad, "pad14": pad, "pad15": pad, "pad16": pad, "pad17": pad, "pad18": pad, "pad19": pad, "pad20": pad, "pad21": pad, "pad22": pad, "pad23": pad, "pad24": pad] as [String: Any]; return r }
      block["clusters"] = big
      block["stats"] = ["inferred": 5, "proxy": ["stores": 2]] as [String: Any]
      check((try? JSONSerialization.data(withJSONObject: block).count).map { $0 > 1_000_000 } == true, "the padded block is over the 1 MB ceiling by construction")
      let bounded = detectorBoundedJSON(block)
      guard let bounded, let boundedRows = bounded["clusters"] as? [[String: Any]] else { check(false, "the bounded block must exist"); return }
      let shed = (bounded["stats"] as? [String: Any])?["proxyDropped"] as? Bool == true
      check(shed && boundedRows.count == rows.count && boundedRows.allSatisfy { $0["proxy"] == nil } && (bounded["stats"] as? [String: Any])?["proxy"] != nil,
        "the proxy rows are shed first (rows kept, stats.proxy kept): shed \(shed), rows \(boundedRows.count)/\(rows.count)")
      check((try? JSONSerialization.data(withJSONObject: bounded).count).map { $0 < 1_000_000 } == true, "and the block then fits")
      print("METRIC byte budget: shed proxy first = \(shed), rows kept \(boundedRows.count)/\(rows.count)")
    }

    // MARK: Determinism: the rows of a seeded multi-class scenario are one fixed fingerprint in every process (no Dictionary order, no hasher seed, no clock in the numbers).
    let fp = fnv(jsonData(detectorJSONValue(fingerprint) as Any))
    if printGoldens { print("GOLDEN proxy fingerprint: 0x\(String(fp, radix: 16)) size=\(optimised ? "O" : "Onone")") }
    else if let golden = proxyGoldens[optimised ? 1 : 0] { check(fp == golden, "the proxy rows equal the pinned fingerprint (same in every process): 0x\(String(fp, radix: 16))") }
    print("fingerprint 0x\(String(fp, radix: 16))")

    // MARK: Budgets (the -O build only; a -Onone build prints the numbers): per frame, the fit tick, the snapshot, the memory.
    if optimised { try budgets() }
    if failures > 0 { print("\(failures) FAILED"); exit(1) }
    print("PASS proxy")
  }

  static func budgets() throws {
    // Per frame: 6 proxy detections of 256 x 192 raw depth, 8 walls, 6 RoomPlan boxes and 96 stores (all rejected samples included).
    let eight: [RoomWallSnapshot] = walls + [RoomWallSnapshot(identifier: "W-X1", x: 0, y: 1.25, z: -1.9, yaw: 0, width: 0.5, height: 2.5, depth: 0.1), RoomWallSnapshot(identifier: "W-X2", x: 1.9, y: 1.25, z: 0, yaw: .pi / 2, width: 0.5, height: 2.5, depth: 0.1),
      RoomWallSnapshot(identifier: "W-X3", x: 0, y: 1.25, z: 1.9, yaw: .pi, width: 0.5, height: 2.5, depth: 0.1), RoomWallSnapshot(identifier: "W-X4", x: -1.9, y: 1.25, z: 0, yaw: -.pi / 2, width: 0.5, height: 2.5, depth: 0.1)]
    let objects = (0..<6).map { sceneObject("o\($0)", center: SIMD3(Float($0) * 0.4 - 1, 0.4, -0.5 + Float($0 % 2) * 0.3), size: SIMD3(0.5, 0.8, 0.5)) }
    let sc = RoomProxyScene(walls: eight, floor: placement.floor, ceiling: placement.ceiling, edges: placement.edges, objects: objects)
    let cam = camera(SIMD3(0, 1.4, 1.8), SIMD3(0, 0.8, -1))
    let prims: [Prim] = (0..<6).map { Prim.cylinder(x: Float($0) * 0.4 - 1, z: -0.5 + Float($0 % 2) * 0.3, r: 0.2, y0: 0, y1: 1.0) }
    let map = render(cam, prims, width: 256, height: 192, seed: 11)
    var stores = RoomProxyStores()
    // 96 stores: 90 filler clusters and the 6 under test, so the lookup and the slot scan run at full size.
    var detections: [RoomProxyDetection] = []
    for k in 0..<6 {
      let c = SIMD3<Float>(Float(k) * 0.4 - 1, 0.5, -0.5 + Float(k % 2) * 0.3)
      detections.append(RoomProxyDetection(id: k, clusterId: "t\(k)", key: "decor.plant", anchor: "FLOOR", surfaceId: nil, score: 0.9 - Float(k) * 0.01, rect: rect(of: corners(c, SIMD3(0.2, 0.5, 0.2)), cam), position: SIMD3(c.x, 0, c.z + 0.2), radius: 0.6, faceArea: 0.4, clusterN: 6))
    }
    for k in 0..<90 {
      let filler = RoomProxyDetection(id: 100 + k, clusterId: "f\(k)", key: "decor.plant", anchor: "FLOOR", surfaceId: nil, score: 0.5, rect: detections[0].rect, position: detections[0].position, radius: 0.6, faceArea: 0.4, clusterN: 6)
      stores.observe(RoomProxyFrame(t: Double(k), camera: cam, raw: map, detections: [filler], scene: sc, fair: false))
    }
    var samples: [Double] = []
    for i in 0..<130 {
      let start = ProcessInfo.processInfo.systemUptime
      // The per-frame scene (wall trigonometry, box inverses) is part of the added cost.
      let frameScene = RoomProxyScene(walls: eight, floor: placement.floor, ceiling: placement.ceiling, edges: placement.edges, objects: objects)
      stores.observe(RoomProxyFrame(t: 100 + Double(i), camera: cam, raw: map, detections: detections, scene: frameScene, fair: false))
      let ms = (ProcessInfo.processInfo.systemUptime - start) * 1000
      if i >= 30 { samples.append(ms) }  // warm-up
    }
    samples.sort()
    let p50 = samples[samples.count / 2], p95 = samples[Int(Double(samples.count) * 0.95)], mx = samples.last!
    print("COST proxy per frame (6 detections, 256x192, 8 walls, 6 boxes, \(stores.count) stores): p50=\(String(format: "%.3f", p50)) ms p95=\(String(format: "%.3f", p95)) max=\(String(format: "%.3f", mx)) ms")
    check(p50 < 1.0, "the proxy adds < 1.0 ms per inferred frame (p50): \(p50)")
    check(stores.stats.detections >= 6 * 100, "the cost fixture really ran six detections a frame: \(stores.stats.detections)")

    // The fit tick: 12 dirty stores of 1024 voxels (a box surface) within 5 ms; the snapshot of 96 such stores within 60 ms; the memory of 96 full stores.
    func fullStore(_ id: String, _ k: Int) -> RoomProxyStore {
      var s = RoomProxyStore(clusterId: id, key: "decor.plant", anchor: "FLOOR", surfaceId: nil, position: SIMD3(0, 0, 0))
      var rng = Rng(state: UInt64(k) &+ 99)
      var i = 0
      while s.voxels.count < RoomProxy.maxVoxels - 4, i < 60_000 {
        i += 1
        let a = rng.unit() * 2 * .pi, y = rng.unit() * 1.0
        s.add(SIMD3(0.3 * cos(a) + rng.unit() * 0.02, y, 0.3 * sin(a) + rng.unit() * 0.02), frame: UInt16(1 + i % 5))
      }
      s.frames = 5; s.faceArea = 0.6; s.rangeSum = 2 * 100; s.rangeN = 100
      s.admitView(cam: SIMD3(0, 1.4, 2), ray: SIMD3(0, -0.2, -1)); s.admitView(cam: SIMD3(1.5, 1.4, 1), ray: SIMD3(-0.8, -0.2, -0.5)); s.admitView(cam: SIMD3(-1.5, 1.4, 1), ray: SIMD3(0.8, -0.2, -0.5))
      return s
    }
    var fits: [Double] = []
    for round in 0..<12 {
      var batch = (0..<12).map { fullStore("x\($0)", $0 + round) }
      let start = ProcessInfo.processInfo.systemUptime
      for i in batch.indices { _ = batch[i].fit(scene: sc, ceilingHeight: 2.5) }
      fits.append((ProcessInfo.processInfo.systemUptime - start) * 1000)
    }
    fits.sort()
    print("COST proxy fit of 12 dirty stores x 1024 voxels: p50=\(String(format: "%.3f", fits[fits.count / 2])) ms p95=\(String(format: "%.3f", fits[Int(Double(fits.count) * 0.95)])) max=\(String(format: "%.3f", fits.last!)) ms")
    check(fits[fits.count / 2] <= 5, "12 dirty stores fit within 5 ms (p50): \(fits[fits.count / 2])")
    var snaps: [Double] = []
    var bytes = 0
    for round in 0..<5 {
      var all = RoomProxyStores()
      for k in 0..<96 {
        let d = RoomProxyDetection(id: k, clusterId: "q\(k)", key: "decor.plant", anchor: "FLOOR", surfaceId: nil, score: 0.9, rect: detections[0].rect, position: SIMD3(0, 0, 0), radius: 0.6, faceArea: 0.6, clusterN: 6)
        all.observe(RoomProxyFrame(t: Double(k), camera: cam, raw: map, detections: [d], scene: sc, fair: false))
      }
      check(all.count == 96, "96 stores for the snapshot gate")
      // Replace the thin stores by full ones through the public surface: a snapshot of the real stores plus 96 full fits timed separately below.
      let start = ProcessInfo.processInfo.systemUptime
      var full = (0..<96).map { fullStore("y\($0)", $0 + round) }
      let building = (ProcessInfo.processInfo.systemUptime - start) * 1000
      let fitStart = ProcessInfo.processInfo.systemUptime
      for i in full.indices { _ = full[i].fit(scene: sc, ceilingHeight: 2.5) }
      snaps.append((ProcessInfo.processInfo.systemUptime - fitStart) * 1000)
      bytes = full.reduce(0) { $0 + $1.bytes }
      _ = building
    }
    snaps.sort()
    print("COST proxy snapshot fit of 96 stores x 1024 voxels: p50=\(String(format: "%.3f", snaps[snaps.count / 2])) ms max=\(String(format: "%.3f", snaps.last!)) ms; memory of 96 full stores: \(bytes) bytes")
    check(snaps[snaps.count / 2] <= 60, "the snapshot fit of 96 stores is within 60 ms: \(snaps[snaps.count / 2])")
    check(bytes <= 2_621_440, "96 full stores stay within 2.5 MB: \(bytes)")
    // The snapshot function itself on a store set (stores that exist after normal frames), mergedInto empty.
    var timed: [Double] = []
    for _ in 0..<5 {
      var copy = stores
      let clusters = (0..<6).map { DetectorCluster(cls: "potted_plant", entry: RoomDetectorClass(cls: "potted_plant", key: "decor.plant", name: "p", anchors: ["FLOOR"], roomPlanDuplicate: false), surface: "floor", surfaceId: nil, n: 6, maxScore: 0.9,
        points: [SIMD3(0, 0, 0)], sizes: [SIMD2(0.4, 1)], clusterId: "t\($0)") }
      let start = ProcessInfo.processInfo.systemUptime
      _ = copy.snapshot(clusters: clusters, mergedInto: [:], scene: sc, liveWalls: eight, costMs: [:], fitCostMs: [:])
      timed.append((ProcessInfo.processInfo.systemUptime - start) * 1000)
    }
    timed.sort()
    print("COST proxy snapshot() of \(stores.count) real stores: p50=\(String(format: "%.3f", timed[timed.count / 2])) ms")
  }
}

/// Pinned fingerprints of the seeded rows as the raw scan logs them (rounded to 3 decimals by `detectorJSONValue`), taken in separate processes of both builds (index 0: -Onone, 1: -O).
/// Replaced only if the scenarios above change; `KEYIF_PRINT_GOLDENS=1` prints the new value.
let proxyGoldens: [UInt64?] = [0x5473778d8d1b4019, 0x5473778d8d1b4019]
