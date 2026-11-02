# CV2-15 — Texture tier: 1024 derivative first, 2048 only on close-up

Status: spec rev 2 (2026-11-02). Rev 1 architect verdict: APPROVE WITH CHANGES. All requested changes are applied here
(§3 bounds/survey, §4.1 recess-root fix, §4.2 trigger/lifecycle/lighting, §5 tests, §6 split). Base: `origin/main`
dee0643a. Web only, plus one worker unit test. Owner decisions: Q1 = drop `Stage` and use local lights + RoomEnvironment
in the modal; Q2 = on phone browsers the HD button is the only trigger; Q3 = trigger as in §4.2.

## 1. Problem (measured)

Read-only survey of the 8,612 **curated/imported catalogue** GLBs (4,306 products × primary + mobile). It does not
cover vendor uploads, image-to-3D or backfilled assets. Results: 0 errors; bytes p50 0.6 MB / max 5.2 MB; triangles
p50 18.7k / p90 43k / max 50k; `EXT_meshopt_compression`, `EXT_texture_webp`, `KHR_mesh_quantization`. Max texture edge:
1024 for 4,302 files, 2048 for 4,301 (9 files have none). A 2048 primary carries ~16.8 MP of texture → ~60–90 MB of GPU
memory after decode. The first-view stutter has two causes: WebP decode + GPU upload of the 2048 primary, and, in the
product page modal, `Stage environment="city"` (remote HDR download + PMREM prefilter on first open).

## 2. Current behaviour (verified on dee0643a)

| Surface | File / function | URL used today |
|---|---|---|
| Editor (every product load goes through `fetchProductsBatch`) | `editor/editor.api.ts` `mapMobileAssetUrls(products, deviceTier())` | touch: `mobileGlbUrl ?? glbUrl`; desktop: `glbUrl` |
| Share page | `pages/SharePage.tsx:59`, same mapper | as editor |
| Recess (CV2-09b1) | mapper skips `resolvedRecessDepth > 0` guests; never maps `currentValidatedAsset`; `PlacedItemMesh.tsx:123`: participants read `currentValidatedAsset.glbUrl` | primary |
| Bundle members | `editor.store.ts:2038` adds `bundleMembers[].product` unmapped | primary, even on touch (existing gap) |
| `/embed/product/:slug` | `ProductPreviewPage.tsx` `previewAssetUrl` | embedded/app host: `mobileGlbUrl \|\| glbUrl`; any other browser: `glbUrl` |
| Product page "3D" modal | `ProductPage.tsx:327` → `components/catalog/ModelViewer.tsx` (`Stage environment="city"`) | `glbUrl` |
| Mobile app | `apps/mobile/src/product/*` | already prefers `mobileGlbUrl`; no change |

`ProductDetail.asset` (`catalog/catalog.api.ts:101`) lacks `mobileGlbUrl` in its TS type, although `detailBySlug`
(`products.service.ts:491`) already returns it. Admin/vendor `ModelCanvas` inspects the uploaded primary and keeps
`glbUrl`.

## 3. Derivative provenance, geometry and the pre-implementation survey

- Both paths call `glb.ts` `buildMobileDerivative(primary, {maxTriangles: 25_000, maxTexturePx: 1024})`. The builder:
  - welds/indexes losslessly;
  - runs meshopt **simplify when the primary has > 25k triangles** (error 0.01 → 0.05 → **1**, `lockBorder`), with a
    welded fallback;
  - adds missing normals;
  - re-encodes textures to WebP at ≤ 1024 px;
  - runs `dedup`/`prune` and meshopt compression.
- **Bounds are gated only on the manifest/bulk path.** That path is `catalog-manifest/gate.ts:121`
  (`mobile_bounds_mismatch`: 5 %, 5 mm floor) plus the dims check in `catalog-import/derive-mobile.ts`. The worker path
  `pipeline.ts:38` `tryBuildMobileDerivative` (vendor upload, image-to-3D, `mobile-backfill.ts`) has **no** bounds or dims
  check, and its simplify loop can reach `error: 1`.
- The editor's `Model` renders the GLB at native scale (no normalisation to product dims). A derivative whose bounds
  drift would therefore show at a different size from its collision box. Collision and stacking use the
  primary-derived `heightMap` (`pipeline.ts:155`) and product dims, so they do not change.
- How many primaries are > 25k triangles: survey S1 gives the exact count (primary-role rows with
  `triangles > 25_000`). Lower bound from the survey percentiles: p90 over all 8,612 files is 43k. So about 861 files
  are > 43k, and they must all be primaries, because every mobile file is ≤ 25k. That means **at least ~861 of 4,306
  primaries (≥ 20 %)** have simplified (geometry-changed) derivatives.
- Glow nodes: `hasGlowMesh` needs a node named `Glow`. `dedup` merges identical meshes or materials but does not rename
  nodes; §5 adds a test that proves this.

**Step 0 (READ-ONLY survey, run by the orchestrator on live, not by the implementer).** Gates Part A merge. Report
results to the owner.
- S1: count curated primaries with triangles > 25,000 from the existing catalogue survey output.
- S2: every live asset with a `mobileGlbUrl` that did **not** come from the manifest import (vendor upload, image-to-3D,
  backfill). Compare derivative bounds with primary bounds per axis. Outliers: > 5 % **or** > 2 cm on any axis.
- S3: for the > 25k-triangle subset (curated and non-manifest), compute `heightMapOrNull` on the derivative and
  compare it with the stored `heightMap`. Same outlier rule.
- S4: for seeded lighting products (`fixtureType != NONE`), check that the primary has a `Glow` node iff the derivative
  has one.
- Outcome rule: if S2–S4 have no outliers, Part A proceeds. Otherwise the owner chooses one of: list those products to
  keep the primary (a client allowlist is not acceptable; this needs a data fix through the normal import), regenerate
  them, or accept.

**Step 0 results (2026-11-02, run by the orchestrator, read-only on live).**
- S1: 1,774 current live assets have a primary with > 25k triangles (the catalogue survey alone: 1,690 of 4,301
  primaries). Their derivatives are simplified.
- S2: all 4,573 live assets are `TIER1_TEAM`/GLB from the manifest path; 0 assets came from the vendor or worker path.
  The missing bounds check in `pipeline.ts` therefore only concerns future uploads.
- S3 (60 random > 25k pairs): derivative bounds vs primary differ by at most 0.072 cm / 0.062 % (0 outliers).
  `heightMapOrNull(primary)` reproduces the stored `heightMap` exactly. `heightMapOrNull(mobile)` exceeds 2 cm on 32/60
  (p95 > 2 cm on 7/60), because `computeHeightMap` marks every cell a triangle's bbox overlaps and simplified triangles
  are larger; the actual top surface (64 × 64 ray cast) differs by ≤ 0.75 cm at p99 for every asset. Placement uses the
  stored primary `heightMap`, so nothing changes. Evidence: orchestrator scratchpad `s3/results.json`, `s3/measure.mts`.
- S4: 0 `Glow` nodes in primary or mobile in the sample; live has 0 SPOT/LED_STRIP products. The worker unit test
  (§5) covers `Glow` survival in the builder.
- Outcome: no outliers that affect placement or size; Part A proceeds.

## 4. Changes

### 4.1 Part A — editor/share use the 1024 derivative on every tier

- Rename `mapMobileAssetUrls(products, tier)` → `mapEditorAssetUrls(products)` and delete the desktop early return. The
  per-product rule stays byte-for-byte: skip `resolvedRecessDepth > 0`, never map `currentValidatedAsset`. Callers:
  `fetchProductsBatch`, `SharePage`. Tests importing it: `editor.api.test.ts`, `three/recessPicking.test.tsx`.
- Map `bundleMembers[].product` with the same rule, one level deep.
- **Desktop regression to fix (recess roots).** Roots are mapped to the derivative (`recessPicking.test.tsx:218`
  asserts this for touch today). During a surface pick, `useRecessRole` makes the root a participant once
  `preview !== null`. Its URL then flips from derivative to `currentValidatedAsset.glbUrl` and Suspense shows the
  `Proxy` while the 2048 primary loads in the middle of the drag. On touch this already happens today; on desktop it
  is new.
- **Chosen fix: (a) preload and keep the previous model visible.**
  - In `PlacedItemMesh`, render the model with a deferred url (`useDeferredValue(url)`, used only while the deferred
    product id equals the current one). The deferred render suspends on the new URL, so React keeps the committed old
    model on screen until the primary has loaded; the loading `Proxy` never appears for a URL change of the same
    product, only on first mount. A product change (replace, family swap) is not deferred: the model boundary is keyed
    by product id, remounts and shows the `Proxy` as before. The recess masks follow `cutouts` on whichever model is
    shown; for the few frames before the swap they mask the derivative, which is visual only and has no placement
    effect.
  - While a surface pick of a product with `isRecessGuest` true is active, every placed item that is a candidate host
    of that pick (`surfacePick.hostIds`) and whose product has `acceptsRecessed` and a `currentValidatedAsset` calls
    `useGLTF.preload(currentValidatedAsset.glbUrl)`. This starts the download before the preview reaches the root.
  - `refusedUrl` and `onUnsupported` keep comparing against `url` (the target), not `shownUrl`: a refusal reported by
    the still-shown previous model is ignored.
- **Why not (b) "keep the primary for recess-capable roots while the gate is on":**
  - The client has no gate-aware root signal. `acceptsRecessed` is raw category metadata that is populated while the
    gate is off; only the guest's `resolvedRecessDepth` is gated.
  - (b) would therefore either break the tested gate-off "root mapped" case or need a new API field, and this task
    makes no API changes.
  - (a) also removes the same Proxy flash that touch has today.
- The editor has no upgrade path. Any URL change re-runs the per-clone `useMemo` (tints, `prepareFixturePart`, owned
  materials) exactly as today.
- useGLTF's cache key is the URL. Primary and mobile keys differ (`mobileGlbObjectKey` contains the content hash).

### 4.2 Part B — product viewers: 1024 first, 2048 on close-up or HD

- **`components/catalog/modelTier.ts`** (pure). `viewerTierUrls(asset, { embedded })` returns `{ initial, upgrade }`:
  - `initial = mobileGlbUrl || glbUrl || null`;
  - `upgrade = !embedded && mobileGlbUrl && glbUrl && glbUrl !== mobileGlbUrl ? glbUrl : null`.

  It replaces `previewAssetUrl`; the embedded output is unchanged. Also exports
  `upgradeThreshold(fitted, minDistance, k = UPGRADE_K)`, which returns `max(k × fitted, 1.2 × minDistance)`, with
  `UPGRADE_K = 0.6`. Upgrade when `distance < threshold`.
- **`components/catalog/ProductViewerCanvas.tsx`**: the Canvas body extracted from `ProductPreviewPage` (lights,
  OrbitControls, Bounds, ContactShadows, LoadingBox, ProductModel).
  - Props: `{ product, urls, autoUpgrade, environment?: 'room' | 'none' (default 'none'), onReady, onError }`.
  - `/embed` passes `'none'`, so its lighting is byte-identical to today.
  - `ModelViewer` drops `Stage` and passes `'room'`: three's `RoomEnvironment` addon (MIT, in-process) prefiltered
    once by `PMREMGenerator.fromScene`, set as `scene.environment` and disposed on unmount. There is no network fetch.
  - With an environment, metals render correctly. The editor's `editorMaterial.ts` metalness → 0 rule exists only
    because the editor has no env map; it is not applied here.
- **Model swap structure:**

```
<Bounds fit clip observe margin={1.3} maxDuration={0.3} onFit={markRefit}>
  <Suspense fallback={<LoadingBox/>}>{!swapped && <ProductModel url={initial} fit onReady/>}</Suspense>
  {wantHigh && <UpgradeBoundary onError={stayLow}><Suspense fallback={null}>
     <group ref={highGroup} visible={swapped}><ProductModel url={upgrade} fit={false} onLoaded={prewarm}/></group>
  </Suspense></UpgradeBoundary>}
</Bounds>
```

  - `ProductModel` gets `fit?: boolean` (default true); the high model never calls `bounds.refresh().fit()`.
  - Each model is normalised to the product's largest dimension (as today), so geometry or bounds drift between the
    tiers cannot change size or position at the swap.
  - `observe` measuring the hidden high group is harmless: refits only happen on resize.
- **Trigger** (`useCloseUpUpgrade`, `useFrame`):
  - `fitted` is the camera-to-target distance measured after the initial fit settles. On `onFit`, or on first ready,
    reset; then take the first frame that is ≥ 0.35 s after the fit and whose distance changed < 0.1 % since the
    previous frame.
  - Re-measure after each `observe` refit.
  - Latch `wantHigh` when `distance < upgradeThreshold(fitted, controls.minDistance)`; it never downgrades.
  - Enabled only when `autoUpgrade && urls.upgrade`.
- **HD button**: shown when `urls.upgrade` is set and the swap has not happened, ≥ 44 px. Pressing it sets `wantHigh`;
  it shows a loading label until the swap, then hides. i18n `catalog.modelHd` / `catalog.modelHdLoading` (tr/en).
- **Tier policy**:
  - desktop: auto + button;
  - touch browser that is not embedded: button only (owner Q2);
  - embedded / app host: `upgrade` is null, so no button and no 2048 request.
- **Prewarm and swap**: after the high model mounts, upload its textures one per frame with `gl.initTexture`, then
  `await gl.compileAsync(highGroup, camera, scene)` (real scene, so the shader variants match the lights and
  environment). Then `setSwapped(true)`: the high group becomes visible and the low model unmounts in the same commit.
- **Failure isolation**: `UpgradeBoundary` catches a high load or parse error, logs `console.warn`, stays on the low
  model and hides the button. It never sets `loadError`, never posts `error` to the host and never changes
  `data-state`.
- **WebGL context loss**: today `webglcontextlost` → `onError` → error page. If the context is lost while `wantHigh`
  is set (e.g. iOS memory pressure after HD), call `preventDefault()` instead. On `webglcontextrestored`, re-render the
  low tier only and disable the upgrade for the session. Context loss without an upgrade keeps today's error
  behaviour.
- **Lifecycle** (`useUpgradeLifecycle`, refs only):
  - (a) On unmount, if `wantHigh` was ever set (loading, hidden or swapped), dispose the high GLTF's geometries,
    materials and textures and run `useGLTF.clear(upgrade)`. The 2048 model is otherwise only used by editor recess
    participants, which are never mounted at the same time.
  - (b) StrictMode-safe and idempotent: disposal is scheduled with `setTimeout(0)` and cancelled if the component
    remounts. A `disposed` ref guards double disposal.
  - (c) An `alive` ref and a cancelled flag stop the per-frame upload loop and the `compileAsync` continuation on
    unmount, so there is no setState after unmount.
  - (d) The low model is **never** disposed; it stays cached and is shared with the editor.
- `ProductPreviewPage`: `ViewerBoundary key={slug:initial}` (the swap never remounts the Canvas). `data-state` is
  unchanged. `data-model-tier="low|high"` is added on `<main>`, and on the modal root in `ModelViewer`.
- `ModelViewer` props: `{ product, urls, alt, onClose }`. `ProductPage` passes `viewerTierUrls(p.asset, {embedded:false})`.
  Add `mobileGlbUrl?: string | null` to `ProductDetail.asset`. The badge condition stays `p.asset?.glbUrl`.

No API, DB, migration or asset changes. No new dependencies (`RoomEnvironment` ships with `three`, which is MIT).

## 5. Tests

E2E rules: Playwright desktop + mobile projects; API 3101 / web 5274, `keyif_catalog_e2e`, Redis DB 6. Never use
3000/5173/8081/3100/5273/8082 or any other DB. The e2e seed has no `mobileGlbUrl`, so specs `page.route` the product or
batch JSON to inject `mobileGlbUrl = glbUrl + '?tier=low'`. They then route every `?tier=low` request back with
`route.continue({ url: <url without the query> })`, so the file is the same but the cache key is distinct.

Part A:
- `editor.api.test.ts`: rename; "maps ordinary items to the derivative" replaces "keeps full URLs on desktop". Keep
  every CV2-09b1 case (gate-off sink and root mapped; guest primary in `asset`/`assetVersions`;
  `currentValidatedAsset` untouched; no legacy fallback). Add bundle members, including a positive-depth recess member
  that keeps its primary.
- `recessPicking.test.tsx`: drop the tier argument. **New desktop case** (`device.touch = false`):
  - a mapped root starts with the derivative;
  - a surface pick with a recess guest preview over the root calls preload with the primary;
  - while the primary is pending, the root still shows the derivative model (no `Proxy` and no `loading-box` in the
    tree);
  - after the load resolves, the root renders the primary with the cutout.
- `e2e/place.spec.ts` (desktop): placed items request the `?tier=low` URL.
- `apps/worker/src/glb.test.ts`: `buildMobileDerivative` keeps a node named `Glow` (and its mesh) on (1) the plain path
  and (2) the > maxTriangles simplify path (small budget as in the existing test at line 118).

Part B:
- `modelTier.test.ts`:
  - `viewerTierUrls` cases: mobile+primary; embedded; mobile null; equal URLs; null asset.
  - `upgradeThreshold` boundary cases with a fitted distance from each fixture: wide sofa 2.0×0.9×0.8, 2 m LED strip
    2.0×0.02×0.02, 0.5 m cube, and a portrait-aspect canvas (fitted distance larger).
  - For each fixture assert that the threshold is reachable (≥ `minDistance`), that `distance === threshold` does
    not upgrade, and that `threshold − ε` does.
- `ProductViewerCanvas`/lifecycle unit test (mocked `useGLTF` and renderer):
  - unmount while the upgrade is pending → dispose and clear once, no state update after unmount;
  - unmount after the swap → dispose once;
  - under `<StrictMode>` → exactly one dispose;
  - the low model is never cleared;
  - a high-load rejection keeps `data-state="ready"` and posts no host error.
- `ProductPreviewPage.test.tsx`: adapt `previewAssetUrl` cases; embedded requests only the mobile URL.
- `e2e/product3d.spec.ts`:
  - `/embed` non-embedded: the first GLB request is `?tier=low`; no primary request before interaction.
  - Desktop: wheel-zoom in → exactly one primary request and `data-model-tier=high`.
  - Mobile project: zoom requests no primary; the HD button does.
  - Primary aborted → stays `low`/`ready`, no error alert.
  - **Product-page modal** (desktop): open 3D → the first GLB request is low; zoom → exactly one primary request;
    close; no console errors throughout.
- `recessed-render.spec.ts`: re-run on desktop (isolated harness as documented there).

Not claimed: `fixture-glow` e2e does not prove `Glow` survives in the derivatives (its seed has no derivatives). That
is covered by the worker unit test and survey S4.

Checks: `pnpm --filter web typecheck lint test`, `pnpm --filter worker test -- glb`, plus the e2e specs above.

## 6. Delivery split

- **Part A** (one commit): §4.1 mapper + bundle members + recess-root deferred URL/preload + the Part A tests. It may
  ship first, after step 0.
- **Part B** (separate commit[s]): §4.2 viewer tiering, modal lighting and the Part B tests.
- Each part gets its own review round (code + web reviewers).

## 7. Acceptance criteria

1. Desktop editor, share page and bundle members load `mobileGlbUrl` for ordinary items. Recess guests and
   participants load the primary.
2. On desktop, a recess pick over a root never shows the proxy or a blank model mid-drag.
3. The product modal and non-embedded `/embed` first load only the 1024 file. The 2048 file loads only on close-up
   (desktop) or HD. Embedded preview and the mobile app are unchanged.
4. Swap: no camera jump, no size/position pop, no blank frame. A failed upgrade leaves the low model.
5. Disposal and lifecycle as in §4.2 (verified by unit tests). The modal has no remote HDR request.
6. Step 0 report delivered; all listed checks pass with evidence.

## 8. Manual check list (owner)

- Desktop product page: open 3D on a heavy product (e.g. a sofa). It opens without stutter, and metals look metallic.
  Zoom in → the texture sharpens with no jump. The HD button does the same from the default view.
- Desktop editor with ~10 products: no first-view stutter. Lamps glow and switch off. A recessed sink still cuts
  correctly, and dragging a sink over a counter shows no grey box.
- Phone browser: product 3D opens fast; zoom does not upgrade; HD sharpens it; the editor is unchanged.
- Phone app: product 3D is unchanged.

## 9. Risks and rollback

- Desktop editor detail drops to 1024 maps / ≤ 25k triangles for heavy primaries (owner option 1).
- Design thumbnails (`Viewport.tsx:66` `toBlob`) on desktop are now captured from 1024 assets, so they are slightly
  softer. Acceptable; the alternative is out of scope.
- Non-manifest derivatives have no bounds gate (§3). Survey S2/S3 decide before Part A ships.
- `useDeferredValue` keeps the derivative visible, with the cut masks applied, for the duration of the primary
  download; this is visual only.
- `gl.initTexture` is synchronous per texture, so the upload is spread over 4 short frames during an interaction the
  user started.
- Rollback: revert Part B and/or Part A. No data or asset state to restore.
