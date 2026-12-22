#if !targetEnvironment(simulator)
import RealityKit
import UIKit

@available(iOS 17.0, *)
@MainActor
final class ObjectReconstruction {
  let captureId: String
  private let store: ObjectCaptureStore
  private let progress: (Double) -> Void
  private let completion: ([String: Any]?, String?) -> Void
  private var session: PhotogrammetrySession?
  private var task: Task<Void, Never>?
  private var backgroundObserver: NSObjectProtocol?
  private var wasBackgrounded = false
  private var requestedError: String?
  private var savedIdleTimer: Bool?
  private var settled = false
  private var throttle = ReconstructionProgressThrottle()
  /// OC-06 06c-1: set when JS asked for reference frames in this call (the consenting user and the consent's version).
  private let evidence: ObjectCaptureEvidenceRequest?
  /// OC-11 rule 34(a) spike: JS asked for the camera poses of the kept frames (build flag, off in production).
  private let posesRequested: Bool

  init(store: ObjectCaptureStore, evidence: ObjectCaptureEvidenceRequest? = nil, posesRequested: Bool = false,
       progress: @escaping (Double) -> Void, completion: @escaping ([String: Any]?, String?) -> Void) {
    self.store = store; captureId = store.id.uuidString
    self.evidence = evidence
    self.posesRequested = posesRequested
    self.progress = progress; self.completion = completion
  }

  func start() {
    savedIdleTimer = UIApplication.shared.isIdleTimerDisabled
    UIApplication.shared.isIdleTimerDisabled = true
    backgroundObserver = NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification,
      object: nil, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { self?.wasBackgrounded = true }
      }
    task = Task { [weak self] in
      guard let self else { return }
      // run() owns its strong session reference; it has returned before finish() unlocks the module.
      let code = await self.run()
      self.session = nil
      self.finish(code)
    }
  }

  func cancel(code: String = "CANCELLED") {
    guard !settled, requestedError == nil else { return }
    requestedError = code
    session?.cancel()
  }

  private var failureCode: String {
    requestedError ?? (wasBackgrounded || UIApplication.shared.applicationState == .background ? "INTERRUPTED" : "RECONSTRUCTION_FAILED")
  }

  private func run() async -> String? {
    if let requestedError { return requestedError }
    if store.hasCompletedModel { return nil }
    guard store.imageCount > 0 else { return "NOT_FOUND" }
    if let evidence {
      // Before the session exists and off the main actor: the phone is cool, and a kill here costs seconds, not the
      // reconstruction. Selection never fails the scan.
      let store = self.store
      await Task.detached(priority: .userInitiated) {
        store.prepareEvidence(userId: evidence.userId, consentVersion: evidence.consentVersion, grantedAt: evidence.grantedAt)
      }.value
      if let requestedError { return requestedError }
    }
    do {
      var config = PhotogrammetrySession.Configuration()
      config.sampleOrdering = .sequential
      config.featureSensitivity = .high
      config.isObjectMaskingEnabled = true
      config.checkpointDirectory = store.snapshots
      if FileManager.default.fileExists(atPath: store.model.path) { try FileManager.default.removeItem(at: store.model) }
      let reconstruction = try PhotogrammetrySession(input: store.images, configuration: config)
      session = reconstruction
      // Poses only for frames that exist: they are keyed by the evidence slot.
      let wantsPoses = posesRequested && evidence != nil && store.hasEvidence
      var requests: [PhotogrammetrySession.Request] = [.modelFile(url: store.model, detail: .reduced)]
      if wantsPoses { requests.append(.poses) }
      try reconstruction.process(requests: requests)
      var requestFailed = false
      var poses: PhotogrammetrySession.Poses?
      var posesFailed = false
      for try await output in reconstruction.outputs {
        switch output {
        case .requestProgress(let request, let fraction):
          // The poses request reports its own fractions; the vendor's bar follows the model.
          if case .poses = request { break }
          if let value = throttle.take(fraction, now: ProcessInfo.processInfo.systemUptime) { progress(value) }
        case .requestComplete(_, let result):
          if case .poses(let value) = result { poses = value }
        case .requestError(let request, _):
          // A failed poses request never fails the scan: the model goes on without them.
          if case .poses = request { posesFailed = true; break }
          requestFailed = true
          reconstruction.cancel()
        case .processingCancelled: return failureCode
        case .processingComplete:
          let code = requestedError ?? (requestFailed ? failureCode : nil)
          if code == nil, wantsPoses {
            // Before finish() deletes Images/: the sample files are read for their size and capture camera.
            let store = self.store
            let estimated = poses
            let status = estimated != nil ? "OK" : (posesFailed ? "FAILED" : "MISSING")
            await Task.detached(priority: .userInitiated) {
              recordObjectCaptureFramePoses(store: store, poses: estimated, status: status)
            }.value
          }
          return code
        default: break
        }
      }
      return failureCode
    } catch { session?.cancel(); return failureCode }
  }

  private func finish(_ code: String?) {
    guard !settled else { return }
    settled = true
    task = nil
    if let backgroundObserver { NotificationCenter.default.removeObserver(backgroundObserver) }
    backgroundObserver = nil
    if let savedIdleTimer { UIApplication.shared.isIdleTimerDisabled = savedIdleTimer }
    savedIdleTimer = nil
    if let code {
      // A cancelled/failed partial model must never be offered as a finished model on resume.
      if !store.hasCompletedModel { try? FileManager.default.removeItem(at: store.model) }
      completion(nil, code)
    } else {
      do {
        var result = try store.modelResult()
        try store.removeRawImages()
        // The frames on disk and whose they are; JS sends them only for that user (OC-06 06b).
        result["evidence"] = store.evidenceFiles
        // OC-11 rule 34(a) spike: present only when this or an earlier run was asked for poses and frames exist.
        if let poses = objectCaptureFramePosesText(folder: store.folder) { result["framePoses"] = poses }
        if let record = store.meta {
          // OC-07 07e: what the phone shot travels with the model, a resumed one included.
          for key in ObjectCaptureStore.evidenceOwnerKeys + objectCaptureFactKeys { if let value = record[key] { result[key] = value } }
        }
        // Completion is the explicit exception to the 4 Hz intermediate-progress limit.
        progress(1)
        completion(result, nil)
      } catch { completion(nil, "RECONSTRUCTION_FAILED") }
    }
  }
}

/// OC-11 rule 34(a) spike: writes `Evidence/poses.json` for the kept frames. Each slot is matched to its sample by the
/// `Images/` file name it was picked from (`Poses.urlsBySample`). Per slot: the reconstruction's pose (iOS 17+), its
/// estimated intrinsics (iOS 26+), else the intrinsics the capture stored in the image, and the capture's own ARKit camera
/// transform and bounding box (iOS 18+). Never throws; a slot without a match keeps only its sizes.
@available(iOS 17.0, *)
private func recordObjectCaptureFramePoses(store: ObjectCaptureStore, poses: PhotogrammetrySession.Poses?, status: String) {
  let names = objectCaptureEvidenceSourceNames(folder: store.folder)
  guard !names.isEmpty else { return }
  var sampleByName: [String: Int] = [:]
  if let poses { for (id, url) in poses.urlsBySample { sampleByName[url.lastPathComponent] = id } }
  let evidenceFolder = store.evidence
  var frames: [[String: Any]] = []
  for (slot, name) in names.enumerated() {
    autoreleasepool {
      let source = store.images.appendingPathComponent(name)
      guard isCapturePathContained(source, in: store.images) else { return }
      let jpeg = evidenceFolder.appendingPathComponent(String(format: "%02d.jpg", slot))
      let pose = sampleByName[name].flatMap { poses?.posesBySample[$0] }
      var intrinsics: simd_float3x3?
      var intrinsicsSource: String?
      if #available(iOS 26.0, *), let estimated = pose?.intrinsics { intrinsics = estimated; intrinsicsSource = "pose" }
      var captureTransform: simd_float4x4?
      var captureBoundingBox: simd_float4x4?
      if #available(iOS 18.0, *), let sample = try? PhotogrammetrySample(contentsOf: source) {
        if let camera = sample.camera {
          captureTransform = camera.transform
          if intrinsics == nil { intrinsics = camera.intrinsics; intrinsicsSource = "capture" }
        }
        captureBoundingBox = sample.boundingBox
      }
      frames.append(objectCapturePoseRecord(frame: slot, source: name, image: objectCaptureImageGeometry(source),
        evidence: objectCaptureImageGeometry(jpeg), translation: pose?.translation, rotation: pose?.rotation,
        intrinsics: intrinsics, intrinsicsSource: intrinsicsSource,
        captureTransform: captureTransform, captureBoundingBox: captureBoundingBox))
    }
  }
  writeObjectCaptureFramePoses(folder: store.folder, status: status, frames: frames)
}
#endif
