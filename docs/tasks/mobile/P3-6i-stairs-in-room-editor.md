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
