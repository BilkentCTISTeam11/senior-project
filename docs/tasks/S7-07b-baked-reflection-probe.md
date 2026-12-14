# S7-07b — Baked reflection probe (step 2)

Status: draft spec. Waits for the S7-07a implementation to land, then an architect review and the owner's storage decision (§4: (a) chosen).
Parent: `S7-07-walkthrough-quality-plan.md`. The owner relaxed the "zero custom shader" rule for the live baked view on
2026-12-14.

## 1. Goal

While a bake is applied, every opaque PBR material reflects the room:
- parquet, lacquer and tile get a soft room reflection;
- chrome and glass reflect the room instead of three's generic RoomEnvironment.

Reflections are approximate: a single probe, box-projected onto the room's bounds.

Non-goals:
- planar mirror reflections (a desktop option later);
- reflections of items that move after the bake (the probe is part of the bake and goes stale with it).

## 2. Facts from the code (2026-12-14)

- Metals get `editorEnvironment` (a PMREM of RoomEnvironment) on their own `envMap`; nothing else has an env map
  (`three/editorEnvironment.ts`).
- In three r186, an env map on a `MeshStandardMaterial` adds **both** specular IBL and **diffuse** IBL. `iblIrradiance` is
  accumulated in `lights_fragment_maps` and used as `indirectDiffuse` inside `RE_IndirectSpecular_Physical`
  (`lights_physical_pars_fragment.glsl.js`). On a lightmapped mesh that double-lights the surface.
  → A shader patch is required, not optional: on materials with `USE_LIGHTMAP`, the diffuse IBL is dropped.
- The bake tracer renders perspective camera views with HDR output: `build(scene, camera: PerspectiveCamera)` in
  `render/renderTracerTypes.ts`. It also has a denoiser.
- Bake files: the API stores `dayShell`, `nightShell`, `dayItems` and `nightItems` as columns of `DesignBake`
  (`apps/api/prisma/schema.prisma`). A new file kind means a migration.

## 3. Capture (bake time)

- **Probe position:** the centre of the room's interior AABB, at 1.5 m height, clamped inside the floor polygon. The box for
  projection is the interior AABB (floor polygon bounds × floor to ceiling).
- **Faces:** six 90° square renders with the bake tracer, using the same day and night scenes as the lightmaps (so lamps,
  glass rules and the sun match).
  - Face size `P = 128` px when the shell atlas is 1024, 64 when it is 512.
  - About 64 spp, then the denoiser.
  - Faces follow the cube-map orientation convention of three's `CubeTexture` (test against a known gradient scene).
- **Encoding:** the same as the lightmap: `x = gains ⊙ (k·L)` with the mode's k and white-balance gains, the shoulder T, then
  `/H` and sRGB. So the probe's radiance is in the same display units as the lightmap texels. Bright windows and lamps clip
  at H relative to the key, which is acceptable for blurred reflections. It is not acceptable for a mirror; that is a known
  limit.
- **Cost:** 12 extra small renders per bake (6 faces × day and night). Measure on a real bake; the estimate is +10–30 s on
  desktop.

## 4. Storage — owner decision: (a), pack into the shell atlas (2026-12-14)

- **(a) Pack into the shell atlas (recommended).** After S7-06 the reference room's shell atlas is 58 % used, and six faces
  of 128² are about 9 % of 1024². The packer reserves a `3P × 2P` block per mode in the shell atlas. The manifest records
  `probe: { x, y, face: P, position, boxMin, boxMax }`.
  - No API change, no migration, no new upload.
  - The day probe sits in the day atlas and the night probe in the night atlas.
  - Cost: it couples the probe to the shell atlas size. When a room's shell no longer fits with the probe, the probe shrinks
    to 64, then is omitted (the manifest has no `probe`, and the view falls back to today's look).
- **(b) Separate files.** Add `dayProbe` and `nightProbe` WebP uploads with four nullable columns. This needs a Prisma
  migration, which on live goes through `infra/deploy.sh` after a backup. It is cleaner, and allows larger faces later.

## 5. Live use (`three/BakedProbe.tsx`, within the S7-07a active state)

- Decode the probe block of the mode's shell texture into six face canvases, build a `CubeTexture`, then
  `PMREMGenerator.fromCubemap`. Cache it per bake and mode. The day/night toggle swaps between two cached PMREM targets.
- Bind it to every opaque `MeshStandardMaterial` that `collectBakeReceivers` sees, and to the metals that today use
  `editorEnvironment`:
  - `envMap = probe`;
  - `envMapIntensity = H` (the probe holds radiance divided by H, like the lightmap; the S7-07a camera exposure then applies
    to both);
  - remember the previous values and restore them when the bake goes away.
  - Glass and transmissive materials: probe too, same intensity.
  - Leave emissive glow alone.
- **Shader patch** (`onBeforeCompile`, one shared `customProgramCacheKey` so programs are shared):
  1. Under `USE_LIGHTMAP`, set `iblIrradiance = vec3(0.0)` after `lights_fragment_maps`. The lightmap is the diffuse; the
     probe gives only the specular. Meshes without a lightmap (items without a usable chart, or loaded after the bake) keep
     the diffuse IBL. The probe then acts as their ambient light, which partly covers step 3's "SH probe for products without
     uv2".
  2. Box projection: replace the reflection vector in `getIBLRadiance` with the box-projected one, using uniforms
     `probePos`, `boxMin` and `boxMax` and a world-position varying added to the vertex shader. Roughness still selects the
     PMREM level.
     - Non-rectangular rooms use the AABB: an L-shaped room is approximate.
     - Items outside the box (rare) fall back to the unprojected vector.
- The patch is applied only while the probe is bound. Unpatched materials keep their programs. With S7-07a's tone mapping
  already ACES, binding the probe recompiles once (`compileAsync` under the same hold).

## 6. Tests and acceptance

Unit:
- capture camera orientation matches the `CubeTexture` face order (a synthetic scene with a coloured wall per axis);
- pack and unpack of the probe block round-trips;
- the shader patch:
  - the generated fragment source contains the `iblIrradiance` reset only under `USE_LIGHTMAP`;
  - the box-projection uniforms exist;
  - the program cache key is shared;
- bind and restore leave materials exactly as they were;
- the manifest without `probe` changes nothing.

Manual (owner, after deploy):
- reference room with parquet and a lacquered cabinet: the floor shows a soft reflection of the window wall in the right
  place within about 0.5 m;
- no surface gets brighter in diffuse terms. Measure a wall's sRGB with the probe on and off: within ±3;
- frame rate on a phone and on an integrated-GPU laptop, before and after.

## 7. Risks

- Box projection on an L-shaped or open-plan room puts reflections in the wrong place.
- Probe faces at 128 px are soft. Mirrors and very glossy floors need the planar option.
- Patching three's shader chunks ties us to r186's chunk text. A test asserts that the patched anchors exist, so an upgrade
  fails loudly.

## 8. Architect review (2026-12-14): approve with changes. These decisions override §1–§7

Corrections to the facts in §2:
- **The editor environment is not only on metals.** Every cabinet and storage finish has it
  (`three/cabinetMaterials.ts:262-277`), and so do instanced fills (`three/instancedBoxes.ts:44-48`). Cabinet glass also
  carries a Fresnel patch (`three/glassMaterial.ts:93-97`).
- **The bake tracer cannot render perspective views.** `BakeTracerApi` has `build(scene, atlas)`, `setAtlas` and a
  denoise that needs UV2 guides. `build(scene, camera)` belongs to the render tracer.
- **Free atlas space is not a fit test for a shelf packer.** The reference room reaches the full 84 tpm on the first pass
  (the plan prints 84.0, no binary search). Free shelf space at that density is unverified; B4 decides it.
- Environment-map diffuse double-lighting on lightmapped meshes: confirmed. `iblIrradiance` also feeds the multiscatter
  specular.

B1. **`envMapIntensity` arbitration.**
- Today SUN/MOON writes `envMapIntensity` on metals and cabinets (`PlacedItemMesh.tsx:972-975`,
  `cabinetMaterials.ts:314-328`). The bake stays applied across a SUN/MOON change, because `exterior.mode` is not part of the
  signature.
- Those writers skip probe-bound materials.
- Restore recomputes each owner's value (`editorMetalEnvIntensity(mode)`, `cabinetEnvStrength(...)`) instead of putting back
  a saved number.
- The editor environment is restored symbolically (`editorEnvironment(gl)` at restore time), so a context restore cannot
  leave a dead texture.

B2. **Compose with the existing shader patches.**
- The hook is installed once per material and never removed. It reads a module `WeakMap<Material, ProbeBinding>` gate.
- Its `customProgramCacheKey` is `${previousKey}|baked-probe-v1` only while the material is bound; otherwise it returns the
  previous key unchanged.
- It wraps the existing `onBeforeCompile` and `customProgramCacheKey` (edge band, glass Fresnel, recess, LED glow, storage
  light) instead of replacing them.
- Bind and unbind only flip the gate and set `needsUpdate`. The flag never lives in `userData` (`Material.copy` copies it).

B3. **Capture: option (b).**
- Six `PerspectiveCamera` views per time of day, on the bake BVH, through a new tracer entry point (e.g. `setView(camera, w,
  h)`). Denoise with `OIDNDenoiser` the way the render tracer does (lights lifted out).
- The probe pass runs last in each time of day, and `setAtlas` restores the atlas size.
- Mirror the Y flip and keep the raw-readback fallback.
- Cost at 32 spp: about 3.1M paths per time of day (about 16 % of a 1024² shell pass at 58 % fill), plus six small denoises.

B4. **Atlas reservation policy.**
- The probe gets a fixed-pixel box of `3P × 2P` that density scaling does not shrink.
- Pack at the no-probe plan's density, allowing at most 5 % density loss. If it does not fit, try P = 64, then no probe.
- The atlas never grows from 512 to 1024 for the probe.
- P = 128 on 1024 and 2048 atlases, 64 on 512, none on 256.
- The probe block is written after `encodeLightmap`, which dilates 4 px into every empty texel.
- One `probe` record per manifest (day and night share the plan).
- Product consequence, to tell the owner: plans capped at 512, and large rooms, will often get no probe.

B5. **The probe's own encoding.**
- Per-channel log: `v = log2(1 + x/c) / log2(1 + Hp/c)` with c = 0.05 and Hp = 64, no shoulder. `x` is the display radiance
  after the mode's k and white-balance gains.
- This gives 8× the lightmap's headroom: a daylight window in a reflection is not cut to grey.
- Decode on the CPU into HalfFloat `DataTexture` faces. Record `probe.encoding = { kind: 'log2', c, hp }`; the format is
  persistent once bakes ship.

B6. **Lifetime and sequencing.**
- The probe binds inside `createBakeBinding` (sync, setMode, restore, late GLBs), before `setLightmapApplied(true)`, after
  the decode has been awaited. The one S7-07a `compileAsync` hold then covers both ACES and the probe.
- The separate "within the active state" condition is dropped.

Should-fix, adopted:
- **S1. Diffuse reset.** Append after the `#include <lights_fragment_maps>` token:
  `#ifdef USE_LIGHTMAP iblIrradiance *= material.metalness; #endif`. Zeroing it would also kill the multiscatter on rough
  metals.
- **S2. Glass and transmissive materials** are never lightmapped. They get a specular-only define (its own key suffix), so
  they do not turn milky.
- **S3. Box projection without a new varying.**
  - World position = `cameraPosition + (vec4(-vViewPosition, 0.0) * viewMatrix).xyz`.
  - Insert one line after the unique anchor `reflectVec = transformDirectionByInverseViewMatrix( reflectVec, viewMatrix );`
    in `envmap_physical_pars_fragment`.
  - Guard near-zero ray components. The inside test uses a 5 cm epsilon.
- **S4. Oriented box.**
  - The yaw comes from `ringsViewAngle([floorPolygon])` (`scene-engine/src/homeView.ts`), and is rotated in the shader.
  - The probe position is an interior point of the polygon (grid-search pole of inaccessibility) at 1.5 m, pushed out of item
    bounds.
  - The editor is single-room, so one probe per bake is enough. Record the polygon/OBB fill ratio; L-shaped rooms are a
    documented limit.
- **S5. Let three make the PMREM.** Assign a `CubeTexture` to `envMap`; three's `WebGLEnvironments` builds the PMREM inside
  `compileAsync` and rebuilds it after a context restore.
- **S6. Context restore:** see B1.
- **S7. Day/night never changes the program.** Both modes use the same P. A night with no lit fixture uses
  `envMapIntensity = 0` on a probe of the same size, never `envMap = null`.
- **S8. The capture sees the bake's clay materials** (roughness 1, flattened maps), so chrome reflects an untextured room.
  First pass: documented limit. Follow-up: swap the full materials back and call `updateMaterials()` before the probe pass.
- **S9. Acceptance rewritten.** Walls will gain about +4–10/255, because the specular comes back that the diffuse already
  gives up. The check is patch on vs. patch off: off must be far brighter (+60–100 %, the double light).
- **S10. GPU-free orientation test.** A TypeScript test of the face/texel → direction mapping against the GL cube-face table
  and three's `flipEnvMap = -1`. The coloured-walls check is manual, after deploy.
- **S11. Targets:**
  - included: `isMeshStandardMaterial` receivers, materials whose `envMap` is the editor environment, glass (specular-only);
  - excluded: glow, shades, LED wash, `renderTag === 'exclude'`.
- **S12. Cost** is stated in paths (B3), not seconds. Memory: about 1.5 MB per PMREM at P = 128 (about 3 MB for day and
  night). Fragment cost: a few % up to about 10–15 % on phones. Measure fps before and after; on weak phones fall back to
  P = 64 or no box projection.

Nits, adopted:
- Render clones strip the probe `envMap`.
- The binder checks that the probe block lies inside the texture, and decodes with
  `createImageBitmap(..., { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })`.
- Pre-existing gap, fixed with the probe: when a mesh's material object changes (`RoomShell` `key` switch), the binding
  rebinds.

**Implementation order:** live shader module and its tests → `envMapIntensity` arbitration → binder integration with a
synthetic probe → scene-engine (position, OBB, reservation, manifest type) → bake side (tracer view, probe pass, log encoder,
orientation test) → owner checks after deploy.

## 9. Part 1 review (live side, ece68e77): decisions

Verdict: approve with changes, no blockers. Changes made:
- **Uniforms on every compile.** three r186 replaces a material's uniform map with the map of its latest new program and
  keeps it when it switches back to a cached program. A rebind after an unbind recompile would have found no probe
  uniforms. The hook now adds the probe uniforms to every compile, bound or not.
- **Hook replaced or wrapped later.** A later `onBeforeCompile` (Fresnel replace, recess/LED/storage wraps) drops the brand.
  `bindBakedProbe` installs the hook again on top. The patch is idempotent (marker) and the key suffix is added once.
  Every `sync` rebinds bound materials whose current hook is not the probe hook.
- **Box projection clamps.** A fragment outside the box is clamped onto it instead of keeping the unprojected vector
  (replaces the 5 cm epsilon of S3/S4; no seam at reveals and skirting faces).
- **Editor previews are not targets.** Materials with `depthWrite = false` or `colorWrite = false` (KitchenGhost, the
  captured-object depth mask) are skipped, receivers included; before, the ghost counted as glass.
- **Shades (S11), accepted.** `renderShade` exists only on Render clones. A live lamp shade is an opaque standard material
  and is treated as ordinary furniture. The exclusion stays for Render-side graphs.
- **Failure paths.** A throw in the first `sync` restores the binding. A night decode failure after the day cube exists
  disposes the day cube. `readImageRegion` falls back to a DOM canvas when `OffscreenCanvas` has no 2D context.

Notes for part 2: the yaw sign (`-ringsViewAngle`, and its snapping) must be checked against the shader's rotation in a
test. The shell stays lossless, so chroma subsampling cannot bleed into the probe block.

## 10. Part 2 (bake side): implementation notes and owner decision

- **Yaw convention.** The GLSL `bakedProbeToBox` is (c·x + s·z, y, −s·x + c·z), so the box's local +X in world is
  (cos yaw, 0, sin yaw), i.e. yaw = atan2(z, x) of local +X. `ringsViewAngle` returns minus the wall direction, folded into
  (−45°, 45°] and snapped to 0 within 1°, so the bake uses `yaw = −ringsViewAngle([floor])`. The OBB is fitted in that
  frame. Tests port the shader math and map a rotated room's corners to ±halfExtents.
- **Position.** Pole of inaccessibility on a grid (48 cells, then four 9×9 refinements), maximising the smaller of the
  wall distance and the signed distance to item boxes whose height range (±0.15 m) covers the capture height. Height is
  min(1.5 m, 0.6 × ceiling). Ties go to the point nearest the centroid (deterministic). `fill` (polygon/OBB area) is
  recorded on the optional `BakeProbeRecord.fill`.
- **Reservation (B4) as built.** The no-probe plan fixes the atlas size and density d0. The block plus a 4 px margin is
  packed as one more box at d0, else at ≥ 0.95·d0 (binary search). If no face size fits, the no-probe plan is returned
  unchanged; the atlas never grows.
- **Measured: the reference room (5 × 4 × 2.7 m) gets P = 64.** P = 128 would cost 6.31 % density (84 → 78.7 tpm).
  **Owner decision (2026-12-14): keep the 5 % cap.** Chrome and glass reflections are softer at P = 64; matte surfaces show
  no difference. A tighter packer is a possible follow-up.
- **Capture.** New optional `setView(camera, w, h)` on the bake tracer; repeated calls with the same camera only update it.
  Denoise as in the Render tracer (guides, lights lifted out). The probe pass is last per time of day; `setAtlas` / `build`
  return to atlas mode. Readback rows are top-down (the path tracer writes row H−1−y); each face camera is a pure rotation
  from part 1's GL table, so the readback goes into the block unchanged.
- **Encoding.** x = `displayExposed` (white-balance gains ⊙ k · E), the same transform as `storedDisplayIrradiance`. The block
  is written after `encodeLightmap`. A dark night captures only the day probe (part 1 reuses it at intensity 0).
- **Failure = no probe.** A tracer without `setView`, a throwing view, or a shell that is not lossless WebP (`VP8L`, e.g.
  after the upload-cap re-encode) gives a bake without a `probe` record. A cancel still aborts.
- **Not verified here:** a real WebGPU probe pass, OIDN on the clay scene, per-face cost, the coloured-walls check.

### Part 2 review (c53c3e20): approve with changes, fixes applied

- Upload cap: a shell that the probe block pushes over the lossless cap is re-encoded lossless with the block cleared
  (no probe); lossy only if it still overflows (`encodeShellForUpload`).
- GPU faults: a fault raised during the probe pass drops the probe; a bake denoise is failed only by faults raised after it
  started, or by a lost device (`bakeDenoiseFault`). Probe faces have no raw fallback: a failed denoise means no probe.
- Probe placement: clearance below 0.1 m retries without obstacles; still below 0.1 m from the walls gives no probe.
- Probe-face denoise timeout 2 s + 8 s·(P/128)²; the first failure ends the probe.
- Block encode and write run inside the probe guard; a failure puts the no-probe bytes back.
- Path tracer anchor test (row flip, ray mapping); obstacle boxes skip excluded and invisible subtrees; the night shell must
  be lossless only when its block is written; `isLosslessWebpBlob` accepts VP8X-wrapped VP8L.
