# S7-03 — Client WebGPU lightmap bake (Işık-3)

Status: done (implemented, independently reviewed, fixed, and verified 2026-12-08)

Source: `~/projects/handoffs/07-bake/HANDOFF.md` (order step 2, Işık-3); ClickUp "Işık-3" https://app.clickup.com/t/z8tj1j71zh (parent https://app.clickup.com/t/z8tj1j71zb).
Prerequisites: S1 display lighting (Işık-1, `origin/main` `d9d484ed6`) and S7-02 light profile catalogue (Işık-2, `feature/s7-bake` `53f43ca0e`).

## 1. Today (verified 2026-12-08)

- **WebGPU path tracer (`apps/web/src/editor/render/`)**:
  - `gpuCapability.ts` already implements `isPhoneLike()` + `checkRenderCapability()` (checking phone-like pointer/screen, `embedded` WebView, `navigator.gpu`, `requestAdapter`, and `REQUIRED_LIMITS`: `maxStorageBuffersPerShaderStage >= 10`, `maxStorageBufferBindingSize >= 128 MB`) and `requestRenderDevice()` (no three.js imports in the entry chunk).
  - `renderTracer.ts` is the sole lazy chunk allowed by `renderImports.test.ts` to import `three/webgpu`, `three/tsl`, `three-gpu-pathtracer/webgpu` (`0.0.27`), `oidn-webgpu` (`rt_hdr_alb_nrm.tza`, Apache-2.0), and `three-mesh-bvh/webgpu`.
  - `three-gpu-pathtracer@0.0.27`:
    - `LightsInfoNode.js:244-255` natively supports 2D `(180 × 360)` IES textures on `SpotLight.iesMap` (`tilt` spans full `[0, 180°]` sphere, `twist` wraps `[0, 359°]`). `RectAreaLight` has no `iesMap` support.
    - `LightsInfoUniformStruct.js:133-155` computes `SpotLight` `(u, v)` via `lookAt(eye, target, (0, 1, 0))` (ignoring `SpotLight.quaternion`), so straight-down ceiling fixtures use a fixed world-aligned `(u, v)`.
    - `OIDNDenoiser.js:174` exposes `denoiser.denoise(target, albedoTex, normalTex)` directly (whereas `update()` re-renders the 3D scene via `renderer.render(scene, camera)`).
    - `ArrayCameraShim.js` shows the `camera.getCameraRayFn()` extension point for custom per-texel primary ray generation in `WebGPUPathTracer`.
  - `buildRenderScene.ts` clones the live R3F scene into a clean three.js `Scene`, strips editor-only helpers, lifts coplanar design zones, and mounts `renderLightRig.ts` lights. Currently refuses non-perspective / `TOP_3D` / `DOLLHOUSE` / `TOP_DOWN` camera modes.
- **Live scene geometry**:
  - Static room surfaces (`RoomShell.tsx`: floor, ceiling, walls, built-in zones/structures) are procedural planar meshes with `uv` (material tiling) and no `uv1` lightmap channel.
  - Placed items (`PlacedItemMesh.tsx`) are external GLBs plus procedural configurable modules; most lack a non-overlapping `uv1` lightmap channel.
  - Three.js `0.186.1` `MeshStandardMaterial.lightMap` reads `uv1` when `lightMap.channel = 1`.
- **Backend (`apps/api`)**:
  - `Design` has a single row with monotonic `version` and `scene` JSON; `DesignsController` uses `@CustomerOnly()`.
  - `PlanDefinition` (`apps/api/src/bootstrap/plans.ts`, `mode: 'create-only'` in prod) defines `user_free` (`Ücretsiz`) and `user_premium_monthly`/`annual` (`Premium`).
  - `ensure-bucket.ts` configures public read policies for `products/*`, `proxy-meshes/*`, `light-profiles/*`, `gen/*`.

## 2. Decisions for the owner

- **B1. Bake engine architecture (reusing `WebGPUPathTracer` + `OIDNDenoiser` inside `renderTracer.ts`).**
  - *Recommendation*: Extend the existing lazy `apps/web/src/editor/render/renderTracer.ts` with `openBakeTracer` + `BakeAtlasCamera` (keeping `renderImports.test.ts` untouched — zero new WebGPU chunks).
    - Before tracing, `atlasRasterizer.ts` rasterizes the UV2 atlas into three `DataTexture`s (`NearestFilter`, integer texel lookup `floor(uv * resolution)`, `flipY = false` matching WebGPU top-down coordinates):
      - `posTex` (`RGBA32F`): `(worldX, worldY, worldZ, valid)`
      - `normTex` (`RGBA32F`): `(worldNx, worldNy, worldNz, 1)` for `BakeAtlasCamera` ray origin `worldPos + 0.003 * worldNormal`, direction `-worldNormal`
      - `oidnNormalTex` (`RGBA8` / `RGBA16F`): `worldNormal * 0.5 + 0.5` in `[0, 1]` for OIDN
      - `oidnAlbedoTex` (`RGBA8` / `RGBA16F`): receiver linear albedo in `[0, 1]` for OIDN and irradiance recovery
    - In the cloned bake scene (`buildRenderScene` with `bakeMode: true`, skipping camera-mode/perspective refusals):
      - Opaque matte receivers have `roughness = 1, metalness = 0` (preventing view-dependent specular highlights from baking into the lightmap) and any `material.map` is flattened to its **mean linear colour** (preserving accurate indirect bounce while preventing UV0 texture patterns from leaking into the UV2 lightmap and shrinking the BVH texture atlas). Glass stays transmissive.
      - Lit fixture `Glow` / emissive diffuser meshes (`GLOW_NITS = 2000`) are **excluded** from the items lightmap atlas (they still emit/occlude in the BVH, but are never lightmap receivers and never skew `p995` exposure).
    - Denoising calls `denoiser.denoise(target, oidnAlbedoTex, oidnNormalTex)` **directly** (bypassing `OIDNDenoiser.update()`, which would re-render the 3D scene).
    - **Irradiance recovery**: A Lambertian receiver reflects `L_o = (ρ / π) * E`, so pure physical diffuse irradiance is recovered as **`E = π * L_denoised / max(ρ, 0.08)`** (matching Three.js `MeshStandardMaterial.lightMap`, which divides by `π` in its diffuse BRDF).
  - *Alternative*: Standalone custom WGSL raytracer (rejected: duplicates BVH, materials, glass, daylight, IES, and OIDN already shipped in `three-gpu-pathtracer`).

- **B2. Full 2D IES photometric evaluation + yaw rotation + physical candela calibration.**
  - *Recommendation*: Wire `SpotLight.iesMap` in `renderLightRig.ts` for both **Bake (Işık-3)** and **RenderView**:
    - Pure TypeScript 2D LM-63 parser (`iesTexture.ts`) outputs `180×1` `FloatType` `RedFormat` `DataTexture` for symmetric profiles (`nHorizontal === 1`) and `180×360` for asymmetric profiles (`wallwasher`, `linear-troffer`, `cove-strip`, asymmetric manufacturer IES), normalized to peak `1.0`, along with `peakCandela` and numerically integrated `iesLumens = ∫∫ I(θ, φ) sin(θ) dθ dφ`.
    - **Asymmetric yaw rotation**: Because `three-gpu-pathtracer`'s `LightsInfoUniformStruct` uses `lookAt(eye, target, (0,1,0))` (fixed world `(u, v)` on straight-down fixtures), `iesTexture.ts` shifts the 360 azimuth rows by the fixture's yaw offset relative to `lookAt`'s `(u, v)` basis (cached by `(iesUrl, yawDeg)` quantized to 1°), so rotating a `linear-troffer`, `cove-strip`, or `wallwasher` rotates its 2D IES pattern accurately.
    - **Intensity calibration**: `SpotLight.intensity = peakCandela * (light.lumens / iesLumens)` so user brightness multipliers, product lumen overrides, and IES total flux stay physically calibrated.
    - **Light types**: Fixtures with an active IES profile (built-in `profileId` or `customIesUrl`) mount as IES-mapped `SpotLight`s (full `0..180°` tilt covers downward spots, omnidirectional chandeliers/globes, up/down sconces, floor uplights, and asymmetric wall-washers/linears/coves). Unprofiled `PANEL`/`LINEAR`/`LED_STRIP` keep their `RectAreaLight` geometry (`RectAreaLight` has no `iesMap` in `three-gpu-pathtracer`).
  - *Alternative*: Three.js `IESLoader` 1D output only (rejected: drops azimuthal shaping for the 3 asymmetric profiles).

- **B3. Shared deterministic client-side UV2 generation (`@keyif/scene-engine`).**
  - *Recommendation*: Place the pure, DOM-free UV2 chart & shelf-packing module (`lightmapAtlas.ts`) in **`@keyif/scene-engine`** so both `apps/web` (Işık-3 baker + Işık-5 web walkthrough) and `apps/mobile` (Işık-5 iPhone walkthrough) compute the **exact same UV2 coordinates** without re-uploading GLBs:
    - **Atlas 1 — Static room shell** (walls, floor, ceiling, built-in zones/slabs/structures): planar world-metre projection, target `24–32 px/m`, capped at plan `bakeMaxResolution` (`1024` free / `2048` premium), 2 px chart gutters + 4 px dilation, keyed deterministically by shell mesh key (`floor`, `ceiling`, `wall:0..N`, `zone:<id>`, `structure:<id>`).
    - **Atlas 2 — Placed items** (non-emissive furniture & fixture meshes): box-projected chart UV2 (reusing an existing non-overlapping `uv1` if present), target `8–12 px/m`, capped at `Math.min(1024, bakeMaxResolution / 2)` (`512` free / `1024` premium), keyed deterministically by `(item.id, meshIndex)` stored in `manifest`.
  - *Alternative*: Worker GLB UV2 conversion (rejected for v1: would require re-converting ~7,500 existing R2 GLBs and still wouldn't cover procedural room shells or configurable modules).

- **B4. Two bake sets (Day + Night) and HDR sRGB WebP encoding.**
  - *Recommendation*: One "Işığı pişir" run bakes **both** sets sequentially in one WebGPU session (single BVH build!):
    1. **Day (`day`)**: `exterior.mode = 'SUN'` (sun/sky daylight emitters through glazed openings) + currently switched-on fixtures.
    2. **Night (`night`)**: `exterior.mode = 'MOON'` (no sun/sky daylight) + currently switched-on fixtures with their IES profiles. If no fixtures are switched on at night, produce a valid zero-irradiance black night lightmap (`exposureScale = 1`, no NaN/0-division) and show a non-blocking note in the UI.
    - **Encoding**: Compute `exposureScale = clamp(p995Irradiance, 1, 16)` (ignoring empty/gutter texels), encode `clamp(E / exposureScale, 0, 1)` to sRGB WebP (`canvas.toBlob('image/webp', 0.92)`), store `exposureScale` in `manifest`. In Işık-5, Three.js applies `material.lightMap = tex` (`SRGBColorSpace`, `channel = 1`) and `material.lightMapIntensity = exposureScale` — zero custom shader, works natively on desktop and iPhone WebGL.

- **B5. No credits; plan-bounded storage (`END_USER` plans, `@CustomerOnly()`).**
  - *Recommendation*: Zero credit deduction. Bound R2/S3 storage on `PlanDefinition`:
    | Plan (`END_USER`) | `bakeMaxResolution` (shell / items) | `bakeMaxPerDesign` | Est. max storage / design |
    | --- | --- | --- | --- |
    | `user_free` | `1024` (`1024` shell / `512` items) | `2` | ~1.2 MB |
    | `user_premium_monthly`, `user_premium_annual` | `2048` (`2048` shell / `1024` items) | `5` | ~9 MB |
  - Migration explicitly runs `UPDATE plan_definitions SET bake_max_resolution = 2048, bake_max_per_design = 5 WHERE code IN ('user_premium_monthly', 'user_premium_annual')` so existing production rows are upgraded (`plans.ts` runs `create-only` in prod).
  - `DesignBakesController` uses `@CustomerOnly()` (matching `DesignsController`).

- **B6. Device gating via `checkRenderCapability()`.**
  - *Recommendation*: Gate "Işığı pişir" using `checkRenderCapability()` from `apps/web/src/editor/render/gpuCapability.ts` (which already handles `isPhoneLike()`, `embedded` mobile WebView, `navigator.gpu`, `requestAdapter`, and `REQUIRED_LIMITS` without falsely blocking touch laptops):
    - Phone / embedded mobile WebView: shows `"Işık pişirme bilgisayarda yapılır — bilgisayarda pişirdiğiniz ışıklar telefonda otomatik görünür."`
    - Desktop without WebGPU / below limits: disabled with a short WebGPU requirement note.
    - Desktop with WebGPU: enabled; opens non-blocking `BakeProgressHud` (phase, % progress, elapsed time, working **İptal** button).

## 3. Data model & migration (`apps/api`)

New migration `apps/api/prisma/migrations/<ts>_design_bakes/migration.sql` + Prisma models:

1. **`PlanDefinition` additions**:
   - `bakeMaxResolution Int @default(1024) @map("bake_max_resolution")`
   - `bakeMaxPerDesign Int @default(2) @map("bake_max_per_design")`
   - SQL migration backfills `user_premium_monthly` and `user_premium_annual` to `2048 / 5`; `apps/api/src/bootstrap/plans.ts` mirrors the same values for fresh environments.

2. **`DesignBake` (`design_bakes`)**:
   - `id String @id @default(uuid(7))`
   - `designId String @map("design_id")` (FK → `designs.id` ON DELETE CASCADE)
   - `designVersion Int @map("design_version")`
   - `sceneSignature String @map("scene_signature")` (64-char lowercase SHA-256 hex)
   - `resolution Int` (shell atlas size, ∈ `{256, 512, 1024, 2048}`)
   - `itemResolution Int @map("item_resolution")` (items atlas size, ∈ `{0, 256, 512, 1024}`)
   - `manifest Json` (`BakeManifest`: `version: 1`, `day: { shellExposure, itemsExposure }`, `night: { shellExposure, itemsExposure }`, `shellCharts`, `itemCharts`, `samplesPerTexel`, `durationMs`)
   - `dayShellKey String @map("day_shell_key")` & `dayShellUrl String @map("day_shell_url")`
   - `dayItemsKey String? @map("day_items_key")` & `dayItemsUrl String? @map("day_items_url")`
   - `nightShellKey String @map("night_shell_key")` & `nightShellUrl String @map("night_shell_url")`
   - `nightItemsKey String? @map("night_items_key")` & `nightItemsUrl String? @map("night_items_url")`
   - `totalBytes Int @map("total_bytes")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `@@unique([designId, sceneSignature])`
   - `@@index([designId, createdAt])`
   - S3/R2 public read policy in `ensure-bucket.ts`: add `arn:aws:s3:::${bucket}/bakes/*` (keys: `bakes/<designId>/<bakeId>/{day,night}-{shell,items}.webp`).

## 4. API contracts (`apps/api`)

New `DesignBakesController` + `DesignBakesService` under `apps/api/src/rooms/`:
1. **`POST /designs/:id/bakes`** (`@CustomerOnly()`, owner-only, throttled 10/min):
   - `multipart/form-data`: `dayShell` (required WebP ≤ 4 MB), `nightShell` (required WebP ≤ 4 MB), `dayItems` (optional WebP ≤ 4 MB), `nightItems` (optional WebP ≤ 4 MB), `meta` (JSON string: `{ designVersion, sceneSignature, resolution, itemResolution, manifest }`).
   - Validates:
     - Caller owns `designId` (`deletedAt: null`).
     - `resolution` ∈ `{256, 512, 1024, 2048}` and `resolution <= entitlements.bakeMaxResolution`; `itemResolution` ∈ `{0, 256, 512, 1024}` and `itemResolution <= resolution`.
     - `sceneSignature` matches `/^[0-9a-f]{64}$/`.
     - Each uploaded file passes `sharp(buf).metadata()` with `format === 'webp'` and `width <= maxDim && height <= maxDim`.
     - Zero credits checked or deducted.
   - Uploads new blobs to S3/R2 under `bakes/${designId}/${bakeId}/...` (`image/webp`, `public, max-age=31536000, immutable`).
   - Inside a DB transaction:
     - Locks the design row (`SELECT id FROM designs WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`) to serialize concurrent uploads.
     - Upserts by `(designId, sceneSignature)` (collecting replaced S3 keys if updating an existing signature).
     - Enforces `entitlements.bakeMaxPerDesign`: deletes excess oldest rows for `designId` and collects their S3 keys.
   - **After transaction commit**: deletes replaced/evicted S3 keys (strictly prefix-guarded `bakes/${designId}/`). If DB transaction fails, deletes the freshly uploaded S3 keys best-effort.
2. **`GET /designs/:id/bakes`** (`@CustomerOnly()`, owner-only):
   - Returns `{ bakes: DesignBakeResponse[], limits: { maxResolution: number, maxPerDesign: number } }` ordered by `createdAt DESC`.
3. **`DELETE /designs/:id/bakes/:bakeId`** (`@CustomerOnly()`, owner-only):
   - Deletes the `DesignBake` row and its S3/R2 objects post-commit.
4. **S3 cleanup on deletion**:
   - Shared `DesignBakesService.purgeForDesignIds(designIds)` deletes `design_bakes` rows and their S3 objects (`bakes/<designId>/...`). Wired into `DesignsService.remove()` and `RoomsService.remove()` (when a room and its designs are soft-deleted).
5. **Entitlements**:
   - Expose `bakeMaxResolution` and `bakeMaxPerDesign` on `UserEntitlements` (`GET /users/me`).

## 5. Client & shared bake pipeline

1. **Shared UV2 atlas planner (`packages/scene-engine/src/lightmapAtlas.ts`)** — DOM/WebGPU-free, usable by both `apps/web` and `apps/mobile`:
   - `packRects(rects, maxSize, gutterPx)`: deterministic shelf packer returning power-of-two `(width, height)` and normalized `[u0, v0, u1, v1]` UV rects.
   - `planShellAtlas(surfaces, maxResolution)` & `planItemsAtlas(meshBounds, maxResolution)`: deterministic chart layout keyed by shell mesh key / `(itemId, meshIndex)`.
   - `generateBoxUv1(positions, normals, rect)`: pure Float32Array `uv1` generator for meshes lacking non-overlapping `uv1`.
2. **2D IES texture parser (`apps/web/src/editor/render/iesTexture.ts`)**:
   - Pure LM-63 parser producing `180×1` (symmetric) or `180×360` (asymmetric) normalized `FloatType` `RedFormat` `DataTexture`, plus `peakCandela` and numerically integrated `iesLumens`.
   - Applies yaw azimuth row shift for asymmetric profiles so rotated ceiling fixtures orient accurately despite `LightsInfoUniformStruct`'s `lookAt` frame.
   - Wired into `renderLightRig.ts` (`fixtureLight` attaches `iesMap` and sets `intensity = peakCandela * (light.lumens / iesLumens)`).
3. **UV2 G-buffer rasterizer & HDR WebP encoder (`apps/web/src/editor/bake/atlasRasterizer.ts`)**:
   - Rasterizes UV2 triangles into `posTex`, `normTex`, `oidnNormalTex`, `oidnAlbedoTex` (chunked `<= 8 ms` slices, `AbortSignal`-aware, `flipY = false`).
   - `recoverIrradiance(denoisedRgba, albedoRgba, posRgba)` computes `E = π * L / max(ρ, 0.08)` on valid texels, runs 4 px seam dilation into empty gutters, computes `exposureScale = clamp(p995, 1, 16)` (or `1` when dark), and encodes sRGB WebP via `toBlob('image/webp', 0.92)`.
4. **WebGPU bake tracer (`apps/web/src/editor/render/renderTracer.ts`)**:
   - Exports `openBakeTracer` + `BakeAtlasCamera` (inside `renderTracer.ts`, preserving `renderImports.test.ts`).
   - `BakeAtlasCamera.getCameraRayFn()` uses integer texel lookup `vec2i(floor(uv * resolution))` on `posTex`/`normTex`, returning `false` for empty texels and shooting `origin = pos + 0.003 * norm, dir = -norm` for valid texels.
   - Calls `denoiser.denoise(target, oidnAlbedoTex, oidnNormalTex)` directly (never `update()`).
5. **Bake orchestrator & UI (`apps/web/src/editor/bake/`)**:
   - `bakeSession.ts`: checks `checkRenderCapability()`, builds bake scene via `buildRenderScene(..., { bakeMode: true })` (flattening opaque `material.map` to mean linear colour, setting opaque receivers `roughness = 1, metalness = 0`, excluding `Glow` meshes from items atlas), traces Day + Night on one BVH, encodes WebP, uploads to `POST /designs/:id/bakes`, and disposes all GPU/scene resources cleanly on completion or cancel.
   - `bake.store.ts` & `BakeProgressHud.tsx` + Lighting sheet button ("Işığı pişir" / phone message).

## 6. Verification plan

1. **Unit tests**:
   - `@keyif/scene-engine`: `lightmapAtlas.test.ts` (zero overlaps, 2 px gutters, deterministic coordinates, power-of-two `<= maxResolution`, box UV1 bounds `[0, 1]`).
   - `@keyif/web`:
     - `iesTexture.test.ts` (all 24 profiles parsed; symmetric `180×1`, asymmetric `180×360` with non-uniform azimuth; yaw rotation shifts azimuth rows; `iesLumens` + peak candela calibration).
     - `atlasRasterizer.test.ts` (irradiance calibration `E = π * L / max(ρ, 0.08)` with known diffuse emitter, 4 px dilation preserves interior texels, dark night scene `exposureScale = 1` with no NaN, sRGB WebP round-trip, `flipY = false` orientation consistency).
     - `bakeSession.test.ts` (`checkRenderCapability()` phone/non-WebGPU gating, `bakeMode: true` succeeds from `TOP_3D`/`DOLLHOUSE`, direct `denoiser.denoise(target, albedo, normal)` call, chunked progress + `AbortSignal` cancel disposing GPU resources).
     - `renderImports.test.ts` remains green without weakening the single-chunk WebGPU boundary.
   - `@keyif/api`: `design-bakes.spec.ts` (`@CustomerOnly()` 403 for vendor/admin, WebP magic/dimension/size validation, zero credits deducted, concurrent upload serialization + `@@unique([designId, sceneSignature])`, FIFO eviction deleting old S3 keys post-commit, S3 cleanup on design/room delete, migration backfill check for `user_premium_*`).
2. **Playwright web e2e**:
   - `apps/web/e2e/light-bake.spec.ts` (`--workers=1`, mocked API, desktop + Pixel 7): verifies desktop shows "Işığı pişir" + progress HUD + cancel, and Pixel 7 shows the "bilgisayarda pişir" informational message instead of an active bake button.
3. **Checks** (all wrapped in `flock /tmp/renoda-heavy.lock`, `NODE_OPTIONS=--max-old-space-size=3072`, `--maxWorkers=2`):
   - `eslint --max-warnings 0`, `typecheck`, unit tests, Playwright e2e.

## 7. Not in scope (Işık-3)

- Scene-signature invalidation banner ("Işık güncel değil · Yeniden pişir") and undo-to-cached-bake restoration (Işık-4; Işık-3 stores `sceneSignature` on `DesignBake` so Işık-4 plugs right in).
- Applying baked lightmaps to the live WebGL walkthrough on web and mobile with day/night switching (Işık-5).

## 8. Validation (2026-12-08)

### Independent Reviewer Findings & Fixes
An independent `reviewer` subagent reviewed all Işık-3 changes against this spec and identified 6 blocking defects, all fixed before commit:
1. **Y-axis flip in `BakeAtlasCamera`** (`apps/web/src/editor/render/renderTracer.ts`): flipped `coord.y = resolution.y - 1 - raw.y` so `LogicKernel`'s bottom-up write aligns with `atlasRasterizer.ts` (`flipY=false`), `OIDNDenoiser` guides, and `recoverAndEncodeLightmap`.
2. **Opaque `material.map` flattening + default `emissiveIntensity`** (`apps/web/src/editor/render/buildRenderScene.ts`, `apps/web/src/editor/bake/bakeSession.ts`): added `meanLinearColorOfMap()` to multiply mean linear albedo into `std.color` before clearing `std.map`, unconditionally cleared `roughnessMap`/`metalnessMap`/`bumpMap`/`normalMap`/`aoMap`, and required non-black `emissive` / `emissiveMap` so standard Three.js materials (default `emissiveIntensity=1, emissive=0x000000`) are not misclassified as emissive emitters.
3. **Night pass environment update** (`apps/web/src/editor/render/renderTracer.ts`): added `pathTracer.updateEnvironment()` inside `openBakeTracer.updateLights()` so daytime sky background never leaks into the night lightmap.
4. **Per-face `generateBoxUv1` + live geometry isolation** (`packages/scene-engine/src/lightmapAtlas.ts`, `apps/web/src/editor/bake/bakeSession.ts`): assigned box tiles per triangle face normal so smooth-shaded meshes never smear across tiles, and cloned/un-indexed meshes before setting `uv1` (disposing cloned geometries in `finally`) so live R3F geometries are never mutated.
5. **`RoomsService` constructor compatibility** (`apps/api/src/rooms/rooms.service.ts`): moved `@Optional() bakes?: DesignBakesService` to the end of the constructor parameter list.
6. **GPU resource reuse & convergence** (`apps/web/src/editor/render/renderTracer.ts`, `apps/web/src/editor/bake/bakeSession.ts`): reused one `OIDNDenoiser` instance per bake session, deduplicated IES `DataTexture` creation by `light.id`, short-circuited `validTexels === 0` (preventing infinite loops), scaled target `avg` by `validTexels / (width * height)`, and included `dayBuilt.report.ledEmitters > 0` in `nightHasLitFixtures`.
7. **API & HUD hardening** (`apps/api/src/rooms/design-bakes.service.ts`, `apps/web/src/editor/bake/BakeProgressHud.tsx`): added `id: 'desc'` tie-breaker + `row.id` guard to FIFO eviction, bounded `manifest` size (256 KiB) + null-byte rejection, enforced `itemResolution <= Math.min(1024, Math.max(256, floor(maxResolution / 2)))`, and added elapsed seconds to `BakeProgressHud`.

### Automated Checks (all run with `NODE_OPTIONS=--max-old-space-size=3072 flock /tmp/renoda-heavy.lock`)
- `pnpm --filter @keyif/scene-engine build` → PASS
- `pnpm --filter @keyif/scene-engine exec vitest run --maxWorkers=2 src/lightmapAtlas.test.ts` → **5/5 passed**
- `pnpm --filter @keyif/api typecheck` → PASS
- `pnpm --filter @keyif/api exec vitest run --maxWorkers=2 src/rooms/design-bakes.spec.ts src/entitlements/entitlements.service.spec.ts` → **49/49 passed** (3 + 46)
- `pnpm --filter @keyif/web typecheck` → PASS (`tsc -b --noEmit && tsc -p tsconfig.e2e.json --noEmit`)
- `pnpm exec eslint --max-warnings 0` on all 25 new/modified Işık-3 files → PASS (0 errors, 0 warnings)
- `pnpm --filter @keyif/web exec vitest run --maxWorkers=2 src/editor/render/iesTexture.test.ts src/editor/bake/atlasRasterizer.test.ts src/editor/bake/bakeSession.test.ts src/editor/render/renderImports.test.ts src/editor/render/buildRenderScene.test.ts` → **63/63 passed** (3 + 3 + 6 + 7 + 44)
- `pnpm --filter @keyif/web exec playwright test -c playwright.light-bake.config.ts --workers=1` → **2/2 passed** (desktop WebGPU button + progress HUD + cancel; Pixel 7 phone desktop-only notice)
