# 14 — Raised floor area, part 2 of 2: editor UI, rendering, item levels, walkthrough

Status: open — implement. Task 13 (committed, `2a36e2a`) delivered the data model, API, and
engine. Read `docs/tasks/13-raised-floor-area-engine-api.md` and `packages/scene-engine/src/
raisedAreas.ts` first; this task makes it visible and usable. Product decisions are fixed (see
13): one axis-aligned rectangle, step is traversable, single flat ceiling, authored in the
editor's "Ölçüler" panel. No room-creation-wizard work, no polygon drawing, no second area.

## What to build

1. **"Yükseltilmiş alan" section in the Ölçüler tab**
   (`apps/web/src/editor/sheets/DimensionsTab.tsx`, save path `useUpdateRoom` in
   `apps/web/src/rooms/rooms.api.ts` — its `input` type needs `raisedAreas?: RaisedArea[]`).
   Fields in **cm**: X and Z offset from the room's min corner (the API re-anchors rooms at the
   origin, so document coordinates == "from the left/top wall" for the bounding box), width, depth,
   elevation. Add / remove the area (one max). Validate client-side with the shared
   `validateRaisedAreas` for instant feedback, with i18n messages per error code (tr + en, follow the
   existing `editor.*` key style); surface the API's `RAISED_AREA_INVALID` `details` the way
   `POLYGON_INVALID` is surfaced today. Saving goes through the same `PATCH /rooms/:id` + `setRoom`
   flow the tab already uses (`setRoom` re-validates without an undo entry — keep it that way).
   Works in the mobile bottom sheet (FR-MOB-06); inputs must not overflow at phone width.
2. **3D rendering** (`apps/web/src/editor/three/RoomShell.tsx`): render `geometry.raisedTops`
   with the floor material/textures (UVs are already in metres) and `geometry.raisedRisers` with a
   sensible neutral/wall-like material; both receive shadows; the raised top behaves like the floor
   for pointer events (a click deselects, like the floor mesh does). Dispose/memoize like the other
   geometries. The base floor stays as is.
3. **2D floor plan** (`apps/web/src/editor/FloorPlanView.tsx`): draw the raised rectangle
   (distinct fill/outline) with its elevation label ("+15 cm"), i18n'd.
4. **Items sit on the right level.** Per task 13, a `FLOOR`/`SURFACE` item's `position.y` is the
   *local floor height*. So:
   - `addItem` (`editor.store.ts`): initial `y` for floor items = `floorElevationAt` at the drop
     point (currently `0`). Note the default drop point is the room centre — fine.
   - Dragging floor items (`Draggable` in `PlacedItemMesh.tsx`, plane `y=0` today): the item's `y`
     must follow the level under it as it moves, and the pointer ray should intersect the plane
     of the level it's over so the item doesn't drift under the cursor when crossing the step
     (two-pass intersect or intersect at the current level — your call, keep it simple and say
     which). Keep the task-12 single-undo-entry behaviour and the `dragging`/`dragStartScene`
     mechanics intact.
   - When the raised area is added/changed/removed (`setRoom` path), **recompute the `y` of every
     floor/surface item** from its footprint centre so nothing is left floating or buried; items
     that end up straddling the step are then flagged by validation (`STEP_STRADDLE`) — don't
     silently move them. This recompute must not create an undo entry (it follows a room change,
     same as `setRoom` today) but it must mark the scene dirty so the user can save.
   - Validation messages for the new codes (`STEP_STRADDLE`, and the vertical-bound message when a
     tall item on the platform hits the ceiling) go through `apps/web/src/editor/issues.ts` with
     tr/en text. If you find codes from tasks 12/13 that aren't mapped yet, map them too.
5. **Walkthrough** (`apps/web/src/editor/three/WalkthroughRig.tsx`): eye height =
   `floorElevationAt(room, x, z) + 1.6`, still capped below the ceiling (`ceilingHeight − 0.3` as
   today), **damped** so stepping up/down eases over ~0.2 s instead of snapping. Spawn uses the
   local level too. The step remains fully walkable (no collision change).
6. **Tests**: unit tests for the store logic (add on platform, drag across, recompute on room
   change, dirty flag, no undo entry) in `editor.store.test.ts`; keep engine/API tests green. Add a
   Playwright spec (or extend `editor.spec.ts` carefully — mind the existing 60 s timeout and the
   close-the-sheet-before-opening-another rule for mobile from the task 11 fix) that: opens the
   editor, defines a raised area in Ölçüler, places a floor item, saves, reloads, and confirms the
   area and the item's level survived (the API re-validates on save, so this also proves the
   server-side path). Both `desktop` and `mobile` projects must pass in isolation.

## Out of scope

Room-creation wizard, polygon drawing, multiple areas, per-area ceiling, stairs/ramps, RoomPlan
mapping, changing the walkway rule, any change to task 13's data/API semantics (if you think one is
wrong, say so in your report instead of changing it — I already fixed one boundary bug there:
flush-against-the-step placement is *not* a straddle).

## Verify

`pnpm lint && pnpm typecheck && pnpm test`, plus the API suite if you touch the API
(`pnpm --filter @keyif/api test:e2e`), plus the new Playwright spec. You can't drive a browser; I
will verify the visuals live afterwards, so in your report list exactly what to look at (screens,
states, any interpretation you made). Rebuild `packages/scene-engine` (`pnpm --filter
@keyif/scene-engine build`) when the web app needs new engine exports — the web typecheck reads
`dist`.
