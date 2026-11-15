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
    assert(!shouldStartRoomFrameTap(consumerCount: 0))
    assert(shouldStartRoomFrameTap(consumerCount: 1))
    assert(shouldStartRoomFrameTap(consumerCount: 2))
    assert(roomFrameRate(configured: 2, thermal: .nominal) == 2)
    assert(roomFrameRate(configured: 10, thermal: .nominal) == 3)
    assert(roomFrameRate(configured: .nan, thermal: .nominal) == 2)
    assert(roomFrameRate(configured: 3, thermal: .fair) == 1)
    assert(roomFrameRate(configured: 0.5, thermal: .fair) == 0.5)
    assert(roomFrameRate(configured: 2, thermal: .serious) == 0)
    assert(roomFrameRate(configured: 2, thermal: .critical) == 0)
    // Improvement resumes the configured rate, including after a paused state.
    assert(roomFrameRate(configured: 3, thermal: .nominal) == 3)
    let frameGate = RoomFrameBusyGate()
    assert(frameGate.take())
    DispatchQueue.concurrentPerform(iterations: 100) { _ in assert(!frameGate.take()) }
    frameGate.release()
    assert(frameGate.take())
    frameGate.release()
    func wall(_ id: String, _ x: Double, _ z: Double, yaw: Double = 0, y: Double = 1) -> RoomWallSnapshot {
      RoomWallSnapshot(identifier: id, x: x, y: y, z: z, yaw: yaw, width: 3, height: 2, depth: 0.1)
    }
    assert(roomWallYawDifference(0, .pi) < 1e-10)
    assert(abs(roomWallYawDifference(.pi - 0.1, 0.1) - 0.2) < 1e-10)
    assert(roomWallYawDifference(.nan, 0) == .infinity)
    // IDs have priority even when another live centroid is closer to that wall.
    let matched = matchRoomWalls(live: [wall("id", 0, 0), wall("other", 1, 0)],
      processed: [wall("id", 1, 0), wall("fallback", 0, 0, yaw: .pi)])
    assert(matched.count == 2 && matched[0].byIdentifier && !matched[1].byIdentifier)
    assert(matched[0].live.identifier == "id" && matched[1].processed.identifier == "fallback")
    assert(matchRoomWalls(live: [wall("a", 0, 0)], processed: [wall("b", 0, 0, yaw: .pi / 2)]).isEmpty)
    assert(matchRoomWalls(live: [wall("a", 0, 0)], processed: [wall("b", 3, 0)]).isEmpty)
    assert(matchRoomWalls(live: [wall("a", .nan, 0)], processed: [wall("a", 0, 0)]).isEmpty)
    assert(matchRoomWalls(live: [], processed: []).isEmpty)
    let nearest = matchRoomWalls(live: [wall("a", 0, 0), wall("b", 0.3, 0)],
      processed: [wall("c", 0.2, 0)])
    assert(nearest.count == 1 && nearest[0].live.identifier == "b")
    let originals = [wall("a", -1, 0), wall("b", 1, 2), wall("c", 2, -1)]
    let yaw = 0.37, tx = 0.4, ty = 0.2, tz = -0.3
    let shifted = originals.map {
      wall($0.identifier, cos(yaw) * $0.x + sin(yaw) * $0.z + tx,
           -sin(yaw) * $0.x + cos(yaw) * $0.z + tz, yaw: yaw + .pi, y: $0.y + ty)
    }
    let fitted = fitRoomWalls(matchRoomWalls(live: originals, processed: shifted))!
    assert(abs(fitted.yaw - yaw) < 1e-10)
    assert(abs(fitted.translationX - tx) < 1e-10 && abs(fitted.translationY - ty) < 1e-10)
    assert(abs(fitted.translationZ - tz) < 1e-10 && fitted.rms < 1e-10)
    assert(fitRoomWalls([]) == nil)
    assert(fitRoomWalls(matchRoomWalls(live: [originals[0]], processed: [shifted[0]])) == nil)
    assert(fitRoomWalls(matchRoomWalls(live: [wall("a", 0, 0), wall("b", 0, 0)],
      processed: [wall("a", 1, 0), wall("b", 1, 0)])) == nil)
    let identity = fitRoomWalls(matchRoomWalls(live: originals, processed: originals))!
    assert(abs(identity.yaw) < 1e-10 && identity.rms < 1e-10)
    let noisy = [shifted[0], shifted[1], wall("c", shifted[2].x + 0.1, shifted[2].z)]
    assert(fitRoomWalls(matchRoomWalls(live: originals, processed: noisy))!.rms > 0)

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
    // Cancelling deletes, so it asks from the first image on, below the Finish threshold too.
    assert(!objectCaptureCancelAsks(shots: 0))
    assert(objectCaptureCancelAsks(shots: 1))
    assert(objectCaptureCancelAsks(shots: 19))
    assert(objectCaptureCancelAsks(shots: 20))
    assert(shouldDiscardObjectCapture(outcome: "CAPTURE_FAILED", imageCount: 20))
    assert(!shouldDiscardObjectCapture(outcome: nil, imageCount: 20))
    // A requested finish that fails keeps the images, even with zero counted files.
    assert(!shouldDiscardObjectCapture(outcome: "FINISH_FAILED", imageCount: 20))
    assert(!shouldDiscardObjectCapture(outcome: "FINISH_FAILED", imageCount: 0))

    // Fixed-product finish gate.
    assert(objectCaptureMinShots(nil) == 20)
    assert(objectCaptureMinShots("abc") == 20)
    assert(objectCaptureMinShots("0") == 20)
    assert(objectCaptureMinShots("35") == 35)
    assert(!canFinishObjectCapture(capturing: true, paused: false, passComplete: false, shots: 19, minShots: 20))
    assert(canFinishObjectCapture(capturing: true, paused: false, passComplete: false, shots: 20, minShots: 20))
    assert(canFinishObjectCapture(capturing: true, paused: false, passComplete: true, shots: 3, minShots: 20))
    assert(!canFinishObjectCapture(capturing: true, paused: true, passComplete: true, shots: 50, minShots: 20))
    assert(!canFinishObjectCapture(capturing: false, paused: false, passComplete: true, shots: 50, minShots: 20))
    assert(!canFinishObjectCapture(capturing: true, paused: false, passComplete: false, shots: 0, minShots: 0))
    assert(!objectCaptureFinishTimedOut(requestedAt: 100, now: 119, stillCapturing: true))
    assert(objectCaptureFinishTimedOut(requestedAt: 100, now: 120, stillCapturing: true))
    assert(!objectCaptureFinishTimedOut(requestedAt: 100, now: 219, stillCapturing: false))
    assert(objectCaptureFinishTimedOut(requestedAt: 100, now: 220, stillCapturing: false))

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

    // OC-06 06c-1 evidence selection.
    assert(evidenceRuns(count: 0, runs: 10).isEmpty && evidenceRuns(count: 5, runs: 0).isEmpty)
    assert(evidenceRuns(count: 3, runs: 10) == [0..<1, 1..<2, 2..<3])
    assert(evidenceRuns(count: 10, runs: 10).map(\.count) == Array(repeating: 1, count: 10))
    let runs = evidenceRuns(count: 87, runs: 10)
    assert(runs.count == 10 && runs.first!.lowerBound == 0 && runs.last!.upperBound == 87)
    assert(zip(runs, runs.dropFirst()).allSatisfy { $0.upperBound == $1.lowerBound })
    assert(runs.allSatisfy { $0.count == 8 || $0.count == 9 })
    assert(evidenceCandidates(run: 4..<4, max: 8).isEmpty && evidenceCandidates(run: 0..<5, max: 0).isEmpty)
    assert(evidenceCandidates(run: 10..<15, max: 8) == [10, 11, 12, 13, 14])
    let spaced = evidenceCandidates(run: 100..<180, max: 8)
    assert(spaced == [105, 115, 125, 135, 145, 155, 165, 175])
    assert(evidenceCandidates(run: 0..<9, max: 8).count == 8 && Set(evidenceCandidates(run: 0..<9, max: 8)).count == 8)
    assert(pickSharpest([]) == nil && pickSharpest([nil, nil]) == nil && pickSharpest([nil, .nan, .infinity]) == nil)
    assert(pickSharpest([1, 5, 3]) == 1 && pickSharpest([nil, 2, nil, 9]) == 3)
    assert(pickSharpest([4, 4, 4, 4, 4]) == 2, "a tie goes to the middle")
    assert(pickSharpest([7, 1, 1, 7]) == 0, "equal distance from the middle: the first is kept")
    assert(pickSharpest([7, nil, 7, 1, 1]) == 2)
    assert(laplacianVariance([], width: 0, height: 0) == nil && laplacianVariance([UInt8](repeating: 9, count: 8), width: 4, height: 2) == nil)
    assert(laplacianVariance([UInt8](repeating: 90, count: 64), width: 8, height: 8) == 0, "a flat image has no edges")
    let checker: [UInt8] = (0..<64).map { (i: Int) -> UInt8 in (i / 8 + i % 8) % 2 == 0 ? 0 : 255 }
    let ramp: [UInt8] = (0..<64).map { (i: Int) -> UInt8 in UInt8(i % 8 * 30) }
    assert(laplacianVariance(checker, width: 8, height: 8)! > laplacianVariance(ramp, width: 8, height: 8)!)
    assert(laplacianVariance(ramp, width: 8, height: 8)! == 0, "a linear ramp has a zero Laplacian")
    assert(evidenceTargetSize(width: 0, height: 10, maxEdge: 1600) == nil)
    assert(evidenceTargetSize(width: 800, height: 600, maxEdge: 1600)! == (800, 600), "never enlarged")
    assert(evidenceTargetSize(width: 4032, height: 3024, maxEdge: 1600)! == (1600, 1200))
    assert(evidenceTargetSize(width: 3024, height: 4032, maxEdge: 1600)! == (1200, 1600))
    assert(evidenceTargetSize(width: 5000, height: 3, maxEdge: 1600)! == (1600, 1))
    let t0 = Date(timeIntervalSince1970: 1_000)
    assert(orderCaptureImages(names: ["b.heic", "a.heic", "c.heic"], dates: [t0, t0.addingTimeInterval(2), t0.addingTimeInterval(1)]) == ["b.heic", "c.heic", "a.heic"])
    assert(orderCaptureImages(names: ["img10.heic", "img9.heic", "IMG2.heic"], dates: [nil, t0, t0]) == ["IMG2.heic", "img9.heic", "img10.heic"], "a missing date: numeric name order")
    assert(orderCaptureImages(names: ["10.heic", "9.heic"], dates: [t0, t0]) == ["9.heic", "10.heic"], "equal dates: the name decides")
    assert(orderCaptureImages(names: ["x"], dates: []) == ["x"])
    let now = ISO8601DateFormatter().date(from: "2026-11-14T12:00:00Z")!
    let old = now.addingTimeInterval(-30 * 86_400), quiet = now.addingTimeInterval(-7_200), recent = now.addingTimeInterval(-600)
    func prune(_ record: ObjectCaptureRecordState, _ createdAt: String?, folder: Date? = nil, modified: Date? = quiet) -> Bool {
      shouldPruneObjectCapture(record: record, createdAt: createdAt, folderCreatedAt: folder, lastModifiedAt: modified, now: now)
    }
    assert(!prune(.parsed, "2026-11-01T12:00:00Z"))
    assert(prune(.parsed, "2026-10-31T11:59:59Z"))
    assert(!prune(.parsed, "2026-11-20T12:00:00Z"), "a clock set back never prunes")
    assert(!prune(.parsed, "2026-10-01T12:00:00Z", modified: recent), "changed within the hour: left alone")
    assert(prune(.parsed, "2026-10-01T12:00:00Z", modified: nil))
    assert(prune(.unparseable, nil) && !prune(.unparseable, nil, modified: recent), "read and not a record: pruned once quiet")
    assert(!prune(.missing, nil) && !prune(.missing, nil, folder: now.addingTimeInterval(-86_400)), "no record: only by the folder's age")
    assert(prune(.missing, nil, folder: old) && !prune(.missing, nil, folder: old, modified: recent))
    assert(prune(.parsed, "yesterday", folder: old) && !prune(.parsed, nil, folder: nil), "a record without a date: the folder's age")
    assert(!prune(.missing, "2026-10-01T12:00:00Z"), "a date is believed only from a parsed record")

    // OC-07 07e: the capture facts are strings only, clamped and consistent.
    let none = ObjectCapturePassTally().record(shotsTaken: 23, currentPassComplete: false)
    assert(none == ["captureFactsVersion": "1", "captureUserCompletedScanPass": "false", "captureShotsTaken": "23",
                    "captureScanPasses": "1", "captureCompletedScanPasses": "0"], "Finish after 20+ shots without a pass")
    assert(Set(none.keys) == Set(objectCaptureFactKeys))
    assert(ObjectCapturePassTally().record(shotsTaken: 40, currentPassComplete: true)["captureUserCompletedScanPass"] == "true")
    var tally = ObjectCapturePassTally()
    tally.beganNewPass()
    let second = tally.record(shotsTaken: 61, currentPassComplete: false)
    assert(second["captureScanPasses"] == "2" && second["captureCompletedScanPasses"] == "1" && second["captureUserCompletedScanPass"] == "true",
           "the SDK's flag resets on a new pass; the first pass still counts")
    assert(tally.record(shotsTaken: 90, currentPassComplete: true)["captureCompletedScanPasses"] == "2")
    let clamped = objectCaptureFactsRecord(shotsTaken: -3, scanPasses: 0, completedScanPasses: 7)
    assert(clamped["captureShotsTaken"] == "0" && clamped["captureScanPasses"] == "1" && clamped["captureCompletedScanPasses"] == "1")
    assert(objectCaptureFactsRecord(shotsTaken: 99_999, scanPasses: 500, completedScanPasses: 500)["captureShotsTaken"] == "10000")
    assert(objectCaptureFactsRecord(shotsTaken: 1, scanPasses: 500, completedScanPasses: 500)["captureScanPasses"] == "100")

    let cache = ObjectCaptureSupportCache()
    assert(cache.value == "unsupported")
    cache.store(true)
    DispatchQueue.concurrentPerform(iterations: 100) { _ in assert(cache.value == "supported") }
    cache.store(false)
    assert(cache.value == "unsupported")
    print("PASS: frame thermal/rate, busy gate, wall matching/mod-pi yaw/rigid fit; detection blocking/low-light warning, UUID, space, labels, containment, throttle, BUSY, sticky interruption/grace, empty-folder cleanup, timeout settlement/late release, support cache, evidence runs/candidates/sharpest/Laplacian/target size/order, capture prune, capture facts")
  }
}
