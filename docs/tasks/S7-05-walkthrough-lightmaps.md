# S7-05 — Walkthrough with Baked Lightmaps, Day/Night Switching & Render Integration (Işık-5)

Status: done (implemented, independently reviewed, fixed, and verified 2026-12-08)

Source: `~/projects/handoffs/07-bake/HANDOFF.md` (order step 4, Işık-5); ClickUp "Işık-5" https://app.clickup.com/t/z8tj1j71zk (parent https://app.clickup.com/t/z8tj1j71zb).
Prerequisites: S7-02 (`53f43ca0e`), S7-03 (`fc9995ff1`), S7-04 (`779dc3222`) on `feature/s7-bake`.

## 1. Goal & Scope

Make baked day/night lightmaps **visible and usable** in the live 3D editor & walkthrough on both **desktop web** and **mobile** (iOS/Android app embeds `apps/web` inside its WebView, so WebGL `lightMap` textures run smoothly on phones with zero WebGPU cost):
1. Apply the active fresh bake's Day or Night WebP lightmap textures (`dayShell`/`nightShell` and optional `dayItems`/`nightItems`) to live WebGL meshes via `MeshStandardMaterial.lightMap` (`channel = 1`, `flipY = false`, `lightMapIntensity = exposureScale`) with exact receiver key parity, idempotent async GLB binding, and clean restoration when stale or unbaked.
2. Attenuate Işık-1 display-rig ambient/hemisphere/key lighting (and disable redundant key-light shadow casting) while a baked lightmap is actively applied so surfaces are not double-lit, falling back seamlessly to 100% Işık-1 display lighting whenever `activeBake === null` or textures are loading/failed.
3. Provide a **Day / Night toggle pill** in Walkthrough mode (responsive top-center placement on both web and mobile/touch, supporting both editable and `readOnly` viewers) that swaps cached Day and Night lightmap sets instantaneously without invalidating the bake.
4. Integrate with **Render**:
   - Strip `material.lightMap` inside `renderMaterials.ts` (`standardClone`) so full WebGPU path-traced renders and subsequent re-bakes never double-light a scene that currently has a WebGL lightmap applied.
   - When an active fresh bake is present, expose an instant **"Pişirilmiş ışıktan hızlı çekim"** stage in `RenderView` (works even on non-WebGPU / mobile devices, cancels any active path-trace session cleanly, and routes Save/Share/`Ctrl+S` to the snapshot `Blob`).

## 2. Shared Receiver Matching & Runtime Lightmap Applier

### 2.1 Exact-parity receiver collector (`apps/web/src/editor/bake/bakeReceivers.ts`, Architect B1)
Extract `collectBakeReceivers`, `isEmissiveGlowMesh`, and `isTransmissiveMesh` out of `bakeSession.ts` into `bakeReceivers.ts`.
To guarantee **byte-identical ordered keys** between `bakeSession.ts` (which runs on `dayBuilt.scene` from `buildRenderScene`) and `applyBakedLightmaps.ts` (which runs on the live R3F `scene`):
- Replace `Object3D.traverse` with a recursive `visit(obj)` that mirrors `buildRenderScene.ts`'s subtree/mesh pruning:
  - Skip entire subtrees with `renderTagOf(obj) === 'exclude'` (`FixtureHalos`, `SunHandle`, `ItemOutline`, `SelectionRing`, pick/proxy boxes, handles).
  - Skip `obj.userData.ledWash === true`.
  - Skip `!obj.visible && renderTagOf(obj) !== 'keep'` subtrees.
  - Skip `obj.userData.renderPlaceholder === 'loading'`.
  - Skip behind-wall positive-polygon-offset meshes (`polygonOffset && polygonOffsetFactor > 0`).
  - Skip lights, cameras, lines, points, sprites.
- Exclude glass/emissive/shade meshes identically on both scenes: `isEmissiveGlowMesh(mesh)`, `isTransmissiveMesh(mesh)`, `isGlassName(mesh.name)`, `mesh.name === 'Glow'`, `mesh.userData.ledDiffuser === true`, `mesh.userData.renderShade === true`.

### 2.2 Non-destructive idempotent runtime applier (`apps/web/src/editor/bake/applyBakedLightmaps.ts`, Architect B2)
Expose `createBakeBinding(bake, textures, mode)` returning a `BakeBindingHandle`:
- Maintains `bound: Map<Mesh, BoundMeshRecord>` storing `{ originalGeometry, clonedGeometry, materialStates: { mat, prevLightMap, prevIntensity }[] }`.
- **`handle.sync(sceneRoot)` (idempotent)**:
  - Calls `collectBakeReceivers(sceneRoot)` and matches against `bake.manifest.shellCharts` / `itemCharts`.
  - Skips any `mesh` already present in `bound` (never re-clones or leaks geometries!).
  - For each newly matched mesh: clones/un-indexes `mesh.geometry` (`index ? toNonIndexed() : clone()`), ensures normals exist (`if (!geom.getAttribute('normal')) geom.computeVertexNormals()`), computes `generateBoxUv1(posAttr.array, normAttr.array, chart)`, sets `uv1`, and binds `mat.lightMap = tex` + `mat.lightMapIntensity = exposureScale` on each opaque `MeshStandardMaterial`.
- **`handle.setMode(mode)`**: updates `mat.lightMap` and `mat.lightMapIntensity` on all bound materials synchronously (**0 geometry work, 0 network requests**).
- **`handle.restore()`**: restores every `mat.lightMap = prevLightMap`, `mat.lightMapIntensity = prevIntensity`, `mat.needsUpdate = true`, swaps `mesh.geometry = originalGeometry`, disposes every `clonedGeometry`, and clears `bound`.

### 2.3 Texture loader & R3F lifecycle (`apps/web/src/editor/bake/BakeLightmapLayer.tsx`, Architect B2)
Mounted inside `<Canvas>` in `apps/web/src/editor/three/Viewport.tsx`:
- Subscribes to `activeBake = useBakeStore((s) => s.activeBake)` and effective `mode: 'day' | 'night'` (`viewMode ?? (resolveExterior(scene.lighting).mode === 'MOON' ? 'night' : 'day')`).
- Loads `dayShellUrl`, `nightShellUrl` (and optional `dayItemsUrl`, `nightItemsUrl`) via `THREE.TextureLoader` (`crossOrigin = 'anonymous'`, `colorSpace = SRGBColorSpace`, `flipY = false`, `channel = 1`, `generateMipmaps = true`, `minFilter = LinearMipmapLinearFilter`, `magFilter = LinearFilter`), with an `aborted` cancellation guard that disposes late-arriving textures cleanly.
- Once loaded, creates `binding = createBakeBinding(...)`, calls `binding.sync(scene)`, and sets `useBakeStore.getState().setLightmapApplied(true)`.
- **Async GLB binding**: subscribes to `onLampShadowRefresh` (`apps/web/src/editor/three/lampShadows.ts`, coalesced via `requestAnimationFrame`) so whenever a `<PlacedItemMesh>` `<Suspense>` GLB resolves after initial load, `binding.sync(scene)` binds the newly mounted meshes idempotently without re-downloading textures!
- On `mode` change: calls `binding.setMode(mode)` synchronously.
- On `activeBake === null` or unmount: calls `binding.restore()`, disposes all `THREE.Texture` instances, and sets `setLightmapApplied(false)`.

## 3. Display-Rig Attenuation & Effective Exterior Mode (`Lights.tsx` + `Viewport.tsx`, Architect B3)

- Add `lightmapApplied: boolean` (default `false`), `viewMode: 'day' | 'night' | null` (default `null`), `setLightmapApplied`, and `setViewMode` to `useBakeStore` (both cleared on `reset()`).
- Compute `effectiveExteriorMode` honoring `viewMode` when non-null (so `readOnly` Night mode darkens both sky background and attenuated lights):
  - In `Viewport.tsx`: pass overridden `mode` to `sceneBackground(...)`.
  - In `Lights.tsx`: pass overridden `mode` to `DisplayBase` and `KeyLight`.
- When `lightmapApplied === true` in `Lights.tsx`:
  - `DisplayBase`: multiply hemisphere + ambient intensities by `0.08`.
  - `KeyLight`: multiply direct intensity by `0.15` and set `castShadow={false}` (prevents double shadows over baked product shadows and saves mobile shadow-map GPU cost).
- When `lightmapApplied === false`: 100% unchanged Işık-1 display lighting.

## 4. Responsive Walkthrough Day / Night Toggle (`Walkthrough.tsx` + `EditorShell.tsx`, Architect B4)

- Create `WalkthroughDayNightToggle` in `apps/web/src/editor/chrome/Walkthrough.tsx`:
  - Placed as a **top-center floating pill** (`top-3 md:top-8`, centered horizontally) in `EditorShell.tsx` when `walking && !presenting`, completely clear of the bottom walkthrough row (`WalkthroughExit`, `RenderWalkButton`, `CameraMenu`) and `WalkthroughControls` on 360–412 px phone viewports (Pixel 7).
  - Segmented dark pill with Sun ("Gündüz", `data-testid="walkthrough-mode-day"`) and Moon ("Gece", `data-testid="walkthrough-mode-night"`) buttons (`aria-pressed`), wrapper `data-testid="walkthrough-day-night-toggle"`.
  - In `readOnly` mode: calls `useBakeStore.getState().setViewMode(mode)`.
  - In editable mode: calls `useEditorStore.getState().setExteriorLight({ mode: mode === 'night' ? 'MOON' : 'SUN' })` and clears `viewMode` (does NOT invalidate `sceneSignature` per Işık-4).

## 5. Render Integration (`renderMaterials.ts` + `RenderView.tsx`, Architect B5)

1. **Prevent double-lighting in WebGPU path tracer & re-bakes** (`apps/web/src/editor/render/renderMaterials.ts`):
   - Inside `standardClone`, explicitly set `m.lightMap = null; m.lightMapIntensity = 1;` so full path-traced renders, `withGlow`, and subsequent re-bakes never double-light a scene with an active WebGL lightmap.
2. **Instant baked-light snapshot in `RenderView.tsx`**:
   - Add optional `captureSnapshot?: () => Promise<Blob>` (defaulting to `captureImage` from `../share/image`) to `RenderServices`.
   - Add stage `{ kind: 'baked-snapshot'; blob: Blob; url: string }` to `RenderView`:
     - When `activeBake !== null && lightmapApplied`, show `"Pişirilmiş ışıktan hızlı çekim"` (`data-testid="render-from-bake-btn"`) in both unsupported (non-WebGPU/phone) and active/refused stages.
     - Clicking increments `generation.current`, cancels and clears any in-flight `handle.current`, captures the baked WebGL view via `services.captureSnapshot()`, and displays the resulting image with working Save / Share / `Ctrl+S` actions delivering `stage.blob`.
     - Revokes `stage.url` via `URL.revokeObjectURL()` on close, unmount, or restarting a render.

## 6. Verification Plan

1. **Unit tests (`apps/web/src/editor/bake/applyBakedLightmaps.test.ts`)**:
   - **Receiver key parity**: mock live scene containing `renderExclude` helpers, `ledWash`, invisible subtrees, `renderKeep` faded walls, behind-wall positive-polygon-offset meshes, glass-named meshes, and lit fixtures — asserts `collectBakeReceivers(liveScene)` and `collectBakeReceivers(buildRenderScene(liveScene, { bakeMode: true }).scene)` return the exact same ordered `shellMeshes` and `itemMeshes` key lists.
   - **Idempotent binding + async GLB `sync()`**: verifies initial bind, appending a new placed item and calling `sync()` binds only the new mesh without re-cloning existing meshes, `setMode('night')` swaps textures & `lightMapIntensity` in place, and `restore()` restores original geometries/materials and disposes all cloned geometries.
   - **`standardClone` / `buildRenderScene` lightMap strip**: asserts cloned render materials always have `lightMap === null`.
2. **Unit tests (`apps/web/src/editor/render/RenderView.test.tsx` or `bakeSnapshot.test.tsx`)**:
   - WebGPU unsupported + active bake → `"Pişirilmiş ışıktan hızlı çekim"` captures snapshot Blob and enables Save/Share.
   - Active path-trace session → clicking cancels `RenderHandle` and switches to snapshot Blob.
3. **Playwright e2e (`apps/web/e2e/light-walkthrough.spec.ts` + `playwright.light-walkthrough.config.ts`, port `5357`, `--workers=1`, desktop + Pixel 7 phone)**:
   - Opens a pre-baked design (serving valid WebP data for `dayShellUrl` / `nightShellUrl`), enters Walkthrough on both **desktop** and **Pixel 7 phone**.
   - Verifies `walkthrough-day-night-toggle` fits within viewport width without overlapping `WalkthroughExit` or `WalkthroughControls`, switches Day → Night → Day smoothly, verifies `aria-pressed` updates, verifies `bake-stale-banner` NEVER appears, and verifies zero page errors.
4. **Checks**: `web` typecheck, `eslint --max-warnings 0`, Vitest (`--maxWorkers=2`), Playwright (`--workers=1`), all under `NODE_OPTIONS=--max-old-space-size=3072 flock /tmp/renoda-heavy.lock`.

## 7. Decisions for Owner

- **W1 (Mobile walkthrough uses the embedded web viewport)**: `apps/mobile` renders the 3D editor/walkthrough via `apps/web`'s WebView, so applying WebP `lightMap` textures in `Viewport.tsx` automatically delivers smooth baked-light walkthroughs on iPhone/Android.
- **W2 (Display-rig attenuation while baked)**: `DisplayBase` `0.08×`, `KeyLight` `0.15×` with `castShadow={false}` when `lightmapApplied === true`, reverting to `1.0×` + `castShadow={true}` immediately when stale/unbaked.

## 8. Validation (2026-12-08)

### Independent Reviewer Findings & Fixes
An independent `reviewer` subagent reviewed all Işık-5 changes against this spec and identified 4 blocking issues + 2 hardening items, all fixed before commit:
1. **Shared `MeshStandardMaterial` restore safety** (`apps/web/src/editor/bake/applyBakedLightmaps.ts`): tracked original `{ prevLightMap, prevIntensity }` in a `Map<MeshStandardMaterial, SavedMaterialState>` recorded only on first bind so shared materials across multiple walls/meshes never get overwritten with a disposed texture on `restore()`.
2. **Walkthrough Day/Night i18n keys** (`apps/web/src/editor/chrome/Walkthrough.tsx`): switched to existing `editor.exteriorModeSun` (`Gündüz` / `Day`) and `editor.exteriorModeMoon` (`Gece` / `Night`).
3. **Receiver key parity on faded walls, selected materials, glass-named materials, and `ledStrip`** (`apps/web/src/editor/bake/bakeReceivers.ts`): used `restOpacityOf(m.userData)` instead of live faded opacity, ignored `SELECTION_EMISSIVE_HEX` in `isEmissiveGlowMesh`, checked `isGlassName(m.name)` and `m.userData?.renderShade`, and excluded `mesh.userData.ledStrip === true`.
4. **Mobile top-row non-overlap** (`apps/web/src/editor/chrome/Walkthrough.tsx`): moved `WalkthroughDayNightToggle` to `top-16 md:top-8` on phone viewports so it clears the `top-3` Top-Left/Top-Right chrome on Pixel 7.
5. **Partial texture load cleanup & RenderView error display** (`apps/web/src/editor/bake/BakeLightmapLayer.tsx`, `apps/web/src/editor/render/RenderView.tsx`): switched texture loading to `Promise.allSettled` (disposing fulfilled textures if any fails) and rendered `{error}` in the `unsupported` stage on snapshot capture failure.

### Automated Checks (all run with `NODE_OPTIONS=--max-old-space-size=3072 flock /tmp/renoda-heavy.lock`)
- `pnpm --filter @keyif/web typecheck` → PASS
- `pnpm exec eslint --max-warnings 0` on all 13 new/modified Işık-5 files → PASS (0 errors, 0 warnings)
- `pnpm --filter @keyif/web exec vitest run --maxWorkers=2 src/editor/bake/applyBakedLightmaps.test.ts src/editor/bake/bakeSession.test.ts src/editor/bake/bakeInvalidation.test.ts src/editor/render/renderImports.test.ts src/editor/render/buildRenderScene.test.ts` → **65/65 passed** (3 + 6 + 5 + 7 + 44)
- `pnpm --filter @keyif/web exec playwright test -c playwright.light-walkthrough.config.ts --workers=1` → **2/2 passed** (`15.5s`: desktop `7.1s` + Pixel 7 phone `6.3s`; verifies walkthrough Day/Night toggle labels `"Gündüz"`/`"Gece"`, bounding-box non-overlap with `running-total` and `Turdan çık`, zero stale banner, zero page errors)
