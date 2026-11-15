import ARKit
import RoomPlan
import UIKit

// M9-2 N5 (docs/tasks/mobile/M9-2-home-capture-detector-spec.md rev 5, D4): the "Eşya ekle" mark flow of the home scan (picker, mark mode with a crosshair, "Ortala",
// "Geri al", the 40-mark limit, the 5 s undo and the anchor checks) written anew against the same shared placement functions the single-room host uses
// (`placementRay`, `CapturedRoomSurfacePlacer`, `placementAllows`), so the reviewed single-room path stays untouched (consolidation is C1). It exists only while the
// home detector runs (this round, Q1 (a)). The host places the three buttons in its bottom stack; the flow owns their state. Marks are plain numbers in the open
// room's own ARKit frame; every change goes to the coordinator, which feeds the detector's manual mailbox and the live overlay through one mapping. Nothing is stored.

@MainActor
final class RoomMarkFlow {
  private let addButton = UIButton(type: .system)
  private let centreButton = UIButton(type: .system)
  private let undoButton = UIButton(type: .system)
  private let keys: [RoomMarkKey]
  private let labels: [String: String]
  /// A message for the host's status line; nil restores the room's own status.
  private let message: (String?) -> Void
  /// Called with the whole list after every mark and every undo, the only places `marks` changes while scanning.
  private let onChange: ([RoomMark]) -> Void
  private var session: ARSession?
  private weak var captureView: UIView?
  private weak var hostView: UIView?
  private var mailbox: LiveRoomMailbox?
  private var orientation: (() -> UIInterfaceOrientation)?
  private var marks: [RoomMark] = []
  private var selectedKey: RoomMarkKey?
  private var markOverlay: UIView?
  private var panel: RoomMarkPicker?
  private var undoTimer: Timer?
  private var active = false

  /// The three buttons the host places: add, centre, undo.
  var controls: [UIView] { [addButton, centreButton, undoButton] }

  init(keys: [RoomMarkKey], labels: [String: String], message: @escaping (String?) -> Void, onChange: @escaping ([RoomMark]) -> Void) {
    self.keys = keys; self.labels = labels; self.message = message; self.onChange = onChange
    configure(addButton, title: labels["addItem"] ?? "addItem")
    configure(centreButton, title: labels["markCentre"] ?? "markCentre")
    configure(undoButton, title: labels["undo"] ?? "undo")
    addButton.isEnabled = false
    addButton.addTarget(self, action: #selector(showPicker), for: .touchUpInside)
    centreButton.addTarget(self, action: #selector(markCentre), for: .touchUpInside)
    undoButton.addTarget(self, action: #selector(undoMark), for: .touchUpInside)
    centreButton.isHidden = true; undoButton.isHidden = true
    for button in [addButton, centreButton, undoButton] { button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true }
  }

  // MARK: Run

  /// A new room: empty marks, the add button live (only with mark keys).
  func begin(session: ARSession, captureView: UIView, in view: UIView, mailbox: LiveRoomMailbox, orientation: @escaping () -> UIInterfaceOrientation) {
    reset()
    self.session = session; self.captureView = captureView; hostView = view; self.mailbox = mailbox; self.orientation = orientation
    active = true
    addButton.isEnabled = !keys.isEmpty
    refreshTitle()
  }

  /// The room's scan ends: mark mode closes, the controls go quiet, and the marks (the room's own frame) are returned for the freeze.
  func end() -> [RoomMark] {
    let result = marks
    reset()
    return result
  }

  func discard() { reset() }

  private func reset() {
    active = false
    clearMarkMode()
    undoTimer?.invalidate(); undoTimer = nil
    undoButton.isHidden = true; addButton.isEnabled = false
    marks.removeAll()
    refreshTitle()
    session = nil; mailbox = nil; orientation = nil
  }

  // MARK: Messages

  /// A missing label falls back to its key (like the host's `text()`), so a title or an announcement is never empty.
  private func text(_ key: String, name: String = "", surface: String = "") -> String {
    (labels[key] ?? key).replacingOccurrences(of: "{name}", with: name).replacingOccurrences(of: "{surface}", with: surface)
  }

  private func say(_ key: String, name: String = "", surface: String = "") {
    message(text(key, name: name, surface: surface))
  }

  private func refreshTitle() {
    configure(addButton, title: (labels["addItem"] ?? "addItem") + (marks.isEmpty ? "" : " (\(marks.count))"))
  }

  private func configure(_ button: UIButton, title: String?) {
    button.setTitle(title, for: .normal)
    button.accessibilityLabel = title
    button.titleLabel?.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: 15, weight: .semibold), maximumPointSize: 24)
    button.titleLabel?.adjustsFontForContentSizeCategory = true
    button.titleLabel?.numberOfLines = 0
    button.titleLabel?.textAlignment = .center
    button.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)
  }

  // MARK: Picker and mark mode

  @objc private func showPicker() {
    guard active, let view = hostView else { return }
    clearMarkMode()
    guard marks.count < homeRoomManualMarkLimit else { say("markLimit"); return }
    let picker = RoomMarkPicker(keys: keys, labels: labels, pick: { [weak self] key in self?.enterMarkMode(key) }, close: { [weak self] in self?.clearMarkMode() })
    picker.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(picker); panel = picker
    NSLayoutConstraint.activate([picker.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
      picker.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
      picker.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
      picker.heightAnchor.constraint(equalTo: view.safeAreaLayoutGuide.heightAnchor, multiplier: 0.5)])
    UIAccessibility.post(notification: .screenChanged, argument: picker)
  }

  private func enterMarkMode(_ key: RoomMarkKey) {
    guard active, let view = hostView, let captureView else { return }
    clearMarkMode(); selectedKey = key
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
    NSLayoutConstraint.activate([crosshair.centerXAnchor.constraint(equalTo: overlay.centerXAnchor), crosshair.centerYAnchor.constraint(equalTo: overlay.centerYAnchor),
      crosshair.widthAnchor.constraint(equalToConstant: 24), crosshair.heightAnchor.constraint(equalToConstant: 24)])
    for rect in [CGRect(x: 0, y: 11, width: 24, height: 2), CGRect(x: 11, y: 0, width: 2, height: 24)] {
      let line = CALayer(); line.frame = rect; line.backgroundColor = UIColor.white.cgColor; line.shadowOpacity = 1; line.shadowRadius = 1
      crosshair.layer.addSublayer(line)
    }
    centreButton.isHidden = false
    say("markPrompt", name: key.name)
    UIAccessibility.post(notification: .layoutChanged, argument: centreButton)
  }

  private func clearMarkMode() {
    selectedKey = nil
    markOverlay?.removeFromSuperview(); markOverlay = nil
    panel?.endEditing(true); panel?.removeFromSuperview(); panel = nil
    centreButton.isHidden = true
    if active { message(nil) }
  }

  @objc private func markTap(_ recognizer: UITapGestureRecognizer) {
    guard let captureView else { return }
    mark(at: recognizer.location(in: captureView))
  }

  @objc private func markCentre() {
    guard let captureView else { return }
    mark(at: CGPoint(x: captureView.bounds.midX, y: captureView.bounds.midY))
  }

  // MARK: Placement

  private func mark(at point: CGPoint) {
    guard active, let key = selectedKey, let session, let captureView, let orientation else { return }
    guard marks.count < homeRoomManualMarkLimit else { say("markLimit"); return }
    guard let frame = RoomFrameTap.metadata(session: session, viewport: captureView.bounds.size, orientation: orientation()),
      case .normal = frame.trackingState else { say("markSteady"); return }
    let ray = placementRay(screenPoint: point, viewSize: captureView.bounds.size, frame: frame)
    guard [ray.origin.x, ray.origin.y, ray.origin.z, ray.direction.x, ray.direction.y, ray.direction.z].allSatisfy({ $0.isFinite }) else { say("markMiss"); return }
    let snapshot = mailbox?.peek().map { PlacementRoom($0) }
    let captured = CapturedRoomSurfacePlacer().place(ray, snapshot: snapshot)
    let query = ARRaycastQuery(origin: ray.origin, direction: ray.direction, allowing: .estimatedPlane, alignment: .any)
    let arPoint = session.raycast(query).first.map { simd_float3($0.worldTransform.columns.3.x, $0.worldTransform.columns.3.y, $0.worldTransform.columns.3.z) }
    let fallback = arPoint.flatMap { snapshot?.snap($0, origin: ray.origin) }
    guard let hit = captured ?? fallback else { say("markMiss"); return }
    guard placementAllows(anchors: key.anchors, surface: hit.kind) else {
      let surfaces = key.anchors.map { labels["surface" + $0.lowercased().capitalized] ?? $0.lowercased() }.joined(separator: ", ")
      say("markAnchor", name: key.name, surface: surfaces); return
    }
    let delta = captured.flatMap { captured in arPoint.map { simd_distance(captured.worldPoint, $0) * 100 } }
    marks.append(RoomMark(key: key.key, hit: hit, position: hit.worldPoint, arDeltaCm: delta))
    clearMarkMode()
    refreshTitle()
    onChange(marks)
    say("markAdded", name: key.name, surface: labels["surface" + hit.kind.rawValue.capitalized] ?? hit.kind.rawValue)
    UIImpactFeedbackGenerator(style: .light).impactOccurred()
    undoTimer?.invalidate(); undoButton.isHidden = false
    let timer = Timer(timeInterval: 5, repeats: false) { [weak self] _ in
      MainActor.assumeIsolated { self?.undoButton.isHidden = true; self?.undoTimer = nil }
    }
    undoTimer = timer
    RunLoop.main.add(timer, forMode: .common)
  }

  @objc private func undoMark() {
    guard active, !undoButton.isHidden else { return }
    _ = marks.popLast()
    refreshTitle()
    onChange(marks)
    undoTimer?.invalidate(); undoTimer = nil
    undoButton.isHidden = true
  }
}
