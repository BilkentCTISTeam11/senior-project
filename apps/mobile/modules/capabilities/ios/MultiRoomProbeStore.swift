#if DEBUG
import Foundation

/// Dev-only storage for P3-1 run files, separate from RoomScanStore and its consent/retention.
/// Application Support/dev-multiroom/, excluded from backup, complete file protection, atomic writes.
/// Geometry JSON and numeric metrics only. Nothing is uploaded; export is the owner's Share tap.
enum MultiRoomProbeStore {
  private static let lock = NSLock()
  /// The run currently being written; listed as "running" and never deleted.
  private static var activeName: String?

  static func root(create: Bool = false) throws -> URL {
    let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                             appropriateFor: nil, create: create)
    let root = support.appendingPathComponent("dev-multiroom", isDirectory: true)
    guard isCapturePathContained(root, in: support) else { throw CaptureFileError.notFound }
    if create { try prepare(root) }
    return root
  }

  static func prepare(_ folder: URL) throws {
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.complete])
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    var mutable = folder
    try mutable.setResourceValues(values)
  }

  static func setActive(_ name: String?) {
    lock.lock(); defer { lock.unlock() }
    activeName = name
  }

  /// Atomic replace: a crash leaves either the previous complete document or the new one.
  static func write(_ json: [String: Any], name: String, in folder: URL) throws -> URL {
    guard isMultiRoomRunFileName(name) else { throw CaptureFileError.invalidMeta }
    let url = folder.appendingPathComponent(name)
    guard isCapturePathContained(url, in: folder) else { throw CaptureFileError.notFound }
    let data = try JSONSerialization.data(withJSONObject: json, options: [.sortedKeys])
    lock.lock(); defer { lock.unlock() }
    try data.write(to: url, options: [.atomic, .completeFileProtection])
    return url
  }

  static func list(in folder: URL) -> [[String: Any]] {
    lock.lock(); let active = activeName; lock.unlock()
    guard let urls = try? FileManager.default.contentsOfDirectory(at: folder,
      includingPropertiesForKeys: [.isRegularFileKey, .fileSizeKey], options: .skipsHiddenFiles) else { return [] }
    return urls.filter { isMultiRoomRunFileName($0.lastPathComponent) && isCapturePathContained($0, in: folder) }
      .sorted { $0.lastPathComponent > $1.lastPathComponent }
      .compactMap { url -> [String: Any]? in
        guard (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { return nil }
        let name = url.lastPathComponent
        let json = (try? Data(contentsOf: url)).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
        var entry = multiRoomRunListEntry(name: name, json: json ?? [:], active: name == active)
        if json == nil { entry["endReason"] = "unreadable" }
        entry["fileUrl"] = url.absoluteString
        entry["bytes"] = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        return entry
      }
  }

  /// Removes every run file except the active one. Returns the number of files that could not be removed.
  @discardableResult
  static func deleteAll(in folder: URL) -> Int {
    lock.lock(); let active = activeName; lock.unlock()
    guard let urls = try? FileManager.default.contentsOfDirectory(at: folder,
      includingPropertiesForKeys: nil, options: .skipsHiddenFiles) else { return 0 }
    var failures = 0
    for url in urls where isMultiRoomRunFileName(url.lastPathComponent) && url.lastPathComponent != active
      && isCapturePathContained(url, in: folder) {
      if (try? FileManager.default.removeItem(at: url)) == nil { failures += 1 }
    }
    return failures
  }
}

#endif
