#if !targetEnvironment(simulator)
import AVFoundation
import RealityKit
import SwiftUI
import UIKit

@available(iOS 17.0, *)
@MainActor
final class ObjectCapturePresentation {
  static var isSupported: Bool { ObjectCaptureSession.isSupported && PhotogrammetrySession.isSupported }
  private let presenter: () -> UIViewController?
  private let completion: ([String: Any]?, String?) -> Void
  private let onReleased: () -> Void
  private let activation = RoomCaptureSceneActivation()
  private var model: ObjectCaptureModel?
  private var host: ObjectCaptureHost?
  private var store: ObjectCaptureStore?
  private weak var releasingSession: ObjectCaptureSession?
  private var dismissalAfterPresentation: (() -> Void)?
  private var releaseWait: Task<Void, Never>?
  private var finishing = false
  private var dismissed = false
  private var settlement = CaptureSettlementGate()
  private var folderCleaned = false
  private var outcome: String?
  private var savedIdleTimer: Bool?

  init(presenter: @escaping () -> UIViewController?, onReleased: @escaping () -> Void,
       completion: @escaping ([String: Any]?, String?) -> Void) {
    self.presenter = presenter; self.onReleased = onReleased; self.completion = completion
  }

  func start(labels: [String: String], meta: [String: String]) {
    guard Self.isSupported else { finishWithoutSession("UNSUPPORTED"); return }
    let permission = AVCaptureDevice.authorizationStatus(for: .video)
    guard permission != .denied && permission != .restricted else { finishWithoutSession("CAMERA_DENIED"); return }
    if permission == .notDetermined {
      AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
        DispatchQueue.main.async {
          guard let self, !self.finishing else { return }
          if granted { self.prepare(labels: labels, meta: meta) }
          else { self.finishWithoutSession("CAMERA_DENIED") }
        }
      }
    } else { prepare(labels: labels, meta: meta) }
  }

  private func prepare(labels: [String: String], meta: [String: String]) {
    do {
      let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
        appropriateFor: nil, create: true)
      let capacity = try support.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
      guard hasObjectCaptureSpace(capacity.volumeAvailableCapacityForImportantUsage) else {
        finishWithoutSession("STORAGE_FULL"); return
      }
      let store = try ObjectCaptureStore(id: UUID())
      self.store = store
      try store.create(meta: meta)
    } catch { finishWithoutSession("CAPTURE_FAILED"); return }
    guard let controller = presenter(), let scene = controller.viewIfLoaded?.window?.windowScene,
      !controller.isBeingDismissed, !controller.isBeingPresented else { finishWithoutSession("INTERRUPTED"); return }
    activation.wait(for: scene) { [weak self, weak controller] foreground in
      guard let self, !self.finishing else { return }
      guard foreground, let controller, controller.viewIfLoaded?.window?.windowScene === scene,
        !controller.isBeingPresented, !controller.isBeingDismissed, let store = self.store else {
        self.finishWithoutSession("INTERRUPTED"); return
      }
      let model = ObjectCaptureModel(labels: labels, minShots: objectCaptureMinShots(meta["minShots"]))
      model.onTerminal = { [weak self] code in self?.finishSession(code) }
      self.model = model
      let host = ObjectCaptureHost(rootView: AnyView(ObjectCaptureScreen(model: model, productName: meta["productName"] ?? "")))
      host.onAppear = { [weak self, weak model] in
        guard let self, !self.finishing else { return }
        self.savedIdleTimer = UIApplication.shared.isIdleTimerDisabled
        UIApplication.shared.isIdleTimerDisabled = true
        model?.start(store: store)
      }
      host.onUnexpectedDismissal = { [weak self] in self?.interrupt() }
      self.host = host
      host.modalPresentationStyle = .fullScreen
      host.isModalInPresentation = true
      controller.present(host, animated: true) { [weak self, weak host] in
        guard let self, let host else { return }
        if self.host === host {
          let dismiss = self.dismissalAfterPresentation
          self.dismissalAfterPresentation = nil
          dismiss?()
        } else { host.dismissIfEnded() }
      }
    }
  }

  func interrupt() {
    guard !finishing else { return }
    if let model { model.cancel(code: "INTERRUPTED") }
    else { finishWithoutSession("INTERRUPTED") }
  }

  private func finishWithoutSession(_ code: String) {
    guard !finishing else { return }
    finishSession(code)
  }

  private func finishSession(_ code: String?) {
    guard !finishing else { return }
    finishing = true; outcome = code
    activation.cancel()
    releasingSession = model?.session
    host?.ended = true
    host?.onAppear = nil
    host?.onUnexpectedDismissal = nil
    host?.rootView = AnyView(Color.black)
    model?.session = nil
    model?.onTerminal = nil
    model = nil
    // The SwiftUI capture renderer can retain the session until a subsequent render cycle.
    // Promise settlement has a deadline; BUSY does not. Continue watching the weak
    // session after timeout and unlock only when the final strong reference disappears.
    releaseWait = Task { [weak self] in
      while !Task.isCancelled {
        guard let self else { return }
        self.finishIfReady()
        if self.settlement.operationReleased { return }
        try? await Task.sleep(nanoseconds: 50_000_000)
      }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in
      self?.finishIfReady(timedOut: true)
    }
    let dismiss = { [weak self] in
      guard let self else { return }
      if let host = self.host, host.presentingViewController != nil {
        host.dismiss(animated: true) { [weak self] in self?.didDismiss() }
      } else { self.didDismiss() }
    }
    // A lost UIKit completion completes dismissal; the resource-release lock is independent.
    DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.didDismiss() }
    guard let host else { didDismiss(); return }
    if let transition = host.transitionCoordinator {
      if !transition.animate(alongsideTransition: nil, completion: { _ in dismiss() }) {
        if host.isBeingPresented { dismissalAfterPresentation = dismiss }
        else { DispatchQueue.main.async { dismiss() } }
      }
    } else if host.isBeingPresented { dismissalAfterPresentation = dismiss }
    else { dismiss() }
  }

  private func didDismiss() {
    dismissed = true
    // Drop our controller reference before testing session release: its old SwiftUI view
    // graph may hold the last reference. A late present completion uses dismissIfEnded().
    host = nil
    dismissalAfterPresentation = nil
    finishIfReady()
  }
  private func finishIfReady(timedOut: Bool = false) {
    guard finishing else { return }
    let sessionReleased = releasingSession == nil
    if sessionReleased && !folderCleaned {
      folderCleaned = true
      if let store, shouldDiscardObjectCapture(outcome: outcome, imageCount: store.imageCount) { try? store.discard() }
    }
    if settlement.takeSettlement(dismissed: dismissed, sessionReleased: sessionReleased, timedOut: timedOut) {
      if !sessionReleased {
        NSLog("KeyifCapabilities: ObjectCaptureSession retained after 10 seconds; settling capture with BUSY held until release.")
      }
      if let savedIdleTimer { UIApplication.shared.isIdleTimerDisabled = savedIdleTimer }
      savedIdleTimer = nil
      let result = store.map { ["captureId": $0.id.uuidString, "imageCount": $0.imageCount] as [String: Any] }
      completion(outcome == nil ? result : nil, outcome)
    }
    if settlement.takeRelease(sessionReleased: sessionReleased) {
      releaseWait?.cancel(); releaseWait = nil
      host = nil; dismissalAfterPresentation = nil
      onReleased()
    }
  }
}

@available(iOS 17.0, *)
@MainActor
private final class ObjectCaptureHost: UIHostingController<AnyView> {
  var ended = false
  var onAppear: (() -> Void)?
  var onUnexpectedDismissal: (() -> Void)?
  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    if ended { dismissIfEnded(); return }
    let start = onAppear; onAppear = nil; start?()
  }
  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    if !ended && (isBeingDismissed || presentingViewController == nil) { onUnexpectedDismissal?() }
  }
  func dismissIfEnded() { if ended && presentingViewController != nil { dismiss(animated: false) } }
}
#endif
