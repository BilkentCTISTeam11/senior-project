import Foundation

// OC-12 §19 (device test 1, 2026-11-26): the test build's diagnostics file for the guided product capture. Only when JS
// passes `diagnostics: true` to startProductDepthCapture (the test-stack flag EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1), the
// host appends one JSON line per event to Documents/ProductDepthDiagnostics/<yyyy-MM-dd>.jsonl (UTC date). The folder is
// apart from the capture folders, so it survives a discarded capture, is excluded from backup and keeps at most 7 days
// (pruned when a capture starts).
// What a line may hold is fixed here: an event from `events`, keys from `schema`, and for each key a number, a flag, a
// word from a closed list, a plan step id (a target and a template part id) or a code (an upper-case word of at most
// 32 characters). NO images, NO depth, NO owner key or user id, NO free text from the user (a typed material
// hint can never pass: no key takes free words). JS appends its own decision lines (the prompt key and the shutter state)
// through `appendJS`, which refuses any key outside `jsKeys` and any line over `maxJSBytes`. Host-tested
// (tests/ProductCaptureMathTests.swift).
// Device test 2 (2026-11-26): a failed request's `detail` is the one text a line may hold: the system's error text
// (NSURLError's), our deadline or `HTTP <status>`, made by JS (xhrPost.ts `diagnosticsDetail`) and checked again here
// (`.detail`: one line of at most 120 characters, no URL, no bearer token, no control or bidi character). The prompt lines
// carry the camera's azimuth, elevation and distance to the (locked) box, the step's target and why it is asked.

enum ProductDiagnosticsLimits {
  static let folderName = "ProductDepthDiagnostics"
  /// Files of the last 7 UTC days (today included) are kept.
  static let retentionDays = 7
  static let maxLineBytes = 1024
  static let maxJSBytes = 768
  /// Device test 2: a prompt line has the prompt, shutter, step, the pose (3), the target (3) and why: 10. OC-12 §21.6: a
  /// recognise line has its kind, outcome, time, cost, template, parts, confidence, faces (2) and the reason: 10; a guide
  /// line the face, its yaw and confidence instead of the faces: 11.
  static let maxJSFields = 16
  /// The longest `detail` (characters).
  static let maxDetailLength = 120
}

/// What a value of a key may be.
enum ProductDiagnosticsKind {
  /// `fine`: a number rounded to 7 decimals (an AI call's cost in USD, about 0.0002 a call).
  /// `detail` (device test 2): a failed request's short reason (see the header); OC-12 §21.6 an AI answer's `reason` (its
  /// first 120 characters, the model's text only) is held to the same rule.
  /// `list` (§21.6): 1-8 distinct words of a closed list joined by commas ("leg,seat,back"); `sequence`: 1-4 words of a
  /// closed list joined by commas, repeats allowed (one face per image: "front,front"); `numbers`: 1-4 numbers joined by
  /// commas ("0.82,0.6"), each at most 4 decimals.
  case number, fine, flag, code, step, detail, numbers
  case word(Set<String>)
  case list(Set<String>)
  case sequence(Set<String>)
}

enum ProductDiagnosticsVocabulary {
  static let events: Set<String> = ["start", "floor", "tap", "vision", "box", "prompt", "shutter", "still", "stillFailed",
                                    "interruption", "interruptionEnded", "failure", "retry", "end", "stillTimeout",
                                    // OC-12 §20: the AR measure lines (native) and each AI call (JS).
                                    "measure", "ai", "template",
                                    // Device test 2: the skeleton and submit requests after the capture (JS).
                                    "request",
                                    // OC-12 §21: the start choice (native) and a still's face label (JS).
                                    "turnMode", "label",
                                    // OC-12 §22.3: the one request's append (W1.1) and the live turn alignments (W1.7), native.
                                    "append", "turnLive"]
  /// The prompt keys of apps/mobile/src/objectCapture/guidance.ts (`PROMPT_KEYS`) and guidedController.ts's own (the
  /// plan's end, the failed still, the shutter asked for after it). A key not listed here drops the JS line.
  static let prompts: Set<String> = ["tracking", "slow_down", "more_light", "find_floor", "pick_product", "find_product", "size_check",
                                     "back", "closer", "right", "left", "higher", "lower", "tilt_up", "tilt_down", "pan_left", "pan_right",
                                     "reframe", "steady", "hold", "capturing", "stored", "complete", "still_failed", "press_shutter",
                                     // OC-12 §20: the measure lines, a blurred still and the controller's phases.
                                     "measure", "blurred", "recognising", "proposal", "choose_template", "no_template", "finishing",
                                     // Device test 2: the 20 s fallback ("Buradan çek").
                                     "shoot_here"]
  static let shutterPhases: Set<String> = ["ready", "holding", "capturing", "stored"]
  /// The templates' material part ids (apps/mobile/src/objectCapture/shotPlan.ts `MATERIAL_PARTS`) and the AI's closed
  /// part roles (captureAi.ts `AI_ROLES`), the only parts a step id may name.
  static let partIds: Set<String> = ["frame", "seat", "back", "body", "door", "plinth", "leg", "cushion", "arm", "runner", "bend", "upright"]
  /// OC-12 §20.2: the adaptive loop's step ids name a product side too.
  static let sides: Set<String> = ["front", "back", "left", "right", "top", "bottom"]
  /// The AI's templates (captureAi.ts `AI_TEMPLATES`).
  static let aiTemplates: Set<String> = ProductCaptureVocabulary.templates.union(["none"])
  static let recordChecks: Set<String> = ["index", "segment", "target", "part", "imageSize", "depth", "mask", "intrinsics", "transform",
                                          "sharpness", "timestamp", "light", "exposure", "productYaw"]
  /// OC-12 §21.2: the faces an AI answer names and a frame's label takes.
  static let faces: Set<String> = ProductCaptureFaceVocabulary.faces
  /// The AI's part roles (captureAi.ts `AI_ROLES`).
  static let roles: Set<String> = ["runner", "bend", "upright", "arm", "seat", "back", "leg", "body", "plinth", "door", "cushion"]
  static let schema: [String: ProductDiagnosticsKind] = [
    // The plan and the session.
    "step": .step, "target": .step, "role": .word(["view", "closeup"]), "auto": .flag, "segment": .number, "frameCount": .number,
    "resumed": .flag, "declaredSet": .flag,
    // The floor and the tap.
    "floorFound": .flag, "floorClassified": .flag, "floorY": .number, "planeY": .number, "seedSet": .flag,
    "seedX": .number, "seedY": .number, "seedZ": .number,
    // Vision and the box.
    "instanceCount": .number, "label": .number, "maskCoverage": .number, "maskMargin": .number, "pointsBefore": .number,
    "pointsAfter": .number, "radius": .number, "centreX": .number, "centreZ": .number, "boxWidth": .number, "boxDepth": .number,
    "boxHeight": .number, "boxSource": .word(["depth", "declared", "confirmed"]), "declaredWidth": .number, "declaredDepth": .number,
    "declaredHeight": .number, "diffWidth": .number, "diffDepth": .number, "diffHeight": .number, "liveTolerance": .number,
    "resultTolerance": .number, "disagrees": .flag, "visionMisses": .number,
    // OC-12 P2.3: the wall behind the locked box, logged when its stable verdict changes.
    "wallBehind": .flag,
    // Tracking.
    "tracking": .word(["normal", "limited", "not_available"]),
    "trackingReason": .word(["initializing", "relocalizing", "excessive_motion", "insufficient_features"]),
    // JS's decisions.
    "prompt": .word(prompts), "shutter": .word(shutterPhases),
    // Stills.
    "outcome": .word(["stored", "failed"]), "code": .code, "check": .word(recordChecks), "highResolution": .flag, "depth": .flag,
    "mask": .flag, "jpegEdge": .number, "imageWidth": .number, "imageHeight": .number, "sharpness": .number, "lightNil": .flag,
    "exposureNil": .flag,
    // Interruptions and the end.
    "reason": .word(["background", "session", "points"]), "endKind": .word(["finished", "paused", "interrupted", "cancelled"]),
    // OC-12 §20: the measure lines ("Doğru" / "Yeniden ölç"), the template set from JS and each AI call (its kind, the
    // outcome, the time and the cost; never an image, an answer or its reason).
    "measureAction": .word(["start", "drag", "confirm", "again", "lock"]), "axis": .word(["width", "depth", "height"]),
    "confirmedWidth": .number, "confirmedDepth": .number, "confirmedHeight": .number,
    "kind": .word(["recognise", "guide", "skeleton", "submit"]), "ok": .flag, "ms": .number, "usd": .fine, "template": .word(aiTemplates),
    // Device test 2: a failed request's HTTP status and reason; a prompt's pose, target and why (guidedController.ts
    // `RequestWhy`); the box locked at "Doğru" (`measureAction: "lock"`) and the live box beside it.
    "status": .number, "detail": .detail,
    "azimuth": .number, "elevation": .number, "distance": .number, "targetAzimuth": .number, "targetElevation": .number,
    "targetDistance": .number, "why": .word(["opening", "missing_side", "missing_part", "more_views", "retake", "ai"]),
    "yaw": .number, "liveWidth": .number, "liveDepth": .number, "liveHeight": .number, "liveCentreX": .number, "liveCentreZ": .number,
    "lockCentreX": .number, "lockCentreZ": .number,
    // OC-14 Finding B: the lock's front, kept from the capture's first lock or turned to the camera.
    "frontSource": .word(["prior", "viewer"]),
    // OC-12 §21.3: the start choice and, per still, the product's turn (its yaw in degrees, the RMS in m, the inlier share,
    // the iterations, accepted).
    "turnMode": .word(["walk", "turn", "both"]), "turnYaw": .number, "turnRms": .number, "turnInliers": .number,
    "turnIterations": .number, "turnAccepted": .flag,
    // Flow v3 review (finding 4): the outline's inlier share, whether half a turn away fit as well, and the still's epoch.
    "turnOutline": .number, "turnAmbiguous": .flag, "turnEpoch": .number,
    // Flow v3 review round 2 (finding 5): the still has no productYaw although the turn is tracked.
    "turnUnresolved": .flag,
    // OC-12 §21.6: an AI answer's template, parts, confidence and reason (the model's text, its first 120 characters); its
    // face(s) (§21.2). A still's label: its frame, face, confidence and where it came from.
    "parts": .list(roles), "confidence": .number, "aiReason": .detail, "face": .word(faces), "faceConfidence": .number,
    "faceYaw": .number, "faces": .sequence(faces), "faceConfidences": .numbers, "frame": .number,
    "labelSource": .word(["ai", "phone", "unknown"]),
    // OC-12 §22.3 (W1.7): a live turn alignment (`turnLive`, with `yaw` in DEGREES there; the lock line's `yaw` is
    // radians): whether it was accepted or ambiguous, the inlier and outline shares, the iterations and the shift on the
    // floor in metres ("x,z").
    "accepted": .flag, "ambiguous": .flag, "inliers": .number, "outline": .number, "iterations": .number, "shift": .numbers,
    // Wave 1 Code Review (M7): a live pass with too few floor points (`reason: "points"`) and how many there were.
    "turnPoints": .number,
  ]
  static let jsEvents: Set<String> = ["prompt", "stillFailed", "ai", "request", "label"]
  static let jsKeys: Set<String> = ["prompt", "shutter", "step", "code", "kind", "ok", "ms", "usd", "template", "status", "detail",
                                    "azimuth", "elevation", "distance", "targetAzimuth", "targetElevation", "targetDistance", "why",
                                    "parts", "confidence", "aiReason", "face", "faceConfidence", "faceYaw", "faces", "faceConfidences",
                                    "frame", "labelSource"]
}

/// A value as a line keeps it, nil when the kind refuses it. Numbers are rounded to 4 decimals.
func productDiagnosticsValue(_ value: Any, kind: ProductDiagnosticsKind) -> Any? {
  switch kind {
  case .number:
    guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue.isFinite else { return nil }
    return (n.doubleValue * 10000).rounded() / 10000
  case .fine:
    guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue.isFinite else { return nil }
    return (n.doubleValue * 10_000_000).rounded() / 10_000_000
  case .flag:
    guard let n = value as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return nil }
    return n.boolValue
  case .code:
    guard let s = value as? String, s.range(of: "^[A-Z][A-Z0-9_]{0,31}\\z", options: .regularExpression) != nil else { return nil }
    return s
  case .step:
    // A plan step's id: a target, or a material close-up's `target:part` (a template part id, never the hint).
    guard let s = value as? String else { return nil }
    let pieces = s.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
    guard (1...2).contains(pieces.count),
      pieces[0] == "manual" || ProductCaptureVocabulary.plannedTargets.contains(pieces[0])
        || (pieces.count == 1 && ProductDiagnosticsVocabulary.sides.contains(pieces[0])),
      pieces.count == 1 || ProductDiagnosticsVocabulary.partIds.contains(pieces[1]) else { return nil }
    return s
  case .word(let words):
    guard let s = value as? String, words.contains(s) else { return nil }
    return s
  case .detail:
    guard let s = value as? String, productDiagnosticsDetailAllowed(s) else { return nil }
    return s
  case .list(let words):
    guard let s = value as? String else { return nil }
    let items = s.split(separator: ",", omittingEmptySubsequences: false).map(String.init)
    guard (1...8).contains(items.count), Set(items).count == items.count, items.allSatisfy({ words.contains($0) }) else { return nil }
    return s
  case .sequence(let words):
    guard let s = value as? String else { return nil }
    let items = s.split(separator: ",", omittingEmptySubsequences: false).map(String.init)
    guard (1...4).contains(items.count), items.allSatisfy({ words.contains($0) }) else { return nil }
    return s
  case .numbers:
    guard let s = value as? String else { return nil }
    let items = s.split(separator: ",", omittingEmptySubsequences: false).map(String.init)
    guard (1...4).contains(items.count),
      items.allSatisfy({ $0.range(of: "^-?[0-9]{1,3}(\\.[0-9]{1,4})?\\z", options: .regularExpression) != nil }) else { return nil }
    return s
  }
}

/// Device test 2: a `detail` a line may keep: 1-120 characters on one line, no control, line or paragraph separator, no
/// bidi embedding, override or isolate, no URL (`scheme://`) and no bearer token other than JS's `<token>` placeholder.
func productDiagnosticsDetailAllowed(_ s: String) -> Bool {
  guard !s.isEmpty, s.count <= ProductDiagnosticsLimits.maxDetailLength, s.trimmingCharacters(in: .whitespaces) == s else { return false }
  let banned: [ClosedRange<UInt32>] = [0x00...0x1f, 0x7f...0x9f, 0x2028...0x2029, 0x202a...0x202e, 0x2066...0x2069]
  guard !s.unicodeScalars.contains(where: { scalar in banned.contains { $0.contains(scalar.value) } }) else { return false }
  guard !s.contains("://") else { return false }
  return s.range(of: "(?i)bearer\\s+(?!<token>)\\S", options: .regularExpression) == nil
}

/// The UTC ISO time of a line, with milliseconds.
private func productDiagnosticsTime(_ date: Date) -> String {
  let formatter = ISO8601DateFormatter()
  formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  formatter.timeZone = TimeZone(identifier: "UTC")
  return formatter.string(from: date)
}

/// One line (without its line break): `{"event", "t", ...fields}` with the keys sorted. Fields whose key is not in the
/// schema or whose value its kind refuses are dropped; nil for an unknown event or a line over `maxLineBytes`.
func productDiagnosticsLine(event: String, fields: [String: Any], at date: Date) -> String? {
  guard ProductDiagnosticsVocabulary.events.contains(event) else { return nil }
  var line: [String: Any] = ["event": event, "t": productDiagnosticsTime(date)]
  for (key, value) in fields {
    guard key != "event", key != "t", let kind = ProductDiagnosticsVocabulary.schema[key],
      let kept = productDiagnosticsValue(value, kind: kind) else { continue }
    line[key] = kept
  }
  guard JSONSerialization.isValidJSONObject(line), let data = try? JSONSerialization.data(withJSONObject: line, options: [.sortedKeys]),
    data.count <= ProductDiagnosticsLimits.maxLineBytes, let text = String(data: data, encoding: .utf8) else { return nil }
  return text
}

/// JS's own line: refused whole (nil) unless its `event` is a JS event, it has at most `maxJSFields` other keys, every
/// one of them is a JS key with a value its kind accepts, and the line is at most `maxJSBytes`. It is marked `"by":"js"`.
func productDiagnosticsJSLine(_ fields: [String: Any], at date: Date) -> String? {
  guard let event = fields["event"] as? String, ProductDiagnosticsVocabulary.jsEvents.contains(event) else { return nil }
  let rest = fields.filter { $0.key != "event" }
  guard rest.count <= ProductDiagnosticsLimits.maxJSFields else { return nil }
  var line: [String: Any] = ["event": event, "t": productDiagnosticsTime(date), "by": "js"]
  for (key, value) in rest {
    guard ProductDiagnosticsVocabulary.jsKeys.contains(key), let kind = ProductDiagnosticsVocabulary.schema[key],
      let kept = productDiagnosticsValue(value, kind: kind) else { return nil }
    line[key] = kept
  }
  guard let data = try? JSONSerialization.data(withJSONObject: line, options: [.sortedKeys]),
    data.count <= ProductDiagnosticsLimits.maxJSBytes, let text = String(data: data, encoding: .utf8) else { return nil }
  return text
}

private func productDiagnosticsDay(_ date: Date) -> String {
  let formatter = DateFormatter()
  formatter.locale = Locale(identifier: "en_US_POSIX")
  formatter.calendar = Calendar(identifier: .gregorian)
  formatter.timeZone = TimeZone(identifier: "UTC")
  formatter.dateFormat = "yyyy-MM-dd"
  return formatter.string(from: date)
}

/// "2026-11-26.jsonl": the day's file (UTC).
func productDiagnosticsFileName(_ date: Date) -> String { productDiagnosticsDay(date) + ".jsonl" }

/// Whether a file in the diagnostics folder goes: a day file older than the last `retentionDays` UTC days. Any other
/// name is left alone.
func productDiagnosticsExpired(_ name: String, now: Date) -> Bool {
  guard name.range(of: "^[0-9]{4}-[0-9]{2}-[0-9]{2}\\.jsonl\\z", options: .regularExpression) != nil else { return false }
  let formatter = DateFormatter()
  formatter.locale = Locale(identifier: "en_US_POSIX")
  formatter.calendar = Calendar(identifier: .gregorian)
  formatter.timeZone = TimeZone(identifier: "UTC")
  formatter.dateFormat = "yyyy-MM-dd"
  guard let day = formatter.date(from: String(name.prefix(10))), let today = formatter.date(from: productDiagnosticsDay(now)) else { return false }
  let days = Int((today.timeIntervalSince(day) / 86400).rounded())
  return days >= ProductDiagnosticsLimits.retentionDays
}

/// The diagnostics folder's writer: lines are appended on its own serial queue, never on the main thread.
final class ProductDepthDiagnostics: @unchecked Sendable {
  let folder: URL
  private let queue = DispatchQueue(label: "com.keyif.product-depth.diagnostics", qos: .utility)

  init(folder: URL) { self.folder = folder }

  /// Documents/ProductDepthDiagnostics, made and excluded from backup; nil when the documents folder is not there.
  static func standard() -> ProductDepthDiagnostics? {
    guard let documents = try? FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
    else { return nil }
    let folder = documents.appendingPathComponent(ProductDiagnosticsLimits.folderName, isDirectory: true)
    guard isCapturePathContained(folder, in: documents) else { return nil }
    let diagnostics = ProductDepthDiagnostics(folder: folder)
    return diagnostics.prepare() ? diagnostics : nil
  }

  private func prepare() -> Bool {
    do {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
        attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      var mutable = folder
      try mutable.setResourceValues(values)
      return true
    } catch { return false }
  }

  /// Removes the day files older than the retention (run when a capture starts).
  func prune(now: Date = Date()) {
    queue.sync {
      guard let names = try? FileManager.default.contentsOfDirectory(atPath: folder.path) else { return }
      for name in names where productDiagnosticsExpired(name, now: now) {
        try? FileManager.default.removeItem(at: folder.appendingPathComponent(name, isDirectory: false))
      }
    }
  }

  func append(_ event: String, _ fields: [String: Any] = [:], now: Date = Date()) {
    guard let line = productDiagnosticsLine(event: event, fields: fields, at: now) else { return }
    write(line, now: now)
  }

  /// JS's line; false when refused.
  func appendJS(_ fields: [String: Any], now: Date = Date()) -> Bool {
    guard let line = productDiagnosticsJSLine(fields, at: now) else { return false }
    write(line, now: now)
    return true
  }

  /// Waits for the queued lines (tests).
  func flush() { queue.sync {} }

  private func write(_ line: String, now: Date) {
    let url = folder.appendingPathComponent(productDiagnosticsFileName(now), isDirectory: false)
    queue.async {
      let data = Data((line + "\n").utf8)
      if !FileManager.default.fileExists(atPath: url.path) {
        FileManager.default.createFile(atPath: url.path, contents: data,
                                       attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        return
      }
      guard let handle = try? FileHandle(forWritingTo: url) else { return }
      defer { try? handle.close() }
      _ = try? handle.seekToEnd()
      try? handle.write(contentsOf: data)
    }
  }
}

/// OC-12 §22.3 (W1.1): the `append` line of the one request's `prepareProductDepthAppend`: `ok`, and the store's code when
/// it refused (NOT_FOUND without a manifest or the kept world map, BUSY while a host writes, ...).
func productDepthAppendFields(code: String?) -> [String: Any] {
  guard let code else { return ["ok": true] }
  return ["ok": false, "code": code]
}
