import Accelerate
import CoreGraphics
import Foundation
import ImageIO
import simd

// M9-1b1 live-crop maths. Pure (no RoomPlan/ARKit/UIKit) so the host-side runner tests it.
// Only geometry, numbers and our own downscaled crop buffers; never the camera sample.

/// RoomPlan categories whose capture key has a non-null catalogue slug
/// (`catalogCategoryForCaptureKey(toCaptureKey(category))`, packages/scene-schema/src/taxonomy/catalog.ts).
/// sink, fireplace, stairs and unknown have none. Parity is checked by objectCropBoundaries.test.ts.
let roomCropEligibleCategories: Set<String> = [
  "bathtub", "bed", "chair", "dishwasher", "oven", "refrigerator", "sofa", "storage", "stove", "table",
  "television", "toilet", "washerdryer",
]

enum RoomCropLimits {
  static let bins = 8
  static let margin: Float = 0.03
  static let minFrameShare: Float = 0.85
  static let minDistance: Float = 0.5
  static let maxDistance: Float = 4.0
  static let minShortSide: Float = 160
  static let maxImageShare: Float = 0.85
  static let minVisibleShare: Float = 0.7
  static let padding: Float = 0.08
  static let longSide = 448
  static let maxPending = 4
  static let sharpnessFactor: Float = 0.5
  static let sharpnessHistory = 32
  static let jpegQuality: CGFloat = 0.85
  static let costSamples = 4096
}

enum RoomCropRejection: String, CaseIterable, Error {
  case thermal, tracking, pixelFormat, behind, distance, outside, frameShare, small, large, occluded, bin, sharpness, pending, region
}

/// Camera pose and full-resolution intrinsics of one frame (numbers only).
struct RoomCropCamera {
  let transform: simd_float4x4
  let inverse: simd_float4x4
  let intrinsics: simd_float3x3
  let resolution: SIMD2<Float>
  init(transform: simd_float4x4, intrinsics: simd_float3x3, resolution: SIMD2<Float>) {
    self.transform = transform; inverse = transform.inverse; self.intrinsics = intrinsics; self.resolution = resolution
  }
  var position: SIMD3<Float> { SIMD3(transform.columns.3.x, transform.columns.3.y, transform.columns.3.z) }
}

/// The 8 box corners in object-local order (x, y, z signs).
func roomCropCorners(_ object: RoomColorObject) -> [SIMD3<Float>] {
  var corners: [SIMD3<Float>] = []
  for sx in [Float(-1), 1] { for sy in [Float(-1), 1] { for sz in [Float(-1), 1] {
    let world = object.transform * SIMD4(sx * object.size.x / 2, sy * object.size.y / 2, sz * object.size.z / 2, 1)
    corners.append(SIMD3(world.x, world.y, world.z))
  } } }
  return corners
}

/// Same pinhole maths as `roomColorProject`, in full-resolution pixels, but with no 5-95 % clipping:
/// a corner is nil only when it is not in front of the camera (z >= 0) or non-finite.
func roomCropProjectCorners(_ object: RoomColorObject, camera: RoomCropCamera) -> [SIMD2<Float>?] {
  roomCropCorners(object).map { corner in
    let p = camera.inverse * SIMD4(corner, 1)
    guard p.z < 0 else { return nil }
    let u = camera.intrinsics.columns.2.x + camera.intrinsics.columns.0.x * p.x / -p.z
    let v = camera.intrinsics.columns.2.y - camera.intrinsics.columns.1.y * p.y / -p.z
    return u.isFinite && v.isFinite ? SIMD2(u, v) : nil
  }
}

/// Camera azimuth around the object in its own XZ frame, 8 bins of 45 degrees.
func roomCropAzimuthBin(_ object: RoomColorObject, camera: SIMD3<Float>) -> Int {
  let local = object.inverse * SIMD4(camera, 1)
  var angle = atan2(Double(local.x), Double(local.z))
  if angle < 0 { angle += 2 * Double.pi }
  guard angle.isFinite else { return 0 }
  return min(RoomCropLimits.bins - 1, max(0, Int(angle / (2 * Double.pi / Double(RoomCropLimits.bins)))))
}

struct RoomCropGeometry {
  let objectId: String
  /// Unclipped bounding rectangle of the projected corners, full-resolution pixels.
  let box: CGRect
  /// `box` clipped to the image inset by the 3 % margin.
  let clipped: CGRect
  /// Share of the projected box inside the inset image.
  let frameShare: Float
  let distance: Float
  let shortSide: Float
  let bin: Int
}

/// Cheap gates in order: corners in front, distance, inside the inset image, frame share, short side, image share.
/// Occlusion is a separate, costlier step (`roomCropVisibleShare`).
/// `minShortSide` is 160 px for MATCH; the M9-1f surface lane passes 96.
func roomCropGeometry(_ object: RoomColorObject, camera: RoomCropCamera, minShortSide: Float = RoomCropLimits.minShortSide) -> Result<RoomCropGeometry, RoomCropRejection> {
  let projected = roomCropProjectCorners(object, camera: camera)
  let corners = projected.compactMap { $0 }
  guard corners.count == 8 else { return .failure(.behind) }
  let distance = simd_distance(camera.position, object.centre)
  guard distance.isFinite, distance >= RoomCropLimits.minDistance, distance <= RoomCropLimits.maxDistance else { return .failure(.distance) }
  let w = camera.resolution.x, h = camera.resolution.y
  guard w > 0, h > 0 else { return .failure(.outside) }
  let xs = corners.map(\.x), ys = corners.map(\.y)
  let box = CGRect(x: CGFloat(xs.min()!), y: CGFloat(ys.min()!), width: CGFloat(xs.max()! - xs.min()!), height: CGFloat(ys.max()! - ys.min()!))
  let inset = CGRect(x: CGFloat(w * RoomCropLimits.margin), y: CGFloat(h * RoomCropLimits.margin),
    width: CGFloat(w * (1 - 2 * RoomCropLimits.margin)), height: CGFloat(h * (1 - 2 * RoomCropLimits.margin)))
  let clipped = box.intersection(inset)
  guard !clipped.isNull, clipped.width > 0, clipped.height > 0, box.width > 0, box.height > 0 else { return .failure(.outside) }
  let frameShare = Float((clipped.width * clipped.height) / (box.width * box.height))
  guard frameShare >= RoomCropLimits.minFrameShare else { return .failure(.frameShare) }
  let shortSide = Float(min(clipped.width, clipped.height))
  guard shortSide >= minShortSide else { return .failure(.small) }
  guard Float(clipped.width * clipped.height) <= RoomCropLimits.maxImageShare * w * h else { return .failure(.large) }
  return .success(RoomCropGeometry(objectId: object.id, box: box, clipped: clipped, frameShare: frameShare, distance: distance,
    shortSide: shortSide, bin: roomCropAzimuthBin(object, camera: camera.position)))
}

/// 3 x 3 points on every face that faces the camera, 1 cm outside the face.
func roomCropFacePoints(_ object: RoomColorObject, camera: SIMD3<Float>) -> [SIMD3<Float>] {
  var points: [SIMD3<Float>] = []
  for axis in 0..<3 {
    for sign in [Float(-1), 1] {
      let a = (axis + 1) % 3, b = (axis + 2) % 3
      var n = SIMD4<Float>.zero; n[axis] = sign
      let wn = object.transform * n
      let normal = SIMD3(wn.x, wn.y, wn.z)
      var c = SIMD4<Float>(0, 0, 0, 1); c[axis] = sign * object.size[axis] / 2
      let wc = object.transform * c
      guard simd_dot(camera - SIMD3(wc.x, wc.y, wc.z), normal) > 0 else { continue }
      for i in -1...1 { for j in -1...1 {
        var p = SIMD4<Float>(0, 0, 0, 1)
        p[axis] = sign * (object.size[axis] / 2 + 0.01)
        p[a] = Float(i) * object.size[a] / 3; p[b] = Float(j) * object.size[b] / 3
        let world = object.transform * p
        points.append(SIMD3(world.x, world.y, world.z))
      } }
    }
  }
  return points
}

/// Share of face points not occluded; the caller passes `roomColorOccluded` against the other live objects and walls.
func roomCropVisibleShare(_ points: [SIMD3<Float>], occluded: (SIMD3<Float>) -> Bool) -> Float {
  guard !points.isEmpty else { return 0 }
  return Float(points.filter { !occluded($0) }.count) / Float(points.count)
}

/// visibility (frame share x unoccluded share) x log(short side in px).
func roomCropScore(visibility: Float, shortSide: Float) -> Float {
  guard visibility.isFinite, shortSide.isFinite, shortSide > 1 else { return 0 }
  return visibility * log(shortSide)
}

func roomCropMedian(_ values: [Float]) -> Float? {
  guard !values.isEmpty else { return nil }
  let sorted = values.sorted()
  return (sorted[(sorted.count - 1) / 2] + sorted[sorted.count / 2]) / 2
}

struct RoomCropEntry {
  let bin: Int
  let score: Float
  let sharpness: Float
  let visibility: Float
  let distance: Float
  /// Projected box inside the upright crop, normalised (x, y, width, height).
  let boxInCrop: CGRect
  let frameTime: Double
  let ambientColorTemperature: Float?
  /// M9-1f surface lane only: a 96-159 px crop is a thumbnail, never a matcher input and never uploaded.
  var thumbOnly = false
  var json: [String: Any] {
    func r(_ v: Double) -> Double { (v * 1000).rounded() / 1000 }
    var row: [String: Any] = ["azimuthBin": bin, "score": r(Double(score)), "sharpness": r(Double(sharpness)), "visibility": r(Double(visibility)),
      "cameraDistance": r(Double(distance)), "frameTime": frameTime,
      "boxInCrop": [boxInCrop.minX, boxInCrop.minY, boxInCrop.width, boxInCrop.height].map { r(Double($0)) },
      "ambientColorTemperature": ambientColorTemperature.map { Double($0) } as Any? ?? NSNull()]
    if thumbOnly { row["thumbOnly"] = true }
    return row
  }
}

/// At most one crop per azimuth bin per object; a better score replaces the bin's kept crop.
struct RoomCropBins {
  private(set) var entries: [Int: RoomCropEntry] = [:]
  private(set) var sharpness: [Float] = []
  /// Improvement over the bin's kept crop (the whole score for an empty bin), or nil if it does not beat it.
  func gain(bin: Int, score: Float) -> Float? {
    guard score.isFinite, score > 0, (0..<RoomCropLimits.bins).contains(bin) else { return nil }
    guard let kept = entries[bin] else { return score }
    return score > kept.score ? score - kept.score : nil
  }
  /// Rejects a crop below the object's running median sharpness x 0.5; every measurement joins the history.
  mutating func admitSharpness(_ value: Float) -> Bool {
    guard value.isFinite else { return false }
    let median = roomCropMedian(sharpness)
    sharpness.append(value)
    if sharpness.count > RoomCropLimits.sharpnessHistory { sharpness.removeFirst(sharpness.count - RoomCropLimits.sharpnessHistory) }
    return median.map { value >= $0 * RoomCropLimits.sharpnessFactor } ?? true
  }
  mutating func keep(_ entry: RoomCropEntry) { entries[entry.bin] = entry }
  var sorted: [RoomCropEntry] { entries.values.sorted { $0.bin < $1.bin } }
}

/// Lock-guarded per-object bins shared by the tap queue (reads, sharpness history) and the serial encoder queue (the only
/// writer of entries). An entry joins the bins only after its JPEG was written, so metadata and file never disagree.
final class RoomCropLedger: @unchecked Sendable {
  private let lock = NSLock()
  private var bins: [String: RoomCropBins] = [:]

  func current(_ id: String) -> RoomCropBins { lock.lock(); defer { lock.unlock() }; return bins[id] ?? RoomCropBins() }
  func admitSharpness(_ id: String, _ value: Float) -> Bool {
    lock.lock(); defer { lock.unlock() }
    var kept = bins[id] ?? RoomCropBins()
    let admitted = kept.admitSharpness(value)
    bins[id] = kept
    return admitted
  }
  /// Runs `write` (atomic file replace) and only then records `entry`. A failed write, or an entry that no longer beats the
  /// bin's committed crop, leaves the previous entry untouched. Call from the single encoder queue.
  @discardableResult
  func commit(_ id: String, _ entry: RoomCropEntry, write: () throws -> Void) -> Bool {
    lock.lock(); let beats = (bins[id] ?? RoomCropBins()).gain(bin: entry.bin, score: entry.score) != nil; lock.unlock()
    guard beats else { return false }
    do { try write() } catch { return false }
    lock.lock(); defer { lock.unlock() }
    var kept = bins[id] ?? RoomCropBins()
    kept.keep(entry)
    bins[id] = kept
    return true
  }
  func snapshot() -> [String: RoomCropBins] { lock.lock(); defer { lock.unlock() }; return bins }
}

/// Live -> processed object ids exactly as `RoomColorSampler.result`: wall match, rigid fit, object match.
func roomCropProcessedIds(live: [RoomColorObject], processed: [RoomColorObject], liveWalls: [RoomWallSnapshot],
                          processedWalls: [RoomWallSnapshot]) -> [String: String] {
  roomCropLiveToProcessed(live: live, processed: processed, liveWalls: liveWalls, processedWalls: processedWalls).ids
}
/// The same mapping plus the rigid fit it used (nil without one), so GEN poses can move into the processed frame.
func roomCropLiveToProcessed(live: [RoomColorObject], processed: [RoomColorObject], liveWalls: [RoomWallSnapshot],
                             processedWalls: [RoomWallSnapshot]) -> (ids: [String: String], fit: RoomRigidFit?) {
  let fit = fitRoomWalls(matchRoomWalls(live: liveWalls, processed: processedWalls))
  return (roomColorObjectMatches(live: live, processed: processed, fit: fit), fit)
}

/// Rotation from sensor pixels to upright pixels (no scale), same convention as `DetectorGeometry`.
func roomCropUprightTransform(width: Int, height: Int, orientation: DetectorOrientation) -> (transform: CGAffineTransform, size: CGSize) {
  let g = DetectorGeometry(width: max(1, width), height: max(1, height), orientation: orientation)
  let transform = g.transform.concatenating(CGAffineTransform(scaleX: 1 / g.scale, y: 1 / g.scale))
  let swaps = g.swapsAxes
  return (transform, CGSize(width: swaps ? height : width, height: swaps ? width : height))
}

/// The luma-plane region to crop (even origin and size), the downscaled sensor-orientation size and the box inside it.
struct RoomCropRegion: Equatable {
  let x: Int
  let y: Int
  let width: Int
  let height: Int
  let targetWidth: Int
  let targetHeight: Int
  /// Projected box inside the region, normalised, sensor orientation.
  let boxInRegion: CGRect
}

/// `box` is in full-resolution pixels; the region is padded by 8 % per side, clipped to the plane and evened for 4:2:0.
/// `topExtra` (GEN crops) grows the region by that share of the box extent towards the upright top, `up` being the sensor-pixel
/// step that points there (`roomCropUpDirection`).
func roomCropRegion(box: CGRect, resolution: SIMD2<Float>, planeWidth: Int, planeHeight: Int,
                    padding: Float = RoomCropLimits.padding, longSide: Int = RoomCropLimits.longSide,
                    topExtra: Float = 0, up: SIMD2<Int> = SIMD2(0, -1)) -> RoomCropRegion? {
  guard resolution.x > 0, resolution.y > 0, planeWidth >= 4, planeHeight >= 4, box.width > 0, box.height > 0, longSide >= 2 else { return nil }
  let sx = CGFloat(planeWidth) / CGFloat(resolution.x), sy = CGFloat(planeHeight) / CGFloat(resolution.y)
  let plane = CGRect(x: box.minX * sx, y: box.minY * sy, width: box.width * sx, height: box.height * sy)
  var grown = plane.insetBy(dx: -plane.width * CGFloat(padding), dy: -plane.height * CGFloat(padding))
  if topExtra > 0 {
    let dx = plane.width * CGFloat(topExtra), dy = plane.height * CGFloat(topExtra)
    switch (up.x, up.y) {
    case (0, -1): grown = CGRect(x: grown.minX, y: grown.minY - dy, width: grown.width, height: grown.height + dy)
    case (0, 1): grown = CGRect(x: grown.minX, y: grown.minY, width: grown.width, height: grown.height + dy)
    case (-1, 0): grown = CGRect(x: grown.minX - dx, y: grown.minY, width: grown.width + dx, height: grown.height)
    case (1, 0): grown = CGRect(x: grown.minX, y: grown.minY, width: grown.width + dx, height: grown.height)
    default: break
    }
  }
  let padded = grown.intersection(CGRect(x: 0, y: 0, width: planeWidth, height: planeHeight))
  guard !padded.isNull else { return nil }
  let x0 = Int(floor(padded.minX / 2)) * 2, y0 = Int(floor(padded.minY / 2)) * 2
  let x1 = min(planeWidth / 2 * 2, Int(ceil(padded.maxX / 2)) * 2), y1 = min(planeHeight / 2 * 2, Int(ceil(padded.maxY / 2)) * 2)
  let w = x1 - x0, h = y1 - y0
  guard w >= 4, h >= 4 else { return nil }
  let scale = min(1, Double(longSide) / Double(max(w, h)))
  let tw = max(2, Int(Double(w) * scale) / 2 * 2), th = max(2, Int(Double(h) * scale) / 2 * 2)
  let inside = plane.intersection(CGRect(x: x0, y: y0, width: w, height: h))
  guard !inside.isNull else { return nil }
  let boxIn = CGRect(x: (inside.minX - CGFloat(x0)) / CGFloat(w), y: (inside.minY - CGFloat(y0)) / CGFloat(h),
    width: inside.width / CGFloat(w), height: inside.height / CGFloat(h))
  return RoomCropRegion(x: x0, y: y0, width: w, height: h, targetWidth: tw, targetHeight: th, boxInRegion: boxIn)
}

/// A normalised sensor-orientation rectangle in upright normalised coordinates.
func roomCropUprightRect(_ rect: CGRect, orientation: DetectorOrientation) -> CGRect {
  let (transform, size) = roomCropUprightTransform(width: 1000, height: 1000, orientation: orientation)
  let pixels = CGRect(x: rect.minX * 1000, y: rect.minY * 1000, width: rect.width * 1000, height: rect.height * 1000).applying(transform)
  return CGRect(x: pixels.minX / size.width, y: pixels.minY / size.height, width: pixels.width / size.width, height: pixels.height / size.height)
}

/// Downscaled Y (planar) and CbCr (interleaved, half size) of one region; our own buffers, no camera reference.
struct RoomCropPlanes {
  let width: Int
  let height: Int
  let luma: [UInt8]
  let chroma: [UInt8]
}

/// Called only while the caller holds the read-only pixel-buffer lock. vImage scaling, no RGB conversion.
func roomCropScalePlanes(region: RoomCropRegion, y: UnsafeRawPointer, yStride: Int, uv: UnsafeRawPointer, uvStride: Int) -> RoomCropPlanes? {
  let tw = region.targetWidth, th = region.targetHeight
  guard tw >= 2, th >= 2, tw % 2 == 0, th % 2 == 0, region.x % 2 == 0, region.y % 2 == 0 else { return nil }
  var luma = [UInt8](repeating: 0, count: tw * th)
  var chroma = [UInt8](repeating: 128, count: tw * th / 2)
  let ok = luma.withUnsafeMutableBytes { lumaBytes -> Bool in
    chroma.withUnsafeMutableBytes { chromaBytes -> Bool in
      var srcY = vImage_Buffer(data: UnsafeMutableRawPointer(mutating: y + region.y * yStride + region.x),
        height: vImagePixelCount(region.height), width: vImagePixelCount(region.width), rowBytes: yStride)
      var dstY = vImage_Buffer(data: lumaBytes.baseAddress, height: vImagePixelCount(th), width: vImagePixelCount(tw), rowBytes: tw)
      var srcC = vImage_Buffer(data: UnsafeMutableRawPointer(mutating: uv + (region.y / 2) * uvStride + region.x),
        height: vImagePixelCount(region.height / 2), width: vImagePixelCount(region.width / 2), rowBytes: uvStride)
      var dstC = vImage_Buffer(data: chromaBytes.baseAddress, height: vImagePixelCount(th / 2), width: vImagePixelCount(tw / 2), rowBytes: tw)
      return vImageScale_Planar8(&srcY, &dstY, nil, vImage_Flags(kvImageNoFlags)) == kvImageNoError
        && vImageScale_CbCr8(&srcC, &dstC, nil, vImage_Flags(kvImageNoFlags)) == kvImageNoError
    }
  }
  return ok ? RoomCropPlanes(width: tw, height: th, luma: luma, chroma: chroma) : nil
}

/// Variance of the 4-neighbour Laplacian on the luma plane (edge-extended).
func roomCropLaplacianVariance(_ luma: [UInt8], width: Int, height: Int) -> Float {
  guard width >= 3, height >= 3, luma.count >= width * height else { return 0 }
  var input = [Float](repeating: 0, count: width * height)
  var output = [Float](repeating: 0, count: width * height)
  let kernel: [Float] = [0, 1, 0, 1, -4, 1, 0, 1, 0]
  let ok = luma.withUnsafeBytes { src -> Bool in
    input.withUnsafeMutableBytes { mid -> Bool in
      output.withUnsafeMutableBytes { dst -> Bool in
        var s = vImage_Buffer(data: UnsafeMutableRawPointer(mutating: src.baseAddress!), height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: width)
        var m = vImage_Buffer(data: mid.baseAddress, height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: width * 4)
        var d = vImage_Buffer(data: dst.baseAddress, height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: width * 4)
        guard vImageConvert_Planar8toPlanarF(&s, &m, 255, 0, vImage_Flags(kvImageNoFlags)) == kvImageNoError else { return false }
        return vImageConvolve_PlanarF(&m, &d, nil, 0, 0, kernel, 3, 3, 0, vImage_Flags(kvImageEdgeExtend)) == kvImageNoError
      }
    }
  }
  guard ok else { return 0 }
  var mean: Float = 0, meanSquare: Float = 0
  vDSP_meanv(output, 1, &mean, vDSP_Length(output.count))
  vDSP_measqv(output, 1, &meanSquare, vDSP_Length(output.count))
  return max(0, meanSquare - mean * mean)
}

private let roomCropConversion: vImage_YpCbCrToARGB? = {
  // ARKit captured images are full-range BT.601 bi-planar 4:2:0.
  var range = vImage_YpCbCrPixelRange(Yp_bias: 0, CbCr_bias: 128, YpRangeMax: 255, CbCrRangeMax: 255, YpMax: 255, YpMin: 1, CbCrMax: 255, CbCrMin: 0)
  var info = vImage_YpCbCrToARGB()
  let error = vImageConvert_YpCbCrToARGB_GenerateConversion(kvImage_YpCbCrToARGBMatrix_ITU_R_601_4, &range, &info,
    kvImage420Yp8_CbCr8, kvImageARGB8888, vImage_Flags(kvImageNoFlags))
  return error == kvImageNoError ? info : nil
}()

/// ARGB8888 (alpha 255) of the downscaled planes, sensor orientation. Runs on the crop encoder queue.
func roomCropARGB(_ planes: RoomCropPlanes) -> [UInt8]? {
  guard var info = roomCropConversion, planes.width % 2 == 0, planes.height % 2 == 0,
    planes.luma.count >= planes.width * planes.height, planes.chroma.count >= planes.width * planes.height / 2 else { return nil }
  var argb = [UInt8](repeating: 0, count: planes.width * planes.height * 4)
  let ok = planes.luma.withUnsafeBytes { yBytes -> Bool in
    planes.chroma.withUnsafeBytes { cBytes -> Bool in
      argb.withUnsafeMutableBytes { out -> Bool in
        var y = vImage_Buffer(data: UnsafeMutableRawPointer(mutating: yBytes.baseAddress!), height: vImagePixelCount(planes.height), width: vImagePixelCount(planes.width), rowBytes: planes.width)
        var c = vImage_Buffer(data: UnsafeMutableRawPointer(mutating: cBytes.baseAddress!), height: vImagePixelCount(planes.height / 2), width: vImagePixelCount(planes.width / 2), rowBytes: planes.width)
        var d = vImage_Buffer(data: out.baseAddress, height: vImagePixelCount(planes.height), width: vImagePixelCount(planes.width), rowBytes: planes.width * 4)
        return vImageConvert_420Yp8_CbCr8ToARGB8888(&y, &c, &d, &info, nil, 255, vImage_Flags(kvImageNoFlags)) == kvImageNoError
      }
    }
  }
  return ok ? argb : nil
}

/// Rotates 32-bit pixels from sensor orientation to upright with the `DetectorGeometry` convention.
func roomCropRotate(_ pixels: [UInt8], width: Int, height: Int, orientation: DetectorOrientation) -> (pixels: [UInt8], width: Int, height: Int) {
  guard width > 0, height > 0, pixels.count >= width * height * 4 else { return ([], 0, 0) }
  if orientation == .landscapeRight { return (pixels, width, height) }
  let (transform, size) = roomCropUprightTransform(width: width, height: height, orientation: orientation)
  let ow = Int(size.width.rounded()), oh = Int(size.height.rounded())
  let inverse = transform.inverted()
  var out = [UInt8](repeating: 0, count: ow * oh * 4)
  pixels.withUnsafeBytes { srcBytes in
    out.withUnsafeMutableBytes { dstBytes in
      let src = srcBytes.bindMemory(to: UInt32.self), dst = dstBytes.bindMemory(to: UInt32.self)
      for oy in 0..<oh { for ox in 0..<ow {
        let p = CGPoint(x: CGFloat(ox) + 0.5, y: CGFloat(oy) + 0.5).applying(inverse)
        let sx = min(width - 1, max(0, Int(floor(p.x)))), sy = min(height - 1, max(0, Int(floor(p.y))))
        dst[oy * ow + ox] = src[sy * width + sx]
      } }
    }
  }
  return (out, ow, oh)
}

/// Baseline JPEG of ARGB8888 pixels (sRGB, no metadata beyond ImageIO defaults).
func roomCropJPEG(_ argb: [UInt8], width: Int, height: Int, quality: CGFloat = RoomCropLimits.jpegQuality) -> Data? {
  guard width > 0, height > 0, argb.count >= width * height * 4,
    let space = CGColorSpace(name: CGColorSpace.sRGB),
    let provider = CGDataProvider(data: Data(argb) as CFData),
    let image = CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4, space: space,
      bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Big.rawValue),
      provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent) else { return nil }
  let data = NSMutableData()
  guard let destination = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil) else { return nil }
  CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
  return CGImageDestinationFinalize(destination) ? data as Data : nil
}

/// Bounded per-frame consumer-queue cost samples (ms) for the p50/p95 budget check.
struct RoomCropCostLog {
  private(set) var samples: [Double] = []
  private(set) var count = 0
  private var random: UInt64 = 0x6372_6f70
  mutating func add(_ ms: Double) {
    guard ms.isFinite else { return }
    count += 1
    if samples.count < RoomCropLimits.costSamples { samples.append(ms); return }
    random = random &* 6364136223846793005 &+ 1
    let index = Int(random % UInt64(count))
    if index < RoomCropLimits.costSamples { samples[index] = ms }
  }
  var json: [String: Any] {
    ["frames": count, "p50": detectorPercentile(samples, 0.5) as Any? ?? NSNull(), "p95": detectorPercentile(samples, 0.95) as Any? ?? NSNull(),
     "max": samples.max() as Any? ?? NSNull()]
  }
}
