# P3-6i — home stairs in the room editor (read-only) and seeded scan stairs

Status: spec rev 1, 2026-11-10. Item 1 of the cross-plan order the owner confirmed on 2026-11-10. Builds on
P3-6a–h ([P3-6-stairs.md](P3-6-stairs.md), [P3-6h-stair-feedback.md](P3-6h-stair-feedback.md)).

## Goal

1. A room that belongs to a home shows the home's stairs that start or end in it, inside the single-room web editor
   (also the phone WebView editor): the stair, and in the upper room the stairwell opening with its guard. Read-only:
   not selectable, not editable, not part of the design document.
2. The STAIR connection a home scan creates gets real params, so a scanned stair shows without hand-drawing.

## Decisions (defaults chosen here; the owner can change them)

- Seed preset: `ours-2-3` (U, open well, turned inner balusters, auto wall), fitted to the lower space.
- Seeding happens on the server in `capture-layout`, stored as `source: CAPTURE`. A user edit turns the row USER and it
  is never re-seeded.
- The seeded rise uses the stored floor heights (what `homeStairs` draws). No seed when the stair cannot be trusted:
  a floor mismatch on either end (`stairFloorMismatches`), a rise that gives a riser outside 0.10–0.25 m or more than
  the schema's riser maximum, or a fit that fails. The connection then stays empty, as today, and the user draws it.
- Furniture and the stairwell: no rule in this part (no warning, no keep-out). Listed as a follow-up.
- Every room on the upper level whose floor meets the opening shows the hole, as the dollhouse does.

## Parts

### i1 — scene-engine (pure)

- Export `stairMeshes(stair)` from the code now inline in `homeDollhouseStairs` (stair + well + railings →
  `{ mesh, meshUpper? }`); the dollhouse calls it. Output must not change (existing dollhouse tests and hashes).
- `roomStairView(home, spaceId)` →
  `{ stairs: { connectionId, role: 'lower' | 'upper', mesh, meshUpper? }[], frame: { position: [x, y, z], rotationY },
  floorRings, ceilingRings }`.
  - `frame` places home-frame geometry in the room frame: position `[lx, −floorY, lz]` with
    `[lx, lz] = homeToSpace(space, [0, 0])`, rotation `−rotationY`.
  - `role` lower = the room is `spaceA`: `mesh` only. Upper = `spaceB`: `mesh` and `meshUpper`.
  - `floorRings`: stairwell openings, in the room frame, of stairs whose upper level is this room's level and whose
    opening meets this room's polygon (so neighbours get the hole too; such a room has no stair entry unless the
    stair mesh meets its polygon — then it is drawn with role `upper`).
  - `ceilingRings`: openings of stairs whose lower space is this room, in the room frame.
  - Same drawable rule as the dollhouse; an unplaced or invalid space gives an empty view.
- `applyStairwellCut(geometry, room, floorRings)` wraps `cutRoomFloor` on an `extrudeRoom` result: replaces `floor`,
  `floorBottom`, `raisedTops`, `raisedRisers`, adds `floorHoleSides`; on any failure returns the uncut geometry.
- `seedStairParams(input, { spaceAId, spaceBId })` → `StairParams | null`, built from
  `stairPresetDraft('ours-2-3', defaultStairParams(…), …)` and the guards above.
- Tests: mesh parity with the dollhouse; frame round trip for a rotated, offset room; roles; rings for the stair
  room and for a neighbour; cut with and without raised areas; fallback; seed for a normal hall, and no seed for
  the "Evim" case (hall 1 m low), a too-small hall, a 5 m rise.

### i2 — web editor

- Editor `RoomView` gains `homeId` and `spaceId` (the API already sends them).
- `useEditorHomeStairs(roomId)`: after the editor has loaded, fetch the home with the existing `useHome` (never
  blocks the editor; an error means no stairs), compute `roomStairView`, memoise on `home.updatedAt` and space id.
  Invalidate the home query after a room save.
- `HomeStairsLayer` in `three/Viewport.tsx` after `<RoomShell>`: one group with `frame`, the meshes with a neutral
  material, `raycast` disabled, no shadows cast, no `userData` that selection or fading reads; geometries disposed.
- `RoomShell.tsx` (keep the diff small): when `floorRings` exist, the geometry goes through `applyStairwellCut` and
  one extra mesh draws `floorHoleSides`; when `ceilingRings` exist and the room has no recess holes, the flat ceiling
  uses a cut copy; with recess holes the ceiling stays uncut.
- Camera bounds stay the room polygon. Walk mode has no stair collision (note in the UI is not needed).
- Tests: the hook (no home / error / stairs), the layer's transform and non-interactive props, RoomShell with and
  without rings (mesh names), home query invalidated on save.

### i3 — API seeding

- `captureLayout`: a STAIR it inserts, and a kept CAPTURE STAIR whose params are null, get
  `seedStairParams(...)` when it returns params. USER rows are untouched; the existing `USER_EDITED` skip stays.
- No migration. No change to PATCH rules.
- Tests: unit (rules) and e2e in `homes-capture.e2e.ts`: seeded on first layout; re-layout keeps a USER stair;
  a kept null CAPTURE stair is seeded; no seed when the guard fails.

## Out of scope

Editing a stair from the room editor; stair collision for furniture or walk mode; the measured rise from depth
(LV-6); showing stairs in the phone's native capture review.

## Device test (E26, after i1–i3)

Open the stair-hall room and the room above in the editor (web and phone): the stair is visible, the upper floor has
the opening with a guard, nothing can be selected on it, furniture and the camera behave as before. Scan a two-level
home: the stair appears on the plan and in 3B without drawing.

## Rev 2 — architect review (2026-11-10). These rules override rev 1 where they differ.

**Roles and ids.** `HomeStair` gains `lowerSpaceId` and `upperSpaceId` (additive), taken from the computed heights, not
from "A is lower". A reversed, same-level or invalid pair has no layout: no stair, no hole, no ceiling ring, no seed.

**One ring computation.** Export `stairwellRingsFor(space, floorY, stairs)` from the dollhouse's private
`cutStairwells` logic (opening at the room's own height, `well.exclude`, box reject, `homeToSpace`); the dollhouse and
`roomStairView` both call it. New code lives in new files (`roomStairView.ts`, `roomStairwell.ts`, `stairSeed.ts`);
`stairwell.ts` and `extrude.ts` are not edited; `homeDollhouse.ts` and `index.ts` get minimal edits.

**Floor and ceiling in RoomShell.**
- The uncut `extrudeRoom` floor stays the base of the room's own ceiling and its shadow caster. The cut floor feeds
  only the floor, its underside, the floor overlays and the floor shadow caster.
- Lower room ceiling: a separate `cutRoomFloor` call with empty raised arrays gives the cut flat ceiling plane and
  slab top; its hole sides are lifted to the slab (`ceilingHeight` … `+WALL_THICKNESS`).
- All or nothing: if a dropped area, a ceiling frame, a sloped transition or a recess hole overlaps a ceiling ring,
  the whole ceiling stays uncut (dev warning). No half cuts.
- Geometries are disposed.

**Stale frame.** Stairs and cuts draw only while the home's stored polygon for the room equals the editor's live
`room.floorPolygon` (rounded key as `CameraRig.boundsKey`). The cut uses the editor's live raised areas; only the
rings come from the home.

**2D plan.** `FloorPlanView` draws the stair and the stairwell outline read-only (same frame, `planStairsFor`-style
lines), not hit-testable.

**Other editor effects.** The share image includes the stairs (geometry only). `useHome` here uses `retry: false`;
`roomStairView` is computed after first paint. No design-document, validation or auto-save change.

**Seeding (i3).**
- After step 2 of `captureLayout`, re-read both spaces (placement, level, elevation) and their polygons for every
  CAPTURE STAIR in the desired set, kept or inserted; recompute the seed and write only when the JSON differs
  (`updatedAt` not bumped otherwise). USER rows, including ones whose user cleared the params, are never touched.
- The seed is validated with `stairParamsIssue` and the params size limit; seeding is wrapped so a failure never
  fails the layout; no new `skipped` code and no OpenAPI change.
- Type from the hall shape: min-area rectangle of the hall, `a = long / short`. Candidates: `a > 2.5` → STRAIGHT, L,
  U; `1.3 ≤ a ≤ 2.5` → U, L, STRAIGHT; `a < 1.3` → L, U. U uses `ours-2-3`, STRAIGHT `straight-simple`, L a plain
  L (no glass). The first candidate that passes every guard wins; none → no seed.
- Guards: both spaces live and placed; different levels; lower/upper from heights; polygons valid; no floor
  mismatch; `stairWarnings` has no non-info warning; `fits` true (checked by the seed code itself); the stairwell
  opening ≥ 95 % inside the upper space; rise ≥ 1.2 m for L and U.
- Seed values: stairwell guard and edge height 1.10 m; width 1.00 m when it fits, else the preset's.
- Clearances (rev 3): a clear rectangle of 0.6 m x stair width in front of the first riser (at least 95 % inside the lower
  hall) and beyond the top edge (at least 95 % inside the upper space), and the footprint stays off the 0.6 m deep strip in
  front of a DOOR or OPENING of the lower space (`STAIR_SEED_CLEARANCE`). Owner decision 2026-11-10: 0.6 m (was 0.9 m).
- A seeded stair is an estimate: the stairs card and the editor show "Tahmini (taramadan)" until the user edits it;
  any later drawing export must label it the same way. Regulation numbers are not asserted by the seed.

**Order.** i1 first (i2 and i3 import it). Then i2 (`RoomShell.tsx`, `Viewport.tsx`, `FloorPlanView.tsx`,
`editor.api.ts`, new hook and layer) and i3 (`home-capture.service.ts` and its specs) in parallel. No edits to
`rooms.service.ts`, `room.dto.ts`, `DimensionsTab.tsx` or the raised-area engine files (LV-4m in progress).

**Extra tests.** Concave hall; ring on a wall edge; two shafts in one room; a 3-level stair; unplaced space; upper
room with a raised area under the opening; a room with no home is byte-identical; ceiling with a dropped area;
stale-frame hiding; API: moved hall re-seeds, equal re-layout writes nothing, seed passes `stairParamsIssue`, an old
v1 PATCH on a seeded row answers 409.
