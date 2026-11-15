import Foundation
// Host-test stub: the real store is not under test here.
enum RoomCropStore {
  static func supportDirectory() throws -> URL { FileManager.default.temporaryDirectory }
  static func removeOwner(base: URL, ownerKey: String) throws {}
  static func sweep(base: URL, keeping: [String: Set<String>], preserving: Set<String> = []) {}
  static func sweepTmp(base: URL) {}
  static func removeScan(base: URL, ownerKey: String, scanId: String) throws {}
}
