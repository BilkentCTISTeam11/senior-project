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

    // The detector model store is a single-flight actor; these never block or fail a capture. The request carries a
    // presigned link: it is validated natively and never logged or echoed back.
    AsyncFunction("ensureDetectorModel") { (request: [String: Any]) async -> [String: Any] in
      guard let request = DetectorModelRequest(request) else {
        return DetectorModelStatus(state: .error, code: "INVALID_REQUEST").json
      }
      return await DetectorModelStore.shared.ensure(request).json
    }
    AsyncFunction("detectorModelStatus") { () async -> [String: Any] in
      await DetectorModelStore.shared.status().json
    }
    AsyncFunction("clearDetectorModel") { () async in
      await DetectorModelStore.shared.clear()
    }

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

    // M9-1b1 object-crop sidecar (test accounts behind ROOM_DETECTOR). Never part of a raw scan, its share or upload.
    AsyncFunction("objectCropStats") { (ownerKey: String, scanId: String, promise: Promise) in
      do { promise.resolve(try RoomCropStore.stats(base: RoomCropStore.supportDirectory(), ownerKey: ownerKey, scanId: scanId)) }
      catch { promise.reject((error as? RoomScanStoreError)?.code ?? "NOT_FOUND", "Object crops unavailable") }
    }
    AsyncFunction("deleteObjectCrops") { (ownerKey: String, promise: Promise) in
      do { try RoomCropStore.removeOwner(base: RoomCropStore.supportDirectory(), ownerKey: ownerKey); promise.resolve() }
      catch { promise.reject((error as? RoomScanStoreError)?.code ?? "NOT_FOUND", "Object crops unavailable") }
    }

    // M9-1b3 crop upload: one stored crop's bytes (base64, sha256, size) for the flagged upload. Read only.
    AsyncFunction("readObjectCrop") { (ownerKey: String, scanId: String, file: String, promise: Promise) in
      do { promise.resolve(try RoomCropReader.read(base: RoomCropStore.supportDirectory(), ownerKey: ownerKey, scanId: scanId, file: file)) }
      catch { promise.reject((error as? RoomScanStoreError)?.code ?? "NOT_FOUND", "Object crop unavailable") }
    }

    // M9-1c2-a: GEN photos upload on an unmetered Wi-Fi path only.
    AsyncFunction("isOnWifi") { (promise: Promise) in
      NetworkProbe.isOnWifi { promise.resolve($0) }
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

    OnDestroy {
      DispatchQueue.main.async {
        self.finishCapture(.failure("INTERRUPTED"))
        self.arPreview?.finish(code: "INTERRUPTED")
        MainActor.assumeIsolated {
          #if !targetEnvironment(simulator)
          self.objectCapture?.interrupt()
          self.reconstruction?.cancel(code: "INTERRUPTED")
          #endif
        }
      }
    }
  }

  private var roomDetectorMode: RoomDetectorMode = .off
  private var roomDetectorClasses: [RoomDetectorClass]?
  private var roomDetectorVersion: String?
  /// M9-1f: JS passes "1" only when the account has OBJECT_PHOTOS (and the flag); with the detector off it is ignored.
  private var roomSurfaceCrops = false
  #if DEBUG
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
    roomDetectorMode = RoomDetectorMode(option: options["detector"])
    roomDetectorClasses = roomDetectorMode == .off ? nil : detectorClassesFromJSON(options["detectorClasses"])
    roomDetectorKeyLimits = roomDetectorMode == .off ? [:] : detectorKeyLimitsFromJSON(options["detectorKeyLimits"])
    roomDetectorVersion = options["detectorVersion"]
    if let version = roomDetectorVersion, !detectorVersionValid(version) { roomDetectorMode = .off; roomDetectorClasses = nil }
    roomSurfaceCrops = roomDetectorMode != .off && options["surfaceCrops"] == "1"
    #if DEBUG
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
  private var roomDetectorKeyLimits: [String: Int] = [:]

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
        RoomCaptureHost(labels: labels, ownerKey: ownerKey, markKeys: self.roomMarkKeys, probeSetup: self.roomProbeSetup, detectorMode: self.roomDetectorMode, detectorClasses: self.roomDetectorClasses,
                        detectorVersion: self.roomDetectorVersion, detectorKeyLimits: self.roomDetectorKeyLimits, surfaceCrops: self.roomSurfaceCrops) { [weak self] outcome in
          self?.finishCapture(outcome)
        }
      }
      #else
      let host = MainActor.assumeIsolated {
        RoomCaptureHost(labels: labels, ownerKey: ownerKey, markKeys: self.roomMarkKeys, detectorMode: self.roomDetectorMode,
                        detectorClasses: self.roomDetectorClasses, detectorVersion: self.roomDetectorVersion, detectorKeyLimits: self.roomDetectorKeyLimits, surfaceCrops: self.roomSurfaceCrops) { [weak self] outcome in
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
