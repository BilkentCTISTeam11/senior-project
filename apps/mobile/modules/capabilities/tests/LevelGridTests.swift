import Foundation
import simd

// Standalone host-side checks for the LV-1a level grid math (docs/tasks/mobile/LV-1-calibration-capture.md §3.2-3.4, §5);
// outside the pod's ios source glob (no XCTest target). Synthetic data only. Build with -D DEBUG together with
// LevelProbeMath.swift and LevelGridMath.swift (run from apps/mobile/modules/capabilities):
//   xcrun swiftc -D DEBUG -swift-version 5 -warnings-as-errors ios/LevelProbeMath.swift ios/LevelGridMath.swift tests/LevelGridTests.swift -o "$TMPDIR/lv1a-tests" && "$TMPDIR/lv1a-tests"

func check(_ condition: Bool, _ message: String, line: Int = #line) {
  if !condition { fatalError("FAIL line \(line): \(message)") }
}
func near(_ a: Double, _ b: Double, _ tolerance: Double = 1e-6) -> Bool { abs(a - b) <= tolerance }

/// Deterministic generator (splitmix64) so every run sees the same noise.
struct TestRandom {
  var state: UInt64
  mutating func next() -> Double {
    state = state &+ 0x9E37_79B9_7F4A_7C15
    var z = state
    z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
    z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
    return Double(z ^ (z >> 31)) / Double(UInt64.max)
  }
  mutating func gauss() -> Double { sqrt(-2 * log(max(1e-12, next()))) * cos(2 * Double.pi * next()) }
}

// MARK: - Synthetic depth frames (256 x 192 depth, 1920 x 1440 colour image, 60 degrees horizontal)

let dW = 256, dH = 192
let imgW = 1920.0, imgH = 1440.0

func pose(pitchDeg: Float, x: Float = 0, y: Float, z: Float = 0) -> simd_float4x4 {
  let a = pitchDeg * .pi / 180
  return simd_float4x4(columns: (SIMD4(1, 0, 0, 0), SIMD4(0, cos(a), sin(a), 0), SIMD4(0, -sin(a), cos(a), 0), SIMD4(x, y, z, 1)))
}

/// `depthAt(u, v, worldDirection, camera)`: the z-depth of the pixel; the direction is the world ray for z-depth 1.
func frame(pose t: simd_float4x4, confidence: UInt8 = 2, depthAt: (Int, Int, SIMD3<Double>, SIMD3<Double>) -> Float) -> DepthFrameCopy {
  let f = Float(imgW / 2 / tan(30.0 * Double.pi / 180))
  let k = simd_float3x3(columns: (SIMD3(f, 0, 0), SIMD3(0, f, 0), SIMD3(Float(imgW / 2), Float(imgH / 2), 1)))
  let p = DepthProjection(intrinsics: k, imageWidth: imgW, imageHeight: imgH, depthWidth: dW, depthHeight: dH)!
  let cam = SIMD3(Double(t.columns.3.x), Double(t.columns.3.y), Double(t.columns.3.z))
  var depth = [Float](repeating: 0, count: dW * dH)
  for v in 0..<dH { for u in 0..<dW {
    let c = p.camera(u: Double(u), v: Double(v), depth: 1)
    let w = t * SIMD4(Float(c.x), Float(c.y), Float(c.z), 0)
    depth[v * dW + u] = depthAt(u, v, SIMD3(Double(w.x), Double(w.y), Double(w.z)), cam)
  } }
  return DepthFrameCopy(depth: depth, confidence: [UInt8](repeating: confidence, count: dW * dH), width: dW, height: dH,
                        intrinsics: k, imageWidth: imgW, imageHeight: imgH, transform: t)
}

func plane(y y0: Double, noise: Double = 0, random: UnsafeMutablePointer<TestRandom>? = nil) -> (Int, Int, SIMD3<Double>, SIMD3<Double>) -> Float {
  { _, _, dir, cam in
    guard abs(dir.y) > 1e-9 else { return .nan }
    let d = (y0 - cam.y) / dir.y
    guard d > 0 else { return .nan }
    return Float(d + noise * (random?.pointee.gauss() ?? 0))
  }
}

/// Medians (mm, relative to the floor) of the up cells with at least `minCount` samples.
func upMedians(_ output: LevelGridOutput, minCount: Int) -> [Int] {
  guard let g = output.grid, let counts = g["upCount"] as? [Int], let medians = g["upMedianMm"] as? [Int] else { return [] }
  return zip(counts, medians).filter { $0.0 >= minCount }.map { $0.1 }
}

// MARK: - Cells: classes, fixed baseline, noise, step

func testFlatFloorAcrossStrides() {
  var shares: [Double] = [], valid: [Int] = [], bias: [Double] = []
  for stride in [2, 3, 4] {
    var grid = LevelGrid(), rng = TestRandom(state: 7)
    for tick in 0..<20 {
      grid.accumulate(frame(pose: pose(pitchDeg: -45, y: 1.5), depthAt: plane(y: 0, noise: 0.01, random: &rng)), stride: stride, tick: tick)
    }
    shares.append(Double(grid.upSamples) / Double(grid.validSamples)); valid.append(grid.validSamples)
    check(grid.downSamples == 0, "a floor is never down-facing at stride \(stride)")
    let medians = upMedians(grid.serialized(floorY: 0), minCount: 10).sorted()
    check(medians.count > 100, "enough cells at stride \(stride): \(medians.count)")
    let median = Double(medians[medians.count / 2])
    bias.append(median)
    check(abs(median) <= 2, "median of the cell medians is 0 +- 2 mm at stride \(stride): \(median)")
    check(abs(Double(medians.reduce(0, +)) / Double(medians.count)) <= 2, "mean cell median within 2 mm at stride \(stride)")
    check(medians.filter { abs($0) > 10 }.count * 20 < medians.count, "95 % of single cell medians within 10 mm (1 cm noise, <= 24 samples)")
  }
  check(shares.allSatisfy { abs($0 - shares[0]) <= 0.05 }, "up-class share equal across strides (fixed 4 px baseline): \(shares)")
  check(shares[0] > 0.3, "most flat samples are up-class: \(shares)")
  let ratio = Double(valid[0]) / Double(valid[2])
  check(ratio > 3.5 && ratio < 4.5, "stride 2 samples four times as many pixels as stride 4: \(ratio)")
  print("flat floor: up share \(shares.map { String(format: "%.3f", $0) }) cell-median bias mm \(bias)")
}

func testStepAcrossFrame() {
  // Camera 2 m above a floor looking straight down; the right half (x >= 0) is a 30 cm platform.
  var grid = LevelGrid()
  let f = frame(pose: pose(pitchDeg: -90, y: 2)) { u, v, dir, cam in
    let d = (((u >= dW / 2) ? 0.3 : 0.0) - cam.y) / dir.y
    return Float(d)
  }
  grid.accumulate(f, stride: 2, tick: 0)
  let out = grid.serialized(floorY: 0)
  let g = out.grid!
  let ix = g["ix"] as! [Int], upCount = g["upCount"] as! [Int], med = g["upMedianMm"] as! [Int]
  let origin = (g["origin"] as! [Int])[0]
  var low = 0, high = 0
  for i in ix.indices where upCount[i] >= 3 {
    let cellX = ix[i] + origin
    if cellX <= -3 { check(abs(med[i]) <= 3, "floor side at 0 mm, cell \(cellX): \(med[i])"); low += 1 }
    if cellX >= 2 { check(abs(med[i] - 300) <= 3, "platform side at 300 mm, cell \(cellX): \(med[i])"); high += 1 }
  }
  check(low > 20 && high > 20, "both populations present \(low) \(high)")
  for (_, cell) in grid.cells where cell.upHeights.count > 1 {
    let spread = Int(cell.upHeights.max()!) - Int(cell.upHeights.min()!)
    if spread > 150 { check(false, "a cell mixes the floor and the platform: spread \(spread) mm") }
  }
  // Cells farther than 5 cm from the edge (x = 0) are single-level; the cells touching it may hold neither or one side.
  for (key, cell) in grid.cells where abs(levelCellIndex(key).ix * 5 + 2) > 7 && cell.upHeights.count > 1 {
    check(Int(cell.upHeights.max()!) - Int(cell.upHeights.min()!) <= 30, "no mixing beyond 5 cm of the edge")
  }
}

func testClassesAndRange() {
  var grid = LevelGrid()
  // Ceiling 2.5 m above a camera looking straight up with a 20 cm tray step; down-facing, with tilt and incidence.
  grid.accumulate(frame(pose: pose(pitchDeg: 90, y: 0)) { u, _, dir, cam in
    Float(((u >= dW / 2 ? 2.3 : 2.5) - cam.y) / dir.y)
  }, stride: 2, tick: 3)
  check(grid.upSamples == 0 && grid.downSamples > 1000 && grid.wallSamples < grid.downSamples / 20,
        "ceiling is down-class (the step edge may add wall samples): up \(grid.upSamples) down \(grid.downSamples) wall \(grid.wallSamples)")
  let g = grid.serialized(floorY: 0).grid!
  let tilt = (g["downTiltDeciDeg"] as! [Int]).filter { $0 != levelGridSentinel }
  check(tilt.count == (g["cells"] as! Int) && tilt.max()! <= 150, "down tilt within the 15 degree class: \(tilt.max()!)")
  check((g["upMedianMm"] as! [Int]).allSatisfy { $0 == levelGridSentinel }, "absent up surface is the sentinel")
  check(g["nonFinite"] as! Int == 0, "an absent surface is not a non-finite value")
  check((g["firstTick"] as! [Int]).allSatisfy { $0 == 3 } && (g["lastTick"] as! [Int]).allSatisfy { $0 == 3 }, "ticks recorded")
  let range = (g["rangeCm"] as! [Int])
  check(range.min()! >= 230 && range.max()! <= 330, "mean range in cm \(range.min()!)...\(range.max()!)")
  // Beyond 5 m nothing is used.
  var far = LevelGrid()
  far.accumulate(frame(pose: pose(pitchDeg: 0, y: 1.5)) { _, _, _, _ in 6 }, stride: 2, tick: 0)
  check(far.pointsUsed == 0 && far.rangeDropped > 1000 && far.cells.isEmpty && far.walls.points.isEmpty, "5 m range cut")
}

func testReservoirDeterministic() {
  func fill(reversed: Bool) -> LevelGrid {
    var g = LevelGrid()
    let order = reversed ? Array((0..<1000).reversed()) : Array(0..<1000)
    for i in order { g.addSample(x: 0.01, z: 0.01, y: Double(i) / 1000, up: true, rangeM: 2, incidenceDeg: 10, tiltDeg: 0, tick: i) }
    return g
  }
  let a = fill(reversed: false), b = fill(reversed: false), c = fill(reversed: true)
  let key = levelCellKey(ix: 0, iz: 0)!
  check(a.cells[key]!.upHeights == b.cells[key]!.upHeights, "same input, same reservoir")
  check(a.cells[key]!.upHeights.count == levelReservoirSize && a.cells[key]!.upCount == 1000, "reservoir holds 24 of 1000")
  check(a.cells[key]!.upHeights.max()! > 100, "later samples replace earlier ones")
  check(a.cells[key]!.upHeights != c.cells[key]!.upHeights, "the reservoir depends on arrival order only through the hash")
  let median = Double((a.serialized(floorY: 0).grid!["upMedianMm"] as! [Int])[0])
  check(median > 200 && median < 800, "reservoir median is a fair estimate of 0...999 mm: \(median)")
  check(a.cells[key]!.firstTick == 0 && a.cells[key]!.lastTick == 999, "first/last tick")
}

// MARK: - Wall store and registration

func boxWalls(x0: Double, z0: Double, width: Double = 4, length: Double = 3, height: Double = 2.5) -> [LevelWall] {
  let c = [SIMD2(x0, z0), SIMD2(x0 + width, z0), SIMD2(x0 + width, z0 + length), SIMD2(x0, z0 + length)]
  return (0..<4).map { LevelWall(id: $0 + 1, a: c[$0], b: c[($0 + 1) % 4], floorY: 0, height: height) }
}

/// Band points of one wall (1.05...2.15 m, 6 cm lattice, +-1 cm noise across the wall), displaced by `by`.
func wallPoints(_ wall: LevelWall, by displacement: LevelRigid2D, heights: [Double] = Array(stride(from: 1.05, through: 2.15, by: 0.06)),
                offset: Double = 0, random: inout TestRandom) -> [(original: SIMD2<Double>, y: Double, point: SIMD2<Double>, normal: SIMD2<Double>)] {
  let v = wall.b - wall.a, length = simd_length(v), d = v / length, n = SIMD2(-d.y, d.x)
  var out: [(SIMD2<Double>, Double, SIMD2<Double>, SIMD2<Double>)] = []
  for along in stride(from: 0.1, through: length - 0.1, by: 0.06) { for h in heights {
    let p = wall.a + d * along + n * (offset + (random.next() - 0.5) * 0.02)
    out.append((p, h, displacement.apply(p), displacement.rotate(n)))
  } }
  return out
}

func fill(_ store: inout WallStore, _ points: [(original: SIMD2<Double>, y: Double, point: SIMD2<Double>, normal: SIMD2<Double>)],
          counter: inout Int) -> [(SIMD2<Double>, SIMD2<Double>)] {
  var kept: [(SIMD2<Double>, SIMD2<Double>)] = []
  for q in points {
    counter += 1
    if store.add(SIMD3(q.point.x, q.y, q.point.y), normal: SIMD3(q.normal.x, 0, q.normal.y), seconds: Double(counter % 120),
                 angularSpeed: Double(counter % 3) * 40) { kept.append((q.original, q.point)) }
  }
  return kept
}

func testBoxRecovery() {
  let walls = boxWalls(x0: 1.0, z0: -2.0)
  // Unknown displacement: 2 degrees about (3, 0.5) and 30 cm / -20 cm (beyond the narrow band: the processed schedule).
  let displacement = LevelRigid2D(yaw: 2 * Double.pi / 180, pivot: SIMD2(3, 0.5), translation: SIMD2(0.3, -0.2))
  var rng = TestRandom(state: 11), counter = 0
  var store = WallStore(), kept: [(SIMD2<Double>, SIMD2<Double>)] = []
  for w in walls { kept += fill(&store, wallPoints(w, by: displacement, random: &rng), counter: &counter) }
  let clean = store.points.count
  // Furniture faces at 0.5 m height (below the 1.0 m band) and a soffit at 2.3 m (above height - 0.3 m), 40 cm off the walls.
  var noiseFree = TestRandom(state: 5)
  for w in walls {
    _ = fill(&store, wallPoints(w, by: displacement, heights: [0.5, 0.56, 0.62, 2.3, 2.36], offset: 0.4, random: &noiseFree), counter: &counter)
  }
  check(store.points.count > clean + 100, "furniture and soffit points are stored")
  var cleanStore = WallStore()
  var c2 = 0, r2 = TestRandom(state: 11)
  for w in walls { _ = fill(&cleanStore, wallPoints(w, by: displacement, random: &r2), counter: &c2) }
  let withFurniture = levelRegister(store, walls: walls, band: (1, 1)), without = levelRegister(cleanStore, walls: walls, band: (1, 1))
  check(zip(withFurniture.walls, without.walls).allSatisfy { $0.compatible == $1.compatible }, "furniture/soffit outside the band: compatible counts unchanged")
  check(without.walls.allSatisfy { abs($0.coarseOffsetCm) > 5 }, "walls are visibly displaced before the fit: \(without.walls.map { $0.coarseOffsetCm })")

  let fit = levelFitProcessed(store, walls: walls)!
  check(!fit.fitDegenerate && fit.normalSpanDeg > 80, "four walls span 90 degrees: \(fit.normalSpanDeg)")
  check(near(fit.transform.yawDeg, -2, 0.1), "yaw recovered within 0.1 deg: \(fit.transform.yawDeg)")
  let worst = kept.map { simd_length(fit.transform.apply($0.1) - $0.0) }.max()!
  check(worst <= 0.005, "all points back within 0.5 cm: \(worst * 100) cm")
  check(fit.converged && fit.iterations <= levelMaxIterations, "converged in \(fit.iterations)")
  for wall in fit.after.walls {
    check(abs(wall.all.peakCm) <= 0.5 && wall.all.madCm <= 1.5 && wall.matchedFraction > 0.9, "wall \(wall.id) after: peak \(wall.all.peakCm) mad \(wall.all.madCm) fraction \(wall.matchedFraction)")
    check(wall.byTime.map { $0.matched }.reduce(0, +) == wall.matched && wall.bySpeed.map { $0.matched }.reduce(0, +) == wall.matched, "buckets partition the matches")
    check(wall.byTime.allSatisfy { $0.matched > 0 } && wall.bySpeed.allSatisfy { $0.matched > 0 }, "all time and speed buckets populated")
  }
  check(fit.after.rmsCm < 1.5 && fit.before.rmsCm > 5, "rms before \(fit.before.rmsCm) after \(fit.after.rmsCm) cm")
  // Chaining: applying the inverse of the displacement to the store registers it with a ~0 offset on every wall.
  let moved = store.applying(fit.transform)
  let again = levelRegister(moved, walls: walls)
  check(again.walls.allSatisfy { abs($0.coarseOffsetCm) <= 2 }, "applying the fit to the store registers it")
  print("box: yaw \(String(format: "%.3f", fit.transform.yawDeg)) deg, worst \(String(format: "%.2f", worst * 100)) cm in \(fit.iterations) iterations, rms \(String(format: "%.2f", fit.before.rmsCm)) -> \(String(format: "%.2f", fit.after.rmsCm)) cm")
}

func testDegenerateFit() {
  let walls = boxWalls(x0: 0, z0: 0)
  // Only the two walls along X (normals +-Z); displaced 20 cm across them and 15 cm along them (unobservable).
  let displacement = LevelRigid2D(yaw: 0, pivot: SIMD2(2, 1.5), translation: SIMD2(0.15, 0.2))
  var rng = TestRandom(state: 3), counter = 0
  var store = WallStore()
  for w in [walls[0], walls[2]] { _ = fill(&store, wallPoints(w, by: displacement, random: &rng), counter: &counter) }
  let fit = levelFit(store, walls: [walls[0], walls[2]])
  check(fit.fitDegenerate && fit.normalSpanDeg < 1, "parallel walls are degenerate: span \(fit.normalSpanDeg)")
  check(abs(fit.transform.translation.x) < 1e-6, "the weak direction (along the walls) is not solved: \(fit.transform.translation.x)")
  check(near(fit.transform.translation.y, -0.2, 0.005) && abs(fit.transform.yawDeg) < 0.2, "the strong direction is solved: \(fit.transform.translation.y) \(fit.transform.yawDeg)")
  check(fit.after.rmsCm < 1.5, "rms after \(fit.after.rmsCm)")
  check(levelFit(WallStore(), walls: walls).fitDegenerate && levelFit(store, walls: []).iterations == 0, "no points or no walls: nothing solved")
}

func testOpeningsAndCurved() {
  // One 4 m wall along X (normal +Z) with a door-sized opening; points inside it sit 20 cm off the wall.
  let wall = LevelWall(id: 9, a: SIMD2(0, 0), b: SIMD2(4, 0), floorY: 0, height: 2.5,
                       openings: [LevelWallOpening(from: 1.0, to: 2.0, bottom: 0, top: 2.0)])
  var store = WallStore(), expected = 0
  for along in stride(from: 0.05, to: 4, by: 0.1) { for h in stride(from: 1.05, through: 2.15, by: 0.1) {
    let inside = along >= 0.9 && along <= 2.1 && h <= 2.1
    store.add(SIMD3(along, h, inside ? 0.2 : 0), normal: SIMD3(0, 0, 1), seconds: 1, angularSpeed: 0)
    if !inside { expected += 1 }
  } }
  let r = levelRegister(store, walls: [wall])
  check(r.walls[0].compatible == expected && expected < store.points.count, "points in the opening rectangle are excluded: \(r.walls[0].compatible) of \(store.points.count)")
  check(near(r.walls[0].matchedFraction, 1) && abs(r.walls[0].all.peakCm) < 0.01, "the excluded points do not disturb the wall peak")
  let withoutOpening = LevelWall(id: 9, a: wall.a, b: wall.b, floorY: 0, height: 2.5)
  check(levelRegister(store, walls: [withoutOpening]).walls[0].compatible > expected, "without the opening they would be compatible")
  var curved = wall; curved.curved = true
  let skipped = levelRegister(store, walls: [curved, wall])
  check(skipped.skippedWalls == 1 && skipped.walls.count == 1, "curved walls are skipped")
  var tall = wall; tall.height = 1.2
  check(levelRegister(store, walls: [tall]).skippedWalls == 1, "a wall with an empty height band is skipped")
  // Normals more than 20 degrees off the wall are incompatible.
  var tilted = WallStore()
  tilted.add(SIMD3(1, 1.5, 0), normal: SIMD3(sin(25 * Double.pi / 180), 0, cos(25 * Double.pi / 180)), seconds: 0, angularSpeed: 0)
  tilted.add(SIMD3(2, 1.5, 0), normal: SIMD3(sin(15 * Double.pi / 180), 0, cos(15 * Double.pi / 180)), seconds: 0, angularSpeed: 0)
  check(levelRegister(tilted, walls: [withoutOpening]).walls[0].compatible == 1, "20 degree normal gate")
}

func testWallStoreFromDepth() {
  var grid = LevelGrid()
  // Camera at 1.5 m looking at a wall 2 m ahead (z = -2).
  let f = frame(pose: pose(pitchDeg: 0, y: 1.5)) { _, _, _, _ in 2 }
  grid.accumulate(f, stride: 2, tick: 0, seconds: 5, angularSpeed: 10)
  let first = grid.walls.points.count
  check(first > 100 && grid.cells.isEmpty && grid.upSamples == 0, "wall samples go to the wall store only: \(first)")
  grid.accumulate(f, stride: 2, tick: 1, seconds: 10, angularSpeed: 10)
  check(grid.walls.points.count == first, "same voxel and time bucket: one point")
  grid.accumulate(f, stride: 2, tick: 2, seconds: 31, angularSpeed: 70)
  check(grid.walls.points.count == 2 * first, "a new 30 s bucket keeps the voxel again")
  let wall = LevelWall(id: 1, a: SIMD2(-3, -2), b: SIMD2(3, -2), floorY: 0, height: 3)
  let r = levelRegister(grid.walls, walls: [wall]).walls[0]
  check(abs(r.all.peakCm) < 1 && near(r.matchedFraction, 1), "wall points register on the wall: \(r.all.peakCm) cm")
  // Only the part of the view inside the 1.0 m ... height - 0.3 m band is compatible.
  let inBand = r.byTime[0].matched
  check(inBand > 50 && inBand < first, "band cuts the lower part of the view: \(inBand) of \(first)")
  check(r.byTime[1].matched == inBand && r.byTime[2].matched == 0 && r.byTime[3].matched == 0, "time buckets")
  check(r.bySpeed[0].matched == inBand && r.bySpeed[2].matched == inBand && r.bySpeed[1].matched == 0, "speed buckets")
  check(levelTimeBucket(seconds: 95) == 3 && levelTimeBucket(seconds: .nan) == 0 && levelSpeedBucket(60) == 1 && levelSpeedBucket(60.1) == 2, "bucket edges")
  let a = pose(pitchDeg: 0, y: 1), b = pose(pitchDeg: 10, y: 1)
  check(near(levelAngularSpeedDegPerSec(from: a, to: b, dt: 0.5)!, 20, 0.01) && levelAngularSpeedDegPerSec(from: a, to: b, dt: 0) == nil, "angular speed")
}

// MARK: - Caps, serializer

func testCapsAndSerializer() {
  var grid = LevelGrid()
  var refused = 0
  for ix in 0..<400 { for iz in 0..<301 {
    if !grid.addSample(x: Double(ix) * 0.05 + 0.025, z: Double(iz) * 0.05 + 0.025, y: 0.1, up: true, rangeM: 2, incidenceDeg: 5, tiltDeg: 0, tick: 0) { refused += 1 }
  } }
  check(grid.cells.count == levelGridCellCap && grid.cellCapHit == 400 * 301 - levelGridCellCap && refused == grid.cellCapHit, "cell cap 120 000, refusals counted: \(grid.cellCapHit)")
  check(grid.addSample(x: 0.025, z: 0.025, y: 0.1, up: true, rangeM: 2, incidenceDeg: 5, tiltDeg: 0, tick: 1), "an existing cell still takes samples at the cap")
  check(!grid.addSample(x: .nan, z: 0, y: 0, up: true, rangeM: 1, incidenceDeg: 0, tiltDeg: 0, tick: 0) && !grid.addSample(x: 0, z: 0, y: .infinity, up: true, rangeM: 1, incidenceDeg: 0, tiltDeg: 0, tick: 0), "non-finite samples refused")
  check(!grid.addSample(x: 0, z: 0, y: 40, up: true, rangeM: 1, incidenceDeg: 0, tiltDeg: 0, tick: 0) && grid.heightOutOfRange == 1, "height beyond Int16 mm refused")

  // Drop-first: single-sample cells go before the grid is dropped; the 4 MB cap is measured on the JSON.
  let full = grid.serialized(floorY: 0)
  let everything = grid.serialized(floorY: 0, maxBytes: .max)
  check(everything.cellsKept == levelGridCellCap && everything.gridBytes > levelGridMaxBytes, "120 000 cells exceed 4 MB: \(everything.gridBytes)")
  // Over 4 MB the cells below 3 samples go first: all of them here (one or two samples each), so the grid fits, empty.
  check(!full.gridDropped && full.cellsKept == 0 && full.cellsTotal == levelGridCellCap && full.gridBytes < 1000, "drop-first emptied the grid: \(full.gridBytes) bytes")
  var thin = LevelGrid()
  for ix in 0..<20 { for iz in 0..<20 {
    for k in 0..<(ix < 10 && iz < 10 ? 5 : 1) { thin.addSample(x: Double(ix) * 0.05 + 0.02, z: Double(iz) * 0.05 + 0.02, y: 0.01 * Double(k), up: k % 2 == 0, rangeM: 2, incidenceDeg: 5, tiltDeg: 3, tick: 100 + k) }
  } }
  var kept = LevelGrid()
  for ix in 0..<10 { for iz in 0..<10 { for k in 0..<5 { kept.addSample(x: Double(ix) * 0.05 + 0.02, z: Double(iz) * 0.05 + 0.02, y: 0.01 * Double(k), up: k % 2 == 0, rangeM: 2, incidenceDeg: 5, tiltDeg: 3, tick: 100 + k) } } }
  let allBytes = thin.serialized(floorY: 0).gridBytes, keptBytes = kept.serialized(floorY: 0).gridBytes
  check(thin.serialized(floorY: 0, maxBytes: allBytes).cellsKept == 400 && keptBytes < allBytes, "fits: nothing dropped")
  let trimmed = thin.serialized(floorY: 0, maxBytes: keptBytes)
  check(!trimmed.gridDropped && trimmed.cellsKept == 100 && trimmed.cellsTotal == 400 && trimmed.gridBytes == keptBytes, "cells with < 3 samples dropped first: kept \(trimmed.cellsKept)")
  let dropped = thin.serialized(floorY: 0, maxBytes: keptBytes - 1)
  check(dropped.gridDropped && dropped.grid == nil && dropped.cellsKept == 0 && dropped.cellsTotal == 400, "still too big: gridDropped, summary numbers stay")
  let measured = (try! JSONSerialization.data(withJSONObject: trimmed.grid!)).count
  check(measured == trimmed.gridBytes, "gridBytes is the measured JSON size")

  // Layout: flat row-major arrays relative to the origin, all of equal length; heights relative to the floor.
  let g = trimmed.grid!
  let names = ["ix", "iz", "upCount", "upMedianMm", "upMadMm", "downCount", "downMedianMm", "downMadMm", "downTiltDeciDeg", "rangeCm", "incidenceDeg", "firstTick", "lastTick"]
  check(names.allSatisfy { (g[$0] as? [Int])?.count == 100 }, "13 integer columns, one entry per kept cell")
  check((g["origin"] as! [Int]) == [0, 0] && g["cols"] as! Int == 10 && g["rows"] as! Int == 10, "origin and size")
  let ix = g["ix"] as! [Int], iz = g["iz"] as! [Int]
  check(zip(zip(iz, ix), zip(iz.dropFirst(), ix.dropFirst())).allSatisfy { ($0.0 < $1.0) || ($0.0 == $1.0 && $0.1 < $1.1) }, "row-major order")
  // Cell with heights 0, 0.02, 0.04 m (up) and 0.01, 0.03 m (down): first frame camera Y is 0 here.
  check((g["upCount"] as! [Int])[0] == 3 && (g["downCount"] as! [Int])[0] == 2, "counts")
  check((g["upMedianMm"] as! [Int])[0] == 20 && (g["upMadMm"] as! [Int])[0] == 20 && (g["downMedianMm"] as! [Int])[0] == 20 && (g["downMadMm"] as! [Int])[0] == 10, "median / MAD (mm)")
  check((g["downTiltDeciDeg"] as! [Int])[0] == 30 && (g["rangeCm"] as! [Int])[0] == 200 && (g["incidenceDeg"] as! [Int])[0] == 5, "tilt, range, incidence")
  check((g["firstTick"] as! [Int])[0] == 100 && (g["lastTick"] as! [Int])[0] == 104, "ticks")
  let shifted = kept.serialized(floorY: -0.5).grid!   // floor 50 cm below the first camera Y (0): medians +500 mm
  check((shifted["upMedianMm"] as! [Int])[0] == 520, "heights are relative to the processed floor Y")

  // Non-finite statistics are written as the sentinel and counted.
  var poisoned = kept
  let key = levelCellKey(ix: 0, iz: 0)!
  poisoned.cells[key]!.rangeCmSum = .nan
  poisoned.cells[key]!.downTiltDegSum = .infinity
  let p = poisoned.serialized(floorY: 0)
  check(p.nonFinite == 2 && (p.grid!["rangeCm"] as! [Int])[0] == levelGridSentinel && (p.grid!["downTiltDeciDeg"] as! [Int])[0] == levelGridSentinel && (p.grid!["nonFinite"] as! Int) == 2, "non-finite stats -> sentinel, counted")
  let nanFloor = kept.serialized(floorY: .nan)
  check(nanFloor.nonFinite == 200 && (nanFloor.grid!["upMedianMm"] as! [Int]).allSatisfy { $0 == levelGridSentinel }, "non-finite floor Y: every median is the sentinel")
  let empty = LevelGrid().serialized(floorY: 0)
  check(!empty.gridDropped && empty.cellsKept == 0 && (empty.grid!["ix"] as! [Int]).isEmpty, "empty grid serializes")

  // Every cell hit by three samples of one real frame at the default cap: the 4 MB rule drops the grid, the summary stays.
  var heavy = LevelGrid()
  for pass in 0..<3 { for ix in 0..<400 { for iz in 0..<300 {
    heavy.addSample(x: Double(ix) * 0.05 + 0.025, z: Double(iz) * 0.05 + 0.025, y: 0.1, up: true, rangeM: 2, incidenceDeg: 5, tiltDeg: 0, tick: pass)
  } } }
  let h = heavy.serialized(floorY: 0)
  check(h.gridDropped && h.grid == nil && h.cellsTotal == levelGridCellCap && h.gridBytes > levelGridMaxBytes, "120 000 cells with 3 samples cannot be cut: gridDropped \(h.gridBytes)")
  check(!h.gridBytesMeasured, "obviously over: decided from the estimate, the JSON was not built twice")
  let real = heavy.serialized(floorY: 0, maxBytes: .max)
  check(real.gridBytesMeasured && real.gridBytes > levelGridMaxBytes && real.cellsKept == levelGridCellCap, "the real encoding is over the cap too: \(real.gridBytes)")
  check(real.gridBytes >= levelGridCellCap * levelGridBytesPerCell && allBytes >= 400 * levelGridBytesPerCell, "per-cell byte estimate is a lower bound of the real encoding: \(Double(real.gridBytes) / Double(levelGridCellCap)) B/cell")
  check(trimmed.gridBytesMeasured && dropped.gridBytesMeasured, "near the cap the size is measured")
}

func testBadInput() {
  var grid = LevelGrid()
  let good = frame(pose: pose(pitchDeg: -90, y: 2)) { _, _, dir, cam in Float((0 - cam.y) / dir.y) }
  func broken(width: Int? = nil, depth: [Float]? = nil, confidence: [UInt8]? = nil, imageWidth: Double? = nil, transform: simd_float4x4? = nil) -> DepthFrameCopy {
    DepthFrameCopy(depth: depth ?? good.depth, confidence: confidence ?? good.confidence, width: width ?? good.width, height: good.height,
                   intrinsics: good.intrinsics, imageWidth: imageWidth ?? good.imageWidth, imageHeight: good.imageHeight, transform: transform ?? good.transform)
  }
  var nanPose = good.transform; nanPose.columns.3.y = .nan
  var infIntrinsics = good.intrinsics; infIntrinsics.columns.0.x = .infinity
  let bads = [
    broken(width: 0), broken(width: 4), broken(depth: Array(good.depth.dropLast())), broken(confidence: [1, 2]),
    broken(imageWidth: 0), broken(transform: nanPose), DepthFrameCopy(depth: [], confidence: [], width: 0, height: 0, intrinsics: good.intrinsics, imageWidth: 0, imageHeight: 0, transform: good.transform),
    DepthFrameCopy(depth: good.depth, confidence: good.confidence, width: dW, height: dH, intrinsics: infIntrinsics, imageWidth: imgW, imageHeight: imgH, transform: good.transform),
  ]
  for (i, bad) in bads.enumerated() { check(grid.accumulate(bad, stride: 2, tick: i) == 0, "bad frame \(i) is skipped") }
  check(grid.skippedFrames == bads.count && grid.cells.isEmpty && grid.originY == nil, "skipped frames leave no trace: \(grid.skippedFrames)")
  let nanDepth = frame(pose: pose(pitchDeg: -90, y: 2)) { _, _, _, _ in .nan }
  check(grid.accumulate(nanDepth, stride: 2, tick: 0) == 0 && grid.cells.isEmpty && grid.framesUsed == 0, "non-finite depth gives no points")
  let lowConfidence = frame(pose: pose(pitchDeg: -90, y: 2), confidence: 1) { _, _, dir, cam in Float((0 - cam.y) / dir.y) }
  check(grid.accumulate(lowConfidence, stride: 2, tick: 0) == 0, "only high-confidence pixels count")
  check(grid.accumulate(good, stride: 0, tick: 1) > 100 && grid.framesUsed == 1 && near(grid.originY!, 2), "stride below 1 is treated as 1; origin is the first camera Y")
  var tight = good.depth; tight[dW * 50 + 60] = .infinity; tight[dW * 60 + 70] = -1
  check(grid.accumulate(broken(depth: tight), stride: 2, tick: 2) > 100, "single bad pixels are skipped, the frame is used")
}


// MARK: - Review fixes (LV-1a rev 2)

func testFarRoomOriginForm() {
  // A room far from the origin: the translation about the pivot is not the origin-form translation.
  let walls = boxWalls(x0: 20, z0: -30)
  let displacement = LevelRigid2D(yaw: 2 * Double.pi / 180, pivot: SIMD2(22, -28.5), translation: SIMD2(0.3, -0.2))
  var rng = TestRandom(state: 21), counter = 0
  var store = WallStore(), kept: [(SIMD2<Double>, SIMD2<Double>)] = []
  for w in walls { kept += fill(&store, wallPoints(w, by: displacement, random: &rng), counter: &counter) }
  let fit = levelFitProcessed(store, walls: walls)!
  let c = cos(fit.transform.yaw), s = sin(fit.transform.yaw), t = fit.originTranslation
  var worst = 0.0
  for (original, moved) in kept {
    let direct = SIMD2(c * moved.x + s * moved.y + t.x, -s * moved.x + c * moved.y + t.y)   // p' = R p + t, no pivot
    check(simd_length(direct - fit.transform.apply(moved)) < 1e-9, "origin form equals the pivot form")
    worst = max(worst, simd_length(direct - original))
  }
  check(worst <= 0.005, "direct R p + t returns every point within 0.5 cm: \(worst * 100) cm")
  check(simd_length(fit.originTranslation - fit.transform.translation) > 0.3, "translation about the pivot differs from the origin form by \(simd_length(fit.originTranslation - fit.transform.translation)) m")
  check(near(fit.transform.originTranslationCm.x, t.x * 100) && fit.transform.pivot.x > 20, "cm form and pivot present")
}

func testApplyingHeight() {
  let wall = LevelWall(id: 1, a: SIMD2(0, 0), b: SIMD2(4, 0), floorY: 0, height: 2.5,
                       openings: [LevelWallOpening(from: 1.0, to: 2.0, bottom: 0, top: 1.6)])
  var store = WallStore()
  for along in stride(from: 0.05, to: 4, by: 0.1) { for h in stride(from: 1.0, through: 2.2, by: 0.1) {
    store.add(SIMD3(along, h, 0), normal: SIMD3(0, 0, 1), seconds: 1, angularSpeed: 0)
  } }
  let base = levelRegister(store, walls: [wall]).walls[0].compatible
  let identity = store.applying(LevelRigid2D(), dy: 0)
  check(levelRegister(identity, walls: [wall]).walls[0].compatible == base, "dy 0 changes nothing")
  // Points lifted by 0.3 m: against a wall whose floor is 0.3 m higher they are exactly as before; against the old floor the
  // band and the opening are in the wrong place.
  let lifted = store.applying(LevelRigid2D(), dy: 0.3)
  var raised = wall; raised.floorY = 0.3
  check(levelRegister(lifted, walls: [raised]).walls[0].compatible == base, "height shift follows the floor Y")
  check(levelRegister(lifted, walls: [wall]).walls[0].compatible != base, "without the shift the band/opening misplace the points")
  check(Double(lifted.points[0].y) - Double(store.points[0].y) > 0.29 && near(Double(lifted.points[0].x), Double(store.points[0].x), 1e-6), "only Y moved")
}

func testWallStoreBucketCaps() {
  var store = WallStore(capacity: 8)   // 2 per time bucket
  var stored = 0
  for i in 0..<10 { if store.add(SIMD3(Double(i) * 0.1, 1, 0), normal: SIMD3(0, 0, 1), seconds: 1, angularSpeed: 0) { stored += 1 } }
  check(stored == 2 && store.capHitByBucket == [8, 0, 0, 0] && store.capHit == 8, "bucket 0 stops at capacity / 4: \(store.capHitByBucket)")
  check(store.add(SIMD3(5, 1, 0), normal: SIMD3(0, 0, 1), seconds: 95, angularSpeed: 0) && store.add(SIMD3(5.1, 1, 0), normal: SIMD3(0, 0, 1), seconds: 100, angularSpeed: 0), "late buckets keep their share")
  check(!store.add(SIMD3(9, 1, 0), normal: SIMD3(0, 0, 1), seconds: 31, angularSpeed: 0) || store.capHitByBucket[1] == 0, "bucket 1 independent")
  check(store.points.filter { $0.timeBucket == 3 }.count == 2, "bucket 3 holds two points")
  // Default capacity: 37 500 per bucket, 150 000 in all.
  var big = WallStore()
  for bucket in 0..<4 { for i in 0..<37_600 { big.add(SIMD3(Double(i % 400) * 0.05 + 0.01, Double(i / 400) * 0.05 + 0.01, 0), normal: SIMD3(0, 0, 1), seconds: Double(bucket) * 30 + 1, angularSpeed: 0) } }
  check(big.points.count == levelWallStoreCap && big.capHitByBucket == [100, 100, 100, 100], "default cap 150 000 as 4 x 37 500: \(big.capHitByBucket)")
}

func testCoarsePeakRecentre() {
  // Wall distances uniform over 5...15 cm: the coarse offset sits in the middle (about 10 cm), not pulled toward 0.
  let wall = LevelWall(id: 1, a: SIMD2(0, 0), b: SIMD2(4, 0), floorY: 0, height: 2.5)
  var rng = TestRandom(state: 8), store = WallStore()
  for _ in 0..<4000 { store.add(SIMD3(0.1 + rng.next() * 3.8, 1.05 + rng.next() * 1.1, 0.05 + rng.next() * 0.10), normal: SIMD3(0, 0, 1), seconds: 1, angularSpeed: 0) }
  let r = levelRegister(store, walls: [wall]).walls[0]
  check(abs(r.coarseOffsetCm - 10) <= 1.5 && near(r.matchedFraction, 1), "coarse offset \(r.coarseOffsetCm) cm, fraction \(r.matchedFraction)")
}

func testNegativeCellKeys() {
  var grid = LevelGrid()
  grid.addSample(x: -0.01, z: -0.06, y: 0, up: true, rangeM: 1, incidenceDeg: 0, tiltDeg: 0, tick: 0)   // floor: cell (-1, -2)
  grid.addSample(x: 0.01, z: 0.01, y: 0, up: true, rangeM: 1, incidenceDeg: 0, tiltDeg: 0, tick: 0)     // cell (0, 0)
  grid.addSample(x: -0.049, z: 0.049, y: 0, up: true, rangeM: 1, incidenceDeg: 0, tiltDeg: 0, tick: 0)  // cell (-1, 0)
  check(grid.cells.count == 3 && grid.cells[levelCellKey(ix: -1, iz: -2)!] != nil && grid.cells[levelCellKey(ix: -1, iz: 0)!] != nil, "negative coordinates floor to the lower cell, not truncate toward 0")
  for (ix, iz) in [(-1, -2), (-32768, 32767), (32767, -32768), (0, 0), (-1, 5)] {
    let back = levelCellIndex(levelCellKey(ix: ix, iz: iz)!)
    check(back.ix == ix && back.iz == iz, "key round trip \(ix),\(iz)")
  }
  check(levelCellKey(ix: 32768, iz: 0) == nil && levelCellKey(ix: 0, iz: -32769) == nil, "out of key range")
  let out = grid.serialized(floorY: 0).grid!
  check((out["origin"] as! [Int]) == [-1, -2] && out["cols"] as! Int == 2 && out["rows"] as! Int == 3, "origin of a grid with negative cells")
}

func testSlantedIsNeitherClass() {
  // A plane with a 45 degree normal (between the 15 degree up/down and wall classes): counted valid, never stored.
  let nn = SIMD3(0.0, sin(45.0 * Double.pi / 180), cos(45.0 * Double.pi / 180)), p0 = SIMD3(0.0, 0.5, -1.5)
  var grid = LevelGrid()
  grid.accumulate(frame(pose: pose(pitchDeg: 0, y: 1.5)) { _, _, dir, cam in
    Float(simd_dot(nn, p0 - cam) / simd_dot(nn, dir))
  }, stride: 2, tick: 0)
  check(grid.validSamples > 1000, "slanted surface produces valid samples: \(grid.validSamples)")
  check(grid.upSamples == 0 && grid.downSamples == 0 && grid.wallSamples == 0 && grid.cells.isEmpty && grid.walls.points.isEmpty, "a 45 degree surface is neither up/down nor wall")
  for deg in [20.0, 70.0] {
    let n2 = SIMD3(0.0, sin(deg * Double.pi / 180), cos(deg * Double.pi / 180))
    var g = LevelGrid()
    g.accumulate(frame(pose: pose(pitchDeg: 0, y: 1.5)) { _, _, dir, cam in Float(simd_dot(n2, p0 - cam) / simd_dot(n2, dir)) }, stride: 2, tick: 0)
    check(g.upSamples == 0 && g.wallSamples < g.validSamples / 10, "\(deg) degree surface: up \(g.upSamples) wall \(g.wallSamples) of \(g.validSamples)")
  }
}

func testHuberWeights() {
  // Zero displacement; on wall 0 a cluster of 40 % of its points sits 8 cm off the wall (inside the fine window).
  let walls = boxWalls(x0: 0, z0: 0)
  var rng = TestRandom(state: 4), counter = 0, store = WallStore()
  for w in walls { _ = fill(&store, wallPoints(w, by: LevelRigid2D(), random: &rng), counter: &counter) }
  let main = store.points.count / 4
  var extra = TestRandom(state: 9)
  let cluster = wallPoints(walls[0], by: LevelRigid2D(), heights: [1.08, 1.2, 1.32, 1.44, 1.56, 1.68, 1.8, 1.92], offset: 0.08, random: &extra)
  _ = fill(&store, Array(cluster.prefix(Int(Double(main) * 0.4))), counter: &counter)
  func shiftCm(_ delta: Double) -> Double {
    let f = levelFit(store, walls: walls, huberDelta: delta)
    return simd_length(f.originTranslation) * 100 + abs(f.transform.yawDeg) * 10
  }
  let huber = shiftCm(levelHuberDelta), plain = shiftCm(1e9)
  print("huber shift \(String(format: "%.3f", huber)) vs weight 1 \(String(format: "%.3f", plain))")
  check(plain > 1.0, "the cluster does pull an unweighted fit: \(plain)")
  check(huber < plain * 0.85 && huber < plain - 0.2, "Huber weights reduce the pull of off-wall points: \(huber) vs \(plain)")
}

func testAlongWallSlack() {
  let wall = LevelWall(id: 1, a: SIMD2(0, 0), b: SIMD2(4, 0), floorY: 0, height: 2.5)
  var store = WallStore()
  for along in [-0.5, -0.15, 2.0, 4.15, 4.5] { store.add(SIMD3(along, 1.5, 0), normal: SIMD3(0, 0, 1), seconds: 1, angularSpeed: 0) }
  let r = levelRegister(store, walls: [wall]).walls[0]
  check(r.compatible == 3 && r.matched == 3, "20 cm slack past the wall ends: -0.15 and 4.15 in, -0.5 and 4.5 out (\(r.compatible))")
}

func testFineWindow() {
  let wall = LevelWall(id: 1, a: SIMD2(0, 0), b: SIMD2(4, 0), floorY: 0, height: 2.5)
  var store = WallStore(), rng = TestRandom(state: 2)
  func cluster(_ count: Int, at s: Double) { for _ in 0..<count { store.add(SIMD3(0.1 + rng.next() * 3.8, 1.05 + rng.next() * 1.1, s), normal: SIMD3(0, 0, 1), seconds: 1, angularSpeed: 0) } }
  cluster(1500, at: 0.0); cluster(100, at: 0.08); cluster(100, at: 0.15)
  let r = levelRegister(store, walls: [wall]).walls[0]
  let near8 = store.points.filter { abs(Double($0.z) - 0.08) < 0.005 }.count
  let main = store.points.filter { abs(Double($0.z)) < 0.005 }.count
  check(r.compatible == store.points.count && r.matched == main + near8, "points 15 cm from the peak are not matched, 8 cm ones are: matched \(r.matched) of \(r.compatible)")
}

func testNits() {
  check(levelTimeBucket(seconds: 1e300) == 3 && levelTimeBucket(seconds: .greatestFiniteMagnitude) == 3 && levelTimeBucket(seconds: 89.9) == 2, "huge finite seconds clamp to the last bucket")
  var store = WallStore()
  store.add(SIMD3(0, 1, 0), normal: SIMD3(0, 0, 1), seconds: 1, angularSpeed: .nan)
  store.add(SIMD3(1, 1, 0), normal: SIMD3(0, 0, 1), seconds: 1, angularSpeed: 5)
  check(store.unknownSpeedCount == 1 && store.points[0].speedBucket == 0, "unknown speed: slowest bucket, counted separately")
  // `used` counts accepted samples: with no room for a cell nothing is used.
  var none = LevelGrid(cellCap: 0)
  let f = frame(pose: pose(pitchDeg: -90, y: 2)) { _, _, dir, cam in Float((0 - cam.y) / dir.y) }
  check(none.accumulate(f, stride: 2, tick: 0) == 0 && none.framesUsed == 0 && none.pointsUsed == 0 && none.cellCapHit > 1000 && none.upSamples > 1000, "refused samples are not 'used'")
  var some = LevelGrid()
  let taken = some.accumulate(f, stride: 2, tick: 0)
  check(taken == some.pointsUsed && taken == some.upSamples && taken > 1000, "accepted samples are used")
}

// MARK: - LV-1c: mode split, sparse sections, slope class (docs/tasks/mobile/LV-1c-grid-additions-stair-probe.md §2, §6)

func heights(_ pairs: [(Int, Int)]) -> [Int16] { pairs.flatMap { v, n in [Int16](repeating: Int16(v), count: n) } }

func testModeSplit() {
  // Bimodal: a tread and the floor under it, with a little noise.
  let low = [0, 5, -5, 0, 2, -2, 0, 3, -3, 0, 1, -1].map { Int16($0) }, high = low.map { $0 + 300 }
  let split = levelModeSplit(low + high)
  check(split != nil && split!.low.n == 12 && split!.high.n == 12 && near(split!.low.median, 0) && near(split!.high.median, 300), "bimodal splits 12/12: \(String(describing: split))")
  check(near(split!.low.mad, 1.5) && near(split!.high.mad, 1.5), "side MADs: \(split!.low.mad), \(split!.high.mad)")
  check(levelModeSplit(Array((low + high).reversed())) != nil, "input order does not matter")
  // Unimodal: tight (fails the 8 mm MAD gate), and a wide one that passes the MAD gate (17 mm) and the 20 mm gap (halves
  // 38.5 mm apart) but not the bimodality factor (side MADs about 9 mm: 54 mm needed).
  check(levelModeSplit(heights([(0, 8)])) == nil && levelModeSplit([0, 4, -4, 2, -2, 5, -5, 1, -1, 3].map { Int16($0) }) == nil, "tight unimodal: MAD gate")
  let wide = [-35, -26, -17, -9, 0, 9, 17, 26, 35].map { Int16($0) }
  check(levelModeSplit(wide) == nil, "wide unimodal: halves 38.5 mm apart, side MAD about 9 mm")
  // Stretched by 1.2 it still passes the MAD and gap gates (halves 46 mm apart) but is one wide spread, not two surfaces.
  check(levelModeSplit(wide.map { Int16(Double($0) * 1.2) }) == nil, "the same shape at 1.2x fails the bimodality factor")
  // False-mixed rate of UNIMODAL 24-height reservoirs (deterministic draws; a clumpy draw can look bimodal by chance).
  // Measured by the reviewer over 100 000 draws: Gaussian sigma 8 mm 0.02 %, 12 mm 0.8 %, 15 mm 1.9 %, >= 20 mm about
  // 3.0-3.2 %; uniform of width >= 60 mm 10.5 % (the known worst case: a flat top has no single mode).
  func falseRate(_ draws: Int, seed: UInt64, _ height: (inout TestRandom) -> Double) -> Double {
    var r = TestRandom(state: seed), mixed = 0
    for _ in 0..<draws { if levelModeSplit((0..<24).map { _ in Int16(height(&r).rounded()) }) != nil { mixed += 1 } }
    return Double(mixed) / Double(draws)
  }
  let gaussian30 = falseRate(5000, seed: 11) { $0.gauss() * 30 }, uniform60 = falseRate(5000, seed: 12) { $0.next() * 60 - 30 }
  check(gaussian30 < 0.05, "Gaussian sigma 30 mm false-mixed rate \(gaussian30)")
  check(uniform60 < 0.15, "uniform 60 mm false-mixed rate \(uniform60) (known worst case)")
  print("false-mixed rates over 5000 draws: Gaussian 30 mm \(gaussian30), uniform 60 mm \(uniform60)")
  // Two real surfaces with ~5 mm noise (MAD about 3) 150 mm apart are mixed.
  var rng2 = TestRandom(state: 5)
  let surfaces = (0..<24).map { Int16(($0 % 2 == 0 ? 0 : 150) + (rng2.gauss() * 5).rounded()) }
  let two = levelModeSplit(surfaces)
  check(two != nil && two!.low.n == 12 && two!.high.n == 12 && abs(two!.high.median - two!.low.median - 150) < 8 && max(two!.low.mad, two!.high.mad) < 8, "noisy two-surface reservoir is mixed: \(String(describing: two))")
  // The factor: sides with MAD 10 (heights m-10, m-10, m+10, m+10: MAD 10) need a gap of 60 mm.
  func sides(gap: Int) -> [Int16] { [-10, -10, 10, 10].map { Int16($0) } + [-10, -10, 10, 10].map { Int16($0 + gap) } }
  check(levelModeSplit(sides(gap: 59)) == nil, "gap 59 < 6 x MAD 10")
  check(levelModeSplit(sides(gap: 61)) != nil, "gap 61 >= 6 x MAD 10")
  // The MAD floor: a side MAD of 0 counts as 3 mm, so the bimodality limit is 18 mm and the 20 mm gap rule governs.
  check(levelModeSplit(heights([(0, 4), (20, 4)])) != nil && levelModeSplit(heights([(0, 4), (19, 4)])) == nil, "MAD floor leaves the 20 mm gap rule")
  // A surface seen twice with a drift (a second pass of a walk-up scan): 36 mm with ~4 mm noise and 25 mm with ~3 mm noise
  // are two modes; 15 mm is not (gap and MAD gates); a unimodal reservoir with MAD 10 mm is not.
  func twoPass(drift: Int, noise: Double, seed: UInt64) -> [Int16] {
    var r = TestRandom(state: seed)
    return (0..<24).map { Int16(($0 % 2 == 0 ? 0 : drift) + Int((r.gauss() * noise).rounded())) }
  }
  for seed in [1, 2, 3, 4, 5] as [UInt64] {
    let a = levelModeSplit(twoPass(drift: 36, noise: 4, seed: seed)), b = levelModeSplit(twoPass(drift: 25, noise: 3, seed: seed))
    check(a != nil && a!.low.n == 12 && abs(a!.high.median - a!.low.median - 36) < 5, "36 mm drift, 4 mm noise is mixed (seed \(seed))")
    check(b != nil && b!.low.n == 12 && abs(b!.high.median - b!.low.median - 25) < 5, "25 mm drift, 3 mm noise is mixed (seed \(seed))")
    check(levelModeSplit(twoPass(drift: 15, noise: 3, seed: seed)) == nil, "15 mm drift is not mixed (seed \(seed))")
  }
  let mad10 = [-25, -17, -12, -8, -3, 0, 0, 3, 8, 12, 17, 25].map { Int16($0) }
  check(levelModeSplit(mad10) == nil && levelModeSplit(mad10.map { Int16(Double($0) * 1.4) }) == nil, "unimodal MAD 10 mm (and 14 mm) is not mixed")
  // Short reservoir: 7 heights are never split; 8 are.
  check(levelModeSplit(heights([(0, 4), (100, 3)])) == nil, "7 heights")
  check(levelModeSplit(heights([(0, 4), (100, 4)])) != nil, "8 heights")
  check(levelModeSplit(heights([(0, 4), (100, 25)])) == nil, "more than the reservoir size is not a reservoir")
  // Equal halves; the exact split point of a tie is the FIRST maximum.
  let halves = levelModeSplit(heights([(0, 4), (100, 4)]))!
  check(halves.low.n == 4 && halves.high.n == 4 && near(halves.low.median, 0) && near(halves.high.median, 100) && halves.low.mad == 0, "equal halves")
  // 6 + 12 + 6 heights: the splits after 6 and after 18 score the same; the first one wins.
  let tie = levelModeSplit(heights([(0, 6), (100, 12), (200, 6)]))!
  check(tie.low.n == 6 && tie.high.n == 18 && near(tie.low.median, 0) && near(tie.high.median, 100), "tied splits: the first one wins \(tie)")
  // Each side needs 4 heights: a 3/5 reservoir and a lone far outlier are not mixed cells.
  check(levelModeSplit(heights([(0, 3), (100, 5)])) == nil, "3 + 5")
  check(levelModeSplit(heights([(0, 5), (3, 6), (500, 1)])) == nil, "an outlier takes the split alone")
  // The gap threshold: 19 mm is one mode, 20 mm is two (both pass the MAD gate: 9.5 / 10).
  check(levelModeSplit(heights([(0, 4), (19, 4)])) == nil, "19 mm apart")
  check(levelModeSplit(heights([(0, 4), (20, 4)])) != nil, "20 mm apart")
  // Medians can end in .5.
  let odd = levelModeSplit([0, 1, 0, 1, 100, 101, 100, 101].map { Int16($0) })!
  check(near(odd.low.median, 0.5) && near(odd.high.median, 100.5), "half-mm medians")
  print("mode split ok")
}

/// Cells in row-major order (iz first): five 1-sample cells, then (iz 1) a mixed-up cell, a plain cell and a mixed-down cell.
func mixedGrid(thin: Bool) -> LevelGrid {
  var grid = LevelGrid()
  if thin { for ix in 0..<5 { grid.addSample(x: Double(ix) * 0.05 + 0.02, z: 0.02, y: 0, up: true, rangeM: 2, incidenceDeg: 5, tiltDeg: 0, tick: 1) } }
  for k in 0..<24 {   // a tread and the floor under it: 12 samples at 0 and 12 at +30 cm
    grid.addSample(x: 0.02, z: 0.07, y: k % 2 == 0 ? 0 : 0.3, up: true, rangeM: 2, incidenceDeg: 5, tiltDeg: 0, tick: 2 + k)
  }
  for k in 0..<5 { grid.addSample(x: 0.07, z: 0.07, y: 0.1, up: true, rangeM: 2, incidenceDeg: 5, tiltDeg: 0, tick: 2 + k) }
  for k in 0..<16 {   // a ceiling and its frame: 8 samples at 2.5 m and 8 at 2.54 m (40 mm)
    grid.addSample(x: 0.12, z: 0.07, y: k % 2 == 0 ? 2.5 : 2.54, up: false, rangeM: 2, incidenceDeg: 5, tiltDeg: 3, tick: 2 + k)
  }
  return grid
}

func absoluteCell(_ g: [String: Any], row: Int) -> (ix: Int, iz: Int) {
  let origin = g["origin"] as! [Int]
  return (origin[0] + (g["ix"] as! [Int])[row], origin[1] + (g["iz"] as! [Int])[row])
}

func testSparseSections() {
  let names = ["row", "lowMm", "lowMadMm", "lowN", "highMm", "highMadMm", "highN"]
  let full = mixedGrid(thin: true).serialized(floorY: 0, maxBytes: .max)
  let g = full.grid!
  let up = g["mixedUp"] as! [String: [Int]], down = g["mixedDown"] as! [String: [Int]]
  check(Set(up.keys) == Set(names) && Set(down.keys) == Set(names), "section keys")
  check(up["row"]! == [5] && up["lowMm"]! == [0] && up["lowMadMm"]! == [0] && up["lowN"]! == [12] && up["highMm"]! == [300] && up["highMadMm"]! == [0] && up["highN"]! == [12], "mixed up cell: \(up)")
  check(down["row"]! == [7] && down["lowMm"]! == [2500] && down["highMm"]! == [2540] && down["lowN"]! == [8] && down["highN"]! == [8], "mixed down cell: \(down)")
  check(absoluteCell(g, row: 5) == (0, 1) && absoluteCell(g, row: 7) == (2, 1), "rows index the kept key list")
  check(full.mixedCells == 2 && full.cellsKept == 8, "two mixed cells of eight kept")
  check((g["slope"] as! [String: [Int]]).values.allSatisfy { $0.isEmpty }, "no slope cells: the section is present and empty")
  check(["ix", "iz", "upCount", "upMedianMm", "upMadMm", "downCount", "downMedianMm", "downMadMm", "downTiltDeciDeg", "rangeCm", "incidenceDeg", "firstTick", "lastTick"].allSatisfy { (g[$0] as? [Int])?.count == 8 }, "the 13 columns are unchanged")
  // Heights share the floor shift; MADs and counts do not move.
  let shifted = mixedGrid(thin: true).serialized(floorY: -0.5, maxBytes: .max).grid!
  let su = shifted["mixedUp"] as! [String: [Int]]
  check(su["lowMm"]! == [500] && su["highMm"]! == [800] && su["lowMadMm"]! == [0] && su["lowN"]! == [12], "shifted heights: \(su)")
  // Deterministic.
  check(NSDictionary(dictionary: g).isEqual(to: mixedGrid(thin: true).serialized(floorY: 0, maxBytes: .max).grid!), "same input, same grid")

  // Byte accounting: measured on the JSON with the sections; the sections count against the cap.
  check((try! JSONSerialization.data(withJSONObject: g)).count == full.gridBytes && full.gridBytesMeasured, "gridBytes is the measured JSON")
  var stripped = g
  for key in ["mixedUp", "mixedDown", "slope"] { stripped.removeValue(forKey: key) }
  let strippedBytes = (try! JSONSerialization.data(withJSONObject: stripped)).count
  check(strippedBytes < full.gridBytes, "the sections add bytes")
  let plain = mixedGrid(thin: false)   // all cells have >= 3 samples: nothing to trim
  let plainBytes = plain.serialized(floorY: 0, maxBytes: .max).gridBytes
  var plainStripped = plain.serialized(floorY: 0, maxBytes: .max).grid!
  for key in ["mixedUp", "mixedDown", "slope"] { plainStripped.removeValue(forKey: key) }
  let plainStrippedBytes = (try! JSONSerialization.data(withJSONObject: plainStripped)).count
  check(plainStrippedBytes < plainBytes && plain.serialized(floorY: 0, maxBytes: plainBytes).gridDropped == false, "fits at its own size")
  check(plain.serialized(floorY: 0, maxBytes: plainStrippedBytes).gridDropped, "a cap that the 13 columns alone would meet drops the grid: the sections count")

  // The second build attempt (cells under 3 samples removed) numbers its rows over its own kept list.
  let trimmed = mixedGrid(thin: true).serialized(floorY: 0, maxBytes: plainBytes)
  check(!trimmed.gridDropped && !trimmed.sectionsDropped && trimmed.cellsKept == 3 && trimmed.cellsTotal == 8 && trimmed.gridBytes == plainBytes, "second attempt: 3 cells kept, \(trimmed.gridBytes) vs \(plainBytes) bytes")
  let tg = trimmed.grid!
  let tu = tg["mixedUp"] as! [String: [Int]], td = tg["mixedDown"] as! [String: [Int]]
  check(tu["row"]! == [0] && td["row"]! == [2], "rows renumbered: up \(tu["row"]!), down \(td["row"]!)")
  check(absoluteCell(tg, row: 0) == (0, 1) && absoluteCell(tg, row: 2) == (2, 1), "the same cells, found through the new rows")
  check(trimmed.mixedCells == 2, "mixed cells counted over the kept cells")
  check(!full.sectionsDropped, "nothing dropped when it all fits")

  // Third attempt: the sections are emptied (still present) before the grid is dropped; the 13 columns are intact.
  // `plain` has no thin cells, so there is no second key list to try (no identical rebuild).
  let emptied = plain.serialized(floorY: 0, maxBytes: plainBytes - 1)
  check(!emptied.gridDropped && emptied.sectionsDropped && emptied.mixedCells == 0 && emptied.cellsKept == 3 && emptied.gridBytesMeasured && emptied.gridBytes < plainBytes, "sections emptied: \(emptied.gridBytes) < \(plainBytes)")
  let eg = emptied.grid!
  check(["mixedUp", "mixedDown"].allSatisfy { (eg[$0] as! [String: [Int]]).values.allSatisfy { $0.isEmpty } } && (eg["slope"] as! [String: [Int]]).values.allSatisfy { $0.isEmpty }, "the three sections are present and empty")
  let pg = plain.serialized(floorY: 0, maxBytes: .max).grid!
  check(["ix", "iz", "upCount", "upMedianMm", "upMadMm", "downCount", "downMedianMm", "downMadMm", "downTiltDeciDeg", "rangeCm", "incidenceDeg", "firstTick", "lastTick"].allSatisfy { (eg[$0] as! [Int]) == (pg[$0] as! [Int]) }, "the 13 columns are identical with and without sections")
  check((try! JSONSerialization.data(withJSONObject: eg)).count == emptied.gridBytes, "emptied grid: gridBytes is the measured JSON")
  // The same with thin cells present: filter first (still over), then empty the sections, on the thick key list.
  let both = mixedGrid(thin: true).serialized(floorY: 0, maxBytes: plainBytes - 1)
  check(!both.gridDropped && both.sectionsDropped && both.cellsKept == 3 && both.cellsTotal == 8 && both.gridBytes == emptied.gridBytes, "thin cells removed and sections emptied: \(both.gridBytes)")
  // Last: the grid is dropped when even the emptied grid does not fit.
  let dropped = mixedGrid(thin: true).serialized(floorY: 0, maxBytes: emptied.gridBytes - 1)
  check(dropped.gridDropped && dropped.grid == nil && dropped.mixedCells == 0 && !dropped.sectionsDropped && dropped.gridBytesMeasured, "dropped grid reports no mixed cells")
  check(!plain.serialized(floorY: 0, maxBytes: emptied.gridBytes).gridDropped, "the emptied size itself fits")
  print("sparse sections ok: \(full.gridBytes) bytes (\(strippedBytes) without the sections)")
}

/// A camera 1 m below a plane that faces down, tilted `tilt` degrees from straight down, its normal toward +Z (azimuth 0).
func slopeFrame(tiltDeg: Double) -> DepthFrameCopy {
  let t = tiltDeg * Double.pi / 180
  let nn = SIMD3(0.0, -cos(t), sin(t)), p0 = SIMD3(0.0, 2.5, -1.5)
  return frame(pose: pose(pitchDeg: 45, y: 1.5)) { _, _, dir, cam in Float(simd_dot(nn, p0 - cam) / simd_dot(nn, dir)) }
}

func testSlopeClass() {
  // The class function at the 15 and 75 degree edges (tilt from straight down, normal toward the camera).
  func cls(_ tilt: Double) -> LevelSurfaceClass { levelClassify(ny: -cos(tilt * Double.pi / 180)) }
  check(cls(14) == .down && cls(16) == .slope && cls(74) == .slope && cls(76) == .wall && cls(0) == .down && cls(90) == .wall, "14 down, 16 slope, 74 slope, 76 wall")
  check(levelClassify(ny: cos(45 * Double.pi / 180)) == .other && levelClassify(ny: 1) == .up && levelClassify(ny: 0) == .wall, "up-facing slants are none of the classes")
  // And on real frames, ceiling planes at those tilts.
  for (tilt, expectSlope) in [(14.0, false), (16.0, true), (74.0, true), (76.0, false)] {
    var grid = LevelGrid()
    let used = grid.accumulate(slopeFrame(tiltDeg: tilt), stride: 2, tick: 0)
    check(grid.validSamples > 500, "\(tilt) degrees: valid samples \(grid.validSamples)")
    if expectSlope {
      check(grid.slopeSamples > 500 && grid.downSamples == 0 && grid.wallSamples == 0 && grid.upSamples == 0, "\(tilt) degrees is slope: \(grid.slopeSamples) down \(grid.downSamples) wall \(grid.wallSamples)")
      check(used == grid.pointsUsed && used > 0 && used <= grid.slopeSamples && grid.slopeCells > 100, "slope samples are taken points: \(used)")
      let slope = grid.serialized(floorY: 0).grid!["slope"] as! [String: [Int]]
      let tilts = slope["tiltDeciDeg"]!, az = slope["azimuthDeg"]!
      check(slope["row"]!.count == grid.slopeCells && tilts.allSatisfy { abs($0 - Int(tilt * 10)) <= 5 } && az.allSatisfy { abs($0) <= 1 }, "serialized tilt \(Set(tilts)), azimuth \(Set(az)) (+Z = 0)")
      check(slope["count"]!.allSatisfy { $0 >= levelSlopeMinSamples } && levelSlopeMinSamples == 5, "only cells with >= 5 slope samples are serialized")
    } else {
      check(grid.slopeSamples == 0 && (tilt < 15 ? grid.downSamples > 500 : grid.wallSamples > 100), "\(tilt) degrees is not slope: down \(grid.downSamples) wall \(grid.wallSamples)")
    }
  }
}

func testSlopeCells() {
  // Azimuth is the circular mean: 179 and -179 degrees average to 180, not 0.
  var grid = LevelGrid()
  func add(_ x: Double, _ azimuthDeg: Double, _ y: Double = 2.0, tilt: Double = 40) {
    let a = azimuthDeg * Double.pi / 180
    check(grid.addSlopeSample(x: x, z: 0.02, y: y, rangeM: 2.2, incidenceDeg: 25, tiltDeg: tilt, nx: sin(a), nz: cos(a), tick: 3), "slope sample taken")
  }
  for az in [179.0, -179.0, 179.0, -179.0, 179.0] { add(0.02, az) }
  for az in [10.0, 20.0, 30.0, 10.0, 30.0] { add(0.07, az) }
  for az in [90.0, 90.0, 90.0, 90.0, 90.0] { add(0.12, az) }
  for az in [-170.0, 170.0, -170.0, 170.0, -170.0, 170.0] { add(0.17, az, tilt: 20) }
  let g = grid.serialized(floorY: 0).grid!
  let s = g["slope"] as! [String: [Int]]
  func angular(_ a: Int, _ b: Int) -> Int { let d = abs(a - b) % 360; return min(d, 360 - d) }
  check(s["row"]! == [0, 1, 2, 3] && s["count"]! == [5, 5, 5, 6], "four slope cells: \(s["count"]!)")
  let az = s["azimuthDeg"]!
  check(angular(az[0], 180) <= 1 && angular(az[1], 20) <= 1 && angular(az[2], 90) <= 1 && angular(az[3], 180) <= 1, "circular mean azimuths \(az)")
  check(az.allSatisfy { $0 > -180 && $0 <= 180 }, "azimuth range (-180, 180]")
  check(s["tiltDeciDeg"]! == [400, 400, 400, 200], "mean tilt in tenths of a degree: \(s["tiltDeciDeg"]!)")

  // A slope-only cell: total includes the slope samples, so the means are finite (no NaN from a zero divisor).
  let key = levelCellKey(ix: 0, iz: 0)!
  let cell = grid.cells[key]!
  check(cell.upCount == 0 && cell.downCount == 0 && cell.slopeCount == 5 && cell.total == 5, "slope-only cell, total 5")
  check(near(Double(cell.rangeCmSum) / Double(cell.total), 220, 0.01) && near(Double(cell.incidenceDegSum) / Double(cell.total), 25, 0.01), "means include the slope samples")
  let out = grid.serialized(floorY: 0)
  check(out.nonFinite == 0 && (g["rangeCm"] as! [Int])[0] == 220 && (g["incidenceDeg"] as! [Int])[0] == 25 && (g["upMedianMm"] as! [Int])[0] == levelGridSentinel && (g["downTiltDeciDeg"] as! [Int])[0] == levelGridSentinel, "slope-only cell serializes finite means and sentinels for the absent surfaces")
  check((g["upCount"] as! [Int])[0] == 0 && grid.summaries(floorY: 0).allSatisfy { $0.rangeCm.isFinite && $0.upMedianMm == nil && $0.downMedianMm == nil }, "summaries are finite, without up/down medians")
  check(levelHistograms(grid.summaries(floorY: 0)).range.isEmpty, "slope-only cells add no zero-weight range bins")
  check(grid.slopeCells == 4, "slopeCells counts cells with >= 5 slope samples")
  grid.addSlopeSample(x: 0.52, z: 0.02, y: 2, rangeM: 2, incidenceDeg: 25, tiltDeg: 40, nx: 0, nz: 1, tick: 3)
  for _ in 0..<3 { grid.addSlopeSample(x: 0.52, z: 0.02, y: 2, rangeM: 2, incidenceDeg: 25, tiltDeg: 40, nx: 0, nz: 1, tick: 3) }
  check(grid.cells[levelCellKey(ix: 10, iz: 0)!]!.slopeCount == 4 && grid.slopeCells == 4 && (grid.serialized(floorY: 0).grid!["slope"] as! [String: [Int]])["row"]!.count == 4, "4 slope samples: neither serialized nor counted")
  // Slope samples join a cell that also has floor samples; the total counts both.
  for k in 0..<3 { grid.addSample(x: 0.02, z: 0.02, y: 0.01 * Double(k), up: true, rangeM: 1, incidenceDeg: 5, tiltDeg: 0, tick: 9) }
  check(grid.cells[key]!.total == 8 && (grid.serialized(floorY: 0).grid!["upCount"] as! [Int]).first == 3, "up and slope samples in one cell")

  // Lazy reservoir: two stray slope samples cost count and sums only and are not serialized; the third starts it.
  var lazy = LevelGrid()
  let k0 = levelCellKey(ix: 0, iz: 0)!
  lazy.addSlopeSample(x: 0.02, z: 0.02, y: 2.0, rangeM: 2, incidenceDeg: 20, tiltDeg: 30, nx: 0, nz: 1, tick: 1)
  lazy.addSlopeSample(x: 0.02, z: 0.02, y: 2.1, rangeM: 2, incidenceDeg: 20, tiltDeg: 30, nx: 0, nz: 1, tick: 2)
  check(lazy.cells[k0]!.slopeCount == 2 && lazy.slopes[k0]!.heights.isEmpty && lazy.slopes[k0]!.heights.capacity == 0, "2 samples: no reservoir")
  check((lazy.serialized(floorY: 0).grid!["slope"] as! [String: [Int]])["row"]!.isEmpty && lazy.slopeCells == 0, "2 samples: not serialized")
  lazy.addSlopeSample(x: 0.02, z: 0.02, y: 2.3, rangeM: 2, incidenceDeg: 20, tiltDeg: 30, nx: 0, nz: 1, tick: 3)
  check(lazy.slopes[k0]!.heights == [2300] && lazy.slopeCells == 0 && (lazy.serialized(floorY: 0).grid!["slope"] as! [String: [Int]])["row"]!.isEmpty, "the reservoir starts at the third sample, but 3 samples are not serialized")
  lazy.addSlopeSample(x: 0.02, z: 0.02, y: 2.4, rangeM: 2, incidenceDeg: 20, tiltDeg: 30, nx: 0, nz: 1, tick: 3)
  lazy.addSlopeSample(x: 0.02, z: 0.02, y: 2.5, rangeM: 2, incidenceDeg: 20, tiltDeg: 30, nx: 0, nz: 1, tick: 3)
  let fifth = lazy.serialized(floorY: 0).grid!["slope"] as! [String: [Int]]
  check(lazy.slopes[k0]!.heights == [2300, 2400, 2500] && lazy.slopeCells == 1 && fifth["row"]! == [0] && fifth["count"]! == [5] && fifth["medianMm"]! == [2400] && fifth["madMm"]! == [100], "the fifth sample serializes it with 3 heights: \(fifth)")
  for k in 0..<200 { lazy.addSlopeSample(x: 0.02, z: 0.02, y: 2.0 + 0.001 * Double(k), rangeM: 2, incidenceDeg: 20, tiltDeg: 30, nx: 0, nz: 1, tick: 4) }
  check(lazy.slopes[k0]!.heights.count == levelReservoirSize && lazy.cells[k0]!.slopeCount == 205, "reservoir capped at 24")
  var again = LevelGrid()
  again.addSlopeSample(x: 0.02, z: 0.02, y: 2.0, rangeM: 2, incidenceDeg: 20, tiltDeg: 30, nx: 0, nz: 1, tick: 1)
  again.addSlopeSample(x: 0.02, z: 0.02, y: 2.1, rangeM: 2, incidenceDeg: 20, tiltDeg: 30, nx: 0, nz: 1, tick: 2)
  again.addSlopeSample(x: 0.02, z: 0.02, y: 2.3, rangeM: 2, incidenceDeg: 20, tiltDeg: 30, nx: 0, nz: 1, tick: 3)
  again.addSlopeSample(x: 0.02, z: 0.02, y: 2.4, rangeM: 2, incidenceDeg: 20, tiltDeg: 30, nx: 0, nz: 1, tick: 3)
  again.addSlopeSample(x: 0.02, z: 0.02, y: 2.5, rangeM: 2, incidenceDeg: 20, tiltDeg: 30, nx: 0, nz: 1, tick: 3)
  for k in 0..<200 { again.addSlopeSample(x: 0.02, z: 0.02, y: 2.0 + 0.001 * Double(k), rangeM: 2, incidenceDeg: 20, tiltDeg: 30, nx: 0, nz: 1, tick: 4) }
  check(again.slopes[k0]!.heights == lazy.slopes[k0]!.heights, "the reservoir slots are deterministic")

  // Refused input: non-finite, no horizontal normal, off range.
  var bad = LevelGrid()
  check(!bad.addSlopeSample(x: .nan, z: 0, y: 2, rangeM: 1, incidenceDeg: 0, tiltDeg: 30, nx: 0, nz: 1, tick: 0)
        && !bad.addSlopeSample(x: 0, z: 0, y: 2, rangeM: 1, incidenceDeg: 0, tiltDeg: 30, nx: 0, nz: 0, tick: 0)
        && !bad.addSlopeSample(x: 0, z: 0, y: 2, rangeM: 1, incidenceDeg: 0, tiltDeg: .infinity, nx: 0, nz: 1, tick: 0)
        && !bad.addSlopeSample(x: 0, z: 0, y: 40, rangeM: 1, incidenceDeg: 0, tiltDeg: 30, nx: 0, nz: 1, tick: 0)
        && bad.cells.isEmpty && bad.heightOutOfRange == 1, "bad slope samples refused")

  // Non-finite sums are written as the sentinel and counted.
  var poisoned = grid
  poisoned.slopes[levelCellKey(ix: 1, iz: 0)!]!.tiltDegSum = .nan
  poisoned.slopes[levelCellKey(ix: 2, iz: 0)!]!.sinSum = .nan
  let p = poisoned.serialized(floorY: 0), ps = p.grid!["slope"] as! [String: [Int]]
  check(p.nonFinite == 2 && ps["tiltDeciDeg"]![1] == levelGridSentinel && ps["azimuthDeg"]![2] == levelGridSentinel && ps["tiltDeciDeg"]![0] == 400, "non-finite slope sums -> sentinel, counted: \(p.nonFinite)")
  print("slope cells ok")
}

func testSlopeOnlyColumns() {
  // What an old reader meets in the 13 columns for a cell that only saw slope samples.
  var grid = LevelGrid()
  for k in 0..<5 { grid.addSlopeSample(x: 0.02, z: 0.02, y: 2.2, rangeM: 2.4, incidenceDeg: 31, tiltDeg: 35, nx: 1, nz: 0, tick: 7 + k) }
  let out = grid.serialized(floorY: 0), g = out.grid!
  func col(_ name: String) -> [Int] { g[name] as! [Int] }
  let names = ["ix", "iz", "upCount", "upMedianMm", "upMadMm", "downCount", "downMedianMm", "downMadMm", "downTiltDeciDeg", "rangeCm", "incidenceDeg", "firstTick", "lastTick"]
  check(names.allSatisfy { col($0).count == 1 } && out.nonFinite == 0, "one row in each of the 13 columns")
  check(col("upCount") == [0] && col("downCount") == [0], "no up or down samples")
  check([col("upMedianMm"), col("upMadMm"), col("downMedianMm"), col("downMadMm"), col("downTiltDeciDeg")].allSatisfy { $0 == [levelGridSentinel] }, "absent surfaces are the sentinel")
  check(col("rangeCm") == [240] && col("incidenceDeg") == [31] && col("firstTick") == [7] && col("lastTick") == [11], "finite means over the slope samples, ticks")
}

func testSlopeCapShare() {
  // The 80 % rule on a cap of 10 cells: a slope sample may create a cell only while fewer than 8 exist.
  var grid = LevelGrid(cellCap: 10)
  for i in 0..<8 { check(grid.addSlopeSample(x: Double(i) * 0.05 + 0.02, z: 0.02, y: 2, rangeM: 2, incidenceDeg: 5, tiltDeg: 30, nx: 0, nz: 1, tick: 0), "slope cell \(i)") }
  check(grid.cells.count == 8, "8 cells")
  check(!grid.addSlopeSample(x: 0.5, z: 0.02, y: 2, rangeM: 2, incidenceDeg: 5, tiltDeg: 30, nx: 0, nz: 1, tick: 0) && grid.slopeSamplesRefused == 1 && grid.cellCapHit == 0 && grid.cells.count == 8, "the 9th slope cell is refused, not counted as a cap hit")
  check(grid.addSlopeSample(x: 0.02, z: 0.02, y: 2, rangeM: 2, incidenceDeg: 5, tiltDeg: 30, nx: 0, nz: 1, tick: 0) && grid.cells.count == 8, "an existing slope cell keeps taking samples")
  check(grid.addSample(x: 0.5, z: 0.02, y: 0, up: true, rangeM: 2, incidenceDeg: 5, tiltDeg: 0, tick: 0) && grid.addSample(x: 0.55, z: 0.02, y: 0, up: true, rangeM: 2, incidenceDeg: 5, tiltDeg: 0, tick: 0) && grid.cells.count == 10, "floor and ceiling cells use the rest of the cap")
  check(!grid.addSample(x: 0.62, z: 0.02, y: 0, up: true, rangeM: 2, incidenceDeg: 5, tiltDeg: 0, tick: 0) && grid.cellCapHit == 1, "the hard cap still counts")
  check(grid.addSlopeSample(x: 0.5, z: 0.02, y: 2, rangeM: 2, incidenceDeg: 5, tiltDeg: 30, nx: 0, nz: 1, tick: 0), "above 80 %, a slope sample still joins an existing floor cell")
  // At the real cap: 96 000 slope cells fit, the next is refused.
  var big = LevelGrid()
  var taken = 0
  for ix in 0..<400 { for iz in 0..<250 where big.addSlopeSample(x: Double(ix) * 0.05 + 0.025, z: Double(iz) * 0.05 + 0.025, y: 2, rangeM: 2, incidenceDeg: 5, tiltDeg: 30, nx: 1, nz: 0, tick: 0) { taken += 1 } }
  check(taken == levelGridCellCap * 8 / 10 && big.cells.count == 96_000 && big.slopeSamplesRefused == 400 * 250 - 96_000 && big.cellCapHit == 0, "80 % of 120 000: \(taken)")
  // The cell record stays 48 bytes (the slope sums live beside it).
  check(MemoryLayout<LevelGridCell>.stride == 48, "LevelGridCell stride \(MemoryLayout<LevelGridCell>.stride)")
  print("slope cap share ok")
}

func footprintMB() -> Double {
  var info = task_vm_info_data_t()
  var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
  let r = withUnsafeMutablePointer(to: &info) { $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) } }
  return r == KERN_SUCCESS ? Double(info.phys_footprint) / 1_048_576 : -1
}

func testMemoryAtCap() {
  // 120 000 cells with 30 samples each (24 up-facing, 6 down-facing per cell: both reservoirs allocated).
  let before = footprintMB()
  var grid = LevelGrid()
  for k in 0..<30 { for ix in 0..<400 { for iz in 0..<300 {
    grid.addSample(x: Double(ix) * 0.05 + 0.025, z: Double(iz) * 0.05 + 0.025, y: -1.5 + 0.001 * Double((ix * 7 + iz * 3 + k) % 50), up: k % 5 != 0, rangeM: 2.8, incidenceDeg: 35, tiltDeg: 4, tick: 100 + k * 7)
  } } }
  let delta = footprintMB() - before
  check(grid.cells.count == levelGridCellCap, "cap reached")
  print("memory at the cap: 120 000 cells x 30 samples (both surfaces): footprint +\(String(format: "%.1f", delta)) MB")
  check(delta < 50, "footprint at the cell cap stays under 50 MB: \(delta)")
  withExtendedLifetime(grid) {}
}

// MARK: - LV-1d: side-aware, nearest-wall matching with a 200-point minimum

func lv1dPoints(_ store: inout WallStore, along: ClosedRange<Double>, z: Double, nz: Double, step: Double = 0.06, x: Double = 0,
                heights: [Double] = Array(stride(from: 1.05, through: 2.15, by: 0.06)), rng: inout TestRandom) -> Int {
  var n = 0
  for a in stride(from: along.lowerBound, through: along.upperBound, by: step) { for h in heights {
    if store.add(SIMD3(x + a, h, z + (rng.next() - 0.5) * 0.01), normal: SIMD3(0, 0, nz), seconds: Double(n % 100), angularSpeed: 0) { n += 1 }
  } }
  return n
}

func testSideAwareParallelWalls() {
  // Two parallel walls 1.3 m apart (A: z = 0 facing +Z; B: z = 1.3 facing -Z, the room between), points from both faces.
  let a = LevelWall(id: 1, a: SIMD2(0, 0), b: SIMD2(4, 0), floorY: 0, height: 2.5)
  let b = LevelWall(id: 2, a: SIMD2(4, 1.3), b: SIMD2(0, 1.3), floorY: 0, height: 2.5)
  var rng = TestRandom(state: 41), store = WallStore()
  let na = lv1dPoints(&store, along: 0.1...3.9, z: 0, nz: 1, rng: &rng), nb = lv1dPoints(&store, along: 0.1...3.9, z: 1.3, nz: -1, rng: &rng)
  let r = levelRegister(store, walls: [a, b])
  check(r.walls[0].compatible == na && r.walls[1].compatible == nb, "each wall takes only its own face: \(r.walls.map { $0.compatible }) vs \(na), \(nb)")
  check(r.walls[0].rejectedOppositeSide == nb && r.walls[1].rejectedOppositeSide == na, "the other face is counted as rejected, not matched")
  check(r.walls.allSatisfy { abs($0.all.peakCm) < 0.3 && $0.counted && $0.roomSide == 1 }, "peaks on the wall: \(r.walls.map { $0.all.peakCm })")
  // The same walls, back-facing normals on A's own plane: refused (signed dot, not abs).
  var back = WallStore()
  _ = lv1dPoints(&back, along: 0.1...3.9, z: 0, nz: -1, rng: &rng)
  check(levelRegister(back, walls: [a, b]).walls[0].compatible == 0, "points on the plane but facing away from the room are not matched")
  // A box given clockwise (wall normals point out): the room side comes from the other walls, inward-facing points still match.
  let ccw = boxWalls(x0: 0, z0: 0), cw = ccw.reversed().map { LevelWall(id: $0.id, a: $0.b, b: $0.a, floorY: 0, height: 2.5) }
  var boxStore = WallStore(), rb = TestRandom(state: 42), counter = 0
  for w in ccw { _ = fill(&boxStore, wallPoints(w, by: LevelRigid2D(), random: &rb), counter: &counter) }
  let rc = levelRegister(boxStore, walls: ccw), rw = levelRegister(boxStore, walls: cw)
  check(rc.walls.allSatisfy { $0.roomSide == 1 } && rw.walls.allSatisfy { $0.roomSide == -1 }, "room side: ccw \(rc.walls.map { $0.roomSide }) cw \(rw.walls.map { $0.roomSide })")
  check(rc.compatible == rw.compatible && rc.compatible == boxStore.points.count, "clockwise walls match the same points")
  // Nearest compatible wall: A' 0.2 m in front of A on the same side; points 5 cm off A' are A''s only.
  let a2 = LevelWall(id: 3, a: SIMD2(0, 0.2), b: SIMD2(4, 0.2), floorY: 0, height: 2.5)
  var near = WallStore()
  let nn = lv1dPoints(&near, along: 0.1...3.9, z: 0.15, nz: 1, rng: &rng)
  let rn = levelRegister(near, walls: [a, a2])
  check(rn.walls[0].compatible == 0 && rn.walls[1].compatible == nn && rn.walls[0].reassigned == nn, "a point goes to the nearest compatible wall only: \(rn.walls.map { ($0.compatible, $0.reassigned) })")
  print("side-aware parallel walls ok")
}

func testCabinetFaceAndBand() {
  let wall = LevelWall(id: 1, a: SIMD2(0, 0), b: SIMD2(4, 0), floorY: 0, height: 2.5)
  var rng = TestRandom(state: 43), store = WallStore()
  let nw = lv1dPoints(&store, along: 0.1...3.9, z: 0, nz: 1, rng: &rng)
  let nc = lv1dPoints(&store, along: 0.1...3.9, z: 0.31, nz: 1, step: 0.05, rng: &rng)
  let r = levelRegister(store, walls: [wall]).walls[0]
  check(r.compatible == nw && abs(r.all.peakCm) < 0.3 && r.rejectedOppositeSide == nc, "cabinet face 31 cm in front is outside the band (\(levelSideFront) m): \(r.compatible) vs \(nw)")
  // The band constants document the gate: a front limit of 0.35 m takes the cabinet face into the compatible set.
  let wide = levelRegister(store, walls: [wall], band: (levelSideBehind, 0.35)).walls[0]
  check(wide.compatible == nw + nc && wide.rejectedOppositeSide == 0, "with a 0.35 m band the cabinet face is compatible: \(wide.compatible)")
  check(levelSideFront < 0.31 && levelSideBehind == 0.25, "constants: front \(levelSideFront) behind \(levelSideBehind)")
  // Points 20 cm in front (inside) and 20 cm behind (inside the behind limit) stay compatible: misregistration still acquires.
  var shifted = WallStore()
  let ns = lv1dPoints(&shifted, along: 0.1...3.9, z: -0.2, nz: 1, rng: &rng)
  check(levelRegister(shifted, walls: [wall]).walls[0].compatible == ns, "a 20 cm misregistration still matches")
  print("cabinet face and band ok")
}

func testMinimumWallMatches() {
  check(levelMinWallMatches == 200, "the spec gate")
  let walls = boxWalls(x0: 0, z0: 0)
  var rng = TestRandom(state: 44), counter = 0, store = WallStore()
  for w in walls { _ = fill(&store, wallPoints(w, by: LevelRigid2D(), random: &rng), counter: &counter) }
  let base = store
  // A fifth wall (a partition inside the room, normal -X) with 150 points, 12 cm off its line (it would pull an unprotected fit).
  let tiny = LevelWall(id: 9, a: SIMD2(2, 0.5), b: SIMD2(2, 2.5), floorY: 0, height: 2.5)
  var withTiny = store, k = 0
  for i in 0..<150 where withTiny.add(SIMD3(2.12, 1.05 + Double(i / 50) * 0.3, 0.55 + Double(i % 50) * 0.036), normal: SIMD3(-1, 0, 0), seconds: 1, angularSpeed: 0) { k += 1 }
  check(k >= 100, "tiny wall points stored: \(k)")
  let all = walls + [tiny]
  let r = levelRegister(withTiny, walls: all)
  let t = r.walls[4]
  check(t.id == 9 && t.compatible > 0 && !t.counted && r.smallWalls >= 1, "the small wall is reported but does not count: \(t.matched), small \(r.smallWalls)")
  let clean = levelRegister(base, walls: walls)
  check(r.walls[0..<4].map { $0.matched } == clean.walls.map { $0.matched } && r.matched == clean.matched, "the small wall changes no other wall or total")
  check(r.matched == r.walls.filter { $0.counted }.reduce(0) { $0 + $1.matched }, "totals count only walls with >= 200 matches")
  let f1 = levelFit(withTiny, walls: all), f0 = levelFit(withTiny, walls: walls)
  check(f1.transform == f0.transform && f1.iterations == f0.iterations, "a 150-point wall is excluded from the fit")
  print("minimum wall matches ok")
}

func testRoomUnchangedVersusLegacy() {
  // A clean box room, every wall 4 cm off its line on the room side: per-wall peak equals the plain median of the true signed
  // distances (what the unrestricted legacy matcher gave in a clean room) within 1 mm; the whole-room matches are the same points.
  let walls = boxWalls(x0: 0, z0: 0)
  var rng = TestRandom(state: 45), counter = 0, store = WallStore()
  var truth: [[Double]] = []
  for w in walls {
    let pts = wallPoints(w, by: LevelRigid2D(), offset: 0.04, random: &rng)
    _ = fill(&store, pts, counter: &counter)
    let v = w.b - w.a, d = v / simd_length(v), n = SIMD2(-d.y, d.x)
    truth.append(pts.map { simd_dot($0.point - w.a, n) })
  }
  let r = levelRegister(store, walls: walls)
  for (i, w) in r.walls.enumerated() {
    let sorted = truth[i].sorted(), median = sorted[sorted.count / 2] * 100
    check(abs(w.all.peakCm - median) < 0.1 && w.reassigned == 0 && w.rejectedOppositeSide == 0, "wall \(i) peak \(w.all.peakCm) vs median \(median)")
  }
  check(r.matched == store.points.count, "all points matched: \(r.matched) of \(store.points.count)")
  print("room unchanged vs legacy ok")
}

func polygonWalls(_ v: [SIMD2<Double>]) -> [LevelWall] {
  (0..<v.count).map { LevelWall(id: $0 + 1, a: v[$0], b: v[($0 + 1) % v.count], floorY: 0, height: 2.5) }
}
/// The same polygon with every wall reversed (clockwise: n points out of the room); points keep their inward normals.
func reversedWalls(_ w: [LevelWall]) -> [LevelWall] { w.reversed().enumerated().map { LevelWall(id: $0.offset + 1, a: $0.element.b, b: $0.element.a, floorY: 0, height: 2.5) } }
func fillPolygon(_ walls: [LevelWall], seed: UInt64) -> WallStore {
  var rng = TestRandom(state: seed), counter = 0, store = WallStore()
  for w in walls { _ = fill(&store, wallPoints(w, by: LevelRigid2D(), random: &rng), counter: &counter) }
  return store
}

func testProcessedSchedule() {
  // 36 cm shift plus 13 degrees about the room centre: the narrow band cannot hold it, the processed schedule converges.
  let walls = boxWalls(x0: 1.0, z0: -2.0, width: 5, length: 4)
  let displacement = LevelRigid2D(yaw: 13 * Double.pi / 180, pivot: SIMD2(1, -2), translation: SIMD2(0.36, 0))
  var rng = TestRandom(state: 51), counter = 0, store = WallStore(), kept: [(SIMD2<Double>, SIMD2<Double>)] = []
  for w in walls { kept += fill(&store, wallPoints(w, by: displacement, random: &rng), counter: &counter) }
  let narrow = levelFit(store, walls: walls)
  check(narrow.after.matched < store.points.count / 2, "the narrow band alone does not hold a 13 degree / 36 cm start: \(narrow.after.matched) of \(store.points.count)")
  guard let fit = levelFitProcessed(store, walls: walls) else { check(false, "processed schedule found nothing"); return }
  let worst = kept.map { simd_length(fit.transform.apply($0.1) - $0.0) }.max()!
  check(fit.bandUsedM > 0.25 && fit.converged && worst < 0.02, "converged: band \(fit.bandUsedM) worst \(worst * 100) cm, iterations \(fit.iterations)")
  check(fit.after.matched > store.points.count * 9 / 10 && fit.after.rmsCm < 1.5, "narrow-band after: \(fit.after.matched) of \(store.points.count), rms \(fit.after.rmsCm)")
  let json = levelFitJSON(fit, store: store, walls: walls)
  check((json["bandUsedM"] as? Double) == fit.bandUsedM, "bandUsedM serialised")
  // Nothing within 1 m (the room 3.5 m away): no fit rather than an empty identity fit.
  let far = LevelRigid2D(yaw: 0, pivot: SIMD2(0, 0), translation: SIMD2(2.7, 2.2))
  var farStore = WallStore(), r2 = TestRandom(state: 52), c2 = 0
  for w in walls { _ = fill(&farStore, wallPoints(w, by: far, random: &r2), counter: &c2) }
  check(levelFitProcessed(farStore, walls: walls) == nil, "no acquisition within 1 m: nil")
  print("processed schedule ok: band \(fit.bandUsedM), worst \(String(format: "%.2f", worst * 100)) cm")
}

func testRoomSideInference() {
  let ell: [SIMD2<Double>] = [SIMD2(0, 0), SIMD2(4, 0), SIMD2(4, 2), SIMD2(2, 2), SIMD2(2, 4), SIMD2(0, 4)]
  let notch: [SIMD2<Double>] = [SIMD2(0, 0), SIMD2(4, 0), SIMD2(4, 3), SIMD2(2.5, 3), SIMD2(2.5, 4), SIMD2(1.5, 4), SIMD2(1.5, 3), SIMD2(0, 3)]
  for (name, poly) in [("L", ell), ("notched box", notch)] {
    let ccw = polygonWalls(poly), cw = reversedWalls(ccw)
    let store = fillPolygon(ccw, seed: 61)
    let rc = levelRegister(store, walls: ccw), rw = levelRegister(store, walls: cw)
    check(rc.walls.allSatisfy { $0.roomSide == 1 }, "\(name) ccw room sides \(rc.walls.map { $0.roomSide })")
    check(rw.walls.allSatisfy { $0.roomSide == -1 }, "\(name) cw room sides \(rw.walls.map { $0.roomSide })")
    check(rc.compatible == store.points.count && rw.compatible == store.points.count, "\(name): every point matched by its own wall, cw \(rw.compatible) ccw \(rc.compatible) of \(store.points.count)")
    // With the floor polygon the winding decides, whatever the rays say.
    let inside: (Double, Double) -> Bool = { x, z in
      var c = false
      for i in poly.indices { let a = poly[i], b = poly[(i + 1) % poly.count]
        if (a.y > z) != (b.y > z) && x < (b.x - a.x) * (z - a.y) / (b.y - a.y) + a.x { c.toggle() } }
      return c
    }
    let fromPolygon = levelRoomSides(cw, inside: inside)
    check(fromPolygon.allSatisfy { $0.roomSide == -1 }, "\(name): the polygon gives -1 for clockwise walls")
    check(levelRegister(store, walls: fromPolygon).walls.allSatisfy { $0.roomSide == -1 && !$0.roomSideAmbiguous }, "\(name): explicit sides are not ambiguous")
  }
  // A free-standing partition inside a 4 x 3 room: both rays hit; the nearer hit is inward, the far face is not matched (known limit).
  var walls = boxWalls(x0: 0, z0: 0)
  let part = LevelWall(id: 9, a: SIMD2(1.2, 0.8), b: SIMD2(1.2, 2.2), floorY: 0, height: 2.5)   // n = (-1, 0), room mostly at -x side? nearer: x=0 at 1.2 m, x=4 at 2.8 m
  walls.append(part)
  var rng = TestRandom(state: 62), counter = 0, store = WallStore()
  for w in walls.prefix(4) { _ = fill(&store, wallPoints(w, by: LevelRigid2D(), random: &rng), counter: &counter) }
  var faceA = 0, faceB = 0
  for z in stride(from: 0.9, through: 2.1, by: 0.06) { for h in stride(from: 1.05, through: 2.15, by: 0.06) {
    if store.add(SIMD3(1.2, h, z), normal: SIMD3(-1, 0, 0), seconds: 1, angularSpeed: 0) { faceA += 1 }
    if store.add(SIMD3(1.2 + 0.001, h, z + 0.001), normal: SIMD3(1, 0, 0), seconds: 1, angularSpeed: 0) { faceB += 1 }
  } }
  let r = levelRegister(store, walls: walls).walls[4]
  check(r.roomSide == 1 && !r.roomSideAmbiguous && r.compatible == faceA && r.rejectedOppositeSide >= 0, "partition: nearer side is inward, only its face matches: \(r.compatible) of \(faceA)/\(faceB), side \(r.roomSide)")
  // Equal distances on both sides: ambiguous is flagged.
  let mid = LevelWall(id: 10, a: SIMD2(2, 0.8), b: SIMD2(2, 2.2), floorY: 0, height: 2.5)
  check(levelRegister(WallStore(), walls: boxWalls(x0: 0, z0: 0) + [mid]).walls[4].roomSideAmbiguous, "equidistant partition: roomSideAmbiguous")
  print("room side inference ok")
}

@main
struct LevelGridTests {
  static func main() {
    testMemoryAtCap()   // first: the footprint delta is only meaningful in a fresh process
    testFlatFloorAcrossStrides(); testStepAcrossFrame(); testClassesAndRange(); testReservoirDeterministic()
    testBoxRecovery(); testDegenerateFit(); testOpeningsAndCurved(); testWallStoreFromDepth()
    testCapsAndSerializer(); testBadInput()
    testFarRoomOriginForm(); testApplyingHeight(); testWallStoreBucketCaps(); testCoarsePeakRecentre()
    testNegativeCellKeys(); testSlantedIsNeitherClass(); testHuberWeights(); testAlongWallSlack(); testFineWindow()
    testNits(); testSideAwareParallelWalls(); testCabinetFaceAndBand(); testMinimumWallMatches(); testRoomUnchangedVersusLegacy(); testProcessedSchedule(); testRoomSideInference()
    testModeSplit(); testSparseSections(); testSlopeClass(); testSlopeCells(); testSlopeOnlyColumns(); testSlopeCapShare()
    print("LevelGridTests: all checks passed")
  }
}
