import CoreImage
import ImageIO
import Foundation

// OC-12 §20.3 (capture flow v2): a stored still as the AI calls' input. The still's JPEG (the camera sensor's landscape,
// never rotated) is cropped to its product mask's bounding box plus 10 % of its size on every side, turned upright from
// the still's own pose and scaled to 768 px on its long side (never enlarged), as a JPEG. CLO row (c) (OC-12-clo-opinion.md)
// allows only images cropped to the product: a still with no mask or an empty one is REFUSED (NO_MASK), never sent whole. The maths is pure and host-tested (tests/ProductCaptureMathTests.swift), the encode runs on
// the host too (CoreImage). No camera, no file and no UI here: the capture host reads the still and writes the crop through
// its store, and the crop is removed when the capture ends.

enum ProductCaptureAiImageLimits {
  static let longEdge = 768
  /// The margin around the mask's box, a share of the box's width and height on each side.
  static let margin = 0.10
  static let jpegQuality: CGFloat = 0.85
}

/// Why a still's AI crop could not be made (the bridge rejects with `code`).
enum ProductCaptureAiImageError: Error, Equatable {
  case notFound, noMask, failed, storage
  var code: String {
    switch self {
    case .notFound: return "NOT_FOUND"
    case .noMask: return "NO_MASK"
    case .failed: return "AI_IMAGE_FAILED"
    case .storage: return "STORAGE_FAILED"
    }
  }
}

/// The AI's JPEG of a still and its size.
struct ProductCaptureAiJpeg {
  let data: Data
  let width: Int, height: Int
}

/// A rectangle in an image's pixels, top-left origin.
struct ProductCapturePixelRect: Equatable {
  let x: Int, y: Int, width: Int, height: Int
}

/// The set pixels' bounding box of a mask (row-major, nonzero = product); nil when none is set or the mask is malformed.
func productCaptureMaskBounds(_ mask: [UInt8], width: Int, height: Int) -> ProductCapturePixelRect? {
  guard width > 0, height > 0, mask.count == width * height else { return nil }
  var minX = width, minY = height, maxX = -1, maxY = -1
  for y in 0..<height {
    for x in 0..<width where mask[y * width + x] != 0 {
      minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y)
    }
  }
  guard maxX >= 0 else { return nil }
  return ProductCapturePixelRect(x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1)
}

/// The crop in the image's pixels: the mask box (in mask pixels; the mask covers the whole image) scaled to the image,
/// grown by `margin` of its size on every side and kept inside the image. Nil without a box (never the whole image).
func productCaptureAiCropRect(maskBounds: ProductCapturePixelRect?, maskWidth: Int, maskHeight: Int, imageWidth: Int, imageHeight: Int,
                              margin: Double = ProductCaptureAiImageLimits.margin) -> ProductCapturePixelRect? {
  guard imageWidth > 0, imageHeight > 0, let box = maskBounds, box.width > 0, box.height > 0, maskWidth > 0, maskHeight > 0 else { return nil }
  let sx = Double(imageWidth) / Double(maskWidth), sy = Double(imageHeight) / Double(maskHeight)
  let w = Double(box.width) * sx, h = Double(box.height) * sy
  let x0 = max(0, (Double(box.x) * sx - margin * w).rounded(.down)), y0 = max(0, (Double(box.y) * sy - margin * h).rounded(.down))
  let x1 = min(Double(imageWidth), (Double(box.x) * sx + w + margin * w).rounded(.up))
  let y1 = min(Double(imageHeight), (Double(box.y) * sy + h + margin * h).rounded(.up))
  guard x1 > x0, y1 > y0 else { return nil }
  return ProductCapturePixelRect(x: Int(x0), y: Int(y0), width: Int(x1 - x0), height: Int(y1 - y0))
}

/// Counter-clockwise quarter turns (0-3, in a y-up image frame) that make a still upright: the world's up seen in the
/// camera (ARKit camera axes: +x the image's right, +y its top) is turned to the image's top. A camera looking straight
/// up or down (no up in the image) is left as it is. `transform` is the still's camera-to-world matrix, column-major.
func productCaptureUprightTurns(_ transform: [Double]) -> Int {
  guard transform.count == 16, transform.allSatisfy({ $0.isFinite }) else { return 0 }
  // World +y in camera coordinates is the second row of the rotation: (m[1], m[5], m[9]); its image part is (x, y).
  let x = transform[1], y = transform[5]
  guard (x * x + y * y).squareRoot() > 0.2 else { return 0 }
  let turns = Int(((Double.pi / 2 - atan2(y, x)) / (Double.pi / 2)).rounded())
  return ((turns % 4) + 4) % 4
}

/// The output size for a crop turned `turns` quarter turns: the long side at most `longEdge`, never enlarged.
func productCaptureAiOutputSize(crop: ProductCapturePixelRect, turns: Int, longEdge: Int = ProductCaptureAiImageLimits.longEdge) -> (width: Int, height: Int) {
  let (w, h) = turns % 2 == 0 ? (crop.width, crop.height) : (crop.height, crop.width)
  guard w > 0, h > 0 else { return (0, 0) }
  let scale = min(1, Double(longEdge) / Double(max(w, h)))
  return (max(1, Int((Double(w) * scale).rounded())), max(1, Int((Double(h) * scale).rounded())))
}

/// The AI's JPEG of a stored still: decoded, cropped to its mask, turned upright and scaled. Refuses NO_MASK without a
/// mask or with an empty one (CLO row (c)); AI_IMAGE_FAILED when the JPEG does not decode or encode, or the mask's size
/// does not match its bytes.
func productCaptureAiImage(jpeg: Data, mask: Data?, maskWidth: Int?, maskHeight: Int?, transform: [Double],
                           context: CIContext) -> Result<ProductCaptureAiJpeg, ProductCaptureAiImageError> {
  guard let mask, let mw = maskWidth, let mh = maskHeight else { return .failure(.noMask) }
  guard mw > 0, mh > 0, mask.count == mw * mh else { return .failure(.failed) }
  guard let bounds = productCaptureMaskBounds([UInt8](mask), width: mw, height: mh) else { return .failure(.noMask) }
  guard let image = CIImage(data: jpeg) else { return .failure(.failed) }
  let imageWidth = Int(image.extent.width.rounded()), imageHeight = Int(image.extent.height.rounded())
  guard let crop = productCaptureAiCropRect(maskBounds: bounds, maskWidth: mw, maskHeight: mh, imageWidth: imageWidth, imageHeight: imageHeight)
  else { return .failure(.failed) }
  let turns = productCaptureUprightTurns(transform)
  let size = productCaptureAiOutputSize(crop: crop, turns: turns)
  guard size.width > 0, size.height > 0, let space = CGColorSpace(name: CGColorSpace.sRGB) else { return .failure(.failed) }
  // CoreImage is y-up: the top-left crop's rows count from the bottom.
  let rect = CGRect(x: crop.x, y: imageHeight - crop.y - crop.height, width: crop.width, height: crop.height)
  let picture = productCaptureUprightScaled(image.cropped(to: rect).transformed(by: CGAffineTransform(translationX: -rect.minX, y: -rect.minY)),
                                            turns: turns, width: size.width, height: size.height)
  let quality = CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String)
  guard let data = context.jpegRepresentation(of: picture, colorSpace: space, options: [quality: ProductCaptureAiImageLimits.jpegQuality])
  else { return .failure(.failed) }
  return .success(ProductCaptureAiJpeg(data: data, width: size.width, height: size.height))
}

// MARK: - OC-15 P2 §4.2 / §14.1: the shared upright/scale step and the photo set's upload copy of a whole still

/// A picture whose extent starts at (0, 0) turned `turns` counter-clockwise quarter turns (y-up) and scaled to exactly
/// `width` x `height`, back at (0, 0). The AI crop and the upload copy share it (no crop here).
func productCaptureUprightScaled(_ image: CIImage, turns: Int, width: Int, height: Int) -> CIImage {
  var picture = image
  if turns != 0 {
    picture = picture.transformed(by: CGAffineTransform(rotationAngle: CGFloat(turns) * .pi / 2))
    picture = picture.transformed(by: CGAffineTransform(translationX: -picture.extent.minX, y: -picture.extent.minY))
  }
  let scaleX = CGFloat(width) / picture.extent.width, scaleY = CGFloat(height) / picture.extent.height
  return picture.transformed(by: CGAffineTransform(scaleX: scaleX, y: scaleY))
    .cropped(to: CGRect(x: 0, y: 0, width: width, height: height))
}

// The upload copy (`ProductDepthCaptureStore.prepareUploadStills`): the whole still (never cropped), turned upright from its
// own pose, inside 2048 px (never enlarged), a baseline JPEG written through ImageIO from pixels only (no EXIF, GPS or
// maker data of the original is copied; the orientation is written as 1, the pixels being upright). The server takes at
// most 2 MB a file (evidence-frames.interceptor.ts) and re-encodes to 2048 px q85 anyway.
enum ProductCaptureUploadLimits {
  static let longEdge = 2048
  /// The qualities tried in order (§14.1: start at 0.85).
  static let qualities: [CGFloat] = [0.85, 0.78, 0.72, 0.64, 0.56, 0.48, 0.4]
  /// The first quality at or under this size is taken (§14.1: about 1-1.2 MB a photo).
  static let targetBytes = 1_200_000
  /// Hard cap, 2 MiB - 48 KiB (multipart overhead under the server's 2 MB file limit). When no quality reaches the target,
  /// the best quality under the cap is taken; when none is under the cap, the picture is scaled by `scaleStep` and tried again.
  static let maxBytes = 2 * 1024 * 1024 - 48 * 1024
  static let scaleStep = 0.85
  /// The scale loop stops once the long side would fall under this (an undecodable or absurd picture, never a still).
  static let minLongEdge = 256
}

/// The upload copy's JPEG and its size.
struct ProductCaptureUploadJpeg {
  let data: Data
  let width: Int, height: Int
}

/// The pure size rule: `encode(scale, quality)` gives the JPEG bytes at that scale of the fitted size and that quality
/// (nil: it did not encode). Per scale (1, 0.85, 0.85^2, ...), the qualities are tried in order: the first at or under
/// `target` is taken; else the first (best quality) at or under `cap`; else the next scale. Nil when nothing fits before
/// the long side drops under `minLongEdge`, or nothing encodes.
func productCaptureFitJpeg(longEdge: Int, qualities: [CGFloat] = ProductCaptureUploadLimits.qualities,
                           target: Int = ProductCaptureUploadLimits.targetBytes, cap: Int = ProductCaptureUploadLimits.maxBytes,
                           encode: (Double, CGFloat) -> Data?) -> (data: Data, scale: Double)? {
  var scale = 1.0
  while Double(longEdge) * scale >= Double(ProductCaptureUploadLimits.minLongEdge) || scale == 1 {
    var underCap: Data?
    for quality in qualities {
      guard let data = encode(scale, quality) else { return nil }
      if data.count <= target { return (data, scale) }
      if underCap == nil && data.count <= cap { underCap = data }
    }
    if let underCap { return (underCap, scale) }
    scale *= ProductCaptureUploadLimits.scaleStep
  }
  return nil
}

/// A baseline JPEG of `image` through ImageIO: only the pixels and the explicit properties (quality, orientation 1, not
/// progressive); nothing is copied from a source image.
func productCaptureBaselineJpeg(_ image: CGImage, quality: CGFloat) -> Data? {
  let data = NSMutableData()
  guard let destination = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil) else { return nil }
  let properties: [CFString: Any] = [
    kCGImageDestinationLossyCompressionQuality: quality,
    kCGImagePropertyOrientation: 1,
    kCGImagePropertyJFIFDictionary: [kCGImagePropertyJFIFIsProgressive: false],
  ]
  CGImageDestinationAddImage(destination, image, properties as CFDictionary)
  return CGImageDestinationFinalize(destination) ? data as Data : nil
}

/// The upload copy of a stored still: decoded, turned `turns` quarter turns, fitted inside `longEdge` (never enlarged) and
/// encoded by `productCaptureFitJpeg`. Nil when the JPEG does not decode or nothing fits.
func productCaptureUploadImage(jpeg: Data, turns: Int, context: CIContext,
                               longEdge: Int = ProductCaptureUploadLimits.longEdge) -> ProductCaptureUploadJpeg? {
  guard let image = CIImage(data: jpeg), let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
  let imageWidth = Int(image.extent.width.rounded()), imageHeight = Int(image.extent.height.rounded())
  guard imageWidth > 0, imageHeight > 0 else { return nil }
  let whole = ProductCapturePixelRect(x: 0, y: 0, width: imageWidth, height: imageHeight)
  let fitted = productCaptureAiOutputSize(crop: whole, turns: turns, longEdge: longEdge)
  guard fitted.width > 0, fitted.height > 0 else { return nil }
  let origin = image.transformed(by: CGAffineTransform(translationX: -image.extent.minX, y: -image.extent.minY))
  // One render per scale; every quality of that scale encodes the same pixels.
  var rendered: (scale: Double, image: CGImage, width: Int, height: Int)?
  func pixels(_ scale: Double) -> (image: CGImage, width: Int, height: Int)? {
    if let rendered, rendered.scale == scale { return (rendered.image, rendered.width, rendered.height) }
    let width = max(1, Int((Double(fitted.width) * scale).rounded())), height = max(1, Int((Double(fitted.height) * scale).rounded()))
    let picture = productCaptureUprightScaled(origin, turns: turns, width: width, height: height)
    guard let cg = context.createCGImage(picture, from: CGRect(x: 0, y: 0, width: width, height: height), format: .RGBA8, colorSpace: space)
    else { return nil }
    rendered = (scale, cg, width, height)
    return (cg, width, height)
  }
  guard let fit = productCaptureFitJpeg(longEdge: max(fitted.width, fitted.height), encode: { scale, quality in
    pixels(scale).flatMap { productCaptureBaselineJpeg($0.image, quality: quality) }
  }), let size = pixels(fit.scale) else { return nil }
  return ProductCaptureUploadJpeg(data: fit.data, width: size.width, height: size.height)
}
