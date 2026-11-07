# CV2-16a — Taxonomy: new leaves on live, placement rules, PANEL/LINEAR fixture types

Status: SPEC rev 3.1 (2026-11-02, implementation review nits folded in: §4 M2.4/inverse, §7 minimal merge, wall/floor facing, area-light shadows, §9.2 phases, §9.4 seed criterion; §12c). Rev 3 (2026-11-02). Rev 2 + architect re-review (4 changes + 1 nit, §12b). Rev 1 + architect review (APPROVE WITH CHANGES, 10 required + nits, all folded in, each re-checked
against the code) + owner answers of 2026-11-02 (§0). Docs only. Resolution table: §12.
Track 16a of `CV2-16-catalogue-completion-plan.md` (rev 2, 0b/0b2). ClickUp z8tj1hpghk, z8tj1hu16n.
Base `origin/main` dee0643a (597abde3 adds only CV2-15 Part A web code; no file named here changed). Size M.
Releases: **W0a** = M1 + M2 + all 16a code (16a-1 data/plumbing, 16a-2 engine); **W0b** = M3 (retype), only after the W0a API image is live.

## 0. Decisions in force
- Owner 0b/0b2: `tasarim-uygulamalari` root with 6 leaves; `lineer-armatur` (troffer emits PANEL); `cam-bolme` under `yapi-elemanlari`;
  fabric wall textile and leather under `duvar-kaplama`; laminate/vinyl/SPC in `zemin-kaplama`; exit rule N = 2 per ACTIVE leaf; ≤6 real
  lights on touch, spots beyond the slots merged, `RectAreaLight` desktop only.
- Owner 2026-11-02 (after rev 1): **new categories are not shown until they hold ≥2 ACTIVE products** (all 15, surface leaves and
  `lineer-armatur` included); `parke` keeps "Parke ve Laminat"; the `renoda-studyo` text is generic and set in the runbook (owner's
  store settings), not in a migration; leather under `duvar-kaplama` confirmed.
- Plan 16a: idempotent guarded tree migration; no change to existing rows on live except the intended retype; overlays instead of
  edits to pinned files; `ADD VALUE` in its own migration; separate guarded retype; fixture type per product; forward-only + inverse comments.

## 1. Verified facts (dee0643a)
| Fact | Where |
|---|---|
| Live tree: `aydinlatma` 9 leaves (sort 0–8), `yapi-elemanlari` (`kapi`, `pencere`, `kornis`, 0–2), `yuzey-malzemeleri` (`boya` 0, `parke` 1 "Parke ve Laminat", `fayans` 2, `duvar-kagidi` 3); 17 roots, max root sort 16 | `20261022101000_catalog_v2_tree`, `seed/catalog-v2-tree.json` (113 rows, pinned by `catalog-v2-tree.test.ts`) |
| `hali-kaplama` ("Halı Kaplama"/"Carpet Flooring", sort 4, FLOOR), `tas` ("Taş"/"Stone", sort 5, FLOOR+WALL) and the rules of `parke` FLOOR, `fayans` FLOOR+WALL, `boya` WALL+CEILING, `duvar-kagidi` WALL exist only in the dev seed | `apps/api/prisma/seed/surfaces.ts:128-203` |
| `20261024100000_catalog_placement_rules` writes 93 rules (88 object + 5 opening roles); material leaves get none | migration; `category-roles.json` (97 slugs) |
| `FixtureType` has 8 values; `placement_types` has one `fixture` row per value (`code` TEXT, `updated_at` NOT NULL) | `schema.prisma:528`, `20261003180000_…:61-85` |
| `panel-armatur` is an object role in the bulk table (ceiling; origin null for all three sources); **bulk and attach records take `fixtureType` from the pinned defaults** (NONE for `panel-armatur`) | `category-roles-bulk-r1.json`, `bulk-import.ts:753`, `family-attach.ts:365` |
| No 05b record is in `panel-armatur` (`seed-v2-metadata.json`); r4 bulk records carry no slug in the repo, so live 05f/attach rows there are possible; vendors may also have rows | read 2026-11-02 |
| Bulk re-plan is NOOP by `catalog_source_models.record_sha256` (manifest record), not by product columns; the bulk report does not compare `fixture_type` | `bulk-import.ts:1277-1310`, `bulk.ts:447` (insert only) |
| Pinned: `category-roles.json`, `canonical-leaves.json`, `seed-import-defaults.json` (`SEED_IMPORT_PINS`), `category-roles-bulk-r1.json` (`BULK_ROLES_SHA256`); `generate-seed-data.mjs` embeds them, the bulk table outside `SEED_DATA` | `seed-import.ts:82-106`, `scripts/generate-seed-data.mjs:16-28` |
| `CategoryRolesSchema` is strict: roles `object/opening/material/other`; origin keys exactly the 3 legacy sources | `schema.ts:43-74` |
| Public `GET /categories` builds the tree in memory, hides HIDDEN subtrees, already computes `productCount` per node (cards; rolled up); admin uses `/admin/categories`; the vendor form, web catalogue and mobile filters use the public tree | `categories.controller.ts:30-98`, `web/src/catalog/categories.api.ts:35`, `mobile/src/catalog/catalog.ts:38` |
| Surface publication requires the leaf ACTIVE (`surfaceCategoryEligibleSql`) | `catalog/surface-readiness.ts` |
| `renoda-studyo` exists on live with the pinned text "Renoda tarafından üretilen 3D modeller ve stüdyo görselleri."; 05b `rollback` deletes an importer vendor only while `vendorFingerprint` (whole profile + user row) is unchanged | `seed-import-defaults.json:640`, `apply.ts:223`, `rollback.ts:210-228` |
| Hard-coded fixture lists | `scene-engine/src/lighting.ts:4-101`, `mountRules.ts:29`, `catalog-manifest/src/seed-import.ts:110`, `web/src/admin/products.api.ts:22-23`, `web/src/vendor/products.api.ts:18`, `VendorProductEditPage.tsx:104-113`, i18n `vendorProducts.fixtures`, `admin.placement.fixtures`, api-client |
| `Lights.tsx` keeps, per slot, a point light and a spot light, parks the unused one, and picks by `fixtureType === 'SPOT'`; `ResolvedFixtureLight.angle` is the cone half-angle (three.js `SpotLight.angle`) | `apps/web/src/editor/three/Lights.tsx:167-250`, `lighting.ts:307-383` |
| `run-mount-widening-bulk.cjs` asserts every rule of a fresh DB equals `expectedLiveRules()` | `apps/api/test/run-mount-widening-bulk.cjs:627-657` |

## 2. Tree (frozen in `apps/api/prisma/seed/catalog-cv216-tree-v1.json`; the single source of slugs, parents, anchors and room types)
15 categories (1 root, 14 leaves) and 18 placement rules (14 new leaves + the 4 existing surface leaves).

| Slug | Parent | TR / EN | Sort | Room types | Role | Anchors (default first) | Default fixture | Unit, band TRY |
|---|---|---|---|---|---|---|---|---|
| `lineer-armatur` | aydinlatma | Lineer Armatür / Linear Lights | 9 | LIVING, KITCHEN, HALLWAY, STUDY, OFFICE, RETAIL | object | CEILING, WALL | LINEAR | PIECE 800–6000 |
| `cam-bolme` | yapi-elemanlari | Cam Bölme / Glass Partitions | 3 | LIVING, BATHROOM, STUDY, OFFICE, RETAIL | object | FLOOR | NONE | M2 3000–9000 |
| `tasarim-uygulamalari` | — (root) | Tasarım Uygulamaları / Design Features | 17 | — | — | — | — | — |
| `gizli-aydinlatma` | tasarim-uygulamalari | Gizli Aydınlatma / Cove & Hidden Lighting | 0 | LIVING, BEDROOM, KITCHEN, HALLWAY, OFFICE, RETAIL | object | CEILING, WALL | LED_STRIP | METRE 600–2500 |
| `led-profil` | tasarim-uygulamalari | LED Profil / LED Profiles | 1 | LIVING, KITCHEN, BEDROOM, BATHROOM, HALLWAY, OFFICE, RETAIL | object | CEILING, WALL | LINEAR | METRE 400–2000 |
| `duvar-nisi-ve-raf` | tasarim-uygulamalari | Duvar Nişi ve Raf / Wall Niches & Shelves | 2 | LIVING, BEDROOM, BATHROOM, HALLWAY | object | WALL | NONE | PIECE 2500–15000 |
| `tv-dolap-duvari` | tasarim-uygulamalari | TV ve Dolap Duvarı / Media & Storage Walls | 3 | LIVING, BEDROOM, STUDY | object | WALL | NONE | METRE 6000–25000 |
| `duvar-paneli-cita` | tasarim-uygulamalari | Duvar Paneli ve Çıta / Wall Panels & Slats | 4 | LIVING, BEDROOM, HALLWAY, OFFICE, RETAIL | object | WALL, CEILING | NONE | M2 1200–4500 |
| `baslik-duvari` | tasarim-uygulamalari | Başlık Duvarı / Headboard Walls | 5 | BEDROOM | object | WALL | NONE | PIECE 6000–30000 |
| `hali-kaplama` | yuzey-malzemeleri | Halı Kaplama / Carpet Flooring | 4 | LIVING, BEDROOM, KIDS, STUDY, OFFICE, RETAIL | material | FLOOR | NONE | M2 400–1800 |
| `tas` | yuzey-malzemeleri | Taş / Stone | 5 | LIVING, KITCHEN, BATHROOM, WC, HALLWAY, OUTDOOR, RETAIL | material | FLOOR, WALL | NONE | M2 1500–6000 |
| `beton-mikrocement` | yuzey-malzemeleri | Beton ve Mikrobeton / Concrete & Microcement | 6 | LIVING, KITCHEN, BATHROOM, WC, HALLWAY, OFFICE, RETAIL | material | FLOOR, WALL, CEILING | NONE | M2 1000–3500 |
| `duvar-kaplama` | yuzey-malzemeleri | Duvar Kaplama / Wall Cladding | 7 | LIVING, DINING, BEDROOM, HALLWAY, STUDY, OFFICE, RETAIL | material | WALL | NONE | M2 800–4000 |
| `tavan-kaplama` | yuzey-malzemeleri | Tavan Kaplama / Ceiling Finishes | 8 | LIVING, KITCHEN, BATHROOM, HALLWAY, OFFICE, RETAIL | material | CEILING | NONE | M2 500–2500 |
| `zemin-kaplama` | yuzey-malzemeleri | Laminat ve Vinil Zemin / Laminate & Vinyl Flooring | 9 | LIVING, DINING, KITCHEN, BEDROOM, KIDS, HALLWAY, STUDY, OFFICE, RETAIL | material | FLOOR | NONE | M2 400–1500 |

- Existing leaves get rules only: `parke` FLOOR; `fayans` FLOOR, WALL; `boya` WALL, CEILING; `duvar-kagidi` WALL (dev-seed values).
- Leaf contents for the imports: `duvar-kaplama` = brick, stone and wood cladding, lambri, acoustic panel, cork, fabric textile,
  leather; `tavan-kaplama` = office/acoustic and wood ceiling; `tas` = marble, terrazzo, travertine, granite, onyx; `lineer-armatur` =
  batten, linear suspended/recessed, slot, troffer. `parke` keeps "Parke ve Laminat" (owner).
- The generator derives M2's SQL, the overlay roles and the frozen-JSON test from this one file; a generator check refuses a row whose
  default anchor is not in its allowed anchors. Units and bands are importer defaults; PIECE/METRE take effect with 16e0. Price =
  `round50(min + (max−min)·h)`, `h` from `sha256(productKey)` (`seedProductDefaults`).

## 3. Visibility rule (owner: hidden until ≥2 ACTIVE products) — automatic, in the public tree
The rows are created **ACTIVE** (surface publication and the importers need an ACTIVE leaf; A12 HIDDEN would block them). The public
tree hides them while they are thin, at no extra query cost (the counts are already computed):
- `CategoriesController.tree()`: after the roll-up, a node whose slug is in `CV216_GATED_SLUGS` (the 15 slugs, exported by
  `@keyif/catalog-manifest/cv216-overlays`) is dropped when its `productCount` < `CV216_MIN_VISIBLE` = 2; a gated root with no visible
  child is dropped. Other categories are unchanged.
- **The threshold counts cards, as users see them**: `productCount` is standalone products plus distinct families
  (`categoryGroupCounts`, `product-families.query.ts:575`). One family of 30 colourways alone keeps a leaf hidden; a second card shows it.
- `GET /categories?sparse=1` returns the gated nodes too (it exposes only the names of empty categories; harmless, the slugs are public in
  this spec). Web consumers (verified, `web/src/catalog/categories.api.ts`):
  - `useCategoryTree({ sparse: true })` with query key `['categories', 'sparse']` (the default stays `categoryTreeKey = ['categories']`,
    so the two never share a cache entry): used by `VendorProductEditPage.tsx:240` (category picker) and `AdminAnalyticsPage.tsx:52`.
  - `useCategoryName()` always reads the sparse tree (key `['categories', 'sparse']`), so names resolve for products in gated leaves in
    `AdminProductsPage`, `AdminProductDetailPage`, `AdminPlacementPage`, `AdminProxyMeshesPage`, `AdminAnalyticsPage` and
    `VendorProductsPage`.
  - Nothing invalidates `categoryTreeKey` today (verified); the admin category mutations (`admin/content.api.ts`) now invalidate the
    `['categories']` prefix, which covers both keys.
  - All other users (search bar, discover, search, map pages, editor `CatalogSheet` rails) and mobile keep the default tree.
- A product in a gated leaf stays reachable by search and by its URL (as with HIDDEN, A12). No runbook step is needed per wave;
  the 16-0 audit lists gated leaves and their counts.
- Admins can still HIDDEN any category; HIDDEN wins.

## 4. Migrations (forward only; inverse in `--|` comment lines, run by an operator in one transaction; each file starts with
`SET LOCAL lock_timeout = '10s';`)
**M1 `20261102120000_catalog_cv216_fixture_enum`** (W0a): `ALTER TYPE "FixtureType" ADD VALUE IF NOT EXISTS 'PANEL';` and `'LINEAR'`.
Nothing in this file uses them. Inverse: none (values stay).

**M2 `20261102120100_catalog_cv216_tree`** (W0a), generated by `apps/api/prisma/scripts/genCatalogCv216Tree.ts` (header "Generated …
Do not edit."), one `DO $$` block:
1. Preflight, fail closed (`RAISE EXCEPTION 'catalog_cv216_tree: …'`): `aydinlatma`, `yapi-elemanlari`, `yuzey-malzemeleri` are roots;
   each new slug is absent or present with exactly the frozen parent; no new slug has children.
2. Insert root, then 14 leaves (`INSERT … SELECT … FROM categories p WHERE p.slug = <parent> ON CONFLICT (slug) DO NOTHING`; name,
   name_en, depth = parent + 1, sort, room types; status ACTIVE).
3. Dev-seed rows only: for `hali-kaplama`/`tas` that already existed, set the frozen room types only when `room_types = '{}'` AND name and
   name_en equal the dev-seed names; otherwise `RAISE NOTICE` and leave the row. No other UPDATE.
4. 18 rules `INSERT … (category_id, default_anchor, default_fixture 'NONE', allowed_anchors, updated_at CURRENT_TIMESTAMP) ON CONFLICT
   (category_id) DO NOTHING`; an existing rule that differs in anchors, default fixture, `carries_items`, `accepts_recessed` or
   `default_recess_depth` (the columns the inverse compares) is kept with `RAISE NOTICE`.
5. Postcondition: every frozen slug has its parent and a rule, else `RAISE EXCEPTION`; NOTICE with counts.
Inverse (rows without product/field/proxy-template/child reference): delete the 14 new rules (only of a leaf no product, field, proxy
template or child uses, so a kept leaf keeps its rule), the 4 surface-leaf rules while they still hold the M2 values (on live M2 created
them; this makes the inverse restore the pre-M2 state), the 14 leaves, then the root. Preferred live undo: none needed (thin leaves are
invisible, §3); HIDDEN otherwise.

**M3 `20261102120200_catalog_cv216_fixture_retype`** (**W0b**, after the W0a API image is live), generated by
`genCatalogCv216Retype.ts`, one `DO $$` block, idempotent:
1. `INSERT INTO placement_types (kind, code, label, compatible_anchors, updated_at) VALUES ('fixture','PANEL','Panel armatür',
   '{CEILING,WALL}', CURRENT_TIMESTAMP), ('fixture','LINEAR','Lineer armatür','{CEILING,WALL}', CURRENT_TIMESTAMP) ON CONFLICT (kind, code)
   DO NOTHING`.
2. `UPDATE products p SET fixture_type = 'PANEL', moderated_version = CASE WHEN p.moderated_version = p.content_version THEN
   p.content_version + 1 ELSE p.moderated_version END FROM categories c WHERE p.category_id = c.id AND c.slug = 'panel-armatur' AND
   p.kind = 'OBJECT' AND p.fixture_type = 'NONE'`. It may retype 05f (BULK_ABO), attach-sibling and vendor rows; this is intended
   (they should emit). An admin-set type other than NONE is kept. NOTICE with the count.
- Consequences (verified, §1): bulk re-plan stays NOOP (record sha, not columns); the bulk report does not compare `fixture_type`; a
  future `--kind attach` run into `panel-armatur` would still write NONE (attach reads the pinned defaults). No such run is planned.
  The pinned attach planner is **not** changed. Instead the 16-0 audit reports products of a `fixtureTypeOverrides` leaf whose type is
  still the pinned default (NONE in `panel-armatur`), and `attach-cli.ts` gets a pre-check that runs only for new attach runs (plan or
  apply of an input set other than the committed wave-2 inputs) and refuses with `fixture_type_override_ignored` when a record targets
  such a leaf. A test asserts the planner returns the same plan sha for the committed wave-2 attach inputs as before.
Inverse (W0b rollback, and **before any API image older than 16a**, whose Prisma client cannot read PANEL/LINEAR):
`UPDATE products SET fixture_type='NONE', moderated_version = <same CASE> WHERE fixture_type IN ('PANEL','LINEAR')`;
`UPDATE category_placement_rules SET default_fixture='NONE' WHERE default_fixture IN ('PANEL','LINEAR')`;
`DELETE FROM placement_types WHERE kind='fixture' AND code IN ('PANEL','LINEAR')`. Rolling back W0b alone (keeping the W0a image) needs
only the first statement restricted to `panel-armatur`.

## 5. Overlays (pinned files untouched; `category-roles-bulk-r1.json` precedent)
New files in `packages/catalog-manifest/data/`, canonical JSON, each pinned by a sha constant in `src/cv216-overlays.ts` (subpath
`./cv216-overlays`), embedded by `generate-seed-data.mjs` as separate exports (`CV216_*`), not in `SEED_DATA`:
- `category-roles-cv216.json`: the 14 new leaves (generated from the frozen JSON). Material: `originRules: {}`; object: every mount with the
  three legacy sources `null` (new sources use the receipt-bound `originPolicy`, 16c; their schema keys come with 16c/16h).
- `canonical-leaves-cv216.json`: the 14 leaf slugs, sorted.
- `seed-import-defaults-cv216.json`, strict `Cv216DefaultsSchema`: `{schemaVersion 1, revision "cv2-16-defaults-1", note, priceRoundingTry
  50, leaves: {<slug>: {fixtureType, priceUnit PIECE|METRE|M2|LITRE, priceTry {min, max}}}, fixtureTypeOverrides: {"panel-armatur":
  "PANEL"}, unitBands: {boya: LITRE 250–550, parke: M2 900–3500, fayans: M2 500–2500, duvar-kagidi: M2 300–1500}}`.
- `sources-cv216.json` (**the one source of truth for CV2-16 sources**, also used by 16b1a and 16h): rows `{id, vendorSlug, licenceId,
  termsUrl, attribution, kind: generated|cc0|cc-by}` for `renoda-paint`, `renoda-blender`, `ambientcg`, `polyhaven`,
  `nvidia-simready`; all `vendorSlug: "renoda-studyo"`. The legacy `renoda-fixture`/`renoda-sam3d` binding stays in the pinned defaults.
- Contract of `cv216-overlays.ts`:
  - `mergedRoles(base: 'repository' | 'bulk-r1')`: `base` = `category-roles.json` or `category-roles-bulk-r1.json`, plus the overlay rows;
    an overlay slug present in that base throws `overlay_redefines_pinned`. Callers name the base; no default.
  - `mergedCanonicalLeaves()` = pinned ∪ overlay (111). `cv216Defaults(slug)` = overlay leaf, else `unitBands` row, else the pinned row
    with `fixtureTypeOverrides`. `cv216Sources()`, `CV216_GATED_SLUGS`, `CV216_MIN_VISIBLE`.
  - Only CV2-16 importers and the categories controller use them; 05b/05f/attach keep the pinned tables.
- New `src/cv216-overlays.test.ts`: for both bases and every pinned slug the merged row deep-equals the pinned row; merged leaves ⊇ pinned;
  `SEED_IMPORT_PINS` and `BULK_ROLES_SHA256` unchanged; overlay shas match the files; forbidden sources (plan Appendix A) absent. The
  r3/r4 freeze tests are not edited.

## 6. Fixture types in code (W0a)
- Prisma `enum FixtureType` + PANEL, LINEAR; `prisma generate`. `FIXTURE_TYPES` in `seed-import.ts` + both (pinned files still parse).
  `genCatalogFixtureTypes.ts` keeps its frozen v1 enum.
- Web: `admin/products.api.ts`, `vendor/products.api.ts`, `VendorProductEditPage.tsx` `FIXTURES`; i18n tr/en: PANEL "Panel armatür" /
  "Panel light", LINEAR "Lineer armatür" / "Linear light". api-client regenerated (diff = the two values). Mobile: no list (verified).
- Per product: `products.fixture_type` is per product; the leaf value is only the importer default (`cv216Defaults`); a family member may
  differ (troffer PANEL, batten LINEAR); `plafonyer` stays PENDANT; vendor/admin choice stays free.
- `mountRules.ts` `FLUSH_FIXTURES` + PANEL, LINEAR (suspended variants get their drop from 16e0 params); `maxRecess` stays SPOT only.
- scene-schema `CaptureFixtureTypeSchema` unchanged; a scene-engine test asserts it is a subset of `FixtureType`.
- Categories controller and vendor form: §3.

## 7. Engine (W0a) — `scene-engine/src/lighting.ts`; web `Lights.tsx`, `PlacedItemMesh.tsx`, `fixtureEmission.ts`, `fixtureLights.ts`
- Profiles (tuned by screenshots, CV2-14b style): PANEL `{heightFactor 0, offsetY −0.02, offsetOut 0, gain 0.8, distance 7, shadowRank 2,
  glow 0.6}`; LINEAR `{… gain 0.6, distance 5, shadowRank 3, glow 0.5}`.
- `ResolvedFixtureLight` gains `penumbra?: number` (PANEL/LINEAR only, so SPOT output stays byte-identical), `members?: string[]` and
  `area?: {width, height, rotationY, facing: 'down' | 'room'}` (the emitting face for the area light). **The spot form is chosen by the presence of `angle` and
  `target`** (not by `fixtureType === 'SPOT'`); `angle` is the cone half-angle in radians; penumbra per light (SPOT 0.25 as today, PANEL/
  LINEAR 0.6). `Lights.tsx` switches on `light.angle !== undefined`.
- On a CEILING anchor the cone points straight down and the face is width × depth (`facing: 'down'`). On a WALL, FLOOR or SURFACE anchor
  the cone and the area light aim along the item's front from `placedItemRotationY(item, polygon)` (on a wall: the wall's inward normal,
  facing the room) and the face is width × height (`facing: 'room'`), centred at the body's mid-height (`item.position.y + height/2`, no offsetY); the split axis also uses `placedItemRotationY` (a wall LINEAR splits
  along the wall, or vertically when it is taller than wide). Test: a WALL LINEAR (axis and facing).
- PANEL = one spot, half-angle 60°. LINEAR = one spot (60°) at the centre when the long side < 1.2 m, else two at ±¼ length,
  each half intensity; **both halves are separate lights with the same `itemId`, keyed by slot index** (React key = slot). If the slot cut
  keeps only one half, the item is still lit and keeps the full on/off state; `litFixtureIds` returns it. Test.
- Slot merge (owner 0b; minimal, review 2026-11-02): only while the expanded lights exceed `budget.interiorSlots`, the NEAREST mergeable
  pair of spot units (a spot or an already merged spot) merges, and again, until the lights fit or nothing can merge (then the cut
  applies). Two units may merge when their centroids are ≤ 1.5 m apart in XZ and ≤ 0.3 m in Y and every member stays within those limits
  of the recomputed centroid. A merged unit is one light at its members' centroid, mean intensity × √n, widest half-angle + 10° ≤ 90°,
  `members` = item ids, in the place of its earliest member. The legacy `fixtureItemId` never merges; other types never merge. Lights that
  fit are never clustered. `litFixtureIds` returns every member. Scenes with ≤ slots lights are byte-identical to today (test). Tests:
  7 spots in a row at 0.5 m and at 0.9 m and 8 at 0.6 m → exactly 6 real lights; 22 spots in 6 groups → 6 lights, 22 lit.
- Glow/proxy: `CEILING_PROXY_TYPES` + PANEL, LINEAR; `fixtureProxyShape` gives the footprint rectangle for both.
  `FIXTURE_GLOW_BY_CATEGORY` unchanged (troffer/batten tuning in 16c).
- `RectAreaLight` (desktop, editor preference `lightQuality: 'standard' | 'high'`, default standard, kept in `localStorage` like
  `MeasurementPrefs`, `editor.store.ts:538`; not offered on touch). With `high`, a fixed set of `INTERIOR_SLOTS` `RectAreaLight`s is mounted
  once (parked at intensity 0, like the point/spot pair), so toggling lights never adds or removes light objects (the light counts in the programs stay fixed; the shadow-caster counts can
  still change and recompile: in `high` min(real point/spot lights, 2), and in both modes when a slot's shadow moves between its point and
  spot light);
  a PANEL/LINEAR light in slot k drives rect k (its `area`: size and facing, no shadow) instead of its spot. The shadow such a slot does
  not use goes to the next real point/spot light (`shadowSlotsOf`; only slots with a real light, whose map renders every frame on desktop),
  and the Lamps list shows the same casters. `RectAreaLightUniformsLib.init()`
  once. Notes: it lights only `MeshStandardMaterial`/`MeshPhysicalMaterial` (all room and product materials are these; a test lists the
  material types in use); its intensity is luminance (nits) while point/spot use candela, so intensity = spot intensity × k / area with k
  tuned on the screenshot scene (`AREA_LIGHT_GAIN` = 0.5 on the 60 cm panel: the area light brightens the night view as much as the cone; the Playwright check uses a 60 cm stand-in panel and requires the `high` view to give
  at least half of the cone's brightening, `high − off > 0.5 (on − off)`).

## 8. Dev seed and other code
- `seed/surfaces.ts`: drop `demoLeaves`, `treeLeafRules` and the writes of `seedDemoLeaves`; keep a `findUniqueOrThrow` check that M2
  created `hali-kaplama`, `tas` and the 4 rules; update the CV2-03r comment. Demo products unchanged.
- `run-mount-widening-bulk.cjs`: its fresh-DB equality compares the 93 legacy slugs only.
- No change to `seed/catalog.json`, `catalog-v2-tree.json`, any pinned data file or existing migration.

## 9. Tests
1. Unit: generators regenerate M2/M3 byte for byte; frozen JSON (15 rows, default ∈ allowed); `cv216-overlays.test.ts` (§5); categories
   controller (gated leaf with 0/1/2 cards; gated root; `sparse=1`; HIDDEN wins; non-gated unchanged); `lighting.test.ts` (profiles,
   spot form by angle, LINEAR halves and the one-half cut, merge 22 → 6 lights with 22 lit, legacy item not merged, ≤ 6 unchanged);
   `mountRules.test.ts`; capture subset; attach pre-check refuses a new run into `panel-armatur` and the wave-2 attach plan sha is
   unchanged; web `categories.api` tests: the default and sparse trees use different keys, `useCategoryName` resolves a gated leaf; a
   gated leaf with one 30-member family stays hidden, a second card shows it.
2. Reviewed runner `apps/api/test/run-catalog-cv216-taxonomy.cjs` (pattern `run-fixture-types.cjs`). Writes only scratch DBs named
   `cv216_<8 hex>` (it refuses any other name and drops them at the end); reads `keyif_catalog` only from a read-only session; never
   writes `keyif_catalog_e2e`, `keyif_catalog`, `keyif_mobile*`, `keyif_editor`.
   - A chain-built (empty → head, `prisma migrate deploy`): 15 categories, 18 rules, 2 placement types (W0b; 0 in W0a); SQL bodies
     re-run = no change; the M2 and M3 inverses restore the pre-migration fingerprints. `CV216_PHASES=A,C` skips B; the database password
     reaches `pg_dump`/`pg_restore` only through the environment (never argv).
   - B clone of `keyif_catalog`: **stops** unless it holds an APPLIED `BULK_ABO` batch and the 05b `SEED` batch. Row fingerprints
     (`md5(to_jsonb(row))` by id) of `categories`, `category_placement_rules`, `placement_types`, `products`, `product_images`,
     `product_variants`, `product_surface_specs`, `product_opening_specs`, `assets_3d`, `catalog_*`, `vendor_profiles` before/after M2:
     no change except the whitelisted dev-seed diff (`hali-kaplama`/`tas` `room_types` '{}' → frozen); after M3: exactly the
     `panel-armatur` NONE rows (fixture type + moderation columns) + 2 placement types; then the full M3 inverse returns to the pre-M3
     fingerprint.
   - C guards in rolled-back transactions: new slug under another parent → M2 raises; `hali-kaplama` with an edited name → NOTICE, row
     unchanged; differing admin rule on `parke` → kept; admin SCONCE in `panel-armatur` → kept; inverse with a LINEAR product and a
     PANEL default_fixture rule → both NONE.
   - **Authoritative gate**: the same B fingerprint diff on the 05h live-restore rehearsal copy (`keyif_restore_rehearsal`, §10).
3. CI `test:migration-chain` S1–S6 green (S6 fresh = upgraded categories and rules).
4. `pnpm seed` twice on a chain-built scratch DB: second run changes no row of `categories` and `category_placement_rules`. Products are
   not part of the criterion: the dev seed re-upserts every product (`seed/catalog.ts` 556–596, product upsert and image re-create, which
   fires `product_images_content_touch` and the products content trigger), so `updated_at`, `content_version` and `content_updated_at`
   move on every run (measured: 55 rows, 45 with content columns). Pre-existing, unrelated to 16a; recorded in `CV2-16a-validation.md`.
5. api-client regenerated; `pnpm -r typecheck` and unit tests green (web, mobile, API, worker, scene-engine, scene-schema, catalog-manifest).
6. Dropdowns: `VendorProductEditPage.test.tsx` (PANEL/LINEAR labels; new surface leaves offered via `sparse=1`; editing an existing
   product in a gated leaf still resolves its category path); admin placement page
   lists the two fixture rows; Playwright select check on web 5274 / API 3101 against a scratch DB.
7. CV2-14 tests green; Playwright (desktop + mobile viewport, day and night) with a PANEL product: room lit, panel glows; one desktop run
   with `lightQuality: high` (RectAreaLight). Screenshots in `CV2-16a-validation.md`.

## 10. Deploy and rollback (16i W0; each release its own PR to `main`)
- **W0a** (M1, M2, all code): read-only facts on live (05h 1.2): which of the 15 slugs exist and their parents; placement-rule count;
  `panel-armatur` products **by origin**: 05b SEED, 05f BULK_ABO, attach siblings (`catalog_source_models` of FAMILY_ATTACH batches),
  vendor-created (no provenance), each with fixture types and ids. Backup, restore rehearsal, `migrate deploy` rehearsal with the runner-B
  diff on the restored copy (05h 1.3–1.5); owner go G-D1; `infra/deploy.sh origin/main` (migrate → API → web). Verify: public tree shows
  no new node (all thin); `?sparse=1` shows 15; a vendor can pick `zemin-kaplama`.
- **W0b** (M3) after W0a is live and healthy: the same rehearsal with the M3 diff (exactly the counted rows); G-D1; deploy; verify a
  PANEL product lights.
- **Vendor text (runbook, no migration)**: there is no admin endpoint for a vendor description (verified: the profile PATCH is
  `ownerOnly`, `vendor-profile.controller.ts`). After the owner is bound as the `renoda-studyo` owner (16b1a §10 step 7), he sets in the
  store settings: "Renoda Stüdyo: Renoda'nın ürettiği ve açık lisanslı kaynaklardan uyarlanan içerik; kaynaklar ve lisanslar: /credits."
  (no third party named). Consequence: the profile/user fingerprint changes (`vendorFingerprint`, `apply.ts:223`), so a later rollback of
  the 05b SEED batch keeps, never deletes, the `renoda-studyo` vendor and user (`rollback.ts:210-228`); its products follow the normal rules.
- Rollback: W0b → the M3 inverse (panel-armatur only) or the full inverse before any pre-16a image; W0a code → previous image only after
  the full inverse; categories are invisible while thin, HIDDEN otherwise; enum values stay. No R2 object involved.

## 11. Acceptance
- After W0a/W0b on live: 15 categories and 18 rules exactly as §2; no other row changed except the counted `panel-armatur` retype and two
  placement types; migration history clean.
- Thin new categories invisible in the public tree, web filters, mobile filters and editor rails; visible with ≥ 2 ACTIVE products;
  always offered in the vendor/admin forms; surface publication accepts the surface leaves.
- A PANEL product lights the room on desktop and touch; ≤ 6 real lights on touch; a 22-spot room shows 6 lights, 22 glowing spots.
- Pinned shas unchanged, overlays pinned, `pnpm seed` idempotent; evidence in `CV2-16a-validation.md`.

## 12. Architect review (rev 1 → rev 2)
| # | Finding | Resolution |
|---|---|---|
| 1 | `panel-armatur` in the bulk table; bulk/attach take pinned fixture types; NOOP/report/attach effects | §1 rows, §4 M3 consequences, attach BLOCK, §10 counts by origin |
| 2 | Expand/contract | M3 moved to W0b (§4, §10) |
| 3 | Complete inverse | §4 M3 inverse (all PANEL/LINEAR products, rule defaults, placement types); runner A/B/C test it |
| 4 | `updated_at`, lock timeout | §4 M3 step 1; `SET LOCAL lock_timeout` in M1–M3 |
| 5 | Overlay contract | §5 `mergedRoles(base)`, `cv216-overlays.test.ts`, freeze tests untouched |
| 6 | Runner B | whitelist, stop without BULK_ABO, rehearsal copy authoritative (§9.2) |
| 7 | M2 step 3 name check | §4 M2.3 |
| 8 | Engine spot form, half-angle, LINEAR slots | §7 |
| 9 | RectAreaLight | §7 (fixed parked set, material types, nits vs candela, desktop `high` check) |
| 10 | Vendor fingerprint | §10 vendor text |
| Nits | one sources file; anchors from the frozen JSON; legacy item not merged | §5 `sources-cv216.json`, §2 generator check, §7 merge |
| Owner | visibility ≥ 2; parke name; generic vendor text in the runbook; leather | §3, §2, §10 |

## 12b. Architect re-review (rev 2 → rev 3)
| # | Finding | Resolution |
|---|---|---|
| 1 | Query-cache collision on `['categories']` | §3 sparse key `['categories','sparse']`, prefix invalidation |
| 2 | Sparse consumers named; vendor edit test | §3 consumer list, §9.6 |
| 3 | Threshold counts cards | §3, §9.1 family test |
| 4 | Pinned attach planner unchanged | §4 M3 consequences: audit + CLI pre-check, plan-sha test |
| Nit | `sparse=1` exposes empty names | §3 |

## 12c. Implementation review (rev 3 → rev 3.1, 2026-11-02)
| # | Finding | Resolution |
|---|---|---|
| 1 | Merge clustered lights that fit | §7 minimal nearest-pair merge, tests 7@0.5, 7@0.9, 8@0.6 → 6 |
| 2 | Wall/floor PANEL/LINEAR aimed down | §7 `placedItemRotationY` axis and room facing; WALL LINEAR test |
| 3 | Area slot wastes a shadow | §7 `shadowSlotsOf` |
| 4 | Playwright stand-in size and threshold | §7 note, 60 cm stand-in, fraction of (on − off); the throwaway account is reused (no deletion endpoint) |
| 5 | Copy | "ekran kartı gücü"; hint reworded for merges; `aria-describedby` on the switch |
| 6 | Inverse removed a kept leaf's rule | §4 inverse predicate on the rule delete; runner C asserts it |
| 7 | Seed criterion | §9.4 narrowed; product churn recorded |
| 8 | Keep-NOTICE columns | §4 M2.4 |
| 9 | Runner password in argv; phase switch | §9.2 |

## 13. Open questions
None blocking. The visibility threshold applies only to the 15 CV2-16 slugs; existing thin categories keep today's behaviour.
