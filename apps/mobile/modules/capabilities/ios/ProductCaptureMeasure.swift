import Foundation
import simd

// OC-12 §20.1 (capture flow v2, docs/tasks/capture/OC-12-measured-skeleton.md): the AR measure lines' pure maths, no
// camera, no file and no UI, so tests/ProductCaptureMathTests.swift runs it on the host. Once the box is found after the
// tap, three lines stand on it: the width along the front edge (product +x), the depth along the left edge (product -z,
// to the back) and the height up the front-left corner (+y) from the floor. OC-12 §22.3 (W1.6, device test 4): the width
// and the depth lines are drawn at the height of the band each length came from (`ProductCaptureBandHeights`; the floor
// without one), not at the floor corner, and they stay centred on the box's footprint centre: dragging an end changes
// that length about the fixed centre (the other end moves the other way), so the centre no longer drifts with a drag
// (device test 4: -0.137 -> -0.098 m). The height stays on the floor. A drag goes to the point of the line nearest the
// finger's ray, in 1 mm steps, from 5 cm to 3x the measured length. "Doğru" makes the lengths the confirmed size. World
// metres, ARKit axes (y up); the product frame as ProductCaptureMath.swift (front +z, right +x; product +x is world
// (cos yaw, 0, -sin yaw)).

enum ProductCaptureMeasureLimits {
  /// A line is never shorter than this (m).
  static let minLength = 0.05
  /// ...nor longer than this many times its measured length.
  static let maxFactor = 3.0
  /// The lengths' resolution (m): 1 mm.
  static let step = 0.001
  /// A finger this near an end handle (pt) drags it: the 44 pt touch target's half-diagonal.
  static let handleRadius = 32.0
  /// A ray this close to parallel with a line (|sin| of the angle between them) moves nothing.
  static let parallelLimit = 1e-6
}

enum ProductCaptureMeasureAxis: String, CaseIterable {
  case width, depth, height
}

/// The three lines' frame: the box's footprint centre on its floor, the product's right (+x) and back (-z) directions,
/// up, and the heights of the width and the depth lines.
struct ProductCaptureMeasureFrame: Equatable {
  let centre: SIMD3<Double>
  let width: SIMD3<Double>
  let depth: SIMD3<Double>
  let height: SIMD3<Double>
  let widthY: Double
  let depthY: Double

  func direction(_ axis: ProductCaptureMeasureAxis) -> SIMD3<Double> {
    switch axis {
    case .width: return width
    case .depth: return depth
    case .height: return height
    }
  }

  /// The point a drag along `axis` is measured from: the middle of the width line (on the front edge) and of the depth
  /// line (on the left edge), each at its height; the height line's foot (the front-left corner on the floor).
  func anchor(_ axis: ProductCaptureMeasureAxis, lengths: ProductCaptureSize) -> SIMD3<Double> {
    let front = -depth * (lengths.depth / 2), left = -width * (lengths.width / 2)
    switch axis {
    case .width: return centre + front + SIMD3(0, widthY - centre.y, 0)
    case .depth: return centre + left + SIMD3(0, depthY - centre.y, 0)
    case .height: return centre + front + left
    }
  }

  /// A line's two ends for the lengths: the width and the depth centred on their anchors, the height up from its foot.
  func line(_ axis: ProductCaptureMeasureAxis, lengths: ProductCaptureSize) -> (start: SIMD3<Double>, end: SIMD3<Double>) {
    let anchor = anchor(axis, lengths: lengths), length = productCaptureMeasureValue(lengths, axis), d = direction(axis)
    return axis == .height ? (anchor, anchor + d * length) : (anchor - d * (length / 2), anchor + d * (length / 2))
  }

  /// A line's draggable end.
  func end(_ axis: ProductCaptureMeasureAxis, lengths: ProductCaptureSize) -> SIMD3<Double> { line(axis, lengths: lengths).end }
}

/// The lines' frame on a box; `lines` the width's and the depth's heights (each kept within the box; the floor without).
func productCaptureMeasureFrame(_ box: ProductCaptureBox, lines: ProductCaptureBandHeights? = nil) -> ProductCaptureMeasureFrame? {
  guard box.isValid, lines.map({ $0.width.isFinite && $0.depth.isFinite }) ?? true else { return nil }
  let right = SIMD3(cos(box.yaw), 0, -sin(box.yaw))
  let front = SIMD3(sin(box.yaw), 0, cos(box.yaw))
  let within = { (y: Double) in min(box.floorY + box.size.height, max(box.floorY, y)) }
  return ProductCaptureMeasureFrame(centre: SIMD3(box.centre[0], box.floorY, box.centre[2]), width: right, depth: -front, height: SIMD3(0, 1, 0),
                                    widthY: within(lines?.width ?? box.floorY), depthY: within(lines?.depth ?? box.floorY))
}

/// W1.6: the length a finger's ray asks of a line (before `productCaptureMeasureLength`): twice the distance from the
/// width's or the depth's middle (about the fixed centre), the distance from the height's foot. Nil as
/// `productCaptureAxisDrag`.
func productCaptureMeasureDrag(_ frame: ProductCaptureMeasureFrame, _ axis: ProductCaptureMeasureAxis, lengths: ProductCaptureSize,
                               rayOrigin: SIMD3<Double>, rayDirection: SIMD3<Double>) -> Double? {
  guard let t = productCaptureAxisDrag(rayOrigin: rayOrigin, rayDirection: rayDirection, origin: frame.anchor(axis, lengths: lengths),
                                       direction: frame.direction(axis)) else { return nil }
  return axis == .height ? t : 2 * t
}

/// The distance along a line (`origin` + t `direction`, `direction` a unit vector) of its point nearest a ray from
/// `rayOrigin` along `rayDirection`: the closest points of two lines. Nil when the ray is (nearly) parallel to the line or
/// the nearest point is behind the ray's origin.
func productCaptureAxisDrag(rayOrigin: SIMD3<Double>, rayDirection: SIMD3<Double>, origin: SIMD3<Double>, direction: SIMD3<Double>) -> Double? {
  let ray = simd_length(rayDirection) > 0 ? simd_normalize(rayDirection) : rayDirection
  let line = simd_length(direction) > 0 ? simd_normalize(direction) : direction
  guard simd_length(ray) > 0, simd_length(line) > 0 else { return nil }
  let w = origin - rayOrigin
  let b = simd_dot(line, ray)
  let denominator = 1 - b * b
  guard denominator > ProductCaptureMeasureLimits.parallelLimit else { return nil }
  let d = simd_dot(line, w), e = simd_dot(ray, w)
  // Minimising |origin + t line - (rayOrigin + s ray)|: t = (b e - d) / (1 - b^2), s = (e - b d) / (1 - b^2).
  let t = (b * e - d) / denominator
  let s = (e - b * d) / denominator
  guard s > 0, t.isFinite else { return nil }
  return t
}

/// A dragged length kept between 5 cm and 3x the measured length and rounded to 1 mm.
func productCaptureMeasureLength(_ value: Double, measured: Double) -> Double {
  let l = ProductCaptureMeasureLimits.self
  let upper = max(l.minLength, l.maxFactor * (measured.isFinite && measured > 0 ? measured : l.minLength))
  let clamped = min(upper, max(l.minLength, value.isFinite ? value : l.minLength))
  return (clamped / l.step).rounded() * l.step
}

/// The lines' starting lengths: always the measured (LiDAR) box, each kept in its own range. Device test 2 (2026-11-26):
/// the lines used to start at the form's typed size, so a vendor who confirmed without dragging confirmed the form, not
/// the measurement (both confirms on the phone were exactly the typed 50×60×101 cm, no drag logged). A typed size is now
/// only shown beside each length as a reference (`productCaptureMeasureLabel`), never applied. (When the depth finds no
/// box, the three-miss fallback box is the typed size itself, so its lines start there: that box is the only measure.)
func productCaptureMeasureStart(measured: ProductCaptureSize) -> ProductCaptureSize {
  ProductCaptureSize(width: productCaptureMeasureLength(measured.width, measured: measured.width),
                     depth: productCaptureMeasureLength(measured.depth, measured: measured.depth),
                     height: productCaptureMeasureLength(measured.height, measured: measured.height))
}

/// A line's label: its own ("G {value} cm" with the length) and, with a typed size, the form's length beside it as a
/// reference ("(formda {value})"): "G 38,0 cm (formda 50,0)".
func productCaptureMeasureLabel(_ label: String, length: Double, typedLabel: String, typed: Double?, decimal: String) -> String {
  let own = label.replacingOccurrences(of: "{value}", with: productCaptureCentimetres(length, decimal: decimal))
  guard let typed, typed.isFinite, typed > 0, !typedLabel.isEmpty else { return own }
  return own + " " + typedLabel.replacingOccurrences(of: "{value}", with: productCaptureCentimetres(typed, decimal: decimal))
}

/// A size with one axis replaced.
func productCaptureMeasureSize(_ size: ProductCaptureSize, _ axis: ProductCaptureMeasureAxis, _ length: Double) -> ProductCaptureSize {
  switch axis {
  case .width: return ProductCaptureSize(width: length, depth: size.depth, height: size.height)
  case .depth: return ProductCaptureSize(width: size.width, depth: length, height: size.height)
  case .height: return ProductCaptureSize(width: size.width, depth: size.depth, height: length)
  }
}

func productCaptureMeasureValue(_ size: ProductCaptureSize, _ axis: ProductCaptureMeasureAxis) -> Double {
  switch axis {
  case .width: return size.width
  case .depth: return size.depth
  case .height: return size.height
  }
}

/// A box re-sized to the confirmed size about its own footprint centre, standing on its floor: after "Doğru" the live
/// (re-found) box keeps its place and turn, and takes the confirmed size.
func productCaptureResizedBox(_ box: ProductCaptureBox, size: ProductCaptureSize) -> ProductCaptureBox {
  ProductCaptureBox(centre: [box.centre[0], box.floorY + size.height / 2, box.centre[2]], size: size, yaw: box.yaw, floorY: box.floorY)
}

/// Device test 2: the box the vendor confirmed at "Doğru", as the lines stood, with the confirmed lengths. W1.6: about the
/// lines' fixed footprint centre (no longer from their corner), standing on the frame's floor; its turn is the width
/// line's. Nil for an invalid size.
func productCaptureConfirmedBox(_ frame: ProductCaptureMeasureFrame, size: ProductCaptureSize) -> ProductCaptureBox? {
  guard size.isValid else { return nil }
  let centre = frame.centre + frame.height * (size.height / 2)
  // The width line is product +x, world (cos yaw, 0, -sin yaw).
  let box = ProductCaptureBox(centre: [centre.x, centre.y, centre.z], size: size, yaw: atan2(-frame.width.z, frame.width.x), floorY: frame.centre.y)
  return box.isValid ? box : nil
}

/// Device test 2: the box in the world frame from "Doğru" on. On the phone the live box kept changing after the confirm
/// (0.38×0.51 → 0.10×0.34 → 0.44×0.23 → 0.81×0.30 m, its centre ~0.15 m), and the azimuth, the distance and so the
/// prompts followed it. Once locked, the box stays: guidance, poses, the stills' box centre and the manifest's `box` use
/// it; the live box only frames (Vision's mask, the margin) and is logged. A confirmed size without a lock (a resumed
/// draft, after "Tekrar dene" or a new tap: a new world frame or a new pick) locks the first live box found, re-sized
/// to it about its own footprint centre.
struct ProductCaptureBoxLock: Equatable {
  private(set) var box: ProductCaptureBox?
  /// The lock stands on the three-miss typed-size box placed at the tap (no depth box yet): the first depth box replaces it
  /// once (that box is the product measured; the typed one only stood in for it).
  private(set) var onDeclared = false

  /// "Doğru": the lines' box with the confirmed lengths (or, without the lines' frame, the live box re-sized).
  mutating func confirm(frame: ProductCaptureMeasureFrame?, live: ProductCaptureBox?, size: ProductCaptureSize) {
    box = frame.flatMap { productCaptureConfirmedBox($0, size: size) } ?? live.map { productCaptureResizedBox($0, size: size) }
    onDeclared = false
  }

  /// With a confirmed size and no lock: the first live box locks; a lock on a declared box takes the first depth box
  /// once. `declared`: the live box is the typed-size stand-in. True when this call (re)locked.
  @discardableResult
  mutating func follow(live: ProductCaptureBox?, confirmed: ProductCaptureSize?, declared: Bool = false) -> Bool {
    guard let live, let confirmed, confirmed.isValid, box == nil || (onDeclared && !declared) else { return false }
    box = productCaptureResizedBox(live, size: confirmed)
    onDeclared = declared
    return box != nil
  }

  mutating func clear() { box = nil; onDeclared = false }

  /// The box in use: the lock once the size is confirmed (nil until one is found again), the live box before that.
  func used(live: ProductCaptureBox?, sizeConfirmed: Bool) -> ProductCaptureBox? { sizeConfirmed ? box : live }
}

// MARK: - OC-14 Finding B: the capture's front across ARKit sessions (walk mode)

/// Where a locked box's front came from: the capture's first lock (`prior`) or the camera at the first box (`viewer`).
enum ProductCaptureFrontSource: String {
  case prior, viewer
}

/// OC-14 Finding B (docs/tasks/capture/OC-14-flow-fix-spec.md §3): whether a session keeps the capture's prior front. Only
/// in walk mode, for a resume or an append (`segment > 0`) with a prior and the draft's world map (without a map the origin
/// is the phone's start, so a centre check proves nothing). Then the lock waits until the tracking went `relocalizing` ->
/// `normal` and a live box found after it lies within `maxCentreOffset` of the prior centre on the floor: `prior`; a box
/// farther off, no relocalisation within `relocalisationTimeout` of the first live box, or no box after the relocalisation
/// within `relocalisationTimeout` of it: `viewer`. Every other session is `viewer` from the start (today's behaviour).
/// The prior's yaw is handed out only once `prior` is decided, so a `viewer` lock never takes it. Pure, host-tested.
struct ProductCaptureFrontGate: Equatable {
  /// Metres on the floor (an assumption: test 7's lock centres spread 0.26 m).
  static let maxCentreOffset = 0.35
  /// Seconds after the first live box (an assumption).
  static let relocalisationTimeout: TimeInterval = 10

  let prior: ProductCapturePriorBox?
  private var relocalising = false
  private(set) var relocalisedAt: TimeInterval?
  private(set) var firstBoxAt: TimeInterval?
  /// Nil while the lock waits.
  private(set) var decided: ProductCaptureFrontSource?

  init(prior: ProductCapturePriorBox?, walk: Bool, segment: Int, hasMap: Bool) {
    let applies = walk && segment > 0 && hasMap && prior?.isValid == true
    self.prior = applies ? prior : nil
    decided = applies ? nil : .viewer
  }

  /// The tracking state at frame time `t` (`productCaptureTracking`'s words), and the timeout.
  mutating func track(state: String, reason: String?, at t: TimeInterval) {
    guard decided == nil else { return }
    if reason == "relocalizing" { relocalising = true } else if state == "normal", relocalising, relocalisedAt == nil { relocalisedAt = t }
    if relocalisedAt == nil, let first = firstBoxAt, t - first >= Self.relocalisationTimeout { decided = .viewer }
    // No box after the relocalisation in time (Vision may find none again): the viewer's, so the lock never waits forever.
    if let relocalised = relocalisedAt, t - relocalised >= Self.relocalisationTimeout { decided = .viewer }
  }

  /// The yaw a pass without a live box of its own keeps the front nearest: the prior's once `prior` is decided, else nil
  /// (the viewer's).
  var previousYaw: Double? { decided == .prior ? prior?.yaw : nil }

  /// A live box found in the frame at `t`: the decision (nil while the lock waits).
  @discardableResult
  mutating func box(centre: [Double], at t: TimeInterval) -> ProductCaptureFrontSource? {
    guard decided == nil, let prior, centre.count == 3 else { return decided }
    if firstBoxAt == nil { firstBoxAt = t }
    if let relocalised = relocalisedAt, t >= relocalised {
      let dx = centre[0] - prior.centre[0], dz = centre[2] - prior.centre[2]
      decided = (dx * dx + dz * dz).squareRoot() <= Self.maxCentreOffset ? .prior : .viewer
    } else if relocalisedAt == nil, let first = firstBoxAt, t - first >= Self.relocalisationTimeout {
      decided = .viewer
    }
    return decided
  }

  /// The front of a lock made from `box`: `prior` only when decided so and the box already has the prior's front (a lock
  /// made before the decision, such as "Doğru" while the gate waits, keeps the viewer's).
  func source(of box: ProductCaptureBox) -> ProductCaptureFrontSource {
    decided == .prior && fronted(box) == box ? .prior : .viewer
  }

  /// Turn or "İkisi" mode chosen while it waits: the viewer's front.
  mutating func decline() { if decided == nil { decided = .viewer } }

  /// The live box with the prior's front once decided `prior` (`productCaptureFronted`); else as found.
  func fronted(_ box: ProductCaptureBox) -> ProductCaptureBox {
    guard decided == .prior, let prior else { return box }
    return productCaptureFronted(box, previous: prior.yaw)
  }
}

/// The handle nearest a touch within `handleRadius` (screen points); nil when none is that near.
func productCaptureNearestHandle(_ touch: SIMD2<Double>, handles: [(axis: ProductCaptureMeasureAxis, point: SIMD2<Double>)],
                                 radius: Double = ProductCaptureMeasureLimits.handleRadius) -> ProductCaptureMeasureAxis? {
  let near = handles.map { ($0.axis, simd_length($0.point - touch)) }.filter { $0.1 <= radius && $0.1.isFinite }
  return near.min { $0.1 < $1.1 }?.0
}

/// A length in centimetres with one decimal (1 mm) and the locale's decimal separator: 0.5234 m, "," -> "52,3".
func productCaptureCentimetres(_ metres: Double, decimal: String) -> String {
  let tenths = Int((metres * 1000).rounded())
  let sign = tenths < 0 ? "-" : ""
  let value = abs(tenths)
  return "\(sign)\(value / 10)\(decimal.isEmpty ? "." : decimal)\(value % 10)"
}
