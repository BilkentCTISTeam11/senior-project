# 13 — Raised floor area, part 1 of 2: schema, API, scene-engine (no UI)

Status: open — implement. Part 2 (task 14) is the editor UI and comes right after; keep this
part UI-free so it can be verified with tests alone.

This is item "A" from 06/08 (the user's villa has a single step up from the ground-floor
level; some rooms are a level plus a raised platform). The user made these product decisions
(confirmed 2026-09-19), which are not up for re-litigation here:

- **Shape**: one axis-aligned **rectangle** inside the room + an elevation. No free-form polygon,
  no slopes, no chains of steps, no per-area ceiling.
- **Walkway**: the step is **traversable** — the raised area counts as walkable floor. (So
  `walkway.ts`'s 2D connectivity needs no change beyond confirming the raised area is not treated
  as an obstacle; add a one-line comment/test documenting that decision.)
- **Ceiling**: stays a single flat `ceilingHeight`. Headroom over the raised area is simply
  `ceilingHeight − elevation`.
- **Authoring** is in the editor's "Ölçüler" panel (task 14). RoomPlan mapping is explicitly
  *not* a goal (see 08 — we don't yet know what `CapturedRoom` gives us).

## Data model (additive, no `SCHEMA_VERSION` bump)

`packages/scene-schema/src/index.ts`: add `RaisedAreaSchema` = `{ id: string, x: number,
z: number, width: number, depth: number, elevation: number }` (metres, `x`/`z` = the rectangle's
min corner in the room's floor plane, `width` along x, `depth` along z, all finite; `width`,
`depth`, `elevation` > 0) and `RoomDocument.raisedAreas: RaisedArea[]` with `.default([])`, per
the file's own rule that additive optional fields don't bump the version. Existing stored rooms
must keep parsing unchanged.

Semantic validation (not in zod, because it needs the polygon): the rectangle lies fully inside
`floorPolygon`; at most **one** raised area in v1 (keep the array shape so 2+ is a later change);
`0.02 ≤ elevation ≤ 1.0` and headroom `ceilingHeight − elevation ≥ 1.8` (a 2.7 m room allows up
to 0.9 m). Put the rules in `@keyif/scene-engine` (a `validateRaisedAreas(room)` returning
structured errors) so the API and the editor share them.

## API (`apps/api/src/rooms`)

- `PATCH /rooms/:id` (and the create paths if it's natural) accept `raisedAreas`; on invalid input
  respond like `POLYGON_INVALID` does today (structured `details`), with a new error code.
- `buildDocument` re-anchors the polygon at the origin (subtract `minX`/`minZ`) — the raised
  areas must be shifted by the **same** offset (this is exactly why the 06 discussion said the
  API can't be forgotten). Add an integration test for it in `apps/api/test/rooms.e2e.ts`
  (create/patch a room whose polygon isn't at the origin, with a raised area, and assert the area
  still lines up with the shifted polygon).
- Regenerate the OpenAPI client types the web app uses (`pnpm --filter @keyif/web api:types`,
  needs the API dev server on :3000, which is running) and make sure the web typechecks.

## Engine (`packages/scene-engine`)

- `floorElevationAt(room, x, z)` (0 outside raised areas, `elevation` inside; boundary counts as
  raised) and a footprint helper for "does this footprint touch both levels".
- `extrudeRoom`: emit the raised top surface (same floor material path — just geometry) and the
  riser quads on the raised rectangle's edges that are **not** coincident with a wall (a raised
  area flush against a wall needs no riser there). Extend `RoomGeometry` additively (don't break
  existing consumers: `RoomShell.tsx`, tests). Winding/normals consistent with the existing planes.
- `validateScene`:
  - `FLOOR`/`SURFACE` items: an item whose footprint straddles the step boundary (touches both
    levels) → `BLOCK` with a new code (e.g. `STEP_STRADDLE`) — the user's rule for v1.
  - Vertical bounds (task 12's `VERTICAL_BOUNDARY`): for `FLOOR`/`SURFACE` items the bottom is the
    local floor elevation, so `elevation + height ≤ ceilingHeight` is what must hold. Note
    `PlacedItem.position.y` for floor items is the *local floor height* now, not always 0 — the
    engine must read it that way (task 14 makes the editor write it).
  - `WALL`/`CEILING` items keep their absolute-height semantics from task 12 (unchanged).
  - existing clearance/overlap/wall-penetration/walkway checks keep working with raised areas
    present (their inputs are 2D; verify with a test rather than assuming).
- Tests (`*.test.ts`) for every new function and rule, including: rect on a non-origin polygon,
  area flush to a wall (no riser there), area partly outside the polygon (invalid), headroom
  violation, an item straddling the step, an item entirely on the platform, an item on the base
  level, and that a room *without* raised areas behaves byte-for-byte as before (existing tests
  stay green untouched).

## Out of scope (task 14 or later)

Any web UI, 3D/2D rendering, item drag/spawn height, walkthrough eye height, the room-creation
wizard, RoomPlan mapping, free-form polygons, a second raised area.

## Verify

`pnpm lint && pnpm typecheck && pnpm test`, plus the new API integration test (see
`apps/api/package.json` for how the e2e/integration suite is run; if it needs the dev DB, the
infra containers are up). Report the error-code name you chose and any rule you had to interpret.
