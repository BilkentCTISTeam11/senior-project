import ARKit
import AVFoundation
import CoreImage
import ImageIO
import SceneKit
import UIKit

// OC-12 S4 (docs/tasks/capture/OC-12-measured-skeleton.md, plan rule 39 d): a test-stack-only screen that records, for a
// product standing in place, keyframes the server fit (S5) measures from. Each keyframe is taken on a tap and stores:
// - NNN.jpg: `ARFrame.capturedImage` as JPEG in the sensor's own (landscape) orientation, never rotated and with no EXIF
//   orientation, long edge <= 1920, quality 0.85;
// - NNN.depth / NNN.conf: the raw LiDAR `sceneDepth` map (Float32 metres, little-endian, row-major) and its confidence
//   (UInt8 0-2), copied with RoomDepthMap.copy. Raw, not `smoothedSceneDepth`: the smoothed map blends earlier frames
//   and blurs thin parts' edges, which the fit measures; the server can still filter by the confidence;
// - in manifest.json: intrinsics [fx, fy, cx, cy] in the written JPEG's pixels, `ARFrame.camera.transform`
//   (camera-to-world, ARKit camera axes: +x right, +y up, -z forward in the sensor image), the image and depth sizes,
//   and `ARFrame.timestamp` (seconds of device uptime).
// A keyframe is accepted only while tracking is normal and a depth map is present. JS shows the entry only with
// EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1. Nothing about the frames is logged; no upload here (S5).

enum ProductDepthOutcome {
  case finished([String: Any])
  case failure(String)
}

func isProductDepthCaptureSupported() -> Bool {
  ARWorldTrackingConfiguration.isSupported && ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth)
}

/// The written JPEG's size: the long edge at most `maxEdge`, never enlarged.
func productDepthImageSize(width: Int, height: Int, maxEdge: CGFloat = ProductDepthLimits.maxImageEdge) -> (width: Int, height: Int) {
  guard width > 0, height > 0 else { return (0, 0) }
  let scale = min(1, maxEdge / CGFloat(max(width, height)))
  return (max(1, Int((CGFloat(width) * scale).rounded())), max(1, Int((CGFloat(height) * scale).rounded())))
}

/// [fx, fy, cx, cy] of ARKit's column-major intrinsics, scaled from the sensor image to the written one.
func productDepthIntrinsics(_ k: simd_float3x3, from source: CGSize, to width: Int, _ height: Int) -> [Double] {
  let sx = source.width > 0 ? Double(width) / Double(source.width) : 0
  let sy = source.height > 0 ? Double(height) / Double(source.height) : 0
  return [Double(k.columns.0.x) * sx, Double(k.columns.1.y) * sy, Double(k.columns.2.x) * sx, Double(k.columns.2.y) * sy]
}

/// The 16 numbers of a 4x4 matrix, column by column.
func productDepthColumnMajor(_ m: simd_float4x4) -> [Double] {
  [m.columns.0, m.columns.1, m.columns.2, m.columns.3].flatMap { [Double($0.x), Double($0.y), Double($0.z), Double($0.w)] }
}

/// One tapped frame's inputs for the writer queue: the retained camera image (not the ARFrame) and plain numbers.
private final class ProductDepthKeyframe: @unchecked Sendable {
  let index: Int
  let image: CVPixelBuffer
  let imageResolution: CGSize
  let depth: RoomDepthMap
  let intrinsics: simd_float3x3
  let transform: simd_float4x4
  let timestamp: TimeInterval
  let light: (ambientIntensity: Double, colorTemperature: Double)?
  let exposure: (durationS: Double, offsetEV: Double)?

  init(index: Int, image: CVPixelBuffer, imageResolution: CGSize, depth: RoomDepthMap, intrinsics: simd_float3x3,
       transform: simd_float4x4, timestamp: TimeInterval, light: (ambientIntensity: Double, colorTemperature: Double)?,
       exposure: (durationS: Double, offsetEV: Double)?) {
    self.index = index; self.image = image; self.imageResolution = imageResolution; self.depth = depth
    self.intrinsics = intrinsics; self.transform = transform; self.timestamp = timestamp; self.light = light; self.exposure = exposure
  }

  /// Encodes and writes the three files; nil when anything fails.
  func write(to folder: URL, context: CIContext) -> ProductCaptureFrameRecord? {
    let sourceWidth = CVPixelBufferGetWidth(image), sourceHeight = CVPixelBufferGetHeight(image)
    let size = productDepthImageSize(width: sourceWidth, height: sourceHeight)
    guard size.width > 0, size.height > 0, let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
    var picture = CIImage(cvPixelBuffer: image)
    if size.width != sourceWidth || size.height != sourceHeight {
      picture = picture.transformed(by: CGAffineTransform(scaleX: CGFloat(size.width) / CGFloat(sourceWidth),
                                                          y: CGFloat(size.height) / CGFloat(sourceHeight)))
        .cropped(to: CGRect(x: 0, y: 0, width: size.width, height: size.height))
    }
    let quality = CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String)
    guard let jpeg = context.jpegRepresentation(of: picture, colorSpace: space, options: [quality: ProductDepthLimits.jpegQuality])
    else { return nil }
    // The intrinsics refer to the camera image; ARKit reports its resolution, which equals the buffer's size.
    let source = imageResolution.width > 0 ? imageResolution : CGSize(width: sourceWidth, height: sourceHeight)
    let pose = productDepthColumnMajor(transform)
    let depthRecord = ProductCaptureDepthRecord(width: depth.width, height: depth.height,
      intrinsics: productDepthIntrinsics(intrinsics, from: source, to: depth.width, depth.height), transform: pose,
      timestamp: timestamp, hasConfidence: depth.confidence != nil)
    let record = ProductCaptureFrameRecord(index: index, segment: 0, role: "view", target: "manual", part: nil,
      imageWidth: size.width, imageHeight: size.height, highResolution: false, depth: depthRecord, maskWidth: nil, maskHeight: nil,
      intrinsics: productDepthIntrinsics(intrinsics, from: source, to: size.width, size.height), transform: pose,
      light: light, exposure: exposure, sharpness: 0, timestamp: timestamp, auto: false)
    guard record.isValid,
      (try? ProductDepthCaptureStore.writeFrame(in: folder, index: index, jpeg: jpeg, depth: depth.depth,
                                                confidence: depth.confidence, mask: nil)) != nil else { return nil }
    return record
  }
}

private enum ProductDepthEnd {
  case finished, interrupted, storage, cancelled
  var reason: String {
    switch self {
    case .finished: return "finished"
    case .interrupted: return "interrupted"
    case .storage: return "storage"
    case .cancelled: return "cancelled"
    }
  }
}

/// The capture screen: the camera preview, a counter, "Kare al", "Bitir" and "Vazgeç". The ending is always settled
/// on the main thread behind the last write: "Vazgeç" removes the folder and resolves `{status: "cancelled"}`; "Bitir"
/// and an interruption (background, session interruption or failure, module teardown) keep the frames written so far
/// behind a manifest and resolve `{status: "finished", captureId, frameCount, endReason}`; an ending with no frame
/// removes the folder and rejects (INTERRUPTED, or STORAGE_FAILED when a write failed). No folder outlives the host
/// without a manifest except after a killed app, which the store's prune removes.
@MainActor
final class ProductDepthCaptureHost: UIViewController, ARSessionDelegate {
  private let labels: [String: String]
  private let header: ProductCaptureHeader
  private let store: ProductDepthCaptureStore
  private let folder: URL
  private var captureId: String { header.captureId }
  private var completion: ((ProductDepthOutcome) -> Void)?
  private let queue = DispatchQueue(label: "com.keyif.product-depth", qos: .userInitiated)
  private let context = CIContext()
  private let sceneView = ARSCNView()
  private let counter = UILabel()
  private let takeButton = UIButton(type: .system)
  private let finishButton = UIButton(type: .system)
  private let cancelButton = UIButton(type: .system)
  private var frames: [ProductCaptureFrameRecord] = []
  private var writing = false
  private var trackingNormal = false
  private var started = false
  private var ended = false
  private var released = false
  private var sceneObserver: NSObjectProtocol?
  private var previousIdleTimerDisabled: Bool?

  init(labels: [String: String], header: ProductCaptureHeader, store: ProductDepthCaptureStore, folder: URL,
       completion: @escaping (ProductDepthOutcome) -> Void) {
    self.labels = labels; self.header = header; self.store = store; self.folder = folder; self.completion = completion
    super.init(nibName: nil, bundle: nil)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black
    sceneView.translatesAutoresizingMaskIntoConstraints = false
    sceneView.automaticallyUpdatesLighting = false
    sceneView.isAccessibilityElement = false
    view.addSubview(sceneView)

    counter.translatesAutoresizingMaskIntoConstraints = false
    counter.textColor = .white
    counter.font = .preferredFont(forTextStyle: .headline)
    counter.adjustsFontForContentSizeCategory = true
    counter.textAlignment = .center
    counter.backgroundColor = UIColor.black.withAlphaComponent(0.55)
    counter.layer.cornerRadius = 8
    counter.layer.masksToBounds = true
    counter.accessibilityTraits = .updatesFrequently

    for (button, key, prominent) in [(cancelButton, "cancel", false), (takeButton, "takeFrame", true), (finishButton, "finish", false)] {
      var configuration: UIButton.Configuration = prominent ? .borderedProminent() : .bordered()
      configuration.title = captureLabel(labels, key)
      configuration.buttonSize = .large
      configuration.baseForegroundColor = prominent ? .white : .label
      if !prominent { configuration.baseBackgroundColor = .systemBackground }
      button.configuration = configuration
      button.titleLabel?.adjustsFontForContentSizeCategory = true
    }
    cancelButton.addTarget(self, action: #selector(cancelTapped), for: .touchUpInside)
    takeButton.addTarget(self, action: #selector(takeTapped), for: .touchUpInside)
    finishButton.addTarget(self, action: #selector(finishTapped), for: .touchUpInside)

    let buttons = UIStackView(arrangedSubviews: [cancelButton, takeButton, finishButton])
    buttons.axis = .horizontal
    buttons.distribution = .fillEqually
    buttons.spacing = 12
    let controls = UIStackView(arrangedSubviews: [counter, buttons])
    controls.axis = .vertical
    controls.spacing = 12
    controls.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(controls)
    let guide = view.safeAreaLayoutGuide
    NSLayoutConstraint.activate([
      sceneView.topAnchor.constraint(equalTo: view.topAnchor),
      sceneView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
      sceneView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      sceneView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      controls.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
      controls.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
      controls.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -16),
      counter.heightAnchor.constraint(greaterThanOrEqualToConstant: 36),
    ])
    updateControls()
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard !started, !ended else { return }
    started = true
    guard let scene = view.window?.windowScene else { end(.interrupted); return }
    sceneObserver = NotificationCenter.default.addObserver(
      forName: UIScene.didEnterBackgroundNotification, object: scene, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.interrupt() }
    }
    previousIdleTimerDisabled = UIApplication.shared.isIdleTimerDisabled
    UIApplication.shared.isIdleTimerDisabled = true
    let configuration = ARWorldTrackingConfiguration()
    configuration.frameSemantics = [.sceneDepth]
    sceneView.session.delegate = self
    sceneView.session.run(configuration, options: [.resetTracking, .removeExistingAnchors])
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    if !ended && (isBeingDismissed || presentingViewController == nil) { interrupt() }
  }

  // MARK: - Controls

  private func updateControls() {
    let count = frames.count
    counter.text = " " + captureLabel(labels, "frames").replacingOccurrences(of: "{n}", with: "\(count)/\(ProductDepthLimits.maxFrames)") + " "
    takeButton.isEnabled = !ended && started && trackingNormal && !writing && count < ProductDepthLimits.maxFrames
    finishButton.isEnabled = !ended && !writing && count > 0
    cancelButton.isEnabled = !ended
  }

  @objc private func takeTapped() {
    guard !ended, !writing, frames.count < ProductDepthLimits.maxFrames, let frame = sceneView.session.currentFrame,
      case .normal = frame.camera.trackingState, let sceneDepth = frame.sceneDepth,
      let depth = RoomDepthMap.copy(depth: sceneDepth.depthMap, confidence: sceneDepth.confidenceMap) else { return }
    let keyframe = ProductDepthKeyframe(index: frames.count, image: frame.capturedImage,
      imageResolution: frame.camera.imageResolution, depth: depth, intrinsics: frame.camera.intrinsics,
      transform: frame.camera.transform, timestamp: frame.timestamp,
      light: frame.lightEstimate.map { (Double($0.ambientIntensity), Double($0.ambientColorTemperature)) },
      exposure: (Double(frame.camera.exposureDuration), Double(frame.camera.exposureOffset)))
    writing = true
    updateControls()
    let folder = self.folder, context = self.context
    queue.async {
      let record = autoreleasepool { keyframe.write(to: folder, context: context) }
      DispatchQueue.main.async {
        MainActor.assumeIsolated { self.frameWritten(record) }
      }
    }
  }

  private func frameWritten(_ record: ProductCaptureFrameRecord?) {
    writing = false
    if let record { frames.append(record) }
    if ended { return }
    if record == nil { end(.storage); return }
    updateControls()
    UIAccessibility.post(notification: .announcement, argument: counter.text)
  }

  @objc private func finishTapped() { if !frames.isEmpty { end(.finished) } }
  @objc private func cancelTapped() { end(.cancelled) }

  /// Background, a session interruption or failure, module teardown or an unexpected dismissal.
  func interrupt() { end(.interrupted) }

  // MARK: - Ending

  private func end(_ kind: ProductDepthEnd) {
    guard !ended, completion != nil else { return }
    ended = true
    sceneView.session.pause()
    updateControls()
    // Behind the last write on the serial queue; its main hop was queued before this one.
    queue.async {
      DispatchQueue.main.async {
        MainActor.assumeIsolated { self.settle(kind) }
      }
    }
  }

  private func settle(_ kind: ProductDepthEnd) {
    guard completion != nil else { return }
    if kind == .cancelled || (kind == .finished && frames.isEmpty) {
      release(discard: true)
      complete(.finished(["status": "cancelled"]))
      return
    }
    guard !frames.isEmpty else {
      release(discard: true)
      complete(.failure(kind == .storage ? "STORAGE_FAILED" : "INTERRUPTED"))
      return
    }
    guard let manifest = productCaptureManifest(header, frames: frames.map { $0.json }),
      (try? ProductDepthCaptureStore.writeManifest(in: folder, manifest)) != nil else {
      release(discard: true)
      complete(.failure("STORAGE_FAILED"))
      return
    }
    release(discard: false)
    complete(.finished(["status": "finished", "captureId": captureId, "frameCount": frames.count, "endReason": kind.reason]))
  }

  private func release(discard: Bool) {
    guard !released else { return }
    released = true
    store.release(folder, discard: discard)
  }

  private func complete(_ outcome: ProductDepthOutcome) {
    guard let callback = completion else { return }
    tearDown()
    callback(outcome)
  }

  /// Idempotent. A host torn down before it settled (the presenter gave up on it) removes its folder: it has no manifest.
  func tearDown() {
    ended = true
    completion = nil
    sceneView.session.pause()
    sceneView.session.delegate = nil
    if let observer = sceneObserver { NotificationCenter.default.removeObserver(observer) }
    sceneObserver = nil
    if let previous = previousIdleTimerDisabled { UIApplication.shared.isIdleTimerDisabled = previous }
    previousIdleTimerDisabled = nil
    release(discard: true)
  }

  // MARK: - ARSessionDelegate (main queue by default; hop explicitly anyway)

  nonisolated func session(_ session: ARSession, cameraDidChangeTrackingState camera: ARCamera) {
    let normal: Bool
    if case .normal = camera.trackingState { normal = true } else { normal = false }
    DispatchQueue.main.async { [weak self] in
      MainActor.assumeIsolated {
        guard let self, !self.ended else { return }
        self.trackingNormal = normal
        self.updateControls()
      }
    }
  }

  nonisolated func sessionWasInterrupted(_ session: ARSession) {
    DispatchQueue.main.async { [weak self] in MainActor.assumeIsolated { self?.interrupt() } }
  }

  nonisolated func session(_ session: ARSession, didFailWithError error: Error) {
    DispatchQueue.main.async { [weak self] in MainActor.assumeIsolated { self?.interrupt() } }
  }
}

/// Bridge lifecycle for startProductDepthCapture, as HomeCapturePresenter: camera authorisation, scene activation,
/// the capture folder, full-screen presentation and a 2 s settle safety net.
@MainActor
final class ProductDepthCapturePresenter {
  private var host: ProductDepthCaptureHost?
  private var completion: ((ProductDepthOutcome) -> Void)?
  private let sceneActivation = RoomCaptureSceneActivation()
  private var dismissalAfterPresentation: (() -> Void)?
  private var finishing = false
  private let presenter: () -> UIViewController?

  init(presenter: @escaping () -> UIViewController?) { self.presenter = presenter }

  func start(labels: [String: String], options: [String: Any], ownerKey: String, store: ProductDepthCaptureStore,
             completion: @escaping (ProductDepthOutcome) -> Void) {
    self.completion = completion
    guard isProductDepthCaptureSupported() else { finish(.failure("UNSUPPORTED")); return }
    let authorization = AVCaptureDevice.authorizationStatus(for: .video)
    guard authorization != .denied && authorization != .restricted else { finish(.failure("CAMERA_DENIED")); return }
    let present = { [weak self] in self?.present(labels: labels, options: options, ownerKey: ownerKey, store: store) }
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

  private func present(labels: [String: String], options: [String: Any], ownerKey: String, store: ProductDepthCaptureStore) {
    guard let presenter = presenter(), let scene = presenter.viewIfLoaded?.window?.windowScene, !finishing,
      !presenter.isBeingDismissed, !presenter.isBeingPresented else { finish(.failure("INTERRUPTED")); return }
    sceneActivation.wait(for: scene) { [weak self, weak presenter] foreground in
      MainActor.assumeIsolated {
        guard let self, !self.finishing, self.completion != nil else { return }
        guard foreground, let presenter, presenter.viewIfLoaded?.window?.windowScene === scene,
          !presenter.isBeingDismissed, !presenter.isBeingPresented else { self.finish(.failure("INTERRUPTED")); return }
        let captureId = UUID().uuidString.lowercased()
        guard let header = ProductCaptureHeader.fromOptions(options, captureId: captureId, createdAt: Date(),
                                                            deviceModel: productDepthDeviceModel()) else {
          self.finish(.failure("INVALID_ARGUMENT")); return
        }
        guard let folder = try? store.create(ownerKey, captureId: captureId) else { self.finish(.failure("STORAGE_FAILED")); return }
        let host = ProductDepthCaptureHost(labels: labels, header: header, store: store, folder: folder) { [weak self] outcome in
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
  }

  func interrupt() {
    if let host { host.interrupt() } else { finish(.failure("INTERRUPTED")) }
  }

  private func finish(_ outcome: ProductDepthOutcome) {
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
