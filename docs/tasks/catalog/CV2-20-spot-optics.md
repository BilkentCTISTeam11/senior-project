# CV2-20 — Spot light data and optics (beam, CCT, accessories, wall-washer)

Status: SPEC rev 1 (2026-11-10), not yet architect-reviewed. Base `origin/main` f7a5a02e. Branch `feat/cv2-20-spot-optics`.
Scope: ceiling/surface SPOT fixtures only (`FixtureType.SPOT`); PANEL/LINEAR keep their fixed cone/area behaviour.
Do not implement from this file before the architect review and the owner answers in section 14.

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
| 1:1 spec precedent: `Product.paramSpec`, zod `ProductParamSpecSchema` in scene-schema, `assertParamSpec`/`paramSpecOf`, editor payload `toEditorProduct`, design catalogue, vendor DTO | `apps/api/src/catalog/param-spec.ts:1-60`; `products.service.ts:276-345,399-410`; `designs.service.ts:920-1004`; `dto/vendor-product.dto.ts:126`; `apps/web/src/editor/editor.api.ts:32-37` |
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
| `beam_deg` | float | full angle 5..160 (generator allows 10..160, `gen_light.py:175`; wider than 160 is not a spot) |
| `beam_options` | float[] | selectable full angles, includes `beam_deg`, ≤ 8, each 10..160; one value = fixed beam |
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
- Server-side `FixtureDims` (`designs.service.ts:994`) stays as is: the lit set does not depend on optics (merge keys excepted, 7.3). The engine reads the spec from an optional `FixtureDims.light`, filled by the web `fixtureDimsOf` (`fixtureLights.ts:23-41`) and, when needed later, by the API.
- OpenAPI client regenerates (`packages/api-client/src/schema.d.ts`).

## 4. Family axis: not used for beam/CCT

- Real LED spots are sold as one SKU with one beam and one CCT, or with a CCT switch / interchangeable lens. A family member is a separate product (own price, model, images; `product_family_members.product_id` PK). A beam × CCT matrix over the 4 spot sizes (18 products today) would exceed the 40-member cap (`product-families.ts:136`) and multiply SKUs and 3D assets for a purely visual change.
- `FamilyAxis` flags are colour/material/size (`product-families.ts:35-44`). A beam axis would need a new enum value, a new flag, `FAMILY_PICKER_AXES` mirrored in SQL, client mirrors and migrations (the `MOUNT` precedent at `product-families.ts:11-14,60-64`). It would also flip the spot families' picker scope to `ALL` (`:107-113`), putting light data in the catalogue and breaking decision 1.
- Decision: NO new `FamilyAxis` value and NO migration of the families. Beam and CCT are `beam_options` / `cct` lists of one product.
- Later, if a vendor sells beam variants as separate SKUs: members with axis `OTHER` and a label such as "36°" need no migration; each member's `beam_deg` is its fixed beam (`beam_options` of one value). Not wave 1.

## 5. Scene schema

```
FixtureLightSchema += {
  beam?:  z.number().min(10).max(160)          // full angle, degrees; SPOT only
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
- Recompile: `numSpotLightMaps` changes the program key (`WebGLPrograms.js:480,487`). A scene without an oval light keeps `numSpotMaps = 0` (the "no recompile on toggle" test `Lights.cv216.test.tsx:160` stays green). When any resolved light is oval, all six spot slots carry a map (a 1×1 white for non-oval), because the mapped slots must be a stable prefix; the hitch happens once when the first oval appears or the last one disappears (like the window-fill buckets, `lighting.ts:739-748`).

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

Today any two over-budget SPOT units within 1.5 m / 0.3 m merge regardless of colour or cone and take the first member's colour (`lighting.ts:543-592`). New rules, applied only when a member has an explicit `beam` or `optic` (pure legacy scenes merge exactly as today):

1. Merge only when `optic`, `beam` and `colorTemp` are equal (CCT is now visible: a 3000 K and a 6500 K spot must not become one light with the first one's colour).
2. OVAL and WASH never merge (orientation / wall-bound).
3. The widening (+10°, ≤ 90°) is skipped for HONEYCOMB (hard edge) and capped at 75° for the others.
4. Intensity law of merged units: see 11.3 (P4); until decided keep `√n × mean`.
5. Overflow that cannot merge is cut by the existing slot order (shadowRank, then distance to centre); the cut items are "glow only" (existing badge `StyleSheets.tsx:1590-1597`).

`allSpotsLit` for the default layout (`defaultSpots.ts:330-352`) is unchanged: default spots carry no optic.

## 8. Editor UI (tr/en)

- Toolbar (`PlacedItemMesh.tsx:396`): replace `SpotAngleInput` by "Işın açısı / Beam angle" showing the FULL angle. Legacy items show `2 × angle` (an item at 50 shows 100°); the migration is display-only. Writing a value stores `beam` and removes `angle`. Products with a spec: chips from `beam_options` ("Dar 12°", "24°", "36°", "Orta 60°", "Geniş 100°"); products without a spec: the numeric field 10..160 (as today, in full angle). The recess field and its rules are untouched.
- Lighting sheet per spot (`StyleSheets.tsx:1575-1669`): add (a) "Optik / Optic" chips: Yok, Opal/yumuşak, Petek, Yayıcı lens, Oval lens, Duvar yıkayıcı, limited to `accepts`; WASH disabled with the hint "Duvara 90 cm'den uzak" when not eligible; (b) beam chips (same as the toolbar); (c) the CCT chips from the product's `cct` (labels "Sıcak 2700 K", "3000 K", "Nötr 4000 K", "Soğuk 6500 K"); a product without a spec keeps today's chips 2700/4000/5500 (`tr.json:3250-3252`); a product with `cct_range` shows the in-range chips.
- Placement and swap (`replaceItem`, family swap): placing a product with a spec writes a snapshot `{beam: beam_deg, colorTemp: cct_default}`; swapping keeps `beam`/`optic` when the new product accepts them, otherwise drops them and shows the existing placement notice ("Optik bu üründe yok" / "Optic not available on this product"), never silently (decision 5). Default spots (`withDefaultSpots`, `editor.store.ts:2795-2809`) keep their entry as is.
- Duplicating an item copies the entry (already true, `editor.store.ts:1904-1911`).
- Accessibility: chips are `aria-pressed` buttons, min 44 px, as the existing CCT chips; the disabled WASH chip has `aria-describedby` to its hint.
- New i18n keys under `editor.*` in `tr.json` and `en.json`: `beamAngle`, `beamAngleFor`, `optic`, `optic.{none,opal,honeycomb,spread,oval,wash}`, `opticWashFar`, `opticNotAccepted`, `cct3000`, `cct6500`. `editor.spotAngle` stays for legacy product-less fields until 20d removes its last use.
- Light data is never shown in lists or cards (decision 1); the editor product picker shows no light data either.

## 9. Catalogue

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

1. A default spot is not dim by itself. Ø100: `I = 6 × 0.9 × 1 = 5.4 cd`; floor under it `E = 5.4/2.58² × 0.96 = 0.76`, pixel 124/255, against 30/255 for the ambient alone (`lighting.ts:178,452-456,66-74,710`). A Ø200 is ×3 (`defaultSpotProduct.ts:100-105`).
2. The cone is the widest on the market and fixed: 50° half-angle = 100° full, no matter the product. The pool at the floor is 6.1 m wide, its fully lit core 4.0 m (`lighting.ts:158,163`). The cylinder and deep-recessed products have `beamDeg 60` in their data (`params-16c1.json`, `params-04g.json`) but render at 100° like the slim ones: the product's own look is missing.
3. Beam angle does not change intensity (6.2). Narrowing the cone (override 10°) shrinks the pool and dims the total light instead of making it brighter, the opposite of a real spot.
4. Overlap, not dimness, flattens the floor. A default grid has a 1.2–1.5 m pitch (`defaultSpots.ts:52-54`) with 6.1 m pools; all six slots overlap, floor `E` reaches 4.7–5.1 (224–227/255, the ACES shoulder) with no visible pools or scallops.
5. Everything that is not the floor stays dark. The cone aims straight down (`lighting.ts:463-465`): a wall 2 m away is lit only below ≈1.7 m under the lamp (px ≤ 59, ambient 30); nothing lights the ceiling. There is no bounce/GI; the ambient is 0.15 by day and 0.07 at night (px 30 / 12). The sealed-dark look was an owner decision (`lighting.ts:702-709`) and "no ambient-light increase" was decided for the spot work (`CV2-16c1-spot-product.md:14`). A wall near a spot (0.6 m) is bright (E 2.0, 186/255): walls beside default spots are fine, far walls are dark.
6. Distance cut-off 6 m: factor `(1 − (d/6)⁴)²` at the floor centre 0.96 (ceiling 2.6) / 0.81 (3.4 m); at the cone edge 0.64 / 0.17. High ceilings dim the pool, mostly its edge (`lighting.ts:66-74`; the test `lighting.test.ts:314` only requires `distance > 3/cos 50°`).
7. Slots and merge: 6 lights (`lighting.ts:153`). A merge keeps `√n × mean`: 71 % of the flux for a pair, 58 % for three, 50 % for four. A room with 10 default spots merges four pairs (≈ 23 % flux lost, +10° wider cones). Chandelier and pendants rank before spots (`:47-57`) and take slots; slots are ordered by distance to the room centre, so overflow cuts the spots nearest the walls first, exactly those that would light the walls. Rooms past ≈ 45 m² have glow-only spots (`defaultSpots.ts:90`).
8. Shadow casters: only the first 2 (desktop) / 1 (touch) cast, 512 px maps (`lighting.ts:307-319`). At 100° a texel is ≈ 1.2 cm at the floor; no acne issue seen in code. Not a cause of dimness.
9. Tone mapping: ACES filmic exposure 1 (`Viewport.tsx:267-304`): dark values stay dark (ambient 30/255) and overlapped highlights crush (E 3 → 220+). That gives "dim room, white floor". Changing exposure would change every design's image: not proposed.
10. Product/optic data does not influence rendering at all (lumen maps only to a clamped scale 0.4..3, no beam, CCT only by override). The 200 lx design target (`defaultSpots.ts:43`) and the render are on unrelated scales (the render unit is ≈100 lx per irradiance unit if calibrated by the Ø100 under-spot value 0.76 ≙ 77 lx physical).

### 11.2 Likely reading of the complaint

"Not the way I like" = no visible beam shape (flat 100° wash), no wall light, no per-product look. "Not bright enough" = dark walls and ceiling around a bright floor, and merged or glow-only spots in bigger rooms. To be confirmed with the owner (14).

### 11.3 Proposed fixes (numbers, tests, effect on existing designs)

| # | Change | Numbers | Test | Existing designs |
|---|---|---|---|---|
| P1 | Product-true beam, flux-aware intensity (6.1, 6.2) | beam 36°: angle 18°, penumbra 0.2, `I = 14.6`; floor px under the spot ≥ 1.4 × the 100° spot (187 vs 124); pool radius 0.84 ± 0.1 m (px ≤ ambient + 10 at r = 1.3 m) | engine unit + Playwright floor probe at night | NO: only items with explicit `beam`/`optic` |
| P2 | Wall-wash optic (6.4) | spot 0.5 m from a wall: wall px 105..140 (E 0.66..1.0) for drops 0.5..2.0 m below the lamp at night, vs the raw aimed cone 238 at 0.5 m and 71 at 2.0 m | Playwright wall probe, ±25 % of the mean over 0.6–2.3 m height | NO (explicit optic) |
| P3 | Lamp bounce fill: `ambient += min(0.18, 0.03 × Σ lit spot intensity / 5.4)` (≈ +0.03 per default-equivalent spot) | night, sealed 5×4 m room, 6 default spots: wall px at 1.2 m ≥ 45 (today 12–18); unlit room unchanged (stays at 0.07, so the sealed-dark decision holds) | Playwright night probe: lit room wall ≥ 45, unlit room ≤ 15 | YES for every design with lit lamps; needs the owner to lift "no ambient-light increase" and a design-level switch `lighting.look` (absent = legacy) or an explicit global change |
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
- Schema: `beam` 10..160, `optic` enum, `CLEAR` rejected in `optic`, absent keys parse unchanged; `ProductLightSpecSchema` bounds; CHECK parity test for the SQL.
- API: `lightSpec` present in editor payload, absent in card/list/detail payloads; migration up/down; importer idempotency and pin; description generator and the 600 limit.
- Store: `setFixtureLight` writes `beam` and removes `angle`; swap keeps/drops with a notice; copy keeps.

### 12.2 Browser probes (Playwright, e2e DB `keyif_catalog_e2e`, ports 3101/5274)

- Floor and wall pixel probes of section 11.3 (P1, P2), night mode, fixed camera, tolerance bands.
- OVAL: footprint axis ratio 2:1 ± 15 % at yaw 0°, 45°, 90°; map-only works without `castShadow` (else apply the fallback of 6.3).
- Program recompiles: none when toggling lamps or changing beam/optic among non-oval options; exactly one when the first oval appears.
- Frame time on a touch-emulated profile: no regression for non-oval scenes; oval/wash scenes measured and recorded.
- Existing e2e `lighting.spec.ts:105-125` is updated: the angle control is now "Işın açısı" (legacy product: 100 shown for a stored 50).

## 13. Split, order, risks

### 13.1 Parts (each reviewable, one commit series)

| Part | Content | Depends on |
|---|---|---|
| 20a | Schema `beam`/`optic`, `ProductLightSpecSchema` types, `spotOptics()`, `resolveFixtureLights` + `mergeSpots` rules, legacy pin, unit tests. No UI, no DB | — |
| 20c | Migration `product_light_specs`, API (editor payload only), OpenAPI client, importer step + pinned data, generator keys, 18 specs, description text, tests | 20a types |
| 20d | Editor UI (toolbar, sheet, i18n tr/en, swap/placement snapshot, notices), store changes, e2e | 20a, 20c payload |
| 20b | Render: `Lights.tsx` beam/penumbra for all optics, oval and wash cookies, lazy map mounting, probes, perf measurement | 20a |
| 20e | Brightness slice P3–P6 (global, optional), `lighting.look` switch | owner decision, after 20a–20d |

Order: 20a → 20c → 20d → 20b → 20e. 20b can start after 20a in parallel with 20c, but optics are visible to users only once 20d lands; ship 20b + 20d together behind no flag (the fields are absent until the user picks them).

### 13.2 Risks

- Cookie path depends on three r186 internals (map-only ordering, degenerate `lookAt`); mitigated by probes and the `castShadow` fallback. A three upgrade needs the probes re-run.
- Program recompile hitch when the first oval appears; accepted once per scene state, measured on touch.
- `ObjectRecord` pins: avoided by the separate data file; if the architect prefers records, c1/rec pins move.
- Description update queues 18 products for moderation (9.3).
- Full-angle UI for legacy items (shows 100 for a stored 50) may confuse; the label names "Işın açısı" and the value is simply the cone's full width.
- Optics default tuning (6.1) is subjective; the probes pin numbers but the owner must judge the look on real screens (phone and desktop).
- Over-budget scenes with oval/wash can leave unmergeable lights, so more glow-only spots; the existing badge explains it.

## 14. Questions

For the owner:
1. Brightness: what is meant by "does not light the way I like": wall light, visible pools, per-product look, or overall level? Do you accept P3 (lamp bounce) given the earlier "no ambient-light increase" decision, and P4/P5 as global changes behind a switch?
2. Do beam and CCT choices also carry no price/SKU (decision 2 names accessories only)?
3. Lumen in the description text, or only beam, CRI, CCT (and UGR)?
4. Which optics may each product accept (9.1 proposal), and are CRI 90 / UGR 19 right for the deep anti-glare family?
5. Is 0.9 m the right wall-washer range?

For the architect:
1. New table vs a JSON column on `Product`? (Recommended: table, same pattern as `paramSpec`.)
2. Separate pinned data file + upsert step vs fields in `ObjectRecord` (pins move) for the 18 specs.
3. Description update via the step (moderation queue side effect) vs regenerating records.
4. Cookie approach for OVAL and WASH: acceptable, or aimed cone only for wash in wave 1? Is lazy all-six-slot map mounting right, or a fixed always-mounted map (6 reads on every fragment)?
5. Snapshot-on-placement (per item) vs a design-level look flag as the mechanism for decision 5; where new designs would be stamped if the flag is chosen.
6. `lighting.fixtures` has no `.max()`; add one (e.g. 200) in this slice?
7. Merge key and CCT: change for legacy scenes too (colour of the first member is a latent bug) or keep exact?

## 15. Out of scope

- User aiming/tilt of spots; IES photometric files; snoot; per-product prices of accessories; vendor UI for light specs; beam variants as family SKUs; PANEL/LINEAR/LED-strip optics; CCT/optic in the low-light estimate; changing tone mapping or exposure; AI use of light specs; ABO light data.
