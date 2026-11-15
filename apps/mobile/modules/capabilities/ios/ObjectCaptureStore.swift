#if !targetEnvironment(simulator)
import Foundation

struct ObjectCaptureStore {
  let id: UUID
  let folder: URL
  var images: URL { folder.appendingPathComponent("Images", isDirectory: true) }
  var snapshots: URL { folder.appendingPathComponent("Snapshots", isDirectory: true) }
  var model: URL { folder.appendingPathComponent("Models/model.usdz") }
  /// OC-06 06c: the reference frames kept beside the scan (ObjectCaptureEvidence.swift), with consent only.
  var evidence: URL { folder.appendingPathComponent(ObjectCaptureEvidenceLimits.folder, isDirectory: true) }
  private var metaFile: URL { folder.appendingPathComponent("meta.json") }

  init(id: UUID) throws {
    self.id = id
    folder = try objectCaptureRoot().appendingPathComponent(id.uuidString, isDirectory: true)
    guard isCapturePathContained(folder, in: try objectCaptureRoot()) else { throw CaptureFileError.notFound }
    for child in [images, snapshots, model, evidence, folder.appendingPathComponent("meta.json")] {
      guard isCapturePathContained(child, in: folder) else { throw CaptureFileError.notFound }
    }
  }

  static func existing(_ captureId: String) throws -> ObjectCaptureStore {
    let store = try ObjectCaptureStore(id: captureUUID(captureId))
    guard FileManager.default.fileExists(atPath: store.folder.appendingPathComponent("meta.json").path) else {
      throw CaptureFileError.notFound
    }
    return store
  }

  func create(meta: [String: String]) throws {
    guard ["productId", "productName", "vendorId"].allSatisfy({ !(meta[$0] ?? "").isEmpty }) else {
      throw CaptureFileError.invalidMeta
    }
    let fm = FileManager.default
    try fm.createDirectory(at: folder, withIntermediateDirectories: true)
    var excluded = folder
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try excluded.setResourceValues(values)
    do {
      for path in [images, snapshots, model.deletingLastPathComponent()] {
        try fm.createDirectory(at: path, withIntermediateDirectories: true)
      }
      let record = ["productId": meta["productId"]!, "productName": meta["productName"]!,
                    "vendorId": meta["vendorId"]!, "createdAt": ISO8601DateFormatter().string(from: Date())]
      try JSONSerialization.data(withJSONObject: record).write(to: folder.appendingPathComponent("meta.json"), options: .atomic)
    } catch {
      try? discard()
      throw error
    }
  }

  var imageCount: Int {
    guard let entries = try? FileManager.default.contentsOfDirectory(at: images,
      includingPropertiesForKeys: [.isRegularFileKey], options: .skipsHiddenFiles) else { return 0 }
    return entries.filter {
      isCapturePathContained($0, in: images) && ["heic", "heif", "jpg", "jpeg", "png"].contains($0.pathExtension.lowercased()) &&
        (try? $0.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
    }.count
  }

  // Raw folders are removed only after processingComplete. A file left by a killed session
  // must be reconstructed again rather than offered for upload as a completed model.
  var hasCompletedModel: Bool {
    !FileManager.default.fileExists(atPath: images.path) &&
      !FileManager.default.fileExists(atPath: snapshots.path) && (try? modelResult()) != nil
  }

  func modelResult() throws -> [String: Any] {
    let values = try model.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
    guard values.isRegularFile == true, let bytes = values.fileSize, bytes > 0 else { throw CaptureFileError.notFound }
    return ["uri": model.absoluteString, "bytes": bytes]
  }

  func discard() throws { try FileManager.default.removeItem(at: folder) }

  // meta.json stays `[String: String]`: `list()` parses it as that, and a file it cannot parse is pruned.
  var meta: [String: String]? { record.values }
  /// The record and whether it was read: a file that is missing or unreadable is not "unparseable" (retention rule).
  var record: (state: ObjectCaptureRecordState, values: [String: String]?) {
    guard let data = try? Data(contentsOf: metaFile) else { return (.missing, nil) }
    guard let values = (try? JSONSerialization.jsonObject(with: data)) as? [String: String] else { return (.unparseable, nil) }
    return (.parsed, values)
  }
  /// The newest change of the folder, its record and its direct children.
  var lastModifiedAt: Date? {
    let children = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
    return ([folder] + children).compactMap { try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate }.max()
  }
  static let evidenceOwnerKeys = ["evidenceUserId", "evidenceConsentVersion", "evidenceGrantedAt"]
  var evidenceFiles: [[String: Any]] { objectCaptureEvidenceFiles(folder: folder) }
  var hasEvidence: Bool { FileManager.default.fileExists(atPath: evidence.path) }

  /// Frames for `userId`: kept when they are that user's, replaced when they are someone else's, selected from `Images/`
  /// when there are none. Never throws; without frames the scan goes on as before. Not on the main thread (it decodes images).
  func prepareEvidence(userId: String, consentVersion: String, grantedAt: String) {
    guard !userId.isEmpty, var record = meta else { return }
    if hasEvidence {
      // The same user's frames under the same grant stay. Another user's, or frames of a grant that was withdrawn and
      // given again, are replaced.
      if record["evidenceUserId"] == userId && record["evidenceGrantedAt"] == grantedAt { return }
      guard (try? removeEvidence()) != nil else { return }
      record = meta ?? record
    }
    // The owner is on record before any frame exists, so frames are never on disk without one (a kill in between
    // leaves an owner without frames, which is harmless).
    record["evidenceUserId"] = userId
    record["evidenceConsentVersion"] = consentVersion
    record["evidenceGrantedAt"] = grantedAt
    guard (try? JSONSerialization.data(withJSONObject: record).write(to: metaFile, options: .atomic)) != nil else { return }
    if selectObjectCaptureEvidence(images: images, folder: folder) == 0 { try? removeEvidence() }
  }

  /// OC-07 07e: what the phone shot (`objectCaptureFactsRecord`), merged into the record. Never throws: without it the
  /// server reads "unknown".
  func recordCaptureFacts(_ facts: [String: String]) {
    guard var record = meta else { return }
    for key in objectCaptureFactKeys { record[key] = facts[key] }
    _ = try? JSONSerialization.data(withJSONObject: record).write(to: metaFile, options: .atomic)
  }

  /// Deletes the frames and their owner's record; the images and the model stay.
  func removeEvidence() throws {
    let fm = FileManager.default
    for url in [evidence, folder.appendingPathComponent(ObjectCaptureEvidenceLimits.temporaryFolder, isDirectory: true)]
    where fm.fileExists(atPath: url.path) { try fm.removeItem(at: url) }
    guard var record = meta, Self.evidenceOwnerKeys.contains(where: { record[$0] != nil }) else { return }
    for key in Self.evidenceOwnerKeys { record[key] = nil }
    try JSONSerialization.data(withJSONObject: record).write(to: metaFile, options: .atomic)
  }

  /// OC-06 06c-2: after the model was accepted and while the frames still wait: everything but `Evidence/` and `meta.json` goes.
  func trimToEvidence() throws {
    let fm = FileManager.default
    for url in try fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
    where url.lastPathComponent != ObjectCaptureEvidenceLimits.folder && url.lastPathComponent != "meta.json" {
      try fm.removeItem(at: url)
    }
  }
  func removeRawImages() throws {
    for url in [images, snapshots] where FileManager.default.fileExists(atPath: url.path) {
      try FileManager.default.removeItem(at: url)
    }
  }

  /// `sizes: false` leaves `bytes` at 0: the housekeeping list runs on every return to the foreground and must not walk
  /// every file of every capture on the main queue.
  static func list(sizes: Bool = true) throws -> [[String: Any]] {
    let root = try objectCaptureRoot()
    guard FileManager.default.fileExists(atPath: root.path) else { return [] }
    let entries = try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: [.isDirectoryKey])
    let now = Date()
    return entries.compactMap { url -> [String: Any]? in
      guard let id = UUID(uuidString: url.lastPathComponent), let store = try? ObjectCaptureStore(id: id) else { return nil }
      // OC-06 local retention (see shouldPruneObjectCapture). Callers hold no capture or reconstruction while listing
      // (BUSY otherwise), and a folder that changed within the last hour is left alone in any case.
      let read = store.record
      let folderCreatedAt = try? store.folder.resourceValues(forKeys: [.creationDateKey]).creationDate
      if shouldPruneObjectCapture(record: read.state, createdAt: read.values?["createdAt"], folderCreatedAt: folderCreatedAt,
                                  lastModifiedAt: store.lastModifiedAt, now: now) { try? store.discard(); return nil }
      // A leftover of a killed selection, and frames nobody is on record for, can never be sent: they go here.
      try? FileManager.default.removeItem(at: store.folder.appendingPathComponent(ObjectCaptureEvidenceLimits.temporaryFolder, isDirectory: true))
      if store.hasEvidence, read.state == .parsed, (read.values?["evidenceUserId"] ?? "").isEmpty { try? store.removeEvidence() }
      guard let record = read.values, let createdAt = record["createdAt"], let productId = record["productId"],
        let productName = record["productName"], let vendorId = record["vendorId"] else { return nil }
      var bytes = 0
      if sizes, let iterator = FileManager.default.enumerator(at: store.folder, includingPropertiesForKeys: [.fileSizeKey, .isRegularFileKey], options: []) {
        for case let file as URL in iterator where isCapturePathContained(file, in: store.folder) {
          if let values = try? file.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey]), values.isRegularFile == true {
            bytes += values.fileSize ?? 0
          }
        }
      }
      var meta = ["productId": productId, "productName": productName, "vendorId": vendorId]
      for key in evidenceOwnerKeys + objectCaptureFactKeys { if let value = record[key] { meta[key] = value } }
      let evidence = store.evidenceFiles
      return ["captureId": id.uuidString, "imageCount": store.imageCount, "hasModel": store.hasCompletedModel,
              "bytes": bytes, "createdAt": createdAt, "meta": meta, "evidenceCount": evidence.count, "evidence": evidence]
    }.sorted { ($0["createdAt"] as? String ?? "") > ($1["createdAt"] as? String ?? "") }
  }
}
#endif
