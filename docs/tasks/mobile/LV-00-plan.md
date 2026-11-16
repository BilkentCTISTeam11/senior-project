# LV-00 — Architectural level capture during RoomPlan scans (plan)

Status: approved by the owner 2026-10-30. Reviewed against the code and the LV-0 results on 2026-11-10 (next
section). Sections 1–9 are the plan as approved; where the review changes them, the review section wins.

Earlier notes:
- 2026-11-10: the owner clarified that the home case is a sloped ceiling transition → LV-5e (chamfer + fully sloped).
  About LV-5c the owner said that drawing a diagonal step from two picked ends works; the K1–K6 steps of the test page
  were not reported one by one, and the tape case moved to LV-5e.
- 2026-11-02: added LV-5c (diagonal ceiling step, owner request) and LV-FP (wall floor profile for Katalog v2
  skirting); both are independent of LV-0.

Worktree `/Users/ulasctmac/projects/renoda-roomplan`, branch `feature/p3-0-home-model`, shared with the RoomPlan (P3)
window. All LV commits are local; nothing is pushed.

## Status and plan review (2026-11-10)

### Progress

| Milestone | State | Evidence |
|---|---|---|
| LV-0a | Done | `LV-0-results.md` |
| LV-0b | Done on 8 scans (2 per setup, planned 3). **Gate F: channel B** (RoomPlan's own `sceneDepth`) | `LV-0-results.md`, code 9839fbc1 |
| LV-0c post-scan pass | Not needed | Gate F |
| LV-FP | Code done | 6c7d59a1 |
| LV-5c-m (manual diagonal step) | Code done (m1 a1b2a246, m2 1df5b4fa). Owner confirmed the two-point drawing works; the tape acceptance moved to LV-5e | — |
| LV-5e (sloped transition) | Code done (engine m1a–m1d, web m2 b4ceb525; recessed spots refused on slopes 0bdc600f); owner test T1–T8 pending | `LV-5e-sloped-ceiling-transition.md` |
| LV-4m (manual raised side) | Code done (27ceebbe, b01cb9ce, fe4e7949); owner test Y1–Y9 pending | `LV-4m-raised-side.md` |
| LV-1 (calibration capture, DEBUG) | Code done: math a0953d1d, probe wiring 597e6658, replay 273b43cd. Needs a native build on the phone, then the owner's scans (§6 of the spec) | `LV-1-calibration-capture.md` |
| LV-1c (grid additions, stair probe run) | Spec written 2026-11-13 | `LV-1c-grid-additions-stair-probe.md` |
| LV-2 (floor extractor, `architecture` block, production sampler) | Spec written 2026-11-13; thresholds wait for the LV-1 run | `LV-2-floor-extractor.md` |
| LV-3s (origin on areas, capture accepts `ceilingFrame`) | Spec written 2026-11-13 | `LV-3s-area-origin.md` |
| LV-3 (floor candidate, confirm card, stairs-box veto, re-basing) | Spec written 2026-11-13 | `LV-3-floor-candidate.md` |
| LV-4 (several raised areas, free polygons, rings) | Spec written 2026-11-13; limits decided (3b) | `LV-4-multi-polygon-floors.md` |
| LV-5a (ceiling core, tray ceiling) | Spec written 2026-11-13 | `LV-5a-tray-ceiling.md` |
| LV-5b (bulkheads, soffits, beams) | Spec written 2026-11-13; limits decided (3b) | `LV-5b-bulkhead-beam.md` |
| LV-5c-d and LV-5e-d (straight steps and slopes from the scan) | Spec written 2026-11-13, one document | `LV-5d-ceiling-steps-slopes.md` |
| LV-6 (stair evidence) | Spec by the RoomPlan window (rev 4, PR #143), reviewed by this window. LV-6a/6e are built there; LV-6p/6b/6c here | `LV-6-stair-evidence.md` on `fix/p3-stair-scan-estimate` |
| LV-7 (storey heights and room offsets) | Spec written 2026-11-13; probe first | `LV-7-home-levels.md` |

### What LV-0 settled (replaces the open points of §2 and the channel list of §3)

- RoomPlan's session runs with `frameSemantics = 24` (`sceneDepth` + `smoothedSceneDepth`), a non-public
  `sceneReconstruction = 24` and `planeDetection = 0`. The configuration is readable only about 1–5 s after start.
- Depth is in ≥ 99.7 % of sampled frames. Mesh anchors and plane anchors are absent in RoomPlan's own session.
- **Channel B is the choice.** Back-projected high-confidence depth read the 30 cm floor step as 28–30 cm and the
  11 cm ceiling step as 10–14 cm in all 8 scans, at about 3 ms per sampled frame.
- Re-running the session with mesh added works and measures as well, but both runs reached thermal `fair`. It stays a
  fallback only (A'). Channels A and C are closed.
- Limits of that evidence: one room, one device, one evening, 2 runs per setup. Reflective and dark floors, long
  scans and other rooms are untested. LV-1 carries the generalisation.

### Corrections to the plan that follow from the review

1. **Channel B changes the sampler design (§3).**
   - There is no final snapshot to take: depth must be accumulated during the scan, through `RoomFrameTap`.
   - ARKit gives no corrected poses for past frames, and anchors may not be added to RoomPlan's session. So the
     "re-registered with the final alignment" step of §3 can only be **one rigid fit for the whole scan** (yaw, X/Z,
     vertical offset). Drift inside a scan stays in the data as blur. LV-1 must measure it (height spread per cell,
     and the residual below), not assume it away.
   - Density and cost: LV-0b used stride 4, about 500 points per frame and 120–180 k points per scan at 2 Hz. A 5 cm
     grid over a room needs more. Stride, tap rate and the memory cap (150 MB target) are LV-1 calibration
     parameters; the 3 ms cost was measured at stride 4 only.
   - Thermal: a plain RoomPlan scan reached `fair` after 100–140 s in 3 of the 6 scans without mesh, and the tap then
     drops to 1 Hz. Coverage at 1 Hz is part of LV-1.
2. **Horizontal alignment is unproven (§3 "Alignment", §8).**
   - The live-vs-processed wall metric of M8-02 moved between 5 and 52 cm (median) in LV-0b with RoomPlan's own
     session too. RoomPlan re-splits walls (10 live, 14–29 processed), so the centroid metric measures the
     re-segmentation, not a coordinate shift. It cannot gate anything.
   - Vertical registration is good: the processed floor and the depth floor differ by −0.2 to 2 cm.
   - **New LV-1 requirement:** measure the horizontal registration directly, as the distance of near-vertical depth
     points to the processed wall planes (a histogram in cm, numbers only). The "unaligned" gate of §3 is defined on
     that residual. If it is poor, regions cannot be placed in the room and LV-3 is blocked.
3. **Sloped ceilings are not "levels" (§3 "Ceiling").** Height clustering spreads a slope over many bins, as the
   owner's living room showed. The ceiling extractor needs plane fits per region (tilt from the normals LV-0b already
   estimates). LV-1 records the tilt distribution of down-facing points; detection of slopes is a new item, LV-5e-d.
4. **The `origin` rule of LV-3s (§4) needs a tolerance.** The web editor rounds rectangle areas and the frame to whole
   centimetres on every save (`DimensionsTab.tsx`, `cm()`). A rule "any difference from the stored area flips `source`
   to USER" would flip every scanned, millimetre-precise area on the first unrelated save. Compare against the stored
   value rounded to the centimetre. The LV-5c and LV-5e stale-client guards have the same trap and are being fixed.
5. **Milestone table (§7).**
   - Implementation is by Claude Sonnet sub-agents (owner decision 2026-11-07), not Codex.
   - LV-0b: the `postPass` setup was deferred and is now dropped.
   - LV-4: `polygon` on the shared area base, polygon outlines in the plan views and polygon-aware ceiling validation
     already exist (LV-5c). What is left is raised-area polygons (rejected today as `RAISED_POLYGON_UNSUPPORTED`), N
     areas and rings.
   - LV-5b: the polygon part exists; N areas and the extractor are left.
   - LV-5e: CHAMFER works on rectangle, polygon and split areas and on the frame; FULL on split areas and the frame
     only. An area edge that lies partly on a wall is rejected with a slope.
   - LV-6: P3-6 has landed on this branch (`StairParamsSchema`, stair editors). Stair evidence should target those
     params; agree the hand-off with the RoomPlan window before LV-6 is specified.
   - LV-FP: the STAIR span source can now be fed from P3-6 stairs. Stairs are home connections, not room data, so the
     profile interface needs a way to receive them; to be agreed with the RoomPlan and Katalog v2 windows.
   - LV-3s still has to make the capture DTO accept `ceilingFrame` (LV-5a depends on it).
6. **Verification (last section).** The e2e runs use `keyif_roomplan_e2e` and Redis DB 13 through environment
   overrides. Port 3210 and Redis DB 9 are the dev service of the RoomPlan window and are not used by tests.
7. **Before the branch merges** (it lands with P3, after M9):
   - the Release symbol check of the LV-0b probe on a built binary, promised in `LV-0b-feasibility-probe.md`, has not
     been run (no Release builds in the shared worktree); the source-level guard tests pass. Run it in CI or in a
     separate checkout;
   - the manual test of LV-5e on web and in the phone WebView, with the owner's tape values;
   - API and web deploy together; the change is forward-only (an older API strips `polygon`, `split`, `transition`).

### Release symbol check (2026-11-11, HEAD d4574866)

Done at object level, outside the shared worktree builds (no xcodebuild, no Pods, nothing written in the repo): the 16
Swift files of the room-capture module (`RoomCaptureHost`, `RoomFrameProbe`, `RoomFrameTap`, `LevelGridMath`,
`LevelProbeMath`, `CaptureUtilities`, `SurfacePlacement`, `RoomColor*`, `RoomDetector*`, `RoomMarkPicker`,
`RoomScanStore`, `RoomCaptureSerializer`, `MultiRoomProbeMath`) compiled with `xcrun --sdk iphoneos swiftc
-emit-object -wmo -O -target arm64-apple-ios17.0` once without and once with `-D DEBUG`.
- Release object: 0 symbols matching the LV-0b/LV-1 probe and grid names (`LevelGrid`, `WallStore`, `ProbeConsumer`,
  `RoomProbeSetup`, `DepthAccumulator`, `copyDepth`, `buildLevel`, `levelBridgeCopy`, …) and 0 strings
  (`probe.level`, `level2/3/4`, `normalBaselinePx`, `gridDropped`, `upMedianMm`); 687 KB.
- Debug object (sanity): 456 matching symbols; 1.33 MB.
- Limits: this is the module's own code, not the linked app binary (`CapabilitiesModule.swift` needs ExpoModulesCore and
  is unchanged by LV-1; the source-level release guards cover it). A final check of the shipped Release binary belongs
  to the release build.

### Plan update (2026-11-13)

PR #121 merged the LV code into main on 2026-11-12. The owner asked for the missing specs to be written
("kot-plan büyük planı için eksik yapılmamış specler varsa onları da yaptıralım"); they are specs only, and the
owner's device tests (LV-1 scans, LV-5e T1–T8, LV-4m Y1–Y9, G1–G4) are still pending. What the specs change in the
plan below:

1. **§4 data contract.** `CaptureResultV2.architecture` is defined in `LV-2-floor-extractor.md` §4 and is in the
   **processed RoomPlan frame**, not `arkitWorld`. Heights are relative to the depth floor. `alignment` lives once
   at block level. `StairEvidence` is the raw-patch shape of LV-6 (`patches` with hulls), not `{treads, risers}`.
   The block is not uploaded; only what the person confirms reaches the server (and LV-6c's evidence, behind
   decision 4).
2. **Cross-plan item 5.** After the owner's words of 2026-11-13 on the 15 cm tread, the riser count and sizes may be
   **suggested** from evidence (LV-6); the stair type and everything the person edits stay theirs.
3. **§5 product flow.** No candidate is added without a tap, at any confidence (LV-3 §5). LV-00 §5 pre-selected
   HIGH ones.
4. **Grid limits found while specifying** (`LV-1c-grid-additions-stair-probe.md`): one reservoir per cell cannot
   represent two heights, and the down class ends at 15° of tilt, so the owner's sloped ceiling edge is not
   sampled. Both are added to the DEBUG grid before the owner's scans, on the one native build that is needed
   anyway. The run plan gains stair cases.
5. **Ceiling height.** In a room with a border the walls end at the low band; LV-5a sets the room's ceiling height
   to the middle when a frame is confirmed, so the drop is not counted twice.
6. **`origin`** (LV-3s) is server-owned, compared at centimetre precision, and uses a string `analysis` instead of
   a numeric `analysisVersion`.
7a. **LV-8 (2026-11-14).** The owner's first manual test asked for many zones, visual editing, closed faces, ceiling
   kinds, floor zones with finishes, wall zones, a real skylight and an edge-as-wall: `LV-8-surface-design-plan.md`
   (rev 2). LV-8c is coded; LV-8a (many zones, multi-step) comes before LV-2/LV-3's captures proposing more than one
   area, and LV-8h defines one placement function for all writers.
7. **Order of work** (LV-1c approved for coding by the owner on 2026-11-13; the rest are specs until he says):
   LV-1c (native additions, then the owner's scans) → LV-2a (offline, on those scans) and LV-3s (independent) →
   LV-2b–d → LV-3 → LV-6p results to the RoomPlan window → LV-4 and LV-5b-s (list editors: they must ship before
   any capture proposes more than one area or a frame with an area) → LV-5a → LV-5d → LV-5b-d → LV-6b/6c → LV-7p →
   LV-7.
8. **Reviews (2026-11-13).** A software architect reviewed LV-1c, LV-2, LV-3s, LV-3 and LV-7 (6 blocking, 11
   should-fix); a building architect reviewed LV-4, LV-5a, LV-5b and LV-5d (4 blocking, 13 should-fix). All are
   applied in rev 2 of each spec; each spec ends with its review record.

### Decisions still open (§9)

- 1 (does LV absorb M8-11b and M8-15) — open; nothing depends on it yet.
- 3 (calibration data) — **decided by the owner, 2026-11-10: yes ("saklansın").** A DEBUG build may keep, on the
  owner's phone only, the per-cell height grid of a scan (5 cm cells with heights and counts, no image), so thresholds
  can be re-tuned without re-scanning. Limits for the LV-1 spec: DEBUG builds only, never uploaded, stored with the raw
  scan under its retention rule (last 10 scans, 14 days), deletable from Ayarlar → Ham taramalar, and absent from
  Release (release guard).
- 3b (N areas, polygon limits) — **decided by the owner, 2026-11-13: raise them well above any design need**
  ("birisi özel bir tavan ya da yer tasarımı yapmak isterse sınırdan dolayı yapamaz" olmasın). Safety caps only:
  32 raised areas and 64 ceiling areas per room, 8 holes per area, a vertex cap per room
  (`LV-4-multi-polygon-floors.md` §3, `LV-5b-bulkhead-beam.md` §3). Scan proposals keep their own smaller numbers.
- 4 (consent text) — open. Not needed for LV-3 (only confirmed room geometry is uploaded); needed before LV-6c
  uploads stair evidence for anyone but the owner.

### Order from here (owner-approved cross-plan order, 2026-11-10)

Source: `M9-cross-plan-review-2026-11-10.md` in the M9 worktree (commit ad492e1e), relayed by the M9 window with the
owner's words "bu sırayı onaylıyorum". Floors come before more ceiling work.

1. Finish LV-5e web (m2), because it is half done; then no more ceiling polish before floors.
2. **LV-1:** spatial 5 cm grid. Measure the horizontal registration **first** (distance of near-vertical depth points
   to the processed wall planes). Then LV-2 and LV-3 (with LV-3s).
3. **LV-4m, new: manual "raised side" tool.** Split the floor along a two-point line, mirroring LV-5c, so a two-level
   room can be drawn before the depth extractor exists. This pulls the polygon/split part of LV-4 forward (raised-area
   `polygon` and `split`, today rejected as `RAISED_POLYGON_UNSUPPORTED`). LV-FP already reads raised areas through one
   outline helper, so skirting follows.
4. Veto or confirm a RoomPlan `stairs` box when depth shows a flat floor under it. Turn the level candidate on in home
   capture with a confirm card, with the RoomPlan window (`homeUploader.ts` passes `level: null` today).
5. LV-6 and LV-7 as **suggestions** into P3's `StairParams` (total rise, footprint, direction). Riser count and type
   stay user choices.
6. Acceptance: the owner's salon as the first golden case, with tape-measured platform **edges** as well as heights,
   plus a false-step case (a flat room with a door sill and a sofa must give zero regions).

Expectation to state to the owner: about ±3 cm for large platforms, not a ±1–2 cm survey; region edges ±5–10 cm.

Why this order: both of the owner's salon scans saved one 1.99 × 0.99 m raised rectangle (0.35 / 0.40 m) next to the
balcony door, made from RoomPlan's `stairs` box. The real raised side of the salon is not represented, and nothing
measured from depth reaches a saved room yet. The LV-0b probe measured heights for the whole scan, not where they are;
the 15–45 cm band is also sofa-seat and table height.

Not assigned: floor zones (kitchen tile next to salon parquet), proposed as `floorFinishes: [{polygon, material}]`.

## Context

Field test 1 (`docs/tasks/mobile/M7-field-test-1-room-capture.md`) flattened a sunken area (came out as a 0.32 m
`stairs` box vs true 0.30 m), a stair hall (1.62 m `stairs` box), a bulkhead (`storage`) and missed a 10–15 cm tray
ceiling. RoomPlan gives no ceiling surfaces and reports level changes only as `stairs` boxes. M8-11 (merged) turns one
low stairs box into one wall-attached `raisedAreas` rectangle; M8-11b (sunken/free-standing/multiple), M8-15 (ceiling
analysis) and P3-6 (parametric stairs) are planned but unwritten. Goal: measure floor elevation changes, ceiling
steps/beams/soffits and stairs as real geometry (polygons + elevations + evidence), separate from the YOLOX-S product
detector (its 61 classes in `ml/detector-data/src/renoda_data/classes.json` contain no stairs/step/beam/ceiling class —
and should not: 2D boxes do not measure heights).

Owner answers (2026-10-30): M8-02 device probe has **never run on a phone**; first delivery = **detect + user confirms**;
a skippable ~20–30 s extra pass after the scan is acceptable if needed. Independent architect review applied (6
blocking items: final-mesh snapshot, channel C prerequisites, vertical alignment, re-basing, LV-3 representability,
`origin` preservation).

## 1. Current state (verified in code)

**Native capture** (`apps/mobile/modules/capabilities/ios/`)
- `RoomCaptureHost.swift`: `RoomCaptureView(frame:)` owns session/builder (l.99; DEBUG probe passes an un-run
  `ARSession()` l.72-73). `captureSession.run(RoomCaptureSession.Configuration())` l.350; `didUpdate` → `LiveRoomMailbox`
  l.491; final room from RoomCaptureView's built-in processing (`shouldPresent` l.495). Production stops with plain
  `stop()` (l.401, 408, 648), which **pauses the ARSession** — mesh cannot be read after stop. **No
  ARSessionDelegate, no ARMeshAnchor/ARPlaneAnchor, no depth reads, no ARWorldMap anywhere**; `sceneReconstruction` is
  only read (DEBUG) at `RoomFrameProbe.swift:168`.
- `RoomFrameTap.swift`: polls `arSession.currentFrame` at 2 Hz (max 3), never sets the delegate, single in-flight,
  thermal policy; `FrameSample` has pose, intrinsics, image, tracking, depth-availability booleans only.
- `RoomFrameProbe.swift` (DEBUG): setups `default | customSession | customSessionRerun`; records RoomPlan's
  configuration (`frameSemantics`, `planeDetection`, `sceneReconstruction`, video) and live-vs-processed wall drift;
  `probe.floors {y, area}`. Never run on device.
- `MultiRoomProbeHost.swift` (DEBUG, P3-1): own `ARSession` via `RoomCaptureView(frame:arSession:)` l.117,
  `stop(pauseARSession:false)` l.416, `RoomBuilder(.beautifyObjects)` l.492, `StructureBuilder` l.642. Results pending.
- `RoomCaptureSerializer.swift`: whitelist CaptureResult v2; floors serialized thin (transform, polygonCorners,
  confidence, story — **no identifier/dimensions/edges**, l.32-37); `stairs` category l.218; no USDZ, no CapturedRoom.
- Deployment target iOS 17.0 (`apps/mobile/app.config.ts:38`, podspec). Test device per handoff: iPhone 17 Pro only.

**Mobile JS** (`apps/mobile/src/capture/`)
- `normalizeCapture.ts:194-543`: keeps the **largest** floor only (`MULTIPLE_FLOORS` warning), one `floorY` mean,
  Y-rotation to longest edge, shift to min corner, ceiling = median wall height, objects `y = bottom − floorY`.
  `story`, sections, confidences, world→room transform are not uploaded.
- `levels.ts` (`deriveLevelCandidate`), `structures.ts` (`deriveRoomStructure`: bulkhead → one `ceilingAreas`),
  `hintThresholds.ts` (provisional 0.6 m / 0.05 m), `scanHints.ts` (`LEVEL_CHANGE`, `STAIRS`, `POSSIBLE_BULKHEAD`).

**Schema / API / editor**
- `packages/scene-schema/src/index.ts`: `RaisedAreaSchema` {id,x,z,width,depth,elevation>0} l.120-128,
  `CeilingAreaSchema` l.131, `CeilingFrameSchema` l.141, `RoomStructureSchema` (COLUMN|WALL, floor-to-ceiling) l.157,
  `CapturedObject.source/userCorrected` l.101-117; `schemaVersion: 1`, additive optional fields need no bump (l.11-12).
- Validators: `packages/scene-engine/src/raisedAreas.ts` (max 1, 0.02–1.00 m, headroom ≥ 1.8 m via `headroom.ts`),
  `ceilingAreas.ts` (max 1), `structures.ts`.
- API: `POST /api/v1/rooms/capture` → `CaptureRoomDto` (`apps/api/src/rooms/dto/room.dto.ts:385-446`, `@Allow()` +
  zod) → `rooms.service.ts` `buildDocument` 539-725 (re-anchor, validate), `update` 216-337 (`shiftIntoNewFrame`).
  `ceilingFrame` not accepted on capture. No provenance on areas/structures.
- Editor: `packages/scene-engine/src/extrude.ts` (raised/dropped/frame tops+risers 572-690),
  `apps/web/src/editor/three/RoomShell.tsx`, `FloorPlanView.tsx`, `sheets/DimensionsTab.tsx`.
- Home model (P3-0): `HomeLevel.elevation`, `HomeSpace.elevation`, `ConnectionKind.STAIR`, `ConnectionParamsSchema =
  z.strictObject({})` (`packages/scene-schema/src/home.ts:35`) — stair params blocked until P3-6.

**Constraints**: CON-12 (no camera images, no reconstructed mesh stored — derived numbers/polygons OK); raw scans
stay on device (14 days / last 10); deploy API first, new payload keys only when non-empty
(`captureFlow.test.tsx` strict key lists); RoomDocument changes coordinated with the M9 window; M8-00 item 6:
"lowest level is the base, the rest is raised" (so a sunken living room = base floor + raised rest; no `inverted` flag).

## 2. Apple API evidence (primary docs, fetched 2026-10-30 from developer.apple.com JSON)

Verified:
- `RoomCaptureSession.init(arSession:)` iOS 17; `init()` doc: "By providing your own ARSession… continue your app's
  existing AR experience". `arSession` property: "You may use this object to display your own AR experience."
- `stop(pauseARSession:)` iOS 17: `false` keeps the AR session running. Article "Scanning the rooms of a single
  structure": one continuous/relocalized ARSession gives a common coordinate space; StructureBuilder "support[s] rooms
  with varying floor heights and rooms that reside on different floors".
- `CapturedRoom.floors`, `story`, `sections`, `Surface.polygonCorners` ("nonuniform wall heights and floor shapes",
  local plane coords) — iOS 17. `Surface.Category`: floor, door, opening, wall, window — **no ceiling**.
  `Object.Category.stairs` abstract only: "an object that represents stairs" — **no tread/riser semantics**.
- ARKit: `sceneReconstruction` (iOS 13.4, LiDAR, check `supportsSceneReconstruction`) → `ARMeshAnchor` /
  `ARMeshGeometry` with per-face normals and `ARMeshClassification` (incl. floor, ceiling, table, seat, none); mesh "not
  intended to reflect in real time"; plane detection smooths the mesh. `ARPlaneAnchor.Classification` floor/ceiling.
  `sceneDepth` (iOS 14, LiDAR) with `confidenceMap` (less confident on reflective/absorbing surfaces).
  `ARFrame.anchors` lists tracked anchors "depending on session configuration". `WorldAlignment.gravity`: y parallel
  to gravity. `ARSession.run` on a running session "transitions immediately", keeps tracking/anchors by default.

**Not established by docs (must be measured):** which configuration RoomPlan runs internally; whether mesh/depth/planes
are present in RoomPlan's session; whether re-running the session with added `sceneReconstruction`/`sceneDepth` during a
RoomPlan scan is safe; whether taking over `arSession.delegate` is safe (assume **not**; keep polling). Developer
forum/third-party claims are not used as evidence.

## 3. Recommended architecture

```
RoomPlan scan (unchanged) ──► LevelSampler (polls currentFrame, never the delegate)
                                 │ channel chosen by LV-0 gate: A mesh | B depth | C post-scan pass | D none
                                 ▼
                        HeightGrid (gravity-aligned 2D grid, numbers only, bounded memory)
                                 ▼  at Done (utility queue)
                        LevelExtractor → ArchitectureResult (polygons, elevations, evidence, unknowns)
                                 ▼  aligned live→processed (rigid fit, existing helper)
           CaptureResultV2.architecture (optional, versioned) → raw scan store (device)
                                 ▼
           normalizeCapture → candidates → review screen (confirm/edit) → existing room schema → API → editor
```

**Channels (fallback order, decided by LV-0 data, not assumed):**
- A. RoomPlan's own session already exposes `ARMeshAnchor`s in `currentFrame.anchors` → take **one capped snapshot of
  the final mesh just before `stop()`** (ARKit moves/rebuilds anchors on drift correction, so accumulating a grid during
  the scan would double-count surfaces). Live polling only counts anchors/faces to drive coverage hints. Copy vertex/
  face/classification buffers on main within a measured time/memory cap, process off-main, never retain ARFrame.
- B. No mesh but `sceneDepth` present (default or via the `customSessionRerun` path proven harmless) → depth becomes
  another `RoomFrameTap` consumer (shared 2 Hz budget, single in-flight; no second poller; no depth buffer held past
  one tick); back-project high-confidence pixels with the same frame's intrinsics + camera transform. Because depth is
  per frame (not refined), samples are keyed by frame pose and re-registered with the final alignment (below).
- C. Neither available/safe during the scan → **requires switching production to the own-ARSession path**
  (`RoomCaptureView(frame:arSession:)` + `stop(pauseARSession:false)`, today only proven in the DEBUG P3-1 probe), then
  re-running the same session with our `ARWorldTrackingConfiguration` (sceneReconstruction / sceneDepth / horizontal
  planes) for a skippable ~20–30 s guided pass (owner accepted 2026-10-30). Risks to measure: RoomPlan processing
  running concurrently (CPU/heat), mesh dropped when the config changes. Continuity is verified **without adding
  anchors to RoomPlan's session**: compare post-pass vertical mesh/planes with processed CapturedRoom walls (cm
  residual) and the floor plane Y with RoomPlan floor Y.
- D. Nothing usable → current M8-11 path (stairs box + user input) remains; the review screen asks for height.
- Gate F thresholds are written in the LV-0 spec before the device run (RoomPlan instruction/frame-gap change vs
  baseline, snapshot copy time on main, peak memory, thermal state), so the channel choice is mechanical.

**Extraction design (Swift, pure-math core in a Foundation-only file like `CaptureUtilities.swift`, host-testable):**
- Frame of reference: ARKit world (gravity Y, metres). Samples carry frame timestamp + pose; skip frames whose tracking
  is not `.normal`. Mesh anchors use `anchor.transform` × vertex; **face normals computed from triangle vertices** (the
  `normals` source is per-vertex, not per-face).
- Grid: built once from the final snapshot (channel A/C) or from pose-keyed depth samples (B). XZ cells (size a
  calibration parameter; start candidate ~5 cm), per cell separate robust stats for up-facing (n·ŷ ≥ cosθ) and
  down-facing samples: median height, MAD, count, observed flag. Bounded by the RoomPlan wall footprint + margin; fixed
  memory cap. A RoomPlan restart / tracking loss (B5) invalidates the snapshot/grid.
- Elevation clustering: weighted 1D mode finding (kernel density) on up-facing cell heights → level set; levels merged
  when closer than k·noise (k, noise calibrated per device in LV-1). Base floor cross-checked with RoomPlan floor Y.
- Regions: connected components per level (4/8-connectivity) → polygon via marching squares + simplification, holes
  kept; optional snap to room axes (from normalizer rotation). Output real polygons, not boxes.
- Vertical evidence: riser = near-vertical samples whose height span matches the gap between adjacent levels along the
  shared boundary; boundary marked `observed`, `inferred` or `unknown`.
- Furniture rejection (layered, each recorded as evidence, none a sole veto): RoomPlan object footprints (beds,
  tables, sofas…) and mesh classes `table`/`seat` count **against** a region but do not delete it (field test 1
  labelled a bulkhead `storage` and a sunken area `stairs`); **walkability**: a level must connect to the base via a
  riser ≤ a calibrated max (≈ 0.45 m starting value) or a chain of steps — rejects kitchen counters/built-ins; floor
  observed beneath a surface is positive evidence of furniture only (its absence proves nothing); minimum area;
  validator ranges (0.02–1.00 m raised, headroom 1.8 m) as plausibility, not detection.
- Ceiling: same on down-facing samples → main ceiling level, lower ceiling regions (bulkhead/soffit = area region;
  beam = elongated region, aspect-ratio rule calibrated) and tray steps (ring region along walls → `ceilingFrame`).
- Coverage/confidence: per region observed-cell fraction, boundary observed fraction, sample count, MAD → confidence
  HIGH/MEDIUM/LOW by calibrated rules; unobserved cells form `unknownRegions` (never filled in silently).
- Small thresholds: below a calibrated minimum detectable height (from LV-1 noise data) level changes are reported as
  `belowResolution` (e.g. door sills) — no accuracy promise until measured.
- Alignment: live session coordinates vs RoomPlan's processed room may differ (M8-02 rationale). Horizontal: reuse
  wall matching + `fitRoomWalls` (`CaptureUtilities.swift:252-278`) for **yaw and X/Z only**. Vertical: offset = base
  mesh floor level − RoomPlan floor Y (the helper's Y, a mean of wall-centre differences, moves with wall-height edits
  and is not used). If < 2 walls match (fit returns nil) or the residual exceeds a gate, the architecture block is
  marked `unaligned` and its regions are not offered automatically. Residuals recorded.
- Multi-room/storey: in the P3-1 shared session all rooms share world Y; per-room levels feed `HomeSpace.elevation`
  suggestions and `HomeLevel` clustering in P3-2 (no extra capture work).

**Single level change vs stairs:** a step/threshold/platform = two (or few) large regions joined by one riser. A stair
= RoomPlan `stairs` box used as ROI + inside it ≥ 3 small up-facing regions at roughly regular rise with risers
between, monotone along one direction. Required evidence per tread: observed horizontal patch (≥ calibrated area) and
a riser height; output `StairEvidence {roiBox, direction, treads[{elevation, polygon, observed}], risers, totalRise,
riseMean/SD, runMean/SD, connectsLevels}`. If treads are not individually observed (typical for long flights or
occluded stairs), output only total rise (from the two floor levels) and box, with step count marked `estimated` for the
user to correct (P3-6 presets). Never fabricate per-tread geometry.

## 4. Data contracts

- **Native → JS:** `CaptureResultV2.architecture?: { version: 1, frame: 'arkitWorld', units: 'm', channel:
  'mesh'|'depth'|'postPass', analysisVersion, gridCell, noise: {floorMadCm, ceilingMadCm}, alignment: {rmsCm,
  yawDeg, applied}, floorLevels[], ceilingLevels[], regions[{id, surface:'floor'|'ceiling', levelId, elevationY,
  polygon:[[x,z]], holes, areaM2, coverage, boundary:{observed,inferred,unknown}, confidence, evidence[]}],
  risers[], stairs[StairEvidence], unknownRegions[] }`. Numbers/polygons only (CON-12); no mesh, depth, image.
  Swift encoder whitelist + JS type in `types.ts` + contract test in `captureV2Contract.test.ts`.
- **Raw scan store:** saved unchanged with the scan (on device), so later analysis versions can re-run normalization.
- **Normalizer:** transforms polygons with the existing θ/min-corner/floorY; produces `LevelCandidate[]`/
  `CeilingCandidate[]` with confidence; replaces stairs-box-only logic in `levels.ts` when `architecture` is present
  (stairs-box path kept as fallback). **Re-basing:** if the base becomes the lowest substantial level (M8-00 item 6,
  sunken room), `floorY` (`normalizeCapture.ts:215`) changes and object y (l.484), window sills (l.351) and
  `ceilingHeight` (median wall height, l.286) are all re-based consistently, then headroom re-checked. In LV-3 this
  only applies when the resulting raised region is representable (below); otherwise base stays RoomPlan's floor.
- **LV-3 representability:** `LevelState` (`levels.ts:8-16`) is wall-attached. LV-3 offers a region only if it is
  wall-attached and close to its bounding rectangle (fill-ratio rule, calibrated); otherwise the review shows
  "ölçüldü, henüz çizilemiyor" with the measured height and keeps it in the raw scan for LV-4 — never silently snapped
  (e.g. a sunken centre makes the raised rest a ring).
- **Room schema (narrow, additive, coordinated with M9 + editor owners; no `schemaVersion` bump):**
  - LV-3: `RaisedArea` and `CeilingArea` gain optional `origin?: { source: 'SCAN'|'USER', confidence:
    'HIGH'|'MEDIUM'|'LOW', scanElevation?: number, analysisVersion: number }` (also lands on ceiling areas since
    `CeilingAreaSchema = RaisedAreaSchema`). **Server rule** in `rooms.service.ts update`: if x/z/size/elevation differ
    from the stored area, `source` becomes USER and `scanElevation` is kept — robust even though
    `DimensionsTab.tsx:139,210,317` rebuilds areas from a draft (web change to carry `origin` included in LV-3 too).
    Capture DTO accepts `ceilingFrame` (today `rooms.service.ts:208` passes undefined). Deploy API first (old zod
    `z.object` would silently drop `origin`).
  - LV-4: optional `polygon?: [x,z][]` on raised/ceiling areas (x/z/width/depth remain the bounding rect so old readers
    still work), validator max count 1 → N (N decided with editor owner), non-overlap; `buildDocument`/`update`
    re-anchoring and `shiftIntoNewFrame` must shift polygons; extrude/plan/DimensionsTab render polygons.
  - Beams: narrow dropped `ceilingAreas` strips (reuse) rather than a new structure kind.
  - Stairs: `StairEvidence` stays in the raw scan until P3-6 defines `ConnectionParamsSchema` for STAIR; P3-6 consumes it.
- Units metres on the wire, cm in UI (existing rule). Room frame per CON-07 (`scene-schema/src/index.ts:8-9`).

## 5. Product flow (Turkish copy written in the spec)

- During scan: only RoomPlan instructions plus at most one coverage hint when a candidate region's boundary is
  unobserved (e.g. "Basamağın kenarını da tarayın", "Telefonu tavandaki çıkıntıya doğru kaldırın"). Live hints only if
  channel A/B works live; otherwise the hint appears as a post-scan "bu alanı tekrar tarayın" suggestion.
- Channel C only: short guided extra step after Done ("Basamakları ve tavanı gösterin", skip allowed).
- Review screen: plan sketch highlighting each found level change ("Zeminde 18 cm yükseklik farkı bulduk") with
  Doğru / Düzelt (height cm, wall/edge as in M8-11) / Kaldır; LOW-confidence items default off (M8-10/11 pattern);
  unknown areas shown as "ölçülemedi". No technical terms (mesh, grid, confidence) in the UI.

## 6. Validation protocol

- Corpus (owner-consented homes, geometry only): flat floors (FP control), rugs, beds/tables/low furniture (FP), single
  step 10–20 cm, platform, sunken area, door threshold 1–3 cm, tray ceiling, bulkhead, beam, sloped ceiling, straight/
  L stairs (open & closed risers), reflective floors (polished tile, glass), dark/low-texture surfaces, heavy occlusion.
  ≥ 3 scans per case, varying operators/paths; on iPhone 17 Pro (only authorized device; results not generalized to
  other LiDAR devices until tested).
- Ground truth: laser distance meter + spirit level/tape at marked points (step heights, ceiling drops, tread
  rise/run, region edge positions relative to two walls), recorded in the existing golden `manifest.json` format
  (`apps/mobile/src/capture/__fixtures__/roomplan/README.md`), extended with level/ceiling/stair fields.
- Metrics: per-region detection precision/recall (match by polygon IoU, threshold set in LV-1), elevation abs error
  (median/p90, cm), boundary error (mean edge distance, cm), stair: tread count exact-match rate, rise/run error;
  furniture FP per room; unknown-area rate.
- Parity: native `architecture` → normalized → API saved → reloaded → editor geometry, round-trip test at mm tolerance
  (Jest fixtures + API e2e on `keyif_roomplan_e2e` + web render check).
- Performance on device: RoomPlan frame-gap/instruction behaviour vs baseline (no regression), CPU, peak memory,
  thermal state timeline, energy (Instruments), Done-to-review latency.
- Provisional acceptance (to be replaced by calibrated numbers after LV-1; listed only as starting targets): no RoomPlan
  regression; floor level changes ≥ minimum detectable height: recall ≥ 0.9, ≤ 1 false region per 10 flat rooms,
  elevation error median ≤ 1.5 cm / p90 ≤ 3 cm; extraction ≤ 2 s at Done; peak extra memory ≤ 150 MB; no thermal
  escalation beyond the baseline scan.

## 7. Milestones (each: spec → architect review → sub-agent implementation → reviewers → checks → local commit)

| ID | Content | Modules | Gate/output |
|---|---|---|---|
| **LV-0a** M8-02 QA | Run the existing M8-02 probe **unchanged** on the phone (default/customSession/customSessionRerun) | none (owner run) | Baseline: RoomPlan config, depth availability, frame gaps |
| **LV-0b** feasibility (DEBUG) | Extend `RoomFrameProbe`: live anchor/face counts (cheap), plane anchors by classification; **final pre-stop mesh snapshot** stats (anchors, faces, copy time on main, memory, classification histogram once); `postPass` setup for channel C (own session, `stop(pauseARSession:false)`, re-run; continuity via wall/floor residuals vs processed room, no added anchors). Numbers only. | `RoomFrameProbe.swift`, `RoomCaptureHost.swift` (DEBUG), `CapabilitiesModule.swift`, `types.ts`, probe contract test, release guard | Owner phone run. **Gate F (numeric thresholds in spec): channel A/B/C/D.** |
| **LV-1** calibration capture (DEBUG) | `LevelSampler` + `HeightGrid` on the chosen channel; DEBUG export of grid stats (heights/counts only) + ground-truth manifest fields | new `LevelSampler.swift`, `HeightGrid.swift` (pure), tests in `modules/capabilities/tests/` | Corpus scans → noise, min detectable height, grid size, thresholds |
| **LV-2** floor extractor | Clustering, regions/polygons, risers, furniture rejection, coverage/confidence, alignment fit; `architecture` block (floor only) | `LevelExtractor.swift`, `RoomCaptureSerializer.swift`, `types.ts`, contract tests | Offline replay on LV-1 dumps meets provisional floor criteria |
| LV-3s schema/API (parallel to LV-1/2) | `origin` on areas + server USER-flip rule, capture accepts `ceilingFrame`; existing M8-11 stairs-box candidates tagged `SCAN` | `scene-schema`, `room.dto.ts`, `rooms.service.ts`, `DimensionsTab.tsx`, tests | API deployed before app |
| **LV-3** first delivery: floor | Normalizer candidates + re-basing rule, representability check, review UI (detect+confirm), map to single wall-attached `raisedAreas` | `normalizeCapture.ts`, `levels.ts`, capture review screen, `captureFlow.test.tsx` | Field acceptance + parity round-trip |
| LV-5a tray ceiling | Down-facing extraction → whole-room `ceilingFrame` (no polygon/multi-area needed; fixes field-test miss) | extractor, normalizer, `structures.ts` | Corpus tray cases |
| LV-4 multi/polygon floors | `polygon`, N areas, rings/sunken centre, editor rendering | `scene-schema`, `scene-engine` (raisedAreas, extrude), web `RoomShell`/`FloorPlanView`/`DimensionsTab`, API re-anchoring | Editor-team + M9 sign-off |
| LV-5b bulkhead/soffit/beam | `ceilingAreas` N/polygon (beams as narrow strips) | extractor, normalizer, scene-engine `ceilingAreas` | Corpus ceiling cases |
| LV-6 stairs evidence | `StairEvidence` in ROI of RoomPlan stairs box; hand-off to P3-6 params | extractor, `types.ts`; P3-6 owns schema | Tread-count/rise metrics |
| LV-5c-m diagonal ceiling step (manual) | `CeilingArea.polygon?` + `split?` (two room-space points on the step line + low side; server re-derives the region), outline helper, validation, extrude, server recompute, web "Çapraz basamak" tool, mobile plan render. Spec `LV-5c-diagonal-ceiling-step.md`. Owner request 2026-11-01. | `scene-schema`, `scene-engine` ceilingAreas/extrude/mountRules, API rooms, web DimensionsTab/FloorPlanView, mobile FloorPlanCanvas | **No LV-0 dependency**; editor + M9 window coordination (shared schema); owner's home as acceptance case |
| LV-5c-d diagonal step detection | Non-axis ceiling region boundary → `split` candidate in review | extractor, normalizer, review | After LV-0a/0b, LV-1, LV-2 (ceiling) |
| LV-5e sloped ceiling transition (manual) | Owner clarification 2026-11-10: the home's ceiling step meets the main ceiling along an **inclined face**, not a vertical riser (LV-5c draws a vertical riser, read as a box). Both shapes are needed: (1) **chamfered transition** — flat lowered band, then an inclined face up to the main ceiling; (2) **fully sloped ceiling** — no flat band, a plane rising from the wall top to a line (attic-like). Applies to rectangle and diagonal (`split`) areas. Spec to write: `LV-5e-sloped-ceiling-transition.md` (ceiling elevation becomes piecewise-linear across the transition; `ceilingElevationAt`, mountRules, headroom, extrude inclined face, editor input, schema additive). The owner's home tape case moves here from LV-5c. | `scene-schema`, `scene-engine`, API rooms, web DimensionsTab/FloorPlanView, mobile plan | **No LV-0 dependency** (manual); detection later via LV-1/LV-2 down-facing slope evidence |
| LV-FP wall floor profile | Derived `floorProfileAlong` (+ wall and structure-face wrappers) and `stepEdges` in scene-engine: floor height along walls/structure faces (FLAT/STEP now from raised areas; SLOPE/STAIR/UNKNOWN spans for ramps and P3-6 stairs). Spec `LV-FP-wall-floor-profile.md`. | `scene-engine` (pure + tests) | **No LV-0 dependency.** Consumed by Katalog v2 skirting presets (ClickUp z8tj1hpght) |
| LV-7 multi-room levels | Feed P3-2 home-level clustering and `HomeSpace.elevation` suggestions from shared session | P3-2 code | P3-1 results |

**Cross-team dependency (2026-11-01):** sloped/stepped skirting (Katalog v2, z8tj1hpght) consumes LV-FP's
`wallFloorProfile`/`structureFaceFloorProfile`/`stepEdges`; LV owns the profile, Katalog v2 owns `baseboardGeometry` changes and presets. Raised-area
polygons (LV-4), ramps and P3-6 stairs feed the same profile later without changing the interface.

Minimum useful first delivery: **LV-0a/0b → LV-1 → LV-2 → LV-3 (+LV-3s)**: floor only, one confirmed wall-attached
raised area per room, measured not guessed, with provenance. Then LV-5a (tray ceiling), LV-4, LV-5b, LV-6 stairs.

## 8. Risks

- RoomPlan session may expose neither mesh nor depth, and re-running its configuration may break RoomPlan → channel C
  or D; plan already branches on LV-0.
- Polling anchors/mesh may cost CPU/memory and hurt RoomPlan; mitigated by thermal policy, low rate, bounded grid.
- Live→processed drift in RoomPlan output; mitigated by rigid fit, residual recorded, gate if residual too high.
- Single test device; results not generalized.
- Shared schema owned by editor/M9 windows; additive optional fields only, coordinated.
- B5 (silent restart after inactive) invalidates the snapshot/grid → reset on session restart / tracking loss.
- Ceiling coverage: users rarely point the phone up; 10–15 cm tray steps may sit near the noise floor.
- Thermal escalation on long scans if A/B add work; rugs/door sills likely below resolution (reported as such).

## 9. Open decisions (owner/team)

1. Scope naming: this plan absorbs M8-11b (floors) and M8-15 (ceilings) and supplies P3-6 stair evidence — OK?
2. ~~Channel C extra pass~~ — decided 2026-10-30: acceptable, skippable.
3. Calibration data: may LV-1 keep a DEBUG-only, on-device, thinned point sample (position, normal, class — no image)
   for the owner's own corpus so thresholds can be re-tuned without re-scanning? CON-12 forbids storing reconstructed
   mesh, so this needs an explicit owner decision; without it every tuning change means re-scanning.
3b. LV-4 limits: max number of raised/ceiling areas per room and polygon support — editor owner decision.
4. Should derived level geometry be named in the consent text (CON-12 allows derived numbers; consent wording is the
   team's call)?

## Verification of this plan's later implementation

- Per milestone: mobile `pnpm --filter mobile lint typecheck test` (Jest incl. `captureV2Contract`, `captureFlow`,
  `captureLevels`, new extractor fixtures), Swift host tests in `apps/mobile/modules/capabilities/tests/` + release
  guard, scene-schema/engine tests, API unit + e2e on `keyif_roomplan_e2e` (Redis DB 13, environment overrides), web editor check on 5383.
- Device: owner runs LV-0 probe and corpus scans on the iPhone 17 Pro; results recorded in `LV-0-results.md` /
  `LV-1-calibration.md` before thresholds are fixed.
