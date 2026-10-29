# CV2-09b2 — Independent code review (render, shader discard, picking)

Date: 2026-10-27. Reviewer: independent Code Reviewer sub-agent (did not write the change). Scope: uncommitted changes under
`apps/web` on top of 09b1 `cd7ccd2` (`PlacedItemMesh.tsx`, `SurfacePlacementUI.tsx`, locales, `recessUI.test.tsx`, new
`recessMaterials.ts`, `recessMaterials.test.ts`, `recessPicking.test.tsx`, `e2e/recessed-render.spec.ts`,
`e2e/harness/*`) and `CV2-09b2-validation.md`, against `CV2-09b2-recess-render.md` (incl. §7 R8), the 09 index and the as-built
09b1. Three is 0.186.0 (source read in `node_modules`).

## Verdict: ACCEPT WITH FIXES

The core is sound and unusually well evidenced: the GLSL is a faithful one-to-one translation of `recessMaskContainsPoint`, the
material lifecycle is correct, gate-off is inert, R8 is implemented and tested, and real-WebGL negative controls exist. Two findings
(F1 touch lamp-shadow refresh storm, F2 touch hit-box band mismatch) should be fixed before the commit; the rest are low or nits.

## Commands run (this review)

| Check | Result |
| --- | --- |
| `pnpm typecheck` (all packages) | exit 0 |
| `pnpm lint` (`eslint . --max-warnings 0`) | exit 0 |
| web vitest (`apps/web`) | 53 files, 566 tests passed, exit 0 |
| `vite build --outDir <scratchpad>` (so no repo `dist` was written) | exit 0; `grep` for `harness` in `index.html` and every emitted JS file: no match; `recess-mask-v1` is present only in the main `index-*.js` chunk |
| Playwright e2e | **not run** (needs the isolated API3101/web5274 stack; I may not operate servers). The e2e verdicts below rest on code reading plus the validation record, not on my own run. |

## What was verified as correct (no finding)

- **GLSL vs CPU predicate.** `RECESS_DISCARD_GLSL` (`recessMaterials.ts`) uses `a=(cx,cz,hx,hz)`, `b=(cos,sin,yMin,yMax)`; band test
  first, then `|dx*c - dz*s| <= hx && |dx*s + dz*c| <= hz`, inclusive, no epsilon. Identical to `recessPlacement.ts:145-153`.
  Loop is fixed at `RECESS_MAX_CUTOUTS` (4) with `break` on `uRecessCount`; arrays are `[4]`; `writeRecessCutouts` refuses (draws
  nothing) on more than 4 instead of truncating; `useRecessRole` additionally guards the preview append. No out-of-bounds index is possible.
- **Discard in all three passes.** Colour, depth and distance programs are patched by the same function; three shipped chunk layouts
  (`#include <project_vertex>` and `void main() {`) exist in all ten program types the unit test exercises. In Three 0.186
  `WebGLShadowMap.getDepthMaterial` re-assigns `side/alphaMap/alphaTest/map/displacement*/clipping*` onto the custom depth/distance
  material every call, so replacing the default shadow material with an owned one does not lose alpha-tested or double-sided shadow
  behaviour. The default shadow materials in Three are `new MeshDepthMaterial()` / `new MeshDistanceMaterial()` (no RGBA packing), so
  the owned defaults are equivalent.
- **World-position varying.** `vRecessWorld = modelMatrix * (instanceMatrix *) vec4(transformed,1)` is spliced after `project_vertex`,
  so it uses the skinned/morphed position and the real model matrix; nested GLTF node transforms are inside `modelMatrix`. It does not
  depend on `worldPosition` defines. (USE_BATCHING is not handled, see F9.)
- **Program sharing across hosts.** Three calls `onBeforeCompile` per material (the per-material `programs` map) even when the GL
  program is shared by cache key, so each host's uniforms object is bound correctly although the key is identical. Composition of
  previous key (evaluated with the previous hook) plus `RECESS_PROGRAM_KEY` is correct and independent of wrapper text.
- **C20.** `Model` copies a source material's own `onBeforeCompile`/`customProgramCacheKey` onto the clone after `clone()`;
  `ownedShadowMaterial` reads them before cloning; `hookMaterial` reads previous callbacks before replacing. Count/pose changes only
  write uniforms (the lifecycle test asserts `material.version` is unchanged).
- **Deviation 4 safety (question 4).** `Material.dispose()` in Three 0.186 only dispatches `dispose`; the renderer's
  `deallocateMaterial` releases program references and `properties`. It never disposes textures or geometry. Per-instance clones
  share `map`/`normalMap` etc. with the cached GLTF material, and those textures survive. R3F does not auto-dispose `<primitive>`,
  so there is no double disposal. A disposed material that is reused (StrictMode effect replay) is simply re-initialised by Three.
  Safe, with the caveat in F4 and the missing test in F8.
- **Gate-off inertness (question 3).** With the gate off: `selectRecessCutouts` is the shared empty map, no preview, no
  `isRecessGuest`, so `participant=false` and URL selection is the legacy expression verbatim; `useRecessMasks` never arms (no hook,
  no owned material, no raycast wrapper, `hitBox` effect returns early). The only observable differences are the two items in
  deviation 4 (clone disposal on unmount, own-hook carry-over) plus one cheap `createRecessState()` allocation per mesh instance.
  The gate-off test checks material hooks, custom depth/distance, own `raycast`, hit results and the mobile URL.
- **R8.** `url = recess.participant ? currentValidatedAsset?.glbUrl ?? null : legacy`, for touch and desktop; a root without a
  current GLB falls to the listing-size proxy; an ordinary item keeps the mobile derivative. Test "touch tier: recess root and guest
  render the primary url; an ordinary item keeps its mobile derivative" covers it, as does the pinned-URL-ignored test.
- **Desktop picking filter.** `Mesh.raycast` hit points are world points, so `recessMaskContainsPoint(cutout, hit.point)` is the
  right test; hits are filtered in place from `start`; a host hit is dropped only inside the opening's rectangle and y band, which is
  exactly the geometry the shader hides. Sides/rim/body below the band stay. No wrongly dropped desktop hit found.
- **Harness exclusion (question 8).** `apps/web/index.html` is the only Vite entry; `e2e/harness/*` is reachable only through the dev
  server path `/e2e/harness/...`. Confirmed by the build above: no harness string in any emitted asset. `vitest` excludes `e2e/**`.
- **Negative controls (question 9).** Every harness probe is paired with `mask:false` and asserts the opposite; shadow tests assert a
  >25 luma delta and that the control is within 12; WebGL2 is asserted first in `openHarness`; a band reaching the floor and a cabinet
  below the band prove the y band is what decides. Unit tests: CPU truth table over 5 rotations x 81 offsets x 9 heights incl. exact
  edges; removal/undo drops the CPU filter; touch and proxy-box paths are covered.

## Findings

Severity: **High** = fix before commit; **Medium** = fix or consciously accept; **Low/Nit** = follow-up.

### F1 — High — `PlacedItemMesh.tsx:188` (also :760) — lamp shadow refresh on every cutout change defeats the touch drag throttle

**Failure scenario.** On touch, lamp shadow maps are static and `Lights.tsx:177-184` deliberately skips refreshes while `dragging`
("re-rendering [point-light cube maps] on every pointer move while an item is dragged drops phones to single-digit fps", refresh once
when the drag ends). The new layout effect in `useRecessMasks` calls `requestLampShadowRefresh()` whenever `cutouts` changes
identity. Dragging a worktop that has openings changes every cutout's world `cx/cz` on every pointer move (and the 09b1 preview
moves with the pointer while picking a position for a sink). The `onLampShadowRefresh` listener (`Lights.tsx:187-195`) does not
check `dragging`, so each move sets `shadow.needsUpdate = true` on every lamp: a six-pass cube-map re-render per frame, exactly the
regression the existing comment forbids. The validation record never measured this (frame time was measured only with static masks).

**Fix.** Do not request the refresh while the host is being dragged or a preview is moving. Read `useEditorStore.getState().dragging`
(and `surfacePick` active) in the effect and skip; the existing Lights effect already refreshes when `dragging` returns to false
and `scene.items` changes. Keep an unconditional refresh only for discrete changes: first arm, delete, undo, cancel (preview ->
null) and current-asset replacement. Alternative: coalesce with a trailing throttle (about 150-250 ms) in `requestLampShadowRefresh`.
Add a test that dragging (store `dragging: true`, moving the host or preview) triggers no listener call and that drag end triggers one.

### F2 — High (confirm) — `PlacedItemMesh.tsx:1297` / `:1098-1109` — touch hit box is filtered with the opening's y band, but the box top is the host bounding-box top

**Failure scenario.** The touch hit box spans `[0, size.height]` of the host. The filter drops a box hit only if
`recessMaskContainsPoint` holds, i.e. the hit's y lies inside `[topY - depth - 0.001, topY + 0.001]`. That equals the box top only
when the opening's support top equals the host bounding-box height. 09a2 derives `topY` from the root's top support
(heightMap/bounds); a worktop with a raised backsplash, upstand or a lower-than-bbox area has bbox top above `topY`. A tap over the
sink then hits the box top at y = bbox top, outside the band, is kept, and (if the guest's own box top is below it) the host box is
the nearest hit and swallows the sink: the C16 requirement "no unfiltered transparent hit box swallowing the sink" fails on touch.
`recessPicking.test.tsx` uses a counter whose box height (0.9) equals `topY` (0.9), so this is never exercised. The e2e touch run
uses a procedural flat slab, with the same blind spot.

**Fix.** Treat the hit box as a stand-in for the host's triangles, not for the band: for the box (and proxy meshes, which are also
boxes), drop a hit when the hit point's XZ is inside any opening rectangle and `y >= yMin` (no upper bound), i.e. a dedicated
predicate `recessMaskContainsXZAbove(cutout, point)` built from the same rectangle math. Add a test with host height 1.05 and
`topY = 0.9` where a vertical ray over the opening is dropped and a hit on the side/rim is kept.

### F3 — Medium — deviation 3 / `recessMaterials.ts:148-168`, `:188-203` — one depth-variant program is compiled and released per host add/remove cycle

**Failure scenario.** The validation record shows program count 3 -> 4 -> 3 over 12 add/remove cycles. The count is "stable per
cycle", but because Three refcounts programs and deletes the GL program when the last user is disposed, every re-add of a host with
openings (adding a worktop, undo/redo of a delete, drag in/out through a model swap) compiles a lights-aware depth program again.
That is a shader compile on the main thread per add, on phones the likely cause of a visible hitch, and contradicts the intent of
the spec gate "no recompilation ... across repeated add/drag/remove" even if the literal count passes. The explanation given
("Three bakes the light counts of the frame in which a material first renders") is also not shown to be the actual mechanism:
Three assigns the same light counts to every material's parameters each frame, so a materially identical depth material should reuse
the first host's program. The root cause is not established.

**Is it acceptable?** Acceptable for this commit as record-only (D7) because correctness and the final count are fine and the hosts
are only worktops/vanities. It should not be called "gate met" without qualification. Please (a) identify the real reason for the
variant (diff the `parameters` of the two depth programs, e.g. `numDirLightShadows`, `shadowMapType`, `toneMapping`/`outputColorSpace`
or the owned material's changed `alphaTest/map/side`), (b) if it is a first-frame light-state artefact, warm the owned depth/distance
materials with `renderer.compile(mesh, camera)` after install or keep one warm instance, and (c) restate the gate in the validation
record as "count stable, one compile per added host" until fixed.

### F4 — Low — `PlacedItemMesh.tsx:748`, `:763` — fallback `next ?? material` would hook and dispose the shared source material

**Failure scenario.** If a material has no `clone` (`material.clone?.()` is `undefined`), `clone()` returns the original cached
GLTF material. `useRecessMasks` would then hook it (leaking one host's masks into every other host using that GLTF) and the unmount
effect would dispose it. All built-in Three materials have `clone`, so this is theoretical today.

**Fix.** Track the set of materials actually cloned in the `useMemo` (return it with `scene`) and dispose/hook only those; treat a
non-cloneable material as `unsupported` so the refusal path applies.

### F5 — Low — `recessMaterials.ts:272-273` — dispose does not restore a pre-existing custom depth/distance material

**Failure scenario.** `ownedShadowMaterial` clones an existing custom depth material and composes; `dispose()` then sets
`customDepthMaterial = undefined`, losing the original. With StrictMode effect replay (dev) or an unmount/remount of the same scene
object, a host with a GLB-defined custom shadow material would reinstall on top of `undefined`. No current GLB has one.

**Fix.** Store the original in `state` (a `Map<Mesh, {depth, distance}>`) at install and restore it in `dispose()`.

### F6 — Low — `PlacedItemMesh.tsx:73` — unsupported-material refusal uses a transient notice

The notice is set once from a layout effect; the 09b1 notice has a timed duration (R4), but the proxy stays until the opening is
removed. On a saved scene loaded in read-only/walkthrough the user sees the notice once, then an unexplained box. Consider
also showing it from persistent state (as the overflow note is) or logging it as a render issue in the issues list.

### F7 — Nit — `recessMaterials.ts:208-232` — `restore` leaves an own `raycast` property

After `restore`, `object.raycast` is an own property equal to the prototype method instead of being deleted. Harmless, and the
gate-off test checks only the never-armed path. Prefer `delete object.raycast` when the original was the prototype function so the
object is byte-identical to untouched.

### F8 — Nit — test gaps

1. No test that disposing the instance's clones leaves the cached GLTF's **textures** undisposed (the Deviation 4 claim). Add a
   texture with a `dispose` spy on the cached material and assert it is not called on unmount.
2. No test of lamp-shadow refresh frequency (F1) or of a host whose bounding box is higher than `topY` (F2).
3. At unit level the GLSL is checked as text and via a CPU re-transcription (`packedMaskContains`); the real GLSL is covered only by
   Playwright in SwiftShader (single-precision float, edge cases not probed at the exact boundary). That is acceptable, but note
   float32 rounding: the discard may disagree with the float64 CPU filter by about 1e-7 m at the exact boundary.
4. The e2e specs and the harness are not covered by `tsc -b` (`tsconfig.app.json` includes only `src`); only ESLint checks them.
   This matches the existing e2e files, so it is not new.

### F9 — Nit — `recessMaterials.ts:110-115` — `USE_BATCHING` is not handled

The world varying handles `USE_INSTANCING` but not `USE_BATCHING` (`batchingMatrix`). Not used by the app today; add a comment or
an `unsupported` check so a batched host cannot silently render an offset hole.

### F10 — Nit — `PlacedItemMesh.tsx:140-163` — per-item store selectors on the drag path

Every `PlacedItemMesh` now runs `selectRecessCutouts`, `selectRecessPreview` and a `dimsOf` lookup on each store update. They are
memoised on `scene.items`/`products` identity, so a drag frame recomputes `recessCutoutsByHost` once per frame for the whole scene
(not per item). Cheap with the gate off; with the gate on and many items, record the per-frame cost in the next baseline.

## Direct answers to the review focus

1. **Shader correctness:** correct; inclusive predicate matches `recessMaskContainsPoint`; discard present in colour, depth and
   distance programs; arrays bounded at 4 with a fixed loop; varying correct for nested transforms and instancing (batching: F9).
2. **Lifecycle:** callbacks captured before clone (C20) in all three places; owned depth/distance disposed; no leaks in the program
   counts at the end of each scenario; deviation 3 is **acceptable as record-only**, but see F3 (compile per add, root cause unproven).
3. **Gate-off:** inert (see above).
4. **Deviation 4:** safe for shared textures and geometry (verified in Three 0.186 source); see F4/F8.1.
5. **Picking (C16):** desktop never drops a hit outside an opening; touch hit box can fail to drop a hit inside the opening when the
   box top is above `topY` (F2).
6. **R8:** implemented and tested for root and guest, touch and desktop, ordinary items unchanged.
7. **Performance:** uniform-only updates are correct (no `needsUpdate`, in-place writes, no per-frame allocation); the lamp shadow
   refresh frequency is a real problem on touch drag (F1).
8. **Harness:** excluded from the production bundle (build output checked).
9. **Tests:** meaningful, with negative controls for colour and all three shadow passes; gaps listed in F8.

## Next steps

Fix F1 and F2 with tests, resolve or record F3, optionally F4-F7, re-run web tests/typecheck/lint, then the isolated Playwright run
for the touch project once more (F1/F2 touch paths), and commit. Nice work on the shared-truth-table approach and the real-WebGL
negative controls.
