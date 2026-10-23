# CV2-03b3b implementation validation

## Scope and roles

Implementation started from architect-approved spec commit `815b2cb` (following 03b3a `4ec0b3d`). The final observed HEAD is `ba89b53`, the parent's CV2-05 documentation commit. Parent-owned assets/handoff and subsequent documentation WIP were preserved. The architect approved the spec; independent source/security review, isolated runner execution, final acceptance and any commit remain with the parent/orchestrator. This document does not claim those implementation approvals.

Production changes are confined to `admin-products.controller.ts`, `admin-product-moderation.service.ts` and the product predicates in `admin-placement.controller.ts`.

- Detail requires explicit OBJECT identity and existing structural geometry before checks, vendor-summary queries or signing. DRAFT/INACTIVE eligibility and the shared helper contract remain unchanged.
- Actual bulk/review/request-changes/take-down/restore mutation predicates and zero-claim fallback counts require undeleted OBJECT identity. Existing version/take-down conflicts, mixed bulk partial success/skipped ordering, transaction audits and post-commit mail remain intact. No ACTIVE, vendor-approval or geometry eligibility was added to metadata claims. Vendor-summary commercial counts remain all-kind.
- All moderation views/counts/checks/next inherit OBJECT filtering before geometry arithmetic. The unrelated new/update review discriminator is unchanged.
- Placement product groups filter OBJECT; mismatch filtering belongs in the LEFT JOIN ON clause, preserving empty rules. Type, category, mesh and rule-write behavior is unchanged.

## Executed checks (no DB execution)

| Check | Result | Evidence |
| --- | --- | --- |
| Focused real-handler controlled-adapter unit specs | 2 files / 34 passed | `/tmp/cv2-03b3b-focused-unit.log` |
| `pnpm --filter @keyif/api typecheck` | Exit 0 | `/tmp/cv2-03b3b-typecheck.log` |
| `pnpm exec eslint apps/api --max-warnings 0` | Exit 0 | `/tmp/cv2-03b3b-lint.log` |
| `pnpm --filter @keyif/api test` | Exit 0; 16 files / 156 passed | `/tmp/cv2-03b3b-unit-final.log` |
| `pnpm --filter @keyif/api-client check` | Exit 0; Nest build/export and generated-client parity | `/tmp/cv2-03b3b-openapi-client-parity.log` |
| `git diff --check` | Exit 0 | Final workspace check |
| Client artifacts and existing app helper diff | Empty | `git diff --exit-code -- packages/api-client apps/api/test/helpers/app.ts` |

The public exporter uses Nest preview mode without app initialization/listening. No integration setup, PostgreSQL fixture, migration, reset, seed, client generation, storage request or service control was run. The parity command rebuilds API dist and regenerates the unchanged public client schema. Existing helper `LOG_LEVEL=error` is preserved.

Unit fixtures exercise real handlers with predicate-aware adapters: unsupported/missing identity and malformed detail geometry, no-effect claim failures, ordinary conflicts, non-ACTIVE claims, bulk siblings, sequential single-winner state changes, all moderation views and placement zero-rule behavior. Synthetic unsupported rows are not persisted SURFACE fixtures. These results do not prove PostgreSQL execution, concurrent locking, real fixture cleanup or full-table preservation.

## Runtime review gate — STOP before execution

New source: `apps/api/test/admin-object-products.e2e.ts` (three cases). Existing configuration: `apps/api/vitest.e2e.config.ts`; existing lifecycle: `test/global-setup.ts`, `test/helpers/app.ts` and `test/helpers/e2e-admin.ts`. No new runner/framework/config was introduced. The legacy `admin-moderation.e2e.ts` is neither imported nor selected, avoiding its unconditional shared SCONCE restoration.

Proposed inner command from repository root, **NOT executed**:

```sh
pnpm --filter @keyif/api exec vitest run --config vitest.e2e.config.ts test/admin-object-products.e2e.ts
```

The parent must inspect and supply the isolated wrapper before execution: local `keyif_catalog_e2e/public`, Redis DB 6, `keyif-catalog` bucket, API port 3101/web 5274 environment with the helper's ephemeral listener, preserved dev 5273 CORS origins, closed product-kind gate, and dedicated-admin absence/preflight. Existing global setup upserts a dedicated admin and its membership; teardown removes only that actor's audit records using the existing transaction-local audit-maintenance switch, then the account. A pre-existing dedicated account must not be silently overwritten by the wrapper.

Fixture writes are bounded to a unique registered vendor/user and approval, three uniquely named categories, two own placement rules and own OBJECT products. Tests exercise non-ACTIVE detail/bulk, concurrent reviewed/take-down/restore claims, request-changes mail/audit, content-version requeue, public visibility and category/anchor counts including an empty rule. A direct own-product edit triggers content-version behavior; one own product is soft-deleted. Registration/auth and decisions also create normal session/audit records. Mail is the existing Noop adapter. There are no uploaded files, model assets/jobs, global placement-type writes or settings writes.

Cleanup selects products only for this run's exact unique vendor email/profile, deletes those selected ids constrained by vendor, then removes rules/categories constrained by successfully tracked ids and the exact unique user. Empty id arrays remain bounded under partial setup; undefined category predicates are never supplied. It asserts owned rows are absent and closes the app in `finally`. Global teardown owns dedicated-admin audit cleanup. SCONCE is snapshotted and compared read-only, never restored or modified. Cleanup is source-reviewed only until the parent records actual runtime evidence; an intermediate cleanup failure can prevent subsequent cleanup steps, while app close still runs.

App initialization still uses existing StorageService lifecycle behavior (including bucket/CORS requests); absence of uploaded files does not imply zero storage effects. The reviewed parent wrapper must preserve catalog dev origins. No runtime success, race result, database preservation or cleanup result is claimed here. No DB execution is authorized by this handoff; stop for parent inspection.

No new subagent/model, commit, push, PR, deploy, migration, reset, seed, R2/live DB or shared-service intervention was performed.

## Parent actual runtime evidence — 2026-10-24

The implementation handoff above predates execution. After independent source/test/static and
exact runner safety approval, parent read the complete new suite and wrapper and executed:
`CV2_API_E2E_REVIEWED=1 node /private/tmp/cv2-03b3b-api-e2e.cjs > /private/tmp/cv2-03b3b-api-e2e.log 2>&1`.
Wrapper SHA25647096cfc33bc4ff4f87213816b645760a9b05e3b455729416f8123534ec62d6f;
suite SHA256b3fcc6d36c927658e6571f492013b7e1775e1a855917176d11e80413ef256735.
Actual result **1file/3tests passed, exit0**,02:23:30,1.51s. No retry/reset/seed/migration.

Exclusive0600 artifact /private/tmp/cv2-03b3b-api-e2e-evidence-00df9447-0b90-44cc-9cde-d59c195d90a5.json
was read and mode verified by parent: keyif_catalog_e2e/public,Redis6/keyif-catalog, exactsuite,
child0/no signal, preconditionsVerified/dedicatedAdminRemoved/closedGatePreserved alltrue.
The three actual cases establish OBJECT DRAFT/INACTIVE detail+bulk, real parallel single-winner
review/takedown/restore with audit/mail/content-version behavior, and own populated/zero-product
rule/anchor counts. Passing afterAll establishes its exact owned fixture absence assertions and
read-only SCONCE comparison; it never writes/restores that shared row. This is not a full-table
fingerprint, universal crash rollback or zero bucket-bootstrap-effect claim. No actual SURFACE
row was persisted; the34 focused negative/compatibility cases remain controlled repositories.

Previously recorded156unit/static/parity results share the same source snapshot; parent-run
integration is distinct from implementation DB-free checks and reviewer file-only inspection.
No browser/mobile/full-workspace rerun, paid/ai-server/R2/liveDB operation or manual service control.
Final independent runtime evidence verdicts are requested separately and are not inferred here.

## Final independent acceptance

Both independent Code and API/security reviewers narrowly inspected the actual3/3log, unique0600
artifact, unchanged source/unit/e2e/wrapper hashes, previous156unit/34focused/static/parity evidence
and exact owned cleanup/SCONCE assertions. Both delivered finalAPPROVED/no blocker. Complete
reports retain source-only and later runtime verdicts separately; neither reviewer ran DB/tests.
Parent post-run API3100/categories and web5273HTTP200, M8 listeners3000/5173/8081 retained,
e2e3101/5274unused. No manual restart or M8 health claim. Final diff/client parity clean; local
commit only, main-owned asset inputs and next03b3c draft remain separate unchanged WIP.
