import Foundation
import CoreGraphics
import QuartzCore
import simd

// M9-6 S1-core pure tests of RoomLiveBoxMath (synthetic numbers only; no frame, image, ARKit, RoomPlan or UIKit):
// the projection round trip with the production marking path, 3D near clipping and 2D clipping, box and marker edges, the tracker (hysteresis, identity,
// smoothing, tracking and thermal inputs), chip selection, the mailboxes and the per-tick cost (`liveboxopt`, built with -O).
// Build: see tests/run-host-tests.sh (`livebox`, `liveboxopt`).

func check(_ condition: Bool, _ message: String) { if !condition { print("FAIL: " + message); exit(1) } }

struct LBRandom {
  var state: UInt64
  init(_ seed: UInt64) { state = seed }
  mutating func next() -> UInt64 {
    state &+= 0x9E37_79B9_7F4A_7C15
    var z = state
    z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
    z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
    return z ^ (z >> 31)
  }
  mutating func float(_ lo: Float, _ hi: Float) -> Float { lo + (hi - lo) * Float(next() >> 40) / Float(1 << 24) }
  mutating func int(_ n: Int) -> Int { Int(next() % UInt64(n)) }
}

/// iPhone-like intrinsics for a 1920 x 1440 image.
let lbIntrinsics = simd_float3x3(columns: (SIMD3(1560, 0, 0), SIMD3(0, 1560, 0), SIMD3(960, 720, 1)))
let lbResolution = SIMD2<Float>(1920, 1440)

/// Normalised image -> normalised viewport, as `ARFrame.displayTransform`: an optional flip and a k x 90 degree rotation about the image centre, then the
/// aspect-fill scale (the image covers the viewport) about the centre. Any invertible affine round-trips, so this proves conventions, not ARKit's own transform.
func lbDisplay(k: Int, flip: Bool, viewport: CGSize) -> CGAffineTransform {
  var t = CGAffineTransform(translationX: -0.5, y: -0.5)
  if flip { t = t.concatenating(CGAffineTransform(scaleX: -1, y: 1)) }
  t = t.concatenating(CGAffineTransform(rotationAngle: CGFloat(k) * .pi / 2))
  let image = k % 2 == 0 ? 1920.0 / 1440.0 : 1440.0 / 1920.0, view = Double(viewport.width / viewport.height)
  t = t.concatenating(image > view ? CGAffineTransform(scaleX: CGFloat(image / view), y: 1) : CGAffineTransform(scaleX: 1, y: CGFloat(view / image)))
  return t.concatenating(CGAffineTransform(translationX: 0.5, y: 0.5))
}
func lbCamera(_ transform: simd_float4x4 = matrix_identity_float4x4, display: CGAffineTransform = .identity, viewport: CGSize = CGSize(width: 400, height: 300)) -> RoomLiveBoxCamera {
  RoomLiveBoxCamera(transform: transform, intrinsics: lbIntrinsics, imageResolution: lbResolution, display: display, viewport: viewport)
}
func lbPose(_ r: inout LBRandom) -> simd_float4x4 {
  var axis = SIMD3<Float>(r.float(-1, 1), r.float(-1, 1), r.float(-1, 1))
  if simd_length(axis) < 0.1 { axis = SIMD3(0, 1, 0) }
  var m = simd_float4x4(simd_quatf(angle: r.float(0, 2 * .pi), axis: simd_normalize(axis)))
  m.columns.3 = SIMD4(r.float(-3, 3), r.float(-1, 2), r.float(-3, 3), 1)
  return m
}
func lbBox(_ id: String, _ kind: RoomLiveBoxKind = .detector, key: String = "decor.plant", style: RoomLiveBoxStyle = .solid, at c: SIMD3<Float> = SIMD3(0, 0, -2),
           size: SIMD3<Float> = SIMD3(0.4, 0.5, 0.4), yaw: Float = 0, anchor: String = "FLOOR", normal: SIMD3<Float>? = nil, label: String = "Bitki") -> RoomLiveBox {
  RoomLiveBox(id: id, kind: kind, style: style, key: key, label: label, center: c, size: size, yaw: yaw, anchor: anchor, normal: normal)
}
func lbOut(_ boxes: [RoomLiveBox], lane: [RoomLiveBox] = [], hidden: [String] = []) -> RoomLiveBoxPlanOutput {
  RoomLiveBoxPlanOutput(boxes: boxes, laneBoxes: lane, hiddenManualIds: hidden, hiddenOutside: 0)
}
func lbNear(_ a: Float, _ b: Float, _ tolerance: Float) -> Bool { abs(a - b) <= tolerance }
func lbLength(_ e: (SIMD3<Float>, SIMD3<Float>)) -> Float { simd_distance(e.0, e.1) }
let lbWide = CGSize(width: 400, height: 300)
func lbInGrown(_ p: CGPoint, _ viewport: CGSize) -> Bool { p.x >= -viewport.width - 1e-6 && p.x <= 2 * viewport.width + 1e-6 && p.y >= -viewport.height - 1e-6 && p.y <= 2 * viewport.height + 1e-6 }

/// A tracker with a visible detector box `id` (two generations) ticked to full opacity at `now`.
func lbVisible(_ tracker: inout RoomLiveBoxTracker, _ boxes: [RoomLiveBox], gen: inout Int, now: inout Double) {
  for _ in 0..<2 { gen += 1; tracker.apply(generation: gen, output: lbOut(boxes), now: now) }
  for _ in 0..<12 { now += 0.05; _ = tracker.tick(now: now, trackingNormal: true, reduceMotion: false, thermal: .nominal) }
}
func lbTick(_ tracker: inout RoomLiveBoxTracker, _ now: Double, reduce: Bool = false, normal: Bool = true, thermal: RoomFrameThermalState = .nominal) -> [RoomLiveTrackView] {
  tracker.tick(now: now, trackingNormal: normal, reduceMotion: reduce, thermal: thermal)
}

@main
struct RoomLiveBoxTests {
  static func main() {
    let optimised = ProcessInfo.processInfo.environment["KEYIF_HOST_OPTIMISED"] != nil

    // 1. Round trip: a world point in front of the camera, projected by `roomLiveViewPoint`, is mapped back by the production marking path
    //    (`placementViewportToImage` + `placementImageRay`); the ray passes within 1 mm per metre of the point.
    do {
      var rng = LBRandom(0xA11C_E001)
      var worst: Float = 0, tested = 0
      for i in 0..<200 {
        let viewport = i % 2 == 0 ? CGSize(width: 390, height: 750) : CGSize(width: 750, height: 390)
        let display = lbDisplay(k: i % 4, flip: (i / 4) % 2 == 1, viewport: viewport)
        let pose = lbPose(&rng)
        let camera = lbCamera(pose, display: display, viewport: viewport)
        check(camera.isUsable, "the test camera is usable")
        let depth = rng.float(0.5, 6)
        let local = SIMD4<Float>(rng.float(-0.8, 0.8) * depth, rng.float(-0.6, 0.6) * depth, -depth, 1)
        let world = pose * local
        let p = SIMD3(world.x, world.y, world.z)
        guard let view = roomLiveViewPoint(p, camera: camera) else { check(false, "a point in front has a view point (case \(i))"); return }
        let (u, v) = placementViewportToImage(view, viewSize: viewport, display: display, resolution: CGSize(width: 1920, height: 1440))
        let ray = placementImageRay(u: u, v: v, intrinsics: lbIntrinsics, cameraTransform: pose)
        let toPoint = p - ray.origin
        let off = simd_length(simd_cross(toPoint, ray.direction)), distance = simd_length(toPoint)
        worst = max(worst, off / distance); tested += 1
        check(off <= 1e-3 * distance, "case \(i): the marking ray passes \(off * 1000) mm from the point at \(distance) m (limit 1 mm per metre)")
        check(simd_dot(ray.direction, toPoint) > 0, "the ray points at the point")
      }
      print("round trip: \(tested) poses, worst miss \(worst * 1000) mm per metre")
      // Behind the near plane there is no view point.
      let cam = lbCamera()
      check(roomLiveViewPoint(SIMD3(0, 0, 1), camera: cam) == nil && roomLiveViewPoint(SIMD3(0, 0, -0.04), camera: cam) == nil && roomLiveViewPoint(SIMD3(0, 0, -0.06), camera: cam) != nil, "the near plane is 0.05 m")
      let centre = roomLiveViewPoint(SIMD3(0, 0, -2), camera: cam)!
      check(abs(centre.x - 200) < 1e-3 && abs(centre.y - 150) < 1e-3, "the optical axis lands in the viewport centre: \(centre)")
    }

    // 2. Clipping.
    do {
      let cam = lbCamera()
      check(roomLiveBoxProject([(SIMD3(0, 0, 1), SIMD3(1, 0, 2))], camera: cam).isEmpty, "an edge with both ends behind the camera is dropped")
      let one = roomLiveBoxProject([(SIMD3(0.2, 0, -1), SIMD3(0.2, 0, 1))], camera: cam)
      check(one.count == 1 && [one[0].0, one[0].1].allSatisfy { $0.x.isFinite && $0.y.isFinite && lbInGrown($0, lbWide) }, "an edge with one end behind is clipped at the near plane and stays finite: \(one)")
      // The clipped end sits exactly where z = -0.05 projects: 1560 * 0.2 / 0.05 px right of the centre, then clipped by the grown rectangle.
      let around = lbBox("a", at: SIMD3(0, 0, 0), size: SIMD3(4, 4, 4))
      let enclosing = roomLiveBoxProject(roomLiveBoxEdges(around), camera: cam)
      check(enclosing.allSatisfy { lbInGrown($0.0, lbWide) && lbInGrown($0.1, lbWide) } && !enclosing.isEmpty, "a box around the camera gives finite segments inside the grown rectangle: \(enclosing.count)")
      // Review M3: a wall box 0.3 m in front of the camera, much wider than the view, keeps its on-screen edges.
      let wall = lbBox("w", at: SIMD3(0, 0, -0.325), size: SIMD3(6, 0.3, 0.05), anchor: "WALL")
      let kept = roomLiveBoxProject(roomLiveBoxEdges(wall), camera: cam)
      let onScreen = kept.filter { s in CGRect(origin: .zero, size: lbWide).contains(s.0) || CGRect(origin: .zero, size: lbWide).contains(s.1) || (s.0.x < 0 && s.1.x > 400) }
      check(kept.count >= 4 && onScreen.count >= 4, "a wide wall box 0.3 m away keeps its on-screen edges: \(kept.count) kept, \(onScreen.count) crossing the view")
      check(kept.allSatisfy { lbInGrown($0.0, lbWide) && lbInGrown($0.1, lbWide) }, "and every end stays inside the grown rectangle")
      // 2D clip: exact intersection with the rectangle.
      let c2 = roomLiveClip2D(CGPoint(x: -100, y: 50), CGPoint(x: 100, y: 50), to: CGRect(x: 0, y: 0, width: 80, height: 100))!
      check(abs(c2.0.x) < 1e-9 && abs(c2.1.x - 80) < 1e-9 && c2.0.y == 50, "Liang-Barsky clips to the rectangle: \(c2)")
      check(roomLiveClip2D(CGPoint(x: -10, y: -10), CGPoint(x: -1, y: 200), to: CGRect(x: 0, y: 0, width: 80, height: 100)) == nil, "a segment entirely outside is dropped")
    }

    // 3. Edges and markers.
    do {
      let box = lbBox("b", at: SIMD3(1, 0.5, -3), size: SIMD3(0.4, 0.6, 0.8), yaw: 30 * .pi / 180)
      let edges = roomLiveBoxEdges(box)
      check(edges.count == 12, "a box has 12 edges")
      let lengths = edges.map(lbLength).sorted()
      check((0..<4).allSatisfy { lbNear(lengths[$0], 0.4, 1e-5) } && (4..<8).allSatisfy { lbNear(lengths[$0], 0.6, 1e-5) } && (8..<12).allSatisfy { lbNear(lengths[$0], 0.8, 1e-5) }, "each edge has the box's own length: \(lengths)")
      let corners = edges.flatMap { [$0.0, $0.1] }
      check(lbNear(corners.map(\.x).reduce(0, +) / Float(corners.count), 1, 1e-4) && lbNear(corners.map(\.y).reduce(0, +) / Float(corners.count), 0.5, 1e-4), "the box is centred on its centre")
      // The yaw is about +Y like `DetectorClusterBox.transform`: the depth axis (z) turns toward +x for a positive yaw.
      let turned = roomLiveBoxEdges(lbBox("t", at: .zero, size: SIMD3(0, 0, 2), yaw: .pi / 2)).map { [$0.0, $0.1] }.flatMap { $0 }
      check(turned.contains { lbNear($0.x, 1, 1e-5) } && turned.allSatisfy { abs($0.z) < 1e-5 }, "yaw 90 degrees turns +z onto +x")
      // Floor and ceiling markers: world x and z, a stem along the normal.
      let floor = roomLiveMarkerEdges(position: SIMD3(2, 0, 1), normal: SIMD3(0, 1, 0), anchor: "FLOOR")
      check(floor.count == 5 && floor.prefix(4).allSatisfy { lbNear($0.0.y, 0, 1e-6) && lbNear(lbLength($0), 0.24, 1e-5) }, "a floor marker is a 0.24 m square in the x-z plane plus a stem")
      check(lbNear(floor[4].1.y, 0.15, 1e-6) && floor[4].0 == SIMD3(2, 0, 1), "its stem is 0.15 m along the normal from the centre")
      check(floor.prefix(4).flatMap { [$0.0.x, $0.1.x] }.allSatisfy { lbNear($0, 1.88, 1e-5) || lbNear($0, 2.12, 1e-5) }, "the square spans +-0.12 m along world x")
      let ceiling = roomLiveMarkerEdges(position: SIMD3(0, 2.6, 0), normal: nil, anchor: "CEILING")
      check(ceiling.count == 5 && lbNear(ceiling[4].1.y, 2.6 - 0.15, 1e-6), "a ceiling marker without a normal falls back to (0, -1, 0)")
      let nonFiniteFloor = roomLiveMarkerEdges(position: SIMD3(0, 0, 0), normal: SIMD3(.nan, 1, 0), anchor: "FLOOR")
      check(nonFiniteFloor.count == 5 && lbNear(nonFiniteFloor[4].1.y, 0.15, 1e-6), "a floor marker with a nonfinite normal falls back to (0, 1, 0)")
      // Wall: x axis from the normal (n.z, 0, -n.x), y up.
      let wall = roomLiveMarkerEdges(position: SIMD3(0, 1.5, -3), normal: SIMD3(0, 0, 1), anchor: "WALL")
      check(wall.count == 5 && wall.prefix(4).allSatisfy { lbNear($0.0.z, -3, 1e-6) && lbNear($0.1.z, -3, 1e-6) }, "a wall marker lies in the wall plane")
      check(lbNear(wall[0].0.x, -0.12, 1e-5) && lbNear(wall[0].0.y, 1.38, 1e-5) && lbNear(wall[4].1.z, -3 + 0.15, 1e-6), "its basis is (n.z, 0, -n.x) and up, the stem along the normal")
      check(roomLiveMarkerEdges(position: SIMD3(0, 1.5, -3), normal: SIMD3(.nan, 0, .nan), anchor: "WALL").isEmpty, "a wall marker with a nonfinite normal has no edges")
      check(roomLiveMarkerEdges(position: SIMD3(0, 1.5, -3), normal: nil, anchor: "WALL").isEmpty && roomLiveMarkerEdges(position: SIMD3(0, 1.5, -3), normal: SIMD3(0, 1, 0), anchor: "WALL").isEmpty, "a wall marker without a horizontal normal has no edges")
      check(roomLiveMarkerEdges(position: SIMD3(0, 0, 0), normal: nil, anchor: "SURFACE").isEmpty && roomLiveMarkerEdges(position: SIMD3(.infinity, 0, 0), normal: nil, anchor: "FLOOR").isEmpty, "an unknown anchor or a nonfinite position has no edges")
    }

    // 4. Hysteresis.
    do {
      let a = lbBox("A"), m = lbBox("M", .manual, at: SIMD3(0, 0, -1), size: SIMD3(0.24, 0.24, 0.24), anchor: "FLOOR", normal: SIMD3(0, 1, 0), label: "Perde")
      var t = RoomLiveBoxTracker()
      var now = 0.0, gen = 0
      gen += 1; t.apply(generation: gen, output: lbOut([a]), now: now)
      for _ in 0..<10 { now += 0.1; check(lbTick(&t, now).isEmpty, "a box in one generation is not drawn") }
      gen += 1; t.apply(generation: gen, output: lbOut([a]), now: now)
      var shown: [RoomLiveTrackView] = []
      for _ in 0..<8 { now += 0.05; shown = lbTick(&t, now) }
      check(shown.count == 1 && shown[0].id == "A" && shown[0].opacity > 0.99, "a box is drawn after 2 consecutive generations and fades in")
      check(t.stats.appeared == 1, "appeared counts it")
      // A gap while pending resets it.
      var p = RoomLiveBoxTracker(); var pn = 0.0, pg = 0
      pg += 1; p.apply(generation: pg, output: lbOut([a]), now: pn)
      pg += 1; p.apply(generation: pg, output: lbOut([]), now: pn)
      pg += 1; p.apply(generation: pg, output: lbOut([a]), now: pn)
      for _ in 0..<10 { pn += 0.1; _ = lbTick(&p, pn) }
      check(lbTick(&p, pn + 0.1).isEmpty, "a gap of one generation while pending resets the count")
      pg += 1; p.apply(generation: pg, output: lbOut([a]), now: pn)
      for _ in 0..<8 { pn += 0.05; shown = lbTick(&p, pn) }
      check(shown.count == 1, "and two consecutive generations after the gap draw it")
      // A visible track survives 2 missing generations and leaves after 3.
      for missing in 1...2 {
        gen += 1; t.apply(generation: gen, output: lbOut([]), now: now)
        for _ in 0..<10 { now += 0.05; shown = lbTick(&t, now) }
        check(shown.count == 1 && shown[0].opacity > 0.99, "still drawn after \(missing) missing generation(s)")
      }
      gen += 1; t.apply(generation: gen, output: lbOut([]), now: now)
      now += 0.15; shown = lbTick(&t, now)
      check(shown.count == 1 && shown[0].opacity < 1 && shown[0].opacity > 0, "it fades out over 0.3 s after the third: \(shown.first?.opacity ?? -1)")
      now += 0.2; check(lbTick(&t, now).isEmpty, "and is gone after the fade")
      check(t.stats.leftPlan == 1, "left.plan counts it")
      // A manual-hidden track leaves on the first such generation.
      var h = RoomLiveBoxTracker(); var hn = 0.0, hg = 0
      lbVisible(&h, [a], gen: &hg, now: &hn)
      hg += 1; h.apply(generation: hg, output: lbOut([], hidden: ["A"]), now: hn)
      hn += 0.08; shown = lbTick(&h, hn)
      check(shown.count == 1 && shown[0].opacity < 1, "a manual-takeover track fades out (0.15 s)")
      hn += 0.1; check(lbTick(&h, hn).isEmpty, "and is gone after one generation")
      check(h.stats.leftManual == 1, "left.manual counts it")
      // A manual track appears at once and goes on undo.
      var u = RoomLiveBoxTracker(); var un = 0.0
      u.setManual([m], now: un)
      _ = lbTick(&u, un)
      un += 0.05; shown = lbTick(&u, un)
      check(shown.count == 1 && shown[0].box.kind == .manual && shown[0].opacity > 0.2, "a manual mark appears at once (fade-in 0.15 s): \(shown.first?.opacity ?? -1)")
      un += 0.2; shown = lbTick(&u, un)
      check(shown.count == 1 && shown[0].opacity > 0.99, "and is fully drawn after the fade")
      u.setManual([], now: un)
      un += 0.05; shown = lbTick(&u, un)
      check(shown.count == 1 && shown[0].opacity < 1, "undo fades the marker out")
      un += 0.2; check(lbTick(&u, un).isEmpty, "and removes it")
      // Reduce Motion: on and off only.
      var r = RoomLiveBoxTracker(); let rn = 0.0
      r.setManual([m], now: rn); shown = lbTick(&r, rn, reduce: true)
      check(shown.count == 1 && shown[0].opacity == 1, "Reduce Motion: a manual mark is on at once")
      r.setManual([], now: rn); check(lbTick(&r, rn + 0.01, reduce: true).isEmpty, "Reduce Motion: undo is off at once")
      // Undo then redo inside the fade: one track per id, revived (no duplicate drawn).
      var v = RoomLiveBoxTracker(); var vn = 0.0
      v.setManual([m], now: vn); _ = lbTick(&v, vn)
      vn += 0.3; shown = lbTick(&v, vn)
      v.setManual([], now: vn)
      vn += 0.05; shown = lbTick(&v, vn)
      check(shown.count == 1 && shown[0].opacity < 1, "undo starts a fade-out")
      v.setManual([m], now: vn)
      vn += 0.02; shown = lbTick(&v, vn)
      check(shown.count == 1 && shown[0].id == m.id, "redo inside the fade revives the track: exactly one view with that id (\(shown.count))")
      vn += 0.3; shown = lbTick(&v, vn)
      check(shown.count == 1 && shown[0].opacity > 0.99, "and it is fully drawn afterwards, not removed with the old fade")
      // A style change applies at once; the label too.
      var s = RoomLiveBoxTracker(); var sn = 0.0, sg = 0
      lbVisible(&s, [a], gen: &sg, now: &sn)
      sg += 1; s.apply(generation: sg, output: lbOut([lbBox("A", style: .dashed, label: "Yeni")]), now: sn)
      sn += 0.01; shown = lbTick(&s, sn)
      check(shown.count == 1 && shown[0].box.style == .dashed && shown[0].box.label == "Yeni" && shown[0].opacity > 0.99, "a style change applies at once with no fade")
      // An old or repeated generation is ignored.
      s.apply(generation: sg, output: lbOut([]), now: sn); s.apply(generation: sg - 1, output: lbOut([]), now: sn)
      check(lbTick(&s, sn + 0.01).count == 1 && s.lastGeneration == sg, "a repeated generation changes nothing")
      // Lane boxes (S1-lane seam) follow the same hysteresis through `laneBoxes`.
      var l = RoomLiveBoxTracker(); var ln = 0.0
      let lane = lbBox("L", .lane, key: "textiles.cushion", style: .dotted, at: SIMD3(1, 0.8, -2), size: SIMD3(0.2, 0.2, 0.16), anchor: "FLOOR")
      l.apply(generation: 1, output: lbOut([], lane: [lane]), now: ln)
      l.apply(generation: 2, output: lbOut([], lane: [lane]), now: ln)
      for _ in 0..<8 { ln += 0.05; shown = lbTick(&l, ln) }
      check(shown.count == 1 && shown[0].box.kind == .lane && shown[0].box.style == .dotted, "a lane box is tracked like a detector box")
    }

    // 5. Identity: ids match; a handover happens only along a real merge (the box carries the ids it absorbed).
    do {
      let a = lbBox("A", key: "textiles.curtain", at: SIMD3(1, 1.2, -2), size: SIMD3(1.2, 2, 0.15), anchor: "WALL")
      var t = RoomLiveBoxTracker(); var now = 0.0, gen = 0
      lbVisible(&t, [a], gen: &gen, now: &now)
      // A merge made another cluster the lead: the new box carries the absorbed id A, so the track is the same object: no new track, no fade.
      var b = a; b.id = "B"; b.center = SIMD3(1.2, 1.2, -2); b.aliases = ["A"]
      gen += 1; t.apply(generation: gen, output: lbOut([b]), now: now)
      now += 0.02
      var views = lbTick(&t, now)
      check(views.count == 1 && views[0].id == "B" && views[0].opacity > 0.99 && t.stats.handovers == 1 && t.trackCount == 1, "a lead change along a merge is a handover: \(views.map(\.id)) \(t.stats.handovers)")
      // The same box under a new id WITHOUT a merge relation (same key, same place) is a new track: the original is not taken.
      var c = b; c.id = "C"; c.aliases = []
      gen += 1; t.apply(generation: gen, output: lbOut([c]), now: now)
      now += 0.02; views = lbTick(&t, now)
      check(views.count == 1 && views[0].id == "B" && t.trackCount == 1 && t.stats.handovers == 1, "an unrelated new id is a new pending track and the old one stays")
      gen += 1; t.apply(generation: gen, output: lbOut([c]), now: now)
      for _ in 0..<8 { now += 0.05; views = lbTick(&t, now) }
      check(views.contains { $0.id == "C" } && views.contains { $0.id == "B" } && t.stats.handovers == 1, "after two generations C is drawn too and B has missed two")
      gen += 1; t.apply(generation: gen, output: lbOut([c]), now: now)
      for _ in 0..<10 { now += 0.05; views = lbTick(&t, now) }
      check(views.map(\.id) == ["C"], "and B leaves after its third missing generation: \(views.map(\.id))")
      // Far apart or unrelated: no handover either.
      var t2 = RoomLiveBoxTracker(); var n2 = 0.0, g2 = 0
      lbVisible(&t2, [a], gen: &g2, now: &n2)
      var far = a; far.id = "F"; far.center = SIMD3(3, 1.2, -2)
      g2 += 1; t2.apply(generation: g2, output: lbOut([far]), now: n2)
      n2 += 0.02; views = lbTick(&t2, n2)
      check(views.map(\.id) == ["A"] && t2.stats.handovers == 0, "an unrelated box elsewhere is no handover")
      // Two merged boxes claim one track: the nearest takes it, the other starts new.
      var t3 = RoomLiveBoxTracker(); var n3 = 0.0, g3 = 0
      lbVisible(&t3, [a], gen: &g3, now: &n3)
      var near1 = a; near1.id = "N1"; near1.center = SIMD3(1.3, 1.2, -2); near1.aliases = ["A"]
      var near2 = a; near2.id = "N2"; near2.center = SIMD3(1.1, 1.2, -2); near2.aliases = ["A"]
      g3 += 1; t3.apply(generation: g3, output: lbOut([near1, near2]), now: n3)
      n3 += 0.02; views = lbTick(&t3, n3)
      check(views.map(\.id) == ["N2"] && t3.stats.handovers == 1, "the nearest claimant takes the handover: \(views.map(\.id))")
      // Two visible fragments merge: the lead B keeps its own track and carries the absorbed id A. A fades at once, not after three generations.
      var mt = RoomLiveBoxTracker(); var mn = 0.0, mg = 0
      var fragB = a; fragB.id = "B"; fragB.center = SIMD3(2.5, 1.2, -2)
      lbVisible(&mt, [a, fragB], gen: &mg, now: &mn)
      check(Set(lbTick(&mt, mn + 0.01).map(\.id)) == ["A", "B"], "two separate fragments are both drawn")
      var lead = fragB; lead.center = SIMD3(1.7, 1.2, -2); lead.size.x = 2.5; lead.aliases = ["A"]
      mg += 1; mt.apply(generation: mg, output: lbOut([lead]), now: mn)
      mn += 0.15; views = lbTick(&mt, mn)
      check(views.count == 2 && views.first { $0.id == "A" }.map { $0.opacity < 0.6 } == true, "the absorbed fragment is already fading one tick after the merge: \(views.map { ($0.id, $0.opacity) })")
      mn += 0.4; views = lbTick(&mt, mn)
      check(views.map(\.id) == ["B"] && mt.stats.leftPlan == 1 && mt.stats.handovers == 0, "and is gone within 0.5 s, with no handover: \(views.map(\.id))")
      // Review M1 probe, generations g1-g5. A is visible after g2. In g3 it is missing one generation while an unrelated box X of the same key stands next to it.
      // The original must not be taken (X would be drawn at once and A would go back to pending): A stays drawn, keeps its id, X appears after two generations.
      var p = RoomLiveBoxTracker(); var pn = 0.0, pg = 0
      var x = a; x.id = "X"; x.center = SIMD3(1.15, 1.2, -2)
      lbVisible(&p, [a], gen: &pg, now: &pn)                                    // g1, g2: A visible
      pg += 1; p.apply(generation: pg, output: lbOut([x]), now: pn)              // g3: A missing once, X new
      pn += 0.02; views = lbTick(&p, pn)
      check(views.map(\.id) == ["A"] && views[0].opacity > 0.99, "g3: the original is still drawn and X is not drawn yet: \(views.map(\.id))")
      pg += 1; p.apply(generation: pg, output: lbOut([a, x]), now: pn)           // g4: A returns, X second generation
      for _ in 0..<8 { pn += 0.05; views = lbTick(&p, pn) }
      check(Set(views.map(\.id)) == ["A", "X"] && views.allSatisfy { $0.opacity > 0.99 }, "g4: A never went back to pending and X is drawn after its second generation: \(views.map(\.id))")
      pg += 1; p.apply(generation: pg, output: lbOut([a, x]), now: pn)           // g5
      pn += 0.05; views = lbTick(&p, pn)
      check(Set(views.map(\.id)) == ["A", "X"] && p.stats.handovers == 0 && p.stats.appeared == 2 && p.stats.leftPlan == 0, "g5: both stay, with no handover, no rename and no departure: \(p.stats)")
      // A track missing one generation is not renamed by a box that merely resembles it (same key, same place), merged or not: only an alias counts.
      var q = RoomLiveBoxTracker(); var qn = 0.0, qg = 0
      lbVisible(&q, [a], gen: &qg, now: &qn)
      qg += 1; q.apply(generation: qg, output: lbOut([]), now: qn)
      var twin = a; twin.id = "T"
      qg += 1; q.apply(generation: qg, output: lbOut([twin]), now: qn)
      qn += 0.02; views = lbTick(&q, qn)
      check(views.map(\.id) == ["A"] && q.stats.handovers == 0, "a lookalike with a new id never takes a track that missed a generation")
    }

    // 6. Smoothing.
    do {
      let a = lbBox("A", at: SIMD3(0, 0.25, -2))
      var t = RoomLiveBoxTracker(); var now = 0.0, gen = 0
      lbVisible(&t, [a], gen: &gen, now: &now)
      var moved = a; moved.center.x += 0.3
      gen += 1; t.apply(generation: gen, output: lbOut([moved]), now: now)
      for _ in 0..<7 { now += 1.0 / 30; _ = lbTick(&t, now) }
      now += 1.0 / 60
      let view = lbTick(&t, now)[0]
      let covered = view.box.center.x / 0.3
      check(abs(covered - 0.632) < 0.03, "after 0.25 s the eased centre covers 63 % +- 3 % of a 0.3 m step: \(covered)")
      check(t.stats.snaps == 0, "a 0.3 m step does not snap")
      // A 0.6 m step snaps, with the opacity dipping to 0.5 and recovering over 0.2 s.
      var j = RoomLiveBoxTracker(); var jn = 0.0, jg = 0
      lbVisible(&j, [a], gen: &jg, now: &jn)
      var jumped = a; jumped.center.x += 0.6
      jg += 1; j.apply(generation: jg, output: lbOut([jumped]), now: jn)
      jn += 0.001; let snapped = lbTick(&j, jn)[0]
      check(lbNear(snapped.box.center.x, 0.6, 1e-4) && j.stats.snaps == 1 && lbNear(snapped.opacity, 0.5, 0.02), "a 0.6 m step snaps and dips the opacity to 0.5: \(snapped.box.center.x) \(snapped.opacity)")
      jn += 0.1; check(lbNear(lbTick(&j, jn)[0].opacity, 0.75, 0.05), "halfway through the recovery the opacity is 0.75")
      jn += 0.15; check(lbNear(lbTick(&j, jn)[0].opacity, 1, 1e-3), "and it is back to 1 after 0.2 s")
      // Size changes above 50 % and yaw changes above 45 degrees snap too.
      var z = RoomLiveBoxTracker(); var zn = 0.0, zg = 0
      lbVisible(&z, [a], gen: &zg, now: &zn)
      var grown = a; grown.size.x *= 1.6
      zg += 1; z.apply(generation: zg, output: lbOut([grown]), now: zn)
      check(z.stats.snaps == 1, "a 60 % size change snaps")
      var turned = grown; turned.yaw = 1.0
      zg += 1; z.apply(generation: zg, output: lbOut([turned]), now: zn)
      check(z.stats.snaps == 2, "a 57 degree yaw change snaps")
      // Yaw takes the shortest way: 350 degrees to 10 degrees passes 0, never 180.
      var y = RoomLiveBoxTracker(); var yn = 0.0, yg = 0
      let from = lbBox("Y", yaw: 350 * .pi / 180)
      lbVisible(&y, [from], gen: &yg, now: &yn)
      var to = from; to.yaw = 10 * .pi / 180
      yg += 1; y.apply(generation: yg, output: lbOut([to]), now: yn)
      var previous = Float(350 * Float.pi / 180)
      for _ in 0..<12 {
        yn += 1.0 / 30
        let yaw = lbTick(&y, yn)[0].box.yaw
        check(abs(roomLiveYawDifference(yaw, .pi)) > 1.2 && roomLiveYawDifference(yaw, previous) >= -1e-6, "yaw eases the short way: \(yaw * 180 / .pi) degrees")
        previous = yaw
      }
      check(abs(roomLiveYawDifference(previous, to.yaw)) < 0.12, "and gets near the target: \(previous * 180 / .pi)")
      // Reduce Motion snaps the pose.
      var rm = RoomLiveBoxTracker(); var rn = 0.0, rg = 0
      lbVisible(&rm, [a], gen: &rg, now: &rn)
      rg += 1; rm.apply(generation: rg, output: lbOut([moved]), now: rn)
      rn += 0.01; let reduced = lbTick(&rm, rn, reduce: true)[0]
      check(lbNear(reduced.box.center.x, 0.3, 1e-5) && reduced.opacity == 1, "Reduce Motion: the pose snaps and the opacity does not dip")
    }

    // 7. Chips.
    do {
      func cand(_ id: String, _ kind: RoomLiveBoxKind = .detector, _ d: Float = 100, pinned: Bool = false) -> RoomLiveChipCandidate {
        RoomLiveChipCandidate(id: id, kind: kind, screenDistance: d, pinned: pinned)
      }
      let many = (0..<10).map { cand("d\($0)", .detector, Float($0)) }
      check(roomLiveChipSelection(many, previous: []) == (0..<6).map { "d\($0)" }, "at most 6 chips, the nearest to the screen centre")
      let mixed = [cand("l1", .lane, 1), cand("d1", .detector, 1), cand("m1", .manual), cand("m2", .manual, pinned: true)] + (2..<9).map { cand("d\($0)", .detector, Float($0)) }
      let order = roomLiveChipSelection(mixed, previous: [])
      check(order.prefix(3) == ["m2", "m1", "d1"] && order.count == 6 && !order.contains("l1"), "pinned manual first, other manual next, then detectors, lane last: \(order)")
      let lanePlace = roomLiveChipSelection([cand("l1", .lane, 1), cand("d1", .detector, 50)], previous: [])
      check(lanePlace == ["d1", "l1"], "lane boxes come after detector boxes")
      // Stickiness: equal priority never swaps; one better candidate does not displace; two do.
      let held = (0..<6).map { cand("h\($0)", .detector, Float(10 + $0)) }
      let prev = held.map(\.id)
      check(roomLiveChipSelection(held + [cand("x", .detector, 15)], previous: prev) == roomLiveChipSelection(held, previous: prev), "an equal-priority newcomer does not swap")
      check(Set(roomLiveChipSelection(held + [cand("x", .detector, 1)], previous: prev)) == Set(prev), "one better newcomer does not displace a chip holder")
      let two = Set(roomLiveChipSelection(held + [cand("x", .detector, 1), cand("y", .detector, 2)], previous: prev))
      check(two.contains("x") && !two.contains("h5") && two.contains("h4") && two.count == 6, "two better newcomers displace the worst holder, one slot per displacement: \(two.sorted())")
      check(!roomLiveChipSelection(held, previous: prev + ["gone"]).contains("gone"), "a holder that is no longer a candidate loses its chip")
      check(roomLiveChipSelection([], previous: ["a"]).isEmpty && roomLiveChipSelection(many, previous: [], maxChips: 0).isEmpty, "no candidates, no chips")
      check(roomLiveChipText("Perde") == "Perde" && roomLiveChipText(String(repeating: "a", count: 25)).count == 18 && roomLiveChipText(String(repeating: "a", count: 25)).hasSuffix("\u{2026}"), "chip text is cut to 18 characters")

      // The frame function: the distance, size and anchor rules, the pin, the thermal and the 6 m cull.
      let cam = lbCamera()
      func view(_ b: RoomLiveBox, opacity: Float = 1, created: Double = 0) -> RoomLiveTrackView { RoomLiveTrackView(box: b, opacity: opacity, createdAt: created) }
      let near = view(lbBox("near", at: SIMD3(0, 0, -2), size: SIMD3(0.3, 0.3, 0.3)))
      let far = view(lbBox("far", at: SIMD3(0, 0, -5), size: SIMD3(0.5, 0.5, 0.5)))
      let beyond = view(lbBox("beyond", at: SIMD3(0, 0, -7), size: SIMD3(2, 2, 2)))
      let tiny = view(lbBox("tiny", at: SIMD3(0.3, 0, -3.5), size: SIMD3(0.2, 0.2, 0.2)))
      let faint = view(lbBox("faint", at: SIMD3(-0.3, 0, -2), size: SIMD3(0.3, 0.3, 0.3)), opacity: 0.4)
      let frame = roomLiveFrame([near, far, beyond, tiny, faint], camera: cam, thermal: .nominal, previousChips: [], now: 1)
      let ids = frame.tracks.map(\.view.id)
      check(ids.contains("far") && !ids.contains("beyond") && ids.contains("tiny"), "the 6 m cull drops a box 7 m away: \(ids)")
      check(frame.chips == ["near"], "chips only for boxes within 4 m, at least 24 pt tall and at least 0.5 opaque: \(frame.chips)")
      let tinyTrack = frame.tracks.first { $0.view.id == "tiny" }!
      check(tinyTrack.chipAnchor != nil && tinyTrack.segments.count == 12, "a drawn box without a chip still has its segments and anchor")
      // An anchor behind the camera: no chip.
      let straddle = view(lbBox("straddle", at: SIMD3(0, 0, 0.2), size: SIMD3(0.4, 2, 1)))
      let sf = roomLiveFrame([straddle], camera: cam, thermal: .nominal, previousChips: [], now: 1)
      check(sf.chips.isEmpty && (sf.tracks.first.map { $0.chipAnchor == nil } ?? true), "no chip when the anchor is behind the near plane")
      // Manual: the newest is pinned for 5 s; manual before detectors; the dot is the projected centre.
      func manual(_ id: String, x: Float, created: Double) -> RoomLiveTrackView {
        view(lbBox(id, .manual, at: SIMD3(x, 0, -1.5), size: SIMD3(0.24, 0.24, 0.24), anchor: "FLOOR", normal: SIMD3(0, 1, 0), label: id), created: created)
      }
      let dets = (0..<8).map { view(lbBox("d\($0)", at: SIMD3(Float($0 % 4) * 0.3 - 0.45, 0.1 * Float($0 / 4), -2), size: SIMD3(0.3, 0.3, 0.3))) }
      let mf = roomLiveFrame(dets + [manual("m1", x: -0.5, created: 0), manual("m2", x: 0.5, created: 1)], camera: cam, thermal: .nominal, previousChips: [], now: 2)
      check(mf.chips.prefix(2).sorted() == ["m1", "m2"] && mf.chips.count == 6, "both manual marks get chips before any detector box: \(mf.chips)")
      check(mf.tracks.last!.dot != nil && mf.tracks.first!.dot == nil, "a manual marker has a centre dot, a detector box has none")
      // The pin matters when manual marks compete with more than 6 chips; check the candidates directly through the frame.
      let crowd = (0..<8).map { manual("c\($0)", x: Float($0) * 0.08 - 0.3, created: Double($0)) }
      let cf = roomLiveFrame(crowd, camera: cam, thermal: .nominal, previousChips: [], now: 7.5)
      check(cf.chips.contains("c7") && cf.chips.count == 6, "the newest manual mark keeps a chip (pinned within 5 s of its creation): \(cf.chips)")
      // Thermal: serious draws but shows no chips; critical draws nothing.
      let serious = roomLiveFrame([near], camera: cam, thermal: .serious, previousChips: [], now: 1)
      check(serious.tracks.count == 1 && serious.chips.isEmpty, "serious thermal: no chips")
      let critical = roomLiveFrame([near], camera: cam, thermal: .critical, previousChips: [], now: 1)
      check(critical.tracks.isEmpty && critical.chips.isEmpty, "critical thermal: nothing is drawn")
      check(roomLiveFrame([near], camera: lbCamera(viewport: .zero), thermal: .nominal, previousChips: [], now: 1).tracks.isEmpty, "an unusable camera draws nothing")
    }

    // 8. Tracking and thermal inputs of the tracker.
    do {
      let a = lbBox("A")
      var t = RoomLiveBoxTracker(); var now = 0.0, gen = 0
      lbVisible(&t, [a], gen: &gen, now: &now)
      now += 0.1; var views = lbTick(&t, now, normal: false)
      check(views.count == 1 && lbNear(views[0].opacity, 0.5, 0.05), "tracking not normal fades to 0 over 0.2 s: \(views.first?.opacity ?? -1)")
      now += 0.15; check(lbTick(&t, now, normal: false).isEmpty, "and everything is hidden after 0.2 s")
      check(t.stats.trackingDrops == 1, "the tracking drop is counted")
      now += 0.25; views = lbTick(&t, now, normal: true)
      check(views.count == 1 && views[0].opacity > 0.99, "it comes back when tracking is normal again, with no re-confirmation: \(views.first?.opacity ?? -1)")
      check(lbTick(&t, now + 0.05, thermal: .critical).isEmpty, "critical thermal: nothing is drawn")
      check(lbTick(&t, now + 0.1, thermal: .serious).count == 1, "serious thermal still returns the tracks (the chips are the frame's concern)")
      var rm = RoomLiveBoxTracker(); var rn = 0.0, rg = 0
      lbVisible(&rm, [a], gen: &rg, now: &rn)
      check(lbTick(&rm, rn + 0.01, reduce: true, normal: false).isEmpty && lbTick(&rm, rn + 0.02, reduce: true, normal: true).count == 1, "Reduce Motion: tracking loss is on and off only")
    }

    // 9. Mailboxes.
    do {
      let mailbox = DetectorLiveBoxMailbox()
      check(mailbox.peek() == nil, "an empty mailbox peeks nil")
      mailbox.offer(lbOut([lbBox("A")]))
      mailbox.offer(lbOut([lbBox("A"), lbBox("B")]))
      let first = mailbox.peek()!
      check(first.generation == 2 && first.output.boxes.count == 2, "each offer is a new generation")
      check(mailbox.peek()!.generation == 2, "peeking does not advance it")
      mailbox.close()
      mailbox.offer(lbOut([]))
      check(mailbox.peek() == nil, "after close an offer is ignored and peek is nil")
      let manual = DetectorManualMailbox()
      check(manual.peek().isEmpty, "the manual mailbox starts empty")
      manual.offer([DetectorManualPoint(key: "textiles.curtain", position: SIMD3(1, 1, 1))])
      check(manual.peek().count == 1 && manual.peek()[0].key == "textiles.curtain", "the manual mailbox holds the latest marks")
      manual.close(); manual.offer([DetectorManualPoint(key: "x", position: .zero)])
      check(manual.peek().isEmpty, "closed: nothing")
      check(RoomLiveBoxes.detectorEnabled && RoomLiveBoxes.manualEnabled, "both switches are on by default")
    }

    // 11. Manual box builder and the bounded sampler.
    do {
      let wall = SurfaceHit(kind: .wall, surfaceId: UUID(), worldPoint: SIMD3(1, 1.5, -3), normal: SIMD3(0, 0, 1), local: SIMD2(1, 0.15), distance: 2)
      let mark = RoomMark(key: "textiles.curtain", hit: wall, position: SIMD3(1, 1.5, -3), arDeltaCm: nil)
      let box = roomLiveManualBox(mark, label: "Perde")
      check(box.id == mark.id.uuidString && box.kind == .manual && box.style == .solid && box.key == "textiles.curtain" && box.label == "Perde"
        && box.center == SIMD3(1, 1.5, -3) && box.size == SIMD3(repeating: roomLiveMarkerSide) && box.anchor == "WALL" && box.normal == SIMD3(0, 0, 1), "a manual mark becomes a solid surface-marker box with the mark's id, key, label, anchor and normal")
      check(roomLiveMarkerEdges(position: box.center, normal: box.normal, anchor: box.anchor).count == 5, "and it has marker edges")
      var sampler = RoomLiveSampler(cap: 100)
      check(sampler.percentile(0.5) == nil && sampler.latencyJSON["p50"] is NSNull && sampler.latencyJSON["max"] is NSNull, "an empty sampler has null latency")
      for i in 0..<10_000 { sampler.add(Double(i % 1000)) }
      sampler.add(.nan); sampler.add(-1)
      check(sampler.count == 10_000 && sampler.maxValue == 999, "count and max cover every sample, nonfinite and negative values are ignored")
      check(abs((sampler.percentile(0.5) ?? 0) - 500) < 60 && abs((sampler.percentile(0.95) ?? 0) - 950) < 60, "the decimated percentiles stay close: \(sampler.percentile(0.5) ?? -1) \(sampler.percentile(0.95) ?? -1)")
    }

    // 10. Per-tick cost: 60 detector, 20 lane and 40 manual tracks (120) through the tracker and the whole draw frame (projection, near and 2D clipping,
    //     chip anchors and selection). Budget p95 <= 0.3 ms in the -O build (`liveboxopt`); the default -Onone build only prints.
    do {
      var rng = LBRandom(0xC057_0001)
      var pose = matrix_identity_float4x4; pose.columns.3 = SIMD4(0, 1.5, 0, 1)
      let cam = lbCamera(pose, display: lbDisplay(k: 1, flip: false, viewport: CGSize(width: 390, height: 750)), viewport: CGSize(width: 390, height: 750))
      func around(_ i: Int) -> SIMD3<Float> {
        let angle = rng.float(-0.6, 0.6), distance = rng.float(0.8, 5.5)
        return SIMD3(sin(angle) * distance, rng.float(0.1, 2.2), -cos(angle) * distance)
      }
      let detectors = (0..<60).map { lbBox("d\($0)", .detector, key: "decor.plant", at: around($0), size: SIMD3(rng.float(0.2, 1.2), rng.float(0.2, 1.5), rng.float(0.1, 0.6)), yaw: rng.float(0, 6), label: "Bitki") }
      let lanes = (0..<20).map { lbBox("l\($0)", .lane, key: "textiles.cushion", style: .dotted, at: around($0), size: SIMD3(0.2, 0.2, 0.16), label: "Yastik") }
      let manuals = (0..<40).map { lbBox("m\($0)", .manual, at: around($0), size: SIMD3(0.24, 0.24, 0.24), anchor: "FLOOR", normal: SIMD3(0, 1, 0), label: "Perde") }
      var tracker = RoomLiveBoxTracker()
      var now = 0.0
      tracker.setManual(manuals, now: now)
      for g in 1...2 { tracker.apply(generation: g, output: lbOut(detectors, lane: lanes), now: now) }
      var chips: [String] = []
      for _ in 0..<20 { now += 1.0 / 30; _ = lbTick(&tracker, now) }
      var samples: [Double] = []
      var drawn = 0
      for _ in 0..<(optimised ? 600 : 40) {
        now += 1.0 / 30
        let start = CACurrentMediaTime()
        let views = tracker.tick(now: now, trackingNormal: true, reduceMotion: false, thermal: .nominal)
        let frame = roomLiveFrame(views, camera: cam, thermal: .nominal, previousChips: chips, now: now)
        samples.append((CACurrentMediaTime() - start) * 1000)
        chips = frame.chips; drawn = frame.tracks.count
      }
      check(drawn > 60 && chips.count == 6, "the cost workload draws most of its 120 tracks and 6 chips: \(drawn) tracks, \(chips.count) chips")
      let p50 = detectorPercentile(samples, 0.5)!, p95 = detectorPercentile(samples, 0.95)!, worst = samples.max()!
      let limit = optimised ? 0.3 : Double.greatestFiniteMagnitude
      print("COST live box tick (120 tracks, \(drawn) drawn, tracker + projection + clipping + chips, \(optimised ? "-O" : "-Onone")): p50=\(String(format: "%.3f", p50)) ms p95=\(String(format: "%.3f", p95)) ms max=\(String(format: "%.3f", worst)) ms (budget \(optimised ? "\(limit) ms" : "none, -Onone"))")
      check(p95 <= limit, "live box tick p95 \(p95) ms over \(limit)")
    }
    print("RoomLiveBoxTests OK")
  }
}
