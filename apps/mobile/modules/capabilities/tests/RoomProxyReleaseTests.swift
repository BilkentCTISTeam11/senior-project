import Foundation
import simd

// M9-7b P1, the RELEASE-off path: compiled WITHOUT -D DEBUG (target `proxyrel`), the shadow switch is off, the settings say so, and the pure pieces that build the raw-scan block
// leave it exactly the old one: the proxy attach returns the rows untouched, the byte budget sheds nothing and adds nothing. SYNTHETIC rows only.
// Build: see tests/run-host-tests.sh (`proxyrel`).

var failures = 0
func check(_ condition: Bool, _ message: String) { if !condition { failures += 1; print("FAIL: " + message) } }
func jsonData(_ value: Any) -> Data { try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]) }

@main
struct RoomProxyReleaseTests {
  static func main() {
    // The build really has no DEBUG: the GPU detector mode (DEBUG only) degrades to the Neural Engine mode.
    check(RoomDetectorMode(option: "gpu") == .ane, "this target is compiled without -D DEBUG")
    check(RoomProxy.shadowEnabled == false, "Release: the shadow switch is off")
    check(RoomProxy.settingsJSON["shadowEnabled"] as? Bool == false, "and settings.proxy would say so")
    let clusters = perfFuseGrown(target: 300, seed: 0xF1A7_0000 + 300)
    let plan = detectorMarkPlan(clusters, manual: perfManual, liveWalls: perfWalls, liveOpenings: perfOpenings, keyLimits: [:], c4: nil)
    let rows = detectorClusterRows(clusters, marked: plan.clusters, reasons: plan.reasons, ranked: detectorRankOrder(plan.clusters), c4: plan.c4)
    check(jsonData(proxyAttachRows(rows, proxy: [:])) == jsonData(rows), "no proxy rows: the cluster rows are bit-identical")
    let block: [String: Any] = ["clusters": rows, "stats": ["inferred": 5] as [String: Any], "settings": ["a": 1] as [String: Any], "detections": [[String: Any]](), "frames": [[String: Any]]()]
    guard let bounded = detectorBoundedJSON(block), let stats = bounded["stats"] as? [String: Any] else { check(false, "the block must bound"); exit(1) }
    check(stats["proxy"] == nil && stats["proxyDropped"] == nil && (bounded["settings"] as? [String: Any])?["proxy"] == nil && bounded["proxySnapshotMs"] == nil, "the bounded block has no proxy member")
    check(((bounded["clusters"] as? [[String: Any]]) ?? []).allSatisfy { $0["proxy"] == nil }, "and no row has a proxy")
    if failures > 0 { print("\(failures) FAILED"); exit(1) }
    print("PASS proxyrel")
  }
}
