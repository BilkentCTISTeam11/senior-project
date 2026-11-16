import Foundation

// Standalone host-side checks outside the pod source glob. Only task-specific temporary files, never Application Support.
@main
struct RoomScanStoreTests {
  static func main() throws {
    let unchanged: [String: Any] = ["version": 2, "walls": [["identifier": "wall", "dimensions": ["x": 3, "y": 2.7]]],
      "objects": [["identifier": "sofa", "category": "sofa"]], "marks": [["key": "textiles.rug"]], "floors": [1, 2], "session": ["durationSeconds": 12]]
    var colored = unchanged
    colored["surfaceColors"] = ["floor": "#123456"]
    colored["objects"] = [["identifier": "sofa", "category": "sofa", "colorHex": "#abcdef"]]
    colored["marks"] = [["key": "textiles.rug", "colorHex": "#000000"]]
    colored["walls"] = [["identifier": "wall", "dimensions": ["x": 3, "y": 2.7], "colorHex": "#ffffff"]]
    let folder = URL(fileURLWithPath: "/tmp/keyif-m8-08-store-tests-" + UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let epoch = Int64(Date().timeIntervalSince1970 * 1000)
    let scanID = "\(epoch)-\(UUID().uuidString)"
    let url = folder.appendingPathComponent(scanID + ".json")
    try JSONSerialization.data(withJSONObject: colored, options: [.sortedKeys]).write(to: url)
    try RoomScanStore.stripScanColors(in: folder, id: scanID, now: epoch)
    let after = try JSONSerialization.jsonObject(with: Data(contentsOf: url))
    let afterData = try JSONSerialization.data(withJSONObject: after, options: [.sortedKeys])
    let unchangedData = try JSONSerialization.data(withJSONObject: unchanged, options: [.sortedKeys])
    assert(afterData == unchangedData)
    try RoomScanStore.stripScanColors(in: folder, id: scanID, now: epoch) // idempotent
    let absentID = "\(epoch)-\(UUID().uuidString)"
    assert(RoomScanStore.parseName(absentID + ".json") != nil)
    try RoomScanStore.stripScanColors(in: folder, id: absentID, now: epoch)
    assert(!FileManager.default.fileExists(atPath: folder.appendingPathComponent(absentID + ".json").path))
    print("Raw-scan atomic strip preserves all non-colour JSON")
    try RoomScanStore.validateOwner("customer_1-ABC")
    try RoomScanStore.validateOwner(String(repeating: "a", count: 64))
    for owner in ["", "../owner", "owner\n", "ü", String(repeating: "a", count: 65)] {
      do { try RoomScanStore.validateOwner(owner); assertionFailure("Invalid owner accepted") }
      catch RoomScanStoreError.invalidOwner {}
    }
    let now: Int64 = 1_791_547_200_000
    let day: Int64 = 24 * 60 * 60 * 1000
    let uuid = "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE"
    let name = "\(now)-\(uuid).json"
    assert(RoomScanStore.parseName(name)?.epochMillis == now)
    assert(RoomScanStore.parseName(name)?.id == "\(now)-\(uuid)")
    for invalid in [name.lowercased(), name + "\n", "../" + name, name + ".txt", "\(now)-" + String(repeating: "-", count: 36) + ".json"] {
      assert(RoomScanStore.parseName(invalid) == nil)
    }
    func entry(_ owner: String, _ time: Int64, home: Bool? = false) -> RoomScanStore.Entry {
      RoomScanStore.Entry(owner: owner, name: "\(time)-\(uuid).json", epochMillis: time, home: home)
    }
    func homeEntryOldest(_ list: [RoomScanStore.Entry]) -> String { list.min { $0.epochMillis < $1.epochMillis }!.key }
    func homeEntry(_ owner: String, _ time: Int64) -> RoomScanStore.Entry { entry(owner, time, home: true) }
    let expired = entry("owner", now - 14 * day - 1)
    let future = entry("owner", now + day + 1)
    let oldestAllowed = entry("owner", now - 14 * day)
    let newestAllowed = entry("owner", now + day)
    assert(RoomScanStore.pruningKeys([expired, future, oldestAllowed, newestAllowed], now: now) == Set([expired.key, future.key]))
    assert(RoomScanStore.isExpired(future.epochMillis, now: now))
    assert(!RoomScanStore.isExpired(newestAllowed.epochMillis, now: now))
    // Single-room pool, pinned to the pre-N0 numbers (main): 10 per owner, 30 per device. A future-dated file consumes no slot.
    assert(RoomScanStore.perOwnerLimit == 10 && RoomScanStore.perDeviceLimit == 30)
    let ten = (0..<10).map { entry("owner", now - Int64($0)) }
    assert(RoomScanStore.pruningKeys(ten + [future], now: now) == Set([future.key]))
    let eleventh = entry("owner", now - 10)
    assert(RoomScanStore.pruningKeys(ten + [eleventh], now: now) == Set([eleventh.key]))
    let forty = (0..<40).map { entry("owner-\($0 / 10)", now - Int64($0)) }
    assert(RoomScanStore.pruningKeys(forty, now: now) == Set(forty.suffix(10).map(\.key)))
    // Home pool: 40 per owner, 60 per device.
    assert(RoomScanStore.homePerOwnerLimit == 40 && RoomScanStore.homePerDeviceLimit == 60)
    let homeOwned = (0..<40).map { homeEntry("owner", now - Int64($0)) }
    assert(RoomScanStore.pruningKeys(homeOwned + [future], now: now) == Set([future.key]))
    let homeFortyFirst = homeEntry("owner", now - 40)
    assert(RoomScanStore.pruningKeys(homeOwned + [homeFortyFirst], now: now) == Set([homeFortyFirst.key]))
    let seventy = (0..<70).map { homeEntry("owner-\($0 / 10)", now - Int64($0)) }
    assert(RoomScanStore.pruningKeys(seventy, now: now) == Set(seventy.suffix(10).map(\.key)))
    // A 12-room home between single-room scans evicts nothing, and 50 home scans never evict the single-room scans (nor the reverse).
    let singleOld = entry("owner", now - 100), home = (0..<12).map { homeEntry("owner", now - 50 + Int64($0)) }, singleNew = entry("owner", now)
    let mixed = [singleOld] + home + [singleNew]
    assert(RoomScanStore.pruningKeys(mixed, now: now).isEmpty)
    let keepMixed = RoomScanStore.sidecarKeeping(mixed, removed: [], exists: { _ in true })
    assert(keepMixed["owner"]?.count == 14 || keepMixed.values.first?.count == 14)
    let singles = (0..<10).map { entry("owner", now - 1000 - Int64($0)) }
    let bigHome = (0..<50).map { homeEntry("owner", now - Int64($0)) }
    let evicted = RoomScanStore.pruningKeys(singles + bigHome, now: now)
    assert(evicted == Set(bigHome.suffix(10).map(\.key)), "only the home pool is trimmed, to 40")
    let manySingles = (0..<14).map { entry("owner", now - 1000 - Int64($0)) }
    let fewHome = (0..<12).map { homeEntry("owner", now - Int64($0)) }
    assert(RoomScanStore.pruningKeys(manySingles + fewHome, now: now) == Set(manySingles.suffix(4).map(\.key)), "single pool trimmed to 10, home untouched")
    // Device caps are per pool: 30 single-room scans over four owners and 60 home scans over seven owners fit together.
    let deviceSingles = (0..<30).map { entry("s-\($0 % 4)", now - 5000 - Int64($0)) }
    let deviceHome = (0..<60).map { homeEntry("h-\($0 % 7)", now - Int64($0)) }
    let deviceKept = RoomScanStore.pruningKeys(deviceSingles + deviceHome, now: now)
    assert(deviceKept.isEmpty, "30 single-room and 60 home scans fit their own device caps at once")
    let oneMoreSingle = entry("s-9", now - 9000), oneMoreHome = homeEntry("h-9", now + 5)
    assert(RoomScanStore.pruningKeys(deviceSingles + deviceHome + [oneMoreSingle, oneMoreHome], now: now) == Set([oneMoreSingle.key, homeEntryOldest(deviceHome)]),
      "each pool drops its own oldest at the device cap")
    // An entry that could not be classified (unreadable file) is subject to expiry only and takes no slot.
    let unknown = entry("owner", now - 5, home: nil), unknownExpired = entry("owner", now - 15 * day, home: nil)
    assert(RoomScanStore.pruningKeys(ten + [unknown, unknownExpired], now: now) == Set([unknownExpired.key]))
    let raw: [String: Any] = ["walls": [1, 2], "doors": [1], "windows": [1], "openings": [], "objects": [1],
      "marks": [["key": "lighting.chandelier"], ["key": "textiles.rug"], ["key": "openings.glass_door"]]]
    assert(RoomScanStore.summary(raw) == ["walls": 2, "openings": 3, "objects": 3, "marks": 3])
    var legacy = raw; legacy.removeValue(forKey: "marks")
    assert(RoomScanStore.summary(legacy) == ["walls": 2, "openings": 2, "objects": 1, "marks": 0])
    print("PASS: owner validation, filename parsing, expiry/future boundaries, single-room 10/30 and home 40/60 pools")
    try homeRawScans()
    try objectCropSidecar(now: now, day: day)
  }

  /// M9-2 N0: the home-room label field of `list` and `stripHomeSessions` (by the session's own start, never by file epoch).
  static func homeRawScans() throws {
    assert(RoomScanStore.homeRoomIndex(["homeCapture": ["index": 3, "sessionId": "x"]]) == 3)
    assert(RoomScanStore.homeRoomIndex(["homeCapture": ["index": 0]]) == 0)
    // Pool membership is "has a homeCapture object", also for a malformed index (it still is a home scan and takes a home slot).
    assert(RoomScanStore.isHomeScan(["homeCapture": ["index": 3]]) && RoomScanStore.isHomeScan(["homeCapture": [:]]) && RoomScanStore.isHomeScan(["homeCapture": ["index": -1]]))
    assert(!RoomScanStore.isHomeScan(["walls": []]) && !RoomScanStore.isHomeScan(["homeCapture": "x"]))
    for bad: Any in [-1, 1000, 1.5, true, "2", Double.nan] { assert(RoomScanStore.homeRoomIndex(["homeCapture": ["index": bad]]) == nil) }
    assert(RoomScanStore.homeRoomIndex(["walls": []]) == nil && RoomScanStore.homeRoomIndex(["homeCapture": "x"]) == nil)
    let folder = URL(fileURLWithPath: "/tmp/keyif-m9-2-n0-" + UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let now = Int64(Date().timeIntervalSince1970 * 1000)
    var serial: Int64 = 0
    func write(_ json: [String: Any], raw: Data? = nil) throws -> URL {
      serial += 1
      let url = folder.appendingPathComponent("\(now - serial)-\(UUID().uuidString).json")
      try (raw ?? JSONSerialization.data(withJSONObject: json)).write(to: url)
      return url
    }
    func read(_ url: URL) throws -> [String: Any] { try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any] }
    func block(_ extra: [String: Any]) -> [String: Any] {
      var json: [String: Any] = ["version": 2, "walls": [["a": 1]], "marks": [["key": "x", "origin": "manual"]], "detector": ["poses": [[0.1]]], "surfaceSuggestions": [["cls": "lamp"]]]
      for (key, value) in extra { json[key] = value }
      return json
    }
    let cutoff = Double(now) - 1000
    let oldHome = try write(block(["homeCapture": ["sessionId": "s1", "sessionStartedAtMs": cutoff - 5000, "index": 0, "captureKey": "k"]]))
    let sameSession = try write(block(["homeCapture": ["sessionId": "s1", "sessionStartedAtMs": cutoff - 5000, "index": 1, "captureKey": "k2"]]))
    let newHome = try write(block(["homeCapture": ["sessionId": "s2", "sessionStartedAtMs": cutoff + 5000, "index": 0, "captureKey": "k3"]]))
    let single = try write(block([:]))
    let noStart = try write(block(["homeCapture": ["sessionId": "s3", "index": 2]]))
    let notObject = try write([:], raw: Data("[1,2]".utf8))
    // The session start decides: a scan written long after the cutoff by an old session is stripped, a new session's is not.
    let stripped = try RoomScanStore.stripHomeSessionFiles(in: folder, beforeEpochMs: cutoff, now: now)
    assert(stripped == 3, "old session (two rooms) and the home scan without a start")
    for url in [oldHome, sameSession, noStart] {
      let json = try read(url)
      assert(json["detector"] == nil && json["surfaceSuggestions"] == nil, "detector block and lane rows stripped")
      assert((json["walls"] as? [Any])?.count == 1 && (json["marks"] as? [Any])?.count == 1 && json["homeCapture"] != nil, "geometry, marks and the link stay")
    }
    for url in [newHome, single] { let kept = try read(url); assert(kept["detector"] != nil, "later session and single-room scans untouched") }
    assert(FileManager.default.fileExists(atPath: notObject.path), "a file that is not a JSON object is left to the epoch strip")
    let again = try RoomScanStore.stripHomeSessionFiles(in: folder, beforeEpochMs: cutoff, now: now)
    assert(again == 0, "idempotent")
    // No cutoff: every home raw scan; the single-room scan still stays.
    let rest = try RoomScanStore.stripHomeSessionFiles(in: folder, beforeEpochMs: nil, now: now)
    let newAfter = try read(newHome), singleAfter = try read(single)
    assert(rest == 1 && newAfter["detector"] == nil && singleAfter["detector"] != nil)
    // Non-finite cutoff is refused; a missing folder is a no-op.
    do { try RoomScanStore.stripHomeSessionFiles(in: folder, beforeEpochMs: .nan, now: now); assertionFailure("nan cutoff") } catch RoomScanStoreError.notFound {}
    let absent = try RoomScanStore.stripHomeSessionFiles(in: folder.appendingPathComponent("absent"), beforeEpochMs: nil, now: now)
    assert(absent == 0)
    // A file that cannot be read (a locked device) makes the call throw .storage after the readable ones were handled.
    let locked = try write(block(["homeCapture": ["sessionId": "s4", "sessionStartedAtMs": cutoff - 1, "index": 5]]))
    let readable = try write(block(["homeCapture": ["sessionId": "s4", "sessionStartedAtMs": cutoff - 1, "index": 6]]))
    try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: locked.path)
    do { try RoomScanStore.stripHomeSessionFiles(in: folder, beforeEpochMs: cutoff, now: now); assertionFailure("unreadable file") } catch RoomScanStoreError.storage {}
    try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: locked.path)
    let handled = try read(readable)
    assert(handled["detector"] == nil, "the readable file was handled before the throw")
    assert(RoomScanStoreError.storage.code == "STORAGE_FAILED")
    print("PASS: home raw scans (list label index, strip by session start, unreadable files retry)")
  }

  /// M9-1b1 sidecar: outside room-scans/, lazy directories, commit/move, delete/deleteAll/prune sweep, owner clear.
  static func objectCropSidecar(now: Int64, day: Int64) throws {
    let base = URL(fileURLWithPath: "/tmp/keyif-m9-1b1-crops-" + UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: base) }
    let fm = FileManager.default
    func exists(_ path: String) -> Bool { fm.fileExists(atPath: base.appendingPathComponent(path).path) }
    let session = UUID().uuidString, live = UUID().uuidString, processed = UUID().uuidString, owner = "customer_1"
    let ownerHash = try RoomCropStore.ownerFolderName(owner)
    let scanId = "\(now)-\(UUID().uuidString)"
    // Guarantee 4 (store side): registering a session and the read/delete/sweep paths create no directory.
    RoomCropStore.register(session: session)
    _ = try RoomCropStore.stats(base: base, ownerKey: owner, scanId: scanId)
    try RoomCropStore.removeScan(base: base, ownerKey: owner, scanId: scanId)
    try RoomCropStore.removeOwner(base: base, ownerKey: owner)
    RoomCropStore.discard(base: base, session: session)
    RoomCropStore.sweep(base: base, keeping: [:])
    let emptyBase = try fm.contentsOfDirectory(atPath: base.path)
    assert(emptyBase.isEmpty, "no sidecar directory before the first crop")
    // Guarantee 1 (store side): neither root is under room-scans/, and crop files never parse as raw scans.
    assert(RoomCropStore.rootName != "room-scans" && RoomCropStore.tmpName != "room-scans")
    for name in ["0.jpg", "manifest.json", scanId + ".jpg"] { assert(RoomScanStore.parseName(name) == nil) }
    let jpeg = Data([0xFF, 0xD8, 0xFF, 0xD9])
    for bin in [0, 3] { try RoomCropStore.writeTmp(base: base, session: session, liveId: live, bin: bin, data: jpeg) }
    let orphanLive = UUID().uuidString
    try RoomCropStore.writeTmp(base: base, session: session, liveId: orphanLive, bin: 1, data: jpeg)
    assert(exists("object-crops-tmp/\(session)/\(live)/3.jpg") && !exists("object-crops"))
    for invalid in [(session, "../x", 0), (session, live, 8), ("not-a-uuid", live, 0)] {
      do { try RoomCropStore.writeTmp(base: base, session: invalid.0, liveId: invalid.1, bin: invalid.2, data: jpeg); assertionFailure("invalid tmp key") } catch {}
    }
    let stale = UUID().uuidString
    try RoomCropStore.writeTmp(base: base, session: stale, liveId: live, bin: 0, data: jpeg)
    RoomCropStore.sweep(base: base, keeping: [:])
    assert(!exists("object-crops-tmp/\(stale)") && exists("object-crops-tmp/\(session)"), "stale tmp swept, active session kept")
    let moved = try RoomCropStore.commit(base: base, session: session, ownerKey: owner, scanId: scanId,
      objects: [RoomCropStore.Object(liveId: live, processedId: processed, crops: [RoomCropStore.Crop(bin: 3, meta: ["azimuthBin": 3]),
        RoomCropStore.Crop(bin: 0, meta: ["azimuthBin": 0]), RoomCropStore.Crop(bin: 5, meta: ["azimuthBin": 5])])],
      extra: ["recorder": ["queued": 2]])
    RoomCropStore.unregister(session: session)
    assert(moved == 2, "missing tmp file (bin 5) skipped")
    let scanPath = "object-crops/\(ownerHash)/\(scanId)"
    assert(exists(scanPath + "/\(processed)/0.jpg") && exists(scanPath + "/\(processed)/1.jpg") && exists(scanPath + "/manifest.json"))
    assert(!exists("object-crops-tmp/\(session)"), "tmp cleared after the move (unmatched object dropped)")
    let manifest = try JSONSerialization.jsonObject(with: Data(contentsOf: base.appendingPathComponent(scanPath + "/manifest.json"))) as! [String: Any]
    let rows = manifest["objects"] as! [[String: Any]]
    assert(manifest["scanId"] as? String == scanId && rows.count == 1)
    assert((rows[0]["crops"] as! [[String: Any]]).map { $0["file"] as! String } == ["\(processed)/0.jpg", "\(processed)/1.jpg"])
    assert((rows[0]["crops"] as! [[String: Any]]).map { $0["azimuthBin"] as! Int } == [0, 3], "crops numbered in bin order")
    let stats = try RoomCropStore.stats(base: base, ownerKey: owner, scanId: scanId)
    assert(stats["objects"] as? Int == 1 && stats["crops"] as? Int == 2 && (stats["bytes"] as? Int ?? 0) > 8)
    let backup = try base.appendingPathComponent("object-crops").resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup
    assert(backup == true, "sidecar root excluded from backup")
    // M9-1f: a surface-lane cluster's thumbnails are a manifest row with `lane` "surface" and `sourceId` "det:<clusterId>"; a 96-159 px crop
    // says `thumbOnly`. They sit in the same scan folder and are purged with it.
    let laneScan = "\(now - 2)-\(UUID().uuidString)", laneSession = UUID().uuidString, cluster = UUID().uuidString.lowercased()
    RoomCropStore.register(session: laneSession)
    try RoomCropStore.writeTmp(base: base, session: laneSession, liveId: cluster, bin: 2, data: jpeg)
    try RoomCropStore.writeTmp(base: base, session: laneSession, liveId: cluster, bin: 6, data: jpeg)
    try RoomCropStore.commit(base: base, session: laneSession, ownerKey: owner, scanId: laneScan,
      objects: [RoomCropStore.Object(liveId: cluster, processedId: cluster, crops: [RoomCropStore.Crop(bin: 2, meta: ["azimuthBin": 2, "thumbOnly": true]),
        RoomCropStore.Crop(bin: 6, meta: ["azimuthBin": 6])], sourceId: "det:" + cluster, lane: "surface")], extra: [:])
    RoomCropStore.unregister(session: laneSession)
    let laneManifest = try JSONSerialization.jsonObject(with: Data(contentsOf: base.appendingPathComponent("object-crops/\(ownerHash)/\(laneScan)/manifest.json"))) as! [String: Any]
    let laneRow = (laneManifest["objects"] as! [[String: Any]])[0]
    assert(laneRow["lane"] as? String == "surface" && laneRow["sourceId"] as? String == "det:" + cluster && laneRow["objectId"] as? String == cluster && laneRow["source"] as? String == "DETECTOR")
    let laneCrops = laneRow["crops"] as! [[String: Any]]
    assert(laneCrops.map { $0["file"] as! String } == ["\(cluster)/0.jpg", "\(cluster)/1.jpg"] && laneCrops[0]["thumbOnly"] as? Bool == true && laneCrops[1]["thumbOnly"] == nil, "lane crops numbered by bin, thumbOnly kept in the row")
    assert(rows[0]["lane"] == nil, "a RoomPlan row has no lane key")
    try RoomCropStore.removeScan(base: base, ownerKey: owner, scanId: laneScan)
    assert(!exists("object-crops/\(ownerHash)/\(laneScan)"), "lane thumbnails are purged with the raw scan")
    // delete: the raw scan's sidecar goes with it.
    try RoomCropStore.removeScan(base: base, ownerKey: owner, scanId: scanId)
    assert(!exists(scanPath))
    // prune: sidecars whose raw scan was removed or no longer exists are swept; kept ones stay.
    let keptScan = "\(now)-\(UUID().uuidString)", prunedScan = "\(now - 15 * day)-\(UUID().uuidString)", goneScan = "\(now - 1)-\(UUID().uuidString)"
    for id in [keptScan, prunedScan, goneScan] {
      let s = UUID().uuidString
      RoomCropStore.register(session: s)
      try RoomCropStore.writeTmp(base: base, session: s, liveId: live, bin: 0, data: jpeg)
      try RoomCropStore.commit(base: base, session: s, ownerKey: owner, scanId: id,
        objects: [RoomCropStore.Object(liveId: live, processedId: processed, crops: [RoomCropStore.Crop(bin: 0, meta: [:])])], extra: [:])
      RoomCropStore.unregister(session: s)
    }
    let entries = [keptScan, prunedScan, goneScan].map { id in
      RoomScanStore.Entry(owner: ownerHash, name: id + ".json", epochMillis: RoomScanStore.parseName(id + ".json")!.epochMillis)
    }
    let removed = RoomScanStore.pruningKeys(entries, now: now)
    assert(removed == Set([entries[1].key]))
    let keeping = RoomScanStore.sidecarKeeping(entries, removed: removed, exists: { $0 != entries[2].key })
    assert(keeping == [ownerHash: [keptScan]])
    let otherOwner = try RoomCropStore.ownerFolderName("other")
    try fm.createDirectory(at: base.appendingPathComponent("object-crops/\(otherOwner)/\(keptScan)"), withIntermediateDirectories: true)
    let unreadOwner = try RoomCropStore.ownerFolderName("unread")
    try fm.createDirectory(at: base.appendingPathComponent("object-crops/\(unreadOwner)/\(keptScan)"), withIntermediateDirectories: true)
    RoomCropStore.sweep(base: base, keeping: keeping, preserving: [unreadOwner])
    assert(exists("object-crops/\(ownerHash)/\(keptScan)/manifest.json"))
    assert(!exists("object-crops/\(ownerHash)/\(prunedScan)") && !exists("object-crops/\(ownerHash)/\(goneScan)"), "pruned/missing scans swept")
    assert(!exists("object-crops/\(otherOwner)"), "owner without raw scans swept")
    assert(exists("object-crops/\(unreadOwner)/\(keptScan)"), "unlisted owner preserved")
    // deleteAll without a cutoff and sign-out both clear the owner's sidecars.
    try RoomCropStore.removeOwner(base: base, ownerKey: owner)
    assert(!exists("object-crops/\(ownerHash)"))
    do { try RoomCropStore.removeOwner(base: base, ownerKey: "../x"); assertionFailure("invalid owner") } catch RoomScanStoreError.invalidOwner {}
    print("PASS: object-crop sidecar outside room-scans, lazy dirs, commit/manifest, delete, prune sweep, owner clear")
  }
}
