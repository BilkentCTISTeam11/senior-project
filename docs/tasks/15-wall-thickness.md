# 15 — Wall thickness: walls get a body (outer face + top cap), inner room unchanged

Status: done — committed as "feat(scene-engine,web): walls get a 10 cm body (task 15)". ClickUp: "Editör: duvarlara kalınlık (en) ekle" (`z8tj1h8wzb`). "Odanın
bütün duvarları kağıt gibi duruyor, eni (kalınlığı) bulunması gerekiyor."

## Why / decisions already taken (do not re-litigate)

Today `extrudeRoom` (`packages/scene-engine/src/extrude.ts`) returns one inward-facing quad per wall,
so the shell is paper-thin. Product decisions:

- **Fixed thickness `WALL_THICKNESS = 0.10` m** (constant exported from the engine). **No schema field,
  no API/DTO change, no UI input** — a user-editable value is out of scope.
- **The thickness grows OUTWARD.** The inner `floorPolygon` stays exactly as authored, so every
  existing placement, `validateScene`, walkway rule, raised area, saved room and the wall lengths shown
  in the UI stay valid. Only rendering changes.
- **Openings are still not cut** (the shell stays watertight; doors/windows remain overlays on the inner
  face, see `OpeningMesh`). No reveal/jamb geometry either — separate future task.
- Wall *visibility rules* (which wall fades for which camera) are **not** part of this task; that is the
  next brief. Only make sure the new faces fade together with their wall (see 3).

## What to build

1. **`packages/scene-engine/src/offset.ts`** — `offsetPolygon(poly: readonly Vec2[], distance: number): Vec2[]`:
   outward offset of a simple polygon by `distance` metres (input is the CCW polygon that
   `ensureCounterClockwise` yields). Vertex *i* of the result is the mitre join of the two offset edges
   meeting at source vertex *i* (so result vertex *i* pairs with source vertex *i*). Handle concave
   (reflex) corners correctly — the room may be L-shaped (`[[0,0],[6,0],[6,3],[3,3],[3,5],[0,5]]`).
   Very sharp corners: clamp the mitre length to `2 × distance` (bevel/clamp, no spikes). `distance = 0`
   returns the polygon unchanged. Export it from `index.ts`.
2. **`extrudeRoom`**: keep the existing inner quad fields on `WallMesh` untouched and add
   `outer: MeshData` and `cap: MeshData` per wall:
   - `outer`: quad on the offset polygon edge *i* (`o[i] → o[i+1]`), y 0 → ceilingHeight, normals =
     `-inwardNormal`, winding so it faces outward, uvs in metres like the inner quad.
   - `cap`: top strip at y = ceilingHeight connecting the inner edge (`start,end`) with the outer edge
     (`o[i], o[i+1]`), normal +Y.
   Because neighbouring walls share the mitre vertex `o[i+1]`, the corners close without end caps —
   verify this in a test. Export `WALL_THICKNESS` and use it as the default; `extrudeRoom` may take an
   optional `wallThickness` parameter for tests, defaulting to the constant.
3. **`apps/web/src/editor/three/RoomShell.tsx`**: inside each wall's existing `<group>` (the one the
   `useFrame` fade loop traverses) render, next to the inner textured mesh, one mesh for `outer` and one
   for `cap` with a neutral plaster material (e.g. `#d9d2c8`, roughness 0.9), `DoubleSide`,
   `transparent`, `userData={{ base: 1 }}` — same fade contract as the inner mesh so all three fade
   together. Memoize/dispose the new geometries like the existing ones (`toGeometry`). Walls do not cast
   shadows today; keep it that way. Do not touch the fade *decision* logic.
4. Nothing else consumes the wall meshes for collision: walkthrough, walkway, validation and the orbit
   target clamp use the inner polygon and must not change. Double-check with a search (`extrudeRoom`,
   `.walls`) and say so in your report.

## Tests (required, browser-less)

- `packages/scene-engine/src/offset.test.ts`: rectangle (exact corners), the L-shape above (the reflex
  vertex lands where expected, area grows by ≈ perimeter·d + d²·(#convex − #reflex corners), every offset
  edge is parallel to its source edge at exactly `d`), `distance = 0` identity, a very sharp corner is
  clamped (no vertex farther than `2·d`·mitre limit from its source vertex).
- `packages/scene-engine/src/extrude.test.ts` (new): for a rectangle and for the L-shape — `outer`
  vertices sit exactly `WALL_THICKNESS` outside the inner edge along `-inwardNormal`; outer normals point
  away from the room; cap normal is +Y and its area for a rectangle wall equals `length × thickness`;
  wall *i*'s last outer vertex equals wall *i+1*'s first outer vertex (closed corners); the inner quad is
  byte-for-byte what it was before.
- Keep every existing test green.

## Out of scope

Schema/API/DTO/UI for thickness, hole-cutting or reveals for openings, camera/visibility/fade rules
(next brief), ceiling/floor visibility, lighting, changes to `floorPolygon`/placement semantics.

## Verify

`pnpm lint && pnpm typecheck && pnpm test`, then rebuild the engine so the web app sees the new exports:
`pnpm --filter @keyif/scene-engine build` (the web typecheck reads `dist`), then `pnpm typecheck` again.
Also `pnpm --filter @keyif/web test:e2e --project=desktop e2e/editor.spec.ts e2e/raised-floor.spec.ts`
(dev servers are already running). You cannot drive a browser; I will check it live. Do **not** commit —
report what changed and list exactly what I should look at: the L-shaped test room
`/editor/01a0be33-79e9-71ae-a976-8b4ad8c18acd` in 3D and dollhouse from several angles (corners closed?
no z-fighting/flicker on the top cap? outer face colour OK?), a wall fading out while orbiting, the 2D
plan and walkthrough unchanged, and any interpretation you had to make.
