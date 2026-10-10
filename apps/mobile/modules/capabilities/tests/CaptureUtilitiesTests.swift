import Foundation

// Standalone host-side checks; deliberately outside the pod's ios source glob (no XCTest target).
@main
struct CaptureUtilitiesTests {
  static func main() throws {
    assert(!blocksObjectCaptureDetection([]))
    assert(!blocksObjectCaptureDetection(["lowLight", "movingTooFast", "notFlippable", "overCapturing"]))
    for key in ["tooDark", "outOfView", "tooClose", "tooFar", "notDetected"] {
      assert(blocksObjectCaptureDetection(["lowLight", key]))
    }
    let id = UUID()
    let parsed = try captureUUID(id.uuidString.lowercased())
    assert(parsed == id)
    for invalid in ["", "../Images", "../../outside", "not-a-uuid"] {
      do { _ = try captureUUID(invalid); assertionFailure("Invalid ID accepted") }
      catch CaptureFileError.notFound {} // IDs are checked before constructing paths.
    }
    assert(!hasObjectCaptureSpace(nil))
    assert(!hasObjectCaptureSpace(1_499_999_999))
    assert(hasObjectCaptureSpace(1_500_000_000))
    assert(captureLabel(["cancel": "Vazgeç"], "cancel") == "Vazgeç")
    assert(captureLabel([:], "cancel") == "")

    let temporary = FileManager.default.temporaryDirectory.appendingPathComponent("keyif-m7-06e-capture-utilities-" + id.uuidString)
    defer { try? FileManager.default.removeItem(at: temporary) }
    let root = temporary.appendingPathComponent("root")
    let outside = temporary.appendingPathComponent("outside")
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: outside, withIntermediateDirectories: true)
    assert(isCapturePathContained(root.appendingPathComponent("capture/Models/model.usdz"), in: root))
    assert(!isCapturePathContained(root, in: root))
    assert(!isCapturePathContained(temporary.appendingPathComponent("root-other/model.usdz"), in: root))
    assert(!isCapturePathContained(root.appendingPathComponent("../outside/model.usdz"), in: root))
    let escaping = root.appendingPathComponent("escaping")
    try FileManager.default.createSymbolicLink(at: escaping, withDestinationURL: outside)
    assert(!isCapturePathContained(escaping.appendingPathComponent("model.usdz"), in: root))
    let dangling = root.appendingPathComponent("dangling")
    try FileManager.default.createSymbolicLink(at: dangling, withDestinationURL: temporary.appendingPathComponent("missing"))
    assert(!isCapturePathContained(dangling.appendingPathComponent("model.usdz"), in: root))
    let loop = root.appendingPathComponent("loop")
    try FileManager.default.createSymbolicLink(at: loop, withDestinationURL: loop)
    assert(!isCapturePathContained(loop.appendingPathComponent("model.usdz"), in: root))
    let internalLink = root.appendingPathComponent("internal")
    try FileManager.default.createSymbolicLink(at: internalLink, withDestinationURL: root.appendingPathComponent("capture"))
    assert(isCapturePathContained(internalLink.appendingPathComponent("model.usdz"), in: root))

    var throttle = ReconstructionProgressThrottle()
    assert(throttle.take(.nan, now: 1) == nil)
    assert(throttle.take(-1, now: 1) == 0)
    assert(throttle.take(0.5, now: 1.249) == nil)
    assert(throttle.take(0.5, now: 1.25) == 0.5)
    assert(throttle.take(1, now: 1.49) == nil)
    assert(throttle.take(2, now: 1.5) == 1)
    assert(throttle.take(.infinity, now: 2) == nil)

    let operations: [CapabilityOperation] = [.room, .ar, .objectCapture, .reconstruction]
    assert(permitsCapabilityEntry(nil))
    for active in operations {
      assert(!permitsCapabilityEntry(active)) // Includes RoomPlan/AR and discard/list/reconstruct.
      for cancelling in operations {
        assert(permitsCapabilityEntry(active, cancelling: cancelling) == (active == cancelling))
      }
    }
    var uninterrupted = CaptureInterruptionHistory()
    assert(!uninterrupted.interruptedFailure(now: 100))
    uninterrupted.becameActive(now: 100)
    assert(uninterrupted.interruptedFailure(now: 104.999))
    assert(!uninterrupted.interruptedFailure(now: 105))
    var backgrounded = CaptureInterruptionHistory()
    backgrounded.becameInactive()
    assert(backgrounded.interruptedFailure(now: 100))
    backgrounded.becameActive(now: 101)
    assert(backgrounded.wasBackgrounded)
    assert(backgrounded.interruptedFailure(now: 101))
    assert(backgrounded.interruptedFailure(now: 107)) // SDK failure can be delayed past resume/grace.
    assert(shouldDiscardObjectCapture(outcome: "INTERRUPTED", imageCount: 0))
    assert(!shouldDiscardObjectCapture(outcome: "INTERRUPTED", imageCount: 1))
    assert(shouldDiscardObjectCapture(outcome: "CANCELLED", imageCount: 20))
    assert(shouldDiscardObjectCapture(outcome: "CAPTURE_FAILED", imageCount: 20))
    assert(!shouldDiscardObjectCapture(outcome: nil, imageCount: 20))

    var lateRelease = CaptureSettlementGate()
    assert(!lateRelease.takeSettlement(dismissed: false, sessionReleased: false, timedOut: true))
    assert(!lateRelease.takeSettlement(dismissed: true, sessionReleased: false, timedOut: false))
    assert(!lateRelease.takeRelease(sessionReleased: false))
    assert(lateRelease.takeSettlement(dismissed: true, sessionReleased: false, timedOut: true))
    assert(lateRelease.promiseSettled && !lateRelease.operationReleased)
    assert(!lateRelease.takeRelease(sessionReleased: false))
    assert(!lateRelease.takeSettlement(dismissed: true, sessionReleased: true, timedOut: true))
    assert(lateRelease.takeRelease(sessionReleased: true))
    assert(!lateRelease.takeRelease(sessionReleased: true))
    var normalRelease = CaptureSettlementGate()
    assert(!normalRelease.takeRelease(sessionReleased: true)) // Still awaiting UIKit dismissal/settlement.
    assert(normalRelease.takeSettlement(dismissed: true, sessionReleased: true, timedOut: false))
    assert(normalRelease.takeRelease(sessionReleased: true))
    assert(!normalRelease.takeSettlement(dismissed: true, sessionReleased: true, timedOut: true))

    let cache = ObjectCaptureSupportCache()
    assert(cache.value == "unsupported")
    cache.store(true)
    DispatchQueue.concurrentPerform(iterations: 100) { _ in assert(cache.value == "supported") }
    cache.store(false)
    assert(cache.value == "unsupported")
    print("PASS: detection blocking/low-light warning, UUID, space, labels, containment, throttle, BUSY, sticky interruption/grace, empty-folder cleanup, timeout settlement/late release, support cache")
  }
}
