# CV2-21b validation: layered rail rendering

Spec: `CV2-21-layered-curtain-rods.md` rev 5, step 21b (sections 4.1 to 4.3). Branch `feat/cv2-21-layered-curtains`, local commits only.

## What changed

- `three/WallRail.tsx` (the wall rail JSX moved out of `RoomShell` unchanged) and `three/CeilingKornis.tsx`: rails with no `layers` or one layer keep the
  original meshes and names (`kornis-track`, `kornis-bracket`, `rail-bracket`, two brackets inset `min(0.1, L/4)`, `userData.base`). Two or three layers
  take `three/railLayerGeometry.ts`: one 24 mm rod (wall) or track (ceiling) per layer, finials, cradle rings, shared brackets reaching the front rod
  (count `max(2, ceil(L/1.0)+1)`, ends 0.10 in) or clips every 0.8 m deepened by the pitch; merged into two meshes per rail (`rail-rods` / `rail-bracket`,
  `kornis-track` / `kornis-bracket`), so at most two draw calls.
- `curtainLayerRender.ts`: the render plan of every curtain on a layered rail. `renderOrder = 10 + layer` on every child mesh of the cloned model (a group's
  renderOrder does not propagate), `foldScale = layerFoldScale(...)` on the model's local z (render only: no pose, footprint, validation or price change),
  and the occlusion flag for a back curtain a closed (open <= 0.05) DRAPE or BLACKOUT in front fully covers. `PlacedItemMesh` applies it to its own clone
  and, on touch devices only, hides a covered back curtain while the camera is on the room side of the wall; a selected curtain is shown again.

## Evidence

- Legacy and one-layer rails: `three/curtainRailRender.legacy.test.tsx` snapshots the scene graph (names, transforms, geometry parameters, material flags,
  `userData.base`) of a wall rail and a ceiling korniş. The snapshot was written before the layered path existed (commit "extract WallRail and pin the
  legacy rail scene graph") and did not change afterwards; a one-layer rail is asserted equal to one without `layers`.
- Layered hardware, plan, R3F behaviour (stub renderer, real `PlacedItemMesh`): `three/curtainLayerRender.test.tsx` (15 tests): two meshes per rail, layer lines
  and bracket rules, fold scale equal to `layerFoldScale`, render order on every child mesh and reset when the layers go, touch occlusion hide / show / selected /
  open front layer, desktop never hides.
- Screenshots in `assets/cv2-21b/` (`<project>-<case>.png`): desktop Chrome, a Chromium phone (Pixel 7) and iPhone 14 WebKit, for a 2- and a 3-layer window on a
  wall rod and on a ceiling korniş, an oblique view and a view from above. Harness: `apps/web/e2e/harness/curtain-layers-harness.html` (real layered geometry, plan
  and engine poses; procedural pleated panels with the measured G3a fold depths 0.10 / 0.13 / 0.06 m stand in for the GLBs). Run:
  `CV221B_EVIDENCE=1 E2E_BASE_URL=http://localhost:<port> pnpm exec playwright test -c e2e/harness/playwright.curtain-layers.config.ts` (27 tests, 27 passed; vite on port 5391;
  no API, no database, ports 3000/3100/3101/5173/5273/5274/8081/8082 untouched).
- No z-fighting: two renders of the same oblique view are byte-identical in all three projects, and the control without the fold compression
  (`<project>-control-no-fold.png`) differs, showing the intersecting folds that the compression removes.
- The harness writes no console errors on any project.

## Frame time (spec 4.3)

3 windows, a layer-by-layer room against the same room with 1 layer each, about 10k triangles per curtain panel (like a G3a pair). Best of three runs, a pixel read per
frame. Headless Chromium rasterises in software (CPU time, pessimistic); WebKit uses the machine's GPU. The occlusion skip is the touch rule (back curtains
covered by a closed front drape are not drawn).

| Project | Frames | 1 layer each | 3 layers each | 3 layers, occlusion skip |
|---|---|---|---|---|
| desktop | 40 | 21.15 ms / 32 calls / 35k tris | 52.62 ms / 41 calls / 128k tris (+149%) | 29.77 ms / 32 calls / 38k tris (+41%) |
| iphone-webkit | 400 | 0.89 ms / 32 calls / 35k tris | 0.48 ms / 41 calls / 128k tris (-46%) | 0.38 ms / 32 calls / 38k tris (-58%) |
| mobile-chromium | 40 | 38.96 ms / 32 calls / 35k tris | 55.46 ms / 41 calls / 128k tris (+42%) | 31.32 ms / 32 calls / 38k tris (-20%) |

**Not yet measured: the reference phone (mobile WebView) acceptance of 21b** ("+10 % frame time against the same room with 1 layer each"). Three layers triple the
curtain triangles (up to +75k), so without the skip the 3-layer room costs more than +10 % wherever drawing is triangle-bound; the skip brings a closed
stack back to about the 1-layer cost in the harness. The phone run and an owner phone-test artifact stay open for the owner.

## Limits and notes

- The rod, brackets and the occlusion test are ready for the open state of 21d (`layers[k].open` is already read by the occlusion rule).
- Fading of the front layers while a back curtain is selected, the touch pick preference and the layer chips are 21c.
- From outside the wall (top view with the wall faded) the blend order of a tül in front of a drape may invert; the skip never applies there.
