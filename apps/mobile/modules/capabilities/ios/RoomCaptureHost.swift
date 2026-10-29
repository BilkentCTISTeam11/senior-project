import RoomPlan
import UIKit
import QuartzCore

enum RoomCaptureOutcome {
  case success([String: Any], rawScan: [String: Any]?)
  case failure(String)
}

/// Uses RoomCaptureView's own builder and preview. There is no second RoomBuilder or media export.
final class RoomCaptureHost: UIViewController, RoomCaptureViewDelegate, RoomCaptureSessionDelegate {
  private enum Phase { case ready, scanning, processing, preview, ended }
  private var phase: Phase = .ready
  private let labels: [String: String]
  private let ownerKey: String
  private var completion: ((RoomCaptureOutcome) -> Void)?
  private let captureView = RoomCaptureView(frame: .zero)
  private let cancelButton = UIButton(type: .system)
  private let finishButton = UIButton(type: .system)
  private let statusLabel = UILabel()
  private var processedRoom: CapturedRoom?
  private var sceneObserver: NSObjectProtocol?
  private let sceneActivation = RoomCaptureSceneActivation()
  private var previousIdleTimerDisabled: Bool?
  private struct InstructionStats {
    var transitions = 0
    var seconds: Double = 0
  }
  private var scanStartedAt: Double?
  private var currentInstruction: String?
  private var instructionStartedAt: Double?
  private var instructionStats: [String: InstructionStats] = [:]
  private var frozenSession: [String: Any]?

  init(labels: [String: String], ownerKey: String, completion: @escaping (RoomCaptureOutcome) -> Void) {
    self.labels = labels
    self.ownerKey = ownerKey
    self.completion = completion
    super.init(nibName: nil, bundle: nil)
  }

  // RoomCaptureViewDelegate inherits NSCoding. Capture controllers are intentionally never restored.
  required init?(coder: NSCoder) { return nil }
  override func encode(with coder: NSCoder) {}

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    captureView.delegate = self
    captureView.captureSession.delegate = self
    captureView.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(captureView)

    configure(cancelButton, title: labels["cancel"])
    configure(finishButton, title: labels["done"])
    cancelButton.addTarget(self, action: #selector(cancel), for: .touchUpInside)
    finishButton.addTarget(self, action: #selector(finish), for: .touchUpInside)
    let spacer = UIView()
    let controls = UIStackView(arrangedSubviews: [cancelButton, spacer, finishButton])
    controls.spacing = 12
    controls.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(controls)

    statusLabel.numberOfLines = 0
    statusLabel.font = UIFontMetrics(forTextStyle: .body).scaledFont(
      for: .systemFont(ofSize: 17), maximumPointSize: 17 * 1.6
    )
    statusLabel.text = labels["scanning"]
    statusLabel.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(statusLabel)
    let safe = view.safeAreaLayoutGuide
    NSLayoutConstraint.activate([
      controls.topAnchor.constraint(equalTo: safe.topAnchor, constant: 8),
      controls.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 16),
      controls.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -16),
      cancelButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
      cancelButton.widthAnchor.constraint(greaterThanOrEqualToConstant: 44),
      finishButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
      finishButton.widthAnchor.constraint(greaterThanOrEqualToConstant: 44),
      captureView.topAnchor.constraint(equalTo: controls.bottomAnchor, constant: 8),
      captureView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      captureView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      captureView.bottomAnchor.constraint(equalTo: statusLabel.topAnchor, constant: -8),
      statusLabel.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 16),
      statusLabel.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -16),
      statusLabel.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -8),
    ])
  }

  private func configure(_ button: UIButton, title: String?) {
    button.setTitle(title, for: .normal)
    button.accessibilityLabel = title
    button.titleLabel?.font = UIFontMetrics(forTextStyle: .body).scaledFont(
      for: .systemFont(ofSize: 17, weight: .semibold), maximumPointSize: 17 * 1.6
    )
    button.setContentCompressionResistancePriority(.required, for: .horizontal)
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard phase == .ready else { return }
    guard let scene = view.window?.windowScene else {
      end(.failure("INTERRUPTED"))
      return
    }
    sceneObserver = NotificationCenter.default.addObserver(
      forName: UIScene.didEnterBackgroundNotification, object: scene, queue: .main
    ) { [weak self] _ in self?.end(.failure("INTERRUPTED")) }
    sceneActivation.wait(for: scene) { [weak self] foreground in
      guard let self, self.phase == .ready else { return }
      guard foreground else {
        self.end(.failure("INTERRUPTED"))
        return
      }
      self.previousIdleTimerDisabled = UIApplication.shared.isIdleTimerDisabled
      UIApplication.shared.isIdleTimerDisabled = true
      self.phase = .scanning
      self.scanStartedAt = CACurrentMediaTime()
      self.captureView.captureSession.run(configuration: RoomCaptureSession.Configuration())
    }
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    if phase != .ended && (isBeingDismissed || presentingViewController == nil) {
      end(.failure("INTERRUPTED"))
    }
  }

  @objc private func cancel() {
    if phase == .ended { dismissIfEnded() }
    else { end(.failure("CANCELLED")) }
  }

  // Recovery if UIKit never delivered a dismissal completion and the bridge safety net settled first.
  func dismissIfEnded() {
    if phase == .ended { dismiss(animated: true) }
  }

  @objc private func finish() {
    switch phase {
    case .scanning:
      freezeSession(at: CACurrentMediaTime())
      phase = .processing
      finishButton.isEnabled = false
      statusLabel.text = labels["processing"]
      UIAccessibility.post(notification: .announcement, argument: statusLabel.text)
      captureView.captureSession.stop()
    case .preview:
      guard let room = processedRoom, let session = frozenSession else { return }
      let result = RoomCaptureSerializer.serialize(room, session: session)
      guard JSONSerialization.isValidJSONObject(result) else {
        end(.failure("PROCESSING_FAILED"))
        return
      }
      let rawScan = try? RoomScanStore.save(ownerKey, json: result)
      if rawScan == nil { NSLog("Room scan could not be stored; continuing to review") }
      end(.success(result, rawScan: rawScan))
    default: break
    }
  }

  nonisolated func captureView(shouldPresent roomDataForProcessing: CapturedRoomData, error: Error?) -> Bool {
    // The return value is synchronous. UIKit/state are always accessed on the main queue.
    let decide = {
      MainActor.assumeIsolated { () -> Bool in
        guard self.phase == .processing else { return false }
        if error != nil {
          self.end(.failure("PROCESSING_FAILED"))
          return false
        }
        return true
      }
    }
    return Thread.isMainThread ? decide() : DispatchQueue.main.sync(execute: decide)
  }

  nonisolated func captureView(didPresent processedResult: CapturedRoom, error: Error?) {
    DispatchQueue.main.async { [weak self] in
      guard let self, self.phase == .processing else { return }
      guard error == nil else {
        self.end(.failure("PROCESSING_FAILED"))
        return
      }
      self.processedRoom = processedResult
      self.phase = .preview
      self.configure(self.finishButton, title: self.labels["confirm"])
      self.finishButton.isEnabled = true
      self.statusLabel.text = self.labels["preview"]
      UIAccessibility.post(notification: .announcement, argument: self.statusLabel.text)
    }
  }

  nonisolated func captureSession(_ session: RoomCaptureSession, didEndWith data: CapturedRoomData, error: Error?) {
    let hasError = error != nil
    let code = Self.errorCode(error)
    DispatchQueue.main.async { [weak self] in
      guard let self, self.phase != .ended else { return }
      // An unexpected stop cannot be resumed. Normal Done stops proceed to built-in processing.
      if hasError || self.phase == .scanning { self.end(.failure(code)) }
    }
  }

  nonisolated func captureSession(_ session: RoomCaptureSession, didProvide instruction: RoomCaptureSession.Instruction) {
    let key: String?
    switch instruction {
    case .moveCloseToWall: key = "moveCloseToWall"
    case .moveAwayFromWall: key = "moveAwayFromWall"
    case .slowDown: key = "slowDown"
    case .turnOnLight: key = "turnOnLight"
    case .lowTexture: key = "lowTexture"
    case .normal: key = nil
    @unknown default: key = nil
    }
    let time = CACurrentMediaTime()
    DispatchQueue.main.async { [weak self] in
      guard let self, self.phase == .scanning else { return }
      self.recordInstruction(key, at: time)
    }
  }

  nonisolated private static func errorCode(_ error: Error?) -> String {
    guard let error = error as? RoomCaptureSession.CaptureError else { return "INTERRUPTED" }
    switch error {
    case .exceedSceneSizeLimit: return "SCENE_TOO_LARGE"
    case .deviceTooHot: return "TOO_HOT"
    case .worldTrackingFailure: return "TRACKING_LOST"
    case .invalidARConfiguration, .deviceNotSupported, .internalError: return "INTERRUPTED"
    @unknown default: return "INTERRUPTED"
    }
  }

  private func recordInstruction(_ key: String?, at time: Double) {
    guard key != currentInstruction else { return }
    closeInstruction(at: time)
    currentInstruction = key
    instructionStartedAt = key == nil ? nil : time
    if let key { instructionStats[key, default: InstructionStats()].transitions += 1 }
  }

  private func closeInstruction(at time: Double) {
    if let key = currentInstruction, let start = instructionStartedAt {
      instructionStats[key, default: InstructionStats()].seconds += max(0, time - start)
    }
    currentInstruction = nil
    instructionStartedAt = nil
  }

  private func freezeSession(at time: Double) {
    closeInstruction(at: time)
    let instructions = instructionStats.mapValues { stats in
      ["transitions": stats.transitions, "seconds": (stats.seconds * 10).rounded() / 10] as [String: Any]
    }
    frozenSession = [
      "durationSeconds": (max(0, time - (scanStartedAt ?? time)) * 10).rounded() / 10,
      "instructions": instructions,
    ]
  }

  private func end(_ outcome: RoomCaptureOutcome) {
    guard phase != .ended else { return }
    let callback = completion
    tearDown()
    callback?(outcome)
  }

  func tearDown() {
    guard phase != .ended else { return }
    phase = .ended
    sceneActivation.cancel()
    completion = nil
    processedRoom = nil
    scanStartedAt = nil
    currentInstruction = nil
    instructionStartedAt = nil
    instructionStats.removeAll()
    frozenSession = nil
    if let observer = sceneObserver { NotificationCenter.default.removeObserver(observer) }
    sceneObserver = nil
    if let previous = previousIdleTimerDisabled {
      UIApplication.shared.isIdleTimerDisabled = previous
      previousIdleTimerDisabled = nil
    }
    // Keep shouldPresent installed during stop so an abort declines built-in processing.
    captureView.captureSession.stop()
    captureView.delegate = nil
    captureView.captureSession.delegate = nil
    captureView.captureSession.arSession.pause()
  }
}

/// A permission alert may still be closing. Wait once for this scene, never for an arbitrary window.
final class RoomCaptureSceneActivation {
  private var observers: [NSObjectProtocol] = []
  private var timeout: DispatchWorkItem?
  private var completion: ((Bool) -> Void)?
  private var waitID: UUID?

  func wait(for scene: UIScene, completion: @escaping (Bool) -> Void) {
    cancel()
    if scene.activationState == .foregroundActive {
      completion(true)
      return
    }
    guard scene.activationState == .foregroundInactive else {
      completion(false)
      return
    }
    let id = UUID()
    waitID = id
    self.completion = completion
    observers.append(NotificationCenter.default.addObserver(
      forName: UIScene.didActivateNotification, object: scene, queue: .main
    ) { [weak self] _ in self?.finish(scene.activationState == .foregroundActive, id: id) })
    observers.append(NotificationCenter.default.addObserver(
      forName: UIScene.didEnterBackgroundNotification, object: scene, queue: .main
    ) { [weak self] _ in self?.finish(false, id: id) })
    let timeout = DispatchWorkItem { [weak self] in
      // A missing activation notification is not evidence of backgrounding. After the bounded
      // wait, allow a foreground scene to proceed; background/unattached scenes still interrupt.
      let foreground = scene.activationState == .foregroundActive || scene.activationState == .foregroundInactive
      self?.finish(foreground, id: id)
    }
    self.timeout = timeout
    DispatchQueue.main.asyncAfter(deadline: .now() + 3, execute: timeout)
  }

  private func finish(_ foreground: Bool, id: UUID) {
    guard waitID == id else { return }
    let callback = completion
    cancel()
    callback?(foreground)
  }

  func cancel() {
    waitID = nil
    timeout?.cancel()
    timeout = nil
    observers.forEach { NotificationCenter.default.removeObserver($0) }
    observers.removeAll()
    completion = nil
  }
}
