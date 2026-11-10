# CV2-22 — Catalogue categories for the detector expansion (65 -> 100 classes): Ticari Mekan, Müzik and the capture-key remap

Status: SPEC rev 1 (2026-11-10). Docs only, not yet architect-reviewed. Base `origin/main` c4bd444f.
ClickUp: z8tj1hpghk (one tree for everything). Track of `CV2-16-catalogue-completion-plan.md`; pattern of `CV2-16a-taxonomy.md`.
Inputs: `DETECTOR-CLASSES-03-expansion-plan.md` (keyif-detector-folds, owner-approved 2026-11-10), `CV2-02-category-tree.md`,
`packages/scene-schema/src/taxonomy/{registry,catalog}.ts`, the M9 map `renoda-m9/apps/mobile/src/capture/detectorClasses.ts`.
Ceiling types (grid tile, baffle, exposed, coffered, sloped) are NOT in this spec: the owner wants them in one separate spec.

## 0. Decisions in force (owner, 2026-11-10)
1. **No display fridge.** `display_fridge` is dropped from Tier B (detector total 65 + 20 + 15 = 100; tell the detector team).
2. **Each business sector gets its own branch**, all under one new root `ticari-mekan` (Ticari Mekan): root (depth 0) -> sector group
   (depth 1) -> leaf (depth 2). Generic items (vitrin, cam-bolme, sofas) stay in their existing roots unless clearly sector-specific.
3. **Five new room types:** `HOSPITALITY`, `GYM`, `CLINIC`, `SCHOOL`, `WAREHOUSE`.
4. **All optional categories are opened now:** `evrak-dolabi`, root `muzik` + `piyano` + `muzik-aletleri`, `kepenk`. Like every
   new category they are invisible in the public tree until they hold >= 2 ACTIVE cards.
5. **The `CAPTURE_CATEGORY_SLUG` remap is done** (section 6), independent of the new classes.

## 1. Verified facts (origin/main c4bd444f)
| Fact | Where |
|---|---|
| Admin `MAX_DEPTH = 2` (depth 0..2), "at most three levels"; the tree, roll-up, room-type tags and `withoutThinGated` walk real parent/child links, so depth 2 works | `admin-categories.controller.ts:15,168`, `categories.controller.ts` |
| A **leaf is a category without children** (never "depth 2"): moderation `category_ok`, importers, placement pickers, rule inserts (`NOT EXISTS child`) | CV2-02 decision 6, migrations `catalog_placement_rules` |
| Today every non-root frozen category sits at depth 1; no depth-2 row exists. The CV2-16a generator accepts only roots as parents (`CV216_PARENT_ROOTS` + frozen roots) and requires a leaf to carry rule data | `genCatalogCv216Tree.ts:24,87-100` |
| Tree on main: 113 (CV2-02) + `kirlent` + `mutfak-modulu` (HIDDEN) + 15 (CV2-16a) = **130 categories, 18 roots** (`tasarim-uygulamalari` sort 17 is the last root) | migrations `20261022101000`, `20261024090000`, `20261030120100`, `20261102120100` |
| **Live count is assumed from the main chain (130), not read.** The "242" quoted in the brief matches the seed *product* selection (CV2-05a2: 245 -> 242), not categories. Step 6 reads live (`SELECT count(*), count(*) FILTER (WHERE status='HIDDEN') FROM categories` plus admin-created slugs) before anything is applied | this spec |
| `CategoriesController.withoutThinGated` is recursive: a gated node with `productCount < 2`, or with children that were all dropped, is removed; `?sparse=1` returns everything (vendor/admin pickers, name lookups) | `categories.controller.ts:117-130` |
| `CV216_GATED_SLUGS` = root + the 14 overlay leaves (pinned by `cv216-overlays.test.ts`, size 15) | `cv216-overlays.ts:297` |
| Placement rule columns: `default_anchor`, `default_fixture`, `allowed_anchors`, `carries_items`, `accepts_recessed`, `default_recess_depth`, `soft_host_guests`, `soft_host_seat_fraction` (CHECK 0.05..0.95; CHECK default anchor in allowed) | `schema.prisma` `CategoryPlacementRule` |
| `RoomType` has 13 values; used by `categories.room_types`, `?roomType=`, DTO enums, api-client, web/mobile i18n `roomType.*`, `AdminCategoriesPage.ROOM_TYPES`, and the AI vocabulary `ROOM_TYPES` (a `satisfies readonly RoomType[]` subset, so it still compiles) | grep, see section 5 |
| `FixtureType` already has `PENDANT`, `PANEL`, `LINEAR` | `schema.prisma:599` |
| `OpeningProductType` is DOOR/WINDOW only: a roller shutter cannot be an opening-bound product; it is a WALL object | `schema.prisma:625` |
| M9 maps detector class -> capture key; `catalogCategoryForCaptureKey` -> slug; the M9 match uses the slug **and all descendants** as candidates, and `null` -> `NO_CATEGORY` | `detectorClasses.ts`, `catalog.ts`, `M9-1b-match-spec.md` |
| The CV2-02 section 9.1 remap of `CAPTURE_CATEGORY_SLUG` was never applied (section 6.1) | `catalog.ts` |
| Mobile `CategoryFilters` renders root chips plus one row of children only: a depth-2 leaf is reachable only through its sector chip (filtering by the sector includes descendants) | `apps/mobile/src/catalog/CategoryFilters.tsx` |

## 2. The tree (to be frozen in `apps/api/prisma/seed/catalog-cv222-tree-v1.json`)
24 new categories: 2 roots (`ticari-mekan`, `muzik`), 6 sector groups, 16 leaves (9 under the groups, 2 under `muzik`, 5 in existing roots).
Placement rules: 16 (leaves only; roots and groups get none). After this spec: 154 categories, 20 roots.
Rows are created **ACTIVE** and gated (section 4.4). Room types are authored on leaves only; groups and roots carry `{}` and report
the effective union (CV2-02 decision 5). "Editor" = can the 3D editor place it today (all are ordinary OBJECT products, so yes
unless noted). Fixture is NONE unless noted. `accepts_recessed` false and `default_recess_depth` NULL everywhere.

### 2.1 New roots and sector groups
| Slug | TR / EN | Parent | Depth | Sort | Why here |
|---|---|---|---|---|---|
| `ticari-mekan` | Ticari Mekan / Commercial Spaces | root | 0 | 18 | One branch for every business sector (owner). Room types express the vertical for generic items |
| `karsilama-banko` | Banko ve Karşılama / Counters & Reception | `ticari-mekan` | 1 | 0 | A counter exists in every sector (reception, bar, checkout, pharmacy, salon). One detector class maps to one slug, so it needs a cross-sector group, not a single sector |
| `kafe-restoran` | Kafe ve Restoran / Café & Restaurant | `ticari-mekan` | 1 | 1 | hospitality |
| `magaza-perakende` | Mağaza ve Perakende / Retail & Stores | `ticari-mekan` | 1 | 2 | retail |
| `spor-salonu` | Spor Salonu / Gym & Fitness | `ticari-mekan` | 1 | 3 | gym |
| `klinik-bakim` | Klinik ve Bakım / Clinic & Salon Care | `ticari-mekan` | 1 | 4 | dental, hairdresser, barber, beauty, spa, exam rooms |
| `depo-lojistik` | Depo ve Lojistik / Warehouse & Logistics | `ticari-mekan` | 1 | 5 | warehouse and back of house |
| `muzik` | Müzik / Music | root | 0 | 19 | no existing root fits (not Electronics, not Decor); products need a licensed source (CV2-16 track) |

No `okul` (school) group: no school-specific detector class exists (lockers, chairs, desks, whiteboards, pianos stay in their
generic leaves tagged SCHOOL). A group is created only with its first leaf; the generator refuses an empty group.

### 2.2 New leaves
| Slug | TR / EN | Parent (depth) | Sort | Anchors default / allowed | carries | Soft host | Room types | Default fixture | Importer price default (indicative, owner may edit) | Placement justification |
|---|---|---|---|---|---|---|---|---|---|---|
| `banko-kasa` | Banko ve Kasa / Counters & Checkouts | `karsilama-banko` (2) | 0 | FLOOR / FLOOR | **true** (POS, till, menus stand on it) | - | HOSPITALITY, RETAIL, CLINIC, GYM, OFFICE | NONE | METRE 8000-30000 | class `counter`; METRE stretch (16e0) fits |
| `banket` | Banket / Banquettes | `kafe-restoran` (2) | 0 | FLOOR / FLOOR | false | `kirlent`, seat 0.45 | HOSPITALITY, DINING | NONE | METRE 4000-15000 | Fixed booth/wall seating, almost only café, restaurant, hotel. Alternative: `oturma-grubu` (owner called it "banquette?"); chosen here because the vertical is the buying context and it keeps sofas generic |
| `magaza-rafi` | Mağaza Rafı / Retail Shelving | `magaza-perakende` (2) | 0 | FLOOR / FLOOR, WALL | **true** | - | RETAIL | NONE | METRE 2500-9000 | gondola, wall rail, pegboard; home shelves stay `kitaplik`/`duvar-rafi` |
| `manken` | Manken / Mannequins | `magaza-perakende` (2) | 1 | FLOOR / FLOOR | false | - | RETAIL | NONE | PIECE 2500-9000 | retail only |
| `kardiyo-aleti` | Kardiyo Aleti / Cardio Machines | `spor-salonu` (2) | 0 | FLOOR / FLOOR | false | - | GYM | NONE | PIECE 25000-150000 | treadmill, bike, elliptical, rower; home users find it through search and the sector chip |
| `guc-aleti` | Güç ve Ağırlık Aleti / Strength Machines | `spor-salonu` (2) | 1 | FLOOR / FLOOR | false | - | GYM | NONE | PIECE 8000-80000 | stack machines, racks, benches, dumbbell racks |
| `tedavi-koltugu` | Muayene ve Bakım Koltuğu / Treatment Chairs | `klinik-bakim` (2) | 0 | FLOOR / FLOOR | false | - | CLINIC | NONE | PIECE 20000-200000 | dental, salon, barber, exam chairs |
| `tedavi-yatagi` | Muayene ve Masaj Yatağı / Treatment Beds | `klinik-bakim` (2) | 1 | FLOOR / FLOOR | false | - | CLINIC | NONE | PIECE 8000-60000 | exam couches, massage and beauty beds |
| `palet-rafi` | Palet Rafı / Pallet Racking | `depo-lojistik` (2) | 0 | FLOOR / FLOOR | false | - | WAREHOUSE | NONE | PIECE 1500-6000 (per bay) | warehouse racking; stretch (16e0) fits |
| `piyano` | Piyano / Pianos | `muzik` (1) | 0 | FLOOR / FLOOR | **true** (lamp, frames on top) | - | LIVING, SCHOOL, HOSPITALITY | NONE | PIECE 40000-400000 | upright, grand, digital |
| `muzik-aletleri` | Müzik Aletleri / Musical Instruments | `muzik` (1) | 1 | FLOOR / FLOOR | false | - | LIVING, SCHOOL, KIDS, STUDY | NONE | PIECE 3000-60000 | guitar, drum kit, cello, harp and other large instruments |
| `priz-anahtar` | Priz ve Anahtar / Sockets & Switches | `yapi-elemanlari` (1) | 6 | WALL / WALL | false | - | all 18 | NONE | PIECE 50-500 | building electrics installed in renovation, like `kornis`; not Electronics (that is consumer devices). Editor: WALL object; no standard-height snap (30 / 110 cm) yet |
| `kepenk` | Kepenk ve Panjur / Roller Shutters | `yapi-elemanlari` (1) | 5 | WALL / WALL | false | - | RETAIL, WAREHOUSE, HOSPITALITY | NONE | M2 1500-4500 | generic building element. Editor: WALL object only; opening-bound shutters need an `OpeningProductType` extension (out of scope) |
| `evrak-dolabi` | Evrak Dolabı / Filing Cabinets | `ofis` (1) | 2 | FLOOR / FLOOR | **true** | - | OFFICE, STUDY, SCHOOL, CLINIC | NONE | PIECE 3000-12000 | its own leaf, otherwise `dolap` (kitchen/utility cabinets) dilutes the M9 candidate set |
| `soyunma-dolabi` | Soyunma Dolabı / Lockers | `depolama` (1) | 7 | FLOOR / FLOOR | false (tall) | - | GYM, SCHOOL, OFFICE, CLINIC, WAREHOUSE | NONE | PIECE 3500-15000 | multi-sector (gym, school, staff room) so it stays in Depolama |
| `yuksek-tavan-armaturu` | Yüksek Tavan Armatürü / High-Bay Lights | `aydinlatma` (1) | 10 | CEILING / CEILING | false | - | GYM, WAREHOUSE, SCHOOL, RETAIL | **PENDANT** | PIECE 2000-9000 | the lighting shortcut and the fixture engine key off `aydinlatma`; the vertical is the room-type tag |

Existing-root leaf sort orders continue the current maxima (`yapi-elemanlari` 0-3 used by `kapi`, `pencere`, `kornis`, `cam-bolme`; `kepenk` 5 and
`priz-anahtar` 6 leave sort 4 free; `aydinlatma` 0-9; `depolama` 0-6; `ofis` 0-1). The generator checks sort uniqueness among siblings.

### 2.3 Classes that reuse an existing category (no new row)
`window` -> `pencere`; `roller_blind` -> `stor`; `desk` -> `calisma-masasi`; `office_chair` -> `calisma-koltugu`; `monitor` -> `monitor`;
`computer_case`, `printer` -> `bilgisayar-yazici`; `whiteboard` -> `yazi-tahtasi`; `nightstand` -> `komodin`; `side_table` -> `yan-sehpa`;
`sideboard` -> `konsol-dresuar`; `worktop` -> `tezgah`; `faucet` -> `batarya`; `towel_radiator` -> `havlupan`; `vase` -> `vazo-obje`;
`speaker` -> `ses-sistemi`; `display_case` -> `vitrin`; `coffee_machine` -> `kucuk-ev-aleti`; `glass_partition` -> `cam-bolme`.
Placement-rule change on an existing leaf: `bilgisayar-yazici` widens from SURFACE to SURFACE + FLOOR (a tower stands on the floor), by the
mount-widening pattern (`category-mount-widening-v*.json`, a separate small migration in step 3, guarded so an admin rule is kept).

### 2.4 Counts
24 new categories (2 roots, 6 groups, 16 leaves), 16 new rules, 1 widened rule, 5 new enum values. 130 -> 154 categories. No product row is touched.

## 3. Room types: migration M1 (own file)
`<ts>_catalog_cv222_room_types`: `SET LOCAL lock_timeout = '10s';` then `ALTER TYPE "RoomType" ADD VALUE IF NOT EXISTS 'HOSPITALITY';` (and `GYM`, `CLINIC`,
`SCHOOL`, `WAREHOUSE`). Nothing in the file uses the new values (PostgreSQL forbids using an enum value in the transaction that added it),
which is why M2 is a separate directory. INVERSE: none (values stay); before any API image older than this release is deployed no
category may hold them (the M2 inverse deletes the new leaves, so no row does).
Code in the same PR: `schema.prisma` enum (S4 drift must pass), api-client regeneration, DTO enums follow Prisma, `AdminCategoriesPage.ROOM_TYPES`, tr/en `roomType.*`
in web and mobile (labels: Kafe/Restoran, Spor salonu, Klinik/Bakım, Okul, Depo), `RoomTypeSchema` in the generators.
Deliberately unchanged: `ai/propose/vocabulary.ts` `ROOM_TYPES` (the AI proposes home rooms; a subset still satisfies `readonly RoomType[]`).
Mobile room templates keep their own keys (CV2-02 section 9).

## 4. Tree migration M2 and data files

### 4.1 Frozen input and generator
- `apps/api/prisma/seed/catalog-cv222-tree-v1.json` (schemaVersion 1, revision `cv2-22-tree-1`): the 24 rows above plus `existingLeafRules`
  (the `bilgisayar-yazici` widening is NOT here, it has its own frozen file, 4.3) and per-leaf `leaf` data: role `object`, anchors (default = first),
  `defaultFixture`, `carriesItems`, `softHost {guests, seatFraction} | null`, `priceUnit`, `priceTry`.
- `apps/api/prisma/scripts/genCatalogCv222Tree.ts`, derived from `genCatalogCv216Tree.ts` with these generalisations (each has a unit test):
  - parents may be existing roots, frozen roots **or frozen groups** (a group is a frozen row with `leaf: null` whose parent is a frozen root);
  - depth is computed (`parent depth + 1`) and must be <= 2; a leaf is never a parent; a group must have >= 1 leaf; a root must have >= 1 child;
  - rule columns now include `carries_items`, `soft_host_guests`, `soft_host_seat_fraction` (guests must be frozen/existing leaf slugs, fraction in 0.05..0.95);
  - `RoomType` enum list is 18 values; fixture enum adds `PENDANT`; anchors stay FLOOR/WALL/CEILING;
  - sibling `sortOrder` unique; every leaf has non-empty room types, groups/roots have none; default anchor = first allowed anchor.
- Outputs from the one file (byte-compared by tests): the M2 migration, `packages/catalog-manifest/data/category-roles-cv222.json`,
  `canonical-leaves-cv222.json`, `seed-import-defaults-cv222.json`, and `catalog-gated-cv222.json` (the 8 root/group slugs + 16 leaves = 24 gated slugs).

### 4.2 M2 `<ts>_catalog_cv222_tree` (after M1 in the same release), one `DO $$` block, fail closed, idempotent
Header "Generated ... Do not edit." and `SET LOCAL lock_timeout = '10s';` as in M2 of CV2-16a.
1. **Preflight** (`RAISE EXCEPTION 'catalog_cv222_tree: ...'`):
   - existing parents are roots: `yapi-elemanlari`, `ofis`, `depolama`, `aydinlatma` (`parent_id IS NULL`);
   - every frozen slug is absent or sits under exactly its frozen parent (a pre-existing live `ticari-mekan`, `muzik`, `kepenk`... elsewhere stops the release);
   - no frozen leaf has children; no frozen group/root has a child outside the frozen set that would exceed depth 2;
   - `RoomType` contains the five new values (M1 landed), checked with `enum_range`.
2. Insert roots, then groups, then leaves, in that order, `INSERT ... SELECT ... FROM categories p WHERE p.slug = <parent> ON CONFLICT (slug) DO NOTHING`;
   name, name_en, depth = parent depth + 1, sort, room types, status ACTIVE. An existing row is never rewritten.
3. Rules for the 16 leaves: `INSERT INTO category_placement_rules (category_id, default_anchor, default_fixture, allowed_anchors, carries_items,
   soft_host_guests, soft_host_seat_fraction, updated_at) ... ON CONFLICT (category_id) DO NOTHING`; an existing rule that differs in any of those
   columns, `accepts_recessed` or `default_recess_depth` is kept with `RAISE NOTICE` (admin edits win).
4. **Postcondition:** every frozen slug exists under its frozen parent at the frozen depth, every leaf has its rule, no group/root has a rule, else `RAISE EXCEPTION`;
   a final `RAISE NOTICE` with the counts (24 categories, 16 rules, how many already existed).
5. No product, field, proxy template, design or room row is touched. A second run changes nothing.
6. **INVERSE** in `--|` comment lines, run by an operator in one transaction: delete the 16 rules, then leaves, then groups, then roots, each only while no
   product, category field, proxy template, `catalog_*` provenance row or child references it (a kept category keeps its rule). Preferred live undo: none
   needed (thin categories are invisible); otherwise set `status = 'HIDDEN'`.

### 4.3 Widening migration M3 `<ts>_catalog_cv222_widening`
Frozen `category-mount-widening-v4.json` (or a dedicated `catalog-cv222-widening-v1.json`): `bilgisayar-yazici` allowed `{SURFACE}` -> `{SURFACE, FLOOR}`, default stays
SURFACE, guarded `WHERE allowed_anchors = '{SURFACE}'` (an admin value is kept, NOTICE), with the standard `--|` inverse. The pinned importer tables
(`category-roles.json`, `category-roles-bulk-r1.json`) are NOT edited; the importers keep their pins and the overlay supplies the new leaves.

### 4.4 Overlays, gate list, controller
- New `packages/catalog-manifest/src/cv222-overlays.ts` (subpath `./cv222-overlays`), same contract as `cv216-overlays.ts`: sha pins for the four `*-cv222.json` files,
  `mergedRoles(base)` = **pinned + cv216 + cv222** (an overlay slug present in an earlier layer throws `overlay_redefines_pinned`), `mergedCanonicalLeaves()`
  (+16), `cv222Defaults(slug)`, `CV222_GATED_SLUGS` (24). The cv216 overlay, its pins and its tests are not edited (its `size 15` assertion stays true).
- `CategoriesController` gates on `CV216_GATED_SLUGS ∪ CV222_GATED_SLUGS` (a new exported `CATALOG_GATED_SLUGS`); `withoutThinGated` is unchanged and recursive,
  so a group or the root disappears when its leaves are all thin, and `ticari-mekan` never shows an empty chip. `CV216_MIN_VISIBLE = 2` stays the threshold.
- `?sparse=1` returns the new nodes (vendors and admins can file products and pick them; the vendor form already follows the actual depth, `categorySelection.ts`).
- Mobile `CategoryFilters`: root chip + sector row work as is (the sector filter includes descendants); a third chip row for leaves is step 5.
- `seed/catalog.json`, `catalog-v2-tree.json`, `catalog-cv216-tree-v1.json` and every existing migration are not edited (S5 forbids it). The dev seed does not create the new
  rows; dev/CI databases get them from the chain, like CV2-16a.

## 5. Where the code changes (files)
M1 and M2/M3 PR: `apps/api/prisma/schema.prisma`; migrations (3 directories); `seed/catalog-cv222-tree-v1.json`, `category-mount-widening-v4.json`;
`scripts/genCatalogCv222Tree.ts`, `genCategoryMountWidening*` extension; `packages/catalog-manifest/data/*-cv222.json`, `src/cv222-overlays.ts`, `cv222-data.ts`,
`scripts/generate-seed-data.mjs` (embeds the new files as `CV222_*`, not in `SEED_DATA`); `apps/api/src/catalog/categories.controller.ts`; api-client; web/mobile i18n;
`AdminCategoriesPage.tsx`; `apps/api/test/run-catalog-cv222-taxonomy.cjs`.

## 6. Capture keys: remap and additions (`packages/scene-schema/src/taxonomy/{registry,catalog}.ts`)

### 6.1 Remap of existing keys (existing slugs only; ships first, no DB dependency)
| Capture key | Today | After |
|---|---|---|
| `tables.side` | `sehpa` | `yan-sehpa` |
| `tables.console` | `konsol-dresuar` | unchanged |
| `storage.wall_shelf` | `kitaplik` | `duvar-rafi` |
| `storage.cabinet` | `depolama` (root fallback) | `dolap` |
| `beds.dressing_table` | `yatak-odasi` (root) | `makyaj-masasi` |
| `bathroom.basin` | `lavabo-dolabi` | `lavabo` |
| `bathroom.bathtub`, `towel_rail`, `faucet` | unchanged | unchanged |
| `kitchen` (namespace root) | none | `mutfak` |
| `kitchen.countertop`, `kitchen.bar_counter`... | none | `kitchen.countertop` -> `tezgah`; `kitchen.sink` -> `evye`; `kitchen.base_cabinet`, `wall_cabinet`, `tall_cabinet`, `island` -> `mutfak-dolabi`; `kitchen.bar_counter` -> `banko-kasa` after step 3 (until then `mutfak`) |
| `decor.vase` | `dekorasyon` (root) | `vazo-obje` |
| `decor.clock` | `dekorasyon` (root) | `duvar-saati` |
| `decor.sculpture`, `decor.candle` | `dekorasyon` | `vazo-obje` |
| `textiles.cushion` | none | `kirlent` |
| `electronics.speaker` | null | `ses-sistemi` |
| `electronics.computer` | null | `bilgisayar-yazici` (the "Computer / monitor" key stays; `monitor` gets its own key, 6.2) |
| `electronics.projector` | null | null (no category; Tier C) |
| `appliances.small` | null | `kucuk-ev-aleti` |
| `climate.fan` | null | `vantilator` |
| `climate.heater`, `ac_outdoor_unit`, `fireplace` | null | null (no category) |
| `office.filing_cabinet` | `ofis` (root) | `evrak-dolabi` (step 4; `dolap` until then) |
| `openings.shutter` | none | `kepenk` (step 4) |
Rule: a key maps to a **leaf** wherever a leaf exists; a root fallback is only allowed for a pure namespace key. Consumers that read this table and must be re-run:
`proxyPicker` (slug is a secondary tier only; key matching decides), `convertProxyMeshes` (manifest `categorySlug`; regenerate and check `proxy-import.spec`), `EditorShell`
(replace/suggest flows, lines ~102 and ~312), the M9 match, `capture-categories.spec` and `capture-categories.e2e`. Live preflight: which `proxy_mesh_templates` carry a
`category_slug`/`category_id` equal to a remapped slug (`sehpa`, `kitaplik`, `lavabo-dolabi`, `depolama`, `yatak-odasi`, `dekorasyon`).

### 6.2 New keys (`define(key, tr, en, role code, anchors)`, P = product, FX = fixture-like) and their slugs
| New key | TR / EN | Role | Anchors | Slug |
|---|---|---|---|---|
| `electronics.monitor` | Monitör / Monitor | P | SURFACE | `monitor` |
| `electronics.computer_case` | Bilgisayar kasası / PC case | P | FLOOR, SURFACE | `bilgisayar-yazici` |
| `electronics.printer` | Yazıcı / Printer | P | SURFACE, FLOOR | `bilgisayar-yazici` |
| `office.whiteboard` | Yazı tahtası / Whiteboard | P | WALL | `yazi-tahtasi` |
| `electrics.socket_switch` | Priz / anahtar / Socket or switch | FX | WALL | `priz-anahtar` (namespace root `electrics` -> null: no fallback) |
| `music.piano` | Piyano / Piano | P | FLOOR | `piyano` (namespace `music` -> `muzik`) |
| `music.instrument` | Müzik aleti / Instrument | P | FLOOR | `muzik-aletleri` |
| `service.counter` | Banko / Counter | P | FLOOR | `banko-kasa` (namespace `service` -> `karsilama-banko`) |
| `seating.banquette` | Banket / Banquette | P | FLOOR | `banket` |
| `retail.display_shelving` | Mağaza rafı / Retail shelving | P | FLOOR, WALL | `magaza-rafi` (namespace `retail` -> `magaza-perakende`) |
| `retail.mannequin` | Manken / Mannequin | P | FLOOR | `manken` |
| `fitness.cardio` | Kardiyo aleti / Cardio machine | P | FLOOR | `kardiyo-aleti` (namespace `fitness` -> `spor-salonu`) |
| `fitness.strength` | Güç aleti / Strength machine | P | FLOOR | `guc-aleti` |
| `clinic.treatment_chair` | Muayene koltuğu / Treatment chair | P | FLOOR | `tedavi-koltugu` (namespace `clinic` -> `klinik-bakim`) |
| `clinic.treatment_bed` | Muayene yatağı / Treatment bed | P | FLOOR | `tedavi-yatagi` |
| `warehouse.pallet_racking` | Palet rafı / Pallet racking | P | FLOOR | `palet-rafi` (namespace `warehouse` -> `depo-lojistik`) |
| `storage.locker` | Soyunma dolabı / Locker | P | FLOOR | `soyunma-dolabi` |
| `partition.glass` | Cam bölme / Glass partition | P | FLOOR | `cam-bolme` |
| `lighting.high_bay` | Yüksek tavan armatürü / High-bay light | P (fixtureType PENDANT) | CEILING | `yuksek-tavan-armaturu` |
Existing keys that already cover classes: `office.desk`, `office.chair`, `beds.nightstand`, `storage.sideboard`, `bathroom.faucet`, `bathroom.towel_rail`, `decor.vase`,
`openings.window`, `textiles.blind`, `storage.display_cabinet` (-> `vitrin`).
Step-0 support (existing categories, new keys only): `storage.box_basket` -> `kutu-sepet` (box, trash can), `appliances.vacuum` -> `supurge`, `security.detector` -> `guvenlik-dedektor`
(security camera, smoke detector). `skirting_board` stays null (skirting presets are CV2 subtask 7). These are included so M9 Step 0 needs no further scene-schema change.
Registry tests (`taxonomy.test.ts`, `catalog.test.ts`) pin counts and the "every mapped slug exists" rule: the parity test (`capture-categories.spec.ts`) currently reads `seed/catalog.json`;
it must also accept slugs from the frozen CV2-16/CV2-22 tree files (`catalog-cv216-tree-v1.json`, `catalog-cv222-tree-v1.json`) and still fail for an unknown slug. `proxy-import.spec` keeps requiring that a manifest slug is a mapped slug.
All keys are additive; `aliases`/`synonymsTr` of the new keys: `electronics.monitor` (ekran), `fitness.cardio` (koşu bandı, bisiklet).
Compatibility: `CAPTURE_REGISTRY` is shared by web, mobile, API and the M9 branch. Changes land on main first; `renoda-m9` rebases (its worktree diverges from main in 7 scene-schema files, resolve there).

## 7. M9 handoff (renoda-m9 owns this; NOT done here)
`DETECTOR_CLASSES` values are capture keys; M9 adds the new classes to the end of the map (prefix-stable order, plan section 1.6) and relies on this spec for slugs.
| Detector class(es) | Capture key | Catalogue slug it resolves to |
|---|---|---|
| window | `openings.window` | `pencere` (hard negative; no suggestion needed) |
| roller_blind | `textiles.blind` | `stor` |
| desk, office_chair | `office.desk`, `office.chair` | `calisma-masasi`, `calisma-koltugu` |
| monitor, computer_case, printer | `electronics.monitor`, `.computer_case`, `.printer` | `monitor`, `bilgisayar-yazici` (x2) |
| whiteboard, filing_cabinet | `office.whiteboard`, `office.filing_cabinet` | `yazi-tahtasi`, `evrak-dolabi` |
| nightstand, side_table, sideboard | `beds.nightstand`, `tables.side`, `storage.sideboard` | `komodin`, `yan-sehpa`, `konsol-dresuar` |
| worktop, faucet, towel_radiator | `kitchen.countertop`, `bathroom.faucet`, `bathroom.towel_rail` | `tezgah`, `batarya`, `havlupan` |
| socket_switch, vase, speaker | `electrics.socket_switch`, `decor.vase`, `electronics.speaker` | `priz-anahtar`, `vazo-obje`, `ses-sistemi` |
| piano, musical_instrument | `music.piano`, `music.instrument` | `piyano`, `muzik-aletleri` |
| counter | `service.counter` | `banko-kasa` |
| display_shelving, mannequin | `retail.display_shelving`, `retail.mannequin` | `magaza-rafi`, `manken` |
| display_case, coffee_machine, glass_partition | `storage.display_cabinet`, `appliances.small`, `partition.glass` | `vitrin`, `kucuk-ev-aleti`, `cam-bolme` |
| banquette, locker | `seating.banquette`, `storage.locker` | `banket`, `soyunma-dolabi` |
| cardio_machine, strength_machine | `fitness.cardio`, `fitness.strength` | `kardiyo-aleti`, `guc-aleti` |
| treatment_chair, treatment_bed | `clinic.treatment_chair`, `clinic.treatment_bed` | `tedavi-koltugu`, `tedavi-yatagi` |
| pallet_racking, roller_shutter, high_bay_light | `warehouse.pallet_racking`, `openings.shutter`, `lighting.high_bay` | `palet-rafi`, `kepenk`, `yuksek-tavan-armaturu` |
| (dropped) display_fridge | - | none; remove from the plan and the class list |
M9 must also: (a) take the Step-0 mappings from 6.2 (`kitchen_units` -> `kitchen.base_cabinet`, `sink` -> `kitchen.sink`, `cushion` -> `textiles.cushion`, `trash_can`, `box` -> `storage.box_basket`,
`vacuum_cleaner` -> `appliances.vacuum`, `security_camera`, `smoke_detector` -> `security.detector`); (b) keep one slug per class (a sideboard is `konsol-dresuar`; M9 may use room context to
prefer `sifonyer` for a dresser, but the match stays within the one mapped category and its descendants); (c) treat a null-products category as abstain, since the new categories have no
products until the CV2-16 import track fills them (the match spec already abstains on `NO_CATEGORY` and on an empty candidate set); (d) add per-key limits only where realistic counts differ
(`lighting.high_bay`, `fitness.*`); (e) decide threshold overrides for the tiny `electrics.socket_switch`. The detector team's class list in `classes.json` is theirs; this spec only fixes the slugs.

## 8. CI expectations (`apps/api/test/run-migration-chain.cjs`, S1..S6)
- **S1** empty -> head (`migrate deploy`): M1, M2, M3 apply; the runner asserts +24 categories and +16 rules relative to the base-ref counts (compute by diff, never an absolute number),
  18 roots, depth <= 2, and every group has children.
- **S2** base -> head (live path): the base ref's migration directories deployed, then the three new ones; fixtures unchanged.
- **S2b** fail-closed stays green (no relation to this release).
- **S3** row-level contract: no new guard; `test/fixtures/chain-head.sql` is regenerated only if S3/S4 require it (the `RoomType` enum values).
- **S4** drift: `schema.prisma` `RoomType` equals the migrated enum; no other schema change.
- **S5** immutability: only new directories; no existing migration, frozen file or pinned data file is modified.
- **S6** data parity: `categories` and `category_placement_rules` of the S1 database equal those of the S2 database (ids excluded by slug join, as the existing check does),
  including `room_types`, depth, sort, `carries_items`, soft host columns and the widened `bilgisayar-yazici` rule.
- Unit: generator regeneration byte-for-byte (M2 SQL and the four data files), frozen-JSON schema, depth/leaf/group rules, overlay pin shas and the `overlay_redefines_pinned` throw,
  `CATALOG_GATED_SLUGS` = 15 + 24, controller gating (leaf 0/1/2 cards; group and root vanish and reappear; `sparse=1`; HIDDEN wins; non-gated unchanged),
  `capture-categories.spec` parity, registry counts, remap table test (every mapped slug is a leaf or an allowed namespace root).
- Reviewed runner `apps/api/test/run-catalog-cv222-taxonomy.cjs` (pattern of `run-catalog-cv216-taxonomy.cjs`): scratch databases `cv222_<8 hex>` only; (A) chain-built counts; (B) a clone of
  `keyif_catalog` row-fingerprint diff before/after M1-M3 with no change except the new rows and the one widened rule; (C) rolled-back guards: a slug under another parent -> M2 raises, an
  admin-edited rule is kept with a NOTICE, inverse deletes only unreferenced rows. It never writes `keyif_catalog`, `keyif_catalog_e2e`, `keyif_mobile*` or `keyif_editor`.

## 9. Live rollout (owner go G-D1; no push/PR/deploy without it)
Same pattern as `CV2-05h-ops-runbook.md` 1.2-1.5 and `CV2-16a` section 10 (I found no file literally named "m13"; the backup + restore-rehearsal + `migrate deploy` rehearsal + go/no-go block of the CV2-05h runbook is what this reuses):
1. Read-only facts on live: `SELECT count(*), count(*) FILTER (WHERE status='HIDDEN') FROM categories` (assumed 130 from the chain, to be confirmed), whether any of the 24 slugs already exists and under which parent,
   `bilgisayar-yazici` rule, `RoomType` enum labels, proxy templates on remapped slugs, long transactions on `products` (0).
2. Manual `pg_dump` backup, restore into `keyif_restore_rehearsal`, run `migrate deploy` on the restored copy with the scratch-URL proof block, then the runner-B fingerprint diff (the authoritative gate).
3. Owner go G-D1, then `infra/deploy.sh origin/main` (migrate -> API -> web). Verify: public `GET /categories` unchanged (all new nodes thin); `?sparse=1` shows all 154, including `ticari-mekan` with 6 groups;
   a vendor can pick `kafe-restoran > banket`; `roomType=CLINIC` returns 200; `/admin/categories` shows the five room types in the form.
4. The scene-schema remap ships with the same or an earlier release (it needs no DB); M9 changes ship on their own branch afterwards.
Rollback: HIDDEN a category; the M2/M3 inverses for unreferenced rows; the enum values stay. Content (products) for the new leaves is a separate track (CV2-16 importers), never part of this release.

## 10. Step split with acceptance
| Step | Content | Size | Acceptance |
|---|---|---|---|
| 1 | Remap of existing keys (6.1 first block, existing slugs only), `kitchen` namespace, tests, consumer checks, proxy manifest regeneration | S | scene-schema, API and web unit tests green; `capture-categories.spec` and `proxy-import.spec` green; M9 sees non-null slugs for the rows in 6.1 |
| 2 | M1 RoomType migration, schema, api-client, i18n tr/en web+mobile, admin form constant, generator enum | S | S1-S6 green; `?roomType=GYM` 200 on a scratch DB; admin form shows 18 chips; AI vocabulary unchanged |
| 3 | Frozen tree, generator, M2, M3 widening, four data files, overlay module, gate union, controller, runner | M | section 8 all green; second `migrate deploy` run changes nothing; runner A/B/C pass; gating tests pass; no existing frozen file changed |
| 4 | New capture keys, slug mappings for the 24 rows, Step-0 support keys, registry/catalog tests, parity test across frozen files | S | every mapped slug exists in a frozen tree file; no root fallback for a leaf-capable key; M9 handoff table (section 7) matches the registry |
| 5 | Mobile `CategoryFilters` third chip row for depth-2 leaves; web `CatalogSheet` branch check from `ticari-mekan`; Playwright smoke with seeded products in 2 thin leaves | S | a seeded leaf with 2 cards appears under its sector and root; a leaf with 1 card does not; mobile filter reaches the leaf |
| 6 | Live rollout (section 9) | owner go | rehearsal prints GO; post-deploy checks pass |
| 7 | M9 changes in `renoda-m9` (section 7) | theirs | M9 owner's tests |
Order: 1 and 2 can run in parallel; 3 after 2 (same release as 2); 4 after 3 (needs the frozen tree for the parity test); 5 after 3; 6 after 1-5; 7 after 4.
Reviewers per step: architect (spec and generalised generator), code, API/security for steps 2-3 (migrations, admin enum, public tree), web/editor for 5.

## 11. Out of scope
Ceiling types and fixture snapping to a grid (separate spec); content (products and assets) for the new leaves; professional `kahve-makinesi`, projector, signage, acoustic panel, fire extinguisher,
electrical panel, pallet, workbench (Tier C); opening-bound shutters; standard-height snapping for sockets; a school sector group; vendor-facing sector filters.

## 12. Open items
1. Importer price bands in 2.2 are indicative; the owner edits them in the frozen JSON before step 3 (they only affect generated seed products).
2. Live category count and any admin-created slugs under the new names are confirmed in rollout step 1 (the spec assumes the main chain).
3. If the owner prefers `banket` under `oturma-grubu`, change one row (parent, sort, room types); nothing else moves.
