import CoreVideo
import Foundation

// M9-1d B0: the only place a depth CVPixelBuffer is read. The copy is plain numbers (`RoomDepthMap`); the buffer never leaves this function.

extension RoomDepthMap {
  /// One row-wise memcpy of a depth (Float32 metres) and an optional confidence (UInt8) buffer, a few hundred KB at 256 x 192. The
  /// buffers are locked read-only for the copy only; nil on any unexpected format, size or stride.
  static func copy(depth: CVPixelBuffer, confidence: CVPixelBuffer?) -> RoomDepthMap? {
    let width = CVPixelBufferGetWidth(depth), height = CVPixelBufferGetHeight(depth)
    guard CVPixelBufferGetPixelFormatType(depth) == kCVPixelFormatType_DepthFloat32, width > 0, height > 0, width <= 4096, height <= 4096,
      CVPixelBufferLockBaseAddress(depth, .readOnly) == kCVReturnSuccess else { return nil }
    defer { CVPixelBufferUnlockBaseAddress(depth, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(depth) else { return nil }
    let stride = CVPixelBufferGetBytesPerRow(depth)
    guard stride >= width * MemoryLayout<Float>.size else { return nil }
    let values = [Float](unsafeUninitializedCapacity: width * height) { buffer, count in
      for row in 0..<height {
        memcpy(buffer.baseAddress! + row * width, base + row * stride, width * MemoryLayout<Float>.size)
      }
      count = width * height
    }
    var levels: [UInt8]?
    if let confidence, CVPixelBufferGetWidth(confidence) == width, CVPixelBufferGetHeight(confidence) == height,
      CVPixelBufferGetPixelFormatType(confidence) == kCVPixelFormatType_OneComponent8,
      CVPixelBufferLockBaseAddress(confidence, .readOnly) == kCVReturnSuccess {
      defer { CVPixelBufferUnlockBaseAddress(confidence, .readOnly) }
      if let cbase = CVPixelBufferGetBaseAddress(confidence), CVPixelBufferGetBytesPerRow(confidence) >= width {
        let cstride = CVPixelBufferGetBytesPerRow(confidence)
        levels = [UInt8](unsafeUninitializedCapacity: width * height) { buffer, count in
          for row in 0..<height { memcpy(buffer.baseAddress! + row * width, cbase + row * cstride, width) }
          count = width * height
        }
      }
    }
    return RoomDepthMap(width: width, height: height, depth: values, confidence: levels)
  }
}
