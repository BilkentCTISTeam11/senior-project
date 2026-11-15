# M9-6 architect review (spec rev 1.1 → rev 2)

Date 2026-11-15. Reviewer: independent architect sub-agent. Scope: `docs/tasks/mobile/M9-6-live-detector-boxes-spec.md`
rev 1.1 on `feature/m9-6-live-boxes` (main 320969b5 plus two spec commits). The cited code was checked against the
worktree. No repository code was changed. Two scratch benchmarks were built with `xcrun swiftc -O` from the real
`ios/*.swift` sources, outside the repository (scratchpad). No xcodebuild was run and no device was used.

**Verdict on rev 1.1: not ready to implement.** One BLOCK (the live-plan cost is wrong by one to three orders of
magnitude) and four HIGH findings (three places where the boxes the user sees differ from what is saved, and a
rendering cost). Rev 2 of the spec applies every BLOCK and HIGH item and most MEDIUM ones. Rev 2 is ready to
implement now for S0 and S1-core. O1 and O2 (§O) only change the S1-view and S1-lane styling defaults (dashed, dotted),
so that work proceeds on those defaults unless the owner overrides them.

Paths are relative to `apps/mobile/modules/capabilities/ios/` unless they start with `apps/` or `docs/`.

## Cited facts that hold

These were checked against the code and are correct (line numbers are main 320969b5):
- `captureView` declaration and creation, its constraints, and the DEBUG overlay pins (`RoomCaptureHost.swift:19,84-85,102,151-153,199-202`).
- The mark path: `mark(at:)` → `placementRay` → `placementImageRay`, and `placementRay` inside `#if canImport(RoomPlan)` (`SurfacePlacement.swift:209-267`, `:89-94`).
- `RoomFrameTap.metadata` copies numbers only (`RoomFrameTap.swift:87-96`). The tap runs at 2 Hz (`:80`), and `roomFrameRate` gives 2/1/0 Hz (`CaptureUtilities.swift:151-158`).
- The detector queue, the busy admission, `publishClusterBoxes` (60 boxes, single-cluster `reason`, no merges), `snapshot` and `stop` (`RoomDetector.swift:49,192-202,312,371-388,391-462,485-497`).
- `detectorMarkPlan` with C4 off gives the same reasons as the old rules. `c4: nil` and `DetectorC4Context(enabled: false)` differ only in the logged verdicts (`RoomDetectorMath.swift:651-770`: `c4On` gates every acting branch).
- Wall merges keep the lead's `clusterId` (`:483-489`). `detectorFuse` only appends, capped at 3000 (`:845`).
- `RoomVoteScene(liveRoom).objects` is `roomCropObjects(liveRoom)` (`RoomObjectVote.swift:12`). This is the same function the Done snapshot uses for `liveObjects` (`RoomCaptureHost.swift:473`), so a live RoomPlan-overlap test matches the snapshot's.
- Consent gating (`apps/mobile/src/capture/capture.ts:53-70`) and the DEBUG-only `RoomDetectorOverlay` (`RoomDetector.swift:500-551`).

## Findings

### BLOCK

**B1. A live `detectorMarkPlan` costs 10-1000× the stated budget, and the planned fallback does not reduce it.**
- *Evidence, code.* `DetectorCluster.position` and `.size` are computed properties. Each access sorts up to 30 values
  per axis (`RoomDetectorMath.swift:312-318`). `detectorMarkPlan` reads them inside O(n²) loops:
  - `detectorMergeGroundClusters` → `detectorComponents` compares all pairs of a key|surface group through
    `detectorGroundRelated` (`:529-536`, `:517-527`). Each pair reads two positions and two footprints.
  - The over-cap split is O(k³) (`:589-596`, with `extent` at `:568-575` recomputing positions).
- *Evidence, measured.* Mac (Apple silicon), `swiftc -O`, the real `RoomDetectorMath.swift`. Clusters were built with
  `detectorFuse` from 25 real objects plus uniform false detections, which is the way a scan grows them. `c4: nil`.

  | Clusters | As is: p50 / p95 | Medians cached: p50 / p95 |
  |---|---|---|
  | 100 | 1.5 / 1.7 ms | 0.5 / 0.6 ms |
  | 300 | 10.3 / 34.0 ms | 1.2 / 1.6 ms |
  | 600 | 46.6 / 64.6 ms | 4.8 / 4.9 ms |
  | 1200 | 1034 / 1037 ms | 21.3 / 21.7 ms |
  | 1351 (the fuse generator saturates here in 48 m²) | not run | 24.3 / 25.3 ms |

  - The `detectorFuse` cap of 3000 can only be reached with hand-built dense clusters. Those give, as is → cached:
    - 300: about 20 → 1.3 ms;
    - 1000: about 205 → 13.4 ms;
    - 3000: about 1620 → 98.9 ms.
- *Comparison with the spec.* Rev 1.1 sets 300 clusters ≤ 1.5 ms and 3000 ≤ 8 ms on the Mac, and a phone p95
  ≤ 4 ms. As is, the phone would spend about 20-80 ms per plan at 300 clusters and seconds at 1000 or more.
- *Effect.* The plan runs inside the frame's `queue.async` block, before `busy = false` (`RoomDetector.swift:219`). So
  every plan delays the next admitted frame by its own cost. At 1000+ clusters the detector stops inferring for most of
  every second, and the crop recorder loses its cluster-box updates as well.
- *Why the fallback fails.* §8's fallback keeps clusters whose reason is `eligible`, `observations` or `score`. Noise
  clusters with n < 3 are exactly the `observations` ones, so almost nothing is filtered out (`:423-428`, `:556-561`).
- *Fix (rev 2, slice S0).*
  - Cache the two medians in `DetectorCluster`. Recompute them in `didSet` on `points` and `sizes`, not only in
    `add()`, because `tests/RoomC4Tests.swift:206` assigns `c.points` directly.
  - Add an equivalence test: the cached value equals the recomputed median.
  - Use measured gates built from `detectorFuse` fixtures.
  - Use an adaptive cadence and a cluster-count ceiling.
  - Remove the pre-filter fallback.
- *Side effects.* `detectorFuse` reads `.position` of every same-class cluster on every detection (`:840-841`), so S0
  also lowers today's `post` cost. The Done snapshot runs the same plan (plus logged C4 verdicts) against the 3 s
  timeout (`RoomCaptureHost.swift:496-501`). With 1000+ clusters it plausibly misses that timeout today, and late marks
  are dropped (`:487-490`). This is a Mac-only measurement and is not proven on a phone (§O3).

### HIGH

**H1. Boxes inside a RoomPlan box are hidden live but saved as normal editor objects.**
- **What rev 1.1 does.** §4.2 hides non-wall, non-flat clusters that are `.inside` a live RoomPlan box. §12 calls
  this accepted.
- **Why it does not hold.** A1 means RoomPlan-class detections never form clusters (`RoomDetector.swift:258,268-276`).
  So every hidden cluster is a different object, such as a plant or floor lamp against a sofa or cabinet.
- **What happens at Done.** The snapshot keeps it as tier `low` (`RoomDetectorMath.swift:887-895`).
  `normalizeCapture.ts:579-586` then emits it as a `visible: true` DETECTOR object. Nothing in `apps/mobile/src` or
  `apps/web/src/editor` filters on `tier` or `overlap`.
- **Contradictions in the spec.** §12 says "the owner asked for this" while §14 calls it a decision taken in the spec.
  The owner's request (§0 a) is a box for every object RoomPlan does not box.
- **Fix in rev 2.** Draw these boxes, dashed, using the same `inside`/`edge` test as the snapshot. This removes
  `hiddenRoomPlanIds` and the "RoomPlan takeover" rule. The owner can still choose to hide them (§O1).

**H2. Live boxes are capped at 30, but up to 60 marks are saved.**
- §4.2 and §5.2 cap detector boxes at 30.
- The snapshot keeps up to `detectorMarkLimit` (60) marks minus the manual ones (`RoomDetectorMath.swift:402,672`;
  `RoomCaptureHost.swift:629`).
- So in a rich room, items 31-60 are saved without ever having had a box.
- Fix in rev 2: no extra cap. Every eligible plan cluster is a candidate (the plan's own `limit` already applies), and
  only the drawing is limited, by the 6 m distance and the frustum.

**H3. Detected floor and ceiling items outside the room are shown live but dropped at save.**
- `normalizeCapture.ts:567-571` drops a detected FLOOR or CEILING box whose centre lies more than `DETECTED_OUTSIDE_MAX`
  (0.5 m, `:63`) outside the floor polygon. A lamp seen through the door is the case this targets.
- Rev 1.1 draws such boxes and lists "through walls" as accepted.
- Fix in rev 2: mirror the rule live. Skip a FLOOR or CEILING cluster whose box centre is outside `snapshot.edges` by
  more than 0.5 m, only when `snapshot.polygonSource == "floor"` (`SurfacePlacement.swift:136-172`).
- This removes most through-door boxes at no cost. Wall items in the next room remain (§12).

**H4. Up to 90 CAShapeLayers with a layer shadow and no `shadowPath`, re-pathed at 30 Hz.**
- §4.4 gives each box layer `shadowOpacity` 0.35 and `shadowRadius` 1 and changes its `path` every tick.
- A shadow without `shadowPath` is rendered offscreen, once per layer per frame. That runs on top of RoomPlan's own
  Metal rendering, in a session that already reaches `fair`/`serious` heat (`RoomDetector.swift:135-148`) and can end
  with `deviceTooHot` (`RoomCaptureHost.swift:680`).
- Fix in rev 2: no layer shadows. Each track gets a dark under-stroke (black, 35 % alpha, 3 pt) beneath the 1.5 pt
  white stroke. Either use two shape layers that share the same path, or one container layer per track.

### MEDIUM

**M1. The live plan is called before the lane runs, but its lane input is the lane's output.**
- §4.2 places `publishLiveBoxes` after the vote scene (`RoomDetector.swift:314-326`) and says the lane selection
  computed at `:357` is "reused". That selection is computed later, and only on frames that have surface detections and
  are not hot (`:353-359`).
- Fix: call `publishLiveBoxes` after `:359`. For the lane boxes, call `surfaceLane.selection()`. It is cached until the
  lane changes (`RoomSurfaceLane.swift:343-348`), so it costs almost nothing.

**M2. The lane box label is looked up by key, which can be ambiguous.**
- `DetectorSurfaceBox` carries `key` only (`RoomSurfaceLane.swift:375-386`). `classes` is a dictionary keyed by `cls`,
  and several classes share one key (for example `appliances`), so "the first entry with that key" is not
  deterministic.
- Fix: build the lane boxes from `selection.suggestions` rows, which carry `cls` (`:281-325`), and label them with
  `classes[row.cls]?.name`.

**M3. Edges near the camera disappear.**
- After the near-plane clip at z = −0.05, a point 1 m to the side projects to about 1400 × 1 / 0.05 ≈ 28 000 px.
- §4.3 drops an edge whose end lies more than 10 000 pt outside the view. So a box vanishes exactly when the user
  stands close to it, for example at a curtain.
- Fix: after the 3D near clip, clip each 2D segment against the viewport grown by one viewport size on each side
  (Liang-Barsky). This is exact, because a pinhole projection keeps lines straight. Drop an edge only if it is
  non-finite or lies entirely outside.

**M4. Threading and memory details an implementer would guess at.**
- Rev 1.1 sets `liveBoxMailbox` and `manualMailbox` from the host as `var`s and reads them on the detector queue.
  That is a data race unless the order is guaranteed.
  - Fix: make them `let` members created by `RoomDetector`, like `clusterMailbox` (`RoomDetector.swift:115`), plus a
    lock-protected `liveBoxesWanted` flag (or an init argument).
- `CADisplayLink` retains its target. Use a weak proxy.
- Read `session.currentFrame` inside `autoreleasepool { }` on every tick, so frames are released promptly.
- Time base: the tracker uses only `CACurrentMediaTime()`, read on main when it sees a new generation and on each tick.
  It never mixes in the plan's `ARFrame.timestamp`.

**M5. The host source list in rev 1.1 does not compile.**
- §4.1 says the host target is "the crop source set plus the new file".
- I built the crop set with a call to `detectorSurfaceBoxes`/`DetectorSurfaceSelection`. It fails: `cannot find
  'detectorSurfaceBoxes' in scope`.
- The union of the `crop` and `lane` lists compiles (verified): `CaptureUtilities`, `SurfacePlacement`, `RoomColorMath`,
  `RoomDetectorMath`, `RoomCropSelection`, `RoomObjectVoteMath`, `RoomDepthShadowMath`, `RoomDepthCopy`,
  `RoomSurfaceLane`, `RoomCropGen`, `RoomCropStore`, `RoomScanStore`.
- Rev 2 names this list exactly.

**M6. The tracker must stay pure.**
- §5.3 and §5.4 make the tracker react to Reduce Motion and the thermal state. If it reads `UIAccessibility` or
  `ProcessInfo` directly, it cannot be host-tested.
- Rev 2 passes `reduceMotion`, `thermal` and `trackingNormal` as tick inputs.

**M7. The round-trip test cannot prove the display transform.**
- On the Mac there is no `ARFrame.displayTransform`. Any invertible affine round-trips, so the test proves the pinhole
  and sign conventions only.
- Rev 2 states this. It uses k·90° rotations with flips and aspect-fill scale and offset as fixtures. It also turns the
  DEBUG `projectPoint` cross-check into a Release stat: the p95 and maximum pixel delta, sampled at 1 Hz, numbers only.
  The owner's phone round then measures alignment directly.

**M8. Interface rotation mid-scan.**
- `app.config.ts` sets no `orientation`, so a scan can rotate.
- During the rotation animation, `captureView.bounds` has its final size while RoomPlan is still animating, so the boxes
  jump.
- Fix: hide the overlay from `viewWillTransition(to:with:)` until the coordinator completes.

**M9. The acceptance metric measures the wrong thing.**
- A live plan does not change `inference` p95 (that is ANE time). It changes throughput: `inferred` per second and
  `skippedBusy`.
- S0 also lowers `post`, which flatters a before/after comparison.
- Rev 2 measures `inferred / durationSeconds` and `skippedBusy`, plus `stats.liveBoxes.planMs`.

**M10. Cadence edge.**
- `t − lastLivePlanAt ≥ 1.0 s` with 1 Hz ticks under `fair` and timer tolerance (`RoomFrameTap.swift:124-127`) skips
  every other frame, so plans come every 2 s.
- Rev 2 uses ≥ 0.9 s plus the adaptive term from B1.

**M11. Slice size.**
- S1 (600-800 lines including the overlay, tracker, projection, live plan, stats, guard and docs) is too big for one
  Sonnet-level slice.
- Rev 2: S0 (perf), S1-core (pure maths, live plan, mailboxes and host tests; no UIKit), S1-view (overlay and host
  wiring), S3 (manual), S1-lane.

### LOW

- **L1. Contradictory cadence text.** §5.2 still says "a plan runs only when something changed, so generations may be
  up to 5 s apart". That contradicts rev 1.1's §4.2.
- **L2. Idle overlay.** The overlay's display link keeps ticking with no tracks and no source, for example in a
  manual-only scan before the first mark. Pause it then.
- **L3. Manual marker basis.** The square's plane basis is not stated.
  - Wall: `(n.z, 0, −n.x)` and up.
  - Floor and ceiling: world x and z.
  - A non-finite normal falls back to the anchor default.
- **L4. Chip anchor.** The chip anchor can be behind the camera. Hide the chip when its anchor does not project.
- **L5. Saved box differs from the live box.**
  - `normalizeCapture.ts:540-565` snaps a detected floor item within 0.3 m + depth/2 of a wall against that wall, and
    turns it to face the room.
  - The live box uses the viewing direction instead.
  - So a saved box can sit up to half its depth off the live box and turned. Listed in §12, not fixed.
- **L6. DEBUG force mode.** In `__DEV__`, an unflagged developer account can force the detector without consent
  (`capture.ts:62`), and then it sees boxes. This is DEBUG-only and is the detector's existing behaviour, not a Release
  leak.
- **L7. Accessibility extras.**
  - Reduce Transparency: the chip background becomes opaque.
  - Increase Contrast (`UIAccessibility.isDarkerSystemColorsEnabled`): stroke 2 pt.
  - The rest of §7 (hidden subtree, no announcements, the existing `markAdded` announcement) is correct.
- **L8. Lane box clamp.** `detectorSurfaceBox` clamps the size to 0.05-1.0 m (`RoomSurfaceLane.swift:388-393`). A
  large table-top item is drawn smaller than it is. Accepted.

## Checks on the reviewer's own questions

- **(1) Projection.** The forward chain in §4.3 is the exact inverse of `placementRay` and `placementImageRay`:
  - u/v signs, the −z view direction, and `displayTransform` from normalised image to normalised viewport.
  - Aspect-fill is implied by `displayTransform`, the same assumption the confirmed marks rely on.
  - Fixes: near clip in rev 1.1 is correct but needs M3; orientation changes need M8.
- **(2) Threading.**
  - `currentFrame` polled on main is the existing pattern.
  - No `ARFrame` must escape the tick; see M4 for `autoreleasepool`.
  - The mailboxes are fine with locks once they are `let` (M4).
  - The tracker lives on main only.
- **(3) Cost.** See B1. With cached medians and the adaptive cadence the plan uses under 1 % of the detector queue at 300 clusters, and at most about 4-5 % at the 3000 cap
  for normal scans. The heat added by drawing is H4.
- **(4) See = get.** H1, H2 and H3 are the gaps, plus L5 and the hysteresis lag at Done: a box that became eligible in
  the last 1-2 s is saved but was never drawn. That lag is accepted and listed in §12.
- **(5) Gating.** No Release leak was found. Detector boxes require `detector != nil`, which requires `mode != .off`,
  and a refused model never admits frames (`RoomDetector.swift:187-202`).
- **(6) Accessibility.** Correct apart from L7.
- **(7) Lifecycle.**
  - Background → `end` → `tearDown` covers the scene.
  - Covered by rev 2: the display link retain cycle (M4) and the idle overlay (L2).
  - A RoomPlan restart can shift the world; this is already listed under world drift.
- **(8) Testability.**
  - Correct: `placementViewportToImage` outside the `#if`, and a pure maths file without UIKit.
  - Wrong: the source list (M5) and the tracker inputs (M6).
- **(9) Slicing.** See M11. Rev 2 names the exact insertion point (M1), the exact source list (M5), the tracker
  interface and the time base (M4, M6).

## §O Owner questions (not blocking S0 or S1-core)

1. **Detector boxes for items inside or touching a RoomPlan box** (for example a plant against a cabinet). They are saved
   and appear in the editor.
   - Rev 2 default: show them **dashed** ("we are less sure").
   - Alternative: hide them live. That breaks "what I see is what I get", unless they are also dropped at save, which
     is a separate change to saved results.
2. **Table-top (lane) boxes.** They become "Masa/raf üstü" review rows, not editor objects.
   - Rev 2 default: draw them as a smaller **dotted** box, so they do not look like editor objects.
   - Alternative: do not draw them (drop S1-lane).
3. **Done-snapshot risk today.** On a Mac, a 1200-cluster plan takes about 1 s without S0. A long scan on the phone may
   therefore already miss the 3 s snapshot timeout and drop detector marks. S0 fixes this whether or not M9-6 ships.
   Should S0 go out first on its own?
