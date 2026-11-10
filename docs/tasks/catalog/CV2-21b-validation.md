# CV2-21b validation: layered rail rendering

Spec: `CV2-21-layered-curtain-rods.md` rev 5, step 21b (sections 4.1 to 4.3). Branch `feat/cv2-21-layered-curtains`, local commits only.

## What changed

- `three/WallRail.tsx` (the wall rail JSX moved out of `RoomShell` unchanged) and `three/CeilingKornis.tsx`: rails with no `layers` or one layer keep the
  original meshes and names (`kornis-track`, `kornis-bracket`, `rail-bracket`, two brackets inset `min(0.1, L/4)`, `userData.base`). Two or three layers
  take `three/railLayerGeometry.ts`: one 24 mm rod (wall) or track (ceiling) per layer, finials, cradle rings, shared brackets reaching the front rod
  (count `max(2, ceil(L/1.0)+1)`, ends 0.10 in) or clips every 0.8 m deepened by the pitch; merged into two meshes per rail (`rail-rods` / `rail-bracket`,
  `kornis-track` / `kornis-bracket`), so at most two draw calls.
- `curtainLayerRender.ts`: the render plan of every curtain on a layered rail. `renderOrder = 10 + layer` on every node of the cloned model (three reads a Group's as its groupOrder and a mesh's
  as its own), `foldScale = layerFoldScale(...)` on the model's local z (render only: no pose, footprint, validation or price change),
  and the occlusion flag for a back curtain a closed (open <= 0.05) DRAPE or BLACKOUT in front fully covers, along the rail and in height (the front
  is at most 1 cm shorter). `PlacedItemMesh` applies the plan to its own clone and, on touch devices only, hides a covered back curtain while the camera is
  in front of the covering curtain's front face (+5 cm); a selected curtain is shown again. The hide uses a dedicated inner group (`item-model`), never the
  outer item group, whose `visible` belongs to the shell fade (a faded wall hides its items; the occlusion never overrides that and asks for a shadow-map
  refresh only when its answer changes). Plans are interned by value, so an unrelated commit does not re-render layered curtains.

## Evidence

- Legacy and one-layer rails: `three/curtainRailRender.legacy.test.tsx` snapshots the scene graph (names, transforms, geometry parameters, material flags,
  `userData.base`) of a wall rail and a ceiling korniş. The snapshot was written before the layered path existed (commit "extract WallRail and pin the
  legacy rail scene graph") and did not change afterwards; a one-layer rail is asserted equal to one without `layers`.
- Layered hardware, plan, R3F behaviour (stub renderer, real `PlacedItemMesh`): `three/curtainLayerRender.test.tsx` (19 tests): two meshes per rail, layer lines
  and bracket rules, fold scale equal to `layerFoldScale`, render order on every child mesh and reset when the layers go, touch occlusion hide / show / selected /
  open front layer, a shorter front curtain and a camera between the curtains do not occlude, desktop never hides, the shell fade (`shellFade.walls`) keeps
  an item invisible with legacy and layered rails, with and without occlusion, and no shadow-map refresh happens per frame.
- Screenshots in `assets/cv2-21b/` (`<project>-<case>.png`): desktop Chrome, a Chromium phone (Pixel 7) and iPhone 14 WebKit, for a 2- and a 3-layer window on a
  wall rod and on a ceiling korniş, an oblique view and a view from above. Harness: `apps/web/e2e/harness/curtain-layers-harness.html` (real layered geometry, plan
  and engine poses; procedural pleated panels with the measured G3a fold depths 0.10 / 0.13 / 0.06 m stand in for the GLBs). Run:
  `CV221B_EVIDENCE=1 E2E_BASE_URL=http://localhost:<port> pnpm exec playwright test -c e2e/harness/playwright.curtain-layers.config.ts` (27 tests, 27 passed; vite on port 5391;
  no API, no database, ports 3000/3100/3101/5173/5273/5274/8081/8082 untouched).
- No z-fighting: 10 frames with the field of view nudged by 0.001 to 0.003 degrees (depth rasterisation changes, parallax between layers does not) in the oblique
  view; the share of pixels that change a lot stays below 0.05 % in all three projects (`<project>-jitter.json`: 0.014 %, 0.007 %, 0.006 % at most). The control
  (the legacy stack on one line, tessellated differently) flickers on the Chromium software rasteriser (0.17 % and 0.36 %) but not on WebKit's GPU, so it is recorded,
  not a gate. The no-fold control (`<project>-control-no-fold.png`) differs from the compressed picture, showing the intersecting folds the compression removes.
- The harness writes no console errors on any project.

## Frame time (spec 4.3): NOT a GPU measurement

3 windows with 3 layers each against the same room with 1 layer each, about 10k triangles per curtain panel (like a G3a pair). Best of three runs; each frame is
`renderer.render` plus a 1-pixel `readPixels`, timed in JavaScript. These are **JS-side timings, not GPU timings**: headless Chromium rasterises in software (CPU
time), and the WebKit numbers (sub-millisecond, 400 frames) mostly measure command submission, so they are not valid evidence of frame cost on a phone. They show
the draw-call and triangle growth and what the occlusion skip removes, nothing more.

| Project | Frames | 1 layer each | 3 layers each | 3 layers, occlusion skip |
|---|---|---|---|---|
| desktop | 40 | 23.84 ms / 32 calls / 35k tris | 50.67 ms / 41 calls / 128k tris (+113%) | 22.30 ms / 32 calls / 38k tris (-6%) |
| iphone-webkit | 400 | 0.55 ms / 32 calls / 35k tris | 0.52 ms / 41 calls / 128k tris (-6%) | 0.42 ms / 32 calls / 38k tris (-23%) |
| mobile-chromium | 40 | 28.54 ms / 32 calls / 35k tris | 62.40 ms / 41 calls / 128k tris (+119%) | 28.09 ms / 32 calls / 38k tris (-2%) |

**Open: the reference-phone (mobile WebView) acceptance of 21b** ("+10 % frame time against the same room with 1 layer each"). It still has to be measured on the
phone, with the owner's phone-test artifact if requested. Three layers triple the curtain triangles (up to +75k), so without the skip the 3-layer room costs more than
+10 % wherever drawing is triangle-bound; the skip returns a closed, fully covering stack to about the 1-layer triangle count.

## Limits and notes

- The rod, brackets and the occlusion test are ready for the open state of 21d (`layers[k].open` is already read by the occlusion rule).
- Fading of the front layers while a back curtain is selected, the touch pick preference and the layer chips are 21c.
- From outside the wall (top view with the wall faded) the blend order of a tül in front of a drape may invert; the skip never applies there.
- Known limit: three sorts transparent objects by the nearest Group's `renderOrder` first, and a curtain on a layered rail carries group order 10 and up, so its
  blended tül is drawn after the scene's other transparent items and can overdraw a transparent item standing in front of it (a glass table in front of the window).
- The occlusion test of the real `Draggable` frame path runs in the R3F jsdom tests (real `PlacedItemMesh`, stub renderer). The WebGL harness draws the real
  geometry, plan and poses but not the editor component tree: that needs a GLB pipeline in the harness and is not done.
- For 21d: `OCCLUSION_MAX_OPEN` (0.05) should tighten to 0.02 once panels animate, since a nearly closed curtain still leaves slivers of the one behind.
