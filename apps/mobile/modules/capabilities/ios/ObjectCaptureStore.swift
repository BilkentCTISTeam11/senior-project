#if !targetEnvironment(simulator)
import Foundation

struct ObjectCaptureStore {
  let id: UUID
  let folder: URL
  var images: URL { folder.appendingPathComponent("Images", isDirectory: true) }
  var snapshots: URL { folder.appendingPathComponent("Snapshots", isDirectory: true) }
  var model: URL { folder.appendingPathComponent("Models/model.usdz") }

  init(id: UUID) throws {
    self.id = id
    folder = try objectCaptureRoot().appendingPathComponent(id.uuidString, isDirectory: true)
    guard isCapturePathContained(folder, in: try objectCaptureRoot()) else { throw CaptureFileError.notFound }
    for child in [images, snapshots, model, folder.appendingPathComponent("meta.json")] {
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
  func removeRawImages() throws {
    for url in [images, snapshots] where FileManager.default.fileExists(atPath: url.path) {
      try FileManager.default.removeItem(at: url)
    }
  }

  static func list() throws -> [[String: Any]] {
    let root = try objectCaptureRoot()
    guard FileManager.default.fileExists(atPath: root.path) else { return [] }
    let entries = try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: [.isDirectoryKey])
    return entries.compactMap { url -> [String: Any]? in
      guard let id = UUID(uuidString: url.lastPathComponent), let store = try? ObjectCaptureStore(id: id),
        let data = try? Data(contentsOf: store.folder.appendingPathComponent("meta.json")),
        let record = (try? JSONSerialization.jsonObject(with: data)) as? [String: String],
        let createdAt = record["createdAt"], let productId = record["productId"],
        let productName = record["productName"], let vendorId = record["vendorId"] else { return nil }
      var bytes = 0
      if let iterator = FileManager.default.enumerator(at: store.folder, includingPropertiesForKeys: [.fileSizeKey, .isRegularFileKey], options: []) {
        for case let file as URL in iterator where isCapturePathContained(file, in: store.folder) {
          if let values = try? file.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey]), values.isRegularFile == true {
            bytes += values.fileSize ?? 0
          }
        }
      }
      return ["captureId": id.uuidString, "imageCount": store.imageCount, "hasModel": store.hasCompletedModel,
              "bytes": bytes, "createdAt": createdAt, "meta": ["productId": productId, "productName": productName, "vendorId": vendorId]]
    }.sorted { ($0["createdAt"] as? String ?? "") > ($1["createdAt"] as? String ?? "") }
  }
}
#endif
