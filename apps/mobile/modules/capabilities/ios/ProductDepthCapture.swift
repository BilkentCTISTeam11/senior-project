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

/// The small grey copy of a camera image's luma plane (bi-planar YCbCr, as ARKit gives); nil for another format.
func productCaptureGreyCopy(_ buffer: CVPixelBuffer) -> (grey: [UInt8], width: Int, height: Int)? {
  let format = CVPixelBufferGetPixelFormatType(buffer)
  guard format == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange || format == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
    CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else { return nil }
  defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
  let width = CVPixelBufferGetWidthOfPlane(buffer, 0), height = CVPixelBufferGetHeightOfPlane(buffer, 0)
  let row = CVPixelBufferGetBytesPerRowOfPlane(buffer, 0)
  guard let base = CVPixelBufferGetBaseAddressOfPlane(buffer, 0)?.assumingMemoryBound(to: UInt8.self), height > 0 else { return nil }
  let plane = UnsafeBufferPointer(start: base, count: row * (height - 1) + width)
  return productCaptureGrey(plane, width: width, height: height, bytesPerRow: row, maxEdge: ProductCaptureCadence.sharpnessEdge)
}

/// The Laplacian sharpness of a camera image (its small grey copy); nil for another format.
func productCaptureSharpness(_ buffer: CVPixelBuffer) -> Double? {
  guard let grey = productCaptureGreyCopy(buffer) else { return nil }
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

/// OC-12 §21.3: what a Vision pass or a still needs to align the product's turn: a copy of the tracker (its reference and
/// last turn), the pivot (the locked box's centre on the floor), the turned box's centre and the radius its points are kept
/// in, and the floor's height.
struct ProductCaptureTurnInput {
  let tracker: ProductCaptureTurnTracker
  let pivot: SIMD2<Double>
  let centre: SIMD2<Double>
  let radius: Double
  let floorY: Double
  /// The host's count of new world frames and modes: a result made for an older one is dropped.
  let generation: Int

  func floorPoints(_ points: [SIMD3<Double>]) -> [ProductCaptureFloorPoint] {
    productCaptureFloorPoints(points, floorY: floorY, centre: centre, radius: radius)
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
  /// §21.3: with the turn tracked and a reference, the pass aligns the product's points live too.
  let turn: ProductCaptureTurnInput?
  /// OC-12 P2.3: the locked box (after "Doğru", world-fixed: not turned with the product, as a wall does not turn),
  /// whose back the pass looks behind for a wall; nil before.
  let wallBox: ProductCaptureBox?
  /// OC-12 P2.5: this pass's frame is recorded (its index, time and the last signals); nil without a recording or not due.
  var record: ProductCaptureRecordInput?

  init(image: CVPixelBuffer, imageSize: CGSize, intrinsics: [Double], depth: RoomDepthMap?, depthIntrinsics: [Double], transform: [Double],
       camera: SIMD3<Double>, target: SIMD3<Double>?, floorY: Double?, previousYaw: Double?, seed: SIMD3<Double>?, declared: ProductCaptureSize?,
       turn: ProductCaptureTurnInput?, wallBox: ProductCaptureBox?) {
    self.image = image; self.imageSize = imageSize; self.intrinsics = intrinsics; self.depth = depth; self.depthIntrinsics = depthIntrinsics
    self.transform = transform; self.camera = camera; self.target = target; self.floorY = floorY; self.previousYaw = previousYaw
    self.seed = seed; self.declared = declared; self.turn = turn; self.wallBox = wallBox
  }
}

/// OC-12 P2.5: a recorded frame's numbers taken on the main queue (its index, session time and the last signals to JS).
final class ProductCaptureRecordInput: @unchecked Sendable {
  let index: Int
  let t: TimeInterval
  let signals: [String: Any]?
  init(index: Int, t: TimeInterval, signals: [String: Any]?) { self.index = index; self.t = t; self.signals = signals }
}

/// OC-12 P2.5: the recorded camera image, 512 px long side, JPEG 70 (the sensor orientation, as the stills).
func productDepthRecordingJPEG(_ image: CVPixelBuffer, context: CIContext) -> (data: Data, width: Int, height: Int)? {
  let sourceWidth = CVPixelBufferGetWidth(image), sourceHeight = CVPixelBufferGetHeight(image)
  let size = productDepthImageSize(width: sourceWidth, height: sourceHeight, maxEdge: ProductDepthRecordingLimits.imageEdge)
  guard size.width > 0, size.height > 0, let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
  let picture = CIImage(cvPixelBuffer: image)
    .transformed(by: CGAffineTransform(scaleX: CGFloat(size.width) / CGFloat(sourceWidth), y: CGFloat(size.height) / CGFloat(sourceHeight)))
    .cropped(to: CGRect(x: 0, y: 0, width: size.width, height: size.height))
  let quality = CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String)
  guard let data = context.jpegRepresentation(of: picture, colorSpace: space, options: [quality: ProductDepthRecordingLimits.jpegQuality]) else { return nil }
  return (data, size.width, size.height)
}

/// OC-12 P2.5: a recorded frame's json: `{t, transform, intrinsics, depthSize, box?, turn?, signals?}`, plus the image's
/// and the mask's size and the depth's own intrinsics. `intrinsics` are for the recorded JPEG's size.
func productDepthRecordingFrameJSON(t: TimeInterval, transform: [Double], intrinsics: [Double], imageSize: (width: Int, height: Int)?,
                                    depth: RoomDepthMap?, depthIntrinsics: [Double], mask: (width: Int, height: Int)?,
                                    box: [String: Any]?, turn: [String: Any]?, signals: [String: Any]?, source: String) -> [String: Any] {
  var json: [String: Any] = ["t": t, "transform": transform, "intrinsics": intrinsics, "source": source,
                             "depthSize": depth.map { [$0.width, $0.height] as Any } ?? NSNull()]
  if let imageSize { json["imageSize"] = [imageSize.width, imageSize.height] }
  if depth != nil { json["depthIntrinsics"] = depthIntrinsics; json["hasConfidence"] = depth?.confidence != nil }
  if let mask { json["maskSize"] = [mask.width, mask.height] }
  if let box { json["box"] = box }
  if let turn { json["turn"] = turn }
  if let signals, JSONSerialization.isValidJSONObject(signals) { json["signals"] = signals }
  return json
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
  /// §21.3: the live alignment of the product's turn (nil without tracking, a reference or enough points).
  var turn: ProductCaptureTurnResult?
  /// Wave 1 Code Review (M7): the floor points of a tracked pass whose alignment was nil for too few of them.
  var turnTooFewPoints: Int?
  /// §22.3 (W1.6): the heights of the bands the box's width and depth came from (the measure lines are drawn there).
  var lines: ProductCaptureBandHeights?
  /// OC-12 P2.3: this pass's wall verdict behind the locked box (nil: no locked box, or its back not in view enough).
  var wallBehind: Bool?
  /// OC-40: how the product looks in this frame (`productCaptureLook`); JS compares two to tell that it was turned.
  var look: [Double]?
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
  /// §21.3: with the turn tracked, the still's own product points are aligned (or become the reference). Nil while the
  /// tracker cannot run (walking, no lock yet).
  let turn: ProductCaptureTurnInput?
  /// Flow v3 review (findings 2, 3; round 2, finding 6): the turn epoch at the still's request, its manifest frame's
  /// `turnEpoch`, set whenever the turn is tracked, also when `turn` is nil. The yaw the still is aligned to belongs to it
  /// even when the tracker restarts while the still is written.
  let turnEpoch: Int?

  init(index: Int, segment: Int, request: ProductCaptureStillRequest, image: CVPixelBuffer, highResolution: Bool, imageSize: CGSize,
       intrinsics: simd_float3x3, transform: [Double], timestamp: Double, depth: RoomDepthMap?, depthIntrinsics: [Double],
       depthTransform: [Double], depthTimestamp: Double, light: (ambientIntensity: Double, colorTemperature: Double)?,
       exposure: (durationS: Double, offsetEV: Double)?, boxCentre: SIMD3<Double>?, turn: ProductCaptureTurnInput?, turnEpoch: Int?) {
    self.index = index; self.segment = segment; self.request = request; self.image = image; self.highResolution = highResolution
    self.imageSize = imageSize; self.intrinsics = intrinsics; self.transform = transform; self.timestamp = timestamp; self.depth = depth
    self.depthIntrinsics = depthIntrinsics; self.depthTransform = depthTransform; self.depthTimestamp = depthTimestamp
    self.light = light; self.exposure = exposure; self.boxCentre = boxCentre; self.turn = turn; self.turnEpoch = turnEpoch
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
    var turned: (result: ProductCaptureTurnResult, tracker: ProductCaptureTurnTracker)?
    if let centre = boxCentre, let instances = productCaptureInstances(image),
      let point = productCaptureProject(centre, transform: transform, intrinsics: productDepthIntrinsics(intrinsics, from: source,
                                                                                                       to: Int(source.width), Int(source.height))) {
      let label = productCaptureLabel(instances, at: point, imageSize: source)
      if label != 0 {
        mask = productCaptureMask(labels: instances.labels, width: instances.width, height: instances.height, label: label,
                                  maxEdge: ProductDepthLimits.maxMaskEdge)
        // §21.3: the still's masked LiDAR points on the floor plane, aligned to the reference (the first still's becomes it).
        if mask != nil, let turn, let depth {
          let points = productCaptureInstancePoints(depth, instances: instances, label: label, intrinsics: depthIntrinsics, transform: depthTransform)
          var tracker = turn.tracker
          if let result = tracker.still(turn.floorPoints(points), centre: turn.pivot) { turned = (result, tracker) }
        }
      }
    }
    let depthRecord = depth.map {
      ProductCaptureDepthRecord(width: $0.width, height: $0.height, intrinsics: depthIntrinsics, transform: depthTransform,
                                timestamp: depthTimestamp, hasConfidence: $0.confidence != nil)
    }
    // Flow v3 review (finding 2; round 2, findings 5-7): `turnEpoch` with the turn tracked; `productYaw` and `productShift`
    // only from an accepted (not ambiguous) alignment, else `turnUnresolved`; `turnPivot` from the pivot the alignment used.
    let turnRecord = productCaptureTurnRecord(turned?.result, epoch: turnEpoch, pivot: turn?.pivot)
    let record = ProductCaptureFrameRecord(index: index, segment: segment, role: request.role, target: request.target, part: request.part,
      imageWidth: encoded.width, imageHeight: encoded.height, highResolution: highResolution, depth: depthRecord, maskWidth: mask?.width,
      maskHeight: mask?.height, intrinsics: intrinsicsWritten, transform: transform, light: light, exposure: exposure,
      sharpness: productCaptureSharpness(image) ?? 0, timestamp: timestamp, auto: request.auto,
      productYaw: turnRecord.yaw, turnEpoch: turnRecord.epoch, productShift: turnRecord.shift, turnPivot: turnRecord.pivot,
      turnUnresolved: turnRecord.unresolved)
    if let reason = record.invalidReason { return .failure(.invalid(reason)) }
    do {
      try ProductDepthCaptureStore.writeFrame(in: folder, index: index, jpeg: encoded.data, depth: depth?.depth, confidence: depth?.confidence,
                                              mask: mask?.mask)
    } catch { return .failure(.write) }
    // OC-12 §20.2: the still's own mask margin (the coverage rules count a side only with the product wholly in frame).
    let margin = mask.flatMap { productCaptureMaskPlacement($0.mask, width: $0.width, height: $0.height)?.margin }
    return .success(ProductCaptureStillWritten(record: record, jpegEdge: max(encoded.width, encoded.height), maskMargin: margin,
                                               turn: turned?.result, tracker: turned?.tracker, generation: turn?.generation))
  }
}

/// A stored still: its record, the long edge its JPEG was written at and its mask's margin to the frame (nil without one).
/// §21.3: with the turn tracked, its alignment and the tracker after it (for the generation it was made in).
struct ProductCaptureStillWritten {
  let record: ProductCaptureFrameRecord
  let jpegEdge: Int
  var maskMargin: Double?
  var turn: ProductCaptureTurnResult?
  var tracker: ProductCaptureTurnTracker?
  var generation: Int?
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

/// OC-12 §21.3: a small top view of the product's five sides (ProductCaptureTurn.swift `ProductCaptureDial`): the four
/// sides as wedges round the top's disc, the front at the bottom. JS sends each side's state from its coverage: seen is
/// filled, missing outlined, off (not required) faint and dashed. One accessibility element whose label JS writes.
final class ProductCaptureDialView: UIView {
  static let edge: CGFloat = 56
  private var layers: [String: CAShapeLayer] = [:]
  private var states: [String: String] = [:]

  override init(frame: CGRect) {
    super.init(frame: frame)
    translatesAutoresizingMaskIntoConstraints = false
    backgroundColor = UIColor.black.withAlphaComponent(0.55)
    layer.cornerRadius = 8
    isAccessibilityElement = true
    accessibilityTraits = .updatesFrequently
    for side in ProductCaptureDial.sides {
      let shape = CAShapeLayer()
      shape.lineWidth = 1.5
      layer.addSublayer(shape)
      layers[side] = shape
    }
    NSLayoutConstraint.activate([widthAnchor.constraint(equalToConstant: Self.edge), heightAnchor.constraint(equalToConstant: Self.edge)])
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  func update(_ next: [String: String], label: String?) {
    states = next.filter { ProductCaptureDial.sides.contains($0.key) && ProductCaptureDial.states.contains($0.value) }
    if let label, !label.isEmpty { accessibilityLabel = label }
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let centre = CGPoint(x: bounds.midX, y: bounds.midY)
    let outer = min(bounds.width, bounds.height) / 2 - 4, inner = outer * 0.55, disc = outer * 0.38
    for side in ProductCaptureDial.sides {
      guard let shape = layers[side] else { continue }
      let path = UIBezierPath()
      if let angle = ProductCaptureDial.centreAngle(side) {
        let start = CGFloat(angle - ProductCaptureDial.wedge / 2), end = CGFloat(angle + ProductCaptureDial.wedge / 2)
        path.addArc(withCenter: centre, radius: outer, startAngle: start, endAngle: end, clockwise: true)
        path.addArc(withCenter: centre, radius: inner, startAngle: end, endAngle: start, clockwise: false)
        path.close()
      } else {
        path.addArc(withCenter: centre, radius: disc, startAngle: 0, endAngle: 2 * .pi, clockwise: true)
      }
      shape.path = path.cgPath
      let state = states[side] ?? "missing"
      shape.fillColor = state == "seen" ? UIColor.white.cgColor : UIColor.clear.cgColor
      shape.strokeColor = UIColor.white.withAlphaComponent(state == "off" ? 0.35 : 1).cgColor
      shape.lineDashPattern = state == "off" ? [3, 3] : nil
    }
  }
}

/// The capture screen: the camera preview, the guidance line and the plan's progress (both set by JS), and the
/// buttons "Deklanşör" (manual still), "Çekilmedi" (this target is not shot), "Ara ver", "Bitir" and "Vazgeç". A tap on
/// the preview picks the product. The ending is settled on the main thread behind the last write:
/// - "Vazgeç" removes the folder (a resumed capture's earlier frames too) and resolves `{status: "cancelled"}`; in an
///   append session (§22.3) only the session's new stills and its draft go, the finished capture stays as it was;
/// - "Bitir" writes the manifest, removes the draft and resolves `{status: "finished", captureId, frameCount, endReason}`;
/// - "Ara ver" or an ending forced from outside (module teardown, the presenter giving up, an unexpected dismissal) keep
///   the draft (rewritten after every still) and ARKit's world map when it can be had, and resolve
///   `{status: "paused", captureId, frameCount, endReason}`: the capture is resumable;
/// - a capture with frames is never discarded: a manifest or draft that cannot be written resolves paused (endReason
///   `storage`) while an earlier draft stands, else rejects STORAGE_FAILED and leaves the folder;
/// - an ending with nothing stored removes the folder and resolves cancelled (Bitir/Ara ver) or rejects INTERRUPTED.
/// A failed still, an ARKit interruption and an ARKit failure do not end the capture (§19).
/// OC-12 §20 (capture flow v2): once the box is found after the tap, three AR measure lines stand on it (width, depth,
/// height, each with a draggable end and a live cm label; ProductCaptureMeasure.swift); "Doğru" confirms the size (the
/// manifest's `declared`, the box's `source: "confirmed"`) and "Yeniden ölç" measures again. No still is taken while they
/// are up. JS puts choice buttons under the line (the AI's "Onayla" / "Değiştir", the template chips), sets the confirmed
/// template, the skipped sides and ends the capture by itself when its coverage rules say so.
@MainActor
final class ProductDepthCaptureHost: UIViewController, ARSessionDelegate, UIGestureRecognizerDelegate {
  private let labels: [String: String]
  private var header: ProductCaptureHeader
  private let store: ProductDepthCaptureStore
  private let folder: URL
  /// This ARKit session's number; a retry after an ARKit failure starts the next one (§19).
  private var segment: Int
  private let onEvent: (String, [String: Any]) -> Void
  private let diagnostics: ProductDepthDiagnostics?
  /// OC-12 P2.5: the capture's recording (only with `record: true`); the last signals sent to JS go into its frames.
  private let recorder: ProductDepthRecorder?
  private var lastSignals: [String: Any]?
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
  // OC-12 §20.1: the measure lines' buttons and overlay, and JS's choice buttons.
  private let measureConfirmButton = UIButton(type: .system)
  private let measureAgainButton = UIButton(type: .system)
  private let measureRow = UIStackView()
  private let measureOverlay = ProductCaptureMeasureOverlay()
  private let choiceStack = UIStackView()
  /// OC-37 §9: holds the instruction, the choices, the retry button and the dial.
  private let topScroll = UIScrollView()
  private var choices: [(id: String, label: String)] = []
  /// OC-40: JS's last line (the host's own lines stand over it for a while).
  private var jsLine = ""
  private var appliedButtonLayout: ProductCaptureButtonLayout?
  private var contentSizeObserver: NSObjectProtocol?
  private var deactivateObserver: NSObjectProtocol?
  /// ARKit stopped the session (an interruption, or the app in the background) or failed: JS's lines wait until it is back.
  private var interrupted = false
  private var failedCode: String?
  private var frames: [[String: Any]]
  private var capturing = false
  /// The still in flight, and whether ARKit (or the time limit) answered for it: only the first answer counts.
  private var stillSerial = 0
  private var stillAnswered = false
  private static let stillTimeoutS: TimeInterval = 5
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
  /// OC-14 review: the frame time of the tap that set `seed` (a tap does not wait for the relocalisation, so a seed from
  /// before it is never compared with the map-frame prior).
  private var seedAt: TimeInterval = 0
  /// §22.3 (W1.7): the throttle of the live turn alignments' diagnostics line.
  private var turnLiveLog = ProductCaptureTurnLiveLog()
  /// The live box; any new one drops the band heights of the last depth box (`boxLines`, set again with a depth box).
  private var box: ProductCaptureBox? { didSet { boxLines = nil } }
  /// §22.3 (W1.6): the live depth box's band heights, where the width and the depth lines are drawn (nil: the floor).
  private var boxLines: ProductCaptureBandHeights?
  private var boxSource: String?
  /// Device test 2: the box frozen at "Doğru" (ProductCaptureMeasure.swift `ProductCaptureBoxLock`); `box` stays the live one.
  private var boxLock = ProductCaptureBoxLock()
  /// OC-14 Finding B: whether this session keeps the capture's prior front (walk mode, a resume or an append relocalised
  /// into the draft's map); the lock waits for its decision.
  private var frontGate: ProductCaptureFrontGate
  /// OC-14 review: the front of the lock as it was made (sent with the locked box in the signals).
  private var lockFront: ProductCaptureFrontSource = .viewer
  /// OC-12 §21.3: the start choice (JS's "Etrafında dolaşacağım" / "Ürünü çevireceğim" / "İkisi", the default) and the
  /// product's tracked turn (ProductCaptureTurn.swift). `turnGeneration` counts new world frames and mode changes, so a
  /// result made for an older one is dropped.
  private var turnMode: ProductCaptureTurnMode = .both
  private var turn = ProductCaptureTurnTracker()
  private var turnGeneration = 0
  /// OC-12 §23 P1b: counts the vendor's "Çevirdim" taps and chip answers: a live alignment made before one is dropped (it
  /// searched without the new prior). Not `turnGeneration`: JS reads a change of that as a new reference.
  private var turnPriorSerial = 0
  /// Flow v3 review (findings 2, 3): the manifest frames' `turnEpoch`: a new one whenever the tracker restarts its reference
  /// (a retry, a new tap, "Yeniden ölç", a mode change to or from walking; a resume or an append starts past the draft's).
  /// It moves on only once a still used it (`ProductCaptureTurnEpochs`, host-tested).
  private var turnEpochs: ProductCaptureTurnEpochs
  /// §21.3: the dial of the five sides (JS's coverage).
  private let dial = ProductCaptureDialView()
  private var placement: (coverage: Double, margin: Double)?
  private var placementAt: TimeInterval?
  private var sharpness: Double?
  private var look: [Double]?
  private var visionBusy = false
  /// OC-12 §20.1: the measure lines while they are up: the frame they stand in, the box size they started from (the 3x
  /// limit), their lengths now, whether the vendor dragged one (then they no longer follow the live box) and the handle
  /// being dragged. `measuring` is false before a box and after "Doğru" (`header.sizeConfirmed`).
  private var measuring = false
  private var measureFrame: ProductCaptureMeasureFrame?
  private var measureBase: ProductCaptureSize?
  private var measureLengths: ProductCaptureSize?
  private var measureEdited = false
  private var dragging: ProductCaptureMeasureAxis?
  private var handlePoints: [(axis: ProductCaptureMeasureAxis, point: SIMD2<Double>)] = []
  /// The last raw depth box's size (for JS's size consistency rule; never the confirmed size).
  private var lastDepthSize: ProductCaptureSize?
  /// The form's unseen sides (the back against a wall); JS's skipped sides are added to them.
  private let formUnseen: [String]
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
       recorder: ProductDepthRecorder? = nil,
       onEvent: @escaping (String, [String: Any]) -> Void, completion: @escaping (ProductDepthOutcome) -> Void) {
    // OC-14 review: a resume without the draft's world map drops the earlier world's priorBox.
    var session = header
    session.priorBox = productCaptureSessionPriorBox(header.priorBox, segment: segment, hasMap: worldMap != nil, append: header.append)
    self.labels = labels; self.header = session; self.store = store; self.folder = folder; self.segment = segment
    self.recorder = recorder
    self.frames = frames; self.worldMap = worldMap; self.hasDraft = segment > 0; self.diagnostics = diagnostics; self.onEvent = onEvent
    self.completion = completion; self.formUnseen = header.declaredUnseen
    // Flow v3 review (finding 7): a resumed draft keeps the vendor's start choice; its stills' epochs are past.
    self.turnMode = ProductCaptureTurnMode(rawValue: header.captureMode) ?? .both
    self.turnEpochs = ProductCaptureTurnEpochs(frames: frames)
    self.frontGate = ProductCaptureFrontGate(prior: productCapturePrior(session), walk: header.captureMode == ProductCaptureTurnMode.walk.rawValue,
                                             segment: segment, hasMap: worldMap != nil)
    super.init(nibName: nil, bundle: nil)
  }

  /// One diagnostics line (only with the test flag; ProductDepthDiagnostics.swift decides what a line may hold).
  private func log(_ event: String, _ fields: [String: Any] = [:]) { diagnostics?.append(event, fields) }

  /// OC-12 P2.5: one native events.jsonl line (only while recording).
  private func record(_ event: String, _ fields: [String: Any] = [:]) { recorder?.event(event, fields) }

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
    // §20.1: a drag that starts on a measure line's end handle moves that end (gestureRecognizerShouldBegin decides).
    let drag = UIPanGestureRecognizer(target: self, action: #selector(measureDragged(_:)))
    drag.maximumNumberOfTouches = 1
    drag.delegate = self
    sceneView.addGestureRecognizer(drag)
    view.addSubview(sceneView)
    measureOverlay.translatesAutoresizingMaskIntoConstraints = false
    measureOverlay.isUserInteractionEnabled = false
    measureOverlay.isHidden = true
    view.addSubview(measureOverlay)

    // OC-37 §9: the text grows with the user's size up to 1.6 times (as the app's own screens), so a line stays a line.
    for (label, style, size) in [(guidance, UIFont.TextStyle.title3, CGFloat(20)), (progress, UIFont.TextStyle.subheadline, CGFloat(15))] {
      label.translatesAutoresizingMaskIntoConstraints = false
      label.textColor = .white
      label.font = UIFontMetrics(forTextStyle: style).scaledFont(for: .systemFont(ofSize: size), maximumPointSize: size * 1.6)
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
                                     (pauseButton, "pause", false), (finishButton, "finish", false), (retryButton, "retry", true),
                                     (measureAgainButton, "measureAgain", false), (measureConfirmButton, "measureConfirm", true)] {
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
    // OC-40: "Çekilmedi" is there only while JS asks for something that can be skipped (it no longer does).
    notShotButton.isHidden = true
    measureConfirmButton.addTarget(self, action: #selector(measureConfirmTapped), for: .touchUpInside)
    measureAgainButton.addTarget(self, action: #selector(measureAgainTapped), for: .touchUpInside)
    for button in [measureAgainButton, measureConfirmButton] { measureRow.addArrangedSubview(button) }
    measureRow.axis = .horizontal
    measureRow.distribution = .fillEqually
    measureRow.isHidden = true
    choiceStack.axis = .vertical
    choiceStack.spacing = CGFloat(ProductCaptureControlLimits.spacing)
    choiceStack.isHidden = true

    // §21.3: the dial of the five sides at the progress line's end (hidden until JS sends its first state).
    dial.isHidden = true
    let progressRow = UIStackView(arrangedSubviews: [progress, dial])
    progressRow.axis = .horizontal
    progressRow.alignment = .center
    progressRow.spacing = 8
    let top = UIStackView(arrangedSubviews: [guidance, choiceStack, retryButton, progressRow])
    top.axis = .vertical
    top.spacing = 8
    top.translatesAutoresizingMaskIntoConstraints = false
    let upper = UIStackView(arrangedSubviews: [notShotButton, pauseButton, cancelButton])
    upper.axis = .horizontal
    upper.distribution = .fillEqually
    let lower = UIStackView(arrangedSubviews: [shutterButton, finishButton])
    lower.axis = .horizontal
    lower.distribution = .fill
    let buttons = UIStackView(arrangedSubviews: [measureRow, upper, lower])
    buttons.axis = .vertical
    for stack in [measureRow, upper, lower, buttons] { stack.spacing = CGFloat(ProductCaptureControlLimits.spacing) }
    buttons.translatesAutoresizingMaskIntoConstraints = false
    // OC-37 §9: the instruction and its choices never run under the buttons nor over more than half of the screen (a long
    // line, the largest text, a small phone, landscape): they stand in a scroll view as tall as they are, up to that limit.
    topScroll.translatesAutoresizingMaskIntoConstraints = false
    topScroll.alwaysBounceVertical = false
    topScroll.indicatorStyle = .white
    topScroll.addSubview(top)
    view.addSubview(topScroll)
    view.addSubview(buttons)
    let guide = view.safeAreaLayoutGuide
    let hugTop = topScroll.heightAnchor.constraint(equalTo: top.heightAnchor)
    hugTop.priority = UILayoutPriority(749) // under the labels' own height (750): the limit scrolls them, it never squeezes them
    // Just under required: a hidden label's own zero height in the stack wins without a conflict.
    let guidanceHeight = guidance.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
    guidanceHeight.priority = UILayoutPriority(999)
    let margin = CGFloat(ProductCaptureControlLimits.sideMargin)
    NSLayoutConstraint.activate([
      sceneView.topAnchor.constraint(equalTo: view.topAnchor),
      sceneView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
      sceneView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      sceneView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      measureOverlay.topAnchor.constraint(equalTo: sceneView.topAnchor),
      measureOverlay.bottomAnchor.constraint(equalTo: sceneView.bottomAnchor),
      measureOverlay.leadingAnchor.constraint(equalTo: sceneView.leadingAnchor),
      measureOverlay.trailingAnchor.constraint(equalTo: sceneView.trailingAnchor),
      measureRow.heightAnchor.constraint(greaterThanOrEqualToConstant: 48),
      topScroll.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
      topScroll.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
      topScroll.topAnchor.constraint(equalTo: guide.topAnchor, constant: 12),
      topScroll.bottomAnchor.constraint(lessThanOrEqualTo: buttons.topAnchor, constant: -8),
      topScroll.heightAnchor.constraint(lessThanOrEqualTo: guide.heightAnchor, multiplier: 0.5),
      hugTop,
      top.leadingAnchor.constraint(equalTo: topScroll.contentLayoutGuide.leadingAnchor),
      top.trailingAnchor.constraint(equalTo: topScroll.contentLayoutGuide.trailingAnchor),
      top.topAnchor.constraint(equalTo: topScroll.contentLayoutGuide.topAnchor),
      top.bottomAnchor.constraint(equalTo: topScroll.contentLayoutGuide.bottomAnchor),
      top.widthAnchor.constraint(equalTo: topScroll.frameLayoutGuide.widthAnchor),
      guidanceHeight,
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
    // §20.1: the measure row's two buttons have half the width each; its size is the two rows' one, lowered only when its
    // longer labels need it (productCaptureRowFontSize, host-tested). The choice buttons take the rows' size on up to two lines.
    let measureKeys = ["measureAgain", "measureConfirm"]
    let measureSize = productCaptureRowFontSize(productCaptureEqualRow(width: width, keys: measureKeys),
      labels: Dictionary(uniqueKeysWithValues: measureKeys.map { ($0, captureLabel(labels, $0)) }), fontSize: layout.fontSize)
    let measureFont = UIFont.systemFont(ofSize: CGFloat(measureSize), weight: .semibold)
    let choiceButtons = choiceStack.arrangedSubviews.flatMap { ($0 as? UIStackView)?.arrangedSubviews ?? [] }.compactMap { $0 as? UIButton }
    for button in [notShotButton, pauseButton, cancelButton, shutterButton, finishButton, retryButton, measureAgainButton, measureConfirmButton] + choiceButtons {
      let chosen = button === measureAgainButton || button === measureConfirmButton ? measureFont : font
      button.configuration?.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
        var outgoing = incoming
        outgoing.font = chosen
        return outgoing
      }
      button.setNeedsUpdateConfiguration()
    }
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard !started, !ended else { return }
    started = true
    record("start", ["captureId": captureId, "segment": segment, "frameCount": frames.count, "append": header.append,
                     "turnMode": turnMode.rawValue])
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
          let folder = self.folder, append = self.header.append
          // Owner follow-up (2026-11-28): an append session never replaces the finished capture's map before its manifest.
          self.queue.async { try? ProductDepthCaptureStore.writeSessionWorldMap(in: folder, data, append: append) }
        }
      }
    }
  }

  /// An ARKit interruption or the app in the background: the line says so; JS's lines wait (no signals arrive).
  private func sessionPaused(reason: String) {
    guard !ended, failedCode == nil else { return }
    if !interrupted { log("interruption", ["reason": reason, "frameCount": frames.count]); record("interruption", ["reason": reason]) }
    interrupted = true
    trackingNormal = false
    showLine(captureLabel(labels, "interrupted"))
    updateControls()
  }

  private func sessionResumed() {
    guard !ended, interrupted else { return }
    interrupted = false
    log("interruptionEnded", ["frameCount": frames.count])
    record("interruptionEnded")
    if failedCode == nil {
      showLine(captureLabel(labels, "resumed"))
      // OC-40: JS sends a line only when it changes, so its last one (often none) comes back by itself.
      DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in
        MainActor.assumeIsolated {
          guard let self, !self.ended, !self.interrupted, self.failedCode == nil else { return }
          self.showLine(self.jsLine)
        }
      }
    }
    updateControls()
  }

  /// ARKit failed: the line shows its code (`ARKIT_<code>`) and "Tekrar dene" runs the configuration again.
  private func sessionFailed(_ error: Error) {
    guard !ended else { return }
    let code = "ARKIT_\((error as NSError).code)"
    failedCode = code
    record("sessionFailed", ["code": code])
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
    floorY = nil; floorClassified = false; seed = nil; box = nil; boxSource = nil; placement = nil; placementAt = nil; sharpness = nil; look = nil
    visionMisses = 0; lastPose = nil; lastSignalAt = 0; lastVisionAt = 0; lastDepthSize = nil
    // Device test 2: a new world frame: the locked box goes; the first box found in it is locked with the confirmed size.
    boxLock.clear()
    clearTurn()
    // OC-14 Finding B: without the draft's map the old world's first lock says nothing here; with it the gate runs again.
    if worldMap == nil { header.priorBox = nil }
    frontGate = ProductCaptureFrontGate(prior: productCapturePrior(header), walk: turnMode == .walk, segment: segment, hasMap: worldMap != nil)
    // §20.1: lines not yet confirmed are measured again in the new world frame; a confirmed size stays.
    stopMeasuring()
    log("retry", ["segment": segment, "frameCount": frames.count])
    showLine(captureLabel(labels, "pickProduct"))
    persistDraftIfStored()
    runSession()
    updateControls()
  }

  /// OC-37 §9: a new instruction or new choices are read from their start; the scroll bar shows when there is more below.
  private func showTopStart() {
    topScroll.setContentOffset(.zero, animated: false)
    DispatchQueue.main.async { [weak self] in self?.topScroll.flashScrollIndicators() }
  }

  /// OC-40: an empty line hides the label: the screen says something only when there is something to say.
  private func showLine(_ line: String) {
    guard line != (guidance.text ?? "") else { return }
    guidance.text = line
    guidance.isHidden = line.isEmpty
    showTopStart()
    if !line.isEmpty { UIAccessibility.post(notification: .announcement, argument: line) }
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
    if let line = state["line"] as? String {
      jsLine = line
      if !interrupted, failedCode == nil { showLine(line) }
    }
    if let text = state["progress"] as? String {
      progress.text = text
      // OC-40: the ticks in words for VoiceOver (nil: the text itself).
      progress.accessibilityLabel = state["progressLabel"] as? String
    }
    if let enabled = state["notShotEnabled"] as? Bool {
      notShotButton.isEnabled = enabled && !ended
      notShotButton.isHidden = !enabled
    }
    if let list = state["choices"] as? [[String: Any]] { setChoices(list) }
    // §21.3: the five sides' dial from JS's coverage (`{front: "seen" | "missing" | "off", ..., label}`).
    if let states = state["dial"] as? [String: Any] {
      dial.update(states.compactMapValues { $0 as? String }, label: states["label"] as? String)
      dial.isHidden = false
    }
  }

  /// §21.3: the start choice ("walk", "turn" or "both"). Only a change to or from walking starts the turn again: between
  /// "İkisi" and "Ürünü çevireceğim" (a tap after the first still) the reference and the turn stay. False for another word.
  func setTurnMode(_ mode: String) -> Bool {
    guard !ended, let next = ProductCaptureTurnMode(rawValue: mode) else { return false }
    guard next != turnMode else { return true }
    let restart = next.tracks != turnMode.tracks
    turnMode = next
    if restart { clearTurn() }
    // OC-14 Finding B: the prior front is kept in walk mode only.
    if next != .walk { updateGate { $0.decline() } }
    // Flow v3 review (findings 2, 7): the manifest's `captureMode`, kept in the draft for a resume.
    header.captureMode = next.rawValue
    persistDraftIfStored()
    log("turnMode", ["turnMode": mode, "frameCount": frames.count])
    record("turnMode", ["turnMode": mode, "restart": restart])
    return true
  }

  /// OC-12 §23 P1b: the vendor's "Çevirdim" (`replace` false: the product was turned by `delta` radians, the tracker's sign)
  /// or the answer to "Ne kadar çevirdin?" (`replace` true: the last tap's turn was `delta`). The tracker then searches and
  /// accepts only within `priorWindow` of the expected yaw. False while walking, before the turn's reference, while a still
  /// is being written (its alignment runs on a copy of the tracker) or for a non-finite delta.
  func setTurned(_ delta: Double, replace: Bool) -> Bool {
    guard !ended, turnMode.tracks, !capturing, turn.turned(by: delta, replace: replace) else {
      record("turned", ["delta": delta.isFinite ? delta : 0, "replace": replace, "accepted": false]); return false
    }
    turnPriorSerial += 1
    record("turned", ["delta": delta, "replace": replace, "accepted": true])
    return true
  }

  /// OC-12 §23 P1 follow-up 2: the sides JS dropped (asked twice without getting them), the manifest's `droppedRequests`
  /// (a resumed capture keeps the draft's). OC-12 P2.3: JS sends its full current list, which replaces the old one; `[]`
  /// (the bottom taken back) removes the key. False for a word that is not a side.
  func setDropped(_ sides: [String]) -> Bool {
    guard !ended, let next = productCaptureReplacingDropped(header, with: sides) else { return false }
    header = next
    persistDraftIfStored()
    return true
  }

  /// §21.2: a stored still's label, the manifest frame's `face` and (for the AI's label) `faceConfidence`; false for an
  /// index not stored or a label out of range.
  func setFrameLabel(_ index: Int, face: String, confidence: Double?) -> Bool {
    guard !ended, frames.indices.contains(index), let label = productCaptureFrameLabel(face: face, confidence: confidence) else { return false }
    var frame = frames[index]
    frame.removeValue(forKey: "faceConfidence")
    frame.merge(label) { $1 }
    frames[index] = frame
    persistDraft()
    return true
  }

  // MARK: - OC-12 §20: JS's choice buttons, the template, the skipped sides, the end and the AI crops

  /// The buttons under the line (at most ten, two to a row); each answers `{action: "choice", id}`. An id must be a
  /// lower-case word (`template:armchair`), a label 1-60 characters; anything else is left out. The same list changes nothing.
  private func setChoices(_ list: [[String: Any]]) {
    let next = list.prefix(10).compactMap { item -> (id: String, label: String)? in
      guard let id = item["id"] as? String, id.range(of: "^[a-z][a-z0-9_:]{0,40}\\z", options: .regularExpression) != nil,
        let label = item["label"] as? String, !label.trimmingCharacters(in: .whitespaces).isEmpty, label.count <= 60 else { return nil }
      return (id, label)
    }
    guard next.map({ "\($0.id)\u{1F}\($0.label)" }) != choices.map({ "\($0.id)\u{1F}\($0.label)" }) else { return }
    choices = next
    for row in choiceStack.arrangedSubviews { choiceStack.removeArrangedSubview(row); row.removeFromSuperview() }
    for start in stride(from: 0, to: next.count, by: 2) {
      let row = UIStackView()
      row.axis = .horizontal
      row.distribution = .fillEqually
      row.spacing = CGFloat(ProductCaptureControlLimits.spacing)
      for choice in next[start..<min(start + 2, next.count)] {
        // OC-40: only a yes to a question the capture asks stands out; no other answer looks like the expected one.
        let prominent = choice.id == "confirm"
        var configuration: UIButton.Configuration = prominent ? .borderedProminent() : .bordered()
        configuration.title = choice.label
        configuration.baseForegroundColor = prominent ? .white : .label
        if !prominent { configuration.baseBackgroundColor = .systemBackground }
        let inset = CGFloat(ProductCaptureControlLimits.titleInset)
        configuration.contentInsets = NSDirectionalEdgeInsets(top: 10, leading: inset, bottom: 10, trailing: inset)
        let button = UIButton(configuration: configuration)
        button.configurationUpdateHandler = { button in
          button.titleLabel?.numberOfLines = 2
          button.titleLabel?.adjustsFontSizeToFitWidth = true
          button.titleLabel?.minimumScaleFactor = CGFloat(ProductCaptureControlLimits.minimumScale)
          button.titleLabel?.textAlignment = .center
        }
        button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        let id = choice.id
        button.addAction(UIAction { [weak self] _ in
          MainActor.assumeIsolated {
            guard let self, !self.ended else { return }
            self.onEvent("onProductCaptureAction", ["action": "choice", "id": id])
          }
        }, for: .touchUpInside)
        row.addArrangedSubview(button)
      }
      choiceStack.addArrangedSubview(row)
    }
    choiceStack.isHidden = next.isEmpty
    showTopStart()
    appliedButtonLayout = nil
    view.setNeedsLayout()
  }

  /// The confirmed template into the header (the manifest's `templateId`, `templateConfirmed`); false for an unknown one.
  func setTemplate(_ templateId: String) -> Bool {
    // OC-14 template optional: a confirmed template clears `templateNone` (`productCaptureWithTemplate`).
    guard !ended, let next = productCaptureWithTemplate(header, templateId) else { return false }
    header = next
    log("template", ["template": templateId, "frameCount": frames.count])
    persistDraftIfStored()
    return true
  }

  /// OC-14 template optional: the capture goes on without a template (the header's `templateNone`; `templateId` keeps
  /// the placeholder, unconfirmed); false once ended or after a confirmed template.
  func setNoTemplate() -> Bool {
    guard !ended, let next = productCaptureWithNoTemplate(header) else { return false }
    header = next
    log("template", ["template": "none", "frameCount": frames.count])
    persistDraftIfStored()
    return true
  }

  /// The sides JS's coverage marked not shot, with the form's own (the manifest's `declaredUnseen`); false when invalid.
  func setUnseen(_ sides: [String]) -> Bool {
    guard !ended else { return false }
    var next = header
    next.declaredUnseen = formUnseen + sides.filter { !formUnseen.contains($0) }.reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
    guard next.isValid else { return false }
    header = next
    persistDraftIfStored()
    return true
  }

  /// JS's own end (its stop rule or the cap; the photo route pauses, so the stills stay as a draft): as "Bitir", "Ara ver"
  /// or "Vazgeç"; false when it cannot end now.
  func endCapture(_ kind: String) -> Bool {
    guard !ended else { return false }
    switch kind {
    case "finished":
      guard !frames.isEmpty, !capturing else { return false }
      end(.finished)
    case "paused":
      guard !capturing else { return false }
      end(.paused)
    case "cancelled":
      end(.cancelled)
    default:
      return false
    }
    return true
  }

  /// A stored still's crop for the AI (ProductCaptureAiImage.swift), written beside it until the capture ends; resolves
  /// `{uri, width, height}`. Rejects NOT_FOUND for an index not stored, NO_MASK for a still without a product mask or
  /// with an empty one (CLO row (c): only crops of the product, never the whole frame), AI_IMAGE_FAILED when it cannot
  /// be made.
  func prepareAiImage(_ index: Int, completion: @escaping (Result<[String: Any], ProductCaptureAiImageError>) -> Void) {
    guard !ended, frames.indices.contains(index) else { completion(.failure(.notFound)); return }
    let frame = frames[index]
    guard let mask = frame["mask"] as? [String: Any] else { completion(.failure(.noMask)); return }
    let maskWidth = mask["width"] as? Int, maskHeight = mask["height"] as? Int
    let transform = frame["transform"] as? [Double] ?? []
    let folder = self.folder, context = self.context
    queue.async {
      let result: Result<[String: Any], ProductCaptureAiImageError> = autoreleasepool {
        guard let stored = try? ProductDepthCaptureStore.readFrameImage(in: folder, index: index, mask: true) else { return .failure(.notFound) }
        let image: ProductCaptureAiJpeg
        switch productCaptureAiImage(jpeg: stored.jpeg, mask: stored.mask, maskWidth: maskWidth, maskHeight: maskHeight, transform: transform,
                                     context: context) {
        case .success(let made): image = made
        case .failure(let error): return .failure(error)
        }
        guard let url = try? ProductDepthCaptureStore.writeAiImage(in: folder, index: index, image.data) else { return .failure(.storage) }
        return .success(["uri": url.absoluteString, "width": image.width, "height": image.height])
      }
      DispatchQueue.main.async { MainActor.assumeIsolated { completion(result) } }
    }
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
    // §20.1: no still while the measure lines wait for "Doğru".
    guard !measuring else { completion(.failure(.notReady)); return }
    capturing = true
    stillAnswered = false
    updateControls()
    record("stillRequested", ["target": request.target, "role": request.role, "part": request.part.map { $0 as Any } ?? NSNull(),
                              "auto": request.auto, "frameCount": frames.count])
    stillSerial += 1
    let serial = stillSerial
    sceneView.session.captureHighResolutionFrame { [weak self] still, _ in
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          guard let self, self.stillSerial == serial, !self.stillAnswered else { return }
          self.stillAnswered = true
          self.stillArrived(still, request: request, completion: completion)
        }
      }
    }
    // OC-40: ARKit may never answer (then only "Vazgeç" worked). After this long the still is the preview frame, as when ARKit
    // refuses one; without a frame it fails, and the screen is usable again. A later answer is dropped.
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.stillTimeoutS) { [weak self] in
      MainActor.assumeIsolated {
        guard let self, self.stillSerial == serial, !self.stillAnswered else { return }
        self.stillAnswered = true
        self.log("stillTimeout", ["frameCount": self.frames.count])
        self.record("stillTimeout", ["frameCount": self.frames.count])
        self.stillArrived(nil, request: request, completion: completion)
      }
    }
  }

  private func stillArrived(_ still: ARFrame?, request: ProductCaptureStillRequest,
                            completion: @escaping (Result<[String: Any], ProductCaptureStillError>) -> Void) {
    guard !ended, let preview = sceneView.session.currentFrame else {
      capturing = false; updateControls()
      log("stillFailed", ["outcome": "failed", "code": ProductCaptureStillError.notReady.code, "frameCount": frames.count])
      record("stillFailed", ["code": ProductCaptureStillError.notReady.code, "frameCount": frames.count])
      completion(.failure(.notReady)); return
    }
    let frame = still ?? preview
    // The still's own depth when it has one, else the preview frame's with that frame's own pose.
    let depthFrame = frame.sceneDepth != nil ? frame : preview
    let depth = depthFrame.sceneDepth.flatMap { RoomDepthMap.copy(depth: $0.depthMap, confidence: $0.confidenceMap) }
    let depthIntrinsics = depth.map { productDepthIntrinsics(depthFrame.camera.intrinsics, from: depthFrame.camera.imageResolution, to: $0.width, $0.height) } ?? []
    // Flow v3 review: the still is stamped with the epoch now; the epoch moves on at the next restart. Round 2 (finding 6):
    // with the turn tracked every still is stamped, also one the tracker cannot run on (no lock yet): it is unresolved.
    let stillEpoch = turnEpochs.stamp(tracks: turnMode.tracks)
    let input = ProductCaptureStill(index: frames.count, segment: segment, request: request, image: frame.capturedImage,
      highResolution: still != nil, imageSize: frame.camera.imageResolution, intrinsics: frame.camera.intrinsics,
      transform: productDepthColumnMajor(frame.camera.transform), timestamp: frame.timestamp, depth: depth, depthIntrinsics: depthIntrinsics,
      depthTransform: productDepthColumnMajor(depthFrame.camera.transform), depthTimestamp: depthFrame.timestamp,
      // §19: a light estimate or exposure that says nothing (0 on a high-resolution still) is kept as null, never a failed frame.
      light: frame.lightEstimate.flatMap { productCaptureLightRecord(ambientIntensity: Double($0.ambientIntensity), colorTemperature: Double($0.ambientColorTemperature)) },
      exposure: productCaptureExposureRecord(durationS: Double(frame.camera.exposureDuration), offsetEV: Double(frame.camera.exposureOffset)),
      boxCentre: usedBox.map(productCaptureBoxCentre), turn: turnInput, turnEpoch: stillEpoch)
    let folder = self.folder, context = self.context
    let measuredSize = lastDepthSize
    queue.async {
      let written = autoreleasepool { input.write(to: folder, context: context) }
      DispatchQueue.main.async {
        MainActor.assumeIsolated { self.stillWritten(written, measuredSize: measuredSize, completion: completion) }
      }
    }
  }

  /// A failed still (any reason) never ends the capture (§19): the session stays, nothing stored is discarded, the
  /// shutter is usable again and JS shows the reason's code on the line.
  private func stillWritten(_ written: Result<ProductCaptureStillWritten, ProductCaptureStillError>, measuredSize: ProductCaptureSize?,
                            completion: (Result<[String: Any], ProductCaptureStillError>) -> Void) {
    capturing = false
    let record: ProductCaptureFrameRecord
    var maskMargin: Double?
    var turned: ProductCaptureTurnResult?
    switch written {
    case .failure(let error):
      var fields: [String: Any] = ["outcome": "failed", "code": error.code, "frameCount": frames.count]
      if let check = error.check { fields["check"] = check }
      log("stillFailed", fields)
      self.record("stillFailed", fields)
      updateControls()
      completion(.failure(error))
      return
    case .success(let stored):
      record = stored.record
      maskMargin = stored.maskMargin
      // §21.3: the still's alignment counts only for the world frame and mode it was made in.
      if let tracker = stored.tracker, stored.generation == turnGeneration { turn = tracker; turned = stored.turn }
      var fields: [String: Any] = ["outcome": "stored", "target": record.target, "role": record.role, "auto": record.auto,
        "highResolution": record.highResolution, "depth": record.depth != nil, "mask": record.maskWidth != nil, "jpegEdge": stored.jpegEdge,
        "imageWidth": record.imageWidth, "imageHeight": record.imageHeight, "sharpness": record.sharpness, "lightNil": record.light == nil,
        "exposureNil": record.exposure == nil, "segment": record.segment, "frameCount": frames.count + 1]
      fields.merge(productCaptureTurnFields(turned, mode: turnMode, epoch: record.turnEpoch)) { $1 }
      if record.turnEpoch != nil { fields["turnUnresolved"] = record.turnUnresolved }
      log("still", fields)
      var recorded = fields
      recorded["index"] = record.index; recorded["timestamp"] = record.timestamp; recorded["transform"] = record.transform
      if let maskMargin { recorded["maskMargin"] = maskMargin }
      self.record("still", recorded)
    }
    frames.append(record.json)
    persistDraft()
    updateControls()
    // §20.2: the still's pose (its transform), its mask's margin and the raw depth box with it, for JS's coverage rules.
    // §21.3: the still's turn (JS poses it against the box turned by it; null without tracking or enough points).
    completion(.success(["index": record.index, "target": record.target, "role": record.role, "highResolution": record.highResolution,
                         "depth": record.depth != nil, "mask": record.maskWidth != nil, "sharpness": record.sharpness,
                         "frameCount": frames.count, "transform": record.transform, "maskMargin": maskMargin.map { $0 as Any } ?? NSNull(),
                         "measuredSize": measuredSize.map { $0.json as Any } ?? NSNull(),
                         "turn": turned.map { productCaptureTurnJSON($0) as Any } ?? NSNull()]))
  }

  // MARK: - Controls

  private func updateControls() {
    shutterButton.isEnabled = !ended && started && trackingNormal && !interrupted && failedCode == nil && !capturing
      && frames.count < ProductDepthLimits.maxFrames && !measuring
    measureConfirmButton.isEnabled = !ended && measuring && measureLengths != nil && dragging == nil
    measureAgainButton.isEnabled = !ended && measuring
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
    seedAt = sceneView.session.currentFrame?.timestamp ?? lastSignalAt
    // A new product: its box is found again, with its front towards the camera. §20.1: lines not yet confirmed are
    // measured again; a confirmed size stays (a tap after an interruption finds the same product).
    box = nil; boxSource = nil; placement = nil; placementAt = nil; visionMisses = 0; lastDepthSize = nil
    boxLock.clear()
    clearTurn()
    stopMeasuring()
    if let seed { log("tap", ["seedSet": true, "seedX": seed.x, "seedY": seed.y, "seedZ": seed.z, "floorFound": floorY != nil, "floorY": floorY as Any]) }
    onEvent("onProductCaptureAction", ["action": "productPicked"])
  }

  @objc private func shutterTapped() {
    guard !ended else { return }
    log("shutter", ["frameCount": frames.count])
    record("shutterTapped", ["frameCount": frames.count])
    onEvent("onProductCaptureAction", ["action": "shutter"])
  }
  @objc private func notShotTapped() { if !ended { onEvent("onProductCaptureAction", ["action": "notShot"]) } }

  // MARK: - OC-12 §20.1: the AR measure lines

  /// The box as locked (device test 2; see `ProductCaptureBoxLock`): the live box before "Doğru", the locked one after it.
  /// The manifest's `box`: the frame `productYaw` turns about.
  private var referenceBox: ProductCaptureBox? { boxLock.used(live: box, sizeConfirmed: header.sizeConfirmed) }

  /// The box in use: the reference, turned with the product when its turn is tracked (§21.3: its size stays, its centre and
  /// yaw follow the product).
  /// OC-12 P2.3: the Vision passes' wall verdicts behind the locked box.
  private var wallVote = ProductCaptureWallVote()

  private var usedBox: ProductCaptureBox? {
    guard let reference = referenceBox else { return nil }
    return header.sizeConfirmed && turnMode.tracks ? productCaptureTurnedBox(reference, yaw: turn.yaw, shift: turn.shift) : reference
  }

  /// §21.3: the turn input for a Vision pass or a still: only with the turn tracked and the box locked.
  private var turnInput: ProductCaptureTurnInput? {
    guard turnMode.tracks, header.sizeConfirmed, let reference = referenceBox, let used = usedBox else { return nil }
    return ProductCaptureTurnInput(tracker: turn, pivot: SIMD2(reference.centre[0], reference.centre[2]), centre: SIMD2(used.centre[0], used.centre[2]),
                                   radius: productCaptureSeedRadius(declared: reference.size), floorY: reference.floorY, generation: turnGeneration)
  }

  /// A new world frame, a new product or a new mode: the turn starts again from no reference.
  private func clearTurn() {
    turn.clear()
    turnLiveLog.clear()
    turnGeneration += 1
    turnEpochs.restart()
  }

  /// A confirmed size without a lock locks the first live box (a resumed draft, after a retry or a new tap).
  private func lockIfConfirmed() {
    // OC-14 Finding B: the lock waits for the front gate (relocalisation and centre check, or its timeout).
    guard frontGate.decided != nil else { return }
    let relock = boxLock.box != nil
    guard header.sizeConfirmed, boxLock.follow(live: box, confirmed: header.declared, declared: boxSource == "declared"),
      let locked = boxLock.box else { return }
    // Flow v3 review round 2 (finding 7): a lock on the typed-size stand-in moves to the first depth box; the pivot moved,
    // so the turn starts again from a new reference (a new epoch once a still used the old one).
    if relock { clearTurn() }
    lockFront = frontGate.source(of: locked)
    logLock(locked)
    keepPrior(locked)
  }

  private func logLock(_ locked: ProductCaptureBox) {
    var json = locked.json
    json["source"] = "confirmed"
    // OC-14 Finding B: where the lock's front came from.
    let front = lockFront.rawValue
    record("boxLock", ["box": json, "frontSource": front])
    log("measure", ["measureAction": "lock", "boxWidth": locked.size.width, "boxDepth": locked.size.depth, "boxHeight": locked.size.height,
                    "lockCentreX": locked.centre[0], "lockCentreZ": locked.centre[2], "yaw": locked.yaw, "floorY": locked.floorY,
                    "boxSource": "confirmed", "frontSource": front])
  }

  /// OC-14 Finding B: the capture's first confirmed lock (its centre and front) into the draft's `priorBox`, once; never in
  /// an append session (its prior is the finished capture's `appendBox`).
  private func keepPrior(_ locked: ProductCaptureBox) {
    guard header.priorBox == nil, productCaptureMayKeepPrior(frames: frames, segment: segment, append: header.append) else { return }
    header.priorBox = ProductCapturePriorBox(box: locked)
    persistDraftIfStored()
  }

  /// OC-14 Finding B: a live box found in the frame at `t` goes through the front gate; once it says `prior`, the box takes
  /// the prior's front (with the width and the depth swapped on a quarter turn).
  private func gatedFront(_ found: ProductCaptureBox, at t: TimeInterval) -> ProductCaptureBox {
    decideFront(centre: found.centre, at: t)
    return frontGate.fronted(found)
  }

  /// OC-14 Finding B: the gate hears of a live box's centre (found in the frame at `t`).
  private func decideFront(centre: [Double], at t: TimeInterval) {
    updateGate { _ = $0.box(centre: centre, at: t) }
  }

  /// OC-14 review: a change of the gate; its decision (a box, the timeout or a mode change) is recorded once.
  private func updateGate(_ change: (inout ProductCaptureFrontGate) -> Void) {
    let before = frontGate.decided
    change(&frontGate)
    guard before == nil, let decided = frontGate.decided else { return }
    record("frontGate", ["frontSource": decided.rawValue, "relocalised": frontGate.relocalisedAt != nil])
  }

  private func startMeasuring(_ found: ProductCaptureBox) {
    guard !header.sizeConfirmed, let frame = productCaptureMeasureFrame(found, lines: boxLines) else { return }
    measuring = true
    measureFrame = frame
    measureBase = found.size
    measureLengths = productCaptureMeasureStart(measured: found.size)
    measureEdited = false
    measureOverlay.isHidden = false
    measureRow.isHidden = false
    log("measure", ["measureAction": "start", "boxWidth": found.size.width, "boxDepth": found.size.depth, "boxHeight": found.size.height,
                    "boxSource": boxSource ?? "depth"])
    updateControls()
  }

  /// Until the vendor drags an end, the lines follow the re-found box (its measured lengths; device test 2).
  private func followBox(_ found: ProductCaptureBox) {
    guard measuring, !measureEdited, dragging == nil, let frame = productCaptureMeasureFrame(found, lines: boxLines) else { return }
    measureFrame = frame
    measureBase = found.size
    measureLengths = productCaptureMeasureStart(measured: found.size)
  }

  private func stopMeasuring() {
    measuring = false; measureFrame = nil; measureBase = nil; measureLengths = nil; measureEdited = false; dragging = nil; handlePoints = []
    measureOverlay.isHidden = true
    measureRow.isHidden = true
    updateControls()
  }

  @objc private func measureConfirmTapped() {
    guard !ended, measuring, let lengths = measureLengths, lengths.isValid else { return }
    record("measureConfirm", ["size": lengths.json, "edited": measureEdited])
    var next = header
    next.declared = lengths
    next.sizeConfirmed = true
    guard next.isValid else { return }
    header = next
    // Device test 2: the box is locked here, as the lines stood, with the confirmed lengths.
    boxLock.confirm(frame: measureFrame, live: box, size: lengths)
    clearTurn()
    stopMeasuring()
    log("measure", ["measureAction": "confirm", "confirmedWidth": lengths.width, "confirmedDepth": lengths.depth, "confirmedHeight": lengths.height])
    if let locked = boxLock.box { lockFront = frontGate.source(of: locked); logLock(locked); keepPrior(locked) }
    persistDraftIfStored()
    onEvent("onProductCaptureAction", ["action": "sizeConfirmed", "size": lengths.json])
  }

  @objc private func measureAgainTapped() {
    guard !ended, measuring else { return }
    log("measure", ["measureAction": "again"])
    record("measureAgain")
    stopMeasuring()
    box = nil; boxSource = nil; placement = nil; placementAt = nil; visionMisses = 0; lastDepthSize = nil
    boxLock.clear()
    clearTurn()
  }

  nonisolated func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    MainActor.assumeIsolated {
      guard gestureRecognizer is UIPanGestureRecognizer else { return true }
      guard measuring, !ended else { return false }
      let point = gestureRecognizer.location(in: sceneView)
      return productCaptureNearestHandle(SIMD2(Double(point.x), Double(point.y)), handles: handlePoints) != nil
    }
  }

  @objc private func measureDragged(_ gesture: UIPanGestureRecognizer) {
    guard measuring, !ended, let frame = measureFrame, let base = measureBase, let lengths = measureLengths else { return }
    let point = gesture.location(in: sceneView)
    switch gesture.state {
    case .began:
      dragging = productCaptureNearestHandle(SIMD2(Double(point.x), Double(point.y)), handles: handlePoints)
      if dragging != nil { measureEdited = true }
      updateControls()
    case .changed:
      guard let axis = dragging else { return }
      // The finger's ray: the unprojected points on the near and far planes.
      let near = sceneView.unprojectPoint(SCNVector3(Float(point.x), Float(point.y), 0))
      let far = sceneView.unprojectPoint(SCNVector3(Float(point.x), Float(point.y), 1))
      let origin = SIMD3(Double(near.x), Double(near.y), Double(near.z))
      let direction = SIMD3(Double(far.x), Double(far.y), Double(far.z)) - origin
      // §22.3 (W1.6): about the fixed centre (the width and the depth), from the floor (the height).
      guard let asked = productCaptureMeasureDrag(frame, axis, lengths: lengths, rayOrigin: origin, rayDirection: direction) else { return }
      let length = productCaptureMeasureLength(asked, measured: productCaptureMeasureValue(base, axis))
      measureLengths = productCaptureMeasureSize(lengths, axis, length)
      drawMeasure()
    default:
      if let axis = dragging { log("measure", ["measureAction": "drag", "axis": axis.rawValue]) }
      dragging = nil
      updateControls()
    }
  }

  /// The three lines, their labels and end handles, projected to the screen (every frame while the lines are up).
  private func drawMeasure() {
    guard measuring, let frame = measureFrame, let lengths = measureLengths else { measureOverlay.isHidden = true; return }
    let decimal = captureLabel(labels, "decimal")
    var lines: [ProductCaptureMeasureOverlay.Line] = []
    var handles: [(axis: ProductCaptureMeasureAxis, point: SIMD2<Double>)] = []
    let project = { (p: SIMD3<Double>) -> CGPoint? in
      let v = self.sceneView.projectPoint(SCNVector3(Float(p.x), Float(p.y), Float(p.z)))
      // z outside 0-1 is behind the camera or past the far plane.
      guard v.z > 0, v.z < 1, v.x.isFinite, v.y.isFinite else { return nil }
      return CGPoint(x: CGFloat(v.x), y: CGFloat(v.y))
    }
    for axis in ProductCaptureMeasureAxis.allCases {
      let length = productCaptureMeasureValue(lengths, axis)
      // §22.3 (W1.6): each line at its own place (the width and the depth at their bands' heights, centred).
      let ends = frame.line(axis, lengths: lengths)
      guard let start = project(ends.start), let end = project(ends.end) else { continue }
      let key = axis == .width ? "measureWidth" : axis == .depth ? "measureDepth" : "measureHeight"
      // Device test 2: the lines start at the measurement; a typed size is shown beside it as a reference only.
      let typed = header.declared.map { productCaptureMeasureValue($0, axis) }
      let text = productCaptureMeasureLabel(captureLabel(labels, key), length: length, typedLabel: captureLabel(labels, "measureTyped"),
                                            typed: typed, decimal: decimal)
      lines.append(.init(axis: axis, start: start, end: end, label: text, active: dragging == axis))
      handles.append((axis, SIMD2(Double(end.x), Double(end.y))))
    }
    handlePoints = handles
    measureOverlay.isHidden = false
    measureOverlay.update(lines: lines)
  }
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
    record("end", ["endKind": kind.reason, "frameCount": frames.count, "droppedFrames": recorder?.dropped ?? 0])
    // §22.3 (W1.1): the finish fetches the map too (device test 4: a capture finished in one go had none, so its one
    // request could not append a still); a pause keeps it for the resume.
    let keeps = kind == .paused || kind == .interrupted || kind == .finished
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
    // §21.3: the box as locked (the frame each still's `productYaw` turns about), never the turned one. Wave 1 Code Review:
    // an append session (relocalised into the same world frame) finishes with the finished capture's box as it was
    // (`header.appendBox`, which `productCaptureManifest` writes for an append), never this session's lock or none.
    finished.box = referenceBox
    finished.boxSource = referenceBox == nil ? nil : header.sizeConfirmed ? "confirmed" : boxSource ?? "depth"
    // §22.3 (W1.1): the world map (when fetched) before the manifest, then the draft goes; owner follow-up (2026-11-28): the
    // manifest is the commit point, and an append replaces the finished capture's map only after it (`writeFinished`).
    guard let manifest = productCaptureManifest(finished, frames: frames),
      (try? ProductDepthCaptureStore.writeFinished(in: folder, manifest: manifest, worldMap: worldMapData)) != nil else {
      // §19: a capture with frames is never discarded; without its manifest it stays a resumable draft.
      keepPaused("storage")
      return
    }
    release(discard: false)
    complete(.finished(["status": "finished", "captureId": captureId, "frameCount": frames.count, "endReason": kind.reason]))
  }

  /// Paused: the draft (and the world map) stay for a resume. A draft that cannot be rewritten leaves the last one written
  /// (after the last stored still), and the capture still resolves paused (endReason `storage`); with no draft on disk it
  /// rejects STORAGE_FAILED, and the folder is left as it is either way.
  private func keepPaused(_ reason: String) {
    if let data = worldMapData { try? ProductDepthCaptureStore.writeSessionWorldMap(in: folder, data, append: header.append) }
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
    // OC-12 P2.5: the recording stops; it stays until the 7-day prune or the delete, except (review I2) when the capture
    // itself is discarded (a cancel, or nothing captured): its recording goes too, also one made by an earlier session.
    // An append's discard keeps the finished capture, and so its recording.
    if let recorder { store.closeRecording(recorder) }
    if discard && !header.append { store.removeRecording(captureFolder: folder) }
    // §22.3 (W1.1 follow-up): an append session's folder is a finished capture: a discard drops only the session's new
    // stills and its draft (`discardAppend`), never the manifest, the earlier stills or the world map.
    if discard && header.append {
      ProductDepthCaptureStore.discardAppend(in: folder)
      store.release(folder, discard: false)
      return
    }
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
    // OC-14 Finding B: the relocalisation (`relocalizing` -> `normal`) and the gate's timeouts, every frame (a short
    // relocalisation can fall between two signals).
    let gateTracking = productCaptureTracking(frame.camera.trackingState)
    updateGate { $0.track(state: gateTracking.state, reason: gateTracking.reason, at: now) }
    // OC-12 P2.5: at most 2 Hz; with a product picked the frame is the Vision pass's (its mask, box and turn), before it
    // (nothing to mask) the frame alone. A pass that cannot start now leaves the frame for the next one that does.
    let visionDue = now - lastVisionAt >= ProductCaptureCadence.visionInterval && !visionBusy && (seed != nil || box != nil)
    if let recorder, recorder.isDue(at: now), visionDue || (seed == nil && box == nil), let index = recorder.reserve(at: now) {
      let input = ProductCaptureRecordInput(index: index, t: now, signals: lastSignals)
      if visionDue { startVision(frame, record: input) } else { recordFrame(frame, input) }
    } else if visionDue {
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
      // OC-14 Finding B: the gate decides on the stand-in's centre first; the stand-in then takes the prior's front only
      // with `prior`.
      decideFront(centre: [seed.x, floorY + declared.height / 2, seed.z], at: seedAt)
      box = productCaptureDeclaredBox(seed: seed, floorY: floorY, declared: declared, viewer: camera, previous: frontGate.previousYaw)
      boxSource = box == nil ? nil : "declared"
    } else if boxSource == "declared", frontGate.decided == nil, let standIn = box {
      // OC-14 review: a stand-in made while the gate waits reaches it too; with `prior` it takes the prior's front.
      decideFront(centre: standIn.centre, at: seedAt)
      if let yaw = frontGate.previousYaw { box = ProductCaptureBox(centre: standIn.centre, size: standIn.size, yaw: yaw, floorY: standIn.floorY) }
    }
    // §20.1: the first box after the tap puts the measure lines up (unless the size is confirmed already).
    if let found = box, !measuring, !header.sizeConfirmed, seed != nil { startMeasuring(found) }
    lockIfConfirmed()
    if measuring { drawMeasure() }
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
      // §20.1: the measure lines' state and the raw depth box's size (the consistency rule).
      "measure": header.sizeConfirmed ? "confirmed" : measuring ? "measuring" : "none",
      "measuredSize": lastDepthSize.map { $0.json as Any } ?? NSNull(),
      // §20 review: this ARKit session's number; "Tekrar dene" starts the next (a new world frame: JS drops the old box
      // and its size window).
      "segment": segment,
      // Device test 2: the camera's world position (JS poses it against its own copy of the locked box) and the live box,
      // which after "Doğru" is no longer `box`.
      "camera": [camera.x, camera.y, camera.z], "liveBox": NSNull(),
    ]
    if let live = box {
      var json = live.json
      json["source"] = boxSource ?? "depth"
      signals["liveBox"] = json
    }
    // §21.3: the product's tracked turn since the reference (JS turns its own copy of the locked box with it).
    // OC-12 P2.3: the wall behind the locked box, once the same verdict came 3 passes running (absent: unknown).
    if header.sizeConfirmed, usedBox != nil, let wall = wallVote.stable { signals["wallBehind"] = wall }
    signals["turnMode"] = turnMode.rawValue
    // OC-40: absent while the last pass did not see the product.
    if let look { signals["look"] = look }
    signals["turnGeneration"] = turnGeneration
    if header.sizeConfirmed, turnMode.tracks, referenceBox != nil {
      signals["turn"] = ["yaw": turn.yaw, "shiftX": turn.shift.x, "shiftZ": turn.shift.y, "lost": turn.lost, "reference": turn.hasReference,
                         "ambiguous": turn.ambiguous]
    } else { signals["turn"] = NSNull() }
    if let box = usedBox {
      var json = box.json
      json["source"] = header.sizeConfirmed ? "confirmed" : boxSource ?? "depth"
      // OC-14 Finding B: the locked box says where its front came from (JS keeps the earlier labels with `viewer`).
      if header.sizeConfirmed, boxLock.box != nil { json["frontSource"] = lockFront.rawValue }
      signals["box"] = json
      if let pose = productCapturePose(camera: camera, box: box) {
        signals["pose"] = ["azimuth": pose.azimuth, "elevation": pose.elevation, "distance": pose.distance]
      }
      if let aim = productCaptureAim(camera: camera, forward: forward, target: productCaptureBoxCentre(box)) {
        signals["aim"] = ["pitch": aim.pitch, "yaw": aim.yaw]
      }
      // §20.1: with the AR measure lines a typed size is only their starting value and is never asked about, so no
      // `declaredDifference` goes to JS (the `box` diagnostics line keeps the difference).
    }
    lastTracking = tracking
    if trackingNormal != (tracking.state == "normal") && !interrupted && failedCode == nil {
      trackingNormal = tracking.state == "normal"
      updateControls()
    }
    // OC-40: JS keeps the views under this id while the capture runs; OC-12 P2.5: its events go to the recording by it.
    signals["captureId"] = captureId
    if recorder != nil { lastSignals = signals }
    onEvent("onProductCaptureSignals", signals)
  }

  /// OC-12 P2.5: a recorded frame without a Vision pass (no product picked yet): no mask, box or turn of its own.
  private func recordFrame(_ frame: ARFrame, _ input: ProductCaptureRecordInput) {
    guard let recorder else { return }
    let imageSize = frame.camera.imageResolution
    let image = frame.capturedImage
    let depth = frame.sceneDepth.flatMap { RoomDepthMap.copy(depth: $0.depthMap, confidence: $0.confidenceMap) }
    let k = frame.camera.intrinsics
    let depthIntrinsics = depth.map { productDepthIntrinsics(k, from: imageSize, to: $0.width, $0.height) } ?? []
    let transform = productDepthColumnMajor(frame.camera.transform)
    let context = self.context
    queue.async {
      autoreleasepool {
        let encoded = productDepthRecordingJPEG(image, context: context)
        let json = productDepthRecordingFrameJSON(t: input.t, transform: transform,
          intrinsics: encoded.map { productDepthIntrinsics(k, from: imageSize, to: $0.width, $0.height) } ?? [],
          imageSize: encoded.map { ($0.width, $0.height) }, depth: depth, depthIntrinsics: depthIntrinsics, mask: nil,
          box: nil, turn: nil, signals: input.signals, source: "frame")
        recorder.writeFrame(index: input.index, json: json, jpeg: encoded?.data, depth: depth?.depth, confidence: depth?.confidence, mask: nil)
      }
    }
  }

  private func startVision(_ frame: ARFrame, record: ProductCaptureRecordInput? = nil) {
    lastVisionAt = frame.timestamp
    let imageSize = frame.camera.imageResolution
    let depth = frame.sceneDepth.flatMap { RoomDepthMap.copy(depth: $0.depthMap, confidence: $0.confidenceMap) }
    let input = ProductCaptureVisionInput(image: frame.capturedImage, imageSize: imageSize,
      intrinsics: productDepthIntrinsics(frame.camera.intrinsics, from: imageSize, to: Int(imageSize.width), Int(imageSize.height)),
      depth: depth, depthIntrinsics: depth.map { productDepthIntrinsics(frame.camera.intrinsics, from: imageSize, to: $0.width, $0.height) } ?? [],
      transform: productDepthColumnMajor(frame.camera.transform), camera: productCaptureVector(frame.camera.transform),
      // Device test 2: Vision looks for the product at the locked box's centre once there is one (the live box's before).
      target: (usedBox ?? box).map(productCaptureBoxCentre) ?? seed, floorY: floorY, previousYaw: box?.yaw ?? frontGate.previousYaw, seed: seed,
      declared: header.declared,
      turn: turnInput.flatMap { $0.tracker.hasReference ? $0 : nil }, wallBox: header.sizeConfirmed ? referenceBox : nil)
    input.record = record
    visionBusy = true
    let recorder = self.recorder, writer = self.queue, context = self.context
    let timestamp = frame.timestamp
    let generation = turnGeneration
    let priorSerial = turnPriorSerial
    visionQueue.async {
      // OC-12 P2.5: the recorded frame's product mask (the stills' 512 px mask of the instance under the target).
      var recordedMask: (mask: [UInt8], width: Int, height: Int)?
      let result = autoreleasepool { () -> ProductCaptureVisionResult in
        let grey = productCaptureGreyCopy(input.image)
        let sharpness = grey.flatMap { laplacianVariance($0.grey, width: $0.width, height: $0.height) }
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
        if input.record != nil {
          recordedMask = productCaptureMask(labels: instances.labels, width: instances.width, height: instances.height, label: label,
                                            maxEdge: ProductDepthLimits.maxMaskEdge)
        }
        let placement = productCaptureMaskPlacement(binary, width: instances.width, height: instances.height)
        var result = ProductCaptureVisionResult(box: nil, placement: placement, sharpness: sharpness)
        result.instanceCount = instances.count
        result.label = Int(label)
        let look = grey.flatMap {
          productCaptureLook(grey: $0.grey, width: $0.width, height: $0.height, labels: instances.labels, labelsWidth: instances.width,
                             labelsHeight: instances.height, label: label)
        }
        result.look = look
        if let depth = input.depth, let floorY = input.floorY {
          let points = productCaptureInstancePoints(depth, instances: instances, label: label, intrinsics: input.depthIntrinsics,
                                                    transform: input.transform)
          // §21.3: the product's turn, live (the auto-shutter's azimuth follows a product the vendor turns).
          var tooFew: Int?
          let turned = input.turn.flatMap { turn -> ProductCaptureTurnResult? in
            let floor = turn.floorPoints(points)
            // P1b: with the vendor's last "Çevirdim" as the prior (the tracker's `align`).
            let aligned = turn.tracker.align(floor, centre: turn.pivot)
            if aligned == nil, productCaptureTurnLiveTooFewPoints(floor.count) { tooFew = floor.count }
            return aligned
          }
          // §19: only the points near the tapped product (a merged neighbour, a step or the wall behind grew the box).
          // OC-12 P2.1: the mask's silhouette edges (at the interior high-confidence depth) widen the bands and the height.
          var edges = productCaptureSilhouettePoints(depth: depth.depth, confidence: depth.confidence, width: depth.width, height: depth.height,
            intrinsics: input.depthIntrinsics, transform: input.transform, mask: instances.labels, maskWidth: instances.width,
            maskHeight: instances.height, label: label)
          var near = points
          if let seed = input.seed {
            let kept = productCaptureNearSeed(points, seed: seed, floorY: floorY, declared: input.declared)
            near = kept.points; result.radius = kept.radius; result.centre = kept.centre
            edges = productCaptureNearSeedEdges(edges, centre: kept.centre, radius: kept.radius, floorY: floorY)
          }
          result.pointsBefore = points.count
          result.pointsAfter = near.count
          let measured = productCaptureMeasuredBox(points: near, edges: edges, floorY: floorY, viewer: input.camera, previousYaw: input.previousYaw)
          // OC-12 P2.3: the high-confidence depth outside the product's mask, against the locked box's back.
          let wall = input.wallBox.flatMap { wallBox -> Bool? in
            let mw = instances.width, mh = instances.height
            let outside = productCapturePoints(depth: depth.depth, confidence: depth.confidence, width: depth.width, height: depth.height,
              intrinsics: input.depthIntrinsics, transform: input.transform, step: 2) { u, v in
              instances.labels[min(mh - 1, (v * mh) / depth.height) * mw + min(mw - 1, (u * mw) / depth.width)] != label
            }
            return productCaptureWallVerdict(points: outside, camera: input.camera, box: wallBox)
          }
          return ProductCaptureVisionResult(box: measured?.box, placement: placement, sharpness: sharpness, instanceCount: result.instanceCount,
            label: result.label, pointsBefore: result.pointsBefore, pointsAfter: result.pointsAfter, radius: result.radius, centre: result.centre,
            turn: turned, turnTooFewPoints: tooFew, lines: measured?.lines, wallBehind: wall, look: look)
        }
        return result
      }
      if let record = input.record, let recorder {
        // The writer queue encodes and writes; never this queue nor the ARKit callback.
        let mask = recordedMask
        let box: [String: Any]? = result.box.map { var json = $0.json; json["source"] = "depth"; return json }
        let turn = result.turn.map(productCaptureTurnLiveFields)
        writer.async {
          autoreleasepool {
            let encoded = productDepthRecordingJPEG(input.image, context: context)
            let full = input.imageSize
            let json = productDepthRecordingFrameJSON(t: record.t, transform: input.transform,
              intrinsics: encoded.map { productDepthRecordingScaled(input.intrinsics, from: full, to: $0.width, $0.height) } ?? [],
              imageSize: encoded.map { ($0.width, $0.height) }, depth: input.depth, depthIntrinsics: input.depthIntrinsics,
              mask: mask.map { ($0.width, $0.height) }, box: box, turn: turn, signals: record.signals, source: "vision")
            recorder.writeFrame(index: record.index, json: json, jpeg: encoded?.data, depth: input.depth?.depth,
                                confidence: input.depth?.confidence, mask: mask?.mask)
          }
        }
      }
      DispatchQueue.main.async {
        MainActor.assumeIsolated { self.visionFinished(result, at: timestamp, generation: generation, priorSerial: priorSerial) }
      }
    }
  }

  private func visionFinished(_ result: ProductCaptureVisionResult, at timestamp: TimeInterval, generation: Int, priorSerial: Int) {
    visionBusy = false
    guard !ended else { return }
    // §21.3: a live alignment moves the box in use with the product (not while a still is being written: its own counts;
    // P1b: not one made before the vendor's last tap).
    if let turned = result.turn, generation == turnGeneration, priorSerial == turnPriorSerial, turnMode.tracks, !capturing {
      turn.apply(turned)
      record("turnAlignment", productCaptureTurnLiveFields(turned).merging(["frameT": timestamp]) { $1 })
      // §22.3 (W1.7): the live alignment, throttled (one a second, and at once on a change of accepted or ambiguous).
      if diagnostics != nil, turnLiveLog.take(turned, at: timestamp) { log("turnLive", productCaptureTurnLiveFields(turned)) }
    } else if result.turn == nil, generation == turnGeneration, turnMode.tracks, !capturing {
      // OC-40: a pass that could not measure the turn (too few points, no product seen) says nothing of it: the last yaw is
      // no longer taken as the product's, until a pass or a still is aligned again.
      turn.missed()
      // Wave 1 Code Review (M7): a nil alignment for too few points, in the same throttle.
      if let count = result.turnTooFewPoints, diagnostics != nil, turnLiveLog.takePoints(at: timestamp) { log("turnLive", productCaptureTurnLivePointsFields(count)) }
    }
    sharpness = result.sharpness
    look = result.look
    placement = result.placement
    placementAt = result.placement == nil ? nil : timestamp
    // OC-12 P2.3: the wall verdict only counts against a locked box (a "Yeniden ölç" starts it again).
    if !header.sizeConfirmed { wallVote = ProductCaptureWallVote() }
    else if wallVote.add(result.wallBehind), let wall = wallVote.stable { log("box", ["wallBehind": wall]) }
    // OC-14 review: a box from a pass made before a retry, a tap, "Doğru" or a mode change (an older generation) is
    // dropped: it may belong to another world frame and must not feed the front gate.
    if let live = result.box, generation == turnGeneration {
      // OC-14 Finding B: the front gate decides on the box (and gives it the prior's front once it says `prior`).
      let found = gatedFront(live, at: timestamp)
      box = found; boxLines = result.lines; boxSource = "depth"; visionMisses = 0; lastDepthSize = found.size
      followBox(found)
    } else if result.box == nil, box == nil { visionMisses += 1 }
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
    // Device test 2: this line is the live box (`boxSource: "depth"`); after "Doğru" the locked one is beside it.
    fields["liveCentreX"] = found.centre[0]; fields["liveCentreZ"] = found.centre[2]
    if header.sizeConfirmed, let locked = boxLock.box { fields["lockCentreX"] = locked.centre[0]; fields["lockCentreZ"] = locked.centre[2] }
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


/// OC-12 §20.1: the measure lines drawn over the camera: a line per axis (projected by the host every frame), its cm label
/// at the middle and a round handle at its end (44 pt). It takes no touches itself; the host's drag finds the handle.
final class ProductCaptureMeasureOverlay: UIView {
  struct Line {
    let axis: ProductCaptureMeasureAxis
    let start: CGPoint
    let end: CGPoint
    let label: String
    let active: Bool
  }

  private var shapes: [ProductCaptureMeasureAxis: CAShapeLayer] = [:]
  private var labels: [ProductCaptureMeasureAxis: UILabel] = [:]
  private var handles: [ProductCaptureMeasureAxis: UIView] = [:]

  private static func colour(_ axis: ProductCaptureMeasureAxis) -> UIColor {
    switch axis {
    case .width: return .systemYellow
    case .depth: return .systemTeal
    case .height: return .systemPink
    }
  }

  private func parts(_ axis: ProductCaptureMeasureAxis) -> (CAShapeLayer, UILabel, UIView) {
    if let shape = shapes[axis], let label = labels[axis], let handle = handles[axis] { return (shape, label, handle) }
    let shape = CAShapeLayer()
    shape.strokeColor = Self.colour(axis).cgColor
    shape.lineWidth = 4
    shape.lineCap = .round
    shape.fillColor = nil
    layer.addSublayer(shape)
    let label = UILabel()
    label.font = .monospacedDigitSystemFont(ofSize: UIFont.preferredFont(forTextStyle: .headline).pointSize, weight: .semibold)
    label.adjustsFontForContentSizeCategory = true
    label.textColor = .black
    label.backgroundColor = Self.colour(axis)
    label.textAlignment = .center
    label.layer.cornerRadius = 6
    label.layer.masksToBounds = true
    addSubview(label)
    let handle = UIView(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
    handle.layer.cornerRadius = 22
    handle.layer.borderWidth = 4
    handle.layer.borderColor = Self.colour(axis).cgColor
    handle.backgroundColor = UIColor.white.withAlphaComponent(0.35)
    addSubview(handle)
    shapes[axis] = shape; labels[axis] = label; handles[axis] = handle
    return (shape, label, handle)
  }

  func update(lines: [Line]) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    let shown = Set(lines.map(\.axis))
    for axis in ProductCaptureMeasureAxis.allCases where !shown.contains(axis) {
      shapes[axis]?.isHidden = true; labels[axis]?.isHidden = true; handles[axis]?.isHidden = true
    }
    for line in lines {
      let (shape, label, handle) = parts(line.axis)
      let path = UIBezierPath()
      path.move(to: line.start)
      path.addLine(to: line.end)
      shape.path = path.cgPath
      shape.lineWidth = line.active ? 6 : 4
      shape.isHidden = false
      label.text = " \(line.label) "
      label.sizeToFit()
      label.center = CGPoint(x: (line.start.x + line.end.x) / 2, y: (line.start.y + line.end.y) / 2 - label.bounds.height)
      label.isHidden = false
      label.accessibilityLabel = line.label
      handle.center = line.end
      handle.transform = line.active ? CGAffineTransform(scaleX: 1.2, y: 1.2) : .identity
      handle.isHidden = false
    }
    CATransaction.commit()
  }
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

  /// Device test 2: the last capture's diagnostics writer in this app session (only a capture started with the test flag's
  /// `diagnostics: true` sets it).
  private static var lastDiagnostics: ProductDepthDiagnostics?
  /// JS's line after the host has closed (the skeleton and submit requests come after the capture): to the last capture's
  /// day file; false when no capture with diagnostics ran in this app session or the line is refused.
  static func appendAfterCapture(_ fields: [String: Any]) -> Bool { lastDiagnostics?.appendJS(fields) ?? false }
  /// OC-12 §22.3 (W1.1): the one request's append outcome (`{event: "append", ok, code?}`) to the last capture's day file;
  /// nothing when no capture with diagnostics ran in this app session. Callable from any queue (the bridge's file work).
  nonisolated static func logAppend(code: String?) {
    DispatchQueue.main.async { MainActor.assumeIsolated { lastDiagnostics?.append("append", productDepthAppendFields(code: code)) } }
  }
  func setNotShot(_ targets: [String]) -> Bool { host?.setNotShot(targets) ?? false }
  // OC-12 §20: the confirmed template, the skipped sides, JS's own end and a still's AI crop.
  func setTemplate(_ templateId: String) -> Bool { host?.setTemplate(templateId) ?? false }
  func setNoTemplate() -> Bool { host?.setNoTemplate() ?? false }
  func setUnseen(_ sides: [String]) -> Bool { host?.setUnseen(sides) ?? false }
  func endCapture(_ kind: String) -> Bool { host?.endCapture(kind) ?? false }
  // OC-12 §21: the start choice and a still's face label.
  func setTurnMode(_ mode: String) -> Bool { host?.setTurnMode(mode) ?? false }
  func setTurned(_ delta: Double, replace: Bool) -> Bool { host?.setTurned(delta, replace: replace) ?? false }
  func setDropped(_ sides: [String]) -> Bool { host?.setDropped(sides) ?? false }
  func setFrameLabel(_ index: Int, face: String, confidence: Double?) -> Bool { host?.setFrameLabel(index, face: face, confidence: confidence) ?? false }
  func prepareAiImage(_ index: Int, completion: @escaping (Result<[String: Any], ProductCaptureAiImageError>) -> Void) {
    guard let host else { completion(.failure(.notFound)); return }
    host.prepareAiImage(index, completion: completion)
  }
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
        if let diagnostics { Self.lastDiagnostics = diagnostics }
        // OC-12 P2.5 review M4: the recordings' 7-day prune here too (a long-lived process may not start again).
        store.pruneRecordings()
        // OC-12 P2.5: the recorder, only with `record: true` (absent or false: nothing is recorded).
        let record = (options["record"] as? Bool) == true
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
                                         frames: resumed.frames, worldMap: map, diagnostics: diagnostics,
                                         recorder: record ? try? store.openRecording(ownerKey, captureId: resumed.header.captureId) : nil,
                                         onEvent: onEvent, completion: settle)
        } else {
          let captureId = UUID().uuidString.lowercased()
          guard let header = ProductCaptureHeader.fromOptions(options, captureId: captureId, createdAt: Date(),
                                                              deviceModel: productDepthDeviceModel()) else {
            self.finish(.failure("INVALID_ARGUMENT")); return
          }
          guard let folder = try? store.create(ownerKey, captureId: captureId) else { self.finish(.failure("STORAGE_FAILED")); return }
          host = ProductDepthCaptureHost(labels: labels, header: header, store: store, folder: folder, diagnostics: diagnostics,
                                         recorder: record ? try? store.openRecording(ownerKey, captureId: captureId) : nil,
                                         onEvent: onEvent, completion: settle)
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
