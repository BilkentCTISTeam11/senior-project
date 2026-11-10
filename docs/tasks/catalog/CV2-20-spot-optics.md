# CV2-20 — Spot light data and optics (beam, CCT, accessories, wall-washer)

Status: SPEC rev 2 (2026-11-10): architect review (APPROVE WITH CHANGES) applied in §14, which overrides every earlier section where they differ. Base `origin/main` f7a5a02e. Branch `feat/cv2-20-spot-optics`.
Scope: ceiling/surface SPOT fixtures only (`FixtureType.SPOT`); PANEL/LINEAR keep their fixed cone/area behaviour.
Do not implement from this file before the owner answers in section 15. Reproducible numbers: `docs/tasks/catalog/CV2-20-scripts/` (section 14.12).

## 0. Owner decisions in force (2026-11-10)

1. Light data is NOT shown in the product list or cards. It MAY appear in the description text ("36° ışın açısı · CRI 90 · 3000 K").
2. Optics accessories are a visual choice in the editor only: no price, no SKU.
3. First wave has everything: beam angle and CCT; opal/soft diffuser, honeycomb, spread lens, oval lens, wall-washer. (Snoot is NOT in the list: later.)
4. No user aiming or tilt. Proposal (orchestrator): the wall-washer auto-aims at the nearest wall when the spot is within a set distance of it; otherwise it is disabled.
5. Existing designs keep their current spot look. No silent change of a placed spot's angle or optic.
6. Pending owner detail: the current spots "do not light the way I like and are not bright enough". Section 11 analyses it.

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

`allSpotsLit` for the default layout (`defaultSpots.ts:330-352`) is unchanged: default spots carry no optic.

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

## 11. Spot brightness and beam quality (pending owner detail)

Owner (2026-11-10): the spots "do not light the way I like and are not bright enough". The detail is still pending; below is what the code does, with numbers (ceiling 2.6 m, spot at 2.58 m, floor albedo 0.6, three.js 0.186 physical lights, R3F default ACES exposure 1; computed with the shipped shader formulas, scratch script in the review log).

### 11.1 Findings

1. A default spot is not dim by itself. Ø100: `I = 6 × 0.9 × 1 = 5.4 cd`; floor under it `E = 5.4/2.58² × 0.93 = 0.76`, pixel 124/255 for a WHITE light (rev 2: the real light is orange, see item 11), against 30/255 for the ambient alone (`lighting.ts:178,452-456,66-74,710`). A Ø200 is ×3 (`defaultSpotProduct.ts:100-105`).
2. The cone is the widest on the market and fixed: 50° half-angle = 100° full, no matter the product. The pool at the floor is 6.1 m wide, its fully lit core 4.0 m (`lighting.ts:158,163`). The cylinder and deep-recessed products have `beamDeg 60` in their data (`params-16c1.json`, `params-04g.json`) but render at 100° like the slim ones: the product's own look is missing.
3. Beam angle does not change intensity (6.2). Narrowing the cone (override 10°) shrinks the pool and dims the total light instead of making it brighter, the opposite of a real spot.
4. Overlap, not dimness, flattens the floor. A default grid has a 1.2–1.5 m pitch (`defaultSpots.ts:52-54`) with 6.1 m pools; all six slots overlap, floor `E` reaches 4.7–5.1 (224–227/255, the ACES shoulder) with no visible pools or scallops.
5. Everything that is not the floor stays dark. The cone aims straight down (`lighting.ts:463-465`): a wall 2 m away is lit only below ≈1.7 m under the lamp (px ≤ 59, ambient 30); nothing lights the ceiling. There is no bounce/GI; the ambient is 0.15 by day and 0.07 at night (px 30 / 12). The sealed-dark look was an owner decision (`lighting.ts:702-709`) and "no ambient-light increase" was decided for the spot work (`CV2-16c1-spot-product.md:14`). A wall near a spot (0.6 m) is bright (E 2.0, 186/255): walls beside default spots are fine, far walls are dark.
6. Distance cut-off 6 m: factor `(1 − (d/6)⁴)²` at the floor centre 0.93 (ceiling 2.6) / 0.81 (3.4 m); at the cone edge 0.64 / 0.17. High ceilings dim the pool, mostly its edge (`lighting.ts:66-74`; the test `lighting.test.ts:314` only requires `distance > 3/cos 50°`).
7. Slots and merge: 6 lights (`lighting.ts:153`). A merge keeps `√n × mean`: 71 % of the flux for a pair, 58 % for three, 50 % for four. A room with 10 default spots merges four pairs (≈ 23 % flux lost, +10° wider cones). Chandelier and pendants rank before spots (`:47-57`) and take slots; slots are ordered by distance to the room centre, so overflow cuts the spots nearest the walls first, exactly those that would light the walls. Rooms past ≈ 45 m² have glow-only spots (`defaultSpots.ts:90`).
8. Shadow casters: only the first 2 (desktop) / 1 (touch) cast, 512 px maps (`lighting.ts:307-319`). At 100° a texel is ≈ 1.2 cm at the floor; no acne issue seen in code. Not a cause of dimness.
9. Tone mapping: ACES filmic exposure 1 (`Viewport.tsx:267-304`): dark values stay dark (ambient 30/255) and overlapped highlights crush (E 3 → 220+). That gives "dim room, white floor". Changing exposure would change every design's image: not proposed.
10. Product/optic data does not influence rendering at all (lumen maps only to a clamped scale 0.4..3, no beam, CCT only by override). The 200 lx design target (`defaultSpots.ts:43`) and the render are on unrelated scales (the render unit is ≈100 lx per irradiance unit if calibrated by the Ø100 under-spot value 0.76 ≙ 77 lx physical).
11. (Rev 2, probably the biggest lever.) The colour of the light is never luminance-matched. A default spot carries `colorTemp 3000` (`defaultSpots.ts:41`, written into its fixtures entry at `editor.store.ts:2795-2809`); `kelvinToHex(3000) = #ffb16e` (`lighting.ts:680-700`) has linear luminance 0.538 against 0.896 for the unmodified fixture colour `#fff2d6` (`lighting.ts:177`). So a default spot is ≈ 40 % dimmer and orange. The 124/255 of item 1 assumed a white light; with the real colour the floor under a default Ø100 spot is RGB 121,82,55 by day (113,72,42 at night), luma proxy 90 (an unmodified fixture: 124,117,103, proxy 118). The same applies to every 2700 K (Y 0.496, ×1.81) and 4000 K (Y 0.682, ×1.31) override chosen in the lighting sheet; 5500 K and 6500 K are about neutral. Numbers: `CV2-20-scripts/default-spot.mjs`. The pixel values in item 4 and in 11.3 are white-light values unless stated.

### 11.2 Likely reading of the complaint

"Not the way I like" = no visible beam shape (flat 100° wash), no wall light, no per-product look. "Not bright enough" = dark walls and ceiling around a bright floor, and merged or glow-only spots in bigger rooms. To be confirmed with the owner (15). Rev 2 adds the colour finding (item 11) as probably the biggest single lever.

### 11.3 Proposed fixes (numbers, tests, effect on existing designs)

| # | Change | Numbers | Test | Existing designs |
|---|---|---|---|---|
| P0 | Baseline probe (14.4): night, default template room, real floor materials, Playwright pixel reads, colour factor pinned; recorded BEFORE any change | the numbers become the before/after table of every later slice | Playwright, committed with the baseline numbers | none (measure only) |
| P1 | Product-true beam, flux-aware intensity (6.1, 6.2) | beam 36°: angle 18°, penumbra 0.2, `I = 14.6`; floor px under the spot ≥ 1.4 × the 100° spot (187 vs 124); pool radius 0.84 ± 0.1 m (px ≤ ambient + 10 at r = 1.3 m) | engine unit + Playwright floor probe at night | NO: only items with explicit `beam`/`optic`. Default spots have no `beam` and the 18 products are 100° or have no stamp (14.7), so P1 and P2 do NOT change default-spot rooms (and therefore will not answer the owner's complaint about them) |
| P2 | Wall-wash optic (6.4) | spot 0.5 m from a wall: wall px 105..140 (E 0.66..1.0) for drops 0.5..2.0 m below the lamp at night, vs the raw aimed cone 238 at 0.5 m and 71 at 2.0 m | Playwright wall probe, ±25 % of the mean over 0.6–2.3 m height | NO (explicit optic) |
| P7 | Luminance-neutral colour (item 11): `intensity × (0.896 / Y(kelvinToHex(colorTemp)))` for a light with a `colorTemp` override; the colour itself stays orange | 3000 K ×1.66, 2700 K ×1.81, 4000 K ×1.31, 6500 K ×0.90; default Ø100 spot floor luma proxy 90 → 118 (day) | engine unit (factor per Kelvin) + Playwright floor probe vs P0 | YES: every default spot and every design with a `colorTemp` becomes ≈ 1.7× brighter; gate behind `lighting.look` like P3–P5 |
| P3 | Lamp bounce fill: `ambient += min(0.18, 0.03 × Σ lit spot intensity / 5.4)` (≈ +0.03 per default-equivalent spot) | night, sealed 5×4 m room, 6 default spots: wall px at 1.2 m ≥ 45 (today 12–18); unlit room unchanged (stays at 0.07, so the sealed-dark decision holds) | Playwright night probe: lit room wall ≥ 45, unlit room ≤ 15 | NIGHT ONLY (rev 2): by day the same +0.18 lifts the sealed-room floor from 30 to 61/255, against the "under 35/255 by day" calibration of task 57-A (`lighting.ts:702-709`; `CV2-20-scripts/default-spot.mjs`). YES for every design with lit lamps; needs the owner to lift "no ambient-light increase" and a design-level switch `lighting.look` (absent = legacy) or an explicit global change |
| P4 | Merge law `n^0.75` instead of `√n` | pair 84 %, triple 76 %, four 71 % of the flux (now 71/58/50) | engine unit on `mergeSpots` | YES, only over-budget rooms (> 6 lights); gate with the same switch |
| P5 | Distance cut-off for tall rooms: `distance = max(6, 1.4 × y/cos a)` | ceiling 3.4 m: edge factor 0.55 instead of 0.17; 2.6 m rooms stay 6 (unchanged) | engine unit (y = 3.38, a = 50° → 7.4) | YES for ceilings > ≈ 3.0 m; apply only to items with explicit `beam` (decision 5) or behind the switch |
| P6 | 8 desktop slots (touch stays 6) | +33 % light-loop cost per fragment | frame-time measurement first | YES for scenes with > 6 lights; only if P1–P4 are not enough; needs a perf budget from the owner |
| — | Tone mapping, exposure, ambient base | unchanged | — | would change every image: NOT proposed |

P1 and P2 are the heart of wave 1 (new, explicit, safe). P3–P6 are optional, global and need the owner's yes; they are separate slice 20e. If the owner approves a global change, it rides on one design-level field `lighting.look?: 2` stamped on new designs and offered as an opt-in switch for old ones ("Yeni ışık görünümü"), so decision 5 holds.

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

### 12.2 Browser probes (Playwright, e2e DB `keyif_catalog_e2e`, ports 3101/5274)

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

## 14. Rev 2: architect review applied (overrides earlier sections)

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
- Rule: a fixed `COOKIE_SLOTS = K` (initial guess touch 2, desktop 4, to be replaced by measurement). Cookie lights (effective oval or wash, in slot order) take the first K cookies; when the scene has at least one cookie light, exactly K spot lights carry a map, the unused ones a shared 1×1 white; cookie lights beyond K degrade to a plain cone (oval: cone of `h`; wash: aimed cone, penumbra 0.5, no gradient). A scene with no cookie light has `numSpotMaps = 0`.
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

### 14.11 Re-split (overrides 13.1)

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

## 15. Questions (rev 2: answered ones marked)

For the owner:
1. Brightness: what is meant by "does not light the way I like": wall light, visible pools, per-product look, or overall level? Do you accept P3 (lamp bounce) given the earlier "no ambient-light increase" decision, and P4/P5 as global changes behind a switch?
2. Do beam and CCT choices also carry no price/SKU (decision 2 names accessories only)?
3. Lumen in the description text, or only beam, CRI, CCT (and UGR)?
4. Which optics may each product accept (9.1 proposal), and are CRI 90 / UGR 19 right for the deep anti-glare family?
5. Is 0.9 m the right wall-washer range?
6. (New) Do you accept P7 (luminance-neutral colour, default spots ≈ 1.7× brighter) as the first brightness change, behind `lighting.look`, with an A/B image shown to you before any global change?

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
