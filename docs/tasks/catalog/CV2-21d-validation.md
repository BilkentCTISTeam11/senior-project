# CV2-21d validation: open / closed per layer

Spec: `CV2-21-layered-curtain-rods.md` rev 6, step 21d. Branch `feat/cv2-21-layered-curtains`, local commits only. Everything is behind
`design.features.curtainLayers` (`CURTAIN_LAYERS_ENABLED`); a curtain on a legacy rail (no `layers`) is never split and stays closed, as today.

## R11 precondition: failed (2026-11-10), owner decision B

All 33 frozen G3a GLBs (`g3a-freeze/in/glb`) and all 33 mobile derivatives (`g3a-freeze/out/objects`, meshopt + WebP) are three flat nodes named after their
materials (`Velvet`/`VelvetHem`/`Carrier`, `Linen`/`LinenHem`/`Tape`, `Sheer`/`SheerHem`/`Tape`, `Gauze`/`GauzeHem`/`Ring`): `gen_textile.py:843` calls
`merge_by_material()` before export, so `panel0`/`panel1`/`ring{n}`/`carrier{n}` exist only as Blender objects. Owner chose B: split at load time, no new freeze.

## What was built

- `three/curtainPanels.ts`: `splitCurtainPanels(scene)` (connected components over the index buffer, cached per loaded scene, so per URL, primary and mobile separately),
  `applyCurtainPanels(root, source)` (groups `panel0` / `panel1`, origin on the panel's outer edge, the instance's own materials, geometry shared; fallback C squeezes the
  whole model along x), `panelWidthFactor` (`1 - open * 0.75`). Marks (rings, carriers): faces within 1 mm join into one mark, the mark goes to the panel whose body
  vertices are nearest in x and y, and a gap under 2 mm (the pair centre) is broken by the sign of x (`x <= 0` left).
- `useOpenFraction` (`three/useOpenProgress.ts`): 300 ms ease from the current fraction to the target, no React state per frame, snaps with reduced motion.
- `Model` (`PlacedItemMesh.tsx`): only a curtain with a render plan (a layered rail) is split; `layerRender.open` drives the rig.
- `layers[k].open` through `setCurtainLayerOpen(railId, k, open)` (flag, a curtain in the slot, one undo step, closed removes the key); the plan carries `open`;
  `OCCLUSION_MAX_OPEN` is now 0.02; daylight already read `open` (`cover_k = 1 - open * 0.75`).
- UI: Kapalı / Açık chips on every live row of the rail card (2+ layers), and an Açık / Kapalı toggle (pressed = open) on the selection toolbar.

## Evidence

- `curtainPanels.test.ts` (8): split of a synthetic G3a-like pair, all triangles kept on the same vertex attributes, pivots at the outer edges, marks by nearest panel and the
  centre tie (x = 0 left, a hair right is right, the owner panel beats the sign away from a tie), caching, the fallback cases (one component, no two-component mesh,
  rotated, nested, unindexed), panel transforms at open 0 / 0.5 / 1 with the outer edges fixed, fallback C, shared geometry between instances.
- `curtainPanels.frozen.test.ts` (2, skipped where the freeze folder is absent, `G3A_FREEZE` overrides it): **all 33 primary and all 33 mobile derivatives split exactly, no
  fallback.**
- `curtainLayerRender.test.tsx` (27): in the real `PlacedItemMesh` (stub renderer) a layered curtain is split, an open layer scales its panels to 0.25 about the outer
  edges, toggling eases over 300 ms (not a jump) and back, a model that does not split squeezes whole, a legacy curtain is never split; plan `open`; occlusion at 0.02.
- `curtainLayers.actions.test.ts` (+4 and the undo table): store toggle, undo/redo, flag off, empty slot; `StyleSheets.curtainLayers.test.tsx`: card chips and toolbar toggle.
- Playwright (real editor, API mocked; `e2e/curtain-layers-editor.spec.ts`, 12 tests = 4 flows x desktop Chrome, a Chromium phone, iPhone 14 WebKit): the front kadife fon of a
  2-layer window closed, then Açık (the panels gather at the sides and the tül behind shows), Kapalı, and undo. The e2e GLB is now a merged two-panel pair like the frozen
  files. Screenshots: `assets/cv2-21c/<project>-open-closed-front-{closed,open}.png`.

## Split cost and memory (once per URL, only for a curtain on a layered rail)

Measured by `curtainPanels.frozen.test.ts` on the 66 real files in Node/jsdom on the orchestrator's Mac (M-series; the phone is not measured):

| Files | Split time mean | max | Max triangles | Max marks | Centre ties (all 33) |
|---|---|---|---|---|---|
| 33 primary | 1.1 ms | 3.9 ms | 20608 | 34 | 4 |
| 33 mobile derivative (meshopt, quantized) | 7.0 ms | 14.6 ms | 20608 | 34 | 4 |

- The mobile numbers include reading quantized attributes through `getX` (the decode itself happens in the loader, before the split). On a phone expect a few times that
  (tens of ms) once per URL, on the first curtain of a layered rail that uses it; later instances reuse the cached split.
- Memory: vertex attributes are shared, so the split adds one index copy per mesh and URL (every triangle is in exactly one half): at most about 124 KB (Uint16) for the
  largest pair. The temporary component lists are freed after the split. Per instance: two groups and up to six meshes instead of three, and one material clone per
  half (about twice the material clones of an unsplit pair).
- Draw calls: a split pair draws up to six meshes instead of three. With the 21b merged rails and the occlusion skip this is the cost of the open state, only on layered rails.
- The first curtain of a layered rail splits when its model loads; deferring the split to idle time is possible if the phone measurement shows a hitch.

## Limits

- 4 marks across the 33 files sit in the centre strip and are placed by the sign-of-x rule; a mark can land on the other panel of the pair (one ring or carrier, in a 3 cm strip).
- A model that does not split exactly squeezes whole (fallback C); all 66 frozen files split, so it is only for future products.
- A single-layer rail has no open state (it renders as today).
