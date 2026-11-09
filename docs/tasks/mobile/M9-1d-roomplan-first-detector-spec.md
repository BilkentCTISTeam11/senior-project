# M9-1d: RoomPlan-first detector (vote labels on RoomPlan boxes, depth-position the rest) (rev 2, 2026-11-09)

Status: architect re-check text fixes applied 2026-11-09; ready (SHIP pending owner answers O11, O14). No code is changed by this document. Paths are relative to
`apps/mobile/modules/capabilities/ios/` (Swift, "ios/") or `apps/mobile/src/` (TS) unless stated.
Raw scan used as evidence: the owner's `~/Downloads/1794174131448-86946717-C89A-452F-93BE-8D9E0F83F2BD.json`
(own home, 301 s, read for structure and numbers only).

## 1. Problem and owner direction (2026-11-09)

After a phone scan the YOLOX-s detector produced extra proxy boxes: mirror reflections became objects, RoomPlan-covered
furniture was duplicated or mislabelled, objects were boxed where nothing exists, a chandelier was mispositioned.

Owner-approved direction:
1. For the RoomPlan categories (storage, sofa, table, chair, bed, refrigerator, oven, dishwasher, washer/dryer, sink, toilet,
   bathtub, fireplace, television, stairs) the RoomPlan box is the only geometry. The detector creates no box for them; it votes a
   sub-type label (wardrobe, TV unit, kitchen cabinet, sideboard) onto the RoomPlan object.
2. For classes RoomPlan cannot see, keep detector boxes but position them from LiDAR depth, with at least 3 observations from
   sufficiently different viewpoints, and reject points beyond walls or outside the footprint (this catches reflections seen from several viewpoints by triangulation; on the depth path a reflection lands on the mirror wall, see B4).
3. Review screen: suggestions still need approval ("Önerilen eşyalar"); low-confidence ones default to off.

## 2. Current behaviour (verified in code) and what the scan shows

### 2.1 Pipeline today
- The tap samples ARKit's `currentFrame` at 2 Hz on the main thread (`RoomFrameTap.swift:67` `rate: Double = 2`, `:128-175`) and hands an
  immutable `FrameSample` to consumers on one utility queue (`:163-167`). `FrameSample` holds pose, intrinsics, `capturedImage` and only two
  booleans, `hasSceneDepth`/`hasSmoothedSceneDepth` (`RoomFrameTap.swift:18-19,30-31`). No depth buffer is copied or kept.
- `RoomDetector.roomFrameTap` (`RoomDetector.swift:149-232`): YOLOX-s inference, then per detection with score >= 0.5 and a mapped key it
  casts the 2D anchor ray (`:203-206`) at RoomPlan walls and at the single floor/ceiling plane (`:207-210`) and fuses the nearest allowed hit into a
  cluster (`detectorFuse`, `RoomDetectorMath.swift:534-547`). Anchors: CEILING uses the box top edge, FLOOR the bottom edge, ceiling lights/rugs the
  centre (`RoomDetectorMath.swift:114-118`). Size comes from box pixels and the plane distance (`:215`). **LiDAR depth is never read.**
- Mark planning (`detectorMarkPlan`, `RoomDetectorMath.swift:452-501`) already knows the RoomPlan classes: `reason()` returns `roomPlanDuplicate`
  for `entry.roomPlanDuplicate` (`:304`), set from the TS `duplicates` set (`detectorClasses.ts:69`, passed at `:113`). Such clusters are never
  marks and never published to the crop recorder (`publishClusterBoxes`, `RoomDetector.swift:235-252`, requires `eligible`).
- Reflection heuristics exist but are 2D/plane based: `opening` (glass-prone class inside a live door/window, `RoomDetectorMath.swift:476-478`),
  `reflection` (wall art inside an accepted mirror box, `:479-481`), TS drops floor/ceiling boxes more than 0.5 m outside the footprint
  (`normalizeCapture.ts:56,471-475`).
- Detected marks leave native as `marks[]` (`RoomMark.json`, `SurfacePlacement.swift:271-301`; `RoomCaptureHost.swift:481-485`), become `source: 'DETECTOR'`
  objects flagged `meta.objects[i].suggested` (`normalizeCapture.ts:480-487`, `capture/types.ts:128-140`) and are listed one by one with Ekle/Kaldır
  plus "Tümünü ekle" (`capture/ObjectCorrections.tsx:136-224`, `capture/store.ts:162-182`). Nothing is pre-selected, but add-all adds every row.
- RoomPlan objects already get a context classifier: `classifyCapturedObjects` (`normalizeCapture.ts:568-580`, `packages/scene-engine/src/captureClassify.ts`)
  returns `{key, ruleId, confidence: 'high'|'low'}` and already derives wardrobe, sideboard, TV unit, kitchen cabinet from geometry and room context.
  The vote is a second, independent signal for the same decision, not a new capability.
- GEN photos: `RoomCropRecorder.recordGen` photographs RoomPlan objects plus the first `maxClusters` cluster boxes from
  `DetectorClusterMailbox` (`RoomCropRecorder.swift:96-98,184`); a cluster that becomes a detected mark keeps its views as `det:<clusterId>`
  (`:313`, `normalizeCapture.ts:484-486`).

### 2.2 What the owner's raw scan shows (numbers)
- 710 clusters, **476 (67 %) are RoomPlan-class** and all carry `reason: roomPlanDuplicate`. The saved `marks` contain 36 detected items and
  **none is a RoomPlan class** (curtain 10, plant 8, wall art 5, chandelier 5, mirror 3, range hood 2, air conditioner 2, rug 1).
  Consequence: the suppression of RoomPlan classes at mark level already works for this scan. The duplicates the owner saw do not come
  from RoomPlan-class marks; see 2.3.
- The 476 dead clusters cost 187 KB of a 612 KB detector block; the hard ceiling is 1,000,000 bytes (`RoomDetectorMath.swift:599`). `post` (fusion +
  publish) is p50 97 ms, p95 110 ms per frame, thermal state `fair` for all 301 s; inference p50 17 ms. Fusing 476 useless clusters is a direct cost.
- All 5 chandelier marks sit at y = 0.91 (the fused ceiling plane) with x 5.34 to 5.67 and z -3.71 to -2.08, a 1.6 m spread for what is one or
  a few fixtures; n 3 to 9, scores 0.90 to 0.95. Count and score therefore do not separate true from false ones; depth consistency has to.
  Geometry explains it: a fixture hanging 0.4 m below a 2.7 m ceiling, seen from a 1.4 m camera 3 m away, has its top edge ray hit the ceiling
  plane at about 4.3 m (ratio 1.3 / 0.9), a 1.3 m horizontal error. Plane ray-casts cannot be right for anything that hangs.
- Floor clusters sit at two heights (-1.81 and -1.53) and the scan has stairs; `PlacementRoom` has one `floor` and one `ceiling` value
  (`SurfacePlacement.swift:158-168`, median of wall tops). Multi-level rooms need care (O6).
- The raw scan cannot be re-projected: `frames[]` rows hold only `t, n, ms, preprocess, post`; `detections[]` hold `t, cls, score, box (normalised), placed`;
  there is no camera pose, intrinsics or live RoomPlan object list. 4,508 of ~6,000 detection rows were dropped by the 3000-row cap
  (`RoomDetector.swift:69-70`, `stats.detectionRowsDropped`), and 874 of the 1,492 kept rows are RoomPlan classes.

### 2.3 Where the duplicates come from (answer to the old question O1)
Two sources, both visible in the saved scan (marks are listed by n, size, world x/z):
- **(a) Split clusters.** Online fusion (`detectorFuse`, `RoomDetectorMath.swift:534-547`) keeps a drifting median and nothing re-merges floor or ceiling
  clusters afterwards; `detectorMergeWallBoxes` (`:365-438`) handles wall boxes only (keys in `detectorMergeKeys`, `:352`). Examples: a plant n=20 at (5.54,-4.85)
  has an n=5 mark 0.69 m away; an n=16 plant cluster was dropped as `duplicate`; two n=3 plants (1.56,-5.89) and (1.86,-5.36) are 0.61 m apart, just past the
  0.6 m floor radius (`:314`); a curtain n=49 (2.19 m wide) has a 0.31 m curtain n=9 0.44 m away (not merged; cause not investigated, O12); one curtain mark measures
  0.02 x 0.06 m (n=14, an eligible mark with no size gate).
- **(b) Detector-only marks on top of RoomPlan boxes.** Nothing tests a detector mark against RoomPlan geometry. Plants n=3 at (1.86,-5.36) and (1.56,-5.89) lie inside
  the RoomPlan sofa footprint (distance 0.0); a plant n=5 at (6.16,-4.55) lies inside a RoomPlan storage box (a 1.95 m cabinet); a plant n=3 at (6.27,-5.58) is 0.12 m from the
  footprint of RoomPlan table 27 (0.77 x 0.56 x 0.75 m, which may itself be a pot). They are floor plane hits, so "on top of" and "inside" cannot be told apart today.
- RoomPlan itself holds an `oven` (0.63 x 1.19 x 0.62 m) and a `stove` (0.63 x 0.02 x 0.62 m) at the same x/z, a duplicate inside RoomPlan's own output.

## 3. Options considered

| Topic | Option 1 | Option 2 | Choice |
|---|---|---|---|
| RoomPlan-class labels | Vote by reprojecting RoomPlan boxes into frames and matching 2D detections (per-object evidence) | Keep fusing clusters on planes and match clusters to boxes afterwards (what the replay below approximates) | 1. Cluster-to-box matching inherits the plane error and class noise (bed/toilet/table clusters land next to sofas). |
| Applying a vote | Auto-relabel when confident | Offer as a suggestion needing approval | 2. Matches the rule that suggestions on existing items need approval and the "Önerilen eşyalar" principle. Trade-off: one tap per label. |
| Position for hanging/free items | LiDAR depth median in the box | Multi-view ray triangulation (no depth) | Depth primary, triangulation as the same-consistency-check fallback; both give a 3D point that is tested against the footprint. |
| Mirrors and reflections | Trust the depth point | Wall-plane placement plus a 2D veto and triangulation (B4) | Option 2. LiDAR on a mirror returns the mirror surface, so a reflection's depth point lies ON the wall and passes the footprint test; only triangulation converges behind the wall. |

## 4. Part A: vote labels, stop fusing RoomPlan classes, log for replay (no depth needed)

### A1 Stop creating geometry for RoomPlan classes
- In `RoomDetector.roomFrameTap`, skip the ray-cast/`detectorFuse` branch when `entry.roomPlanDuplicate` (`RoomDetector.swift:201-221`). These
  detections feed only the vote board (A2) and a compact `voteRows` log (A4). Expected effect on the owner's scan: 476 fewer clusters, `post` cost and
  block size down by roughly a third (estimate, to be measured).
- Keep `reason == roomPlanDuplicate` in `detectorMarkPlan` as defence in depth (a class mapped late).
- DEBUG overlay: draw only non-RoomPlan classes (`RoomDetector.swift:198`) so the debug view matches the product.
- Candidate additions to the RoomPlan set, pending O2 (`detectorClasses.ts:4-68`): `hob` (RoomPlan `stove`), `stool` (RoomPlan `chair`; the classifier already splits
  stools by height, `stoolHeight`). `sink`, `fireplace`, `stairs` have no detector class today (`sink: null`). RoomPlan objects lower than 0.1 m (the 0.02 m `stove`) never receive
  votes. The RoomPlan-internal `oven` + `stove` overlap is only logged (`roomPlanOverlaps`: footprint IoU >= 0.8); RoomPlan geometry is not edited here (O10).

### A1b Split-cluster re-merge and size gate (source (a))
- New pass `detectorMergeGroundClusters` in `RoomDetectorMath.swift`, run in `detectorMarkPlan` next to `detectorMergeWallBoxes`, for `floor` and `ceiling` clusters of one key:
  merge when the centre distance is <= max(class radius, half the larger footprint diagonal) or the footprints (size x size, or width x depth for flat keys) overlap
  or lie within 0.15 m, transitively. The merged cluster keeps the lead's `clusterId`, sums `n`, takes the union size capped by the per-key limit already in `detectorBoxSpecs`
  (`RoomCropGen.swift:313-326`), and absorbed members get `reason: merged` as for walls. A small cluster whose centre lies inside a larger same-key footprint is absorbed even without
  the gap rule. Extend the wall pass with the same containment rule (curtain case).
- Size gate: a cluster below a per-key minimum (default 0.10 m in either dimension; curtain 0.3 x 0.5, plant 0.15 x 0.2; table in `markDefaults.ts`) gets `reason: tiny`.
- B2's track radius (0.3 m) would split more than today's 0.4/0.6 m radii (`:314`); tracks therefore use the per-key radius >= the key's half diagonal AND run this same
  re-merge pass on tracks.

### A1c Detector marks inside RoomPlan boxes (source (b))
At snapshot, against the frozen live RoomPlan objects (same frame as the cluster positions), for every non-flat detector mark (not `textiles.rug` and the other `FLAT_DETECTED_KEYS`;
curtains and wall art are tested only against their wall box, not furniture):
- point strictly inside a RoomPlan box (3D, grown by 0.05 m). With plane placement the y is the floor, so a plant ON a table or sofa is
  indistinguishable from one inside it. **Before Part B, every mark whose point lies inside a RoomPlan box is tier `low` (kept, `overlap: "roomPlan"`), never rejected.** Only once Part B gives a depth y is a point
  inside the box rejected (`insideRoomPlan`), while a point on its top face is a legitimate item on furniture. (`insideRoomPlan` as a reject reason therefore exists only in B-live.)
- point within 0.15 m outside a box edge: tier `low`.
- TS safety net in `normalizeCapture` (both sets exist in processed coordinates): a DETECTOR floor object whose footprint centre lies inside a ROMPLAN object's footprint gets the same `low` tier.
- Log RoomPlan boxes with zero detector support: `roomPlanVotes[]` carries `visibleFrames` and `reason: noSupport`, plus `stats.votes.unsupportedObjects` (distinguishes "never seen" from "seen, nothing detected").

### A2 Vote board (new `ios/RoomObjectVote.swift`, pure maths in `ios/RoomObjectVoteMath.swift` so the host runner can compile it)
Per tap frame, after decode, on the detector queue, with the `LiveRoomMailbox` room (`SurfacePlacement.swift:215`):
1. Objects: live RoomPlan objects as `RoomColorObject` (today a private helper at `RoomCropRecorder.swift:348-350`; make it shared).
2. Projection: `roomCropProjectCorners` (`RoomCropSelection.swift:64-73`). Require >= 6 of 8 corners in front. Not `roomCropGeometry`
   (`:98-120`): it rejects partial views (`frameShare >= 0.85`, distance 0.5 to 4 m), a vote needs partial ones. Distance 0.5 to 6 m.
3. Visibility: `roomCropFacePoints` + `roomColorOccluded` against other live objects and walls (`RoomCropSelection.swift:122-150`,
   `RoomColorMath.swift:160-173`), exactly like `RoomCropRecorder.visibleShare` (`:109-118`). Vote needs visible share >= 0.5 (crops use 0.7,
   `RoomCropLimits.minVisibleShare`; labelling tolerates partial occlusion).
4. Match: both rects normalised by sensor/resolution. Match if IoU >= 0.35, or containment of the smaller in the larger >= 0.75 with area ratio in [0.25, 4].
   A detection votes only for the best object (largest IoU x visible share); an object takes at most one vote per key per frame (highest score).
5. Compatibility matrix (shipped from TS in `detectorClassesJSON`, new field `roomPlanCategories` per class, e.g. wardrobe/cabinet/shelf/tv_unit ->
   `storage`; armchair -> `sofa`,`chair`; table -> `table`). Matches of an incompatible class (bed on a sofa) are counted as `conflict` evidence, not as a label.
6. Score floor: only detections with score >= 0.5 vote (the placement floor, `RoomDetector.swift:201`). 2D veto: ignore a vote whose detection centre lies inside a same-frame
   mirror/painting_frame/window detection (score >= 0.7) or inside the projected rect of a live door/window/opening (reflection of furniture); same veto as B4.
   **Recall cost:** a RoomPlan-class item that RoomPlan missed (a TV, a sofa) now produces nothing at all. Count it: `stats.votes.orphanFrames` (score >= 0.7 detections of RoomPlan classes
   that matched no RoomPlan object and were not vetoed) and up to 20 `orphans` rows `{t, cls, score, box}`. Whether this loss is acceptable is an owner question (O11).
7. Accumulate per live object: `frames`, distinct azimuth bins (`roomCropAzimuthBin`, `:75-81`), per key `n`, weight sum (score x overlap x visible share),
   max score; per conflicting key `n` and weight.

Label decision at snapshot: winner = compatible key with the largest weight; `share` = winner weight / weight of all matched keys (conflicts included, so a
noisy object cannot win). Commit when `n >= 3`, `bins >= 2`, `share >= 0.6`, mean score >= 0.6. Tier `high` when `share >= 0.75 && n >= 5 && bins >= 3`, else
`low`. Starting numbers; tune on 2 to 3 scans. If the committed key equals the classifier's output, nothing is suggested. The classifier runs in TypeScript, so `agrees` is computed by the C1 join in `normalizeCapture`, not by native code and not stored in the raw scan (decided in Part A).

### A3 Live to processed ids
Votes are keyed by live `CapturedObject` ids; the saved `objects[i].identifier` are the processed room's. Reuse the mapping the recorder builds at Done
(`RoomCropRecorder.swift:291-293`, `roomCropLiveToProcessed`, `RoomCropSelection.swift:235-246`) in `RoomCaptureHost.completeScan`
(`RoomCaptureHost.swift:475-512`). Unmatched live ids are dropped and counted (`votesUnmatched`).

### A4 Numeric logging that makes the NEXT scan fully replayable (also answers the depth question for free)
New raw-scan `detector` members, numbers only, within the existing 1 MB bound (`detectorBoundedJSON`, `RoomDetectorMath.swift:585-606`):
- `poses`: one row per inferred frame `{t, p:[x,y,z], q:[x,y,z,w], tr}` (tracking state code), about 300 to 600 rows, ~40 KB.
- `camera`: once per scan `{fx, fy, cx, cy, imageW, imageH, sensorW, sensorH, orientation}`.
- `voteRows`: RoomPlan-class detections `{t, cls, score, box}` (cap 3000, separate from `detections`, which then holds only non-RoomPlan classes).
- `liveObjects`: snapshots of the live RoomPlan object list `{id, category, transform, dimensions}` every 20 s (<= 20 snapshots) plus the final live walls
  (as in `placementDebug.liveRooms`, `RoomDetectorMath.swift:168-175`, which today keeps only counts).
- `stats.depth`: `{framesWithSceneDepth, framesWithSmoothed, frames}` from `FrameSample.hasSceneDepth` (`RoomFrameTap.swift:30-31`). Zero risk, and it
  settles O3 on the very next scan before any depth work.
- `observations` (Part B, shadow mode too), `roomPlanVotes` (A2 result, see 7), `fit` extended with the rigid fit `{yaw, tx, ty, tz}` so poses and `liveObjects` (kept in the live frame) can be moved offline.
Size (estimate, current block 612 KB, minus ~350 KB of RoomPlan clusters and rows): `observations` 1,000 rows x ~150 B = 150 KB; `voteRows` capped at 2,000 x ~70 B = 140 KB; `liveObjects`
10 snapshots (every 30 s) x 36 x ~200 B = 72 KB (a transform is 16 floats); `poses` ~66 KB; tracks/evidence ~60 KB. Total ~750 KB. An earlier draft (3,000 voteRows, 20 snapshots, 1,500 observations) came to ~960 KB,
too close to the cap, hence these caps.

Changes to `detectorBoundedJSON` (`RoomDetectorMath.swift:585-606`) are part of A: today it thins only `frames`, `detections`, `clusters` (`:597`, `:600`) and returns nil when still >= 1,000,000 B
(`:599-604`), which would lose the whole detector block. It must (1) thin `observations`, `voteRows`, `poses`, `liveObjects` too, (2) drop the optional members whole before ever returning nil,
(3) round floats at serialisation (positions and times to 3 decimals, quaternions and matrices to 4). `detectorApplyFit` (`:550-575`, called for `clusters` and `detections` only at
`RoomCaptureHost.swift:489-492`) transforms only rows with a `position`: new rows that hold world points use the key `position` (observations: `position` = `P`) and `observations` joins that key list;
`poses`/`liveObjects` are not transformed, the fit is stored instead.

### A5 Offline replay tool (see 8) ships with Part A.

Part A files: `ios/RoomDetector.swift`, `ios/RoomDetectorMath.swift`, new `ios/RoomObjectVote*.swift`, `ios/RoomCaptureHost.swift`, `ios/RoomCropRecorder.swift`
(shared helper only), `capture/detectorClasses.ts`, `tools/m9-replay/*`; tests per 9.

## 5. Part B: depth positioning, multi-view consistency, footprint rejection

Applies to classes with a key that are not RoomPlan classes (chandelier, pendant, spotlight, track, ceiling light, plants, lamps, rugs, curtains,
wall art, mirror, range hood, air conditioner, radiator...). Gate before any Part B code: **G0 depth is actually delivered in the RoomPlan session** (O3).

### B0 Depth access
- Unknown today. `FrameSample` keeps only the booleans; the DEBUG-only probe (`RoomFrameProbe.swift:1`, `:184-188`) could test it but no result is recorded
  in the repo; `docs/tasks/mobile/M8-08-colour-sampling.md:102-103` still says "RoomPlan's session may not provide sceneDepth (M8-02 device QA pending)".
- Order of attempts: (1) A4's counters on the next scan; (2) if absent, the probe's `customSessionRerun` setup (adds `.sceneDepth`/`.smoothedSceneDepth`
  to a copy of RoomPlan's configuration and re-runs the session, `RoomFrameProbe.swift:184-188`) on a device, observing RoomPlan tracking and
  coaching, not only the counters. **Whether `session.run` with a changed configuration is safe in the middle of a RoomPlan capture is unknown** (the probe's run is DEBUG-only and no result is recorded; O3).
  (3) Alternative that needs no configuration change: `ARSession.raycast` (already used for manual marks, `RoomCaptureHost.swift:273`, `ARRaycastQuery(.estimatedPlane)`) on a 3 x 3 grid inside the box, nearest-hit
  median per detection. Weaker (needs ARKit planes, no hits on small or thin items) but zero risk to RoomPlan; it must be measured against depth where both exist. (4) If none works, B uses triangulation (B3) only.
- Raw vs smoothed: do not default to `smoothedSceneDepth`. It is temporally filtered and lags during motion, while the vote and tracks sample at 2 Hz on a moving camera. Shadow mode (below) logs both
  (`depth: {raw: .., smoothed: ..}` scalars) so the choice is made from data. Per-detection cost is two small reductions.
- Reading cost: the depth map is small (ARKit LiDAR depth is on the order of 256 x 192 Float32 plus a confidence map; verify on device). Copy it inside
  `FrameSample.init` on the main thread (one memcpy of a few hundred KB, no `ARFrame`/`CVPixelBuffer` reference leaves the call, matching
  `docs/tasks/mobile/M8-02-frame-tap-probe.md:57,167`), keep raw and smoothed as separate candidates (measured in shadow mode, no default; see below). The near-mode statistic over the box (B1) is then a few hundred strided reads on the
  utility queue; negligible next to 17 ms inference and the 97 ms `post`. Acceptance: tap-consumer p95 does not grow by more than 5 ms.
  The depth map is aligned with `capturedImage` at a lower resolution (assumption, verify): map normalised box coordinates, never pixel indices.

### B1 Per-detection depth observation
For detection score >= 0.5: take the central 60 % of the box, keep pixels with confidence >= medium and depth in [0.3, 8] m, need >= 30 % valid.
**Statistic: near mode, not the median.** Chandeliers, plants and lamps are sparse: most pixels inside their box are the background wall or ceiling, so a median measures the background (the very
error being fixed). Take `d` = the 20th percentile of valid depths, and require the near cluster (depths within `d` + 0.25 m) to hold >= 15 % of the valid pixels (`nearShare`); otherwise the observation is
`sparse` (counted, no position). Solid items (sofa-like, curtain, mirror wall) have a near cluster covering most of the box and give the same answer. The pixel position is the centroid of the near cluster, not the box centre.
Back-project it with planar depth `d` (ARKit depth is along the camera axis, not ray length) to a world point `P`. Store `{t, cls, score, position: P, d, q50, nearShare, validShare, cam}`
(<= 1000 rows, only for non-RoomPlan classes). Starting numbers (20th percentile, 0.25 m, 15 %); tune from shadow-mode data.

### B2 Tracks replace plane clusters
A track is keyed by class and 3D proximity (radius 0.3 m, larger for curtain/rug via a per-key table). An observation joins only if its viewpoint is new for
the track: camera moved >= 0.4 m from every counted view, or ray direction differs >= 12 degrees. Track verdict (computed at snapshot against the frozen live room):
- Reject (track is not a suggestion at all): footprint failures below (`beyondWall`, `outside`, `offWall`, `reflection`, `insideRoomPlan`), tall/low placement (B5), residual > 2 x the limit.
- Tier only (kept, forced `low`, never in add-all): `views < 3` or `spreadDeg < 20`, residual between 1 x and 2 x the limit. Limit: RMS residual of `P` to the track median <= max(0.15 m, 0.05 x median `d`).
- `high` needs `views >= 4`, `spreadDeg >= 25` (C2). A "view" is a distinct viewpoint (camera >= 0.4 m away or ray >= 12 degrees), not a frame.
- **Expected impact, from the owner's scan:** 15 of 36 marks (42 %: plants n=3,3,3,3,4,5, chandeliers n=3,3,5, air conditioner 3,5, wall art 3, range hood 3, curtain 5, rug 4) have n <= 5, and `n` counts frames at 2 Hz,
  which on a slow pan are mostly one viewpoint. Many of them, and some with n 6 to 9, will fail "3 viewpoints, 20 degrees". Fallback = the tier-only rule above: a track with valid depth (or a plane hit),
  `n >= 3`, inside the footprint and not inside a RoomPlan box is kept as `low` (`placement: "depth1"`/`"depth2"` with the real `views`), listed in the collapsed low group. A strict reject on views would delete most plants
  and half the chandeliers of a real scan; a tier is the cheaper error.
- Footprint: `P.xz` inside `PlacementRoom.contains` (polygon, `SurfacePlacement.swift:170-172`) or within 0.15 m of an edge for wall-hugging keys
  (the 0.30 m margin in `planeIntersections` is for plane hits and too loose for a depth point); `P.y` between floor - 0.1 and ceiling + 0.1.
  Anything beyond a wall, or out of the footprint, is rejected as `beyondWall`/`outside`. This does NOT catch reflections on the depth path: LiDAR returns the mirror surface, so a reflection's `P`
  lies on the mirror wall and passes. Only the triangulated virtual point `T` (B3) converges behind the wall and fails the footprint; reflections are therefore handled by B4's 2D veto plus the `T` cross-check.
- Doors/windows: a point beyond a live opening's plane (lamp seen through a window) is `outside` as well; keep the TS 0.5 m rule (`normalizeCapture.ts:471`) as a backstop.

### B3 Triangulation fallback (no depth, or depth invalid for the box)
Least-squares closest point of the box-centre rays over the track's distinct viewpoints (needs spread >= 15 degrees); same verdict rules. If neither depth nor
triangulation is available the track falls back to today's plane placement and is forced to tier `low` with `placement: "plane"`.

### B4 Mirrors, glass and screens
On a mirror LiDAR returns the mirror surface, so the depth point `P` of anything seen in it (a chandelier, a plant, a sofa) lies on the mirror plane, inside the footprint: **depth alone cannot catch a
reflection.** Only multi-view triangulation converges on the virtual point behind the wall. Rules:
- **2D veto for all classes, in A2 and B:** drop an observation (and any vote) whose box centre lies inside a same-frame detection of `mirror` or glass-prone window class (score >= 0.7), inside the projected
  rect of a live door/window/opening, or inside the projected rect of a RoomPlan `television`/screen box. Applied before depth is read.
- **Triangulation cross-check:** a depth track with >= 3 views and spread >= 15 degrees also gets the B3 triangulated point `T`. If `P` is within 0.2 m of a live wall plane and `T` lies beyond that plane by > 0.3 m,
  reject as `reflection`. No cross-check possible (too few views) means no rejection, only tier `low` for any track whose `P` is within 0.2 m of a wall that carries a mirror box.
- The mirror itself keeps wall-plane placement (today's `placementWallHit`); its depth is expected on the plane and is not used to move it. Never reject on invalid depth. The cost: reflections seen from a single
  position are only caught by the 2D veto and the `low` tier.
- Unknown (O4): what LiDAR returns on glass, windows and screens (it may see through). The cross-check is written so that either outcome is safe.

### B5 Placement per anchor
- CEILING: (x, z) from `P`. The fixture top is the ceiling plane; `hang` = ceilingY - (P.y + h/2); a track with `P.y` below ceiling - about 1.6 m is **rejected** (`tooLow`, a floor lamp or plant mistaken
  for a ceiling item), not clamped; `h` from the box height and depth (as
  `uprightSize`, `RoomDetectorMath.swift:106-112`). `detectorClusterBox` (`RoomCropGen.swift:331-370`) takes `hang` for the GEN box centre. TS currently ignores
  the mark's y for ceiling items (`normalizeCapture.ts:478-479`: `y = ceilingHeight - size.height`); add a branch that uses `evidence.hang`.
- WALL: project `P` onto the wall plane (`placementWallPoint`, `SurfacePlacement.swift:33`), require |P - plane| <= 0.25 m, else the track is `offWall` and
  dropped for wall-only keys.
- FLOOR: `P.xz` is on the visible front surface, so the existing half-depth shift along `view` (`normalizeCapture.ts:455-469`) still applies; `y` = floor. Bottom-near-floor check: the lowest
  near-mode pixel row of the box back-projects to within 0.3 m of the floor (and the top within the key's height range); otherwise `floating` (a picture or lamp on a wall or table is not a floor item).
- Shadow mode first: see Part B0/12. Everything in B is first computed and logged without changing marks or the mailbox.

## 6. Part C: review screen and tiers

### C1 Label suggestions on RoomPlan objects (needs Part A)
`normalizeCapture` joins `raw.detector.roomPlanVotes[].id` to `raw.objects[i].identifier` and builds `meta.labelSuggestions: {index, key, tier, share, n}[]` (memory only). It is **its own row type, not
the `suggested` flag**: `suggested` drives the plan highlight and legend (`capture-review.tsx:83,156,164`), "Tümünü ekle", the suggestion count and the objects count
(`capture/store.ts:162-182`, `capture-review.tsx:174`), and a label on an existing RoomPlan object must affect none of those. A separate card/section ("Etiket önerileri") lists a RoomPlan object whose
vote differs from its current category as "Dolap -> Gardırop (önerilen)" with Kabul / Reddet and its own count and a11y strings; Kabul calls the existing `applyObjectCorrection(index, {category, confirm: true})`
(`capture/store.ts:116-141`, `applyObjectCorrection`). Never applied silently. Tier `low` label rows sit in the same collapsed low group as C2 (accepting one is always individual). Retyping a RoomPlan object to any registry key is supported (`retypeObject`, `capture/store.ts:102`).

### C2 Low-confidence default off
- Tier for detector-only items is computed natively and written on the mark (`tier`, `evidence`, see 7): `high` needs placement `depth` or `triangulation`,
  `views >= 4`, residual <= 0.12 m, `spreadDeg >= 25`, strictly inside the footprint, score >= class threshold + 0.1; everything else, including every
  `placement: "plane"` item, is `low`. Starting numbers; the n/score pairs in the owner's scan (chandeliers n 3 to 9, score 0.90 to 0.95) show the old fields cannot be the tier.
- UI: `SuggestedObjects` (`capture/ObjectCorrections.tsx:136-224`) shows `high` rows as today. `low` rows move into a collapsed group "Düşük güvenli öneriler (n)", each still
  needing its own Ekle, **excluded from "Tümünü ekle"** (`:215-223` today adds every index). The plan legend (`capture-review.tsx:164`) draws low boxes lighter.
  New i18n keys in `i18n/locales/tr.json` and `en.json` under `capture.suggestions` (`tr.json:1146-1170`).
- Legacy raw scans without `evidence`/`tier` keep today's behaviour (all rows in the main list); a new-format scan whose mark lacks `tier` is `low` (fail closed).

### C3 Overlapping proxy boxes are reported (owner 2026-11-09: "bazı proxy ürünler üst üste biniyor ama herhangi bir hata göstermiyor")
Today nothing checks captured box against captured box: `validateScene` covers item/item (`ITEM_OVERLAP`) and item/captured (`CAPTURED_OVERLAP`) only,
and `captureChecks` (`packages/scene-engine/src/captureChecks.ts`) has per-object rules (`OBJECT_INSIDE`, `OBJECT_ANCHOR`) but no pair rule. In the owner's
room 01a1bd1f, 7 visible pairs overlap (trial copy 01a1c00c): mirror 1.12 m inside a 1.30 m-tall console (RoomPlan height inflated), a 2.15 m "mirror"
over the AC and a plant, a plant inside the 1.95 m TV cabinet, a plant against the 13 cm tall cabinet, a curtain box over a bookcase/door, and the TV
standing on its unit (a 5 cm contact, legitimate). Six of seven pairs have a detector box on one side, so A1c/B mostly remove them; C3 makes the rest
visible instead of silent.

- New rule `OBJECT_OVERLAP` in `captureChecks`, severity `ASK` (the user confirms or fixes; never `REJECT`); `CAPTURE_RULES_VERSION` bumps to 2. The
  pair logic is shared with the editor in `packages/scene-engine/src/capturedPairs.ts` (`capturedPairOverlaps`, `capturedOverlapGroups`); the numbers
  live in `CAPTURE_CHECK_THRESHOLDS` (`pair*` keys) and `CAPTURED_PAIR_THRESHOLDS`.
- A pair counts when both objects are visible, not `role: 'structure'`, the footprint intersection (rotated boxes, exact polygon clip) is >= 25 % of the
  smaller footprint, and the vertical intersection is > 0.05 m. Exempt:
  - support contact: the upper box's bottom within **0.08 m** of the lower box's top (a TV on its unit is 5.2 cm inside in the owner room, a plant on a table);
  - `textiles.rug` (and `textiles.rug.*`) against anything;
  - wall-mounted flat items (`decor.wall_art`, `decor.mirror`, `electronics.television`) whose bottom is within 0.10 m of a lower box's top (a mirror
    just above a console); a mirror 25 cm inside a 1.30 m console is not exempt;
  - a chair or stool (`seating.chair`, `seating.stool`, `seating.bar_stool`) against a table (`tables`, `tables.*`): tucked in is normal. The editor's
    `ITEM_OVERLAP` rule objects only when the chair centre is inside the table top; RoomPlan chair boxes include the backrest (the owner's chairs have the
    centre 9.5 cm inside the table), so the test is the chair footprint's share inside the table: only more than 90 % inside (`chairInsideMax`) is reported;
  - two boxes of one category with IoU >= 0.8 are not exempt but one duplicate: reported once with params `duplicate: 1`.
- Questions, not pairs. Same-category pairs that are not IoU duplicates (chandelier against chandelier, plant against plant) are grouped by connected
  overlap into one cluster check: target = the first box (lowest index), params `{otherIndex (lowest other member), sharePct (strongest pair), count (boxes)}`,
  key `OBJECT_OVERLAP:object:<firstId>:cluster`. Every other pair is its own check on the smaller box, params `{otherIndex, sharePct, duplicate?}`.
  `otherIndex` is the other box's position in `capturedObjects`: report `params` are numbers only (no ids or raw labels), the mobile text resolves the
  name from the document. The pair key is `OBJECT_OVERLAP:object:<idA>:<idB>` with the two ids sorted, because one box can overlap several others.
- Cap: the capture check lists at most **8** `OBJECT_OVERLAP` items, ordered by `sharePct` descending (ties by key), plus one INFO `OBJECT_OVERLAP_MORE`
  `{count}` (key `OBJECT_OVERLAP_MORE:room:room`) when more exist. The editor warning below keeps every pair: the editor is not a questionnaire.
- Surfaces: the mobile scan summary / room check card (`apps/mobile/src/rooms/RoomCheckCard.tsx`, `captureCheckText.ts`): Turkish text
  "Bu iki kutu iç içe görünüyor: {a} ve {b}. Biri yanlış olabilir." (separate wording for a duplicate, a cluster and the "more" note) with the existing confirm
  action; the review screen plan highlights both boxes (`highlightObjectId` + `highlightOtherObjectId` in `FloorPlanCanvas`). The
  editor gets every pair as an advisory `CAPTURED_PAIR_OVERLAP` WARNING in `validateScene` over the effective (moved/hidden/replaced-aware) captured
  objects (`effectiveCapturedObjects`), `itemIds: []`, details `key, a, b, sharePct, nameEn*/nameTr*, duplicate?` so the web messages name both categories; a user
  who moves a box out of the other sees it clear; never a BLOCK (scan truth must stay saveable). Web texts: `editor.issues.CAPTURED_PAIR_OVERLAP` /
  `CAPTURED_PAIR_DUPLICATE` (tr/en).
- Rules version and stored reports: `captureReport` carries a confirmation over by `key` and `fingerprint`, independent of the rules version, so existing
  confirmations of unchanged rules stay. Bumping to 2 makes the worker rewrite reports and `room-capture-backfill --rules-version 2` re-check old rooms;
  **a room that was VALIDATED (or NEEDS_USER with every question confirmed) becomes NEEDS_USER after that backfill when it has an unconfirmed overlap.**
  Run the backfill deliberately, not as a side effect of a deploy.
- Owner room 01a1bd1f result with these numbers: 22 box pairs, 19 questions after clustering (the four-pair chandelier chain is one), 8 listed (all strongest
  overlaps, all detector against RoomPlan except one detector/detector) and one INFO "11 more". The chairs against the dining table are gone. The spec's own
  targets with weak shares (curtain over bookcase 39 %, mirror over AC 28 %) fall under the cap and appear in the editor warning only.
- Tests: the owner-room fixture yields exactly the pinned pair set (TV on its unit exempt, mirror over console flagged), rotated boxes, the duplicate and
  cluster cases, chair under table, the cap and INFO, a hidden/replaced box drops its pair, rule versioning and confirmation carry-over.

## 7. Data contract

CON-12: no camera images and no meshes are stored (`docs/tasks/mobile/M9-00-plan.md:59`); raw scans are "geometry JSON only" (`RoomScanStore.swift:9`).
**No depth map, depth patch, confidence map or pixel buffer is stored, logged or sent.** Per detection only scalars derived from depth are kept
(near-mode depth, `q50`, `nearShare`, valid share, pixel count) plus the derived world point and camera position. The sample copy of the depth map (B0) lives for one consumer call.
Docs and consent that must change with this: `docs/tasks/mobile/M9-1a-2-security-review.md:31` states the detector block holds "no pixels, crops or depth"; it must now say that
depth-derived scalars, world points of detections, **camera poses (the phone's trajectory through the home)**, intrinsics and live RoomPlan object snapshots are stored. Raw scans stay on the phone (14-day retention,
`RoomScanStore.swift`) but can be exported by share. The consent text (`CAPTURE_CONSENT_TEXT_VERSION = 3`, `i18n/index.ts:12`) needs a new wording and version 4 if the owner considers the trajectory new data (O13).
Raw scan `version` stays 2; all new members are optional and ignored by older readers (the `detector` block is not read by `normalizeCapture` today).

| Where | Member | Content |
|---|---|---|
| `detector.settings` | `vote`, `depth` | the A2/B2 thresholds used, so a replay uses the scan's own numbers |
| `detector.roomPlanVotes[]` | `id` (processed identifier), `category`, `frames`, `bins`, `keys[{key,n,weight,maxScore}]`, `conflicts[{key,n,weight}]`, `winner{key,share,n,bins,tier}`/`null`, `visibleFrames`, `reason` (incl. `noSupport`), `liveId` (the live object id kept next to `id` for replay; `agrees` is not stored, see A2 and C1) | label vote per RoomPlan object |
| `detector.clusters[]` | RoomPlan classes no longer appear. New: `placement` (`depth`/`triangulation`/`plane`), `evidence{views,spreadDeg,baselineM,residualM,depthNear,q50,nearShare,depthValid,hang}`, reasons `views`,`residual`,`beyondWall`,`outside`,`offWall`,`tiny`,`insideRoomPlan`,`reflection`,`tooLow`,`floating` | track result |
| `detector.observations[]` | `{t,cls,score,position,d,q50,nearShare,validShare,cam}` (`position` = world point, so the fit applies) | numeric depth evidence, <= 1000 rows |
| `detector.poses`, `camera`, `liveObjects`, `voteRows` | see A4 | replay inputs |
| `detector.stats` | `depth{...}`, `votes{frames,detections,unmatched,suppressedRoomPlan,orphanFrames,unsupportedObjects}`, `tracks{kept,rejected by reason}` | counters |
| `marks[]` (detected) | `placement`, `tier`, `evidence` | read by `normalizeCapture`; `CaptureMark` in `capture/types.ts:76-97` gains optional members |
| `CaptureMeta` | `objects[i].tier`; `labelSuggestions[]` `{index,key,tier,share,n}` (own row type, C1) | memory only |

Detector-only objects keep `source: 'DETECTOR'` and `sourceId: det:<clusterId>`. The server `RoomDocument` and API are unchanged (no migration): votes and tiers
never leave the phone unless the user accepts a relabel, which is an ordinary category edit.

## 8. Offline replay

No replay tooling exists (`grep -ri replay` over `apps/mobile` and `tools` finds only a comment, `RoomDetector.swift:270`). Proposed: `tools/m9-replay/replay.py` (stdlib
only; Python matches `tools/m9-match`) that reads a raw scan and writes a before/after plan (SVG: walls, RoomPlan boxes, saved detector marks old vs new) plus a JSON/markdown table.

What the owner's existing scan CAN show:
- **Label vote, approximate (mode "cluster proximity").** For each RoomPlan object, take `roomPlanDuplicate` clusters with n >= 3 and maxScore >= 0.7 whose processed
  position lies within 0.35 m of the box footprint, keep compatible keys, weight n x maxScore. I ran this by hand on the scan as a feasibility check: 36 RoomPlan
  objects; ~20 get a compatible winner; most storage cabinets agree with RoomPlan's own "cabinet" (no new information), one RoomPlan "shelf" (0.68 x 2.06 x 0.31 m)
  votes wardrobe at share 0.74, one cabinet votes cabinet 0.77 against wardrobe; 6 chairs and 3 sofas get weak or no compatible votes; incompatible clusters (bed, toilet,
  table) dominate the raw counts around sofas and cabinets, which is why the compatibility filter and the conflict denominator are mandatory. No `tv_unit`
  cluster exists; TVs appear as `television` clusters on walls next to 4 cabinets, an adjacency cue that the class vote misses (O5).
  Fidelity limit: cluster positions are plane hits (front-bottom edge of floor items), so this is an indication, not the A2 algorithm.
- **Dropping RoomPlan-class boxes:** already the case in this scan (0 of 36 marks). The replay can show the cluster and byte reduction, not a visual change.
- **Old vs new boxes:** after Part A the saved boxes are identical to the old ones except labels. Do not expect a visibly different box set from this scan.

What it CANNOT show:
- A2 per-frame voting: no camera poses, intrinsics or live RoomPlan object list in the file (2.2).
- Any Part B result: no depth, no per-observation points; only plane-hit cluster medians. The mispositioned chandelier can be described (all five on the ceiling plane, 1.6 m
  spread) but not re-positioned, and reflection rejection cannot be evaluated.
- Anything on the 4,508 dropped detection rows.

Next-scan logging (A4) makes `replay.py` exact for the vote (reproject `liveObjects` with `poses`/`camera`, match `voteRows`, run the same thresholds, optionally in Python
mirroring the Swift maths, validated against the Swift host test vectors) and gives B depth observations to re-run the footprint/consistency verdict offline with different thresholds.

## 9. Test plan

Swift host tests (standalone `xcrun swiftc`, no UIKit; command shape as in `docs/tasks/mobile/M8-01b-verification.md:81-89`; there is no script in the repo, add one next to
the tests):
- `tests/RoomObjectVoteTests.swift` compiled with `RoomObjectVoteMath.swift`, `RoomColorMath.swift`, `RoomCropSelection.swift`, `SurfacePlacement.swift` (non-RoomPlan part), `CaptureUtilities.swift`:
  projection of a known box, partial-view match, IoU/containment edge cases, occluded object gets no vote, one detection votes for one object, compatibility filter, conflict denominator,
  mirror guard, winner thresholds and tiers (`agrees` is a C1/TS test).
- `RoomDetectorTests.swift`: a RoomPlan-class detection creates no cluster (A1); non-RoomPlan clusters unchanged; bounded JSON stays < 1 MB with the new members; live->processed vote mapping with a fit.
- Part B (synthetic): depth median with holes/low confidence, back-projection round trip with `placementImageRay` (`SurfacePlacement.swift:89`), track admission by viewpoint, residual
  limit, footprint reject for a point 0.3 m behind a wall, triangulated virtual point behind a mirror (`T` converges behind the wall, rejected; the depth point `P` on the wall is NOT rejected by the footprint), ceiling hang, triangulation fallback, plane fallback forced `low`.
  Mirror with LiDAR on the mirror plane (the real case): depth `P` on the wall passes the footprint, the 2D veto removes single-view reflections, and the triangulation cross-check rejects a 3-view reflection (`T` 0.8 m behind the wall); a real mirror with depth on the plane is kept. Near-mode statistic: a box with 80 % background pixels gives the object depth, not the wall; ceiling `tooLow`; floor `floating`; views/spread failure gives `low`, not a reject.
- Part A additions: split-cluster re-merge (the n=20/n=5 plant and n=49/n=9 curtain shapes), `tiny` gate (0.02 x 0.06 m), plant inside/at a RoomPlan sofa box (`insideRoomPlan`/`low`), rug under a table exempt, `noSupport` and `orphan` counters, score floor 0.5, `detectorBoundedJSON` thins the new members and never returns nil while optional members remain, `detectorApplyFit` on `observations`.
- Guard tests stay green: `DetectorReleaseGuardTests.py`, `RoomCropGuardTests.py` (extend: no depth member or buffer in raw scans or sidecar files).

TS tests (jest): `detectorClasses.test.ts` (new `roomPlanCategories`); `captureDetected.test.tsx` (low group, add-all excludes low, a11y labels, legacy scan unchanged, tier missing = low);
`captureNormalizer.test.ts` (vote join by identifier, no vote for unknown ids, hang branch for ceiling marks, outside rule); `captureV2Contract.test.ts` (optional members accepted).
Replay: a Python test on a trimmed fixture. Standard gates: eslint, `tsc --noEmit`, jest, both Swift typechecks (with and without `-D DEBUG`).

Phone acceptance (ROOM_DETECTOR account, Release build, raw scan exported each run; record counts of suggestions before/after):
1. Mirror: stand opposite a wall mirror that reflects a lamp or chandelier and a plant. Expect: the mirror once, on its wall; zero suggestions for the reflected items (or `low`, never in the main list); raw scan shows the vetoed observations (2D veto) or the track rejected as `reflection` (triangulation); shadow mode first logs both next to the old result.
2. Chandelier: one hanging fixture. Expect one suggestion within 0.25 m (x, z) of the tape-measured position and `hang` within 0.15 m; tier `high`; no second box from a different angle. Repeat with the real chandelier count of the room (O14).
3. Duplicate sofa: scan a room with a sofa and a TV unit. Expect exactly one box per piece (the RoomPlan one), no DETECTOR sofa/TV unit, and a label suggestion (e.g. TV unit) only on the RoomPlan storage box when the vote clears the rule; relabel works and is never automatic.
4. Non-existent object: point the phone at a TV or tablet showing a plant, a poster of a chandelier and a dark window reflection. Expect no suggestion in the main list.
5. Regression: curtains and plants still appear (owner's scan had 10 and 8), "Tümünü ekle" adds only high rows, GEN photos still taken for kept detector items, tap-consumer p95 within +5 ms, thermal no worse.

## 10. Interaction with M9-1c2 GEN photos
- No change for RoomPlan objects: they are photographed as before and now also carry a label; the label is not an input to GEN.
- Detector clusters feed `DetectorClusterMailbox` (`RoomDetector.swift:78,251`). After A1 only non-RoomPlan items remain (RoomPlan classes were never published anyway). After B the mailbox
  publishes only tracks that already pass the live part of the verdict (views >= 3, residual), and removes a track the moment it is rejected, so no GEN budget is spent on reflections. Because the box
  position changes, GEN boxes get the depth `hang` through `detectorClusterBox`; `clusterId` stays minted at the first observation and kept by the lead on merge (`RoomDetectorMath.swift:278`).
- The `det:<clusterId>` rule is unchanged: only clusters that become detected marks keep their views (`RoomCaptureHost.swift:510-511`, `RoomCropRecorder.swift:313`). Dropped tracks count as
  `clustersDropped` as today. Tier `low` marks that the user never adds are dropped by the existing save path (unaccepted suggestions are not saved), and the crop upload pairing by `sourceId` already tolerates that (`capture/objectCropUpload.ts:102`).
- Cost: GEN runs on the same tap queue; the vote board and depth sampling add to the same consumer chain, hence the +5 ms p95 budget.

## 11. Risks and trade-offs
- Depth may be absent from RoomPlan's session (O3): mitigated by A4's counters and the triangulation fallback; worst case Part B's gain shrinks to the footprint/consistency rules.
- Votes need the RoomPlan box to be right; a wrong RoomPlan box yields no or a wrong vote. Accepted: the owner decided the RoomPlan box is the only geometry.
- Class noise (bed/table/chair around sofas) makes the vote conservative; expect many objects to get no label. Cheaper and safer than wrong labels.
- Stricter acceptance lowers recall of real items (plants with n=3 in the owner's scan, scores 0.71 to 0.81). They move to the `low` group rather than disappearing.
- Depth cannot reject mirror reflections (LiDAR sees the mirror surface); only the 2D veto and triangulation can, so single-position reflections can survive as `low`. Real mirrors are kept because depth never moves or rejects them (B4).
- Thresholds are starting values from one scan; the exported A4 data exists to tune them offline.

## 12. Parts, order, size

| Part | Content | Depends on | Replayable on existing scan |
|---|---|---|---|
| A | A1 to A5 incl. A1b re-merge/size gate, A1c RoomPlan-overlap rule, counters, logging, `detectorBoundedJSON` fix, replay tool, `detectorClasses.ts` field | none | vote approximately; A1b/A1c (clusters and marks) fully; byte/cluster reduction |
| B-shadow | B0 to B4 computed and logged (`observations`, tracks, verdicts, raw vs smoothed depth), no change to marks or the mailbox | A's depth counters (G0) | no |
| B-live | B-shadow rules acting on marks, mailbox and placement (B5) | B-shadow reviewed against the next 2 to 3 scans | no |
| C1 | `labelSuggestions` row type and card (TS) | A | with replay output only |
| C2 | tiers, low group, add-all exclusion | B-live (a tier from A1c/A1b flags alone can ship with A as `low` for overlap marks) | no |
| C3 | `OBJECT_OVERLAP` capture check (ASK) + editor `CAPTURED_PAIR_OVERLAP` WARNING (TS only) | none (ships with A) | yes, on the owner room |

Shadow mode is deliberate: depth availability, near-mode behaviour and mirror/glass returns are all unknown (O3, O4), so B first writes what it would have done next to what the old path did, and acts only after
that comparison.

Each part is one spec-reviewed change with its own architect/code/web reviews, local commit, no push until authorised.

## 13. Open questions
- **O1** Resolved by 2.3: split clusters and detector marks inside RoomPlan boxes. Still open: whether the DEBUG overlay (draws every class >= 0.7, `RoomDetector.swift:198`) or RoomPlan's own odd labels (6 identical "dining chair" boxes 0.53 x 1.29 x 0.64 m, a 2.47 m "cabinet") also contributed.
- **O2** Extend the RoomPlan-class set to `hob` and `stool` (A1)? Owner call.
- **O3** Is `sceneDepth`/`smoothedSceneDepth` delivered inside RoomPlan's session on the owner's device, and is re-running the session configuration safe? No recorded result exists.
- **O4** What does LiDAR return on mirrors, glass and screens? Determines whether B4 can be tightened.
- **O5** Add adjacency cues (television on or above a `storage` box suggests "TV unit")? Not in scope; the classifier already has `tvOverlap` rules (`CLASSIFY_THRESHOLDS`).
- **O6** Multi-level/mezzanine floors (two floor heights, stairs): the footprint test needs a per-level floor/ceiling, which `PlacementRoom` does not have (`SurfacePlacement.swift:158-168`).
- **O7** Resolved: `retypeObject` accepts any registry key (`capture/store.ts:102`).
- **O8** Conflict policy between the classifier and a `high` vote (current text: classifier stays, vote is a suggestion). Confirm.
- **O10** RoomPlan reports an `oven` and a flat `stove` at the same spot. Hide the stove box, merge them, or leave RoomPlan untouched (current: log only)?
- **O11** Orphan recall cost (A2): RoomPlan-class items RoomPlan missed disappear from the product. Acceptable? A middle path is a `low`-tier suggestion for orphans with >= 5 frames, but that needs a position (Part B).
- **O12** Why was the n=9 curtain not merged into the n=49 curtain (different live wall id, merge limit, or eligibility)? Needs the live wall ids from a scan.
- **O13** Do camera poses (the trajectory) require a new consent wording and version 4, and does the security-review text change need the owner's sign-off?
  **Answered 2026-11-09 (owner):** keep the M9-1d replay fields (poses/trajectory, camera intrinsics, liveObjects, liveWalls) for the
  flagged test accounts only (the detector block is written only when the per-account detector flag is on); consent wording v4 and the
  security-review update are done before any customer rollout, together with the KVKK documents. No consent change for the test phase.
- **O14** How many chandeliers does the living room really have (1, 2, 3)? Ground truth for the chandelier acceptance test and for judging the 5 marks in the old scan.
- **O9** Is a Python `replay.py` acceptable, or should the replay reuse `normalizeCapture` in a TS runner (no `tsx` found in `apps/mobile/package.json`)?

## Owner answers (2026-11-09)

- **O14 — real fixtures in the scanned living room + kitchen:** 2 chandeliers, 1 wall sconce, 16–17 recessed ceiling
  spots. The detector's 5 chandelier marks therefore include 3 false ones; recessed spots are an acceptance item for
  Part B (ceiling, depth-confirmed, deduplicated), feeding captured lights (M9-1c2-c).
- **O11 — detector-confident items:** the owner wants the detector, when confident, to produce a full RoomPlan-like
  3D box (extent from depth, not a plane point), shown as a **low-confidence suggestion** on the review screen. This
  also covers RoomPlan-class items RoomPlan missed (orphans): suggest them as low, never drop silently.
- **Photos:** every object gets photos on the next scan (not only the crop-eligible categories); photo storage is fine
  for test accounts (legal/KVKK work before customers).

## B-shadow implementation notes (2026-11-09, not yet run on a device)

Files: `ios/RoomDepthShadowMath.swift` (pure: statistic, tracks, B3/B4/B5 verdicts, snapshot rows), `ios/RoomDepthCopy.swift` (the only
depth `CVPixelBuffer` reader), `ios/RoomFrameTap.swift` (`captureDepth`, copies in `FrameSample`), `ios/RoomDetector.swift` (candidates, the
shadow call behind the busy gate, snapshot), `ios/RoomDetectorMath.swift` / `ios/RoomObjectVoteMath.swift` (`depthTracks` thinning and fit),
`ios/RoomCaptureHost.swift` (turns `captureDepth` on with the detector; passes the frozen `PlacementRoom`), `tests/RoomDepthShadowTests.swift`,
`tools/m9-replay/replay.py`. Nothing reads the shadow result: marks, mailbox and placement are unchanged.

**Amendment (2026-11-09, M9-1d C4):** the sentence above holds for the B-shadow part only. C4 (`M9-1d-C4-false-marks-spec.md`) adds per-cluster
depth counters (`DetectorCluster.c4`, written to `clusters[].c4`) that `detectorMarkPlan` reads to compute false-mark reasons. They are
logged beside the old reasons and do not change `wouldMark`, the marks or placement while `settings.c4.enabled` is false (the default). Only
C4's own acceptance (>= 2 more homes with owner truth) may switch it on; the shadow tracks and verdicts themselves stay unread.

Raw-scan members: `observations[]` (<= 800 rows via `DetectorRowLog`, ~300 B each as Foundation prints doubles), `depthTracks[]` (<= 100 rows,
~600 B each, with the matched old cluster in `old`), `settings.depth`, `stats.depth` (+ `width/height`, `rawOk/smoothedOk`, `copyFailed`, `costMs`,
`copyMs`, `rawVsSmoothedM`), `stats.tracks`.

Deviations from the text above (all shadow-only, for the next scan to judge):
- Near cluster = depths within +-0.25 m of `d` (the one-sided band would always contain the 20 % nearer than `d`, so `sparse` could never occur).
- Vetoed observations are logged with their depth (a mirror's/window's LiDAR return is on record, O4) but never join a track; the opening veto
  does not apply to an item clearly nearer (> 0.3 m) than the opening (a curtain in front of a window), as in the vote board.
- B0 options (2) session re-run and (3) `ARSession.raycast` grid are NOT implemented (risk to RoomPlan; needs the device). Only the copy of
  `sceneDepth`/`smoothedSceneDepth` is attempted; `stats.depth` records what arrived.
- Floor check uses the 10th percentile world height of the near cluster (bottom); the key height range (top) is logged only (`topY` is not).
- Depth-less observations key their track by the old plane hit (basis `plane`); they never join a depth track.
- The floor/ceiling of the footprint test come from `PlacementRoom` (floor polygon from the frozen live room); O6 (multi-level) is still open.
