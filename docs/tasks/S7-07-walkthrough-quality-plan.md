# S7-07 — Walkthrough quality towards Render (plan)

Status: plan. Step 1 is specified in `S7-07a-walkthrough-render-camera.md`. Later steps get their own specs after the owner's
decisions below.

Source: plan prepared in another session (2026-12-14), handed over by the owner. **Every product decision in it belongs to
Ulaş**; this document records the plan, what the code shows today, and the open decisions.

## Ceiling

While moving, the walkthrough should look like a good baked arch-viz scene. When the camera stops, it refines towards Render
quality (step 5). Reflections stay approximate while moving.

## What is missing today (verified in the code, 2026-12-14)

- **No room reflection.** The environment map is RoomEnvironment (`editor/three/editorEnvironment.ts`) and only metals get it.
  Parquet, lacquer and glass read as plastic.
- **Baked mode flattens the key light.** With a lightmap applied, the key light drops to 0.15× and stops casting shadows
  (`editor/three/Lights.tsx:191–193`). Items without a good lightmap look as if they float.
- **No post-processing** (no AO, no bloom).
- **Different camera.** Walkthrough uses `NeutralToneMapping` at exposure 1 (`displayRig.ts`, `DISPLAY_GL`). Render uses
  automatic log-average exposure (key 0.18), the Narkowicz ACES fit and partial white balance (`render/exposure.ts`).
  - Correction to the handed-over plan: the Canvas is **not** rebuilt on every camera-mode change. It is keyed on
    `ortho ? 'ortho' : 'persp'` (`Viewport.tsx:363`), so entering WALKTHROUGH from ORBIT keeps the same renderer. A
    walkthrough-only tone mapping therefore means changing `gl.toneMapping` at runtime, which recompiles the scene's programs
    (three keys programs on tone mapping). See S7-07a §4.

## Steps, in order of impact

0. **Fix the bake** — exposure/HDR, shell UVs, item uv2. Done on `claude/relaxed-fermi-ykmoll` (S7-06, 06f). Not yet
   measured on a real bake: the owner measures after deploy (`tools/lightmap-stats`).
1. **Render's camera in the walkthrough** — Render's tone curve and an exposure computed at bake time. Spec: S7-07a.
2. **Baked reflection probe** (largest visual jump) — at bake time, the same path tracer renders a cube map from the room
   centre (day and night); PMREM; applied to every material in the walkthrough. Box projection for flat walls needs a small
   `onBeforeCompile` shader patch. Planar reflection for a mirror or glossy floor can be added on desktop.
3. **Contact shadows** — three's `GTAOPass` (MIT, ships with three, no new dependency); a spherical-harmonics light probe from
   the tracer for products without uv2.
4. **Polish** — light bloom for lamps and windows, sky through the window, anti-aliasing after post-processing (MSAA target or
   SMAA).
5. **"Sharpen when still"** — when the camera has been still for ~0.5 s, run the existing Render tracer from that view and
   blend the result in progressively; moving returns to the raster image. The BVH is built once when the walkthrough starts.
   Desktop with WebGPU only.
6. **Device tiers** — phones get steps 0–2, desktop gets all of them.

## Known limits

- One probe shows reflections of nearby objects in the wrong place.
- A lightmap does not interact with normal maps.
- The frame-rate cost of steps 3–5 has not been measured, especially on integrated GPUs.
- Step 5: WebGL and WebGPU both holding scene memory at the same time is a risk.

## Owner decisions (2026-12-14)

- **Decision 1, approved:** the "zero custom shader" rule (S7-03) is relaxed for the live baked view. Small `onBeforeCompile`
  patches (e.g. box-projected env maps) are allowed.
- **Decision 2, approved:** step 5 ("sharpen when still") is in scope. Order stays 0 → 1 → 2 → 3, then measure, then 5.
- **Decisions 3a/3c/3d:** see S7-07a §10.
- **3b (owner, 2026-12-14, superseding the earlier "Render unchanged" entry): night brightness follows the lights.** At
  night the image must follow how much light the fixtures give, not be auto-brightened towards the day level. Today Render
  fully normalises the night (`autoExposure`), and the bake only lets the night vary between 50 % and 100 % of the day level
  (`NIGHT_ADAPTATION = 0.7`, `NIGHT_MIN_SHARE = 0.5`, capped at 1 above 150 lux). Decided (option B "mild"):
  `share = clamp((E_key/150)^0.7, 0.15, 1.6)` for both views. Spec: `S7-07c-night-exposure.md`; Part A (bake, baked camera)
  and Part B (Render: shell key samples, `0.18 · share / L̄_shell`) are implemented.
- **3e: owner decided 2026-12-14: H = 8 stays; re-check in a real room after deploy.**
- **Small rooms and the probe (owner, 2026-12-14): stays as it is.** A room whose shell fits a 256/512 atlas gets P = 64 or no
  probe, because the atlas never grows for the probe (S7-07b §10).

## Owner decisions (original list)

1. **Relax S7-03's "zero custom shader" rule for the walkthrough.** Step 2 (box-projected probe) needs it. S7-07a does not:
   three's built-in ACES matches Render's curve for greys without a shader (S7-07a §3).
2. **Scope of step 5.** It is the most impressive for presentations, but also the riskiest and most expensive.
3. Raised by S7-07a (defaults proposed there; the owner may change them):
   - a. Render's camera only when a bake is applied, or also in an unbaked walkthrough (which uses the legibility display rig)?
   - b. Night: keep the bake's partial adaptation (a night room stays darker than day) in the walkthrough. Should Render's
     automatic exposure also adapt only partly at night, so the two match?
   - c. Walkthrough only, or also ORBIT/DOLLHOUSE while a bake is applied? (Render's baked snapshot copies the live canvas,
     so its look follows this choice.)
   - d. White balance baked into the lightmap texels like Render's (also visible in ORBIT while a bake is applied)?
   - e. Raise the bake headroom (H 8 → 12–16) so highlights roll off like Render's, at some precision cost in the darks?

Suggested order (from the plan): 0 → 1 → 2 → 3, then measure and decide on 5. Specs for 0 and 1 can start now.
