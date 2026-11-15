import ARKit
import RoomPlan
import UIKit
import QuartzCore

enum RoomCaptureOutcome {
  case success([String: Any], rawScan: [String: Any]?)
  case failure(String)
}

/// Uses RoomCaptureView's own builder and preview. There is no second RoomBuilder or media export.
@MainActor
final class RoomCaptureHost: UIViewController, RoomCaptureViewDelegate, RoomCaptureSessionDelegate {
  private enum Phase { case ready, scanning, processing, preview, ended }
  private var phase: Phase = .ready
  private let labels: [String: String]
  private let ownerKey: String
  private var completion: ((RoomCaptureOutcome) -> Void)?
  private let captureView: RoomCaptureView
  private let frameTap = RoomFrameTap()
  private nonisolated let latestRoom = LiveRoomMailbox()
  private let colorMarks = RoomColorMarkMailbox()
  private var colorSampler: RoomColorSampler?
  private var frozenLiveRoom: CapturedRoom?
  private var liveWalls: [RoomWallSnapshot] = []
  private var liveOpenings: [RoomOpeningSnapshot] = []
  private let markKeys: [RoomMarkKey]
  private var marks: [RoomMark] = []
  private var selectedMarkKey: RoomMarkKey?
  private var markOverlay: UIView?
  private var markPanel: RoomMarkPicker?
  private var undoTimer: Timer?
  private let addButton = UIButton(type: .system)
  private let centreButton = UIButton(type: .system)
  private let undoButton = UIButton(type: .system)
  private var detector: RoomDetector?
  private var detectorResult: [String: Any]?
  private var detectorManualPoints: [DetectorManualPoint] = []
  /// Eligible clusters as marks, taken before the session stops; joined to `marks` just before the reseat.
  private var detectedMarks: [RoomMark] = []
  /// M9-1f: the "Masa/raf üstü" rows of the snapshot (no positions); they are never marks and join the scan result only.
  private var surfaceSuggestions: [[String: Any]] = []
  private var surfaceMerged: [String: String] = [:]
  /// M9-1f: OBJECT_PHOTOS is current for this account (JS decides; absent means no lane crops).
  private let surfaceCrops: Bool
  /// M9-6: the live 3D box overlay (all builds). It draws the detector's live plan boxes (when the detector runs) and, from S3, the manual markers.
  private var liveOverlay: RoomLiveBoxOverlay?
  /// Its numbers, read before the overlay stops; attached to the raw-scan detector block as `liveDisplay`.
  private var liveDisplayStats: [String: Any]?
  private var detectorSnapshotToken: UUID?
  /// The snapshot missed the 3 s stop timeout; recorded in the raw-scan detector block.
  private var detectorSnapshotLate = false
  #if DEBUG
  private var detectorOverlay: RoomDetectorOverlay?
  private let probe: ProbeConsumer?
  private nonisolated let probeEnabled: Bool
  private var configurationCheck: DispatchWorkItem?
  private var probeDidStart = false
  #endif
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

  #if DEBUG
  init(labels: [String: String], ownerKey: String, markKeys: [RoomMarkKey], probeSetup: RoomProbeSetup = .off, detectorMode: RoomDetectorMode = .off, detectorClasses: [RoomDetectorClass]? = nil,
       detectorVersion: String? = nil, detectorKeyLimits: [String: Int] = [:], surfaceCrops: Bool = false, completion: @escaping (RoomCaptureOutcome) -> Void) {
    self.labels = labels
    self.ownerKey = ownerKey
    self.markKeys = markKeys
    self.completion = completion
    self.surfaceCrops = surfaceCrops
    probeEnabled = probeSetup != .off
    probe = probeEnabled ? ProbeConsumer(setup: probeSetup) : nil
    // Inject an un-run ARSession. RoomPlan owns its initial configuration/run.
    captureView = probeSetup.injectsSession
      ? RoomCaptureView(frame: .zero, arSession: ARSession()) : RoomCaptureView(frame: .zero)
    super.init(nibName: nil, bundle: nil)
    if RoomColorSampler.roomColorSamplingEnabled {
      let sampler = RoomColorSampler(room: latestRoom, marks: colorMarks)
      colorSampler = sampler; frameTap.register(sampler)
    }
    if let probe { frameTap.register(probe); frameTap.observer = probe }
    installDetector(mode: detectorMode, classes: detectorClasses, version: detectorVersion, keyLimits: detectorKeyLimits)
  }
  #else
  init(labels: [String: String], ownerKey: String, markKeys: [RoomMarkKey], detectorMode: RoomDetectorMode = .off, detectorClasses: [RoomDetectorClass]? = nil,
       detectorVersion: String? = nil, detectorKeyLimits: [String: Int] = [:], surfaceCrops: Bool = false, completion: @escaping (RoomCaptureOutcome) -> Void) {
    self.labels = labels
    self.ownerKey = ownerKey
    self.markKeys = markKeys
    self.completion = completion
    self.surfaceCrops = surfaceCrops
    captureView = RoomCaptureView(frame: .zero)
    super.init(nibName: nil, bundle: nil)
    if RoomColorSampler.roomColorSamplingEnabled {
      let sampler = RoomColorSampler(room: latestRoom, marks: colorMarks)
      colorSampler = sampler; frameTap.register(sampler)
    }
    installDetector(mode: detectorMode, classes: detectorClasses, version: detectorVersion, keyLimits: detectorKeyLimits)
  }
  #endif

  /// Registers before the tap starts. A missing or refused model only logs its status; the scan never waits for it.
  private func installDetector(mode: RoomDetectorMode, classes: [RoomDetectorClass]?, version: String?, keyLimits: [String: Int]) {
    guard mode != .off else { return }
    let consumer = RoomDetector(mode: mode, classes: classes, room: latestRoom, modelVersion: version, keyLimits: keyLimits)
    detector = consumer; frameTap.register(consumer)
    frameTap.captureDepth = { [weak consumer] in consumer?.wantsDepth ?? false }  // M9-1d B-shadow: depth copies only while the detector can use them
    #if DEBUG
    consumer.deliver = { [weak self] result in
      DispatchQueue.main.async { [weak self] in
        guard let self, self.phase == .scanning else { return }
        let orientation = self.view.window?.windowScene?.interfaceOrientation ?? .portrait
        let metadata = RoomFrameTap.metadata(session: self.captureView.captureSession.arSession, viewport: self.captureView.bounds.size, orientation: orientation)
        self.detectorOverlay?.update(result, display: metadata?.displayTransform)
      }
    }
    #endif
    // M9-1b1 object crops (test accounts behind ROOM_DETECTOR): only with the detector on, single-room capture only.
    let recorder = RoomCropRecorder(room: latestRoom, clusters: consumer.clusterMailbox, surfaceBoxes: consumer.surfaceBoxMailbox, objectPhotos: surfaceCrops, orientation: { [weak consumer] in consumer?.currentOrientation ?? .portrait })
    cropRecorder = recorder; frameTap.register(recorder)
  }
  private var cropRecorder: RoomCropRecorder?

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

    #if DEBUG
    if detector != nil {
      let overlay = RoomDetectorOverlay(template: labels["detectorStatus"] ?? "", effectiveRate: { [weak self] in self?.frameTap.effectiveRate ?? 2 })
      overlay.translatesAutoresizingMaskIntoConstraints = false
      view.insertSubview(overlay, aboveSubview: captureView); detectorOverlay = overlay
      NSLayoutConstraint.activate([overlay.leadingAnchor.constraint(equalTo: captureView.leadingAnchor),
        overlay.trailingAnchor.constraint(equalTo: captureView.trailingAnchor), overlay.topAnchor.constraint(equalTo: captureView.topAnchor),
        overlay.bottomAnchor.constraint(equalTo: captureView.bottomAnchor)])
    }
    #endif

    // M9-6: transparent, non-interactive, pinned to the capture view; the buttons, the mark overlay and the picker are added later and stay on top.
    if RoomLiveBoxes.detectorEnabled || RoomLiveBoxes.manualEnabled {
      let overlay = RoomLiveBoxOverlay(session: captureView.captureSession.arSession,
        orientation: { [weak self] in self?.view.window?.windowScene?.interfaceOrientation ?? .portrait })
      overlay.translatesAutoresizingMaskIntoConstraints = false
      view.insertSubview(overlay, aboveSubview: captureView); liveOverlay = overlay
      NSLayoutConstraint.activate([overlay.leadingAnchor.constraint(equalTo: captureView.leadingAnchor),
        overlay.trailingAnchor.constraint(equalTo: captureView.trailingAnchor), overlay.topAnchor.constraint(equalTo: captureView.topAnchor),
        overlay.bottomAnchor.constraint(equalTo: captureView.bottomAnchor)])
      if let detector, RoomLiveBoxes.detectorEnabled {
        // Before `start()` (viewDidAppear): a detector nobody watches never runs the live plan.
        detector.setLiveBoxesWanted(true)
        overlay.setDetectorSource(detector.liveBoxMailbox)
        #if DEBUG
        detectorOverlay?.drawsBoxes = false  // the 2D yellow boxes would sit over the white 3D ones; its status label stays
        #endif
      }
    }

    configure(addButton, title: labels["addItem"])
    addButton.isEnabled = false
    addButton.addTarget(self, action: #selector(showMarkPicker), for: .touchUpInside)
    configure(centreButton, title: labels["markCentre"])
    configure(undoButton, title: labels["undo"])
    centreButton.addTarget(self, action: #selector(markCentre), for: .touchUpInside)
    undoButton.addTarget(self, action: #selector(undoMark), for: .touchUpInside)
    centreButton.isHidden = true; undoButton.isHidden = true
    let markActions = UIStackView(arrangedSubviews: [centreButton, undoButton])
    markActions.axis = .horizontal; markActions.spacing = 12; markActions.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(markActions)
    NSLayoutConstraint.activate([markActions.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      markActions.leadingAnchor.constraint(greaterThanOrEqualTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 16),
      markActions.trailingAnchor.constraint(lessThanOrEqualTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -16), centreButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
      undoButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44), addButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)])
    configure(cancelButton, title: labels["cancel"])
    configure(finishButton, title: labels["done"])
    cancelButton.addTarget(self, action: #selector(cancel), for: .touchUpInside)
    finishButton.addTarget(self, action: #selector(finish), for: .touchUpInside)
    let spacer = UIView()
    let controls = UIStackView(arrangedSubviews: [cancelButton, addButton, spacer, finishButton])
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
      markActions.bottomAnchor.constraint(equalTo: statusLabel.topAnchor, constant: -8),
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

  override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
    super.viewWillTransition(to: size, with: coordinator)
    liveOverlay?.setTransitioning(true)
    // `animate` returns false when the completion will not run (no animation): the overlay must not stay hidden.
    if !coordinator.animate(alongsideTransition: nil, completion: { [weak self] _ in self?.liveOverlay?.setTransitioning(false) }) { liveOverlay?.setTransitioning(false) }
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    detector?.setOrientation(view.window?.windowScene?.interfaceOrientation ?? .portrait)
  }

  private func message(_ key: String, name: String = "", surface: String = "") {
    statusLabel.text = (labels[key] ?? "").replacingOccurrences(of: "{name}", with: name).replacingOccurrences(of: "{surface}", with: surface)
    UIAccessibility.post(notification: .announcement, argument: statusLabel.text)
  }
  /// The one mapping from marks to the detector's manual points: the live plan's mailbox and the Done snapshot read exactly the same values (see = get).
  private func manualPoints() -> [DetectorManualPoint] { marks.map { DetectorManualPoint(key: $0.key, position: $0.position) } }
  private func updateMarkCount() {
    // See = get: the live plan drops a detector cluster at a hand-marked item as `manualProximity`, exactly as the Done snapshot does.
    detector?.manualMailbox.offer(manualPoints())
    // M9-6 S3: every manual mark is a surface marker with its key's name from the moment it is placed; undo drops it from this list (it fades out at once).
    if RoomLiveBoxes.manualEnabled {
      liveOverlay?.setManual(marks.map { mark in roomLiveManualBox(mark, label: markKeys.first { $0.key == mark.key }?.name ?? mark.key) })
    }
    colorMarks.offer(marks.map { RoomColorMark(id: $0.id, position: $0.position, normal: $0.hit.normal, kind: $0.hit.kind) })
    configure(addButton, title: (labels["addItem"] ?? "") + (marks.isEmpty ? "" : " (\(marks.count))"))
  }
  @objc private func showMarkPicker() {
    guard phase == .scanning else { return }
    clearMarkMode()
    guard marks.count < 40 else { message("markLimit"); return }
    let panel = RoomMarkPicker(keys: markKeys, labels: labels, pick: { [weak self] key in
      self?.enterMarkMode(key)
    }, close: { [weak self] in self?.clearMarkMode() })
    panel.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(panel); markPanel = panel
    NSLayoutConstraint.activate([panel.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
      panel.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
      panel.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
      panel.heightAnchor.constraint(equalTo: view.safeAreaLayoutGuide.heightAnchor, multiplier: 0.5)])
    UIAccessibility.post(notification: .screenChanged, argument: panel)
  }
  private func enterMarkMode(_ key: RoomMarkKey) {
    guard phase == .scanning else { return }
    clearMarkMode(); selectedMarkKey = key
    let overlay = UIView(); overlay.backgroundColor = .clear; overlay.isOpaque = false
    overlay.isAccessibilityElement = false
    overlay.translatesAutoresizingMaskIntoConstraints = false
    overlay.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(markTap(_:))))
    view.addSubview(overlay); markOverlay = overlay
    NSLayoutConstraint.activate([overlay.leadingAnchor.constraint(equalTo: captureView.leadingAnchor), overlay.trailingAnchor.constraint(equalTo: captureView.trailingAnchor),
      overlay.topAnchor.constraint(equalTo: captureView.topAnchor), overlay.bottomAnchor.constraint(equalTo: captureView.bottomAnchor)])
    // The crosshair is drawn with layers, so it carries no untranslated user-facing string.
    let crosshair = UIView(); crosshair.isUserInteractionEnabled = false; crosshair.isAccessibilityElement = false
    crosshair.translatesAutoresizingMaskIntoConstraints = false
    overlay.addSubview(crosshair)
    NSLayoutConstraint.activate([crosshair.centerXAnchor.constraint(equalTo: overlay.centerXAnchor), crosshair.centerYAnchor.constraint(equalTo: overlay.centerYAnchor), crosshair.widthAnchor.constraint(equalToConstant: 24), crosshair.heightAnchor.constraint(equalToConstant: 24)])
    for rect in [CGRect(x: 0, y: 11, width: 24, height: 2), CGRect(x: 11, y: 0, width: 2, height: 24)] {
      let line = CALayer(); line.frame = rect; line.backgroundColor = UIColor.white.cgColor; line.shadowOpacity = 1; line.shadowRadius = 1
      crosshair.layer.addSublayer(line)
    }
    if let actions = centreButton.superview { view.bringSubviewToFront(actions) }
    centreButton.isHidden = false
    message("markPrompt", name: key.name)
    UIAccessibility.post(notification: .layoutChanged, argument: centreButton)
  }
  private func clearMarkMode() {
    selectedMarkKey = nil
    markOverlay?.removeFromSuperview(); markOverlay = nil
    markPanel?.endEditing(true); markPanel?.removeFromSuperview(); markPanel = nil
    centreButton.isHidden = true
    if phase == .scanning { statusLabel.text = labels["scanning"] }
  }
  @objc private func markTap(_ recognizer: UITapGestureRecognizer) { mark(at: recognizer.location(in: captureView)) }
  @objc private func markCentre() { mark(at: CGPoint(x: captureView.bounds.midX, y: captureView.bounds.midY)) }
  private func mark(at point: CGPoint) {
    guard phase == .scanning, let key = selectedMarkKey else { return }
    guard marks.count < 40 else { message("markLimit"); return }
    let session = captureView.captureSession.arSession
    let orientation = view.window?.windowScene?.interfaceOrientation ?? .portrait
    guard let frame = RoomFrameTap.metadata(session: session, viewport: captureView.bounds.size, orientation: orientation),
      case .normal = frame.trackingState else { message("markSteady"); return }
    let ray = placementRay(screenPoint: point, viewSize: captureView.bounds.size, frame: frame)
    guard [ray.origin.x, ray.origin.y, ray.origin.z, ray.direction.x, ray.direction.y, ray.direction.z].allSatisfy({ $0.isFinite }) else { message("markMiss"); return }
    let snapshot = latestRoom.peek().map { PlacementRoom($0) }
    let captured = CapturedRoomSurfacePlacer().place(ray, snapshot: snapshot)
    let query = ARRaycastQuery(origin: ray.origin, direction: ray.direction, allowing: .estimatedPlane, alignment: .any)
    let arPoint = session.raycast(query).first.map { simd_float3($0.worldTransform.columns.3.x, $0.worldTransform.columns.3.y, $0.worldTransform.columns.3.z) }
    let fallback = arPoint.flatMap { snapshot?.snap($0, origin: ray.origin) }
    guard let hit = captured ?? fallback else { message("markMiss"); return }
    guard placementAllows(anchors: key.anchors, surface: hit.kind) else {
      let surfaces = key.anchors.compactMap { labels["surface" + $0.lowercased().capitalized] }.joined(separator: ", ")
      message("markAnchor", name: key.name, surface: surfaces); return
    }
    let delta = captured.flatMap { captured in arPoint.map { simd_distance(captured.worldPoint, $0) * 100 } }
    marks.append(RoomMark(key: key.key, hit: hit, position: hit.worldPoint, arDeltaCm: delta))
    clearMarkMode()
    #if DEBUG
    let arSurface = fallback?.kind.rawValue ?? (arPoint == nil ? "unavailable" : "unsnapped")
    NSLog("Room mark %ld method=%@ surface=%@ arSurface=%@ arDeltaCm=%@ point=(%.3f,%.3f,%.3f)", marks.count - 1,
      hit.method.rawValue, hit.kind.rawValue, arSurface, delta.map { String($0) } ?? "unavailable", hit.worldPoint.x, hit.worldPoint.y, hit.worldPoint.z)
    #endif
    updateMarkCount()
    message("markAdded", name: key.name, surface: labels["surface" + hit.kind.rawValue.capitalized] ?? "")
    UIImpactFeedbackGenerator(style: .light).impactOccurred()
    undoTimer?.invalidate(); undoButton.isHidden = false
    let timer = Timer(timeInterval: 5, repeats: false) { [weak self] _ in
      MainActor.assumeIsolated { self?.undoButton.isHidden = true; self?.undoTimer = nil }
    }
    undoTimer = timer
    RunLoop.main.add(timer, forMode: .common)
  }
  @objc private func undoMark() {
    guard phase == .scanning, !undoButton.isHidden else { return }
    _ = marks.popLast(); updateMarkCount(); undoTimer?.invalidate(); undoTimer = nil; undoButton.isHidden = true
  }
  private func reseatMarks(_ room: CapturedRoom) {
    let snapshot = PlacementRoom(room)
    let matches = matchRoomWalls(live: liveWalls, processed: snapshot.walls)
    let fit = fitRoomWalls(matches)
    for index in marks.indices {
      let mark = marks[index]
      #if DEBUG
      var lookup: PlacementWallLookup = .none
      #endif
      if mark.hit.kind == .wall {
        let selection = placementWallMatch(mark.position, surfaceId: mark.hit.surfaceId?.uuidString, live: liveWalls, matches: matches)
        let match = selection.match
        #if DEBUG
        lookup = selection.lookup
        #endif
        let (point, reseated) = reseatPlacementWall(mark.position, match: match, fit: fit)
        marks[index].position = point; marks[index].reseated = reseated
        if let view = mark.view, let fit { marks[index].view = placementFitDirection(view, fit: fit) }
      } else {
        var point = fit.map { placementFitPoint(mark.position, fit: $0) } ?? mark.position
        point.y = mark.hit.kind == .floor ? snapshot.floor : snapshot.ceiling
        marks[index].position = point; marks[index].reseated = fit != nil
        if let view = mark.view, let fit { marks[index].view = placementFitDirection(view, fit: fit) }
      }
      #if DEBUG
      NSLog("Room mark %ld method=%@ wallLookup=%@ reseated=%d matches=%ld byIdentifier=%ld", index, mark.hit.method.rawValue,
        lookup.rawValue, marks[index].reseated ? 1 : 0, matches.count, matches.filter { $0.byIdentifier }.count)
      #endif
    }
  }

  private func configure(_ button: UIButton, title: String?) {
    button.setTitle(title, for: .normal)
    button.accessibilityLabel = title
    button.titleLabel?.font = UIFontMetrics(forTextStyle: .body).scaledFont(
      for: .systemFont(ofSize: 17, weight: .semibold), maximumPointSize: 17 * 1.6
    )
    button.titleLabel?.numberOfLines = 0
    button.titleLabel?.textAlignment = .center
    button.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)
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
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.end(.failure("INTERRUPTED")) }
    }
    sceneActivation.wait(for: scene) { [weak self] foreground in
      guard let self, self.phase == .ready else { return }
      guard foreground else {
        self.end(.failure("INTERRUPTED"))
        return
      }
      self.previousIdleTimerDisabled = UIApplication.shared.isIdleTimerDisabled
      UIApplication.shared.isIdleTimerDisabled = true
      self.phase = .scanning
      self.addButton.isEnabled = !self.markKeys.isEmpty
      self.scanStartedAt = CACurrentMediaTime()
      self.captureView.captureSession.run(configuration: RoomCaptureSession.Configuration())
      self.frameTap.start(session: self.captureView.captureSession.arSession) { [weak self] in
        self?.phase == .scanning
      }
      self.detector?.setOrientation(self.view.window?.windowScene?.interfaceOrientation ?? .portrait)
      self.detector?.start()
      self.liveOverlay?.start()
      #if DEBUG
      self.probe?.start(tap: self.frameTap, session: self.captureView.captureSession.arSession) { [weak self] in self?.phase == .scanning }
      #endif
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
      stopFrameSampling()
      liveDisplayStats = liveOverlay?.statsJSON  // before stop() discards the overlay
      liveOverlay?.stop(); liveOverlay = nil
      #if DEBUG
      detectorOverlay?.stop(); detectorOverlay = nil
      #endif
      detectorManualPoints = manualPoints()
      detector?.finishSampling()
      clearMarkMode(); addButton.isEnabled = false
      undoTimer?.invalidate(); undoTimer = nil; undoButton.isHidden = true
      finishButton.isEnabled = false
      statusLabel.text = labels["processing"]
      UIAccessibility.post(notification: .announcement, argument: statusLabel.text)
      if detector != nil {
        frameTap.whenIdle { [weak self] in
          guard let self, self.phase == .processing else { return }
          self.frozenLiveRoom = self.latestRoom.close()
          if let live = self.frozenLiveRoom { self.liveWalls = placementWalls(live); self.liveOpenings = placementOpenings(live) }
          #if DEBUG
          self.probe?.snapshotMesh(session: self.captureView.captureSession.arSession)
          #endif
          // The snapshot comes before stop, so its marks are in place before didPresent reseats them.
          self.takeDetectorSnapshot()
        }
        return
      }
      frozenLiveRoom = latestRoom.close()
      if let live = frozenLiveRoom { liveWalls = placementWalls(live); liveOpenings = placementOpenings(live) }
      #if DEBUG
      probe?.snapshotMesh(session: captureView.captureSession.arSession)
      #endif
      captureView.captureSession.stop()
    case .preview:
      guard let room = processedRoom, let session = frozenSession else { return }
      finishButton.isEnabled = false
      // The raw-scan detector block is the snapshot stored at Done.
      frameTap.whenIdle { [weak self] in
        guard let self, self.phase == .preview else { return }
        self.finishPreview(room, session: session)
      }
    default: break
    }
  }

  /// Level setups build their grid output off main (tap queue) before the scan completes; everything else completes at once.
  private func finishPreview(_ room: CapturedRoom, session: [String: Any]) {
    #if DEBUG
    if let probe, probe.levelEnabled {
      probe.buildLevel(live: frozenLiveRoom, liveWalls: liveWalls, processed: room) { [weak self] in
        guard let self, self.phase == .preview else { return }
        self.completeScan(room, session: session)
      }
      return
    }
    #endif
    completeScan(room, session: session)
  }

  /// Stops the session once the detector queue answers, or after 3 s so a slow model load never holds the scan.
  /// A late answer still feeds the raw-scan log (marked `late`), and its marks only while processing has not
  /// presented yet; marks arriving after that are dropped and counted in the log.
  private func takeDetectorSnapshot() {
    guard let detector else { captureView.captureSession.stop(); return }
    let token = UUID()
    detectorSnapshotToken = token
    let liveObjects = frozenLiveRoom.map(roomCropObjects) ?? []
    detector.snapshot(manual: detectorManualPoints, liveWalls: liveWalls, liveOpenings: liveOpenings, liveObjects: liveObjects,
      placementRoom: frozenLiveRoom.map(PlacementRoom.init)) { [weak self] snapshot in
      DispatchQueue.main.async { [weak self] in
        guard let self, self.phase == .processing || self.phase == .preview else { return }
        var json = snapshot.json
        if self.detectorSnapshotLate { json?["late"] = true }
        // M9-6: the live display's own numbers (ticks, alignment, thermal); a scan without the detector has no block, so none are recorded.
        if let display = self.liveDisplayStats, let clean = detectorJSONValue(display) as? [String: Any] { json?["liveDisplay"] = clean }
        if self.phase == .processing {
          // Wall resolution already ran in the ranking (`unplaceable`); this only drops nonfinite leftovers.
          let marks = snapshot.eligible.compactMap { detectorRoomMark($0, liveWalls: self.liveWalls) }
          if marks.count < snapshot.eligible.count { json?["marksNonfinite"] = snapshot.eligible.count - marks.count }
          self.detectedMarks = marks
          self.surfaceSuggestions = snapshot.surface
          self.surfaceMerged = snapshot.surfaceMerged
        } else {
          json?["lateMarksDropped"] = snapshot.eligible.count
          json?["lateSurfaceDropped"] = snapshot.surface.count
          NSLog("Room detector snapshot arrived after preview; %ld marks dropped", snapshot.eligible.count)
        }
        self.detectorResult = json
        self.stopAfterSnapshot(token)
      }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
      guard let self, self.detectorSnapshotToken == token else { return }
      NSLog("Room detector snapshot is late; stopping the session first")
      self.detectorSnapshotLate = true
      self.stopAfterSnapshot(token)
    }
  }
  private func stopAfterSnapshot(_ token: UUID) {
    guard detectorSnapshotToken == token else { return }
    detectorSnapshotToken = nil
    if phase == .processing { captureView.captureSession.stop() }
  }

  private func completeScan(_ room: CapturedRoom, session: [String: Any]) {
    var result = RoomCaptureSerializer.serialize(room, session: session)
    let colors = colorSampler?.result(live: frozenLiveRoom, processed: room, marks: marks) ?? RoomColorResult()
    for index in marks.indices { marks[index].colorHex = colors.marks[marks[index].id]?.hex }
    result = applyRoomColors(result: result, colors: colors)
    let finiteMarks = marks.filter { $0.isFinite }
    let droppedMarks = marks.count - finiteMarks.count
    if droppedMarks > 0 { NSLog("Room marks dropped nonfinite: %ld", droppedMarks) }
    result["marks"] = finiteMarks.map { $0.json }
    // Keys, counts, sizes and a room-local x/z per item (cm; the review plan's frame, never a session or absolute point; M9-1f rev 3). A block
    // that is not valid JSON is dropped, never the scan.
    let laneRows = detectorSurfaceRoomLocal(surfaceSuggestions, floors: result["floors"])
    if !laneRows.isEmpty, JSONSerialization.isValidJSONObject(laneRows) { result["surfaceSuggestions"] = laneRows }
    // Numbers and class names only (< 1 MB); never pixels. A bad block is dropped, never the scan.
    if var detectorResult {
      let matches = matchRoomWalls(live: liveWalls, processed: PlacementRoom(room).walls)
      let fit = fitRoomWalls(matches)
      let mapping = frozenLiveRoom.map { roomCropProcessedIds(live: roomCropObjects($0), processed: roomCropObjects(room), liveWalls: liveWalls, processedWalls: placementWalls(room)) } ?? [:]
      detectorResult = detectorFinishBlock(detectorResult, matches: matches, fit: fit, liveToProcessed: mapping)
      result["detector"] = detectorBoundedJSON(detectorResult)
    } else if detector != nil {
      // Confirm came before a late snapshot: say so instead of leaving the block silently empty.
      result["detector"] = ["status": "SNAPSHOT_LATE", "late": true]
    }
    #if DEBUG
    if let probe { result["probe"] = probe.result(live: liveWalls, processed: room) }
    #endif
    // Valid JSON is judged once. DEBUG: with the level grid set aside (it was validated off main where it was built);
    // an invalid probe or detector is removed instead of failing the scan. Release: an invalid detector block is removed,
    // never the scan.
    let valid: Bool
    #if DEBUG
    let checked = levelScanResultForStorage(result)
    result = checked.result
    valid = checked.valid
    if !checked.removed.isEmpty { NSLog("Room scan debug keys removed (invalid JSON): %ld", checked.removed.count) }
    #else
    if !JSONSerialization.isValidJSONObject(result) { result.removeValue(forKey: "detector") }
    valid = JSONSerialization.isValidJSONObject(result)
    #endif
    guard valid else {
      end(.failure("PROCESSING_FAILED")); return
    }
    // The raw scan keeps the full result; the copy that goes to JS never carries the debug height grid.
    let rawScan = try? RoomScanStore.save(ownerKey, json: result)
    // Only the clusters that became detected marks of this scan keep their GEN views.
    let markClusters = Set(finiteMarks.filter { $0.origin == .detected }.compactMap(\.clusterId))
    // M9-1f: only the lane items that are in the final result keep their thumbnails.
    let surfaceItemIds = Set(surfaceSuggestions.flatMap { ($0["items"] as? [[String: Any]] ?? []).compactMap { $0["id"] as? String } })
    cropRecorder?.commit(live: frozenLiveRoom, processed: room, ownerKey: ownerKey, scanId: rawScan?["id"] as? String, detectedClusterIds: markClusters, surfaceIds: surfaceItemIds, surfaceMerged: surfaceMerged)
    if rawScan == nil { NSLog("Room scan could not be stored; continuing to review") }
    var bridged = result
    #if DEBUG
    bridged = levelBridgeCopy(result)
    #endif
    end(.success(bridged, rawScan: rawScan))
  }

  private func stopFrameSampling() {
    frameTap.stop()
    #if DEBUG
    configurationCheck?.cancel(); configurationCheck = nil
    probe?.stop(tap: frameTap)
    #endif
  }

  #if DEBUG
  nonisolated func captureSession(_ session: RoomCaptureSession, didStartWith configuration: RoomCaptureSession.Configuration) {
    DispatchQueue.main.async { [weak self] in
      guard let self, self.phase == .scanning, let probe = self.probe else { return }
      // A second start is a RoomPlan restart: the level probe flags it and stops folding frames in.
      if self.probeDidStart { probe.recordRestart(); return }
      self.probeDidStart = true
      probe.didStart(session: self.captureView.captureSession.arSession)
      let check = DispatchWorkItem { [weak self] in
        guard let self, self.phase == .scanning else { return }
        self.probe?.recordConfiguration(self.captureView.captureSession.arSession)
      }
      self.configurationCheck = check
      DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: check)
    }
  }
  #endif

  nonisolated func captureSession(_ session: RoomCaptureSession, didUpdate room: CapturedRoom) {
    latestRoom.offer(room)
  }

  nonisolated func captureView(shouldPresent roomDataForProcessing: CapturedRoomData, error: Error?) -> Bool {
    // The return value is synchronous. UIKit/state are always accessed on the main queue.
    let decide = {
      MainActor.assumeIsolated { () -> Bool in
        guard self.phase == .processing else { return false }
        if let error {
          #if DEBUG
          self.probe?.recordError(code: (error as NSError).code, roomPlanCode: roomPlanCaptureErrorCode(error))
          #endif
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
        #if DEBUG
        self.probe?.recordError(code: (error! as NSError).code, roomPlanCode: roomPlanCaptureErrorCode(error))
        #endif
        self.end(.failure("PROCESSING_FAILED"))
        return
      }
      #if DEBUG
      self.probe?.didProcess()
      #endif
      // Manual marks keep the first of the detectorMarkLimit slots; the snapshot already counted them.
      self.marks.append(contentsOf: self.detectedMarks.prefix(max(0, detectorMarkLimit - self.marks.count)))
      self.detectedMarks.removeAll()
      self.reseatMarks(processedResult)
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
    #if DEBUG
    let numericCode = error.map { ($0 as NSError).code }
    let roomPlanCode = roomPlanCaptureErrorCode(error)
    #endif
    DispatchQueue.main.async { [weak self] in
      guard let self, self.phase != .ended else { return }
      #if DEBUG
      if let numericCode { self.probe?.recordError(code: numericCode, roomPlanCode: roomPlanCode) }
      #endif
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
    #if DEBUG
    probe?.recordInstructionTransition()
    #endif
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
    // Invalidate both timers before stop can trigger any delegate callback.
    stopFrameSampling()
    detector?.stop(); detector = nil
    detectorManualPoints.removeAll(); detectorResult = nil; detectedMarks.removeAll(); surfaceSuggestions.removeAll(); surfaceMerged.removeAll(); detectorSnapshotToken = nil
    detectorSnapshotLate = false
    liveOverlay?.stop(); liveOverlay = nil; liveDisplayStats = nil
    #if DEBUG
    detectorOverlay?.stop(); detectorOverlay = nil
    probe?.releaseLevel()
    #endif
    cropRecorder?.discard(); cropRecorder = nil
    if let sampler = colorSampler { frameTap.clearColorSampler(sampler) }
    clearMarkMode(); marks.removeAll(); colorMarks.offer([]); frozenLiveRoom = nil
    undoTimer?.invalidate(); undoTimer = nil
    undoButton.isHidden = true; addButton.isEnabled = false
    _ = latestRoom.close(); liveWalls.removeAll(); liveOpenings.removeAll()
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
