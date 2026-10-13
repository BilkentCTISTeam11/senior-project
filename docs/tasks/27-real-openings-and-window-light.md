# 27 — Doors and windows become real holes; the exterior light and its shadows enter through windows

Status: **not implemented — dropped by the user** (2026-09-21); the window-light / glass work is left to the ClickUp task `z8tj1h9n52`
(assigned to Dilara). Kept here as a ready design for whoever picks it up; it was written against the code as of task 26. Context: manual testing of task 18. The user wants windows to
"really let outside light and shadow in". Today that is impossible: walls have no holes (`extrudeRoom` does not cut openings; a door or
window is a few boxes drawn on the wall's inner face by `OpeningMesh`) and walls, ceiling and floor **do not cast shadows** at all, so
the exterior directional light shines straight through the closed room. This is part 2 of 3 (task 26 = movable exterior light, task 28 =
real mirrors and glass). Do only this part; glass *looks* (reflection, refraction) belong to task 28 — here the window pane just needs to
be a see-through, non-shadow-casting pane.

## Today (verified — read these first)

- `packages/scene-schema` `RoomOpeningSchema`: `{ id, wallIndex, type: DOOR|WINDOW, width, height, sillHeight (0 for doors), offset (from the
  wall's start vertex to the opening's left edge, metres, measured along the wall), swing }`. Validation elsewhere keeps openings inside
  their wall; several openings per wall are possible.
- `packages/scene-engine/src/extrude.ts` `extrudeRoom(room)` → per wall a `WallMesh`: the **inner** quad (`positions/normals/uvs/indices`,
  positions in world metres: `[start,0], [end,0], [end,h], [start,h]`), `outer` (exterior face), `cap` (top strip), `startCap`/`endCap`
  (cross-sections), and `corners[]` (convex-corner blocks). The wall body is `WALL_THICKNESS = 0.10` m thick, growing OUTWARD from the authored
  polygon; at a convex corner both walls stop square on the line through their inner corner and a separate `CornerMesh` fills the rest, at a
  concave corner the two walls meet on the mitre plane. All wall faces are single-sided (front faces only) and have carefully checked winding:
  keep that (the tests in `extrude.test.ts` check winding, the closed ring of tops + corner blocks, shared mitre planes). Read the file and its
  tests before changing it.
- `apps/web/src/editor/three/RoomShell.tsx` draws the shell: per wall a `<group>` with `inner`, `outer`, `cap`, `startCap`, `endCap` meshes
  (transparent materials with `userData.base`, faded by the per-frame wall-fade loop `applyAlpha`), plus the door / window overlay
  (`OpeningTransition` → `OpeningMesh`, positioned at the opening centre on the wall plane, local frame x along the wall, y up, z into the
  room; frame `F = 0.06`, `D = 0.06` protruding into the room; the cross-fade overlay from task 24 must keep working) and the door swing arc.
  A wall is hidden with `group.visible = false` when it fades out (camera on its outer side; the ceiling is hidden the same way when the camera
  is above it). `receiveShadow` is set on the shell meshes, `castShadow` on none of them.
- `packages/scene-engine/src/lighting.ts` `exteriorLight()` fits one directional light (shadow frustum from the room radius, `bias −0.0005`,
  `normalBias 0.03`, map size from `lightBudget(tier)`: desktop 2 interior shadow casters @1024, touch 1 @512). Placed furniture already casts
  (`PlacedItemMesh`); a lamp's own meshes do not cast on themselves.
- The hemisphere fill (`Lights.tsx`, `AMBIENT_FILL = 1.8`) was tuned so daylit walls are not black when nothing blocked the sun. Once the shell
  blocks the sun it must be re-tuned (see below).
- The scene background is a flat colour: through a hole the outside is simply that colour (fine; no sky, no ground plane).

## What to build

1. **Holes in the wall geometry (`scene-engine`, pure, unit-tested).** `extrudeRoom` cuts every opening of `room.openings` out of its wall:
   - the **inner face** and the **outer face** become the wall rectangle minus the opening rectangles (`along ∈ [offset, offset+width]`,
     `y ∈ [sillHeight, sillHeight+height]`, in the wall's own along-coordinate; the outer face is parallel and offset by the thickness, so the same
     along-range applies — mind that at a concave (mitre) corner the outer face's range differs slightly from the inner one, express the hole in
     world coordinates or per-face along-coordinates, not by reusing indices). Doors reach the floor (`sillHeight 0`): the hole is open at the bottom,
     so the face is a "U"; a window is a closed rectangular hole; an opening that touches the wall's end or its top must not create degenerate
     triangles or T-junction cracks.
   - four **reveal** faces per opening (sill, head, left and right jamb) joining the two faces through the wall thickness, facing into the hole,
     wound and normalled correctly. A door has no sill face.
   - keep UVs continuing (metres) so textures do not jump; keep normals/winding as tested; `cap`, `startCap`, `endCap` and `corners` unchanged.
   - Expose the reveal faces as part of the wall data (e.g. `WallMesh.reveals: MeshData[]` or one merged mesh) so the web layer can colour them like the wall
     body. Openings that do not fit inside their wall or overlap another opening on the same wall must be ignored gracefully (no exception), the same
     way validation already treats them elsewhere — check what `packages/scene-engine/src/validation.ts` and the API do and stay consistent.
   - Tests: face area equals wall area minus opening areas (single window, door, two openings on one wall, an opening touching the wall end, a wall at
     a mitre corner), reveal winding/normals, no NaN, the existing extrude tests untouched or updated only where the design intentionally changed.
2. **Web: use the holes.** `RoomShell` renders the cut faces and the reveals (wall body colour, faded with the wall group as before). `OpeningMesh` is
   re-seated for a real hole: the frame sits **inside the hole** (centred in the wall thickness or flush with the inner face — pick what looks right,
   say which), the door leaf and window sashes are opaque, casting parts; the **window pane** is a see-through pane (keep it transparent and
   light, `castShadow = false`; task 28 will make it real glass) and must let the outside colour show through. A door is a real doorway with its leaf
   (opaque, casts shadow). Keep the opening finish system (style / colour, task 24 cross-fade), the swing arc overlay and the wall-fade contract
   (`userData.base`) working. Wall items hung over an opening are the user's business; do not change validation.
3. **Shadows: the shell blocks the sun, windows admit it.** For the **exterior directional light only**:
   - walls (all faces including reveals, caps, corner blocks), the ceiling, the floor and raised-area tops/risers cast shadows, so the interior is
     lit by the sun only where it comes through window / door holes (sunlit patches on the floor, walls and furniture, moving as the sun moves —
     task 26 — and the frame / mullion shadows inside them). Furniture keeps casting and receiving.
   - **Shadows must not depend on visibility or fade.** A faded wall (`group.visible = false` / partial opacity) and the hidden ceiling (camera above the
     room) must still block the sun, otherwise looking into the room from outside or above floods it with light. In three.js a hidden object
     casts nothing, and a transparent material still casts a full shadow, so add always-visible **shadow-only casters** (`colorWrite = false`,
     `depthWrite = false`, `castShadow = true`, invisible to the camera, not raycastable) for the shell, or an equivalent you can defend, and make the
     visible fading meshes non-casting. Use `light.shadow.camera.layers` (and `mesh.layers`) so the shell casters render into the **exterior light's
     shadow map only**, never into the interior lamps' cube shadow maps (which would cost 6 renders each and create acne on walls).
   - tune the shadow settings for 10 cm walls: no light leaking at wall bases, corners (convex blocks, mitres) or under the floor edge; no acne; no
     peter-panning of the sunlit patches. Adjust `bias` / `normalBias`, the frustum and `shadowSide` per material as needed; desktop map size may go
     to 2048 if the FPS budget allows, touch stays cheap (say what you measured).
   - the glass pane and the frame's glass never cast; the pane does not block the sun.
4. **Ambient and balance.** With the sun blocked, the interior must not go black: the hemisphere fill stays, but re-tune `AMBIENT_FILL` (and, if
   you find it necessary, a small ambient term that follows the sun's elevation) so that (a) a room with a window on the sun side shows a clearly lit
   patch against a dimmer room, (b) a room with no window facing the sun is dim but readable, (c) the interior lamps still light their surroundings.
   The dollhouse / orbit / top views (camera outside or above) must stay readable. Report the numbers you chose.
5. **Nothing else may break:** raycasting (clicking through a hole picks what is behind it), the door swing arc, the walk-through collision (it uses the
   polygon, not the mesh), measurement labels, the wall fade and corner blocks (task 11 feedback), the render regression test
   `e2e/render.spec.ts`.

## Tests

- `scene-engine`: as listed in 1.
- `apps/web`: a unit test for any new pure helper (e.g. shadow-caster selection); e2e: `render.spec.ts` stays green; add an e2e that opens a design with a
  window on the sunny side and asserts the canvas still draws (density check) — visual correctness is checked by me with renders.
- All existing tests stay green (`pnpm lint && pnpm typecheck && pnpm test`, both Playwright projects).

## Out of scope

Real glass / mirror appearance (task 28), opening editing UI, sky / ground / view outside, several suns, indirect (bounced) light, sun through the
ceiling, interior lamp shadows through openings, doors that open, changing validation of openings.

## Verify

`pnpm lint && pnpm typecheck && pnpm test`; `pnpm --filter @keyif/scene-engine build` after engine changes; `pnpm --filter @keyif/web test:e2e --project=desktop`
**and** `--project=mobile`. Do **not** commit. Report your design choices and what I should look at: a room with one window and a door in 3D, dollhouse,
top and wall views (holes visible, reveals in the wall colour, frame inside the hole), the exterior light dragged across the window (sunlit patch and mullion
shadows move on the floor / wall, no light where there is no window, no leaks at corners or the base), looking in from outside and from above (the room stays
dark where the shell should shadow it), the L-shaped test room with openings on several walls, a wall that fades while the sun blocks are unchanged,
door + window on the same wall, the chosen ambient numbers, and FPS on a 390 px phone.
