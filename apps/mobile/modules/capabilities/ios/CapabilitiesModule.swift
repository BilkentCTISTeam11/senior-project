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
  private var activeOperation: CapabilityOperation?
  private let objectCaptureSupportCache = ObjectCaptureSupportCache()
  #if !targetEnvironment(simulator)
  private var objectCapture: ObjectCapturePresentation?
  private var reconstruction: ObjectReconstruction?
  #endif

  public func definition() -> ModuleDefinition {
    Name("KeyifCapabilities")
    OnCreate {
      DispatchQueue.global(qos: .utility).async { RoomScanStore.prune() }
      #if !targetEnvironment(simulator)
      let cache = self.objectCaptureSupportCache
      let initialize = {
        MainActor.assumeIsolated { cache.store(ObjectCapturePresentation.isSupported) }
      }
      if Thread.isMainThread { initialize() }
      else { DispatchQueue.main.async { initialize() } }
      #endif
    }
    Function("isARSupported") { () -> Bool in ARWorldTrackingConfiguration.isSupported }
    Events("onObjectReconstructionProgress")
    AsyncFunction("cancelARQuickLook") { (promise: Promise) in
      guard permitsCapabilityEntry(self.activeOperation, cancelling: .ar) else {
        promise.reject("BUSY", "BUSY"); return
      }
      self.arPreview?.cancelIfPending()
      promise.resolve()
    }.runOnQueue(.main)
    AsyncFunction("presentARQuickLook") { [self] (url: String, title: String, promise: Promise) in
      guard permitsCapabilityEntry(self.activeOperation) else {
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
        self?.activeOperation = nil
        if let code { promise.reject(code, code) } else { promise.resolve() }
      }
      self.activeOperation = .ar
      self.arPreview = operation
      operation.start(url: url, title: title)
    }.runOnQueue(.main)
    Function("getCapabilityClass") { () -> String in
      if #available(iOS 16.0, *) {
        return RoomCaptureSession.isSupported ? "A" : "B"
      }
      return "B"
    }

    AsyncFunction("startCapture") { (labels: [String: String], options: [String: String], promise: Promise) in
      self.startCapture(labels: labels, options: options, promise: promise)
    }.runOnQueue(.main)

    // Expo's default serial queue handles file work independently of the capture operation.
    AsyncFunction("listRoomScans") { (ownerKey: String, promise: Promise) in
      do { promise.resolve(try RoomScanStore.list(ownerKey)) }
      catch { promise.reject((error as? RoomScanStoreError)?.code ?? "NOT_FOUND", "Room scans unavailable") }
    }
    AsyncFunction("roomScanFileURL") { (ownerKey: String, id: String, promise: Promise) in
      do { promise.resolve(try RoomScanStore.fileURL(ownerKey, id: id)) }
      catch { promise.reject((error as? RoomScanStoreError)?.code ?? "NOT_FOUND", "Room scan unavailable") }
    }
    AsyncFunction("stripRoomScanColors") { (ownerKey: String, id: String, promise: Promise) in
      do { try RoomScanStore.stripRoomScanColors(ownerKey, id: id); promise.resolve() }
      catch { promise.reject((error as? RoomScanStoreError)?.code ?? "NOT_FOUND", "Room scan colours unavailable") }
    }
    AsyncFunction("deleteRoomScan") { (ownerKey: String, id: String, promise: Promise) in
      do { try RoomScanStore.delete(ownerKey, id: id); promise.resolve() }
      catch { promise.reject((error as? RoomScanStoreError)?.code ?? "NOT_FOUND", "Room scan unavailable") }
    }
    AsyncFunction("deleteRoomScans") { (ownerKey: String, beforeEpochMs: Double?, promise: Promise) in
      do { try RoomScanStore.deleteAll(ownerKey, beforeEpochMs: beforeEpochMs); promise.resolve() }
      catch { promise.reject((error as? RoomScanStoreError)?.code ?? "NOT_FOUND", "Room scans unavailable") }
    }

    Function("getObjectCaptureSupport") { () -> String in self.objectCaptureSupportCache.value }
    AsyncFunction("startObjectCapture") { [self] (labels: [String: String], meta: [String: String], promise: Promise) in
      MainActor.assumeIsolated {
        #if targetEnvironment(simulator)
        promise.reject("UNSUPPORTED", "UNSUPPORTED")
        #else
        guard permitsCapabilityEntry(self.activeOperation) else { promise.reject("BUSY", "BUSY"); return }
        guard ObjectCapturePresentation.isSupported else { promise.reject("UNSUPPORTED", "UNSUPPORTED"); return }
        self.activeOperation = .objectCapture
        let operation = ObjectCapturePresentation(presenter: { [weak self] in
          self?.appContext?.utilities?.currentViewController()
        }, onReleased: { [weak self] in
          self?.objectCapture = nil; self?.activeOperation = nil
        }) { result, code in
          if let code { promise.reject(code, code) } else { promise.resolve(result) }
        }
        self.objectCapture = operation
        operation.start(labels: labels, meta: meta)
        #endif
      }
    }.runOnQueue(.main)
    AsyncFunction("reconstructObject") { [self] (captureId: String, promise: Promise) in
      MainActor.assumeIsolated {
        #if targetEnvironment(simulator)
        promise.reject("UNSUPPORTED", "UNSUPPORTED")
        #else
        guard (try? captureUUID(captureId)) != nil else { promise.reject("NOT_FOUND", "NOT_FOUND"); return }
        guard permitsCapabilityEntry(self.activeOperation) else { promise.reject("BUSY", "BUSY"); return }
        guard ObjectCapturePresentation.isSupported else { promise.reject("UNSUPPORTED", "UNSUPPORTED"); return }
        guard let store = try? ObjectCaptureStore.existing(captureId) else { promise.reject("NOT_FOUND", "NOT_FOUND"); return }
        self.activeOperation = .reconstruction
        let operation = ObjectReconstruction(store: store, progress: { [weak self] fraction in
          self?.sendEvent("onObjectReconstructionProgress", ["captureId": store.id.uuidString, "fraction": fraction])
        }) { [weak self] result, code in
          self?.reconstruction = nil; self?.activeOperation = nil
          if let code { promise.reject(code, code) } else { promise.resolve(result) }
        }
        self.reconstruction = operation
        operation.start()
        #endif
      }
    }.runOnQueue(.main)
    AsyncFunction("cancelReconstruction") { (captureId: String, promise: Promise) in
      MainActor.assumeIsolated {
        #if targetEnvironment(simulator)
        promise.reject("UNSUPPORTED", "UNSUPPORTED")
        #else
        guard let id = try? captureUUID(captureId) else { promise.reject("NOT_FOUND", "NOT_FOUND"); return }
        guard permitsCapabilityEntry(self.activeOperation, cancelling: .reconstruction) else { promise.reject("BUSY", "BUSY"); return }
        guard let operation = self.reconstruction, operation.captureId == id.uuidString else {
          let code = self.activeOperation == .reconstruction ? "BUSY" : "NOT_FOUND"
          promise.reject(code, code); return
        }
        operation.cancel()
        promise.resolve()
        #endif
      }
    }.runOnQueue(.main)
    AsyncFunction("discardObjectCapture") { (captureId: String, promise: Promise) in
      MainActor.assumeIsolated {
        #if targetEnvironment(simulator)
        promise.reject("UNSUPPORTED", "UNSUPPORTED")
        #else
        guard (try? captureUUID(captureId)) != nil else { promise.reject("NOT_FOUND", "NOT_FOUND"); return }
        guard permitsCapabilityEntry(self.activeOperation) else { promise.reject("BUSY", "BUSY"); return }
        do { try ObjectCaptureStore.existing(captureId).discard(); promise.resolve() }
        catch { promise.reject("NOT_FOUND", "NOT_FOUND") }
        #endif
      }
    }.runOnQueue(.main)
    AsyncFunction("listObjectCaptures") { (promise: Promise) in
      MainActor.assumeIsolated {
        #if targetEnvironment(simulator)
        promise.reject("UNSUPPORTED", "UNSUPPORTED")
        #else
        guard permitsCapabilityEntry(self.activeOperation) else { promise.reject("BUSY", "BUSY"); return }
        do { promise.resolve(try ObjectCaptureStore.list()) }
        catch { promise.reject("CAPTURE_FAILED", "CAPTURE_FAILED") }
        #endif
      }
    }.runOnQueue(.main)

    #if DEBUG
    // P3-1 multi-room probe: registered only in Debug builds (docs/tasks/mobile/P3-1-multi-room-probe.md).
    AsyncFunction("startMultiRoomProbe") { (labels: [String: String], options: [String: String], promise: Promise) in
      MainActor.assumeIsolated { self.startMultiRoomProbe(labels: labels, options: options, promise: promise) }
    }.runOnQueue(.main)
    // Expo's default serial queue: reading run files never blocks the main thread.
    AsyncFunction("listMultiRoomProbes") { (promise: Promise) in
      guard let root = try? MultiRoomProbeStore.root() else { promise.resolve([[String: Any]]()); return }
      promise.resolve(MultiRoomProbeStore.list(in: root))
    }
    AsyncFunction("deleteMultiRoomProbes") { (promise: Promise) in
      guard permitsCapabilityEntry(self.activeOperation) else { promise.reject("BUSY", "BUSY"); return }
      guard let root = try? MultiRoomProbeStore.root() else { promise.resolve(); return }
      if MultiRoomProbeStore.deleteAll(in: root) == 0 { promise.resolve() }
      else { promise.reject("NOT_FOUND", "Some probe runs could not be deleted") }
    }.runOnQueue(.main)
    #endif

    OnDestroy {
      DispatchQueue.main.async {
        self.finishCapture(.failure("INTERRUPTED"))
        self.arPreview?.finish(code: "INTERRUPTED")
        MainActor.assumeIsolated {
          #if DEBUG
          self.multiRoomProbe?.interrupt()
          #endif
          #if !targetEnvironment(simulator)
          self.objectCapture?.interrupt()
          self.reconstruction?.cancel(code: "INTERRUPTED")
          #endif
        }
      }
    }
  }

  #if DEBUG
  private var multiRoomProbe: MultiRoomProbePresenter?

  @MainActor private func startMultiRoomProbe(labels: [String: String], options: [String: String], promise: Promise) {
    guard permitsCapabilityEntry(activeOperation) else { promise.reject("BUSY", "BUSY"); return }
    guard RoomCaptureSession.isSupported else { promise.reject("UNSUPPORTED", "UNSUPPORTED"); return }
    activeOperation = .multiRoomProbe
    let operation = MultiRoomProbePresenter(presenter: { [weak self] in self?.appContext?.utilities?.currentViewController() })
    multiRoomProbe = operation
    // P3-1b §7: the detector runs only to measure thermal/memory/battery; ANE only (anything else is off).
    let detectorMode: RoomDetectorMode = options["detector"] == RoomDetectorMode.ane.rawValue ? .ane : .off
    let detectorClasses = detectorMode == .off ? nil : detectorClassesFromJSON(options["detectorClasses"])
    operation.start(labels: labels, presentFallback: options["presentFallback"] == "1", detectorMode: detectorMode,
                    detectorClasses: detectorClasses) { [weak self, weak operation] outcome in
      if let self, self.multiRoomProbe === operation { self.multiRoomProbe = nil; self.activeOperation = nil }
      switch outcome {
      case .finished(let result): promise.resolve(result)
      case .failure(let code): promise.reject(code, code)
      }
    }
  }

  private var roomDetectorMode: RoomDetectorMode = .off
  private var roomDetectorClasses: [RoomDetectorClass]?
  private var roomProbeSetup: RoomProbeSetup = .off
  #endif

  private func startCapture(labels: [String: String], options: [String: String], promise: Promise) {
    let ownerKey = options["ownerKey"] ?? ""
    guard (try? RoomScanStore.validateOwner(ownerKey)) != nil else {
      promise.reject("INVALID_OWNER", "INVALID_OWNER"); return
    }
    guard permitsCapabilityEntry(activeOperation) else {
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
    activeOperation = .room
    captureID = id
    roomMarkKeys = []
    if let json = options["markKeys"], let data = json.data(using: .utf8), data.count <= 65536 {
      roomMarkKeys = (try? JSONDecoder().decode([RoomMarkKey].self, from: data)) ?? []
    }
    #if DEBUG
    roomDetectorMode = RoomDetectorMode(rawValue: options["detector"] ?? "off") ?? .off
    roomDetectorClasses = roomDetectorMode == .off ? nil : detectorClassesFromJSON(options["detectorClasses"])
    roomProbeSetup = RoomProbeSetup(rawValue: options["probe"] ?? "off") ?? .off
    #endif
    capturePromise = promise
    backgroundObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
    ) { [weak self] _ in self?.finishCapture(.failure("INTERRUPTED")) }

    if authorization == .notDetermined {
      AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
        DispatchQueue.main.async {
          guard let self, self.captureID == id else { return }
          if granted { self.presentCapture(labels: labels, ownerKey: ownerKey) }
          else { self.finishCapture(.failure("CAMERA_DENIED")) }
        }
      }
    } else {
      presentCapture(labels: labels, ownerKey: ownerKey)
    }
  }

  private var roomMarkKeys: [RoomMarkKey] = []

  private func presentCapture(labels: [String: String], ownerKey: String) {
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
      #if DEBUG
      let host = MainActor.assumeIsolated {
        RoomCaptureHost(labels: labels, ownerKey: ownerKey, markKeys: self.roomMarkKeys, probeSetup: self.roomProbeSetup, detectorMode: self.roomDetectorMode, detectorClasses: self.roomDetectorClasses) { [weak self] outcome in
          self?.finishCapture(outcome)
        }
      }
      #else
      let host = MainActor.assumeIsolated {
        RoomCaptureHost(labels: labels, ownerKey: ownerKey, markKeys: self.roomMarkKeys) { [weak self] outcome in
          self?.finishCapture(outcome)
        }
      }
      #endif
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
          MainActor.assumeIsolated { host.dismissIfEnded() }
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
    MainActor.assumeIsolated { captureHost?.tearDown() }
    let settle = {
      guard self.finishing, self.captureID == id else { return }
      self.dismissalAfterPresentation = nil
      self.captureHost = nil
      self.capturePromise = nil
      self.activeOperation = nil
      self.captureID = nil
      self.finishing = false
      switch outcome {
      case .success(let result, let rawScan):
        promise.resolve(["result": result, "rawScan": (rawScan as Any?) ?? NSNull()])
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
