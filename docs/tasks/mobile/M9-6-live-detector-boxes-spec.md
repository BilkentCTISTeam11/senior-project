# M9-6: live 3D boxes for detector objects and manual marks during the scan

Status: **spec rev 1.1** (2026-11-15). Architect-written; rev 1.1 is a self-review pass (live plan cadence, manual fast exit,
host-compilable projection helper, test and stats fixes). Not yet independently reviewed. No code is changed by this document.
Branch `feature/m9-6-live-boxes` (from main 320969b5). Paths are relative to `apps/mobile/modules/capabilities/ios/`
unless they start with `apps/` or `docs/`. Line numbers are from main 320969b5.

## 0. Owner request and summary

- **Request (2026-11-15).** During a room scan, RoomPlan draws white 3D outline boxes, but only for its own object
  categories. The owner wants the same kind of live, world-anchored 3D box for:
  - (a) every object our on-device detector finds that RoomPlan does not box (curtain, radiator, lamp, table-top
    items, ...);
  - (b) items the user marks by hand during the scan. This is the older "Live AR marker" requirement in
    `docs/tasks/mobile/M9-00-plan.md` (M9-1a+ (a)): after "Eşya eklendi" he could not tell whether the item was boxed.
    He wants a box or marker with the label at the mark, removable with undo.
- **Deadline.** It must ship before his next phone test round.
- **Approach in one paragraph.**
  - A new transparent, non-interactive overlay view sits exactly over `RoomCaptureView`. It is compiled in Release.
  - On each display tick (CADisplayLink, at most 30 Hz) it reads the camera of `arSession.currentFrame`. It projects
    the 12 edges of each world box with the exact inverse of the marking ray, clips them at the near plane, and strokes
    thin white lines with a small label chip.
  - Detector boxes come from a **live mark plan**: `detectorMarkPlan`, the same function the end-of-scan snapshot
    uses. It runs at most once per second on the detector queue and publishes through a lock-protected mailbox.
  - Manual marks come from the host's own `marks` array.
  - A pure, host-tested tracker supplies stability: hysteresis in plan generations, identity across wall merges, and
    smoothing.
  - Nothing new is stored, sent or logged except numeric cost counters in the existing raw-scan detector block.

## 1. Verified facts (main 320969b5)

### 1.1 How the AR view is hosted
- `RoomCaptureHost` (single room) holds a `RoomCaptureView`:
  - `captureView` is declared at `RoomCaptureHost.swift:19`.
  - It is created at `:102` (Release) and `:84-85` (DEBUG; the DEBUG version injects an `ARSession` only for probe
    setups).
  - It is constrained between the top controls and the status label (`:199-202`).
- `HomeCaptureHost` builds one `RoomCaptureView(frame:arSession:)` with an injected `ARSession` for the whole home
  (`HomeCaptureHost.swift:110-111,171`). Its header (`:9-15`) says "The ARSession delegate is never set".
- **Public API of `RoomCaptureView`** (RoomPlan): `init(frame:)`, `init(frame:arSession:)` (iOS 17), `captureSession`,
  `delegate`, `isModelEnabled`. Its renderer (it looks RealityKit-based) and its scene are **not public**. Adding our
  own SceneKit or RealityKit content to it would mean walking private subviews, which is unsupported and could break
  on any iOS update.
  - *Not verified:* whether a hidden ARView subview could be reached reliably. This spec does not depend on it.
- RoomPlan owns the `ARSession` delegate. We must not replace it, so per-frame delegate callbacks are not available.
  `session.currentFrame` polling is the existing pattern:
  - `RoomFrameTap.tick` (`RoomFrameTap.swift:141-189`, at 2 Hz: `init(rate: 2)` at `:80`);
  - `RoomFrameTap.metadata` (`:87-96`), which copies the camera transform, intrinsics, image resolution, display
    transform and tracking state. It returns numbers only and never retains the frame.
- **The one screen↔world mapping confirmed on a phone** is the manual mark ray:
  - `mark(at:)` (`RoomCaptureHost.swift:270-306`) calls `placementRay(screenPoint:viewSize: captureView.bounds.size, frame:)`;
  - `placementRay` is at `SurfacePlacement.swift:260-265`: viewport normalised → `displayTransform.inverted()` →
    image pixels → `placementImageRay` (`SurfacePlacement.swift:89-94`, pinhole, camera looks along −z, image v
    down).
  - The owner confirmed his marks landed in the right place (`M9-00-plan.md`, Live AR marker paragraph).
  - So `captureView.bounds` with `frame.displayTransform(for: interfaceOrientation, viewportSize: captureView.bounds.size)`
    is the correct viewport. The DEBUG 2D overlay uses the same transform (`RoomCaptureHost.swift:119-125`,
    `RoomDetector.swift:527-539`).
- The forward pinhole maths already exists: `roomCropProjectCorners` (`RoomCropSelection.swift`, after
  `struct RoomCropCamera` at `:41`). It computes `u = cx + fx·x/−z` and `v = cy − fy·y/−z` and returns nil for a
  corner behind the camera. The live boxes need **segment clipping** instead (§4.3).

### 1.2 Where the live 3D clusters are, coordinate space, threads
- The detector consumes tap samples on its own serial queue: `RoomDetector.queue`, label `com.keyif.room-detector`,
  QoS utility (`RoomDetector.swift:49`).
  - A sample is admitted only when the detector is not busy (`:192-202`).
  - Effective rate: 2 Hz nominal, 1 Hz fair, 0 Hz serious or critical (`roomFrameRate`,
    `CaptureUtilities.swift:151-158`).
- Clustering: placed detections are ray-cast onto live RoomPlan walls and planes and fused with `detectorFuse`
  (`RoomDetector.swift:280-300`, `RoomDetectorMath.swift:835-851`).
  - Cluster points are **ARSession world coordinates**. The ray comes from the frame's camera transform, and the
    surfaces are the live `CapturedRoom`, which is in the same world frame (the same assumption the marks rely on).
- **Clusters are never removed during a scan.** `detectorFuse` only appends (capped at 3000, `:845`). The array is
  cleared only in `stop()` (`RoomDetector.swift:492`). So "a cluster dies" can only mean "it left the eligible set".
- On every inferred frame with normal tracking and a live room, `publishClusterBoxes` (`RoomDetector.swift:312,371-388`)
  offers up to 60 boxes to `clusterMailbox` (`DetectorClusterMailbox`, `RoomCropGen.swift:304-311`).
  - Its boxes are clusters whose single-cluster `reason(...) == "eligible"`, which are not `tiny` and which are
    turned into world boxes by `detectorClusterBox` (`RoomCropGen.swift:331-370`, giving centre, size w/h/d, yaw and
    anchor).
  - **The crop recorder consumes this mailbox** (`RoomCaptureHost.swift:129`, `RoomCropRecorder.swift:42,209,276`).
    Its semantics must not change, because it drives which photos are taken (consent scope).
  - It does **not** apply the wall merge, the ground merge, `duplicate`, `opening`, `reflection`, `limit`, `keyLimit`
    or `manualProximity`. Those run only in `detectorMarkPlan` (`RoomDetectorMath.swift:655-...`), which today is
    called only by `snapshot(...)` at Done (`RoomDetector.swift:391-462`).
- With C4 disabled (`c4Enabled` defaults to false, `RoomDetector.swift:65-72`, and the host never passes true at
  `RoomCaptureHost.swift:115`), `detectorMarkPlan` returns "exactly those of the old rules" (doc comment at
  `RoomDetectorMath.swift:651-654`). A live plan run with `c4: nil` therefore gives the same reasons as the snapshot
  would at that moment.
- Wall merges keep the lead's `clusterId` (`RoomDetectorMath.swift:310-311,483-489`). The lead is the best-ranked
  whole member, so **the visible id can change between plans** as ranks shift.
- Surface (table-top) lane: `surfaceLane.process` runs on the same queue. While not hot it offers up to 40
  `DetectorSurfaceBox` (axis-aligned, yaw 0) to `surfaceBoxMailbox` (`RoomDetector.swift:353-359`,
  `RoomSurfaceLane.swift:375-413`). These become "Masa/raf üstü" rows, never marks.
- The live RoomPlan objects are already built per inferred frame on the detector queue: `RoomVoteScene(liveRoom).objects`
  (`RoomDetector.swift:314-326`, `RoomObjectVote.swift:7-18`).
  - `detectorRoomPlanOverlap(point, objects:)` (`RoomDetectorMath.swift:622-636`) classifies a point as `inside`
    (a 5 cm grown box) or `edge` (within 15 cm).
  - At Done such clusters are kept as tier `low` marks (`detectorFlagRoomPlanOverlaps`, `:887-895`), never dropped.
- RoomPlan-class detections are never fused into clusters. They only vote labels (A1, `RoomDetector.swift:257-276`;
  `detectorFusesDetection` at `RoomDetectorMath.swift:897`). So RoomPlan's own 16 categories never produce a detector
  box.

### 1.3 Performance and thermal handling that exists
- Thermal state is tracked on the detector queue (`RoomDetector.swift:135-148,183-186`).
  - The depth shadow and the surface lane skip work at serious or critical (`:330,355`).
  - The tap rate drops to 1 Hz at fair and to 0 at serious (`CaptureUtilities.swift:151-158`).
- The per-frame cost is logged as `preprocess`, `inference` and `post` percentiles in the raw-scan detector block
  (`RoomDetector.swift:423-429`). `post` includes vote, depth and lane cost.
- Existing optimised-build cost gates in host tests: `depthopt` (C4 evidence ≤ 1 ms per frame) and `laneopt` (lane
  p95 ≤ 1.5 ms) (`tests/run-host-tests.sh:3-4`).

### 1.4 Manual marks
- Manual marking is **native only**:
  - `showMarkPicker` → `RoomMarkPicker` → `enterMarkMode` → `markTap`/`markCentre` → `mark(at:)`
    (`RoomCaptureHost.swift:222-306`);
  - up to 40 marks (`:225,272`).
- A mark is a point, not a box: `RoomMark { id, key, hit: SurfaceHit (kind, surfaceId, worldPoint, normal), position, ... }`
  (`SurfacePlacement.swift:301-347`). It has no size; `size` is detected-only.
- Undo: `undoMark` pops the **last** mark while the undo button is visible. The button is visible for 5 s after a
  mark (`RoomCaptureHost.swift:300-310`). No other removal exists during the scan.
- Marks feed the colour sampler via `updateMarkCount` (`:218-221`). Only at Done do they become `detectorManualPoints`
  (`:414`), which the snapshot uses for `manualProximity` (`RoomDetectorMath.swift:355`).
- **Home capture has neither a detector nor manual marks today.** `HomeCaptureHost.swift` contains no `RoomDetector`,
  no `RoomFrameTap` and no mark UI. `M9-2-home-capture-detector-spec.md` (rev 3.1) plans them, but it is not
  implemented.

### 1.5 Labels
- Detector class names come from JS. `detectorClassesJSON(locale)` (`apps/mobile/src/capture/detectorClasses.ts:184-192`)
  sends `name: captureKeyLabel(key, locale)` per class. It is decoded into `RoomDetectorClass.name`
  (`RoomDetectorMath.swift:17-45`) and available as `cluster.entry.name`.
- Manual mark names come from `markKeysJSON(locale)` → `RoomMarkKey.name` (`SurfacePlacement.swift:266`, decoded at
  `CapabilitiesModule.swift:380-383`).
- Both are already Turkish for a `tr` UI (`capture.ts:67,74`). **No new user-facing string is needed.**

### 1.6 Gating
- JS decides whether the detector runs (`apps/mobile/src/capture/capture.ts:53-70`). Mode `ane` is passed only when
  OBJECT_PHOTOS is current (which implies DETECTOR, `consentCurrent`) and `detectorReadiness() !== 'off'` (flagged
  `ROOM_DETECTOR` account with a ready model). In `__DEV__` the switch can force a mode only if consented or the
  account is unflagged.
- Native installs the detector only for `mode != .off` (`RoomCaptureHost.swift:113-114`). A missing or refused model
  sets `refused` and admits no frames (`RoomDetector.swift:187-191`).
- So **"the detector is installed and has published at least one live plan"** is exactly "the detector is actually
  running". No consent logic is touched by this spec.
- The DEBUG 2D overlay `RoomDetectorOverlay` is `#if DEBUG` (`RoomDetector.swift:500-551`). It is installed in
  `viewDidLoad` (`RoomCaptureHost.swift:146-155`) and fed by `deliver` (`:118-126`).
  `M9-1a-detector-production.md:207-211` lists it as DEBUG-only.

### 1.7 Tests
- Swift host tests are compiled with `xcrun swiftc` on the Mac, with no simulator: `tests/run-host-tests.sh`, which
  takes per-target source lists.
- Python guard tests check DEBUG-only wrapping (`tests/*ReleaseGuardTests.py`).
- **CI (`.github/workflows/ci.yml`) runs none of them.** They run locally only.

## 2. Scope

- **In scope:**
  - **S1, detector boxes, single-room scan.** Each detector object that would be a mark at this moment (live plan
    `eligible`, not inside a live RoomPlan box) is drawn as a world-anchored 3D outline box with its class label,
    while the detector runs.
  - **S1b, surface-lane boxes, single-room scan.** The table-top items of the lane selection, in the same style
    (smaller, label only on the nearest few).
  - **S3, manual marks, single-room scan.** Every manual mark is drawn as a surface marker with its label from the
    moment it is placed. Undo removes it.
  - Numeric cost and stability counters, added to the existing raw-scan detector block.
- **S2, home scan: blocked.** There is nothing to box in home capture until M9-2 Phase 1 brings the detector and
  marks there (§1.4). The overlay is written host-agnostic (§4.1), so M9-2 only wires it. See §9.
- **Owner-facing consequence.** The next phone round shows live boxes **only in single-room scans** ("Oda tara").

## 3. Non-goals

- No change to what is saved: marks, sizes, tiers, the raw-scan detector rows, crops and the review flow stay as
  they are. Live boxes are a view of state that is computed anyway.
- No change to `clusterMailbox` semantics (crop recorder) and none to consent, flags or `capture.ts` gating.
- No "Bu ne?" prompt and no tap on a box. The overlay takes no touches. That is M9-1a+ (b), a later spec.
- No default-size box for manual marks and no detector-hinted size for a manual mark (M9-1a+ (a) size work).
- No occlusion test (boxes are drawn through a wall). Within one room this is rare; the distance cap (§5.4) bounds
  it. A wall-occlusion test is added with S2, where several rooms share one session.
- No SceneKit/RealityKit injection into `RoomCaptureView` and no ARSession delegate.
- No new third-party dependency (UIKit/QuartzCore/ARKit only) and no JS/TS or i18n change.

## 4. Design

### 4.1 Components (new files)

- **`RoomLiveBoxMath.swift`** (pure; imports only Foundation, CoreGraphics and simd; host-testable):
  - `struct RoomLiveBox { id: String; kind: .detector | .lane | .manual; key: String; label: String; center: SIMD3<Float>; size: SIMD3<Float>; yaw: Float; anchor: String }`.
    For `.manual`, `size` is the marker extent (§4.6) and `anchor` carries the surface kind (`WALL`/`FLOOR`/`CEILING`),
    plus an explicit `normal: SIMD3<Float>?` (manual only, from `mark.hit.normal`).
  - `struct RoomLiveBoxCamera { transform; inverse; intrinsics; imageResolution: SIMD2<Float>; display: CGAffineTransform; viewport: CGSize }`.
    It is built from `FrameMetadata` (`RoomFrameTap.swift:47-53`, an ARKit-importing file) **in the overlay file**,
    so `RoomLiveBoxMath.swift` stays host-compilable.
  - `roomLiveBoxEdges(_ box) -> [(SIMD3<Float>, SIMD3<Float>)]`: the 12 world edges. Manual markers use their own edge
    list (§4.6).
  - `roomLiveBoxProject(_ edges, camera) -> [(CGPoint, CGPoint)]`: near-plane clip and project (§4.3).
  - `roomLiveViewPoint(_ world, camera) -> CGPoint?`: the inverse of `placementRay`; used by the chip anchor and the
    round-trip test.
  - `struct RoomLiveBoxTracker` (value type): hysteresis, identity and smoothing (§5). Input: `(generation, time, boxes)`
    and per-tick `(time, trackingNormal)`. Output: tracks with display pose and opacity.
  - `roomLiveChipSelection(...)`: which tracks get a label chip (§4.5).
  - `detectorLiveBoxes(plan:, objects:, classes:) -> (boxes: [RoomLiveBox], hiddenRoomPlan: Int)`: the live-plan →
    boxes conversion (§4.2). It needs `detectorClusterBox` (`RoomCropGen.swift`). The host test therefore compiles the
    same source set as the `crop` target plus the new file.
- **`RoomLiveBoxOverlay.swift`** (`@MainActor final class RoomLiveBoxOverlay: UIView`, Release):
  - Interface: `init(session: ARSession, viewport: UIView, orientation: () -> UIInterfaceOrientation)`,
    `setDetectorSource(DetectorLiveBoxMailbox?)`, `setManual([RoomLiveBox])`, `start()`, `stop()`, `statsJSON`.
  - The host wires it. It has no knowledge of `RoomCaptureHost`, so `HomeCaptureHost` can reuse it in S2.
- **`DetectorLiveBoxMailbox`** (in `RoomLiveBoxMath.swift` or next to `DetectorClusterMailbox`). It has the same shape
  as `DetectorClusterMailbox` (`RoomCropGen.swift:304-311`) plus a monotonically increasing `generation`:
  `offer(boxes, generation)`, `peek() -> (generation, boxes)` and `close()`.
- **`DetectorManualMailbox`**: lock-protected `[DetectorManualPoint]`. The host offers it on every mark and every
  undo; the detector reads it for the live plan.

### 4.2 Detector side (S1): the live plan (`RoomDetector.swift`)

In `roomFrameTap(didSample:)`, after `publishClusterBoxes` (`:312`) and after the vote scene is built (`:314-326`),
call a new `publishLiveBoxes(snapshot:, liveRoom:, scene:, t:)` on the queue when **all** of these hold:

- `liveBoxMailbox` is set: the host opts in, so a detector without a viewer pays nothing;
- `snapshot != nil`: normal tracking and a live room;
- `t − lastLivePlanAt ≥ 1.0 s`;
- nothing else: the plan runs on **every admitted frame at least 1 s after the previous plan**, whether or not clusters
  changed. Manual points and live walls/openings change without a fuse, and §5.2 counts generations as about 1 s each.
  The budget (§8) already assumes one plan per second.

`publishLiveBoxes`:
1. `manual = manualMailbox.peek()`.
2. Inputs:
   - `liveWalls = snapshot.walls`;
   - `liveOpenings = placementOpenings(liveRoom)` (`RoomDetector.swift:29-36`);
   - `plan = detectorMarkPlan(clusters, manual: manual, liveWalls:, liveOpenings:, keyLimits: keyLimits, c4: nil)`.
     This is the same call as the snapshot with C4 off (`:397`).
3. `detectorLiveBoxes`:
   - For each index in `detectorRankOrder(plan.clusters)` with `reasons[i] == "eligible"`:
     - **RoomPlan suppression.** Skip non-wall, non-flat clusters whose `detectorRoomPlanOverlap(position, objects: scene.objects)`
       is `.inside` (count `hiddenRoomPlan`). `.edge` stays visible. This mirrors the exemptions of
       `detectorFlagRoomPlanOverlaps` (`RoomDetectorMath.swift:887-895`).
     - **Manual proximity is a fast exit too.** Record the ids with `reasons[i] == "manualProximity"` in
       `hiddenManualIds` (capped at 60), so the tracker removes such a box on the first generation (§5.2).
     - For a wall cluster, resolve the normal with `detectorSurfaceHit(... liveWalls:)`, as in `publishClusterBoxes`.
       If it does not resolve, skip.
     - Build the box with `detectorClusterBox(...)`, using `ceilingHeight` as now. The label is `cluster.entry.name`;
       the id is `cluster.clusterId`.
   - Cap at **30** detector boxes, in rank order.
4. `liveBoxMailbox.offer(boxes, generation: livePlanGeneration += 1)`.
5. Record `livePlanCost` (ms) for stats. Its own cost is also inside `post`.

S1b, same function. Unless hot, map `detectorSurfaceBoxes(surfaceLane.selection())` (already computed at `:357`;
reuse that value, do not recompute) to `RoomLiveBox(kind: .lane)`, capped at **20**, nearest-first by distance from
the camera at plan time. The label is the class name of the first `classes` entry with that key.

Thermal: at serious or critical no frames arrive (rate 0), so no plan runs. The last published boxes stay valid and
world-anchored (§5.4 decides what the overlay does).

`stop()` closes both mailboxes, like `clusterMailbox.close()` (`:487-488`).

New stats under `stats.liveBoxes` (numbers only):
`{ plans, planMs: {p50,p95,max}, boxesMax, laneBoxesMax, hiddenRoomPlanMax, hiddenManualMax }`.

### 4.3 Projection (pure; the exact inverse of `placementRay`)

For a world point `P` and the camera `C`:
1. Camera space: `p = C.inverse · (P, 1)`. A point is in front only when `p.z < −zNear`, with **`zNear = 0.05 m`**.
2. Image pixels: `u = cx + fx · p.x / −p.z`, `v = cy − fy · p.y / −p.z` (as `roomCropProjectCorners`).
3. Normalised image: `(u / imageResolution.w, v / imageResolution.h)`.
4. Viewport normalised: `applying(C.display)`, where `display = frame.displayTransform(for: orientation, viewportSize: viewport)`.
   `placementRay` applies the inverse of this transform (`SurfacePlacement.swift:262`).
5. View points: multiply by `viewport.width` and `viewport.height`.

**Host-compilable inverse.** `placementRay(screenPoint:viewSize:frame:)` sits inside `#if canImport(RoomPlan)`
(`SurfacePlacement.swift:209-267`), which is false on macOS, and `FrameMetadata` lives in the ARKit file
`RoomFrameTap.swift`. S1 therefore extracts the viewport→image step into a pure function **outside** the `#if`:
`placementViewportToImage(_ point: CGPoint, viewSize: CGSize, display: CGAffineTransform, resolution: CGSize) -> (u: Float, v: Float)`.
`placementRay` calls it (same arithmetic, moved; no behaviour change), and the round-trip test uses it together with
`placementImageRay` (`:89`, already outside the guard). The test thus stays tied to the production marking path.

**Segment clipping.** For each edge `(A, B)` in camera space:
- if both points are behind `z = −zNear`, drop the edge;
- if one is behind, replace it with the point on the segment at `z = −zNear`;
- then project both ends.

Without clipping, a corner behind the camera makes lines jump across the screen when the user stands close.

Off-screen edges are kept; Core Animation clips them to the layer bounds. Drop an edge only if a projected end is
non-finite or lies more than 10 000 pt outside, to guard against huge paths.

**DEBUG cross-check:** once per scan, compare `roomLiveViewPoint` with `ARCamera.projectPoint(_:orientation:viewportSize:)`
for one box centre and `NSLog` the difference in points. The comparison is DEBUG-only, and the log is a pixel delta
only, never a position.

### 4.4 Overlay drawing (`RoomLiveBoxOverlay`)

- **View setup.**
  - `isUserInteractionEnabled = false`, `isOpaque = false`, `backgroundColor = .clear`.
  - Pinned to `captureView` with the four edge constraints the DEBUG overlay uses (`RoomCaptureHost.swift:151-153`).
  - Inserted above `captureView` and below the mark overlay, the picker and the buttons. Those are added later with
    `addSubview`, so `insertSubview(_, aboveSubview: captureView)` keeps them on top.
- **Tick.**
  - `CADisplayLink`, `preferredFrameRateRange = CAFrameRateRange(minimum: 15, maximum: 30, preferred: 30)`.
  - Per tick, on main:
    - call `RoomFrameTap.metadata(session:viewport:orientation:)` to get numbers only. Do not keep `currentFrame` or
      any `ARFrame` beyond this call;
    - `peek()` the detector mailbox;
    - update the tracker;
    - project and update the layers inside `CATransaction` with `setDisableActions(true)`.
- **Layers.**
  - One `CAShapeLayer` per visible track, pooled with no reallocation per tick, at most 30 + 20 + 40.
  - `strokeColor` white, `lineWidth` 1.5 pt, `lineCap .round`, `fillColor nil`.
  - `shadowColor` black, `shadowOpacity` 0.35, `shadowRadius` 1, `shadowOffset` zero, for contrast on bright walls.
  - Track opacity goes to `layer.opacity`.
  - Manual markers use 2 pt lines plus a filled centre dot (§4.6), so "I added this" reads differently from "the phone
    found this".
- **Chips.**
  - A `UILabel` in a rounded container (black at 60 % alpha, white text, 13 pt `UIFontMetrics(.caption1)`, maximum
    1.3×, one line, truncated at 18 characters).
  - Pooled, at most **6** visible at once.
  - Anchored at the projected top-centre of the box (for manual: the marker centre), offset 6 pt upward, and clamped
    into the bounds with an 8 pt margin.
- **Lifecycle.**
  - `start()` when the scan starts, right after `frameTap.start` (`RoomCaptureHost.swift:377-381`).
  - `stop()` in `finish()` for `.scanning` (next to the DEBUG `detectorOverlay?.stop()`, `:411-413`) and in
    `tearDown()` (`:732-734`). `stop()` invalidates the display link, removes the layers and calls
    `removeFromSuperview()`.

### 4.5 Chip selection (pure)

- **Candidates.** Visible tracks (opacity ≥ 0.5) whose projected box centre is on screen, whose distance from the
  camera is ≤ **4 m** and whose projected height is ≥ **24 pt**.
- **Order.**
  1. Manual marks first. The newest manual mark is pinned for 5 s, matching the undo window.
  2. Then detector boxes by distance from the screen centre.
  3. Then lane boxes.
- **Count and stickiness.** Keep at most 6. A track that had a chip keeps it while it stays a candidate, unless 2
  higher-priority candidates displace it. This prevents chips from swapping every tick.

### 4.6 Manual marks (S3, `RoomCaptureHost`)

- **The marker is a surface marker, not a box.** A mark has no size (§1.4), and a default size was wrong for the
  owner's folded curtain (`M9-00-plan.md`, "Size"). The marker:
  - a **0.24 m square outline** lying on the hit surface, centred on `mark.position`, with its plane normal
    `mark.hit.normal`. Floors and ceilings get a horizontal square, walls a vertical one;
  - a **0.15 m stem** along the normal from the centre;
  - the filled centre dot (§4.4);
  - the chip with `RoomMarkKey.name`.
  - These world points come from a pure `roomLiveMarkerEdges(position, normal)`.
- **Host wiring.** `updateMarkCount()` (`:218-221`) is already called after every mark and every undo. Extend it to:
  - `liveOverlay?.setManual(marks.map(roomLiveManualBox))`, using the `RoomMarkKey.name` lookup by key from
    `markKeys`;
  - `manualMailbox.offer(marks.map { DetectorManualPoint(key: $0.key, position: $0.position) })`.
- **Manual marks appear at once,** with no hysteresis and a fade-in of 0.15 s. **Undo removes the marker at once**
  (fade-out of 0.15 s, none with Reduce Motion).
- **Effect on detector boxes.** Through the manual mailbox, the live plan applies `manualProximity` (same family
  within 0.5 m, `RoomDetectorMath.swift:355`). A detector box at a manually marked item therefore disappears within
  about 1-2 s (the next plan, then the fast exit of §5.2), and the user sees one marker, not a marker plus a box. The final marks behave the same way.
- **When S3 ships without the detector.** Manual markers need only the overlay and the session: an account without
  the detector sees its own marks. When S3 ships before S1, the overlay runs with a nil detector source.

### 4.7 DEBUG 2D overlay (stays DEBUG-only)

- `RoomDetectorOverlay` stays `#if DEBUG`, unchanged in Release (it does not exist there).
- The owner tests a dev client (M9-2 Q-O6), so both overlays would otherwise show at once: yellow 2D rectangles over
  white 3D boxes. In DEBUG, when the live overlay has a detector source, `RoomDetectorOverlay` **keeps its status
  label** (frames, p95, count) but **stops drawing rectangles**.
  - Implementation: a `drawsBoxes: Bool` property set by the host. `update(...)` still updates the label;
    `draw(_:)` returns early when false.
  - The `deliver` path (`RoomDetector.swift:259`) is unchanged.
- Docs: amend `M9-1a-detector-production.md:211`. It should say that `RoomDetectorOverlay`, the per-frame 2D debug
  overlay, is off in Release, and that the live 3D world boxes of M9-6 are a separate Release feature for accounts
  where the detector runs.

## 5. Stability rules (numbers)

The tracker is pure and is advanced by two inputs:
- **plan generations**: a new detector-mailbox generation at most once per second;
- **display ticks**: up to 30 Hz.

### 5.1 Identity
1. Match a new plan box to an existing track of the same `kind` by **`id`** (`clusterId`; lane `item.id`; manual
   `RoomMark.id`).
2. If unmatched, match it to an unmatched track with the **same key** whose centre lies within
   `detectorClusterRadius(surface)` (ceiling 0.35, wall 0.4, floor 0.6 m; `RoomDetectorMath.swift:360`) of the
   track's target centre. Pick the nearest; it takes over the new id ("handover"). This covers a wall merge whose lead
   changed.
3. Otherwise create a new track in state `pending`.

### 5.2 Hysteresis (detector and lane; manual marks have none)
- **Appear.** `pending → visible` once the box has been in **2 consecutive generations**. A box needs n ≥ 3
  observations to be eligible at all, so this is about 1 s after first eligibility.
- **Disappear.** `visible → leaving` once the box has been missing from **3 consecutive generations**. The wording is
  "missing", because a plan runs only when something changed, so generations may be up to 5 s apart. Missing can mean
  `limit`, `keyLimit`, `duplicate`, `merged`, `manualProximity` or RoomPlan `inside`. Then a fade-out of 0.3 s, and
  the track is removed.
- **Manual takeover is immediate.** A track whose id is in `hiddenManualIds` leaves on the **first** such generation
  (fade 0.15 s): the user just marked that item, and its marker replaces the box.
- **RoomPlan takeover is faster.** A track whose box is missing **and** was counted under `hiddenRoomPlan` in
  **2 consecutive generations** leaves, because RoomPlan now draws its own box. The mailbox therefore carries the ids
  of the RoomPlan-hidden clusters as well: `hiddenRoomPlanIds: [String]`, capped at 60.
- **A pending box that misses one generation** resets to 0.
- **Global cap.** At most 30 detector and 20 lane tracks are visible. Beyond that, new tracks stay pending; plan
  ranking is the order.

### 5.3 Smoothing (per display tick)
- Target pose = the latest plan box. The display pose eases toward it with `α = 1 − exp(−dt / τ)`:
  - **τ = 0.25 s** for the centre and size;
  - for yaw, the same τ on the shortest angle difference.
- **Snap without easing** when the target centre jumps > **0.5 m**, the yaw changes > **45°** or the size changes
  > **50 %** (a merge or handover). On a snap, the opacity dips to 0.5 and recovers over 0.2 s, so the jump does not
  look like a glitch.
- With Reduce Motion, poses snap and there are no opacity animations (on and off only).

### 5.4 When nothing is drawn
- **Tracking is not `.normal`.** All tracks go to opacity 0 over 0.2 s. They come back when tracking is normal again,
  with no re-confirmation.
- **Distance.** A track with a centre more than **6 m** from the camera is not drawn (the `RoomVote.maxDistance`
  scale).
- **Thermal.**
  - `.serious`: the display link drops to 15 Hz and chips are hidden.
  - `.critical`: the overlay hides everything and pauses its display link until the state returns to `.serious` or
    better. RoomPlan itself may end with `deviceTooHot`.
- **Phase.** The overlay draws only while `phase == .scanning`. It is stopped at Done (§4.4).
- **Refused detector.** A refused or missing model publishes no plan and no detector boxes. Manual markers are
  unaffected.

## 6. Gating (Release)

| Box kind | Shown when |
|---|---|
| Detector (S1) and lane (S1b) | `detector != nil` (JS passed `ane`: DETECTOR + OBJECT_PHOTOS current, `ROOM_DETECTOR` account, model ready) **and** the detector published a plan. Same in Release and DEBUG. |
| Manual (S3) | Always in single-room scans with mark keys (`addButton` enabled, `RoomCaptureHost.swift:374`). Not detector-dependent. |

- The JS consent logic is not touched.
- A compile-time kill switch `RoomLiveBoxes.detectorEnabled` / `.manualEnabled` (static `let`, both true) allows a
  one-line revert without touching wiring.
- No remote flag: the owner asked for this on by default for detector accounts.
- **Privacy.**
  - The overlay reads the camera **pose** only: `FrameMetadata`, numbers. It never touches `capturedImage`, depth,
    the screen contents or a snapshot.
  - It stores nothing. The new stats are counts and milliseconds.
  - So CON-12 and the consent texts are unaffected. Boxes are drawn from data already processed under the existing
    consent.
  - A guard test (§8) enforces this.

## 7. Accessibility

- The overlay and every layer and chip are hidden from VoiceOver: `isAccessibilityElement = false`,
  `accessibilityElementsHidden = true` on the overlay. The chips are `UILabel`s inside it, so the whole subtree is
  hidden. This mirrors `RoomDetectorOverlay` (`RoomDetector.swift:513-514`).
- **No announcement per detector box.** Boxes come and go by the second, and an announcement each time would flood
  VoiceOver. The existing announcements stay the only ones:
  - `markAdded` "{name} eklendi ({surface})" for manual marks (`RoomCaptureHost.swift:298`, posted by `message`
    `:214-217`);
  - the status and processing texts.
- No new `layoutChanged` or `screenChanged` posts.
- Reduce Motion: §5.3 and §4.6.
- Dynamic Type: chip font via `UIFontMetrics`, capped at 1.3× so chips do not cover the scene.
- Contrast: white plus a dark shadow; no colour-only meaning. Manual markers differ in shape (square, dot, stem),
  not only in colour.

## 8. Performance budget and how to measure

- **Detector queue (live plan).**
  - Phone budget, at the realistic count of about **300 clusters** (a long single-room scan): p95 **≤ 4 ms** and max
    **≤ 15 ms** per plan, at most 1 plan per second (≤ 0.4 % of the queue).
  - Host gates (`-O`, new target `liveplanopt`). The Mac is faster than the phone, so the Mac gates are tighter:
    - 300 realistic clusters → p95 ≤ **1.5 ms**;
    - 3000 synthetic clusters (the `detectorFuse` cap; mixed keys, 20 walls, 10 % wall-mergeable), the worst case →
      p95 ≤ **8 ms**.
  - **If the gate fails,** pre-filter the plan input to clusters whose `reason(manual:, slots: 1)` is `eligible`,
    `observations` or `score`. Only those can be kept or join a merge (`detectorMergeWallBoxes`,
    `RoomDetectorMath.swift:423-428`). Before applying it, the implementer verifies `detectorMergeGroundClusters`
    (`:548-...`) has the same input rule, and adds a test that the filtered and unfiltered plans give the same
    eligible set.
- **Main thread (display tick).**
  - Budget p95 **≤ 1.0 ms** and max **≤ 4 ms** per tick with 50 tracks.
  - Host gate (`-O`, target `liveboxopt`): projection and clipping of 90 boxes plus the tracker update → p95
    ≤ 0.3 ms on the Mac.
- **Phone measurement (owner's test round; numbers come back in the raw scan).**
  - Host stats under the detector block, `json["liveDisplay"]`, attached in the `takeDetectorSnapshot` completion
    (`RoomCaptureHost.swift:476-492`).
    - The host reads `overlay.statsJSON` in `finish()` **before** `stop()` discards the overlay.
    - A manual-only scan (no detector) never reaches `takeDetectorSnapshot` and has no detector block, so it records no
      display stats. Accepted.
    - The detector block is local (`RoomScanStore`; JS only checks `'detector' in json`,
      `apps/mobile/src/capture/rawScans.ts:102`). Neither the API nor the mobile normaliser applies a strict schema to
      it (a grep for `thermalSeconds` outside Swift finds nothing), and `detectorBoundedJSON` already sheds
      over-budget members.
    - Fields:
    `{ ticks, tickMs: {p50,p95,max}, tracksMax, chipsMax, appeared, left: {plan, roomPlan, tracking}, snaps, handovers, thermalPausedSeconds }`.
  - Compare `stats.post`, `stats.inference` p95 and `thermalSeconds` with the last comparable single-room scan.
  - **Acceptance:**
    - `inference` p95 within +10 %;
    - no `TOO_HOT`;
    - `fair`+ seconds not more than +20 % for the same room and a similar duration.
  - An `os_signpost` interval `liveBoxTick` (Release, category `RoomLiveBoxes`) lets a later Instruments run attribute
    the main-thread cost. No positions are put in signposts or logs.

## 9. S2 (home scan), when M9-2 lands

- `HomeCaptureHost` shares one `ARSession` across rooms (`HomeCaptureHost.swift:110-111`). The same overlay attaches
  to its `captureView` and `arSession`.
- Detector source: the M9-2 per-room detector. Its mailbox is replaced at every room start and closed at room stop,
  and the tracker resets per room.
- Manual markers: M9-2's mark flow.
- Add the wall-occlusion test there. Hide a box when the segment from the camera to the box centre crosses a live
  wall of the current room that is closer than the box, using `placementWallHit`. Evaluate it at 5 Hz, not per tick.
- Sizing and review follow the M9-2 implementation. This spec adds no work to M9-2 beyond wiring.

## 10. Files to change (S1, S1b, S3)

| File | Change |
|---|---|
| `RoomLiveBoxMath.swift` (new) | §4.1 pure types and functions, `DetectorLiveBoxMailbox`, `DetectorManualMailbox`, the `RoomLiveBoxes` switches. |
| `RoomLiveBoxOverlay.swift` (new) | §4.4 view, display link, layer and chip pools, stats. |
| `RoomDetector.swift` | `liveBoxMailbox`/`manualMailbox` properties (set by the host before `start()`), `publishLiveBoxes` (§4.2), `lastLivePlanAt`, generation, `stats.liveBoxes`; close the mailboxes in `stop()`; reset the counters there too. DEBUG overlay: `drawsBoxes` (§4.7). |
| `SurfacePlacement.swift` | Extract `placementViewportToImage` outside `#if canImport(RoomPlan)`; `placementRay` calls it (no behaviour change). |
| `RoomCaptureHost.swift` | Create the overlay in `viewDidLoad` (all builds), set its detector source when `detector != nil` (`installDetector` `:113-131`), start it after `frameTap.start` (`:377-381`), feed it manual boxes and the manual mailbox in `updateMarkCount` (`:218-221`), stop it in `finish()` (`:411-413`) and `tearDown()` (`:732-734`), attach `liveDisplay` stats (`:476-492`), and set `detectorOverlay.drawsBoxes = false` in DEBUG. |
| `tests/RoomLiveBoxTests.swift` (new) | §11 unit tests. |
| `tests/LivePlanTests.swift` (new) or an extension of `RoomDetectorTests.swift` | Live plan → boxes, RoomPlan suppression, manual proximity, cost gate. |
| `tests/run-host-tests.sh` | Targets `livebox`, `liveboxopt`, `liveplan`, `liveplanopt` (crop source set + new file), added to the default list. |
| `tests/RoomLiveBoxGuardTests.py` (new) | §11 privacy guard. |
| `docs/tasks/mobile/M9-1a-detector-production.md` | Amend `:211` (§4.7). |

**No change** to `RoomCropGen.swift` (`clusterMailbox` semantics), `RoomCropRecorder.swift`, `capture.ts`,
`detectorConsent.ts`, i18n files, the API or `HomeCaptureHost.swift`.

## 11. Test plan

Host tests (Mac, no device): `apps/mobile/modules/capabilities/tests/run-host-tests.sh livebox liveboxopt liveplan liveplanopt`,
then the full default list to show nothing else regressed. Python guards: `python3 -m unittest discover -s apps/mobile/modules/capabilities/tests -p '*GuardTests.py'`.
These are not in CI (§1.7); the implementer pastes the output into the validation note.

**`RoomLiveBoxTests` (pure):**
1. **Round trip.** For 200 random camera poses (portrait and landscape display transforms, real iPhone intrinsics
   1920×1440), project a world point in front of the camera with `roomLiveViewPoint`. Map the resulting screen point
   back with `placementViewportToImage` and `placementImageRay`, the production marking path (§4.3). The ray passes
   within **1 mm per metre of distance** of the point.
2. **Clipping.**
   - An edge with both ends behind the camera is dropped.
   - An edge with one end behind is clipped at `z = −0.05`; its projected end is finite and on the correct side.
   - A box enclosing the camera gives finite segments only.
3. **Edges.** A box with yaw 30° has 12 edges, each of the box's own length; a manual marker gives its square, stem and
   centre in the plane of the normal for floor, wall and ceiling.
4. **Hysteresis.**
   - Appears after 2 generations, not 1.
   - A gap of 1 generation while pending resets it.
   - A visible track survives 2 missing generations and leaves after 3.
   - A RoomPlan-hidden track leaves after 2; a manual-hidden track leaves after 1.
   - A manual track appears at once and goes on undo.
5. **Identity.**
   - A changed `clusterId`, same key, within the radius → handover, no new track and no fade.
   - Different key → new track.
   - Beyond the radius → new track and the old one leaves by §5.2.
6. **Smoothing.**
   - With τ 0.25 s, after 0.25 s at 30 Hz the eased centre covers 63 % ± 3 % of a 0.3 m step.
   - A 0.6 m step snaps.
   - A yaw step of 350° → 10° eases through 0°, not through 180°.
   - Reduce Motion snaps.
7. **Chips.**
   - At most 6.
   - Manual first; the newest mark is pinned for 5 s.
   - None beyond 4 m or under 24 pt.
   - Stickiness (no swap on equal priority).
8. **Tracking and thermal.**
   - Non-normal tracking → opacity 0, restored without re-confirmation.
   - Critical → nothing drawn.

**`LivePlanTests`:**
1. The claim the live plan relies on (`RoomDetectorMath.swift:651-654`). `detectorMarkPlan(..., c4: nil)` and
   `detectorMarkPlan(..., c4: DetectorC4Context(enabled: false, ...))` (what `snapshot` passes,
   `RoomDetector.swift:396-397`) give identical `reasons` and identical eligible clusters (ids, positions, sizes).
   Use a fixture with merges, duplicates and limits, taken from `tests/c4-fixtures` or the detector tests' cluster
   builders. Numeric fixtures only, never images.
2. A floor cluster inside a live RoomPlan box is hidden and counted; at `edge` it is shown. A wall cluster or a flat
   key is never hidden by RoomPlan.
3. A manual point of the same family within 0.5 m hides the box (`manualProximity`) and lists its id in
   `hiddenManualIds`.
4. Two overlapping curtain fragments on one wall give one merged box.
5. Cap 30, in rank order.
6. `liveplanopt` cost gate (§8).

**`RoomLiveBoxGuardTests.py`:**
- `RoomLiveBoxMath.swift` and `RoomLiveBoxOverlay.swift` contain none of: `capturedImage`, `CVPixelBuffer`,
  `sceneDepth`, `smoothedSceneDepth`, `UIGraphicsImageRenderer`, `drawHierarchy`, `snapshotView`, `layer.render`,
  `JSONSerialization`, `FileManager`, `URLSession`.
- Any `NSLog` there sits inside `#if DEBUG`.
- `RoomDetectorOverlay` is still wrapped in `#if DEBUG`.
- The guard has a negative self-test, like `RoomProbeReleaseGuardTests.test_guard_detects_unguarded_references`.

**Build check:** `pnpm --filter @keyif/mobile exec tsc --noEmit` is unaffected (no TS change). The iOS compile of the
pod is checked by the implementer with a simulator or generic build if possible; device builds are the owner's.

**Phone test (owner; a Turkish test artifact item per the workflow):**
1. Single-room scan on a detector account. A curtain, a radiator and a floor lamp get white boxes with Turkish labels
   within about 2 s of being seen. Boxes stay put while walking, with no visible swimming at normal walking speed.
2. Point at a sofa: RoomPlan's box only, no second box.
3. "Eşya ekle" → Perde → tap. The marker and the "Perde" chip appear at once. "Geri al" removes it. A detector box at
   the same curtain disappears within about 1-2 s of marking (the next plan, then the manual fast exit).
4. The same scan on an account without the detector: manual markers only.
5. After Done, review shows the same objects as before this change (live boxes change nothing saved). Known
   divergence: items inside a RoomPlan box appear in review as low-tier suggestions without having had a live box
   (§12).
6. VoiceOver on: no announcement per box; "… eklendi" still announced.
7. Raw scan: `stats.liveBoxes` and `liveDisplay` are present, and the budgets of §8 hold.

## 12. Risks and known divergences

- **Live versus final.**
  - Live hides detector clusters inside a RoomPlan box (the owner asked for this). The snapshot keeps them as
    `tier: low` marks (`detectorFlagRoomPlanOverlaps`). Review can therefore show a few suggestions that never had a
    live box. This is accepted; listed in the phone test.
  - Rank-dependent rules (`limit` 60, `keyLimit` 6) can differ slightly between the last live plan and Done. The
    hysteresis hides the churn; the final set stays the snapshot's.
- **Lag versus RoomPlan's rendering.**
  - We poll `currentFrame` at display rate. RoomCaptureView may show a frame one vsync later or earlier, so boxes can
    trail slightly during fast pans.
  - A 1-frame offset at 60 Hz is acceptable. If the owner sees swimming, the fallback is to raise the link to 60 Hz
    (cost ×2, still within budget).
  - *Not verifiable without a phone.*
- **Viewport assumption.** The camera image is assumed to fill `captureView.bounds` (aspect-fill) with
  `displayTransform`. This is verified indirectly: marks land correctly and the DEBUG overlay aligns. It is checked
  directly in phone test 1.
- **World drift.** Cluster points are fixed world points. If ARKit relocalises or RoomPlan re-aligns, boxes can sit a
  few centimetres off, as RoomPlan's own boxes do. Not handled.
- **Through walls.** No occlusion in S1 (§3). Within a room this is rare. With a door open, a box in the next room can
  show through the wall within 6 m. Accepted for S1; fixed in S2.
- **Live plan cost on the inference queue** delays the next inference by the plan's cost. It is bounded by §8 and the
  pre-filter fallback.
- **Wall merges** can change a box's size abruptly when fragments join. This is handled by snap plus an opacity dip
  (§5.3).

## 13. Slice plan

| Slice | Content | Size | Depends on |
|---|---|---|---|
| **S1** | `RoomLiveBoxMath` (projection, clipping, tracker, chips), `RoomLiveBoxOverlay`, detector live plan and mailboxes (incl. the manual mailbox plumbing, fed empty until S3), host wiring, DEBUG overlay `drawsBoxes`, stats, guard test, docs amend. | M (~600-800 lines incl. tests) | — |
| **S3** | Manual markers: `roomLiveMarkerEdges`, `setManual`, `updateMarkCount` wiring, the manual mailbox fed, undo removal, chip pinning. | S (~200 lines incl. tests) | S1 overlay (can also go first: overlay with nil detector source) |
| **S1b** | Lane (table-top) boxes from `surfaceLane.selection()`, cap 20, label lookup. | S (~120 lines incl. tests) | S1 |
| **S2** | Home scan wiring plus the wall-occlusion test. | S on top of M9-2 | **Blocked: M9-2 Phase 1 not implemented** |

Recommended order for the phone round: **S1 → S3 → S1b**. Each slice gets its own code review, and S1 additionally
gets an iOS/accessibility review. S2 is scheduled with M9-2.

## 14. Open questions

None that block S1 or S3. Decisions taken here that the owner may want to override after the phone test:
- manual marks are drawn as a surface marker, not a default-size box (§4.6);
- items RoomPlan already boxes get no second box (§4.2);
- table-top lane items are boxed (S1b) even though they reach review as "Masa/raf üstü" rows rather than editor
  objects.
