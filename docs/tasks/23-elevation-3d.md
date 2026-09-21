# 23 — Elevation ("Duvar görünümü"): a static eye-level 3D view of one wall from the opposite side

Status: REVISED after manual testing — the wall view is no longer a locked camera: choosing a wall parks the ordinary 3D camera at the eye-level position facing it (farther back: the wall fills ~3/4 of the view, and the camera may step up to 3 m behind the far wall, shifting sideways when that would put it against an interior wall); orbit, pan and zoom (including back out of the room) all work from there, and choosing the current wall again returns to that position. Original status: done — committed as "feat(scene-engine,web): eye-level 3D elevation view (task 23)". ClickUp: "Editör: elevation wall görünümü (karşı duvardan sabit bakış)"
(`z8tj1h8wze`): "Elevation wall gösterimleri, oda içerisinden o duvara doğru bakmayı gösteren bir gösterim
olacaktır. Walkthrough gibi ama hareketsiz; karşı duvardan göz hizasında bakış şeklinde olacaktır. Şu anki
gösterimdeki gibi 2d değil, 3d olarak görünecektir."

## Today (verified)

- `ELEVATION` is an **orthographic**, straight-on camera at mid-height (`CameraRig.tsx`, `fitOrtho`), only the
  chosen wall is shown (`RoomShell.tsx`: in ELEVATION every other wall gets target alpha 0), and `Viewport.tsx`
  hides FLOOR/SURFACE items and other walls' items in that mode (comment cites SRS FR-DSN-25 — the user's task text
  now overrides it: **everything is shown**, in 3D). `Viewport.tsx`: `ortho = mode === 'TOP_DOWN' || mode ===
  'ELEVATION'` → the `<Canvas key>` **remounts** on every switch to/from it.
- The wall chips ("Wall 1…n", `editor.wallN`) rendered by `EditorPage.tsx` in ELEVATION choose `elevationWall`;
  keep them.
- Walkthrough's eye height logic (task 14): `floorElevationAt(room, x, z) + 1.6`, capped below `ceilingHeight − 0.3`
  (`three/WalkthroughRig.tsx`). Reuse `floorElevationAt` and the same constants/cap.
- Wall visibility is by camera position (tasks 16/17): `nextWallVisibility`, ceiling/floor `surfaceVisible`.

## What to build

1. **Perspective, not ortho:** `Viewport.tsx` — only `TOP_DOWN` is orthographic now, so switching between
   ORBIT / DOLLHOUSE / TOP_3D / ELEVATION never remounts the canvas. Remove the ELEVATION-specific ortho code paths
   (`fitOrtho`'s ELEVATION branch, ortho `camera.up` handling) if they become dead; keep `TOP_DOWN` intact.
2. **Camera placement — new pure function** (put it where it is unit-testable, e.g. `packages/scene-engine/src/
   elevation.ts` exported from `index.ts`, or `apps/web/src/editor/three/elevationCamera.ts`; your call, say why):
   `elevationCamera(room, wallIndex, aspect, opts?) → { position: [x,y,z], target: [x,y,z], fov: number,
   minDistance: number, maxDistance: number }`
   - The camera stands **inside the room, on the opposite side of the chosen wall**: cast a ray from the wall's
     midpoint along its `inwardNormal`, find where it leaves the polygon (the far boundary; works for the L-shaped
     room `[[0,0],[6,0],[6,3],[3,3],[3,5],[0,5]]`), and place the camera on that ray **0.2 m inside** the far
     boundary, at eye height `min(floorElevationAt(room, x, z) + 1.6, ceilingHeight − 0.3)`.
   - It looks at the wall's midpoint at a height of about `min(1.35, ceilingHeight/2)`; horizontally centred.
   - It must show the **whole wall** (its length and the wall height): the distance needed is
     `max(halfLength / tan(hFov/2), halfHeight / tan(vFov/2))` with a ~10 % margin. If the room is not deep enough
     (`available depth < needed`), keep the camera at the far boundary and **widen the vertical FOV** up to a
     maximum of 70° to fit; beyond that accept a partial view (say so in the report).
   - `minDistance` = 0.6 m (can zoom in to detail), `maxDistance` = the placement distance (zooming out never puts
     the camera behind the far wall).
3. **`CameraRig.tsx` for `ELEVATION`:** use the function in `frame()` (also when `elevationWall` changes or reset
   is requested); apply its `fov` to the perspective camera (`updateProjectionMatrix`); **no rotation, no pan**
   (`enableRotate = false`, `enablePan = false` in this mode; the existing wheel/pinch and the zoom buttons still
   dolly between `minDistance` and `maxDistance`); OrbitControls' polar limits stay sane. Other modes must reset
   the FOV to 50° when entered. The zoom buttons' limits (`zoomAtLimit`) must use this mode's distances.
4. **`RoomShell.tsx`:** in ELEVATION use the normal plane rule (remove the "only the chosen wall" special case);
   the chosen wall stays visible because the camera is on its room side, and the wall behind the camera does not
   block (the camera is inside its plane). Ceiling is visible (camera below it). Keep DOLLHOUSE/TOP_DOWN/WALKTHROUGH
   behaviour.
5. **`Viewport.tsx`:** delete the ELEVATION item filters (FLOOR/SURFACE and other-wall items) — all items render;
   `editable` stays true in ELEVATION so wall items can still be dragged/flipped from this view (verify the wall-item
   drag plane math works from an inside perspective camera; report if not).
6. **UI text:** the menu item is "Duvar görünümü" (unchanged). No new i18n keys unless you need one.

## Tests

- Unit tests for `elevationCamera`: a 6×5 rectangle for all four walls (camera on the far side, `0.2 m` inside,
  looking at the wall midpoint, eye height 1.6), the L-shaped room for the walls whose opposite side is the notch,
  a small room (2×2 m) → FOV widened but ≤ 70° and the whole wall fitted or the documented partial-view fallback,
  a raised-floor room (eye height rises with the local floor, capped below the ceiling), distances/limits.
- Extend `apps/web/e2e/editor.spec.ts` where it walks the modes: in **Kamera → Duvar görünümü** assert the wall chips
  are visible, click another chip, and that the canvas is still there; both `desktop` and `mobile`.
- Existing store tests stay green.

## Out of scope

Camera transitions (a later task), the walkthrough, measurement labels, lighting, changing the wall chips' look,
editing tools specific to elevation, the SRS document (I will note the FR-DSN-25 deviation myself).

## Verify

`pnpm lint && pnpm typecheck && pnpm test` (rebuild `@keyif/scene-engine` if you add the function there:
`pnpm --filter @keyif/scene-engine build`, then typecheck again), `pnpm --filter @keyif/web test:e2e --project=desktop`
**and** `--project=mobile` for `e2e/editor.spec.ts`. Do **not** commit. Report your design choices and what I should
look at: Duvar görünümü on every wall of a rectangular room and of the L-shaped room `/editor/01a0be33-79e9-71ae-a976-8b4ad8c18acd`
(the wall fully visible, eye level, room around it, floor furniture and other walls' items visible), a tiny room,
switching to/from other modes without a blank flash, zoom in/out limits, dragging a wall item from this view.
