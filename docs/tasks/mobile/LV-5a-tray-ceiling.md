# LV-5a — Ceiling surface extraction and the tray ceiling (spec)

Status: rev 2, 2026-11-13 (building-architect review applied, §11). Holds the **ceiling core** that LV-5b and LV-5d reuse, and the first ceiling delivery:
a whole-room border (`ceilingFrame`) proposed from the scan. Thresholds marked † come from the LV-1 device run and an
offline step on its scans. Specs only until the owner says otherwise. Depends on LV-2 (block, production sampler),
LV-3s (capture accepts `ceilingFrame`, origin on the frame). Floors ship first (cross-plan order, 2026-11-10).

## 1. Goal

A room whose ceiling drops in a band along the walls (asma tavan çerçevesi) gets, after the scan, one card: the drop
in cm and the band's width, and one tap adds it. The owner's salon is the golden case: border drop 11 cm by tape
(LV-0b read 10–14 cm), with a sloped inner edge.

## 2. Current state (verified on main 59a93340)

- RoomPlan gives no ceiling surface. Field test 1 missed a 10–15 cm tray ceiling; LV-0b's depth histogram saw the
  owner's 11 cm step as 10–14 cm in all 8 scans, without knowing where it is.
- `LevelGrid` down side: per cell `downCount`, a 24-height reservoir (median, MAD), mean tilt. **Down class = normal
  within 15° of straight down.** A face tilted more than 15° is in no class and is not stored (15°–75°), or is a
  wall point (over 75°). So a sloped ceiling face steeper than 15° is invisible to the grid today (§3).
- Room schema: `ceilingHeight` (one number, the median wall height in a capture), `ceilingFrame {width, elevation,
  transition?}` (a band of `width` along every wall, dropped by `elevation`), `ceilingAreas` (at most one;
  rectangle, polygon or split; `transition` CHAMFER or FULL, LV-5e). Engine: `ceilingSurface.ts` (`ceilingFaces`),
  `ceilingAreas.ts` (`validateCeilingAreas`, frame rules `CEILING_FRAME_*`).
- Capture: `structures.ts` (`deriveRoomStructure`) turns a RoomPlan box that reaches the ceiling into one bulkhead
  area; hint `POSSIBLE_BULKHEAD`. The capture DTO has no `ceilingFrame` (LV-3s adds it).
- **Ceiling height trap.** In a room with a border, the walls end at the **lower** band, so the median wall height
  is the low ceiling. Adding a frame that drops further would count the drop twice.

## 3. Sampler addition (DEBUG first, then production with LV-2c)

- A third class, **slope**: normals facing down, tilted 15°–75° from straight down (the extractor reads only those
  at least 1.6 m† above the floor). Per cell: `slopeCount`, a height reservoir (median, MAD), mean tilt, and the mean azimuth of the
  horizontal part of the normal (sums of sin and cos, so the plane's fall direction is known).
- Serialized in DEBUG as extra columns (`slopeCount`, `slopeMedianMm`, `slopeMadMm`, `slopeTiltDeciDeg`,
  `slopeAzimuthDeg`), sentinel when empty; replay reads them. Same retention rule as the rest of the grid.
- Goes into the one native build that LV-1, LV-2 §7 and LV-6p share. Until then LV-1's `downTilt` histogram covers
  0–15° only, which cannot answer correction 3 of LV-00 for the owner's slope.

## 4. Ceiling core (`LevelExtractor`, shared by LV-5a, LV-5b, LV-5d)

Input: down and slope cells, the placement, the floor polygon, walls and openings, RoomPlan objects, the depth floor.
Heights are **above the depth floor** (the base of LV-2 §5.5).

1. **Cells.** Down or slope cells with count ≥ 3† and MAD ≤ 20 mm† (ceilings are farther than floors; the LV-1 run
   gives the real noise by range), height from 1.8 m to 6 m above the floor. Cells within 12 cm† of a wall line are
   kept but marked `edge` (door heads and kartonpiyer live there; a perde kutusu is deeper and is LV-5b's).
2. **Patches.** Region growing over neighbouring cells whose heights fit **one plane** within 1.5 cm† (the plane is
   refitted by least squares on the cell medians as the patch grows, so a gentle slope is one patch, not a
   staircase of flat ones). Slopes of 3°–15° arrive as ordinary down cells (their `downTilt` says so); steeper ones
   as slope-class cells; both feed the same fit. An 11 cm drop over a 45 cm run is 13.7° and never reaches the
   slope class. A patch has: plane (height at its centroid, tilt, fall direction), outline, area,
   coverage, MAD about the plane.
3. **Kinds.** `flat` (tilt under 3°†), `slope` (3°–75°). Patches under 0.25 m²† are dropped unless they are a slope
   band joining two flat patches.
4. **Main ceiling.** The **highest** flat plateau (flat patches at one height within 2 cm†) holding at least
   0.5 m²† or 20 %† of the observed ceiling. Not the largest: a wide suspended panel under a narrow strip of slab
   must read as a drop, never as a negative one. `mainHeight` is its height above the depth floor. LV-5b and LV-5d
   use the same definition.
5. **Lower surfaces.** Every other patch, with its drop below `mainHeight` (for a slope: the drop at its low edge
   and at its high edge).
6. **Rejections, as evidence**: a patch whose footprint lies under 0.25 m² (lamps, the underside of a wall-mounted
   air conditioner, curtain boxes); a patch under 1.8 m (wall cabinets); a patch wholly inside 12 cm† of the walls
   (door and window heads, kartonpiyer); a patch over a RoomPlan object that reaches the ceiling is kept
   and flagged `objectAbove` (field test 1: a real bulkhead was labelled `storage`).
7. **Unknown.** Ceiling not observed: the share of the floor polygon with no usable down or slope cell, and up to 8
   polygons of it. Users rarely point the phone up; this is expected to be large.

Block section:

```ts
CaptureCeiling {
  mainHeight: number;               // above the depth floor, m
  noiseMad: number; coverage: number; unplaced: boolean;
  patches: { kind: 'flat' | 'slope'; polygon: Vec2[]; area: number; coverage: number; mad: number;
             height: number;        // at the centroid, above the depth floor
             drop: number;          // below mainHeight at the lowest point, m
             tilt: number; fall: number | null;   // degrees; fall = direction of descent in the processed frame
             wallContact: number; objectAbove: boolean }[];   // at most 12, largest first, the main ceiling excluded
  frame?: CaptureCeilingFrame;      // §5
  unknown: Vec2[][];
}
```

## 5. Frame detection

A frame is a lower band that follows the walls.

1. For each wall, the **profile** of ceiling height against distance from the wall, over the wall's length in 5 cm
   steps of distance, from the cells in front of it (openings do not interrupt it; the band runs over doors).
2. A wall **has a band** when the profile is lower than `mainHeight` by ≥ 5 cm† from the wall outward and then
   rises to `mainHeight`. `drop` is the band's median drop. Three distances are read on the profile: `d10`, `d50`,
   `d90`, where the height has recovered 10 %, 50 % and 90 % of the drop.
3. **Engine convention** (`ceilingFrameTransitionGeometry`: `width` runs from the wall to where the ceiling is back
   at full height, the slope lies inside it, and `run < width`):
   - `run` = (`d90` − `d10`) / 0.8, the horizontal extent of the fitted slope; under 5 cm† it is a vertical step
     and `run` is null;
   - `width` = `d50` + `run` / 2 (the high edge of the slope); for a vertical step `width` = `d50`;
   - a band counts when `width` ≥ 20 cm†.
4. A **frame** exists when walls holding ≥ 75 %† of the observed perimeter have a band, their drops agree within
   3 cm†, and the middle of the room holds a flat patch at `mainHeight`. The frame's `width` is the **median** of
   the walls' widths. A wall whose band is wider than the median by more than 10 cm† (typically the curtain wall:
   border plus perde kutusu) does not veto the frame; its extra strip is handed to LV-5b as a soffit of the same
   drop.
5. **Inner edge.** `run` of the frame is the median of the walls' runs; CHAMFER is offered only when `run` is not
   null on walls holding at least half of the band length and `run < width`.
6. Observed walls only: a wall whose ceiling was not seen neither supports nor vetoes. Under 50 %† of the perimeter
   observed → no frame is offered; the card of §7 asks for a rescan instead.

```ts
CaptureCeilingFrame { width: number; drop: number; run: number | null; walls: number;   // share of perimeter with a band
                      perimeterObserved: number; widthSpread: number; dropSpread: number;
                      confidence: 'HIGH' | 'MEDIUM' | 'LOW' }
```

Bands on some walls only (a bulkhead on one side, an L) are **not** a frame: they stay patches for LV-5b.

## 6. Normalizer and the room

- `ceilingHeight`: **any confirmed ceiling candidate** (this frame, LV-5b's areas, LV-5d's steps) sets the room's
  ceiling height to `mainHeight`, measured from the room's floor after any re-basing (LV-3 §4), in the same tap and
  the same undo step. Drops are always measured from `mainHeight`, so nothing is counted twice whichever side of a
  step is larger. Without a confirmed candidate today's median wall height stays; when `mainHeight` and the wall
  height differ by more than 5 cm† with nothing offered, one information line says so and nothing changes.
- **Frame or area, not both, until the list editor exists.** The web editor holds either a frame or one ceiling
  area (`DimensionsTab.tsx`: "never both at once"; a save writes one of them) and the phone's room review reads
  `ceilingAreas[0]`. Until LV-5b's editor part ships, a capture that confirms a frame sends no ceiling area: a
  bulkhead proposal from `deriveRoomStructure` is then shown as "ölçüldü, henüz eklenemiyor".
- Frame → `ceilingFrame {width, elevation: drop, transition?}`: `width` and `drop` rounded to the centimetre;
  `transition: {kind: 'CHAMFER', run}` when `run` is known and passes the engine's chamfer limits
  (`ceilingFrameTransitionGeometry`), else vertical with the line "Kenar eğimli görünüyor, dik olarak eklendi".
- The candidate must pass `validateCeilingAreas` (frame range, headroom, `CEILING_FRAME_TOO_WIDE`).
- `origin {source: 'SCAN', confidence, scanElevation: drop, analysis: 'lv5-1'}` on the frame (LV-3s).

## 7. What the person sees

- Card: "Tavanda kenar boyunca 11 cm aşağı inen bir asma tavan çerçevesi bulduk (genişlik ≈ 45 cm)". A small plan
  with the band filled. **Doğru / Düzelt / Kaldır**, as for floors; nothing is added without a tap.
- Düzelt: drop (1 cm), width (5 cm), inner edge Dik / Eğimli with the run (5 cm).
- When the ceiling was mostly not observed: no card; one line "Tavan az tarandı. Tavandaki kot farkları için
  telefonu yukarı doğru tutarak yeniden tarayın." with **Yeniden tara**. Shown only when a lower patch was seen
  somewhere (otherwise flat ceilings would nag everyone).
- No technical words.
- Room labels and plan exports of a room with a border show both heights (middle and under the band). A band
  height under the 2.60 m of PAİY 28 is a note for the architect view, never an error.

## 8. Gates

| Gate | Threshold | Decides |
|---|---|---|
| G5a-drop | salon: frame offered, drop within 3 cm of the tape, in at least 2 of 3 scans | shipping to the owner |
| G5a-width | border width within 10 cm of the tape; run within 10 cm when offered | the same |
| G5a-false | false-step room and one other flat-ceiling room: no frame, no ceiling card | the same |
| G5a-height | `mainHeight` within 3 cm of the tape (2.75 m in the salon) | the ceiling-height rule of §6 |
| G5a-breadth | before anyone but the owner: 3 homes, among them a second tray ceiling, a cornice-only room and a room with curtain boxes; zero false frames | Release for everyone |

Tape needed from the owner (still open since LV-5e): the frame's border width and the slope's horizontal run.

## 9. Tests

- **Swift host tests, synthetic cells**: flat ceiling; frame with a vertical edge; frame with a 30° and a 60° edge
  (needs the slope class); band on two walls only (no frame); cornice of 8 cm (rejected); curtain box on one wall;
  ceiling seen only in the middle (no frame, coverage line); a lamp; wall cabinets at 1.45 m; a bulkhead under a
  `storage` box (`objectAbove`).
- **Python**: the same on replay (`--ceiling`).
- **Normalizer (Jest)**: frame candidate, ceiling-height rule, chamfer limits, payload key lists, origin.
- **API**: capture with a frame (LV-3s).
- **Device (owner)**: salon and false-step room, with the tape values.

## 10. Out of scope

Bulkheads, beams and partial bands (LV-5b); straight steps and whole sloped ceilings (LV-5d); pitched roofs with a
ridge; live coaching to look up; ceiling materials.

## 11. Review record (rev 1 → rev 2, building architect)

1. Frame `width` and `run` used conventions the engine does not (width at half the drop, run as 10–90 %) → the
   engine's: width to the high edge, run = d10–90 / 0.8, CHAMFER only with `run < width` (§5).
2. Main ceiling defined three ways across LV-5a and LV-5d → the highest plateau; every confirmed ceiling candidate
   sets `ceilingHeight` in the same undo step (§4.4, §6).
3. The editors hold a frame or one area → frame or area, not both, until LV-5b's list editor (§6).
4. Width spread of 10 cm would refuse real borders that are wider on the curtain wall → median width, extra strip
   to LV-5b (§5.4).
5. Slopes of 3°–15° are down-class cells → one plane fit over both classes (§4.2).
6. Wall exclusion unified at 12 cm; wording of the card; both heights on labels (§4, §7).

## 12. Rev 2 — offline first version (2026-11-16)

`apps/mobile/scripts/lv1/lv5a_ceiling.py` (Python, pure core, stdlib only) + `test_lv5a_ceiling.py`; `replay.py <scan> --ceiling [--ceiling-out <file>]` (separate function
`print_ceiling`, flags taken before the other options). **Every number is provisional**, a named constant of the module. Tested on seeded synthetic grids and run once
on three real scans of the owner's home (personal exception; nothing of them is in the repo). Spec §3-§5 are otherwise unchanged.

**Method.**
- **Alignment and floor** are the floor extractor's: `replay.regions_block` decides (consensus gate); `alignment.applied` rebuilds the placement; heights are mm minus
  `floor.baseOffset`, i.e. above the LOWER floor. Unplaced or no polygon: levels only, LOW.
- **Cells (§4.1).** Down cells (count >= 3, MAD <= 20 mm; a `mixedDown` cell through its modes), slope cells (count >= 3, MAD <= 40 mm) when the slope class holds more samples
  than the down class; 1.8-6.0 m above the lower floor, inside the floor polygon grown by 10 cm.
- **Levels.** Own 1-D KDE (sigma 10 mm; separation max(30 mm, 3 x noise); join +-25 mm, a 3 cm sag of the main ceiling over a room is one level; **16 cells** minimum, not the
  floor's 100). **Main = the highest level holding >= 200 cells or 20 % of the flat cells.** Patches use the same search over down AND slope cells (an underside a few
  decimetres wide is read as slope class: depth normals blend with the wall beside it).
- **Per-wall cross-section (§5.1-5.3).** Each cell goes to its nearest straight wall; walls >= 0.6 m get a profile in 5 cm bins of wall distance (0-1.5 m; bins nearer than
  5 cm are not read), drops measured against that wall's own main plateau (cells within 5 cm of main), not one global number. States: `flat`, `moulding`, `cove`,
  `ramp` (FULL slope), `band` (ledge), `lowZone` (the far field 0.9-1.5 m is >= 5 cm low, or the ledge never returns to main), `other` (a rise over 40 cm: soffit, stair),
  `unobserved` (< 25 % of the along-wall slices have cells).
- **Moulding vs slope.** The azimuth of the slope class (0 = +Z, session frame, camera-facing normal: LevelGridMath.swift) is rotated into the processed frame and compared with
  the wall's inward normal. A crown moulding, and the corner blending at every wall-ceiling joint, face the room; a slope that descends from the wall faces the wall. Rule:
  a rise to main of >= 3 cm within 15 cm of the wall, <= 10 cm high, >= 60 % of its slope cells facing the room = `moulding`, never part of the profile (leading bins lower than
  the ledge by more than 3 cm are dropped the same way). The L5 control shows the signature: 215 slope cells within 10 cm of the walls, 100 % facing the room, 43 deg median tilt.
- **Band.** A ledge = a run of bins (1-bin gap) at one drop >= 5 cm (within 3 cm of its median), >= 20 cm wide, starting <= 25 cm from the wall, present on >= 50 % of the observed
  slices; the inner edge must return to main (a riser's unobserved bins up to 3 are bridged: run 0). Spec §5.3 construction: run = (d90 - d10) / 0.8 and width = d50 + run / 2 at the
  inner edge; the outer slope starts at the wall at drop 0 (LV-8d), its run = (where the drop reaches 0.9 D) / 0.9. Profile `[{run, drop}]` = `[{run_out, D}, {ledge, D}]`
  (+ `{run_in, 0}` for a sloped inner edge), checked against the LV-8d §2 rules (`profile_issues`).
- **Frame (§5.4-5.6).** Band walls are grouped by drop (within 3 cm); the best group is the candidate. Offered only when it holds >= 75 % of the observed perimeter of the walls that
  read the main ceiling (walls on a lowered zone are not in that test), >= 200 main-level cells lie >= 1 m from every wall and >= 50 % of the perimeter is observed;
  otherwise `frameCandidate` with the reasons. Confidence is MEDIUM at most (HIGH needs a tape-calibrated real run).
- **Patches.** Spatial components of every level >= 5 cm below main (1-cell gaps bridged), >= 40 cells (**0.10 m2**, not 0.25: the entrance hanging part is 0.235 m2). >= 2 m2 and
  >= 0.8 m wide: `lowZones`. Free-standing (no wall within 30 cm) and under 1 m2: `rejected` (lamp, chandelier). Otherwise a `ceilingAreas` candidate with the oriented footprint,
  `dropMain` and `dropLocal` (the ceiling 0.15-0.6 m around it). `edge` per patch: slope run = (q90 - q10 of the distance to the patch of the samples between 10 and 90 % of the
  drop) / 0.8, and `gap` = the flat-to-flat width across the step (it includes the riser's shadow).
- **Chosen deviation (placement).** Wall distances come from the gate's placement (`live` on all three scans), so ledge widths carry its horizontal error (LV-2 Rev 4: up to
  ~0.36 m on L1). Slope runs and drops do not depend on where the wall line is. Not anchored per wall; the block says so in `reasons`.

**Real scans (heights above the lower floor, tape in brackets).**

| | L1 salon | L2 salon | L5 bedroom (flat control) |
|---|---|---|---|
| main ceiling | 2.722 (2.745) | 2.725 (2.745) | 2.512 |
| other levels, drop below main | 0.100 (7.5 m2), 0.304, 0.556 | 0.091 (6.5 m2), 0.307, 0.545 | none |
| lowered zone at the frame level | 6.51 m2, 2.7 x 2.7 m, drop 9.9 cm (12-13) | 6.2 m2, drop 8.9 cm | none |
| slope at the zone's edge to main | run 15.6 cm, rise 9.9 cm (13 x 10-13) | run 11.3 cm, rise 8.9 cm | none |
| per-wall drop of walls on the zone | 9.2 / 9.6 / 9.6 / 10.9 / 11.8 / 12.2 cm (spread 3.0) | 8.3 / 9.3 / 12.0 cm (spread 3.7) | none |
| ledge width (64) | not resolved (see below) | not resolved | none |
| moulding at main-height walls | 1 wall: 5.4 cm rise within 5 cm, 100 % facing room | 2 walls: 7.4 and 3.6 cm | none |
| frame offered | no: bands of one drop on 5 % of the observed perimeter | no: no band wall | no |
| entrance hanging part | drop 30.4 cm (30-31), 0.872 x 0.268 m (0.885 x 0.265), 0.19 m2, wall contact 0.76, MEDIUM | 30.7 cm, 0.894 x 0.246, 0.19 m2, contact 1.0, MEDIUM | none |
| walls: states | 1 band (the hanging part), 3 flat, 1 moulding, 6 lowZone, 1 other, 3 unobserved | 2 flat, 2 moulding, 3 lowZone, 2 cove, 1 ramp, 2 other, 1 unobserved | 4 flat |
| unobserved share of the floor polygon | 0.30 | 0.39 | 0.32 |
| confidence | MEDIUM | MEDIUM | MEDIUM |

The 237-238 level of the scans (2.418 here) is the hanging part's underside, consistent with the entrance floor being the raised side (+30): 2.418 is then 2.12 above it (tape 2.15) and the drop below the
local ceiling is the tape's 30 cm. Its footprint is mostly slope-class cells (76 cells, 22 % slope) at one plateau height.

**What the scans say about the tape.** The lowered level (drop 9-12 cm) and the slope (11-16 cm run, 9-10 cm rise) match the tape, but they belong to a 6+ m2 lowered ZONE whose
edge to the main ceiling is the slope; no wall shows the sequence slope from the wall, 64 cm ledge, return to main. The walls at main height (3 on L1) show a moulding or nothing. Under
spec §5.4 this is not a frame. Either the tape's "frame" is this zone (its ledge being 2.7 m, not 64 cm wide), or the ledge is on walls the scans see only partly (cells nearer another
wall are not in a wall's profile; a ledge between two walls under 1.3 m apart is cut): the data cannot say which.

**Tests (synthetic, seeded; `test_lv5a_ceiling.py`).** Flat (nothing); moulding only (the separation evidence: `moulding` on >= 3 walls, no frame, no area); tray with a vertical riser
(profile `[{0, D}, {L, D}]`, D +-2 cm, L +-8 cm); the owner's form with a moulding at the wall (run 13 +-6 cm, ledge 64 +-10 cm, drop 12 +-2 cm); chamfered inner edge (3 entries);
bulkhead strip (one area, drop 25 +-3 cm, no frame); chandelier (rejected as free-standing, no frame); noise 8-9 mm with 15 % dropouts (frame kept; flat room stays empty); 3/4 of the
ceiling unobserved (no frame, LOW); `profile_issues` per LV-8d code; cell/level units; unplaced and no-grid blocks; `--ceiling` and `--ceiling-out` (and its guards) through the CLI.

**Gaps before ceilingFrame.profile can be filled from a scan.**
1. The salon gives no frame: the ledge width and the wall-to-main sequence are unresolved. Needs the tape of which walls carry the ledge and a scan that looks up along the walls.
2. Wall attribution is by nearest wall: a band between close walls is cut at half the distance; consider a strip-based profile with the opposite wall excluded.
3. Horizontal placement (live fit) is not anchored per wall; widths are +-0.1-0.4 m until the on-device matcher fix (LV-2 Rev 5) is verified on a new scan.
4. The riser's shadow (25 cm of unobserved cells) hides the inner edge: `gap` includes it, `run` reads the intermediate samples only (a vertical step has none).
5. Frame or area, not both (§6): this scan would send the zone/hanging part as areas, the single `ceilingAreas` slot takes one.
6. The slope class exists in DEBUG only (LV-1c); the production sampler must carry it (§3) with the azimuth for the moulding rule.

## 13. Owner's description of the salon ceiling (2026-11-17)

The ceiling frame runs CONTINUOUSLY along every wall of the salon except the kitchen side and the entrance side (no
break elsewhere). The entrance side has a SEPARATE frame of its own. Cross-section (tape): sloped part 13 cm horizontal
× 10–13 cm vertical from the wall (behind the crown moulding), then a flat ledge 64 cm wide; the hanging wall at the
entrance (lower edge 215 cm, 26.5 × 88.5 cm) is separate from both. The first offline run (§12) found one lowered zone
of 6.2–6.5 m² at −9 to −10 cm and no ring; next step: re-read the scans with this layout (an open ring = one frame
along a chain of walls, not around the whole polygon; plus a second frame at the entrance).

## 14. Rev 3 — open frame reading, re-read of L1/L2/L5 with the owner's layout (2026-11-17)

Method and numbers only. Code: `lv5a_ceiling.py` (`_open_frames`, `_chain_order`, `_chain_polygon`, `_floor_share`, `_area_candidate`), tests `test_lv5a_ceiling.py` (class `OpenFrame`). Constants are provisional.

**Method.**
- **Open frame.** Walls in state `band` with `bandShare` >= 0.70 and no profile issue are joined where their end points are within 0.30 m and their drops agree within 3 cm. A chain with >= 1.5 m observed wall length is `openFrames[]`: walls (walking order), cross-section `[{run, drop}]` (median of the walls of the most common shape), width, ledge, run, `breaks` (states of the walls at its ends), confidence (MEDIUM from 3 m observed and drop spread <= 3 cm, else LOW), `area` (the band as a polygon, mitred at the corners, + CHAMFER with the inner run when >= 2 cm). A state `lowZone` wall (drop that never returns to main) is never in a chain.
- **Whole-room frame (§5.4) tightened.** An observed flat or moulding wall of >= 1.0 m without a band now stops `frameFit` (it is an open frame): 3 of 4 walls used to pass the 75 % share test.
- **Patches** gain `floor` (shares of their cells over the lower / raised floor, from the grid's up class; raised = >= 15 cm above the lower floor) and `candidate` (the `ceilingAreas` polygon + CHAMFER that expresses them today).
- Fixed: `find_levels` overflowed its histogram on fractional heights at the top edge (internal error on 1 of 15 seeded noisy runs); the bounds are rounded like the index.

**Tests (seeded synthetic, 5.4 x 3.6 m, owner's profile 13 x 12 cm slope + 64 cm ledge + 7 cm crown moulding).** Band on three of four walls: one chain of 3 walls, drop 12 +-2 cm, run 13 +-6, ledge 64 +-10, `breaks` = [flat], no `frameFit`, polygon of 8 points, area within 1 m2 of the model. Three-wall band + a separate 1.4 x 0.9 m frame on the open wall: the chain plus one area candidate (CHAMFER 13 +-8 cm). Kitchen-like 2.7 x 2.7 m plateau (10 cm, slope on the free edges): one `lowZone`, no chain, no frame. Whole ring: still `frameFit`, no chain. Flat and moulding-only: nothing. Chain helpers (ordering, mitred polygon, a T is refused). Noise 8-9 mm, 15 % dropouts, seeds 2-9 x {open3, open3 + small frame, plateau, flat, whole ring}: 40/40 as expected.

**What the 6.2-6.5 m2 zone is (L1/L2).** It is the ceiling over the RAISED floor, not a band at the salon walls.
- Down cells at frame level (drop 6-15 cm) by the floor under them: L1 raised 2087, lower 2 (+ 316 on cells with floor above 0.55 m, furniture); L2 raised 2304, lower 0. Main-level cells: L1 lower 2907, raised 2320; L2 lower 2091, raised 2648. The 30 cm hanging part: raised 53 / 65, lower 0. Zone floor shares (grid up class, rest unknown): L1 0.74 raised / 0 lower, L2 0.78 / 0.
- The 2.7 x 2.7 m zone (walls 2, 8, 7, 6 on L1; 3, 10, 14 on L2) holds the stove and oven (processed 3.31, 1.37), the dishwasher (1.63, 1.87) and the refrigerator (0.67, 1.32): the kitchen. The smaller plateau (L1 walls 14, 12, 11; L2 6, 12; 1.2-1.5 m wide, drop 12 cm) holds the doors and openings at (1.09, -0.19), (0.02, 0.04), (-0.17, -1.38), (0.86, -1.67): the entrance (inferred from the objects; the owner confirms). The hanging part sits on the entrance plateau's edge.
- Strip profile of the kitchen from wall 2 (L1), 10 cm bins of wall distance, drop below main: 9-10 cm at 0.5 m, 9-10 cm at every distance to 3.0 m, 11 cm at 2.5-3.0 m; nothing within 0.45 m of the wall line (placement error, or no cells there). No ledge returns to main, no ramp from the wall.
- Zone-to-main edge slope: L1 run 15.6 cm, rise 9.9 cm; L2 11.3 / 8.9 cm; the tape's slope is 13 cm x 10-13 cm. It is on the zone's free edges toward the salon ceiling, not at a wall.

**Per wall (walls >= 0.6 m; observed share; state; drop of the far field; strip profile).**

| | wall (length m, observed) | state | drop, shape |
|---|---|---|---|
| L1 salon (lower floor, main ceiling) | 0 (5.68, 1.00), 1 (3.91, 1.00) | flat | 0 to -3 cm at every distance to 2.4 m |
| | 9 (6.66, 0.96) | moulding | rise 5.4 cm within 5 cm, 100 % facing the room; 0 beyond |
| L1 kitchen | 2 (2.99, 0.60), 8 (3.06, 0.73), 6 (1.20, 0.67), 7 (1.89, 1.00) | lowZone | 9-12 cm from the first observed bin, no return (to 2.4 m), no ramp from the wall |
| L1 entrance | 14 (1.92, 1.00), 11 (1.88, 1.00), 12 (1.32, 0.50), 15 (0.80, 1.00) | lowZone / unobserved | 11-12 cm, no return; w15 26-29 cm (hanging part) |
| L1 hanging part | 16 (1.05, 1.00) | band | drop 30.5 cm, ledge 17 cm, slope 18 cm, inner run 20 cm |
| L1 stair side | 3, 4, 17 | other / unobserved | soffit 40-65 cm and stair underside |
| L2 salon | 0 (5.68, 0.71), 1 (3.90, 0.71) | flat | +-2 cm |
| | 9 (6.65, 0.92) | moulding | 7.4 cm rise, 100 % room-facing |
| L2 kitchen | 3 (3.12, 0.55), 10 (3.07, 0.82) | lowZone | 8-10 cm, no return |
| L2 entrance | 6 (1.89, 1.00), 12 (1.47, 1.00), 14 (3.01, 1.00) | lowZone-like (wall 14: 12-13 cm to 1.5 m) | 12 cm, then the hanging part (25-31 cm) |
| L5 (flat control) | 0-3 (3.0-4.1 m, 1.0) | flat | 0 to -6 cm (moulding), no band, no chain |

Band chains: none on L1, none on L2, none on L5. `frameFit`: none (L1: a candidate of 1 wall, the hanging part, rejected: 4 observed walls of 17 m without a band). Band width (0.6-0.8 m with the slope at the wall): found on no wall.

**Against the tape.** Frame underside 261 above the lower floor (231 + 30): scan 262.3 (L1), 263.5 (L2). Main 274.5: scan 272.2 / 272.5. Hanging part: drop 30.4 / 30.7 cm (tape 30-31), 0.872 x 0.268 / 0.894 x 0.246 m (tape 0.885 x 0.265). Slope 13 x 10-13 cm: 15.6 x 9.9 / 11.3 x 8.9 on the zone's free edge. Ledge 64 cm and a band along the salon walls: NOT found; the salon walls read flat or moulding where they are observed (L1 walls 0, 1, 9: 96-100 % observed; L2: 71-92 %). The lowered level covers the whole raised kitchen and entrance floor instead.

**Representation (schema read, no change made).**
- `ceilingFrame` runs along EVERY edge of `floorPolygon` (`ceilingFrameOpenPolygon`); there is no per-edge or per-wall selection. With `profile` the slope-at-the-wall cross-section is expressible, but only as a closed ring: it cannot be an open chain.
- `ceilingAreas` (cap 64, LV-8a): polygon + `transition` CHAMFER slopes only the FREE edges (not on a wall); an edge partly on a wall is refused (`chamferGeometry`); a wall edge gets no slope. So a band along a wall chain is expressible as ONE polygon area with the inner edge sloped (cross-section wall -> flat ledge -> slope up to main), but (a) the slope cannot sit at the wall side, (b) the two end edges of an open chain are free too and would get the slope (a vertical end is not possible together with a sloped inner edge), (c) one chamfer run for all free edges. The extractor emits this as `openFrames[].area`.
- The measured plateaus (kitchen, entrance) are expressible today: polygon + CHAMFER run 0.11-0.16 m (`candidate`), elevation = drop (the footprint is the oriented rectangle of the cells, not the true outline).
- Needs a schema change for the owner's cross-section on a chain: an optional per-edge selection on the frame (e.g. `ceilingFrame.wallIds` over `walls[].id`, CV3-01a) or a `profile` on `CeilingArea` with the wall-side edge declared; plus a per-area vertical-end rule. Not done.

**Gaps.** (1) The scans do not show the owner's frame on the salon walls; either it is not where the layout says, or the walls' ceilings are not what the grid sees (the walls 0, 1, 9 of the lower-floor salon read 0 cm to 2.4 m). The owner is asked where the 64 cm ledge physically is, and whether the kitchen ceiling is lowered across its full width. (2) Kitchen and entrance walls: nothing observed within 0.45 m of wall 2 and 8, so a slope at the wall cannot be excluded there; placement error up to 0.36 m (LV-2 Rev 4) is not anchored per wall. (3) Entrance plateau dimensions come from fragments (areas 0.34-1.16 m2). (4) Mapping of the entrance rests on door and opening positions. (5) Thresholds (0.70 band share, 1.0 m gap, 1.5 m chain) are fitted on synthetic cases only; no real chain exists to calibrate them.

## 15. Rev 4 — owner's corrected cross-section: ledge at the wall, slope up at the inner edge (2026-11-17)

Numbers only. Owner: flat ledge AT the wall, 64 cm wide (to where it starts to slope), a recessed spot mid-ledge; then a slope UP to main, 13 cm horizontal x 10-13 cm vertical; along the salon walls except the kitchen and entrance sides. Profile `[{0,D},{0.64,D},{0.13,0}]`, D 0.10-0.13.

**Code.** `frame_repr(profile)`: `[{0,D},{W,D}]` -> `{width W, elevation D}`; `[{0,D},{L,D},{r,0}]` -> `{width L+r, elevation D, transition CHAMFER r}` (LV-8d section 1); other shapes: profile only. Added as `frame` to `frameFit` and `openFrames[]`. The extractor already read a ledge at the wall with a sloped inner edge (`_fit_band`: riser at the wall, ledge, inner run); the synthetic "owner" field now has this order (the old slope-first order is kept as `slope_first`), the open-frame tests use it (chain: run None, ledge 64 +-10, inner run 13 +-6, `frame` CHAMFER, area CHAMFER 13 +-6). 22 tests in the file; 12 noisy seeded runs (seeds 2-5, 8 mm, 15 % dropouts) as expected.

**(1) Is the ledge filtered?** No. All down cells, no wall attribution, no moulding rule, 5 cm bins of wall distance 0-1.2 m (strip of the wall, along margin 0.15 m), median drop below main / count:
- L1 wall 0 (5.68 m, 1.00 observed): -1 to 0 cm in every bin (65-115 cells per bin); wall 1 (3.91 m): -3 to -1 cm (24-63); wall 9 (6.66 m): -2 to 0 cm from 0.25 m (48-106 cells), 8 cm only in bins with 2-6 cells at the wall.
- L2 wall 0 (0.71): -2 to 1 cm; wall 1 (0.71): +1 to 2 cm; wall 9 (0.92): -2 to 0 cm.
- No band at -10..-13 cm from the wall to 0.64 m, no rise over 0.64-0.77 m, no spot hole on any of the six salon walls.

**(2) Slope cells.** L1 wall 9: 20/50/87/86/77/56/37/19 cells in the 0-0.40 m bins, tilt 64 -> 41 deg, mean facing of the inward normal +1.0 (all face the room), 3 cells at 0.40-0.45 m, none beyond; wall 1: 100/35/13 cells at 0-0.15 m (tilt 43/25/23 deg, +0.9/+0.7/+0.4), then 1-11 per bin, tilt 25-67 deg, facing about 0 (background); wall 0: 5 cells at the wall, then 1-5 per bin at every distance, facing +0.1..+0.5. L2 wall 9: 74/100/71/31/23/13 cells at 0.10-0.60 m, tilt 60 -> 34 deg, +0.9..+1.0, 4 at 0.60 m, none from 0.65 m. Cells at 0.64-0.77 m (bins 13-15): L1 0 / 0-6 / 0 (walls 9 / 1 / 0), L2 0 / 0-2 / 2-4 with facing about 0. The slope cells at the salon walls are the crown moulding and the corner blend (room-facing, within 0.4-0.6 m, a wide placement spread); none sit at the tape's 0.64-0.77 m.

**(3) Ring / chain reading.** Salon walls L1 0, 1, 9 and L2 0, 1, 9: no band, ledge width 0, drop 0 (observed 1.00 / 1.00 / 0.96 and 0.71 / 0.71 / 0.92); `frameFit` none, `openFrames` none, L5 none. Kitchen plateau (L1 walls 2, 8; L2 3, 10): a cluster of room-facing slope cells (tilt 50-66 deg, 54-65 cells/bin L1 wall 8) at 0.35-0.55 m from the wall line with drops 70 cm in the same bins (the upper cabinets, 0.35 m deep), then a flat 9-10 cm drop to 3.0 m: no ledge that returns, no rise over 0.64-0.77 m (L1 wall 2 and 8: 9-10 cm at 0.55-1.2 m; L2 wall 3: 8 cm, wall 10: 9 cm). Entrance plateau (L1 14, 11, 7; L2 6, 12, 14): 11-13 cm flat from the first bin to 1.2 m; slope cells (+0.8..+1.0, tilt 33-55 deg) only within 0.35 m of L1 wall 14 / 11 and L2 12 / 14 / (0.3-0.5 m).
- Kitchen plateau verdict: it is NOT a ledge-at-wall frame of 64 cm. It is a flat plane 9-10 cm below main over the whole raised kitchen floor (74-78 % raised floor, 0 % lower floor), its slope at the free edges toward the salon (run 15.6 / 11.3 cm, rise 9.9 / 8.9 cm = the tape's 13 x 10-13). The data cannot say whether it is the frame's level continuing (the same plane, 9-12 cm) or a separate lowered ceiling: the salon frame itself is not observed, so there is no frame plane to compare with.

**(4) Representation.** Confirmed: a whole-room ledge-at-wall frame with a sloped inner edge is today's `ceilingFrame {width 0.77, elevation D, transition CHAMFER 0.13}` (equal to the profile above); only the open chain (a frame along some walls) needs the schema change (per-wall selection on the frame, or an area with an explicit wall-side edge). As a polygon `ceilingArea` the chain's inner edge slopes correctly (free edge), its two end edges would slope as well. The kitchen and entrance plateaus are polygon + CHAMFER areas (`candidate`).

**Gaps.** The frame is absent from the grid on all six salon-wall strips although they are 71-100 % observed; the spot positions in the ledge cannot be located. If the frame exists, the grid does not see it at the walls (what is seen as down cells is main height there), or the walls 0, 1, 9 are not the walls the owner means.

## 16. Rev 5 — the salon "frame" is a crown moulding plus a triangular panel at each corner (2026-11-17)

Numbers only. Code: `lv5a_ceiling.py` (`_corners`, `_corner_patches`, `_onset`, `_crown`), tests `test_lv5a_ceiling.py` (class `CornerPanels`, fields `corners`, `cornice`). Constants are provisional.

**Ground truth (owner's tape and photo description).** NOT a continuous 64 cm ledge. (a) A profiled crown moulding at the wall-ceiling junction, cross-section ~13 cm horizontal x 10-12 cm vertical. (b) At EACH salon corner the moulding leaves the walls and runs diagonally; the corner behind it is a flat TRIANGULAR lowered panel (one recessed spot), legs along the walls ~64 cm (area ~0.20 m2), its surface at the moulding's lower edge, ~12 cm below the main ceiling (tape: 243 full / 231 underside on the raised side; main on the lower side 274-275). Kitchen and entrance sides have no salon frame; the entrance has its own.

**Reader output (new keys; earlier keys unchanged).**
- Per wall `crownMoulding {run, rise, observed}` (null when < 25 % of the observed slices hold room-facing slope cells): room-facing slope cells within 0.45 m of the wall, the corner legs (0.8 m at each end of a wall >= 2.2 m) left out; `run` = distance from the wall line to the end of the last 5 cm slope bin; `rise` = largest median drop below the wall's main ceiling of the bins from the second on (samples more than 0.20 m under main are the wall and are dropped).
- `cornerProbe[]` for every convex corner (60-120 deg, both walls >= 1 m): `observed` (share of the zone a, b >= 5 cm, a + b <= 0.60 m with a strong sample), `strong`, `weak` (single-sample down cells, count 1-2) and `weakDrop` (>= 3 of them), `onset` [A, B] (distance from the corner where wall-side samples begin along each wall, 30 cm strip), `lowWindow` (flat cells 5-25 cm under the corner's own ceiling within 0.40 m of the nominal corner and a + b <= 1.3), `patch` (a patch of the small-patch detection lies in the triangle).
- `cornerPanels[]` `{corner, at, basis: "cells", legA, legB, drop, observed, confidence}`: flat cells 5-25 cm under the corner's ring, legs 0.3-1.1 m (leg = max a + b of the panel cells within 15 cm of a wall), triangular fill 0.55-1.5, cells just outside the hypotenuse back at the ceiling (a plateau that goes on is a zone), >= 30 % of the zone observed; MEDIUM from 60 % observed and 25 cells, else LOW. The `onset` is evidence only and never makes a panel: a flat and a cornice-only ceiling with a 0.62 m hole at one corner give onset 0.5 / 0.5 exactly like the salon corners (negative control, in the tests). Never a band, never `frameFit` / `openFrames`. A panel's small patch moves from `areas` to `rejected` ("corner panel").
- Patches: only when `cornerPanels` is not empty, slope cells within 0.20 m of a wall and <= 0.20 m under main are not patch cells (a cornice would join the four panels into one ring). On L1, L2 and L5 (both placements) every earlier key is byte-identical to the Rev 4 code (zones 6.51 / 6.20 m2, edge run 15.6 / 11.3 cm, areas, hanging part 0.872 x 0.268 / 0.894 x 0.246 m, wall contact, wall states); the only differences are the new keys. Excluding those cells unconditionally moved the L1 zone to 6.36 m2, its edge run to 13.3 cm and an L1 strip patch 0.35 -> 0.24 m2: not done.
- Alignment: the CLI `--refine` path gives L1 `processed` and L2 `none` (unplaced: levels only, no corners). Numbers below are therefore for L1 under both (live = `ceiling_block(raw)`, processed = `--refine`) and L2 under live. The placement spread (LV-2 Rev 4, up to ~0.36 m) is of the order of the 0.64 m legs.

**Salon corners (zone observed share; weak = single-sample cells; onset A / B in m; lowered cells 5-25 cm under the ceiling in the 1.3 m window).**

| scan, placement | corner | observed | strong / weak (weak drop) | onset A / B | lowered cells | patch found | cornerPanels |
|---|---|---|---|---|---|---|---|
| L1 processed | (2.23, -8.0) | 0.00 | 0 / 3 (4.2 cm) | 0.70 / 0.50 | 0 | no | none |
| L1 processed | (7.23, -5.32) | 0.00 | 0 / 1 | 0.40 / 0.60 | 0 | no | none |
| L1 live | (2.23, -8.0) | 0.36 | 18 / 16 (0.4 cm) | 0.15 / 0.10 | 0 | no | none |
| L1 live | (7.23, -5.32) | 0.06 | 3 / 10 (2.7 cm) | 0.15 / 0.20 | 0 | no | none |
| L2 live | (2.04, -8.03) | 0.00 | 0 / 8 (4.7 cm) | 0.65 / 0.45 | 4 | no | none |
| L2 live | (7.12, -5.48) | 0.00 | 0 / 0 | 0.35 / 0.50 | 1 | no | none |
| L5 control (4 corners, live and processed) | | 0.12-0.96 | | 0.0-0.15 | 0 | no | none |

- No lowered patch of ~0.2 m2 and 12 cm drop is in any of the four salon corners: 0 lowered cells (L1), 4 and 1 (L2, under the 8-cell minimum). The triangles are almost unobserved: 0.00 of the zone (L1 processed, both corners; L2 live, both), 0.36 and 0.06 (L1 live: 18 and 3 flat cells, at the ceiling). The few single-sample cells read 3-5 cm under the ceiling (range 3.9-4.0 m, 62-66 deg incidence), not 12 cm.
- The existing small-patch detection found none (the patches of both scans are the entrance plateau, the hanging part and the kitchen zone; none lies at a salon corner).
- Wall-side onsets of the salon corners: 0.35-0.70 m (mean 0.52) where the placement keeps the walls (L1 processed, L2 live), 0.10-0.20 m on L1 live; L5 control corners 0.0-0.15 m. These are samples absent within ~0.5 m of the corner, which a corner the phone did not point at shows as well (negative control). So the scans neither confirm nor refute the 64 cm legs or the 12 cm drop: 0 `cornerPanels`; the only direct reading (single-sample cells) is 3-5 cm under the ceiling at 3.9-4.0 m range.
- L5 control: no `cornerPanels`, no band; every L5 corner probe has onset <= 0.15 m.

**Crown moulding per salon wall (13 x 10-12 tape).**

| scan, placement | wall (length) | run | rise | observed |
|---|---|---|---|---|
| L1 processed | 0 (5.68) | 0.30 | 0.063 | 1.00 |
| L1 processed | 9 (6.66) | 0.30 | 0.028 | 0.95 |
| L1 processed | 1 (3.91, flat) | 0.20 | 0.000 | 1.00 |
| L1 live | 9 (6.66) | 0.35 | 0.054 | 1.00 |
| L1 live | 1 (3.91) | 0.10 | 0.000 | 1.00 |
| L2 live | 8 (6.65) | 0.30 | 0.073 | 1.00 |
| L2 live | 1 (3.90) | 0.10 | 0.000 | 0.71 |
| L5 (4 walls) | | 0.05-0.25 | 0.000-0.013 | 0.64-1.00 |

Slope cells at the walls tilt 59 -> 42 deg, all room-facing (facing 1.0), to 0.23-0.30 m of the wall line. The run is 2 x the tape (5 cm bins + placement spread), the rise 3-7 cm against 10-12 (the steep lower face is a wall point, not a slope cell; the first 5 cm bin is not read).

**Synthetic tests (seeded; 7 new, 29 in the file, all pass; the whole lv1 suite 139 tests pass).** Cornice 13 x 11 cm + four 64 cm triangles at 12 cm: 4 `cells` panels (legs 0.64 +-0.12, drop 0.12 +-0.02, observed >= 0.9, MEDIUM), the four patches in `rejected` (and no ring-shaped zone), no band / frame / area, `crownMoulding` run 0.15 +-0.10 / rise 0.06 +-0.04 on all four walls; cornice only: no panel; plain: none and no `crownMoulding`; kitchen-like 2.7 x 2.7 m plateau: one zone, no panel; owner / tray / open3 forms: no panel; a hole of 0.62 m at one corner: flat and cornice ceilings give no panel (onset 0.5), `corners` gives the three observed panels only; seeds 2-5 with 8-9 mm noise and 15 % dropouts: >= 3 panels, drop 0.12 +-0.035, plain and cornice-only stay empty. `RoomProbeReleaseGuardTests.py` (9 tests) pass.

**Representation (schema read, no change).**
- Triangular corner panel: expressible today. `CeilingAreaSchema` (`packages/scene-schema/src/index.ts:307`) extends `AreaBaseSchema` (:243) with `polygon` (3-64 points, :250), `elevation` (drop), `transition` CHAMFER (:300-304, :310), `thickness` (:316). Cap `CEILING_MAX = 64` areas, `CEILING_VERTEX_BUDGET = 2048` (`packages/scene-engine/src/areaLimits.ts:9,13`; `TOO_MANY_CEILING_AREAS` `ceilingAreas.ts:581`). A triangle on two wall edges: the legs lie wholly on walls (no slope), the hypotenuse is a whole free edge and takes the CHAMFER (`chamferGeometry`, `ceilingAreas.ts:327`; the slope lies inside the outline, so legs ~0.64 + run 0.13 with the flat remainder smaller). Four corners = four areas (read from the code, not run). The recessed spot = `holes` (:257).
- Crown moulding / cornice: NOTHING at room level. `cornice` exists only on a kitchen run (`index.ts:963`, height 0.02-0.2 + finish, derived from a run's carcass) and as a catalogue category `structure.cornice` "Kartonpiyer" (`taxonomy/registry.ts:162`), no geometry. `ceilingFrame.profile` (`index.ts:350-356`, max 8 steps `frameProfile.ts:21`) carries a wall-side cross-section but only as a closed ring along every floor-polygon edge; it cannot leave the wall at a corner and run diagonally. A moulding at the wall only (no ring) and a diagonal moulding on the hypotenuse need a schema change: a ceiling trim (profile run x rise, per wall or per area edge, with an option "diagonal at the corner"), or `CeilingArea.transition` kind with the slope on the wall side.
