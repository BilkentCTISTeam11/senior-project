# CV2-03b1 validation — worker asset-target identity

Date: 2026-10-23. Starting HEAD `a97a5ac`, branch `feature/catalog-v2`.
Implements only [the approved worker spec](CV2-03b1-worker-identity.md), with its
[architect closure](CV2-03b1-architect-review.md). This is implementation self-verification;
independent implementation/code/security reviews remain with the orchestrator.

## Modified files and behavior

- `apps/worker/src/db.ts`: parameterized authoritative asset→stored product→kind lookup and stable
  `AssetTargetError`/`ASSET_TARGET_INVALID`. Promotion begins a transaction, locks and checks the
  product first, then locks/re-reads the asset tuple/kind before changing flags. Final promotion is
  constrained by asset id + verified product id and must affect exactly one row. Errors roll back;
  plain pg, existing status/eligibility rules and lower-level updateAsset contract remain.
- `apps/worker/src/pipeline.ts`: real handleJob preflight before dispatch, outside either branch's
  failure catch. Invalid jobs cannot mark an unrelated asset FAILED or begin storage/geometry work.
- `apps/worker/src/mobile-backfill.ts`, `height-map-backfill.ts`: initial selectors join OBJECT
  parents and qualify selected/filter/order columns. Existing processing loops unchanged. Neither
  backfill was run.
- `apps/worker/src/db.test.ts`, `pipeline.test.ts`: DB-free identity/promotion and dispatch-side-effect
  regressions, preserving the original GLB/mobile tests and valid branch result/failure behavior.
- `apps/worker/test/asset-target.db-check.ts`, `vitest.asset-target.config.ts`: explicit opt-in,
  repeatable real PostgreSQL verification, outside default unit discovery. **First and repeat runs passed 4/4 each.**
- This validation document. No API, Prisma/schema/migration, contracts, algorithms, budgets, asset
  pipeline/data or dependencies changed. Other agents' documents/WIP are retained.

## Fresh DB-free checks before the DB gate

All final commands below passed, exit 0:

| Command | Result | Log |
| --- | --- | --- |
| `pnpm --filter @keyif/worker test` | 3 files / 31 tests passed | `/tmp/cv2-03b1-unit.log` |
| `pnpm exec eslint apps/worker --max-warnings 0` | Passed | `/tmp/cv2-03b1-lint.log` |
| `pnpm --filter @keyif/worker typecheck` | Passed | `/tmp/cv2-03b1-typecheck.log` |
| Explicit no-emit harness TypeScript command below | Passed | `/tmp/cv2-03b1-harness-typecheck.log` |

```sh
pnpm --filter @keyif/worker exec tsc --noEmit --strict --esModuleInterop --skipLibCheck --target ES2022 --module NodeNext --moduleResolution NodeNext test/asset-target.db-check.ts src/types/obj2gltf.d.ts
```

The extra no-emit command statically checks the integration file, which is outside the normal worker
src-only tsconfig; it does not import/execute the harness or access PostgreSQL. Initial lint found an
unsafe throw inside a finally block in cleanup; moving exact fixture cleanup into its own helper
resolved it before the final lint/type check. `git diff --check` passed. Worker build had not run at
that pre-gate stage; its subsequent successful result is recorded in the post-PG section below. No broad API/client/web/mobile/browser check.

Behavioral coverage includes both real handleJob dispatch paths rejecting missing/mismatched/
unsupported/failed lookups with zero updateAsset/getObject/putObject/promote/fetch/conversion/geometry
calls, successful real GLB processing to ADMIN_REVIEW, real placeholder generation to VALIDATED with
promotion, unchanged ordinary FAILED handling/rethrow and the existing derivative fallback. Mocked
db helper cases exercise authoritative wrong/missing tuple/kind, no flag writes before validation,
product-before-asset lock order, exact final update constraints and zero-row rollback.
Synthetic SURFACE rows exist only in controlled repository unit stubs, not persisted data.

## Reviewed DB execution gate — now executed

The orchestrator inspected the complete DB-writing source/config and the independent peer source
approvals in [the execution gate](CV2-03b1-review-fixes.md), then explicitly authorised the first probe
and, only after success, one separate repeat. The command executed from the worktree root was:

```sh
CV2_WORKER_DB_REVIEWED=1 pnpm --filter @keyif/worker exec vitest run --config vitest.asset-target.config.ts > /tmp/cv2-03b1-db-check.log 2>&1
```

The exact reviewed files executed were:

- `apps/worker/test/asset-target.db-check.ts`
- `apps/worker/vitest.asset-target.config.ts`
- Production helper `apps/worker/src/db.ts`, whose independent transactions are invoked by the probe.

### Exact target and preconditions

Only local `keyif_catalog_e2e/public` is eligible. The probe sanitizes URL parse failures, checks a
local host, replaces the DB pathname and clears URL options **before dynamically importing worker
config/db**. It explicitly verifies current_database/current_schema, the public nonnullable/default
kind column, exact validated closed admission CHECK, successful 03a migration history/checksum and
absence of non-OBJECT rows. No migrate/reset/seed is attempted if preconditions fail.

Process-local queue/storage config is forced to Redis6/keyif-catalog/local URLs for isolation, but
only db/config are imported: no Redis connection, HTTP server, storage access, worker consumer,
conversion, accepted asset or paid endpoint is used by the probe.

### Exact fixture writes and cleanup

The probe prechecks fresh UUIDs and uses existing vendor/category references without editing them.
One transaction inserts and commits two uniquely identified nonpublic OBJECT products (DRAFT and
INACTIVE) and three asset rows (two under A, one under B; no object keys/files). Kind stays OBJECT;
SKU is omitted. Committed setup is necessary because promoteAsset opens independent connections.
Only these fixture assets' current flags can change during the helper calls.

Four real PostgreSQL cases passed in both runs:

1. Valid stored OBJECT tuple, including inactive parent, without adding status policy.
2. Actual A asset + actual B product, reverse mismatch and missing asset/product identifiers rejected
   by lookup and promotion, with fixture product/asset fingerprints unchanged after each attempt.
3. Valid promotion updates only A's fixture flags; B and all statuses remain unchanged. The pending
   fixture demonstrates that no new promotion-status restriction was introduced.
4. Two real pool connections contend for A's product lock while a dedicated probe transaction holds
   it. The probe polls their unique application_name in pg_stat_activity (clearing the session's stats
   snapshot between polls). After releasing the blocker, both promotions must succeed without an
   opposing-asset deadlock and exactly one A asset must be current. B must remain unchanged.

The helper pool is drained/closed before cleanup. Finally cleanup deletes only the three known asset
UUIDs constrained to the two known fixture product UUIDs, then only those product UUIDs constrained
to their exact generated slugs, in a transaction. This also runs after ordinary partial-setup/test
failures; an unrelated connection rollback is not claimed to undo committed helper writes. The probe
asserts all known fixture ids are gone and existing-data hashes unchanged, then closes its own client.
No broad DELETE, DROP, trigger/constraint disabling, migration or schema reset.

The seven existing-data fingerprint sets cover products, categories, vendor_profiles, product_images,
product_variants, assets_3d and bundle_members, excluding only prechecked fixture UUIDs. Each run saves
before/after hashes and fixture-removal booleans in an exclusive mode-0600 evidence file:

```text
/tmp/cv2-03b1-db-evidence-<UUID>.json
```

No credentials or existing raw rows are logged. A repeat uses fresh UUIDs and its own evidence/log;
no seed/reset or first-run-only state is needed. Actual first/repeat outcomes and independent cleanup artifact inspection are recorded below.

## Limits and runtime

Actual helper/promotion/concurrency success is established only within the bounded OBJECT fixture cases above and the first/repeat results below. Admission remains closed;
real persisted wrong-kind surface probes belong to the later admission milestone. The concurrency
claim is worker-vs-worker only; legacy admin lock alignment remains 03b3. Queued rawObjectKey/photoUrl/
declaration contracts and algorithms are unchanged, not newly certified by the tuple guard.

Catalogue API3100/web5273 health was reported in the orchestrator handoff; no fresh service-health
claim is made here. No dev DB/API/%31/M8 process action, backfill, ai-server call, model change or
implementation sub-agent was performed. No commit/push/PR/deploy. Final independent evidence inspection remains with the orchestrator;
source approval and implementation-run success do not replace that final review.


## Actual PostgreSQL execution — first and repeat

Both executions used the exact command above, without source/harness changes, migration/reset/seed,
or retries after failure. The first returned exit 0 before the repeat was started. Its cleanup artifact
was explicitly read and verified before running the repeat.

| Run | Result | Log |
| --- | --- | --- |
| First, 2026-10-23 15:38:38 Europe/Istanbul | 1 file / 4 tests passed, exit 0, 254 ms | `/tmp/cv2-03b1-db-check.log` |
| Repeat, 2026-10-23 15:38:53 Europe/Istanbul | 1 file / 4 tests passed, exit 0, 242 ms | `/tmp/cv2-03b1-db-check-repeat.log` |

The repeat command was identical except output redirected to the separate repeat log. Both verified
actual keyif_catalog_e2e/public and the closed 03a gate before fixture writes. Both passed valid OBJECT
lookup, actual other-product/missing-target rejection with unchanged rows, positive fixture-only
promotion and two independent worker connections waiting on the common product lock, then completing
without deadlock and leaving exactly one current fixture asset. This is not an admin concurrency claim.

## Actual fixture cleanup and preservation — separate evidence

| Run | Exclusive mode-0600 artifact |
| --- | --- |
| First | `/tmp/cv2-03b1-db-evidence-ac89569b-fcf9-448a-bee8-6f82f6012fe8.json` |
| Repeat | `/tmp/cv2-03b1-db-evidence-a625f674-73aa-446f-bc85-c36c4cc4a18b.json` |

Read both JSON artifacts after execution and checked their actual file permissions. Each identifies
keyif_catalog_e2e/public, has fixtureProductsRemoved=true and fixtureAssetsRemoved=true, and has all
seven before/after fingerprints exactly equal. Additionally, first.after equals repeat.before across
all seven tables. These artifacts certify the actual exact-id fixture cleanup and existing-data
preservation separately from the four-case test summaries. No raw existing row payloads or secrets
were printed. Helper pools and the probe client closed; both test processes exited normally. No
fixture-recovery operation or blind rerun was needed.

## Post-PG final narrow checks and role attribution

All final commands returned exit 0; no production/test source changed after the reviewed hashes.

| Command | Result | Log |
| --- | --- | --- |
| `pnpm --filter @keyif/worker build` | Passed | `/tmp/cv2-03b1-build.log` |
| `pnpm exec eslint apps/worker --max-warnings 0` | Passed | `/tmp/cv2-03b1-lint-final.log` |
| `pnpm --filter @keyif/worker typecheck` | Passed | `/tmp/cv2-03b1-typecheck-final.log` |
| `pnpm --filter @keyif/worker test` | 3 files / 31 tests passed | `/tmp/cv2-03b1-unit-final.log` |

Final `git diff --check` passed. Worker build only compiled ignored dist output; no built backfill,
worker consumer or other service was started. No API/client/web/mobile/full-workspace replay.

Independent Code Reviewer and API/worker-security peers approved **source and probe design**, not
executed PostgreSQL success. The code report's 29-test number is an earlier implementation-run log
snapshot; the current implementation unit run and final rerun are **31 tests** (including the added
ordinary branch-failure regressions), not a reviewer-run 31-test result. The current reviewed source
hashes matched at execution: db.ts `c604266cd95e19dd6fde7b817a5b4f476483dc41a50bda03c0f946d6aae3950e`,
harness `ac877a5360f934fac28710ee1154142983714920a0a04dd0f290f11bf34e58fa`, config
`caecaf5b5108b2de69ae72f282207e87d68fd6a11d0288b85a3c33175d5e7453`.

The execution authorisation was the **orchestrator's explicit reviewed command gate/task instruction**;
it is not presented as a new owner product/architecture decision. Runtime checks and artifact
inspection here are implementation evidence. Final independent runtime/evidence acceptance remains
with the orchestrator, and no final peer verdict is inferred from these successful implementation runs.
No new agent/model, service/dev/M8 action, schema/migration, backfill/storage operation, commit/push/PR
or deployment was performed in this execution phase. Other agents' WIP and reports were retained.

## Final independent closure

Both independent reviewers inspected the unchanged source snapshot, first/repeat PostgreSQL logs,
mode0600 cleanup artifacts and scoped command evidence, and delivered final **APPROVED / no blocker**.
Their original source-only verdicts and later evidence acceptance remain separately recorded in
[Code review](CV2-03b1-code-review.md) and [API/worker-security review](CV2-03b1-api-security-review.md).
The orchestrator independently verified current production/harness hashes, both cleanup assertions,
all seven fingerprint equalities and permissions. This is final evidence acceptance, without another
DB execution or added runtime scope. Ready for local commit; the limits above remain applicable.
