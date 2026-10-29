# CV2-05v-1 — Product families data model: validation

Date 2026-10-28. Branch `feature/catalog-v2-next` (stacked on `feature/catalog-v2`). Implements row 05v-1 of
`CV2-05v-product-variants.md` rev 2 (D1, `ProductFamily`/`ProductFamilyMember`, triggers, M5 DB part) with the owner answers
Q1 = B, Q2 = representatives first, Q3 = an INACTIVE anchor holds back new siblings (Q2/Q3 affect only 05v-6; nothing in 05v-1
depends on them). Nothing is committed. `prisma generate` was not run. `keyif_catalog`, the dev API (3100), web (5273),
Metro and every tmux pane were not touched.

## Changed files

| File | Change |
|---|---|
| `apps/api/prisma/schema.prisma` | enum `FamilyAxis`; models `ProductFamily`, `ProductFamilyMember`; relation fields `Product.familyMember`, `VendorProfile.families` (no column on any existing table) |
| `apps/api/prisma/migrations/20261028120000_product_families/migration.sql` | new, additive, DDL only |
| `apps/api/src/catalog/product-families.ts` | new: constants, local `FamilyAxisName` union, stable constraint names, pure validators (no Prisma import) |
| `apps/api/src/catalog/product-families.spec.ts` | new: 4 unit tests |
| `apps/api/test/product-family.db-check.ts` | new: 33-test DB-check (e2e and scratch) |
| `apps/api/test/run-product-family.cjs` | new: reviewed runner (preflight, scratch preservation + rollback proof, e2e deploy, db-check x2) |
| `apps/api/vitest.product-family.config.ts` | new |
| `apps/api/package.json` | script `test:product-family:reviewed` |

Not touched: `packages/catalog-manifest` (other agent), `docs/tasks/catalog/CV2-03-assets-handoff.md`, `docs/tasks/catalog/assets/`.

## Migration content (`20261028120000_product_families`)

- Enum `FamilyAxis`; tables `product_families(id, vendor_id, created_at)` and
  `product_family_members(product_id PK, family_id, label, axis, colour_hex, is_default, sort_order, created_at)`.
- FKs, all `ON DELETE CASCADE`: family.vendor -> vendor_profiles, member.product -> products, member.family -> product_families.
- Indexes: `product_families_vendor_id_idx`, `product_family_members_family_id_sort_order_idx`, unique
  `(family_id, label)`, partial unique `product_family_members_one_default ON (family_id) WHERE is_default`.
- CHECKs: `product_family_members_label_valid` (btrim length 1..40 and label = btrim(label)),
  `product_family_members_colour_hex_valid` (`^#[0-9a-f]{6}$`), `product_family_members_colour_axis` (hex only on COLOUR/COLOUR_SIZE).
- Immediate BEFORE triggers `products_vendor_immutable_trg` (`UPDATE OF vendor_id` on products, also standalone products) and
  `product_families_vendor_immutable_trg`; same value allowed, any change refused (SQLSTATE 23514, constraint =
  `products_vendor_immutable` / `product_families_vendor_immutable`).
- Deferred constraint triggers (function `product_family_members_object_only`): on `product_family_members` INSERT/UPDATE,
  `products UPDATE OF vendor_id, is_bundle, kind`, `product_families UPDATE OF vendor_id`. They refuse at COMMIT a member that is not
  OBJECT (`product_family_members_object_only`), is a bundle (`product_family_members_not_bundle`) or has a vendor different from
  the family's (`product_family_members_vendor_match`); rows already gone at commit (cascades) are skipped.
- No UPDATE/INSERT/DELETE of any existing row, no backfill, no column added to `products`.
- Operator reset / rollback script (transactional; refuses when any family row exists; deletes the `_prisma_migrations` row so a later
  `migrate deploy` re-applies). Exercised by the runner on scratch (guard refusal with a family row, then success, then schema and
  fingerprints equal to the pre-migration state). Run it only while the importer is idle: `DROP TRIGGER ... ON products` takes a
  table lock, hence `lock_timeout = 5s`. The authoritative text is `OPERATOR_RESET_SQL` in `apps/api/test/run-product-family.cjs`:

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$ BEGIN
  IF to_regclass('public.product_families') IS NULL OR to_regclass('public.product_family_members') IS NULL THEN
    RAISE EXCEPTION 'product family tables are missing; nothing to roll back';
  END IF;
  IF EXISTS (SELECT 1 FROM product_family_members) OR EXISTS (SELECT 1 FROM product_families) THEN
    RAISE EXCEPTION 'family data exists; use the 05v-6 batch rollback first';
  END IF;
END $$;
DROP TRIGGER "product_families_member_guard_trg" ON "product_families";
DROP TRIGGER "products_family_member_guard_trg" ON "products";
DROP TRIGGER "product_family_members_object_only_trg" ON "product_family_members";
DROP TRIGGER "product_families_vendor_immutable_trg" ON "product_families";
DROP TRIGGER "products_vendor_immutable_trg" ON "products";
DROP FUNCTION "product_family_members_object_only"();
DROP FUNCTION "product_families_vendor_immutable"();
DROP FUNCTION "products_vendor_immutable"();
DROP TABLE "product_family_members";
DROP TABLE "product_families";
DROP TYPE "FamilyAxis";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261028120000_product_families';
COMMIT;
```

- **Deploy note (live, review finding 3).** `ADD FOREIGN KEY` and `CREATE TRIGGER` take SHARE ROW EXCLUSIVE on `products` and
  `vendor_profiles`; instantaneous on empty tables, but if the migration waits behind a long transaction, product writes queue behind it.
  Deploy with the importer idle (next to the backup step) and set a `lock_timeout` for the migration session (e.g. `PGOPTIONS='-c lock_timeout=5s'`
  on the migrate command) so a stuck lock fails the migration instead of stalling writes.

## Checks and exact outputs

### Reviewed runner (`pnpm --filter @keyif/api test:product-family:reviewed`)

Read before running (it forces `keyif_catalog_e2e`, refuses anything else, creates one `cv2_05v1_<32 hex>` scratch DB and drops
it, never resets/seeds, watches 3100/5273). First attempt failed before any migration with
`scratch data copy failed: duplicate key value violates unique constraint "categories_slug_key"` (migrations seed reference rows
in the scratch DB; fixed by truncating before the copy; scratch dropped, e2e untouched). Second run, final line:

```
{"dir":"/var/folders/km/m2n5sdw57ng459j40qfmgvtm0000gn/T/cv2-05v1-product-family-34a8f5c2-cd92-4041-af8d-62892e554124","scratchDropped":true,"scratchDbCheckExit":0,"e2eDbCheckExit":0,"liveUnchanged":true}
```

Evidence (private dir above, `evidence.json`):

- Preflight on e2e: 32 prior migrations each with exactly one successful row and the file checksum; new migration pending.
  Migration file sha256 `12939b5ed6918bebd01c600498a05bcc6a4edd39c4e3bd8a66a04879a6e654ad`.
- **Scratch preservation.** Fresh scratch DB, 32 prior migrations applied from raw SQL, then every public table of e2e copied in
  (57 tables, 11,425 rows incl. products 86, assets_3d 72, product_images 61, designs 12, bundle_members 4, product_variants 31,
  vendor_profiles 74, categories 125, users 263). Per-table `count:md5(jsonb_agg ordered)` fingerprints before and after applying the
  new migration: `afterEqual: true` for all 57 tables (e.g. products `86:ee3e043569aac9fc699bf916c5cc1676`, assets_3d
  `72:5e4b626e1349c9b084b4acadfb7877dd`, product_images `61:679187ea0dbc177db25d8de9d6772389`, designs
  `12:de82035a532006c1680f06aa68a6bb09`, bundle_members `4:b0cbd0bf8ed28b4bda233eb399acea2e`). New tables hold 0 rows.
- **Schema delta (structural snapshot of tables, columns, indexes, constraints, triggers, functions, enums, types):** only
  additions, nothing removed or changed: 2 tables, 11 columns, 6 indexes, 11 constraints, 5 triggers, 3 functions, 4 enum labels, 3 types.
- **Scratch db-check:** `Tests 33 passed (33)`, exit 0 (includes the scratch-only deferred-backstop test).
- **Rollback proof:** after the db-check the fingerprints still equal the pre-migration ones; after the DROP script above the
  fingerprints equal pre-migration and the structural snapshot hash equals the pre-migration hash
  (`61a12b1dca8931e48c17948f5b52dfcf4c1fd87ad67e33a9c56bba307f6e4b34`, `residual: {}`).
- **Re-apply** after rollback: snapshot hash equals the first apply (`eaaafd6face3116bfe1590894e28076ad828b5f989627beb4f5644c53fb8ac17`).
- **e2e:** `prisma migrate deploy` applied only `20261028120000_product_families` (exit 0, "All migrations have been successfully
  applied", log `migrate-deploy-e2e.log`); fingerprints of the other 57 tables identical around the deploy
  (`existingTablesEqual: true`); history check afterwards clean (33 migrations, one successful row each, checksums equal).
  e2e db-check: `Tests 32 passed | 1 skipped (33)`, exit 0 (the skipped one is the scratch-only test).
- Fixture cleanup, both targets: leftovers `{p:0,f:0,m:0,v:0,u:0}`, family/member row counts back to 0, fingerprints of the preserved
  tables (products, categories, vendor_profiles, users, product_images, product_variants, assets_3d, bundle_members, designs)
  unchanged by the whole db-check (`preservation.equal: true`).
- Dev API 3100 `[19773]` and web 5273 `[89088]` listener pids identical before and after.

### What the 33 db-check tests prove

Metadata (history row + checksum on e2e, exact columns/types/defaults, no family column on products/vendor_profiles, enum labels,
validated CHECKs, FK `ON DELETE CASCADE`, index set incl. the partial unique definition, trigger enabled state/timing/deferral/columns
and function bodies equal to the migration file); valid families (two families, same label in two families, defaults, 40-char label
and 1-char label); PK = one family per product; labels empty / spaces / leading / trailing / 41 chars refused
(`product_family_members_label_valid`); hex `#ABCDEF`, `#abc`, `red`, `#1a2b3`, `#1a2b3cd`, `1a2b3c`, empty refused; hex with axis SIZE/OTHER
refused (`..._colour_axis`); duplicate label (23505 `..._family_id_label_key`), second default (23505 `..._one_default`); UPDATE variants of those;
at COMMIT: bundle member, SURFACE member (with profile), cross-vendor member (both write orders, incl. moving a member to a
foreign-vendor family) and turning a member into a bundle all refused with the named constraint and nothing persisted; leaving the
family and becoming a bundle in one transaction is allowed; `products_kind_immutable` still refuses kind change on a member;
`products.vendor_id` change refused for standalone and member products, same value allowed; `product_families.vendor_id` change
refused (empty and populated family), same value allowed; scratch only: with each immediate guard disabled inside a rolled-back
transaction the deferred triggers still refuse the drift (`product_family_members_vendor_match`); deleting one member product leaves
siblings and the family; deleting a family leaves the products; deleting a fixture vendor cascades to families, memberships and products.

### Unit, typecheck, lint, Prisma

```
pnpm --filter @keyif/api test           -> Test Files 36 passed (36), Tests 544 passed (544)
pnpm --filter @keyif/api typecheck      -> exit 0
pnpm exec eslint . --max-warnings 0     -> exit 0, no output (whole repo)
prisma validate                         -> "The schema at prisma/schema.prisma is valid"
prisma migrate diff --from-config-datasource (e2e, after deploy) --to-schema prisma/schema.prisma --script
  -> only DROP INDEX "products_search_vector_idx" and DROP INDEX "store_locations_geom_idx"
     (pre-existing, Prisma cannot represent those GIN/GIST indexes); no drift for the new objects incl. the partial unique index.
```

## Deviations from the spec

1. **Migration directory name.** The spec named `20261028090000_product_families`, but that timestamp is already
   `20261028090000_catalog_import_provenance` (05b-2, committed). The migration is `20261028120000_product_families`; the spec text
   (§3.1 and the 05v-1 row) is updated to the real name.
2. **409 `FAMILY_MEMBER_NOT_BUNDLE` preflight is not in 05v-1.** The spec places the service preflight, the `VendorProductsController.update`
   call and the `http-exception.filter.ts` mapping in 05v-2 (file list and §3.1 "Service guard / HTTP contract (05v-2)"), and the
   05v-1 file list has `product-families.ts` as pure helpers only. 05v-1 delivers the DB trigger (with the stable constraint name in
   `FAMILY_CONSTRAINTS.notBundle`); until 05v-2, a vendor PATCH that turns a family member into a bundle would surface as a raw error,
   but no family rows exist anywhere yet, so there is no reachable case.
3. **Constraint name for a cross-vendor member** is `product_family_members_vendor_match` (now recorded in spec §3.1; the 05v-2 filter must map it); the spec only said vendor failures use "the
   respective immutable constraint names" (which applies to the UPDATE guards, and those names are used). A non-OBJECT member uses
   `product_family_members_object_only`.
4. **Extra index** `product_families_vendor_id_idx` (`@@index([vendorId])`) so that deleting a vendor does not scan `product_families`.
5. **No `Product.familyMember` generated types.** `prisma generate` was not run, so `src/generated/prisma` (git-ignored) does not know the new
   models. Nothing in `src` uses them yet (the helper module defines its own `FamilyAxisName` union); the DB-check uses raw SQL. 05v-2
   needs `pnpm --filter @keyif/api prisma:generate` (local-generated, ignored by git) before it can use Prisma delegates.
6. **Database state change outside scratch:** the runner applied the new migration to `keyif_catalog_e2e` with `prisma migrate deploy`
   (required for the e2e DB-check; the task allowed e2e). `keyif_catalog` does not have it.
7. **Scratch-only test** disables the immediate immutability triggers transactionally (`ALTER TABLE ... DISABLE TRIGGER` takes SHARE ROW
   EXCLUSIVE on `products`) to prove the deferred backstop; it is skipped on e2e to avoid blocking writers on the shared `products` table there.

## Problems found outside this task (not changed)

- `apps/worker/test/run-catalog-import.cjs:48` hard-coded the latest migration (fixed in the follow-up below).
- Other reviewed runners that require "no pending migration" on e2e (`test:surface-admission:reviewed`) are satisfied now that e2e has the new
  migration; they would have failed while it was pending.

## Follow-ups (2026-10-28, after the first report) — item 1 is superseded by the re-cut section at the end (label rule moved into the migration CHECK, names changed)

1. **Control characters in labels (decision: application layer, migration unchanged).** The applied migration SQL and its checksum on
   `keyif_catalog_e2e` are unchanged. The database CHECK `product_family_members_label_valid` only trims spaces, so a label such as
   `"\n"` still passes it (asserted in the unit test). Control characters (Unicode `Cc` incl. NUL, tab, newline, DEL, C1) and the line/paragraph
   separators U+2028/U+2029 are rejected in the application layer: pure `hasFamilyLabelControlCharacters`, `isAcceptableFamilyLabel` and the
   application code `FAMILY_LABEL_CONTROL_CHARACTERS` (`family_label_control_characters`) in `apps/api/src/catalog/product-families.ts`,
   returned by `familyMemberProblem`. 05v-2 must call `isAcceptableFamilyLabel` in the DTO/validator (and the importer in 05v-6/05v-5 label
   output). `pnpm --filter @keyif/api exec vitest run src/catalog/product-families.spec.ts`: 5 passed (5).
2. **`apps/worker/test/run-catalog-import.cjs` guard.** It no longer requires the 05b-2 migration to be the last one: it requires
   `20261028090000_catalog_import_provenance` to exist, checks (applied once, checksum equal; 05b-2 itself may still be pending) every
   migration up to and including it, applies only those to the scratch DB, and lets later migrations merely exist (e2e still gets pending
   ones through `prisma migrate deploy`). Result of `node apps/worker/test/run-catalog-import.cjs` (default flags): scratch migration
   32 applied, 1 later migration ignored, preserved true; DB-check `dbCheckExit: 0`, scratch dropped. The first run failed one worker
   DB-check assertion that was already stale since commit 21c4318 (committed seed metadata): `local-seed --profile local-catalog` on the
   e2e environment now stops with `unexpected_target` (before any connection) instead of `seed_metadata_unavailable`; the assertion in
   `apps/worker/test/catalog-import.db-check.ts` was updated accordingly. Worker typecheck and eslint (`apps/worker/test`) exit 0.

## Open questions

- The local dev DB `keyif_catalog` still needs the migration in a separate step (`prisma migrate deploy`), after which the runner's
  preflight for that DB is unnecessary; it must also run `prisma generate` for 05v-2.


## Re-cut after the independent review (2026-10-28, `CV2-05v-1-review.md`: CHANGES REQUIRED, resolved)

The migration was unreleased (only `keyif_catalog_e2e` had it), so it was edited in place; no follow-up migration. e2e was reset with the
operator script (e2e had no family tables or history row when the runner started, so the runner's `--reset-e2e-migration` step was not
needed) and the runner re-applied the new file: sha256 `2916a701619577fd2c7c8000e59dc8ce176d6f088712853e5012fb993ec1abf5`,
`migrate deploy` exit 0, history clean. `keyif_catalog` was never touched.

| Finding | Resolution |
|---|---|
| 1 race (write skew on `is_bundle`) | membership lookup now `... FOR SHARE OF p`. Two-connection tests: race 1 (check holds the lock, a concurrent `is_bundle=true` update fails with 55P03 under `lock_timeout`), race 2 (a membership COMMIT waits behind an uncommitted `is_bundle` update, re-reads it and is refused with `product_family_members_not_bundle`; product stays a bundle, no membership) pass on both targets |
| 2 rollback script | transactional, `lock_timeout`, emptiness guard, deletes the `_prisma_migrations` row; runner proves the guard refuses with a family row present (rows and history row intact), then the reset restores schema snapshot hash and fingerprints and removes the history row (scratch uses a stand-in `_prisma_migrations` table) |
| 3 lock queueing | deploy note above (importer idle, `lock_timeout`) |
| 4 label rule | DB CHECK `product_family_members_label_valid` now also requires `IS NFC NORMALIZED` and rejects Cc, the Unicode Cf set, U+2028/2029 and every Zs except U+0020 (ARE bracket list in the migration). App layer in `product-families.ts`: `normalizeFamilyLabel` (NFC), `hasFamilyLabelForbiddenCharacters`, `familyLabelProblem`, `isAcceptableFamilyLabel`, `FAMILY_LABEL_PROBLEMS`; `familyMemberProblem` returns only database constraint names. Parity test: for every BMP code point the CHECK and `isAcceptableFamilyLabel` agree (62,783 accepted, 704 rejected, identical sets; the first run found U+0890/0891, now in the CHECK) plus supplementary samples. 05v-2 DTO and the 05v-6/05v-5 importer path must call `normalizeFamilyLabel` then `isAcceptableFamilyLabel` (the CHECK is the backstop for the raw-SQL importer). Caveat: the CHECK's Cf list is a fixed snapshot; if Node's Unicode tables gain new Cf characters the parity test fails and the list needs a reviewed update |
| 5 tests | added: hot-path member update with same-value guarded columns, member move between two families of one vendor, the two race tests, 21 more label cases (newline, tab, CR, DEL, C1, NBSP, ideographic/em space, zero-width, bidi, BOM, soft hyphen, line/paragraph separator, tag char, NFD), parity test, WHEN-clause and `FOR SHARE` assertions, deviation 7 wording fixed |
| 6 WHEN clause | both deferred guard triggers on `products` and `product_families` carry a `WHEN (... IS DISTINCT FROM ...)` so no-op SETs queue no event; asserted via `pg_get_triggerdef` |
| 7 runner | `liveUnchanged` renamed `devListenersUnchanged`; a listener PID change is a warning only (dev API runs in watch mode); `databaseUrlWasRedirectedToE2e` recorded in the evidence (true here: `.env` names `keyif_catalog`, always redirected to e2e) |
| 8 comment | `schema.prisma` comment names `product_family_members_vendor_match` |

Final run (`pnpm --filter @keyif/api test:product-family:reviewed`, no flags):
`{"dir":"/var/folders/km/m2n5sdw57ng459j40qfmgvtm0000gn/T/cv2-05v1-product-family-9970ba36-4b52-461a-8656-edbff2b7ee47","scratchDropped":true,"scratchDbCheckExit":0,"e2eDbCheckExit":0,"devListenersUnchanged":true}`.
Scratch db-check `59 passed`; e2e db-check `58 passed | 1 skipped`; scratch preservation `afterEqual: true` (57 tables), existing e2e tables
equal around the deploy; rollback snapshot hash equals pre-migration (`5c94bb39...`), re-apply equals first apply (`73a8cd75...`);
fixtures cleaned, preserved fingerprints unchanged on both targets. `pnpm --filter @keyif/api typecheck` exit 0, `eslint . --max-warnings 0`
exit 0, api unit tests 36 files / 546 passed (the product-families spec has 6 tests).
