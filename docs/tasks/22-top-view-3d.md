# 22 — "3D üstten" camera view (perspective bird's-eye), next to the 2D top view

Status: done — committed as "feat(web): 3D top view (task 22)". ClickUp: "Editör: 3d olarak top view eklenecek." (`z8tj1h94mz`). Today's
**Üstten** (`TOP_DOWN`) is an *orthographic* camera straight above the room — it reads as a flat 2D drawing. The
new view is the **perspective** counterpart: a bird's-eye camera above the room with real depth (furniture shows
its height, walls have a body), that the user can still orbit a little.

## Background (verified — read these first)

- `CameraMode` in `apps/web/src/editor/editor.store.ts`: `ORBIT | DOLLHOUSE | TOP_DOWN | ELEVATION | FLOOR_PLAN |
  WALKTHROUGH`. Bottom-left row: `chrome/ViewToggles.tsx` (3D · 2D=TOP_DOWN · Plan) and the **Kamera** dropdown
  `chrome/CameraMenu.tsx` (Görünümü sıfırla + radio items Bebek evi, Duvar görünümü) built on
  `chrome/DropdownMenu.tsx`.
- `three/Viewport.tsx`: `const ortho = mode === 'TOP_DOWN' || mode === 'ELEVATION'`; the `<Canvas key=…>`
  **remounts** when switching between orthographic and perspective (slow, blank for seconds) — TOP_3D must be a
  *perspective* mode so ORBIT ↔ DOLLHOUSE ↔ TOP_3D switches never remount.
- `three/CameraRig.tsx`: `frame(kind)` positions the camera per mode; `orbitLimits` per mode (`minPolar/maxPolar`);
  `rotate` enables left-drag orbiting; zoom bounds come from `MIN_DISTANCE` / `maxDistance` and the zoom buttons.
- Wall/ceiling/floor visibility (tasks 16, 17) is by camera position: a camera above the room centre is on the room
  side of every wall plane (all walls visible), above the ceiling (ceiling hidden), above the floor (floor visible) —
  no special-casing needed. Verify that assumption in the report.

## What to build

1. **Mode:** add `'TOP_3D'` to `CameraMode`. `setCameraMode('TOP_3D')` works like the other modes (selection and scene
   untouched). Nothing else in the store changes.
2. **Camera rig (`CameraRig.tsx`):**
   - `frame()` for `TOP_3D`: target = room centre at floor level (`bounds.cx, ~0.3, bounds.cz`); the camera sits
     **above the target** at a distance that fits the whole room (compute from `bounds.span`, the camera's vertical
     FOV 50° and the canvas aspect so a long/narrow room is fully visible; add ~15 % margin), starting at a small tilt
     (polar ≈ 8–10°, azimuth like the default orbit's so the room is not rotated oddly) — not exactly 0° polar (avoids
     the gimbal singularity).
   - Orbit limits for `TOP_3D`: `minPolar = 0`, `maxPolar ≈ 25°` (a gentle tilt; it must never fall into the
     dollhouse/orbit angles), full azimuth rotation, panning allowed within the existing target clamp,
     the same zoom bounds as the other perspective modes. Left-drag rotates (`rotate` true for `TOP_3D`).
   - Reset view (`requestCamera('reset')`) re-frames it; zoom buttons work (they already dolly along the view ray).
3. **UI:** in `CameraMenu.tsx` add a radio item **"3D üstten" / "3D top view"** (`checked` when the mode is
   `TOP_3D`) after "Bebek evi"; keep the existing items and order otherwise. In `ViewToggles.tsx` the 3D toggle counts
   as active for `TOP_3D` (like dollhouse/elevation). i18n `editor.modes.top3d` in **both** `en.json` and `tr.json`.
4. **Viewport:** `TOP_3D` must not be `ortho`; make sure `editable` (item selection/dragging) works in it like in
   ORBIT, and the floor-plan-only / walkthrough-only code paths do not trigger. Check `EditorPage.tsx` for mode
   comparisons (elevation chips, keyboard handler) and keep them right.

## Tests

- `editor.store.test.ts`: `setCameraMode('TOP_3D')` keeps `selectedId` and the scene.
- Extend `apps/web/e2e/editor.spec.ts` where it walks the camera modes: open **Kamera → 3D üstten**, assert the
  radio item is checked and the room canvas is still there, then go on to the other modes as before. Both projects.
- If you extract the framing maths (distance to fit a room of a given span/aspect at FOV 50°) into a pure function
  (e.g. in `three/zoom.ts` or a new small module) add a unit test for a square, a long-narrow and a tall-narrow room.

## Out of scope

Camera transitions/animations (a later task), changing the existing 2D `Üstten`, wall-thickness/visibility/lighting
rules, the elevation view, touch gestures beyond what OrbitControls already gives.

## Verify

`pnpm lint && pnpm typecheck && pnpm test`; `pnpm --filter @keyif/web test:e2e --project=desktop` **and**
`--project=mobile` for `e2e/editor.spec.ts`. Do **not** commit. Report what changed and what I should look at: the
L-shaped test room and a rectangular one in "3D üstten" (whole room visible, slight perspective, walls with bodies,
no ceiling in the way), tilt/rotate/pan/zoom, switching ORBIT ↔ DOLLHOUSE ↔ TOP_3D without a canvas remount
(no blank flash), reset view, an item dragged in this view, and the wording of the menu item.
