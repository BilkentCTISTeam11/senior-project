import Foundation
import CoreGraphics
import CoreVideo
import QuartzCore
import simd

// M9-1d Part B-shadow host tests (synthetic numbers only; no frame, pixel buffer, ARKit or model): the near-mode depth statistic,
// back-projection, track admission by viewpoint, the residual limit, the footprint verdicts, the triangulated virtual point behind
// a mirror (the depth point on the wall is NOT rejected by the footprint), the ceiling hang / `tooLow`, the triangulation and plane
// fallbacks, the 2D vetoes, the bounded JSON with the new members and the per-frame cost.
// Build: see tests/run-host-tests.sh (`depth`).

func check(_ condition: Bool, _ message: String) { if !condition { print("FAIL: " + message); exit(1) } }
func near(_ a: Float, _ b: Float, _ tolerance: Float = 1e-3) -> Bool { abs(a - b) <= tolerance }
func near(_ a: SIMD3<Float>, _ b: SIMD3<Float>, _ tolerance: Float = 1e-3) -> Bool { simd_distance(a, b) <= tolerance }

let intrinsics = simd_float3x3(columns: (SIMD3(1000, 0, 0), SIMD3(0, 1000, 0), SIMD3(960, 720, 1)))
func lookAt(_ from: SIMD3<Float>, _ to: SIMD3<Float>) -> simd_float4x4 {
  let forward = simd_normalize(to - from)
  let right = simd_normalize(simd_cross(forward, SIMD3(0, 1, 0)))
  let up = simd_cross(right, forward)
  return simd_float4x4(columns: (SIMD4(right, 0), SIMD4(up, 0), SIMD4(-forward, 0), SIMD4(from, 1)))
}
func camera(_ from: SIMD3<Float>, _ to: SIMD3<Float>) -> RoomCropCamera {
  RoomCropCamera(transform: lookAt(from, to), intrinsics: intrinsics, resolution: SIMD2(1920, 1440))
}
func entry(_ cls: String, _ key: String, _ anchors: [String], threshold: Float? = nil) -> RoomDetectorClass {
  RoomDetectorClass(cls: cls, key: key, name: cls, anchors: anchors, roomPlanDuplicate: false, threshold: threshold)
}
let plant = entry("potted_plant", "decor.plant", ["FLOOR"])
let chandelier = entry("chandelier", "lighting.chandelier", ["CEILING"])
let mirror = entry("mirror", "decor.mirror", ["WALL"])
let art = entry("painting_frame", "decor.wall_art", ["WALL"])

/// A 4 x 4 m room, floor 0, ceiling 2.5, centred on the origin; the wall at z = -2 is `W-N`.
func room() -> PlacementRoom {
  let walls = [RoomWallSnapshot(identifier: "W-N", x: 0, y: 1.25, z: -2, yaw: 0, width: 4, height: 2.5, depth: 0.1),
    RoomWallSnapshot(identifier: "W-S", x: 0, y: 1.25, z: 2, yaw: .pi, width: 4, height: 2.5, depth: 0.1),
    RoomWallSnapshot(identifier: "W-E", x: 2, y: 1.25, z: 0, yaw: .pi / 2, width: 4, height: 2.5, depth: 0.1),
    RoomWallSnapshot(identifier: "W-W", x: -2, y: 1.25, z: 0, yaw: -.pi / 2, width: 4, height: 2.5, depth: 0.1)]
  return PlacementRoom(walls: walls, floorCorners: [SIMD3(-2, 0, -2), SIMD3(2, 0, -2), SIMD3(2, 0, 2), SIMD3(-2, 0, 2)], floors: 1)
}

func stat(_ d: Float, near share: Float = 0.8, valid: Float = 0.9) -> RoomDepthStat {
  var s = RoomDepthStat(); s.reason = "ok"; s.d = d; s.q50 = d + 0.5; s.nearShare = share; s.validShare = valid; return s
}
/// An observation seen from `cam` along the ray to `target`; depth point `p` (nil: no depth, the plane hit `plane` keys the track).
func obs(_ e: RoomDetectorClass, cam: SIMD3<Float>, target: SIMD3<Float>, p: SIMD3<Float>?, plane: SIMD3<Float>? = nil, score: Float = 0.9,
         size: SIMD2<Float>? = SIMD2(0.4, 0.5), bottomY: Float? = nil, t: Double = 0) -> RoomDepthObservation {
  RoomDepthObservation(t: t, cls: e.cls, key: e.key ?? "", entry: e, score: score, cam: cam, centreRay: simd_normalize(target - cam), src: p == nil ? "none" : "raw",
    stat: p.map { stat(simd_distance($0, cam)) }, alt: nil, position: p, bottomY: bottomY, topY: nil, size: p == nil ? nil : size, planePoint: plane, veto: nil)
}
func track(_ e: RoomDetectorClass, _ observations: [RoomDepthObservation]) -> RoomDepthTrack {
  var t = RoomDepthTrack(cls: e.cls, entry: e, key: e.key ?? "", depthBasis: observations.first?.position != nil)
  for o in observations { t.add(o) }
  return t
}
func verdict(_ t: RoomDepthTrack, objects: [RoomColorObject] = [], mirrorWalls: Set<String> = []) -> RoomDepthVerdict {
  roomDepthVerdict(t, room: room(), objects: objects, mirrorWalls: mirrorWalls)
}
/// Three viewpoints on an arc, 0.7 m apart, 3 m from the origin plane.
func arc(_ target: SIMD3<Float>) -> [SIMD3<Float>] { [-0.7, 0, 0.7].map { SIMD3<Float>($0, 1.4, 1.0) } }

/// A map where `region` (normalised) is `inside` metres and the rest `outside`; optional hole fraction and confidence.
func map(width: Int = 64, height: Int = 48, outside: Float = 5, inside: Float = 2, region: CGRect = CGRect(x: 0.4, y: 0.4, width: 0.2, height: 0.2),
         holes: Float = 0, lowConfidence: Float = 0) -> RoomDepthMap {
  var depth = [Float](repeating: outside, count: width * height), confidence = [UInt8](repeating: 2, count: width * height)
  for y in 0..<height { for x in 0..<width {
    let p = CGPoint(x: (CGFloat(x) + 0.5) / CGFloat(width), y: (CGFloat(y) + 0.5) / CGFloat(height))
    let i = y * width + x
    if region.contains(p) { depth[i] = inside }
    let r = Float((i &* 2654435761) % 1000) / 1000
    if r < holes { depth[i] = r < holes / 2 ? 0 : .nan }
    else if r < holes + lowConfidence { confidence[i] = 0 }
  } }
  return RoomDepthMap(width: width, height: height, depth: depth, confidence: confidence)!
}

@main
struct RoomDepthShadowTests {
  static func main() throws {
    // B0 copy: a padded Float32 depth buffer and a UInt8 confidence buffer become plain arrays (row stride respected); other formats refuse.
    func buffer(_ format: OSType, _ w: Int, _ h: Int) -> CVPixelBuffer {
      var out: CVPixelBuffer?
      check(CVPixelBufferCreate(nil, w, h, format, nil, &out) == kCVReturnSuccess, "pixel buffer for \(format)")
      return out!
    }
    let depthBuffer = buffer(kCVPixelFormatType_DepthFloat32, 256, 192), confidenceBuffer = buffer(kCVPixelFormatType_OneComponent8, 256, 192)
    CVPixelBufferLockBaseAddress(depthBuffer, []); CVPixelBufferLockBaseAddress(confidenceBuffer, [])
    let depthStride = CVPixelBufferGetBytesPerRow(depthBuffer), confidenceStride = CVPixelBufferGetBytesPerRow(confidenceBuffer)
    for y in 0..<192 { for x in 0..<256 {
      CVPixelBufferGetBaseAddress(depthBuffer)!.advanced(by: y * depthStride + x * 4).assumingMemoryBound(to: Float.self).pointee = Float(y) * 0.01 + Float(x) * 0.001
      CVPixelBufferGetBaseAddress(confidenceBuffer)!.advanced(by: y * confidenceStride + x).assumingMemoryBound(to: UInt8.self).pointee = UInt8((x + y) % 3)
    } }
    CVPixelBufferUnlockBaseAddress(depthBuffer, []); CVPixelBufferUnlockBaseAddress(confidenceBuffer, [])
    let copied = RoomDepthMap.copy(depth: depthBuffer, confidence: confidenceBuffer)!
    check(copied.width == 256 && copied.height == 192 && copied.depth.count == 256 * 192, "copy keeps the size")
    check(near(copied.depth[100 * 256 + 37], 1.037, 1e-4) && copied.confidence![100 * 256 + 37] == UInt8((37 + 100) % 3), "copy reads rows by their stride (stride \(depthStride) for width 256)")
    check(RoomDepthMap.copy(depth: confidenceBuffer, confidence: nil) == nil, "a non-depth format is refused")
    check(RoomDepthMap.copy(depth: depthBuffer, confidence: buffer(kCVPixelFormatType_OneComponent8, 100, 100))!.confidence == nil, "a confidence map of another size is ignored")
    var copyTimes: [Double] = []
    for _ in 0..<50 { let s = CACurrentMediaTime(); _ = RoomDepthMap.copy(depth: depthBuffer, confidence: confidenceBuffer); copyTimes.append((CACurrentMediaTime() - s) * 1000) }
    print("COST host depth copy (256x192 Float32 + UInt8, one map; raw + smoothed = 2x): p50=\(String(format: "%.3f", detectorPercentile(copyTimes, 0.5) ?? -1)) ms")

    // Back-projection: planar depth, round trip with the shared image ray.
    let cam = camera(SIMD3(0.5, 1.4, 1), SIMD3(-0.3, 1.0, -2))
    for (u, v) in [(960.0, 720.0), (300.0, 200.0), (1700.0, 1300.0)] as [(Float, Float)] {
      let p = roomDepthBackProject(u: u, v: v, depth: 2.5, intrinsics: intrinsics, cameraTransform: cam.transform)
      let forward = -SIMD3(cam.transform.columns.2.x, cam.transform.columns.2.y, cam.transform.columns.2.z)
      check(near(simd_dot(p - cam.position, forward), 2.5), "planar depth along the camera axis")
      let ray = placementImageRay(u: u, v: v, intrinsics: intrinsics, cameraTransform: cam.transform)
      check(simd_length(simd_cross(simd_normalize(p - cam.position), ray.direction)) < 1e-4, "the point lies on the pixel's ray")
    }

    // Near-mode statistic: 80 % background pixels still give the object's depth, not the wall (a median would).
    let box = CGRect(x: 0.3, y: 0.3, width: 0.4, height: 0.4)  // central 60 %: 0.34 ... 0.66
    let sparse = roomDepthStat(map(inside: 2, region: CGRect(x: 0.4, y: 0.35, width: 0.2, height: 0.12)), box: box)
    check(sparse.ok && near(sparse.d, 2, 0.01), "near mode gives the object depth: \(sparse.d) \(sparse.reason) share \(sparse.nearShare)")
    check(near(sparse.q50, 5, 0.01) && sparse.nearShare >= 0.15 && sparse.nearShare < 0.4, "the median is the background (q50 \(sparse.q50), near \(sparse.nearShare))")
    check(sparse.samples <= RoomDepth.maxSamples && sparse.samples > 100, "strided reads are bounded: \(sparse.samples)")
    let wall = roomDepthStat(map(inside: 5), box: box)
    check(wall.ok && near(wall.d, 5, 0.01) && wall.nearShare > 0.95, "a plain wall is one near cluster")
    // Holes (zero, NaN), low confidence and out-of-range depths are not valid; too few valid pixels is `invalid`, a ramp has no near cluster.
    let holey = roomDepthStat(map(inside: 2, region: CGRect(x: 0, y: 0, width: 1, height: 1), holes: 0.4, lowConfidence: 0.2), box: box)
    check(holey.ok && holey.validShare > 0.3 && holey.validShare < 0.5 && near(holey.d, 2, 0.01), "holes and low confidence are skipped: valid \(holey.validShare)")
    let mostlyHoles = roomDepthStat(map(inside: 2, region: CGRect(x: 0, y: 0, width: 1, height: 1), holes: 0.5, lowConfidence: 0.3), box: box)
    check(mostlyHoles.reason == "invalid" && mostlyHoles.near.isEmpty, "under 30 % valid is invalid: \(mostlyHoles.validShare)")
    check(roomDepthStat(map(outside: 9, inside: 9), box: box).reason == "invalid", "depth beyond 8 m is not valid")
    var ramp = [Float](repeating: 0, count: 64 * 48)
    for y in 0..<48 { for x in 0..<64 { ramp[y * 64 + x] = 0.5 + 7.5 * Float(x) / 63 } }
    let rampStat = roomDepthStat(RoomDepthMap(width: 64, height: 48, depth: ramp, confidence: nil)!, box: CGRect(x: 0, y: 0, width: 1, height: 1))
    check(rampStat.reason == "sparse" && rampStat.nearShare < 0.15 && rampStat.validShare > 0.9, "a spread of depths has no near cluster: \(rampStat.reason) \(rampStat.nearShare)")
    check(roomDepthStat(map(), box: CGRect(x: 5, y: 5, width: 0.1, height: 0.1)).reason == "invalid", "a box outside the map reads nothing")
    check(RoomDepthMap(width: 4, height: 4, depth: [1], confidence: nil) == nil, "a depth map must match its size")

    // Track admission by viewpoint: same camera = one view; 0.5 m of movement, or a 13 degree turn from the same spot, is a new one.
    let target = SIMD3<Float>(0, 1, -2)
    var admission = RoomDepthTrack(cls: "potted_plant", entry: plant, key: "decor.plant", depthBasis: true)
    let home = SIMD3<Float>(0, 1.4, 1)
    for i in 0..<5 { admission.add(obs(plant, cam: home, target: target, p: SIMD3(0, 0.5, -2), t: Double(i))) }
    check(admission.n == 5 && admission.views.count == 1, "frames from one viewpoint are one view")
    admission.add(obs(plant, cam: home + SIMD3(0.5, 0, 0), target: target, p: SIMD3(0, 0.5, -2)))
    check(admission.views.count == 2, "0.5 m of camera movement is a new view")
    admission.add(obs(plant, cam: home + SIMD3(0.1, 0, 0), target: target + SIMD3(0.8, 0, 0), p: SIMD3(0, 0.5, -2)))
    check(admission.views.count == 3, "a 13 degree turn from nearly the same spot is a new view (\(roomDepthAngleDeg(admission.views[0].ray, admission.views[2].ray)))")
    admission.add(obs(plant, cam: home + SIMD3(0.55, 0, 0.05), target: target, p: SIMD3(0, 0.5, -2)))
    check(admission.views.count == 3, "a viewpoint close to a counted one is not new")

    // A depth track inside the room, three views 20+ degrees apart, tight points: kept, tier high.
    let good = (0..<3).flatMap { i in (0..<2).map { j in obs(plant, cam: arc(target)[i], target: SIMD3(0, 0.6, -5), p: SIMD3(0.01 * Float(j), 0.6, -1), plane: nil, bottomY: 0.05) } }
    let high = verdict(track(plant, good))
    check(high.placement == "depth" && high.reason == "eligible" && high.tier == "low" && high.tierReasons.contains("spread"),
      "three tight views but a 13 degree spread: kept, low (never rejected): \(high.tier ?? "nil") \(high.reason) \(high.tierReasons) \(high.evidence["spreadDeg"] ?? "")")
    let wide = (0..<4).map { i in obs(plant, cam: SIMD3(Float(i) * 0.8 - 1.2, 1.4, 1.8), target: SIMD3(0, 0.6, -1), p: SIMD3(0.005 * Float(i), 0.6, -1), bottomY: 0.05) }
    let wideVerdict = verdict(track(plant, wide))
    check(wideVerdict.tier == "high" && wideVerdict.reason == "eligible" && wideVerdict.rejects.isEmpty, "four wide tight views: high \(wideVerdict.tier ?? "nil") \(wideVerdict.reason) \(wideVerdict.tierReasons) \(wideVerdict.evidence)")
    let oneView = verdict(track(plant, (0..<4).map { _ in obs(plant, cam: home, target: SIMD3(0, 0.6, -1), p: SIMD3(0, 0.6, -1), bottomY: 0.05) }))
    check(oneView.reason == "eligible" && oneView.tier == "low" && oneView.tierReasons.contains("views"), "one viewpoint: kept as low, never rejected: \(oneView.reason) \(oneView.tierReasons)")
    check(verdict(track(plant, Array(wide.prefix(2)))).reason == "observations", "two observations is not a suggestion")
    check(verdict(track(plant, wide.map { _ in obs(plant, cam: home, target: SIMD3(0, 0.6, -1), p: SIMD3(0, 0.6, -1), score: 0.6, bottomY: 0.05) })).reason == "score", "below the class threshold is `score`")

    // Residual limit max(0.15, 5 % of the depth): small scatter passes, 0.2 m is `low`, 0.4 m is a reject.
    func scattered(_ amount: Float) -> RoomDepthVerdict {
      verdict(track(plant, (0..<4).map { i in obs(plant, cam: SIMD3(Float(i) * 0.8 - 1.2, 1.4, 1.8), target: SIMD3(0, 0.6, -1), p: SIMD3(i % 2 == 0 ? amount : -amount, 0.6, -1), bottomY: 0.05) }))
    }
    check(scattered(0.04).tier == "high", "residual 0.04 m is fine")
    let mid = scattered(0.18)
    check(mid.reason == "eligible" && mid.tier == "low" && mid.tierReasons.contains("residual"), "residual 0.18 m (limit 0.15) is low: \(mid.tierReasons)")
    let bad = scattered(0.4)
    check(bad.reason == "residual" && bad.tier == nil && bad.rejects == ["residual"], "residual above 2 x the limit is rejected: \(bad.reason)")

    // Footprint: a point 0.3 m behind a wall is rejected (seen through the wall: `beyondWall`); inside the room, near the edge, is fine.
    let behind = verdict(track(plant, (0..<3).map { i in obs(plant, cam: arc(target)[i], target: SIMD3(0, 0.6, -2.3), p: SIMD3(0, 0.6, -2.3), bottomY: 0.05) }))
    check(behind.reason == "beyondWall" && behind.tier == nil, "0.3 m behind the wall: \(behind.reason) \(behind.rejects)")
    let outside = verdict(track(plant, (0..<3).map { i in obs(plant, cam: SIMD3(1.5 + Float(i) * 0.1, 1.4, -1), target: SIMD3(3, 0.6, -1), p: SIMD3(3, 0.6, -1), bottomY: 0.05) }))
    check(outside.reason == "outside" || outside.reason == "beyondWall", "a point outside the room is rejected: \(outside.reason)")
    let wallHug = verdict(track(art, (0..<3).map { i in obs(art, cam: arc(target)[i], target: SIMD3(0.2, 1.5, -2.0), p: SIMD3(0.2, 1.5, -1.99)) }))
    check(wallHug.reason == "eligible" && near(Float(wallHug.evidence["offWallM"] as? Float ?? 9), 0.01, 0.02), "wall art on the wall is kept: \(wallHug.reason) \(wallHug.rejects)")
    let offWall = verdict(track(art, (0..<3).map { i in obs(art, cam: arc(target)[i], target: SIMD3(0.2, 1.5, -1.4), p: SIMD3(0.2, 1.5, -1.4)) }))
    check(offWall.reason == "offWall", "a wall item 0.6 m off the wall is `offWall`: \(offWall.reason)")
    let ceilingOut = verdict(track(plant, (0..<3).map { i in obs(plant, cam: arc(target)[i], target: SIMD3(0, 3.0, -1), p: SIMD3(0, 3.0, -1), bottomY: 0.05) }))
    check(ceilingOut.reason == "outside", "above the ceiling is outside: \(ceilingOut.reason)")

    // Ceiling: hang = ceiling - (P.y + h/2); a track more than 1.6 m below the ceiling is `tooLow` (a lamp or plant mistaken for a fixture).
    let hanging = verdict(track(chandelier, (0..<3).map { i in obs(chandelier, cam: arc(target)[i], target: SIMD3(0, 2.0, -1), p: SIMD3(0, 2.0, -1), size: SIMD2(0.5, 0.4)) }))
    check(hanging.reason == "eligible" && near(hanging.evidence["hang"] as? Float ?? -1, 0.3, 0.01), "ceiling hang 0.3 m: \(hanging.reason) \(hanging.evidence["hang"] ?? "")")
    let tooLow = verdict(track(chandelier, (0..<3).map { i in obs(chandelier, cam: arc(target)[i], target: SIMD3(0, 0.8, -1), p: SIMD3(0, 0.8, -1), size: SIMD2(0.5, 0.4)) }))
    check(tooLow.reason == "tooLow" && tooLow.tier == nil, "a CEILING track at 0.8 m is tooLow: \(tooLow.reason)")
    // Floor: the lowest near-mode pixel must reach the floor, else `floating` (a picture or a lamp on a table is not a floor item).
    let floating = verdict(track(plant, (0..<3).map { i in obs(plant, cam: arc(target)[i], target: SIMD3(0, 1.2, -1), p: SIMD3(0, 1.4, -1), bottomY: 1.1) }))
    check(floating.reason == "floating", "a FLOOR track whose bottom is 1.1 m up is floating: \(floating.reason)")

    // RoomPlan boxes: a point inside one (grown 0.05 m) is rejected, a point above its top face is a legitimate item on furniture.
    let table = RoomColorObject(id: "T", category: "table", transform: simd_float4x4(columns: (SIMD4(1, 0, 0, 0), SIMD4(0, 1, 0, 0), SIMD4(0, 0, 1, 0), SIMD4(0.5, 0.375, -1, 1))), size: SIMD3(1.2, 0.75, 0.8))
    func onTable(_ y: Float) -> RoomDepthVerdict { verdict(track(plant, (0..<3).map { i in obs(plant, cam: arc(target)[i], target: SIMD3(0.5, y, -1), p: SIMD3(0.5, y, -1), bottomY: 0.05) }), objects: [table]) }
    check(onTable(0.4).reason == "insideRoomPlan", "a plant point inside the table box is rejected")
    check(onTable(1.1).reason == "eligible", "a plant point above the table top is kept: \(onTable(1.1).reason)")

    // B3: no depth anywhere -> triangulation of the box-centre rays from the distinct viewpoints; one viewpoint -> plane, forced low.
    let truth = SIMD3<Float>(0.6, 0.8, -1.0)
    let triObs = (0..<3).map { i in obs(plant, cam: SIMD3(Float(i) * 0.9 - 1.0, 1.4, 1.2), target: truth, p: nil, plane: SIMD3(0.5, 0, -1.5)) }
    let tri = verdict(track(plant, triObs))
    check(tri.placement == "triangulation" && near(tri.position, truth, 0.01), "triangulated fallback finds the point: \(tri.placement) \(tri.position)")
    let planeOnly = verdict(track(plant, (0..<4).map { _ in obs(plant, cam: home, target: truth, p: nil, plane: SIMD3(0.5, 0, -1.5)) }))
    check(planeOnly.placement == "plane" && planeOnly.reason == "eligible" && planeOnly.tier == "low" && planeOnly.tierReasons.contains("plane"), "one viewpoint, no depth: plane placement forced low: \(planeOnly.tier ?? "nil") \(planeOnly.tierReasons)")
    check(roomDepthTriangulate([RoomDepthView(cam: SIMD3(0, 0, 0), ray: SIMD3(0, 0, -1)), RoomDepthView(cam: SIMD3(1, 0, 0), ray: SIMD3(0, 0, -1))]) == nil, "parallel rays do not triangulate")
    check(roomDepthTriangulate([RoomDepthView(cam: SIMD3(0, 0, 0), ray: SIMD3(0, 0, 1)), RoomDepthView(cam: SIMD3(1, 0, 0), ray: SIMD3(-0.2, 0, 1))]) != nil, "a point in front of both rays triangulates")
    check(roomDepthTriangulate([RoomDepthView(cam: SIMD3(0, 0, 0), ray: SIMD3(0, 0, -1)), RoomDepthView(cam: SIMD3(1, 0, 0), ray: SIMD3(0.5, 0, 1))]) == nil, "a point behind a ray's origin is refused")

    // B4: the reflection of a plant in the mirror on W-N. LiDAR returns the mirror surface, so the depth point of every view lies ON the
    // wall (z = -1.98) and passes the footprint; the box-centre rays aim at the virtual plant 0.8 m BEHIND the wall and triangulate there.
    let virtualPlant = SIMD3<Float>(0.3, 1.0, -2.8)
    func wallPoint(_ c: SIMD3<Float>) -> SIMD3<Float> {  // where the ray camera -> virtual plant crosses z = -1.98
      let ray = virtualPlant - c; return c + ray * ((-1.98 - c.z) / ray.z)
    }
    let cams = [-0.7, 0, 0.7].map { SIMD3<Float>($0, 1.4, 1.0) }
    let reflection = (0..<3).map { i in obs(plant, cam: cams[i], target: virtualPlant, p: wallPoint(cams[i]), bottomY: 0.05) }
    let reflected = verdict(track(plant, reflection))
    check(reflected.rejects.contains("reflection") && reflected.reason == "reflection" && reflected.tier == nil,
      "a 3-view reflection (T 0.8 m behind the wall) is rejected: \(reflected.reason) \(reflected.rejects) \(reflected.evidence)")
    check(!reflected.rejects.contains("outside") && !reflected.rejects.contains("beyondWall"), "the depth point on the wall passes the footprint; only the cross-check rejects")
    check((reflected.evidence["triBehindM"] as? Float ?? 0) > 0.7, "T is 0.8 m behind the wall: \(reflected.evidence["triBehindM"] ?? "")")
    let singleView = verdict(track(plant, [reflection[0], reflection[0], reflection[0]]), mirrorWalls: ["W-N"])
    check(singleView.reason == "eligible" && singleView.tier == "low" && singleView.tierReasons.contains("mirrorWall"), "no cross-check possible: not rejected, low on a mirror wall: \(singleView.reason) \(singleView.tierReasons)")
    // A real mirror: its depth is on the wall plane, expected, and never moves or rejects it; a real plant standing 0.5 m from the same wall stays.
    let realMirror = verdict(track(mirror, (0..<3).map { i in obs(mirror, cam: cams[i], target: SIMD3(0.5, 1.4, -1.98), p: SIMD3(0.5, 1.4, -1.98), size: SIMD2(0.8, 1.2)) }))
    check(realMirror.reason == "eligible" && realMirror.rejects.isEmpty, "a mirror with depth on the plane is kept: \(realMirror.reason)")
    let realPlant = verdict(track(plant, (0..<3).map { i in obs(plant, cam: cams[i], target: SIMD3(0.3, 0.5, -1.5), p: SIMD3(0.3, 0.5, -1.5), bottomY: 0.05) }), mirrorWalls: ["W-N"])
    check(realPlant.reason == "eligible" && !realPlant.tierReasons.contains("mirrorWall"), "an item 0.5 m from the mirror wall is not near it: \(realPlant.tierReasons)")

    // Merge: same-class tracks within 1.5 x the radius are one object; far ones stay apart; the larger keeps its id.
    var a = track(plant, [obs(plant, cam: home, target: target, p: SIMD3(0, 0.5, -1))])
    for i in 0..<5 { a.add(obs(plant, cam: home + SIMD3(Float(i) * 0.5, 0, 0), target: target, p: SIMD3(0, 0.5, -1))) }
    let b = track(plant, [obs(plant, cam: home + SIMD3(0.2, 0, 0.3), target: target, p: SIMD3(0.35, 0.5, -1))])
    let c = track(plant, [obs(plant, cam: home, target: target, p: SIMD3(1.5, 0.5, -1))])
    let merged = roomDepthMergeTracks([b, a, c])
    check(merged.tracks.count == 2 && merged.absorbed == 1, "near tracks merge: \(merged.tracks.count)")
    check(merged.tracks.contains { $0.trackId == a.trackId && $0.n == a.n + b.n && $0.merged == 2 }, "the larger keeps its id and sums n")

    // process(): both maps, the veto, the per-frame cap, tracking.
    let cam0 = camera(SIMD3(0, 1.4, 1), SIMD3(0, 1.0, -2))
    let boxRect = CGRect(x: 0.4, y: 0.4, width: 0.2, height: 0.2)
    func candidate(_ id: Int, _ e: RoomDetectorClass, _ rect: CGRect, score: Float = 0.9, plane: SIMD3<Float>? = nil) -> RoomDepthCandidate {
      RoomDepthCandidate(id: id, cls: e.cls, entry: e, key: e.key ?? "", score: score, rect: rect, sizeAtUnit: SIMD2(0.3, 0.4), planePoint: plane)
    }
    func frame(_ candidates: [RoomDepthCandidate], raw: RoomDepthMap?, smoothed: RoomDepthMap? = nil, vetoes: [RoomDepthVetoRect] = [],
               openings: [(rect: CGRect, distance: Float)] = [], screens: [CGRect] = [], cam: RoomCropCamera = cam0, t: Double = 1) -> RoomDepthFrame {
      RoomDepthFrame(t: t, camera: cam, raw: raw, smoothed: smoothed, candidates: candidates, vetoes: vetoes, openings: openings, screens: screens)
    }
    var shadow = RoomDepthShadow()
    let rows = shadow.process(frame([candidate(1, plant, boxRect)], raw: map(inside: 2, region: CGRect(x: 0.3, y: 0.3, width: 0.4, height: 0.4)), smoothed: map(inside: 2.04, region: CGRect(x: 0.3, y: 0.3, width: 0.4, height: 0.4))))
    let first = rows[0]
    check(first["reason"] as? String == "ok" && first["src"] == nil && near(first["d"] as? Float ?? 0, 2, 0.01), "raw is the primary statistic: \(first)")
    check((first["alt"] as? [String: Any])?["src"] as? String == "smoothed" && near((first["alt"] as? [String: Any])?["d"] as? Float ?? 0, 2.04, 0.01), "smoothed is logged beside it")
    let position = (first["position"] as! [Float]).map { $0 }
    let forward0 = -SIMD3(cam0.transform.columns.2.x, cam0.transform.columns.2.y, cam0.transform.columns.2.z)
    check(near(simd_dot(SIMD3(position[0], position[1], position[2]) - cam0.position, forward0), 2, 0.01) && simd_distance(SIMD3(position[0], position[1], position[2]), SIMD3(0, 1.4, 1) + forward0 * 2) < 0.1, "back-projected point is 2 m ahead of the camera: \(position)")
    check(shadow.tracks.count == 1 && shadow.tracks[0].n == 1 && shadow.stats.rawOk == 1 && shadow.stats.smoothedOk == 1, "one track, both maps counted")
    _ = shadow.process(frame([candidate(1, plant, boxRect)], raw: nil, smoothed: map(inside: 2, region: CGRect(x: 0.3, y: 0.3, width: 0.4, height: 0.4)), t: 2))
    check(shadow.tracks.count == 1 && shadow.tracks[0].n == 2 && shadow.stats.rawMissing == 1, "smoothed alone still observes (raw missing counted)")
    let none = shadow.process(frame([candidate(1, plant, boxRect, plane: SIMD3(0.5, 0, -1.5))], raw: nil, t: 3))
    check(none[0]["reason"] as? String == "none" && none[0]["plane"] != nil && shadow.tracks.count == 2 && !shadow.tracks[1].depthBasis, "no depth at all: a plane-basis track from the old hit")
    check(shadow.stats.noDepth == 1, "no depth counted")
    // Per-frame cap: 12 candidates, only the best 8 are observed.
    var capped = RoomDepthShadow()
    let many = (0..<12).map { candidate($0, plant, CGRect(x: 0.05 + 0.07 * CGFloat($0), y: 0.4, width: 0.05, height: 0.2), score: 0.5 + 0.03 * Float($0)) }
    let cappedRows = capped.process(frame(many, raw: map(inside: 2, region: CGRect(x: 0, y: 0, width: 1, height: 1))))
    check(cappedRows.count == 8 && cappedRows.allSatisfy { ($0["score"] as? Float ?? 0) >= 0.5 + 0.03 * 4 - 1e-4 }, "at most 8 observations per frame, best scores first: \(cappedRows.count)")

    // 2D veto before any track: a same-frame mirror, a nearer-than-opening exception, a television; the own class never vetoes itself.
    let mirrorBox = RoomDepthVetoRect(id: 9, cls: "mirror", rect: CGRect(x: 0.3, y: 0.3, width: 0.4, height: 0.4))
    var vetoed = RoomDepthShadow()
    let v1 = vetoed.process(frame([candidate(1, plant, boxRect)], raw: map(inside: 2, region: CGRect(x: 0, y: 0, width: 1, height: 1)), vetoes: [mirrorBox]))
    check(v1[0]["veto"] as? String == "mirror" && v1[0]["position"] != nil && vetoed.tracks.isEmpty && vetoed.stats.vetoed["mirror"] == 1, "a reflection of a plant in a mirror detection: vetoed, logged with its depth, no track")
    let v2 = vetoed.process(frame([candidate(9, mirror, CGRect(x: 0.35, y: 0.35, width: 0.3, height: 0.3))], raw: map(inside: 2, region: CGRect(x: 0, y: 0, width: 1, height: 1)), vetoes: [mirrorBox]))
    check(v2[0]["veto"] == nil && vetoed.tracks.count == 1, "a mirror is not vetoed by its own box")
    let window = [(rect: CGRect(x: 0.2, y: 0.2, width: 0.6, height: 0.6), distance: Float(3.0))]
    var windows = RoomDepthShadow()
    let farItem = windows.process(frame([candidate(1, chandelier, boxRect)], raw: map(inside: 3.2, region: CGRect(x: 0, y: 0, width: 1, height: 1)), openings: window))
    check(farItem[0]["veto"] as? String == "opening", "a chandelier seen at the window's depth is a reflection: vetoed")
    let nearItem = windows.process(frame([candidate(2, art, boxRect)], raw: map(inside: 2.0, region: CGRect(x: 0, y: 0, width: 1, height: 1)), openings: window))
    check(nearItem[0]["veto"] == nil, "an item clearly nearer than the opening (a curtain) is not vetoed")
    let noDepthWindow = windows.process(frame([candidate(3, chandelier, boxRect)], raw: nil, openings: window))
    check(noDepthWindow[0]["veto"] as? String == "opening", "without depth the opening alone decides")
    // Off-axis: the opening's distance is PLANAR like `d`. A reflection at the window 40 degrees off-axis and 4 m along the ray has planar
    // depth 3.06 m; comparing it with the ray length (4 m) would let it through.
    let offAxisWorld = cam0.transform * SIMD4(4 * sin(Float.pi * 40 / 180), 0, -4 * cos(Float.pi * 40 / 180), 1)
    let offAxisCentre = SIMD3(offAxisWorld.x, offAxisWorld.y, offAxisWorld.z)
    let planar = roomDepthPlanarDistance(offAxisCentre, camera: cam0)
    check(near(planar, 4 * cos(Float.pi * 40 / 180), 0.02) && simd_distance(offAxisCentre, cam0.position) > planar + 0.9, "planar distance of an off-axis point: \(planar)")
    var offAxis = RoomDepthShadow()
    let offWindow = [(rect: CGRect(x: 0.2, y: 0.2, width: 0.6, height: 0.6), distance: planar)]
    let offReflection = offAxis.process(frame([candidate(1, chandelier, boxRect)], raw: map(inside: planar + 0.05, region: CGRect(x: 0, y: 0, width: 1, height: 1)), openings: offWindow))
    check(offReflection[0]["veto"] as? String == "opening", "an off-axis reflection at the window's planar depth is vetoed")
    let offNear = offAxis.process(frame([candidate(2, art, boxRect)], raw: map(inside: planar - 0.8, region: CGRect(x: 0, y: 0, width: 1, height: 1)), openings: offWindow))
    check(offNear[0]["veto"] == nil, "an off-axis item 0.8 m nearer than the opening is not vetoed")
    // Two overlapping openings: the nearest one decides (an item between a far and a near opening is judged against the near one).
    let twoOpenings = [(rect: CGRect(x: 0.2, y: 0.2, width: 0.6, height: 0.6), distance: Float(6.0)), (rect: CGRect(x: 0.3, y: 0.3, width: 0.4, height: 0.4), distance: Float(3.0))]
    let nearest = offAxis.process(frame([candidate(3, art, boxRect)], raw: map(inside: 2.0, region: CGRect(x: 0, y: 0, width: 1, height: 1)), openings: twoOpenings))
    check(nearest[0]["veto"] == nil, "the nearest overlapping opening (3 m) is used, not the first listed (6 m would veto nothing, 3 m with d 2 m is clear)")
    let nearestVeto = offAxis.process(frame([candidate(4, chandelier, boxRect)], raw: map(inside: 3.1, region: CGRect(x: 0, y: 0, width: 1, height: 1)), openings: twoOpenings.reversed()))
    check(nearestVeto[0]["veto"] as? String == "opening", "order of the openings does not matter: d 3.1 m against the 3 m opening is a reflection")

    // Floor check on the whole box: a 1.6 m floor lamp (camera 1.0 m high, 2.5 m away) reaches the floor; the old central-60 % percentile
    // read 0.3 m above it.
    let lampClass = entry("floor_lamp", "lighting.floor_lamp", ["FLOOR"])
    let lampCam = camera(SIMD3(0, 1.0, 1), SIMD3(0, 1.0, -2))
    let lampRect = CGRect(x: 0.45, y: 0.333, width: 0.1, height: 0.445)
    var lampShadow = RoomDepthShadow()
    let lampRow = lampShadow.process(frame([candidate(1, lampClass, lampRect)], raw: map(width: 128, height: 96, outside: 5, inside: 2.5, region: lampRect), cam: lampCam))
    let lampBottom = lampRow[0]["bottomY"] as? Float ?? 9
    check(lampBottom < 0.2, "full-box bottom of a floor lamp is at the floor: \(lampBottom)")
    let lampVerdict = roomDepthVerdict(lampShadow.tracks[0], room: room(), objects: [], mirrorWalls: [])
    check(!lampVerdict.rejects.contains("floating"), "a tall floor lamp is not floating: \(lampVerdict.rejects) bottom above floor \(lampVerdict.evidence["bottomAboveFloorM"] ?? "")")
    // A lamp standing on a 0.9 m high table (box bottom at 0.9 m, floor pixels at another depth) still is floating.
    let tableRect = CGRect(x: 0.45, y: 0.333, width: 0.1, height: 0.2)
    var onTable = RoomDepthShadow()
    _ = onTable.process(frame([candidate(1, lampClass, tableRect)], raw: map(width: 128, height: 96, outside: 5, inside: 2.5, region: tableRect), cam: lampCam))
    check(roomDepthVerdict(onTable.tracks[0], room: room(), objects: [], mirrorWalls: []).rejects.contains("floating"), "an item whose box ends 0.9 m above the floor is floating")

    // Track merge extent cap: a chain of plants 0.4 m apart is linked, but a group spans at most 2 x 1.5 x 0.3 = 0.9 m.
    func plantTrack(_ x: Float, n: Int) -> RoomDepthTrack {
      var t = track(plant, [obs(plant, cam: home, target: target, p: SIMD3(x, 0.5, -1))])
      for i in 1..<n { t.add(obs(plant, cam: home + SIMD3(Float(i) * 0.5, 0, 0), target: target, p: SIMD3(x, 0.5, -1))) }
      return t
    }
    let chain3 = roomDepthMergeTracks([plantTrack(0, n: 5), plantTrack(0.4, n: 4), plantTrack(0.8, n: 3)])
    check(chain3.tracks.count == 1 && chain3.absorbed == 2, "a chain spanning 0.8 m (within 0.9 m) is one object")
    let chain5 = roomDepthMergeTracks((0..<5).map { plantTrack(Float($0) * 0.4, n: 5 - $0) })
    check(chain5.tracks.count >= 2 && chain5.absorbed < 4, "a chain of five plants over 1.6 m does not become one: \(chain5.tracks.count) tracks")
    for t in chain5.tracks { let xs = t.points.map(\.x); check((xs.max()! - xs.min()!) <= 0.9 + 1e-3, "no merged group is wider than the cap: \(xs.max()! - xs.min()!)") }
    check(chain5.tracks.reduce(0) { $0 + $1.n } == 15, "merging keeps every observation")
    check(roomDepthMergeTracks([plantTrack(0, n: 3), plantTrack(0.9, n: 3)]).tracks.count == 2, "plants 0.9 m apart stay two (link distance 0.45 m)")

    var screens = RoomDepthShadow()
    let screenRow = screens.process(frame([candidate(1, plant, boxRect)], raw: map(inside: 2, region: CGRect(x: 0, y: 0, width: 1, height: 1)), screens: [CGRect(x: 0.3, y: 0.3, width: 0.4, height: 0.4)]))
    check(screenRow[0]["veto"] as? String == "screen" && screens.tracks.isEmpty, "a plant on a RoomPlan television is vetoed")

    // snapshotJSON: verdict rows, the old-path comparison, counters.
    var live = RoomDepthShadow()
    for i in 0..<4 {
      let c = camera(SIMD3(Float(i) * 0.8 - 1.2, 1.4, 1.8), SIMD3(0, 0.6, -1))
      _ = live.process(frame([candidate(1, plant, boxRect, plane: SIMD3(0, 0, -1))], raw: map(inside: 2.7, region: CGRect(x: 0.3, y: 0.3, width: 0.4, height: 0.4)), cam: c, t: Double(i)))
    }
    var oldCluster = DetectorCluster(cls: "potted_plant", entry: plant, surface: "floor", surfaceId: nil)
    for _ in 0..<3 { oldCluster.add(point: SIMD3(0.2, 0, -1), size: SIMD2(0.3, 0.4), score: 0.9) }
    let snap = live.snapshotJSON(room: room(), objects: [], clusters: [oldCluster], reasons: ["eligible"], costMs: ["p50": 1.0], copyMs: [:])
    check(snap.rows.count == 1, "one track row")
    let row = snap.rows[0]
    check(row["placement"] as? String == "depth" && (row["old"] as? [String: Any])?["reason"] as? String == "eligible" && (row["old"] as? [String: Any])?["clusterId"] as? String == oldCluster.clusterId, "the old cluster is matched beside the track: \(row)")
    check((snap.stats["total"] as? Int) == 1 && snap.depthStats["okObservations"] as? Int == 4 && snap.depthStats["width"] as? Int == 64, "counters: \(snap.stats) \(snap.depthStats)")

    // The block: new members are bounded, in a worst case under 1 MB, processedPosition comes from the fit, no depth buffer anywhere.
    var worst = RoomDepthShadow(), observationRows: [[String: Any]] = []
    let big = map(width: 256, height: 192, inside: 2.5, region: CGRect(x: 0.35, y: 0.35, width: 0.3, height: 0.3))
    for i in 0..<420 {
      let c = camera(SIMD3(Float(i % 40) * 0.1 - 2, 1.4, 1.8), SIMD3(Float(i % 17) * 0.2 - 1.6, 0.8, -1.5))
      let cands = (0..<8).map { k in candidate(k, k % 2 == 0 ? plant : chandelier, CGRect(x: 0.1 + 0.1 * CGFloat(k), y: 0.3, width: 0.08, height: 0.3), score: 0.9 - 0.01 * Float(k), plane: SIMD3(Float(k) * 0.4 - 1.6, 0, -1)) }
      observationRows += worst.process(frame(cands, raw: big, smoothed: big, cam: c, t: Double(i) * 0.5))
    }
    var log = DetectorRowLog(capacity: 800)
    for start in stride(from: 0, to: observationRows.count, by: 8) { log.append(frame: start / 8 + 1, rows: Array(observationRows[start..<min(start + 8, observationRows.count)])) }
    let worstSnap = worst.snapshotJSON(room: room(), objects: [], clusters: [], reasons: [], costMs: [:], copyMs: [:])
    check(worstSnap.rows.count <= RoomDepth.maxTrackRows, "track rows are capped at \(RoomDepth.maxTrackRows)")
    var block: [String: Any] = ["observations": log.rows, "depthTracks": worstSnap.rows, "stats": ["tracks": worstSnap.stats, "depth": worstSnap.depthStats], "settings": ["depth": RoomDepth.settingsJSON]]
    block["poses"] = (0..<1200).map { ["t": Double($0) * 0.5, "p": [1.2345678, 1.2345678, 1.2345678], "q": [0.1234567, 0.1234567, 0.1234567, 0.1234567], "tr": 0] as [String: Any] }
    block["voteRows"] = (0..<2000).map { ["t": Double($0) * 0.1, "cls": "sofa", "score": 0.81234, "box": [0.1, 0.2, 0.3, 0.4]] as [String: Any] }
    block["clusters"] = (0..<250).map { _ in ["cls": "chandelier", "key": "lighting.chandelier", "n": 9, "maxScore": 0.93, "position": [1.2, 2.3, 3.4], "size": [0.5, 0.4], "surface": "ceiling", "wouldMark": true, "reason": "eligible", "clusterId": UUID().uuidString] as [String: Any] }
    block["liveObjects"] = (0..<11).map { _ in ["t": 1.0, "objects": (0..<36).map { _ in ["id": UUID().uuidString, "category": "storage", "transform": [Float](repeating: 0.123456, count: 16), "dimensions": [1.0, 2.0, 0.5]] as [String: Any] }] as [String: Any] }
    let bounded = detectorBoundedJSON(block)!
    let bytes = try JSONSerialization.data(withJSONObject: bounded).count
    check(bytes < detectorByteCeiling, "block under 1 MB: \(bytes)")
    let obsBytes = try JSONSerialization.data(withJSONObject: bounded["observations"]!).count, trackBytes = try JSONSerialization.data(withJSONObject: bounded["depthTracks"]!).count
    check((bounded["observations"] as! [Any]).count <= 1000 && (bounded["observations"] as! [Any]).count > 0, "observations capped at 800, not shed: \((bounded["observations"] as! [Any]).count)")
    let obsCount = (bounded["observations"] as! [Any]).count, trackCount = (bounded["depthTracks"] as? [Any])?.count ?? 0
    print("SIZE observations \(obsCount) rows \(obsBytes) B (\(obsBytes / max(1, obsCount)) B/row); depthTracks \(trackCount) rows \(trackBytes) B (\(trackBytes / max(1, trackCount)) B/row); whole block \(bytes) B with poses/voteRows/clusters/liveObjects at their caps")
    // Deepest case: a block that is over the ceiling thins/sheds instead of returning nil, and always keeps stats.
    var heavy = block; heavy["observations"] = (0..<1000).map { _ in ["t": 1.0, "pad": String(repeating: "x", count: 250)] as [String: Any] }
    heavy["depthTracks"] = (0..<250).map { _ in ["pad": String(repeating: "y", count: 250)] as [String: Any] }
    check(detectorBoundedJSON(heavy) != nil, "an oversized block sheds members, never returns nil")
    // Fit: tracks and observations get processedPosition; everything else is untouched.
    let live1 = RoomWallSnapshot(identifier: "L1", x: 0, y: 1, z: 0, yaw: 0, width: 4, height: 2, depth: 0.1), live2 = RoomWallSnapshot(identifier: "L2", x: 2, y: 1, z: 2, yaw: .pi / 2, width: 4, height: 2, depth: 0.1)
    let proc1 = RoomWallSnapshot(identifier: "L1", x: 1, y: 1, z: 0, yaw: 0, width: 4, height: 2, depth: 0.1), proc2 = RoomWallSnapshot(identifier: "L2", x: 3, y: 1, z: 2, yaw: .pi / 2, width: 4, height: 2, depth: 0.1)
    let matches = matchRoomWalls(live: [live1, live2], processed: [proc1, proc2])
    let done = detectorFinishBlock(["depthTracks": [["position": [1.0, 0.0, 1.0] as [Double], "evidence": ["triangulated": [1.0, 0.0, 1.0] as [Double]]]], "observations": [["position": [0.0, 1.0, 2.0] as [Double]]]],
      matches: matches, fit: fitRoomWalls(matches), liveToProcessed: [:])
    check(((done["depthTracks"] as! [[String: Any]])[0]["processedPosition"] as? [Float]).map { abs($0[0] - 2) < 1e-5 && abs($0[2] - 1) < 1e-5 } == true, "track rows get processedPosition")
    check(((done["observations"] as! [[String: Any]])[0]["processedPosition"] as? [Float]) != nil, "observation rows get processedPosition")
    // The rows hold numbers and class names only (CON-12): no buffers, no depth arrays.
    let observationText = String(decoding: try JSONSerialization.data(withJSONObject: bounded["observations"]!), as: UTF8.self)
    check(JSONSerialization.isValidJSONObject(block) && !observationText.contains("depthMap"), "rows are plain numbers")

    // M9-1d C4 evidence: the ROI counters of a mirror candidate (behind the wall, mirror image on a surface, opening, front of the wall, veto) and
    // the box-top height of a ceiling light. Camera at (0, 1.4, 1) looking down -z at wall W-N (z = -2, planar depth 3).
    do {
      let walls = room().walls
      let camM = camera(SIMD3(0, 1.4, 1), SIMD3(0, 1.4, -2))
      func ctx(objects: [RoomColorObject] = [], openings: [RoomOpeningSnapshot] = []) -> DetectorC4Context {
        DetectorC4Context(floor: 0, ceiling: 2.5, walls: walls, openings: openings, objects: objects)
      }
      func evidence(_ e: RoomDetectorClass, depth: Float, rect: CGRect = boxRect, c4: DetectorC4Context?, index: Int? = 0, vetoes: [RoomDepthVetoRect] = []) -> [RoomDepthEvidenceSample] {
        var shadow = RoomDepthShadow()
        let c = RoomDepthCandidate(id: 1, cls: e.cls, entry: e, key: e.key ?? "", score: 0.9, rect: rect, sizeAtUnit: SIMD2(0.3, 0.4), planePoint: nil, clusterIndex: index)
        _ = shadow.process(RoomDepthFrame(t: 1, camera: camM, raw: map(outside: depth, inside: depth, region: CGRect(x: 0, y: 0, width: 1, height: 1)), smoothed: nil,
          candidates: [c], vetoes: vetoes, openings: [], screens: [], c4: c4))
        return shadow.takeEvidence()
      }
      let behindBox = RoomColorObject(id: "box", category: "storage", transform: simd_float4x4(columns: (SIMD4(1, 0, 0, 0), SIMD4(0, 1, 0, 0), SIMD4(0, 0, 1, 0), SIMD4(0, 1.4, -1, 1))), size: SIMD3(2, 2, 1))
      let a = evidence(mirror, depth: 4, c4: ctx(objects: [behindBox]))
      check(a.count == 1 && a[0].roiSamples > 20 && a[0].roiBehind == a[0].roiSamples && a[0].roiImage == a[0].roiBehind && a[0].front == 0,
        "samples 1 m past the wall: all behind, images on the RoomPlan box: \(a.first.map { "\($0.roiSamples)/\($0.roiBehind)/\($0.roiImage)/\($0.front)" } ?? "none")")
      let b = evidence(mirror, depth: 4, c4: ctx())
      check(b[0].roiBehind == b[0].roiSamples && b[0].roiImage == 0, "the same samples without a surface at the image: images 0 (through-glass look): \(b[0].roiImage)")
      let c = evidence(mirror, depth: 2.5, c4: ctx())
      check(c[0].roiBehind == 0 && c[0].nearPts > 20 && c[0].front == c[0].nearPts, "depth 0.5 m in front of the wall (a glass-front cabinet): front \(c[0].front) of \(c[0].nearPts)")
      let open = RoomOpeningSnapshot(identifier: "O", parent: "W-N", x: 0, y: 1.25, z: -2, yaw: 0, width: 3, height: 2.2)
      let d = evidence(mirror, depth: 4, c4: ctx(openings: [open]))
      check(d[0].roiSamples > 20 && d[0].roiBehind == 0, "a crossing inside a live opening is not a reflection: \(d[0].roiBehind)")
      let glass = RoomDepthVetoRect(id: 7, cls: "glass_door", rect: CGRect(x: 0.3, y: 0.3, width: 0.4, height: 0.4))
      let e = evidence(mirror, depth: 4, c4: ctx(objects: [behindBox]), vetoes: [glass])
      check(e[0].vetoed && e[0].roiSamples == 0, "a vetoed observation carries no ROI counters")
      var cluster = DetectorC4Evidence(); for s in a + e { cluster.add(s) }
      check(cluster.obs == 1 && cluster.vetoed == 1 && cluster.roiSamples == a[0].roiSamples, "unvetoed counters only")
      check(evidence(mirror, depth: 4, c4: nil).isEmpty && evidence(mirror, depth: 4, c4: ctx(), index: nil).isEmpty && evidence(plant, depth: 4, c4: ctx()).isEmpty, "no context, no cluster or a non-C4 key: no evidence")
      let f = evidence(chandelier, depth: 2, rect: CGRect(x: 0.4, y: 0.3, width: 0.2, height: 0.2), c4: ctx())
      check(f.count == 1 && f[0].depthOk && (f[0].topY ?? 0) > 1.85 && (f[0].topY ?? 9) < 1.99 && f[0].roiSamples == 0, "box top back-projected (about 1.97 m): \(f.first?.topY ?? -1)")
      check(near(f[0].depthM ?? 0, 2, 0.01) && near(f[0].size ?? 0, 0.8, 0.01) && f[0].point != nil && f[0].view != nil, "depth, size (0.4 m at 1 m x 2) and the view ray")
      print("C4 ROI sample: \(a[0].roiSamples) samples, \(a[0].roiBehind) behind, \(a[0].roiImage) image; box top \(f[0].topY ?? -1)")
      // Cost of the evidence: 8 mirror candidates per frame, raw + smoothed maps with all samples kept, against the same frame without C4.
      let big = map(width: 256, height: 192, outside: 4, inside: 4, region: CGRect(x: 0, y: 0, width: 1, height: 1))
      let cands = (0..<8).map { k in RoomDepthCandidate(id: k, cls: "mirror", entry: mirror, key: "decor.mirror", score: 0.9, rect: CGRect(x: 0.1 + 0.1 * CGFloat(k), y: 0.3, width: 0.15, height: 0.35), sizeAtUnit: SIMD2(0.3, 0.4), planePoint: nil, clusterIndex: k) }
      var withC4: [Double] = [], without: [Double] = []
      for i in 0..<60 {
        var s1 = RoomDepthShadow(), s2 = RoomDepthShadow()
        let c4 = ctx(objects: [behindBox], openings: [])
        let f1 = RoomDepthFrame(t: Double(i), camera: camM, raw: big, smoothed: big, candidates: cands, vetoes: [], openings: [], screens: [], c4: c4)
        let f2 = RoomDepthFrame(t: Double(i), camera: camM, raw: big, smoothed: big, candidates: cands, vetoes: [], openings: [], screens: [])
        var st = CACurrentMediaTime(); _ = s1.process(f1); withC4.append((CACurrentMediaTime() - st) * 1000)
        st = CACurrentMediaTime(); _ = s2.process(f2); without.append((CACurrentMediaTime() - st) * 1000)
      }
      let withMs = detectorPercentile(withC4, 0.5) ?? -1, withoutMs = detectorPercentile(without, 0.5) ?? -1, added = withMs - withoutMs
      // `run-host-tests.sh depthopt` builds this file with -O and sets KEYIF_HOST_OPTIMISED: the target is well under 1 ms added per frame.
      // The default -Onone build is several times slower and only guards against a regression to the per-sample trigonometry (generous limit).
      let optimised = ProcessInfo.processInfo.environment["KEYIF_HOST_OPTIMISED"] != nil, limit = optimised ? 1.0 : 8.0
      print("COST C4 evidence (8 mirror candidates, at most \(RoomDepth.roiCandidates) with ROI counters, 256x192 raw+smoothed, \(optimised ? "-O" : "-Onone")): p50=\(String(format: "%.2f", withMs)) ms with, \(String(format: "%.2f", withoutMs)) ms without, added \(String(format: "%.2f", added)) ms (limit \(limit))")
      check(added < limit, "C4 evidence added \(added) ms per frame, limit \(limit)")
      // The ROI reads: at most 150, distinct, spread over every row and column of the grid (no repeated columns), all of them when there are few.
      for count in [1, 40, 150, 151, 399, 400] {
        let picks = roomDepthC4RoiIndices(count: count)
        check(picks.count == min(count, RoomDepth.roiSamples) && Set(picks).count == picks.count && picks.allSatisfy { $0 >= 0 && $0 < count }, "ROI indices for \(count): \(picks.count) picks")
      }
      for (count, columns) in [(400, 20), (384, 24), (300, 30), (256, 16)] {
        let picks = roomDepthC4RoiIndices(count: count)
        check(Set(picks.map { $0 % columns }).count >= columns * 3 / 4 && Set(picks.map { $0 / columns }).count >= count / columns * 3 / 4,
          "ROI picks of a \(count)-read \(columns)-column grid cover its columns and rows: \(Set(picks.map { $0 % columns }).count) columns")
      }
      // The sample-level thresholds at +-1e-3 m (a rect at the principal point: the ray range is the planar depth): behind needs range - wall > 0.3, front needs wall - range >= 0.2.
      let centreBox = CGRect(x: 0.49, y: 0.49, width: 0.02, height: 0.02)
      for (depth, behind) in [(Float(3.299), false), (3.301, true)] {
        let e = evidence(mirror, depth: depth, rect: centreBox, c4: ctx())[0]
        check(e.roiSamples > 0 && (e.roiBehind > 0) == behind, "depth \(depth) m (wall at 3 m): behind \(e.roiBehind) of \(e.roiSamples), expected \(behind)")
      }
      for (depth, front) in [(Float(2.799), true), (2.801, false)] {
        let e = evidence(mirror, depth: depth, rect: centreBox, c4: ctx())[0]
        check(e.nearPts > 0 && (e.front > 0) == front, "depth \(depth) m (wall at 3 m): front \(e.front) of \(e.nearPts), expected \(front)")
      }
      // Rev 2.3: the mirror image must land on the floor / ceiling INSIDE the footprint; a terrace floor or the sky (infinite plane) does not count.
      let prep = RoomDepthC4Prep(ctx())
      check(prep.onSurface(SIMD3(0, 0.05, 0)) && prep.onSurface(SIMD3(0, 2.45, 1)) && prep.onSurface(SIMD3(1.9, 0.1, -1.9)), "inside the room: floor, ceiling")
      check(!prep.onSurface(SIMD3(6, 0.05, 0)) && !prep.onSurface(SIMD3(0, 2.45, -7)) && !prep.onSurface(SIMD3(5, 0, 5)), "outside the footprint: not a surface")
      check(prep.onSurface(SIMD3(2.1, 1.4, 0)) && !prep.onSurface(SIMD3(2.6, 1.4, 0)), "a live wall within 0.3 m still counts")
      var small = ctx(); small.footprint = [(SIMD2(-1, -1), SIMD2(1, -1)), (SIMD2(1, -1), SIMD2(1, 1)), (SIMD2(1, 1), SIMD2(-1, 1)), (SIMD2(-1, 1), SIMD2(-1, -1))]
      let smallPrep = RoomDepthC4Prep(small)
      check(smallPrep.onSurface(SIMD3(0.5, 0.1, 0.5)) && !smallPrep.onSurface(SIMD3(1.5, 0.1, 0.5)) && RoomDepthC4Prep(DetectorC4Context(floor: 0, ceiling: 2.5, walls: [])).onSurface(SIMD3(0, 0, 0)) == false,
        "an explicit footprint wins; no walls and no footprint means no floor or ceiling surface")
      // The through-glass look: the same samples 1.5 m past the wall whose images fall onto the floor outside the footprint do not count.
      var terrace = ctx(); terrace.footprint = [(SIMD2(-1, 0.5), SIMD2(1, 0.5)), (SIMD2(1, 0.5), SIMD2(1, 2)), (SIMD2(1, 2), SIMD2(-1, 2)), (SIMD2(-1, 2), SIMD2(-1, 0.5))]
      let floorBox = CGRect(x: 0.4, y: 0.72, width: 0.2, height: 0.06)
      let onFloor = evidence(mirror, depth: 4, rect: floorBox, c4: ctx()), offFloor = evidence(mirror, depth: 4, rect: floorBox, c4: terrace)
      check(onFloor[0].roiBehind > 5 && onFloor[0].roiImage == onFloor[0].roiBehind, "low samples, images on the floor inside the room: \(onFloor[0].roiBehind) behind, \(onFloor[0].roiImage) image")
      check(offFloor[0].roiBehind == onFloor[0].roiBehind && offFloor[0].roiImage == 0, "the same samples with a footprint that excludes the images (terrace floor): \(offFloor[0].roiBehind) behind, \(offFloor[0].roiImage) image")
      // Per frame at most roiCandidates mirror candidates carry ROI counters; the rest are plain observations.
      var many = RoomDepthShadow()
      let eight = (0..<8).map { k in RoomDepthCandidate(id: k, cls: "mirror", entry: mirror, key: "decor.mirror", score: 0.9 - 0.01 * Float(k), rect: CGRect(x: 0.1 + 0.1 * CGFloat(k), y: 0.3, width: 0.1, height: 0.2), sizeAtUnit: SIMD2(0.3, 0.4), planePoint: nil, clusterIndex: k) }
      _ = many.process(RoomDepthFrame(t: 1, camera: camM, raw: map(outside: 4, inside: 4, region: CGRect(x: 0, y: 0, width: 1, height: 1)), smoothed: nil, candidates: eight, vetoes: [], openings: [], screens: [], c4: ctx()))
      let eightEvidence = many.takeEvidence()
      check(eightEvidence.count == 8 && eightEvidence.filter { $0.roiSamples > 0 }.count == RoomDepth.roiCandidates && eightEvidence.prefix(RoomDepth.roiCandidates).allSatisfy { $0.roiSamples > 0 },
        "the best \(RoomDepth.roiCandidates) mirror candidates get ROI counters: \(eightEvidence.map(\.roiSamples))")
    }
    // Cost: one tap frame of 8 candidates against 256 x 192 raw + smoothed maps with 400 live tracks (the cap), on this host.
    var busy = RoomDepthShadow()
    for i in 0..<420 { _ = busy.process(frame((0..<8).map { k in candidate(k, plant, CGRect(x: 0.1 + 0.1 * CGFloat(k), y: 0.3, width: 0.08, height: 0.3), plane: SIMD3(Float(i) * 0.3, 0, Float(k))) },
      raw: nil, cam: camera(SIMD3(Float(i % 40) * 0.1, 1.4, 1), SIMD3(Float(i % 9) - 4, 0.6, -2)), t: Double(i))) }
    var times: [Double] = []
    for i in 0..<120 {
      let c = camera(SIMD3(Float(i % 40) * 0.1 - 2, 1.4, 1.8), SIMD3(Float(i % 17) * 0.2 - 1.6, 0.8, -1.5))
      let cands = (0..<8).map { k in candidate(k, k % 2 == 0 ? plant : chandelier, CGRect(x: 0.1 + 0.1 * CGFloat(k), y: 0.3, width: 0.15, height: 0.35), plane: SIMD3(Float(k) * 0.4 - 1.6, 0, -1)) }
      let start = CACurrentMediaTime()
      _ = busy.process(frame(cands, raw: big, smoothed: big, cam: c, t: 1000 + Double(i)))
      times.append((CACurrentMediaTime() - start) * 1000)
    }
    if ProcessInfo.processInfo.environment["DEPTH_PROFILE"] != nil {
      print("ROW", String(decoding: try JSONSerialization.data(withJSONObject: bounded["observations"]!), as: UTF8.self).prefix(700))
      var fresh = RoomDepthShadow(), t2: [Double] = []
      for i in 0..<60 {
        let c = camera(SIMD3(Float(i % 40) * 0.1 - 2, 1.4, 1.8), SIMD3(Float(i % 17) * 0.2 - 1.6, 0.8, -1.5))
        let cands = (0..<8).map { k in candidate(k, k % 2 == 0 ? plant : chandelier, CGRect(x: 0.1 + 0.1 * CGFloat(k), y: 0.3, width: 0.15, height: 0.35), plane: SIMD3(Float(k) * 0.4 - 1.6, 0, -1)) }
        let st = CACurrentMediaTime(); _ = fresh.process(frame(cands, raw: big, smoothed: nil, cam: c, t: Double(i))); t2.append((CACurrentMediaTime() - st) * 1000)
      }
      print("PROFILE raw only, few tracks: p50", detectorPercentile(t2, 0.5) ?? -1)
      let st = CACurrentMediaTime(); for _ in 0..<100 { _ = roomDepthStat(big, box: CGRect(x: 0.1, y: 0.3, width: 0.15, height: 0.35)) }
      print("PROFILE one roomDepthStat ms", (CACurrentMediaTime() - st) * 10)
    }
    let snapStart = CACurrentMediaTime()
    _ = busy.snapshotJSON(room: room(), objects: [], clusters: [], reasons: [], costMs: [:], copyMs: [:])
    print("COST host depth shadow (8 candidates, 256x192 raw+smoothed, \(busy.tracks.count) tracks): p50=\(String(format: "%.2f", detectorPercentile(times, 0.5) ?? -1)) p95=\(String(format: "%.2f", detectorPercentile(times, 0.95) ?? -1)) ms per frame; snapshot verdicts \(String(format: "%.1f", (CACurrentMediaTime() - snapStart) * 1000)) ms once")
    print("RoomDepthShadow tests passed (near-mode statistic, back-projection, view admission, residual, footprint, ceiling/wall/floor, RoomPlan box, triangulation and plane fallback, mirror reflection cross-check, 2D vetoes, merge, bounded JSON, fit)")
  }
}
