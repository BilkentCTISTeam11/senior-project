# CV2-16g1b-1b-render validation record

Part G1b-1b-render of `CV2-16g1b-sliding-doors.md` (rev 2; section 9 overrides 1-8, 9.12 and section 11 apply). Branch `feat/cv2-16g1b-1b-render`, on top of G1b-1a-ii
(PR #98, merged with main e0dce917 where G1b-0, G1b-3 and 1a-i are live). Local commits only, nothing pushed. Render only: no toolbar, sheet or picker work (that is 1b-UI),
no generator or import set (G1b-2), no interior face 1 (G1b-1c).

## What changed

| Area | Change |
|---|---|
| `packages/scene-engine/src/slidingTrack.ts` (new) | The one source of the render numbers. `SLIDING_TRACK` (bar 8 mm thick = `SURFACE_RAIL_TOP`, 40 mm deep, 0.02 overshoot = `SLIDE_RUN_MARGIN`, standoffs, end stops, `#1a1a1c`, roughness 0.45), `slideTravel(mode, W, C)` (SURFACE `(W+C)/2`, POCKET `W-0.04`, IN_FRAME `W/2`), `barnRailSpan` (`-(C/2+W+0.02)` .. `+(W/2+0.02)`, stack-left), `openGlazedShare`, `barnRailTop` (`outer.height + 0.008`), `barnRailBoxes` (bar with its front at wall face + `slide_depth`, two standoffs back to the face, two end stops), `SURFACE_GROUP_Z = -0.05`, `SURFACE_FACE_Z = 0.05`. Exported from the index. |
| `lighting.ts` | `WindowFillOptions.openGlazedOpenings` (open-state glazed share of a sliding door that keeps a fixed pane). An open door in the map is scaled by it, never below its shut share, floored at `GLAZED_DOOR_MIN_FILL`; any other open door still gets the full fill. |
| `openingCasters.ts` | `openingFrameCaster(..., { bare })`: an open SURFACE or POCKET leaf stands aside from a frame-less hole, so nothing is cast (a full leaf wins over `bare`; default unchanged). |
| `web/.../slidingProduct.ts` (new) | `slideSpecOf(product)` (null for hinged, windows, NULL-mode SLIDING and no spec), `slidePose(swing, open, spec)` (`{ kind: 'slide', mirror, travel, open, anchorZ }`), `createSlideRig(root, mode, travel)`, `doorIsOpen`. |
| `RoomShell.tsx` | `openingProductPose(swing, open, width, type, slide?)`: with a slide spec it returns the slide pose (never `hingeX` or `angle`); without one the hinged branch is byte-identical (no `kind` key, so the goldens hold). `OpeningProduct` takes `slide`: no pivot, no rotation; group at `[0, -h/2, anchorZ ?? -T/2]`; mirror group `scale -1` when `side(swing) != (stackHint ?? 'LEFT')`; `SlideRail` (SURFACE only, in the mirror group so it flips with the model). Callers pass `slideSpecOf(fitted.product)` for outer and interior (face 0) walls. `FittedOpeningCaster` takes `bare` (open barn/pocket). Reported glass carries `slideTravel` (sürme with moving nodes and glass). |
| `PlacedItemMesh.tsx` | `Model` takes an optional `slide { mode, travel, open }`. The rig is built in the clone memo; `SlideMover` (mounted only for a slide model, so every other `Model` adds no frame work) runs `useOpenProgress`. IN_FRAME models with `Slide_*` nodes and glass also report `slideTravel`. |
| `useOpenProgress.ts` (new) | `useOpenProgress(open, apply)`: starts settled at the current state (an already-open door loads open), 300 ms eased `useFrame` animation straight into three nodes (no React state), returns at once while settled, `prefers-reduced-motion` snaps, re-applies the value when `apply` changes (re-cloned model). |
| `glazedOpenings.ts`, `Lights.tsx` | `OpeningGlass.slideTravel`; `Lights` builds `openGlazedOpenings` from it with `openGlazedShare` and counts a slide door as open only with a side set. |

Behaviour of the moving parts: `Slide_*` nodes (topmost only; three sanitises names, `Slide Panel` loads as `Slide_Panel`) move `base - travel/scale` on x, where `base` is the node's own
translation (so a non-zero Blender translation is kept) and `scale` the product of the scales above it (a quantised parent does not stretch the travel). A nested `Slide_*` inside another moves once.
With no `Slide_*` node SURFACE and POCKET move the whole model, IN_FRAME and NULL stay closed (spec 2.3). The move is in model space inside the mirror group, so a RIGHT stack flips it for free.
A product with no `slideMode` (hinged, window, NULL-mode SLIDING) takes the old path untouched: same element tree, pivot and rotation.
Open needs a side (`swing != NONE`), like the hinged door.

## Tests (new)

- `slidingTrack.test.ts` (scene-engine): travel per mode; rail span with C != W (rev 2: not swapped); shut and open leaf inside the span with the overshoot to spare; a corner hole at the exact minimum run (`slideStackSpace` true) keeps every rail box inside the wall; bar top `outer.height + 0.008`, underside = `outer.height` (hanger contact); front face = face + `slide_depth`; standoffs reach the face; shallow `slide_depth` drops them; `SURFACE_GROUP_Z`. **Drift placeholder:** compares `slidingTrack` in `tools/catalog-cv216/blender/params-16g-g1b.json` to `SLIDING_TRACK` once G1b-2 adds that file (skipped while it does not exist) plus an `it.todo` for the Python hanger/bar assertion.
- `lighting.test.ts` (+1): open sliding door with `openGlazedOpenings` scaled by the share and floored; shut keeps its own share; an open door not in the map keeps the full fill. `openingCasters.test.ts` (+1): `bare` casts nothing, not-bare and `fullLeaf` unchanged.
- `slidingProduct.test.ts` (16): spec reading and the null cases; pose table for the three modes over every swing and open state (kind `slide`, no `angle`/`hingeX`), travel, mirror rule with `stackHint` LEFT/RIGHT/null, open needs a side, anchor z; hinged call still `{ hingeX, angle, mirror }`. Rig on **synthetic GLBs** (built in three, exported with `GLTFExporter`, parsed with `GLTFLoader`): SURFACE with a `Slide_Leaf` node translated x 0.3 (the leaf's visible centre moves by exactly the travel from there, and the guide stays), POCKET, IN_FRAME (`Slide Panel` sanitised), whole-model fallback and closed IN_FRAME, scaled parent and nested `Slide_*`; `openGlassBounds` (the moving pane over the fixed pane leaves only the fixed span).
- `useOpenProgress.test.tsx` (6): ease; starts settled (shut 0, open 1, no frame work); 300 ms eased to exactly 1 then early-out; reversing mid-way continues from the current value; reduced motion snaps; re-applies on a new `apply`.
- `openingProductSlide.test.tsx` (9, real `OpeningProduct` and `Model` in an R3F tree with a stubbed renderer, `advance` frames with a controlled clock): no rotation on any ancestor in any mode, shut or open; anchor z -0.05 for SURFACE at wall thickness 0.05, 0.1 and 0.3 and -T/2 for POCKET and IN_FRAME; SURFACE opens by (W+C)/2 and keeps the 0.3 node translation as base; RIGHT stacks mirror and slide to +x; a 300 ms animation (start, mid, settled, closing); the rail only for SURFACE, numbers from the engine (span, top, front face, standoff at the face), mirrored for a RIGHT stack, the open leaf inside the span; a sürme reports `slideTravel`, none for a barn or pocket.
- `roomShellSlide.test.tsx` (3): RoomShell hands `slide` to `OpeningProduct` for outer and interior (host depth passed) products with a mode and `null` for hinged and NULL-mode ones; the sun caster is `bare` only for an open barn or pocket (a sürme, a hinged and a NULL-mode door keep the frame ring).
- Mutation check: forcing `anchorZ: null` and `mirror: false` fails 6 tests across the new files.
- Unchanged and passing: `hinged-doors.json`, `opening-product-pose.json`, `window-rails*.json`, `window-door-rails*.json`, `live-product-shapes.json`, `openingProductMirror.test.tsx`, `slidingDoorArc.test.tsx`, `slidingDoorPlan.ui.test.tsx`.

## Checks (one package at a time; no server, no port, no DB)

Setup: `pnpm build` of scene-schema and scene-engine in the worktree (the web tests import their `dist`; the engine dist was rebuilt after the last engine change).

| Check | Result |
|---|---|
| scene-engine `vitest run` | 104 files, 2080 passed, 1 skipped, 1 todo |
| scene-engine `tsc --noEmit` | clean |
| web `vitest run` (all) | 219 files, 2537 passed, 1 skipped |
| web `tsc --noEmit -p tsconfig.app.json` | clean |
| eslint `--max-warnings 0` on every changed or new .ts/.tsx file (18) | clean |

Not run: Playwright and the e2e files (1b-UI brings the toolbar), api and worker suites (untouched), catalog-manifest.

## Review round (independent review: no live regression; items applied as new commits)

1. **Open sürme daylight was inverted** (the union of fixed and moved glass is smaller than the shut glass, so opening lowered the fill). Now `open = shut*(1-cleared)+cleared`, `cleared = travel/width` (`openGlazedShare`); `Lights` passes it, `Model` reports `slideTravel` instead of the removed `openBounds`/`openGlassBounds`, and `windowFillLights` lifts any open share to the shut share. Tests: `slidingTrack.test.ts` (formula, open >= shut for every share and travel), `lighting.test.ts` (open >= shut for hinged/barn/pocket/sürme, a low caller share is lifted, floor), `Lights.slide.test.tsx` (real `Lights` tree: sürme open >= shut and equal to the formula, barn, pocket and hinged give the full fill).
2. **Stale `openDoors` with swing NONE.** `doorIsOpen(opening, slide, openDoors)` (slide door open only with a side, like `slidePose`; any other door keeps the raw flag) is used by the caster (`fullLeaf`/`bare`) and by `Lights`. Tests: `slidingProduct.test.ts`, `roomShellSlide.test.tsx` (outer and interior, all three modes, hinged unchanged), `Lights.slide.test.tsx`.
3. **Rail overshoot 0.02** (was 0.03; = `SLIDE_RUN_MARGIN`), end stop inside the bar's end (test: `endStopWidth <= overshoot`). Test: a hole at the exact minimum run `W + 0.02` from the corner keeps every rail box at or after the wall end. `effectiveFit`'s stack-space rule is untouched. Spec section 9.1 and the new 9.13 say so.
4. **Extra tests.** (a) Two doors sharing one cached GLTF (`openingProductSlide.test.tsx`): opening one leaves the other and the cached scene's node translation untouched. (b) The `Lights` wiring (above). (c) `bare` for an interior-wall opening and with swing NONE plus `openDoors` (`roomShellSlide.test.tsx`). (d) A non-slide `OpeningProduct` mounts no `SlideMover` (`useOpenProgress` call count 0; a slide product mounts one). Plus the SURFACE anchor tied to the wall face: the leaf's back face stands 0.03 off the face (z = 0 of the opening frame) at wall depths 0.05, 0.1 and 0.3, POCKET centres on -T/2. Mutation checks: reverting the `doorIsOpen` use in `Lights`, or the open-share formula, fails `Lights.slide.test.tsx`.

Re-run after the review: scene-engine `vitest run` 104 files, 2083 passed, 1 skipped, 1 todo, `tsc` clean; web `vitest run` 220 files, 2547 passed, 1 skipped, `tsc -p tsconfig.app.json` clean; eslint `--max-warnings 0` on every changed file clean; every golden listed above passes unchanged.

## Deviations and notes

1. **`params-16g-g1b.json` does not exist yet** (G1b-2 creates it under `tools/catalog-cv216/blender/`). The constants live in `slidingTrack.ts`; the drift test is a placeholder that starts checking a `slidingTrack` object in that file the moment it exists.
2. **Pose shape.** Spec 2.3 says `openingProductPose` returns `{ kind: 'swing' | 'slide', ... }`. The hinged result stays `{ hingeX, angle, mirror }` without `kind`, because `opening-product-pose.json` is a golden of that exact shape (hard requirement). The slide branch (only when a slide spec is passed) returns `{ kind: 'slide', ... }`; the overloads type both.
3. **Only a product with a `slideMode` is a slide product.** A NULL-mode SLIDING product still swings as before (1a-ii deviation 1: bit-identical live shapes).
4. **Animation 300 ms** (the task asked for 300; spec 2.3 said 280), eased in-out; `FadingOpening` uses the same duration.
5. **Casters.** `fittedCasters` also depends on `products` and the scene's `openings` now (it reads the product's mode for `bare`). Each caster still rebuilds its geometry only when its own signature changes, so opening one door rebuilds only that door's caster; `bare` is part of the signature. A shut SURFACE leaf casts the hole-sized leaf (its overhang beyond the hole is not cast), as the spec's "solid leaf with the glass hole".
6. **Daylight** is done through `openGlazedOpenings` for IN_FRAME only (a barn or pocket clears the hole: full fill, as before); see the review round for the formula and its `Lights.tsx` wiring test.
7. **Interior walls: face 0 only.** An interior SURFACE model stands 0.05 off face 0 whatever the wall depth; face 1 and `OUTWARD` = face 1 are G1b-1c. POCKET and IN_FRAME stay centred on the host depth.
8. **FloorPlanView**: verified, not changed. The quarter arc is already hidden for a fitted sliding door (G1b-0, and 1a-ii for interior ones; `slidingDoorPlan.ui.test.tsx` still passes). No slide direction or stack is drawn: spec 9.10 does not list a plan or 3D clearance overlay for this part.
9. **Not in this part (as written in spec 9.10):** the catalogue product viewer (`ProductViewerCanvas`) does not draw the barn rail yet (`SlideRail` is exported from `RoomShell.tsx` for it); the mobile-derivative node-translation worker test of spec 4.4 (needs meshopt, G1b-2 with real assets); the open/close button, stack-side buttons, picker facets and Playwright (1b-UI).
10. The whole-model fallback (a SURFACE or POCKET GLB without `Slide_*` nodes) moves the cloned root, while the glass registered for the daylight and the shadow stays at the shut position.
