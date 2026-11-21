import Foundation
import simd

// Standalone host-side checks for the LV-0b level probe math (docs/tasks/mobile/LV-0b-feasibility-probe.md); outside
// the pod's ios source glob (no XCTest target). Synthetic data only. Build with -D DEBUG together with LevelProbeMath.swift:
//   xcrun swiftc -D DEBUG -swift-version 5 -warnings-as-errors ios/LevelProbeMath.swift tests/LevelProbeTests.swift -o /tmp/lv0b-tests

func check(_ condition: Bool, _ message: String, line: Int = #line) {
  if !condition { fatalError("FAIL line \(line): \(message)") }
}
func near(_ a: Double, _ b: Double, _ tolerance: Double = 1e-6) -> Bool { abs(a - b) <= tolerance }

func packFloats(_ values: [Float], stride: Int) -> Data {
  var data = Data()
  for i in 0..<(values.count / 3) {
    var row = Data()
    for k in 0..<3 { var v = values[i * 3 + k]; row.append(Data(bytes: &v, count: 4)) }
    row.append(Data(count: stride - 12))
    data.append(row)
  }
  return data
}
func packIndices(_ values: [UInt32]) -> Data {
  var data = Data()
  for var v in values { data.append(Data(bytes: &v, count: 4)) }
  return data
}

/// Quad (two triangles) in the XZ plane at height y, side `size`, counter-clockwise seen from above (normal +Y).
func floorQuad(y: Float, size: Float, offsetX: Float = 0, upFacing: Bool = true) -> ([Float], [UInt32]) {
  let v: [Float] = [offsetX, y, 0, offsetX, y, size, offsetX + size, y, size, offsetX + size, y, 0]
  // (0,0,0)->(0,0,s)->(s,0,s): (b-a) x (c-a) = +Y by the right-hand rule.
  let up: [UInt32] = [0, 1, 2, 0, 2, 3]
  let down: [UInt32] = [0, 2, 1, 0, 3, 2]
  return (v, upFacing ? up : down)
}

func anchor(vertices: [Float], faces: [UInt32], classes: [UInt8]? = nil, stride: Int = 12, transform: simd_float4x4 = matrix_identity_float4x4) -> MeshAnchorCopy {
  MeshAnchorCopy(vertexData: packFloats(vertices, stride: stride), vertexStride: stride, vertexCount: vertices.count / 3,
                 faceData: packIndices(faces), bytesPerIndex: 4, faceCount: faces.count / 3,
                 classificationData: classes.map { Data($0) }, classificationStride: 1, transform: transform)
}

func rotationX(_ degrees: Float) -> simd_float4x4 {
  let a = degrees * .pi / 180
  return simd_float4x4(columns: (SIMD4(1, 0, 0, 0), SIMD4(0, cos(a), sin(a), 0), SIMD4(0, -sin(a), cos(a), 0), SIMD4(0, 0, 0, 1)))
}

func testHistogram() {
  var h = LevelHistogram()
  h.add(y: 0.011, weight: 1); h.add(y: 0.019, weight: 2); h.add(y: 0.305, weight: 5)
  h.add(y: .nan, weight: 1); h.add(y: 1, weight: .infinity); h.add(y: 1, weight: 0)
  let bins = h.pruned(minWeight: 0)
  check(bins.count == 2, "two finite bins")
  check(near(bins[0].y, 0.01) && near(bins[0].weight, 3), "bin 0 centre/weight")
  check(near(bins[1].y, 0.31) && near(bins[1].weight, 5), "bin at 0.30 m")
  check(h.pruned(minWeight: 4).count == 1, "min weight prunes")
  var many = LevelHistogram()
  for i in 0..<100 { many.add(y: Double(i) * 0.02 + 0.01, weight: Double(i + 1)) }
  let capped = many.pruned(minWeight: 0)
  check(capped.count == 60, "60 entry cap")
  check(capped.first!.weight == 41 && capped.last!.weight == 100, "heaviest 60 kept, sorted by Y")
  check(zip(capped, capped.dropFirst()).allSatisfy { $0.y < $1.y }, "sorted ascending")
}

func testMeshNormalsAndAreas() {
  var m = MeshAccumulator()
  let (fv, up) = floorQuad(y: 0.01, size: 2)           // 4 m2 floor
  let (sv, step) = floorQuad(y: 0.31, size: 1, offsetX: 3)  // 1 m2 platform
  let ceilV = floorQuad(y: 2.51, size: 2, upFacing: false)  // 4 m2 ceiling, faces down
  m.reduce(anchor(vertices: fv, faces: up))
  m.reduce(anchor(vertices: sv, faces: step))
  m.reduce(anchor(vertices: ceilV.0, faces: ceilV.1))
  // A wall: vertical triangle pair in the XY plane.
  let wallV: [Float] = [0, 0, 0, 2, 0, 0, 2, 2.5, 0, 0, 2.5, 0]
  m.reduce(anchor(vertices: wallV, faces: [0, 1, 2, 0, 2, 3]))
  check(m.anchors == 4 && m.faces == 8 && m.vertices == 16, "counts")
  check(m.upFaces == 4 && m.downFaces == 2 && m.verticalFaces == 2, "face classes \(m.upFaces) \(m.downFaces) \(m.verticalFaces)")
  check(m.bytes == 4 * 0 + (4 * 12 * 4 + 6 * 4 * 4), "bytes")
  let up2 = m.up.pruned(minWeight: 0.05)
  check(up2.count == 2 && near(up2[0].weight, 4) && near(up2[1].weight, 1), "area weighted bins")
  check(near(up2[1].y - up2[0].y, 0.30), "step 30 cm apart")
  check(levelFloorDeltaCm(bins: up2, floorYs: [0.0]) == [1.0], "floor delta picks the heaviest bin within 10 cm: \(levelFloorDeltaCm(bins: up2, floorYs: [0.0]))")
  let levels = levelUpLevelsCm(bins: up2, floorYs: [0.0])
  check(near(levels[0].y, 1) && near(levels[1].y, 31), "upLevelsCm relative to lowest floor")
  check(levelFloorDeltaCm(bins: up2, floorYs: [5]).isEmpty, "no bin near the floor")
  let down = m.down.pruned(minWeight: 0.05)
  check(down.count == 1 && near(down[0].weight, 4), "ceiling bin")
}

func testMeshClassesAndTransform() {
  var m = MeshAccumulator()
  let (v, f) = floorQuad(y: 0, size: 1)
  // No classification buffer (.mesh): eight zeros, never omitted.
  m.reduce(anchor(vertices: v, faces: f))
  check(!m.classificationAvailable && m.classes == [Int](repeating: 0, count: 8), ".mesh has eight zero classes")
  // With classification and a world translation of +1 m in Y and a padded vertex stride.
  var t = matrix_identity_float4x4; t.columns.3.y = 1
  m.reduce(anchor(vertices: v, faces: f, classes: [2, 7], stride: 16, transform: t))
  check(m.classificationAvailable && m.classes[2] == 1 && m.classes[7] == 1, "classes counted")
  let bins = m.up.pruned(minWeight: 0.05)
  check(bins.count == 2 && near(bins[1].y - bins[0].y, 1.0), "anchor transform applied to world Y")
  // Out-of-range index and unknown class values are skipped, not crashes.
  m.reduce(anchor(vertices: v, faces: [0, 1, 99], classes: [200]))
  check(m.faces == 5 && m.classes.reduce(0, +) == 2, "bad index / class tolerated")
}

func testPaddedRows() {
  let width = 3, height = 2, bytesPerRow = 20
  var raw = [UInt8](repeating: 0xFF, count: bytesPerRow * height)
  var expected: [Float] = []
  for r in 0..<height { for c in 0..<width {
    var value = Float(r * 10 + c)
    expected.append(value)
    withUnsafeBytes(of: &value) { for k in 0..<4 { raw[r * bytesPerRow + c * 4 + k] = $0[k] } }
  } }
  let out = raw.withUnsafeBytes { levelCopyPaddedRows(base: $0.baseAddress!, width: width, height: height, bytesPerRow: bytesPerRow, as: Float.self) }
  check(out == expected, "padded rows copied without the padding: \(out)")
  check(raw.withUnsafeBytes { levelCopyPaddedRows(base: $0.baseAddress!, width: width, height: height, bytesPerRow: 8, as: Float.self) }.isEmpty, "bytesPerRow too small")
}

let depthW = 64, depthH = 48
func intrinsics(_ imageW: Double, _ imageH: Double) -> simd_float3x3 {
  // Focal length chosen so the image spans about 60 degrees horizontally.
  let f = Float(imageW / 2 / tan(30.0 * Double.pi / 180))
  return simd_float3x3(columns: (SIMD3(f, 0, 0), SIMD3(0, f, 0), SIMD3(Float(imageW / 2), Float(imageH / 2), 1)))
}

/// A camera at `cameraY` looking straight along `pitch` (-90 down, +90 up); `depthAt` gives the depth for a pixel.
func depthFrame(pitch: Float, cameraY: Float, depthAt: (Int, Int) -> Float, confidence: (Int, Int) -> UInt8 = { _, _ in 2 }) -> DepthFrameCopy {
  var t = rotationX(pitch); t.columns.3.y = cameraY
  var depth: [Float] = [], conf: [UInt8] = []
  for v in 0..<depthH { for u in 0..<depthW { depth.append(depthAt(u, v)); conf.append(confidence(u, v)) } }
  // Intrinsics are defined on a 4x larger colour image: scaling must be applied.
  return DepthFrameCopy(depth: depth, confidence: conf, width: depthW, height: depthH,
                        intrinsics: intrinsics(Double(depthW * 4), Double(depthH * 4)),
                        imageWidth: Double(depthW * 4), imageHeight: Double(depthH * 4), transform: t)
}

func testProjection() {
  let k = intrinsics(256, 192)
  let p = DepthProjection(intrinsics: k, imageWidth: 256, imageHeight: 192, depthWidth: 64, depthHeight: 48)!
  check(near(p.fx, Double(k.columns.0.x) / 4, 1e-4) && near(p.cx, 32, 1e-4) && near(p.cy, 24, 1e-4), "intrinsics scaled by depth/image size")
  let centre = p.camera(u: 32, v: 24, depth: 2)
  check(near(centre.x, 0) && near(centre.y, 0) && near(centre.z, -2), "optical axis: z = -d")
  let top = p.camera(u: 32, v: 0, depth: 2)
  check(top.y > 0, "image top is camera +Y (v runs down)")
  check(p.camera(u: 63, v: 24, depth: 2).x > 0, "right of the image is camera +X")
  check(DepthProjection(intrinsics: k, imageWidth: 0, imageHeight: 192, depthWidth: 64, depthHeight: 48) == nil, "bad sizes rejected")
}

func testDepthFloorStep() {
  // Camera 2 m above a floor looking straight down; the right half is a 30 cm platform (1.7 m below the camera).
  let frame = depthFrame(pitch: -90, cameraY: 2) { u, _ in u >= depthW / 2 ? 1.7 : 2.0 }
  var acc = DepthAccumulator()
  acc.accumulate(frame)
  check(acc.framesUsed == 1 && acc.pointsUsed > 100, "points used \(acc.pointsUsed)")
  check(acc.down.pruned(minWeight: 1).isEmpty, "a floor below the camera is never down-facing (sign convention)")
  let up = acc.up.pruned(minWeight: 20)
  check(up.count == 2, "two substantial up bins, got \(up.map { $0.y })")
  let levels = levelUpLevelsCm(bins: up, floorYs: [0])
  check(abs(levels[0].y) <= 1.01 && abs(levels[1].y - 30) <= 1.01, "upLevelsCm 0 and 30: \(levels.map { $0.y })")
  check(acc.normalAngleP50Deg <= 2, "flat synthetic floor has a small median normal angle \(acc.normalAngleP50Deg)")
  // Confidence filtering: only low/medium confidence on the platform half drops that level.
  let filtered = depthFrame(pitch: -90, cameraY: 2, depthAt: { u, _ in u >= depthW / 2 ? 1.7 : 2.0 }, confidence: { u, _ in u >= depthW / 2 ? 1 : 2 })
  var acc2 = DepthAccumulator(); acc2.accumulate(filtered)
  check(acc2.up.pruned(minWeight: 20).count == 1, "only high-confidence pixels count")
  var none = DepthAccumulator(); none.accumulate(depthFrame(pitch: -90, cameraY: 2, depthAt: { _, _ in 2 }, confidence: { _, _ in 0 }))
  check(none.framesUsed == 0 && none.pointsUsed == 0, "no high confidence -> not available")
  var invalid = DepthAccumulator(); invalid.accumulate(depthFrame(pitch: -90, cameraY: 2, depthAt: { _, _ in .nan }))
  check(invalid.pointsUsed == 0, "NaN depth ignored")
}

func testDepthCeilingStep() {
  // Camera at 0 looking straight up at a 2.5 m ceiling with a 20 cm drop on the right half.
  let frame = depthFrame(pitch: 90, cameraY: 0) { u, _ in u >= depthW / 2 ? 2.31 : 2.51 }
  var acc = DepthAccumulator(); acc.accumulate(frame)
  check(acc.up.pruned(minWeight: 1).isEmpty, "a ceiling is never up-facing")
  let down = acc.down.pruned(minWeight: 20)
  check(down.count == 2, "two ceiling bins \(down.map { $0.y })")
  let levels = levelDownLevelsCm(bins: down)
  check(abs(levels.last!.y) <= 1.01 && abs(levels.first!.y + 20) <= 1.01, "downLevelsCm about -20 and 0: \(levels.map { $0.y })")
}

func testMergeAndStats() {
  var a = DepthAccumulator(), b = DepthAccumulator()
  a.accumulate(depthFrame(pitch: -90, cameraY: 2) { _, _ in 2 })
  b.accumulate(depthFrame(pitch: -90, cameraY: 2) { _, _ in 2 })
  let points = a.pointsUsed
  a.merge(b)
  check(a.framesUsed == 2 && a.pointsUsed == points * 2, "merge adds")
  let s = levelDurationStats([5, 1, 3, 2, 4, .nan])
  check(s.p50 == 3 && s.p95 == 5 && s.max == 5, "p50/p95/max \(s)")
  check(levelDurationStats([]).max == 0, "empty stats are zero")
}

@main
struct LevelProbeTests {
  static func main() {
    testHistogram(); testMeshNormalsAndAreas(); testMeshClassesAndTransform(); testPaddedRows()
    testProjection(); testDepthFloorStep(); testDepthCeilingStep(); testMergeAndStats()
    print("LevelProbeTests: all checks passed")
  }
}
