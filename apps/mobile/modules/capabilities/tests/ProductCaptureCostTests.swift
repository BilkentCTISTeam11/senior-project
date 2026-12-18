import Foundation
import simd

// OC-12 P2 Code Review I4: the per-pass cost of `productCaptureSilhouettePoints` (the live box runs it on every measuring
// pass). `run-host-tests.sh productcaptureopt` builds this file with -O and sets KEYIF_HOST_OPTIMISED, as `depthopt`;
// without it (a -Onone build) only a loose limit holds. Synthetic data only; no files.

@main
struct ProductCaptureCostTests {
  static func main() {
    // A 512 x 512 mask over a 256 x 192 depth map (the device's), a chair-like silhouette: a wavy-edged upright blob (the
    // backrest and the seat) on four legs, so the edge count is that of a real product mask (about 2000 edge pixels).
    let mw = 512, mh = 512, dw = 256, dh = 192
    var mask = [UInt8](repeating: 0, count: mw * mh)
    for y in 0..<mh {
      for x in 0..<mw {
        let dx = Double(x - 256) / 170, dy = Double(y - 230) / 190
        let angle = atan2(dy, dx), radius = 1 + 0.06 * sin(7 * angle) + 0.03 * sin(19 * angle)
        let blob = dx * dx + dy * dy < radius * radius
        let leg = y >= 400 && y < 500 && [130, 200, 300, 370].contains { abs(x - $0) < 8 }
        if blob || leg { mask[y * mw + x] = 255 }
      }
    }
    // The product 1.5 m away at high confidence, the room behind it at 3 m.
    var depth = [Float](repeating: 3, count: dw * dh), confidence = [UInt8](repeating: 2, count: dw * dh)
    for v in 0..<dh {
      for u in 0..<dw where mask[min(mh - 1, v * mh / dh) * mw + min(mw - 1, u * mw / dw)] != 0 {
        depth[v * dw + u] = 1.5 + Float(u % 7) * 0.002; confidence[v * dw + u] = u % 11 == 0 ? 1 : 2
      }
    }
    let intrinsics = [200.0, 200, 128, 96], transform: [Double] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    let run = {
      productCaptureSilhouettePoints(depth: depth, confidence: confidence, width: dw, height: dh, intrinsics: intrinsics, transform: transform,
                                     mask: mask, maskWidth: mw, maskHeight: mh, label: 255)
    }
    let count = run().count
    var times: [Double] = []
    for _ in 0..<30 {
      let start = DispatchTime.now().uptimeNanoseconds
      let edges = run()
      times.append(Double(DispatchTime.now().uptimeNanoseconds - start) / 1e6)
      if edges.count != count { fatalError("FAIL: edge count changed \(edges.count) vs \(count)") }
    }
    times.sort()
    let optimised = ProcessInfo.processInfo.environment["KEYIF_HOST_OPTIMISED"] != nil, limit = optimised ? 10.0 : 100.0
    let p50 = times[times.count / 2], p95 = times[Int(Double(times.count - 1) * 0.95)]
    print("COST productCaptureSilhouettePoints (512x512 mask, 256x192 depth, \(count) edge points, \(optimised ? "-O" : "-Onone")): "
      + "p50=\(String(format: "%.2f", p50)) p95=\(String(format: "%.2f", p95)) max=\(String(format: "%.2f", times.last ?? -1)) ms (limit p50 \(limit); p50, as other work on the host lifts the tail)")
    if count < 1000 || count > 4000 { fatalError("FAIL: \(count) edge points, not a realistic product mask (1000-4000)") }
    if p50 >= limit { fatalError("FAIL: productCaptureSilhouettePoints p50 \(p50) ms, limit \(limit)") }
    print("ProductCaptureCostTests: OK")
  }
}
