# LV-5d — Straight ceiling steps and sloped ceilings from the scan (spec)

Status: rev 2, 2026-11-13 (building-architect review applied, §8). Covers the two detection items of `LV-00-plan.md`: **LV-5c-d** (the diagonal or
wall-to-wall ceiling step, drawn by hand since LV-5c) and **LV-5e-d** (sloped transitions, drawn by hand since
LV-5e). Uses the ceiling core of `LV-5a-tray-ceiling.md` §3–§4, including the slope class of the sampler. Thresholds
marked † come from LV-1 and the offline step. Specs only until the owner says otherwise. After LV-5a.

## 1. Goal

The scan proposes, with a tap to confirm:

- a ceiling that steps down along one straight line from wall to wall, at any angle (a ceiling area with a `split`);
- the way a lower ceiling meets the main one when that is a slope and not a vertical step (`transition: CHAMFER`
  with its run, or `FULL`).

## 2. Current state (verified on main 59a93340)

- Drawing by hand exists: `split {a, b, side}` on a ceiling area (LV-5c), `transition {kind: 'CHAMFER', run} |
  {kind: 'FULL'}` on areas and on the frame (LV-5e). CHAMFER works on rectangle, polygon and split areas and on the
  frame; FULL on split areas and the frame only. An area edge that lies partly on a wall is refused with a slope.
  Chamfer angle limits `CHAMFER_MIN_ANGLE`–`CHAMFER_MAX_ANGLE` (85°).
- LV-00 correction 3: height clustering spreads a slope over many bins; the extractor must fit planes.
- The grid's down class ends at 15° of tilt, so steeper faces are not sampled today (LV-5a §3 adds the slope class).
- The owner's salon: the frame's inner edge is sloped. Border width and slope run are not yet given in cm.

## 3. Detection (normalizer and extractor, from `architecture.ceiling.patches`)

### 3.1 Straight step (LV-5c-d)

1. Two flat patches at different heights (difference ≥ 5 cm†) share a boundary.
2. Total-least-squares line through the boundary cells; RMS ≤ 5 cm†; both ends reach a wall (within 10 cm† of a
   wall or its extension) → `split {a, b, side}` with `side` pointing to the lower patch, ends snapped to the walls
   and rounded to the centimetre.
3. The split polygon derived by the engine (`ceilingAreaOutline`) must overlap the lower patch with IoU ≥ 0.85†.
   Else the lower patch goes to LV-5b's classification (bulkhead, soffit).
4. `elevation` = the height difference, rounded to the centimetre.
5. The main ceiling is the **higher** side (LV-5a §4.4: the highest plateau), whatever the sizes of the two sides;
   the area is the lower side. Confirming the step sets `ceilingHeight` to that height in the same undo step
   (LV-5a §6).

### 3.2 Sloped transition (LV-5e-d)

A slope patch lies between a lower surface and the main ceiling.

1. **Band slope → CHAMFER.** The slope patch is a band along the free edges of a lower area (or of the frame, LV-5a
   §5): its high edge at `mainHeight` (within 2 cm†), its low edge at the area's height. `run` = the horizontal
   extent of the fitted plane across its fall direction (read as d10–90 / 0.8 on the profile, as in LV-5a §5.3),
   rounded to the centimetre. The area's outline is where the ceiling **starts** to drop (the high edge of the
   band), as the schema defines. Slopes of 3°–15° come from down-class cells, steeper ones from the slope class;
   both are read.
2. **Whole slope → FULL.** One slope patch spans from a straight high edge (a line from wall to wall, **at
   `mainHeight`**: the engine's `fullSplitGeometry` always starts at the ceiling height on the cut) down to a wall,
   with no flat part at the low side over 0.25 m²: a split along the high edge with `transition: FULL`,
   `elevation` = the drop at the lowest point. The engine's plane falls perpendicular to the cut, so the fitted
   fall direction must lie within 10°† of that; else "measured, not drawable". A slope that starts at a wall top
   (no flat ceiling at all on the high side) is not representable and is "measured, not drawable".
3. **Tilt** of the fitted plane is reported; the chamfer angle `atan(drop / run)` must lie inside the engine's
   limits, else the candidate is offered with a vertical step and the line "Eğim ölçüldü, bu eğimle çizilemedi".
4. A slope patch that fits neither (two slopes meeting at a ridge, a slope ending in mid-room, a curved vault) is
   **measured, not drawable**: the card shows the tilt and the drop and says so.

### 3.3 Order with the other ceiling specs

Frame (LV-5a) → straight step (§3.1) → bulkhead, soffit, beam (LV-5b). A slope patch decorates whichever of those
it borders (§3.2). One patch is used once.

## 4. What the person sees

- Step: "Tavan bir çizgi boyunca 20 cm alçalıyor" with the plan and the line; **Doğru / Düzelt / Kaldır**. Düzelt:
  drop (1 cm), **Alçak tarafı değiştir**, line ends along their walls (5 cm), transition Dik / Eğimli / Tamamen
  eğimli with the run.
- Slope on a frame or area: the candidate's card adds "Kenarı eğimli (yatay ≈ 30 cm)".
- Not drawable: "Tavanda eğim ölçüldü (≈ 25°, 60 cm düşüş), henüz çizilemiyor."
- Nothing is added without a tap. No technical words.

## 5. Accuracy targets and gates

| Gate | Threshold | Decides |
|---|---|---|
| G5d-step | a real straight step: drop within 3 cm, line ends within 10 cm of the tape | shipping the step candidate |
| G5d-run | the owner's salon frame: run within 10 cm of the tape, in at least 2 of 3 scans | offering CHAMFER instead of a vertical edge |
| G5d-tilt | a sloped ceiling whose low end is at 1.8 m or higher with a drop of 1.0 m or less (the engine's range and headroom rules; cells under 1.8 m are not read): tilt within 5°, drop at the low wall within 5 cm. A typical attic or under-stair slope goes lower and is "measured, not drawable" | offering FULL |
| G5d-false | flat ceilings and vertical steps: no slope offered; a curtain hanging under the ceiling, a pendant lamp shade and a sloped duct cover are not slopes | all of the above |
| G5d-sample | slope cells exist on the owner's sloped edge in the DEBUG scans (count, MAD, tilt by range) | whether slopes can be read at all; if not, slopes stay hand-drawn and this spec ends at §3.1 |

Limits to state: a 5 cm cell across a 20–30 cm run gives 4–6 cells; the run is a ± 10 cm reading, not a survey. A
slope seen only from far below at a grazing angle may return no high-confidence depth.

## 6. Tests

- **Swift host tests, synthetic cells**: two flat levels with a diagonal boundary; a boundary ending 8 cm short of
  a wall; a frame with a 30° edge; an area with chamfer on three free edges; a whole slope from a ridge line to a
  wall; two slopes meeting at a ridge (not drawable); a vertical step seen with 2 cm drift (must not read as a
  slope); a curtain (near-vertical, wall class, ignored).
- **Normalizer (Jest)**: split fit and IoU, CHAMFER run and angle limits, FULL, order of §3.3, not-drawable lines,
  payload key lists, origin.
- **Engine**: nothing new; the candidates must pass `validateCeilingAreas` (`CEILING_TRANSITION_INVALID` cases are
  reused as candidate failures).
- **Device (owner)**: salon (frame + slope) with the tape; one room with a real straight step or a sloped ceiling
  when available.

## 7. Open points

1. The owner's tape: frame border width and slope run (asked since LV-5e).
2. Pitched ceilings with a ridge need more than one area (LV-5b's limits allow two FULL splits) and a
   decision at CV2-23 C7; until then they are "measured, not drawable".
3. FULL on a rectangle or polygon area is refused by the engine today; this spec does not change that.

## 8. Review record (rev 1 → rev 2, building architect)

1. Run convention aligned with the engine and LV-5a (§3.2.1). 2. Main ceiling = the highest plateau; confirming
sets `ceilingHeight` (§3.1.5). 3. FULL starts at the ceiling height on the cut and falls perpendicular to it;
wall-top slopes are not drawable (§3.2.2). 4. G5d-tilt needs a fixture the engine can hold (§5). 5. Gentle slopes
come from down-class cells (§3.2.1). 6. Order with LV-5b: straight steps are emitted here only; LV-5b never emits a
`split` (LV-5b §4.3).
