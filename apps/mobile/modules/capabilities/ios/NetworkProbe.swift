import Foundation
import Network

/// M9-1c2-a: whether the device is on an unmetered Wi-Fi path right now (GEN photos upload on Wi-Fi only). One-shot
/// `NWPathMonitor` (system Network framework, no dependency); a path that does not answer within 1.5 s counts as not on Wi-Fi.
private final class Once: @unchecked Sendable {
  private let lock = NSLock()
  private var done = false
  func first() -> Bool { lock.lock(); defer { lock.unlock() }; let was = done; done = true; return !was }
}

enum NetworkProbe {
  static func isOnWifi(completion: @escaping @Sendable (Bool) -> Void) {
    let monitor = NWPathMonitor()
    let queue = DispatchQueue(label: "com.keyif.network-probe", qos: .utility)
    let once = Once()
    let finish: @Sendable (Bool) -> Void = { value in
      guard once.first() else { return }
      monitor.cancel()
      completion(value)
    }
    monitor.pathUpdateHandler = { path in
      finish(path.status == .satisfied && path.usesInterfaceType(.wifi) && !path.isExpensive && !path.isConstrained)
    }
    monitor.start(queue: queue)
    queue.asyncAfter(deadline: .now() + 1.5) { finish(false) }
  }
}
