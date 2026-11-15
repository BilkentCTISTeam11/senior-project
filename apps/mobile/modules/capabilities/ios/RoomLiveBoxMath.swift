import Foundation
import CoreGraphics
import simd

// M9-6 S1-core: the pure, UIKit-free maths of the live 3D boxes drawn over the room scan (spec `M9-6-live-detector-boxes-spec.md` rev 2).
// Host-compilable (Foundation, CoreGraphics and simd only; no ARKit, RoomPlan, UIKit or ProcessInfo): every environment value is an input.
// Numbers only: nothing here touches a frame, a pixel buffer, depth, a screenshot, a file or the network (guarded by RoomLiveBoxGuardTests.py in S1-view).

/// Compile-time switches: a one-line revert without touching the wiring.
enum RoomLiveBoxes {
  static let detectorEnabled = true
  static let manualEnabled = true
}

enum RoomLiveBoxKind: Int { case manual = 0, detector = 1, lane = 2 }
enum RoomLiveBoxStyle { case solid, dashed, dotted }

/// One world box (or manual surface marker) to draw. `center`/`size`/`yaw` are in ARSession world coordinates (`yaw` about +Y, as
/// `DetectorClusterBox.transform`); `anchor` is `WALL`, `FLOOR` or `CEILING`. A manual marker has `size` = its marker extent and the surface `normal`.
struct RoomLiveBox: Equatable {
  var id: String
  var kind: RoomLiveBoxKind
  var style: RoomLiveBoxStyle
  var key: String
  var label: String
  var center: SIMD3<Float>
  var size: SIMD3<Float>
  var yaw: Float
  var anchor: String
  var normal: SIMD3<Float>?
  /// Detector only: the ids of the clusters this box's cluster absorbed in a wall or ground merge. A track under one of them is the same object, now led by
  /// this cluster, so the tracker hands it over (and only then: a merge is the one way an id changes).
  var aliases: [String] = []
}

/// What the plan hands the display: boxes by hysteresis generation. `laneBoxes` stays empty until S1-lane.
struct RoomLiveBoxPlanOutput {
  var boxes: [RoomLiveBox] = []
  var laneBoxes: [RoomLiveBox] = []
  /// Detector clusters the Done snapshot would drop as `manualProximity` (the user's own marker replaces them), capped at 60.
  var hiddenManualIds: [String] = []
  /// FLOOR/CEILING clusters hidden by the outside-room rule (`DETECTED_OUTSIDE_MAX`).
  var hiddenOutside = 0
}

// MARK: - Mailboxes

/// The detector queue offers one output per live plan (the generation is assigned inside the lock); the main-thread display peeks.
final class DetectorLiveBoxMailbox: @unchecked Sendable {
  private let lock = NSLock()
  private var generation = 0
  private var latest: RoomLiveBoxPlanOutput?
  private var closed = false
  func offer(_ output: RoomLiveBoxPlanOutput) {
    lock.lock(); defer { lock.unlock() }
    guard !closed else { return }
    generation += 1; latest = output
  }
  func peek() -> (generation: Int, output: RoomLiveBoxPlanOutput)? {
    lock.lock(); defer { lock.unlock() }
    guard !closed, let latest else { return nil }
    return (generation, latest)
  }
  func close() { lock.lock(); closed = true; latest = nil; lock.unlock() }
}

/// The host's manual marks for the live plan's `manualProximity` rule (see = get): the main thread offers, the detector queue peeks.
final class DetectorManualMailbox: @unchecked Sendable {
  private let lock = NSLock()
  private var latest: [DetectorManualPoint] = []
  private var closed = false
  func offer(_ points: [DetectorManualPoint]) { lock.lock(); defer { lock.unlock() }; if !closed { latest = points } }
  func peek() -> [DetectorManualPoint] { lock.lock(); defer { lock.unlock() }; return closed ? [] : latest }
  func close() { lock.lock(); closed = true; latest = []; lock.unlock() }
}

// MARK: - Projection (the exact inverse of the marking ray)

/// A point is in front of the camera only when its camera-space z is below `-zNear`.
let roomLiveNearPlane: Float = 0.05

/// Numbers only: the camera pose and model plus the viewport mapping of one `ARFrame` (built from `FrameMetadata` in the overlay file).
/// `display` is `frame.displayTransform(for: orientation, viewportSize: viewport)`, the transform `placementRay` inverts.
struct RoomLiveBoxCamera {
  let transform: simd_float4x4
  let inverse: simd_float4x4
  let intrinsics: simd_float3x3
  let imageResolution: SIMD2<Float>
  let display: CGAffineTransform
  let viewport: CGSize
  init(transform: simd_float4x4, intrinsics: simd_float3x3, imageResolution: SIMD2<Float>, display: CGAffineTransform, viewport: CGSize) {
    self.transform = transform; inverse = transform.inverse; self.intrinsics = intrinsics
    self.imageResolution = imageResolution; self.display = display; self.viewport = viewport
  }
  var position: SIMD3<Float> { SIMD3(transform.columns.3.x, transform.columns.3.y, transform.columns.3.z) }
  /// False for a camera that cannot project (non-positive or non-finite intrinsics, resolution or viewport, a non-invertible transform).
  var isUsable: Bool {
    let k = intrinsics
    return [k.columns.0.x, k.columns.1.y, k.columns.2.x, k.columns.2.y, imageResolution.x, imageResolution.y].allSatisfy { $0.isFinite }
      && k.columns.0.x > 0 && k.columns.1.y > 0 && imageResolution.x > 0 && imageResolution.y > 0
      && viewport.width > 0 && viewport.height > 0 && viewport.width.isFinite && viewport.height.isFinite
      && (0..<4).allSatisfy { c in (0..<4).allSatisfy { inverse[c][$0].isFinite } }
  }
  func cameraSpace(_ world: SIMD3<Float>) -> SIMD3<Float> {
    let p = inverse * SIMD4(world.x, world.y, world.z, 1)
    return SIMD3(p.x, p.y, p.z)
  }
}

/// A camera-space point in front of the camera (`z < 0`) to a view point: pinhole (`u = cx + fx x / -z`, `v = cy - fy y / -z`), normalised by the image
/// resolution, mapped through `display`, scaled by the viewport. nil when it is not in front or the result is not finite.
func roomLiveProjectCameraSpace(_ p: SIMD3<Float>, camera: RoomLiveBoxCamera) -> CGPoint? {
  guard p.z < 0, p.x.isFinite, p.y.isFinite else { return nil }
  let depth = -p.z
  let u = camera.intrinsics.columns.2.x + camera.intrinsics.columns.0.x * p.x / depth
  let v = camera.intrinsics.columns.2.y - camera.intrinsics.columns.1.y * p.y / depth
  let image = CGPoint(x: CGFloat(u / camera.imageResolution.x), y: CGFloat(v / camera.imageResolution.y)).applying(camera.display)
  let point = CGPoint(x: image.x * camera.viewport.width, y: image.y * camera.viewport.height)
  return point.x.isFinite && point.y.isFinite ? point : nil
}

/// The view point of a world point: the inverse of `placementRay` (viewport -> image pixels -> ray). nil behind the near plane (`z >= -0.05`).
func roomLiveViewPoint(_ world: SIMD3<Float>, camera: RoomLiveBoxCamera) -> CGPoint? {
  let p = camera.cameraSpace(world)
  guard p.z < -roomLiveNearPlane else { return nil }
  return roomLiveProjectCameraSpace(p, camera: camera)
}

/// Liang-Barsky: the part of segment `(a, b)` inside `rect` (edges included), or nil when none of it is.
func roomLiveClip2D(_ a: CGPoint, _ b: CGPoint, to rect: CGRect) -> (CGPoint, CGPoint)? {
  var t0: CGFloat = 0, t1: CGFloat = 1
  let dx = b.x - a.x, dy = b.y - a.y
  func test(_ p: CGFloat, _ q: CGFloat) -> Bool {
    if p == 0 { return q >= 0 }
    let t = q / p
    if p < 0 { if t > t1 { return false }; if t > t0 { t0 = t } } else { if t < t0 { return false }; if t < t1 { t1 = t } }
    return true
  }
  guard test(-dx, a.x - rect.minX), test(dx, rect.maxX - a.x), test(-dy, a.y - rect.minY), test(dy, rect.maxY - a.y), t0 <= t1 else { return nil }
  return (t0 == 0 ? a : CGPoint(x: a.x + t0 * dx, y: a.y + t0 * dy), t1 == 1 ? b : CGPoint(x: a.x + t1 * dx, y: a.y + t1 * dy))
}

/// World edges to view segments. Per edge: drop it when both ends are behind `z = -zNear`; clip the near end at that plane; project both ends;
/// clip the 2D segment (exact, a pinhole keeps lines straight) against the viewport grown by one viewport width and height on each side, which keeps
/// path coordinates bounded (a near-plane end can land at +-30 000 pt) without losing the on-screen part of a box the user stands close to.
/// An edge with a non-finite end, or entirely outside the grown rectangle, is dropped.
func roomLiveBoxProject(_ edges: [(SIMD3<Float>, SIMD3<Float>)], camera: RoomLiveBoxCamera) -> [(CGPoint, CGPoint)] {
  let grown = CGRect(x: -camera.viewport.width, y: -camera.viewport.height, width: camera.viewport.width * 3, height: camera.viewport.height * 3)
  var segments: [(CGPoint, CGPoint)] = []
  segments.reserveCapacity(edges.count)
  for (worldA, worldB) in edges {
    var a = camera.cameraSpace(worldA), b = camera.cameraSpace(worldB)
    let near = -roomLiveNearPlane
    let aFront = a.z < near, bFront = b.z < near
    if !aFront && !bFront { continue }
    if !aFront { a = a + (b - a) * ((near - a.z) / (b.z - a.z)); a.z = near }
    else if !bFront { b = b + (a - b) * ((near - b.z) / (a.z - b.z)); b.z = near }
    guard let pa = roomLiveProjectCameraSpace(a, camera: camera), let pb = roomLiveProjectCameraSpace(b, camera: camera),
      let clipped = roomLiveClip2D(pa, pb, to: grown) else { continue }
    segments.append(clipped)
  }
  return segments
}

// MARK: - Box and marker edges

/// The 12 world edges of a box (`yaw` about +Y, centred on `center`).
func roomLiveBoxEdges(_ box: RoomLiveBox) -> [(SIMD3<Float>, SIMD3<Float>)] {
  let h = box.size / 2
  let rotation = simd_quatf(angle: box.yaw, axis: SIMD3(0, 1, 0))
  var corners: [SIMD3<Float>] = []
  corners.reserveCapacity(8)
  for x in [-h.x, h.x] { for y in [-h.y, h.y] { for z in [-h.z, h.z] { corners.append(box.center + rotation.act(SIMD3(x, y, z))) } } }
  // Corner index bits: x = bit 2, y = bit 1, z = bit 0; an edge joins two corners that differ in exactly one bit.
  var edges: [(SIMD3<Float>, SIMD3<Float>)] = []
  edges.reserveCapacity(12)
  for i in 0..<8 { for bit in [1, 2, 4] where i & bit == 0 { edges.append((corners[i], corners[i | bit])) } }
  return edges
}

let roomLiveMarkerSide: Float = 0.24
let roomLiveMarkerStem: Float = 0.15

/// A manual mark's surface marker (spec 4.6): a 0.24 m square on the surface plane centred on `position`, and a 0.15 m stem along the normal.
/// Plane basis: a wall uses `t1 = (n.z, 0, -n.x)` normalised and `t2 = (0, 1, 0)`; a floor or ceiling uses `t1 = (1, 0, 0)` and `t2 = (0, 0, 1)`.
/// A non-finite or near-zero normal falls back to the anchor's default (floor `(0, 1, 0)`, ceiling `(0, -1, 0)`); a wall without a usable
/// horizontal normal has no marker (empty).
func roomLiveMarkerEdges(position: SIMD3<Float>, normal: SIMD3<Float>?, anchor: String) -> [(SIMD3<Float>, SIMD3<Float>)] {
  guard (0..<3).allSatisfy({ position[$0].isFinite }) else { return [] }
  var n: SIMD3<Float>?
  if let normal, (0..<3).allSatisfy({ normal[$0].isFinite }), simd_length(normal) > 1e-3 { n = simd_normalize(normal) }
  let t1: SIMD3<Float>, t2: SIMD3<Float>, stem: SIMD3<Float>
  switch anchor.uppercased() {
  case "WALL":
    guard let n else { return [] }
    let horizontal = SIMD3(n.z, 0, -n.x)
    guard simd_length(horizontal) > 1e-3 else { return [] }
    t1 = simd_normalize(horizontal); t2 = SIMD3(0, 1, 0); stem = n
  case "FLOOR": t1 = SIMD3(1, 0, 0); t2 = SIMD3(0, 0, 1); stem = n ?? SIMD3(0, 1, 0)
  case "CEILING": t1 = SIMD3(1, 0, 0); t2 = SIMD3(0, 0, 1); stem = n ?? SIMD3(0, -1, 0)
  default: return []
  }
  let half = roomLiveMarkerSide / 2
  let c = [position - t1 * half - t2 * half, position + t1 * half - t2 * half, position + t1 * half + t2 * half, position - t1 * half + t2 * half]
  var edges = (0..<4).map { (c[$0], c[($0 + 1) % 4]) }
  edges.append((position, position + stem * roomLiveMarkerStem))
  return edges
}

// MARK: - Tracker (hysteresis in plan generations, identity across merges, smoothing)

/// One track as the display draws it: the eased pose in `box`, its opacity and the time it was created (main-thread `CACurrentMediaTime()` base).
struct RoomLiveTrackView {
  let box: RoomLiveBox
  let opacity: Float
  let createdAt: Double
  var id: String { box.id }
}

struct RoomLiveTrackerStats: Equatable {
  var appeared = 0, leftPlan = 0, leftManual = 0, trackingDrops = 0, snaps = 0, handovers = 0, tracksMax = 0
  var json: [String: Any] {
    ["appeared": appeared, "left": ["plan": leftPlan, "manual": leftManual, "tracking": trackingDrops] as [String: Any], "snaps": snaps, "handovers": handovers, "tracksMax": tracksMax]
  }
}

enum RoomLiveTrackerRules {
  /// A new box is drawn once it was in this many consecutive generations; a visible one leaves after this many missing ones.
  static let appearGenerations = 2
  static let leaveGenerations = 3
  /// Easing time constant of centre, size and yaw (s).
  static let tau: Float = 0.25
  static let snapDistance: Float = 0.5
  static let snapYaw: Float = .pi / 4
  static let snapSize: Float = 0.5
  static let snapDipSeconds: Float = 0.2
  static let detectorFadeIn: Float = 0.2, detectorFadeOut: Float = 0.3
  static let manualFade: Float = 0.15, takeoverFade: Float = 0.15
  static let trackingFade: Float = 0.2
}

func roomLiveSurfaceName(_ anchor: String) -> String { anchor.lowercased() }
func roomLiveYawDifference(_ a: Float, _ b: Float) -> Float {
  let twoPi = 2 * Float.pi
  var d = (a - b).truncatingRemainder(dividingBy: twoPi)
  if d > .pi { d -= twoPi } else if d < -.pi { d += twoPi }
  return d
}

/// Pure and value-typed. Two inputs advance it: `apply` (a new mailbox generation, 0.9-5 s apart) and `tick` (up to 30 Hz); manual markers come through
/// `setManual`. It sees only the time `now` it is given (main-thread `CACurrentMediaTime()`), never an `ARFrame` timestamp.
struct RoomLiveBoxTracker {
  private enum State { case pending, visible, leaving }
  private struct Track {
    var target: RoomLiveBox
    var center: SIMD3<Float>, size: SIMD3<Float>, yaw: Float
    var state: State
    var streak = 0, misses = 0
    var opacity: Float = 0
    var fadeIn: Float, fadeOut: Float
    var createdAt: Double
    var snapAt: Double?
  }
  private var tracks: [Track] = []
  private(set) var lastGeneration = 0
  private var lastTick: Double?
  private var trackingFade: Float = 1
  private var wasTrackingNormal = true
  private(set) var stats = RoomLiveTrackerStats()
  var trackCount: Int { tracks.filter { $0.state != .pending }.count }

  init() {}
  mutating func reset() { self = RoomLiveBoxTracker() }

  /// A new plan generation (older or equal ones are ignored). Detector and lane boxes follow the hysteresis of spec section 5.2; a track whose id is in
  /// `hiddenManualIds` leaves at once (the user's marker replaces it).
  mutating func apply(generation: Int, output: RoomLiveBoxPlanOutput, now: Double) {
    guard generation > lastGeneration else { return }
    lastGeneration = generation
    let hidden = Set(output.hiddenManualIds)
    if !hidden.isEmpty {
      for i in tracks.indices where tracks[i].target.kind == .detector && hidden.contains(tracks[i].target.id) {
        if tracks[i].state == .visible { tracks[i].state = .leaving; tracks[i].fadeOut = RoomLiveTrackerRules.takeoverFade; stats.leftManual += 1 }
        else if tracks[i].state == .pending { tracks[i].streak = -1 }  // dropped below
      }
      tracks.removeAll { $0.state == .pending && $0.streak < 0 }
    }
    applyBoxes(kind: .detector, boxes: output.boxes, now: now)
    applyBoxes(kind: .lane, boxes: output.laneBoxes, now: now)
  }

  private mutating func applyBoxes(kind: RoomLiveBoxKind, boxes: [RoomLiveBox], now: Double) {
    var matched = Set<Int>()
    var rest: [RoomLiveBox] = []
    for box in boxes {
      if let i = tracks.indices.first(where: { !matched.contains($0) && tracks[$0].target.kind == kind && tracks[$0].target.id == box.id }) {
        matched.insert(i); update(i, with: box, now: now)
      } else { rest.append(box) }
    }
    // Handover, only along a real merge: a wall or ground merge makes another cluster the lead, so the box under its id carries the ids it absorbed
    // (`aliases`). An unmatched box takes over the nearest unmatched live track under one of those ids. A track that merely missed a generation, or a
    // neighbour of the same key, is never taken (that would draw a new box at once and send the returning original back to pending).
    var pairs: [(box: Int, track: Int, distance: Float)] = []
    for (b, box) in rest.enumerated() where !box.aliases.isEmpty {
      for i in tracks.indices where !matched.contains(i) && tracks[i].target.kind == kind && tracks[i].state != .leaving && box.aliases.contains(tracks[i].target.id) {
        pairs.append((b, i, simd_distance(tracks[i].target.center, box.center)))
      }
    }
    pairs.sort { $0.distance != $1.distance ? $0.distance < $1.distance : ($0.box != $1.box ? $0.box < $1.box : $0.track < $1.track) }
    var handed = Set<Int>()
    for pair in pairs where !handed.contains(pair.box) && !matched.contains(pair.track) {
      handed.insert(pair.box); matched.insert(pair.track); stats.handovers += 1
      tracks[pair.track].target.id = rest[pair.box].id
      update(pair.track, with: rest[pair.box], now: now)
    }
    let fresh = rest.indices.filter { !handed.contains($0) }.map { rest[$0] }
    // A box that kept its own track and also carries the id of another live track absorbed that cluster in a merge (two visible fragments, one now the lead):
    // the absorbed track starts to fade at once instead of standing beside the merged box for three generations.
    let absorbedIds = Set(boxes.flatMap(\.aliases))
    if !absorbedIds.isEmpty {
      for i in tracks.indices where !matched.contains(i) && tracks[i].target.kind == kind && absorbedIds.contains(tracks[i].target.id) {
        switch tracks[i].state {
        case .visible: tracks[i].state = .leaving; tracks[i].fadeOut = RoomLiveTrackerRules.detectorFadeOut; stats.leftPlan += 1
        case .pending: tracks[i].streak = -1
        case .leaving: break
        }
      }
    }
    // Missing boxes: a pending one starts over (dropped), a visible one leaves after three missing generations.
    for i in tracks.indices where !matched.contains(i) && tracks[i].target.kind == kind {
      switch tracks[i].state {
      case .pending: tracks[i].streak = -1
      case .visible:
        tracks[i].misses += 1
        if tracks[i].misses >= RoomLiveTrackerRules.leaveGenerations {
          tracks[i].state = .leaving; tracks[i].fadeOut = RoomLiveTrackerRules.detectorFadeOut; stats.leftPlan += 1
        }
      case .leaving: break
      }
    }
    tracks.removeAll { $0.state == .pending && $0.streak < 0 }
    for box in fresh {
      tracks.append(Track(target: box, center: box.center, size: box.size, yaw: box.yaw, state: .pending, streak: 1, fadeIn: RoomLiveTrackerRules.detectorFadeIn,
        fadeOut: RoomLiveTrackerRules.detectorFadeOut, createdAt: now))
    }
  }

  private mutating func update(_ i: Int, with box: RoomLiveBox, now: Double) {
    let old = tracks[i].target
    let drawn = tracks[i].state != .pending  // a track that only becomes visible in this call has nothing on screen to dip
    switch tracks[i].state {
    case .pending:
      tracks[i].streak += 1
      tracks[i].center = box.center; tracks[i].size = box.size; tracks[i].yaw = box.yaw  // nothing is drawn yet: start from the latest pose
      if tracks[i].streak >= RoomLiveTrackerRules.appearGenerations { tracks[i].state = .visible; tracks[i].opacity = 0; tracks[i].createdAt = now; stats.appeared += 1 }
    case .visible: tracks[i].misses = 0
    case .leaving: tracks[i].state = .visible; tracks[i].misses = 0
    }
    tracks[i].target = box  // the style, the label and the pose apply at once; the display pose eases toward the pose
    let sizeJump = (0..<3).contains { old.size[$0] > 0 ? abs(box.size[$0] - old.size[$0]) > RoomLiveTrackerRules.snapSize * old.size[$0] : box.size[$0] > 0 }
    if simd_distance(old.center, box.center) > RoomLiveTrackerRules.snapDistance || abs(roomLiveYawDifference(box.yaw, old.yaw)) > RoomLiveTrackerRules.snapYaw || sizeJump {
      tracks[i].center = box.center; tracks[i].size = box.size; tracks[i].yaw = box.yaw
      if drawn { tracks[i].snapAt = now; stats.snaps += 1 }
    }
  }

  /// The host's manual marks, by `RoomMark.id`: a new one appears at once (fade-in 0.15 s), a removed one (undo) leaves at once (fade-out 0.15 s, none
  /// with Reduce Motion). No hysteresis, no smoothing.
  mutating func setManual(_ boxes: [RoomLiveBox], now: Double) {
    let ids = Set(boxes.map(\.id))
    for i in tracks.indices where tracks[i].target.kind == .manual && !ids.contains(tracks[i].target.id) && tracks[i].state != .leaving {
      tracks[i].state = .leaving; tracks[i].fadeOut = RoomLiveTrackerRules.manualFade; stats.leftManual += 1
    }
    for box in boxes {
      // Undo then redo inside the fade: the leaving track comes back (one track per id), its opacity continuing from where it was.
      if let i = tracks.firstIndex(where: { $0.target.kind == .manual && $0.target.id == box.id }) {
        tracks[i].target = box; tracks[i].center = box.center; tracks[i].size = box.size; tracks[i].yaw = box.yaw
        if tracks[i].state == .leaving { tracks[i].state = .visible }
      } else {
        tracks.append(Track(target: box, center: box.center, size: box.size, yaw: box.yaw, state: .visible, fadeIn: RoomLiveTrackerRules.manualFade,
          fadeOut: RoomLiveTrackerRules.manualFade, createdAt: now))
        stats.appeared += 1
      }
    }
  }

  /// Advances time to `now` and returns the tracks to draw (opacity above 0). The inputs the tracker must not read itself:
  /// `trackingNormal` (ARKit tracking is normal), `reduceMotion` (`UIAccessibility`) and `thermal`.
  /// Tracking not normal fades everything to 0 over 0.2 s and back when it returns, without re-confirmation; `.critical` thermal returns nothing.
  /// Reduce Motion snaps the poses and makes every opacity change on or off.
  mutating func tick(now: Double, trackingNormal: Bool, reduceMotion: Bool, thermal: RoomFrameThermalState) -> [RoomLiveTrackView] {
    let dt = lastTick.map { Float(min(0.5, max(0, now - $0))) } ?? 0
    lastTick = now
    if wasTrackingNormal && !trackingNormal { stats.trackingDrops += 1 }
    wasTrackingNormal = trackingNormal
    if reduceMotion { trackingFade = trackingNormal ? 1 : 0 }
    else { trackingFade = min(1, max(0, trackingFade + (trackingNormal ? dt : -dt) / RoomLiveTrackerRules.trackingFade)) }
    let alpha = 1 - exp(-dt / RoomLiveTrackerRules.tau)
    var views: [RoomLiveTrackView] = []
    views.reserveCapacity(tracks.count)
    for i in tracks.indices {
      switch tracks[i].state {
      case .pending: continue
      case .visible: tracks[i].opacity = reduceMotion ? 1 : min(1, tracks[i].opacity + dt / tracks[i].fadeIn)
      case .leaving: tracks[i].opacity = reduceMotion ? 0 : max(0, tracks[i].opacity - dt / tracks[i].fadeOut)
      }
      if tracks[i].target.kind == .manual || reduceMotion {
        tracks[i].center = tracks[i].target.center; tracks[i].size = tracks[i].target.size; tracks[i].yaw = tracks[i].target.yaw
      } else {
        tracks[i].center += (tracks[i].target.center - tracks[i].center) * alpha
        tracks[i].size += (tracks[i].target.size - tracks[i].size) * alpha
        tracks[i].yaw += roomLiveYawDifference(tracks[i].target.yaw, tracks[i].yaw) * alpha
      }
      var dip: Float = 1
      if !reduceMotion, let snapAt = tracks[i].snapAt {
        let k = Float(min(1, max(0, (now - snapAt))) ) / RoomLiveTrackerRules.snapDipSeconds
        dip = 0.5 + 0.5 * min(1, max(0, k))
      }
      let opacity = tracks[i].opacity * trackingFade * dip
      guard opacity > 0.001 else { continue }
      var box = tracks[i].target
      box.center = tracks[i].center; box.size = tracks[i].size; box.yaw = tracks[i].yaw
      views.append(RoomLiveTrackView(box: box, opacity: opacity, createdAt: tracks[i].createdAt))
    }
    tracks.removeAll { $0.state == .leaving && $0.opacity <= 0 }
    stats.tracksMax = max(stats.tracksMax, views.count)
    return thermal == .critical ? [] : views
  }
}

// MARK: - Chips and the per-tick draw frame

let roomLiveMaxChips = 6
let roomLiveChipMaxDistance: Float = 4
let roomLiveChipMinHeight: CGFloat = 24
let roomLiveDrawMaxDistance: Float = 6
let roomLiveManualPinSeconds = 5.0
let roomLiveChipLimit = 18

struct RoomLiveChipCandidate {
  let id: String
  let kind: RoomLiveBoxKind
  /// Projected centre's distance from the screen centre (pt); the order inside a kind.
  let screenDistance: Float
  /// The newest manual mark, for 5 s after it was placed.
  let pinned: Bool
}

/// Which tracks get a label chip (spec 4.5). Order: the pinned newest manual mark, other manual marks, detector boxes by distance from the screen
/// centre, then lane boxes. At most `maxChips`. A track that had a chip keeps it while it stays a candidate unless two higher-priority candidates
/// that had no chip displace it (equal priority never swaps), so chips do not change every tick. A pinned candidate is never displaced.
func roomLiveChipSelection(_ candidates: [RoomLiveChipCandidate], previous: [String], maxChips: Int = roomLiveMaxChips) -> [String] {
  func rank(_ c: RoomLiveChipCandidate) -> (Int, Int, Float) { (c.pinned ? 0 : 1, c.kind.rawValue, c.kind == .manual ? 0 : c.screenDistance) }
  func better(_ a: RoomLiveChipCandidate, _ b: RoomLiveChipCandidate) -> Bool { rank(a) < rank(b) }
  guard maxChips > 0 else { return [] }
  let previousSet = Set(previous)
  var holders = candidates.filter { previousSet.contains($0.id) }.sorted { better($0, $1) || (!better($1, $0) && $0.id < $1.id) }
  var others = candidates.filter { !previousSet.contains($0.id) }.sorted { better($0, $1) || (!better($1, $0) && $0.id < $1.id) }
  if holders.count > maxChips { holders = Array(holders.prefix(maxChips)) }
  while holders.count < maxChips, !others.isEmpty { holders.append(others.removeFirst()) }
  // Displacement: the worst holder goes when at least two chipless candidates rank strictly above it.
  var changed = true
  while changed, !others.isEmpty {
    changed = false
    guard let worst = holders.enumerated().max(by: { better($0.element, $1.element) || (!better($1.element, $0.element) && $0.element.id > $1.element.id) }), !worst.element.pinned else { break }
    if others.filter({ better($0, worst.element) }).count >= 2 {
      holders[worst.offset] = others.removeFirst(); changed = true
    }
  }
  return holders.sorted { better($0, $1) || (!better($1, $0) && $0.id < $1.id) }.map(\.id)
}

/// One chip's text: the label cut to 18 characters (an ellipsis replaces the last one).
func roomLiveChipText(_ label: String) -> String {
  label.count > roomLiveChipLimit ? String(label.prefix(roomLiveChipLimit - 1)) + "\u{2026}" : label
}

/// A track ready to draw: the clipped view segments, the manual centre dot and the chip anchor, all in view points.
struct RoomLiveDrawTrack {
  let view: RoomLiveTrackView
  let segments: [(CGPoint, CGPoint)]
  /// Manual markers only: the filled centre dot.
  let dot: CGPoint?
  /// The projected top-centre of the box (a manual marker: its centre); nil when it does not project (behind the near plane).
  let chipAnchor: CGPoint?
}
struct RoomLiveFrame {
  var tracks: [RoomLiveDrawTrack] = []
  /// Ids that get a chip this tick (`tracks` order is draw order).
  var chips: [String] = []
}

/// Everything the display does per tick that is not a layer operation: the 6 m cull, projection and clipping, the manual centre dot, chip anchors and the
/// chip selection (none at `.serious`, nothing at all at `.critical`). `previousChips` are last tick's chip ids; `now` is the tracker's time base.
func roomLiveFrame(_ views: [RoomLiveTrackView], camera: RoomLiveBoxCamera, thermal: RoomFrameThermalState, previousChips: [String], now: Double) -> RoomLiveFrame {
  guard thermal != .critical, camera.isUsable else { return RoomLiveFrame() }
  var frame = RoomLiveFrame()
  frame.tracks.reserveCapacity(views.count)
  let origin = camera.position
  let screenCentre = CGPoint(x: camera.viewport.width / 2, y: camera.viewport.height / 2)
  let bounds = CGRect(origin: .zero, size: camera.viewport)
  let newestManual = views.filter { $0.box.kind == .manual }.max { $0.createdAt < $1.createdAt }
  var candidates: [RoomLiveChipCandidate] = []
  for view in views where view.opacity > 0.001 {
    let box = view.box
    let distance = simd_distance(origin, box.center)
    guard distance.isFinite, distance <= roomLiveDrawMaxDistance else { continue }
    let edges = box.kind == .manual ? roomLiveMarkerEdges(position: box.center, normal: box.normal, anchor: box.anchor) : roomLiveBoxEdges(box)
    let segments = roomLiveBoxProject(edges, camera: camera)
    guard !segments.isEmpty else { continue }
    let centre = roomLiveViewPoint(box.center, camera: camera)
    let dot = box.kind == .manual ? centre : nil
    let anchorWorld = box.kind == .manual ? box.center : box.center + SIMD3(0, box.size.y / 2, 0)
    let anchor = roomLiveViewPoint(anchorWorld, camera: camera)
    frame.tracks.append(RoomLiveDrawTrack(view: view, segments: segments, dot: dot, chipAnchor: anchor))
    guard thermal != .serious, view.opacity >= 0.5, distance <= roomLiveChipMaxDistance, anchor != nil, let centre, bounds.contains(centre) else { continue }
    var minY = CGFloat.infinity, maxY = -CGFloat.infinity
    for (a, b) in segments { minY = min(minY, a.y, b.y); maxY = max(maxY, a.y, b.y) }
    guard maxY - minY >= roomLiveChipMinHeight else { continue }
    let pinned = box.kind == .manual && newestManual?.id == box.id && now - view.createdAt <= roomLiveManualPinSeconds
    candidates.append(RoomLiveChipCandidate(id: box.id, kind: box.kind, screenDistance: Float(hypot(centre.x - screenCentre.x, centre.y - screenCentre.y)), pinned: pinned))
  }
  frame.chips = roomLiveChipSelection(candidates, previous: previousChips)
  return frame
}

// MARK: - The live plan as boxes (detector queue)

/// `DETECTED_OUTSIDE_MAX` of `normalizeCapture.ts:63`: a detected FLOOR or CEILING box whose centre lies farther than this (m) outside the floor polygon is
/// dropped when the scan is saved, so it is not drawn either. The JS test is `distance > 0.5 + 1e-6`.
let detectorLiveOutsideMax: Float = 0.5

// MARK: JS mirror of the saved pose (outside-room rule)

/// Mirrors `DETECTED_SIZES` of `markDefaults.ts` (depth = `size[1]`, by key then anchor; `ANY` covers every anchor). `RoomLiveBoxParityGuardTests.py` compares
/// every table below with the TypeScript so a change there cannot drift silently.
let roomLiveJSDetectedDepth: [String: [String: Float]] = [
  "decor.plant": ["ANY": 0.5], "decor.mirror": ["WALL": 0.05, "FLOOR": 0.05], "decor.wall_art": ["ANY": 0.05], "appliances.range_hood": ["ANY": 0.45],
  "textiles.curtain": ["ANY": 0.15], "climate.air_conditioner": ["WALL": 0.25, "FLOOR": 0.4], "climate.radiator": ["ANY": 0.1], "lighting.chandelier": ["ANY": 0.6]]
/// Mirrors the `sizes` table of `markDefaults.ts` (depth = `size[1]`), used for keys without a `DETECTED_SIZES` row.
let roomLiveJSMarkDepth: [String: Float] = [
  "lighting.chandelier": 0.6, "lighting.pendant": 0.35, "lighting.spotlight": 0.1, "textiles.curtain": 0.15, "climate.air_conditioner": 0.25,
  "textiles.rug": 1.4, "climate.radiator": 0.1]
/// Mirrors `generic` of `markDefaults.ts` (depth = `[1]`).
let roomLiveJSGenericDepth: [String: Float] = ["FLOOR": 0.6, "WALL": 0.15, "CEILING": 0.4, "SURFACE": 0.3]

/// The depth `detectedMarkSize` gives a detected box of `key` on `anchor`: its `DETECTED_SIZES` depth (at least 5 cm), else the `markSize` depth.
func roomLiveJSDepth(key: String, anchor: String) -> Float {
  if !detectorFlatKeys.contains(key), let rows = roomLiveJSDetectedDepth[key], let depth = rows[anchor] ?? rows["ANY"] { return max(0.05, depth) }
  return roomLiveJSMarkDepth[key] ?? roomLiveJSGenericDepth[anchor] ?? 0.6
}

/// Where `normalizeCapture.ts` puts a detected FLOOR or CEILING mark before its outside-room test (`:540-571`), as a plan-view point; nil when the mark is
/// snapped against a wall (inside the room by construction, so never dropped):
/// - an upright FLOOR key within `0.3 + depth / 2` of the nearest wall segment is moved to the wall point plus half a depth inward;
/// - a flat FLOOR key (`textiles.rug`, lighting ceiling/spot/track keys) keeps its fused point;
/// - any other upright FLOOR key moves half a depth along its viewing direction;
/// - a CEILING key that may also sit on a wall (`allowsWall`) within 0.3 m of a wall is wall-attached (snapped); otherwise its fused point.
/// `wallEdges` are the live wall centre lines (`PlacementRoom.wallEdges`); JS uses the processed walls, so items within centimetres of a threshold can differ.
func roomLiveJSOutsideXZ(key: String, surface: String, position: SIMD3<Float>, view: SIMD2<Float>?, allowsWall: Bool, wallEdges: [PlacementEdge]) -> SIMD2<Float>? {
  let point = SIMD2(position.x, position.z)
  let distance = placementPolygonEdgeDistance(point, edges: wallEdges)
  switch surface {
  case "floor":
    if detectorFlatKeys.contains(key) { return point }
    let depth = roomLiveJSDepth(key: key, anchor: "FLOOR")
    if distance <= 0.3 + depth / 2 + 1e-6 { return nil }
    if let view, view.x.isFinite, view.y.isFinite, simd_length(view) > 1e-6 { return point + view / simd_length(view) * depth / 2 }
    return point
  case "ceiling":
    return allowsWall && distance <= 0.3 + 1e-6 ? nil : point
  default:
    return point
  }
}

/// The live mark plan (`detectorMarkPlan`, C4 off) as the boxes the Done snapshot would save at this moment (spec 4.2), in rank order:
/// - `manualProximity` clusters are not drawn and their ids are listed (the user's own marker replaces them);
/// - only `eligible` clusters are drawn; the plan's own `limit` and `keyLimit` already bound them, so there is no further cap;
/// - a FLOOR or CEILING item that the saved scan would drop is hidden and counted: JS tests the pose AFTER its wall snap or half-depth shift
///   (`roomLiveJSOutsideXZ`), not the live box centre, and drops it when that point is outside the floor polygon by more than `detectorLiveOutsideMax`
///   (only when the polygon comes from the floor, `PlacementRoom.polygonSource == "floor"`; a wall-derived polygon applies no rule);
/// - a cluster the snapshot would flag tier `low` (`detectorFlagRoomPlanOverlaps` on live RoomPlan boxes) is `.dashed`, every other one `.solid`. The flag is the
///   function itself run on a copy, so the style cannot differ from the saved tier;
/// - a wall cluster needs its live wall for the box normal; one without it (the plan already made it `unplaceable`) or a box `detectorClusterBox` refuses
///   (structure and openings keys, non-finite values) is skipped.
/// Each box carries the ids of the clusters its cluster absorbed (`aliases`, from `plan.mergedInto`).
/// `walls` are the live walls the plan used; `ceilingHeight` is the live ceiling height as `publishClusterBoxes` has it. The label is the class name.
func detectorLiveBoxes(plan: DetectorMarkPlan, walls: [RoomWallSnapshot], room: PlacementRoom, objects: [RoomColorObject], ceilingHeight: Float) -> RoomLiveBoxPlanOutput {
  var output = RoomLiveBoxPlanOutput()
  var absorbedIds: [Int: [String]] = [:]
  for (member, lead) in plan.mergedInto.sorted(by: { $0.key < $1.key }) where plan.clusters.indices.contains(member) { absorbedIds[lead, default: []].append(plan.clusters[member].clusterId) }
  var flagged = plan.clusters
  detectorFlagRoomPlanOverlaps(&flagged, reasons: plan.reasons, objects: objects)
  for index in detectorRankOrder(plan.clusters) {
    let c = plan.clusters[index]
    let reason = plan.reasons[index]
    if reason == "manualProximity" {
      if output.hiddenManualIds.count < 60 { output.hiddenManualIds.append(c.clusterId) }
      continue
    }
    guard reason == "eligible", let key = c.entry.key else { continue }
    var normal: SIMD3<Float>?
    if c.surface == "wall" {
      guard let hit = detectorSurfaceHit(surface: c.surface, surfaceId: c.surfaceId, position: c.position, liveWalls: walls) else { continue }
      normal = hit.normal
    }
    guard let box = detectorClusterBox(clusterId: c.clusterId, key: key, surface: c.surface, position: c.position, size: c.size, view: c.view,
      wallNormal: normal, ceilingHeight: ceilingHeight, confidence: c.maxScore, observations: c.n) else { continue }
    if c.surface != "wall", room.polygonSource == "floor",
      let xz = roomLiveJSOutsideXZ(key: key, surface: c.surface, position: c.position, view: c.view, allowsWall: c.entry.anchors.contains("WALL"), wallEdges: room.wallEdges),
      !placementPolygonContains(xz, edges: room.edges), placementPolygonEdgeDistance(xz, edges: room.edges) > detectorLiveOutsideMax + 1e-6 {
      output.hiddenOutside += 1
      continue
    }
    output.boxes.append(RoomLiveBox(id: c.clusterId, kind: .detector, style: flagged[index].tier == "low" ? .dashed : .solid, key: key, label: c.entry.name,
      center: box.center, size: box.size, yaw: box.yaw, anchor: box.anchor, normal: normal, aliases: absorbedIds[index] ?? []))
  }
  return output
}

// MARK: - Live plan statistics

/// Numbers logged under `stats.liveBoxes` of the raw-scan detector block (only when the host asked for live boxes).
struct RoomLivePlanStats {
  private(set) var plans = 0
  private var planMs: [Double] = []
  private var intervalMax = 0.0
  private var clustersMax = 0, boxesMax = 0, dashedMax = 0, laneBoxesMax = 0, hiddenManualMax = 0, hiddenOutsideMax = 0
  /// Plan wall times kept for the percentiles; a scan makes about one plan a second, so the cap is far above a real scan.
  private static let sampleCap = 4000
  mutating func record(planMs ms: Double, interval: Double, clusters: Int, output: RoomLiveBoxPlanOutput) {
    plans += 1
    planMs.append(ms)
    if planMs.count > Self.sampleCap { planMs.removeFirst(planMs.count - Self.sampleCap) }
    intervalMax = max(intervalMax, interval)
    clustersMax = max(clustersMax, clusters); boxesMax = max(boxesMax, output.boxes.count)
    dashedMax = max(dashedMax, output.boxes.filter { $0.style == .dashed }.count)
    laneBoxesMax = max(laneBoxesMax, output.laneBoxes.count)
    hiddenManualMax = max(hiddenManualMax, output.hiddenManualIds.count); hiddenOutsideMax = max(hiddenOutsideMax, output.hiddenOutside)
  }
  var json: [String: Any] {
    let latency: [String: Any] = ["p50": detectorPercentile(planMs, 0.5) as Any? ?? NSNull(), "p95": detectorPercentile(planMs, 0.95) as Any? ?? NSNull(), "max": planMs.max() as Any? ?? NSNull()]
    return ["plans": plans, "planMs": latency, "intervalMax": intervalMax, "clustersMax": clustersMax, "boxesMax": boxesMax, "dashedMax": dashedMax,
      "laneBoxesMax": laneBoxesMax, "hiddenManualMax": hiddenManualMax, "hiddenOutsideMax": hiddenOutsideMax]
  }
}

// MARK: - Manual markers and display statistics

/// A manual mark as the box the display draws (spec 4.6): a surface marker, not a sized box. `label` is the mark key's own name (`RoomMarkKey.name`).
func roomLiveManualBox(_ mark: RoomMark, label: String) -> RoomLiveBox {
  RoomLiveBox(id: mark.id.uuidString, kind: .manual, style: .solid, key: mark.key, label: label, center: mark.position,
    size: SIMD3(repeating: roomLiveMarkerSide), yaw: 0, anchor: mark.hit.kind.anchor, normal: mark.hit.normal)
}

/// Bounded numeric samples for percentiles: when the buffer is full every second sample is dropped and the sampling stride doubles, so a whole scan
/// (about 18 000 ticks in 10 min) stays within `cap` values with no randomness. `count` and `maxValue` always cover every sample.
struct RoomLiveSampler {
  private(set) var count = 0
  private(set) var maxValue = 0.0
  private var samples: [Double] = []
  private var stride = 1
  private let cap: Int
  init(cap: Int = 2000) { self.cap = max(2, cap) }
  mutating func add(_ value: Double) {
    guard value.isFinite, value >= 0 else { return }
    if count % stride == 0 {
      samples.append(value)
      if samples.count >= cap { samples = samples.enumerated().filter { $0.offset % 2 == 0 }.map(\.element); stride *= 2 }
    }
    count += 1; maxValue = max(maxValue, value)
  }
  func percentile(_ fraction: Double) -> Double? { detectorPercentile(samples, fraction) }
  /// `{ p50, p95, max }` like the detector's latency blocks (null when empty).
  var latencyJSON: [String: Any] {
    ["p50": percentile(0.5) as Any? ?? NSNull(), "p95": percentile(0.95) as Any? ?? NSNull(), "max": count == 0 ? NSNull() as Any : maxValue as Any]
  }
}
