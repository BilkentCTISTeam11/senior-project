# CV2-14 — Fixture light visibility (flush mounts give no light, ABO lamps do not look lit)

Status: spec rev 1 (investigation only, no code changed). Branch `feature/catalog-v2-next`. Owner finding from PR #27 testing:
in "Renoda Örnek Daire" the two round ceiling lights ("Classic Linen Fabric Flushmount", "Casual Flush Mount") and the
dining pendant ("Industrial Open Rectangle Frame Chandelier") do not give visible light.

## 1. Findings (root cause, with evidence)

### 1.1 The two flush mounts emit no light at all (data, not rendering)

- DB (`keyif_catalog`, read-only): all 3 `plafonyer` products and both `tavan-vantilatoru` (ceiling fan) products have
  `fixture_type = NONE`. Light-giving seed products: avize-sarkit 6 CHANDELIER + 1 PENDANT, duvar-aplik 6 SCONCE, lambader 7
  FLOOR_LAMP, masa-lambasi 7 TABLE_LAMP, spot 2, led-serit 2 (legacy hand-made ones).
- `fixtureType !== 'NONE'` is the only switch for light. `resolveFixtureLights` (`packages/scene-engine/src/lighting.ts`)
  skips NONE; the selection-toolbar bulb button (`PlacedItemMesh.tsx:294,383`), the Lighting-tab "Lamps" list
  (`StyleSheets.tsx:871`) and `emitsLight` (`Viewport.tsx:111`) all hide or skip NONE. So a flush mount has no light, no on/off
  button and no brightness slider.
- The NONE was chosen on purpose and on a wrong premise: CV2-05b architect finding F13 ("`fixtureType` has no other consumer
  than labels and this rule") and `seed-import-defaults.json` ("plafonyer stays NONE (flush light)"). It is also the engine's only
  light switch. PENDANT and NONE behave identically for ceiling height pinning (`isHeightAdjustable` pins only SPOT, LED_STRIP),
  so the premise for avoiding PENDANT does not hold.
- Same file also sets leaves `spot`, `ray-spot`, `led-serit` to NONE: a live ABO import would create non-lighting spots and strips.
  `category_placement_rules.default_fixture` is NONE for every lighting category (admin metadata only, not read by the editor).

### 1.2 The fixtures that do emit light never look lit (rendering)

- Light graph (`Lights.tsx`, `resolveFixtureLights`): one point light per fixture at base-bottom -5/-6 cm (PENDANT, CHANDELIER), top
  -8/-12 cm (TABLE, FLOOR lamp), 0.6 h and 12 cm off the wall (SCONCE). Intensity 6 cd x type gain (1 / .8 / .55 / .35 / .3),
  distance 3-10 m, 6 slots (`INTERIOR_SLOTS`), shadows on 2 (desktop) / 1 (touch). Colour #fff2d6 or the colour-temperature override.
- The only things `on` changes (`PlacedItemMesh.tsx` Model clone): (a) the point light exists, (b) fixture meshes stop casting
  shadows, (c) a mesh literally named `Glow` gets `emissiveIntensity` 1/0. Only the generated SPOT and LED_STRIP GLBs have `Glow`.
- GLB audit of the seed ABO lighting products (chandelier, sconce, table lamp, flush mounts, floor lamp): every GLB has ONE
  mesh/ONE material, a baseColor texture, `metallicFactor` unset (= 1), no emissive, no named parts. Generated SPOT GLB:
  `Housing` + `Glow` (emissive 1, 0.9, 0.68). So for ABO GLBs the toggle changes nothing on the fixture itself.
- Hence the light is only noticeable where it lands on a nearby surface. Screenshots (Section 4): in the day preset the
  chandelier/floor-lamp on/off difference is nearly invisible; in the evening preset only the floor lamp wall wash and a faint
  ceiling halo show; the chandelier body, the floor-lamp dome and the flush mounts look identical on and off.
- Light inside an opaque shade is NOT the cause of missing light: emitting fixtures do not cast shadows, so the point light passes
  through the shade. It IS a cause of "looks dark": a dome or drum shade is single-sided and faces away from its own light, so the
  dome of the floor lamp is black even while its wall wash is bright.
- Intensity is not the root cause either. Day: `exterior` SUN 1 + hemisphere 0.9; evening (the owner's design: MOON 0.1,
  hemisphere 0.315): 6 cd at 2.5 m is about 1 against 0.3 ambient, which is visible on walls. The owner's room is 10 x 7 m, so a
  chandelier is small against it. Raising gains would make rooms glare without making the fixture look switched on.
- Slot limit: "Renoda Vitrin" holds 22 fixtures (5 chandelier, 5 sconce, 6 floor, 6 table); only 6 light. The other 16 show "on" in
  the toolbar and cast nothing, silently. Any glow must follow the lit set, not the `on` flag.

### 1.3 Interaction with e2b6c5c (unmapped full-metal -> non-metal)

- The fix is correct and not the cause. It moved ABO fixtures from near-black (metalness 1, no env map) to diffusely lit. It runs
  before the `Glow` branch, and `Glow` materials are metalness 0, so the convention is unaffected.
- Consequence for this work: the fixtures are now readable under hemisphere light, so a texture-driven emissive term (below) adds
  on top of a correct base; at metalness 1 an emissive term would also work but the dark base would hide it.
- Cost: the threshold `metalness > 0.5` also flattens real ABO metals (brass stems). Out of scope; the glow does not depend on it.

## 2. Options compared

| Option | Works on unnamed ABO GLB | Looks right | Mobile cost | Verdict |
|---|---|---|---|---|
| A. Emissive bulb (sphere) or diffuser (disc) at the light origin | yes (needs no mesh info) | Good for flush discs, exposed bulbs and open frames; hidden inside an opaque shade | 1 tiny unlit mesh per lit fixture (max 6) | Keep, as a small part |
| B. Emissive = the material's own baseColor map x k when on | yes (all ABO have a map; fall back to base colour) | Light shades and diffusers glow, dark frames stay dark (texture does the masking); the whole fixture visibly changes on toggle | 0 extra draws; one extra sampler read of the already bound texture | Keep, primary |
| C. Halo sprite (additive radial quad) | yes | Clear "on" signal at distance and for hidden bulbs; can bloom if oversized | 1 quad per lit fixture, no depth write, ~0.6 m | Optional part, after owner sees A+B |
| D. Per-type intensity defaults | n/a | Does not make the fixture look lit; risk of glare | none | Do not change gains; only re-tune if screenshots show the room pool is lost |
| E. Clear on/off toggle | n/a | Result of A+B(+C); plus a "N lamps exceed the limit" hint and an optional master switch | none | Keep (14d) |

## 3. Chosen approach and parts

Light state is single-sourced: the glow derives from the same `resolved` list the point lights use (`Lights.tsx`), so a glow
never appears on a fixture that casts nothing. Emissive (B) applies to every fixture that is `on`, because it is free.

### 14a — Data (small, do first, unblocks the owner's check)
- Set `plafonyer` leaf to `PENDANT` in `packages/catalog-manifest/data/seed-import-defaults.json` and fix the note (F13 premise).
  Set `spot` -> `SPOT`, `ray-spot` -> `SPOT`, `led-serit` -> `LED_STRIP` (owner Q4); update `seed-import.test.ts` expectations.
- Update existing rows: the 3 seeded `plafonyer` (and, if approved, the 2 ceiling fans) via an idempotent SQL migration scoped to seed
  provenance, or a seed re-apply if the importer updates `fixture_type` (verify; the live import still goes through `main`).
- Optional: set `category_placement_rules.default_fixture` to the matching type for the lighting categories (admin metadata).
- Reuse `PENDANT` (no enum migration). A dedicated FLUSH_MOUNT type is only worth it if a flush mount needs its own profile (Q1).

### 14b — Self-illumination and bulb/diffuser (web, `PlacedItemMesh.tsx`, `Lights.tsx`)
- New `three/fixtureEmission.ts`: `applyFixtureEmission(material, on, color)`. At clone time (already per-instance) set
  `emissiveMap = map` (or `emissive = color` if no map) and `emissive = light colour`; the toggle only changes
  `emissiveIntensity` (0 / k, start k = 0.35, tuned by screenshots). Never touch meshes named `Glow` (they keep 1/0).
- Do not re-clone the model on toggle. Today `emitsLight` is in the `useMemo` deps of `Model`, so every toggle re-clones the
  scene and re-triggers the lamp-shadow refresh. Move emission to a ref + effect (like the tint transition); keep `castShadow`
  behaviour. Always assigning `emissiveMap` avoids a shader recompile on first toggle.
- `FixtureGlow` in `Lights.tsx` per lit slot, at `light.position` in world space: disc diffuser (CEILING fixture height <= 0.3 m,
  radius 0.4 x min(w, d), facing down, 4 mm under the fixture) else bulb sphere (radius clamp(0.3 x min(w, d), 0.02, 0.07)).
  `MeshBasicMaterial`, `toneMapped: false`, colour = resolved light colour, scaled by the item's brightness override, not
  raycast-able, `castShadow` off, not part of the model clone (keeps recess masks, tint list and picking untouched).
- Drag: the glow follows `resolved` (scene positions), same as the light; verify during a ceiling drag, else attach to the group.

### 14c — Halo (optional, behind the owner's answer to Q3)
- One shared 64 x 64 radial-gradient texture, additive `Sprite`, `depthWrite: false`, size 0.5 m + 0.4 x brightness override
  (capped 0.9 m), opacity 0.5; hidden when the camera is within 0.4 m (walkthrough) and in the day preset above a threshold
  (sun intensity > 0.6) so it does not look like a lit lamp in broad daylight. Touch: same count, 0.7 x size.

### 14d — Limit hint and master switch (small)
- Lighting tab: when on-fixtures exceed `INTERIOR_SLOTS`, show "6 of N lamps cast light; the rest only glow" (TR/EN keys).
- Optional master switch "all lamps on/off" at the top of the Lamps list (Q5); one undo step.

## 4. Evidence (Playwright, throwaway design, deleted afterwards)

Setup: new 6 x 5 x 2.8 m room and design as the demo user (not the owner's designs): 2 flush mounts, Industrial chandelier,
Scandinavian floor lamp, generated "Gömme LED Spot" (reference with `Glow`), sofa/rug/table. Chromium + SwiftShader, 1280 x 800.
Directory: `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/scratchpad/shots/`
- `orbit-{day,evening}-{on,off}.png`: default orbit view (the ceiling is hidden, fixtures seen from above).
- `low-{day,evening}-{on,off}.png`: low camera, ceiling visible. Evening-on shows the ceiling halo of the chandelier and the
  floor-lamp wall wash; evening-off is dark; fixture bodies look the same in both; flush mounts identical in all four.
- `flushPENDANT-evening-{on,off}.png`: the browser rewrote the batch response so flush mounts are PENDANT (no DB write). The room and
  ceiling then light up around both mounts, but the drum and the frame still do not look switched on (hence 14b).

## 5. Tests

- `scene-engine`: unit test that lists lit fixtures for glow (off, over-budget and NONE excluded; PENDANT flush mount included).
- `web` unit: `applyFixtureEmission` (map reuse, no-map fallback, `Glow` untouched, intensity 0/k, no re-clone on toggle);
  `FixtureGlow` mounts only for lit slots; seed-import defaults test for `plafonyer`, `spot`, `ray-spot`, `led-serit`.
- `apps/web/e2e/fixture-glow.spec.ts` (desktop + mobile, throwaway design via API): flush mount shows the bulb button and a row in
  Lighting; screenshot-region mean luminance of the fixture rises when on in both presets, and equals the baseline when off.
- Regressions: `editorMaterial.test.ts` (e2b6c5c), recess masks / picking tests (clone still owned, hooks carried), shadow
  refresh tests; mobile project must compile the shader with the extra sampler (Pixel 7 emulation, no console errors).
- DB check: after 14a the three `plafonyer` rows report `PENDANT` and the owner's design shows the lights.

## 6. Risks

- Extra `emissiveMap` sampler on top of map and 3 shadow maps: far below the 16 units WebGL2 guarantees; confirm on a real phone.
- Black ABO frames barely glow with B alone (the Industrial chandelier): A (and C) carry it. Expect the owner to want C.
- Two sources of truth if someone adds a fixture type: keep glow shape a function of `FIXTURE_PROFILES`, not a second table.
- Working-tree WIP touches `editor.store.ts` and MountSwitch; this spec edits `PlacedItemMesh.tsx`, `Lights.tsx`, a new file and
  data, so no overlap is expected. Rebase if 12x lands first.

## 7. Sorular (Ulaş için)

1. Plafonyer için yeni bir `FLUSH_MOUNT` tipi mi, yoksa mevcut `PENDANT` mı? Öneri: `PENDANT` (migration yok, davranış aynı).
2. Işıklı tavan vantilatörü (2 ürün, "with Light" / "Integrated LED") da ışık versin mi? Öneri: evet, aynı tip.
3. Lambanın etrafında hafif hale (parlama) olsun mu, yoksa sadece parlayan gövde/ampul mü? Öneri: önce 14b, sonra bakıp karar.
4. Sonraki ABO importunda `spot`, `ray-spot`, `led-serit` yaprakları SPOT/SPOT/LED_STRIP olsun mu? Öneri: evet.
5. Işık listesinin başına "tüm lambaları aç/kapat" anahtarı eklensin mi? (Vitrin tasarımında 22 lamba var.)
6. Aynı anda ışık veren lamba sınırı 6 kalsın mı (masaüstünde 8'e çıkabilir, telefonda 6)? Aşan lambalar yalnızca parlar.
