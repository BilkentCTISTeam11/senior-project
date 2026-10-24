# CV2-03b3c2 — implementation validation / runner-review gate

Date: 2026-10-24. Status: **ready for runner review; real PostgreSQL check NOT RUN**.

## Authority and base

Implemented the exact `/private/tmp/cv2-03b3c2-implementation-task.md`, the concrete promotion-locks
spec including K1–K10, and architect report sections 5–6. Actual starting HEAD was `1d8a2a7`, one
documentation-only commit after the task's `59db53b`; it adds this c2 spec. c1 is `75ed387`.
No new subagents or model switch. Orchestrator-owned handoff/assets WIP was preserved.

## Independent review and runner corrections

Orchestrator: **Claude**. Independent **Code Reviewer** and **API/security** both APPROVE the
application source. Their execution-gate findings are tracked in `CV2-03b3c2-review-fixes.md`.
S1–S4 and C1–C3 are implemented below; this is implementation evidence, not a claim that the
reviewers have re-approved the revised runner or that the DB probe has run.

- S1: all three API Prisma pools assert current_database/current_schema = keyif_catalog_e2e/public
  inside their settings transaction, before fixture writes; identities are included in lock evidence.
- S2: runner and test require explicit local port 5432; runner clears URL fragments, test rejects them.
- S3: child environment is an explicit pre-dotenv allowlist (PATH, HOME, PNPM_HOME, npm_execpath,
  npm_node_execpath, NODE, CV2_PROMOTION_DB_REVIEWED) plus forced probe settings. The dotenv-loaded
  environment is never spread into the child.
- S4: preserved-table fingerprints now include tenant_access_logs (eleven tables in total).
- C1: each scenario-5 order records its own storage/queue starting offsets and requires exactly
  put(new key), delete(the same key), with no queue event in that scenario.
- C2: scenario-3 target starts noncurrent beside a current sibling; both negatives explicitly
  preserve the sibling as current and all existing flags.
- C3: evidence JSON is written only after a successful connection. Pre-connection rejection creates
  no evidence artifact.

Four application-source SHA-256 values were captured before these fixes and matched afterwards.
Only the DB-check, local runner and this validation document were edited in this review-fix pass.
No new independent review, DB execution or application behavior change is claimed.

## Application changes

- API-local `object-promotion.ts`: transaction-only product `FOR UPDATE` identity lock; scoped
  sibling clear and target `updateMany` with target count exactly one, preserving updatedAt writes.
- Vendor makeCurrent: unchanged ownership preflight, then interactive transaction product lock →
  VALIDATED tuple `SELECT id … FOR UPDATE` → camelCase Prisma row read → scoped promotion.
- Admin approve: plain asset-parent read → product lock → captured-parent scoped claim/fallback →
  target/sibling promotion → same-parent linked-request completion → audit. Reject retains its
  original parent-relation-only claim behavior.
- Admin deliver: unchanged preflight/staging; product lock now precedes request lock, asset insert,
  request update and audit. Staging cleanup and post-commit queue behavior are unchanged.
- Worker source, schema, admission constraint, DTOs/decorators, version allocation, retry/reject/
  status routes and public API schema are unchanged. No concurrency certification is claimed yet.

## Executed checks (no DB probe)

| Command | Result | Log |
| --- | --- | --- |
| `pnpm exec eslint apps/api --max-warnings 0` | PASS, exit 0 | `/tmp/cv2-03b3c2-review-api-lint.log` |
| `pnpm --filter @keyif/api typecheck` | PASS, exit 0; includes `test/promotion-locks.db-check.ts` | `/tmp/cv2-03b3c2-review-typecheck.log` |
| Initial focused promotion/boundary units (unchanged; also included in fresh full API run) | PASS, 2 files / 59 tests | `/tmp/cv2-03b3c2-focused.log` |
| `pnpm --filter @keyif/api test` | PASS, 18 files / 215 tests | `/tmp/cv2-03b3c2-review-unit.log` |
| `pnpm --filter @keyif/api-client check` | PASS, exit 0; exporter + generation + git diff | `/tmp/cv2-03b3c2-review-api-client.log` |
| `git diff --exit-code -- packages/api-client` | PASS, no diff | terminal check |
| `git diff --check` | PASS | terminal check |
| `node --check /private/tmp/cv2-03b3c2-runner.cjs` | PASS, syntax only; runner not executed | terminal check |

Focused units record product-before-target/request/writes per path, vendor eligibility recheck after
product locking, supported-parent scoping of approve's claim and fallback, tuple and unsupported-kind
negatives with rollback, exact error contracts and camelCase success response shapes. Unsupported
rows are synthetic unit fixtures only; the admission constraint has never been disabled.

## Pending real-DB probe — review source before authorising execution

Source: `apps/api/test/promotion-locks.db-check.ts`.
Config: `apps/api/vitest.promotion-locks.config.ts` (SWC; no globalSetup, AppModule or ordinary e2e bootstrap).
Dedicated script: `test:promotion-locks:reviewed`; not selected by ordinary unit/e2e patterns.
Exact local wrapper: `/private/tmp/cv2-03b3c2-runner.cjs` (prepared and syntax-checked, NOT RUN).

After orchestrator review, the exact command is:

```sh
cd /Users/ulasctmac/projects/keyif-catalog-v2
CV2_PROMOTION_DB_REVIEWED=1 node /private/tmp/cv2-03b3c2-runner.cjs
```

The wrapper reads catalogue-local credentials quietly, accepts only localhost/127.0.0.1 catalogue
URLs on explicit port 5432 and schema=public, clears URL fragments, and derives **keyif_catalog_e2e/public**, sets Redis DB 6 (unused), and passes
`PGOPTIONS=-c lock_timeout=3000 -c search_path=public` before the child process imports anything.
Only the explicit environment allowlist plus forced probe settings reaches the child. No URL/credentials are logged. It invokes only:

```sh
pnpm --filter @keyif/api test:promotion-locks:reviewed
```

The Vitest config bounds each test at 15s and hooks at 30s. The wrapper does not force-kill a process
on an enclosing short timeout that could prevent finally cleanup. It writes a unique 0600 log
`/tmp/cv2-03b3c2-db-check-<timestamp>.log`.

### Setup / deterministic overlap

- The probe independently rejects nonlocal or non-e2e URLs, checks current database/schema and the
  validated OBJECT-only admission constraint, confirms each of the three API pool identities inside a settings transaction, and confirms its random audit actor has no user/audit row.
- Uses existing vendor/category references; creates no user, vendor, category, admin membership or
  configuration. Fingerprints existing tables and both references before fixture writes.
- Three real PrismaService instances, real AuditService/TenantService, recording storage/queue stubs;
  worker module dynamically imported only after forced isolation. No HTTP auth, Redis, mail, storage
  client, upload or conversion is exercised.
- Actual API and worker pools verify lock_timeout=3s and lock_timeout > deadlock_timeout. API isolation
  remains READ COMMITTED. A separate gate connection holds the fixture product; actors start one at a
  time only after pg_stat_activity/pg_blocking_pids prove each wait. Later soft-blocking FIFO edges are
  followed transitively to the gate. Gate waits are capped at 1400ms, with a 1500ms hold assertion.
- Scenarios 1–6 and 5b: one-winner double approval; approve → makeCurrent → actual worker promotion
  with last-started target current; vendor/request tuple negatives; same-parent request completion;
  both linked approve/deliver orders with exact documented conflicts; second-request overlap with both
  successes; ordinary real-SQL delivery. Any deadlock/lock/transaction timeout fails the expected outcome.

### Writes, cleanup and evidence

- Writes only unique ledgered OBJECT products, assets, model requests and real route audit rows.
  Product/asset/request UUIDs are checked absent before being entered into the cleanup ledger.
- Delivery asset ids are read from the real response. Exact fixture-product asset discovery is a
  backstop for a lost response; no existing product is included in that discovery.
- Finally: release gate; drain/close worker and Prisma pools before cleanup; remove audit rows only
  for `actor_id = fixture actor AND target_id = ANY(fixture asset/request ids)` inside a transaction
  with `SET LOCAL keyif.audit_maintenance = 'on'`. Delete requests/assets only by fixture ids AND owned
  product ids, then products by ids AND fixture slugs (cascade backstop). No broad DELETE or setting write.
- Verify zero residual fixture rows, all eleven preserved-table fingerprints and existing vendor/category
  fingerprints, and the still-validated admission constraint. A unique exclusive-created 0600 JSON file (only after a successful connection)
  `/tmp/cv2-03b3c2-evidence-<runId>.json` records fixture/reference ids, outcomes/wait edges, lock settings,
  recording-adapter effects, cleanup failures and pre/post fingerprints. No real success artifact exists yet.

No DB check, migrations, reset, seed, storage write, service restart, paid call, ai-server/R2/live
operation, commit, push, PR or deploy was performed. Independent review and real-DB outcomes remain
for the orchestrator; ProductKind admission stays CLOSED.

## Reviewed DB check run (orchestrator Claude, 2026-10-24)

`CV2_PROMOTION_DB_REVIEWED=1 node /private/tmp/cv2-03b3c2-runner.cjs` on keyif_catalog_e2e/public: 1 file, 8/8 passed (exit 0). Log `/tmp/cv2-03b3c2-db-check-1792819010764.log`, evidence `/tmp/cv2-03b3c2-evidence-f1570f82-68da-460c-891c-2c66ce6c83ea.json` (both 0600, local only).
