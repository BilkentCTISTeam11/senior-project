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

  init(store: ObjectCaptureStore, evidence: ObjectCaptureEvidenceRequest? = nil,
       progress: @escaping (Double) -> Void, completion: @escaping ([String: Any]?, String?) -> Void) {
    self.store = store; captureId = store.id.uuidString
    self.evidence = evidence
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
      try reconstruction.process(requests: [.modelFile(url: store.model, detail: .reduced)])
      var requestFailed = false
      for try await output in reconstruction.outputs {
        switch output {
        case .requestProgress(_, let fraction):
          if let value = throttle.take(fraction, now: ProcessInfo.processInfo.systemUptime) { progress(value) }
        case .requestError:
          requestFailed = true
          reconstruction.cancel()
        case .processingCancelled: return failureCode
        case .processingComplete: return requestedError ?? (requestFailed ? failureCode : nil)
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
#endif
