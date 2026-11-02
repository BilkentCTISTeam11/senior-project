# CV2-15 — Texture tier: 1024 derivative first, 2048 only on close-up

Status: spec rev 1 (2026-11-02), awaiting architect review. Base: `origin/main` dee0643a. Web only.

## 1. Problem (measured)

Read-only survey of all 8,612 catalogue GLBs (4,306 products × primary + mobile): 0 errors; bytes p50 0.6 MB /
max 5.2 MB; triangles p50 18.7k / max 50k; extensions `EXT_meshopt_compression`, `EXT_texture_webp`,
`KHR_mesh_quantization`. Max texture edge is 1024 for 4,302 files and 2048 for 4,301 (9 have none). A 2048 primary
carries ~16.8 MP of texture (4 maps at 2048²) → ~60–90 MB GPU memory after decode. The stutter the owner sees on first
3D view is WebP decode + GPU upload of the 2048 primary, not file size or triangle budget.

## 2. Current behaviour (verified on dee0643a)

| Surface | File / function | URL used today |
|---|---|---|
| Editor (all product loads go through `fetchProductsBatch`) | `apps/web/src/editor/editor.api.ts` `mapMobileAssetUrls(products, deviceTier())` | touch: `mobileGlbUrl ?? glbUrl`; desktop: `glbUrl` (returns products unchanged) |
| Share page | `apps/web/src/pages/SharePage.tsx:59` same mapper | as editor |
| Editor recess (CV2-09b1) | mapper skips `resolvedRecessDepth > 0` guests; `currentValidatedAsset` never mapped; `PlacedItemMesh.tsx:123` participants read `currentValidatedAsset.glbUrl` | primary always |
| Bundle members | `editor.store.ts:2038` adds `bundleMembers[].product` unmapped | primary even on touch (existing gap) |
| `/embed/product/:slug` | `ProductPreviewPage.tsx` `previewAssetUrl(product, appHost)` | app host / embedded: `mobileGlbUrl \|\| glbUrl`; any other browser (desktop *and* phone browser): `glbUrl` |
| Product page "3D" modal | `ProductPage.tsx:327` → `components/catalog/ModelViewer.tsx` (`Stage environment="city"`, raw cached scene) | `glbUrl` everywhere |
| Mobile app | `apps/mobile/src/product/*` | already prefers `mobileGlbUrl` — no change |

`ProductDetail` (`catalog/catalog.api.ts:101`) lacks `mobileGlbUrl` in its TS type, but `detailBySlug`
(`products.service.ts:491`) already returns it. Admin/vendor `ModelCanvas` (inspection of the uploaded primary) is out
of scope and keeps `glbUrl`.

## 3. Derivative provenance and geometry (evidence)

- Worker uploads: `pipeline.ts` `tryBuildMobileDerivative` → `glb.ts` `buildMobileDerivative(primary, {25_000 tris,
  1024 px})`. Bulk/seed import: `catalog-import/derive-mobile.ts` uses the same builder (`MOBILE_DERIVATION_BUDGET`);
  bulk records ship A's precomputed mobile file (`bulk-stage.ts` refuses a pending one) checked by the same gate.
- The builder does: weld/index (bitwise, lossless), **meshopt simplify when the primary has > 25k triangles**
  (error 0.01 → 0.05 → 1, `lockBorder`, welded fallback), add missing smooth normals, resize every texture to ≤ 1024
  WebP (q80 colour / q90 detail maps), `dedup`+`prune`, meshopt compression.
- Therefore: **textures always differ; geometry differs for every primary above 25k triangles** (the survey's p50 is
  18.7k with max 50k, so a substantial minority). Bounds are gated: `catalog-manifest/gate.ts:120`
  `mobile_bounds_mismatch` requires mobile bounds to match the primary within 5 % (5 mm floor); `derive-mobile.ts`
  also checks the product dims.
- Consequences: placement, collision and stacking keep using product dims and the primary-derived `heightMap`
  (`pipeline.ts:155`) exactly as today. The CV2-09b1 recess exception stays because the cut masks need the primary.
  The product viewers normalise each model to the product's largest dimension (`ProductModel` in the preview), so
  a ≤ 5 % bounds difference cannot cause a size jump at swap.

## 4. Changes

### 4.1 Editor/share: 1024 on every tier (`editor.api.ts`)

- Rename `mapMobileAssetUrls(products, tier)` → `mapEditorAssetUrls(products)`; delete the `tier === 'desktop'`
  early return; keep the body (recess skip rule byte-for-byte). Update callers `fetchProductsBatch` and `SharePage`;
  remove the then-unused `deviceTier` imports there.
- Also map `bundleMembers[].product` with the same per-product rule (recursion one level), closing the bundle gap.
- `currentValidatedAsset` stays untouched (already true). No editor upgrade path: the editor never swaps, so the
  per-clone `useMemo` in `PlacedItemMesh` (`prepareFixturePart`, tints, recess masks) runs once per loaded URL as
  today. `touch` raycast handling is unchanged (desktop still raycasts; mobile meshes have ≤ 25k tris, which helps).
- useGLTF cache key is the URL; primary and mobile keys differ (`mobileGlbObjectKey` contains the content hash), so
  no cross-tier cache confusion. Product page → editor in one SPA session now reuses the cached 1024 model.

### 4.2 Shared product viewer with tiered loading

New `apps/web/src/components/catalog/modelTier.ts` (pure):

```ts
export interface TierUrls { initial: string | null; upgrade: string | null }
export function viewerTierUrls(asset: { glbUrl: string | null; mobileGlbUrl?: string | null } | null,
                               opts: { embedded: boolean }): TierUrls
// initial = mobileGlbUrl || glbUrl || null
// upgrade = !embedded && mobileGlbUrl && glbUrl && glbUrl !== mobileGlbUrl ? glbUrl : null
```

Replaces `previewAssetUrl` (embedded/app-host output stays identical: same initial URL, never an upgrade).

New `apps/web/src/components/catalog/ProductViewerCanvas.tsx`: extract the Canvas body of `ProductPreviewPage`
(lights, `OrbitControls`, `Bounds`, `ContactShadows`, `LoadingBox`, `ProductModel`) into one component
`{ product: {width,depth,height}, urls: TierUrls, autoUpgrade: boolean, onReady, onError }`. Both
`ProductPreviewPage` and `ModelViewer` render it (ModelViewer drops `Stage`; see open question Q1). Structure:

```
<Bounds fit clip observe margin={1.3} maxDuration={0.3}>
  <Suspense fallback={<LoadingBox/>}>  {!swapped && <ProductModel url={initial} fit onReady/>}  </Suspense>
  {wantHigh && <UpgradeBoundary onError={stayLow}><Suspense fallback={null}>
     <group visible={swapped}><ProductModel url={upgrade} fit={false} onLoaded={prewarm}/></group>
  </Suspense></UpgradeBoundary>}
</Bounds>
```

- `ProductModel` gets `fit?: boolean` (default true). The high model never calls `bounds.refresh().fit()`, so the
  camera does not move at swap. Scaling/centering per model as today (product-dims normalisation).
- **Trigger** `useCloseUpUpgrade({ enabled, radius })` (inside Canvas, `useFrame`): `radius` = half the diagonal of
  product dims; `fitDistance = radius / sin(min(vFov, hFov) / 2)`; latch `wantHigh = true` once
  `camera.position.distanceTo(controls.target) < 0.55 × fitDistance`. Latched: never downgrades, no thrash.
  `enabled` = `autoUpgrade && urls.upgrade !== null`. Constant `UPGRADE_DISTANCE_FACTOR = 0.55` exported for tests.
- **Explicit action**: an "HD" toggle button (overlay, top-left in ModelViewer / bottom-right in preview, ≥ 44 px
  target) shown only when `urls.upgrade` is non-null; pressing sets `wantHigh`. Disabled with a spinner label while
  loading; hidden after swap. i18n keys `catalog.modelHd`, `catalog.modelHdLoading` (tr/en).
- **Tier policy**: desktop (`deviceTier() === 'desktop'`) → `autoUpgrade` true + button. Touch browser (not
  embedded) → button only, no auto upgrade. Embedded / app host → `upgrade` is null: no button, no request (same as
  today).
- **No pop, no hitch at swap** (`prewarm` in the high `ProductModel` once mounted): collect the clone's textures;
  upload one per frame via `gl.initTexture(tex)` (three 0.186 API) to spread the cost; then
  `await gl.compileAsync(group, camera)`; then `setSwapped(true)` in the same frame that makes the high group visible
  and unmounts the low model. First view is never blocked: the low model's Suspense is independent of the high one.
- **Failure isolation**: `UpgradeBoundary` catches a high load/parse error → `console.warn`, stay on low, hide the
  button. It must never set the page's `loadError`, post `error` to the host or flip `data-state`.
- **Disposal**: after swap, dispose the low GLTF's geometries, materials and textures and `useGLTF.clear(initial)`.
  On viewer unmount after an upgrade, the same for the 2048 GLTF (`useGLTF.clear(upgrade)`); the 2048 model is used
  nowhere else except editor recess participants, which are never mounted at the same time as these viewers. Without
  an upgrade nothing is disposed (the 1024 model stays cached for the editor).
- `ProductPreviewPage`: keep `ViewerBoundary key={slug:initial}` (not keyed on the upgrade URL, so the swap never
  remounts the Canvas). `data-state` unchanged; add `data-model-tier="low|high"` on the `<main>` for tests.
- `ModelViewer` props become `{ product, urls, alt, onClose }`; `ProductPage` passes
  `viewerTierUrls(p.asset, { embedded: false })`; add `mobileGlbUrl?: string | null` to `ProductDetail.asset`.
  The "3D" badge condition stays `p.asset?.glbUrl`.

No API, DB, migration, worker or asset changes. No new dependencies.

## 5. Tests

Unit (vitest, `apps/web`):
- `editor.api.test.ts`: replace "keeps full URLs on desktop" with "maps ordinary items to the derivative"; keep all
  CV2-09b1 recess cases (guest keeps primary in `asset`/`assetVersions`, `currentValidatedAsset` untouched, gate-off
  sink and root mapped, missing current asset not replaced); add bundle member mapping incl. a recess member.
- Update every importer of the renamed mapper (`grep mapMobileAssetUrls`: `editor.api.ts`, `editor.api.test.ts`,
  `SharePage.tsx`, `three/recessPicking.test.tsx`); `recessTestKit.ts` fixtures need no change.
- New `modelTier.test.ts`: mobile+primary → initial mobile/upgrade primary; embedded → no upgrade; mobile null →
  initial primary/no upgrade; equal URLs → no upgrade; null asset.
- `useCloseUpUpgrade` math as a pure `shouldUpgrade(distance, radius, vFov, aspect)` helper with boundary cases.
- `ProductPreviewPage.test.tsx`: adapt `previewAssetUrl` cases to `viewerTierUrls`; embedded path requests only the
  mobile URL; high-load rejection keeps `data-state="ready"` and posts no host error.

E2E (Playwright, `apps/web/e2e/product3d.spec.ts`, desktop + mobile projects). Ports API 3101 / web 5274, DB
`keyif_catalog_e2e`, Redis DB 6 only (never 3000/5173/8081/3100/5273/8082, never other DBs). The e2e seed has no
`mobileGlbUrl`, so tests `page.route` the product JSON to inject `mobileGlbUrl = glbUrl + '?tier=low'` (distinct cache
key, same file), then:
- first GLB request is the `?tier=low` URL; no primary request before interaction; `data-state=ready`, no console
  errors;
- desktop: wheel-zoom in → exactly one primary request, `data-model-tier=high`, no console errors;
- mobile project: zoom does not request the primary; HD button does;
- primary route aborted → stays `low`, `ready`, no error alert;
- editor: in `place.spec.ts` (desktop), with batch JSON routed the same way, placed items request the `?tier=low` URL.
- Re-run `fixture-glow.spec.ts` and `recessed-render.spec.ts` (isolated harness as documented there) on desktop to
  prove emission and recess are unchanged.

Checks: `pnpm --filter web typecheck lint test`, the e2e specs above.

## 6. Acceptance criteria

1. Desktop editor, share page and bundle members load `mobileGlbUrl` for ordinary items; recess guests
   (`resolvedRecessDepth > 0`) and recess participants (`currentValidatedAsset`) load the primary, as before.
2. Product page modal and `/embed/product` (non-embedded) first load only the 1024 file; the 2048 file is requested
   only after close-up (desktop) or the HD button (any non-embedded tier).
3. Swap: no camera jump, no visible size/position pop, no blank frame; a failed upgrade leaves the low model shown.
4. Embedded/app-host preview and the mobile app behave exactly as today.
5. Low resources disposed after swap; 2048 disposed on viewer close.
6. All listed unit/e2e checks pass with evidence.

## 7. Manual check list (owner)

- Desktop product page: open 3D on a heavy product (e.g. a sofa with 2048 maps). Opens without stutter; zoom in
  close → after a moment the texture sharpens without a jump; HD button does the same from the default view.
- Desktop editor with ~10 different products: open/rotate the design, no first-view stutter; lamps glow and turn off
  as before; a recessed sink still cuts correctly.
- Phone (Safari, renoda web): product 3D opens fast; zoom does not upgrade; HD button sharpens; editor unchanged.
- Phone app (Expo): product 3D unchanged.

## 8. Risks and rollback

- Desktop editor visual detail drops to 1024 maps / ≤ 25k tris for heavy primaries: intended trade (owner option 1).
- Mobile derivative mesh names: `dedup` could merge identical meshes; `hasGlowMesh` depends on a `Glow` mesh name.
  Touch already uses derivatives for fixtures today; desktop `fixture-glow` e2e with derivatives covers it.
- `gl.initTexture` is still synchronous per texture; spreading one per frame bounds it to 4 short frames during an
  interaction the user started.
- Dropping `Stage environment="city"` changes the modal's lighting and removes a remote HDR fetch (Q1).
- Rollback: revert the commit(s); no data/asset state to restore. The editor change alone is one early-return line.

## 9. Open questions for the owner

- Q1: Product page modal lighting: adopt the `/embed` preview look (local lights, no remote HDR; default) or keep the
  current `Stage environment="city"` reflections (harder to swap without a camera refit)?
- Q2: Phone browser: HD button only (default) or also auto-upgrade on close-up?
- Q3: Close-up threshold 0.55 × fit distance (default) — acceptable, or tune after the manual check?
