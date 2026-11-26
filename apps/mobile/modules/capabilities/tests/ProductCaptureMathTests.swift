import Foundation
import simd

// OC-12 S4R-2: host checks of ProductCaptureMath.swift (and the manifest v2 records of ProductDepthCaptureStore.swift).
// Synthetic data only; no files. Built by tests/run-host-tests.sh productcapture together with CaptureUtilities.swift,
// HomeCaptureStore.swift (homeCaptureISO), RoomScanStore.swift, the store and the maths.

func check(_ condition: Bool, _ message: String, line: Int = #line) {
  if !condition { fatalError("FAIL line \(line): \(message)") }
}
func near(_ a: Double, _ b: Double, _ tolerance: Double = 1e-6) -> Bool { abs(a - b) <= tolerance }

/// A product's surface points: a box of `size` turned by `yaw` about its centre, standing on a floor at `floorY`, plus
/// floor points around it.
func boxPoints(centre: SIMD2<Double>, size: ProductCaptureSize, yaw: Double, floorY: Double) -> [SIMD3<Double>] {
  var out: [SIMD3<Double>] = []
  let n = 14
  for i in 0...n {
    for j in 0...n {
      let a = Double(i) / Double(n) - 0.5, b = Double(j) / Double(n) - 0.5
      // Local (x right, z front) on the four sides and the top; the turn by yaw as in the maths' convention.
      let locals: [(Double, Double, Double)] = [
        (a * size.width, floorY + (b + 0.5) * size.height, size.depth / 2), (a * size.width, floorY + (b + 0.5) * size.height, -size.depth / 2),
        (size.width / 2, floorY + (b + 0.5) * size.height, a * size.depth), (-size.width / 2, floorY + (b + 0.5) * size.height, a * size.depth),
        (a * size.width, floorY + size.height, b * size.depth),
      ]
      for (x, y, z) in locals {
        out.append(SIMD3(centre.x + x * cos(yaw) + z * sin(yaw), y, centre.y - x * sin(yaw) + z * cos(yaw)))
      }
    }
  }
  for i in 0..<200 { out.append(SIMD3(centre.x + Double(i % 20) * 0.1 - 1, floorY + 0.002, centre.y + Double(i / 20) * 0.1 - 1)) }
  return out
}

@main
struct ProductCaptureMathTests {
  static func main() {
// MARK: - Box

do {
  let size = ProductCaptureSize(width: 0.8, depth: 0.4, height: 0.9)
  let yaw = 30 * Double.pi / 180
  let points = boxPoints(centre: SIMD2(1, -2), size: size, yaw: yaw, floorY: -1.4)
  // The camera stands in front of the product (along its front axis).
  let viewer = SIMD3(1 + 2 * sin(yaw), -0.2, -2 + 2 * cos(yaw))
  guard let box = productCaptureBox(points: points, floorY: -1.4, viewer: viewer, previousYaw: nil) else { fatalError("FAIL: no box") }
  check(near(box.size.width, 0.8, 0.02) && near(box.size.depth, 0.4, 0.02) && near(box.size.height, 0.9, 0.02), "size \(box.size)")
  check(near(box.yaw, yaw, 1.5 * .pi / 180), "yaw \(box.yaw * 180 / .pi)")
  check(near(box.centre[0], 1, 0.01) && near(box.centre[2], -2, 0.01) && near(box.centre[1], -1.4 + 0.45, 0.01), "centre \(box.centre)")
  check(box.floorY == -1.4, "floor")

  // Seen from the product's right side first, the front is that side: width and depth swap and yaw turns by 90°.
  let side = SIMD3(1 + 2 * cos(yaw), -0.2, -2 - 2 * sin(yaw))
  guard let turned = productCaptureBox(points: points, floorY: -1.4, viewer: side, previousYaw: nil) else { fatalError("FAIL: no box") }
  check(near(productCaptureWrap(turned.yaw - yaw), .pi / 2, 1.5 * .pi / 180), "turned yaw \(turned.yaw * 180 / .pi)")
  check(near(turned.size.width, 0.4, 0.02) && near(turned.size.depth, 0.8, 0.02), "turned size \(turned.size)")

  // Re-found from the side with the previous yaw, the front stays.
  guard let kept = productCaptureBox(points: points, floorY: -1.4, viewer: side, previousYaw: box.yaw) else { fatalError("FAIL: no box") }
  check(near(kept.yaw, box.yaw, 1.5 * .pi / 180) && near(kept.size.width, 0.8, 0.02), "kept \(kept.yaw)")

  // Floor points alone, or too few points, make no box.
  check(productCaptureBox(points: points.filter { $0.y < -1.39 }, floorY: -1.4, viewer: viewer, previousYaw: nil) == nil, "floor only")
  check(productCaptureBox(points: Array(points.prefix(10)), floorY: -1.4, viewer: viewer, previousYaw: nil) == nil, "too few")

  // A declared box faces the viewer.
  guard let declared = productCaptureDeclaredBox(seed: SIMD3(0, -1, -2), floorY: -1.4, declared: size, viewer: SIMD3(0, 0, 0)) else {
    fatalError("FAIL: no declared box")
  }
  check(near(declared.yaw, 0) && near(declared.centre[1], -1.4 + 0.45), "declared \(declared)")
}

// MARK: - Pose, aim, rate

do {
  let box = ProductCaptureBox(centre: [0, 0.5, 0], size: ProductCaptureSize(width: 0.5, depth: 0.5, height: 1), yaw: .pi / 2, floorY: 0)
  // yaw 90°: the front looks along world +x, the product's right side along world -z.
  let front = productCapturePose(camera: SIMD3(2, 0.5, 0), box: box)!
  check(near(front.azimuth, 0) && near(front.elevation, 0) && near(front.distance, 2), "front \(front)")
  let right = productCapturePose(camera: SIMD3(0, 0.5, -2), box: box)!
  check(near(right.azimuth, 90), "right \(right)")
  let left = productCapturePose(camera: SIMD3(0, 0.5, 2), box: box)!
  check(near(left.azimuth, -90), "left \(left)")
  let back = productCapturePose(camera: SIMD3(-2, 0.5, 0), box: box)!
  check(near(abs(back.azimuth), 180), "back \(back)")
  let above = productCapturePose(camera: SIMD3(1, 1.5, 0), box: box)!
  check(near(above.elevation, 45) && near(above.distance, 2.squareRoot()), "above \(above)")
  check(productCapturePose(camera: SIMD3(0, 0.5, 0), box: box) == nil, "at the centre")

  let ahead = productCaptureAim(camera: SIMD3(0, 0, 0), forward: SIMD3(0, 0, -1), target: SIMD3(0, 0, -2))!
  check(near(ahead.pitch, 0) && near(ahead.yaw, 0), "ahead")
  let up = productCaptureAim(camera: SIMD3(0, 0, 0), forward: SIMD3(0, 0, -1), target: SIMD3(0, 2, -2))!
  check(near(up.pitch, 45) && near(up.yaw, 0), "up \(up)")
  let toRight = productCaptureAim(camera: SIMD3(0, 0, 0), forward: SIMD3(0, 0, -1), target: SIMD3(2, 0, -2))!
  check(near(toRight.yaw, 45), "right \(toRight)")

  let identity: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  let a = 10 * Double.pi / 180
  let turned: [Double] = [cos(a), 0, -sin(a), 0, 0, 1, 0, 0, sin(a), 0, cos(a), 0, 0.3, 0, 0, 1]
  check(near(productCaptureAngularRate(identity, turned, dt: 0.5)!, 20, 1e-6), "rate")
  check(productCaptureAngularRate(identity, turned, dt: 0) == nil, "dt 0")
  check(near(productCaptureAngularRate(identity, identity, dt: 0.1)!, 0), "still")

  // Projection: a point 2 m ahead lands on the principal point; one 1 m right on +fx/2.
  let k: [Double] = [1000, 1000, 960, 720]
  let centre = productCaptureProject(SIMD3(0, 0, -2), transform: identity, intrinsics: k)!
  check(near(centre.u, 960) && near(centre.v, 720), "project centre")
  let rightPoint = productCaptureProject(SIMD3(1, 1, -2), transform: identity, intrinsics: k)!
  check(near(rightPoint.u, 1460) && near(rightPoint.v, 220), "project right/up \(rightPoint)")
  check(productCaptureProject(SIMD3(0, 0, 2), transform: identity, intrinsics: k) == nil, "behind")
}

// MARK: - Depth points, masks, labels, sizes, grey

do {
  let identity: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  let depth: [Float] = [1, 1, 0.1, 5, 1, 1]
  let confidence: [UInt8] = [2, 1, 2, 2, 2, 2]
  let points = productCapturePoints(depth: depth, confidence: confidence, width: 3, height: 2, intrinsics: [2, 2, 1.5, 1],
                                    transform: identity) { u, _ in u != 2 }
  // Pixel 0 kept; 1 low confidence; 2 too near; 3 too far; 4 kept; 5 refused by `keep`.
  check(points.count == 2, "points \(points.count)")
  check(near(points[0].x, -0.5) && near(points[0].y, 0.25) && near(points[0].z, -1), "point 0 \(points[0])")
  check(productCapturePoints(depth: depth, confidence: [2], width: 3, height: 2, intrinsics: [2, 2, 1.5, 1], transform: identity) { _, _ in true }.isEmpty,
        "malformed confidence")

  var mask = [UInt8](repeating: 0, count: 10 * 10)
  for y in 2...6 { for x in 3...7 { mask[y * 10 + x] = 255 } }
  let placement = productCaptureMaskPlacement(mask, width: 10, height: 10)!
  check(near(placement.coverage, 0.25) && near(placement.margin, 0.2), "placement \(placement)")
  mask[0] = 255
  check(productCaptureMaskPlacement(mask, width: 10, height: 10)!.margin == 0, "touches the edge")
  check(productCaptureMaskPlacement([UInt8](repeating: 0, count: 4), width: 2, height: 2) == nil, "empty mask")

  var labels = [UInt8](repeating: 0, count: 8 * 4)
  for y in 0..<4 { for x in 4..<8 { labels[y * 8 + x] = 2 } }
  labels[0] = 1
  let reduced = productCaptureMask(labels: labels, width: 8, height: 4, label: 2, maxEdge: 4)!
  check(reduced.width == 4 && reduced.height == 2 && reduced.mask == [0, 0, 255, 255, 0, 0, 255, 255], "reduced \(reduced)")
  check(productCaptureMask(labels: labels, width: 8, height: 4, label: 0, maxEdge: 4) == nil, "label 0")
  check(productCaptureLabel(at: (5, 1), labels: labels, width: 8, height: 4, radius: 0) == 2, "label at")
  check(productCaptureLabel(at: (2.5, 1), labels: labels, width: 8, height: 4, radius: 2) == 2, "nearest label")
  check(productCaptureLabel(at: (2, 3), labels: labels, width: 8, height: 4, radius: 1) == 0, "no label near")
  check(productCaptureLabel(at: (-50, -50), labels: labels, width: 8, height: 4, radius: 2) == 0, "outside")

  let declared = ProductCaptureSize(width: 0.5, depth: 0.5, height: 0.8)
  let close = productCaptureDeclaredDifference(measured: ProductCaptureSize(width: 0.51, depth: 0.49, height: 0.8), declared: declared)
  check(!close.disagrees && near(close.width, 0.02), "2 % agrees")
  check(productCaptureDeclaredDifference(measured: ProductCaptureSize(width: 0.5, depth: 0.5, height: 0.83), declared: declared).disagrees, "3.75 % disagrees")

  let plane: [UInt8] = (0..<(8 * 6)).map { UInt8($0 % 8 * 30) }
  let grey = plane.withUnsafeBufferPointer { productCaptureGrey($0, width: 6, height: 6, bytesPerRow: 8, maxEdge: 3) }!
  check(grey.width == 3 && grey.height == 3 && grey.grey[0] == 0 && grey.grey[1] == 60, "grey \(grey)")
  check(plane.withUnsafeBufferPointer { productCaptureGrey($0, width: 9, height: 6, bytesPerRow: 8, maxEdge: 3) } == nil, "short rows")
}

// MARK: - Manifest v2 records (the readers' fixture shape)

do {
  let id = "0b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b"
  let options: [String: Any] = ["templateId": "cantilever_chair", "againstWall": false, "bottomVisible": true,
    "declared": ["width": 0.52, "depth": 0.58, "height": 0.82], "materialHints": ["seat": "black leather"], "declaredUnseen": ["back"]]
  guard var header = ProductCaptureHeader.fromOptions(options, captureId: id, createdAt: Date(timeIntervalSince1970: 0), deviceModel: "iPhone15,3") else {
    fatalError("FAIL: header")
  }
  check(header.declared == ProductCaptureSize(width: 0.52, depth: 0.58, height: 0.82), "declared")
  for bad: [String: Any] in [
    options.merging(["templateId": "sofa"]) { $1 }, options.merging(["declared": ["width": 0, "depth": 1, "height": 1]]) { $1 },
    options.merging(["declaredUnseen": ["back", "back"]]) { $1 }, options.merging(["materialHints": ["../seat": "oak"]]) { $1 },
    options.merging(["declared": "big"]) { $1 }, options.filter { $0.key != "againstWall" },
  ] {
    check(ProductCaptureHeader.fromOptions(bad, captureId: id, createdAt: Date(), deviceModel: "iPhone15,3") == nil, "bad options \(bad)")
  }
  check(ProductCaptureHeader.fromOptions(options.merging(["declared": NSNull()]) { $1 }, captureId: id, createdAt: Date(), deviceModel: "x")?.declared == nil,
        "null declared")
  header.notShot = ["closeup_foot"]
  let pose: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.1, -0.2, -0.4, 1]
  let frame = ProductCaptureFrameRecord(index: 0, segment: 0, role: "view", target: "front", part: nil, imageWidth: 4032, imageHeight: 3024,
    highResolution: true, depth: ProductCaptureDepthRecord(width: 256, height: 192, intrinsics: [212.9, 212.9, 127.6, 95.8], transform: pose,
    timestamp: 81234.5, hasConfidence: true), maskWidth: 512, maskHeight: 384, intrinsics: [3352.6, 3352.6, 2011.4, 1508.7], transform: pose,
    light: (940.5, 4810.2), exposure: (0.0166, -0.25), sharpness: 412.7, timestamp: 81234.52, auto: true)
  check(frame.isValid, "frame valid")
  let json = frame.json
  check((json["image"] as? [String: Any])?["source"] as? String == "high_resolution", "source")
  check((json["confidence"] as? [String: Any])?["file"] as? String == "000.conf" && (json["mask"] as? [String: Any])?["file"] as? String == "000.mask", "files")
  check((json["part"] is NSNull) && (json["depth"] as? [String: Any])?["timestamp"] as? Double == 81234.5, "part null, depth pose")
  let closeupAsView = ProductCaptureFrameRecord(index: 1, segment: 0, role: "view", target: "closeup_detail", part: "seat", imageWidth: 10,
    imageHeight: 10, highResolution: false, depth: nil, maskWidth: nil, maskHeight: nil, intrinsics: [1, 1, 0, 0], transform: pose, light: nil,
    exposure: nil, sharpness: 0, timestamp: 0, auto: false)
  check(!closeupAsView.isValid, "close-up target needs the close-up role")
  guard let manifest = productCaptureManifest(header, frames: [json]) else { fatalError("FAIL: manifest") }
  check(manifest["schemaVersion"] as? Int == 2 && (manifest["notShot"] as? [String]) == ["closeup_foot"] && manifest["box"] is NSNull, "manifest")
  check(productCaptureManifest(header, frames: []) == nil, "no frames")
  var wrongIndex = json; wrongIndex["index"] = 3
  check(productCaptureManifest(header, frames: [wrongIndex]) == nil, "index order")
  // A draft round-trips to its header, frames and session count; it never keeps the box.
  header.box = ProductCaptureBox(centre: [0, 0, 0], size: ProductCaptureSize(width: 1, depth: 1, height: 1), yaw: 0, floorY: 0)
  guard let draft = productCaptureDraft(header, frames: [json], segments: 2),
    let data = try? JSONSerialization.data(withJSONObject: draft),
    let reread = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
    let resumed = productCaptureResume(reread) else { fatalError("FAIL: draft round trip") }
  check(draft["box"] is NSNull && draft["status"] as? String == "draft", "draft shape")
  check(resumed.segments == 2 && resumed.frames.count == 1 && resumed.header.notShot == ["closeup_foot"], "resumed")
  check(resumed.header.captureId == id && resumed.header.templateId == "cantilever_chair" && resumed.header.box == nil, "resumed header")
  check(resumed.header.declared == ProductCaptureSize(width: 0.52, depth: 0.58, height: 0.82), "resumed declared")
  check(productCaptureDraft(header, frames: [], segments: 1) != nil, "an empty draft")
  check(productCaptureDraft(header, frames: [json], segments: 0) == nil, "no session")
  var wrongStatus = reread; wrongStatus["status"] = "finished"
  check(productCaptureResume(wrongStatus) == nil, "only drafts resume")
  var badShot = reread; badShot["notShot"] = ["rear"]
  check(productCaptureResume(badShot) == nil, "bad not-shot")
  var nullDeclared = reread; nullDeclared["declared"] = NSNull()
  check(productCaptureResume(nullDeclared)?.header.declared == nil, "null declared resumes")
  header.notShot = ["manual"]
  check(productCaptureManifest(header, frames: [json]) == nil, "manual is never not-shot")
}

// OC-12 S7b: the files the skeleton route takes, from a finished capture only.
do {
  for name in ["000.depth", "000.conf", "039.depth", "039.conf"] { check(isProductDepthUploadFile(name), "upload file \(name)") }
  for name in ["040.depth", "000.jpg", "000.mask", "a00.depth", "000.depth.bak", "00.depth", "../000.depth", "manifest.json", "world.map"] {
    check(!isProductDepthUploadFile(name), "not an upload file \(name)")
  }
  // The run's own TMPDIR (run-host-tests.sh is run with it inside the ignored ios/build-oc12): FileManager's
  // temporaryDirectory ignores TMPDIR on macOS and would write outside the checkout. Without TMPDIR the run FAILS (S7b
  // review: a skip printed OK and proved nothing); run-host-tests.sh always exports it.
  let tmp = ProcessInfo.processInfo.environment["TMPDIR"] ?? ""
  check(!tmp.isEmpty, "TMPDIR is required for the S7b store check (run it through run-host-tests.sh)")
  let root = URL(fileURLWithPath: tmp, isDirectory: true).appendingPathComponent("product-depth-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let store = ProductDepthCaptureStore(root: root)
  let owner = "vendor-user-1"
  let id = "0b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b"
  let folder = try store.create(owner, captureId: id)
  for name in ["000.jpg", "000.depth", "000.conf", "000.mask", "002.jpg", "002.depth", "draft.json", "world.map"] {
    try Data([1, 2, 3]).write(to: folder.appendingPathComponent(name))
  }
  // S7b review: a depth file that is a symbolic link to a file outside the capture is never listed, nor one inside
  // a subfolder, nor a name with a trailing newline.
  let outside = root.appendingPathComponent("outside.depth")
  try Data([9]).write(to: outside)
  try FileManager.default.createSymbolicLink(at: folder.appendingPathComponent("001.depth"), withDestinationURL: outside)
  try FileManager.default.createDirectory(at: folder.appendingPathComponent("003.depth"), withIntermediateDirectories: false)
  check(!isProductDepthUploadFile("000.depth\n"), "a trailing newline is not a file name")
  do { _ = try store.listFiles(owner, captureId: id); check(false, "listed while the host writes") }
  catch { check((error as? ProductDepthStoreError) == .busy, "busy while active: \(error)") }
  try ProductDepthCaptureStore.writeManifest(in: folder, ["schemaVersion": 2])
  store.release(folder, discard: false)
  let files = try store.listFiles(owner, captureId: id)
  check(files.map { $0["name"]! } == ["000.conf", "000.depth", "002.depth"], "listed \(files)")
  check(files.allSatisfy { $0["uri"]!.hasPrefix("file://") && $0["uri"]!.hasSuffix($0["name"]!) }, "file URIs \(files)")
  // A draft (no manifest yet) is not listed.
  let draftId = "1b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b"
  let draftFolder = try store.create(owner, captureId: draftId)
  try Data([1]).write(to: draftFolder.appendingPathComponent("000.depth"))
  store.release(draftFolder, discard: false)
  do { _ = try store.listFiles(owner, captureId: draftId); check(false, "a draft was listed") }
  catch { check((error as? ProductDepthStoreError) == .notFound, "draft: \(error)") }
  do { _ = try store.listFiles(owner, captureId: "../\(id)"); check(false, "a path was accepted") }
  catch { check((error as? ProductDepthStoreError) == .invalidArgument, "bad id: \(error)") }
  do { _ = try store.listFiles("other-owner", captureId: id); check(false, "another owner's capture was listed") }
  catch { check((error as? ProductDepthStoreError) == .notFound, "other owner: \(error)") }
} catch {
  check(false, "store test threw \(error)")
}

// OC-12 S7 (the one request): one more still appended to a FINISHED capture keeps every earlier frame, file and order.
do {
  let tmp = ProcessInfo.processInfo.environment["TMPDIR"] ?? ""
  check(!tmp.isEmpty, "TMPDIR is required for the append check (run it through run-host-tests.sh)")
  let root = URL(fileURLWithPath: tmp, isDirectory: true).appendingPathComponent("product-append-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let store = ProductDepthCaptureStore(root: root)
  let owner = "vendor-user-1", id = "2b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b"
  let options: [String: Any] = ["templateId": "box_cabinet", "againstWall": false, "bottomVisible": false, "declared": NSNull(), "materialHints": [String: String](), "declaredUnseen": [String]()]
  guard let header = ProductCaptureHeader.fromOptions(options, captureId: id, createdAt: Date(timeIntervalSince1970: 0), deviceModel: "iPhone15,3") else { fatalError("FAIL: append header") }
  let pose: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  func record(_ index: Int, _ segment: Int, _ target: String) -> [String: Any] {
    ProductCaptureFrameRecord(index: index, segment: segment, role: "view", target: target, part: nil, imageWidth: 8, imageHeight: 6, highResolution: true,
      depth: ProductCaptureDepthRecord(width: 2, height: 2, intrinsics: [1, 1, 1, 1], transform: pose, timestamp: Double(index), hasConfidence: false),
      maskWidth: nil, maskHeight: nil, intrinsics: [1, 1, 1, 1], transform: pose, light: nil, exposure: nil, sharpness: 1, timestamp: Double(index), auto: true).json
  }
  // The first session: two frames, finished (manifest written, the world map kept, the draft removed).
  let folder = try store.create(owner, captureId: id)
  try ProductDepthCaptureStore.writeFrame(in: folder, index: 0, jpeg: Data([1]), depth: [1, 1, 1, 1], confidence: nil, mask: nil)
  try ProductDepthCaptureStore.writeFrame(in: folder, index: 1, jpeg: Data([2]), depth: [2, 2, 2, 2], confidence: nil, mask: nil)
  try ProductDepthCaptureStore.writeWorldMap(in: folder, Data([7, 7]))
  guard let first = productCaptureManifest(header, frames: [record(0, 0, "front"), record(1, 0, "side")]) else { fatalError("FAIL: append manifest") }
  try ProductDepthCaptureStore.writeManifest(in: folder, first)
  ProductDepthCaptureStore.removeDraft(in: folder)
  store.release(folder, discard: false)
  check(ProductDepthCaptureStore.readWorldMap(in: folder) == Data([7, 7]), "the world map is kept at the finish")
  let before = try ["000.jpg", "000.depth", "001.jpg", "001.depth", "manifest.json"].map { try Data(contentsOf: folder.appendingPathComponent($0)) }
  // A finished capture does not reopen without prepareAppend.
  do { _ = try store.reopen(owner, captureId: id); check(false, "a finished capture reopened") }
  catch { check((error as? ProductDepthStoreError) == .notFound, "reopen of a finished capture: \(error)") }
  let draft = try store.prepareAppend(owner, captureId: id)
  check(draft["status"] as? String == "draft" && draft["append"] as? Bool == true && draft["segments"] as? Int == 1, "append draft \(draft["segments"] ?? "nil")")
  check((draft["frames"] as? [[String: Any]])?.map { $0["index"] as? Int } == [0, 1], "the draft keeps the frames in order")
  let after = try ["000.jpg", "000.depth", "001.jpg", "001.depth", "manifest.json"].map { try Data(contentsOf: folder.appendingPathComponent($0)) }
  check(before == after, "preparing an append changes no earlier file")
  check(try store.list(owner).first?["status"] as? String == "finished", "still listed as finished while the append is prepared")
  // The second session (what the host does on resume): reopen, one more still, the manifest rewritten with all frames.
  let reopened = try store.reopen(owner, captureId: id)
  guard let resumed = productCaptureResume(reopened.draft) else { fatalError("FAIL: append resume") }
  check(resumed.frames.count == 2 && resumed.segments == 1, "resumed with 2 frames in session 1")
  do { _ = try store.prepareAppend(owner, captureId: id); check(false, "prepared while a host writes") }
  catch { check((error as? ProductDepthStoreError) == .busy, "busy while active: \(error)") }
  try ProductDepthCaptureStore.writeFrame(in: reopened.folder, index: 2, jpeg: Data([3]), depth: [3, 3, 3, 3], confidence: nil, mask: nil)
  guard let second = productCaptureManifest(header, frames: resumed.frames + [record(2, resumed.segments, "manual")]) else { fatalError("FAIL: second manifest") }
  try ProductDepthCaptureStore.writeManifest(in: reopened.folder, second)
  ProductDepthCaptureStore.removeDraft(in: reopened.folder)
  store.release(reopened.folder, discard: false)
  guard let text = try? store.readManifest(owner, captureId: id), let reread = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any],
    let frames = reread["frames"] as? [[String: Any]] else { fatalError("FAIL: reread") }
  check(frames.map { $0["index"] as? Int } == [0, 1, 2] && frames.map { $0["segment"] as? Int } == [0, 0, 1], "3 frames in order, the new one in session 1")
  check(try ["000.jpg", "000.depth", "001.jpg", "001.depth"].map { try Data(contentsOf: folder.appendingPathComponent($0)) } == Array(before.prefix(4)), "earlier files untouched")
  check(try store.listFiles(owner, captureId: id).map { $0["name"]! } == ["000.depth", "001.depth", "002.depth"], "the new depth is listed")
  // No world map (a capture finished before this change): no append.
  let old = "3b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b"
  let oldFolder = try store.create(owner, captureId: old)
  try ProductDepthCaptureStore.writeManifest(in: oldFolder, first.merging(["captureId": old]) { $1 })
  store.release(oldFolder, discard: false)
  do { _ = try store.prepareAppend(owner, captureId: old); check(false, "appended without a world map") }
  catch { check((error as? ProductDepthStoreError) == .notFound, "no world map: \(error)") }
} catch {
  check(false, "append test threw \(error)")
}

print("ProductCaptureMathTests: OK")
  }
}
