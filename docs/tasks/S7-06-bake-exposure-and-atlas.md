# S7-06 — Light bake: display exposure, HDR encoding, lightmap UVs and atlas density

Status: spec (2026-12-14), owner scope approved: 06a + 06b + 06c implemented; 06d / 06e spec only
(`S7-06d-blender-uv2.md`, `S7-06e-bake-ux.md`).

Prerequisites: S7-03 (client bake), S7-05 (walkthrough lightmaps) on `main` (35ef26e).

## 1. Problem

The live bake result (renoda.app, reference design: 8 × "Sıva Üstü İnce LED Spot Ø100" + 1 pendant) shows a white floor,
a black ceiling and blotches on furniture. The path tracer (WebGPU, GI, 32 spp, OIDN) is correct; the result is
mis-delivered to the screen. Measured on the live `day-shell.webp` / `day-items.webp`:

| | shell | items |
|---|---|---|
| atlas | 1024² | 256² |
| texels used | 5.7 % | 8.7 % |
| clipped (≥ 254) | 29 % | 67 % |
| near black (< 32) | 53 % | 14 % |

Root causes (verified in code):

1. **No display exposure.** `recoverAndEncodeLightmap` (`apps/web/src/editor/bake/atlasRasterizer.ts`) recovers irradiance
   in lux and stores `E / clamp(p99.5, 1, 16)`; the binder sets `lightMapIntensity = exposureScale`, so the editor shows
   **lux as display irradiance**. The display rig (`apps/web/src/editor/three/displayRig.ts`) is budgeted so that a wall at
   display irradiance ≈ 2.2 reads ≈ 194/255 under `NeutralToneMapping` at exposure 1; anything above ≈ 3 lux clips.
2. **UV waste.** `generateBoxUv1` (`packages/scene-engine/src/lightmapAtlas.ts`) splits each chart into a 3 × 2 tile grid.
   Shell meshes are already planar (inner wall, floor, ceiling, reveals are separate meshes in `RoomShell.tsx`), so a wall
   uses one tile = 1/6 of its chart. Hidden meshes (outer walls, wall caps / ends, floor bottom, floor / ceiling edges, roof
   rims) are charted at the full shell density (28 tpm), inflating the atlas to 1024 while the visible charts sit in its top
   strip.
3. **Item overlaps.** Box projection runs over the whole item bounding box: all +Z triangles (door front, inner back panel,
   shelf fronts) land on the same tile region and write the same texels (the white patch on the cabinet side panel). Items
   also get only 10 tpm, a `maxResolution / 2` atlas cap (web and API), and in practice 3–5 tpm per face.
4. Lossy WebP (quality 0.92) adds block artefacts to an 8-bit, already narrow range.

Not a bug (out of scope): the pre-bake look is flat by the owner's "legibility, not realism" display-rig decision. The
default spot IES (`downlight-darklight.ies`) gives walls almost no direct light; with (1) fixed the ceiling will be dark
but not black, and the rest is a product decision (06e).

## 2. 06a — Display exposure and HDR encoding

### 2.1 Units

Three r186 adds `lightMapTexel.rgb (linear) × lightMapIntensity` to the indirect diffuse irradiance, in the same units as
the display rig's ambient / hemisphere irradiance; outgoing radiance is `albedo · E / π`. So the lightmap must hold
**display irradiance** `E_d = k · E_lux`, not lux.

### 2.2 Exposure (`computeBakeExposure`, `atlasRasterizer.ts`)

- Input: the recovered irradiance of the **day (or night) shell atlas** and, per texel, the receiver class (2.4 / 3.1).
  Only **room-facing** shell texels count (floor, inner walls, ceiling, reveals, baseboards…; not hidden meshes, not
  items). Texel weight = `1 / tpm²` of its chart (= area), so mixed densities do not bias the key.
- `E_key = exp(Σ w · ln(δ + Y) / Σ w) − δ`, `Y` = Rec.709 luminance (`luminanceOf`, `LOG_DELTA` reused from
  `render/exposure.ts`).
- Day (full adaptation): displayed key `D = E_TARGET`.
- Night: superseded by S7-07c (owner decision 3b, layout C). Night texels use the day's `D = E_TARGET` too; the night share
  `clamp((E_key / 150)^0.7, 0.15, 1.6)` (`nightShare`, `render/exposure.ts`) is recorded as `adaptation` and applied by the
  baked camera. The original rule here (`D = E_TARGET · clamp((E_key / NIGHT_REF_LUX)^(1 − 0.7), 0.5, 1)`, constants
  `NIGHT_ADAPTATION` / `NIGHT_MIN_SHARE`) is removed.
- `k = D / E_key`, clamped to `[K_MIN, K_MAX] = [1e-4, 50]`. If `E_key ≤ BLACK_LEVEL` (no light) → `k = 1` (black stays
  black; same as the old dark-scene behaviour).
- **One `k` per time of day**, computed on the shell and applied to both the shell and the item atlas, so furniture and
  walls are exposed together. Day and night each get their own `k`.

Constants (exported):

| name | value | why |
|---|---|---|
| `BAKE_DISPLAY_TARGET` (`E_TARGET`) | 2.0 | display-rig wall budget is 2.2; while a lightmap is bound the rig stays at 0.08× ambient/hemisphere (≈ 0.18) and 0.15× key (≈ 0.05), so 2.0 + residual ≈ 2.2 |
| `LIGHTMAP_HEADROOM` (`H`) | 8 | 8-bit sRGB covers display irradiance 0…8 (key at ≈ 0.25 linear ≈ 137/255: plenty of code values) |
| `HIGHLIGHT_KNEE` | 4 | 2 × key: linear below, soft shoulder above |
| `NIGHT_REF_LUX` | 150 | a night room at 150 lx is shown at the day level (S7-07c; now defined once in `render/exposure.ts`) |

### 2.3 Encoding (`encodeLightmap`)

- `x = E_d = k · E` per channel. Below the knee `T(x) = x`; above it
  `T(x) = knee + (H − knee) · (1 − exp(−(x − knee) / (H − knee)))` (C¹-continuous, asymptote `H`). Colour is preserved by
  applying `T` to luminance and scaling RGB by `T(Y)/Y` (then clamping each channel to `H`).
- Stored texel: `linearToSrgbByte(T / H)`. Binder: `lightMapIntensity = H`. No custom shader (mobile WebGL constraint kept).
- Byte ≥ 254 then needs `x ≳ 10 × key`, so clipping on a normal room is far below 2 %.
- Dilation (4 passes) is unchanged and runs on `E_d` before encoding.

### 2.4 API split

`recoverAndEncodeLightmap` is replaced by:
- `recoverIrradiance(denoised, albedo, pos, w, h, passes)` → `{ irr: Float32Array /*RGB, dilated*/, valid: Uint8Array /*pre-dilation*/, width, height }` (π / albedo recovery and dilation exactly as today);
- `computeBakeExposure(samples: { irr, valid, weight: Float32Array /* 0 = ignore */ }, mode)` → `{ k, keyIrradiance }`;
- `encodeLightmap(irr, k)` → `EncodedLightmap { srgbRgba, width, height }`.

`bakeSession.ts`: day shell → day items → night shell → night items as today, but the day/night `k` is computed from the
shell before any encoding, then each atlas is encoded with it. The weight array comes from the per-chart class / tpm map
(06b); in 06a (before 06b lands) every shell texel has weight 1.

### 2.5 Lossless WebP

`encodeLightmapToWebp` default quality → `1` (Chromium encodes lossless `VP8L` at quality 1.0). The API accepts only WebP
(sharp format check), so PNG is not an option; the 4 MB per-file cap holds for a smooth 1024² lossless map (typically
< 1 MB). The e2e / measurement tool checks the `VP8L` chunk.

### 2.6 Manifest v2 (`bake.api.ts`)

```ts
type BakeManifest = BakeManifestV1 | BakeManifestV2;
interface BakeManifestV2 {
  version: 2;
  encoding: { headroom: number; knee: number };
  day:   { displayExposure: number; keyIrradiance: number };
  night: { displayExposure: number; keyIrradiance: number };
  shellCharts: LightmapChartV2[]; itemCharts: LightmapChartV2[];
  samplesPerTexel: number; durationMs: number; nightHasLitFixtures: boolean;
}
```

`applyBakedLightmaps.ts`: v2 → `lightMapIntensity = encoding.headroom` for shell and items, both modes; v1 → old
`shellExposure` / `itemsExposure` and box UVs. **Live v1 bakes keep their current behaviour** (they look as bad as now
until re-baked; the stale/fresh logic is unchanged — a re-bake is the user's action). The API stores the manifest as JSON
(object check + size cap only), so no API change is needed for v2.

## 3. 06b — Shell UVs and atlas density

### 3.1 Receiver classes

`userData.lightmapClass: 'hidden'` is set (frozen shared object, renderTags pattern, merged with existing userData) in
`RoomShell.tsx` on: wall `outer`, `cap`, `startCap`, `endCap`; `floorBottom`; `floorEdge`; `shell-ceiling-edge`;
`shell-roof-corner` / `shell-roof-band`; corner `slab` sides and the corner `floor` piece. Everything else (inner walls,
floor, ceiling, reveals, niche backs, baseboards, corner `body` blocks, dropped / raised areas) stays room-facing (the
default when absent — unknown meshes are never starved). `collectBakeReceivers` returns `lightmapClass` with each entry,
read from the mesh or its nearest ancestor. `Object3D.clone` copies userData, so `buildRenderScene`'s scene and the live
scene agree.

Reveals stay room-facing: they are seen through every opening.

### 3.2 Planar charts

`analyzeLightmapSurface(positions)` (`lightmapAtlas.ts`, pure, deterministic):
- area-weighted mean face normal `n̄`; planar iff every non-degenerate face normal has `dot(n, n̄) ≥ 0.999`;
- axes: `axisV` = world up projected on the plane if `|n̄.y| < 0.9`, else world −Z projected (floor / ceiling);
  `axisU = axisV × n̄`, both normalised; components rounded to 1e-6 so float noise cannot flip a sign;
- returns `{ planar, axisU, axisV, spanU, spanV, area }`.

Planar meshes: chart size `spanU × spanV` metres (not sorted, aspect preserved), uv via the existing `generatePlanarUv1`.
Non-planar shell meshes (profiled baseboards, corner blocks): `generateBoxUv1`, chart sized from the bounding box as today.

### 3.3 Densities and packing

| class | tpm |
|---|---|
| room-facing shell | `SHELL_ROOM_TPM = 56` |
| hidden shell | `SHELL_HIDDEN_TPM = 6` |

`planLightmapAtlas` accepts an optional per-input `texelsPerMetre`; the fallback binary search scales a global factor
`s ∈ (0, 1]` applied to every input's tpm, so classes keep their ratio. `plan.texelsPerMetre` reports the room-facing
effective density. The packer still tries 256 → `maxRes` at full density first (smallest power of two that fits).
Packing order stays deterministic.

### 3.4 Manifest charts

```ts
type LightmapChartV2 =
  | { key; u0; v0; u1; v1; uv: 'box' }
  | { key; u0; v0; u1; v1; uv: 'planar'; axisU: [x, y, z]; axisV: [x, y, z] }
  | { key; u0; v0; u1; v1; uv: 'charts' }        // 06c item unwrapper
  | { key; u0; v0; u1; v1; uv: 'mesh' };          // 06c/06d authored uv1 remapped
```

The binder never re-decides: it reads `uv`. Absent `uv` (v1) → box.

### 3.5 One UV function for baker and binder

New `apps/web/src/editor/bake/receiverUv.ts`:
- `planReceiverChart(mesh, class)` → chart input (`AtlasChartInput` + uv descriptor) — used by the baker;
- `computeReceiverUv1(geometry /* cloned, non-indexed */, chart: LightmapChartV2 | v1 chart)` → `Float32Array` — used by
  **both** `bakeSession.ts` and `applyBakedLightmaps.ts`.
Test: identical uv1 bytes from both call sites for the same geometry.

## 4. 06c — Item chart unwrapper (interim until 06d)

### 4.1 `packages/scene-engine/src/lightmapUnwrap.ts` (pure TS, no dependency)

`unwrapLightmapCharts(positions /* non-indexed */, rect, options)` → `{ uv1, charts, usedFraction, fallback }`:
1. Face normals and areas; degenerate faces (area < 1e-12) join the chart of a neighbour or a bucket chart.
2. Weld by position quantised to 1e-5 m; edge map (sorted vertex-id pair → faces).
3. Charts by flood fill in face order: a neighbour across a shared edge joins if `dot(n, seedNormal) ≥ cos 30°`.
   Front / back of a panel and shelf top / bottom never share a chart (opposite normals); shelves never share with the
   back panel (not edge-connected through same-normal faces).
4. Each chart projected on its seed-normal plane with the 3.2 axis rule; its 2D bbox in metres.
5. Deterministic shelf pack of chart bboxes into the rect: sort by (height desc, width desc, first face asc); a global
   scale chosen by binary search (≤ 16 iterations) to fill the rect; gutter = 2 texels at the rect's pixel size
   (`rectPx` passed in options) so bilinear filtering does not bleed between charts.
6. Guards (deterministic): more than `MAX_CHARTS = 768` charts → merge the smallest into 26 normal-direction buckets
   (bucket charts may overlap only within the same direction — acceptable for tiny parts); more than
   `MAX_UNWRAP_TRIANGLES = 200 000` faces → `fallback: true`, `generateBoxUv1`.
7. Per-chart texel density is uniform within an item (single global scale).

Authored uv1: when the GLB mesh carries `userData.lightmapUv === true` (glTF `extras`, set by 06d) and a `uv1`
attribute, the baker records `uv: 'mesh'` and the shared function remaps that uv1 from its bbox into the rect.

### 4.2 Item charts

- Chart input per item mesh: square of side `sqrt(totalArea / FILL) · ITEMS_TPM` px with `FILL = 0.55`
  (`ITEMS_TPM = 36`), clamped like today.
- Item atlas cap: `min(1024, maxResolution)` in `bakeSession.ts` and in `design-bakes.service.ts` `maxItemRes`
  (`Math.min(1024, Math.max(256, maxResolution))`), with the API unit test updated.

## 5. Tests

- `atlasRasterizer.test.ts`: `k` for a synthetic field (day, night, black); `T` continuity at the knee and asymptote;
  clipped < 2 % and walls 150–210/255 (after `albedo · E_d / π` through `NeutralToneMapping` identity range) on a lit
  room-like distribution (floor scallops at 10× key, walls at key, ceiling at 0.25× key); recover/encode round trip.
- `applyBakedLightmaps.test.ts`: v1 intensity + box UV unchanged; v2 intensity = headroom; v2 planar / charts dispatch.
- `lightmapAtlas.test.ts`: planarity, axes determinism, per-input tpm, scaled fallback keeps class ratio.
- `lightmapUnwrap.test.ts`: cabinet (carcass + back panel + 3 shelves + door) rasterised — no texel covered by two charts;
  determinism; used fraction > 40 %; 50 k triangles < 200 ms (node).
- `receiverUv.test.ts`: baker / binder parity.
- Reference-room harness test: 5 × 4 × 2.7 m room through `RoomShell` geometry builders → shell coverage > 40 %,
  room-facing density ≥ 48 tpm at 1024.
- `bakeSession.test.ts` updated: manifest v2 fields, shared `k`, lossless default.
- API: `design-bakes` item-resolution cap.

## 6. Acceptance (real bake of the reference room)

- shell + items clipped (≥ 254) < 2 %; walls 150–210/255 on screen; shell coverage > 40 %; no item blotches from
  overlapping faces.
- Ceiling within 30/255 of the walls is **not** guaranteed by 06a–c with the darklight IES; if missed, it is reported and
  routed to 06e.
- Measured with `tools/lightmap-stats` (size, used %, ≥ 254 %, < 32 %, VP8L) on the new WebPs and on a screenshot.

## 7. Architect review (2026-12-14) — decisions

Independent architect review of this spec. Accepted findings override the sections above:

- **B1 (accepted).** Non-planar *room-facing* receivers still overlap under the box projection: a wall's single `reveals`
  mesh holds the jambs of every opening; captured objects (`captured-group-*`, scanned / SF3D meshes) are collected as
  shell because `bakeReceivers.ts` only checks `placedItemIdOf`. In v2: every non-planar receiver (shell or item) uses the
  06c unwrapper (`uv: 'charts'`); captured groups are items (`item:captured:<capturedId>:mesh:<n>`, via `capturedIdOf`) at the item
  density. v1 bakes keep the legacy collection (`collectBakeReceivers(root, { legacy: true })`) so their keys still match.
  06c therefore lands together with 06b.
- **B2 (accepted).** `design-bakes.service.ts` rejects `itemResolution > resolution`; with a smaller shell atlas and items
  up to 1024 that would 400 after a full bake. The check is dropped (items are capped by `maxItemRes` alone) + API test.
- **S1 (accepted).** The binder runs on any engine (Safari on iPhone), so chart decisions use only `+ − × ÷ sqrt`, `round`,
  `ceil`: no `Math.cos` / `hypot` / `exp` (thresholds are literals, e.g. `COS30 = 0.8660254037844386`). Each v2 chart
  records `vc` (vertex count of the non-indexed geometry); the binder skips a mesh whose geometry does not match.
- **S2 (accepted, partially).** Binder unwraps are cached per source geometry and chart pixel size (`WeakMap`), stored
  normalised and remapped to the chart rect, so instances of one product unwrap once. Frame-slicing / a Worker is left for
  later if phones measure slow.
- **S3 (accepted).** Lightmap textures: `generateMipmaps = false`, `minFilter = LinearFilter` (no cross-chart bleed at
  lower mips; ~⅓ less texture memory on phones).
- **S4 (accepted).** Unwrapped charts get ≥ 2 px on each axis (thin board edges stretched), so every face owns texel
  centres instead of inheriting a neighbour's light through dilation.
- **S5 (accepted).** Before tracing, a 4 × 4 trial encode checks the browser produces WebP (Safari's `toBlob` returns
  PNG → fail early with a clear message). Lossless output above 3.8 MB is re-encoded lossy at 0.95 (2048 plans).
- **S6 (accepted).** Exposure weight per texel = chart world area / valid texels in that chart (exact for every UV mode),
  room-facing shell charts only.
- **S7 (accepted).** Hidden list adds the floor bands (`c.geo`, `c.side`). Meshes that already spread `renderKeep()` use a
  combined frozen object (`{ render: 'keep', lightmapClass: 'hidden' }`). Hidden faces are visible in orbit/dollhouse
  (wall tops, outer walls); 6 tpm is accepted there (low-frequency light).
- **S8 (not adopted, owner decision).** Bumping the bake signature would turn every live v1 bake stale (display rig until
  re-bake). The owner plan says v1 keeps working; this is raised with Ulaş instead.
- **S9 (accepted).** UVs and planarity are computed in geometry (local) space, identical in baker and binder; chart sizes
  and areas use world positions (baker only), so GLBs authored in cm with a 0.01 node scale get the right density.
- Nits noted: configured cabinets' `envMap` IBL and GLB AO maps add / darken on top of the lightmap (06e follow-up);
  night is not guaranteed darker than day above `NIGHT_REF_LUX` (S7-07c: by design, up to 1.6× the day at ≥ 300 lx); the test's walls sit below the key (expected value
  computed, not assumed); chart rect numbers rounded to 1e-6 to keep the manifest under its 256 KB cap (tested with
  1 500 charts); v2 e2e fixture in `light-walkthrough.spec.ts`.

## 8. Implementation notes (2026-12-14)

- **Reference-room coverage (measured, `receiverUv.test.ts`).** 5 × 4 × 2.7 m room, one door, one window, every mesh
  RoomShell draws with its class: atlas 1024², 75 charts, room density 56 tpm, **26.2 % of the atlas covered** (live
  baseline 5.7 %), 97.8 % of the used texels room-facing, 0 texels shared by two charts. The > 40 % target in §6 is not
  met, and cannot be at a fixed 56 tpm with square power-of-two atlases: ~85 m² of room-facing surface is ~267 k texels,
  too many for 512² (262 k) and a quarter of 1024². Options for the owner (not implemented): (a) fill the chosen atlas by
  raising density up to a cap (e.g. 84 tpm → ~59 % coverage, ~2.3× shell trace time); (b) non-square atlases (1024 × 512;
  needs an API/manifest change). The test asserts what the fix is about: density ≥ 48 tpm, > 90 % room-facing, no overlap.
- **Hidden tags (RoomShell).** `hidden`: wall outer / top / start / end faces (reveals stay `room`), floor bottom and edge,
  ceiling edge (combined frozen `{ render: 'keep', lightmapClass: 'hidden' }`), roof bands and corner rims, floor bands
  (top and side), corner blocks (body faces, slab sides, floor piece).
- **Captured objects** become items in v2 with keys `item:captured:<id>:mesh:<n>`; v1 bakes bind with the legacy collection.
- **WebP probe** runs before the tracer is opened (no GPU work is wasted); the UI maps `BAKE_WEBP_UNSUPPORTED` to
  `editor.bake.webpUnsupported` (tr/en).
- **e2e.** Existing Playwright fixtures are v1 manifests and exercise the legacy path unchanged; v2 binding is covered by
  `applyBakedLightmaps.test.ts` (planar floor, unwrapped item, captured object, vertex-count guard, intensity = H).


## 9. Implementation review (2026-12-14) — decisions

Two independent reviewers (engine/exposure/API; web/three integration). No blockers.

- **Accepted, fixed:**
  - Exposure key: texels below 1 % of the weighted mean luminance (occluded floor under furniture, wall behind a wardrobe)
    are left out of the log-average (`BAKE_OCCLUDED_SHARE`); test with 5 % zero texels.
  - `analyzeLightmapSurface`: also requires every vertex on one plane (stacked parallel layers are not planar).
  - Manifest v2 records `uvAlgo` (`LIGHTMAP_UV_ALGO = 1`); the binder skips `charts` / `mesh` receivers of another version.
  - Unwrapper: non-manifold edges (> 2 faces) are chart boundaries (no O(k²) fans); `MAX_UNWRAP_TRIANGLES` 200 k → 100 k.
  - RoomShell: floor-band top (the threshold strip inside door openings) and roof band (visible through ceiling-height
    openings) are no longer `hidden`.
  - v2 receiver keys count every drawable mesh, so a lit lamp's shade/glow (an emitter only in the bake clone) no longer
    shifts its siblings' charts (pre-existing S7-05 flaw; v1 keeps the old counting); test added.
  - WebP probe moved before any scene is built.
  - Tests: every wall texel checked (not one); stale doc comments fixed.
- **Noted, not changed:** shoulder on luminance only (saturated LEDs clip a channel, per spec); `ALBEDO_RECOVERY_FLOOR`
  under-recovers very dark materials (pre-existing); authored uv1 (`mesh`, 06d) read from a bound geometry is normalised
  from the binder's remap (same result, not byte-identical; revisit with 06d); a material shared with a mesh that has no
  chart samples texel (0,0) (pre-existing); v1 lightmaps also lose mipmaps (harmless); no end-to-end baker→binder uv1
  test through `runClientBake` (parity is by construction and unit-tested).

## 10. Owner decisions (2026-12-14)

- **Atlas fill, option (a):** room-facing shell density 56 → 84 tpm (`SHELL_ROOM_TEXELS_PER_METRE`). Reference room: atlas
  1024², 75 charts, coverage 58.2 % (was 26.2 %), room-facing texels 99.0 % of used, 0 overlaps. Shell bake time grows with
  the covered texels, roughly 2× (accepted by the owner). On plans capped at 512 px, the existing fallback lowers the density
  to fit, as before.
- **Old bakes go stale:** the bake signature version is bumped, so v1 bakes read as out of date and must be re-baked.
