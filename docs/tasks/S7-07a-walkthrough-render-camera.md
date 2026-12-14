# S7-07a — Render's camera in the baked walkthrough (step 1)

Status: spec, awaiting architect review and the owner's decisions (S7-07 §"Owner decisions" 3a–3d).
Parent: `S7-07-walkthrough-quality-plan.md`. Depends on S7-06 (manifest v2), not yet deployed.

## 1. Goal

While a bake is applied, the walkthrough uses the same camera model as Render:
- the same tone curve (ACES),
- automatic exposure to the same key (0.18), computed once at bake time instead of per frame,
- partial white balance like Render's.

A baked walkthrough and a Render of the same view should then read alike: similar brightness, highlight roll-off and
warmth. Edit modes (the legibility display rig, owner decision S1-03a) are not changed.

Non-goals: reflections, AO and bloom (steps 2–4); an exposure slider in the walkthrough; per-frame eye adaptation.

## 2. Today

- Live Canvas: `NeutralToneMapping`, `toneMappingExposure = 1` (`three/displayRig.ts` `DISPLAY_GL`, used by `Viewport.tsx`).
- Bake v2 (S7-06): it stores `sRGB(T(k·E)/H)` with `lightMapIntensity = H = 8`. Day k puts the room-facing shell's log-average
  irradiance at `BAKE_DISPLAY_TARGET = 2.0`, tuned for the Neutral display.
- Render: HDR → `autoExposure` (log-average luminance of the image → 0.18) × 2^EV → `whiteBalanceGains(illuminant)` →
  Narkowicz ACES → sRGB (`render/exposure.ts`, `renderSession.ts:360`).
- The Canvas is keyed only on ortho/persp, so ORBIT → WALKTHROUGH keeps the renderer (S7-07 correction).

## 3. Tone curve without a custom shader

three r186 `ACESFilmicToneMapping` is the Hill RRT/ODT fit with a `1/0.6` exposure scale and sRGB↔AP1 matrices, not the
Narkowicz fit. Measured on greys (scratch script, 2026-12-14): with `toneMappingExposure = 1.21`, three's curve matches
`acesFilmic(x)` within **0.7/255 RMS** over x ∈ {0.05 … 4}. Spot values: 0.05 → 59/59, 0.18 → 141/141, 0.5 → 206/207,
1 → 232/232, 4 → 252/251. Saturated colours differ slightly, because three's matrices desaturate.

→ `ACES_MATCH_EXPOSURE = 1.21` (constant in a new `three/walkthroughCamera.ts`).

Test: a pure TS port of three's `ACESFilmicToneMapping` (copied from `tonemapping_pars_fragment.glsl.js`, with a comment
naming the three version) must match `acesFilmic` within 2/255 on greys in 0.02–4 at that exposure. The test fails if a three
upgrade changes the curve and someone updates the port.

## 4. Applying it at runtime

A new `<WalkthroughCamera />` inside `<Canvas>` (next to `BakeLightmapLayer`) watches three things:
`cameraMode === 'WALKTHROUGH'`, `lightmapApplied`, and the active bake's manifest and mode.

- **Active** (walkthrough, lightmap applied, manifest v2 with the §5 fields): `gl.toneMapping = ACESFilmicToneMapping`,
  `gl.toneMappingExposure = ACES_MATCH_EXPOSURE · walkthroughExposure(manifest, mode)`.
- **Otherwise:** restore `DISPLAY_GL`. v1 bakes stay on Neutral.
- **Day/night toggle:** changes only `toneMappingExposure`, which is a uniform, so there is no recompile.
- **Recompile.** three keys programs on `toneMapping`, so the switch recompiles every visible program. Do it without a visible
  hitch:
  1. hold the frame loop (a local flag that ORs into `frameloop`, separate from Render's `liveLoopPaused`);
  2. set the tone mapping, then `await gl.compileAsync(scene, camera)` (precedent: `ProductViewerCanvas.tsx:336`);
  3. resume.

  The canvas keeps its last frame while held. A token guards against stale results: a newer switch wins, and so does unmount.
  A compile error or timeout (3 s) resumes anyway; three then compiles synchronously, so the result is a hitch, never a
  broken frame.
- **Overlays.** Materials of `renderTag === 'exclude'` objects (selection outline, handles, halos) keep their look: they set
  `toneMapped = false`, or the implementation verifies that they already do. Overlays in WALKTHROUGH are few; list each one
  checked in the validation notes.
- `scene.background` (a Color) is not tone-mapped in three. The sky's look is step 4, not changed here.

## 5. Exposure computed at bake time

Manifest v2 (not deployed yet, so the format can still change; `version` stays 2) gets per time of day:

```ts
day:   { displayExposure, keyIrradiance, displayLogLuminance, whiteBalance?: [r, g, b] }
night: { … same … }
```

- `displayLogLuminance` is the area-weighted log-average luminance of the **displayed radiance** `albedo · T(k·E) / π`
  (three's Lambert, the same `T` as the encoder). It is taken over the valid texels of room-facing shell charts and item
  charts, with the per-class 1/tpm² weights and the `BAKE_OCCLUDED_SHARE` exclusion that `computeBakeExposure` uses. The
  albedo is the receiver's `albedoRgb` (already in the raster data). `LOG_DELTA` and `BLACK_LEVEL` come from `render/exposure.ts`.
- `walkthroughExposure(manifest, mode)` (pure, in `bake/walkthroughExposure.ts`):
  - `f = k · E_key / BAKE_DISPLAY_TARGET`: the bake's adaptation relative to full adaptation (1 by day, < 1 at night under
    `NIGHT_ADAPTATION`);
  - `e = EXPOSURE_KEY · f / displayLogLuminance`, clamped to [0.02, 20];
  - returns `null` when a field is missing or not finite, or `displayLogLuminance ≤ BLACK_LEVEL`. The caller then stays on
    Neutral.

  With `f`, the night stays darker than day in the walkthrough, as the bake intends, instead of being re-normalised to 0.18
  (decision 3b).
- Render's log-average is over the image (sky, lamps and view included). The bake's is over the room's surfaces. They are not
  equal: the walkthrough reads comparably to Render, not identically. The acceptance in §7 is written to that.

## 6. White balance (decision 3d; default: include)

At encode time, multiply each stored channel by `whiteBalanceGains(illuminantRgb, 0)`, the same function and adaptation as
Render's default. The illuminant comes from `buildRenderScene`'s `illuminantRgb`, per day and night scene. Record the gains in
`whiteBalance`. This changes the baked texels, so it also shows in ORBIT while a bake is applied; that is the reason it is a
decision. Without it, 3000 K night lamps read more orange in the walkthrough than in Render.
`displayLogLuminance` is computed after the gains, from the stored values.

## 7. Tests and acceptance

Unit (vitest):
- the ACES port vs `acesFilmic` (§3);
- `walkthroughExposure`: a known field gives a known e; night f < 1 gives a darker e than full adaptation; missing or zero
  fields give null; clamping;
- `displayLogLuminance` on a synthetic raster: a uniform field gives the analytic value; occluded texels are excluded;
- WB: gains of 1 for a neutral illuminant; a 3000 K illuminant keeps a wall's luminance (Render's own invariant);
- `<WalkthroughCamera />`:
  - switches only when walkthrough, lightmap and v2 are all present, and restores `DISPLAY_GL` when any of them goes away;
  - the day/night toggle changes only the exposure;
  - a stale compile does not overwrite a newer state;
  - the loop resumes after a compile error.

Manual (owner, after deploy; WebGPU bakes cannot run in this container, see S7-06 §8):
- reference room, same view: a baked walkthrough screenshot against a Render at EV 0. The walls' mean sRGB is within ±20,
  and nothing is clipped that is not clipped in the Render;
- entering and leaving the walkthrough shows no visible hitch on desktop and on a phone.

## 8. Files

- New: `three/walkthroughCamera.ts` (constant, ACES port), `three/WalkthroughCamera.tsx`, `bake/walkthroughExposure.ts`, with tests.
- `bake/atlasRasterizer.ts`: `displayLogLuminance`, WB gains in the encoder.
- `bake/bakeSession.ts`: pass the illuminant and record the fields.
- `bake/bake.api.ts`: the type.
- `three/Viewport.tsx`: mount; frame-loop hold.
- Overlay materials only if §4 finds any that are tone-mapped.

No API change: the API stores the manifest as JSON. Verify this in the implementation; if the API validates the manifest
shape, extend that validation too.
