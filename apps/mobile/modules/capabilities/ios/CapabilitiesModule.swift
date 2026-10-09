import ExpoModulesCore
import AVFoundation
import RoomPlan
import UIKit
import ARKit

public class CapabilitiesModule: Module {
  // Kept until dismissal completes, including the camera permission request.
  private var capturePromise: Promise?
  private var captureID: UUID?
  private var captureHost: RoomCaptureHost?
  private var backgroundObserver: NSObjectProtocol?
  private let sceneActivation = RoomCaptureSceneActivation()
  private var dismissalAfterPresentation: (() -> Void)?
  private var finishing = false
  private var arPreview: ARQuickLookPresentation?

  public func definition() -> ModuleDefinition {
    Name("KeyifCapabilities")
    Function("isARSupported") { () -> Bool in ARWorldTrackingConfiguration.isSupported }
    AsyncFunction("cancelARQuickLook") {
      self.arPreview?.cancelIfPending()
    }.runOnQueue(.main)
    AsyncFunction("presentARQuickLook") { [self] (url: String, title: String, promise: Promise) in
      guard self.capturePromise == nil, self.arPreview == nil else {
        promise.reject("BUSY", "BUSY")
        return
      }
      guard ARWorldTrackingConfiguration.isSupported else {
        promise.reject("UNSUPPORTED", "UNSUPPORTED")
        return
      }
      let operation = ARQuickLookPresentation(presenter: { [weak self] in
        self?.appContext?.utilities?.currentViewController()
      }) { [weak self] code in
        self?.arPreview = nil
        if let code { promise.reject(code, code) } else { promise.resolve() }
      }
      self.arPreview = operation
      operation.start(url: url, title: title)
    }.runOnQueue(.main)
    Function("getCapabilityClass") { () -> String in
      if #available(iOS 16.0, *) {
        return RoomCaptureSession.isSupported ? "A" : "B"
      }
      return "B"
    }

    AsyncFunction("startCapture") { (labels: [String: String], promise: Promise) in
      self.startCapture(labels: labels, promise: promise)
    }.runOnQueue(.main)

    OnDestroy {
      DispatchQueue.main.async {
        self.finishCapture(.failure("INTERRUPTED"))
        self.arPreview?.finish(code: "INTERRUPTED")
      }
    }
  }

  private func startCapture(labels: [String: String], promise: Promise) {
    guard capturePromise == nil, arPreview == nil else {
      promise.reject("BUSY", "BUSY")
      return
    }
    guard #available(iOS 17.0, *), RoomCaptureSession.isSupported else {
      promise.reject("UNSUPPORTED", "UNSUPPORTED")
      return
    }
    let authorization = AVCaptureDevice.authorizationStatus(for: .video)
    guard authorization != .denied && authorization != .restricted else {
      promise.reject("CAMERA_DENIED", "CAMERA_DENIED")
      return
    }
    let id = UUID()
    captureID = id
    capturePromise = promise
    backgroundObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
    ) { [weak self] _ in self?.finishCapture(.failure("INTERRUPTED")) }

    if authorization == .notDetermined {
      AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
        DispatchQueue.main.async {
          guard let self, self.captureID == id else { return }
          if granted { self.presentCapture(labels: labels) }
          else { self.finishCapture(.failure("CAMERA_DENIED")) }
        }
      }
    } else {
      presentCapture(labels: labels)
    }
  }

  private func presentCapture(labels: [String: String]) {
    // Expo's scene-aware utility chooses the current controller. Never use a global root window.
    guard #available(iOS 17.0, *),
      let presenter = appContext?.utilities?.currentViewController(),
      let scene = presenter.viewIfLoaded?.window?.windowScene,
      let id = captureID, !finishing,
      !presenter.isBeingDismissed, !presenter.isBeingPresented
    else {
      finishCapture(.failure("INTERRUPTED"))
      return
    }
    sceneActivation.wait(for: scene) { [weak self, weak presenter] foreground in
      guard let self, self.captureID == id, !self.finishing else { return }
      guard foreground, let presenter,
        presenter.viewIfLoaded?.window?.windowScene === scene,
        !presenter.isBeingDismissed, !presenter.isBeingPresented
      else {
        self.finishCapture(.failure("INTERRUPTED"))
        return
      }
      let host = RoomCaptureHost(labels: labels) { [weak self] outcome in
        self?.finishCapture(outcome)
      }
      self.captureHost = host
      host.modalPresentationStyle = .fullScreen
      host.isModalInPresentation = true
      presenter.present(host, animated: true) { [weak self, weak host] in
        guard let self, let host else { return }
        if self.captureHost === host {
          let dismiss = self.dismissalAfterPresentation
          self.dismissalAfterPresentation = nil
          dismiss?()
        } else {
          host.dismissIfEnded()
        }
      }
    }
  }

  private func finishCapture(_ outcome: RoomCaptureOutcome) {
    guard !finishing, let promise = capturePromise, let id = captureID else { return }
    finishing = true
    sceneActivation.cancel()
    // The host marks itself ended before stop(), so callbacks decline further processing.
    if let observer = backgroundObserver { NotificationCenter.default.removeObserver(observer) }
    backgroundObserver = nil
    captureHost?.tearDown()
    let settle = {
      guard self.finishing, self.captureID == id else { return }
      self.dismissalAfterPresentation = nil
      self.captureHost = nil
      self.capturePromise = nil
      self.captureID = nil
      self.finishing = false
      switch outcome {
      case .success(let result): promise.resolve(result)
      case .failure(let code): promise.reject(code, code)
      }
    }
    // UIKit can omit transition/dismiss completions when the app backgrounds. Never strand BUSY.
    DispatchQueue.main.asyncAfter(deadline: .now() + 2, execute: settle)
    guard let host = captureHost else {
      settle()
      return
    }
    let dismiss = {
      if host.presentingViewController != nil { host.dismiss(animated: true, completion: settle) }
      else { settle() }
    }
    if let transition = host.transitionCoordinator {
      if !transition.animate(alongsideTransition: nil, completion: { _ in dismiss() }) {
        if host.isBeingPresented { dismissalAfterPresentation = dismiss }
        else { DispatchQueue.main.async(execute: dismiss) }
      }
    } else if host.isBeingPresented {
      dismissalAfterPresentation = dismiss
    } else {
      dismiss()
    }
  }
}
