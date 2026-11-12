#if DEBUG
import Foundation
import simd

// LV-0b (docs/tasks/mobile/LV-0b-feasibility-probe.md): pure math for the level-geometry feasibility probe.
// Foundation + simd only. CON-12: every output is a 1-D histogram of world Y or a cm value; no vertex, face,
// normal, x/z coordinate, depth value or pixel leaves these types.

let levelBinSize = 0.02
let levelMaxBins = 60
/// Provisional 15 degree thresholds (spec §3 and §3b).
let levelHorizontalCos = cos(15.0 * Double.pi / 180)
let levelVerticalSin = sin(15.0 * Double.pi / 180)

struct LevelBin: Equatable {
  /// Bin centre (world Y, m) for histograms; centimetres for the relative level lists.
  let y: Double
  let weight: Double
}

/// 2 cm bins of world Y with an additive weight (face area in m2, or a point count).
struct LevelHistogram {
  private(set) var bins: [Int: Double] = [:]

  mutating func add(y: Double, weight: Double) {
    guard y.isFinite, abs(y) <= 100, weight.isFinite, weight > 0 else { return }
    bins[Int((y / levelBinSize).rounded(.down)), default: 0] += weight
  }

  mutating func merge(_ other: LevelHistogram) {
    for (key, value) in other.bins { bins[key, default: 0] += value }
  }

  /// Bins with weight >= minWeight, at most `cap` of them (the heaviest), sorted by Y.
  func pruned(minWeight: Double, cap: Int = levelMaxBins) -> [LevelBin] {
    var kept = bins.filter { $0.value >= minWeight }.map { (key: $0.key, weight: $0.value) }
    if kept.count > cap {
      kept.sort { $0.weight != $1.weight ? $0.weight > $1.weight : $0.key < $1.key }
      kept = Array(kept.prefix(cap))
    }
    return kept.sorted { $0.key < $1.key }
      .map { LevelBin(y: (Double($0.key) + 0.5) * levelBinSize, weight: $0.weight) }
  }
}

private func levelCm(_ meters: Double) -> Double { (meters * 1000).rounded() / 10 }

/// Per processed floor: the heaviest bin within +-10 cm of its Y, as (binY - floorY) in cm. Floors without one are skipped.
func levelFloorDeltaCm(bins: [LevelBin], floorYs: [Double]) -> [Double] {
  floorYs.compactMap { floorY in
    let near = bins.filter { abs($0.y - floorY) <= 0.10 }
    guard let best = near.max(by: { $0.weight != $1.weight ? $0.weight < $1.weight : $0.y > $1.y }) else { return nil }
    return levelCm(best.y - floorY)
  }
}

/// Up bins relative to the lowest processed floor (the lowest bin when no floor is known), cm.
func levelUpLevelsCm(bins: [LevelBin], floorYs: [Double]) -> [LevelBin] {
  guard let reference = floorYs.min() ?? bins.map({ $0.y }).min() else { return [] }
  return bins.map { LevelBin(y: levelCm($0.y - reference), weight: $0.weight) }
}

/// Down bins relative to the highest substantial one (the main ceiling), cm: a 20 cm ceiling step reads about -20.
func levelDownLevelsCm(bins: [LevelBin]) -> [LevelBin] {
  guard let reference = bins.map({ $0.y }).max() else { return [] }
  return bins.map { LevelBin(y: levelCm($0.y - reference), weight: $0.weight) }
}

/// Nearest-rank percentile of an ascending list.
func levelPercentile(_ sorted: [Double], _ p: Double) -> Double {
  guard !sorted.isEmpty else { return 0 }
  let rank = Int((p * Double(sorted.count)).rounded(.up))
  return sorted[min(sorted.count - 1, max(0, rank - 1))]
}

func levelDurationStats(_ values: [Double]) -> (p50: Double, p95: Double, max: Double) {
  let sorted = values.filter { $0.isFinite }.sorted()
  return (levelPercentile(sorted, 0.5), levelPercentile(sorted, 0.95), sorted.last ?? 0)
}

/// Copies `height` rows of `width` elements out of a buffer whose rows are `bytesPerRow` apart (padded rows).
func levelCopyPaddedRows<T>(base: UnsafeRawPointer, width: Int, height: Int, bytesPerRow: Int, as type: T.Type) -> [T] {
  let rowBytes = width * MemoryLayout<T>.stride
  guard width > 0, height > 0, bytesPerRow >= rowBytes else { return [] }
  return [T](unsafeUninitializedCapacity: width * height) { buffer, count in
    let out = UnsafeMutableRawPointer(buffer.baseAddress!)
    for row in 0..<height {
      (out + row * rowBytes).copyMemory(from: base + row * bytesPerRow, byteCount: rowBytes)
    }
    count = width * height
  }
}

// MARK: - Mesh (channel A / A')

/// One mesh anchor copied into plain Data (offset 0). The copy is dropped right after `reduce`.
struct MeshAnchorCopy: @unchecked Sendable {
  let vertexData: Data
  let vertexStride: Int
  let vertexCount: Int
  let faceData: Data
  let bytesPerIndex: Int
  let faceCount: Int
  let classificationData: Data?
  let classificationStride: Int
  let transform: simd_float4x4
}

struct MeshAccumulator {
  var anchors = 0, faces = 0, vertices = 0, bytes = 0
  var classificationAvailable = false
  var classes = [Int](repeating: 0, count: 8)
  var upFaces = 0, downFaces = 0, verticalFaces = 0
  var up = LevelHistogram()
  var down = LevelHistogram()

  mutating func reduce(_ anchor: MeshAnchorCopy) {
    anchors += 1
    faces += anchor.faceCount
    vertices += anchor.vertexCount
    bytes += anchor.vertexData.count + anchor.faceData.count + (anchor.classificationData?.count ?? 0)
    let stride = anchor.vertexStride, indexBytes = anchor.bytesPerIndex
    guard stride >= 12, indexBytes == 2 || indexBytes == 4 else { return }
    let hasClasses = (anchor.classificationData?.count ?? 0) >= anchor.faceCount * max(1, anchor.classificationStride)
      && anchor.classificationStride >= 1
    if hasClasses { classificationAvailable = true }
    let t = anchor.transform
    anchor.vertexData.withUnsafeBytes { vertexBytes in
      anchor.faceData.withUnsafeBytes { faceBytes in
        func world(_ index: Int) -> SIMD3<Double>? {
          guard index >= 0, index < anchor.vertexCount, (index + 1) * stride <= vertexBytes.count else { return nil }
          let o = index * stride
          let p = SIMD4<Float>(vertexBytes.loadUnaligned(fromByteOffset: o, as: Float.self),
                               vertexBytes.loadUnaligned(fromByteOffset: o + 4, as: Float.self),
                               vertexBytes.loadUnaligned(fromByteOffset: o + 8, as: Float.self), 1)
          let w = t * p
          guard w.x.isFinite, w.y.isFinite, w.z.isFinite else { return nil }
          return SIMD3<Double>(Double(w.x), Double(w.y), Double(w.z))
        }
        func index(_ i: Int) -> Int? {
          let o = i * indexBytes
          guard o + indexBytes <= faceBytes.count else { return nil }
          return indexBytes == 4 ? Int(faceBytes.loadUnaligned(fromByteOffset: o, as: UInt32.self))
            : Int(faceBytes.loadUnaligned(fromByteOffset: o, as: UInt16.self))
        }
        for face in 0..<anchor.faceCount {
          if hasClasses, let data = anchor.classificationData {
            let raw = Int(data[data.startIndex + face * anchor.classificationStride])
            if raw < classes.count { classes[raw] += 1 }
          }
          guard let i0 = index(face * 3), let i1 = index(face * 3 + 1), let i2 = index(face * 3 + 2),
                let a = world(i0), let b = world(i1), let c = world(i2) else { continue }
          let cross = simd_cross(b - a, c - a)
          let length = simd_length(cross)
          guard length > 1e-12 else { continue }
          let ny = cross.y / length
          let area = length / 2
          let centroidY = (a.y + b.y + c.y) / 3
          if ny >= levelHorizontalCos { upFaces += 1; up.add(y: centroidY, weight: area) }
          else if ny <= -levelHorizontalCos { downFaces += 1; down.add(y: centroidY, weight: area) }
          else if abs(ny) <= levelVerticalSin { verticalFaces += 1 }
        }
      }
    }
  }
}

// MARK: - Depth (channel B)

/// One sceneDepth frame copied tightly (no padding). Dropped after consumption on the tap queue.
struct DepthFrameCopy: @unchecked Sendable {
  let depth: [Float]
  /// ARConfidenceLevel raw values (0 low, 1 medium, 2 high); same grid as `depth`.
  let confidence: [UInt8]
  let width: Int
  let height: Int
  let intrinsics: simd_float3x3
  let imageWidth: Double
  let imageHeight: Double
  let transform: simd_float4x4
}

/// Camera intrinsics rescaled from the colour image to the depth grid, plus ARKit's camera-space convention
/// (x right, y up, z backward; image v runs down).
struct DepthProjection {
  let fx: Double, fy: Double, cx: Double, cy: Double

  init?(intrinsics k: simd_float3x3, imageWidth iw: Double, imageHeight ih: Double, depthWidth dw: Int, depthHeight dh: Int) {
    guard iw > 0, ih > 0, dw > 0, dh > 0 else { return nil }
    let sx = Double(dw) / iw, sy = Double(dh) / ih
    fx = Double(k.columns.0.x) * sx; fy = Double(k.columns.1.y) * sy
    cx = Double(k.columns.2.x) * sx; cy = Double(k.columns.2.y) * sy
    guard fx.isFinite, fy.isFinite, fx > 0, fy > 0, cx.isFinite, cy.isFinite else { return nil }
  }

  func camera(u: Double, v: Double, depth d: Double) -> SIMD3<Double> {
    SIMD3((u - cx) / fx * d, -(v - cy) / fy * d, -d)
  }
}

struct DepthAccumulator {
  var framesUsed = 0
  var pointsUsed = 0
  var up = LevelHistogram()
  var down = LevelHistogram()
  /// Half-degree histogram (0...15 degrees) of the angle between up-facing normals and +Y.
  private(set) var angleBins = [Int](repeating: 0, count: 30)

  mutating func merge(_ other: DepthAccumulator) {
    framesUsed += other.framesUsed
    pointsUsed += other.pointsUsed
    up.merge(other.up); down.merge(other.down)
    for index in angleBins.indices { angleBins[index] += other.angleBins[index] }
  }

  /// Median angle (degrees) of up-facing normals to +Y; the bin centre, 0 without samples.
  var normalAngleP50Deg: Double {
    let total = angleBins.reduce(0, +)
    guard total > 0 else { return 0 }
    var running = 0
    for (index, count) in angleBins.enumerated() {
      running += count
      if running * 2 >= total { return (Double(index) + 0.5) * 0.5 }
    }
    return 0
  }

  /// High-confidence pixels only, stride 4: a point and its right/down neighbours give a normal that is flipped
  /// to face the camera, so a floor below the camera is up-facing and a ceiling is down-facing.
  mutating func accumulate(_ frame: DepthFrameCopy, stride: Int = 4) {
    let w = frame.width, h = frame.height
    guard w > stride, h > stride, frame.depth.count >= w * h, frame.confidence.count >= w * h,
          let projection = DepthProjection(intrinsics: frame.intrinsics, imageWidth: frame.imageWidth,
                                           imageHeight: frame.imageHeight, depthWidth: w, depthHeight: h) else { return }
    let t = frame.transform
    let camera = SIMD3<Double>(Double(t.columns.3.x), Double(t.columns.3.y), Double(t.columns.3.z))
    func point(_ u: Int, _ v: Int) -> SIMD3<Double>? {
      let i = v * w + u
      guard frame.confidence[i] == 2 else { return nil }
      let d = Double(frame.depth[i])
      guard d.isFinite, d > 0 else { return nil }
      let c = projection.camera(u: Double(u), v: Double(v), depth: d)
      let p = t * SIMD4<Float>(Float(c.x), Float(c.y), Float(c.z), 1)
      guard p.x.isFinite, p.y.isFinite, p.z.isFinite else { return nil }
      return SIMD3(Double(p.x), Double(p.y), Double(p.z))
    }
    var used = 0
    for v in Swift.stride(from: 0, to: h - stride, by: stride) {
      for u in Swift.stride(from: 0, to: w - stride, by: stride) {
        guard let p = point(u, v), let right = point(u + stride, v), let below = point(u, v + stride) else { continue }
        var n = simd_cross(right - p, below - p)
        let length = simd_length(n)
        guard length > 1e-12 else { continue }
        n /= length
        if simd_dot(n, camera - p) < 0 { n = -n }
        if n.y >= levelHorizontalCos {
          up.add(y: p.y, weight: 1)
          let degrees = acos(min(1, max(-1, n.y))) * 180 / .pi
          angleBins[min(angleBins.count - 1, Int(degrees * 2))] += 1
          used += 1
        } else if n.y <= -levelHorizontalCos {
          down.add(y: p.y, weight: 1)
          used += 1
        }
      }
    }
    if used > 0 { framesUsed += 1; pointsUsed += used }
  }
}
#endif
