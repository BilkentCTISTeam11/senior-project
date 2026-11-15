# M9-7b: Detector box accuracy, from capture to editor placement

Status: draft **rev 2** (2026-11-15), for architect review. No code yet.
- Rev 1 was the first draft. **Rev 2** applies the owner's answer to Q7 (Owner answers): the depth-measured **3D proxy box** is now
  mandatory for every fused detector class. It becomes slices P1 (log-only) and P2 (switch-on per class), and it is the box that
  M9-6 draws live and that the editor gets. Rev 2 changes are marked **(rev 2)**. The change list is §12.
Owner request (2026-11-15): "Dedektör kutularının hassasiyeti". Detector boxes should land in the editor where the real item is,
at a believable size, and the matcher's product should take that pose.
Related: M9-1a (detector production), M9-1d (RoomPlan-first and C4 depth evidence), M9-1f (surface lane and carriers), M9-2
(home capture), M9-4 (matcher, `POST /rooms/:id/match/apply`), M9-6 (live detector boxes, being specified in parallel), and LV
(raised floors, `resolveFloorPlacement`).

## 0. Summary

- We cannot measure how far a box is from the real item yet. Flush, wall yaw, floor y and ceiling contact are zero by
  construction from capture onward:
  - natively, wall and ceiling points are ray hits on the RoomPlan wall or ceiling plane (1.1);
  - the normaliser then makes wall items flush and wall-parallel, puts floor items at y = 0 and puts ceiling items against
    the ceiling (1.2).

  So the saved data always shows 0 cm and 0°, and that number says nothing about the detector. The real detector error per
  anchor:
  - wall items: position along the wall, bottom height, width and height;
  - floor items: xz position (occlusion, podiums) and size;
  - ceiling items: xz position and size, which are overstated because they are taken at the ceiling-plane distance.

  Only scan-day truth (section 5) or the S3a log can measure these.
- The "folded curtain became a full-size default" note (`M9-00-plan.md:329`) is about the owner's **manual marks**, which use
  `markSize` defaults. Detector boxes have kept their measured width and height since M9-1a A5 (`detectedMarkSize`). The
  detector's own curtain problem is fragments (section 2).
- What the saved data does show, from 7 real scans (210 detector boxes, section 2):
  - Curtain fragments.
  - Sizes stuck at a clamp bound.
  - Duplicate boxes.
  - Detector boxes inside RoomPlan boxes.
  - Floor items on raised areas saved at floor level, which the apply step then refuses.
  - Curtains with no opening near them.
- **S1** fixes these on the apply side with one pure scene-engine function. It also works for rooms that are already saved
  and needs no native change.
- **S2** stores a per-object capture quality, additively. The numbers it needs (score, n, surfaceId, raw size) already reach JS
  today and are thrown away, so S2 needs no native rebuild.
- **S3** improves the native estimate: drop boxes truncated at the frame edge, guard against occlusion, use the depth
  evidence that C4 already computes, and bind curtains to openings.
- **Scan-day ground truth** (section 5) is the only real accuracy measure. Its result decides whether detector boxes can ever
  earn exact-size AUTO.
- **(rev 2) 3D proxy box, mandatory (§3.6).**
  - Today a detector box has two measured axes (ray × pixels) and a per-class default third axis.
  - The owner requires a real 3D box with all three axes and the true position measured, comparable to RoomPlan's boxes.
  - Design: per cluster, back-project the LiDAR depth inside the 2D box over many frames. Separate the object from the wall,
    floor, ceiling and RoomPlan boxes behind it. Keep a bounded voxel summary. Fit yaw and three robust extents, each with a
    `measured | clamped | default` status.
  - The same box is what M9-6 draws live, what the mark JSON carries (`box3d` v1) and what the editor gets.
  - It ships log-only first (P1). It is switched on per class (P2) when that class meets the scan-day tape targets.
  - Where LiDAR cannot measure an axis, the class fallback stays and is labelled honestly:
    - `default` for floor items seen only from the front, glass and dark surfaces;
    - items flat on their own surface (wall art, mirrors, rugs, flush ceiling lights) are `ray`-only by construction. Their
      third axis is the class constant, `clamped`.

## 1. Facts from code (branch `docs/m9-7-placement-specs` = main 320969b5)

### 1.1 Native estimate (iOS)

| What | How | Where |
|---|---|---|
| Classes that get a 3D box | Only classes the detector fuses: `roomPlanDuplicate != true`. RoomPlan classes only feed the vote board. SURFACE-first classes take no ray and no cluster here; they go to the M9-1f surface lane. | `RoomDetector.swift:258,268-276,280-281,306-309`; `RoomDetectorMath.swift:897` |
| Anchor point in the 2D box | x is always the box centre. y is the box top for CEILING, the box bottom for FLOOR, and the middle for WALL and for the flat keys (ceiling light, spotlight, track, rug). | `RoomDetectorMath.swift:118-122` |
| Position | A camera ray through that point is intersected with the live RoomPlan wall planes (the hit must lie on the wall's extent) and the floor and ceiling planes. The nearest hit whose surface the class allows wins. No depth map is used. | `RoomDetector.swift:282-293`; `SurfacePlacement.swift:41-52,89,174` |
| Size | Box pixels × hit distance / focal length, per frame. Only width and height (`SIMD2`); there is no depth axis. | `RoomDetectorMath.swift:110-116`; `RoomDetector.swift:295-297` |
| Fusion | Clusters are kept per class and surface. Merge radius: ceiling 0.35 m, wall 0.4 m, floor 0.6 m. Position is the median of the last 30 hits and size the median of the last 30 sizes. | `RoomDetectorMath.swift:312-315,335-346,360,835-852` |
| Truncation and occlusion | **None.** A box cut by the frame edge, or a bottom edge hidden behind a sofa, is fused like a whole box. | No code exists (grep finds no truncation logic) |
| Wall merge | Same-key wall boxes on one live wall that overlap or lie within 10 cm are merged into their union. | `RoomDetectorMath.swift:400,410-416` |
| Depth (LiDAR) | Copied per frame and used only by the B-shadow and C4 evidence: per-cluster `depthM`, `point`, `size`, `topY` (logged only, never placement). | `RoomDetector.swift:92-93,302-305,327-351`; `RoomDetectorMath.swift:1102-1153` |
| Wall tie | A wall cluster resolves its live wall by `surfaceId`, else the nearest wall within 0.3 m. Otherwise it gets no hit and no mark. | `RoomDetectorMath.swift:805-823` |
| Mark JSON | `position`, `surface`, `surfaceId`, `size`, `score` (max), `n`, `view`, `clusterId`, `tier`/`overlap` (A1c), `conflict` | `SurfacePlacement.swift:301-345`; `RoomDetectorMath.swift:825-832` |

### 1.2 JS normalisation (`apps/mobile/src/capture/normalizeCapture.ts`)

- **Drops.** A detected mark is dropped if it has no finite 2-value `size` (`:495`). A WALL mark is dropped if it lies more than
  0.3 m from the nearest polygon wall (`:502`). A FLOOR or CEILING box is dropped if it lies more than `DETECTED_OUTSIDE_MAX`
  outside the floor polygon (`:62,569-573`).
- **Size** comes from `detectedMarkSize` (`markDefaults.ts:42-85`):
  - Upright keys keep the measured width and height. Flat keys keep width and depth.
  - **The third axis is always a default.** Every upright detector box has a default depth (curtain 0.15, hood 0.45, AC 0.25,
    plant 0.5, and so on).
  - Listed keys are clamped to a per-key range; unlisted keys to half-to-twice the default. Height is capped at the ceiling.
- **Wall items.** The point is projected onto the nearest polygon wall plus depth/2 inward, and yaw is set from the wall
  normal (`:541-548`, `wallAttached` at `:542`). They are flush and parallel by construction.
- **Floor items.** Upright items are pushed half a depth from their front-bottom point: against a wall within 0.3 m + d/2,
  otherwise along `view`. Rugs keep their centre and take a near wall's yaw (`:549-566`). **y is always 0** (`:575`), even on
  a raised area.
- **Ceiling items** get y = `ceilingHeight - height` (`:575-576`), which is flush with the flat room ceiling and ignores LV
  ceiling areas.
- **Wall-item height:** y = raw height − floorY − h/2, clamped to [0, ceiling − h], which is the box bottom (`:576`).
- **What is not kept.** The saved object keeps category, `source: 'DETECTOR'`, anchor, w/d/h, position, rotationY, colour
  (`:579-580`). **`score`, `n`, `surfaceId`, the raw size, the pre-snap distance and the clamp state are dropped.**
- **Meta.** `sourceId: det:<clusterId>`, `tier`/`overlap` and `suggested` live in `CaptureMeta`, which is memory only
  (`:585-586`; `types.ts:135-148`).

### 1.3 Stored form

- The room has `CapturedObjectSchema` (`packages/scene-schema/src/index.ts:193-209`).
  - It has no confidence, quality, score, wallIndex or measured flag.
  - `size-auto.ts:9-10` already notes that "the detector's score is not stored".
- `rooms.detection_summary` (`schema.prisma:1566-1568`) is NULL in all 51 local rooms with detector objects.
- `capture_report` holds only `items, version, rulesVersion, checkedAt`.
- The native observation and depth-track log never reaches the server.

### 1.4 Matcher and apply

- **Matcher size rules** (`apps/worker/src/room-match/core/score.ts:13-48`):
  - `fits` means every axis is within `max(FIT_TOL·p, 4 cm)`, with `FIT_TOL = [w 0.15, h 0.5, d 0.15]`.
  - Curtains compare width only (`FLEX_WIDTH_CATEGORIES`).
  - **Because the depth axis is a default (1.2), the d check compares a catalogue product with a guess.**
- **Size-AUTO** (`core/size-auto.ts:13-17,44-55`):
  - Every axis within 3 cm **and** 5 % (the stricter wins).
  - Rank-2 margin 0.08.
  - Mode `fits` (`config.ts:33-37`) skips the axis bars and only marks `autoLoose` beyond 3 cm / 5 %.
  - `approximate` entries are never AUTO (`proposal.ts:200-208`; web `matchPlan.ts:187-188`).
- **Demotions before grouping** (`engine.ts:138-150`; `core/objects.ts:304-337`):
  - **R3:** a detector curtain over a DOOR narrower than 1.2 m, overlapping it by at least 50 %, becomes KEEP.
  - **R4:** a detector box fully inside a RoomPlan box of another category becomes KEEP.
- **Curtain runs.** Boxes on one wall line within 0.8 m gap, 0.25 m offset and 0.2 rad yaw merge into one run of at most
  2.8 m, placed at the run centre with the run width (`core/curtains.ts:5-55`).
- **Apply** (web, pure: `apps/web/src/editor/match/matchPlan.ts:141-184`, `matchPlacement.ts:51-98`):
  - Edited items are skipped. Hidden boxes are never placed; moved or recoloured ones only by an explicit row tap
    (`matchPlan.ts:159-162`).
  - **FLOOR:** `clampFootprintClear`, then `resolveFloorPlacement` with `observedBaseY = object.position.y`, slide budget 5 cm and
    no attraction. In a room with levels, a result more than 0.10 m from `observedBaseY` is **refused** with `LEVEL_MISMATCH`
    (`matchPlacement.ts:21-23,79-93`).
  - **WALL and CEILING:** `buildPlacedItem` (`buildPlacedItem.ts:47-133`):
    - Nearest usable wall, with a yaw tie-break.
    - `along` clamped to [w/2, L − w/2] and clear of structures.
    - Flush and wall-parallel.
    - y is the lowest ceiling over the footprint minus h for CEILING items and for curtains (ceiling-hung, `mountRules.ts:49-64`).
    - Other wall items keep the scan's y.
- **Conclusion.** Wall flush, wall yaw and ceiling height are corrected twice already (normaliser and apply). What is
  missing is:
  - the level of a floor item;
  - curtain width and position relative to the opening;
  - duplicates;
  - clamp and default size awareness in the AUTO tiers;
  - box spill past wall ends (boxes only; products are clamped).

### 1.5 (rev 2) Depth available to a 3D proxy box (iOS, `apps/mobile/modules/capabilities/ios/`)

Paths in this subsection are relative to that folder unless they start with `docs/` or `tests/`. `tests/` means
`apps/mobile/modules/capabilities/tests/`.

**Is depth on during a RoomPlan scan?**
- The app runs a plain `RoomCaptureSession.Configuration()` (`RoomCaptureHost.swift:376`) and sets no frame semantics itself.
- **Measured on the phone** (LV-0 probe): RoomPlan's own session runs with `frameSemantics = 24`, which is `.sceneDepth` +
  `.smoothedSceneDepth`. Both maps were present in ≥ 99.7 % of sampled frames (`docs/tasks/mobile/LV-0-results.md:25,27,42`).
  - This is a measurement of RoomPlan's behaviour, not a documented guarantee. P1 logs presence again
    (`stats.depth.framesWithSceneDepth`, `RoomDetector.swift:238,436`).

**How a frame's depth reaches the detector.**
- The tap polls `session.currentFrame` (`RoomFrameTap.swift:151`). The tap does not own the session delegate.
- `FrameSample` records `hasSceneDepth`/`hasSmoothedSceneDepth` (`RoomFrameTap.swift:35-36`).
- It copies both maps, each with its confidence map, **only** when both of these hold (`:37-42`):
  - `captureDepth` is true, which is wired to `RoomDetector.wantsDepth` (`RoomCaptureHost.swift:117`;
    `RoomDetector.swift:131`: loaded, not stopped, not refused, not busy);
  - tracking is normal.
- `RoomDepthMap.copy` (`RoomDepthCopy.swift:9-37`) makes a row-wise copy:
  - depth: Float32 metres, **planar** (along the camera axis);
  - confidence: UInt8 0/1/2 (low/medium/high).
  - It accepts **any size up to 4096** (`:11`; `RoomDepthShadowMath.swift:80-84`).
- **Resolution is not pinned in code.**
  - 256×192 is only the size of the synthetic fixture in the C4 cost test (`tests/RoomDepthShadowTests.swift:445`).
  - The real size is logged per scan as `stats.depth.width/height` (`RoomDepthShadowMath.swift:495,823-825`). No validation
    doc records a phone value yet (§10).
- **Lifetime.** The copies live as long as the sample, for one consumer call. They are never stored, logged or sent
  (`RoomFrameTap.swift:20-21`; CON-12 header `RoomDepthShadowMath.swift:8-10`).

**Rate (how many depth frames an object gets).**
- The tap runs at 2 Hz nominal, 1 Hz at `fair`, and 0 at `serious`/`critical` (`CaptureUtilities.swift:151-158`).
- Depth is copied only on frames the detector admits.
- **LV-0 measured `fair` for most or all of each scan** (`docs/tasks/mobile/LV-0-results.md:29`). In practice that is
  about 1 depth frame per second, and an object in view for 10 s gets about 10 depth frames from a handful of viewpoints.
- The B-shadow block is skipped at `serious`/`critical` and the skip is counted (`RoomDetector.swift:330`). No frames arrive
  then anyway.

**What reads depth today (all log-only, except the surface lane's counting).**
- **B-shadow observation, per candidate.** It runs for every fused class except SURFACE-first and label-only keys
  (`RoomDetectorMath.swift:408`; `RoomDetector.swift:302-305`). Limits and gates:
  - at most 8 candidates per frame, the best by score (`RoomDepthShadowMath.swift:27,502`);
  - at most 400 strided reads, over the **central 60 %** of the box only (`:14,19,123-129`);
  - a sample is valid when it is finite, in [0.3, 8] m and of confidence ≥ medium (`:20,26,139`);
  - the near mode `d` is the 20th percentile, inside a **±0.25 m** band (`:22-24,150-157`).
  - It produces one world point: the **front surface** at `d`, not a centre (`:523-527`). The size is still 2D: the box at
    1 m × `d` (`:530`).
  - For FLOOR keys only, a full-box pass yields `bottomY` (5th percentile of world heights in a ±0.3 m band, `:164-193,529`).
  - These observations go to **B-shadow tracks**, not to clusters. A track is matched to the old cluster only at snapshot,
    by ≤ 1.5 m horizontal distance (`:774-781`).
- **C4 per-cluster evidence.** It is attached to the fused cluster, but **only for the 7 `DetectorC4.keys`**: mirror, AC,
  chandelier, spotlight, ceiling light, ceiling fan and track (`RoomDetectorMath.swift:1019`; gates
  `RoomDetector.swift:339`, `RoomDepthShadowMath.swift:544`).
  - Per observation it keeps `depthM`, `point` (the same front-surface point), `size` = max(w, h) as one scalar (`:558`),
    and `topY` for CEILING only (`:559`).
  - The per-cluster summary holds the medians, a point residual and the view spread. Its lists are capped at 16 samples and
    8 views (`RoomDetectorMath.swift:1030,1113-1155`).
  - It is logged in `clusters[].c4` and acts only with `c4Enabled`, which defaults to false (`RoomDetector.swift:65-72`).
- **C4 ROI counters, mirrors only.** At most 4 candidates per frame and 150 samples each (`RoomDepthShadowMath.swift:17-18`).
  Each sample's ray is crossed with the wall plane, and behind-wall and in-front counts are taken (`:276-324`). **This is
  the existing per-sample "distance to the wall plane" code** that the proxy's wall standoff reuses.
- **Surface lane (M9-1f).** Its box centre is the depth point plus half an *estimated* depth along the ray. That depth is
  0.8 × width, clamped to 0.05–0.6 m (`RoomSurfaceLane.swift:159-180,389-394`). It is a heuristic third axis, not a
  measurement.
- **Consequence.** **No code measures a third axis or a centre for any class.** Curtains, plants, radiators, wall art, hoods
  and rugs have no per-cluster depth at all. The proxy box needs a **new per-cluster accumulator for every fused class**.
  It should reuse the full-box strided pass (`roomDepthExtremeY`, `:171-193`) and add no third read of the map.

**Cost gates and budgets that exist.**
- `depthopt` (`tests/run-host-tests.sh:4,28-30`): the C4 evidence must add **< 1 ms per frame** in the `-O` build. Fixture:
  8 mirror candidates, 256×192 raw + smoothed (`tests/RoomDepthShadowTests.swift:442-446`). Measured: +0.02 ms
  (`docs/tasks/mobile/M9-1d-C4-false-marks-spec.md:168`).
- `laneopt` (`tests/run-host-tests.sh:5,37-39`): surface lane p95 ≤ 1.5 ms per inferred frame
  (`tests/RoomSurfaceLaneTests.swift:414-415`).
- Phone (LV-0 probe, not the detector): depth copy p95 ≤ 0.13 ms; the probe's own depth processing p95 2.5–2.9 ms, max 9.6 ms
  (`docs/tasks/mobile/LV-0-results.md:111-115`).
- The per-frame `post` cost is logged as p50/p95/max (`RoomDetector.swift:426`). The B-shadow cost and the copy cost are
  logged separately (`:347-348,434`).

**What a box is today (the live box M9-6 draws and the crop recorder frames).**
- `detectorClusterBox` (`RoomCropGen.swift:331-369`) builds the box like this:
  - **Size:** w and h are the measured ray size, clamped per key. **d is the `detectorBoxSpecs` constant** (`:313-324`), or
    0.15 m on a wall and 0.8 × w (0.2–0.6 m) on the floor for unlisted keys (`:344-347`).
  - **Wall:** flush on the wall normal.
  - **Floor:** the front-bottom point + d/2 along the view, facing the camera.
  - **Ceiling:** hung from the anchor.
- `publishClusterBoxes` (`RoomDetector.swift:371-388`) offers ≤ 60 of these to `clusterMailbox`, which the crop recorder
  reads. M9-6 must not change that mailbox's semantics (consent scope, M9-6 §1.2).

**Things the proxy must respect.**
- Cluster arrays are copied by `detectorMarkPlan` (`RoomDetector.swift:397-399`). After M9-6 they are also copied by the live
  plan about once a second, and M9-6 S0 adds `didSet` median caches to `DetectorCluster` (M9-6 §4.0).
- Clusters grow to about 1350 in a real-sized room (M9-6 §8.1). The hard cap is 3000 (`RoomDetectorMath.swift:845`).
- `DetectorMarkPlan` exports `reasons` and `clusters` only (`RoomDetectorMath.swift:639`). Two internals stay inside it:
  - which members a wall merge absorbed into which lead (`:490`);
  - the ground merge's `leadOf` map (`:548,616`).
- **The native reseat overwrites the height of non-wall marks** with the processed floor or ceiling (`RoomCaptureHost.swift:330-333`).
  A measured podium base would be lost there.
- `television` is a RoomPlan category. The detector never boxes it; a TV box is only a veto source for other classes
  (`RoomDetector.swift:336`). TV screens are therefore **not** a proxy-box case.

## 2. Measurements (local `keyif_m9`, read-only SELECTs, derived numbers only)

**Sample.**
- 51 non-deleted rooms carry `source: 'DETECTOR'` objects, but they reduce to **10 distinct floor polygons**: the 44 rooms of
  2026-11-10 are copies of 3 scans.
- 3 of the 10 look synthetic and are excluded: two plain 4×5/5×6 m rectangles with one object, and one exact 5.595×5.18 m
  rectangle at exactly 2.70 m.
- **That leaves 7 real scans, essentially of one home, with 210 detector boxes.** The sample is small and comes from one
  household.
- Method: room geometry from `floorPolygon` edges (aligned with `walls[]`; the counts match in all 10) and openings by
  `wallIndex`/`offset`. No image, crop, name or account field was read.

**Structural zeros, true by construction (native plane hits plus the normaliser), not detector accuracy** (reported for
completeness):
- WALL boxes, back face to nearest wall: p50 0.0 cm, p90 0.0 cm. Yaw to wall: p50 0°, p90 0°. None of the 114 WALL boxes lies more than
  0.3 m from a wall.
- Outliers are corner cases where my nearest-wall pick differs from the normaliser's (1 mirror, 1 curtain): max 7.5 cm / 90°.
- FLOOR base y = 0.0 for all 57. CEILING gap to ceiling = 0.0 for all 39.

**Informative:**

| Class (anchor) | n | w p50 / h p50 (m) | Axis at clamp bound or = ceiling | Centre inside a RoomPlan box | Duplicate pairs (same class, centres < 0.5 m or > 30 % volume overlap) | Other |
|---|---|---|---|---|---|---|
| textiles.curtain (WALL) | 48 | 0.91 / 1.75 | w 7, h 21 (14 of these are full-height, top within 6 cm of the ceiling) | 10 | 0 | **20 floating fragments** (bottom > 0.3 m and h < 60 % of the ceiling); 32 walls carry curtains (8 carry 2, 4 carry 3); 6 spill past a wall end |
| decor.wall_art (WALL) | 28 | 0.40 / 0.44 | 0 | 8 | 0 | |
| decor.mirror (WALL) | 14 | 2.03 / 1.19 | 0 | 4 | 0 | Median width of 2 m: probably wardrobe mirror doors or merged boxes (unverified) |
| climate.air_conditioner (WALL) | 11 | 0.60 / 0.35 | **w 4 (at 0.5 m min), h 3** | 1 | 1 | |
| appliances.range_hood (WALL) | 11 | 0.88 / 0.97 | 0 | 3 (5 have > 25 % of their volume inside) | 0 | h p50 0.97 m is tall for a hood: the box probably includes the chimney or cabinets (unverified) |
| bathroom.basin (WALL) | 2 | 0.58 / 0.38 | 0 | 1 | 0 | |
| decor.plant (FLOOR) | 42 | 0.71 / 1.04 | h 3 (= ceiling, about 2.6 m) | **21** | 4 | **9 stand on a raised area (elevation 0.24–0.40 m) but are saved at y = 0** (bounding-rectangle test, approximate) |
| textiles.rug (FLOOR) | 10 | 1.68 / – | 0 | 4 | 0 | |
| other FLOOR (heater, dispenser, appliance) | 5 | – | 0 | 1 | 0 | |
| lighting.chandelier (CEILING) | 25 | 0.76 / 0.63 | 0 | 1 | **4** | |
| lighting.spotlight (CEILING) | 11 | 0.11 / 0.05 | 0 | 2 | 0 | |
| other CEILING (fan, ceiling light, AC) | 3 | – | 0 | 0 | 0 | |

**Curtains against openings** (7 real scans: 14 WINDOW, 22 DOOR, 1 OPENING):
- 12 of 48 lie on a window span (±0.4 m). For these, box width / window width has p50 0.95 and p90 1.35: **when the whole
  curtain is seen, the width is close to the window.**
- 14 lie near a door or passage only. R3 may demote some of these; balcony doors carry curtains.
- **22 have no opening within 0.4 m on their wall.** Possible causes: closed curtains hiding the window from RoomPlan,
  fragments on a side wall, or false positives. This is unverified.

**What these numbers imply:**
1. The dominant size error is **fragmentation and clamping, not scale**. There is no truncation handling, and the 0.4 m and
   1.0 m minimum bounds catch the fragments.
2. In a home with podiums, **"floor at y = 0" is wrong for about 20 % of the plants**. The apply step then refuses them
   (`LEVEL_MISMATCH`), so it does not sink them.
3. Duplicates are rare (up to 9 pairs out of 210: 4 chandelier, up to 4 plant, 1 AC), but they are all ceiling or floor items with the 0.35/0.6 m fuse radius.
4. Half of the plants sit inside a RoomPlan box. R4 keeps them as boxes when they are fully inside; the rest are carrier
   (plant on a cabinet) or false-positive candidates.

## 3. Design

### 3.1 Principles

- **Never move what the user moved.**
  - Correction applies only when `object.userCorrected === false` and the design has no `capturedEdit.move`, `hidden` or
    `replacedByItemId` for it.
  - It is computed, never written into `room.document` (the room is the scan's evidence).
- **One rule set, two consumers.** The same pure function feeds the worker (tier and size for the matcher) and the web
  (placement for apply, and optionally the box display). This keeps the proposal and the placement in agreement.
- **Uncertain means a box.** A LOW-quality detector object is never AUTO in any `ROOM_MATCH_SIZE_AUTO_MODE`, `fits`
  included. Its CHOOSE entry is `approximate` ("Yaklaşık: en yakın ürün"). Nothing is deleted.
- **Additive and versioned.** No change to existing fields. The new stored field carries `v: 1`. Old rooms run through the
  inference path (3.2.6).

### 3.2 S1: apply-side correction (no native change, no schema change)

New `packages/scene-engine/src/detectedPlacement.ts`:

```ts
export interface DetectedHint {
  quality: 'OK' | 'LOW';
  reasons: DetectedReason[];            // e.g. 'FRAGMENT' | 'CLAMPED_W' | 'CLAMPED_H' | 'DUPLICATE' | 'INSIDE_ROOMPLAN' | 'NO_OPENING' | 'STRADDLES_LEVEL' | 'PAST_WALL_END'
  level?: { levelId: string | null; y: number };  // FLOOR: the level the object most likely stands on
  opening?: { wallIndex: number; openingId: string; from: number; to: number };  // curtains bound to an opening
  duplicateOf?: string;                 // captured id of the kept twin
  along?: { wallIndex: number; clamped: number };  // WALL: centre along the wall after the end clamp
}
export function detectedPlacementHints(room: RoomDocument, opts?: { index?: LevelIndex }): Map<string, DetectedHint>;
```

- It acts only on `source === 'DETECTOR'`, visible and not `userCorrected`.
- It is deterministic and has no I/O. Its tests use the existing `matchTestKit`/fixture style.
- The thresholds below are named exported constants, and each one is justified.

1. **Floor level (the LV interaction).**
   - For a FLOOR detector object, find the level under its footprint with `levelOfFootprint` (`floorPlacement.ts:397`).
   - If the whole footprint lies on one raised level, `level` = that level. If it straddles a level edge, the reason is
     `STRADDLES_LEVEL` and the quality is LOW.
   - Web: `buildMatchedItem` passes `observedBaseY = level.y` and `previous = { levelId }` instead of `object.position.y` for
     DETECTOR objects that have a hint. `MATCH_SLIDE_BUDGET`/`MATCH_LEVEL_TOLERANCE` stay as they are.
   - Reason: the normaliser hard-codes y = 0 (1.2), so today `observedBaseY` is not an observation, and 9/42 plants are
     refused.
   - Risk: a plant standing *beside* a podium with half its footprint over it. That case is caught as `STRADDLES_LEVEL`,
     which keeps the box.
   - RoomPlan objects are untouched (their y is observed).
2. **Wall-end clamp.**
   - For WALL boxes, `along` is clamped to [w/2, L − w/2] on the normaliser's wall, the same rule as `buildPlacedItem`.
   - If w > L, the box is left as it is and gets `PAST_WALL_END` (LOW).
   - Evidence: 6 curtains and 1 mirror in the real scans spill past a wall end.
   - Products are already clamped. This rule matters for the box display (S1b) and for the matcher's run geometry.
3. **Curtain to opening.**
   - A detector curtain whose along-span overlaps a WINDOW, or a DOOR/OPENING, on its wall within
     `CURTAIN_OPENING_REACH = 0.4 m` is bound to it (`opening`).
     - Reason for 0.4 m: rods overhang 10–20 cm per side, plus the fragment offsets seen in the data.
     - If two openings qualify, the one with the larger overlap wins.
   - Worker: all detector curtains bound to the same opening form **one run** (an extension of `curtainRuns`: the opening id
     joins members before the gap rule).
     - The run's scanned width = `max(run span, opening width + 2 × CURTAIN_OVERHANG)`.
     - `entry.place` = the opening's centre on the wall.
     - Height is not compared (FLEX width only), and the top already goes to the ceiling or rail (`isCurtain`).
   - A **fragment** (bottom > 0.3 m and h < 0.6 × ceiling, or w at the 0.4 m minimum) that binds to an opening is fine:
     the opening gives its width. A fragment that binds to nothing gets `FRAGMENT` + `NO_OPENING` (LOW).
   - A whole curtain with no opening keeps its measured width and gets `NO_OPENING` (LOW), pending owner Q1.
   - R3 stays as it is and runs first. Binding to a DOOR therefore applies only to doors R3 does not catch (1.2 m wide or
     more, or overlapped less than 50 %). R3's interaction with curtains over balcony doors goes to owner Q1(c).
4. **Duplicates.**
   - Two detector objects of the same category are duplicates when:
     - their centres are closer than the native fuse radius of their anchor (`detectorClusterRadius`: ceiling 0.35, wall 0.4,
       floor 0.6 m), or
     - either object's volume overlap with the other exceeds 30 %.
   - The object with the larger box volume is kept; the other gets `duplicateOf` and becomes KEEP in the worker (new
     demotion R5, "Aynı eşyanın ikinci kutusu: kutu kalsın"). It is never deleted.
   - Reason for the radius: observations that close would have fused natively, so two clusters there are two tracks of
     one object (drift or reseat).
   - Evidence: 4 chandelier pairs, up to 4 plant pairs (1 by centre distance, 3 by overlap), 1 AC pair.
5. **Inside a RoomPlan box.** R4 (fully inside) is unchanged. A detector object whose *centre* lies inside a RoomPlan box of
   another category but is not fully inside gets `INSIDE_ROOMPLAN` (LOW). Evidence: 21/42 plants and 8/28 wall art.
   Carrier placement waits for S3 depth (owner Q4).
6. **Clamp inference for already-saved rooms.**
   - An axis equal to a `detectedMarkSize` bound (within ±1e-4) is `CLAMPED_W` or `CLAMPED_H`. For an upright class, h equal
     to the ceiling (within ±1e-3) also counts as `CLAMPED_H`. Either reason makes the quality LOW.
   - For curtains only, width counts (FLEX). Full-height curtains are normal.
   - The bounds table moves from `apps/mobile/src/capture/markDefaults.ts` to `packages/scene-schema` (`detectedSizes.ts`).
     Mobile re-exports it, and a parity test pins it.
   - Evidence: AC w 4 and h 3, curtain w 7, plant h 3.
7. **Depth axis.** For every DETECTOR object, d is a default (1.2). S1 changes the matcher so that, for DETECTOR objects:
   - the d axis is excluded from `passesSizeAuto`, and from `fits` when the class is upright;
   - entries scored this way are never `autoBasis: 'size'` exact AUTO unless S2 marks the depth axis as measured, which no
     current class can be.
   - Consequence, not a separate rule: a detector object can be size-AUTO only in mode `fits` and only with quality OK.
     Because its depth axis was never measured, it cannot claim the 3 cm / 5 % exact bar, so it is marked `autoLoose`
     (shown as "en yakın ölçü").
   - **This narrows today's owner decision on `ROOM_MATCH_SIZE_AUTO_MODE` for every detector object, including those with
     quality OK. It ships only after owner Q7.**
   - **(rev 2) Q7 is answered (Owner answers).** Rule 7 (a) is the interim rule. It generalises to a per-axis rule once P2
     ships:
     - for DETECTOR objects, an axis takes part in `fits` and in `passesSizeAuto` **only when
       `captureQuality.size[axis] === 'MEASURED'`**;
     - curtains still compare width only (FLEX).
     - Before P2 every d is `DEFAULT`, so this is exactly rule 7 (a).
     - After P2, a class whose proxy measured all three axes can reach `fits` on all three axes. Exact size-AUTO stays behind
       the scan-day gate (§5).

**Worker wiring.**
- `objectsFromRoom` attaches the hint.
- `quality === 'LOW'` makes the matcher entry `approximate` (CHOOSE) or KEEP (R5), and it is excluded from every AUTO path
  in `proposal.ts:200-218`.
- Counts (`approximate`, a new `lowQuality`, `r5`) go into the run's `counts`.
- The params block records the hint version (`detectedHintsVersion: 1`).

**Web wiring.**
- `buildMatchedItem` takes the hint (level, curtain `place`) for DETECTOR objects.
- `autoPicks` already skips `approximate`.
- S1b (optional, owner Q6): the editor's box renderer draws an unedited DETECTOR box at the hint pose: level y, wall-end
  clamp, and duplicates drawn as a dashed outline. This is display only, and the stored box is unchanged.

### 3.3 S2: stored capture quality (schema field, mobile JS + API, no native rebuild)

All inputs already exist in the mark JSON (1.1). Add an optional, additive field to `CapturedObjectSchema`:

```ts
captureQuality?: {
  v: 1;
  score: number;          // cluster max score, 0..1
  n: number;              // observations, int 1..10000
  size: { w: 'MEASURED' | 'CLAMPED' | 'DEFAULT'; h: ...; d: ... };   // from detectedMarkSize: raw vs bound vs default
  wallIndex?: number;     // WALL (and wall-attached CEILING): the wall it was snapped to
  preSnap?: { baseYM?: number };  // raw box bottom above the floor before the normaliser's clamp (WALL items in S2; FLOOR only after S3 depth)
  fragment?: true;        // native S3 only: the size median rests on truncated boxes
  tier?: 'LOW';           // native A1c tier (today memory-only)
  box?: 'DEPTH' | 'RAY';  // (rev 2) DEPTH = the P2 proxy box was used (mark carried `box3d`); RAY or absent = today's ray box
  baseYM?: number;        // (rev 2) measured bottom above the processed floor (FLOOR, `box3d` only); replaces preSnap.baseYM for FLOOR
}
```

- **(rev 2)** With `box3d` (§3.6.6), `size.{w,h,d}` take the proxy's per-axis status. `MEASURED` stays `MEASURED` unless the
  `detectedMarkSize` clamp changes the value; then it becomes `CLAMPED`. `clamped` maps to `CLAMPED` and `default` to
  `DEFAULT`. Without `box3d`, S2 behaves as written. The statuses come **per key from `detectedMarkSize`**
  (`markDefaults.ts:42-85`):
  - upright keys: w and h are `MEASURED` or `CLAMPED`, d is `DEFAULT`;
  - flat keys (rug, ceiling light, spot, track): w and d are `MEASURED` or `CLAMPED`, h is `DEFAULT`.
  - The per-axis matcher rule (§3.2 rule 7) therefore counts a rug's depth and ignores its constant height.

- **Where it is set.** Only `normalizeCapture` sets it, only for `source: 'DETECTOR'`, and from fields that are already
  present.
- **Server-owned after capture**, like `AreaOrigin`:
  - Accepted on capture create.
  - Stripped from client PATCH bodies and kept by object id.
  - Removed when the user retypes or moves the object (the quality no longer describes it).
- **Validation.** Zod bounds, and an unknown `v` parses and is ignored. This matters because an older reader must not drop the
  object list (see the `AreaPresetSchema` note, `index.ts:212-216`, `AreaPresetSchema` at `:217`).
- **Privacy.** Numbers about a box only. No image, no pose and no session coordinate. `preSnap` is a scalar distance and
  height in room units, and it is not a world coordinate.
- **Use.**
  - S1 prefers `captureQuality.size` over the clamp inference.
  - `score < 0.6` or `n < 5` → LOW. These are the native mark bars (`n >= 3`, class threshold 0.5–1) plus a margin; they will
    be re-tuned after scan day.
  - No wall-distance field is stored. Native wall points lie on the RoomPlan wall plane (1.1), so a pre-snap wall distance
    would only measure the gap between the RoomPlan plane and the polygon edge. That is not detector error.
  - `preSnap.baseYM` is meaningful only for WALL items until S3 depth gives FLOOR items a real bottom.
  - Real detector error is measured on scan day (section 5) and in the S3a log, never from stored fields.
  - It satisfies the `size-auto.ts:9-10` "object confidence not LOW" condition.
- The mobile app ships it as a JS change in the next build. Old rooms simply lack the field.

### 3.4 S3: capture-side accuracy (native rebuild; log-only first, as in M9-1d)

S3 is done in two steps:
- **S3a** logs old and new estimates side by side, in the observation log and the debug JSON only.
- **S3b** switches the native estimate after one scan-day comparison against tape truth.

Every change lives in the shared cluster math (`RoomDetectorMath.swift`), so the live boxes (M9-6) and the saved boxes agree.

1. **Truncation filter.**
   - A per-frame box within `EDGE_PX = 8` px of the sensor image border on a side is truncated on that side.
   - The size along that axis is not added to `sizes`, while the position is still added if the anchor point lies inside.
   - If every observation of an axis was truncated, the axis is `CLAMPED`/`fragment`.
   - Target: the curtain fragments (20/48) and part of the clamped AC widths.
2. **Occlusion guard for FLOOR.**
   - Today the FLOOR anchor point is the box bottom. When the bottom edge is hidden behind a RoomPlan object (the bottom
     row of the 2D box lies inside a projected RoomPlan box), the ray hits the floor behind the item, so the position is too
     far and the size too large.
   - With the guard, such an observation adds no point or size. It only counts.
3. **Depth-promoted position and size for FLOOR and CEILING.** **(rev 2: superseded by the proxy box, §3.6.)** The proxy's
   centre, base and drop *are* the depth promotion, for every class. This item is no longer built separately. Its agreement
   rule survives as the P1 log comparison of ray versus proxy (§3.6.9). Rev 1 text, kept for reference:
   - C4 already computes per-observation depth `point`, `size` and `topY` (`RoomDetectorMath.swift:1102-1153`). **(rev 2
     correction)** It does so only for the 7 C4 keys. `size` is a scalar and `point` is the front surface (§1.5).
   - When at least `minObs` depth samples agree, the ray-plane point is replaced:
     - FLOOR: horizontal position from the depth point, `baseY` = the depth bottom. This is the observed base that LV needs
       for podiums.
     - CEILING: drop and diameter from depth instead of the ceiling-plane distance, which today makes a hanging chandelier
       look larger.
   - Agreement means the depth range is within 0.15 m of the plane-hit range or explains the difference. Then `baseYM` goes
     into `captureQuality.preSnap`.
4. **Curtain and radiator to RoomPlan geometry.**
   - A curtain cluster whose wall-local rectangle overlaps a live RoomPlan window or door on the same wall takes the
     opening's span as width evidence and the ceiling or opening top as the top. This is the native twin of S1 rule 3.
   - A radiator under a window takes the window centre as a prior only when its measured centre lies within 0.25 m.
5. **Wall id and size source** are passed through to `captureQuality`.

### 3.5 Thresholds (one table)

| Constant | Value | Reason |
|---|---|---|
| Wall attach / snap | 0.3 m (existing) | Native `detectorSurfaceHit` (`RoomDetectorMath.swift:815`) and normaliser drop (`normalizeCapture.ts:502`): no new number |
| `CURTAIN_OPENING_REACH` | 0.4 m | Rod overhang plus fragment offsets. 12/48 curtains bind at this reach. |
| `CURTAIN_OVERHANG` | 0.15 m per side (owner Q2) | Usual rod overhang. Measured whole-curtain width / window width has p50 0.95, p90 1.35. |
| Fragment | bottom > 0.3 m and h < 0.6 × ceiling, or w = 0.4 m bound | Separates the 20 floating boxes from the 14 full-height and 14 floor-standing ones |
| Duplicate | centres < native fuse radius (0.35 / 0.4 / 0.6 m), or volume overlap > 30 % | Native fusion radius (`RoomDetectorMath.swift:360`) |
| Clamp bound | equality to ±1e-4 (±1e-3 for the ceiling) | `detectedMarkSize` writes the bound exactly |
| LOW from S2 | score < 0.6 or n < 5 | Native mark bars plus a margin. Re-tune after scan day. |
| Truncation `EDGE_PX` | 8 px | About 1.3 % of 640 px. Needs a log-only check first. |

### 3.6 (rev 2) The 3D proxy box (mandatory; slices P1 and P2)

**Goal.**
- Each fused detector cluster gets an **oriented 3D box in live ARSession world space**: centre, (w, h, d) and yaw.
- The box is measured from LiDAR depth accumulated over all the frames that saw the object. Ray-plane hits are not used
  for it.
- Each axis carries a status:
  - `measured`;
  - `clamped`: measured, but forced into the class range or onto the plane offset;
  - `default`: not measurable, so the class fallback.
- The same box is:
  - the M9-6 live box;
  - the saved mark's `box3d`;
  - the editor object (through `normalizeCapture`).
- "Comparable to RoomPlan" means an oriented box with a real centre and extents. It does **not** mean the same accuracy on
  every class: §3.6.5 lists where LiDAR cannot deliver.

#### 3.6.1 Where it lives (pure Swift, host-testable)

- **New file `RoomProxyBoxMath.swift`.**
  - It imports Foundation, CoreGraphics and simd only, like `RoomDepthShadowMath.swift`. No `#if canImport(RoomPlan)` code.
  - It holds the per-observation sampler, the store, the fit and the JSON rows.
- **The store is outside `DetectorCluster`.** It is a queue-owned `DetectorProxyStores`, keyed by `clusterId`:
  - `DetectorCluster` is copied by every mark plan (§1.5);
  - M9-6 S0 adds caches to that struct;
  - a value-type voxel set inside it would be copied once a second.
- `RoomDetector` owns one `proxyStores` beside `depthShadow` and resets it in `stop()`, as `depthShadow` is reset
  (`RoomDetector.swift:493`).
- **Allocation.**
  - A cluster gets a store only after it passes the cheap gates: n ≥ 2, a fused class, a key that is not label-only and not
    SURFACE.
  - Stores are limited to the **96 best clusters by `detectorRank`**.
  - When a better cluster needs a slot, the lowest-ranked store is evicted. Evictions are counted in `stats.proxy.evicted`.
  - Rationale: 60 marks is the ceiling (`detectorMarkLimit`), plus a margin for clusters still rising in rank.
- **Merges.**
  - `DetectorMarkPlan` gets an additive `leadOf: [Int: Int]`, filled by the wall merge (`:490`) and the ground merge
    (`:616`, which already has `leadOf`).
  - The fit of a merged lead uses the **union** of its members' stores, read-only and capped like one store. No store is
    mutated by a plan.

#### 3.6.2 Per observation (on the detector queue, inside the B-shadow block)

The observation runs for a detection that was fused into a cluster with a store, whose B-shadow statistic is `ok`, and
only while thermal is below `serious`.

1. **Near mode.** Reuse that candidate's `roomDepthStat` (`RoomDepthShadowMath.swift:120-159`): raw map first, else smoothed;
   `d` is its 20th percentile.
2. **One full-box strided pass.** It generalises `roomDepthExtremeY` (`:171-193`), so `bottomY`/`topY` come from the same
   pass and no third read is added.
   - At most **256 reads** per detection, **128 at `fair`**.
   - At most **6 proxy detections** per frame, the best by score, out of the shadow's 8.
   - A sample is kept when:
     - its confidence is ≥ medium (high is counted separately);
     - its depth is in [0.3, **4.0**] m (precision falls with range);
     - its depth lies in the class foreground band [d − 0.10, d + `proxyExtent(key)`].
   - The existing ±0.25 m near band is not used here: it would cut plant canopies and chandeliers.
3. **Back-project** with `roomDepthBackProject` (`:202-207`; planar depth).
4. **Background and occluder rejection.** Prepare once per frame, as `RoomDepthC4Prep` does (`:213-255`). A sample is
   dropped when it lies:
   - within `ε = 0.03 m + 1 % of range` of the cluster's **own surface**: its live wall (by `surfaceId`) for WALL, the
     floor plane for FLOOR, the ceiling plane for CEILING;
   - **behind** that surface by more than ε. This removes mirror reflections and the view through glass; it uses the
     wall-plane crossing of the C4 ROI (`:276-324`);
   - within ε of **any other live wall rectangle**, or of the floor or ceiling plane inside the footprint;
   - **within ε of a face of a live RoomPlan box**: the top of the cabinet a plant stands on, or the front of the sofa
     before a lamp. Only boxes whose projected rect meets the 2D box are tested, at most 4.
     - The box **volume** is not rejected. 21 of 42 plants have their centre inside a RoomPlan box (§2). Owner Q4 (a)
       needs exactly those plants' canopy and real bottom, so their samples must survive.
   - outside the footprint by more than 0.1 m.
   - The near band already drops occluders in front of the object (a chair before a plant).
   - **Consequence: items thinner than ε on their own surface are `ray`-only by construction.** Depth cannot separate them
     from the surface they lie on. These are:
     - wall art and mirrors on the wall;
     - rugs on the floor;
     - flush ceiling lights, spots and tracks.
     Their stores stay under the voxel threshold. Their box is today's box: the ray w and h (w and d for flat keys), and the
     **third axis is the class constant, reported as `clamped`**. That constant is the owner's "plane offset". This is
     stated per class in §3.6.4–3.6.5 and is never presented as `measured`.
5. **Accumulate** into the cluster's store:
   - **4 cm voxels**, with integer coordinates relative to the store's anchor (Int16);
   - per voxel: `hits` (UInt16), `frames` (UInt8, counted when the frame id differs from `lastFrame`) and `lastFrame`;
   - per store: up to **16 admitted views** (camera position and centre ray, the B-shadow rule of 0.4 m or 12°,
     `RoomDepthShadowMath.swift:31,398-400`), the frame count and the high-confidence share.
6. **Count, don't keep.** A detection whose statistic is not `ok`, or whose samples were all rejected, only increments
   `noDepth` or `rejected`. It never adds a voxel.

#### 3.6.3 Fit (yaw, extents, centre)

The fit runs at most **once per second per dirty store**, on the detector queue:
- piggybacked on the M9-6 live-plan cadence when M9-6 is present (M9-6 §4.2);
- otherwise on its own one-second check;
- always at snapshot.

1. **Support.**
   - Use only voxels seen in ≥ 2 frames. This removes flying pixels at depth edges and people walking through.
   - Drop voxels with no supported voxel among their 26 neighbours.
2. **Yaw.**
   - **WALL:** the live wall's yaw. The back face is the wall plane.
   - **FLOOR and CEILING:**
     1. Take the minimum-area rectangle of the convex hull of the supported voxel centres in xz (rotating calipers).
     2. If it is within 12° of the nearest live wall direction (mod 90°), snap to that direction.
     3. If the hull has < 8 voxels, or the rectangle's aspect is < 1.25 (a round item: plant, chandelier, fan), use the
        nearest live wall's direction.
   - The yaw source (`hull`, `wallSnap` or `wall`) is logged.
3. **Extents** in the box frame (u along, v up, n the third axis), using count-weighted **p3/p97** plus one voxel per axis.
   - **WALL:** n is the standoff, from 0 at the wall to the p97 of the samples' distance in front of the wall plane.
   - **FLOOR:**
     - bottom: the p3 height. Within 0.06 m of the live floor it snaps to the floor. Otherwise it stays measured, for
       example a podium; `baseAboveFloor` is logged.
     - top: the p97 height.
   - **CEILING:**
     - top: the ceiling plane;
     - bottom: the p3 height (the drop).
4. **Centre** = the box-frame midpoint of the extents, transformed to world. This is the measured position. It replaces the
   ray-plane point and the front-bottom + d/2 rule.
5. **Status per axis.**
   - `measured` needs all of these:
     - ≥ **3 frames** contributing to the store;
     - ≥ **24 supported voxels**;
     - a value inside the class range.
   - **The horizontal depth axis of FLOOR and CEILING items** also needs one of:
     - **wall-backed:** the far face lies within 0.08 m of a live wall, so the far face is the wall;
     - a **horizontal spread ≥ 35°** among the store's admitted views: the largest yaw difference between their
       centre rays projected onto xz. Not the 3D angle of `roomDepthSpreadDeg`, which looking up or down would inflate.
     - Seen only from the front, the back of a free-standing item is hidden. Then the axis is `default`.
   - **WALL items** measure n from a single view, because the back is the wall.
   - `clamped`:
     - the measured value lies outside the class range (`detectorBoxSpecs`, plus a new per-key depth range), so it is
       clamped to the range;
     - or the extent hit the class maximum, which suggests two objects fused. This also sets the flag `oversize`.
   - `default`: not measurable. The class fallback is used, as today.
     - For classes declared round (plant, chandelier, ceiling fan, pendant), the fallback for d is the measured w, with
       `defaultFrom: 'round'`. This is still `default`, never `measured`.
6. **Box source.**
   - `src: 'depth'` when w and h are both `measured`. Any `default` axis is filled from the fallback.
   - Otherwise `src: 'ray'`, and the box is exactly today's `detectorClusterBox`. Nothing gets worse than today.
   - Once a cluster's box is `depth`, it stays `depth` for the rest of the scan (latched). Its axes may still change between
     `measured` and `clamped`. This keeps the live box from flipping between two geometries.

#### 3.6.4 Third axis by anchor (what "every class" honestly means)

| Anchor | w, h | Third axis | Position |
|---|---|---|---|
| WALL, standing off the wall (radiator, AC, hood, curtain, sconce) | measured on the wall plane | **standoff** from the wall plane, measurable from one view | along and height from voxels; flush by construction |
| WALL, flat (wall art, mirror) | **ray** (as today) | class constant, `clamped` (the plane offset); depth cannot separate it from the wall | ray hit, as today |
| CEILING (chandelier, fan, pendant) | diameter measured | **drop** measurable from one view; the second horizontal diameter needs a side view or the `round` default | xz from voxels |
| FLOOR (plant, heater, floor lamp, dispenser) | w and h measured | **depth needs a side view (≥ 35°) or a backing wall**; often `default` | xz from voxels; base measured (podiums) |
| Flat FLOOR/CEILING (rug, ceiling light, spot, track) | **ray** (as today: w and d) | height is the class constant (`clamped`) | ray hit, as today |

#### 3.6.5 Where LiDAR fails (fallbacks kept, said honestly)

- **Mirrors and glass.**
  - LiDAR returns the reflected or transmitted scene behind the wall. That is the C4 `roiBehind` signal. Those samples are
    dropped by step 4, and the mirror surface itself is often low-confidence.
  - The mirror's own face lies within ε of the wall and is rejected too, so the store stays under threshold: **`ray`-only**.
    The third axis is the class constant (0.05 m), `clamped`; w and h come from the ray as today.
  - This is never switched on (§5). The C4 rules keep handling mirror false marks.
- **Wall art.** Flat on the wall, so `ray`-only for the same reason, with the class constant as the third axis (`clamped`).
  A deep frame or canvas thicker than ε may produce voxels, but it stays `ray` in v1.
- **Curtains.**
  - Opaque fabric returns well, so the standoff is measurable. Sheer curtains give a low valid share and fall back to the
    ray box.
  - **Width stays governed by S1 rule 3** (opening binding). Proxy width measures only the fragment that was seen.
- **Small or flush ceiling items** (spot, plafonyer, track) and **rugs**: `ray`-only by construction (step 4), with the
  class height. *Inference, not verified:* the 256×192 map is reported to be upsampled from a much
  coarser LiDAR dot grid, so items a few centimetres thick blur into the ceiling.
- **Dark or glossy items** (a black AC, a steel hood): low confidence. They fall back per axis.
- **Plants:** sparse foliage gives holes, which p3/p97 over many frames tolerates. The pot base is often hidden, so the base
  falls back to the floor or level snap.
- **Beyond 4 m** no sample counts. Items seen only from far away stay `ray`.
- **TV screens:** not a case (§1.5).

#### 3.6.6 What it feeds

1. **Mark JSON** (`SurfacePlacement.swift:301-345`). A new optional member, additive and versioned, written for detected
   marks **only for classes switched on (P2)**:

   ```json
   "box3d": { "v": 1, "src": "depth", "center": [x, y, z], "size": [w, h, d], "yaw": 0.12,
              "axes": ["measured", "measured", "default"], "defaultFrom": "class",
              "frames": 7, "voxels": 212, "views": 4, "spreadDeg": 38,
              "baseAboveFloor": 0.33, "standoff": 0.21, "flags": ["wallBacked"] }
   ```

   - It is in live world coordinates, like `position`. `baseAboveFloor` is FLOOR only and `standoff` WALL only. A CEILING box's
     top is the ceiling plane, so its h is the drop and needs no extra member.
   - `position`, `size` and `view` stay as today, so older JS ignores `box3d` and keeps working.
   - `RoomMark.isFinite` covers the new numbers.
   - **Reseat** (`RoomCaptureHost.swift:311-340`):
     - The centre moves with `placementFitPoint` and the yaw with `placementFitDirection` (as `view` is rotated at
       `:328,333`), **without** the y override of `:331`.
     - FLOOR: y is rebuilt as the processed floor + `baseAboveFloor` + h/2.
     - CEILING: y is the processed ceiling − h/2 (the top stays on the ceiling).
     - WALL: the back-face point goes through `reseatPlacementWall`, plus normal × d/2.
2. **`normalizeCapture.ts`**, when `mark.box3d?.v === 1` and every number is finite:
   - **Size per axis:**
     - `measured` goes through the `detectedMarkSize` clamp. If the clamp changes it, the axis becomes `CLAMPED`.
     - `clamped` keeps its value.
     - `default` takes today's default, or w when `defaultFrom` is `round`.
   - **FLOOR and CEILING:**
     - xz = the projected centre and `rotationY` = the projected yaw;
     - **the wall snap at `:552-565` is bypassed** unless `flags` has `wallBacked`;
     - the front-bottom + d/2 shift is not applied.
     - y:
       - FLOOR: `baseAboveFloor`, clamped to [0, ceiling − h], instead of the hard-coded 0 at `:575`;
       - CEILING: `ceilingHeight − h`, as today, but with the measured drop as h.
   - **WALL:** still projected onto the polygon wall and flush. The inward offset is the measured d/2.
   - `captureQuality` (S2): `size.{w,h,d}` from `axes`, `box: 'DEPTH'`, and `baseYM` for FLOOR.
   - **Effect on M9-6.** This closes M9-6 §12's "saved pose" divergence for switched-on classes: the live box and the saved
     box come from the same centre and yaw.
   - Old payloads, and marks without `box3d`, follow today's path unchanged.
3. **S1 hints.**
   - Rule 1 (floor level): with `captureQuality.baseYM`, `observedBaseY` is a real observation. The level lookup becomes a
     cross-check: a mismatch over 0.10 m gives LOW, it does not override.
   - Rule 6 (clamp inference) is skipped when `captureQuality.size` exists.
4. **Matcher:** the per-axis rule in §3.2 rule 7 (rev 2).
5. **M9-6 live overlay.**
   - **The seam.** One new pure function, `detectorBox3d(cluster:, store:, walls:, ceilingHeight:) -> DetectorClusterBox?`,
     returns the proxy box when the class is switched on and `src == 'depth'`. Otherwise it returns exactly
     `detectorClusterBox(...)`. It returns the same struct, so the M9-6 `RoomLiveBox` conversion is unchanged.
   - **Both callers use it:** M9-6's `detectorLiveBoxes` (M9-6 §4.2, step 3 "Box") and the snapshot's mark output. This is
     how "the white box I see is the box I get" holds.
   - **The crop recorder keeps `detectorClusterBox`/`clusterMailbox` unchanged** (consent scope, M9-6 §1.2). Photo framing
     may therefore differ slightly from the live box. This is accepted: the crop only frames a photo.
   - **Before P2** (M9-6 ships first): the live box is today's box (§1.5: ray w/h, `detectorBoxSpecs` d, wall flush, floor
     front-bottom + d/2 facing the camera).
   - **After P2, per class:** the live box is the proxy box. Its first fit can change size by more than 50 % or yaw by more
     than 45°; M9-6 §5.3 snaps that with an opacity dip.
   - **No new M9-6 style** in v1 (owner PQ1).
6. **Per-class switch.**
   - A new optional `proxyBox: true` per class in the JS class table (`apps/mobile/src/capture/detectorClasses.ts`). It is
     decoded leniently into `RoomDetectorClass`, like `glassProne` (`RoomDetectorMath.swift:26,32-42`), in P1 already.
   - Switching a class on after scan day is a **JS change with no native code change**. It ships with the next app build,
     like S2.
   - The table and the native raw-scan rows record which classes were on.

#### 3.6.7 Budgets

- **Per frame, detector queue (Mac `-O`, new host target `proxyopt`).**
  - Fixture: 6 proxy detections, 256×192 raw + smoothed synthetic depth, 8 walls, 6 RoomPlan boxes and 96 stores.
  - Gate: it adds **< 1.0 ms per inferred frame** (the `depthopt` convention, `tests/RoomDepthShadowTests.swift:442-446`).
  - Phone assumption: 2–3× the Mac, so about 2–3 ms. That is under 1 % of the 1 s frame interval at `fair`.
  - Logged on the phone as `stats.proxy.costMs` {p50, p95, max} and counted in `post`.
- **Fit.** 60 dirty stores × 1024 voxels on the Mac `-O` must take ≤ 5 ms. It runs at most once per second, next to the M9-6
  live plan, which is ≤ 4 % of the queue (M9-6 §4.2). Logged as `stats.proxy.fitMs`.
- **Memory (hard caps).**
  - A voxel record is 12 B (Int16 × 3, UInt16 hits, UInt16 lastFrame, UInt8 frames, 1 B padding).
  - Each store holds **≤ 1024 voxels**. When it reaches the cap, it coarsens once to 8 cm and sets the flag `coarse`.
  - Each store also holds ≤ 16 views (24 B each).
  - **96 stores × (1024 × 12 + 16 × 24) B ≈ 1.2 MB of payload.** The host test asserts ≤ **2.5 MB** including container
    overhead, measured as count × `MemoryLayout.stride` plus the dictionary capacity.
  - The per-frame scratch (≤ 6 × 256 samples) is reused.
- **Thermal.**
  - `fair`: 128 reads per detection and at most 4 proxy detections; the fit is unchanged.
  - `serious`/`critical`: no frames arrive (rate 0), and the B-shadow skip already covers it. The last fitted boxes stay
    valid, and M9-6 §5.4 decides what is drawn.

#### 3.6.8 Privacy

- Depth samples exist only inside one consumer call (§1.5). Voxels exist only in detector-queue memory and are dropped at
  `stop()`.
- Neither is ever written to the raw scan, the room, a log or the server, and neither is uploaded.
- The raw-scan block gets per-cluster **box numbers** only: centre, size, yaw, statuses and counts. That is the same class of
  data as today's `clusters[].position/size`. The saved room gets only the box numbers in the object.
- CON-12 is unchanged. Tests use synthetic numeric depth only, never images or depth from the owner's home.

#### 3.6.9 Rollout

- **P1, shadow (log-only).**
  - The proxy runs and its box is logged beside today's ray box:
    - `clusters[].proxy` = { box, axes, src, frames, voxels, views, spreadDeg, yawSource, flags, `deltaVsRay` };
    - `stats.proxy` = { stores, evicted, noDepth, rejected, costMs, fitMs, bytesMax, measuredShare per anchor }.
  - Nothing else changes: marks, live boxes, crops and JS.
  - The P1 build should be the scan-day build. Otherwise there is nothing to compare with the tape.
- **Scan day (§5, extended).** The tape table is compared with:
  - the saved room (S1, S2);
  - the raw-scan `clusters[].proxy` rows. The raw scan is exported through the route used for the C4 replay
    (`tools/m9-replay`), and a new pure compare is added there.
  - Output per class: errors per axis and the **`measured` rate**, which is reported, not assumed.
- **P2, switch-on per class.**
  - `proxyBox: true` is set for a class when **all** of its measured tape items meet §5's proxy targets, with at least
    2 items.
  - The other classes stay `src: 'ray'`.
  - **What the owner sees meanwhile:** M9-6's white box with today's geometry (default d). The editor box also has the
    default d. Size checks skip default axes (rule 7 (a)).

## 4. Interactions

- **M9-6 live boxes.**
  - The live view draws `publishClusterBoxes` (`RoomDetector.swift:371-388`).
  - S3 changes go into the same cluster math, so the live box equals the saved box. M9-6 must not add its own snapping or
    sizing.
  - A LOW cluster (S3: fragment, few observations) may be drawn dashed. That is M9-6's choice; the flag comes from here.
  - S1 is editor-side and does not affect M9-6.
  - **(rev 2)** The proxy box reaches M9-6 through one seam, `detectorBox3d` (§3.6.6 item 5).
    - M9-6 ships first with today's 2-axis boxes.
    - P1 changes nothing that M9-6 draws.
    - P2 swaps the geometry per class. It changes one call in M9-6's `detectorLiveBoxes` (code owned by P2; the M9-6 spec
      is not edited).
    - P1 needs M9-6 S0 merged first: both touch `RoomDetectorMath.swift` and the cluster arrays.
    - The fit uses M9-6's live-plan cadence when it is present.
- **LV raised floors.**
  - S1 rule 1 replaces the fake `observedBaseY = 0` with the level under the footprint. S3 replaces it with a depth-observed
    base. **(rev 2)** In practice that is the proxy's `baseAboveFloor` (P2, `captureQuality.baseYM`), and the native reseat
    keeps it (§3.6.6 item 1).
  - `LEVEL_MISMATCH` and `MATCH_LEVEL_TOLERANCE` keep their meaning, so a true contradiction is still refused.
  - Ceiling items keep `lowestCeilingOverFootprint` on apply.
  - The normaliser's flat `ceilingHeight − h` for boxes is left alone; S1b display may use the LV ceiling.
- **M9-1f surface lane and carriers.** SURFACE-first items are not touched. Rule 5 only flags FLOOR detector items that sit
  on a RoomPlan carrier. Moving them onto the carrier is S3 or later (Q4).
- **Matcher tiers.** LOW means `approximate` or KEEP and is never AUTO. The depth axis is excluded for DETECTOR objects.
  Photo AUTO (P1d tables) also requires quality OK.

## 5. Ground truth on scan day (cheap, about 20 minutes; **(rev 2) about 30 minutes** with item 11)

**Items (8–10, one tape measure).** Each wall item is located by distance from a named room corner along its wall. Each floor
or ceiling item is located by distances from two named walls.

1. Curtain A (on a window): rod width, drop, rod height from the floor, left edge to the window's left edge.
2. Curtain B (closed, or on a balcony door): the same, plus whether a window is behind it.
3. Radiator: width, height, bottom height, corner to left edge.
4. Wall AC: width, height, gap from top to ceiling, corner to left edge.
5. Wall art or mirror (two items): width, height, bottom height, corner to left edge.
6. Chandelier: diameter, drop from the ceiling, distances to two walls.
7. Plant on the floor and plant on a podium: total height, pot diameter, distances to two walls; podium height.
8. Range hood: width, bottom height, corner to left edge.
9. Rug: width × depth, distances to two walls.
10. Control: one wall length and the ceiling height. This bounds RoomPlan's own error, so it is not blamed on the detector.
11. **(rev 2) Third axis:**
    - radiator, AC and hood: depth from the wall to the front face;
    - curtain: the stack's distance from the wall at mid-height;
    - wall art and mirror: the front face's distance from the wall. This only checks the class constant: these are
      `ray`-only;
    - plant on the floor and plant on the podium: canopy width in two directions (front-to-back and side-to-side);
    - chandelier: both horizontal diameters and the drop;
    - podium: its height (already in item 7);
    - one free-standing floor item that is not round (heater or floor lamp base): w, d and the angle to the nearest wall,
      estimated by eye as parallel, 45° or other.
    - While scanning, note for each floor item whether it was walked around or seen only from the front. This explains
      `default` results.

**Entry.**
- A table in the window's Turkish test artifact (owner Q5(a)), one row per item, holding the same numbers as above.
- The orchestrator exports the scanned room as owner via the existing room GET (read-only) and runs a pure compare
  function, `detectedAccuracyReport(room, truth)` in scene-engine with a unit test. Per item it gives:
  - |Δ along|, |Δ base height|, |Δ w|, |Δ h| in cm and %;
  - Δ yaw;
  - bound opening or not;
  - hint quality.
- The report goes into the validation doc. No photo is taken or stored for this.
- **(rev 2)** The P1 shadow boxes are compared by a pure compare in `tools/m9-replay`. It reads the raw-scan
  `clusters[].proxy` rows (exported as for the C4 replay) and the same tape table. It reports per item: Δ centre, Δ base or
  drop, Δ w, Δ h, Δ third axis, Δ yaw, and the status of each axis. Per class it reports the `measured` rate.

**Acceptance targets** (p80 over the measured items of a class after S1 or S3; derived from what the matcher needs):

| Class group | Position | Size | Why |
|---|---|---|---|
| Wall items (art, mirror, radiator, AC, hood) | along ≤ 10 cm; base height ≤ 7 cm; flush and parallel exact | w ≤ 10 %; h ≤ 20 % | `fits` allows w ±15 % (4 cm floor) and h ±50 %. A 10 % box error keeps a correct product inside the fit band with a margin. |
| Curtains | run centre ≤ 10 cm of the opening centre; top at rod or ceiling ≤ 5 cm | run width ≤ 15 cm of rod width; 0 floating fragments | Width only (FLEX); the catalogue sells fixed widths |
| Ceiling (chandelier, spot) | xz ≤ 15 cm | diameter ≤ 15 %; drop ≤ 10 cm | Matched on w/h; the drop decides headroom |
| Floor upright (plant, heater) | xz ≤ 15 cm; level correct on every podium item | h ≤ 15 % | Level errors are refusals today |
| Rug | centre ≤ 15 cm | w, d ≤ 10 % | Flat: both axes measured |

**(rev 2) Proxy-box switch-on targets (P2), per class.**
- With 2–3 items per class from one home, the rule is **all measured items within the target** (not p80), with at least
  2 items in the class.
- An axis that came out `default` is not counted as an error. It is reported in the `measured` rate.

| Class group | Centre | Base / drop | w, h | Third axis | Yaw |
|---|---|---|---|---|---|
| Wall upright (radiator, AC, hood) | along ≤ 8 cm | base ≤ 5 cm | w ≤ 10 %, h ≤ 15 % | standoff ≤ 4 cm | wall (exact) |
| Flat wall (art, mirror) | **never switched on** (`ray`-only, §3.6.2 step 4); measured on scan day only for the S1/S3 ray targets | | | | |
| Curtains | (width and centre by S1 rule 3) | top ≤ 5 cm | (S1) | standoff ≤ 5 cm | wall |
| Floor upright (plant, heater, floor lamp) | xz ≤ 10 cm | base ≤ 4 cm, podium level correct | w ≤ 15 %, h ≤ 10 % | d ≤ 15 % when `measured` | ≤ 10° when not round |
| Ceiling hanging (chandelier, fan, pendant) | xz ≤ 10 cm | drop ≤ 6 cm | diameter ≤ 15 % | 2nd diameter ≤ 15 % when `measured` | — |
| Rug, flush ceiling (spot, ceiling light, track) | **never switched on** (`ray`-only); ray targets of the table above apply | | | | |

- A class that does not reach its targets stays `src: 'ray'`: today's box, with rule 7 (a).
- *Inference:* the floor-upright third axis may stay mostly `default` unless the owner walks around items (owner PQ3).

**Exact size-AUTO** (3 cm **and** 5 %) is not a target for detector boxes. It becomes possible for a class only if the
ground truth shows p90 within 3 cm on the measured axes, and never on a default axis.

## 6. Test plan

- **scene-engine** (`detectedPlacement.test.ts`), one fixture per rule:
  - plant fully on a 0.35 m podium → level = podium;
  - straddling → LOW;
  - two curtain fragments on one window → bound, one run, width = window + 2 × overhang;
  - curtain with no opening → `NO_OPENING`;
  - duplicate chandeliers 0.2 m apart → the larger one is kept;
  - AC at the 0.5 m width bound → `CLAMPED_W`;
  - full-height curtain → not clamped;
  - `userCorrected` / moved / hidden → no hint;
  - RoomPlan objects → never hinted.
- **Property test:** hints never move a non-DETECTOR object, are idempotent, and never change `room`.
- **Parity:** the `detectedSizes` table equals the mobile `markDefaults` behaviour (existing `detectedMarkSize` tests move
  with it).
- **Worker:**
  - LOW → `approximate` / never AUTO in all four `ROOM_MATCH_SIZE_AUTO_MODE`s;
  - R5 demotion;
  - curtain runs bound by opening;
  - depth axis excluded for DETECTOR in `passesSizeAuto` and in `fits` for upright classes;
  - golden test updated deliberately, with the diff reviewed.
- **Web:**
  - `buildMatchedItem` with a podium plant → placed on the podium, no `LEVEL_MISMATCH` (today's behaviour pinned first as a
    failing test);
  - curtain placed at the opening centre;
  - `planMatchApply` never touches edited objects.
- **Mobile (S2):**
  - `normalizeCapture` fills `captureQuality` from a v2 payload with score, n, surfaceId and a size that hits a bound;
  - old payloads → no field.
- **API (S2):** create keeps it, PATCH strips it, retype or move removes it, an unknown `v` parses.
- **Native (S3a):** Swift unit tests for the truncation filter (box at the edge → no size sample), the occlusion guard, and
  the depth promotion agreement rule. Log-only, so placement output does not change.
- **(rev 2) Native proxy (P1)**: new host targets `proxy` (`-Onone`) and `proxyopt` (`-O`, `KEYIF_HOST_OPTIMISED=1`) in
  `tests/run-host-tests.sh`.
  - Each target has an explicit source list (the `depth` list plus `RoomProxyBoxMath.swift`) and keeps
    `-warnings-as-errors`. Both are added to the default list.
  - Fixtures are **synthetic numeric depth only**. A test renders `RoomDepthMap`s by ray-casting analytic scenes from chosen
    camera poses: walls, floor, ceiling, boxes and cylinders, with seeded noise, confidence levels and dropouts.
  - Cases:
    - a 0.6 × 0.6 × 0.3 m radiator on a wall → standoff within 1 cm, w and h within 2 cm, all `measured`;
    - a box 0.5 × 0.4 × 0.9 m on the floor, seen only frontally → d `default`;
    - the same box with a 40° view spread → d `measured` within 3 cm, yaw within 5°;
    - the same box yawed 30° from the walls → hull yaw; at 8° → `wallSnap`;
    - a cylinder plant 0.5 m across → aspect < 1.25, wall yaw, d `default` with `defaultFrom: 'round'`;
    - a plant on a 0.35 m RoomPlan podium box → the podium's top-face samples are rejected and `baseAboveFloor` =
      0.35 ± 0.02;
    - a plant whose centre lies inside a loose RoomPlan box (a sideboard box larger than the furniture) → its canopy and pot
      samples are kept (face rule, not volume rule) and its bottom is measured;
    - a mirror and a 2 cm wall art piece, with samples behind the wall → all rejected (behind-wall and own-surface), the
      store stays under threshold, `src: 'ray'`, third axis = class constant `clamped`;
    - a rug and a flush spot → `ray`-only by construction;
    - a chandelier → drop within 3 cm, diameter within 5 %;
    - a chair occluding half of a plant → the near band drops it;
    - flying pixels at depth edges in a single frame → removed by the ≥ 2-frames rule;
    - store eviction at 97 clusters;
    - the voxel cap and coarsening;
    - the union of a wall merge through `leadOf`;
    - `proxyBox` absent or of the wrong type → off; decoding never fails.
  - **Budgets:** `proxyopt` asserts < 1.0 ms added per frame and fit ≤ 5 ms (§3.6.7). The memory test asserts ≤ 2.5 MB.
  - **Equivalence:** with every class off, the marks, `clusterMailbox` boxes, `clusters[]` rows (except the new `proxy`
    member) and `c4-golden` are unchanged.
- **(rev 2) P2:**
  - native: `detectorBox3d` returns `detectorClusterBox`'s value bit for bit when off or `ray`;
  - reseat keeps `baseAboveFloor` and rotates the yaw;
  - mobile: `normalizeCapture` with `box3d` → the podium y, no wall snap, measured d, `captureQuality.box: 'DEPTH'`; without
    `box3d` → output identical to today (golden);
  - worker: per-axis status rule in `fits`/`passesSizeAuto`.
- **Manual:** scan day per section 5 before and after S1, and after S3b. Evidence goes in the validation doc. **(rev 2)** The
  P1 build is the scan-day build (§3.6.9).

## 7. Slices

| Slice | Scope | Native rebuild | Schema |
|---|---|---|---|
| S1a | `detectedPlacement.ts`, the `detectedSizes` move, worker tiers, R5, curtain-opening runs, depth axis rule, web `buildMatchedItem` level and curtain | no | no |
| S1b | Editor box display at the hint pose (optional, owner Q6) | no | no |
| S2 | `captureQuality` v1: schema, normaliser, API create/strip | no (JS build) | additive optional |
| S0/S4 | Scan-day ground truth and `detectedAccuracyReport`, before S1 and after S3b | no | no |
| S3a | Native truncation, occlusion and depth promotion, curtain/opening, log-only. **(rev 2)** Depth promotion is dropped (superseded by P1); truncation and occlusion stay because they improve the `ray` fallback. | yes | no |
| S3b | Switch native estimates on after comparison | yes | no |
| **P1 (rev 2, mandatory)** | 3D proxy shadow: `RoomProxyBoxMath.swift` (sampler, stores, fit, rows), the generalised full-box pass, `DetectorMarkPlan.leadOf`, the `proxyBox` class flag (decoded, off), `clusters[].proxy` and `stats.proxy`, host targets `proxy`/`proxyopt`. Log-only. | yes | no |
| **P2 (rev 2, mandatory)** | Switch-on per class: `detectorBox3d` seam (M9-6 live boxes and mark output), `box3d` v1 in the mark JSON, reseat without the y override, the `normalizeCapture` `box3d` path, `captureQuality.box/baseYM`, the matcher per-axis rule, `proxyBox: true` per class in `detectorClasses.ts`. | yes (once); later classes are JS only | additive optional (S2 fields) |

**(rev 2) Dependency order.**
1. **M9-6 S0** (cached medians) goes first. P1 touches the same struct and file.
2. In parallel:
   - **M9-6 S1-core → S1-view → S3** ship the phone round with **today's 2-axis boxes**;
   - **7b S1a** and **S2** go ahead (no native change).
3. **7b P1** (+ S3a), on top of M9-6 S0. If it is ready, it rides in the M9-6 phone-round build; otherwise it goes in the
   next build. **P1 must be in the scan-day build.**
4. **Scan day** (S0/S4 with item 11) produces the per-class verdicts.
5. **7b P2:**
   - the native code and the JS path ship once;
   - classes are switched on per verdict, which is a JS change only.
   - P2 needs M9-6 S1-core (for the seam) and S2 (for `captureQuality`).
6. **S3b** as before.

## 8. Risks

- **Small, one-home sample.** The thresholds are reasoned, not fitted. The scan-day truth and the S3a log replace them.
- **Over-correction.** A plant beside a podium could be put on it. This is limited to whole-footprint inclusion; straddling
  means LOW.
- **A curtain bound to the wrong opening** on a wall with two windows. The larger overlap wins, and it stays CHOOSE (not AUTO)
  until truth exists.
- **More "Yaklaşık" and fewer AUTO.** This is intended. The `counts` show the shift and the owner sees it in the run.
- **Drift of the bounds table.** Covered by the parity test.
- **S2 field leaking into older clients.** The field is optional and unknown versions are ignored. Server-owned stripping
  follows the `AreaOrigin` precedent.
- **S3 changes live boxes.** M9-6 must use the same math. S3a is log-only so a regression is visible before it ships.
- **(rev 2) Few depth frames.**
  - At `fair` (most of a scan, §1.5) an object gets about 1 depth frame per second.
  - Fast walk-throughs may leave stores under 3 frames, which means `ray`.
  - Mitigation: the `measured` rate is reported per class, and owner PQ3 decides about a hint.
- **(rev 2) Floor third axis mostly `default`.**
  - Items seen only from the front cannot have a measured back.
  - This is reported honestly; it is not covered up with a prior. Round items use w as the fallback (still `default`).
- **(rev 2) World drift and relocalisation.**
  - Voxels are fixed world points. A RoomPlan re-alignment during the scan smears a store over two poses, and the box grows.
  - Mitigation: p3/p97 percentiles, the class maximum (`oversize` → `clamped`), and the existing fuse radius, which already
    splits clusters that jump.
  - *Not measurable before a phone test.*
- **(rev 2) Two objects in one cluster** (plants 0.6 m apart in the ground merge): the hull spans both. The class maximum
  sets `oversize`. The width falls back to `clamped`, and the matcher treats it as unmeasured for AUTO.
- **(rev 2) Cost on the phone.** The gate is on the Mac (< 1 ms per frame). The phone factor is assumed to be 2–3×.
  `stats.proxy.costMs` and `post` show it. The thermal policy halves the reads at `fair`.
- **(rev 2) Live box jumps at P2.** The first proxy fit can differ from the ray box by more than 50 %. M9-6 §5.3 snaps it with
  an opacity dip. A class whose fit keeps oscillating between `ray` and `depth` would flicker. To avoid that, a cluster that
  has switched to `depth` stays `depth` (latched) for the rest of the scan.
- **(rev 2) Crop framing differs from the live box** for switched-on classes, because the crop recorder keeps
  `detectorClusterBox` (consent scope). This is accepted and documented.
- **(rev 2) Mirror and glass false fits.** If behind-wall rejection fails, for example when the wall plane is off by more
  than ε, a reflection could feed the store. Mirror and wall-art classes are `ray`-only and never switch on, so this
  affects only the P1 log. A neighbouring class's store near a mirror is protected by the ≥ 2-frames rule and the C4
  evidence.

## 9. Open questions for the owner

- **Q1. Curtains with no window near them (22 of 48 in your scans).**
  - (a) Keep them as boxes, never automatic, marked "Yaklaşık". **(recommended)**
  - (b) Hide them as false detections.
  - (c) Ask in review "Bu perdenin arkasında pencere/balkon kapısı var mı?". If yes, bind the curtain to that wall. This also
    covers balcony-door curtains that R3 hides today.
- **Q2. Curtain width when the curtain is bound to a window.**
  - (a) Window width + 15 cm on each side. **(recommended)**
  - (b) Exactly the window width.
  - (c) The measured box width.
- **Q3. A detector floor item standing entirely on a raised area.**
  - (a) Assume it stands on the raised area. **(recommended; it is refused today)**
  - (b) Keep it on the floor and leave it to the user.
  - (c) Ask the user.
- **Q4. A floor item whose centre is inside a RoomPlan cabinet or table (for example a plant on a sideboard).**
  - (a) Keep it as a box until depth gives its real bottom (S3). **(recommended)**
  - (b) Put it on top of the cabinet or table now.
- **Q5. Where to enter the tape measurements.**
  - (a) A table in this window's Turkish test artifact; the orchestrator compares. **(recommended)**
  - (b) An "ölçü gir" field in the app (new UI).
  - (c) On paper; the orchestrator types them in.
- **Q6. Should the editor also show unedited detector boxes at the corrected pose (S1b)?**
  - (a) Yes, display only. **(recommended)**
  - (b) No, correct only when a product replaces the box.
- **Q7. Rule 7: detector boxes have no measured depth, so how should size-based automatic placement treat them?**
  - (a) Leave depth out of the size comparison. A detector object is never "exact-size AUTO"; in `fits` mode it may be
    placed as "en yakın ölçü" (`autoLoose`). **(recommended)**
  - (b) Keep today's behaviour, where the default depth is compared like a measured one, until scan day.
  - **(rev 2) Answered by the owner's requirement** (Owner answers): the proxy box is built (§3.6), and rule 7 (a) is the
    interim rule, generalised per axis. It is not asked again.
- **(rev 2) PQ1. What to show when an axis could not be measured (`default`), live and in the editor.**
  - (a) The same white box with the class default for that axis, live and in the editor. The editor's object detail says
    "derinlik tahmini" for such boxes. Matching ignores that axis. **(recommended)**
  - (b) Draw the unmeasured faces dashed live (a new M9-6 style), and the same in the editor.
  - (c) Do not save boxes with a `default` axis. Items would be lost.
- **(rev 2) PQ2. When a class is switched on.**
  - (a) After one scan day in your home with all measured items of the class within target. It is re-checked at the next
    home scan, and the class goes back to `ray` if it fails. **(recommended)**
  - (b) After two homes, like the C4 acceptance. This is slower.
- **(rev 2) PQ3. A hint to show large floor items from the side.**
  - (a) No hint in v1. The `measured` rate from the scan day decides. **(recommended)**
  - (b) A small chip "Yandan da göster" near a large floor item whose depth is still `default` after 5 s in view.
  - (c) Always, for every floor item.
- **(rev 2) PQ4. On the scan day, should test builds also draw the shadow proxy box?**
  - (a) No: only today's white box. The comparison comes from the log. **(recommended; two boxes would confuse the test)**
  - (b) Yes: a second, cyan box in DEBUG builds only.

## 10. Not verified

- The real detector error (along-wall position, bottom height, floor and ceiling xz, size) of any box. It is not stored, and
  wall and ceiling zeros are structural. It needs scan-day truth or the S3a log.
- Whether the 22 curtains without an opening are real.
- Whether the 2 m mirrors and the 0.97 m-tall hoods are merged boxes.
- The raised-area count used bounding rectangles, not `polygon` outlines.
- The behaviour of `resolveFloorPlacement` for those 9 plants was inferred from code (`matchPlacement.ts:79-93`) and not run.
  An S1 failing test pins it first.
- **(rev 2)** The phone's depth map size (only the 256×192 fixture exists, §1.5). It is logged in `stats.depth.width/height`
  of the next raw scan.

## 11. (rev 2) Unknown before a phone test

- The depth map resolution and the confidence distribution inside a RoomPlan session on the owner's phone.
- The share of high and medium confidence on the item classes: dark ACs, steel hoods, sheer curtains, foliage, glazed art.
- **The `measured` rate per axis and class** in a normal walk-through, especially the floor third axis.
- The real per-frame cost and the fit cost on the phone, and their thermal effect. The Mac gate assumes a 2–3× factor.
- How much RoomPlan re-alignment or ARKit relocalisation smears the stores during a scan.
- Flying-pixel magnitude at depth edges, and whether the 2-frame support rule is enough.
- Whether ε = 3 cm + 1 % of range is right: too small leaves wall or floor noise in the stores, and too large also eats
  the back of thin wall-standing items (a 10 cm radiator).
- Whether RoomPlan box faces are tight enough for the face rule: a loose box face could cut a plant's pot.
- Whether mirrors produce clean behind-wall rejection on real walls.
- The proxy accuracy itself against the tape (the §5 targets).

## Owner answers (2026-11-15, question dialog)

- **Q1 curtains with no opening nearby:** (c) ask in review whether a window or balcony door is behind the curtain.
- **Q2 width of a curtain bound to a window:** (a) window + 15 cm each side (orchestrator default, recommended option; the owner was told).
- **Q3 floor item entirely on a raised area:** (a) it stands on the raised area.
- **Q4 floor item whose centre is inside a RoomPlan box:** (a) keep as a box until depth gives its real bottom.
- **Q5 tape measurements:** (a) a table in this window's Turkish test artifact (orchestrator default; the owner was told).
- **Q7 depth of detector boxes:** the owner did not pick an option. His words: "ışın ile dedektör kutuların derinliğini ölçmese de proxy 3 boyutlu kutu yapabilmesi gerekiyor." Orchestrator's reading (told to the owner, to be corrected by him if wrong): the detector must produce a real 3D proxy box (all three axes measured) like RoomPlan's, even though the ray method cannot measure depth. So the native depth-based box (S3) is a requirement, not an optional later slice, and it must also feed the M9-6 live boxes. Until a box has a measured third axis, rule 7 (a) applies: the default depth is left out of size checks and the box is never exact-size AUTO.
- Q6 (show unedited boxes at the corrected pose) is not answered yet.
- **(rev 2) How rev 2 applies the Q7 requirement.** It is a requirement for every fused class. Where LiDAR cannot measure an
  axis, the box keeps the class fallback, and the axis is labelled `default`, not presented as measured (§3.6.4–3.6.5).
  PQ1–PQ4 (§9) are new and not answered yet.

## 12. Rev 2 changes

- §0: a summary bullet for the mandatory 3D proxy box.
- §1.5 (new): verified depth facts.
  - Depth is on in RoomPlan's session: measured, not configured.
  - Copy conditions; resolution not pinned.
  - Real tap rates; what B-shadow and C4 compute, and for which keys.
  - Today's box geometry; cost gates; constraints (cluster copies, merge maps, reseat y override, TV not boxed).
- §3.2 rule 7: Q7 answered; generalised to a per-axis status rule.
- §3.3 S2: `captureQuality.box` and `baseYM`; size statuses from `box3d`.
- §3.4 S3a item 3: superseded by the proxy box. The C4 depth facts are corrected (7 keys only, scalar size, front-surface
  point).
- §3.6 (new): the proxy box design.
  - Store, sampler, fit and status rules.
  - Third axis by anchor, and the failure cases.
  - `box3d` v1, reseat, the normaliser path, matcher, the M9-6 seam and the class switch.
  - Budgets, privacy and rollout.
- §4: the M9-6 and LV interactions for the proxy.
- §5: third-axis tape items (item 11, about 30 min in all); the P1 replay compare; per-class switch-on targets (all items
  within target).
- §6: host targets `proxy`/`proxyopt` with synthetic depth cases; P2 tests.
- §7: slices P1 and P2 and the dependency order with M9-6.
- §8: new risks.
- §9: Q7 marked answered; PQ1–PQ4 added.
- §10–11: new unknowns.
- Rev 2 follow-up (self-review):
  - items flat on their own surface are `ray`-only by construction and never switched on;
  - RoomPlan boxes reject samples near their faces, not their volume (owner Q4);
  - S2 statuses are per key (flat keys);
  - the view spread is a yaw spread;
  - a class switch ships with the next app build.
