# S1-03 — Display lighting (Işık-1)

Status: in-progress (architect review 1 folded in; owner approved L1-L5 as recommended and the 57-A override, 2026-12-08)

Source: `~/projects/handoffs/01-cekim-hazirligi/HANDOFF.md` §3; ClickUp "Işık-1. Görüntüleme ışığı"
https://app.clickup.com/t/z8tj1j71zf (parent https://app.clickup.com/t/z8tj1j71zb); closes
https://app.clickup.com/t/z8tj1j2w6m. Owner decision (handoff): by default lights exist for **legibility**, not realism;
real light comes later from a bake (Işık-3…5, session S7, starts after this is merged).
Short forms: `L` = `apps/web/src/editor/three/Lights.tsx`, `SE` = `packages/scene-engine/src/lighting.ts`.

## 1. Today (verified 2026-12-08)

- Live editor lights, all in `L`: one directional sun/moon with a 2048 (desktop) / 512 (touch) shadow map; an ambient
  light at 0.15 (day) / 0.07 (MOON) (`SE:1176-1183`); up to 4 / 2 window-fill RectAreaLights per daylight opening; 6
  fixture slots (a point + a spot each) with up to 2 / 1 interior shadow maps (a point caster is a 6-pass cube map);
  6 RectAreaLights for panels on desktop "high" quality; up to 3 / 2 cookie-textured spots. Up to 3 shadow maps.
- No hemisphere light, no `scene.environment` (the RoomEnvironment PMREM goes only to metals). R3F default ACES Filmic,
  exposure 1. The Canvas asks for PCFSoftShadowMap; three 0.186 falls back to PCF with a console warning.
- **Why the "Salon" walls are near-black:** a room without a daylight opening is lit by the ambient 0.15 only. The shell's
  invisible shadow stand-ins (`RoomShell.tsx:486-528`, `:2024-2094`) put every interior face in the sun's shadow, there
  are no fills and no fixtures, and ACES compresses the rest: white paint ≈ 43/255. This was task 57-A's deliberate
  target ("a sealed room's floor stays under 35/255 by day", `SE:1168-1175`; evidence
  `docs/tasks/57-evidence/after-AB/h1-sealed-room.json`, mean 30.1). Işık-1 replaces that decision (owner 2026-12-08:
  "görev 57-A'yı override edebilirsin").
- Day/night already exists: the SUN/MOON segmented control in the lighting sheet (`sheets/StyleSheets.tsx:1381-1430`)
  writes `lighting.exterior.mode`. The presets (DAYLIGHT…DIM) are only a fallback when `exterior` is absent.
- Fixture glow exists (`three/fixtureEmission.ts`, `FixtureDisc` in `PlacedItemMesh.tsx:768`, LED strips emissive-only
  with an additive wash), but a fixture past the light budget is "glow only" and shown differently (badge "sadece
  parlıyor", `StyleSheets.tsx:1352-1367`).
- No image goldens exist; lighting is covered by unit tests, JSON goldens in scene-engine and e2e luminance probes
  (`e2e/lighting.spec.ts`, `fixture-glow.spec.ts`, `cv220-*`, `default-spots.spec.ts`, opt-in `evidence-57.spec.ts`).

## 2. Decisions for the owner

- **L1. Rollout.** Recommendation: the display rig replaces today's live rig for everyone (no flag), as the handoff says
  "by default". The offline Render view (`render/renderLightRig.ts`, VITE_RENDER) and the scene-engine light data stay
  as they are. Alternative: a flag, default on.
- **L2. Window fills.** Recommendation: removed from the live view (they are real lights whose count follows the openings).
  The room is lit by the base rig whether or not it has windows; windows keep their glass/sky look. Alternative: keep at
  most 2 fills on desktop only.
- **L3. Fixture controls in the lighting sheet.** With fixtures visual-only, beam angle, optics/cookies and the "light
  quality" switch no longer change the live view. Recommendation: hide the light-quality switch and the "sadece
  parlıyor" badge; keep on/off and dimming (they change the glow); keep beam/optics controls but under a note
  "Render ve ışık pişirmede kullanılır" (the bake needs them). Alternative: hide beam/optics until the bake ships.
- **L4. Night look.** Recommendation: MOON keeps the same camera and products; the base rig drops to about half the day
  level with a warm tint normalised to the same luminance (3000 K blended ~50 % toward white, so walls do not turn
  orange); white walls stay 90-150/255 and every product separable from its background; switched-on fixtures and LEDs
  glow visibly stronger at night; each window shows a deep-blue night sky card behind its glass (mid tone `#0d1a38` or
  lighter, so no black pixel; shot H2). The DOLLHOUSE/top backdrop stays as today.
- **L5. Key light and shadows.** Recommendation: one key directional light that follows the sun handle's **azimuth** but
  with its elevation clamped to 40-60° (a low sun would light one wall and throw shadows across the room), capped so walls
  of different orientation differ by at most 20/255; its one shadow map is cast by products only (the room shell casts
  nothing, otherwise the interior is in shadow again), PCF; 2048 desktop, 1024 touch. Switched-on lamps do not cast.

## 3. Display rig (L1-L5 as recommended)

Irradiance budget (three r186: L = albedo·E/π for ambient, hemisphere and direct; Neutral tone mapping ≈ identity below
0.76): the wall targets 175 / 200 / 225 /255 need pre-tone-map radiance 0.47 / 0.62 / 0.79 on paint `#f3f0ea`
(luminance ≈ 0.87), i.e. wall irradiance E ≈ 1.7 / 2.2 / 2.85. The ceiling only gets ambient + hemisphere ground term
(the key comes from above), so:

- **Base:** HemisphereLight sky warm white, **ground warm near-white** (g ≈ 0.8, a stand-in for light bounced off the
  floor and walls — not the floor tone), plus an AmbientLight; day A + H ≈ 2.0, night ≈ half. Walls: E = A + H(1+g)/2 +
  K·cosθ; ceiling: A + H·g (within 15/255 of the walls).
- **Key:** directional from the exterior azimuth, elevation clamped 40-60°, K ≤ 0.8 (wall-to-wall spread ≤ 20/255), aimed
  at the room centre, so the sun handle still turns it. Its shadow camera does not see the shell: the `ShadowCaster`
  stand-in group (`RoomShell.tsx:2024-2094`), `FittedOpeningCaster` and `shadowLayers.ts` are unmounted/removed (the render
  path never used them: `renderExclude('shadow-caster')`, `buildRenderScene.ts:166`). Shadow redraw stays on demand
  (`Lights.tsx:329-373`).
- **Tone mapping:** NeutralToneMapping, exposure 1, on the Canvas; `shadows={{ type: PCFShadowMap }}` (drops the r186
  PCFSoft warning).
- **Environment strengths:** one web-side `displayBase(mode)` feeds `editorMetalEnvIntensity` (`editorMaterial.ts:14`)
  and `cabinetEnvStrength` (`cabinetMaterials.ts:303`), which today scale with the old 0.15/0.07 base.
- **Fixtures:** no light objects. Every switched-on fixture (spot, pendant, lamp, panel, linear, LED strip, captured light,
  default spot) keeps its emissive and gets a halo: one InstancedMesh of camera-facing additive quads (one draw for all),
  `depthWrite` off, `toneMapped` false, offset a little toward the camera, `raycast` null, opacity in `userData.base` so
  item and wall fades scale it (as `ledLook.ts:105`), stronger at night; tagged with a new `renderExclude` reason
  `'glow-halo'` (policy `'content'`, so presentation mode shows it). `lit` vs `glow only` collapses into `on`
  (`useLitFixtureIds` in `Viewport.tsx:160`, `PlacedItemMesh.tsx:405`, `shadowSlotsOf` / `glowOnlyCount` in
  `StyleSheets.tsx:1354,1367`). Glow/disc/LED-wash strengths retuned for night; by day the halo carries "on".
- **Data kept:** beams, optics, cookies, `FIXTURE_PROFILES`, `resolveFixtureLights` and the engine light data stay;
  `renderLightRig.ts` and the render view (own WebGPU renderer, NoToneMapping) unchanged.
- **Removed from the live path:** `InteriorLights`, `AreaLights`, window fills, cookie arming (`useCookieSlots`,
  `cookiePlan`, `cookieBudget`), `planShadows`, `RectAreaLightUniformsLib.init()`; `lightQuality`
  (`keyif.editor.lightQuality`) stays as a harmless no-op field, its switch hidden (L3).

## 4. Delivery in three parts

- **03a** base rig, key light, tone mapping, shell casters and window fills removed, environment strengths. Tests: the
  `Lights.*.test.tsx` files, `renderWebFacts.test.tsx:69` (rewrite against `windowFillFacts`), `liveScene.lint.test.tsx:27`,
  `presentation.canvas.test.tsx:30` (`'shadow-caster'` reason), e2e `lighting.spec.ts`, `cv220-*`, `evidence-57.spec.ts`
  (retired: its 35/255 target is the decision replaced).
- **03b** fixtures visual-only, halo, lighting-sheet UI (L3) and badges. Tests: cookie/`useCookieSlots` tests,
  `fixtureGlow`, e2e `fixture-glow`, `default-spots`, `object-spot-cv216`, `recessed-deep-spot`.
- **03c** night look and per-window night sky card (reusing `skylight/skylightSky.ts` `skyGradient` and the `'sky-card'`
  reason).

## 4.1 Acceptance

- Sealed "Salon"-like room (5.2×4.1×2.7, white paint) from a pinned saved camera (S1-01), Playwright luminance probes on
  fixed patches, desktop 1440×900 DPR 1 and Pixel 7, mocked API: walls 175-225 day / 90-150 night; ceiling within 15 of
  the walls; wall-to-wall spread ≤ 20; window card at night has no pixel below 10/255.
- Products identifiable: per product, luminance contrast between its projected box and a ring N px outside it above a
  threshold, day and night; screenshots day/night from the same saved camera in the validation section.
- Fixture independence: same products with 20 fixtures on vs off — three.js light count equal (3), shadow-casting lights
  equal (1), `renderer.info.programs` equal; frame-time delta on vs off recorded (Chromium, CPU throttling 4×; GPU is not
  throttled headless, so this is a delta, not a device claim). `?perf=1` is dev-only. A real low-end iPhone check is an
  owner/manual step (no device here).
- Existing lighting tests updated; scene-engine JSON goldens untouched (the engine does not change).
- Comment on z8tj1j2w6m (dark rooms) when done.

## 5. Not touched

Render view and its light rig, the scene schema, the API, the bake (S7). No change to stored lighting data.

## 6. Validation (03a)

Branch `s1-03a-display-rig` (from 7b9348751). Code: `apps/web/src/editor/three/displayRig.ts` (constants + budget arithmetic),
`Lights.tsx` (`DisplayBase`, `KeyLight`; `WindowFills` removed), `Viewport.tsx` / render harness Canvas
(`shadows={{ type: PCFShadowMap }}`, `gl={{ toneMapping: NeutralToneMapping, toneMappingExposure: 1 }}`), `RoomShell.tsx`
(`ShadowCaster`, `FittedOpeningCaster` and their caster-only slab geometries removed), `shadowLayers.ts` deleted, the
`'shadow-caster'` render reason removed, `editorMetalEnvIntensity` / `cabinetEnvStrength` on `displayBase(mode)` (1 day, 0.5 night).
`packages/scene-engine` unchanged (its JSON goldens untouched).

**Constants** (luminance-weighted; sky `#fffaf2` lum 0.960, ground `#e7e2db` lum 0.765 ⇒ g = 0.797; paint `#f3f0ea` lum 0.873):

| | day | night |
| --- | --- | --- |
| Ambient A | 1.4 | 0.7 |
| Hemisphere H | 0.8 | 0.4 |
| Key K | 0.3 × exterior intensity, ≤ 0.45 (elevation clamped 40-60°) | moon preset 0.1 ⇒ 0.03 |
| Wall E = A + H(1+g)/2 (+ K cos el) | 2.09 (+0.23 at 40°) | 1.05 |
| Ceiling E = A + H·g | 2.01 | 1.01 |
| Model sRGB (L = albedo·E/π, Neutral, sRGB) | walls 194 unlit / 204 key-lit, ceiling 191 | walls 137, ceiling 134 |

Tuning: the first pass (A 0.9, H 1.3, K 0.45 — the spec's "A + H ≈ 2" split towards the hemisphere) measured walls 201.5 / 187.7 and
ceiling 178.8, i.e. 15.7 under the wall mean (fail). The ceiling, seen at a grazing angle, reads ≈ 5 below the Lambert model (the
specular lobe's share of the indirect diffuse grows toward grazing; the warm-white ceiling paint is a little darker), walls ≈ 1.3
below. The base was moved toward the ambient and the key lowered (above). `displayRig.test.ts` sweeps every azimuth and stored
elevation 5-90° at exterior intensity 1 and 3 (day) and 0.1 (MOON) through the model: walls 175-225 / 90-150, spread ≤ 20,
ceiling within 15 of the wall mean.

**Playwright acceptance** `apps/web/e2e/display-lighting.spec.ts` (`playwright.display-lighting.config.ts`, port 5354, mocked API,
seed CC0 Kenney GLBs via `page.route`): sealed 5.2 × 4.1 × 2.7 room, `wall/paint-white`, `floor/oak-light`, sofa, armchair, coffee
table, bookcase; saved camera restored per project (desktop `cam-h1`, phone `cam-phone`; `restoreCamera` ok and the probed pose
equal to the saved one asserted); sun stored at azimuth 180 / elevation 20
(square on the back wall, below the clamp: the worst wall spread). Asserted at runtime: toneMapping Neutral (7), exposure 1, shadow
type PCF (1), 1 hemisphere + 1 ambient + 1 shadow-casting directional, map 2048 desktop / 1024 phone, no shell caster or window fill.
Result 2026-12-08: **2 passed** (desktop 1440×900 DPR 1, Pixel 7). Patch means (Rec. 709 luma of sRGB, 3 patches each):

| | back wall (key-lit) | left wall | spread | ceiling | ceiling − wall mean |
| --- | --- | --- | --- | --- | --- |
| desktop day | 199.2 | 190.1 | 9.0 | 183.5 | −11.1 |
| desktop night | 135.2 | 133.7 | 1.5 | 128.6 | −5.9 |
| phone day | 198.7 | 189.6 | 9.1 | 182.8 | −11.3 |
| phone night | 134.9 | 133.2 | 1.6 | 128.6 | −5.5 |

Product separation (review fix): a mask pass draws the item flat magenta (unlit, not tone mapped) for its visible silhouette; the
item's group hidden for one frame (its shadow stays: the key's map redraws only on store changes) gives the background behind every
silhouette pixel. Separation = median |luma with − luma without| over ALL mask pixels, the parts toned like their background
included. Render noise (two frames, nothing changed): 0 pixels. Negative control: a 0.6 m wall-toned panel (`#f3f0ea`, roughness
0.95) laid on the left wall from the floor up, measured the same way, must FAIL: it scored 0-0.7. Earlier metrics, dropped: a ring
mean around the box (calls the orange sofa invisible when its ring is half wall, half floor), the mean |ring pixel − box-middle tone|
(passed a wall-toned control box on the wall-floor edge, 23.1 ≥ 20, and read the wall through the open bookcase as its tone), and
the median over changed pixels only (drops background-toned parts, biased upward). Threshold **12** levels: ≥ 13 % luminance
contrast at the day wall level (~190) and ≥ 19 % at night (~110), many times the ≈ 1-2 % Weber threshold. Not re-tuned.
Measured on light oak, median (day / night): desktop sofa 34.3 / 31.4, armchair 39.2 / 32.4, table 19.2 / 14.7, bookcase 17.2 / 17.7,
control 0.7 / 0.0; phone (bookcase out of frame) sofa 32.0 / 31.2, armchair 40.0 / 32.1, table 19.9 / 15.3, control 0.7 / 0.2.
The binding cases are material, not light: light-wood table on light oak (14.7 at night) and the light-wood bookcase against white
paint (17.2 by day).
Screenshots: `/tmp/claude-1000/-home-ulas-projects-senior-project/6081d8da-6882-4c1d-b1c1-fa0785798cf8/scratchpad/lighting03a/`
(`{desktop,mobile}-{day,night}.png`, `*-numbers.json`). Looked at: walls read off-white (warm), the ceiling a light warm grey, the
furniture clearly legible day and night; product shadows are present but soft and faint (bookcase shelves on the wall, under the
sofa); night is evenly dimmer with no shadows to speak of (key 0.03) — 03c owns the night look.

**Review fixes (after d63a4a937):** `keyLight` caps the key at `KEY_MAX × displayBase(mode)` (0.45 day, 0.225 night): before it, a
moon slider at 1.0 gave a key-lit night wall ≈ 152 and at ≥ 2.5 a spread ≈ 22; `displayRig.test.ts` now sweeps MOON at 0.1, 1 and 3
and compares the night ceiling with the wall mean. The sun handle is drawn at the key's direction (`keyDirection`: elevation
clamped 40-60°; `SunHandle.keyClamp.test.tsx`, which fails without the fix); the stored exterior keeps the real angles for the render
and the bake. `pngjs` 7.0.0 (MIT) is an exact apps/web devDependency (lockfile updated) instead of a `.pnpm` path. "One shadow map"
holds in the probe room (no lamps); with switched-on lamps the 03a fixture slots still mount up to 2 / 1 interior shadow maps, so
"one shadow map with lamps on" is asserted only after 03b.

**Tests changed:** `Lights.skylight.test.tsx` → `Lights.displayRig.test.tsx` (no area light for window/designed opening/skylight,
base intensities day/night, key azimuth/clamp/map size); `Lights.slide.test.tsx` → `windowFillFacts.slide.test.ts` and
`renderWebFacts.test.tsx` → `.test.ts` (against `windowFillFacts` → `windowFillLights`, the render path);
`Lights.wallOpening.test.tsx` removed (live designed-opening fills retired); `liveScene.lint`, `tagging.sources`,
`buildRenderScene(.live)`, `presentation.canvas` (reason `'shadow-caster'` gone; colourless count > 0), RoomShell
stairwell/skylight/wallCaps and `roomShellSlide` (no casters). e2e: `evidence-57.spec.ts` **retired** (deleted; its 35/255 sealed-room
target is the decision S1-03 replaces; the 57 evidence JSON stays in `docs/tasks/57-evidence/`); `editor-visible-bugs.spec.ts`: the
task 57 light probes (sealed room dark, overhead sun blocked by stand-ins, window sun patches, fill buckets, fitted-product
casters) removed with a note, the 61-G test now asserts no stand-ins; `lighting.spec.ts` comment only (its assertions are relative
night < day, and the exact-colour checks read the scene background, which is not tone mapped); `cv220-*` unchanged (no darkness
assertions; a comment pointer to the retired evidence spec).

**Not run (need the real API stack / scratch DB):** `lighting.spec.ts`, `editor-visible-bugs.spec.ts`, `cv220-*`. Risk to note:
`lighting.spec.ts:249/256` expect exact background colours at pixel (4,4); expected unchanged (background colour is not tone
mapped), not verified.

**Deviations / notes:** fixture lights (`InteriorLights`, `AreaLights`, cookies; 6 point + 6 spot) are kept for 03a — switched-on
lamps add light on top of the base and can over-brighten walls until 03b; the probe room has none. A + H = 2.2, not 2.0 (the specular
share), and K ≤ 0.45 (below the spec's 0.8 bound) to keep the ceiling within 15 of the wall mean at the worst azimuth. The acceptance
room is the Salon's light oak (an intermediate run used grey laminate after the table scored 6 under the discarded ring-mean metric;
with the silhouette metric oak passes, so it is back). `skylightFill.ts` is no longer used by the live view (kept as data
for the bake). Frame-time / fixture-independence probes belong to 03b. Beyond the 03a test list: the six task 57 tests in
`editor-visible-bugs.spec.ts` deleted, the dev `RenderHarnessPage` Canvas given the same shadows/tone mapping, and the live
designed-opening fill coverage dropped with `Lights.wallOpening.test.tsx`. Not verified visually: cabinets and metals under the new base
(`displayBase` env strengths are unit-tested only; the probe room has neither). Likely affected before 03b and not run (real API
needed): `fixture-glow`, `default-spots`, `object-spot-cv216`, `recessed-deep-spot` (brighter base + Neutral tone mapping move their
luminance readings). Commit a514b6338 alone does not typecheck (two test typings), fixed in a1bdf1ef5.

**Checks (2026-12-08, shared loaded box):** `pnpm --filter @keyif/web typecheck` pass; `npx eslint apps/web --max-warnings 0` pass;
`npx vitest run src/editor src/i18n` 402/408 files passed, 5 failed on timeouts / benchmarks under load (KitchenModulePicker axe,
StorageInteriorEditor axe, WallTool.recess, ConfiguredItemMesh perf, ceilingHoleGeometry benchmark) and all 5 passed rerun alone
(110/110); `pnpm --filter @keyif/scene-engine test` 324/333 files, 13 perf/time-budget tests failed while vitest ran in parallel, the
9 files rerun alone 123/123 (no scene-engine file changed); display-lighting Playwright 2/2.

## 7. Validation (03b)

Branch `s1-03b-fixtures` (from fcce7f4d5). `packages/scene-engine` unchanged (JSON goldens untouched); no API, schema or store-format change.

**Code.**
- `Lights.tsx` mounts only `KeyLight` + `DisplayBase`. Removed from the live path: `InteriorLights`, `FixtureSlot`, `AreaLights` and
  `RectAreaLightUniformsLib.init()`, cookie arming (`useCookieSlots`, `cookiePlan`, `cookieBudget`, `cookieTextures`, with `frameGate` and
  `flagMaterials`, used only by them), `planShadows`, and `sceneCanWearCookie`. Deleted with their tests. The render view
  (`renderLightRig.ts`, its own cookies) and the engine light data are untouched; render/* tests pass.
- `fixtureLights.ts` drops `useLitFixtureIds`, `shadowSlotsOf`, `drawnAsArea` and `lightAtSlot`; `fixtureProps` no longer takes `lit`.
  `resolveLights` stays (engine data for `cv220-baseline` and a parity test).
- Halos: `fixtureHalo.ts` (pure) + `FixtureHalos.tsx`, one always-mounted InstancedMesh (capacity 64, count 0 when all lamps are off) for
  every on fixture.
  - Sources: the engine's stage-1 `fixtureDrafts` (items, default spots, captured lights; no budget, merge or cap).
  - Quads: camera-facing additive quads, `depthWrite` off, `toneMapped` false, pulled 0.15 m toward the camera, `raycast` null, no shadow.
  - Strength: `userData.base` = opacity 0.55 by day / 0.85 at night.
  - Fade: per-lamp fade, inspect alpha, the selected-item 0.5 minimum and the dimmer go into the instance colour (additive, so colour =
    opacity), because one material cannot carry per-lamp opacity. The kitchen-run wall fade is not followed (lamps are not run modules).
  - Size: SPOT `clamp(4·across, 0.35, 0.9)`; pendant and chandelier `clamp(1.8·across, 0.5, 1.4)`; lamps `clamp(1.8·across, 0.45, 1.1)`;
    sconce `clamp(2·max(w, h), 0.4, 0.9)`; panel `clamp(1.3·across, 0.5, 1.4)`; LINEAR and LED_STRIP one 0.4 m quad per 0.4 m of length.
    A ceiling-fan category is weaker (category glow / type glow).
  - Gradient: gaussian × edge window, stored to the power 2.2, because the output is sRGB-encoded before the additive blend.
- New render reason `'glow-halo'`, policy `'content'` (presentation shows it; `presentation.canvas.test.tsx` asserts one instanced halo with
  3 quads). The test kit mounts `FixtureHalos`.
- `PlacedItemMesh`: no "lit". The disc is for every on flush ceiling fixture and stays mounted when off: it writes no colour or depth then
  (no program added or dropped) and is tagged `glow-halo`, so it is not in the Render view (as before, when it unmounted). The toolbar bulb
  is `on`/`off` (`data-light-state`); the dashed "glow only" glyph and label are gone.
- Lighting sheet (L3):
  - Removed: the light-quality switch (`keyif.editor.lightQuality` stays as a no-op), the "sadece parlıyor" badge, the lamp-priority hint and
    the "Gölge oluşturur" badge.
  - Owner decision 2026-12-08: the "Öncelikli gölge kaynağı" picker is removed, with `setFixture` and the `priorityShadowSource` /
    `noFixtureLight` keys. The stored `lighting.fixtureItemId` is untouched (loads and saves as is; asserted).
  - `lightingNote` reworded (lamps glow here; their light is the render's and the bake's).
  - Spots with a light spec show "Render ve ışık pişirmede kullanılır" / "Used by the render and light baking" above beam and optics.
- **L5:** switched-on lamps cast no shadow under the key (`applyFixtureEmission`, unchanged). An off lamp casts like any product.

**Tuning.**
- Disc: unchanged (unlit, not tone mapped; already near white over the base).
- Emissive glow: unchanged (engine `FIXTURE_PROFILES.glow`; cannot change in 03b).
- LED wash: unchanged at 0.25 / 0.6. Not measured: the probe room has no built-in LED.
- By day the halo carries "on": per-lamp core rise ≥ 24 levels over the same pixels off, on 190-200 walls. At night it is ≥ 62.
- Screenshots: "on" is obvious by day and stronger at night. No retune was needed after the first measured run.

**Unit acceptance** (`Lights.fixtures.test.tsx`, mounted live rig, 20 fixtures + a sofa, all on vs all off vs on again):
- Lights: the same 3 light objects (hemisphere, ambient, one directional; same uuids); 1 shadow caster.
- Halos: one InstancedMesh, the same object throughout, 23 quads on / 0 off.
- Shadows: no lamp body casts while on; they cast when off.
- Strength and dimming: day/night `userData.base`; dimming halves the quad colour; an off lamp drops its quad.
- `renderer.info.programs` needs real WebGL, so it is measured in Playwright.

**Playwright** (`playwright.display-lighting.config.ts`, port 5354, mocked API, seed CC0 GLBs): **4 passed**. The new test first failed on
desktop because the chandelier's emissive body covered a back-wall patch (walls on 201.1 vs off 196.9); the chandelier was moved off that
line of sight, and the desktop rerun passed.
- Room: the 03a Salon plus 20 lamps of every kind (8 recessed + 2 track spots, 2 pendants, a chandelier, 2 floor lamps, 2 table lamps,
  2 sconces, a 1.5 m ceiling strip). Day, then MOON; lamps on → all off → on.
- Walls are read with the halo mesh hidden for one frame: a halo is a glow drawn over the image, not light on the wall.

| | programs on/off/on | lights / casters | quads on/off | walls on (back/left) | walls off | halo rise min-max (n on screen) |
| --- | --- | --- | --- | --- | --- | --- |
| desktop day | 8/8/8 | 3 / 1 | 23/0 | 199.2 / 190.1 | 197.7 / 190.1 | 24.2-75.3 (19) |
| desktop night | 8/8/8 | 3 / 1 | 23/0 | 135.2 / 133.7 | 134.9 / 133.7 | 62.8-128.9 (19) |
| phone day | 8/8/8 | 3 / 1 | 23/0 | 198.7 / 189.6 | 198.7 / 189.6 | 24.2-74.9 (11) |
| phone night | 8/8/8 | 3 / 1 | 23/0 | 134.9 / 133.2 | 134.9 / 133.2 | 62.4-128.2 (11) |

- Walls with lamps on equal the lamp-free room (03a: 199.2 / 190.1 desktop day): lamps no longer brighten walls. Off is ≤ 1.5 lower, from
  the off lamps' own key shadows.
- On desktop every lamp kind has an on-screen halo that passes (≥ 10 by day, ≥ 15 at night).
- Frame time, Chromium with 4× CPU throttle via CDP, median of 40 `gl.render` + 1-pixel `readPixels`: desktop on 64.6 / off 61.5 ms
  (Δ +3.1), phone on 56.6 / off 52.5 ms (Δ +4.1). Headless GPU is not throttled, so this is a delta, not a device claim. Asserted only
  on ≤ max(1.5 × off, off + 4).
- Screenshots: `/tmp/claude-1000/-home-ulas-projects-senior-project--claude-worktrees-s1/6081d8da-6882-4c1d-b1c1-fa0785798cf8/scratchpad/lighting03b/`
  (`{desktop,mobile}-fixtures-{day,night}.png`, `*-fixtures-numbers.json`). Looked at: every lamp reads as on by day; at night the glow is
  clearly stronger, with no hard quad edges. The pendants close to the pinned camera dominate the top of the frame (a placement choice of
  the probe room).
- The 03a test still passes with unchanged numbers.

**e2e not run (real API / scratch DB runners):**
- `fixture-glow.spec.ts`: on/off state, no badge or hint or quality switch.
- `default-spots.spec.ts`: Ø200 > Ø100, without the 2 % margin.
- `cv216-taxonomy.spec.ts`: the light-quality and area-light branch replaced by "switch hidden, on > off".
- `object-spot-cv216.spec.ts`: comments only.
- `recessed-deep-spot.spec.ts`: nothing light-related, unchanged.

**Checks (2026-12-08, shared box):**
- `pnpm --filter @keyif/web typecheck`: pass.
- `npx eslint apps/web --max-warnings 0`: pass.
- `npx vitest run src/editor src/i18n`: 402 passed / 1 skipped files, 4931 tests.
- `pnpm --filter @keyif/scene-engine test`: 331/333 files.
  - `layout/performance.test.ts`: a benchmark under load; passed rerun alone (11/11).
  - `itemDims.guard.test.ts`: its reviewed-line allowlist named web lines that 03b removed or changed (the `lightOptics.ts` cookie check,
    the picker's `products[f.productId]!.name`, the disc's `lit &&` line) and lacked one it added (`fixtureHalo.ts`: a `products[...]`
    category lookup). With orchestrator approval, only that allowlist was updated (3 lines out, 2 in); nothing else in scene-engine changed.
  - After that update: full suite 331/333 files; the 2 failing files were perf budgets under load (`buildingPerfProxies`,
    `layout/performance`). Rerun alone with the guard: 3/3 files, 16/16 tests.

**Code review fixes (after 0b955db8c).**
- **M1 (off disc after a fade).** `applyItemFade` caches a material's `depthWrite` on its first faded frame and writes it back on
  every faded frame. With a switch-dependent depth write, an off disc got `depthWrite` back after a ceiling fade: an invisible disc that
  punched a hole in the depth buffer.
  - Fix: the disc never writes depth (on or off) and draws after the opaque objects (`renderOrder` 1), in front of its own base 4 mm away.
    The fade code is unchanged, which keeps the fix local to the one material whose state depends on the switch.
  - Rejected: skipping colourless materials in `applyItemFade`. A disc faded while on, unfaded while off and switched on at rest would
    keep its stale faded opacity, because the fade loop stops at alpha 1.
  - Test: `fixtureGlow.test.tsx` "review M1" runs fade → off → unfade → on, then off → fade → on, and asserts colour follows the switch
    and depth is never written. It fails with the old switch-dependent depth write.
- **Halos, per frame:** no allocations; each source carries its fade item id and `itemFadeAlpha` argument.
  - Same rules as its item: hidden at alpha ≤ 0.02, the kitchen-run wall fade (`runFade`), and the selected item or its run root at
    least half visible. Curtain ghosting does not apply (a lamp is never a curtain).
  - Billboarded with the camera's world position and orientation.
- **Captured lights were already uncapped for halos.** `fixtureDrafts` → `capturedFixtureDrafts` applies no cap; `MAX_CAPTURED_LIGHTS`
  belongs to the engine's live stage 2 only. Comment fixed, and `fixtureHalo.test.ts` asserts 8 captured lights give 8 halos.
- **Dead code:** `lightQuality`, `setLightQuality` and `LIGHT_QUALITY_KEY` removed (an old stored `keyif.editor.lightQuality` is never
  read). `useResolvedLights` removed. `resolveLights` documented as inspection-only (unit tests, the `cv220-baseline` probe). The
  `renderCapabilities` comment is corrected.
- **Test:** `Lights.fixtures.test.tsx` now places the flush panel (9 spots + panel) and asserts its disc draws on (1) / off (0) / on (1),
  still mounted while off.
- **Note, no change (review 3):** `lighting.fixtureItemId` is now hidden state that the AI still reads and writes.
  `apps/api/src/ai/propose/existing-suggestions.ts:74` refuses to remove that lamp; `compose.ts:71` and `mergeProposal.ts:282` write it.
  The sheet no longer shows or edits it.
- **Rerun after the fixes:**
  - Checks: web typecheck pass; eslint pass; `vitest src/editor src/i18n` 403 passed / 1 skipped files, 4934 tests; scene-engine guard 2/2.
  - Display-lighting Playwright: 4 passed. Every wall, program, light, caster, quad and halo-rise number in the table above is unchanged.
  - Frame time, median on / off: desktop 65.0 / 66.7 ms (Δ −1.7), phone 55.8 / 51.9 ms (Δ +3.9), i.e. noise-level.

**Deviations.**
- 03b also removes the priority shadow source picker (owner decision).
- A SPOT halo grows with the spot's size (keeps CV2-16c2 owner O5 "Ø200 brighter than Ø100").
- Captured lights get a halo for the first time; before, they were only real lights.
- The scene-engine guard allowlist update above (test data only, approved).

## 8. Validation (03c)

Branch `feature/s1-shoot-ready` (commit `bf258af8c` + review fix). `packages/scene-engine` unchanged.

**Code.**
- `displayRig.ts` / `Lights.tsx`: warm night tint (`NIGHT_TINT_KELVIN = 3000`, `NIGHT_TINT_WHITE_SHARE = 0.5`), normalised to the day colours' luminance via `gain` so the 03a luminance budget (half day) holds unchanged at night while walls read warm off-white rather than orange. `displayBase('MOON')` stays `0.5`.
- `windowNightSkyMath.ts` / `WindowNightSky.tsx` / `RoomShell.tsx`: per-window navy sky card (`skyGradient(true, '').mid` `#0d1a38` at top to `#22427a` at horizon), mounted only in `MOON` mode for glazed openings (`WINDOW`, fitted `DOOR` with reported glass bounds, or procedural `DOOR` with style `GLAZED`; never unglazed `OPENING` pass-throughs). Tagged `sky-card` (`renderExclude('sky-card')`, policy `content` so presentation mode keeps it and the Render view drops it), front-side only, unlit, `toneMapped: false`, fades with its wall (`userData.base = 1`), and hides when the camera is above the ceiling (dollhouse / top view).

**Checks (2026-12-08):**
- `pnpm --filter @keyif/web typecheck`: pass.
- `pnpm exec eslint apps/web --max-warnings 0`: pass.
- Vitest (17 files, 101 tests covering `displayRig`, `Lights`, `windowNightSky`, `WindowNightSky.mount`, `presentation.canvas`, `liveScene.lint`, `buildRenderScene.live`, `tagging.sources`, `RoomShell`): 17/17 files, 101/101 tests passed.
- Playwright `playwright.display-lighting.config.ts` (`--workers=1`): **6 passed** (desktop + mobile across 03a, 03b, 03c).
  - 03c window glass probe (halos hidden):
    - Desktop: day `mean [211.4, 216, 219.6]` (cards `0/0`), night `minLuma 59.9` (≥ 10), `mean [62.4, 73.7, 99.6]` (blue-dominant, cards `1/1`), dayAgain `mean [211.4, 216, 219.6]` (cards `0/0`).
    - Mobile: day `mean [211, 215.5, 218.9]` (cards `0/0`), night `minLuma 59.9` (≥ 10), `mean [62.8, 73.9, 99.5]` (blue-dominant, cards `1/1`), dayAgain `mean [211, 215.5, 218.9]` (cards `0/0`).

**Independent review fix:**
- Blocking: `opensOnNightSky` previously used `if (input.type !== 'DOOR') return true;`, which mounted a solid night-sky card across unglazed `'OPENING'` pass-throughs. Fixed to `if (input.type === 'WINDOW') return true; if (input.type !== 'DOOR') return false;` with unit test coverage in `windowNightSky.test.ts`.
