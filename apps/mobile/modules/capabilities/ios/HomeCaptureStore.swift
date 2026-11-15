import Foundation
import CryptoKit

// P3-2b pending home-capture store (docs/tasks/mobile/P3-2-multi-room-capture.md §3.3, §3.4).
// Application Support/home-captures/<sha256(ownerKey)>/<sessionId>/, excluded from backup, atomic writes, 14-day
// retention. File protection is completeUntilFirstUserAuthentication (spec §3.3, privacy review P2): the data is
// geometry only, sandboxed, never backed up and pruned after 14 days, and a room built after the screen locks
// (background build) must still be writable. CON-12: geometry JSON only. Never stored here: camera image, depth, ARFrame,
// mesh, USDZ, texture, a CapturedRoomData archive, a CapturedRoom/CapturedStructure encoding or an ARWorldMap.

enum HomeCaptureStoreError: Error, Equatable {
  case invalidArgument, notFound, busy, storage
  var code: String {
    switch self {
    case .invalidArgument: return "INVALID_ARGUMENT"
    case .notFound: return "NOT_FOUND"
    case .busy: return "BUSY"
    case .storage: return "STORAGE_FAILED"
    }
  }
}

// MARK: - Input validation (bridge, §3.4)

private func homeCaptureMatches(_ value: String, _ pattern: String) -> Bool {
  value.range(of: pattern, options: .regularExpression) == value.startIndex..<value.endIndex
}

/// A canonical 8-4-4-4-12 hex UUID; returns the lowercase form used for folder names.
func homeCaptureSessionId(_ value: String) -> String? {
  guard homeCaptureMatches(value, "^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$"),
    UUID(uuidString: value) != nil else { return nil }
  return value.lowercased()
}

/// `^(room-<0..999>|layout|session|upload)\.json$`, ASCII digits only and no leading zero.
func isHomeCaptureFileName(_ name: String) -> Bool {
  homeCaptureMatches(name, "^(room-(0|[1-9][0-9]{0,2})|layout|session|upload)\\.json$")
}

func homeCaptureRoomFileName(_ index: Int) -> String? {
  (0...999).contains(index) ? "room-\(index).json" : nil
}

/// A JS number that is an integer room index 0...999.
func homeCaptureIndex(_ value: Double) -> Int? {
  guard value.isFinite, value.rounded() == value, value >= 0, value <= 999 else { return nil }
  return Int(value)
}

/// Whether a session started at `startedAt` falls inside a purge cutoff (none = every session). A scan whose session
/// does not exist yet (nil) counts as inside: withdrawal stops it.
func homeCaptureWithinPurge(startedAt: Date?, beforeEpochMs: Double?) -> Bool {
  guard let beforeEpochMs else { return true }
  guard let startedAt else { return true }
  return startedAt.timeIntervalSince1970 * 1000 < beforeEpochMs
}

/// Owner keys follow RoomScanStore; every failure maps to INVALID_ARGUMENT.
func homeCaptureValidateOwner(_ ownerKey: String) throws {
  do { try RoomScanStore.validateOwner(ownerKey) } catch { throw HomeCaptureStoreError.invalidArgument }
}

/// Trimmed, 1-80 characters, no control characters.
func homeCaptureHomeName(_ value: String) -> String? {
  let name = value.trimmingCharacters(in: .whitespacesAndNewlines)
  guard (1...80).contains(name.count), name.unicodeScalars.allSatisfy({ !CharacterSet.controlCharacters.contains($0) })
  else { return nil }
  return name
}

let homeCaptureLedgerLimit = 256 * 1024

/// The ledger is JS-owned: at most 256 kB of UTF-8 and a JSON object.
func homeCaptureLedgerObject(_ json: String) throws -> [String: Any] {
  let data = Data(json.utf8)
  guard data.count <= homeCaptureLedgerLimit,
    let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
    throw HomeCaptureStoreError.invalidArgument
  }
  return object
}

/// `{homeId, roomId, spaceId}`, each a canonical UUID; returned lowercase.
func homeCaptureUploadIds(_ ids: [String: String]) throws -> [String: String] {
  var value: [String: String] = [:]
  for key in ["homeId", "roomId", "spaceId"] {
    guard let id = ids[key].flatMap(homeCaptureSessionId) else { throw HomeCaptureStoreError.invalidArgument }
    value[key] = id
  }
  return value
}

func homeCaptureISO(_ date: Date) -> String {
  let formatter = ISO8601DateFormatter()
  formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  return formatter.string(from: date)
}

private func homeCaptureParseISO(_ value: String) -> Date? {
  let formatter = ISO8601DateFormatter()
  formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  if let date = formatter.date(from: value) { return date }
  formatter.formatOptions = [.withInternetDateTime]
  return formatter.date(from: value)
}

// MARK: - Store

struct HomeCaptureStore {
  static let retentionMillis: Int64 = 14 * 24 * 60 * 60 * 1000
  static let futureGraceMillis: Int64 = 24 * 60 * 60 * 1000
  /// Serializes the host (main thread) with bridge file work (Expo's queue) and pruning.
  private static let lock = NSRecursiveLock()
  /// Session folders a host is writing: never pruned or deleted.
  private static var active = Set<String>()
  /// Active sessions a withdrawal purge reached: deleted as soon as the host lets go.
  private static var purgeOnRelease = Set<String>()

  let root: URL

  init(root: URL) { self.root = root }

  /// "<owner hash>/<session id>": independent of how the folder URL was spelled (/tmp vs /private/tmp).
  private static func key(_ folder: URL) -> String {
    folder.deletingLastPathComponent().lastPathComponent + "/" + folder.lastPathComponent
  }

  /// Application Support/home-captures.
  static func standard() throws -> HomeCaptureStore {
    let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                             appropriateFor: nil, create: true)
    let root = support.appendingPathComponent("home-captures", isDirectory: true)
    guard isCapturePathContained(root, in: support) else { throw HomeCaptureStoreError.storage }
    return HomeCaptureStore(root: root)
  }

  private static func prepare(_ folder: URL) throws {
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
    try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: folder.path)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    var mutable = folder
    try mutable.setResourceValues(values)
  }

  private func ownerFolder(_ ownerKey: String, create: Bool) throws -> URL {
    try homeCaptureValidateOwner(ownerKey)
    let hash = SHA256.hash(data: Data(ownerKey.utf8)).map { String(format: "%02x", $0) }.joined()
    let folder = root.appendingPathComponent(hash, isDirectory: true)
    guard isCapturePathContained(folder, in: root) else { throw HomeCaptureStoreError.invalidArgument }
    if create {
      do { try Self.prepare(root); try Self.prepare(folder) } catch { throw HomeCaptureStoreError.storage }
    }
    return folder
  }

  func sessionFolder(_ ownerKey: String, sessionId: String, create: Bool = false) throws -> URL {
    guard let id = homeCaptureSessionId(sessionId) else { throw HomeCaptureStoreError.invalidArgument }
    let owner = try ownerFolder(ownerKey, create: create)
    let folder = owner.appendingPathComponent(id, isDirectory: true)
    guard isCapturePathContained(folder, in: owner) else { throw HomeCaptureStoreError.invalidArgument }
    if create {
      do { try Self.prepare(folder) } catch { throw HomeCaptureStoreError.storage }
    } else {
      guard (try? folder.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true else {
        throw HomeCaptureStoreError.notFound
      }
    }
    return folder
  }

  /// Whitelisted name, resolved inside an existing session folder.
  func fileURL(_ ownerKey: String, sessionId: String, name: String) throws -> URL {
    guard isHomeCaptureFileName(name) else { throw HomeCaptureStoreError.invalidArgument }
    let folder = try sessionFolder(ownerKey, sessionId: sessionId)
    let url = folder.appendingPathComponent(name, isDirectory: false)
    guard isCapturePathContained(url, in: folder), url.deletingLastPathComponent().lastPathComponent == folder.lastPathComponent
    else { throw HomeCaptureStoreError.invalidArgument }
    return url
  }

  private func write(_ object: [String: Any], to url: URL) throws {
    guard JSONSerialization.isValidJSONObject(object),
      let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else {
      throw HomeCaptureStoreError.invalidArgument
    }
    do { try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]) }
    catch { throw HomeCaptureStoreError.storage }
  }

  private func readObject(_ url: URL) throws -> [String: Any] {
    guard (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else {
      throw HomeCaptureStoreError.notFound
    }
    guard let data = try? Data(contentsOf: url),
      let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
      throw HomeCaptureStoreError.storage
    }
    return object
  }

  // MARK: Host side

  /// Creates the session folder and session.json, and marks the session active. An existing session is refused.
  func createSession(_ ownerKey: String, sessionId: String, homeName: String, startedAt: Date = Date()) throws {
    Self.lock.lock(); defer { Self.lock.unlock() }
    guard let id = homeCaptureSessionId(sessionId), let name = homeCaptureHomeName(homeName) else {
      throw HomeCaptureStoreError.invalidArgument
    }
    if (try? sessionFolder(ownerKey, sessionId: id)) != nil { throw HomeCaptureStoreError.invalidArgument }
    let folder = try sessionFolder(ownerKey, sessionId: id, create: true)
    try write(["version": 1, "sessionId": id, "startedAt": homeCaptureISO(startedAt), "homeName": name, "end": NSNull()],
              to: folder.appendingPathComponent("session.json"))
    Self.active.insert(Self.key(folder))
  }

  func endSession(_ ownerKey: String, sessionId: String, reason: String, at date: Date = Date()) throws {
    Self.lock.lock(); defer { Self.lock.unlock() }
    let url = try fileURL(ownerKey, sessionId: sessionId, name: "session.json")
    var session = try readObject(url)
    session["end"] = ["reason": reason, "at": homeCaptureISO(date)]
    try write(session, to: url)
  }

  func setActive(_ ownerKey: String, sessionId: String, _ value: Bool) {
    Self.lock.lock(); defer { Self.lock.unlock() }
    guard let folder = try? sessionFolder(ownerKey, sessionId: sessionId) else { return }
    let key = Self.key(folder)
    if value { Self.active.insert(key); return }
    Self.active.remove(key)
    if Self.purgeOnRelease.remove(key) != nil { try? FileManager.default.removeItem(at: folder) }
  }

  func writeRoom(_ ownerKey: String, sessionId: String, index: Int, json: [String: Any]) throws {
    Self.lock.lock(); defer { Self.lock.unlock() }
    guard let name = homeCaptureRoomFileName(index) else { throw HomeCaptureStoreError.invalidArgument }
    try write(json, to: fileURL(ownerKey, sessionId: sessionId, name: name))
  }

  func writeLayout(_ ownerKey: String, sessionId: String, json: [String: Any]) throws {
    Self.lock.lock(); defer { Self.lock.unlock() }
    try write(json, to: fileURL(ownerKey, sessionId: sessionId, name: "layout.json"))
  }

  /// "Son odayı sil": the scan payload is dropped and the file keeps `removed: true`. An upload tombstone keeps its
  /// ids, so the uploader can delete the server room. M9-2: the room's detector `marks` go with its scan.
  func markRemoved(_ ownerKey: String, sessionId: String, index: Int) throws {
    Self.lock.lock(); defer { Self.lock.unlock() }
    guard let name = homeCaptureRoomFileName(index) else { throw HomeCaptureStoreError.invalidArgument }
    let url = try fileURL(ownerKey, sessionId: sessionId, name: name)
    var room = try readObject(url)
    room.removeValue(forKey: "scan")
    room.removeValue(forKey: "marks")
    room["removed"] = true
    room["final"] = true
    try write(room, to: url)
  }

  /// Rewrites fields of a room file that still holds its scan (chip edits, finalisation). Tombstones are left alone.
  func updateRoom(_ ownerKey: String, sessionId: String, index: Int, fields: [String: Any]) throws {
    Self.lock.lock(); defer { Self.lock.unlock() }
    guard let name = homeCaptureRoomFileName(index) else { throw HomeCaptureStoreError.invalidArgument }
    let url = try fileURL(ownerKey, sessionId: sessionId, name: name)
    var room = try readObject(url)
    guard room["uploaded"] as? Bool != true, room["removed"] as? Bool != true else { return }
    for (key, value) in fields { room[key] = value }
    try write(room, to: url)
  }

  // MARK: Bridge side

  /// §3.3 deletion: the scan payload goes; a tombstone keeps the mapping (R3).
  func markUploaded(_ ownerKey: String, sessionId: String, index: Int, ids: [String: String]) throws {
    Self.lock.lock(); defer { Self.lock.unlock() }
    let ids = try homeCaptureUploadIds(ids)
    guard let name = homeCaptureRoomFileName(index) else { throw HomeCaptureStoreError.invalidArgument }
    let url = try fileURL(ownerKey, sessionId: sessionId, name: name)
    let room = try readObject(url)
    guard let key = room["captureKey"] as? String else { throw HomeCaptureStoreError.storage }
    var tombstone: [String: Any] = ["version": 1, "index": index, "captureKey": key, "uploaded": true, "final": true]
    if room["removed"] as? Bool == true { tombstone["removed"] = true }
    for (field, id) in ids { tombstone[field] = id }
    try write(tombstone, to: url)
  }

  func writeLedger(_ ownerKey: String, sessionId: String, json: String) throws {
    Self.lock.lock(); defer { Self.lock.unlock() }
    let object = try homeCaptureLedgerObject(json)
    try write(object, to: fileURL(ownerKey, sessionId: sessionId, name: "upload.json"))
  }

  /// The file's JSON text; nil when the session exists but the file does not.
  func read(_ ownerKey: String, sessionId: String, name: String) throws -> String? {
    Self.lock.lock(); defer { Self.lock.unlock() }
    let url = try fileURL(ownerKey, sessionId: sessionId, name: name)
    guard FileManager.default.fileExists(atPath: url.path) else { return nil }
    guard (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true,
      let data = try? Data(contentsOf: url), let text = String(data: data, encoding: .utf8) else {
      throw HomeCaptureStoreError.storage
    }
    return text
  }

  /// The owner's sessions, newest first, after retention.
  func list(_ ownerKey: String, now: Date = Date()) throws -> [[String: Any]] {
    Self.lock.lock(); defer { Self.lock.unlock() }
    pruneLocked(now: now)
    let owner = try ownerFolder(ownerKey, create: false)
    guard let folders = try? FileManager.default.contentsOfDirectory(at: owner, includingPropertiesForKeys: nil,
      options: .skipsHiddenFiles) else { return [] }
    let entries: [[String: Any]] = folders.compactMap { folder in
      guard let id = homeCaptureSessionId(folder.lastPathComponent), id == folder.lastPathComponent,
        isCapturePathContained(folder, in: owner),
        let session = try? readObject(folder.appendingPathComponent("session.json")) else { return nil }
      var rooms = 0, pending = 0, removed = 0, uploaded = 0
      let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
      for name in names where name.hasPrefix("room-") && isHomeCaptureFileName(name) {
        guard let room = try? readObject(folder.appendingPathComponent(name)) else { continue }
        rooms += 1
        if room["scan"] != nil && room["removed"] as? Bool != true { pending += 1 }
        if room["removed"] as? Bool == true { removed += 1 }
        if room["uploaded"] as? Bool == true { uploaded += 1 }
      }
      let layout = try? readObject(folder.appendingPathComponent("layout.json"))
      return ["sessionId": id, "startedAt": session["startedAt"] ?? NSNull(), "homeName": session["homeName"] ?? NSNull(),
              "end": session["end"] ?? NSNull(), "rooms": rooms, "pendingRooms": pending, "removedRooms": removed,
              "uploadedRooms": uploaded, "layoutRevision": layout?["revision"] ?? NSNull(),
              "hasLedger": names.contains("upload.json"), "active": Self.active.contains(Self.key(folder))]
    }
    return entries.sorted { ($0["startedAt"] as? String ?? "") > ($1["startedAt"] as? String ?? "") }
  }

  /// Deletes a whole session. The session a host is writing is refused with BUSY.
  func delete(_ ownerKey: String, sessionId: String) throws {
    Self.lock.lock(); defer { Self.lock.unlock() }
    let folder = try sessionFolder(ownerKey, sessionId: sessionId)
    guard !Self.active.contains(Self.key(folder)) else { throw HomeCaptureStoreError.busy }
    do { try FileManager.default.removeItem(at: folder) } catch { throw HomeCaptureStoreError.storage }
  }

  /// Consent withdrawal (privacy review P5), mirroring RoomScanStore.deleteAll: every session of the owner, or only
  /// those started before `beforeEpochMs`. An active session is not removed under the host; it is marked and deleted
  /// when the host releases it (the bridge interrupts the host first, so normally nothing is active). Throws
  /// STORAGE_FAILED when any folder cannot be removed.
  func deleteAll(_ ownerKey: String, beforeEpochMs: Double? = nil) throws {
    Self.lock.lock(); defer { Self.lock.unlock() }
    if let beforeEpochMs, !beforeEpochMs.isFinite { throw HomeCaptureStoreError.invalidArgument }
    let owner = try ownerFolder(ownerKey, create: false)
    let folders: [URL]
    do {
      folders = try FileManager.default.contentsOfDirectory(at: owner, includingPropertiesForKeys: nil, options: .skipsHiddenFiles)
    } catch {
      let failure = error as NSError
      if failure.domain == NSCocoaErrorDomain && failure.code == CocoaError.fileReadNoSuchFile.rawValue { return }
      throw HomeCaptureStoreError.storage
    }
    var failures = 0
    for folder in folders where homeCaptureSessionId(folder.lastPathComponent) != nil && isCapturePathContained(folder, in: owner) {
      if let beforeEpochMs {
        let started = (try? readObject(folder.appendingPathComponent("session.json")))?["startedAt"] as? String
        let date = started.flatMap(homeCaptureParseISO) ?? (try? folder.resourceValues(forKeys: [.creationDateKey]).creationDate)
        // An undatable folder is removed: withdrawal errs on the side of deletion.
        if let date, date.timeIntervalSince1970 * 1000 >= beforeEpochMs { continue }
      }
      let key = Self.key(folder)
      if Self.active.contains(key) { Self.purgeOnRelease.insert(key); continue }
      if (try? FileManager.default.removeItem(at: folder)) == nil { failures += 1 }
    }
    if failures > 0 { throw HomeCaptureStoreError.storage }
  }

  /// M9-2 D11: a DETECTOR withdrawal removes what the detector contributed to the room files that are still waiting for upload: the detected
  /// items, the lane rows (`surfaceSuggestions`) and the raw scan id of the `marks` field (set to null), and sets `state: "stripped"`. Manual items
  /// stay, as in the single-room strip. Scope: every session of the owner, or those started before `beforeEpochMs` (dated as in `deleteAll`; an
  /// undatable folder counts as inside, because withdrawal errs on the side of removal). An active session is skipped (the JS sweep runs again
  /// when the scan ends). Files that are `uploaded` or `removed` are skipped (a tombstone has no `marks`). The whole read-modify-write of a file runs
  /// under the store lock, so it cannot race a tombstone write and bring `scan` back; `scan`, `layout.json` and every other field are never touched.
  /// A file that cannot be read or written throws `.storage` after the others were handled; the call is idempotent. Returns the files rewritten.
  @discardableResult
  func stripDetections(_ ownerKey: String, beforeEpochMs: Double? = nil) throws -> Int {
    Self.lock.lock(); defer { Self.lock.unlock() }
    if let beforeEpochMs, !beforeEpochMs.isFinite { throw HomeCaptureStoreError.invalidArgument }
    let owner = try ownerFolder(ownerKey, create: false)
    let folders: [URL]
    do {
      folders = try FileManager.default.contentsOfDirectory(at: owner, includingPropertiesForKeys: nil, options: .skipsHiddenFiles)
    } catch {
      let failure = error as NSError
      if failure.domain == NSCocoaErrorDomain && failure.code == CocoaError.fileReadNoSuchFile.rawValue { return 0 }
      throw HomeCaptureStoreError.storage
    }
    var rewritten = 0, failures = 0
    for folder in folders where homeCaptureSessionId(folder.lastPathComponent) != nil && isCapturePathContained(folder, in: owner) {
      if Self.active.contains(Self.key(folder)) { continue }
      if let beforeEpochMs {
        let started = (try? readObject(folder.appendingPathComponent("session.json")))?["startedAt"] as? String
        let date = started.flatMap(homeCaptureParseISO) ?? (try? folder.resourceValues(forKeys: [.creationDateKey]).creationDate)
        if let date, date.timeIntervalSince1970 * 1000 >= beforeEpochMs { continue }
      }
      guard let names = try? FileManager.default.contentsOfDirectory(atPath: folder.path) else { failures += 1; continue }
      for name in names where name.hasPrefix("room-") && isHomeCaptureFileName(name) {
        let url = folder.appendingPathComponent(name)
        guard isCapturePathContained(url, in: folder) else { continue }
        do {
          var room = try readObject(url)
          guard room["uploaded"] as? Bool != true, room["removed"] as? Bool != true, let marks = room["marks"] else { continue }
          guard let stripped = Self.strippedMarks(marks) else {
            room.removeValue(forKey: "marks") // not a marks object: unusable, and it may hold anything
            try write(room, to: url); rewritten += 1
            continue
          }
          if NSDictionary(dictionary: stripped).isEqual(to: marks as? [String: Any] ?? [:]) { continue }
          room["marks"] = stripped
          try write(room, to: url); rewritten += 1
        } catch { failures += 1 }
      }
    }
    if failures > 0 { throw HomeCaptureStoreError.storage }
    return rewritten
  }

  /// The `marks` field without the detector's contribution (nil when `marks` is not an object).
  static func strippedMarks(_ marks: Any) -> [String: Any]? {
    guard var field = marks as? [String: Any] else { return nil }
    let items = (field["items"] as? [Any] ?? []).compactMap { $0 as? [String: Any] }.filter { ($0["origin"] as? String) != "detected" }
    field["items"] = items
    field.removeValue(forKey: "surfaceSuggestions")
    field["rawScanId"] = NSNull()
    field["state"] = "stripped"
    return field
  }

  // MARK: Retention

  static func isExpired(_ startedMillis: Int64, now: Int64) -> Bool {
    startedMillis < now - retentionMillis || startedMillis > now + futureGraceMillis
  }

  func prune(now: Date = Date()) {
    Self.lock.lock(); defer { Self.lock.unlock() }
    pruneLocked(now: now)
  }

  /// Device-wide: sessions older than 14 days (by session.json startedAt, else the folder's creation date) go,
  /// except an active one.
  private func pruneLocked(now: Date = Date()) {
    let nowMillis = Int64(now.timeIntervalSince1970 * 1000)
    guard let owners = try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil,
      options: .skipsHiddenFiles) else { return }
    for owner in owners where homeCaptureMatches(owner.lastPathComponent, "^[a-f0-9]{64}$")
      && isCapturePathContained(owner, in: root) {
      guard let sessions = try? FileManager.default.contentsOfDirectory(at: owner, includingPropertiesForKeys: nil,
        options: .skipsHiddenFiles) else { continue }
      for folder in sessions where homeCaptureSessionId(folder.lastPathComponent) != nil
        && isCapturePathContained(folder, in: owner) && !Self.active.contains(Self.key(folder)) {
        let started = (try? readObject(folder.appendingPathComponent("session.json")))?["startedAt"] as? String
        let date = started.flatMap(homeCaptureParseISO)
          ?? (try? folder.resourceValues(forKeys: [.creationDateKey]).creationDate)
        guard let date else { continue }
        if Self.isExpired(Int64(date.timeIntervalSince1970 * 1000), now: nowMillis) {
          try? FileManager.default.removeItem(at: folder)
        }
      }
    }
  }
}
