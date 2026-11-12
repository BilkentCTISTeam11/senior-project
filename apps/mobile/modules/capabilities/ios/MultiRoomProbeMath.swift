#if DEBUG
import Foundation

// P3-1 multi-room probe: pure, host-testable maths and run-file shape. Foundation only (no RoomPlan),
// numbers only. No image, depth, mesh, CapturedRoomData or ARWorldMap ever reaches these types.

typealias ProbeVector = SIMD3<Double>

func probeDot(_ a: ProbeVector, _ b: ProbeVector) -> Double { a.x * b.x + a.y * b.y + a.z * b.z }
func probeLength(_ a: ProbeVector) -> Double { probeDot(a, a).squareRoot() }
func probeNormalized(_ a: ProbeVector) -> ProbeVector? {
  let length = probeLength(a)
  guard length.isFinite, length > 1e-9 else { return nil }
  return a / length
}
func probeIsFinite(_ a: ProbeVector) -> Bool { a.x.isFinite && a.y.isFinite && a.z.isFinite }

/// Rounds for JSON and maps non-finite values to null so the run file always serializes.
func probeNumber(_ value: Double, scale: Double = 10) -> Any {
  guard value.isFinite else { return NSNull() }
  return (value * scale).rounded() / scale
}

// MARK: - Door residuals

/// A door or opening in the shared ARSession world frame. `tangent` is the surface X axis
/// (along the wall), `normal` its Z axis (through the wall); dimensions are metres.
struct ProbeDoor {
  let room: Int
  let identifier: String
  let isDoor: Bool
  let center: ProbeVector
  let tangent: ProbeVector
  let normal: ProbeVector
  let width: Double
  let height: Double
  var isValid: Bool {
    probeIsFinite(center) && probeIsFinite(tangent) && probeIsFinite(normal) && width.isFinite && height.isFinite
      && probeNormalized(tangent) != nil && probeNormalized(normal) != nil
  }
}

struct ProbeDoorPair {
  let a: ProbeDoor
  let b: ProbeDoor
  /// Offsets of b's centre from a's centre, in a's frame (metres, signed).
  let tangential: Double
  let normal: Double
  let vertical: Double
  let widthDifference: Double
  /// Angle between the two normals folded modulo 180 degrees, in [0, 90].
  let angleDegrees: Double
  let distance: Double

  var json: [String: Any] {
    ["roomA": a.room, "roomB": b.room, "doorA": a.identifier, "doorB": b.identifier,
     "kindA": a.isDoor ? "door" : "opening", "kindB": b.isDoor ? "door" : "opening",
     "tangentialCm": probeNumber(tangential * 100), "normalCm": probeNumber(normal * 100),
     "verticalCm": probeNumber(vertical * 100), "widthDifferenceCm": probeNumber(widthDifference * 100),
     "angleDegrees": probeNumber(angleDegrees, scale: 100), "distanceCm": probeNumber(distance * 100)]
  }
}

struct ProbeDoorResiduals {
  let pairs: [ProbeDoorPair]
  let doorCount: Int
  let openingCount: Int
  let unmatchedDoors: Int
  let unmatchedOpenings: Int
  /// Identifiers present in more than one room (StructureBuilder output only); never paired or counted unmatched.
  var sharedDoors = 0

  var json: [String: Any] {
    let tangential = pairs.map { abs($0.tangential) * 100 }
    return ["pairs": pairs.map(\.json), "doorCount": doorCount, "openingCount": openingCount,
            "unmatchedDoors": unmatchedDoors, "unmatchedOpenings": unmatchedOpenings, "sharedDoors": sharedDoors,
            "tangentialAbsCm": probeStats(tangential), "withinTangential35Cm": tangential.filter { $0 <= 35 }.count]
  }
}

/// Angle between two directions folded modulo 180 degrees (parallel and anti-parallel are 0).
func probeFoldedAngleDegrees(_ a: ProbeVector, _ b: ProbeVector) -> Double {
  guard let a = probeNormalized(a), let b = probeNormalized(b) else { return .infinity }
  return acos(min(1, abs(probeDot(a, b)))) * 180 / .pi
}

/// Pairs doors across different rooms by mutual-nearest matching. A pair needs at least one door
/// (door-door or door-opening), parallel normals (|cos| > minAbsCos) and centres within maxDistance.
/// Ties resolve by input order, so results are deterministic.
/// With `skipSharedIdentifiers`, an element whose identifier appears in several rooms (one door shared after a
/// StructureBuilder merge) is left out of pairing and unmatched counts and reported as `sharedDoors`.
func matchProbeDoors(_ input: [ProbeDoor], maxDistance: Double = 0.6, minAbsCos: Double = 0.9,
                     skipSharedIdentifiers: Bool = false) -> ProbeDoorResiduals {
  var items = input.filter(\.isValid)
  var sharedDoors = 0
  if skipSharedIdentifiers {
    let rooms = Dictionary(grouping: items, by: \.identifier).mapValues { Set($0.map(\.room)) }
    let shared = Set(rooms.filter { $0.value.count > 1 }.keys)
    sharedDoors = shared.count
    items.removeAll { shared.contains($0.identifier) }
  }
  func compatible(_ i: Int, _ j: Int) -> Double? {
    let a = items[i], b = items[j]
    guard a.room != b.room, a.isDoor || b.isDoor,
      let na = probeNormalized(a.normal), let nb = probeNormalized(b.normal),
      abs(probeDot(na, nb)) > minAbsCos else { return nil }
    let distance = probeLength(b.center - a.center)
    return distance <= maxDistance ? distance : nil
  }
  var nearest: [Int?] = Array(repeating: nil, count: items.count)
  for i in items.indices {
    var best: (Int, Double)?
    for j in items.indices where j != i {
      if let distance = compatible(i, j), best == nil || distance < best!.1 { best = (j, distance) }
    }
    nearest[i] = best?.0
  }
  var pairs: [ProbeDoorPair] = []
  var matched = Set<Int>()
  for i in items.indices {
    guard let j = nearest[i], j > i, nearest[j] == i else { continue }
    matched.insert(i); matched.insert(j)
    let a = items[i], b = items[j]
    let tangent = probeNormalized(a.tangent)!, normal = probeNormalized(a.normal)!
    let delta = b.center - a.center
    pairs.append(ProbeDoorPair(a: a, b: b, tangential: probeDot(delta, tangent), normal: probeDot(delta, normal),
      vertical: delta.y, widthDifference: b.width - a.width,
      angleDegrees: probeFoldedAngleDegrees(a.normal, b.normal), distance: probeLength(delta)))
  }
  let doors = items.indices.filter { items[$0].isDoor }
  let openings = items.indices.filter { !items[$0].isDoor }
  var result = ProbeDoorResiduals(pairs: pairs, doorCount: doors.count, openingCount: openings.count,
    unmatchedDoors: doors.filter { !matched.contains($0) }.count,
    unmatchedOpenings: openings.filter { !matched.contains($0) }.count)
  result.sharedDoors = sharedDoors
  return result
}

// MARK: - Loop closure and merge movement (reuse the wall snapshot/match/fit helpers in CaptureUtilities)

/// Horizontal wall normal for a RoomWallSnapshot yaw (rotation about Y): Z column = (sin, 0, cos).
func probeWallNormal(_ wall: RoomWallSnapshot) -> ProbeVector { ProbeVector(sin(wall.yaw), 0, cos(wall.yaw)) }

struct ProbeLoopClosure {
  struct Wall { let planeOffset: Double; let yawDegrees: Double; let distance: Double }
  let walls: [Wall]
  let fit: RoomRigidFit?
  let originalWalls: Int
  let rescanWalls: Int

  var json: [String: Any] {
    var value: [String: Any] = [
      "pairs": walls.count, "originalWalls": originalWalls, "rescanWalls": rescanWalls,
      "planeOffsetCm": probeStats(walls.map { $0.planeOffset * 100 }),
      "yawDegrees": probeStats(walls.map(\.yawDegrees)),
      "walls": walls.map { ["planeOffsetCm": probeNumber($0.planeOffset * 100),
                            "yawDegrees": probeNumber($0.yawDegrees, scale: 100),
                            "centreDistanceCm": probeNumber($0.distance * 100)] as [String: Any] },
    ]
    value["fit"] = fit.map(probeFitJSON) ?? NSNull()
    return value
  }
}

/// Fits the walls of a room re-scan to the original room by nearest parallel wall (within 2 m and
/// 15 degrees modulo 180). Plane offset is the centre difference along the original wall's normal.
/// Identifiers are namespaced so a reused UUID can never short-circuit the geometric match.
func probeLoopClosure(original: [RoomWallSnapshot], rescan: [RoomWallSnapshot]) -> ProbeLoopClosure {
  func tagged(_ walls: [RoomWallSnapshot], _ prefix: String) -> [RoomWallSnapshot] {
    walls.map { RoomWallSnapshot(identifier: prefix + $0.identifier, x: $0.x, y: $0.y, z: $0.z, yaw: $0.yaw,
                                 width: $0.width, height: $0.height, depth: $0.depth) }
  }
  let matches = matchRoomWalls(live: tagged(rescan, "rescan:"), processed: tagged(original, "original:"))
  let walls = matches.map { match -> ProbeLoopClosure.Wall in
    let delta = ProbeVector(match.live.x - match.processed.x, match.live.y - match.processed.y, match.live.z - match.processed.z)
    return .init(planeOffset: abs(probeDot(delta, probeWallNormal(match.processed))),
                 yawDegrees: match.yawDifference * 180 / .pi, distance: match.distance)
  }
  return ProbeLoopClosure(walls: walls, fit: fitRoomWalls(matches),
    originalWalls: original.filter(\.isFinite).count, rescanWalls: rescan.filter(\.isFinite).count)
}

func probeFitJSON(_ fit: RoomRigidFit) -> [String: Any] {
  ["yawDegrees": probeNumber(fit.yaw * 180 / .pi, scale: 100),
   "translationCm": ["x": probeNumber(fit.translationX * 100), "y": probeNumber(fit.translationY * 100),
                     "z": probeNumber(fit.translationZ * 100)],
   "rmsCm": probeNumber(fit.rms * 100)]
}

/// Moves a point by a live -> processed rigid fit (same convention as placementFitPoint).
func probeApplyFit(_ fit: RoomRigidFit, _ point: ProbeVector) -> ProbeVector {
  let c = cos(fit.yaw), s = sin(fit.yaw)
  return ProbeVector(c * point.x + s * point.z + fit.translationX, point.y + fit.translationY,
                     -s * point.x + c * point.z + fit.translationZ)
}

struct ProbeMergeMovement {
  let input: Int
  let structureRoom: Int?
  let byIdentifier: Int
  let matchedWalls: Int
  let translation: Double?
  let rotationDegrees: Double?
  let rms: Double?
  /// P3-1c: the signed input -> structure fit, so the Mac script can apply it (no matching redone there).
  var fit: RoomRigidFit? = nil

  var json: [String: Any] {
    ["input": input, "structureRoom": structureRoom ?? NSNull(), "byIdentifier": byIdentifier,
     "matchedWalls": matchedWalls, "translationCm": translation.map { probeNumber($0 * 100) } ?? NSNull(),
     "rotationDegrees": rotationDegrees.map { probeNumber($0, scale: 100) } ?? NSNull(),
     "rmsCm": rms.map { probeNumber($0 * 100) } ?? NSNull(), "fit": fit.map(probeFitJSON) ?? NSNull()]
  }
}

/// Matches StructureBuilder output rooms to input rooms one-to-one: identifier matches first, then the
/// count of nearest-wall matches, then the smaller mean centre distance. Movement is how far the input
/// room's wall centroid moved under the rigid input -> structure fit, plus the fit's |yaw|.
func probeMergeMovement(inputs: [[RoomWallSnapshot]], structure: [[RoomWallSnapshot]]) -> [ProbeMergeMovement] {
  struct Candidate { let input: Int; let room: Int; let ids: Int; let count: Int; let mean: Double; let matches: [RoomWallMatch] }
  var candidates: [Candidate] = []
  for (i, walls) in inputs.enumerated() {
    for (k, roomWalls) in structure.enumerated() {
      let matches = matchRoomWalls(live: walls, processed: roomWalls)
      guard !matches.isEmpty else { continue }
      let mean = matches.reduce(0) { $0 + $1.distance } / Double(matches.count)
      candidates.append(Candidate(input: i, room: k, ids: matches.filter(\.byIdentifier).count,
                                  count: matches.count, mean: mean, matches: matches))
    }
  }
  candidates.sort {
    if $0.ids != $1.ids { return $0.ids > $1.ids }
    if $0.count != $1.count { return $0.count > $1.count }
    if $0.mean != $1.mean { return $0.mean < $1.mean }
    return ($0.input, $0.room) < ($1.input, $1.room)
  }
  var usedInputs = Set<Int>(), usedRooms = Set<Int>()
  var chosen: [Int: Candidate] = [:]
  for candidate in candidates where !usedInputs.contains(candidate.input) && !usedRooms.contains(candidate.room) {
    usedInputs.insert(candidate.input); usedRooms.insert(candidate.room)
    chosen[candidate.input] = candidate
  }
  return inputs.indices.map { i in
    guard let candidate = chosen[i] else {
      return ProbeMergeMovement(input: i, structureRoom: nil, byIdentifier: 0, matchedWalls: 0,
                                translation: nil, rotationDegrees: nil, rms: nil)
    }
    let fit = fitRoomWalls(candidate.matches)
    let walls = inputs[i].filter(\.isFinite)
    var translation: Double?
    if let fit, !walls.isEmpty {
      let n = Double(walls.count)
      let centroid = ProbeVector(walls.reduce(0) { $0 + $1.x } / n, walls.reduce(0) { $0 + $1.y } / n,
                                 walls.reduce(0) { $0 + $1.z } / n)
      translation = probeLength(probeApplyFit(fit, centroid) - centroid)
    }
    return ProbeMergeMovement(input: i, structureRoom: candidate.room, byIdentifier: candidate.ids,
      matchedWalls: candidate.count, translation: translation,
      rotationDegrees: fit.map { abs($0.yaw) * 180 / .pi }, rms: fit?.rms, fit: fit)
  }
}

func probeStats(_ values: [Double]) -> [String: Any] {
  let finite = values.filter(\.isFinite).sorted()
  guard !finite.isEmpty else { return ["count": 0, "mean": NSNull(), "median": NSNull(), "max": NSNull()] }
  let mid = finite.count / 2
  let median = finite.count.isMultiple(of: 2) ? (finite[mid - 1] + finite[mid]) / 2 : finite[mid]
  return ["count": finite.count, "mean": probeNumber(finite.reduce(0, +) / Double(finite.count)),
          "median": probeNumber(median), "max": probeNumber(finite.last!)]
}

// MARK: - Session sampler (1 Hz, numbers only)

/// Accumulates 1 Hz samples: thermal time per state, memory extremes, tracking intervals. Tracking codes:
/// "normal", "notAvailable", "limited.<reason>" (initializing, excessiveMotion, insufficientFeatures,
/// relocalizing, unknown) or "none" when no frame exists. Relocalising intervals are also kept separately.
struct MultiRoomSessionAccumulator {
  static let sampleCap = 4 * 60 * 60
  private(set) var samples: [[String: Any]] = []
  private(set) var droppedSamples = 0
  private(set) var thermalSeconds: [String: Double] = [:]
  private(set) var peakFootprint: UInt64?
  private(set) var minAvailable: UInt64?
  private(set) var limitedIntervals: [[String: Any]] = []
  private(set) var relocalizingIntervals: [[String: Any]] = []
  private(set) var notAvailableIntervals: [[String: Any]] = []
  private var last: (t: Double, thermal: String)?
  private var tracking: (code: String, since: Double, room: Int?)?
  private var finished = false

  mutating func add(t: Double, room: Int?, phase: String, thermal: String, footprint: UInt64?, available: UInt64?, tracking code: String,
                    camera: ProbeVector? = nil, yawDegrees: Double? = nil, ext: Int? = nil, planes: Int? = nil,
                    battery: Double? = nil) {
    guard !finished, t.isFinite else { return }
    if let last { thermalSeconds[last.thermal, default: 0] += max(0, t - last.t) }
    last = (t, thermal)
    if let footprint { peakFootprint = max(peakFootprint ?? 0, footprint) }
    if let available { minAvailable = min(minAvailable ?? .max, available) }
    if tracking?.code != code {
      closeTracking(at: t)
      tracking = (code, t, room)
    }
    guard samples.count < Self.sampleCap else { droppedSamples += 1; return }
    var row: [String: Any] = ["t": probeNumber(t), "room": room ?? NSNull(), "phase": phase, "thermal": thermal, "tracking": code]
    row["footprintMB"] = footprint.map { probeNumber(Double($0) / 1_048_576) } ?? NSNull()
    row["availableMB"] = available.map { probeNumber(Double($0) / 1_048_576) } ?? NSNull()
    // P3-1b: the ARKit-world camera trajectory (metres at 1 mm), so any frame jump is visible.
    row["cam"] = camera.flatMap { probeIsFinite($0) ? [$0.x, $0.y, $0.z].map { probeNumber($0, scale: 1000) } : nil } ?? NSNull()
    row["yaw"] = yawDegrees.map { probeNumber($0) } ?? NSNull()
    // P3-1c: the exterior segment index (null outside), the plane count in a segment, the battery every 60 s.
    row["ext"] = ext ?? NSNull()
    if let planes { row["planes"] = planes }
    if let battery { row["battery"] = probeNumber(battery, scale: 100) }
    samples.append(row)
  }

  /// Seconds the current tracking state has been "notAvailable", counted from no earlier than `notBefore`
  /// (the current room's scan start, so time between rooms never trips the failure), or 0.
  func notAvailableSeconds(at t: Double, notBefore: Double = -.infinity) -> Double {
    guard let tracking, tracking.code == "notAvailable" else { return 0 }
    return max(0, t - max(tracking.since, notBefore))
  }

  private mutating func closeTracking(at t: Double) {
    guard let current = tracking else { return }
    tracking = nil
    let interval: [String: Any] = ["state": current.code, "start": probeNumber(current.since), "end": probeNumber(t),
                                   "seconds": probeNumber(max(0, t - current.since)), "room": current.room ?? NSNull()]
    if current.code.hasPrefix("limited.") { limitedIntervals.append(interval) }
    if current.code == "limited.relocalizing" { relocalizingIntervals.append(interval) }
    if current.code == "notAvailable" { notAvailableIntervals.append(interval) }
  }

  mutating func finish(at t: Double) {
    guard !finished else { return }
    if let last, t.isFinite { thermalSeconds[last.thermal, default: 0] += max(0, t - last.t) }
    if t.isFinite { closeTracking(at: t) }
    finished = true
  }

  var json: [String: Any] {
    ["thermalSeconds": thermalSeconds.mapValues { probeNumber($0) },
     "peakFootprintMB": peakFootprint.map { probeNumber(Double($0) / 1_048_576) } ?? NSNull(),
     "minAvailableMB": minAvailable.map { probeNumber(Double($0) / 1_048_576) } ?? NSNull(),
     "limitedIntervals": limitedIntervals, "relocalizingIntervals": relocalizingIntervals,
     "notAvailableIntervals": notAvailableIntervals, "droppedSamples": droppedSamples]
  }
}

// MARK: - P3-1b frame diagnosis (docs/tasks/mobile/P3-1b-probe-fixes.md §4, §6)

/// A camera pose from a column-major 4x4 (ARKit camera transform). Yaw is the heading of the camera -Z axis on
/// XZ in degrees: 0 at identity (a gravity-aligned reset puts the device there), +90 when facing +X.
struct ProbePose {
  let position: ProbeVector
  let yawDegrees: Double
  let matrix: [Double]

  init?(matrix: [Double]) {
    guard matrix.count == 16, matrix.allSatisfy(\.isFinite) else { return nil }
    self.matrix = matrix
    position = ProbeVector(matrix[12], matrix[13], matrix[14])
    let heading = ProbeVector(-matrix[8], -matrix[9], -matrix[10])
    yawDegrees = abs(heading.x) + abs(heading.z) < 1e-9 ? 0 : atan2(heading.x, -heading.z) * 180 / .pi
  }

  func json(extra: [String: Any] = [:]) -> [String: Any] {
    var value: [String: Any] = ["position": [position.x, position.y, position.z].map { probeNumber($0, scale: 1000) },
                                "yawDegrees": probeNumber(yawDegrees, scale: 100),
                                "matrix": matrix.map { probeNumber($0, scale: 10_000) }]
    for (key, item) in extra { value[key] = item }
    return value
  }
}

/// Pose JSON from a raw column-major matrix; a non-finite matrix gives nil (written as null).
func probePoseJSON(_ matrix: [Double], extra: [String: Any] = [:]) -> [String: Any]? {
  ProbePose(matrix: matrix)?.json(extra: extra)
}

/// Absolute difference of two headings in degrees, folded to [0, 180].
func probeYawDifferenceDegrees(_ a: Double, _ b: Double) -> Double {
  let difference = abs((a - b).truncatingRemainder(dividingBy: 360))
  return min(difference, 360 - difference)
}

/// Moves walls by a rigid fit (RoomRigidFit convention: positive yaw rotates X toward -Z).
func probeApplyFitToWalls(_ fit: RoomRigidFit, _ walls: [RoomWallSnapshot]) -> [RoomWallSnapshot] {
  walls.map { wall in
    let moved = probeApplyFit(fit, ProbeVector(wall.x, wall.y, wall.z))
    return RoomWallSnapshot(identifier: wall.identifier, x: moved.x, y: moved.y, z: moved.z, yaw: wall.yaw + fit.yaw,
                            width: wall.width, height: wall.height, depth: wall.depth)
  }
}

/// Places walls through a column-major 4x4; `inverse` uses the rigid inverse (R^T, -R^T t).
func probeTransformWalls(_ walls: [RoomWallSnapshot], _ m: [Double], inverse: Bool = false) -> [RoomWallSnapshot] {
  guard m.count == 16, m.allSatisfy(\.isFinite) else { return [] }
  var c0 = ProbeVector(m[0], m[1], m[2]), c1 = ProbeVector(m[4], m[5], m[6]), c2 = ProbeVector(m[8], m[9], m[10])
  var t = ProbeVector(m[12], m[13], m[14])
  if inverse {
    let r0 = c0, r1 = c1, r2 = c2
    c0 = ProbeVector(r0.x, r1.x, r2.x); c1 = ProbeVector(r0.y, r1.y, r2.y); c2 = ProbeVector(r0.z, r1.z, r2.z)
    t = -ProbeVector(probeDot(r0, t), probeDot(r1, t), probeDot(r2, t))
  }
  func apply(_ p: ProbeVector) -> ProbeVector { c0 * p.x + c1 * p.y + c2 * p.z }
  return walls.filter(\.isFinite).map { wall in
    let p = apply(ProbeVector(wall.x, wall.y, wall.z)) + t
    let x = apply(ProbeVector(cos(wall.yaw), 0, -sin(wall.yaw)))
    return RoomWallSnapshot(identifier: wall.identifier, x: p.x, y: p.y, z: p.z, yaw: atan2(-x.z, x.x),
                            width: wall.width, height: wall.height, depth: wall.depth)
  }
}

private func probeTagged(_ walls: [RoomWallSnapshot], _ prefix: String) -> [RoomWallSnapshot] {
  walls.map { RoomWallSnapshot(identifier: prefix + $0.identifier, x: $0.x, y: $0.y, z: $0.z, yaw: $0.yaw,
                               width: $0.width, height: $0.height, depth: $0.depth) }
}

/// Geometric-only nearest-wall matches (identifiers namespaced so a reused UUID cannot short-circuit).
func probeGeometricMatches(live: [RoomWallSnapshot], processed: [RoomWallSnapshot]) -> [RoomWallMatch] {
  matchRoomWalls(live: probeTagged(live, "l:"), processed: probeTagged(processed, "p:"))
}

struct ProbeShapeFit {
  let fit: RoomRigidFit
  let matched: Int
  let byIdentifier: Int
  let method: String
  let ambiguous: Bool
  let planeOffsets: [Double]

  var json: [String: Any] {
    var value = probeFitJSON(fit)
    value["matchedWalls"] = matched; value["byIdentifier"] = byIdentifier; value["method"] = method
    value["ambiguous"] = ambiguous
    value["translationAbsCm"] = probeNumber(hypot(hypot(fit.translationX, fit.translationZ), fit.translationY) * 100)
    value["planeOffsetCm"] = probeStats(planeOffsets.map { $0 * 100 })
    return value
  }
}

/// Rigid moving -> reference fit of two wall sets that may sit in unrelated frames (§6.2). Identifier matches
/// first; otherwise 4 yaw candidates from the dominant wall directions, centroid-aligned, each refined twice by
/// nearest-wall matching on the moved set. The final fit is computed directly from the chosen correspondences.
func probeShapeFit(reference: [RoomWallSnapshot], moving: [RoomWallSnapshot]) -> ProbeShapeFit? {
  let reference = reference.filter(\.isFinite), moving = moving.filter(\.isFinite)
  guard reference.count >= 2, moving.count >= 2 else { return nil }
  func offsets(_ matches: [RoomWallMatch], _ fit: RoomRigidFit) -> [Double] {
    matches.map { match in
      let moved = probeApplyFit(fit, ProbeVector(match.live.x, match.live.y, match.live.z))
      let delta = moved - ProbeVector(match.processed.x, match.processed.y, match.processed.z)
      return abs(probeDot(delta, probeWallNormal(match.processed)))
    }
  }
  // Identifier path.
  let ids = Set(reference.map(\.identifier))
  let idMatches = matchRoomWalls(live: moving.filter { ids.contains($0.identifier) }, processed: reference)
    .filter(\.byIdentifier)
  if idMatches.count >= 2, let fit = fitRoomWalls(idMatches), fit.rms <= 0.3 {
    return ProbeShapeFit(fit: fit, matched: idMatches.count, byIdentifier: idMatches.count, method: "identifier",
                         ambiguous: false, planeOffsets: offsets(idMatches, fit))
  }
  // Search path.
  func dominant(_ walls: [RoomWallSnapshot]) -> Double {
    var c = 0.0, s = 0.0
    for wall in walls { c += wall.width * cos(4 * wall.yaw); s += wall.width * sin(4 * wall.yaw) }
    return atan2(s, c) / 4
  }
  func centroid(_ walls: [RoomWallSnapshot]) -> ProbeVector {
    let n = Double(walls.count)
    return ProbeVector(walls.reduce(0) { $0 + $1.x } / n, walls.reduce(0) { $0 + $1.y } / n, walls.reduce(0) { $0 + $1.z } / n)
  }
  let byId = Dictionary(moving.map { ($0.identifier, $0) }, uniquingKeysWith: { first, _ in first })
  let cr = centroid(reference), cm = centroid(moving)
  let base = dominant(reference) - dominant(moving)
  struct Candidate { let fit: RoomRigidFit; let matches: [RoomWallMatch] }
  var candidates: [Candidate] = []
  for k in 0..<4 {
    let yaw = base + Double(k) * .pi / 2
    let c = cos(yaw), s = sin(yaw)
    var fit = RoomRigidFit(yaw: yaw, translationX: cr.x - (c * cm.x + s * cm.z), translationY: cr.y - cm.y,
                           translationZ: cr.z - (-s * cm.x + c * cm.z), rms: .infinity)
    var best: Candidate?
    for _ in 0..<3 {
      let moved = probeApplyFitToWalls(fit, moving)
      let geometric = probeGeometricMatches(live: moved, processed: reference)
      // Map each pair back to the original moving wall, then fit directly.
      let direct = geometric.compactMap { match -> RoomWallMatch? in
        guard let original = byId[String(match.live.identifier.dropFirst(2))] else { return nil }
        let processed = RoomWallSnapshot(identifier: String(match.processed.identifier.dropFirst(2)), x: match.processed.x,
          y: match.processed.y, z: match.processed.z, yaw: match.processed.yaw, width: match.processed.width,
          height: match.processed.height, depth: match.processed.depth)
        return RoomWallMatch(live: original, processed: processed, byIdentifier: false)
      }
      guard let refined = fitRoomWalls(direct) else { break }
      best = Candidate(fit: refined, matches: direct)
      fit = refined
    }
    if let best { candidates.append(best) }
  }
  candidates.sort {
    if $0.matches.count != $1.matches.count { return $0.matches.count > $1.matches.count }
    return $0.fit.rms < $1.fit.rms
  }
  guard let winner = candidates.first else { return nil }
  let ambiguous = candidates.dropFirst().contains {
    $0.matches.count == winner.matches.count && abs($0.fit.rms - winner.fit.rms) <= 0.01
      && probeYawDifferenceDegrees($0.fit.yaw * 180 / .pi, winner.fit.yaw * 180 / .pi) > 10
  }
  return ProbeShapeFit(fit: winner.fit, matched: winner.matches.count, byIdentifier: 0, method: "search",
                       ambiguous: ambiguous, planeOffsets: offsets(winner.matches, winner.fit))
}

/// Fraction of camera positions (ARKit world) whose (x, z) lies inside the walls' endpoint bounding box grown by
/// `margin`. Nil with fewer than 3 positions or no finite walls.
func probeCameraInRoom(_ camera: [ProbeVector], walls: [RoomWallSnapshot], margin: Double = 0.5) -> Double? {
  let camera = camera.filter(probeIsFinite), walls = walls.filter(\.isFinite)
  guard camera.count >= 3, !walls.isEmpty else { return nil }
  var minX = Double.infinity, maxX = -Double.infinity, minZ = Double.infinity, maxZ = -Double.infinity
  for wall in walls {
    let dx = cos(wall.yaw) * wall.width / 2, dz = -sin(wall.yaw) * wall.width / 2
    for (x, z) in [(wall.x - dx, wall.z - dz), (wall.x + dx, wall.z + dz)] {
      minX = min(minX, x); maxX = max(maxX, x); minZ = min(minZ, z); maxZ = max(maxZ, z)
    }
  }
  let inside = camera.filter { $0.x >= minX - margin && $0.x <= maxX + margin && $0.z >= minZ - margin && $0.z <= maxZ + margin }
  return Double(inside.count) / Double(camera.count)
}

struct ProbeFrameThresholds {
  static let continuousCm = 25.0, continuousYawDegrees = 5.0, resetCm = 50.0
  static let resetOriginM = 0.25, resetYawDegrees = 5.0, resetPreRunM = 0.5
  static let inWorld = 0.8, local = 0.2, minCameraSamples = 3
  static let identityCm = 10.0, identityDegrees = 2.0, reframedCm = 50.0, reframedDegrees = 10.0
  static var json: [String: Any] {
    ["continuousCm": continuousCm, "continuousYawDegrees": continuousYawDegrees, "resetCm": resetCm,
     "resetOriginM": resetOriginM, "resetYawDegrees": resetYawDegrees, "resetPreRunM": resetPreRunM,
     "cameraInWorld": inWorld, "cameraLocal": local, "cameraMargin": 0.5, "minCameraSamples": minCameraSamples,
     "identityCm": identityCm, "identityDegrees": identityDegrees, "reframedCm": reframedCm, "reframedDegrees": reframedDegrees]
  }
}

struct ProbeFrameVerdict {
  let continuityCm: Double?
  let continuityYawDegrees: Double?
  let continuous: Bool?
  let sessionReset: Bool?
  let roomInWorld: Bool?
  let builderReframed: Bool?
  let verdict: String

  var json: [String: Any] {
    ["continuityCm": continuityCm.map { probeNumber($0) } ?? NSNull(),
     "continuityYawDegrees": continuityYawDegrees.map { probeNumber($0, scale: 100) } ?? NSNull(),
     "continuous": continuous ?? NSNull(), "sessionReset": sessionReset ?? NSNull(),
     "roomInWorld": roomInWorld ?? NSNull(), "builderReframed": builderReframed ?? NSNull(), "verdict": verdict]
  }
}

/// §4.2 item 8. The verdict needs `roomInWorld`; the builder flag is reported beside it. Room 0 is
/// `undetermined` unless it has a preRun (P3-1c: an exterior segment ran first): without one its ARKit origin is
/// where its own scan starts, so a world frame and a room-local frame both put the camera inside the room (its
/// flags are still reported).
func probeFrameVerdict(index: Int, preRun: ProbePose?, postStart: ProbePose?, liveToBuilt: RoomRigidFit?,
                       cameraInBuilt: Double?, cameraSamples: Int, hasPreRun: Bool = false) -> ProbeFrameVerdict {
  typealias T = ProbeFrameThresholds
  var continuityCm: Double?, continuityYaw: Double?, continuous: Bool?, reset: Bool?
  if index > 0 || hasPreRun, let pre = preRun, let post = postStart {
    let distance = probeLength(post.position - pre.position)
    let yaw = probeYawDifferenceDegrees(post.yawDegrees, pre.yawDegrees)
    continuityCm = distance * 100; continuityYaw = yaw
    let signature = probeLength(post.position) <= T.resetOriginM && abs(post.yawDegrees) <= T.resetYawDegrees
      && probeLength(pre.position) > T.resetPreRunM
    reset = signature || distance * 100 > T.resetCm
    continuous = reset == true ? false : (distance * 100 <= T.continuousCm && yaw <= T.continuousYawDegrees)
  }
  var inWorld: Bool?
  if cameraSamples >= T.minCameraSamples, let fraction = cameraInBuilt {
    inWorld = fraction >= T.inWorld ? true : (fraction <= T.local ? false : nil)
  }
  var reframed: Bool?
  if let fit = liveToBuilt {
    let cm = hypot(hypot(fit.translationX, fit.translationZ), fit.translationY) * 100
    let degrees = abs(fit.yaw) * 180 / .pi
    if cm <= T.identityCm && degrees <= T.identityDegrees { reframed = false }
    else if cm > T.reframedCm || degrees > T.reframedDegrees { reframed = true }
  }
  let sameWorld = continuous == true
  let verdict: String
  switch (inWorld, sameWorld, reset == true) {
  case _ where index == 0 && !hasPreRun: verdict = "undetermined"
  case (true?, true, _): verdict = "world"
  case (true?, false, true): verdict = "sessionReset"
  case (false?, true, _): verdict = "roomLocal"
  case (false?, false, true): verdict = "both"
  default: verdict = "unknown"
  }
  return ProbeFrameVerdict(continuityCm: continuityCm, continuityYawDegrees: continuityYaw, continuous: continuous,
                           sessionReset: reset, roomInWorld: inWorld, builderReframed: reframed, verdict: verdict)
}

/// Run-level summary over the built non-rescan rooms' verdicts. `undetermined` verdicts (room 0 without a preRun)
/// are left out of `sharedFrame`; room 0 after an exterior segment carries a real verdict and counts. With no
/// determined room it is null.
func probeFrameDiagnosis(_ all: [String]) -> [String: Any] {
  var counts: [String: Int] = [:]
  for verdict in all { counts[verdict, default: 0] += 1 }
  let verdicts = all.filter { $0 != "undetermined" }
  let shared: Any
  if verdicts.contains(where: { ["sessionReset", "roomLocal", "both"].contains($0) }) { shared = false }
  else if !verdicts.isEmpty && verdicts.allSatisfy({ $0 == "world" }) { shared = true }
  else { shared = NSNull() }
  return ["sharedFrame": shared, "counts": counts, "thresholds": ProbeFrameThresholds.json]
}

/// Tags door residuals with their frame (§5). Excluded pre-merge residuals keep their pairs but lose the summary.
func probeTagResiduals(_ residuals: ProbeDoorResiduals, frame: String, excluded: Bool = false) -> [String: Any] {
  var value = residuals.json
  value["frame"] = frame
  if excluded { value["excluded"] = true; value["tangentialAbsCm"] = NSNull(); value["withinTangential35Cm"] = NSNull() }
  return value
}

/// §6.1 item 3: loop closure through hidden per-room transforms. Tries the transform and its inverse; keeps the
/// direction with more matches, then the lower RMS. Nil when no shared 16-number key gives a fit.
func probeHiddenFit(original: [RoomWallSnapshot], originalTransforms: [String: [Double]],
                    rescan: [RoomWallSnapshot], rescanTransforms: [String: [Double]]) -> [String: Any]? {
  let keys = Set(originalTransforms.keys).intersection(rescanTransforms.keys)
    .filter { originalTransforms[$0]!.count == 16 && rescanTransforms[$0]!.count == 16 }.sorted()
  guard let key = keys.first else { return nil }
  var best: (direction: String, matches: Int, fit: RoomRigidFit)?
  for (direction, inverse) in [("forward", false), ("inverse", true)] {
    let a = probeTransformWalls(original, originalTransforms[key]!, inverse: inverse)
    let b = probeTransformWalls(rescan, rescanTransforms[key]!, inverse: inverse)
    let matches = probeGeometricMatches(live: b, processed: a)
    guard let fit = fitRoomWalls(matches) else { continue }
    if best == nil || matches.count > best!.matches || (matches.count == best!.matches && fit.rms < best!.fit.rms - 1e-6) {
      best = (direction, matches.count, fit)
    }
  }
  guard let best else { return nil }
  var value = probeFitJSON(best.fit)
  value["key"] = key; value["direction"] = best.direction; value["matchedWalls"] = best.matches
  value["translationAbsCm"] = probeNumber(hypot(hypot(best.fit.translationX, best.fit.translationZ), best.fit.translationY) * 100)
  return value
}

/// §6.1 item 2: the rescan's and room 0's structure rooms (assigned by probeMergeMovement) fitted in the one
/// structure frame. `merged` when the structure has fewer rooms than inputs.
func probeStructureLoopClosure(inputs: [[RoomWallSnapshot]], structure: [[RoomWallSnapshot]], original: Int,
                               rescan: Int) -> [String: Any] {
  let movement = probeMergeMovement(inputs: inputs, structure: structure)
  var value: [String: Any] = ["merged": structure.count < inputs.count, "inputRooms": inputs.count,
                              "structureRooms": structure.count]
  guard original < movement.count, rescan < movement.count,
    let a = movement[original].structureRoom, let b = movement[rescan].structureRoom, a != b else {
    value["fit"] = NSNull(); return value
  }
  let matches = probeGeometricMatches(live: structure[b], processed: structure[a])
  value["matchedWalls"] = matches.count
  value["fit"] = fitRoomWalls(matches).map(probeFitJSON) ?? NSNull()
  return value
}

/// Nearest-rank percentile, the same rule as `detectorPercentile` (RoomDetectorMath.swift), kept here so the host
/// tests do not need the RoomPlan-dependent detector sources.
func probePercentile(_ values: [Double], _ fraction: Double) -> Double? {
  let sorted = values.filter { $0.isFinite && $0 >= 0 }.sorted()
  guard !sorted.isEmpty else { return nil }
  return sorted[min(sorted.count - 1, max(0, Int(ceil(Double(sorted.count) * fraction)) - 1))]
}

/// §7.2: per-room detector deltas. Marks clamp to the current counts, so a call after the detector's arrays were
/// cleared (stop) never slices out of range.
struct ProbeDetectorRoomMarks {
  private var seen = 0, inferred = 0, skippedBusy = 0, unplaced = 0, inference = 0

  mutating func take(seen: Int, inferred: Int, skippedBusy: Int, unplaced: Int, inference values: [Double]) -> [String: Any] {
    let from = min(inference, values.count)
    let slice = Array(values[from...])
    let row: [String: Any] = [
      "framesSeen": max(0, seen - self.seen), "inferred": max(0, inferred - self.inferred),
      "skippedBusy": max(0, skippedBusy - self.skippedBusy), "unplacedTracking": max(0, unplaced - self.unplaced),
      "inferenceP50Ms": probePercentile(slice, 0.5).map { probeNumber($0) } ?? NSNull(),
      "inferenceP95Ms": probePercentile(slice, 0.95).map { probeNumber($0) } ?? NSNull()]
    self.seen = seen; self.inferred = inferred; self.skippedBusy = skippedBusy; self.unplaced = unplaced
    inference = values.count
    return row
  }
}

// MARK: - P3-1c exterior probe (docs/tasks/mobile/P3-1c-exterior-probe.md; raw taps/planes plus live values only)

/// A vector for JSON, rounded (positions at 1 mm by default); non-finite components become null.
func probeVectorJSON(_ v: ProbeVector, scale: Double = 1000) -> [Any] {
  [v.x, v.y, v.z].map { probeNumber($0, scale: scale) }
}

/// Horizontal (XZ) distance in metres.
func probeHorizontalDistance(_ a: ProbeVector, _ b: ProbeVector) -> Double { hypot(a.x - b.x, a.z - b.z) }

struct ProbePathSample {
  let t: Double
  let position: ProbeVector
}

/// §6.1 live path: the sum of horizontal steps between consecutive normal-tracking samples. A step faster than
/// `jumpSpeed` (5 m in 1 s; longer gaps scale the limit) is a tracking jump: counted, not added.
func probePathLength(samples: [ProbePathSample], jumpSpeed: Double = 5) -> (lengthM: Double, jumps: Int) {
  let samples = samples.filter { $0.t.isFinite && probeIsFinite($0.position) }
  var length = 0.0, jumps = 0
  for (a, b) in zip(samples, samples.dropFirst()) {
    let step = probeHorizontalDistance(a.position, b.position)
    if step > jumpSpeed * max(1, b.t - a.t) { jumps += 1 } else { length += step }
  }
  return (length, jumps)
}

/// §6.5 `startReturnCm`: the last Kontrol noktası tap against the first one (3D, cm); nil with fewer than two.
func probeStartReturn(taps: [ProbeVector]) -> Double? {
  let taps = taps.filter(probeIsFinite)
  guard let first = taps.first, let last = taps.last, taps.count >= 2 else { return nil }
  return probeLength(last - first) * 100
}

/// The tap a repeat refers to: the nearest non-repeat tap of the same label in the run (by the new tap's point),
/// or the label's first tap when the new tap or the candidates have no point (far labels).
func probeExteriorRepeatOriginal(label: String, point: ProbeVector?, taps: [ProbeExteriorTap]) -> ProbeExteriorTap? {
  let originals = taps.filter { $0.label == label && $0.repeatOf == nil }
  if let point {
    let placed = originals.compactMap { tap in (tap.anchorPoint ?? tap.point).map { (tap, probeLength($0 - point)) } }
    if let nearest = placed.min(by: { $0.1 < $1.1 }) { return nearest.0 }
  }
  return originals.first
}

struct ProbeExteriorPrecondition: Equatable {
  let refused: String?
  let warning: String?
  static let ok = ProbeExteriorPrecondition(refused: nil, warning: nil)
}

/// §4.3. `alignment` is the session configuration's world alignment ("gravity", "gravityAndHeading", "camera"), nil
/// when the session has no configuration yet (exterior first: the fresh path sets gravity). `battery` is the 0...1
/// level (nil when unknown, which does not refuse). Run start: battery >= 80 % and thermal nominal or fair. Later
/// segments: battery >= 25 %, serious thermal is allowed with a warning, critical is refused.
func probeExteriorPreconditions(alignment: String?, isRunStart: Bool, battery: Double?,
                                thermal: String) -> ProbeExteriorPrecondition {
  if let alignment, alignment != "gravity" { return ProbeExteriorPrecondition(refused: "worldAlignment", warning: nil) }
  if isRunStart {
    if let battery, battery < 0.8 { return ProbeExteriorPrecondition(refused: "battery", warning: nil) }
    guard thermal == "nominal" || thermal == "fair" else { return ProbeExteriorPrecondition(refused: "thermal", warning: nil) }
    return .ok
  }
  if thermal == "critical" { return ProbeExteriorPrecondition(refused: "thermal", warning: nil) }
  if let battery, battery < 0.25 { return ProbeExteriorPrecondition(refused: "battery", warning: nil) }
  return ProbeExteriorPrecondition(refused: nil, warning: thermal == "serious" ? "thermal" : nil)
}

struct ProbeExteriorHit {
  let method: String
  let point: ProbeVector
  let distance: Double
  var json: [String: Any] { ["method": method, "point": probeVectorJSON(point), "distanceM": probeNumber(distance, scale: 1000)] }
}

/// One crosshair tap (§6.3). Numbers only: the ray, raycast hit points, the camera position and the anchor read.
struct ProbeExteriorTap {
  let id: Int
  let label: String
  let group: Int
  let side: String?
  let target: String?
  let cladding: String?
  let t: Double
  let ext: Int
  let tracking: String
  let rayOrigin: ProbeVector
  let rayDirection: ProbeVector
  let hits: [ProbeExteriorHit]
  /// The winning hit (near labels only); far labels keep the ray only.
  let point: ProbeVector?
  let camera: ProbeVector
  let cameraYawDegrees: Double
  let repeatOf: Int?
  let anchorName: String?
  /// The named anchor's position at segment end (ARKit's corrected position for the tap).
  var anchorPoint: ProbeVector? = nil

  var anchorShiftCm: Double? {
    guard let anchorPoint, let point else { return nil }
    return probeLength(anchorPoint - point) * 100
  }

  var json: [String: Any] {
    ["id": id, "label": label, "group": group, "side": side ?? NSNull(), "target": target ?? NSNull(),
     "cladding": cladding ?? NSNull(), "t": probeNumber(t, scale: 100), "ext": ext, "tracking": tracking,
     "ray": ["origin": probeVectorJSON(rayOrigin), "direction": probeVectorJSON(rayDirection, scale: 100_000)],
     "hits": hits.map(\.json), "point": point.map { probeVectorJSON($0) } ?? NSNull(),
     "camera": ["position": probeVectorJSON(camera), "yawDegrees": probeNumber(cameraYawDegrees, scale: 100)],
     "repeatOf": repeatOf ?? NSNull(), "anchorName": anchorName ?? NSNull(),
     "anchorPoint": anchorPoint.map { probeVectorJSON($0) } ?? NSNull(),
     "anchorShiftCm": anchorShiftCm.map { probeNumber($0) } ?? NSNull()]
  }
}

/// Latest values of one ARPlaneAnchor (§6.4). No boundary vertices; the in-memory identifier never reaches the file.
struct ProbeExteriorPlane {
  let index: Int
  var alignment: String
  var classification: String
  var center: ProbeVector
  /// Heading of the plane normal on XZ, atan2(n.x, n.z) in degrees; nil for a (near) horizontal plane.
  var yawDegrees: Double?
  var extent: [Double]
  let firstSeen: Double
  var lastUpdated: Double
  var updates: Int

  init(index: Int, alignment: String, classification: String, center: ProbeVector, normal: ProbeVector, extent: [Double], t: Double) {
    self.index = index; self.alignment = alignment; self.classification = classification; self.center = center
    yawDegrees = probeExteriorNormalYaw(normal); self.extent = extent; firstSeen = t; lastUpdated = t; updates = 1
  }

  /// Takes a new poll; `updates` counts the polls whose values changed.
  mutating func update(alignment: String, classification: String, center: ProbeVector, normal: ProbeVector, extent: [Double], t: Double) {
    let yaw = probeExteriorNormalYaw(normal)
    let changed = alignment != self.alignment || classification != self.classification
      || probeLength(center - self.center) > 0.0005 || zip(extent, self.extent).contains { abs($0 - $1) > 0.0005 }
      || (yaw ?? 0) != (yawDegrees ?? 0)
    guard changed else { return }
    self.alignment = alignment; self.classification = classification; self.center = center; yawDegrees = yaw
    self.extent = extent; lastUpdated = t; updates += 1
  }

  var json: [String: Any] {
    ["index": index, "alignment": alignment, "classification": classification, "center": probeVectorJSON(center),
     "yawDegrees": yawDegrees.map { probeNumber($0, scale: 100) } ?? NSNull(),
     "extent": extent.map { probeNumber($0, scale: 1000) }, "firstSeen": probeNumber(firstSeen, scale: 100),
     "lastUpdated": probeNumber(lastUpdated, scale: 100), "updates": updates]
  }
}

func probeExteriorNormalYaw(_ normal: ProbeVector) -> Double? {
  guard probeIsFinite(normal), hypot(normal.x, normal.z) > 0.1 else { return nil }
  return atan2(normal.x, normal.z) * 180 / .pi
}

/// §6.4 at segment end: planes whose centre is more than `maxDistance` (horizontally) from every Cephe köşesi tap of
/// the segment are dropped (none kept without facade taps), then the earliest `cap` are kept.
func probeExteriorKeptPlanes(_ planes: [ProbeExteriorPlane], facadeTaps: [ProbeVector], maxDistance: Double = 3,
                             cap: Int = 300) -> (kept: [ProbeExteriorPlane], droppedFar: Int, droppedPlanes: Int) {
  let taps = facadeTaps.filter(probeIsFinite)
  let near = planes.filter { plane in taps.contains { probeHorizontalDistance($0, plane.center) <= maxDistance } }
    .sorted { ($0.firstSeen, $0.index) < ($1.firstSeen, $1.index) }
  return (Array(near.prefix(cap)), planes.count - near.count, max(0, near.count - cap))
}

/// One exterior segment (§6.2). Planes are written only at segment end, after the far-plane filter.
struct ProbeExteriorSegment {
  let index: Int
  let startedAt: Double
  let afterRooms: Int
  var endedAt: Double?
  var endedBy: String?
  var refused: String?
  var configSource: String?
  var original: Any = NSNull()
  var applied: Any = NSNull()
  var entry: [String: Any] = ["preRun": NSNull(), "postRun": NSNull(), "entryGapMs": NSNull(),
                              "framesAdvancingAfterRun": NSNull(), "trackingAfterRunMs": NSNull()]
  var previewMode = "captureView"
  /// The owner's chip answer (E0): whether the preview is live.
  var previewLive: Bool?
  var delegateUnchanged: Bool?
  var overlayDetachFramesAdvance: Bool?
  var tracking: [String: Double] = [:]
  var thermalSeconds: [String: Double] = [:]
  var batteryStart: Any = NSNull()
  var batteryEnd: Any = NSNull()
  var persistMsMax: Double?
  var taps: [ProbeExteriorTap] = []
  var planes: [ProbeExteriorPlane] = []
  var path: [ProbePathSample] = []
  var droppedFar = 0
  var droppedPlanes = 0
  var anchorsLeft: Int?

  init(index: Int, startedAt: Double, afterRooms: Int) {
    self.index = index; self.startedAt = startedAt; self.afterRooms = afterRooms
  }

  /// The last baseline (Ölçü bandı) group's first two non-repeat taps, 3D distance in metres.
  var lastBaselineM: Double? {
    guard let group = taps.last(where: { $0.label == "baseline" && $0.repeatOf == nil })?.group else { return nil }
    let points = taps.filter { $0.label == "baseline" && $0.group == group && $0.repeatOf == nil }.compactMap(\.point)
    guard points.count >= 2 else { return nil }
    return probeLength(points[1] - points[0])
  }

  var live: [String: Any] {
    let path = probePathLength(samples: path)
    let checkpoint = probeStartReturn(taps: taps.filter { $0.label == "checkpoint" }.compactMap(\.point))
    return ["taps": taps.count, "pathLengthM": probeNumber(path.lengthM, scale: 100), "jumps": path.jumps,
            "startReturnCm": checkpoint.map { probeNumber($0) } ?? NSNull(),
            "lastBaselineM": lastBaselineM.map { probeNumber($0, scale: 1000) } ?? NSNull()]
  }

  var json: [String: Any] {
    ["index": index, "startedAtSeconds": probeNumber(startedAt), "endedAtSeconds": endedAt.map { probeNumber($0) } ?? NSNull(),
     "endedBy": endedBy ?? NSNull(), "afterRooms": afterRooms, "refused": refused ?? NSNull(),
     "configSource": configSource ?? NSNull(), "original": original, "applied": applied, "entry": entry,
     "previewMode": previewMode, "previewLive": previewLive ?? NSNull(), "delegateUnchanged": delegateUnchanged ?? NSNull(),
     "overlayDetachFramesAdvance": overlayDetachFramesAdvance ?? NSNull(),
     "tracking": tracking.mapValues { probeNumber($0) }, "thermalSeconds": thermalSeconds.mapValues { probeNumber($0) },
     "batteryStart": batteryStart, "batteryEnd": batteryEnd,
     "persistMsMax": persistMsMax.map { probeNumber($0) } ?? NSNull(), "live": live,
     "taps": taps.map(\.json), "planes": planes.map(\.json), "droppedFar": droppedFar, "droppedPlanes": droppedPlanes,
     "anchorsLeft": anchorsLeft ?? NSNull()]
  }
}

// MARK: - Run file (crash-safe)

/// The run document. It is written with `end: null` before room 1 and rewritten atomically after
/// every room and at the end; a file still holding `end: null` lists as crashed.
struct MultiRoomRunDocument {
  var device: String
  var osVersion: String
  var startedAt: String
  var mode: String
  var rooms: [[String: Any]] = []
  var samples: [[String: Any]] = []
  var session: [String: Any] = [:]
  var doorResiduals: Any = NSNull()
  var loopClosure: Any = NSNull()
  var mergeMovement: Any = NSNull()
  var structure: Any = NSNull()
  var structureScaling: Any = NSNull()
  var restartGate: Any = NSNull()
  // Version 2 (P3-1b).
  var frameDiagnosis: Any = NSNull()
  var doorResidualsPreMerge: Any = NSNull()
  var structureFit: Any = NSNull()
  var detector: Any = NSNull()
  // Version 3 (P3-1c).
  var exteriorOptions: [String: Any] = ["startWith": "room", "overlay": "0"]
  var exteriorSegments: [[String: Any]] = []
  var end: (reason: String, at: String)?
  /// True while StructureBuilder runs after an ending: the reason is known, the results are not yet written.
  var endPending = false

  var json: [String: Any] {
    ["version": 3, "device": device, "osVersion": osVersion, "buildConfig": "Debug", "startedAt": startedAt,
     "mode": mode, "rooms": rooms, "samples": samples, "session": session, "doorResiduals": doorResiduals,
     "loopClosure": loopClosure, "mergeMovement": mergeMovement, "structure": structure,
     "structureScaling": structureScaling, "restartGate": restartGate, "frameDiagnosis": frameDiagnosis,
     "doorResidualsPreMerge": doorResidualsPreMerge, "structureFit": structureFit, "detector": detector,
     "exterior": ["options": exteriorOptions, "segments": exteriorSegments],
     "end": end.map { endPending ? ["reason": $0.reason, "at": $0.at, "pending": true] as [String: Any]
                                 : ["reason": $0.reason, "at": $0.at] as [String: Any] } ?? NSNull()]
  }
}

/// Summary row for the dev list. `end: null` (or a missing/malformed end) means the app died mid-run,
/// unless the file is the currently active run. Reads version 1, 2 and 3 files: a missing version is 1, the
/// v2-only fields default to null / "off", and `exteriorSegments` (v3, segments that ran) defaults to 0.
func multiRoomRunListEntry(name: String, json: [String: Any], active: Bool = false) -> [String: Any] {
  let rooms = json["rooms"] as? [[String: Any]] ?? []
  let end = json["end"] as? [String: Any]
  let reason = active ? "running" : ((end?["reason"] as? String) ?? "crashed")
  let structure = json["structure"] as? [String: Any]
  let session = json["session"] as? [String: Any]
  return ["id": String(name.dropLast(5)), "startedAt": json["startedAt"] as? String ?? "",
          "rooms": rooms.count, "builtRooms": rooms.filter { $0["room"] is [String: Any] }.count,
          "endReason": reason, "structureOk": structure?["ok"] as? Bool ?? false,
          "charging": session?["charging"] as? Bool ?? false, "mode": json["mode"] as? String ?? "",
          "endPending": end?["pending"] as? Bool ?? false, "version": json["version"] as? Int ?? 1,
          "sharedFrame": (json["frameDiagnosis"] as? [String: Any])?["sharedFrame"] as? Bool ?? NSNull(),
          "detector": (json["detector"] as? [String: Any])?["mode"] as? String ?? "off",
          "exteriorSegments": ((json["exterior"] as? [String: Any])?["segments"] as? [[String: Any]] ?? [])
            .filter { $0["refused"] == nil || $0["refused"] is NSNull }.count]
}

/// Run file names are `run-<13-digit epoch ms>.json`; anything else in the folder is ignored.
func multiRoomRunFileName(epochMillis: Int64) -> String { String(format: "run-%013lld.json", epochMillis) }
func isMultiRoomRunFileName(_ name: String) -> Bool {
  name.range(of: "^run-[0-9]{13}\\.json$", options: .regularExpression) != nil
}

#endif
