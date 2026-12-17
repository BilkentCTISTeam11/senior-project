# S7-07a — Render's camera in the baked walkthrough (step 1)

Status: spec, architect-reviewed (approve with changes; §9 overrides the sections above where they differ). Awaiting the owner's
decisions (S7-07 §"Owner decisions" 3a–3d).
Parent: `S7-07-walkthrough-quality-plan.md`. Depends on S7-06 (manifest v2), not yet deployed.

## 1. Goal

While a bake is applied, the walkthrough uses the same camera model as Render:
- the same tone curve (ACES),
- automatic exposure to the same key (0.18), computed once at bake time instead of per frame,
- partial white balance like Render's.

A baked walkthrough and a Render of the same view should then read alike: similar brightness, tone curve and warmth. Highlight
roll-off above the bake's shoulder (knee 4, headroom 8) will not match; see §9 item 7. Edit modes (the legibility display rig, owner decision S1-03a) are not changed.

Non-goals: reflections, AO and bloom (steps 2–4); an exposure slider in the walkthrough; per-frame eye adaptation.

## 2. Today

- Live Canvas: `NeutralToneMapping`, `toneMappingExposure = 1` (`three/displayRig.ts` `DISPLAY_GL`, used by `Viewport.tsx`).
- Bake v2 (S7-06): it stores `sRGB(T(k·E)/H)` with `lightMapIntensity = H = 8`. Day k puts the room-facing shell's log-average
  irradiance at `BAKE_DISPLAY_TARGET = 2.0`, tuned for the Neutral display.
- Render: HDR → `autoExposure` (log-average luminance of the image → 0.18) × 2^EV → `whiteBalanceGains(illuminant)` →
  Narkowicz ACES → sRGB (`render/exposure.ts`, `renderSession.ts`). S7-07c Part B: at night (scene daylight mode MOON) the
  base exposure is `0.18 · nightShare(E_key) / L̄_shell` from shell key samples instead (`pictureExposure`); day unchanged.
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
    `NIGHT_ADAPTATION`; superseded by §9 item 2 and S7-07c, where `f` is the recorded night share 0.15..1.6);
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

## 9. Architect review (2026-12-14) — decisions (these override §3–§8)

Verified by the reviewer:
- ACES at 1.21 gives 0.71/255 RMS and 1.13/255 max on greys.
- Programs are keyed on tone mapping only for `toneMapped` materials drawn to the screen.
- `toneMappingExposure` is a uniform.
- A Color background is not tone-mapped.
- The lightmap reaches radiance as albedo·E/π, less 4–10 % to the specular lobe.
- The API checks only that the manifest is an object and under its 256 KB cap.

1. **Blocker: R3F re-applies the `gl` prop.** On every Canvas render, `root.configure` runs
   `applyProps(gl, glConfig)` whenever `gl` differs from the prop (`@react-three/fiber` `events-*.esm.js:15918`). Viewport
   re-renders on `cameraMode`, resize, `presenting`, the loop flags, and the hold flag this spec adds. That would put Neutral
   back silently.
   - Fix (b): a small `useLiveCameraStore` holds `{ toneMapping, exposure, hold }`. `Viewport` builds the `gl` prop from it.
   - `WalkthroughCamera` sets the renderer **and** the store in the same step, so the prop always equals the live state.
   - Regression test: re-rendering or resizing the Viewport while active keeps ACES.
2. **Record the adaptation share instead of rebuilding it from k.** k can be clamped (`BAKE_K_MIN/MAX`), so the
   reconstruction breaks. `computeBakeExposure` returns `adaptation = displayedKey / BAKE_DISPLAY_TARGET`: 1 by day, the
   night factor at night. The manifest stores it per time of day. `walkthroughExposure` uses it clamped to [0, 1].
   - S7-07c (layout C) supersedes the night part: night texels keep the day key, `adaptation` = `nightShare(E_key)` (0.15..1.6)
     is the share the camera displays, and `bakedExposure` clamps it to [0, 1.6] (the day to [0, 1]).
3. **Null night.** A night with no lit fixtures (`k = 1`, `keyIrradiance = 0`) must not fall back to Neutral; that would
   recompile on every toggle. It stays on ACES with the **day's** e. Fall back to Neutral only when the day is null.
4. **The log-average is over room-facing shell texels only**, with the same chart-area/valid-texel weights and the same
   occlusion test on **irradiance** (the texels k uses), not on radiance. §5's "1/tpm²" text is stale. Items are left out:
   their undersides and the backs against walls are never seen, and would over-expose the walls.
5. **Bias, documented.** The shell irradiance log-average is pinned near `2·adaptation` (S7-07c: near 2 at night too, and
   e ≈ share · 0.18·π/(2·ρ̄) at night), so e ≈ 0.18·π/(2·ρ̄) ≈ 0.4–0.6, and
   walls read about 170–180/255, not about 190 as under Neutral. The residual display rig (0.08× base, 0.15× key, about 0.2 of
   display irradiance) is not counted and brightens by about +4/255. That is acceptable for "comparable, not identical".
6. **Fixture glow under ACES.** At e ≈ 0.5, a lamp's emissive part (strength ≤ 1, `fixtureEmission.ts`) drops from about
   243 to about 197/255, while `toneMapped = false` halos, the downlight disc, the LED wash and the night window keep their
   brightness. While active, `WalkthroughCamera` multiplies the emissive intensity of fixture glow materials (those from
   `fixtureEmission.ts`) by `1/e`, capped at 4, and restores it on exit. Test: restore, and no double scaling on re-entry.
   - S7-07c: the gain is `min(4, share / e) / share`, so the displayed glow stays the day's at any night share. The night sky
     card, the skylight sky card and the LED wash (scene light, not glow) are scaled by `min(1, share)` while the baked camera
     is active (D13).
7. **Highlights.** The bake's shoulder runs before ACES, so a 10× spot scallop reads about 234 instead of Render's about 249.
   Raising H (12–16) for the ACES path would fix it, at the cost of dark-end precision (the key at 2/16 is sRGB 99). Not in
   07a: the §1 goal no longer promises highlight parity. It is listed for the owner.
8. **Overlays, by name.** Only visible UI overlays drawn in WALKTHROUGH get `toneMapped = false`. Confirmed so far:
   `SelectionRing` (`PlacedItemMesh.tsx:1205-1212`, shown for selected, blocked or warned items outside presentation mode).
   The implementation lists every other overlay it checks. Not a blanket rule on `renderTag === 'exclude'`: that would catch
   the shell's `leaving` ghost meshes, pick boxes and drei `Edges`.
9. **Frame-loop hold.**
   - The hold flag lives in the store from item 1. The prop becomes `frameloop = liveLoopPaused || hold ? 'never' : 'always'`.
   - After releasing the hold, call `invalidate()` (precedent `RenderBridge.tsx`).
   - Only the first ACES entry per material compiles. three keeps a program per variant, so leaving needs no hold and
     re-entry is cheap. The cost is that per-material program objects double; check memory on a phone.
   - Materials that appear later (a GLB that loads during the walkthrough) compile synchronously on first draw, as they do
     today. That is not a regression.
   - The 3 s guard covers a timeout or a context loss; `compileAsync` does not reject.
10. **Phones.** Without `KHR_parallel_shader_compile`, `compileAsync` resolves almost at once, and the stall moves to the
    first frame after the hold. Record whether iOS WebKit (and the app's WebView) exposes the extension. Phone acceptance:
    the hitch when entering is ≤ 300 ms, or a short "hazırlanıyor" state is shown while the hold lasts longer than 300 ms.
11. **One mode selector.** Export `useBakeViewMode()` from `BakeLightmapLayer.tsx` (`viewMode ?? (MOON ? 'night' : 'day')`)
    and use it in both places.
12. **White balance order:** `x = gains ⊙ (k·E)`, then the shoulder T on luminance, then the per-channel clamp to H.
    - It is applied after the albedo recovery.
    - There is no double balance: Render strips the lightmap (`renderMaterials.ts:139`) and applies its own gains.
    - LED-only nights get a neutral illuminant, as in Render.
    - The baked snapshot (`RenderView.tsx:175-192`) copies the live canvas, so its look now depends on the camera mode. This
      is added to decision 3c.
13. **Tests.**
    - Replace the "ACES port" test with an assertion that three's `ShaderChunk.tonemapping_pars_fragment` contains the pinned
      `ACESFilmicToneMapping` body (`/ 0.6`, the matrices), so a three upgrade fails it.
    - Add the configure-reset regression test (item 1).
    - Extend the `light-walkthrough.spec.ts` e2e with a v2 fixture carrying the new fields: `gl.toneMapping` is ACES in the
      walkthrough and is restored on exit.
14. **Nits:** reuse `BAKE_LOG_DELTA` and `BAKE_BLACK_LEVEL` (`atlasRasterizer.ts`); decision 3d is added to S7-07.

## 10. Owner decisions (2026-12-14) — these override §1–§9

- **3a/3c: wherever a bake is applied, in every perspective 3D mode** (ORBIT, TOP_3D, DOLLHOUSE, ELEVATION, WALKTHROUGH), not
  only the walkthrough. `TOP_DOWN` (the orthographic plan canvas) and unbaked scenes keep the legibility rig (`DISPLAY_GL`).
  - The active condition is `lightmapApplied && v2 exposure available && cameraMode !== 'TOP_DOWN'`.
  - Moving between perspective modes does not recompile. The hold-and-compile runs when a bake becomes applied (and in the
    rare case of a camera-mode change into or out of the active state).
  - The component is named `<BakedCamera />` (not `WalkthroughCamera`), in `three/BakedCamera.tsx`.
  - The baked snapshot in Render copies the live canvas, so it now always uses the Render-like camera while a bake is applied.
- **3d: white balance is baked into the lightmap** (§6, §9 item 12).
- **2026-12-14 update:**
  - 3b: owner direction: night brightness follows the fixtures' light (no auto-brightening towards day). Law decided
    (option B "mild", `share = clamp((E_key/150)^0.7, 0.15, 1.6)`); spec and architect decisions in `S7-07c-night-exposure.md`.
    Part A (bake and baked camera) and Part B (Render, shell-normalised night) implement it.
  - 3e: still open; the default H = 8 stays.
