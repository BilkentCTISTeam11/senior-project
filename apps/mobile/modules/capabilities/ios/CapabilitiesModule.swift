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
      DispatchQueue.global(qos: .utility).async {
        RoomScanStore.prune(); (try? HomeCaptureStore.standard())?.prune(); (try? ProductDepthCaptureStore.standard())?.prune()
      }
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
    Events("onObjectReconstructionProgress", "onHomeCaptureRoom", "onHomeCaptureLayout", "onProductCaptureSignals", "onProductCaptureAction")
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

    // P3-2b home capture (docs/tasks/mobile/P3-2-multi-room-capture.md §3.4). Rejects INVALID_ARGUMENT, BUSY,
    // UNSUPPORTED, CAMERA_DENIED, INTERRUPTED or STORAGE_FAILED before a session starts; once session.json exists
    // it resolves {sessionId, rooms, endReason}.
    AsyncFunction("startHomeCapture") { (labels: [String: String], options: [String: String], promise: Promise) in
      MainActor.assumeIsolated { self.startHomeCapture(labels: labels, options: options, promise: promise) }
    }.runOnQueue(.main)
    // Expo's default serial queue; the files are the source of truth, the events only nudges. Every input is
    // validated (owner key, canonical UUID session id, whitelisted file name) and rejects INVALID_ARGUMENT.
    AsyncFunction("listHomeCaptures") { (ownerKey: String, promise: Promise) in
      homeCaptureFileWork(promise) { try $0.list(ownerKey) }
    }
    AsyncFunction("readHomeCaptureFile") { (ownerKey: String, sessionId: String, name: String, promise: Promise) in
      homeCaptureFileWork(promise) { try $0.read(ownerKey, sessionId: sessionId, name: name) }
    }
    AsyncFunction("writeHomeCaptureLedger") { (ownerKey: String, sessionId: String, json: String, promise: Promise) in
      homeCaptureFileWork(promise) { try $0.writeLedger(ownerKey, sessionId: sessionId, json: json); return nil }
    }
    AsyncFunction("markHomeCaptureUploaded") { (ownerKey: String, sessionId: String, index: Double, ids: [String: String], promise: Promise) in
      homeCaptureFileWork(promise) {
        guard let index = homeCaptureIndex(index) else { throw HomeCaptureStoreError.invalidArgument }
        try $0.markUploaded(ownerKey, sessionId: sessionId, index: index, ids: ids)
        return nil
      }
    }
    AsyncFunction("deleteHomeCapture") { (ownerKey: String, sessionId: String, promise: Promise) in
      homeCaptureFileWork(promise) { try $0.delete(ownerKey, sessionId: sessionId); return nil }
    }
    // Consent withdrawal purge (privacy review P5): a running scan of the same owner inside the cutoff is interrupted
    // first, so its session is not left on disk; the store also deletes a still-active session on release.
    AsyncFunction("deleteAllHomeCaptures") { (ownerKey: String, beforeEpochMs: Double?, promise: Promise) in
      MainActor.assumeIsolated {
        guard (try? homeCaptureValidateOwner(ownerKey)) != nil else { promise.reject("INVALID_ARGUMENT", "INVALID_ARGUMENT"); return }
        if let beforeEpochMs, !beforeEpochMs.isFinite { promise.reject("INVALID_ARGUMENT", "INVALID_ARGUMENT"); return }
        self.homeCapture?.interruptForPurge(ownerKey: ownerKey, beforeEpochMs: beforeEpochMs)
        homeCaptureFileWork(promise) { try $0.deleteAll(ownerKey, beforeEpochMs: beforeEpochMs); return nil }
      }
    }.runOnQueue(.main)
    // OC-12 S4 test-stack depth capture (ProductDepthCapture.swift); JS shows it only with
    // EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1. Start (options: the form's answers, or `resumeCaptureId` for a paused capture)
    // rejects INVALID_ARGUMENT, BUSY, NOT_FOUND, UNSUPPORTED, STORAGE_FULL, STORAGE_FAILED, CAMERA_DENIED or INTERRUPTED,
    // else resolves {status: "finished" | "paused", captureId, frameCount, endReason} or {status: "cancelled"}. The file
    // functions run on Expo's queue and validate the owner key and capture id.
    Function("isProductDepthCaptureSupported") { () -> Bool in isProductDepthCaptureSupported() }
    AsyncFunction("startProductDepthCapture") { (ownerKey: String, labels: [String: String], options: [String: Any], promise: Promise) in
      MainActor.assumeIsolated { self.startProductDepthCapture(ownerKey: ownerKey, labels: labels, options: options, promise: promise) }
    }.runOnQueue(.main)
    // OC-12 S4R-2: while the capture is up, JS's rule engine sets the line, keeps the not-shot targets and asks for stills
    // (one at a time; BUSY, NOT_READY, FULL, STORAGE_FAILED or INVALID_ARGUMENT otherwise).
    AsyncFunction("setProductCaptureGuidance") { (state: [String: Any], promise: Promise) in
      MainActor.assumeIsolated { self.productDepthCapture?.setGuidance(state) }
      promise.resolve()
    }.runOnQueue(.main)
    // OC-12 §19: JS's own diagnostics line (the prompt key, the shutter state), only while a host with the test flag's
    // diagnostics is up; resolves false when there is none or the line is refused (ProductDepthDiagnostics.swift).
    // Device test 2: after the host has closed, a line still goes to the day file when a capture with diagnostics ran in
    // this app session (the skeleton and submit requests come after the capture, `event: "request"`).
    AsyncFunction("appendProductCaptureDiagnostics") { (fields: [String: Any], promise: Promise) in
      MainActor.assumeIsolated {
        if self.productDepthCapture?.appendDiagnostics(fields) == true { promise.resolve(true); return }
        promise.resolve(ProductDepthCapturePresenter.appendAfterCapture(fields))
      }
    }.runOnQueue(.main)
    AsyncFunction("setProductCaptureNotShot") { (targets: [String], promise: Promise) in
      MainActor.assumeIsolated {
        guard let capture = self.productDepthCapture else { promise.reject("NOT_READY", "NOT_READY"); return }
        if capture.setNotShot(targets) { promise.resolve() } else { promise.reject("INVALID_ARGUMENT", "INVALID_ARGUMENT") }
      }
    }.runOnQueue(.main)
    // OC-12 §20 (capture flow v2): the confirmed template, the sides JS's coverage marked unseen, JS's own end (its stop
    // rule, the cap, the photo route) and a stored still's crop for the AI call. Each resolves false / rejects NOT_READY
    // while no capture is up.
    AsyncFunction("setProductCaptureTemplate") { (templateId: String, promise: Promise) in
      MainActor.assumeIsolated { promise.resolve(self.productDepthCapture?.setTemplate(templateId) ?? false) }
    }.runOnQueue(.main)
    // OC-14 template optional: the capture goes on without a template (false while no capture is up or after a template).
    AsyncFunction("setProductCaptureNoTemplate") { (promise: Promise) in
      MainActor.assumeIsolated { promise.resolve(self.productDepthCapture?.setNoTemplate() ?? false) }
    }.runOnQueue(.main)
    AsyncFunction("setProductCaptureUnseen") { (sides: [String], promise: Promise) in
      MainActor.assumeIsolated { promise.resolve(self.productDepthCapture?.setUnseen(sides) ?? false) }
    }.runOnQueue(.main)
    // OC-12 §21: the start choice (walk / turn / both) and a stored still's face label.
    AsyncFunction("setProductCaptureTurnMode") { (mode: String, promise: Promise) in
      MainActor.assumeIsolated { promise.resolve(self.productDepthCapture?.setTurnMode(mode) ?? false) }
    }.runOnQueue(.main)
    // OC-12 §23 P1b: the vendor's "Çevirdim" (or the chip that says how far the product was turned), as a yaw in radians;
    // P1 follow-up 2: the sides the guided capture dropped. Both resolve false while no capture is up or when refused.
    AsyncFunction("setProductCaptureTurned") { (delta: Double, replace: Bool, promise: Promise) in
      MainActor.assumeIsolated { promise.resolve(self.productDepthCapture?.setTurned(delta, replace: replace) ?? false) }
    }.runOnQueue(.main)
    AsyncFunction("setProductCaptureDropped") { (sides: [String], promise: Promise) in
      MainActor.assumeIsolated { promise.resolve(self.productDepthCapture?.setDropped(sides) ?? false) }
    }.runOnQueue(.main)
    AsyncFunction("setProductCaptureFrameLabel") { (index: Int, face: String, confidence: Double?, promise: Promise) in
      MainActor.assumeIsolated { promise.resolve(self.productDepthCapture?.setFrameLabel(index, face: face, confidence: confidence) ?? false) }
    }.runOnQueue(.main)
    AsyncFunction("endProductCapture") { (kind: String, promise: Promise) in
      MainActor.assumeIsolated { promise.resolve(self.productDepthCapture?.endCapture(kind) ?? false) }
    }.runOnQueue(.main)
    AsyncFunction("prepareProductCaptureAiImage") { (index: Int, promise: Promise) in
      MainActor.assumeIsolated {
        guard let capture = self.productDepthCapture else { promise.reject("NOT_READY", "NOT_READY"); return }
        capture.prepareAiImage(index) { result in
          switch result {
          case .success(let image): promise.resolve(image)
          case .failure(let error): promise.reject(error.code, error.code)
          }
        }
      }
    }.runOnQueue(.main)
    AsyncFunction("captureProductStill") { (request: [String: Any], promise: Promise) in
      MainActor.assumeIsolated {
        guard let still = ProductCaptureStillRequest(request) else { promise.reject("INVALID_ARGUMENT", "INVALID_ARGUMENT"); return }
        guard let capture = self.productDepthCapture else { promise.reject("NOT_READY", "NOT_READY"); return }
        capture.captureStill(still) { result in
          switch result {
          case .success(let frame): promise.resolve(frame)
          case .failure(let error): promise.reject(error.code, error.code)
          }
        }
      }
    }.runOnQueue(.main)
    AsyncFunction("listProductDepthCaptures") { (ownerKey: String, promise: Promise) in
      productDepthFileWork(promise) { try $0.list(ownerKey) }
    }
    AsyncFunction("readProductDepthCaptureManifest") { (ownerKey: String, captureId: String, promise: Promise) in
      productDepthFileWork(promise) { try $0.readManifest(ownerKey, captureId: captureId) }
    }
    AsyncFunction("readProductDepthCaptureDraft") { (ownerKey: String, captureId: String, promise: Promise) in
      productDepthFileWork(promise) { try $0.readManifest(ownerKey, captureId: captureId, draft: true) }
    }
    // OC-12 S7 (the one request): a finished capture made resumable for one more still; then resume it as a paused one.
    AsyncFunction("prepareProductDepthAppend") { (ownerKey: String, captureId: String, promise: Promise) in
      // §22.3 (W1.1): the outcome goes to the diagnostics day file (`append`); the codes JS reads stay as they are.
      productDepthFileWork(promise) { store in
        do { _ = try store.prepareAppend(ownerKey, captureId: captureId) } catch {
          ProductDepthCapturePresenter.logAppend(code: (error as? ProductDepthStoreError)?.code ?? "STORAGE_FAILED")
          throw error
        }
        ProductDepthCapturePresenter.logAppend(code: nil)
        return nil
      }
    }
    // OC-12 S7b: the files the skeleton route takes (JS `productCaptureFileSource`; optional there, so an older client lacks it).
    AsyncFunction("listProductDepthCaptureFiles") { (ownerKey: String, captureId: String, promise: Promise) in
      productDepthFileWork(promise) { try $0.listFiles(ownerKey, captureId: captureId) }
    }
    // OC-15 P2 §4: the review grid's stills and their upright upload copies for the photo set (JS `productCaptureStillSource`;
    // optional there, so an older client lacks it). Prepare encodes up to 12 stills: off the main queue (Expo's default).
    AsyncFunction("listProductDepthCaptureStills") { (ownerKey: String, captureId: String, promise: Promise) in
      productDepthFileWork(promise) { try $0.listStills(ownerKey, captureId: captureId) }
    }
    AsyncFunction("prepareProductDepthUploadStills") { (ownerKey: String, captureId: String, indices: [Int], promise: Promise) in
      productDepthFileWork(promise) { try $0.prepareUploadStills(ownerKey, captureId: captureId, indices: indices) }
    }
    AsyncFunction("clearProductDepthUploadStills") { (ownerKey: String, captureId: String, promise: Promise) in
      productDepthFileWork(promise) { try $0.clearUploadStills(ownerKey, captureId: captureId); return nil }
    }
    AsyncFunction("deleteProductDepthCapture") { (ownerKey: String, captureId: String, promise: Promise) in
      productDepthFileWork(promise) { try $0.delete(ownerKey, captureId: captureId); return nil }
    }
    // OC-12 P2.5: one JS line (`{event, ...fields}`) into a recorded capture's events.jsonl; false (a no-op) when the
    // capture was not recorded (no `record: true`), or for an invalid owner, id or event. Nothing is read back.
    AsyncFunction("productDepthRecordEvent") { (ownerKey: String, captureId: String, event: [String: Any], promise: Promise) in
      guard let store = try? ProductDepthCaptureStore.standard() else { promise.resolve(false); return }
      promise.resolve(store.recordEvent(ownerKey, captureId: captureId, event: event))
    }
    // OC-12 P2.5 review I3: every recording of the owner (ProductDepthRecordings/<sha256(owner)>/); true when removed (or
    // none), false for an invalid owner or a removal that failed. The captures themselves are untouched.
    AsyncFunction("deleteProductDepthRecordings") { (ownerKey: String, promise: Promise) in
      guard let store = try? ProductDepthCaptureStore.standard() else { promise.resolve(false); return }
      promise.resolve(store.deleteRecordings(ownerKey))
    }
    // The detector model store is a single-flight actor; these never block or fail a capture. The request carries a
    // presigned link: it is validated natively and never logged or echoed back.
    // M5: the session's device key (ios/DeviceKey.swift). Results are plain objects: { ok, ... } or { ok: false, code }.
    AsyncFunction("deviceKeyCreate") { () -> [String: Any] in
      do {
        let made = try DeviceKeyStore().create()
        return ["ok": true, "publicKey": made.publicKey, "hardwareBacked": made.hardwareBacked]
      } catch { return ["ok": false, "code": "FAILED"] }
    }
    AsyncFunction("deviceKeySign") { (message: String) -> [String: Any] in
      do { return ["ok": true, "signature": try DeviceKeyStore().sign(Data(message.utf8))] }
      catch DeviceKeyError.noKey { return ["ok": false, "code": "NO_KEY"] }
      catch { return ["ok": false, "code": "FAILED"] }
    }
    AsyncFunction("deviceKeyDelete") { () -> Bool in DeviceKeyStore().delete() }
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
    // M9-3c: removes only the detector block and lane rows of one raw scan (the scan itself stays).
    AsyncFunction("stripRoomScanDetector") { (ownerKey: String, id: String, promise: Promise) in
      do { try RoomScanStore.stripRoomScanDetector(ownerKey, id: id); promise.resolve() }
      catch { promise.reject((error as? RoomScanStoreError)?.code ?? "NOT_FOUND", "Room scan detector data unavailable") }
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
      MainActor.assumeIsolated { self.startObjectReconstruction(captureId, evidence: nil, promise: promise) }
    }.runOnQueue(.main)
    // OC-06 06c: new functions, not new arguments, so an older dev client keeps working without frames (bridge contract).
    // As `reconstructObject`, and selects the reference frames first when `options` names the consenting user.
    AsyncFunction("reconstructObjectWithEvidence") { [self] (captureId: String, options: [String: String], promise: Promise) in
      MainActor.assumeIsolated {
        let userId = options["userId"] ?? ""
        // OC-11 rule 34(a) spike: `poses: "1"` only from a build with EXPO_PUBLIC_OBJECT_CAPTURE_POSES=1.
        self.startObjectReconstruction(captureId,
          evidence: userId.isEmpty ? nil : ObjectCaptureEvidenceRequest(userId: userId,
            consentVersion: options["consentVersion"] ?? "", grantedAt: options["grantedAt"] ?? ""),
          posesRequested: options["poses"] == "1", promise: promise)
      }
    }.runOnQueue(.main)
    // The same list without folder sizes (`bytes` is 0), for the outbox that runs on every return to the foreground.
    AsyncFunction("listObjectCapturesBrief") { (promise: Promise) in
      MainActor.assumeIsolated {
        #if targetEnvironment(simulator)
        promise.reject("UNSUPPORTED", "UNSUPPORTED")
        #else
        guard permitsCapabilityEntry(self.activeOperation) else { promise.reject("BUSY", "BUSY"); return }
        do { promise.resolve(try ObjectCaptureStore.list(sizes: false)) }
        catch { promise.reject("CAPTURE_FAILED", "CAPTURE_FAILED") }
        #endif
      }
    }.runOnQueue(.main)
    AsyncFunction("trimObjectCaptureToEvidence") { (captureId: String, promise: Promise) in
      MainActor.assumeIsolated {
        #if targetEnvironment(simulator)
        promise.reject("UNSUPPORTED", "UNSUPPORTED")
        #else
        self.objectCaptureFileWork(captureId, promise) { try $0.trimToEvidence() }
        #endif
      }
    }.runOnQueue(.main)
    AsyncFunction("removeObjectCaptureEvidence") { (captureId: String, promise: Promise) in
      MainActor.assumeIsolated {
        #if targetEnvironment(simulator)
        promise.reject("UNSUPPORTED", "UNSUPPORTED")
        #else
        self.objectCaptureFileWork(captureId, promise) { try $0.removeEvidence() }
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
          self.homeCapture?.interrupt()
          self.productDepthCapture?.interrupt()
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

  @MainActor private func startObjectReconstruction(_ captureId: String, evidence: ObjectCaptureEvidenceRequest?,
                                                    posesRequested: Bool = false, promise: Promise) {
    #if targetEnvironment(simulator)
    promise.reject("UNSUPPORTED", "UNSUPPORTED")
    #else
    guard (try? captureUUID(captureId)) != nil else { promise.reject("NOT_FOUND", "NOT_FOUND"); return }
    guard permitsCapabilityEntry(self.activeOperation) else { promise.reject("BUSY", "BUSY"); return }
    guard ObjectCapturePresentation.isSupported else { promise.reject("UNSUPPORTED", "UNSUPPORTED"); return }
    guard let store = try? ObjectCaptureStore.existing(captureId) else { promise.reject("NOT_FOUND", "NOT_FOUND"); return }
    self.activeOperation = .reconstruction
    let operation = ObjectReconstruction(store: store, evidence: evidence, posesRequested: posesRequested, progress: { [weak self] fraction in
      self?.sendEvent("onObjectReconstructionProgress", ["captureId": store.id.uuidString, "fraction": fraction])
    }) { [weak self] result, code in
      self?.reconstruction = nil; self?.activeOperation = nil
      if let code { promise.reject(code, code) } else { promise.resolve(result) }
    }
    self.reconstruction = operation
    operation.start()
    #endif
  }

  #if !targetEnvironment(simulator)
  /// A file change on one stored capture, refused while any capture or reconstruction runs.
  @MainActor private func objectCaptureFileWork(_ captureId: String, _ promise: Promise, _ work: (ObjectCaptureStore) throws -> Void) {
    guard (try? captureUUID(captureId)) != nil else { promise.reject("NOT_FOUND", "NOT_FOUND"); return }
    guard permitsCapabilityEntry(self.activeOperation) else { promise.reject("BUSY", "BUSY"); return }
    guard let store = try? ObjectCaptureStore.existing(captureId) else { promise.reject("NOT_FOUND", "NOT_FOUND"); return }
    do { try work(store); promise.resolve() }
    catch { promise.reject("CAPTURE_FAILED", "CAPTURE_FAILED") }
  }
  #endif

  private var homeCapture: HomeCapturePresenter?

  @MainActor private func startHomeCapture(labels: [String: String], options: [String: String], promise: Promise) {
    let ownerKey = options["ownerKey"] ?? ""
    guard (try? homeCaptureValidateOwner(ownerKey)) != nil, let sessionId = homeCaptureSessionId(options["sessionId"] ?? ""),
      let homeName = homeCaptureHomeName(options["homeName"] ?? "") else {
      promise.reject("INVALID_ARGUMENT", "INVALID_ARGUMENT"); return
    }
    guard permitsCapabilityEntry(activeOperation) else { promise.reject("BUSY", "BUSY"); return }
    guard RoomCaptureSession.isSupported else { promise.reject("UNSUPPORTED", "UNSUPPORTED"); return }
    guard let store = try? HomeCaptureStore.standard() else { promise.reject("STORAGE_FAILED", "STORAGE_FAILED"); return }
    // A session id is used once.
    guard (try? store.sessionFolder(ownerKey, sessionId: sessionId)) == nil else {
      promise.reject("INVALID_ARGUMENT", "INVALID_ARGUMENT"); return
    }
    activeOperation = .homeCapture
    let operation = HomeCapturePresenter(presenter: { [weak self] in self?.appContext?.utilities?.currentViewController() })
    homeCapture = operation
    operation.start(labels: labels, ownerKey: ownerKey, sessionId: sessionId, homeName: homeName, store: store,
                    onEvent: { [weak self] name, body in self?.sendEvent(name, body) }) { [weak self, weak operation] outcome in
      if let self, self.homeCapture === operation { self.homeCapture = nil; self.activeOperation = nil }
      switch outcome {
      case .finished(let result): promise.resolve(result)
      case .failure(let code): promise.reject(code, code)
      }
    }
  }

  private var productDepthCapture: ProductDepthCapturePresenter?

  @MainActor private func startProductDepthCapture(ownerKey: String, labels: [String: String], options: [String: Any], promise: Promise) {
    guard (try? RoomScanStore.validateOwner(ownerKey)) != nil else { promise.reject("INVALID_ARGUMENT", "INVALID_ARGUMENT"); return }
    guard permitsCapabilityEntry(activeOperation) else { promise.reject("BUSY", "BUSY"); return }
    guard isProductDepthCaptureSupported() else { promise.reject("UNSUPPORTED", "UNSUPPORTED"); return }
    guard let store = try? ProductDepthCaptureStore.standard() else { promise.reject("STORAGE_FAILED", "STORAGE_FAILED"); return }
    guard (ProductDepthCaptureStore.freeBytes() ?? 0) >= ProductDepthLimits.minFreeBytes else {
      promise.reject("STORAGE_FULL", "STORAGE_FULL"); return
    }
    activeOperation = .productDepth
    let operation = ProductDepthCapturePresenter(presenter: { [weak self] in self?.appContext?.utilities?.currentViewController() })
    productDepthCapture = operation
    operation.start(labels: labels, options: options, ownerKey: ownerKey, store: store,
                    onEvent: { [weak self] name, body in self?.sendEvent(name, body) }) { [weak self, weak operation] outcome in
      if let self, self.productDepthCapture === operation { self.productDepthCapture = nil; self.activeOperation = nil }
      switch outcome {
      case .finished(let result): promise.resolve(result)
      case .failure(let code): promise.reject(code, code)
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
    // P3-1c §5.1: start with an exterior segment, and the dev-only preview overlay (default off).
    let exteriorOptions = MultiRoomProbeExteriorOptions(startWithExterior: options["startWith"] == "exterior",
                                                        overlay: options["overlay"] == "1")
    operation.start(labels: labels, presentFallback: options["presentFallback"] == "1", detectorMode: detectorMode,
                    detectorClasses: detectorClasses, exteriorOptions: exteriorOptions) { [weak self, weak operation] outcome in
      if let self, self.multiRoomProbe === operation { self.multiRoomProbe = nil; self.activeOperation = nil }
      switch outcome {
      case .finished(let result): promise.resolve(result)
      case .failure(let code): promise.reject(code, code)
      }
    }
  }

  #endif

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

private func productDepthFileWork(_ promise: Promise, _ work: (ProductDepthCaptureStore) throws -> Any?) {
  do { promise.resolve(try work(ProductDepthCaptureStore.standard())) }
  catch {
    let code = (error as? ProductDepthStoreError)?.code ?? "STORAGE_FAILED"
    promise.reject(code, code)
  }
}

private func homeCaptureFileWork(_ promise: Promise, _ work: (HomeCaptureStore) throws -> Any?) {
  do { promise.resolve(try work(HomeCaptureStore.standard())) }
  catch {
    let code = (error as? HomeCaptureStoreError)?.code ?? "STORAGE_FAILED"
    promise.reject(code, code)
  }
}
