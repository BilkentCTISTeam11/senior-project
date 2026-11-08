# P3-2g-i — Walls hanging from the ceiling

Status: spec **rev 3**, 2026-11-08 (§9; rev 2 2026-11-04). The architect approved option 1 with changes; §8 applies them and overrides §3–§6 where they differ.
- **Origin.** The owner asked on 2026-11-03: "interior wall'u sadece yerden mi başlatabiliyorum, örneğin tavandan çıkan
  bir duvar olması…".
- **Split.** P3-2g-h §10 R9 moved this here, and the owner asked on 2026-11-04 for the spec to be written.

Branch: `feature/p3-0-home-model`.

## 1. Problem
- Interior WALL structures always run from the floor to the ceiling (`packages/scene-engine/src/extrude.ts:726-813`).
- A beam, or the upper part of a partition over a passage, cannot be drawn.
- The only partial-height element is the room's single ceiling area: one axis-aligned rectangle per room, rendered
  as a soffit with the ceiling material.

## 2. Options compared
| | **1. WALL with optional `bottom`** | **2. A beam is a ceiling area (several areas, plus rotation)** |
|---|---|---|
| Matches the owner's idea | Yes: "the upper part of a wall" | Partly: it looks like a soffit |
| Finish | Wall paint or products (`structure:${id}`) | Ceiling material only |
| Reuse | Rotation, attachment, junctions, the adder, thickness (P3-2g-h B4) | New list UI on web, rotation everywhere |
| Consumers to change | Mesh, structure and item validation, walkway, baseboards, surfaces, walkthrough, two save paths | Every axis-aligned ceiling consumer, DimensionsTab, capture single-slot logic |
| Live API on `main` | `bottom` stripped silently: the wall saves at full height (200) | More than one area gives 400 TOO_MANY; a room holding them cannot be edited on the old API; old clients wipe beams |
| Migration | None (`Room.document` is Json) | None |

**Decision: option 1.** Its worst back-compat case is a wall going back to full height. A room that cannot be edited
or beams being deleted are worse.

## 3. Design
**I1 Schema.**
- `RoomStructureSchema` (`packages/scene-schema/src/index.ts:226-235`) gets optional `bottom` (metres above the local
  floor), for `kind: 'WALL'` only.
- Rules:
  - `0 < bottom < ceilingHeight − 0.05`;
  - `bottom ≥ MIN_HEADROOM` (`headroom.ts:2`), measured at the wall from the local floor (`floorElevationAt`);
  - the wall's height `ceilingLocal − bottom` is 0.10–0.90 m. `ceilingLocal` uses `ceilingElevationAt`, so a wall
    under a dropped ceiling is measured to it.
- Regenerate `packages/api-client` types.

**I2 Engine.**
- **Mesh.** `structureMesh` draws from `bottom` to the local ceiling, with an underside face. Hole ranges are not
  used, because a hanging wall has no openings.
- **Structure validation.** `validateStructures` skips BLOCKS_OPENING and DOOR_SWING for a hanging wall, checks the
  I1 range, and refuses structure openings on it (`validateStructureOpenings`).
- **Items.** `STRUCTURE_COLLISION` (`validation.ts:596-605`) lets an item through when the item's top ≤ `bottom`.
  Ceiling-mounted items still collide.
- **Skipped by:** the walkway check (`:750-755`), baseboards (`extrude.ts:1088`) and the walkthrough collision
  (`WalkthroughRig.tsx:100`).
- **Surfaces.** `floorArea` does not subtract a hanging wall's footprint; the ceiling area still does
  (`surfaces.ts:5-15`). `structureArea` uses the wall's real height.

**I3 API.**
- No DTO change: `structures` is parsed by the schema, so `bottom` passes through.
- E2E tests:
  - range;
  - headroom;
  - openings refused;
  - a PATCH round trip keeps `bottom`.

**I4 Save paths keep unknown keys.**
- `apps/web/src/editor/structures.ts:97-106` and mobile `structuresPatchBody` (`interiorWallEdits.ts:116-117`) spread
  the stored structure, then apply their edits, instead of rebuilding from a key whitelist.
- This makes a future field safe as well.

**I5 Web.**
- Rendering comes through I2.
- `FloorPlanView.tsx:206` draws hanging walls dashed, with a label such as "tavandan 40 cm".
- The StructuresTab shows `bottom` read-only. Editing it on the web is out of scope.

**I6 Mobile.**
- **Adder.** "İç duvar ekle" gets a "Tavandan sarkan" / "Hangs from the ceiling" switch with a drop stepper:
  - 10–90 cm in ±5 cm steps, default 40;
  - clamped live so the I1 headroom holds. At a 2.5 m ceiling the maximum is 70 cm.
- **Plan.** `FloorPlanCanvas` draws hanging walls dashed.
- **Wall rows.** They say TR "tavandan {{drop}} cm" / EN "hangs {{drop}} cm".
- **Thickness.** The B4 thickness stepper works the same way.
- **No openings.** "Add opening" and passage tools are disabled on a hanging wall, with the reason given.

**I7 Rollout.**
- The live API must carry the schema before any client sends `bottom`.
- The mobile switch is shown only when `GET /me` (or the room response) reports a server capability flag
  `structureBottom: true`. The API adds that flag in I3.

## 4. Parts and order
| Part | Scope |
|---|---|
| **i1** | Schema and engine (I1, I2), with unit tests. |
| **i2** | API and web: I3, I4 (web), I5 and the capability flag. |
| **i3** | Mobile: I4 (mobile) and I6. |

Each part gets its own review. Rebuild the scene-schema, scene-engine and api-client dist for device builds.

## 5. Tests
**Engine:**
- the mesh y-range and the underside;
- validation: range, headroom with a raised floor and with a dropped ceiling, openings refused;
- item collision above and below `bottom`;
- walkway, baseboard and surfaces skips.

**API:**
- e2e for range, headroom and openings refused;
- a round trip keeps `bottom`.

**Web:**
- the form keeps `bottom` on save;
- dashed plan drawing.

**Mobile:**
- the switch and stepper clamp;
- the payload carries `bottom`;
- dashed drawing and the row text;
- the opening tools are disabled;
- the switch is hidden without the capability flag.

## 6. Phone test (E15)
1. Add a hanging wall over a passage: a 40 cm drop, 10 cm thick.
2. Save, then open the editor. The wall hangs from the ceiling and the passage below stays open.
3. In the walkthrough you can walk under it.

## 7. Out of scope
- Detecting beams from the scan.
- Editing `bottom` on the web.
- More than one ceiling area.
- Sloped beams.

## 8. Rev 2 changes (architect review of rev 1)
These override §3–§6 where they differ.

**R1 Store `drop`, not `bottom`.**
- The field is `drop`: metres down from the flat `ceilingHeight`, the same meaning as `CeilingArea.elevation`.
- The mesh y-range is `[h − drop, h]`.
- Rules:
  - `0.10 ≤ drop ≤ 0.90`;
  - `h − drop − maxFloorElevation ≥ MIN_HEADROOM`, where `maxFloorElevation` is the highest raised area that overlaps
    the wall's footprint (`convexPolygonsOverlap` against `raisedAreaCorners`), not a single sampled point.
- Changing the ceiling height therefore keeps the beam's drop. If the headroom rule then fails, the PATCH is refused
  with a STRUCTURE code.

**R2 Across a dropped ceiling.**
- The wall is drawn up to the flat `h`. The part above a dropped ceiling sits inside the soffit.
- When `drop ≤` the ceiling area's elevation over the whole footprint, the beam is hidden. This gives the warning
  `STRUCTURE_HIDDEN_BY_CEILING`, which does not block.

**R3 Rebuilders keep the structure.** These carry the stored structure through (`{ ...stored, ...changed }`), or take
a base structure:
- `reanchorStructures` / `interiorWallFromAttachment` (`packages/scene-engine/src/structures.ts:203-226, 287-293`).
  The API runs these on polygon PATCHes (`rooms.service.ts:290-294`).
- Web `draggedStructure` (`apps/web/src/editor/structures.ts:249`) and the form path (`:86`, `:97-106`).
- Mobile `interiorWallEdits.ts:256` and `structuresPatchBody` (`:116-117`).

Turning the switch off deletes `drop` explicitly.

**R4 API DTO.**
- `STRUCTURE_ITEM_SCHEMA` (`apps/api/src/rooms/dto/room.dto.ts:128-143`) gets `drop`.
- The api-client is regenerated.
- The line "No DTO change" in I3 is withdrawn.

**R5 Capability.**
- It uses the existing `GET /health` capabilities list (`apps/api/src/health/capabilities.ts`), with key
  `structure-drop@1`. A flag on `/me` is not used.
- Note in the code that this list is no longer catalogue-only.

**R6 Surfaces.**
- `ceilingArea` is split from `floorArea` (`surfaces.ts:15`):
  - the floor does not subtract a hanging wall;
  - the ceiling does.
- `structureArea` (`:50-64`) uses `drop` as a hanging WALL's height and adds the underside, `width × depth`.

**R7 Junctions and adder rules.**
- **`interiorWallJunctions`** (`structureOpenings.ts:102-122`): a hanging wall blocks a full wall's opening only when
  the opening's top is above `h − drop`.
- **`retrimmedTees`** (`wallThickness.ts:82-132`): pairs where exactly one wall hangs are skipped.
- **Adder reasons** (`interiorWallEdits.ts:362-375`): a hanging wall may cross a full wall or a column. CROSSING,
  ON_WALL and COLUMN apply only between two hanging walls.

**R8 Outer openings.**
- **BLOCKS_OPENING** stays for a hanging wall when the opening's top (`sillHeight + height`) is above `h − drop`.
- **DOOR_SWING** is skipped only when `h − drop ≥` the door's height.
- **`validateStructures` signature.** It gets `ceilingHeight`, `raisedAreas`, `ceilingAreas` and `ceilingFrame`. Every
  caller is updated:
  - mobile `interiorWallEdits.ts:101`, `:364`;
  - `wallThickness.ts:173-174`;
  - `capture/structures.ts:165`;
  - web `RoomShell.tsx:646` and DimensionsTab;
  - the API.

**R9 Snapping.** `editor.store.ts:683` leaves hanging walls out of `structureFaces` when snapping floor items.

**R10 Item collision.** The rule is stated in absolute heights: an item passes when `position.y + height ≤ h − drop`
(`validation.ts:440-450`).

**R11 Mesh.**
- The underside is merged into `sides`, with a downward normal and UVs. It gets the wall finish, the click and the
  highlight (`RoomShell.tsx:1270-1295`).
- `SurfaceTransitionOverlay` skips the bottom edge of a hanging wall.

**R12 Spread risks.**
- Turning the switch off deletes `drop`.
- Equality checks such as "draft differs" compare normalised structures, so client-only fields do not count.
- Older dev or TestFlight builds that rebuild structures from the old key list turn beams back into full-height walls
  when they save. This is accepted and documented: the switch only appears with the capability, and old builds are
  dev-only.

**R13 Scope additions.**
- Out of scope:
  - wall-mounted items on a hanging wall (items only have `wallIndex`);
  - beams in the P3-2k preview, which are drawn as full boxes.
- `homes.service.ts:128` parses structures through the schema, so `drop` passes there as well.

**R14 Parts.**
1. **i1, engine.** Schema; mesh; validation with the new signature and every caller updated; junctions; rebuilders;
   surfaces; collision; walkway; baseboards; snapping helper. With unit tests.
2. **i2, API and web.** DTO; api-client; capability; web save paths; dashed plan drawing; walkthrough skip; e2e tests.
3. **i3, mobile.** Adder switch and drop stepper; `structuresPatchBody`; dashed drawing; row text; capability gate.

**R15 Added tests.**
- A room resize keeps the drop.
- A web drag keeps the drop.
- A partition door under a beam is allowed.
- A beam over a tall window is refused.
- Snapping skips the beam.
- Thickening a full wall does not retrim a beam.
- Lowering the ceiling below the headroom limit is refused with a STRUCTURE code.
- `/health` lists `structure-drop@1`.

## 9. Rev 3 (2026-11-08, after LV-5c m1 a1b2a246)
- Footprints of raised and ceiling areas come from scene-engine `areaOutline(area)` / `ceilingAreaOutline(area)` (polygon, else
  rect corners). R1 (max floor elevation under the wall) and R2 (beam hidden by a dropped ceiling) use these outlines with
  `convexPolygonsOverlap` / point-in-polygon instead of assuming rectangles. A diagonal (split) ceiling area is handled by its
  outline the same way.
- `ceilingElevationAt` is outline-based now; R1's `h − drop` rule stays against the flat `ceilingHeight`.

## 10. i1 done — carried into i2/i3 (review 2026-11-08)
- `validateStructures` takes `ceilingHeight`, `raisedAreas`, `ceilingAreas` (required) and `ceilingFrame?`. New codes
  STRUCTURE_DROP_KIND / _RANGE / _HEADROOM and STRUCTURE_OPENING_HOST; non-blocking `structureWarnings(room)` gives
  STRUCTURE_HIDDEN_BY_CEILING (no consumer yet: i2 web, i3 mobile show it).
- **i3:** mobile `StructureCheckRoom` must get the loaded room's `raisedAreas`/`ceilingAreas` (today defaulted to `[]`, so
  the phone would pass a beam the server refuses over a raised floor); `retrimmedTees` skip when exactly one wall hangs;
  adder reasons (R7); `structuresPatchBody` / `interiorWallEdits.ts:256` spread; pass `{top, ceilingHeight}` to
  `interiorWallJunctions` (`interiorWalls.ts:922`).
- **i2:** web `editor.store.ts:3037` passes `{top, ceilingHeight}` to `interiorWallJunctions`; `draggedStructure` and form
  spread; WalkthroughRig and SurfaceTransitionOverlay skips; RoomShell underside click; dashed plan; DTO, capability, e2e.
