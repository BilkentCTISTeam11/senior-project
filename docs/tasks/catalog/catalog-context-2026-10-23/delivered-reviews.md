# Original delivered reviews

Model reports, not owner instructions. Parent transcript lines are authoritative locations. CV2-02a reviews preceded its local commit; CV2-02b quota-failed reviews delivered no verdict.

## Delivered peer report, parent L445

  **Verdict: APPROVE WITH CHANGES**

  I checked the slugs. §4 has 114 unique slugs and keeps every main and M8 slug except the two being retired (`masa-sandalye`, `calisma-odasi`). Plural root slugs cause no clashes.

  1. **Blocker: code assumes "leaf = depth 2", and every leaf is now at depth 1.**
     - `apps/api/src/admin/admin-product-moderation.service.ts:94` has `c.depth = 2 AS category_ok`. After the migration every product fails this check.
     - `AdminPlacementPage.tsx:164` and `AdminProxyMeshesPage.tsx:300` filter on `depth === 2`, so the placement-rule list and the proxy-mesh category picker go empty.
     - Change: define a leaf as "has no children" (`NOT EXISTS (SELECT 1 FROM categories k WHERE k.parent_id = c.id)`; in web, use the admin rows' `children === 0`).
     - Put these fixes in 02a, or say 02a and 02b ship in one PR/deploy.
     - Related (minor): `VendorProductEditPage.tsx:755` always draws three selects, so level 3 stays disabled. Draw the levels from the tree.

  2. **Major: the §5.2 guards need per-slug data from both old seeds.**
     - A single global "known old parents" list does not work: `oturma-grubu` and `depolama` are old parents and new roots at the same time. List the expected old parent(s) for each slug.
     - Root promotion must name its slugs (`oturma-grubu`, `yatak-odasi`, `depolama`, `cocuk-odasi`). `WHERE parent_id = mobilya` would also catch `masa-sandalye`, `set` and `calisma-odasi`.
     - Renames list only the 5 main names. M8 rows change too: `puf` "Puf", `stor` "Stor", `bitki` "Bitki", `kornis` "Korniş", `tabure` "Tabure ve Bar Taburesi", `cocuk-odasi` "Çocuk Odası", `beyaz-esya` "Beyaz Eşya".
     - Old `name_en` values come from `20261006190000_category_name_en` and M8 `migration.sql:313-365` (e.g. 'Decoration', 'Chairs', 'Heating & Cooling', 'Ceiling Lights', 'Sideboards & Consoles').
     - Depth: recompute every depth from the roots in one recursive CTE at the end. `categories.controller.ts:42-43` needs correct depth ordering to hide whole subtrees.
     - Sort order: a row whose move guard fires should get its §4 order. Otherwise moved rows collide with their new siblings.

  3. **Major: the retire rule and the foreign keys.**
     - Products block deletion (`schema.prisma:562`, no cascade), so check every product, soft-deleted ones included.
     - Fields and placement rules are deleted with the category (`schema.prisma:406`, `:433`).
     - Proxy meshes are set to NULL (`schema.prisma:473`). Point them to the successor instead (`masa-sandalye` → `masalar`, `calisma-odasi` → `calisma-masasi`).
     - Admin-created children of a retired parent: promote them to roots. Hiding the parent would silently drop them from the public tree.
     - Add a read-only preflight query on a live backup, results in the PR: slugs in neither seed, children of retired parents, products on non-leaf categories.

  4. **Major: interaction with M8.**
     - `prisma migrate deploy` (7.10.0) applies any migration whose name is not in `_prisma_migrations`, so M8's older one would still run. I did not run this; confirm on a scratch DB and record it.
     - `migrate dev` on a dev DB that already has our migration may report diverged history and offer a reset. Use `deploy` there.
     - Cleaner: whichever branch merges second renames its unreleased migration to a later timestamp, and the matching `_prisma_migrations` row is fixed on the dev DBs that applied it.
     - If ours runs first and `mobilya` was only hidden, M8's SQL re-creates `calisma-odasi` under it. Deleting `mobilya`, or the promote rule in #3, prevents this.
     - Things that break on merge, beyond text conflicts:
       - `packages/scene-schema/src/taxonomy/catalog.ts` maps `tables` → `masa-sandalye` and `office` → `calisma-odasi`, both retired. So "keep every M8 slug" is false for these two.
       - `capture-categories.spec.ts` asserts every capture slug is in `catalog.json`, compares M8 names/parents with `catalog.json`, and imports `CATEGORY_NAME_EN`.
     - Merge note should cover:
       - Remap the capture keys: `tables` → `masalar`, `bar_stool` → `bar-taburesi`, `side` → `yan-sehpa`, `wall_shelf` → `duvar-rafi`, `headboard` → `yatak-basligi`, `dressing_table` → `makyaj-masasi`, `basin` → `lavabo`, `cabinet` → `dolap`.
       - Give the currently-null keys targets: fan, small appliances, computer, speaker.
       - Keep a `CATEGORY_NAME_EN` export derived from the JSON, or rewrite M8's test.

  5. **Major: drift test vs. generated SQL. Generate it.**
     - M8's parity test compares a frozen migration with an evolving `catalog.json`; the same pattern in ours would break when CV2-03/05 change the tree.
     - Do: a committed script generates the SQL from a frozen input (`catalog-v2-tree.json`: §4 rows plus each slug's previous parents, names and `nameEn` from main and M8).
     - Test: the regenerated SQL equals the committed SQL, and every frozen slug exists in `catalog.json`. Do not compare names or parents with `catalog.json`.

  6. **Minor: SQL migration vs. seed only.** A SQL data migration is the right place: deploy only runs migrations, and the name_en migration and M8 already work this way. Renames fire `products_reindex_by_category` (`20260910150000_search_and_geo` lines 72-82). The `content_version` trigger uses `IS DISTINCT FROM`, so nothing is re-moderated.

  7. **Minor: API.**
     - `?roomType`: use an uncorrelated CTE like the category filter (`products.service.ts:52-58`): products in descendants of categories where `$1::"RoomType" = ANY(room_types)`.
     - Tags: one definition for both. The filter matches own + ancestors, but the tree reports own + descendants. Use own ∪ ancestors ∪ descendants in the tree.
     - Vendors-public does not use `ProductQueryDto` (only `products.controller.ts:29`); drop that clause.
     - Use `enumName: 'RoomType'` on every `@ApiProperty` so the OpenAPI has one named schema.
     - Add `roomTypes` to the Create DTO too, with `@IsArray @ArrayUnique @IsEnum({each}) @ArrayMaxSize(13)`. Update needs nothing extra, since `UpdateCategoryDto` is `PartialType(Create)`.
     - Add `roomTypes` to the audit `before` at `admin-categories.controller.ts:235`, and to the hand-written `AdminCategory` type (`content.api.ts:11`).

  8. **Minor: web.**
     - CatalogSheet: the tree loads after the `path` state is set, so set the branch path when the data arrives.
     - Never hide the branch target itself; show an empty state with "Tümü".
     - Reset `catalogBranch` in `openSheet` (`editor.store.ts:399`) and `startReplace` (`:414`).
     - Tests: nothing references the `'decor'` sheet or "Dekorasyon". `lighting.spec.ts` targets the 'Aydınlatma' menuitem and dialog; keep that dialog name.
     - Missed consumers: `SearchPage.tsx:187` and `MapPage.tsx:102` show root chips, so hide empty roots there too.
     - `AdminAnalyticsPage.tsx:102` is fine; root + children now covers every leaf.

  9. **Minor: tree contents (owner decision).**
     - `tabure` (M8 "Stools & Bar Stools") overlaps the new `bar-taburesi`.
     - `konsol-dresuar` (M8 "Sideboards & Consoles") overlaps the new `dolap` ("Cabinets & Sideboards").
     - Mobile room templates use other keys (bedroom/living/studio/dining/home); note a mapping to `RoomType` for later.

  10. **Scope:** the split works if the item 1 fixes move into 02a, or 02a and 02b ship as one PR. Nothing else needs to move.



## Delivered peer report, parent L937

  **Verdict: approve with fixes.** The API and validation layer is sound. The only real risk is the live data migration: it has no guard against depth or slug collisions, and it can delete admin data silently. Fix finding 1 and run the preflight in finding 2 before any deploy.

  **What is clean (I checked it, nothing to fix)**
  - `roomType` filter (`products.service.ts:60-73`) is safe. The value is a bound parameter cast with `::"RoomType"`, and `@IsEnum` returns 400 before SQL runs. The e2e tests cover both an unknown value and a repeated `?roomType=` array.
  - The filter is an uncorrelated CTE over about 120 categories, ANDed with `category`, so pagination and count stay consistent. It runs three times (ids, count, facets), which is cheap at that size.
  - Its semantics match `effective()` in `categories.controller.ts`, siblings excluded.
  - OpenAPI has a single named `RoomType` schema, referenced from `CategoryResponse`, both category DTOs and the products query. `schema.d.ts` matches it. All changes are additive; mobile (`catalog.ts:27`) only gains a field. No client hardcodes `mobilya` or `depth === 2`.
  - Admin side: `@Roles(ADMIN)` plus `@AdminAreas('content')` are unchanged (CONTENT_EDITOR keeps access). The `ValidateIf`/`IsArray`/`ArrayUnique`/`IsEnum each`/`ArrayMaxSize(13)` chain is correct. `skipNullProperties:false` is needed, otherwise `roomTypes:null` would reach Prisma and return a 500. `parentId:null` still works because of the base `IsOptional`. Global `whitelist` plus `forbidNonWhitelisted` blocks mass assignment. The audit `before` includes `roomTypes`.

  **Findings**

  1. **High – `migration.sql:4-ff, 520`.** The `INSERT … ON CONFLICT (slug) DO NOTHING` for new nodes (`masalar`, `sandalyeler`, `yuzey-malzemeleri`, …) quietly reuses an admin category on live that already has that slug. The move UPDATEs then put seed leaves under it wherever it sits, and the depth recompute can produce depth 3, which breaks FR-CAT-01. Fix: before `COMMIT`, add a `DO $$ … RAISE EXCEPTION` that aborts if `max(depth) > 2`, or if any frozen-tree slug's parent slug differs from the frozen value. That makes the migration fail closed instead of corrupting the tree.

  2. **Medium – `migration.sql:518` and `catalog.ts retireCategories`.** Deleting `mobilya`, `masa-sandalye` or `calisma-odasi` cascade-deletes their `category_fields` and `category_placement_rules` (`ON DELETE CASCADE`). Neither the migration nor the check script mentions this. Fix: move them to the successor first, or abort when any exist. Live preflight, read-only, after a backup:
     - count of fields and rules on the 3 slugs
     - products (including deleted ones) on the 3 slugs
     - any existing row whose slug is a new frozen-tree slug
     - non-seed children of the 3 slugs
     - `max(depth)`

  3. **Medium – `admin-product-moderation.service.ts:94`.** Once its children are promoted, retired `mobilya` has no children, so products on it now pass `category_ok`. Fix: `c.status = 'ACTIVE' AND NOT EXISTS (…)`. The probe is backed by `@@index([parentId])`, so there is no N+1.

  4. **Low – `admin-placement.controller.ts:93`.** `isLeaf` counts HIDDEN or retired nodes as leaves, so they show in the rule and proxy pickers. Also O(n²). Fix: build `const parents = new Set(categories.map(c => c.parentId))`, select `status`, and set `isLeaf = c.status==='ACTIVE' && !parents.has(c.id)`.

  5. **Low – `migration.sql:516` and `retireCategories`.** Admin-created children of retired nodes are moved to the root rather than to the successor (`masa-sandalye` → `masalar`). This is a product decision; it should be written in the spec.

  6. **Low – `catalog.ts` seed `update: data`.** Re-running the seed overwrites admin edits to `roomTypes`, `nameEn` and parent. Deploy does not run the seed, but it should be documented as dev-only.

  7. **Medium (process) – `checkCatalogV2Migration.ts`.** The DROP is protected well enough: the path allowlist plus a `current_database()` assert on the same client that runs the DROP. Live is `/keyif`, so it is rejected. Gaps:
     - The host is not checked. Assert `hostname ∈ {localhost, 127.0.0.1}` and no query params other than `schema` (pg honours `?host=`).
     - Prisma `migrate deploy` uses the rewritten URL without a `current_database` check. Run the check before `deploy()`.
     - It runs `git show feature/mobile-m8:…`, which ties the repo to an unpushed M8 branch (against AGENTS.md isolation) and fails on any other clone.
     - It writes the docs file on its own.

     Recommendation: do not ship it. Keep it out of the commit, or move the M8 SQL into a fixture and require an `--i-know-this-resets keyif_catalog_e2e` flag.


## Delivered peer report, parent L952

  **Verdict: approve with changes. No blockers.** The generator, migration, seed, API and tests do what the spec asks. I ran the unit tests: `vitest run prisma src/catalog` gives 3 files and 10 tests passing, including the byte-equality test. I compared `seed/catalog.json` with the §4 table in full: 17 roots, 96 leaves, and every slug, parent, Turkish name, English name, sort order and room-type set matches. The frozen JSON matches `catalog.json` exactly. Every slug in the main seed (e1190a9) and the M8 seed is covered by `previousParents` and `previousNames`, except the retired ones. The guards, named root promotion, retire order (promote, re-point proxies, then delete or hide) and the final depth CTE are correct. All foreign keys to categories are cascade or set-null except products (restrict), so the DELETE is safe.

  1. **Major — `apps/api/prisma/scripts/checkCatalogV2Migration.ts` should not be committed in its current form.**
     - It hard-codes `/keyif_catalog` and `keyif_catalog_e2e` (lines 22-25).
     - It needs the unpushed local branch `feature/mobile-m8` and commit `e1190a9` (lines ~33-38).
     - It runs `DROP SCHEMA public CASCADE`, and at the end it overwrites `docs/tasks/catalog/CV2-02a-migration-checks.md`, which wipes the hand-written "Final verification" section on any rerun.
     - It is safe today: it asserts on the URL path and on `current_database()`, and it fails closed for teammates and CI.
     - Fix: keep it out of the repo (scratch, or attach to the PR as evidence). If it stays, take the target DB from an env var that must end in `_e2e`, add an explicit `ALLOW_DESTRUCTIVE=1`, and print the evidence to stdout instead of writing the doc.

  2. **Major — `docs/tasks/catalog/CV2-02a-migration-checks.md` needs correcting.**
     - No sentence says the e2e guard exists.
     - But "API e2e: 22 files / 184 tests passed" and the `pnpm test` counts (Final verification, lines 2-5) were measured before the guard was removed, so they no longer describe the code under review. Add a note that the guard was removed after the run, and rerun API e2e and `pnpm test` on the final tree.
     - "Architect, code/API and admin-input security reviews completed" is premature while this review round is open.
     - "No dev data was read or written" (line 5) sits next to the later note that both migrations were applied to `keyif_catalog`. Scope the first sentence to the check script.
     - Add that `keyif_catalog` holds the old checksum of `20261022101000`.

  3. **Minor — `BEGIN;` / `COMMIT;` in the generated SQL (`genCatalogV2Tree.ts:27`, `:63`).**
     - Prisma sends a migration file as one multi-statement simple query, which Postgres already runs as one implicit transaction. The explicit block adds nothing.
     - On failure it is worse: after an explicit `BEGIN` the session stays in an aborted transaction, so Prisma's write of the failure log can itself fail with 25P02.
     - No other migration in the repo does this. The real `migrate deploy` in the doc only exercised the success path.
     - Fix: drop both lines and regenerate.

  4. **Minor — `seed/catalog.ts` `seedCategories` interactive transaction.**
     - About 226 queries run one after another under Prisma's default 5 s timeout. Against a remote DB (live is seeded by hand), this can time out.
     - Fix: pass `{ timeout: 60_000 }`, and take the parent id from each upsert's return value instead of calling `findUniqueOrThrow` per row.

  5. **Minor — duplicated successor map.**
     - `RETIRED_SUCCESSORS` (`catalog.ts`) and the `CASE` in `retireCategoriesSql` (`genCatalogV2Tree.ts:68-73`) define the same mapping twice.
     - Fix: put `{slug, successor}` in `catalog.json`, or export one constant used by both.
     - Also, `validateCatalog` throws a bare TypeError if `retiredCategorySlugs` is missing. Guard it with `Array.isArray`.

  6. **Minor — `categories.controller.ts` tag roll-up relies on depth order.**
     - The descendant roll-up depends on `orderBy depth` and on `depth` being correct (same reliance as the existing hidden-subtree logic).
     - It also carries tags from HIDDEN subtrees up to visible ancestors; the second test in `categories.spec.ts` asserts this. It matches A12 (hidden products stay searchable), but it should be a stated decision.
     - Fix: build a children map and walk it, which is order-independent.

  7. **Minor — test gap in the `?roomType=` filter (`products.service.ts:60-72`).**
     - The "ancestors" branch (a product on a non-leaf matches a tag that only a descendant has) has no test; `catalog.e2e.ts` covers only the own-tag and ancestor-tag cases.
     - Fix: add one case.

  8. **Minor — live preflight (§5.2-1).**
     - If a new root slug (`ofis`, `mutfak`, `banyo`…) already exists on live as a non-root, the new leaves are inserted under it and the depth recompute can go above 2.
     - Fix: add that check to the live preflight.

  9. **Nits.**
     - `admin-placement.controller.ts:93`: `isLeaf` is O(n²). Use a `Set` of parent ids.
     - `content.api.ts:16`: use the api-client `RoomType` type instead of the hand-written union.
     - The `category.create` audit metadata omits `roomTypes`.
     - The generator should assert `Number.isInteger(sortOrder)` before writing it into SQL.
     - Changing `UpdateCategoryDto` to `skipNullProperties: false` is correct (`roomTypes: null` now returns 400, not a 500), but it also makes `name: null` a 400. That is fine; mention it in the PR.

  On the vitest include: `prisma/**/*.test.ts` currently matches only `catalog-v2-tree.test.ts`. That file and `catalog-seed.spec.ts` import without connecting to a DB, so there is no risk today. A comment in `vitest.config.ts` saying DB-backed tests belong in `test/*.e2e.ts` would protect it later.

  Files:
  - /Users/ulasctmac/projects/keyif-catalog-v2/apps/api/prisma/scripts/genCatalogV2Tree.ts
  - /Users/ulasctmac/projects/keyif-catalog-v2/apps/api/prisma/scripts/checkCatalogV2Migration.ts
  - /Users/ulasctmac/projects/keyif-catalog-v2/docs/tasks/catalog/CV2-02a-migration-checks.md
  - /Users/ulasctmac/projects/keyif-catalog-v2/apps/api/prisma/seed/catalog.ts
  - /Users/ulasctmac/projects/keyif-catalog-v2/apps/api/src/catalog/categories.controller.ts
  - /Users/ulasctmac/projects/keyif-catalog-v2/apps/api/src/catalog/products.service.ts
  - /Users/ulasctmac/projects/keyif-catalog-v2/apps/api/src/admin/admin-placement.controller.ts
