# M8-20 — Catalogue categories for captured types

Status: open (architect-reviewed; owner decisions 2026-10-13). Branch `feature/mobile-m8` (main merged, `9f406dd`), worktree
`~/projects/keyif-mobile-m8`.

**Read first:**
- [M8-00-plan.md](M8-00-plan.md), decision 3: a scanned item can be **replaced with a catalogue product of the same
  kind**;
- [M8-03-taxonomy-constants.md](M8-03-taxonomy-constants.md): the capture key registry
  (`packages/scene-schema/src/taxonomy/`);
- the owner decisions below.

**Rules:**
- no new dependencies;
- **API e2e only the isolated way** (DB `keyif_mobile_e2e`, Redis db 5, `docs/ops/mobile.md`). Applying migrations
  to `keyif_mobile_e2e` is allowed; **never** run a migration or the seed against the dev DB `keyif_mobile`, and do
  not run the seed at all (it writes to the shared bucket);
- write the migration file only; the owner applies it to dev;
- never start servers; no browser e2e;
- `/tmp/keyif-m8-20-*` paths;
- no `.expo` symlink or `.gitignore` edits;
- do not edit `M8-qa-status.md`;
- do not commit.

## Owner decisions (2026-10-13)
1. Categories for every captured type that can be replaced. White goods and the air conditioner first, then (all
   approved) the missing furniture, bathroom, heating and utilities, and the "other" group.
2. Freezer → the refrigerator category; freestanding cooker (`appliances.range`) → the oven category. No separate
   categories for them.

## Today (verified)
- **Prisma `Category`:** `{ id (uuid7, text), parentId, name, nameEn, slug (unique), depth 0..2, sortOrder, status }`.
  `CategoryPlacementRule { categoryId, defaultAnchor, defaultFixture, allowedAnchors }` (admin A22) exists. Neither
  dev nor seed has any placement rule row today.
- **Seed:** `seed/catalog.json` (`categories[]`, `parentSlug`, `sortOrder`) and `CATEGORY_NAME_EN` in
  `apps/api/prisma/seed/catalog.ts` ≈ 305, upserted by slug (`seedCategories` ≈ 315). PR #19 added `yapi-elemanlari`
  (with `kapi`, `pencere`, `duvar-kagidi`, `perde`), `spot`, `led-serit` and `set`.
- **Environments drift:** the dev DB has 24 categories and **none** of PR #19's eight, because it was never re-seeded.
  `migrations/20261006190000_category_name_en` is the precedent for taxonomy data in a migration.
- **Admin:** `admin-categories.controller.ts` creates/edits categories (no `nameEn` on create);
  `admin-placement.controller.ts` edits placement rules.
- **Editor replace mode (PR #19):** `CatalogSheet` in replace mode filters by `category` slug and `anchorType`.
- **Registry:** `CAPTURE_REGISTRY` in `taxonomy/registry.ts` ("no catalogue slugs" there by design).

## Design

### 1. Category tree (slugs, TR, EN, parent, sort)
Existing categories keep their slug, name and order. New ones (◆), plus PR #19's eight re-asserted (◇) so every
environment has them:

| Parent | Slug | TR | EN | sort |
|---|---|---|---|---|
| — | ◇ `yapi-elemanlari` | Yapı Elemanları | Building Elements | 3 |
| `yapi-elemanlari` | ◇ `kapi`, ◇ `pencere`, ◇ `duvar-kagidi`, ◇ `perde` | (as seed) | (as seed) | 0–3 |
| `yapi-elemanlari` | ◆ `stor` | Stor | Blinds | 4 |
| `yapi-elemanlari` | ◆ `kornis` | Korniş | Curtain Rods | 5 |
| `aydinlatma` | ◇ `spot`, ◇ `led-serit` | (as seed) | (as seed) | 4–5 |
| `aydinlatma` | ◆ `plafonyer` | Plafonyer | Ceiling Lights | 6 |
| `aydinlatma` | ◆ `ray-spot` | Ray Spot | Track Lights | 7 |
| `mobilya` | ◇ `set` | Set | Sets | 4 |
| `oturma-grubu` | ◆ `puf` | Puf | Poufs | 3 |
| `oturma-grubu` | ◆ `tabure` | Tabure ve Bar Taburesi | Stools & Bar Stools | 4 |
| `depolama` | ◆ `tv-unitesi` | TV Ünitesi | TV Units | 1 |
| `depolama` | ◆ `konsol-dresuar` | Konsol ve Dresuar | Sideboards & Consoles | 2 |
| `depolama` | ◆ `sifonyer` | Şifonyer | Chests of Drawers | 3 |
| `depolama` | ◆ `vitrin` | Vitrin | Display Cabinets | 4 |
| `depolama` | ◆ `ayakkabilik-portmanto` | Ayakkabılık ve Portmanto | Shoe Cabinets & Coat Racks | 5 |
| `mobilya` | ◆ `calisma-odasi` | Çalışma Odası | Home Office | 5 |
| `calisma-odasi` | ◆ `calisma-masasi` | Çalışma Masası | Desks | 0 |
| `calisma-odasi` | ◆ `calisma-koltugu` | Çalışma Koltuğu | Office Chairs | 1 |
| `mobilya` | ◆ `cocuk-odasi` | Çocuk Odası | Kids' Room | 6 |
| `cocuk-odasi` | ◆ `cocuk-karyolasi` | Çocuk Karyolası | Kids' Beds | 0 |
| `cocuk-odasi` | ◆ `ranza` | Ranza | Bunk Beds | 1 |
| `cocuk-odasi` | ◆ `besik` | Beşik | Cribs | 2 |
| `dekorasyon` | ◆ `bitki` | Bitki | Plants | 3 |
| — | ◆ `beyaz-esya` | Beyaz Eşya | Home Appliances | 4 |
| `beyaz-esya` | ◆ `buzdolabi` | Buzdolabı | Refrigerators | 0 |
| `beyaz-esya` | ◆ `firin` | Fırın | Ovens | 1 |
| `beyaz-esya` | ◆ `ocak` | Ocak | Hobs | 2 |
| `beyaz-esya` | ◆ `davlumbaz` | Davlumbaz | Range Hoods | 3 |
| `beyaz-esya` | ◆ `bulasik-makinesi` | Bulaşık Makinesi | Dishwashers | 4 |
| `beyaz-esya` | ◆ `camasir-makinesi` | Çamaşır Makinesi | Washing Machines | 5 |
| `beyaz-esya` | ◆ `kurutma-makinesi` | Kurutma Makinesi | Tumble Dryers | 6 |
| `beyaz-esya` | ◆ `mikrodalga` | Mikrodalga Fırın | Microwaves | 7 |
| `beyaz-esya` | ◆ `su-sebili` | Su Sebili | Water Dispensers | 8 |
| — | ◆ `iklimlendirme` | İklimlendirme | Heating & Cooling | 5 |
| `iklimlendirme` | ◆ `klima` | Klima | Air Conditioners | 0 |
| `iklimlendirme` | ◆ `petek` | Petek | Radiators | 1 |
| `iklimlendirme` | ◆ `kombi` | Kombi | Combi Boilers | 2 |
| `iklimlendirme` | ◆ `termosifon` | Termosifon | Water Heaters | 3 |
| `iklimlendirme` | ◆ `tavan-vantilatoru` | Tavan Vantilatörü | Ceiling Fans | 4 |
| — | ◆ `banyo` | Banyo | Bathroom | 6 |
| `banyo` | ◆ `lavabo-dolabi` | Lavabo Dolabı | Vanity Units | 0 |
| `banyo` | ◆ `aynali-dolap` | Aynalı Dolap | Mirror Cabinets | 1 |
| `banyo` | ◆ `klozet` | Klozet | Toilets | 2 |
| `banyo` | ◆ `dusakabin` | Duşakabin | Shower Enclosures | 3 |
| `banyo` | ◆ `havlupan` | Havlupan | Towel Radiators | 4 |
| `banyo` | ◆ `batarya` | Batarya | Faucets | 5 |
| — | ◆ `elektronik` | Elektronik | Electronics | 7 |
| `elektronik` | ◆ `televizyon` | Televizyon | Televisions | 0 |

Note: the water dispenser sits under Home Appliances, not Heating & Cooling (it is an appliance). Depth never exceeds
2.

### 2. Placement rules (new categories only)
`CategoryPlacementRule` rows, `defaultFixture: NONE` unless stated. They come from the registry's anchors for the
mapped capture key:

| Slug | default | allowed |
|---|---|---|
| `buzdolabi`, `bulasik-makinesi`, `camasir-makinesi`, `su-sebili` | FLOOR | FLOOR |
| `firin` | FLOOR | FLOOR, WALL |
| `ocak` | SURFACE | SURFACE |
| `davlumbaz` | WALL | WALL, CEILING |
| `kurutma-makinesi` | FLOOR | FLOOR, SURFACE |
| `mikrodalga` | SURFACE | SURFACE, WALL |
| `klima` | WALL | WALL, CEILING, FLOOR |
| `petek`, `kombi`, `termosifon`, `havlupan`, `aynali-dolap` | WALL | WALL |
| `tavan-vantilatoru` | CEILING | CEILING |
| `lavabo-dolabi`, `klozet` | FLOOR | FLOOR, WALL |
| `dusakabin` | FLOOR | FLOOR |
| `batarya` | SURFACE | SURFACE, WALL |
| `plafonyer` | CEILING | CEILING (fixture `CHANDELIER`) |
| `ray-spot` | CEILING | CEILING (fixture `SPOT`) |
| `stor` | WALL | WALL |
| `kornis` | WALL | WALL, CEILING |
| `televizyon` | WALL | WALL, SURFACE |
| `bitki` | FLOOR | FLOOR, SURFACE |
| furniture rows (`puf` … `besik`) | FLOOR | FLOOR (`ayakkabilik-portmanto`: FLOOR, WALL) |

Rows are inserted only when absent (never overwrite an admin edit).

### 3. How environments get them: one guarded data migration
`apps/api/prisma/migrations/2026101315xxxx_capture_categories/migration.sql`, timestamped after the newest migration:
- `INSERT … ON CONFLICT ("slug") DO NOTHING` for every row in §1, parents first; ids `gen_random_uuid()::text`
  (precedent: `20260930120100_vendor_members`); `depth` from the parent; `status` ACTIVE.
- **Never updates or deletes** an existing category (admins may have renamed or hidden one). Only `name_en` is
  filled where it is NULL for the slugs in §1.
- A parent that exists under a different parent is left as it is; children are attached to the parent **by slug**,
  whatever its id.
- Placement rules: `INSERT … SELECT … WHERE NOT EXISTS`.
- The SQL must be idempotent: running its statements twice changes nothing (test it).
- The seed (`seed/catalog.json`, `CATEGORY_NAME_EN`) gains the same rows so a fresh seed matches the migration.

### 4. Capture key → category mapping (`packages/scene-schema/src/taxonomy/catalog.ts`, new)
A frozen `CAPTURE_CATEGORY_SLUG: Record<captureKey, slug>` and
`catalogCategoryForCaptureKey(key): string | undefined`, which walks up the parent keys (`a.b.c` → `a.b` → `a`) until
a mapped key is found. Opening and surface roles map only where listed. `unknown` maps to nothing.

| Capture keys | Slug |
|---|---|
| `seating.sofa`, `seating.corner_sofa`, `seating.sofa_bed` | `kanepe` |
| `seating.armchair`, `seating.recliner` | `koltuk` |
| `seating.lounge_chair` | `berjer` |
| `seating.chair` | `sandalye` |
| `seating.stool`, `seating.bar_stool` | `tabure` |
| `seating.pouf` | `puf` |
| `seating` (parent), `seating.bench` | `oturma-grubu` |
| `tables.dining`, `tables.bar` | `yemek-masasi` |
| `tables.coffee`, `tables.side` | `sehpa` |
| `tables.console`, `storage.sideboard` | `konsol-dresuar` |
| `tables` | `masa-sandalye` |
| `storage.bookcase`, `storage.shelf`, `storage.wall_shelf` | `kitaplik` |
| `storage.tv_unit`, `storage.wall_unit` | `tv-unitesi` |
| `storage.chest_of_drawers` | `sifonyer` |
| `storage.display_cabinet` | `vitrin` |
| `storage.wardrobe`, `storage.built_in_wardrobe` | `gardirop` |
| `storage`, `storage.cabinet` | `depolama` |
| `beds.bed`, `beds.base`, `beds.headboard` | `yatak` |
| `beds.nightstand` | `komodin` |
| `beds`, `beds.dressing_table` | `yatak-odasi` |
| `appliances.refrigerator`, `appliances.freezer` | `buzdolabi` |
| `appliances.oven`, `appliances.range` | `firin` |
| `appliances.hob` | `ocak` |
| `appliances.range_hood` | `davlumbaz` |
| `appliances.dishwasher` | `bulasik-makinesi` |
| `appliances.washing_machine` | `camasir-makinesi` |
| `appliances.dryer` | `kurutma-makinesi` |
| `appliances.microwave` | `mikrodalga` |
| `utilities.water_dispenser` | `su-sebili` |
| `appliances` | `beyaz-esya` |
| `climate.air_conditioner` | `klima` |
| `climate.radiator` | `petek` |
| `climate.combi_boiler` | `kombi` |
| `climate.water_heater` | `termosifon` |
| `climate.ceiling_fan` | `tavan-vantilatoru` |
| `climate` | `iklimlendirme` |
| `lighting.chandelier`, `lighting.pendant` | `avize-sarkit` |
| `lighting.ceiling` | `plafonyer` |
| `lighting.spotlight` | `spot` |
| `lighting.track` | `ray-spot` |
| `lighting.led_strip` | `led-serit` |
| `lighting.floor_lamp` | `lambader` |
| `lighting.table_lamp` | `masa-lambasi` |
| `lighting.wall_sconce` | `duvar-aplik` |
| `lighting` | `aydinlatma` |
| `bathroom.vanity_unit`, `bathroom.basin`, `bathroom.tall_cabinet` | `lavabo-dolabi` |
| `bathroom.mirror_cabinet` | `aynali-dolap` |
| `bathroom.toilet` | `klozet` |
| `bathroom.shower_enclosure`, `bathroom.shower_tray` | `dusakabin` |
| `bathroom.towel_rail` | `havlupan` |
| `bathroom.faucet`, `bathroom.shower_set` | `batarya` |
| `bathroom` | `banyo` |
| `textiles.curtain` | `perde` |
| `textiles.blind` | `stor` |
| `textiles.curtain_rod` | `kornis` |
| `textiles.rug`, `textiles.runner` | `hali` |
| `decor.wall_art` | `tablo` |
| `decor.mirror` | `ayna` |
| `decor.plant` | `bitki` |
| `decor` | `dekorasyon` |
| `electronics.television` | `televizyon` |
| `electronics` | `elektronik` |
| `entrance.coat_rack`, `entrance.shoe_cabinet`, `entrance.hall_unit` | `ayakkabilik-portmanto` |
| `office.desk` | `calisma-masasi` |
| `office.chair` | `calisma-koltugu` |
| `office` | `calisma-odasi` |
| `kids.bed` | `cocuk-karyolasi` |
| `kids.bunk_bed` | `ranza` |
| `kids.crib` | `besik` |
| `kids` | `cocuk-odasi` |
| `openings.door`, `openings.entrance_door`, `openings.glass_door`, `openings.sliding_door`, `openings.balcony_door` | `kapi` |
| `openings.window`, `openings.roof_window` | `pencere` |
| `surfaces.wall.wallpaper` | `duvar-kagidi` |

Unmapped on purpose (no catalogue product replaces them): kitchen units, structures, utilities other than the water
dispenser, the AC outdoor unit, fireplace, space heater and fan, textiles cushion/throw, small decor, small
appliances, speakers/computers/projectors, intercom, outdoor, other surfaces, `unknown`. Parent fallbacks still apply
where a parent is mapped (e.g. `decor.vase` → `dekorasyon`, `kids.changing_unit` → `cocuk-odasi`).

Export from `@keyif/scene-schema`. No consumer changes in this task (M8-12 uses it for replace).

## Tests
- **scene-schema (vitest):**
  - every mapped key is a live registry key; every mapped slug is in a frozen `CAPTURE_CATEGORY_SLUGS` list;
  - parent fallback (`storage.cabinet` → `depolama`, `decor.vase` → `dekorasyon`), `unknown` → undefined,
    unmapped structure → undefined;
  - every non-structure, non-surface live key with a `P` role resolves to some slug (or is in an explicit
    "not replaceable" allow-list in the test).
- **API:**
  - a unit test reads `seed/catalog.json` and asserts it contains every slug in `CAPTURE_CATEGORY_SLUGS`, with
    parents before children, depth ≤ 2, and an English name for each new slug;
  - isolated e2e (the migration is applied to `keyif_mobile_e2e` by the harness): every slug exists with the right
    parent and depth; placement rules exist for §2; running the migration SQL's statements a second time (in a
    transaction) changes no row count; an admin-renamed category keeps its name (rename one, re-run, check).
- Existing category, catalogue and admin e2e keep passing.

## Verify
- Build `@keyif/scene-schema` first.
- API: lint, typecheck, the whole isolated e2e (apply pending migrations to `keyif_mobile_e2e` only, no seed),
  `api-client check` (expected clean: no DTO change).
- Mobile and web: typecheck and their unit tests (shared package changed).

Write `docs/tasks/mobile/M8-20-verification.md` with the exact dev-DB command for the owner (not run):
`pnpm --filter @keyif/api exec prisma migrate deploy`, and how to check the result (category count and one tree
query).

## Architect review (must follow; overrides anything above)

**Corrections to "Today (verified)"**
1. Admin create **does** accept `nameEn` (`admin-categories.controller.ts` ≈ 21–26, 170). Admins can change a slug
   (PATCH ≈ 181), so the mapping's slugs are a soft contract (see 20).
2. `seedCategories` (`seed/catalog.ts` ≈ 314–341) is an upsert whose `update` overwrites name, parent, depth and
   sortOrder: a re-seed undoes admin edits. That is today's behaviour; "never overwrite" applies to the migration only.
3. The e2e harness does **not** apply migrations (`test/global-setup.ts`). A fresh environment is drop →
   `migrate deploy` → `seed` (`docs/ops/mobile.md` ≈ 96–98, 111), so the migration runs on an **empty** `categories`
   table there (and in the shadow DB). The e2e bullets below are rewritten accordingly.
4. The dev counts (24 categories, no placement rows) were checked by the orchestrator read-only; the seed has no
   placement rows.
5. Placement rules are read only by the moderation `placement_ok` check (`admin-product-moderation.service.ts` ≈ 95)
   and the A22 page (`admin-placement.controller.ts` ≈ 73–80). The editor never reads them.

**Migration**
6. Children: `INSERT … SELECT … FROM categories p WHERE p.slug = '<parent>' AND p.depth < 2 ON CONFLICT ("slug") DO
   NOTHING`, with `depth = p.depth + 1`. A missing parent skips the row silently (expected on a fresh DB, where the
   seed's parents arrive later); a depth-2 parent is skipped instead of creating depth 3. Do not re-assert the seed's
   own 24.
7. Because of 3 and 6, **the seed also creates the §2 placement rules** (create only, `update: {}`). Seed and
   migration write the same rows (slug, TR, EN, parent, sort, rule) from the tables in this spec; an API unit test
   checks they match.
8. Ids `gen_random_uuid()::text` (precedent `20260930120100_vendor_members`); explicit `status = 'ACTIVE'`.
9. Fixed sortOrder values (checked against `catalog.json`); an admin sibling with the same value only falls back to the
   name tie-break (`categories.controller.ts` ≈ 32). No tree cache.
10. Name it `20261013150000_capture_categories`. Never edit it after the owner applies it (checksum). Data only, no
    schema drift, no `BEGIN`/`COMMIT` in the file.
11. Side effects that are fine: new parents are non-leaves, so `assertLeafCategory` (`vendor-products.controller.ts`
    ≈ 484–487) stays valid for existing products; a HIDDEN existing parent hides the new children
    (`categories.controller.ts` ≈ 41–44).

**Tree / depth**
12. **Leaf, not depth 2.** Moderation flags every product in a depth-1 leaf (`category_ok = c.depth = 2`,
    `admin-product-moderation.service.ts` ≈ 94), and the A22 rule picker and proxy-mesh picker list only `depth === 2`
    (`AdminPlacementPage.tsx` ≈ 164, `AdminProxyMeshesPage.tsx` ≈ 300). Every leaf under `beyaz-esya`, `iklimlendirme`,
    `banyo`, `elektronik`, plus `stor`, `kornis`, `plafonyer`, `ray-spot`, `bitki` and PR #19's `spot`, `kapi` etc. is
    depth 1. Minimal fix here: `category_ok` = "has no children"; both web filters = "no category has it as
    `parentId`".
13. Names and slugs are fine; `set` is re-asserted only, nothing maps to it.

**Placement rules**
14. All values are valid enums and every default is in its allowed list (`admin-placement.controller.ts` ≈ 127).
    `davlumbaz` CEILING differs from the registry (WALL only): keep it (island hoods) and note it.
15. SURFACE needs a host scene item (`parentItemId`), or the editor blocks it (`scene-engine/src/validation.ts`
    ≈ 261–271). A captured countertop is not an item, so `ocak`, `batarya` and `mikrodalga` products cannot sit on it
    until M8-12 decides hosting. Keep the rules; record this as an M8-12 input.

**Mapping**
16. Every key and slug in the table exists or is new.
17. **The parent walk must be stoppable.** Type it `Record<string, string | null>`; an explicit `null` stops the walk.
    Add `null` for the "unmapped on purpose" keys under mapped parents: `climate.ac_outdoor_unit`, `climate.fireplace`,
    `climate.heater`, `climate.fan`, `appliances.small`, `electronics.speaker`, `electronics.computer`,
    `electronics.projector`; `bathroom.bathtub` per the owner decision below.
18. Normalise with `resolveCaptureKey` first (aliases such as `tv_unit`, `hob`, `spotlight`, `painting_frame`,
    `potted_plant`, and deprecated keys; `taxonomy/index.ts` ≈ 71–80), then walk `captureKeyAncestors` (≈ 64–68), not a
    string split.
19. Openings and surfaces: mapping only; replacing them is out of scope until M8-12.
20. No API exposure needed (shared scene-schema constant, no DTO change). M8-12 inputs:
    - slug renamed or missing → no category filter, match on anchor only;
    - `CatalogSheet` locks only to a **root** (`lockedRoot` searches roots, `CatalogSheet.tsx` ≈ 41–47);
    - the API takes one `anchorType` (`product-query.dto.ts` ≈ 87), so a WALL-captured microwave would hide SURFACE
      products: filter by the object's `effectiveAnchor` only when the category rule allows it.

**Tests**
21. scene-schema: the "resolves or allow-listed" check covers the `item` **and** `fixture` roles; every `null` key is a
    live key; an alias resolves (`tv_unit` → `tv-unitesi`); `climate.fan` → undefined.
22. API unit test: `catalog.json` and the seed rule list match the spec tables (slug, parent, computed depth ≤ 2, EN
    name, default within allowed).
23. e2e (isolated; the harness applies pending migrations to `keyif_mobile_e2e` only, no seed): run the migration SQL
    a second time and assert both tables' row counts are unchanged; rename a category, re-run, the name survives;
    delete a placement rule, re-run, it comes back; after 12, a product in a depth-1 leaf (e.g. `klima` where its
    parents exist) passes `category_ok`. The e2e DB is already seeded, so the migration's parents exist there.

## Owner decisions after the review (2026-10-13; override anything above)
3. **Bathtub:** new category `kuvet` (TR "Küvet", EN "Bathtubs") under `banyo`, sort 6; rule FLOOR / [FLOOR];
   `bathroom.bathtub` → `kuvet`.
4. **Small items stay not replaceable:** `null` entries (architect item 17) for the space heater, fan, speaker,
   computer, projector, small appliance, AC outdoor unit and fireplace.
5. **Admin slug changes:** no guard in this task. Record a later admin task: warn when changing the slug of a category
   that `CAPTURE_CATEGORY_SLUG` uses. M8-12 falls back to no category filter (architect item 20).
