# LV-5a — Ceiling surface extraction and the tray ceiling (spec)

Status: rev 1, 2026-11-13. Holds the **ceiling core** that LV-5b and LV-5d reuse, and the first ceiling delivery:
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
   gives the real noise by range), height from 1.8 m to 6 m above the floor. Cells within 10 cm of a wall line are
   kept but marked `edge` (door heads, cornices and curtain boxes live there).
2. **Patches.** Region growing over neighbouring cells whose heights fit one plane within 1.5 cm† (start flat:
   height difference under 1.5 cm between neighbours; a patch with slope cells is fitted as a tilted plane by least
   squares on its cell medians). A patch has: plane (height at its centroid, tilt, fall direction), outline, area,
   coverage, MAD about the plane.
3. **Kinds.** `flat` (tilt under 3°†), `slope` (3°–75°). Patches under 0.25 m²† are dropped unless they are a slope
   band joining two flat patches.
4. **Main ceiling.** The flat patch (or set of flat patches at one height within 2 cm†) with the largest area.
   `mainHeight` is its height above the depth floor.
5. **Lower surfaces.** Every other patch, with its drop below `mainHeight` (for a slope: the drop at its low edge
   and at its high edge).
6. **Rejections, as evidence**: a patch whose footprint lies under 0.25 m² (lamps, the underside of a wall-mounted
   air conditioner, curtain boxes); a patch under 1.8 m (wall cabinets); a patch wholly inside 15 cm of the walls
   (door and window heads, cornices under 15 cm); a patch over a RoomPlan object that reaches the ceiling is kept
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
2. A wall **has a band** when the profile is lower than `mainHeight` by ≥ 5 cm† from the wall out to some width
   `w` ≥ 20 cm† and then rises to `mainHeight`; `drop` is the band's median drop, `w` the distance where the height
   passes half of the drop (the middle of a sloped rise, the foot of a vertical one).
3. A **frame** exists when walls holding ≥ 75 %† of the observed perimeter have a band, their drops agree within
   3 cm† and their widths within 10 cm†, and the middle of the room holds a flat patch at `mainHeight`.
4. **Inner edge.** When slope cells sit between band and middle on those walls, the inner edge is sloped:
   `run` = the median horizontal width of the slope part (the distance between 10 % and 90 % of the rise). Else the
   step is vertical.
5. Observed walls only: a wall whose ceiling was not seen neither supports nor vetoes. Under 50 %† of the perimeter
   observed → no frame is offered; the card of §7 asks for a rescan instead.

```ts
CaptureCeilingFrame { width: number; drop: number; run: number | null; walls: number;   // share of perimeter with a band
                      perimeterObserved: number; widthSpread: number; dropSpread: number;
                      confidence: 'HIGH' | 'MEDIUM' | 'LOW' }
```

Bands on some walls only (a bulkhead on one side, an L) are **not** a frame: they stay patches for LV-5b.

## 6. Normalizer and the room

- `ceilingHeight`: with a confirmed frame, the room's ceiling height becomes `mainHeight` (the middle), measured
  from the room's floor after any re-basing (LV-3 §4). Without a frame, today's median wall height stays; when
  `mainHeight` and the wall height differ by more than 5 cm† with no frame offered, one information line says so and
  nothing changes.
- Frame → `ceilingFrame {width, elevation: drop, transition?}`: `width` and `drop` rounded to the centimetre;
  `transition: {kind: 'CHAMFER', run}` when `run` is known and passes the engine's chamfer limits
  (`ceilingFrameTransitionGeometry`), else vertical with the line "Kenar eğimli görünüyor, dik olarak eklendi".
- The candidate must pass `validateCeilingAreas` (frame range, headroom, `CEILING_FRAME_TOO_WIDE`).
- `origin {source: 'SCAN', confidence, scanElevation: drop, analysis: 'lv5-1'}` on the frame (LV-3s).

## 7. What the person sees

- Card: "Tavanda kenar boyunca 11 cm alçak bir bant bulduk (genişlik ≈ 45 cm)". A small plan with the band
  filled. **Doğru / Düzelt / Kaldır**, as for floors; nothing is added without a tap.
- Düzelt: drop (1 cm), width (5 cm), inner edge Dik / Eğimli with the run (5 cm).
- When the ceiling was mostly not observed: no card; one line "Tavan az tarandı. Tavandaki kot farkları için
  telefonu yukarı doğru tutarak yeniden tarayın." with **Yeniden tara**. Shown only when a lower patch was seen
  somewhere (otherwise flat ceilings would nag everyone).
- No technical words.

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
