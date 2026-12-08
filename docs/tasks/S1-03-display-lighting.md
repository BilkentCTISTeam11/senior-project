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
