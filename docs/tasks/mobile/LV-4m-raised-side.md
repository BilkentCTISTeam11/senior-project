# LV-4m — Manual "raised side" tool (spec)

Status: rev 2, 2026-11-10 (architect review applied: raised areas use `shiftArea`, concave-safe overlap helper,
footprint rule, warning moved out of the capture checks, explicit web draft mode, picker made parameterisable,
`split: null`, milestones split).

## Why

Owner-approved cross-plan order, 2026-11-10 (`LV-00-plan.md`, "Order from here", item 3).

- The owner's salon has two floor levels: the kitchen side is 30 cm higher. Both of his scans saved one 1.99 × 0.99 m
  rectangle next to the balcony door instead, made from RoomPlan's `stairs` box.
- A raised area can only be one axis-aligned rectangle today, so "this whole side of the room is higher" cannot be
  drawn when the step line is not parallel to the walls, and is awkward when it is.
- The depth extractor (LV-1 to LV-3) is weeks away. This tool lets the owner draw a two-level room by hand now, with
  the interaction he already knows from the diagonal ceiling step (LV-5c).

Part of the LV plan. Implemented by Claude Sonnet sub-agents. No LV-0 dependency.

## 1. Current state (verified, HEAD 6b7a5566)

**Model**
- `RaisedAreaSchema = AreaBaseSchema` (`packages/scene-schema/src/index.ts`): `{id, x, z, width, depth, elevation,
  polygon?}`. `polygon` exists on the base since LV-5c but `validateRaisedAreas` rejects it
  (`RAISED_POLYGON_UNSUPPORTED`, `raisedAreas.ts:50`). At most one raised area (`TOO_MANY_RAISED_AREAS`).
- `CeilingSplitSchema {a, b, side}` and `deriveSplitRegion(floorPolygon, split)` (`ceilingSplit.ts`) are generic:
  nothing in them is about ceilings.

**Readers that assume a rectangle** (all must go through `areaOutline`, `raisedAreas.ts:33`)
- `raisedAreas.ts`: `validateRaisedAreas` (l.57), `floorElevationAt` (l.84, box test), `footprintTouchesBothLevels`
  (l.104, box test, first area only).
- `floorProfile.ts:60` (`raisedRiserSegments`) and `:109` (profile sources).
- `extrude.ts:619` (raised top).
- `ceilingAreas.ts:59` (`outlineOverlapsRectangle`: ceiling outline against the raised rectangle, `clipConvex`).
- `stairwell.ts:441,495` (P3's file: floor cut-outs under stairs).
- `structures.ts` `maxFloorElevationUnder` (already uses `areaOutline`; check the overlap test with a concave outline).
- Web: `FloorPlanView.tsx:113`, `DimensionsTab.tsx` (raised draft is a rectangle, l.243, 299, 325).
- Mobile: `FloorPlanCanvas.tsx:429`, `capture/interiorWallEdits.ts:157` (`maxDropCm`, already polygon-aware per the
  2026-11-10 audit; verify), `capture/levels.ts:107` and `capture/structures.ts:152` (through `floorElevationAt`).

**Readers that need no edits** (they call `floorElevationAt`): `validation.ts:437`, `captureChecks.ts:251,309`,
`elevation.ts:130`, web `editor.store.ts` (7 reads), `buildPlacedItem.ts:97`, `WalkthroughRig.tsx`,
`PlacedItemMesh.tsx:1376`.

**Server** (`rooms.service.ts`): `shiftArea` already moves `polygon` and `split`; the re-derive and the stale-client
guard (`keepStoredCeilingSteps`) run for ceiling areas only.

## 2. Model (additive, optional, no `schemaVersion` bump)

```ts
// scene-schema: one split schema for both area kinds (CeilingSplitSchema stays as an alias)
export const AreaSplitSchema = z.object({ a: Vec2Schema, b: Vec2Schema, side: z.union([z.literal(1), z.literal(-1)]) });
export const CeilingSplitSchema = AreaSplitSchema;
export const RaisedAreaSchema = AreaBaseSchema.extend({ split: AreaSplitSchema.optional() });
```

- **Meaning:** the room is cut along the line through `a` and `b` (the same rules as LV-5c: the maximal interior
  segment containing the midpoint; `deriveSplitRegion`). The piece on `side` is the **raised side**, `elevation`
  above the base floor. `polygon` is that region and `x/z/width/depth` its bounding rectangle; the server derives
  both and never trusts the client's.
- **Base floor stays 0** (M8-00 item 6: the lowest level is the base). The user marks the higher side. A sunken side
  is drawn by raising the other side.
- **A raised `polygon` is accepted only together with `split`.** A free raised polygon stays rejected
  (`RAISED_POLYGON_UNSUPPORTED`) until LV-4 proper (detection output).
- Still one raised area per room.
- No slope on the floor step: `transition` is a ceiling field only. Ramps are out of scope.

### Validation (`validateRaisedAreas`)

- With `split`: `|b − a| ≥ 0.10 m`; `deriveSplitRegion` succeeds; both pieces ≥ 0.05 m². New code
  `RAISED_SPLIT_INVALID`.
- With `polygon`: simple, area ≥ 0.05 m², bounding box equals `x/z/width/depth` within 1 mm. New code
  `RAISED_POLYGON_INVALID`.
- Inside the room: checked on the true outline.
- Elevation range and headroom: unchanged (`RAISED_ELEVATION_RANGE`, `RAISED_HEADROOM`).
- One issue per mistake: later checks are skipped when an earlier one failed for the area (the LV-5e pattern).

### Readers

- `floorElevationAt`: with a polygon, `pointInPolygon` on the outline (boundary belongs to the raised level, as
  today); the rectangle path keeps its inclusive box test, so results for existing rooms are identical.
- `footprintTouchesBothLevels`, polygon version. Rectangle rooms keep the current code path.
  - "Wholly on the raised level" uses `footprintInsidePolygon` (`geometry.ts:105`, concave-safe) with the 2 mm
    tolerance. Four corners inside are not enough on a concave region.
  - "Straddles" means the footprint's overlap area with the region and with the rest of the room are both above a
    small epsilon. The region is not shrunk by an offset (mitre offsets are fragile on concave outlines).
  - A rotated item flush against a diagonal line must not count as straddling; test it.
- `raisedRiserSegments`, the profile sources, `extrude` raised top, `stairwell.ts`: take `areaOutline(area)`.
  `planeMesh` already triangulates.
- **One concave-safe overlap helper, `polygonsOverlap(a, b)`** (triangulate both, any triangle pair overlapping with
  positive area). `convexPolygonsOverlap` (`geometry.ts:69`) and `clipConvex` treat a concave outline as its convex
  hull, so on an L-shaped raised side they give wrong answers. Use the helper in:
  - `maxFloorElevationUnder` (`structures.ts:149`);
  - mobile `maxDropCm` (`interiorWallEdits.ts:158`);
  - the ceiling/raised overlap in `validateCeilingAreas` (`ceilingAreas.ts:59,456`), which must also pass
    `areaOutline(floor)` instead of the raised rectangle.
- **Winding:** every `areaOutline` consumer on the raised path normalises with `ensureCounterClockwise`
  (`raisedRiserSegments` and `planeMesh` assume it; a clockwise polygon would flip the riser normals).
- Byte-identical `extrudeRoom` output and identical validation results for rooms without a raised polygon
  (regression fixtures, as in LV-5e).

### What follows without new code

- The riser along the cut and the skirting profile: `stepEdges` and `wallFloorProfile` (LV-FP) return STEP spans at
  the points where the line meets the walls, because they read the same outline.
- Items: floor items on the raised side stand at `elevation`; an item straddling the line is rejected by the
  existing rule.

### Known limits (stated in the spec, not solved here)

- **Openings:** `sillHeight` is measured from the base floor. A door on the raised side keeps `sillHeight 0` and
  opens 30 cm below the raised floor; in 3D the opening shows a gap below the platform. This already happens with a
  rectangle platform against a wall. It is visual only.
  - New engine helper `openingsBelowRaisedFloor(room)`: for each opening, sample `floorProfileAlong` over the opening's
    span (offset to offset + width; a wall can run across both levels) and report it when the floor there is more than
    1 cm above `sillHeight`.
  - It is **not** a capture check: `captureChecks` severities can block a captured room and a new rule would need a
    `CAPTURE_RULES_VERSION` bump, and a hand-drawn room never reaches it.
  - It is shown as an information note in the web "Yükseltilmiş zemin" section and in the opening sheet, with the
    action "Kapıyı yükseltilmiş zemine taşı" (sets `sillHeight` to the floor height there and keeps the top where the
    wall allows). Both the note and the action are in LV-4m-3.
- **Replacing a scanned rectangle:** only one raised area is allowed, so choosing "Yükseltilmiş taraf" replaces the
  rectangle that capture made from a `stairs` box (M8-11). The editor says so before saving. The captured `stairs`
  object stays in the scene as an item. No server path re-derives raised areas from objects, so a later retype cannot
  overwrite a hand-drawn side.
- **Mobile prechecks:** `interiorWalls.ts:902,969,1049` pass `raisedAreas: []` to `validateStructures`, so the phone
  misses headroom over a raised side before saving. The server catches it. Known, not changed here.
- **Walls and ceiling height** stay per room. The ceiling over the raised side is drawn with the existing ceiling
  tools (in the owner's salon: a dropped area or step on the same line).
- **Homes (P3):** `HomeSpace.elevation` is the room's base. Stairs landing on the raised side are P3's concern;
  `stairwell.ts` only needs the outline.

## 3. Server (`rooms.service.ts`)

- **Shift:** `buildDocument` moves raised areas with plain `round(area.x − minX)` (`rooms.service.ts:668-672`) and
  would leave `polygon` and `split` in the wrong frame. Raised areas must go through `shiftArea`, like ceiling areas
  (l.699). Rectangle rooms have a zero minimum corner and would hide this; test with `POST /rooms/polygon` at a
  non-zero origin.
- **Re-derive** the region after the shift and before `validateRaisedAreas`, with one function shared with the
  ceiling code (including the 1e-6 snap and its "unless that pushes a vertex outside" fallback, l.700-722).
- **Clearing:** `split: null` on an incoming raised or ceiling area means "make it a plain rectangle" and is stripped
  before parsing (as `transition: null`). Without it, a user who turns a diagonal side back into a rectangle with the
  same bounding box would be silently reverted by the stale-client guard. The new web editor always sends the key.
- Stale-client guard: `keepStoredCeilingSteps` becomes `keepStoredAreaSteps` and runs for raised areas too: an
  incoming raised area without `split`/`polygon`, with the id of a stored split area and the same rectangle (within
  1 mm or equal to the stored value rounded to the centimetre, in either polygon frame), keeps the stored
  `split`/`polygon`.
- After any `floorPolygon` change the region is re-derived; if the line no longer cuts the room the save is rejected
  with `RAISED_SPLIT_INVALID` and the editor offers move or remove.
- DTO/OpenAPI: `split` and `polygon` on the raised-area item (the ceiling item already has them). Regenerate
  `api-client` **from a temporary swc build, never `pnpm openapi:export`** in the shared worktree.
- Forward-only: an older API strips the keys.

## 4. Editor

### Web `DimensionsTab` "Yükseltilmiş zemin"

- A choice next to the existing rectangle: **"Dikdörtgen alan"** (today) and **"Yükseltilmiş taraf"** (new).
- "Yükseltilmiş taraf" reuses `CeilingStepPicker` (two taps with wall/corner snap, cm from the nearest corner, the
  keyboard path, numbered pieces, side radios). The picker hard-codes `editor.ceilingStep.*` keys today
  (`CeilingStepPicker.tsx:153-213,293-427`, and `StepGoneAlert`), so it gets an `i18nPrefix` prop
  (`'editor.ceilingStep' | 'editor.raisedSide'`) and hides the ceiling-only slope hint for floors. Floor wording:
  - "Basamak çizgisinin iki ucuna dokun."
  - "Yüksek tarafı seç: planda 1 veya 2 numaralı parça."
  - "Zemin ne kadar yüksek (cm)"
  - "Basamak çizgisi artık odaya sığmıyor" with move / remove.
- **An explicit draft mode.** Today `toDraft`/`parseArea` rebuild a rectangle and every save sends `raisedAreas`
  (`DimensionsTab.tsx:55-80,325-349`), so a split would be lost on any unrelated save. The raised draft becomes a
  discriminated union like `ceilingDropDraft` (`{mode:'rect'} | {mode:'side'}`); the side draft carries the line
  exactly and is re-derived at save like `parseStep`.
- Errors for `RAISED_SPLIT_INVALID` and `RAISED_POLYGON_INVALID` in Turkish and English under
  `editor.raisedArea.errors`; no raw server text.
- Changing the room name, ceiling height or walls keeps the raised side.
- The plan label uses `labelPoint` (as the picker does); the bounding-box centre can fall outside a triangle.
- **Rollout order matters:** an old web bundle or an old mobile build (`HomeRoomOpenings.tsx:294`) runs the old
  `validateRaisedAreas`, reports `RAISED_POLYGON_UNSUPPORTED` and blocks saving that room. API and web ship together;
  the mobile build ships before anyone draws a raised side on a room that is edited on the phone.
- Small, localised hunks in `DimensionsTab.tsx` and no restructuring: the file is the hardest merge against `main`.
  New code goes into new files (a `RaisedSideSection` component and a draft helper), as in LV-5e-m2.

### Plan views

- Web `FloorPlanView.tsx:113` and mobile `FloorPlanCanvas.tsx:429` draw `areaOutline(area)`.
- 3D: the raised top and the riser along the line come from `extrudeRoom`.

## 5. Milestones

| ID | Content |
|---|---|
| **LV-4m-1a** | Schema (`AreaSplitSchema`, `split` on raised areas); `validateRaisedAreas` with the new codes and winding; `polygonsOverlap`; polygon-aware `floorElevationAt` and `footprintTouchesBothLevels`. Announce the shared-schema change to the RoomPlan and M9 windows before the commit. |
| **LV-4m-1b** | Riser segments, profile sources, extrude top, the structure and ceiling overlap callers, `openingsBelowRaisedFloor`, regression fixtures. `stairwell.ts:441,495` and `CutFloorInput.raisedAreas` (add `polygon?`) are P3's: agree the change with the RoomPlan window. |
| **LV-4m-2** | API: `shiftArea` for raised areas, shared re-derive, shared stale-client guard, `split: null`, DTO/OpenAPI in all three hand-written places (`room.dto.ts:224-237,334,479`), api-client regeneration, unit and e2e tests. |
| **LV-4m-3** | Web: draft mode, "Yükseltilmiş taraf" with the parameterised picker, errors, plan outline and label, the door note and action, the replace-rectangle notice; mobile plan outline and `maxDropCm`. |

LV-4m-2 and LV-4m-3 edit `rooms.service.ts` and `DimensionsTab.tsx`, the two hardest files of the pending merge with
`main`. They start after the merged branch is in the shared worktree. 1a and 1b are engine-only and can start before.

## 6. Tests

**scene-schema:** old documents parse unchanged; `split` round-trips on a raised area.

**scene-engine**
- Validation codes: invalid line, small piece, polygon without split, bounding-box mismatch, headroom.
- `floorElevationAt` on both sides of a diagonal line and on the line; rectangle rooms unchanged at the boundary.
- `footprintTouchesBothLevels`: wholly on either side, straddling, flush to the line within 2 mm from both sides, an
  L-shaped region.
- `extrudeRoom`: raised top area equals the region area; one riser along the cut, none on walls; byte-identical output
  for rectangle rooms (hash fixtures recorded from HEAD).
- `wallFloorProfile` and `stepEdges` for a diagonal raised side: STEP spans at the two wall points; `stepEdges` equals
  the risers.
- Ceiling area over a raised side: headroom conflict found with a concave region.
- An L-shaped room with a raised side: hanging-wall headroom in the notch (no false `STRUCTURE_DROP_HEADROOM`), a
  floor item in the notch, the stairwell cut over a diagonal region, dollhouse output.
- `wallFloorProfile` with a polygon snapped to 1e-6 by the server, not only an exact one.
- A fuzz run like the LV-5e audit (random rooms and lines): mesh top height equals `floorElevationAt`; region plus
  rest equals the room.

**API e2e (`keyif_roomplan_e2e`, Redis 13):** client polygon replaced by the derived one; invalid line 400; origin
shift moves the line, including `POST /rooms/polygon` at a non-zero origin; a PATCH with only `floorPolygon`; wall
resize re-derives or rejects; a stale rectangle rounded to centimetres keeps the split; `split: null` clears it.

**Web:** two taps, side, height → saved split; name/height change keeps it; errors shown; plan outline.

**Mobile:** `FloorPlanCanvas` draws the outline.

**Manual (owner's salon):** draw the kitchen side as the raised side at 30 cm from tape-measured line ends; the plan
and 3D match the tape within 1 cm at the line; a floor item cannot straddle the line; skirting data (LV-FP) shows the
step at both walls.

## 7. Rollout

API and web deploy together, then mobile. No migration. Forward-only.
