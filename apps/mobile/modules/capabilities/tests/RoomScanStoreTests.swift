import Foundation

// Standalone host-side pure-helper checks, outside the pod source glob. No app/file storage is used.
@main
struct RoomScanStoreTests {
  static func main() throws {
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
    func entry(_ owner: String, _ time: Int64) -> RoomScanStore.Entry {
      RoomScanStore.Entry(owner: owner, name: "\(time)-\(uuid).json", epochMillis: time)
    }
    let expired = entry("owner", now - 14 * day - 1)
    let future = entry("owner", now + day + 1)
    let oldestAllowed = entry("owner", now - 14 * day)
    let newestAllowed = entry("owner", now + day)
    assert(RoomScanStore.pruningKeys([expired, future, oldestAllowed, newestAllowed], now: now) == Set([expired.key, future.key]))
    assert(RoomScanStore.isExpired(future.epochMillis, now: now))
    assert(!RoomScanStore.isExpired(newestAllowed.epochMillis, now: now))
    // A future-dated file must not consume a retention slot and evict a valid scan.
    let ten = (0..<10).map { entry("owner", now - Int64($0)) }
    assert(RoomScanStore.pruningKeys(ten + [future], now: now) == Set([future.key]))
    let eleventh = entry("owner", now - 10)
    assert(RoomScanStore.pruningKeys(ten + [eleventh], now: now) == Set([eleventh.key]))
    let forty = (0..<40).map { entry("owner-\($0 / 10)", now - Int64($0)) }
    assert(RoomScanStore.pruningKeys(forty, now: now) == Set(forty.suffix(10).map(\.key)))
    let raw: [String: Any] = ["walls": [1, 2], "doors": [1], "windows": [1], "openings": [], "objects": [1],
      "marks": [["key": "lighting.chandelier"], ["key": "textiles.rug"], ["key": "openings.glass_door"]]]
    assert(RoomScanStore.summary(raw) == ["walls": 2, "openings": 3, "objects": 3, "marks": 3])
    var legacy = raw; legacy.removeValue(forKey: "marks")
    assert(RoomScanStore.summary(legacy) == ["walls": 2, "openings": 2, "objects": 1, "marks": 0])
    print("PASS: owner validation, filename parsing, expiry/future boundaries, per-owner and device caps")
  }
}
