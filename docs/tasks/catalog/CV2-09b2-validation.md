# CV2-09b2 — Validation record (recess render, shader discard and picking)

Date: 2026-10-27. Branch `feature/catalog-v2`, base `cd7ccd2` (09b1). Implemented by a Claude Sonnet agent against
[CV2-09b2-recess-render.md](CV2-09b2-recess-render.md) §1-§7 (including the 09b1 R8 acceptance note). Uncommitted: the
orchestrator reviews and commits. No application server, DB, Redis, bucket or tmux pane was touched except through the
reviewed isolated runner (below). `tools/catalog-cv2`, `packages/catalog-manifest`, `CV2-05a7d-*`, `CV2-03-assets-handoff.md`
and `docs/tasks/catalog/assets/` were not edited.

## 1. What was implemented

| Spec item | Where |
| --- | --- |
| Discard shader, colour pass, every mesh material incl. arrays | `three/recessMaterials.ts` `installRecessMasks`/`hookMaterial`/`patchRecessShader`. Fixed `uniform vec4 uRecessA[4]/uRecessB[4]`, `uniform int uRecessCount`, fixed 4-iteration loop. GLSL (`RECESS_DISCARD_GLSL`) is a one-to-one translation of `recessMaskContainsPoint` (band, then rotated rectangle, inclusive, no extra epsilon). |
| Explicit world-position varying | Vertex: `vRecessWorld = (modelMatrix * (instanceMatrix *) vec4(transformed,1)).xyz` spliced after `#include <project_vertex>`; independent of Three's `worldPosition` defines, carries nested GLTF transforms. |
| Callbacks captured before cloning (C20) | `Model` carries a source material's *own* `onBeforeCompile`/`customProgramCacheKey` onto the clone (Three's `Material.clone` does not guarantee them). `hookMaterial` reads the previous callback and key before replacing them; the composed key is `previous-key|recess-mask-v1-4` (the previous key is evaluated against the previous hook, so it never depends on the wrapper's own text). Count and pose are uniforms, so they never touch source, key or `needsUpdate`. |
| Owned depth/distance materials (C20) | Every shadow-casting mesh gets an owned `customDepthMaterial`/`customDistanceMaterial` (a cloned+composed one when the mesh already had a custom material, else a default `MeshDepthMaterial`/`MeshDistanceMaterial`, exactly what Three would have used). Disposed with the instance. |
| Consumes the feed, no sort/slice (S-03) | `useRecessRole` (PlacedItemMesh) reads `selectRecessCutouts(state).get(item.id)` and `selectRecessPreview` (09b1) and passes the entry's `cutouts` to the uniforms as returned. Only the derived preview is appended (the engine refuses a preview that makes a fifth opening). `writeRecessCutouts` writes in place and, for a list longer than the fixed capacity (a caller bug), draws nothing instead of truncating. |
| Model, both Proxy branches, suspense and error fallbacks | `Model`; `Proxy` split into `SimpleProxyBox` (loading/placeholder) and `PhotoProxyBox` (six face materials) so each owns its mesh and hook; loading, error and no-model fallbacks all receive the same cutouts. |
| Primary url for recess participants (09b1 R8) | `PlacedItemMesh`: a positive-depth SURFACE guest, a root with a feed entry, or the active preview host renders `product.currentValidatedAsset?.glbUrl` (touch and desktop; never `asset`/`assetVersions`); no current url means the listing-size proxy. Every other item keeps its pinned/legacy selection (touch keeps the mobile derivative). |
| CPU picking (C16) | `filterRecessRaycast` wraps each host mesh's `raycast`, drops hits whose world point satisfies `recessMaskContainsPoint`. The touch hit box in `Draggable` and the proxy meshes use the same filter (installed only while cutouts exist). The invisible-SelectionRing `raycast={() => null}` fix is untouched. |
| Lamp shadow refresh, demand canvas | A layout effect writes uniforms then calls `requestLampShadowRefresh()` and `invalidate()` on every cutout change (add, move, delete, undo, cancel, preview); the existing refresh on model re-clone covers current-asset replacement. |
| Cleanup | Layout-effect cleanup disposes owned shadow materials and restores raycasts; `Model` also disposes its per-instance material clones on unmount. Shared geometry/textures are never disposed. |
| Unsupported materials fail visibly | Only built-in Standard/Physical/Basic/Lambert/Phong/Toon/Matcap/Normal materials are patched. A `ShaderMaterial` host with openings is replaced by its (cut) placeholder proxy and `editor.recess.renderUnsupported` is shown; the model returns when no opening is left. |
| Four-opening limitation | `SurfacePlacementUI` shows `editor.recess.overflowLimit` (TR starts with "Bu yüzeyde en fazla 4 açıklık gösterilebilir") whenever any feed entry has `overflow`. The BLOCK issue with `editor.recess.reasons.limit` from 09a2/09b1 is unchanged. |
| Gate (S-01) | With the gate off the feed is the shared empty map, no preview, no recess guest: no participant, so `useRecessMasks` never arms, no material/shadow/raycast change, legacy url selection (test below). |

## 2. Deviations and decisions

1. **Files.** New: `three/recessMaterials.ts`, `recessMaterials.test.ts`, `recessPicking.test.tsx`, `e2e/recessed-render.spec.ts`
   (as proposed) plus a test-only harness `e2e/harness/recess-harness.html` + `recessHarness.ts` (served by the Vite dev
   server, never in the bundle). The React glue (`useRecessRole`, `useRecessMasks`) lives in `PlacedItemMesh.tsx`. Changed:
   `PlacedItemMesh.tsx`, `SurfacePlacementUI.tsx`, TR/EN locales (`renderUnsupported`, `overflowLimit`), `recessUI.test.tsx` (+2).
   **Not changed:** `Viewport.tsx` (the canvas remount already re-creates every `Model`; scene changes already invalidate; the
   hook invalidates by itself for preview changes), `SurfacePicker.tsx` (it queries top planes through the store, never
   scene raycasts, and its preview item goes through `PlacedItemMesh`), `lampShadows.ts` (existing API used as is),
   `surfaceGuestPicking.test.tsx` (passes unchanged).
2. **Lazy arming.** Hooks are installed when a host first has an opening (or at mount if it already has one) and then stay
   (count 0 draws nothing) so that going from 1 to 0 openings and back never recompiles. A host that never had an opening
   is not touched at all.
3. **Light-count variant of depth/distance programs.** Three bakes the light counts of the frame in which a material first
   renders into its program, so each owned depth material of the first host settles to its own variant and every *added*
   instance compiles one lights-aware depth program (and releases it again when removed). The program **count** is stable
   (gate met) but one extra program is compiled per added host; a shared depth material cannot be used because the
   uniforms are per instance.
4. **`Model` side effects for every item (invisible):** material clones are now disposed on unmount, and a source
   material's own compile hooks are carried over. Both are no-ops for the current GLBs.
5. **Walkthrough:** only runtime health is asserted (no shader error, view reachable, holes intact after leaving). The
   walkthrough camera cannot be aimed deterministically at the worktop; the opening geometry is mode-independent
   (scene-derived feed) and shares the code path tested in 3D-top and 2D.
6. **Frame-time baseline** compares *hooked host with 0 openings* against *4 openings* (the hook-free host is Three's
   untouched path and is covered by the gate-off tests); numbers in §4 are SwiftShader (software) and not a budget.
7. **Native WebView:** pending by default (spec). Desktop and Pixel 7 emulation (touch input) are separate from native evidence.
8. **Runner:** `/private/tmp/catalog-cv2-09b2/` is a copy of the reviewed 09b1 runner with name substitution, an optional
   `CV2_09B2_GREP`, variant counting/cleanup and the five extra designs (README there lists every difference). The 09b1 runner
   was run unmodified for the regression pass.
9. **Frontier not covered:** SVG FLOOR_PLAN (nothing to render), exported/offline renders (spec out of scope), ellipse masks, deck/chain.

## 3. Verification (exact results), 2026-10-27

- `pnpm build`: exit 0. `pnpm typecheck`: exit 0. `pnpm lint` (`--max-warnings 0`): exit 0. `pnpm test`: exit 0.

| Suite | Files | Tests |
| --- | --- | --- |
| web | 53 | **566** (521 at 09b1, +45) |
| scene-engine | 26 | 435 (unchanged) |
| api | 30 | 431 (unchanged) |
| worker | 16 | 178 (other track) |
| catalog-manifest | 5 | 201 (other track) |
| mobile | 40 suites | 473 (unchanged) |
| scene-schema | 2 | 16 |
| api-client | 1 | 13 |

New web tests: `recessMaterials.test.ts` 28 (shared truth table of GLSL-order evaluation vs `recessMaskContainsPoint` over
5 rotations x 81 offsets x 9 heights incl. every exact edge; GLSL text; shader patch for ten Three program types; in-place
uniform writes and overflow refusal; hook composition and stable keys; arrays; two hosts with the same cached material;
owned depth/distance incl. composing an existing custom one; unsupported materials; disposal; CPU filter with nested
rotated transforms, grazing ray through the band edge, intact side and stand-in boxes), `recessPicking.test.tsx` 16 (real
R3F pointer dispatch: desktop and touch picking through the hole, rim selects host, proxy-box host with no triangles,
rotated host, **R8 touch tier** primary url for root and guest while an ordinary item keeps its mobile derivative, pinned
url ignored for participants, **gate off draws nothing different**, five children/shuffled order draw exactly the engine's four, same cached GLTF in two hosts,
colour tint, delete/undo/cancel/preview without a new program key, disposal, unsupported material), `recessUI.test.tsx` +2 (limitation note TR/EN).

### Isolated Playwright (`/private/tmp/catalog-cv2-09b2/stack.cjs`, preflight passed before every run)

Preflight (read-only): `keyif_catalog_e2e`/`public`, 29 migrations verified, approved vendor, Redis 6 queue idle, ports 3101/5274
free on IPv4 and IPv6, live listeners observed. Final run `run-8f14ffc3-6bb9-4814-a85a-592f22238bcb`: `passed: true`,
runner exit 0, Playwright exit 0, **32 passed (4.6 m)**, `--workers=1 --retries=0 --trace=on`; fixture row counts back to
the all-zero baseline (incl. variants), shutdown complete, bucket CORS restored byte-for-byte, live listeners identical
before and after (API 3100 pid 25355, web 5273 pid 12414), post-flight ready. 16 tests per project (mobile, desktop):

- Harness, real WebGL 2 (`WebGL 2.0 (OpenGL ES 3.0 Chromium)`, ANGLE/SwiftShader), WebGL asserted first in each test:
  lit colour pass; unlit `MeshBasicMaterial`; six-material array and transparent single material; rotated host through
  nested transforms (three yaws); bowl visible through the hole, cabinet interior kept below the band, a band reaching the
  floor removes it; directional, spot and point shadow passes (light patch through the hole is >25 luma brighter than the
  shadow side, control stays dark); rotated shadow passes; resource gates. Each has a **negative control** that never installs
  the discard (hole shows the host colour; shadow patch as dark as its neighbours), so the assertions fail without the hook.
- Editor (real API/Router/R3F, procedural GLBs answered by `page.route`): two openings with intact tan rim, pick through the
  hole (mouse on desktop, touch tap on Pixel 7) selects the sink and Delete/undo opens/closes exactly one hole, rim selects
  the worktop (confirmation "Üzerindeki 2 eşya da silinecek", cancelled); rotated worktop (bounding-box ratio 0.8-1.25);
  two worktops sharing one cached model with different holes; colour variant keeps its red rim; five basins draw exactly the
  four lowest ids, the fifth stays closed and the limitation text is shown; pick preview opens a third hole and Vazgeç
  closes it; 2D orthographic remount and return keep the holes; walkthrough enter/leave without shader errors. No console
  shader/program error in any test.
- Regression: the unmodified 09b1 runner and `recessed-placement.spec.ts` after these changes: **4 passed (1.4 m)**,
  `passed: true`, counts and CORS restored, live listeners unchanged.

Screenshots (above, below/side shadow, with and without hole, per project) are in
`<run dir>/screenshots/`, e.g. `desktop-two-holes-above.png`, `desktop-spot-shadow-side-with-hole.png`,
`desktop-spot-shadow-side-negative-control.png`.

## 4. Resource and frame-time record (D7: record only; no numeric budget set)

From `resources-desktop.json` / `resources-mobile.json` (same values), harness scene = slab host, 1 directional shadow light,
Chromium WebGL 2 on SwiftShader (software), 480x360, perspective camera straight down:

- Programs after warm-up: floor-only baseline 1; host with owned depth/distance 3; **24 renders with 1 and 4
  openings and changing poses on the host: count stays 3**; each added extra instance with the same materials: 4 (reuses the
  colour/distance programs, compiles one lights-aware depth variant, §2.3), removed again: 3, over 12 cycles; after unmount 1 (= baseline).
- Owned depth/distance materials: 2 for the host, 2 per extra instance; **0 after dispose**.
- Frame time (60 frames, GPU finished by read-back): hooked host with 0 openings 2.82 ms, with 4 openings 2.48 ms (SwiftShader,
  record only; the difference is noise). No per-frame allocation: uniform arrays are written in place (identity-checked in unit tests).

## 5. Open questions / risks for the orchestrator

1. **Depth-program churn per added host (§2.3):** one lights-aware depth program is compiled per added host. Acceptable at this
   scale; an alternative (shared depth material with a texture-encoded mask) is out of scope.
2. **Model replacement of unsupported host materials** shows the cut placeholder box and a notice; if the owner prefers to refuse
   such products at admission instead, that is a 09a1 follow-up (built-in Three materials are all that glTF import yields today).
3. **Native WebView** remains unverified (spec: pending, device is the owner's to name).
4. The dev API 3100 watcher restarts whenever `pnpm build` rewrites workspace `dist` (as noted in 09b1); its pid changed between
   runs for that reason, never within a run. `packages/catalog-manifest/dist` had to be rebuilt several times because the
   concurrent 05a7d track edits its sources and the runner refuses a stale `dist`; only `dist` was written.

## 6. Review fixes (independent review `CV2-09b2-review-code.md`, ACCEPT WITH FIXES)

Applied 2026-10-27, still uncommitted. Where this section differs from §1-§5, this section wins.

| Finding | Fix |
| --- | --- |
| F1 (High) lamp refresh per pointer move | `useRecessMasks` asks `shouldRefreshLampShadows({first, countChanged, dragging, picking})` (pure, in `recessMaterials.ts`): a pose-only write while `dragging` or a pick is active does not call `requestLampShadowRefresh()`. Arm, any change of the opening count (add, delete, undo, cancel, preview appearing/leaving) and every write outside a drag/pick still refresh; the drag-end refresh is `Lights.tsx`'s existing `dragging` effect. `invalidate()` still runs on every write. Tests: policy table (`recessMaterials.test.ts`), and R3F listener counts in `recessPicking.test.tsx`: 4 host drag moves = 0 refreshes, move outside a drag = 1, delete = 1, undo = 1-2 (the restored sink's model mount adds its own pre-existing refresh), preview appears = 1, 3 preview moves = 0, cancel = 1. |
| F2 (High) touch box / proxy band | `filterRecessRaycast(object, cutouts, mode)`; `recessOpeningHit` (`recessMaterials.ts`) has `band` (real triangles: exact `recessMaskContainsPoint`) and `above` (stand-in boxes: same rectangle test with the height clamped into the band, dropped when `y >= yMin`, no upper bound). The touch hit box in `Draggable` and both proxy boxes use `above`; loaded models keep `band`. Tests: predicate table, a 1.05 m box over a 0.9 m opening top (band keeps the top hit, above drops it, rim and cabinet side kept), and an R3F backsplash host (listing height 1.05, support top 0.9 from a heightMap) for mouse and touch: ray over the opening dropped, rim and side kept, click selects the sink. |
| F3 (Medium) depth program per added host | Root cause established from the program cache keys (diff of the two depth programs in the harness): they differ only in the baked light counts (`numDirLights`/`numHemiLights`/`numDirLightShadows`: 0 vs 1). Three renders shadow passes before `setupLights()` of the current frame, so the first-ever depth program compiles against the previous frame's (empty) light state, and every later depth material compiles against the settled light state: one extra, lights-aware program, released again with the last user. Not a defect in the hook. Warming it with `renderer.compile` would need the renderer/camera/scene lights at install time and the program is dropped again at removal, so it is not cheap; **the gate is restated as "program count stable (3 for the host, 4 with one extra host, back to 3 on removal, 1 after unmount); one depth-variant compile per added host"**. Record-only (D7). |
| F4 clone tracking | `Model` records the materials it actually cloned (`owned`) and counts non-cloneable ones (`shared`). Only `owned` are disposed on unmount; a host with a shared (non-cloneable) material is never hooked (`blocked`), refused like an unsupported material, and its raycast stays untouched. Test: a material with no `clone` is not hooked, not disposed, notice raised, marker cleared on unmount. |
| F5 restore custom depth/distance | `installRecessMasks` stores each mesh's original `customDepthMaterial`/`customDistanceMaterial` and `dispose()` puts them back (ours are disposed). Test. |
| F6 persistent notice | `recessRenderIssues.ts` (tiny external store) + `RefusedMarker` in `PlacedItemMesh`; `SurfacePlacementUI` shows `editor.recess.renderUnsupported` (`data-testid="recess-render-refused"`, `role=status`) while any host is shown as its placeholder; the timed notice is kept. Tests: store flag in the R3F refusal test, and a TR UI test. |
| F7 raycast restore | `restore` deletes the own `raycast` unless the object arrived with one (then it is put back). Tests both ways. |
| F8 tests, typecheck | Shared texture is not disposed (clones are; source material and texture are not) and lamp refresh frequency: see F1, F4 and `recessPicking.test.tsx` "textures are never disposed". `apps/web/tsconfig.e2e.json` (non-composite, `e2e/recessed-render.spec.ts` + `e2e/harness`) is run by the web `typecheck` script after `tsc -b`; it found and fixed two real harness type errors (light targets are `Object3D`). The float32-at-the-exact-boundary note is accepted: the boundary is covered in float64 by the shared table and by probes just inside/outside in the browser. |
| F9 batching | The world varying applies `batchingMatrix` (when `USE_BATCHING`) before the instance and model matrices; test on the patched source. |
| F10 selector cost, gate on | Measured in vitest (Node, this machine) on a 198-item scene (12 worktops with 3 recessed basins each, 150 further items): `selectRecessCutouts` cache hit **0.00005 ms** per call (identity-memoised; 0.00005 ms with the gate off); a recompute (new `scene.items` identity, i.e. each drag frame) **0.146 ms** with the gate on versus **0.0135 ms** gate off. One recompute per frame for the whole scene, not per item. Browser/phone numbers still to be taken with the owner's device baseline. |

### Verification after the fixes (2026-10-27)

- `pnpm build` exit 0, `pnpm typecheck` exit 0 (now including `tsconfig.e2e.json`), `pnpm lint` exit 0, `pnpm test` exit 0.
- Tests: web **580** (53 files; 566 before the fixes, +14), scene-engine 435, api 431, worker 178, catalog-manifest 201, mobile 473, scene-schema 16, api-client 13 (unchanged).
- Isolated Playwright, `/private/tmp/catalog-cv2-09b2/stack.cjs`, preflight passed. One earlier full run (`run-75bd9080-...`) was interrupted by the session limit (SIGTERM, 5 mobile editor tests timed out waiting for the camera to settle while the machine was loaded); the runner shut down cleanly, fixture counts were back to zero and CORS restored. Rerun: editor subset `run-0fb47ffd-...` passed; **full run `run-5d8a565c-b80a-40ac-ad3a-7b9cea5ae06a`: `passed: true`, 32 passed (4.6 m)**, 16 per project (mobile and desktop), `--workers=1 --retries=0 --trace=on`. Counts back to the all-zero baseline (incl. variants), bucket CORS restored byte-for-byte, live listeners identical before and after (API 3100 pid 33257, web 5273 pid 12414), shutdown complete, postflight ready. Resource record unchanged: programs 1 / 3 / 4 / 3 / 1, owned materials 0 after dispose, frame time 2.81 ms (0 openings) vs 2.48 ms (4 openings), SwiftShader.
- 09b1 regression, unmodified runner: `run-d10bc427-0f9c-4e17-a983-11cc4de3b0a3`, `passed: true`, **4 passed (1.4 m)**, counts and CORS restored, live listeners unchanged.
- `packages/catalog-manifest/dist` was not rebuilt (the runner did not refuse).
