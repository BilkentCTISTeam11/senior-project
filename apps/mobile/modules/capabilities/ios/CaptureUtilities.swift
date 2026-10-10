import Foundation

// Shared with Quick Look; no ObjectCapture SDK symbols are referenced on the simulator.
enum CapabilityOperation { case room, ar, objectCapture, reconstruction }

// Cancellation may target its own operation, but may never interrupt a different one.
func permitsCapabilityEntry(_ active: CapabilityOperation?, cancelling: CapabilityOperation? = nil) -> Bool {
  active == nil || (cancelling != nil && active == cancelling)
}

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
