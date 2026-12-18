import CoreImage
import CryptoKit
import Foundation

// OC-12 S4R (docs/tasks/capture/OC-12-measured-skeleton.md §12, plan rule 39 d): the test-stack guided product capture's
// files. Documents/ProductDepth/<sha256(ownerKey)>/<captureId>/ holds NNN.jpg, NNN.depth, NNN.conf, NNN.mask (NNN = the
// zero-based frame index, three digits) and manifest.json (manifest v2, §12.3), which is written last and atomically: a
// folder without it is not a finished capture and is never read as one. A paused capture keeps draft.json (rewritten
// after every still) and world.map (ARKit's world map) instead, and is resumable; prune removes a folder with neither
// once no host writes it. OC-15 P2 §4.2: `upload/` holds the upright upload copies of the stills the vendor chose
// (`prepareUploadStills`), cleared before every prepare, by `clearUploadStills`, by `prepareAppend` and with the capture.
// Excluded from backup; 14-day retention like the other capture stores. Nothing here is logged.

enum ProductDepthStoreError: Error, Equatable {
  case invalidArgument, notFound, busy, storage, storageFull, encodeFailed
  var code: String {
    switch self {
    case .encodeFailed: return "ENCODE_FAILED"
    case .invalidArgument: return "INVALID_ARGUMENT"
    case .notFound: return "NOT_FOUND"
    case .busy: return "BUSY"
    case .storage: return "STORAGE_FAILED"
    case .storageFull: return "STORAGE_FULL"
    }
  }
}

enum ProductDepthLimits {
  static let maxFrames = 40
  /// The capture refuses to start below this much free space (40 high-resolution stills take roughly 150 MB).
  static let minFreeBytes: Int64 = 500 * 1024 * 1024
  /// A 12 MP still (4032 x 3024) is kept whole: thin parts' thickness comes from its silhouette (S5c).
  static let maxImageEdge: CGFloat = 4096
  /// OC-12 §19: a still whose JPEG could not be made at `maxImageEdge` is tried once more at this long edge.
  static let fallbackImageEdge: CGFloat = 3024
  static let jpegQuality: CGFloat = 0.9
  /// The stored product mask's long edge (UInt8, 0 or 255), aligned with the whole image.
  static let maxMaskEdge = 512
  static let retentionMillis: Int64 = 14 * 24 * 60 * 60 * 1000
}

/// A canonical UUID, lowercased (the folder name).
func productDepthCaptureId(_ value: String) -> String? {
  guard value.range(of: "^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$",
    options: .regularExpression) != nil, UUID(uuidString: value) != nil else { return nil }
  return value.lowercased()
}

/// OC-12 S7b: a depth or confidence file's name ("000.depth" ... "039.conf"), the only files the skeleton route takes.
func isProductDepthUploadFile(_ name: String) -> Bool {
  // `\z`, not `$`: `$` also matches before a final line break (S7b review nit).
  guard name.range(of: "^[0-9]{3}\\.(depth|conf)\\z", options: .regularExpression) != nil, let index = Int(name.prefix(3)) else { return false }
  return productDepthStem(index) != nil
}

/// OC-15 P2 §4.1: a still's file name ("000.jpg" ... "039.jpg"), the only files the photo-set listing and its upload
/// copies take (`\z`: no trailing line break).
func isProductDepthStillFile(_ name: String) -> Bool {
  guard name.range(of: "^[0-9]{3}\\.jpg\\z", options: .regularExpression) != nil, let index = Int(name.prefix(3)) else { return false }
  return productDepthStem(index) != nil
}

/// "000"..."039": the frame's file stem.
func productDepthStem(_ index: Int) -> String? {
  (0..<ProductDepthLimits.maxFrames).contains(index) ? String(format: "%03d", index) : nil
}

/// The machine identifier ("iPhone15,3"): the hardware model, never the user-given device name.
func productDepthDeviceModel() -> String {
  var info = utsname()
  uname(&info)
  let machine = withUnsafeBytes(of: &info.machine) { raw in
    String(decoding: raw.prefix { $0 != 0 }, as: UTF8.self)
  }
  return machine.isEmpty ? "unknown" : machine
}

// MARK: - Manifest v2 (docs/tasks/capture/OC-12-measured-skeleton.md §12.3; readers: apps/mobile/src/objectCapture/
// depthCapture.ts and packages/photo-model/src/fit/capture.ts, both tested on one shared fixture)

enum ProductCaptureVocabulary {
  /// OC-12 §20.4: `armchair` (a bergère or club chair) joins the three earlier templates.
  static let templates: Set<String> = ["cantilever_chair", "four_leg_chair", "box_cabinet", "armchair"]
  static let sides: [String] = ["front", "back", "left", "right", "top", "bottom"]
  static let viewTargets: Set<String> = ["front", "side", "three_quarter", "seat_top", "top"]
  static let closeupTargets: Set<String> = ["closeup_joint", "closeup_foot", "closeup_detail"]
  /// Every target a plan can ask for (not `manual`).
  static var plannedTargets: Set<String> { viewTargets.union(closeupTargets) }
  static let maxHints = 16
  static let maxHintLength = 200
  static let maxSizeMetres = 10.0

  static func isPart(_ value: String) -> Bool {
    value.range(of: "^[a-z][a-z0-9_]{0,31}$", options: .regularExpression) != nil
  }
  static func isLength(_ value: Double) -> Bool { value.isFinite && value > 0 && value <= maxSizeMetres }
}

struct ProductCaptureSize: Equatable {
  let width: Double, depth: Double, height: Double
  var isValid: Bool { [width, depth, height].allSatisfy(ProductCaptureVocabulary.isLength) }
  var json: [String: Any] { ["width": width, "depth": depth, "height": height] }
}

/// The product's box in world metres: `yaw` is the angle about +y from world +z to the product's front axis.
struct ProductCaptureBox: Equatable {
  let centre: [Double]
  let size: ProductCaptureSize
  let yaw: Double
  let floorY: Double
  var isValid: Bool { centre.count == 3 && centre.allSatisfy { $0.isFinite } && size.isValid && yaw.isFinite && floorY.isFinite }
  var json: [String: Any] { ["centre": centre, "size": size.json, "yaw": yaw, "floorY": floorY] }
}

/// OC-14 Finding B (docs/tasks/capture/OC-14-flow-fix-spec.md §3): the capture's first confirmed lock, its centre and yaw
/// (its front), kept in the draft only (`priorBox`) so a walk-mode resume or append relocalised into the draft's map can keep
/// the same front. Read from a `{centre, yaw}` object (a manifest `box`, such as an append's `appendBox`, has both).
struct ProductCapturePriorBox: Equatable {
  let centre: [Double]
  let yaw: Double
  var isValid: Bool { centre.count == 3 && centre.allSatisfy { $0.isFinite } && yaw.isFinite }
  var json: [String: Any] { ["centre": centre, "yaw": yaw] }

  init(centre: [Double], yaw: Double) { self.centre = centre; self.yaw = yaw }
  init(box: ProductCaptureBox) { self.init(centre: box.centre, yaw: box.yaw) }
  /// Nil unless `value` is an object with a 3-number `centre` and a number `yaw`, all finite.
  init?(json value: Any?) {
    guard let json = value as? [String: Any], let centre = (json["centre"] as? [NSNumber])?.map({ $0.doubleValue }),
      let yaw = (json["yaw"] as? NSNumber)?.doubleValue else { return nil }
    self.init(centre: centre, yaw: yaw)
    guard isValid else { return nil }
  }
}

/// OC-14 Finding B: the front a resumed session may keep: an append's finished box (`appendBox`; the first lock's front once
/// every session keeps it), else the draft's `priorBox`; nil without one.
func productCapturePrior(_ header: ProductCaptureHeader) -> ProductCapturePriorBox? {
  header.append ? ProductCapturePriorBox(json: header.appendBox) : header.priorBox
}

/// OC-12 §20.1: the header with the confirmed template; OC-14 template optional: it clears `templateNone`. Nil for an
/// unknown template.
func productCaptureWithTemplate(_ header: ProductCaptureHeader, _ templateId: String) -> ProductCaptureHeader? {
  guard ProductCaptureVocabulary.templates.contains(templateId) else { return nil }
  var next = header
  next.templateId = templateId
  next.templateConfirmed = true
  next.templateNone = false
  return next.isValid ? next : nil
}

/// OC-14 template optional: the header going on without a template (`templateId` keeps the placeholder, unconfirmed);
/// nil once a template was confirmed.
func productCaptureWithNoTemplate(_ header: ProductCaptureHeader) -> ProductCaptureHeader? {
  guard !header.templateConfirmed else { return nil }
  var next = header
  next.templateNone = true
  return next.isValid ? next : nil
}

/// OC-14 review: a resume (`segment > 0`) without the draft's world map runs in a new world, whose map then replaces the
/// saved one: the earlier world's `priorBox` goes (an append's prior is its `appendBox`, whose gate needs the map anyway).
func productCaptureSessionPriorBox(_ prior: ProductCapturePriorBox?, segment: Int, hasMap: Bool, append: Bool) -> ProductCapturePriorBox? {
  segment > 0 && !hasMap && !append ? nil : prior
}

/// OC-14 review: a lock may become the capture's `priorBox` only outside an append and while every stored still is of this
/// session (`segment`): a lock in a later world (an older draft without one, a resume) is not the capture's first front.
func productCaptureMayKeepPrior(frames: [[String: Any]], segment: Int, append: Bool) -> Bool {
  !append && frames.allSatisfy { ($0["segment"] as? Int) == segment }
}

/// OC-12 P2.3: the header with JS's full current list of dropped sides (repeats removed, order kept) in place of the old
/// one; `[]` clears it (the manifest and the draft then leave the key out). Nil for a word that is not a side.
func productCaptureReplacingDropped(_ header: ProductCaptureHeader, with sides: [String]) -> ProductCaptureHeader? {
  var next = header
  next.droppedRequests = sides.reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
  return next.isValid ? next : nil
}

/// A manifest `box` object back to a box (its `source` aside); nil when malformed or invalid.
func productCaptureBoxFromJSON(_ json: [String: Any]) -> ProductCaptureBox? {
  guard let centre = (json["centre"] as? [NSNumber])?.map({ $0.doubleValue }), let size = json["size"] as? [String: Any],
    let w = (size["width"] as? NSNumber)?.doubleValue, let d = (size["depth"] as? NSNumber)?.doubleValue,
    let h = (size["height"] as? NSNumber)?.doubleValue, let yaw = (json["yaw"] as? NSNumber)?.doubleValue,
    let floorY = (json["floorY"] as? NSNumber)?.doubleValue else { return nil }
  let box = ProductCaptureBox(centre: centre, size: ProductCaptureSize(width: w, depth: d, height: h), yaw: yaw, floorY: floorY)
  return box.isValid ? box : nil
}

/// The capture's form answers and the session's findings, everything in the manifest but the frames.
/// OC-12 §20 (capture flow v2): the form no longer asks the template, so the capture starts with a placeholder one
/// (`templateConfirmed` false) that JS sets once the vendor confirms the AI's name or picks a chip
/// (`setProductCaptureTemplate`); the AR measure lines' "Doğru" makes the confirmed size the `declared` one
/// (`sizeConfirmed`, the box's `source: "confirmed"`); the sides the vendor skipped join `declaredUnseen`.
struct ProductCaptureHeader {
  let captureId: String
  let createdAt: Date
  let deviceModel: String
  var templateId: String
  var declared: ProductCaptureSize?
  let againstWall: Bool
  let bottomVisible: Bool
  let materialHints: [String: String]
  var declaredUnseen: [String]
  var notShot: [String]
  var box: ProductCaptureBox?
  var templateConfirmed = false
  var sizeConfirmed = false
  /// OC-14 template optional: the capture goes on without a template (`setProductCaptureNoTemplate`); `templateId` keeps
  /// the placeholder, unconfirmed. The manifest's, the draft's and the list rows' `templateNone` (absent: false).
  var templateNone = false
  /// The manifest box's source: "depth", "declared" or "confirmed"; nil before a box.
  var boxSource: String?
  /// Flow v3 review (finding 2/7): the vendor's start choice, the manifest's `captureMode` ("walk", "turn" or "both", the
  /// default); the draft keeps it for a resume.
  var captureMode = "both"
  /// OC-12 §22.3 (W1.1): the draft of a finished capture reopened for one more still (`prepareAppend`). A paused append
  /// session's draft keeps it, so `reopen` still takes it although the manifest exists.
  var append = false
  /// OC-12 wave 1 Code Review: an append session's finished capture's manifest `box` as it was (its JSON, `source`
  /// included; nil when it was null). The append is relocalised into the same world frame, so its manifest keeps this box
  /// byte for byte instead of one locked at another yaw (or none); the draft carries it as `appendBox`.
  var appendBox: [String: Any]?
  /// OC-12 §23 P1 follow-up 2: the sides the guided capture asked twice without getting them and then dropped ("Bu açıyı
  /// alamadık"): not shot as asked, not against a wall (never in `declaredUnseen`), the server estimates them. The
  /// manifest's optional `droppedRequests` (absent when empty); the draft keeps it for a resume.
  var droppedRequests: [String] = []
  /// OC-14 Finding B: the capture's first confirmed lock (`ProductCapturePriorBox`), written once; the draft's `priorBox`
  /// (never the manifest's).
  var priorBox: ProductCapturePriorBox?
  /// OC-15 P2 §14.2: the catalogue product the capture is for (a lowercase UUID; nil when none was given or it was not a
  /// UUID). The manifest's, the draft's and the list rows' optional `productId` (absent when nil).
  var productId: String?

  var isValid: Bool {
    productDepthCaptureId(captureId) == captureId && ProductCaptureVocabulary.templates.contains(templateId)
      && deviceModel.range(of: "^[\\x21-\\x7e]{1,64}$", options: .regularExpression) != nil
      && (declared?.isValid ?? true) && (box?.isValid ?? true)
      && materialHints.count <= ProductCaptureVocabulary.maxHints
      && materialHints.allSatisfy { ProductCaptureVocabulary.isPart($0.key) && !$0.value.trimmingCharacters(in: .whitespaces).isEmpty
        && $0.value.count <= ProductCaptureVocabulary.maxHintLength }
      && Set(declaredUnseen).count == declaredUnseen.count && declaredUnseen.allSatisfy { ProductCaptureVocabulary.sides.contains($0) }
      && Set(notShot).count == notShot.count && notShot.allSatisfy { ProductCaptureVocabulary.plannedTargets.contains($0) }
      && ProductCaptureTurnMode(rawValue: captureMode) != nil
      && Set(droppedRequests).count == droppedRequests.count && droppedRequests.allSatisfy { ProductCaptureVocabulary.sides.contains($0) }
      && (priorBox?.isValid ?? true)
      && (productId.map { productDepthCaptureId($0) == $0 } ?? true)
  }

  /// The form's answers from the bridge's options (JS `startGuidedProductCapture`); nil when any of them is malformed.
  /// `declared` is `{width, depth, height}` in metres or absent; the lists are strings.
  static func fromOptions(_ options: [String: Any], captureId: String, createdAt: Date, deviceModel: String) -> ProductCaptureHeader? {
    guard let templateId = options["templateId"] as? String, let againstWall = options["againstWall"] as? Bool,
      let bottomVisible = options["bottomVisible"] as? Bool else { return nil }
    var declared: ProductCaptureSize?
    if let size = options["declared"] as? [String: Any] {
      guard let w = (size["width"] as? NSNumber)?.doubleValue, let d = (size["depth"] as? NSNumber)?.doubleValue,
        let h = (size["height"] as? NSNumber)?.doubleValue else { return nil }
      declared = ProductCaptureSize(width: w, depth: d, height: h)
    } else if options["declared"] != nil && !(options["declared"] is NSNull) { return nil }
    guard let hints = (options["materialHints"] ?? [String: String]()) as? [String: String],
      let unseen = (options["declaredUnseen"] ?? [String]()) as? [String] else { return nil }
    // §20: a draft carries whether the template and the size were confirmed (absent: not).
    var header = ProductCaptureHeader(captureId: captureId, createdAt: createdAt, deviceModel: deviceModel, templateId: templateId,
      declared: declared, againstWall: againstWall, bottomVisible: bottomVisible, materialHints: hints, declaredUnseen: unseen,
      notShot: [], box: nil, templateConfirmed: (options["templateConfirmed"] as? Bool) == true,
      sizeConfirmed: (options["sizeConfirmed"] as? Bool) == true && declared != nil)
    // OC-14 template optional: a draft going on without a template (absent: not; never with a confirmed template).
    header.templateNone = (options["templateNone"] as? Bool) == true && !header.templateConfirmed
    // Flow v3 review (finding 7): a draft carries the start choice (absent: "both"; anything else is malformed).
    if let mode = options["captureMode"], !(mode is NSNull) {
      guard let word = mode as? String, ProductCaptureTurnMode(rawValue: word) != nil else { return nil }
      header.captureMode = word
    }
    // P1 follow-up 2: a draft's dropped sides (absent: none; anything but a list of words is malformed).
    if let dropped = options["droppedRequests"], !(dropped is NSNull) {
      guard let words = dropped as? [String] else { return nil }
      header.droppedRequests = words
    }
    // OC-15 P2 §14.2: the product the capture is for; anything but a UUID string is dropped (never a failed start).
    header.productId = (options["productId"] as? String).flatMap(productDepthCaptureId)
    return header.isValid ? header : nil
  }
}

/// A frame's depth with its own pose: the still's, or the preview frame's just before it when the still has none.
/// `intrinsics` are in depth-map pixels.
struct ProductCaptureDepthRecord {
  let width: Int
  let height: Int
  let intrinsics: [Double]
  let transform: [Double]
  let timestamp: Double
  let hasConfidence: Bool

  var isValid: Bool {
    (1...4096).contains(width) && (1...4096).contains(height) && intrinsics.count == 4 && transform.count == 16
      && (intrinsics + transform).allSatisfy { $0.isFinite } && intrinsics[0] > 0 && intrinsics[1] > 0 && timestamp.isFinite && timestamp >= 0
  }
}

/// OC-12 §19 (device test 1): a still's ARKit light estimate as the record keeps it, nil when it says nothing (a
/// high-resolution still can carry a colour temperature of 0). Optional metadata never fails a frame.
func productCaptureLightRecord(ambientIntensity: Double, colorTemperature: Double) -> (ambientIntensity: Double, colorTemperature: Double)? {
  ambientIntensity.isFinite && ambientIntensity >= 0 && colorTemperature.isFinite && colorTemperature > 0
    ? (ambientIntensity, colorTemperature) : nil
}

/// The still's exposure as the record keeps it, nil when the duration is not a positive number (it can be 0 on a
/// high-resolution still).
func productCaptureExposureRecord(durationS: Double, offsetEV: Double) -> (durationS: Double, offsetEV: Double)? {
  durationS.isFinite && durationS > 0 && offsetEV.isFinite ? (durationS, offsetEV) : nil
}

/// One stored frame, numbers only. `intrinsics` are in the written JPEG's pixels; `transform` is the still's
/// camera-to-world matrix (`ARFrame.camera.transform`), column-major.
struct ProductCaptureFrameRecord {
  let index: Int
  let segment: Int
  let role: String
  let target: String
  let part: String?
  let imageWidth: Int
  let imageHeight: Int
  /// False when the still fell back to the preview frame (`capturedImage`).
  let highResolution: Bool
  let depth: ProductCaptureDepthRecord?
  let maskWidth: Int?
  let maskHeight: Int?
  let intrinsics: [Double]
  let transform: [Double]
  /// ARKit `lightEstimate`: ambient intensity (lumens, 1000 neutral) and colour temperature (K).
  let light: (ambientIntensity: Double, colorTemperature: Double)?
  /// `ARCamera.exposureDuration` (s) and `exposureOffset` (EV).
  let exposure: (durationS: Double, offsetEV: Double)?
  let sharpness: Double
  let timestamp: Double
  let auto: Bool
  /// OC-12 §21.3: the turn mode's estimate of the product's yaw at this still (radians, world frame, about +y through the
  /// manifest box's centre, 0 at the epoch's reference still); nil when the turn is not tracked or the still did not align.
  var productYaw: Double? = nil
  /// Flow v3 review (findings 2, 3): the turn epoch the still was shot in (a new one whenever the tracker restarts its
  /// reference), with the turn tracked only; and, with `productYaw`, the tracker's floor-plane shift [x, z] (m).
  var turnEpoch: Int? = nil
  var productShift: [Double]? = nil
  /// Flow v3 review round 2 (findings 5, 7): with the turn tracked, the floor point [x, z] (world m) the still's alignment
  /// turned about (the epoch's lock box centre; absent without a lock), and `turnUnresolved` (written only as true) when
  /// the still has no `productYaw`: the tracker could not run on it, refused it or found it ambiguous.
  var turnPivot: [Double]? = nil
  var turnUnresolved = false

  var isValid: Bool { invalidReason == nil }

  /// OC-12 §19: the first check the record fails (a fixed word, for the diagnostics line), nil when it is valid.
  var invalidReason: String? {
    guard productDepthStem(index) != nil else { return "index" }
    guard segment >= 0 else { return "segment" }
    guard role == "view" || role == "closeup",
      target == "manual" || (role == "view" && ProductCaptureVocabulary.viewTargets.contains(target))
        || (role == "closeup" && ProductCaptureVocabulary.closeupTargets.contains(target)) else { return "target" }
    guard part.map(ProductCaptureVocabulary.isPart) ?? true else { return "part" }
    guard (1...8192).contains(imageWidth), (1...8192).contains(imageHeight) else { return "imageSize" }
    guard depth?.isValid ?? true else { return "depth" }
    guard (maskWidth == nil) == (maskHeight == nil), maskWidth.map({ (1...8192).contains($0) }) ?? true,
      maskHeight.map({ (1...8192).contains($0) }) ?? true else { return "mask" }
    guard intrinsics.count == 4, intrinsics.allSatisfy({ $0.isFinite }), intrinsics[0] > 0, intrinsics[1] > 0 else { return "intrinsics" }
    guard transform.count == 16, transform.allSatisfy({ $0.isFinite }) else { return "transform" }
    guard sharpness.isFinite, sharpness >= 0 else { return "sharpness" }
    guard timestamp.isFinite, timestamp >= 0 else { return "timestamp" }
    if let light, productCaptureLightRecord(ambientIntensity: light.ambientIntensity, colorTemperature: light.colorTemperature) == nil { return "light" }
    if let exposure, productCaptureExposureRecord(durationS: exposure.durationS, offsetEV: exposure.offsetEV) == nil { return "exposure" }
    if let productYaw, !productYaw.isFinite { return "productYaw" }
    if let turnEpoch, turnEpoch < 0 { return "turnEpoch" }
    if let productShift, productShift.count != 2 || !productShift.allSatisfy({ $0.isFinite }) { return "productShift" }
    if let turnPivot, turnPivot.count != 2 || !turnPivot.allSatisfy({ $0.isFinite }) { return "turnPivot" }
    if turnUnresolved && (turnEpoch == nil || productYaw != nil) { return "turnUnresolved" }
    return nil
  }

  var json: [String: Any] {
    let stem = productDepthStem(index) ?? ""
    var depthJSON: Any = NSNull(), confidenceJSON: Any = NSNull(), maskJSON: Any = NSNull()
    if let depth {
      depthJSON = ["file": "\(stem).depth", "width": depth.width, "height": depth.height, "intrinsics": depth.intrinsics,
                   "transform": depth.transform, "timestamp": depth.timestamp] as [String: Any]
      if depth.hasConfidence { confidenceJSON = ["file": "\(stem).conf"] }
    }
    if let maskWidth, let maskHeight { maskJSON = ["file": "\(stem).mask", "width": maskWidth, "height": maskHeight] as [String: Any] }
    var out: [String: Any] = [
      "index": index, "segment": segment, "role": role, "target": target, "part": part.map { $0 as Any } ?? NSNull(),
      "image": ["file": "\(stem).jpg", "width": imageWidth, "height": imageHeight,
                "source": highResolution ? "high_resolution" : "preview"] as [String: Any],
      "depth": depthJSON, "confidence": confidenceJSON, "mask": maskJSON,
      "intrinsics": intrinsics, "transform": transform,
      "light": light.map { ["ambientIntensity": $0.ambientIntensity, "colorTemperature": $0.colorTemperature] as Any } ?? NSNull(),
      "exposure": exposure.map { ["durationS": $0.durationS, "offsetEV": $0.offsetEV] as Any } ?? NSNull(),
      "sharpness": sharpness, "timestamp": timestamp, "auto": auto,
    ]
    if let productYaw { out["productYaw"] = productYaw }
    if let turnEpoch { out["turnEpoch"] = turnEpoch }
    if let productShift { out["productShift"] = productShift }
    if let turnPivot { out["turnPivot"] = turnPivot }
    if turnUnresolved { out["turnUnresolved"] = true }
    return out
  }
}

/// Flow v3 review (finding 2): a "walk" manifest carries no turn fields. A still shot under "İkisi" before the vendor
/// chose walking keeps them in the draft (its epoch) but not in the manifest: the server never turns a walked capture.
func productCaptureWalkFrame(_ frame: [String: Any]) -> [String: Any] {
  var out = frame
  for key in ["productYaw", "productShift", "turnEpoch", "turnPivot", "turnUnresolved"] { out.removeValue(forKey: key) }
  return out
}

/// Manifest v2: nil unless the header and every frame are valid, the frames are 1-40 in index order, and the result is
/// valid JSON.
func productCaptureManifest(_ header: ProductCaptureHeader, frames: [[String: Any]]) -> [String: Any]? {
  guard header.isValid, (1...ProductDepthLimits.maxFrames).contains(frames.count),
    frames.enumerated().allSatisfy({ ($0.element["index"] as? Int) == $0.offset }) else { return nil }
  var manifest: [String: Any] = [
    "schemaVersion": 2, "captureId": header.captureId, "createdAt": homeCaptureISO(header.createdAt),
    "templateId": header.templateId, "device": ["model": header.deviceModel],
    "declared": header.declared.map { $0.json as Any } ?? NSNull(),
    "againstWall": header.againstWall, "bottomVisible": header.bottomVisible, "materialHints": header.materialHints,
    "declaredUnseen": header.declaredUnseen, "notShot": header.notShot,
    // Wave 1 Code Review: an append session's manifest keeps the finished capture's box as it was.
    "box": header.append ? (header.appendBox.map { $0 as Any } ?? NSNull()) : header.box.map { box -> Any in
      var json = box.json
      if let source = header.boxSource, ["depth", "declared", "confirmed"].contains(source) { json["source"] = source }
      return json
    } ?? NSNull(), "frames": header.captureMode == "walk" ? frames.map(productCaptureWalkFrame) : frames,
    // §20 (phone and server readers drop keys they do not know).
    "templateConfirmed": header.templateConfirmed, "sizeConfirmed": header.sizeConfirmed, "templateNone": header.templateNone,
    // Flow v3 review (finding 2): the vendor's start choice.
    "captureMode": header.captureMode,
  ]
  // P1 follow-up 2: the dropped sides, only when there are some (older readers never see the key).
  if !header.droppedRequests.isEmpty { manifest["droppedRequests"] = header.droppedRequests }
  // OC-15 P2 §14.2: the product, only when there is one.
  if let productId = header.productId { manifest["productId"] = productId }
  // A NaN or infinity would raise an Objective-C exception in JSONSerialization, not a Swift error.
  return JSONSerialization.isValidJSONObject(manifest) ? manifest : nil
}

// MARK: - Drafts (S4R-5): a capture the vendor paused (or the app left) is resumable

/// The draft: the manifest's shape with `status: "draft"`, 0-40 frames and the number of ARKit sessions so far
/// (`segments`). It is rewritten atomically after every stored still and every not-shot change, and removed when the
/// manifest is written. It never leaves the phone.
func productCaptureDraft(_ header: ProductCaptureHeader, frames: [[String: Any]], segments: Int) -> [String: Any]? {
  guard header.isValid, frames.count <= ProductDepthLimits.maxFrames, segments >= 1,
    frames.enumerated().allSatisfy({ ($0.element["index"] as? Int) == $0.offset }) else { return nil }
  // The box is found again live after a resume; it is not kept across ARKit sessions.
  var draft: [String: Any] = [
    "schemaVersion": 2, "status": "draft", "segments": segments, "captureId": header.captureId,
    "createdAt": homeCaptureISO(header.createdAt), "templateId": header.templateId, "device": ["model": header.deviceModel],
    "declared": header.declared.map { $0.json as Any } ?? NSNull(),
    "againstWall": header.againstWall, "bottomVisible": header.bottomVisible, "materialHints": header.materialHints,
    "declaredUnseen": header.declaredUnseen, "notShot": header.notShot, "box": NSNull(), "frames": frames,
    "templateConfirmed": header.templateConfirmed, "sizeConfirmed": header.sizeConfirmed, "captureMode": header.captureMode,
    "templateNone": header.templateNone,
  ]
  // §22.3 (W1.1): an append session's draft stays an append draft when it is rewritten (a still, a pause), with the
  // finished capture's box (wave 1 Code Review) for its manifest.
  if header.append { draft["append"] = true; draft["appendBox"] = header.appendBox.map { $0 as Any } ?? NSNull() }
  if !header.droppedRequests.isEmpty { draft["droppedRequests"] = header.droppedRequests }
  if let productId = header.productId { draft["productId"] = productId }
  // OC-14 Finding B: the first lock's front, draft only (absent before a lock).
  if let prior = header.priorBox { draft["priorBox"] = prior.json }
  return JSONSerialization.isValidJSONObject(draft) ? draft : nil
}

private func productCaptureParseISO(_ value: String) -> Date? {
  let formatter = ISO8601DateFormatter()
  formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  if let date = formatter.date(from: value) { return date }
  formatter.formatOptions = [.withInternetDateTime]
  return formatter.date(from: value)
}

/// A stored draft back to its header, frames and segment count; nil when anything is malformed. The frames keep their
/// JSON as written (each was valid when stored).
func productCaptureResume(_ draft: [String: Any]) -> (header: ProductCaptureHeader, frames: [[String: Any]], segments: Int)? {
  guard draft["schemaVersion"] as? Int == 2, draft["status"] as? String == "draft", let segments = draft["segments"] as? Int,
    let captureId = draft["captureId"] as? String, let created = (draft["createdAt"] as? String).flatMap(productCaptureParseISO),
    let model = (draft["device"] as? [String: Any])?["model"] as? String, let frames = draft["frames"] as? [[String: Any]] else { return nil }
  var options = draft
  if draft["declared"] is NSNull { options["declared"] = nil }
  guard var header = ProductCaptureHeader.fromOptions(options, captureId: captureId, createdAt: created, deviceModel: model),
    let notShot = draft["notShot"] as? [String] else { return nil }
  header.notShot = notShot
  header.append = draft["append"] as? Bool == true
  // Wave 1 Code Review: the finished capture's box, an object that reads back as a valid box or null (absent: null).
  if header.append, let appendBox = draft["appendBox"], !(appendBox is NSNull) {
    guard let json = appendBox as? [String: Any], productCaptureBoxFromJSON(json) != nil else { return nil }
    header.appendBox = json
  }
  // OC-14 Finding B: the first lock's front; a missing or malformed one is none (the session then takes the viewer's).
  header.priorBox = ProductCapturePriorBox(json: draft["priorBox"])
  // `fromOptions` already read the confirmation flags and the unseen sides the draft holds.
  guard header.isValid, productCaptureDraft(header, frames: frames, segments: segments) != nil else { return nil }
  return (header, frames, segments)
}

struct ProductDepthCaptureStore {
  private static let lock = NSRecursiveLock()
  /// Capture folders a host is writing: never pruned, listed as incomplete or deleted from the bridge.
  private static var active = Set<String>()

  let root: URL

  init(root: URL) { self.root = root }

  static func standard() throws -> ProductDepthCaptureStore {
    let documents = try FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
    let root = documents.appendingPathComponent("ProductDepth", isDirectory: true)
    guard isCapturePathContained(root, in: documents) else { throw ProductDepthStoreError.storage }
    return ProductDepthCaptureStore(root: root)
  }

  /// Free space for the documents volume ("important usage", what iOS would free for the app); nil when unknown.
  static func freeBytes() -> Int64? {
    guard let documents = try? FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true),
      let values = try? documents.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]) else { return nil }
    return values.volumeAvailableCapacityForImportantUsage
  }

  private static func key(_ folder: URL) -> String {
    folder.deletingLastPathComponent().lastPathComponent + "/" + folder.lastPathComponent
  }

  private static func prepare(_ folder: URL) throws {
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    var mutable = folder
    try mutable.setResourceValues(values)
  }

  private func ownerFolder(_ ownerKey: String, create: Bool) throws -> URL {
    do { try RoomScanStore.validateOwner(ownerKey) } catch { throw ProductDepthStoreError.invalidArgument }
    let hash = SHA256.hash(data: Data(ownerKey.utf8)).map { String(format: "%02x", $0) }.joined()
    let folder = root.appendingPathComponent(hash, isDirectory: true)
    if create {
      do { try Self.prepare(root); try Self.prepare(folder) } catch { throw ProductDepthStoreError.storage }
    }
    guard isCapturePathContained(folder, in: root) else { throw ProductDepthStoreError.invalidArgument }
    return folder
  }

  private func captureFolder(_ ownerKey: String, captureId: String) throws -> URL {
    guard let id = productDepthCaptureId(captureId) else { throw ProductDepthStoreError.invalidArgument }
    let owner = try ownerFolder(ownerKey, create: false)
    let folder = owner.appendingPathComponent(id, isDirectory: true)
    guard (try? folder.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true else { throw ProductDepthStoreError.notFound }
    guard isCapturePathContained(folder, in: owner) else { throw ProductDepthStoreError.invalidArgument }
    return folder
  }

  // MARK: Host side

  /// A new, active capture folder.
  func create(_ ownerKey: String, captureId: String) throws -> URL {
    Self.lock.lock(); defer { Self.lock.unlock() }
    guard let id = productDepthCaptureId(captureId) else { throw ProductDepthStoreError.invalidArgument }
    let owner = try ownerFolder(ownerKey, create: true)
    let folder = owner.appendingPathComponent(id, isDirectory: true)
    guard isCapturePathContained(folder, in: owner), !FileManager.default.fileExists(atPath: folder.path) else {
      throw ProductDepthStoreError.invalidArgument
    }
    do { try Self.prepare(folder) } catch { throw ProductDepthStoreError.storage }
    Self.active.insert(Self.key(folder))
    return folder
  }

  /// Writes one frame's files (no lock: only the host's serial queue writes into its own active folder).
  /// OC-12 wave 1 Code Review (M2): a still without depth, confidence or a mask first removes any file of that kind at its
  /// index (a crashed append can leave `003.depth`, `.conf` or `.mask` beside a later still 3 that has none).
  static func writeFrame(in folder: URL, index: Int, jpeg: Data, depth: [Float]?, confidence: [UInt8]?, mask: [UInt8]?) throws {
    guard let stem = productDepthStem(index) else { throw ProductDepthStoreError.invalidArgument }
    let options: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
    var stale: [String] = []
    if depth == nil { stale.append("depth") }
    if depth == nil || confidence == nil { stale.append("conf") }
    if mask == nil { stale.append("mask") }
    do {
      for kind in stale { try removeStaleFile(folder.appendingPathComponent("\(stem).\(kind)", isDirectory: false)) }
      try jpeg.write(to: folder.appendingPathComponent("\(stem).jpg"), options: options)
      // iOS is little-endian: the Float32 values are written as they are in memory.
      if let depth {
        try depth.withUnsafeBufferPointer { try Data(buffer: $0).write(to: folder.appendingPathComponent("\(stem).depth"), options: options) }
        if let confidence { try Data(confidence).write(to: folder.appendingPathComponent("\(stem).conf"), options: options) }
      }
      if let mask { try Data(mask).write(to: folder.appendingPathComponent("\(stem).mask"), options: options) }
    } catch {
      throw ProductDepthStoreError.storage
    }
  }

  /// Removes a frame file that the new still does not have; a file that is not there is fine, one that stays throws.
  private static func removeStaleFile(_ url: URL) throws {
    do { try FileManager.default.removeItem(at: url) } catch {
      if (try? url.resourceValues(forKeys: [.isRegularFileKey]))?.isRegularFile != nil { throw error }
    }
  }

  static func writeDraft(in folder: URL, _ draft: [String: Any]) throws {
    guard JSONSerialization.isValidJSONObject(draft),
      let data = try? JSONSerialization.data(withJSONObject: draft, options: [.sortedKeys]) else { throw ProductDepthStoreError.invalidArgument }
    do { try data.write(to: folder.appendingPathComponent("draft.json"), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]) }
    catch { throw ProductDepthStoreError.storage }
  }

  /// ARKit's world map of a paused capture (NSKeyedArchiver data): a resume relocalises to it so the new frames share the
  /// old ones' world frame.
  static func writeWorldMap(in folder: URL, _ data: Data) throws {
    do { try data.write(to: folder.appendingPathComponent("world.map"), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]) }
    catch { throw ProductDepthStoreError.storage }
  }

  static func readWorldMap(in folder: URL) -> Data? { try? Data(contentsOf: folder.appendingPathComponent("world.map")) }

  /// Whether the folder holds a draft on disk (OC-12 §19: a capture whose draft could not be rewritten still resumes
  /// from the last one written).
  static func hasDraft(in folder: URL) -> Bool {
    FileManager.default.fileExists(atPath: folder.appendingPathComponent("draft.json").path)
  }

  /// After the manifest: the draft and the world map go.
  /// At the finish: the draft goes. OC-12 S7 (the one request): the world map stays, on the phone only and for the
  /// capture's own life (deleted with it, at the latest by the 14-day prune), so one more still can be taken later in the
  /// same world frame (`prepareAppend`). It never leaves the phone (`listFiles` never lists it).
  static func removeDraft(in folder: URL) {
    try? FileManager.default.removeItem(at: folder.appendingPathComponent("draft.json"))
  }

  /// OC-12 §22.3 (W1.1): the finish. Device test 4: a capture finished in one go never wrote world.map (only a pause
  /// did), so its one request could not append a still (NOT_FOUND). Without a map, or when it does not write, the capture
  /// still finishes (it only cannot take an appended still).
  /// Owner follow-up (2026-11-28, atomic append): the manifest is the one commit point. It is serialised before anything is
  /// written (a manifest that does not serialise throws INVALID_ARGUMENT and touches nothing), every file is written
  /// atomically (a temporary file renamed over the old one), and the draft goes only after the manifest is written (a
  /// failed write leaves the draft, so the capture stays resumable). A first finish writes the fetched map before the
  /// manifest (a finished capture then always has its map when it has one at all). An append (the folder already holds a
  /// manifest) replaces the finished capture's map only after the new manifest is written: a failed or interrupted append
  /// leaves the earlier map, the manifest and the earlier stills byte-identical, and the append's new stills are
  /// referenced by nothing until the new manifest (`listFiles` and `discardAppend` go by the manifest's frames).
  static func writeFinished(in folder: URL, manifest: [String: Any], worldMap: Data?) throws {
    let data = try manifestData(manifest)
    let appending = FileManager.default.fileExists(atPath: folder.appendingPathComponent("manifest.json").path)
    if let worldMap, !appending { try? writeWorldMap(in: folder, worldMap) }
    try writeManifestData(in: folder, data)
    if let worldMap, appending { try? writeWorldMap(in: folder, worldMap) }
    removeDraft(in: folder)
  }

  /// Owner follow-up (2026-11-28): the map a pause or the app leaving the foreground writes beside the draft. An append
  /// session (`append`) writes none: its folder is a finished capture whose map must stay as it was until the new manifest
  /// is written (`writeFinished`); a paused append resumes relocalising to that same map, the world frame of every still.
  static func writeSessionWorldMap(in folder: URL, _ data: Data, append: Bool) throws {
    guard !append else { return }
    try writeWorldMap(in: folder, data)
  }

  /// OC-12 §22.3 (W1.1 follow-up): "Vazgeç" in an append session. The folder is a FINISHED capture, so it is never
  /// removed: only the session's new stills go (every frame file whose index is past the manifest's frames) and the draft.
  /// The manifest, the earlier stills and world.map stay as they were, so the capture reads exactly as before the append.
  /// An unreadable manifest leaves every still (only the draft goes). Called by the host on its own active folder.
  static func discardAppend(in folder: URL) {
    removeDraft(in: folder)
    guard let data = try? Data(contentsOf: folder.appendingPathComponent("manifest.json")),
      let manifest = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      let kept = (manifest["frames"] as? [Any])?.count,
      let names = try? FileManager.default.contentsOfDirectory(atPath: folder.path) else { return }
    for name in names where name.range(of: "^[0-9]{3}\\.(jpg|depth|conf|mask|ai\\.jpg)\\z", options: .regularExpression) != nil {
      guard let index = Int(name.prefix(3)), index >= kept else { continue }
      let url = folder.appendingPathComponent(name, isDirectory: false)
      guard isCapturePathContained(url, in: folder) else { continue }
      try? FileManager.default.removeItem(at: url)
    }
  }

  /// A draft's folder, active again for the resuming host, and the draft's JSON. NOT_FOUND without a draft or once the
  /// manifest exists; BUSY while another host writes it.
  func reopen(_ ownerKey: String, captureId: String) throws -> (folder: URL, draft: [String: Any]) {
    Self.lock.lock(); defer { Self.lock.unlock() }
    let folder = try captureFolder(ownerKey, captureId: captureId)
    guard !Self.active.contains(Self.key(folder)) else { throw ProductDepthStoreError.busy }
    let finished = FileManager.default.fileExists(atPath: folder.appendingPathComponent("manifest.json").path)
    guard let data = try? Data(contentsOf: folder.appendingPathComponent("draft.json")),
      let draft = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      // A finished capture reopens only through `prepareAppend` (its draft says `append`).
      !finished || draft["append"] as? Bool == true else { throw ProductDepthStoreError.notFound }
    Self.active.insert(Self.key(folder))
    return (folder, draft)
  }

  static func writeManifest(in folder: URL, _ manifest: [String: Any]) throws {
    try writeManifestData(in: folder, manifestData(manifest))
  }

  /// The manifest's JSON bytes (sorted keys); INVALID_ARGUMENT when it does not serialise (NaN, a non-JSON value).
  static func manifestData(_ manifest: [String: Any]) throws -> Data {
    guard JSONSerialization.isValidJSONObject(manifest),
      let data = try? JSONSerialization.data(withJSONObject: manifest, options: [.sortedKeys]) else {
      throw ProductDepthStoreError.invalidArgument
    }
    return data
  }

  /// Atomic: a temporary file renamed over manifest.json, so a failed or interrupted write leaves the earlier one whole.
  private static func writeManifestData(in folder: URL, _ data: Data) throws {
    do { try data.write(to: folder.appendingPathComponent("manifest.json"), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]) }
    catch { throw ProductDepthStoreError.storage }
  }

  /// Releases the host's hold; `discard` removes the folder (cancel, or an end with no frame). The AI crops go either
  /// way: they live only while the capture runs.
  func release(_ folder: URL, discard: Bool) {
    Self.lock.lock(); defer { Self.lock.unlock() }
    Self.active.remove(Self.key(folder))
    if discard { try? FileManager.default.removeItem(at: folder) } else { Self.removeAiImages(in: folder) }
  }

  // MARK: OC-12 §20.3: the AI's crops (host side, while the capture is active)

  /// "000.ai.jpg": a stored still's crop for the AI call.
  static func aiImageName(_ index: Int) -> String? { productDepthStem(index).map { "\($0).ai.jpg" } }

  /// A stored still's JPEG and its mask (nil when the still has none), read back for its AI crop.
  static func readFrameImage(in folder: URL, index: Int, mask: Bool) throws -> (jpeg: Data, mask: Data?) {
    guard let stem = productDepthStem(index) else { throw ProductDepthStoreError.invalidArgument }
    guard let jpeg = try? Data(contentsOf: folder.appendingPathComponent("\(stem).jpg")) else { throw ProductDepthStoreError.notFound }
    let maskData = mask ? try? Data(contentsOf: folder.appendingPathComponent("\(stem).mask")) : nil
    return (jpeg, maskData)
  }

  /// Writes a crop beside the still (protected like the frames) and returns its file URL.
  static func writeAiImage(in folder: URL, index: Int, _ data: Data) throws -> URL {
    guard let name = aiImageName(index) else { throw ProductDepthStoreError.invalidArgument }
    let url = folder.appendingPathComponent(name, isDirectory: false)
    guard isCapturePathContained(url, in: folder) else { throw ProductDepthStoreError.invalidArgument }
    do { try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]) } catch { throw ProductDepthStoreError.storage }
    return url
  }

  /// Removes every AI crop of a capture folder (at its end).
  static func removeAiImages(in folder: URL) {
    guard let names = try? FileManager.default.contentsOfDirectory(atPath: folder.path) else { return }
    for name in names where name.range(of: "^[0-9]{3}\\.ai\\.jpg\\z", options: .regularExpression) != nil {
      try? FileManager.default.removeItem(at: folder.appendingPathComponent(name, isDirectory: false))
    }
  }

  // MARK: Bridge side

  /// The owner's finished captures, newest first: `{captureId, createdAt, frameCount}` from each manifest.
  func list(_ ownerKey: String, now: Date = Date()) throws -> [[String: Any]] {
    Self.lock.lock(); defer { Self.lock.unlock() }
    pruneLocked(now: now)
    let owner = try ownerFolder(ownerKey, create: false)
    guard let folders = try? FileManager.default.contentsOfDirectory(at: owner, includingPropertiesForKeys: nil,
      options: .skipsHiddenFiles) else { return [] }
    let entries: [[String: Any]] = folders.compactMap { folder in
      guard let id = productDepthCaptureId(folder.lastPathComponent), id == folder.lastPathComponent,
        isCapturePathContained(folder, in: owner), !Self.active.contains(Self.key(folder)) else { return nil }
      let finished = (try? Data(contentsOf: folder.appendingPathComponent("manifest.json"))).map { ($0, "finished") }
      guard let (data, status) = finished ?? (try? Data(contentsOf: folder.appendingPathComponent("draft.json"))).map({ ($0, "draft") }),
        let manifest = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
      var row: [String: Any] = ["captureId": id, "createdAt": manifest["createdAt"] as? String ?? "", "status": status,
              "templateId": manifest["templateId"] as? String ?? "", "frameCount": (manifest["frames"] as? [Any])?.count ?? 0,
              "templateNone": manifest["templateNone"] as? Bool == true]
      // OC-15 P2 §14.2: the bound product (a mid-capture kill keeps the binding), only a UUID.
      if let productId = (manifest["productId"] as? String).flatMap(productDepthCaptureId) { row["productId"] = productId }
      return row
    }
    return entries.sorted { ($0["createdAt"] as? String ?? "") > ($1["createdAt"] as? String ?? "") }
  }

  /// The manifest's JSON text (`draft: true`: the draft's).
  func readManifest(_ ownerKey: String, captureId: String, draft: Bool = false) throws -> String {
    Self.lock.lock(); defer { Self.lock.unlock() }
    let folder = try captureFolder(ownerKey, captureId: captureId)
    guard !Self.active.contains(Self.key(folder)) else { throw ProductDepthStoreError.busy }
    let url = folder.appendingPathComponent(draft ? "draft.json" : "manifest.json")
    guard (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { throw ProductDepthStoreError.notFound }
    guard let data = try? Data(contentsOf: url), let text = String(data: data, encoding: .utf8) else {
      throw ProductDepthStoreError.storage
    }
    return text
  }

  /// OC-12 S7 (the card's one request, "one more photo from the right"): a FINISHED capture made resumable for more stills
  /// in the same world frame. Its manifest's frames become a draft (`append: true`, the next session number, no live box,
  /// the manifest's box kept as `appendBox` for the finish);
  /// the manifest itself and every frame's files are left as they are, so a cancelled append changes nothing that is
  /// read (the manifest still wins in `list`), and a finished one rewrites the manifest with the old frames first and the
  /// new ones after. NOT_FOUND without a manifest or without the kept world map; BUSY while a host writes it;
  /// INVALID_ARGUMENT when the manifest does not read back or already holds the most frames.
  func prepareAppend(_ ownerKey: String, captureId: String) throws -> [String: Any] {
    Self.lock.lock(); defer { Self.lock.unlock() }
    let folder = try captureFolder(ownerKey, captureId: captureId)
    guard !Self.active.contains(Self.key(folder)) else { throw ProductDepthStoreError.busy }
    let manifestURL = folder.appendingPathComponent("manifest.json")
    guard (try? manifestURL.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true,
      (try? folder.appendingPathComponent("world.map").resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else {
      throw ProductDepthStoreError.notFound
    }
    guard let data = try? Data(contentsOf: manifestURL), var draft = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      let frames = draft["frames"] as? [[String: Any]], frames.count < ProductDepthLimits.maxFrames else { throw ProductDepthStoreError.invalidArgument }
    draft["status"] = "draft"
    draft["segments"] = (frames.compactMap { $0["segment"] as? Int }.max() ?? 0) + 1
    // Wave 1 Code Review: the finished capture's box goes with the append draft (`appendBox`); the finish writes it back
    // unchanged. The draft's own `box` stays null (the live box is found again in the session).
    draft["appendBox"] = draft["box"] ?? NSNull()
    draft["box"] = NSNull()
    draft["append"] = true
    guard productCaptureResume(draft) != nil else { throw ProductDepthStoreError.invalidArgument }
    // OC-15 P2 §14.6: the upload copies are of the capture as it was; an append clears them.
    try Self.removeUploadFolder(in: folder)
    try Self.writeDraft(in: folder, draft)
    return draft
  }

  /// OC-12 S7b: a finished capture's depth and confidence files, `{name, uri}` with a `file://` URI, in name order. Only a
  /// finished capture (one with `manifest.json`; a draft is NOT_FOUND), never while a host writes it (BUSY). The stills,
  /// masks, draft and world map are never listed. Only these files leave the phone: the depth and confidence files listed
  /// here (to the test stack's skeleton route) and, OC-15 P2 §4.5, the upright upload copies in `upload/` of the stills the
  /// vendor chose and sent with "Yükle" (the photo-set route, `prepareUploadStills`). Never the original stills, the
  /// masks, the draft or the world map.
  func listFiles(_ ownerKey: String, captureId: String) throws -> [[String: String]] {
    Self.lock.lock(); defer { Self.lock.unlock() }
    let folder = try captureFolder(ownerKey, captureId: captureId)
    guard !Self.active.contains(Self.key(folder)) else { throw ProductDepthStoreError.busy }
    let manifest = folder.appendingPathComponent("manifest.json")
    guard (try? manifest.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { throw ProductDepthStoreError.notFound }
    // Owner follow-up (2026-11-28): only the manifest's frames (an append interrupted before its manifest leaves stills
    // past them, which nothing references yet); a manifest that does not read back lists nothing. OC-12 wave 1 Code Review
    // (M2): only the files the frames name (`depth.file`, `confidence.file`), never another NNN file beside them.
    guard let data = try? Data(contentsOf: manifest), let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      let frames = object["frames"] as? [Any] else { throw ProductDepthStoreError.storage }
    let named = Set(frames.flatMap { frame -> [String] in
      guard let frame = frame as? [String: Any] else { return [] }
      return ["depth", "confidence"].compactMap { ((frame[$0] as? [String: Any])?["file"] as? String) }
    })
    return named.filter(isProductDepthUploadFile).sorted().compactMap { name in
      let url = folder.appendingPathComponent(name, isDirectory: false)
      guard (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true, isCapturePathContained(url, in: folder) else { return nil }
      return ["name": name, "uri": url.absoluteString]
    }
  }

  // MARK: OC-15 P2 §4: the photo set's stills and their upload copies

  static let uploadFolderName = "upload"
  /// At most this many upload copies at once (the photo set's limit).
  static let maxUploadStills = 12

  /// A finished capture's folder for the photo-set calls and its manifest's frames (under the lock): BUSY while a host
  /// writes it, NOT_FOUND without `manifest.json` (a draft), STORAGE_FAILED when the manifest does not read back.
  private func finishedFrames(_ ownerKey: String, captureId: String) throws -> (folder: URL, frames: [[String: Any]]) {
    let folder = try captureFolder(ownerKey, captureId: captureId)
    guard !Self.active.contains(Self.key(folder)) else { throw ProductDepthStoreError.busy }
    let manifest = folder.appendingPathComponent("manifest.json")
    guard (try? manifest.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { throw ProductDepthStoreError.notFound }
    guard let data = try? Data(contentsOf: manifest), let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      let frames = object["frames"] as? [Any] else { throw ProductDepthStoreError.storage }
    return (folder, frames.compactMap { $0 as? [String: Any] })
  }

  /// The listing's rows (unlocked; callers hold the lock): one per manifest frame whose `image.file` is its own
  /// `NNN.jpg`, a regular file inside the capture folder (never a symbolic link or a folder).
  private static func stillRows(in folder: URL, frames: [[String: Any]]) -> [[String: Any]] {
    frames.compactMap { frame in
      guard let index = frame["index"] as? Int, let stem = productDepthStem(index), let image = frame["image"] as? [String: Any],
        let name = image["file"] as? String, name == "\(stem).jpg", isProductDepthStillFile(name) else { return nil }
      let url = folder.appendingPathComponent(name, isDirectory: false)
      guard (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true, isCapturePathContained(url, in: folder) else { return nil }
      let transform = (frame["transform"] as? [NSNumber])?.map { $0.doubleValue } ?? []
      var row: [String: Any] = [
        "index": index, "name": name, "uri": url.absoluteString,
        "role": frame["role"] as? String ?? "", "target": frame["target"] as? String ?? "",
        "sharpness": (frame["sharpness"] as? NSNumber)?.doubleValue ?? 0, "auto": frame["auto"] as? Bool == true,
        "width": image["width"] as? Int ?? 0, "height": image["height"] as? Int ?? 0,
        "turns": productCaptureUprightTurns(transform),
      ]
      if let face = frame["face"] as? String { row["face"] = face }
      return row
    }
  }

  /// OC-15 P2 §4.1: a finished capture's stills for the review grid, read-only, in index order:
  /// `{index, name, uri, role, target, face?, sharpness, auto, width, height, turns}` (`turns`: the counter-clockwise
  /// quarter turns that make the still upright, `productCaptureUprightTurns`). Only the stills the manifest's frames name.
  func listStills(_ ownerKey: String, captureId: String) throws -> [[String: Any]] {
    Self.lock.lock(); defer { Self.lock.unlock() }
    let (folder, frames) = try finishedFrames(ownerKey, captureId: captureId)
    return Self.stillRows(in: folder, frames: frames)
  }

  /// OC-15 P2 §4.2: the upload copies of the chosen stills (1-12 distinct indices of listed stills), written to
  /// `<capture>/upload/NNN.jpg` after `upload/` is cleared: upright, inside 2048 px, a baseline JPEG under the cap with no
  /// metadata (`productCaptureUploadImage`). Returns `{index, uri, bytes, width, height}` in the order asked. A bad index
  /// is INVALID_ARGUMENT before anything is touched (the earlier copies stay). After that, all or nothing: a still that
  /// does not read or encode is ENCODE_FAILED, a write STORAGE_FAILED, and `upload/` is removed again (never a shorter list).
  func prepareUploadStills(_ ownerKey: String, captureId: String, indices: [Int], context: CIContext = CIContext()) throws -> [[String: Any]] {
    Self.lock.lock(); defer { Self.lock.unlock() }
    let (folder, frames) = try finishedFrames(ownerKey, captureId: captureId)
    // Validated before anything is removed: bad indices leave the earlier copies as they were.
    guard (1...Self.maxUploadStills).contains(indices.count), Set(indices).count == indices.count else { throw ProductDepthStoreError.invalidArgument }
    var byIndex: [Int: (name: String, turns: Int)] = [:]
    for row in Self.stillRows(in: folder, frames: frames) {
      if let index = row["index"] as? Int, let name = row["name"] as? String, let turns = row["turns"] as? Int { byIndex[index] = (name, turns) }
    }
    guard indices.allSatisfy({ byIndex[$0] != nil }) else { throw ProductDepthStoreError.invalidArgument }
    do {
      try Self.removeUploadFolder(in: folder)
      let upload = folder.appendingPathComponent(Self.uploadFolderName, isDirectory: true)
      guard isCapturePathContained(upload, in: folder) else { throw ProductDepthStoreError.invalidArgument }
      do { try Self.prepare(upload) } catch { throw ProductDepthStoreError.storage }
      return try indices.map { index -> [String: Any] in
        guard let still = byIndex[index] else { throw ProductDepthStoreError.invalidArgument }
        let source = folder.appendingPathComponent(still.name, isDirectory: false)
        let target = upload.appendingPathComponent(still.name, isDirectory: false)
        guard isCapturePathContained(target, in: upload) else { throw ProductDepthStoreError.invalidArgument }
        let made: ProductCaptureUploadJpeg? = try autoreleasepool {
          guard let jpeg = try? Data(contentsOf: source) else { throw ProductDepthStoreError.encodeFailed }
          return productCaptureUploadImage(jpeg: jpeg, turns: still.turns, context: context)
        }
        guard let encoded = made, encoded.data.count <= ProductCaptureUploadLimits.maxBytes else { throw ProductDepthStoreError.encodeFailed }
        do { try encoded.data.write(to: target, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]) }
        catch { throw ProductDepthStoreError.storage }
        return ["index": index, "uri": target.absoluteString, "bytes": encoded.data.count, "width": encoded.width, "height": encoded.height]
      }
    } catch {
      try? Self.removeUploadFolder(in: folder)
      throw error
    }
  }

  /// OC-15 P2 §4.3: removes a capture's upload copies (after the photo set is sent, or when the vendor leaves the grid).
  /// BUSY while a host writes the capture; a capture without `upload/` is fine.
  func clearUploadStills(_ ownerKey: String, captureId: String) throws {
    Self.lock.lock(); defer { Self.lock.unlock() }
    let folder = try captureFolder(ownerKey, captureId: captureId)
    guard !Self.active.contains(Self.key(folder)) else { throw ProductDepthStoreError.busy }
    try Self.removeUploadFolder(in: folder)
  }

  /// Removes `<capture>/upload/` (no lock: callers hold it). Not there is fine; one that stays is STORAGE_FAILED. A
  /// symbolic link named `upload` (lstat: `attributesOfItem` does not follow the last component) is unlinked itself and
  /// never followed, so a capture can always be cleared and prepared again.
  private static func removeUploadFolder(in folder: URL) throws {
    let upload = folder.appendingPathComponent(uploadFolderName, isDirectory: true)
    guard let attributes = try? FileManager.default.attributesOfItem(atPath: upload.path) else { return }
    if attributes[.type] as? FileAttributeType == .typeSymbolicLink {
      guard unlink(upload.path) == 0 else { throw ProductDepthStoreError.storage }
      return
    }
    guard isCapturePathContained(upload, in: folder) else { throw ProductDepthStoreError.invalidArgument }
    do { try FileManager.default.removeItem(at: upload) } catch { throw ProductDepthStoreError.storage }
  }

  func delete(_ ownerKey: String, captureId: String) throws {
    Self.lock.lock(); defer { Self.lock.unlock() }
    let folder = try captureFolder(ownerKey, captureId: captureId)
    guard !Self.active.contains(Self.key(folder)) else { throw ProductDepthStoreError.busy }
    do { try FileManager.default.removeItem(at: folder) } catch { throw ProductDepthStoreError.storage }
    // OC-12 P2.5: the capture's recording goes with it.
    removeRecording(ownerKey, captureId: captureId)
  }

  // MARK: Retention

  /// OC-12 P2.5: also the recordings (7 days).
  func prune(now: Date = Date()) {
    Self.lock.lock(); defer { Self.lock.unlock() }
    pruneLocked(now: now)
    pruneRecordings(now: now)
  }

  /// Device-wide: a folder no host writes goes when it has neither a manifest nor a draft, or was made more than 14 days
  /// ago (a draft too).
  private func pruneLocked(now: Date) {
    let nowMillis = Int64(now.timeIntervalSince1970 * 1000)
    guard let owners = try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil,
      options: .skipsHiddenFiles) else { return }
    for owner in owners where owner.lastPathComponent.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
      && isCapturePathContained(owner, in: root) {
      guard let folders = try? FileManager.default.contentsOfDirectory(at: owner, includingPropertiesForKeys: [.creationDateKey],
        options: .skipsHiddenFiles) else { continue }
      for folder in folders where productDepthCaptureId(folder.lastPathComponent) == folder.lastPathComponent
        && isCapturePathContained(folder, in: owner) && !Self.active.contains(Self.key(folder)) {
        let hasManifest = FileManager.default.fileExists(atPath: folder.appendingPathComponent("manifest.json").path)
          || FileManager.default.fileExists(atPath: folder.appendingPathComponent("draft.json").path)
        let created = (try? folder.resourceValues(forKeys: [.creationDateKey]).creationDate).map { Int64($0.timeIntervalSince1970 * 1000) }
        let expired = created.map { $0 < nowMillis - ProductDepthLimits.retentionMillis } ?? false
        if !hasManifest || expired {
          try? FileManager.default.removeItem(at: folder)
          // OC-12 P2.5 review I2: an orphan (or expired) capture's recording goes with it.
          removeRecording(captureFolder: folder)
        }
      }
    }
  }
}

// MARK: - OC-12 P2.5: the capture recorder (docs/tasks/capture/OC-12-device-test-5-design.md §13, "P2.5 recorder build")

// Only a capture started with `record: true` (JS sends it on the test stack only) is recorded, into
// Documents/ProductDepthRecordings/<sha256(ownerKey)>/<captureId>/: frames/NNNNN.{depth,conf,mask,jpg,json} at most
// twice a second while the capture runs, and events.jsonl (one JSON object a line, `source` native or js). Excluded
// from backup, complete file protection; pruned after 7 days and removed with the capture. It never leaves the phone:
// no bridge function lists or reads it (`listFiles` lists only the capture folder's manifest files), a host test says so.

enum ProductDepthRecordingLimits {
  /// At most one recorded frame per this many seconds (2 Hz).
  static let frameInterval: TimeInterval = 0.5
  /// A frame is dropped rather than a third one queued on the writer queue.
  static let maxInFlight = 2
  static let retentionMillis: Int64 = 7 * 24 * 60 * 60 * 1000
  /// The recorded camera image's long edge and JPEG quality.
  static let imageEdge: CGFloat = 512
  static let jpegQuality: CGFloat = 0.7
  /// One events.jsonl line at most (a parsed AI answer fits; anything larger is refused).
  static let maxEventBytes = 256 * 1024
  static let maxFrames = 99_999
  /// OC-12 P2.5 review M1: one recording's frames at most (the bytes written, counted from a resume's frames on disk too).
  static let maxBytes: Int64 = 1024 * 1024 * 1024
  /// events.jsonl at most; a line past it is refused.
  static let maxEventsBytes: Int64 = 20 * 1024 * 1024
}

/// OC-12 P2.5 review M1: a recorded frame of `frameBytes` is written only inside the recording's byte budget and while
/// the volume keeps the capture store's own free-space floor (`ProductDepthLimits.minFreeBytes`, the stills' start
/// check); unknown free space writes nothing (as the start check).
func productDepthRecordingMayWrite(written: Int64, frameBytes: Int64, freeBytes: Int64?) -> Bool {
  guard let freeBytes, freeBytes >= ProductDepthLimits.minFreeBytes, frameBytes >= 0, written >= 0 else { return false }
  return written + frameBytes <= ProductDepthRecordingLimits.maxBytes
}

/// OC-12 P2.5 review M1: one more `lineBytes` line fits an events.jsonl of `existing` bytes (at most 20 MB).
func productDepthRecordingEventFits(existing: Int64, lineBytes: Int) -> Bool {
  existing >= 0 && existing + Int64(lineBytes) <= ProductDepthRecordingLimits.maxEventsBytes
}

/// "00042": a recorded frame's five-digit stem.
func productDepthRecordingStem(_ index: Int) -> String? {
  (0...ProductDepthRecordingLimits.maxFrames).contains(index) ? String(format: "%05d", index) : nil
}

/// One events.jsonl line: the event's own fields, then `t` (seconds on the session clock) and `source` (set here, never
/// taken from the caller). Nil when `event` is not a non-empty string, the object is not JSON, or the line is too long.
func productDepthRecordingEventLine(_ fields: [String: Any], source: String, t: TimeInterval) -> Data? {
  guard let name = fields["event"] as? String, !name.isEmpty, name.count <= 64, t.isFinite else { return nil }
  var line = fields
  line["t"] = t
  line["source"] = source
  guard JSONSerialization.isValidJSONObject(line),
    var data = try? JSONSerialization.data(withJSONObject: line, options: [.sortedKeys, .withoutEscapingSlashes]),
    data.count < ProductDepthRecordingLimits.maxEventBytes else { return nil }
  data.append(0x0A)
  return data
}

/// The session clock: ARKit's frame timestamps run on it (seconds since boot, as `systemUptime`).
func productDepthRecordingNow() -> TimeInterval { ProcessInfo.processInfo.systemUptime }

/// One capture's recording while its host runs: the 2 Hz throttle, the writer queue's in-flight count and the native
/// events. Thread-safe (the main queue reserves, the writer queue finishes).
final class ProductDepthRecorder: @unchecked Sendable {
  let folder: URL
  private let lock = NSLock()
  private var next: Int
  private var lastAt: TimeInterval?
  private var inFlight = 0
  private var _dropped = 0
  private var written: Int64
  private var _freeBytes: @Sendable () -> Int64?
  /// Frames and native lines not recorded: a frame past `maxInFlight` or `maxFrames`, one refused by the byte budget or
  /// the free-space floor, and a native line refused (events.jsonl full included).
  var dropped: Int { lock.lock(); defer { lock.unlock() }; return _dropped }
  /// The recording's frame bytes so far (a resume starts from its frames on disk).
  var bytesWritten: Int64 { lock.lock(); defer { lock.unlock() }; return written }
  /// The volume's free space, read before each frame's write (the store's `freeBytes`; replaceable in host tests).
  var freeBytes: @Sendable () -> Int64? {
    get { lock.lock(); defer { lock.unlock() }; return _freeBytes }
    set { lock.lock(); defer { lock.unlock() }; _freeBytes = newValue }
  }

  /// `folder` is the recording folder (`ProductDepthCaptureStore.openRecording`); a resumed capture continues its numbering
  /// and its byte count.
  init(folder: URL, freeBytes: @escaping @Sendable () -> Int64? = { ProductDepthCaptureStore.freeBytes() }) {
    self.folder = folder
    _freeBytes = freeBytes
    let frames = folder.appendingPathComponent("frames", isDirectory: true)
    let names = (try? FileManager.default.contentsOfDirectory(atPath: frames.path)) ?? []
    let indices = names.compactMap { name -> Int? in
      guard name.hasSuffix(".json") else { return nil }
      return Int(name.dropLast(5))
    }
    next = (indices.max() ?? -1) + 1
    written = names.reduce(Int64(0)) { sum, name in
      sum + Int64((try? frames.appendingPathComponent(name).resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
    }
  }

  /// A frame is due at `t` (no side effect).
  func isDue(at t: TimeInterval) -> Bool {
    lock.lock(); defer { lock.unlock() }
    return lastAt.map { t - $0 >= ProductDepthRecordingLimits.frameInterval - 1e-6 } ?? true
  }

  /// The index of the frame to record at `t`, or nil (not due, or `maxInFlight` already on the writer queue: that frame
  /// is dropped and the next one is due half a second later). A reserved frame must be ended with `finish()`.
  func reserve(at t: TimeInterval) -> Int? {
    lock.lock(); defer { lock.unlock() }
    guard lastAt.map({ t - $0 >= ProductDepthRecordingLimits.frameInterval - 1e-6 }) ?? true else { return nil }
    lastAt = t
    guard inFlight < ProductDepthRecordingLimits.maxInFlight, next <= ProductDepthRecordingLimits.maxFrames else { _dropped += 1; return nil }
    inFlight += 1
    next += 1
    return next - 1
  }

  func finish() {
    lock.lock(); defer { lock.unlock() }
    inFlight = max(0, inFlight - 1)
  }

  /// One native line (`source: "native"`).
  @discardableResult
  func event(_ name: String, _ fields: [String: Any] = [:], t: TimeInterval = productDepthRecordingNow()) -> Bool {
    var line = fields
    line["event"] = name
    let ok = ProductDepthCaptureStore.appendRecordingEvent(in: folder, line, source: "native", t: t)
    if !ok { lock.lock(); _dropped += 1; lock.unlock() }
    return ok
  }

  /// Writes a reserved frame's files on the writer queue (the json last: a frame without it is not one) and ends it.
  /// OC-12 P2.5 review M1: nothing is written (and the frame counts in `dropped`) past the 1 GB budget or under the
  /// store's free-space floor.
  @discardableResult
  func writeFrame(index: Int, json: [String: Any], jpeg: Data?, depth: [Float]?, confidence: [UInt8]?, mask: [UInt8]?) -> Bool {
    defer { finish() }
    let free = freeBytes()
    var reserved: Int64 = 0
    // The frame's bytes are reserved under the lock before its write (two writes in flight never pass the budget together).
    let bytes = try? ProductDepthCaptureStore.writeRecordingFrame(in: folder, index: index, json: json, jpeg: jpeg, depth: depth,
                                                                  confidence: confidence, mask: mask) { [self] size in
      lock.lock(); defer { lock.unlock() }
      guard productDepthRecordingMayWrite(written: written, frameBytes: size, freeBytes: free) else { return false }
      written += size
      reserved = size
      return true
    }
    lock.lock(); defer { lock.unlock() }
    guard bytes != nil else { written -= reserved; _dropped += 1; return false }
    return true
  }
}

extension ProductDepthCaptureStore {
  private static let recordingLock = NSLock()
  /// Recording folders a host writes: never pruned.
  private static var activeRecordings = Set<String>()
  private static let recordingProtection = FileProtectionType.complete

  /// Documents/ProductDepthRecordings (beside the capture root).
  var recordingsRoot: URL { root.deletingLastPathComponent().appendingPathComponent("ProductDepthRecordings", isDirectory: true) }

  private static func prepareRecording(_ folder: URL) throws {
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.protectionKey: recordingProtection])
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    var mutable = folder
    try mutable.setResourceValues(values)
  }

  /// The capture's recording folder (nil for an invalid owner or id); `create` makes it (root, owner, capture, frames).
  func recordingFolder(_ ownerKey: String, captureId: String, create: Bool = false) throws -> URL {
    do { try RoomScanStore.validateOwner(ownerKey) } catch { throw ProductDepthStoreError.invalidArgument }
    guard let id = productDepthCaptureId(captureId) else { throw ProductDepthStoreError.invalidArgument }
    let base = recordingsRoot
    let hash = SHA256.hash(data: Data(ownerKey.utf8)).map { String(format: "%02x", $0) }.joined()
    let owner = base.appendingPathComponent(hash, isDirectory: true)
    let folder = owner.appendingPathComponent(id, isDirectory: true)
    guard isCapturePathContained(owner, in: base), isCapturePathContained(folder, in: owner) else { throw ProductDepthStoreError.invalidArgument }
    if create {
      do {
        for step in [base, owner, folder, folder.appendingPathComponent("frames", isDirectory: true)] { try Self.prepareRecording(step) }
      } catch { throw ProductDepthStoreError.storage }
    }
    return folder
  }

  /// Opens (creates, or continues on a resume) the capture's recording and marks it active until `closeRecording`.
  func openRecording(_ ownerKey: String, captureId: String) throws -> ProductDepthRecorder {
    Self.recordingLock.lock(); defer { Self.recordingLock.unlock() }
    let folder = try recordingFolder(ownerKey, captureId: captureId, create: true)
    Self.activeRecordings.insert(folder.standardizedFileURL.path)
    return ProductDepthRecorder(folder: folder)
  }

  func closeRecording(_ recorder: ProductDepthRecorder) {
    Self.recordingLock.lock(); defer { Self.recordingLock.unlock() }
    Self.activeRecordings.remove(recorder.folder.standardizedFileURL.path)
  }

  /// Appends one line to the folder's events.jsonl (false: refused line, no recording folder, or a write that failed).
  static func appendRecordingEvent(in folder: URL, _ fields: [String: Any], source: String, t: TimeInterval) -> Bool {
    guard let line = productDepthRecordingEventLine(fields, source: source, t: t) else { return false }
    recordingLock.lock(); defer { recordingLock.unlock() }
    guard (try? folder.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true else { return false }
    let url = folder.appendingPathComponent("events.jsonl", isDirectory: false)
    if !FileManager.default.fileExists(atPath: url.path) {
      guard productDepthRecordingEventFits(existing: 0, lineBytes: line.count) else { return false }
      return FileManager.default.createFile(atPath: url.path, contents: line, attributes: [.protectionKey: recordingProtection])
    }
    guard let handle = try? FileHandle(forWritingTo: url) else { return false }
    defer { try? handle.close() }
    do {
      // OC-12 P2.5 review M1: events.jsonl stops at 20 MB.
      let end = try handle.seekToEnd()
      guard productDepthRecordingEventFits(existing: Int64(clamping: end), lineBytes: line.count) else { return false }
      try handle.write(contentsOf: line)
    } catch { return false }
    return true
  }

  /// The bridge's `productDepthRecordEvent`: one js line into a capture's recording; false (a no-op) when the capture
  /// has none (recording was off), or for an invalid owner, id or event.
  func recordEvent(_ ownerKey: String, captureId: String, event: [String: Any], t: TimeInterval = productDepthRecordingNow()) -> Bool {
    guard let folder = try? recordingFolder(ownerKey, captureId: captureId) else { return false }
    return Self.appendRecordingEvent(in: folder, event, source: "js", t: t)
  }

  /// One recorded frame's files (the stills' binary formats: Float32 little-endian depth, UInt8 confidence and mask); the
  /// bytes written. `allow` gets the frame's total size before anything is written: false writes nothing (STORAGE_FULL).
  @discardableResult
  static func writeRecordingFrame(in folder: URL, index: Int, json: [String: Any], jpeg: Data?, depth: [Float]?, confidence: [UInt8]?,
                                  mask: [UInt8]?, allow: (Int64) -> Bool = { _ in true }) throws -> Int64 {
    guard let stem = productDepthRecordingStem(index), JSONSerialization.isValidJSONObject(json),
      let data = try? JSONSerialization.data(withJSONObject: json, options: [.sortedKeys, .withoutEscapingSlashes]) else {
      throw ProductDepthStoreError.invalidArgument
    }
    let frames = folder.appendingPathComponent("frames", isDirectory: true)
    guard (try? frames.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true else { throw ProductDepthStoreError.notFound }
    let depthData = depth.map { values in values.withUnsafeBufferPointer { Data(buffer: $0) } }
    let confidenceData = depth != nil ? confidence.map { Data($0) } : nil
    let maskData = mask.map { Data($0) }
    let size = Int64(data.count) + [jpeg, depthData, confidenceData, maskData].reduce(Int64(0)) { $0 + Int64($1?.count ?? 0) }
    guard allow(size) else { throw ProductDepthStoreError.storageFull }
    let options: Data.WritingOptions = [.atomic, .completeFileProtection]
    do {
      if let jpeg { try jpeg.write(to: frames.appendingPathComponent("\(stem).jpg"), options: options) }
      if let depthData {
        try depthData.write(to: frames.appendingPathComponent("\(stem).depth"), options: options)
        if let confidenceData { try confidenceData.write(to: frames.appendingPathComponent("\(stem).conf"), options: options) }
      }
      if let maskData { try maskData.write(to: frames.appendingPathComponent("\(stem).mask"), options: options) }
      try data.write(to: frames.appendingPathComponent("\(stem).json"), options: options)
    } catch { throw ProductDepthStoreError.storage }
    return size
  }

  /// Removes the capture's recording (with the capture's delete); no recording is fine.
  func removeRecording(_ ownerKey: String, captureId: String) {
    guard let folder = try? recordingFolder(ownerKey, captureId: captureId) else { return }
    Self.recordingLock.lock(); defer { Self.recordingLock.unlock() }
    try? FileManager.default.removeItem(at: folder)
  }

  /// OC-12 P2.5 review I2: the recording of the capture folder `<root>/<sha256(owner)>/<captureId>` (same owner hash and
  /// id under ProductDepthRecordings), for a cancelled capture and a pruned orphan, where only the folder is known. A
  /// recording a host still writes is left (closed first by the host). No recording, or a folder outside the root: no-op.
  func removeRecording(captureFolder: URL) {
    let hash = captureFolder.deletingLastPathComponent().lastPathComponent
    let id = captureFolder.lastPathComponent
    guard hash.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil, productDepthCaptureId(id) == id,
      isCapturePathContained(captureFolder, in: root) else { return }
    let owner = recordingsRoot.appendingPathComponent(hash, isDirectory: true)
    let folder = owner.appendingPathComponent(id, isDirectory: true)
    guard isCapturePathContained(owner, in: recordingsRoot), isCapturePathContained(folder, in: owner) else { return }
    Self.recordingLock.lock(); defer { Self.recordingLock.unlock() }
    guard !Self.activeRecordings.contains(folder.standardizedFileURL.path) else { return }
    try? FileManager.default.removeItem(at: folder)
  }

  /// OC-12 P2.5 review I3: the bridge's `deleteProductDepthRecordings`: every recording of the owner
  /// (`ProductDepthRecordings/<sha256(owner)>/`), active ones too (their host then writes nothing: the folders are gone).
  /// False for an invalid owner; true when the owner has none.
  func deleteRecordings(_ ownerKey: String) -> Bool {
    guard (try? RoomScanStore.validateOwner(ownerKey)) != nil else { return false }
    let base = recordingsRoot
    let hash = SHA256.hash(data: Data(ownerKey.utf8)).map { String(format: "%02x", $0) }.joined()
    let owner = base.appendingPathComponent(hash, isDirectory: true)
    guard isCapturePathContained(owner, in: base) else { return false }
    Self.recordingLock.lock(); defer { Self.recordingLock.unlock() }
    guard FileManager.default.fileExists(atPath: owner.path) else { return true }
    return (try? FileManager.default.removeItem(at: owner)) != nil
  }

  /// Device-wide: a recording no host writes goes 7 days after it was made (or with no creation date to read).
  func pruneRecordings(now: Date = Date()) {
    Self.recordingLock.lock(); defer { Self.recordingLock.unlock() }
    let base = recordingsRoot
    let nowMillis = Int64(now.timeIntervalSince1970 * 1000)
    guard let owners = try? FileManager.default.contentsOfDirectory(at: base, includingPropertiesForKeys: nil, options: .skipsHiddenFiles) else { return }
    for owner in owners where owner.lastPathComponent.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
      && isCapturePathContained(owner, in: base) {
      guard let folders = try? FileManager.default.contentsOfDirectory(at: owner, includingPropertiesForKeys: [.creationDateKey],
        options: .skipsHiddenFiles) else { continue }
      for folder in folders where productDepthCaptureId(folder.lastPathComponent) == folder.lastPathComponent
        && isCapturePathContained(folder, in: owner) && !Self.activeRecordings.contains(folder.standardizedFileURL.path) {
        let created = (try? folder.resourceValues(forKeys: [.creationDateKey]).creationDate).map { Int64($0.timeIntervalSince1970 * 1000) }
        if created.map({ $0 < nowMillis - ProductDepthRecordingLimits.retentionMillis }) ?? true { try? FileManager.default.removeItem(at: folder) }
      }
    }
  }
}

/// OC-12 P2.5: [fx, fy, cx, cy] for `source` scaled to a `width` x `height` image (empty when either is not usable).
func productDepthRecordingScaled(_ intrinsics: [Double], from source: CGSize, to width: Int, _ height: Int) -> [Double] {
  guard intrinsics.count == 4, source.width > 0, source.height > 0 else { return [] }
  let sx = Double(width) / Double(source.width), sy = Double(height) / Double(source.height)
  return [intrinsics[0] * sx, intrinsics[1] * sy, intrinsics[2] * sx, intrinsics[3] * sy]
}
