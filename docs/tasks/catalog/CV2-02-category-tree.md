# CV2-02 — One category tree; editor tools become shortcuts into it

ClickUp: z8tj1hpghk (Katalog v2 → 1). Status: architect-reviewed (2026-10-22, APPROVE WITH CHANGES; changes folded in, see §12).
Base: `feature/catalog-v2` (main e1190a9 + 795b25a).

## 1. Goal (from the ClickUp task)

- One tree for everything: Oturma, Masa, Sandalye, Yatak Odası, Depolama, Aydınlatma, Tekstil ve Dekor,
  Beyaz Eşya, Elektronik, İklimlendirme, Banyo, Mutfak, Ofis, Bahçe/Balkon, Çocuk/Oyun, Yapı (kapı,
  pencere, korniş), Yüzey Malzemeleri (boya, parke, fayans, duvar kağıdı).
- The editor's "Dekorasyon" tool and style panels stop being separate data sources and become shortcuts
  that open the matching branch of the same tree.
- Every category is tagged with the room types it serves (13 types).
- Admin category management and the mobile catalogue show the same tree.
- Acceptance (whole Katalog v2): nothing selectable in the editor stays outside the catalogue.

This spec delivers the tree, the room-type tags and the shortcut mechanism. Floor/wall finishes become
products in CV2-03 (subtask 2) and doors/windows/curtains in CV2-04 (subtask 3); until then the floor,
wall, ceiling and openings panels keep their built-in options (§9).

## 2. Current state (verified on this branch)

- `Category` (`apps/api/prisma/schema.prisma:358`): `parentId`, `name`, `nameEn`, `slug @unique`,
  `depth` 0..2, `sortOrder`, `status` ACTIVE|HIDDEN. Admin enforces `MAX_DEPTH = 2`
  (`admin-categories.controller.ts:13`); delete only when empty, otherwise hide.
- Seed tree (`seed/catalog.json`): 32 categories, 4 roots (`mobilya`, `aydinlatma`, `dekorasyon`,
  `yapi-elemanlari`), furniture at depth 2 under `mobilya`. Products must sit on a leaf (seed loader
  check). English names come from the `CATEGORY_NAME_EN` map in `apps/api/prisma/seed/catalog.ts:323`.
  The seed upsert overwrites `name`, `parentId`, `depth`, `sortOrder` by slug; it never deletes.
- Deploy (`infra/deploy.sh`) runs migrations only; live (renoda.app) is seeded manually.
- `GET /categories` (public) returns the visible tree with rolled-up `productCount`.
  `GET /products?category=<slug>` includes descendants.
- Slugs used in code: `dekorasyon` (`EditorPage.tsx:28`, locks the decor sheet), `perde`
  (`heightRules.ts:11`), `aydinlatma` (`VendorProductEditPage.tsx:293`).
- Consumers of the tree: web `CatalogSheet`, `DiscoverPage`, `SearchBar`, vendor product form,
  admin categories page; mobile home chips (roots), search filters (roots + depth 1 flattened).
- **M8 (unpushed `feature/mobile-m8`)** grows the tree to 77 slugs with migration
  `20261013150000_capture_categories` (inserts by slug, `ON CONFLICT (slug) DO NOTHING`, parent looked up
  by slug, skipped when the parent is missing, at depth 2 or holds products) and
  `seed/category-placement.ts` (placement defaults by slug). Capture keys map to these slugs.

## 3. Decisions

1. **17 roots, categories at depth 1.** Furniture groups move up to the root (the owner's list has no
   "Mobilya"). Depth 2 stays available to admins; this spec creates none.
2. **Variants are not categories.** "2-seat / corner / sofa bed" etc. stay product attributes
   (later `CategoryField` select options or product variants, decided in CV2-05 with the importer).
   Keeps the ABO mapping and the seed gate at category level.
3. **Keep every existing and every M8 slug** except the retired group nodes (`mobilya`,
   `masa-sandalye`, `calisma-odasi`); only re-parent/rename. Existing products and URLs keep working;
   M8's capture-key map needs the remap in §9.1 at merge time. Where a root needs a word already used by a
   leaf, the root gets a plural slug (`masalar`, `sandalyeler`).
4. **Retire** `mobilya` and `masa-sandalye` (empty after the moves): delete when empty, else hide.
5. Room types: Prisma enum `RoomType`, column `categories.room_types RoomType[]` (default `{}`), authored
   on leaves. One definition everywhere: a category's *effective* tags = own ∪ ancestors' ∪
   descendants'; the tree reports them and `?roomType=` matches them. HIDDEN subtrees do not
   contribute to a visible ancestor's tags.
6. **A leaf is a category without children**, never "depth 2". Today three places hard-code `depth = 2`
   as "leaf" (`admin-product-moderation.service.ts:94`, `AdminPlacementPage.tsx:164`,
   `AdminProxyMeshesPage.tsx:300`); with leaves at depth 1 they would fail every product and empty the
   placement/proxy pickers. Fixed in CV2-02a.

## 4. The tree

Room type codes: LIVING, DINING, KITCHEN, BEDROOM, KIDS, BATHROOM, WC, HALLWAY, STUDY, LAUNDRY, OUTDOOR,
OFFICE, RETAIL (Turkish labels in §7). Origin: **main** = exists on main, **M8** = exists on M8 only,
**new**. "Move" lists the parent change on main/M8 DBs.

| Root (slug · tr · en) | Leaf slug · tr · en | Origin / move | Room types |
| --- | --- | --- | --- |
| `oturma-grubu` · Oturma · Seating | `kanepe` · Kanepe · Sofas | main | LIVING, OFFICE, RETAIL |
| (main; `mobilya` → root, renamed from "Oturma Grubu") | `koltuk` · Koltuk · Armchairs | main | LIVING, BEDROOM, OFFICE, RETAIL |
| | `berjer` · Berjer · Lounge Chairs | main | LIVING, BEDROOM |
| | `puf` · Puf ve Bench · Poufs & Benches | M8 | LIVING, BEDROOM, HALLWAY |
| | `moduler-kanepe` · Modüler Kanepe · Modular Sofas | new | LIVING, OFFICE, RETAIL |
| | `armut-koltuk` · Armut Koltuk · Bean Bags | new | LIVING, KIDS |
| | `set` · Oturma Takımı · Seating Sets | main; `mobilya` → `oturma-grubu`, renamed from "Set" | LIVING |
| `masalar` · Masa · Tables (new) | `yemek-masasi` · Yemek Masası · Dining Tables | main; `masa-sandalye` → | DINING, KITCHEN |
| | `sehpa` · Orta Sehpa · Coffee Tables | main; `masa-sandalye` →, renamed from "Sehpa" | LIVING, OFFICE |
| | `yan-sehpa` · Yan Sehpa · Side Tables | new | LIVING, BEDROOM |
| | `calisma-masasi` · Çalışma Masası · Desks | M8; `calisma-odasi` → | STUDY, OFFICE, KIDS |
| | `toplanti-masasi` · Toplantı Masası · Meeting Tables | new | OFFICE |
| | `bar-arabasi` · Bar Arabası · Bar Carts | new | LIVING, DINING |
| `sandalyeler` · Sandalye · Chairs (new) | `sandalye` · Yemek Sandalyesi · Dining Chairs | main; `masa-sandalye` →, renamed from "Sandalye" | DINING, KITCHEN |
| | `calisma-koltugu` · Çalışma Koltuğu · Office Chairs | M8; `calisma-odasi` → | STUDY, OFFICE |
| | `misafir-sandalyesi` · Misafir Sandalyesi · Guest Chairs | new | OFFICE, RETAIL |
| | `tabure` · Tabure ve Bar Taburesi · Stools & Bar Stools | M8; `oturma-grubu` → | KITCHEN, DINING, BATHROOM, KIDS |
| `yatak-odasi` · Yatak Odası · Bedroom (main; `mobilya` → root) | `yatak` · Yatak · Beds | main | BEDROOM |
| | `komodin` · Komodin · Nightstands | main | BEDROOM |
| | `gardirop` · Gardırop · Wardrobes | main | BEDROOM, KIDS, HALLWAY |
| | `sifonyer` · Şifonyer · Dressers | M8; `depolama` → | BEDROOM |
| | `makyaj-masasi` · Makyaj Masası · Dressing Tables | new | BEDROOM |
| | `yatak-basligi` · Yatak Başlığı · Headboards | new | BEDROOM |
| `depolama` · Depolama · Storage (main; `mobilya` → root) | `kitaplik` · Kitaplık · Bookcases | main | LIVING, STUDY, OFFICE, KIDS |
| | `duvar-rafi` · Duvar Rafı · Wall Shelves | new | LIVING, KITCHEN, BATHROOM, STUDY |
| | `tv-unitesi` · TV Ünitesi · TV Units | M8 | LIVING, BEDROOM |
| | `vitrin` · Vitrin · Display Cabinets | M8 | LIVING, DINING, RETAIL |
| | `ayakkabilik-portmanto` · Ayakkabılık ve Portmanto · Shoe Cabinets & Coat Racks | M8 | HALLWAY |
| | `konsol-dresuar` · Konsol ve Dresuar · Sideboards & Consoles | M8 (stays) | LIVING, DINING, HALLWAY |
| | `dolap` · Çok Amaçlı Dolap · Storage Cabinets | new | KITCHEN, LAUNDRY, OFFICE, STUDY |
| `aydinlatma` · Aydınlatma · Lighting (main) | `avize-sarkit` · Avize ve Sarkıt · Chandeliers & Pendants | main | LIVING, DINING, BEDROOM, KITCHEN |
| | `plafonyer` · Plafonyer · Flush Ceiling Lights | M8 | all except OUTDOOR |
| | `spot` · Spot · Spotlights | main | all except OUTDOOR |
| | `ray-spot` · Ray Spot · Track Lights | M8 | LIVING, KITCHEN, RETAIL, OFFICE |
| | `panel-armatur` · Panel Armatür · Panel Lights | new | OFFICE, RETAIL |
| | `lambader` · Lambader · Floor Lamps | main | LIVING, BEDROOM, STUDY |
| | `masa-lambasi` · Masa Lambası · Table Lamps | main | BEDROOM, STUDY, LIVING, OFFICE |
| | `duvar-aplik` · Duvar Apliği · Wall Lights | main | LIVING, BEDROOM, BATHROOM, HALLWAY, OUTDOOR |
| | `led-serit` · LED Şerit · LED Strips | main | LIVING, KITCHEN, BEDROOM |
| `dekorasyon` · Tekstil ve Dekor · Textiles & Decor (main; renamed from "Dekorasyon") | `hali` · Halı · Rugs | main | LIVING, BEDROOM, DINING, KIDS, HALLWAY, OFFICE |
| | `perde` · Perde · Curtains | main; `yapi-elemanlari` → | LIVING, BEDROOM, DINING, KIDS, OFFICE |
| | `stor` · Stor ve Jaluzi · Blinds | M8; `yapi-elemanlari` → | LIVING, BEDROOM, KITCHEN, BATHROOM, STUDY, OFFICE |
| | `ayna` · Ayna · Mirrors | main | HALLWAY, BEDROOM, BATHROOM, LIVING |
| | `tablo` · Tablo · Wall Art | main | LIVING, BEDROOM, DINING, HALLWAY, OFFICE |
| | `bitki` · Bitki ve Saksı · Plants & Planters | M8 | all |
| | `vazo-obje` · Vazo ve Obje · Vases & Objects | new | LIVING, DINING, BEDROOM, OFFICE, RETAIL |
| | `duvar-saati` · Duvar Saati · Wall Clocks | new | LIVING, KITCHEN, OFFICE |
| | `kutu-sepet` · Kutu, Sepet ve Çöp Kutusu · Boxes, Baskets & Bins | new | all except OUTDOOR |
| `beyaz-esya` · Beyaz Eşya ve Ev Aletleri · Appliances (M8) | `buzdolabi`, `firin`, `ocak`, `davlumbaz`, `bulasik-makinesi`, `mikrodalga` (M8 names) | M8 | KITCHEN |
| | `camasir-makinesi`, `kurutma-makinesi` | M8 | LAUNDRY, BATHROOM, KITCHEN |
| | `su-sebili` | M8 | KITCHEN, OFFICE |
| | `kucuk-ev-aleti` · Küçük Ev Aleti · Small Appliances | new | KITCHEN |
| | `supurge` · Süpürge · Vacuum Cleaners | new | LIVING, HALLWAY, LAUNDRY |
| `elektronik` · Elektronik · Electronics (M8) | `televizyon` · Televizyon · TVs | M8 | LIVING, BEDROOM, OFFICE |
| | `monitor` · Monitör · Monitors | new | STUDY, OFFICE |
| | `bilgisayar-yazici` · Bilgisayar ve Yazıcı · Computers & Printers | new | STUDY, OFFICE |
| | `ses-sistemi` · Ses Sistemi · Audio | new | LIVING |
| | `guvenlik-dedektor` · Güvenlik ve Dedektör · Security & Detectors | new | HALLWAY, OFFICE, RETAIL, KITCHEN |
| `iklimlendirme` · İklimlendirme · Climate (M8) | `klima`, `petek`, `kombi`, `termosifon` (M8 names) | M8 | `klima`/`petek`: all except OUTDOOR; `kombi`/`termosifon`: KITCHEN, BATHROOM, LAUNDRY |
| | `tavan-vantilatoru` · Tavan Vantilatörü · Ceiling Fans | M8 | LIVING, BEDROOM, OUTDOOR |
| | `vantilator` · Vantilatör · Fans | new | LIVING, BEDROOM, OFFICE |
| `banyo` · Banyo · Bathroom (M8) | `lavabo-dolabi`, `aynali-dolap`, `klozet`, `dusakabin`, `kuvet`, `havlupan`, `batarya` (M8 names) | M8 | BATHROOM (+ WC for `lavabo-dolabi`, `klozet`, `batarya`, `aynali-dolap`) |
| | `lavabo` · Lavabo · Basins | new | BATHROOM, WC |
| `mutfak` · Mutfak · Kitchen (new) | `mutfak-dolabi` · Mutfak Dolabı · Kitchen Units | new | KITCHEN, LAUNDRY |
| | `tezgah` · Tezgah · Worktops | new | KITCHEN, BATHROOM |
| | `evye` · Evye · Kitchen Sinks | new | KITCHEN, LAUNDRY |
| `ofis` · Ofis · Office (new) | `yazi-tahtasi` · Yazı ve Pano Tahtası · Whiteboards | new | OFFICE, STUDY, KIDS |
| | `bolme-paneli` · Bölme Paneli · Partitions | new | OFFICE, RETAIL |
| `bahce-balkon` · Bahçe ve Balkon · Outdoor (new) | `bahce-mobilyasi` · Bahçe Mobilyası · Outdoor Furniture | new | OUTDOOR |
| | `semsiye-tente` · Şemsiye ve Tente · Parasols & Awnings | new | OUTDOOR |
| `cocuk-odasi` · Çocuk ve Oyun · Kids & Play (M8; `mobilya` → root) | `cocuk-karyolasi`, `ranza`, `besik` (M8 names) | M8 | KIDS, BEDROOM |
| | `cocuk-mobilyasi` · Çocuk Mobilyası ve Oyun · Kids' Furniture & Play | new | KIDS |
| `yapi-elemanlari` · Yapı Elemanları · Building Elements (main) | `kapi` · Kapı · Doors | main | all |
| | `pencere` · Pencere · Windows | main | all |
| | `kornis` · Korniş ve Perde Rayı · Curtain Rods & Tracks | M8 | LIVING, BEDROOM, DINING, KIDS, OFFICE |
| `yuzey-malzemeleri` · Yüzey Malzemeleri · Surface Finishes (new) | `boya` · Boya · Paint | new | all |
| | `parke` · Parke ve Laminat · Wood & Laminate Flooring | new | LIVING, BEDROOM, DINING, KIDS, STUDY, HALLWAY, OFFICE, RETAIL |
| | `fayans` · Fayans ve Seramik · Tiles | new | KITCHEN, BATHROOM, WC, LAUNDRY, HALLWAY, OUTDOOR |
| | `duvar-kagidi` · Duvar Kağıdı · Wallpaper | main; `yapi-elemanlari` → | LIVING, BEDROOM, KIDS, DINING, HALLWAY, OFFICE |

Root sort order is the row order. Leaf sort order is the row order within the root. Totals: 17 roots,
96 leaves, 113 categories. "All" = all 13 room types. The final room-type sets live in
`seed/catalog.json`; the architect/owner may adjust them without changing the design.

Retired: `mobilya`, `masa-sandalye` (and M8's `calisma-odasi` if present).

## 5. Data model and migrations

### 5.1 Schema migration `<ts>_category_room_types`

```prisma
enum RoomType { LIVING DINING KITCHEN BEDROOM KIDS BATHROOM WC HALLWAY STUDY LAUNDRY OUTDOOR OFFICE RETAIL }
model Category { … roomTypes RoomType[] @default([]) @map("room_types") … }
```

### 5.2 Data migration `<ts>_catalog_v2_tree` (generated SQL, idempotent)

Brings existing DBs (dev DBs seeded from main or M8, live) to §4 while preserving admin edits, and creates
the tree on an empty table (CI, fresh DB). A SQL migration is the right place: deploy only runs migrations
(same pattern as `20261006190000_category_name_en` and M8's capture migration).

**Generated, not hand-written.** Input `apps/api/prisma/seed/catalog-v2-tree.json` (frozen): the §4 rows
plus, per slug, its previous parent(s), name(s) and `nameEn`(s) on main and on M8 (main:
`seed/catalog.json` + `20261006190000_category_name_en`; M8: `seed/catalog.json` + its
`20261013150000_capture_categories`). Script `apps/api/prisma/scripts/genCatalogV2Tree.ts` writes
`migration.sql`; both are committed. Test (`catalog-v2-tree.test.ts`): regenerating gives the committed
SQL byte-for-byte, and every frozen slug exists in `seed/catalog.json` (names/parents are NOT compared
with `catalog.json`, which later specs may change).

Steps, in one transaction:
1. **Preflight** (read-only, on a copy of the live backup, results in the PR): slugs in neither seed,
   children of retired nodes, products on non-leaf categories, proxy meshes on retired nodes.
2. **Root promotion, by name:** `oturma-grubu`, `yatak-odasi`, `depolama`, `cocuk-odasi` →
   `parent_id = NULL` only `WHERE parent_id = (id of mobilya)`.
3. **Roots:** insert the new roots by slug `ON CONFLICT (slug) DO NOTHING`.
4. **Moves, per slug:** `UPDATE … SET parent_id = <new>, sort_order = <§4 order> WHERE slug = X AND
   parent_id IN (<that slug's own old parents>)` — e.g. `sandalye`/`yemek-masasi`/`sehpa` from
   {`masa-sandalye`}, `tabure` from {`oturma-grubu`}, `calisma-masasi`/`calisma-koltugu` from
   {`calisma-odasi`}, `sifonyer` from {`depolama`}, `perde`/`stor`/`duvar-kagidi` from
   {`yapi-elemanlari`}, `set` from {`mobilya`}.
5. **Leaves:** insert missing leaves by slug `ON CONFLICT DO NOTHING` under their root (looked up by
   slug), with §4 sort order.
6. **Renames:** `name` only `WHERE name IN (<old names on main/M8>)`; `name_en` only where NULL or in the
   old values. Covers main renames (`oturma-grubu`, `dekorasyon`, `sandalye`, `sehpa`, `set`) and M8 rows
   whose names change (`puf`, `stor`, `bitki`, `kornis`, `cocuk-odasi`, `beyaz-esya`, …; full list from
   the frozen input). Renames fire `products_reindex_by_category` (search reindex, intended); the
   `content_version` trigger uses `IS DISTINCT FROM`, so nothing is re-moderated.
7. **Room types:** set `room_types` only where it is `{}`.
8. **Retire** `mobilya`, `masa-sandalye`, `calisma-odasi`:
   - admin-created children still under them are promoted (`parent_id = NULL`), so nothing silently
     leaves the public tree;
   - proxy meshes are re-pointed to the successor (`masa-sandalye` → `masalar`, `calisma-odasi` →
     `calisma-masasi`, `mobilya` → NULL);
   - then deleted when no product row (soft-deleted included), category field or placement rule
     references them; otherwise `status = 'HIDDEN'` (nothing is lost through a cascade).
9. **Depth:** recompute every row's depth from the roots in one recursive CTE at the end (the public tree
   relies on parents-first depth order to hide subtrees, `categories.controller.ts:42`).
10. **Fail closed:** the migration aborts (and rolls back) if any depth > 2 or any tree slug's parent
    differs from the frozen parent, e.g. a pre-existing live `mutfak` elsewhere.

### 5.3 Seed

- `seed/catalog.json` categories get `nameEn` and `roomTypes`; the 113 rows of §4 replace the 32.
  `CATEGORY_NAME_EN` stays exported from `seed/catalog.ts` but is derived from the JSON (M8's
  `capture-categories.spec.ts` imports it).
- Seed validation adds: depth ≤ 2, `roomTypes` ⊂ enum and non-empty on leaves, `nameEn` present.
  The leaf-only product rule stays; seed products keep their slugs (all still leaves).
- Upsert writes `roomTypes` and `nameEn` too (same overwrite semantics as today). The seed overwrites
  admin edits to names, parents and tags, so it is for dev/CI; live gets the tree from the migration.
- `retiredCategorySlugs: ["mobilya", "masa-sandalye", "calisma-odasi"]` in `catalog.json`; the loader
  applies the §5.2-8 rule to them after the upsert. Nothing else is deleted.
- The loader's own depth/leaf checks use "has no children" (decision 6).

## 6. API

- `GET /categories`: each node adds `roomTypes: RoomType[]` = effective tags (decision 5), enum order.
  `CategoryResponse` DTO + OpenAPI updated; `packages/api-client` regenerated (CI runs its `check`).
- `GET /products?roomType=KITCHEN` (optional, single value, enum-validated, 400 otherwise): products whose
  category's effective tags contain it — an uncorrelated CTE like the category filter
  (`products.service.ts:52-58`). Combines with `category`. Only `ProductQueryDto`
  (`products.controller.ts:29`).
- All `@ApiProperty` for room types use `enum` + `enumName: 'RoomType'` (one named OpenAPI schema).
- Admin: `GET /admin/categories` and `GET /admin/categories/:id` return own `roomTypes`; the create DTO
  gets `roomTypes?: RoomType[]` (`@IsArray @ArrayUnique @IsEnum(RoomType, { each: true })
  @ArrayMaxSize(13)`), so PATCH (`PartialType`) accepts it too; audit `before`
  (`admin-categories.controller.ts:235`) includes `roomTypes`; web `AdminCategory` type
  (`content.api.ts:11`) gains it.
- **Leaf = no children** (decision 6): `admin-product-moderation.service.ts:94` becomes
  `NOT EXISTS (SELECT 1 FROM categories k WHERE k.parent_id = c.id) AS category_ok`; the placement
  response used by `AdminPlacementPage`/`AdminProxyMeshesPage` exposes `isLeaf` and the two pages filter
  on it (this web change ships in 02a with the API).

## 7. Web

- **Room-type labels** (tr/en i18n `roomType.*`): Oturma odası, Yemek odası, Mutfak, Yatak odası,
  Çocuk/oyun odası, Banyo, WC, Antre/hol, Çalışma odası, Çamaşır odası, Balkon/bahçe, Ofis, Mağaza.
- **Admin categories page:** room-type multi-select chips in the category edit form; the tree list shows
  a compact count ("4 oda türü"). No other admin change (create/move/reorder/hide already exist).
- **`CatalogSheet`:** the `category` prop (lock) becomes `branch?: string`: once the tree data arrives,
  the path from the root to that slug is set (not in the initial `useState`; the tree loads later).
  "Tümü" and "Geri" leave the branch, so the whole tree is reachable from any shortcut. Chips hide nodes
  with `productCount === 0`, except the branch target itself, which shows an empty state with "Tümü".
  Breadcrumb shows the full path.
- **Editor shortcuts:** store gets `catalogBranch: string | null` and `openCatalog(branch?)`;
  `openSheet` (`editor.store.ts:399`) and `startReplace` (`:414`) reset it.
  - Rail "Dekorasyon" → `openCatalog('dekorasyon')` (title stays "Dekorasyon"; `DECOR_CATEGORY` and the
    `'decor'` sheet value go away, rail key kept so the menu and its tests stay).
  - Lighting panel: "Aydınlatma ürünü ekle" button → `openCatalog('aydinlatma')` (the panel keeps its
    "Aydınlatma" menu item and dialog name; `lighting.spec.ts` targets them).
  - "Ürün ekle" → `openCatalog()` (whole tree), as today.
  - Floor/wall/ceiling/openings panels: unchanged here (§9).
- **DiscoverPage / SearchBar / SearchPage (`:187`) / MapPage (`:102`):** root chips hide empty roots (17 roots would otherwise show many empty
  chips while the catalogue is small).
- Vendor product form: the category selects follow the tree's actual depth instead of always three
  (`VendorProductEditPage.tsx:755`); it shows empty categories; the `aydinlatma` check stays.

## 8. Mobile

- Home root chips: hide empty roots.
- Search filters (`search/filters.tsx`): replace the flattened roots+children list (would be ~100 chips)
  with root chips; choosing a root shows its non-empty children as a second chip row. Filter value is
  still one slug.
- Admin categories on mobile already open the web admin page in the WebView (`panel/tools.ts`).

## 9. Out of scope (later specs)

- Floor/wall finishes as vendor products and the floor/wall panels reading `yuzey-malzemeleri`
  (CV2-03, subtask 2). Doors/windows/curtains bound to openings, openings panel reading
  `yapi-elemanlari` (CV2-04, subtask 3). Until then these panels keep `materials.ts` / opening styles,
  so the subtask-1 acceptance line is met when CV2-03/04 land.
- Variant types as fields/filters, placement defaults for new categories (M8's
  `category-placement.ts` covers M8 slugs; new ones get rules with the seed in CV2-05).
- A room-type filter in the UI (the API parameter exists for the editor/mobile later). Mobile room
  templates use their own keys (bedroom/living/studio/dining/home); a mapping to `RoomType` comes later.

### 9.1 M8 merge (whoever merges second)

- CV2-05a2 adds `kirlent` under `dekorasyon` (sortOrder 9; 114 current categories / 97 leaves).
  Keep this additive leaf when resolving the M8 seed/capture-tree merge; the original 113-row frozen
  migration input and SQL stay unchanged. Apply the later `catalog_kirlent_leaf` migration too.

- Migration order: `prisma migrate deploy` applies any migration not in `_prisma_migrations`, so M8's
  older `20261013150000` would still run after ours (confirm on a scratch DB during 02a and record).
  Cleaner: the branch that merges second renames its unreleased migration to a later timestamp and fixes
  the `_prisma_migrations` row on dev DBs that applied it; use `migrate deploy`, not `migrate dev`, on DBs
  that already ran ours (diverged history prompts a reset). With `mobilya` deleted or its children
  promoted (§5.2-8), M8's inserts are no-ops.
- `packages/scene-schema/src/taxonomy/catalog.ts` (M8): remap `tables` → `masalar`, `office` →
  `calisma-masasi`, `side` → `yan-sehpa`, `wall_shelf` → `duvar-rafi`, `headboard` → `yatak-basligi`,
  `dressing_table` → `makyaj-masasi`, `basin` → `lavabo`, `cabinet` → `dolap`; give null keys targets
  (fan → `vantilator`, small appliances → `kucuk-ev-aleti`, computer → `bilgisayar-yazici`, speaker →
  `ses-sistemi`).
- `capture-categories.spec.ts` (M8) compares names/parents with `catalog.json`: update it to this tree.
- `seed/catalog.json`, `seed/catalog.ts`: textual conflicts, resolve to this tree.

## 10. Tests

- Unit: seed validation (depth, roomTypes, nameEn, retired rule); `catalog-v2-tree.test.ts` (§5.2);
  `CatalogSheet` branch path + "Tümü"/"Geri" + empty-node hiding; editor store `openCatalog`.
- API e2e (`apps/api/test/catalog.e2e.ts`, `admin-content.e2e.ts`, moderation/placement suites): tree
  has 17 roots and effective `roomTypes`; moderation `category_ok` true for depth-1 leaves; placement
  leaves listed; `?roomType=` filter incl. ancestor tag and bad value → 400; admin PATCH `roomTypes`
  (validation, audit before); hidden-subtree behaviour unchanged.
- Web e2e: decor tool opens Tekstil ve Dekor and "Tümü" reaches other roots; lighting shortcut.
- Migration check (manual, recorded in the PR): on `keyif_catalog_e2e` — (a) main seed tree with products
  → migrate → tree equals §4, products keep categories, `mobilya`/`masa-sandalye` gone; (b) M8 seed tree
  (from `feature/mobile-m8`, on a scratch DB) → migrate → §4; (c) run twice → no change; (d) an
  admin-moved/renamed category and an admin child under `mobilya` → left alone / promoted.
- Gates: `pnpm lint`, `pnpm typecheck`, `pnpm test`, API e2e, api-client check, web e2e (affected specs).

## 11. Delivery

- **CV2-02a (API + data):** schema + both migrations (generator + frozen input), seed JSON/loader,
  tree/products/admin API, leaf = no children (API + the two admin pages), api-client, unit + API e2e.
  Reviewers: code, API, security (admin input). 02a and 02b go to `main` in one PR.
- **CV2-02b (web + mobile):** room-type i18n, admin form, `CatalogSheet` branch + editor shortcuts,
  discover/search/mobile chips. Reviewers: code, web/editor.
- Live: only through a PR to `main` after the owner's go; manual backup first (the data migration moves
  categories on renoda.app).

## 12. Architect review (2026-10-22) — folded in

Blocker: depth-2 = leaf assumption (decision 6). Major: per-slug move/rename guards from both old seeds,
named root promotion, depth recompute and sort order (§5.2); retire rule vs. FKs, admin children,
proxy-mesh successors (§5.2-8); M8 migration order and capture-key remap (§9.1); generated SQL instead
of a drift test (§5.2). Minor: effective room-type definition, CTE filter, enumName, create DTO, audit,
CatalogSheet async branch, store resets, SearchPage/MapPage, vendor form levels. Tree overlaps resolved:
no new `bar-taburesi` (M8 `tabure` covers bar stools); `konsol-dresuar` stays under Depolama; new
`dolap` is "Çok Amaçlı Dolap".
