import Foundation
import CoreGraphics
import ImageIO
import QuartzCore
import simd

// M9-1b1 live-crop maths: unclipped projector, selection gates, azimuth bins, bin replacement, sharpness,
// live -> processed mapping with a fit, region/rotation, vImage planes -> JPEG, and a host-side cost estimate.
func check(_ condition: Bool, _ message: String) { if !condition { print("FAIL: " + message); exit(1) } }

func translation(_ x: Float, _ y: Float, _ z: Float, yaw: Float = 0) -> simd_float4x4 {
  var m = simd_float4x4(simd_quatf(angle: yaw, axis: SIMD3(0, 1, 0)))
  m.columns.3 = SIMD4(x, y, z, 1)
  return m
}
func object(_ id: String, _ category: String = "sofa", at p: SIMD3<Float>, size: SIMD3<Float>, yaw: Float = 0) -> RoomColorObject {
  RoomColorObject(id: id, category: category, transform: translation(p.x, p.y, p.z, yaw: yaw), size: size)
}
let intrinsics = simd_float3x3(columns: (SIMD3(1000, 0, 0), SIMD3(0, 1000, 0), SIMD3(960, 720, 1)))
func camera(_ transform: simd_float4x4 = matrix_identity_float4x4) -> RoomCropCamera {
  RoomCropCamera(transform: transform, intrinsics: intrinsics, resolution: SIMD2(1920, 1440))
}
func uuid(_ n: Int) -> String { String(format: "00000000-0000-0000-0000-%012d", n) }

@main
struct RoomCropTests {
  static func main() throws {
    try runGenTests()
    // Unclipped projector: centre, behind the camera, partly outside the image.
    let front = object(uuid(1), at: SIMD3(0, 0, -2), size: SIMD3(0.6, 0.6, 0.6))
    let corners = roomCropProjectCorners(front, camera: camera())
    check(corners.count == 8 && corners.allSatisfy { $0 != nil }, "all corners in front project")
    let us = corners.compactMap { $0?.x }, vs = corners.compactMap { $0?.y }
    check(abs((us.min()! + us.max()!) / 2 - 960) < 0.01 && abs((vs.min()! + vs.max()!) / 2 - 720) < 0.01, "symmetric box centred")
    check(abs(us.max()! - (960 + 1000 * 0.3 / 1.7)) < 0.01, "near face projects with z = -1.7")
    let behind = object(uuid(2), at: SIMD3(0, 0, 2), size: SIMD3(0.6, 0.6, 0.6))
    check(roomCropProjectCorners(behind, camera: camera()).allSatisfy { $0 == nil }, "box behind the camera has no corners")
    let straddle = object(uuid(3), at: SIMD3(0, 0, -0.2), size: SIMD3(1, 1, 1))
    let partial = roomCropProjectCorners(straddle, camera: camera())
    check(partial.contains { $0 == nil } && partial.contains { $0 != nil }, "straddling box: some corners behind")
    if case .failure(let r) = roomCropGeometry(straddle, camera: camera()) { check(r == .behind, "straddle rejected as behind") } else { check(false, "straddle must fail") }
    let side = object(uuid(4), at: SIMD3(1.2, 0, -1.5), size: SIMD3(0.8, 0.8, 0.8))
    let sideCorners = roomCropProjectCorners(side, camera: camera()).compactMap { $0 }
    check(sideCorners.count == 8 && sideCorners.contains { $0.x > 1920 }, "no 5-95 % clipping: corners beyond the image are kept")
    if case .failure(let r) = roomCropGeometry(side, camera: camera()) { check(r == .frameShare, "mostly outside -> frameShare, got \(r)") } else { check(false, "side must fail") }

    // Selection gates.
    func geometry(_ o: RoomColorObject) -> Result<RoomCropGeometry, RoomCropRejection> { roomCropGeometry(o, camera: camera()) }
    guard case .success(let good) = geometry(front) else { check(false, "front passes"); return }
    check(good.frameShare == 1 && good.shortSide > 160 && abs(good.distance - 2) < 1e-5, "front geometry")
    for (o, expected) in [(object(uuid(5), at: SIMD3(0, 0, -4.5), size: SIMD3(1, 1, 1)), RoomCropRejection.distance),
                          (object(uuid(6), at: SIMD3(0, 0, -0.45), size: SIMD3(0.1, 0.1, 0.1)), .distance),
                          (object(uuid(7), at: SIMD3(0, 0, -3.5), size: SIMD3(0.3, 0.3, 0.3)), .small),
                          (object(uuid(8), at: SIMD3(0, 0, -1), size: SIMD3(1.78, 1.33, 0.02)), .large),
                          (object(uuid(9), at: SIMD3(-3, 0, -2), size: SIMD3(0.5, 0.5, 0.5)), .outside)] {
      if case .failure(let r) = geometry(o) { check(r == expected, "expected \(expected), got \(r)") } else { check(false, "expected \(expected)") }
    }
    // Margin: a box whose edge passes the 3 % margin loses frame share proportionally.
    let edge = object(uuid(10), at: SIMD3(1.39, 0, -2), size: SIMD3(0.5, 0.5, 0.5))
    if case .success(let g) = geometry(edge) { check(g.frameShare >= 0.85 && g.frameShare < 1 && g.clipped.maxX <= 1920 * 0.97 + 0.001, "clip to 3 % margin") }
    else { check(false, "edge box passes with share >= 0.85") }

    // Occlusion: 3 x 3 face points against other objects and walls, visible share >= 0.7.
    let blocker = object(uuid(11), "table", at: SIMD3(0, 0, -1), size: SIMD3(0.8, 0.8, 0.1))
    let points = roomCropFacePoints(front, camera: SIMD3(0, 0, 0))
    check(points.count == 9, "one camera-facing face, 3 x 3 points (got \(points.count))")
    let oblique = roomCropFacePoints(front, camera: SIMD3(2, 1, 0))
    check(oblique.count == 27, "three faces visible obliquely")
    let objects = [front, blocker]
    let occludedShare = roomCropVisibleShare(points) { roomColorOccluded($0, camera: .zero, ownObject: front.id, skipObjects: false, objects: objects, walls: []) }
    check(occludedShare < 0.7, "blocker hides the box (share \(occludedShare))")
    let clearShare = roomCropVisibleShare(points) { roomColorOccluded($0, camera: .zero, ownObject: front.id, skipObjects: false, objects: [front], walls: []) }
    check(clearShare == 1, "own box never occludes its face points")
    let frontWall = RoomColorWallPlane(RoomWallSnapshot(identifier: "w", x: 0, y: 0, z: -1, yaw: 0, width: 4, height: 3, depth: 0))
    check(roomCropVisibleShare(points) { roomColorOccluded($0, camera: .zero, ownObject: front.id, skipObjects: false, objects: [front], walls: [frontWall]) } == 0, "wall in front occludes")

    // Azimuth bins in the object's own frame.
    check(roomCropAzimuthBin(front, camera: SIMD3(0, 0, 0)) == 0, "camera on +z -> bin 0")
    check(roomCropAzimuthBin(front, camera: SIMD3(2, 0, -2)) == 2, "camera on +x -> bin 2")
    check(roomCropAzimuthBin(front, camera: SIMD3(0, 0, -4)) == 4, "camera on -z -> bin 4")
    check(roomCropAzimuthBin(front, camera: SIMD3(-2, 0, -2)) == 6, "camera on -x -> bin 6")
    check(roomCropAzimuthBin(front, camera: SIMD3(1.5, 0, -1.5)) == 1, "45-90 degrees -> bin 1")
    let turned = object(uuid(12), at: SIMD3(0, 0, -2), size: SIMD3(0.6, 0.6, 0.6), yaw: .pi / 2)
    check(roomCropAzimuthBin(turned, camera: SIMD3(0, 0, 0)) == 6, "bins follow the object's yaw")

    // Score and replace-the-worst-in-bin.
    check(abs(roomCropScore(visibility: 0.5, shortSide: 400) - 0.5 * log(400)) < 1e-5, "score = visibility x log(short side)")
    var bins = RoomCropBins()
    func entry(_ bin: Int, _ score: Float) -> RoomCropEntry {
      RoomCropEntry(bin: bin, score: score, sharpness: 1, visibility: 1, distance: 1, boxInCrop: .zero, frameTime: 0, ambientColorTemperature: nil)
    }
    check(bins.gain(bin: 3, score: 4) == 4, "empty bin gains the whole score")
    bins.keep(entry(3, 4))
    check(bins.gain(bin: 3, score: 3.9) == nil, "worse crop does not replace")
    check(abs(bins.gain(bin: 3, score: 5)! - 1) < 1e-6, "better crop gains the difference")
    bins.keep(entry(3, 5)); bins.keep(entry(0, 2))
    check(bins.entries.count == 2 && bins.entries[3]?.score == 5 && bins.sorted.map(\.bin) == [0, 3], "one crop per bin")

    // Ledger: the bin entry commits only after the file write; failure keeps the previous entry and file.
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("crop-ledger-\(UUID().uuidString)")
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let file = dir.appendingPathComponent("3.jpg")
    struct WriteFailed: Error {}
    let ledger = RoomCropLedger()
    check(ledger.commit("a", entry(3, 4)) { try Data("old".utf8).write(to: file) }, "first write commits")
    check(ledger.commit("a", entry(3, 6)) { throw WriteFailed() } == false, "failed write reports false")
    check(ledger.current("a").entries[3]?.score == 4 && (try? String(contentsOf: file, encoding: .utf8)) == "old", "failed write keeps the previous entry and file")
    check(ledger.commit("a", entry(3, 5)) { try Data("new".utf8).write(to: file) }, "better crop replaces")
    check(ledger.current("a").entries[3]?.score == 5 && (try? String(contentsOf: file, encoding: .utf8)) == "new", "replacement swaps metadata and file together")
    var wrote = false
    check(ledger.commit("a", entry(3, 4.5)) { wrote = true } == false && !wrote && ledger.current("a").entries[3]?.score == 5, "a worse queued crop never overwrites the file")
    check(ledger.current("b").entries.isEmpty && ledger.snapshot().keys.sorted() == ["a"], "other objects untouched")
    check(ledger.admitSharpness("a", 10) && ledger.admitSharpness("a", 10) && !ledger.admitSharpness("a", 1), "ledger sharpness history")
    check(bins.gain(bin: 8, score: 9) == nil && bins.gain(bin: 1, score: .nan) == nil, "invalid bin/score refused")
    check(bins.admitSharpness(10) && bins.admitSharpness(10) && bins.admitSharpness(10), "first crops admitted")
    check(!bins.admitSharpness(4), "below median x 0.5 rejected")
    check(bins.admitSharpness(6), "above median x 0.5 admitted")
    for _ in 0..<100 { _ = bins.admitSharpness(1) }
    check(bins.sharpness.count == RoomCropLimits.sharpnessHistory, "bounded sharpness history")

    // Live -> processed mapping with a rigid fit (RoomColorSampler.result path).
    func wall(_ id: String, _ x: Double, _ z: Double, _ yaw: Double) -> RoomWallSnapshot {
      RoomWallSnapshot(identifier: id, x: x, y: 1.3, z: z, yaw: yaw, width: 4, height: 2.6, depth: 0)
    }
    let liveWalls = [wall("a", 0, -2, 0), wall("b", 2, 0, .pi / 2), wall("c", 0, 2, 0), wall("d", -2, 0, .pi / 2)]
    let shift = 0.5 // processed = live shifted by +0.5 m along x, new identifiers
    let processedWalls = liveWalls.enumerated().map { wall("p\($0.offset)", $0.element.x + shift, $0.element.z, $0.element.yaw) }
    let liveSofa = object(uuid(20), at: SIMD3(1, 0.4, 0), size: SIMD3(2, 0.8, 0.9))
    let liveChair = object(uuid(21), "chair", at: SIMD3(-1, 0.4, 1), size: SIMD3(0.5, 0.8, 0.5))
    let processedSofa = object(uuid(30), at: SIMD3(1.5, 0.4, 0.05), size: SIMD3(2, 0.8, 0.9))
    let processedChairFar = object(uuid(31), "chair", at: SIMD3(1.5, 0.4, -1.5), size: SIMD3(0.5, 0.8, 0.5))
    let mapping = roomCropProcessedIds(live: [liveSofa, liveChair], processed: [processedSofa, processedChairFar], liveWalls: liveWalls, processedWalls: processedWalls)
    check(mapping == [uuid(20): uuid(30)], "fitted sofa maps, far chair is dropped: \(mapping)")
    let noFit = roomColorObjectMatches(live: [liveSofa], processed: [processedSofa], fit: nil)
    check(noFit.isEmpty, "without the fit the 0.5 m offset would not match")
    let sameId = roomCropProcessedIds(live: [liveChair], processed: [object(uuid(21), "chair", at: SIMD3(9, 0, 9), size: SIMD3(0.5, 0.8, 0.5))], liveWalls: [], processedWalls: [])
    check(sameId == [uuid(21): uuid(21)], "identical id maps first")

    // Region: padding, clipping, even 4:2:0 origin/size, 448 long side, box inside the region.
    let region = roomCropRegion(box: CGRect(x: 401, y: 301, width: 1000, height: 500), resolution: SIMD2(1920, 1440), planeWidth: 1920, planeHeight: 1440)!
    check(region.x % 2 == 0 && region.y % 2 == 0 && region.width % 2 == 0 && region.height % 2 == 0, "even region")
    check(region.x == 320 && region.width == 1162, "8 % padding each side (x \(region.x), w \(region.width))")
    check(max(region.targetWidth, region.targetHeight) <= 448 && region.targetWidth % 2 == 0 && region.targetHeight % 2 == 0, "448 long side")
    check(abs(region.boxInRegion.width - 1000 / 1162) < 0.01 && region.boxInRegion.minX > 0.06, "box inside the padded region")
    let clipped = roomCropRegion(box: CGRect(x: 1700, y: 1300, width: 200, height: 120), resolution: SIMD2(1920, 1440), planeWidth: 1920, planeHeight: 1440)!
    check(clipped.x + clipped.width <= 1920 && clipped.y + clipped.height <= 1440, "clipped to the plane")
    let small = roomCropRegion(box: CGRect(x: 100, y: 100, width: 200, height: 160), resolution: SIMD2(1920, 1440), planeWidth: 1920, planeHeight: 1440)!
    check(small.targetWidth == small.width && small.targetHeight == small.height, "never upscales")
    let halfPlane = roomCropRegion(box: CGRect(x: 400, y: 300, width: 800, height: 600), resolution: SIMD2(1920, 1440), planeWidth: 960, planeHeight: 720)!
    check(halfPlane.x == 168 && halfPlane.width == 464, "full-resolution box scaled to a smaller plane")

    // Rotation to upright with the DetectorGeometry convention.
    let w = 3, h = 2
    var pixels: [UInt8] = []
    for i in 0..<(w * h) { pixels += [UInt8(255), UInt8(i), UInt8(i * 10), UInt8(i * 20)] }
    for orientation in DetectorOrientation.allCases {
      let (transform, size) = roomCropUprightTransform(width: w, height: h, orientation: orientation)
      let rotated = roomCropRotate(pixels, width: w, height: h, orientation: orientation)
      check(rotated.width == Int(size.width) && rotated.height == Int(size.height), "rotated size \(orientation)")
      for sy in 0..<h { for sx in 0..<w {
        let p = CGPoint(x: CGFloat(sx) + 0.5, y: CGFloat(sy) + 0.5).applying(transform)
        let index = (Int(p.y) * rotated.width + Int(p.x)) * 4
        check(rotated.pixels[index + 1] == UInt8(sy * w + sx), "pixel (\(sx),\(sy)) lands at the transformed point, \(orientation)")
      } }
    }
    check(roomCropRotate(pixels, width: w, height: h, orientation: .portrait).width == h, "portrait swaps axes")
    let up = roomCropUprightRect(CGRect(x: 0.1, y: 0.2, width: 0.3, height: 0.4), orientation: .portrait)
    check(abs(up.minX - 0.4) < 1e-6 && abs(up.minY - 0.1) < 1e-6 && abs(up.width - 0.4) < 1e-6 && abs(up.height - 0.3) < 1e-6, "portrait boxInCrop \(up)")
    check(roomCropUprightRect(CGRect(x: 0.1, y: 0.2, width: 0.3, height: 0.4), orientation: .landscapeRight).equalTo(CGRect(x: 0.1, y: 0.2, width: 0.3, height: 0.4)), "landscapeRight is identity")

    // Sharpness: flat is 0, texture is positive.
    let flat = [UInt8](repeating: 120, count: 64 * 48)
    check(roomCropLaplacianVariance(flat, width: 64, height: 48) < 1e-6, "flat luma has no Laplacian variance")
    let checker = (0..<(64 * 48)).map { i in UInt8(((i % 64) / 4 + (i / 64) / 4) % 2 == 0 ? 30 : 220) }
    let blurred = (0..<(64 * 48)).map { i in UInt8(100 + (i % 64)) }
    check(roomCropLaplacianVariance(checker, width: 64, height: 48) > roomCropLaplacianVariance(blurred, width: 64, height: 48) * 100, "checkerboard is sharper than a ramp")

    // Synthetic full-range 4:2:0 frame with padded strides -> scaled planes -> ARGB -> upright JPEG.
    let fw = 1920, fh = 1440, ys = 1984, cs = 1984
    var yPlane = [UInt8](repeating: 0, count: ys * fh), uvPlane = [UInt8](repeating: 128, count: cs * fh / 2)
    for row in 0..<fh { for col in 0..<fw { yPlane[row * ys + col] = UInt8((col / 16 + row / 16) % 2 == 0 ? 60 : 200) } }
    for row in 0..<(fh / 2) { for col in 0..<(fw / 2) { uvPlane[row * cs + col * 2] = 128; uvPlane[row * cs + col * 2 + 1] = 200 } } // reddish
    let frameRegion = roomCropRegion(box: good.box, resolution: SIMD2(1920, 1440), planeWidth: fw, planeHeight: fh)!
    let planes = yPlane.withUnsafeBytes { y in uvPlane.withUnsafeBytes { uv in
      roomCropScalePlanes(region: frameRegion, y: y.baseAddress!, yStride: ys, uv: uv.baseAddress!, uvStride: cs)
    } }!
    check(planes.width == frameRegion.targetWidth && planes.luma.count == planes.width * planes.height && planes.chroma.count == planes.luma.count / 2, "scaled planes")
    check(planes.chroma[0] == 128 && planes.chroma[1] == 200, "CbCr order kept")
    let argb = roomCropARGB(planes)!
    check(argb[0] == 255 && argb[1] > argb[2] && argb[1] > argb[3], "reddish chroma converts to red-dominant ARGB")
    let upright = roomCropRotate(argb, width: planes.width, height: planes.height, orientation: .portrait)
    let jpeg = roomCropJPEG(upright.pixels, width: upright.width, height: upright.height)!
    let source = CGImageSourceCreateWithData(jpeg as CFData, nil)!
    let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as! [String: Any]
    check(props["PixelWidth"] as? Int == planes.height && props["PixelHeight"] as? Int == planes.width, "upright JPEG dimensions")
    check(jpeg.count < 200 * 1024, "crop JPEG well under the 200 KB upload limit (\(jpeg.count) B)")
    print("PASS: projector, gates, occlusion, azimuth bins, bin replacement, sharpness, mapping with fit, region, rotation, JPEG (\(jpeg.count) B)")

    // Host-side cost estimate of the consumer-queue path: 20 objects + 6 walls geometry/occlusion per frame,
    // and the crop path (region downscale + Laplacian) on a 1920 x 1440 frame. Device numbers come from the manifest.
    var roomObjects: [RoomColorObject] = []
    for i in 0..<20 {
      let angle = Float(i) / 20 * 2 * .pi
      roomObjects.append(object(uuid(100 + i), i % 3 == 0 ? "chair" : "sofa", at: SIMD3(2.5 * sin(angle), 0.4, -2.5 * cos(angle) - 0.5), size: SIMD3(0.9, 0.8, 0.7), yaw: angle))
    }
    let walls = (0..<6).map { RoomColorWallPlane(RoomWallSnapshot(identifier: "w\($0)", x: 4 * sin(Double($0)), y: 1.3, z: -4 * cos(Double($0)), yaw: Double($0), width: 5, height: 2.6, depth: 0)) }
    var frameTimes: [Double] = [], cropTimes: [Double] = []
    var benchBins: [String: RoomCropBins] = [:]
    for frame in 0..<400 {
      let yaw = Float(frame) * 0.05
      let cam = camera(translation(0, 1.2, 0, yaw: yaw))
      let start = CACurrentMediaTime()
      var best: (RoomCropGeometry, Float)?
      for o in roomObjects {
        guard case .success(let g) = roomCropGeometry(o, camera: cam) else { continue }
        let kept = benchBins[o.id] ?? RoomCropBins()
        guard let bound = kept.gain(bin: g.bin, score: roomCropScore(visibility: g.frameShare, shortSide: g.shortSide)), bound > (best?.1 ?? 0) else { continue }
        let share = roomCropVisibleShare(roomCropFacePoints(o, camera: cam.position)) {
          roomColorOccluded($0, camera: cam.position, ownObject: o.id, skipObjects: false, objects: roomObjects, walls: walls)
        }
        guard share >= 0.7, let gain = kept.gain(bin: g.bin, score: roomCropScore(visibility: g.frameShare * share, shortSide: g.shortSide)), gain > (best?.1 ?? 0) else { continue }
        best = (g, gain)
      }
      frameTimes.append((CACurrentMediaTime() - start) * 1000)
      if let (g, _) = best {
        let cropStart = CACurrentMediaTime()
        let r = roomCropRegion(box: g.box, resolution: cam.resolution, planeWidth: fw, planeHeight: fh)!
        let p = yPlane.withUnsafeBytes { y in uvPlane.withUnsafeBytes { uv in roomCropScalePlanes(region: r, y: y.baseAddress!, yStride: ys, uv: uv.baseAddress!, uvStride: cs) } }!
        let s = roomCropLaplacianVariance(p.luma, width: p.width, height: p.height)
        var kept = benchBins[g.objectId] ?? RoomCropBins()
        if kept.admitSharpness(s) { kept.keep(RoomCropEntry(bin: g.bin, score: g.frameShare, sharpness: s, visibility: 1, distance: g.distance, boxInCrop: r.boxInRegion, frameTime: 0, ambientColorTemperature: nil)) }
        benchBins[g.objectId] = kept
        cropTimes.append((CACurrentMediaTime() - cropStart) * 1000)
      }
    }
    func fmt(_ v: Double?) -> String { v.map { String(format: "%.2f", $0) } ?? "n/a" }
    print("COST host (M-series, this build): selection p50=\(fmt(detectorPercentile(frameTimes, 0.5))) p95=\(fmt(detectorPercentile(frameTimes, 0.95))) ms; crop path n=\(cropTimes.count) p50=\(fmt(detectorPercentile(cropTimes, 0.5))) p95=\(fmt(detectorPercentile(cropTimes, 0.95))) ms")
  }
}
