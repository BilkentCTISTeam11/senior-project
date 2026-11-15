import ARKit
import os
import QuartzCore
import UIKit

// M9-6 S1-view: the transparent, non-interactive view that draws the live 3D boxes and manual markers over `RoomCaptureView` (spec 4.4).
// It reads the camera POSE only (`FrameMetadata` numbers and `ARCamera.projectPoint`): never `capturedImage`, depth, the screen contents or a snapshot, and it
// stores nothing. Compiled in Release. It knows nothing of `RoomCaptureHost`, so `HomeCaptureHost` can reuse it (S2).

/// `CADisplayLink` retains its target: this proxy holds the overlay weakly, so a forgotten `stop()` cannot leak it.
private final class RoomLiveDisplayLinkProxy: NSObject {
  weak var target: RoomLiveBoxOverlay?
  @objc func tick(_ link: CADisplayLink) { MainActor.assumeIsolated { target?.tick(link) } }
}

private let roomLiveMaxTracks = 120
private let roomLiveDashed: [NSNumber] = [6, 4]
private let roomLiveDotted: [NSNumber] = [1.5, 3.5]

@MainActor
final class RoomLiveBoxOverlay: UIView {
  private final class TrackLayers {
    let container = CALayer()
    let under = CAShapeLayer()
    let stroke = CAShapeLayer()
    let dot = CAShapeLayer()
    var style: RoomLiveBoxStyle = .solid
    init() {
      for shape in [under, stroke] {
        shape.fillColor = nil; shape.lineCap = .round; shape.lineJoin = .round
        container.addSublayer(shape)
      }
      under.strokeColor = UIColor.black.withAlphaComponent(0.35).cgColor
      stroke.strokeColor = UIColor.white.cgColor
      dot.fillColor = UIColor.white.cgColor; dot.strokeColor = UIColor.black.withAlphaComponent(0.35).cgColor; dot.lineWidth = 1.5
      container.addSublayer(dot)
      container.isHidden = true; dot.isHidden = true
    }
  }
  private final class ChipView: UIView {
    let label = UILabel()
    var shownText = ""
    init() {
      super.init(frame: .zero)
      isUserInteractionEnabled = false; isHidden = true
      layer.cornerRadius = 8; layer.masksToBounds = true
      label.textColor = .white; label.numberOfLines = 1; label.lineBreakMode = .byTruncatingTail
      addSubview(label)
    }
    required init?(coder: NSCoder) { nil }
  }

  private static let signposter = OSSignposter(subsystem: "com.keyif.capabilities", category: "RoomLiveBoxes")
  private let session: ARSession
  private let interfaceOrientation: () -> UIInterfaceOrientation
  private var source: DetectorLiveBoxMailbox?
  private var manualBoxes: [RoomLiveBox] = []
  private var tracker = RoomLiveBoxTracker()
  private var link: CADisplayLink?
  private var running = false
  private var transitioning = false
  private var linkThermal: RoomFrameThermalState = .nominal
  private var pool: [TrackLayers] = []
  private var chipViews: [ChipView] = []
  private var chipIds: [String] = []
  private var lastTick: Double?
  private var lastAlignment: Double = -.infinity
  // Statistics (numbers only; read by the host into `liveDisplay` before `stop()`).
  private var ticks = 0
  private var tickMs = RoomLiveSampler(cap: 2000)
  private var alignPt = RoomLiveSampler(cap: 2000)
  private var chipsMax = 0
  private var thermalPausedSeconds = 0.0
  private var transitions = 0

  init(session: ARSession, orientation: @escaping () -> UIInterfaceOrientation) {
    self.session = session; interfaceOrientation = orientation
    super.init(frame: .zero)
    isUserInteractionEnabled = false; isOpaque = false; backgroundColor = .clear
    // Hidden from VoiceOver, like the DEBUG overlay: a box coming and going each second would flood it (spec 7).
    isAccessibilityElement = false; accessibilityElementsHidden = true
    clipsToBounds = true
  }
  required init?(coder: NSCoder) { nil }

  /// The detector's live plan boxes; nil for an account without the detector (manual markers still draw). A new source restarts the generation count.
  func setDetectorSource(_ mailbox: DetectorLiveBoxMailbox?) {
    source = mailbox
    tracker.reset()
    if !manualBoxes.isEmpty { tracker.setManual(manualBoxes, now: CACurrentMediaTime()) }
    resume()
  }
  /// The host's manual marks, whole list each time: a new one appears at once, a removed one (undo) leaves at once.
  func setManual(_ boxes: [RoomLiveBox]) {
    manualBoxes = boxes
    tracker.setManual(boxes, now: CACurrentMediaTime())
    resume()
  }
  /// Rotation: nothing is drawn while the interface turns (the view has its final size while RoomPlan still animates).
  func setTransitioning(_ value: Bool) {
    guard value != transitioning else { return }
    transitioning = value
    if value { transitions += 1; render(RoomLiveFrame()); hideChips() }
    resume()
  }

  func start() {
    guard !running else { return }
    running = true
    let proxy = RoomLiveDisplayLinkProxy()
    proxy.target = self
    let link = CADisplayLink(target: proxy, selector: #selector(RoomLiveDisplayLinkProxy.tick(_:)))
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 15, maximum: 30, preferred: 30)
    link.add(to: RunLoop.main, forMode: .common)
    self.link = link
    resume()
  }
  /// Idempotent: invalidates the link, empties the pools and leaves the view hierarchy.
  func stop() {
    guard running || link != nil || superview != nil else { return }
    running = false
    link?.invalidate(); link = nil
    pool.forEach { $0.container.removeFromSuperlayer() }; pool.removeAll()
    chipViews.forEach { $0.removeFromSuperview() }; chipViews.removeAll(); chipIds.removeAll()
    removeFromSuperview()
  }

  /// `{ ticks, tickMs, tracksMax, chipsMax, appeared, left, snaps, handovers, alignPt, thermalPausedSeconds, transitions }` (spec 8.3).
  var statsJSON: [String: Any] {
    var json = tracker.stats.json
    json["ticks"] = ticks; json["tickMs"] = tickMs.latencyJSON; json["chipsMax"] = chipsMax
    json["alignPt"] = ["p95": alignPt.percentile(0.95) as Any? ?? NSNull(), "max": alignPt.count == 0 ? NSNull() as Any : alignPt.maxValue as Any, "n": alignPt.count] as [String: Any]
    json["thermalPausedSeconds"] = (thermalPausedSeconds * 10).rounded() / 10; json["transitions"] = transitions
    return json
  }

  /// Runs while there is something to show: a detector source, a manual marker, or a track still fading out.
  private func resume() { link?.isPaused = !(source != nil || !manualBoxes.isEmpty || tracker.trackCount > 0) }

  fileprivate func tick(_ link: CADisplayLink) {
    guard running else { return }
    let signpost = Self.signposter.beginInterval("liveBoxTick")
    let start = CACurrentMediaTime()
    defer { Self.signposter.endInterval("liveBoxTick", signpost) }
    let thermal = RoomFrameTap.thermal
    let dt = lastTick.map { min(1, max(0, start - $0)) } ?? 0
    lastTick = start
    if thermal == .serious || thermal == .critical { thermalPausedSeconds += dt }
    if thermal != linkThermal {
      linkThermal = thermal
      switch thermal {
      case .critical: link.preferredFrameRateRange = CAFrameRateRange(minimum: 1, maximum: 1, preferred: 1)
      case .serious: link.preferredFrameRateRange = CAFrameRateRange(minimum: 10, maximum: 15, preferred: 15)
      default: link.preferredFrameRateRange = CAFrameRateRange(minimum: 15, maximum: 30, preferred: 30)
      }
    }
    guard !transitioning, bounds.width > 0, bounds.height > 0 else { return }
    var drawn: RoomLiveFrame?
    // One frame per tick, released at the end of this block: only numbers leave it.
    autoreleasepool {
      guard let arFrame = session.currentFrame else { return }
      let orientation = interfaceOrientation()
      guard let meta = RoomFrameTap.metadata(frame: arFrame, viewport: bounds.size, orientation: orientation) else { return }
      if let latest = source?.peek() { tracker.apply(generation: latest.generation, output: latest.output, now: start) }
      var trackingNormal = false
      if case .normal = meta.trackingState { trackingNormal = true }
      let views = tracker.tick(now: start, trackingNormal: trackingNormal, reduceMotion: UIAccessibility.isReduceMotionEnabled, thermal: thermal)
      let camera = RoomLiveBoxCamera(transform: meta.cameraTransform, intrinsics: meta.intrinsics,
        imageResolution: SIMD2(Float(meta.imageResolution.width), Float(meta.imageResolution.height)), display: meta.displayTransform, viewport: bounds.size)
      let frame = roomLiveFrame(views, camera: camera, thermal: thermal, previousChips: chipIds, now: start)
      drawn = frame
      // Alignment (numbers only), once a second: the nearest visible box's centre by our projection against ARKit's own `projectPoint` of the same frame.
      if start - lastAlignment >= 1, let nearest = frame.tracks.filter({ $0.view.opacity >= 0.5 && $0.view.box.kind != .manual })
        .min(by: { simd_distance(camera.position, $0.view.box.center) < simd_distance(camera.position, $1.view.box.center) }),
        let ours = roomLiveViewPoint(nearest.view.box.center, camera: camera) {
        lastAlignment = start
        let theirs = arFrame.camera.projectPoint(nearest.view.box.center, orientation: orientation, viewportSize: bounds.size)
        let delta = Double(hypot(ours.x - theirs.x, ours.y - theirs.y))
        alignPt.add(delta)
        #if DEBUG
        if alignPt.count == 1 { NSLog("Live box alignment delta %.2f pt (first sample)", delta) }
        #endif
      }
    }
    render(drawn ?? RoomLiveFrame())
    ticks += 1
    tickMs.add((CACurrentMediaTime() - start) * 1000)
    resume()
  }

  // MARK: Layers

  private func render(_ frame: RoomLiveFrame) {
    CATransaction.begin(); CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    let darker = UIAccessibility.isDarkerSystemColorsEnabled
    let count = min(frame.tracks.count, roomLiveMaxTracks)
    while pool.count < count { let layers = TrackLayers(); layer.addSublayer(layers.container); pool.append(layers) }
    for (index, layers) in pool.enumerated() {
      guard index < count else { layers.container.isHidden = true; continue }
      let track = frame.tracks[index]
      let manual = track.view.box.kind == .manual
      layers.container.isHidden = false
      layers.container.opacity = track.view.opacity
      let path = CGMutablePath()
      for (a, b) in track.segments { path.move(to: a); path.addLine(to: b) }
      layers.under.path = path; layers.stroke.path = path
      let width: CGFloat = manual || darker ? 2 : 1.5
      layers.stroke.lineWidth = width; layers.under.lineWidth = width + 1.5
      if layers.style != track.view.box.style {
        layers.style = track.view.box.style
        let pattern: [NSNumber]? = layers.style == .dashed ? roomLiveDashed : layers.style == .dotted ? roomLiveDotted : nil
        layers.under.lineDashPattern = pattern; layers.stroke.lineDashPattern = pattern
      }
      if let dot = track.dot {
        layers.dot.path = CGPath(ellipseIn: CGRect(x: dot.x - 3, y: dot.y - 3, width: 6, height: 6), transform: nil); layers.dot.isHidden = false
      } else { layers.dot.isHidden = true }
    }
    updateChips(frame)
  }

  private func updateChips(_ frame: RoomLiveFrame) {
    chipIds = frame.chips
    chipsMax = max(chipsMax, frame.chips.count)
    while chipViews.count < frame.chips.count { let chip = ChipView(); addSubview(chip); chipViews.append(chip) }
    let opaque = UIAccessibility.isReduceTransparencyEnabled
    let font = UIFontMetrics(forTextStyle: .caption1).scaledFont(for: .systemFont(ofSize: 13), maximumPointSize: 13 * 1.3)
    for (index, chip) in chipViews.enumerated() {
      guard index < frame.chips.count, let track = frame.tracks.first(where: { $0.view.id == frame.chips[index] }), let anchor = track.chipAnchor else { chip.isHidden = true; continue }
      let text = roomLiveChipText(track.view.box.label)
      if chip.shownText != text || chip.label.font != font { chip.shownText = text; chip.label.text = text; chip.label.font = font }
      chip.backgroundColor = UIColor.black.withAlphaComponent(opaque ? 1 : 0.6)
      let size = chip.label.sizeThatFits(CGSize(width: bounds.width - 16, height: 40))
      let width = min(size.width + 12, bounds.width - 16), height = size.height + 6
      chip.label.frame = CGRect(x: 6, y: 3, width: width - 12, height: size.height)
      // 6 pt above the anchor, clamped into the bounds with an 8 pt margin.
      let x = min(max(8, anchor.x - width / 2), max(8, bounds.width - 8 - width)), y = min(max(8, anchor.y - 6 - height), max(8, bounds.height - 8 - height))
      chip.frame = CGRect(x: x, y: y, width: width, height: height)
      chip.alpha = CGFloat(track.view.opacity); chip.isHidden = false
    }
  }

  private func hideChips() { chipViews.forEach { $0.isHidden = true }; chipIds = [] }
}
