# M9-7b: Detector box accuracy, from capture to editor placement

Status: draft rev 1 (2026-11-15), for architect review. No code yet.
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
}
```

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
3. **Depth-promoted position and size for FLOOR and CEILING.**
   - C4 already computes per-observation depth `point`, `size` and `topY` (`RoomDetectorMath.swift:1102-1153`).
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

## 4. Interactions

- **M9-6 live boxes.**
  - The live view draws `publishClusterBoxes` (`RoomDetector.swift:371-388`).
  - S3 changes go into the same cluster math, so the live box equals the saved box. M9-6 must not add its own snapping or
    sizing.
  - A LOW cluster (S3: fragment, few observations) may be drawn dashed. That is M9-6's choice; the flag comes from here.
  - S1 is editor-side and does not affect M9-6.
- **LV raised floors.**
  - S1 rule 1 replaces the fake `observedBaseY = 0` with the level under the footprint. S3 replaces it with a depth-observed
    base.
  - `LEVEL_MISMATCH` and `MATCH_LEVEL_TOLERANCE` keep their meaning, so a true contradiction is still refused.
  - Ceiling items keep `lowestCeilingOverFootprint` on apply.
  - The normaliser's flat `ceilingHeight − h` for boxes is left alone; S1b display may use the LV ceiling.
- **M9-1f surface lane and carriers.** SURFACE-first items are not touched. Rule 5 only flags FLOOR detector items that sit
  on a RoomPlan carrier. Moving them onto the carrier is S3 or later (Q4).
- **Matcher tiers.** LOW means `approximate` or KEEP and is never AUTO. The depth axis is excluded for DETECTOR objects.
  Photo AUTO (P1d tables) also requires quality OK.

## 5. Ground truth on scan day (cheap, about 20 minutes)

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

**Entry.**
- A table in the window's Turkish test artifact (owner Q5(a)), one row per item, holding the same numbers as above.
- The orchestrator exports the scanned room as owner via the existing room GET (read-only) and runs a pure compare
  function, `detectedAccuracyReport(room, truth)` in scene-engine with a unit test. Per item it gives:
  - |Δ along|, |Δ base height|, |Δ w|, |Δ h| in cm and %;
  - Δ yaw;
  - bound opening or not;
  - hint quality.
- The report goes into the validation doc. No photo is taken or stored for this.

**Acceptance targets** (p80 over the measured items of a class after S1 or S3; derived from what the matcher needs):

| Class group | Position | Size | Why |
|---|---|---|---|
| Wall items (art, mirror, radiator, AC, hood) | along ≤ 10 cm; base height ≤ 7 cm; flush and parallel exact | w ≤ 10 %; h ≤ 20 % | `fits` allows w ±15 % (4 cm floor) and h ±50 %. A 10 % box error keeps a correct product inside the fit band with a margin. |
| Curtains | run centre ≤ 10 cm of the opening centre; top at rod or ceiling ≤ 5 cm | run width ≤ 15 cm of rod width; 0 floating fragments | Width only (FLEX); the catalogue sells fixed widths |
| Ceiling (chandelier, spot) | xz ≤ 15 cm | diameter ≤ 15 %; drop ≤ 10 cm | Matched on w/h; the drop decides headroom |
| Floor upright (plant, heater) | xz ≤ 15 cm; level correct on every podium item | h ≤ 15 % | Level errors are refusals today |
| Rug | centre ≤ 15 cm | w, d ≤ 10 % | Flat: both axes measured |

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
- **Manual:** scan day per section 5 before and after S1, and after S3b. Evidence goes in the validation doc.

## 7. Slices

| Slice | Scope | Native rebuild | Schema |
|---|---|---|---|
| S1a | `detectedPlacement.ts`, the `detectedSizes` move, worker tiers, R5, curtain-opening runs, depth axis rule, web `buildMatchedItem` level and curtain | no | no |
| S1b | Editor box display at the hint pose (optional, owner Q6) | no | no |
| S2 | `captureQuality` v1: schema, normaliser, API create/strip | no (JS build) | additive optional |
| S0/S4 | Scan-day ground truth and `detectedAccuracyReport`, before S1 and after S3b | no | no |
| S3a | Native truncation, occlusion and depth promotion, curtain/opening, log-only | yes | no |
| S3b | Switch native estimates on after comparison | yes | no |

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

## 10. Not verified

- The real detector error (along-wall position, bottom height, floor and ceiling xz, size) of any box. It is not stored, and
  wall and ceiling zeros are structural. It needs scan-day truth or the S3a log.
- Whether the 22 curtains without an opening are real.
- Whether the 2 m mirrors and the 0.97 m-tall hoods are merged boxes.
- The raised-area count used bounding rectangles, not `polygon` outlines.
- The behaviour of `resolveFloorPlacement` for those 9 plants was inferred from code (`matchPlacement.ts:79-93`) and not run.
  An S1 failing test pins it first.

## Owner answers (2026-11-15, question dialog)

- **Q1 curtains with no opening nearby:** (c) ask in review whether a window or balcony door is behind the curtain.
- **Q2 width of a curtain bound to a window:** (a) window + 15 cm each side (orchestrator default, recommended option; the owner was told).
- **Q3 floor item entirely on a raised area:** (a) it stands on the raised area.
- **Q4 floor item whose centre is inside a RoomPlan box:** (a) keep as a box until depth gives its real bottom.
- **Q5 tape measurements:** (a) a table in this window's Turkish test artifact (orchestrator default; the owner was told).
- **Q7 depth of detector boxes:** the owner did not pick an option. His words: "ışın ile dedektör kutuların derinliğini ölçmese de proxy 3 boyutlu kutu yapabilmesi gerekiyor." Orchestrator's reading (told to the owner, to be corrected by him if wrong): the detector must produce a real 3D proxy box (all three axes measured) like RoomPlan's, even though the ray method cannot measure depth. So the native depth-based box (S3) is a requirement, not an optional later slice, and it must also feed the M9-6 live boxes. Until a box has a measured third axis, rule 7 (a) applies: the default depth is left out of size checks and the box is never exact-size AUTO.
- Q6 (show unedited boxes at the corrected pose) is not answered yet.
