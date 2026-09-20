# 17 — Ceiling and floor behave like walls: one-sided, hidden from their outer side

Status: done — committed as "feat(scene-engine,web): ceiling and floor are one-sided like walls (task 17)". Was: implement after task 16 (it rewrote the same wall-fade code in
`RoomShell.tsx`; build on top of it). ClickUp: "Editör: aşağı bakarken tavan ve taban görünürlüğü"
(`z8tj1h8wz9`): "Odanın tavanı aşağıya doğru bakıldığında görünecek. Tabanı ise aşağıya doğru
bakıldığında diğer wall'lar gibi görünmeyecek."

## Product decision (already taken — do not re-litigate)

Ceiling and floor follow the same rule the walls follow: **visible from inside the room, gone when the
camera is on their outer side.**

- **Ceiling:** visible while the camera is *below* the ceiling plane (`camera.y < ceilingHeight`) — so
  from inside the room (walkthrough) it is there, looking up shows it. Hidden once the camera is *above*
  it — every orbit / dollhouse / top view from above sees straight into the room.
- **Floor (and the raised-area top + risers):** visible while the camera is *above* it (`camera.y > 0`);
  hidden when the camera is *below* it (an under-floor view). The current orbit limits already keep the
  camera above the floor, so in practice this only matters for future views — implement it anyway.

## What to build

1. **`packages/scene-engine/src/visibility.ts`** (task 16 created it; add to it, export from `index.ts`):
   `surfaceVisible(cameraY: number, surfaceY: number, roomSide: 'above' | 'below', previous: boolean): boolean`
   with the same ±0.05 m hysteresis constants as the walls (`SHOW_ABOVE` / `HIDE_BELOW` — reuse, don't add
   new ones). `roomSide` says on which side of the plane the room interior lies (ceiling: `'below'`,
   floor: `'above'`). Visible when the camera is on the room side by more than the margin, hidden when it is
   on the outer side by more than the margin, otherwise `previous`.
2. **`RoomShell.tsx`:**
   - Render the **ceiling in every mode** (today it is mounted only when `cameraMode === 'WALKTHROUGH'`).
     Keep the mesh (reuses `floorGeo`, `DoubleSide`, `#f2eee7`) but make its material `transparent` with the
     same damped fade the walls use (`FADE_SPEED`, `MathUtils.damp`), target alpha from `surfaceVisible`.
     A fully faded ceiling must set `visible = false` (like the walls do below alpha 0.02) so it costs
     nothing and cannot be picked. **The ceiling must never cast shadows** (leave `castShadow` off — the sun
     comes from above) and must not intercept pointer events: give the mesh `raycast={() => null}`.
   - **Floor + raised tops + risers:** hide (`visible = false`) when `surfaceVisible` says so; no fade
     needed for these (an instant toggle is fine because the camera cannot normally get below the floor).
     The floor click-to-deselect handlers stay as they are.
   - Camera height comes from `camera.position.y` in the existing `useFrame`. Keep the previous-visibility
     state in refs (like task 16 does for walls). WALKTHROUGH, DOLLHOUSE, TOP_DOWN, ELEVATION need no
     special cases beyond what falls out of the rule — say in the report how each behaves.
   - Do not change the wall rules, wall geometry, materials or lighting.
3. `ElevationWall` / opening overlays are untouched.

## Tests (required, browser-less) — extend `packages/scene-engine/src/visibility.test.ts`

- `surfaceVisible` for a ceiling (`'below'`) and a floor (`'above'`): well inside, well outside, exactly on
  the plane, inside the ±0.05 margin keeping `previous` (both values), and flipping only beyond the margin.
- A short table test for the room's ceiling at 2.7 m: camera y = 1.6 (walkthrough eye) → visible; 3.5 →
  hidden; 2.7 ± 0.02 → keeps previous.
- Keep every existing test green.

## Out of scope

Lighting / shadows (a later brief), wall visibility, wall thickness, changing camera modes or orbit limits,
ceiling textures.

## Verify

`pnpm lint && pnpm typecheck && pnpm test`; rebuild the engine (`pnpm --filter @keyif/scene-engine build`)
and re-run typecheck; `pnpm --filter @keyif/web test:e2e --project=desktop e2e/editor.spec.ts e2e/raised-floor.spec.ts`.
Do **not** commit. In your report list what to look at on the L-shaped test room
`/editor/01a0be33-79e9-71ae-a976-8b4ad8c18acd`: orbit from high and low angles and dollhouse (no ceiling in
the way, you see the whole interior), 2D top view unchanged, walkthrough looking up (ceiling present, no
z-fighting with the wall caps), no new shadow on the floor, and any interpretation you made.
