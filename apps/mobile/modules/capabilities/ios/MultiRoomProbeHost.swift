#if DEBUG
import ARKit
import AVFoundation
import QuartzCore
import RoomPlan
import SceneKit
import UIKit
import os

// P3-1 multi-room session probe (dev-only spike, docs/tasks/mobile/P3-1-multi-room-probe.md).
// One RoomCaptureView with an injected ARSession for the whole run. RoomCaptureView's built-in
// processing never runs (shouldPresent is false) unless the dev fallback is on; each room is built once
// by RoomBuilder in a detached task. Geometry JSON and numbers only: no image, depth, ARFrame, mesh,
// USDZ, texture, CapturedRoomData archive or ARWorldMap is stored. The ARSession delegate is never set.
// P3-1c (docs/tasks/mobile/P3-1c-exterior-probe.md): exterior segments run ARKit world tracking on the same session
// between rooms; taps, plane values and named-anchor positions are numbers only (no plane boundary, image or GPS).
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
  var walls: [RoomWallSnapshot] = []
  var hidden: [String: [Double]] = [:]
}

/// P3-1b H3 probe result: top-level Codable key names and whitelisted 16-number transforms only.
private struct MultiRoomHiddenPose: Sendable {
  let keys: [String]
  let transforms: [String: [Double]]
  static let empty = MultiRoomHiddenPose(keys: [], transforms: [:])
}

private struct MultiRoomBuiltRoom: Sendable {
  let room: CapturedRoom
  let hidden: MultiRoomHiddenPose
}

/// The live room's walls for the current room only (numbers). `begin` opens a room, `freeze` closes it; updates
/// outside an open room (a late didUpdate of the previous run) are ignored.
private final class MultiRoomLiveWalls: @unchecked Sendable {
  private let lock = NSLock()
  private var open = false
  private var walls: [RoomWallSnapshot]?
  private(set) var updates = 0
  func begin() { lock.lock(); defer { lock.unlock() }; open = true; walls = nil; updates = 0 }
  func offer(_ value: [RoomWallSnapshot]) {
    lock.lock(); defer { lock.unlock() }
    guard open else { return }
    walls = value; updates += 1
  }
  func freeze() -> (walls: [RoomWallSnapshot]?, updates: Int) {
    lock.lock(); defer { lock.unlock() }
    open = false
    return (walls, updates)
  }
}

/// Weak, Sendable reference to the host for the detector queue's completions (read only on the main actor).
private final class MultiRoomWeakHost: @unchecked Sendable {
  weak var host: MultiRoomProbeHost?
  init(_ host: MultiRoomProbeHost) { self.host = host }
}

/// One numbers-only read of the current camera (the frame reference ends with the autoreleasepool).
private struct MultiRoomCameraRead {
  let matrix: [Double]
  let timestamp: Double
  let normal: Bool
  let tracking: String
  let anchors: Int
  /// P3-1c: ARPlaneAnchors among them (exterior planes left in the session before a room run).
  let planeAnchors: Int
}

/// Per-room frame evidence (§4.2), reset in startRoom.
private struct MultiRoomFrameState {
  var generation = 0
  var preRun: ProbePose?
  var preRunJSON: Any = NSNull()
  var postStart: ProbePose?
  var postStartJSON: Any = NSNull()
  var postStart1sJSON: Any = NSNull()
  var atFinishJSON: Any = NSNull()
  var startUptime: Double?
  var sameARSession: Any = NSNull()
  var arConfiguration: Any = NSNull()
  var anchorsPreRun: Any = NSNull()
  var anchorsPostStart: Any = NSNull()
  var planeAnchorsPreRun: Any = NSNull()
  var planeAnchorsPostStart: Any = NSNull()
  var camera: [ProbeVector] = []
  var liveWalls: [RoomWallSnapshot]?
  var liveUpdates = 0
}

/// P3-1c start options from the dev screen (§5.1).
struct MultiRoomProbeExteriorOptions: Sendable {
  var startWithExterior = false
  var overlay = false
  var json: [String: Any] { ["startWith": startWithExterior ? "exterior" : "room", "overlay": overlay ? "1" : "0"] }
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
  private enum Phase: String { case ready, scanning, stopping, building, between, exterior, finishing, ended, scaling, closed }
  static let roomNames = ["salon", "kitchen", "bedroom", "bathroom", "corridor", "stairs", "balcony", "storage", "garden",
                          "entrance", "other"]
  /// P3-1c tap labels in chip order (a Jest test checks the parity with EXTERIOR_LABELS).
  static let exteriorLabels = ["facadeCorner", "gardenBoundary", "pool", "carPort", "balconyOverhang", "roofEdge",
                               "floorLine", "sharedDoor", "checkpoint", "baseline"]
  /// Far targets: the ray only (no raycast point, no anchor); the Mac script solves the height.
  static let exteriorFarLabels: Set<String> = ["roofEdge", "floorLine"]
  /// Group attribute chips (§10), shown for the labels that use them.
  static let exteriorAttributes = ["side.street", "side.garden", "side.flank", "target.s2", "target.s3", "target.s4",
                                   "target.underside", "cladding.stone", "cladding.render"]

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

  // P3-1b frame diagnosis and optional detector (docs/tasks/mobile/P3-1b-probe-fixes.md §4, §7).
  private var frame = MultiRoomFrameState()
  private var frameVerdicts: [Int: String] = [:]
  private var sharedFrame = false
  private nonisolated let liveWalls = MultiRoomLiveWalls()
  /// Never closed (close() is terminal); between rooms it still holds the previous room, which only the detector reads.
  private nonisolated let liveRoom = LiveRoomMailbox()
  private nonisolated let detectorMode: RoomDetectorMode
  private let frameTap = RoomFrameTap()
  private var detector: RoomDetector?
  private var detectorStatsRequested = Set<Int>()
  private var pendingDetectorStats: [Int: [String: Any]] = [:]
  private var detectorInfo: [String: Any] = [:]
  private var detectorStopFallback: DispatchWorkItem?
  private let detectorLabel = UILabel()

  // P3-1c exterior segments (§4-§6). The probe never retains an ARFrame or ARAnchor past a reading function.
  private let exteriorOptions: MultiRoomProbeExteriorOptions
  private var segments: [ProbeExteriorSegment] = []
  private var openSegment: Int?
  private var exteriorGeneration = 0
  private var exteriorReady = false
  private var entryFrameSeen = false
  private var exteriorLabel = "checkpoint"
  private var exteriorGroup = 0
  private var groupAttributes: [String: String] = [:]
  private var exteriorNote: String?
  private var tapCounter = 0
  private var livePlanes: [ProbeExteriorPlane] = []
  private var planeSlots: [String: Int] = [:]
  private var ignoredPlaneKeys = Set<String>()
  private var anchorNames = Set<String>()
  private var overlayView: ARSCNView?
  private var overlayCheckSegment: Int?
  private var overlayDelegateBefore: ObjectIdentifier?
  private var afterExteriorPending = false
  private var roomFollowsExterior = false
  private var afterExteriorWork: DispatchWorkItem?
  private var afterExteriorGate: [String: Any]?
  private var afterExteriorError: (code: Int, error: String)?
  private var lastPersistAt = -Double.infinity
  private var persistWork: DispatchWorkItem?
  private var lastSampleT: Double?
  private var lastBatterySampleT = -Double.infinity
  private var lastTracking = "none"
  private var lastThermal = "nominal"
  private let roomChipScroll = UIScrollView()
  private let roomActions = UIStackView()
  private let exteriorButton = UIButton(type: .system)
  private let exteriorPanel = UIStackView()
  private let exteriorAddButton = UIButton(type: .system)
  private let exteriorUndoButton = UIButton(type: .system)
  private let exteriorGroupButton = UIButton(type: .system)
  private let exteriorFinishButton = UIButton(type: .system)
  private var exteriorLabelButtons: [String: UIButton] = [:]
  private var exteriorAttributeButtons: [String: UIButton] = [:]
  private var previewButtons: [Bool: UIButton] = [:]
  private let crosshair = UIView()
  private let warningLabel = UILabel()

  private let statusLabel = UILabel()
  private let finishHomeButton = UIButton(type: .system)
  private let finishRoomButton = UIButton(type: .system)
  private let nextRoomButton = UIButton(type: .system)
  private let rescanButton = UIButton(type: .system)
  private let scaleButton = UIButton(type: .system)
  private let closeButton = UIButton(type: .system)
  private var chipButtons: [String: UIButton] = [:]
  private let chips = UIStackView()

  init(labels: [String: String], presentFallback: Bool, detectorMode: RoomDetectorMode = .off,
       detectorClasses: [RoomDetectorClass]? = nil, exteriorOptions: MultiRoomProbeExteriorOptions = .init(),
       completion: @escaping (MultiRoomProbeOutcome) -> Void) {
    self.labels = labels
    self.presentFallback = presentFallback
    self.detectorMode = detectorMode
    self.exteriorOptions = exteriorOptions
    self.completion = completion
    captureView = RoomCaptureView(frame: .zero, arSession: arSession)
    var system = utsname()
    uname(&system)
    let machine = withUnsafeBytes(of: &system.machine) { bytes in
      String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self)
    }
    document = MultiRoomRunDocument(device: machine, osVersion: UIDevice.current.systemVersion,
      startedAt: Self.iso(Date()), mode: presentFallback ? "presentFallback" : "roomBuilder")
    document.exteriorOptions = exteriorOptions.json
    super.init(nibName: nil, bundle: nil)
    // Detector (thermal/memory/battery measurement only): one consumer for the whole session, registered before
    // the tap ever starts. With .off nothing is registered and the tap never runs.
    if detectorMode != .off {
      let consumer = RoomDetector(mode: detectorMode, classes: detectorClasses, room: liveRoom)
      detector = consumer
      frameTap.register(consumer)
      consumer.deliver = { [weak self] result in
        DispatchQueue.main.async { [weak self] in
          MainActor.assumeIsolated { self?.detectorDelivered(frames: result.frames, p95: result.p95, count: result.count, status: result.status) }
        }
      }
    }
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
    let chipScroll = roomChipScroll
    chipScroll.showsHorizontalScrollIndicator = false
    chips.translatesAutoresizingMaskIntoConstraints = false
    chipScroll.addSubview(chips)
    configure(exteriorButton, labels["exterior"])
    exteriorButton.addTarget(self, action: #selector(exteriorTapped), for: .touchUpInside)
    let actions = roomActions
    for button in [finishRoomButton, nextRoomButton, rescanButton, exteriorButton, scaleButton] { actions.addArrangedSubview(button) }
    actions.axis = .horizontal; actions.spacing = 12; actions.distribution = .fillEqually
    buildExteriorPanel()
    statusLabel.numberOfLines = 0
    statusLabel.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: 15), maximumPointSize: 24)
    detectorLabel.numberOfLines = 0
    detectorLabel.font = UIFontMetrics(forTextStyle: .footnote).scaledFont(for: .systemFont(ofSize: 12), maximumPointSize: 20)
    detectorLabel.textColor = .secondaryLabel
    detectorLabel.isHidden = detector == nil
    warningLabel.numberOfLines = 0
    warningLabel.font = UIFontMetrics(forTextStyle: .footnote).scaledFont(for: .systemFont(ofSize: 13, weight: .semibold), maximumPointSize: 20)
    warningLabel.textColor = .systemOrange
    warningLabel.isHidden = true
    let bottom = UIStackView(arrangedSubviews: [chipScroll, actions, exteriorPanel, statusLabel, warningLabel, detectorLabel])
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
    // §5.2: a centre crosshair drawn with layers (no string); it takes no touches, so taps come from the button only.
    crosshair.isUserInteractionEnabled = false
    crosshair.isAccessibilityElement = false
    crosshair.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(crosshair)
    NSLayoutConstraint.activate([crosshair.centerXAnchor.constraint(equalTo: captureView.centerXAnchor),
      crosshair.centerYAnchor.constraint(equalTo: captureView.centerYAnchor),
      crosshair.widthAnchor.constraint(equalToConstant: 24), crosshair.heightAnchor.constraint(equalToConstant: 24)])
    for rect in [CGRect(x: 0, y: 11, width: 24, height: 2), CGRect(x: 11, y: 0, width: 2, height: 24)] {
      let line = CALayer(); line.frame = rect; line.backgroundColor = UIColor.white.cgColor; line.shadowOpacity = 1; line.shadowRadius = 1
      crosshair.layer.addSublayer(line)
    }
    updateControls()
  }

  private func chipButton(_ title: String?, action: @escaping () -> Void) -> UIButton {
    let button = UIButton(type: .system)
    configure(button, title)
    button.layer.cornerRadius = 8; button.layer.borderWidth = 1
    button.layer.borderColor = UIColor.systemGray3.cgColor
    button.widthAnchor.constraint(greaterThanOrEqualToConstant: 64).isActive = true
    button.addAction(UIAction { _ in action() }, for: .touchUpInside)
    return button
  }

  private func chipRow(_ buttons: [UIButton]) -> UIScrollView {
    let row = UIStackView(arrangedSubviews: buttons)
    row.axis = .horizontal; row.spacing = 8
    row.translatesAutoresizingMaskIntoConstraints = false
    let scroll = UIScrollView()
    scroll.showsHorizontalScrollIndicator = false
    scroll.addSubview(row)
    NSLayoutConstraint.activate([
      scroll.heightAnchor.constraint(equalToConstant: 44),
      row.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
      row.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
      row.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
      row.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
      row.heightAnchor.constraint(equalTo: scroll.frameLayoutGuide.heightAnchor),
    ])
    return scroll
  }

  /// §5.2 segment controls: label chips, group attribute chips, the crosshair actions and the E0 preview answer.
  private func buildExteriorPanel() {
    let labelRow = chipRow(Self.exteriorLabels.map { key in
      let button = chipButton(labels["exterior.label." + key] ?? key) { [weak self] in self?.selectExteriorLabel(key) }
      exteriorLabelButtons[key] = button
      return button
    })
    let attributeRow = chipRow(Self.exteriorAttributes.map { key in
      let button = chipButton(labels["exterior." + key] ?? key) { [weak self] in self?.selectExteriorAttribute(key) }
      exteriorAttributeButtons[key] = button
      return button
    })
    configure(exteriorAddButton, labels["exteriorAdd"])
    configure(exteriorUndoButton, labels["exteriorUndo"])
    configure(exteriorGroupButton, labels["exteriorNewGroup"])
    configure(exteriorFinishButton, labels["exteriorFinish"])
    exteriorAddButton.addTarget(self, action: #selector(exteriorAdd), for: .touchUpInside)
    // A long press marks a repeat of the label's first tap (D1-D4); it cancels the button's own touch.
    exteriorAddButton.addGestureRecognizer(UILongPressGestureRecognizer(target: self, action: #selector(exteriorAddRepeat(_:))))
    exteriorUndoButton.addTarget(self, action: #selector(exteriorUndo), for: .touchUpInside)
    exteriorGroupButton.addTarget(self, action: #selector(exteriorNewGroup), for: .touchUpInside)
    exteriorFinishButton.addTarget(self, action: #selector(exteriorFinish), for: .touchUpInside)
    let buttons = UIStackView(arrangedSubviews: [exteriorAddButton, exteriorUndoButton, exteriorGroupButton, exteriorFinishButton])
    buttons.axis = .horizontal; buttons.spacing = 12; buttons.distribution = .fillEqually
    buttons.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    let previewRow = chipRow([true, false].map { live in
      let button = chipButton(labels[live ? "previewLive" : "previewDark"]) { [weak self] in self?.selectPreview(live) }
      previewButtons[live] = button
      return button
    })
    for item in [labelRow, attributeRow, buttons, previewRow] { exteriorPanel.addArrangedSubview(item) }
    exteriorPanel.axis = .vertical; exteriorPanel.spacing = 8
    exteriorPanel.isHidden = true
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
    let exterior = phase == .exterior
    roomChipScroll.isHidden = exterior
    roomActions.isHidden = exterior
    exteriorPanel.isHidden = !exterior
    crosshair.isHidden = !exterior
    exteriorButton.isHidden = ended || phase == .scaling
    exteriorButton.isEnabled = phase == .between
    exteriorAddButton.isEnabled = exterior && exteriorReady
    exteriorUndoButton.isEnabled = exterior && exteriorReady && !(openSegment.map { segments[$0].taps.isEmpty } ?? true)
    exteriorGroupButton.isEnabled = exterior
    exteriorFinishButton.isEnabled = exterior && exteriorReady
    for (key, button) in exteriorLabelButtons { highlight(button, key == exteriorLabel) }
    let shown = Self.attributeKinds(for: exteriorLabel)
    for (key, button) in exteriorAttributeButtons {
      let kind = String(key.prefix { $0 != "." })
      button.isHidden = !shown.contains(kind)
      highlight(button, groupAttributes[kind] == String(key.dropFirst(kind.count + 1)))
    }
    let live = openSegment.flatMap { segments[$0].previewLive }
    for (value, button) in previewButtons { highlight(button, live == value) }
    finishRoomButton.isHidden = ended || phase == .scaling
    nextRoomButton.isHidden = ended || phase == .scaling
    rescanButton.isHidden = ended || phase == .scaling
    scaleButton.isHidden = !(ended || phase == .scaling)
    closeButton.isHidden = !ended
    finishRoomButton.isEnabled = phase == .scanning
    // "Sonraki oda" stays disabled while a build runs so timings are clean.
    nextRoomButton.isEnabled = phase == .between
    rescanButton.isEnabled = phase == .between && built.first?.room != nil
    finishHomeButton.isEnabled = [.scanning, .stopping, .between, .exterior].contains(phase)
    finishHomeButton.isHidden = ended || phase == .scaling || phase == .finishing
    scaleButton.isEnabled = ended && structureInputs.count >= 2 && document.structureScaling is NSNull
    for (name, button) in chipButtons {
      let selected = name == selectedName
      button.isEnabled = (phase == .scanning || phase == .stopping) && currentRescanOf == nil
      button.backgroundColor = selected ? UIColor.systemBlue.withAlphaComponent(0.2) : .clear
      button.accessibilityTraits = selected ? [.button, .selected] : .button
    }
  }

  private func highlight(_ button: UIButton, _ selected: Bool) {
    button.backgroundColor = selected ? UIColor.systemBlue.withAlphaComponent(0.2) : .clear
    button.accessibilityTraits = selected ? [.button, .selected] : .button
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
    if exteriorOptions.startWithExterior {
      // §4.3 run start: battery >= 80 % and thermal nominal or fair, else the probe does not start.
      let check = probeExteriorPreconditions(alignment: nil, isRunStart: true, battery: batteryLevel(), thermal: Self.thermalName())
      if let refused = check.refused {
        status(refused == "battery" ? "exteriorRefusedBatteryStart" : "exteriorRefusedThermal")
        complete(.failure(refused == "battery" ? "REFUSED_BATTERY" : "REFUSED_THERMAL")); return
      }
    }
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
    if let detector {
      document.detector = ["mode": detectorMode.rawValue, "status": NSNull()]
      detector.start() // Loads the model once for the whole session.
    }
    let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.sample() }
    }
    timer.tolerance = 0.1
    RunLoop.main.add(timer, forMode: .common)
    sampler = timer
    sample()
    if exteriorOptions.startWithExterior { startExterior() } else { startRoom(rescanOf: nil) }
  }

  private func batteryLevel() -> Double? {
    let level = UIDevice.current.batteryLevel
    return level < 0 ? nil : Double(level)
  }

  private static func thermalName() -> String {
    switch ProcessInfo.processInfo.thermalState {
    case .nominal: return "nominal"
    case .fair: return "fair"
    case .serious: return "serious"
    case .critical: return "critical"
    // An unknown future state is recorded as such and never ends the run (only "critical" does).
    @unknown default: return "unknown"
    }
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
    persistWork?.cancel(); persistWork = nil
    guard let runName, let root = try? MultiRoomProbeStore.root(create: true) else { return }
    let started = CACurrentMediaTime()
    lastPersistAt = started
    document.samples = accumulator.samples
    document.exteriorSegments = segments.map(\.json)
    do { runURL = try MultiRoomProbeStore.write(document.json, name: runName, in: root) }
    catch { NSLog("Multi-room probe run file write failed") }
    if let openSegment {
      let ms = (CACurrentMediaTime() - started) * 1000
      segments[openSegment].persistMsMax = max(segments[openSegment].persistMsMax ?? 0, ms)
    }
  }

  /// §6.3: after a tap, at most one rewrite per 2 s (segment ends always persist at once).
  private func persistSoon() {
    guard persistWork == nil else { return }
    let wait = lastPersistAt + 2 - CACurrentMediaTime()
    guard wait > 0 else { persist(); return }
    let work = DispatchWorkItem { [weak self] in
      guard let self, self.phase != .closed else { return }
      self.persistWork = nil
      self.persist()
    }
    persistWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + wait, execute: work)
  }

  // MARK: - Sampler (1 Hz, numbers only; the ARSession delegate is never set)

  private var currentRoomIndex: Int? {
    [.scanning, .stopping, .building].contains(phase) ? document.rooms.count : nil
  }

  private func sample() {
    guard sampler != nil else { return }
    let t = CACurrentMediaTime() - runStart
    let thermal = Self.thermalName()
    // Numbers only: tracking state and camera pose; the frame reference is released at the end of the pool.
    let read = readCamera()
    let pose = read.flatMap { ProbePose(matrix: $0.matrix) }
    let exterior = phase == .exterior ? openSegment : nil
    if exterior != nil { pollPlanes(t: t) }
    var battery: Double?
    if t - lastBatterySampleT >= 60 { battery = batteryLevel(); lastBatterySampleT = t }
    accumulator.add(t: t, room: currentRoomIndex, phase: phase.rawValue, thermal: thermal,
                    footprint: Self.physFootprint(), available: UInt64(os_proc_available_memory()), tracking: read?.tracking ?? "none",
                    camera: pose?.position, yawDegrees: pose?.yawDegrees, ext: exterior,
                    planes: exterior == nil ? nil : livePlanes.count, battery: battery)
    let dt = lastSampleT.map { max(0, t - $0) } ?? 0
    lastSampleT = t
    if let exterior {
      // Per-segment seconds use the state at the previous sample (same rule as the run accumulator).
      segments[exterior].tracking[lastTracking, default: 0] += dt
      segments[exterior].thermalSeconds[lastThermal, default: 0] += dt
      if let read, read.normal, let pose { segments[exterior].path.append(ProbePathSample(t: t, position: pose.position)) }
    }
    lastTracking = read?.tracking ?? "none"
    lastThermal = thermal
    updateWarning(t: t, thermal: thermal)
    if exterior != nil, exteriorReady { exteriorStatus() }
    // §5.2: critical thermal ends the run at any time (as production does); scanning, building and segments included.
    if thermal == "critical", [.scanning, .stopping, .building, .between, .exterior].contains(phase) {
      requestEnd("thermal")
      return
    }
    // This room's camera positions in the ARKit world, after didStartWith, normal tracking only (§4.2 item 6).
    if phase == .scanning, let start = frame.startUptime, let read, read.normal, read.timestamp > start, let pose {
      frame.camera.append(pose.position)
    }
    if phase == .scanning,
      accumulator.notAvailableSeconds(at: t, notBefore: (scanStartedAt ?? runStart) - runStart) >= 5 {
      requestEnd("trackingFailure")
    }
  }

  private func updateWarning(t: Double, thermal: String) {
    var lines: [String] = []
    if thermal == "serious" { lines.append(labels["exteriorThermalWarning"] ?? "exteriorThermalWarning") }
    if phase == .exterior, let openSegment,
      accumulator.notAvailableSeconds(at: t, notBefore: segments[openSegment].startedAt) >= 5 {
      lines.append(labels["exteriorTrackingLost"] ?? "exteriorTrackingLost")
    }
    let text = lines.joined(separator: "\n")
    if warningLabel.text != text, !text.isEmpty { UIAccessibility.post(notification: .announcement, argument: text) }
    warningLabel.text = text
    warningLabel.isHidden = text.isEmpty
  }

  private static func trackingCode(_ state: ARCamera.TrackingState) -> String {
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

  /// Reads RoomPlan's current ARSession (which may differ from the injected one; see sameARSession).
  private func readCamera() -> MultiRoomCameraRead? {
    autoreleasepool {
      guard let current = captureView.captureSession?.arSession.currentFrame else { return nil }
      let t = current.camera.transform
      let matrix = [t.columns.0, t.columns.1, t.columns.2, t.columns.3].flatMap {
        [Double($0.x), Double($0.y), Double($0.z), Double($0.w)]
      }
      let state = current.camera.trackingState
      let normal: Bool
      if case .normal = state { normal = true } else { normal = false }
      return MultiRoomCameraRead(matrix: matrix, timestamp: current.timestamp, normal: normal,
                                 tracking: Self.trackingCode(state), anchors: current.anchors.count,
                                 planeAnchors: current.anchors.filter { $0 is ARPlaneAnchor }.count)
    }
  }

  private func poseJSON(_ read: MultiRoomCameraRead?, stale: Bool = false) -> Any {
    guard let read else { return NSNull() }
    var extra: [String: Any] = ["t": probeNumber(CACurrentMediaTime() - runStart, scale: 100),
                                "frameTimestamp": probeNumber(read.timestamp, scale: 1000), "tracking": read.tracking]
    if stale { extra["stale"] = true }
    return probePoseJSON(read.matrix, extra: extra) ?? NSNull()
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
    // §4.2: fresh frame evidence; preRun is read immediately before run (nil for room 0 without a session yet;
    // P3-1c: read for room 0 too after an exterior segment, so the exterior -> room 0 link is measured).
    let generation = frame.generation + 1
    frame = MultiRoomFrameState()
    frame.generation = generation
    // P3-1c §6.3: probe anchors still in the session are looked up by name and removed before RoomPlan runs.
    // Removed anchors still listed by the session are removed again; their count is the segment's anchorsLeft.
    if afterExteriorPending, let last = segments.lastIndex(where: { $0.refused == nil }) {
      segments[last].anchorsLeft = removeProbeAnchors()
    }
    let preRunRead = readCamera()
    if !document.rooms.isEmpty || segments.contains(where: { $0.refused == nil }), let read = preRunRead {
      frame.preRun = ProbePose(matrix: read.matrix)
      frame.preRunJSON = poseJSON(read)
      frame.anchorsPreRun = read.anchors
      frame.planeAnchorsPreRun = read.planeAnchors
    }
    roomFollowsExterior = afterExteriorPending
    afterExteriorPending = false
    afterExteriorGate = nil; afterExteriorError = nil
    afterExteriorWork?.cancel(); afterExteriorWork = nil
    liveWalls.begin()
    captureRunning = true
    captureView.captureSession.run(configuration: RoomCaptureSession.Configuration())
    if roomFollowsExterior {
      // §5.4: every room after an exterior segment gets its own 5 s didStartWith gate; a timeout never ends the run.
      let work = DispatchWorkItem { [weak self] in
        guard let self, self.roomFollowsExterior, self.afterExteriorGate == nil else { return }
        self.afterExteriorWork = nil
        self.afterExteriorGate = ["result": "timeout", "didStartSeconds": NSNull(), "roomPlanCode": NSNull(), "error": NSNull()]
        self.persist()
        self.status("restartFailed")
      }
      afterExteriorWork = work
      DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: work)
    }
    if let index = overlayCheckSegment {
      // §5.3: after the overlay was detached, frames must advance within 2 s of the next room's run.
      overlayCheckSegment = nil
      let before = preRunRead?.timestamp
      DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
        MainActor.assumeIsolated {
          guard let self, self.phase != .closed, index < self.segments.count else { return }
          let after = self.readCamera()?.timestamp
          self.segments[index].overlayDetachFramesAdvance = after.map { value in before.map { value > $0 } ?? true } ?? false
          self.persist()
        }
      }
    }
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
    frame.atFinishJSON = poseJSON(readCamera())
    let live = liveWalls.freeze()
    frame.liveWalls = live.walls; frame.liveUpdates = live.updates
    stopDetectorTap(statsFor: document.rooms.count)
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
    let uptime = ProcessInfo.processInfo.systemUptime
    DispatchQueue.main.async { [weak self] in
      guard let self, self.phase == .scanning, self.didStartAt == nil else { return }
      self.didStartAt = now
      self.roomDidStart(uptime: uptime)
      let latency = now - (self.scanStartedAt ?? now)
      if self.roomFollowsExterior {
        if self.afterExteriorGate == nil {
          self.afterExteriorWork?.cancel(); self.afterExteriorWork = nil
          self.afterExteriorGate = ["result": "passed", "didStartSeconds": probeNumber(latency, scale: 100),
                                    "roomPlanCode": NSNull(), "error": NSNull()]
        } else if self.afterExteriorGate?["result"] as? String == "timeout" {
          // §5.4: a didStartWith after the 5 s timeout is kept beside the timeout result.
          self.afterExteriorGate?["lateDidStartSeconds"] = probeNumber(latency, scale: 100)
          self.persist()
        }
      }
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
    if phase == .scanning {
      // Ended without "Odayı bitir" (error or unexpected stop): close this room's live walls and detector numbers.
      let live = liveWalls.freeze()
      frame.liveWalls = live.walls; frame.liveUpdates = live.updates
      stopDetectorTap(statsFor: document.rooms.count)
    }
    if let failure {
      if roomFollowsExterior { afterExteriorError = (roomPlanCode, failure) }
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
      let result: MultiRoomBuild<MultiRoomBuiltRoom>
      do {
        let room = try await RoomBuilder(options: [.beautifyObjects]).capturedRoom(from: data)
        let seconds = CACurrentMediaTime() - started
        result = .success(MultiRoomBuiltRoom(room: room, hidden: Self.hiddenPose(room)), seconds: seconds)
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
      self.roomBuilt(failure.map { .failure($0, seconds: seconds) }
        ?? .success(MultiRoomBuiltRoom(room: processedResult, hidden: Self.hiddenPose(processedResult)), seconds: seconds))
    }
  }

  nonisolated func captureSession(_ session: RoomCaptureSession, didUpdate room: CapturedRoom) {
    // Numbers for the live -> built comparison, and the latest room for the detector's placement.
    liveWalls.offer(placementWalls(room))
    if detectorMode != .off { liveRoom.offer(room) } // Only the detector reads the live room.
  }

  /// §4.2 items 1 and 3, §7.2: evidence at didStartWith; the detector tap starts here, not right after run.
  private func roomDidStart(uptime: Double) {
    frame.startUptime = uptime
    let session = captureView.captureSession.arSession
    frame.sameARSession = session === arSession
    if let configuration = session.configuration {
      frame.arConfiguration = ["type": String(describing: type(of: configuration)),
                               "worldAlignment": Self.alignmentName(configuration.worldAlignment)]
    }
    pollPostStart(generation: frame.generation, after: uptime, attempt: 0)
    if let detector {
      detector.setOrientation(view.window?.windowScene?.interfaceOrientation ?? .portrait)
      frameTap.start(session: session) { [weak self] in self?.phase == .scanning }
    }
  }

  /// postStart: the first normal-tracking frame captured after didStartWith (polled at 10 Hz for up to 3 s), plus
  /// a second read 1 s later. Without one, the last read is kept as stale and does not feed the verdict.
  private func pollPostStart(generation: Int, after uptime: Double, attempt: Int) {
    guard frame.generation == generation, phase == .scanning || phase == .stopping else { return }
    let read = readCamera()
    if let read, read.normal, read.timestamp > uptime {
      frame.postStart = ProbePose(matrix: read.matrix)
      frame.postStartJSON = poseJSON(read)
      frame.anchorsPostStart = read.anchors
      frame.planeAnchorsPostStart = read.planeAnchors
      DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
        MainActor.assumeIsolated {
          guard let self, self.frame.generation == generation else { return }
          self.frame.postStart1sJSON = self.poseJSON(self.readCamera())
        }
      }
      return
    }
    guard attempt < 30 else { frame.postStartJSON = poseJSON(read, stale: true); return }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
      MainActor.assumeIsolated { self?.pollPostStart(generation: generation, after: uptime, attempt: attempt + 1) }
    }
  }

  /// §4.2 item 7 (H3): encode the built room in memory only, keep the sorted top-level key names and any
  /// whitelisted key whose value is 16 finite numbers (flat or 4 x 4). The encoded data is dropped at once.
  nonisolated private static func hiddenPose(_ room: CapturedRoom) -> MultiRoomHiddenPose {
    autoreleasepool {
      guard let data = try? JSONEncoder().encode(room),
        let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return .empty }
      var transforms: [String: [Double]] = [:]
      for (key, value) in object
      where key.range(of: "transform|origin|reference", options: [.regularExpression, .caseInsensitive]) != nil {
        let flat = (value as? [Double]) ?? (value as? [[Double]]).map { $0.flatMap { $0 } }
        if let flat, flat.count == 16, flat.allSatisfy(\.isFinite) { transforms[key] = flat }
      }
      return MultiRoomHiddenPose(keys: object.keys.sorted(), transforms: transforms)
    }
  }

  private func roomBuilt(_ result: MultiRoomBuild<MultiRoomBuiltRoom>) {
    guard phase == .building || (presentFallback && phase == .stopping) else { return }
    presentTimeout?.cancel(); presentTimeout = nil
    stopWatchdog?.cancel(); stopWatchdog = nil
    switch result {
    case .success(let built, let seconds):
      appendRoom(built.room, processSeconds: seconds, error: nil, roomPlanCode: 0, hidden: built.hidden)
    case .failure(let code, let seconds): appendRoom(nil, processSeconds: seconds, error: code, roomPlanCode: 0)
    }
    if let pending = pendingEnd { phase = .between; performEnd(pending); return }
    phase = .between
    status("roomSaved", ["n": String(document.rooms.count)])
    updateControls()
  }

  private func appendRoom(_ room: CapturedRoom?, processSeconds: Double?, error: String?, roomPlanCode: Int,
                          hidden: MultiRoomHiddenPose = .empty) {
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
    let walls = room.map(placementWalls) ?? []
    let frameJSON = frameMetrics(index: index, room: room, walls: walls, hidden: hidden)
    metrics["frame"] = frameJSON
    if let stats = pendingDetectorStats.removeValue(forKey: index) { metrics["detector"] = stats }
    if roomFollowsExterior {
      // §5.4: passed (didStartWith within 5 s) or timeout; a didEndWith error adds its RoomPlan code and name.
      afterExteriorWork?.cancel(); afterExteriorWork = nil
      var gate = afterExteriorGate ?? ["result": "timeout", "didStartSeconds": NSNull(), "roomPlanCode": NSNull(), "error": NSNull()]
      if let failure = afterExteriorError { gate["roomPlanCode"] = failure.code; gate["error"] = failure.error }
      metrics["afterExteriorGate"] = gate
      roomFollowsExterior = false; afterExteriorGate = nil; afterExteriorError = nil
    }
    entry["metrics"] = metrics
    document.rooms.append(entry)
    built.append(MultiRoomProbeRoom(index: index, rescanOf: currentRescanOf, room: room, walls: walls,
                                    hidden: hidden.transforms))
    persist()
  }

  /// §4.2: per-room frame evidence and verdict (numbers only).
  private func frameMetrics(index: Int, room: CapturedRoom?, walls: [RoomWallSnapshot], hidden: MultiRoomHiddenPose) -> [String: Any] {
    let liveToBuilt = room == nil ? nil : frame.liveWalls.flatMap { probeShapeFit(reference: $0, moving: walls) }
    let cameraInBuilt = room == nil ? nil : probeCameraInRoom(frame.camera, walls: walls)
    let cameraInLive = frame.liveWalls.flatMap { probeCameraInRoom(frame.camera, walls: $0) }
    let verdict = probeFrameVerdict(index: index, preRun: frame.preRun, postStart: frame.postStart,
                                    liveToBuilt: liveToBuilt?.fit, cameraInBuilt: cameraInBuilt,
                                    cameraSamples: frame.camera.count, hasPreRun: frame.preRun != nil)
    if room != nil { frameVerdicts[index] = verdict.verdict }
    var value: [String: Any] = [
      "preRun": frame.preRunJSON, "postStart": frame.postStartJSON, "postStart1s": frame.postStart1sJSON,
      "atFinish": frame.atFinishJSON, "sameARSession": frame.sameARSession, "arConfiguration": frame.arConfiguration,
      "anchorCount": ["preRun": frame.anchorsPreRun, "postStart": frame.anchorsPostStart],
      "planeAnchorsPreRun": frame.planeAnchorsPreRun, "planeAnchorsPostStart": frame.planeAnchorsPostStart,
      "liveUpdates": frame.liveUpdates, "liveToBuilt": liveToBuilt?.json ?? NSNull(),
      "cameraInBuilt": cameraInBuilt.map { probeNumber($0, scale: 100) } ?? NSNull(),
      "cameraInLive": cameraInLive.map { probeNumber($0, scale: 100) } ?? NSNull(),
      "cameraSamples": frame.camera.count, "codableKeys": hidden.keys,
      "hiddenTransforms": hidden.transforms.mapValues { $0.map { probeNumber($0, scale: 10_000) } },
    ]
    for (key, item) in verdict.json { value[key] = item }
    if let room {
      let floors = room.floors.map { Double($0.transform.columns.3.y) }.filter(\.isFinite)
      value["floorY"] = floors.min().map { probeNumber($0, scale: 1000) } ?? NSNull()
      let bases = walls.map { $0.y - $0.height / 2 }
      value["wallBaseY"] = bases.min().map { probeNumber($0, scale: 1000) } ?? NSNull()
      if !walls.isEmpty {
        let n = Double(walls.count)
        value["centroid"] = ["x": probeNumber(walls.reduce(0) { $0 + $1.x } / n, scale: 1000),
                             "z": probeNumber(walls.reduce(0) { $0 + $1.z } / n, scale: 1000)]
      }
    }
    return value
  }

  // MARK: - Exterior segments (P3-1c §4.3, §5, §6; numbers only)

  nonisolated static func alignmentName(_ alignment: ARConfiguration.WorldAlignment) -> String {
    switch alignment {
    case .gravity: return "gravity"
    case .gravityAndHeading: return "gravityAndHeading"
    case .camera: return "camera"
    @unknown default: return "unknown"
    }
  }

  /// Raw values of the configuration fields §4.3 changes, plus its class name; null fields where a class lacks them.
  private static func configurationJSON(_ configuration: ARConfiguration?) -> Any {
    guard let configuration else { return NSNull() }
    var value: [String: Any] = ["type": String(describing: type(of: configuration)),
                                "worldAlignment": alignmentName(configuration.worldAlignment),
                                "frameSemantics": configuration.frameSemantics.rawValue,
                                "planeDetection": NSNull(), "sceneReconstruction": NSNull(), "environmentTexturing": NSNull()]
    if let world = configuration as? ARWorldTrackingConfiguration {
      value["planeDetection"] = world.planeDetection.rawValue
      value["sceneReconstruction"] = world.sceneReconstruction.rawValue
      value["environmentTexturing"] = world.environmentTexturing.rawValue
    }
    return value
  }

  private static func planeClassification(_ classification: ARPlaneAnchor.Classification) -> String {
    switch classification {
    case .none: return "none"
    case .wall: return "wall"
    case .floor: return "floor"
    case .ceiling: return "ceiling"
    case .table: return "table"
    case .seat: return "seat"
    case .window: return "window"
    case .door: return "door"
    @unknown default: return "unknown"
    }
  }

  /// Which attribute chips a label shows (§10).
  private static func attributeKinds(for label: String) -> Set<String> {
    switch label {
    case "facadeCorner": return ["side", "cladding"]
    case "floorLine": return ["side", "target"]
    case "roofEdge", "sharedDoor": return ["side"]
    default: return []
    }
  }

  private var runId: String { runName.map { String($0.dropFirst(4).dropLast(5)) } ?? "run" }

  @objc private func exteriorTapped() {
    guard phase == .between else { return }
    startExterior()
  }

  /// "Dış" (or the run start): preconditions, a segment record, the hold-still prompt, then the probe's own run.
  private func startExterior() {
    let isRunStart = phase == .ready
    guard isRunStart || phase == .between else { return }
    let t = CACurrentMediaTime() - runStart
    let session = captureView.captureSession.arSession
    let alignment = session.configuration.map { Self.alignmentName($0.worldAlignment) }
    let check = probeExteriorPreconditions(alignment: alignment, isRunStart: isRunStart, battery: batteryLevel(),
                                           thermal: Self.thermalName())
    var segment = ProbeExteriorSegment(index: segments.count, startedAt: t, afterRooms: document.rooms.count)
    segment.batteryStart = battery()
    if let refused = check.refused {
      segment.refused = refused; segment.endedAt = t; segment.endedBy = "refused"; segment.batteryEnd = segment.batteryStart
      segments.append(segment)
      persist()
      if isRunStart { complete(.failure("REFUSED_" + refused.uppercased())); return }
      status(["worldAlignment": "exteriorRefusedAlignment", "battery": "exteriorRefusedBattery"][refused] ?? "exteriorRefusedThermal")
      updateControls()
      return
    }
    segments.append(segment)
    openSegment = segment.index
    phase = .exterior
    exteriorReady = false
    entryFrameSeen = false
    exteriorNote = nil
    exteriorLabel = "checkpoint"
    startNewGroup()
    livePlanes = []; planeSlots = [:]; ignoredPlaneKeys = []
    exteriorGeneration += 1
    let generation = exteriorGeneration
    status("exteriorHoldStill")
    updateControls()
    persist()
    // §5.3: the prompt shows before the run so the preRun/postRun pair is read while the phone is held still.
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
      MainActor.assumeIsolated { self?.runExterior(generation: generation) }
    }
  }

  /// §4.3: copy the session configuration when it is world tracking (else a fresh gravity one), turn on plane
  /// detection, turn off reconstruction and texturing, and run without reset options.
  private func runExterior(generation: Int) {
    guard phase == .exterior, generation == exteriorGeneration, let index = openSegment else { return }
    let session = captureView.captureSession.arSession
    let before = readCamera()
    segments[index].entry["preRun"] = poseJSON(before)
    let current = session.configuration
    let configuration: ARWorldTrackingConfiguration
    if let copy = current?.copy() as? ARWorldTrackingConfiguration {
      configuration = copy
      segments[index].configSource = "copy"
    } else {
      configuration = ARWorldTrackingConfiguration()
      configuration.worldAlignment = .gravity
      configuration.frameSemantics = []
      segments[index].configSource = "fresh"
    }
    segments[index].original = Self.configurationJSON(current)
    configuration.planeDetection = [.horizontal, .vertical]
    configuration.sceneReconstruction = []
    configuration.environmentTexturing = .none
    segments[index].applied = Self.configurationJSON(configuration)
    let runUptime = ProcessInfo.processInfo.systemUptime
    session.run(configuration, options: [])
    if exteriorOptions.overlay { attachOverlay(index) }
    pollEntry(generation: generation, runUptime: runUptime, lastBefore: before?.timestamp, attempt: 0)
  }

  /// §5.3 entry: taps stay blocked until a normal-tracking frame later than the run arrives (10 Hz, up to 10 s).
  private func pollEntry(generation: Int, runUptime: Double, lastBefore: Double?, attempt: Int) {
    guard phase == .exterior, generation == exteriorGeneration, let index = openSegment else { return }
    let read = readCamera()
    let elapsed = ProcessInfo.processInfo.systemUptime - runUptime
    if let read, read.timestamp > runUptime, !entryFrameSeen {
      entryFrameSeen = true
      segments[index].entry["entryGapMs"] = lastBefore.map { probeNumber((read.timestamp - $0) * 1000) } ?? NSNull()
      if segments[index].entry["framesAdvancingAfterRun"] is NSNull {
        segments[index].entry["framesAdvancingAfterRun"] = read.timestamp - runUptime <= 2
      }
    }
    if elapsed > 2, segments[index].entry["framesAdvancingAfterRun"] is NSNull {
      segments[index].entry["framesAdvancingAfterRun"] = false
    }
    if let read, read.normal, read.timestamp > runUptime {
      segments[index].entry["postRun"] = poseJSON(read)
      segments[index].entry["trackingAfterRunMs"] = probeNumber((read.timestamp - runUptime) * 1000)
      exteriorEntered()
      return
    }
    guard attempt < 100 else {
      segments[index].entry["postRun"] = poseJSON(read, stale: true)
      exteriorEntered()
      return
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
      MainActor.assumeIsolated {
        self?.pollEntry(generation: generation, runUptime: runUptime, lastBefore: lastBefore, attempt: attempt + 1)
      }
    }
  }

  private func exteriorEntered() {
    exteriorReady = true
    exteriorNote = nil
    exteriorStatus()
    updateControls()
    persist()
  }

  /// §5.3 overlay (dev toggle): an ARSCNView on the same session, empty scene, no delegate. The session delegate
  /// identity is compared before and after; a change removes the overlay at once.
  private func attachOverlay(_ index: Int) {
    let session = captureView.captureSession.arSession
    let before = session.delegate.map { ObjectIdentifier($0) }
    let overlay = ARSCNView(frame: captureView.frame)
    overlay.scene = SCNScene()
    overlay.isUserInteractionEnabled = false
    overlay.isAccessibilityElement = false
    overlay.translatesAutoresizingMaskIntoConstraints = false
    view.insertSubview(overlay, aboveSubview: captureView)
    NSLayoutConstraint.activate([overlay.leadingAnchor.constraint(equalTo: captureView.leadingAnchor),
      overlay.trailingAnchor.constraint(equalTo: captureView.trailingAnchor),
      overlay.topAnchor.constraint(equalTo: captureView.topAnchor),
      overlay.bottomAnchor.constraint(equalTo: captureView.bottomAnchor)])
    overlay.session = session
    let unchanged = session.delegate.map { ObjectIdentifier($0) } == before
    segments[index].delegateUnchanged = unchanged
    if unchanged {
      overlayView = overlay
      overlayDelegateBefore = before
      segments[index].previewMode = "overlay"
    } else {
      overlay.session = ARSession()
      overlay.removeFromSuperview()
      segments[index].previewMode = "overlayRefused"
      // Orchestrator ruling: the delegate is never set back by the probe; a changed delegate ends the run.
      DispatchQueue.main.async { [weak self] in
        MainActor.assumeIsolated { self?.requestEnd("overlayRefused") }
      }
    }
  }

  /// Detach before the segment completes (so before any next captureSession.run): a fresh un-run session, remove
  /// the view, compare the delegate identity again; the next room checks that frames advance.
  private func detachOverlay(_ index: Int) {
    guard let overlay = overlayView else { return }
    let session = captureView.captureSession.arSession
    overlay.session = ARSession()
    overlay.removeFromSuperview()
    overlayView = nil
    if session.delegate.map({ ObjectIdentifier($0) }) != overlayDelegateBefore { segments[index].delegateUnchanged = false }
    overlayDelegateBefore = nil
    overlayCheckSegment = index
  }

  /// §6.4, 1 Hz in a segment: latest values of ARPlaneAnchors only (no boundary), read inside the pool.
  private func pollPlanes(t: Double) {
    autoreleasepool {
      guard let anchors = captureView.captureSession?.arSession.currentFrame?.anchors else { return }
      for anchor in anchors {
        guard let plane = anchor as? ARPlaneAnchor else { continue }
        let m = plane.transform
        let c = m * SIMD4<Float>(plane.center, 1), n = m.columns.1
        let center = ProbeVector(Double(c.x), Double(c.y), Double(c.z))
        let normal = ProbeVector(Double(n.x), Double(n.y), Double(n.z))
        guard probeIsFinite(center) else { continue }
        let extent = [Double(plane.planeExtent.width), Double(plane.planeExtent.height)]
        let alignment = plane.alignment == .vertical ? "vertical" : "horizontal"
        let classification = Self.planeClassification(plane.classification)
        let key = plane.identifier.uuidString
        if let slot = planeSlots[key] {
          livePlanes[slot].update(alignment: alignment, classification: classification, center: center, normal: normal,
                                  extent: extent, t: t)
        } else if livePlanes.count < 2000 {
          planeSlots[key] = livePlanes.count
          livePlanes.append(ProbeExteriorPlane(index: livePlanes.count, alignment: alignment, classification: classification,
                                               center: center, normal: normal, extent: extent, t: t))
        } else {
          ignoredPlaneKeys.insert(key)
        }
      }
    }
  }

  private func startNewGroup() {
    let used = segments.contains { $0.taps.contains { $0.group == exteriorGroup && $0.repeatOf == nil } }
    if exteriorGroup == 0 || used { exteriorGroup += 1 }
    groupAttributes = [:]
  }

  private func selectExteriorLabel(_ key: String) {
    guard phase == .exterior, key != exteriorLabel else { return }
    exteriorLabel = key
    startNewGroup()
    exteriorNote = nil
    if exteriorReady { exteriorStatus() }
    updateControls()
  }

  private func selectExteriorAttribute(_ key: String) {
    guard phase == .exterior else { return }
    let kind = String(key.prefix { $0 != "." }), value = String(key.dropFirst(kind.count + 1))
    guard Self.attributeKinds(for: exteriorLabel).contains(kind) else { return }
    groupAttributes[kind] = groupAttributes[kind] == value ? nil : value
    updateControls()
  }

  private func selectPreview(_ live: Bool) {
    guard phase == .exterior, let index = openSegment else { return }
    segments[index].previewLive = live
    if !exteriorOptions.overlay { segments[index].previewMode = live ? "captureView" : "captureViewDark" }
    updateControls()
    persistSoon()
  }

  @objc private func exteriorNewGroup() {
    guard phase == .exterior else { return }
    startNewGroup()
    exteriorNote = nil
    if exteriorReady { exteriorStatus() }
    updateControls()
  }

  @objc private func exteriorAdd() { addExteriorTap(repeat: false) }

  @objc private func exteriorAddRepeat(_ recognizer: UILongPressGestureRecognizer) {
    guard recognizer.state == .began else { return }
    addExteriorTap(repeat: true)
  }

  /// §6.3: one crosshair (image centre) tap. Near labels take the first raycast hit within 6 m and get a named anchor;
  /// far labels keep the ray plus diagnostic raycasts. A repeat refers to the label's first tap in the run.
  private func addExteriorTap(repeat isRepeat: Bool) {
    guard phase == .exterior, let index = openSegment else { return }
    guard exteriorReady else { note("exteriorHoldStill"); return }
    let session = captureView.captureSession.arSession
    let size = captureView.bounds.size
    let orientation = view.window?.windowScene?.interfaceOrientation ?? .portrait
    let metadata = autoreleasepool { RoomFrameTap.metadata(session: session, viewport: size, orientation: orientation) }
    guard let metadata, case .normal = metadata.trackingState else { note("exteriorNotNormal"); return }
    let ray = placementRay(screenPoint: CGPoint(x: size.width / 2, y: size.height / 2), viewSize: size, frame: metadata)
    let origin = ProbeVector(Double(ray.origin.x), Double(ray.origin.y), Double(ray.origin.z))
    let direction = ProbeVector(Double(ray.direction.x), Double(ray.direction.y), Double(ray.direction.z))
    guard probeIsFinite(origin), let unit = probeNormalized(direction) else { note("exteriorMiss"); return }
    let label = exteriorLabel
    let far = Self.exteriorFarLabels.contains(label)
    // §7.1 optional far-aim L: a third non-repeat baseline tap in the group is exempt from the 6 m cap.
    let farAim = label == "baseline" && !isRepeat
      && segments.flatMap(\.taps).filter { $0.label == "baseline" && $0.group == exteriorGroup && $0.repeatOf == nil }.count >= 2
    func cast(_ target: ARRaycastQuery.Target, _ alignment: ARRaycastQuery.TargetAlignment, _ method: String) -> ProbeExteriorHit? {
      autoreleasepool { () -> ProbeExteriorHit? in
        let query = ARRaycastQuery(origin: ray.origin, direction: ray.direction, allowing: target, alignment: alignment)
        guard let result = session.raycast(query).first else { return nil }
        let p = result.worldTransform.columns.3
        let point = ProbeVector(Double(p.x), Double(p.y), Double(p.z))
        return probeIsFinite(point) ? ProbeExteriorHit(method: method, point: point, distance: probeLength(point - origin)) : nil
      }
    }
    let queries: [(ARRaycastQuery.Target, ARRaycastQuery.TargetAlignment, String)] = far
      ? [(.existingPlaneInfinite, .vertical, "existingPlaneInfiniteVertical"), (.estimatedPlane, .any, "estimatedPlane")]
      : [(.existingPlaneGeometry, .any, "existingPlaneGeometry"), (.estimatedPlane, .any, "estimatedPlane")]
    let hits = queries.compactMap { cast($0.0, $0.1, $0.2) }
    var point: ProbeVector?
    if farAim {
      point = hits.first?.point // the ray is kept either way; the hit distance is in `hits`
    } else if !far {
      guard let first = hits.first else { note("exteriorMiss"); return }
      guard first.distance <= 6 else { note("exteriorTooFar"); return }
      point = first.point
    }
    let original = isRepeat ? probeExteriorRepeatOriginal(label: label, point: point, taps: segments.flatMap(\.taps)) : nil
    tapCounter += 1
    let id = tapCounter
    var anchorName: String?
    if let point {
      // Lives in the session, not the probe; found again by name at segment end (§2).
      let name = "p3c-\(runId)-\(id)"
      var transform = matrix_identity_float4x4
      transform.columns.3 = SIMD4<Float>(Float(point.x), Float(point.y), Float(point.z), 1)
      session.add(anchor: ARAnchor(name: name, transform: transform))
      anchorNames.insert(name)
      anchorName = name
    }
    let c = metadata.cameraTransform
    let camera = ProbePose(matrix: [c.columns.0, c.columns.1, c.columns.2, c.columns.3].flatMap {
      [Double($0.x), Double($0.y), Double($0.z), Double($0.w)]
    })
    let tap = ProbeExteriorTap(id: id, label: label, group: original?.group ?? exteriorGroup,
      side: original == nil ? groupAttributes["side"] : original?.side,
      target: original == nil ? groupAttributes["target"] : original?.target,
      cladding: original == nil ? groupAttributes["cladding"] : original?.cladding,
      t: CACurrentMediaTime() - runStart, ext: index, tracking: "normal", rayOrigin: origin, rayDirection: unit,
      hits: hits, point: point, camera: camera?.position ?? origin, cameraYawDegrees: camera?.yawDegrees ?? 0,
      repeatOf: original?.id, anchorName: anchorName)
    segments[index].taps.append(tap)
    if far {
      let rays = segments.flatMap(\.taps).filter { $0.group == tap.group && $0.label == label && $0.repeatOf == nil }.count
      note(tap.target == "underside" ? "exteriorRayPoint" : "exteriorRayLine", ["n": String(rays)])
    } else {
      exteriorNote = nil
      exteriorStatus()
    }
    UIImpactFeedbackGenerator(style: .light).impactOccurred()
    updateControls()
    persistSoon()
  }

  @objc private func exteriorUndo() {
    guard phase == .exterior, let index = openSegment, let tap = segments[index].taps.popLast() else { return }
    if let name = tap.anchorName { _ = removeProbeAnchors(only: [name]) }
    exteriorNote = nil
    exteriorStatus()
    updateControls()
    persistSoon()
  }

  @objc private func exteriorFinish() {
    guard phase == .exterior, exteriorReady else { return }
    finishExterior(endedBy: "finishExterior")
  }

  /// Looks the probe's anchors up by name in the current frame and removes them (inside the pool). Returns how many
  /// were still present; the names are forgotten.
  private func removeProbeAnchors(only: Set<String>? = nil) -> Int {
    let wanted = only ?? anchorNames
    anchorNames.subtract(wanted)
    guard !wanted.isEmpty else { return 0 }
    let session = captureView.captureSession.arSession
    return autoreleasepool { () -> Int in
      let present = (session.currentFrame?.anchors ?? []).filter { $0.name.map(wanted.contains) ?? false }
      for anchor in present { session.remove(anchor: anchor) }
      return present.count
    }
  }

  /// "Dışı bitir" (or an end request inside a segment): anchor positions read by name and removed, far planes
  /// dropped, the overlay detached, the segment persisted at once, back to between rooms.
  private func finishExterior(endedBy reason: String) {
    guard let index = openSegment else { return }
    exteriorGeneration += 1
    let session = captureView.captureSession.arSession
    let names = anchorNames
    let positions = autoreleasepool { () -> [String: ProbeVector] in
      var found: [String: ProbeVector] = [:]
      for anchor in session.currentFrame?.anchors ?? [] {
        guard let name = anchor.name, names.contains(name) else { continue }
        let p = anchor.transform.columns.3
        found[name] = ProbeVector(Double(p.x), Double(p.y), Double(p.z))
        session.remove(anchor: anchor)
      }
      return found
    }
    for i in segments[index].taps.indices {
      if let name = segments[index].taps[i].anchorName { segments[index].taps[i].anchorPoint = positions[name] }
    }
    let facade = segments[index].taps.filter { $0.label == "facadeCorner" }.compactMap { $0.anchorPoint ?? $0.point }
    let kept = probeExteriorKeptPlanes(livePlanes, facadeTaps: facade)
    segments[index].planes = kept.kept
    segments[index].droppedFar = kept.droppedFar
    segments[index].droppedPlanes = kept.droppedPlanes + ignoredPlaneKeys.count
    livePlanes = []; planeSlots = [:]; ignoredPlaneKeys = []
    detachOverlay(index)
    segments[index].endedAt = CACurrentMediaTime() - runStart
    segments[index].endedBy = reason
    segments[index].batteryEnd = battery()
    persist()
    openSegment = nil
    exteriorReady = false
    exteriorNote = nil
    afterExteriorPending = true
    phase = .between
    let segment = segments[index]
    let path = probePathLength(samples: segment.path).lengthM
    let back = probeStartReturn(taps: segment.taps.filter { $0.label == "checkpoint" }.compactMap(\.point))
    status("exteriorEnded", ["k": String(index + 1), "n": String(segment.taps.count), "m": String(format: "%.1f", path),
                             "cm": back.map { String(Int($0.rounded())) } ?? "—"])
    updateControls()
  }

  /// The segment status line (§5.2), plus the last tap message on a second line.
  private func exteriorStatus() {
    guard let index = openSegment else { return }
    let groupTaps = segments.flatMap(\.taps).filter { $0.group == exteriorGroup && $0.repeatOf == nil }
    let points = groupTaps.compactMap(\.point)
    let last = points.count >= 2 ? String(Int((probeHorizontalDistance(points[points.count - 2], points[points.count - 1]) * 100).rounded())) : "—"
    let path = probePathLength(samples: segments[index].path).lengthM
    var text = labels["exteriorStatus"] ?? "exteriorStatus"
    for (name, value) in ["label": labels["exterior.label." + exteriorLabel] ?? exteriorLabel, "g": String(exteriorGroup),
                          "n": String(groupTaps.count), "cm": last, "m": String(format: "%.1f", path), "tracking": lastTracking] {
      text = text.replacingOccurrences(of: "{" + name + "}", with: value)
    }
    if let exteriorNote { text += "\n" + exteriorNote }
    statusLabel.text = text
  }

  private func note(_ key: String, _ values: [String: String] = [:]) {
    var text = labels[key] ?? key
    for (name, value) in values { text = text.replacingOccurrences(of: "{" + name + "}", with: value) }
    exteriorNote = text
    if exteriorReady { exteriorStatus() } else { statusLabel.text = text }
    UIAccessibility.post(notification: .announcement, argument: text)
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
    case .exterior:
      // §5.2: close the segment (anchors removed, persisted), then end as from between rooms.
      finishExterior(endedBy: reason)
      performEnd(reason)
    case .finishing, .ended, .scaling, .closed: break
    }
  }

  private func performEnd(_ reason: String) {
    guard phase != .finishing, phase != .ended, phase != .closed else { return }
    if phase == .scanning || phase == .stopping {
      // The in-progress room was never built; record it so room indices match the sampler.
      if scanEndedAt == nil { scanEndedAt = CACurrentMediaTime() }
      if phase == .scanning {
        let live = liveWalls.freeze()
        frame.liveWalls = live.walls; frame.liveUpdates = live.updates
      }
      stopDetectorTap(statsFor: document.rooms.count)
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

    endDetector()

    let inputs = built.filter { $0.rescanOf == nil && $0.room != nil }
    let rescans = built.filter { $0.rescanOf == 0 && $0.room != nil }
    structureInputs = inputs.map(\.index)
    // §4.2 run level first, then the residuals that depend on it (§5).
    let diagnosis = probeFrameDiagnosis(inputs.compactMap { frameVerdicts[$0.index] })
    document.frameDiagnosis = diagnosis
    sharedFrame = diagnosis["sharedFrame"] as? Bool == true
    let preMerge = matchProbeDoors(inputs.flatMap { Self.doors($0.room!, room: $0.index) })
    document.doorResidualsPreMerge = probeTagResiduals(preMerge, frame: sharedFrame ? "world" : "perRoom", excluded: !sharedFrame)
    if let original = built.first(where: { $0.index == 0 && $0.room != nil }) {
      // §6.1: repeatability (frame-free), hidden-transform drift, and the shared-frame fit only when it means something.
      document.loopClosure = rescans.map { rescan -> [String: Any] in
        var worldFit: [String: Any] = ["frame": "perRoom", "excluded": true]
        if sharedFrame {
          worldFit = probeLoopClosure(original: original.walls, rescan: rescan.walls).json
          worldFit["frame"] = "world"
        }
        return ["room": rescan.index,
                "shapeFit": probeShapeFit(reference: original.walls, moving: rescan.walls)?.json ?? NSNull(),
                "hiddenFit": probeHiddenFit(original: original.walls, originalTransforms: original.hidden,
                                            rescan: rescan.walls, rescanTransforms: rescan.hidden) ?? NSNull(),
                "worldFit": worldFit]
      }
    }
    let rooms = inputs.map { $0.room! }
    let rescanRooms = inputs.first?.index == 0 ? rescans.map { $0.room! } : []
    persist()
    guard !rooms.isEmpty else {
      document.structure = ["ok": false, "error": "noRooms", "inputRooms": [Int]()]
      finishEnd(task)
      return
    }
    Task.detached(priority: .userInitiated) { [weak self] in
      func build(_ input: [CapturedRoom]) async -> MultiRoomBuild<CapturedStructure> {
        let started = CACurrentMediaTime()
        do {
          let structure = try await StructureBuilder(options: [.beautifyObjects]).capturedStructure(from: input)
          return .success(structure, seconds: CACurrentMediaTime() - started)
        } catch {
          return .failure(Self.errorName(error), seconds: CACurrentMediaTime() - started)
        }
      }
      let result = await build(rooms)
      // The primary structure and residuals are written before the diagnostic run starts.
      let proceed = await MainActor.run { [weak self] () -> Bool in
        guard let self, self.phase == .finishing else { task.end(); return false }
        self.structureBuilt(result, inputs: inputs)
        self.persist()
        return true
      }
      guard proceed else { return }
      // §6.1 item 2: a separate diagnostic run with the rescans appended; never replaces the primary structure.
      let diagnostic: MultiRoomBuild<CapturedStructure>? = rescanRooms.isEmpty ? nil : await build(rooms + rescanRooms)
      await MainActor.run { [weak self] in
        guard let self, self.phase == .finishing else { task.end(); return }
        if let diagnostic { self.diagnosticBuilt(diagnostic, inputs: inputs, rescans: rescans) }
        self.finishEnd(task)
      }
    }
  }

  private func diagnosticBuilt(_ result: MultiRoomBuild<CapturedStructure>, inputs: [MultiRoomProbeRoom],
                               rescans: [MultiRoomProbeRoom]) {
    switch result {
    case .failure(let code, let seconds):
      // invalidRoomLocation or a merge is an expected outcome for a full-overlap rescan, not an error to chase.
      document.structureFit = ["ok": false, "error": code, "seconds": probeNumber(seconds, scale: 100),
                               "expectedOutcome": code == "invalidRoomLocation"]
    case .success(let structure, let seconds):
      let walls = inputs.map(\.walls) + rescans.map(\.walls)
      let placed = structure.rooms.map(placementWalls)
      document.structureFit = ["ok": true, "seconds": probeNumber(seconds, scale: 100), "rooms": structure.rooms.count,
        "rescans": rescans.enumerated().map { offset, rescan -> [String: Any] in
          var value = probeStructureLoopClosure(inputs: walls, structure: placed, original: 0, rescan: inputs.count + offset)
          value["room"] = rescan.index
          return value
        }]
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
      let movement = probeMergeMovement(inputs: inputs.map(\.walls), structure: structure.rooms.map(placementWalls))
      // §5: the primary door metric. StructureBuilder may share one door element between rooms; skip those pairs.
      document.doorResiduals = probeTagResiduals(
        matchProbeDoors(structure.rooms.enumerated().flatMap { Self.doors($0.element, room: $0.offset) },
                        skipSharedIdentifiers: true), frame: "structure")
      // With per-room frames the translation is the room's placement, not a drift correction.
      document.mergeMovement = ["frame": sharedFrame ? "world" : "perRoom", "rooms": movement.map { item -> [String: Any] in
        var row = item.json
        row["room"] = inputs[item.input].index
        return row
      }]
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

  // MARK: - Detector (P3-1b §7; numbers only, never detections)

  /// Stops the tap and requests this room's detector numbers once; the result lands in the room's metrics by
  /// whichever arrives later, the stats or appendRoom.
  private func stopDetectorTap(statsFor index: Int) {
    guard let detector else { return }
    frameTap.stop()
    guard !detectorStatsRequested.contains(index) else { return }
    detectorStatsRequested.insert(index)
    let rate = frameTap.effectiveRate
    let owner = MultiRoomWeakHost(self)
    frameTap.whenIdle {
      detector.roomStats { row in
        DispatchQueue.main.async {
          MainActor.assumeIsolated { owner.host?.detectorStatsArrived(index: index, row: row, rate: rate) }
        }
      }
    }
  }

  private func detectorStatsArrived(index: Int, row: [String: Any], rate: Double) {
    guard phase != .closed else { return }
    var value = row
    for key in ["status", "modelLoadMs", "computeUnits"] { detectorInfo[key] = value.removeValue(forKey: key) }
    value["effectiveRate"] = probeNumber(rate, scale: 100)
    if index < document.rooms.count, var metrics = document.rooms[index]["metrics"] as? [String: Any] {
      metrics["detector"] = value
      document.rooms[index]["metrics"] = metrics
      persist()
    } else {
      pendingDetectorStats[index] = value
    }
  }

  /// End of the run: no more frames, a final numbers-only read for the session summary, then stop (2 s fallback).
  private func endDetector() {
    guard let detector else { return }
    frameTap.stop()
    detector.finishSampling()
    // Fallback: no final read within 2 s; write what detectorInfo already holds, then stop.
    let fallback = DispatchWorkItem { [weak self] in
      MainActor.assumeIsolated {
        guard let self, self.phase != .closed else { return }
        self.writeDetectorSummary()
        self.stopDetector()
      }
    }
    detectorStopFallback = fallback
    DispatchQueue.main.asyncAfter(deadline: .now() + 2, execute: fallback)
    let owner = MultiRoomWeakHost(self)
    frameTap.whenIdle {
      detector.roomStats { row in
        DispatchQueue.main.async {
          MainActor.assumeIsolated {
            guard let self = owner.host, self.phase != .closed else { return }
            for key in ["status", "modelLoadMs", "computeUnits"] { self.detectorInfo[key] = row[key] ?? NSNull() }
            self.writeDetectorSummary()
            self.stopDetector()
          }
        }
      }
    }
  }

  private func stopDetector() {
    detectorStopFallback?.cancel(); detectorStopFallback = nil
    detector?.stop()
  }

  private func writeDetectorSummary() {
    guard detector != nil else { return }
    var value: [String: Any] = ["mode": detectorMode.rawValue]
    for key in ["status", "modelLoadMs", "computeUnits"] { value[key] = detectorInfo[key] ?? NSNull() }
    document.detector = value
    persist()
  }

  private func detectorDelivered(frames: Int, p95: Double?, count: Int, status code: String?) {
    guard phase == .scanning else { return }
    if let code {
      detectorLabel.text = code
      detectorInfo["status"] = code
      return
    }
    detectorLabel.text = (labels["detectorStatus"] ?? "{n} · {ms} ms · {k}")
      .replacingOccurrences(of: "{n}", with: String(frames))
      .replacingOccurrences(of: "{ms}", with: p95.map { String(Int($0.rounded())) } ?? "—")
      .replacingOccurrences(of: "{k}", with: String(count))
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
    if let index = openSegment {
      // Interrupted inside a segment: close its record (numbers already held); the session is torn down below.
      exteriorGeneration += 1
      detachOverlay(index)
      segments[index].endedAt = CACurrentMediaTime() - runStart
      segments[index].endedBy = "interrupted"
      segments[index].batteryEnd = battery()
      openSegment = nil
    }
    persistWork?.cancel(); persistWork = nil
    afterExteriorWork?.cancel(); afterExteriorWork = nil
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
    frameTap.stop()
    detectorStopFallback?.cancel(); detectorStopFallback = nil
    detector?.stop(); detector = nil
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

  private var detectorMode: RoomDetectorMode = .off
  private var detectorClasses: [RoomDetectorClass]?
  private var exteriorOptions = MultiRoomProbeExteriorOptions()

  func start(labels: [String: String], presentFallback: Bool, detectorMode: RoomDetectorMode = .off,
             detectorClasses: [RoomDetectorClass]? = nil, exteriorOptions: MultiRoomProbeExteriorOptions = .init(),
             completion: @escaping (MultiRoomProbeOutcome) -> Void) {
    self.detectorMode = detectorMode
    self.detectorClasses = detectorClasses
    self.exteriorOptions = exteriorOptions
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
      let host = MultiRoomProbeHost(labels: labels, presentFallback: presentFallback, detectorMode: self.detectorMode,
                                    detectorClasses: self.detectorClasses, exteriorOptions: self.exteriorOptions) { [weak self] outcome in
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
