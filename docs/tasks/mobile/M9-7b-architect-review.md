# M9-7b architect review (spec rev 2, head f121dbba)

Reviewer: independent architect sub-agent, 2026-11-15. Scope: `M9-7b-detector-box-accuracy-spec.md` rev 2, including the
owner answers. Read for interactions only, not edited: M9-6 rev 2 (`renoda-m9-6`, head 04448b49) and M9-7a (same worktree,
being edited in parallel).

## Verdict

| Slice | Verdict |
|---|---|
| S1a | **Not ready as written.** BLOCKs: none. Ready after the HIGHs H1–H7 are applied, and once split into S1a-1 (pure scene-engine function + sizes move), S1a-2 (worker) and S1a-3 (web). Owner answer Q1(c) moves to a new slice, S1c. |
| S2 | **Not ready (B1).** Ready after the DTO/deploy-order fix and the write-path correction (H8). |
| P1 | **Not ready.** Ready after H9–H11 and the storage/budget MEDIUMs. Gated on M9-6 S0, as the spec already says. |

The overall direction is sound. The apply-side rules are pure and room-level, the field is additive, and the 3D proxy is
log-only first and switched on per class. The rule "nothing gets worse than today's ray box" is the right safety net. The
problems are in the wiring: what the worker and the web actually do with the hints, the API's strict DTOs, and several
geometry and budget details of the proxy box that a Sonnet-level implementer would otherwise have to guess.

## What I verified

Verified by reading code at this head:
- Worker:
  - `score.ts:13-48,46-70,80-86`;
  - `size-auto.ts:9-10,13-17,37-55`;
  - `config.ts:19-37`;
  - `proposal.ts:147-229`;
  - `engine.ts:104-148`;
  - `core/objects.ts:304-337`;
  - `core/curtains.ts:1-53`;
  - `core/plan.ts:100-160`;
  - `core/group.ts:1-60`.
- Jobs: `packages/jobs/src/index.ts:128`; `room-match-population.ts:60-103`.
- Web: `matchPlacement.ts:1-110`; `matchPlan.ts:120-200`; `matchTypes.ts:125-140,187-301`.
- Scene engine: `floorPlacement.ts:370-416`.
- Scene schema: `index.ts:193-262` (`CapturedObjectSchema` is a non-strict `z.object`); `retypeCapturedObject.ts:19-40`.
- API:
  - `main.ts:33-34` (`whitelist` + `forbidNonWhitelisted`);
  - `room.dto.ts:422-440,536,582-607,613-679`;
  - `rooms.service.ts:1105-1130`;
  - `homes/capture/dto/home-capture.dto.ts:32`;
  - `designs.service.ts:960-1030` (`assertMatchBacking`);
  - `sharing.dto.ts:82`;
  - `room-match-decisions.ts:4-74`.
- Mobile JS: `markDefaults.ts:1-90`; `normalizeCapture.ts:488-590`.
- iOS:
  - `RoomFrameTap.swift:1-60`;
  - `RoomDepthShadowMath.swift:75-210`;
  - `RoomDetector.swift:225-360`;
  - `RoomCaptureHost.swift:300-340,484,629-631`;
  - `CaptureUtilities.swift:140-158`;
  - `RoomDetectorMath.swift:310-311,355-362,402,505-523,540-616,639,835-852`;
  - `RoomCropGen.swift:300-370`;
  - `tests/run-host-tests.sh`.
- Legal: `packages/legal/documents/detector/tr/v1.md`; `privacy/tr/v1.md:77`.

Not verified (taken from the spec): `buildPlacedItem.ts:47-133`, `mountRules.ts:49-64`, `RoomCaptureHost.swift:376`,
`RoomDetectorMath.swift:400-416,490,805-832,1019-1155`, `SurfacePlacement.swift`, `RoomSurfaceLane.swift`,
`LV-0-results.md`, and the §2 SQL numbers.

## BLOCK

**B1. S2 breaks every capture upload when the new mobile build reaches an API that does not know the field.**
`apps/api/src/main.ts:33-34` runs the global `ValidationPipe` with `whitelist: true, forbidNonWhitelisted: true`.
`CapturedObjectInputDto` (`room.dto.ts:582-607`) is nested with `@ValidateNested` + `@Type` (`:679`), so an unknown
`captureQuality` property is a 400. `CaptureHomeRoomDto` extends `CaptureRoomDto` (`home-capture.dto.ts:32`), so home
capture fails the same way, and so do uploads queued on the phone. Rev 2 says "the mobile app ships it as a JS change in the
next build", with no API change and no order.
- Fix: the DTO gets `@Allow() captureQuality?: unknown`, the precedent being `raisedAreas` (`room.dto.ts:613-622`). The
  service parses it with the zod schema and **drops an invalid value silently**; it never answers 400 on it.
- **The API ships first.** The mobile build that sends the field is released only after the API is live on every
  environment it talks to (local, renoda.app).
- In `CapturedObjectSchema` the field is `CaptureQualitySchema.optional().catch(undefined)`. Without `.catch`, a `v: 2`
  object fails `RoomDocumentSchema` and takes the whole room with it.

## HIGH

**H1. Rule 1 (floor level) as written still refuses the 9 plants.** `buildMatchedItem` compares twice
(`matchPlacement.ts:74-93`): it passes `observedBaseY` and `previous` into `resolveFloorPlacement`, **and** it refuses when
`|placed.y − object.position.y| > MATCH_LEVEL_TOLERANCE`. The spec only changes the first. Two more gaps:
- `levelOfFootprint` (`floorPlacement.ts:397-410`) returns the *lowest touched* level for a straddler. It has no straddle
  signal, so `STRADDLES_LEVEL` cannot be computed from it. A new export around `fitOf` is needed.
- **xz bias.** The native FLOOR anchor is the ray through the 2D box bottom, intersected with the RoomPlan floor plane
  (`RoomDetector.swift:282-293`). For an item standing on a podium of elevation e, seen from camera height H, that hit
  lies behind the item by a factor H/(H − e). With H = 1.4 and e = 0.35 that is +33 %: at 2 m range the saved centre is
  about 0.65 m too far. So the footprint rule 1 tests is displaced and can miss the podium or straddle it. S1 cannot
  correct this (the saved object keeps no view direction), and the risk section does not mention it.
- Fix:
  - change both comparison sites;
  - add `levelFitOfFootprint` returning `{ fit: 'one' | 'straddle', levelId, y }`;
  - a lifted item gets the reason `LIFTED_TO_LEVEL` and is CHOOSE, never AUTO, until P2 gives a measured base and centre.

**H2. Worker/web parity is not guaranteed, and the run identity does not cover it.**
- The web is told to "take the hint" (§3.2 web wiring) but not where the hint comes from. If the web recomputes
  `detectedPlacementHints(room)` while the stored proposal was made by older hint logic, apply diverges from what the
  review showed.
- `params.detectedHintsVersion` is not part of the run identity. `MATCHER_VERSION` is (`packages/jobs/src/index.ts:120-128`).
- Fix:
  - the worker carries its outputs in the proposal: `entry.place` (exists) and a new optional `entry.level { levelId, y }`;
  - the web parses `entry.level` leniently in `matchTypes.ts` (a malformed one is dropped and `parseProposal` never returns
    null for it) and applies what the worker decided;
  - S1a bumps `MATCHER_VERSION` to `p1b.4`.
- **Owner impact:** `resolveThresholds` (`room-match-population.ts:84-94`) skips approved PHOTO tables of other versions.
  The bump therefore switches any approved p1b.3 photo-AUTO table off until it is approved again.
- The hint function takes only `room`, but §3.1 cites design edits (`capturedEdit.move/hidden/replacedByItemId`). Make the
  hint strictly room-level (`visible`, `userCorrected`, `source`). The design-level skips stay where they already are, in
  `planMatchApply` (`matchPlan.ts:149-155`).

**H3. Rule 7 is under-specified, and in mode `fits` it loosens AUTO instead of narrowing it.**
- **No axis mask exists.** `fits`, `weightedErr` and `sizeEval` (`score.ts:34-70`) take plain `Dims` with no per-member
  axis mask, and one C group can mix DETECTOR and MANUAL members (MANUAL marks also carry a default depth, `markSize`).
- **`fits` decides more than AUTO.** It decides `benzer` against `keep-box` + `approximate` (`plan.ts:147-156`), and it is
  the `fits` input of the calibrated photo predicate (`proposal.ts:202`).
- **In mode `fits`, rule 7 widens AUTO.** Dropping d from `fits` makes more detector entries pass. Every non-approximate
  `fits` entry is AUTO there (`proposal.ts:207-224`), so more detector objects are auto-placed, as `autoLoose`.
  Example: a wall AC with d = 0.25 (default) against a 0.20 m product fails today (|0.05| > 0.04) and would pass.
- **The default axis still steers.** If d stays in the size *score* and in the w/d swap choice, a default axis still ranks
  candidates and can rotate a floor product by 90°. M9-7a counts exactly those swaps.
- Fix (rev 3 §3.2 rule 7):
  - for a DETECTOR member, an axis whose status is not `MEASURED` (`CLAMPED` included) is masked out of `fits`, out of the
    size error and out of the orientation choice;
  - `sizeDeltaCm` keeps all three axes, because M9-7a infers the orientation from it;
  - MANUAL is unchanged in v1, and the spec says so;
  - the "narrows" claim is corrected, and the `fits`-mode widening goes to the owner (new Q9).

**H4. Opening-bound curtain runs cannot be built as "an extension of `curtainRuns`".**
- `curtainRuns` runs inside one C group (`plan.ts:114-125`). C groups require every axis within 10 %
  (`group.ts:29-34`), so a 0.4 m fragment and a 0.9 m panel on the same window are never in one group.
- `places` is set only for `run.length > 1`, so a single bound curtain gets no `place`.
- `RUN_MAX_WIDTH = 2.8` (`curtains.ts:8`) splits a run for a window wider than 2.5 m once the 2 × 0.15 m overhang is added.
- Fix:
  - binding happens **before grouping**, in `objectsFromRoom`;
  - the bound members of one opening become one synthetic run object (the leader keeps its id; the members are listed);
  - the run dims go through the existing `runDims` hook (`plan.ts:64,114`);
  - every bound curtain, single ones included, gets `place`;
  - opening runs are exempt from `RUN_MAX_WIDTH`.
- State that `!entry.place` (`proposal.ts:200,207`) keeps bound curtains out of AUTO **by design**.
- State also that in the SIZE pass a curtain without a photographed curtain is `keep-box` anyway (`plan.ts:154`), so the
  binding matters for the PHOTO pass and for the web placement.

**H5. R5 (duplicates) rests on a wrong premise, and its twin stays visible.**
- "Observations that close would have fused natively" is not how fusion works:
  - `detectorFuse` (`RoomDetectorMath.swift:835-852`) adds an observation to the nearest cluster within the radius; two
    clusters whose medians drift closer are never re-fused;
  - the native **ground merge** (`:505-523,540-616`) already merges *related* FLOOR/CEILING clusters of one key up to a
    per-key cap (chandelier and plant 1.5 m, AC 0.8 m);
  - wall boxes are merged natively when they overlap or lie within 10 cm (`:400-416`, from the spec).
- **False positives.** A pure "centre < 0.35/0.4/0.6 m" rule demotes real items: pendant pairs over a dining table, a
  gallery wall of 30 cm frames (the WALL radius is 0.4 m) and grouped plants.
- **The twin stays.** `planMatchApply` hides only `entry.place.members` (`matchPlan.ts:166-172`). So the demoted twin
  stays a visible box next to the placed product.
- Fix:
  - R5 applies to FLOOR/CEILING only and mirrors `detectorGroundRelated` plus the per-key cap (an editor replay of the
    native merge, for rooms captured before it, or when reseat moved the medians);
  - and additionally requires **(a)** the smaller box's centre inside the larger box in 3D, **and (b)** the volume overlap
    ≥ 50 % of the smaller;
  - never WALL, never curtains (runs handle those);
  - components are built by union-find; the largest volume is kept, ties broken by id;
  - whether the twin is hidden when its kept object is replaced goes to the owner (new Q8). The recommendation is to hide
    it, the way run members are hidden.

**H6. Owner answer Q1(c) ("ask in review whether a window is behind the curtain") is not specified at all.**
- Rule 3 still says "pending owner Q1". None of these exists:
  - a question key or options;
  - grouping (22 boxes would ask 22 questions);
  - the effect of "yes";
  - where the answer lives (decisions are per design; the worker never reads them);
  - R3's new behaviour.
- The existing `kind: 'question'` entries plus the answer validation in `room-match-decisions.ts:67-74` (answers come from
  `question.options`) can carry it.
- Fix: a new slice, **S1c**:
  - one question per wall: key `curtain-behind`, options `window | balcony-door | none`;
  - the entry keeps its candidates (unlike R1);
  - the answer is per design;
  - "window" or "balcony-door" turns the row into an open choose row with the measured width (still `approximate` for a
    fragment);
  - "none" keeps the box;
  - R3 becomes this question for doors narrower than 1.2 m instead of a silent KEEP (the owner's answer says it covers those);
  - no opening is created in the room.

  Whether "yes" should also add an opening to the room (a room edit) is an owner sub-question (Q1d). S1a ships NO_OPENING
  as LOW/approximate with R3 unchanged.

**H7. LOW entries need a defined candidate list.** Rev 2 says a LOW entry is "approximate (CHOOSE) — Yaklaşık: en yakın
ürün". In `plan.ts:157-161`, approximate re-ranks by **size** only. For a LOW object whose width is clamped at a minimum
(an AC at 0.5 m whose true width is about 0.9 m), the nearest-size product is the smallest AC, which is systematically wrong.
- Fix:
  - LOW sets `approximate` on the entry **without** the size re-rank;
  - the group's candidates are scored with the masked axes (H3);
  - the reason code is `LOW_QUALITY`, with a Turkish line naming the first reason;
  - a LOW object is planned as a singleton group, so it never shapes an OK group (the R3/R4 rationale, `engine.ts:136`).

**H8. S2's write-path model is wrong.**
- `UpdateRoomDto` has no `capturedObjects`, only `capturedObjectVisibility` (`room.dto.ts:536`), so "stripped from client
  PATCH bodies" is moot.
- The real writers are:
  - capture create, which spreads `...o` (`rooms.service.ts:1121`);
  - retype, where `retypeCapturedObject` spreads `...object` (`retypeCapturedObject.ts:34`) and the field would survive
    unless it is deleted next to `generatedModel`.
- "Removed when the user moves the object" cannot be implemented: a move is a per-design `capturedEdit`, never a room write.
- Fix:
  - the capture paths parse it (B1);
  - retype deletes it;
  - a move is handled by the consumers (S1 already ignores moved objects at apply);
  - `wallIndex` is dropped from v1, because a later polygon edit makes it stale and S1 re-derives the wall anyway.

**H9. P1 floor/support snapping is inconsistent with the rejection band, so it will invent podiums.**
- Samples within ε = 0.03 + 0.01 × range of the floor, or of a RoomPlan box face, are rejected (§3.6.2 step 4). The lowest
  kept sample therefore sits about ε above its support: 5–7 cm at 2–4 m.
- The floor snap is 0.06 m (§3.6.3 step 3), so a plant at 3.5 m gets a 6.5 cm fake `baseAboveFloor`.
- The test "`baseAboveFloor` = 0.35 ± 0.02 on a podium box" cannot pass, because the kept bottom is ε + up to one voxel
  above the top face.
- Fix: **support snap.**
  - When the p3 bottom lies within `ε(range) + 1 voxel` of a support plane, the bottom *is* that plane. Support planes:
    the live floor, the top face of a RoomPlan box under the footprint, and a measured raised level.
  - Otherwise the bottom is measured, with a minimum podium of 0.12 m. A base between the snap band and 0.12 m snaps to
    the floor and is flagged `lowBase`.
  - The same rule applies to the wall standoff (back = wall plane) and the ceiling top.

**H10. P1 does not say which hull axis is w, and the yaw has no front.**
- The min-area rectangle gives an axis pair modulo 90°. The spec never says which side is w (the face the camera saw)
  and which is d, so w and d can swap between fits.
- The result also carries no facing. The normaliser would write it to `rotationY`. M9-7a's R5 (NO_FACING) detects "no
  facing" as `|rotationY| ≤ 1e-9` far from walls, so it would stop firing and a hull axis would be taken as a front.
- Fix:
  - u (w) is the rectangle axis most perpendicular to the store's mean admitted view direction; d is the other;
  - yaw is reported in the `rotationY` convention (`atan2(nx, nz)` of the front normal; the front faces the mean camera
    side, as `detectorClusterBox` does, `RoomCropGen.swift:357-363`);
  - yaw hysteresis: a new fit replaces the yaw only when it differs by more than 10° on two consecutive fits;
  - `captureQuality.facing: 'WALL' | 'VIEW' | 'NONE'` goes into **S2 v1 now**. M9-7a must read it instead of the
    `rotationY == 0` test. This is a coordination item: M9-7a also says "no MATCHER_VERSION bump" while S1a needs one.

**H11. P1 store structure, determinism and budgets are not implementable as written.**
- **Determinism.** A Swift `Dictionary` iterates in a per-process random order, so any order-dependent step (hull ties,
  percentile ties, eviction ties) makes goldens flaky.
- **Memory.** Dictionary capacity rounds to a power of two (2048 buckets for 1024 voxels). That is about 28–30 KB a store,
  or 2.8 MB for 96 stores, which already exceeds the 2.5 MB assert.
- **Fit.** The 26-neighbour support over "60 dirty × 1024 voxels" is about 1.6 M hash lookups, which is unlikely to fit
  5 ms. Realistically, 4–6 proxy detections at 1 Hz dirty about 6–12 stores per second.
- Fix:
  - a flat `ContiguousArray` of 12-byte voxel records, with an open-addressing `UInt16` index of 2048 slots per store
    (4 KB) and deterministic hashing; that is about 16 KB a store, or 1.6 MB for 96;
  - iteration in insertion order;
  - the fit gate becomes 12 dirty stores × 1024 voxels ≤ 5 ms (Mac `-O`), with a separate snapshot gate of all 96 stores
    ≤ 60 ms (at Done, off the per-frame path).

## MEDIUM

- **M1. Rule 5 (INSIDE_ROOMPLAN) must be a 3D test** (footprint and y range, as R4 is, `objects.ts:328-336`). A 2D
  footprint test flags wall art above a sideboard. Rev 3 says 3D.
- **M2. Rule 6's table move is incomplete.** For unlisted keys, `detectedMarkSize` depends on `markSize`, `sizes` and
  `generic` (`markDefaults.ts:26-38`). Move all of them. A **third copy** exists natively, `detectorBoxSpecs`
  (`RoomCropGen.swift:315-324`), and its unlisted-key rule differs (0.1–2.5 m, not half to twice the default). P2 needs one
  source: the ranges are sent in the class table (`detectorClasses.ts`) and decoded natively, or a parity test covers all
  three copies.
- **M3. Rule 2 (wall-end clamp)** must name the wall function. Use the same nearest-wall-with-yaw-tie-break as
  `buildPlacedItem` (not verified), exported from scene-engine.
- **M4. R5 order and interactions.** Order: R3 → R4 → R5 → kitchen → R1/R2. A pair where either member is `userCorrected`
  is skipped. A twin that is a member of an R2 pair is not demoted (the question wins).
- **M5. P1 "generalise `roomDepthExtremeY`" contradicts "`c4-golden` unchanged".** The existing pass reads up to 400 samples
  with a ±0.3 m band. A 256-read generalisation changes C4's `bottomY`/`topY`. Fix: the proxy gets its own strided pass;
  the existing functions stay byte-identical. At 256 reads the cost is negligible.
- **M6. Coverage at 1 Hz.**
  - At 128–256 strided reads over a large box, the sample spacing is about 8 cm, larger than the 4 cm voxel. Each voxel is
    hit in about 25 % of frames, so with 3–5 frames few voxels reach "≥ 2 frames". A wall AC face of about 120 voxels
    gets about 20 supported voxels from 3 frames, under the bar of 24.
  - Fix: a deterministic per-frame stride phase (offset by `frame mod stride` in x and y), and a support bar scaled to the
    projected box area (`max(12, 0.15 × expected surface voxels)`).
  - Also, choose the 6 (4 at `fair`) proxy detections by **need** (stores under 3 frames first), then by score. Otherwise
    high-score spotlights starve plants.
- **M7. Raw depth only.** `smoothedSceneDepth` is temporally filtered and lags under motion. The proxy accumulates raw
  `sceneDepth` only; frames with only smoothed depth are counted as `noRaw`.
- **M8. Eviction hysteresis.** Evict only a store that has been outside the best 96 for ≥ 5 s and has no fit with
  `src: depth`. Otherwise rank churn empties stores before they reach 3 frames.
- **M9. Drift.** A store whose cluster median moves more than half the fuse radius from the store's centroid is reset and
  counted as `driftReset`. Voxels are otherwise immortal and a relocalisation smears them.
- **M10. Aspect guard.** Back-projection uses the same `FrameSample` (pose, intrinsics, image resolution and depth from
  one `ARFrame`, `RoomFrameTap.swift:26-42`). It is correct when the depth aspect equals the image aspect. P1 skips and
  counts a frame whose aspects differ by more than 1 %.
- **M11. Extents.** Use unweighted occupancy percentiles over supported voxels, or weight by distinct frames, not by
  `hits`. Hits over-weight the side seen most and bias the extents.
- **M12. The seam signature.** `detectorBox3d(cluster:, store:, ...)` takes one store, but a merged lead needs its members'
  union. The seam should read a **fitted-box cache** keyed by lead `clusterId` plus the hash of the member set, which the
  1 Hz fit fills. It must not fit inside the plan.
- **M13. "Footprint" in step 4** ("outside the footprint by more than 0.1 m") is undefined. It means the live floor polygon
  (`snapshot.edges`).
- **M14. Test target sources.** `proxy`/`proxyopt` need `RoomCropGen.swift` (for `detectorClusterBox` and `deltaVsRay`),
  which is pure (`RoomCropGen.swift:1-6`). The "depth list + `RoomProxyBoxMath.swift`" in rev 2 does not compile the
  comparison.
- **M15. The web parser and the reason codes.** New entry fields (`level`) and reason codes (`R5`, `LOW_QUALITY`,
  `CURTAIN_BEHIND`) must not make `parseEntry` reject the entry. An unknown reason code already falls back to `reasonTr`
  (`matchCopy.ts:11`). New Turkish copy keys are optional.
- **M16. Validation timing for S2's "re-tune after scan day".** `score` and `n` are not stored anywhere today, so the
  thresholds (score < 0.6, n < 5) cannot be checked against the 7 scans. A LOW share above 40 % of a room's detector
  objects on the first scans means the bars must be revisited before S2's LOW is relied on. Log `lowQuality` per room in
  the run counts.

## LOW

- L1. Name clash: `captureQuality.tier: 'LOW'` (native A1c) against `quality: 'LOW'` (hint). Rename the hint's to
  `hintQuality`, or keep it and document both.
- L2. `lastFrame` as `UInt16` wraps after 65 535 admitted frames (about 18 h at 1 Hz). That is acceptable, but compare it
  modulo 2^16.
- L3. ARKit `sceneDepth` is commonly 256×192, but the spec is right to log it rather than assume it.
- L4. The fragment rule "w at the 0.4 m bound" duplicates `CLAMPED_W` for curtains. Keep one definition.
- L5. `assertMatchBacking` (`designs.service.ts:960-1030`) needs no change: R5 and LOW KEEP entries carry no candidates,
  so they never back a MATCH item, and bound-run members are hidden, not replaced. This is confirmed, not a change.
- L6. RoomPlan-window P3 code and other readers: zod strips unknown keys, so older parsers lose the field silently. The
  raw-JSON readers (`homes.service.ts:190`) are unaffected, and shares exclude `capturedObjects` (`sharing.dto.ts:82`). Any
  code that re-parses with an *old* schema and **writes back** would drop the field; none was found in the API at this
  head.

## Privacy and consent (for the lawyer list, not a blocker)

- Depth samples and voxels stay on the phone, are never logged and are dropped at `stop()`. Only box numbers leave, and
  they are in the class of today's `size`/`position`. That matches "Renoda'ya giden: türü, ölçüsü ve odadaki yeri, bir kutu
  olarak" (`detector/tr/v1.md:6`).
- The DETECTOR text, however, says recognition is done "kamera görüntüsünden" (`:3`). P1/P2 *measure* the box from the
  LiDAR depth inside the detector box, and the B-shadow/C4 already read depth, log-only. The privacy text mentions the depth
  sensor for scanning in general (`privacy/tr/v1.md:77`).
- Lawyer item (proposed L14): does the DETECTOR consent text need to say that the depth sensor is also used to measure the
  recognised items' boxes? Only box numbers are sent; raw-scan sharing already covers "sayısal ölçümler" (`:7-9`). Legal
  texts are not edited here.

## Answers to the brief's specific questions

- **Does R5/LOW → KEEP/CHOOSE interact correctly?**
  - With `fits` mode: LOW sets `approximate`, which both AUTO branches already exclude (`proposal.ts:200,207`). The `fits`
    widening is H3.
  - With R3/R4: they run first (`engine.ts:136-147`); R5 is added after them (M4).
  - Banner counts: they derive from rows; `proposalCounts` gets `lowQuality` and `r5` through `extra`.
  - `assertMatchBacking`: unaffected (L5).
  - MATCHER_VERSION and approved calibration tables: H2.
- **The M9-7a yaw spec:** H3 (`sizeDeltaCm` unchanged) and H10 (facing field, version-bump coordination).
- **Is the "ask in review" question specified?** No (H6).
- **Is `captureQuality` truly additive?** Yes for the zod readers (non-strict object; with `.catch` it never breaks a room).
  **No** for the API DTO (B1). Writers: H8.
- **Geometry.**
  - The back-projection and the timestamp are correct: same `FrameSample`, normalised → image scaling, planar depth.
    Add the aspect guard (M10).
  - Rejection bands: H9.
  - Yaw stability: H10.
  - Percentile bias: M11. The p3–p97 + 1 voxel extent under-reads a uniform face by about 2–4 % over 0.6–2 m, which is
    acceptable.
- **≥ 3 frames with ≥ 35° spread at about 1 Hz.**
  - Wall items: ≥ 3 frames is realistic in a walk-past (about 10 s in view). They need no spread.
  - Free-standing floor items reach 35° only when walked around. Expect `default` d for most of them, as rev 2 already
    says, and coverage is the real limiter (M6).
- **Thermal:** consistent. No frames arrive at `serious`; at `fair` the budget is halved.
- **The M9-6 S0 cache and the live plan:** the stores are keyed by a stable `clusterId` (`RoomDetectorMath.swift:310-311`),
  outside the struct. The seam: M12.
- **Testability:** the synthetic ray-cast fixtures are adequate. Add `RoomCropGen.swift` to the sources (M14), plus
  determinism tests (H11).
