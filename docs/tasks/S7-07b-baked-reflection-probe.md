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
