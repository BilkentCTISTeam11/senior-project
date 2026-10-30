# CV2-05f3a: live placement rules widened for the bulk ABO anchors

Status: spec rev 2 (2026-10-30): architect review APPROVE WITH CHANGES folded in (A1, A3); owner answers recorded in section 10. Parent: `CV2-05f-bulk-abo-pipeline.md` (05f3), run log `CV2-05f2-server-run.md` (bundle-v3, S6 dry run,
"Correction after review"), corrections review `cv2-05f-run-20261029/CATEGORY-CORRECTIONS-REVIEW.md` ("Allowed-mount widening") and `-R2.md`.
Precedents: `CV2-05a7d-role-widening.md` (migration `20261027200000_catalog_mount_widening`), `CV2-12-mount-placement-ux.md` 12a
(migration `20261028150000_catalog_mount_narrowing`, runner `apps/api/test/run-mount-narrowing.cjs`). ClickUp: z8tj1hpghp.

## 1. Goal

One forward-only Prisma data migration that appends exactly the owner-approved bulk mount widening to the live `category_placement_rules`, so that the
category placement rules agree with the role table the bulk run was gated with (`control-v1/category-roles-widened.json`, sha256
`4adf8758c9bf4598471f80da20c5c4302bb80523ccaacd55f13a14964149bb54`) for every mount a corrected bulk anchor can carry. After it, the 05f3 importer can require
"the live rule lists the record's anchor" strictly (05f3 spec, section 4.4) instead of the seed planner's "live rule OR reviewed role table" fallback.

## 2. Non-goals

- No edit of `packages/catalog-manifest/data/category-roles.json` (raw sha `2eb2704c...`, pinned by `SEED_IMPORT_PINS.categoryRolesSha256`,
  `packages/catalog-manifest/src/seed-import.ts:89`; editing it breaks seed `verify` against the pinned seed report `7c15cbcd...`). The 05a7d precedent edited the
  table; this change must not.
- No default-anchor change, no `carries_items`/`accepts_recessed`/`default_recess_depth`/`default_fixture` change, no narrowing, no category created, moved or
  renamed, no product row touched (in particular not the 267 live seed products, and not the 19 seeded items of the "later live seed correction" list,
  `CATEGORY-CORRECTIONS-REVIEW.md` R4 and `-R2.md` "Live seed").
- No per-product allowed-anchor override (that is CV2-12 12d, `CV2-12-mount-placement-ux.md` 4.1, not built).
- Not the kirlent default (SURFACE for bulk vs FLOOR live): bulk kirlent anchors carry `anchor_type = SURFACE`, which the live kirlent rule
  (`FLOOR, SURFACE`, migration `20261024100000_catalog_placement_rules`) already allows; the live default stays FLOOR (seed correction, separate).
- No perde/opening change (the 14 perde wall-art items stay `role_unsupported`, `-R2.md` "Read-only research").

## 3. Current code and data facts (verified 2026-10-30 on `origin/main` 023a855)

1. **Live = main schema.** `apps/api/prisma/migrations` holds 45 migrations; `git diff 5db35a3 023a855 -- apps/api/prisma` is empty, so the live
   renoda.app database (5db35a3, 45 migrations) has exactly the migrations on main. The new migration is the 46th.
2. **The widening data.** `tools/catalog-cv2/category-mount-widening.json` (schema `keyif.cv2-05f-mount-widening/1`, version `cv2-05f-mount-widening-v1`,
   raw sha256 `93e323259f00d685dda87fe3aa5addb7e50e5df3348dc8b1e508ba8cd64a3b54`) adds: `klima` +floor, `dolap` +wall, `vantilator` +surface, `vazo-obje` +floor +wall,
   with a source card per category and the origin rules per mount (`floor`/`surface` abo `bottom-centre`, `wall` abo `back-centre`).
3. **How the widened table is produced.** `widen_roles(roles, widening_raw)` in `tools/catalog-cv2/cv2-05f-category-rules.py:143-158` deep-copies the repository
   table and, for each widened category (sorted), appends each added mount to `mounts` and its origin rule to `originRules`; defaults and every other row
   stay. `recategorise` (`tools/catalog-cv2/run-cv2-05f.py:1356-1408`) writes it as `control-v1/category-roles-widened.json` (exclusive write; a later round
   reuses identical bytes). Recomputed locally with the committed tools (`widen_roles` + `run-cv2-05a7.py:69` `encode`): raw sha256
   **`4adf8758c9bf4598471f80da20c5c4302bb80523ccaacd55f13a14964149bb54`**, equal to the server file of the run log (`CV2-05f2-server-run.md`, Option A re-run).
   Round 2 (`-R2.md` "Totals": "No allowed-mount widening is added") and policy v3 did not change the widening; bundle-v3 and its S6 dry run used this file
   (`--roles control/roles-widened.json`).
4. **Exact delta, repository table vs widened table** (computed, every one of the 97 rows compared): only these four rows differ, only in `mounts` (and
   `originRules`):

   | category | repo mounts (default) | widened mounts | carriesItems |
   |---|---|---|---|
   | klima | wall (wall) | wall, floor | false |
   | dolap | floor (floor) | floor, wall | true |
   | vantilator | floor (floor) | floor, surface | false |
   | vazo-obje | surface (surface) | surface, floor, wall | false |

5. **Expected live rules before the migration**, from the migration chain (to be confirmed by the read-only preflight, section 7.1, since an admin may have
   edited a rule through `AdminPlacementPage`):
   - `klima`: `[WALL]`, default WALL. History: `20261013150000_capture_categories:425-429` created `[WALL, CEILING, FLOOR]` create-only, `20261024100000`
     inserts `[WALL]` with `ON CONFLICT DO NOTHING`, and `20261029100000_capture_rules_align_v2:18` moved the M8-20 value to `[WALL]` (guarded). The
     migration therefore re-adds FLOOR that the alignment removed two days earlier; that is the owner decision of 2026-10-29 (portable air conditioners).
   - `dolap`: `[FLOOR]`, default FLOOR, `carries_items = true` (`20261024100000:42`, `20261025190000_catalog_support_capability:28`).
   - `vantilator`: `[FLOOR]`, default FLOOR (`20261024100000:82`).
   - `vazo-obje`: `[SURFACE]`, default SURFACE (`20261024100000:58`).
6. **Expected live vs repository table elsewhere** (computed from the migration chain): the only other differences are the CV2-12a narrowings
   `yatak-basligi` live `[FLOOR]` (repo `wall, floor`) and `televizyon` live `[WALL, SURFACE]` (repo `floor, wall, surface`). Neither is widened here.
7. **Which bulk items need the widening.** `cv2-05f-run-20261029/category-corrections-preview-r2.json` holds 787 rows (one per item a rule fired for):
   770 change category or mount (545 category, 353 mount, overlapping), 17 are `seeded-family-follows-anchor` rows with neither changed. Over those rows the
   items whose final mount is outside the expected live rule are exactly 19, all in the four categories:
   `klima` floor 8 (`portable-air-conditioner`), `vazo-obje` wall 4 (`sign-or-wall-art-in-vazo`), `vantilator` surface 4 (`table-and-industrial-fan`), `dolap` wall 2
   (`wall-mounted-storage`), `vazo-obje` floor 1 (`ladder-stands-on-the-floor`). Every category default in `tools/catalog-cv2/bulk-mount-defaults.json` lies inside
   the expected live rule (computed: 0 exceptions), and the 6 other `wall-mounted-storage` firings land in categories whose live rule already has WALL
   (`lavabo-dolabi`, `ayakkabilik-portmanto`). How many of the 19 are wave-1 anchors (vs siblings or quarantined) is counted from the run-2 report.
   Because the preview covers only rows a rule fired for, the authoritative check is the **pure run-2 anchor check of section 7.0** (all anchors, all
   mounts, against the expected post-migration live rules including the yatak-basligi/televizyon narrowings), run before G-M0.
8. **Why it matters at run time.** A product's effective anchors are `rule.allowed_anchors ∪ {product.anchor_type}`
   (`packages/scene-engine/src/anchors.ts:31-35`; SQL twin `allowsAnchorSql`, `apps/api/src/catalog/placement.ts:20-24`). A bulk klima item imported with
   `anchor_type = FLOOR` is therefore placeable on the floor even without this migration; the seed planner admits it too, because
   `planSeedImport` accepts a record when the DB rule lists its anchor OR the reviewed role table lists its mount (`seed-import.ts:1398-1405`). What the
   migration changes is the **category-level** option set: every product of the four categories (live and bulk) gains the added anchors in the mount switch and
   in `isMountable` (`anchors.ts:41-45`: WALL and (FLOOR or SURFACE)).
9. **Categories that must exist.** Every target category of the bulk corrections (`category-overrides-bulk-r1.json`, 545 rows, 27 targets), of the r3
   reviewed list (`category-overrides-r3.json`, incl. `makyaj-masasi` for `abo-B07BL5VTQX`) and the 44 anchor categories of bundle-v3 is a canonical leaf
   (`packages/catalog-manifest/data/canonical-leaves.json`) and is created by a migration: `makyaj-masasi` by `20261022101000_catalog_v2_tree:133`
   (`INSERT ... ON CONFLICT (slug) DO NOTHING`), `kirlent` by `20261024090000_catalog_kirlent_leaf`, the rest by the v2 tree / capture migrations; every one has a
   placement rule from `20261024100000`. The live seed already holds `abo-B07BL5VTQX` under `makyaj-masasi` and kirlent products (seed metadata
   `packages/catalog-manifest/data/seed-v2-metadata.json`), which `apply` could not have written if the category were missing (`category_unusable` BLOCK,
   `seed-import.ts:1392-1393`). **No category needs to be created.** The preflight (7.1) re-checks existence, leaf and ACTIVE status for all 44 + 27 slugs.
10. **Live seed products in the four categories** (seed metadata; confirmed by the preflight): `klima` 2 (`a54f04f5-8a20-51cd-977c-f2d0bb819093` window AC,
    `0340618b-5d8d-5499-83f1-71cd48b730a8` split AC indoor, both WALL), `dolap` 3 (`1b7bcbda-707e-56bb-a8a3-18c9e88a3684`,
    `d4a4f47d-1d00-5214-ac4b-b827cdf04a29` (a cabinet-style space heater filed under dolap), `09be0eb3-45cb-5ca2-a93a-2bdb4d6dd3f2`, FLOOR), `vantilator` 2
    (`20352d4a-334c-5374-950a-d45949f0bc46`, `09da03b8-f0c2-55fb-a674-03079f06e9ca` tower fan, FLOOR), `vazo-obje` 3 (`e8101af2-76ab-54d2-a3f4-26b063d2776a`,
    `a65db66c-5f38-53af-8b6f-f2e03acd1611`, `395a0700-a379-5ed8-aa2a-0d3c1f2f62fc`, SURFACE).

## 4. Design

### 4.1 Committed widened table, snapshot and generator (no database access; architect A1)

- **05f3a owns and commits** `packages/catalog-manifest/data/category-roles-bulk-r1.json`: the full widened table, byte-identical to the server's
  `control-v1/category-roles-widened.json` (raw sha `4adf8758...`), pinned as a constant (`BULK_ROLES_SHA256` in `packages/catalog-manifest`, which 05f3-0
  exposes as `BULK_REVIEWED_PINS.bulkRolesSha256`). There is **no TypeScript port of `widen_roles` and no TS encoder**: the bytes are produced once by
  the reviewed Python tool, and the existing Python test path guards the derivation (7.3).
- `apps/api/prisma/seed/category-mount-widening-v3.json` (third mount-rule revision after widening v1 and narrowing v2): `schemaVersion: 1`,
  `derivedFrom: { categoryRolesSha256: "2eb2704c...", bulkRolesSha256: "4adf8758..." }`, `roles`: the four widened rows exactly as in the committed table.
- `apps/api/prisma/scripts/genCategoryMountWideningBulk.ts` (pattern `genCategoryMountWidening.ts`) reads the repository table and the committed bulk table,
  asserts both raw shas, parses both with `CategoryRolesSchema`, **diffs them**: the key sets are equal, exactly the four rows `klima`, `dolap`, `vantilator`,
  `vazo-obje` differ, and each differs only in `mounts` (the repository mounts are a prefix, the added mounts appended) and `originRules` (the repository
  rules kept, one rule per added mount); `role`, `carriesItems`, `defaultMount` and every other field equal (`bulk_roles_diff_unexpected` otherwise). It
  asserts the snapshot rows equal the four committed rows and emits one SQL VALUES row **per (category, added anchor)**:

  | slug | default_anchor | full widened allowed set | added_anchor | carries_items |
  |---|---|---|---|---|
  | klima | WALL | WALL, FLOOR | FLOOR | false |
  | dolap | FLOOR | FLOOR, WALL | WALL | true |
  | vantilator | FLOOR | FLOOR, SURFACE | SURFACE | false |
  | vazo-obje | SURFACE | SURFACE, FLOOR, WALL | FLOOR | false |
  | vazo-obje | SURFACE | SURFACE, FLOOR, WALL | WALL | false |

### 4.2 Migration `20261031090000_catalog_mount_widening_bulk/migration.sql` (generated, "Do not edit")

Same body as `20261027200000_catalog_mount_widening` (`migration.sql:1-31`), driven by the five rows:

- Leaf lookup by slug with `NOT EXISTS (child)`; a missing or non-leaf category is `RAISE NOTICE ... skipped` and `CONTINUE` (never an exception: a
  fresh database built from migrations has all four, a hand-made one may not).
- `INSERT ... VALUES (leaf, default_anchor, 'NONE', full widened set, carries_items, CURRENT_TIMESTAMP) ON CONFLICT (category_id) DO UPDATE SET
  allowed_anchors = array_append(category_placement_rules.allowed_anchors, frozen.added_anchor), updated_at = CURRENT_TIMESTAMP WHERE NOT (frozen.added_anchor
  = ANY(category_placement_rules.allowed_anchors))`. Append only: an existing rule keeps its default, fixture, carries/recess flags and any extra anchor an
  admin added; a rule that already has the anchor is not touched (not even `updated_at`). The CHECK `default_anchor = ANY(allowed_anchors)`
  (`20261003180000:95`) cannot fail because nothing is removed.
- For `vazo-obje` the two rows run in order FLOOR then WALL, so an untouched rule ends `[SURFACE, FLOOR, WALL]` (the widened order). If the rule row is
  missing, the first row inserts the full set and the second is a no-op.
- Counting (as built): `INSERT ... RETURNING (xmax = 0) INTO was_inserted` per row instead of `GET DIAGNOSTICS`, because `ROW_COUNT` cannot tell an inserted rule
  from an appended anchor; NULL (the `WHERE` skipped the row) counts as neither. One `RAISE NOTICE 'catalog_mount_widening_bulk: % anchor(s) appended, % rule(s) inserted'` at the end, and a NOTICE per
  category whose pre-state differs from section 3.5 (informational: "kept the differing admin rule of %", as `20261024100000:111-121`).
- Header comment: owner decisions 2026-10-29 with the four source cards, the snapshot and tool shas, "forward-only; documented inverse below", and the
  inverse as `--|` lines (section 6).
- Atomicity (architect A3): the whole body is **one `DO` block, i.e. one statement, which PostgreSQL executes atomically**; any exception inside it
  rolls back every row it changed, and a failed migration leaves Prisma's failed-migration row (P3009 recovery as in `CV2-03c-validation.md`). No claim is
  made about a wrapping `migrate deploy` transaction. No `SET LOCAL lock_timeout`: the block touches at most four rows of a ~100-row table, like every
  earlier rule migration.

### 4.3 Fresh databases and the seed

`seedPlacementRules` (`apps/api/prisma/seed/catalog.ts:409-437`) stays create-only from the unwidened repository table. On a fresh database
`migrate deploy` runs first (categories and rules exist from the v2 tree and placement migrations), this migration appends the anchors, and the seed's
`createMany({ skipDuplicates: true })` changes nothing, so fresh, upgraded and live databases converge on the widened rules. The CV2-05a7d test
"new rules use the live widened anchors" keeps passing unchanged (it covers the 05a7d rows only).

### 4.4 Consumers updated in the same change

- `apps/api/prisma/seed/placement-seed.test.ts` and any test that asserts the post-migration rule of these four categories on the e2e database.
- `apps/api/test/catalog-placement.e2e.ts` truth table: one product per widened category (effective set and `mountable` before/after).
- No API, web or mobile code change: they already read the rule (`placement.ts`, `MountSwitch.tsx`).

## 5. Data and pins

| item | value |
|---|---|
| repository role table (unchanged) | `packages/catalog-manifest/data/category-roles.json` `2eb2704c4fe0034d3fdfdc045b5fbd83af5c1a390a3560d6dd557d0b2dff6fd9` |
| widening (unchanged) | `tools/catalog-cv2/category-mount-widening.json` `93e323259f00d685dda87fe3aa5addb7e50e5df3348dc8b1e508ba8cd64a3b54` |
| widened table (bulk run `bulk_roles`), committed by 05f3a | `packages/catalog-manifest/data/category-roles-bulk-r1.json` `4adf8758c9bf4598471f80da20c5c4302bb80523ccaacd55f13a14964149bb54` |
| new snapshot | `apps/api/prisma/seed/category-mount-widening-v3.json` (sha recorded in the validation doc) |
| new migration | `20261031090000_catalog_mount_widening_bulk` (46th) |

The 05f3 importer (05f3-0) and the wave-2 attach use the same committed `category-roles-bulk-r1.json` for their gate recompute: one file, one pin.

## 6. Rollback

Prisma migrations are forward-only here. The documented inverse (`--|` lines in the header, run by an operator in one transaction only on an owner
decision) removes an added anchor only when the rule still equals the post-migration value exactly (set compare `@>`/`<@` against the widened set and the
unchanged default), e.g. `UPDATE category_placement_rules r SET allowed_anchors = array_remove(r.allowed_anchors, 'FLOOR'), updated_at = CURRENT_TIMESTAMP
FROM categories c WHERE c.id = r.category_id AND c.slug = 'klima' AND r.allowed_anchors @> ARRAY['WALL','FLOOR']::"AnchorType"[] AND r.allowed_anchors <@
ARRAY['WALL','FLOOR']::"AnchorType"[] AND r.default_anchor = 'WALL'` (one such statement per row of 4.1). Effect of an inverse after the bulk import: products whose own
`anchor_type` is the removed anchor stay placeable there (effective set = rule ∪ own anchor); other products of the category lose the option; saved designs
with such an item get the existing `ANCHOR_NO_LONGER_ALLOWED` warning (C1), never an error. A database restore is not needed for this change.

## 7. Rehearsal and acceptance

### 7.0 Pure run-2 anchor check (repo, before G-M0; architect B8 of the 05f3 review)

Once run 2 and the r4 freeze exist (05f2d), a pure check over the **full run-2 anchor set** (every r4 anchor record: category, mount, anchor type) against
the **expected post-05f3a live rule table** (migration chain of section 3.5-3.6 plus this migration, i.e. including `yatak-basligi` `[FLOOR]` and
`televizyon` `[WALL, SURFACE]`): expected **0** anchors outside. The result (count per category and anchor) goes into the validation doc; any non-zero row
stops G-M0 for a decision. Implemented as a test helper of 05f3-1 (`expectedLiveRules()` + `anchorsOutside()`), runnable on the committed r4 files.

### 7.1 Live read-only preflight (owner pane, before the deploy that carries the migration)

```sql
SELECT c.slug, c.status, NOT EXISTS (SELECT 1 FROM categories x WHERE x.parent_id = c.id) AS leaf,
       r.default_anchor, r.allowed_anchors, r.carries_items, r.accepts_recessed, r.default_recess_depth, r.default_fixture
FROM categories c LEFT JOIN category_placement_rules r ON r.category_id = c.id
WHERE c.slug = ANY($1)   -- the 4 widened slugs + the 44 bulk anchor categories + the 27 bulk override targets + makyaj-masasi
ORDER BY c.slug;
SELECT c.slug, p.anchor_type, count(*) FROM products p JOIN categories c ON c.id = p.category_id
WHERE c.slug IN ('klima','dolap','vantilator','vazo-obje') AND p.deleted_at IS NULL GROUP BY 1, 2 ORDER BY 1, 2;
```

Expected: every slug present, leaf, ACTIVE, with a rule; the four rules as in section 3.5; products as in section 3.10 (2/3/2/3, 10 in total). Any
difference is reported to the owner before the deploy (the migration stays correct, but the expected fingerprint below changes).

### 7.2 Restored live dump (ai-server, scratch database, runbook `CV2-05h-ops-runbook.md` 1.3-1.5)

Fresh dump, restore into `keyif_restore_rehearsal`, fingerprints F0-F9 (`apps/api/test/mount-widening-bulk-fingerprints.sql`; each table value is
`count:md5(string_agg(md5(to_jsonb(t)::text), '|' ORDER BY md5(to_jsonb(t)::text)))`, pk-independent), then `prisma migrate deploy` against the scratch URL only
(the 1.5 guard on the URL), fingerprints again, then the migration body a second time inside `BEGIN ... ROLLBACK`. The fingerprint file is pure SELECTs (no
function or temp object), so the BEFORE and AFTER captures run in a genuinely read-only session. `--set=default_transaction_read_only=on` would only set a
psql variable and protect nothing; use `PGOPTIONS`. Timestamps and floats are rendered by the session, so **all three files (before, after, second) must come
from the same client setup**: every capture command pins `TimeZone`, `DateStyle` and `extra_float_digits` (the local runner `SET`s the same three on each pg
client). Each row is hashed first (`md5(to_jsonb(t)::text)`) before aggregation, which keeps memory bounded on a 7,500-product table:

```bash
PGOPTIONS='-c default_transaction_read_only=on -c TimeZone=UTC -c DateStyle=ISO,MDY -c extra_float_digits=1' \
  psql -X -At -v ON_ERROR_STOP=1 -d keyif_restore_rehearsal -f apps/api/test/mount-widening-bulk-fingerprints.sql > before.txt
# prisma migrate deploy against the SCRATCH url only (runbook 1.5), then the same command > after.txt
```

**F9 is evidenced by one write session, rolled back**, exactly this sequence, run **only after `\conninfo` shows `keyif_restore_rehearsal`** (the sequence
checks that itself and quits before `BEGIN` on any other database; the migration NOTICE goes to stderr, so capture it, it is the evidence that the body ran
and changed nothing):

```bash
PGOPTIONS='-c TimeZone=UTC -c DateStyle=ISO,MDY -c extra_float_digits=1' \
psql -X -At -v ON_ERROR_STOP=1 -d keyif_restore_rehearsal 2> second-notices.txt <<'SQL'
SELECT current_database() = 'keyif_restore_rehearsal' AS on_scratch \gset
\if :on_scratch
\else
\echo 'STOP: not connected to keyif_restore_rehearsal'
\quit
\endif
\conninfo
BEGIN;
\i apps/api/prisma/migrations/20261031090000_catalog_mount_widening_bulk/migration.sql
\o second.txt
\i apps/api/test/mount-widening-bulk-fingerprints.sql
\o
ROLLBACK;
SQL
node apps/api/test/run-mount-widening-bulk.cjs compare before.txt after.txt second.txt second-notices.txt
```

`compare` fails F9 unless `second-notices.txt` holds exactly one `catalog_mount_widening_bulk: 0 anchor(s) appended, 0 rule(s) inserted` (a second file
alone could be a copy of `after.txt`), fails every equal-fingerprint whose value is `absent` (a table that is not there is never "equal"), and prints
`G-M GO` only when every check holds. Reading a NO-GO: an F2c line with `allowed=-` means the category or its rule row is **absent** on the copy: investigate,
do not proceed. Keep `before.txt`: the documented inverse (migration header) is valid only for the slugs whose BEFORE F2c line showed exactly the 3.5 pre-state.
The same set the 5db35a3 deploy rehearsal scripts (steps 10/12/18) compare, plus F2 split, F8 and a catch-all:

| fp | content | expected change |
|---|---|---|
| F0 | `_prisma_migrations`: count, names | 45 → 46, the new name added with its file checksum; nothing else |
| F1 | `categories` (all columns) | **equal** |
| F2a | `category_placement_rules` rows of every other category (all columns) | **equal** |
| F2b | the four rows, all columns except `allowed_anchors`, `updated_at` | **equal** |
| F2c | the four rows, `allowed_anchors` | klima `[WALL]→[WALL,FLOOR]`, dolap `[FLOOR]→[FLOOR,WALL]`, vantilator `[FLOOR]→[FLOOR,SURFACE]`, vazo-obje `[SURFACE]→[SURFACE,FLOOR,WALL]` (from the 7.1 pre-state if it differs: pre ∪ added, append order) |
| F3 | `products` (all columns, incl. `content_version`, `moderated_version`, `updated_at`), count | **equal** (267 seed + any other live rows) |
| F4 | `assets_3d`, `product_images`, `catalog_source_*`, `catalog_import_*`, `product_families`, `product_family_members` | **equal** |
| F5 | `users`, `vendor_profiles`, `vendor_members`, `admin_members` | **equal** |
| F6 | `designs`, `rooms` | **equal** |
| F7 | `placement_types`, `category_fields`, `proxy_mesh_templates` | **equal** |
| F8 | derived: per product, the effective anchor set and `mountable` from the SQL twins (`allowsAnchorSql`/`mountableSql`, as `run-mount-narrowing.cjs` phase 3) | changes **only** for products of the four categories: the 10 seed products of 3.10 gain the added anchors; `mountable` false→true for klima 2, dolap 3, vazo-obje 3 (vantilator stays false: no WALL); no other product changes |
| FX | catch-all: every public table except `category_placement_rules` and `_prisma_migrations`, one fingerprint per table plus a summary | **equal** (a table no earlier row lists cannot change unseen) |
| F9 | second run of the body (one session, rolled back, notices captured) | 0 rows changed, `updated_at` of the four rows unchanged, NOTICE `0 anchor(s) appended, 0 rule(s) inserted` |

The rehearsal output (counts, the F2c and F8 tables, the NOTICE lines) goes to the validation doc; the go line is only "G-M GO" when every row matches.

### 7.3 Local tests (no live access)

- `category-mount-widening-bulk.test.ts` (no DB): committed bulk table sha = `4adf8758...`; the diff against the repository table is exactly the four rows,
  only `mounts`/`originRules`, mounts appended (tamper cases: a fifth row, a changed default, a changed `carriesItems`, a reordered repository prefix, each
  `bulk_roles_diff_unexpected`); snapshot = the four committed rows; generated SQL = committed migration; exactly five VALUES rows; the
  `ON CONFLICT` clause only appends (no `default_anchor`, `default_fixture`, `carries_items`, `accepts_recessed`, `default_recess_depth`, no
  DELETE/DROP/ALTER/TRUNCATE); the historical snapshots (`category-placement-v1.json`, `category-support-v1.json`, `category-mount-widening-v1.json`,
  `category-mount-narrowing-v2.json`) and their migrations are byte-unchanged; `category-roles.json` sha is still `2eb2704c...` and
  `SEED_IMPORT_PINS` is untouched (seed `verifySeedInputs` on the committed pins still passes).
- Python guard (`tools/catalog-cv2/test_cv2_05f_categories.py`, one new test): `widen_roles(category-roles.json, category-mount-widening.json)` encoded with
  `run-cv2-05a7.py` `encode` is byte-equal to the committed `category-roles-bulk-r1.json` (sha `4adf8758...`).
- `apps/api/test/run-mount-widening-bulk.cjs` (pattern `run-mount-narrowing.cjs`; as built): scratch A = an empty `keyif_cv2_05f3a_scratch_<hex>_a` database taken
  to main's 45-migration chain with the real `prisma migrate deploy` (the new directory left out of a temporary migrations folder), plus fixtures (the ten
  seed products of 3.10, two bulk-like and four control products); fingerprints BEFORE; guard cases in rolled-back transactions (admin-edited rule with an
  extra CEILING keeps it and gets the anchor appended; admin default kept; rule already containing the anchor untouched incl. `updated_at`; rule row deleted
  → inserted with the full set; category made non-leaf → NOTICE, no write; category missing → NOTICE; carries/recess flags kept); the real `migrate deploy`
  of the full folder; fingerprints AFTER; the body again inside `BEGIN ... ROLLBACK` (F9 with its NOTICE); `compare` → G-M GO; the guarded inverse restores
  the four rules, changes nothing else and does not touch an edited rule; scratch B = empty → head in one deploy: the four rules are the widened sets and
  all 93 live rules equal `expectedLiveRules()`. It does **not** clone `keyif_catalog` (not touched by this work) and does **not** `migrate deploy` the
  catalogue e2e database (its chain differs from main's; the runner only reports its history); the API e2e ran on a scratch database built by `migrate deploy`
  plus the dev seed. `compare` and `anchors-check` (7.0) are database-free modes of the same script.
- API e2e (`catalog-placement.e2e.ts`): the four categories' effective sets and `mountable` after the migration.
- Checks: `pnpm --filter api test` scoped files, typecheck, lint, prettier, `git diff --check`.

## 8. Failure modes

| failure | effect | handling |
|---|---|---|
| an admin edited one of the four rules on live | pre-state differs from 3.5 | append-only still correct; NOTICE; 7.1 shows it before the deploy; F2c expectation recomputed from the real pre-state |
| an admin removed a rule row | migration inserts the full widened rule | same as 05a7d; reported by the NOTICE count |
| a fifth category later needs widening | not covered | a new widening revision (tools file v2 + snapshot v4 + migration); this snapshot is frozen |
| the committed bulk table drifts from `widen_roles` | wrong rows | Python byte-equality test and the TS diff test fail before commit |
| deploy order: importer (05f3) applied before this migration | the 19 records BLOCK `placement_anchor_not_allowed` under the strict bulk check | 05f3 plan prints them; nothing written; deploy 3a first |
| deploy of a branch without this migration after it ran live | Prisma reports an applied migration missing locally | standard: deploy only from `main` (AGENTS) |

## 9. Rollout and owner gates

1. Implement on a branch from `main` (one commit: snapshot, generator, migration, tests); independent architect review of this spec first, then code review.
2. Local: e2e + scratch rehearsal (7.3) green, validation doc `CV2-05f3a-validation.md`.
3. **G-M0 (owner):** the 7.0 pure anchor check (0 outside) and the 7.1 read-only preflight on live, output shown; owner confirms the pre-state (the product
   effect of section 10 Q1 is already accepted, 2026-10-30).
4. PR to `main` (owner authorises push/PR); merge.
5. **G-M (owner):** manual backup + restore rehearsal + `migrate deploy` rehearsal on the restored copy with F0-F9 (7.2); "G-M GO" line.
6. Deploy `infra/deploy.sh origin/main` (owner go). After deploy: F2c and F8 on live read-only (same queries), recorded.
7. This migration can ship alone or in the same deploy as the 05f3 importer image; it must be live before any `BULK_ABO` apply.

## 10. Decisions (2026-10-30)

- **Q1 Category-level widening — owner decided: widen at category level, as specified.** The owner accepted the side effects on live seed products: the
  split AC indoor unit and the window AC (klima) gain FLOOR and become mountable; the vases gain FLOOR and WALL and become mountable; the dolap rows gain
  WALL; tower fans gain SURFACE. `vazo-obje` keeps +WALL; the alternative of moving the decorative signs to `tablo` is not used.
- **Q2 Ship alone, first — decided.** 05f3a ships on its own, before the 05f3 importer, so the 05f3 plan is dry-run against the real widened live rules.
- **Q3 Do not edit `category-roles.json` — decided.** The widened table lives as reviewed data (`category-roles-bulk-r1.json`, committed and pinned by this
  part) next to the frozen repository table.

Nothing remains open for the owner in this part.
