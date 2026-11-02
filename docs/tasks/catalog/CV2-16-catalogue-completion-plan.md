# CV2-16 — Catalogue completion programme plan (rev 1)

Status: PLAN rev 1 (2026-11-02). Docs only, no code, no DB or storage write, no download beyond the research metadata. Not yet
architect-reviewed. Every track below gets its own spec, independent architect review, implementation, reviewers and validation
doc under the normal catalog-v2 workflow before any code lands.
Base: `origin/main` `dee0643a`. Inputs: the 2026-11-02 sourcing research (essentials copied to Appendix A–D so this plan stands
alone), `CV2-00`, `CV2-03r`, `CV2-04` (rev 2 + owner answers), `CV2-05f`/`05f3`/`05h`, `CV2-09`, `CV2-10`, `CV2-14`, main's tasks
46a/46b/50 (surface and opening products already in the editor), and the code named in section 1.

## 0. Owner decisions (2026-11-02, binding)

1. **Goal:** no product type is missing from the app, and every product is sellable. Generated and sourced items are sold under the
   platform vendor **Renoda Stüdyo** (`renoda-studyo`). Real vendors later use the same path.
2. **Sources:** licensed real models first. NVIDIA `nvidia/simready-assets` (CC BY 4.0; we convert the USD ourselves and strip the MDL),
   Poly Haven and ambientCG (CC0). Take **all** relevant ambientCG and Poly Haven materials (parquet/wood, planks, tiles, terrazzo, marble,
   plaster, paint-like, fabric, carpet, wallpaper patterns, office ceiling …). NVIDIA blinds and curtains are decimated and taken.
   Blender parametric generation (CC0 output) is the fallback and covers everything the sources lack.
3. **Compare and pick:** when a sourced model and a Blender model both exist for a type, render both at the same dimensions, triangle
   budget and texture pixel budget, compare them (objective metrics plus the owner's visual check, 16g), and keep the better one.
4. **Design looks are sellable products:** 12 recessed or embedded lighting looks (L1–L12) and 10 wall-embedded elements (N1–N5, P1–P5)
   (Appendix C).
5. **Taxonomy:** a new `lineer-armatur` leaf, with the troffer as one of its variants. The LED panel must emit light. Surface spots stay under `spot`.
6. **Editor:** built-in presets that nobody sells are hidden once sold products exist (they still show for existing designs that use
   them). The wall, floor and ceiling sections get catalogue product search.
7. **Paint** is a generic HEX palette on a CC0 plaster map, and brand codes are used only with the brand's permission. **Glass** is a
   material preset, plus glass partition and glass door products.
8. **Credits:** CC BY credits go on `/credits`, with a short source line on the product page. CC BY files get no DRM. **Forbidden:**
   manufacturer BIM, BlenderKit, ShareTextures, NC sets, the old Omniverse/Isaac packs and Sketchfab (skipped for now). Architecture
   photos are used only as design references.

Constraints:
- No GPL/AGPL code in the shipped app. Blender runs only as a build-time tool on the ai-server.
- Budgets: primary ≤50k triangles and ≤2048 px textures; mobile derivative ≤25k triangles and ≤1024 px.
- Live writes go only through `main` + `infra/deploy.sh origin/main`, after a backup and the owner's go. R2 uploads also need the owner's go.
- fal.ai is used only when the owner asks, per item.

## 1. Verified starting point (origin/main dee0643a)

| Area | State on main | Consequence for this plan |
|---|---|---|
| Product kinds | `ProductKind {OBJECT, SURFACE}`, `product_surface_specs` (targets, `M2`/`LITRE`, repeat size, colour/normal/roughness map URLs, `paint_hex`/`paint_code`, coverage, coats), `product_opening_specs` (`DOOR`/`WINDOW`, `SINGLE_LEAF`/`DOUBLE_LEAF`/`SLIDING`/`FIXED`/`TILT_TURN`); CV2-03r integrity triggers | Surfaces and doors/windows need **no new kind**. Paint already has the right shape (`LITRE` + hex). |
| Editor surfaces (task 46b) | `SurfacePicker` with Library/Catalog tabs; the catalog tab already searches (`useInfiniteProducts({kind:'SURFACE', surfaceTarget, q})`); `MaterialRef.productId`; surface cost lines | 16f is about hiding presets and making the catalogue the default, not about building search from scratch. |
| Editor openings (task 50-A) | `OpeningProductPicker` (categories `kapi`/`pencere`, `has3d`), `OPENING_PRODUCT_TOLERANCE = 0.05` m, resize-to-product via room PATCH, `OpeningFinish.productId`, cost line `opening:<id>`, `422 OPENING_PRODUCT_INVALID` | **CV2-04 rev 2 predates this.** Its `product_opening_profiles` table, 8 % `effectiveFit` and picker overlap main. They must be rebased the way 03r rebased surfaces (16d0). |
| Built-in presets | `materials.ts`: 54 procedural presets (floor 10, wall 34 of which 26 are paint, 4 brick and 8 wallpaper, ceiling 10). `openings.ts`: door styles FLAT/PANEL/GLAZED/DOUBLE, window styles SINGLE/DOUBLE/GRID/TRANSOM, 7 colours | Hide rule in 16f. Keys must keep resolving forever (`materialByKey` legacy fallback). |
| Lighting | `FixtureType` = NONE, CHANDELIER, PENDANT, SPOT, LED_STRIP, FLOOR_LAMP, TABLE_LAMP, SCONCE; `INTERIOR_SLOTS = 6`; glow/emission (CV2-14); `CEILING_PROXY_TYPES` | There is no PANEL or LINEAR type. `panel-armatur` resolves to NONE (it has no default row), so an LED panel gives no light today (16a). |
| Tree | `20261022101000_catalog_v2_tree`: `aydinlatma` has `spot`, `ray-spot`, `panel-armatur`, `plafonyer`, `led-serit` …; `yuzey-malzemeleri` has `parke`, `fayans`, `boya`, `duvar-kagidi`, plus seed leaves `hali-kaplama`, `tas`; `yapi-elemanlari` has `kapi`, `pencere`, `kornis`; `dekorasyon` has `perde`, `stor` | New leaves are required: `lineer-armatur`, a glass partition leaf and the design-look leaves (16a). |
| Roles/gate | `category-roles.json`: 88 object, 5 opening (`kapi`, `pencere`, `perde`, `stor`, `kornis`), 4 material. Ceiling origin for `renoda-fixture` is `null` on `spot`/`ray-spot`/`panel-armatur`/`led-serit`. `gate.ts:281` gives `role_unsupported` for any non-object. `SourceSchema` = `abo`, `renoda-fixture`, `renoda-sam3d` | The 5 doors and 3 windows in `selection-r2-sources/fixture-sources.json` (A's `gen_fixture.py`, CC0) are blocked (`opening_cv2_04`). We need new sources and an opening, ceiling and surface path (16b/16c/16d). |
| Importer | 05b/05f `SEED` batches (OBJECT only, `apply.ts`), R2 upload with If-None-Match, live wrapper and runbook `CV2-05h`, provenance `catalog_source_*` (OBJECT, `asset_id` unique), `/credits` + `CreditLines` (05g) | We reuse the pipeline. SURFACE rows have no `assets_3d`, so they need a texture-provenance path (16h). |
| Worker GLB budget | `ALLOWED_EXTENSIONS` already includes `KHR_materials_transmission`, `_ior`, `_volume`, `_emissive_strength` | Glass and emissive can go through the gate as they are. |
| Recess | CV2-09 (09a1–09b2, behind `RECESS_ENABLED`, off): hosts are surface-anchored objects; a ceiling host is out of scope (CV2-04 §6, 04g) | Recessed spots, slot lights and ceiling looks depend on 04g. |
| Texture tier | CV2-15 Part A (1024 derivative first, 2048 on close-up) is on `feat/cv2-15-texture-tier`, **not on main** | We mention it only. Large surface waves benefit from it. Rebase when it merges. |

## 2. Tracks

The ClickUp ids are the existing catalog-v2 subtasks. Sizes: S ≤ 2 days, M ≤ 1 week, L ≤ 2–3 weeks, XL means split further.

### 16a — Taxonomy and fixture types (S–M) · z8tj1hpghk, z8tj1hu16n
- **Scope:**
  - New leaf `lineer-armatur` under `aydinlatma`. Its variants (05v axis `TYPE`/`SIZE`) are batten, linear suspended, linear recessed,
    linear slot and troffer 60×60 / 30×120.
  - `panel-armatur` keeps the LED panels (recessed, surface, suspended; square, rectangular, round).
  - The surface spot stays under `spot`; the recessed spot is the `spot` variant from 04g.
  - New leaves for the design looks, and a glass partition leaf (proposal in Q1/Q4).
- **Data:**
  - An idempotent tree migration in the pattern of `catalog_v2_tree` (`INSERT … ON CONFLICT (slug) DO NOTHING`).
  - Overlay files, because the pinned `category-roles.json` and `seed-import-defaults.json` (05f pins) are never edited:
    `category-roles-cv216.json` and `seed-import-defaults-cv216.json` hold the roles, the attested ceiling origin for `renoda-fixture`,
    placement rules and indicative price bands.
  - `ALTER TYPE "FixtureType" ADD VALUE 'PANEL'`, then `'LINEAR'`. These go in their own migration, because a new value cannot be used
    in the same transaction.
  - Defaults: `panel-armatur` PANEL and `lineer-armatur` LINEAR.
  - A guarded data migration (CV2-14a pattern) retypes the existing `panel-armatur` rows (NONE → PANEL), with an inverse comment.
- **Engine:**
  - `lighting.ts` `FixtureType`, `FIXTURE_PROFILES`, glow and `CEILING_PROXY_TYPES` gain PANEL and LINEAR.
  - PANEL emits as an emissive face plus one downward light (desktop: optional `RectAreaLight`; touch: a spot or point approximation).
  - LINEAR emits as an emissive line plus 1–2 lights spread along its length.
  - Both count against `INTERIOR_SLOTS`.
  - Mount rules pin both at ceiling height like SPOT and LED_STRIP.
- **Gates:** migration chain on a scratch DB; `pnpm seed` run twice gives no change; CV2-14 lighting tests extended; API e2e of
  `fixtureType` in the DTO, OpenAPI and api-client.
- **Acceptance:**
  - A seeded `panel-armatur` product lights the room and shows the bulb toggle.
  - `lineer-armatur` is visible in the tree, the rail filters (CV2-11) and the admin pages.
  - Old designs render unchanged.
- **Risks:** the enum change touches every `FixtureType` switch (exhaustiveness checks in web, mobile and the API). Mobile cost of
  area lights. Mitigation: no `RectAreaLight` on touch.

### 16b — Surface importer path and material waves (L) · z8tj1hu16q, z8tj1hpghm
- **Scope:**
  - Bulk SURFACE products sold by Renoda Stüdyo from ambientCG and Poly Haven, covering all relevant groups (Appendix D counts).
  - Paint as a HEX palette (`LITRE`, `paint_hex`, no maps per the CV2-03r paint shape; the renderer applies one shared CC0
    `PaintedPlaster` normal and roughness map, a renderer constant, not a product field).
  - Wallpaper: the few sourced patterns plus a Blender/procedural pattern generator (CC0) for colourways.
- **Pipeline (ai-server, owner's SSH pane):**
  1. Fetch: ambientCG through its API at low volume. Poly Haven: manual or throttled download, because its ToS forbids scraping
     without permission (Q12). Allow-list by asset id, never by keyword.
  2. Normalise: pick 2K maps; convert to WebP colour/normal/roughness (AO and metal folded in where present); make a 1024 mobile set.
  3. Compute `repeat_width/height` from the source's real-world size. A sanity screen rejects values outside 0.05–5 m (the
     `surface_spec_ranges` CHECK).
  4. Render a thumbnail plus 2 product images (flat swatch and a lit room-corner sphere/plane render, made by us, so CC0/our own).
  5. Build a manifest record: new `kind: surface` record type in `catalog-manifest`, with gate rules for map dimensions, power-of-two,
     bytes, tileability check (edge-difference metric), licence and inputs.
  6. Plan, upload and apply through the 05f machinery with a new batch kind or record branch that writes `products` (SURFACE) +
     `product_surface_specs` + images in **one transaction** (CV2-03r §4.5 deferred trigger).
- **Data:**
  - `SourceSchema` gains `ambientcg`, `polyhaven`, `nvidia-simready`, `renoda-blender` (or `renoda-fixture` is kept for Blender; decided in the spec).
  - Texture provenance (16h).
  - Families (05v) are OBJECT-only (03r D5), so colourways of one material are separate products, or `product_variants` on SURFACE
    (D5 allows them). Recommendation: variants for colourways of the same pattern, products for distinct materials.
- **Gates:**
  - Gate unit tests for the surface record.
  - The strict-profile report sha of 05f stays unchanged (new profile only).
  - Idempotent re-run (NOOP), rollback test, e2e import into `keyif_catalog_e2e`.
  - Owner sample sheet (05f §5 pattern) on the phone before upload.
- **Acceptance:**
  - Each group (parquet, tile, stone/marble/terrazzo, plaster/concrete, wallpaper, carpet, ceiling, paint) shows up in the editor's
    Catalog tab with correct tile scale.
  - Cost lines are right (m² or litre).
  - The credits page lists the CC0 sources (optional credit).
- **Risks:**
  - Card flood: ~700 surface products. Answer: variants plus the filters (CV2-11), owner Q10.
  - Wrong real-world scale on some assets. Answer: the repeat screen plus the owner sheet.
  - ambientCG `*Substance` entries are `.sbsar`, so they are skipped.
  - Texture memory on mobile. Answer: 1024 set, and CV2-15 when merged.

### 16c — Lighting generators and NVIDIA panels (M–L) · z8tj1hu16n, z8tj1hrf0t, z8tj1hpgxy
- **Scope:**
  - A Blender parametric generator `gen_light.py` on the ai-server, extending A's `gen_fixture.py` style (CC0, params hash-pinned).
    It covers recessed downlight (round/square, fixed/tilt), surface spot, track rail 1/2/3 m with heads, LED panel
    (595×595, 295×1195, 295×595, round Ø120–600; recessed/surface/suspended), troffer, batten, plafonyer, and LED profile kits
    (17×8, 20×10, 57×17 shadow-gap, 94×37 plaster-in) as stretch kits.
  - Every model carries a named `Glow` mesh (CV2-14 contract) and is under 2k triangles where possible.
  - Sourced items: NVIDIA `lamp_ceiling_50cm_square_a01/a02`, `lamp_ceiling_1m_rectangle_a01/a02`,
    `lighting_overheadLed_lightPanel_a01` (suspended panels, 24–43k triangles; we strip the rods for surface versions);
    `grid_ceiling_a01` as the troffer host; Poly Haven `mounted_fluorescent_lights` (batten), `modern_ceiling_lamp_01` and the
    pendants/chandeliers (Appendix B).
  - Where both sources exist (panel, batten, pendant), 16g decides.
- **NVIDIA conversion:**
  - USD → glTF with `usd-core` (Apache-2.0) or Blender on the server. Drop every `.mdl` and every OmniPBR reference; map the
    alb/nor/orm PNGs to glTF PBR.
  - Decimate to ≤50k (target ≤20k).
  - Record `package_hash`, dataset commit SHA and the "converted and simplified by Renoda" change text.
  - Never ship the codepawl repack; use it only for triage.
- **Gate:**
  - The ceiling origin for `renoda-fixture`/`nvidia-simready` is attested (the `null` today blocks `spot`, `ray-spot`, `panel-armatur`, `led-serit`).
  - The `Glow` mesh is required for SPOT/PANEL/LINEAR/LED_STRIP.
  - Emissive strength stays within bounds.
- **Acceptance:**
  - Every lighting leaf has ≥2 sellable products that emit light on/off as defined in CV2-14.
  - Recessed downlights appear only after 04g (until then they are hidden through `recessEligible`).
- **Dependencies:** 16a (types, leaves), 16h (CC BY register before any NVIDIA product), 16g (pick), the stretch kit (16e0) for
  LED profiles, and 04g for recessed items.
- **Risks:**
  - NVIDIA panels are 24–43k triangles for a trivial shape. Parametric will probably win 16g; that is acceptable.
  - The light-slot budget (6) in rooms with many spots.

### 16d — Openings (L, split) · z8tj1hpghn, z8tj1hpgxy, z8tj1hrf0t
- **16d0 CV2-04r rebase spec (S–M, first):**
  - Reconcile CV2-04 rev 2 with main's task 50-A: `product_opening_specs` (extend it, never a second table, the same rule as 03r D9),
    `OpeningFinish.productId`, `OpeningProductPicker`, 5 cm tolerance, room-PATCH resize (already the owner's Q-A answer).
  - Keep from CV2-04: door types (HINGED/DOUBLE/SLIDING/BALCONY → map onto `OpeningOperation` plus new columns for clear sizes,
    `slide_depth`, `sill_height`, z extents), curtain/rail binding (`PlacedItem.openingId`), `reconcileOpeningBindings`, the
    stale-client 409 + `features` marker, `scanMatch` pricing, legacy retirement T0–T3.
  - Drop or replace: the separate profile table and the 8 % stretch (decide: keep the 5 cm or adopt 8 %/0.12 m; Q13).
- **16d1 doors and windows:**
  - Lift `role_unsupported` only for opening-profile records of the allowed generator sources.
  - Opening gate block (clear vs outer size, origin `opening-bottom-centre`, z extents, swing/mirror test).
  - Import the 5 doors and 3 windows we already have, then wave 1a of CV2-04 §5.2: hinged 0.8/0.9/1.0 × 2.1, double, sliding,
    2 balcony doors, and windows in widths 0.6–1.8 × heights 1.2/1.4 in 2 styles.
  - They appear at once in the existing 50-A picker.
- **16d2 glass:**
  - An editor glass material preset (clear, frosted, fluted, tinted, mirror) in `MeshPhysicalMaterial` with transmission/IOR on
    desktop and an alpha fallback on touch. Shared with real mirror/glass task `z8tj1h9n52` (Dilara): coordinate, don't duplicate.
  - Glass doors (`style=full_glass`) and glass partition products. The model is still to be decided: a recommended phase 1 is a
    floor-and-ceiling-standing **stretchable** item (stretch kit: frame profile + pane) under the new leaf; phase 2 is an
    interior-wall finish (Q4).
- **16d3 curtains, rails and blinds:**
  - Curtains are parametric Blender pleats (6 types × 3 widths) with ambientCG/Poly Haven fabric. Rails/rods.
  - Blinds are parametric: roller, zebra, venetian with instanced slats, roman.
  - NVIDIA `blinds_window_*` (10 items, 152k–609k triangles) are decimated to ≤50k and compared in 16g against the parametric
    venetian blind.
  - Binding to windows per CV2-04 §3 (`PlacedItem.openingId`, width = window + 2 × overhang clamped to the free span); stretch per 16e0.
- **16d4 retirement (CV2-04 04f):** hide, map and remove the legacy `mera-form` doors and windows once the replacements are ACTIVE (Q7 of CV2-04).
- **Acceptance:**
  - Every room opening can take a sold door or window product of its type.
  - Curtains and blinds bind to windows and follow resizes.
  - Cost and quota rules are as in CV2-04 §4.
- **Risks:**
  - Overlap with Dilara's 50-A code. Answer: 16d0 comes first, and she is informed before merge (as 03r D6).
  - Old-client stripping of new scene keys (CV2-04 §2.3).

### 16e — Design looks (XL → 16e0–16e5) · z8tj1hu16u, z8tj1hpgxy, z8tj1hpght, z8tj1hrf0t
**Data model (recommendation, decided by the 16e1 spec and its architect review):**
- A design look is an **OBJECT product** with a new 1:1 `product_look_specs` row. It uses the same OBJECT-only trigger pattern as
  `product_opening_specs`, so no third `ProductKind` with new kind triggers is added.
- Spec columns:
  - `look_type` (one per L1–L12/N1–P5)
  - `host` (`WALL`, `WALL_BASE`, `CEILING`, `CEILING_PERIMETER`, `CEILING_AREA`, `OPENING`, `ITEM_UNDERSIDE`)
  - `price_unit` (`PIECE`, `METRE`, `M2`)
  - parametric ranges (`length/width/height/depth` min/max/step)
  - `build_out_depth` (furring in front of the wall)
  - `recess_depth` (for ceiling cuts)
  - emission (`fixture_type`, lumen per metre, colour temperature)
  - `kit_asset` (stretch kit or GLB parts)
  - default material refs (SURFACE product ids or library keys)
- Photos are our own renders.

**Scene:**
- A new optional `SceneDocument.looks[]`: `{id, productId, variantId, assetVersion, host:{kind, wallIndex?, span?, ceilingAreaId?, openingId?, itemId?}, params, materials?}`.
- `PlacedItem` is not used, because its scale is fixed at 1 (FR-VND-07) and looks are dimensioned by host spans.
- New keys follow the CV2-04 §2.3 rule: a `features: ['designLooks']` marker plus `409 CLIENT_OUTDATED` on stripping. The API deploys
  before the web.
- Cost: `CostLine kind: 'LOOK'` = quantity (metres, m² or pieces from params) × unit price. Quota counts each look as one placement.

**Geometry and placement:**
- **Wall-embedded (N1–N5, P1–P5):** phase 1 is **build-out mounted**. The look generates a furring box in front of the wall
  (100–400 mm) and its niche, shelf or TV recess is cut **in the build-out**, so the room's wall (default 0.1 m thick) is never
  booleaned and no room edit is needed. It is placed by choosing a wall and a span (wall pick mode from task 50-B), then dragging
  the ends. Collision volume = build-out box. Baseboard is cut along the span (CV2-10 cut logic). A true in-wall cut (stud wall)
  is phase 2 and would use the opening-hole path with a depth smaller than the wall thickness.
- **Ceiling (L1 cove, L3 slot, L5 washer, L10 backlit, L4 via 04g):** these host on the room ceiling or `ceilingAreas`.
  - The cove creates a perimeter drop (lip and setback) along selected walls, plus an emissive strip and a fake gradient plane.
  - The slot and the washer use the CV2-09/04g ceiling recess descriptors (shader discard of a rectangle), behind `RECESS_ENABLED`
    until 04g ships.
- **Linear lights (L2, L6, L7, L9, L11, L12):** stretch-kit fixtures bound to a host edge: wall/ceiling junction, wall base (with
  CV2-10 skirting), item underside (wall cabinet, from CV2-07 mount), opening or item halo (mirror, headboard).
- **Lighting policy:**
  - Emissive geometry always.
  - Real lights only inside the `INTERIOR_SLOTS` budget, by priority.
  - Cove, backlit and long strips use emissive surfaces plus a baked/fake gradient on touch.
  - Desktop may add `RectAreaLight` (Q9).

**Parts:**
- 16e0 is the stretch kit (end caps + middle slice, named nodes `CapStart`/`Middle`/`CapEnd`, runtime repeat or scale of the
  middle; z8tj1hpgxy), shared with 16c profiles, 16d curtains/blinds, radiators and worktops.
- 16e1 is the spec, data, API and scene schema.
- 16e2 is the engine: generators, validation, cost, server parity.
- 16e3 is the editor: picker, host pick, span handles.
- 16e4 is wave 1 of looks (P1 slat + LED, N1 niche, L2 profile, L1 cove, P2 wainscoting).
- 16e5 is wave 2 of looks (the rest, plus L4/L3/L5 after 04g).

**Acceptance:**
- Each of the 22 looks is placeable and sold, has a correct price per its unit, renders lit on desktop and touch, survives save
  and reload and an old-client save (409).

**Risks:**
- This is the largest editor change of the programme.
- Generator geometry runs at runtime (scene-engine) vs pre-baked in Blender. Recommendation: kit parts are baked in Blender as
  GLBs; spans, build-outs and drops are generated at runtime from params.
- Mobile performance with many emissive strips.

### 16f — Editor: hide built-ins, product search, glass preset (M) · z8tj1hu16t
- **Hide rule (pure function, unit-tested):**
  - Each library preset gets a `group` (`paint`, `wood`, `tile`, `stone`, `wallpaper`, `brick`, `carpet`, `concrete`, `ceiling-acoustic`, …)
    and a target.
  - When at least `N` (default 1) ACTIVE, viewable SURFACE products of that group and target exist, those presets are hidden from
    the Library tab. The editor reads a cached facet count from the API, one call (CV2-11 facets).
  - The preset currently applied to the open design stays visible and selected. Keys keep resolving (`materialByKey` fallback).
  - The Catalog tab becomes the default when it has products.
- **Openings:** the procedural door and window styles stay as the default look of a new opening. Their style chips are hidden
  once door or window products of that type exist, except for the applied one (Q7).
- **Search:** `SurfacePicker` already searches. Add group chips (from the presets' groups), sorting, and the same search on the
  floor/ceiling sections. Add an opening product search in `OpeningProductPicker`.
- **Glass preset:** 16d2.
- **Acceptance:**
  - Playwright desktop + mobile: with a surface product of a group seeded, its presets are hidden.
  - An old design with a hidden preset still shows and keeps it.
  - Search finds a product by name or code.
- **Risks:** facet count staleness (cache TTL), and a vendor take-down bringing presets back (intended).

### 16g — Compare-and-pick harness (M) · cross-cutting (z8tj1hu16n, z8tj1hpghn, z8tj1hpgxy)
- **Normalise both candidates:**
  - Same bounding box: the nominal product dimensions, scaled uniformly, with a non-uniform deviation of ≤2 % reported.
  - Same triangle cap: `min(50k, type budget)`, decimated with the same tool.
  - Same texture budget: 2048 primary / 1024 mobile, same WebP quality.
  - Same material model (glTF PBR, `Glow` naming).
  - Both pass the full gate first. A gate failure loses.
- **Render:**
  - The app's own renderer: headless Chromium/Playwright, the web viewer page, the same HDR/lighting presets (day, night with the
    fixture on), 4 views + 1 close-up, 1000 px.
  - A Blender Eevee turntable as a secondary reference.
  - Both candidates use identical camera framing from the shared bounding box.
- **Objective metrics:**
  - Triangle count, GLB bytes, draw calls/materials.
  - Texel density (px/m), texture memory.
  - Decimation error (Hausdorff/bbox-diagonal vs the undecimated source).
  - Normal and degenerate faces, UV stretch.
  - Dimension error vs nominal.
  - Mobile derivative bounds error.
  - Glow present and lit-pixel share at night.
  - Load time and GPU memory in the viewer.
- **Owner review:**
  - A private review page (artifact or the phone contact sheet of 05f §5) with randomised left/right pairs and no source label.
  - Choices: A / B / tie, plus defect tags.
- **Decision rule (pinned before running):**
  - A hard-metric failure decides.
  - Otherwise the owner's choice wins.
  - On a tie: prefer CC0 over CC BY (no credit duty), then fewer bytes.
  - The loser is recorded in the register, not published.
- **Outputs:** `compare-<type>.json` (metrics, renders' sha256, decision, reviewer, date), committed under `docs/tasks/catalog/cv2-16g/`.
- **Acceptance:** the harness runs end to end on 3 pairs (NVIDIA panel vs Blender panel, Poly Haven batten vs Blender batten,
  NVIDIA blind vs parametric venetian), and the decisions are recorded.

### 16h — Licence register and credits (M) · cross-cutting
- **Source allow-list:** a pinned `sources-cv216.json` lists dataset ids (`nvidia/simready-assets@<commit>`, ambientCG and Poly Haven
  asset ids), licence id, terms URL and attribution template. The gate refuses any record whose source is not on it. Forbidden
  sources (section 0.8) are not keyword-filtered; they are simply never on the list.
- **Provenance:**
  - The existing `catalog_source_*` tables are reused for OBJECT records.
  - New `catalog_source_textures` (product id or generator inputs, map slot, sha256, source id, licence, author, URL, changes) for
    SURFACE products and for texture `inputs[]` of generated models.
  - NVIDIA records keep `package_hash` + commit SHA. The `changes` text says "converted to glTF, MDL removed, simplified to N
    triangles, textures resized".
- **Credits:**
  - `/credits` groups by licence (05g already does this for OBJECT).
  - The product page shows one short line, e.g. "3D model: NVIDIA SimReady, CC BY 4.0, modified".
  - CC0 credits are optional but shown ("Poly Haven", "ambientCG").
  - A test checks that every public CC BY product has a credit line, and that served GLBs are not encrypted or obfuscated
    (signed URLs are fine).
- **Vendor path:** vendor terms gain a clause that the vendor warrants its rights to uploaded 3D files and textures. This is the
  only route for manufacturer files (Appendix A).
- **Acceptance:** the credits page lists every CC BY product with creator, licence link and "modified". The register export
  matches the DB.

### 16i — Live waves (M per wave) · z8tj1hpghp
- **Per wave:** reuse `CV2-05h`.
  - Read-only facts.
  - Manual backup and restore rehearsal.
  - `migrate deploy` rehearsal.
  - Deploy (G-D1, owner go).
  - `verify` and `plan`.
  - R2 upload (G-R1, owner go; If-None-Match, resume = rerun).
  - Apply (G-A1).
  - Smoke and owner sample.
  - Kill switch: `INACTIVE` by batch.
- **New:** a SURFACE apply branch (16b), the opening-spec and look-spec rows written in the same transaction, and the batch kind
  stays `SEED` where possible (CV2-04 §7.4).
- **Waves:**
  - W1 surfaces.
  - W2 lighting.
  - W3 doors and windows.
  - W4 curtains, blinds, glass.
  - W5 looks wave 1.
  - W6 the rest.
  - Each wave is its own PR to `main`.
- **Before W1:** verify the live state of the 05f bulk (did G-A1 run? which selection revision?). Openings must not collide with
  05f's selection base (CV2-04 §7.5).
- **Acceptance:** every wave has a validation doc with live counts, a public smoke, the credits check and a rollback note.

## 3. Delivery sequence (fastest visible, sellable products first)

| # | Slice | Depends on | Visible result |
|---|---|---|---|
| 1 | 16h-min (allow-list, `SourceSchema` sources, texture provenance table) + 16b importer + **W1a**: ambientCG/Poly Haven parquet, tile, stone, plaster/concrete, office ceiling, and the paint palette | — | Hundreds of sellable floor, wall and ceiling finishes in the existing Catalog tab |
| 2 | 16f hide-and-search (surfaces) | 1 live | Built-in parquet, tile and paint replaced by sold products |
| 3 | 16a taxonomy + PANEL/LINEAR | — (parallel with 1) | LED panel lights up; `lineer-armatur` leaf |
| 4 | 16c wave 1: surface spot, track, panels (surface/suspended), batten, troffer, plafonyer (Blender) | 3, 16h | Every ceiling-lighting leaf filled except recessed |
| 5 | 16d0 rebase spec → 16d1 doors and windows (existing 8 + wave 1a) | 16d0 | Doors and windows in the existing 50-A picker |
| 6 | 16g harness + NVIDIA panels / Poly Haven batten / NVIDIA blinds comparisons | 4 | Recorded picks; better models swapped in |
| 7 | 16e0 stretch kit → LED profiles (16c), curtains and blinds (16d3), radiators | 16e0 | Stretchable strips, curtains, blinds |
| 8 | 16b W1b: wallpaper patterns, carpet, fabric (Q5) + 16d2 glass preset and partitions | 1 | Wallpaper and glass |
| 9 | 16e1–16e4 looks wave 1 (slat + LED, niche, profile, cove, wainscoting) | 7, 16a | First sellable design looks |
| 10 | 04g recessed ceiling spot → recessed downlights, slot, washer, looks wave 2 (16e5) | CV2-09 live, 04g | Recessed lighting and the rest of the looks |
| 11 | 16d4 legacy retirement; skirting presets CV2-10 (+ L9) | 5, 10 | Old placeholders gone |

## 4. Target counts (estimates; final numbers come from each wave's dry run)

| Group | Source mix | Products (est.) |
|---|---|---|
| Parquet / wood floor / planks | ambientCG WoodFloor 74, Planks ~40 relevant, Wood ~20 (veneer/ceiling); Poly Haven ~25 | ~160 |
| Tile (wall/floor) | ambientCG Tiles 164; Poly Haven ~60 relevant | ~220 |
| Stone: marble, terrazzo, travertine, granite, onyx | ambientCG 26+21+14+14+15; Poly Haven marble 17, terrazzo/granite tiles | ~105 |
| Plaster, concrete, microcement | ambientCG PaintedPlaster 18, Plaster 7, Paint 6, Concrete ~25 relevant; Poly Haven plaster 33, indoor wall ~20 | ~105 |
| Wallpaper | ambientCG 7, Poly Haven 1, Blender pattern generator ~30 colourways | ~40 |
| Carpet (`hali-kaplama`) / fabric wall | ambientCG Carpet 16, Poly Haven 1; Fabric 90 + 43 mainly as generator inputs (Q5) | ~20 (+ fabric library) |
| Office / acoustic ceiling | ambientCG OfficeCeiling 6 + Blender | ~8 |
| Paint (HEX palette) | Generic palette on CC0 PaintedPlaster map | ~60 |
| Ceiling and linear lighting | Blender ~70 (downlight 16, surface spot 8, track 12, panel 15, troffer 4, batten/linear 8, plafonyer 9); NVIDIA 5 panels; Poly Haven ~10 pendants and the batten | ~85 |
| LED strips / profiles (stretch) | Blender kits | ~8 |
| Doors (all types incl. balcony, glass) | Blender 5 existing + wave 1a/1b | ~28 |
| Windows | Blender 3 existing + size set | ~22 |
| Glass partitions | Blender stretch kit | ~9 |
| Curtains + rails | Blender pleats × CC0 fabrics; rails | ~22 |
| Blinds | Blender parametric (roller, zebra, venetian, roman); NVIDIA 10 decimated (16g decides) | ~14 |
| Design looks: lighting L1–L12 (L4 = recessed spot) | Parametric, 2–4 variants each | ~30 |
| Design looks: wall N1–N5, P1–P5 | Parametric, 2–4 variants each | ~30 |
| **Total** | | **~970** |

## 5. Open questions for the owner

1. **Design-look tree.** Proposed: a new root `tasarim-uygulamalari` with the leaves `gizli-aydinlatma` (L1, L10),
   `lineer-profil` (L2, L3, L5, L6, L9, L11), `ozel-aydinlatma` (L7, L8, L12), `nis-ve-raf` (N1, N2, P4),
   `tv-ve-dolap-duvari` (N3, N4, N5) and `duvar-paneli` (P1, P2, P3, P5). L4 stays under `spot`. Approve or change?
2. **Price unit and price for looks:** per metre, m² or piece. The indicative Renoda Stüdyo prices come from deterministic bands
   in the seed-defaults overlay. Is that OK?
3. **Wall-embedded looks in phase 1 are "build-out" (a furring layer in front of the wall), not a cut into the room's wall.** Is that OK?
4. **Glass partition:** phase 1 as a floor-to-ceiling stretchable item (own leaf, e.g. `cam-bolme` under `yapi-elemanlari`), or as a
   finish of an interior wall (task 53)?
5. **Fabric (133 textures):** sell them as a wall textile surface, or only as inputs for curtains, headboards and upholstery?
6. **Skirting:** CV2-10 keeps it a scene property. Decision 1 says every product is sellable. Should skirting become a per-metre
   product (Renoda Stüdyo), or stay free?
7. **Built-in door/window styles:** hide them when products exist (they stay as the default look of a new opening), or keep them?
8. **Leaves for concrete/microcement and for wall planks/lambri:** `tas` and `parke`, or new leaves?
9. **Light budget:** touch keeps ≤6 real lights plus emissive and fake gradients. Is `RectAreaLight` allowed on desktop only?
10. **Volume:** publish all ~700 surfaces, or cap per group and use variants for colourways?
11. **Troffer** as a variant of `lineer-armatur` (decision 5, literal reading), even though it is a 60×60 panel-like fixture. Confirm.
12. **Poly Haven ToS forbids scraping without permission.** Should we download by hand or throttled (~870 textures, ~50 models), or
    ask Poly Haven for permission first?
13. **Openings fit:** keep main's ±5 cm (50-A), or adopt CV2-04's 8 %/0.12 m stretch?
14. **Vendor-terms clause** (rights warranty for uploaded 3D files and textures): legal text from whom, and when?

## 6. Programme risks

- **Scope:** ~970 products and 22 look types. Mitigation: waves and reviewable parts. Each wave is useful on its own.
- **Parallel code ownership** (Dilara's surfaces and openings, the mirror/glass task `z8tj1h9n52`). Mitigation: rebase specs first
  (16d0), and talk to her before the merge.
- **Licence:** a CC BY product without its credit breaks the licence. Mitigation: the 16h gate and test block publication without it.
- **Mobile performance:** texture memory, emissive strips, area lights. Mitigation: 1024 derivatives, slot budget, CV2-15.
- **Live data:** every wave writes live. Mitigation: the 05h runbook, a backup per wave, a kill switch by batch, the owner's go at
  G-D1, G-R1 and G-A1.

---

## Appendix A — Licence verdicts (from the 2026-11-02 research, quoted)

| Source | Verdict | Clause (quoted) | Notes |
|---|---|---|---|
| NVIDIA `nvidia/simready-assets` (HF) | OK, CC BY 4.0 | Repo tag `license:cc-by-4.0`; each package `.metadata/LICENSE.txt` = "Attribution 4.0 International", `"license": "CC-BY-4.0"` in `com.nvidia.simready.packaging.json` | 2,677 assets; USD + PNG PBR (alb/nor/orm) + OmniPBR `.mdl`; no GLB. Strip the MDL and convert. |
| CC BY 4.0 duties | Must follow | §3(a)(1): "retain … identification of the creator(s) … a copyright notice … a notice that refers to this Public License … indicate if You modified the Licensed Material … include … the URI or hyperlink to, this Public License." §2(a)(5)(B): "You may not … apply any Effective Technological Measures to, the Licensed Material if doing so restricts exercise of the Licensed Rights by any recipient." | In-app credit + "modified" + licence link. No DRM. Decimation counts as a modification. |
| `codepawl/simready-glb` | Licence OK, third-party repack | "Models by NVIDIA SimReady, licensed CC BY 4.0 … credit NVIDIA as the original author." | Triage only. Ship conversions from NVIDIA's original. |
| `imagine-io/PhysicalAI-Simready-Kitchen-Assets` | CC BY tag, provenance unclear | No per-file provenance; texture names look like commercial collections | Medium risk. Not used. |
| imagineio Homes / Kitchens-v1, `Yootta/World-SimReady-Home` | FORBIDDEN | `cc-by-nc-4.0`, `cc-by-nc-sa-4.0` | NC |
| Old Omniverse/Isaac packs | FORBIDDEN | NVIDIA-only / no-redistribution terms | Owner decision |
| Poly Haven | OK, CC0 | "Our assets are all licensed as CC0 … You can use our assets for any purpose … You can redistribute them … You do not need to give credit". ToS §3.2 forbids "Web scraping or data mining without express permission"; live-API use needs a "Powered by Poly Haven" credit | 521 models (29 lighting), 869 textures. Download once and self-host. |
| ambientCG | OK, CC0 | "All ambientCG assets are provided under the Creative Commons CC0 1.0 Universal License … copy, modify, distribute and perform the assets, even for commercial purposes" | ~2,928 assets. |
| Kenney | OK, CC0 | "Creative Commons CC0" | Stylised low-poly. Not our style. |
| Sketchfab | Skipped for now (owner) | CC BY needs credit; uploader rights uncertain | — |
| BlenderKit | FORBIDDEN | RF allows use only "if the models can't be extracted by the users in an easy way"; no "re-sale of the asset in the same form" | Web GLBs are extractable. |
| ShareTextures | FORBIDDEN | "No asset redistribution on other websites, in plugins, or as part of collections without our written permission"; "No automated downloads, hotlinking" | — |
| Manufacturer BIM (BIMobject, Legrand, REHAU, Kreon …) | FORBIDDEN as a library | BIMobject: "solely for your own personal use (and not for any commercial purposes …)"; Legrand: "no license is granted under these terms" | Only via vendor upload with a rights warranty. |
| Architecture/design sites | Reference only | Copyrighted | Never textures, thumbnails or image-to-3D input. |

Credit template (CC BY): `"<asset>" by NVIDIA (SimReady Assets), CC BY 4.0, https://creativecommons.org/licenses/by/4.0/ — converted to glTF and simplified by Renoda.`

## Appendix B — Usable sourced 3D items

- **NVIDIA (CC BY):**
  - `lamp_ceiling_50cm_square_a01/_a02`: suspended 50×50 panel, 24k/40k triangles
  - `lamp_ceiling_1m_rectangle_a01/_a02`: 27k/43k
  - `lighting_overheadLed_lightPanel_a01`: wire-suspended panel, 29k
  - `lamp_ceiling_corner_a01`: 67k, decimate
  - `grid_ceiling_a01`: T-bar grid, 4.7k
  - `structure_ceiling_a01`: 12.6k
  - `lamp_table_bedside_a01`: 49k
  - `light_head_bed_a01`: 19k
  - `blinds_window_{2m,4m}_{open,closed}_a0x`: 10 items, 152k–609k
  - Too heavy and reference only: hex-grid, rectangular frame, main light (189k–231k).
  - The set has no downlights, track lights, troffers, battens, flush mounts or LED profiles.
- **Poly Haven (CC0):**
  - `modern_ceiling_lamp_01` (5.6k), `mounted_fluorescent_lights` (batten, 17.8k), `hanging_industrial_lamp` (9.5k),
    `caged_hanging_light`, `industrial_wall_lamp`, `industrial_wall_sconce` (9.8k), `Chandelier_01/02/03`, `chinese_chandelier`,
    `lantern_chandelier_01`, `pull_chain_light_socket`, `lightbulb_led`
  - `rollershutter_door`, `rollershutter_window_01..03`, `chinese_screen_panels` (decor)
- **Repo (CC0, A's `gen_fixture.py`):** doors `door-{flat-oak,flat-anthracite,glazed-white,panel2-white,panel6-white}-900x2100` and windows
  `window-pvc-{single-600x1300,double-1200x1300,balcony-900x2200}`, excluded today with `opening_cv2_04`.

## Appendix C — Design-look taxonomy (reference dimensions; all buildable parametrically, CC0 materials)

| # | EN / TR | Typical dimensions | Host | Light / notes |
|---|---|---|---|---|
| L1 | Cove / gizli aydınlatma | lip 50–100, setback 40–75, gap 150–250 mm; 1,000–3,000 lm/m | ceiling perimeter | up-light wash, no visible source |
| L2 | Shadow-gap profile / gömme lineer profil | groove 18–60; plaster-in 57×17 to 94×37 mm | ceiling, wall, junction | thin glowing line (stretch) |
| L3 | Linear slot / lineer slot | aperture 16–100 mm, runs 0.6–3 m+ | ceiling | downward line |
| L4 | Recessed spot / gömme spot | Ø 55–225, cut-out Ø 45–205 mm | ceiling | cone 15–60° (04g) |
| L5 | Wall washer / duvar yıkama | Ø 80–150 or linear, set back ~⅓ wall height | ceiling near a wall | even wall wash |
| L6 | Wall grazing / duvar sıyırma | linear ≤300 mm from the wall | ceiling or floor edge | texture emphasis |
| L7 | Step light / basamak | 70×70 to 250×70 mm, 300–450 above tread | stair wall, riser | low, glare-free |
| L8 | Niche light / niş | strip or Ø 30–50 spot inside the niche | inside N1/N2 | back-wall glow |
| L9 | Skirting LED / süpürgelik LED | profile 10–20 at a 60–120 mm skirting | wall base | floor-grazing line (CV2-10) |
| L10 | Backlit ceiling / ışıklı gergi tavan | any area; 100–150 mm plenum | ceiling area | uniform glowing surface |
| L11 | Under-cabinet / dolap altı LED | profile 17×8, cabinet length | item underside | worktop wash (stretch) |
| L12 | Mirror/headboard halo / ayna arkası, yatak başı | offset 20–40 mm | behind a panel or mirror | halo |
| N1 | Wall niche / duvar nişi | W 300–1,200, H 300–600 (bath) / 750–1,200, D 90–125 mm | wall (build-out) | tile-joint alignment in wet areas |
| N2 | Recessed shelves / gömme raf | W 400–1,200, D 120–300, pitch 250–350 mm | wall (build-out) | glass/wood shelves |
| N3 | TV/media wall / TV duvarı | TV + 50–100 per side, D 80–150; low cabinet H 300–500 | wall (furring 100–400) | slats + L12 |
| N4 | Wardrobe wall / gömme dolap duvarı | D 600, floor-to-ceiling, doors 400–600 mm | wall / alcove | flush fronts, shadow gap |
| N5 | Bookcase wall / gömme kitaplık | D 300–350, module 600–900 mm | wall / alcove | L11 |
| P1 | Slat panel + LED / çıtalı panel | slat 15–40 × 15–25, gap 10–20 mm | wall, ceiling | glow behind/above |
| P2 | Wainscoting, boiserie / lambri | H 900–1,200; mouldings 20–60 mm | wall | profile sweep |
| P3 | Fluted panel / oluklu panel | pitch 20–40 mm | wall, island front | L6 shows relief |
| P4 | Floating LED shelf / yüzer raf | L 600–1,800, D 200–250, T 40–60 mm | wall | under-glow |
| P5 | Headboard wall / yatak başı paneli | bed width + 300–600 per side, H 1,000–1,400 | wall | upholstered/slatted + L12 |

## Appendix D — Material sources and parametric seeds

- **ambientCG (CC0) counts, 2026-11-02:**
  - Wood: WoodFloor 74 (+9 Substance, skipped), Planks 59, Wood 102 ("parquet" search 68).
  - Tile and stone: Tiles 164 (+18 Substance), Terrazzo 21, Marble 26, Travertine 14, Granite 14, Onyx 15.
  - Soft: Wallpaper 6 (+1), Fabric 90 (+11), Leather 50, Carpet 16.
  - Plaster and paint: PaintedPlaster 18, Plaster 7, Paint 6, Concrete 61, PaintedWood 17.
  - OfficeCeiling 6. Glass 0 (use a glTF material).
- **Poly Haven textures (CC0, 869):**
  - Parquet 3 named (`herringbone_parquet`, `diagonal_parquet`, `rectangular_parquet`), 14 tagged, 27 wood+floor.
  - Tiles 115 tagged. Fabric 43, plaster 33, indoor wall 48, marble 17, wallpaper 1, carpet 1.
- **Gaps:** real wallpaper patterns and brand-accurate tiles/parquet come from vendors (vendor terms). Paint is a hex on a CC0
  plaster map. Glass is a parametric material (clear, frosted, fluted, tinted, mirror).
- **Lighting seeds (market sizes):**
  - Recessed downlight: Ø 85–225, cut-out 68–205, round/square, fixed/tilt, trim white/black/gold, 24–60°.
  - Surface spot: Ø 55–100 × H 80–200.
  - Track: rail 1/2/3 m, 1- or 3-phase, heads Ø 55–90 × L 120–200.
  - LED panel: 595×595, 295×1195, 295×595, round Ø 120–600; edge-lit 10–12 mm or back-lit 30–40 mm.
  - Troffer: 595×595×50–80 in a T-bar grid.
  - Batten/linear: 600/1200/1500 × 30–75.
  - Plafonyer: Ø 250–600 × H 60–120.
  - LED profile: 17×8, 20×10, 57×17 shadow-gap, 94×37 plaster-in.
- **Openings seeds:** CV2-04 §5.1 (door types, clear sizes, casing 70 mm, wall 100 mm, sliding track 80 mm, balcony 900–2400 × 2000–2400).
