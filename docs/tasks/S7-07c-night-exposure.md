# S7-07c — Night exposure follows the lights (decision 3b, option B "mild")

Status: draft spec. Needs an architect review before implementation. The owner confirmed option B ("mild") on 2026-12-14.
Naming: "option B" is the owner's law below. This spec calls its own two bake variants **layout T** (share in the
texels) and **layout C** (share in the camera), so the letters do not collide.
Parent: `S7-07-walkthrough-quality-plan.md` (decision 3b). Builds on S7-06 (bake exposure, manifest v2) and S7-07a (baked
camera). Neither is deployed yet (branch `claude/relaxed-fermi-ykmoll`, not on `main`).

## 1. Owner decision (2026-12-14)

At night the picture follows how much light the fixtures give. It is not auto-brightened towards the day level.

The law, for both the Render view (path-traced still) and the baked live view:

```
night displayed key = day target × share
share = clamp((E_key / 150 lx)^0.7, 0.15, 1.6)
```

| E_key | share | Render mid-grey at EV 0 (sRGB, ACES) |
|---|---|---|
| ≤ 10 lx | 0.15 (floor) | 35 |
| 30 lx | 0.32 | 67 |
| 50 lx | 0.46 | 88 |
| 100 lx | 0.75 | 121 |
| 150 lx | 1.00 | 141 (= day) |
| ≥ 300 lx | 1.60 (cap) | 174 |

The owner was shown 30 lx → 32 %, 100 lx → 75 %, 300 lx → 160 %. The table matches.

Fixed by the owner:
- Day is unchanged.
- Render's EV slider (±2) stays and applies on top. Its UI label is "Parlaklık" (`render.brightness`), not "Pozlama".
- The unbaked live view keeps the legibility rig (`DISPLAY_GL`).
- Headroom H = 8 stays (decision 3e is still open).

## 2. Today (verified 2026-12-14)

### 2.1 Bake

- `computeBakeExposure` (`bake/atlasRasterizer.ts:347-367`):
  - `E_key` = area-weighted log-average of recovered irradiance `π·L/max(ρ, 0.08)` (lux) over room-facing shell texels.
    Texels under 1 % of the weighted mean are left out (`forEachKeyTexel`, `:308-336`).
  - Night: `D = 2.0 · clamp((E_key/150)^(1 − NIGHT_ADAPTATION), 0.5, 1)` with `NIGHT_ADAPTATION = 0.7`, so the exponent
    is **0.3** (`:193-196`, `:360-364`).
  - `k = D / E_key`, clamped to [1e-4, 50]. `adaptation = D / 2.0` (recorded before the clamp).
- Note: the owner's exponent 0.7 equals the old constant's value, but the old exponent was 1 − 0.7 = 0.3. The new law is
  much steeper. Rename the constant (§4.1) so the old name does not survive with the opposite meaning.
- The share lives **in the texels**: night texels store `k·E`, so the night key is stored at `2·share`.
- Encoding: shoulder knee 4, H 8 (`:188-192`, `storedDisplayIrradiance` `:405-422`).
- The night pass forces exterior `MOON` at intensity 0.1 and uses no web facts (`bake/bakeSession.ts:488-502`). With no lit
  fixture the night is a black lightmap with `adaptation = 0` (`:698-706`). The manifest records `adaptation` and
  `displayLogLuminance` per time of day (`:221-229`, `:808-819`).

### 2.2 Baked camera

- `timeOfDayExposure` (`bake/bakedExposure.ts:21-28`): `e = 0.18 · min(1, adaptation) / displayLogLuminance`, clamped to
  [0.02, 20]. A missing or black night uses the day's e (`:35-41`).
- `displayLogLuminance` is about `ρ̄ · 2·share / π`, so `e ≈ 0.18·π / (2ρ̄)` **whatever the share**. The camera does not
  carry the night darkening today; the texels do. The `min(1, …)` only matters for share > 1. If it stays, it cancels the
  brightening: a share of 1.6 would be displayed at 1.0.
- `BakedCamera` (`three/BakedCamera.tsx:41, 79-84, 94`) sets `toneMappingExposure = 1.21·e` and scales fixture glow by
  `fixtureGlowGain(e) = min(4, 1/e)` (`three/liveCamera.ts:18-22`).
- Mode: `useBakeViewMode()` = `viewMode ?? (MOON ? 'night' : 'day')` (`bake/BakeLightmapLayer.tsx:64-71`). Lightmaps are
  bound in every camera mode, `TOP_DOWN` included. `TOP_DOWN` keeps `DISPLAY_GL` (S7-07a §10).
- With a lightmap bound, the display rig stays at 0.08× base and 0.15× key (`three/Lights.tsx:92, 191`). At night the base
  is halved (`three/displayRig.ts:40-41, 50`), so the residual is about **0.085** display irradiance.

### 2.3 Render

- `setImage` stores `{ hdr, auto: autoExposure(hdr) }` (`render/renderSession.ts:159-166`). `rgba` tone-maps with
  `exposureScale(auto, ev)` (`:357-361`).
- `autoExposure` = `min(200, 0.18 / logAverage(image luminance))`, 1 for a black image (`render/exposure.ts:63-67`).
- Day or night: `renderLighting` → `renderDaylight().mode`, from `resolveExterior(lighting).mode`
  (`packages/scene-engine/src/renderDaylight.ts:151-187, 215`). `prepareRender` builds it (`render/renderPrepare.ts:52`).
  Nothing passes the mode to the session today; `RenderSceneReport` has no mode field (`render/buildRenderScene.ts:136-164`).
- No time-of-day logic exists in Render's exposure.

### 2.4 Units are the same in both paths

- The bake builds its scene with `buildRenderScene(..., { bakeMode: true })` (`bake/bakeSession.ts:518-541`) and traces it
  with the same path tracer (`render/renderTracer.ts`, bake tracer from `:419`).
- Lights: point/spot `intensity` = candela from lumens (`lm/4π`, `lm/(2π(1−cos half))`), area lights in nits `lm/(πA)`
  (`packages/scene-engine/src/photometry.ts:14, 29, 92-96`; `render/renderLightRig.ts:33-36`). Glow surfaces are capped at
  2000 nits (`render/renderMaterials.ts:45`). Moon: 0.2 lx at the night preset (`renderDaylight.ts:45-48`).
- So bake texels and Render pixels are both radiance in nits from the same lights. Lux from one path is comparable to lux
  from the other.
- Limit: lumens are product data where it exists, else "CHOSEN, NOT MEASURED" type estimates
  (`renderLights.ts:41-55`). `E_key` is only as right as those lumens. Both paths share the same error.
- Differences: the bake flattens materials to matte and replaces `map` by its mean colour (`buildRenderScene.ts:234-258`);
  Render keeps roughness, maps and normal maps.

## 3. Question 1 — the illuminance key in Render

The bake's `E_key` is irradiance over room surfaces. Render's auto exposure reads image luminance (sky, lamps, furniture,
albedo/π). The law needs lux.

### 3.1 Options

| Option | How | Agreement with the bake | Cost / risk |
|---|---|---|---|
| a1. Reuse the bake's `E_key` | Read `manifest.night.keyIrradiance` of the applied bake | Exact share | Works only with a current v2 bake. Couples Render to the bake store. A stale bake gives a wrong key. Most renders have no bake. |
| **a2. Measure it from Render's own image (recommended)** | At prepare time, cast a coarse ray grid from the render camera. Keep hits on room-facing shell surfaces. Store pixel, flattened albedo, area weight. After each image: `E = π·L/max(ρ, 0.08)` per sample, same log-average and 1 % floor as the bake | Same definition, same tracer, same lights. Error from coverage and gloss (§3.3) | One small three-only module at prepare time. The session stays GPU-free and testable. |
| a3. Analytic lux | `estimateIlluminance` (lumen method, `packages/scene-engine/src/defaultSpots.ts:619`) | Poor | Uses the live `FIXTURE_LUMEN_BY_TYPE` table, not the render lumens. Average floor lux, not shell log-average. Rejected. |
| b. Image log-average ÷ reference albedo | `E ≈ π·L̄_img / ρ_ref` | Poor | Room albedo log-average spans about 0.25–0.7 (white walls vs dark wood), so ×0.5–×2 in E and ×0.6–×1.6 in share. A night window (sky 0.006 nits) covering 10 % of the frame halves L̄ (share ×0.62). Rejected. |
| c. Read the denoiser's albedo guide | Read back OIDN's albedo/normal buffers | Good | Depends on `oidn-webgpu` internals; the guides are GPU textures that are never read back. Rejected. |

### 3.2 Recommendation: a2, "shell key samples"

1. **Prepare** (new `render/renderKeySamples.ts`, called from `prepareRender` only when `lighting.daylight.mode === 'MOON'`):
   - Grid: 64 × 36 rays, scaled to the output aspect (about 2 300 rays). Pixel centres at the output size.
   - Targets: shell receivers of class `room` in the render scene: `collectBakeReceivers(scene).shellMeshes`
     (`bake/bakeReceivers.ts:80-133`; the render clones keep `userData.lightmapClass`). Emissive and transmissive meshes are
     already excluded there. A ray through a window hits nothing or a hidden outer mesh: no sample.
   - Occluders: the world AABB of every placed item and captured object group (`buildRenderScene`'s `itemGroups` /
     `capturedGroups`). A ray that meets an item box before the shell hit is dropped. This drops some valid samples; it never
     assigns an item's radiance to a wall.
   - Per kept sample: pixel index, albedo of the hit face's material (`color × mean linear map colour`, the bake's rule; export
     `meanLinearColorOfMap` from `buildRenderScene.ts:31`), and the world-area weight `t² · cos³α / max(|cos θ|, 0.2)`
     (α off-axis angle, θ incidence; the floor stops grazing samples from dominating).
   - Plain three `Raycaster` on the shell meshes only (low-poly; bounding spheres cull most). Do not build BVHs on the live
     geometries (three-mesh-bvh reorders indices in place; `renderTracer.ts:154-170`).
   - Output: plain typed arrays, no three objects. Passed to `startRender` as `night: { samples }`.
2. **Session** (pure, in `render/exposure.ts`): `shellKeyLux(hdr, samples)`:
   - L per sample = 3 × 3 box mean of the stored HDR (after `sanitizeHdr` and the firefly clamp, as `autoExposure` sees it).
   - `E_c = π·L_c / max(ρ_c, 0.08)` per channel, then Rec.709 luminance.
   - Weighted log-average with `LOG_DELTA`, after dropping samples under 1 % of the weighted mean (same rule as
     `forEachKeyTexel`).
   - Returns null when fewer than 32 samples remain or the key is ≤ `BLACK_LEVEL`.

### 3.3 Expected error against the bake (same room, same lights)

- Coverage: Render sees only the visible part of the shell. In a room with one central fixture, near and far walls differ
  by 2–3×. Expected key difference: about ±30 %.
- Gloss: Render keeps the floor's specular lobe. `π·L/ρ` then reads high on glossy parquet or tile: about +5–15 %.
- Texture: dividing a textured pixel by the texture's mean albedo biases the log-average low (Jensen): about −2…−5 %.
- Moon intensity (user value vs the bake's fixed 0.1) and web facts (curtains): below 1 lx, negligible next to fixtures.
- Combined: E within about ±30 %, so share within about ±20 % (`1.3^0.7 = 1.20`). That is about ±0.26 EV, about ±8–10
  sRGB codes at mid-grey. It fits S7-07a's acceptance (walls within ±20 sRGB).
- Risk: a view that sees almost no shell (a camera in front of a wardrobe) has too few samples. Then share = 1 (today's
  behaviour) and a dev-only console warning. See decision D4.

## 4. Question 2 — how the share combines with exposure

### 4.1 One law, one module

`render/exposure.ts` gets the law. Both paths import it (`atlasRasterizer.ts` may import this small pure module;
`bakeSession.ts` already does, `:27`):

```ts
export const NIGHT_REF_LUX = 150;
export const NIGHT_SHARE_EXPONENT = 0.7;
export const NIGHT_SHARE_MIN = 0.15;
export const NIGHT_SHARE_MAX = 1.6;
/** null for a non-finite or black key (≤ BLACK_LEVEL). */
export function nightShare(keyLux: number): number | null;
```

Remove `NIGHT_ADAPTATION` and `NIGHT_MIN_SHARE` from `atlasRasterizer.ts`.

### 4.2 Render

```
night exposure = min(MAX_AUTO_GAIN, 0.18 / L̄_image) × share × 2^EV
```

- `setImage` stores `{ hdr, auto, share }`. Share is 1 by day, when `night` is absent, and when `shellKeyLux` is null.
- `rgba` uses `exposureScale(auto · share, ev)`. The image's log-average then lands at `0.18·share`.
- The share is applied after the `MAX_AUTO_GAIN` cap. The cap only binds for log-averages under 0.0009 nits (a black
  image). A lit night is far from it: walls at 30 lx are about 7 nits, so auto ≈ 0.03–0.06.
- The EV clamp is unchanged. Total night range: `share · 2^EV` ∈ [0.0375, 6.4]. The LUT saturates at 16; nothing new.
- The share is recomputed for each preview and for the final image (about 2 300 samples: negligible next to the tone map).
- `RenderHandle` gets `exposureInfo(): { share: number; keyLux: number | null } | null` for tests and the owner check.

### 4.3 Baked camera: move the share from the texels to the camera (layout C, recommended)

Texels are stored at the day key at night too. The camera carries the whole share:

- `computeBakeExposure`: `k = BAKE_DISPLAY_TARGET / E_key` for **both** modes. `adaptation` = 1 by day,
  `nightShare(E_key)` at night, 0 for a black night. Its meaning becomes "the share the camera displays" (the field name
  stays, so manifests stay compatible).
- `bakedExposure`: `e = 0.18 · clamp(adaptation, 0, NIGHT_SHARE_MAX) / displayLogLuminance`. Unchanged otherwise. Because
  `displayLogLuminance` is now day-like at night, `e ≈ share · e_day`.
- Result in perspective modes: the room's displayed log-average lands at `0.18·share`, exactly as in Render (normalise,
  then multiply by the share).

Why not keep the share in the texels (layout T, the minimal change: new law + wider clamp)? Section 5 quantifies it. In
short, with the share in the texels:
- share 1.6 pushes the key to 3.2, close to the knee (4): a third of a bright room's texels are compressed, and clipping
  starts at 5.8× the key instead of 9.2×;
- share 0.15 stores the key at sRGB 54 and the reflection probe near its log knee (c = 0.05, `probeCodec.ts:26-27`);
- the residual display rig (0.085) becomes 28 % of the night key at share 0.15 (9 % today at the 0.5 floor). Nothing
  compensates it, so deep nights read about +0.35 EV too bright, and shadows are lifted more.

Layout C removes all three without touching H or the knee: the night texels have the day's distribution, precision and
rig ratio.

Consequences of layout C (decisions D1, D2):
- `TOP_DOWN` (Neutral rig, lightmap bound) shows the night at the day level. The legibility rig normalises edit views
  anyway, but today a baked `TOP_DOWN` night is 50–100 % of the day.
- The fixture glow gain must take the share into account (§6).

## 5. Question 3 — highlights and dark precision (H = 8, knee 4)

Model: stored display irradiance `x = k·E`, shoulder above 4, asymptote 8, 8-bit sRGB of `T(x)/8`. Byte ≥ 254 needs
`T ≥ 7.89`, i.e. `x ≥ 18.5`.

### 5.1 Layout T (share in texels)

| share | key x | key byte | knee / key | compressed from | 2× key | 4× key | clip (≥ 254) from |
|---|---|---|---|---|---|---|---|
| 0.15 | 0.30 | 54 | 13.3× | 13.3× key | linear | linear | 62× key |
| 0.5 (old floor) | 1.00 | 99 | 4× | 4× | linear | linear | 18.5× |
| 1.0 (day) | 2.00 | 137 | 2× | 2× | linear (188) | −18 % (233) | 9.2× |
| 1.6 | 3.20 | 170 | 1.25× | 1.25× | −9 % (221) | −41 % (249) | 5.8× |

Share of texels affected in a bright night room. Assumption: shell irradiance is log-normal around the key, σ_ln 0.5–0.9
(not measured; the owner measures with `tools/lightmap-stats` after deploy):

| σ_ln | > 1.25× key | > 2× | > 3× | > 5.8× (clip at 1.6) | > 9.2× (clip by day) |
|---|---|---|---|---|---|
| 0.5 | 33 % | 8 % | 1.4 % | 0.0 % | 0.0 % |
| 0.7 | 38 % | 16 % | 5.8 % | 0.6 % | 0.1 % |
| 0.9 | 40 % | 22 % | 11 % | 2.5 % | 0.7 % |

At share 1.6, a third or more of the texels sit on the shoulder (mildly) and clipping grows 4–6×. The room reads bright
but flat.

Making the knee relative to the displayed key (`knee = 2·key` = 6.4 at share 1.6) with H fixed at 8 is worse. The
shoulder span shrinks to 1.6, and clipping starts at 3.3× the key (2.3 % of texels at σ 0.7). Not recommended.

Dark precision at share 0.15 (one sRGB code step, relative to the stored value):

| share | at key | at 0.25× key | at 0.05× key |
|---|---|---|---|
| 1.0 | 1.6 % | 2.8 % | 5.5 % |
| 0.15 | 3.5 % | 6.1 % | 16 % |

On screen it is less: the key at share 0.15 displays at 0.027 before ACES (sRGB ≈ 35), and the ACES toe compresses
(slope about 0.21 near 0). One storage step is then under one display code. No visible banding is expected. The probe is
the weaker part: its log knee (c = 0.05) is near the night wall radiance (≈ 0.07) at share 0.15.

### 5.2 Layout C (share in camera)

Night texels use the day encoding: key at 2.0 (byte 137), knee at 2× key, clip from 9.2× key. Highlights roll off in ACES
on top, which is Render's behaviour. No change to H or the knee is needed.

At share 1.6 the camera multiplies by 1.6. A texel stored at the asymptote (8) displays at 1.21·e·8 before ACES. ACES is
already at 1 above about 16, so the visible highlight behaviour stays as S7-07a §9 item 7 accepted.

**Recommendation: layout C. Nothing else changes in the encoding.**

## 6. Question 4 — fixture glow and other "adaptation ≤ 1" assumptions

- Glow gain. Today `min(4, 1/e)` (`liveCamera.ts:21-22`). With layout C, `e = share · e₀` at night (`e₀` ≈ the day e). To keep
  the displayed glow as by day (Render's shades are 2000 nits and stay near white at night):
  `fixtureGlowGain(e, share) = min(FIXTURE_GLOW_GAIN_MAX, share / e) / share`. Displayed glow `1.21·e·gain` is then the
  same as by day. At share 0.15 the gain reaches about 13 (a float uniform; no precision issue).
  `BakedCamera` needs the share for the mode it shows. New export `bakedShare(manifest, mode)`: the clamped adaptation of
  the mode actually used (1 by day, and 1 when the night falls back to the day's e).
  - With layout T, `e` is about constant, so the glow needs no change.
- Every place that assumes adaptation ≤ 1:
  - `bake/bakedExposure.ts:26` `Math.min(1, adaptation)` → `Math.min(NIGHT_SHARE_MAX, adaptation)`.
  - `bake/bake.api.ts` `BakeTimeOfDayV2.adaptation` doc ("1 by day, the night factor at night").
  - `bake/atlasRasterizer.ts:292-300` `BakeExposure.adaptation` doc (`NIGHT_MIN_SHARE..1`).
  - Tests: `bakeSession.test.ts:231` (`≤ 1`), `bakedExposure.test.ts:43-44` ("clamps the adaptation to 1"),
    `atlasRasterizer.test.ts:137-143, 205-215` (old law, `NIGHT_MIN_SHARE`, "night at 600 lx = target").
  - Docs: S7-06 §2.2 (night formula, constants table, nit "night is not guaranteed darker than day"), S7-07a §5 and §9 items
    2 and 5 (bias: at night `e ≈ share · 0.18π/(2ρ̄)`).
- Not affected: the API (it checks only that the manifest is an object under 256 KB, `apps/api/src/rooms/design-bakes.service.ts:360-366`),
  the mobile app (no bake reader), white balance, `toneMapped = false` overlays, halos and the night window.
- `BAKE_K_MAX` (50): with layout C, `k = 2/E_key`, clamped below 0.04 lx. `adaptation` is recorded before the clamp and `e`
  divides by the measured `displayLogLuminance`, so the clamp is compensated (S7-07a §9 item 2 still holds).
- `e` bounds [0.02, 20]: with layout C, `e ≈ 0.4·share` ∈ [0.06, 0.64] for usual rooms. No new clamping.

## 7. Question 5 — black, unlit and broken nights

| Case | Bake | Baked camera | Render |
|---|---|---|---|
| No lit fixture (moon only) | Black lightmap, `adaptation = 0` (unchanged) | Day's e on black texels: black (unchanged) | Moonlit room, `E_key` ≈ 0.01–0.05 lx > black level → share 0.15: dim, not black (D5) |
| Nothing emits at all | Same | Same | Black image; auto 1, share 1: black (unchanged) |
| `E_key` NaN / ∞ / ≤ 1e-6 | `nightShare` → null → black path (`k = 1`, `adaptation = 0`) | Falls back to day e | Share 1 |
| Too few shell samples (< 32) | — | — | ~~Share 1, dev warning (D4)~~ Superseded by §11 S4: all diffuse hits, then the picture estimate `auto × share` (§13) |
| Non-finite sample L or albedo | — | — | Sample dropped (L) / albedo treated as 0.75, then `max(ρ, 0.08)` |
| Manifest night `adaptation` > 1.6 or garbage | — | Clamped to 1.6 / null → day e | — |
| Old v2 bake (made before this change) | Night texels at `2·share_old` | Shows the old law (no break) | — |

## 8. Question 6 — tests

Superseded in part by §11: the Render items below (share 1 on few samples, image-normalised night) follow S4 / B2. The tests
actually written are listed in §12 and §13.

Unit (vitest, GPU-free):
- `exposure.test.ts`:
  - `nightShare`: 30 → 0.324, 100 → 0.753, 150 → 1, 300 → 1.6 (cap), 10 → 0.15 (floor at 150·0.15^(1/0.7) ≈ 10 lx),
    0 / NaN / −1 / ∞ → null.
  - `shellKeyLux`: a uniform field (L, ρ) gives `π·L/ρ`; samples under 1 % of the mean are dropped; weights matter; fewer
    than 32 samples → null; black → null; NaN pixels do not poison the result.
  - Parity: the same irradiance field fed to `computeBakeExposure` (texels) and to `shellKeyLux` (samples with the same
    weights) gives the same key within 1e-9.
- `atlasRasterizer.test.ts`: night `k · E_key = BAKE_DISPLAY_TARGET`; `adaptation = nightShare(E_key)` incl. 1.6 at 600 lx
  and 0.15 at 1 lx; black night unchanged; day unchanged.
- `bakedExposure.test.ts`: `e = 0.18 · 1.6 / L` for adaptation 1.6; 3 → clamped to 1.6; night e with share 0.15 is 0.15× the
  e of the same field at share 1; `bakedShare` for day, night and the day fallback.
- `liveCamera` / `BakedCamera.test.tsx`: displayed glow `e·gain` is the same for day and for night at share 0.15 and 1.6;
  restore and no double scaling (existing tests kept).
- `renderSession.test.ts` (fake tracer):
  - night with samples: `rgba(0)` equals the day tone map at `auto · share`; EV applies on top;
  - no `night` option: output identical to today;
  - too few samples or black key: share 1;
  - previews and the final image each recompute the share; `exposureInfo()` reports it.
- `renderKeySamples.test.ts` (jsdom, three only): a box room with one wall, a camera inside: samples land on shell meshes
  only; a box item in front of the wall removes the samples behind it; a window opening gives no sample; hidden-class meshes
  give none; the albedo includes the map's mean; pixel indices follow "row 0 = top". Log the time for the S7-06 reference
  room (target ≤ 100 ms on desktop; D8).
- `bakeSession.test.ts`: night `adaptation` ≤ 1.6; night `displayExposure · keyIrradiance ≈ 2.0` when not clamped.

E2E: `light-walkthrough.spec.ts` keeps working (its fixture is a manifest). Add one assertion: a night fixture with
`adaptation: 1.6` gives `toneMappingExposure = 1.21 · 0.18 · 1.6 / L`.

Manual (owner, after deploy; WebGPU cannot run in this container):
1. Re-bake the reference room. One evening scene with a few lamps (expected 20–60 lx), one bright scene (several
   downlights, > 300 lx).
2. Night walkthrough vs night Render at EV 0, same view. Walls' mean sRGB within ±20. The dim room clearly darker than
   day; the bright room brighter than day.
3. Turn lamps off one by one, re-render: the picture darkens step by step (it did not before).
4. Record the Render night exposure and `manifest.night.keyIrradiance` for both rooms. The two keys should agree within
   about ±30 %. On the deployed site, open the browser console while the Render view is open and run
   `__renodaRender.exposureInfo()`. Each final picture also logs one line starting with
   `[renoda render] exposure (dev aid)`, giving mode, source, share, keyLux (E_key), shellLuminance (L̄_shell) and samples.
5. `tools/lightmap-stats` on the night shell: clipped share about the same as the day shell's (layout C).
6. Lamp shades still read near white at night in both views.

## 9. Bake signature

Not needed. Recommendation: do not bump `BAKE_SIGNATURE_VERSION` (3, `packages/scene-engine/src/bakeSignature.ts:13-17`).
- Version 3 is not deployed. Live bakes are v1 at version 2, and turn stale with 3 anyway.
- A v2 bake made before this change still binds and shows the old night law. Nothing breaks (§7). Only local or e2e test bakes
  can be in that state, and the owner re-bakes after deploy.
- The signature payload is shared with `apps/mobile`, so a bump is a cross-app change for no gain.
- If the architect wants old dev bakes to read as stale during review, bump to 4 in the same commit. Live is unaffected.

## 10. Question 7 — files and estimate

Change:
- `apps/web/src/editor/render/exposure.ts`: `nightShare`, constants, `shellKeyLux`.
- `apps/web/src/editor/render/renderKeySamples.ts` (new): prepare-time ray grid.
- `apps/web/src/editor/render/buildRenderScene.ts`: export `meanLinearColorOfMap`; expose item/captured group boxes (or
  the groups) and `report.exteriorMode`.
- `apps/web/src/editor/render/renderPrepare.ts`: compute samples at night; add them to `Prepared`.
- `apps/web/src/editor/render/RenderView.tsx`: pass `night` to `startRender` (`defaultServices.start`, `:53-66`).
- `apps/web/src/editor/render/renderSession.ts`: `night` option, share in `setImage`, `rgba`, `exposureInfo()`.
- `apps/web/src/editor/bake/atlasRasterizer.ts`: new law via `nightShare`; night `k` at the day target (layout C); docs; remove
  old constants.
- `apps/web/src/editor/bake/bakedExposure.ts`: clamp to `NIGHT_SHARE_MAX`; `bakedShare`.
- `apps/web/src/editor/bake/bake.api.ts`: `adaptation` doc.
- `apps/web/src/editor/three/liveCamera.ts`, `three/BakedCamera.tsx`: share-aware glow gain.
- Tests listed in §8; `apps/web/e2e/light-walkthrough.spec.ts` (one assertion).
- Docs: `S7-07-walkthrough-quality-plan.md` (3b: law decided, link here), `S7-07a-walkthrough-render-camera.md` (§5, §9
  items 2, 5, 6; §10 3b), `S7-06-bake-exposure-and-atlas.md` (§2.2).

Not changed: `three/Lights.tsx`, `three/displayRig.ts`, H, knee, the API, the signature, mobile.

Estimate (implementation + tests, one developer): bake and baked camera 0.5 day; Render key samples and session 1.5 days;
docs and e2e 0.5 day. **About 2.5 days**, plus review rounds.

## 11. Decisions for the architect

- **D1. Where the bake's share lives.** Layout C: texels at the day key, camera carries the share (recommended, §4.3, §5). Layout T: share
  in the texels (smaller diff; costs highlight compression at 1.6, a 28 % rig residual and coarse probe at 0.15).
- **D2. `TOP_DOWN` at night under layout C.** The baked plan view shows the night at the day level (Neutral rig). Accept (edit
  views are legibility views), or keep a texel darkening only for `TOP_DOWN` (needs a second night encoding; not recommended).
- **D3. Render key source.** Own measured key always (recommended), or prefer a current bake's `keyIrradiance` when one is
  applied. The second gives an exact share match but makes Render depend on bake freshness. Revisit only if the owner's check
  shows more than ±20 sRGB between the views.
- **D4. Few samples.** Minimum 32 samples; fallback share 1 (today's behaviour). Alternatives: the share floor 0.15, or a
  current bake's key.
- **D5. Moon-only night.** Render shows a dim moonlit room (share 0.15); the bake shows black (`nightHasLitFixtures` false,
  existing behaviour). Accept, or make Render black too when no fixture is lit.
- **D6. Sample weights.** World-area weights with an incidence floor of 0.2 (closest to the bake's per-texel area), or plain
  screen weights (simpler, more weight on near surfaces).
- **D7. Glow.** Keep the displayed glow constant at night (recommended; matches Render's 2000-nit shades), or let it follow
  the share.
- **D8. Raycast speed.** Plain `Raycaster` on shell meshes. If the reference room takes more than 100 ms, use
  three-mesh-bvh `MeshBVH` on clones of the shell geometries (never the live ones). Check the chunk the module lands in.
- **D9. Field name.** Keep `adaptation` in the manifest (recommended; compatible) with the new meaning "displayed share",
  or rename to `share` while v2 is still undeployed.
- **D10. Signature.** No bump (recommended, §9), or bump to 4 to stale old dev bakes.
- **D11. Residual rig under layout T only.** If layout T is chosen, scale the lightmap-mode residual (0.08 base, 0.15 key) by
  `min(1, share)` at night, or accept the lift at deep nights.

## 11. Architect review (2026-12-14): approve with changes. These decisions override §1–§10

Blockers, adopted:
- **B1 / D13. Overlays under the share.** The night sky card (`WindowNightSky.tsx`) and the LED wash (`ledLook.ts`) are
  drawn with `toneMapped = false` and ignore the camera exposure. While `BakedCamera` is active they are multiplied by
  `min(1, share)`: they stand for scene light. Halos and lamp glow stay constant (they are glow). §6 "not affected" is wrong
  and is replaced by this. The LED wash drawn on top of a lightmap that already holds the LED light (double count) is a
  pre-existing bug, filed separately.
- **B2 / D12. Render night normalisation by shell samples.** At night Render uses
  `exposure = 0.18 · share / L̄_shell · 2^EV`, with L̄_shell the weighted log-average radiance of the shell samples (the bake
  camera's own `displayLogLuminance` definition). This keeps a dark night window from cancelling the law. Fallback when
  samples are too few: see S4. Day is unchanged.

Should-fix, adopted:
- **S1.** The key samples are cast inside the tracer chunk after `build`, on the path tracer's per-geometry `MeshBVH`
  (first hit over all meshes: exact occlusion, glass drops the sample, hidden shell meshes occlude). Pure-three casting
  in `render/renderKeySamples.ts`; optional `TracerApi.keySamples?(grid)` returns typed arrays (session stays three-free).
- **S2.** Albedo at the hit UV from a downsampled map (~128², texture transform honoured); otherwise report the checker bias
  as a measured limit.
- **S3.** Drop samples with metalness > 0.5, roughness < 0.25 or clearcoat > 0.5 (unless too few remain).
- **S4 / D4.** Minimum 32 shell samples. Fallback chain: all opaque diffuse hits → the image estimate (`auto × share`).
  Never silently share 1. `exposureInfo()` reports the source, sample count and L̄_shell.
- **S5 / D6.** World-area weights, incidence floor 0.2, per-sample weight capped at 8× the median.
- **S6.** `NIGHT_REF_LUX` has one definition (shared `nightShare` in `render/exposure.ts`).
- **S7.** Render's night comes from the scene's daylight mode, not the bake toggle; documented and tested. The baked snapshot
  follows the bake toggle (existing mismatch, documented).
- **S8.** §9 corrected: `apps/mobile` has no bake code; the signature is web-only. No bump (D10).

Other decisions: D1 layout C; D2 TOP_DOWN at day level (legibility view, owner informed); D3 Render's own key always;
D5 Render applies the law literally on moon-only nights (dim), the walkthrough stays black (owner question); D7 glow
constant; D8 moot (tracer BVH; Render is refused on phones, `gpuCapability.ts:158`); D9 keep `adaptation`; D11 moot.

**Split:** Part A (bake/walkthrough: shared `nightShare`, layout C, `bakedExposure` clamp to 1.6, share-aware glow,
overlays, tests, docs; ~1–1.5 days). Part B (Render: key samples, tracer hook, `shellKeyLux`, shell-normalised night,
`exposureInfo`, tests; ~2–2.5 days). Reviewed separately, deployed together. Estimate revised to 3.5–4.5 days.

## 12. Part A implementation notes (2026-12-14; committed 6030e179, review fixes in the working tree)

- `render/exposure.ts`: `NIGHT_REF_LUX`, `NIGHT_SHARE_EXPONENT`, `NIGHT_SHARE_MIN`, `NIGHT_SHARE_MAX`, `nightShare` (null for a
  black or non-finite key). `NIGHT_ADAPTATION`, `NIGHT_MIN_SHARE` and the second `NIGHT_REF_LUX` are gone from
  `atlasRasterizer.ts`.
- `computeBakeExposure`: `k = BAKE_DISPLAY_TARGET / E_key` for both times of day; `adaptation` = 1 by day, `nightShare(E_key)`
  at night, 0 when black. `displayLogLuminance` needs no change (it reads k), so the night value is day-like.
- `bakedExposure.ts`: `bakedCamera(manifest, mode)` returns `{ exposure, share }`; the day share is clamped to 1, the night's
  to `NIGHT_SHARE_MAX`. `bakedExposure` / `bakedShare` read it. A black or missing night falls back to the day (share 1).
- `liveCamera.ts`: `fixtureGlowGain(e, share)`; `bakedOverlayScale(share) = min(1, share)`; the store's `overlayScale`
  (1 outside the baked camera, reset with the camera). `BakedCamera` writes it with the exposure (no recompile).
- Overlays (D13): `WindowNightSky` scales its material colour; `SkylightSkyCard` (the skylight's outside sky, darkened at
  MOON) passes white or its flat `mid` colour times `min(1, scale)` through its declarative `color` prop (an imperative change
  would be reset by the prop); `WallTreatmentZone` scales the wash colour through `setLedWashScale` (the opacity stays the
  fades'). Halos and the downlight disc are unchanged. Mount tests: `WindowNightSky.mount.test.tsx`,
  `skylight/SkylightSkyCard.mount.test.tsx`, `WallTreatmentZone.mount.test.tsx` (a new wash material after a preset change
  starts scaled).
- Limits found while implementing (not changed):
  - The night sky card mounts only when the scene's exterior is MOON. The bake view toggle alone (night on a SUN scene) shows
    no card and keeps the day wash opacity (existing behaviour).
  - The LED strip diffuser (`createLedMaterial`, emissive) and the storage carcass glow (`ledGlow.ts`) are tone-mapped
    materials, not fixture glow: they follow `e` and dim with the share at night. Raise with the owner if a lit LED strip
    should stay as bright as lamp shades.
  - The LED wash on top of a lightmap that already holds the LED light (double count) is the separate ticket.

**Owner answer (2026-12-14), D5:** with every lamp off at night the baked walkthrough stays black (no moon-only night bake);
Render applies the law literally (dim moonlit room at share 0.15). The two views differ only in this case, by decision.

## 13. Part B implementation notes (2026-12-14; committed 980cddb8, review fixes follow in the working tree)

- `render/exposure.ts` (pure, GPU-free):
  - Key grid: `KEY_GRID_LONG` / `KEY_GRID_SHORT` give 64 × 36, swapped for a portrait picture. `keySampleGrid` and
    `keyGridPixel` place one ray per cell, through the output pixel at the cell centre; row 0 = top.
  - Shared guards with the bake: `MIN_KEY_SAMPLES` = 32, `KEY_ALBEDO_FLOOR` = 0.08, `KEY_OCCLUDED_SHARE` = 0.01,
    `KEY_FALLBACK_ALBEDO` = 0.75. A test asserts they and `LOG_DELTA` / `BLACK_LEVEL` equal the bake's constants.
  - `KEY_WEIGHT_CAP` = 8 and `cappedKeyWeights`: each weight is capped at 8 × the median of the samples in use (S5).
  - `keySampleIndices` and `KEY_SAMPLE_SETS` (S3 / S4), tried in this order:
    - `shell` = shell samples without the glossy ones;
    - `shell-glossy` = every shell sample;
    - `hits` = every diffuse hit.
    The glossy relaxation is decided after the occlusion drop (review): `shell-glossy` is used when `shell` keeps fewer
    than 32.
  - `shellKeyLux` returns E_key and L̄_shell:
    - L is a 3 × 3 box mean of the stored picture (sanitised, firefly-clamped for previews);
    - `E = π·L/max(ρ, 0.08)` per channel, then luminance;
    - the bake's 1 % occlusion floor, then weighted log-averages;
    - null below 32 kept samples or for a black key.
  - `pictureExposure`:
    - day = `autoExposure`, unchanged;
    - night = `min(MAX_AUTO_GAIN, 0.18 · nightShare(E_key) / L̄)` from the first set that measures a key;
    - else the picture estimate `auto · nightShare(π · L̄_image / KEY_IMAGE_ALBEDO)`, with `KEY_IMAGE_ALBEDO` = 0.5;
    - a black picture keeps share 1 with source `black`.
  - `ExposureInfo` reports mode, source, base exposure, share, sample count, E_key and L̄_shell.
- `render/renderKeySamples.ts` (`castKeySamples`) is pure three:
  - First hit over every visible mesh, with a box pre-test per mesh. The bounds are recomputed each time, because a copied box
    may be stale.
  - Instanced meshes (storage fills): bounded over their instances and cast with three's own `InstancedMesh.raycast`, per
    instance. Skinned meshes: no box pre-test, three's own raycast. Neither goes through the injected BVH raycast (review:
    it ignored instance matrices, so books in front of a wall gave wall samples).
  - A transmissive or emitting first hit drops the sample. A hidden shell surface or any non-receiver occludes and gives no
    sample.
  - Kept: room shell receivers, flagged `KEY_SAMPLE_SHELL`, and item receivers. `KEY_SAMPLE_GLOSSY` marks metalness > 0.5,
    roughness < 0.25 or clearcoat > 0.5.
  - Albedo = colour × the map at the hit UV, read from a ≤ 128² copy. Repeat, offset, rotation, wrapping and flipY are
    honoured, and sRGB maps are decoded. These maps count as white (colour only): compressed, half-float, no 2D canvas,
    cross-origin.
  - Weight = `t²·cos³α / max(|cos θ|, 0.2)`.
  - It does not import three-mesh-bvh, so the import-graph rule holds. The raycast is injected.
- Tracer hook:
  - `TracerApi.keySamples?(grid)` is optional.
  - `renderTracer.ts` implements it after `build`, on the scene and the per-geometry `MeshBVH` that `setScene` built. It calls
    `acceleratedRaycast` per mesh and patches no prototype.
- Session (`renderSession.ts`):
  - The `night` option (from `Prepared.night`) casts the rays once, after `build`.
  - Every preview and the final picture recompute `pictureExposure`.
  - `rgba` / `png` use `exposureScale(info.exposure, ev)`, so the slider and the export carry the share.
  - The new `exposureInfo()` reports it.
  - A tracer without the hook, or with a failing cast, uses the picture estimate.
- `renderPrepare.ts`: `night = renderLighting(...).daylight.mode === 'MOON'`, i.e. the scene's daylight mode. The bake view
  toggle plays no part (S7). `RenderView` passes it to `startRender`.
- Measured: jsdom, plain three raycast, the live-kit room at 1280 × 720 → 2 304 rays, 2 174 samples, about 66 ms. The tracer's
  BVH path should be faster; it is not measured, because WebGPU cannot run here.
- Console readout (owner-approved dev aid, review): `renderDevReadout.ts`.
  - While the Render view is open, in any build including production, `__renodaRender.exposureInfo()` in the browser console
    returns the current picture's `ExposureInfo`. It returns null before the first picture.
  - The global is removed when the view closes.
  - Each final picture logs one `console.info` line, `[renoda render] exposure (dev aid)`, with mode, source, share, keyLux,
    shellLuminance, samples and exposure. Previews log nothing. Nothing changes on screen.
- Limits:
  - The canvas downscale of an image map averages in sRGB, a small bias on strongly patterned maps.
  - Known differences from the tracer:
    - alpha cutouts (`alphaTest`, mapped alpha) and opacity-0 surfaces still occlude;
    - vertex colours and `instanceColor` are not in the albedo;
    - metalness 0.1–0.5 counts as diffuse (only > 0.5 is glossy);
    - `BatchedMesh` is not handled separately.
  - A real WebGPU render (BVH raycast inside the chunk, bake/Render agreement within ±20 sRGB) is unverified until the
    owner's manual check.
