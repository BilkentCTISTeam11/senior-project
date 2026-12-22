import Foundation
import simd

// OC-12 P2.1 (docs/tasks/capture/OC-12-device-test-5-design.md §12, §2.6): the live box replayed on recorded captures.
// Reads finished capture folders BY PATH from the environment; the capture data is never committed. Skipped (and passes)
// when the variable is unset. Built by tests/run-host-tests.sh productcapture (after ProductCaptureMathTests) and `productreplay` (alone).
//
//   KEYIF_PRODUCT_REPLAY="t4=/path/to/<captureId>:t5=/path/to/<captureId>"   (a bare path is named by its folder)
//   KEYIF_PRODUCT_REPLAY_STILLS=3   how many stills from the first (default 1: the first still the live box sees)
//
// Each still: its depth (Float32 row-major), confidence (UInt8), mask (0/255 over the whole image) and depth intrinsics and
// transform from manifest.json (formats: ProductDepthCaptureStore.swift). The floor is the manifest box's `floorY`, the
// seed its centre (no typed size: the seed radius is `seedRadius`), the viewer the still's camera; as the live box
// (ProductDepthCapture.swift `startVision`): points of the mask at confidence 2, `productCaptureNearSeed`, then
// `productCaptureMeasuredBox`, with (P2.1) and without the mask silhouette's edge points.

func replayFail(_ message: String) -> Never { fatalError("FAIL replay: \(message)") }

func replayCapture(name: String, folder: URL, stills: Int) {
  guard let data = try? Data(contentsOf: folder.appendingPathComponent("manifest.json")),
    let manifest = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
    let frames = manifest["frames"] as? [[String: Any]], let box = manifest["box"] as? [String: Any],
    let floorY = box["floorY"] as? Double, let centre = box["centre"] as? [Double], centre.count == 3 else { replayFail("\(name): manifest") }
  let seed = SIMD3(centre[0], centre[1], centre[2])
  for frame in frames.prefix(stills) {
    guard let index = frame["index"] as? Int, let depthJSON = frame["depth"] as? [String: Any], let mw = (frame["mask"] as? [String: Any])?["width"] as? Int,
      let mh = (frame["mask"] as? [String: Any])?["height"] as? Int, let dw = depthJSON["width"] as? Int, let dh = depthJSON["height"] as? Int,
      let intrinsics = depthJSON["intrinsics"] as? [Double], let transform = depthJSON["transform"] as? [Double],
      let depthFile = depthJSON["file"] as? String, let confFile = (frame["confidence"] as? [String: Any])?["file"] as? String,
      let maskFile = (frame["mask"] as? [String: Any])?["file"] as? String else { print("replay \(name) still ?: no depth/conf/mask, skipped"); continue }
    guard let depthData = try? Data(contentsOf: folder.appendingPathComponent(depthFile)), depthData.count == dw * dh * 4,
      let conf = try? [UInt8](Data(contentsOf: folder.appendingPathComponent(confFile))), conf.count == dw * dh,
      let mask = try? [UInt8](Data(contentsOf: folder.appendingPathComponent(maskFile))), mask.count == mw * mh else { replayFail("\(name) still \(index): files") }
    let depth = depthData.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
    let viewer = SIMD3(transform[12], transform[13], transform[14])
    // As productCaptureInstancePoints: the mask scaled over the depth map.
    let points = productCapturePoints(depth: depth, confidence: conf, width: dw, height: dh, intrinsics: intrinsics, transform: transform) { u, v in
      mask[min(mh - 1, (v * mh) / dh) * mw + min(mw - 1, (u * mw) / dw)] != 0
    }
    let kept = productCaptureNearSeed(points, seed: seed, floorY: floorY, declared: nil)
    let report = { (label: String, m: (box: ProductCaptureBox, lines: ProductCaptureBandHeights)?) in
      guard let m else { print("replay \(name) still \(index) \(label): no box"); return }
      let s = m.box.size
      print(String(format: "replay %@ still %d %@: width %.3f depth %.3f height %.3f (larger %.3f smaller %.3f) lines w %.2f d %.2f",
                   name, index, label, s.width, s.depth, s.height, max(s.width, s.depth), min(s.width, s.depth),
                   m.lines.width - floorY, m.lines.depth - floorY))
    }
    report("points", productCaptureMeasuredBox(points: kept.points, floorY: floorY, viewer: viewer, previousYaw: nil))
    let edges = productCaptureSilhouettePoints(depth: depth, confidence: conf, width: dw, height: dh, intrinsics: intrinsics, transform: transform,
                                               mask: mask, maskWidth: mw, maskHeight: mh, label: 255)
    let nearEdges = productCaptureNearSeedEdges(edges, centre: kept.centre, radius: kept.radius, floorY: floorY)
    print("replay \(name) still \(index): \(kept.points.count) points, \(edges.count) edge points (\(nearEdges.count) near)")
    report("silhouette", productCaptureMeasuredBox(points: kept.points, edges: nearEdges, floorY: floorY, viewer: viewer, previousYaw: nil))
  }
}

@main
struct ProductCaptureReplayTests {
  static func main() {
let replaySpec = ProcessInfo.processInfo.environment["KEYIF_PRODUCT_REPLAY"] ?? ""
if replaySpec.isEmpty {
  print("ProductCaptureReplayTests: skipped (KEYIF_PRODUCT_REPLAY unset)")
} else {
  let stills = Int(ProcessInfo.processInfo.environment["KEYIF_PRODUCT_REPLAY_STILLS"] ?? "") ?? 1
  for entry in replaySpec.split(separator: ":") {
    let parts = entry.split(separator: "=", maxSplits: 1).map(String.init)
    let path = parts.count == 2 ? parts[1] : parts[0]
    let url = URL(fileURLWithPath: path, isDirectory: true)
    replayCapture(name: parts.count == 2 ? parts[0] : url.lastPathComponent, folder: url, stills: stills)
  }
  print("ProductCaptureReplayTests: OK")
}
  }
}
