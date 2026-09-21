# 26 — Exterior light the user can move; the four lighting presets go away

Status: done — committed as "feat: the exterior light is a movable sun; the four lighting presets are gone (task 26)". Parts 2 and 3 below
(openings as real holes / sun through windows, real mirror and glass) were **dropped** by the user; the window-light / glass work stays with the
ClickUp task `z8tj1h9n52`. The 3D sun handle sits at `max(0.6 × room span, 2.6 m)` from the room centre (a wider sphere put it above the top of the
default framing). Context: manual testing of task 18 (lighting). The user wants **to move the outside
light wherever they like and see how it changes where the light falls**, and does **not** want the
"Gün ışığı / Sıcak akşam / Soğuk beyaz / Loş" (DAYLIGHT / WARM_EVENING / COOL_WHITE / DIM) choices any more.
This is part 1 of 3: part 2 (task 27) makes windows real holes that let this light and its shadows in, part 3
(task 28) makes mirrors and glass look real. Do **only this part**; do not touch openings, glass or mirrors.

## Today (verified — read these first)

- `packages/scene-schema/src/index.ts`: `SceneDocumentSchema.lighting = { preset: 'DAYLIGHT'|'WARM_EVENING'|'COOL_WHITE'|'DIM'
  (default DAYLIGHT), fixtureItemId, fixtures?: [{itemId,on,intensity,colorTemp?}] }`.
- `apps/web/src/editor/materials.ts` `LIGHTING_PRESETS` (4 entries): each holds `ambient`, `sun` (intensity), `sunColor`,
  `sunDirection` (a vector), `fixtureColor`, `fixtureIntensity`, `background`. Used by `three/Lights.tsx` (exterior
  directional light + hemisphere fill via `AMBIENT_FILL = 1.8`), `three/Viewport.tsx` (`<color attach="background">`),
  `sheets/StyleSheets.tsx` `LightingTab` (the four preset cards + the lamp list + the "Öncelikli gölge kaynağı" picker),
  `editor.store.ts` `setLighting(preset)`, and `packages/scene-engine/src/lighting.ts` `resolveFixtureLights` (reads
  `preset.fixtureColor` / `fixtureIntensity`).
- `packages/scene-engine/src/lighting.ts` `exteriorLight(room, {direction, intensity, color}, budget)` already fits the
  directional light's shadow frustum to the room from a direction vector; `Lights.tsx` re-applies it when the parameters
  change. Only uniforms/positions must change while the sun moves: **no shader recompile, no remount** (the light graph
  is fixed on purpose: 1 directional + hemisphere + 4 interior point slots).
- Per-lamp controls (task 19) are the pattern to copy for "drag a slider = one undo step": `editor.store.ts`
  `setFixtureLight(itemId, patch, { transient })`, and the slider handlers in `LightingTab` (transient on change,
  commit on pointer-up / key-up / blur; a patch that changes nothing is not an edit; pointer cancel and lost capture
  also end the drag).

## What to build

1. **Schema (additive, optional).** In `scene-schema` add
   `ExteriorLightSchema = { azimuth: number 0…360 (degrees), elevation: number 5…90 (degrees), intensity: number 0…3
   (default 1), colorTemp?: number 2000…6500 (Kelvin) }` and `lighting.exterior?: ExteriorLight`. **Keep** `preset` in the
   schema (old documents, the API and saved data stay valid) but nothing in the UI sets or shows it any more. Old
   documents must round-trip unchanged and opening one must not mark the design dirty (no write-back), exactly like
   `fixtures`.
   Conventions (write them in the schema's doc comments): plan coordinates are x right / z down. **Azimuth** is where the
   light comes FROM, as a compass angle seen from above: 0° = toward −z (top of the plan), 90° = +x (right),
   180° = +z, 270° = −x. **Elevation** is the angle above the horizon: 90° = straight overhead. **Intensity** 1 = today's
   DAYLIGHT sun (`sun: 1.6` in three units); absent `colorTemp` = daylight white `#fff6e6`.
2. **Pure helpers in `scene-engine/src/lighting.ts` (exported, unit-tested).**
   - `sunVector(azimuth, elevation) → [x,y,z]` unit vector from the room toward the sun
     (`x = sin(az)·cos(el)`, `y = sin(el)`, `z = −cos(az)·cos(el)`) and `sunAngles(vector) → {azimuth, elevation}` (its inverse,
     azimuth normalised to 0…360, elevation clamped to 5…90).
   - `DEFAULT_EXTERIOR` = the DAYLIGHT sun: angles derived from `sunDirection [0.45, 0.82, 0.35]`, intensity 1, no colorTemp.
   - `resolveExterior(lighting) → { azimuth, elevation, intensity (scale), color (hex), direction, sunIntensity }`:
     uses `lighting.exterior` when present (colour from `kelvinToHex(colorTemp)` or daylight white), otherwise **maps the
     legacy `preset`** to the same look it had — direction / sun intensity / sun colour of that preset — so a saved
     WARM_EVENING or DIM design keeps its light after the presets disappear from the UI. Move the four legacy preset
     records (only what this mapping needs) out of the web app into the engine as private data; delete `LIGHTING_PRESETS` and
     `LightingDef` from `materials.ts`.
   - Without presets the remaining preset-driven constants become constants: hemisphere ambient = the DAYLIGHT value
     (`0.9 × AMBIENT_FILL`), interior lamp default colour `#fff2d6` and intensity `6` (per-lamp overrides from task 19 stay),
     scene background `#eef0f2`. Change `resolveFixtureLights` to take those defaults instead of a preset.
3. **Store.** `setExteriorLight(patch: Partial<ExteriorLight>, options?: { transient?: boolean })` and `resetExteriorLight()`,
   same semantics as `setFixtureLight` (clamp values; a transient drag = one undo entry on release; a patch that changes
   nothing returns the same scene, no history entry, no dirty flag; reset removes the `exterior` key so the design falls back to
   the default). Remove `setLighting(preset)`.
4. **Panel (`LightingTab`).** Remove the preset heading and the four preset cards (and their i18n keys `editor.preset`,
   `editor.lightingPresets.*` if nothing else uses them). Add a section **"Dış ışık" / "Exterior light"** above the lamp list:
   - **Yön (azimuth):** a compass dial — a circle with an N marker at the top and a draggable knob at the current azimuth;
     `role="slider"`, `aria-valuemin/max/now`, `aria-valuetext` like "135°, güneydoğu"; arrow keys ±5°, Shift+arrows ±15°,
     Home/End; pointer drag with pointer capture. It must work by touch (≥ 44 px hit area, `touch-action: none`).
   - **Yükseklik (elevation):** range slider 5–90°, **Parlaklık (intensity):** range 0–200 % (maps to 0–2; the schema allows up to 3),
     **Renk sıcaklığı:** range 2000–6500 K with the value shown ("Sıcak … Soğuk" end labels), and a **"Varsayılana dön"** button
     (`resetExteriorLight`, disabled when already default).
   - Sliders are transient while dragging and commit once on release, like the lamp sliders. A short hint line:
     "Güneşi sahnedeki simgeden de sürükleyebilirsiniz."
   - Keep the lamp list and the "Öncelikli gölge kaynağı" picker as they are.
5. **Sun handle in the 3D scene (new `three/SunHandle.tsx`).** While the Aydınlatma panel is open (`sheet === 'lighting'`)
   and the camera mode is ORBIT, DOLLHOUSE, TOP_3D or ELEVATION, draw a small sun (emissive sphere + a few rays, readable on the
   light background) at `roomCentre + sunVector · R` with `R = max(1.3 × room span, 4)`, plus a thin line from it toward the room
   centre. Dragging it moves the sun over the sphere of radius R around the room centre: raycast the pointer onto that sphere
   (nearest hit; if the ray misses, project to the closest point), convert with `sunAngles`, update via
   `setExteriorLight(…, { transient: true })`, commit on release, and call `setDragging(true/false)` so the orbit controls are
   off meanwhile. It must not cast or receive shadows, must not take part in item picking / measurement, and must be
   hidden in the walkthrough, the plan and the 2D top view. Give it a visible hover/drag state and an `aria`-less mesh (the
   dial is the accessible control).
6. **Rendering.** `Lights.tsx` / `Viewport.tsx` read only `resolveExterior(scene.lighting)` and the constants above. Moving
   the sun updates the directional light's position/target/colour/intensity and re-fits its shadow camera
   (`updateProjectionMatrix`) — the shadows of the furniture must follow the sun **live** while dragging.
7. **i18n** tr + en, same key order, no orphaned keys.

## Tests

- `scene-engine`: `sunVector`/`sunAngles` round trip (all four quadrants, 5° and 90° elevation, azimuth wrap 0/360), the values for
  the four legacy presets through `resolveExterior`, defaults, clamping. `resolveFixtureLights` still passes with constant defaults.
- `scene-schema`: `exterior` optional, valid and invalid values, an old document without it parses and round-trips unchanged.
- Store: a transient drag is one undo entry, a no-op patch is not an edit, reset removes the key, opening a legacy design does
  not dirty it.
- e2e (`apps/web/e2e/lighting.spec.ts`, both projects): no preset buttons; the "Dış ışık" controls exist; change azimuth with the
  keyboard on the dial and the elevation slider, save, read the design through the API and assert `lighting.exterior` matches, reload
  and assert the dial still reports the value; the existing lamp-control test stays green. Adapt any assertion that relied on
  the presets.
- All existing tests stay green. After changing the schema packages, rebuild them (`pnpm --filter @keyif/scene-schema build` and
  `--filter @keyif/scene-engine build`); the running API must be restarted to pick up the new schema (`touch apps/api/src/main.ts`).

## Out of scope

Windows and doors as real openings, sunlight entering rooms, walls casting shadows (task 27); mirrors and glass (task 28);
time-of-day automation, several suns, clouds / sky rendering, changing the interior lamp model, the wall/ceiling/floor materials.

## Verify

`pnpm lint && pnpm typecheck && pnpm test`; `pnpm --filter @keyif/web test:e2e --project=desktop` **and** `--project=mobile`.
Do **not** commit. Report your design choices and what I should look at: the Aydınlatma panel without presets and with the new
controls (dial by mouse, touch and keyboard, sliders, reset), the sun icon in 3D / Bebek evi / 3D üstten / Duvar görünümü and dragging
it (shadows of the furniture follow live, the orbit camera does not move meanwhile, one undo step per drag), a legacy design saved with
WARM_EVENING or DIM looking as before, save → reload keeping the sun, no shader recompile / console warnings while dragging.
