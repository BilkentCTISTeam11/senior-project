# P3-2g-h — Upper cabinets, wall thickness from partial faces, walls hanging from the ceiling

Status: spec **rev 2**, 2026-11-04. The architect asked for changes to rev 1; §10 applies them and overrides §1–§7 where they differ. **Part C moves to its own spec, P3-2g-i.** The owner asked for these fixes after E12 on 2026-11-04 and agreed to work from the
existing data (2026-11-03 raw fixture plus the saved 2026-11-04 home room), with no new export.
Branch: `feature/p3-0-home-model`. Paths are under `apps/mobile/src/` unless stated.

## 1. Field findings
Sources:
- the home scan "Evi tara" of the salon, saved room `01a1a369`, 2026-11-04;
- the single-room raw fixture `capture/__fixtures__/field/salon-room-2026-11-03.json`.

**F1. Upper cabinets became a dropped ceiling.** The upper cabinets over the kitchen peninsula (2.66 × 0.55 m, bottom
at 2.19–2.20 m, top at the ceiling) are a RoomPlan `storage` box.
- `captureClassify.ts:155` (S2) classifies them as a bulkhead before the wall-cabinet rule S7 runs (`:164`). S7 only
  takes bottoms of 1.3–1.9 m.
- `structures.ts:57-60, 115-128, 161-165` then turns the largest S2 box into the room's single `ceilingArea`, and
  `flow.ts:69` removes the object.
- The area is validated against the outline only, so it crosses the kept interior wall W1.
- The home flow converts it silently: there is no "Building parts" card there (`homeUploader.ts:680`).
- The owner says it is a cabinet with shelves.

**F2. The thick wall came out 10 cm.** W1 is 1.91 m long, but 0.10 m deep instead of 0.32 m: only the kitchen face
survived.
- In 2026-11-03 the same wall was three pieces:
  - the kitchen face, 1.84 m;
  - the hall face, 1.86 m, 0.32 m away;
  - a 0.32 m end cap.
- Possible causes:
  1. RoomPlan gave no hall face.
  2. The P3-2g-g second-face drop (`interiorWalls.ts:472-473`) removed it without passing on the thickness.
  3. The face was refused next to the hall door.

**F3. Corner fragments.**
- W3 (0.44 m) and W4 (0.20 m) are one pier at the hall passage: W3 is its side and W4 its end face, about 0.25 m.
- They are joined as an L, but each is 0.10 m deep, so the plan shows two thin walls instead of one pier.

**F4. Walls hanging from the ceiling.** The owner asked whether an interior wall can hang from the ceiling. WALL
structures are always drawn from the floor to the ceiling, and the room has a single ceiling-area slot.

## 2. Part A: upper cabinets are objects (`packages/scene-engine/src/captureClassify.ts`, `capture/structures.ts`, `flow.ts`)
**A1 Classification.** Before S2, a box becomes `kitchen.wall_cabinet` (an S7 extension) when all of these hold:
- its raw category is `storage`;
- its depth is 0.25–0.60 m;
- its bottom is ≥ 1.30 m. There is no upper limit when its top is within 0.10 m of the ceiling.
- either the nearest section label is kitchen, or a sink, hob, oven, stove, dishwasher, fridge or base cabinet lies
  within 1.0 m of it in plan.

S2 still applies to everything else, for example a ceiling-height box over a corridor.

**A2 No crossing.** A ceiling area that crosses a kept interior WALL structure is not created.
- "Crosses" means the wall's footprint and the area overlap by more than 2 cm.
- The bulkhead then stays an object with the existing reason `'bulkhead'`.

**A3 Kept, not deleted.** When a bulkhead is converted, its object stays in `capturedObjects` with `visible: false`,
instead of being removed (`flow.ts:69`). This uses the P3-2g-f part C visibility mechanism.

**A4 Undo in the home sheet.** When the room has a ceiling area that came from a bulkhead object, the home openings
sheet shows one row:
- TR "Tavan basamağı · {{w}} × {{d}} m · {{drop}} cm" / EN "Dropped ceiling · …";
- action TR "Bu bir dolap" / EN "It is a cabinet".

The action PATCHes `ceilingAreas: []` and `capturedObjectVisibility: [{ id, visible: true }]` in the existing Save. The
plan draws the area's outline dashed while that row is selected.

**A5 Same rules on both screens.** The single-room "Building parts" card keeps its switch. Its default follows A1/A2.

## 3. Part B: wall thickness from partial faces (`capture/interiorWalls.ts`)
**B1 Second-face drop keeps the thickness.** When a plain piece is dropped as a second face (P3-2g-g rule), the kept
wall:
- takes depth `min(gap + its own depth/2, 0.5)`;
- keeps its own outer face fixed;
- moves its centre towards the dropped face.

**B2 End caps.** A plain piece is an end cap when all of these hold:
- it is perpendicular (within 5°) to a kept wall;
- it is 0.08–0.50 m long;
- it meets that wall's end (within depth/2 + 0.02 m);
- its far end is raw or ends on the outline.

Then:
- the kept wall's depth becomes the cap's length, capped at 0.5 and placed on the cap's side;
- the cap is dropped;
- the kept wall's end is moved to the cap's outer face.

This covers 2026-11-03 W12 and the 2026-11-04 pier (W3 + W4 → one wall of about 0.44 × 0.25 m).

**B3 Validation.** The B1/B2 result goes through the existing validation. If the thicker wall is refused, it falls
back to the thin wall and the cap is kept. Thickness never costs an opening.

**B4 Manual thickness.** Every interior wall row in the home sheet gets a thickness stepper:
- ±1 cm, 5–50 cm;
- one face stays fixed, and a two-chip choice "Sabit yüz: 1 / 2" picks which;
- `structuresPatchBody` already sends `depth`.

This fixes cause 1 in F2, where no face was ever given.

## 4. Part C: walls hanging from the ceiling
**C1 Schema.** `RoomStructureSchema` (`packages/scene-schema/src/index.ts:226-235`) gets optional `bottom`, for WALL
only.
- `bottom` is the height of the wall's underside above the floor.
- It must be ≥ `ceilingHeight − 0.9` and ≤ `ceilingHeight − 0.1`, and leave ≥ 1.80 m headroom.
- When it is absent, the wall stands on the floor.

**C2 Engine.**
- `structureMesh` (`extrude.ts:726-813`) draws the wall from `bottom` to the ceiling, with an underside face.
- `validateStructures` skips DOOR_SWING and BLOCKS_OPENING for a hanging wall.
- A hanging wall carries no structure openings.
- Baseboards (`extrude.ts:1088`) and the walkway check (`validation.ts:750-755`) skip it.

**C3 API.** `bottom` passes through the existing parse and validation (`rooms.service.ts:695-708`). Add spec tests for
range, headroom and openings refused.

**C4 Mobile.**
- The adder gets a "Tavandan sarkan" / "Hangs from the ceiling" switch with a drop stepper: 10–90 cm, ±5 cm, default
  40 cm.
- `structuresPatchBody` sends `bottom`.
- `FloorPlanCanvas` draws hanging walls dashed.
- Wall rows say TR "tavandan {{drop}} cm" / EN "hangs {{drop}} cm".

**C5 Web.** The editor renders the hanging wall through C2. Editing `bottom` in the web editor is out of scope.

## 5. Tests
**Part A:**
- the 11-03 fixture: the peninsula, fridge and oven uppers become `kitchen.wall_cabinet` and none becomes a ceiling
  area;
- a ceiling-height box over a corridor still becomes a bulkhead;
- an area crossing a wall is not created;
- conversion keeps the object hidden;
- the A4 PATCH body;
- `captureClassify` unit cases at the boundaries (depth 0.25 / 0.60, bottom 1.30).

**Part B:**
- B1 depth and centre;
- B2 on 11-03 W12 (thick wall 0.32, cap dropped) and on a synthetic 11-04 pier (W3 0.44 + W4 0.20 → 0.44 × 0.20–0.25);
- B3 fallback;
- B4 stepper and fixed face in the PATCH.

**Part C:**
- schema;
- `validateStructures`;
- `structureMesh` vertex heights;
- walkway skip;
- API spec;
- the adder switch and payload;
- dashed drawing.

**Updated existing tests:** `captureFieldScans` and `interiorWalls` expectations change where thickness or classes
change.

## 6. Phone test (E13)
1. Rescan the salon with "Evi tara".
2. The kitchen uppers are cabinets, with no dropped ceiling crossing the thick wall.
3. The thick wall's thickness is close to 32 cm, or can be set with the stepper.
4. The corner pier is one wall.
5. Add a hanging wall and check it in the editor.

## 7. Commit order
1. A, which includes a scene-engine change shared with the web and API.
2. B, mobile only.
3. C: schema, engine, API, mobile and web.

Each part has its own review.

## 8. Out of scope
- A raw-scan export for "Evi tara".
- Re-normalising saved rooms. Saved rooms get the B4 stepper and the A4 undo only.
- A `bottom` editor on the web.
- More than one ceiling area per room.

## 10. Rev 2 changes (architect review of rev 1)
These override §1–§7 where they differ.

**Corrections to §1.**
- **F1.** The saved area does not cross W1: they are 17.5 cm apart. F1 is fixed by A1 alone. A2 stays as a safeguard.
- **F2.** The second-face drop only runs when the gap is ≤ 0.30, and here the faces were 0.32 apart. So cause 2 cannot
  apply. The F2 field case is fixed by B4, the manual thickness stepper. B1 and B2 fix other cases.
- **Classifier scope.** Only the mobile normaliser calls `classifyCapturedObjects`. A1 therefore affects new scans
  only.

**R1 A1 rule.** A raw `storage` box becomes `kitchen.wall_cabinet` instead of S2 when all of these hold:
- its depth is 0.25–0.60 m;
- its bottom is ≥ 1.30 m. The upper limit is 1.90 m, unless the top is within 0.10 m of the ceiling; then there is no
  upper limit.
- either:
  - its plan footprint overlaps a floor-standing object below it by ≥ 30%. Floor-standing means bottom < 0.2 m: raw
    `storage` 0.8–1.0 m tall, `kitchen.sink`, or `appliances.hob|oven|stove|refrigerator|dishwasher`;
  - or one of those objects lies within 1.0 m of it in plan, using the start keys.

The kitchen floor is often a raised area that the scan does not report, so section labels and S6 are not required.

**R2 Hint.** `scanHints.ts:50-56` and `hintThresholds.ts:13-14` use the same rule, so the cabinets no longer raise
POSSIBLE_BULKHEAD. The open-plan expectation (`captureFieldScans.test.ts:33`) is updated and listed in the notes.

**R3 A2.**
- The check runs against the kept hosts, the plain walls, and walls or columns converted from objects. It runs before
  the largest-only pick (`structures.ts:160-165`).
- "Crosses" means a penetration of more than 2 cm measured perpendicular to the wall.
- An object refused for this keeps the new reason `'wall'`. TR "Bir iç duvarla kesiştiği için tavan basamağı
  yapılmadı" / EN "Not made a dropped ceiling because it crosses an interior wall".

**R4 A3.** Only the converted **bulkhead** ids stay as hidden objects. Columns or walls converted from objects, and
level ids, are still removed (`flow.ts:69`).

**R5 A4.**
- **Link.** An area is linked to its object when a hidden `structure.bulkhead` object's axis-aligned footprint and
  drop match the area within 3 cm.
- **"Bu bir dolap":**
  - removes the area (`ceilingAreas: []`);
  - shows the object again;
  - retypes it to `kitchen.wall_cabinet` if the room PATCH supports a category change. If it does not, the object
    shows with its stored category, and the notes record this as a follow-up.
- **Saved rooms with no linked object** (such as `01a1a369`): the action only removes the area. The copy says so.
- **Plumbing:**
  - `ceilingAreas` goes into `RoomInteriorBody` (`homeCapture.api.ts:64`);
  - the loaded areas are passed to the sheet's plan instead of the hard-coded `[]` (`HomeRoomOpenings.tsx:446`).

**R6 B1 formula.** Faces are face lines, and `gap` is the face-to-face distance.
- `depth = clamp(gap, 0.08, 0.5)`, centred halfway between the faces.
- The wall keeps the extent of the longer face.
- This applies in the merge phase, before the near-miss/L pass (`interiorWalls.ts:497-530`) and before `trimOf`.

**R7 B2.**
- Caps are detected on the raw pieces before `clipSpan`'s near-miss extension. The length range is 0.20–0.50 m,
  because pieces under 0.20 are already removed.
- **Tie-break:** the longer piece is the wall and the shorter one the cap.
- **Without corroboration**, a cap must be ≤ 0.35 m. Corroboration means a parallel face about one cap length away.
- **Negative test:** a real L return of 0.45 m with no parallel face is not a cap.
- **Expected result:** the 11-04 pier becomes one wall, W3 0.44 m long with W4 0.205 m as its depth.
- **11-03 test:** the thickness is already 0.3236 from the face pair. The test checks only what changes (the end
  position) and that W12 is gone.
- **Ground-floor fixture:** the "all depth 0.1" assertion (`captureFieldScans.test.ts:81-82`) is updated wherever B1
  thickens a wall.

**R8 B4.**
- The fixed face is drawn on the plan as a solid copper line while the stepper is in use.
- **Default fixed face:** for a scanned wall, the face that was scanned. For a saved room, the face toward the room's
  centroid.
- The wall is re-validated on every step, and a refusal is shown as status text.
- Steps are ±1 cm and ±5 cm.
- Walls that T into the moved face are re-trimmed with the existing reanchor code. If that is not possible, the notes
  record it.

**R9 Part C.** Moved to P3-2g-i, with its own spec and architect review. That spec must:
- compare "WALL with a `bottom`" against "a beam is a ceiling area" (several areas, with rotation);
- cover every consumer:
  - the web structure form;
  - `structuresPatchBody`;
  - older APIs that drop unknown keys;
  - the surfaces;
  - item collisions;
  - `captureChecks`;
  - the walkthrough collision;
- define local floor and ceiling headroom (`floorElevationAt`, `MIN_HEADROOM`).

**R10 Commits.**
1. A1 together with the hint and the fixture expectations.
2. A2–A5.
3. B1 and B2.
4. B4.

Rebuild the `scene-engine` dist for device builds.

## 11. Implementation notes

### Part B4 (2026-11-04)

**Control.** A selected WALL row in the home openings sheet shows "Kalınlık: n cm", −5/−1/+1/+5 cm (a step that
would leave 5–50 cm is disabled) and the "Sabit yüz: 1 / 2" chips. Face 1 is the wall's local +Z face
(`interiorWallFaces`' first), face 2 the other. The plan draws the fixed face as a solid copper line (7 pt, wider than
the 4 pt selected outline) while the row is selected, read-only included. Logic: `apps/mobile/src/capture/wallThickness.ts`.

**Default face.** The face toward the polygon's area centroid. It is stored the first time a step uses it, so it
never flips when the centre moves. The sheet only edits saved rooms, so the "scanned face" default does not apply.

**Geometry.** Only the centre moves, across the wall; length, direction and the wall's own opening offsets stay. Steps
are whole centimetres (a scanned 32.36 cm wall steps to 33 / 31).

**Validation.** Each step runs `validateStructures` (room, outer openings) and `validateStructureOpenings` (fit,
overlap, junctions) on the result, plus "lies on another interior wall" and "covers a column". Only issues the step
adds refuse it; the first one is shown as `Kalınlık değişmedi, n cm kaldı. <reason>` and the draft keeps its value.

**T/L re-trim.** `reanchorStructures` only re-attaches walls to the room outline, so it cannot be reused here.
`retrimmedTees` is the interior counterpart: a wall roughly square to the edited one (within 5°) whose end lies on the
moved face (±3 cm), or a T from the moved side that ends up to half the thickness inside the wall, moves that end with
the face; its other end stays. A wall from the fixed side whose end lies inside the wall and would poke out of the
thinner wall (a centre-line join, 20 → 8 cm) is pulled back onto the new moved face. When the moved end is its local
−X end, its opening offsets shift so the openings stay in place; an offset that would go below 0 refuses the step
(`STRUCTURE_OPENING_FIT`, since the engine only checks the far end and the schema needs offset ≥ 0). The status names
the walls that followed.

**Undo.** A step back to the loaded wall's rounded thickness, with the same face where the loaded wall had it, restores
the loaded wall exactly. Re-trimmed walls and offsets within 1 mm of their loaded values do too. So +1 then −1 leaves
nothing to save, and a 32.36 cm wall comes back as 32.36.

**Repeated refusal.** The same refusal text again is announced directly, because the unchanged live region stays quiet.
On Android only the live region speaks, so a repeat there is silent. On the 2026-11-01 salon, S1 thinner keeps the L with S2; S1
thicker with face 1 fixed is refused (S2's passage would sit in the junction).

**Checks.** New suites wallThickness (16) and wallThicknessPlan (1); full mobile jest 1958 passed; tsc and eslint clean.

### Part B1/B2 (2026-11-04)

**Thick spans pair by face bands.** When either span is thick, `mergePair` uses the union of the face bands. Without
this, a capped wall was thinned again when pairing re-ran.

**Cap depth.**
- The depth runs from the wall's face away from the cap to the cap's far end. This replaces the cap's length from R7.
- The 2026-11-04 pier comes out **0.436 × 0.255 m**.
- A cap that crosses the wall's line spans from its near end to its far end.

**Wall end.** The end never extends past the scanned extent.

**Corroboration.**
- A cap on a wall that carries openings always needs corroboration.
- Without corroboration, a cap must be ≤ 0.35 m.
- Corroboration means a parallel face at the cap's far end, within 0.05 m.

**Clamp.** The 0.5 m clamp keeps the kept wall's own face fixed.

**`THICKEN_MIN`.** A face thickens a wall only by more than 1 cm. The ground-floor face EDC8BE sits 1.8 mm away.

**Ends that get a cap.**
- A cap only attaches at a wall end that is `raw`.
- The cap's own near end must be raw, and its far end raw or on the outline.

**Field fixtures.** On 10-09 open-plan, 10-09 ground floor and 11-03 salon, the output is byte-identical to before.
The 11-03 W12 is an outline edge, so B2 does not apply to it.

**Known risk.** A real short return (≤ 0.35 m) at the free end of a plain wall without openings is taken as an end
cap.

**Checks.**
- interiorWalls, captureFieldScans and interiorWallsFlow: 92 passed.
- Full mobile jest: 1937 passed.

### Part A (2026-11-04)

**Cabinet rule (`upperKitchenCabinets` in scene-engine).** The classifier and the scan hint share this rule.
- **"Floor-standing"** means a bottom below 0.5 m. Both field kitchens stand on a 0.33 m platform that the scan does
  not report.
- **Sink and hob** count at any height through the 1 m distance route, because they sit on the worktop.
- **Bottom above 1.90 m.** This is allowed only when the top is within 0.10 m of the ceiling. Such a box needs:
  - ≥ 30% plan overlap with a floor-standing base or appliance below it;
  - that object's top no more than 0.10 m above the box's bottom.

  No distance route and no sink route apply here. A box sitting on another upper cabinet is a soffit and stays S2.
- **Raw storage as a base.** It counts by ≥ 30% overlap. Through the distance route it counts only when it is 0.5–0.7 m
  deep.
- **Platform scanned with the base.** A floor-standing storage box with its top at 1.0–1.25 m also counts as a base.
  This covers the 10-09 peninsula, where the platform and the base were scanned as one box.
- **Bathroom exclusion.** No kitchen is assumed within 2 m of a toilet, bathtub, shower tray or shower enclosure.

**Field results.**
- **11-03:** the oven, peninsula and fridge uppers are S7, with no ceiling area.
- **10-09 open plan:** the three uppers are S7, and the POSSIBLE_BULKHEAD hint is gone.
- **10-09 ground floor:** unchanged.

**A2.** It checks WALL structures only. A column under a dropped ceiling is normal. A refused bulkhead gets the reason
`'wall'`.

**A3.** Converted bulkheads stay as hidden objects. The scan summary leaves out only the other converted objects, so
the object attributes line up again.

**A4.**
- An area is linked to its object by a hidden `structure.bulkhead` whose footprint edges and drop match within 3 cm.
- **Save sequence.** Save sends `ceilingAreas: []` and the visibility change. Then
  `PATCH /rooms/:id/captured-objects/:objectId {category: kitchen.wall_cabinet}` runs. The sheet takes its state from
  that answer.
- **Retype failure** (a network error or a 409): the save is kept and the `retypeFailed` line is shown.
- **Saved rooms with no linked object:** only the area is removed.

**Checks.**
- scene-engine: 657 passed.
- Mobile: 1941 passed.
- Web: 1109 passed.
- tsc and eslint: clean.
