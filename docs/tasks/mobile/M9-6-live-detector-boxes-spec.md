# M9-6: live 3D boxes for detector objects and manual marks during the scan

Status: **spec rev 2** (2026-11-15).
- Rev 1 was written by the architect. Rev 1.1 was a self-review.
- Rev 2 applies the independent architect review (`M9-6-architect-review.md`): one BLOCK, four HIGH and most MEDIUM
  findings. See §15 for the change list.
- No code is changed by this document.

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
- **Owner expectation:** *the box I see in the scan is the box I get in the editor.* Rev 2 treats this as a rule:
  - a detector box is drawn exactly for the clusters the Done snapshot would save at that moment, and that JS would
    keep;
  - the known residual differences are listed in §12.
- **Deadline.** It must ship before his next phone test round.
- **Approach in one paragraph.**
  - A new transparent, non-interactive overlay view sits exactly over `RoomCaptureView`. It is compiled in Release.
  - On each display tick (CADisplayLink, at most 30 Hz) it reads the camera of `arSession.currentFrame`. It projects
    the 12 edges of each world box with the exact inverse of the marking ray, clips them, and strokes thin white lines
    over a dark under-stroke, with a small label chip.
  - Detector boxes come from a **live mark plan**: `detectorMarkPlan`, the same function the end-of-scan snapshot
    uses.
    - It runs about once per second on the detector queue, with an adaptive back-off.
    - It publishes through a lock-protected mailbox.
    - It becomes affordable only after a prerequisite performance fix (S0, §4.0).
  - Manual marks come from the host's own `marks` array.
  - A pure, host-tested tracker supplies stability: hysteresis in plan generations, identity across wall merges, and
    smoothing.
  - Nothing new is stored, sent or logged, except numeric cost and alignment counters in the existing raw-scan detector
    block.

## 1. Verified facts (main 320969b5)

### 1.1 How the AR view is hosted
- `RoomCaptureHost` (single room) holds a `RoomCaptureView`.
  - `captureView` is declared at `RoomCaptureHost.swift:19`.
  - It is created at `:102` (Release) and at `:84-85` (DEBUG; DEBUG injects an `ARSession` only for probe setups).
  - It is constrained between the top controls and the status label (`:199-202`).
- `HomeCaptureHost` builds one `RoomCaptureView(frame:arSession:)` with an injected `ARSession` for the whole home
  (`HomeCaptureHost.swift:110-111,171`). Its header (`:9-15`) says "The ARSession delegate is never set".
- **Public API of `RoomCaptureView`** (RoomPlan): `init(frame:)`, `init(frame:arSession:)` (iOS 17), `captureSession`,
  `delegate`, `isModelEnabled`.
  - Its renderer and scene are **not public**.
  - Adding our own SceneKit or RealityKit content would mean walking private subviews. That is unsupported and could
    break on any iOS update.
- RoomPlan owns the `ARSession` delegate, so per-frame delegate callbacks are not available. Polling
  `session.currentFrame` is the existing pattern:
  - `RoomFrameTap.tick` (`RoomFrameTap.swift:141-189`) at 2 Hz (`init(rate: 2)`, `:80`);
  - `RoomFrameTap.metadata` (`:87-96`) copies the camera transform, intrinsics, image resolution, display transform and
    tracking state. It returns numbers only and never retains the frame.
- **The one screen↔world mapping confirmed on a phone** is the manual mark ray.
  - `mark(at:)` (`RoomCaptureHost.swift:270-306`) calls
    `placementRay(screenPoint:viewSize: captureView.bounds.size, frame:)`.
  - `placementRay` (`SurfacePlacement.swift:260-265`) goes viewport normalised → `displayTransform.inverted()` → image
    pixels → `placementImageRay` (`SurfacePlacement.swift:89-94`; pinhole, camera looks along −z, image v down).
  - The owner confirmed his marks landed in the right place (`M9-00-plan.md:324`, Live AR marker paragraph).
  - So `captureView.bounds` with `frame.displayTransform(for: interfaceOrientation, viewportSize: captureView.bounds.size)`
    is the correct viewport. The DEBUG 2D overlay uses the same transform (`RoomCaptureHost.swift:119-125`,
    `RoomDetector.swift:527-539`).
- The forward pinhole maths already exists: `roomCropProjectCorners` (`RoomCropSelection.swift:64-73`). It computes
  `u = cx + fx·x/−z` and `v = cy − fy·y/−z`, and returns nil for a corner behind the camera. The live boxes need
  **segment clipping** instead (§4.3).
- `app.config.ts` sets no `orientation`, so the scan screen can rotate.

### 1.2 Where the live 3D clusters are, coordinate space, threads
- The detector consumes tap samples on its own serial queue: `RoomDetector.queue`, label `com.keyif.room-detector`,
  QoS utility (`RoomDetector.swift:49`).
  - A sample is admitted only when the detector is not busy (`:192-202`).
  - `busy` is cleared only when the whole per-frame block ends (`:219`). So any work added to that block delays the
    next admitted frame by its own cost.
  - Effective rate: 2 Hz nominal, 1 Hz fair, 0 Hz serious or critical (`roomFrameRate`, `CaptureUtilities.swift:151-158`).
- Clustering: placed detections are ray-cast onto live RoomPlan walls and planes and fused with `detectorFuse`
  (`RoomDetector.swift:280-300`, `RoomDetectorMath.swift:835-851`). Cluster points are **ARSession world coordinates**.
- **Clusters are never removed during a scan.** `detectorFuse` only appends, capped at 3000 (`:845`). The array is
  cleared only in `stop()` (`RoomDetector.swift:492`).
- **Cluster position and size are computed on every access.** `DetectorCluster.position` and `.size` sort up to 30
  values per axis each time (`RoomDetectorMath.swift:312-318`). The mark plan reads them in O(n²) loops, in the ground
  merge (`:529-536`, `:517-527`) and in its O(k³) over-cap split (`:568-596`). Measured cost: §8.1.
- On every inferred frame with normal tracking and a live room, `publishClusterBoxes` (`RoomDetector.swift:312,371-388`)
  offers up to 60 boxes to `clusterMailbox` (`DetectorClusterMailbox`, `RoomCropGen.swift:304-311`).
  - **The crop recorder consumes this mailbox** (`RoomCaptureHost.swift:129`, `RoomCropRecorder.swift:79-81,113`). Its
    semantics must not change, because it drives which photos are taken (consent scope).
  - It does **not** apply the wall merge, the ground merge, `duplicate`, `opening`, `reflection`, `limit`, `keyLimit`
    or `manualProximity`. Those run only in `detectorMarkPlan` (`RoomDetectorMath.swift:655-771`), which today is
    called only by `snapshot(...)` at Done (`RoomDetector.swift:391-462`).
- With C4 disabled (`c4Enabled` defaults to false, `RoomDetector.swift:65-72`; the host never passes true), every
  acting branch of `detectorMarkPlan` is gated by `c4On` (`RoomDetectorMath.swift:659,711,722-724,758,764,766`).
  - So a live plan with `c4: nil` gives the same `reasons` and `clusters` as the snapshot's
    `DetectorC4Context(enabled: false)`.
  - It also skips the costly C4 verdicts.
- Wall and ground merges keep the lead's `clusterId` (`RoomDetectorMath.swift:483-489,606-616`). The lead is the
  best-ranked whole member, so **the visible id can change between plans** as ranks shift.
- **Surface (table-top) lane.**
  - `surfaceLane.process` runs on the same queue, only on frames with surface detections (`RoomDetector.swift:353-359`).
  - `surfaceLane.selection()` is cached until the lane changes (`RoomSurfaceLane.swift:343-348`).
  - Its rows (`DetectorSurfaceSuggestion`) carry `cls`, `key` and items. `DetectorSurfaceBox` carries `key` only
    (`:375-386`), and several classes can share a key.
  - Lane items become "Masa/raf üstü" review rows, never marks or editor objects.
- **The live RoomPlan objects** are already built per inferred frame on the detector queue: `RoomVoteScene(liveRoom).objects`
  (`RoomDetector.swift:314-326`).
  - This is `roomCropObjects(liveRoom)` (`RoomObjectVote.swift:12`), the same function the Done snapshot uses for
    `liveObjects` (`RoomCaptureHost.swift:473`).
  - `detectorRoomPlanOverlap(point, objects:)` (`RoomDetectorMath.swift:622-636`) classifies a point as `inside` (a
    5 cm grown box) or `edge` (within 15 cm).
  - At Done such eligible, non-wall, non-flat clusters are kept as tier `low` (`detectorFlagRoomPlanOverlaps`,
    `:887-895`).
- RoomPlan-class detections are never fused into clusters. They only vote labels (A1, `RoomDetector.swift:257-276`;
  `detectorFusesDetection`, `RoomDetectorMath.swift:897`). So RoomPlan's own categories never produce a detector box,
  and **a cluster inside a RoomPlan box is always a different object** (a plant against a cabinet, a lamp beside a
  sofa).

### 1.3 What JS does with detected marks (`apps/mobile/src/capture/normalizeCapture.ts`)
- **Low-tier marks become normal objects.** A tier-`low` detected mark becomes a `visible: true` DETECTOR object, and
  `tier`/`overlap` go to meta only (`:579-586`). Nothing in `apps/mobile/src` or `apps/web/src/editor` hides objects
  by `tier` or `overlap`.
- **Outside-room drop.** A detected FLOOR or CEILING box whose centre lies more than `DETECTED_OUTSIDE_MAX` (0.5 m,
  `:63`) outside the processed floor polygon is dropped (`:567-571`). This targets a lamp seen through a door.
- **Wall snapping.** A detected upright floor item within 0.3 m + depth/2 of a wall is snapped against it and faces the
  room (`:552-565`).

### 1.4 Performance and thermal handling that exists
- Thermal state is tracked on the detector queue (`RoomDetector.swift:135-148,183-186`).
  - The depth shadow and the surface lane skip work at serious or critical (`:330,355`).
  - The tap rate drops to 1 Hz at fair and to 0 at serious (`CaptureUtilities.swift:151-158`).
- The per-frame cost is logged as `preprocess`, `inference` and `post` percentiles, plus `framesSeen`, `inferred`,
  `skippedBusy` and `thermalSeconds` (`RoomDetector.swift:423-429`).
- Existing optimised-build cost gates in host tests: `depthopt` and `laneopt` (`tests/run-host-tests.sh:3-4`).
- The Done snapshot must answer within 3 s, or the session stops first and later marks are dropped
  (`RoomCaptureHost.swift:487-501`).

### 1.5 Manual marks
- Manual marking is **native only**:
  - `showMarkPicker` → `RoomMarkPicker` → `enterMarkMode` → `markTap`/`markCentre` → `mark(at:)`
    (`RoomCaptureHost.swift:222-306`);
  - up to 40 marks (`:225,272`).
- A mark is a point, not a box: `RoomMark { id, key, hit: SurfaceHit (kind, surfaceId, worldPoint, normal), position, ... }`
  (`SurfacePlacement.swift:301-347`). It has no size; `size` is detected-only.
- Undo: `undoMark` pops the **last** mark while the undo button is visible. The button is visible for 5 s after a mark
  (`RoomCaptureHost.swift:300-310`). No other removal exists during the scan.
- Marks feed the colour sampler via `updateMarkCount` (`:218-221`).
  - Only at Done do they become `detectorManualPoints` (`:414`).
  - The snapshot uses those points for `manualProximity` and for the reserved slots (`RoomDetectorMath.swift:355,672`).
- **Home capture has neither a detector nor manual marks today.** `HomeCaptureHost.swift` contains no `RoomDetector`,
  no `RoomFrameTap` and no mark UI. `M9-2-home-capture-detector-spec.md` (rev 3.1) plans them, but it is not
  implemented.

### 1.6 Labels
- Detector class names come from JS. `detectorClassesJSON(locale)` (`apps/mobile/src/capture/detectorClasses.ts:184-192`)
  sends `name: captureKeyLabel(key, locale)` per class. It is decoded into `RoomDetectorClass.name`
  (`RoomDetectorMath.swift:17-45`).
- Manual mark names come from `markKeysJSON(locale)` → `RoomMarkKey.name` (`SurfacePlacement.swift:266`).
- Both are already Turkish for a `tr` UI. **No new user-facing string is needed.**

### 1.7 Gating
- JS decides whether the detector runs (`apps/mobile/src/capture/capture.ts:53-70`).
  - Mode `ane` is passed only when OBJECT_PHOTOS is current and `detectorReadiness() !== 'off'`.
  - In `__DEV__` the switch can force a mode only if consented or if the account is unflagged.
- Native installs the detector only for `mode != .off` (`RoomCaptureHost.swift:113-114`). A missing or refused model
  sets `refused` and admits no frames (`RoomDetector.swift:187-202`).
- The DEBUG 2D overlay `RoomDetectorOverlay` is `#if DEBUG` (`RoomDetector.swift:500-551`). It is installed in
  `viewDidLoad` (`RoomCaptureHost.swift:146-155`) and fed by `deliver` (`:118-126`).

### 1.8 Tests
- Swift host tests are compiled with `xcrun swiftc` on the Mac, with no simulator: `tests/run-host-tests.sh`, which
  takes per-target source lists.
- Python guard tests check DEBUG-only wrapping (`tests/*ReleaseGuardTests.py`).
- **CI (`.github/workflows/ci.yml`) runs none of them.** They run locally only.
- `tests/RoomC4Tests.swift:206` assigns `DetectorCluster.points` directly. A median cache must therefore stay correct on
  direct assignment (§4.0).

## 2. Scope

- **In scope:**
  - **S0, plan performance (prerequisite).** Cached cluster medians and measured cost gates (§4.0). This also lowers
    today's per-frame `post` cost and the Done snapshot's cost.
  - **S1, detector boxes, single-room scan.** Each detector cluster that the Done snapshot would save at this moment
    (live plan `eligible` and not dropped by the JS outside-room rule) is drawn while the detector runs, as a
    world-anchored 3D outline box with its class label.
    - Clusters inside or touching a live RoomPlan box are drawn **dashed** (they are saved as tier `low`).
  - **S1-lane, surface-lane boxes, single-room scan.** The table-top items of the lane selection, drawn as a smaller
    **dotted** box. They are not editor objects (§O2).
  - **S3, manual marks, single-room scan.** Every manual mark is drawn as a surface marker with its label from the
    moment it is placed. Undo removes it.
  - Numeric cost, stability and alignment counters, added to the existing raw-scan detector block.
- **S2, home scan: blocked.**
  - There is nothing to box in home capture until M9-2 Phase 1 brings the detector and marks there (§1.5).
  - The overlay is written host-agnostic (§4.1), so M9-2 only wires it. See §9.
- **Owner-facing consequence.** The next phone round shows live boxes **only in single-room scans** ("Oda tara").

## 3. Non-goals

- **Nothing saved changes.** Marks, sizes, tiers, the raw-scan detector rows, crops and the review flow stay as they
  are. Live boxes are a view of state that is computed anyway.
  - S0 changes when the medians are computed, not their values.
  - An equivalence test proves this (§11).
- No change to `clusterMailbox` semantics (crop recorder) and none to consent, flags or `capture.ts` gating.
- No "Bu ne?" prompt and no tap on a box. The overlay takes no touches. That is M9-1a+ (b), a later spec.
- No default-size box for manual marks and no detector-hinted size for a manual mark (M9-1a+ (a) size work).
- No occlusion test for wall items. Boxes are drawn through a wall. Floor and ceiling items outside the room are hidden
  by the outside-room rule (§4.2). A wall-occlusion test is added with S2.
- No SceneKit/RealityKit injection into `RoomCaptureView` and no ARSession delegate.
- No new third-party dependency (UIKit, QuartzCore, ARKit, os only) and no JS/TS or i18n change.

## 4. Design

### 4.0 S0: cached cluster medians (`RoomDetectorMath.swift`)

- **Change in `DetectorCluster`.**
  - Add two private stored values, `medianPosition: SIMD3<Float>` and `medianSize: SIMD2<Float>`.
  - Recompute them in `didSet` of `points` and of `sizes` with the existing `median` function (same arithmetic, same
    order).
  - `position` becomes `positionOverride ?? medianPosition`.
  - `size` becomes `sizeOverride ?? medianSize`.
  - The empty-array result stays 0, as today.
- **Why `didSet`, not `add()`.** Tests and any future code that assigns `points` or `sizes` directly
  (`tests/RoomC4Tests.swift:206`) must see fresh values.
  - `add()` appends and may `removeFirst()`. Each mutation triggers `didSet`. That is at most 4 recomputations of
    ≤ 30 values per added point, which is cheaper than today's recomputation on every read.
  - Implementation note: Swift calls `didSet` for in-place mutations such as `append` and `removeFirst`. Verify this
    with the equivalence test, not by assumption.
- **No other behaviour change.** `DetectorCluster` stays a value type; its memberwise use in tests still compiles. If it
  does not, add a matching `init` rather than changing call sites.
- **Equivalence test** (`RoomDetectorTests` or a new `RoomPlanPerfTests`):
  1. For 500 random `add` sequences (1-60 adds, so the 30-point `removeFirst` path is covered), cached
     `position`/`size` equal the median recomputed from `points`/`sizes`, bit for bit.
  2. After a direct `points =` assignment they are also equal.
  3. With `positionOverride`/`sizeOverride` set, the override wins.
- **Regression proof.** The existing `detector`, `c4` (including `c4-golden`), `crop`, `lane` and `scanstore` targets
  pass unchanged.
- **Cost gate** (new target `planopt`, `-O`): §8.1.

### 4.1 Components (new files)

- **`RoomLiveBoxMath.swift`** (pure; imports only Foundation, CoreGraphics and simd; host-testable).
  - `enum RoomLiveBoxKind { case detector, lane, manual }` and `enum RoomLiveBoxStyle { case solid, dashed, dotted }`.
  - `struct RoomLiveBox { id: String; kind: RoomLiveBoxKind; style: RoomLiveBoxStyle; key: String; label: String; center: SIMD3<Float>; size: SIMD3<Float>; yaw: Float; anchor: String; normal: SIMD3<Float>? }`.
    - Detector: `style` is `.dashed` when the snapshot would flag the cluster as tier `low` (§4.2), else `.solid`.
    - Lane: `.dotted`.
    - Manual: `.solid`, `size` is the marker extent (§4.6), `anchor` is the surface kind (`WALL`/`FLOOR`/`CEILING`),
      and `normal` is `mark.hit.normal`.
  - `struct RoomLiveBoxCamera { transform; inverse; intrinsics: simd_float3x3; imageResolution: SIMD2<Float>; display: CGAffineTransform; viewport: CGSize }`.
    It is built from `FrameMetadata` (`RoomFrameTap.swift:47-53`, an ARKit file) **in the overlay file**, so the maths
    file stays host-compilable.
  - `roomLiveBoxEdges(_ box) -> [(SIMD3<Float>, SIMD3<Float>)]`: the 12 world edges.
  - `roomLiveMarkerEdges(position:, normal:, anchor:) -> [(SIMD3<Float>, SIMD3<Float>)]`: §4.6.
  - `roomLiveBoxProject(_ edges, camera) -> [(CGPoint, CGPoint)]`: near clip, project, 2D clip (§4.3).
  - `roomLiveViewPoint(_ world, camera) -> CGPoint?`: the inverse of `placementRay`. Used for the chip anchor and the
    round-trip test.
  - `struct RoomLiveBoxTracker` (value type): §5. **No UIKit, `ProcessInfo` or `UIAccessibility` access.** Every
    environment value is an input.
  - `roomLiveChipSelection(...)`: which tracks get a label chip (§4.5).
  - `detectorLiveBoxes(plan:, walls:, room:, objects:, classes:, ceilingHeight:) -> RoomLiveBoxPlanOutput`: the
    live-plan → boxes conversion (§4.2).
  - `laneLiveBoxes(selection:, classes:, camera:) -> [RoomLiveBox]`: the lane conversion (§4.2, S1-lane).
  - `final class DetectorLiveBoxMailbox: @unchecked Sendable` (NSLock):
    - `offer(_ output: RoomLiveBoxPlanOutput)`, which assigns the next generation inside the lock;
    - `peek() -> (generation: Int, output: RoomLiveBoxPlanOutput)?`;
    - `close()`. After close, `offer` is ignored and `peek` returns nil (the `DetectorClusterMailbox` pattern,
      `RoomCropGen.swift:304-311`).
  - `final class DetectorManualMailbox: @unchecked Sendable` (NSLock): `offer([DetectorManualPoint])`,
    `peek() -> [DetectorManualPoint]`, `close()`.
  - `enum RoomLiveBoxes { static let detectorEnabled = true; static let manualEnabled = true }`: the compile-time
    switches.
  - `struct RoomLiveBoxPlanOutput { boxes: [RoomLiveBox]; laneBoxes: [RoomLiveBox]; hiddenManualIds: [String]; hiddenOutside: Int }`.
- **`RoomLiveBoxOverlay.swift`** (`@MainActor final class RoomLiveBoxOverlay: UIView`, Release).
  - Interface:
    - `init(session: ARSession, orientation: @escaping () -> UIInterfaceOrientation)`;
    - `setDetectorSource(DetectorLiveBoxMailbox?)`, `setManual([RoomLiveBox])`;
    - `start()`, `stop()`;
    - `setTransitioning(Bool)` (§4.4);
    - `statsJSON: [String: Any]`.
  - The overlay is pinned to `captureView`, and its own `bounds` is the viewport.
  - It has no knowledge of `RoomCaptureHost`, so `HomeCaptureHost` can reuse it in S2.

### 4.2 Detector side (S1): the live plan (`RoomDetector.swift`)

**Mailboxes.**
- `RoomDetector` owns `let liveBoxMailbox = DetectorLiveBoxMailbox()` and `let manualMailbox = DetectorManualMailbox()`,
  created in `init` like `clusterMailbox` (`:115`). They are never assigned from outside.
- The host opts in by calling `setLiveBoxesWanted(true)` before `start()`. This sets a lock-protected flag; the queue
  reads it under `lock`.
- A detector without a viewer pays nothing.

**Call site.** Call a new `publishLiveBoxes(snapshot:, liveRoom:, scene:, t:)` in `roomFrameTap(didSample:)`:
- **after the surface-lane block** (`:353-359`), so the lane selection is current, and before `postMs` is taken
  (`:360`);
- when **all** of these hold:
  - live boxes are wanted;
  - `snapshot != nil` and `liveScene != nil` (normal tracking and a live room);
  - `t − lastLivePlanAt ≥ livePlanInterval`.

**Cadence.**
- `livePlanInterval = min(5.0, max(0.9, 0.025 × lastPlanMs))` seconds, which keeps the plan at ≤ 4 % of the queue (more only at the 5 s cap, for plans of 200 ms or longer):
  - 0.9 s and not 1.0 s, so a 1 Hz tap with timer tolerance does not skip every other frame;
  - for example, a 40 ms plan → 1.0 s, a 100 ms plan → 2.5 s, a 200 ms or slower plan → 5 s.
- The plan also runs when nothing changed, because manual points and live walls/openings change without a fuse.
- **§5 counts in generations, not seconds.**

**`publishLiveBoxes` steps:**
1. `manual = manualMailbox.peek()`.
2. `liveWalls = snapshot.walls`, `liveOpenings = placementOpenings(liveRoom)` (`RoomDetector.swift:29-36`), and
   `plan = detectorMarkPlan(clusters, manual: manual, liveWalls:, liveOpenings:, keyLimits: keyLimits, c4: nil)`.
   This is the same call as the snapshot's (`:397`) with C4 off (§1.2).
3. `detectorLiveBoxes(plan:, walls: liveWalls, room: snapshot, objects: scene.objects, classes:, ceilingHeight:)`, for
   each index in `detectorRankOrder(plan.clusters)`:
   - **`reasons[i] == "manualProximity"`.** Append the cluster id to `hiddenManualIds` (cap 60) and continue.
   - **`reasons[i] != "eligible"`.** Continue.
   - **Outside-room rule (mirrors JS).** For a FLOOR or CEILING cluster, build the box first (below). Skip it when:
     - `room.polygonSource == "floor"`;
     - the box centre is not inside `room.edges`;
     - its distance to the nearest edge segment is > 0.5 m (`DETECTED_OUTSIDE_MAX`).
     Count each skipped box in `hiddenOutside`. With a wall-derived polygon, no rule applies. Name the constant
     `detectorLiveOutsideMax = 0.5` and cite `normalizeCapture.ts:63` in its comment.
   - **Wall normal.** For a wall cluster, resolve it with `detectorSurfaceHit(... liveWalls:)`, as in
     `publishClusterBoxes`. The plan has already made unresolvable walls `unplaceable`, so a nil here is only a
     defensive skip.
   - **Box.** Build it with `detectorClusterBox(...)`, using `ceilingHeight` as now. A nil box (structure or openings
     keys, non-finite values) is skipped.
     - The label is `plan.clusters[i].entry.name`.
     - The id is `clusterId`.
   - **Style.** It mirrors `detectorFlagRoomPlanOverlaps` (`RoomDetectorMath.swift:887-895`) exactly: `.dashed` when
     all of these hold, else `.solid`:
     - `surface != "wall"`;
     - the key is not in `detectorFlatKeys`;
     - `detectorRoomPlanOverlap(plan.clusters[i].position, objects:)` is non-nil (`inside` **or** `edge`).
   - **No count cap.** The plan's own `limit` (`detectorMarkLimit` minus manual marks) and `keyLimit` already bound
     the eligible set to ≤ 60, which is what is saved.
4. **S1-lane.** Unless thermal is serious or critical, `laneLiveBoxes(selection: surfaceLane.selection(), classes:, camera:)`:
   - for each `row` in `selection.suggestions` and each `item` in `row.items`, use
     `detectorSurfaceBox(clusterId: item.id, key: row.key, centre: item.centre, size: item.size, ...)`;
   - the label is `classes[row.cls]?.name ?? row.key` (by `cls`, never by key);
   - style `.dotted`;
   - nearest 20 to the camera at plan time.
5. `liveBoxMailbox.offer(output)`.
6. Record the plan's own wall time in `livePlanMs` (it is also inside `post`). Update `lastPlanMs` and `lastLivePlanAt`.

**Thermal.** At serious or critical no frames arrive (rate 0), so no plan runs. The last published boxes stay valid and
world-anchored; §5.4 decides what the overlay does.

**Stop.** `stop()` closes both new mailboxes, like `clusterMailbox.close()` (`:487-488`). In its queue block it resets
`lastLivePlanAt`, `lastPlanMs`, `livePlanMs` and the counters.

**Stats.** New stats under `stats.liveBoxes`, numbers only:
`{ plans, planMs: {p50,p95,max}, intervalMax, clustersMax, boxesMax, dashedMax, laneBoxesMax, hiddenManualMax, hiddenOutsideMax }`.

### 4.3 Projection (pure; the exact inverse of `placementRay`)

For a world point `P` and the camera `C`:
1. Camera space: `p = C.inverse · (P, 1)`. A point is in front only when `p.z < −zNear`, with **`zNear = 0.05 m`**.
2. Image pixels: `u = cx + fx · p.x / −p.z`, `v = cy − fy · p.y / −p.z` (as `roomCropProjectCorners`).
3. Normalised image: `(u / imageResolution.w, v / imageResolution.h)`.
4. Viewport normalised: `applying(C.display)`, where
   `display = frame.displayTransform(for: orientation, viewportSize: viewport)`. `placementRay` applies the inverse of
   this transform (`SurfacePlacement.swift:262`).
5. View points: multiply by `viewport.width` and `viewport.height`.

**Host-compilable inverse.**
- `placementRay(screenPoint:viewSize:frame:)` sits inside `#if canImport(RoomPlan)` (`SurfacePlacement.swift:209-267`),
  which is false on macOS. `FrameMetadata` lives in the ARKit file `RoomFrameTap.swift`.
- S1-core therefore extracts the viewport→image step into a pure function **outside** the `#if`:
  `placementViewportToImage(_ point: CGPoint, viewSize: CGSize, display: CGAffineTransform, resolution: CGSize) -> (u: Float, v: Float)`.
- `placementRay` calls it. The arithmetic is the same, moved, with no behaviour change.
- The round-trip test uses it together with `placementImageRay` (`:89`, already outside the guard).

**Clipping, per edge `(A, B)`:**
1. In camera space:
   - if both ends are behind `z = −zNear`, drop the edge;
   - if one end is behind, replace it with the point on the segment at `z = −zNear`.
2. Project both ends (steps 2-5).
3. In 2D, clip the segment (Liang-Barsky) against the viewport rectangle grown by one viewport width and height on
   each side.
   - A pinhole projection keeps lines straight, so this is exact.
   - It keeps path coordinates bounded (a near-plane end can otherwise land at ±30 000 pt).
4. Drop the edge only when an end is non-finite or the segment lies entirely outside the grown rectangle.

Without step 1, a corner behind the camera makes lines jump across the screen. Without step 3, boxes vanish when the
user stands close to them.

**Alignment check, all builds (numbers only).**
- Once per second, on the tick, take the nearest visible box centre.
- Compare `roomLiveViewPoint` with `ARCamera.projectPoint(_:orientation:viewportSize:)` from the same `currentFrame`
  (read inside the same `autoreleasepool`).
- Record the pixel delta in the `alignPt` p95 and max of `liveDisplay`.
- No position is logged. In DEBUG, also `NSLog` the first delta.
- This is the phone-side proof of the display-transform assumption that the host cannot test (§11).

### 4.4 Overlay drawing (`RoomLiveBoxOverlay`)

**View setup.**
- `isUserInteractionEnabled = false`, `isOpaque = false`, `backgroundColor = .clear`.
- Pinned to `captureView` with the four edge constraints the DEBUG overlay uses (`RoomCaptureHost.swift:151-153`).
- Inserted with `view.insertSubview(_, aboveSubview: captureView)` in `viewDidLoad`, after the DEBUG overlay block
  (`:146-155`) and before the buttons, mark overlay and picker are added. Those are added later with `addSubview`,
  so they stay on top.

**Tick.**
- `CADisplayLink` through a **weak proxy target** (the link retains its target), added to `RunLoop.main` in `.common`
  mode. `preferredFrameRateRange = CAFrameRateRange(minimum: 15, maximum: 30, preferred: 30)`.
- Per tick, on main:
  - inside `autoreleasepool { }`, call `RoomFrameTap.metadata(session:viewport: bounds.size, orientation:)` to get
    numbers only. Do not keep `currentFrame` or any `ARFrame` beyond this block;
  - `peek()` the detector mailbox. When the generation is new, feed it to the tracker with `now = CACurrentMediaTime()`;
  - advance the tracker with `(now, trackingNormal, reduceMotion, thermal)`;
  - project and update the layers inside `CATransaction` with `setDisableActions(true)`.
- **Time base.** The tracker sees only main-thread `CACurrentMediaTime()`, never the plan's `ARFrame.timestamp`.
- **Environment inputs.** `reduceMotion` is `UIAccessibility.isReduceMotionEnabled`, read on each tick.
  `thermal = RoomFrameTap.thermal` (`RoomFrameTap.swift:98-106`), read on each tick.
- **Idle pause.** When there is no detector source and no manual box, pause the link (`isPaused = true`).
  `setManual` and `setDetectorSource` resume it.
- **Rotation.** The host calls `setTransitioning(true)` in `viewWillTransition(to:with:)` and `false` in the
  coordinator's completion. While transitioning, nothing is drawn.

**Layers.**
- One container `CALayer` per visible track, pooled with no reallocation per tick: at most 60 detector, 20 lane and
  40 manual (120).
- Each container holds two `CAShapeLayer`s that share one path:
  - **under-stroke:** black at 35 % alpha, `lineWidth` 3 pt;
  - **stroke:** white, `lineWidth` 1.5 pt (2 pt with Increase Contrast, `UIAccessibility.isDarkerSystemColorsEnabled`);
  - `lineCap .round`, `fillColor nil`.
- **No layer shadows.** A shadow without `shadowPath` is rendered offscreen per layer per frame (review H4).
- Style:
  - `.dashed`: `lineDashPattern [6, 4]`;
  - `.dotted`: `[1.5, 3.5]` with round caps.
- Track opacity goes to the container's `opacity`.
- Manual markers use 2 pt lines plus a filled centre dot (§4.6), so "I added this" reads differently from "the phone
  found this".

**Chips.**
- A `UILabel` in a rounded container: black at 60 % alpha (opaque black with Reduce Transparency), white text, 13 pt
  `UIFontMetrics(.caption1)` capped at 1.3×, one line, truncated at 18 characters.
- Pooled, at most **6** visible at once.
- Anchored at the projected top-centre of the box (for manual: the marker centre), offset 6 pt upward, and clamped into
  the bounds with an 8 pt margin.
- **Hidden when the anchor does not project** (it is behind the near plane).

**Lifecycle.**
- `start()` runs when the scan starts, right after `frameTap.start` (`RoomCaptureHost.swift:377-381`).
- `stop()` runs:
  - in `finish()` for `.scanning`, next to the DEBUG `detectorOverlay?.stop()` (`:411-413`), after the host has read
    `statsJSON`;
  - and in `tearDown()` (`:732-734`).
- `stop()` invalidates the display link, empties the pools and calls `removeFromSuperview()`. It is idempotent.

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

- **The marker is a surface marker, not a box.** A mark has no size (§1.5), and a default size was wrong for the
  owner's folded curtain (`M9-00-plan.md`, "Size").
- **`roomLiveMarkerEdges(position, normal, anchor)`** returns these world points:
  - **The plane basis.**
    - A wall uses `t1 = (n.z, 0, −n.x)` normalised and `t2 = (0, 1, 0)`.
    - A floor or ceiling uses `t1 = (1, 0, 0)` and `t2 = (0, 0, 1)`.
    - A non-finite or near-zero normal falls back to the anchor's default normal: wall → no marker (skip), floor
      `(0,1,0)`, ceiling `(0,−1,0)`.
  - **A 0.24 m square outline** centred on `mark.position`, spanned by `t1` and `t2`.
  - **A 0.15 m stem** along the normal from the centre.
- **Drawing.** Add the filled centre dot (§4.4) and the chip with `RoomMarkKey.name`.
- **Host wiring.** `updateMarkCount()` (`:218-221`) is already called after every mark and every undo. Extend it to:
  - `liveOverlay?.setManual(marks.map(roomLiveManualBox))`, using the `RoomMarkKey.name` lookup by key from `markKeys`;
  - `detector?.manualMailbox.offer(marks.map { DetectorManualPoint(key: $0.key, position: $0.position) })`. This line
    ships in S1-view, not S3 (see = get).
- **Appear and undo.**
  - Manual marks appear at once, with no hysteresis and a fade-in of 0.15 s.
  - Undo removes the marker at once, with a fade-out of 0.15 s (none with Reduce Motion).
- **Effect on detector boxes.** Through the manual mailbox, the live plan applies `manualProximity` (same family within
  0.5 m, `RoomDetectorMath.swift:355`).
  - A detector box at a manually marked item therefore disappears at the next plan (about 1 s; §5.2 fast exit), and
    the user sees one marker, not a marker plus a box.
  - The final marks behave the same way.
- **When S3 ships without the detector.** Manual markers need only the overlay and the session, so an account without
  the detector sees its own marks. The overlay then runs with a nil detector source.

### 4.7 DEBUG 2D overlay (stays DEBUG-only)

- `RoomDetectorOverlay` stays `#if DEBUG`, unchanged in Release (it does not exist there).
- The owner tests a dev client (M9-2 Q-O6), so both overlays would otherwise show at once: yellow 2D rectangles over
  white 3D boxes.
  - In DEBUG, when the live overlay has a detector source, `RoomDetectorOverlay` **keeps its status label** (frames,
    p95, count) but **stops drawing rectangles**.
  - Implementation: a `drawsBoxes: Bool` property set by the host. `update(...)` still updates the label; `draw(_:)`
    returns early when it is false.
  - The `deliver` path (`RoomDetector.swift:259`) is unchanged.
- Docs: amend `M9-1a-detector-production.md:211`. It should say that `RoomDetectorOverlay`, the per-frame 2D debug
  overlay, is off in Release, and that the live 3D world boxes of M9-6 are a separate Release feature for accounts
  where the detector runs.

## 5. Stability rules (numbers)

The tracker is pure and advanced by two inputs:
- **`apply(generation:, output:, now:)`**: a new mailbox generation, normally every 0.9-1.1 s, at most every 5 s
  (§4.2 cadence);
- **`tick(now:, trackingNormal:, reduceMotion:, thermal:) -> [RoomLiveTrackView]`**: up to 30 Hz. Each view carries the
  id, kind, style, label, display pose and opacity.

### 5.1 Identity
1. Match a new plan box to an existing track of the same `kind` by **`id`** (`clusterId`; lane `item.id`; manual
   `RoomMark.id`).
2. If unmatched, match it to an unmatched track with the **same key** whose centre lies within
   `detectorClusterRadius(surface)` of the track's target centre (ceiling 0.35, wall 0.4, floor 0.6 m;
   `RoomDetectorMath.swift:360`).
   - Pick the nearest. It takes over the new id ("handover").
   - This covers a wall or ground merge whose lead changed.
3. Otherwise create a new track in state `pending`.

### 5.2 Hysteresis (detector and lane; manual marks have none)
- **Appear.** `pending → visible` once the box has been in **2 consecutive generations** (about 1-2 s).
- **Disappear.** `visible → leaving` once the box has been missing from **3 consecutive generations**, then a fade-out
  of 0.3 s, and the track is removed.
  - Missing can mean `limit`, `keyLimit`, `duplicate`, `merged`, `tiny`, a lost wall, or the outside-room rule.
  - Generations come at the §4.2 cadence (0.9-5 s apart), so 3 generations last 3-15 s.
- **Manual takeover is immediate.** A track whose id is in `hiddenManualIds` leaves on the **first** such generation,
  with a fade of 0.15 s: the user just marked that item, and its marker replaces the box.
- **A pending box that misses one generation** resets to 0.
- **Style change** (solid ↔ dashed) applies at once, with no hysteresis.
- **No global count cap** beyond the plan's own (§4.2). Drawing is limited by §5.4.

### 5.3 Smoothing (per display tick)
- The target pose is the latest plan box. The display pose eases toward it with `α = 1 − exp(−dt / τ)`:
  - **τ = 0.25 s** for the centre and size;
  - for yaw, the same τ on the shortest angle difference.
- **Snap without easing** when the target centre jumps > **0.5 m**, the yaw changes > **45°** or the size changes
  > **50 %** (a merge or handover). On a snap, the opacity dips to 0.5 and recovers over 0.2 s, so the jump does not
  look like a glitch.
- With `reduceMotion`, poses snap and there are no opacity animations (on and off only).

### 5.4 When nothing is drawn
- **Tracking is not `.normal`.** All tracks go to opacity 0 over 0.2 s. They come back when tracking is normal again,
  with no re-confirmation.
- **Distance.** A track whose centre is more than **6 m** from the camera is not drawn (the `RoomVote.maxDistance`
  scale).
- **Thermal.**
  - `.serious`: the display link drops to 15 Hz and chips are hidden.
  - `.critical`: the overlay hides everything and lowers the link to 1 Hz, which only polls the thermal state, until
    the state returns to `.serious` or better. RoomPlan itself may end with `deviceTooHot`.
- **Phase.** The overlay draws only while `phase == .scanning`. It is stopped at Done (§4.4).
- **Transition.** Nothing is drawn while rotating (§4.4).
- **Refused detector.** A refused or missing model publishes no plan and no detector boxes. Manual markers are
  unaffected.

## 6. Gating (Release)

| Box kind | Shown when |
|---|---|
| Detector (S1) and lane (S1-lane) | `detector != nil` (JS passed `ane`: DETECTOR + OBJECT_PHOTOS current, `ROOM_DETECTOR` account, model ready) **and** the detector published a plan. Same in Release and DEBUG. |
| Manual (S3) | Always in single-room scans with mark keys (`addButton` enabled, `RoomCaptureHost.swift:374`). Not detector-dependent. |

- The JS consent logic is not touched.
- `RoomLiveBoxes.detectorEnabled` and `.manualEnabled` (§4.1) allow a one-line revert without touching the wiring.
- There is no remote flag: the owner asked for this on by default for detector accounts.
- **Privacy.**
  - The overlay reads the camera **pose** only: `FrameMetadata` numbers and `ARCamera.projectPoint`. It never touches
    `capturedImage`, depth, the screen contents or a snapshot.
  - It stores nothing. The new stats are counts, milliseconds and pixel deltas.
  - So CON-12 and the consent texts are unaffected: boxes are drawn from data already processed under the existing
    consent. A guard test (§11) enforces this.
- In DEBUG, an unflagged developer account can force the detector without consent (`capture.ts:62`) and then sees
  boxes. That is the detector's existing DEBUG behaviour, not a Release path.

## 7. Accessibility

- The overlay and every layer and chip are hidden from VoiceOver: `isAccessibilityElement = false` and
  `accessibilityElementsHidden = true` on the overlay. The chips are `UILabel`s inside it, so the whole subtree is
  hidden. This mirrors `RoomDetectorOverlay` (`RoomDetector.swift:513-514`).
- **No announcement per detector box.** Boxes come and go by the second, and an announcement each time would flood
  VoiceOver. The existing announcements stay the only ones:
  - `markAdded` "{name} eklendi ({surface})" for manual marks (`RoomCaptureHost.swift:298`, posted by `message`
    `:214-217`);
  - the status and processing texts.
- No new `layoutChanged` or `screenChanged` posts.
- **Display settings.**
  - Reduce Motion: §5.3 and §4.6.
  - Reduce Transparency: opaque chip background.
  - Increase Contrast: 2 pt strokes.
  - Dynamic Type: the chip font uses `UIFontMetrics`, capped at 1.3× so chips do not cover the scene.
- Contrast: white over a dark under-stroke; no colour-only meaning. Kinds differ in shape: manual is a square, dot and
  stem; low tier is dashed; lane is dotted.

## 8. Performance budget and how to measure

### 8.1 Live plan (detector queue)
- **Measured before S0** (review B1; Mac, `-O`, real `RoomDetectorMath.swift`, `c4: nil`, clusters built with
  `detectorFuse`):

  | Clusters | p95 before S0 | p95 with medians cached |
  |---|---|---|
  | 300 | 34 ms | 1.6 ms |
  | 600 | 65 ms | 4.9 ms |
  | 1200 | 1037 ms | 21.7 ms |
  | 1351 | — | 25.3 ms |

  A `detectorFuse`-grown set saturates near 1350 clusters in a 48 m² area. The 3000 cap is reachable only with
  hand-built dense clusters: those take about 1.6 s before S0 and 99 ms after it.
- **Host gates (`planopt`, `-O`).** The fixture is grown with `detectorFuse` with a seeded generator: 25 real objects
  seen with 5-15 cm noise, plus uniform false detections over 8 × 6 m, 7 classes on all three surfaces, 4 walls.
  - 300 clusters → p95 ≤ **3 ms**;
  - 1200 clusters → p95 ≤ **40 ms**;
  - 3000 hand-built dense clusters (the cap) → p95 ≤ **200 ms**.

  The bounds are about 2× the measured values, to absorb Mac variance. The fixture is built once per run. With S0,
  growing it via `detectorFuse` is fast; before S0, growing 1200 took minutes.
- **Phone budget.** Assume 2-3× the Mac.
  - About 5 ms per plan at 300 clusters, about 60 ms at 1200.
  - The §4.2 cadence keeps the queue share ≤ 4 % up to the 5 s cap. A 250 ms phone plan at the 3000 cap is 5 %.
  - The worst admitted-frame delay is one plan.
- **Ceiling.** A plan of **200 ms** or longer gives the 5 s interval (§4.2). `stats.liveBoxes.intervalMax` shows it.
- **No pre-filter.** The rev 1.1 pre-filter fallback is removed: it keeps the `observations` noise and does not reduce
  the cost.

### 8.2 Main thread (display tick)
- Budget: p95 **≤ 1.0 ms** and max **≤ 4 ms** per tick with 60 tracks.
- Host gate (`-O`, target `liveboxopt`): projection, near and 2D clipping of 120 boxes plus the tracker update → p95
  ≤ 0.3 ms on the Mac.

### 8.3 Phone measurement (owner's test round; numbers come back in the raw scan)
- **Host stats.** They go under the detector block as `json["liveDisplay"]`, attached in the `takeDetectorSnapshot`
  completion (`RoomCaptureHost.swift:476-492`).
  - The host reads `overlay.statsJSON` in `finish()` **before** `stop()` discards the overlay.
  - A manual-only scan (no detector) never reaches `takeDetectorSnapshot` and has no detector block, so it records no
    display stats. This is accepted.
  - The detector block is local (`RoomScanStore`; JS only checks `'detector' in json`, `rawScans.ts:102`).
    `detectorBoundedJSON` already sheds over-budget members.
  - Fields:
    `{ ticks, tickMs: {p50,p95,max}, tracksMax, chipsMax, appeared, left: {plan, manual, tracking}, snaps, handovers, alignPt: {p95,max,n}, thermalPausedSeconds, transitions }`.
- **Acceptance.** Compare with the last comparable single-room scan, same room and a similar duration:
  - `inferred / durationSeconds` is not lower by more than 10 %, and `skippedBusy / framesSeen` is not higher by more
    than 10 points;
  - `stats.liveBoxes.planMs` p95 ≤ 20 ms;
  - `liveDisplay.alignPt` p95 ≤ **4 pt**, max ≤ 12 pt;
  - no `TOO_HOT`;
  - `fair`+ seconds are not more than +20 %.
  - `inference` p95 is not a criterion: the plan does not run on the ANE. S0 lowers `post`, so `post` is reported, not
    compared.
- An `os_signpost` interval `liveBoxTick` (Release, category `RoomLiveBoxes`) lets a later Instruments run attribute the
  main-thread cost. No positions are put in signposts or logs.

## 9. S2 (home scan), when M9-2 lands

- `HomeCaptureHost` shares one `ARSession` across rooms (`HomeCaptureHost.swift:110-111`). The same overlay attaches
  to its `captureView` and `arSession`.
- **Detector source.** The M9-2 per-room detector. Its mailbox is replaced at every room start and closed at room
  stop. The tracker resets per room.
- **Manual markers.** M9-2's mark flow.
- **Wall-occlusion test.** Add it there:
  - hide a box when the segment from the camera to the box centre crosses a live wall of the current room that is
    closer than the box, using `placementWallHit`;
  - evaluate it at 5 Hz, not per tick.
- Sizing and review follow the M9-2 implementation. This spec adds no work to M9-2 beyond wiring.

## 10. Files to change

| File | Slice | Change |
|---|---|---|
| `RoomDetectorMath.swift` | S0 | Cached medians in `DetectorCluster` (§4.0). |
| `tests/RoomPlanPerfTests.swift` (new) | S0 | Equivalence tests and the `planopt` gate with the fuse-grown fixture. |
| `RoomLiveBoxMath.swift` (new) | S1-core | §4.1 pure types and functions, both mailboxes, the switches, `detectorLiveBoxes`, `laneLiveBoxes`, tracker, chips. |
| `SurfacePlacement.swift` | S1-core | Extract `placementViewportToImage` outside `#if canImport(RoomPlan)`; `placementRay` calls it (no behaviour change). |
| `RoomDetector.swift` | S1-core | Mailboxes as `let`, `setLiveBoxesWanted`, `publishLiveBoxes` after the lane block (§4.2), cadence state, `stats.liveBoxes`, close and reset in `stop()`. DEBUG overlay `drawsBoxes` (§4.7). |
| `tests/RoomLiveBoxTests.swift` (new) | S1-core | §11 pure tests. |
| `tests/LivePlanTests.swift` (new) | S1-core | §11 live-plan tests. |
| `RoomLiveBoxOverlay.swift` (new) | S1-view | §4.4 view, weak-proxy display link, layer and chip pools, alignment check, stats, signpost. |
| `RoomCaptureHost.swift` | S1-view | See the wiring list below. |
| `tests/RoomLiveBoxGuardTests.py` (new) | S1-view | §11 privacy guard. |
| `docs/tasks/mobile/M9-1a-detector-production.md` | S1-view | Amend `:211` (§4.7). |
| `RoomCaptureHost.swift` | S3 | Manual boxes (`setManual`) in `updateMarkCount` (§4.6). |
| `tests/run-host-tests.sh` | S0, S1-core | Targets `planopt`, `livebox`, `liveboxopt`, `liveplan`, added to the default list (sources below). |

`RoomCaptureHost.swift` wiring in S1-view:
- Create the overlay in `viewDidLoad` (all builds).
- When `detector != nil`, call `detector.setLiveBoxesWanted(true)` and `overlay.setDetectorSource(detector.liveBoxMailbox)`.
- Start the overlay after `frameTap.start` (`:377-381`).
- Read the stats, then stop the overlay, in `finish()` (`:411-413`). Also stop it in `tearDown()` (`:732-734`).
- Attach `liveDisplay` (`:476-492`).
- Add `viewWillTransition(to:with:)` → `setTransitioning`.
- In DEBUG, set `detectorOverlay.drawsBoxes = false`.
- Feed the manual mailbox in `updateMarkCount` (§4.6, second bullet). It is a one-liner, but it is required for
  see = get: without it, a detector box at a hand-marked item stays drawn although the snapshot drops it as
  `manualProximity`.

**Host source lists** (`tests/run-host-tests.sh`). The `crop` set alone does not compile the lane conversion (review
M5, verified). Use:
- `planopt`: `CaptureUtilities SurfacePlacement RoomColorMath RoomDetectorMath RoomCropSelection RoomObjectVoteMath RoomDepthShadowMath RoomDepthCopy` + `RoomPlanPerfTests` (`OPT=-O KEYIF_HOST_OPTIMISED=1`).
- `livebox` / `liveboxopt` / `liveplan`: `CaptureUtilities SurfacePlacement RoomColorMath RoomDetectorMath RoomCropSelection RoomObjectVoteMath RoomDepthShadowMath RoomDepthCopy RoomSurfaceLane RoomCropGen RoomCropStore RoomScanStore RoomLiveBoxMath`.
  - Add `RoomLiveBoxTests` for `livebox` and `liveboxopt` (`-O`).
  - Add `LivePlanTests` for `liveplan`.
  - The union compiles; drop `RoomCropStore`/`RoomScanStore` only if a build proves them unnecessary.

**No change** to `RoomCropGen.swift` (`clusterMailbox` semantics), `RoomCropRecorder.swift`, `capture.ts`,
`detectorConsent.ts`, `normalizeCapture.ts`, i18n files, the API or `HomeCaptureHost.swift`.

## 11. Test plan

**How to run.**
- Host tests (Mac, no device): `apps/mobile/modules/capabilities/tests/run-host-tests.sh planopt livebox liveboxopt liveplan`,
  then the full default list, to show that nothing else regressed. This includes `detector`, `c4`, `crop`, `lane` and
  `scanstore`, which is S0's proof.
- Python guards: `python3 -m unittest discover -s apps/mobile/modules/capabilities/tests -p '*GuardTests.py'`.
- These are not in CI (§1.8), so the implementer pastes the output into the validation note.

**`RoomPlanPerfTests` (S0):** the §4.0 equivalence tests and the §8.1 gates.

**`RoomLiveBoxTests` (pure):**
1. **Round trip.**
   - For 200 random camera poses, project a world point in front of the camera with `roomLiveViewPoint`. Use real
     iPhone intrinsics, 1920×1440.
   - Use display transforms that are k·90° rotations, with and without a flip, composed with an aspect-fill scale and
     offset for a 390×750 and a 750×390 viewport.
   - Map the screen point back with `placementViewportToImage` and `placementImageRay`, the production marking path.
     The ray passes within **1 mm per metre of distance** of the point.
   - *Limit, stated:* any invertible affine round-trips, so this proves the pinhole, sign and order conventions, not
     ARKit's real `displayTransform`. That part is proved on the phone by `alignPt` (§4.3, §8.3).
2. **Clipping.**
   - An edge with both ends behind the camera is dropped.
   - An edge with one end behind is clipped at `z = −0.05`, and its projected end is finite.
   - A box enclosing the camera gives finite segments only, all within the grown rectangle.
   - A wall box 0.3 m in front of the camera that is wider than the view **keeps** its on-screen edges (the review M3
     case).
3. **Edges.**
   - A box with yaw 30° has 12 edges, each of the box's own length.
   - A manual marker gives its square, stem and centre in the §4.6 basis for floor, wall and ceiling.
   - A wall marker with a non-finite normal gives no edges.
4. **Hysteresis.**
   - A box appears after 2 generations, not 1.
   - A gap of 1 generation while pending resets it.
   - A visible track survives 2 missing generations and leaves after 3.
   - A manual-hidden track leaves after 1.
   - A manual track appears at once and goes on undo.
   - A style change applies at once.
5. **Identity.**
   - A changed `clusterId`, same key, within the radius → handover, with no new track and no fade.
   - A different key → new track.
   - Beyond the radius → a new track, and the old one leaves by §5.2.
6. **Smoothing.**
   - With τ 0.25 s, after 0.25 s at 30 Hz the eased centre covers 63 % ± 3 % of a 0.3 m step.
   - A 0.6 m step snaps.
   - A yaw step of 350° → 10° eases through 0°, not through 180°.
   - `reduceMotion` snaps.
7. **Chips.**
   - At most 6.
   - Manual first; the newest mark is pinned for 5 s.
   - None beyond 4 m, under 24 pt, or with an anchor behind the camera.
   - Stickiness: no swap on equal priority.
8. **Tracking and thermal.**
   - Non-normal tracking → opacity 0, restored without re-confirmation.
   - `critical` → nothing drawn.
   - `serious` → no chips.

**`LivePlanTests`:**
1. **The equivalence the live plan relies on.**
   - `detectorMarkPlan(..., c4: nil)` and `detectorMarkPlan(..., c4: DetectorC4Context(enabled: false, ...))` (what
     `snapshot` passes, `RoomDetector.swift:396-397`) give identical `reasons` and identical eligible clusters (ids,
     positions, sizes).
   - Use a fixture with merges, duplicates and limits, taken from `tests/c4-fixtures` or the detector tests' cluster
     builders. Numeric fixtures only, never images.
2. **See = get (S1).** For the same fixture plus live RoomPlan objects:
   - the ids of `detectorLiveBoxes(...).boxes` equal the ids of the snapshot's `eligible` clusters (`ranked` filtered by
     `eligible`, as in `RoomDetector.swift:402-403`), minus the clusters the outside-room rule hides and minus any nil
     `detectorClusterBox`;
   - every `.dashed` box is exactly a cluster that `detectorFlagRoomPlanOverlaps` flags.
3. **RoomPlan overlap.**
   - A floor cluster inside a live RoomPlan box is drawn `.dashed`. At `edge` it is also `.dashed`.
   - A wall cluster or a flat key is `.solid`.
4. **Manual proximity.** A manual point of the same family within 0.5 m removes the box and lists its id in
   `hiddenManualIds`.
5. **Outside room.** A floor lamp 0.8 m outside a floor-polygon room is hidden and counted; at 0.3 m outside it is
   shown. With `polygonSource == "walls"` nothing is hidden.
6. **Merge.** Two overlapping curtain fragments on one wall give one merged box.
7. **No live cap.** 45 eligible clusters → 45 boxes; with 20 manual points → at most 40 (the plan's `limit`).
8. **Lane labels.** Two lane rows whose classes share a key get their own class names.
9. **Cadence maths.** `livePlanInterval` for 1, 40, 100 and 400 ms gives 0.9, 1.0, 2.5 and 5.0 s.

**`RoomLiveBoxGuardTests.py`:**
- `RoomLiveBoxMath.swift` and `RoomLiveBoxOverlay.swift` contain none of: `capturedImage`, `CVPixelBuffer`,
  `sceneDepth`, `smoothedSceneDepth`, `UIGraphicsImageRenderer`, `drawHierarchy`, `snapshotView`, `layer.render`,
  `JSONSerialization`, `FileManager`, `URLSession`, `shadowOpacity`.
- Any `NSLog` there sits inside `#if DEBUG`.
- `RoomLiveBoxMath.swift` imports no `UIKit`, `ARKit` or `RoomPlan`.
- `RoomDetectorOverlay` is still wrapped in `#if DEBUG`.
- The guard has a negative self-test, like `RoomProbeReleaseGuardTests.test_guard_detects_unguarded_references`
  (`tests/RoomProbeReleaseGuardTests.py:110`).

**Build check.**
- `pnpm --filter @keyif/mobile exec tsc --noEmit` is unaffected (no TS change).
- The implementer checks the iOS compile of the pod with a simulator or generic build if possible. Device builds are
  the owner's.

**Phone test (owner; a Turkish test artifact item per the workflow):**
1. **Detector boxes.** Single-room scan on a detector account.
   - A curtain, a radiator and a floor lamp get white boxes with Turkish labels about 1-2 s after they are seen.
   - Boxes stay put while walking, with no visible swimming at normal walking speed.
2. **Next to RoomPlan boxes.**
   - Point at a sofa: RoomPlan's box only. The sofa itself never gets a detector box.
   - A plant or lamp against a RoomPlan box gets a **dashed** box.
3. **Manual marks.** "Eşya ekle" → Perde → tap.
   - The marker and the "Perde" chip appear at once.
   - "Geri al" removes it.
   - A detector box at the same curtain disappears about 1-2 s after marking.
4. **No detector.** The same scan on an account without the detector shows manual markers only.
5. **See = get.** After Done, every solid or dashed box seen just before Done is an object in review, and review shows
   no detector object that never had a box, apart from §12's residuals.
6. **Rotation.** Rotate the phone mid-scan: the boxes disappear during the rotation and come back aligned.
7. **VoiceOver.** With VoiceOver on: no announcement per box; "… eklendi" is still announced.
8. **Raw scan.** `stats.liveBoxes` and `liveDisplay` are present, and the §8.3 acceptance holds (especially `alignPt`).

## 12. Risks and known residual divergences

- **Live versus final (residuals after rev 2).**
  - **Hysteresis lag.**
    - A box that became eligible in the last 1-2 s before Done is saved but was never drawn.
    - A box that left in the last 3 generations was drawn but is not saved.
  - **Late fuses.** The snapshot sees clusters fused after the last plan, up to one cadence interval.
  - **Saved pose.** `normalizeCapture.ts:552-565` snaps a detected floor item near a wall against the wall and turns it
    to face the room. The live box uses the viewing direction. So a saved box can sit up to half its depth off the live
    box and turned.
    - Sizes follow the same ranges: `detectorClusterBox` mirrors `markDefaults.ts`.
    - Marks are also reseated to the processed room after Done (`RoomCaptureHost.swift:311-340`).
  - **Polygon.** The outside-room rule uses the live floor polygon. JS uses the processed one. Items within a few
    centimetres of the 0.5 m line can differ.
  - **Lane boxes.** They are dotted, but they become review rows, not editor objects (§O2).
- **Lag versus RoomPlan's rendering.**
  - We poll `currentFrame` at display rate. RoomCaptureView may show a frame one vsync later or earlier, so boxes can
    trail slightly during fast pans.
  - A 1-frame offset at 60 Hz is acceptable. If the owner sees swimming, the fallback is to raise the link to 60 Hz
    (cost ×2, still within budget).
  - *Not verifiable without a phone;* `alignPt` measures only static alignment.
- **Viewport assumption.** The camera image is assumed to fill `captureView.bounds` (aspect-fill) with
  `displayTransform`.
  - This is verified indirectly: marks land correctly and the DEBUG overlay aligns.
  - It is checked directly by `alignPt` (§4.3) and in phone test 1.
- **World drift.** Cluster points are fixed world points. If ARKit relocalises or RoomPlan re-aligns, boxes can sit a
  few centimetres off, as RoomPlan's own boxes do. Not handled.
- **Through walls.** A wall item in the next room (a curtain seen through an open door) can show through the wall within
  6 m. Floor and ceiling items are hidden by the outside-room rule. Fixed in S2.
- **Live plan cost.** It is bounded by S0, the §4.2 cadence and the §8.1 ceiling. The worst admitted-frame delay is one
  plan.
- **Wall merges** can change a box's size abruptly when fragments join. This is handled by a snap plus an opacity dip
  (§5.3).

## 13. Slice plan

| Slice | Content | Size | Depends on |
|---|---|---|---|
| **S0** | Cached medians, equivalence tests, `planopt` gate. | S (~150 lines incl. tests) | — |
| **S1-core** | `RoomLiveBoxMath` (projection, clipping, tracker, chips, `detectorLiveBoxes`, mailboxes), `placementViewportToImage`, the detector live plan, cadence and stats, host tests. No UIKit. | M (~450 lines incl. tests) | S0 |
| **S1-view** | `RoomLiveBoxOverlay`, host wiring, rotation, DEBUG `drawsBoxes`, `liveDisplay` stats, guard test, docs amend. | M (~350 lines) | S1-core |
| **S3** | Manual markers: `roomLiveMarkerEdges` (already in S1-core if convenient), `setManual` and its `updateMarkCount` wiring, undo removal, chip pinning. The manual mailbox feed is in S1-view. | S (~150 lines incl. tests) | S1-view |
| **S1-lane** | `laneLiveBoxes`, dotted style, cap 20, label by `cls`. | S (~120 lines incl. tests) | S1-core; owner §O2 |
| **S2** | Home scan wiring plus the wall-occlusion test. | S on top of M9-2 | **Blocked: M9-2 Phase 1 not implemented** |

- **Order for the phone round:** S0 → S1-core → S1-view → S3 → S1-lane.
  - S0 is independent and also lowers today's detector and Done-snapshot cost. It can be merged on its own (§O3).
- **Reviews.** Each slice gets its own code review. S1-view additionally gets an iOS and accessibility review. S0
  additionally gets a review of the equivalence evidence.
- S2 is scheduled with M9-2.

## 14. Open questions (owner; none blocks S0 or S1-core)

- **O1. Detector boxes for items inside or touching a RoomPlan box** (a plant against a cabinet).
  - These items are saved and appear in the editor (§1.3).
  - Rev 2 default: draw them **dashed**.
  - Alternative: hide them live. That breaks "what I see is what I get", unless they are also dropped at save, which is
    a separate change to saved results.
- **O2. Table-top (lane) items.** They become "Masa/raf üstü" review rows, not editor objects.
  - Rev 2 default: draw them as a smaller **dotted** box.
  - Alternative: do not draw them (drop S1-lane).
- **O3. Ship S0 on its own.** Without S0, a 1200-cluster plan takes about 1 s on a Mac. A long scan on the phone may
  therefore already miss the 3 s Done-snapshot timeout today and drop detector marks
  (`RoomCaptureHost.swift:487-501`). This is not proven on a phone. Should S0 go out first?
- **Decisions taken here** that the owner may override after the phone test:
  - manual marks are drawn as a surface marker, not a default-size box (§4.6);
  - the sofa itself never gets a detector box (A1; unchanged).

## 15. Rev 2 changes (from `M9-6-architect-review.md`)

- **B1 (cost).**
  - New slice S0: cached cluster medians, with `didSet` because tests assign `points` directly.
  - The live-plan cost was measured, and the gates are rebased on that measurement (§8.1).
  - The adaptive cadence 0.9-5 s replaces the fixed 1 s (§4.2), and the ineffective pre-filter fallback is removed.
- **H1 (RoomPlan inside).** These clusters are drawn dashed instead of hidden, mirroring `detectorFlagRoomPlanOverlaps`.
  `hiddenRoomPlan(Ids)` and the RoomPlan takeover rule are removed (§4.2, §5.2). Owner O1.
- **H2 (cap).** The 30-box cap is removed; the plan's own limit applies (§4.2, §5.2).
- **H3 (outside room).** The JS `DETECTED_OUTSIDE_MAX` drop is mirrored live for floor and ceiling items (§4.2), with a
  test (§11).
- **H4 (rendering).** No layer shadows; an under-stroke instead (§4.4), enforced by the guard.
- **M1.** The live plan runs after the lane block and uses the cached `selection()`.
- **M2.** Lane labels come from `row.cls`.
- **M3.** 2D Liang-Barsky clipping replaces the 10 000 pt drop.
- **M4.** The mailboxes are `let` plus an opt-in flag; weak-proxy display link; `autoreleasepool`; a single time base.
- **M5.** Exact host source lists.
- **M6.** The tracker takes `reduceMotion`, `thermal` and `trackingNormal` as inputs.
- **M7.** The round-trip limit is stated, and an `alignPt` Release stat comes from `ARCamera.projectPoint`.
- **M8.** Rotation hides the overlay during the transition.
- **M9.** Acceptance uses throughput, `planMs` and `alignPt`, not inference p95.
- **M10.** The cadence threshold is 0.9 s.
- **Follow-up.** The cadence share is corrected to ≤ 4 % (5 s cap from 200 ms). The manual mailbox feed moves to
  S1-view.
- **M11.** The work is re-sliced into S0, S1-core, S1-view, S3 and S1-lane.
- **LOW.**
  - The contradictory "only when something changed" text is gone.
  - Idle link pause, marker basis, chip anchor behind the camera, and the Reduce Transparency and Increase Contrast
    handling are added.
  - The saved-pose residual is listed.
