# M8-20 verification — capture catalogue categories

Implemented on `feature/mobile-m8` in this worktree, 2026-10-13. The Architect review and both Owner decisions sections were followed, including the final bathtub decision.

Added 45 categories to the seed (77 canonical categories total), and the data-only migration `20261013150000_capture_categories` inserts 53 categories: the 45 additions plus PR #19's eight re-asserted rows. Added 39 create-only placement defaults. The frozen mapping has 105 mapped keys, eight explicit null stops and 74 distinct slugs. Freezer maps to refrigerators, range to ovens, and bathtub to `kuvet`. Moderation and both admin pickers now use actual leaves instead of depth 2.

The migration preserves existing names, IDs, hierarchy, sort order, status and placement rules. It fills only null English names, including a NULL deliberately cleared by an admin (accepted by spec §3). It looks parents up by slug, skips missing/depth-2 parents and parents holding products, and computes child depth from the existing parent. Placement defaults are inserted only for categories without products. Existing seed category-upsert behaviour remains unchanged; seed placement-rule upserts use `update: {}`.

## Checks (initial verification)

The scene-schema build ran first, before API/mobile/web consumers resolved the updated `dist` exports. Every M8-20 Verify check passed.

| Command                                                                                                           | Result                                                    | Log                                                            |
| ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------- |
| `pnpm --filter @keyif/scene-schema build`                                                                         | PASS, ESM/CJS/types                                       | `/tmp/keyif-m8-20-schema-build.log`                            |
| `pnpm --filter @keyif/scene-schema typecheck`                                                                     | PASS                                                      | `/tmp/keyif-m8-20-schema-typecheck.log`                        |
| `pnpm --filter @keyif/scene-schema test`                                                                          | PASS, 7 files / 109 tests                                 | `/tmp/keyif-m8-20-schema-test.log`                             |
| `pnpm exec eslint apps/api --max-warnings 0`                                                                      | PASS                                                      | `/tmp/keyif-m8-20-api-lint.log`                                |
| `pnpm --filter @keyif/api typecheck`                                                                              | PASS                                                      | `/tmp/keyif-m8-20-api-typecheck.log`                           |
| `pnpm --filter @keyif/api test`                                                                                   | PASS, 6 files / 27 tests                                  | `/tmp/keyif-m8-20-api-unit.log`                                |
| `node /tmp/keyif-m8-20-e2e.cjs` (runs migrate deploy, temporary worker, then `pnpm --filter @keyif/api test:e2e`) | PASS, full suite: 24 files / 220 tests                    | `/tmp/keyif-m8-20-api-e2e.log`                                 |
| `pnpm --filter @keyif/api-client check`                                                                           | PASS, generated OpenAPI/types have no diff                | `/tmp/keyif-m8-20-api-client-check.log`                        |
| `pnpm --filter @keyif/mobile typecheck`                                                                           | PASS                                                      | `/tmp/keyif-m8-20-mobile-typecheck.log`                        |
| `pnpm --filter @keyif/mobile test --runInBand`                                                                    | PASS, 66 suites / 995 tests, 3 snapshots; 1 existing todo | `/tmp/keyif-m8-20-mobile-unit.log`                             |
| `pnpm --filter @keyif/web typecheck`                                                                              | PASS                                                      | `/tmp/keyif-m8-20-web-typecheck.log`                           |
| `pnpm --filter @keyif/web exec vitest run --passWithNoTests --exclude 'e2e/**'`                                   | PASS, 28 files / 233 unit tests                           | `/tmp/keyif-m8-20-web-unit.log`                                |
| Prettier check on the new TypeScript files; `git diff --check`                                                    | PASS                                                      | `/tmp/keyif-m8-20-format-check.log`; no diff-check diagnostics |

API unit tests independently check the spec category/rule fixtures against the seed and migration, every mapped slug's presence, parent-before-child ordering, computed depth ≤ 2, English names, default-anchor membership, and seed create-only rule upserts. Scene-schema tests cover live mapping/null keys, frozen constants, aliases, parent fallback, bathtub, freezer/range, explicit null stops, unknown/structure/surface cases, and all live item/fixture roles with explicit exceptions.

## Isolated API run (initial verification)

Isolation is entirely in `/tmp/keyif-m8-20-e2e.cjs`. It guards the URL database name and Redis index, connects read-only and checks `current_database() = 'keyif_mobile_e2e'` before any migration or worker/test writes. It runs `pnpm --filter @keyif/api exec prisma migrate deploy` with the guarded environment, then the temporary worker and full suite. The full suite needs a seeded e2e DB (see `docs/ops/mobile.md`, “API e2e without touching the dev stack”); this task reused one seeded earlier. No seed runs. The shared `test/global-setup.ts` is identical to HEAD, and no isolation helper remains in the repository; CI's `keyif` / Redis db 0 behaviour is unchanged.

- Initial inspection: existing, already seeded isolated DB, 50 categories; newest applied migration was `20261011120000_consent_text_version`. Log: `/tmp/keyif-m8-20-isolation.log`.
- First run applied only `20261013150000_capture_categories`. All 23 existing e2e files passed; one new assertion failed because `pg` returns a custom enum array as text. The assertion query now casts to `text[]`. Logs retained: `/tmp/keyif-m8-20-api-e2e-initial.log`, `/tmp/keyif-m8-20-worker-initial.log`. Initial worker PID 25871 stopped.
- Final full run: 24 files / 220 tests passed, including category/catalogue/admin suites and all five new migration/moderation tests. No pending migrations on the rerun. Final worker log: `/tmp/keyif-m8-20-worker.log`.
- Migration tests run inside transactions and roll back: two successive SQL executions preserve both complete table snapshots and row counts (including rule timestamps); admin category/rule edits survive; null EN is filled; a deleted rule is restored; an empty category table is handled; missing/depth-2 parents are skipped and existing parent IDs/hierarchy preserved.
- Moderation accepts a product in the depth-1 `klima` leaf and rejects its non-leaf parent. Temporary product is removed afterward.
- Final read-only inspection: 107 total categories (including existing/test-suite extras), all 77 canonical seed slugs, 39 placement rules, no depth > 2. `klima`, `kuvet`, `ocak` have depth 1; `ranza` has depth 2. Applied migration checksum matches the unchanged SQL file.
- Final temporary worker PID 26652 was stopped by the wrapper and independently confirmed absent. Postcheck script/log: `/tmp/keyif-m8-20-postcheck.cjs`, `/tmp/keyif-m8-20-postcheck.log`. Worker scratch files stay under `/tmp/keyif-m8-20-worker-tmp`.

Existing Vite config and `pg` concurrent-query deprecation warnings did not fail checks. The initial worker log includes failures from deliberate invalid/missing-asset test cases; asset e2e tests passed.

## Owner: apply to dev (NOT RUN)

No migration, seed, or other write was run against `keyif_mobile`. No seed ran anywhere. No development server or browser e2e was started; API e2e uses its existing ephemeral in-process test listeners. No dependencies, `.expo` symlink, `.gitignore`, QA-status file or commits were changed.

From this worktree's repository root, after confirming the owner's effective `DATABASE_URL` points to **`keyif_mobile`**, the exact owner command is:

```bash
pnpm --filter @keyif/api exec prisma migrate deploy
```

This deploys all pending migrations. Do not edit the migration after the owner applies it. Do not seed to apply this change.

Read-only checks on the owner's dev connection after deployment:

```sql
SELECT current_database() AS database, count(*) AS category_count FROM categories;
SELECT count(*) AS placement_rule_count FROM category_placement_rules;

WITH RECURSIVE tree AS (
  SELECT c.*, ARRAY[c.slug] AS path
  FROM categories c WHERE c.parent_id IS NULL
  UNION ALL
  SELECT c.*, tree.path || c.slug
  FROM categories c JOIN tree ON c.parent_id = tree.id
)
SELECT tree.slug, tree.name, tree.name_en, p.slug AS parent_slug,
       tree.depth, tree.sort_order, tree.status,
       NOT EXISTS (SELECT 1 FROM categories child WHERE child.parent_id = tree.id) AS is_leaf
FROM tree LEFT JOIN categories p ON p.id = tree.parent_id
ORDER BY tree.path;
```

For the documented dev baseline of the original 24 categories, with unchanged parent slugs/depths and no extras, expect 77 categories and 39 new placement rules. Counts may differ with admin additions or drift; existing rows/rules are deliberately preserved, and missing/depth-2 parents and parents holding products skip children. New rules also skip categories holding products. Confirm all eight roots and their children in the tree; `kuvet` belongs to `banyo` at depth 1, sort 6, and `klima` belongs to `iklimlendirme` at depth 1. The isolated DB's 107 total includes test extras and is not the expected dev baseline.

## Remaining verification and later inputs

- Dev deployment and its resulting tree were not verified: owner-only command above.
- Real fresh-seed execution was not verified because running the seed is prohibited. Seed data/defaults were verified by unit tests using mocked Prisma; the empty-table migration path was verified transactionally in the isolated DB.
- Browser/admin UI interaction and capture replacement were not run, as required. The web changes passed typecheck and all unit tests. The existing mobile todo remains unexecuted.
- M8-12: SURFACE defaults for `ocak`, `batarya`, `mikrodalga` need a host `parentItemId`; captured countertops are not scene items. Keep these approved defaults until hosting is decided.
- M8-12: a missing/renamed mapped slug falls back to no category filter, matching on anchor. `CatalogSheet` currently locks only roots. Its single `anchorType` filter must use `effectiveAnchor` only when the category rule allows it, so WALL-captured microwaves do not hide SURFACE products. Opening/surface mappings have no replacement consumer changes here.
- Later admin task: warn when changing a slug referenced by `CAPTURE_CATEGORY_SLUG`; no slug guard was added here.
- `davlumbaz` intentionally allows CEILING despite the registry's WALL-only definition (island hoods). `plafonyer` uses the approved CHANDELIER placement fixture default; no fixture enum change was made.

## Review fixes

Applied all ten items in `M8-20-review-fixes.md` to the uncommitted work on 2026-10-13.

1. All 48 child inserts now require that the existing parent has no products, preserving product-holding leaves.
2. All 39 placement-rule inserts now require that the category has no products, preserving moderation behaviour for same-slug admin categories that already hold products. Existing rules remain untouched.
3. The `/tmp/keyif-m8-20-e2e.cjs` wrapper change was shown before execution. After guarding the database URL, Redis db 5 and live `current_database()`, it deleted only rows with `migration_name = '20261013150000_capture_categories'` from the isolated DB's `_prisma_migrations`. Exactly one record was removed; `migrate deploy` then reapplied the edited data-only SQL to `keyif_mobile_e2e`. No shared harness changes and no seed.
4. Two added e2e tests, both rolled back, prove that a same-slug `banyo` leaf holding a product gains neither children nor a rule, and that a same-slug `kuvet` category holding a product gains no placement rule. The latter also verifies repeated execution remains idempotent.
5. The API parity test now compares the complete EN-name UPDATE `VALUES` list with the independent spec fixture and seed English names, verifies the NULL-only condition, and asserts root inserts use `VALUES (gen_random_uuid()::text, NULL,`. It also checks every child/rule insert's product guard.
6. The existing test-only deprecated registry fixture now proves `seating.retired_sofa` resolves through `replacedBy` to catalogue slug `kanepe`; no production taxonomy key was deprecated or added.
7. The `TRUNCATE categories CASCADE` test checks the connected database name and calls `context.skip` with the actual name and a clear restriction message unless it is `keyif_mobile_e2e`. In this isolated run it executed and rolled back. The non-isolated skip branch was not exercised against another DB, since these runs are restricted to `keyif_mobile_e2e`.
8. The EN fill also fills a NULL deliberately cleared by an admin. This is accepted by spec §3 and is recorded above; non-null admin English names survive.
9. The full e2e suite requires a seeded DB as documented in `docs/ops/mobile.md`. This review run reused the existing DB seeded earlier. No seed was run anywhere.
10. Every requested rerun passed:

| Command                                                                                             | Result                                           | Log                                            |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------- |
| `pnpm --filter @keyif/scene-schema test`                                                            | PASS, 7 files / 110 tests                        | `/tmp/keyif-m8-20-review-schema-test.log`      |
| `pnpm --filter @keyif/api test`                                                                     | PASS, 6 files / 28 tests                         | `/tmp/keyif-m8-20-review-api-unit.log`         |
| `pnpm exec eslint apps/api packages/scene-schema/src/taxonomy.deprecation.test.ts --max-warnings 0` | PASS                                             | `/tmp/keyif-m8-20-review-api-lint.log`         |
| `pnpm --filter @keyif/api typecheck`                                                                | PASS                                             | `/tmp/keyif-m8-20-review-api-typecheck.log`    |
| `node /tmp/keyif-m8-20-e2e.cjs`                                                                     | PASS, whole isolated suite: 24 files / 222 tests | `/tmp/keyif-m8-20-review-api-e2e.log`          |
| `pnpm --filter @keyif/api-client check`                                                             | PASS, no generated DTO/OpenAPI diff              | `/tmp/keyif-m8-20-review-api-client-check.log` |

The review-run temporary worker PID 33312 stopped in the wrapper's `finally` and was independently confirmed absent. Worker log: `/tmp/keyif-m8-20-review-worker.log`. Read-only postcheck: `/tmp/keyif-m8-20-review-postcheck.log`, using `/tmp/keyif-m8-20-postcheck.cjs`. The applied checksum matches the edited SQL. All 77 canonical category slugs and 39 rules remain present, with no depth > 2; total category count includes test-suite extras.

`git diff --check` passed. Dev deployment, real seed execution and browser interaction remain unverified under the original restrictions. The exact owner dev-DB command above remains unchanged and was not run. No dev DB writes, seed, new dependencies, server startup, browser e2e, `.expo` symlink, `.gitignore` or QA-status edits, or commits were made.
