# S7-07e — Contact shadows (screen-space AO in the walkthrough)

Status: implemented (2026-12-15) after the architect review (§12) and the owner decisions (§13). See §14 for what was built and what is still unverified.
Parent: `S7-07-walkthrough-quality-plan.md`, step 3. Owner, 2026-12-14: "H=8 kalsın, devam" (3e closed; go to step 3).
Builds on:
- S7-06c (item atlas, unwrapped `uv1` for every item);
- S7-07a (baked camera, compile hold);
- S7-07b (baked probe and its `onBeforeCompile` pattern; decision 1 allows small patches);
- S7-07d (lamp-glow gate).

None of these is deployed yet (branch `claude/relaxed-fermi-ykmoll`).

Plan text for step 3: "three's `GTAOPass` (MIT, ships with three, no new dependency); a spherical-harmonics light probe from
the tracer for products without uv2." Device tiers (plan step 6): phones get steps 0–2 only, so this step is **desktop only**.

## 1. Summary

- **Recommendation: option A2, "forward GTAO".**
  - Use three's `GTAOPass` only to produce an AO texture: it renders a depth and normal pre-pass and its own denoise.
  - Apply that texture **inside the PBR materials** through a small `onBeforeCompile` patch on three's `aomap_fragment`. It
    darkens the indirect light only: lightmap, hemisphere/ambient and IBL.
  - Use no `EffectComposer`. MSAA, the tone mapping, the `toneMapped=false` overlays (halos, discs, LED wash) and the capture
    path stay exactly as they are.
  - Scope: desktop, WALKTHROUGH, perspective, baked and unbaked, with a lower intensity when baked.
- **Drop the "SH light probe for products without uv2".** Two reasons:
  - Every item is unwrapped and charted since S7-06c.
  - The S7-07b probe already gives unlightmapped PBR materials their diffuse light (§2.4).
- **Honest value.**
  - In a **baked** walkthrough most of the contact shading is already in the lightmaps. The floor is 1.2 cm per texel, so a sofa
    already sits in its own baked shadow. What GTAO adds there is detail below the texel size: cushion seams, drawer gaps,
    skirting corners, item self-occlusion at 2.8 cm per texel or coarser. It also covers the few items without a lightmap. Its
    marginal value there is **low to moderate**.
  - Its real value is the **unbaked** walkthrough, where today only the sun's shadow map grounds items (§2.1).
  - The plan's own "items float in baked mode" problem predates S7-06c and has not been re-measured on a real bake yet (step 0
    measurement is pending after deploy).
- **Estimate:** 3.5–4.5 days including tests, plus a frame-time measurement on an integrated GPU before it is switched on by
  default (§10).

## 2. Today (verified 2026-12-14)

### 2.1 What grounds an item today

| State | Key (sun) light | Shadow | Ambient/indirect | Contact cue |
|---|---|---|---|---|
| Unbaked (display rig) | full | `castShadow` on, PCF, one 2048 map desktop / 1024 touch (`three/Lights.tsx:108–109`, `displayRig.ts:63`) | hemisphere + ambient (`DisplayBase`), RoomEnvironment on metals only | the sun's shadow only, so it depends on the sun's direction. No ambient occlusion at all. |
| Baked (lightmap applied) | `0.15×`, **no shadow** (`Lights.tsx:191–193`); display base `0.08×` (`Lights.tsx:92`) | none live | lightmap (all baked light) + S7-07b probe | whatever the lightmaps carry |

- There is no post-processing anywhere in `apps/web`: no `EffectComposer`, `GTAOPass`, `SSAOPass` or N8AO (grep).
- **The live renderer is WebGL 2.** R3F 9.7.0 creates `new THREE.WebGLRenderer({ powerPreference: 'high-performance',
  antialias: true, alpha: true, ...gl })` when `gl` is not a renderer instance
  (`node_modules/@react-three/fiber/dist/events-156d8d12.esm.js:15726–15741`).
  - `Viewport.tsx:369` passes `gl={glProps}`, a plain object `{ toneMapping, toneMappingExposure }` (`liveCamera.ts:67–70`).
  - So the default framebuffer has MSAA. `dpr={[1, 1.75]}` (`Viewport.tsx:370`); the Canvas is keyed on ortho/persp
    (`Viewport.tsx:377`).
  - WebGPU is used only by the Render tracer and the baker (`render/renderTracer.ts`, lazy chunk).
- Frame loop: `'always'` unless Render pauses it or the baked camera holds it (`liveCamera.ts:73–74`). R3F renders the
  default scene after all `useFrame` callbacks, unless a subscriber registered with a positive priority. Such a subscriber
  takes over rendering (`events-156d8d12.esm.js:1115–1121`, `:16171`). Nothing in the editor does that today.
- The baked camera switches the tone mapping at runtime and holds the loop while `compileAsync` runs
  (`three/BakedCamera.tsx:47`, `:77–81`; `liveCamera.ts:127–135`).

### 2.2 Is AO in the baked lightmaps? Yes

- The baker is the Render path tracer (`three-gpu-pathtracer` `WebGPUPathTracer`, `render/renderTracer.ts:434–489`). It runs
  over the Render clone of the scene, items included (`bake/bakeSession.ts` on `dayBuilt.scene`).
- Every texel holds traced irradiance, direct and indirect, with occlusion. Corners, the floor under a sofa and the wall
  behind a wardrobe are darker in the lightmap by construction. There is no separate AO term to add.
- Resolution is the limit:
  - shell, room-facing: **84 texels/m ≈ 1.2 cm** (`packages/scene-engine/src/lightmapAtlas.ts:42`);
  - items: **36 texels/m ≈ 2.8 cm** target (`lightmapAtlas.ts:46`), in one atlas capped at 1024² (`bakeSession.ts:586–593`).
    A room with many items gets a lower density: the planner binary-searches the density down to fit
    (`lightmapAtlas.ts:164`).
- A lightmap does not interact with normal maps (plan, Known limits).
- Result: contact on the floor and walls is baked at about 1 cm. Item self-occlusion is baked at 3 cm or coarser. Fine
  crevices and normal-map detail have no occlusion.

### 2.3 "Products without uv2": still relevant?

Mostly not.
- Since S7-06c every item receiver is charted with the unwrapper (`bake/receiverUv.ts:85–88`: `uv: 'charts'`, or `'mesh'` for
  an authored lightmap uv1, S7-06d).
- The binder computes the same `uv1` live (`receiverUv.ts:110–193`, `applyBakedLightmaps.ts:276`).

Items that end up **without a lightmap** while a bake is applied:

| Case | Where | AO wanted? |
|---|---|---|
| Glass, transmissive, shades | excluded as receivers (`bake/bakeReceivers.ts:44–55`, `:111`) | no (AO on glass is wrong) |
| Emissive glow meshes, LED strips/diffusers | excluded (`bakeReceivers.ts:30–42`, `:111`) | no |
| Non-standard materials | binder needs a standard-like material (`applyBakedLightmaps.ts:256–258`) | rare |
| Geometry changed since the bake (vertex count), or another unwrapper version | skipped (`applyBakedLightmaps.ts:271–275`) | yes |
| A model still loading when the bake ran (placeholder) | `renderPlaceholder === 'loading'` is not a receiver (`bakeReceivers.ts:108`) | yes |
| Opened cabinet's interior-lift carcass | classified as glow live (S7-07d §13 nit) | yes |
| Instanced storage fill (books, boxes, garments: `instancedBoxes.ts:54–55`) | **suspected defect, verify:** collected as one plain mesh (`bakeReceivers.ts:106–117` checks only `isMesh`); nothing in `bake/` reads `instanceMatrix` (grep), so every instance would share the base geometry's texels | yes (and fix separately) |
| Items added or moved after the bake | the bake goes stale and the whole lightmap is removed (S7-04, S7-07d); there is no partly-baked state | n/a: that is the unbaked case |

### 2.4 The S7-07b probe already covers "products without uv2"

- The probe binds every standard material of the receivers (charted or not) and every material on the editor environment
  (`applyBakedLightmaps.ts:110–142`, value `false` = full IBL).
- The diffuse IBL is removed only under `USE_LIGHTMAP` (`three/bakedProbe.ts:36–42`).
- An unlightmapped item therefore gets the baked room's light as diffuse IBL: the job the plan gave the SH probe. A PMREM's
  diffuse is already a low-order irradiance, so an SH `LightProbe` would add nothing but a second source of truth.
- Gaps: rooms with no probe block (small atlas, S7-07b §10) and v1 bakes. Both are small and are not worth a second probe
  type.

### 2.5 Things a screen-space pass must respect

- `toneMapped=false` overlays are drawn untone-mapped on purpose, and S7-07a/07c/07d tuned them that way:
  - halos (`FixtureHalos.tsx:69`);
  - flush discs (`PlacedItemMesh.tsx:792`);
  - LED wash (`ledLook.ts:107`);
  - selection and dimension visuals (`PlacedItemMesh.tsx:1230–1249`, `DimensionLine.tsx:56`).
- Programs are keyed on tone mapping, and tone mapping and output colour space apply **only when rendering to the screen**
  (`three/src/renderers/webgl/WebGLPrograms.js:177–186`, `:213`).
- Capture (and Render's "baked snapshot") calls `gl.render(scene, camera)` directly and copies the canvas:
  - `Viewport.tsx:100–117`;
  - `share/image.ts:31`;
  - `render/RenderView.tsx:178–195`.
- WALKTHROUGH never fades walls (`RoomShell.tsx:1228–1234`). ORBIT does, and so does the ceiling fade.
- No drei component renders offscreen. The editor uses only `Html`, `Line`, `Edges`, `PointerLockControls`, `OrbitControls`
  and `useGLTF` (grep). Picking is raycast-based, not a GPU pass.
- Device tier: `deviceTier()` = `'touch'` for `(hover: none), (pointer: coarse)` (`lib/device.ts:2–12`).

## 3. Options

### A1. `GTAOPass` through `EffectComposer` (the plan's literal reading)

The chain is `RenderPass` → `GTAOPass` (Default output: multiplies the frame by AO) → `OutputPass`.
- The scene renders into a half-float target (`EffectComposer.js:69`) without tone mapping. `OutputPass` then applies
  `renderer.toneMapping`, the exposure and sRGB (`OutputPass.js:93–108`). Linear HDR before tone mapping works as required.
- Problems:
  1. **Every `toneMapped=false` overlay gets tone-mapped** by `OutputPass`: halos, discs, wash and the sky card. That changes
     the S7-07c/07d glow look and the glow gain math. Drawing them after the output pass needs the scene depth in the default
     framebuffer, which means a depth blit or a duplicate depth pass.
  2. **MSAA is lost**: composer targets have no samples. A 4× multisampled half-float target costs about 32 B/px. At 1080p
     × DPR 1.75 (6.35 MP) that is ≈ 200 MB on top of the two 8 B/px ping-pong targets (≈ 100 MB).
  3. The blend multiplies the **whole** lit colour (`GTAOPass.js:197–217`, `GTAOShader` blend: `mix(1, ao, intensity)`),
     direct sun included.
  4. Every material compiles a second (render-target) variant. The baked camera's `compileAsync` would then precompile the
     wrong variant.
  5. Capture would bypass the composer (no AO) unless rewired.
- Cost: the most memory, an overlay rework, and an AA rework (step 4 territory).

### A2. Forward GTAO: AO texture + material patch (recommended)

- Run `GTAOPass` with `output = OUTPUT.Off` (`GTAOPass.js:526–530`). It still renders normals and depth
  (`GTAOPass.js:504–506`), the AO (`:517`) and the Poisson denoise (`:522`). Read `gtaoPass.gtaoMap` (`:289–293`).
- A material patch, appended after `#include <aomap_fragment>`:
  - samples that texture at `gl_FragCoord.xy / drawingBufferSize`;
  - multiplies `reflectedLight.indirectDiffuse`, and `indirectSpecular` via `computeSpecularOcclusion`. This is exactly three's
    own `aoMap` rule (`ShaderChunk/aomap_fragment.glsl.js:5–21`).
  - Direct light is not occluded (physically right). The lightmap, hemisphere/ambient and IBL are.
- Rendering stays on the default framebuffer, so MSAA, tone mapping, the overlays and capture are unchanged. Capture shows the
  AO for free: the materials still read the last AO texture, from the same view.
- Cost:
  - one extra scene draw (normal/depth pre-pass, simple shader, same draw calls);
  - the AO and denoise at a reduced resolution;
  - one texture fetch per PBR fragment;
  - one recompile of the PBR programs the first time it is enabled, under a compile hold.

### B1. drei `ContactShadows` (blurred ground shadow)

- It renders the scene from below into a depth texture and blurs it onto a plane. Problems:
  - The room's own shell (ceiling, walls) is above the plane and would be captured. drei exposes no layer or filter, so the
    component would have to be re-implemented with an item-only layer.
  - It gives floor contact only: no crevices, no wall contact.
  - In a baked room it **double-darkens** contact the floor lightmap already has (§2.2).
  - Raised areas, rugs and stairs break the single-plane assumption.
- Cheap when rendered once (`frames={1}`). It could serve a future phone tier, but phones are out of scope for step 3.
- Not recommended.

### B2. A separate baked per-item AO texture from the tracer

The lightmap already contains the occlusion (§2.2). A separate AO texture adds nothing while the bake is applied, and is
unavailable when it is not (a stale bake removes everything). Not recommended.

### C. SH light probe (`LightProbe`) from the tracer for unlightmapped items

Redundant with the S7-07b probe's diffuse IBL (§2.4). Recommend dropping it from the plan (decision O2).

### Recommendation

**A2**, desktop, WALKTHROUGH, baked and unbaked.
- A1 fails on three things that already ship: the `toneMapped=false` overlays, MSAA and the capture path. Fixing them is
  step 4 work (AA after post) and a larger change.
- A2 keeps all three and puts AO on indirect light only. It uses the decision-1 patch pattern S7-07b already established.
- B and C do not address what is missing.

## 4. Design (A2)

### 4.1 Files

| File | Change |
|---|---|
| `three/screenAo.ts` (new) | The patch: GLSL, anchors and program key `screen-ao-v1`. A hook installer that **wraps** existing `onBeforeCompile` / `customProgramCacheKey` (edge band, glass, recess, LED glow, storage light, baked probe), as `bakedProbe.ts` does: a module `WeakMap` gate, never `userData` (Render clones must not inherit it). Shared uniform objects `{ screenAoMap, screenAoIntensity, screenAoBufferSize }`, so one write updates every program. Target classifier (§4.4). |
| `three/screenAoPass.ts` (new) | `ScreenAoPass extends GTAOPass`: `output = Off`. `_overrideVisibility` also hides the excluded meshes (§4.4) and restores them. Size = AO target size (§4.3), independent of the composer-style `setSize`. |
| `three/ScreenAoLayer.tsx` (new) | Canvas child, mounted only while active (§4.2). See below. |
| `three/liveCamera.ts` | Holds become counted (`hold` = BakedCamera's or the AO layer's), so one release cannot end the other's hold. |
| `three/Viewport.tsx` | Mount `<ScreenAoLayer />` next to `<BakedCamera />`. |
| `render/renderSceneLint.ts` | If needed: a Render clone must never carry the AO hook (gate keyed by the live material). |

What `ScreenAoLayer` does:
- Installs hooks on targets: a scene traverse each frame, `WeakSet` fast path.
- `useFrame(..., 1)` takes over rendering: the AO producer, then `gl.setRenderTarget(null)`, then `gl.render(scene, camera)`.
  It runs after the walkthrough rig has moved the camera (priority 0), so the AO is never a frame behind the camera.
- Sets the intensity uniform.
- Holds the loop for the first compile.
- Disposes on unmount: R3F's default render resumes, and the intensity goes back to 0 with a 1×1 white map.

### 4.2 When it is active

`active = deviceTier() === 'desktop' && cameraMode === 'WALKTHROUGH' && perspective && !liveLoopPaused && aoAllowed`.
- `aoAllowed` is false when:
  - half-float colour targets are unsupported (`EXT_color_buffer_float` / `_half_float` missing);
  - the session's perf guard tripped (§4.6);
  - `?ao=0` is set (dev, measurements).
- Phones: never mounted, never patched.
- TOP_DOWN (orthographic canvas) and ORBIT/DOLLHOUSE are excluded: wall and ceiling fades would enter the normal pass
  (decision O3).
- While Render runs (`liveLoopPaused`), the layer unmounts and frees its targets for the WebGPU tracer.

### 4.3 Quality settings (one constants table, tuned once on a real room)

| Setting | Unbaked | Baked | Why |
|---|---|---|---|
| Radius | 0.35 m | 0.20 m | Baked: only sub-texel contact; the lightmap has the large-scale occlusion |
| Intensity | 1.0 | 0.5 | Avoid double-darkening baked occlusion (decision T3) |
| AO samples / denoise samples | 16 / 16 (three defaults) | same | |
| AO resolution | 0.75 × CSS pixels, capped at 1.5 MP | same | Memory and cost; DPR 1.75 is not paid twice |

- Memory: GTAO's own targets at 1.5 MP are about 42 MB (normal half-float RGBA + depth, AO half-float, denoise half-float,
  ≈ 28 B/px, `GTAOPass.js:143–144`, `:317–320`).
- Cost is **unmeasured**. Expect one extra geometry pass (draw calls ×2 on the CPU) plus about 1–3 ms of AO and denoise on an
  integrated GPU at 1.5 MP. The step-3 measurement in the plan's order (3 → measure → 5) must confirm it.

### 4.4 What takes part

- **Patched (receives AO):** `MeshStandardMaterial` / `MeshPhysicalMaterial` with `toneMapped !== false`. Excluded:
  - glass/transmissive (the `isTransmissiveMesh` rule);
  - emissive glow (`isEmissiveGlowMesh`, by the ungated base);
  - `renderShade`;
  - basic materials (halos, discs, wash, sky card, selection) are never patched.
- **Hidden in the normal/depth pre-pass (casts no AO):**
  - `renderTag === 'exclude'` subtrees and the `glow-halo` tag (halos);
  - materials with `colorWrite === false` (gated discs: `scene.overrideMaterial` would otherwise ignore `colorWrite`);
  - `ledWash`;
  - transmissive meshes;
  - loading placeholders;
  - meshes whose resting or current opacity is below 0.5.

  Lines, points and `Line2` are already hidden by GTAO (`GTAOPass.js:651–662`).
- An authored `aoMap` (glTF occlusion) still applies. The screen AO multiplies on top.

### 4.5 Interactions

- **Lightmap:** the patch occludes the lightmap's irradiance. The baked intensity and radius are lower (§4.3), so baked
  corners do not go double-dark. Acceptance check: a baked wall corner within −6/255 of AO off.
- **Probe (S7-07b):** the patch sits after `lights_fragment_maps` and after the probe's diffuse rule, so the order is fixed
  (anchors pinned by a test). It occludes the probe's diffuse (unlightmapped items) and specular (via
  `computeSpecularOcclusion`).
- **Baked camera:** no tone-mapping change and no extra program variant from AO on/off. The AO hook only adds its key once per
  material.
  - The first activation recompiles the PBR programs, under the counted hold and `compileAsync` (3 s guard), like S7-07a.
  - Later toggles change uniforms only (intensity 0 and a white map when off).
- **Lamp-glow gate (S7-07d):** none. Glow materials are not patched, and halos and discs are not in the pre-pass.
- **Shadow maps:** the pre-pass's `renderer.render` may draw a pending sun shadow map first. That is harmless: the main pass
  reuses it (`autoUpdate = false`, `needsUpdate` consumed once).
- **Render's baked snapshot and capture:** capture calls `gl.render` with the same materials and the last AO texture, from the
  same view, so the snapshot shows what the user sees, AO included (decision T5). The Render tracer itself is untouched.

### 4.6 Perf guard

- While active, keep the average frame time over a 2 s window.
- Above 25 ms (under 40 fps) for two consecutive windows: disable AO for the session (`aoAllowed = false`) and log once in dev.
- No user-facing toggle (decision O4 confirms).

## 5. Modes and states

| State | AO |
|---|---|
| Desktop WALKTHROUGH, unbaked | on, intensity 1.0, radius 0.35 m (if O1 = yes) |
| Desktop WALKTHROUGH, baked (v1 or v2) | on, intensity 0.5, radius 0.20 m |
| Desktop ORBIT / DOLLHOUSE / TOP_3D / ELEVATION | off (O3) |
| TOP_DOWN (ortho canvas) | off |
| Phones / touch | off, never patched |
| Render running (loop paused) | layer unmounted, targets freed |
| Signature pending / stale bake | follows `lightmapApplied` for the intensity; no gate of its own |
| Context loss | the layer remounts with the canvas; targets recreated |

## 6. Tests (GPU-free)

1. **Patch anchors:** `#include <aomap_fragment>` exists in three 0.186.1's `meshphysical` fragment. The patched source holds
   the marker once, and only on targets. Same style as `BAKED_PROBE_ANCHORS`.
2. **Hook composition:**
   - the key becomes `previous|screen-ao-v1`;
   - it wraps the edge-band and baked-probe hooks, in both install orders;
   - installing is idempotent;
   - a `Material.clone()` carries no gate (Render clones).
3. **Shared uniforms:** one write is visible in two patched materials' `shader.uniforms`, captured through a fake
   `onBeforeCompile` call.
4. **Target classifier:** standard opaque yes. No for glass, transmission, glow (by base), shade, basic and `toneMapped=false`.
5. **Pre-pass visibility:**
   - with a fake renderer, `_overrideVisibility` hides halos, colour-write-off discs, wash, transmissive meshes, `exclude`
     tags and loading placeholders;
   - `_restoreVisibility` restores the exact previous flags, including meshes that were already hidden.
6. **Activation predicate:** a table over tier, mode, ortho, `loopPaused`, `?ao=0`, missing extension and perf-guard trip.
7. **Settings:** the baked/unbaked radius and intensity, and the AO size (0.75 × CSS, 1.5 MP cap) for 1080p, 1440p and 4K.
8. **R3F mount (stub renderer, `GTAOPass` mocked):**
   - while mounted: one producer call, then exactly one `gl.render` per frame, in that order, and none from R3F's default
     path;
   - after unmount: R3F renders again, intensity 0, and `dispose` called.
9. **Counted hold:** a BakedCamera release during the AO compile keeps the loop held; the last release resumes it.
10. **Perf guard:** fake clock frames at 30 ms disable AO after two windows; 16 ms frames never do.
11. **liveScene lint stays clean** with the layer mounted; no new tags.

## 7. E2E plan (WebGL is enough: SwiftShader runs GTAO; no WebGPU needed)

- **Desktop:** a room with a sofa against a wall, unbaked.
  - Enter the walkthrough.
  - The AO layer is active (read through the R3F root: the hooked-material count is above 0 and the intensity uniform is
    above 0).
  - A pixel patch at the sofa–floor contact is darker than with `?ao=0` (relative, same frame size).
  - A pixel patch on open floor changes by at most ±3/255.
- Baked, using the mocked applied bake of `light-invalidation.spec.ts`: the intensity uniform is 0.5.
- `iphone` / `mobile` projects: never active, no hooked materials.
- TOP_DOWN and ORBIT: inactive.
- Evidence, not asserted: frame time with `?perf=1`, AO on and off, logged per project.

## 8. Risks

- **Frame time on integrated GPUs** (unmeasured). The pre-pass doubles draw calls. Mitigations: the perf guard, the resolution
  cap, and walkthrough only.
- **Edge halos** from the reduced AO resolution at silhouettes. The depth-aware denoise helps; if 0.75 is not enough, raise
  the scale (costs memory).
- **Shimmer while walking:** GTAO uses a 4×4 noise and no temporal accumulation. Keep the denoise rings at their default.
  TAA belongs to step 4.
- **Double-darkening in baked rooms** if the radius or intensity are too high: one acceptance check (§4.5).
- **three upgrades:** anchors and `GTAOPass` internals (`_overrideVisibility`, `gtaoMap`) are pinned by tests.
- **WebGL and WebGPU memory together:** the layer frees its targets while Render runs.
- **The instanced-fill suspicion (§2.3)** is a separate bake defect. AO does not fix wrong texels; file it.

## 9. Out of scope

- The SH light probe (dropped, O2).
- Bloom, sky through the window, AA after post (step 4).
- "Sharpen when still" (step 5).
- AO on phones.
- AO in ORBIT and other modes (O3).
- Fixing the instanced storage-fill bake.

## 10. Estimate

| Part | Days |
|---|---|
| `screenAo.ts` patch, hook wrapping, classifier, tests 1–4 | 1 |
| `ScreenAoPass` (visibility, sizing), `ScreenAoLayer` (takeover, lifecycle), tests 5–8 | 1–1.5 |
| Counted hold, perf guard, extension check, tests 9–11 | 0.5–1 |
| e2e and tuning the constants on a real room, baked and unbaked | 0.5 |
| Architect review and fixes | 0.5 |
| **Total** | **3.5–4.5** |

The measurement on an integrated-GPU laptop (frame time, AO on/off) is required before the default is on. The owner or a
teammate runs it after deploy.

## 11. Decisions

### Owner (plain questions)

- **O1.** Should the walk-through also get the soft contact shadows **before** a bake? That is where they help most; after a
  bake they only add fine detail. Proposed: yes.
- **O2.** The plan's second part, a "light probe for products without uv2", is no longer needed: every product now gets its own
  lightmap, and the reflection probe already lights the rest. OK to drop it? Proposed: yes.
- **O3.** Walk-through only, or also the orbit and dollhouse views? Those fade walls and the ceiling, which this effect handles
  badly. Proposed: walk-through only.
- **O4.** No on/off switch for users: on by default on computers, off on phones, and switched off automatically if the frame
  rate drops. Proposed: yes.

### Technical (for the architect)

- **T1.** A2 (forward AO in the materials) over A1 (composer), for the reasons in §3.
- **T2.** Take over rendering with a priority-1 `useFrame`, mounted only while active.
- **T3.** Baked intensity 0.5 and radius 0.20 m; unbaked 1.0 and 0.35 m; tuned on one real room.
- **T4.** AO resolution 0.75 × CSS pixels, capped at 1.5 MP.
- **T5.** Capture and the Render baked snapshot show the AO (what the user sees).
- **T6.** Counted live-camera holds (BakedCamera + AO compile).
- **T7.** Free the AO targets while Render runs.
- **T8.** File the instanced storage-fill lightmap suspicion (§2.3) as its own bug and verify it with a bake.

## 12. Architect review (2026-12-14): approve direction (A2), changes before implementation

Verified on three 0.186.1: `GTAOPass` works without a composer (`output = OUTPUT.Off`, read
`gtaoMap`); it is one extra geometry pass (normals and depth share a draw); memory ≈ 42 MB at
1.5 MP is correct. Claims confirmed: the lightmaps already contain AO; "products without uv2" is no
longer an issue (dropping the SH probe is justified, pending O2); the instanced storage-fill bake
defect is confirmed in the code (T8), not yet seen in a real bake.

### Required changes (technical)

1. **Own pre-pass.** Construct the pass normally, set `_renderGBuffer = false`, and render our own
   normal/depth pre-pass into `pass.normalRenderTarget` (`setGBuffer` from the constructor crashes in
   r186). Override material `side = DoubleSide`. Hide from the pre-pass with one predicate:
   `depthWrite === false || colorWrite === false || transmissive || alphaTest > 0 || alphaMap ||
   (transparent && restOpacity < 0.5) || toneMapped === false || loading placeholder || ledWash ||
   renderTag exclude` (precedent `isProbePreviewMaterial`). This catches the selection outlines
   (opacity 0.85, depthWrite false), CapturedObjectsMesh, see-through cabinets, opening and
   ceiling-hole previews. Invariant: every mesh that receives AO is drawn in the pre-pass. The
   subclass disposes `gtaoMaterial` and `blendMaterial`.
2. **Uniforms on every compile.** The hook `Object.assign`s the AO uniforms on every compile, target
   or not (the `bakedProbe.ts` lesson: r186 reuses the uniform map of a cached program).
3. **Block-scoped GLSL** with unique names (`ambientOcclusion`/`dotNV` already exist under
   `USE_AOMAP` / `USE_ENVMAP`); also occlude `clearcoatSpecularIndirect` and `sheenSpecularIndirect`.
4. **Depth-aware upsample** in the patch: 4 AO taps weighted by linearised low-res depth against
   `gl_FragCoord.z`, so silhouettes do not bleed or shimmer. Sample at
   `gl_FragCoord.xy / drawingBufferSize` read each frame; resizes of the AO targets are debounced.
5. **Eager hook installation instead of counted holds (replaces T6).** Install the hook (gate
   closed: 1×1 white texture) on desktop perspective canvases in every mode, before a material's
   first compile. Walkthrough entry then needs no AO compile and no hold. One warm-up producer run
   during an existing hold compiles the GTAO and override programs.
6. **Safety.** One-time `checkFramebufferStatus` on the GTAO targets; try/catch around the producer
   falling back to plain `gl.render` with AO disabled for the session; AO floor `max(ao, 0.25)`;
   module-level single-instance guard for the priority-1 takeover.
7. **Perf guard.** Median frame interval; ignore deltas > 250 ms, hidden tabs, hold/compile windows,
   the first second after activation and model-loading spikes. Prefer
   `EXT_disjoint_timer_query_webgl2` on the producer (off above ~4–5 ms), rAF median as fallback.
8. **T3 baked tuning.** Baked radius ≈ 0.06–0.08 m (2–3 item texels), intensity tuned. Acceptance:
   ≤ 6/255 change about 10 cm from a crease; darkening at the crease allowed, capped.
9. **`renderFrame()`** (producer then render) shared by the loop and capture, so the Render baked
   snapshot taken right after a Render run also has AO.
10. Context loss: the editor Canvas has no handler; three restores state itself. Correct §5, or
    unmount the layer on `webglcontextlost`.
11. Nit: AO detects its own hook anywhere in the chain (WeakSet + brand), not only outermost.

### Added tests

Uniforms after switching back to a cached program; block scoping with `USE_AOMAP` and
`USE_ENVMAP`; idempotent wrapping with `installBakedProbeHook` both ways and on clones; pre-pass
predicate (DoubleSide, alpha cut-outs, all depthWrite=false meshes, "receives ⇒ in pre-pass");
perf-guard exclusions and median; producer exception / incomplete framebuffer fallback;
single-instance guard; e2e asserts the layer is active (fail if SwiftShader lacks
`EXT_color_buffer_float`) and samples open floor > 0.5 m from walls and items.

### Owner questions (merged, minimal)

- O1+O3: contact shadows in the walkthrough only, before and after a bake? Before a bake, corners
  and the area under furniture look noticeably darker than today.
- O2: drop the plan's extra light probe for products without uv2.
- O4: no switch; on by default on computers, off on phones, automatically off when slow.

### T8: instanced storage fill (separate bug, S7-06g)

Confirmed in the code: the fill `InstancedMesh` is collected as one receiver; texel placement uses
only `mesh.matrixWorld`; nothing under `bake/` reads `instanceMatrix`. All instances share one chart
baked at the untransformed unit shape (likely inside the carcass, so dark). Fix separately.

### Estimate

4–5 days (was 3.5–4.5), plus an integrated-GPU frame-time measurement after deploy before the default
is switched on.

## 13. Owner decisions (2026-12-15)

The owner accepted the recommendations:

- O1+O3: contact shadows in the walkthrough only, both before and after a bake.
- O2: the extra light probe for products without uv2 is dropped (the S7-07b probe covers them).
- O4: no switch. On by default on desktop, off on touch devices, switched off for the session when frames are slow.

## 14. Implementation notes (2026-12-15)

Files:

- `apps/web/src/editor/three/screenAo.ts`: GLSL patch (pars before `main`, apply after `#include <aomap_fragment>`),
  shared uniforms and gate, material hook (WeakSet targets so Render clones never receive it; uniforms assigned on every
  compile; marker and key suffix idempotent), classification (one predicate for the pre-pass, resting opacity for targets),
  settings, activation, perf guard, single producer, `renderLiveFrame`.
- `apps/web/src/editor/three/screenAoPass.ts`: `GTAOPass` subclass, output Off, own DoubleSide normal pre-pass with
  `_renderGBuffer = false`, background nulled and clear state restored.
- `apps/web/src/editor/three/ScreenAoLayer.tsx`: hooks installed eagerly on desktop perspective canvases with the gate closed;
  in the walkthrough a priority-1 takeover renders AO then the scene; context loss, debounced resizes, one-time
  framebuffer check, any producer error switches AO off for the session.
- `Viewport.tsx` (capture uses `renderLiveFrame`, layer mounted after `BakedCamera`), `BakedCamera.tsx` (hooks prepared
  before `compileAsync`).
- Tests: `screenAo.test.ts` (anchors in three r186, patch, hook composition with the baked probe, classification,
  gate, sizes, activation, perf guard, producer order) and `ScreenAoLayer.test.tsx` (R3F mount with a stubbed renderer and
  pass).

Deviations from §12:

- Perf guard uses the median rAF interval only; no GPU timer query (item 7).
- No warm-up producer run during an existing compile hold (item 5); the first walkthrough frame builds the GTAO programs.
- Baked radius 0.07 m and baked intensity 0.5 are first values, not tuned on a real room.

Unverified in the container: a real WebGPU bake, GPU frame time of the AO pass, the look on a real room (radius, intensity),
and a real-browser smoke unless the PR says otherwise.

