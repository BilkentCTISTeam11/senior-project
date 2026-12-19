#if !targetEnvironment(simulator)
import RealityKit
import SwiftUI
import UIKit

@available(iOS 17.0, *)
@MainActor
final class ObjectCaptureModel: ObservableObject {
  @Published var session: ObjectCaptureSession?
  @Published var phase = "initializing"
  @Published var hints: [String] = []
  @Published var shots = 0
  @Published var completedPass = false
  @Published var canDetect = false
  @Published var canCapture = false
  @Published var canShoot = false
  @Published var canFinish = false
  @Published var canFlip = false
  @Published var preparingFlip = false
  @Published var paused = false
  let labels: [String: String]
  let minShots: Int
  var onTerminal: ((String?) -> Void)?
  private var observation: Task<Void, Never>?
  private var observers: [NSObjectProtocol] = []
  private var readySince: TimeInterval?
  private var reliableSince: TimeInterval?
  private var unreliableSince: TimeInterval?
  private var retryAfter: TimeInterval = 0
  private var inactive = false
  private var interruptionHistory = CaptureInterruptionHistory()
  private var finishRequested = false
  private var finishRequestedAt: TimeInterval?
  private var requestedError: String?
  private var ended = false
  /// OC-07 07e: the capture's folder, and the passes of this capture (the SDK has no count of its own).
  private var store: ObjectCaptureStore?
  private var passes = ObjectCapturePassTally()
  private var factsRecorded = false

  init(labels: [String: String], minShots: Int = objectCaptureDefaultMinShots) {
    self.labels = labels; self.minShots = max(1, minShots)
  }
  func text(_ key: String) -> String { captureLabel(labels, key) }

  func start(store: ObjectCaptureStore) {
    guard session == nil, !ended else { return }
    self.store = store
    let capture = ObjectCaptureSession()
    var config = ObjectCaptureSession.Configuration()
    config.checkpointDirectory = store.snapshots
    config.isOverCaptureEnabled = false
    session = capture
    if #available(iOS 18.0, *) { capture.isAutoCaptureEnabled = true }
    capture.start(imagesDirectory: store.images, configuration: config)
    inactive = UIApplication.shared.applicationState != .active
    if inactive { interruptionHistory.becameInactive() }
    applyPauseState()
    observers = [
      NotificationCenter.default.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { self?.setInactive(true) }
      },
      NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { self?.setInactive(false) }
      }
    ]
    observation = Task { [weak self] in
      while !Task.isCancelled {
        self?.refresh()
        try? await Task.sleep(nanoseconds: 100_000_000)
      }
    }
  }

  private func setInactive(_ value: Bool) {
    guard !ended else { return }
    inactive = value
    if value { interruptionHistory.becameInactive() }
    else { interruptionHistory.becameActive(now: ProcessInfo.processInfo.systemUptime) }
    applyPauseState()
    refresh()
  }

  private func applyPauseState() {
    guard let session else { return }
    switch session.state {
    case .ready, .detecting, .capturing:
      if inactive || preparingFlip {
        if !session.isPaused { session.pause() }
      } else if session.isPaused { session.resume() }
    default: break
    }
  }

  // Comparing before using the @Published setter prevents unchanged polls from
  // invalidating the SwiftUI tree (and its ObjectCaptureView) ten times a second.
  private func publish<Value: Equatable>(_ key: ReferenceWritableKeyPath<ObjectCaptureModel, Value>, _ value: Value) {
    if self[keyPath: key] != value { self[keyPath: key] = value }
  }

  private func refresh() {
    guard let capture = session, !ended else { return }
    let now = ProcessInfo.processInfo.systemUptime
    switch capture.state {
    case .initializing: publish(\.phase, "initializing")
    case .ready:
      if phase != "ready" { readySince = now }
      publish(\.phase, "ready")
    case .detecting: publish(\.phase, "detecting")
    case .capturing: publish(\.phase, finishRequested ? "finishing" : "capturing")
    case .finishing: publish(\.phase, "finishing")
    case .completed: terminal(requestedError); return
    case .failed:
      // A requested finish never becomes a discard: FINISH_FAILED keeps the images for resume.
      terminal(requestedError ?? (finishRequested ? "FINISH_FAILED" :
        (interruptionHistory.interruptedFailure(now: now) ? "INTERRUPTED" : "CAPTURE_FAILED"))); return
    @unknown default:
      if finishRequested { failFinish(capture) } else { cancel(code: "CAPTURE_FAILED") }
      return
    }
    if finishRequested, requestedError == nil, let at = finishRequestedAt,
      objectCaptureFinishTimedOut(requestedAt: at, now: now, stillCapturing: capture.state == .capturing) {
      failFinish(capture); return
    }
    // If initializing completed while inactive, pause as soon as the session is interactive.
    applyPauseState()
    var messages: [String] = []
    var reliable = false
    switch capture.cameraTracking {
    case .normal: reliable = true
    case .notAvailable: messages.append(text("trackingUnavailable"))
    case .limited(let reason):
      switch reason {
      case .initializing: messages.append(text("trackingInitializing"))
      case .relocalizing: messages.append(text("trackingLost"))
      case .excessiveMotion: messages.append(text("movingTooFast"))
      case .insufficientFeatures: messages.append(text("trackingFeatures"))
      @unknown default: messages.append(text("trackingUnavailable"))
      }
    @unknown default: messages.append(text("trackingUnavailable"))
    }
    if reliable { reliableSince = reliableSince ?? now; unreliableSince = nil }
    else { reliableSince = nil; unreliableSince = unreliableSince ?? now }
    if ["initializing", "ready", "detecting"].contains(phase), let since = unreliableSince, now - since >= 12 {
      messages.append(text("cameraTimeout"))
    }
    let feedback = capture.feedback
    let mapping: [(ObjectCaptureSession.Feedback, String)] = [
      (.objectTooClose, "tooClose"), (.objectTooFar, "tooFar"), (.movingTooFast, "movingTooFast"),
      (.environmentLowLight, "lowLight"), (.environmentTooDark, "tooDark"),
      (.outOfFieldOfView, "outOfView"), (.overCapturing, "overCapturing")
    ]
    var feedbackKeys = mapping.filter { feedback.contains($0.0) }.map { $0.1 }
    if #available(iOS 17.4, *), feedback.contains(.objectNotDetected) { feedbackKeys.append("notDetected") }
    messages.append(contentsOf: feedbackKeys.map { text($0) })
    let detectionBlocked = blocksObjectCaptureDetection(feedbackKeys)
    let isPaused = capture.isPaused || inactive
    let passComplete = capture.userCompletedScanPass
    let finishEnabled = canFinishObjectCapture(capturing: phase == "capturing", paused: isPaused,
      passComplete: passComplete, shots: capture.numberOfShotsTaken, minShots: minShots)
    publish(\.paused, isPaused)
    publish(\.shots, capture.numberOfShotsTaken)
    publish(\.completedPass, passComplete)
    publish(\.canDetect, phase == "ready" && reliable && !isPaused && !detectionBlocked && now >= retryAfter &&
      now - (readySince ?? now) >= 1.4 && now - (reliableSince ?? now) >= 1)
    publish(\.canCapture, phase == "detecting" && reliable && !isPaused)
    publish(\.canShoot, phase == "capturing" && capture.canRequestImageCapture && !passComplete && reliable && !isPaused)
    publish(\.canFinish, finishEnabled)
    // Fixed-product mode: furniture is never flipped, so the flip control stays off.
    publish(\.canFlip, false)
    if phase == "ready" && canDetect && feedbackKeys.contains("lowLight") { messages.append(text("detectHint")) }
    if phase == "ready" && messages.isEmpty {
      messages.append(text(now < retryAfter ? "detectionRetry" : (canDetect ? "detectHint" : "warmup")))
    }
    if phase == "capturing" {
      if completedPass { messages.append(text("passComplete")) }
      else if shots < minShots {
        messages.append(text("finishLocked").replacingOccurrences(of: "%min%", with: String(minShots))
          .replacingOccurrences(of: "%n%", with: String(shots)))
      } else { messages.append(text("finishAnytime")) }
    }
    if preparingFlip { messages.append(text("flipHint")) }
    publish(\.hints, messages)
  }

  func detect() {
    guard canDetect, let session else { return }
    if !session.startDetecting() { retryAfter = ProcessInfo.processInfo.systemUptime + 1.2 }
    refresh()
  }
  func reset() { guard phase == "detecting", !paused else { return }; _ = session?.resetDetection(); refresh() }
  func capture() { guard canCapture else { return }; session?.startCapturing(); refresh() }
  func shoot() { guard canShoot else { return }; session?.requestImageCapture() }
  func newPass() {
    guard canFinish, completedPass, let session else { return }
    passes.beganNewPass()
    session.beginNewScanPass()
    refresh()
  }
  func prepareFlip() { guard canFlip else { return }; preparingFlip = true; applyPauseState(); refresh() }
  func confirmFlip() {
    guard preparingFlip, !inactive, let session, session.state == .capturing,
      session.userCompletedScanPass, session.isPaused else { return }
    passes.beganNewPass()
    session.beginNewScanPassAfterFlip()
    preparingFlip = false
    // The SDK may leave the next pass paused. Resume now, or on the first interactive poll.
    applyPauseState()
    refresh()
  }
  func cancelFlip() { preparingFlip = false; applyPauseState(); refresh() }
  func finish() {
    guard canFinish, !finishRequested else { return }
    finishRequested = true
    finishRequestedAt = ProcessInfo.processInfo.systemUptime
    // Before finish(): the session's pass flag and shot count are read while it is still capturing, and a FINISH_FAILED
    // capture that is resumed keeps them.
    recordFacts()
    session?.finish()
    refresh()
  }
  /// OC-07 07e: once per capture, at Finish or when an interruption keeps the images for a resume. A capture that is
  /// deleted (cancelled, failed) needs none.
  private func recordFacts() {
    guard !factsRecorded, let session, let store else { return }
    factsRecorded = true
    store.recordCaptureFacts(passes.record(shotsTaken: session.numberOfShotsTaken, currentPassComplete: session.userCompletedScanPass))
  }
  func cancel(code: String = "CANCELLED") {
    guard !ended, requestedError == nil else { return }
    // User cancellation cannot discard a scan once saving has started. Interruptions
    // still terminate the operation safely and preserve any captured images.
    if code == "CANCELLED" && (finishRequested || session?.state == .finishing) { return }
    requestedError = code
    guard let session else { terminal(code); return }
    if code == "INTERRUPTED" { recordFacts() }
    session.cancel()
    refresh()
  }
  private func failFinish(_ capture: ObjectCaptureSession) {
    guard !ended else { return }
    requestedError = "FINISH_FAILED"
    capture.cancel()
    terminal("FINISH_FAILED")
  }
  private func terminal(_ code: String?) {
    guard !ended else { return }
    // A failure the SDK reports itself (no cancel from here) that keeps the images for a resume.
    if code == "INTERRUPTED" || code == "FINISH_FAILED" { recordFacts() }
    ended = true
    observation?.cancel(); observation = nil
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    observers.removeAll()
    // Run after refresh() has returned, releasing its temporary strong session reference.
    DispatchQueue.main.async { [weak self] in self?.onTerminal?(code) }
  }
}

@available(iOS 17.0, *)
@MainActor
struct ObjectCaptureScreen: View {
  @ObservedObject var model: ObjectCaptureModel
  let productName: String
  @State private var lastAnnouncement = ""
  @State private var confirmingCancel = false
  private var announcement: String { ([model.text(model.phase)] + model.hints).joined(separator: ". ") }
  @ScaledMetric(relativeTo: .body) private var fontSize: CGFloat = 17
  var body: some View {
    GeometryReader { geometry in
      ZStack {
        Color.black.ignoresSafeArea()
        if let session = model.session { ObjectCaptureView(session: session).ignoresSafeArea() }
        VStack(spacing: 12) {
          HStack {
            Text(productName).lineLimit(2).accessibilityAddTraits(.isHeader)
            Spacer()
            if model.phase != "finishing" {
              control("cancel", action: {
                if objectCaptureCancelAsks(shots: model.shots) { confirmingCancel = true } else { model.cancel() }
              })
            }
          }
          Spacer()
          ViewThatFits(in: .vertical) {
            controls
            ScrollView { controls }
          }
          .padding(16)
          .frame(maxHeight: geometry.size.height * 0.35, alignment: .bottom)
          .background(.black.opacity(0.8)).clipShape(RoundedRectangle(cornerRadius: 16))
        }.padding(16)
      }
    }
    .alert(model.text("cancelConfirmTitle"), isPresented: $confirmingCancel) {
      Button(model.text("cancelConfirmDelete"), role: .destructive) { model.cancel() }
      Button(model.text("cancelConfirmKeep"), role: .cancel) {}
    }
    .font(.system(size: min(fontSize, 17 * 1.6)))
    .foregroundStyle(.white)
    .task(id: announcement) {
      let message = announcement
      do { try await Task.sleep(for: .seconds(1)) }
      catch { return }
      guard !Task.isCancelled, message == announcement, message != lastAnnouncement else { return }
      lastAnnouncement = message
      UIAccessibility.post(notification: .announcement, argument: message)
    }
  }
  private var controls: some View {
    VStack(spacing: 8) {
      Text(model.text(model.phase))
      Text("\(model.text("images")): \(model.shots)")
      ForEach(Array(model.hints.enumerated()), id: \.offset) { _, hint in Text(hint) }
      if model.preparingFlip {
        control("confirmFlip", enabled: model.paused, action: model.confirmFlip)
        control("cancelFlip", action: model.cancelFlip)
      } else {
        if model.phase == "ready" { control("detect", enabled: model.canDetect, action: model.detect) }
        if model.phase == "detecting" {
          control("start", enabled: model.canCapture, action: model.capture)
          control("reset", enabled: !model.paused, action: model.reset)
        }
        if model.phase == "capturing" {
          control("manualShot", enabled: model.canShoot, action: model.shoot)
          if model.completedPass { control("newPass", enabled: model.canFinish, action: model.newPass) }
          control("finish", enabled: model.canFinish, action: model.finish)
        }
      }
    }
  }
  private func control(_ key: String, enabled: Bool = true, action: @escaping () -> Void) -> some View {
    Button(action: action) { Text(model.text(key)).frame(minWidth: 44, minHeight: 44).frame(maxWidth: .infinity) }
      .buttonStyle(.bordered).disabled(!enabled).accessibilityLabel(model.text(key))
  }
}
#endif
