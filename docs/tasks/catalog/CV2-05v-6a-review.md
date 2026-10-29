# CV2-05v-6a independent code review

Branch `feature/cv2-05v-6a` at 0c3f4fc (base `origin/main` f014441), spec `CV2-05v-2-6-wave2-spec.md` rev 2, implementer record `CV2-05v-6a-validation.md`.
Reviewer: Code Reviewer sub-agent (independent). No code was modified.

## Verdict: APPROVE

No blockers. The migration is safe for the live data shape (267 seed products), fails closed and atomically, and the importer/credits changes match spec 9.1. Four suggestions and three nits follow; none needs to hold the merge, but S1 (test isolation of the retain rule) and S2 (document the failed-migration recovery) are worth doing before the deploy.

## What I ran

| Check | Result |
| --- | --- |
| `CHAIN_BASE_REF=origin/main node apps/api/test/run-migration-chain.cjs` | exit 0: S1 empty to head (44), S3 35 cases, S2 base f014441 (43) to 44 with fixtures unchanged, S6 parity, S4 drift none, S5 43 base directories untouched; S2b retired |
| `pnpm typecheck` (all workspaces) | exit 0 |
| `pnpm lint` (`--max-warnings 0`) | exit 0 |
| api `family-provenance-migration.spec.ts` | 6/6 |
| worker `src/catalog-import` unit tests | 114/114 (8 files) |
| Own live-shape rehearsal on scratch DB `keyif_rev_v6a` (dropped afterwards) | see below |

I did not run the worker/API db-checks: their reviewed runners hard-pin `keyif_catalog_e2e` / `keyif_catalog` and the bucket, so running them would need the implementer's rename hack. I read the db-check code instead (test-quality section). Nothing touched `keyif_catalog*`, `keyif_mobile*`, `keyif_editor`, Redis, a bucket, the reserved ports, the server or %31. Scratch DBs `keyif_rev_v6a*` and the runner's `chain_*` DBs are all gone.

### My own upgrade rehearsal (live path, independent of the implementer's)

1. `prisma migrate deploy` of the 43 `origin/main` migration directories on an empty scratch DB.
2. Seed-shaped fixture (FK-free session): 1 SEED batch plus a DEACTIVATE and a REACTIVATE batch, 267 products, 267 assets plus 20 extra non-model asset versions, 267 source products (mixed `abo` / `renoda-fixture`, CHECK-valid keys), 267 models.
3. **Lock behaviour.** A second session held `UPDATE products` open; `migrate deploy` of the new migration failed with `55P03 canceling statement due to lock timeout` after 10.4 s, with no column added and nothing applied (single implicit transaction, `SET LOCAL` effective under Prisma). The migration row stays "started, not finished", so the next deploy is refused until `prisma migrate resolve --rolled-back 20261030090000_catalog_family_provenance` (I ran it, then re-deployed successfully). See S2.
4. **Unblocked run:** 0.4 s wall-clock including Prisma start-up. Backfill 267/267, 0 NULL, every `product_id` equals the source product's product; `catalog_source_families` empty; exactly one kind CHECK with the five kinds.
5. **Snapshot predicate** `WHERE m.product_id = p.product_id` returns 267 rows, so the seed plan keeps seeing 267 bound models (the implementer's importer run shows `NOOP 267 / CREATE 0 / CONFLICT 0 / BLOCK 0` and `report ok`; I read that evidence, I did not repeat it).
6. **Reversibility.** I extracted `OPERATOR_RESET_SQL` from the runner and ran it on the migrated DB: column, constraints, indexes, table dropped, 3-kind CHECK restored, `_prisma_migrations` row deleted. Re-deploy applied cleanly again.
7. FK shape for the reference scan: `catalog_source_families.anchor_product_id`, `catalog_source_models.product_id`, `catalog_source_products.product_id` and `product_family_members.product_id` are all single-column FKs to `products` (RESTRICT, the last CASCADE). The composite FK points at `catalog_source_products`, which is not a `MINIMUM_REFERENCES` key, so `reference_scan_unsupported` cannot fire.

## Answers to the focus questions

**Is the backfill correct for every live row?** Yes. Every existing model has an asset (`asset_id` NOT NULL, RESTRICT) and `assets_3d.product_id` is NOT NULL; no code path moves an asset to another product (only `updateMany` by `productId` in promotion/review flows). Today each seed product has exactly one model, so the asset's product, the source product's product and the model's product coincide. The completeness guard and the "model is the model of its source product" guard make any exception abort the whole migration.

**Can it fail on real data?** Only fail-closed, with a named exception, and atomically: (a) a model whose asset belongs to another product than its source product (not producible by the importer); (b) a kind CHECK not matching `%kind%` exactly once (live was built from the same migrations, so it is `catalog_import_batches_kind_check`, confirmed on my scratch built through Prisma); (c) lock timeout (below). The FK/UNIQUE/NOT NULL steps cannot fail after the guards (UNIQUE: `catalog_source_models.asset_id` is already unique and the guard pairs model to product 1:1 via the source product, which is itself `UNIQUE(product_id)`).

**How long are the locks?** The transaction is milliseconds on 267 rows. Strongest locks: ACCESS EXCLUSIVE on `catalog_source_models` and `catalog_import_batches` (tiny, provenance only, not on the request path except the credits endpoint), and SHARE ROW EXCLUSIVE on `products` (blocks writes, not reads) plus `product_families`, `catalog_source_products`, `catalog_import_batches`, taken by the FK additions and held to commit. The 10 s `SET LOCAL lock_timeout` bounds the wait for each lock; the lock that matters is queued writers behind a waiting SHARE ROW EXCLUSIVE request on `products`, which is bounded by the same timeout. Acceptable. Note `migrate` runs while the old API container is still serving (compose `api` depends on `migrate`), so a long-running write transaction on `products` is the realistic failure, and it fails safe.

**Is it reversible?** Forward-only by design; the operator reset in `run-catalog-family-provenance.cjs` works (I ran it) and refuses with family rows, sibling models or a FAMILY_ATTACH batch. Old code against the new schema also works: the old credits query and old seed rollback only touch columns that still exist, and the old importer cannot insert a model without `product_id`, which is acceptable because the importer is operator-run and ships in the same image. See N2 for where the reset lives.

**Will an upgraded live DB still classify the seed as NOOP?** Yes: the snapshot filters on `m.product_id = p.product_id`, which is true for all 267 backfilled rows; the plan hash does not depend on the new column (`insertRecord` is not part of the planned content). The implementer's main-code-import then migrate harness and the db-check "plan stays NOOP with synthetic siblings, same `planSha256`" cover it.

## Findings

### Blockers

None.

### Suggestions

**S1. The retain-rule tests do not isolate the rule from the existing reference scan.** `apps/worker/test/catalog-import.db-check.ts`, `syntheticAttach` always inserts a `product_family_members` row for the anchor. With that row present, `referenced(client, refs, 'products', ...)` would retain the anchor and skip every provenance delete even if `anchorsWithSiblings` were deleted; only the `anchorHasSiblings` reporting key would differ. The hazard F3 is about (silently deleting sibling provenance when the anchor is NOT otherwise referenced) is therefore not exercised, and the "family row alone" test also has the anchor member row.
Why it matters: `rollback` now ignores `catalog_source_models` in the scan precisely because the retain rule is supposed to cover it, so that is the one place a regression would be silent and destructive (`DELETE ... WHERE source_product_id=$1 AND product_id=$2` leaves the sibling rows, but the later `DELETE FROM products` of the anchor is protected only by RESTRICT, which would abort the whole rollback rather than corrupt, so the realistic failure mode is a crash, not data loss, but it should still be pinned).
Suggestion: add one case where the anchor has a sibling model (other batch) and no `product_family_members` row for itself, and one with only a `catalog_source_families` row and no member row, and assert `retained` and `anchorHasSiblings` and that models and images survive. Cheap: delete the anchor's member row in the test after `syntheticAttach`.

**S2. Document the failed-migration recovery for the deploy.** A lock timeout leaves a started-but-unfinished row; `prisma migrate deploy` then refuses every later run (verified). The compose `migrate` service has `restart: 'no'` and `api` waits for it, so the old stack keeps serving and the deploy fails visibly, which is the right behaviour, but the operator needs the one-liner: `prisma migrate resolve --rolled-back 20261030090000_catalog_family_provenance`, then redeploy off-peak. Add it next to the 05h section 1 / G-D1 step and to the spec's section 3 note. The spec also says the deploy session "should also set `PGOPTIONS='-c lock_timeout=5s'`": for this migration that has no effect, because `SET LOCAL lock_timeout = '10s'` runs later and wins; it only helps the 05v-1 migration if that is still pending. Say so, or drop the sentence.

**S3. Backfill source.** `UPDATE ... FROM assets_3d` makes the backfill depend on a table that this migration otherwise treats as read-only, and the second guard then compares against the source product. Every existing model is by construction an anchor model, so `SET product_id = sp.product_id FROM catalog_source_products sp WHERE sp.id = m.source_product_id` is the more direct statement of intent and keeps the asset equality (`assets_3d.product_id = product_id`) as the guard. Equivalent on all data I can construct; purely a robustness/readability preference, and the current form is covered by tests, so I would not change it at this stage.

**S4. Speculative `INSERT_COLUMNS` entries.** `product_families` and `product_family_members` contracts are pinned before any writer exists (05v-6c). If 6c needs one more column (for example `created_at`, label normalisation) it changes a guard that is deliberately strict (exact set). It is the spec's instruction (9.1 last bullet) and the unit test pins it, so this is only a heads-up that 6c should expect to edit them.

### Nits

**N1.** `family-provenance-migration.spec.ts` is string matching on the SQL text (order of statements, regexes). It is a useful tripwire but does not prove behaviour; the behavioural proof is in the runner and db-check. Fine as a supplement.

**N2.** `OPERATOR_RESET_SQL` lives inside a test runner (`run-catalog-family-provenance.cjs`). If it is ever needed on live the operator has to extract it from a test file. Consider mirroring it as `docs/ops` text (or a `.sql` file) once the deploy runbook is updated. The reset also leaves the five-kind CHECK in place when a `BULK_ABO` batch exists, which is correct and documented in the comment.

**N3.** The migration comment says the order relative to 05f3 "does not matter". That holds only while 05f3 adds no kind migration of its own, or sorts before `20261030090000`: a later migration that re-issues a `DROP/ADD` of `catalog_import_batches_kind_check` with only `BULK_ABO` would remove `FAMILY_ATTACH`. Worth one sentence in the 05f3 spec/PR checklist ("kind CHECK already complete; do not touch it").

## Review of the specific areas

### Migration (`20261030090000_catalog_family_provenance`)
- Single transaction, `SET LOCAL lock_timeout` first (house pattern), no `CONCURRENTLY`, no data rewrite outside `catalog_source_models`. Good.
- Kind CHECK: DROP IF EXISTS, ADD, then an assertion that exactly one kind CHECK remains. The assertion is a clever guard against the silent-no-op of `IF EXISTS` on a renamed constraint (the spec's own insight); the negative case is tested.
- The deviation (direct `anchor_product_id` FK to `products` with RESTRICT) is correct and needed: `referencingColumns` only understands single-column FKs and `MINIMUM_REFERENCES.products` lists `catalog_source_families`. The composite FK `(source, product_key, anchor_product_id)` guarantees key and anchor name the same source product; `catalog_source_products_key_product_idx` is a unique index solely to back it (redundant with the two existing uniques logically, required by Postgres for the FK target). No cost concern.
- Indexes: `catalog_source_models_source_product_idx` backs the retain rule, FK-cascade checks and the attach snapshot; `product_id` UNIQUE backs the credits join. Prisma drift check passes (S4).
- No `ON DELETE CASCADE` on any provenance FK; verified by the static test and by the catalog on the scratch DB.

### Importer (`apply.ts`, `snapshot.ts`)
- `insertRecord` writes `product_id: m.ids.productId`; the new `INSERT_COLUMNS.catalog_source_models` contract makes a forgotten column fail before SQL (unit test shows no query is issued).
- `ImportTable` still includes `catalog_source_models` (via `keyof typeof INSERT_COLUMNS`), so the diff line removing it from the explicit union is not a loss.
- Snapshot reads anchor models only; unit test pins the predicate and that there is exactly one model query.

### rollback / changeStatus
- `batch()` is kind-parameterised with `SEED_BATCH_KINDS` as the default, so every existing caller (CLI `rollback`, `deactivate`, `reactivate`) keeps its behaviour. The attach kinds are refused by the seed path and the reverse (tested). `purge` precondition now accepts `SEED`/`BULK_ABO`; fine.
- `anchorsWithSiblings` runs before the first delete, inside the importer's advisory-locked transaction (the same `pg_advisory_xact_lock(hashtext('catalog-import'))` an attach would take), so a concurrent attach cannot slip in between check and delete. The condition is a strict superset of the spec's (it also treats a model of another product under the same source product as a sibling, even within the same batch).
- Seed rollback regression check: for a normal seed batch (1 model per product, no family rows) `anchorsWithSiblings` is empty, the scan ignores only `catalog_source_models` additionally, and the model delete is narrowed with `AND product_id=$2`, which matches the one model. Behaviour is unchanged; existing assertions only gained the `anchorHasSiblings: []` key. The CLI exit code logic (`retained.length`) is unaffected; retained anchors appear in both `retained` and `anchorHasSiblings`.
- `changeStatus` now binds through `catalog_source_models.batch_id`: identical set for SEED (model batch equals product batch, 1:1), and correct for attach (siblings only, never their anchor). A partially rolled-back seed batch keeps its kill switch (models are retained with their products). Tested including content-version restoration.
- Note for 6c, not a defect: deactivating the seed batch leaves attached siblings ACTIVE (tested and intended by the spec: the attach kill switch is separate).

### Credits
- Join moved to `p.id = sm.product_id`; `sp` stays for source/key. This fixes the real attribution defect (anchor page would show every sibling's credit and the sibling page none). `forProduct` filters on `p.id`, so the planner uses `catalog_source_models_product_id_key` (EXPLAIN on scratch: index scan on `product_id`, index-only on `products_pkey`). The catalogue-wide query joins on unique indexes and sorts at most ~7.5k rows; no additional index is needed. `count(DISTINCT p.id)` for `productCount` is right with one model per product, and still right if that ever changes.
- E2E case is meaningful: anchor, visible sibling and withdrawn sibling under one source product; asserts each page shows only its own model and image credits, the hidden sibling returns 404 and leaks nothing, and `productCount` equals an independent Prisma count.

### Tests
- Good: negative DDL cases (renamed CHECK, cross-product model), reset refusal and exact-restore fingerprints, per-table byte fingerprints around the migration, a synthetic attach driving plan/report/apply NOOP, the kind-parameter matrix in both directions, and the credits family case. The upgrade test with main's own importer code is the strongest evidence for the live question.
- Weak spot: S1 above. Everything else I looked at asserts what it claims.
- `run-product-family.cjs` change (migrations after its own are no longer "prior", pending later ones tolerated, tables missing in scratch skipped, later-touched provenance tables excluded from the e2e fingerprint) is narrow and keeps the runner's own guards; the provenance changes are proven by the new runner instead.

## Not verified here
- The importer db-check and API db-check were not re-run (hard-pinned names, see above); I relied on reading them and on the implementer's recorded runs (importer 30/30, provenance 14/14 twice).
- No real live data: the assertions about "every live row" are from the importer's invariants and the schema, plus the shape test; confirm with `SELECT count(*) FROM catalog_source_models` and the two guard queries on a restored backup during the G-D1 rehearsal, as the 05h procedure already requires.

## Verdict

**APPROVE**
