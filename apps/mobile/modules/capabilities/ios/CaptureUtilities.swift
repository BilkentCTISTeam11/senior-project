import Foundation
#if DEBUG && canImport(RoomPlan)
import RoomPlan
#endif

// Shared with Quick Look; no ObjectCapture SDK symbols are referenced on the simulator.
enum CapabilityOperation {
  case room, ar, objectCapture, reconstruction, homeCapture, productDepth
  #if DEBUG
  case multiRoomProbe
  #endif
}

// Cancellation may target its own operation, but may never interrupt a different one.
func permitsCapabilityEntry(_ active: CapabilityOperation?, cancelling: CapabilityOperation? = nil) -> Bool {
  active == nil || (cancelling != nil && active == cancelling)
}

#if DEBUG && canImport(RoomPlan)
/// Numeric RoomPlan capture-error code for dev probes (0 = none/unknown). Shared by RoomCaptureHost
/// and the multi-room probe; moved unchanged from RoomCaptureHost.probeRoomPlanCode.
func roomPlanCaptureErrorCode(_ error: Error?) -> Int {
  guard let error = error as? RoomCaptureSession.CaptureError else { return 0 }
  switch error {
  case .exceedSceneSizeLimit: return 1
  case .deviceTooHot: return 2
  case .worldTrackingFailure: return 3
  case .invalidARConfiguration: return 4
  case .deviceNotSupported: return 5
  case .internalError: return 6
  @unknown default: return 0
  }
}
#endif

func captureUUID(_ value: String) throws -> UUID {
  guard let id = UUID(uuidString: value) else { throw CaptureFileError.notFound }
  return id
}

enum CaptureFileError: Error { case notFound, storageFull, invalidMeta }

func hasObjectCaptureSpace(_ bytes: Int64?) -> Bool { (bytes ?? 0) >= 1_500_000_000 }
func captureLabel(_ labels: [String: String], _ key: String) -> String { labels[key] ?? "" }

// Foundation does not resolve an existing parent symlink when the final file does not
// exist yet. Resolve components explicitly so creation paths are checked as well.
private func canonicalCapturePath(_ url: URL) -> String? {
  guard url.isFileURL else { return nil }
  var pending = (url.path as NSString).pathComponents
  var resolved = URL(fileURLWithPath: "/", isDirectory: true)
  var links = 0
  while !pending.isEmpty {
    let component = pending.removeFirst()
    if component == "/" || component == "." { continue }
    if component == ".." { resolved.deleteLastPathComponent(); continue }
    let candidate = resolved.appendingPathComponent(component)
    if let target = try? FileManager.default.destinationOfSymbolicLink(atPath: candidate.path) {
      links += 1
      guard links <= 40 else { return nil }
      if target.hasPrefix("/") { resolved = URL(fileURLWithPath: "/", isDirectory: true) }
      pending = (target as NSString).pathComponents + pending
    } else { resolved = candidate }
  }
  return resolved.path
}

func isCapturePathContained(_ url: URL, in root: URL) -> Bool {
  guard let base = canonicalCapturePath(root), let path = canonicalCapturePath(url) else { return false }
  return path.hasPrefix(base + "/")
}

func objectCaptureRoot() throws -> URL {
  try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                             appropriateFor: nil, create: false).appendingPathComponent("object-capture", isDirectory: true)
}

func localObjectCapturePreview(_ url: URL) -> URL? {
  guard url.isFileURL, url.host == nil || url.host == "" || url.host == "localhost",
    let root = try? objectCaptureRoot(), isCapturePathContained(url, in: root) else { return nil }
  let resolved = url.resolvingSymlinksInPath().standardizedFileURL
  guard (try? resolved.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { return nil }
  return resolved
}

struct ReconstructionProgressThrottle {
  private(set) var lastEmission: TimeInterval?
  mutating func take(_ fraction: Double, now: TimeInterval) -> Double? {
    guard fraction.isFinite else { return nil }
    if let lastEmission, now - lastEmission < 0.25 { return nil }
    lastEmission = now
    return min(1, max(0, fraction))
  }
}

// Keep interruption history for the whole scan; didBecomeActive may precede the SDK's
// eventual failure. The grace window also covers activation without an observed resign.
struct CaptureInterruptionHistory {
  private(set) var wasBackgrounded = false
  private var activeGraceUntil: TimeInterval?
  mutating func becameInactive() { wasBackgrounded = true }
  mutating func becameActive(now: TimeInterval) { activeGraceUntil = now + 5 }
  func interruptedFailure(now: TimeInterval) -> Bool {
    wasBackgrounded || activeGraceUntil.map { now < $0 } == true
  }
}

func shouldDiscardObjectCapture(outcome: String?, imageCount: Int) -> Bool {
  outcome == "CANCELLED" || outcome == "CAPTURE_FAILED" || (outcome == "INTERRUPTED" && imageCount == 0)
}

// Fixed-product mode (OC-06d, minimal): Finish is allowed once a full pass is done, or at any
// time during capturing after `minShots` images. A requested finish that fails is FINISH_FAILED,
// which is never discarded (see shouldDiscardObjectCapture), so the resume path keeps the images.
let objectCaptureDefaultMinShots = 20
func objectCaptureMinShots(_ value: String?) -> Int {
  guard let value, let parsed = Int(value), parsed >= 1, parsed <= 1000 else { return objectCaptureDefaultMinShots }
  return parsed
}
// "Vazgeç" deletes the capture (CANCELLED is always discarded above), so it asks first as soon as one image exists,
// not only once Finish is unlocked (owner's test, 2026-11-15). With no image there is nothing to lose: it leaves at once.
func objectCaptureCancelAsks(shots: Int) -> Bool { shots > 0 }
func canFinishObjectCapture(capturing: Bool, paused: Bool, passComplete: Bool, shots: Int, minShots: Int) -> Bool {
  capturing && !paused && (passComplete || shots >= max(1, minShots))
}
// OC-07 07e: what the phone shot, kept in meta.json and sent with the model. meta.json stays `[String: String]` (a record
// it cannot parse is pruned), so every fact is a string. `userCompletedScanPass` is "at least one scan pass of this capture
// was completed": the SDK's own flag resets when a new pass begins, so the passes are counted here.
let objectCaptureFactKeys = ["captureFactsVersion", "captureUserCompletedScanPass", "captureShotsTaken",
                             "captureScanPasses", "captureCompletedScanPasses"]
func objectCaptureFactsRecord(shotsTaken: Int, scanPasses: Int, completedScanPasses: Int) -> [String: String] {
  let passes = min(100, max(1, scanPasses))
  let completed = min(passes, max(0, completedScanPasses))
  return ["captureFactsVersion": "1", "captureUserCompletedScanPass": completed > 0 ? "true" : "false",
          "captureShotsTaken": String(min(10_000, max(0, shotsTaken))), "captureScanPasses": String(passes),
          "captureCompletedScanPasses": String(completed)]
}
/// The passes of one capture. A new pass is begun only after a completed one (the model's guards), so it counts that one.
struct ObjectCapturePassTally: Equatable {
  private(set) var started = 1
  private(set) var completed = 0
  mutating func beganNewPass() { started += 1; completed += 1 }
  /// The record at the end: the current pass counts when the session says it is complete.
  func record(shotsTaken: Int, currentPassComplete: Bool) -> [String: String] {
    objectCaptureFactsRecord(shotsTaken: shotsTaken, scanPasses: started, completedScanPasses: completed + (currentPassComplete ? 1 : 0))
  }
}
// OC-06 06c-1: evidence frame selection, the pure part (the ImageIO part is ObjectCaptureEvidence.swift).
/// `runs` consecutive, near-equal index ranges over `count` images; with fewer images than runs, one image per run.
func evidenceRuns(count: Int, runs: Int) -> [Range<Int>] {
  guard count > 0, runs > 0 else { return [] }
  let n = min(count, runs)
  return (0..<n).map { (count * $0 / n)..<(count * ($0 + 1) / n) }
}
/// At most `max` evenly spaced indices of a run (the centres of `max` equal slices); the whole run when it is shorter.
func evidenceCandidates(run: Range<Int>, max: Int) -> [Int] {
  guard !run.isEmpty, max > 0 else { return [] }
  if run.count <= max { return Array(run) }
  return (0..<max).map { run.lowerBound + run.count * (2 * $0 + 1) / (2 * max) }
}
/// Position of the highest score. A missing or non-finite score is skipped; a tie goes to the position nearest the middle.
func pickSharpest(_ scores: [Double?]) -> Int? {
  let middle = Double(scores.count - 1) / 2
  var best: (index: Int, score: Double)?
  for (index, value) in scores.enumerated() {
    guard let score = value, score.isFinite else { continue }
    if let current = best {
      let closer = abs(Double(index) - middle) < abs(Double(current.index) - middle)
      if score > current.score || (score == current.score && closer) { best = (index, score) }
    } else { best = (index, score) }
  }
  return best?.index
}
/// Variance of the 4-neighbour Laplacian over a grey buffer (row-major, `width` bytes a row): higher is sharper.
func laplacianVariance(_ grey: [UInt8], width: Int, height: Int) -> Double? {
  guard width >= 3, height >= 3, grey.count >= width * height else { return nil }
  var sum = 0.0, squares = 0.0
  for y in 1..<(height - 1) {
    for x in 1..<(width - 1) {
      let i = y * width + x
      let value = Double(4 * Int(grey[i]) - Int(grey[i - 1]) - Int(grey[i + 1]) - Int(grey[i - width]) - Int(grey[i + width]))
      sum += value; squares += value * value
    }
  }
  let n = Double((width - 2) * (height - 2)), mean = sum / n
  return squares / n - mean * mean
}
/// The size a frame is written at: never enlarged, the long side at most `maxEdge`.
func evidenceTargetSize(width: Int, height: Int, maxEdge: Int) -> (width: Int, height: Int)? {
  guard width > 0, height > 0, maxEdge > 0 else { return nil }
  let long = max(width, height)
  if long <= maxEdge { return (width, height) }
  let scale = Double(maxEdge) / Double(long)
  return (max(1, Int((Double(width) * scale).rounded())), max(1, Int((Double(height) * scale).rounded())))
}
/// Capture order of the session's image files: by creation date when every file has one, the name (numbers compared as
/// numbers) breaking ties; by name alone otherwise. The session's file naming is not known from code (OC-06 06a records it).
func orderCaptureImages(names: [String], dates: [Date?]) -> [String] {
  let byName: (String, String) -> Bool = { $0.compare($1, options: [.numeric, .caseInsensitive]) == .orderedAscending }
  guard names.count == dates.count, !dates.contains(where: { $0 == nil }) else { return names.sorted(by: byName) }
  return zip(names, dates).sorted { a, b in a.1! != b.1! ? a.1! < b.1! : byName(a.0, b.0) }.map { $0.0 }
}
// OC-06 local retention, applied when captures are listed. A folder goes when it is older than 14 days, or when its
// record was read and is not a record (it could never be listed, so never deleted). A folder that changed within the
// last hour is never touched: something may still be writing to it. A record that is missing or cannot be read is not
// "unparseable": such a folder goes only by its own age.
let objectCaptureMaxAgeDays = 14.0
let objectCapturePruneQuietSeconds = 3_600.0
enum ObjectCaptureRecordState { case parsed, unparseable, missing }
func shouldPruneObjectCapture(record: ObjectCaptureRecordState, createdAt: String?, folderCreatedAt: Date?,
                              lastModifiedAt: Date?, now: Date) -> Bool {
  if let lastModifiedAt, now.timeIntervalSince(lastModifiedAt) < objectCapturePruneQuietSeconds { return false }
  if record == .unparseable { return true }
  let recorded = record == .parsed ? createdAt.flatMap { ISO8601DateFormatter().date(from: $0) } : nil
  guard let date = recorded ?? folderCreatedAt else { return false }
  return now.timeIntervalSince(date) > objectCaptureMaxAgeDays * 86_400
}
// After finish(): the session must leave `capturing` within 20 s and reach `completed` within 120 s.
func objectCaptureFinishTimedOut(requestedAt: TimeInterval, now: TimeInterval, stillCapturing: Bool) -> Bool {
  now - requestedAt >= (stillCapturing ? 20 : 120)
}

// Promise settlement and SDK resource release are separate. A timeout may settle the
// promise, but must never unlock reconstruction while the capture session is alive.
struct CaptureSettlementGate {
  private(set) var promiseSettled = false
  private(set) var operationReleased = false
  mutating func takeSettlement(dismissed: Bool, sessionReleased: Bool, timedOut: Bool) -> Bool {
    guard !promiseSettled, dismissed, sessionReleased || timedOut else { return false }
    promiseSettled = true
    return true
  }
  mutating func takeRelease(sessionReleased: Bool) -> Bool {
    guard promiseSettled, sessionReleased, !operationReleased else { return false }
    operationReleased = true
    return true
  }
}

final class ObjectCaptureSupportCache: @unchecked Sendable {
  private let lock = NSLock()
  private var supported = false
  var value: String {
    lock.lock(); defer { lock.unlock() }
    return supported ? "supported" : "unsupported"
  }
  func store(_ value: Bool) {
    lock.lock(); defer { lock.unlock() }
    supported = value
  }
}

// Mapped keys keep this policy testable without the ObjectCapture SDK on the host.
func blocksObjectCaptureDetection(_ feedbackKeys: [String]) -> Bool {
  feedbackKeys.contains { ["tooDark", "outOfView", "tooClose", "tooFar", "notDetected"].contains($0) }
}

enum RoomFrameThermalState: Int { case nominal, fair, serious, critical }

func shouldStartRoomFrameTap(consumerCount: Int) -> Bool { consumerCount > 0 }

func roomFrameRate(configured: Double, thermal: RoomFrameThermalState) -> Double {
  let rate = configured.isFinite ? min(3, max(0.1, configured)) : 2
  switch thermal {
  case .nominal: return rate
  case .fair: return min(rate, 1)
  case .serious, .critical: return 0
  }
}

/// One admission shared by the main-thread poller and serial consumer queue.
final class RoomFrameBusyGate: @unchecked Sendable {
  private let lock = NSLock()
  private var busy = false
  func take() -> Bool {
    lock.lock(); defer { lock.unlock() }
    guard !busy else { return false }
    busy = true
    return true
  }
  func release() {
    lock.lock(); defer { lock.unlock() }
    busy = false
  }
}

struct RoomWallSnapshot {
  let identifier: String
  let x: Double
  let y: Double
  let z: Double
  // Y-up: atan2(-X-column.z, X-column.x). Facing is compared modulo pi.
  let yaw: Double
  let width: Double
  let height: Double
  let depth: Double
  var isFinite: Bool { [x, y, z, yaw, width, height, depth].allSatisfy { $0.isFinite } }
}

/// A live RoomPlan door, window or opening, read only: the detector uses it to tell glass reflections from objects.
/// `parent` is the wall `identifier` when RoomPlan reports one.
struct RoomOpeningSnapshot {
  let identifier: String
  let parent: String?
  let x: Double
  let y: Double
  let z: Double
  let yaw: Double
  let width: Double
  let height: Double
  var isFinite: Bool { [x, y, z, yaw, width, height].allSatisfy { $0.isFinite } && width > 0 && height > 0 }
}

func roomWallYawDifference(_ a: Double, _ b: Double) -> Double {
  guard a.isFinite, b.isFinite else { return .infinity }
  let difference = abs((a - b).remainder(dividingBy: .pi))
  return min(difference, .pi - difference)
}

struct RoomWallMatch {
  let live: RoomWallSnapshot
  let processed: RoomWallSnapshot
  let byIdentifier: Bool
  var distance: Double {
    hypot(hypot(live.x - processed.x, live.z - processed.z), live.y - processed.y)
  }
  var yawDifference: Double { roomWallYawDifference(live.yaw, processed.yaw) }
}

/// Reserve all identifiers first. Remaining one-to-one pairs use nearest centroids,
/// within 2 m and 15 degrees modulo pi; deterministic ties use array order.
func matchRoomWalls(live: [RoomWallSnapshot], processed: [RoomWallSnapshot]) -> [RoomWallMatch] {
  let live = live.filter { $0.isFinite }
  let processed = processed.filter { $0.isFinite }
  var usedLive = Set<Int>(), usedProcessed = Set<Int>()
  var matches: [RoomWallMatch] = []
  for (i, wall) in live.enumerated() {
    if let j = processed.indices.first(where: {
      !usedProcessed.contains($0) && processed[$0].identifier == wall.identifier
    }) {
      usedLive.insert(i); usedProcessed.insert(j)
      matches.append(RoomWallMatch(live: wall, processed: processed[j], byIdentifier: true))
    }
  }
  var candidates: [(Int, Int, Double)] = []
  for i in live.indices where !usedLive.contains(i) {
    for j in processed.indices where !usedProcessed.contains(j) {
      let pair = RoomWallMatch(live: live[i], processed: processed[j], byIdentifier: false)
      if pair.distance <= 2 && pair.yawDifference <= .pi / 12 {
        candidates.append((i, j, pair.distance))
      }
    }
  }
  candidates.sort {
    if $0.2 != $1.2 { return $0.2 < $1.2 }
    if $0.0 != $1.0 { return $0.0 < $1.0 }
    return $0.1 < $1.1
  }
  for (i, j, _) in candidates where !usedLive.contains(i) && !usedProcessed.contains(j) {
    usedLive.insert(i); usedProcessed.insert(j)
    matches.append(RoomWallMatch(live: live[i], processed: processed[j], byIdentifier: false))
  }
  return matches
}

struct RoomRigidFit {
  let yaw: Double
  let translationX: Double
  let translationY: Double
  let translationZ: Double
  let rms: Double
}

/// Least-squares live -> processed fit. Positive yaw rotates X toward -Z.
/// No scale, pitch or roll; Y translation is the mean height difference.
/// Coincident/insufficient centroids cannot determine yaw and return nil.
func fitRoomWalls(_ matches: [RoomWallMatch]) -> RoomRigidFit? {
  guard matches.count >= 2 else { return nil }
  let n = Double(matches.count)
  let lx = matches.reduce(0) { $0 + $1.live.x } / n
  let lz = matches.reduce(0) { $0 + $1.live.z } / n
  let px = matches.reduce(0) { $0 + $1.processed.x } / n
  let pz = matches.reduce(0) { $0 + $1.processed.z } / n
  var dot = 0.0, cross = 0.0
  for pair in matches {
    let x = pair.live.x - lx, z = pair.live.z - lz
    let u = pair.processed.x - px, v = pair.processed.z - pz
    dot += x * u + z * v
    cross += z * u - x * v
  }
  guard hypot(dot, cross) > 1e-12 else { return nil }
  let yaw = atan2(cross, dot), c = cos(yaw), s = sin(yaw)
  let tx = px - c * lx - s * lz, tz = pz + s * lx - c * lz
  let ty = matches.reduce(0) { $0 + $1.processed.y - $1.live.y } / n
  let sum = matches.reduce(0.0) { total, pair in
    let dx = c * pair.live.x + s * pair.live.z + tx - pair.processed.x
    let dz = -s * pair.live.x + c * pair.live.z + tz - pair.processed.z
    let dy = pair.live.y + ty - pair.processed.y
    return total + dx * dx + dy * dy + dz * dz
  }
  let values = [yaw, tx, ty, tz, sqrt(sum / n)]
  guard values.allSatisfy({ $0.isFinite }) else { return nil }
  return RoomRigidFit(yaw: yaw, translationX: tx, translationY: ty, translationZ: tz, rms: values[4])
}

#if DEBUG
/// Process physical memory footprint (bytes) for dev probes; shared by the multi-room and level probes.
func capturePhysFootprint() -> UInt64? {
  var info = task_vm_info_data_t()
  var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
  let result = withUnsafeMutablePointer(to: &info) {
    $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
      task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
    }
  }
  return result == KERN_SUCCESS ? info.phys_footprint : nil
}
#endif
