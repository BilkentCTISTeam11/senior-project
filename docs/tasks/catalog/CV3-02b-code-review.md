# CV3-02b — independent code and web review

Reviewer: independent Code Reviewer sub-agent (Claude), 2026-10-30.
Scope: `git diff 10ed17c..00dcbe4` (a2213df4 cabinet materials, bd2aade3 ConfiguredItemMesh, 00dcbe4e perf overlay),
against `CV3-02-carcass-geometry.md` rev 2.2 §7, §9, §10, §12 and `CV3-02-architect-review.md` F2, F9, F10, F11.

## Verdict: APPROVE WITH CHANGES

The code matches the spec. Textures are shared per key and materials are made per instance (F2). Geometry and
materials have split rebuild keys (F9). Rendering uses the pinned revision with hidden finishes allowed. Handles and
glass cast no shadow (F8/F10), and there is one mesh per slot. The memo fix sits in `PlacedItemMesh`. Disposal is
correct, and isolation of fade and recess masks is tested. I found no blocker. `useRecessMasks` was moved word for
word: a mechanical diff of the old function against the new file shows they are identical.

Two things need attention before the phone gate:
- **Dark finishes render as pure black.** The cause is the editor's light rig, not this diff's geometry (finding 1).
- **No e2e evidence for the recess and fade paths.** The specs that cover them did not run their assertions on either
  commit (finding 2).

There are also cheap draw-call reductions to make first (finding 3).

## Evidence I ran

| Check | Result |
|---|---|
| `pnpm --filter @keyif/web test` (HEAD 00dcbe4) | **115 files passed, 1113 tests passed, 1 skipped**, exit 0 (4.5 s) |
| `eslint` on the 11 touched web files | exit 0 |
| `tsc -p apps/web/tsconfig.app.json --noEmit` | exit 0 |
| `useRecessMasks` old (10ed17c `PlacedItemMesh.tsx`) vs new `useRecessMasks.ts` | identical text |
| Slot meshes for the 25-module perf design (engine, `partsToMeshData`) | **65 meshes** (carcass 25, front 21, handle 18, glass 1), 46 shadow casters, 232 visible parts, 2 784 triangles |
| `vite build` with the shell's NODE_ENV unset (repo-root `.env` read) | **development build**: `jsxDEV`, absolute `/Users/ulasctmac/...` paths, overlay enabled |
| `NODE_ENV=production vite build` | `rendererOverlayEnabled = e => !1`; the test-kit data (`kor-kose-alt`, `perf-room`) is not in the bundle |
| Pixel samples from `desktop-orbit.png` vs a model of three.js hemisphere + ACES (below) | match within 2/255 |

I did not start the dev stack on 3400/5473. The screenshots were enough to find the cause analytically, and I could
not verify which Redis DB and bucket keyif_cv3 uses without guessing. Nothing was started, so nothing needs stopping.
The only files written are scratch files under the session scratchpad (`cv3-02b-build/`, `cv3-02b-review/`).

## Findings

### 1. MAJOR: anthracite fronts and steel handles render near-black (light rig + ACES), and the handle metalness makes it worse

`apps/web/src/editor/materials.ts:590` (anthracite), `:592` (walnut), `:597-600` (handle metals);
`apps/web/src/editor/three/Viewport.tsx:236` (Canvas with R3F's default `ACESFilmicToneMapping`);
`apps/web/src/editor/three/Lights.tsx:54` (hemisphere fill).

**Cause.** The room's walls shadow the sun, so the interior gets only the sun patch on the floor. The perf room has no
lamps, so every cabinet face is lit only by the hemisphere light (`0.9 × AMBIENT_FILL`, `#fff6e6` / `#b8a892`).
That gives vertical faces about 0.21 × albedo, and ACES's toe then crushes it. A model of three's
hemisphere → `BRDF_Lambert` → ACES (with its input/output matrices, exposure 1) predicts the screenshot exactly:

| Surface | Predicted | Observed (`desktop-orbit.png`) |
|---|---|---|
| white carcass / white wall | `#837b6e` | `#81796b`, `#817869` |
| `front.anthracite-matt` `#3b3d40` | `#070706` | `#070605` (500,500), (700,420) |
| `handle.bar-steel`, metalness 0.5 | `#292622` | `#282520` (610,266) |
| `handle.bar-steel`, metalness 0 | `#4a453e` | — |
| `front.walnut` | `#1e0c04` | — |
| `handle.bar-black` | `#000000` | — |

What it is not:
- **Normals or winding.** `facingQuad` (`packages/scene-engine/src/extrude.ts:255-274`) winds every triangle to the
  declared normal, and `mesh.test.ts` asserts it.
- **UVs.** Flat keys have no map.
- **Colour-space errors.** The hex goes through `Color.set`, which converts sRGB to linear.

The "metals ≤ 0.5" rule keeps the colour from going pure black, but it still halves the diffuse with nothing to
reflect. So the test at `apps/web/src/editor/materials.test.ts:213` ("never render black") gives false comfort:
steel renders `#28`.

**Fix.**
- **(a) In 02b.** Set the handle metals to `metalness: 0` (or ≤ 0.15) and roughness ~0.4, which gives `#4a453e`.
  This is the same choice `editorMetalness` makes for GLBs. Change the test to assert the rendered intent, not ≤ 0.5.
- **(b) Owner/architect decision, outside 02b.** The palette alone cannot fix anthracite: a lifted `#5b5e62` still
  maps to `#171613`, and exposure 2 maps anthracite to `#131210`. The real levers are global:
  - ambient level (`AMBIENT_FILL`), or a fill light;
  - tone mapping (`NoToneMapping` gives `#181716`; Neutral and AgX also have dark toes);
  - a room lamp in the scene.

  Raise this with the owner as an editor-wide look change. In the meantime, add one ceiling lamp to the perf design
  (finding 3c) so the gate is judged under realistic lighting.

### 2. MAJOR: the "41 e2e failures are pre-existing" claim is only shown for 3 of the 7 failing specs; no recess or fade e2e ran

Logs: `scratchpad/cv3-02b/web-e2e.log` (HEAD, 88 tests, 41 failed) and `web-e2e-base.log` (base, **24 tests**,
14 failed). I mapped every failure to its first error:

- **The 3 specs that ran on both commits** (`editor-visible-bugs`, `editor`, `walkthrough`) fail the same way on
  both. The only difference is flakiness: desktop FLOOR-grab fails on HEAD but passes on base, and desktop dollhouse
  is the reverse. Both are the `runtime()` "ready" poll.
- **14 failures** are `Run only with the reviewed isolated runner` (`recessed-render`, `surface-placement`). This
  guard is environmental, but those tests never ran.
- **15 failures** are `Failed to resolve module specifier 'undefined'` (all of `placement-and-view`, including the
  54-E fade test, plus some `editor-visible-bugs`). The helper finds module URLs with
  `performance.getEntriesByType('resource')`, and Chromium's resource-timing buffer defaults to 250 entries. A Vite
  dev page loads more modules than that, so late modules are missing. This is a likely, unconfirmed root cause.
  It existed before this diff, but the diff adds about 8 dev modules, which can only make it worse.
- **2 failures** are `parametric model generated (is the worker running?)` (`mount-switch`): no worker was running.

So none of the failures can be attributed to this diff. But the specs that exercise what this diff touches never
executed their assertions on either commit:
- the moved `useRecessMasks` and the GLB recess hosts (`recessed-render`);
- `PlacedItemMesh` routing (`surface-placement`);
- item fade 54-E (`placement-and-view:88`).

**Fix before merge:**
1. Run `recessed-render`, `recessed-placement`, `surface-placement` and `placement-and-view` with the reviewed
   isolated runner (`CV2_09B2_STACK_REVIEWED=1`, fixtures, worker), on HEAD and on 10ed17c.
2. For the specifier errors, add `page.addInitScript(() => performance.setResourceTimingBufferSize(10000))` to the
   e2e helpers, or resolve the modules another way. This can be a separate test-infra task.

### 3. MAJOR (gate risk): cheapest draw-call reductions before the phone gate

`apps/web/src/editor/three/ConfiguredItemMesh.tsx:133`; `apps/web/src/editor/three/Lights.tsx:101-116`;
`apps/api/prisma/dev/perf-kitchen.ts`.

**Is anything drawn more than needed?** Within the diff, no:
- One mesh per slot (65 meshes for 232 parts), never one per part.
- Handles and glass cast no shadow.
- Outline, ring and measurement meshes exist only while selected or hovered. The smoke test asserts that an idle
  module has exactly its slot meshes.
- No duplicate outline meshes.

The overlay's 234–316 is these 65 meshes plus the room shell (including the door and the shadow-only occluders),
plus the sun shadow pass every frame (46 module casters plus shell casters).

In order of cost:
- **a. Sun shadow map: render on demand, not every frame.** This is the biggest cheap win. The directional shadow
  camera is fixed to the room (`exteriorLight(room, …)`), so the map does not depend on the view. Re-rendering it
  every frame while orbiting adds roughly 50–60 % on top of the main pass.
  - Set `shadow.autoUpdate = false` and set `needsUpdate` on `scene.items`, `scene.lighting` or room changes, and
    when an item's fade crosses the `group.visible` threshold (`shellFade.ts`, alpha 0.02). Reuse
    `onLampShadowRefresh`.
  - This lives in `Lights.tsx`, outside the diff: do it as a small 02b-perf follow-up before the gate.
  - Measure it first: in a dev page with `?perf=1`, get the R3F root the way `editor-visible-bugs.spec.ts` does and
    set `gl.shadowMap.autoUpdate = false`, then read the overlay.
- **b. Fronts: `castShadow = false`.** Front panels sit almost entirely inside the carcass silhouette as the sun and
  the ceiling lamps see it. This drops 21 of 46 module casters per shadow pass, and 6× that for each point-lamp cube
  refresh. Visually negligible. One line in `moduleGroup`.
- **c. Perf design realism.** The design has no lamps, so the gate measures only the sun and the hemisphere.
  - Add one ceiling lamp. It also fixes the "black kitchen" judgement in finding 1.
  - On touch, lamp cube shadows refresh only on demand, so the phone cost is small.
  - On desktop, an interior shadow lamp re-renders 6 cube faces per frame (`shadow-autoUpdate={!touch && …}`). Record
    the desktop number too.
- **d. Handles.** These are 18 draws of tiny meshes. The fallback stays CV3-00 §8 (merge static modules per run, per
  slot and finish), which also removes per-module handle draws. Not needed before measuring a–c.

### 4. MINOR: glass loses `depthWrite: false` after any item fade

`apps/web/src/editor/three/shellFade.ts:53-59` (existing code, newly reachable through
`apps/web/src/editor/three/cabinetMaterials.ts:607`).

`applyItemFade` saves the original opacity and transparency but not `depthWrite`, and sets
`depthWrite = alpha > 0.5`. The wall unit with glass hangs on wall 0, so after its wall fades once (or at any alpha
above 0.5) the glass writes depth for the rest of the session. The impact is small with back-to-front sorting, but it
breaks the "see-through" contract.

**Fix:** save `userData.itemDepthWrite` next to `itemOpacity`. Use `depthWrite = alpha >= 1 ? itemDepthWrite :
itemDepthWrite && alpha > 0.5`. Extend the fade test to fade to 0.2 and back to 1, then assert that the glass is at
opacity 0.3 with `depthWrite` false and the fronts are at opacity 1 with `depthWrite` true.

### 5. MINOR: the material rebuild key leaves out the line option data the looks read

`apps/web/src/editor/three/ConfiguredItemMesh.tsx:93, :174`.

`finishKey` holds only the finish ids. `looks` also depend on `entry.lineOptions` (`materialKey`, `colourHex`). If the
catalogue is reloaded with a changed entry for the same id (for example a `colourHex` on an unknown key, which takes
the fallback path), the module keeps its old materials until a finish changes.

**Fix:** key on the resolved looks, e.g. `finishKey: JSON.stringify(looks)` (four tiny objects), or add
`entry.lineOptions` identity. The rule "a colour change never rebuilds geometry" still holds.

### 6. MINOR: the dev-only gate relies on `import.meta.env.DEV`, which a local `vite build` turns on

`apps/web/src/editor/three/RendererInfoProbe.tsx:27-28`; `apps/web/src/embed/PerfMeter.tsx:72`; repo-root
`.env:7` (`NODE_ENV=development`); `apps/web/vite.config.ts` (`envDir: '../..'`).

Vite 8 copies a `.env` `NODE_ENV=development` into `process.env.NODE_ENV`, which makes `DEV` true even for
`vite build`. I verified that a local build without `NODE_ENV` in the shell is a full dev build (jsxDEV, absolute
local paths, overlay on).

Production is safe: `.dockerignore` excludes `**/.env`, and `infra/docker/web.Dockerfile:16` runs `vite build` with
NODE_ENV unset, which makes it a production build. `NODE_ENV=production` confirms `rendererOverlayEnabled = () => false`.
The probe component and the `perf-renderer` span stay in the production bundle as inert code (a few hundred bytes).

**Fix (optional):** gate on `import.meta.env.DEV && import.meta.env.MODE === 'development'`. `MODE` is
`'production'` for every `vite build`. Note the caveat in the runbook: never ship a locally built `dist`.

### 7. MINOR: the "ghosted" wall units are the 54-E fade plus white-on-white, not a material bug

`apps/api/prisma/dev/perf-kitchen.ts:103`; `apps/web/src/editor/three/shellFade.ts`.

`createCabinetMaterial` makes only glass transparent, and all other slots keep `depthWrite` true, so this is not a new
transparency bug. In both orbit shots wall 1 is faded (we see the backs of the tall units):
- The right corner wall unit (perf-24, `kose-ust` hung on **wall 1**) fades with that wall, as 54-E specifies. At
  alpha ≤ 0.5 its slots stop writing depth, so its shelves show through (mobile-orbit (800–920, 470–730),
  desktop-orbit (870–1020, 210–330)).
- The other wall units are white matt fronts in front of a white wall, with the same normal and lighting. They render
  the same pixel (`#807768` vs `#817869`), and with no AO the door gaps disappear.

**Fix:**
- For the seed, hang the right corner on wall 0 with mirrored legs, or accept and note it in the gate record.
- Contrast will improve with finding 1(b) or a lamp (3c).
- A contact/AO cue is outside 02b.

### 8. MINOR: test gaps against §12 and F11

`apps/web/src/editor/three/ConfiguredItemMesh.test.tsx`, `cabinetMaterials.test.ts`, `materials.test.ts`.

The tests are strong. They use a real R3F tree on the 25-module fixture and cover:
- rebuild keys, with the material and geometry identity checked separately;
- dispose events on change and unmount, with no cross-module disposal;
- fade isolation and recess isolation between modules sharing finishes;
- re-hooking after a finish change;
- the memo hit (measured by render counts);
- the configured size on the ring and the outline;
- the five fallback cases.

Gaps:
- Fade only goes to 0.2. Fading back to 1 is not tested, so the bug in finding 4 is not caught.
- No "10 consecutive config changes" disposal loop (§12 asks for `renderer.info.memory` back to baseline; dispose
  events are an acceptable stand-in, but test one sequence).
- No explicit DRAFT-line case. It is covered indirectly, because `lineCarcassKnown` is false for DRAFT
  (`templateCatalog.ts:102`). Add one line.
- The wood-grain path is never exercised inside the R3F tree: `getContext` is mocked to null, so wood draws as a flat
  colour. Acceptable, because `cabinetMaterials.test.ts` covers the grain.
- The metalness test asserts the wrong property (finding 1).
- No touch-tier picking test for configured modules. They stay raycastable on touch, unlike GLB clones. That is fine
  at about 40 triangles per mesh, but say so in a comment.

### 9. NIT: dev-only lifetime details

- `cabinetMaterials.ts:12, :57`: the `grains` cache stores `null` permanently when `getContext` fails once, and it
  survives HMR (old textures leak until reload). This is dev-only. Consider not caching `null`, and adding
  `import.meta.hot?.dispose(() => grains.forEach((t) => t?.dispose()))`.
- `ConfiguredItemMesh.tsx:172-177`: under StrictMode (`main.tsx:19`; R3F 9 inherits it), React double-invokes the
  `useMemo` factories, creating a set that is never disposed (JS only, never uploaded). It also runs the dispose
  effects once on objects still in use, which three re-uploads on the next frame. This works, matches `Model`, and is
  dev-only.

## Points checked and found correct

- **Disposal.**
  - Geometries are disposed on a `geometryKey` change and on unmount.
  - Materials are disposed on a `finishKey` change and on unmount.
  - Shared grain textures are never disposed. R3F 9 never auto-disposes `<primitive>` (`events-*.js`: "Never dispose
    of primitives").
  - Switching between a module and the proxy disposes correctly.
- **Fade and recess isolation.** Rebuilding the whole group on a finish change is the right call. It gives a new
  target, so `useRecessMasks` creates a new state and hooks the new per-instance materials (the module-level
  `WeakSet` never sees them twice). The old install is disposed through the layout-effect cleanup. Fade is
  re-applied in the next `useFrame` before the render, so there is no full-opacity flash. The cost is only JS
  objects: programs are shared and no extra draws are added.
- **Memo.**
  - `effectiveProduct` is memoised on `[config, listed.product]`. It returns the store object for items without a
    config and is idempotent for `SurfacePicker`'s already-effective product.
  - The `Viewport` loop now passes store identities, so `memo(PlacedItemMesh)` hits. The test proves this.
  - No stale closures: `configuredModulePlan` is memoised on `[entry, productId, config]`, and `geometryKey` covers
    every `CarcassInput` field (checked against `carcass/parts.ts:135-149`).
  - `fixtureProps` reads only `fixtureType` and `categorySlug`, so the raw product is correct there.
- **Non-configured items.**
  - `modelUrlOf` is unchanged, and the GLB, tint, proxy and refused paths are untouched.
  - `useRecessMasks` is byte-identical.
  - `toGeometry` moved word for word, and `RoomShell` still uses `BufferAttribute` elsewhere.
- **Outline, selection, hover, drag and shadows.** They live on the Draggable group at the effective size; carcass
  and front cast shadows, handles and glass do not; glass receives none.
- **Fallbacks.** No template, missing revision, `lineCarcassKnown` false (which includes DRAFT), a `resolveConfig`
  rejection and layout issues all draw the proxy at the configured size.
- **Z-fighting and missing faces.** None seen in the six screenshots. The perf layout has no overlapping modules (I
  checked the footprints). Optional hardening: an engine test that no two visible parts of one module overlap in
  volume.
- **The overlay.** It reads `renderer.info` in `useFrame` (the previous frame, shadow passes included) and clears on
  unmount. It is mounted only inside the Canvas when `rendererOverlayEnabled`.

## Requested follow-ups (summary)

1. Handle metals to metalness ~0 (02b). Take the global interior light and tone-mapping question to the owner (F1).
2. Run the isolated e2e runner for recess, surface and placement on HEAD and base. Fix the resource-timing buffer in
   the e2e helpers (F2).
3. Before the phone gate: sun shadow on demand, fronts not casting, one ceiling lamp in the perf design (F3).
4. Save and restore `depthWrite` in item fade, and add the round-trip test (F4).
5. Material key from the resolved looks (F5). `MODE` guard for the overlay (F6). Fix the seed corner unit's wall, or
   note it (F7). Fill the test gaps (F8).
