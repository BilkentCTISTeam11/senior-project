import ARKit
import AVFoundation
import QuartzCore
import RoomPlan
import SceneKit
import UIKit

// P3-2b home scanner (docs/tasks/mobile/P3-2-multi-room-capture.md §2.2, §2.3, §3.1). Production code, derived
// from the DEBUG multi-room probe host without its metrics. One RoomCaptureView with an injected ARSession for the
// whole home; RoomCaptureView's own processing never runs (shouldPresent is false); each room is built once by
// RoomBuilder in a detached task and written at once to HomeCaptureStore. StructureBuilder runs after each room
// from room 2 on, and its result is gauged into the fixed home frame (HomeCaptureMath.swift) before layout.json
// is written. CON-12: geometry JSON only. No image, depth, ARFrame, mesh, USDZ, texture, CapturedRoomData
// archive, CapturedRoom/CapturedStructure encoding or ARWorldMap is stored or sent. CapturedRoom values stay in
// memory for StructureBuilder only and are released at teardown (and are handed to the detector pipeline below only
// as the built room of a commit). The ARSession delegate is never set.
// P3-2k: after the end work, an in-memory SceneKit preview draws the merged rooms as flat-coloured boxes from plain
// numbers (HomeCapturePreviewPanel); it is never saved, exported or rendered to an image.
// M9-2 (docs/tasks/mobile/M9-2-home-capture-detector-spec.md rev 5): for accounts where the detector runs (flagged, ROOM_DETECTOR and the current
// DETECTOR and OBJECT_PHOTOS consents, the test-account exception; JS decides and passes the detector options), each room gets a fresh detector pipeline
// (RoomCapturePipeline.swift): per-room frame sampling, live boxes, manual "Eşya ekle" marks and a snapshot joined before saveRoom (3 s cap). This file names
// only `HomeRoomPipeline`, `HomeRoomPipelineOptions`, `HomeRoomLiveRouter` and `homeRoomPipeline(`; without options the host behaves exactly as before. The room
// file gains one optional top-level field `marks` (keys, room-frame positions, sizes, view directions, cluster ids; no camera poses). The full detector block
// (with camera poses) goes to a RoomScanStore raw scan under its own retention, never into the session folder. Layout, datumY and the session id are untouched.

enum HomeCaptureOutcome {
  case finished([String: Any])
  case failure(String)
}

/// A built room kept in memory for StructureBuilder; only its whitelisted JSON goes to disk.
private struct HomeCaptureRoom {
  let index: Int
  var room: CapturedRoom?
  let walls: [RoomWallSnapshot]
  let floorY: Double
  /// P3-2k: the room's surfaces as plain numbers for the merged preview (memory only).
  let preview: HomeCapturePreviewRoom
  var chip: String?
  var removed = false
  var final = false
}

private final class HomeCaptureBackgroundTask {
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
  /// A wrapper released without `end()` (a join closure that never ran) must not leave the system task running until it expires: end it on the main thread.
  deinit {
    let remaining = id
    guard remaining != .invalid else { return }
    DispatchQueue.main.async { MainActor.assumeIsolated { UIApplication.shared.endBackgroundTask(remaining) } }
  }
}

/// Sendable result of a detached build.
private enum HomeCaptureBuild<T: Sendable>: Sendable {
  case success(T)
  case failure(String)
}

/// StructureBuilder output reduced to numbers off the main actor.
private struct HomeCaptureStructureRun: Sendable {
  let walls: [[RoomWallSnapshot]]
  let stories: [Int]
}

private func homeCapturePreviewDouble(_ m: simd_float4x4) -> simd_double4x4 {
  simd_double4x4(columns: (SIMD4<Double>(m.columns.0), SIMD4<Double>(m.columns.1), SIMD4<Double>(m.columns.2),
                           SIMD4<Double>(m.columns.3)))
}

/// P3-2k: a built room reduced to plain numbers for the preview box model (HomeCaptureMath.swift): each surface's
/// and object's transform and dimensions, and the largest floor's polygon, all in the room's own frame.
private func homeCapturePreviewInput(_ room: CapturedRoom, index: Int, floorY: Double) -> HomeCapturePreviewRoom {
  var surfaces: [HomeCapturePreviewSurface] = []
  let groups: [(HomeCapturePreviewKind, [CapturedRoom.Surface])] = [
    (.wall, room.walls), (.door, room.doors), (.window, room.windows), (.opening, room.openings),
  ]
  for (kind, items) in groups {
    for item in items {
      surfaces.append(HomeCapturePreviewSurface(kind: kind, transform: homeCapturePreviewDouble(item.transform),
                                                size: SIMD3<Double>(item.dimensions)))
    }
  }
  for object in room.objects {
    surfaces.append(HomeCapturePreviewSurface(kind: .object, transform: homeCapturePreviewDouble(object.transform),
                                              size: SIMD3<Double>(object.dimensions)))
  }
  var polygon: [SIMD3<Double>] = []
  if let floor = room.floors.max(by: { $0.dimensions.x * $0.dimensions.z < $1.dimensions.x * $1.dimensions.z }) {
    polygon = floor.polygonCorners.map {
      let p = floor.transform * simd_float4($0, 1)
      return SIMD3<Double>(Double(p.x), Double(p.y), Double(p.z))
    }
  }
  return HomeCapturePreviewRoom(index: index, floorY: floorY, surfaces: surfaces, floorPolygon: polygon)
}

@MainActor
final class HomeCaptureHost: UIViewController, RoomCaptureViewDelegate, RoomCaptureSessionDelegate {
  /// P3-2k: after "Evi bitir" (or a tracking failure) the merged preview shows until "Devam"; with false the host
  /// completes right after the end work, as before P3-2k.
  private static let previewEnabled = true
  private var machine = HomeCapturePhaseMachine()
  private let labels: [String: String]
  let ownerKey: String
  /// session.json's startedAt; nil until the session exists.
  private(set) var sessionStartedAt: Date?
  private let sessionId: String
  private let homeName: String
  private let store: HomeCaptureStore
  private var completion: ((HomeCaptureOutcome) -> Void)?
  private let onEvent: (String, [String: Any]) -> Void
  private let arSession = ARSession()
  private let captureView: RoomCaptureView
  /// M9-2: the per-room detector pipeline (nil without detector options). The `@MainActor` existential is never stored `nonisolated`; the router, which is
  /// `Sendable`, is the only thing the nonisolated `didUpdate` touches.
  private var pipeline: HomeRoomPipeline?
  private let hasPipeline: Bool
  private nonisolated let liveRouter: HomeRoomLiveRouter?
  private var captureRunning = false
  private var sessionCreated = false

  private var rooms: [HomeCaptureRoom] = []
  private var layout = HomeCaptureLayout()
  private var selectedChip: String?
  private var chipTouched = false
  private var pendingStoryHint: Int?
  private var scanStartedAt: Double?
  private var gateWork: DispatchWorkItem?
  private var stopWatchdog: DispatchWorkItem?
  private var structureRunning = false
  private var structureDirty = false
  /// Live room indices the last completed StructureBuilder run saw.
  private var structureInputs: [Int] = []
  private var finalRunsLeft = 2
  private var finishWatchdog: DispatchWorkItem?
  private var endReason: String?
  private var trackingTimer: Timer?
  private var notAvailableSince: Double?
  private var thermalObserver: NSObjectProtocol?
  private var thermalWarned = false
  private var roomsWarned = false
  private var buildTask: HomeCaptureBackgroundTask?
  private var structureTask: HomeCaptureBackgroundTask?
  private var endTask: HomeCaptureBackgroundTask?
  private var sceneObserver: NSObjectProtocol?
  private let sceneActivation = RoomCaptureSceneActivation()
  private var previousIdleTimerDisabled: Bool?
  /// P3-2k R2: the latest merged-preview model, rebuilt on every layout change; memory only, released at teardown.
  private(set) var previewModel = HomeCapturePreviewModel.empty
  /// The preview opened: the end work is done and leaving it must not write the session end again (R5).
  private var previewShown = false
  /// P3-2k K3: the visible preview (SCNView, status and "Devam"); removed on background and at teardown (R7).
  private var previewPanel: HomeCapturePreviewPanel?
  private var previewDeactivateObserver: NSObjectProtocol?
  private var previewActivateObserver: NSObjectProtocol?
  /// The scanning controls, hidden while the preview shows.
  private var controlStacks: [UIView] = []

  private let statusLabel = UILabel()
  private let warningLabel = UILabel()
  private let finishHomeButton = UIButton(type: .system)
  private let finishRoomButton = UIButton(type: .system)
  private let nextRoomButton = UIButton(type: .system)
  private let changeFloorButton = UIButton(type: .system)
  private let removeLastButton = UIButton(type: .system)
  private var chipButtons: [String: UIButton] = [:]
  private let chips = UIStackView()
  private let markRow = UIStackView()

  init(labels: [String: String], ownerKey: String, sessionId: String, homeName: String, store: HomeCaptureStore,
       pipelineOptions: HomeRoomPipelineOptions? = nil,
       onEvent: @escaping (String, [String: Any]) -> Void, completion: @escaping (HomeCaptureOutcome) -> Void) {
    self.labels = labels
    self.ownerKey = ownerKey
    self.sessionId = sessionId
    self.homeName = homeName
    self.store = store
    self.onEvent = onEvent
    self.completion = completion
    let made = homeRoomPipeline(options: pipelineOptions, labels: labels, ownerKey: ownerKey, sessionId: sessionId)
    pipeline = made
    hasPipeline = made != nil
    liveRouter = made?.liveRouter
    captureView = RoomCaptureView(frame: .zero, arSession: arSession)
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) { return nil }
  override func encode(with coder: NSCoder) {}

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
    configure(changeFloorButton, labels["changeFloor"])
    configure(removeLastButton, labels["removeLastRoom"])
    finishHomeButton.addTarget(self, action: #selector(finishHome), for: .touchUpInside)
    finishRoomButton.addTarget(self, action: #selector(finishRoom), for: .touchUpInside)
    nextRoomButton.addTarget(self, action: #selector(nextRoom), for: .touchUpInside)
    changeFloorButton.addTarget(self, action: #selector(changeFloor), for: .touchUpInside)
    removeLastButton.addTarget(self, action: #selector(removeLastRoom), for: .touchUpInside)
    finishHomeButton.accessibilityIdentifier = "home-capture-finish-home"
    finishRoomButton.accessibilityIdentifier = "home-capture-finish-room"
    nextRoomButton.accessibilityIdentifier = "home-capture-next-room"

    let top = UIStackView(arrangedSubviews: [finishHomeButton, UIView()])
    top.spacing = 12
    chips.axis = .horizontal; chips.spacing = 8
    for chip in homeCaptureChips {
      let button = UIButton(type: .system)
      configure(button, labels["chip." + chip] ?? chip)
      button.layer.cornerRadius = 8; button.layer.borderWidth = 1
      button.layer.borderColor = UIColor.systemGray3.cgColor
      button.widthAnchor.constraint(greaterThanOrEqualToConstant: 72).isActive = true
      button.addAction(UIAction { [weak self] _ in self?.selectChip(chip) }, for: .touchUpInside)
      chipButtons[chip] = button
      chips.addArrangedSubview(button)
    }
    let chipScroll = UIScrollView()
    chipScroll.showsHorizontalScrollIndicator = false
    chips.translatesAutoresizingMaskIntoConstraints = false
    chipScroll.addSubview(chips)
    let actions = UIStackView(arrangedSubviews: [finishRoomButton, nextRoomButton, changeFloorButton, removeLastButton])
    actions.axis = .horizontal; actions.spacing = 12; actions.distribution = .fillEqually
    for label in [statusLabel, warningLabel] {
      label.numberOfLines = 0
      label.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: 15), maximumPointSize: 24)
      label.adjustsFontForContentSizeCategory = true
    }
    warningLabel.textColor = .systemOrange
    warningLabel.isHidden = true
    // M9-2: the pipeline's three mark buttons (add, centre, undo) form a fourth row; it stays hidden without a pipeline.
    let markControls = pipeline?.markControls ?? []
    for control in markControls { markRow.addArrangedSubview(control) }
    markRow.axis = .horizontal; markRow.spacing = 12; markRow.distribution = .fillEqually
    markRow.isHidden = markControls.isEmpty
    pipeline?.announce = { [weak self] text in self?.announceMark(text) }
    let bottom = UIStackView(arrangedSubviews: [chipScroll, actions, markRow, warningLabel, statusLabel])
    bottom.axis = .vertical; bottom.spacing = 8
    for stack in [top, bottom] {
      stack.translatesAutoresizingMaskIntoConstraints = false
      view.addSubview(stack)
    }
    controlStacks = [top, bottom]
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

  override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
    super.viewWillTransition(to: size, with: coordinator)
    pipeline?.transition(true)
    // `animate` returns false when the completion will not run (no animation): the live boxes must not stay hidden.
    if !coordinator.animate(alongsideTransition: nil, completion: { [weak self] _ in self?.pipeline?.transition(false) }) { pipeline?.transition(false) }
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    pipeline?.layoutChanged(view.window?.windowScene?.interfaceOrientation ?? .portrait)
  }

  /// A mark-flow message in the status line; nil restores the scanning status of the room (set quietly, as single-room does).
  private func announceMark(_ message: String?) {
    if let message {
      statusLabel.text = message
      UIAccessibility.post(notification: .announcement, argument: message)
    } else if machine.phase == .scanning {
      statusLabel.text = text("scanning", ["n": String(liveRooms.count + 1)])
    }
  }

  private func configure(_ button: UIButton, _ title: String?) {
    button.setTitle(title, for: .normal)
    button.accessibilityLabel = title
    button.titleLabel?.font = UIFontMetrics(forTextStyle: .body).scaledFont(
      for: .systemFont(ofSize: 15, weight: .semibold), maximumPointSize: 24)
    button.titleLabel?.adjustsFontForContentSizeCategory = true
    button.titleLabel?.numberOfLines = 0
    button.titleLabel?.textAlignment = .center
  }

  private func text(_ key: String, _ values: [String: String] = [:]) -> String {
    var text = labels[key] ?? key
    for (name, value) in values { text = text.replacingOccurrences(of: "{" + name + "}", with: value) }
    return text
  }

  private func status(_ key: String, _ values: [String: String] = [:]) {
    let value = text(key, values)
    statusLabel.text = value
    UIAccessibility.post(notification: .announcement, argument: value)
  }

  private func warn(_ key: String) {
    let value = text(key)
    warningLabel.text = value
    warningLabel.isHidden = false
    UIAccessibility.post(notification: .announcement, argument: value)
  }

  /// The room the chips edit: the one being scanned, or the last built room until "Sonraki oda".
  private var chipTarget: Int? {
    switch machine.phase {
    case .scanning, .stopping, .building: return nil
    case .between: return rooms.last.flatMap { !$0.removed && !$0.final ? $0.index : nil }
    default: return nil
    }
  }

  private var chipsEnabled: Bool {
    [.scanning, .stopping].contains(machine.phase) || chipTarget != nil
  }

  private func selectChip(_ chip: String) {
    guard chipsEnabled else { return }
    selectedChip = chip
    chipTouched = true
    if let index = chipTarget, let position = rooms.firstIndex(where: { $0.index == index }) {
      rooms[position].chip = chip
      do {
        try store.updateRoom(ownerKey, sessionId: sessionId, index: index, fields: ["chip": chip])
        onEvent("onHomeCaptureRoom", ["sessionId": sessionId, "index": index])
      } catch { NSLog("Home capture chip write failed") }
      persistLayout(touch: true) // A stairs chip changes the storey floors.
      savedStatus(index)
    }
    updateControls()
  }

  private func updateControls() {
    let phase = machine.phase
    finishRoomButton.isEnabled = phase == .scanning
    nextRoomButton.isEnabled = phase == .between
    changeFloorButton.isEnabled = phase == .between
    removeLastButton.isEnabled = phase == .between && rooms.contains { !$0.removed }
    finishHomeButton.isEnabled = [.scanning, .stopping, .building, .between].contains(phase)
    let enabled = chipsEnabled
    for (chip, button) in chipButtons {
      let selected = chip == selectedChip
      button.isEnabled = enabled
      button.backgroundColor = selected ? UIColor.systemBlue.withAlphaComponent(0.2) : .clear
      button.accessibilityTraits = selected ? [.button, .selected] : .button
    }
  }

  // MARK: - Lifecycle

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard machine.phase == .ready else { return }
    guard let scene = view.window?.windowScene else { perform(machine.handle(.requestEnd("interrupted", keepRoom: false))); return }
    sceneObserver = NotificationCenter.default.addObserver(
      forName: UIScene.didEnterBackgroundNotification, object: scene, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.backgrounded() }
    }
    sceneActivation.wait(for: scene) { [weak self] foreground in
      guard let self, self.machine.phase == .ready else { return }
      guard foreground else { self.perform(self.machine.handle(.requestEnd("interrupted", keepRoom: false))); return }
      self.beginRun()
    }
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    if machine.phase != .closed && (isBeingDismissed || presentingViewController == nil) {
      interrupt()
    }
  }

  private func beginRun() {
    do {
      let started = Date()
      try store.createSession(ownerKey, sessionId: sessionId, homeName: homeName, startedAt: started)
      sessionStartedAt = started
      sessionCreated = true
    } catch {
      NSLog("Home capture could not create its session")
      machine.close()
      complete(.failure((error as? HomeCaptureStoreError)?.code ?? "STORAGE_FAILED"))
      return
    }
    previousIdleTimerDisabled = UIApplication.shared.isIdleTimerDisabled
    UIApplication.shared.isIdleTimerDisabled = true
    thermalObserver = NotificationCenter.default.addObserver(
      forName: ProcessInfo.thermalStateDidChangeNotification, object: nil, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.thermalChanged() }
    }
    let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.checkTracking() }
    }
    timer.tolerance = 0.1
    RunLoop.main.add(timer, forMode: .common)
    trackingTimer = timer
    perform(machine.handle(.begin))
    thermalChanged()
  }

  private func backgrounded() {
    guard machine.phase != .closed, machine.phase != .ready else { return }
    // The room being built finishes inside its background task; a room still being scanned is discarded.
    // In the preview the end work is already done: nothing needs background time; the SCNView goes first (R7).
    if machine.phase == .preview { removePreviewPanel() }
    if machine.phase != .preview, endTask == nil { endTask = HomeCaptureBackgroundTask("home-capture-end") }
    perform(machine.handle(.requestEnd("background", keepRoom: false)))
  }

  private func thermalChanged() {
    let state = ProcessInfo.processInfo.thermalState
    previewPanel?.limitFrameRate(state == .serious || state == .critical) // R7
    switch state {
    case .critical:
      perform(machine.handle(.requestEnd("thermal", keepRoom: true)))
    case .serious:
      if !thermalWarned { thermalWarned = true; warn("warningThermal") }
    default: break
    }
  }

  /// Tracking `notAvailable` for 5 s or more while scanning ends the home. Reads only the tracking state; the
  /// frame reference ends with the autoreleasepool.
  private func checkTracking() {
    guard machine.phase == .scanning else { notAvailableSince = nil; return }
    let notAvailable: Bool = autoreleasepool {
      guard let frame = captureView.captureSession?.arSession.currentFrame else { return false }
      if case .notAvailable = frame.camera.trackingState { return true }
      return false
    }
    let now = CACurrentMediaTime()
    guard notAvailable, now - (scanStartedAt ?? now) >= 1 else { notAvailableSince = nil; return }
    if notAvailableSince == nil { notAvailableSince = now }
    if let since = notAvailableSince, now - since >= 5 {
      perform(machine.handle(.requestEnd("trackingFailure", keepRoom: false)))
    }
  }

  // MARK: - Actions from the phase machine

  private func perform(_ actions: [HomeCaptureAction]) {
    for action in actions {
      switch action {
      case .runSession(let gate): startRoom(gate: gate)
      case .cancelGate: gateWork?.cancel(); gateWork = nil
      case .stopSession:
        // M9-2: the pipeline freezes first (tap, overlay, marks, live room), then the session stops.
        pipeline?.endRoom(generation: machine.roomGeneration)
        if captureRunning { captureView.captureSession.stop(pauseARSession: false) }
      case .armStopWatchdog:
        stopWatchdog?.cancel()
        let work = DispatchWorkItem { [weak self] in
          MainActor.assumeIsolated {
            guard let self else { return }
            self.captureRunning = false
            self.perform(self.machine.handle(.stopWatchdog))
          }
        }
        stopWatchdog = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 10, execute: work)
      case .cancelStopWatchdog: stopWatchdog?.cancel(); stopWatchdog = nil
      case .armAbandonGrace(let generation):
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
          MainActor.assumeIsolated {
            guard let self else { return }
            self.perform(self.machine.handle(.abandonGraceElapsed(generation: generation)))
          }
        }
      case .build: break // Started by sessionEnded, which holds the CapturedRoomData.
      case .roomLost(let code):
        pipeline?.discardRoom(generation: machine.roomGeneration)
        status("roomLost", ["reason": labels["error." + code] ?? code])
      case .roomSaved:
        if let last = rooms.last(where: { !$0.removed }) { savedStatus(last.index) }
      case .end(let reason): performEnd(reason)
      case .fail(let code): complete(.failure(code))
      case .showPreview: showPreview()
      case .complete: completeEnded()
      case .applyStructure: break // Handled in structureBuilt.
      }
    }
    updateControls()
  }

  // MARK: - Room loop

  private func startRoom(gate: Bool) {
    selectedChip = nil
    chipTouched = false
    scanStartedAt = CACurrentMediaTime()
    notAvailableSince = nil
    captureRunning = true
    captureView.captureSession.run(configuration: RoomCaptureSession.Configuration())
    if gate {
      // §2.3: after a restart the session must report didStartWith within 5 s.
      let work = DispatchWorkItem { [weak self] in
        MainActor.assumeIsolated {
          guard let self else { return }
          self.perform(self.machine.handle(.restartTimeout))
        }
      }
      gateWork = work
      DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: work)
    }
    status("scanning", ["n": String(liveRooms.count + 1)])
  }

  @objc private func finishRoom() {
    guard machine.phase == .scanning else { return }
    status("processing")
    perform(machine.handle(.finishRoom))
  }

  @objc private func nextRoom() {
    guard machine.phase == .between else { return }
    finalizeLastRoom()
    warningLabel.isHidden = !thermalWarned && !roomsWarned
    perform(machine.handle(.nextRoom))
  }

  @objc private func finishHome() {
    perform(machine.handle(.requestEnd("finished", keepRoom: true)))
  }

  @objc private func changeFloor() {
    guard machine.phase == .between else { return }
    let sheet = UIAlertController(title: labels["changeFloor"], message: labels["changeFloorHint"], preferredStyle: .actionSheet)
    sheet.addAction(UIAlertAction(title: labels["floorUp"] ?? "+1", style: .default) { [weak self] _ in
      MainActor.assumeIsolated { self?.setStoryHint(1) }
    })
    sheet.addAction(UIAlertAction(title: labels["floorDown"] ?? "-1", style: .default) { [weak self] _ in
      MainActor.assumeIsolated { self?.setStoryHint(-1) }
    })
    sheet.addAction(UIAlertAction(title: labels["cancel"], style: .cancel))
    sheet.popoverPresentationController?.sourceView = changeFloorButton
    sheet.popoverPresentationController?.sourceRect = changeFloorButton.bounds
    present(sheet, animated: true)
  }

  private func setStoryHint(_ hint: Int) {
    guard machine.phase == .between else { return }
    pendingStoryHint = hint
    status(hint > 0 ? "storyHintUp" : "storyHintDown")
  }

  /// "Son odayı sil": the latest live room leaves memory and its file is marked removed.
  @objc private func removeLastRoom() {
    guard machine.phase == .between, let position = rooms.lastIndex(where: { !$0.removed }) else { return }
    let index = rooms[position].index
    // iOS review 8: the file is marked first; on failure the room stays (memory, file, upload) and the user is told.
    do { try store.markRemoved(ownerKey, sessionId: sessionId, index: index) }
    catch {
      NSLog("Home capture remove write failed")
      status("removeFailed")
      return
    }
    rooms[position].removed = true
    rooms[position].room = nil
    pipeline?.roomRemoved(index: index)
    onEvent("onHomeCaptureRoom", ["sessionId": sessionId, "index": index])
    layout.remove(index, liveFloorY: liveFloorY)
    persistLayout(touch: true)
    selectedChip = nil
    status("roomRemoved", ["n": String(liveRooms.count)])
    updateControls()
  }

  nonisolated func captureSession(_ session: RoomCaptureSession, didStartWith configuration: RoomCaptureSession.Configuration) {
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated {
        guard let self else { return }
        self.perform(self.machine.handle(.didStart))
        // M9-2: the room's pipeline opens at its own `didStart`, only while scanning (a start reported while stopping has no run).
        if self.machine.phase == .scanning {
          self.pipeline?.roomStarted(generation: self.machine.roomGeneration, session: self.arSession, captureView: self.captureView, in: self.view)
        }
      }
    }
  }

  /// M9-2: the live RoomPlan room for the open run's detector; dropped when no run is open (and without a pipeline).
  nonisolated func captureSession(_ session: RoomCaptureSession, didUpdate room: CapturedRoom) {
    liveRouter?.offer(room)
  }

  nonisolated func captureSession(_ session: RoomCaptureSession, didEndWith data: CapturedRoomData, error: Error?) {
    let failure = error.map(Self.errorCode)
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated { self?.sessionEnded(data, failure: failure) }
    }
  }

  private func sessionEnded(_ data: CapturedRoomData, failure: String?) {
    guard machine.phase == .scanning || machine.phase == .stopping else { return }
    let actions = machine.handle(.sessionEnded(error: failure))
    // No actions: a late end of the previous room's session (generation token); the current session still runs.
    guard !actions.isEmpty else { return }
    captureRunning = false
    perform(actions)
    guard actions.contains(.build) else { return }
    let task = HomeCaptureBackgroundTask("home-capture-build")
    buildTask = task
    let duration = max(0, CACurrentMediaTime() - (scanStartedAt ?? CACurrentMediaTime()))
    Task.detached(priority: .userInitiated) { [weak self] in
      let result: HomeCaptureBuild<CapturedRoom>
      do {
        result = .success(try await RoomBuilder(options: [.beautifyObjects]).capturedRoom(from: data))
      } catch {
        result = .failure("BUILD_FAILED")
      }
      await MainActor.run { [weak self] in
        // roomBuilt owns the task from here (M9-2: with a pipeline it ends after the join and the save, not right after this call).
        guard let self else { task.end(); return }
        self.roomBuilt(result, duration: duration, task: task)
      }
    }
  }

  nonisolated func captureView(shouldPresent roomDataForProcessing: CapturedRoomData, error: Error?) -> Bool {
    false // Each room is built once, by RoomBuilder; RoomCaptureView's own processing never runs.
  }

  private func roomBuilt(_ result: HomeCaptureBuild<CapturedRoom>, duration: Double, task: HomeCaptureBackgroundTask) {
    guard machine.phase == .building else { task.end(); return }
    switch result {
    case .failure(let code):
      buildTask = nil
      pipeline?.discardRoom(generation: machine.roomGeneration)
      perform(machine.handle(.built(ok: false, code: code)))
      task.end()
    case .success(let room):
      guard hasPipeline else {
        buildTask = nil
        completeBuilt(room, duration: duration)
        task.end()
        return
      }
      // M9-2: the room is saved after the detector's snapshot joined (3 s cap); the build task stays alive until then, so a locked or backgrounded phone still
      // saves the room. The join calls this closure exactly once, also without a run, after a discard and at tearDown, so it re-checks the phase: an interrupt or
      // tearDown inside the window saves nothing.
      pipeline?.joinRoom(generation: machine.roomGeneration) { [weak self] in
        defer { task.end(); self?.buildTask = nil }
        guard let self, self.machine.phase == .building else { return }
        self.completeBuilt(room, duration: duration)
      }
    }
  }

  private func completeBuilt(_ room: CapturedRoom, duration: Double) {
    let code = saveRoom(room, duration: duration)
    perform(machine.handle(.built(ok: code == nil, code: code)))
  }

  /// Writes room-<index>.json right after the build; nil on success, else the error code.
  private func saveRoom(_ room: CapturedRoom, duration: Double) -> String? {
    let index = rooms.count
    guard homeCaptureRoomFileName(index) != nil else { return "TOO_MANY_ROOMS" }
    let scan = RoomCaptureSerializer.serialize(room, session: ["durationSeconds": (duration * 10).rounded() / 10])
    guard JSONSerialization.isValidJSONObject(scan) else { return "BUILD_FAILED" }
    let captureKey = UUID().uuidString.lowercased()
    // M9-2: after the refusals above and before the one write: reseat, the room's raw scan and its `marks` field. Nil without a run for this generation.
    let marks = pipeline?.commitRoom(generation: machine.roomGeneration, index: index, built: room, scan: scan, captureKey: captureKey,
                                     sessionStartedAtMs: (sessionStartedAt ?? Date()).timeIntervalSince1970 * 1000)
    if !chipTouched {
      let sections = (scan["sections"] as? [[String: Any]] ?? []).compactMap { $0["label"] as? String }
      selectedChip = homeCaptureChip(forSectionLabels: sections)
    }
    var file: [String: Any] = ["version": 1, "index": index, "captureKey": captureKey,
                               "chip": selectedChip ?? NSNull(), "final": false, "scan": scan]
    if let pendingStoryHint { file["storyHint"] = pendingStoryHint }
    if let marks { file["marks"] = marks }
    do { try store.writeRoom(ownerKey, sessionId: sessionId, index: index, json: file) }
    catch { pipeline?.commitFailed(index: index); return "STORAGE_FAILED" }
    pendingStoryHint = nil
    let walls = placementWalls(room)
    let floors = room.floors.map { Double($0.transform.columns.3.y) }.filter(\.isFinite)
    let floorY = floors.min() ?? walls.map { $0.y - $0.height / 2 }.min() ?? 0
    rooms.append(HomeCaptureRoom(index: index, room: room, walls: walls, floorY: floorY,
                                 preview: homeCapturePreviewInput(room, index: index, floorY: floorY), chip: selectedChip))
    onEvent("onHomeCaptureRoom", ["sessionId": sessionId, "index": index])
    layout.add(index, liveFloorY: liveFloorY)
    persistLayout(touch: true)
    if liveRooms.count >= 20 && !roomsWarned { roomsWarned = true; warn("warningRooms") }
    scheduleStructure()
    return nil
  }

  private func savedStatus(_ index: Int) {
    let live = liveRooms
    let name: String
    if let chip = rooms.first(where: { $0.index == index })?.chip {
      let same = live.filter { $0.chip == chip && $0.index <= index }.count
      let label = labels["chip." + chip] ?? chip
      name = same > 1 ? "\(label) \(same)" : label
    } else {
      name = text("roomNumbered", ["n": String((live.firstIndex { $0.index == index } ?? live.count) + 1)])
    }
    let stories = max(1, layout.stories(roomFloorY: liveFloorY, stairs: stairRooms).count)
    status("roomSaved", ["name": name, "n": String(live.count), "k": String(stories)])
  }

  /// Chips stay editable until "Sonraki oda" or the end; then the room file is final for the uploader.
  private func finalizeLastRoom() {
    for position in rooms.indices where !rooms[position].final {
      rooms[position].final = true
      guard !rooms[position].removed else { continue }
      let index = rooms[position].index
      do {
        try store.updateRoom(ownerKey, sessionId: sessionId, index: index, fields: ["final": true])
        onEvent("onHomeCaptureRoom", ["sessionId": sessionId, "index": index])
      } catch { NSLog("Home capture finalise write failed") }
    }
  }

  // MARK: - StructureBuilder and layout

  private var liveRooms: [HomeCaptureRoom] { rooms.filter { !$0.removed && $0.room != nil } }
  private var liveFloorY: [Int: Double] {
    Dictionary(uniqueKeysWithValues: liveRooms.map { ($0.index, $0.floorY) })
  }
  private var stairRooms: Set<Int> { Set(liveRooms.filter { $0.chip == "stairs" }.map(\.index)) }

  private func persistLayout(touch: Bool) {
    if touch { layout.touch() }
    rebuildPreview()
    guard layout.revision > 0 else { return }
    do {
      try store.writeLayout(ownerKey, sessionId: sessionId, json: layout.json(roomFloorY: liveFloorY, stairs: stairRooms))
      onEvent("onHomeCaptureLayout", ["sessionId": sessionId, "revision": layout.revision])
    } catch { NSLog("Home capture layout write failed") }
  }

  /// P3-2k R1/R2: the preview follows the placements layout.json holds; rebuilt after every room build and layout
  /// change, so it never waits for a final StructureBuilder run.
  private func rebuildPreview() {
    guard Self.previewEnabled else { return } // Part A: nothing shows it yet; the pure model is unit-tested.
    previewModel = homeCapturePreviewModel(rooms: liveRooms.map(\.preview),
                                           placements: layout.placedRooms(roomFloorY: liveFloorY, stairs: stairRooms),
                                           datumY: layout.datumY)
  }

  /// One run at a time; rooms built during a run are folded into one follow-up run.
  private func scheduleStructure() {
    let inputs = liveRooms
    guard inputs.count >= 2 else { if machine.phase == .finishing { finishEnd() }; return }
    guard !structureRunning else { structureDirty = true; return }
    guard inputs.map(\.index) != structureInputs else { if machine.phase == .finishing { finishEnd() }; return }
    if machine.phase == .finishing {
      // iOS review 4: at most one final run plus one retry after a failed run.
      guard finalRunsLeft > 0 else { finishEnd(); return }
      finalRunsLeft -= 1
    }
    structureRunning = true
    structureDirty = false
    let indices = inputs.map(\.index)
    let captured = inputs.compactMap(\.room)
    let task = HomeCaptureBackgroundTask("home-capture-structure")
    structureTask = task
    Task.detached(priority: .userInitiated) { [weak self] in
      let result: HomeCaptureBuild<HomeCaptureStructureRun>
      do {
        let structure = try await StructureBuilder(options: [.beautifyObjects]).capturedStructure(from: captured)
        result = .success(HomeCaptureStructureRun(walls: structure.rooms.map(placementWalls),
                                                  stories: structure.rooms.map(\.story)))
      } catch {
        result = .failure("STRUCTURE_FAILED")
      }
      await MainActor.run { [weak self] in
        self?.structureBuilt(result, indices: indices)
        task.end()
      }
    }
  }

  private func structureBuilt(_ result: HomeCaptureBuild<HomeCaptureStructureRun>, indices: [Int]) {
    guard machine.phase != .closed else { return }
    structureRunning = false
    structureTask = nil
    // P3-2k R4: a run returning during the preview changes nothing (no layout, write or new run).
    guard machine.handle(.structureBuilt).contains(.applyStructure) else { return }
    // Only a successful run counts as done; a failed one is retried by the next room or the end.
    if case .success = result { structureInputs = indices }
    // Rooms removed while the run was in progress are left out of the fit.
    let walls = Dictionary(uniqueKeysWithValues: liveRooms.filter { indices.contains($0.index) }.map { ($0.index, $0.walls) })
    switch result {
    case .failure(let code): layout.fail(code)
    case .success(let run): layout.apply(walls: walls, structure: run.walls, structureStories: run.stories)
    }
    persistLayout(touch: false)
    if structureDirty || liveRooms.map(\.index) != indices { scheduleStructure() }
    else if machine.phase == .finishing { scheduleStructure() } // Retries a failed final run once, else finishes.
    else if machine.phase == .between, let last = liveRooms.last { savedStatus(last.index) }
  }

  // MARK: - Ending

  private func performEnd(_ reason: String) {
    guard endReason == nil else { return }
    endReason = reason
    pipeline?.discardRoom(generation: machine.roomGeneration) // a room still being scanned is abandoned; a committed one is a no-op
    gateWork?.cancel(); gateWork = nil
    stopWatchdog?.cancel(); stopWatchdog = nil
    if captureRunning { captureView.captureSession.stop(pauseARSession: true) }
    captureRunning = false
    arSession.pause()
    trackingTimer?.invalidate(); trackingTimer = nil
    if endTask == nil { endTask = HomeCaptureBackgroundTask("home-capture-end") }
    status("finishing")
    finalizeLastRoom()
    // iOS review 5: StructureBuilder may hang; the session ends after 15 s whatever it does.
    let watchdog = DispatchWorkItem { [weak self] in MainActor.assumeIsolated { self?.finishEnd() } }
    finishWatchdog = watchdog
    DispatchQueue.main.asyncAfter(deadline: .now() + 15, execute: watchdog)
    // The final StructureBuilder run; finishEnd runs when no run is needed or the last one returns.
    if !structureRunning { scheduleStructure() }
  }

  private func finishEnd() {
    guard machine.phase == .finishing, let reason = endReason else { return }
    finishWatchdog?.cancel(); finishWatchdog = nil
    // P3-2k R5: all durable work happens before any preview: the session end, inactive (the uploader may start;
    // a pending purge deletes the folder now) and the layout nudge.
    do { try store.endSession(ownerKey, sessionId: sessionId, reason: reason) }
    catch { NSLog("Home capture session end write failed") }
    store.setActive(ownerKey, sessionId: sessionId, false)
    onEvent("onHomeCaptureLayout", ["sessionId": sessionId, "revision": layout.revision])
    // The preview opens only in an active foreground scene: an end finished in the background (or with the scene
    // inactive) completes at once, so no SCNView is ever added off screen (R7).
    perform(machine.handle(.endWorkDone(reason: reason, preview: Self.previewEnabled && !previewModel.isEmpty
                                          && previewSceneActive)))
  }

  /// P3-2k: the session has ended; the preview shows until "Devam", an end request or an interrupt.
  /// The host's scene is in the foreground and active (the preview's precondition).
  private var previewSceneActive: Bool {
    view.window?.windowScene?.activationState == .foregroundActive
  }

  private func showPreview() {
    // The scene left the foreground between the end work and here: complete without drawing anything.
    guard previewSceneActive else { perform(machine.handle(.closePreview)); return }
    previewShown = true
    // R8: the screen may sleep again; R7: nothing needs background time; the camera view is gone.
    if let previous = previousIdleTimerDisabled { UIApplication.shared.isIdleTimerDisabled = previous }
    previousIdleTimerDisabled = nil
    endTask?.end(); endTask = nil
    captureView.isHidden = true
    for stack in controlStacks { stack.isHidden = true }
    let model = previewModel
    let levels = model.stories.count > 1
      ? model.stories.indices.map { text("previewLevel", ["n": String($0 + 1)]) } + [text("previewAllLevels")]
      : []
    let summary = text("previewSummary", ["n": String(model.rooms.count), "k": String(model.levels)])
    let panel = HomeCapturePreviewPanel(model: model, summary: summary,
                                        status: text(model.partial ? "previewPartial" : "previewNotSaved"),
                                        continueTitle: text("previewContinue"), levelTitles: levels,
                                        levelPickerLabel: text("previewLevelPicker"))
    panel.continueButton.addTarget(self, action: #selector(closePreview), for: .touchUpInside)
    panel.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(panel)
    NSLayoutConstraint.activate([
      panel.topAnchor.constraint(equalTo: view.topAnchor),
      panel.bottomAnchor.constraint(equalTo: view.bottomAnchor),
      panel.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      panel.trailingAnchor.constraint(equalTo: view.trailingAnchor),
    ])
    previewPanel = panel
    let state = ProcessInfo.processInfo.thermalState
    panel.limitFrameRate(state == .serious || state == .critical)
    // R7: an inactive scene (control centre, app switcher) stops drawing; background removes the view.
    if let scene = view.window?.windowScene {
      previewDeactivateObserver = NotificationCenter.default.addObserver(
        forName: UIScene.willDeactivateNotification, object: scene, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated { self?.previewPanel?.pauseRendering() }
      }
      previewActivateObserver = NotificationCenter.default.addObserver(
        forName: UIScene.didActivateNotification, object: scene, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated { self?.previewPanel?.resumeRendering() }
      }
    }
    // K4: focus "Devam", then announce the summary once VoiceOver has read the button.
    panel.accessibilityViewIsModal = true
    view.layoutIfNeeded()
    UIAccessibility.post(notification: .screenChanged, argument: panel.continueButton)
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
      MainActor.assumeIsolated {
        guard let self, self.machine.phase == .preview, self.previewPanel != nil else { return }
        UIAccessibility.post(notification: .announcement, argument: summary)
      }
    }
  }

  /// R7: the SCNView and its scene leave memory (background, teardown); idempotent. The panel's text stays until
  /// the host is dismissed, so the closing animation is not blank.
  private func removePreviewPanel() {
    for observer in [previewDeactivateObserver, previewActivateObserver].compactMap({ $0 }) {
      NotificationCenter.default.removeObserver(observer)
    }
    previewDeactivateObserver = nil
    previewActivateObserver = nil
    previewPanel?.releaseScene()
    previewPanel = nil
  }

  @objc private func closePreview() {
    perform(machine.handle(.closePreview))
  }

  /// Resolves the ended session. After a preview the end is already written; when a consent purge removed the
  /// folder meanwhile, the scan resolves as interrupted (R5).
  private func completeEnded() {
    let reason = endReason ?? "interrupted"
    if previewShown && (try? store.sessionFolder(ownerKey, sessionId: sessionId)) == nil {
      complete(.failure("INTERRUPTED"))
      return
    }
    complete(.finished(["sessionId": sessionId, "rooms": liveRooms.count, "endReason": reason]))
  }

  nonisolated private static func errorCode(_ error: Error) -> String {
    guard let error = error as? RoomCaptureSession.CaptureError else { return "INTERRUPTED" }
    switch error {
    case .exceedSceneSizeLimit: return "SCENE_TOO_LARGE"
    case .deviceTooHot: return "TOO_HOT"
    case .worldTrackingFailure: return "TRACKING_LOST"
    case .invalidARConfiguration, .deviceNotSupported, .internalError: return "INTERRUPTED"
    @unknown default: return "INTERRUPTED"
    }
  }

  private func complete(_ outcome: HomeCaptureOutcome) {
    guard let callback = completion else { return }
    tearDown()
    callback(outcome)
  }

  /// JS teardown or an unexpected dismissal: the rooms on disk are kept, the session ends as interrupted.
  func interrupt() {
    guard completion != nil else { return }
    pipeline?.discardRoom(generation: machine.roomGeneration)
    if machine.phase == .preview {
      // P3-2k R5: the end work is done; no second endSession.
      completeEnded()
      return
    }
    if sessionCreated {
      // iOS review 1: also after performEnd (final run still pending) the session gets its end and resolves.
      let reason = endReason ?? "interrupted"
      finalizeLastRoom()
      try? store.endSession(ownerKey, sessionId: sessionId, reason: reason)
      complete(.finished(["sessionId": sessionId, "rooms": liveRooms.count, "endReason": reason]))
    } else {
      complete(.failure("INTERRUPTED"))
    }
  }

  /// Idempotent. Releases every CapturedRoom and the ARSession.
  func tearDown() {
    guard completion != nil || machine.phase != .closed else { return }
    machine.close()
    completion = nil
    if sessionCreated { store.setActive(ownerKey, sessionId: sessionId, false) }
    gateWork?.cancel(); gateWork = nil
    stopWatchdog?.cancel(); stopWatchdog = nil
    finishWatchdog?.cancel(); finishWatchdog = nil
    trackingTimer?.invalidate(); trackingTimer = nil
    sceneActivation.cancel()
    for observer in [sceneObserver, thermalObserver].compactMap({ $0 }) { NotificationCenter.default.removeObserver(observer) }
    sceneObserver = nil; thermalObserver = nil
    if let previous = previousIdleTimerDisabled { UIApplication.shared.isIdleTimerDisabled = previous }
    previousIdleTimerDisabled = nil
    pipeline?.tearDown() // the open run, a pending join and the session's model lease
    // Keep shouldPresent installed during stop so it declines built-in processing.
    captureView.captureSession.stop()
    captureView.delegate = nil
    captureView.captureSession.delegate = nil
    arSession.pause()
    rooms.removeAll()
    removePreviewPanel()
    previewModel = .empty
    buildTask?.end(); buildTask = nil
    structureTask?.end(); structureTask = nil
    endTask?.end(); endTask = nil
  }
}

// MARK: - Merged preview view (P3-2k K3, K4, R7)

/// RoomPlan walls, doors, windows and openings have zero depth. Walls draw 8 cm thick; doors, windows and openings
/// 10 cm, so they stand out of their wall on both sides and never share a face with it.
private let homeCapturePreviewWallDepth: Float = 0.08
private let homeCapturePreviewInsetDepth: Float = 0.10
private let homeCapturePreviewSlabDepth: CGFloat = 0.03
/// Room tints repeat after this many rooms (shared materials).
private let homeCapturePreviewTints = 8

private func homeCapturePreviewFloat(_ m: simd_double4x4) -> simd_float4x4 {
  simd_float4x4(columns: (SIMD4<Float>(m.columns.0), SIMD4<Float>(m.columns.1), SIMD4<Float>(m.columns.2),
                          SIMD4<Float>(m.columns.3)))
}

/// The merged 3D preview: flat-coloured boxes and floor slabs from the in-memory box model, orbit/pinch/pan through
/// SceneKit's camera control, a level control when the home has more than one story, a status line and "Devam".
/// It only draws numbers: no file, image or export; the SCNView is hidden from VoiceOver.
/// P3-2l F1: keeps the preview camera above the floor. SceneKit calls `updateAtTime` only for frames that are drawn
/// (the view does not render continuously); the check itself runs on the main thread, coalesced, and the camera is touched only when it is out of range: the orbit
/// target's height is clamped to the shown bounds, then the elevation of the eye above the target to 10-85 degrees.
private final class HomeCapturePreviewOrbitLimiter: NSObject, SCNSceneRendererDelegate {
  weak var sceneView: SCNView?
  private let lock = NSLock()
  private var range: (floorY: Double, ceilingY: Double)?
  private var correctionPending = false

  func setRange(floorY: Double, ceilingY: Double) {
    lock.lock(); range = (floorY, ceilingY); lock.unlock()
  }

  /// Render thread: touches no SceneKit state, only schedules one coalesced check on the main thread.
  func renderer(_ renderer: SCNSceneRenderer, updateAtTime time: TimeInterval) {
    lock.lock()
    let armed = range != nil && !correctionPending
    if armed { correctionPending = true }
    lock.unlock()
    guard armed else { return }
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated { self?.correct() }
    }
  }

  /// Main thread: reads the live values again and writes only when out of range by more than the tolerance.
  @MainActor
  private func correct() {
    lock.lock(); correctionPending = false; let range = self.range; lock.unlock()
    guard let range, let view = sceneView, let node = view.pointOfView else { return }
    let controller = view.defaultCameraController
    let target = SIMD3<Double>(Double(controller.target.x), Double(controller.target.y), Double(controller.target.z))
    let eye = SIMD3<Double>(node.simdPosition)
    let newTarget = homeCapturePreviewClampTarget(target, floorY: range.floorY, ceilingY: range.ceilingY)
    // The view keeps its direction: the eye moves with a corrected target.
    let newEye = homeCapturePreviewClampElevation(eye: eye + (newTarget - target), target: newTarget)
    guard newEye.x.isFinite, newEye.y.isFinite, newEye.z.isFinite,
          newTarget.x.isFinite, newTarget.y.isFinite, newTarget.z.isFinite else { return }
    if simd_length(newEye - eye) < 1e-4 && simd_length(newTarget - target) < 1e-4 { return }
    node.simdPosition = SIMD3<Float>(newEye)
    node.simdLook(at: SIMD3<Float>(newTarget), up: SIMD3<Float>(0, 1, 0), localFront: SIMD3<Float>(0, 0, -1))
    controller.target = SCNVector3(SIMD3<Float>(newTarget))
  }
}

@MainActor
private final class HomeCapturePreviewPanel: UIView {
  let continueButton = UIButton(type: .system)
  private let sceneView = SCNView(frame: .zero, options: nil)
  private let cameraNode = SCNNode()
  private let orbitLimiter = HomeCapturePreviewOrbitLimiter()
  private let model: HomeCapturePreviewModel
  /// One flattened node per room and opacity: its story (nil: none) and whether it is in the unplaced strip.
  private var roomNodes: [(story: Int?, unplaced: Bool, node: SCNNode)] = []
  private var geometries: [String: SCNGeometry] = [:]
  private var materials: [String: SCNMaterial] = [:]
  private let unitBox = SCNBox(width: 1, height: 1, length: 1, chamferRadius: 0)

  init(model: HomeCapturePreviewModel, summary: String, status: String, continueTitle: String, levelTitles: [String],
       levelPickerLabel: String) {
    self.model = model
    super.init(frame: .zero)
    backgroundColor = .systemBackground

    sceneView.translatesAutoresizingMaskIntoConstraints = false
    sceneView.backgroundColor = UIColor(white: 0.16, alpha: 1)
    sceneView.antialiasingMode = .multisampling2X
    sceneView.allowsCameraControl = true
    sceneView.defaultCameraController.interactionMode = .orbitTurntable
    // K4: no motion beyond the user's own gestures; with Reduce Motion the orbit also stops when the finger lifts.
    sceneView.defaultCameraController.inertiaEnabled = !UIAccessibility.isReduceMotionEnabled
    sceneView.isPlaying = false
    sceneView.rendersContinuously = false
    sceneView.accessibilityElementsHidden = true
    sceneView.isAccessibilityElement = false
    sceneView.scene = buildScene()
    orbitLimiter.sceneView = sceneView
    sceneView.delegate = orbitLimiter // Held here: SCNView keeps its delegate weakly.
    addSubview(sceneView)

    let summaryLabel = UILabel(), statusLabel = UILabel()
    summaryLabel.text = summary
    statusLabel.text = status
    summaryLabel.font = UIFontMetrics(forTextStyle: .headline).scaledFont(
      for: .systemFont(ofSize: 17, weight: .semibold), maximumPointSize: 28)
    statusLabel.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: 15), maximumPointSize: 24)
    statusLabel.textColor = model.partial ? .systemOrange : .secondaryLabel
    for label in [summaryLabel, statusLabel] {
      label.numberOfLines = 0
      label.adjustsFontForContentSizeCategory = true
    }

    continueButton.setTitle(continueTitle, for: .normal)
    continueButton.accessibilityLabel = continueTitle
    continueButton.accessibilityIdentifier = "home-capture-preview-continue"
    continueButton.titleLabel?.font = UIFontMetrics(forTextStyle: .body).scaledFont(
      for: .systemFont(ofSize: 17, weight: .semibold), maximumPointSize: 28)
    continueButton.titleLabel?.adjustsFontForContentSizeCategory = true
    continueButton.titleLabel?.numberOfLines = 0
    continueButton.setTitleColor(.white, for: .normal)
    continueButton.backgroundColor = .systemBlue
    continueButton.layer.cornerRadius = 10

    var arranged: [UIView] = []
    var initialLevel: Int?
    if !levelTitles.isEmpty {
      // R12: a segmented "Kat 1 / 2 / …" plus the whole home.
      let control = UISegmentedControl(items: levelTitles)
      // Segments run bottom to top; the start is the lowest story, so "Kat 1" is what shows first.
      let start = 0
      control.selectedSegmentIndex = start
      control.accessibilityLabel = levelPickerLabel
      control.setTitleTextAttributes(
        [.font: UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: 15), maximumPointSize: 22)],
        for: .normal)
      control.addAction(UIAction { [weak self, weak control] _ in
        guard let self, let control else { return }
        self.show(level: control.selectedSegmentIndex)
      }, for: .valueChanged)
      control.heightAnchor.constraint(greaterThanOrEqualToConstant: 36).isActive = true
      arranged.append(control)
      initialLevel = start
    }
    arranged += [summaryLabel, statusLabel, continueButton]
    let stack = UIStackView(arrangedSubviews: arranged)
    stack.axis = .vertical
    stack.spacing = 8
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)
    let safe = safeAreaLayoutGuide
    NSLayoutConstraint.activate([
      sceneView.topAnchor.constraint(equalTo: safe.topAnchor),
      sceneView.leadingAnchor.constraint(equalTo: leadingAnchor),
      sceneView.trailingAnchor.constraint(equalTo: trailingAnchor),
      sceneView.bottomAnchor.constraint(equalTo: stack.topAnchor, constant: -12),
      stack.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 16),
      stack.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -16),
      stack.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -8),
      continueButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 48),
    ])
    show(level: initialLevel)
  }

  required init?(coder: NSCoder) { return nil }

  /// R7: an inactive scene draws nothing: no inertia, no frames, the view hidden until the scene is active again.
  func pauseRendering() {
    sceneView.defaultCameraController.stopInertia()
    sceneView.isPlaying = false
    sceneView.rendersContinuously = false
    sceneView.isHidden = true
  }

  func resumeRendering() {
    guard sceneView.scene != nil else { return }
    sceneView.isHidden = false
  }

  /// The field of view applies to the narrower side, so the framed bounds fit in portrait and landscape.
  override func layoutSubviews() {
    super.layoutSubviews()
    let size = sceneView.bounds.size
    let direction: SCNCameraProjectionDirection = size.width <= size.height ? .horizontal : .vertical
    if let camera = cameraNode.camera, camera.projectionDirection != direction { camera.projectionDirection = direction }
  }

  /// R7: at most 30 frames per second while the phone is hot.
  func limitFrameRate(_ limited: Bool) {
    sceneView.preferredFramesPerSecond = limited ? 30 : 60
  }

  /// R7: drops the scene and leaves the view hierarchy.
  func releaseScene() {
    pauseRendering()
    sceneView.delegate = nil
    sceneView.scene = nil
    sceneView.removeFromSuperview()
    roomNodes.removeAll()
    geometries.removeAll()
    materials.removeAll()
    continueButton.isEnabled = false
  }

  private func buildScene() -> SCNScene {
    let scene = SCNScene()
    var groups: [String: (story: Int?, unplaced: Bool, translucent: Bool, node: SCNNode)] = [:]
    func group(_ room: Int, _ story: Int?, _ unplaced: Bool, translucent: Bool) -> SCNNode {
      let key = "\(room)-\(translucent)"
      if let entry = groups[key] { return entry.node }
      let node = SCNNode()
      groups[key] = (story, unplaced, translucent, node)
      return node
    }
    for box in model.boxes {
      let translucent = box.kind == .object || box.kind == .opening
      group(box.room, box.story, box.unplaced, translucent: translucent).addChildNode(boxNode(box))
    }
    for slab in model.slabs {
      guard let node = slabNode(slab) else { continue }
      group(slab.room, slab.story, slab.unplaced, translucent: false).addChildNode(node)
    }
    // R7: one draw-call batch per room (per opacity), built from shared geometry and materials.
    for key in groups.keys.sorted() {
      guard let entry = groups[key] else { continue }
      let flat = entry.node.flattenedClone()
      if entry.translucent { flat.renderingOrder = 1 } // After every opaque room.
      scene.rootNode.addChildNode(flat)
      roomNodes.append((entry.story, entry.unplaced, flat))
    }

    let camera = SCNCamera()
    camera.fieldOfView = 50
    camera.projectionDirection = .horizontal
    camera.automaticallyAdjustsZRange = true
    cameraNode.camera = camera
    let headlight = SCNNode()
    headlight.light = SCNLight()
    headlight.light?.type = .directional
    headlight.light?.intensity = 700
    cameraNode.addChildNode(headlight)
    scene.rootNode.addChildNode(cameraNode)
    let ambient = SCNNode()
    ambient.light = SCNLight()
    ambient.light?.type = .ambient
    ambient.light?.intensity = 450
    scene.rootNode.addChildNode(ambient)
    return scene
  }

  private func boxNode(_ box: HomeCapturePreviewBox) -> SCNNode {
    var size = SIMD3<Float>(box.size)
    switch box.kind {
    case .wall:
      size.z = max(size.z, homeCapturePreviewWallDepth)
      // Two rooms' copies of a shared wall overlap; a per-room millimetre keeps their tops apart.
      size.y += Float(box.room % 4) * 0.002
    case .door, .window, .opening: size.z = max(size.z, homeCapturePreviewInsetDepth)
    case .object: break
    }
    size = simd_max(size, SIMD3<Float>(repeating: 0.01))
    let node = SCNNode(geometry: geometry(box.kind, room: box.room))
    node.simdTransform = homeCapturePreviewFloat(box.transform) * simd_float4x4(diagonal: SIMD4<Float>(size, 1))
    return node
  }

  /// The floor polygon extruded downwards from its top at `slab.y` (SCNShape draws in x/y and extrudes along z).
  private func slabNode(_ slab: HomeCapturePreviewSlab) -> SCNNode? {
    guard slab.points.count >= 3, let first = slab.points.first else { return nil }
    let path = UIBezierPath()
    path.move(to: CGPoint(x: first.x, y: -first.y))
    for point in slab.points.dropFirst() { path.addLine(to: CGPoint(x: point.x, y: -point.y)) }
    path.close()
    let shape = SCNShape(path: path, extrusionDepth: homeCapturePreviewSlabDepth)
    shape.materials = [material("slab\(slab.room % homeCapturePreviewTints)")]
    let node = SCNNode(geometry: shape)
    node.eulerAngles.x = -.pi / 2 // path (x, -z) -> home (x, z); the extrusion becomes the slab's thickness.
    node.position.y = Float(slab.y) - Float(homeCapturePreviewSlabDepth) / 2 + Float(slab.room % 4) * 0.001
    return node
  }

  /// A unit box shared per kind (and per room tint for walls); each node scales it to its size.
  private func geometry(_ kind: HomeCapturePreviewKind, room: Int) -> SCNGeometry {
    let key = kind == .wall ? "wall\(room % homeCapturePreviewTints)" : kind.rawValue
    if let cached = geometries[key] { return cached }
    let geometry = (unitBox.copy() as? SCNGeometry) ?? SCNBox(width: 1, height: 1, length: 1, chamferRadius: 0)
    geometry.materials = [material(key)]
    geometries[key] = geometry
    return geometry
  }

  /// Flat colours only: light neutral walls tinted per room, darker doors and windows, translucent objects.
  private func material(_ key: String) -> SCNMaterial {
    if let cached = materials[key] { return cached }
    let material = SCNMaterial()
    material.lightingModel = .lambert
    var transparency: CGFloat = 1
    let color: UIColor
    if key.hasPrefix("wall") || key.hasPrefix("slab") {
      let tint = CGFloat(Int(key.dropFirst(4)) ?? 0) / CGFloat(homeCapturePreviewTints)
      color = key.hasPrefix("wall") ? UIColor(hue: tint, saturation: 0.12, brightness: 0.95, alpha: 1)
        : UIColor(hue: tint, saturation: 0.22, brightness: 0.72, alpha: 1)
      material.isDoubleSided = key.hasPrefix("slab")
    } else {
      switch HomeCapturePreviewKind(rawValue: key) {
      case .door: color = UIColor(red: 0.42, green: 0.32, blue: 0.25, alpha: 1)
      case .window: color = UIColor(red: 0.28, green: 0.42, blue: 0.56, alpha: 1)
      case .opening: color = UIColor(white: 0.32, alpha: 1); transparency = 0.6
      default: color = UIColor(red: 0.96, green: 0.62, blue: 0.22, alpha: 1); transparency = 0.35
      }
    }
    material.diffuse.contents = color
    if transparency < 1 {
      material.transparency = transparency
      material.blendMode = .alpha
      material.writesToDepthBuffer = false
    }
    materials[key] = material
    return material
  }

  /// The level control: a story index into `model.stories`, past the end (or nil) for the whole home. Unplaced
  /// rooms in the side strip always show.
  private func show(level: Int?) {
    let story = level.flatMap { $0 < model.stories.count ? model.stories[$0] : nil }
    for entry in roomNodes {
      entry.node.isHidden = !(story == nil || entry.unplaced || entry.story == nil || entry.story == story)
    }
    frameCamera(shownBounds())
  }

  /// Bounds of every shown node (placed rooms of the level, rooms without a story and the unplaced strip); the
  /// flattened nodes sit at the root with identity transforms, so their bounding boxes are home-frame.
  private func shownBounds() -> (min: SIMD3<Double>, max: SIMD3<Double>)? {
    var points: [SIMD3<Double>] = []
    for entry in roomNodes where !entry.node.isHidden {
      let (low, high) = entry.node.boundingBox
      points.append(SIMD3(Double(low.x), Double(low.y), Double(low.z)))
      points.append(SIMD3(Double(high.x), Double(high.y), Double(high.z)))
    }
    return homeCapturePreviewBounds(points)
  }

  /// K3: an isometric view from above one corner that frames the shown bounds.
  private func frameCamera(_ bounds: (min: SIMD3<Double>, max: SIMD3<Double>)?) {
    guard let bounds, let camera = cameraNode.camera else { return }
    let low = SIMD3<Float>(bounds.min), high = SIMD3<Float>(bounds.max)
    let centre = (low + high) / 2
    let radius = max(simd_length(high - low) / 2, 1)
    let distance = radius / sin(Float(camera.fieldOfView) * .pi / 360) * 1.05
    cameraNode.simdPosition = centre + simd_normalize(SIMD3<Float>(1, 1, 1)) * distance
    cameraNode.simdLook(at: centre)
    sceneView.pointOfView = cameraNode
    let controller = sceneView.defaultCameraController
    controller.target = SCNVector3(centre)
    // First line of defence (elevation above the horizontal, degrees); the limiter's per-frame check is the guarantee.
    controller.minimumVerticalAngle = Float(homeCapturePreviewMinElevationDegrees)
    controller.maximumVerticalAngle = Float(homeCapturePreviewMaxElevationDegrees)
    orbitLimiter.setRange(floorY: bounds.min.y, ceilingY: bounds.max.y)
  }
}

/// Bridge lifecycle for startHomeCapture, mirroring the probe presenter: camera authorisation, scene activation,
/// full-screen presentation and a 2 s settle safety net.
@MainActor
final class HomeCapturePresenter {
  private var host: HomeCaptureHost?
  private var completion: ((HomeCaptureOutcome) -> Void)?
  private let sceneActivation = RoomCaptureSceneActivation()
  private var dismissalAfterPresentation: (() -> Void)?
  private var finishing = false
  private let presenter: () -> UIViewController?

  init(presenter: @escaping () -> UIViewController?) { self.presenter = presenter }

  func start(labels: [String: String], ownerKey: String, sessionId: String, homeName: String, store: HomeCaptureStore,
             pipelineOptions: HomeRoomPipelineOptions? = nil,
             onEvent: @escaping (String, [String: Any]) -> Void, completion: @escaping (HomeCaptureOutcome) -> Void) {
    self.completion = completion
    guard RoomCaptureSession.isSupported else { finish(.failure("UNSUPPORTED")); return }
    let authorization = AVCaptureDevice.authorizationStatus(for: .video)
    guard authorization != .denied && authorization != .restricted else { finish(.failure("CAMERA_DENIED")); return }
    let present = { [weak self] in
      self?.present(labels: labels, ownerKey: ownerKey, sessionId: sessionId, homeName: homeName, store: store,
                    pipelineOptions: pipelineOptions, onEvent: onEvent)
    }
    if authorization == .notDetermined {
      AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
        DispatchQueue.main.async {
          MainActor.assumeIsolated {
            guard let self, !self.finishing, self.completion != nil else { return }
            if granted { present() } else { self.finish(.failure("CAMERA_DENIED")) }
          }
        }
      }
    } else {
      present()
    }
  }

  private func present(labels: [String: String], ownerKey: String, sessionId: String, homeName: String,
                       store: HomeCaptureStore, pipelineOptions: HomeRoomPipelineOptions?,
                       onEvent: @escaping (String, [String: Any]) -> Void) {
    guard let presenter = presenter(), let scene = presenter.viewIfLoaded?.window?.windowScene, !finishing,
      !presenter.isBeingDismissed, !presenter.isBeingPresented else { finish(.failure("INTERRUPTED")); return }
    sceneActivation.wait(for: scene) { [weak self, weak presenter] foreground in
      guard let self, !self.finishing, self.completion != nil else { return }
      guard foreground, let presenter, presenter.viewIfLoaded?.window?.windowScene === scene,
        !presenter.isBeingDismissed, !presenter.isBeingPresented else { self.finish(.failure("INTERRUPTED")); return }
      let host = HomeCaptureHost(labels: labels, ownerKey: ownerKey, sessionId: sessionId, homeName: homeName,
                                 store: store, pipelineOptions: pipelineOptions, onEvent: onEvent) { [weak self] outcome in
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

  /// JS teardown (module destroy) interrupts a running scan; the rooms on disk are kept.
  /// Re-review B: a withdrawal purge interrupts only a scan of the same owner inside the cutoff.
  func interruptForPurge(ownerKey: String, beforeEpochMs: Double?) {
    guard let host, host.ownerKey == ownerKey,
      homeCaptureWithinPurge(startedAt: host.sessionStartedAt, beforeEpochMs: beforeEpochMs) else { return }
    host.interrupt()
  }

  func interrupt() {
    if let host { host.interrupt() } else { finish(.failure("INTERRUPTED")) }
  }

  private func finish(_ outcome: HomeCaptureOutcome) {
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
