import ARKit
import AVFoundation
import CoreImage
import ImageIO
import SceneKit
import UIKit
import Vision

// OC-12 S4R-2 (docs/tasks/capture/OC-12-measured-skeleton.md §12.1, plan rule 39 d): the test-stack guided product
// capture on a LiDAR iPhone. Its own ARKit camera (no Apple Object Capture model):
// - The floor comes from ARKit's horizontal plane detection (a `.floor` plane when classified, else the lowest one).
// - A tap raycasts to the product; Vision's `VNGenerateForegroundInstanceMaskRequest` (iOS 17) cuts the instance under the
//   product's projected centre from a preview frame about twice a second.
// - The mask's high-confidence LiDAR points above the floor give the product's box (ProductCaptureMath.swift); with weak
//   depth and a typed size, the declared box stands at the tapped point.
// - About five times a second the session sends signals to JS (`onProductCaptureSignals`): tracking, angular rate,
//   light and exposure, the box, the camera relative to it, the mask's place in the frame and the sharpness. JS's rule
//   engine (objectCapture/guidance.ts) answers with the guidance line and asks for a still.
// - A still is `ARSession.captureHighResolutionFrame` (one at a time), or the preview frame when that fails
//   (`image.source: preview`). Its depth is the still's own `sceneDepth` or, when the still has none, the current
//   preview frame's with that frame's own pose. The still's mask and Laplacian sharpness are computed on the writer queue.
// Files go only through ProductDepthCaptureStore (manifest v2). Nothing about the frames is logged; no upload here.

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

enum ProductCaptureCadence {
  /// Signals to JS at most this often (s).
  static let signalInterval: TimeInterval = 0.2
  /// A Vision pass on a preview frame at most this often (s); Apple calls the request resource-intensive.
  static let visionInterval: TimeInterval = 0.5
  static let sharpnessEdge = 320
  /// The instance under the product's projected centre, or the nearest one within this share of the mask's long side.
  static let labelRadiusShare = 0.04
}

/// A label map of the foreground instances of one image (sensor orientation), row-major, 0 = background.
struct ProductCaptureInstances {
  let labels: [UInt8]
  let width: Int
  let height: Int
}

/// Vision's foreground instances of a camera image; nil before iOS 17 or when Vision finds none.
func productCaptureInstances(_ buffer: CVPixelBuffer) -> ProductCaptureInstances? {
  guard #available(iOS 17.0, *) else { return nil }
  let request = VNGenerateForegroundInstanceMaskRequest()
  let handler = VNImageRequestHandler(cvPixelBuffer: buffer, orientation: .up, options: [:])
  guard (try? handler.perform([request])) != nil, let observation = request.results?.first else { return nil }
  let mask = observation.instanceMask
  guard CVPixelBufferLockBaseAddress(mask, .readOnly) == kCVReturnSuccess else { return nil }
  defer { CVPixelBufferUnlockBaseAddress(mask, .readOnly) }
  let width = CVPixelBufferGetWidth(mask), height = CVPixelBufferGetHeight(mask), row = CVPixelBufferGetBytesPerRow(mask)
  guard CVPixelBufferGetPixelFormatType(mask) == kCVPixelFormatType_OneComponent8, width > 0, height > 0,
    let base = CVPixelBufferGetBaseAddress(mask)?.assumingMemoryBound(to: UInt8.self) else { return nil }
  var labels = [UInt8](repeating: 0, count: width * height)
  for y in 0..<height { for x in 0..<width { labels[y * width + x] = base[y * row + x] } }
  return ProductCaptureInstances(labels: labels, width: width, height: height)
}

/// The instance's label under an image point given in the camera image's pixels (`imageSize`), 0 when none.
func productCaptureLabel(_ instances: ProductCaptureInstances, at point: (u: Double, v: Double), imageSize: CGSize) -> UInt8 {
  guard imageSize.width > 0, imageSize.height > 0 else { return 0 }
  let x = point.u / Double(imageSize.width) * Double(instances.width), y = point.v / Double(imageSize.height) * Double(instances.height)
  let radius = Int((ProductCaptureCadence.labelRadiusShare * Double(max(instances.width, instances.height))).rounded())
  return productCaptureLabel(at: (x, y), labels: instances.labels, width: instances.width, height: instances.height, radius: radius)
}

/// The Laplacian sharpness of a camera image's luma plane (bi-planar YCbCr, as ARKit gives); nil for another format.
func productCaptureSharpness(_ buffer: CVPixelBuffer) -> Double? {
  let format = CVPixelBufferGetPixelFormatType(buffer)
  guard format == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange || format == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
    CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else { return nil }
  defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
  let width = CVPixelBufferGetWidthOfPlane(buffer, 0), height = CVPixelBufferGetHeightOfPlane(buffer, 0)
  let row = CVPixelBufferGetBytesPerRowOfPlane(buffer, 0)
  guard let base = CVPixelBufferGetBaseAddressOfPlane(buffer, 0)?.assumingMemoryBound(to: UInt8.self), height > 0 else { return nil }
  let plane = UnsafeBufferPointer(start: base, count: row * (height - 1) + width)
  guard let grey = productCaptureGrey(plane, width: width, height: height, bytesPerRow: row, maxEdge: ProductCaptureCadence.sharpnessEdge)
  else { return nil }
  return laplacianVariance(grey.grey, width: grey.width, height: grey.height)
}

/// The depth points of the instance `label` (the label map scaled over the depth map: both cover the whole image).
func productCaptureInstancePoints(_ depth: RoomDepthMap, instances: ProductCaptureInstances, label: UInt8, intrinsics: [Double],
                                  transform: [Double]) -> [SIMD3<Double>] {
  productCapturePoints(depth: depth.depth, confidence: depth.confidence, width: depth.width, height: depth.height, intrinsics: intrinsics,
                       transform: transform) { u, v in
    let x = min(instances.width - 1, (u * instances.width) / depth.width), y = min(instances.height - 1, (v * instances.height) / depth.height)
    return instances.labels[y * instances.width + x] == label
  }
}

private func productCaptureVector(_ m: simd_float4x4) -> SIMD3<Double> {
  SIMD3(Double(m.columns.3.x), Double(m.columns.3.y), Double(m.columns.3.z))
}

private func productCaptureBoxCentre(_ box: ProductCaptureBox) -> SIMD3<Double> { SIMD3(box.centre[0], box.centre[1], box.centre[2]) }

private func productCaptureTracking(_ state: ARCamera.TrackingState) -> (state: String, reason: String?) {
  switch state {
  case .normal: return ("normal", nil)
  case .notAvailable: return ("not_available", nil)
  case .limited(let reason):
    switch reason {
    case .initializing: return ("limited", "initializing")
    case .relocalizing: return ("limited", "relocalizing")
    case .excessiveMotion: return ("limited", "excessive_motion")
    case .insufficientFeatures: return ("limited", "insufficient_features")
    @unknown default: return ("limited", nil)
    }
  }
}

/// One preview frame's numbers for a Vision pass: the retained camera image (not the ARFrame) and a depth copy.
private final class ProductCaptureVisionInput: @unchecked Sendable {
  let image: CVPixelBuffer
  let imageSize: CGSize
  let intrinsics: [Double]
  let depth: RoomDepthMap?
  let depthIntrinsics: [Double]
  let transform: [Double]
  let camera: SIMD3<Double>
  let target: SIMD3<Double>?
  let floorY: Double?
  let previousYaw: Double?
  /// The tapped point and the typed size: the instance's points are kept near the product (§19).
  let seed: SIMD3<Double>?
  let declared: ProductCaptureSize?

  init(image: CVPixelBuffer, imageSize: CGSize, intrinsics: [Double], depth: RoomDepthMap?, depthIntrinsics: [Double], transform: [Double],
       camera: SIMD3<Double>, target: SIMD3<Double>?, floorY: Double?, previousYaw: Double?, seed: SIMD3<Double>?, declared: ProductCaptureSize?) {
    self.image = image; self.imageSize = imageSize; self.intrinsics = intrinsics; self.depth = depth; self.depthIntrinsics = depthIntrinsics
    self.transform = transform; self.camera = camera; self.target = target; self.floorY = floorY; self.previousYaw = previousYaw
    self.seed = seed; self.declared = declared
  }
}

private struct ProductCaptureVisionResult {
  let box: ProductCaptureBox?
  let placement: (coverage: Double, margin: Double)?
  let sharpness: Double?
}

/// What a requested still is: its target, role and part, and whether the auto-shutter asked for it.
struct ProductCaptureStillRequest {
  let target: String
  let role: String
  let part: String?
  let auto: Bool

  init?(_ value: [String: Any]) {
    guard let target = value["target"] as? String, let role = value["role"] as? String, let auto = value["auto"] as? Bool else { return nil }
    let part = value["part"] as? String
    guard (target == "manual" && (role == "view" || role == "closeup"))
      || (role == "view" && ProductCaptureVocabulary.viewTargets.contains(target))
      || (role == "closeup" && ProductCaptureVocabulary.closeupTargets.contains(target)),
      part.map(ProductCaptureVocabulary.isPart) ?? true else { return nil }
    self.target = target; self.role = role; self.part = part; self.auto = auto
  }
}

/// One still's inputs for the writer queue: the retained image and plain numbers.
private final class ProductCaptureStill: @unchecked Sendable {
  let index: Int
  let segment: Int
  let request: ProductCaptureStillRequest
  let image: CVPixelBuffer
  let highResolution: Bool
  let imageSize: CGSize
  let intrinsics: simd_float3x3
  let transform: [Double]
  let timestamp: Double
  let depth: RoomDepthMap?
  let depthIntrinsics: [Double]
  let depthTransform: [Double]
  let depthTimestamp: Double
  let light: (ambientIntensity: Double, colorTemperature: Double)?
  let exposure: (durationS: Double, offsetEV: Double)?
  let boxCentre: SIMD3<Double>?

  init(index: Int, segment: Int, request: ProductCaptureStillRequest, image: CVPixelBuffer, highResolution: Bool, imageSize: CGSize,
       intrinsics: simd_float3x3, transform: [Double], timestamp: Double, depth: RoomDepthMap?, depthIntrinsics: [Double],
       depthTransform: [Double], depthTimestamp: Double, light: (ambientIntensity: Double, colorTemperature: Double)?,
       exposure: (durationS: Double, offsetEV: Double)?, boxCentre: SIMD3<Double>?) {
    self.index = index; self.segment = segment; self.request = request; self.image = image; self.highResolution = highResolution
    self.imageSize = imageSize; self.intrinsics = intrinsics; self.transform = transform; self.timestamp = timestamp; self.depth = depth
    self.depthIntrinsics = depthIntrinsics; self.depthTransform = depthTransform; self.depthTimestamp = depthTimestamp
    self.light = light; self.exposure = exposure; self.boxCentre = boxCentre
  }

  /// The JPEG at a long edge of at most `maxEdge`, and its size; nil when it cannot be made.
  private func jpeg(maxEdge: CGFloat, context: CIContext) -> (data: Data, width: Int, height: Int)? {
    let sourceWidth = CVPixelBufferGetWidth(image), sourceHeight = CVPixelBufferGetHeight(image)
    let size = productDepthImageSize(width: sourceWidth, height: sourceHeight, maxEdge: maxEdge)
    guard size.width > 0, size.height > 0, let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
    var picture = CIImage(cvPixelBuffer: image)
    if size.width != sourceWidth || size.height != sourceHeight {
      picture = picture.transformed(by: CGAffineTransform(scaleX: CGFloat(size.width) / CGFloat(sourceWidth),
                                                          y: CGFloat(size.height) / CGFloat(sourceHeight)))
        .cropped(to: CGRect(x: 0, y: 0, width: size.width, height: size.height))
    }
    let quality = CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String)
    guard let data = context.jpegRepresentation(of: picture, colorSpace: space, options: [quality: ProductDepthLimits.jpegQuality]) else { return nil }
    return (data, size.width, size.height)
  }

  /// Encodes and writes the still's files. A JPEG that cannot be made at the full edge is tried once at
  /// `fallbackImageEdge` (§19); the failure says which step failed (and, for an invalid record, which check).
  func write(to folder: URL, context: CIContext) -> Result<ProductCaptureStillWritten, ProductCaptureStillError> {
    let sourceWidth = CVPixelBufferGetWidth(image), sourceHeight = CVPixelBufferGetHeight(image)
    guard sourceWidth > 0, sourceHeight > 0 else { return .failure(.encode) }
    guard let encoded = autoreleasepool(invoking: { jpeg(maxEdge: ProductDepthLimits.maxImageEdge, context: context) })
      ?? autoreleasepool(invoking: { jpeg(maxEdge: ProductDepthLimits.fallbackImageEdge, context: context) }) else { return .failure(.encode) }
    let source = imageSize.width > 0 ? imageSize : CGSize(width: sourceWidth, height: sourceHeight)
    let intrinsicsWritten = productDepthIntrinsics(intrinsics, from: source, to: encoded.width, encoded.height)
    // The mask: Vision on the still, the instance under the box centre projected with the still's own camera.
    var mask: (mask: [UInt8], width: Int, height: Int)?
    if let centre = boxCentre, let instances = productCaptureInstances(image),
      let point = productCaptureProject(centre, transform: transform, intrinsics: productDepthIntrinsics(intrinsics, from: source,
                                                                                                       to: Int(source.width), Int(source.height))) {
      let label = productCaptureLabel(instances, at: point, imageSize: source)
      if label != 0 {
        mask = productCaptureMask(labels: instances.labels, width: instances.width, height: instances.height, label: label,
                                  maxEdge: ProductDepthLimits.maxMaskEdge)
      }
    }
    let depthRecord = depth.map {
      ProductCaptureDepthRecord(width: $0.width, height: $0.height, intrinsics: depthIntrinsics, transform: depthTransform,
                                timestamp: depthTimestamp, hasConfidence: $0.confidence != nil)
    }
    let record = ProductCaptureFrameRecord(index: index, segment: segment, role: request.role, target: request.target, part: request.part,
      imageWidth: encoded.width, imageHeight: encoded.height, highResolution: highResolution, depth: depthRecord, maskWidth: mask?.width,
      maskHeight: mask?.height, intrinsics: intrinsicsWritten, transform: transform, light: light, exposure: exposure,
      sharpness: productCaptureSharpness(image) ?? 0, timestamp: timestamp, auto: request.auto)
    if let reason = record.invalidReason { return .failure(.invalid(reason)) }
    do {
      try ProductDepthCaptureStore.writeFrame(in: folder, index: index, jpeg: encoded.data, depth: depth?.depth, confidence: depth?.confidence,
                                              mask: mask?.mask)
    } catch { return .failure(.write) }
    return .success(ProductCaptureStillWritten(record: record, jpegEdge: max(encoded.width, encoded.height)))
  }
}

/// A stored still: its record and the long edge its JPEG was written at.
struct ProductCaptureStillWritten {
  let record: ProductCaptureFrameRecord
  let jpegEdge: Int
}

private enum ProductDepthEnd {
  case finished, paused, interrupted, storage, cancelled
  var reason: String {
    switch self {
    case .finished: return "finished"
    case .paused: return "paused"
    case .interrupted: return "interrupted"
    case .storage: return "storage"
    case .cancelled: return "cancelled"
    }
  }
}

/// The capture screen: the camera preview, the guidance line and the plan's progress (both set by JS), and the
/// buttons "Deklanşör" (manual still), "Çekilmedi" (this target is not shot), "Ara ver", "Bitir" and "Vazgeç". A tap on
/// the preview picks the product. The ending is settled on the main thread behind the last write:
/// - "Vazgeç" removes the folder (a resumed capture's earlier frames too) and resolves `{status: "cancelled"}`;
/// - "Bitir" writes the manifest, removes the draft and resolves `{status: "finished", captureId, frameCount, endReason}`;
/// - "Ara ver", an interruption (background, session interruption or failure, teardown) or a failed write keep the
///   draft (rewritten after every still) and ARKit's world map when it can be had, and resolve
///   `{status: "paused", captureId, frameCount, endReason}`: the capture is resumable;
/// - an ending with nothing stored removes the folder and resolves cancelled (Bitir/Ara ver) or rejects (INTERRUPTED,
///   STORAGE_FAILED).
@MainActor
final class ProductDepthCaptureHost: UIViewController, ARSessionDelegate {
  private let labels: [String: String]
  private var header: ProductCaptureHeader
  private let store: ProductDepthCaptureStore
  private let folder: URL
  private let segment: Int
  private let onEvent: (String, [String: Any]) -> Void
  private var captureId: String { header.captureId }
  private var completion: ((ProductDepthOutcome) -> Void)?
  private let queue = DispatchQueue(label: "com.keyif.product-depth", qos: .userInitiated)
  private let visionQueue = DispatchQueue(label: "com.keyif.product-depth.vision", qos: .utility)
  private let context = CIContext()
  private let sceneView = ARSCNView()
  private let guidance = UILabel()
  private let progress = UILabel()
  private let shutterButton = UIButton(type: .system)
  private let notShotButton = UIButton(type: .system)
  private let finishButton = UIButton(type: .system)
  private let pauseButton = UIButton(type: .system)
  private let cancelButton = UIButton(type: .system)
  private var frames: [[String: Any]]
  private var capturing = false
  private var trackingNormal = false
  private var started = false
  private var ended = false
  private var released = false
  private var sceneObserver: NSObjectProtocol?
  private var previousIdleTimerDisabled: Bool?

  // The session's findings.
  private var floorY: Double?
  private var floorClassified = false
  private var seed: SIMD3<Double>?
  private var box: ProductCaptureBox?
  private var boxSource: String?
  private var placement: (coverage: Double, margin: Double)?
  private var placementAt: TimeInterval?
  private var sharpness: Double?
  private var visionBusy = false
  /// Vision passes since the pick that found no depth box; after three, a typed size stands in (§12.1.3).
  private var visionMisses = 0
  private var lastVisionAt: TimeInterval = 0
  private var lastSignalAt: TimeInterval = 0
  private var lastPose: (transform: [Double], timestamp: TimeInterval)?

  private let worldMap: ARWorldMap?
  /// The folder holds a draft (resumed, or one was written): an unsettled teardown keeps it for a resume.
  private var hasDraft: Bool
  private var worldMapData: Data?
  private var settling = false

  /// `segment` is this ARKit session's number (0 for a new capture, the draft's session count on a resume); `frames`
  /// and `worldMap` come from the draft.
  init(labels: [String: String], header: ProductCaptureHeader, store: ProductDepthCaptureStore, folder: URL, segment: Int = 0,
       frames: [[String: Any]] = [], worldMap: ARWorldMap? = nil, onEvent: @escaping (String, [String: Any]) -> Void,
       completion: @escaping (ProductDepthOutcome) -> Void) {
    self.labels = labels; self.header = header; self.store = store; self.folder = folder; self.segment = segment
    self.frames = frames; self.worldMap = worldMap; self.hasDraft = segment > 0; self.onEvent = onEvent; self.completion = completion
    super.init(nibName: nil, bundle: nil)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black
    sceneView.translatesAutoresizingMaskIntoConstraints = false
    sceneView.automaticallyUpdatesLighting = false
    sceneView.isAccessibilityElement = true
    sceneView.accessibilityLabel = captureLabel(labels, "pickProduct")
    sceneView.accessibilityTraits = .allowsDirectInteraction
    sceneView.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(previewTapped(_:))))
    view.addSubview(sceneView)

    for (label, style) in [(guidance, UIFont.TextStyle.title3), (progress, UIFont.TextStyle.subheadline)] {
      label.translatesAutoresizingMaskIntoConstraints = false
      label.textColor = .white
      label.font = .preferredFont(forTextStyle: style)
      label.adjustsFontForContentSizeCategory = true
      label.numberOfLines = 0
      label.textAlignment = .center
      label.backgroundColor = UIColor.black.withAlphaComponent(0.55)
      label.layer.cornerRadius = 8
      label.layer.masksToBounds = true
    }
    guidance.accessibilityTraits = .updatesFrequently
    guidance.text = captureLabel(labels, "pickProduct")

    for (button, key, prominent) in [(cancelButton, "cancel", false), (notShotButton, "notShot", false),
                                     (shutterButton, "shutter", true), (pauseButton, "pause", false), (finishButton, "finish", false)] {
      var configuration: UIButton.Configuration = prominent ? .borderedProminent() : .bordered()
      configuration.title = captureLabel(labels, key)
      configuration.buttonSize = .large
      configuration.baseForegroundColor = prominent ? .white : .label
      if !prominent { configuration.baseBackgroundColor = .systemBackground }
      button.configuration = configuration
      button.titleLabel?.adjustsFontForContentSizeCategory = true
    }
    cancelButton.addTarget(self, action: #selector(cancelTapped), for: .touchUpInside)
    notShotButton.addTarget(self, action: #selector(notShotTapped), for: .touchUpInside)
    shutterButton.addTarget(self, action: #selector(shutterTapped), for: .touchUpInside)
    finishButton.addTarget(self, action: #selector(finishTapped), for: .touchUpInside)
    pauseButton.addTarget(self, action: #selector(pauseTapped), for: .touchUpInside)

    let top = UIStackView(arrangedSubviews: [guidance, progress])
    top.axis = .vertical
    top.spacing = 8
    top.translatesAutoresizingMaskIntoConstraints = false
    let buttons = UIStackView(arrangedSubviews: [cancelButton, notShotButton, shutterButton, pauseButton, finishButton])
    buttons.axis = .horizontal
    buttons.distribution = .fillEqually
    buttons.spacing = 8
    buttons.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(top)
    view.addSubview(buttons)
    let guide = view.safeAreaLayoutGuide
    NSLayoutConstraint.activate([
      sceneView.topAnchor.constraint(equalTo: view.topAnchor),
      sceneView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
      sceneView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      sceneView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      top.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
      top.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
      top.topAnchor.constraint(equalTo: guide.topAnchor, constant: 12),
      guidance.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
      buttons.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 12),
      buttons.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -12),
      buttons.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -12),
      buttons.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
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
    configuration.planeDetection = [.horizontal]
    // A resume relocalises to the paused session's map, so its frames share the earlier frames' world frame.
    if let worldMap { configuration.initialWorldMap = worldMap }
    // The video format whose stills captureHighResolutionFrame can take at full resolution (iOS 16+).
    if let format = ARWorldTrackingConfiguration.recommendedVideoFormatForHighResolutionFrameCapturing {
      configuration.videoFormat = format
    }
    sceneView.session.delegate = self
    sceneView.session.run(configuration, options: [.resetTracking, .removeExistingAnchors])
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    if !ended && (isBeingDismissed || presentingViewController == nil) { interrupt() }
  }

  // MARK: - JS

  /// The line and the plan's progress from JS's rule engine (`setProductCaptureGuidance`); a changed line is announced.
  func setGuidance(_ state: [String: Any]) {
    guard !ended else { return }
    if let line = state["line"] as? String, line != guidance.text {
      guidance.text = line
      UIAccessibility.post(notification: .announcement, argument: line)
    }
    if let text = state["progress"] as? String { progress.text = text }
    if let enabled = state["notShotEnabled"] as? Bool { notShotButton.isEnabled = enabled && !ended }
  }

  /// The not-shot targets so far (JS keeps the plan); the manifest carries them.
  func setNotShot(_ targets: [String]) -> Bool {
    var next = header
    next.notShot = targets
    guard next.isValid else { return false }
    header = next
    persistDraft()
    return true
  }

  /// Rewrites the draft behind the queued writes (after every stored still and not-shot change).
  private func persistDraft() {
    guard let draft = productCaptureDraft(header, frames: frames, segments: segment + 1) else { return }
    hasDraft = true
    let folder = self.folder
    queue.async { try? ProductDepthCaptureStore.writeDraft(in: folder, draft) }
  }

  /// One still, one at a time: rejects BUSY while one is in flight, NOT_READY without normal tracking, FULL at 40.
  func captureStill(_ request: ProductCaptureStillRequest, completion: @escaping (Result<[String: Any], ProductCaptureStillError>) -> Void) {
    guard !ended else { completion(.failure(.notReady)); return }
    guard !capturing else { completion(.failure(.busy)); return }
    guard frames.count < ProductDepthLimits.maxFrames else { completion(.failure(.full)); return }
    guard trackingNormal, sceneView.session.currentFrame != nil else { completion(.failure(.notReady)); return }
    capturing = true
    updateControls()
    sceneView.session.captureHighResolutionFrame { [weak self] still, _ in
      DispatchQueue.main.async {
        MainActor.assumeIsolated { self?.stillArrived(still, request: request, completion: completion) }
      }
    }
  }

  private func stillArrived(_ still: ARFrame?, request: ProductCaptureStillRequest,
                            completion: @escaping (Result<[String: Any], ProductCaptureStillError>) -> Void) {
    guard !ended, let preview = sceneView.session.currentFrame else {
      capturing = false; completion(.failure(.notReady)); return
    }
    let frame = still ?? preview
    // The still's own depth when it has one, else the preview frame's with that frame's own pose.
    let depthFrame = frame.sceneDepth != nil ? frame : preview
    let depth = depthFrame.sceneDepth.flatMap { RoomDepthMap.copy(depth: $0.depthMap, confidence: $0.confidenceMap) }
    let depthIntrinsics = depth.map { productDepthIntrinsics(depthFrame.camera.intrinsics, from: depthFrame.camera.imageResolution, to: $0.width, $0.height) } ?? []
    let input = ProductCaptureStill(index: frames.count, segment: segment, request: request, image: frame.capturedImage,
      highResolution: still != nil, imageSize: frame.camera.imageResolution, intrinsics: frame.camera.intrinsics,
      transform: productDepthColumnMajor(frame.camera.transform), timestamp: frame.timestamp, depth: depth, depthIntrinsics: depthIntrinsics,
      depthTransform: productDepthColumnMajor(depthFrame.camera.transform), depthTimestamp: depthFrame.timestamp,
      // §19: a light estimate or exposure that says nothing (0 on a high-resolution still) is kept as null, never a failed frame.
      light: frame.lightEstimate.flatMap { productCaptureLightRecord(ambientIntensity: Double($0.ambientIntensity), colorTemperature: Double($0.ambientColorTemperature)) },
      exposure: productCaptureExposureRecord(durationS: Double(frame.camera.exposureDuration), offsetEV: Double(frame.camera.exposureOffset)),
      boxCentre: box.map(productCaptureBoxCentre))
    let folder = self.folder, context = self.context
    queue.async {
      let written = autoreleasepool { input.write(to: folder, context: context) }
      DispatchQueue.main.async {
        MainActor.assumeIsolated { self.stillWritten(written, completion: completion) }
      }
    }
  }

  /// A failed still (any reason) never ends the capture (§19): the session stays, nothing stored is discarded, the
  /// shutter is usable again and JS shows the reason's code on the line.
  private func stillWritten(_ written: Result<ProductCaptureStillWritten, ProductCaptureStillError>,
                            completion: (Result<[String: Any], ProductCaptureStillError>) -> Void) {
    capturing = false
    let record: ProductCaptureFrameRecord
    switch written {
    case .failure(let error):
      updateControls()
      completion(.failure(error))
      return
    case .success(let stored):
      record = stored.record
    }
    frames.append(record.json)
    persistDraft()
    updateControls()
    completion(.success(["index": record.index, "target": record.target, "role": record.role, "highResolution": record.highResolution,
                         "depth": record.depth != nil, "mask": record.maskWidth != nil, "sharpness": record.sharpness,
                         "frameCount": frames.count]))
  }

  // MARK: - Controls

  private func updateControls() {
    shutterButton.isEnabled = !ended && started && trackingNormal && !capturing && frames.count < ProductDepthLimits.maxFrames
    finishButton.isEnabled = !ended && !capturing && !frames.isEmpty
    pauseButton.isEnabled = !ended && !capturing
    cancelButton.isEnabled = !ended
  }

  @objc private func previewTapped(_ gesture: UITapGestureRecognizer) {
    guard !ended else { return }
    let point = gesture.location(in: sceneView)
    guard let query = sceneView.raycastQuery(from: point, allowing: .estimatedPlane, alignment: .any),
      let hit = sceneView.session.raycast(query).first else { return }
    seed = productCaptureVector(hit.worldTransform)
    // A new product: its box is found again, with its front towards the camera.
    box = nil; boxSource = nil; placement = nil; placementAt = nil; visionMisses = 0
    onEvent("onProductCaptureAction", ["action": "productPicked"])
  }

  @objc private func shutterTapped() { if !ended { onEvent("onProductCaptureAction", ["action": "shutter"]) } }
  @objc private func notShotTapped() { if !ended { onEvent("onProductCaptureAction", ["action": "notShot"]) } }
  @objc private func finishTapped() { if !frames.isEmpty && !capturing { end(.finished) } }
  @objc private func pauseTapped() { if !capturing { end(.paused) } }
  @objc private func cancelTapped() { end(.cancelled) }

  /// Background, a session interruption or failure, module teardown or an unexpected dismissal.
  func interrupt() { end(.interrupted) }

  // MARK: - Ending

  private func end(_ kind: ProductDepthEnd) {
    guard !ended, completion != nil else { return }
    ended = true
    updateControls()
    let keeps = kind == .paused || kind == .interrupted || kind == .storage
    guard keeps, !frames.isEmpty || hasDraft else { pauseAndSettle(kind); return }
    // The world map before the session pauses; at most 1.5 s, then without it.
    sceneView.session.getCurrentWorldMap { [weak self] map, _ in
      let data = map.flatMap { try? NSKeyedArchiver.archivedData(withRootObject: $0, requiringSecureCoding: true) }
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          self?.worldMapData = data
          self?.pauseAndSettle(kind)
        }
      }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in MainActor.assumeIsolated { self?.pauseAndSettle(kind) } }
  }

  private func pauseAndSettle(_ kind: ProductDepthEnd) {
    guard !settling else { return }
    settling = true
    sceneView.session.pause()
    // Behind the last write on the serial queue; its main hop was queued before this one.
    queue.async {
      DispatchQueue.main.async {
        MainActor.assumeIsolated { self.settle(kind) }
      }
    }
  }

  private func settle(_ kind: ProductDepthEnd) {
    guard completion != nil else { return }
    let stored = !frames.isEmpty || hasDraft
    if kind == .cancelled || (!stored && (kind == .finished || kind == .paused)) {
      release(discard: true)
      complete(.finished(["status": "cancelled"]))
      return
    }
    guard stored else {
      release(discard: true)
      complete(.failure(kind == .storage ? "STORAGE_FAILED" : "INTERRUPTED"))
      return
    }
    if kind != .finished || frames.isEmpty {
      // Paused: the draft (and the world map) stay for a resume.
      if let data = worldMapData { try? ProductDepthCaptureStore.writeWorldMap(in: folder, data) }
      guard let draft = productCaptureDraft(header, frames: frames, segments: segment + 1),
        (try? ProductDepthCaptureStore.writeDraft(in: folder, draft)) != nil else {
        release(discard: !hasDraft)
        complete(.failure("STORAGE_FAILED"))
        return
      }
      release(discard: false)
      complete(.finished(["status": "paused", "captureId": captureId, "frameCount": frames.count, "endReason": kind.reason]))
      return
    }
    var finished = header
    finished.box = box
    guard let manifest = productCaptureManifest(finished, frames: frames),
      (try? ProductDepthCaptureStore.writeManifest(in: folder, manifest)) != nil else {
      release(discard: !hasDraft)
      complete(.failure("STORAGE_FAILED"))
      return
    }
    ProductDepthCaptureStore.removeDraft(in: folder)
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

  /// Idempotent. A host torn down before it settled (the presenter gave up on it) removes its folder unless it holds a
  /// draft, which stays resumable.
  func tearDown() {
    ended = true
    completion = nil
    sceneView.session.pause()
    sceneView.session.delegate = nil
    if let observer = sceneObserver { NotificationCenter.default.removeObserver(observer) }
    sceneObserver = nil
    if let previous = previousIdleTimerDisabled { UIApplication.shared.isIdleTimerDisabled = previous }
    previousIdleTimerDisabled = nil
    release(discard: !hasDraft)
  }

  // MARK: - The live session

  private func planesChanged(_ anchors: [ARAnchor]) {
    for case let plane as ARPlaneAnchor in anchors where plane.alignment == .horizontal {
      let y = Double(plane.transform.columns.3.y) + Double(plane.center.y)
      let isFloor = ARPlaneAnchor.isClassificationSupported && plane.classification == .floor
      // A classified floor wins; otherwise the lowest horizontal plane (a table top is higher).
      if isFloor && (!floorClassified || y < (floorY ?? .infinity)) { floorY = y; floorClassified = true }
      else if !floorClassified && y < (floorY ?? .infinity) { floorY = y }
    }
  }

  private func frameUpdated(_ frame: ARFrame) {
    guard !ended else { return }
    let now = frame.timestamp
    if now - lastVisionAt >= ProductCaptureCadence.visionInterval && !visionBusy && (seed != nil || box != nil) {
      startVision(frame)
    }
    guard now - lastSignalAt >= ProductCaptureCadence.signalInterval else { return }
    let transform = productDepthColumnMajor(frame.camera.transform)
    let rate = lastPose.flatMap { productCaptureAngularRate($0.transform, transform, dt: now - $0.timestamp) }
    lastPose = (transform, now)
    lastSignalAt = now
    let tracking = productCaptureTracking(frame.camera.trackingState)
    let camera = productCaptureVector(frame.camera.transform)
    let forward = SIMD3(-Double(frame.camera.transform.columns.2.x), -Double(frame.camera.transform.columns.2.y),
                        -Double(frame.camera.transform.columns.2.z))
    if box == nil, visionMisses >= 3, let seed, let floorY, let declared = header.declared {
      box = productCaptureDeclaredBox(seed: seed, floorY: floorY, declared: declared, viewer: camera)
      boxSource = box == nil ? nil : "declared"
    }
    var signals: [String: Any] = [
      "tracking": tracking.state, "trackingReason": tracking.reason.map { $0 as Any } ?? NSNull(),
      "angularRate": rate.map { $0 as Any } ?? NSNull(),
      "ambientIntensity": frame.lightEstimate.map { Double($0.ambientIntensity) as Any } ?? NSNull(),
      "colorTemperature": frame.lightEstimate.map { Double($0.ambientColorTemperature) as Any } ?? NSNull(),
      "exposureDurationS": Double(frame.camera.exposureDuration), "exposureOffsetEV": Double(frame.camera.exposureOffset),
      "floorFound": floorY != nil, "productPicked": seed != nil, "capturing": capturing, "frameCount": frames.count,
      "maskCoverage": placement.map { $0.coverage as Any } ?? NSNull(), "maskMargin": placement.map { $0.margin as Any } ?? NSNull(),
      "maskAgeS": placementAt.map { (now - $0) as Any } ?? NSNull(), "sharpness": sharpness.map { $0 as Any } ?? NSNull(),
      "timestamp": now, "box": NSNull(), "pose": NSNull(), "aim": NSNull(), "declaredDifference": NSNull(),
    ]
    if let box {
      var json = box.json
      json["source"] = boxSource ?? "depth"
      signals["box"] = json
      if let pose = productCapturePose(camera: camera, box: box) {
        signals["pose"] = ["azimuth": pose.azimuth, "elevation": pose.elevation, "distance": pose.distance]
      }
      if let aim = productCaptureAim(camera: camera, forward: forward, target: productCaptureBoxCentre(box)) {
        signals["aim"] = ["pitch": aim.pitch, "yaw": aim.yaw]
      }
      if let declared = header.declared, boxSource == "depth" {
        // The live question's own tolerance (§19); the server card keeps the 3 % rule.
        let tolerance = ProductCaptureMathLimits.liveDeclaredTolerance
        let d = productCaptureDeclaredDifference(measured: box.size, declared: declared, tolerance: tolerance)
        signals["declaredDifference"] = ["width": d.width, "depth": d.depth, "height": d.height, "disagrees": d.disagrees,
                                         "tolerance": tolerance, "declared": declared.json]
      }
    }
    if trackingNormal != (tracking.state == "normal") {
      trackingNormal = tracking.state == "normal"
      updateControls()
    }
    onEvent("onProductCaptureSignals", signals)
  }

  private func startVision(_ frame: ARFrame) {
    lastVisionAt = frame.timestamp
    let imageSize = frame.camera.imageResolution
    let depth = frame.sceneDepth.flatMap { RoomDepthMap.copy(depth: $0.depthMap, confidence: $0.confidenceMap) }
    let input = ProductCaptureVisionInput(image: frame.capturedImage, imageSize: imageSize,
      intrinsics: productDepthIntrinsics(frame.camera.intrinsics, from: imageSize, to: Int(imageSize.width), Int(imageSize.height)),
      depth: depth, depthIntrinsics: depth.map { productDepthIntrinsics(frame.camera.intrinsics, from: imageSize, to: $0.width, $0.height) } ?? [],
      transform: productDepthColumnMajor(frame.camera.transform), camera: productCaptureVector(frame.camera.transform),
      target: box.map(productCaptureBoxCentre) ?? seed, floorY: floorY, previousYaw: box?.yaw, seed: seed, declared: header.declared)
    visionBusy = true
    let timestamp = frame.timestamp
    visionQueue.async {
      let result = autoreleasepool { () -> ProductCaptureVisionResult in
        let sharpness = productCaptureSharpness(input.image)
        guard let target = input.target, let instances = productCaptureInstances(input.image),
          let point = productCaptureProject(target, transform: input.transform, intrinsics: input.intrinsics) else {
          return ProductCaptureVisionResult(box: nil, placement: nil, sharpness: sharpness)
        }
        let label = productCaptureLabel(instances, at: point, imageSize: input.imageSize)
        guard label != 0 else { return ProductCaptureVisionResult(box: nil, placement: nil, sharpness: sharpness) }
        let binary = instances.labels.map { $0 == label ? UInt8(255) : 0 }
        let placement = productCaptureMaskPlacement(binary, width: instances.width, height: instances.height)
        var box: ProductCaptureBox?
        if let depth = input.depth, let floorY = input.floorY {
          let points = productCaptureInstancePoints(depth, instances: instances, label: label, intrinsics: input.depthIntrinsics,
                                                    transform: input.transform)
          // §19: only the points near the tapped product (a merged neighbour, a step or the wall behind grew the box).
          let near = input.seed.map { productCaptureNearSeed(points, seed: $0, floorY: floorY, declared: input.declared).points } ?? points
          box = productCaptureBox(points: near, floorY: floorY, viewer: input.camera, previousYaw: input.previousYaw)
        }
        return ProductCaptureVisionResult(box: box, placement: placement, sharpness: sharpness)
      }
      DispatchQueue.main.async {
        MainActor.assumeIsolated { self.visionFinished(result, at: timestamp) }
      }
    }
  }

  private func visionFinished(_ result: ProductCaptureVisionResult, at timestamp: TimeInterval) {
    visionBusy = false
    guard !ended else { return }
    sharpness = result.sharpness
    placement = result.placement
    placementAt = result.placement == nil ? nil : timestamp
    if let found = result.box { box = found; boxSource = "depth"; visionMisses = 0 } else if box == nil { visionMisses += 1 }
  }

  // MARK: - ARSessionDelegate (main queue by default)

  nonisolated func session(_ session: ARSession, didUpdate frame: ARFrame) {
    // Called on the main queue (no delegateQueue is set). The frame is read here and never kept.
    MainActor.assumeIsolated { self.frameUpdated(frame) }
  }

  nonisolated func session(_ session: ARSession, didAdd anchors: [ARAnchor]) {
    MainActor.assumeIsolated { self.planesChanged(anchors) }
  }

  nonisolated func session(_ session: ARSession, didUpdate anchors: [ARAnchor]) {
    MainActor.assumeIsolated { self.planesChanged(anchors) }
  }

  nonisolated func sessionWasInterrupted(_ session: ARSession) {
    DispatchQueue.main.async { [weak self] in MainActor.assumeIsolated { self?.interrupt() } }
  }

  nonisolated func session(_ session: ARSession, didFailWithError error: Error) {
    DispatchQueue.main.async { [weak self] in MainActor.assumeIsolated { self?.interrupt() } }
  }
}

enum ProductCaptureStillError: Error {
  /// `encode`: no JPEG at either edge; `invalid`: the record failed a check (named); `write`: the files did not write.
  case busy, notReady, full, invalidArgument, encode, write
  case invalid(String)
  var code: String {
    switch self {
    case .busy: return "BUSY"
    case .notReady: return "NOT_READY"
    case .full: return "FULL"
    case .invalidArgument: return "INVALID_ARGUMENT"
    case .encode: return "STILL_ENCODE_FAILED"
    case .invalid: return "STILL_INVALID"
    case .write: return "STILL_WRITE_FAILED"
    }
  }
  /// The record's failed check (`ProductCaptureFrameRecord.invalidReason`), for the diagnostics line.
  var check: String? { if case .invalid(let reason) = self { return reason } else { return nil } }
}

/// Bridge lifecycle for startProductDepthCapture, as HomeCapturePresenter: camera authorisation, scene activation,
/// the capture folder, full-screen presentation and a 2 s settle safety net. While the host is up, JS reaches it through
/// `setGuidance`, `setNotShot` and `captureStill`.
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
             onEvent: @escaping (String, [String: Any]) -> Void, completion: @escaping (ProductDepthOutcome) -> Void) {
    self.completion = completion
    guard isProductDepthCaptureSupported() else { finish(.failure("UNSUPPORTED")); return }
    let authorization = AVCaptureDevice.authorizationStatus(for: .video)
    guard authorization != .denied && authorization != .restricted else { finish(.failure("CAMERA_DENIED")); return }
    let present = { [weak self] in self?.present(labels: labels, options: options, ownerKey: ownerKey, store: store, onEvent: onEvent) }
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

  func setGuidance(_ state: [String: Any]) { host?.setGuidance(state) }
  func setNotShot(_ targets: [String]) -> Bool { host?.setNotShot(targets) ?? false }
  func captureStill(_ request: ProductCaptureStillRequest, completion: @escaping (Result<[String: Any], ProductCaptureStillError>) -> Void) {
    guard let host else { completion(.failure(.notReady)); return }
    host.captureStill(request, completion: completion)
  }

  private func present(labels: [String: String], options: [String: Any], ownerKey: String, store: ProductDepthCaptureStore,
                       onEvent: @escaping (String, [String: Any]) -> Void) {
    guard let presenter = presenter(), let scene = presenter.viewIfLoaded?.window?.windowScene, !finishing,
      !presenter.isBeingDismissed, !presenter.isBeingPresented else { finish(.failure("INTERRUPTED")); return }
    sceneActivation.wait(for: scene) { [weak self, weak presenter] foreground in
      MainActor.assumeIsolated {
        guard let self, !self.finishing, self.completion != nil else { return }
        guard foreground, let presenter, presenter.viewIfLoaded?.window?.windowScene === scene,
          !presenter.isBeingDismissed, !presenter.isBeingPresented else { self.finish(.failure("INTERRUPTED")); return }
        let host: ProductDepthCaptureHost
        let settle: (ProductDepthOutcome) -> Void = { [weak self] outcome in self?.finish(outcome) }
        if let resumeId = options["resumeCaptureId"] as? String {
          // A paused capture: its draft's header and frames, the next session number and the saved world map.
          let opened: (folder: URL, draft: [String: Any])
          do { opened = try store.reopen(ownerKey, captureId: resumeId) }
          catch { self.finish(.failure((error as? ProductDepthStoreError)?.code ?? "STORAGE_FAILED")); return }
          guard let resumed = productCaptureResume(opened.draft) else {
            store.release(opened.folder, discard: false)
            self.finish(.failure("INVALID_ARGUMENT")); return
          }
          let map = ProductDepthCaptureStore.readWorldMap(in: opened.folder)
            .flatMap { try? NSKeyedUnarchiver.unarchivedObject(ofClass: ARWorldMap.self, from: $0) }
          host = ProductDepthCaptureHost(labels: labels, header: resumed.header, store: store, folder: opened.folder, segment: resumed.segments,
                                         frames: resumed.frames, worldMap: map, onEvent: onEvent, completion: settle)
        } else {
          let captureId = UUID().uuidString.lowercased()
          guard let header = ProductCaptureHeader.fromOptions(options, captureId: captureId, createdAt: Date(),
                                                              deviceModel: productDepthDeviceModel()) else {
            self.finish(.failure("INVALID_ARGUMENT")); return
          }
          guard let folder = try? store.create(ownerKey, captureId: captureId) else { self.finish(.failure("STORAGE_FAILED")); return }
          host = ProductDepthCaptureHost(labels: labels, header: header, store: store, folder: folder, onEvent: onEvent, completion: settle)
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
