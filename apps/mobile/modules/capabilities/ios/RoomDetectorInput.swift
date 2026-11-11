import Foundation
import CoreImage
import CoreML
import CoreVideo
import Accelerate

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
/// Owned by the serial detector queue. The converted score storage is reused across frames.
final class DetectorArrayDecoder {
  private var convertedScores: [Float] = []
  func decode(boxes: MLMultiArray, scores: MLMultiArray, classes: Int, image: CGRect) -> [DetectorBox] {
    guard boxes.shape.count == 3, scores.shape.count == 3, classes > 0,
      boxes.shape[0].intValue == 1, scores.shape[0].intValue == 1,
      boxes.shape[2].intValue == 4, scores.shape[2].intValue == classes,
      boxes.shape[1] == scores.shape[1] else { return [] }
    let anchors = boxes.shape[1].intValue
    guard anchors > 0 else { return [] }
    return detectorWithReader(boxes) { box in
      scores.withUnsafeBytes { bytes in
        let strides = scores.strides.map(\.intValue)
        guard strides.count == 3, strides[1] > 0, strides[2] > 0,
          let base = bytes.baseAddress else { return [] }
        let anchorStride = strides[1], classStride = strides[2]
        let span = (anchors - 1) * anchorStride + (classes - 1) * classStride + 1
        switch scores.dataType {
        case .float16:
          if convertedScores.count < span { convertedScores = [Float](repeating: 0, count: span) }
          return convertedScores.withUnsafeMutableBufferPointer { output in
            var source = vImage_Buffer(data: UnsafeMutableRawPointer(mutating: base), height: 1,
              width: vImagePixelCount(span), rowBytes: span * MemoryLayout<UInt16>.stride)
            var destination = vImage_Buffer(data: output.baseAddress!, height: 1,
              width: vImagePixelCount(span), rowBytes: span * MemoryLayout<Float>.stride)
            guard vImageConvert_Planar16FtoPlanarF(&source, &destination, vImage_Flags(kvImageNoFlags)) == kvImageNoError else { return [] }
            return decodeScores(output.baseAddress!, anchors: anchors, classes: classes,
              anchorStride: anchorStride, classStride: classStride, image: image, box: box)
          }
        case .float32:
          return decodeScores(base.assumingMemoryBound(to: Float.self), anchors: anchors, classes: classes,
            anchorStride: anchorStride, classStride: classStride, image: image, box: box)
        default: return []
        }
      }
    }
  }
  private func decodeScores(_ scores: UnsafePointer<Float>, anchors: Int, classes: Int,
                            anchorStride: Int, classStride: Int, image: CGRect,
                            box: (Int, Int) -> Float) -> [DetectorBox] {
    if classStride == 1 && anchorStride == classes {
      // Any NaN/Inf (or finite overflow) makes the sum nonfinite. Preserve the scalar
      // decoder's ignore-nonfinite semantics rather than relying on vDSP's NaN ordering.
      var sum: Float = 0
      vDSP_sve(scores, 1, &sum, vDSP_Length(anchors * classes))
      if sum.isFinite {
        return detectorDecodeBest(anchors: anchors, image: image, box: box, best: { a in
          var value: Float = 0
          var index: vDSP_Length = 0
          vDSP_maxvi(scores + a * classes, 1, &value, &index, vDSP_Length(classes))
          return (Int(index), value)
        }, second: { a, top in detectorSecondBest(classes: classes, excluding: top) { scores[a * classes + $0] } })
      }
    }
    return detectorDecode(anchors: anchors, classes: classes, image: image, box: box,
      score: { a, c in scores[a * anchorStride + c * classStride] })
  }
}
func detectorDecodeArrays(boxes: MLMultiArray, scores: MLMultiArray, classes: Int, image: CGRect,
                          decoder: DetectorArrayDecoder = DetectorArrayDecoder()) -> [DetectorBox] {
  decoder.decode(boxes: boxes, scores: scores, classes: classes, image: image)
}
