import CryptoKit
import Foundation

/// M9-1b3: reads ONE stored object crop for the upload (test accounts behind ROOM_DETECTOR). Read only: it never creates a
/// directory or touches the manifest, and it only resolves `<processedObjectId>/<n>.jpg` or `gen-<n>.jpg` inside the owner's own scan folder.
enum RoomCropReader {
  static let maxBytes = 204_800
  /// M9-1c2 generation views (`gen-<index>.jpg`, index 0-3) may be up to the server's 1 MB.
  static let maxGenBytes = 1_048_576
  private static let fileName = try! NSRegularExpression(pattern: "^[0-9A-Fa-f-]{36}/(?:[0-7]|gen-[0-3])\\.jpg$")

  static func read(base: URL, ownerKey: String, scanId: String, file: String) throws -> [String: Any] {
    guard RoomCropStore.validScanId(scanId),
      fileName.firstMatch(in: file, range: NSRange(file.startIndex..., in: file)) != nil
    else { throw RoomScanStoreError.notFound }
    let owner = try RoomCropStore.ownerFolderName(ownerKey)
    let scan = base.appendingPathComponent(RoomCropStore.rootName, isDirectory: true)
      .appendingPathComponent(owner, isDirectory: true).appendingPathComponent(scanId, isDirectory: true)
    let url = scan.appendingPathComponent(file)
    guard isCapturePathContained(url, in: scan), FileManager.default.fileExists(atPath: url.path) else { throw RoomScanStoreError.notFound }
    let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
    guard size > 0, size <= (file.contains("/gen-") ? maxGenBytes : maxBytes) else { throw RoomScanStoreError.notFound }
    let data = try Data(contentsOf: url)
    let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    return ["base64": data.base64EncodedString(), "sha256": digest, "bytes": data.count]
  }
}
