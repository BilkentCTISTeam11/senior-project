import Foundation
import CryptoKit

enum RoomScanStoreError: Error {
  case invalidOwner, notFound
  /// M9-2: a raw scan could not be read or rewritten (for example a locked device); the caller retries later.
  case storage
  var code: String {
    switch self {
    case .invalidOwner: return "INVALID_OWNER"
    case .notFound: return "NOT_FOUND"
    case .storage: return "STORAGE_FAILED"
    }
  }
}

/// Geometry JSON only. Serializes main-thread saves with bridge work and utility pruning.
enum RoomScanStore {
  private static let lock = NSLock()
  private static let retentionMillis: Int64 = 14 * 24 * 60 * 60 * 1000
  private static let futureGraceMillis: Int64 = 24 * 60 * 60 * 1000
  /// Raw-scan retention pools (owner decision 2026-11-16, KVKK notice v1 says "son 10 tarama"). Single-room scans keep the original caps
  /// of 10 per owner and 30 per device. Home-room raw scans (they carry a `homeCapture` member) live in their own pool with 40 per owner and
  /// 60 per device, so a 12-room home never evicts a single-room scan (and its crop sidecar) and the reverse. Retention is 14 days for both.
  static let perOwnerLimit = 10
  static let perDeviceLimit = 30
  static let homePerOwnerLimit = 40
  static let homePerDeviceLimit = 60

  struct FileName {
    let id: String
    let epochMillis: Int64
  }
  struct Entry {
    let owner: String
    let name: String
    let epochMillis: Int64
    /// true: home-room raw scan (own pool); false: single-room scan; nil: could not be classified (unreadable), only expiry applies to it.
    var home: Bool? = nil
    var key: String { owner + "/" + name }
  }

  static func summary(_ json: [String: Any]) -> [String: Int]? {
    guard let walls = json["walls"] as? [Any], let doors = json["doors"] as? [Any],
      let windows = json["windows"] as? [Any], let openings = json["openings"] as? [Any],
      let objects = json["objects"] as? [Any] else { return nil }
    let marks = json["marks"] as? [[String: Any]] ?? []
    let glassDoors = marks.filter { ($0["key"] as? String) == "openings.glass_door" }.count
    return ["walls": walls.count, "openings": doors.count + windows.count + openings.count + glassDoors,
      "objects": objects.count + marks.count - glassDoors, "marks": marks.count]
  }

  /// M9-2: `homeCapture.index` of a home room's raw scan (an integer 0...999); nil for a single-room scan or a malformed member.
  static func homeRoomIndex(_ json: [String: Any]) -> Int? {
    guard let home = json["homeCapture"] as? [String: Any], let number = home["index"] as? NSNumber,
      CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let value = number.doubleValue
    guard value.isFinite, value.rounded() == value, value >= 0, value <= 999 else { return nil }
    return Int(value)
  }

  static func validateOwner(_ ownerKey: String) throws {
    guard matches(ownerKey, "^[A-Za-z0-9_-]{1,64}$") else { throw RoomScanStoreError.invalidOwner }
  }

  private static func matches(_ value: String, _ pattern: String) -> Bool {
    value.range(of: pattern, options: .regularExpression) == value.startIndex..<value.endIndex
  }

  static func parseName(_ name: String) -> FileName? {
    guard name.hasSuffix(".json") else { return nil }
    let id = String(name.dropLast(5))
    guard matches(id, "^[0-9]{13}-[0-9A-F-]{36}$"),
      UUID(uuidString: String(id.dropFirst(14))) != nil,
      let epoch = Int64(id.prefix(13)) else { return nil }
    return FileName(id: id, epochMillis: epoch)
  }

  static func isExpired(_ epochMillis: Int64, now: Int64) -> Bool {
    epochMillis < now - retentionMillis || epochMillis > now + futureGraceMillis
  }

  /// Pure decision from the entries: expiry first, then per pool (single-room / home) `limit` per owner and `limit` per device, newest first.
  /// An entry whose pool is unknown (`home == nil`) is only subject to expiry and consumes no slot.
  static func pruningKeys(_ entries: [Entry], now: Int64) -> Set<String> {
    let newest = entries.sorted {
      $0.epochMillis != $1.epochMillis ? $0.epochMillis > $1.epochMillis : $0.key > $1.key
    }
    var removed = Set<String>()
    var ownerCounts: [String: Int] = [:]
    var deviceCounts: [Bool: Int] = [:]
    for entry in newest {
      if isExpired(entry.epochMillis, now: now) { removed.insert(entry.key); continue }
      guard let home = entry.home else { continue }
      let ownerLimit = home ? homePerOwnerLimit : perOwnerLimit, deviceLimit = home ? homePerDeviceLimit : perDeviceLimit
      let ownerKey = (home ? "h/" : "s/") + entry.owner
      if ownerCounts[ownerKey, default: 0] >= ownerLimit || deviceCounts[home, default: 0] >= deviceLimit {
        removed.insert(entry.key)
      } else {
        ownerCounts[ownerKey, default: 0] += 1
        deviceCounts[home, default: 0] += 1
      }
    }
    return removed
  }

  /// Pool of each stored file, by path. A scan file never changes its pool (the detector/colour strips keep `homeCapture`), so each file is
  /// read at most once per process: `save` records the pool of the JSON it just wrote, `pruneLocked` classifies unseen files once and
  /// forgets paths that no longer exist. Guarded by `lock`.
  private static var poolCache: [String: Bool] = [:]

  static func isHomeScan(_ json: [String: Any]) -> Bool { json["homeCapture"] is [String: Any] }

  private static func root(create: Bool = false) throws -> URL {
    let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                             appropriateFor: nil, create: false)
    var root = support.appendingPathComponent("room-scans", isDirectory: true)
    guard isCapturePathContained(root, in: support) else { throw RoomScanStoreError.notFound }
    if create {
      try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try root.setResourceValues(values)
    }
    return root
  }

  private static func ownerDirectory(_ ownerKey: String, create: Bool = false) throws -> URL {
    try validateOwner(ownerKey)
    let root = try root(create: create)
    let hash = SHA256.hash(data: Data(ownerKey.utf8)).map { String(format: "%02x", $0) }.joined()
    let folder = root.appendingPathComponent(hash, isDirectory: true)
    guard isCapturePathContained(folder, in: root) else { throw RoomScanStoreError.notFound }
    if create {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
        attributes: [.protectionKey: FileProtectionType.complete])
      try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: folder.path)
    }
    return folder
  }

  private static func file(_ ownerKey: String, id: String) throws -> URL {
    // Callers hold the lock. Expired files must not be shared even if removal failed.
    pruneLocked()
    guard let name = parseName(id + ".json"),
      !isExpired(name.epochMillis, now: Int64(Date().timeIntervalSince1970 * 1000)) else {
      throw RoomScanStoreError.notFound
    }
    let folder = try ownerDirectory(ownerKey)
    let url = folder.appendingPathComponent(id + ".json")
    guard isCapturePathContained(url, in: folder),
      (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else {
      throw RoomScanStoreError.notFound
    }
    return url
  }

  private static func dateString(_ epoch: Int64) -> String {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: Date(timeIntervalSince1970: Double(epoch) / 1000))
  }

  static func save(_ ownerKey: String, json: [String: Any]) throws -> [String: Any] {
    lock.lock(); defer { lock.unlock() }
    let folder = try ownerDirectory(ownerKey, create: true)
    let epoch = Int64(Date().timeIntervalSince1970 * 1000)
    let id = "\(epoch)-\(UUID().uuidString)"
    let url = folder.appendingPathComponent(id + ".json")
    guard isCapturePathContained(url, in: folder) else { throw RoomScanStoreError.notFound }
    let data = try JSONSerialization.data(withJSONObject: json, options: [.sortedKeys])
    try data.write(to: url, options: [.atomic, .completeFileProtection])
    poolCache[url.path] = isHomeScan(json)
    DispatchQueue.global(qos: .utility).async { prune() }
    return ["id": id, "createdAt": dateString(epoch), "bytes": data.count]
  }

  /// Recursive key removal also covers future nested colour fields. Geometry remains unchanged.
  static func withoutColors(_ value: Any) -> Any {
    if let dictionary = value as? [String: Any] {
      return dictionary.filter { $0.key != "colorHex" && $0.key != "surfaceColors" }.mapValues(withoutColors)
    }
    if let array = value as? [Any] { return array.map(withoutColors) }
    return value
  }
  static func stripColorsFile(_ url: URL) throws {
    let json = try JSONSerialization.jsonObject(with: Data(contentsOf: url))
    let data = try JSONSerialization.data(withJSONObject: withoutColors(json), options: [.sortedKeys])
    try data.write(to: url, options: [.atomic, .completeFileProtection])
  }
  /// Filesystem helper accepts an explicit protected owner folder, also used by isolated host tests.
  static func stripScanColors(in folder: URL, id: String, now: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) throws {
    guard let name = parseName(id + ".json"), !isExpired(name.epochMillis, now: now) else { return }
    let url = folder.appendingPathComponent(id + ".json")
    guard isCapturePathContained(url, in: folder) else { throw RoomScanStoreError.notFound }
    do { try stripColorsFile(url) }
    catch {
      let failure = error as NSError
      if failure.domain == NSCocoaErrorDomain && failure.code == CocoaError.fileReadNoSuchFile.rawValue { return }
      throw error
    }
  }
  static func stripRoomScanColors(_ ownerKey: String, id: String) throws {
    lock.lock(); defer { lock.unlock() }
    try validateOwner(ownerKey)
    pruneLocked()
    try stripScanColors(in: ownerDirectory(ownerKey), id: id)
  }

  /// M9-3c: what the on-device detector contributed to a raw scan: the `detector` block (votes, camera poses) and the surface lane rows.
  /// Withdrawing the detector consent removes exactly these; the room geometry, the marks and the boxes already in the scan stay.
  static let detectorKeys: Set<String> = ["detector", "surfaceSuggestions"]
  static func withoutDetector(_ json: [String: Any]) -> [String: Any] {
    json.filter { !detectorKeys.contains($0.key) }
  }
  /// Rewrites the file only when it carries detector data. Returns whether it changed the file. A file that is not a JSON object (corrupt,
  /// unusable by the app, and it may still hold detector data) is removed instead. The DEBUG-only `probe` block is deliberately left.
  @discardableResult
  static func stripDetectorFile(_ url: URL) throws -> Bool {
    let data = try Data(contentsOf: url)
    guard let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
      guard (try? FileManager.default.removeItem(at: url)) != nil else { throw RoomScanStoreError.notFound }
      return true
    }
    guard json.keys.contains(where: { detectorKeys.contains($0) }) else { return false }
    let stripped = try JSONSerialization.data(withJSONObject: withoutDetector(json), options: [.sortedKeys])
    try stripped.write(to: url, options: [.atomic, .completeFileProtection])
    return true
  }
  /// Filesystem helper accepts an explicit protected owner folder, also used by isolated host tests.
  static func stripScanDetector(in folder: URL, id: String, now: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) throws {
    guard let name = parseName(id + ".json"), !isExpired(name.epochMillis, now: now) else { return }
    let url = folder.appendingPathComponent(id + ".json")
    guard isCapturePathContained(url, in: folder) else { throw RoomScanStoreError.notFound }
    do { try stripDetectorFile(url) }
    catch {
      let failure = error as NSError
      if failure.domain == NSCocoaErrorDomain && failure.code == CocoaError.fileReadNoSuchFile.rawValue { return }
      throw error
    }
  }
  static func stripRoomScanDetector(_ ownerKey: String, id: String) throws {
    lock.lock(); defer { lock.unlock() }
    try validateOwner(ownerKey)
    pruneLocked()
    try stripScanDetector(in: ownerDirectory(ownerKey), id: id)
  }

  /// M9-2 H1: a home session reads the consent once at its start, so rooms committed after a withdrawal made elsewhere would escape the
  /// file-epoch cutoff of `stripRoomScansDetector`. This cuts by the session's own start: every raw scan whose `homeCapture.sessionStartedAtMs`
  /// is before `beforeEpochMs` (nil: every home raw scan) loses its detector block and lane rows (`stripDetectorFile`; the geometry and the marks
  /// stay, as in a single-room strip). A home raw scan without a usable start counts as inside, because withdrawal errs on the side of removal.
  /// Single-room scans are never touched. A file that cannot be read (locked device) is counted and the call throws `.storage` after the
  /// others were handled, so the sweep retries. A file that is not a JSON object is left to the epoch strip. Returns the number rewritten.
  static func homeSessionStripDue(_ json: [String: Any], beforeEpochMs: Double?) -> Bool {
    guard json["homeCapture"] is [String: Any] else { return false }
    guard let beforeEpochMs else { return true }
    guard let home = json["homeCapture"] as? [String: Any], let number = home["sessionStartedAtMs"] as? NSNumber,
      CFGetTypeID(number) != CFBooleanGetTypeID(), number.doubleValue.isFinite else { return true }
    return number.doubleValue < beforeEpochMs
  }
  @discardableResult
  static func stripHomeSessionFiles(in folder: URL, beforeEpochMs: Double?, now: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) throws -> Int {
    if let beforeEpochMs, !beforeEpochMs.isFinite { throw RoomScanStoreError.notFound }
    let urls: [URL]
    do {
      urls = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil, options: .skipsHiddenFiles)
    } catch {
      let failure = error as NSError
      if failure.domain == NSCocoaErrorDomain && failure.code == CocoaError.fileReadNoSuchFile.rawValue { return 0 }
      throw RoomScanStoreError.storage
    }
    var changed = 0, failures = 0
    for url in urls {
      guard let name = parseName(url.lastPathComponent), !isExpired(name.epochMillis, now: now), isCapturePathContained(url, in: folder),
        (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { continue }
      guard let data = try? Data(contentsOf: url) else { failures += 1; continue }
      guard let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
        homeSessionStripDue(json, beforeEpochMs: beforeEpochMs) else { continue }
      do { if try stripDetectorFile(url) { changed += 1 } } catch { failures += 1 }
    }
    if failures > 0 { throw RoomScanStoreError.storage }
    return changed
  }
  @discardableResult
  static func stripHomeSessions(_ ownerKey: String, beforeEpochMs: Double?) throws -> Int {
    lock.lock(); defer { lock.unlock() }
    try validateOwner(ownerKey)
    pruneLocked()
    return try stripHomeSessionFiles(in: ownerDirectory(ownerKey), beforeEpochMs: beforeEpochMs)
  }

  private static func files(in folder: URL) -> [URL]? {
    guard let urls = try? FileManager.default.contentsOfDirectory(at: folder,
      includingPropertiesForKeys: [.isRegularFileKey, .fileSizeKey], options: .skipsHiddenFiles) else { return nil }
    return urls.filter {
      parseName($0.lastPathComponent) != nil && isCapturePathContained($0, in: folder) &&
        (try? $0.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
    }
  }

  private static func directoryNames(_ folder: URL) throws -> [URL] {
    do {
      return try FileManager.default.contentsOfDirectory(at: folder,
        includingPropertiesForKeys: nil, options: .skipsHiddenFiles)
    } catch {
      let failure = error as NSError
      if failure.domain == NSCocoaErrorDomain && failure.code == CocoaError.fileReadNoSuchFile.rawValue { return [] }
      throw RoomScanStoreError.notFound
    }
  }

  private static func snapshot(_ ownerKey: String) throws -> (folder: URL, urls: [URL]) {
    lock.lock(); defer { lock.unlock() }
    let folder = try ownerDirectory(ownerKey)
    return (folder, try directoryNames(folder))
  }

  static func list(_ ownerKey: String) throws -> [[String: Any]] {
    let snapshot = try snapshot(ownerKey)
    // Device-wide maintenance and protected JSON reads happen after releasing the snapshot lock.
    prune()
    let now = Int64(Date().timeIntervalSince1970 * 1000)
    return snapshot.urls.sorted { $0.lastPathComponent > $1.lastPathComponent }.compactMap { url in
      guard let name = parseName(url.lastPathComponent), !isExpired(name.epochMillis, now: now),
        isCapturePathContained(url, in: snapshot.folder),
        (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { return nil }
      var entry: [String: Any] = [
        "id": name.id, "createdAt": dateString(name.epochMillis),
        "bytes": (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0,
        "version": NSNull(),
      ]
      if let data = try? Data(contentsOf: url),
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
        if let version = json["version"] as? Int, version == 1 || version == 2 { entry["version"] = version }
        if let summary = summary(json) { entry["summary"] = summary }
        // M9-2: a home room's raw scan names its room position only (never the session id), so the list can label it "Ev taraması · oda {index + 1}".
        if let index = homeRoomIndex(json) { entry["homeCapture"] = ["index": index] }
      }
      return entry
    }
  }

  static func fileURL(_ ownerKey: String, id: String) throws -> String {
    try validateOwner(ownerKey)
    lock.lock(); defer { lock.unlock() }
    return try file(ownerKey, id: id).absoluteString
  }

  static func delete(_ ownerKey: String, id: String) throws {
    try validateOwner(ownerKey)
    lock.lock(); defer { lock.unlock() }
    let url = try file(ownerKey, id: id)
    guard (try? FileManager.default.removeItem(at: url)) != nil else { throw RoomScanStoreError.notFound }
    // The object-crop sidecar of the same scan goes with it; a leftover is removed by the next prune sweep.
    if let base = try? RoomCropStore.supportDirectory() { try? RoomCropStore.removeScan(base: base, ownerKey: ownerKey, scanId: id) }
  }

  static func deleteAll(_ ownerKey: String, beforeEpochMs: Double?) throws {
    lock.lock(); defer { lock.unlock() }
    let folder = try ownerDirectory(ownerKey)
    if let beforeEpochMs, !beforeEpochMs.isFinite { throw RoomScanStoreError.notFound }
    let candidates = try directoryNames(folder)
    var failures: [URL] = []
    for url in candidates {
      guard let name = parseName(url.lastPathComponent),
        isCapturePathContained(url, in: folder),
        beforeEpochMs.map({ Double(name.epochMillis) < $0 }) ?? true else { continue }
      guard let values = try? url.resourceValues(forKeys: [.isRegularFileKey]) else {
        failures.append(url); continue
      }
      guard let regular = values.isRegularFile else { failures.append(url); continue }
      guard regular else { continue }
      if (try? FileManager.default.removeItem(at: url)) == nil { failures.append(url) }
      else if let base = try? RoomCropStore.supportDirectory() { try? RoomCropStore.removeScan(base: base, ownerKey: ownerKey, scanId: name.id) }
    }
    if beforeEpochMs == nil, let base = try? RoomCropStore.supportDirectory() { try? RoomCropStore.removeOwner(base: base, ownerKey: ownerKey) }
    if !failures.isEmpty { throw RoomScanStoreError.notFound }
  }

  static func prune() {
    lock.lock(); defer { lock.unlock() }
    pruneLocked()
  }

  private static func pruneLocked() {
    guard let root = try? root(), let folders = try? FileManager.default.contentsOfDirectory(at: root,
      includingPropertiesForKeys: [.isDirectoryKey], options: .skipsHiddenFiles) else {
      if let base = try? RoomCropStore.supportDirectory() { RoomCropStore.sweepTmp(base: base) }
      return
    }
    var entries: [Entry] = []
    var paths: [String: URL] = [:]
    var unreadOwners = Set<String>()
    let now = Int64(Date().timeIntervalSince1970 * 1000)
    for folder in folders {
      guard matches(folder.lastPathComponent, "^[a-f0-9]{64}$"), isCapturePathContained(folder, in: root),
        (try? folder.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true else { continue }
      guard let urls = files(in: folder) else { unreadOwners.insert(folder.lastPathComponent); continue }
      for url in urls {
        guard let name = parseName(url.lastPathComponent) else { continue }
        var entry = Entry(owner: folder.lastPathComponent, name: url.lastPathComponent, epochMillis: name.epochMillis)
        if let known = poolCache[url.path] { entry.home = known }
        else if !isExpired(name.epochMillis, now: now), let data = try? Data(contentsOf: url),
          let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
          entry.home = isHomeScan(json)
          poolCache[url.path] = entry.home
        }
        entries.append(entry)
        paths[entry.key] = url
      }
    }
    let removed = pruningKeys(entries, now: now)
    for key in removed {
      if let url = paths[key], isCapturePathContained(url, in: root) { try? FileManager.default.removeItem(at: url) }
    }
    if unreadOwners.isEmpty {
      let alive = Set(paths.filter { !removed.contains($0.key) }.map { $0.value.path })
      poolCache = poolCache.filter { alive.contains($0.key) }
    }
    if let base = try? RoomCropStore.supportDirectory() {
      // An owner folder that could not be listed keeps all of its sidecars until a later sweep.
      RoomCropStore.sweep(base: base, keeping: sidecarKeeping(entries, removed: removed,
        exists: { paths[$0].map { FileManager.default.fileExists(atPath: $0.path) } ?? false }), preserving: unreadOwners)
    }
  }

  /// Owner hash -> scan ids whose JSON is still stored; every other object-crop sidecar is swept.
  static func sidecarKeeping(_ entries: [Entry], removed: Set<String>, exists: (String) -> Bool = { _ in true }) -> [String: Set<String>] {
    var keeping: [String: Set<String>] = [:]
    for entry in entries where !removed.contains(entry.key) && exists(entry.key) {
      if let name = parseName(entry.name) { keeping[entry.owner, default: []].insert(name.id) }
    }
    return keeping
  }
}
