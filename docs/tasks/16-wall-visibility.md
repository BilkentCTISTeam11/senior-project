# 16 — Wall visibility: a wall fades exactly when the camera is on its outer side

Status: done — committed as "fix(scene-engine,web): a wall fades exactly when the camera is on its outer side (task 16)". ClickUp: "Editör: Oda döndürüldüğünde duvar belli bir açıya kadar
döndürüldüğünde ancak yok oluyor ve bundan dolayı bir kör nokta oluşuyor. Çözüm olarak duvar ile
kamera açısının dış duvarı görmeyecek şekilde yok olması gerekir." (`z8tj1h94km`) — i.e. while orbiting,
a wall that sits between the camera and the room must be gone, never leaving a wall in the way (a blind
spot). Task 15 (committed) gave walls a body, so a wall left standing in front of the camera now hides
more than before.

## Root cause (verified in code)

`apps/web/src/editor/three/RoomShell.tsx`, the `useFrame` loop: per wall it takes the direction from the
wall's **midpoint** to the camera and dots it with `inwardNormal`; it hides the wall only when that
`facing < HIDE_THRESHOLD (-0.12)`. Two flaws: (1) a midpoint direction is wrong for long walls / oblique
cameras — e.g. a 10 m wall along z=0 (inward normal +z) and a camera just outside it near the far end,
at (9.5, 2, −0.3): `facing ≈ −0.07`, so the wall stays and blocks the view; (2) the −0.12 dead zone keeps
walls visible edge-on. The correct test is which side of the wall's **infinite plane** the camera is on.

## What to build

1. **`packages/scene-engine/src/visibility.ts`** (new, pure, exported from `index.ts`):
   - `wallSideDistance(wall, camera: {x: number; z: number}): number` — signed distance from the camera to
     the wall's infinite plane along `wall.inwardNormal` (`dot(cam − wall.start, inwardNormal)`); positive =
     room side.
   - `nextWallVisibility(walls, camera, previous: readonly boolean[]): boolean[]` — with **hysteresis**:
     hide when `d < −HIDE_BELOW`, show when `d > +SHOW_ABOVE`, otherwise keep `previous[i]`
     (`HIDE_BELOW = SHOW_ABOVE = 0.05` m, exported). `previous` shorter than `walls` → missing entries
     count as visible.
   Use the existing `wallsOf` / wall type from `polygon.ts`; do not duplicate geometry code.
2. **`RoomShell.tsx`**: replace the midpoint/`HIDE_THRESHOLD` decision with `nextWallVisibility`,
   keeping the last result in a ref (initially all visible) so the hysteresis has state. Keep **everything
   else** exactly as it is: DOLLHOUSE base opacity 0.85, ELEVATION shows only the chosen wall
   (`elevationWall`), TOP_DOWN and WALKTHROUGH keep all walls at their base opacity, the damped fade
   (`FADE_SPEED`), the per-wall group traversal. Camera position for the test is `camera.position`
   (works for perspective and orthographic cameras).
3. Remove the now-unused `HIDE_THRESHOLD`. Do not touch geometry (`extrude.ts`), thickness, ceiling or
   floor — those are other tasks.

## Tests (required, browser-less) — `packages/scene-engine/src/visibility.test.ts`

- Rectangle room: camera inside → every wall visible; camera far outside past one wall → exactly that
  wall hidden (and its opposite visible); camera exactly on a wall's plane ± 0.02 keeps the previous state
  (both `true` and `false`), and flips only beyond ±0.05.
- **Regression for the reported blind spot:** a single long wall (10 m along z=0, inward normal +z) with a
  camera at (9.5, 2, −0.3) → hidden (the old midpoint rule kept it).
- L-shaped room `[[0,0],[6,0],[6,3],[3,3],[3,5],[0,5]]`: a camera inside the left arm sees every wall
  it is on the room side of; a camera in the notch (e.g. x=4.5, z=4.5) hides the two notch walls
  (`x=3` wall and the `z=3` wall of the notch) that it is behind. State the expectation you derive in the
  test comment.
- `previous` shorter than `walls` behaves as visible.
- Keep all existing tests green.

## Out of scope

Ceiling / floor visibility (next brief), wall thickness or materials, camera modes, the walkthrough
collision, opening overlays.

## Verify

`pnpm lint && pnpm typecheck && pnpm test`; rebuild the engine (`pnpm --filter @keyif/scene-engine build`,
the web typecheck reads `dist`) and re-run typecheck; then
`pnpm --filter @keyif/web test:e2e --project=desktop e2e/editor.spec.ts e2e/raised-floor.spec.ts`
(dev servers are running). Do **not** commit. In your report say exactly what to look at: the L-shaped
test room `/editor/01a0be33-79e9-71ae-a976-8b4ad8c18acd` orbited a full 360° at a low and a high angle
(no angle may leave the interior hidden behind a standing wall; no flicker while a wall crosses the
threshold), the concave notch corner, dollhouse, 2D top view and walkthrough unchanged, and any
interpretation you made.
