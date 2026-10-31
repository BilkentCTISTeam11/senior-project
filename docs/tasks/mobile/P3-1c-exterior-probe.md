# P3-1c — exterior capture probe: ARKit world tracking around the house (dev-only)

Status: spec **rev 3** (plus the implementation-review notes in §0), 2026-10-31. Rev 1 had an architect review (APPROVE WITH CHANGES: 15 findings plus 8 code
corrections), and rev 2 a re-review (APPROVE WITH CHANGES: 9 items). All are applied (changelog §0, mapping §17). Parent: [P3-00-vision.md](P3-00-vision.md), "Decided
(owner, 2026-10-31)", order of work step 1. Builds on [P3-1-multi-room-probe.md](P3-1-multi-room-probe.md),
[P3-1b-probe-fixes.md](P3-1b-probe-fixes.md) and [P3-1-results.md](P3-1-results.md) (§3b tape, §3c run 2).
Production context: [P3-2-multi-room-capture.md](P3-2-multi-room-capture.md). Paths are under `apps/mobile/` unless
stated. Line numbers are at `b11458b4`.

## 0. Changelog
**Implementation review (2026-10-31, CHANGES REQUESTED, applied; verification in [P3-1c-verification.md](P3-1c-verification.md)):**
- Owner decision: the glazed garden porch is the new room chip **Giriş** (`entrance`); the Mac script treats it as the
  porch (§8.3, §10, §11 step 2.10). `--porch-room <index>` overrides the name.
- The footprint comes from the loop segment only; later-segment facade and door taps are cross-segment checks (§8.3).
  A repeat refers to the nearest original tap of its label in the run.
- An unknown thermal state is recorded as `unknown` and never ends the run. Critical thermal now ends **room-only runs
  too**, so ANE thermal curves of P3-1c runs are not comparable with P3-1b runs that continued at critical.
- A changed session delegate after attaching the overlay ends the run with reason `overlayRefused` (the probe never sets
  the delegate).
- Room frame metrics add `planeAnchorsPreRun` / `planeAnchorsPostStart`; raycasts run inside `autoreleasepool`.
- The run-start gate applies only to exterior-first runs (§4.3); the dev screen shows refusals and `overlayRefused` as
  text.
- The optional far-aim L baseline tap is exempt from the 6 m cap (ray kept, hit distance recorded).
- `afterExteriorGate.roomPlanCode` is null without an error; a didStartWith after the timeout is `lateDidStartSeconds`.
- The Mac path length uses the phone's gap-scaled 5 m jump rule and counts jumps.

**rev 3 (2026-10-31), after the re-review:**
- **R1, battery and thermal gates:**
  - at run start, battery ≥ 80 % and thermal nominal/fair;
  - later segments need battery ≥ 25 %;
  - serious thermal is allowed with a warning; critical ends the run;
  - a cool-down pause is added to §11 (§4.3, §10, §11, §15).
- **R2, world alignment:** a nil configuration or `.gravity` is accepted, through the new pure
  `probeExteriorPreconditions` with tests (§4.3, §12).
- **R3, line targets** (Kat hattı, Çatı kenarı):
  - a section solve for h and e in the plane normal to the fitted facade line;
  - the second position steps back ≥ 3 m from the facade;
  - point triangulation stays for point targets (H0 at a pillar top);
  - the synthetic test aims at points 2 m apart along the edge (§8.2, §10, §11, §12.3).
- **R4, chain:**
  - each link is yaw plus translation, with |Δyaw| ≤ 1° set to 0 on RoomPlan links (otherwise applied and flagged);
  - `linkYawDegrees` is recorded;
  - the chain runs over all room entries in start order, rescans and failed or discarded rooms included;
  - a broken link marks every later item `chain: "broken"`, with fallback to `footprintFit` (§4.2, §8.3, §14, §12.3).
- **R5, new gate S2:** `structureAlignment` residuals over non-stair rooms, median ≤ 15 cm, max ≤ 30 cm, G yaw spread
  ≤ 1°.
  - A1/A2 via `structureAlignment` gate the same-session path; via `footprintFit` they gate only the separate pass.
  - `chainVsHidden` is informational (§13, §14).
- **R6, baseline walk:** tap 0 from within 1.5 m, walk, tap L from within 1.5 m; optionally L again from the 0 end
  (§7, §11).
- **R7, `mergeMovement`:** v3 rows carry the signed `fit` (`probeFitJSON`) next to `structureRoom`. The Mac script only
  applies the fits, with a parity test. The §8.3 claim of stored matched walls is corrected (§8.3, §12).
- **R8, outer walls and facade groups:**
  - normals are oriented away from the room centroid before the outer-wall test;
  - facade-group rejection runs only after `structureAlignment` (same-session path) and is recorded in
    `rejectedGroups` (§8.3, §15).
- **R9, editorial:** one run length (about 60 min, plus cool-down); Q2/Q3/Q5/Q9 marked closed (§16); this entry.

**rev 2 (2026-10-31), after the architect review:**
- **New §3, run 2 desk check.** RoomPlan resets the ARKit translation at every `captureSession.run` and keeps the
  heading. The hidden `referenceOriginTransform` translation is the same shift chain that the probe's own public poses
  give. Against StructureBuilder it disagrees by more than 30 cm on 2 of 23 rooms, both stairs, so it is **out** as an
  alignment method and stays only as a cross-check.
- **§4 rewritten on that basis.**
  - Same-session alignment is the public pose chain plus StructureBuilder (`structureAlignment`), checked by
    `footprintFit` and the door.
  - The configuration copy is corrected: RoomPlan's type is `ARRoomCaptureConfiguration`.
  - The session handle is `captureView.captureSession.arSession`.
  - The M8-02 precedent is worded correctly.
- **Scope, option B.** The phone records raw taps, planes and anchors plus live and end-of-segment values only. All
  geometry and alignment metrics move to a Mac script, `tools/p3/exterior_analysis.py` (§8).
- **Run B cut.** `upperPlanes` and `lightHint` are deferred.
- **Accuracy reference: a ground baseline tape** (`Ölçü bandı`, early and late). F1 = baseline error ≤ max(1.5 %, 5 cm).
  The facade tape is optional (F1f, max(2 %, 10 cm)). §14 covers the no-facade-tape case.
- **Footprint:** one fitted line per facade from ≥ 2 base taps; corners at line intersections. G2 is measured to the
  fitted line, and its tape is taken from inside the balcony.
- **Height:**
  - two-ray triangulation is primary;
  - `facadeRay` and the raycasts are recorded as cross-checks;
  - new label **Kat hattı** for slab and balcony edges, with known heights 305.5 / 596 / 892 cm plus a taped ground
    step;
  - the roof edge is informational;
  - raycast order fixed for far targets.
- **Door alignment:** yaw from the footprint edge against the RoomPlan wall that holds the door; position from the door;
  normal offset from a taped reveal depth. A3 is informational (≈ 25 cm / 2°); the gate is A1 + A2.
- **Drift:**
  - per 10 m only, no 30 cm cap;
  - `anchorShiftCm` and anchor positions are primary;
  - F1/F2/G1 are computed from both raw taps and anchors;
  - a D3 noise step is added to the protocol.
- **Copied configuration:** `sceneReconstruction = []`, `environmentTexturing = .none` (originals recorded).
- **Segment start rules:**
  - gravity alignment is required;
  - start only at nominal/fair thermal and battery ≥ 80 %;
  - auto-end at `.critical`;
  - `ARPlaneAnchor` and the probe's named anchors only;
  - detector off for run A.
- **Entry and gates:**
  - entry: "hold still" prompt, taps blocked until tracking is normal, `entryGapMs` and `framesAdvancingAfterRun`;
  - per-room `afterExteriorGate`: a 5 s `didStartWith` timeout plus the error code.
- **Overlay:** behind a dev toggle; delegate identity compared before and after; detached before the next room, with a
  frame-advance check.
- **`probeFrameVerdict` / `probeFrameDiagnosis`** get a `hasPreRun` change so room 0 can be judged after an exterior
  segment.
- **Protocol:**
  - crosshair and button only (touch-to-add disabled);
  - farthest standoff;
  - the ground-level storey;
  - E0 as its own short session;
  - one room after the second exterior segment;
  - about 60 min.
- **CON-12 and the run file:**
  - anchors are looked up by name;
  - planes more than 3 m from the facade taps are dropped;
  - realistic size about 1–1.3 MB;
  - persist debounced;
  - run files are never committed;
  - JS comment at `multiRoomProbe.ts:39`.
- **Worst-case design for pending owner answers** (first pass of rev 2: partial walk-around, flat roof, no pool),
  superseded by the home facts below.
- **rev 2, home facts** (owner walkthrough video, [P3-1-results.md](P3-1-results.md) §3d). Q1, Q7 and Q8 are closed:
  - **Q1:** a full walk-around is possible, so loop closure (D2) becomes a gate.
  - **Q7:** there is no pool. The Havuz label stays in the product list but is unused in run A.
  - **Q8:** the roofs are pitched with gables and eaves. The roof edge is the eave line and is informational; height
    rests on Kat hattı.
- **Slope.** The street side meets the ground at storey 1, the garden side at storey 2. Consequences:
  - every facade group, Kat hattı read and ground step names its **side** (Sokak / Bahçe / Yan);
  - heights are referenced per side;
  - A1/A2 compare each side with the storey that meets the ground there;
  - the ground step is taped per side.
- **Car-port clear height** under the rounded balcony becomes the direct height check H0, still subject to Q4.
- **Base taps exclude** the cantilevered rounded balcony and glazed bays, the exterior stairs and the retaining wall.
- **Shared door:** the garden entrance (porch outer door).
- **Winding stairs:** they are excluded from every alignment fit.

**rev 1 (2026-10-31):** first draft.

## 1. Purpose
The owner decided (2026-10-31) that a customer captures the home, the garden and the exterior, in either order, and that
the exterior uses ARKit world tracking without RoomPlan. Run 2 confirmed that RoomPlan cannot capture open areas
(results §3c, "Gardens"). Before an exterior step goes into the home capture (P3-9 brought forward), this probe measures
on the owner's 4-storey home whether ARKit alone gives:
- **(a)** the building footprint, the facade lengths and a building height;
- **(b)** garden and car-port outlines from corner taps (the owner's home has no pool; the label stays for other
  homes);
- **(c)** an alignment with the RoomPlan interior rooms good enough to place the rooms inside the footprint.

**The owner's home** ([P3-1-results.md](P3-1-results.md) §3d):
- **Slope:** it stands on a slope. The street side is at storey 1 (a car port under a rounded balcony cantilevered on
  pillars, and a retaining wall to the street). The garden side is at storey 2 (a glazed entrance porch, terraced
  lawns).
- **Facades:** they mix stone cladding and render, with cantilevered glazed bays and exterior stairs along the house.
- **Roofs:** pitched, with gables and eaves.
- **Interior stairs:** helical with winders.
- **Walk-around:** a full one is possible.

It also decides whether the exterior can share the RoomPlan session, before or after the rooms, and names the
alignment P3-9 would use (§14). It ships nothing to users.

## 2. Hard rules
- **DEBUG only.** Same rules as P3-1 §2 and P3-1b §2.
  - New native code goes in the already-wrapped `MultiRoomProbeHost.swift` and `MultiRoomProbeMath.swift` (both start
    with `#if DEBUG`, `MultiRoomProbeHost.swift:1`), or in a new `#if DEBUG` file `MultiRoomExteriorProbe.swift`.
  - Bridge options are parsed in the DEBUG `startMultiRoomProbe` (`CapabilitiesModule.swift:286-300`), which is
    registered in the DEBUG block at `:219-235`.
  - `MultiRoomProbeReleaseGuardTests.py:13-17` gains the new file in `PROBE_FILES` and
    `probeExterior|ExteriorProbe|exteriorSegment` in `PROBE_REFERENCE`.
  - The Release `nm` / `strings` scan is repeated (0 probe symbols).
  - The JS entry stays behind the probe card (`src/app/dev/multiroom.tsx`) and `__DEV__`
    (`src/capture/multiRoomProbe.ts:57`).
- **CON-12, numbers only.**
  - Never stored, logged or sent: camera image, depth, `ARFrame`, mesh, plane boundary polygons, feature points,
    `ARWorldMap`, USDZ, texture.
  - Stored: rounded positions, angles, extents, counts, states and times.
  - Frame reads stay inside `autoreleasepool`, as in `readCamera` (`MultiRoomProbeHost.swift:487-500`). No `ARFrame`
    or `ARAnchor` object is retained by the probe past the reading function.
- **Probe-added anchors.**
  - During an exterior segment the probe adds plain `ARAnchor(name: "p3c-<run>-<tap>")` objects to the session (§6.3).
    They live **in the session**, not in the probe.
  - The probe keeps only the names. It finds the anchors again by name in `currentFrame.anchors` and removes them,
    looked up by name, before the segment ends.
  - No anchor is added while a `RoomCaptureSession` runs (LV-0b rule).
- **The session delegate is never set or replaced** by the probe (P3-1 rule, `MultiRoomProbeHost.swift:13`). RoomPlan
  may own it, so the probe compares identity, not nil (§5.3).
- **Nothing leaves the phone automatically.** The run file goes to `Application Support/dev-multiroom/`: excluded from
  backup, `.complete` protection, atomic writes (`MultiRoomProbeStore.swift:12-44`). Export only by the owner's Share
  tap.
- **Run files are never committed.** They hold the owner's home geometry. The Mac script (§8) reads them from outside
  the repository and refuses to write inside it.
- **No location.** No CoreLocation, GPS or compass heading. The world alignment must be `.gravity` (§4.3). No address or
  geodetic coordinate exists anywhere in the file.
- **No new dependencies.** ARKit, SceneKit (overlay toggle only), UIKit and Foundation on the phone; Python 3 standard
  library on the Mac.
- **No production change** (`RoomCaptureHost.swift`, `HomeCaptureHost.swift`, `RoomFrameTap.swift`).

## 3. Run 2 desk check (2026-10-31)
**Input.** Run 2 (`yesiltepe-run2.json`, v2, 24 room entries: 23 inputs plus the room-1 rescan). Read on the Mac with
`python3 -I` from the session scratchpad. It is not committed, and only aggregates are quoted. Run 1 is v1 and has no
frame data.

**(a) Frame diagnosis.**
- `sharedFrame: false`.
- Verdict counts over the 23 inputs: `sessionReset` 18, `unknown` 2, `world` 1, `both` 1, `undetermined` 1 (room 0).
- `continuityCm` over rooms 1–23: min 22, median 314, max 1193 cm.
- `continuityYawDegrees`: median 0.35°, max 4.21°.
- Every `postStart` position lies within 2.6 cm of the origin.

**Reading:** every `captureSession.run` moves the ARKit origin to the device and **keeps the heading** (gravity
alignment, yaw continuous). It is a translation-only reset, and the probe's preRun/postStart pair measures the shift.

**(b) Session identity.**
- `sameARSession` is true in 24 of 24 rooms.
- `arConfiguration` is `{type: "ARRoomCaptureConfiguration", worldAlignment: "gravity"}` in 24 of 24.
- `anchorCount` is 0 at every preRun and postStart.
- RoomPlan's configuration is its own class. Whether it subclasses `ARWorldTrackingConfiguration` is unknown, which
  matters for §4.3.

**(c) Hidden `referenceOriginTransform`.**
- **Present** in 24 of 24 rooms (`codableKeys` include it; P3-1b H3 confirmed).
- **Its rotation block is identical in every room:** a constant yaw of about −90.24°. It carries no per-room rotation.
- **Its translation is the chained reset shift.** For each room, the hidden translation minus room 0's equals
  −Σ(preRun − postStart), the probe's own cumulative shift: median 2.1 cm, max 6.8 cm over 24 rooms.
  - The hidden transform therefore records the same chain as the public camera poses.
- **Camera samples cannot choose forward or inverse.** Each room's camera samples are in that room's own reset world
  (`cameraInBuilt ≥ 0.8` in 22 of 24 rooms). Because the rotation is the same for every room, both directions give the
  same relative placements.
- **Against StructureBuilder** (`mergeMovement`, room → structure fit). The structure frame is the last input's frame:
  among all anchors, room 23 fits best, as P3-1b §6.1 predicted.
  - Translation: the |difference| between the hidden-transform placement and StructureBuilder's has median 9.0 cm,
    p90 23.5 cm and max 102.5 cm.
  - Rooms over 30 cm: 2 of 23, both stair spaces: 49.4 cm and 102.5 cm, with StructureBuilder wall RMS 39.8 and
    17.2 cm.
  - Next largest: a balcony (25.8 cm), another room (23.5 cm) and the garden entry (20.5 cm). All other rooms are
    under 20 cm.
  - Rotation: the hidden transform predicts 0° between rooms. StructureBuilder rotates them by median 0.37°, max 1.96°
    (none over 2°).
- **Limits of this comparison:** it uses magnitudes only. Run 2 lost the serialized structure (`serializationFailed`,
  fixed in `8efcae64`), and `mergeMovement` stores only |translation| and the rotation. A magnitude match is necessary,
  not sufficient.

**Decision under the review rule** (more than about 30 cm or 2° → out):
- The hidden-transform method is **out** as an alignment method: max 102.5 cm, on the stairs.
- It also rests on a private Codable key.
- It is kept as a **cross-check of the public pose chain** (§4.2), which it matches to 2–7 cm.
- Interior placement comes from StructureBuilder, linked to the exterior through the public chain
  (`structureAlignment`). It is checked by `footprintFit` and the door (§8.3).
- StructureBuilder corrections of 10–25 cm on ordinary rooms, and up to 1 m on stairs, are the expected spread between
  the chain and the structure. A2/A3 must tolerate them.

## 4. Same session: analysis
### 4.1 What the code does
- **Session:** the probe creates one `ARSession` (`MultiRoomProbeHost.swift:141`) and injects it into
  `RoomCaptureView(frame:arSession:)` (`:204`). All reads go through `captureView.captureSession.arSession`
  (`readCamera`, `:489`). Run 2 shows it is the same object (§3 b).
- **Rooms:** each room calls `captureSession.run(configuration:)` (`:539`) and ends with `stop(pauseARSession: false)`
  (`:568`). Production does the same (`HomeCaptureHost.swift:378, 418`).
- **Restart gate:** it is armed **once per run**, after room 1 only (`gateRecorded`, `MultiRoomProbeHost.swift:159`,
  `:540-552`). It does not cover later rooms (§5.4).
- **M8-02 precedent, and how it differs.** `ProbeConsumer.didStart` (`RoomFrameProbe.swift:174-190`) runs **during** a
  RoomPlan scan, after `didStartWith`, on a live `RoomCaptureSession`:
  - it copies the session's configuration;
  - it continues only if the copy casts to `ARWorldTrackingConfiguration` (otherwise it records status 3, `:181-182`);
  - it inserts depth frame semantics;
  - it calls `session.run(configuration, options: [])` (`:188`).

  P3-1c instead re-runs **after** `stop(pauseARSession: false)`, with plane detection, while no RoomPlan session runs.
  LV-0b channel C plans the same post-stop case ([LV-0b-feasibility-probe.md](LV-0b-feasibility-probe.md) §4).
  Neither has device results yet.

### 4.2 Frame chain (from §3)
- Let world_k be the ARKit world after the k-th `run`: RoomPlan's runs, plus the probe's own (§4.3).
- **Each link k is yaw plus translation.**
  - It is derived from preRun_k (old world) and postStart_k (new world): `Δyaw_k = postStart.yaw − preRun.yaw`, and the
    translation follows from the two positions once that yaw is applied.
  - Every link records `linkYawDegrees`.
  - **RoomPlan links:** if |Δyaw_k| ≤ 1°, the link's yaw is set to 0, since run 2 shows the heading is kept (median
    0.35°). Otherwise the measured yaw is used, and the link is flagged `yawApplied: true`.
  - **The probe's own `run(copy)` links** always use the measured yaw.
- **Order:** the chain is built over **all** room entries in start order, plus the exterior segments. Rescans, failed
  rooms (`buildError`) and rooms discarded at the end are included: each of them started a `run` and so moved the
  origin. Skipping one would shift every later world.
- **Broken link:** a link is broken when its preRun or postStart is missing or `stale`, or when tracking was not normal
  at either read. Every later segment and room is then marked `chain: "broken"`, and their alignment falls back to
  `footprintFit` (§8.3, §14).
- The **session frame** is the first world of the run. A point in world_k maps to the session frame by composing links
  1…k.
- **Error:** the chain is only as good as the hold-still interval between the preRun and postStart reads. Run 2's 2.1 cm
  median agreement with RoomPlan's own record is the measured error.
- **Exterior segments:**
  - after rooms: they sit in the world of the last room run, so they map through the same chain;
  - exterior first: the exterior defines the session frame, and room 0 gets a preRun, so its shift is measured too
    (§6.2, §12.1 `hasPreRun`).
- The probe's own `run(copy)` at segment entry may or may not shift the origin. It is measured the same way, by the
  entry pair (§6.2), and added to the chain if non-zero.

### 4.3 Running world tracking between rooms
**Session handle:** `let session = captureView.captureSession.arSession`. The probe always uses this, never its stored
`arSession` property directly.

**Preconditions** (pure function `probeExteriorPreconditions`, unit-tested):
- **World alignment:** accepted when `session.configuration` is nil (exterior first; the fresh path sets `.gravity`) or
  its `worldAlignment == .gravity`. Otherwise the segment is refused with "Dış ölçüm için yerçekimi hizalaması gerekli"
  and `refused: "worldAlignment"`.
- **Run start only:** at `beginRun` of an **exterior-first** run (`startWith: "exterior"`), the battery must be ≥ 80 %
  and thermal `.nominal` or `.fair`. Otherwise the probe does not start (native error `REFUSED_BATTERY` /
  `REFUSED_THERMAL`, shown as text on the dev screen; no run file). A room-first run has no run-start gate; its first
  exterior segment is a later segment.
- **Later segments:**
  - the battery must be ≥ 25 % (`refused: "battery"`);
  - `.serious` thermal is allowed, with the warning "Telefon ısınıyor; mümkünse mola verin";
  - `.critical` ends the run at any time (§5.2).

**Configuration:**
1. Copy `session.configuration`. Run 2 showed RoomPlan's type is `ARRoomCaptureConfiguration`; it is not known whether
   it is an `ARWorldTrackingConfiguration` subclass.
   - If `copy as? ARWorldTrackingConfiguration` succeeds, use the copy (`configSource: "copy"`).
   - Otherwise build a fresh `ARWorldTrackingConfiguration()` with `worldAlignment = .gravity`
     (`configSource: "fresh"`).
   - With exterior first, before any RoomPlan run, the session has no configuration, so the source is always `fresh`.
2. Record the original `planeDetection`, `sceneReconstruction`, `environmentTexturing` and `frameSemantics` raw values.
   Then set:
   - `planeDetection = [.horizontal, .vertical]`;
   - `sceneReconstruction = []`;
   - `environmentTexturing = .none`.

   Frame semantics are left unchanged on a copy, and empty on a fresh configuration.
3. Call `session.run(config, options: [])`. There is no `.resetTracking` or `.removeExistingAnchors`.

**Leaving the segment:** the probe removes its named anchors and detaches the overlay (§5.3). The next
`captureSession.run(configuration:)` (`:539`) installs RoomPlan's own configuration, and its origin shift is measured
as usual.

**Risks this measures:**
- the probe's `run` disturbs tracking (`entryGapMs`, `trackingAfterRunMs`, `framesAdvancingAfterRun`);
- RoomPlan refuses or degrades the next room (`afterExteriorGate`, §5.4);
- the configuration copy is unusable (`configSource`).

### 4.4 Fallback without the same session
Run B is cut (review). If the same session fails (§14), P3-9 runs the exterior as its own pass. The alignment then rests
on `footprintFit` plus the door (§8.3), which this probe already measures independently of the chain.

## 5. User flow (native, DEBUG)
### 5.1 Start option
- **Dev screen:** a new radio row **"Başlangıç: Oda / Dış"** (`multiroom-start-room`, `multiroom-start-exterior`) and a
  switch **"Önizleme katmanı"** (`multiroom-overlay`, default off).
- **Wrapper:** `startMultiRoomProbe` (`src/capture/multiRoomProbe.ts:78-93`) adds `startWith: "room" | "exterior"` and
  `overlay: "0" | "1"` to the native options.
- **Native plumbing:**
  - `startMultiRoomProbe` parses both next to `presentFallback` and `detector` (`CapabilitiesModule.swift:293-295`);
  - `MultiRoomProbePresenter.start(labels:presentFallback:detectorMode:detectorClasses:completion:)`
    (`MultiRoomProbeHost.swift:1275`) and `present(labels:presentFallback:)` (`:1298`) gain an `exteriorOptions`
    parameter, which they hand to `MultiRoomProbeHost.init` (`:1305`, signature at `:198-199`);
  - `beginRun` ends with `startExterior()` instead of `startRoom(rescanOf: nil)` (`:414`) when `startWith` is
    `exterior`.

### 5.2 Phases and controls
- **New phase:** `exterior`, added to `Phase` (`MultiRoomProbeHost.swift:133`).
  - The sampler writes `phase: "exterior"` (`:458`).
  - `currentRoomIndex` stays nil (`:440-442`). A new `ext` field carries the segment index.
- **"Dış"** is enabled in `.between`, subject to the §4.3 preconditions. The reason is shown when it is refused.
- **"Dışı bitir"** returns to `.between`.
- **`requestEnd` in `.exterior`** (background, "Evi bitir", thermal): it closes the segment (`endedBy`), removes the
  anchors, persists, and continues as from `.between` (`:845-863`).
- **Thermal `.critical`** at any time ends the run with reason `thermal`, as production does
  (`HomeCaptureHost.swift:343-347`). This includes room-only runs (a change from P3-1b). An unknown future thermal
  state is recorded as `unknown` and never ends the run.
- **Thermal `.serious`** shows "Telefon ısınıyor; mümkünse mola verin" (§11 cool-down) and blocks nothing.
- **Tracking:** `notAvailable` for 5 s or more in a segment shows a warning and keeps the segment open. The scanning-only
  rule at `:465-468` is unchanged.
- **Controls in a segment** (room chips and room buttons hidden):
  - the label chip row (§10);
  - a centre crosshair (as `RoomCaptureHost.swift:224-231`);
  - "Nokta ekle" (adds at the crosshair; a long press marks a repeat), "Geri al", "Yeni grup", "Dışı bitir".
  - **Touch-to-add on the preview is disabled.** Taps come from the crosshair button only, so every ray is the image
    centre.
- **Status line:** label, group, tap count, the last horizontal distance in cm between the last two taps of the group,
  tracking state, and the path length so far.

### 5.3 Entry and preview
**Entry:**
1. On "Dış" the status reads "Telefonu 3 sn sabit tutun" before the probe's `run`.
2. Taps stay blocked until a frame with normal tracking arrives whose timestamp is later than the `run` call.
3. The probe records:
   - `entryGapMs`: the last frame timestamp before `run` to the first frame after it;
   - `framesAdvancingAfterRun`: whether frame timestamps advance within 2 s;
   - `trackingAfterRunMs`.

**Preview:** it is not known whether `RoomCaptureView` shows a live camera while no `RoomCaptureSession` runs. LV-0b §4
item 7 notes that RoomPlan's preview can hide the feed. The E0 gate (§11 step 1) answers it.
- **Overlay off (default):** the capture view is used as it is. `previewMode` is the owner's E0 answer, recorded from a
  dev chip "Önizleme canlı / karanlık".
- **Overlay on (dev toggle, first build):**
  - Before attaching, the probe reads `let before = session.delegate.map(ObjectIdentifier.init)`.
  - It adds an `ARSCNView` above the capture view with `session = captureView.captureSession.arSession`, an empty
    scene, no `ARSCNViewDelegate` and no content.
  - It then compares `session.delegate.map(ObjectIdentifier.init)` with `before`, and records `delegateUnchanged`. If
    the identity changed, the overlay is removed at once and `previewMode: "overlayRefused"` is recorded.
  - **Detach** before "Dışı bitir" completes, and so before any next `captureSession.run`:
    - set the view's `session` to a fresh un-run `ARSession()`;
    - remove the view;
    - compare the delegate identity again.
  - After the next room's `run`, the probe checks that frame timestamps advance within 2 s
    (`overlayDetachFramesAdvance`).
- `previewMode`: `"captureView" | "captureViewDark" | "overlay" | "overlayRefused"`.

### 5.4 After-exterior gate (every room after an exterior segment)
The existing restart gate fires once per run (`:540-552`). For **every** room that follows an exterior segment,
`startRoom` arms a separate 5 s timer.
- `didStartWith` cancels it.
- The room's metrics get `afterExteriorGate: {result: "passed" | "timeout", didStartSeconds, roomPlanCode,
  error}`. `roomPlanCode` and `error` come from a `didEndWith` error, if any (`:600-607`, `roomPlanCaptureErrorCode`).
- A timeout is recorded and does not end the run. The owner can still press "Evi bitir".

## 6. What the phone records (raw plus live values only)
Positions are in the current ARKit world: metres at 1 mm (`probeNumber(_, scale: 1000)`), angles at 0.01°.

### 6.1 Device path (1 Hz)
- **Unchanged:** the sampler row `{t, phase, thermal, tracking, footprintMB, availableMB, cam, yaw}`
  (`MultiRoomProbeMath.swift:289-308`).
- **Added:** `ext` (segment index or null), `planes` (count), and `battery` every 60 s.
- **Live per segment:** `pathLengthM`, the sum of horizontal steps between consecutive normal-tracking samples. A step
  over 5 m in 1 s is counted as a jump.

### 6.2 Segment record
- `index`, `startedAtSeconds`, `endedAtSeconds`, `endedBy`, `afterRooms`, `refused`;
- `configSource`, `original` and `applied` `{planeDetection, sceneReconstruction, environmentTexturing,
  frameSemantics, worldAlignment}`;
- `entry: {preRun, postRun, entryGapMs, framesAdvancingAfterRun, trackingAfterRunMs}`. The poses come from
  `poseJSON` (`:502-508`);
- `previewMode`, `delegateUnchanged`, `overlayDetachFramesAdvance`;
- `tracking` seconds per state in the segment, `thermalSeconds`, `batteryStart`, `batteryEnd`;
- live summary: `taps`, `pathLengthM`, `startReturnCm` (§6.5).

**Room 0 after an exterior segment.** `startRoom` reads `preRun` only when `document.rooms` is not empty (`:532`). With
an exterior segment first, it also reads it for room 0 (`hasPreRun`), so the chain link exterior → room 0 is measured.
The verdict code needs the §12.1 change for room 0 to be judged rather than forced to `undetermined` (`:584`).

### 6.3 Taps
- **Ray:** the crosshair, image centre. `placementRay(screenPoint:viewSize:frame:)` (`SurfacePlacement.swift:254-259`)
  on `RoomFrameTap.metadata` (`RoomFrameTap.swift:72-81`), as at `RoomCaptureHost.swift:248-252`.
- **Tracking:** normal tracking is required; otherwise the tap is refused ("İzleme normal değil").
- **Near labels** (all except Çatı kenarı and Kat hattı). First hit wins:
  1. `.existingPlaneGeometry, alignment: .any`;
  2. `.estimatedPlane, alignment: .any` (as `RoomCaptureHost.swift:257`).

  A hit more than 6 m away is rejected as "Yüzey çok uzak; yaklaşın".
- **Far labels** (Çatı kenarı, Kat hattı): no raycast result is used as the point. The probe records only the ray, plus
  `.existingPlaneInfinite(.vertical)` and `.estimatedPlane` results as diagnostics. The height comes from the
  section solve on the Mac (line targets), or from point triangulation (Balkon altı), §8.2.
- **Per tap, recorded:**
  - `id`, `label`, `group`, `t`, `ext`, `tracking`;
  - `ray: {origin, direction}`;
  - `hits: [{method, point, distanceM}]`;
  - `point` (the winning hit, near labels only);
  - `camera`;
  - `repeatOf`;
  - `anchorName`.
- **Anchor per tap**, unless the target is far: `ARAnchor(name: "p3c-<run>-<id>", transform: hit)` is added to the
  session.
  - At "Dışı bitir", the probe finds each anchor **by name** in `currentFrame.anchors`. It records `anchorPoint` and
    `anchorShiftCm` (ARKit's correction since the tap), then removes the anchor with `session.remove(anchor:)`, found by
    the same name lookup.
  - Anchors still present are looked up and removed again before the next `captureSession.run`. Any left count as
    `anchorsLeft`.
- **Persist:** the file is rewritten after a tap, debounced to at most once per 2 s, and always at segment end. The
  probe records the max `persistMs` for the segment. Run 2's file was about 0.76 MB; rewriting about 1 MB atomically
  costs tens of milliseconds on the main actor, so the debounce keeps the crosshair responsive.

### 6.4 Plane anchors
- **Polling:** 1 Hz, inside `autoreleasepool`. Only `ARPlaneAnchor` objects (plus the probe's named anchors at segment
  end) are read from `currentFrame.anchors`. Other anchor types are ignored.
- **Kept per plane (latest values only):** `index`, `alignment`, `classification` raw value, `center` (world),
  `yawDegrees` of the normal, `extent [w, h]` (`planeExtent`), `firstSeen`, `lastUpdated`, `updates`. No boundary
  vertices.
- **At segment end:** planes whose centre is more than 3 m (horizontally) from every Cephe köşesi tap of the segment are
  dropped (`droppedFar`). This keeps neighbours' facades and street planes out of the file. Cap: 300, then
  `droppedPlanes`.

### 6.5 Live values shown and stored
- the last horizontal tap distance in a group;
- `pathLengthM`;
- `startReturnCm` (Kontrol noktası repeat − first);
- the baseline length (the last Ölçü bandı pair);
- tap counts per label.

Nothing else is computed on the phone.

## 7. Drift and accuracy references
1. **Ground baseline (primary accuracy reference, F1).**
   - The owner lays a 5–10 m tape flat on level ground (a garden terrace or the car-port floor).
   - **Baseline walk** (`Ölçü bandı`, a pair):
     1. stand within 1.5 m of the **0** mark and tap it;
     2. walk along the tape;
     3. stand within 1.5 m of the **L** mark and tap it.

     Optionally, tap **L** once more from the 0 end, as a far-aim check that is reported separately.
   - The walk happens at the start of the first segment and again at the end of the last segment, with the tape
     untouched.
   - Error = tapped length − L. The script checks the camera-to-mark distance of each tap (≤ 1.5 m) from `camera` and
     `point`.
2. **Return to start (D1).** A Kontrol noktası is tapped first and repeat-tapped last in every segment.
3. **Loop (D2).** A full walk-around is possible (results §3d). The first base tap of facade group 1 is repeat-tapped
   after the full loop.
4. **Tap noise (D3).** At the start, the baseline 0 mark is tapped 3 times within 60 s, stepping back and re-aiming
   between taps.
5. **Cross-segment (D4).** The Kontrol noktası is repeat-tapped in a later segment. The link goes through the chain
   (§4.2).
6. **ARKit correction.** `anchorShiftCm` per tap.

**Primary values:** anchor positions are primary wherever an anchor exists (they include ARKit's own loop and
relocalisation corrections). Raw taps are reported beside them. F1/F2/G1 are computed from both.

## 8. Mac analysis script
### 8.1 `tools/p3/exterior_analysis.py`
- **Shape:** Python 3, standard library only. Run with `python3 -I tools/p3/exterior_analysis.py <run.json>
  [--out <path>]`.
- **Inputs:** a v3 run file, plus the tape values as CLI options or a small JSON file outside the repository:
  - `--baseline-m`, `--facade-cm`, `--overhang-cm`, `--garden-cm a,b,c`;
  - `--reveal-cm`, `--step-street-cm`, `--step-garden-cm`, `--carport-cm`.
- **Output:** a JSON report and a short text table on stdout. `--out` must resolve **outside** the git work tree: the
  script checks `git rev-parse --show-toplevel` against the path and refuses if it is inside.
- **Never:** writing run files, copying them, or printing per-point coordinates. The report holds lengths, angles,
  residuals and counts only.
- **Tests:** `tools/p3/test_exterior_analysis.py` (unittest), on synthetic run files built in the test only.
- **Commit rule:** `tools/p3/` holds code and synthetic tests only. A `README.md` line states that run files are never
  committed. `.gitignore` gains `tools/p3/*.json` (a later implementation task; this spec changes no other file).

### 8.2 Geometry (Mac)
- **Facade lines.**
  - Each Cephe köşesi group is one facade: at least 2 base taps along its ground line, corners included.
  - A total-least-squares line in XZ is fitted per group, recording straightness RMS (F3).
  - Footprint corners are the intersections of consecutive facade lines. Facade lengths are distances between the
    corners.
  - An open footprint (a facade group missing) is still handled. Only the edges with two fitted neighbours have a
    length.
  - **Side:** every facade group carries its side, `street | garden | flank`.
  - **Base taps** sit on the wall's own ground line. They are never taken on:
    - the cantilevered rounded balcony or glazed bays (only the wall behind and below them);
    - the exterior stairs;
    - the retaining wall.
  - On a flank facade the ground slopes, so its base taps are used for the XZ line only, never for `groundY`.
- **Outlines:** Bahçe sınırı and Otopark groups (and Havuz on homes that have a pool) are polygons, closed when the
  group has ≥ 3 taps. The script reports edges, perimeter, area and self-intersection.
  - Terraced lawns are one group per terrace. Their y difference is reported as the terrace step.
- **Balcony overhang (G2):** the perpendicular distance from each Balkon çıkıntısı edge tap to the fitted line of the
  nearest facade.
- **Height:**
  - **Line targets (Kat hattı, Çatı kenarı): section solve (primary).**
    - A floor line or eave is a horizontal line along the facade. The two rays need not hit the same point of it.
    - Both rays (same label and group) are projected into the vertical plane normal to the group's fitted facade
      line, the "section".
    - In that section each ray is a 2D line (horizontal distance from the facade, height). The script solves the height
      `h` and the horizontal offset `e` of the edge from the facade line, by least squares when there are more than 2
      rays.
    - It records the section residual `sectionMissCm` and the angle between the projected rays.
    - The two positions must differ in **distance from the facade** by ≥ 3 m (step back, not sideways). Reads with
      `sectionMissCm > 15`, a projected ray angle under 10° or a distance difference under 3 m are rejected.
  - **Point targets (H0, e.g. the top of a car-port pillar under the balcony):** classic two-ray triangulation. The
    script takes the midpoint of the shortest segment and records `missCm`. The positions are ≥ 3 m apart in any
    direction, and the same rejection limits apply.
  - **`facadeRay` (cross-check):** the ray intersected with the vertical plane of the fitted facade line.
  - **Raycast diagnostics:** recorded as they are.
  - **Height above ground, per side:** y − `groundY(side)`. `groundY(side)` is the median y of that side's street or
    garden facade base taps.
  - **Kat hattı reference, per side.** Storey floors above the storey-1 floor are 0 / 305.5 / 596 / 892 cm
    (results §3b risers). The expected height above that side's ground is `floor(storey) − floor(sideStorey) +
    groundStep(side)`, where `sideStorey` is 1 for street and 2 for garden, and `groundStep(side)` is the taped
    outside ground → finished floor at that side's door.
    - Street side (storey 1 at ground): storey 2, 3, 4 lines at 305.5 / 596 / 892 cm + step.
    - Garden side (storey 2 at ground): storey 3, 4 lines at 290.5 / 586.5 cm + step.
    - The floor line is the finished floor level read on the slab or balcony edge. The script records which visible
      edge was aimed at (group sub-chip, §10).
  - **H0, car port (direct):** a point target on the underside of the rounded balcony, where it meets a pillar,
    triangulated above the car-port ground and compared with the taped clear height (Q4).
  - **Height between sides:** `groundY(garden) − groundY(street)` against
    `305.5 + groundStep(street) − groundStep(garden)` is reported as the slope check.
  - **Çatı kenarı** is the eave line of the pitched roofs. It is informational (H3); gables are not tapped.
- **Drift:**
  - `startReturnCm` and `loopClosureCm` per 10 m of path between the two taps;
  - D3 noise;
  - D4 through the chain;
  - `anchorShiftCm` median and max;
  - baseline early vs late.

### 8.3 Alignment (Mac)
- **Chain:** world_k → session frame through the yaw-plus-translation links of §4.2, over all room entries in start
  order. The hidden translation is reported beside it as `chainVsHiddenCm`, **informational only**.
  - If a link is broken, every later segment and room carries `chain: "broken"`. Their alignment uses `footprintFit`
    only, and the same-session path counts as failed for them (§14).
- **`structureAlignment`:**
  - **Inputs:** the rooms' walls (`rooms[*].room`), and the signed StructureBuilder fit per room from `mergeMovement`.
    - Today a `mergeMovement` row holds only |translation|, |yaw| and RMS (`ProbeMergeMovement.json`,
      `MultiRoomProbeMath.swift:206-210`; built at `:251-258`). No matched walls are stored.
    - **v3 adds, per row:** `fit` = `probeFitJSON(fit)` (`:183-188`: `yawDegrees`, `translationCm {x, y, z}`, `rmsCm`),
      signed, with `structureRoom` as the matched structure-room index (already present).
  - **Mapping:** the Mac script only **applies** these fits. A room's walls go to the structure frame by
    `probeApplyFit` (`:191-195`), reimplemented in Python to the same convention. No matching is redone.
    - The parity test (§12.3) applies one fit in Swift and in Python to the same synthetic walls and compares the
      results to 1 mm.
  - **The transform G:** one rigid transform (yaw plus translation) from the session frame to the structure frame,
    fitted over the walls of non-stair rooms placed both ways.
    - Stair rooms and rooms with StructureBuilder wall RMS > 25 cm are excluded: the helical, winding stairs fit worst
      (51–67 cm RMS in run 1, the 49 / 102 cm outliers of §3).
    - Per-room residuals are recorded, along with the per-room yaw of G fitted room by room (for S2).
  - Exterior taps are mapped through the chain and `G`.
  - **Gate S2 (§13)** decides whether this alignment is accurate enough.
- **Facade-group rejection (same-session path only, after `structureAlignment`).** A facade group whose fitted line
  lies more than 1 m from every outer wall of the storey that meets the ground on its side is recorded under
  `rejectedGroups {group, side, distanceCm}` and excluded from A1/A2 and `footprintFit`. It is never dropped silently.
  On the separate-pass path no rejection runs, and all groups are used.
- **`footprintFit`:**
  - Take the outer walls, per side, of the storey that meets the ground there:
    - street facades against storey-1 rooms;
    - garden facades against storey-2 rooms;
    - flank facades against both.

    **Outer wall test:**
    1. Orient each wall's normal away from its own room's wall centroid. RoomPlan wall normals have no guaranteed
       sign.
    2. The wall is outer when that outward normal faces no other room within 1 m. Stair rooms, glazed bays, balconies and
    the glazed porch (room chip **Giriş**, `entrance`; `--porch-room <index>` overrides) are excluded: their "walls" are
    glazing or cantilevers, not the facade line. A facade wall that faces the porch still counts as outer.
  - Fit them rigidly to the footprint facade lines with one common wall-thickness offset `t`, solved jointly. It
    reports yaw, translation, `t` and residuals.
  - The 4 / 2-fold symmetry of a rectangular footprint is resolved by the door: the solution that puts the RoomPlan
    garden door within 1 m of the Ortak kapı taps.
  - It needs neither the chain nor the same session.
- **`doorAlignment`:**
  - **yaw:** from the footprint edge that holds the door against the RoomPlan wall that holds the door;
  - **tangential and vertical position:** from the door (jamb taps vs the RoomPlan door centre and width; the floor
    line vs `floorY`);
  - **normal offset:** from the taped door reveal depth (§9), not from taps.
  - It is compared with `structureAlignment` and `footprintFit` as information (A3).
- **The shared door** is the garden entrance: the outer door of the glazed porch at storey 2. The porch is scanned as a
  room named **Giriş** (`entrance`).
  - Its outer door is the door used for the side rule and for `doorAlignment`; the entrance room's doors are preferred.
  - `doorAlignment` uses the first segment's Ortak kapı jambs only; later segments' jambs are checked against them.
  - The porch itself is not part of the facade line.
  - The storey-1 French doors to the car port (barred, split by RoomPlan in run 1) are recorded as a second,
    informational opening.
- **Footprint segment.** The footprint and `footprintFit` use only the loop segment: the one holding the D2 repeat,
  else the first segment with ≥ 3 facade groups. Cephe köşesi taps of later segments are cross-segment checks: their
  chain distance to the nearest fitted facade line.
- **Containment and gaps, per side:**
  - the side's matching storey wall endpoints inside the footprint grown by 0.3 m (A1);
  - per footprint edge, the parallel outer wall's gap, compared with the fitted `t` (A2). The gap differs between stone
    cladding and render; the script reports it per edge and per cladding chip (§10).

## 9. Owner tape checks
1. **Ground baseline** (required): the tape length L, 5–10 m, laid flat, both ends visible.
2. **Balcony overhang** (required), taken **from inside the balcony**: from the facade wall face at the balcony floor to
   the outer edge of the slab, horizontally.
3. **Garden lengths** (required): each straight garden edge that can be taped, in walking order.
4. **Garden-entrance reveal depth** (required): at the porch's outer door, from the outside face to the door frame
   plane, at the jamb.
5. **Ground step per side** (required for H1, Q4):
   - **street:** car-port ground to the storey-1 finished floor, at the French doors;
   - **garden:** garden ground at the porch to the storey-2 finished floor.
6. **Car-port clear height** (direct height check H0, Q4): car-port ground to the underside of the rounded balcony,
   beside a pillar.
7. **Reachable facade length** (optional, F1f, Q6): corner to corner at ground level on a street or garden facade,
   cladding included. Its two ends are the first and last base taps of facade group 1.

The values go to the orchestrator in chat and to the script by CLI. They are never in the run file.

## 10. Labels and UI strings (dev namespace)
**Tap labels**, keys under `dev.multiroom.exterior.labels`. The first six are the owner's list; the rest are probe
additions approved by the review.

| Key | TR | EN | Shape |
|---|---|---|---|
| `facadeCorner` | Cephe köşesi | Facade corner | ≥ 2 base taps per facade (one group per facade) |
| `gardenBoundary` | Bahçe sınırı | Garden boundary | polygon per group |
| `pool` | Havuz | Pool | polygon per group (not used on the owner's home: no pool) |
| `carPort` | Otopark | Car port | polygon per group |
| `balconyOverhang` | Balkon çıkıntısı | Balcony overhang | edge taps under the slab edge |
| `roofEdge` | Çatı kenarı | Roof edge (eave) | far target, ≥ 2 rays per group (informational) |
| `floorLine` | Kat hattı | Floor line | far target, ≥ 2 rays per group; sub-chip = storey 2 / 3 / 4 or balcony underside |
| `sharedDoor` | Ortak kapı | Shared door | left jamb, right jamb at the floor line |
| `checkpoint` | Kontrol noktası | Checkpoint | first tap plus repeats |
| `baseline` | Ölçü bandı | Tape baseline | pairs: 0 mark, L mark |

**Group attributes.** When a group starts, the probe shows sub-chips, stored on every tap of the group as `side`,
`target` and `cladding`. The Mac script needs them for the per-side references.

| Key | TR | EN | Used for |
|---|---|---|---|
| `side.street` / `side.garden` / `side.flank` | Sokak / Bahçe / Yan | Street / Garden / Flank | Cephe köşesi, Kat hattı, Çatı kenarı, Ortak kapı |
| `target.s2` / `target.s3` / `target.s4` | Kat 2 / Kat 3 / Kat 4 | Storey 2 / 3 / 4 | Kat hattı |
| `target.underside` | Balkon altı | Balcony underside | Kat hattı (H0) |
| `cladding.stone` / `cladding.render` | Taş / Sıva | Stone / Render | Cephe köşesi (texture and A2 per cladding) |

**Room chip** (implementation review): `dev.multiroom.rooms.entrance`, TR **Giriş**, EN **Entrance**, after `garden` in
`MultiRoomProbeHost.roomNames` and `MULTI_ROOM_NAMES`. The glazed garden porch is scanned under this name.

**Native strings** (`dev.multiroom.native.*`, through `NATIVE_LABELS`, `src/capture/multiRoomProbe.ts:13-17`; native
`{name}` placeholders, `MultiRoomProbeHost.swift:323-328`):

| Key | TR | EN |
|---|---|---|
| `exterior` | Dış | Exterior |
| `exteriorFinish` | Dışı bitir | Finish exterior |
| `exteriorAdd` | Nokta ekle | Add point |
| `exteriorUndo` | Geri al | Undo |
| `exteriorNewGroup` | Yeni grup | New group |
| `exteriorHoldStill` | Telefonu 3 sn sabit tutun. | Hold the phone still for 3 s. |
| `exteriorStatus` | {label} · grup {g} · {n} nokta · son {cm} cm · yol {m} m · izleme {tracking} | {label} · group {g} · {n} points · last {cm} cm · path {m} m · tracking {tracking} |
| `exteriorNotNormal` | İzleme normal değil; biraz bekleyin veya dokulu bir yüzeye bakın. | Tracking is not normal; wait or point at a textured surface. |
| `exteriorMiss` | Yüzey bulunamadı; daha yakından deneyin. | No surface found; try from closer. |
| `exteriorTooFar` | Yüzey çok uzak; yaklaşın. | Surface too far; move closer. |
| `exteriorRayLine` | Işın kaydedildi ({n}/2). En az 3 m geri çekilin (cepheden uzaklaşın) ve aynı çizgiye nişan alın. | Ray saved ({n}/2). Step back at least 3 m (away from the facade) and aim at the same line. |
| `exteriorRayPoint` | Işın kaydedildi ({n}/2). En az 3 m başka bir yere geçin ve aynı noktaya nişan alın. | Ray saved ({n}/2). Move at least 3 m and aim at the same point. |
| `exteriorThermalWarning` | Telefon ısınıyor; mümkünse mola verin. | The phone is getting warm; take a break if you can. |
| `exteriorTrackingLost` | İzleme 5 sn'dir yok. Bölüm açık kalıyor. | Tracking lost for 5 s. The segment stays open. |
| `exteriorRefusedAlignment` | Dış ölçüm için yerçekimi hizalaması gerekli. | Exterior needs gravity alignment. |
| `exteriorRefusedThermal` | Telefon sıcak; soğuyunca başlatın. | The phone is warm; start when it cools. (run start only) |
| `exteriorRefusedBatteryStart` | Pil %80'in altında; şarj edip başlatın. | Battery below 80 %; charge and start. (run start) |
| `exteriorRefusedBattery` | Pil %25'in altında; dış bölüm açılamaz. | Battery below 25 %; an exterior segment cannot start. (later segments) |
| `exteriorEnded` | Dış bölüm {k} kaydedildi: {n} nokta, yol {m} m, başlangıca dönüş {cm} cm. | Exterior segment {k} saved: {n} points, path {m} m, return to start {cm} cm. |
| `previewLive` / `previewDark` | Önizleme canlı / Önizleme karanlık | Preview live / Preview dark |

**JS screen strings** (`dev.multiroom.*`):

| Key | TR | EN |
|---|---|---|
| `startWith` | Başlangıç | Start with |
| `startRoom` | Oda | Room |
| `startExterior` | Dış | Exterior |
| `overlay` | Önizleme katmanı | Preview overlay |
| `exteriorSummary` | {{n}} dış bölüm | {{n}} exterior segments |

## 11. Owner phone protocol
**Setup:**
- Dev client on the iPhone 17 Pro, not attached to Xcode, not charging, **detector Off**.
- At run start: battery ≥ 80 %, thermal nominal or fair (checked by the probe).
- Daylight; shade preferred.
- Run A takes **about 60 min** plus any cool-down pause.

**Before starting:**
- mark the checkpoint (chalk cross or doormat corner) on level ground beside the garden entrance porch;
- lay the baseline tape on a level garden terrace or the car-port floor;
- take the §9 tape values.

**Taking points:** all points with the crosshair button.
- **Base taps** from 2–4 m.
- **Line targets** (Kat hattı, Çatı kenarı): two rays from positions on roughly the same line perpendicular to the
  facade. The first is as close as gives a clear view; the second is **at least 3 m farther back from the facade**
  (step back, not sideways). Use the farthest standoff available.
- **Point targets** (Balkon altı at a pillar top): two positions at least 3 m apart in any direction.

**Cool-down:** if the status shows the warm warning (serious):
- finish the current segment or room;
- in `.between`, put the phone in the shade, screen on, without scanning, until the warning has been gone for about
  2 min (about 5–10 min);
- then continue.

Critical ends the run automatically, and everything already tapped is kept. Later segments need battery ≥ 25 %.

1. **E0, a separate short session (3 min).**
   - Start with Dış (overlay off) and say whether the preview is live (chip).
   - Tap a baseline pair, then "Dışı bitir" and "Evi bitir".
   - If the preview was dark, repeat with the overlay toggle on and say whether it is live.
   - E0 decides the overlay setting for run A.
2. **Run A, one session: exterior → rooms → exterior → room.**
   1. Dış. Hold still (prompt). Tap the Kontrol noktası.
   2. **Baseline walk:**
      - Ölçü bandı: tap 0 from within 1.5 m, walk along the tape, tap L from within 1.5 m;
      - optionally, L once more from the 0 end;
      - then the **D3 noise step**: the 0 mark three times from within 1.5 m, re-aiming between taps (long press =
        repeat).
   3. **Facades, full loop:** walk all the way round the house. For each facade, start a new group (side and cladding
      sub-chips) and take 3–5 base taps along the wall's own ground line, both ends near the corners.
      - Skip the cantilevered rounded balcony and glazed bays (tap the wall below and behind them), the exterior
        stairs and the retaining wall.
      - Group 1 is a street or garden facade (the optional tape facade, Q6).
      - After the loop, repeat-tap the first tap of group 1.
   4. **Kat hattı:**
      - **Street side:** storey 2, 3 and 4 lines;
      - **Garden side:** storey 3 and 4 lines;
      - two rays each: aim at the line, then **step back at least 3 m away from the facade** and aim at the same line
        again (any point along it);
      - under the rounded balcony: Balkon altı (H0), a point target where the balcony underside meets a pillar, two
        rays from positions at least 3 m apart.
   5. **Çatı kenarı:** two rays on the eave line per street and garden facade (informational). No gables.
   6. **Balcony:** Balkon çıkıntısı, three taps along the edge of the rounded balcony slab, from the car port.
   7. **Outlines:** Bahçe sınırı, one group per lawn terrace; Otopark.
   8. **Ortak kapı:** the porch's outer door, both jambs at the floor line, from outside.
   9. Repeat-tap the Kontrol noktası. "Dışı bitir".
   10. **Rooms:** go in through the porch and scan storey 2:
       - the porch first, named **Giriş**;
       - then the entrance hall and the salon/kitchen;
       - then the stairs down (as Merdiven; excluded from the fits);
       - then the large storey-1 room and the computer room.

       Hold still for about 3 s after each "Sonraki oda".
   11. **Second exterior:** go out the way you came. Dış. Hold still. Repeat-tap the Kontrol noktası, Ortak kapı, and
       two base taps on two facades. "Dışı bitir".
   12. **One more room** (any non-stair room). Hold still after "Sonraki oda".
   13. Final Dış (short): the baseline walk again (unchanged tape), then the Kontrol noktası repeat. "Dışı bitir",
       "Evi bitir".
3. Share the JSON file to the Mac and send the §9 tape values. The orchestrator runs `tools/p3/exterior_analysis.py`
   from outside the repository and writes `P3-1c-results.md` with aggregates only.

## 12. Implementation outline, run file and tests
### 12.1 Code
- **`MultiRoomExteriorProbe.swift`** (new, `#if DEBUG`):
  - preconditions and configuration (§4.3);
  - entry checks (§5.3);
  - plane poll (§6.4);
  - crosshair taps and hits (§6.3);
  - named anchors (add / find by name / remove);
  - overlay attach / detach with the delegate identity check;
  - plain structs out.
- **`MultiRoomProbeHost.swift`:**
  - phase `.exterior`, controls and labels;
  - `startWith` and `overlay` through presenter → host (§5.1);
  - room 0 `preRun` after an exterior segment (`:532`);
  - `afterExteriorGate` (§5.4);
  - thermal critical end in a segment;
  - debounced persist.
- **`MultiRoomProbeMath.swift`:**
  - **`probeFrameVerdict`** gains `hasPreRun: Bool = false`. Continuity is computed when `index > 0 || hasPreRun`
    (`:561`). The forced `undetermined` applies only when `index == 0 && !hasPreRun` (`:584`).
  - **`probeFrameDiagnosis`** keeps filtering `undetermined` (`:600`). Room 0 with a preRun now carries a real verdict
    and counts towards `sharedFrame`.
  - **Phone-side pure helpers:**
    - `probeHorizontalDistance`, `probePathLength(samples:)` (length, jumps) and `probeStartReturn(taps:)` for the live
      values;
    - `probeExteriorPreconditions(alignment:isRunStart:battery:thermal:)` (§4.3), whose alignment argument is nil for
      no configuration.
  - **`ProbeMergeMovement`** (`:197-210`) keeps the signed `RoomRigidFit`, and its `json` adds
    `fit: probeFitJSON(fit)` (`:183-188`). `probeMergeMovement` (`:251-258`) passes the fit through. The existing keys
    are unchanged.
  - **Run file v3** (§12.2).
- **Bridge:** `CapabilitiesModule.swift:293-295` parses `startWith` and `overlay`.
- **JS:**
  - the start radio, the overlay switch and the summary in `src/app/dev/multiroom.tsx`;
  - options, labels and `exteriorSegments` in `src/capture/multiRoomProbe.ts`. The `version` comment at `:39` becomes
    "1 (P3-1), 2 (P3-1b) or 3 (P3-1c)";
  - strings in `src/i18n/locales/en.json` / `tr.json` under `dev.multiroom` (`en.json:1659`, `tr.json:1653`).
- **Mac:** `tools/p3/exterior_analysis.py` and `tools/p3/test_exterior_analysis.py` (§8).

### 12.2 Run file version 3
`MultiRoomRunDocument.json` writes `version: 3` (today `2`, `MultiRoomProbeMath.swift:712`). Everything in v2 is
unchanged. Added:
```
exterior: {
  options: { startWith, overlay },
  segments: [ {
    index, startedAtSeconds, endedAtSeconds, endedBy, afterRooms, refused,
    configSource, original: {...}, applied: {...},
    entry: { preRun, postRun, entryGapMs, framesAdvancingAfterRun, trackingAfterRunMs },
    previewMode, delegateUnchanged, overlayDetachFramesAdvance,
    tracking, thermalSeconds, batteryStart, batteryEnd, persistMsMax,
    live: { taps, pathLengthM, jumps, startReturnCm, lastBaselineM },
    taps: [ { id, label, group, side, target, cladding, t, tracking, ray: { origin, direction }, hits: [ { method, point, distanceM } ],
              point, camera, repeatOf, anchorName, anchorPoint, anchorShiftCm } ],
    planes: [ { index, alignment, classification, center, yawDegrees, extent, firstSeen, lastUpdated, updates } ],
    droppedFar, droppedPlanes, anchorsLeft
  } ]
}
mergeMovement.rooms[*]: + fit: { yawDegrees, translationCm: { x, y, z }, rmsCm }   // signed; structureRoom as before
rooms[*].metrics.afterExteriorGate: { result, didStartSeconds, roomPlanCode, error }   // rooms after a segment
rooms[0].metrics.frame.preRun: set when an exterior segment came first
samples[*]: + ext, planes, battery (every 60 s)
```
- **List entry** (`multiRoomRunListEntry`, `MultiRoomProbeMath.swift:725-738`) adds `exteriorSegments` (0 for v1/v2).
  `version ?? 1` and all v1/v2 parsing are unchanged.
- **Size estimate** (from run 2, 0.76 MB for 40 min and 24 rooms):
  - 60 min of samples at about 200 B each: about 0.7 MB;
  - 7 rooms: about 0.2 MB;
  - about 150 taps at about 500 B (rays and hits): about 75 kB;
  - ≤ 300 planes at about 250 B: ≤ 75 kB;

  **Total about 1.0–1.3 MB.**

### 12.3 Tests
- **Swift** (`modules/capabilities/tests/MultiRoomProbeTests.swift`, the P3-1b compile line; see
  `P3-1b-verification.md` "Commands"):
  - `probeFrameVerdict` with `hasPreRun`:
    - room 0 with a preRun and a 3 m shift gives `sessionReset`;
    - room 0 with a continuous preRun and the camera in the room gives `world`;
    - room 0 without a preRun stays `undetermined`;
  - `probeFrameDiagnosis` counts room 0 when it is not undetermined;
  - `probeExteriorPreconditions`:
    - a nil configuration is accepted;
    - `.gravity` is accepted;
    - `.gravityAndHeading` and `.camera` are refused;
    - at run start 79 % battery or `.serious` is refused;
    - in a later segment 30 % battery with `.serious` is accepted with a warning, and 24 % is refused;
  - the `mergeMovement` row carries the signed `fit`;
  - **fit-application parity:** `probeApplyFit` on synthetic walls writes a fixture of expected outputs that the Python
    test reproduces to 1 mm (the fixture is synthetic numbers only);
  - path length with a 6 m jump excluded;
  - start return;
  - horizontal distance;
  - run file v3 keys; the v3 list entry; v1/v2 entries unchanged; `end: null` → crashed.
- **Python, `tools/p3/test_exterior_analysis.py`** (synthetic only):
  - facade line fit and corner intersection on a 7.2 × 10 m house with noisy base taps;
  - an open footprint (one facade group missing);
  - per-side ground lines on a sloped synthetic house (street at storey 1, garden at storey 2): per-side H1
    references, H4, and A1 against the matching storey;
  - flank base taps excluded from `groundY`;
  - overhang to the fitted line;
  - **line-target section solve:**
    - two rays aimed at **two points 2 m apart along** a horizontal edge 9 m up and 0.4 m in front of the facade line,
      from positions 6 m and 10 m from the facade, give h and e within 1 cm;
    - a side-step pair (distance difference < 3 m) is rejected;
    - the `sectionMissCm` and angle rejections work;
  - point triangulation for H0: two rays 4 m apart to one point give it within 1 cm;
  - `facadeRay`;
  - **the chain:**
    - links with |Δyaw| ≤ 1° get yaw 0;
    - a 3° link is applied and flagged;
    - the chain over all entries in start order, with a rescan, a failed room and a discarded room in the middle,
      places a later segment correctly, and skipping one of them is shown to shift it (the regression case);
    - a missing or stale pose marks every later item `chain: "broken"`;
  - `structureAlignment` recovering a known `G` from the signed `mergeMovement` fits, and S2 median, max and yaw
    consistency;
  - **outer walls:** normals oriented away from the room centroid regardless of the input sign;
  - **facade-group rejection:** recorded in `rejectedGroups` on the same-session path, and not applied on the
    separate-pass path;
  - **parity fixture** for `probeApplyFit` (above);
  - `footprintFit` with a 30 cm common thickness and door disambiguation of the 180° case;
  - door alignment with the reveal offset;
  - A1/A2;
  - the refusal of an `--out` path inside the git work tree.
- **Python guards:** `MultiRoomProbeReleaseGuardTests.py` (new file and regex) and `DetectorReleaseGuardTests.py`.
- **Jest** (`src/__tests__/multiRoomProbe.test.tsx`):
  - the start radio and the overlay switch send `startWith` and `overlay`;
  - exterior labels in en and tr;
  - label key parity with the Swift list parsed from source;
  - a v3 run renders `exteriorSegments`.
- **Verification doc** `P3-1c-verification.md`:
  - the Debug pod build;
  - the Release build plus the symbol scan;
  - the test outputs.

## 13. Analysis metrics and proposed pass thresholds
Computed by the Mac script. Taps with non-normal tracking are excluded. Anchor-based and raw values are both reported;
**pass is judged on the anchor-based value** where one exists. The thresholds are provisional engineering limits.

| # | Metric | Definition | Pass |
|---|---|---|---|
| F1 | Baseline error | tapped baseline vs L, early and late | ≤ max(1.5 %, 5 cm), both reads |
| F1f | Facade error (optional) | fitted facade length vs tape | ≤ max(2 %, 10 cm) |
| F2 | Footprint closure | repeat of the first base tap after the full loop | ≤ 1 % of perimeter |
| F3 | Facade straightness | base-tap RMS from the fitted line | ≤ 5 cm |
| F4 | Plane agreement | facade plane vs fitted line, angle / offset | ≤ 3° / ≤ 10 cm on ≥ 2 facades |
| G1 | Garden edges | tapped vs tape | ≤ max(3 %, 10 cm) |
| G2 | Balcony overhang | edge taps to the fitted facade line vs tape | ≤ 10 cm |
| G3 | Outline sanity | closed, area > 0, not self-intersecting | all |
| H0 | Car-port clear height (if taped, Q4) | triangulated balcony underside above the car-port ground vs tape | ≤ max(5 %, 10 cm) |
| H1 | Floor-line height, per side | triangulated Kat hattı height vs the per-side reference (§8.2) | ≤ 5 % for each storey read |
| H4 | Slope check | `groundY(garden) − groundY(street)` vs 305.5 cm + street step − garden step | ≤ 10 cm (info) |
| H2 | Height methods | triangulation vs facadeRay on the same target | ≤ 5 % (info) |
| H3 | Roof edge | triangulated Çatı kenarı height | informational |
| D1 | Return to start | `startReturnCm` per 10 m of path | ≤ 10 cm / 10 m |
| D2 | Loop around the house | `loopClosureCm` per 10 m | ≤ 10 cm / 10 m |
| D3 | Tap noise | spread of the three 0-mark taps (median distance to their mean) | ≤ 3 cm |
| D4 | Cross-segment | Kontrol noktası through the chain, per 10 m of path between the taps | ≤ 10 cm / 10 m |
| T1 | Tracking | non-normal time in segments | ≤ 10 %, no `notAvailable` ≥ 5 s |
| T2 | Thermal | segments | never critical |
| S1 | Session survives | `afterExteriorGate` passed for every room after a segment; `framesAdvancingAfterRun` true; no broken chain link | all |
| S2 | structureAlignment accuracy | over non-stair rooms: residual of each room's walls placed by chain + G vs by its StructureBuilder fit; G's per-room yaw | median ≤ 15 cm, max ≤ 30 cm, yaw spread ≤ 1° |
| A1 | Containment, per side | outer-wall endpoints of the storey that meets the ground on that side, inside the footprint grown by 0.3 m | ≥ 95 % |
| A2 | Wall gap | per footprint edge, outer wall gap vs fitted common thickness | within ±10 cm of `t`, `t` in 15–60 cm, parallel ≤ 3° |
| — | chainVsHidden | chain vs the hidden translation | informational |

A1/A2 are evaluated twice:
- **via `structureAlignment`:** these values gate the same-session path;
- **via `footprintFit`:** these values gate only the separate-pass path.
| A3 | Alignment agreement (info) | `structureAlignment` vs `footprintFit` vs `doorAlignment` | ≈ 25 cm / 2° expected; reported only |

D thresholds assume about 1 % visual-inertial drift outdoors. Ordinary-room StructureBuilder corrections of 10–25 cm
(§3 c) are why A2 allows ±10 cm about a common thickness and why A3 is not a gate.

## 14. What this decides
- **The P3-9 exterior step goes ahead** if all of these pass:
  - F1, G1 and G2;
  - D1, D2 (a full loop is possible) and T1;
  - A1 and A2 on at least one path (below).
- **Without the facade tape** (F1f not measured), facade accuracy is inferred from:
  - F1 (scale on the same ground);
  - D1/D4 per 10 m times the facade's walking distance;
  - F3/F4.

  The step still goes ahead, but `P3-1c-results.md` states facade accuracy as "baseline + drift bound", not as a tape
  comparison.
- **Same session or separate pass:**
  - **Same session** if S1, S2 and D4 pass, and A1/A2 pass via `structureAlignment`. `chainVsHiddenCm` is
    informational.
  - **Broken chain:** a broken link marks every later segment and room `chain: "broken"`. Those items fall back to
    `footprintFit`. If any exterior segment needed for the footprint is broken, the same-session path counts as failed.
  - **Separate pass** otherwise: P3-9 runs the exterior as its own pass, aligned by `footprintFit` + door. That path
    needs A1/A2 via `footprintFit`.
- **Alignment P3-9 would use:**
  - **Same session:** `structureAlignment`, which uses only public ARKit poses and StructureBuilder, never the private
    hidden key. `footprintFit` is a live check in the review, and a disagreement of more than A2's tolerance asks the
    user.
  - **Separate pass:** `footprintFit`, disambiguated by the shared door, with the door's reveal depth set by the user.
- **Partial pass:**
  - **H1 fails (H0 too, if taped):** height comes from the interior storeys (stair parameters, results §3b
    consequence; P3-6 winders) plus a user-chosen pitched roof.
  - **H1 passes:** P3-9 can take the per-side ground lines as the terrain under the building for a hillside home.
  - **G1 or G2 fails, facades pass:** gardens are drawn on the plan with tape values (the existing fallback).
- **No-go** (F1, D1 or T1 fails): plan drawing stays the fallback for the exterior and the garden. P3-9 builds the
  envelope from the levels only (P3-00 §7).

## 15. Risks
| Risk | Effect | Mitigation and what is recorded |
|---|---|---|
| Bright sunlight | LiDAR range drops, the image saturates, the phone heats | shade first; thermal per segment; run start ≤ fair; critical auto-end |
| Low-texture walls, glazing | `insufficientFeatures`, few planes, false planes on glass | base taps from 2–4 m with corners in view; F4 needs 2 facades only; height by triangulation needs no plane |
| ARKit range | LiDAR about 5 m; raycasts unreliable beyond, the roof out of range | 6 m hit cap; far targets triangulated; H2 cross-check |
| Drift on a long walk | late taps shift | anchors primary; D1/D2/D4 per 10 m; baseline early and late |
| No GPS | no north or absolute position | by design (KVKK); the frame is gravity + ARKit heading only |
| RoomPlan after the probe's run | refuses or degrades the next room | `afterExteriorGate` per room; one more room after the second segment |
| Configuration copy not world tracking | the copy is unusable | `configSource: "fresh"`; recorded |
| Overlay steals the delegate | breaks RoomPlan | identity check, refuse and remove; dev toggle default off; detach before the next room |
| Translation reset per room | exterior and rooms in different worlds | the chain (§4.2) measured by preRun/postStart, cross-checked with the hidden record |
| Slope (street side at storey 1, garden side at storey 2) | one ground line is wrong for half the house; mixing them breaks height and containment | `side` on every group; per-side `groundY`, steps, references and A1/A2; flank ground not used for height |
| Cantilevered rounded balcony and glazed bays | taps on them shift the facade line outward | base taps only on the wall's ground line; bays and balconies excluded from `footprintFit` |
| Exterior stairs and the retaining wall | taps on steps give a wrong ground y; the retaining wall can be mistaken for a facade | protocol skips them; facade groups carry a side; on the same-session path, after `structureAlignment`, groups more than 1 m from every outer wall of the matching storey are recorded in `rejectedGroups` (never dropped silently) |
| Battery over a 60-min run | late segments cannot start | 80 % at run start; later segments need ≥ 25 % |
| Heat in the sun | serious thermal mid-run | allowed with a warning; the cool-down pause in §11; critical ends the run |
| Stone cladding vs render | render is low-texture; cladding thickness changes the wall gap | the cladding chip; A2 reported per cladding |
| Winding interior stairs | worst StructureBuilder fit (§3, results §3d) | stair rooms excluded from `G` and `footprintFit` |
| Glazed porch at the shared door | its glass walls come back as windows; the porch protrudes from the facade | only its outer door is used; the porch is excluded from the facade line |
| Eave vs gable | roof height unclear on pitched roofs | the eave line only, informational; H1 uses floor lines |
| Neighbouring buildings | foreign planes | planes more than 3 m from facade taps dropped |

## 16. Open questions
Owner questions still pending:
1. **Q4 Height references:** can the owner tape:
   - the ground step per side (car port → storey-1 floor; garden at the porch → storey-2 floor);
   - the car-port clear height under the rounded balcony?

   *Assumed: the steps are taped (required for H1). Without the clear height, H0 is skipped.*
2. **Q6 Tape set:** is a street or garden facade reachable corner to corner for the optional tape, and how many garden
   (terrace) edges can be taped? *Assumed: no facade tape; §14's baseline-plus-drift case applies.*

Closed by the owner's walkthrough video ([P3-1-results.md](P3-1-results.md) §3d):
- **Q1:** a full walk-around is possible. D2 is a gate.
- **Q7:** there is no pool. The label stays for other homes.
- **Q8:** the roofs are pitched with gables and eaves. The roof edge is the eave line, informational; height rests on
  Kat hattı.

Closed by the review (rev 2 and rev 3):
- **Q2:** the extra labels Ortak kapı, Kontrol noktası, Ölçü bandı and Kat hattı are accepted.
- **Q3:** tap anchors are on and primary.
- **Q5:** the overlay is a dev toggle, default off, decided at E0.
- **Q9:** run A ends with a room after the second exterior segment; there is no separate rooms-first run.

## 17. Review fixes (architect, 2026-10-31)
| # | Finding | Applied in |
|---|---|---|
| 1 | Ground baseline tape; F1 max(1.5 %, 5 cm); facade tape optional | §7.1, §9, §11 step 2.2, §13 F1/F1f, §14 |
| 2 | `structureAlignment` and `footprintFit`; name P3-9's alignment | §8.3, §14 |
| 3 | One more room after the second exterior | §11 step 2.12 |
| 4 | Per-room `afterExteriorGate`; §10 gate wording | §4.1, §5.4, §13 S1 |
| 5 | Door alignment split; reveal tape; A3 informational, gate A1 + A2 | §8.3, §9.4, §13 |
| 6 | Height: triangulation primary, Kat hattı, roof informational, far raycast order | §6.3, §8.2, §10, §13 H1–H3 |
| 7 | Drift per 10 m, anchors primary, both raw and anchor, D3 step, F1f max(2 %, 10 cm) | §7, §11 step 2.2, §13 |
| 8 | Configuration: no reconstruction or texturing, gravity required, critical end, start rules, detector off, plane anchors only | §4.3, §5.2, §6.4, §11 |
| 9 | Entry: hold-still prompt, taps blocked, `entryGapMs`, `framesAdvancingAfterRun` | §5.3, §6.2 |
| 10 | Overlay: delegate identity, dev toggle, detach and frame check | §5.3 |
| 11 | `hasPreRun` in `probeFrameVerdict` / `probeFrameDiagnosis` (`:561, :584, :600`) and a test | §6.2, §12.1, §12.3 |
| 12 | Option B: phone raw plus live values; Mac script; run B cut; `upperPlanes` / `lightHint` deferred | §4.4, §6, §8, §0 |
| 13 | Facade lines from base taps; corners by intersection; G2 to the line; G2 tape from inside the balcony | §8.2, §9.2 |
| 14 | Crosshair only, farthest standoff, ground-level storey, E0 separate, about 60 min | §5.2, §11 |
| 15 | Anchors by name, far planes dropped, run files not committed, JS comment `:39`, size, debounced persist | §2, §6.3, §6.4, §8.1, §12.1, §12.2 |
| C1 | §5.2 verdict: room 0 is forced `undetermined` by code | §6.2, §12.1 |
| C2 | §10 gate is once per run | §4.1, §5.4 |
| C3 | §3.1 precedent is mid-scan and checks its cast | §4.1 |
| C4 | §4.3 delegate: compare identity, not nil | §2, §5.3 |
| C5 | Use `captureView.captureSession.arSession` | §4.1, §4.3 |
| C6 | Option plumbing `CapabilitiesModule.swift:293-295`, `MultiRoomProbeHost.swift:1275, 1298, 1305` | §5.1 |
| C7 | §2 vs §5.3 anchors contradiction | §2 "Probe-added anchors" |
| C8 | §3.3 step 1 wording (the cast is checked; the type is `ARRoomCaptureConfiguration`) | §3 b, §4.3 |
| D | Desk check of run 2 (finding 5 of the coordinator's list) | §3 |

**Re-review of rev 2 (2026-10-31, APPROVE WITH CHANGES):**

| # | Item | Applied in |
|---|---|---|
| R1 | Battery 80 % / nominal-fair at run start only; later ≥ 25 %; serious warns; critical ends; cool-down | §4.3, §5.2, §10, §11, §15 |
| R2 | Accept a nil configuration or `.gravity`; test | §4.3, §12.1, §12.3 |
| R3 | Line targets: section solve (h, e), step back ≥ 3 m; point triangulation for point targets; test along the edge | §6.3, §8.2, §10, §11, §12.3 |
| R4 | Chain links yaw + translation (≤ 1° → 0, else flagged), all entries in start order, broken → `footprintFit` | §4.2, §8.3, §14, §12.3 |
| R5 | Gate S2; A1/A2 per path; `chainVsHidden` informational | §13, §14 |
| R6 | Baseline walk within 1.5 m of each mark; optional far L | §7, §11 |
| R7 | Signed `fit` in `mergeMovement` rows; the Mac script applies the fits; parity test; §8.3 corrected | §8.3, §12.1, §12.2, §12.3 |
| R8 | Normals oriented away from the room centroid; group rejection after `structureAlignment`, recorded | §8.3, §12.3, §15 |
| R9 | One run length; Q2/Q3/Q5/Q9 closed; changelog | §0, §11, §16, §17 |
