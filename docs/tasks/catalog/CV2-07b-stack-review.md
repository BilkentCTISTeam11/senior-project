# CV2-07b narrow isolated-stack safety review — 2026-10-25

Verdict: **HOLD execution gate until the two runner corrections below.** Isolation and the authorised
HTTP fixture write scope are acceptable. No runner, test, preflight, server, database/storage write,
process operation or browser action was executed by this reviewer. This report is the only write.

## Must fix before run

🔴 **Cleanup assertion always rejects successfully soft-deleted designs.**
`07b-stack.cjs:19` selects every matching design without selecting/filtering `d.deleted_at`.
`:29–33` then requires zero new matching IDs. `apps/api/src/rooms/designs.service.ts:204–207`
implements DELETE as `deletedAt = new Date()`, so both normally cleaned designs still match and the
runner declares failure after an otherwise successful two-project test. Select deleted_at and
assert all new designs are soft-deleted, or query only `d.deleted_at IS NULL` when measuring designs
remaining. Preserve evidence of the two created/withdrawn designs if useful.

🔴 **Owned process-group cleanup depends on the group leader's exit state.**
`07b-stack.cjs:18` skips exited/signalled leaders and stops waiting as soon as the leader exits.
The web and test commands are launched through pnpm; descendants (Vite/Chromium/Playwright workers)
can outlive their leader, so a failed or interrupted run can leave detached owned children. Track
and probe the owned process group independently of the child exit event, signal only that group,
and confirm its disappearance; escalate surviving owned groups after the grace period.
Also `:36–37` marks stopping without preventing subsequent `launch` calls. A signal during readiness
can let `run()` resume and launch the next detached child while stopOwned is processing its earlier
snapshot. Guard launches when stopping and share one idempotent cleanup promise, so finalisation
and signal handlers cannot race or leave newly launched children.

## Accepted safety boundaries

- 07b-env validates local PostgreSQL5432 input from only keyif_catalog/keyif_catalog_e2e and forces
  keyif_catalog_e2e/public; it validates local Redis6379 and forces DB6. It validates local HTTP
  MinIO9000 and forces keyif-catalog. No live/R2 URL or alternate DB can pass these guards.
- Child environment excludes paid-provider credentials, forces noop mail, Blender off, worker
  concurrency1, and ports/proxy/API URLs3101/5274. Existing root dotenv loaders do not overwrite
  the explicitly supplied isolation variables. No migration/seed/reset/queue flush command exists.
- Preflight DB work uses BEGIN READ ONLY, checks database/schema/migration checksums/category rules/
  seeded admin/closed OBJECT gate. Queue queries inspect only DB6. The zero-before/one-owned-worker-
  after consumer policy and runnable queue counts refuse a conflicting isolated stack.
- Free-port checks fail without killing existing listeners. Launches use detached owned groups,
  and there is no broad pkill/killall/pane/shared-daemon operation. The lifecycle defect above is
  failure to fully clean owned groups, not an instruction to touch shared services.
- Two sequential Playwright projects (--workers=1) exercise the previously reviewed test. Its
  writes are local HTTP account/vendor approval, rooms/designs, four parametric product/image/model
  fixtures and their deactivation/soft-delete. Test IDs/names are unique; no catalog-wide deletion.
  Model generation writes only the permitted local bucket. Account/room/asset remnants are within
  the acknowledged local E2E fixture scope; fixture cleanup does not promise storage erasure.
- Private run directory0700 and log/evidence files0600 contain runtime artifacts/traces. Environment
  credentials are not printed by the runner. Auth-bearing traces must remain private.
- The approval variable must remain unset until corrections are reviewed. Root owns actual stack
  execution, postflight and mobile/desktop visual evidence; this review adds no runtime pass claim.

## Reviewed runner hashes

```text
f68dea1f41ec9f42a58e751def8a29dcaa10a11472f0f715fe522737fb998d78  07b-env.cjs
f577ee3959080f1e7ef7b19d285c7adcb3a5698c1a6900e67b98f2c4ee5fc801  07b-preflight.cjs
38d4a15f8527e2ffae52c09ab516d1471eaccafab39d4aa224ce75f1bb491673  07b-stack.cjs
```

## Follow-up source gate — corrected runner

Current verdict: **APPROVE the isolated stack source gate.** This supersedes the earlier HOLD for
07b-stack.cjs SHA256 `4da08c77088eb6b9fc53c665631350c64612945a6eac82a46280a7bb641ba9bf`.
Only the requested fixes were reread; no execution or broader application review was performed.

- Cleanup now reads each design tombstone, requires exactly two new designs with deleted_at set,
  requires no new live designs, and retains the four withdrawn/soft-deleted product assertion. This
  matches the already inspected DELETE semantics and closes the deterministic false failure.
- Owned group cleanup now probes negative PGIDs independently of leader exit, sends TERM, waits,
  escalates survivors with KILL, waits again, and records/asserts group absence. The two pnpm groups
  are no longer skipped merely because their leaders exited. No shared process group is targeted.
- launch and readiness refuse once stopping begins. stopOwned sets stopping synchronously and
  shares one promise across signals/finally, closing the newly launched detached-child race.
  Finalisation records shutdownComplete, persists evidence once and retains interruption metadata.

The two required corrections are source-accepted. Root may set CV2_E2E_STACK_REVIEWED=1 for this
exact reviewed runner under the existing local E2E authorisation. A passing result still requires
zero test exit, successful postflight/fixture assertions, shutdownComplete=true, and no interrupted
signal; interrupted runs must never be accepted from the passed boolean alone. Actual execution,
cleanup verification and mobile/desktop visual evidence remain root's work. This review claims none.
