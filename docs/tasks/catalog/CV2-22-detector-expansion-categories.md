# CV2-22 — Catalogue categories for the detector expansion (65 -> 100 classes): Ticari Mekan, Müzik, bedding leaves and the capture-key work

Status: SPEC rev 3.1 (2026-11-10). Rev 1 + architect review (12 required items, optional items) + re-review (N1-N5) + M9 additions (`M9-1e-class-map-step0.md`, commit 6675d074 of
`renoda-m9`) + the CV2-24 bedding leaves folded in; resolution table in section 13. Docs only. Base `origin/main` c4bd444f.
ClickUp: z8tj1hpghk (one tree for everything). Pattern: `CV2-16a-taxonomy.md` (W0a/W0b split, frozen JSON, generator, overlays, gating).
Inputs: `DETECTOR-CLASSES-03-expansion-plan.md` (keyif-detector-folds), `CV2-02-category-tree.md`, `CV2-24-bedding-guests.md` (wt-24, owner-approved),
`packages/scene-schema/src/taxonomy/{registry,catalog}.ts`, `renoda-m9/apps/mobile/src/capture/detectorClasses.ts`.
Ceiling types (grid tile, baffle, exposed, coffered, sloped) are NOT here: one separate spec.

## 0. Decisions in force (owner, 2026-11-10)
1. **No display fridge** (`display_fridge` dropped; detector total 65 + 20 + 15 = 100).
2. **Each business sector gets its own branch**, all under the new root `ticari-mekan`: root (depth 0) -> sector group (depth 1) -> leaf (depth 2).
   Generic items (vitrin, cam-bolme, sofas) stay in existing roots unless clearly sector-specific.
3. **Five new room types** `HOSPITALITY`, `GYM`, `CLINIC`, `SCHOOL`, `WAREHOUSE`, appended after `RETAIL`.
4. **All optional categories now:** `evrak-dolabi`, root `muzik` + `piyano` + `muzik-aletleri`, `kepenk`. All new categories are gated (invisible until >= 2 ACTIVE cards).
5. **Capture-key remap done** (section 6).
6. **Match vs replace (owner):** `kitchen.*` and small decor (`decor.sculpture`, `decor.candle`) get catalogue slugs **for M9 suggestions only**. Editor replace
   ("Değiştir") for them stays OFF. Section 6.1 splits the two tables.
7. Architect: `lavabo` is widened to WALL (M3); `kitchen.bar_counter` matches `tezgah` (not `banko-kasa`).
8. **Bedding leaves (CV2-24, owner-approved):** `yastik`, `yorgan-nevresim`, `yatak-ortusu`, `battaniye` are created here, flat under `dekorasyon` next to `kirlent`
   (sort 10-13), SURFACE-only, carries false, gated. The soft-host rule change for beds / kids' beds / sofas stays a **separate migration owned by CV2-24**
   (`catalog_soft_host_v2`, section 4.5). `textiles.throw` maps to `battaniye`.

## 1. Verified facts (origin/main c4bd444f)
| Fact | Where |
|---|---|
| Admin `MAX_DEPTH = 2` (depth 0..2); tree, roll-up, room-type tags and `withoutThinGated` walk real parent/child links, so depth 2 works | `admin-categories.controller.ts:15,168`, `categories.controller.ts` |
| A **leaf is a category without children** (never "depth 2") | CV2-02 decision 6 |
| No depth-2 row exists today. The CV2-16a generator accepts only roots as parents, only FLOOR/WALL/CEILING anchors, and requires every leaf to carry rule data | `genCatalogCv216Tree.ts:24,35,87-100` |
| Tree on main: 113 (CV2-02) + `kirlent` (under `dekorasyon`, sort 9, SURFACE+FLOOR) + `mutfak-modulu` (HIDDEN, reserved for CV3 templates) + 15 (CV2-16a) = **130 categories, 18 roots**; `tasarim-uygulamalari` (sort 17) is the last root | migrations `20261022101000`, `20261024090000`, `20261030120100`, `20261102120100` |
| **Live counts are assumed from this chain (130 categories, 18 roots), not read.** The "242" quoted earlier is the seed product selection (CV2-05a2: 245 -> 242). Every number below is base + delta; the rollout scripts read the live base | this spec |
| Newest migration on main: `20261109120000_opening_slide_mode`. **M13 (`20261107120000_catalog_soft_host`) is already live** (deployed 2026-11-10: main 7e86d9a3, then c4bd444f; live has 69 migrations finished). The W0a pre phase asserts that name in `_prisma_migrations`; checks still use explicit name sets, not "last by name" (an older-named migration sorts before newer ones) | `ops/m13-deploy.sh` header, owner/coordinator report |
| `CategoriesController.withoutThinGated` is recursive; `?sparse=1` returns everything. A gated node with `productCount < 2`, or whose children were all dropped, is removed | `categories.controller.ts:117-130` |
| `CV216_GATED_SLUGS` = root + 14 leaves, pinned (`cv216-overlays.test.ts` asserts size 15); `cv216-overlays.ts` embeds 100 KB of base tables | `cv216-overlays.ts:297` |
| Rule columns: `default_anchor`, `default_fixture`, `allowed_anchors`, `carries_items`, `accepts_recessed`, `default_recess_depth`, `soft_host_guests`, `soft_host_seat_fraction` (CHECKs: default anchor in allowed, fraction 0.05..0.95) | `schema.prisma` |
| **A Prisma client cannot read an enum value it does not know.** An API image older than the `RoomType` change fails `GET /categories` as soon as one row holds `HOSPITALITY` | Prisma behaviour; `CV2-16a` section 4 (inverse before an older image) |
| `RoomType` (13 values) is used by `categories.room_types`, `?roomType=`, DTO enums, api-client, web/mobile i18n `roomType.*`, `AdminCategoriesPage.ROOM_TYPES`; the AI vocabulary `ROOM_TYPES` is a `satisfies readonly RoomType[]` subset (compiles unchanged) | grep |
| `catalogCategoryForCaptureKey` (editor replace, proxy picker, `convertProxyMeshes`) and a null/absent slug = "no catalogue product replaces this" (the `NOT_REPLACEABLE` list in `catalog.test.ts` documents every item/fixture key without a slug) | `catalog.ts`, `EditorShell.tsx:102,312` |
| M9 maps a detector class to a **capture key**; native fuses a detection into a cluster only when `entry.anchors.first != "SURFACE"` (`RoomDetector.swift:259`); the ray reaches walls, floor and ceiling only | `M9-1e-class-map-step0.md`, `SurfacePlacement.swift` |
| The M9 match uses the slug and all descendants as candidates; `null` -> `NO_CATEGORY` | `M9-1b-match-spec.md` |
| `taxonomy.test.ts` pins 160 draft rows (parsed from `M8-03-taxonomy-draft.md` section 2), 17 parents (`addedParents`) and `CAPTURE_KEYS.length === 178` | `taxonomy.test.ts:13-48` |
| `markKeysJSON` falls back to quick keys when the encoded JSON exceeds 65,536; `detectorClasses.test.ts` asserts `detectorClassesJSON < 65536` | `markDefaults.ts:20`, `detectorClasses.test.ts:25` |
| Mobile `CategoryFilters` shows root chips plus one child row only; a depth-2 leaf is reachable through its sector chip (the filter includes descendants) | `CategoryFilters.tsx` |
| The importable ABO manifest (`docs/tasks/catalog/assets/abo-mapped.json`, 7,515 rows, 46 slugs) has 0 products for `supurge`, `guvenlik-dedektor`, `mutfak-dolabi`, `kucuk-ev-aleti`, `monitor`, `bilgisayar-yazici`, `batarya`, `lavabo`, `evye`, `ses-sistemi`; it has `kutu-sepet` 42, `vazo-obje` 67, `kirlent` 222, `yazi-tahtasi` 4, `vitrin` 7 (manifest, not the live DB) | assets |

## 2. The tree (frozen in `apps/api/prisma/seed/catalog-cv222-tree-v1.json`)
28 new categories: 2 roots (`ticari-mekan`, `muzik`), 6 sector groups, 20 leaves (9 under the groups, 2 under `muzik`, 9 in existing roots: 5 detector leaves + 4 bedding leaves).
Placement rules: 20 (leaves only). **Base + delta: categories C -> C + 28, roots 18 -> 20, rules R -> R + 20, `RoomType` labels 13 -> 18** (on the assumed main chain 130 -> 158).
Rows are created ACTIVE and gated (4.4). Room types are authored on leaves only (non-empty); groups and roots carry `{}` and report the effective union.
Fixture NONE unless noted; `accepts_recessed` false and `default_recess_depth` NULL everywhere. Importer price bands are **deferred** (detector leaves: first import wave; the bedding bands stay in
CV2-24's own importer defaults); `seed-import-defaults-cv222.json` and a sources overlay are not created here.

### 2.1 New roots and sector groups
| Slug | TR / EN | Parent | Depth | Sort | Why here |
|---|---|---|---|---|---|
| `ticari-mekan` | Ticari Mekan / Commercial Spaces | root | 0 | 18 | one branch for every business sector (owner) |
| `karsilama-banko` | Banko ve Karşılama / Counters & Reception | `ticari-mekan` | 1 | 0 | a counter exists in every sector; one detector class maps to one slug, so it needs a cross-sector group |
| `kafe-restoran` | Kafe ve Restoran / Café & Restaurant | `ticari-mekan` | 1 | 1 | hospitality |
| `magaza-perakende` | Mağaza ve Perakende / Retail & Stores | `ticari-mekan` | 1 | 2 | retail |
| `spor-salonu` | Spor Salonu / Gym & Fitness | `ticari-mekan` | 1 | 3 | gym |
| `klinik-bakim` | Klinik ve Bakım / Clinic & Salon Care | `ticari-mekan` | 1 | 4 | dental, hairdresser, barber, beauty, spa, exam rooms |
| `depo-lojistik` | Depo ve Lojistik / Warehouse & Logistics | `ticari-mekan` | 1 | 5 | warehouse, back of house |
| `muzik` | Müzik / Music | root | 0 | 19 | no existing root fits; products need a licensed source (CV2-16 track) |
No `okul` group: no school-specific class exists (lockers, chairs, desks, whiteboards, pianos stay generic and are tagged SCHOOL). A group exists only with its first leaf.

### 2.2 New leaves
| Slug | TR / EN | Parent (depth) | Sort | Anchors default / allowed | carries | Soft host | Room types | Fixture | Justification |
|---|---|---|---|---|---|---|---|---|---|
| `banko-kasa` | Banko ve Kasa / Counters & Checkouts | `karsilama-banko` (2) | 0 | FLOOR / FLOOR | **true** | - | HOSPITALITY, RETAIL, CLINIC, GYM, OFFICE | NONE | class `counter` |
| `banket` | Banket / Banquettes | `kafe-restoran` (2) | 0 | FLOOR / FLOOR | false | `kirlent`, 0.45 | HOSPITALITY, DINING | NONE | fixed booth/wall seating, almost only café/restaurant/hotel. Alternative `oturma-grubu`: one-row change |
| `magaza-rafi` | Mağaza Rafı / Retail Shelving | `magaza-perakende` (2) | 0 | FLOOR / FLOOR, WALL | **true** | - | RETAIL | NONE | gondola, wall rail, pegboard; home shelves stay `kitaplik` / `duvar-rafi` |
| `manken` | Manken / Mannequins | `magaza-perakende` (2) | 1 | FLOOR / FLOOR | false | - | RETAIL | NONE | |
| `kardiyo-aleti` | Kardiyo Aleti / Cardio Machines | `spor-salonu` (2) | 0 | FLOOR / FLOOR | false | - | GYM | NONE | treadmill, bike, elliptical, rower |
| `guc-aleti` | Güç ve Ağırlık Aleti / Strength Machines | `spor-salonu` (2) | 1 | FLOOR / FLOOR | false | - | GYM | NONE | stack machines, racks, benches, dumbbell racks |
| `tedavi-koltugu` | Muayene ve Bakım Koltuğu / Treatment Chairs | `klinik-bakim` (2) | 0 | FLOOR / FLOOR | false | - | CLINIC | NONE | dental, salon, barber, exam chairs |
| `tedavi-yatagi` | Muayene ve Masaj Yatağı / Treatment Beds | `klinik-bakim` (2) | 1 | FLOOR / FLOOR | false | - | CLINIC | NONE | exam couches, massage and beauty beds |
| `palet-rafi` | Palet Rafı / Pallet Racking | `depo-lojistik` (2) | 0 | FLOOR / FLOOR | false | - | WAREHOUSE | NONE | stretch (16e0) fits |
| `piyano` | Piyano / Pianos | `muzik` (1) | 0 | FLOOR / FLOOR | **true** | - | LIVING, SCHOOL, HOSPITALITY | NONE | |
| `muzik-aletleri` | Müzik Aletleri / Musical Instruments | `muzik` (1) | 1 | FLOOR / FLOOR | false | - | LIVING, SCHOOL, KIDS, STUDY | NONE | guitar, drum kit, cello, harp |
| `priz-anahtar` | Priz ve Anahtar / Sockets & Switches | `yapi-elemanlari` (1) | 6 | WALL / WALL | false | - | all 18 | NONE | building electrics (like `kornis`), not consumer Electronics. Room types kept explicit (an empty tag set matches no `?roomType=` filter) |
| `kepenk` | Kepenk ve Panjur / Roller Shutters | `yapi-elemanlari` (1) | 5 | WALL / WALL | false | - | RETAIL, WAREHOUSE, HOSPITALITY | NONE | WALL object only; opening-bound shutters need an `OpeningProductType` extension (out of scope) |
| `evrak-dolabi` | Evrak Dolabı / Filing Cabinets | `ofis` (1) | 2 | FLOOR / FLOOR | **true** | - | OFFICE, STUDY, SCHOOL, CLINIC | NONE | `dolap` would dilute the M9 candidate set |
| `soyunma-dolabi` | Soyunma Dolabı / Lockers | `depolama` (1) | 7 | FLOOR / FLOOR | false (tall) | - | GYM, SCHOOL, OFFICE, CLINIC, WAREHOUSE | NONE | multi-sector, stays in Depolama |
| `yuksek-tavan-armaturu` | Yüksek Tavan Armatürü / High-Bay Lights | `aydinlatma` (1) | 10 | CEILING / CEILING | false | - | GYM, WAREHOUSE, SCHOOL, RETAIL | **PENDANT** | the lighting shortcut and fixture engine key off `aydinlatma` |
| `yastik` | Yastık / Pillows | `dekorasyon` (1) | 10 | **SURFACE** / SURFACE | false | - | BEDROOM, KIDS, HOSPITALITY | NONE | CV2-24: bed guest (`parentItemId` = the bed); a pillow on the floor is a `kirlent` |
| `yorgan-nevresim` | Yorgan ve Nevresim / Duvets & Duvet Covers | `dekorasyon` (1) | 11 | SURFACE / SURFACE | false | - | BEDROOM, KIDS, HOSPITALITY | NONE | CV2-24 |
| `yatak-ortusu` | Yatak Örtüsü ve Pike / Bedspreads & Quilts | `dekorasyon` (1) | 12 | SURFACE / SURFACE | false | - | BEDROOM, KIDS, HOSPITALITY | NONE | CV2-24 |
| `battaniye` | Battaniye ve Şal / Blankets & Throws | `dekorasyon` (1) | 13 | SURFACE / SURFACE | false | - | LIVING, BEDROOM, KIDS, HOSPITALITY | NONE | CV2-24 |
Existing-root sort orders continue the maxima (`yapi-elemanlari` 0-3 used, so `kepenk` 5, `priz-anahtar` 6; `aydinlatma` 0-9; `depolama` 0-6; `ofis` 0-1; `dekorasyon` 0-9 with `kirlent` 9); the generator checks
sibling uniqueness among frozen rows, the W0b preflight checks it against live siblings. The four bedding leaves are not soft hosts and not importable from ABO/SAM (no source); their roles overlay row (CV2-24 section 2.1)
is `role: object`, `mounts: ['surface']`, `defaultMount: 'surface'`, `originRules.surface['renoda-fixture'] = 'bottom-centre'` (the frozen leaf carries an optional `originRules`; other leaves keep the CV2-16 precedent,
all three legacy sources `null`). HOSPITALITY is included because M1 is live before W0b.

### 2.3 Classes that reuse an existing category (no new row)
`window` -> `pencere`; `roller_blind` -> `stor`; `desk` -> `calisma-masasi`; `office_chair` -> `calisma-koltugu`; `monitor` -> `monitor`; `computer_case`, `printer` ->
`bilgisayar-yazici`; `whiteboard` -> `yazi-tahtasi`; `nightstand` -> `komodin`; `side_table` -> `yan-sehpa`; `sideboard` -> `konsol-dresuar`; `worktop` -> `tezgah`; `faucet` -> `batarya`;
`towel_radiator` -> `havlupan`; `vase` -> `vazo-obje`; `speaker` -> `ses-sistemi`; `display_case` -> `vitrin`; `coffee_machine` -> `kucuk-ev-aleti`; `glass_partition` -> `cam-bolme`.
M9 Step-0 classes (existing leaves, no new rows; section 6.3): `box`, `trash_can` -> `kutu-sepet` (under `dekorasyon`; FLOOR / FLOOR, SURFACE; carries false; all room types except OUTDOOR;
42 ABO items); `vacuum_cleaner`, `robot_vacuum` -> `supurge` (under `beyaz-esya`; FLOOR / FLOOR; LIVING, HALLWAY, LAUNDRY; 0 items); `security_camera`, `smoke_detector` ->
`guvenlik-dedektor` (under `elektronik`; CEILING / CEILING, WALL; HALLWAY, OFFICE, RETAIL, KITCHEN; 0 items); `kitchen_units` -> `mutfak-dolabi` (under `mutfak`; FLOOR / FLOOR, WALL; carries true;
accepts recessed; KITCHEN, LAUNDRY; 0 items). These four leaves are not gated; they appear as soon as they hold products. **`mutfak-modulu` (HIDDEN, reserved for CV3 templates) is never a target.**

### 2.4 Placement-rule changes on existing leaves (M3)
`bilgisayar-yazici`: allowed {SURFACE} -> {SURFACE, FLOOR} (a tower stands on the floor); `lavabo`: allowed {SURFACE} -> {SURFACE, WALL} (a wall-hung basin; the `bathroom.basin` key is WALL-first).
Defaults stay SURFACE. Importer pins keep `bilgisayar-yazici` and `lavabo` mounts `["surface"]` (the pinned tables are not edited).

## 3. Room types: migration M1 (own file, release W0a)
`20261110120000_catalog_cv222_room_types`: `SET LOCAL lock_timeout = '10s';` then `ALTER TYPE "RoomType" ADD VALUE IF NOT EXISTS 'HOSPITALITY';` ... `'GYM'`, `'CLINIC'`, `'SCHOOL'`, `'WAREHOUSE'`
(appended in that order, after `RETAIL`; `effective()` orders tags by `Object.values(RoomType)`). Nothing in the file uses the new values (PostgreSQL forbids that in the same transaction); M2 is a separate
release anyway (section 9).
**INVERSE / rollback order:** enum values cannot be dropped and stay harmlessly. Before any API image older than W0a is deployed, **no row may hold a new value**: run the W0b inverse (4.2) first
(it deletes the new leaves, so none does), then redeploy the older image. M1 alone is safe with the older image **only while no `categories` row holds a new value**; check `SELECT slug FROM categories WHERE room_types::text ~ '(HOSPITALITY|GYM|CLINIC|SCHOOL|WAREHOUSE)';` returns no row before any older image is deployed.
Code in the W0a PR: `schema.prisma` enum (S4), api-client regeneration, DTO enums follow Prisma, `AdminCategoriesPage.ROOM_TYPES`, tr/en `roomType.*` in web and mobile (Kafe/Restoran, Spor salonu, Klinik/Bakım,
Okul, Depo), `RoomTypeSchema` in the generators. Deliberately unchanged: `ai/propose/vocabulary.ts` `ROOM_TYPES`. **Note:** the AI candidate query filters by the room's own type from that 13-value list; once the new
leaves hold cards, their OFFICE/RETAIL/STUDY/KIDS/LIVING/BEDROOM tags (for example `banko-kasa`, `evrak-dolabi`, `piyano`, the bedding leaves) widen the AI candidate set for those rooms. Intended; AI quality is checked in step 5.
Mobile room templates keep their own keys.
**Accepted behaviour (tag leak):** the tree endpoint computes a node's effective room types from all its non-HIDDEN descendants *before* `withoutThinGated` drops thin gated leaves. A visible ancestor therefore
shows the tags of its thin new leaves (for example `yapi-elemanlari` shows GYM/SCHOOL/CLINIC/WAREHOUSE/HOSPITALITY from `priz-anahtar` and `kepenk`) while the leaf itself is invisible. This only affects tag
chips/filters on already-visible ancestors, is harmless, and is kept (no controller change). The W0b post check therefore compares the public tree with `roomTypes` stripped and asserts the tag additions exactly (9.2).

## 4. Tree migration M2, widening M3 and data files (release W0b; frozen files and generators land in W0a)

### 4.1 Frozen input and generators
- `apps/api/prisma/seed/catalog-cv222-tree-v1.json` (schemaVersion 1, revision `cv2-22-tree-1`): the 28 rows; per leaf `leaf` data {role `object`, anchors (default = first), `defaultFixture`
  in {NONE, PENDANT, LED_STRIP, PANEL, LINEAR}, `carriesItems`, `softHost {guests, seatFraction} | null`, optional `originRules`}; roots and groups have `leaf: null`. **No `existingLeafRules` and no price fields**
  (the widening is M3, prices are deferred). Soft-host `guests` are validated against the leaf slugs of `catalog-v2-tree.json` plus `kirlent` (created by migration `20261024090000`, not in that JSON) plus the
  frozen bedding leaves.
- **`genCatalogCv216Tree.ts` is not touched.** New `apps/api/prisma/scripts/genCatalogCv222Tree.ts`, copied from it, with these differences (each has a unit test): **anchors may be FLOOR, WALL, CEILING or SURFACE**
  (bedding leaves); the allowed existing parents are the five roots `yapi-elemanlari`, `ofis`, `depolama`, `aydinlatma`, **`dekorasyon`** (root preflight list); parents may also be frozen roots or frozen groups (a group =
  frozen row with `leaf: null` whose parent is a frozen root); depth computed and <= 2; a leaf is never a parent; a group has >= 1 leaf; a root has >= 1 child; rule columns include `carries_items`,
  `soft_host_guests`, `soft_host_seat_fraction`; the `RoomType` list has 18 values; sibling `sortOrder` unique; default anchor = first allowed; every leaf has non-empty room types.
- Outputs from the one file (byte-compared): the M2 migration, `packages/catalog-manifest/data/category-roles-cv222.json`, `canonical-leaves-cv222.json` (20) and `catalog-gated-cv222.json` (the 8 root/group slugs +
  20 leaves = 28 gated slugs).
- **New `apps/api/prisma/scripts/genCatalogCv222Widening.ts`** (`genCategoryMountWidening.ts` is not touched) from frozen `seed/catalog-cv222-widening-v1.json`: two rows, `bilgisayar-yazici` append FLOOR and `lavabo`
  append WALL, **append-anchor semantics like the precedent** (`catalog_mount_widening`): the UPDATE `array_append`s only `WHERE allowed_anchors @> pre AND allowed_anchors <@ pre AND default_anchor = frozen default`
  (an admin-changed rule is kept with a NOTICE), `--|` inverse `array_remove` with the mirrored guard.

### 4.2 M2 `20261110120100_catalog_cv222_tree` (W0b), one `DO $$` block, fail closed, idempotent
Header "Generated ... Do not edit.", `SET LOCAL lock_timeout = '10s';`.
1. **Preflight** (`RAISE EXCEPTION 'catalog_cv222_tree: ...'`):
   - the five existing parents `yapi-elemanlari`, `ofis`, `depolama`, `aydinlatma`, `dekorasyon` exist, `parent_id IS NULL` **and `depth = 0`**;
   - `RoomType` holds the five new values (`enum_range`);
   - every frozen slug is absent or sits under exactly its frozen parent (existing `ticari-mekan`, `muzik`, `kepenk`, `yastik`... elsewhere stops the release);
   - **no new frozen root or group has a child outside the frozen set** (an admin-created sibling under `ticari-mekan`, a sector group or `muzik` stops the release: review by hand first);
   - no frozen leaf has children; a bedding leaf's `sort_order` does not collide with a live sibling under `dekorasyon` (NOTICE, not a stop: ordering only).
2. Insert roots, groups, leaves in that order (`INSERT ... SELECT ... FROM categories p WHERE p.slug = <parent> ON CONFLICT (slug) DO NOTHING`; depth = parent + 1; status ACTIVE). Existing rows (including a HIDDEN
   pre-existing frozen slug) are never rewritten.
3. Rules for the 20 leaves (`ON CONFLICT (category_id) DO NOTHING`); an existing rule differing in any column is kept with a NOTICE.
4. **Postcondition:** every frozen slug exists under its frozen parent at the frozen depth (status is not checked, so a HIDDEN pre-existing row passes), every leaf has a rule, no group/root has one, else
   `RAISE EXCEPTION`; final NOTICE with the counts.
5. No product, field, proxy template, design or room row is touched. A second run changes nothing.
6. **INVERSE** (`--|`, one transaction, operator): delete the 20 rules, then leaves, groups, roots, each only while no product, category field, proxy template, `catalog_*` provenance row or child references it; a kept
   category keeps its rule and its ancestors. **If CV2-24's `catalog_soft_host_v2` is applied, its inverse runs first** (it names the bedding leaves as guests). Preferred live undo: none (thin = invisible) or `status = 'HIDDEN'`.
7. **Rollback tests** (runner C): an admin-created leaf with products under `ticari-mekan` -> inverse keeps it, its group and the root; a pre-existing HIDDEN frozen slug -> M2 and postcondition pass, inverse keeps it
   when referenced.

### 4.3 M3 `20261110120200_catalog_cv222_widening` (W0b): the generated widening of 4.1 (`bilgisayar-yazici` + FLOOR, `lavabo` + WALL).
**Names and order:** `20261110120000` < `20261110120100` < `20261110120200`, all later than main's newest `20261109120000_opening_slide_mode`. At merge time the PR renames them if main has moved
(S5 forbids touching any directory that exists on the base). The rollout scripts pin these exact names.

### 4.4 Overlays, gate list, controller
- `packages/catalog-manifest/src/cv222-overlays.ts` (subpath `./cv222-overlays`, sha pins for the three `*-cv222.json`): `mergedRoles(base)` = pinned + cv216 + cv222 (`overlay_redefines_pinned` on a repeat),
  `mergedCanonicalLeaves()` (+20). **`cv216-overlays.ts`, its pins and tests stay byte-identical.**
- **New `packages/catalog-manifest/src/catalog-gated.ts`** (subpath `./catalog-gated`): `CATALOG_GATED_SLUGS = CV216_GATED_SLUGS ∪ CV222_GATED_SLUGS` (15 + 28 = 43) and `CATALOG_MIN_VISIBLE = CV216_MIN_VISIBLE`.
  `CategoriesController` imports from it; `withoutThinGated` is unchanged and recursive, so groups and the root disappear when their leaves are thin. `dekorasyon` itself is not gated. **Accepted behaviour:** thin gated leaves still contribute their room types to the effective tags of visible ancestors (the roll-up of tags runs before `withoutThinGated`); see section 3 and the W0b post check.
- `?sparse=1` returns the new nodes (vendors and admins can file products; the vendor form already follows the actual depth).
- **Replace onto a thin gated leaf** (any gated slug, CV2-16a leaves included: the fallback uses the sparse tree's parent links, not the CV2-22 list; unit-tested for both): `CatalogSheet`'s `branch` falls back to the nearest ancestor that is in the loaded tree (via the sparse tree's parent links) when the leaf is not in the public tree, instead of an empty
  state; a leaf that appears later (>= 2 cards) is used directly. Mobile `CategoryFilters` gets a third chip row for depth-2 leaves.
- `seed/catalog.json`, `catalog-v2-tree.json`, `catalog-cv216-tree-v1.json` and every existing migration are not edited. The dev seed does not create the new rows; dev/CI databases get them from the chain.

### 4.5 Coordination with CV2-24 (bedding)
CV2-24 owns `catalog_soft_host_v2` (its own generator, frozen file, migration, seed merge): it widens the soft-host guests of `yatak`, `cocuk-karyolasi`, sofas and armchairs to include the four bedding leaves, with the
fraction unchanged. It deploys **after W0b** (the leaves must exist; its generator and migration fail closed with `RAISE EXCEPTION` when a guest leaf is missing, like `catalog_kirlent_leaf`; no NOTICE-and-skip) and its timestamp sorts after M3. The W0b script's pinned migration
set is exactly {M2, M3}; the CV2-24 release has its own set. CV2-24 section 2.2 ("fold into CV2-22") is satisfied by this section; its fallback file is not needed. CV2-24 keeps its importer price defaults and its
`textiles.throw` mapping is section 6.2 here.

## 5. Where the code changes (files)
- **W0a PR:** `schema.prisma`; M1; `seed/catalog-cv222-tree-v1.json`, `seed/catalog-cv222-widening-v1.json`; both generators; `catalog-manifest` data files, `cv222-overlays.ts`, `catalog-gated.ts`, `cv222-data.ts`,
  `generate-seed-data.mjs` (embeds `CV222_*`, not in `SEED_DATA`); `categories.controller.ts`; api-client; web/mobile i18n; `AdminCategoriesPage.tsx`; `CatalogSheet` fallback; mobile `CategoryFilters`; tests.
- **W0b PR:** M2 and M3 SQL (generated), runner `apps/api/test/run-catalog-cv222-taxonomy.cjs`.
- **Scene-schema PRs (steps 1 and 4):** `taxonomy/registry.ts`, `taxonomy/catalog.ts`, `taxonomy.test.ts`, `catalog.test.ts`, the key appendix (6.3), `capture-categories.spec.ts`, proxy manifest.

## 6. Capture keys (`packages/scene-schema/src/taxonomy/{registry,catalog}.ts`)

### 6.1 Two tables: editor replace vs M9 match (owner decision 6)
- `CAPTURE_CATEGORY_SLUG` + `catalogCategoryForCaptureKey` stay the **editor** table (replace flow, proxy picker, `convertProxyMeshes`). An absent or null slug means "not replaceable" (the `NOT_REPLACEABLE`
  list in `catalog.test.ts`).
- **New `MATCH_ONLY_CATEGORY_SLUG` (frozen, in `catalog.ts`) + `matchCategoryForCaptureKey(key, tables?)`**: walk the candidates `[canonical, ...ancestors]` **level by level from the key outward**; at each level `k`
  check `MATCH_ONLY_CATEGORY_SLUG[k]` first, then `CAPTURE_CATEGORY_SLUG[k]` (a null stops, as today); the first hit wins. So a key's own editor entry beats a match-only entry of its namespace, and a match-only entry
  on the key itself beats the editor entry of the same key. The optional `tables` argument lets the unit test inject synthetic tables. **M9 must call `matchCategoryForCaptureKey` and never the editor function; `EditorShell`, `proxyPicker` and `convertProxyMeshes` keep the editor function.**
- Tests: (0) **unit cases for the walk:** `beds.headboard` (match-only and own editor entry at the same level -> `yatak-basligi`); a synthetic key with its own editor entry under a match-only namespace (for example
  `kitchen.foo` with an editor entry `x` under match-only `kitchen` -> `x`, not `mutfak`); a key with neither entry under a match-only namespace -> the namespace's match slug; a null editor entry stops the walk; (a) a snapshot of `catalogCategoryForCaptureKey` for every registry key equals today's except the explicit step-1/step-4 edits; (b) `matchCategoryForCaptureKey(k)` equals the editor slug for every key not in
  `MATCH_ONLY_CATEGORY_SLUG`; (c) no `kitchen.*`, `textiles.cushion` or `decor.sculpture` / `decor.candle` entry is added to `CAPTURE_CATEGORY_SLUG`.

**`MATCH_ONLY_CATEGORY_SLUG` entries (step 1, existing slugs):**
| Key | Match slug | Why not editor |
|---|---|---|
| `kitchen` (namespace) | `mutfak` | owner decision 6 |
| `kitchen.base_cabinet`, `kitchen.wall_cabinet`, `kitchen.tall_cabinet`, `kitchen.island` | `mutfak-dolabi` | owner decision 6 (kitchens are CV3 modules) |
| `kitchen.countertop`, `kitchen.bar_counter` | `tezgah` (bar counter matches `tezgah`, not `banko-kasa`) | same; **anchor exception:** `kitchen.countertop` is SURFACE, `tezgah` is FLOOR |
| `kitchen.sink` | `evye` | same |
| `textiles.cushion` | `kirlent` | stays in `NOT_REPLACEABLE` |
| `tables.side` | `yan-sehpa` | step 1 review: the editor keeps `sehpa` (live content); move to the editor table once `yan-sehpa` has products |
| `beds.dressing_table` | `makyaj-masasi` | step 1 review: the editor keeps `yatak-odasi`; move once `makyaj-masasi` has products |
| `decor.sculpture`, `decor.candle` | `vazo-obje` | owner decision 6. **Today they resolve to `dekorasyon` through the `decor` root fallback (so they are not in `NOT_REPLACEABLE`); this spec does not change that (section 12)** |
| `beds.headboard` | `yatak-basligi` | the editor keeps `yatak`: `yatak-basligi` is FLOOR-only after narrowing, the key is WALL (anchor exception) |
`electronics.projector` stays unmapped in both tables. (Step 1 ships 14 entries: the table above, namespace `kitchen` included.) (`textiles.throw` is in the editor table from step 4, 6.2.)

### 6.2 Editor-table changes
**Step 1** (existing slugs; every row passes the anchor test of 6.4 against today's rules). **Owner/coordinator decision (step 1 review):** `tables.side` stays `sehpa` and `beds.dressing_table` stays `yatak-odasi` in the
editor table, because live content sits there while `yan-sehpa` (0 products) and `makyaj-masasi` are empty; both leaves go into `MATCH_ONLY_CATEGORY_SLUG` (M9) instead. **Move them to the editor table once the importer fills those
leaves.** The 4 keys that go from null to an (empty) leaf (`climate.fan`, `appliances.small`, `electronics.speaker`, `electronics.computer`) are accepted: the replace list shows the empty leaf and "show all" remains.
**Replace note:** SURFACE-default keys (`electronics.computer`, `appliances.small`, `decor.vase`, ...) only get a replace list on floor or wall captures until the M3 widening, because the editor replace filters by the placement anchor.
| Key | Today | After | Note |
|---|---|---|---|
| `storage.wall_shelf` | `kitaplik` (WALL key vs FLOOR leaf) | `duvar-rafi` | |
| `storage.cabinet` | `depolama` (root) | `dolap` | |
| `decor.vase` | `dekorasyon` (root) | `vazo-obje` | |
| `decor.clock` | `dekorasyon` (root) | `duvar-saati` | |
| `climate.fan` | null | `vantilator` | removed from `NOT_REPLACEABLE` |
| `appliances.small` | null | `kucuk-ev-aleti` | removed from `NOT_REPLACEABLE` |
| `electronics.computer` | null | `bilgisayar-yazici` | removed from `NOT_REPLACEABLE`; the key stays "Computer / monitor" |
| `electronics.speaker` | null | `ses-sistemi` | removed from `NOT_REPLACEABLE` |
**Step 4** (after W0b is live, because the target rows or rule changes must exist): `bathroom.basin` -> `lavabo` (needs the M3 WALL widening, otherwise the replace list is empty), `office.filing_cabinet` ->
`evrak-dolabi`, `openings.shutter` -> `kepenk`, **`textiles.throw` -> `battaniye`** (CV2-24; SURFACE key, SURFACE-only leaf: passes 6.4), and every new key of 6.3.
**Exactly the `NOT_REPLACEABLE` entries removed (6):** `climate.fan`, `appliances.small`, `electronics.computer`, `electronics.speaker` (the CV2-02 section 9.1 "give null keys targets" list; the categories exist; the
replace list is empty until content arrives), `openings.shutter` (`kepenk` is opened by this spec) and `textiles.throw` (`battaniye`, CV2-24). The other 9.1 items (side, wall shelf, dressing table, basin, cabinet) are
corrections of existing wrong slugs, not list members. **Every other entry stays**, in particular all `kitchen.*`, `textiles.cushion`, `electronics.projector`, `climate.heater` / `fireplace` / `ac_outdoor_unit`, `outdoor.*`.
New `NOT_REPLACEABLE` member: the parent key `electrics` (null stop, no fallback). `beds.headboard` editor stays `yatak`.

### 6.3 Registry work: 25 new leaf keys and 8 new namespace parents (178 -> 211 keys)
`define(key, nameTr, nameEn, roleCode, anchors, options)`; `defaultAnchor = anchors[0]` and is what M9 fuses on (SURFACE-first keys never become live marks, section 7.2).
New **parents** (role, anchor union, editor slug of the parent; M9 match falls back to it only for a pure namespace key):
| Parent | TR / EN | Role | Anchors | Editor slug |
|---|---|---|---|---|
| `electrics` | Elektrik / Electrics | FX | WALL | null (in `NOT_REPLACEABLE`) |
| `music` | Müzik / Music | P | FLOOR | `muzik` |
| `service` | Servis / Service | P | FLOOR | `karsilama-banko` |
| `retail` | Mağaza / Retail | P | FLOOR, WALL | `magaza-perakende` |
| `fitness` | Spor / Fitness | P | FLOOR | `spor-salonu` |
| `clinic` | Klinik / Clinic | P | FLOOR | `klinik-bakim` |
| `warehouse` | Depo / Warehouse | P | FLOOR | `depo-lojistik` |
| `security` | Güvenlik / Security | FX | WALL, CEILING | `guvenlik-dedektor` |
Existing parent change: `office` anchors `[FLOOR]` -> `[FLOOR, WALL]` (union, whiteboard). (`partition` is **not** a namespace: the glass partition key is `decor.glass_partition`, next to `decor.room_divider`.)
New **leaf keys** (editor slug = M9 slug, set in step 4). No new key is needed for the bedding leaves (`textiles.throw` and `textiles.cushion` exist).
| Key | TR / EN | Code | Anchors | Slug |
|---|---|---|---|---|
| `electronics.monitor` | Monitör / Monitor | P | SURFACE | `monitor` (`electronics.computer` keeps "Bilgisayar" / "Computer / monitor"; **synonym `monitör` moves to the new key**) |
| `electronics.computer_case` | Bilgisayar kasası / PC case | P | FLOOR, SURFACE | `bilgisayar-yazici` |
| `electronics.printer` | Yazıcı / Printer | P | SURFACE, FLOOR | `bilgisayar-yazici` |
| `office.whiteboard` | Yazı tahtası / Whiteboard | P | WALL | `yazi-tahtasi` |
| `electrics.socket_switch` | Priz / anahtar / Socket or switch | FX | WALL | `priz-anahtar` |
| `music.piano` | Piyano / Piano | P | FLOOR | `piyano` |
| `music.instrument` | Müzik aleti / Instrument | P | FLOOR | `muzik-aletleri` |
| `service.counter` | Banko / Counter | P | FLOOR | `banko-kasa` |
| `seating.banquette` | Banket / Banquette | P | FLOOR | `banket` |
| `retail.display_shelving` | Mağaza rafı / Retail shelving | P | FLOOR, WALL | `magaza-rafi` |
| `retail.mannequin` | Manken / Mannequin | P | FLOOR | `manken` |
| `fitness.cardio` | Kardiyo aleti / Cardio machine | P | FLOOR | `kardiyo-aleti` (synonyms koşu bandı, bisiklet) |
| `fitness.strength` | Güç aleti / Strength machine | P | FLOOR | `guc-aleti` |
| `clinic.treatment_chair` | Muayene koltuğu / Treatment chair | P | FLOOR | `tedavi-koltugu` |
| `clinic.treatment_bed` | Muayene yatağı / Treatment bed | P | FLOOR | `tedavi-yatagi` |
| `warehouse.pallet_racking` | Palet rafı / Pallet racking | P | FLOOR | `palet-rafi` |
| `storage.locker` | Soyunma dolabı / Locker | P | FLOOR | `soyunma-dolabi` |
| `decor.glass_partition` | Cam bölme / Glass partition | P | FLOOR | `cam-bolme` |
| `lighting.high_bay` | Yüksek tavan armatürü / High-bay light | P, fixtureType PENDANT | CEILING | `yuksek-tavan-armaturu` |
| `decor.box` | Kutu / Box | P | FLOOR, SURFACE | `kutu-sepet` |
| `decor.waste_bin` | Çöp kutusu / Waste bin | P | FLOOR, SURFACE | `kutu-sepet` |
| `appliances.vacuum` | Süpürge / Vacuum cleaner | P | FLOOR | `supurge` |
| `appliances.robot_vacuum` | Robot süpürge / Robot vacuum | P | FLOOR | `supurge` |
| `security.camera` | Güvenlik kamerası / Security camera | FX | WALL, CEILING | `guvenlik-dedektor` |
| `security.smoke_detector` | Duman dedektörü / Smoke detector | FX | CEILING, WALL | `guvenlik-dedektor` |
Existing keys that already cover classes: `office.desk`, `office.chair`, `beds.nightstand`, `storage.sideboard`, `bathroom.faucet`, `bathroom.towel_rail`, `openings.window`, `textiles.blind`,
`storage.display_cabinet` (`vitrin`).
**Taxonomy test and pins:** `taxonomy.test.ts` reads the draft rows from `M8-03-taxonomy-draft.md` (unchanged, 160). The 25 new rows live in `docs/tasks/catalog/CV2-22-capture-keys.md` (created in step 4, same table
layout and cell order as the draft rows, the lighting row with the fixture cell) and the test reads **both** files: `draftKeys (160) + appendixKeys (25) + addedParents (17 + 8 = 25) + unknown`, `CAPTURE_KEYS.length 178 -> 211`.
`addedParents` gains the 8 parents with their role and first anchor. The changed `office` anchors and the moved synonym are asserted by name.
**Acceptance:** `markKeysJSON('tr'|'en')` and `detectorClassesJSON('tr'|'en')` stay <= 64 KiB (65,536, measured as the code measures it) with all 211 keys; `pickableCaptureKey` is true for all 25 leaf keys; **each new key gets a `null` entry in the editor baseline fixture (`packages/scene-schema/test-fixtures/catalog.baseline.ts`) before its step-4 editor mapping is added, so the baseline test keeps comparing every registry key**; **main's
`apps/mobile/src/capture/detectorClasses.test.ts` stays green** against main's unchanged `detectorClasses.ts`; the registry coverage test ("every live item/fixture is mapped or in `NOT_REPLACEABLE`") passes with the new
parents. Compatibility: an older mobile build reading a capture record with `fitness.cardio` resolves it to `unknown` (unknown namespace), which is harmless; capture is forward-only.
Changes land on main first; `renoda-m9` rebases (its worktree differs from main in 7 scene-schema files).

### 6.4 Anchor-parity test (so a remap never empties a replace list)
In `apps/api/src/catalog/capture-categories.spec.ts` (it already reads the dev seed): for every key in `CAPTURE_CATEGORY_SLUG` that targets a **leaf**, the key's default anchor must be in that leaf's frozen allowed anchors,
where the rule of a slug is **built by applying the frozen files in migration order, not by a union**: `category-placement-v1.json` (`20261024100000`) -> `category-mount-widening-v1.json` (`20261027200000`) ->
`category-mount-narrowing-v2.json` (`20261028150000`) -> `category-mount-widening-v3.json` (bulk, `20261031090000`) -> `catalog-cv216-tree-v1.json` (`20261102120100`) -> `catalog-cv222-tree-v1.json` (M2) ->
`catalog-cv222-widening-v1.json` (M3). Each file's semantics are replayed (placement sets, widening appends, narrowing replaces, tree files insert), so a later narrowing (`yatak-basligi`, `televizyon`) is not
undone by an earlier file. `mutfak-modulu` (no anchors, reserved) is skipped. A test replays the same chain and asserts its result equals the SQL-chain result on a scratch DB for the 20 + existing leaves used by the table. A second test checks
`MATCH_ONLY_CATEGORY_SLUG` the same way. **Explicit exception list** (each with a comment): editor table: `beds.headboard` -> `yatak`, `bathroom.shower_set` -> `batarya`, `openings.roof_window` -> `pencere` (existing
mismatches, unchanged by this spec); match table: `beds.headboard` -> `yatak-basligi`, `kitchen.countertop` -> `tezgah`. Every other mapping, including the new ones (`computer_case` FLOOR in `bilgisayar-yazici` after M3,
`bathroom.basin` WALL in `lavabo` after M3, `textiles.throw` SURFACE in `battaniye`), must pass. The same file also checks that every mapped slug exists in `seed/catalog.json` or a frozen tree file (CV2-16, CV2-22),
and that no match slug is `mutfak-modulu`.

## 7. M9 handoff (renoda-m9 owns this; NOT done here)

### 7.1 Class -> key -> slug (match table; the M9 map holds capture keys)
| Detector class(es) | Capture key | Match slug |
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
| counter | `service.counter` | `banko-kasa` (a `kitchen.bar_counter` mark matches `tezgah`) |
| display_shelving, mannequin | `retail.display_shelving`, `retail.mannequin` | `magaza-rafi`, `manken` |
| display_case, coffee_machine, glass_partition | `storage.display_cabinet`, `appliances.small`, `decor.glass_partition` | `vitrin`, `kucuk-ev-aleti`, `cam-bolme` |
| banquette, locker | `seating.banquette`, `storage.locker` | `banket`, `soyunma-dolabi` |
| cardio_machine, strength_machine | `fitness.cardio`, `fitness.strength` | `kardiyo-aleti`, `guc-aleti` |
| treatment_chair, treatment_bed | `clinic.treatment_chair`, `clinic.treatment_bed` | `tedavi-koltugu`, `tedavi-yatagi` |
| pallet_racking, roller_shutter, high_bay_light | `warehouse.pallet_racking`, `openings.shutter`, `lighting.high_bay` | `palet-rafi`, `kepenk`, `yuksek-tavan-armaturu` |
| (dropped) display_fridge | - | none; remove from the plan and the class list |
**Step-0 classes (M9 doc, existing leaves; the new keys of 6.3 replace the parent-key fallbacks of the M9 doc):**
| Class | Key now (M9 doc) | Key after | Match slug | Live mark? |
|---|---|---|---|---|
| kitchen_units | `kitchen.base_cabinet` | same | `mutfak-dolabi` (all four cabinet keys) | yes (FLOOR) |
| sink | `bathroom.basin` | same | `lavabo` after M3 (editor) | yes (WALL) |
| cushion | `textiles.cushion` | same | `kirlent` (match only) | no (SURFACE-first) |
| box | `decor` | `decor.box` | `kutu-sepet` | yes (FLOOR) |
| trash_can | `decor` | `decor.waste_bin` | `kutu-sepet` | yes (FLOOR) |
| vacuum_cleaner | `appliances` | `appliances.vacuum` | `supurge` | yes (FLOOR) |
| robot_vacuum | `appliances` | `appliances.robot_vacuum` | `supurge` | yes (FLOOR) |
| security_camera | `electronics` | `security.camera` | `guvenlik-dedektor` | yes (WALL) |
| smoke_detector | `electronics` | `security.smoke_detector` | `guvenlik-dedektor` | yes (CEILING) |
| decoration | `decor` | unchanged (no slug of its own) | `dekorasyon` | no |
| skirting_board, glass_door | `structure.skirting`, `openings.glass_door` | unchanged | none / `kapi` | label-only (G1) |
M9 must also: use `matchCategoryForCaptureKey` (section 6.1); keep one slug per class (room context may prefer `sifonyer` for a dresser, `evye` for a sink in a KITCHEN, `lavabo` in BATHROOM/WC;
that choice is an M9 match rule, not a catalogue change); treat an empty candidate set as abstain (new leaves have no products until the CV2-16 content track; the ABO manifest also has none for most appliance and
electronics slugs, section 1); set `DETECTOR_KEY_LIMITS` only where realistic counts differ (`lighting.high_bay`, `fitness.*`, `security.*`) and per-key mark sizes in `markDefaults.ts` for the new keys; decide a threshold
for the tiny `electrics.socket_switch` and `security.smoke_detector`. The detector team's `classes.json` is theirs; this spec fixes slugs. No detector class maps to the bedding leaves (pillows and blankets are
reached through the bed and `kirlent`; CV2-24 owns that flow).

### 7.2 Why SURFACE-first keys give no suggestions, and the fix
1. `RoomDetector.swift` (about line 259) fuses only when `entry.anchors.first != "SURFACE"`, and even without it the ray is intersected only with RoomPlan walls, floor and ceiling (`placementAllows`); there is no
   support surface (table top, shelf), so a SURFACE object's ray lands on the wall or floor behind it at the wrong height (M8-01b section 5; M9-1a-fixes A4: `small_appliance` had 15 detections and no cluster).
2. `defaultAnchor = allowedAnchors[0]` also drives editor placement and mark defaults: reordering anchors to please the detector would put tabletop items on the floor in the editor.
3. SURFACE-first keys today: `appliances.small`, `kitchen.sink`, `kitchen.countertop`, `textiles.cushion` / `throw`, `decor` (root), `decor.vase`, `decor.sculpture`, `decor.candle`, `bathroom.faucet`, `electronics.computer`,
   `electronics.monitor`, `electronics.printer` (and the `electronics` root). Of the 20 Tier A classes five stay without live marks (monitor, printer, worktop, faucet, vase); of Tier B, `coffee_machine`.
- **A (catalogue/registry side, in step 4):** truthful floor- or wall-first keys wherever the object really stands there: box, trash can, vacuum, robot vacuum, security camera, smoke detector, kitchen cabinets
  (the keys above). Do not reorder anchors of genuinely tabletop keys.
- **B1 (M9 side, size M):** "supported marks": for SURFACE-first keys ray-cast against the top faces of carrier objects M9 already has (RoomPlan table, storage, bed, sofa, detected clusters), place the mark with
  `anchor: SURFACE` and `parentItemId` (exists in the schema). Cushions are the best case (sofa/armchair/bed boxes plus the catalogue soft-host seat fractions: `kanepe` 0.5, `berjer` 0.44, `yatak` 0.45). The
  carrier list is already catalogue data (`carries_items` leaves); an optional constant `SURFACE_CARRIER_KEYS` in scene-schema, derived from those rules, avoids hardcoding it in M9.
- **B2 (M9 side, interim):** SURFACE-first detections become unplaced suggestions ("found 3 vases, find similar"); matching is by slug and crops, not anchor. Whether the crop recorder can keep crops without a placed
  object is for M9 to check. Rejected: a floor-ray fallback (wrong heights).
- Recommendation: A in this spec; B1 as an M9 track for cushion, small appliance, decoration, vase, faucet, monitor, printer, worktop; B2 only if the owner wants those classes visible sooner.

## 8. CI expectations (`apps/api/test/run-migration-chain.cjs`, S1..S6)
All counts are base + delta, computed by diff against the base ref's chain, never absolute.
- **S1** empty -> head (`migrate deploy`): M1 (W0a PR) / M1, M2, M3 (W0b PR) apply; categories +28, rules +20, roots 18 -> 20, `RoomType` labels 13 -> 18 in order, depth <= 2, every group has children, `dekorasyon` gains 4 children.
- **S2** base -> head (live path): the base ref's directories, then M1, M2, M3. Fixtures unchanged. **S2b** unaffected.
- **S3** row-level contract: no new guard; `test/fixtures/chain-head.sql` regenerated only if S3/S4 need the enum values.
- **S4** drift: `schema.prisma` `RoomType` equals the migrated enum; no other schema change.
- **S5** immutability: only new directories; no base migration, frozen file or pinned data file modified (`cv216-overlays.ts` and its pins byte-identical).
- **S6** data parity: `categories` and `category_placement_rules` of the S1 and S2 databases are identical by slug join (room types, depth, sort, `carries_items`, soft host, the two widened rules).
- **Regeneration test across the split:** in the **W0a PR** the test covers only the three data files (`*-cv222.json`) and asserts the M2/M3 directories **absent** (the SQL outputs are skipped by name); the **W0b PR** adds the byte-for-byte check of the generated M2 and M3 SQL and removes the "absent" assertion.
- **Unit:** both generators regenerate byte for byte (M2, M3 from W0b on; the three data files from W0a on); frozen-JSON schema, anchors incl. SURFACE, depth/leaf/group/guest rules, `dekorasyon` in the root preflight list; overlay pins and
  `overlay_redefines_pinned`; `CATALOG_GATED_SLUGS` = 15 + 28 with `CV216_GATED_SLUGS` unchanged at 15; controller gating (leaf with 0/1/2 cards; group and root vanish and reappear; `sparse=1`; HIDDEN wins;
  non-gated unchanged; a bedding leaf under the ungated `dekorasyon` hides and shows); anchor-parity and match-table tests (6.4); registry counts (211), appendix parity, parent role/anchor; `CatalogSheet`
  fallback; mobile third chip row.
- **Reviewed runner** `apps/api/test/run-catalog-cv222-taxonomy.cjs` (pattern of `run-catalog-cv216-taxonomy.cjs`): scratch DBs `cv222_<8 hex>` only; (A) chain counts; (B) clone of `keyif_catalog`, row-fingerprint diff before/after
  M1-M3 with changes limited to the new rows and the two widened rules; (C) rolled-back guards: a slug under another parent -> M2 raises; an unrelated child under `ticari-mekan` -> M2 raises; an admin-edited rule kept
  with NOTICE; inverse tests of 4.2 point 7. It never writes `keyif_catalog`, `keyif_catalog_e2e`, `keyif_mobile*` or `keyif_editor`.

## 9. Release and live rollout (owner go G-D1 per release; no push/PR/deploy without it)

### 9.1 Why two releases (as CV2-16a)
`deploy.sh` migrates, then restarts the API. M2 inserts rows whose `room_types` hold new enum values; an API image that does not know the values cannot read them. **W0a = M1 + all code (including the gate union
and controller) must be live before W0b = M2 + M3.** M1 alone is safe with the old image. Each release is its own PR to `main`; step 2 ships before step 3. CV2-24's `catalog_soft_host_v2` is a third release after W0b.

### 9.2 Scripts (pattern of `ops/m13-deploy.sh`)
Two scripts, `cv222-w0a-deploy.sh` and `cv222-w0b-deploy.sh`, siblings of `m13-deploy.sh` (kept with it in the ai-server tools directory, owner pane, `setsid nohup`, one `<expected-main-sha12>` argument, flock
lock files including the m13 and catalogue-gate locks, `set -uo pipefail`, evidence directory `~/cv222-w0x-deploy-<UTC>`, last line `CV222 W0a DEPLOY: OK|FAIL ...`). Same phases:
**pre** (read-only facts; named `pg_dump` with sha256 + TOC check; rehearsal on a restored `keyif_restore_rehearsal` by applying the exact migration SQL with an in-DB database-name guard, assertions, drop),
**deploy** (`infra/deploy.sh origin/main`, must print `deployed origin/main (<sha>)`), **post** (read-only checks against the rehearsal's expected values). A reviewed copy of each script is committed in the step-6 PR.
Common pre checks: checkout HEAD equals the recorded live sha, clean tree, `origin/main` equals the argument, `git diff` set contains no `infra/` or lockfile change beyond the allowed list and **the changed migration
directories equal exactly the pinned set**, no unfinished migration, no importer or catalogue run holding a lock, no active `asset-pipeline` / `room-capture` jobs, long transactions 0, postgres image kept as
`renoda/postgres:pre-app-<UTC>`. The "last migration by name" check is NOT used; post uses the name set and `finished_at`.

**W0a script** (migration set pinned: `20261110120000_catalog_cv222_room_types`):
- pre: `20261107120000_catalog_soft_host` is finished in `_prisma_migrations` (asserted by name; live had 69 migrations on 2026-11-10, N is read, not hard-coded); the pinned set is {M1} only; `pg_enum` labels of `RoomType` = the 13 current labels in order (13); the new name is absent; categories C, rules R, products P recorded; the public `GET /categories` body sha256 recorded.
- rehearsal: apply M1 on the restored copy -> `RoomType` = 18 labels, the first 13 unchanged and in order, then HOSPITALITY, GYM, CLINIC, SCHOOL, WAREHOUSE; categories, rules, products and the COUNTS line equal live; migrations N + 1.
- post: API/worker/web images at the target sha, health, `RoomType` 18, migrations N + 1 and the new name finished, categories C / rules R / products P unchanged, **the sha256 of the public `GET /categories` body equals
  the pre value** (M1 changes no tag), `GET /products?roomType=GYM` (and the other four new values) answers 200 with total 0 (the categories endpoint takes no `roomType`; the filter lives on `/products`), the admin categories form lists 18 chips (manual note).
**W0b script** (migration set pinned: `20261110120100_catalog_cv222_tree`, `20261110120200_catalog_cv222_widening`; runs only if W0a is live):
- pre: **the pre-rollback check above returns no row** (nothing holds a new value yet, so W0a can still be rolled back to the older image), W0a proof (`RoomType` = 18, the API image revision contains the W0a commit, `?roomType=GYM` answers 200); the public tree is captured twice (raw and with `roomTypes` stripped); none of the 28 slugs exists (or exists under its frozen parent: STOP and review); roots 18 (read), categories C,
  rules R; `dekorasyon` is a root at depth 0 and its current children are recorded (sorts); the `bilgisayar-yazici` rule is `{SURFACE}` and the `lavabo` rule is `{SURFACE}` (recorded); `?sparse=1` node count recorded.
- rehearsal: apply M2 then M3 on the restored copy: **categories C + 28, rules R + 20, roots 20**, `dekorasyon` +4 children (`yastik`, `yorgan-nevresim`, `yatak-ortusu`, `battaniye`, SURFACE / SURFACE, carries false), every frozen
  slug under its parent at the frozen depth, `bilgisayar-yazici` `{SURFACE}` -> `{SURFACE,FLOOR}` and `lavabo` `{SURFACE}` -> `{SURFACE,WALL}` (defaults unchanged), **0 other rows changed** (fingerprint `md5(to_jsonb(row))` per
  id over `categories` excluding the 28 new slugs, `category_placement_rules` excluding the 20 new and the 2 widened, and over `products`, `proxy_mesh_templates`, `product_surface_specs`, `product_opening_specs`), the M2 NOTICE
  counts match, a second run changes nothing.
- post: `migrate` container exited 0; migrations N' + 2 finished and both names present; categories/rules/fingerprints equal the rehearsal; **public tree compared with `roomTypes` stripped**: the node set, per-node
  `productCount`s and child order equal the pre capture (the sha256 of the stripped body is equal), so no new node is visible (the four bedding leaves included); **the `roomTypes` differences are exactly the expected tag
  additions**, computed by the script from the frozen file as (new leaf tags under that parent) minus (the parent's pre tags), and limited to `dekorasyon`, `yapi-elemanlari`, `ofis`, `depolama`, `aydinlatma` (on the main
  chain: `dekorasyon` +HOSPITALITY; `yapi-elemanlari` +HOSPITALITY, GYM, CLINIC, SCHOOL, WAREHOUSE; `ofis` +SCHOOL, CLINIC; `depolama` +GYM, SCHOOL, CLINIC, WAREHOUSE; `aydinlatma` +GYM, WAREHOUSE, SCHOOL); no other
  node changes tags; **all 28 new slugs are absent from the public tree and present in `?sparse=1`**; `?sparse=1` has C + 28 nodes and `ticari-mekan` with 6 groups; a vendor can pick `kafe-restoran > banket` and `dekorasyon > yastik`.
Rollback: W0b first (M2/M3 inverses for unreferenced rows, or HIDDEN; CV2-24's soft-host v2 inverse first if applied), then, only if needed, an older image; M1 stays. A failed deploy before the restart leaves the containers
unchanged (the script says so); a failed migrate is resolved only by the owner (`prisma migrate resolve --rolled-back`).
The scene-schema step-4 PR ships after W0b is live (it maps slugs that must exist). Content (products) for the new leaves is the CV2-16 / CV2-24 import track, never part of these releases.

## 10. Step split with acceptance
| Step | Content | Size | Acceptance |
|---|---|---|---|
| 1 | scene-schema: split tables (`MATCH_ONLY_CATEGORY_SLUG`, `matchCategoryForCaptureKey`), editor remap of 6.2 step 1 (8 keys after the review; side table and dressing table are match-only), `NOT_REPLACEABLE` removals (4 in this step), anchor-parity and match tests | S | scene-schema, API, web unit tests green; editor snapshot test shows only the 6.2 edits; M9 can call `matchCategoryForCaptureKey` |
| 2 | **W0a PR:** M1, schema, api-client, i18n (web+mobile), admin list, frozen JSON (28 rows, SURFACE anchors, `dekorasyon` parent) + both generators + 3 data files, `cv222-overlays.ts`, `catalog-gated.ts`, controller, `CatalogSheet` fallback, mobile third chip row; **then W0a rollout** | M | **section 8 S1-S6 green** (S1/S2 apply M1 only; S6 parity of categories and rules unchanged); data-file regeneration test with the M2/M3 directories asserted absent; `/products?roomType=GYM` validated by the DTO unit test and 200 on the live post check; W0a script prints OK |
| 3 | **W0b PR:** M2, M3, runner; **then W0b rollout** (after 2 is live) | S-M | section 8 S1-S6 all green with M2/M3 (S6 parity by slug join) and runner A/B/C; the M2/M3 byte-for-byte regeneration test; W0b script prints OK |
| 4 | scene-schema: 25 keys + 8 parents + appendix + parity test, step-4 editor/match mappings (`lavabo`, `evrak-dolabi`, `kepenk`, `textiles.throw` -> `battaniye`, new keys; 2 more `NOT_REPLACEABLE` removals), pins 211, size acceptance | S | 6.3 acceptance; every mapped slug exists in a frozen tree file; M9 handoff table matches the registry |
| 5 | Playwright smoke: seeded leaves with 1 and 2 cards (hidden / visible under sector, root and `dekorasyon`; fallback branch; mobile chip row); AI candidate-query check with new tags | S | the smoke passes on web 5274 / API 3101 |
| 6 | Write and review the two scripts, rehearsal evidence, owner go G-D1 per release | owner | script verdict lines OK |
| 7 | M9 changes in `renoda-m9` (section 7) | theirs | M9 tests |
| 8 | CV2-24 `catalog_soft_host_v2` + bedding generator (their spec), after step 3 is live | CV2-24 | their section 8 |
Order: 1 and 2 can run in parallel; 3 after 2 is live; 4 and 8 after 3 is live; 5 after 2/3; 6 wraps 2 and 3. Reviewers: architect (generalised generators, scripts), code, API/security for 2-3 (migrations, admin enum,
public tree), web/editor for 2 and 5.

## 11. Out of scope
Ceiling types and grid snapping (separate spec); content for the new leaves; importer price bands and source overlays; the soft-host v2 migration and bedding generator (CV2-24); professional `kahve-makinesi`,
projector, signage, acoustic panel, fire extinguisher, electrical panel, pallet, workbench (Tier C); opening-bound shutters; standard-height snapping for sockets; a school group; `SURFACE_CARRIER_KEYS` / B1 / B2 (M9 side).

## 12. Open items
1. Should `decor.sculpture` and `decor.candle` get explicit null stops so editor replace is truly off? Today they are replaceable via the `decor` -> `dekorasyon` root fallback (not in `NOT_REPLACEABLE`); this spec leaves
   that unchanged and only adds their M9 match slug.
2. `priz-anahtar` keeps explicit "all 18" room types (an empty tag set matches no `?roomType=` filter and CV2-02 requires non-empty leaf tags); say if you prefer `{}`.
3. Live category count and any admin-created slugs under the new names are read by the W0b pre phase (assumed 130 from the chain).
4. `banket` under `kafe-restoran` or `oturma-grubu` (one row). CV2-24's alternative (a `yatak-tekstili` group under `dekorasyon`) is not used: flat leaves keep the generator change small.

## 13. Architect review resolution (rev 1 -> rev 2)
| # | Item | Where |
|---|---|---|
| 1 | W0a/W0b split, M1 inverse order, step 2 before 3 | 3, 9.1, 10 |
| 2 | scripted rollout like `ops/m13-deploy.sh`, exact expected values; "no m13 file" removed | 9.2 |
| 3 | timestamps after main's newest, M1 < M2 < M3, names pinned | 4.3, 9.2 |
| 4 | base + delta counts, roots 18 -> 20 | 2, 8 |
| 5 | `lavabo` WALL in M3; anchor-parity test with exception list | 2.4, 6.4 |
| 6 | owner decision: match-only slugs, editor replace off; exact `NOT_REPLACEABLE` removals; headboard | 6.1, 6.2 |
| 7 | `kitchen.bar_counter` -> `tezgah` match only | 6.1 |
| 8 | registry parents, roles, anchors, appendix, counts, acceptance | 6.3 |
| 9 | new widening generator, append semantics, importer pins keep surface | 4.1, 2.4 |
| 10 | cv216 generator untouched, `existingLeafRules` dropped, guest source, PENDANT | 4.1 |
| 11 | preflight (no extra children, depth 0), rollback tests | 4.2 |
| 12 | `CATALOG_GATED_SLUGS` in `catalog-gated.ts`, cv216 byte-identical | 4.4 |
| opt | defer defaults overlay (taken); replace falls back to parent branch (taken); `priz-anahtar {}` (declined, 12.2); append after RETAIL (taken); AI candidate widening (noted, 3); older mobile builds -> `unknown` (noted, 6.3) | |
Re-review: N1 tag leak (3, 4.4, 9.2), N2 ordered rule replay (6.4), N3 level-by-level match walk (6.1), N4 M13 live (1, 9.2), N5 regeneration test split (8, 10). M9 additions: 2.3, 6.1-6.3, 7.1-7.2. CV2-24 bedding leaves (4 leaves, SURFACE anchors, `dekorasyon` preflight, `textiles.throw` -> `battaniye`, counts +28 / +20, W0b expectations): 0.8, 2, 4.1, 4.2, 4.5, 6.2, 9.2.
