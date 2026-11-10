# CV2-20 S0 report: map-only SpotLight cookie spike

Date 2026-11-10. Spec `CV2-20-spot-optics.md` rev 4 (14.4, 14.14.7, 14.15). Branch `feat/cv2-20-spot-optics`. three 0.186.0 (REVISION 186).
Throwaway code in `tools/cv220-spike/` (`spike.mjs`, `index.html`, `serve.mjs`, `cv220-spike.spec.ts`, `playwright.config.ts`, `build-phone.mjs`, generated `phone.html`); delete after this report. Raw numbers: `tools/cv220-spike/results/<project>/result.json`. Pictures: `docs/tasks/catalog/CV2-20-S0-evidence/`.

## Verdict

**S0 passes on desktop Chromium (Apple M4 Pro, Metal) and WebKit with the iPhone 15 profile (Apple GPU, Metal), with two corrections that 20b must carry** (a below-the-light blind zone fixed by `shadow.camera.near`, and a hard sampler ceiling that makes `COOKIE_SLOTS` at most 3 on 16-unit GPUs). **A real phone has not been measured yet:** the iPhone profile is the Mac's Apple GPU through WebKit, not an A-series GPU, and no Android device was available. Real-phone numbers need `tools/cv220-spike/phone.html` (see the last section). The spec's S0 gate for 20a1 (the oval and wash approach works with no `castShadow`) is met on the two engines tested; frame cost and Android remain open.

## Method

- Scene: Lambert floor or wall, one `SpotLight` at 2.58 m, `decay 2`, `NoToneMapping`, linear float render target (read back with `readRenderTargetPixels`, no sRGB or quantisation). No `castShadow`, `map` only.
- Cookies: procedural 64x64 RGBA8 `DataTexture` (`NoColorSpace`, linear filter, no mipmaps, clamp), exactly 14.3. Oval: white ellipse, long semi-axis = full width, short = 0.5, edge softness 0.12. Wash: column weight `min(1, E_target / E_raw(v))`, `E_target` = `E_raw` at 1.5 m below the light.
- Measurement is a ratio image: cookie render divided by a reference render with a **white 1x1 map on the same light** (so the shader program is identical and only the cookie differs). Mask = ratio >= 0.5 inside the cone footprint, ellipse from second moments.
- Oval orientation: target offset 1e-3 m horizontally, `(zx, zz) = (-d.z, d.x)` for long-axis direction `d = (cos yaw, 0, -sin yaw)`. This makes Matrix4.lookAt's u axis `(zz, 0, -zx) = d`.
- Wash: wall 0.5 m and 0.9 m from the light, aim at the foot of the perpendicular at half the light height (aim tilt 21.2 deg and 34.9 deg), cone half-angle by 6.4 (45.2 deg and 42.6 deg), penumbra 0.5. The whole rig (wall, light, camera) is rotated about world Y by 0, 90, 180 deg. Expected weight is the texture sampled bilinearly at the point's projected v.
- Automated by `cv220-spike.spec.ts` (Playwright 1.63, two projects). Run: `node serve.mjs 5480` then the spec (it starts the server itself). Port 5480 only; no repo server, DB or production file touched.

## Results (identical on both engines to three digits)

| Criterion (14.4) | Measured | Result |
|---|---|---|
| Oval axis ratio 2:1 +-15 % at yaw 0, 45, 90 (135 added) | 1.997, 1.999, 1.997, 1.999 (0.0 to 0.2 % off) | PASS |
| Oval long axis follows the yaw with the 1e-3 m offset | 0.0 deg error at 0, 45, 90, 135 (principal axis vs d) | PASS |
| Same with beam 90 (half-angle 45) | ratio 1.999, 45 deg | PASS |
| Oval, plain (no map) and white-pad lights in ONE scene, one program | oval 2.00, plain 1.001, pad 1.001; oval axis 134.95 deg for yaw 45 | PASS |
| Wash gradient follows world up with a tilted aim | max weight error 0.004 (wall 0.5 m), 0.006 (0.9 m), identical at world yaw 0, 90, 180; left/right asymmetry <= 0.86 % | PASS |
| No recompile after the first frame | program set unchanged over 8 steps: padded map swap white -> oval, yaw/target offset, angle, penumbra, intensity, colour, a map-less light's angle and intensity | PASS |
| Picking OVAL after warm-up compiles nothing | programs 20 -> 20 after mounting the K padded maps (compileAsync) then swapping in the oval | PASS |
| Frame time recorded | see below | recorded |

Notes on the numbers:

- The half-max contour of the soft edge is at 0.94 of the nominal radius, so the measured semi-axes are 1.40 and 0.70 m against the nominal 1.49 and 0.745 m (beam 60, h 2.58). Ratio and orientation are unaffected; for a pool of exact nominal size scale the texture edge (or accept 6 % smaller).
- With `eps = 0` (target straight below, no offset) three's lookAt degenerate branch still gave the u axis along world X (long axis 0 deg) in this engine; the offset is what makes other yaws deterministic and was required for yaw 45/90/135 (measured with the offset).
- Wash profile, E(2.0 m below) / E(0.5 m below): plain cone 0.045 (the top is 22x brighter than the bottom), with the cookie 0.45 (wall 0.5 m); wall 0.9 m: 0.10 plain, 0.56 with the cookie. The clamp at `E_target` leaves a visible kink where `min(1, ...)` starts to clip (see `wash-w0.5-yaw90.png`). 20b should use a smooth roll-off instead of the hard `min`.

## Findings that change the spec

1. **Blind zone: lights ignore the cookie for points closer than `shadow.camera.near` along the aim axis.** `inSpotLightMap` also tests the z of the light-space coordinate, and the shadow camera's near plane is 0.5 by default. With a wash aimed at a wall 0.5 m away, the wall point 0.25 m below the light (depth 0.41 m along the aim axis) was lit unmasked: weight 1.00 instead of 0.044 (error 0.96, `washDefaultNear` in the JSON). Setting `light.shadow.camera.near = 0.05` fixes it (error 0.004). 20b must set this on every map-carrying spot (the engine already rebuilds the light each frame; it is a constant). Consequence for 6.4: the example wall 0.5 m away is exactly the case that breaks, so this is not an edge case.
2. **Texture-unit ceiling, measured (14.3).** Heaviest material tested: `MeshPhysicalMaterial` with map, normal, roughness, metalness, ao maps, `scene.environment` (PMREM), sun shadow map, lamp point-light shadow map (cube shadow sampler), two RectAreaLights (LTC), 6 spot lights, K spot maps. Samplers in the floor program: **11 + K** (`map, aoMap, envMap, ltc_1, ltc_2, dfgLUT, directionalShadowMap, pointShadowMap, normalMap, roughnessMap, metalnessMap` + `spotLightMap[K]`). `dfgLUT` is new in r186 and takes a unit. Both Apple GPU targets expose `MAX_TEXTURE_IMAGE_UNITS = 16` and `MAX_VARYING_VECTORS = 30`. Results: K = 0..5 link (K = 5 uses all 16), **K = 6 fails to link** ("FRAGMENT shader texture image units count exceeds MAX_TEXTURE_IMAGE_UNITS(16)"; three only logs a generic `VALIDATE_STATUS false`, and the render is silently black for that material). Keeping 2 units spare (14.3) means **K <= 3 on a 16-unit device, with this material set**; a material with one more map (clearcoat, emissive, transmission) or a second shadowed light loses one more. `COOKIE_SLOTS` should therefore be 2 on touch (the spec's initial guess) and may be 3 on desktop-class GPUs only where `maxTextures` is >= 24 (Chromium SwiftShader reports 32, but that is software). 20b should read `gl.capabilities.maxTextures` and subtract the measured sampler count of the heaviest compiled program rather than hard-code it. `numSpotLightCoords` equals K as predicted (`vSpotLightCoord[ K ]`); all programs that linked stayed within `MAX_VARYING_VECTORS = 30` (a per-program varying row count is not available without a driver query, so only link success is evidenced).
3. **Link failures are silent.** A material that exceeds the unit budget renders nothing and three only logs to the console. 20b needs a guard: after warm-up, check `LINK_STATUS` of every program (as the spike does) and fall back to K = 0 (cones only) when it fails.
4. **Adding a map to a previously map-less light recompiles** (programs 11 -> 14, 36 to 39 ms warm cache, about 0.9 to 1.2 s cold on Metal, 1.5 to 3 s on SwiftShader). The padded-K design avoids it: once the K padded maps exist, every later swap is free. The spike confirms 14.3 as written.
5. `compileAsync` returned in about 20 ms on both engines even though `KHR_parallel_shader_compile` is not exposed in headless Chromium; the work then lands in the next frame (about 2 s on SwiftShader). Do not rely on warm-up hiding the cost where the extension is missing; check `renderer.extensions.has('KHR_parallel_shader_compile')`.

## Frame time (recorded, not a phone number)

Desktop and the iPhone profile both run on the Mac's Apple GPU, so these only bound the relative cost of cookies:

| Setup | K = 0 | K = 2 | K = 3 |
|---|---|---|---|
| Budget scene at 786x1318 (iPhone profile, dpr 3 capped to 2), ms/frame | 1.1 | 1.1 | 1.1 |
| Stress at 1170x2532, ms/frame (6 spots, sun + lamp shadows, 2 area lights, env) | 2.67 | 2.83 | 2.83 |
| Chromium Metal at 390x700, ms/frame | 0.79 | 0.47 | 0.43 (noise: no K trend) |

Cookie cost on a desktop-class Apple GPU is about 6 % at K = 2..3 in the 1170x2532 stress pass (2.67 to 2.83 ms). Software rendering (SwiftShader, headless default) gave 30 to 36 ms per frame at 390x700 with no usable K trend and is not a GPU measurement. A phone GPU is typically several times slower, so the absolute figures must come from `phone.html`.

## What is not covered

- No real iPhone or Android device was run. Android Chrome in particular (Mali, Adreno; unit counts of 16, varyings 15..31, no float colour buffer on some devices) is untested. The page falls back from float to half-float to 8-bit render targets automatically and reports which one it used.
- The wash kink and the 0.94 edge factor are visual details for 20b, not S0 failures.
- Only exact-offset yaw was tested for the oval (no tilted aim for ovals; 6.3 uses a vertical aim).

## Blocks for 20a1 and 20b

- **20a1: nothing blocks.** The schema shape (`cookie: 'none' | 'oval' | 'wash'`, no `castShadow` fallback) can freeze as specified. Keep the `COOKIE_SLOTS` value out of the schema.
- **20b needs these three changes to the spec text:** (a) `shadow.camera.near = 0.05` on every map-carrying spot (finding 1); (b) `COOKIE_SLOTS = 2` on touch, derived from the measured sampler count of the heaviest compiled program and `maxTextures`, with a `LINK_STATUS` guard that falls back to cones (findings 2, 3); (c) smooth wash roll-off instead of the hard `min(1, E_target / E_raw)` clamp.
- **Gate still open before 20b ships:** one real iOS Safari and one Android Chrome run of `phone.html` (the page must show K <= 3 linking and frame times). 20a1/20a2 are independent of that.

## phone.html

`tools/cv220-spike/phone.html`: one self-contained file, inline JS, three from `https://cdn.jsdelivr.net/npm/three@0.186.0/` (exact version, build and examples/jsm via an import map). It needs network for the CDN only. Open it, tap Run (about 5 to 60 s depending on shader compile), screenshot the result table or tap Copy JSON. It performs the same checks as the Playwright spec plus the K = 0..6 link and sampler table and the 1170x2532 frame-time pass; no data leaves the device. Regenerate with `node tools/cv220-spike/build-phone.mjs` after any change to `spike.mjs`. Verified loading from `file://` in Playwright WebKit (iPhone 15 profile) and Chromium (Metal): all six criteria PASS.

## Addendum: first real-Safari run (owner, Safari 27.2 on a Mac, artifact iframe, dpr 2, 1512x982)

That run was INVALID, not a failure: every GL limit and the renderer string read back null, every pixel read back 0 (oval ratio exactly 1, wash 0), every program counted as a link failure, all frame times 0 ms. That is a lost WebGL context.

Diagnosis from the code:
- `env.glRenderer` and all limits are read right after the context is created and the read-back probe (a 4x4 float render target) has run, and they were already null. `maxTextures` 16 and `rtMode float` come from three at construction and from the probe, so the context was alive during the probe and dead before the first test stage. The oval stage therefore ran against a dead context: `readPixels` leaves the zeroed buffer, `ref` is 0 everywhere, so the "footprint" is the whole image and `q = NaN` never fails `q < 0.5`, which is why `mask == foot` and the ratio is exactly 1.
- The 3024x1628 budget canvas (window.innerWidth x innerHeight x dpr 2) is a real defect in the old page, but it is built only in the budget stage, after the dead oval stage, so it cannot be the first cause. The first cause is not determinable from the captured JSON; candidates are a GPU-process reset or WebGL context limit in that Safari/iframe, or the offscreen (`left:-9999px`) canvas being dropped.
- Playwright WebKit (iPhone-less, 1512x982 window, dpr 2, iframe `sandbox="allow-scripts"` via `srcdoc`) does NOT reproduce it: all six criteria pass, no context loss. That WebKit is the Playwright build, not Safari 27.2.

Changes (spike.mjs, build-phone.mjs, phone.html):
- `webglcontextlost` / `webglcontextrestored` are recorded with the stage name (`preventDefault` so a restore is possible). A live red banner appears on the event.
- Every stage ends with a health check (`isContextLost()`, null `getParameter`, a float render-and-read-back probe). If it fails, that stage's numbers are discarded, later stages are skipped, and every criterion that lacks data shows INVALID (amber) instead of PASS or FAIL; the red banner reads "WebGL context lost at <stage>" with the reason and events.
- A context that dies during the initial probe is retried up to twice on a fresh canvas with the offending render-target type skipped; the attempts are listed in the page and the JSON.
- The budget canvas is fixed at at most 600x1300 CSS px and at most 1170x2532 device px whatever the window size (the iframe run now reports 1170x1755). The helper canvas is a 2x2 px visible element instead of off-screen.
- Verified: normal run in the sandboxed iframe (all PASS), forced `WEBGL_lose_context` during the budget stage (stages up to warmup valid, budget and stress INVALID, banner shown) and during the oval stage (everything INVALID, banner "lost at oval yaw").

## Real-device results (owner, phone.html v2, inside the claude.ai artifact iframe)

Both runs are valid: no context events, no INVALID stage, all six criteria PASS.

| | Mac Safari 27.2 | iPhone, Safari 27.2 Mobile (iOS 18.7 UA) |
|---|---|---|
| GPU, dpr, screen | Apple GPU, dpr 2, 1512x982 | Apple GPU, dpr 3, 402x874 |
| Texture units / varyings | 16 / 30 | 16 / 31 |
| Oval axis ratio, axis error | pass | 1.997 to 1.999, 0.0 deg |
| Wash max weight error | pass | 0.006 (with default `shadow.camera.near` 0.5 the point 0.25 m below the light is unmasked: error 0.956, which confirms the `near = 0.05` fix) |
| Max K that links | 5 (K = 6: "FRAGMENT shader texture image units count exceeds MAX_TEXTURE_IMAGE_UNITS(16)") | 5 (same K = 6 error) |
| Samplers in the heaviest program | K0 = 11 ... K5 = 16 | same |
| First frame with K = 2 maps (sync compile) | 57 ms | **2695 ms** |
| Adding a map to an unmapped light (11 -> 14 programs) | 41 ms | **2609 ms** |
| Budget compile ms | not noted | K1 2642, K4 2666, K5 2663 (K0 68, K2 85, K3 80: cache hits of earlier program sets) |
| `compileAsync` warm-up, then first frame, then picking OVAL | 23 ms, 3 ms, compiles nothing | 33 ms, 5 ms, compiles nothing |
| Budget frame time (K 0..5, canvas 1170x1587 Mac / 804x1250 iPhone) | about 1.7 to 1.8 ms | about 2.3 to 3.1 ms |
| Stress 1170x2532 (6 spots, sun + lamp shadows, 2 area lights, env): K0 / K2 / K3 | 2.67 / 2.83 / 2.83 ms | 9.2 (max 14.3) / 15.0 (max 20.3) / 13.5 (max 14.8) ms |

What this settles:

1. **`COOKIE_SLOTS`: touch 2, desktop 3 is confirmed with headroom.** Every K up to 5 links on a 16-unit Apple GPU and K = 6 fails the same way on desktop and on the phone, so K = 3 keeps the 2 spare units required by 14.3. The unit budget is the same on the iPhone as on the Mac (16 units, same failure message).
2. **A synchronous shader compile costs about 2.6 to 2.7 s per new program set on the iPhone** (first frame with K = 2 maps 2695 ms, adding a map to an unmapped light 2609 ms, uncached budget sets 2642 to 2666 ms), against 40 to 60 ms on the Mac. Any change of the spot-map count that is not pre-compiled freezes the iPhone for about 2.6 s.
3. **The async warm-up works on iPhone:** `compileAsync` returned in 33 ms, the next frame took 5 ms, and picking OVAL afterwards compiled nothing. This corrects finding 5 above (written from headless desktop, where `KHR_parallel_shader_compile` was missing): where the extension exists, warm-up does hide the cost; the guard `renderer.extensions.has('KHR_parallel_shader_compile')` stays, with the padded maps mounted from the first frame as the fallback.
4. **Cookie frame cost on the iPhone at 1170x2532 is visible:** 9.2 ms at K = 0, 15.0 ms at K = 2, 13.5 ms at K = 3 (the K = 2 and K = 3 figures are within the batch noise of each other, so the cost is roughly +4 to +6 ms for the first mapped lights, not per light). Budget the optics for that, and keep a scene with no cookie light at K = 0 (no map, no cost).

Hard 20b acceptance added by these results:
- **No frame longer than 100 ms on an iPhone when the user chooses an optic** (including the first OVAL or WASH in a room that had none). Implementation routes: mount the K padded maps from the first frame of any scene whose lights can take a cookie, or run `compileAsync` for the padded program set before the first switch; never add a map to an unmapped light at pick time. Verify on a real iPhone with the long-task observer and by timing the render after the pick.
- `LINK_STATUS` guard and the `near = 0.05` setting stay as listed above.

Still untested: Android (Mali, Adreno), where unit counts, float colour-buffer support and compile times differ. The gate for 20b shipping remains one Android Chrome run of `phone.html` plus the iPhone acceptance above.
