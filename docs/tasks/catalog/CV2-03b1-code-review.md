# CV2-03b1 independent code review

Date: 2026-10-23. Reviewer: successor Codex Code Reviewer.
Worktree: `/Users/ulasctmac/projects/keyif-catalog-v2`, branch `feature/catalog-v2`, HEAD `a97a5ac`.

## Verdict

**APPROVE the production source and exact guarded, isolated PostgreSQL probe for orchestrator-controlled execution. No source or harness must-fix was identified.** Final implementation/local-commit closure still requires the real PostgreSQL target/promotion/concurrency/cleanup results and the planned worker checks. This report is not a claim that the DB probe ran or that its cleanup succeeded.

Read AGENTS.md, `CV2-03b1-worker-identity.md`, its final architect closure, all four changed production files, both unit-test files, the concrete DB-check/config and relevant adjacent worker/schema/migration sources. Application/spec review was read-only. No test, database connection/query/write, server/storage/backfill operation, client generation, dependency change, commit or external message was performed by this reviewer. Only this report was written. A read-only `git diff --check` completed cleanly; all untracked review files were read directly.

## Production correctness and boundaries

- `apps/worker/src/db.ts:27–32` resolves identity from the **stored asset row** joined to its parent product. Only assetId is supplied to that SELECT; `requireObjectTarget` checks that the stored product id equals the separately supplied id and requires explicit OBJECT. It does not trust a queued kind or look up an unrelated product alone. Missing target, mismatch and unsupported kind have the stable `ASSET_TARGET_INVALID` error without raw object keys/credentials.
- `pipeline.ts:55–63` executes the authoritative check before dispatch and outside `processAsset`/`generateParametric` catch blocks. A failed lookup/identity check rejects without entering status updates, storage, photo fetch, geometry or promotion. In particular, it does not reach the branch catch that would mark job.assetId FAILED. BullMQ failure bookkeeping is distinct from mutating the asset.
- The new guard does not add ACTIVE/deleted/vendor-publication/asset-status or dimension eligibility conditions. Current unavailable historical OBJECT semantics and valid processing result contracts remain intact. Transformation, normalisation, budgets, rejection classification and derivative behavior are unchanged.
- `db.ts:76–101` begins promotion transaction, locks the supplied OBJECT product row first, then locks/re-reads the asset's authoritative parent and checks the tuple before either UPDATE. For a valid tuple the locked product is the asset's actual parent. Workers promoting two different assets of the same product contend on that common product before either target-asset lock, preventing the opposing asset-first cycle within these worker operations.
- Promotion's target UPDATE constrains **both** asset id and product id and requires rowCount1. Any missing/mismatched/unsupported target or lost update rolls back; the connection is released in finally. No wrong-target path clears another product's current flags first. All SQL values are parameters; the existing updateAsset closed-column logic is not broadened.
- Both backfills now use qualified asset columns and an explicit products.kind=OBJECT join in their initial selection. They retain existing status/file/derivative conditions and ordering. No backfill was executed. The db.ts comment accurately describes the additional product identity read, and no Prisma/API dependency or new package was introduced.

## Unit-test assessment

`src/db.test.ts` calls the real exported lookup/promotion helpers against controlled pg results. It covers valid, missing, mismatched and unsupported identity; promotion rejection before writes; transaction release/rollback; product-before-asset-before-write ordering; constrained target update; and zero-row promotion refusing COMMIT. The SQL-order assertions are supplemented by actual helper behavior and the planned real PG concurrency test rather than being the only proof.

`src/pipeline.test.ts` calls real handleJob for **both** job types with rejected authoritative checks, observes status/storage/fetch/geometry/promotion spies and ensures none are called. It includes a valid GLB ADMIN_REVIEW path and ordinary parametric generation/promotion with existing result shapes, while retaining the original derivative-failure assertion. Controlled SURFACE rows are correctly labelled defensive unit fixtures, not claimed persisted surface data. The actual 03a admission CHECK stays closed.

Inspected `/tmp/cv2-03b1-unit.log`: terminal summary is **3 files /29 tests passed**. This is implementation-run evidence, not a test rerun by this reviewer. Typecheck log contains its tsc invocation and no errors; quiet lint/typecheck logs alone do not independently establish process exit status, so their exit0 claims must be retained from the orchestrator/implementation execution results.

## Concrete DB harness: safe to run after the orchestrator's own script inspection

Reviewed `apps/worker/test/asset-target.db-check.ts` and `vitest.asset-target.config.ts` in full.

1. **Target and import order (`:78–119`):** explicit reviewed-run env gate precedes setup; malformed URL errors are replaced with a generic error/no cause. The hostname must be local, pathname is forced to keyif_catalog_e2e and URL options cleared. The probe asserts actual database/public schema, closed/validated 03a admission CHECK, exact kind column/default and successful matching 03a migration checksum before writes. Worker db/config is dynamically imported only after environment isolation and identity checks. The WorkerDb type-only import creates no early pool. No pipeline/storage/queue module is imported by this probe.
2. **Fixtures (`:9–18,114–137`):** two product ids and three asset ids are unique per run and prechecked absent. The products are ordinary DRAFT/INACTIVE OBJECT rows with explicit required fields/timestamps and existing vendor/category references. The assets use valid existing enum/default columns. Assets have no uploaded files; these are private metadata probes, not accepted catalogue/seed models. Setup commits because helpers open independent pool transactions; an unrelated outer rollback is not falsely presented as cleanup.
3. **Actual negative/positive cases (`:151–180`):** valid stored tuples preserve fixture snapshots; a real assetA/productB mismatch and missing ids are passed to both real helper functions and must return the stable target error with full fixture hashes unchanged. Positive promotion checks only the selected fixture parent's flags and leaves the other product/status rows unchanged. Promoting the PENDING fixture intentionally retains the helper's pre-existing lack of a new status-eligibility rule; it does not alter production pipeline readiness policy.
4. **Concurrency (`:182–203`):** a separate probe connection holds the fixture product lock while two real helper pool connections start promotions. A unique PG application name isolates the wait count. Requiring two lock waiters before releasing the product proves the operations reached the product boundary concurrently; both promises then must fulfill and exactly one fixture asset must remain current. The finally block releases the probe lock and awaits both operations before the case completes. This tests worker-worker serialization, not all admin writers.
5. **Cleanup/evidence (`:56–74,140–148`):** helper pool is drained before cleanup. Exact prechecked asset/product ids, parent ids and unique slugs bound deletion; no broad DELETE/DROP/reset/seed or file deletion exists. SetupAttempted is set before BEGIN so partial setup errors still enter cleanup; setup rolls back on failure. After cleanup, ids must be absent and seven-table fingerprints (excluding only this run's fixture ids) must match baseline. Unique exclusive mode0600 evidence records before/after hashes and removal booleans without raw row payloads. Probe connection closes in finally.
6. **Discovery:** `.db-check.ts` is outside normal `*.test.*`/`*.spec.*` discovery, and the explicit dedicated config includes only that file. It does not modify global CI DB rules. No ordinary worker daemon, API/web server, Redis process, migration, paid operation or backfill is started.

The intended probe is safely repeatable with new UUIDs and exact cleanup. As with any committed-fixture integration test, an external forced process/DB failure can prevent finally cleanup; record actual success/removal evidence rather than claiming a runtime guarantee from this source review. No such failure or probe execution occurred during this review.

## Explicit limits / remaining evidence gate

- **Worker-worker only:** legacy admin promotion does not acquire this worker product lock; cross-admin/worker ordering and a global one-current-asset invariant are not certified. They remain the explicit later03b3 task, not an unreported blocker in this approved extracted scope.
- The new boundary does not audit arbitrary rawObjectKey/photoUrl/declared dimensions or other existing queue field trust. No broader URL/asset-policy claim is justified.
- A long-running processing job does not hold an identity lock for its entire transformation; no supported product/asset reassignment flow is introduced. The guard's preflight and promotion recheck satisfy this spec, not a general concurrent reassignment contract.
- Actual SURFACE persistence remains impossible. Future nullable-draft admission needs its own real persisted-kind matrix and API association protections. Current controlled negative unit rows do not replace that work.
- The four actual DB cases, cleanup preservation, safe repeated probe, worker build/typecheck/lint/unit exit statuses and final diff/evidence review are still pending. Do not mark the full implementation finally verified or commit solely from this source approval. No API/UI/native/live/backfill result is claimed.

## Reviewed source snapshot

- `apps/worker/src/db.ts` — SHA-256 `c604266cd95e19dd6fde7b817a5b4f476483dc41a50bda03c0f946d6aae3950e`.
- `apps/worker/src/pipeline.ts` — SHA-256 `b0156f1cfbb9a7874c5237e1f25fc9c55af7c764341e997dea632cf990b47d66`.
- `apps/worker/src/mobile-backfill.ts` — SHA-256 `619482ab4b11e5bb59ddbf7a2b3baa3ea7565ade835bb672f4ba5cfcbacd5d3c`.
- `apps/worker/src/height-map-backfill.ts` — SHA-256 `3b1992bf17ab85b7d17ee14d772ca30c1f305c332d92e7d88f7fc98db9339af3`.
- `apps/worker/src/db.test.ts` — SHA-256 `1016d7c042c805185a81e1c13fbe8cba75bf5a3f850bee8f2e0cfaf8b74eb4c7`.
- `apps/worker/src/pipeline.test.ts` — SHA-256 `28f33e2a65e9e3082922026f03711ac3b8fbad3163da4f868d8d39d0eeda4d44`.
- `apps/worker/test/asset-target.db-check.ts` — SHA-256 `ac877a5360f934fac28710ee1154142983714920a0a04dd0f290f11bf34e58fa`.
- `apps/worker/vitest.asset-target.config.ts` — SHA-256 `caecaf5b5108b2de69ae72f282207e87d68fd6a11d0288b85a3c33175d5e7453`.


## Final independent evidence acceptance — 2026-10-23

**APPROVE CV2-03b1 for the orchestrator's final scoped diff review and local commit. No blocker remains in this extracted worker identity scope.** This is a read-only acceptance of implementation-run evidence, not a reviewer test/DB rerun. The historical source-review snapshot above is retained unchanged.

Read `docs/tasks/catalog/CV2-03b1-validation.md` and `CV2-03b1-review-fixes.md`, both actual PG logs, both exact cleanup artifacts, current and final unit logs, build/final lint/final typecheck/harness-typecheck logs. Recomputed all eight reviewed file hashes; every hash still matches the source snapshot above. A fresh read-only `git diff --check` returned exit 0. No repository file, database, service, storage or process was modified; only this report was appended.

Accepted evidence:

- `/tmp/cv2-03b1-db-check.log`: first real PG execution, 1 file / 4 tests passed, start15:38:38, duration254ms.
- `/tmp/cv2-03b1-db-check-repeat.log`: separate repeat, 1 file / 4 tests passed, start15:38:53, duration242ms.
- `/tmp/cv2-03b1-db-evidence-ac89569b-fcf9-448a-bee8-6f82f6012fe8.json` and `/tmp/cv2-03b1-db-evidence-a625f674-73aa-446f-bc85-c36c4cc4a18b.json`: independently read and parsed. Both files have actual mode0600 and identify `keyif_catalog_e2e/public`; both fixtureProductsRemoved and fixtureAssetsRemoved are true. All seven existing-data before/after fingerprint entries match in each run, and first.after equals repeat.before across all seven tables. Run UUIDs differ. This supports exact fixture cleanup and preservation in these two successful executions.
- `/tmp/cv2-03b1-unit.log` now records 3 files / 31 tests passed at15:33:40; `/tmp/cv2-03b1-unit-final.log` records 3 files / 31 tests passed at15:39:07. The historical 29-test observation above is superseded by these current implementation artifacts; it is not a reviewer-run result. The ordinary valid-branch failure regressions are included in the approved unchanged test snapshot.
- `/tmp/cv2-03b1-build.log` records the worker tsc build invocation without errors; final typecheck records no-emit tsc without errors; final lint and explicit harness typecheck logs are quiet. These are consistent with the exit0 results explicitly recorded in the validation document and supplied by the executing orchestrator/implementation. Quiet log files alone do not independently encode process exit status; no stronger independent-execution claim is made here.

The reviewed concurrency test requires two distinct helper connections to be waiting on the common product row while the probe holds it, with pg_stat_clear_snapshot between polls, before releasing the blocker. Both real test runs passed the subsequent fulfillment/exactly-one-current assertions. Therefore the previously pending bounded worker-worker locking/rollback/cleanup evidence gate is satisfied. Neither logs nor this acceptance imply an admin-worker concurrency guarantee or real persisted SURFACE coverage.

The validation document accurately limits the claim to OBJECT tuple lookup, other-product/missing rejection, verified-parent promotion, unchanged eligibility/status policy, worker-worker serialization and observed cleanup. Actual SURFACE admission, legacy admin locking (03b3), arbitrary queued keys/URLs/declarations, full API/UI/native/production behavior and external forced-termination cleanup remain outside this result. No backfill, migration/reset/seed, push/PR/deploy or new service/paid endpoint is certified or requested by this verdict.
