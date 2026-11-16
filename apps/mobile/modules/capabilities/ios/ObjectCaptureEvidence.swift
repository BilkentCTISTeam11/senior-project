import CoreGraphics
import Foundation
import ImageIO
import simd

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
  /// OC-11 rule 34(a) spike: the `Images/` file each slot was picked from (a JSON array of names, slot order), so a
  /// slot can be matched to its reconstruction sample. Not a frame: `objectCaptureEvidenceFiles` lists `.jpg` only.
  static let sourcesFile = "sources.json"
  /// OC-11 rule 34(a) spike: the camera pose of each slot (ObjectReconstruction.swift), written only when asked for.
  static let posesFile = "poses.json"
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
  var picked: [String] = []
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
      if (try? frame.write(to: temporary.appendingPathComponent(name), options: .atomic)) != nil {
        written += 1
        picked.append(url.lastPathComponent)
      }
    }
  }
  // Best effort: without it a slot simply has no pose later; the frames are unaffected.
  if written > 0, let names = try? JSONSerialization.data(withJSONObject: picked) {
    try? names.write(to: temporary.appendingPathComponent(ObjectCaptureEvidenceLimits.sourcesFile), options: .atomic)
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

// OC-11 rule 34(a) device spike: the camera pose of each kept evidence frame, as one JSON record per slot
// (docs/tasks/capture/OC-11-poses-spike.md). Geometry only: numbers, never image content. ImageIO and simd only (no
// RealityKit), so the host test runs it on macOS; ObjectReconstruction.swift feeds it from the PhotogrammetrySession.
// Kept in this file, not a new one, so a dev client builds without regenerating the Pods project.

/// The pixel size of an image as it is stored (before its EXIF orientation is applied) and that orientation (1...8).
struct ObjectCaptureImageGeometry: Equatable {
  let width: Int
  let height: Int
  let orientation: Int
}

func objectCaptureImageGeometry(_ url: URL) -> ObjectCaptureImageGeometry? {
  guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
    let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
    let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue,
    let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue, width > 0, height > 0 else { return nil }
  let orientation = (properties[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1
  return ObjectCaptureImageGeometry(width: width, height: height, orientation: (1...8).contains(orientation) ? orientation : 1)
}

/// Six significant digits: a millimetre at ten metres, and short JSON.
func objectCapturePoseNumber(_ value: Float) -> Double? {
  guard value.isFinite else { return nil }
  return Double(String(format: "%.6g", Double(value)))
}

private func objectCapturePoseNumbers(_ values: [Float]) -> [Double]? {
  let rounded = values.compactMap(objectCapturePoseNumber)
  return rounded.count == values.count ? rounded : nil
}

/// A pinhole matrix as [fx, fy, cx, cy] (simd is column-major: fx = c0.x, fy = c1.y, cx = c2.x, cy = c2.y).
func objectCaptureIntrinsics(_ k: simd_float3x3) -> [Double]? {
  objectCapturePoseNumbers([k.columns.0.x, k.columns.1.y, k.columns.2.x, k.columns.2.y])
}

/// A 4x4 transform as 16 numbers, column-major (the glTF order).
func objectCaptureMatrix(_ m: simd_float4x4) -> [Double]? {
  objectCapturePoseNumbers([m.columns.0, m.columns.1, m.columns.2, m.columns.3].flatMap { [$0.x, $0.y, $0.z, $0.w] })
}

/// One slot's record. `pose` is the reconstruction's estimate (PhotogrammetrySession.Pose: translation, and rotation as a
/// quaternion x, y, z, w); `capture*` are what ObjectCaptureSession stored in the image (ARKit's camera transform and the
/// capture's bounding box, iOS 18+). Every part may be absent; the record never carries pixels.
func objectCapturePoseRecord(frame: Int, source: String, image: ObjectCaptureImageGeometry?, evidence: ObjectCaptureImageGeometry?,
                             translation: SIMD3<Float>?, rotation: simd_quatf?,
                             intrinsics: simd_float3x3?, intrinsicsSource: String?,
                             captureTransform: simd_float4x4?, captureBoundingBox: simd_float4x4?) -> [String: Any] {
  var record: [String: Any] = ["frame": frame, "source": source]
  if let image { record["image"] = ["width": image.width, "height": image.height, "orientation": image.orientation] }
  if let evidence { record["evidenceFrame"] = ["width": evidence.width, "height": evidence.height] }
  if let translation, let rotation, let t = objectCapturePoseNumbers([translation.x, translation.y, translation.z]),
    let q = objectCapturePoseNumbers([rotation.imag.x, rotation.imag.y, rotation.imag.z, rotation.real]) {
    record["pose"] = ["translation": t, "rotation": q]
  }
  if let intrinsics, let intrinsicsSource, let k = objectCaptureIntrinsics(intrinsics) {
    record["intrinsics"] = k
    record["intrinsicsSource"] = intrinsicsSource
  }
  if let captureTransform, let m = objectCaptureMatrix(captureTransform) { record["captureTransform"] = m }
  if let captureBoundingBox, let m = objectCaptureMatrix(captureBoundingBox) { record["captureBoundingBox"] = m }
  return record
}

/// The names `selectObjectCaptureEvidence` recorded, slot order; empty when there are none.
func objectCaptureEvidenceSourceNames(folder: URL) -> [String] {
  let url = folder.appendingPathComponent(ObjectCaptureEvidenceLimits.folder, isDirectory: true)
    .appendingPathComponent(ObjectCaptureEvidenceLimits.sourcesFile)
  guard let data = try? Data(contentsOf: url), let names = (try? JSONSerialization.jsonObject(with: data)) as? [String] else { return [] }
  return names
}

/// The poses file of a capture as text, for the reconstruction result; nil when there is none.
func objectCaptureFramePosesText(folder: URL) -> String? {
  let url = folder.appendingPathComponent(ObjectCaptureEvidenceLimits.folder, isDirectory: true)
    .appendingPathComponent(ObjectCaptureEvidenceLimits.posesFile)
  guard let data = try? Data(contentsOf: url), data.count <= 64 * 1024 else { return nil }
  return String(data: data, encoding: .utf8)
}

/// Writes `Evidence/poses.json`: `{"schemaVersion":1,"posesStatus":…,"frames":[…]}`. Never throws.
func writeObjectCaptureFramePoses(folder: URL, status: String, frames: [[String: Any]]) {
  let url = folder.appendingPathComponent(ObjectCaptureEvidenceLimits.folder, isDirectory: true)
    .appendingPathComponent(ObjectCaptureEvidenceLimits.posesFile)
  let body: [String: Any] = ["schemaVersion": 1, "posesStatus": status, "frames": frames]
  guard JSONSerialization.isValidJSONObject(body), let data = try? JSONSerialization.data(withJSONObject: body) else { return }
  try? data.write(to: url, options: .atomic)
}
