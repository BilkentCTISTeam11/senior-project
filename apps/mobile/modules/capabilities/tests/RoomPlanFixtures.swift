import Foundation
import CoreGraphics
import simd

// M9-6 seeded fixtures shared by the planopt and liveplan host tests (synthetic numbers only): a 8 x 6 m room with four walls, seven classes on all three
// surfaces, 25 real objects seen with 5-15 cm noise plus uniform false detections grown through `detectorFuse`, and hand-built dense clusters.
// Changing anything here changes the planopt goldens (RoomPlanPerfTests.swift), which were taken from the uncached DetectorCluster.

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

