#if DEBUG
import ARKit
import AVFoundation
import QuartzCore
import RoomPlan
import UIKit
import os

// P3-1 multi-room session probe (dev-only spike, docs/tasks/mobile/P3-1-multi-room-probe.md).
// One RoomCaptureView with an injected ARSession for the whole run. RoomCaptureView's built-in
// processing never runs (shouldPresent is false) unless the dev fallback is on; each room is built once
// by RoomBuilder in a detached task. Geometry JSON and numbers only: no image, depth, ARFrame, mesh,
// USDZ, texture, CapturedRoomData archive or ARWorldMap is stored. The ARSession delegate is never set.
// TODO(Swift 6): the pod builds in Swift 5 language mode; revisit Sendable captures (DispatchWorkItem/timer
// closures touching MainActor state, CapturedRoomData across Task.detached) before switching to strict concurrency.

enum MultiRoomProbeOutcome {
  case finished([String: Any])
  case failure(String)
}

/// Built room kept in memory for StructureBuilder; only its whitelisted JSON goes to disk.
private struct MultiRoomProbeRoom {
  let index: Int
  let rescanOf: Int?
  let room: CapturedRoom?
}

private final class MultiRoomBackgroundTask {
  private var id: UIBackgroundTaskIdentifier = .invalid
  @MainActor init(_ name: String) {
    id = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
      MainActor.assumeIsolated { self?.end() }
    }
  }
  @MainActor func end() {
    guard id != .invalid else { return }
    UIApplication.shared.endBackgroundTask(id)
    id = .invalid
  }
}

/// Sendable result of a detached build. CapturedRoom and CapturedStructure are Sendable.
private enum MultiRoomBuild<T: Sendable>: Sendable {
  case success(T, seconds: Double)
  case failure(String, seconds: Double)
}

private struct MultiRoomScaleRow: Sendable {
  let k: Int
  let seconds: Double
  let error: String?
  let rooms: Int
  let walls: Int
  let doors: Int
  var json: [String: Any] {
    var value: [String: Any] = ["k": k, "ok": error == nil, "seconds": probeNumber(seconds, scale: 100)]
    if let error { value["error"] = error } else { value["rooms"] = rooms; value["walls"] = walls; value["doors"] = doors }
    return value
  }
}

@MainActor
final class MultiRoomProbeHost: UIViewController, RoomCaptureViewDelegate, RoomCaptureSessionDelegate {
  private enum Phase: String { case ready, scanning, stopping, building, between, finishing, ended, scaling, closed }
  static let roomNames = ["salon", "kitchen", "bedroom", "bathroom", "corridor", "stairs", "other"]

  private var phase: Phase = .ready
  private let labels: [String: String]
  private nonisolated let presentFallback: Bool
  private var completion: ((MultiRoomProbeOutcome) -> Void)?
  private let arSession = ARSession()
  private let captureView: RoomCaptureView
  private var captureRunning = false

  private var runStart = CACurrentMediaTime()
  private var runName: String?
  private var runURL: URL?
  private var document: MultiRoomRunDocument
  private var accumulator = MultiRoomSessionAccumulator()
  private var built: [MultiRoomProbeRoom] = []
  private var selectedName: String?
  private var currentRescanOf: Int?
  private var scanStartedAt: Double?
  private var scanEndedAt: Double?
  private var didStartAt: Double?
  private var gateWork: DispatchWorkItem?
  private var stopWatchdog: DispatchWorkItem?
  private var presentTimeout: DispatchWorkItem?
  private var gateRecorded = false
  private var pendingEnd: String?
  private var endReason: String?
  private var structureInputs: [Int] = []
  private var sampler: Timer?
  private var batteryWasMonitoring: Bool?
  private var batteryStart: [String: Any] = [:]
  private var buildTask: MultiRoomBackgroundTask?
  private var endTask: MultiRoomBackgroundTask?
  private var sceneObserver: NSObjectProtocol?
  private let sceneActivation = RoomCaptureSceneActivation()
  private var previousIdleTimerDisabled: Bool?

  private let statusLabel = UILabel()
  private let finishHomeButton = UIButton(type: .system)
  private let finishRoomButton = UIButton(type: .system)
  private let nextRoomButton = UIButton(type: .system)
  private let rescanButton = UIButton(type: .system)
  private let scaleButton = UIButton(type: .system)
  private let closeButton = UIButton(type: .system)
  private var chipButtons: [String: UIButton] = [:]
  private let chips = UIStackView()

  init(labels: [String: String], presentFallback: Bool, completion: @escaping (MultiRoomProbeOutcome) -> Void) {
    self.labels = labels
    self.presentFallback = presentFallback
    self.completion = completion
    captureView = RoomCaptureView(frame: .zero, arSession: arSession)
    var system = utsname()
    uname(&system)
    let machine = withUnsafeBytes(of: &system.machine) { bytes in
      String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self)
    }
    document = MultiRoomRunDocument(device: machine, osVersion: UIDevice.current.systemVersion,
      startedAt: Self.iso(Date()), mode: presentFallback ? "presentFallback" : "roomBuilder")
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) { return nil }
  override func encode(with coder: NSCoder) {}

  private static func iso(_ date: Date) -> String {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: date)
  }

  // MARK: - UI

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    captureView.delegate = self
    captureView.captureSession.delegate = self
    captureView.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(captureView)

    configure(finishHomeButton, labels["finishHome"])
    configure(finishRoomButton, labels["finishRoom"])
    configure(nextRoomButton, labels["nextRoom"])
    configure(rescanButton, labels["rescanFirst"])
    configure(scaleButton, labels["scaleTest"])
    configure(closeButton, labels["close"])
    finishHomeButton.addTarget(self, action: #selector(finishHome), for: .touchUpInside)
    finishRoomButton.addTarget(self, action: #selector(finishRoom), for: .touchUpInside)
    nextRoomButton.addTarget(self, action: #selector(nextRoom), for: .touchUpInside)
    rescanButton.addTarget(self, action: #selector(rescanFirst), for: .touchUpInside)
    scaleButton.addTarget(self, action: #selector(scaleTest), for: .touchUpInside)
    closeButton.addTarget(self, action: #selector(close), for: .touchUpInside)

    let top = UIStackView(arrangedSubviews: [finishHomeButton, UIView(), closeButton])
    top.spacing = 12
    chips.axis = .horizontal; chips.spacing = 8
    for name in Self.roomNames {
      let button = UIButton(type: .system)
      configure(button, labels["room." + name] ?? name)
      button.layer.cornerRadius = 8; button.layer.borderWidth = 1
      button.layer.borderColor = UIColor.systemGray3.cgColor
      button.widthAnchor.constraint(greaterThanOrEqualToConstant: 72).isActive = true
      button.addAction(UIAction { [weak self] _ in self?.selectName(name) }, for: .touchUpInside)
      chipButtons[name] = button
      chips.addArrangedSubview(button)
    }
    let chipScroll = UIScrollView()
    chipScroll.showsHorizontalScrollIndicator = false
    chips.translatesAutoresizingMaskIntoConstraints = false
    chipScroll.addSubview(chips)
    let actions = UIStackView(arrangedSubviews: [finishRoomButton, nextRoomButton, rescanButton, scaleButton])
    actions.axis = .horizontal; actions.spacing = 12; actions.distribution = .fillEqually
    statusLabel.numberOfLines = 0
    statusLabel.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: 15), maximumPointSize: 24)
    let bottom = UIStackView(arrangedSubviews: [chipScroll, actions, statusLabel])
    bottom.axis = .vertical; bottom.spacing = 8
    for stack in [top, bottom] {
      stack.translatesAutoresizingMaskIntoConstraints = false
      view.addSubview(stack)
    }
    let safe = view.safeAreaLayoutGuide
    NSLayoutConstraint.activate([
      top.topAnchor.constraint(equalTo: safe.topAnchor, constant: 8),
      top.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 16),
      top.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -16),
      finishHomeButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
      captureView.topAnchor.constraint(equalTo: top.bottomAnchor, constant: 8),
      captureView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      captureView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      captureView.bottomAnchor.constraint(equalTo: bottom.topAnchor, constant: -8),
      bottom.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 16),
      bottom.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -16),
      bottom.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -8),
      chipScroll.heightAnchor.constraint(equalToConstant: 44),
      chips.leadingAnchor.constraint(equalTo: chipScroll.contentLayoutGuide.leadingAnchor),
      chips.trailingAnchor.constraint(equalTo: chipScroll.contentLayoutGuide.trailingAnchor),
      chips.topAnchor.constraint(equalTo: chipScroll.contentLayoutGuide.topAnchor),
      chips.bottomAnchor.constraint(equalTo: chipScroll.contentLayoutGuide.bottomAnchor),
      chips.heightAnchor.constraint(equalTo: chipScroll.frameLayoutGuide.heightAnchor),
      actions.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
    ])
    updateControls()
  }

  private func configure(_ button: UIButton, _ title: String?) {
    button.setTitle(title, for: .normal)
    button.accessibilityLabel = title
    button.titleLabel?.font = UIFontMetrics(forTextStyle: .body).scaledFont(
      for: .systemFont(ofSize: 15, weight: .semibold), maximumPointSize: 24)
    button.titleLabel?.numberOfLines = 0
    button.titleLabel?.textAlignment = .center
  }

  private func status(_ key: String, _ values: [String: String] = [:]) {
    var text = labels[key] ?? key
    for (name, value) in values { text = text.replacingOccurrences(of: "{" + name + "}", with: value) }
    statusLabel.text = text
    UIAccessibility.post(notification: .announcement, argument: text)
  }

  private func selectName(_ name: String) {
    guard phase == .scanning || phase == .stopping, currentRescanOf == nil else { return }
    selectedName = name
    updateControls()
  }

  private func updateControls() {
    let ended = phase == .ended
    finishRoomButton.isHidden = ended || phase == .scaling
    nextRoomButton.isHidden = ended || phase == .scaling
    rescanButton.isHidden = ended || phase == .scaling
    scaleButton.isHidden = !(ended || phase == .scaling)
    closeButton.isHidden = !ended
    finishRoomButton.isEnabled = phase == .scanning
    // "Sonraki oda" stays disabled while a build runs so timings are clean.
    nextRoomButton.isEnabled = phase == .between
    rescanButton.isEnabled = phase == .between && built.first?.room != nil
    finishHomeButton.isEnabled = [.scanning, .stopping, .between].contains(phase)
    finishHomeButton.isHidden = ended || phase == .scaling || phase == .finishing
    scaleButton.isEnabled = ended && structureInputs.count >= 2 && document.structureScaling is NSNull
    for (name, button) in chipButtons {
      let selected = name == selectedName
      button.isEnabled = (phase == .scanning || phase == .stopping) && currentRescanOf == nil
      button.backgroundColor = selected ? UIColor.systemBlue.withAlphaComponent(0.2) : .clear
      button.accessibilityTraits = selected ? [.button, .selected] : .button
    }
  }

  // MARK: - Lifecycle (mirrors RoomCaptureHost)

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard phase == .ready else { return }
    guard let scene = view.window?.windowScene else { complete(.failure("INTERRUPTED")); return }
    sceneObserver = NotificationCenter.default.addObserver(
      forName: UIScene.didEnterBackgroundNotification, object: scene, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.requestEnd("background") }
    }
    sceneActivation.wait(for: scene) { [weak self] foreground in
      guard let self, self.phase == .ready else { return }
      guard foreground else { self.complete(.failure("INTERRUPTED")); return }
      self.beginRun()
    }
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    if phase != .closed && (isBeingDismissed || presentingViewController == nil) {
      complete(.failure("INTERRUPTED"))
    }
  }

  private func beginRun() {
    let epoch = Int64(Date().timeIntervalSince1970 * 1000)
    let name = multiRoomRunFileName(epochMillis: epoch)
    runStart = CACurrentMediaTime()
    document.startedAt = Self.iso(Date())
    let device = UIDevice.current
    batteryWasMonitoring = device.isBatteryMonitoringEnabled
    device.isBatteryMonitoringEnabled = true
    batteryStart = battery()
    do {
      let root = try MultiRoomProbeStore.root(create: true)
      runName = name
      runURL = try MultiRoomProbeStore.write(document.json, name: name, in: root)
      MultiRoomProbeStore.setActive(name)
    } catch {
      NSLog("Multi-room probe could not create its run file")
      complete(.failure("STORAGE_FAILED")); return
    }
    previousIdleTimerDisabled = UIApplication.shared.isIdleTimerDisabled
    UIApplication.shared.isIdleTimerDisabled = true
    let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.sample() }
    }
    timer.tolerance = 0.1
    RunLoop.main.add(timer, forMode: .common)
    sampler = timer
    sample()
    startRoom(rescanOf: nil)
  }

  private func battery() -> [String: Any] {
    let device = UIDevice.current
    let state: String
    switch device.batteryState {
    case .unplugged: state = "unplugged"
    case .charging: state = "charging"
    case .full: state = "full"
    case .unknown: state = "unknown"
    @unknown default: state = "unknown"
    }
    return ["level": device.batteryLevel < 0 ? NSNull() : probeNumber(Double(device.batteryLevel), scale: 100),
            "state": state]
  }

  private func persist() {
    guard let runName, let root = try? MultiRoomProbeStore.root(create: true) else { return }
    document.samples = accumulator.samples
    do { runURL = try MultiRoomProbeStore.write(document.json, name: runName, in: root) }
    catch { NSLog("Multi-room probe run file write failed") }
  }

  // MARK: - Sampler (1 Hz, numbers only; the ARSession delegate is never set)

  private var currentRoomIndex: Int? {
    [.scanning, .stopping, .building].contains(phase) ? document.rooms.count : nil
  }

  private func sample() {
    guard sampler != nil else { return }
    let t = CACurrentMediaTime() - runStart
    let thermal: String
    switch ProcessInfo.processInfo.thermalState {
    case .nominal: thermal = "nominal"
    case .fair: thermal = "fair"
    case .serious: thermal = "serious"
    case .critical: thermal = "critical"
    @unknown default: thermal = "critical"
    }
    // Read only the tracking state; the frame reference is released at the end of the pool.
    let tracking: String = autoreleasepool {
      guard let state = arSession.currentFrame?.camera.trackingState else { return "none" }
      switch state {
      case .normal: return "normal"
      case .notAvailable: return "notAvailable"
      case .limited(let reason):
        switch reason {
        case .initializing: return "limited.initializing"
        case .excessiveMotion: return "limited.excessiveMotion"
        case .insufficientFeatures: return "limited.insufficientFeatures"
        case .relocalizing: return "limited.relocalizing"
        @unknown default: return "limited.unknown"
        }
      }
    }
    accumulator.add(t: t, room: currentRoomIndex, phase: phase.rawValue, thermal: thermal,
                    footprint: Self.physFootprint(), available: UInt64(os_proc_available_memory()), tracking: tracking)
    if phase == .scanning,
      accumulator.notAvailableSeconds(at: t, notBefore: (scanStartedAt ?? runStart) - runStart) >= 5 {
      requestEnd("trackingFailure")
    }
  }

  private static func physFootprint() -> UInt64? {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
    let result = withUnsafeMutablePointer(to: &info) {
      $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
        task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
      }
    }
    return result == KERN_SUCCESS ? info.phys_footprint : nil
  }

  // MARK: - Room loop

  private func startRoom(rescanOf: Int?) {
    phase = .scanning
    currentRescanOf = rescanOf
    selectedName = rescanOf.flatMap { (document.rooms[$0]["name"] as? String) }
    scanStartedAt = CACurrentMediaTime(); scanEndedAt = nil; didStartAt = nil
    captureRunning = true
    captureView.captureSession.run(configuration: RoomCaptureSession.Configuration())
    if !gateRecorded && !document.rooms.isEmpty {
      // Early gate: after room 1, the restarted session must report didStartWith within 5 s.
      let work = DispatchWorkItem { [weak self] in
        guard let self, !self.gateRecorded else { return }
        self.gateRecorded = true
        self.document.restartGate = ["result": "restartFailed", "afterRooms": self.document.rooms.count,
          "timeoutSeconds": 5, "mode": self.document.mode]
        self.persist()
        self.status("restartFailed")
      }
      gateWork = work
      DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: work)
    }
    status(rescanOf == nil ? "scanning" : "rescanning", ["n": String(document.rooms.count + 1)])
    updateControls()
  }

  @objc private func finishRoom() {
    guard phase == .scanning else { return }
    scanEndedAt = CACurrentMediaTime()
    phase = .stopping
    status("processing")
    updateControls()
    // Keep the ARSession running so the next room shares the same world frame.
    captureView.captureSession.stop(pauseARSession: false)
  }

  @objc private func nextRoom() {
    guard phase == .between else { return }
    startRoom(rescanOf: nil)
  }

  @objc private func rescanFirst() {
    guard phase == .between, built.first?.room != nil else { return }
    startRoom(rescanOf: 0)
  }

  @objc private func finishHome() { requestEnd("finished") }

  nonisolated func captureSession(_ session: RoomCaptureSession, didStartWith configuration: RoomCaptureSession.Configuration) {
    let now = CACurrentMediaTime()
    DispatchQueue.main.async { [weak self] in
      guard let self, self.phase == .scanning, self.didStartAt == nil else { return }
      self.didStartAt = now
      let latency = now - (self.scanStartedAt ?? now)
      if let work = self.gateWork, !self.gateRecorded {
        work.cancel(); self.gateWork = nil; self.gateRecorded = true
        self.document.restartGate = ["result": "passed", "afterRooms": self.document.rooms.count,
          "didStartSeconds": probeNumber(latency, scale: 100), "mode": self.document.mode]
        self.persist()
      }
    }
  }

  nonisolated func captureSession(_ session: RoomCaptureSession, didEndWith data: CapturedRoomData, error: Error?) {
    let failure = error.map(Self.errorName)
    let roomPlanCode = roomPlanCaptureErrorCode(error)
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.sessionEnded(data, failure: failure, roomPlanCode: roomPlanCode)
    }
  }

  private func sessionEnded(_ data: CapturedRoomData, failure: String?, roomPlanCode: Int) {
    guard phase == .scanning || phase == .stopping else { return }
    captureRunning = false
    stopWatchdog?.cancel(); stopWatchdog = nil
    if let failure {
      appendRoom(nil, processSeconds: nil, error: failure, roomPlanCode: roomPlanCode)
      phase = .between // The failed room is recorded; performEnd must not add a discarded copy.
      pendingEnd = nil // The RoomPlan error is the more informative end reason.
      performEnd(failure)
      return
    }
    guard phase == .stopping else {
      appendRoom(nil, processSeconds: nil, error: "unexpectedStop", roomPlanCode: 0)
      phase = .between
      performEnd("unexpectedStop")
      return
    }
    phase = .building
    updateControls()
    // Fallback: RoomCaptureView's own processing (shouldPresent true) delivers the room in didPresent.
    // A missing didPresent must not leave the run stuck in .building.
    guard !presentFallback else {
      let timeout = DispatchWorkItem { [weak self] in
        guard let self, self.phase == .building else { return }
        let seconds = CACurrentMediaTime() - (self.scanEndedAt ?? CACurrentMediaTime())
        self.roomBuilt(.failure("presentTimeout", seconds: seconds))
      }
      presentTimeout = timeout
      DispatchQueue.main.asyncAfter(deadline: .now() + 60, execute: timeout)
      return
    }
    let task = MultiRoomBackgroundTask("multiroom-build")
    buildTask = task
    let started = CACurrentMediaTime()
    Task.detached(priority: .userInitiated) { [weak self] in
      let result: MultiRoomBuild<CapturedRoom>
      do {
        let room = try await RoomBuilder(options: [.beautifyObjects]).capturedRoom(from: data)
        result = .success(room, seconds: CACurrentMediaTime() - started)
      } catch {
        result = .failure(Self.errorName(error), seconds: CACurrentMediaTime() - started)
      }
      await MainActor.run { [weak self] in
        self?.roomBuilt(result)
        task.end()
      }
    }
  }

  nonisolated func captureView(shouldPresent roomDataForProcessing: CapturedRoomData, error: Error?) -> Bool {
    // Default: never. RoomCaptureView's built-in processing and presentation do not run.
    guard presentFallback, error == nil else { return false }
    // shouldPresent may arrive before didEndWith's main-queue hop, so accept both phases.
    let decide = { MainActor.assumeIsolated { self.phase == .stopping || self.phase == .building } }
    return Thread.isMainThread ? decide() : DispatchQueue.main.sync(execute: decide)
  }

  nonisolated func captureView(didPresent processedResult: CapturedRoom, error: Error?) {
    let now = CACurrentMediaTime()
    let failure = error.map(Self.errorName)
    DispatchQueue.main.async { [weak self] in
      guard let self, self.presentFallback, self.phase == .stopping || self.phase == .building else { return }
      self.captureRunning = false
      let seconds = now - (self.scanEndedAt ?? now)
      self.roomBuilt(failure.map { .failure($0, seconds: seconds) } ?? .success(processedResult, seconds: seconds))
    }
  }

  nonisolated func captureSession(_ session: RoomCaptureSession, didUpdate room: CapturedRoom) {}

  private func roomBuilt(_ result: MultiRoomBuild<CapturedRoom>) {
    guard phase == .building || (presentFallback && phase == .stopping) else { return }
    presentTimeout?.cancel(); presentTimeout = nil
    stopWatchdog?.cancel(); stopWatchdog = nil
    switch result {
    case .success(let room, let seconds): appendRoom(room, processSeconds: seconds, error: nil, roomPlanCode: 0)
    case .failure(let code, let seconds): appendRoom(nil, processSeconds: seconds, error: code, roomPlanCode: 0)
    }
    if let pending = pendingEnd { phase = .between; performEnd(pending); return }
    phase = .between
    status("roomSaved", ["n": String(document.rooms.count)])
    updateControls()
  }

  private func appendRoom(_ room: CapturedRoom?, processSeconds: Double?, error: String?, roomPlanCode: Int) {
    let index = document.rooms.count
    let scanSeconds = max(0, (scanEndedAt ?? CACurrentMediaTime()) - (scanStartedAt ?? CACurrentMediaTime()))
    var metrics: [String: Any] = [
      "index": index, "scanSeconds": probeNumber(scanSeconds), "startedAtSeconds": probeNumber((scanStartedAt ?? runStart) - runStart),
      "processSeconds": processSeconds.map { probeNumber($0, scale: 100) } ?? NSNull(),
      "buildError": error ?? NSNull(), "roomPlanCode": roomPlanCode,
      "didStartSeconds": didStartAt.map { probeNumber($0 - (scanStartedAt ?? $0), scale: 100) } ?? NSNull(),
    ]
    var entry: [String: Any] = ["name": selectedName ?? NSNull(), "room": NSNull()]
    if let currentRescanOf { entry["rescanOf"] = currentRescanOf }
    if let room {
      let serialized = RoomCaptureSerializer.serialize(room, session: ["durationSeconds": probeNumber(scanSeconds)])
      let doors = room.doors.map { door -> Bool? in
        if case .door(let isOpen) = door.category { return isOpen }
        return nil
      }
      metrics["walls"] = room.walls.count
      metrics["doors"] = room.doors.count
      metrics["doorsOpen"] = doors.filter { $0 == true }.count
      metrics["doorsClosed"] = doors.filter { $0 == false }.count
      metrics["openings"] = room.openings.count
      metrics["windows"] = room.windows.count
      metrics["objects"] = room.objects.count
      metrics["stairs"] = room.objects.filter { $0.category == .stairs }.map { ["story": $0.story] }
      metrics["story"] = room.story
      metrics["sections"] = serialized["sections"] ?? []
      if JSONSerialization.isValidJSONObject(serialized) { entry["room"] = serialized }
      else { metrics["buildError"] = "serializationFailed" }
    }
    entry["metrics"] = metrics
    document.rooms.append(entry)
    built.append(MultiRoomProbeRoom(index: index, rescanOf: currentRescanOf, room: room))
    persist()
  }

  // MARK: - Ending and StructureBuilder

  private func requestEnd(_ reason: String) {
    switch phase {
    case .ready: complete(.failure("INTERRUPTED"))
    case .building: if pendingEnd == nil { pendingEnd = reason; status("finishingAfterBuild") }
    case .stopping:
      // The room just finished is still on its way (didEndWith, then the build): keep it, end afterwards.
      guard pendingEnd == nil else { return }
      pendingEnd = reason
      status("finishingAfterBuild")
      let watchdog = DispatchWorkItem { [weak self] in
        guard let self, self.phase == .stopping, let pending = self.pendingEnd else { return }
        self.performEnd(pending) // didEndWith never arrived: record the room as discarded and end.
      }
      stopWatchdog = watchdog
      DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: watchdog)
    case .scanning, .between: performEnd(reason)
    case .finishing, .ended, .scaling, .closed: break
    }
  }

  private func performEnd(_ reason: String) {
    guard phase != .finishing, phase != .ended, phase != .closed else { return }
    if phase == .scanning || phase == .stopping {
      // The in-progress room was never built; record it so room indices match the sampler.
      if scanEndedAt == nil { scanEndedAt = CACurrentMediaTime() }
      appendRoom(nil, processSeconds: nil, error: "discardedAtEnd", roomPlanCode: 0)
    }
    phase = .finishing
    endReason = reason
    pendingEnd = nil
    stopWatchdog?.cancel(); stopWatchdog = nil
    presentTimeout?.cancel(); presentTimeout = nil
    gateWork?.cancel(); gateWork = nil
    // Mark the end as pending so a run killed during StructureBuilder (e.g. the phone locked) is not "crashed".
    document.end = (reason, Self.iso(Date()))
    document.endPending = true
    if captureRunning { captureView.captureSession.stop(pauseARSession: true) }
    captureRunning = false
    arSession.pause()
    status("finishing")
    updateControls()
    let task = MultiRoomBackgroundTask("multiroom-end")
    endTask = task

    let inputs = built.filter { $0.rescanOf == nil && $0.room != nil }
    structureInputs = inputs.map(\.index)
    document.doorResiduals = matchProbeDoors(inputs.flatMap { Self.doors($0.room!, room: $0.index) }).json
    if let original = built.first(where: { $0.index == 0 })?.room {
      document.loopClosure = built.filter { $0.rescanOf == 0 && $0.room != nil }.map { rescan -> [String: Any] in
        var value = probeLoopClosure(original: placementWalls(original), rescan: placementWalls(rescan.room!)).json
        value["room"] = rescan.index
        return value
      }
    }
    let rooms = inputs.map { $0.room! }
    persist()
    guard !rooms.isEmpty else {
      document.structure = ["ok": false, "error": "noRooms", "inputRooms": [Int]()]
      finishEnd(task)
      return
    }
    let started = CACurrentMediaTime()
    Task.detached(priority: .userInitiated) { [weak self] in
      let result: MultiRoomBuild<CapturedStructure>
      do {
        let structure = try await StructureBuilder(options: [.beautifyObjects]).capturedStructure(from: rooms)
        result = .success(structure, seconds: CACurrentMediaTime() - started)
      } catch {
        result = .failure(Self.errorName(error), seconds: CACurrentMediaTime() - started)
      }
      await MainActor.run { [weak self] in
        guard let self, self.phase == .finishing else { task.end(); return }
        self.structureBuilt(result, inputs: inputs)
        self.finishEnd(task)
      }
    }
  }

  private func structureBuilt(_ result: MultiRoomBuild<CapturedStructure>, inputs: [MultiRoomProbeRoom]) {
    switch result {
    case .failure(let code, let seconds):
      document.structure = ["ok": false, "error": code, "seconds": probeNumber(seconds, scale: 100),
                            "inputRooms": inputs.map(\.index)]
    case .success(let structure, let seconds):
      var value: [String: Any] = ["ok": true, "seconds": probeNumber(seconds, scale: 100),
        "inputRooms": inputs.map(\.index), "rooms": structure.rooms.count,
        "stories": Array(Set(structure.rooms.map(\.story))).sorted()]
      let serialized = RoomCaptureSerializer.serializeStructure(structure)
      if JSONSerialization.isValidJSONObject(serialized) { value["result"] = serialized }
      else { value["result"] = NSNull(); value["serializationFailed"] = true }
      document.structure = value
      let movement = probeMergeMovement(inputs: inputs.map { placementWalls($0.room!) },
                                        structure: structure.rooms.map(placementWalls))
      // StructureBuilder may share one door element between rooms; skip those identical pairs.
      var after = matchProbeDoors(structure.rooms.enumerated().flatMap { Self.doors($0.element, room: $0.offset) },
                                  skipSharedIdentifiers: true).json
      after["optional"] = true
      document.mergeMovement = ["rooms": movement.map { item -> [String: Any] in
        var row = item.json
        row["room"] = inputs[item.input].index
        return row
      }, "doorResidualsAfterMerge": after]
    }
  }

  private func finishEnd(_ task: MultiRoomBackgroundTask) {
    let now = CACurrentMediaTime() - runStart
    sample()
    sampler?.invalidate(); sampler = nil
    accumulator.finish(at: now)
    let end = battery()
    let charging = [batteryStart["state"], end["state"]].contains { ($0 as? String) == "charging" || ($0 as? String) == "full" }
    document.session = accumulator.json.merging(["batteryStart": batteryStart, "batteryEnd": end, "charging": charging,
      "durationSeconds": probeNumber(now)]) { current, _ in current }
    restoreBattery()
    document.end = (endReason ?? "finished", Self.iso(Date()))
    document.endPending = false
    persist()
    MultiRoomProbeStore.setActive(nil)
    task.end()
    if endTask === task { endTask = nil }
    phase = .ended
    let ok = (document.structure as? [String: Any])?["ok"] as? Bool ?? false
    status("ended", ["rooms": String(document.rooms.count), "built": String(builtRoomCount), "reason": endReason ?? "",
                     "structure": labels[ok ? "structureOk" : "structureFailed"] ?? ""])
    updateControls()
  }

  @objc private func scaleTest() {
    guard phase == .ended, structureInputs.count >= 2, document.structureScaling is NSNull else { return }
    phase = .scaling
    status("scaling")
    updateControls()
    let rooms = built.filter { $0.rescanOf == nil && $0.room != nil }.map { $0.room! }
    let task = MultiRoomBackgroundTask("multiroom-scaling")
    endTask = task
    Task.detached(priority: .userInitiated) { [weak self] in
      var rows: [MultiRoomScaleRow] = []
      for k in 2...rooms.count {
        let started = CACurrentMediaTime()
        do {
          let structure = try await StructureBuilder(options: [.beautifyObjects]).capturedStructure(from: Array(rooms.prefix(k)))
          rows.append(MultiRoomScaleRow(k: k, seconds: CACurrentMediaTime() - started, error: nil,
            rooms: structure.rooms.count, walls: structure.walls.count, doors: structure.doors.count))
        } catch {
          rows.append(MultiRoomScaleRow(k: k, seconds: CACurrentMediaTime() - started, error: Self.errorName(error),
            rooms: 0, walls: 0, doors: 0))
        }
      }
      let result = rows
      await MainActor.run { [weak self] in
        defer { task.end() }
        guard let self, self.phase == .scaling else { return }
        self.document.structureScaling = result.map(\.json)
        self.persist()
        self.phase = .ended
        self.status("scaled", ["n": String(result.count)])
        self.updateControls()
      }
    }
  }

  @objc private func close() {
    guard phase == .ended else { return }
    complete(.finished(["fileUrl": runURL?.absoluteString ?? NSNull(), "rooms": document.rooms.count,
                        "builtRooms": builtRoomCount, "endReason": endReason ?? "finished"]))
  }

  // MARK: - Helpers

  /// Rooms with geometry (re-scans included), the same count the dev list shows as "built".
  private var builtRoomCount: Int { built.filter { $0.room != nil }.count }

  /// Doors and openings with their surface frame in the shared world frame.
  private static func doors(_ room: CapturedRoom, room index: Int) -> [ProbeDoor] {
    func make(_ surface: CapturedRoom.Surface, door: Bool) -> ProbeDoor {
      let t = surface.transform
      func v(_ c: SIMD4<Float>) -> ProbeVector { ProbeVector(Double(c.x), Double(c.y), Double(c.z)) }
      return ProbeDoor(room: index, identifier: surface.identifier.uuidString, isDoor: door, center: v(t.columns.3),
        tangent: v(t.columns.0), normal: v(t.columns.2), width: Double(surface.dimensions.x), height: Double(surface.dimensions.y))
    }
    return room.doors.map { make($0, door: true) } + room.openings.map { make($0, door: false) }
  }

  nonisolated static func errorName(_ error: Error) -> String {
    if let error = error as? RoomCaptureSession.CaptureError {
      switch error {
      case .exceedSceneSizeLimit: return "exceedSceneSizeLimit"
      case .deviceTooHot: return "deviceTooHot"
      case .worldTrackingFailure: return "worldTrackingFailure"
      case .invalidARConfiguration: return "invalidARConfiguration"
      case .deviceNotSupported: return "deviceNotSupported"
      case .internalError: return "internalError"
      @unknown default: return "captureError"
      }
    }
    if let error = error as? RoomBuilder.BuildError {
      switch error {
      case .insufficientInput: return "insufficientInput"
      case .invalidInput: return "invalidInput"
      case .exceedSceneSizeLimit: return "exceedSceneSizeLimit"
      case .deviceNotSupported: return "deviceNotSupported"
      case .internalError: return "internalError"
      @unknown default: return "buildError"
      }
    }
    if let error = error as? StructureBuilder.BuildError {
      switch error {
      case .insufficientInput: return "insufficientInput"
      case .invalidInput: return "invalidInput"
      case .invalidRoomLocation: return "invalidRoomLocation"
      case .exceedSceneSizeLimit: return "exceedSceneSizeLimit"
      case .deviceNotSupported: return "deviceNotSupported"
      case .internalError: return "internalError"
      @unknown default: return "structureError"
      }
    }
    let error = error as NSError
    return "nsError.\(error.code)"
  }

  private func restoreBattery() {
    if let previous = batteryWasMonitoring { UIDevice.current.isBatteryMonitoringEnabled = previous }
    batteryWasMonitoring = nil
  }

  private func complete(_ outcome: MultiRoomProbeOutcome) {
    guard phase != .closed else { return }
    let callback = completion
    tearDown()
    callback?(outcome)
  }

  /// Idempotent. A run that never reached its end is closed as "interrupted" rather than left crashed.
  func tearDown() {
    guard phase != .closed else { return }
    let wasRunning = runName != nil && (document.end == nil || document.endPending)
    phase = .closed
    completion = nil
    sampler?.invalidate(); sampler = nil
    gateWork?.cancel(); gateWork = nil
    stopWatchdog?.cancel(); stopWatchdog = nil
    presentTimeout?.cancel(); presentTimeout = nil
    sceneActivation.cancel()
    if let observer = sceneObserver { NotificationCenter.default.removeObserver(observer) }
    sceneObserver = nil
    if let previous = previousIdleTimerDisabled { UIApplication.shared.isIdleTimerDisabled = previous }
    previousIdleTimerDisabled = nil
    if wasRunning {
      accumulator.finish(at: CACurrentMediaTime() - runStart)
      document.session = accumulator.json.merging(["batteryStart": batteryStart, "batteryEnd": battery()]) { current, _ in current }
      document.end = ("interrupted", Self.iso(Date()))
      document.endPending = false
      persist()
    }
    restoreBattery()
    MultiRoomProbeStore.setActive(nil)
    // Keep shouldPresent installed during stop so it declines built-in processing.
    captureView.captureSession.stop()
    captureView.delegate = nil
    captureView.captureSession.delegate = nil
    arSession.pause()
    built.removeAll()
    buildTask?.end(); buildTask = nil
    endTask?.end(); endTask = nil
  }
}

/// Bridge lifecycle for startMultiRoomProbe, mirroring CapabilitiesModule.startCapture/finishCapture:
/// camera authorisation, scene activation, full-screen presentation and a 2 s settle safety net.
@MainActor
final class MultiRoomProbePresenter {
  private var host: MultiRoomProbeHost?
  private var completion: ((MultiRoomProbeOutcome) -> Void)?
  private let sceneActivation = RoomCaptureSceneActivation()
  private var dismissalAfterPresentation: (() -> Void)?
  private var finishing = false
  private let presenter: () -> UIViewController?

  init(presenter: @escaping () -> UIViewController?) { self.presenter = presenter }

  func start(labels: [String: String], presentFallback: Bool, completion: @escaping (MultiRoomProbeOutcome) -> Void) {
    self.completion = completion
    guard RoomCaptureSession.isSupported else { finish(.failure("UNSUPPORTED")); return }
    let authorization = AVCaptureDevice.authorizationStatus(for: .video)
    guard authorization != .denied && authorization != .restricted else { finish(.failure("CAMERA_DENIED")); return }
    if authorization == .notDetermined {
      AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
        DispatchQueue.main.async {
          MainActor.assumeIsolated {
            guard let self, !self.finishing, self.completion != nil else { return }
            if granted { self.present(labels: labels, presentFallback: presentFallback) }
            else { self.finish(.failure("CAMERA_DENIED")) }
          }
        }
      }
    } else {
      present(labels: labels, presentFallback: presentFallback)
    }
  }

  private func present(labels: [String: String], presentFallback: Bool) {
    guard let presenter = presenter(), let scene = presenter.viewIfLoaded?.window?.windowScene, !finishing,
      !presenter.isBeingDismissed, !presenter.isBeingPresented else { finish(.failure("INTERRUPTED")); return }
    sceneActivation.wait(for: scene) { [weak self, weak presenter] foreground in
      guard let self, !self.finishing, self.completion != nil else { return }
      guard foreground, let presenter, presenter.viewIfLoaded?.window?.windowScene === scene,
        !presenter.isBeingDismissed, !presenter.isBeingPresented else { self.finish(.failure("INTERRUPTED")); return }
      let host = MultiRoomProbeHost(labels: labels, presentFallback: presentFallback) { [weak self] outcome in
        self?.finish(outcome)
      }
      self.host = host
      host.modalPresentationStyle = .fullScreen
      host.isModalInPresentation = true
      presenter.present(host, animated: true) { [weak self, weak host] in
        guard let self, let host, self.host === host else { return }
        let dismiss = self.dismissalAfterPresentation
        self.dismissalAfterPresentation = nil
        dismiss?()
      }
    }
  }

  /// JS teardown (module destroy) interrupts a running probe; its run file is closed as interrupted.
  func interrupt() { finish(.failure("INTERRUPTED")) }

  private func finish(_ outcome: MultiRoomProbeOutcome) {
    guard !finishing, let callback = completion else { return }
    finishing = true
    sceneActivation.cancel()
    host?.tearDown()
    let settle = { [weak self] in
      guard let self, self.finishing else { return }
      self.finishing = false
      self.dismissalAfterPresentation = nil
      self.host = nil
      self.completion = nil
      callback(outcome)
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 2) { MainActor.assumeIsolated { settle() } }
    guard let host else { settle(); return }
    let dismiss = {
      if host.presentingViewController != nil { host.dismiss(animated: true) { MainActor.assumeIsolated { settle() } } }
      else { settle() }
    }
    if host.isBeingPresented { dismissalAfterPresentation = dismiss }
    else { dismiss() }
  }
}

#endif
