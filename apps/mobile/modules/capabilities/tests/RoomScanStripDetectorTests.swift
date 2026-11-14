// Standalone host-side check of RoomScanStore.stripScanDetector (M9-3c); outside the pod source glob, no XCTest target.
// Run: swiftc -parse-as-library -o /tmp/strip-test RoomScanStripDetectorTests.swift RoomCropStoreStub.swift ../ios/RoomScanStore.swift ../ios/CaptureUtilities.swift && /tmp/strip-test
import Foundation

@main
enum RoomScanStripDetectorTests {
  static func main() throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("strip-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let now = Int64(Date().timeIntervalSince1970 * 1000)
    let id = "\(now)-0198F1A2-3B4C-7D5E-8F60-123456789ABC"
    let url = folder.appendingPathComponent(id + ".json")
    let scan: [String: Any] = ["version": 2, "walls": [["a": 1]], "marks": [["key": "x"]], "detector": ["votes": [1, 2], "poses": [[0.1]]], "surfaceSuggestions": [["cls": "lamp"]], "objects": []]
    try JSONSerialization.data(withJSONObject: scan).write(to: url)
    try RoomScanStore.stripScanDetector(in: folder, id: id, now: now)
    let out = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
    precondition(out["detector"] == nil && out["surfaceSuggestions"] == nil)
    precondition((out["walls"] as? [Any])?.count == 1 && (out["marks"] as? [Any])?.count == 1 && out["version"] as? Int == 2)
    // A scan without detector data is not rewritten.
    let before = try Data(contentsOf: url)
    let changed = try RoomScanStore.stripDetectorFile(url)
    let after = try Data(contentsOf: url)
    precondition(changed == false && after == before)
    // A missing file is not an error; an invalid id is ignored.
    try RoomScanStore.stripScanDetector(in: folder, id: "\(now)-0198F1A2-3B4C-7D5E-8F60-123456789ABD", now: now)
    try RoomScanStore.stripScanDetector(in: folder, id: "../evil", now: now)
    // A corrupt file or a non-object root is removed (unusable, may hold anything).
    let corrupt = folder.appendingPathComponent("\(now + 1)-0198F1A2-3B4C-7D5E-8F60-123456789ABE.json")
    try Data("{not json".utf8).write(to: corrupt)
    try RoomScanStore.stripScanDetector(in: folder, id: "\(now + 1)-0198F1A2-3B4C-7D5E-8F60-123456789ABE", now: now)
    precondition(!FileManager.default.fileExists(atPath: corrupt.path))
    let array = folder.appendingPathComponent("\(now + 2)-0198F1A2-3B4C-7D5E-8F60-123456789ABF.json")
    try Data("[1,2]".utf8).write(to: array)
    try RoomScanStore.stripScanDetector(in: folder, id: "\(now + 2)-0198F1A2-3B4C-7D5E-8F60-123456789ABF", now: now)
    precondition(!FileManager.default.fileExists(atPath: array.path))
    print("strip detector host test OK")
  }
}
