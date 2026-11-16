import CoreGraphics
import Foundation
import ImageIO
import simd

// OC-06 06c-1 host test: frame selection and the encoder on real files (macOS ImageIO), outside the pod's source glob.
// Set KEYIF_EVIDENCE_KEEP=<dir> to keep one written frame there (the API's `processFrame` spec can be fed with it).

private func writeImage(_ url: URL, width: Int, height: Int, type: String, orientation: Int? = nil, displayP3: Bool = false,
                        pixel: (Int, Int) -> (UInt8, UInt8, UInt8)) {
  var bytes = [UInt8](repeating: 255, count: width * height * 4)
  for y in 0..<height { for x in 0..<width {
    let (r, g, b) = pixel(x, y), i = (y * width + x) * 4
    bytes[i + 1] = r; bytes[i + 2] = g; bytes[i + 3] = b
  } }
  let space = CGColorSpace(name: displayP3 ? CGColorSpace.displayP3 : CGColorSpace.sRGB)!
  let image = CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4, space: space,
    bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Big.rawValue),
    provider: CGDataProvider(data: Data(bytes) as CFData)!, decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
  let destination = CGImageDestinationCreateWithURL(url as CFURL, type as CFString, 1, nil)!
  var properties: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: 0.95]
  if let orientation { properties[kCGImagePropertyOrientation] = orientation }
  CGImageDestinationAddImage(destination, image, properties as CFDictionary)
  precondition(CGImageDestinationFinalize(destination))
}

private func noise(_ x: Int, _ y: Int) -> (UInt8, UInt8, UInt8) {
  let v = UInt8(truncatingIfNeeded: (x &* 73_856_093) ^ (y &* 19_349_663))
  return (v, v, v)
}

private func properties(_ url: URL) -> [CFString: Any] {
  let source = CGImageSourceCreateWithURL(url as CFURL, nil)!
  return CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as! [CFString: Any]
}

/// The JPEG's start-of-frame marker: 0xC0 is baseline, 0xC2 progressive.
private func startOfFrame(_ data: Data) -> UInt8? {
  var i = 2
  while i + 3 < data.count, data[i] == 0xFF {
    let marker = data[i + 1]
    if (0xC0...0xCF).contains(marker), marker != 0xC4, marker != 0xC8, marker != 0xCC { return marker }
    i += 2 + (Int(data[i + 2]) << 8 | Int(data[i + 3]))
  }
  return nil
}
/// ImageIO always writes a three-tag EXIF block (colour space and pixel size) and an empty IPTC block. Anything more
/// (orientation, GPS, device, dates, a TIFF block) would be metadata of the photo.
private func carriesPhotoMetadata(_ info: [CFString: Any]) -> Bool {
  let exif = (info[kCGImagePropertyExifDictionary] as? [CFString: Any] ?? [:]).keys
  let allowed: Set<String> = [kCGImagePropertyExifColorSpace as String, kCGImagePropertyExifPixelXDimension as String,
                              kCGImagePropertyExifPixelYDimension as String]
  let orientation = info[kCGImagePropertyOrientation] as? Int
  return !exif.allSatisfy { allowed.contains($0 as String) } || info[kCGImagePropertyGPSDictionary] != nil ||
    info[kCGImagePropertyTIFFDictionary] != nil || (orientation != nil && orientation != 1)
}

@main
struct ObjectCaptureEvidenceTests {
  static func main() throws {
    let fm = FileManager.default
    let root = fm.temporaryDirectory.appendingPathComponent("keyif-evidence-\(UUID().uuidString)", isDirectory: true)
    defer { try? fm.removeItem(at: root) }
    let images = root.appendingPathComponent("Images", isDirectory: true)
    try fm.createDirectory(at: images, withIntermediateDirectories: true)

    // 1. Nothing to select: no frames, no folder, no leftover.
    assert(selectObjectCaptureEvidence(images: images, folder: root) == 0)
    assert(!fm.fileExists(atPath: root.appendingPathComponent("Evidence").path))
    assert(!fm.fileExists(atPath: root.appendingPathComponent("Evidence.tmp").path))

    // 2. Thirty images: ten runs of three. In every run exactly one image is sharp (noise), the other two are flat.
    //    A file that is not an image is ignored; an unreadable one with an image extension is skipped when scored.
    for i in 0..<30 {
      let url = images.appendingPathComponent(String(format: "IMG_%02d.png", i))
      writeImage(url, width: 96, height: 64, type: "public.png") { x, y in i % 3 == 1 ? noise(x, y) : (UInt8(40 + i), 90, 120) }
      // Creation dates in capture order, whatever the speed of this loop.
      try fm.setAttributes([.creationDate: Date(timeIntervalSince1970: 1_700_000_000 + Double(i))], ofItemAtPath: url.path)
    }
    try Data("not an image".utf8).write(to: images.appendingPathComponent("notes.txt"))
    try Data("junk".utf8).write(to: images.appendingPathComponent("broken.heic"))
    let ordered = objectCaptureEvidenceSources(images).map(\.lastPathComponent)
    assert(ordered.count == 31 && ordered.first == "IMG_00.png" && ordered.last == "broken.heic", "the newest file is last: \(ordered)")
    assert(objectCaptureEvidenceScore(images.appendingPathComponent("broken.heic")) == nil)
    let flat = objectCaptureEvidenceScore(images.appendingPathComponent("IMG_00.png"))!
    let busy = objectCaptureEvidenceScore(images.appendingPathComponent("IMG_01.png"))!
    assert(busy > flat * 10 + 1, "noise scores far above a flat image: \(busy) against \(flat)")

    // A leftover Evidence.tmp of a killed selection is removed first.
    let leftover = root.appendingPathComponent("Evidence.tmp", isDirectory: true)
    try fm.createDirectory(at: leftover, withIntermediateDirectories: true)
    try Data("old".utf8).write(to: leftover.appendingPathComponent("07.jpg"))
    let written = selectObjectCaptureEvidence(images: images, folder: root)
    assert(written == 10, "ten runs, ten frames: \(written)")
    assert(!fm.fileExists(atPath: leftover.path))
    let files = objectCaptureEvidenceFiles(folder: root)
    assert(files.count == 10)
    let names = files.map { URL(string: $0["uri"] as! String)!.lastPathComponent }
    assert(names == (0..<10).map { String(format: "%02d.jpg", $0) }, "slots 00 to 09: \(names)")
    for file in files {
      let url = URL(string: file["uri"] as! String)!
      let data = try Data(contentsOf: url)
      assert(data.count == file["bytes"] as! Int && data.count <= ObjectCaptureEvidenceLimits.maxBytes)
      assert(data.prefix(3) == Data([0xFF, 0xD8, 0xFF]) && startOfFrame(data) == 0xC0, "a baseline JPEG")
      let info = properties(url)
      assert(info[kCGImagePropertyPixelWidth] as? Int == 96 && info[kCGImagePropertyPixelHeight] as? Int == 64, "never enlarged")
      assert(!carriesPhotoMetadata(info), "no orientation, GPS, device or date: \(info)")
      // Every pick is the sharp image of its run: a flat source would decode to one flat colour.
      let score = objectCaptureEvidenceScore(url)!
      assert(score > flat * 10 + 1, "\(url.lastPathComponent) is a sharp pick: \(score)")
    }
    // OC-11 rule 34(a): each slot names the Images/ file it came from, in slot order, beside (not among) the frames.
    let sources = objectCaptureEvidenceSourceNames(folder: root)
    assert(sources.count == 10 && Set(sources).count == 10, "one source per slot: \(sources)")
    assert(sources.allSatisfy { fm.fileExists(atPath: images.appendingPathComponent($0).path) }, "\(sources)")
    assert(sources == sources.sorted { a, b in
      objectCaptureEvidenceSources(images).firstIndex { $0.lastPathComponent == a }! < objectCaptureEvidenceSources(images).firstIndex { $0.lastPathComponent == b }!
    }, "capture order: \(sources)")
    let geometry = objectCaptureImageGeometry(root.appendingPathComponent("Evidence/00.jpg"))
    assert(geometry == ObjectCaptureImageGeometry(width: 96, height: 64, orientation: 1), "\(String(describing: geometry))")
    // A pose record: numbers only, rounded to six digits, column-major matrices, [fx, fy, cx, cy].
    let k = simd_float3x3(columns: (SIMD3(1234.56789, 0, 0), SIMD3(0, 1233.5, 0), SIMD3(960.25, 720.75, 1)))
    var m = matrix_identity_float4x4
    m.columns.3 = SIMD4(0.1, 0.2, 0.3, 1)
    let record = objectCapturePoseRecord(frame: 3, source: "IMG_03.png", image: ObjectCaptureImageGeometry(width: 1920, height: 1440, orientation: 6),
      evidence: geometry, translation: SIMD3(0.5, 1.25, -2), rotation: simd_quatf(ix: 0, iy: 0.70710677, iz: 0, r: 0.70710677),
      intrinsics: k, intrinsicsSource: "pose", captureTransform: m, captureBoundingBox: nil)
    assert(record["frame"] as? Int == 3 && record["source"] as? String == "IMG_03.png")
    assert((record["pose"] as? [String: [Double]])?["translation"] == [0.5, 1.25, -2])
    assert((record["pose"] as? [String: [Double]])?["rotation"] == [0, 0.707107, 0, 0.707107], "\(record)")
    assert(record["intrinsics"] as? [Double] == [1234.57, 1233.5, 960.25, 720.75] && record["intrinsicsSource"] as? String == "pose")
    assert((record["captureTransform"] as? [Double])?[12...14] == [0.1, 0.2, 0.3], "translation in the last column")
    assert(record["captureBoundingBox"] == nil)
    assert(objectCapturePoseRecord(frame: 0, source: "x", image: nil, evidence: nil, translation: SIMD3(.nan, 0, 0), rotation: simd_quatf(),
      intrinsics: nil, intrinsicsSource: nil, captureTransform: nil, captureBoundingBox: nil)["pose"] == nil, "a non-finite pose is left out")
    writeObjectCaptureFramePoses(folder: root, status: "OK", frames: [record])
    let posesText = objectCaptureFramePosesText(folder: root)!
    assert(posesText.hasPrefix("{") && posesText.contains("\"posesStatus\":\"OK\""), posesText)
    assert(objectCaptureEvidenceFiles(folder: root).count == 10, "the JSON files are not frames")
    // A second call never replaces an existing set.
    assert(selectObjectCaptureEvidence(images: images, folder: root) == 0)
    assert(objectCaptureEvidenceFiles(folder: root).count == 10)

    // 3. The encoder: a rotated, large, Display P3 photo comes out upright, at most 1600 px, in sRGB, untagged.
    let photo = root.appendingPathComponent("rotated.jpg")
    writeImage(photo, width: 2400, height: 1200, type: "public.jpeg", orientation: 6, displayP3: true) { x, _ in
      x < 1200 ? (255, 0, 0) : (0, 0, 255)   // left half red, right half blue, in sensor orientation
    }
    assert(properties(photo)[kCGImagePropertyOrientation] as? Int == 6)
    let encoded = objectCaptureEvidenceJPEG(photo, maxEdge: ObjectCaptureEvidenceLimits.maxEdge)!
    let out = root.appendingPathComponent("out.jpg")
    try encoded.write(to: out)
    let info = properties(out)
    assert(info[kCGImagePropertyPixelWidth] as? Int == 800 && info[kCGImagePropertyPixelHeight] as? Int == 1600, "upright and reduced: \(info)")
    assert(!carriesPhotoMetadata(info), "\(info)")
    assert(carriesPhotoMetadata(properties(photo)), "the source did carry an orientation")
    assert(startOfFrame(encoded) == 0xC0)
    let profile = info[kCGImagePropertyProfileName] as? String
    assert(profile == nil || profile!.contains("sRGB"), "sRGB, not Display P3: \(profile ?? "none")")
    // Orientation 6 = the sensor's left edge is the picture's top: red on top, blue below.
    let decoded = CGImageSourceCreateImageAtIndex(CGImageSourceCreateWithURL(out as CFURL, nil)!, 0, nil)!
    var pixels = [UInt8](repeating: 0, count: 800 * 1600 * 4)
    pixels.withUnsafeMutableBytes { buffer in
      let context = CGContext(data: buffer.baseAddress, width: 800, height: 1600, bitsPerComponent: 8, bytesPerRow: 800 * 4,
        space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)!
      context.draw(decoded, in: CGRect(x: 0, y: 0, width: 800, height: 1600))
    }
    func rgb(_ x: Int, _ y: Int) -> (Int, Int, Int) { let i = (y * 800 + x) * 4; return (Int(pixels[i + 1]), Int(pixels[i + 2]), Int(pixels[i + 3])) }
    let top = rgb(400, 200), bottom = rgb(400, 1400)
    assert(top.0 > 200 && top.2 < 60, "the top is red: \(top)")
    assert(bottom.2 > 200 && bottom.0 < 60, "the bottom is blue: \(bottom)")
    assert(objectCaptureEvidenceJPEG(root.appendingPathComponent("missing.heic"), maxEdge: 1600) == nil)
    assert(objectCaptureEvidenceJPEG(photo, maxEdge: ObjectCaptureEvidenceLimits.fallbackEdge).map { properties($0, root) } == 1280)

    if let keep = ProcessInfo.processInfo.environment["KEYIF_EVIDENCE_KEEP"], !keep.isEmpty {
      try fm.createDirectory(atPath: keep, withIntermediateDirectories: true)
      try encoded.write(to: URL(fileURLWithPath: keep).appendingPathComponent("evidence-frame.jpg"))
    }
    print("PASS: evidence selection (runs, sharp pick, slots, leftover, no replace), encoder (upright, 1600/1280 px, sRGB, baseline, no photo metadata)")
  }
}

/// The long side of an encoded frame.
private func properties(_ data: Data, _ root: URL) -> Int {
  let url = root.appendingPathComponent("probe-\(UUID().uuidString).jpg")
  try! data.write(to: url)
  let info = properties(url)
  return max(info[kCGImagePropertyPixelWidth] as! Int, info[kCGImagePropertyPixelHeight] as! Int)
}
