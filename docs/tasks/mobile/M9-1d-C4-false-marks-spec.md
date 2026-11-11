# M9-1d C4: false mirror / chandelier / air-conditioner marks (spec, rev 2.5, 2026-11-11)

Status: rev 2.5 (section 13: chandelier/fan and vacuum/plant "Hangisi?" conflict groups, spotlight reflections L6, vacuum size L7); rev 2.3 (code review follow-ups, section 11); rev 2.2 (replay on the owner scan, live frame: L1 and A3 as written lost 622c and 06d9; rejects only on physical evidence, single-scan geometry demotes: L1 and A3 below, tier-low marks do not use the C4 key limits); rev 2.1 (architect re-review fixes: M6, L3 plantConflict, n >= 5 boundary); rev 2 after the architect review (3 BLOCK, 6 SHOULD, 3 NIT) and the owner's answers. Scope: on-device mark rules in
`apps/mobile/modules/capabilities/ios/` plus the replay tool. No model change; training notes are in section 9.

**Delivery decision (architect SHOULD 4):** C4 ships **logged only** first. Every new reason is computed next to the old one and
written to `clusters[].c4`; `wouldMark` and the marks stay unchanged. The switch is `settings.c4.enabled` (default false). C4 may
act only after it has been validated on at least 2 more homes or scans (section 8). Every threshold below is tagged:

- **[phys]**: physically motivated.
- **[1-scan]**: a single-point threshold fitted on this one scan.

## 1. Ground truth (owner, 2026-11-09)

Scan `~/m9-match-data/scans/salon2-1794253674862.json`; saved room `01a1c1dc-3c44-7142-85c8-f52c80a0115e` (`keyif_m9`).

| item | truth (owner) | mapped to this scan (processed frame) | evidence for the mapping |
|---|---|---|---|
| mirror | 1 large mirror; every other "mirror" detection is glass | cluster **n=91** (2.01×1.53) on wall C42A, salon west wall | section 2.1 |
| air conditioner | 1, **above the TV** | mark **06d9** n=7 at (5.54, 0.66, -5.05), 2.36 m above the floor | TV box at (5.2, -0.52, -4.89) on wall 886B. The balcony-door cluster c35a (n=25+13) is **false** |
| chandelier A | on the ceiling **just inside the entrance door** | mark **622c** n=9 at (0.00, 0.98, -0.63) | the west doors are on 883C at (-0.55, -0.92) and on E6D6 at (-0.06, 0.41). 622c sits 0.5–1.0 m inside them; its plane hit at t=38273 is (-0.17, 0.98, -0.49). `ceiling_fan` rays at t=38271–38273 and 38477–38479 converge on (-0.4..-0.7, ceiling, 0.06..0.38) |
| chandelier B | on the ceiling **over the dining table** | mark **7c12** n=5 at (3.23, 1.05, -3.25), plus the absorbed member at (3.24, -3.02) | RoomPlan table (2.73, -1.17, -2.41), 2.0×1.13. 7c12's kitchen-side ray (camera at (1.94, 1.19)) passes over the table. The ceiling hit overshoots by about 0.9 m when the box top sits about 0.2 m below the ceiling (section 2.2) |
| spotlights | 16 recessed | none | about 16 `spotlight` detections in the whole scan (4 logged); the 2 depth-valid ones are a wall fixture (section 2.2) |
| plants | 12 floor pots (mixed sizes), a tall plant in front of the TV, a plant left of the sofa facing the balcony glass, and a Christmas tree behind the coffee table between the two sofas at the end of the wall | 7 plant marks (keyLimit 16) | section 2.4 |

So the target for this scan is 1 mirror, 1 AC and 2 chandeliers (622c and 7c12, both of which **were** marked). The 4 other
chandelier marks are false:

- f9aa, 65eb and facc: the AC above the TV and its projections.
- f3bb: the top of the window wall (curtain box or rail).

The entry chandelier was neither missed nor merged. Rev 1's rules would have **wrongly removed it**: its depth reads as flush (it
is likely crystal, or the depth hits the canopy), and some of its depth points lie 0.1 m outside the polygon (fit RMS 0.62 m).
That is the failure the architect's BLOCK 3 predicted.

## 2. What the data shows

Data limits:

- **Rows are thinned.** The file keeps 981 of 3,932 detection rows and 323 of about 2,366 depth observations. Observation rows
  are about a 1-in-8 frame sample, so every share below comes from the sample. The replay must report gates as **undecidable**
  when the sample is too thin (section 8).
- **Box coordinates are sensor-normalised.** Back-projecting logged observations gives a median ray-to-depth-point error of
  0.026 m with that mapping, against 0.75 m or more for any other mapping.
- **Two frames, small offset.** The analysis below uses processed (fitted) points against processed walls, so both sit in one
  frame. The device gates run in the live frame against `liveWalls`. Fit RMS is 0.62 m, so live and final walls can differ by
  more than the 0.2–0.4 m gates (NIT 11).

### 2.1 Mirror vs glass

Behind-ness is measured **along the ray**: `d − t_hit`, where `t_hit` is the range at which the observation ray crosses a live
wall segment (`rules/refl.py`).

| logged mirror observations | along-ray behind the crossed wall | where the point lands | reading |
|---|---|---|---|
| n=91 on C42A (6 logged): 4 with validShare 0.00 (invalid); 5 valid points behind C42A | 2.5–4.0 m (crossing at u = 0.42–0.58, mid-wall) | mirrored across C42A, the images land at (2.46–3.83, -7.1..-7.7), within 0–0.2 m of balcony wall 6CC2 (a room surface) | **mirror**: the reflected path of the opposite wall. The architect worried about the `beyondWall` track at (-1.59, 0.03, -8.8). Along the ray it lies behind the middle of C42A, not beyond the end wall; the nearest-wall distance was misleading |
| window/door glass on 6CC2 (opening-vetoed) | mostly 0.20–0.38; one point 1.01; **one 4.25 m (through the glass to outside)** | images also fall inside the room | this confirms the architect: clear glass can read through, so behind-ness alone is not enough |
| open openings FBEC, BD5F, A5A8 | 0.64–1.6; FBEC once 6.9 | images inside the room | see-through openings |
| n=64 on 2418 (12 logged) | 0 behind; 11 valid at 0.30–0.40 m **in front** of the wall | – | glass-front tall cabinet (RoomPlan storage 0.98×2.48) |
| n=12 on 202D/091F | 1 logged at 0.29 in front; track `offWallM` 0.394 | – | upper-cabinet glass fronts |
| n=43 `keyLimit` on 886B | in front (0.41) | – | the TV; only keyLimit 3 stopped it |

Conclusions:

1. Invalid depth is **not** evidence on its own. Dark or sunlit glass and screens also read invalid.
2. Reflection evidence = valid samples behind the wall, **not inside any live opening**, whose mirror image across the wall lands
   within 0.3 m of a room surface (a wall, the floor, the ceiling or a RoomPlan box) **[phys]**.

   This test is necessary, not sufficient. In a small room a random through-glass point can also mirror onto a surface. One here
   did: (2.17, -12.1) mirrored to within 0.29 m of wall 02FC. So the test needs a share and at least 2 views (section 4.1).
3. The share must be computed over the **ROI samples** (the strided depth reads inside the box). The near-mode p20 statistic
   hides behind-wall samples when any foreground is present. The logged scalars cannot give this share: a device counter is
   needed (section 4.0).

### 2.2 Ceiling lights: box-top anchoring and what the clusters are

The old path anchors CEILING classes at the **box top** (`RoomDetectorGeometry.sensorAnchor` uses upright `box.minY`). Every logged
`plane` point reproduces from sensor x-min to 0.008–0.05 m. A fixture whose box top touches the ceiling (canopy visible) is
therefore placed correctly.

The ceiling hit overshoots, away from the camera, by H/(H−g), where g is the gap between the ceiling and the box top. With H ≈
1.0–1.4 m and g = 0.2 m that is +15–25 %. Rev 1's "+55 % for a 0.5 m drop" used box centres, which is wrong for this code
(NIT 12).

| mark | n | plane position | horizontal distance to nearest wall | truth | why |
|---|---|---|---|---|---|
| 622c | 9 | 0.00, -0.63 | 0.61 m | **chandelier A (entry)** | see section 1 |
| 7c12 | 5 (+1 absorbed) | 3.23, -3.25 | 1.72 m | **chandelier B (dining)** | see section 1 |
| f9aa | 17 | 5.24, -4.65 | 0.21 m (886B) | AC above the TV | depth point (5.17, 0.48, -4.30), 0.17 m from the wall; the AC track (5.26, 0.60, -4.59) is 0.4 m away; `ceiling_fan` also fires here |
| 65eb | 20 | 4.96, -3.60 | 0.17 m | AC above the TV (second viewpoint) | the box top of the AC (about 0.2 m below the ceiling), seen from about 3 m, projects 1 m along the wall |
| facc | 4 | 6.03, -6.45 | 0.03 m | AC or curtain top | a curtain mark (5.90, -6.12) lies 0.35 m away |
| f3bb | 9 | 4.14, -7.65 | 0.45 m (6CC2) | curtain box or rail on the window wall | depth hang 0.01, 0.17 m from the wall; a curtain mark (n=95) at (4.45, -7.09) reaches the ceiling |

Every chandelier track has views = 1. That comes from the per-viewpoint split of clusters and tracks, not from a lack of
viewpoints, so a "located" condition (depth or triangulation) rarely holds (BLOCK 3).

Spotlights: there are about 16 detections in 507 frames (4 logged) for 16 recessed spots. The 2 depth-valid ones sit at
(-0.24..-0.37, 0.71–0.73, -4.8..-4.9), 0.1 m from C42A at 2.4 m height: a wall fixture. **16 spots cannot be reached from this
scan.**

The 5-view eye-level depth track at (4.53, -0.13, -6.09) has **no cluster** (its old match is an n=1 cluster 1.23 m away). It sits
1.4–1.65 m above the floor, 0.3 m from the plant cluster n=90 at (4.67, -5.82). It is the **tall plant in front of the TV**
(foliage), not a chandelier (section 2.4). The Christmas tree is in the far west corner, so it does not explain this track.

### 2.3 Air conditioners

| cluster | n | truth | evidence |
|---|---|---|---|
| 06d9 (mark) | 7 | **real** (above the TV) | 3 views, spread 53.7°, triangulated residual 0.011, 0.07 m in front of the wall, 2.36 m above the floor |
| f431 (mark) | 7 | false | the same spot is a mirror cluster n=19 and an AC `tiny` cluster n=5; track residual 0.40 (> 2 × 0.188) |
| 30e8 (mark) | 3 | false | at (0.30, 0.10, -7.31), the far west corner: the Christmas tree top. A chandelier depth point (0.39, 0.33, -7.39) and a spotlight track (0.46, 0.68, -7.84) there are probably the tree's lights |
| c35a/… `opening` | 25+13 | **false** (owner) | depth agreed from 3 viewpoints at the wall plane, but there is no AC there. The `glassProne` opening rule was right (NIT 10 resolved: keep it) |

### 2.4 Plants (owner answer 3)

The plant clusters (processed frame) are:

- **Eligible (7 marks):** 3f55 n=40 (5.59, -5.51); 1b8e n=20 (4.73, -6.63); e5ed n=9 (5.83, -6.91); 4847 n=6 (4.69, -7.27);
  db57 n=5 (1.50, -6.46); 9481 n=4 (1.01, -5.11); 27c6 n=3 (0.63, -1.63).
- **Not marked:** n=90 at (4.67, -5.82) was `duplicate`; three more (n=51, 10, 7) were absorbed by the ground merge.

Reading:

- The salon's south-east corner (x 4.6–5.9, z -5.3..-7.3), between the TV and the balcony door, holds 8 clusters with n = 90, 51,
  40, 20, 10, 9, 7, 6. They became 4 marks, and the biggest cluster, n=90, was lost as a `duplicate`. The 12 pots are most likely
  grouped here. Floor detections fuse within `detectorClusterRadius("floor") = 0.6` m **at fuse time**, so pots closer than about
  0.6 m share one cluster before any merge. Then `detectorMergeGroundClusters` (cap 1.5 m) and the `duplicate` radius join more.
  Raising `keyLimits["decor.plant"]` (16) changes nothing: the count is lost in clustering.
- The **tall plant in front of the TV** is n=90 (4.67, -5.82) and/or 3f55 (5.59, -5.51, inside the TV-unit box, tier low). Its
  foliage explains the eye-level 5-view track.
- The **plant left of the sofa that faces the balcony glass**: no confident mapping. Candidates are 9481 (1.01, -5.11) by the west
  sofa, or e5ed (5.83, -6.91) by the balcony door.
- The **Christmas tree** (end of wall C42A, by the coffee table (1.36, -7.16)): there is **no plant cluster**. db57 (1.50, -6.46)
  is inside the coffee-table box. The tree appears instead as the false AC 30e8, the chandelier point and the spotlight track
  (section 2.3).
- Implication: 15 plant objects against 7 marks is a clustering-resolution problem, not a limit problem. It is out of C4's
  scope. The follow-up is task **C5**: for `decor.plant`, use the depth bottom point (B-shadow) with a 0.35 m radius, and leave
  `groundMerge.caps["decor.plant"]` (1.5 m) for pots of one plant only, which needs depth. It should not be tuned before Part B
  placement is live.

## 3. Root causes

1. Mirror is decided by score and opening only, so every glossy or glazed plane is a candidate. keyLimit 3 hides the TV.
2. The ceiling-plane anchor is right for fixtures whose box top meets the ceiling, and wrong for wall-top objects: an AC, a
   curtain box, the top of a window wall. These project onto the ceiling a little way into the room, and from different
   viewpoints they spread along the wall.
3. Marks need only n ≥ 3 and never use views. The depth-shadow evidence never reaches `detectorMarkPlan`; the parent spec's
   B-shadow note (`M9-1d-roomplan-first-detector-spec.md`, about line 447, "nothing reads the shadow result") must be amended for
   C4 (SHOULD 8).

## 4. Rules (computed in phase 1, acting only when `settings.c4.enabled`)

### 4.0 Wiring and contracts

- **Cluster link.** `detectorFuse` returns the index of the cluster it fused into, and `RoomDepthCandidate` gains `clusterIndex`.
  `RoomDepthShadow.process` returns, per candidate, a `RoomDepthEvidenceSample`. `RoomDetector` adds it to
  `DetectorCluster.c4: DetectorC4Evidence`.
- **Counters.** All counters are **unvetoed** (veto == nil) unless named `vetoed*`:
  - `obs`, `depthOk`, `invalid`, `vetoedObs`;
  - `roiSamples`, `roiBehind` (ROI samples whose along-ray depth is more than 0.3 m past the wall crossing, and not in an opening),
    `roiImageOnSurface`;
  - `frontOfWall` (valid near point 0.2 m or more in front);
  - the ceiling gap: the median of `ceilingLocal − topY`, where `topY` is the depth back-projection of the box top row;
  - `depthSizeMax` (median);
  - `views` (admitted with `roomDepthAdmitsView`, at most 8 rays kept) and `maxRayAngleDeg`.
- **Cost.** About 120 B per cluster in memory. The ROI test reuses the samples `roomDepthStat` already reads (at most 400), keeps at most 150 of
  them and only for the 4 best mirror candidates of a frame (rev 2.3), with the wall, its openings and the room prepared once per frame. Measured at
  -O on the host (8 mirror candidates, 256x192 raw + smoothed): +0.02 ms per frame (+0.04 ms uncapped; the first version cost +0.11 ms). The depth
  p50 2.8 ms and vote p50 3.5 ms budgets are unchanged.
- **Merging.** Evidence is summed when clusters merge: `detectorMergeWallBoxes`, `detectorMergeGroundClusters` and L2. Rays and
  views are unioned under the cap.
- **Serialisation.** Per-cluster counters only, at most 100 B each, for clusters with n ≥ 3 and only for the C4 keys. The file is
  already 960 KB against the 1 MB `detectorByteCeiling`. Rev 2.3: every C4 member is shed before any pre-existing member or row is thinned, in this order:
  the `clusters[].c4` rows, then `stats.c4`, then `settings.c4` (about 1.3 KB together); `stats.c4Dropped` records it.
- **Signature.** `detectorMarkPlan(_:manual:liveWalls:liveOpenings:keyLimits:limit:)` gains `ceiling: Float` and `floor: Float`
  (frozen live room, per-point local ceiling from the nearest wall top), plus `objects: [RoomColorObject]`.
- **Mark contract** (`RoomDetector.swift:350`): marks exist only for `reason == "eligible"`. C4 therefore **rejects** only via
  reasons and **demotes** via `tier = "low"` (the A1c mechanism; hidden by default per C2). Rev 2.3: the mark itself carries only `tier`; the
  `tierReasons` live in the log (`clusters[].c4.would.tierReasons`), not on the mark.
- **Relabel (not applied in rev 2.3; see section 11).** A relabelled light overwrites `entry`/`key` and also its `sizeOverride` and `positionOverride`, so the mark size
  matches the new key. It consumes the **target key's** keyLimit (the spotlight limit is shared), and its rank is scaled by 0.5,
  so it never outranks a native spotlight cluster.
- **Crops.** `publishClusterBoxes` still crops clusters that C4 would reject. Phase 2 must filter them (logged in phase 1).

### 4.1 Mirror (`decor.mirror`)

- **M1 reflection evidence [phys].** Require `roiBehind / roiSamples ≥ 0.3` [1-scan] over at least 3 unvetoed observations from at
  least 2 views, and `roiImageOnSurface / roiBehind ≥ 0.5` [phys; single point]. Invalid depth is ignored.

  The ROI share cannot be read from this file. That `0.3` is a placeholder until the device counters exist, and the replay will
  report it as undecidable.

  If M1 fails: **tier low**, `tierReasons += noReflection`. No rejection (BLOCK 1).
- **M2 storage overlap.** If the wall-local centre lies inside the wall-facing face of a RoomPlan `storage`, `refrigerator` or
  `oven` box (A1c growth 0.05 m), or at least 50 % of the valid near points are 0.2 m or more in front of the wall:
  - **reject** `glassFront` only when M1 FAILS (rev 2.3; it also rejected when M1 was undecidable, which the missing device counters make the common case);
  - with M1 passing or undecidable, keep the mark and demote it to tier low with `storageOverlap`.

  Mirrored wardrobe doors therefore survive (BLOCK 2; `bathroom.mirror_cabinet` → `aynali-dolap` exists for later). This scan:
  n=64 and n=12 have 0 behind samples, so they are rejected.
- **M3 screen [phys].** If the box overlaps a RoomPlan `television` on the same wall (centre inside, or IoU ≥ 0.3), the reason is
  `screen`.
- **M4 opening.** Unchanged (`glassProne` + `detectorInOpening`).
- **M5 one mirror per location.** A kept mirror blocks any other mirror on the same live wall whose box lies within 0.5 m.
- **M6 reflections (rev 2.1).** Only mirror clusters that survive M1-M3 and M5 (an M1 pass, or an M1 fail/undecidable kept at tier low) add
  their box to `mirrorBoxes`. A **rejected** mirror cluster (`glassFront`, `screen`, `opening`, M5 duplicate: glass doors, cabinet fronts, the TV)
  adds nothing and suppresses nothing, so a real `decor.wall_art` or AC on a cabinet front is no longer hidden. What a box suppresses (reason
  `reflection`): `decor.wall_art` and wall-anchored `climate.air_conditioner` clusters whose wall-local centre lies inside it on the same live wall.
  **Chandeliers are not suppressed by M6.** A chandelier cluster is a ceiling cluster with no wall-local position, so a wall-local box test is
  meaningless for it; a chandelier mirrored in a wall mirror is handled by the existing depth `reflection`/`beyondWall` verdict and by L3 (`tooLow`).
  (Decision: the rev 2 text "and also AC and chandelier" is narrowed to wall_art and wall-anchored AC.)
- `keyLimits["decor.mirror"]`: 3 → 2.
- B4 in `roomDepthVerdict` is amended to the M1 test, so that the shadow logs agree.

### 4.2 Ceiling lights (BLOCK 3)

Everything is measured against the **local ceiling**: the wall top nearest the point, from `liveWalls`, frozen at snapshot, since
ceilingY drifts by about 0.1 m during the scan. The gap `g = ceilingLocal − topY` comes from depth when at least 3 unvetoed
`depthOk` observations exist; otherwise it is unknown.

| condition | key (catalogue category) |
|---|---|
| g < 0.25 m and size ≤ 0.35 m | `lighting.spotlight` (`spot`) |
| g < 0.25 m and size > 0.35 m | `lighting.ceiling` (`plafonyer`) **unless** the detector class is `chandelier`/`pendant_light` with n ≥ 5: then keep `lighting.chandelier` (`avize-sarkit`) with `tierReasons += flushReading`. Crystal or flush-mount chandeliers read g ≈ 0 (chandelier A, 622c) |
| g ≥ 0.25 m | `lighting.chandelier` |
| g unknown | keep the detected key; `tierReasons += unlocated` (rev 2.3: logged only, it does not demote) |

There is no dead zone: one 0.25 m threshold [phys; single point] replaces rev 1's 0.12/0.25. `lighting.track` (`ray-spot`) and
`lighting.led_strip` (`led-serit`) are never produced by relabelling.

- **L1 wall-top fixture [phys + 1-scan].** A ceiling-light cluster whose plane position lies within 0.5 m of a wall [1-scan: false
  0.03–0.45, true 0.61/1.72] **and** within 1.2 m horizontally of a wall-anchored AC or curtain cluster (n ≥ 3) whose top lies
  within 0.35 m of the local ceiling is `wallFixture` and **tier low** (rev 2.2: never a reject; the 0.5 m / 1.2 m thresholds are [1-scan] and in the live frame the entry chandelier 622c lies 0.42 m from a live wall and 0.79 m from a curtain, which a reject would have lost). This scan: f9aa (AC 0.4 m), 65eb (AC track 1.0 m), facc
  (curtain 0.35 m), f3bb (curtain 0.6 m).

  Without such a neighbour the cluster only gets `tierReasons += nearWall`. A real pendant near a wall is rare but possible, so it
  is demoted, not rejected.
- **L2 duplicate merge (SHOULD 5).** Two same-key ceiling clusters of `lighting.chandelier`, `lighting.spotlight` or `lighting.ceiling` (the light keys;
  any other ceiling class, and an undecidable gate on it, merges by the old rules, rev 2.3) merge only when all of these hold:
  - each has at least 2 views;
  - their best ray pair meets within 0.35 m at an angle of at least 15°;
  - the meeting point lies between floor + 1.2 m and the local ceiling.

  Two clusters that are **both** located and more than 0.6 m apart never merge. The lead keeps its id (rev 2.3: there is no `mergedInto`
  member; the lead's row carries the worst pair state as `c4.would.l2`).

  This scan: no ceiling pair qualifies, because every cluster has 1 view. The f9aa/65eb pair is handled by L1 instead.
- **L3 evidence.**
  - A chandelier mark needs n ≥ 5 [1-scan-assisted; was 3]. With n of 3–4 the result is tier low, `fewObservations`.
  - A depth or triangulated point lower than `tooLowBelowCeilingM` (1.6) is rejected `tooLow`.
  - A depth or triangulated point within 0.6 m horizontally of a floor `decor.plant` cluster whose top reaches it is **tier low**
    (`tierReasons += plantConflict`) [phys], never rejected (rev 2.1): plant clustering is unresolved until C5, so a rejection could drop a
    real lamp. It covers the eye-level track (n=90 plant, 0.3 m).
- **L4 spot repetition.** If 3 or more clusters (old reason `eligible`) relabel to `lighting.spotlight` in one room, they get tier high; a lone one gets
  tier low. Rev 2.3: logged only (`l4`, `loneSpot`), even when C4 is enabled; relabel and L4 act together in a later step.
- `keyLimits["lighting.chandelier"]`: default 6 → 3.
- **Key limits and tier (rev 2.2).** The C4 limits (mirror 2, chandelier 3, AC 2) count only marks that stay visible; tier-low marks (hidden by
  default, C2) keep the scan's own limit separately. Otherwise a demoted neighbour of higher rank would push a real mark out of the capped slots.

### 4.3 Air conditioner (`climate.air_conditioner`)

- **A1** n ≥ 5 [1-scan-assisted: real 7, false 7/3]. With n of 3–4: tier low.
- **A2** Depth evidence from at least 3 views, spread ≥ 20°, and residual ≤ 2 × the limit (the existing B-shadow gates) [phys].
  Otherwise tier low, `unverified`.
- **A3** If a `mirror` cluster that **survives M1-M3 and M5** (the same set that feeds `mirrorBoxes` in M6) or a `painting_frame` cluster
  on the same wall within 0.5 m has n ≥ the AC's n, the reason is `glassConflict` [phys]. Rev 2.2: a rejected mirror (`screen`,
  `glassFront`, `duplicate`) never conflicts an AC; the TV read as a mirror (n=43) would otherwise have killed the AC above it.
- **A4** A centre lower than 1.6 m above the floor gets tier low.
- The `glassProne` opening rule is **kept**: the owner confirmed the balcony-door cluster is false.
- `keyLimits["climate.air_conditioner"]`: 4 → 2.

## 5. Predicted outcome (would-mark, phase 1 log) — CIRCULAR

These thresholds were fitted on this scan and are scored on the same scan, so this is not a validation (SHOULD 9).

| key | before | C4 would-mark | truth | result |
|---|---|---|---|---|
| decor.mirror | 3 (2 saved) | 1 (n=91; M1 tier depends on the device ROI counter) | 1 | n=64/n=12 `glassFront` once M1 fails on device counters (rev 2.3: while M1 is undecidable, as in a replay of this scan, they are hidden tier low `storageOverlap`; the visible mirrors stay n=91 and one extra), TV `screen` |
| lighting.chandelier | 6 | 2 (622c with `flushReading`, `nearWall`?; 7c12) | 2 | f9aa/65eb/facc/f3bb tier low (`wallFixture` / `nearWall`, rev 2.2: kept as hidden marks, not rejected). **7c12 has n=5 (+1 absorbed) and sits exactly on the L3 `n >= 5` boundary**: one observation fewer and it would be tier low `fewObservations`. The `>= 5` threshold is fitted on this scan [1-scan] and the boundary case is the first thing the 2-home acceptance must test |
| lighting.spotlight | 0 | 0 | 16 | not reachable (section 9) |
| climate.air_conditioner | 3 | 1 (06d9) | 1 | f431 `glassConflict`; 30e8 tier low (n=3) |
| decor.plant | 7 | 7 (unchanged) | 15 | C5 follow-up |

## 6. Most likely real marks (now confirmed by the owner)

- Mirror n=91 (C42A).
- AC 06d9 (above the TV).
- Chandeliers 622c (entry) and 7c12 (dining; its position overshoots about 0.9 m to the south-east of the table).

## 7. Interaction notes

- The 5-view track at (4.53, -0.13, -6.09) is plant foliage. Under C4 it is demoted to tier low by `plantConflict` (rev 2.1: never rejected until C5).
- 7c12's position error (box-top gap) remains in phase 1. Part B depth or triangulation fixes it once the cluster has 2 or more
  views.

## 8. Replay and validation (SHOULD 9, NIT 11)

- `tools/m9-replay/replay.py` reads `poses`, `observations`, `depthTracks`, `liveWalls`, `camera` and `clusters[].c4`. It
  replays the gates **in the live frame from `liveWalls`**, not the fitted frame.
- Each gate is reported as pass, fail or **undecidable**. A gate is undecidable when it needs ROI shares, or when fewer than 3
  logged observations support it: the observation rows are a 1-in-8 frame sample.
- **Golden fixtures are shared** between Swift (`RoomDetectorTests`) and Python (`test_replay.py`), one JSON file per case:
  - M1 behind+image, M1 through-glass, invalid-only;
  - M2 cabinet, M2 mirrored wardrobe;
  - M3 TV;
  - L1 AC-top, L1 curtain-top;
  - L2 two real chandeliers 1.0 m apart (must not merge);
  - the flush crystal chandelier;
  - spot relabel with a shared limit;
  - A2, A3;
  - rev 2.3 boundaries (Swift Float and Python float64 must agree; ceiling 2.75 m and the tops are binary-exact): chandelier n = 5 vs 4, AC n = 5 vs 4, the
    ceiling drop 0.251 / 0.250 / 0.249 m, the M1 shares 0.299 / 0.300 / 0.301 (1000 ROI samples) and image 0.500 / 0.497, M2 with M1 undecidable.
  The number of fixture files is asserted exactly on both sides (23: `expectedFixtureCount` in `RoomC4Tests.swift`, `EXPECTED_FIXTURES` in `test_replay.py`).
  The 0.3 m "behind" and 0.2 m "front" thresholds of the ROI samples are Swift-only (the replay reads the counters) and are tested at +-1e-3 m in
  `RoomDepthShadowTests.swift`.
- Neutrality tests (rev 2.3): every marking case of `RoomDetectorTests.swift` also runs with a disabled non-nil C4 context and all reasons and all cluster
  fields must equal the no-context result; the snapshot `clusters` rows with the `c4` members stripped equal `tests/c4-golden/pre-c4-rows.json`, produced by
  the pre-C4 code (`tests/c4-golden/regen.sh`).
- Acceptance before `c4.enabled = true`: at least 2 further homes or scans with owner truth. Each C4 reason must match the truth
  on 90 % or more of its clusters there, with **no real item lost**.

## 9. Detector-training session (separate)

- **Spotlights.** An 8 cm spot at 3 m is about 12 px in the 640 input, which is at YOLOX's stride-8 floor. Add recessed and
  surface downlights (lit and unlit), and use a 960 or larger ceiling crop.
- **Glass.** `glass_door` fired 0 times against 183 `mirror` rows. Add door, window and glazed-cabinet glass as positives and as
  mirror hard negatives.
- **Fixtures.** `ceiling_fan` fired 30 times on the AC and the entry chandelier, and `pendant_light` and `floor_lamp` never fired.
  Add hard negatives for an AC vs a chandelier, plus crystal-chandelier positives.
- **Plants.** Add a Christmas tree (the tree was read as AC, chandelier and spot) and dense pot groups.

## 10. Open questions

- Q1: Is the plant "left of the sofa facing the balcony glass" by the west sofa (1.0, -5.1) or by the balcony door (5.8, -6.9)?
- Q2: Is the entry chandelier crystal, or flush-mounted? This confirms the `flushReading` branch.
- Q3: Why did the n=64 mirror not reach the saved room (an editor-side drop)?

## 11. Rev 2.3 (2026-11-10): code review follow-ups

C4 stays logged only (`c4Enabled` false, not wired to JS). What changed after the review of ad492e1e:

- **Relabel and L4 tier-high stay logged.** Spec 4.0's full relabel (overwrite key, size, position; consume the target key's limit) is a later step. Enabling
  C4 changes: the C4 rejects, tier low for non-informational tier reasons, the key limits (mirror 2, chandelier 3, AC 2, visible marks only) and the L2
  merge gate for same-key light clusters. It does not change any key, and it cannot demote a small chandelier as a "spot": `loneSpot`, `flushReading` and
  `unlocated` are informational (recorded in `tierReasons`, never demoting).
- **`unlocated`** (a ceiling light without 3 depth-valid observations) is a logged reason only; most lights have views = 1 and would otherwise all be tier low.
- **M2**: `glassFront` only when M1 fails; M1 undecidable gives tier low `storageOverlap` (replay and fixtures mirror it).
- **L2** is restricted to same-key `lighting.chandelier` / `lighting.spotlight` / `lighting.ceiling` clusters.
- **Mirror image on a floor or ceiling** (`roiImage`) counts only inside the footprint (the floor polygon when the host has it, else the wall centre lines) or within
  0.3 m of its edge, so a through-glass terrace floor or the sky no longer counts. Walls and RoomPlan boxes are unchanged.
- **ROI cost**: at most 4 mirror candidates per frame and 150 reads per candidate, picked by a coprime golden-ratio stride (no repeated image columns).
- **`lighting.track`** is not a C4 key (it had no verdict branch).
- **L4** parity: Swift and Python count only relabelled spots whose old reason is `eligible`.
- **JSON margin**: all C4 members are shed (rows, `stats.c4`, `settings.c4`) before any older member is thinned.
- **Log**: no `mergedInto` member; `tierReasons` are in the log, not on the mark.

## 12. Rev 2.4 (2026-11-10): salon3 findings (A3 needs M1, M3 reaches a TV standing in front of the wall)

Still logged only (`c4Enabled` false). Swift (`DetectorC4`, `detectorC4ScreenOverlap`, `detectorMarkPlan`) and the Python port (`tools/m9-replay/c4.py`) change together.

- **A3 (glassConflict) needs an M1 pass.** The set of mirrors that can conflict a wall AC (`keptMirrors`) is now "survived M1-M3 and M5 **and** M1 = `pass`". A mirror
  whose M1 is `undecidable` (all its observations vetoed, or no counters in a pre-C4 scan) or `fail` no longer rejects an AC; `painting_frame` is unchanged.
  M6 (one kept mirror suppresses reflections) keeps its own set (`c4Mirrors`) and is unchanged.
- **M3 root cause on salon3.** The false mirror `9a1cebf9` (centre inside the TV rectangle on the wall, IoU 0.28) was never compared with the TV, because the
  TV's nearest corner is 0.305 m from the wall plane and M3 skipped any TV further than `screenPlaneM` = 0.3 m. The TV stands on a console in front of the wall.
- **M3 widening.** New constants (named in both ports, logged in `settings.c4.m3`): `screenWallM` / `SCREEN_WALL_M` = 0.5 m (TV-to-plane tolerance) and
  `screenMarginM` / `SCREEN_MARGIN` = 0.15 m (a mirror-class rectangle that touches, overlaps or lies within 0.15 m of the TV rectangle fails M3 with `screen`).
  `screenPlaneM` (0.3) stays the on-surface radius of the depth shadow and of the replay's `on_surface`. Both new values are [1-scan] placeholders.
- **Accepted tradeoff.** The 0.15 m `SCREEN_MARGIN` also makes a real frame or mirror within 15 cm of a television count as a screen (`screen` reject). One scan cannot separate the two; revisit with more homes before `c4.enabled`.
- **Fixtures** (23 -> 25): `ac-a3-a4` now gives the mirror an M1 pass (AC still `glassConflict`), new `ac-a3-undecidable-mirror` (AC kept) and `m3-tv-margin` (TV 0.41 m in
  front of the wall, mirror 0.1 m beyond its edge fails M3, a mirror 2.1 m away is kept). `c4-golden/pre-c4-rows.json` neutrality is unchanged.
  `RoomC4Tests` byte-cap test: the "partial block" padding is now searched in a window around the bisection result (its padding was not monotonic and the two new
  settings keys moved the bisection onto an unreachable overshoot).
- **Two scans (replay C4 per-cluster rows).**
  - salon2 (no counters): identical before and after: AC `06d9` kept, mirror `bf51` kept, chandeliers `622c` and `7c12` kept (tier low `wallFixture` for `622c`); false ACs `f431`, `30e8` still `glassConflict`.
  - salon3 (first pass): mirror `9a1cebf9` `eligible` -> `screen` (M3 fail); mirror `78c51184` kept (M1 pass); chandeliers `4c82`, `40d9` unchanged. The AC `34bed607` was still
    `glassConflict` because of two `painting_frame` neighbours; fixed below.

### 12.1 A3 picture-frame neighbours

A `painting_frame` neighbour (same wall, within 0.5 m, n >= the AC's) no longer conflicts an AC when (a) it is a screen overlap (`detectorC4ScreenOverlap`: the television read as a
painting, salon3 `e31f3266`), or (b) its rectangle has IoU >= `paintingTwinIoU` / `PAINTING_TWIN_IOU` = 0.5 with a mirror cluster that C4 rejected (any reject except the M5 `duplicate`, whose
twin is a kept mirror): the same false object, a cabinet front (salon3 `8655b769` / `51838f88`). Mirrors are visited first, so the rejected set is complete when an AC is evaluated.
A plain picture frame still conflicts. Fixtures: `ac-a3-painting-conflict`, `ac-a3-painting-screen`, `ac-a3-painting-twin`.

### 12.2 Mirrors that are not on a wall

Root cause of the salon3 mirror count 2 -> 3: `71235d45` (n=5) and `19e82486` (n=4) are mirror clusters with `surface: floor` (a floor-standing reading, no wall hit). The mirror verdict branch needs a
wall hit, so they got no gate at all (`gates {}`), no M1/M2/M3, and took the key-limit slots freed by `9a1cebf9`. Rule: a mirror verdict without a live wall gets M1 `undecidable` and
tier low `noWall` (never rejected, so a real standing mirror is still listed, hidden by default). A wall mirror with M1 `undecidable` is unchanged (salon2 `bf51` stays visible).
Fixture: `m-no-wall`. Fixtures are now 29 (Swift and Python assert the same count).

### 12.3 Two scans after 12.1 and 12.2

- salon2 (no counters), unchanged: AC `06d9` kept, mirror `bf51` kept (visible), chandeliers `622c` (tier low `wallFixture`) and `7c12` kept; mirror table 5 after / 3 tier low as before; false ACs `f431`, `30e8` still `glassConflict`.
- salon3: AC `34bed607` -> `eligible`, tier low `unverified` (A2 fail), A3 pass (the table still lists it as "real lost" only because its old reason is `duplicate`); mirror `78c51184` the only visible mirror, `9a1cebf9` `screen`,
  `11133d1b` tier low `storageOverlap`, `71235d45` and `19e82486` tier low `noWall` (4 after, 3 tier low, 1 visible); chandeliers `4c82`, `40d9` kept (tier low).

### 12.4 Negative-branch fixtures (review)

Fixtures are now 35: `m3-tv-far` (TV 0.61 m from the wall plane does not reject), `m3-tv-touch` (rectangle gap 0: shared edge and a 0.15 m overlap both reject), `ac-a3-painting-offset`
(IoU 0.18 with the rejected mirror still conflicts), `ac-a3-painting-dup-twin` (twin of an M5 duplicate still conflicts), `ac-a3-painting-other-wall` (rejected mirror on another wall still conflicts),
`m-no-live-wall` (wall hit whose identifier is not a UUID, so no live wall: tier low `noWall`; the Python port applies the same UUID test, and the scan-evaluation tests now use UUID wall ids).

## 13. Rev 2.5 (2026-11-11): salon5 findings (chandelier read as a fan, reflected spots, a 2 m "vacuum")

Still logged only (`c4Enabled` false). Swift (`DetectorC4`, `detectorC4Verdict`, `detectorC4Conflicts`, `detectorC4ReflectionRule`) and Python (`tools/m9-replay/c4.py`) change together; all values are [1-scan] placeholders.
New keys in `DetectorC4.keys` / `C4_KEYS`: `climate.ceiling_fan` (L5 only) and `lighting.track` (L6 only); neither is a `lightKeys` member, so L1-L4 and the L2 merge gate never apply. L7 is gated by class (`vacuum_cleaner`, `robot_vacuum`), not by the whole `appliances` key.

### 13.1 L5 / L7b: "Hangisi?" conflict groups (owner decision 2026-11-11: never silently drop one)

Two candidates of different classes at the same spot stay **both** candidate marks. Nothing is rejected, no tier changes. Computed after the mark loop among clusters whose final reason is `eligible`.
- **L5 `fanChandelierTwin`**: a `lighting.chandelier` and a `climate.ceiling_fan` ceiling cluster (n >= 3 each) whose footprints (`detectorFootprint`, size.x squared) have IoU >= 0.5 **or** whose centres are within 0.4 m.
  Default preselection: the chandelier, unless the fan has >= 2x its observations (`fanDominance`). Rationale: a fan is rarer than a chandelier in the owner's homes, and the same object is detected as both; only a clearly stronger fan reading overrides.
- **L7b `vacuumPlant`**: a `vacuum_cleaner` / `robot_vacuum` floor cluster that L7 finds implausibly tall (height > 1.4 m) and a `decor.plant` floor cluster (n >= 3) whose centre is within 0.8 m or whose footprints overlap. Default: the plant. A plausible-height vacuum next to a plant is no conflict.
- Pairs join into groups (connected components). A member is `preferred` when it wins every pair it is in. Group id: `cg-` + the members' first 8 `clusterId` characters, sorted, joined by `-` (stable for a scan).
- **Output (additive, optional; only when `c4Enabled`)**: the same object on the detected mark (`RoomMark.json`, native mark output) and on the `clusters[]` row of the raw-scan block:

```json
"conflict": {
  "rule": "fanChandelierTwin",
  "group": "cg-0feb5074-2d6b47f7",
  "default": true,
  "alternatives": [ { "key": "climate.ceiling_fan", "cls": "ceiling_fan", "clusterId": "0feb5074-...", "n": 44 } ]
}
```
  `rule` is `fanChandelierTwin` or `vacuumPlant`; `default` is true on the preselected member; `alternatives` lists the other members of the group (key, cls, clusterId, n), at least one. The review UI (another step, no `apps/mobile/src` change here) asks "Hangisi?" with the member and its alternatives and keeps the group together until answered. When logged only, the verdict row `clusters[].c4.would.conflict` = `{rule, default}` and gate `L5` / `L7b` = `conflict`; marks carry no field.
- Python: `c4.conflicts()`; scan mode takes only old `eligible` clusters as members (Swift: the final reason). A key-limited chandelier (C4 limit 3) is no member, in both ports.
- Fixtures `l5-conflict-groups`, `l5-boundary-apart` (>= 2x boundary, IoU branch with centres 0.6 m apart, 1.2 m apart = no group, lone fan) and `l7-vacuum-plant` (group and non-group cases); `expect.conflictDefault` and `conflictGroups` are asserted by Swift and Python.

### 13.2 L6 spotlight / light reflections

A ceiling light (`lighting.spotlight`, `lighting.chandelier`, `lighting.ceiling` = linear / troffer / led panel / ceiling light, and `lighting.track`) with a located depth point (`summary.point`, >= 3 observations) lying more than 0.05 m outside the **closed** footprint is rejected as `reflection` (gate `L6`).
The depth shadow's verdicts `outside` and `beyondWall` are both "point outside the footprint"; `beyondWall` only adds the camera ray, which the summary does not carry, so they are one reject here. Horizontal (x, z) test only.
Footprint: the live floor polygon (`DetectorC4Context.footprint`) on the device; the wall centre lines when >= 3 usable walls exist (the replay, and the device fallback); fewer is `undecidable` (an open segment would call every point outside). Without a point or with < 3 observations: `undecidable`, nothing changes.
Fixtures `l6-reflection` (spot, chandelier, track, linear outside; 0.03 m outside stays; no evidence / 2 observations undecidable) and `l6-open-room`.
**Not effective on salon5**: LiDAR returns the glass surface, so most reflected spots have an in-room depth point; the logged `outside` / `beyondWall` tracks are either sub-tracks of a cluster whose main track is inside (`0991b7a9`: 22-point track inside, 10-point track beyond the wall) or belong to clusters the old rules already dropped (`e0dfc3ac` tiny, `4ad292e8` observations). The rule is not tuned to make it fire.
`stats.reflectionRejected` counts the new rejects too (same reason string).

### 13.3 L7 implausible vacuum size

`vacuum_cleaner` / `robot_vacuum` floor clusters: height (`size.y`) > 1.4 m, or a robot wider than 0.6 m, gets tier reason `implausibleSize` (tier low, hidden by default, never a reject; gate `L7`). salon5 `6a8730de` (0.76 x 2.04 m) is the case. The catalogue has 0 products for `supurge`, so no suggestion follows from a vacuum mark anyway; L7 only keeps a bogus appliance out of the default list.

### 13.4 Three-scan numbers (replay, C4 would-mark, marks after the rules; truth: owner counts)

| scan | chandelier before -> after (truth) | AC | mirror | spot | ceiling fan | vacuum | conflict groups |
|---|---|---|---|---|---|---|---|
| salon2 | 6 -> 7 (2), real `622c` `7c12` kept | 3 -> 1 (1) | 3 -> 5 (1) | 0 -> 0 (16) | 0 | 0 | 0 |
| salon3 | 5 -> 5 (2), real `4c82` `40d9` kept | 0 -> 0 (1) | 3 -> 4 (1) | 2 -> 1 (16) | 0 | 0 | 0 |
| salon5 | 1 -> 1 (2), `2d6b47f7` kept | 4 -> 2 (1) | 3 -> 4 (1) | 5 -> 5 (24) | 1 -> 1 (0) | 1 -> 1, tier low | 1 (`2d6b47f7` default / `0feb5074`) |

Rows differ from rev 2.4 only by L6 (salon3: spot `45ffca9f`, n=3, tier low, depth point 0.58 m outside the wall polygon: rejected `reflection`; salon2 and salon5: L6 `pass` or `undecidable`, 0 rejects), L5 (salon5: one group, nothing rejected) and L7 (salon5 vacuum tier low `implausibleSize`).
All real chandeliers, ACs and mirrors of the three scans keep their rev 2.4 verdicts. Spot clusters rejected by L6: salon2 0, salon3 1, salon5 0.
**salon5 vacuum / plant**: the replay finds no `decor.plant` cluster within 0.8 m of `6a8730de` (the nearest plant cluster rows are 2.4 m away, `08c19ae6`), so no `vacuumPlant` group forms in this scan; the owner's very large plant is not a cluster row near the vacuum in this file. The rule is covered by fixture `l7-vacuum-plant` only; re-check on the device scan.
Truth file: `tools/m9-replay/truth/salon5-1794414088720.json` (chandelier `2d6b47f7` identified; the second chandelier, mirror and AC could not be tied to clusters with confidence and are counted only).
Fixtures are now 40 (Swift and Python assert the same count). `settings.c4` gains `l5` / `l6` / `l7`.

## 14. Rev 2.6 (2026-11-11): "Hangisi?" from the second-choice class (L8)

Owner problem (salon5 scan and an offline run on his salon video): the model is torn between classes and the app kept only the argmax. A glossy TV reads `mirror` 0.94-0.97 while `television` scores 0.4-0.67; a wall AC (0.98 x 0.52 m, 2.35 m above the floor) reads `range_hood` although the stove is 6 m away; a chandelier reads `ceiling_fan`; a tall plant `vacuum_cleaner`. The app now keeps the best other class and asks. Still logged only (`c4Enabled` false): Swift (`DetectorBox.alt`, `DetectorCluster.alternatives`, `detectorC4AltConflicts`, `DetectorC4.alt*`) and Python (`tools/m9-replay/c4.py`: `alt_conflicts`) change together. Nothing is rejected, no tier changes; with C4 off the pre-C4 plans and cluster rows are unchanged (a test compares them).

**Calibration warning.** YOLOX scores are objectness x class score and the second-class score is uncalibrated. Decisions therefore use RATIOS and the observation share; the two floors (`altFloor`, `altMinRatio`) are PROVISIONAL until second-class scores are measured on device scans. Every constant is named and logged in `settings.c4.l8`.

### 14.1 Fields
- **Detection row** (`detections[]`, `voteRows[]`): `alt: [clsName, score]`, the second argmax over the class scores of the same anchor, kept only when `score >= 0.5 x top` and `score >= 0.2` (`altMinRatio`, `altFloor`). About 25 B per row that has one. Under the byte ceiling these `alt` pairs are shed first (`stats.altDropped`), before the C4 cluster members and before any row is thinned.
- **Cluster accumulation** (`DetectorCluster`): `obsN`, `scoreSum` (mean top score = `scoreSum / obsN`) and per second-choice class `{key, n, sum}` (at most `altMaxClasses` = 6). A wall merge keeps its lead's own statistics.
- **Cluster row** (`clusters[]`, only when C4 members are logged): `meanScore` and `alternatives: [{cls, key, meanScore, n}]` for classes that were the second choice in >= 40 % of the cluster's observations (`altShare`), most frequent first. Shed with the `c4` member.
- **Conflict JSON** (the rev 2.5 shape plus, for this source only):
```json
"conflict": {
  "rule": "confusablePair", "source": "alt", "group": "ca-5a1a0000",
  "default": false, "defaultCls": "air_conditioner", "decidedBy": "hoodNoCooktop",
  "alternatives": [ { "key": "climate.air_conditioner", "cls": "air_conditioner", "n": 12, "meanScore": 0.56 } ]
}
```
  `default` is true when the mark's own class is the preselection; `defaultCls` always names the class to preselect; `decidedBy` is `ratio`, `hoodNoCooktop` or `tvOverlap`. The group has one member (the mark); the alternative has no cluster of its own (`clusterId` absent), it shares the mark's position and box. Gate `L8` = `conflict` in `clusters[].c4.would.gates`; `would.conflict` = `{rule, default}`. The conflict is attached to the mark and the cluster row only when `c4Enabled`. A cluster already in a rev 2.5 group (chandelier/fan, vacuum/plant) gets no `alt` group.

### 14.2 Confusable pairs (`DetectorC4.confusablePairs` = `CONFUSABLE_PAIRS`, unordered)
mirror/television, mirror/painting_frame, television/tv_unit, air_conditioner/range_hood, chandelier/ceiling_fan, chandelier/pendant_light, vacuum_cleaner/potted_plant, cushion/rug, spotlight/track_light, radiator/heater, sink/bathtub. The first eight rows come from the confusions the owner reported or the old model showed; radiator/heater, sink/bathtub and spotlight/track_light are justified only by the class list (`detectorClasses.ts`: `radiator`, `heater`, `sink`, `bathtub`, `spotlight`, `track_light` are all present) and have no measured case yet. Note `television`, `tv_unit` and `bathtub` are RoomPlan duplicate classes (never clusters): they appear only as the alternative of another cluster.

### 14.3 Qualification and default
For an `eligible` cluster (n >= 3, mean top score `m`), the first alternative (most frequent) that forms a confusable pair with the cluster's class and has `meanScore >= max(0.2, 0.5 x m)` makes a group. Default preselection: the cluster's own class, unless the alternative's `meanScore >= 0.85 x m` (`altDefaultRatio`). Rules that decide better:
- **Hood vs AC (rule L8 proper)**: a range hood needs a RoomPlan `stove` or `oven` box within 1.2 m horizontally (centre distance, `hoodCookReachM`). With none, and a wall box whose centre is more than 1.6 m above the floor (`hoodMountM`), the default is `air_conditioner` (`hoodNoCooktop`), whichever class was the argmax. With a cooking appliance near, or a low box, the ratio rule applies.
- **Mirror vs television**: when a RoomPlan `television` box overlaps the cluster point (inside, grown by 0.05 m, or within 0.15 m: the A1c test) the default is `television` (`tvOverlap`). When C4 is enabled M3 usually rejects such a mirror first (rev 2.4), so this fires mostly in the logged verdict.
- salon5 hood `[3.76, 0.7, 6.16]` (0.98 x 0.52 m, floor -1.652 so 2.352 m up) with stove `[-1.58, -0.39, 3.37]` 6 m away: default `air_conditioner`. Fixture `l8-confusable-pairs` (H1) and `test_replay.py::test_salon5_hood_is_an_air_conditioner_without_a_cooking_appliance_near` assert it; the fixture also covers ratio defaults both ways, the 40 % share boundary (4 of 10 yes, 3 of 10 no), the 0.2 floor, the 0.5 ratio, a non-pair and no-alternative negatives. Fixtures are now 41.

### 14.4 Replay on the known scans
The four owner scans (salon2, 3, 4, 5) pre-date the field: 0 detection rows with `alt`, 0 clusters with `alternatives`, so every confusable pair is undecidable and nothing changes. Conflict groups per scan: salon2 0, salon3 0, salon4 0, salon5 1 (the rev 2.5 chandelier/fan group, not L8). `replay.py` reports the second-choice coverage per scan. The first real L8 groups appear with a device scan taken after this build.

### 14.5 What the JS review must render (`apps/mobile/src`, a later step)
A "Hangisi?" card for a mark whose `conflict.source === "alt"` (and, as today, for rev 2.5 groups): two options, each with its name (from the class key / `detectorClasses.ts`) and the size `size.x x size.y` of the mark (the alternative shares the box and size); one shared location dot on the plan (the mark's position); the option named by `defaultCls` preselected; one tap on the preselected option (accept) confirms, a tap on the other switches the mark's class to `alternatives[0].cls` / `.key`. Until answered the mark stays in the review list and keeps its tier. Marks without `conflict` render as before.
