# CV2-05v-1 independent code and database-safety review

Date 2026-10-28. Reviewer: Code Reviewer sub-agent. Branch `feature/catalog-v2-next`, uncommitted change.
Scope: schema.prisma, migration `20261028120000_product_families`, `product-families.ts` (+ spec), `product-family.db-check.ts`,
`run-product-family.cjs`, `vitest.product-family.config.ts`, `package.json` script, `CV2-05v-1-validation.md`.
Review only: no code edited, no DB command, no runner, no network. Cheap checks run: `pnpm --filter @keyif/api typecheck` exit 0;
`vitest run src/catalog/product-families.spec.ts` 5 passed (the implementer's label follow-up already added a 5th test since the
validation doc was written).

## Verdict: CHANGES REQUIRED (one small, targeted fix in the migration; everything else is approvable)

The design is sound and the evidence is unusually strong (preservation fingerprints, rollback and re-apply proof, 33 DB-checks,
structural snapshot delta). The migration is additive and safe for a live DB. One real concurrency gap in the deferred guard
(finding 1) contradicts the spec's "DB triggers remain authoritative under races" and is a one-line fix that is cheap now and
costs a second migration after commit. The remaining findings are small.

## What I verified and found good

- Additive only: 2 tables, 1 enum, 3 functions, 5 triggers, no column on any existing table, no DML. New FKs reference existing
  tables, but both child tables are empty, so no validation scan. DDL is valid PostgreSQL (CONSTRAINT TRIGGER with an `UPDATE OF`
  column list, `RAISE ... USING ERRCODE/CONSTRAINT/TABLE` are the same constructs already used by `products_kind_immutable` and
  the 03c surface triggers).
- Names match what Prisma would generate (`_pkey`, `_fkey`, `_idx`, `_key`; longest identifier 46 chars < 63). Enum `FamilyAxis`,
  `@map`s, `onDelete: Cascade` on all three relations, `@@unique([familyId,label])`, `@@index`es all match the SQL. `Product.familyMember`
  as an optional one-to-one works because `productId` is the `@id`. `prisma migrate diff` after deploy showed only the two
  pre-existing GIN/GIST indexes, so no drift for the partial unique index, CHECKs or triggers.
- `products_vendor_immutable_trg` is `BEFORE UPDATE OF vendor_id`: it fires only when `vendor_id` is in the SET list, then does one
  `IS DISTINCT FROM` comparison, so the hot-table cost is negligible. Same-value updates pass. I searched `apps/api/src`,
  `apps/worker/src`, seeds and the e2e tests: nothing sets `vendor_id` on an existing product except the dev seed upsert
  (`prisma/seed/catalog.ts:608`, `update: data` includes `vendorId`, same value because the vendor is resolved by slug, so allowed).
  The 05b-2 importer (`apps/worker/src/catalog-import/apply.ts`) only INSERTs products and later updates `moderated_version`.
  Trigger ordering with `products_content_touch_trg` / `products_search_vector_trg` is harmless (an exception aborts the statement).
- Deferred triggers: a row already deleted at commit (cascade) is skipped; leaving the family and becoming a bundle in one
  transaction is accepted (final state wins), which also demonstrates real deferral; the three constraint names are distinct.
- Cascades: vendor delete -> families -> members and vendor delete -> products -> members are both CASCADE and tested. Provenance
  tables (RESTRICT) are not touched by 05v-1. Member product delete leaves siblings and family; family delete leaves products.
- The vendor PATCH path (`vendor-products.controller.ts:243`) only passes `isBundle` when provided and never `vendorId`, so
  nothing in the existing API can now fail on vendor immutability.
- Runner isolation: DB name is forced to `keyif_catalog_e2e` or one `cv2_05v1_<32 hex>` scratch (name generated in-process, hex only),
  `urlFor()` is the only URL builder, `prisma migrate deploy` and the vitest child get an explicit minimal env with the forced URL
  (the child also re-asserts the DB name and port), `TRUNCATE` and `session_replication_role=replica` run only on the scratch client,
  and only this one migration may be pending on e2e (any other pending/failed migration aborts in preflight). `keyif_catalog`
  is never connected to by any code path. Pass.
- Test quality: the 33 DB-checks (4 metadata + 2 valid + 5 label + 7 hex + 2 axis + 1 dup/default + 1 update + 5 guards + 3 vendor + 3 delete)
  cover every claim in the spec's 05v-1 acceptance column, assert SQLSTATE plus the named constraint, check that nothing persists
  after a refused COMMIT, and compare function bodies with the migration file.

## Findings

### 1. [Medium, fix before commit] Deferred membership guard has a write-skew race on `is_bundle`
`migration.sql:112-118` (the lookup `SELECT ... FROM product_family_members m JOIN products p ... WHERE m.product_id = pid`).

Tx A inserts a membership for product P (the FK takes only `FOR KEY SHARE` on P). Tx B concurrently runs
`UPDATE products SET is_bundle = true WHERE id = P` (`FOR NO KEY UPDATE`, which does not conflict with KEY SHARE). Each deferred
check runs at its own COMMIT and, under READ COMMITTED, sees only committed data: A's check sees `is_bundle=false`, B's check sees no
membership (A uncommitted). Both commit and a bundle becomes a family member. Kind, vendor and family-vendor are immutable, so
`is_bundle` is the only racing attribute. The spec (§3.1, 05v-2 acceptance "trigger race") expects the DB to be authoritative under races.

Fix: take a row lock on the product in the check so the two commits serialize:
`... WHERE m.product_id = pid FOR SHARE OF p;` (PostgreSQL allows `FOR SHARE OF p` in the join). Then A's commit-time check blocks
while B holds the uncommitted update (and re-reads the new version after B commits, raising `not_bundle`), and B's UPDATE blocks
while A holds the share lock; whichever commits second sees the other's state. Cost: one row lock per checked member (the
importer's ~7,000 member inserts), negligible. Add a two-connection DB-check (observer + work already exist): work inserts
membership uncommitted, observer `UPDATE ... is_bundle=true` must block (use `lock_timeout`), or after both attempts commit the final
state must not be {member AND bundle}.

Migration handling: `20261028120000_product_families` is already applied to `keyif_catalog_e2e`, so editing the file changes the
checksum and the history check will (correctly) fail. Since nothing is pushed, either (a) edit in place and on e2e (disposable) run the
documented DROP script plus `DELETE FROM _prisma_migrations WHERE migration_name='20261028120000_product_families'` and let the
runner re-deploy (owner/operator step; the runner itself never does this), or (b) add `20261028121000_product_family_guard_lock` with
`CREATE OR REPLACE FUNCTION`. (a) keeps one migration; both are acceptable. Fold finding 4 into the same re-cut if you choose (a).

### 2. [Low] Rollback script is incomplete for an operator
`CV2-05v-1-validation.md` rollback block and `run-product-family.cjs:60-72`.
It is correct for the schema objects (valid order, proven on scratch) but: (i) it is not wrapped in `BEGIN/COMMIT`; (ii) it does not
leave `_prisma_migrations` consistent (a later `migrate deploy` will think the migration is applied; the row must be removed or the
migration marked rolled back with `prisma migrate resolve --rolled-back`, which only works for failed rows, so deleting the row
is the practical path); (iii) `DROP TABLE` silently destroys data if any family rows exist. Fix: document the operator script as
`BEGIN; DO $$ BEGIN IF EXISTS (SELECT 1 FROM product_family_members) OR EXISTS (SELECT 1 FROM product_families) THEN RAISE EXCEPTION 'family data exists; use the 05v-6 batch rollback first'; END IF; END $$; <drops>; DELETE FROM _prisma_migrations WHERE migration_name = '20261028120000_product_families'; COMMIT;`. DROP TRIGGER on `products` takes an
ACCESS EXCLUSIVE lock, so run it when the importer is idle.

### 3. [Low] Lock queueing on `products` and `vendor_profiles` during the live deploy
`migration.sql:46` (FK to `products`), `:75` and `:140` (triggers on `products`), `:35`-region FK to `vendor_profiles`.
`ADD FOREIGN KEY` and `CREATE TRIGGER` take SHARE ROW EXCLUSIVE on the referenced/target table. The statements are instantaneous on
empty tables, but if the migration waits behind a long transaction (an importer apply, a long report query in a write txn), every
product write queues behind it. Operational fix, no code change required: deploy with the importer idle (add to the deploy checklist
next to the backup step) and, if desired, put `SET LOCAL lock_timeout = '5s';` first in the file so a stuck lock fails the migration
instead of stalling writes (verify the `SET LOCAL` behaviour in Prisma's multi-statement apply on scratch before relying on it).

### 4. [Low] Label validation: the application rule still lets invisible and non-ASCII-space characters through
`product-families.ts:40-57` (follow-up in progress), `migration.sql:54`.
Answering the open question: yes, control characters should be refused, but `\p{Cc}` + U+2028/2029 is not enough. Still accepted:
format characters (zero-width space/joiner U+200B-200F, bidi marks U+202A-202E and U+2066-2069, BOM U+FEFF, soft hyphen U+00AD)
and non-ASCII spaces (NBSP U+00A0, U+3000, ...) in leading/trailing/standalone position, e.g. `"Gri "` and `"​"` are valid
1-code-point/visually-blank labels, and `"Gri"` vs `"Gri​"` are distinct under `UNIQUE(family_id,label)`. Suggested rule:
reject `/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u`, reject any `\p{Zs}` other than U+0020, and `normalize('NFC')` before storing and comparing.
Two structural points: (a) the importer (05v-6) is a separate package and writes with raw SQL, so an `apps/api`-only helper does not
protect that writer. Either move the validator into a package both import (e.g. `packages/catalog-manifest`) or add the DB CHECK as a
backstop (tables are empty, so a stricter CHECK is free now: `CHECK ("label" !~ '[\u0001-\u001f\u007f-\u009f ​-‏  ‪-‮⁠-⁤⁦-⁩﻿]')`,
to be tested on scratch since regex escape behaviour is locale/encoding dependent). I recommend the CHECK in the same re-cut as
finding 1; if you keep the migration untouched, accept app-only validation but record in 05v-6 that the worker must call the shared
validator. (b) `familyMemberProblem` mixes DB constraint names and the app code `family_label_control_characters` in one return
value documented as "constraint name"; harmless, but update the doc comment so 05v-2's HTTP mapping does not match it against
`FAMILY_CONSTRAINTS`.

### 5. [Low] Test gaps worth closing in the same pass
`product-family.db-check.ts`.
1. No positive hot-path test: an ordinary `UPDATE products SET name=..., price=..., is_bundle=false` (same value) on a member
   product must commit (this is exactly what the vendor PATCH and the seed upsert do once families exist). Add it.
2. No positive test for moving a member between two families of the same vendor (`UPDATE product_family_members SET family_id`).
3. No concurrency test (see finding 1).
4. Label tests do not pin the known gap (newline, tab, NBSP accepted by SQL); add a case documenting the chosen behaviour once finding 4
   is decided, so the stricter rule cannot regress silently.
5. Minor inaccuracy: `CV2-05v-1-validation.md` deviation 7 says the scratch-only test would take ACCESS EXCLUSIVE on `products`;
   `ALTER TABLE ... DISABLE TRIGGER` takes SHARE ROW EXCLUSIVE. Skipping it on e2e is still right.

### 6. [Nit] Avoid queueing deferred events for no-op updates
`migration.sql:140-143`. `AFTER UPDATE OF vendor_id, is_bundle, kind` queues one deferred event per updated row whenever those columns
are in the SET list, even if unchanged (seed upsert; vendor PATCH carrying `isBundle`; later bulk importer updates). Add
`WHEN (OLD.vendor_id IS DISTINCT FROM NEW.vendor_id OR OLD.is_bundle IS DISTINCT FROM NEW.is_bundle OR OLD.kind IS DISTINCT FROM NEW.kind)`
(allowed on constraint triggers). Cost is small today; this keeps the hot table free of per-row work. Do it in the same re-cut.

### 7. [Nit] Runner `liveUnchanged`
`run-product-family.cjs:159, 238-241`. It compares listener PIDs of 3100 and 5273 only. The API dev server runs in watch mode, so an
unrelated source edit while the runner is going restarts the PID and fails an otherwise green run; 8082 is not watched; and the name
implies "keyif_catalog untouched", which the PID check cannot prove (the real proof is that no code path builds a keyif_catalog URL, which
I verified). Rename to `devListenersUnchanged`, and consider reporting a PID change as a warning rather than exit 1. Also log when
`DATABASE_URL` pointed at `keyif_catalog` and was redirected to e2e, so the redirect is never silent.

### 8. [Nit] Comment accuracy in schema.prisma
`schema.prisma:662-663`: the comment says a member's vendor equality is enforced by `product_family_members_object_only`; the failing
constraint for that case is `product_family_members_vendor_match` (the trigger function is `..._object_only`). Fix the comment.

### 9. [Info] Behaviour to carry into later parts (not defects)
- `UNIQUE(family_id,label)` and the partial unique default index are not deferrable: swapping the default or two labels inside one
  transaction must clear before setting (matters for 05v-6 anchor handling). The index also does not require a default to exist; reads
  must fall back as the spec says.
- Vendor "remove" is a soft delete (`status DELETED`, `deletedAt`), so a removed member keeps its row, label and possibly the default
  slot; 05v-2's visibility predicate and 05v-6's attach/"deleted anchor -> siblings STAGED" rules must account for it. Hard deletes
  (vendor delete, importer rollback) cascade correctly.
- Nothing in the DB prevents a family with 0 or 1 members (member deletion leaves the family); the spec assigns this to 05v-2 reads
  (`family: null` below 2 visible) and 05v-6 (no zero-member orphans). Fine.
- `products_vendor_immutable` is a new global invariant on every product (spec-mandated, includes standalone). Any future vendor
  merge or ownership transfer feature will need an explicit, reviewed `DISABLE TRIGGER` path. A seed whose product changes vendor slug
  between runs would now fail with `products_vendor_immutable` (dev-only).
- The deferred vendor triggers on `products`/`product_families` are effectively defence in depth (the immediate guards fire first);
  the reachable vendor-mismatch path is a cross-vendor membership INSERT/UPDATE, which is tested.

## Deviations 1-7 and the open question

1. Directory name `...120000`: accepted (090000 already taken by 05b-2). Update the spec text (§3.1 path and the 05v-1 row) to the real name.
2. 409 `FAMILY_MEMBER_NOT_BUNDLE` preflight deferred to 05v-2: accepted, consistent with spec §3.1 "(05v-2)"; no family rows exist, so unreachable until then.
3. Constraint name `product_family_members_vendor_match`: accepted; record it in the spec and make sure the 05v-2 filter maps it.
4. Extra `product_families_vendor_id_idx`: accepted (FK cascade lookups, vendor pages).
5. `prisma generate` not run: accepted (generated client is git-ignored; typecheck passes); 05v-2 must run it first.
6. e2e migrated by the runner: accepted and authorised; note the checksum consequence in finding 1 if the migration file changes.
7. Scratch-only disable-trigger test: accepted (see finding 5.5 for the lock-level wording).
Open label question: answered in finding 4 (refuse control and format characters; put the backstop where the worker can use it).

## Next steps

Apply finding 1 (with 4 and 6 in the same re-cut), add the tests in finding 5, correct findings 2, 7, 8 in docs/comments, rerun
`pnpm --filter @keyif/api test:product-family:reviewed`, then I expect APPROVE without a further full review (a delta check of the
changed function and the new tests is enough).

## Verification (delta re-check, 2026-10-28)

Read-only. Re-read the edited migration, `product-families.ts`, the db-check race/parity sections and the re-cut table in
`CV2-05v-1-validation.md`. Re-ran `pnpm --filter @keyif/api typecheck` (exit 0) and `vitest run src/catalog/product-families.spec.ts`
(6 passed). I did not re-run the DB runner; DB results are taken from the implementer's recorded final run (scratch 59 passed, e2e 58
passed | 1 skipped, rollback and re-apply snapshot hashes equal, `devListenersUnchanged: true`).

| Finding | Status |
|---|---|
| 1 race | Resolved. Lookup is `... FOR SHARE OF p` (migration.sql, product_family_members_object_only); both race orders have two-connection tests (lock held -> racer gets 55P03; membership commit waits, re-reads, refused with `not_bundle`). Migration edited in place and e2e reset, as recommended option (a). |
| 2 rollback | Resolved per validation doc (transactional, guarded, removes history row; guard refusal proven by the runner). |
| 3 lock queueing | Accepted as a deploy note (importer idle, lock_timeout). |
| 4 label | Resolved. CHECK now has NFC + Cc/Cf/Zl/Zp/non-ASCII-Zs class; app validator mirrors it; BMP parity test (62,783/704 identical) plus supplementary samples; `familyMemberProblem` returns only DB constraint names. Residual (acknowledged by the implementer): the Cf list is a fixed snapshot and PostgreSQL's and Node's Unicode versions can drift; the parity test will flag it. Worker/importer must call `normalizeFamilyLabel` first (CHECK is the backstop). |
| 5 tests | Resolved (hot-path same-value update, member move, races, label cases, parity, trigger-def assertions). |
| 6 WHEN | Resolved; both deferred guards carry `WHEN (... IS DISTINCT FROM ...)`, valid on constraint triggers. |
| 7, 8 | Resolved (rename plus redirect evidence; comment fixed). |

No new defects found. One sanity note only: the label CHECK uses `\U000e0001`-style 8-digit escapes and `IS NFC NORMALIZED` (PostgreSQL 13+, UTF8
database); both were exercised by the successful scratch and e2e applies, so no concern for this stack, but confirm the live PostgreSQL major
version is >= 13 before the deploy (it is the same server family as the rest of the stack).

### Final verdict: APPROVE
