# CV2-03b1 independent worker / API-database safety review

Date: 2026-10-23. Reviewer: successor Codex Application Security Engineer.
Worktree: `/Users/ulasctmac/projects/keyif-catalog-v2`, branch `feature/catalog-v2`.
Scope: approved worker-only `CV2-03b1-worker-identity.md` and architect closure, the current db/pipeline/backfill changes, behavioral unit tests, and the explicit asset-target DB-check source/configuration.

**Verdict: APPROVED at source level for the exact worker identity/promotion change and bounded integration harness. No blocking security or data-safety finding remains in the reviewed source. Actual PostgreSQL probe execution/evidence remains pending and is not inferred from this review.**

This review performed file/source inspection only. No application/spec edit, test, database query, migration, server/process, Redis, storage or backfill operation was performed. This report is the only write. Other agents' WIP was preserved.

## Production boundary reviewed

- `apps/worker/src/db.ts:20–33`: the asset id determines the stored parent through an authoritative join; supplied product id is compared with that parent and Product.kind must be OBJECT. It does not trust a queued kind or independently find an unrelated valid product. Missing/mismatched/unsupported results produce stable `AssetTargetError` / `ASSET_TARGET_INVALID` without credentials or storage keys. Query values are parameters.
- `pipeline.ts` calls this helper before dispatch, outside the branch catches that mark assets FAILED. An invalid queued tuple is therefore rejected before updateAsset, storage/fetch/geometry or promotion. A lookup infrastructure failure also occurs before those catches. No public/vendor/status or geometry eligibility rule was added. Existing inactive/deleted historical OBJECT semantics are preserved.
- `db.ts:76–101`: promotion begins a transaction, locks the supplied checked OBJECT product first, then locks/re-reads the target asset and revalidates stored parent/kind before either flag UPDATE. The final target UPDATE includes both asset and verified product ids and requires exactly one affected row. Any missing/mismatch/wrong-kind/zero-target error rolls back and releases the connection. Product-first ordering serializes two worker promotions for the same parent rather than holding opposite target assets before waiting on the shared parent.
- The old per-branch processing/status transformations and lower-level updateAsset contract remain intact. The two manual backfill selectors add authoritative OBJECT parent joins while retaining their prior validated/missing-derivative/missing-height-map predicates and ordering. No backfill was executed or accepted asset reprocessed by this review.
- Unit source covers rejected dispatch without status/storage/fetch/geometry/promotion calls for both job kinds, ordinary valid process/parametric branches, authoritative lookup results, lock order, tuple-constrained final promotion, rollback before flags, and zero-row rollback. Controlled wrong-kind unit rows are defensive fixtures, not admitted database surface data.

## Integration harness safety reviewed

Source: `apps/worker/test/asset-target.db-check.ts` and `vitest.asset-target.config.ts`.

1. **Target/import order:** explicit reviewed-run gate precedes environment loading. URL parse errors are replaced with a generic message; local hostname restriction, forced `keyif_catalog_e2e` pathname and cleared URL options prevent inheriting the dev target/search path. The real connected database and public schema are asserted before writes. Worker db/config is imported dynamically only after isolation and prerequisite verification; the WorkerDb static import is type-only. No queue/storage module or worker daemon is started.
2. **Closed schema prerequisite:** the validated OBJECT-only admission CHECK, nonnullable/default OBJECT column, exact successful 03a migration checksum/history and absence of non-OBJECT rows are verified. No automatic migrate/reset/seed, gate disabling or Surface fixture is present.
3. **Fixture ownership:** two products and three assets use generated run-unique UUID identities; their absence is checked before setup. Only existing vendor/category references are reused. Required ids/timestamps are explicit. Products stay DRAFT/INACTIVE; asset files/URLs are not created. Setup commits because helper pool transactions use other connections—an unrelated outer rollback is not misrepresented as cleanup.
4. **Failure and cleanup:** setupAttempted is set before the setup transaction, so partial setup failure still reaches bounded cleanup. Worker pool connections drain/close before cleanup. DELETE predicates use only known fixture ids plus parent/expected-slug checks, child assets before products; no broad delete/schema drop. Both sets of ids are checked gone. Seven existing-table fingerprints excluding only prechecked fixture ids must equal the captured baseline. The evidence file is unique, exclusively created and mode 0600, contains fingerprints/outcomes rather than existing row payloads, and records removal/preservation assertions. Probe client is closed in finally.
5. **Behavior probes:** valid OBJECT/inactive parent reads, real cross-product A/B mismatch, missing targets, positive promotion and unchanged other-product/status state are covered. The concurrency probe holds the fixture product in one connection, waits for both worker connections at that product lock, releases in finally, awaits both outcomes and checks exactly one current fixture asset. The final source calls `pg_stat_clear_snapshot()` before each activity poll, avoiding a cached statistics snapshot inside its blocking transaction. It never mutates real seed current flags.
6. **Repeat/discovery:** fresh unique committed fixtures plus exact cleanup permit reruns without resetting data. The dedicated `.db-check.ts` include is outside normal DB-free Vitest discovery; no global CI database guard or migration was added. A failed actual probe must be investigated and its cleanup evidence checked before any further operation.

## Limits that must remain in validation

- No actual PostgreSQL probe, worker unit/build/typecheck or runtime assertion was executed by this reviewer. Record actual run outcomes separately before final implementation closure.
- The database admission gate is still closed. Real persisted SURFACE rejection through these worker paths is not claimed; synthetic wrong-kind unit rows only exercise defensive branches. Future admission requires the real persisted-kind matrix.
- The concurrency claim is worker-versus-worker promotion only. Legacy admin promotion does not yet use this product-lock path; global all-writer serialization/current-asset invariants are not certified here and belong to the later reviewed API alignment part.
- Target identity checking does not validate arbitrary queued rawObjectKey/photoUrl/declared inputs, nor add new status eligibility rules. Those existing contracts/algorithms remain outside this exact change.
- No live deployment, ai-server command, accepted-asset/storage mutation, backfill, new paid endpoint, UI/native behavior or cross-worktree action is certified.

After the orchestrator's separately authorised reviewed execution, append actual four-case DB outcomes, repeated-run behavior if performed, seven-table preservation/fixture removal evidence and scoped worker gate results. No additional broad browser/API/mobile suite is requested solely by this source-level security review.

## Reviewed source snapshot

- `apps/worker/src/db.ts` — SHA-256 `c604266cd95e19dd6fde7b817a5b4f476483dc41a50bda03c0f946d6aae3950e`.
- `apps/worker/src/pipeline.ts` — SHA-256 `b0156f1cfbb9a7874c5237e1f25fc9c55af7c764341e997dea632cf990b47d66`.
- `apps/worker/src/mobile-backfill.ts` — SHA-256 `619482ab4b11e5bb59ddbf7a2b3baa3ea7565ade835bb672f4ba5cfcbacd5d3c`.
- `apps/worker/src/height-map-backfill.ts` — SHA-256 `3b1992bf17ab85b7d17ee14d772ca30c1f305c332d92e7d88f7fc98db9339af3`.
- `apps/worker/src/db.test.ts` — SHA-256 `1016d7c042c805185a81e1c13fbe8cba75bf5a3f850bee8f2e0cfaf8b74eb4c7`.
- `apps/worker/src/pipeline.test.ts` — SHA-256 `28f33e2a65e9e3082922026f03711ac3b8fbad3163da4f868d8d39d0eeda4d44`.
- `apps/worker/test/asset-target.db-check.ts` — SHA-256 `ac877a5360f934fac28710ee1154142983714920a0a04dd0f290f11bf34e58fa`.
- `apps/worker/vitest.asset-target.config.ts` — SHA-256 `caecaf5b5108b2de69ae72f282207e87d68fd6a11d0288b85a3c33175d5e7453`.

## Final independent execution-evidence closure

The orchestrator subsequently supplied `CV2-03b1-validation.md`, the reviewed execution gate, first/repeat logs and both cleanup artifacts. I inspected these files without running a database probe, test, server command or application change. All eight current source hashes match the source-approved snapshot above; no post-approval source drift was found.

- `/tmp/cv2-03b1-db-check.log`: **1 file / 4 tests passed**, start 15:38:38, duration 254 ms.
- `/tmp/cv2-03b1-db-check-repeat.log`: **1 file / 4 tests passed**, start 15:38:53, duration 242 ms. Validation records separate successful exit-0 executions, with the first cleanup inspected before the repeat.
- `/private/tmp/cv2-03b1-db-evidence-ac89569b-fcf9-448a-bee8-6f82f6012fe8.json` and `cv2-03b1-db-evidence-a625f674-73aa-446f-bc85-c36c4cc4a18b.json` both actually have mode **0600**, identify `keyif_catalog_e2e/public`, and record fixtureProductsRemoved=true and fixtureAssetsRemoved=true. In each artifact all seven before/after table fingerprints are equal. The first run's after state also equals the repeat run's before state across all seven tables.
- The four passing cases in the unchanged reviewed harness cover actual valid OBJECT tuples, actual other-product/missing-target failures without fixture-row changes, fixture-parent-only positive promotion with unchanged statuses/other-parent flags, and two real worker pool connections blocked on the shared product lock then completing with exactly one current fixture asset. The code clears the activity snapshot during polling and releases the blocker in finally. This is meaningful actual worker-worker contention evidence, not a mocked lock-order assertion or an all-writer concurrency claim.
- `/tmp/cv2-03b1-unit-final.log` shows **3 files / 31 tests passed** at 15:39:07. Build/typecheck final logs contain the expected tsc commands with no errors; final lint output is empty, and the orchestrator's validation records successful exit 0 for these scoped commands. The separate harness no-emit TypeScript check and final diff check are also recorded there. No broad API/browser/mobile replay or built backfill/worker consumer run is claimed.

**Final API/worker-security verdict: APPROVED for the exact CV2-03b1 application change and the bounded actual OBJECT PostgreSQL evidence.** No blocking finding remains. The previously stated limits remain: admission is closed, real persisted SURFACE behavior is not established, legacy admin promotion alignment is not certified, arbitrary queued storage/photo/declaration fields are unchanged, and no live/service/backfill/storage/native behavior is newly certified.

This final review remains file/source/log/artifact inspection only. It does not perform or grant any further operation. No extra test expansion or source fix is requested.
