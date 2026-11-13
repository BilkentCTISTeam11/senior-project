import Foundation
import AppleArchive
import CoreML
import CryptoKit
import System

/// The detector model is never bundled in Release. It is downloaded from our API (a presigned, short-lived link),
/// pinned by version, sha256 and class order, unpacked with our own header checks and compiled on the device.
/// The link is a credential-bearing URL: it is never logged, stored or put in an error.
struct DetectorModelRequest: Sendable, Equatable {
  static let maxBytes: Int64 = 64 * 1024 * 1024
  let version: String
  let sha256: String
  let bytes: Int64
  let classOrderSha256: String
  /// M9-1g: the Core ML compute units this model must be loaded with (registry field, `detectorComputeUnits(named:)`); nil = the default.
  let computeUnits: String?
  let url: URL

  /// Validation runs before any path is built from these values (they come from JS).
  init?(_ value: [String: Any], httpOrigin: URL? = detectorDebugHTTPOrigin()) {
    guard let version = value["version"] as? String, detectorVersionValid(version),
      let sha256 = value["sha256"] as? String, detectorSha256Valid(sha256),
      let classOrder = value["classOrderSha256"] as? String, detectorSha256Valid(classOrder),
      let number = value["bytes"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
      number.doubleValue.isFinite, number.doubleValue == number.doubleValue.rounded(),
      number.doubleValue >= 1, number.doubleValue <= Double(Self.maxBytes),
      let link = value["url"] as? String, link.utf8.count <= 8192, let url = URL(string: link),
      detectorDownloadAllowed(url, httpOrigin: httpOrigin) else { return nil }
    // Optional and additive; an unknown value fails closed (INVALID_REQUEST) instead of silently falling back to `.all`.
    var units: String?
    if let raw = value["computeUnits"], !(raw is NSNull) {
      guard let name = raw as? String, detectorComputeUnits(named: name) != nil else { return nil }
      units = name
    }
    self.version = version; self.sha256 = sha256; self.classOrderSha256 = classOrder; self.computeUnits = units
    self.bytes = Int64(number.doubleValue); self.url = url
  }
  /// Every download uses a freshly presigned link, so the link is not part of the model's identity.
  func sameModel(_ other: DetectorModelRequest) -> Bool { identity == other.identity }
  var identity: String { "\(version)|\(sha256)|\(bytes)|\(classOrderSha256)|\(computeUnits ?? "-")" }
}

/// M9-1g: the registry's compute-unit names (apps/api detector-registry.ts `DETECTOR_COMPUTE_UNITS`); nil for anything else.
func detectorComputeUnits(named name: String) -> MLComputeUnits? {
  switch name {
  case "all": return .all
  case "cpuAndGPU": return .cpuAndGPU
  case "cpuOnly": return .cpuOnly
  case "cpuAndNeuralEngine": return .cpuAndNeuralEngine
  default: return nil
  }
}
/// The compute units a scan loads a model with. A downloaded model's registry value wins in every build (a model that fails parity on
/// the Neural Engine must never run there); otherwise today's behaviour: the DEBUG `gpu` switch gives `cpuAndGPU`, everything else `all`.
func detectorEffectiveComputeUnits(model: String?, mode: RoomDetectorMode) -> (units: MLComputeUnits, name: String, source: String) {
  if let model, let units = detectorComputeUnits(named: model) { return (units, model, "model") }
  return mode == .gpu ? (.cpuAndGPU, "cpuAndGPU", "mode") : (.all, "all", "mode")
}

/// Registry rule `^[a-z0-9][a-z0-9.-]{0,63}$`, checked byte by byte (no regex end-of-line subtleties).
func detectorVersionValid(_ value: String) -> Bool {
  let bytes = Array(value.utf8)
  func allowed(_ b: UInt8) -> Bool { (b >= 0x61 && b <= 0x7a) || (b >= 0x30 && b <= 0x39) }
  guard (1...64).contains(bytes.count), allowed(bytes[0]) else { return false }
  return bytes.dropFirst().allSatisfy { allowed($0) || $0 == 0x2e || $0 == 0x2d }
}
func detectorSha256Valid(_ value: String) -> Bool {
  let bytes = Array(value.utf8)
  return bytes.count == 64 && bytes.allSatisfy { ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x61 && $0 <= 0x66) }
}
/// https only. A Debug build may also use the http dev asset origin (LAN MinIO), like AR Quick Look.
func detectorDownloadAllowed(_ url: URL, httpOrigin: URL?) -> Bool {
  guard !url.isFileURL, let host = url.host, !host.isEmpty, url.user == nil, url.password == nil else { return false }
  if url.scheme?.lowercased() == "https" { return true }
  guard url.scheme?.lowercased() == "http", let origin = httpOrigin, origin.scheme == "http" else { return false }
  return host.lowercased() == origin.host?.lowercased() && url.port == origin.port
}
/// Redirects stay on the presigned host (https), or on the Debug dev origin.
func detectorRedirectAllowed(_ url: URL, original: URL, httpOrigin: URL?) -> Bool {
  guard detectorDownloadAllowed(url, httpOrigin: httpOrigin) else { return false }
  guard url.scheme?.lowercased() == "https" else { return true } // http passed only as the DEBUG dev origin
  return original.scheme?.lowercased() == "https" && url.host?.lowercased() == original.host?.lowercased() && url.port == original.port
}
func detectorDebugHTTPOrigin() -> URL? {
  #if DEBUG
  guard let configured = Bundle.main.object(forInfoDictionaryKey: "KeyifARAssetOrigin") as? String else { return nil }
  return URL(string: configured)
  #else
  return nil
  #endif
}
/// The model's own class order must equal the order pinned by the endpoint; otherwise MODEL_CONTRACT.
func detectorClassOrderMatches(_ description: MLModelDescription, pin: String) -> Bool {
  let meta = description.metadata[.creatorDefinedKey] as? [String: String] ?? [:]
  return detectorSha256Valid(pin) && meta["class_order_sha256"] == pin
}

struct DetectorModelStatus: Sendable, Equatable {
  enum State: String, Sendable { case ready, downloading, missing, error }
  let state: State
  var version: String?
  var code: String?
  var json: [String: Any] {
    var value: [String: Any] = ["state": state.rawValue]
    if let version { value["version"] = version }
    if let code { value["code"] = code }
    return value
  }
}
struct DetectorModelFailure: Error { let code: String }
/// Local disk trouble (full, quota, read-only, I/O), anywhere in the error's underlying chain. It is STORAGE_FAILED,
/// which is never remembered: the next sync tries again once space is free.
func detectorIsStorageError(_ error: Error) -> Bool {
  if let errno = error as? Errno { return [.noSpace, .diskQuotaExceeded, .ioError, .readOnlyFileSystem].contains(errno) }
  var current: NSError? = error as NSError
  var depth = 0
  while let value = current, depth < 8 {
    if value.domain == NSPOSIXErrorDomain, [ENOSPC, EDQUOT, EIO, EROFS].contains(Int32(value.code)) { return true }
    if value.domain == NSCocoaErrorDomain, [NSFileWriteOutOfSpaceError, NSFileWriteVolumeReadOnlyError].contains(value.code) { return true }
    current = value.userInfo[NSUnderlyingErrorKey] as? NSError
    depth += 1
  }
  return false
}
/// A write of our own during unpack: an existing path means a duplicate entry (the archive's fault); anything else
/// (no space, permissions, I/O) is local storage.
func detectorWriteFailure(_ error: Error) -> DetectorModelFailure {
  if let failure = error as? DetectorModelFailure { return failure }
  if (error as? Errno) == .fileExists { return DetectorModelFailure(code: "ARCHIVE_INVALID") }
  let value = error as NSError
  if value.domain == NSCocoaErrorDomain, value.code == NSFileWriteFileExistsError { return DetectorModelFailure(code: "ARCHIVE_INVALID") }
  if value.domain == NSPOSIXErrorDomain, value.code == Int(EEXIST) { return DetectorModelFailure(code: "ARCHIVE_INVALID") }
  return DetectorModelFailure(code: "STORAGE_FAILED")
}

/// Phone-side unpack caps; make_model_bundle.py enforces the same numbers on the Mac.
struct DetectorArchiveLimits: Sendable {
  var entries = 200
  var totalBytes: Int64 = 128 * 1024 * 1024
  var fileBytes: Int64 = 64 * 1024 * 1024
}

/// Path rule for archive entries (the system decoder also refuses unsafe paths; this does not rely on it).
func detectorArchivePathComponents(_ path: String) -> [String]? {
  guard path.utf8.count <= 1024, !path.contains("\0") else { return nil }
  let components = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
  guard components.count <= 32, components.first == "RenodaDetector.mlpackage",
    components.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }) else { return nil }
  return components
}

/// Decodes the Apple Archive header by header instead of trusting `extractStream`: only directories and regular
/// files under `RenodaDetector.mlpackage/`, no empty, `.` or `..` components, and every byte count is capped before
/// anything is read. Files are created exclusively, without following links, with our own permissions.
func detectorUnpackArchive(_ archive: URL, into destination: URL, limits: DetectorArchiveLimits = DetectorArchiveLimits()) throws -> URL {
  let descriptor: FileDescriptor
  do { descriptor = try FileDescriptor.open(FilePath(archive.path), .readOnly, options: [.noFollow]) }
  catch { throw DetectorModelFailure(code: "ARCHIVE_INVALID") }
  defer { try? descriptor.close() }
  return try detectorUnpackArchive(descriptor, into: destination, limits: limits)
}
/// Decodes from an already open descriptor (the one whose bytes were hashed), from its current offset.
func detectorUnpackArchive(_ archive: FileDescriptor, into destination: URL, limits: DetectorArchiveLimits = DetectorArchiveLimits()) throws -> URL {
  let invalid = DetectorModelFailure(code: "ARCHIVE_INVALID")
  let manager = FileManager.default
  guard let file = ArchiveByteStream.fileStream(fd: archive, automaticClose: false) else { throw invalid }
  defer { try? file.close() }
  guard let decompressed = ArchiveByteStream.decompressionStream(readingFrom: file) else { throw invalid }
  defer { try? decompressed.close() }
  guard let decoder = ArchiveStream.decodeStream(readingFrom: decompressed) else { throw invalid }
  defer { try? decoder.close() }
  let root = "RenodaDetector.mlpackage"
  let typeKey = ArchiveHeader.FieldKey("TYP"), pathKey = ArchiveHeader.FieldKey("PAT"), dataKey = ArchiveHeader.FieldKey("DAT")
  var entries = 0
  var total: Int64 = 0
  let chunk = UnsafeMutableRawBufferPointer.allocate(byteCount: 1 << 20, alignment: 16)
  defer { chunk.deallocate() }
  do {
    while let header = try decoder.readHeader() {
      entries += 1
      guard entries <= limits.entries,
        case .uint(_, let type)? = header.field(forKey: typeKey),
        case .string(_, let path)? = header.field(forKey: pathKey),
        let components = detectorArchivePathComponents(path),
        entries > 1 || (path == root && type == UInt64(ArchiveHeader.EntryType.directory.rawValue)) else { throw invalid }
      // Only DAT may carry bytes: xattr, ACL or unknown blobs are refused whatever their size.
      guard header.allSatisfy({ field in
        if case .blob(let key, _, _) = field { return key == dataKey }
        return true
      }) else { throw invalid }
      let target = components.reduce(destination) { $0.appendingPathComponent($1) }
      guard isCapturePathContained(target, in: destination) else { throw invalid }
      var size: Int64 = 0
      if let data = header.field(forKey: dataKey) {
        guard case .blob(_, let blobSize, _) = data, blobSize <= UInt64(limits.fileBytes) else { throw invalid }
        size = Int64(blobSize)
      }
      switch type {
      case UInt64(ArchiveHeader.EntryType.directory.rawValue):
        guard size == 0 else { throw invalid }
        do {
          try manager.createDirectory(at: target, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o755])
        } catch { throw detectorWriteFailure(error) }
      case UInt64(ArchiveHeader.EntryType.regularFile.rawValue):
        total += size
        var isDirectory: ObjCBool = false
        guard total <= limits.totalBytes,
          manager.fileExists(atPath: target.deletingLastPathComponent().path, isDirectory: &isDirectory),
          isDirectory.boolValue else { throw invalid }
        let output: FileDescriptor
        do {
          output = try FileDescriptor.open(FilePath(target.path), .writeOnly,
            options: [.create, .exclusiveCreate, .noFollow], permissions: FilePermissions(rawValue: 0o644))
        } catch { throw detectorWriteFailure(error) }
        try output.closeAfter {
          var remaining = Int(size)
          while remaining > 0 {
            let part = UnsafeMutableRawBufferPointer(rebasing: chunk[0..<min(remaining, chunk.count)])
            do { try decoder.readBlob(key: dataKey, into: part) } catch { throw invalid }
            do { _ = try output.writeAll(UnsafeRawBufferPointer(part)) } catch { throw detectorWriteFailure(error) }
            remaining -= part.count
          }
        }
      default: throw invalid // links, devices, fifos and metadata entries
      }
    }
  } catch let failure as DetectorModelFailure { throw failure } catch { throw invalid }
  guard entries > 0 else { throw invalid }
  return destination.appendingPathComponent(root, isDirectory: true)
}

func detectorFileSha256(_ url: URL) throws -> String {
  let descriptor = try FileDescriptor.open(FilePath(url.path), .readOnly, options: [.noFollow])
  defer { try? descriptor.close() }
  return try detectorSha256(descriptor)
}
/// Hashes from the start to the end of the descriptor, then rewinds it for decoding.
func detectorSha256(_ descriptor: FileDescriptor) throws -> String {
  var hasher = SHA256()
  let buffer = UnsafeMutableRawBufferPointer.allocate(byteCount: 1 << 20, alignment: 16)
  defer { buffer.deallocate() }
  _ = try descriptor.seek(offset: 0, from: .start)
  while true {
    let count = try descriptor.read(into: buffer)
    if count == 0 { break }
    hasher.update(bufferPointer: UnsafeRawBufferPointer(rebasing: buffer[0..<count]))
  }
  _ = try descriptor.seek(offset: 0, from: .start)
  return hasher.finalize().map { String(format: "%02x", $0) }.joined()
}

/// Folders a running scan has loaded. Cleanup never removes them; the next sync does (clear() still removes all).
enum DetectorModelLease {
  private static let lock = NSLock()
  nonisolated(unsafe) private static var held: [String: Int] = [:]
  /// Looks up and leases in one step, so a concurrent publish cannot remove the folder in between.
  static func acquire(in root: URL?, version: String?) -> DetectorCachedModel? {
    lock.lock(); defer { lock.unlock() }
    guard let model = DetectorModelStore.cachedModel(in: root, version: version) else { return nil }
    held[model.sha256, default: 0] += 1
    return model
  }
  static func release(_ sha256: String) {
    lock.lock(); defer { lock.unlock() }
    if let count = held[sha256] { held[sha256] = count > 1 ? count - 1 : nil }
  }
  /// Publishes `staged` as `destination` in one locked step, unless a scan holds the destination: then nothing
  /// changes and the caller reports IN_USE (not remembered; the next sync retries).
  static func replace(staged: URL, destination: URL) throws -> Bool {
    lock.lock(); defer { lock.unlock() }
    guard held[destination.lastPathComponent] == nil else { return false }
    if FileManager.default.fileExists(atPath: destination.path) { try FileManager.default.removeItem(at: destination) }
    try FileManager.default.moveItem(at: staged, to: destination)
    return true
  }
  /// Removes one model folder unless a scan holds it; false when it is held.
  @discardableResult
  static func removeIfUnheld(_ folder: URL) -> Bool {
    lock.lock(); defer { lock.unlock() }
    guard held[folder.lastPathComponent] == nil else { return false }
    try? FileManager.default.removeItem(at: folder)
    return true
  }
  static func removeUnheld(in root: URL, keep: String) {
    lock.lock(); defer { lock.unlock() }
    for name in (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? [] where name != keep && held[name] == nil {
      try? FileManager.default.removeItem(at: root.appendingPathComponent(name))
    }
  }
}

struct DetectorCachedModel: Sendable {
  let url: URL
  let version: String
  let sha256: String
  let classOrderSha256: String
  /// M9-1g: from the pin file; nil for a model cached before the field existed (= the default).
  var computeUnits: String? = nil
}

/// Downloads `request.url` to `destination`; returns nil on success or an error code.
typealias DetectorModelFetch = @Sendable (DetectorModelRequest, URL) async -> String?

/// Single-flight model store: one download/unpack/compile at a time; `clear()` cancels it and removes the cache.
actor DetectorModelStore {
  static let shared = DetectorModelStore()
  private let root: @Sendable () throws -> URL
  private let fetch: DetectorModelFetch
  private let computeUnits: MLComputeUnits
  private let limits: DetectorArchiveLimits
  private var flight: (request: DetectorModelRequest, generation: Int, task: Task<DetectorModelStatus, Never>)?
  private var generation = 0
  private var failure: (version: String, code: String)?
  private var warmed: Set<String> = []
  /// Failures of the archive itself, per model identity, for the life of the process: the same registry entry is
  /// never downloaded again; a fixed entry (new sha256) is.
  private var terminal: [String: String] = [:]
  static let terminalCodes: Set<String> = ["SHA_MISMATCH", "SIZE_MISMATCH", "ARCHIVE_INVALID", "COMPILE_FAILED", "MODEL_CONTRACT"]

  init(root: @escaping @Sendable () throws -> URL = { try DetectorModelStore.defaultRoot(create: true) },
       fetch: @escaping DetectorModelFetch = { request, file in await DetectorModelDownload.fetch(request, to: file) },
       computeUnits: MLComputeUnits = .all, limits: DetectorArchiveLimits = DetectorArchiveLimits()) {
    self.root = root; self.fetch = fetch; self.computeUnits = computeUnits; self.limits = limits
    // A crash can leave a staging folder (archive or partial unpack); no flight exists yet in this process.
    if let folder = try? root() {
      for name in (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [] where name.hasPrefix(".staging-") {
        try? FileManager.default.removeItem(at: folder.appendingPathComponent(name))
      }
    }
  }

  static func defaultRoot(create: Bool) throws -> URL {
    let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                             appropriateFor: nil, create: create)
    var root = support.appendingPathComponent("detector", isDirectory: true)
    guard isCapturePathContained(root, in: support) else { throw DetectorModelFailure(code: "STORAGE_FAILED") }
    if create {
      try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      var values = URLResourceValues(); values.isExcludedFromBackup = true
      try root.setResourceValues(values)
    }
    return root
  }

  /// The newest complete cache entry (optionally of one version). Read-only and safe off the actor: entries
  /// appear by one atomic directory rename, with the pin file already inside.
  static func cachedModel(in root: URL?, version: String? = nil) -> DetectorCachedModel? {
    guard let root, let names = try? FileManager.default.contentsOfDirectory(atPath: root.path) else { return nil }
    let models = names.filter(detectorSha256Valid).compactMap { name -> (DetectorCachedModel, Date)? in
      let folder = root.appendingPathComponent(name, isDirectory: true)
      let model = folder.appendingPathComponent("RenodaDetector.mlmodelc", isDirectory: true)
      var isDirectory: ObjCBool = false
      guard FileManager.default.fileExists(atPath: model.path, isDirectory: &isDirectory), isDirectory.boolValue,
        let data = try? Data(contentsOf: folder.appendingPathComponent("model.json")), data.count <= 4096,
        let pin = try? JSONSerialization.jsonObject(with: data) as? [String: String],
        let pinnedVersion = pin["version"], detectorVersionValid(pinnedVersion), pin["sha256"] == name,
        let classOrder = pin["classOrderSha256"], detectorSha256Valid(classOrder),
        pin["computeUnits"].map({ detectorComputeUnits(named: $0) != nil }) ?? true,
        version == nil || version == pinnedVersion else { return nil }
      let created = (try? folder.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
      return (DetectorCachedModel(url: model, version: pinnedVersion, sha256: name, classOrderSha256: classOrder, computeUnits: pin["computeUnits"]), created)
    }
    return models.max { $0.1 < $1.1 }?.0
  }

  func status() -> DetectorModelStatus {
    if let flight { return DetectorModelStatus(state: .downloading, version: flight.request.version) }
    if let failure { return DetectorModelStatus(state: .error, version: failure.version, code: failure.code) }
    if let cached = Self.cachedModel(in: try? root()) { return DetectorModelStatus(state: .ready, version: cached.version) }
    return DetectorModelStatus(state: .missing)
  }

  func ensure(_ request: DetectorModelRequest) async -> DetectorModelStatus {
    if let flight, flight.request.sameModel(request) { return await flight.task.value }
    if let code = terminal[request.identity] {
      if flight == nil { failure = (request.version, code) }
      return DetectorModelStatus(state: .error, version: request.version, code: code)
    }
    flight?.task.cancel()
    generation += 1
    let current = generation
    let task = Task { await self.install(request, generation: current) }
    flight = (request, current, task)
    return await task.value
  }

  /// Cancels any download or compile and removes every cached model (kill switch, sign-out, account switch).
  func clear() {
    generation += 1
    flight?.task.cancel(); flight = nil; failure = nil; warmed.removeAll()
    if let folder = try? root() { try? FileManager.default.removeItem(at: folder) }
  }

  private func install(_ request: DetectorModelRequest, generation current: Int) async -> DetectorModelStatus {
    var status = DetectorModelStatus(state: .ready, version: request.version)
    do {
      let folder = try root()
      let model: URL
      if let cached = Self.cachedModel(in: folder, version: request.version), cached.sha256 == request.sha256,
        cached.classOrderSha256 == request.classOrderSha256, cached.computeUnits == request.computeUnits {
        model = cached.url
      } else {
        // The same archive under another pin is never trusted: it is rebuilt in staging and checked against the new
        // pin. The existing folder stays until `publish` replaces it under the lease lock, so a failed download
        // never destroys the only usable cache and a scan's folder is never removed.
        let existing = folder.appendingPathComponent(request.sha256, isDirectory: true)
        do {
          let staged = try await Self.prepare(request, root: folder, fetch: fetch, limits: limits)
          model = try publish(staged, request: request, root: folder, generation: current)
        } catch let failure as DetectorModelFailure where Self.terminalCodes.contains(failure.code) && generation == current {
          // The archive is refused for this pin: an older copy under another pin goes too, unless a scan holds it.
          DetectorModelLease.removeIfUnheld(existing)
          throw failure
        }
      }
      // Once per process, from the final path: re-check the pin and pre-warm (the first Neural Engine load ~3 s) with the units
      // the scan will use (the registry's, M9-1g, else the store's).
      let loadUnits = request.computeUnits.flatMap(detectorComputeUnits(named:)) ?? computeUnits
      // Keyed by sha and units: the same archive pre-warmed with other units is not warm for these.
      let warmKey = request.sha256 + "|" + (request.computeUnits ?? "-")
      if !warmed.contains(warmKey) {
        do { try await Self.verify(model, request: request, computeUnits: loadUnits) } catch let failure as DetectorModelFailure {
          if failure.code == "MODEL_CONTRACT", generation == current,
            !DetectorModelLease.removeIfUnheld(model.deletingLastPathComponent()) {
            throw DetectorModelFailure(code: "IN_USE")
          }
          throw failure
        }
        if generation == current { warmed.insert(warmKey) }
      }
      guard generation == current else { throw DetectorModelFailure(code: "CANCELLED") }
      DetectorModelLease.removeUnheld(in: folder, keep: request.sha256)
    } catch {
      let superseded = Task.isCancelled || generation != current || error is CancellationError
      let code = superseded ? "CANCELLED" : (error as? DetectorModelFailure)?.code ?? "STORAGE_FAILED"
      status = DetectorModelStatus(state: .error, version: request.version, code: code)
      if !superseded, Self.terminalCodes.contains(code) { terminal[request.identity] = code }
    }
    if generation == current {
      flight = nil
      failure = status.state == .error ? (request.version, status.code ?? "STORAGE_FAILED") : nil
    }
    return status
  }

  /// Runs off the actor. Returns the staged version folder (pin file inside) for `publish`.
  private static func prepare(_ request: DetectorModelRequest, root: URL, fetch: DetectorModelFetch,
                              limits: DetectorArchiveLimits) async throws -> URL {
    let manager = FileManager.default
    let staging = root.appendingPathComponent(".staging-" + UUID().uuidString, isDirectory: true)
    try manager.createDirectory(at: staging, withIntermediateDirectories: false)
    do {
      let archive = staging.appendingPathComponent("model.aar")
      if let code = await fetch(request, archive) { throw DetectorModelFailure(code: code) }
      try Task.checkCancellation()
      // One open descriptor: its size and digest are verified before a single header is decoded from it.
      let descriptor = try FileDescriptor.open(FilePath(archive.path), .readOnly, options: [.noFollow])
      let unpacked = staging.appendingPathComponent("package", isDirectory: true)
      let package: URL = try descriptor.closeAfter {
        // A read error is local storage, not a wrong archive: it must not be remembered as SIZE/SHA_MISMATCH.
        let size: Int64, digest: String
        do { size = try descriptor.seek(offset: 0, from: .end) } catch { throw DetectorModelFailure(code: "STORAGE_FAILED") }
        guard size == request.bytes else { throw DetectorModelFailure(code: "SIZE_MISMATCH") }
        do { digest = try detectorSha256(descriptor) } catch { throw DetectorModelFailure(code: "STORAGE_FAILED") }
        guard digest == request.sha256 else { throw DetectorModelFailure(code: "SHA_MISMATCH") }
        try manager.createDirectory(at: unpacked, withIntermediateDirectories: false)
        return try detectorUnpackArchive(descriptor, into: unpacked, limits: limits)
      }
      try manager.removeItem(at: archive)
      try Task.checkCancellation()
      let compiled: URL
      do { compiled = try await MLModel.compileModel(at: package) } catch {
        throw DetectorModelFailure(code: detectorIsStorageError(error) ? "STORAGE_FAILED" : "COMPILE_FAILED")
      }
      let version = staging.appendingPathComponent("version", isDirectory: true)
      try manager.createDirectory(at: version, withIntermediateDirectories: false)
      let model = version.appendingPathComponent("RenodaDetector.mlmodelc", isDirectory: true)
      do { try manager.moveItem(at: compiled, to: model) } catch {
        try? manager.removeItem(at: compiled); throw error
      }
      try manager.removeItem(at: unpacked)
      // Contract and pin before publishing, on the CPU; the Neural Engine warm-up runs later on the final path.
      try await verify(model, request: request, computeUnits: .cpuOnly)
      var pin = ["version": request.version, "sha256": request.sha256, "classOrderSha256": request.classOrderSha256]
      if let units = request.computeUnits { pin["computeUnits"] = units }
      try JSONSerialization.data(withJSONObject: pin, options: [.sortedKeys])
        .write(to: version.appendingPathComponent("model.json"), options: .withoutOverwriting)
      return version
    } catch {
      try? manager.removeItem(at: staging)
      throw error
    }
  }

  /// The metadata contract and the endpoint's class-order pin. On the final path this load is also the pre-warm.
  /// A load that throws (memory pressure, background) is LOAD_FAILED and keeps the cache; only a mismatch is
  /// MODEL_CONTRACT.
  private static func verify(_ model: URL, request: DetectorModelRequest, computeUnits: MLComputeUnits) async throws {
    try Task.checkCancellation()
    let configuration = MLModelConfiguration(); configuration.computeUnits = computeUnits
    let loaded: MLModel
    do { loaded = try await MLModel.load(contentsOf: model, configuration: configuration) }
    catch { throw DetectorModelFailure(code: "LOAD_FAILED") }
    guard detectorModelLabels(loaded.modelDescription) != nil,
      detectorClassOrderMatches(loaded.modelDescription, pin: request.classOrderSha256) else {
      throw DetectorModelFailure(code: "MODEL_CONTRACT")
    }
  }

  /// Atomic on the actor: a cleared or superseded flight never publishes. Returns the published model.
  private func publish(_ staged: URL, request: DetectorModelRequest, root: URL, generation current: Int) throws -> URL {
    let manager = FileManager.default
    guard generation == current else {
      try? manager.removeItem(at: staged.deletingLastPathComponent())
      throw DetectorModelFailure(code: "CANCELLED")
    }
    let destination = root.appendingPathComponent(request.sha256, isDirectory: true)
    var values = URLResourceValues(); values.isExcludedFromBackup = true
    var folder = staged
    try folder.setResourceValues(values)
    let published: Bool
    do { published = try DetectorModelLease.replace(staged: staged, destination: destination) } catch {
      try? manager.removeItem(at: staged.deletingLastPathComponent()); throw error
    }
    try? manager.removeItem(at: staged.deletingLastPathComponent())
    guard published else { throw DetectorModelFailure(code: "IN_USE") }
    return destination.appendingPathComponent("RenodaDetector.mlmodelc", isDirectory: true)
  }
}

/// The ARUsdzDownload pattern: the byte cap is enforced during the transfer and redirects stay on allowed URLs.
final class DetectorModelDownload: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
  private let request: DetectorModelRequest
  private let destination: URL
  private let httpOrigin: URL?
  private let lock = NSLock()
  private var completion: ((String?) -> Void)?
  private var session: URLSession?
  private var failure: String?
  private var cancelled = false

  init(request: DetectorModelRequest, destination: URL, httpOrigin: URL?) {
    self.request = request; self.destination = destination; self.httpOrigin = httpOrigin
  }

  static func fetch(_ request: DetectorModelRequest, to destination: URL) async -> String? {
    let download = DetectorModelDownload(request: request, destination: destination, httpOrigin: detectorDebugHTTPOrigin())
    return await withTaskCancellationHandler {
      await withCheckedContinuation { continuation in download.start { continuation.resume(returning: $0) } }
    } onCancel: { download.cancel() }
  }

  static func configuration() -> URLSessionConfiguration {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = 30
    configuration.timeoutIntervalForResource = 300
    configuration.urlCache = nil
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    // Low Data Mode never downloads the model (~17 MB); ordinary cellular does (spec §6.4).
    configuration.allowsConstrainedNetworkAccess = false
    return configuration
  }
  func start(_ completion: @escaping (String?) -> Void) {
    let queue = OperationQueue(); queue.maxConcurrentOperationCount = 1
    let session = URLSession(configuration: Self.configuration(), delegate: self, delegateQueue: queue)
    guard attach(completion, session: session) else { session.invalidateAndCancel(); completion("CANCELLED"); return }
    session.downloadTask(with: request.url).resume()
  }
  /// Installs the completion (tests drive the delegate methods directly, without a network).
  func attach(_ completion: @escaping (String?) -> Void, session: URLSession?) -> Bool {
    lock.lock(); defer { lock.unlock() }
    guard !cancelled else { return false }
    self.completion = completion; self.session = session
    return true
  }
  func cancel() {
    lock.lock(); cancelled = true; let session = self.session; self.session = nil; lock.unlock()
    session?.invalidateAndCancel()
    complete("CANCELLED")
  }
  private func fail(_ code: String) { lock.lock(); if failure == nil { failure = code }; lock.unlock() }
  private func complete(_ code: String?) {
    lock.lock()
    let callback = completion; completion = nil
    let session = self.session; self.session = nil
    lock.unlock()
    session?.finishTasksAndInvalidate()
    callback?(code)
  }
  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
    if let url = request.url, detectorRedirectAllowed(url, original: self.request.url, httpOrigin: httpOrigin) { completionHandler(request) }
    else { fail("DOWNLOAD_FAILED"); completionHandler(nil); task.cancel() }
  }
  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                  totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
    if totalBytesWritten > request.bytes || totalBytesExpectedToWrite > request.bytes {
      fail("SIZE_MISMATCH")
      downloadTask.cancel()
    }
  }
  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
    lock.lock(); let failed = failure; lock.unlock()
    guard failed == nil, let response = downloadTask.response as? HTTPURLResponse,
      (200..<300).contains(response.statusCode) else { complete(failed ?? "DOWNLOAD_FAILED"); return }
    let size = (try? FileManager.default.attributesOfItem(atPath: location.path)[.size] as? NSNumber)?.int64Value
    guard size == request.bytes else { complete("SIZE_MISMATCH"); return }
    do {
      try FileManager.default.moveItem(at: location, to: destination)
      complete(nil)
    } catch { complete("DOWNLOAD_FAILED") }
  }
  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    lock.lock(); let failed = failure; lock.unlock()
    let constrained = (error as? URLError)?.networkUnavailableReason == .constrained
    complete(failed ?? (constrained ? "NETWORK_CONSTRAINED" : "DOWNLOAD_FAILED"))
  }
}
