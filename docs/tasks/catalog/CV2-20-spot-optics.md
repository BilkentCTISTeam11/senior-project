# CV2-20 — Spot light data and optics (beam, CCT, accessories, wall-washer)

Status: SPEC rev 5 (2026-11-10): S0 passed and P0 measured, folded in §14.16 (rev 5). Earlier: rev 4 (2026-11-10): rev 2 = architect review (APPROVE WITH CHANGES); rev 3 = owner answers (all four brightness problems in scope, recessed default spot, §14.14); rev 4 = architect review of rev 3, ready for S0 + P0 (§14.15). §14 overrides every earlier section where they differ. Base `origin/main` f7a5a02e. Branch `feat/cv2-20-spot-optics`.
Scope: ceiling/surface SPOT fixtures only (`FixtureType.SPOT`); PANEL/LINEAR keep their fixed cone/area behaviour.
Do not implement from this file before the open owner questions of section 0 are answered. Reproducible numbers: `docs/tasks/catalog/CV2-20-scripts/` (section 14.12).

## 0. Owner decisions in force (2026-11-10)

1. Light data is NOT shown in the product list or cards. It MAY appear in the description text ("36° ışın açısı · CRI 90 · 3000 K").
2. Optics accessories are a visual choice in the editor only: no price, no SKU.
3. First wave has everything: beam angle and CCT; opal/soft diffuser, honeycomb, spread lens, oval lens, wall-washer. (Snoot is NOT in the list: later.)
4. No user aiming or tilt. Proposal (orchestrator): the wall-washer auto-aims at the nearest wall when the spot is within a set distance of it; otherwise it is disabled.
5. Existing designs keep their current spot look. No silent change of a placed spot's angle or optic.
6. Owner answers (2026-11-10) on "spots do not light the way I like and are not bright enough": ALL four problems are real and in scope: (a) not bright enough (a 3000 K spot is ≈ 40 % dimmer), (b) colour too orange, (c) wrong distribution (flat floor flood, walls dark), (d) merging more than 6 spots loses light. Section 11 analyses them; 14.14 maps each to a fix.
7. Owner (2026-11-10, own words): "Işık odanın tavan kısımlarını karanlık bırakıyor, belki gömülü spotta düzelir. Bence varsayılanda da gömülü spot kullanılsın." Decision: the DEFAULT spot becomes a recessed (gömme) spot for NEW placements. The ceiling stays dark whatever the fixture is; what fixes it is in 11.4 and 14.14.

### Open owner questions (still unanswered)
- P3 vs P3b (one choice): may a lamp-scaled bounce fill raise the base light (uniform P3, or the ceiling-bounce hemisphere P3b that reintroduces a ground-only hemisphere task 57-A removed), lifting the earlier "no ambient-light increase" decision, at night only or also by day? (11.3, 11.4, 14.15.8)
- Lumen in the product description text, or only the beam range, CCT range (and later CRI/UGR)? (14.9)
- Room edits after creation with recessed default spots: for untouched default spots (B) re-layout them with a notice, (A) block the edit as recessed spots do today, or (C) remove the offenders with a notice? (14.15.7; recommendation B for untouched, A for touched)
- An A/B comparison page (before/after renders against the P0 baseline, showing P3 and P3b) before any global look change ships: yes or no? (14.11, 14.14.5)

Earlier decisions that touch this spec: "no ambient-light increase" (CV2-16c1 §0 `CV2-16c1-spot-product.md:14`, CV2-16c2 `CV2-16c2-default-spots.md:14`);
a sealed room reads dark on purpose (`lighting.ts:702-709`).

## 1. Verified facts (origin/main f7a5a02e)

### 1.1 Engine, render, UI

| Fact | Where |
|---|---|
| three 0.186.0, @react-three/fiber 9.7.0, drei 10.7.8 | `apps/web/package.json:19-20,33` |
| SPOT draft: `angle = radians(clamp(override.angle ?? 50, 10, 90))`, `target = below(position)` (floor point straight under) | `packages/scene-engine/src/lighting.ts:459-466` |
| `SPOT_DEFAULT_ANGLE_DEG = 50` (half-angle), `SPOT_PENUMBRA = 0.25`, `POINT_DECAY = 2`, profile SPOT gain 0.9, distance 6, shadowRank 2, glow 0.3 | `lighting.ts:158,163,174,66-74` |
| Intensity = `DEFAULT_FIXTURE_INTENSITY (6) × profile.gain × override.intensity (0..3) × lumenScale(productId, type)` | `lighting.ts:178,452-456`; `defaultSpotProduct.ts:100-105` |
| `lumenScale` = `clamp(lumen/1000, 0.4, 3)` for the 18 mapped spot products, else exactly 1 | `defaultSpotProduct.ts:46-67,90-105` |
| `INTERIOR_SLOTS = 6`; shadow casters `interiorShadows` = 2 desktop / 1 touch; shadow map 512 | `lighting.ts:153,307-319` |
| Slot order: legacy `fixtureItemId` first, then `shadowRank` (CHANDELIER 0, PENDANT 1, SPOT 2 …), then distance to the room centre | `lighting.ts:46-57,431-439` |
| Over budget: `mergeSpots` merges the nearest spot pairs (≤1.5 m XZ, ≤0.3 m Y), merged light = mean × √n, widest cone + 10° (≤90°), colour of the FIRST member, `members[]`; remaining overflow is cut by `slice(0, slots)` | `lighting.ts:169-173,517-518,543-592` (colour `…first` at `:580`) |
| `litIdsOf` = light item or all merge members; everything else only glows | `lighting.ts:594-602` |
| `FixtureLightSchema`: `{itemId, on, intensity 0..3, colorTemp int 2000..6500, angle 10..90 (half-angle, SPOT only), recess 0..0.3}`; `lighting.fixtures` has no `.max()` | `packages/scene-schema/src/index.ts:469-481,637` |
| Editor store `setFixtureLight` clamps angle 10..90, drops `angle` on `null`, "unchanged" test lists every field | `apps/web/src/editor/editor.store.ts:4765-4825` (angle `:4782-4784`, unchanged `:4797-4807`) |
| Default spots get a fixtures entry `{on, intensity 1, colorTemp 3000}` on creation | `editor.store.ts:2795-2809` |
| Copy of an item copies its `fixtures` entry | `editor.store.ts:1904-1911` |
| Toolbar: `SpotAngleInput` (half-angle, 10..90, label `editor.spotAngle` = "Spot koni açısı (derece)", default 50) | `apps/web/src/editor/three/PlacedItemMesh.tsx:396,607-667`; `apps/web/src/i18n/locales/tr.json:3301`, `en.json:3301` |
| Lighting sheet per fixture: switch, brightness 0..200 %, CCT chips Ön ayar / 2700 / 4000 / 5500 | `apps/web/src/editor/sheets/StyleSheets.tsx:1575-1669` (chips `:1645-1650`); `tr.json:3246-3252` |
| Render: one pointLight + one spotLight mounted per slot, always (never swapped); spot gets `angle`, `penumbra ?? 0.25`, `distance`, `decay 2`, `castShadow` for the first casters; touch renders lamp shadows on demand | `apps/web/src/editor/three/Lights.tsx:421-488` (spot `:467-484`, touch `:465,483`) |
| Canvas has no `gl`, `flat` or tone-mapping prop → R3F default: ACESFilmic, exposure 1, sRGB output | `apps/web/src/editor/three/Viewport.tsx:267-304`; `@react-three/fiber@9.7.0 dist/events-b1bdeb1a.cjs.dev.js:15928` |
| Ambient base light: day 0.15, night 0.07, white | `lighting.ts:702-717`; used at `Lights.tsx:65` |
| Test pins: default angle/penumbra (`lighting.test.ts:274-314`), "toggling lamps never adds or removes a light (no program recompiles)" (`Lights.cv216.test.tsx:160`), e2e angle field default 50 (`apps/web/e2e/lighting.spec.ts:105-125`) | as listed |

### 1.2 three.js 0.186 light model (node_modules, pnpm store)

| Fact | Where (`three@0.186.0/src/…`) |
|---|---|
| Spot cone: `coneCos = cos(angle)`, `penumbraCos = cos(angle × (1 − penumbra))`, attenuation `smoothstep(coneCos, penumbraCos, cosθ)`; distance: `1/d² × (1 − (d/cutoff)⁴)²` | `renderers/webgl/WebGLLights.js:367-368`; `shaders/ShaderChunk/lights_pars_begin.glsl.js:56-77` |
| Physical units: `irradiance = NdotL × light colour × intensity`, diffuse = `irradiance × albedo / π` | `lights_physical_pars_fragment.glsl.js:491,546` |
| `SpotLight.map` (cookie) exists; its doc says "disabled if castShadow is false", but the renderer orders spots `[shadow+map, shadow, map only, none]` and the shader samples a map for map-only lights (`inSpotLightMap` square check, colour × `texture.rgb`) | `lights/SpotLight.js:105-116`; `WebGLLights.js:153-157,377-380,525-526`; `lights_fragment_begin.glsl.js:118-146` |
| `numSpotLightMaps` and `numSpotLightShadowsWithMaps` are part of the program cache key: adding the first map recompiles every lit material | `renderers/webgl/WebGLPrograms.js:344,352,480,487` |
| Map UV = shadow-camera projection, fov = `2 × angle`; no `texture.matrix` is applied; the camera `lookAt` with `up = (0,1,0)` and a vertical aim is degenerate and falls back to a 1e-4 nudge, so the map's axes are fixed in the world | `lights/SpotLightShadow.js:47-64`; `math/Matrix4.js:483-520` |
| Tone mapping ACES: `colour × exposure/0.6`, RRT/ODT fit, clamp 0..1 | `shaders/ShaderChunk/tonemapping_pars_fragment.glsl.js:46-76` |

### 1.3 Catalogue and API

| Fact | Where |
|---|---|
| No light columns on `Product`; `FixtureType` enum NONE…LINEAR | `apps/api/prisma/schema.prisma:595-606,706-790`; `CV2-16c1-spot-product.md:26` |
| `ProductParamSpec` is the stretch spec (axes, kit, billing, host kinds): not suitable for photometry | `schema.prisma:692-705` |
| 1:1 spec precedent: `Product.paramSpec`, zod `ProductParamSpecSchema` in scene-schema, `assertParamSpec`/`paramSpecOf`, editor payload `toEditorProduct`, design catalogue, vendor DTO | `apps/api/src/catalog/param-spec.ts:1-60`; `products.service.ts:276-345,399-410`; `apps/api/src/rooms/designs.service.ts:920-1004`; `dto/vendor-product.dto.ts:126`; `apps/web/src/editor/editor.api.ts:32-37` |
| Card/list mapper and detail mapper are separate from the editor mapper | `products.service.ts:211` (cards), `:276` (editor), `:468` (detail) |
| `FamilyAxis` = COLOUR, SIZE, COLOUR_SIZE, OTHER, MATERIAL, COLOUR_MATERIAL, MATERIAL_SIZE, COLOUR_MATERIAL_SIZE; flags colour/material/size only; ≤ 40 members per family; unique label per family; one default | `schema.prisma:929-939,964-983`; `apps/api/src/catalog/product-families.ts:16-44,136` |
| Spot/door/window/curtain SIZE families are editor-only; any other axis in them makes the picker scope `ALL` (visible in the catalogue) | `product-families.ts:97-113` |
| Generator photometry per asset `{watts, lumen, colorTemp, beamDeg 10..160, cri 60..100}`; slim and recessed `beamDeg 100`, cylinder and deep recessed `60`, all `colorTemp 3000`, `cri 80`; Blender lamp reads beam/lumen/colour | `tools/catalog-cv216/blender/gen_light.py:170-176,716-722`; `params-16c1.json`, `params-04g.json` (`"photometry"` per asset) |
| Importer keeps lumen only as the price input and the render map; listing never shows photometry; description is generator text, max 600 chars | `packages/catalog-manifest/src/object-import.ts:151-177,228-243,333-336,337-367,673-681` |
| Records carry optional blocks without changing older pins (`recess`) | `object-import.ts:10-12,705-730` |
| Description renders only on the product page, not on cards; searchVector is built from name/description | `apps/web/src/pages/ProductPage.tsx:242`; `schema.prisma` (`searchVector` comment) |
| Mirrored lumen map (web cannot import catalog-manifest) pinned by an API test | `defaultSpotProduct.ts:3-10,41-45` |
| `UGR` appears nowhere in the repo | `grep -rI UGR` over tools, packages, apps/api/src, docs/tasks/catalog: no hits |

### 1.4 Validation and AI

- Scene validation reads `fixtureType` only for headroom of hanging items (`packages/scene-engine/src/validation.ts:97-101,1267-1272`). No validation depends on spot angle, optic, CCT or lumen. Cost does not read lighting.
- Layout solver reports `litFixtureItemIds` from `resolveFixtureLights` (position-driven, `layout/solve.ts:919-938`); default-spot layout simulates merges with the default product only (`defaultSpots.ts:330-352`).
- Low-light estimate uses lumen × dimmer × UF × MF / A, never beam or optic (`defaultSpots.ts:534-566`).
- AI: the brief carries only the lighting PRESET (`apps/api/src/ai/propose/stages/brief.ts:50`); existing fixtures with a `lighting.fixtures` entry are blocked from automatic change (`ai/propose/existing-suggestions.ts:74-75`). Adding `beam`/`optic` to an entry keeps that protection.
- Conclusion: none of the new fields needs a validator. Out-of-spec values degrade to the legacy look in the engine (section 6.5), they never block a save.

## 2. Design summary

- New 1:1 table `product_light_specs` (not `ProductParamSpec`, not new `FamilyAxis`): photometry + the options a product offers.
- Beam and CCT are per-item choices from the product's lists (stored in `lighting.fixtures[]`), not family members. Accessories are per-item visual choices from `accepts`.
- Scene schema gains `beam` (full angle) and `optic` on `FixtureLightSchema`; CCT reuses the existing `colorTemp`.
- One pure engine function `spotOptics()` maps `(beam, optic)` to angle, penumbra, gain and cookie. Absent fields mean today's look exactly.
- Oval = a procedural cookie on `SpotLight.map`; wall-wash = auto-aim at the nearest wall + gradient cookie; honeycomb/opal/spread = angle + penumbra + gain only.

## 3. Data: `ProductLightSpec`

> Rev 2 (14.2): wave 1 stores the specs in a static `LIGHT_SPEC_BY_PRODUCT_ID` map in scene-engine, not in a table. The table below is the later (vendor-path) design, trimmed to the columns actually read. Beam range is 10..150 (14.8).

### 3.1 Table `product_light_specs` (1:1 with `products`, `ON DELETE CASCADE`, same guard pattern as `product_param_specs`)

| Column | Type | Rule |
|---|---|---|
| `product_id` | PK, FK | OBJECT products with `fixture_type <> NONE` only (guard as for `paramSpec`) |
| `lumen` | int null | 50..20000 (matches `gen_light.py:173`) |
| `watts` | float null | 1..200 |
| `cct` | int[] | 1..8 distinct values, 2000..6500, sorted; the product's selectable CCTs |
| `cct_default` | int | member of `cct` |
| `cct_range` | int[2] null | tunable white `[min, max]` within 2000..6500; when set the editor offers a slider/chips inside the range |
| `cri` | int null | 60..100 |
| `beam_deg` | float | full angle 10..150 (the render clamps the half-angle to 75°, so 150° is the widest that can be drawn; the generator allows 10..160, `gen_light.py:175`, the data stays ≤ 150) |
| `beam_options` | float[] | selectable full angles, includes `beam_deg`, ≤ 8, each 10..150; one value = fixed beam |
| `optic` | enum `LightOptic` | built-in optic of the product, default `CLEAR` |
| `accepts` | `LightOptic[]` | accessories the editor may apply (never contains `CLEAR`) |
| `ugr` | int null | 10..30; data and description only |
| `revision` | int default 1 | as `paramSpec.revision` |

`enum LightOptic { CLEAR OPAL HONEYCOMB SPREAD OVAL WASH }`. A later SNOOT needs `ALTER TYPE … ADD VALUE` (cheap).
CHECK constraints mirror the zod schema (as `product_param_specs` does). `kit`-like worker fields: none.

### 3.2 Shared contract

`ProductLightSpecSchema` and `ProductLightSpecWriteSchema` in `packages/scene-schema` (same split as `ProductParamSpec*Schema`), `LightOpticSchema` as a zod enum, `OPTIC_LABELS_TR`/`_EN` not in the schema (UI i18n, section 8).

### 3.3 Who fills it

- First wave: the importer and generator (platform vendor `renoda-studyo` and the ABO import where data exists). No vendor UI yet.
- Later (out of wave 1): vendor write path through `ProductDto` like `paramSpec` (`dto/vendor-product.dto.ts:126`) behind a flag; admin edit.
- Not part of `ObjectRecord` (see 9.2): a separate pinned data file keyed by `assetId`, so the existing c1 and `rec` pins stay byte-identical (`object-import.ts:10-12`).

### 3.4 Exposure

- `lightSpec` is added to `toEditorProduct` only (`products.service.ts:276-345`) and to the `EditorProduct` type (`editor.api.ts:32`). It is NOT in the card mapper (`:211`), the list filter, or the detail mapper (`:468`). Decision 1 holds by construction. A test asserts `lightSpec` is absent from `/products` and `/products/:slug` payloads.
- Server-side `FixtureDims` is built at `apps/api/src/rooms/designs.service.ts:994` and on the web in `fixtureDimsOf` (`apps/web/src/editor/three/fixtureLights.ts:23-41`). Merge keys depend on light data, so both sides must see the same spec: see 14.5 (wave 1: both read the static map; no payload change).
- OpenAPI client regenerates (`packages/api-client/src/schema.d.ts`).

## 4. Family axis: not used for beam/CCT

- Real LED spots are sold as one SKU with one beam and one CCT, or with a CCT switch / interchangeable lens. A family member is a separate product (own price, model, images; `product_family_members.product_id` PK). A beam × CCT matrix over the 4 spot sizes (18 products today) would exceed the 40-member cap (`product-families.ts:136`) and multiply SKUs and 3D assets for a purely visual change.
- `FamilyAxis` flags are colour/material/size (`product-families.ts:35-44`). A beam axis would need a new enum value, a new flag, `FAMILY_PICKER_AXES` mirrored in SQL, client mirrors and migrations (the `MOUNT` precedent at `product-families.ts:11-14,60-64`). It would also flip the spot families' picker scope to `ALL` (`:107-113`), putting light data in the catalogue and breaking decision 1.
- Decision: NO new `FamilyAxis` value and NO migration of the families. Beam and CCT are `beam_options` / `cct` lists of one product.
- Later, if a vendor sells beam variants as separate SKUs: members with axis `OTHER` and a label such as "36°" need no migration; each member's `beam_deg` is its fixed beam (`beam_options` of one value). Not wave 1.

## 5. Scene schema

```
FixtureLightSchema += {
  beam?:  z.number().min(10).max(150)          // full angle, degrees; SPOT only (14.8)
  optic?: LightOpticSchema.exclude(['CLEAR'])  // SPOT only; absent = CLEAR
}
```

- `colorTemp` (existing, 2000..6500) is the CCT choice; no new field. Limiting it to the product's `cct` list is an editor rule (UI offers only the list) plus engine `kelvinToHex` clamping (`lighting.ts:680-700`).
- `angle` (half-angle, legacy) stays and keeps working. If `beam` is present it wins; the store removes `angle` when it writes `beam`.
- Zod strips unknown keys: an older server/client drops `beam`/`optic` on parse (precedent `defaultSpotIds`, `index.ts:641-645`); web and API deploy together. No migration of stored designs, no write-back.
- Backward compatibility (decision 5): `beam`, `optic` absent ⇒ `resolveFixtureLights` output for the item is byte-identical to today (pinned by a test over the existing fixtures). A product's `beam_deg` is NOT applied to an item without an explicit `beam`: placing or swapping writes the snapshot (6.4), existing items have no entry change.
- The save body limit `DESIGN_BODY_LIMIT` (192 KB, `index.ts:657`) is not a concern: two small fields per fixture entry.

## 6. Engine mapping

### 6.1 `spotOptics(input)` (new, pure, `packages/scene-engine/src/spotOptics.ts`)

Input `{ beamDeg, optic, wash? }`, output `{ angle (rad), penumbra, gain, cookie: 'none'|'oval'|'wash' }`. `h = clamp(beamDeg/2, 5, 75)` (the 75° ceiling keeps the shadow-camera fov < 180°, `SpotLightShadow.js:51`).

| Optic | Half-angle | Penumbra | Gain T | Cookie | Rationale |
|---|---|---|---|---|---|
| CLEAR | `h` | 0.20 if beam ≤ 40°, else 0.25 | 1.0 | none | bare reflector/lens |
| OPAL (opal / soft filter) | `min(75, 1.25 h)` | 0.75 | 0.80 | none | wider, very soft edge, ~20 % loss |
| SPREAD (spread lens) | `min(75, 1.6 h)` | 0.50 | 0.90 | none | beam widened |
| HONEYCOMB | `0.9 h` | 0.06 | 0.70 | none | hard cut-off, louvre loss |
| OVAL | `h` on the long axis | cookie edge | 0.85 | oval, short/long = 0.5 | elliptical pool |
| WASH | 6.3 | 0.50 | 1.0 × 2.0 | wash gradient | aimed at the wall |

All numbers are initial values, tuned on the probes of section 12 and then pinned.

### 6.2 Intensity (flux-aware, compressed)

`I = 6 × 0.9 × lumenScale × override.intensity × T × boost(a)`, `boost(a) = clamp(√((1 − cos 50°)/(1 − cos a)), 0.7, 3)`, `boost(50°) = 1`.
- Today the intensity does not depend on the cone: a 10° spot is as bright on axis as the 50° one, so narrowing dims the total flux. True flux conservation is `I ∝ 1/(1 − cos a)` (×7.3 at 18°); with ACES it would blow out (`E = 5.5`, 229/255), hence the square root and the cap 3.
- Applies only to items with an explicit `beam` or `optic`; legacy items keep `boost = 1`, `T = 1`.
- Worked numbers (ceiling 2.6 m, light at 2.58 m, floor albedo 0.6, ambient 0.15, ACES; script in the review log): beam 100° → E 0.76, 124/255; 60° → I 8.8, E 1.24, 156; 36° → I 14.6, E 2.04, 187, pool radius 0.84 m; 24° → I 16.2, E 2.27, 192, radius 0.55 m. Pixel values are the probe targets of 12.2.

### 6.3 Oval (cookie vs two cones)

| | Cookie (`SpotLight.map`) | Two cones |
|---|---|---|
| Slots | 1 | 2 of 6 (halves the budget: unacceptable) |
| Shape | true ellipse, soft edge | a peanut |
| Cost | one texture read per lit fragment per mapped spot | two spot lights per fragment |
| Risk | program recompile when the first map appears; map-only lights depend on three's r186 ordering | none |

Decision: cookie. Details:
- Texture: procedural 64×64 `DataTexture`, `NoColorSpace`, white ellipse with a smooth edge, black outside. No asset, no licence. The map's square circumscribes the cone (fov `2 × angle`, focus 1), so the ellipse spans the cone's full width on one axis and 0.5 of it on the other.
- `castShadow`: the `map` docs say it is disabled without `castShadow` (`SpotLight.js:105-116`) but the r186 code samples map-only lights (`WebGLLights.js:153-157`, `lights_fragment_begin.glsl.js:123-141`). Verify with a pixel probe in 20b. Fallback if it fails: `castShadow = true` for oval lights only (costs a shadow map each; they would then count against `interiorShadows`).
- Orientation: `texture.matrix` is not applied to light maps, and a vertical aim is degenerate (1.3). The long axis follows the item's yaw (`placedItemRotationY`, `lighting.ts:470`): offset the cone target by 1e-3 m horizontally perpendicular to the wanted long axis. The map's u-axis is then perpendicular to the horizontal aim offset (Matrix4.lookAt), a 0.02° tilt (1e-3 m over 2.58 m). Verify in 20b with a probe at 0°/45°/90° yaw.
- Recompile: `numSpotLightMaps` changes the program key (`WebGLPrograms.js:480,487`). A scene without a cookie light keeps `numSpotMaps = 0` (the "no recompile on toggle" test `Lights.cv216.test.tsx:160` stays green). Rev 2 (14.3) replaces the earlier "pad all six slots with maps": maps are padded to a fixed K, measured per device class, never to all six.

### 6.4 Wall-washer

- Eligibility (pure, in the engine): item `anchor === 'CEILING'`, and the XZ distance from the spot to the nearest wall segment of `wallsOf(room.floorPolygon)` (`distancePointToSegment`, `geometry.ts`) is ≤ `WASH_MAX_WALL_DISTANCE = 0.9 m`. Default-spot layout keeps ≥ 0.6 m (0.4 m fallback) from walls (`defaultSpots.ts:50-51`), so default spots qualify. Ties: lowest wall index. Deterministic per frame; no hysteresis.
- Not eligible: the effective optic falls back to CLEAR and the UI shows the chip disabled with a hint; the stored `optic` stays `WASH` so moving the spot back re-enables it (no silent loss of the user's choice).
- Aim: `target` = the foot of the perpendicular on the wall, at height `0.5 × light.y`. Not a user control and not stored.
- Cone: half-angle = angle between the aim axis and the ray to the wall point 0.25 m below the light, + 3°, clamped 30..60°; penumbra 0.5. Example (wall 0.5 m away, light at 2.58 m): axis 21.2° from the vertical, edge ray 63.4°, half-angle 45.2°.
- Asymmetric spread: a symmetric cone on a wall gives a hot top (the wall point 0.5 m below a spot 0.5 m away has `E = 8.4`, 239/255) and a dark bottom (`E = 0.33` at 2.0 m below). The wash cookie is a vertical gradient (the map's v-axis follows world up when the aim is tilted) with weight `min(1, E_target / E_raw(drop))`, `E_target ≈ 1.0`, bucketed by `wallDistance / lightHeight` in 0.1 steps (≤ 8 textures, 64×64). Intensity gain ×2 lifts the lower wall. Acceptance in 12.2. Fallback if the cookie is dropped from wave 1: aimed cone only (hot top, softened by penumbra 0.5); decision for the architect.

### 6.5 Constrained to what the product accepts

`resolveFixtureLights` receives `FixtureDims.light` (the spec). Effective values: `optic` is used only if it is in `accepts` (or equals the built-in `optic`); `beam` only if it is in `beam_options` (when the product has a spec; a product without a spec accepts any beam 10..160 and no accessory); `colorTemp` is passed through. Anything else is ignored (legacy look) and the UI repairs it on the next edit. No error, no validation issue.

### 6.6 Mobile cost and budget

- Touch: 6 slots, 1 shadow caster (`lighting.ts:307-319`); lamp shadows are on-demand (`Lights.tsx:465,483`). Optics add no shadow casters and no lights. Only OVAL/WASH add up to 6 map reads per lit fragment, and only in scenes that use them. Textures total < 100 KB.
- `high` quality area lights (desktop) are unaffected: they apply to PANEL/LINEAR only (`Lights.tsx:57-59`).
- Budget: one spot = one slot whatever its optic. Wash and oval are more expensive per fragment, not per slot.

## 7. `mergeSpots` with mixed optics

> Rev 2 (14.6): the key is the resolved `(angle, penumbra, cookie, colour hex)` of the stored values; legacy-only pairs merge exactly as today; explicit WASH/OVAL rank 1.5. Points 1-2 below are replaced accordingly.

Today any two over-budget SPOT units within 1.5 m / 0.3 m merge regardless of colour or cone and take the first member's colour (`lighting.ts:543-592`). New rules, applied only when a member has an explicit `beam` or `optic` (pure legacy scenes merge exactly as today):

1. Merge only when `optic`, `beam` and `colorTemp` are equal (CCT is now visible: a 3000 K and a 6500 K spot must not become one light with the first one's colour).
2. OVAL and WASH never merge (orientation / wall-bound).
3. The widening (+10°, ≤ 90°) is skipped for HONEYCOMB (hard edge) and capped at 75° for the others.
4. Intensity law of merged units: see 11.3 (P4); until decided keep `√n × mean`.
5. Overflow that cannot merge is cut by the existing slot order (shadowRank, then distance to centre); the cut items are "glow only" (existing badge `StyleSheets.tsx:1590-1597`).

`allSpotsLit` for the default layout (`defaultSpots.ts:323-352`) must simulate the exact P9-stamped fields and the scene's `look` (rev 4, 14.15.4); the earlier "unchanged, default spots carry no optic" no longer holds.

## 8. Editor UI (tr/en)

- Toolbar (`PlacedItemMesh.tsx:396`): replace `SpotAngleInput` by "Işın açısı / Beam angle" showing the FULL angle. Legacy items show `2 × angle` (an item at 50 shows 100°); the migration is display-only. Writing a value stores `beam` and removes `angle`. Products with a spec: chips from `beam_options` ("Dar 12°", "24°", "36°", "Orta 60°", "Geniş 100°"); products without a spec: the numeric field 10..150 (as today, in full angle; a legacy stored half-angle above 75° shows 150 and still renders as stored until edited). The recess field and its rules are untouched.
- Lighting sheet per spot (`StyleSheets.tsx:1575-1669`): add (a) "Optik / Optic" chips: Yok, Opal/yumuşak, Petek, Yayıcı lens, Oval lens, Duvar yıkayıcı, limited to `accepts`; WASH disabled with the hint "Duvara 90 cm'den uzak" when not eligible; (b) beam chips (same as the toolbar); (c) the CCT chips from the product's `cct` (labels "Sıcak 2700 K", "3000 K", "Nötr 4000 K", "Soğuk 6500 K"); a product without a spec keeps today's chips 2700/4000/5500 (`tr.json:3250-3252`); a product with `cct_range` shows the in-range chips.
- Placement and swap (14.7: one choke point `stampSpotLook`): placing a product with a spec writes a snapshot of `beam` ONLY (never `colorTemp`), and only when it differs from the legacy look; swapping keeps `beam`/`optic` when the new product accepts them, otherwise drops them and shows the existing placement notice ("Optik bu üründe yok" / "Optic not available on this product"), never silently (decision 5). Default spots (`withDefaultSpots`, `editor.store.ts:2795-2809`) keep their entry as is.
- Duplicating an item copies the entry (already true, `editor.store.ts:1904-1911`).
- Accessibility: chips are `aria-pressed` buttons, min 44 px, as the existing CCT chips; the disabled WASH chip has `aria-describedby` to its hint.
- New i18n keys under `editor.*` in `tr.json` and `en.json`: `beamAngle`, `beamAngleFor`, `optic`, `optic.{none,opal,honeycomb,spread,oval,wash}`, `opticWashFar`, `opticNotAccepted`, `cct3000`, `cct6500`. `editor.spotAngle` stays for legacy product-less fields until 20d removes its last use.
- Light data is never shown in lists or cards (decision 1); the editor product picker shows no light data either.

## 9. Catalogue

> Rev 2 (14.2, 14.9): wave 1 = the static map, no importer step, no record change, no description change. 9.2 and 9.3 describe a later optional step. CRI 90, UGR 19 and a CRI/UGR claim in text are dropped until confirmed.

### 9.1 Specs for the existing 18 spot products

Source: `params-16c1.json` / `params-04g.json` photometry (`beamDeg`, `lumen`, `watts`, `cri`, `colorTemp`) plus the size table (`object-import.ts:233-243`).

| Product set | `beam_deg` | `beam_options` | `cct` / default | `cri` | `ugr` | `accepts` (proposal) |
|---|---|---|---|---|---|---|
| slim 80–200, rec 80–200 | 100 | 24, 36, 60, 100 | 2700, 3000, 4000, 6500 / 3000 | 80 | — | OPAL, HONEYCOMB, SPREAD, OVAL, WASH |
| cyl 60–110 | 60 | 24, 36, 60, 100 | same | 80 | — | same |
| recd 60–110 (deep anti-glare) | 60 | 24, 36, 60 | same | 90 | 19 | SPREAD, OVAL, WASH (no OPAL: it defeats the anti-glare body; HONEYCOMB is redundant) |

CRI 90 and UGR 19 for the deep family are catalogue claims to confirm (the generator says 80 for all, `params-04g.json`).
Lumen/watts per size from the existing table; `lumenScale` and `SPOT_LUMEN_BY_PRODUCT_ID` stay as the engine's lumen source in wave 1 (the mirror map and its API equality test, `defaultSpotProduct.ts:3-10`); a later slice reads `lightSpec.lumen` and deletes the mirror.

### 9.2 Importer step

- New pinned data file `packages/catalog-manifest/data/object-light-specs.json` keyed by `assetId`, plus a strict zod schema and a hash pin (like `OBJECT_SET_PINS`). Not inside `ObjectRecord`, so the `c1` and `rec` record hashes do not change (`object-import.ts:10-12`).
- New idempotent step "light-spec upsert" after the object apply: INSERT … ON CONFLICT per product; CONFLICT if a row exists with a higher `revision` (owner/admin edits win, as for families). Rollback deletes only rows of this batch.
- Generator: `gen_light.py` photometry validation (`:170-176`) gains the new keys (`cct`, `beamOptions`, `accepts`, `ugr`) so the params file stays the single source; `colorTemp` stays as the default CCT.
- ABO import: no light data exists (importer does not read any); those products have no spec and keep today's behaviour.

### 9.3 Description text

- `lightDescriptionTr(spec)` in catalog-manifest: `"{beam_deg}° ışın açısı · CRI {cri} · {cct_default} K"` plus ` · UGR<{ugr}` when set, e.g. "100° ışın açısı · CRI 80 · 3000 K". Lumen is not printed (it drives the price rule, `object-import.ts:160-177`; ask, section 14).
- Appended as a last line to the description of the 18 products, not to the list. Description length stays below 600 (`object-import.ts:677`); brand/length gate unchanged (`:1082-1086`).
- Mechanism: the generator `descriptionTr` is part of the frozen record hash, so the text is applied by the light-spec step (an UPDATE of `description`), not by regenerating records. This bumps `content_version` and queues the 18 products in post-publication moderation (`schema.prisma`, `moderatedVersion`); the platform vendor's products should be marked reviewed in the same migration (question to the architect).
- Search: the tsvector includes the description, so "36°" becomes searchable; accepted.

## 10. Validation, AI, other consumers

- No validator, no price, no stock, no clearance changes (1.4).
- AI: no change in wave 1. The proposal pipeline never writes `fixtures[]`; existing entries stay protected (`existing-suggestions.ts:74-75`).
- Low-light estimate: unchanged in wave 1. Optics do not change lumen. (CCT/optic transmission in the estimate is out of scope.)
- Mobile app: the editor is the same web code in a WebView; no native light code.
- Capture/detector classes (`captureChecks.ts:340-347`) are unrelated.

## 11. Spot brightness and beam quality (owner answered 2026-11-10: all four problems in scope)

Owner (2026-11-10): the spots "do not light the way I like and are not bright enough". The detail is still pending; below is what the code does, with numbers (ceiling 2.6 m, spot at 2.58 m, floor albedo 0.6, three.js 0.186 physical lights, R3F default ACES exposure 1; computed with the shipped shader formulas, scratch script in the review log).

### 11.1 Findings

1. A default spot is not dim by itself. Ø100: `I = 6 × 0.9 × 1 = 5.4 cd`; floor under it `E = 5.4/2.58² × 0.93 = 0.76`, pixel 124/255 for a WHITE light (rev 2: the real light is orange, see item 11), against 30/255 for the ambient alone (`lighting.ts:178,452-456,66-74,710`). A Ø200 is ×3 (`defaultSpotProduct.ts:100-105`).
2. The cone is the widest on the market and fixed: 50° half-angle = 100° full, no matter the product. The pool at the floor is 6.1 m wide, its fully lit core 4.0 m (`lighting.ts:158,163`). The cylinder and deep-recessed products have `beamDeg 60` in their data (`params-16c1.json`, `params-04g.json`) but render at 100° like the slim ones: the product's own look is missing.
3. Beam angle does not change intensity (6.2). Narrowing the cone (override 10°) shrinks the pool and dims the total light instead of making it brighter, the opposite of a real spot.
4. Overlap, not dimness, flattens the floor. A default grid has a 1.2–1.5 m pitch (`defaultSpots.ts:52-54`) with 6.1 m pools; all six slots overlap, floor `E` reaches 4.7–5.1 (224–227/255, the ACES shoulder) with no visible pools or scallops.
5. Everything that is not the floor stays dark. The cone aims straight down (`lighting.ts:463-465`): a wall 2 m away is lit only below ≈1.7 m under the lamp (px ≤ 59, ambient 30); nothing lights the ceiling. There is no bounce/GI; the ambient is 0.15 by day and 0.07 at night (px 30 / 12). The sealed-dark look was an owner decision (`lighting.ts:702-709`) and "no ambient-light increase" was decided for the spot work (`CV2-16c1-spot-product.md:14`). A wall near a spot (0.6 m) is bright (E 2.0, 186/255): walls beside default spots are fine, far walls are dark.
6. Distance cut-off 6 m: factor `(1 − (d/6)⁴)²` at the floor centre 0.93 (ceiling 2.6) / 0.81 (3.4 m); at the cone edge 0.64 / 0.17. High ceilings dim the pool, mostly its edge (`lighting.ts:66-74`; the test `lighting.test.ts:314` only requires `distance > 3/cos 50°`).
7. Slots and merge: 6 lights (`lighting.ts:153`). A merge keeps `√n × mean`. Against a flux-conserving law (the cone also widens from 50° to 60°, so `n × (1 − cos 50°)/(1 − cos 60°) = 0.714 n`): pair 1.41 vs 1.43 (about neutral), triple 1.73 vs 2.14 (81 %), four 2.00 vs 2.86 (70 %); rev 1 compared with an equal cone and overstated the pair loss. A room with 10 default spots merges four pairs (about flux-neutral, +10° wider cones); the loss is in larger clusters and in cut or glow-only spots. Chandelier and pendants rank before spots (`:47-57`) and take slots; slots are ordered by distance to the room centre, so overflow cuts the spots nearest the walls first, exactly those that would light the walls. Rooms past ≈ 45 m² have glow-only spots (`defaultSpots.ts:90`).
8. Shadow casters: only the first 2 (desktop) / 1 (touch) cast, 512 px maps (`lighting.ts:307-319`). At 100° a texel is ≈ 1.2 cm at the floor; no acne issue seen in code. Not a cause of dimness.
9. Tone mapping: ACES filmic exposure 1 (`Viewport.tsx:267-304`): dark values stay dark (ambient 30/255) and overlapped highlights crush (E 3 → 220+). That gives "dim room, white floor". Changing exposure would change every design's image: not proposed.
10. Product/optic data does not influence rendering at all (lumen maps only to a clamped scale 0.4..3, no beam, CCT only by override). The 200 lx design target (`defaultSpots.ts:43`) and the render are on unrelated scales (the render unit is ≈100 lx per irradiance unit if calibrated by the Ø100 under-spot value 0.76 ≙ 77 lx physical).
11. (Rev 2, probably the biggest lever.) The colour of the light is never luminance-matched. A default spot carries `colorTemp 3000` (`defaultSpots.ts:41`, written into its fixtures entry at `editor.store.ts:2795-2809`); `kelvinToHex(3000) = #ffb16e` (`lighting.ts:680-700`) has linear luminance 0.538 against 0.896 for the unmodified fixture colour `#fff2d6` (`lighting.ts:177`). So a default spot is ≈ 40 % dimmer and orange. The 124/255 of item 1 assumed a white light; with the real colour the floor under a default Ø100 spot is RGB 121,82,55 by day (113,72,42 at night), luma proxy 90 (an unmodified fixture: 124,117,103, proxy 118). The same applies to every 2700 K (Y 0.496, ×1.81) and 4000 K (Y 0.682, ×1.31) override chosen in the lighting sheet; 5500 K and 6500 K are about neutral. Numbers: `CV2-20-scripts/default-spot.mjs`. The pixel values in item 4 and in 11.3 are white-light values unless stated.

### 11.2 Owner answer (2026-11-10): all four are real

(a) Not bright enough: the colour luminance (item 11: 3000 K ≈ 40 % dimmer than the same lamp with the neutral fixture colour), the constant intensity over beam (item 3), dark walls and ceiling (item 5). (b) Too orange: `kelvinToHex(3000) = #ffb16e` is the colour an unadapted eye sees (11.3 P8). (c) Wrong distribution: a flat 100° flood on the floor, walls dark, no per-product look (items 2, 4, 5). (d) Merging more than 6 spots loses light: triples and quads (item 7) and the cut-order that drops wall-side spots first. Plus the owner's ceiling remark (11.4).

### 11.3 Proposed fixes (numbers, tests, effect on existing designs)

| # | Change | Numbers | Test | Existing designs |
|---|---|---|---|---|
| P0 | Baseline probe (14.4): night, default template room, real floor materials, Playwright pixel reads, colour factor pinned; recorded BEFORE any change | the numbers become the before/after table of every later slice | Playwright, committed with the baseline numbers | none (measure only) |
| P1 | Product-true beam, flux-aware intensity (6.1, 6.2) | beam 36°: angle 18°, penumbra 0.2, `I = 14.6`; floor px under the spot ≥ 1.4 × the 100° spot (187 vs 124); pool radius 0.84 ± 0.1 m (px ≤ ambient + 10 at r = 1.3 m) | engine unit + Playwright floor probe at night | NO: only items with explicit `beam`/`optic`. Default spots have no `beam` and the 18 products are 100° or have no stamp (14.7), so P1 and P2 do NOT change default-spot rooms (and therefore will not answer the owner's complaint about them) |
| P2 | Wall-wash optic (6.4) | spot 0.5 m from a wall: wall px 105..140 (E 0.66..1.0) for drops 0.5..2.0 m below the lamp at night, vs the raw aimed cone 238 at 0.5 m and 71 at 2.0 m | Playwright wall probe, ±25 % of the mean over 0.6–2.3 m height | NO (explicit optic) |
| P7 | Luminance-neutral colour (item 11): `intensity × (0.896 / Y(kelvinToHex(colorTemp)))` for a light with a `colorTemp` override; the colour itself stays orange | 3000 K ×1.66, 2700 K ×1.81, 4000 K ×1.31, 6500 K ×0.90; default Ø100 spot floor luma proxy 90 → 118 (day) | engine unit (factor per Kelvin) + Playwright floor probe vs P0 | YES: every default spot and every design with a `colorTemp` becomes ≈ 1.7× brighter; gate behind `lighting.look` like P3–P5 |
| P8 | Less orange colour (owner (b)): partial adaptation, mix the light colour toward white by 0.5 in linear light before use (fixture light and body glow colours only, 14.15.11); P7's factor is computed on the mixed colour | 3000 K: linear rgb (1.00,0.44,0.16) → (1.00,0.72,0.58), Y 0.538 → 0.769, P7 factor 1.16; floor under a default spot RGB 121,82,55 → 132,114,104 (a warm white) | engine unit (mix and factor per Kelvin) + Playwright hue probe, relative to the 6500 K reference (rev 5, 14.16.2): floor R/B under a spot ÷ the reference R/B ≤ 1.6 (today 2.3–2.6), white wall at 1.2 m R/B ≤ 1.5 (today 2.0–2.2) | YES (every `colorTemp` light changes hue); behind `lighting.look` |
| P3b | Ceiling bounce term (11.4; revised in 14.15.8): ground-only `HemisphereLight` at the scene root, intensity `min(0.25, 0.06 × ΣΦ / A_floor)` over the flux of all ON fixtures, ground colour the flux-weighted mean of the P8-mixed colours (luminance-normalised) | 6 default spots in 20 m²: b 0.218, ceiling (albedo 0.8) night 18 → 68, day 39 → 82; with P7 + P8 b 0.25 → 74 / 88; the floor is untouched, walls get half | Playwright ceiling probe on the sealed P0 room: night ≥ 60 (baseline 19), floor ± 2; intensity 0 without `look`; 57-A probes green. Rev 5: recomputed with the real counts, `b = min(0.30, 0.03 × ΣΦ / A_floor)`, 14.16.3 | YES for lit rooms; behind `lighting.look`; the owner decides P3 vs P3b as one choice (it reintroduces a ground-only hemisphere that 57-A removed) |
| P6b | Spread slot order (owner (d)): inside the SPOT rank, order by farthest-point sampling from the room centre instead of nearest-centre-first, so the 6 slots cover the room and the cut falls on clustered spots, not on those near walls (seed, tie-breaks and the separate shadow-caster set: 14.15.9). Rev 5: demoted, the real default rooms have no glow-only spots (14.16.2 item 2) | 10 spots in 5×4 m: the 6 lit ones span ≥ 90 % of the room's floor bounding box (today the 4 outermost are merged or cut) | engine unit on slot order | YES, only over-budget rooms; behind `lighting.look` |
| P9 | Default distribution (owner (c); rule in 14.15.3): default spots of a NEW room are stamped with explicit fields: `beam 60`, and `optic WASH` only for non-corner perimeter spots with an inner row behind them (≤ `min(COOKIE_SLOTS(touch), ⌊n/3⌋)` washers, none in rooms under 3 rows/columns) | interior pool radius 1.49 m (pitch 1.2–1.5 m, so pools overlap evenly instead of flooding); washers light the walls (P2 numbers) | P0 baseline vs after: night floor min/avg uniformity not below P0, wall points rise | NO: explicit fields on new default spots only (they already have fixtures entries, `editor.store.ts:2803`); needs 20a1, 20a2, 20b (20f2) |
| P3 | Lamp bounce fill: `ambient += min(0.18, 0.03 × Σ lit spot intensity / 5.4)` (≈ +0.03 per default-equivalent spot) | night, sealed 5×4 m room, 6 default spots: wall px at 1.2 m ≥ 45 (today 12–18); unlit room unchanged (stays at 0.07, so the sealed-dark decision holds) | Playwright night probe: lit room wall ≥ 45, unlit room ≤ 15 | NIGHT ONLY (rev 2): by day the same +0.18 lifts the sealed-room floor from 30 to 61/255, against the "under 35/255 by day" calibration of task 57-A (`lighting.ts:702-709`; `CV2-20-scripts/default-spot.mjs`). YES for every design with lit lamps; needs the owner to lift "no ambient-light increase" and a design-level switch `lighting.look` (absent = legacy) or an explicit global change |
| P4 | Flux-conserving merge law (owner (d)): `I = Σ I_i × (1 − cos a_max)/(1 − cos(a_max + 10°))`, capped at 3 × the mean of the members' original intensities, applied per merge step, widening cap 75° under `look = 2` (14.15.10); rev 5: under `look = 2` the merged cone also covers the members' wall footprint, `a_new = min(75°, atan(tan a_max + d_max/0.5 m))`, 14.16.4; acceptance: sealed room wall at 2.0 m night Lp ≥ 60 (baseline 20), floor min/avg ≥ 0.90 (replaces `mean × √n`) | for 50° members: pair 1.43 (today 1.41), triple 2.14 (1.73), four 2.86 (2.00) × the member intensity | engine unit on `mergeSpots` | YES, only over-budget rooms (> 6 lights); behind `lighting.look` |
| P5 | Distance cut-off for tall rooms: `distance = max(6, 1.4 × y/cos a)` | ceiling 3.4 m: edge factor 0.55 instead of 0.17; 2.6 m rooms stay 6 (unchanged) | engine unit (y = 3.38, a = 50° → 7.4) | YES for ceilings > ≈ 3.0 m; apply only to items with explicit `beam` (decision 5) or behind the switch |
| P6 | 8 desktop slots (touch stays 6) | +33 % light-loop cost per fragment | frame-time measurement first | YES for scenes with > 6 lights; only if P1–P4 are not enough; needs a perf budget from the owner |
| — | Tone mapping, exposure, ambient base | unchanged | — | would change every image: NOT proposed |

P1 and P2 are the heart of wave 1 (new, explicit, safe). P3–P6 are optional, global and need the owner's yes; they are separate slice 20e. If the owner approves a global change, it rides on one design-level field `lighting.look?: 2` stamped on new designs and offered as an opt-in switch for old ones ("Yeni ışık görünümü"), so decision 5 holds.

### 11.4 The dark ceiling, a recessed default, and what actually helps

Owner: "Işık odanın tavan kısımlarını karanlık bırakıyor, belki gömülü spotta düzelir. Bence varsayılanda da gömülü spot kullanılsın."

- Physics, honestly: a recessed downlight lights the ceiling no better than a surface spot, in the renderer and in reality. The cone aims down from 2 cm under the ceiling plane (`lighting.ts:463-465`), so the ceiling plane is never inside the cone (a surface spot's own body glows, `glow 0.3`, but lights nothing). A recessed fixture hides the source in a can, so it even lights the plane around its ring slightly less. A room lit only by downlights has a dark ceiling in real life too; designers fix it with wall washing, cove/indirect light, uplights, or by letting floor and wall bounce light up.
- The renderer has no global illumination: the ceiling gets ambient only (0.15 day / 0.07 night, `lighting.ts:710-711`), so a white ceiling is about 39 / 18 of 255 (`CV2-20-scripts/default-spot.mjs`). A real room's ceiling is lit by bounce: the lit floor and walls (average floor irradiance of a 6-spot 20 m² room ≈ 1.8 render units, a floor-albedo-0.5 bounce onto the ceiling is of the order 0.4, several times the base light).
- What a recessed default does give: a clean ceiling (a hole and a trim ring instead of a 35 mm disc), no fixture body glow standing out, product-true photometry later (Family B deep anti-glare), and what a downlight is expected to look like in a Turkish interior (gömme spot). It does NOT fix the ceiling.
- What fixes the ceiling: (1) P3b, a ceiling-bounce hemisphere term scaled by the lit lamp intensity (cheap: one light, mounted always at intensity 0 for the legacy look so the light count in the shader never changes; three's hemisphere light gives a face with normal n `mix(ground, sky, 0.5 n·up + 0.5)` (`lights_pars_begin.glsl.js:222-231`), so black sky + lamp-coloured ground lights the ceiling underside fully, a wall half and the floor not at all); (2) P3, the uniform lamp bounce, as an alternative if the owner prefers one knob; (3) wall-washers (P2, P9) light the wall up to the ceiling line, which makes the ceiling edge read lit; (4) the user's own LED strips and uplights (existing LED_STRIP fixtures) when they want a lit ceiling. P3b is the proposal; it needs the owner's answer on the base-light decision (open questions, section 0).

## 12. Tests and probes

### 12.1 Unit (vitest, `packages/scene-engine`, `packages/scene-schema`, `apps/api`)

- Legacy pin: for every scene in the existing fixtures, `resolveFixtureLights` equals a stored snapshot when no item has `beam`/`optic`.
- `spotOptics`: table of 6.1 (angle, penumbra, gain) incl. clamps; `boost(50°) = 1`; 36° CLEAR → 14.6 ± 1 %.
- Constraints (6.5): optic not in `accepts`, beam not in `beam_options` ⇒ legacy output.
- Wash eligibility at 0.89 / 0.91 m, corner tie, non-ceiling anchor, aim target and half-angle (45.2° for the worked example).
- `mergeSpots` mixed optics (7), including "legacy scene merges as before".
- Schema: `beam` 10..150, `optic` enum, `CLEAR` rejected in `optic`, absent keys parse unchanged; `ProductLightSpecSchema` bounds; CHECK parity test for the SQL.
- API: `lightSpec` present in editor payload, absent in card/list/detail payloads; migration up/down; importer idempotency and pin; description generator and the 600 limit.
- Store: `setFixtureLight` writes `beam` and removes `angle`; swap keeps/drops with a notice; copy keeps.

### 12.2 Browser probes (Playwright, scratch DB per 14.16.2, ports 3101/5274)

- P0 baseline first (14.4), then the spike (14.4).
- Floor and wall pixel probes of section 11.3 (P1, P2), night mode, fixed camera, tolerance bands.
- OVAL: footprint axis ratio 2:1 ± 15 % at yaw 0°, 45°, 90°; map-only works without `castShadow` (else apply the fallback of 6.3).
- Program recompiles: none when toggling lamps or changing beam/optic among non-oval options; exactly one when the first oval appears.
- Frame time on a touch-emulated profile: no regression for non-oval scenes; oval/wash scenes measured and recorded.
- Existing e2e `lighting.spec.ts:105-125` is updated: the angle control is now "Işın açısı" (legacy product: 100 shown for a stored 50).

## 13. Split, order, risks

### 13.1 Parts (superseded by 14.11)

See 14.11 for the order spike → 20a1 → 20a2 → 20d → 20b → 20c → 20e.

### 13.2 Risks

- Cookie path depends on three r186 internals (map-only ordering, degenerate `lookAt`); mitigated by probes and the `castShadow` fallback. A three upgrade needs the probes re-run.
- Program recompile hitch when the first oval appears; accepted once per scene state, measured on touch.
- `ObjectRecord` pins: avoided by the separate data file; if the architect prefers records, c1/rec pins move.
- Description update queues 18 products for moderation (9.3).
- Full-angle UI for legacy items (shows 100 for a stored 50) may confuse; the label names "Işın açısı" and the value is simply the cone's full width.
- Optics default tuning (6.1) is subjective; the probes pin numbers but the owner must judge the look on real screens (phone and desktop).
- Over-budget scenes with oval/wash can leave unmergeable lights, so more glow-only spots; the existing badge explains it.

## 14. Rev 2 (architect review), rev 3 (owner answers), rev 4 (architect review of rev 3) and rev 5 (S0 and P0 results) applied (overrides earlier sections)

Review verdict: APPROVE WITH CHANGES. Where this section and an earlier one differ, this section wins.

### 14.1 Wrong facts fixed inline
- Distance factor at the floor centre of a 2.6 m ceiling is 0.93 (`(1 − (2.58/6)⁴)²`), not 0.96 (11.1 items 1 and 6). `E = 0.757` was already right.
- Server catalogue path is `apps/api/src/rooms/designs.service.ts` (`:920-1004`, fixtures map `:994`), not `catalog/`.
- Beam range is 10..150 everywhere (14.8), not 10..160.
- The placement snapshot never writes `colorTemp` (14.7); earlier text said it did.
- "Pad all six spot slots with maps" (6.3) is withdrawn (14.3).
- All 11.1/11.3 pixel values assumed a white light. The real colour of a default spot is orange and ≈ 40 % darker (11.1 item 11).
- The placement entry points are `addItem` (`editor.store.ts:565`), `addBundle` (`:573`, impl `:3827`), `replaceItem` (`:3985`), `swapFamilyMember` (`:3998`); there is no `addProduct`.

### 14.2 Wave 1 data: a static map (overrides 3, 9)
- `packages/scene-engine/src/lightSpecs.ts`: `LIGHT_SPEC_BY_PRODUCT_ID: Readonly<Record<string, { beamDeg; beamOptions; cct; accepts }>>` and `lightSpecOf(productId)`, keyed by the same 18 product ids as `SPOT_LUMEN_BY_PRODUCT_ID` (`defaultSpotProduct.ts:46-67`). Only fields the engine or UI read: `beamDeg`, `beamOptions`, `cct`, `accepts` (values as the 9.1 table; `cri`, `watts`, `ugr` and the CRI 90 / UGR 19 claims are dropped until confirmed).
- Mirrored to the generator params by an API test, exactly like `default-spot-product.spec.ts` (the API depends on both packages): the test reads `tools/catalog-cv216/blender/params-16c1.json` and `params-04g.json` and asserts `beamDeg` equals `photometry.beamDeg`, `cct` contains `photometry.colorTemp`, `beamOptions` contains `beamDeg`, and the id set equals `SPOT_ASSET_BY_PRODUCT_ID`.
- No migration, no payload change, no `ObjectRecord` change, no importer step, no live write. `product_light_specs` (section 3) comes later with the vendor write path, trimmed to the columns actually read.
- A product without an entry has no spec: any beam 10..150 in the numeric field, no accessory, today's three CCT chips.

### 14.3 Cookie texture-unit and varying budget (overrides 6.3 recompile bullet)
- Every cookie map costs one sampler (texture unit) in every lit material, and one `vSpotLightCoord` varying vec4 per spot with a shadow or a map (`NUM_SPOT_LIGHT_COORDS = numSpotShadows + numSpotMaps − numSpotShadowsWithMaps`, `WebGLLights.js:525-526`). Materials already spend units on their own maps, the sun and lamp shadow maps, and the two LTC textures of area lights.
- Rule: a fixed `COOKIE_SLOTS = K` (rev 5, measured in S0: touch 2, desktop 3, derived at runtime with a `LINK_STATUS` guard, 14.16.1). Cookie lights (effective oval or wash, in slot order) take the first K cookies; when the scene has at least one cookie light, exactly K spot lights carry a map, the unused ones a shared 1×1 white; cookie lights beyond K degrade to a plain cone (oval: cone of `h`; wash: aimed cone, penumbra 0.5, no gradient). A scene with no cookie light has `numSpotMaps = 0`.
- Textures: `DataTexture` 64×64 RGBA8 (1×1 white for padding), `minFilter = magFilter = LinearFilter`, `generateMipmaps = false`, `colorSpace = NoColorSpace`, clamp wrap, `needsUpdate = true` once.
- Measure before choosing K, on iOS Safari WebView, Android WebView and desktop: `gl.capabilities.maxTextures` and `gl.getParameter(MAX_VARYING_VECTORS)`; the sampler and varying count of the heaviest material program (a `MeshPhysicalMaterial` with map, normal, ORM, plus the lamp and sun shadow maps and area lights) with K extra maps. Pick the largest K that fits with 2 units and 2 varyings spare. If K = 0 fits on touch, OVAL/WASH chips are hidden on touch and WASH renders as the aimed cone (zero cost).
- Warm the programs: when the optic picker opens (or the scene already has a cookie light) mount the K padded maps and call `gl.compileAsync(scene, camera)`, so the one-time recompile happens at a moment the user expects. Acceptance: picking OVAL afterwards compiles no program (`gl.info.programs.length` unchanged).

### 14.4 P0 baseline and the spike (before 20a1 is frozen)
- **P0 baseline probe.** Playwright, night mode, the default template room with its default spots, the room's real floor, wall and ceiling materials (not a grey albedo), fixed camera, pixel reads at 9 floor points, 4 wall points and 1 ceiling point; the default-spot colour factor (11.1 item 11) pinned by name in the probe; numbers committed next to the spec. Every later slice reports against it. P1 and P2 do not change default-spot rooms (default spots have no `beam`, the products are 100°, 14.7); only P7, P3 and P4–P6 can.
- **Spike S0 (½ day, throwaway harness, no production code).** A map-only `SpotLight` (no `castShadow`) with the oval and wash textures at yaw 0°, 45°, 90°, on desktop Chromium and a real phone (iOS Safari and Android Chrome via a temporary artifact page). Pass criteria: ellipse axis ratio 2:1 ± 15 % and its long axis follows the yaw with the 1e-3 m target offset; the wash gradient follows world up with a tilted aim; no recompile after the first frame; frame time recorded.
- Fallbacks if it fails: wash becomes an aimed cone with penumbra 0.5 and no gradient (hot top accepted, gain 1.0 instead of 2.0); oval is DEFERRED (chip hidden), not approximated with two cones (two slots is not acceptable, 6.3), unless `castShadow = true` on oval lights works (they then count against `interiorShadows`). 20a1 may start only after the spike result, because the schema/engine shape of `cookie` depends on it.

### 14.5 Server/client lit-set agreement
- Wave 1: both sides read the same static map inside `resolveFixtureLights` (as `lumenScale` already does, `lighting.ts:456`), so `FixtureDims` and `designs.service.ts` stay unchanged and agree by construction.
- When the table arrives (20c), `lightSpec` must be included in the design catalogue (`apps/api/src/rooms/designs.service.ts:~920-1004`, fixtures map `:994`), `FixtureDims.light` filled from it, and a parity test must compare web and API lit sets on the same scene.
- Merge keys are computed from stored, unconstrained values (`beam`, `optic`, `colorTemp` as saved). The accept/option constraint of 6.5 only affects how a light is rendered, never the lit set or the slot order; documented in code and in a test.

### 14.6 Merge key and slot rank (overrides 7 points 1-2)
- Key = resolved values of the stored fields: `(angle, penumbra, cookie, colour hex)` from `spotOptics(stored beam ?? legacy 100°, stored optic ?? CLEAR)` and `kelvinToHex(stored colorTemp)` or the default colour.
- Two legacy items (no `beam`, no `optic`) merge exactly as today, including the first-member colour (`lighting.ts:580`); the CCT/colour fix for legacy merges goes behind `lighting.look` as a separate ticket. A pair with at least one explicit item merges only when the keys are equal; a mixed legacy/explicit pair is tested (an explicit CLEAR 100° item with the legacy colour merges with a legacy item; a 36° one does not).
- OVAL and WASH never merge. Slot order: explicit WASH/OVAL items take shadow rank 1.5 (after CHANDELIER 0 and PENDANT 1, before SPOT 2), so they win slots over default spots; only explicit items, default and legacy spots keep rank 2 (`lighting.ts:46-74,431-439`).

### 14.7 Placement snapshot: `stampSpotLook(item, product)`
- One pure choke point in scene-engine returning a `fixtures` patch or null; called from `addItem`, `addBundle` (each member), `replaceItem`, `swapFamilyMember`, and nowhere else. Never from `addDefaultSpots`/`withDefaultSpots` (`editor.store.ts:2795-2809`), never on load or normalise (a test: loading and normalising a design never adds `beam`/`optic`).
- Writes `beam` ONLY, never `colorTemp`, and only when the product has a spec and its beam differs from the legacy look (`beamDeg ≠ 100`: today the cylinder and deep-recessed 60°). Replace/swap keep an existing `beam`/`optic` while the new product still accepts it; otherwise they drop it and show the placement notice (never silent).
- Why only when needed: any `lighting.fixtures` entry makes the item "existing" for the AI and blocks automatic changes (`apps/api/src/ai/propose/existing-suggestions.ts:74-75`). A blanket stamp would freeze every spot.
- Field lists to extend with `beam`/`optic`: the `setFixtureLight` patch type (`editor.store.ts:690-699`), the `next` assembly (`:4775-4784`), the "unchanged" check (`:4797-4807`), `FixtureLightSchema` (`index.ts:469-481`); `copyItem`/duplicate copies the whole entry (`:1904-1911`) and needs no change. The first angle edit on a legacy item removes `angle` when it writes `beam`.
- Design-level stamping for `lighting.look` (P3-P7): new designs get `look: 2` at creation: `emptyScene` (`packages/scene-schema/src/index.ts:669`, used by `apps/api/src/rooms/designs.service.ts:284`) plus the template and configurator creators (enumerated in 20e); absent = legacy; old designs get an opt-in switch "Yeni ışık görünümü".

### 14.8 Beam range
10..150 full angle everywhere: `FixtureLightSchema.beam`, spec `beam_deg`/`beam_options`, UI field and chips, probes. 150° is the widest the render draws (half-angle clamp 75°, 6.1). A legacy stored `angle` (half-angle 10..90) keeps rendering as stored; its display is `min(150, 2 × angle)`, read-only above 150, replaced on the first edit.

### 14.9 Description (optional later step, not wave 1; overrides 9.3)
- If done: only a range wording appended as one last line, e.g. "24–100° ışın açısı seçilebilir · 2700–6500 K" (from `beamOptions` and `cct`); no CRI or UGR claim until confirmed; no lumen.
- Migration keeps `moderated_version` current with the CASE of `20261028150000_catalog_mount_narrowing/migration.sql:66` (`moderated_version = CASE WHEN moderated_version = content_version THEN content_version + 1 ELSE moderated_version END`), so moderated platform products do not re-enter the queue.
- Rollback strips the exact suffix: `UPDATE … SET description = left(description, length(description) − length(:suffix)) WHERE right(description, length(:suffix)) = :suffix`, with the same CASE; products edited since keep their text.

### 14.10 P3 in day mode
P3 applies at night only (11.3). By day the +0.18 lifts a sealed room's floor from 30 to 61/255 against the task 57-A calibration "under 35/255" (`lighting.ts:702-709`).

### 14.11 Re-split (overrides 13.1; superseded by 14.14.4)

| Part | Content | Depends on |
|---|---|---|
| S0 + P0 | Spike (14.4) and baseline probe; throwaway harness and committed numbers | — |
| 20a1 | Schema `beam`/`optic`, `spotOptics()` for CLEAR/OPAL/SPREAD/HONEYCOMB (angle, penumbra, flux law), static `LIGHT_SPEC_BY_PRODUCT_ID` + mirror test, merge key and slot rank (14.6), `stampSpotLook`. No UI. The legacy pin is the first test written | S0 result |
| 20a2 | Pure wash eligibility (outer walls only), aim, half-angle, oval axis/target offset; no render | 20a1 |
| 20d | Editor UI (toolbar, sheet, tr/en), store field lists, e2e; OVAL/WASH chips gated on a render capability flag (off until 20b) | 20a1, 20a2 |
| 20b | Cookies (oval, wash gradient), `COOKIE_SLOTS`, texture settings, warm-up, device measurements; turns the capability on | S0, 20a2 |
| 20c | (Optional, later) `product_light_specs` table, vendor write path, description line; trimmed columns | 20a1 |
| 20e | Brightness look: P7, P3 night, P4-P6 behind `lighting.look`; an A/B image against the P0 baseline shown to the owner before anything ships | P0, owner yes |

Wash eligibility uses only the room's outer walls, `wallsOf(room.floorPolygon)`; columns and partitions (`room.structures`, `index.ts:162,238`) are ignored.

### 14.12 Reproducible numbers
`docs/tasks/catalog/CV2-20-scripts/` (plain node, no dependencies): `aces.js` (ACES and the headline pixel values, albedo sensitivity, colour luminance of kelvin colours), `col.js` (same colour table), `default-spot.mjs` (default-spot colour, P7 factor, sealed-room day/night with P3), `numbers.mjs` (beam law, wash geometry, merge law, cut-off factors). Run `node <file>`. All pixel values are three r186 ACES, exposure 1, sRGB, grey floor albedo 0.6 unless stated; P0 replaces the grey with real materials.

### 14.13 Architect questions: answers recorded
1. Table vs JSON column: neither in wave 1; static map (14.2); table later with the vendor path.
2. `ObjectRecord`: unchanged; any later data goes in a separate file.
3. Description: optional later step (14.9).
4. Cookies: spike first (14.4); K-padded maps, no six-slot padding (14.3).
5. Mechanism: per-item snapshot for P1/P2 (14.7); design-level `lighting.look` for P3-P7 and the legacy-merge colour fix.
6. `lighting.fixtures` gets no `.max()`.
7. Legacy CCT merge: unchanged; the first-member colour fix goes behind `look` as a separate ticket.

### 14.14 Rev 3: owner answers (2026-11-10)

#### 14.14.1 The four problems: cause, fix, gate

| Owner problem | Cause in the code | Fix (11.3) | Gate |
|---|---|---|---|
| (a) Not bright enough | 3000 K colour has luminance 0.538 vs 0.896; intensity independent of beam; dark walls and ceiling | P7 luminance-neutral factor; P1 flux-aware beams; P3b ceiling bounce | P7, P3b: `lighting.look`; P1: explicit items |
| (b) Too orange | `kelvinToHex(3000) = #ffb16e`, the unadapted colour | P8 mix 0.5 toward white (+ P7 on the mixed colour) | `lighting.look` |
| (c) Wrong distribution | one 100° cone for every spot, aimed down, no wall light | P9 default spots of NEW rooms stamped `beam 60` (interior) and `WASH` (within 0.9 m of an outer wall); P1, P2 for user choices | explicit fields on new default spots (no `look` needed) |
| (d) Merging > 6 spots loses light | `√n` law below flux conservation for 3+; slot order cuts wall-side spots | P4 flux-conserving law, P6b spread order, P6 (8 desktop slots) only if still needed | `lighting.look` |

#### 14.14.2 The default spot becomes a recessed spot (NEW placements only)

Verified today:
- The default is `spot-slim-100`, a surface Ø100 × 35 mm: `DEFAULT_SPOT_PRODUCT_ID = 9b0a658e-…` (`packages/scene-engine/src/defaultSpotProduct.ts:11`; canonical `packages/catalog-manifest/src/object-import.ts:151-155`).
- The editor fetches it by id in the new-room intent, `fetchProductsBatch([DEFAULT_SPOT_PRODUCT_ID])`, and `usableDefaultSpot` checks id equality, `SPOT`, `CEILING` and a model (`apps/web/src/editor/usePlaceProduct.ts:70-80,138,146`). It places the spots through `store.applyNewRoomDefaults` → `defaultSpotItems` (y from `pinnedY`, `apps/web/src/editor/editor.store.ts:2766-2792,4880`). That is the ONLY creator of default spots (`applyNewRoomDefaults` calls `defaultSpotItems` and `withDefaultSpots` directly; the store action `addDefaultSpots` has no production caller, rev 4 fix 14.15.1), and it runs only for an empty new room (`defaultSpotsEligible`, `usePlaceProduct.ts:55-67`).
- `isDefaultSpot` compares with that single id (`defaultSpotProduct.ts:17-25`); it drives the design-wide switch, the quota exemption (`exemptDefaultSpotIds`, `packages/scene-engine/src/defaultSpots.ts:508-520`), the lumen (`defaultLumenOf`, `:539`) and the merge simulation (`allSpotsLit`, `:323-352`, positions only).
- A recessed spot already exists in the code and the frozen seed: 9 products (Family A `spot-rec-80…200`, Family B deep `spot-recd-60…110`), ids in `SPOT_LUMEN_BY_PRODUCT_ID` (`defaultSpotProduct.ts:56-66`), data `object-import.ts:251-275`. The Family A default is `spot-rec-100`: ring Ø100, height 68 mm, depth 65 mm, 1000 lm, id `b1e8c47c-3d84-5252-8890-28d966ba3ac8`. Frozen and pinned by PR #85 (69dfab46), params `tools/catalog-cv216/blender/params-04g.json`, set `packages/catalog-manifest/data/object-set-cv216-04g.json`. Family A (depth ≤ 0.077) fits a flat ceiling (usable 0.08, `CV2-04g-recessed-ceiling-spot.md` §2); Family B needs a drop.
- Whether the nine recessed products are in the LIVE catalogue cannot be seen from the repo (S3 is a pinned freeze; the go-live is 04g §10.3). `RECESS_ENABLED` is `false` by default (`apps/api/src/config/env.schema.ts:20`) and in the production example (`infra/.env.production.example:31`); the owner's D12 approval turned it on for CV3-06, not for ceiling spots. With the flag off the editor batch hides recessed products for new placement (`apps/api/src/catalog/products.service.ts:404-428`), so the default fetch returns nothing; a saved recessed design renders as a flush spot and writes are guarded (`apps/api/src/sharing/sharing.service.ts:216-219`).

Spec:
1. New constants `DEFAULT_RECESSED_SPOT_ASSET_ID` / `DEFAULT_RECESSED_SPOT_PRODUCT_ID` (`uuid5('object:renoda-blender:spot-rec-100:product')`) added in `@keyif/catalog-manifest` next to the slim default (`object-import.ts:151-155`; none exists today), and a literal mirror in scene-engine with an equality test, exactly like the existing default id (`apps/api/src/catalog/default-spot-product.spec.ts`).
2. `isDefaultSpot` and `defaultLumenOf` accept BOTH ids (`DEFAULT_SPOT_PRODUCT_IDS`). Existing designs with slim default spots keep their switch, exemption, lumen and look unchanged; no stored item is rewritten.
3. The new-room intent fetches both ids and uses the recessed product when `usableDefaultSpot` passes for it (flag on, available, model present); otherwise it falls back to the slim spot (today's behaviour). The layout (`defaultSpotLayout`) and the 200 lx count are unchanged (same 1000 lm, same Ø100 footprint, hole cap 64 ≥ 36 max spots).
4. New placements only: the intent runs only for an empty new room, so nothing existing changes, with no `look` involved. The choice of product is part of the new-room defaults, not of the render laws.
5. Preconditions before 20f ships: `RECESS_ENABLED=true` in the target environment and the nine products imported live. Both are live/DB changes (backup first, `main` + `infra/deploy.sh origin/main`, owner's go). They are NOT part of S0, P0 or any spec slice and are requested separately.
6. Honest effect: this makes the ceiling cleaner; it does not make it lighter (11.4). The brightness fix for the ceiling is P3b.

#### 14.14.3 Dark ceiling
See 11.4. P3b (ceiling-bounce hemisphere) joins P7 and P8 in the look slice 20e; its base-light consequence is an open owner question.

#### 14.14.4 Step order (replaces 14.11; superseded by 14.15.12)

| Step | Content | Gate / needs |
|---|---|---|
| S0 | Spike: map-only `SpotLight` oval/wash probe (14.4) | none; throwaway |
| P0 | Baseline probe (14.4) | e2e stack only |
| 20a1 | Schema, `spotOptics`, static map, merge key and rank, `stampSpotLook` (default-spot stamping exception in 14.14.6), legacy pin first | S0 result |
| 20a2 | Wash eligibility, aim, oval axis (pure) | 20a1 |
| 20d | Editor UI; OVAL/WASH chips gated on the render capability | 20a1, 20a2 |
| 20b | Cookies, K, measurements; turns the capability on | S0, 20a2 |
| 20f | Recessed default for new rooms (14.14.2) and P9 default stamping | 20a1, 20a2, 20b; `RECESS_ENABLED` live (separate go) |
| 20e | Look slice behind `lighting.look`: P7, P8, P3b (or P3), P4, P6b, (P5, P6); A/B against P0 first | P0, owner answers (section 0) |
| 20c | Optional later: table, vendor path, description | 20a1 |

#### 14.14.5 What the owner still has to decide
Kept open in section 0: P3/P3b night (and day) ambient; lumen in the description; the A/B comparison page.

#### 14.14.6 Amendments to earlier rev 2 rules
- 14.7 "never from `addDefaultSpots`": the exception is P9. For a NEW room the default spots already receive fixtures entries (`editor.store.ts:2803`, `colorTemp 3000`); `defaultSpotItems`/`withDefaultSpots` (not `addDefaultSpots`, 14.15.1) add `beam`/`optic` to those same entries (no new AI side effect, they are already "existing"). Existing designs never get it.
- 14.6 rank 1.5 for explicit WASH/OVAL applies to user-chosen items only; default-spot washes (P9) keep rank 2 and rely on P6b (spread order) so a room does not spend all slots on the perimeter.
- Slot-order and merge changes (P4, P6b) and every colour/ambient change (P7, P8, P3b) are render laws of `lighting.look = 2`; absent `look` = today's code path byte for byte (the legacy pin).

#### 14.14.7 What S0 and P0 need
- Files, S0: throwaway `tools/cv220-spike/index.html` + `spike.mjs` (three 0.186 from the workspace, procedural textures, no assets), a Playwright pixel spec `apps/web/e2e/cv220-spike.spec.ts` (desktop Chromium and WebKit with an iPhone profile), and one temporary artifact page for a real phone (iOS Safari, Android Chrome). Deleted after the report; nothing ships.
- Files, P0: `apps/web/e2e/cv220-baseline.spec.ts` built on the existing default-spots and lighting specs (`apps/web/e2e/default-spots.spec.ts`, and the canvas-screenshot pixel reader at `apps/web/e2e/lighting.spec.ts:163-192`); a committed `docs/tasks/catalog/CV2-20-baseline.md` with the pixel table. Runs on the e2e stack only (API 3101, web 5274, Redis DB 6; rev 5: a scratch database `keyif_cv216_scratch_<8 hex>`, not `keyif_catalog_e2e`, 14.16.2).
- Time: S0 ≈ ½ day (desktop 2 h, phone 2 h); P0 ≈ 1 day with the rev 4 additions (14.15.2: day pass, over-budget room, wall heights, touch run).
- Not needed: any live data, any production or dev database change, any migration, any import, any flag change, any push. S0 and P0 are measurements; the recessed switch (20f) is the first step that needs a live-config decision.

### 14.15 Rev 4: architect review of rev 3 (verdict: ready for S0 + P0, with these changes)

#### 14.15.1 Fact fixes
- `addDefaultSpots` (`apps/web/src/editor/editor.store.ts:4871`) has NO production caller. `applyNewRoomDefaults` (`:4880-4901`) calls `defaultSpotItems` (`:2766`) and `withDefaultSpots` (`:2795`) directly. Rev 3 (14.14.2, 14.14.6) said otherwise; P9 stamping goes into `defaultSpotItems`/`withDefaultSpots` (the fixtures entry with `colorTemp 3000` is written in `withDefaultSpots`, `:2803`).
- No recessed default constant exists in `@keyif/catalog-manifest`: `object-import.ts:151-155` has the slim default only. The spec adds, next to it, `DEFAULT_RECESSED_SPOT_ASSET_ID = 'spot-rec-100'` and `DEFAULT_RECESSED_SPOT_PRODUCT_ID = uuid5('object:renoda-blender:spot-rec-100:product')`; the scene-engine literal (14.14.2 item 1) mirrors it with the equality test.
- §7's last line ("`allSpotsLit` ... unchanged: default spots carry no optic") is wrong once P9 stamps default spots; replaced by 14.15.4.

#### 14.15.2 R1 P0 scope additions
In addition to 14.4, the P0 spec records:
- the R/B ratio of the floor at the under-spot point (today ≈ 2.2; P8 target ≤ 1.35);
- a day-mode pass of the same points;
- a second, over-budget room, 6 × 5 m with ≥ 10 default spots (the lux count gives 15): the lit, merged and glow-only item ids (`litIdsOf`, merge `members`), plus floor and wall points;
- wall points at 0.6, 1.2 and 2.0 m height on a near and on a far wall;
- one touch run (WebKit with an iPhone profile).
P0 therefore takes about 1 day.

#### 14.15.3 R2 P9 wash rule (replaces the P9 wording of 11.3)
- Only a spot that has an inner row behind it may wash (a perimeter spot whose next row inward exists). No wash in a room with fewer than 3 rows or 3 columns. Corner spots never wash.
- At most `min(COOKIE_SLOTS(touch), ⌊n/3⌋)` washers, `n` = the number of default spots (COOKIE_SLOTS from 14.3); chosen deterministically among the eligible perimeter spots by farthest-point spread along the walls (ties by item id).
- Interior spots get `beam 60`; washers get `optic WASH` (and `beam 60` as their base).
- Acceptance (against P0): night floor min/avg uniformity over the 9 floor points not below the P0 value, and the wall points (0.6/1.2/2.0 m, near and far wall) rise.

#### 14.15.4 R3 layout simulation uses the exact stamped fields and the look
`allSpotsLit` builds a fake scene (`packages/scene-engine/src/defaultSpots.ts:340-346`) whose `lighting` has no `look` and no `fixtures`. With P9 it must simulate with the exact stamped fields, so:
- one pure `defaultSpotStamps(room, points, product, look)` in scene-engine returns the per-spot `fixtures` entries (`on`, `intensity`, `colorTemp`, `beam`, `optic`) and is used by BOTH the simulation and `defaultSpotItems`/`withDefaultSpots`, so they cannot diverge;
- the simulated scene carries the `fixtures` entries and `look`;
- test: for a set of rooms (rectangles, L-shape, over-budget 6 × 5 m), a layout reported `allLit` is all-lit in `resolveFixtureLights` of the PLACED scene (same lit set size, same ids).
- Note: `allSpotsLit` still uses the slim `DEFAULT_SPOT_DIMS.height` (0.035) for y (`defaultSpots.ts:338`); harmless, merges compare only relative y.
- Lux estimate: unchanged under washers (`estimateIlluminance` uses lumen × dimmer only, `defaultSpots.ts:548-566`).

#### 14.15.5 R4 split of 20f
- **20f1** (recessed default for new rooms, 14.14.2 + 14.15.6): depends only on the live go (`RECESS_ENABLED` and the nine products imported); can run any time after S0 and P0.
- **20f2** (P9 stamping): depends on 20a1, 20a2 and 20b. Decision: washers are ranked by the SPREAD ORDER (P6b) regardless of `look`: the spread order is applied when `look = 2` OR the scene has an explicit WASH on a default spot (a legacy scene has none, so it stays byte-identical). So 20f2 does not wait for 20e.

#### 14.15.6 R5 the recessed default bypasses the ceiling-recess gates
- `usableDefaultSpot` (`usePlaceProduct.ts:70-80`) additionally requires `ceilingRecessProductRefusal(product) === null` (`editor.store.ts:2390-2397`: a CIRCLE product with no resolved depth, flag off included, is refused).
- `applyNewRoomDefaults` validates the candidate scene (the recessed spots at their layout points) with the same ceiling rules as every other recessed placement (`recess-clearance`, `recess-margin`, `cutout-limit`, `recess-overlap`, `packages/scene-engine/src/recessCeiling.ts`). Any refusal on any spot means the slim spot for ALL spots, never a mix, plus a console warning (and the same notice-free fallback as today).
- Unit tests: flag off; depth unresolved; exactly one spot refused; all pass. E2E for both branches (a flag-on API run, or a mocked batch).
- Test: `defaultSpotIds` can never hold a manually placed `spot-rec-100`: ids are written only by `withDefaultSpots` with generated `${prefix}-ds##` ids; `addItem`, `addBundle`, `replaceItem`, `swapFamilyMember` and copy never add to `defaultSpotIds`, so such an item is not a default spot (`isDefaultSpot` needs the id in the list AND a default product id).

#### 14.15.7 R6 room edits after creation vs recessed default spots (new surface of failure)
A surface slim spot has none of these; a recessed one does (`roomChangeImpact.ts:40-43,140`, `newRecessDropOffenders`, `packages/scene-engine/src/ceilingCheck.ts:187`, which also blocks the server's room-save gate):

| Case | Rule that fires |
|---|---|
| a ceiling area or the ceiling frame is added/moved and its edge crosses a spot | `recess-margin` (`recessCeiling.ts:269`) |
| a drop is made shallower or removed | `recess-clearance` → `newRecessDropOffenders` blocks the save |
| a structure (column, partition) is added over a spot | `STRUCTURE_COLLISION` (any anchor) and the recess rules |
| a wall moves inward so a spot is near or beyond the boundary | `ROOM_BOUNDARY`, `recess-margin` |
| many spots on one plane after a drop splits the ceiling | `cutout-limit` (64 per plane) |

Behaviour options for untouched default spots: (A) block the edit (today's behaviour for recessed spots; hostile for a default the user never chose); (B) re-run `defaultSpotLayout` for the new room and replace the untouched default spots, with a notice; (C) remove the offending default spots with a notice. Recommendation: B for untouched default spots (still in `defaultSpotIds`, product unchanged, entry equal to its stamp), A for any spot the user touched. One test per case and per chosen behaviour. This is an owner question (section 0).

#### 14.15.8 R7 P3b revised (replaces the P3b row and 11.4 formula)
- Flux of ALL ON fixtures of ALL types: `Φ_i = I_i × Ω_i` with `I_i` = the resolved intensity (`lumenScale × override.intensity × T`, × the P7 factor when applied), `Ω = 2π(1 − cos a)` for a cone and `4π` for a point light; including glow-only fixtures (their light is real in the room; the bounce must not drop when the 6-slot budget is exceeded).
- `b = min(0.25, 0.06 × ΣΦ / A_floor)`, `A_floor` = floor polygon area; the factor 0.06 folds utilisation 0.5 and a floor-to-ceiling bounce of 0.12.
- Ground colour = the flux-weighted mean of the P8-mixed fixture colours, luminance-normalised (Y = 1), sky black.
- Numbers (`CV2-20-scripts/default-spot.mjs`): 6 default spots in 20 m²: b = 0.218, ceiling night 18 → 68, day 39 → 82; with P7 + P8 (×1.16): b = 0.25 (cap), ceiling 74 / 88; 10 default spots in 30 m²: b = 0.242, ceiling 73 / 86; walls get half (night wall about 35). Probe target: night ceiling ≥ 60 on the P0 rooms.
- Mount: a `HemisphereLight` at the scene root, position (0, 1, 0) (its direction is the normalised position, `lights_pars_begin.glsl.js:222-231`), always mounted at intensity 0 for the legacy look.
- Tests: intensity exactly 0 without `look = 2`; the light count and program count equal for `look` absent vs 2 (extend `Lights.cv216.test.tsx:160`); the 57-A sealed-room probes stay green (a sealed room has ΣΦ = 0, so b = 0).
- Honest statement: P3b reintroduces a (ground-only) hemisphere light that task 57-A removed (`lighting.ts:702-709`: "in place of the old sky-white hemisphere fill"). The owner decides P3 (uniform lamp bounce) vs P3b (ceiling-bounce hemisphere) as ONE choice; the A/B page shows both.

#### 14.15.9 R8 P6b spread order and shadow casters
- Spread order (farthest-point sampling): the seed is the SPOT nearest the room centre (ties by item id); each next spot is the one farthest from the chosen set (ties by item id).
- The shadow casters stay the nearest-centre ones, computed separately from the slot order (today `castShadow = slot < interiorShadows`, `lighting.ts:527`, and the web mirrors it as slots, `fixtureLights.ts:127`: both must read a per-light flag instead of the slot index when the order is spread). One unit test pins the slot order and the caster set.

#### 14.15.10 R9 P4 per merge step
Applied at each pairwise merge step of `mergeSpots`: `I = Σ I_orig × (1 − cos a_max)/(1 − cos a_new)` with `a_max` the widest ORIGINAL member angle and `a_new = min(a_max + 10°, cap)`, capped at 3 × the mean of the members' ORIGINAL intensities (not of an intermediate merged unit). The widening cap under `look = 2` is 75° (matching the 6.1 shadow-fov clamp); legacy keeps 90°.

#### 14.15.11 R10 P8 scope
P8 mixes only fixture light colours (`resolveFixtureLights` colour) and the fixture body glow emissive colour (`fixtureEmission`, `lighting.ts:622-634`, uses the mixed colour). It does not touch window or sun fill colours (`windowFillLights`, `exteriorLight`) or the CCT chips' swatches. Merge keys use the stored `colorTemp` / the unmixed hex, so they never depend on `look`.

#### 14.15.12 Step order (replaces 14.14.4; superseded by 14.16.6)

| Step | Content | Gate / needs |
|---|---|---|
| S0 | Spike (14.4) | none; throwaway |
| P0 | Baseline probe with the R1 additions (about 1 day) | e2e stack only |
| 20a1 | Schema, `spotOptics`, static map, merge key and rank, `stampSpotLook`, `defaultSpotStamps`; legacy pin first | S0 result |
| 20a2 | Wash eligibility, aim, oval axis, P9 wash rule (pure) | 20a1 |
| 20d | Editor UI; OVAL/WASH chips gated on the render capability | 20a1, 20a2 |
| 20b | Cookies, K, measurements | S0, 20a2 |
| 20f1 | Recessed default for new rooms (14.14.2, 14.15.6) | live go only; after S0 and P0 |
| 20f2 | P9 stamping and the layout simulation (14.15.3, 14.15.4) | 20a1, 20a2, 20b |
| 20e | Look slice: P7, P8, P3 or P3b, P4, P6b; A/B (both P3 variants) against P0 first | P0, owner answers |
| 20c | Optional: table, vendor path, description | 20a1 |

ADR (decision record): P9 stamping is a creation-time decision (explicit per-item fields written when a NEW room gets its default spots); the P4, P6b, P7, P8 and P3b render laws are `look = 2`; both are stamped together on new designs, and a P9 room opened without `look = 2` renders under the legacy laws.

### 14.16 Rev 5: S0 and P0 findings folded in (2026-11-10)

Evidence: `CV2-20-S0-report.md` (commits a4eceae8, 8145d7fd, e0a1573b; desktop Chromium, WebKit iPhone profile, real Mac Safari 27.2 and a real iPhone) and `CV2-20-baseline.md` with `CV2-20-baseline-data/*.json` (commit f2b2108b). Status: S0 PASSED, P0 MEASURED. Android is untested.

#### 14.16.1 S0 results that change the spec
1. **Cookie criteria pass on real devices** (identical to three digits on desktop and iPhone): oval axis ratio 1.997–1.999 at yaw 0/45/90/135 with the 1e-3 m target offset, long axis error 0.0°; wash weight error ≤ 0.006 at world yaw 0/90/180; no recompile after the first frame; picking OVAL after warm-up compiles nothing. The schema/engine shape is frozen as specified: `cookie: 'none' | 'oval' | 'wash'`, no `castShadow` fallback (it is not needed). `COOKIE_SLOTS` stays OUT of the schema.
2. **`shadow.camera.near = 0.05` on every map-carrying spot** (replaces the default 0.5). The light-map test also checks the light-space depth, so a point closer than `near` along the aim axis ignores the cookie (a wall point 0.25 m below the light was lit unmasked, weight 1.00 instead of 0.044; reproduced on the iPhone).
3. **`COOKIE_SLOTS` measured (replaces the 14.3 guess): touch 2, desktop 3**, derived at RUNTIME as `min(table, maxTextures − samplers(heaviest program, K = 0) − 2 spare)`. The heaviest material uses `11 + K` samplers; on a 16-unit Apple GPU (Mac Safari and iPhone, same failure message) K ≤ 5 links and K = 6 fails ("texture image units count exceeds MAX_TEXTURE_IMAGE_UNITS(16)"). A `LINK_STATUS` guard checks every program after warm-up and falls back to K = 0 (plain cones; wash = aimed cone, penumbra 0.5, no gradient; oval chip hidden) because a link failure renders nothing and only logs to the console.
4. **Compile cost on the iPhone is the real hazard:** a synchronous compile of a new program set costs about 2.6–2.7 s (first frame with K = 2: 2695 ms; adding a map to an unmapped light: 2609 ms; Mac 40–60 ms). `compileAsync` warm-up hides it (returned in 33 ms, next frame 5 ms, picking OVAL afterwards compiles nothing) where `KHR_parallel_shader_compile` exists (the guard `renderer.extensions.has('KHR_parallel_shader_compile')` stays; headless desktop lacks it). **20b hard acceptance: no frame longer than 100 ms on an iPhone when the user picks an optic** (including the first OVAL or WASH in a room that had none): padded maps are mounted from the first frame of any scene whose lights can take a cookie, or pre-compiled with `compileAsync`; a map is NEVER added to an unmapped light at pick time.
5. **Smooth wash roll-off** instead of the hard `min(1, E_target / E_raw)` (the hard clamp leaves a visible kink). The oval edge half-max sits at 0.94 of the nominal radius: scale the texture edge (or accept a 6 % smaller pool).
6. Cookie frame cost on the iPhone at 1170 × 2532 (6 spots, sun and lamp shadows, 2 area lights, env): K0 9.2 ms, K2 15.0 ms, K3 13.5 ms, so about +4 to +6 ms for the first mapped lights, not per light; a scene without a cookie light stays at K = 0 (no map, no cost). Desktop Apple GPU: about +6 %.
7. Gate still open before 20b ships: one Android Chrome run of `tools/cv220-spike/phone.html` (K ≤ 3 must link; frame times) plus the iPhone acceptance above. 20a1 and 20a2 do not wait for it.

#### 14.16.2 P0 baseline (measured; the numbers every later slice is compared against)
Rooms made the way the product makes them, real finishes (floor `floor/oak-light`, walls `wall/paint-white`, ceiling `#f2eee7`), night = `NIGHT_PRESET`, day = `DAY_PRESET`, desktop Chromium and WebKit iPhone agree within about 7 levels.

| | template (L, 4.2 × 4.5 m, 11 default spots) | sealed 6 × 5 m (20 default spots) |
|---|---|---|
| lights after merge | 6 (5 merged at 7.64 cd + 1 single 5.4 cd); glow-only 0 | 6 (four of 4 at 10.8 cd, two of 2 at 7.64 cd); glow-only 0 |
| night floor grid Lp min / avg, min/avg | 134 / 146, 0.916 | 126 / 138, 0.910 |
| day floor grid Lp min / avg, min/avg | 141 / 164, 0.861 (sun patch) | 131 / 142, 0.924 |
| wall W0 night Lp at 0.6 / 1.2 / 2.0 m | 128 / 161 / 67 | 132 / 155 / 20 |
| ceiling night / day Lp | 32 / 114 (window fill, not a sealed reference) | 19 / 41 (matches the model: 18 / 39) |
| R/B under a default spot, night / day | 3.63 / 2.87 | 2.92 / 2.84 |
| R/B same point with every spot 6500 K, night | 1.40 | 1.29 |
| R/B white wall W0 at 1.2 m, night / day | 2.1 / 2.1 | 2.2 / 2.0 |

Consequences for the spec:
1. **Real default counts are 11 (template) and 20 (6 × 5 m)**, not ~6 in 20 m² or ~15. **P3b is recomputed** (14.16.3).
2. **Glow-only is empty and the budget cut never triggers**: with `SPOT_MERGE_RADIUS_XZ = 1.5` the merge absorbs every spot (20 spots → 6 lights). Problem (d) in default rooms is therefore not lost spots but WHERE the merged light stands (item 4). **P6b (spread order) no longer matters in default rooms**: it is demoted to "only if a probe shows glow-only spots in a realistic room" and leaves the first look slice (its rule in 14.15.9 stays for 20f2's washer ranking).
3. Touch resolves the SAME 6 lights as desktop; only the shadow casters differ (desktop slots 0 and 1, touch slot 0). 14.3 and 6.6 hold.
4. **The merge darkens the upper wall.** Sealed room, wall W0 at 2.0 m: Lp 20 at night (ambient only) although the nearest spot item is 0.4 m away: the merged light that should light it stands at its group centroid 1.28 m from the wall and 0.68 m below the ceiling, 62° off-axis, just outside its 60° cone. **P4 must account for it** (14.16.4).
5. **Colour: the floor is orange oak**, so the R/B under a spot is 2.9–3.6 even with a white lamp's reference at 1.27–1.42. The old P8 target (floor R/B ≤ 1.35) is unreachable. **P8 acceptance becomes relative**: the floor R/B under a spot divided by the 6500 K reference at the same point (today 2.3–2.6) must fall to ≤ 1.6, and the white wall W0 at 1.2 m (today 2.0–2.2) must read R/B ≤ 1.5. The "hue probe" of the P8 row in 11.3 is read this way.
6. Floor min/avg ≈ 0.91 (night) is the P9 baseline ("not below P0" means ≥ 0.91 in both rooms). The wall W0 values above are the "wall points rise" baseline (W0 at 2.0 m: 67 and 20).
7. Not-sealed template: its ceiling and day numbers include the 57-A window fill light (0.295 night, 2.95 day) and the sun patch; use the sealed room for ambient-only claims.
8. Deviation recorded: the probe runs on a scratch database `keyif_cv216_scratch_<8 hex>` (`apps/api/test/run-cv220-baseline.cjs`, pattern of `run-default-spots.cjs`), not `keyif_catalog_e2e` (which has no default-spot product and is 35 migrations behind); API 3101, web 5274, Redis DB 6. Rerun: the runner, then `CV2-20-scripts/baseline-table.mjs`. 12.2 and 14.14.7 read "scratch database" accordingly.

#### 14.16.3 P3b recomputed with the real counts (replaces 14.15.8 numbers)
Flux density ΣΦ/A_floor is 7.8 (template, 17.08 m²) and 8.1 (6 × 5 m); with P7 + P8 (×1.16) 9.1 and 9.4. The rev 4 constant `0.06` (cap 0.25) sits ON the cap in both rooms, which hides the formula. New calibration: `b = min(0.30, 0.03 × ΣΦ / A_floor)` (unsaturated up to a density of 10; the factor 0.03 folds utilisation 0.5 and a floor-to-ceiling bounce of 0.06; still to be tuned on the A/B page).

| room | b (k 0.03, cap 0.30) | ceiling (albedo 0.8) night / day | with P7 + P8 |
|---|---|---|---|
| template | 0.234 | 71 / 85 (ambient only: 18 / 39) | b 0.272: 78 / 91 |
| sealed 6 × 5 m | 0.242 | 73 / 86 | b 0.281: 80 / 92 |

Probe target on the SEALED room (the clean one): night ceiling ≥ 60 (baseline 19), floor ± 2 (the hemisphere's black sky does not light up-facing faces). Numbers: `CV2-20-scripts/default-spot.mjs`. Everything else of 14.15.8 stays (flux over all ON fixtures, ground colour, root mount, tests, the honest 57-A note, P3 vs P3b as one owner choice).

#### 14.16.4 P4 accounts for the merge position (replaces 14.15.10 widening)
The flux law alone keeps total flux but does not light a wall that members lit before the merge. Under `look = 2` the merged cone must still cover what its members covered at wall height:
- `a_new = min(75°, atan(tan a_max + d_max / z_min))` with `a_max` the widest original member angle, `d_max` the largest horizontal distance from the new centroid to a member, `z_min = 0.5 m` (wall points down to 0.5 m below the ceiling). Needed angles: pair (d 0.65 m) 68°, quad on a 1.3 m square (d 0.92 m) 72°; the legacy `+10°` gives 60°.
- The flux law (`I = Σ I_orig × (1 − cos a_max) / (1 − cos a_new)`, cap 3 × the mean original intensity, per merge step) is evaluated with this `a_new`, so a wider cone is dimmer on the floor: acceptance is a trade-off, measured on P0: sealed room W0 at 2.0 m night Lp ≥ 60 (baseline 20) AND floor min/avg ≥ 0.90 (baseline 0.91) AND the night floor average within ± 5 Lp of baseline.
- If the trade fails, the alternatives to test, in order: (i) cap the merge radius at 1.0 m under `look = 2`; (ii) place the merged light at the member nearest a wall instead of the centroid. Decision at the P4 probe, not before.
- Legacy (`look` absent) keeps `+10°`, 90° cap, `√n`.

#### 14.16.5 P9 caveat from the numbers
`COOKIE_SLOTS` touch 2 / desktop 3 caps the washers per room at `min(COOKIE_SLOTS, ⌊n/3⌋)` (2–3). In a 6 × 5 m room that lights two or three wall stretches. The P9 acceptance (wall points rise) will show whether this is enough; the fallback is more washers as degraded aimed cones (no cookie, penumbra 0.5) beyond K, at the cost of a hot top.

#### 14.16.6 Step list (replaces 14.15.12)

| Step | Content | State |
|---|---|---|
| S0 | Cookie spike | DONE (passes; Android untested) |
| P0 | Baseline | DONE (14.16.2) |
| 20a1 | Schema, `spotOptics`, static map, merge key and rank, `stampSpotLook`, `defaultSpotStamps`; the legacy pin first | next |
| 20a2 | Wash eligibility, aim, oval axis, P9 wash rule (pure) | after 20a1 |
| 20d | Editor UI; OVAL/WASH chips gated on the render capability | after 20a1, 20a2 |
| 20b | Cookies: K from `maxTextures`, `LINK_STATUS` guard, `near = 0.05`, smooth wash, padded maps / `compileAsync`; acceptance: no frame > 100 ms on iPhone at pick; Android Chrome run | S0 done; gate: Android |
| 20f1 | Recessed default for new rooms (14.14.2, 14.15.6) | live go only |
| 20f2 | P9 stamping and layout simulation (14.15.3, 14.15.4) | 20a1, 20a2, 20b |
| 20e | Look slice: P7, P8, P3 or P3b, P4 (with 14.16.4); A/B (both P3 variants) against P0 first. P6b only if a probe shows glow-only | owner answers |
| 20c | Optional: table, vendor path, description | after 20a1 |

#### 14.16.7 What 20a1 needs
- S0 blocks nothing; the schema shape is frozen as in 14.16.1 item 1.
- The legacy pin is the first test, and the P0 JSON gives real fixtures for it: `CV2-20-baseline-data/*.json` hold the scenes' resolved lights (merged 10.8 / 7.64 / 5.4 cd, 60° / 50° cones, slot and caster assignment, desktop and touch); a scene with no `beam`/`optic` must reproduce them exactly.
- Files: `packages/scene-schema/src/index.ts` (`beam`, `optic`, `LightOpticSchema`), new `packages/scene-engine/src/spotOptics.ts` and `lightSpecs.ts` (static map), `lighting.ts` (resolve, merge key, rank), `defaultSpots.ts` (`defaultSpotStamps`), the web store field lists (14.7), and the API mirror test for the static map. No migration, no payload change, no live data.

#### 14.16.8 Notes from the 20a1 review, carried forward
- 20a2 (decided): the WASH gain is `2 × fluxBoost(drawn half-angle)`, i.e. the 6.2 formula with T = 2; the "1.0 × 2.0" of 6.1 reads as that factor 2. Reason: the P2 numbers (11.3, `numbers.mjs` wash) already carry the boost, and only with the ×2 does the raw wall reach E 0.66 at 2.0 m below and 1.5 at 1.5 m below (the cookie then holds the target 1.0). Pinned in `washOptics.test.ts`; 20b keeps it. Also in 20a2: a spot closer than 0.05 m to a wall is not wash-eligible (`WASH_MIN_WALL_DISTANCE`; the aim degenerates there), and non-finite positions never are.
- 20d (editor UI): `SpotAngleInput` (`PlacedItemMesh.tsx:609-628`) must be hidden or replaced by the beam control when the entry carries a `beam`, since `beam` wins over the legacy `angle` it edits.
- 20d (decided): on replace or swap a previous `beam` equal to the OLD product's own beam counts as stamped (not user-chosen) and is restamped from the new product (cylinder 60 swapped to slim keeps nothing; slim 100 swapped to a cylinder gets 60); a different beam the user chose stays while the new product offers it. A swap that drops a beam or optic keeps the "removed" notice (with Geri al) unless a blocking size notice replaces it; closing the catalogue sheet re-raises it. Tapping the beam a legacy spot already shows (twice its half-angle) is not an edit.

#### 14.16.9 20b results and decisions (2026-11-10)
- **Shipped on.** `renderCapabilities.cookieOptics` is `true`: OVAL and WASH render as cookies; chips offered per product acceptance. Scenes without OVAL/WASH are pixel-identical to the P0 baseline: with the P0 probe's camera fixed (it re-applies the camera until it stays; the day pass of earlier runs read the floor from another place with the same code), the over-budget room reads 0.00 difference at night AND by day between cookies off and on, desktop; the earlier four-file re-run read 0.00 at night everywhere.
- **Maps and arming (rev after review)**: `K = min(table touch 2 / desktop 3, maxTextures - base - 2)`, base measured from the compiled programs after 4 frames (heaviest sampler count minus K), re-checked for link failures whenever the program count changes; a failed link means K = 0 for the page (a lost context or a null status is not a failure); after a downgrade the new number is marked measured so stale programs cannot cascade it. **Desktop**: a scene with a spot whose product accepts OVAL or WASH is armed from its first frame. **Touch** (a compile costs a phone seconds): armed on intent and sticky for the session: the Lighting sheet opens on such a scene, or an OVAL/WASH is already stored; where `KHR_parallel_shader_compile` is missing touch stays always-armed; arming later pauses the render loop (counter gate, 5 s force-resume) while `compileAsync` builds the programs; it never disarms. The LAST K spot elements carry the maps (pad 1x1 white or a cookie). **Shadows are assigned per element from the identity plan** (the lights as resolved, before cookie lights are swapped onto map elements): the element's spot or point shadow flag never changes with a pick, map elements never cast and a cookie light never casts (`numSpotLightShadowsWithMaps` stays 0), so all four program-key counters (spot shadows, point shadows, spot maps, spot shadows with maps) are equal before and after any pick (permanent unit tests, 1..8 lights, touch/desktop/high). `shadow.camera.near = 0.05` on every map-carrying spot.
- **Acceptance** (Playwright, scratch DB; desktop-gpu = Chromium on Metal, iphone-webkit = WebKit iPhone profile on the Mac GPU): desktop-gpu has the padded maps (3) at the first frame; iPhone WebKit has none until the Lighting sheet opens, then 2 (touch arms on intent); 1.8, 2 and 2.4 m rooms (1 to 4 spots) and the 6 x 5 m room: every pick (OPAL, OVAL, WASH, clears) leaves the program id list unchanged, the longest frame is 33 ms (desktop-gpu) / 31 ms (iPhone profile, small rooms) / 60 ms (6 x 5 m, iPhone profile), limit 100 ms. Measured sampler counts of the heaviest program: desktop 9 with K = 3 (base 6, two shadow casters), iPhone profile 7 with K = 2 (base 5): far under the assumed 11, so a 16-unit GPU has headroom. Real iPhone and Android Chrome still to run (`tools/cv220-spike/phone.html` and a pick on a phone). **iPhone-profile "bare background" state (found, fixed, mechanism only partly explained):** in about one iPhone-profile WebKit run in three the viewport drew only the background after the picks (68 draw calls instead of 141, 17 programs instead of 25, no link failure, no console error; loop and context alive). Bisect (reproducible in 6 of 6 runs with `cv220-20b-flake.spec.ts`): fine at 5bcd7373 (20d) and e10f53d8 (first 20b render), bare from c5180a1c (per-element shadows + touch arming on intent), fine again with `cookieOptics = false`, with touch always-armed, and with the old drawn-light shadow flags. Recovery: flagging every material `needsUpdate` brought the shell back; a parked shadow-casting spot aiming at itself was NOT the cause (aiming it 1 m below did not fix it). Reading: after the lights' structure changed at run time (late arming, then a caster element left parked) three kept programs selected for the old structure. Fix (5 of 5 iPhone acceptance runs, 3 of 3 flake runs, desktop-gpu green): the materials are flagged for update WITH the structure change: before `compileAsync` in the arming warm-up, and when the element types or caster flags change (`flagMaterials.ts`); programs are cached, so a pick compiles nothing. The suggested guards (one-shot shadow refresh for a caster flip, autoUpdate for two frames) were not needed. A parked spot also aims 1 m below its parking place (defensive; test).
- **Two corrections to 6.1/6.4 found in the real render** (S0 measured weight ratios only): (1) the cone falloff of three eats the upper wall: with the 6.4 penumbra of 0.5 the top of the wash read 28 Lp against 98 at the middle; the WASH cone is now near hard (`WASH_PENUMBRA` 0.05) and the cookie softens the sides (`washSideWeight`); likewise OVAL uses `OVAL_PENUMBRA` 0.05 (with 0.25 the long axis came out at 0.87 of nominal, ratio 1.64). A wash without a cookie (beyond K) keeps the 0.5 aimed cone. (2) R3F converts a texture assigned to a `map` prop to sRGB, which squared the cookie weights; the map is assigned imperatively and keeps `NoColorSpace` (test pinned).
- **Numbers** (beam 60 oval at night, 2.6 m ceiling): axis ratio 1.91 (desktop) and 1.93 (iPhone profile), long semi-axis 1.45 m (nominal 1.49), short 0.76 (0.745); wash wall Lp at 0.5 .. 2.3 m height: 74, 95, 114, 117, 118, 118, 116 (P2 band 105..140, even from the top down to 1.1 m, natural fall-off below). The wash cookie targets irradiance 1.0 for the nominal wash intensity (soft minimum, power 6, `washCookieColumn`), smooth instead of the hard `min` of S0.
- **Shadow side effects of the per-element assignment (recorded, intended):** (1) picking OVAL or WASH on a lamp that stands in a shadow-caster slot moves it onto a map element, where it never casts; the next lamp takes the caster slot, so WHICH lamp casts a shadow can change visibly with that pick (the number of casters and the program key do not). (2) In `high` quality with leading area lights, the casters are the first `interiorShadows` real lights that are not on a map element, so such a room can have fewer casters than the legacy assignment when an armed scene's real lights sit on the last K elements.

## 15. Questions (rev 4)

For the owner (open ones are listed in section 0):
1. ANSWERED (rev 3): all four problems are real; the default spot becomes recessed for new placements.
2. OPEN: P3 vs P3b base-light decision; lumen in the description; A/B comparison page (section 0).
3. Do beam and CCT choices also carry no price/SKU (decision 2 names accessories only)? (still unanswered)
4. Which optics may each product accept (9.1 proposal)? Is 0.9 m the right wall-washer range? (still unanswered)
5. Room edits with recessed default spots: behaviour A, B or C (14.15.7)?
6. P7/P8 (brighter and less orange default spots, about 1.7× in luminance) as the first look change, behind `lighting.look`?
7. Live: when may `RECESS_ENABLED` be turned on and the nine recessed products imported (prerequisite of 20f1)? Is it already on in production?

For the architect (answered in 14.13):
1. New table vs a JSON column on `Product`? (Recommended: table, same pattern as `paramSpec`.)
2. Separate pinned data file + upsert step vs fields in `ObjectRecord` (pins move) for the 18 specs.
3. Description update via the step (moderation queue side effect) vs regenerating records.
4. Cookie approach for OVAL and WASH: acceptable, or aimed cone only for wash in wave 1? Is lazy all-six-slot map mounting right, or a fixed always-mounted map (6 reads on every fragment)?
5. Snapshot-on-placement (per item) vs a design-level look flag as the mechanism for decision 5; where new designs would be stamped if the flag is chosen.
6. `lighting.fixtures` has no `.max()`; add one (e.g. 200) in this slice?
7. Merge key and CCT: change for legacy scenes too (colour of the first member is a latent bug) or keep exact?

## 16. Out of scope

- User aiming/tilt of spots; IES photometric files; snoot; per-product prices of accessories; vendor UI for light specs; beam variants as family SKUs; PANEL/LINEAR/LED-strip optics; CCT/optic in the low-light estimate; changing tone mapping or exposure; AI use of light specs; ABO light data.
