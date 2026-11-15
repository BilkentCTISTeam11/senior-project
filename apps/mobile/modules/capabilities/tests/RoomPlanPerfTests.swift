import Foundation
import CoreGraphics
import QuartzCore
import simd

// M9-6 S0 host tests (synthetic numbers only; no image, frame, pixel buffer, ARKit or model).
// 1. The cached `DetectorCluster.position` / `.size` medians equal the median recomputed from `points` / `sizes`, bit for bit: after every `add`
//    (1-60 adds, so the 30-point `removeFirst` path runs), after a direct assignment, an in-place mutation and a removal, with overrides set and cleared.
// 2. `detectorMarkPlan` output is unchanged by the cache. The fingerprints below were computed with the UNCACHED `DetectorCluster` (main 320969b5,
//    medians sorted on every access) from the same seeded fixtures; the cached code must reproduce them exactly (reasons, positions, sizes,
//    counts, merge flags, order). `clusterId` is a random UUID and is left out.
// 3. The live-plan cost (`planopt`, built with -O): fuse-grown fixtures at 300 and 1200 clusters and 3000 hand-built dense clusters (the cap).
// Build: see tests/run-host-tests.sh (`planopt`).

func check(_ condition: Bool, _ message: String) { if !condition { print("FAIL: " + message); exit(1) } }

/// SplitMix64: a fixed, seedable sequence, so every fixture is identical on every run and in the uncached build used for the goldens.
struct PerfRandom {
  var state: UInt64
  init(_ seed: UInt64) { state = seed }
  mutating func next() -> UInt64 {
    state &+= 0x9E37_79B9_7F4A_7C15
    var z = state
    z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
    z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
    return z ^ (z >> 31)
  }
  /// Uniform in [lo, hi).
  mutating func float(_ lo: Float, _ hi: Float) -> Float { lo + (hi - lo) * Float(next() >> 40) / Float(1 << 24) }
  mutating func int(_ n: Int) -> Int { Int(next() % UInt64(n)) }
}

/// The medians exactly as the computed properties did before the cache (the reference the cache must equal).
func perfMedian(_ values: [Float]) -> Float {
  let s = values.sorted(); return s.isEmpty ? 0 : (s[(s.count - 1) / 2] + s[s.count / 2]) / 2
}
func perfReferencePosition(_ points: [SIMD3<Float>]) -> SIMD3<Float> {
  SIMD3(perfMedian(points.map(\.x)), perfMedian(points.map(\.y)), perfMedian(points.map(\.z)))
}
func perfReferenceSize(_ sizes: [SIMD2<Float>]) -> SIMD2<Float> { SIMD2(perfMedian(sizes.map(\.x)), perfMedian(sizes.map(\.y))) }
func sameBits(_ a: SIMD3<Float>, _ b: SIMD3<Float>) -> Bool { (0..<3).allSatisfy { a[$0].bitPattern == b[$0].bitPattern } }
func sameBits(_ a: SIMD2<Float>, _ b: SIMD2<Float>) -> Bool { (0..<2).allSatisfy { a[$0].bitPattern == b[$0].bitPattern } }

func perfEntry(_ cls: String, _ key: String, _ anchors: [String], glass: Bool? = nil, threshold: Float? = nil) -> RoomDetectorClass {
  RoomDetectorClass(cls: cls, key: key, name: cls, anchors: anchors, roomPlanDuplicate: false, threshold: threshold, glassProne: glass)
}
/// Seven classes on all three surfaces (spec section 8.1).
let perfPlant = perfEntry("potted_plant", "decor.plant", ["FLOOR"])
let perfFloorLamp = perfEntry("floor_lamp", "lighting.floor_lamp", ["FLOOR"])
let perfRug = perfEntry("rug", "textiles.rug", ["FLOOR"])
let perfChandelier = perfEntry("chandelier", "lighting.chandelier", ["CEILING"], glass: true)
let perfSpot = perfEntry("spotlight", "lighting.spotlight", ["CEILING"])
let perfCurtain = perfEntry("curtain", "textiles.curtain", ["WALL"])
let perfMirror = perfEntry("mirror", "decor.mirror", ["WALL"], glass: true, threshold: 0.85)
let perfFloorClasses = [perfPlant, perfFloorLamp, perfRug], perfCeilingClasses = [perfChandelier, perfSpot], perfWallClasses = [perfCurtain, perfMirror]

/// A 8 x 6 m room: world x in [-4, 4], z in [-3, 3]; wall yaw gives the normal (sin yaw, 0, cos yaw) and the local axis (n.z, 0, -n.x).
let perfWalls: [RoomWallSnapshot] = [
  RoomWallSnapshot(identifier: "00000000-0000-0000-0000-0000000000a1", x: 0, y: 1.35, z: -3, yaw: 0, width: 8, height: 2.7, depth: 0.1),
  RoomWallSnapshot(identifier: "00000000-0000-0000-0000-0000000000a2", x: 0, y: 1.35, z: 3, yaw: .pi, width: 8, height: 2.7, depth: 0.1),
  RoomWallSnapshot(identifier: "00000000-0000-0000-0000-0000000000a3", x: -4, y: 1.35, z: 0, yaw: .pi / 2, width: 6, height: 2.7, depth: 0.1),
  RoomWallSnapshot(identifier: "00000000-0000-0000-0000-0000000000a4", x: 4, y: 1.35, z: 0, yaw: -.pi / 2, width: 6, height: 2.7, depth: 0.1)]
let perfOpenings = [RoomOpeningSnapshot(identifier: "00000000-0000-0000-0000-0000000000b1", parent: perfWalls[0].identifier, x: 1, y: 1.05, z: -3, yaw: 0, width: 1, height: 2.1)]
let perfManual = [DetectorManualPoint(key: "decor.plant", position: SIMD3(-2, 0.3, 1)), DetectorManualPoint(key: "lighting.chandelier", position: SIMD3(0, 2.6, 0))]

enum PerfSurface: CaseIterable { case floor, ceiling, wall }
/// One detection: where it fuses, its box size, its score, its viewing direction and the wall it hit (wall only).
struct PerfDetection { let entry: RoomDetectorClass; let surface: String; let wall: String?; let point: SIMD3<Float>; let size: SIMD2<Float>; let score: Float; let view: SIMD2<Float> }

func perfPoint(_ surface: PerfSurface, _ r: inout PerfRandom, wall: Int? = nil) -> (point: SIMD3<Float>, wall: String?, entry: RoomDetectorClass) {
  switch surface {
  case .floor: return (SIMD3(r.float(-4, 4), r.float(0, 1.2), r.float(-3, 3)), nil, perfFloorClasses[r.int(perfFloorClasses.count)])
  case .ceiling: return (SIMD3(r.float(-4, 4), 2.7, r.float(-3, 3)), nil, perfCeilingClasses[r.int(perfCeilingClasses.count)])
  case .wall:
    let w = perfWalls[wall ?? r.int(perfWalls.count)]
    let normal = SIMD3(Float(sin(w.yaw)), 0, Float(cos(w.yaw))), axis = SIMD3(normal.z, 0, -normal.x)
    let local = r.float(-Float(w.width) / 2 + 0.2, Float(w.width) / 2 - 0.2)
    let point = SIMD3(Float(w.x), Float(w.y), Float(w.z)) + axis * local + SIMD3(0, r.float(-1, 1), 0) + normal * r.float(-0.03, 0.03)
    return (point, w.identifier, perfWallClasses[r.int(perfWallClasses.count)])
  }
}

/// 25 real objects (each seen 6-25 times with 5-15 cm noise, mostly high scores) plus uniform false detections over the room until `target`
/// clusters exist; the detections arrive interleaved in a seeded order, as a scan produces them.
func perfFuseGrown(target: Int, seed: UInt64) -> [DetectorCluster] {
  var r = PerfRandom(seed)
  var real: [(surface: PerfSurface, base: (point: SIMD3<Float>, wall: String?, entry: RoomDetectorClass), views: Int)] = []
  for i in 0..<25 {
    let surface = PerfSurface.allCases[i % 3]
    real.append((surface, perfPoint(surface, &r), 6 + r.int(20)))
  }
  var clusters: [DetectorCluster] = []
  func fuse(_ entry: RoomDetectorClass, _ surface: String, _ wall: String?, _ point: SIMD3<Float>, score: Float) {
    let angle = r.float(0, 2 * .pi)
    detectorFuse(&clusters, cls: entry.cls, entry: entry, point: point, size: SIMD2(r.float(0.2, 0.9), r.float(0.2, 1.6)), score: score,
      surface: surface, surfaceId: wall, view: SIMD2(cos(angle), sin(angle)))
  }
  func noise(_ r: inout PerfRandom) -> SIMD3<Float> {
    let a = r.float(0, 2 * .pi), m = r.float(0.05, 0.15); return SIMD3(cos(a) * m, r.float(-0.05, 0.05), sin(a) * m)
  }
  for round in 0..<25 { for item in real where round < item.views {
    let name = item.surface == .floor ? "floor" : item.surface == .ceiling ? "ceiling" : "wall"
    fuse(item.base.entry, name, item.base.wall, item.base.point + noise(&r), score: r.float(0.7, 0.97))
  } }
  var guardCount = 0
  while clusters.count < target && guardCount < 400_000 {
    guardCount += 1
    let surface = PerfSurface.allCases[r.int(3)]
    let p = perfPoint(surface, &r)
    let name = surface == .floor ? "floor" : surface == .ceiling ? "ceiling" : "wall"
    fuse(p.entry, name, p.wall, p.point, score: r.float(0.5, 0.9))
  }
  return clusters
}

/// 3000 clusters built directly (the cap `detectorFuse` can only reach with such input): n 3-6, spread over the room and the seven classes.
func perfDense(count: Int, seed: UInt64) -> [DetectorCluster] {
  var r = PerfRandom(seed)
  return (0..<count).map { _ in
    let surface = PerfSurface.allCases[r.int(3)]
    let p = perfPoint(surface, &r)
    let name = surface == .floor ? "floor" : surface == .ceiling ? "ceiling" : "wall"
    var c = DetectorCluster(cls: p.entry.cls, entry: p.entry, surface: name, surfaceId: p.wall)
    for _ in 0..<(3 + r.int(4)) { c.add(point: p.point, size: SIMD2(r.float(0.2, 0.9), r.float(0.2, 1.6)), score: r.float(0.7, 0.95)) }
    return c
  }
}

/// FNV-1a over the plan's observable output, in index order; `clusterId` (a random UUID) is the only member left out.
func perfFingerprint(_ clusters: [DetectorCluster], plan: DetectorMarkPlan? = nil) -> UInt64 {
  var h: UInt64 = 0xcbf2_9ce4_8422_2325
  func mix(_ v: UInt64) { for shift in stride(from: 0, to: 64, by: 8) { h = (h ^ ((v >> UInt64(shift)) & 0xff)) &* 0x100_0000_01b3 } }
  func mix(_ s: String) { for b in s.utf8 { h = (h ^ UInt64(b)) &* 0x100_0000_01b3 }; mix(0xff) }
  func mix(_ c: DetectorCluster) {
    mix(c.cls); mix(c.surface); mix(c.surfaceId ?? "-"); mix(UInt64(c.n)); mix(UInt64(c.mergedFrom)); mix(c.merged ? 1 : 0)
    mix(UInt64(c.maxScore.bitPattern))
    for i in 0..<3 { mix(UInt64(c.position[i].bitPattern)) }
    for i in 0..<2 { mix(UInt64(c.size[i].bitPattern)) }
    if let v = c.view { mix(UInt64(v.x.bitPattern)); mix(UInt64(v.y.bitPattern)) } else { mix(0) }
  }
  clusters.forEach { mix($0) }
  if let plan { plan.reasons.forEach { mix($0) }; plan.clusters.forEach { mix($0) } }
  return h
}

func perfPlanOf(_ clusters: [DetectorCluster]) -> DetectorMarkPlan {
  detectorMarkPlan(clusters, manual: perfManual, liveWalls: perfWalls, liveOpenings: perfOpenings, keyLimits: [:], c4: nil)
}

/// The Done-snapshot sequence of `RoomDetector.snapshot` on a fixture: the plan with a DISABLED C4 context (the verdicts are computed and logged), the RoomPlan
/// overlap flags on live RoomPlan boxes, and the raw-scan cluster rows. Hashed as sorted JSON without the random `clusterId`s.
func perfSnapshotFingerprint(_ clusters: [DetectorCluster]) -> UInt64 {
  let room = PlacementRoom(walls: perfWalls)
  let objects = [RoomColorObject(id: "o1", category: "sofa", transform: simd_float4x4(translation: SIMD3(-1, 0.5, 1)), size: SIMD3(2, 1, 1)),
    RoomColorObject(id: "o2", category: "storage", transform: simd_float4x4(translation: SIMD3(2, 1, -1)), size: SIMD3(1.5, 2, 1)),
    RoomColorObject(id: "o3", category: "table", transform: simd_float4x4(translation: SIMD3(0.5, 0.4, -2)), size: SIMD3(1.2, 0.8, 1.2))]
  let ctx = DetectorC4Context(enabled: false, floor: room.floor, ceiling: room.ceiling, walls: perfWalls, openings: perfOpenings, objects: objects, footprint: room.edges)
  let plan = detectorMarkPlan(clusters, manual: perfManual, liveWalls: perfWalls, liveOpenings: perfOpenings, keyLimits: [:], c4: ctx)
  var marked = plan.clusters
  let flagged = detectorFlagRoomPlanOverlaps(&marked, reasons: plan.reasons, objects: objects)
  let ranked = detectorRankOrder(marked)
  var rows = detectorClusterRows(clusters, marked: marked, reasons: plan.reasons, ranked: ranked, c4: plan.c4)
  func strip(_ value: Any) -> Any {
    if var dict = value as? [String: Any] { dict.removeValue(forKey: "clusterId"); return dict.mapValues(strip) }
    if let array = value as? [Any] { return array.map(strip) }
    return value
  }
  rows = rows.map { strip($0) as! [String: Any] }
  let data = try! JSONSerialization.data(withJSONObject: ["rows": rows, "flagged": flagged, "tiers": marked.map { $0.tier ?? "-" }, "overlaps": marked.map { $0.overlap ?? "-" }] as [String: Any], options: [.sortedKeys])
  var h: UInt64 = 0xcbf2_9ce4_8422_2325
  for b in data { h = (h ^ UInt64(b)) &* 0x100_0000_01b3 }
  check(!plan.c4.isEmpty && flagged > 0, "the snapshot fixture exercises the C4 verdicts and the RoomPlan overlap flags: \(flagged) flagged")
  return h
}
extension simd_float4x4 {
  init(translation t: SIMD3<Float>) { self = matrix_identity_float4x4; columns.3 = SIMD4(t.x, t.y, t.z, 1) }
}

/// Fingerprints taken with the uncached medians (main 320969b5): the fixture clusters alone, then the plan output.
/// Keys: fixture size. Replaced only if the fixture generator above changes.
let perfGoldens: [Int: (fixture: UInt64, plan: UInt64)] = [
  300: (0x97409e591061e518, 0x02b34525a1cd8f65), 600: (0x885b90688c02e4e7, 0xaf74b3876c177ecb), 1200: (0x6d3e15c2d50e1e61, 0x115b37741b87494a)]
/// The Done-snapshot path (disabled C4 context, overlap flags, cluster rows) on the 1200 fixture, taken from the uncached build.
let perfSnapshotGolden: UInt64 = 0x0aed94745dd90831
let perfDenseGolden: (fixture: UInt64, plan: UInt64) = (0x3caa057e99c875d5, 0x724a662c635e55b3)

@main
struct RoomPlanPerfTests {
  static func main() {
    let optimised = ProcessInfo.processInfo.environment["KEYIF_HOST_OPTIMISED"] != nil
    let printGoldens = ProcessInfo.processInfo.environment["KEYIF_PRINT_GOLDENS"] != nil

    // 1. Cache equals the recomputed median, bit for bit.
    do {
      var rng = PerfRandom(0x5EED_0001)
      var checked = 0, removalPaths = 0
      for sequence in 0..<500 {
        var c = DetectorCluster(cls: "potted_plant", entry: perfPlant, surface: "floor", surfaceId: nil)
        check(sameBits(c.position, .zero) && sameBits(c.size, .zero), "an empty cluster has position and size 0")
        let adds = 1 + rng.int(60)
        for i in 0..<adds {
          c.add(point: SIMD3(rng.float(-8, 8), rng.float(-1, 4), rng.float(-8, 8)), size: SIMD2(rng.float(0.05, 3), rng.float(0.05, 3)), score: rng.float(0.5, 1),
            view: i % 3 == 0 ? SIMD2(rng.float(-1, 1), rng.float(-1, 1)) : nil)
          check(sameBits(c.position, perfReferencePosition(c.points)), "sequence \(sequence) add \(i): cached position equals the recomputed median")
          check(sameBits(c.size, perfReferenceSize(c.sizes)), "sequence \(sequence) add \(i): cached size equals the recomputed median")
          checked += 1
          if c.points.count == 30 && i >= 30 { removalPaths += 1 }
        }
        check(c.points.count == min(adds, 30) && c.sizes.count == min(adds, 30), "the 30-point cap holds")
      }
      check(removalPaths > 1000, "the removeFirst path ran (\(removalPaths) adds beyond 30 observations)")
      print("equivalence: \(checked) add steps in 500 sequences, \(removalPaths) of them on the 30-point removeFirst path")

      // Direct assignment, in-place mutation and removals all refresh the cache (the observers fire for every mutation).
      var c = DetectorCluster(cls: "potted_plant", entry: perfPlant, surface: "floor", surfaceId: nil)
      c.points = [SIMD3(1, 2, 3), SIMD3(5, 6, 7), SIMD3(2, 9, 4)]
      check(sameBits(c.position, perfReferencePosition(c.points)) && sameBits(c.position, SIMD3(2, 6, 4)), "direct points assignment: \(c.position)")
      c.sizes = [SIMD2(0.2, 0.4), SIMD2(0.6, 0.1)]
      check(sameBits(c.size, perfReferenceSize(c.sizes)) && sameBits(c.size, SIMD2(0.4, 0.25)), "direct sizes assignment (even count: mean of the middle two): \(c.size)")
      c.points[1] = SIMD3(-4, 0, 0)
      check(sameBits(c.position, perfReferencePosition(c.points)), "subscript mutation refreshes the cache")
      c.points.append(contentsOf: [SIMD3(7, 7, 7), SIMD3(8, 8, 8)])
      check(sameBits(c.position, perfReferencePosition(c.points)), "append(contentsOf:) refreshes the cache")
      c.points.removeLast()
      check(sameBits(c.position, perfReferencePosition(c.points)), "removeLast refreshes the cache")
      c.sizes.removeAll(); c.points.removeAll()
      check(sameBits(c.position, .zero) && sameBits(c.size, .zero), "emptied arrays give 0, as before")
      c.points = [SIMD3(1, 1, 1)]; c.sizes = [SIMD2(1, 1)]
      // Overrides win while set and the median returns when they are cleared; the other member is not affected.
      c.positionOverride = SIMD3(9, 9, 9); c.sizeOverride = SIMD2(7, 7)
      check(sameBits(c.position, SIMD3(9, 9, 9)) && sameBits(c.size, SIMD2(7, 7)), "overrides win")
      c.add(point: SIMD3(3, 3, 3), size: SIMD2(3, 3), score: 0.9)
      check(sameBits(c.position, SIMD3(9, 9, 9)) && sameBits(c.medianPosition, SIMD3(2, 2, 2)), "an add under an override still keeps the cache current")
      c.positionOverride = nil; c.sizeOverride = nil
      check(sameBits(c.position, SIMD3(2, 2, 2)) && sameBits(c.size, SIMD2(2, 2)), "clearing the overrides returns the median")
      // A copy has its own cache (value semantics); a memberwise-initialised cluster starts at 0.
      var d = c
      d.add(point: SIMD3(100, 100, 100), size: SIMD2(100, 100), score: 0.9)
      check(sameBits(c.position, SIMD3(2, 2, 2)) && !sameBits(d.position, c.position), "a copy does not share the cache")
      let memberwise = DetectorCluster(cls: "x", entry: perfPlant, surface: "floor", surfaceId: nil, n: 3, maxScore: 0.8)
      check(sameBits(memberwise.position, .zero) && sameBits(memberwise.size, .zero), "the memberwise init still compiles and starts at 0")
    }

    // 2. The plan is unchanged by the cache: every fixture cluster's cache equals the recomputed median, and the plan output fingerprints
    //    equal the ones taken from the uncached build.
    var fixtures: [Int: [DetectorCluster]] = [:]
    for target in [300, 600, 1200] {
      let clusters = perfFuseGrown(target: target, seed: 0xF1A7_0000 + UInt64(target))
      check(clusters.count >= target, "the fuse-grown fixture reaches \(target) clusters: \(clusters.count)")
      for c in clusters {
        check(sameBits(c.position, perfReferencePosition(c.points)) && sameBits(c.size, perfReferenceSize(c.sizes)), "fixture \(target): cached medians are current")
      }
      fixtures[target] = clusters
      let plan = perfPlanOf(clusters)
      let fixtureHash = perfFingerprint(clusters), planHash = perfFingerprint(plan.clusters, plan: plan)
      let eligible = plan.reasons.filter { $0 == "eligible" }.count, merged = plan.reasons.filter { $0 == "merged" }.count
      let kinds = Set(plan.reasons)
      check(kinds.count >= 5, "fixture \(target) reaches several plan rules: \(kinds.sorted())")
      check(plan.reasons.count == clusters.count && eligible > 0 && merged > 0, "fixture \(target) exercises the plan: \(eligible) eligible, \(merged) merged")
      if printGoldens { print("GOLDEN \(target): (0x\(String(fixtureHash, radix: 16)), 0x\(String(planHash, radix: 16))) clusters=\(clusters.count) eligible=\(eligible) merged=\(merged)") }
      else if let golden = perfGoldens[target] {
        check(fixtureHash == golden.fixture, "fixture \(target) (detectorFuse growth) equals the uncached build: 0x\(String(fixtureHash, radix: 16))")
        check(planHash == golden.plan, "plan \(target) equals the uncached build: 0x\(String(planHash, radix: 16))")
      }
    }
    let snapshotHash = perfSnapshotFingerprint(fixtures[1200]!)
    if printGoldens { print("GOLDEN snapshot1200: 0x\(String(snapshotHash, radix: 16))") }
    else { check(snapshotHash == perfSnapshotGolden, "the Done-snapshot path on 1200 clusters equals the uncached build: 0x\(String(snapshotHash, radix: 16))") }
    let dense1000 = perfDense(count: 1000, seed: 0xDE45_0001)
    do {
      let plan = perfPlanOf(dense1000)
      let fixtureHash = perfFingerprint(dense1000), planHash = perfFingerprint(plan.clusters, plan: plan)
      if printGoldens { print("GOLDEN dense1000: (0x\(String(fixtureHash, radix: 16)), 0x\(String(planHash, radix: 16))) eligible=\(plan.reasons.filter { $0 == "eligible" }.count)") }
      else {
        check(fixtureHash == perfDenseGolden.fixture, "dense fixture is the one the golden was taken from: 0x\(String(fixtureHash, radix: 16))")
        check(planHash == perfDenseGolden.plan, "dense plan equals the uncached build: 0x\(String(planHash, radix: 16))")
      }
    }
    if printGoldens { print("goldens printed"); return }

    // The cadence rule (spec 4.2): min(5, max(0.9, 0.025 x last plan ms)) seconds, which keeps the plan within 4 % of the queue (more only at the 5 s cap).
    for (ms, expected) in [(0.0, 0.9), (1.0, 0.9), (1, 0.9), (36, 0.9), (40, 1.0), (100, 2.5), (200, 5.0), (400, 5.0), (10_000, 5.0)] as [(Double, Double)] {
      check(abs(detectorLivePlanInterval(lastPlanMs: ms) - expected) < 1e-9, "interval for \(ms) ms is \(expected) s, got \(detectorLivePlanInterval(lastPlanMs: ms))")
    }
    check(detectorLivePlanInterval(lastPlanMs: .nan) == 5 && detectorLivePlanInterval(lastPlanMs: -3) == 0.9 && detectorLivePlanInterval(lastPlanMs: .infinity) == 5, "nonfinite and negative plan times are safe")
    for ms in stride(from: 1.0, through: 199.0, by: 7.0) {
      let share = ms / 1000 / detectorLivePlanInterval(lastPlanMs: ms)
      check(share <= 0.04 + 1e-9, "share of the queue stays within 4 % for \(ms) ms: \(share)")
    }

    // 3. Cost of one live plan (c4 nil, merges, duplicates, limits and the opening and manual rules all active). The budget is checked in the -O
    //    build (`planopt`); a -Onone build only prints. Bounds are about 2x the Mac values measured with the cache (review B1: 1.6, 21.7 and 99 ms).
    /// A wall-clock gate on a shared Mac can be hit by a scheduling spike (a full-suite run after minutes of compilation showed one): the gate passes when
    /// any of up to 3 attempts is within budget, and the best attempt is the one printed.
    func measure(_ label: String, _ clusters: [DetectorCluster], runs: Int, budgetMs: Double) {
      _ = perfPlanOf(clusters)  // warm-up
      let limit = optimised ? budgetMs : Double.greatestFiniteMagnitude
      var best: (p50: Double, p95: Double, worst: Double)?
      var attempts = 0
      while attempts < 3 {
        attempts += 1
        var samples: [Double] = []
        for _ in 0..<runs {
          let start = CACurrentMediaTime()
          let plan = perfPlanOf(clusters)
          samples.append((CACurrentMediaTime() - start) * 1000)
          if plan.reasons.count != clusters.count { check(false, "the plan answers every cluster") }
        }
        let now = (detectorPercentile(samples, 0.5)!, detectorPercentile(samples, 0.95)!, samples.max()!)
        if best == nil || now.1 < best!.p95 { best = now }
        if best!.p95 <= limit { break }
      }
      let b = best!
      print("COST live plan \(label) (\(clusters.count) clusters, \(runs) runs, \(optimised ? "-O" : "-Onone"), attempt \(attempts)): p50=\(String(format: "%.3f", b.p50)) ms p95=\(String(format: "%.3f", b.p95)) ms max=\(String(format: "%.3f", b.worst)) ms (budget \(optimised ? "\(budgetMs) ms" : "none, -Onone"))")
      check(b.p95 <= limit, "\(label) p95 \(b.p95) ms over \(limit)")
    }
    let runs300 = optimised ? 60 : 4, runs1200 = optimised ? 25 : 2, runs3000 = optimised ? 12 : 1
    measure("fuse-grown 300", fixtures[300]!, runs: runs300, budgetMs: 3)
    measure("fuse-grown 1200", fixtures[1200]!, runs: runs1200, budgetMs: 40)
    measure("hand-built dense 3000 (the cap)", perfDense(count: 3000, seed: 0xDE45_0002), runs: runs3000, budgetMs: 200)
    print("RoomPlanPerfTests OK")
  }
}
