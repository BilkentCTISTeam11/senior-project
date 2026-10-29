# M8-17 verification — room capture validation worker

Date: 2026-10-17. Branch `feature/mobile-m8`, this worktree. Implemented the Architect review and subsequent Owner decisions: migration, API, pure scene-engine checks and worker; no mobile card. No commit or deployment.

## Delivered behavior

- Additive nullable `RoomCaptureStatus` enum and `rooms.capture_status` / `capture_report`; migration creates the enum before altering the table. Existing rooms, including existing captures, remain null. No backfill, new table or index.
- CAPTURE creation, changed-document PATCH and changed captured-object retype atomically set PENDING, then enqueue after the transaction resolves. Rename, unchanged retype and configurator rooms do not enqueue. Queue errors are logged without failing the completed save; the sweep recovers PENDING rows. Every enqueue has a UUID job id, three attempts and exponential backoff starting at two seconds.
- Second queue consumer in the existing worker process, `ROOM_CAPTURE_CONCURRENCY=2` by default. Startup and ten-minute sweeps enqueue PENDING captures without a fresh waiting/active/delayed job. Shutdown closes both consumers and the capture producer queue.
- Worker reads document hash and previous report, then compares both in its UPDATE. A lost CAS re-reads once before exiting. Deleted/non-capture rows are skipped. Worker and confirmation writes preserve `updated_at`. Rule exceptions produce numeric/code-only INFO `CHECK_ERROR`; DB failures escape to BullMQ retries. Capture logs contain roomId, status and counts, without room documents or exception details.
- Rules follow the owner's inclusive 0.55–2.0 m clear door-width band and nearly-square corner rule. Other checks cover clamped/unusual ceilings, high window sills (INFO), opening spans exceeding local ceiling areas/frames, thin interior walls, visible object containment, effective anchors, local floor/ceiling elevations, furniture crossing boundaries by over 5 cm, and spotlight ceiling gaps (INFO). No raised-step multiple rule or reachable REJECT in v1.
- Confirmations use stable keys plus target fingerprints. Corners use centimeter vertex/adjacent-length fingerprints rather than bare indices. Unchanged targets retain confirmation; replaced or changed targets lose it. Report revisions advance even within one clock millisecond.
- Owner-only `POST /rooms/:id/capture-checks/:key/confirm` accepts the exact `{ checkedAt }`; stale/PENDING reports return 409 `CAPTURE_REPORT_CHANGED`. INFO/already-confirmed checks are no-ops; non-owner/non-capture returns 404. Status is advisory and never blocks use.
- GET detail includes the report; list and other responses expose status without the report. Typed OpenAPI schemas describe the report and confirmation body. Wire reports contain at most 50 items, with unanswered questions first. Full reports remain in storage for aggregation and confirmation, so questions beyond the first page cannot disappear from status; confirming visible questions exposes subsequent ones on GET.
- The only mobile edit is `captureStatus: null` in the existing typed room test fixture, required by the regenerated API contract. No routes, UI, strings, polling, card or editor-link behavior changed; those remain M8-17b.

## Checks

All log/artifact paths below are under `/tmp/keyif-m8-17-*`.

| Check | Result | Evidence |
| --- | --- | --- |
| Prisma client generation | PASS; generation only, no dev migration | `/tmp/keyif-m8-17-prisma-generate-final.log` |
| Workspace `pnpm build` | PASS; existing web chunk-size warning | `/tmp/keyif-m8-17-build.log` |
| Scene-engine tests / typecheck | PASS; 20 files, 325 tests | `/tmp/keyif-m8-17-engine-test.log`, `/tmp/keyif-m8-17-engine-typecheck.log` |
| Worker tests / typecheck | PASS; 84 tests; 2 existing opt-in Blender tests skipped | `/tmp/keyif-m8-17-worker-test.log`, `/tmp/keyif-m8-17-worker-typecheck.log` |
| API unit tests | PASS; 9 files, 44 tests | `/tmp/keyif-m8-17-api-test.log` |
| API/worker/new engine eslint, zero warnings | PASS | `/tmp/keyif-m8-17-api-worker-eslint.log` |
| API typecheck | PASS | `/tmp/keyif-m8-17-api-typecheck.log` |
| Guarded whole API e2e suite | PASS; 28 files, 260 tests; both temporary workers stopped | `/tmp/keyif-m8-17-api-e2e.log`, `/tmp/keyif-m8-17-worker.log`, `/tmp/keyif-m8-17-processes.log` |
| `pnpm --filter @keyif/api-client check` | OpenAPI export/build and generation PASS; final git-diff check exits 1 for intended uncommitted contract changes | `/tmp/keyif-m8-17-api-client-check.log` |
| Independent client regeneration / typecheck | PASS; regenerated hashes identical | `/tmp/keyif-m8-17-client-idempotence.log`, `/tmp/keyif-m8-17-client-integrity.json`, `/tmp/keyif-m8-17-client-typecheck.log` |
| Mobile eslint / final typecheck | PASS, zero eslint warnings | `/tmp/keyif-m8-17-mobile-eslint.log`, `/tmp/keyif-m8-17-mobile-typecheck.log` |
| Full mobile Jest | PASS; 68 suites, 1,051 tests, 3 snapshots; 1 existing TODO | `/tmp/keyif-m8-17-mobile-jest.log` |
| `expo export --platform all` | PASS; iOS, Android and web | `/tmp/keyif-m8-17-export.log`, `/tmp/keyif-m8-17-export/` |
| Root lint / typecheck / unit tests | PASS, including mobile after fixture adjustment | `/tmp/keyif-m8-17-root-lint.log`, `/tmp/keyif-m8-17-root-typecheck.log`, `/tmp/keyif-m8-17-root-test.log` |
| Expo Doctor | 20/21; eight existing SDK package patch mismatches; network retry completed remote checks | `/tmp/keyif-m8-17-expo-doctor.log`, `/tmp/keyif-m8-17-expo-doctor-retry.log` |
| Mobile React graph | PASS; React and React DOM 19.2.3 | `/tmp/keyif-m8-17-mobile-react-graph.log` |
| Scope, lockfile and whitespace | PASS; only allowed worker workspace link in lockfile | `/tmp/keyif-m8-17-integrity.json`, `/tmp/keyif-m8-17-final-integrity.log` |

The new tests cover rule boundaries and errors, full-width local ceiling checks, concave notch crossings, bounded report presentation, status aggregation, confirmation preservation/invalidation, corner identity after vertex insertion, stale/deleted worker reads, document/report CAS losses, confirmation/worker interleaving, monotonic revisions, sweep recovery/fresh-job deduplication, unique retry options, Nest queue injection, post-transaction enqueue, enqueue failure, rename/configurator exclusions, retype, ownership and both updatedAt invariants. The live queue test holds a DB row lock while the first job is active, then re-enqueues a second distinct job and verifies both complete.

The initial isolated run applied the migration successfully but failed one existing retype test because its whole-row equality included asynchronously changing capture fields. That assertion now excludes only the two advisory validation fields while preserving every other room field, including document and updatedAt. The final full run passes. Earlier evidence: `/tmp/keyif-m8-17-api-e2e-initial.log`, `/tmp/keyif-m8-17-worker-initial.log`.

An initial mobile typecheck overlapped a clean package build and observed transient missing/incomplete declarations. After the build, only the newly required captureStatus test fixture field remained (`/tmp/keyif-m8-17-mobile-typecheck-after-build.log`). The fixture was updated and final mobile/root typechecks pass.

## Isolation and dependency evidence

The complete `/tmp/keyif-m8-17-e2e.cjs`, copied from `/tmp/keyif-m8-11-e2e.cjs`, was shown before execution. Its unchanged SHA-256 is `efd2a200aeb8067f1ebc98a387662dd43aa3bba4d69e8881b467b0717a7319c6`.

The wrapper pins `keyif_mobile_e2e`, Redis `redis://localhost:6379/5`, bucket `keyif-m8-17-e2e`, its matching public URL and `/tmp/keyif-m8-17-worker-tmp`. Configuration and live `SELECT current_database()` guards precede each write-capable child, migration and bucket creation. `prisma migrate deploy` ran only there: first run applied `20261017120000_room_capture_validation`; final run found no pending migrations. The wrapper starts the existing worker main with both asset-pipeline and room-capture consumers, waits for readiness, then runs the complete API suite. Its finally block sends SIGTERM and awaits exit. Final worker parent/child PIDs 9293/9299 exited; first-run 7847/7853 exited too. The process audit shows only the owner's pre-existing worker in the other worktree.

Initial sandbox localhost access was rejected at the read-only database guard; the permitted runs used the same wrapper. No seed, shared bucket access, dev DB `keyif_mobile` access, other server startup, browser e2e, shared harness/CI change, QA-status edit or commit occurred. Expo export used its static bundler as required.

No external dependency was added. `apps/worker` gains only `@keyif/scene-engine: workspace:*`; the lockfile diff is exactly that three-line importer link. The first pnpm build/generate commands triggered pnpm's automatic dependency setup and stalled on sandbox DNS restrictions. Dependencies were restored with `pnpm install --frozen-lockfile`, scripts enabled (`/tmp/keyif-m8-17-install.log`); neither `--offline` nor `--ignore-scripts` was used. Only the task's explicitly identified stalled children 1267/1271/1272 and 1600/1601/1602/1603 were stopped. Owner M7 dev processes 86026, 83413, 16120 and 73377 were not signalled. Workspace settings and external locked versions remain unchanged.

## Owner migration command — NOT RUN against dev

After reviewing the SQL, from this worktree with the owner's dev `.env` configured:

```sh
pnpm --filter @keyif/api prisma:deploy
```

This command is for the owner to apply pending migrations to dev. This task only wrote the migration and deployed it to the guarded e2e DB. Do not use `prisma migrate dev` or seed as part of this release.

## Deploy order

**Migration → worker → API → mobile (M8-17b, later).** Rebuild the shared jobs/scene-engine packages with the worker/API release. Apply the nullable schema first, then deploy the worker with its new queue/sweep, then the API producer, endpoint and matching API client. Existing captures remain unchecked; backfill requires a separate task. This task has no mobile feature release; the check card/polling/editor link comes in M8-17b.

## Owner phone steps and remaining limits

1. After the migration, worker and API releases, save a new capture on the current phone build. Saving and opening the room must remain usable. There is no new check card in M8-17.
2. Inspect that room with authenticated GET: it should progress from PENDING to VALIDATED or NEEDS_USER. For an ASK, use its encoded key and the report's exact checkedAt to confirm, then GET again. Confirming all questions should yield VALIDATED without changing updatedAt. Change the questioned geometry and verify PENDING/revalidation and invalidation of that target's confirmation.
3. Rename a capture and edit a configurator room; neither should enqueue. Open an older unchecked capture; its status/report should remain null. Later exercise M8-17b's UI and phone accessibility separately.

Not verified on a physical phone: LiDAR accuracy, native rendering/accessibility, or actual deployment. Sensor/image/depth checks are unavailable to this numbers-only worker by design. The ten-minute wall-clock interval and production restart recovery were not observed for a full ten minutes; sweep recovery/fresh-job handling are covered by deterministic unit tests and the startup sweep runs in the wrapper. The two opt-in local Blender integration tests (`KEYIF_BLENDER_IT=1`) were not enabled; they are outside this room-validation change. The existing mobile golden-scan TODO remains. Expo Doctor's eight pre-existing mismatches are @expo/metro-runtime, expo, expo-constants, expo-dev-client, expo-linking, expo-router, expo-splash-screen and jest-expo; no dependencies were upgraded. The API-client uncommitted-diff qualification remains as described above.

## Review fixes

Applied all six items in `M8-17-review-fixes.md` on 2026-10-18 to the uncommitted M8-17 work. This section supersedes the earlier unconditional report-revision and queue-freshness descriptions.

1. **Bound API enqueue waits.** `enqueueCapture` races queue insertion against 1.5 seconds, clears its timer, and returns the saved PENDING room on failure/timeout. The pending insertion retains a rejection handler if Redis rejects later; the sweep remains the recovery path. A fake-clock unit test uses a hanging queue, proves return at 1.5 seconds, and exercises a late rejection.
2. **Preserve queued jobs and unchanged reports.** Waiting, delayed, prioritized and waiting-children jobs count as fresh regardless of age; only active jobs expire by age. The worker reads capture_status too and skips UPDATE when the non-PENDING status, rulesVersion and canonical items are unchanged. This preserves checkedAt and confirmations. Tests cover old waiting jobs, old active recovery, unchanged confirmed/unconfirmed reports, and PENDING/changed-version/items/status writes. The live e2e now waits for a duplicate job to complete and verifies checkedAt remains usable for confirmation.
3. **Bound startup/sweep/shutdown behavior.** Signal handlers are registered before the nonblocking startup sweep. Each sweep has a three-second timeout; its in-flight latch remains held until the underlying operation settles, preventing overlapping sweeps after timeout. Shutdown waits at most one second for a sweep, two seconds for both consumers and the queue to close, and 0.5 seconds for the pool, with a four-second final disconnect/exit deadline. The worker test imports main with hanging Redis/close/pool mocks, proves startup completes and signals were installed first, advances past a ten-minute sweep tick without overlap, and verifies bounded cleanup with no remaining timers. Redis errors from the asset consumer also have an error listener.
4. **Check nearly-square concave corners.** Removed the convex-only filter. The folded interior angle handles a 266° concave corner as four degrees off square and is independent of winding. The new L-room test checks both clockwise and counter-clockwise polygons; deliberate angles and the existing length/band boundaries still pass.
5. **Identify failed targets.** CHECK_ERROR keys now follow `CHECK_ERROR:<kind>:<id>:<RULE>`. Opening, structure and object failures retain their actual targets; room/document checks use the room target sentinel. Two failing objects produce distinct keys for both rules, without exception text.
6. **Compare documents canonically.** API document-change detection uses the shared pure captureFingerprint serializer, which sorts nested object keys and ignores undefined object properties while preserving array order. A unit test reorders nested surface-color properties and verifies that a rename neither sets PENDING nor enqueues.

| Review check | Result | Evidence |
| --- | --- | --- |
| Scene-engine build, unit tests and typecheck | PASS; 20 files, 327 tests | `/tmp/keyif-m8-17-review-engine-build.log`, `/tmp/keyif-m8-17-review-engine-test.log`, `/tmp/keyif-m8-17-review-engine-typecheck.log` |
| Worker unit tests and typecheck | PASS; 9 files passed, 88 tests passed; 2 existing opt-in Blender tests skipped | `/tmp/keyif-m8-17-review-worker-test.log`, `/tmp/keyif-m8-17-review-worker-typecheck.log` |
| API unit tests and typecheck | PASS; 9 files, 46 tests | `/tmp/keyif-m8-17-review-api-test.log`, `/tmp/keyif-m8-17-review-api-typecheck.log` |
| API/worker/new engine eslint | PASS; zero warnings | `/tmp/keyif-m8-17-review-eslint.log` |
| Whole guarded isolated API e2e | PASS; 28 files, 260 tests; temporary workers stopped | `/tmp/keyif-m8-17-review-api-e2e.log`, `/tmp/keyif-m8-17-review-worker.log`, `/tmp/keyif-m8-17-review-processes.log` |
| `api-client check` | OpenAPI export/API build and generation PASS; final git-diff assertion exits 1 for the intended, already-uncommitted M8-17 contract changes | `/tmp/keyif-m8-17-review-api-client-check.log` |
| Independent client regeneration | PASS; both generated hashes identical to the prior verification | `/tmp/keyif-m8-17-review-client-idempotence.log`, `/tmp/keyif-m8-17-review-client-integrity.json` |
| Wrapper/scope/lock/migration/whitespace integrity | PASS; protected files and complete wrapper unchanged | `/tmp/keyif-m8-17-review-before.json`, `/tmp/keyif-m8-17-review-integrity.json`, `/tmp/keyif-m8-17-review-final-integrity.log` |

The first review e2e run passed 259/260 tests: its lock-based active-job test assumed every validation would UPDATE, but the new no-op optimization correctly finished it immediately. The test now marks its isolated room PENDING before taking the row lock. Both distinct jobs then remain testable while real validation is active, and the final full suite passes. Initial evidence is retained in `/tmp/keyif-m8-17-review-api-e2e-initial.log` and `/tmp/keyif-m8-17-review-worker-initial.log`.

The complete wrapper was shown again before execution and remained byte-for-byte unchanged at SHA-256 `efd2a200aeb8067f1ebc98a387662dd43aa3bba4d69e8881b467b0717a7319c6`. Every guard still pins the e2e DB, Redis db 5, isolated bucket/public URL and worker temp path before write-capable steps. Both review runs report no pending migrations. Final temporary parent/child PIDs 15760/15766 and initial review PIDs 14993/14999 exited; the process audit confirms owner dev PIDs 86026, 83413, 16120 and 73377 remain running. Only the wrapper started temporary workers; no owner server or Redis service was stopped.

No `pnpm install`, dependency/lockfile/workspace change, migration/schema edit, dev database/shared bucket access, seed, shared harness/CI edit, mobile edit, QA-status edit, other server, browser e2e or commit occurred during these review fixes. Hash checks include the migration, lockfile, worker manifest, QA-status file and review specification. The owner migration command remains **not run against dev**, and deployment remains **migration → worker → API → mobile (M8-17b later)**.

Remaining limits: outage behavior was tested with deterministic hanging mocks, without disrupting the owner's live Redis. Physical-phone behavior, production deployment/restart recovery and a real ten-minute outage interval remain unverified. The two existing opt-in Blender tests were not enabled. The API-client uncommitted-diff qualification remains; earlier phone/Expo Doctor limitations are unchanged and those mobile checks were not part of this review rerun.
