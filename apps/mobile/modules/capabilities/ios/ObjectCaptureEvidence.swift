import CoreGraphics
import Foundation
import ImageIO

// OC-06 06c-1: up to ten small reference frames ("evidence") picked from a capture's `Images/` before reconstruction.
// ImageIO and CoreGraphics only (no UIKit, no RealityKit), so the host test runs it on macOS. The pure parts (runs,
// candidates, sharpness, target size, order) are in CaptureUtilities.swift; the encoder is M9's `roomCropJPEG`.
enum ObjectCaptureEvidenceLimits {
  static let runs = 10
  static let candidatesPerRun = 8
  static let scoreEdge = 320
  static let maxEdge = 1600
  static let fallbackEdge = 1280
  static let quality: CGFloat = 0.9
  /// The server's limit for one frame (EVIDENCE_MAX_FRAME_BYTES).
  static let maxBytes = 2 * 1024 * 1024
  static let extensions: Set<String> = ["heic", "heif", "jpg", "jpeg", "png"]
  static let folder = "Evidence"
  static let temporaryFolder = "Evidence.tmp"
}

/// Who asked for frames: the consenting user, the consent's version and the moment that grant was given (a grant that
/// was withdrawn and given again is a different grant). All strings, as they are written to `meta.json`.
struct ObjectCaptureEvidenceRequest {
  let userId: String
  let consentVersion: String
  let grantedAt: String
}

/// The capture's image files in capture order.
func objectCaptureEvidenceSources(_ images: URL) -> [URL] {
  let keys: [URLResourceKey] = [.isRegularFileKey, .creationDateKey]
  guard let entries = try? FileManager.default.contentsOfDirectory(at: images, includingPropertiesForKeys: keys,
    options: .skipsHiddenFiles) else { return [] }
  var dates: [String: Date?] = [:]
  for url in entries where ObjectCaptureEvidenceLimits.extensions.contains(url.pathExtension.lowercased()) {
    guard let values = try? url.resourceValues(forKeys: Set(keys)), values.isRegularFile == true else { continue }
    dates[url.lastPathComponent] = values.creationDate
  }
  let names = Array(dates.keys)
  return orderCaptureImages(names: names, dates: names.map { dates[$0] ?? nil }).map { images.appendingPathComponent($0) }
}

/// Sharpness of one image: the Laplacian variance of a grey copy of at most 320 px. Nil when the file cannot be read.
func objectCaptureEvidenceScore(_ url: URL) -> Double? {
  guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
    let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceThumbnailMaxPixelSize: ObjectCaptureEvidenceLimits.scoreEdge,
      kCGImageSourceCreateThumbnailWithTransform: false,
    ] as CFDictionary) else { return nil }
  let width = thumbnail.width, height = thumbnail.height
  guard width >= 3, height >= 3 else { return nil }
  var grey = [UInt8](repeating: 0, count: width * height)
  let drawn = grey.withUnsafeMutableBytes { buffer -> Bool in
    guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
      space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
    context.draw(thumbnail, in: CGRect(x: 0, y: 0, width: width, height: height))
    return true
  }
  return drawn ? laplacianVariance(grey, width: width, height: height) : nil
}

/// One frame as the server takes it: upright (the orientation applied to the pixels), at most `maxEdge` on its long side,
/// converted to sRGB, a baseline JPEG without metadata.
func objectCaptureEvidenceJPEG(_ url: URL, maxEdge: Int, quality: CGFloat = ObjectCaptureEvidenceLimits.quality) -> Data? {
  guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
    let upright = CGImageSourceCreateThumbnailAtIndex(source, 0, [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceThumbnailMaxPixelSize: maxEdge,
      kCGImageSourceCreateThumbnailWithTransform: true,
    ] as CFDictionary),
    let size = evidenceTargetSize(width: upright.width, height: upright.height, maxEdge: maxEdge),
    let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
  // The layout `roomCropJPEG` reads: 8-bit X,R,G,B. Drawing a Display P3 image into this context converts it to sRGB.
  var argb = [UInt8](repeating: 0, count: size.width * size.height * 4)
  let drawn = argb.withUnsafeMutableBytes { buffer -> Bool in
    guard let context = CGContext(data: buffer.baseAddress, width: size.width, height: size.height, bitsPerComponent: 8,
      bytesPerRow: size.width * 4, space: space,
      bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Big.rawValue) else { return false }
    context.interpolationQuality = .high
    context.draw(upright, in: CGRect(x: 0, y: 0, width: size.width, height: size.height))
    return true
  }
  return drawn ? roomCropJPEG(argb, width: size.width, height: size.height, quality: quality) : nil
}

/// Selects the frames of a capture into `<folder>/Evidence/00.jpg` and up. Returns the number written. Never throws: on any
/// error there are zero frames and no `Evidence` folder, and the scan goes on without them. A leftover `Evidence.tmp` is
/// removed first; the folder appears only complete (written as `Evidence.tmp`, then renamed).
@discardableResult
func selectObjectCaptureEvidence(images: URL, folder: URL) -> Int {
  let fm = FileManager.default
  let temporary = folder.appendingPathComponent(ObjectCaptureEvidenceLimits.temporaryFolder, isDirectory: true)
  let final = folder.appendingPathComponent(ObjectCaptureEvidenceLimits.folder, isDirectory: true)
  try? fm.removeItem(at: temporary)
  guard !fm.fileExists(atPath: final.path) else { return 0 }
  let sources = objectCaptureEvidenceSources(images)
  guard !sources.isEmpty, (try? fm.createDirectory(at: temporary, withIntermediateDirectories: true)) != nil else { return 0 }
  var written = 0
  for run in evidenceRuns(count: sources.count, runs: ObjectCaptureEvidenceLimits.runs) {
    autoreleasepool {
      let candidates = evidenceCandidates(run: run, max: ObjectCaptureEvidenceLimits.candidatesPerRun)
      let scores = candidates.map { index in autoreleasepool { objectCaptureEvidenceScore(sources[index]) } }
      guard let pick = pickSharpest(scores) else { return }
      let url = sources[candidates[pick]]
      var data = objectCaptureEvidenceJPEG(url, maxEdge: ObjectCaptureEvidenceLimits.maxEdge)
      if let size = data?.count, size > ObjectCaptureEvidenceLimits.maxBytes {
        data = objectCaptureEvidenceJPEG(url, maxEdge: ObjectCaptureEvidenceLimits.fallbackEdge)
      }
      guard let frame = data, frame.count <= ObjectCaptureEvidenceLimits.maxBytes else { return }
      let name = String(format: "%02d.jpg", written)
      if (try? frame.write(to: temporary.appendingPathComponent(name), options: .atomic)) != nil { written += 1 }
    }
  }
  guard written > 0, (try? fm.moveItem(at: temporary, to: final)) != nil else {
    try? fm.removeItem(at: temporary)
    return 0
  }
  return written
}

/// The frames of a capture folder, in slot order: `uri` and `bytes` of each.
func objectCaptureEvidenceFiles(folder: URL) -> [[String: Any]] {
  let evidence = folder.appendingPathComponent(ObjectCaptureEvidenceLimits.folder, isDirectory: true)
  guard let entries = try? FileManager.default.contentsOfDirectory(at: evidence,
    includingPropertiesForKeys: [.isRegularFileKey, .fileSizeKey], options: .skipsHiddenFiles) else { return [] }
  return entries.filter { $0.pathExtension.lowercased() == "jpg" }
    .sorted { $0.lastPathComponent < $1.lastPathComponent }
    .compactMap { url -> [String: Any]? in
      guard let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]), values.isRegularFile == true,
        let bytes = values.fileSize, bytes > 0 else { return nil }
      return ["uri": url.absoluteString, "bytes": bytes]
    }
}
