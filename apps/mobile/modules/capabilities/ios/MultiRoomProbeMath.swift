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
            "tangentialAbsCm": probeStats(tangential)]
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

  var json: [String: Any] {
    ["input": input, "structureRoom": structureRoom ?? NSNull(), "byIdentifier": byIdentifier,
     "matchedWalls": matchedWalls, "translationCm": translation.map { probeNumber($0 * 100) } ?? NSNull(),
     "rotationDegrees": rotationDegrees.map { probeNumber($0, scale: 100) } ?? NSNull(),
     "rmsCm": rms.map { probeNumber($0 * 100) } ?? NSNull()]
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
      rotationDegrees: fit.map { abs($0.yaw) * 180 / .pi }, rms: fit?.rms)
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

  mutating func add(t: Double, room: Int?, phase: String, thermal: String, footprint: UInt64?, available: UInt64?, tracking code: String) {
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
  var end: (reason: String, at: String)?
  /// True while StructureBuilder runs after an ending: the reason is known, the results are not yet written.
  var endPending = false

  var json: [String: Any] {
    ["version": 1, "device": device, "osVersion": osVersion, "buildConfig": "Debug", "startedAt": startedAt,
     "mode": mode, "rooms": rooms, "samples": samples, "session": session, "doorResiduals": doorResiduals,
     "loopClosure": loopClosure, "mergeMovement": mergeMovement, "structure": structure,
     "structureScaling": structureScaling, "restartGate": restartGate,
     "end": end.map { endPending ? ["reason": $0.reason, "at": $0.at, "pending": true] as [String: Any]
                                 : ["reason": $0.reason, "at": $0.at] as [String: Any] } ?? NSNull()]
  }
}

/// Summary row for the dev list. `end: null` (or a missing/malformed end) means the app died mid-run,
/// unless the file is the currently active run.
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
          "endPending": end?["pending"] as? Bool ?? false]
}

/// Run file names are `run-<13-digit epoch ms>.json`; anything else in the folder is ignored.
func multiRoomRunFileName(epochMillis: Int64) -> String { String(format: "run-%013lld.json", epochMillis) }
func isMultiRoomRunFileName(_ name: String) -> Bool {
  name.range(of: "^run-[0-9]{13}\\.json$", options: .regularExpression) != nil
}

#endif
