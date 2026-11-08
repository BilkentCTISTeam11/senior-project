import Foundation
import CoreGraphics
import QuartzCore
import simd

// M9-1c2-a generation (GEN) views: camera model round trip for every orientation, region with the extra top, quadrant slots,
// neighbour fallback, sidecar trim, admission gate, ledger, live -> processed fit and the detector cluster boxes.

private func genPose(yaw: Float, pitch: Float, at p: SIMD3<Float>) -> simd_float4x4 {
  var m = simd_float4x4(simd_quatf(angle: yaw, axis: SIMD3(0, 1, 0)) * simd_quatf(angle: pitch, axis: SIMD3(1, 0, 0)))
  m.columns.3 = SIMD4(p.x, p.y, p.z, 1)
  return m
}
private func genEntry(_ slot: String, quadrant: Int, azimuth: Float, score: Float, bytes: Int = 1000) -> RoomGenEntry {
  let view = RoomGenView(cameraToWorld: matrix_identity_float4x4, intrinsics: RoomGenIntrinsics(fx: 1, fy: 1, cx: 1, cy: 1, width: 2, height: 2),
    boxToWorld: matrix_identity_float4x4, boxSize: SIMD3(1, 1, 1), objectRect: CGRect(x: 0.1, y: 0.2, width: 0.5, height: 0.6),
    ambientIntensity: 900, colorTemperature: 5000, frameTime: 1, azimuthDeg: azimuth, quadrant: quadrant, visibility: 1, distance: 2)
  return RoomGenEntry(slot: slot, score: score, sharpness: 1, bytes: bytes, view: view)
}

func runGenTests() throws {
  // Quadrants follow the 45-degree bins of roomCropAzimuthBin.
  let probe = object(uuid(300), at: SIMD3(0, 0, -2), size: SIMD3(0.6, 0.6, 0.6))
  for (position, quadrant) in [(SIMD3<Float>(0, 0, 0), 0), (SIMD3(2, 0, -2), 1), (SIMD3(0, 0, -4), 2), (SIMD3(-2, 0, -2), 3), (SIMD3(1.5, 0, -1.5), 0), (SIMD3(1.5, 0, -2.5), 1)] {
    check(roomGenQuadrant(bin: roomCropAzimuthBin(probe, camera: position)) == quadrant, "quadrant of camera at \(position)")
  }
  check(abs(roomCropAzimuthDegrees(probe, camera: SIMD3(2, 0, -2)) - 90) < 0.01 && abs(roomCropAzimuthDegrees(probe, camera: SIMD3(-2, 0, -2)) - 270) < 0.01, "exact azimuth in degrees")
  check(abs(roomGenAzimuthDistance(350, 10) - 20) < 1e-4 && roomGenAzimuthDistance(0, 180) == 180, "azimuth distance wraps")

  // Up direction and the region with +30 % above, per orientation: the box sits low in the upright crop.
  let boxPx = CGRect(x: 700, y: 500, width: 400, height: 300)
  for orientation in DetectorOrientation.allCases {
    let region = roomGenRegion(box: boxPx, resolution: SIMD2(1920, 1440), planeWidth: 1920, planeHeight: 1440, orientation: orientation)!
    let rect = roomCropUprightRect(region.boxInRegion, orientation: orientation)
    let extent = orientation == .portrait || orientation == .upsideDown ? 400.0 : 300.0 // the box side along upright "up"
    let total = extent * (1 + 0.16 + 0.30), top = extent * (0.08 + 0.30), bottom = extent * 0.08
    check(abs(rect.minY - top / total) < 0.01 && abs(1 - rect.maxY - bottom / total) < 0.01, "extra top above the box, \(orientation): minY \(rect.minY) maxY \(rect.maxY)")
    check(region.x % 2 == 0 && region.y % 2 == 0 && max(region.targetWidth, region.targetHeight) <= 1536, "even region, 1536 long side, \(orientation)")
  }
  let flatTop = roomGenRegion(box: CGRect(x: 100, y: 20, width: 400, height: 300), resolution: SIMD2(1920, 1440), planeWidth: 1920, planeHeight: 1440, orientation: .landscapeRight)!
  check(flatTop.y == 0, "the extra top is clamped to the frame")
  let big = roomGenRegion(box: CGRect(x: 0, y: 0, width: 1900, height: 1400), resolution: SIMD2(1920, 1440), planeWidth: 1920, planeHeight: 1440, orientation: .portrait)!
  check(max(big.targetWidth, big.targetHeight) == 1536, "long side capped at 1536 (\(big.targetWidth) x \(big.targetHeight))")

  // Projected-corner round trip: sensor pixel -> crop -> quarter turn must equal the projection through the upright camera model.
  let boxObject = object(uuid(301), "sofa", at: SIMD3(0.3, 0.45, -2.4), size: SIMD3(1.6, 0.9, 0.8), yaw: 0.5)
  for plane in [(1920, 1440), (960, 720)] {
    for orientation in DetectorOrientation.allCases {
      let cam = RoomCropCamera(transform: genPose(yaw: 0.35, pitch: -0.2, at: SIMD3(0.4, 1.3, 0.2)), intrinsics: intrinsics, resolution: SIMD2(1920, 1440))
      guard case .success(let geometry) = roomCropGeometry(boxObject, camera: cam) else { check(false, "round trip box visible"); return }
      let region = roomGenRegion(box: geometry.box, resolution: cam.resolution, planeWidth: plane.0, planeHeight: plane.1, orientation: orientation)!
      guard let model = roomGenCameraModel(transform: cam.transform, intrinsics: cam.intrinsics, resolution: cam.resolution, planeWidth: plane.0, planeHeight: plane.1,
        region: region, orientation: orientation) else { check(false, "camera model"); return }
      let (turn, size) = roomCropUprightTransform(width: region.targetWidth, height: region.targetHeight, orientation: orientation)
      check(model.intrinsics.width == Int(size.width) && model.intrinsics.height == Int(size.height), "intrinsics are in the final crop pixels, \(orientation)")
      let sensor = roomCropProjectCorners(boxObject, camera: cam)
      let toWorld = model.cameraToWorld, toCamera = toWorld.inverse
      var worst: Float = 0
      for (index, corner) in roomCropCorners(boxObject).enumerated() {
        let s = sensor[index]!
        let cropped = CGPoint(x: CGFloat((s.x * Float(plane.0) / 1920 - Float(region.x)) * Float(region.targetWidth) / Float(region.width)),
          y: CGFloat((s.y * Float(plane.1) / 1440 - Float(region.y)) * Float(region.targetHeight) / Float(region.height)))
        let expected = cropped.applying(turn)
        let p = toCamera * SIMD4(corner, 1)
        check(p.z < 0, "corner in front of the upright camera")
        let u = model.intrinsics.cx + model.intrinsics.fx * p.x / -p.z, v = model.intrinsics.cy - model.intrinsics.fy * p.y / -p.z
        worst = max(worst, abs(u - Float(expected.x)), abs(v - Float(expected.y)))
        check(abs(u - Float(expected.x)) < 0.05 && abs(v - Float(expected.y)) < 0.05,
          "corner \(index) \(orientation) plane \(plane): model (\(u), \(v)) vs crop (\(expected.x), \(expected.y))")
      }
      // The upright camera is a proper rotation of the sensor camera about its viewing axis.
      let r = simd_float3x3(SIMD3(toWorld.columns.0.x, toWorld.columns.0.y, toWorld.columns.0.z), SIMD3(toWorld.columns.1.x, toWorld.columns.1.y, toWorld.columns.1.z),
        SIMD3(toWorld.columns.2.x, toWorld.columns.2.y, toWorld.columns.2.z))
      check(abs(r.determinant - 1) < 1e-4, "right-handed upright camera, \(orientation)")
      let camAxis = SIMD3(cam.transform.columns.2.x, cam.transform.columns.2.y, cam.transform.columns.2.z)
      check(simd_distance(r.columns.2, camAxis) < 1e-5, "same viewing axis, \(orientation)")
      // The projected box is where objectRectInCrop says it is (corners inside the unclipped box rectangle).
      let rect = roomCropUprightRect(region.boxInRegion, orientation: orientation)
      check(rect.minX >= -1e-6 && rect.maxX <= 1 + 1e-6 && rect.minY >= -1e-6 && rect.maxY <= 1 + 1e-6, "object rect inside the crop, \(orientation)")
      let ux = roomCropCorners(boxObject).map { c -> (Float, Float) in
        let p = toCamera * SIMD4(c, 1)
        return (model.intrinsics.cx + model.intrinsics.fx * p.x / -p.z, model.intrinsics.cy - model.intrinsics.fy * p.y / -p.z)
      }
      check(abs(Float(rect.minX) * Float(size.width) - ux.map(\.0).min()!) < 1.5 && abs(Float(rect.maxY) * Float(size.height) - ux.map(\.1).max()!) < 1.5,
        "objectRectInCrop matches the projected box, \(orientation)")
    }
  }

  // Slots: best per quadrant, runner-up only when 20 degrees apart, replacement by better score.
  var slots = RoomGenSlots()
  check(slots.plan(quadrant: 1, azimuth: 100, score: 3)?.slot == "q1", "empty quadrant takes q1")
  slots.keep(genEntry("q1", quadrant: 1, azimuth: 100, score: 3))
  check(slots.plan(quadrant: 1, azimuth: 105, score: 2.5) == nil, "a near-duplicate angle is not a runner-up")
  check(slots.plan(quadrant: 1, azimuth: 130, score: 2.5)?.slot == "s0", "a different angle becomes a runner-up")
  check(abs(slots.plan(quadrant: 1, azimuth: 100, score: 4)!.gain - 1) < 1e-6 && slots.plan(quadrant: 1, azimuth: 100, score: 4)?.slot == "q1", "better view replaces q1")
  check(slots.plan(quadrant: 9, azimuth: 0, score: 3) == nil && slots.plan(quadrant: 0, azimuth: .nan, score: 3) == nil && slots.plan(quadrant: 0, azimuth: 0, score: 0) == nil, "invalid input refused")
  slots.keep(genEntry("s0", quadrant: 1, azimuth: 130, score: 2.5))
  slots.keep(genEntry("s1", quadrant: 1, azimuth: 160, score: 1.5))
  check(slots.plan(quadrant: 1, azimuth: 135, score: 2.6)?.slot == "s0", "near-duplicate of a runner-up replaces it only when better")
  check(slots.plan(quadrant: 1, azimuth: 135, score: 2.4) == nil, "worse near-duplicate refused")
  check(slots.plan(quadrant: 1, azimuth: 175, score: 2.0)?.slot == "s1", "new angle replaces the worst runner-up")
  check(slots.plan(quadrant: 1, azimuth: 175, score: 1.0) == nil, "worse than every runner-up refused")
  check(RoomGenSlots.validSlot("q3") && RoomGenSlots.validSlot("s1") && !RoomGenSlots.validSlot("q4") && !RoomGenSlots.validSlot("s2") && !RoomGenSlots.validSlot("../x"), "slot names")

  // Selection: up to 4 views, an empty quadrant borrows a neighbour's runner-up, covered lists real quadrants only.
  let seen = ["q0": genEntry("q0", quadrant: 0, azimuth: 30, score: 3), "q1": genEntry("q1", quadrant: 1, azimuth: 100, score: 4),
    "s0": genEntry("s0", quadrant: 1, azimuth: 150, score: 2), "s1": genEntry("s1", quadrant: 0, azimuth: 60, score: 1)]
  let picked = roomGenSelect(seen)
  check(picked.covered == [0, 1], "covered quadrants")
  check(picked.views.map(\.slot) == ["q0", "s1", "q1", "s0"].sorted { a, b in
    let qa = seen[a]!.quadrant, qb = seen[b]!.quadrant
    return qa != qb ? qa < qb : seen[a]!.score > seen[b]!.score }, "q2 borrows the runner-up of quadrant 1, q3 that of quadrant 0: \(picked.views.map(\.slot))")
  let opposite = roomGenSelect(["q0": genEntry("q0", quadrant: 0, azimuth: 30, score: 3), "s0": genEntry("s0", quadrant: 0, azimuth: 60, score: 2)])
  check(opposite.views.map(\.slot) == ["q0", "s0"], "quadrant 3 (adjacent to 0) borrows; quadrants 1 and 2 are not adjacent runner-up targets: \(opposite.views.map(\.slot))")
  let one = roomGenSelect(["q2": genEntry("q2", quadrant: 2, azimuth: 200, score: 3)])
  check(one.views.count == 1 && one.covered == [2], "single view stays single")
  check(roomGenSelect([:]).views.isEmpty, "nothing seen, nothing selected")

  // Sidecar cap: lowest-score GEN views go first, MATCH bytes are fixed.
  let candidates = [(key: "a/q0", bytes: 400, score: Float(3)), (key: "a/q1", bytes: 400, score: Float(1)), (key: "b/q0", bytes: 400, score: Float(2))]
  check(roomGenTrim(candidates, fixedBytes: 100, cap: 2000).isEmpty, "under the cap nothing is dropped")
  check(roomGenTrim(candidates, fixedBytes: 100, cap: 1000) == ["a/q1"], "one lowest-score view goes")
  check(roomGenTrim(candidates, fixedBytes: 100, cap: 500) == ["a/q1", "b/q0"], "then the next lowest")
  check(roomGenTrim(candidates, fixedBytes: 5000, cap: 500).count == 3, "fixed bytes alone over the cap drops every GEN view")

  // Gate: one running + two waiting, one per 2 s at thermal fair.
  let gate = RoomGenGate()
  check(gate.acquire(now: 0, fair: false) && gate.acquire(now: 0.1, fair: false) && gate.acquire(now: 0.2, fair: false), "three admitted at nominal")
  check(!gate.acquire(now: 0.3, fair: false) && gate.dropped == 1, "the fourth is refused")
  gate.release()
  check(gate.available(now: 0.4, fair: false) && !gate.available(now: 0.4, fair: true), "fair: not within 2 s of the last admit")
  check(gate.available(now: 2.3, fair: true) && gate.acquire(now: 2.3, fair: true), "fair: one per 2 s")

  // Ledger: re-plans the slot at commit and writes before recording.
  let dir = FileManager.default.temporaryDirectory.appendingPathComponent("gen-ledger-\(UUID().uuidString)")
  try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: dir) }
  struct WriteFailed: Error {}
  let ledger = RoomGenLedger()
  func put(_ id: String, _ q: Int, _ az: Float, _ score: Float, fail: Bool = false) -> Bool {
    ledger.commit(id, make: { genEntry($0, quadrant: q, azimuth: az, score: score) }, planFor: (q, az, score)) { slot in
      if fail { throw WriteFailed() }
      try Data(slot.utf8).write(to: dir.appendingPathComponent(slot))
    }
  }
  check(put("a", 1, 100, 3) && ledger.current("a").entries["q1"]?.score == 3, "first view commits to q1")
  check(!put("a", 1, 100, 5, fail: true) && ledger.current("a").entries["q1"]?.score == 3, "failed write keeps the entry")
  check(!put("a", 1, 102, 2) && put("a", 1, 140, 2) && ledger.current("a").entries["s0"] != nil, "runner-up lands in s0")
  check(put("a", 1, 100, 6) && ledger.current("a").entries["q1"]?.score == 6, "better view replaces q1")
  check(ledger.admitSharpness("a", 10) && ledger.admitSharpness("a", 10) && !ledger.admitSharpness("a", 1), "GEN sharpness history")
  check(ledger.current("b").entries.isEmpty && ledger.snapshot().keys.sorted() == ["a"], "other objects untouched")

  // JPEG quality steps down to fit the upload limit.
  var noisy = [UInt8](repeating: 255, count: 1536 * 1152 * 4)
  var seed: UInt64 = 7
  for i in 0..<(1536 * 1152) { seed = seed &* 6364136223846793005 &+ 1; noisy[i * 4 + 1] = UInt8(truncatingIfNeeded: seed >> 33); noisy[i * 4 + 2] = UInt8(truncatingIfNeeded: seed >> 41); noisy[i * 4 + 3] = UInt8(truncatingIfNeeded: seed >> 49) }
  let capped = roomGenJPEG(noisy, width: 1536, height: 1152)
  check(capped == nil || capped!.count <= RoomGenLimits.maxBytes, "GEN JPEG never exceeds 1 MB")
  var smooth = [UInt8](repeating: 255, count: 1536 * 1152 * 4)
  for y in 0..<1152 { for x in 0..<1536 { let i = (y * 1536 + x) * 4; smooth[i + 1] = UInt8(x / 8 % 256); smooth[i + 2] = UInt8(y / 6 % 256); smooth[i + 3] = 90 } }
  let normal = roomGenJPEG(smooth, width: 1536, height: 1152)!
  check(normal.count < 600_000, "a smooth 1536 px view stays under the 600 KB target (\(normal.count) B)")

  // Fit matrix equals placementFitPoint; metadata carries the contract keys.
  let fit = RoomRigidFit(yaw: 0.6, translationX: 0.5, translationY: -0.1, translationZ: 1.2, rms: 0)
  let moved = roomGenFitMatrix(fit) * SIMD4(1.5, 0.7, -2, 1)
  let direct = placementFitPoint(SIMD3(1.5, 0.7, -2), fit: fit)
  check(simd_distance(SIMD3(moved.x, moved.y, moved.z), direct) < 1e-5, "fit matrix equals placementFitPoint")
  let shifted = genEntry("q0", quadrant: 0, azimuth: 10, score: 1).view.transformed(by: roomGenFitMatrix(fit))
  let json = shifted.json(sharpness: 12, score: 1, fitApplied: true)
  check((json["cameraToWorld"] as? [Double])?.count == 16 && (json["boxToWorld"] as? [Double])?.count == 16 && (json["boxSize"] as? [Double])?.count == 3, "16-float matrices, 3-float box size")
  check(json["kind"] as? String == "GEN" && json["quadrant"] as? Int == 0 && (json["intrinsics"] as? [String: Any])?.keys.sorted() == ["cx", "cy", "fx", "fy", "height", "width"], "contract keys")
  check((json["lightEstimate"] as? [String: Any])?["ambientIntensity"] as? Double == 900 && (json["objectRectInCrop"] as? [Double])?.count == 4, "light estimate and object rect")
  let encoded = try JSONSerialization.data(withJSONObject: json)
  check(JSONSerialization.isValidJSONObject(json) && encoded.count < 8 * 1024, "metadata is valid JSON under 8 KB (\(encoded.count) B)")


  // Contract with the Mac reader: column-major simd order (translation at 12-14), OpenGL upright camera, [x, y, w, h] rect.
  let asym = simd_float4x4(columns: (SIMD4(1, 2, 3, 0), SIMD4(4, 5, 6, 0), SIMD4(7, 8, 9, 0), SIMD4(10, 11, 12, 1)))
  var asymView = genEntry("q0", quadrant: 2, azimuth: 200, score: 1).view
  asymView.cameraToWorld = asym; asymView.boxToWorld = asym
  let asymJson = asymView.json(sharpness: 1, score: 1, fitApplied: false)
  let flatM = asymJson["cameraToWorld"] as! [Double]
  check(flatM == [1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0, 10, 11, 12, 1] && (asymJson["boxToWorld"] as! [Double]) == flatM, "matrices are column-major (index 12-14 = translation)")
  check(asymJson["matrixOrder"] as? String == "column-major" && asymJson["quadrant"] as? Int == 2 && asymJson["azimuthDeg"] as? Double == 200, "order, quadrant and azimuth keys")
  check((asymJson["objectRectInCrop"] as! [Double]) == [0.1, 0.2, 0.5, 0.6], "objectRectInCrop is [x, y, w, h]")

  // Detector cluster boxes.
  let id = "11111111-1111-1111-1111-111111111111"
  let plant = detectorClusterBox(clusterId: id, key: "decor.plant", surface: "floor", position: SIMD3(1, 0, -2), size: SIMD2(0.4, 1.2), view: SIMD2(0, -1),
    wallNormal: nil, ceilingHeight: 2.6, confidence: 0.9, observations: 5)!
  check(abs(plant.size.y - 1.2) < 1e-5 && abs(plant.size.z - 0.5) < 1e-5 && abs(plant.center.y - 0.6) < 1e-5, "plant box: measured width/height, default depth, bottom on the floor")
  check(abs(plant.center.z - (-2 - 0.25)) < 1e-5 && abs(plant.center.x - 1) < 1e-5, "floor item centre half a depth further along the view")
  let facing = detectorClusterBox(clusterId: id, key: "decor.plant", surface: "floor", position: SIMD3(0, 0, -2), size: SIMD2(0.4, 1.2), view: SIMD2(0, -1), wallNormal: nil, ceilingHeight: 2.6, confidence: 1, observations: 3)!
  let boxObject2 = RoomColorObject(id: id, category: "decor.plant", transform: facing.transform, size: facing.size)
  check(roomCropAzimuthBin(boxObject2, camera: SIMD3(0, 0, 0)) == 0, "the front (+z) faces the camera the cluster was seen from")
  let art = detectorClusterBox(clusterId: id, key: "decor.wall_art", surface: "wall", position: SIMD3(0, 1.5, -3), size: SIMD2(0.8, 0.6), view: nil,
    wallNormal: SIMD3(0, 0, 1), ceilingHeight: 2.6, confidence: 0.8, observations: 4)!
  check(abs(art.center.z - (-3 + 0.025)) < 1e-5 && art.yaw == 0 && abs(art.size.z - 0.05) < 1e-5, "wall art stands out of the wall by half its depth, facing the room")
  check(detectorClusterBox(clusterId: id, key: "decor.wall_art", surface: "wall", position: SIMD3(0, 1.5, -3), size: SIMD2(0.8, 0.6), view: nil, wallNormal: nil, ceilingHeight: 2.6, confidence: 1, observations: 3) == nil, "a wall item without its wall has no box")
  let lamp = detectorClusterBox(clusterId: id, key: "lighting.chandelier", surface: "ceiling", position: SIMD3(1, 2.6, -1), size: SIMD2(0.5, 0.4), view: nil, wallNormal: nil, ceilingHeight: 2.6, confidence: 1, observations: 3)!
  check(abs(lamp.center.y - 2.4) < 1e-5, "chandelier hangs from the ceiling")
  let rug = detectorClusterBox(clusterId: id, key: "textiles.rug", surface: "floor", position: SIMD3(0, 0, 0), size: SIMD2(2, 3), view: SIMD2(1, 0), wallNormal: nil, ceilingHeight: 2.6, confidence: 1, observations: 3)!
  check(rug.size.x == 2 && rug.size.z == 3 && rug.size.y < 0.1 && rug.center.x == 0, "flat key: width x depth, centred on its point")
  check(detectorClusterBox(clusterId: id, key: "structure.column", surface: "floor", position: .zero, size: SIMD2(0.4, 2), view: nil, wallNormal: nil, ceilingHeight: 2.6, confidence: 1, observations: 3) == nil
    && detectorClusterBox(clusterId: id, key: "openings.door", surface: "wall", position: .zero, size: SIMD2(0.9, 2), view: nil, wallNormal: SIMD3(0, 0, 1), ceilingHeight: 2.6, confidence: 1, observations: 3) == nil, "structures and openings have no GEN box")
  let mailbox = DetectorClusterMailbox()
  mailbox.offer([plant]); check(mailbox.peek().count == 1 && mailbox.peek()[0].clusterId == id, "mailbox peek")
  mailbox.close(); mailbox.offer([plant]); check(mailbox.peek().isEmpty, "closed mailbox is empty")

  // Host-side GEN cost estimate (M-series, this build; the phone's p50/p95 come from the manifest's recorder.gen block):
  // region scale on the tap queue, then sharpness + colour conversion + portrait rotation + JPEG on the GEN encoder queue.
  let fw = 1920, fh = 1440
  var yPlane = [UInt8](repeating: 0, count: fw * fh), uvPlane = [UInt8](repeating: 128, count: fw * fh / 2)
  for row in 0..<fh { for col in 0..<fw { yPlane[row * fw + col] = UInt8(truncatingIfNeeded: (col / 3 + row / 5) * 7 ^ (col &* row)) } }
  let benchRegion = roomGenRegion(box: CGRect(x: 100, y: 60, width: 1500, height: 1200), resolution: SIMD2(1920, 1440), planeWidth: fw, planeHeight: fh, orientation: .portrait)!
  var scaleMs: [Double] = [], encodeMs: [Double] = [], sizes: [Int] = []
  for _ in 0..<8 {
    let t0 = CACurrentMediaTime()
    let planes = yPlane.withUnsafeBytes { y in uvPlane.withUnsafeBytes { uv in
      roomCropScalePlanes(region: benchRegion, y: y.baseAddress!, yStride: fw, uv: uv.baseAddress!, uvStride: fw) } }!
    let t1 = CACurrentMediaTime()
    _ = roomCropLaplacianVariance(planes.luma, width: planes.width, height: planes.height)
    let upright = roomCropRotate(roomCropARGB(planes)!, width: planes.width, height: planes.height, orientation: .portrait)
    let jpeg = roomGenJPEG(upright.pixels, width: upright.width, height: upright.height)!
    let t2 = CACurrentMediaTime()
    scaleMs.append((t1 - t0) * 1000); encodeMs.append((t2 - t1) * 1000); sizes.append(jpeg.count)
  }
  print(String(format: "COST GEN host: region %dx%d, tap-queue scale p50=%.1f ms; encoder (Laplacian+ARGB+rotate+JPEG) p50=%.1f ms max=%.1f ms; jpeg %d B", benchRegion.targetWidth, benchRegion.targetHeight,
    detectorPercentile(scaleMs, 0.5) ?? 0, detectorPercentile(encodeMs, 0.5) ?? 0, encodeMs.max() ?? 0, sizes.max() ?? 0))
  print("PASS GEN: quadrants, region with +30 % top, camera round trip x4 orientations x2 planes, slots, fallback, trim, gate, ledger, JPEG cap, fit, metadata, cluster boxes")
}
