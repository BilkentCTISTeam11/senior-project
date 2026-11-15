import ARKit
import CoreVideo
import QuartzCore
import UIKit

/// Immutable metadata plus one retained capturedImage reference (no copy). Unchecked
/// Sendable because CoreVideo/ARKit annotations predate Swift concurrency. The single
/// utility queue owns consumption; consumers MUST NOT retain this sample or buffer.
final class FrameSample: @unchecked Sendable {
  let ambientColorTemperature: CGFloat?
  let ambientIntensity: CGFloat?
  let timestamp: TimeInterval
  let cameraTransform: simd_float4x4
  let intrinsics: simd_float3x3
  let imageResolution: CGSize
  let capturedImage: CVPixelBuffer
  let trackingState: ARCamera.TrackingState
  let hasSceneDepth: Bool
  let hasSmoothedSceneDepth: Bool
  /// M9-1d B0: copies of the LiDAR depth maps (numbers only), taken only when the tap's `captureDepth` is on (the detector's shadow
  /// mode). They live exactly as long as this sample; nothing writes, logs or sends them (CON-12).
  let depthRaw: RoomDepthMap?
  let depthSmoothed: RoomDepthMap?
  let depthCopyMs: Double

  init(frame: ARFrame, captureDepth: Bool = false) {
    ambientColorTemperature = frame.lightEstimate?.ambientColorTemperature
    ambientIntensity = frame.lightEstimate?.ambientIntensity
    timestamp = frame.timestamp
    cameraTransform = frame.camera.transform
    intrinsics = frame.camera.intrinsics
    imageResolution = frame.camera.imageResolution
    capturedImage = frame.capturedImage
    trackingState = frame.camera.trackingState
    hasSceneDepth = frame.sceneDepth != nil
    hasSmoothedSceneDepth = frame.smoothedSceneDepth != nil
    if captureDepth, case .normal = frame.camera.trackingState {
      let start = CACurrentMediaTime()
      depthRaw = frame.sceneDepth.flatMap { RoomDepthMap.copy(depth: $0.depthMap, confidence: $0.confidenceMap) }
      depthSmoothed = frame.smoothedSceneDepth.flatMap { RoomDepthMap.copy(depth: $0.depthMap, confidence: $0.confidenceMap) }
      depthCopyMs = (CACurrentMediaTime() - start) * 1000
    } else { depthRaw = nil; depthSmoothed = nil; depthCopyMs = 0 }
  }
}

/// Numbers only: no pixel buffer, depth data or retained ARFrame.
struct FrameMetadata {
  let cameraTransform: simd_float4x4
  let intrinsics: simd_float3x3
  let imageResolution: CGSize
  let displayTransform: CGAffineTransform
  let trackingState: ARCamera.TrackingState
}

protocol RoomFrameConsumer: AnyObject, Sendable {
  /// Called on one serial utility queue with only an immutable sample, never the
  /// MainActor tap. Do not retain the sample or its pixel buffer.
  func roomFrameTap(didSample frame: FrameSample)
}

@MainActor
final class RoomFrameTap {
  private let queue = DispatchQueue(label: "com.keyif.room-frame-tap", qos: .utility)
  private let gate = RoomFrameBusyGate()
  private var consumers: [RoomFrameConsumer] = []
  private var timer: Timer?
  private var thermalObserver: NSObjectProtocol?
  private weak var session: ARSession?
  private var scanning: (() -> Bool)?
  private var running = false
  /// M9-1d B0: asked at each tick; true only while the detector can use the copy (loaded, not busy, not refused). nil for every other consumer set.
  var captureDepth: (() -> Bool)?
  private var lastTimestamp: TimeInterval?
  private(set) var duplicateTicks = 0
  private let configuredRate: Double
  #if DEBUG
  var observer: ProbeConsumer?
  #endif

  init(rate: Double = 2) { configuredRate = rate }

  func register(_ consumer: RoomFrameConsumer) {
    precondition(!running, "Register consumers before scanning")
    consumers.append(consumer)
  }

  static func metadata(session: ARSession, viewport: CGSize, orientation: UIInterfaceOrientation) -> FrameMetadata? {
    guard viewport.width > 0, viewport.height > 0, let frame = session.currentFrame else { return nil }
    return metadata(frame: frame, viewport: viewport, orientation: orientation)
  }
  /// The same numbers from a frame the caller already holds (M9-6: the live box overlay reads the camera model and `projectPoint` from one frame). Never retains it.
  static func metadata(frame: ARFrame, viewport: CGSize, orientation: UIInterfaceOrientation) -> FrameMetadata? {
    guard viewport.width > 0, viewport.height > 0 else { return nil }
    let camera = frame.camera
    guard camera.intrinsics.columns.0.x.isFinite, camera.intrinsics.columns.0.x > 0,
      camera.intrinsics.columns.1.y.isFinite, camera.intrinsics.columns.1.y > 0,
      camera.imageResolution.width > 0, camera.imageResolution.height > 0 else { return nil }
    return FrameMetadata(cameraTransform: frame.camera.transform, intrinsics: frame.camera.intrinsics,
      imageResolution: frame.camera.imageResolution, displayTransform: frame.displayTransform(for: orientation, viewportSize: viewport),
      trackingState: frame.camera.trackingState)
  }

  static var thermal: RoomFrameThermalState {
    switch ProcessInfo.processInfo.thermalState {
    case .nominal: return .nominal
    case .fair: return .fair
    case .serious: return .serious
    case .critical: return .critical
    @unknown default: return .critical
    }
  }

  var effectiveRate: Double { roomFrameRate(configured: configuredRate, thermal: Self.thermal) }

  func start(session: ARSession, scanning: @escaping () -> Bool) {
    stop()
    guard shouldStartRoomFrameTap(consumerCount: consumers.count) else { return }
    self.session = session
    self.scanning = scanning
    running = true
    lastTimestamp = nil
    duplicateTicks = 0
    thermalObserver = NotificationCenter.default.addObserver(
      forName: ProcessInfo.thermalStateDidChangeNotification, object: nil, queue: nil
    ) { [weak self] _ in
      DispatchQueue.main.async {
        guard let self, self.running, self.scanning?() == true else { return }
        self.updateTimer()
      }
    }
    updateTimer()
  }

  private func updateTimer() {
    timer?.invalidate()
    timer = nil
    guard running, scanning?() == true, effectiveRate > 0 else { return }
    let timer = Timer(timeInterval: 1 / effectiveRate, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.tick() }
    }
    timer.tolerance = 0.025
    RunLoop.main.add(timer, forMode: .common)
    self.timer = timer
  }

  private func tick() {
    guard running, scanning?() == true else { stop(); return }
    // Re-read thermal state even if a notification's main hop is still pending.
    guard effectiveRate > 0 else { updateTimer(); return }
    guard gate.take() else {
      #if DEBUG
      observer?.recordTick(.dropped)
      #endif
      return
    }
    guard let frame = session?.currentFrame, frame.timestamp.isFinite else {
      gate.release()
      #if DEBUG
      observer?.recordTick(.nilFrame)
      #endif
      return
    }
    guard frame.timestamp != lastTimestamp else {
      gate.release()
      duplicateTicks += 1
      #if DEBUG
      observer?.recordTick(.duplicate)
      #endif
      return
    }
    lastTimestamp = frame.timestamp
    let sample = FrameSample(frame: frame, captureDepth: captureDepth?() ?? false)
    let consumers = self.consumers
    let gate = self.gate
    #if DEBUG
    let observer = self.observer
    observer?.recordSample(sample)
    observer?.copyDepth(frame)
    #endif
    // Capture only the sample, never ARFrame. The busy gate is released AFTER the
    // work closure (and its retained pixel buffer) has gone out of scope.
    queue.async { [sample, consumers] in
      let start = CACurrentMediaTime()
      autoreleasepool {
        for consumer in consumers { consumer.roomFrameTap(didSample: sample) }
      }
      let duration = (CACurrentMediaTime() - start) * 1000
      if duration > 150 { NSLog("RoomFrameTap slow sample: %.1f ms", duration) }
      #if DEBUG
      observer?.recordProcessing(milliseconds: duration)
      #endif
    }
    queue.async { gate.release() }
  }

  #if DEBUG
  /// LV-0b: runs probe reductions behind the consumers on the tap's serial queue.
  nonisolated func probeAsync(_ work: @escaping @Sendable () -> Void) { queue.async(execute: work) }
  #endif

  /// Confirm waits for the final consumer without blocking the main thread.
  func whenIdle(_ completion: @escaping @MainActor () -> Void) {
    queue.async { DispatchQueue.main.async { completion() } }
  }

  /// Teardown cleanup runs behind the last consumer on its owning queue.
  func clearColorSampler(_ sampler: RoomColorSampler) { queue.async { sampler.clear() } }

  func stop() {
    running = false
    timer?.invalidate()
    timer = nil
    if let observer = thermalObserver { NotificationCenter.default.removeObserver(observer) }
    thermalObserver = nil
    session = nil
    scanning = nil
  }
}
