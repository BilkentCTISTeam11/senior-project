# CV2-03b2 validation and implementation handoff

Date: 2026-10-23. Worktree `keyif-catalog-v2`, branch `feature/catalog-v2`, HEAD `78c0a80`.
Specification: [catalogue boundaries](CV2-03b2-catalog-boundaries.md), with its
[architect closure](CV2-03b2-architect-review.md). Worker03b1 is unchanged. This handoff stops
before database/integration execution; the orchestrator owns the isolated runner, independent final
review and commit. No implementation sub-agent/model change, commit/push/PR/deploy.

## Implemented production boundary

- New `apps/api/src/catalog/object-product.ts`: explicit kind===OBJECT identity, separately from
  structural dimensions/anchor narrowing. No missing-kind fallback, fabricated sizes, positivity,
  finite-number, visibility or placement policy was added.
- `catalog/products.service.ts`: OBJECT ids/count/facets/card/detail/related candidates, numeric
  response guards, whole malformed-bundle omission in editorBatch, and rejected detail before view/
  interaction writes. Unavailable/deleted OBJECT hydration and every validated historical asset
  version remain. Minimal public member summary needs dimensions, not an unselected anchor.
- `catalog/categories.controller.ts`, `vendors-public.controller.ts`: OBJECT product counts and
  candidate/category eligibility, preserving canonical categories and unfiltered map vendors with
  no products. Count/metadata paths do not acquire geometry requirements.
- `catalog/home.service.ts`: OBJECT eligibility before candidate limits, including campaign nested
  membership before dedup/slice24. Ranking/order and BY_ROOM/config behavior are unchanged.
- `catalog/favorites.service.ts`: object-only ids/add/list, with exact user/product removal retained
  as kind-agnostic cleanup.
- `catalog/vendor-products.controller.ts`: consistent object list/count/status groups; unscoped
  owned lookup → existing TenantService ownership/audit → kind rejection. Owned/gallery/removal
  remain identity-only. Full-form root/retained member validation happens before mutation, using
  the prospective response so valid explicit replacement/turning-off can repair old associations.
  Incoming members retain BUNDLE_MEMBER_UNKNOWN; own member summaries remain minimal.
- `rooms/designs.service.ts`: explicit OBJECT/geometry before engine and furniture-priced maps.
  Wrong-kind/malformed scene references retain BLOCK UNKNOWN_PRODUCT in check and block save before
  scene/version/placement-event/count mutation. Undeleted unavailable OBJECT behavior is retained.
- `reviews/reviews.service.ts`, `messaging/messaging.service.ts`: direct legacy product eligibility
  before interaction writes, without changing review business rules or recipient-only attachments.

Global slug/SKU uniqueness, canonical category dependency/delete behavior and commercial quota/
metadata aggregates remain all-kind. No schema/Prisma/DTO/worker/stock/CSV/admin/model/UI/material/
appearance/cost/asset-generation scope was implemented. 03a admission remains CLOSED.

## Source review and corrections

Independent [Code Reviewer](CV2-03b2-code-review.md) and
[API/security](CV2-03b2-api-security-review.md) approved the corrected production source and
controlled-handler test design; neither ran these tests or approved an unseen integration runner.
[Review fixes](CV2-03b2-review-fixes.md) preserves the actual earlier interruption.

R1: own shapeBundleMembers returns retained associations even when isBundle=false. assertFormProduct
now validates every emitted member identity regardless of that flag. Tests cover true/false root
flags through detail/update/activate/deactivate with no transaction/product/variant/member writes;
explicit valid replacement for either flag and actual turning-off remain valid repairs. Metadata-only
owned/removal/reorder keep their identity-only exception.

The earlier focused run passed56/56 but API typecheck found a test-only inferred return-type error at
`result.isBundle`. Replaced that assertion with `expect(result).toMatchObject({ isBundle: false })`;
no production type or behavior was changed for this fix. The prospective-update repository mock also
retains Prisma's undefined-field semantics; that was fixed before the56-test passing snapshot.

## Executed DB-free/static checks

These are implementation-run results, distinct from peer source/log inspection. All final commands
below returned exit0:

| Command | Actual result | Log |
| --- | --- | --- |
| `pnpm exec eslint apps/api --max-warnings 0` | Passed | `/tmp/cv2-03b2-lint-final.log` |
| `pnpm --filter @keyif/api typecheck` | Passed, including final new bundle E2E source | `/tmp/cv2-03b2-typecheck-final.log` |
| `pnpm --filter @keyif/api test` | 11 files /84 tests passed | `/tmp/cv2-03b2-unit-final.log` |
| `pnpm --filter @keyif/api-client check` | API preview OpenAPI build205files/0type issues, client generation/parity passed | `/tmp/cv2-03b2-openapi-client-parity.log` |
| `pnpm exec eslint apps/api/test/catalog-bundle.e2e.ts --max-warnings 0` | Passed after the E2E-source-only addition | `/tmp/cv2-03b2-bundle-source-lint.log` |

`git diff --check` and `git diff --exit-code -- packages/api-client` also passed. No public OpenAPI/
client contract diff. The OpenAPI command was inspected: Nest preview mode does not initialise DB/
storage lifecycle hooks. Its API dist rebuild was disclosed before execution; no manual dev process
restart or availability claim is made. Vitest printed its existing native-config/CommonJS future
compatibility warning, with no suppression needed.

The84-unit result includes the56 focused tests: catalogue19, own vendor26, scene5, interactions6,
plus28 pre-existing API/Prisma unit tests. The earlier focused run is separately retained in
`/tmp/cv2-03b2-focused-unit.log`; its56 results must not be reported as peer-executed tests or actual
PostgreSQL Surface verification. Adding the separate DB-only bundle source did not change unit-test
files or public contracts, so only its lint and API typecheck were rerun afterward.

## New narrow OBJECT bundle E2E source — NOT EXECUTED

File: `apps/api/test/catalog-bundle.e2e.ts`. No new runner/config/framework/global helper was added.
Uses existing createTestApp/adminToken/registerVendor/loginAs/bearer conventions and the existing
`vitest.e2e.config.ts`. Existing API tests had no actual bundle regression; the web bundle test is
not a substitute for these service/controller response boundaries.

Three real API cases are prepared:

1. Two owned ordinary OBJECT member products and a bundle created through vendor routes; full
   membership/distinct offsets and exact minimal own summary keys id/name/slug/thumbnailUrl.
2. Ordinary activation using gallery DB metadata; public detail and editor batch retain the whole
   member list/offsets. An independent DRAFT OBJECT root remains returned with available=false.
3. Metadata edit and deactivation retain members; explicit valid replacement replaces the set;
   actual turning-off clears joins and editor batch does not expose bundleMembers afterward.

Source uses only actual OBJECT fixtures. No SURFACE insert, nullable-field change, admission
relaxation, worker/queue job, model/file creation or storage upload/delete. Historical validated asset
versions and richer wrong-kind cases already have unit coverage and were not expanded into this E2E.

### Proposed invocation — requires the orchestrator's isolated wrapper/source approval first

From worktree root, only AFTER the orchestrator supplies/reviews the environment wrapper:

```sh
pnpm --filter @keyif/api exec vitest run --config vitest.e2e.config.ts test/catalog-bundle.e2e.ts
```

This is a proposed inner command, **not executed or independently approved for DB writes here**.
The wrapper must establish local keyif_catalog_e2e/public before config/global setup/test imports,
Redis DB6, keyif-catalog bucket, API_PORT3101/web5274 environment, secret-safe URL validation and
closed03a prerequisite checks. Existing createTestApp listens on an ephemeral localhost test port;
it does not reuse dev3100 or start/restart a daemon. No migration/reset/seed is justified.

### Fixture writes and exact owned cleanup for review

- Existing `test/global-setup.ts` creates/updates the dedicated e2e-admin account and membership;
  adminToken uses that account, never the seed admin. Its teardown removes only that test actor's
  admin audit under its existing maintenance switch, then the test admin. This existing setup was
  read but not run. It must not inherit dev DATABASE_URL.
- New suite creates one unique vendor/user, approves only that vendor via real admin route, creates
  a run-unique category UUID/slug, two member products and one bundle through vendor routes, plus
  one gallery metadata row with example.invalid URL and no underlying object/file.
- Activation/deactivation/name/member replacement/clear only mutate those owned fixture products.
  Public detail may bump the fixture bundle's view counter. Approval audit is retained for the
  dedicated test-admin global teardown; the suite does not broadly delete immutable audit records.
- afterAll discovers exact product ids only under its unique vendor, clears those parent bundle
  joins, deletes those ids constrained to the same vendor (gallery metadata cascades), deletes its
  exact category UUID+slug, then its exact vendor-user email. It verifies product/category/user
  removal and closes the app in finally. The vendor lookup also handles partial setup after a
  successful registration when later product creation fails. No unrelated products/vendors/categories
  are selected for deletion; no storage object deletion is claimed.
- An unexpected failure inside the existing registration helper before it returns its generated
  email remains an existing helper limitation, not a promise of perfect forced-crash cleanup.

### Storage bootstrap and existing suite limitations

`StorageService.onModuleInit` calls HeadBucket, may CreateBucket, and applies PutBucketCors on actual
app initialisation even if a test never uploads. Thus the bundle test has no file operations, but
its existing app bootstrap is **not storage-side-effect-free**. The orchestrator wrapper must preserve
the complete existing catalogue dev5273 origin set while adding test origins, not replace shared
bucket CORS with test-only origins. No such initialisation/storage call was executed for03b2 here.

Existing catalog/rooms/tenancy/messaging/global-setup/helpers were inspected for integration planning.
Catalog has targeted product/vendor/category cleanup; rooms/tenancy/messaging have cases whose
teardown only closes the app and may leave e2e account/room/inquiry rows. This handoff does not claim
full seven-table preservation or fixture cleanup for those unexecuted suites, nor add broad cleanup
or invent a new runner. Exact runner selection/review, any real DB execution and resulting cleanup
inspection remain with the orchestrator under the latest dispatch instruction.

## Stop point / remaining handoff

All allowed source/static/unit/parity work is ready. No03b2 DB query/integration test, migration,
seed/reset, backfill, storage operation, worker daemon, ai-server/paid call or dev/M8 process control
was performed. No new implementation agent/model or commit/push/PR/deploy. Existing parent-owned
03b3a documents, review reports and durable handoff WIP were preserved, not edited here.

Next: orchestrator reviews the exact bundle source + isolated runner and authorises execution if
appropriate; retain actual OBJECT API/cleanup outcomes separately from the 56 controlled boundary cases,
then independent final evidence review/commit. Source approvals and84unit/static/parity success do
not certify actual persisted Surface readiness or close the still-pending integration gate.


## Parent integration attempt 1 — import failure, not API regression success

The orchestrator attempted its isolated five-suite run after the source handoff. Its original
`/tmp/cv2-03b2-api-e2e.log` reports **5 files failed /34 tests skipped** at import/config validation:
`LOG_LEVEL=silent` is not a value accepted by the existing application enum. Both the parent wrapper
and the existing `test/helpers/app.ts` set silent. Test bodies and app lifecycle initialisation did
not start; no real bundle/catalogue/room/tenancy/messaging assertion passed in that attempt.
The original failure log was retained separately as
`/tmp/cv2-03b2-api-e2e-initial-import-failure.log` before any parent rerun can replace its main log.

Read the parent artifact
`/tmp/cv2-03b2-api-e2e-evidence-2b19d7de-9904-46ce-9505-27ae44362702.json`:
actual database/schema are keyif_catalog_e2e/public, dedicatedAdminRemoved=true and
closedGatePreserved=true. This establishes the recorded dedicated-admin cleanup and closed-gate
outcome for the failed attempt, **not** full suite fixture preservation or successful API behavior.
The test app did not initialise, so its StorageService bootstrap/CORS hook was not reached in this
attempt; future successful initialisation must still preserve the catalogue dev5273 origins.

On the orchestrator's explicit narrow instruction, changed only the test helper's LOG_LEVEL assignment
from silent to error. Application env.schema and pino contract were not broadened. The orchestrator
owns the corresponding parent-wrapper correction and any DB rerun; this implementation did neither.

Fresh checks after the one-line helper change (both exit0):

- `pnpm exec eslint apps/api/test/helpers/app.ts --max-warnings 0` —
  `/tmp/cv2-03b2-helper-loglevel-lint.log`.
- `pnpm --filter @keyif/api typecheck` — `/tmp/cv2-03b2-helper-loglevel-typecheck.log`.
- `git diff --check` — passed.

No integration/DB rerun, broad unit/parity replay, new agent, application-source change, service/
storage/migration/reset/seed operation or commit was performed by this helper fix. The prior84unit
and parity evidence remains historical to that earlier source state; the helper fix is supported by
its focused lint/typecheck only, pending the orchestrator's actual isolated API rerun. All other
source/WIP, review reports, parent wrapper and03b3a documents were preserved.

## Parent actual isolated API execution and retry

Parent executed the security-reviewed /private/tmp/cv2-03b2-api-e2e.cjs wrapper. First run
21:06:10 failed during environment import:5failed suites/34skipped, not a pass. Existing helper
and parent wrapper both set unsupported LOG_LEVEL=silent. Both changed only that literal to the
existing valid error level; production env schema/logger unchanged. Post-helper lint/typecheck
passed. Both reviewers source-approved the narrow correction and inspected first-run cleanup.

The corrected wrapper SHA256 is9fb5cadb672434d6a5d4bd42b8c79b2dfa47283d216555375d981e7ae1670a1f.
Separate retry command (parent-run, no implementation-panel DB run):
`CV2_API_E2E_REVIEWED=1 node /private/tmp/cv2-03b2-api-e2e.cjs > /private/tmp/cv2-03b2-api-e2e-retry.log 2>&1`.
It returned exit0: **5files/34tests passed**,21:08:25,6.47s. Suites were catalog, catalog-bundle,
rooms, tenancy, messaging. New bundle3cases passed with exact owned cleanup assertions, existing
ordinary product CRUD/search/tenant audit, scene/check/save/cost and inquiry snapshots retained.
No actual SURFACE was persisted; controlled negative-kind coverage remains the56boundary unit cases.

The two exclusive0600 evidence files remain separate:
- Failed first: /private/tmp/cv2-03b2-api-e2e-evidence-2b19d7de-9904-46ce-9505-27ae44362702.json, childexit1.
- Successful retry: /private/tmp/cv2-03b2-api-e2e-evidence-5893c777-5c4c-40dd-ad28-64aa6e844234.json, childexit0.
Both identify keyif_catalog_e2e/public, Redis6/keyif-catalog and assert preconditions verified,
dedicatedAdminRemoved=true and closedGatePreserved=true. Parent read both and verified0600.
The first performed its dedicated admin lifecycle despite skipped tests. The retry initialized
ordinary apps and permitted their existing fixture/counter/JPEG writes; existing suite residuals
above remain, so this is not a seven-table preservation or complete fixture rollback claim.

No migration/reset/seed, admission toggle, worker/backfill or paid call. Storage bootstrap retained
existing+5273/5274CORS origins. No manual dev/M8 process control; pre-run catalogueAPI3100/categories
and web5273HTTP200, M8 listeners3000/5173/8081 retained and e2e3101/5274unused. Tests used existing
helper ephemeral localhost listeners and closed them. Existing nonblocking Vite config warning
and pg deprecated concurrent-query warning occurred; no dependency upgrade/extra scope added.

Final independent runtime/log/artifact closure is requested separately; the successful parent run
and initial source approvals do not imply a peer rerun or final verdict before it is delivered.

## Final independent acceptance

Both independent Code and API/security reviewers inspected the unchanged17-file source/test/runner
snapshot, first failure and separate successful retry, both0600 artifacts, actual bundle cleanup
assertions, static/parity evidence and recorded limits. Both delivered final **APPROVED/no blocker**.
Complete historical reports are preserved beside this file; no peer test rerun is implied. Parent
post-run checks again observed API3100/categories and web5273HTTP200, retained M8 listeners and no
e2e3101/5274listener. No source fix/extra broad suite remained necessary before local commit.
