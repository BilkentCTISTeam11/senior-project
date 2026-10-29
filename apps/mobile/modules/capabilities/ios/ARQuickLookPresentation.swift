import Foundation
import CryptoKit
import QuickLook
import UIKit

private let arMaxBytes: Int64 = 50 * 1024 * 1024

/** Holds the download, data source and promise until the full-screen preview is dismissed. */
final class ARQuickLookPresentation: NSObject, QLPreviewControllerDataSource, QLPreviewControllerDelegate {
  private let presenter: () -> UIViewController?
  private let completion: (String?) -> Void
  private let activation = RoomCaptureSceneActivation()
  private var downloader: ARUsdzDownload?
  private var host: ARQuickLookHost?
  private var item: ARQuickLookPreviewItem?
  private var finishing = false
  private var settled = false
  private var dismissalAfterPresentation: (() -> Void)?

  init(presenter: @escaping () -> UIViewController?, completion: @escaping (String?) -> Void) {
    self.presenter = presenter
    self.completion = completion
  }

  func start(url: String, title: String) {
    guard let remote = URL(string: url), ARUsdzDownload.allowed(remote) else {
      finish(code: "INVALID_FILE")
      return
    }
    if remote.isFileURL {
      guard let file = localObjectCapturePreview(remote), ARUsdzDownload.validFile(file, maxBytes: Int64.max) else {
        finish(code: "INVALID_FILE")
        return
      }
      present(file: file, title: title)
      return
    }
    do {
      let directory = try FileManager.default.url(for: .cachesDirectory, in: .userDomainMask,
                                                  appropriateFor: nil, create: true).appendingPathComponent("ar")
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      let hash = SHA256.hash(data: Data(url.utf8)).map { String(format: "%02x", $0) }.joined()
      let cache = directory.appendingPathComponent("\(hash).usdz")
      if ARUsdzDownload.validFile(cache) { present(file: cache, title: title); return }
      if FileManager.default.fileExists(atPath: cache.path) { try FileManager.default.removeItem(at: cache) }
      downloader = ARUsdzDownload(remote: remote, destination: cache) { [weak self] file, code in
        guard let self, !self.finishing else { return }
        self.downloader = nil
        if let file { self.present(file: file, title: title) }
        else { self.finish(code: code ?? "DOWNLOAD_FAILED") }
      }
      downloader?.start()
    } catch { finish(code: "DOWNLOAD_FAILED") }
  }

  private func present(file: URL, title: String) {
    guard !finishing, let controller = presenter(),
      let scene = controller.viewIfLoaded?.window?.windowScene,
      !controller.isBeingDismissed, !controller.isBeingPresented else {
      finish(code: "INTERRUPTED")
      return
    }
    activation.wait(for: scene) { [weak self, weak controller] foreground in
      guard let self, !self.finishing else { return }
      guard foreground, let controller,
        controller.viewIfLoaded?.window?.windowScene === scene,
        !controller.isBeingDismissed, !controller.isBeingPresented else {
        self.finish(code: "INTERRUPTED")
        return
      }
      let previewItem = ARQuickLookPreviewItem(fileAt: file)
      previewItem.allowsContentScaling = false
      previewItem.canonicalWebPageURL = nil
      self.item = previewItem
      let host = ARQuickLookHost()
      host.title = title
      host.dataSource = self
      host.delegate = self
      host.modalPresentationStyle = .fullScreen
      self.host = host
      controller.present(host, animated: true) { [weak self, weak host] in
        guard let host else { return }
        if let self {
          let dismiss = self.dismissalAfterPresentation
          self.dismissalAfterPresentation = nil
          dismiss?()
        }
        host.dismissIfEnded()
      }
    }
  }

  func numberOfPreviewItems(in controller: QLPreviewController) -> Int { item == nil ? 0 : 1 }
  func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
    item!
  }
  func previewControllerDidDismiss(_ controller: QLPreviewController) { finish(code: nil) }

  func cancelIfPending() {
    // Once presentation starts, the system preview owns dismissal; leaving React must not close it.
    guard host == nil, !finishing else { return }
    finish(code: "CANCELLED")
  }

  func finish(code: String?) {
    guard !finishing else { return }
    finishing = true
    host?.ended = true
    activation.cancel()
    downloader?.cancel()
    downloader = nil
    let settle = {
      guard !self.settled else { return }
      self.settled = true
      self.dismissalAfterPresentation = nil
      self.host?.dataSource = nil
      self.host?.delegate = nil
      self.host = nil
      self.item = nil
      self.completion(code)
    }
    guard let host, host.presentingViewController != nil else { settle(); return }
    // As with RoomPlan, UIKit may omit completion when dismissal races presentation/backgrounding.
    DispatchQueue.main.asyncAfter(deadline: .now() + 2, execute: settle)
    let dismiss = { host.dismiss(animated: true, completion: settle) }
    if let transition = host.transitionCoordinator {
      if !transition.animate(alongsideTransition: nil, completion: { _ in dismiss() }) {
        if host.isBeingPresented { dismissalAfterPresentation = dismiss }
        else { DispatchQueue.main.async(execute: dismiss) }
      }
    } else if host.isBeingPresented { dismissalAfterPresentation = dismiss }
    else { dismiss() }
  }
}

/** Still dismisses after a lost UIKit completion has released the operation/promise. */
private final class ARQuickLookHost: QLPreviewController {
  var ended = false
  func dismissIfEnded() {
    if ended && presentingViewController != nil && !isBeingDismissed { dismiss(animated: false) }
  }
  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    dismissIfEnded()
  }
}

/** URLSession downloads to disk; enforce the cap during transfer as well as on cached/final files. */
private final class ARUsdzDownload: NSObject, URLSessionDownloadDelegate {
  private let remote: URL
  private let destination: URL
  private let completion: (URL?, String?) -> Void
  private var session: URLSession?
  private var task: URLSessionDownloadTask?
  private var failure: String?
  private var completed = false

  init(remote: URL, destination: URL, completion: @escaping (URL?, String?) -> Void) {
    self.remote = remote
    self.destination = destination
    self.completion = completion
  }

  static func allowed(_ url: URL) -> Bool {
    if url.isFileURL { return localObjectCapturePreview(url) != nil }
    guard url.host != nil, url.user == nil, url.password == nil else { return false }
    if url.scheme?.lowercased() == "https" { return true }
    guard url.scheme?.lowercased() == "http",
      let configured = Bundle.main.object(forInfoDictionaryKey: "KeyifARAssetOrigin") as? String,
      let origin = URL(string: configured) else { return false }
    return url.host?.lowercased() == origin.host?.lowercased() && url.port == origin.port && origin.scheme == "http"
  }

  static func validFile(_ url: URL, maxBytes: Int64 = arMaxBytes) -> Bool {
    guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
      let size = attributes[.size] as? NSNumber, size.int64Value > 30, size.int64Value <= maxBytes,
      let handle = try? FileHandle(forReadingFrom: url) else { return false }
    defer { try? handle.close() }
    guard let prefix = try? handle.read(upToCount: 1024), prefix.count >= 30,
      Array(prefix.prefix(4)) == [0x50, 0x4b, 0x03, 0x04] else { return false }
    let nameLength = Int(prefix[26]) | (Int(prefix[27]) << 8)
    guard nameLength > 0, 30 + nameLength <= prefix.count,
      let name = String(data: prefix.subdata(in: 30..<(30 + nameLength)), encoding: .utf8) else { return false }
    return ["usd", "usda", "usdc"].contains(URL(fileURLWithPath: name).pathExtension.lowercased())
  }

  func start() {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = 30
    configuration.timeoutIntervalForResource = 120
    session = URLSession(configuration: configuration, delegate: self, delegateQueue: .main)
    task = session?.downloadTask(with: remote)
    task?.resume()
  }
  func cancel() {
    completed = true
    session?.invalidateAndCancel()
    session = nil
    task = nil
  }
  private func complete(file: URL? = nil, code: String? = nil) {
    guard !completed else { return }
    completed = true
    session?.finishTasksAndInvalidate()
    session = nil
    task = nil
    completion(file, code)
  }
  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
    if let url = request.url, !url.isFileURL, Self.allowed(url) { completionHandler(request) }
    else { failure = "INVALID_FILE"; completionHandler(nil); task.cancel() }
  }
  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                  totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
    if totalBytesWritten > arMaxBytes || totalBytesExpectedToWrite > arMaxBytes {
      failure = "INVALID_FILE"
      downloadTask.cancel()
    }
  }
  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
    guard !completed else { return }
    guard failure == nil, let response = downloadTask.response as? HTTPURLResponse,
      (200..<300).contains(response.statusCode) else { complete(code: failure ?? "DOWNLOAD_FAILED"); return }
    guard Self.validFile(location) else { complete(code: "INVALID_FILE"); return }
    do {
      try FileManager.default.moveItem(at: location, to: destination)
      complete(file: destination)
    } catch { complete(code: "DOWNLOAD_FAILED") }
  }
  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    if error != nil { complete(code: failure ?? "DOWNLOAD_FAILED") }
  }
}
