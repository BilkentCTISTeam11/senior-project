# CV2-16 — Catalogue completion programme plan (rev 2)

Status: PLAN rev 2 (2026-11-02), owner answers to section 5 recorded in 0b2. Docs only. No code, no DB or storage write, no download beyond the research metadata.
- Rev 1 got **APPROVE WITH CHANGES** from the independent architect review: 15 required changes plus nits.
- Rev 2 applies all of them except where the owner's answers of 2026-11-02 (section 0b) override the architect's recommendations.
- Each change was re-checked against `origin/main` `dee0643a`. The resolution table is section 9.
- Every track still gets its own spec, independent architect review, implementation, reviewers and validation doc before code lands.

Inputs:
- The 2026-11-02 sourcing research. Its essentials are copied to Appendices A–D, so this plan stands alone.
- `CV2-00`, `CV2-03r`, `CV2-04` (rev 2 and the owner answers), `CV2-05f`, `05f3`, `05g`, `05h`, `CV2-09`, `CV2-10`, `CV2-14`.
- Main's tasks 46a/46b (surfaces) and 50 (doors and windows) in the editor.

## 0. Owner decisions (binding)

### 0a. 2026-11-02, first set
1. **Goal.** No product type is missing, and every product is sellable. Generated and sourced items are sold by the platform
   vendor **Renoda Stüdyo** (`renoda-studyo`). Real vendors follow later through the same path.
2. **Sources.** Licensed real models come first: NVIDIA `nvidia/simready-assets` (CC BY 4.0), Poly Haven and ambientCG (both CC0).
   - NVIDIA files: we convert the USD ourselves and strip the MDL shaders.
   - Take **all** relevant ambientCG and Poly Haven materials.
   - NVIDIA blinds and curtains are decimated and taken.
   - Blender parametric generation (CC0 output) is the fallback and covers every gap.
3. **Compare and pick.** When a sourced model and a Blender model both exist for a type, render both with equal dimensions, triangle
   budget and texture budget, compare them, and keep the better one.
4. **Design looks are sellable products.** There are 12 lighting looks (L1–L12) and 10 wall elements (N1–N5, P1–P5); see Appendix C.
5. **Lighting tree.** A new `lineer-armatur` leaf holds the troffer as a variant. The LED panel must emit light. The surface spot stays under `spot`.
6. **Editor presets and search.** Built-in "nobody sells" presets are hidden once sold products exist, but stay visible in designs
   that use them. The wall, floor and ceiling sections get catalogue product search.
7. **Paint and glass.** Paint is a generic HEX palette on a CC0 plaster map; brand colour codes need the brand's permission. Glass is a
   material preset, plus glass partition and glass door products.
8. **Credits and forbidden sources.** CC BY credits go on `/credits`, with a short source line on the product page. CC BY files get no DRM.
   - Forbidden: manufacturer BIM, BlenderKit, ShareTextures, NC sets, the old Omniverse/Isaac packs, and Sketchfab (skipped for now).
   - Architecture photos may be used only as design references.

### 0b. 2026-11-02, answers to the rev 1 questions (these override the architect's §5 recommendations where they differ)
- **Design looks tree.** A new root `tasarim-uygulamalari` with 6 leaves: `gizli-aydinlatma`, `led-profil`, `duvar-nisi-ve-raf`,
  `tv-dolap-duvari`, `duvar-paneli-cita`, `baslik-duvari`.
  - The final slugs are fixed in the 16a spec.
  - The recessed spot (L4) stays under `spot`.
  - Lighting looks may also show in the Aydınlatma rail through search tags.
- **Wall-embedded looks.** Phase 1 builds them out in front of the wall. The room's wall is never cut.
- **Surfaces.** Publish **all** of them (~700).
  - Colourways become variants when they share the normal and roughness maps.
  - Waves may stage the rollout, but the end state is everything.
- **Price units by measure.** METRE for linear items (LED profile, cove, skirting). M2 for panels, boiserie and the backlit ceiling. PIECE
  for discrete items (niche, spot, step light).
  - Prices come from deterministic bands in an overlay file.
  - The owner checks a sample sheet.
- **Skirting** becomes a per-metre sellable product, using the params mechanism (16e0). The CV2-10 presets stay until then.
- **Fabric.** All fabric is taken and sellable as wall textile. It is also used for curtains and upholstery.
- **"Sellable".** A product has a listing and a quote request.
  - The price shows as "tahmini" (indicative) and is included in the design cost.
  - There is no cart and no payment, so no distance-sales duties apply.
  - Real ordering is a separate future project.
- **New-room defaults** stay free: hidden neutral presets at cost 0. A sold product adds cost when the user chooses it.
- **Poly Haven.** Items are downloaded one by one, by hand or throttled. This is not scraping. ambientCG runs in parallel.
- **Archibase (archibase.co) is FORBIDDEN.** See Appendix A.
- **Glass partition.** Its own leaf `cam-bolme` under `yapi-elemanlari`, as a stretchable floor-to-ceiling item.
- **Door/window style chips** are hidden once products of that type exist. The procedural default stays for a new opening, and an
  applied style stays visible.
- **Lights.** Touch devices keep ≤6 real lights. `RectAreaLight` is desktop-only, behind a quality setting. Spots beyond 6 are merged.
- **Opening fit** keeps main's ±5 cm (`OPENING_PRODUCT_TOLERANCE = 0.05`).
- **Troffer** sits under `lineer-armatur` and emits as PANEL.
- **Vendor-terms rights clause.** The owner supplies the text. It must exist before vendor uploads are promoted. It does not block W1–W4.

### 0b2. 2026-11-02, answers to the rev 2 questions (section 5)
- **Exit rule N = 2.** The programme ends when every ACTIVE leaf has at least 2 sellable products (16-0).
- **Leather is sellable**, like every other material: an upholstery and wall material, published under `duvar-kaplama`
  (wall use). It is also a generator input.
- **Fabric wall textile** goes under `duvar-kaplama`. There is no separate `duvar-kumasi` leaf.
- **Laminate, vinyl and SPC** get a new leaf `zemin-kaplama` under `yuzey-malzemeleri` (not under `parke`).

### 0c. Constraints
- No GPL/AGPL code in the shipped app. Blender is a build-time tool on the ai-server only.
- Budgets: ≤50k triangles and ≤2048 px for the primary model; ≤25k triangles and ≤1024 px for the mobile derivative.
- Live writes go only through `main` + `infra/deploy.sh origin/main`, after a backup and the owner's go.
- R2 uploads need the owner's go.
- fal.ai only per item, on the owner's request.

## 1. Verified starting point (origin/main dee0643a)

| Area | State on main (verified) | Consequence |
|---|---|---|
| Kinds and specs | `ProductKind {OBJECT, SURFACE}`.<br>`product_surface_specs`: targets, `M2`/`LITRE`, repeat size, colour/normal/roughness URLs, `paint_hex`/`paint_code`, coverage, coats.<br>`product_opening_specs`: `opening_type` DOOR/WINDOW, `operation`.<br>CV2-03r triggers: SURFACE needs one spec in the same transaction; commercial fields: TRY, stock/lead/min NULL. | No new kind needed. Paint fits as `LITRE` + hex with no maps. |
| Surface leaves | The migrations create `parke`, `fayans`, `boya`, `duvar-kagidi`. **`hali-kaplama`, `tas` and the placement rules for all surface leaves exist only in the dev seed** (`apps/api/prisma/seed/surfaces.ts`, `treeLeafRules`). Publication needs a leaf under `yuzey-malzemeleri` (`catalog/surface-readiness.ts`). | 16a must create the missing leaves and rules on live (section 2, 16a). |
| Editor surfaces (46b) | Floor, wall, per-wall and ceiling all use `SurfacePicker` (`StyleSheets.tsx:169/273/374/1468`). Its Library/Catalog tabs already have search (`kind:'SURFACE', surfaceTarget, q`). The card thumbnail is the **full colour map** (`SurfaceCatalog.tsx:167`). `MaterialGroup` = `'paint' \| 'brick' \| 'wallpaper'` (`materials.ts:32`). | 16f extends what exists. Thumbnails need a small image (16b). |
| Built-in presets | 54 procedural presets: floor 10; wall 34 (paint 26, brick 4, wallpaper 8 — 4 of the 34 wall presets are uncounted here); ceiling 10. Door styles: FLAT, PANEL, GLAZED, DOUBLE. Window styles: SINGLE, DOUBLE, GRID, TRANSOM. 7 opening colours. | Hide rule in 16f. Keys keep resolving through the `materialByKey` fallback. |
| Openings (50-A) | `OpeningProductPicker` (`kapi`/`pencere`, `has3d`). ±5 cm fit. Resize through a room PATCH. `OpeningFinish.productId`. Cost line `opening:<id>`. `422 OPENING_PRODUCT_INVALID`. | CV2-04 rev 2 predates this. The full rebase is 16d0; 16d1-lite uses the 50-A model as it is. |
| Scene stripping | `SceneDocumentSchema` is a plain `z.object`, so unknown keys are stripped. The `features` marker and `409 CLIENT_OUTDATED` exist **only in the CV2-04 spec**. | Build them once (16x) and share them between 16d0 and 16e. |
| Lighting | `FixtureType`: NONE, CHANDELIER, PENDANT, SPOT, LED_STRIP, FLOOR_LAMP, TABLE_LAMP, SCONCE. `INTERIOR_SLOTS = 6`. CV2-14 glow, `FIXTURE_GLOW_BY_CATEGORY`. `panel-armatur` **has** a defaults row (`fixtureType NONE`, 400–2500 TRY), so seeded panels emit nothing. | Add PANEL and LINEAR. Fixture type is set per product (16a). |
| Gate and origin | `SourceSchema` = `abo`, `renoda-fixture`, `renoda-sam3d`. `gate.ts:281` gives `role_unsupported` for any non-object role. The ceiling origin rule is `null` for `renoda-fixture` on `spot`, `ray-spot`, `panel-armatur`, `led-serit`, and for **every** source on `plafonyer` and `avize-sarkit`. A receipt-bound `originPolicy` path exists (`gate.ts:393-402`, CV2-05a4). | New sources must clear the origin rule through the receipt-bound policy path (16c). |
| Pinned data | `category-roles.json`, `canonical-leaves.json`, `seed-import-defaults.json` and the r3/r4 freeze tests are pinned. The precedent for extending them is `category-roles-bulk-r1.json`. | All tree changes go into overlays, including a canonical-leaves overlay and freeze tests. |
| Textures | Vendor upload writes the colour map as JPEG q90 and normal/roughness as PNG ≤2048 (`vendor-surface-textures.controller.ts:72`). A SURFACE variant overrides only the colour map. | One encoding decision (16b). Colourways that share normal/roughness are variants (owner 0b). |
| Search | The `search_vector` trigger has no `sku` or `paint_code`. There are no counts per (category, target). | 16f adds both. |
| Provenance and credits | `catalog_source_images` → `source_model_id`. `credits.service` reads `catalog_source_models`. `CREDIT_SOURCES = ['abo','renoda-fixture','renoda-sam3d']` (`catalog/credits.ts:20`). `catalog_source_products` is reusable. | Texture provenance and credits must be generalised (16h). |
| Worker GLB | `ALLOWED_EXTENSIONS` includes transmission, IOR, volume and emissive strength. It does **not** include `EXT_mesh_gpu_instancing`. | Blinds merge their slats into one mesh, or the extension is added with a viewer test (16d3). |
| Quota | `entitlements.assertUser` counts placed items only. | Params items count as items. Host-generated looks need a rule (16e). |
| Not on main | CV2-15 texture tier (`feat/cv2-15-texture-tier`). CV2-09 recess is behind `RECESS_ENABLED` (off). 04g is not built. | Mentioned only. Recessed products wait for 04g. |

## 2. Tracks

ClickUp ids:
- z8tj1hu16n ceiling lighting
- z8tj1hu16q surfaces
- z8tj1hu16t hide built-ins and search
- z8tj1hu16u design looks
- z8tj1hpghn openings
- z8tj1hpgxy stretchable products
- z8tj1hrf0t recessed spot
- z8tj1hpght skirting
- z8tj1hpghk tree
- z8tj1hpghp import

Sizes: S ≤ 2 days, M ≤ 1 week, L 2–3 weeks.

### 16-0 — Coverage audit and exit criterion (S) · z8tj1hpghk
- **Script.** A read-only script runs locally, then on live (owner's go). It counts sellable products per ACTIVE leaf.
  - A product counts as sellable when it is ACTIVE, not taken down, its vendor is APPROVED, and it has a price.
  - The script lists empty and thin leaves, by kind and by target.
- **Exit criterion for the programme.** Every ACTIVE leaf has ≥N sellable products. N is proposed as 2 (owner sets it).
- **Known gaps to add to the waves.**
  - ambientCG Bricks
  - laminate, vinyl and SPC flooring
  - stone and wood wall cladding
  - cork and rubber
  - acoustic wall panels
- **Re-runs.** The audit runs again after every wave (16i).

### 16a — Tree, surface leaves, fixture types (M) · z8tj1hpghk, z8tj1hu16n
**Tree changes.** All of these go in an idempotent tree migration, in the `catalog_v2_tree` pattern. Each added leaf also gets a
placement rule and a `canonical-leaves` overlay row.
- **Lighting:** `lineer-armatur`, holding batten, linear suspended, linear recessed, slot and troffer.
- **Openings:** `cam-bolme` under `yapi-elemanlari`.
- **Design looks:** the `tasarim-uygulamalari` root and its 6 leaves (0b).
- **Surfaces:** the leaves that exist only in the dev seed today, moved to live:
  - `hali-kaplama`
  - `tas`
  - `beton-mikrocement`
  - `duvar-kaplama` (brick, stone, lambri, acoustic panel, cork)
  - `tavan-kaplama` (office/acoustic and wood ceiling)
  - fabric wall textile and leather: under `duvar-kaplama` (0b2)
  - `zemin-kaplama` for laminate, vinyl and SPC (0b2)
- **Surface placement rules.** `parke`, `fayans`, `boya` and `duvar-kagidi` get their live placement rules here too, because today
  those rules exist only in the dev seed.
- **Live safety.** On live, the migration must give **no change** to the 05f-imported rows. A test checks this on a dump-shaped fixture.

**Overlays.** The pinned files are never edited, following the `category-roles-bulk-r1.json` precedent. Instead:
- `category-roles-cv216.json`, `canonical-leaves-cv216.json` and `seed-import-defaults-cv216.json` hold the roles, the attested
  origin policies, placement and the price bands per unit.
- The r3/r4 freeze tests are extended to load the overlays. The pinned shas stay unchanged.

**Fixture types.**
- One migration runs `ALTER TYPE "FixtureType" ADD VALUE 'PANEL'; … ADD VALUE 'LINEAR';`.
- A separate guarded data migration retypes the existing `panel-armatur` rows from NONE to PANEL, in the CV2-14a pattern.
- **Fixture type is set per product or family member, not per leaf.**
  - The leaf default is only the importer default.
  - A troffer in `lineer-armatur` emits PANEL; a batten or slot emits LINEAR.
  - `plafonyer` stays PENDANT.
- Rollback is code-only: the values stay in the enum, and the inverse SQL is noted as a comment.

**Engine.**
- `lighting.ts` gets profiles for PANEL (emissive face plus one downward light) and LINEAR (emissive line plus 1–2 lights along its length).
- Glow and `CEILING_PROXY_TYPES` are extended.
- Troffer and batten tuning goes through `FIXTURE_GLOW_BY_CATEGORY`.
- Slots: ≤6 real lights on touch. Spots beyond the slots are merged into one light per cluster (0b).
- `RectAreaLight` is desktop-only, behind the quality setting.

**Tests.**
- The migration chain on a scratch DB.
- `pnpm seed` run twice gives no change.
- Exhaustive switches in web, mobile, API, scene-schema and api-client types.
- The vendor and admin fixture-type dropdowns.
- CV2-14 lighting tests.

**Acceptance.**
- A `panel-armatur` product lights the room.
- The new leaves are visible in the tree, the rails (CV2-11), the admin pages and surface publication.

**Risk.** Enum exhaustiveness across all apps.

### 16b — Surface apply path and material waves (L, split 1a/1b/1c) · z8tj1hu16q, z8tj1hpghm
**Module.** A separate surface record schema and a separate apply module.
- They reuse the 05f primitives (batch, latch, upload, snapshot, rollback).
- The 05f strict-profile report sha stays untouched.
- Apply calls the API's `surfaceSpecSchema` and `surfaceReadiness`, which move to a shared package so the importer and the API use one definition.

**One transaction** writes the product (SURFACE, TRY, stock/lead/min NULL, Renoda Stüdyo), the spec, the images, any variants and the
texture provenance.

**Encoding (one decision).**
- Importer and vendor upload converge on the same format. Proposal: colour as WebP (or JPEG q90), normal and roughness as PNG/WebP lossless.
- The spec fixes this after measuring the size and quality of normal maps.

**R2 keys.**
- Content-addressed: `catalog/surfaces/<source>/<assetId>/<sha256>.<ext>`.
- Immutable, with long cache headers.
- The URL comes from the target environment's public base, so local, e2e and live each resolve their own.

**Texture tier before W1.**
- Tileables are imported at **1024 px primary** in W1. The GPU budget behind this: a 2048² RGBA map with mips is about 21 MB; three maps
  on six visible surfaces is about 380 MB, too much for phones.
- High-resolution comes later through CV2-15 or extra columns. If the spec keeps 2048 instead, it adds `*_mobile_url` now.
- The product image is a thumbnail of ≤512 px WebP, rendered by us. The Catalog card uses it instead of the full map.

**Fetch.**
- ambientCG through its API, at low volume.
- Poly Haven one item at a time, by hand or throttled (0b). Its API README requires a "Powered by Poly Haven" credit for *live* API
  use; we self-host, so that rule does not apply. The credit is shown anyway (16h).
- Allow-list by asset id.
- ambientCG `*Substance` (`.sbsar`) items are skipped.

**Screens.**
- Repeat size must be within 0.05–5 m.
- The aspect ratio must agree with the source's stated real-world size.
- Tileability is checked by an edge-difference metric.
- Map sizes and bytes are checked.
- The licence must come from the allow-listed source.

**Metadata.**
- Turkish name, `materials`, `colours` and `style_tags` are filled for search and filters.
- Colourways that share normal/roughness become `product_variants` (colour map override). Distinct materials are separate products.

**Slices.**
- **1a:** the apply branch, the minimal 16h, and the paint palette (~60 HEX colours, `LITRE`, no maps). The renderer applies one shared
  CC0 PaintedPlaster normal/roughness map; this is a renderer constant, not a product field.
- **1b:** the textured W1a tranche from ambientCG: parquet, tile, stone, plaster/concrete, ceiling, bricks.
- **1c:** the rest, so that ALL relevant surfaces are live: wallpaper, carpet, fabric, cladding, Poly Haven, gaps from 16-0.

**Public catalogue impact.**
- ~700 surfaces enter listing, search, rails and recommendations.
- The unit (m² or L) shows on native mobile cards and on the product page, next to "tahmini".
- There is no 3D viewer for surfaces; they show a swatch and a room render.
- Rail and default-filter rules decide whether surfaces are excluded from the furniture rails by default.

**Gates.**
- Gate unit tests.
- Idempotent re-run (NOOP).
- Rollback.
- e2e import into `keyif_catalog_e2e`.
- A stratified owner sample sheet before upload: about 10 per group, plus flagged outliers.

**Acceptance.**
- Every surface leaf is filled, with the correct tile scale and correct m² or litre cost lines.
- Credits list the sources.

**Risks.** Wrong real-world scale, texture memory, and the card flood (handled by variants and filters).

### 16c — Lighting generators and NVIDIA panels (M–L) · z8tj1hu16n, z8tj1hrf0t, z8tj1hpgxy
This track starts in parallel with 16a from day 1.

**Blender generator.** `gen_light.py` on the ai-server, extending A's `gen_fixture.py` style (CC0, parameters hash-pinned). It covers:
- recessed downlight
- surface spot
- track 1/2/3 m with heads
- LED panels: 595², 295×1195, 295×595, round; recessed, surface or suspended
- troffer
- batten
- plafonyer
- LED profile kits (17×8, 20×10, 57×17, 94×37) as stretch kits

**Glow rule per fixture type.** SPOT, PANEL, LINEAR and LED_STRIP need a named `Glow` mesh. PENDANT plafonyer models use CV2-14
emission and do not need one.

**NVIDIA conversion.**
- USD to glTF with `usd-core` (Apache-2.0) or Blender on the server.
- Drop the `.mdl` files and the OmniPBR references; map alb/nor/orm to glTF PBR.
- Decimate to ≤50k triangles (target ≤20k).
- The gate verifies each package's `LICENSE.txt` and its packaging JSON (`"license": "CC-BY-4.0"`), and pins `package_hash` and the dataset commit.
- The codepawl repack is used for triage only.

**Origin — amended 2026-11-03 (ADR, CV2-16c1 §4, architect review).** The receipt-bound `originPolicy` path binds an A-04 receipt
(`gate.ts:393-402`), so it serves only the A-09 seed path. CV2-16 object waves (`--kind object`) take the origin rule from a reviewed
code constant `OBJECT_ORIGIN_RULES[source][mount]` (first row: `renoda-blender` ceiling → `bottom-centre`), pinned and reviewed like
`SURFACE_SET_PINS`; `verify` measures it with `assetFactsViolations`; `catalog_source_models.derivation` stores
`{originRule, measuredBounds, receiptSha256}`. Records never declare their own origin; the pinned `category-roles.json` is untouched.
Superseded (history): New sources (`renoda-blender`/`renoda-fixture` ceiling, `nvidia-simready`, `polyhaven`) clear the origin rule through
the receipt-bound `originPolicy` path (CV2-05a4). This covers `plafonyer` and `avize-sarkit`, which are null for every source today.

**Acceptance.**
- Every lighting leaf has ≥2 sellable products that emit light, following CV2-14.
- Recessed items stay hidden until 04g.

**Dependencies.**
- 16a for the types and leaves.
- 16h before any NVIDIA product.
- 16g-lite for the pick.
- 16e0 for the profiles.
- 04g for recessed items.

### 16x — Scene-compat foundation (S–M), shared by 16d0 and 16e
- The design gets a `features: string[]` marker, written whenever a new-format key is present.
- The server's `save` returns `409 CLIENT_OUTDATED` when the stored scene has a feature and the incoming one lacks it, or when it
  silently loses a binding. The web reloads on that response.
- Deploy order: API first, then web. After the first such write, the API is not rolled back below this release.
- Unit and e2e tests use a stale-client fixture.

### 16d — Openings (L, split) · z8tj1hpghn, z8tj1hpgxy, z8tj1hrf0t
- **16d1-lite (S, early).** Import the 8 existing CC0 doors and windows (`selection-r2-sources/fixture-sources.json`) on main's 50-A
  model as it is.
  - One `product_opening_specs` row (`opening_type`, `operation`) per product, written in the same transaction.
  - `role_unsupported` is lifted only for opening records of allow-listed generator sources.
  - Size data is frame-inclusive, to match 50-A's ±5 cm fit.
  - They show at once in `OpeningProductPicker`.
- **16d0 (CV2-04r rebase spec, M).** CV2-04 rev 2 is reconciled with 50-A.
  - Extend `product_opening_specs`; never add a second table.
  - Fit stays at ±5 cm (0b).
  - Keep from CV2-04: door types (mapped onto `OpeningOperation` plus columns for clear sizes, `slide_depth`, `sill_height` and z
    extents), curtain and rail binding, `reconcileOpeningBindings`, `scanMatch` pricing, and retirement T0–T3.
  - It uses 16x.
  - Dilara is informed before the merge.
- **16d1 (M).** Door and window wave 1a/1b from CV2-04 §5.2, together with the opening gate block.
- **16d2 (M).** Glass, coordinated with `z8tj1h9n52` (Dilara) so the work is not duplicated.
  - A glass material preset: clear, frosted, fluted, tinted, mirror.
  - **Measured** transmission cost in the mobile WebView. If it is too high, touch uses an alpha fallback.
  - Glass doors (`full_glass`).
  - `cam-bolme` partitions as stretchable floor-to-ceiling items: a frame profile kit plus panes, using 16e0 params.
- **16d3 (M).** Curtains (Blender pleats × fabrics), rails and blinds.
  - Blind slats are merged into one mesh per blind, or `EXT_mesh_gpu_instancing` is added to `ALLOWED_EXTENSIONS` with a viewer test.
  - NVIDIA `blinds_window_*` (152k–609k triangles) are decimated and compared against the parametric blinds in 16g-lite.
  - Binding follows CV2-04 §3. Stretch uses 16e0.
  - **Interactive open/close (owner, 2026-11-02).** In the editor the user drags a curtain panel (or a blind's bottom rail) to
    close or open it continuously: curtains gather toward their stack side (one or both sides for a pair), roller/venetian blinds
    raise and lower. The open fraction (0–1) is stored per placed item in the scene (a `params` field from 16e0, saved and shared),
    clamped to the window, and works with mouse and touch (one-finger drag on the panel; no conflict with camera orbit). Geometry:
    curtains use a stacked-pleat deformation (bone/morph or per-pleat scale along the rail) baked into the product GLB; blinds scale
    the slat block and keep the bottom rail. Daylight through the window follows the open fraction (ties to the editor-light
    work on sun only through openings). Acceptance adds a Playwright drag test (open → half → closed → reopen) on desktop and touch.
- **16d4.** Legacy `mera-form` retirement (CV2-04 04f), once the replacements are ACTIVE.
- **Style chips.** Hidden once products of the type exist (16f).
- **Acceptance.**
  - Every opening can take a sold product of its type.
  - Curtains and blinds bind to windows and follow resizes.
  - Cost follows 50-A and CV2-04 §4.

### 16e — Parametric placement and design looks (L, split 16e0–16e5) · z8tj1hu16u, z8tj1hpgxy, z8tj1hpght
**One mechanism (16e0, decided in its spec).**
- Ordinary `PlacedItem`s get an optional `params` field (`{length?, width?, height?, depth?}`) and a host binding
  (`host: {kind, wallIndex?, span?, openingId?, itemId?, ceilingAreaId?}`).
- Everything linear or discrete becomes an ordinary item with params: LED profiles, slot, washer, grazing, step light, skirting LED,
  under-cabinet, halo, slat panel, floating shelf, curtains, blinds, `cam-bolme`, radiators, worktops, skirting.
- The fixed scale rule (FR-VND-07) is relaxed, in a bounded way, to "scale is derived from params within the spec ranges".
- A separate `scene.looks[]` list is kept **only** for host-generated geometry that is not one object: the cove (ceiling perimeter
  drop), build-out niche, shelf and TV/wardrobe/bookcase walls, and the backlit ceiling. The 16e1 spec may still fold these into
  params items if the architect finds that simpler.

**Data.**
- A generic `product_param_specs` table (OBJECT-only, 1:1) holds the stretch axis, min/max/step per axis, `price_unit`
  (`PIECE` | `METRE` | `M2`, set by measure per 0b), kit node names (`CapStart`/`Middle`/`CapEnd`) and the host kinds.
- A narrow `product_look_specs` table holds only look-specific facts: `look_type`, `build_out_depth`, the drop and lip of the cove,
  and the default material refs.

**Cost, quota and validation.**
- Items with params cost quantity × unit, where quantity is metres, m² or pieces derived from params.
- Looks get their own line kind.
- `entitlements.assertUser` and the PLACE events count looks as placements.
- Range and host validation run with editor/server parity.
- Everything rides on 16x.

**Geometry.**
- Wall-embedded looks are build-outs (0b): a furring box of 100–400 mm, with the niche or recess cut inside the box.
  - Placed by picking a wall and a span.
  - Collision volume = the build-out.
  - The baseboard is cut along the span.
- Ceiling looks use the ceiling or `ceilingAreas`. Slot, washer and L4 use the CV2-09/04g ceiling recess (flag-gated).
- Lighting: emissive geometry always, plus real lights within the slots. Cove, backlit and long strips use emissive surfaces plus a
  fake gradient on touch.

**Skirting.** A per-metre params product bound to the wall base. CV2-10 presets stay until it ships, then follow the 16f hide rule.

**Parts.**
- 16e0: params, host binding, stretch kit. Shared by 16c, 16d and skirting.
- 16e1: data, API, scene, `looks[]`.
- 16e2: engine, cost, server parity.
- 16e3: editor (host pick, span handles).
- 16e4: looks wave 1 — P1 slat + LED, N1 niche, L2 profile, L1 cove, P2 wainscoting, skirting.
- 16e5: the rest, plus L3/L4/L5 after 04g.

**Acceptance.** All 22 looks are placeable and sold at the right unit and price, render lit on desktop and touch, and survive save,
reload and a stale-client save (409).

### 16f — Editor: hide built-ins, search (M) · z8tj1hu16t
**Hide rule (pure function, tested).**
- A tested table maps each preset to `(categorySlug, target)` in the single tree.
- `MaterialGroup` grows into this mapping.
- When at least one sellable product exists for that pair, the preset is hidden from the Library tab.
- The counts come from a small cached endpoint `GET /catalog/surface-counts` per (category, target).
- **If the endpoint is unavailable or the device is offline, nothing is hidden** (fail open).

**What stays visible.**
- "Applied" means the preset is used anywhere in the current design. An applied preset stays visible and selectable.
- New-room defaults stay as hidden neutral presets at cost 0 (0b).
- "Return to library": choosing the library tab when the current key is hidden shows the applied preset plus the neutral default.

**Openings.** Style chips are hidden once door or window products of that type exist. The procedural default and an applied style stay.

**Search.**
- A migration adds `sku` and `paint_code` to the `search_vector` trigger, with a backfill; the inverse is noted.
- Group chips, sort, and search in `OpeningProductPicker`.

**Acceptance.** Playwright on desktop and mobile:
- A seeded group hides its presets, including when a family/variant surface product exists.
- An old design keeps its preset.
- Search by name, SKU or paint code works.
- Offline shows everything.

### 16g-lite — Compare and pick (S) · cross-cutting
- **Normalise both candidates.** Same nominal bounding box, same triangle cap, same texture budget, both gate-passed.
- **Render.** The same camera in the app viewer (headless Playwright), day and night with the fixture on, 4 views at 1000 px, laid out
  on one contact sheet.
- **Metrics.** Triangles, bytes, materials, texel density, dimension error, Glow lit-pixel share.
- **Decision rule (pinned before running).**
  - A gate or hard-metric failure loses.
  - Otherwise the owner picks.
  - On a tie: CC0 wins, then fewer bytes.
- **Record.** `docs/tasks/catalog/cv2-16g/compare-<type>.json`.
- **First pairs.** NVIDIA vs Blender panel, Poly Haven vs Blender batten, NVIDIA vs parametric blind.

### 16h — Licence register and credits (M) · cross-cutting
**Allow-list.** A pinned `sources-cv216.json` lists:
- the dataset ids (`nvidia/simready-assets@<commit>`, ambientCG and Poly Haven asset ids)
- the licence id, terms URL and attribution template per source

The gate refuses any source not on the list. Forbidden sources (Appendix A, Archibase included) are never listed.

**Provenance.**
- A new `catalog_source_textures` table with an FK to `catalog_source_products`. It holds the slot, sha256, source, licence, author,
  URL and changes.
- Image provenance is generalised for SURFACE products.
- Generator `inputs[]` record their textures.
- NVIDIA records pin `package_hash` and the commit. Their changes text reads "converted to glTF, MDL removed, simplified to N
  triangles, textures resized".

**Credits.**
- `CREDIT_SOURCES`, `isCreditSource` and the credits queries are extended to the new sources and to textures.
- Product images that are renders of a CC BY model carry the same CC BY credit.
- The product page gets one short line, e.g. "3D model: NVIDIA SimReady, CC BY 4.0, modified".
- No wording may imply NVIDIA endorsement (CC BY §2(a)(6)).
- A test asserts that every public CC BY product has a credit and that GLBs are unencrypted. Signed URLs are fine.

**Vendor `renoda-studyo`.** Its description and source list are updated to name NVIDIA SimReady, Poly Haven, ambientCG and Renoda-generated content.

**Vendor uploads.** Promotion waits for the owner's rights clause (0b).

### 16i — Live waves and rollback (M per wave) · z8tj1hpghp
**Per wave, using the CV2-05h runbook.**
1. Read-only facts and the 16-0 audit.
2. Backup and restore rehearsal.
3. `migrate deploy` rehearsal.
4. Deploy (G-D1, owner go).
5. `verify`, then `plan`.
6. R2 upload (G-R1, owner go).
7. Apply (G-A1).
8. Smoke, the owner sample and the 16-0 re-run.

Before W1, verify the live 05f bulk state, so the selection bases do not collide.

**Deploy order.**
1. Enum and tree migrations.
2. API.
3. Web.
4. Data import.

No params or `looks[]` are written before the 16x `features` marker is live.

**Rollback per wave.**
- Migrations are forward-only, with the inverse SQL as a comment. Enum values stay.
- The kill switch sets the batch's products INACTIVE.
- Saved designs fall back: a hidden surface resolves its library or neutral fallback; an opening falls back to the procedural look; a
  params item falls back to a proxy.
- Leftover R2 objects are listed and deleted only on the owner's go. The keys are content-addressed, so nothing is overwritten.
- Credits stay consistent: INACTIVE products leave `/credits`.

**Waves (each its own PR to `main`).**
- W1: 1a paint, then 1b textured.
- W2: lighting.
- W3: doors and windows (lite, then 1a).
- W4: curtains, blinds, glass.
- W5: params products and looks wave 1.
- W6: the rest of the surfaces (1c) and looks wave 2.

## 3. Delivery sequence (calendar ranges are estimates from 2026-11-03, one implementer plus reviews)

| # | Slice | Depends on | Visible result | Range |
|---|---|---|---|---|
| 1 | 16-0 audit + 16h-min + **16b-1a** (apply branch, paint palette) | — | ~60 sellable paints | wk 1–2 |
| 2 | **16a** (in parallel with 1) | — | LED panel lights up; new surface and look leaves live | wk 1–2 |
| 3 | **16c** wave 1 (in parallel; Blender, no recess) | 2 | Lighting leaves filled except recessed | wk 2–4 |
| 4 | **16b-1b** W1a textured (1024 primary, thumbnails) | 1 | Parquet, tile, stone, plaster, ceiling, bricks | wk 2–4 |
| 5 | **16d1-lite** (8 existing doors and windows on 50-A) | 1 | Doors and windows in the existing picker | wk 3 |
| 6 | **16f** hide and search | 4 | Built-ins replaced by sold products | wk 4–5 |
| 7 | **16g-lite** + NVIDIA panels, Poly Haven batten | 3 | Recorded picks | wk 5 |
| 8 | **16x** + **16e0** params, stretch kit → LED profiles, skirting, `cam-bolme` | 2 | Stretchable sold items | wk 5–8 |
| 9 | **16d0** rebase → **16d1** wave 1a/1b, **16d2** glass, **16d3** curtains and blinds | 8 | Full openings range | wk 7–11 |
| 10 | **16b-1c** (all remaining surfaces, fabric, cladding, Poly Haven) | 4 | End state: all surfaces | wk 6–10 |
| 11 | **16e1–16e4** looks wave 1 | 8 | First sellable design looks | wk 9–13 |
| 12 | 04g → recessed lights, **16e5**, **16d4** retirement | CV2-09, 04g | Everything else | wk 12–16 |

## 4. Target counts (estimates; each wave's dry run gives the real numbers)

| Group | Source mix | Products (est.) |
|---|---|---|
| Parquet, wood floor, planks | ambientCG WoodFloor 74, Planks ~40, Wood ~20; Poly Haven ~25 | ~160 |
| Laminate, vinyl, SPC, cork, rubber | Wood/Plastic-derived ambientCG and Poly Haven, plus Blender | ~25 |
| Tile | ambientCG Tiles 164; Poly Haven ~60 | ~220 |
| Stone (marble, terrazzo, travertine, granite, onyx) | ambientCG 26+21+14+14+15; Poly Haven 17+ | ~105 |
| Plaster, concrete, microcement | ambientCG 18+7+6+~25; Poly Haven plaster 33, wall ~20 | ~105 |
| Wall cladding (bricks, stone/wood cladding, acoustic panels) | ambientCG Bricks, Planks; Blender acoustic | ~40 |
| Wallpaper | ambientCG 7, Poly Haven 1, Blender pattern colourways | ~40 |
| Carpet, fabric wall textile and leather | ambientCG Carpet 16 + Fabric 90 + Leather 50 (0b2); Poly Haven fabric 43 | ~200 |
| Office and wood ceiling | ambientCG OfficeCeiling 6 + Blender | ~10 |
| Paint (HEX palette) | Generic palette | ~60 |
| Ceiling and linear lighting | Blender ~70; NVIDIA 5; Poly Haven ~10 | ~85 |
| LED profiles, skirting (params) | Blender kits | ~15 |
| Doors / windows / `cam-bolme` | Blender | ~28 / ~22 / ~9 |
| Curtains and rails / blinds | Blender with CC0 fabrics; NVIDIA blinds (16g) | ~22 / ~14 |
| Design looks (L1–L12, N1–P5) | Parametric, 2–4 variants each | ~60 |
| **Total** (variants count inside products) | | **~1,220** |

## 5. Remaining open questions for the owner

None. The three rev 2 questions (N, leather, fabric and laminate slugs) were answered on 2026-11-02; see 0b2.
The track specs (`CV2-16a-taxonomy.md`, `CV2-16b1a-surface-apply-paint.md`, ...) list their own questions.

## 6. Programme risks

- **Scope.** About 1,220 products and a new placement mechanism. Mitigation: waves, each useful on its own.
- **Parallel ownership.** Dilara owns 50-A and the mirror/glass task. Mitigation: 16d0 first, and a talk with her before the merge.
- **Licence.** A CC BY product without its credit breaks the licence. Mitigation: the 16h gate and test.
- **Mobile performance.** Mitigation: 1024 tileables, slot merge, measured transmission.
- **Live data.** Mitigation: the 05h runbook, a backup per wave, the batch kill switch, and owner go at every gate.

## 9. Architect findings → resolution

| # | Finding | Where |
|---|---|---|
| 1 | §1 facts: dev-seed-only leaves and rules, panel defaults row, null origins, existing pickers, `MaterialGroup`, 409 spec-only, thumbnail, search, counts, provenance, encoding, variant override, instancing, renoda-studyo, overlays, missing leaves | §1, 16a, 16b, 16h, 16x |
| 2 | Coverage audit plus missing surface groups | 16-0, §4 |
| 3 | Re-slice: 1a/1b, parallel lighting, 16d1-lite | 16b, 16d, §3 |
| 4 | Separate surface schema and apply module, shared spec validation, one transaction, R2 keys, env base URL, renoda-studyo | 16b, 16h |
| 5 | Texture tier: 1024 primary, thumbnail | 16b |
| 6 | Provenance and credits generalised, NVIDIA licence check, no endorsement | 16h, 16c |
| 7 | One params mechanism, generic param spec, narrow look table, quota | 16e |
| 8 | Fixture type per product, migrations, tests, origin | 16a, 16c |
| 9 | Hide rule by category and target, counts endpoint, fail open, applied, return to library | 16f |
| 10 | `sku` and `paint_code` in search, Turkish metadata | 16f, 16b |
| 11 | 16g-lite | 16g-lite |
| 12 | Public catalogue impact | 16b |
| 13 | Rollback and deploy order per wave | 16i |
| 14 | "Sellable" | 0b (owner answer) |
| 15 | Blinds instancing or merge; measured transmission | 16d2, 16d3 |
| Nits | Calendar ranges; stratified sample; tree no-op on live; aspect screen; Glow per type; Poly Haven API terms; `FIXTURE_GLOW_BY_CATEGORY` | §3, 16b, 16a, 16c |
| Owner overrides | 6-leaf looks root (not the architect's split); publish all surfaces; build-out first | 0b |

---

## Appendix A — Licence verdicts (quoted, 2026-11-02)

| Source | Verdict | Clause (quoted) | Notes |
|---|---|---|---|
| NVIDIA `nvidia/simready-assets` | OK, CC BY 4.0 | Repo tag `license:cc-by-4.0`. Each package's `.metadata/LICENSE.txt` = "Attribution 4.0 International", and `"license": "CC-BY-4.0"` in `com.nvidia.simready.packaging.json` | 2,677 assets; USD + PNG PBR + `.mdl`; no GLB. Strip the MDL, convert, check every package. |
| CC BY 4.0 duties | Must follow | §3(a)(1): "retain … identification of the creator(s) … a copyright notice … a notice that refers to this Public License … indicate if You modified the Licensed Material … include … the URI or hyperlink to, this Public License." §2(a)(5)(B): "You may not … apply any Effective Technological Measures to, the Licensed Material …". §2(a)(6): no implied endorsement | Credit, "modified", licence link. No DRM. No endorsement wording. |
| `codepawl/simready-glb` | Licence OK, but a repack | "Models by NVIDIA SimReady, licensed CC BY 4.0 … credit NVIDIA as the original author." | Triage only. |
| `imagine-io/PhysicalAI-Simready-Kitchen-Assets` | CC BY tag, provenance unclear | No per-file provenance | Not used. |
| imagineio Homes / Kitchens-v1, Yootta Home | FORBIDDEN | `cc-by-nc-4.0`, `cc-by-nc-sa-4.0` | NC licence. |
| Old Omniverse/Isaac packs | FORBIDDEN | NVIDIA-only / no-redistribution terms | Owner decision. |
| Poly Haven | OK, CC0 | "Our assets are all licensed as CC0 … You can use our assets for any purpose … You can redistribute them … You do not need to give credit". ToS §3.2: "Web scraping or data mining without express permission" is forbidden. API README: "building on the live API specifically requires a small 'Powered by Poly Haven' credit." | 521 models (29 lighting), 869 textures. Downloaded one by one, by hand or throttled; self-hosted; credited. |
| ambientCG | OK, CC0 | "All ambientCG assets are provided under the Creative Commons CC0 1.0 Universal License … copy, modify, distribute and perform the assets, even for commercial purposes" | ~2,928 assets. |
| Kenney | OK, CC0 | "Creative Commons CC0" | Stylised. Not used. |
| Sketchfab | Skipped (owner) | CC BY needs credit; uploader rights uncertain | — |
| BlenderKit | FORBIDDEN | RF is allowed only "if the models can't be extracted by the users in an easy way"; no "re-sale of the asset in the same form" | — |
| ShareTextures | FORBIDDEN | "No asset redistribution on other websites, in plugins, or as part of collections without our written permission"; "No automated downloads, hotlinking" | — |
| Manufacturer BIM (BIMobject, Legrand, REHAU, Kreon …) | FORBIDDEN as a library | BIMobject: "solely for your own personal use (and not for any commercial purposes …)"; Legrand: "no license is granted under these terms" | Allowed only via vendor upload with the rights clause. |
| **Archibase (archibase.co)** | **FORBIDDEN** (owner, 2026-11-02) | Its only terms are a disclaimer: "All Images and Objects are the property of their Respective Owners"; "provided as is"; may be modified. There is no grant to redistribute or serve models in an app. | Models are user-uploaded with unclear provenance. |
| Architecture/design sites | Reference only | Copyrighted | Never textures, thumbnails or image-to-3D input. |

CC BY credit template: `"<asset>" by NVIDIA (SimReady Assets), CC BY 4.0, https://creativecommons.org/licenses/by/4.0/ — converted to glTF and simplified by Renoda.`

## Appendix B — Usable sourced 3D items

- **NVIDIA (CC BY):**
  - `lamp_ceiling_50cm_square_a01/_a02` (24k/40k)
  - `lamp_ceiling_1m_rectangle_a01/_a02` (27k/43k)
  - `lighting_overheadLed_lightPanel_a01` (29k)
  - `lamp_ceiling_corner_a01` (67k)
  - `grid_ceiling_a01` (T-bar grid, 4.7k)
  - `structure_ceiling_a01` (12.6k)
  - `lamp_table_bedside_a01` (49k)
  - `light_head_bed_a01` (19k)
  - `blinds_window_{2m,4m}_{open,closed}_a0x` (10 items, 152k–609k)
  - Reference only: hex-grid, rectangular frame, main light (189k–231k)
  - Not in the set: downlights, track lights, troffers, battens, flush mounts, LED profiles
- **Poly Haven (CC0):**
  - `modern_ceiling_lamp_01` (5.6k)
  - `mounted_fluorescent_lights` (17.8k)
  - `hanging_industrial_lamp` (9.5k)
  - `caged_hanging_light`
  - `industrial_wall_lamp`
  - `industrial_wall_sconce` (9.8k)
  - `Chandelier_01/02/03`
  - `chinese_chandelier`
  - `lantern_chandelier_01`
  - `pull_chain_light_socket`
  - `lightbulb_led`
  - `rollershutter_door`
  - `rollershutter_window_01..03`
  - `chinese_screen_panels`
- **Repo (CC0, A's `gen_fixture.py`):**
  - Doors: `door-{flat-oak,flat-anthracite,glazed-white,panel2-white,panel6-white}-900x2100`
  - Windows: `window-pvc-{single-600x1300,double-1200x1300,balcony-900x2200}`
  - All excluded today with `opening_cv2_04`.

## Appendix C — Design-look taxonomy (all parametric, CC0 materials; leaf per 0b; unit per 0b)

| # | EN / TR | Typical dimensions | Host | Leaf / unit |
|---|---|---|---|---|
| L1 | Cove / gizli aydınlatma | lip 50–100, setback 40–75, gap 150–250 mm | ceiling perimeter | gizli-aydinlatma / METRE |
| L2 | Shadow-gap profile / gömme lineer profil | groove 18–60; 57×17 to 94×37 mm | ceiling, wall | led-profil / METRE |
| L3 | Linear slot | aperture 16–100 mm, 0.6–3 m+ | ceiling (04g) | led-profil / METRE |
| L4 | Recessed spot / gömme spot | Ø 55–225, cut-out 45–205 | ceiling (04g) | `spot` / PIECE |
| L5 | Wall washer | Ø 80–150 or linear, ~⅓ wall height from the wall | ceiling (04g) | led-profil / PIECE or METRE |
| L6 | Wall grazing | linear ≤300 mm from the wall | ceiling or floor edge | led-profil / METRE |
| L7 | Step light / basamak | 70×70 to 250×70 mm | stair wall, riser | gizli-aydinlatma / PIECE |
| L8 | Niche light | strip or Ø 30–50 spot | inside N1/N2 | duvar-nisi-ve-raf / PIECE |
| L9 | Skirting LED | profile 10–20 at a 60–120 skirting | wall base | led-profil / METRE |
| L10 | Backlit ceiling / ışıklı gergi tavan | any area, 100–150 mm plenum | ceiling area | gizli-aydinlatma / M2 |
| L11 | Under-cabinet LED | profile 17×8 | item underside | led-profil / METRE |
| L12 | Mirror/headboard halo | offset 20–40 mm | behind a panel or mirror | gizli-aydinlatma / METRE |
| N1 | Wall niche / duvar nişi | W 300–1,200, H 300–1,200, D 90–125 | wall build-out | duvar-nisi-ve-raf / PIECE |
| N2 | Recessed shelves | W 400–1,200, D 120–300 | wall build-out | duvar-nisi-ve-raf / PIECE |
| N3 | TV/media wall | TV + 50–100 per side, D 80–150 | wall (furring 100–400) | tv-dolap-duvari / PIECE or M2 |
| N4 | Wardrobe wall | D 600, floor-to-ceiling, 400–600 modules | wall / alcove | tv-dolap-duvari / METRE |
| N5 | Bookcase wall | D 300–350, 600–900 modules | wall / alcove | tv-dolap-duvari / METRE |
| P1 | Slat panel + LED / çıtalı panel | slat 15–40 × 15–25, gap 10–20 | wall, ceiling | duvar-paneli-cita / M2 |
| P2 | Wainscoting, boiserie / lambri | H 900–1,200, mouldings 20–60 | wall | duvar-paneli-cita / M2 |
| P3 | Fluted panel | pitch 20–40 mm | wall, island front | duvar-paneli-cita / M2 |
| P4 | Floating LED shelf | L 600–1,800, D 200–250, T 40–60 | wall | duvar-nisi-ve-raf / PIECE |
| P5 | Headboard wall | bed width + 300–600 per side, H 1,000–1,400 | wall | baslik-duvari / PIECE or M2 |

## Appendix D — Material sources and parametric seeds

- **ambientCG (CC0), counted 2026-11-02:**
  - Wood: WoodFloor 74 (+9 Substance, skipped), Planks 59, Wood 102.
  - Tile and stone: Tiles 164 (+18 Substance), Terrazzo 21, Marble 26, Travertine 14, Granite 14, Onyx 15.
  - Soft materials: Wallpaper 6 (+1), Fabric 90 (+11), Leather 50, Carpet 16.
  - Plaster, paint and concrete: PaintedPlaster 18, Plaster 7, Paint 6, Concrete 61, PaintedWood 17.
  - Other: OfficeCeiling 6, Bricks (to be counted in 16-0). Glass 0, so glass is a glTF material.
- **Poly Haven (CC0):**
  - 521 models and 869 textures.
  - Parquet: 3 named, 14 tagged, 27 wood+floor.
  - Tiles: 115 tagged.
  - Others: fabric 43, plaster 33, indoor wall 48, marble 17, wallpaper 1, carpet 1.
- **Lighting seeds:**
  - Recessed downlight: Ø 85–225, cut-out 68–205, 24–60°.
  - Surface spot: Ø 55–100 × H 80–200.
  - Track: 1/2/3 m, heads Ø 55–90 × L 120–200.
  - Panel: 595², 295×1195, 295×595, round Ø 120–600; 10–12 mm (edge-lit) or 30–40 mm (back-lit) thick.
  - Troffer: 595×595×50–80.
  - Batten: 600/1200/1500 × 30–75.
  - Plafonyer: Ø 250–600 × H 60–120.
  - LED profile: 17×8, 20×10, 57×17, 94×37.
- **Opening seeds:** CV2-04 §5.1 (door types, casing 70, wall 100, sliding track 80, balcony 900–2400 × 2000–2400).
