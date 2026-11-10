import CryptoKit
import Foundation

/// M9-1b1 object-crop sidecar (test accounts behind ROOM_DETECTOR only). It lives outside `room-scans/`, so
/// `RoomScanStore.list/fileURL` and the raw-scan share never see it:
///   Application Support/object-crops-tmp/<session>/<liveObjectId>/<bin>.jpg           (during a scan)
///   Application Support/object-crops-tmp/<session>/<liveObjectId>/g-<slot>.jpg        (M9-1c2 GEN views, slot q0-q3 / s0-s1)
///   Application Support/object-crops/<sha256(owner)>/<scanId>/<processedObjectId>/<n>.jpg + gen-<n>.jpg + manifest.json
/// A detector cluster uses its clusterId as both ids; its manifest row carries `sourceId` "det:<clusterId>".
/// Both roots use `.complete` protection and are excluded from backup. Directories are created only on the first write.
/// Lock order: RoomScanStore's lock may be held when this store's lock is taken, never the reverse.
enum RoomCropStore {
  static let tmpName = "object-crops-tmp"
  static let rootName = "object-crops"
  static let manifestReserve = RoomGenLimits.manifestReserve
  private static let lock = NSLock()
  private static var activeSessions = Set<String>()

  struct Crop {
    let bin: Int
    let meta: [String: Any]
  }
  /// One GEN view: `slot` names its tmp file, `meta` is the per-view metadata without `file`/`index`.
  struct GenCrop {
    let slot: String
    let quadrant: Int
    let score: Float
    let meta: [String: Any]
  }
  struct Object {
    let liveId: String
    let processedId: String
    let crops: [Crop]
    var gen: [GenCrop] = []
    /// Detector clusters only: "det:<clusterId>".
    var sourceId: String? = nil
    var coveredQuadrants: [Int] = []
    /// M9-1f: "surface" for a lane cluster (thumbnails of a suggestion with no box; never uploaded). Its sourceId is "det:<clusterId>".
    var lane: String? = nil
  }

  static func supportDirectory() throws -> URL {
    try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
  }
  static func ownerFolderName(_ ownerKey: String) throws -> String {
    try RoomScanStore.validateOwner(ownerKey)
    return SHA256.hash(data: Data(ownerKey.utf8)).map { String(format: "%02x", $0) }.joined()
  }
  static func validId(_ value: String) -> Bool { UUID(uuidString: value) != nil && value.count == 36 }
  static func validScanId(_ value: String) -> Bool { RoomScanStore.parseName(value + ".json") != nil }

  /// Active scan sessions survive the stale-tmp sweep (app start, RoomScanStore.prune).
  static func register(session: String) { lock.lock(); activeSessions.insert(session); lock.unlock() }
  static func unregister(session: String) { lock.lock(); activeSessions.remove(session); lock.unlock() }

  private static func child(_ parent: URL, _ name: String) throws -> URL {
    let url = parent.appendingPathComponent(name, isDirectory: true)
    guard isCapturePathContained(url, in: parent) else { throw RoomScanStoreError.notFound }
    return url
  }
  private static func makeDirectory(_ url: URL, excludeFromBackup: Bool = false) throws {
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.complete])
    if excludeFromBackup {
      var target = url, values = URLResourceValues()
      values.isExcludedFromBackup = true
      try target.setResourceValues(values)
    }
  }
  private static func removeIfPresent(_ url: URL) throws {
    do { try FileManager.default.removeItem(at: url) }
    catch {
      let failure = error as NSError
      if failure.domain == NSCocoaErrorDomain && failure.code == CocoaError.fileNoSuchFile.rawValue { return }
      throw error
    }
  }
  private static func names(_ folder: URL) -> [String] {
    (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
  }

  /// Writes one tmp crop; creates the tmp root (protected, no backup) on the first crop of the device.
  static func writeTmp(base: URL, session: String, liveId: String, bin: Int, data: Data) throws {
    guard validId(session), validId(liveId), (0..<RoomCropLimits.bins).contains(bin) else { throw RoomScanStoreError.notFound }
    let root = try child(base, tmpName)
    if !FileManager.default.fileExists(atPath: root.path) { try makeDirectory(root, excludeFromBackup: true) }
    let folder = try child(child(root, session), liveId)
    try makeDirectory(folder)
    let url = folder.appendingPathComponent("\(bin).jpg")
    guard isCapturePathContained(url, in: folder) else { throw RoomScanStoreError.notFound }
    try data.write(to: url, options: [.atomic, .completeFileProtection])
  }

  /// Writes one tmp GEN view (`slot` q0-q3 or s0-s1).
  static func writeTmpGen(base: URL, session: String, liveId: String, slot: String, data: Data) throws {
    guard validId(session), validId(liveId), RoomGenSlots.validSlot(slot), data.count <= RoomGenLimits.maxBytes else { throw RoomScanStoreError.notFound }
    let root = try child(base, tmpName)
    if !FileManager.default.fileExists(atPath: root.path) { try makeDirectory(root, excludeFromBackup: true) }
    let folder = try child(child(root, session), liveId)
    try makeDirectory(folder)
    let url = folder.appendingPathComponent("g-\(slot).jpg")
    guard isCapturePathContained(url, in: folder) else { throw RoomScanStoreError.notFound }
    try data.write(to: url, options: [.atomic, .completeFileProtection])
  }
  private static func fileSize(_ url: URL) -> Int { (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0 }

  /// Moves the matched objects' tmp crops into the owner's scan folder with a manifest, then clears the session tmp.
  @discardableResult
  static func commit(base: URL, session: String, ownerKey: String, scanId: String, objects: [Object], extra: [String: Any]) throws -> Int {
    guard validId(session), validScanId(scanId) else { throw RoomScanStoreError.notFound }
    let owner = try ownerFolderName(ownerKey)
    lock.lock(); defer { lock.unlock() }
    let tmp = try child(child(base, tmpName), session)
    defer { try? removeIfPresent(tmp) }
    let root = try child(base, rootName)
    let scan = try child(child(root, owner), scanId)
    // Sidecar cap: MATCH files stay; the lowest-score GEN views beyond the cap are dropped before anything is moved.
    var fixed = Self.manifestReserve
    for object in objects where validId(object.liveId) && validId(object.processedId) {
      for crop in object.crops {
        let source = try child(tmp, object.liveId).appendingPathComponent("\(crop.bin).jpg")
        if isCapturePathContained(source, in: tmp) { fixed += fileSize(source) }
      }
    }
    var genSizes: [(key: String, bytes: Int, score: Float)] = []
    for object in objects where validId(object.liveId) && validId(object.processedId) {
      for crop in object.gen where RoomGenSlots.validSlot(crop.slot) {
        let source = try child(tmp, object.liveId).appendingPathComponent("g-\(crop.slot).jpg")
        if isCapturePathContained(source, in: tmp), FileManager.default.fileExists(atPath: source.path) {
          genSizes.append((object.liveId + "/" + crop.slot, fileSize(source), crop.score))
        }
      }
    }
    let dropped = roomGenTrim(genSizes, fixedBytes: fixed, cap: RoomGenLimits.sidecarCap)
    var rows: [[String: Any]] = []
    var moved = 0, genMoved = 0
    let genDropped = dropped.count
    for object in objects where validId(object.liveId) && validId(object.processedId) {
      var crops: [[String: Any]] = []
      var folder: URL?
      func targetFolder() throws -> URL {
        if let folder { return folder }
        if moved + genMoved == 0 && !FileManager.default.fileExists(atPath: root.path) { try makeDirectory(root, excludeFromBackup: true) }
        let made = try child(scan, object.processedId)
        try makeDirectory(made)
        folder = made
        return made
      }
      for crop in object.crops.sorted(by: { $0.bin < $1.bin }) {
        let source = try child(tmp, object.liveId).appendingPathComponent("\(crop.bin).jpg")
        guard isCapturePathContained(source, in: tmp), FileManager.default.fileExists(atPath: source.path) else { continue }
        let folder = try targetFolder()
        let name = "\(crops.count).jpg"
        let target = folder.appendingPathComponent(name)
        guard isCapturePathContained(target, in: folder) else { continue }
        try removeIfPresent(target)
        try FileManager.default.moveItem(at: source, to: target)
        var meta = crop.meta
        meta["file"] = object.processedId + "/" + name
        crops.append(meta)
        moved += 1
      }
      var gen: [[String: Any]] = []
      for crop in object.gen where RoomGenSlots.validSlot(crop.slot) && !dropped.contains(object.liveId + "/" + crop.slot) {
        let source = try child(tmp, object.liveId).appendingPathComponent("g-\(crop.slot).jpg")
        guard isCapturePathContained(source, in: tmp), FileManager.default.fileExists(atPath: source.path) else { continue }
        let folder = try targetFolder()
        let name = "gen-\(gen.count).jpg"
        let target = folder.appendingPathComponent(name)
        guard isCapturePathContained(target, in: folder) else { continue }
        try removeIfPresent(target)
        try FileManager.default.moveItem(at: source, to: target)
        var meta = crop.meta
        meta["file"] = object.processedId + "/" + name
        meta["index"] = gen.count
        gen.append(meta)
        genMoved += 1
      }
      if !crops.isEmpty || !gen.isEmpty {
        // Quadrants whose own best view survived the cap trim.
        let keptSlots = Set(object.gen.filter { !dropped.contains(object.liveId + "/" + $0.slot) }.map(\.slot))
        let covered = object.coveredQuadrants.filter { keptSlots.contains(RoomGenSlots.primary($0)) }
        var row: [String: Any] = ["objectId": object.processedId, "crops": crops, "gen": gen, "quadrantsCovered": covered]
        if let sourceId = object.sourceId { row["sourceId"] = sourceId; row["source"] = "DETECTOR" } else { row["source"] = "ROOMPLAN" }
        if let lane = object.lane { row["lane"] = lane }
        rows.append(row)
      }
    }
    guard moved + genMoved > 0 else { return 0 }
    var manifest = extra
    manifest["version"] = 2; manifest["scanId"] = scanId; manifest["objects"] = rows
    manifest["gen"] = ["views": genMoved, "droppedForCap": genDropped, "capBytes": RoomGenLimits.sidecarCap]
    let data = try JSONSerialization.data(withJSONObject: manifest, options: [.sortedKeys])
    try data.write(to: scan.appendingPathComponent("manifest.json"), options: [.atomic, .completeFileProtection])
    return moved + genMoved
  }

  static func discard(base: URL, session: String) {
    guard validId(session), let tmp = try? child(child(base, tmpName), session) else { return }
    lock.lock(); defer { lock.unlock() }
    try? removeIfPresent(tmp)
  }

  static func removeScan(base: URL, ownerKey: String, scanId: String) throws {
    guard validScanId(scanId) else { throw RoomScanStoreError.notFound }
    let owner = try ownerFolderName(ownerKey)
    lock.lock(); defer { lock.unlock() }
    try removeIfPresent(try child(child(child(base, rootName), owner), scanId))
  }

  static func removeOwner(base: URL, ownerKey: String) throws {
    let owner = try ownerFolderName(ownerKey)
    lock.lock(); defer { lock.unlock() }
    try removeIfPresent(try child(child(base, rootName), owner))
  }

  /// Removes sidecars whose raw scan is gone (`keeping`: owner hash -> scan ids still stored) and stale tmp sessions.
  static func sweep(base: URL, keeping: [String: Set<String>], preserving: Set<String> = []) {
    lock.lock(); defer { lock.unlock() }
    if let root = try? child(base, rootName) {
      for owner in names(root) where !preserving.contains(owner) {
        guard let folder = try? child(root, owner) else { continue }
        guard let kept = keeping[owner] else { try? removeIfPresent(folder); continue }
        for scan in names(folder) where !kept.contains(scan) {
          if let url = try? child(folder, scan) { try? removeIfPresent(url) }
        }
      }
    }
    sweepTmpLocked(base: base)
  }

  /// Stale tmp sessions (a crash or kill mid-scan); runs at app start even before any raw scan exists.
  static func sweepTmp(base: URL) { lock.lock(); defer { lock.unlock() }; sweepTmpLocked(base: base) }
  private static func sweepTmpLocked(base: URL) {
    guard let tmp = try? child(base, tmpName) else { return }
    for session in names(tmp) where !activeSessions.contains(session) {
      if let url = try? child(tmp, session) { try? removeIfPresent(url) }
    }
  }

  /// Counts and bytes only, for the acceptance check (crops per object, bins, sidecar size).
  static func stats(base: URL, ownerKey: String, scanId: String) throws -> [String: Any] {
    guard validScanId(scanId) else { throw RoomScanStoreError.notFound }
    let owner = try ownerFolderName(ownerKey)
    lock.lock(); defer { lock.unlock() }
    let scan = try child(child(child(base, rootName), owner), scanId)
    var objects = 0, crops = 0, bytes = 0
    for name in names(scan) {
      let url = try child(scan, name)
      if name == "manifest.json" { bytes += (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0; continue }
      let files = names(url).filter { $0.hasSuffix(".jpg") }
      if !files.isEmpty { objects += 1 }
      crops += files.count
      for file in files { bytes += (try? url.appendingPathComponent(file).resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0 }
    }
    var manifest: Any = NSNull()
    if let data = try? Data(contentsOf: scan.appendingPathComponent("manifest.json")),
      let json = try? JSONSerialization.jsonObject(with: data) { manifest = json }
    return ["objects": objects, "crops": crops, "bytes": bytes, "manifest": manifest]
  }
}
