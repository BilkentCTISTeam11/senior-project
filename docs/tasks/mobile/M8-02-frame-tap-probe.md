# M8-02 — Frame tap during RoomPlan + phase 0 probe (dev only)

Status: open. Branch `feature/mobile-m8`, worktree `~/projects/keyif-mobile-m8`.

Read first:
- [M8-00-plan.md](M8-00-plan.md): decisions 8, 9, 11; gate G3;
- [M8-research-report.md](M8-research-report.md) §5–6;
- the spike notes in `M8-01a-detection-spike-mac.md` (that file lives on the m7 branch; the facts are summarised
  below).

**Rules:**
- no npm dependencies;
- no physical-device build or install (the owner does it);
- prebuild and the simulator-only pod build are allowed;
- `/tmp/keyif-m8-02-*` paths;
- **never start Metro on 8081 from this worktree**;
- no dev-DB or storage writes;
- do not commit.

## Why
Colour sampling (M8-08) and on-device detection (M8-01b / M8-09) both need camera frames while RoomPlan runs. The
research found several unknowns that only a real device can answer:
- Can we read `ARFrame`s from RoomPlan's own session by **polling** `currentFrame`? Taking over the session delegate
  is undocumented, and RoomPlan may rely on it.
- Is `sceneDepth` / `smoothedSceneDepth` available? Forum reports conflict.
- Does a custom `ARSession` passed to `RoomCaptureView(frame:arSession:)` behave the same?
- How far does the processed `CapturedRoom` shift from the live session? An Apple engineer said positions "can
  sometimes differ".
- What frame rate, gaps and thermal behaviour do we see?

This task builds the **production-quality frame tap** plus a **dev-only probe** that answers these questions with
numbers only.

## Privacy (CON-12, decision 8)
- **Never** serialize, store or log pixels, depth maps, pixel buffers or images.
- The probe records numbers only: counts, rates, booleans, resolutions, durations, thermal states, and distances or
  angles between surfaces.
- The probe is compiled only in `DEBUG` builds and enabled only by a dev setting. Release builds contain neither the
  probe nor any switch for it.

## What to build

### 1. `RoomFrameTap` (Swift, production quality, in `modules/capabilities/ios/`)
**Polling and consumers**
- A small class owned by `RoomCaptureHost`.
- During `phase == .scanning`, it polls `captureView.captureSession.arSession.currentFrame` from a timer at a
  configurable rate (default 2 Hz, maximum 3 Hz).
- **Never** set `arSession.delegate`.
- Consumers register through a protocol: `func roomFrameTap(_ tap: RoomFrameTap, didSample frame: FrameSample)`.
- `FrameSample` holds what consumers need, read on the main queue: timestamp, camera transform, intrinsics,
  `imageResolution`, a **retained** `CVPixelBuffer` reference (no copy), tracking state, and depth availability
  booleans.

**Memory and queues**
- Consumers process on **one serial utility queue**.
- If the previous sample is still processing, drop the tick. Never queue more than one frame.
- Release the pixel buffer as soon as the consumer returns. Never hold an `ARFrame`; RoomPlan warns when ARFrames are
  retained.

**Thermal policy**
- Read `ProcessInfo.thermalState`:
  - `.nominal` → configured rate;
  - `.fair` → 1 Hz;
  - `.serious` / `.critical` → pause;
  - resume when the state improves.

**Lifecycle**
- Start when scanning starts; stop on Done, Cancel, interruption and `tearDown()`. No timers after teardown.
- Respect the existing concurrency rules: MainActor host; nonisolated delegate methods hop to main.

### 2. Phase 0 probe (`#if DEBUG` only)
**Setups.** Three setups, chosen by a dev-only option passed from JS (`startCapture` options
`probe: 'off' | 'default' | 'customSession' | 'customSessionRerun'`):
1. **`default`:** today's `RoomCaptureView(frame:)`; the tap polls its session.
2. **`customSession`:** create an `ARSession`, run it with `ARWorldTrackingConfiguration` with `.sceneDepth` (and
   `.smoothedSceneDepth` if supported), and pass it to `RoomCaptureView(frame:arSession:)`. Keep the built-in
   processing.
3. **`customSessionRerun`:** like 2, then re-run the same configuration once after
   `captureSession(_:didStartWith:)`. Log whether RoomPlan keeps working (errors, instructions, final processing).

**What the probe records** (a `ProbeConsumer` on the tap):
- the session configuration as seen at the start and after 5 s: `frameSemantics`, `planeDetection`,
  `sceneReconstruction`, video format resolution and fps;
- per second: frames sampled, frames dropped, ticks with `currentFrame == nil`, `sceneDepth != nil` and
  `smoothedSceneDepth != nil` counts, tracking-state histogram, thermal state;
- the pixel buffer format and resolution once;
- **live versus processed walls**:
  - keep the last `captureSession(_:didUpdate:)` `CapturedRoom` snapshot (walls only: identifier, transform,
    dimensions);
  - after processing, match walls by identifier first, then by nearest centroid with a similar yaw;
  - record per-wall centroid distance (cm) and yaw difference (degrees), the median and maximum, how many matched by
    identifier, and a best-fit rigid yaw + translation between the two sets.
- the RoomPlan instruction transitions (already in v2 `session`) and any error code.

**Output.** Add an optional top-level `probe` block to the serialized raw scan **in DEBUG only**: numbers only, a
small closed set of keys. The raw scan library (M7-06b) then lets the owner share it.
- TS types: `CaptureResultV2.probe?` (dev only).
- The normalizer ignores it.
- The v2 whitelist test allows `probe` with an exact nested key list.

**JS.** A dev-only selector on the capture screen, visible in `__DEV__` only: "Probe: off / default / custom session
/ custom session + rerun", passed into `startCapture` options. No UI in production.

### 3. Tests
- **Pure Swift helpers in `CaptureUtilities.swift`:**
  - the thermal-to-rate policy;
  - the drop-if-busy gate;
  - wall matching (identifier first, then centroid + yaw);
  - the rigid fit (2D yaw + translation, least squares).

  Test them in the standalone Swift tests (`modules/capabilities/tests`).
- **jest:**
  - the options pass-through (`probe` reaches native only in `__DEV__`);
  - the v2 whitelist with and without `probe`;
  - the normalizer ignores `probe`.
- **Swift build:** typecheck with warnings-as-errors; prebuild; the simulator-only pod build.

## Device QA (owner; write the exact steps in the verification doc)
- **Important:** a dev client built from this worktree has the same bundle id (`com.keyif.app`) and replaces the
  M7 dev client on the iPhone. Run the device QA only after the owner finishes the M7 phone tests, or say so
  clearly. Do not build or install yourself.
- **The test:** three scans of the same room, one per setup, then share each raw scan. Record whether RoomPlan
  behaved normally in each (coaching, processing, no new errors) and the thermal state over about 3 minutes.

## Verify
Run:
- mobile eslint, typecheck and full jest;
- the Swift typecheck (warnings-as-errors) and standalone helper tests;
- prebuild + the simulator pod build;
- `expo export` for all platforms, to `/tmp/keyif-m8-02-export`.

Write `docs/tasks/mobile/M8-02-verification.md` with the final `FrameSample` / `probe` shapes and the owner's device
steps.

## Architect review (must follow; overrides anything above)

**Probe setups**
1. **Setup 2 (`customSession`).**
   - Create an `ARSession` and inject it with `RoomCaptureView(frame:arSession:)`. **Do not pre-run it.**
     `RoomCaptureSession.run(configuration:)` runs it with RoomPlan's own world-tracking configuration.
   - Record `arSession.configuration` (a copy) after `didStartWith` and again after 5 s.
2. **Setup 3 (`customSessionRerun`).**
   - After `captureSession(_:didStartWith:)` (a new delegate method; hop to main), take
     `arSession.configuration?.copy() as? ARWorldTrackingConfiguration`. Log a skip if it is nil or the cast fails.
   - Insert `.sceneDepth` / `.smoothedSceneDepth` only where `type(of: cfg).supportsFrameSemantics(_:)` allows
     them.
   - Re-run with **empty options**, never `.resetTracking` or `.removeExistingAnchors`.
   - Record whether RoomPlan keeps working.
   - Setups 2 and 3 do not test `stop(pauseARSession:)`; the teardown keeps pausing.

**Build and wiring**
3. **DEBUG must really be compiled and checked.**
   - Typecheck the Swift sources twice, with and without `-D DEBUG`.
   - After prebuild, show that the Pods Debug configuration for `KeyifCapabilities` has `DEBUG` in
     `SWIFT_ACTIVE_COMPILATION_CONDITIONS`.
   - Add a Release-build check (e.g. `nm` or `strings` on the simulator Release build product) that no `Probe`
     symbol ships.
4. **Host wiring.**
   - `captureView` is a `let` built at declaration (`RoomCaptureHost.swift` ≈ 17). Build it in `init`, from a probe
     setup parameter that is typed only under `#if DEBUG`.
   - `CapabilitiesModule.swift` ≈ 249 passes the setup. In Release, `startCapture` ignores `options["probe"]`.
   - Options stay `[String: String]`, so the Expo argument count does not change. Only the TS options type changes,
     and the old-client detection stays.

**Frame tap**
5. **`FrameSample`.**
   - Holds `capturedImage` only, never `sceneDepth.depthMap`. Never capture the `ARFrame` in a closure.
   - Consumers must not keep the buffer. Log any sample that takes longer than 150 ms.
   - Skip and count ticks whose frame timestamp equals the last one (duplicates).
   - Make it a final class or struct marked `@unchecked Sendable`, with a comment. The pod is Swift 5.9 mode.
6. **`didUpdate`.** It fires often, off the main thread. Keep only the latest `CapturedRoom` (copy-on-write)
   behind one coalesced main hop, never capture `session`, and extract the walls once, at Done.
7. **Thermal.** `thermalStateDidChangeNotification` arrives on any thread: hop to main and re-check the phase and
   teardown state. Also record RoomPlan's `.deviceTooHot`. `tearDown` invalidates the timer **before** `stop()`.

**Wall matching**
8. **Conventions.** Y-up; yaw about Y from the transform's X column in the XZ plane. Compare yaw **mod π**, because a
   wall's facing can flip.
9. **Helpers stay Foundation-only.** They take plain structs (no RoomPlan, ARKit or CoreVideo types), because
   `CaptureUtilities.swift` is compiled alone on macOS in the standalone tests.

**Output**
10. **Placement and keys.**
    - The host merges `probe` into the dictionary **after** `RoomCaptureSerializer.serialize`. The serializer
      signature does not change.
    - Every number must be finite; `isValidJSONObject` must still pass.
    - Write the exact nested `probe` key list in the verification doc and in the `whitelist()` helper, where
      `probe` is an explicit optional key.
    - `sample.ts` fixtures stay without `probe`.
