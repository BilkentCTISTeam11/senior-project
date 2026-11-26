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
// OC-12 §19 (device test 1): no error ejects the vendor. A failed still keeps the host open (JS shows its code); an ARKit
// interruption (or the app in the background) pauses with a line and goes on at `sessionInterruptionEnded`; an ARKit
// failure shows its code and "Tekrar dene", which runs the configuration again as a new session number. With the test
// flag (`diagnostics: true`) the host appends numbers-only lines to ProductDepthDiagnostics.swift's day file.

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
  /// How many foreground instances Vision found (for the diagnostics line).
  var count = 0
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
  return ProductCaptureInstances(labels: labels, width: width, height: height, count: observation.allInstances.count)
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
  // For the diagnostics line (§19): Vision's instances, the chosen label, the points before and after the seed filter.
  var instanceCount: Int?
  var label: Int = 0
  var pointsBefore = 0
  var pointsAfter = 0
  var radius: Double?
  var centre: SIMD2<Double>?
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
  case finished, paused, interrupted, cancelled
  var reason: String {
    switch self {
    case .finished: return "finished"
    case .paused: return "paused"
    case .interrupted: return "interrupted"
    case .cancelled: return "cancelled"
    }
  }
}

/// The capture screen: the camera preview, the guidance line and the plan's progress (both set by JS), and the
/// buttons "Deklanşör" (manual still), "Çekilmedi" (this target is not shot), "Ara ver", "Bitir" and "Vazgeç". A tap on
/// the preview picks the product. The ending is settled on the main thread behind the last write:
/// - "Vazgeç" removes the folder (a resumed capture's earlier frames too) and resolves `{status: "cancelled"}`;
/// - "Bitir" writes the manifest, removes the draft and resolves `{status: "finished", captureId, frameCount, endReason}`;
/// - "Ara ver" or an ending forced from outside (module teardown, the presenter giving up, an unexpected dismissal) keep
///   the draft (rewritten after every still) and ARKit's world map when it can be had, and resolve
///   `{status: "paused", captureId, frameCount, endReason}`: the capture is resumable;
/// - a capture with frames is never discarded: a manifest or draft that cannot be written resolves paused (endReason
///   `storage`) while an earlier draft stands, else rejects STORAGE_FAILED and leaves the folder;
/// - an ending with nothing stored removes the folder and resolves cancelled (Bitir/Ara ver) or rejects INTERRUPTED.
/// A failed still, an ARKit interruption and an ARKit failure do not end the capture (§19).
@MainActor
final class ProductDepthCaptureHost: UIViewController, ARSessionDelegate {
  private let labels: [String: String]
  private var header: ProductCaptureHeader
  private let store: ProductDepthCaptureStore
  private let folder: URL
  /// This ARKit session's number; a retry after an ARKit failure starts the next one (§19).
  private var segment: Int
  private let onEvent: (String, [String: Any]) -> Void
  private let diagnostics: ProductDepthDiagnostics?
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
  private let retryButton = UIButton(type: .system)
  private var appliedButtonLayout: ProductCaptureButtonLayout?
  private var contentSizeObserver: NSObjectProtocol?
  private var deactivateObserver: NSObjectProtocol?
  /// ARKit stopped the session (an interruption, or the app in the background) or failed: JS's lines wait until it is back.
  private var interrupted = false
  private var failedCode: String?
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
  private var lastTracking: (state: String, reason: String?) = ("not_available", nil)

  private let worldMap: ARWorldMap?
  /// The folder holds a draft (resumed, or one was written): an unsettled teardown keeps it for a resume.
  private var hasDraft: Bool
  private var worldMapData: Data?
  private var settling = false

  /// `segment` is this ARKit session's number (0 for a new capture, the draft's session count on a resume); `frames`
  /// and `worldMap` come from the draft.
  init(labels: [String: String], header: ProductCaptureHeader, store: ProductDepthCaptureStore, folder: URL, segment: Int = 0,
       frames: [[String: Any]] = [], worldMap: ARWorldMap? = nil, diagnostics: ProductDepthDiagnostics? = nil,
       onEvent: @escaping (String, [String: Any]) -> Void, completion: @escaping (ProductDepthOutcome) -> Void) {
    self.labels = labels; self.header = header; self.store = store; self.folder = folder; self.segment = segment
    self.frames = frames; self.worldMap = worldMap; self.hasDraft = segment > 0; self.diagnostics = diagnostics; self.onEvent = onEvent
    self.completion = completion
    super.init(nibName: nil, bundle: nil)
  }

  /// One diagnostics line (only with the test flag; ProductDepthDiagnostics.swift decides what a line may hold).
  private func log(_ event: String, _ fields: [String: Any] = [:]) { diagnostics?.append(event, fields) }

  /// JS's own decision line (`appendProductCaptureDiagnostics`); false without diagnostics or when refused.
  func appendDiagnostics(_ fields: [String: Any]) -> Bool { diagnostics?.appendJS(fields) ?? false }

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

    // §19: two rows, one line per title (ProductCaptureControls.swift sets the size for the width and text size).
    for (button, key, prominent) in [(cancelButton, "cancel", false), (notShotButton, "notShot", false), (shutterButton, "shutter", true),
                                     (pauseButton, "pause", false), (finishButton, "finish", false), (retryButton, "retry", true)] {
      var configuration: UIButton.Configuration = prominent ? .borderedProminent() : .bordered()
      configuration.title = captureLabel(labels, key)
      configuration.baseForegroundColor = prominent ? .white : .label
      if !prominent { configuration.baseBackgroundColor = .systemBackground }
      let inset = CGFloat(ProductCaptureControlLimits.titleInset)
      configuration.contentInsets = NSDirectionalEdgeInsets(top: 10, leading: inset, bottom: 10, trailing: inset)
      configuration.titleLineBreakMode = .byClipping
      button.configuration = configuration
      // The configuration rebuilds its title label: these are set again on every update.
      button.configurationUpdateHandler = { button in
        button.titleLabel?.numberOfLines = 1
        button.titleLabel?.adjustsFontSizeToFitWidth = true
        button.titleLabel?.minimumScaleFactor = CGFloat(ProductCaptureControlLimits.minimumScale)
        button.titleLabel?.lineBreakMode = .byClipping
      }
    }
    cancelButton.addTarget(self, action: #selector(cancelTapped), for: .touchUpInside)
    notShotButton.addTarget(self, action: #selector(notShotTapped), for: .touchUpInside)
    shutterButton.addTarget(self, action: #selector(shutterTapped), for: .touchUpInside)
    finishButton.addTarget(self, action: #selector(finishTapped), for: .touchUpInside)
    pauseButton.addTarget(self, action: #selector(pauseTapped), for: .touchUpInside)
    retryButton.addTarget(self, action: #selector(retryTapped), for: .touchUpInside)
    retryButton.isHidden = true

    let top = UIStackView(arrangedSubviews: [guidance, retryButton, progress])
    top.axis = .vertical
    top.spacing = 8
    top.translatesAutoresizingMaskIntoConstraints = false
    let upper = UIStackView(arrangedSubviews: [notShotButton, pauseButton, cancelButton])
    upper.axis = .horizontal
    upper.distribution = .fillEqually
    let lower = UIStackView(arrangedSubviews: [shutterButton, finishButton])
    lower.axis = .horizontal
    lower.distribution = .fill
    let buttons = UIStackView(arrangedSubviews: [upper, lower])
    buttons.axis = .vertical
    for stack in [upper, lower, buttons] { stack.spacing = CGFloat(ProductCaptureControlLimits.spacing) }
    buttons.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(top)
    view.addSubview(buttons)
    let guide = view.safeAreaLayoutGuide
    let margin = CGFloat(ProductCaptureControlLimits.sideMargin)
    NSLayoutConstraint.activate([
      sceneView.topAnchor.constraint(equalTo: view.topAnchor),
      sceneView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
      sceneView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      sceneView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      top.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
      top.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
      top.topAnchor.constraint(equalTo: guide.topAnchor, constant: 12),
      guidance.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
      buttons.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: margin),
      buttons.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -margin),
      buttons.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -12),
      upper.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
      lower.heightAnchor.constraint(greaterThanOrEqualToConstant: 48),
      // The shutter is twice "Bitir", as `productCaptureButtonLayout` lays it out.
      shutterButton.widthAnchor.constraint(equalTo: finishButton.widthAnchor, multiplier: 2),
    ])
    contentSizeObserver = NotificationCenter.default.addObserver(
      forName: UIContentSizeCategory.didChangeNotification, object: nil, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.view.setNeedsLayout() }
    }
    updateControls()
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    applyButtonLayout()
  }

  /// The title size from `productCaptureButtonLayout` for the safe area's width and the user's text size.
  private func applyButtonLayout() {
    let width = Double(view.safeAreaLayoutGuide.layoutFrame.width)
    guard width > 0 else { return }
    let preferred = Double(UIFont.preferredFont(forTextStyle: .body, compatibleWith: traitCollection).pointSize)
    let titles = Dictionary(uniqueKeysWithValues: (ProductCaptureControlLimits.topRow + ProductCaptureControlLimits.bottomRow)
      .map { ($0, captureLabel(labels, $0)) })
    let layout = productCaptureButtonLayout(width: width, preferredFontSize: preferred, labels: titles)
    guard layout != appliedButtonLayout else { return }
    appliedButtonLayout = layout
    let font = UIFont.systemFont(ofSize: CGFloat(layout.fontSize), weight: .semibold)
    for button in [notShotButton, pauseButton, cancelButton, shutterButton, finishButton, retryButton] {
      button.configuration?.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
        var outgoing = incoming
        outgoing.font = font
        return outgoing
      }
      button.setNeedsUpdateConfiguration()
    }
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard !started, !ended else { return }
    started = true
    guard let scene = view.window?.windowScene else { end(.interrupted); return }
    // §19: the background pauses (ARKit interrupts the session too) and the capture goes on when the app is back.
    sceneObserver = NotificationCenter.default.addObserver(
      forName: UIScene.didEnterBackgroundNotification, object: scene, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.sessionPaused(reason: "background") }
    }
    // Before the app leaves the foreground (and iOS may end it there), the world map is saved beside the draft, so a
    // resume relocalises into the same world frame as before (what the old background ending did).
    deactivateObserver = NotificationCenter.default.addObserver(
      forName: UIScene.willDeactivateNotification, object: scene, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.saveWorldMap() }
    }
    previousIdleTimerDisabled = UIApplication.shared.isIdleTimerDisabled
    UIApplication.shared.isIdleTimerDisabled = true
    log("start", ["resumed": segment > 0, "segment": segment, "frameCount": frames.count, "declaredSet": header.declared != nil])
    runSession()
  }

  /// Runs the world-tracking configuration: the first run resets; a retry after a failure runs it again (a new session
  /// number). A resumed capture relocalises to its paused session's map either way.
  private func runSession() {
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

  // MARK: - Interruptions and failures (§19): pause with a line, never end

  /// With frames stored, ARKit's current world map is written beside the draft (best effort; the session may already
  /// refuse it).
  private func saveWorldMap() {
    guard !ended, !frames.isEmpty else { return }
    sceneView.session.getCurrentWorldMap { [weak self] map, _ in
      guard let data = map.flatMap({ try? NSKeyedArchiver.archivedData(withRootObject: $0, requiringSecureCoding: true) }) else { return }
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          guard let self, !self.ended else { return }
          self.worldMapData = data
          let folder = self.folder
          self.queue.async { try? ProductDepthCaptureStore.writeWorldMap(in: folder, data) }
        }
      }
    }
  }

  /// An ARKit interruption or the app in the background: the line says so; JS's lines wait (no signals arrive).
  private func sessionPaused(reason: String) {
    guard !ended, failedCode == nil else { return }
    if !interrupted { log("interruption", ["reason": reason, "frameCount": frames.count]) }
    interrupted = true
    trackingNormal = false
    showLine(captureLabel(labels, "interrupted"))
    updateControls()
  }

  private func sessionResumed() {
    guard !ended, interrupted else { return }
    interrupted = false
    log("interruptionEnded", ["frameCount": frames.count])
    if failedCode == nil { showLine(captureLabel(labels, "resumed")) }
    updateControls()
  }

  /// ARKit failed: the line shows its code (`ARKIT_<code>`) and "Tekrar dene" runs the configuration again.
  private func sessionFailed(_ error: Error) {
    guard !ended else { return }
    let code = "ARKIT_\((error as NSError).code)"
    failedCode = code
    trackingNormal = false
    log("failure", ["code": code, "frameCount": frames.count])
    showLine(captureLabel(labels, "failed").replacingOccurrences(of: "{code}", with: code))
    retryButton.isHidden = false
    updateControls()
  }

  @objc private func retryTapped() {
    guard !ended, failedCode != nil, !settling else { return }
    failedCode = nil
    interrupted = false
    retryButton.isHidden = true
    // The world frame starts again: what was found in it goes, and later stills are the next session number (the
    // draft's `segments`). A resumed capture relocalises to its saved map; a new one has no map, so its stills before
    // and after the retry are NOT in one world frame (§19.2; the server only reads `segment`, it does not align them).
    if !frames.isEmpty { segment += 1 }
    floorY = nil; floorClassified = false; seed = nil; box = nil; boxSource = nil; placement = nil; placementAt = nil; sharpness = nil
    visionMisses = 0; lastPose = nil; lastSignalAt = 0; lastVisionAt = 0
    log("retry", ["segment": segment, "frameCount": frames.count])
    showLine(captureLabel(labels, "pickProduct"))
    persistDraftIfStored()
    runSession()
    updateControls()
  }

  private func showLine(_ line: String) {
    guard !line.isEmpty, line != guidance.text else { return }
    guidance.text = line
    UIAccessibility.post(notification: .announcement, argument: line)
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    if !ended && (isBeingDismissed || presentingViewController == nil) { interrupt() }
  }

  // MARK: - JS

  /// The line and the plan's progress from JS's rule engine (`setProductCaptureGuidance`); a changed line is announced.
  func setGuidance(_ state: [String: Any]) {
    guard !ended else { return }
    // While ARKit is stopped or failed, the host's own line (and its code) stays.
    if let line = state["line"] as? String, !interrupted, failedCode == nil { showLine(line) }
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

  /// After a retry the draft carries the new session count, once a still is stored.
  private func persistDraftIfStored() { if !frames.isEmpty { persistDraft() } }

  /// One still, one at a time: rejects BUSY while one is in flight, NOT_READY without normal tracking, FULL at 40.
  func captureStill(_ request: ProductCaptureStillRequest, completion: @escaping (Result<[String: Any], ProductCaptureStillError>) -> Void) {
    guard !ended else { completion(.failure(.notReady)); return }
    guard !capturing else { completion(.failure(.busy)); return }
    guard frames.count < ProductDepthLimits.maxFrames else { completion(.failure(.full)); return }
    guard trackingNormal, !interrupted, failedCode == nil, sceneView.session.currentFrame != nil else { completion(.failure(.notReady)); return }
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
      capturing = false; updateControls()
      log("stillFailed", ["outcome": "failed", "code": ProductCaptureStillError.notReady.code, "frameCount": frames.count])
      completion(.failure(.notReady)); return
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
      var fields: [String: Any] = ["outcome": "failed", "code": error.code, "frameCount": frames.count]
      if let check = error.check { fields["check"] = check }
      log("stillFailed", fields)
      updateControls()
      completion(.failure(error))
      return
    case .success(let stored):
      record = stored.record
      log("still", ["outcome": "stored", "target": record.target, "role": record.role, "auto": record.auto, "highResolution": record.highResolution,
                    "depth": record.depth != nil, "mask": record.maskWidth != nil, "jpegEdge": stored.jpegEdge, "imageWidth": record.imageWidth,
                    "imageHeight": record.imageHeight, "sharpness": record.sharpness, "lightNil": record.light == nil,
                    "exposureNil": record.exposure == nil, "segment": record.segment, "frameCount": frames.count + 1])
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
    shutterButton.isEnabled = !ended && started && trackingNormal && !interrupted && failedCode == nil && !capturing
      && frames.count < ProductDepthLimits.maxFrames
    finishButton.isEnabled = !ended && !capturing && !frames.isEmpty
    pauseButton.isEnabled = !ended && !capturing
    cancelButton.isEnabled = !ended
  }

  @objc private func previewTapped(_ gesture: UITapGestureRecognizer) {
    guard !ended else { return }
    let point = gesture.location(in: sceneView)
    guard let query = sceneView.raycastQuery(from: point, allowing: .estimatedPlane, alignment: .any),
      let hit = sceneView.session.raycast(query).first else {
      log("tap", ["seedSet": false, "floorFound": floorY != nil])
      return
    }
    seed = productCaptureVector(hit.worldTransform)
    // A new product: its box is found again, with its front towards the camera.
    box = nil; boxSource = nil; placement = nil; placementAt = nil; visionMisses = 0
    if let seed { log("tap", ["seedSet": true, "seedX": seed.x, "seedY": seed.y, "seedZ": seed.z, "floorFound": floorY != nil, "floorY": floorY as Any]) }
    onEvent("onProductCaptureAction", ["action": "productPicked"])
  }

  @objc private func shutterTapped() {
    guard !ended else { return }
    log("shutter", ["frameCount": frames.count])
    onEvent("onProductCaptureAction", ["action": "shutter"])
  }
  @objc private func notShotTapped() { if !ended { onEvent("onProductCaptureAction", ["action": "notShot"]) } }
  @objc private func finishTapped() { if !frames.isEmpty && !capturing { end(.finished) } }
  @objc private func pauseTapped() { if !capturing { end(.paused) } }
  @objc private func cancelTapped() { end(.cancelled) }

  /// An ending forced from outside: module teardown, the presenter giving up or an unexpected dismissal. (ARKit's own
  /// interruptions and failures pause instead, §19.)
  func interrupt() { end(.interrupted) }

  // MARK: - Ending

  private func end(_ kind: ProductDepthEnd) {
    guard !ended, completion != nil else { return }
    ended = true
    updateControls()
    log("end", ["endKind": kind.reason, "frameCount": frames.count])
    let keeps = kind == .paused || kind == .interrupted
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
      // Nothing was captured: there is nothing to keep.
      release(discard: true)
      complete(.failure("INTERRUPTED"))
      return
    }
    if kind != .finished || frames.isEmpty { keepPaused(kind.reason); return }
    var finished = header
    finished.box = box
    guard let manifest = productCaptureManifest(finished, frames: frames),
      (try? ProductDepthCaptureStore.writeManifest(in: folder, manifest)) != nil else {
      // §19: a capture with frames is never discarded; without its manifest it stays a resumable draft.
      keepPaused("storage")
      return
    }
    ProductDepthCaptureStore.removeDraft(in: folder)
    release(discard: false)
    complete(.finished(["status": "finished", "captureId": captureId, "frameCount": frames.count, "endReason": kind.reason]))
  }

  /// Paused: the draft (and the world map) stay for a resume. A draft that cannot be rewritten leaves the last one written
  /// (after the last stored still), and the capture still resolves paused (endReason `storage`); with no draft on disk it
  /// rejects STORAGE_FAILED, and the folder is left as it is either way.
  private func keepPaused(_ reason: String) {
    if let data = worldMapData { try? ProductDepthCaptureStore.writeWorldMap(in: folder, data) }
    let written = productCaptureDraft(header, frames: frames, segments: segment + 1)
      .map { (try? ProductDepthCaptureStore.writeDraft(in: folder, $0)) != nil } ?? false
    let onDisk = written || ProductDepthCaptureStore.hasDraft(in: folder)
    release(discard: false)
    guard onDisk else { complete(.failure("STORAGE_FAILED")); return }
    complete(.finished(["status": "paused", "captureId": captureId, "frameCount": frames.count, "endReason": written ? reason : "storage"]))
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
    if let observer = contentSizeObserver { NotificationCenter.default.removeObserver(observer) }
    contentSizeObserver = nil
    if let observer = deactivateObserver { NotificationCenter.default.removeObserver(observer) }
    deactivateObserver = nil
    if let previous = previousIdleTimerDisabled { UIApplication.shared.isIdleTimerDisabled = previous }
    previousIdleTimerDisabled = nil
    release(discard: !hasDraft)
  }

  // MARK: - The live session

  private func planesChanged(_ anchors: [ARAnchor]) {
    let before = (floorY, floorClassified)
    for case let plane as ARPlaneAnchor in anchors where plane.alignment == .horizontal {
      let y = Double(plane.transform.columns.3.y) + Double(plane.center.y)
      let isFloor = ARPlaneAnchor.isClassificationSupported && plane.classification == .floor
      // A classified floor wins; otherwise the lowest horizontal plane (a table top is higher).
      if isFloor && (!floorClassified || y < (floorY ?? .infinity)) { floorY = y; floorClassified = true }
      else if !floorClassified && y < (floorY ?? .infinity) { floorY = y }
    }
    // §19: each change of the floor (a step can be the lower level), at most once per centimetre.
    if let y = floorY, before.0.map({ abs($0 - y) >= 0.01 }) ?? true || before.1 != floorClassified {
      log("floor", ["floorFound": true, "floorClassified": floorClassified, "floorY": y])
    }
  }

  private func frameUpdated(_ frame: ARFrame) {
    guard !ended, failedCode == nil else { return }
    // A frame means the session runs again (back from the background without an interruption-ended call).
    if interrupted { sessionResumed() }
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
    lastTracking = tracking
    if trackingNormal != (tracking.state == "normal") && !interrupted && failedCode == nil {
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
        guard label != 0 else {
          var none = ProductCaptureVisionResult(box: nil, placement: nil, sharpness: sharpness)
          none.instanceCount = instances.count
          return none
        }
        let binary = instances.labels.map { $0 == label ? UInt8(255) : 0 }
        let placement = productCaptureMaskPlacement(binary, width: instances.width, height: instances.height)
        var result = ProductCaptureVisionResult(box: nil, placement: placement, sharpness: sharpness)
        result.instanceCount = instances.count
        result.label = Int(label)
        if let depth = input.depth, let floorY = input.floorY {
          let points = productCaptureInstancePoints(depth, instances: instances, label: label, intrinsics: input.depthIntrinsics,
                                                    transform: input.transform)
          // §19: only the points near the tapped product (a merged neighbour, a step or the wall behind grew the box).
          var near = points
          if let seed = input.seed {
            let kept = productCaptureNearSeed(points, seed: seed, floorY: floorY, declared: input.declared)
            near = kept.points; result.radius = kept.radius; result.centre = kept.centre
          }
          result.pointsBefore = points.count
          result.pointsAfter = near.count
          let box = productCaptureBox(points: near, floorY: floorY, viewer: input.camera, previousYaw: input.previousYaw)
          return ProductCaptureVisionResult(box: box, placement: placement, sharpness: sharpness, instanceCount: result.instanceCount,
            label: result.label, pointsBefore: result.pointsBefore, pointsAfter: result.pointsAfter, radius: result.radius, centre: result.centre)
        }
        return result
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
    guard diagnostics != nil else { return }
    var vision: [String: Any] = ["label": result.label, "tracking": lastTracking.state, "visionMisses": visionMisses, "seedSet": seed != nil,
                                 "floorFound": floorY != nil, "floorClassified": floorClassified]
    if let count = result.instanceCount { vision["instanceCount"] = count }
    if let reason = lastTracking.reason { vision["trackingReason"] = reason }
    if let placement = result.placement { vision["maskCoverage"] = placement.coverage; vision["maskMargin"] = placement.margin }
    // The seed filter's numbers on every pass, also when it left too few points for a box.
    var filter: [String: Any] = [:]
    if result.pointsBefore > 0 || result.radius != nil { filter["pointsBefore"] = result.pointsBefore; filter["pointsAfter"] = result.pointsAfter }
    if let radius = result.radius { filter["radius"] = radius }
    if let centre = result.centre { filter["centreX"] = centre.x; filter["centreZ"] = centre.y }
    log("vision", vision.merging(filter) { $1 })
    guard let found = result.box else { return }
    var fields: [String: Any] = ["boxWidth": found.size.width, "boxDepth": found.size.depth, "boxHeight": found.size.height, "boxSource": "depth",
                                 "floorY": found.floorY, "liveTolerance": ProductCaptureMathLimits.liveDeclaredTolerance,
                                 "resultTolerance": ProductCaptureMathLimits.declaredTolerance]
    fields.merge(filter) { $1 }
    if let declared = header.declared {
      let d = productCaptureDeclaredDifference(measured: found.size, declared: declared, tolerance: ProductCaptureMathLimits.liveDeclaredTolerance)
      fields.merge(["declaredWidth": declared.width, "declaredDepth": declared.depth, "declaredHeight": declared.height,
                    "diffWidth": d.width, "diffDepth": d.depth, "diffHeight": d.height, "disagrees": d.disagrees]) { $1 }
    }
    log("box", fields)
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

  // §19: an interruption pauses and the session goes on at its end (relocalising, so earlier stills keep their world
  // frame); a failure shows its code and the retry. Neither ends the capture.
  nonisolated func sessionWasInterrupted(_ session: ARSession) {
    DispatchQueue.main.async { [weak self] in MainActor.assumeIsolated { self?.sessionPaused(reason: "session") } }
  }

  nonisolated func sessionInterruptionEnded(_ session: ARSession) {
    DispatchQueue.main.async { [weak self] in MainActor.assumeIsolated { self?.sessionResumed() } }
  }

  nonisolated func sessionShouldAttemptRelocalization(_ session: ARSession) -> Bool { true }

  nonisolated func session(_ session: ARSession, didFailWithError error: Error) {
    DispatchQueue.main.async { [weak self] in MainActor.assumeIsolated { self?.sessionFailed(error) } }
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
  /// JS's diagnostics line while a host with diagnostics is up; false otherwise.
  func appendDiagnostics(_ fields: [String: Any]) -> Bool { host?.appendDiagnostics(fields) ?? false }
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
        // §19: the test build's diagnostics file, only when JS asks for it (the test-stack flag); pruned to 7 days here.
        let diagnostics = (options["diagnostics"] as? Bool) == true ? ProductDepthDiagnostics.standard() : nil
        diagnostics?.prune()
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
                                         frames: resumed.frames, worldMap: map, diagnostics: diagnostics, onEvent: onEvent, completion: settle)
        } else {
          let captureId = UUID().uuidString.lowercased()
          guard let header = ProductCaptureHeader.fromOptions(options, captureId: captureId, createdAt: Date(),
                                                              deviceModel: productDepthDeviceModel()) else {
            self.finish(.failure("INVALID_ARGUMENT")); return
          }
          guard let folder = try? store.create(ownerKey, captureId: captureId) else { self.finish(.failure("STORAGE_FAILED")); return }
          host = ProductDepthCaptureHost(labels: labels, header: header, store: store, folder: folder, diagnostics: diagnostics, onEvent: onEvent,
                                         completion: settle)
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
