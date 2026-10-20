#if DEBUG
import Foundation
import CoreImage
import CoreML
import CoreVideo

/// Transient derived input only; neither this pool nor CI images cross a serialization boundary.
final class DetectorRenderer {
  private let context = CIContext(options: [.workingColorSpace: NSNull(), .outputColorSpace: NSNull(), .cacheIntermediates: false])
  private var pool: CVPixelBufferPool?
  init() {
    CVPixelBufferPoolCreate(nil, [kCVPixelBufferPoolMinimumBufferCountKey: 2] as CFDictionary,
      [kCVPixelBufferWidthKey: 640, kCVPixelBufferHeightKey: 640,
       kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
       kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &pool)
  }
  func render(_ source: CVPixelBuffer, geometry: DetectorGeometry) -> CVPixelBuffer? {
    guard let pool else { return nil }
    var output: CVPixelBuffer?
    guard CVPixelBufferPoolCreatePixelBufferWithAuxAttributes(nil, pool,
      [kCVPixelBufferPoolAllocationThresholdKey: 2] as CFDictionary, &output) == kCVReturnSuccess, let output else { return nil }
    let bounds = CGRect(x: 0, y: 0, width: 640, height: 640)
    let background = CIImage(color: CIColor(red: 114.0 / 255, green: 114.0 / 255, blue: 114.0 / 255, alpha: 1)).cropped(to: bounds)
    let input = CIImage(cvPixelBuffer: source).transformed(by: geometry.ciTransform)
    context.render(input.composited(over: background).cropped(to: bounds), to: output, bounds: bounds, colorSpace: nil)
    return output
  }
}
/// Nil is the MODEL_CONTRACT refusal; shared by the runtime and real-model host smoke test.
func detectorModelLabels(_ description: MLModelDescription) -> [String]? {
  let meta = description.metadata[.creatorDefinedKey] as? [String: String] ?? [:]
  let labels = meta["labels"].flatMap { $0.data(using: .utf8) }
    .flatMap { try? JSONDecoder().decode([String].self, from: $0) } ?? []
  let image = description.inputDescriptionsByName["image"]?.imageConstraint
  let boxes = description.outputDescriptionsByName["boxes"]?.multiArrayConstraint?.shape.map(\.intValue) ?? []
  let scores = description.outputDescriptionsByName["scores"]?.multiArrayConstraint?.shape.map(\.intValue) ?? []
  return detectorContract(labels: labels, inputSize: meta["input_size"], letterbox: meta["letterbox"],
    image: image.map { [$0.pixelsWide, $0.pixelsHigh] } ?? [], boxes: boxes, scores: scores) ? labels : nil
}
/// Materialize/access each tensor only within its Core ML buffer lifetime. Hoist the
/// type/strides/base pointer once, outside the anchor/class loops (including IOSurface-backed arrays).
private func detectorWithReader<R>(_ array: MLMultiArray, _ body: ((Int, Int) -> Float) -> R) -> R {
  return array.withUnsafeBytes { bytes in
    let dataType = array.dataType
    let strides = array.strides.map(\.intValue)
    guard strides.count == 3, let base = bytes.baseAddress else { return body { _, _ in .nan } }
    let anchorStride = strides[1], classStride = strides[2]
    switch dataType {
    case .float16:
      let pointer = base.assumingMemoryBound(to: UInt16.self)
      return body { a, c in Float(Float16(bitPattern: pointer[a * anchorStride + c * classStride])) }
    case .float32:
      let pointer = base.assumingMemoryBound(to: Float.self)
      return body { a, c in pointer[a * anchorStride + c * classStride] }
    default: return body { _, _ in .nan }
    }
  }
}
func detectorDecodeArrays(boxes: MLMultiArray, scores: MLMultiArray, classes: Int, image: CGRect) -> [DetectorBox] {
  let anchors = boxes.shape[1].intValue
  return detectorWithReader(boxes) { box in
    detectorWithReader(scores) { score in
      detectorDecode(anchors: anchors, classes: classes, image: image, box: box, score: score)
    }
  }
}
#endif
