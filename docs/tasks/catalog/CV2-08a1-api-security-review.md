# CV2-08a1 — Independent API and execution-safety review

Reviewer: Codex Application Security Engineer sub-agent. Initial review: 2026-10-25;
frozen-reference follow-up: 2026-10-26.
Scope: CV2-08a1 metadata/API/admin slice; independent of the implementer and orchestrator.
Status: **Phase 1 SQL/DB harness APPROVE; phase 2 API/security source and test design APPROVE;
final browser runner/fixture execution-safety APPROVE**. The orchestrator still requires separate
final code/web acceptance before execution; no browser result is claimed here. Phase 1 execution approval covers the
reviewed rollback probe on keyif_catalog_e2e and the reviewed additive migration on
keyif_catalog/keyif_catalog_e2e through the pinned DB harness below. Source approval is not a claimed
browser pass or final delivery approval.

## Reviewed boundaries

Read AGENTS.md, CV2-08a1-support-capability.md and architect A1–A7. Initial source review covers the
schema/role/seed delta, pure genCategorySupport.ts, db-check.cjs, browser-stack.cjs, the referenced
07b-env.cjs isolation helper and Prisma configuration. No database, network, service, migration,
browser or paid endpoint was executed by this reviewer. No application source was changed.

The existing environment helper permits only loopback catalogue database names, PostgreSQL5432,
Redis6379/DB6 and local MinIO9000/keyif-catalog; rejects connection-query overrides; constructs an
allowlisted child environment without PG*/NODE_OPTIONS; and forces isolated API3101/web5274,
noop mail and Blender off. Evidence/log files are private temporary files. The new browser runner
starts only its owned API/Vite/Playwright groups, checks catalogue migration checksums/queue state,
and terminates only those groups. It does not reset, seed, upload or start a worker.

## Initial findings and closure

1. **DB harness pending-set assertion:** counts of 27 applied rows and 28 folders alone do not
   establish that exactly the reviewed migration is pending if history contains duplicate names.
   Require exact unique historical-name equality with the migration folder set minus the new name;
   reject unfinished/rolled-back/duplicate entries rather than allowing migrate deploy to discover
   extra work. **Closed:** revised source checks all 27 history rows are active, unique names, exact
   equality to the old folder set, and matching checksums. Postflight also requires the exact full
   set of 28 completed names and the new checksum.
2. **Rollback evidence completeness:** assert a non-default existing host fixture is preserved and
   verify missing-host inserted default/allowed anchors and NONE fixture from the frozen snapshot.
   Initial probe asserted only its custom host anchors/default. **Closed:** revised probe uses and
   asserts SCONCE, custom WALL default/allowed values, plus inserted default/allowed anchors and
   NONE fixtures for each remaining host. It verifies excluded false defaults, exact true set,
   missing/non-leaf skips and repeated targeted DML before ROLLBACK.
3. **Migration-child lifecycle:** interruption must not leave pnpm/Prisma descendants running after
   the harness exits without an execution record. Add owned-child lifecycle/signal handling and
   record incomplete migration/postflight honestly; never report interrupted application as passed.
   **Closed:** revised source creates an owned detached process group, checks interruption before
   launch, uses bounded TERM/KILL cleanup independent of the leader's exit and records the group's
   absence; interruption prevents a passed result. The process group is never inferred from a
   shared service or arbitrary PID.

## Preliminary source observations

- Schema adds one NOT NULL/default-false Boolean. The role schema uses optional strict Boolean,
  preserving legacy missing-field inputs without widening accepted types.
- A pure Node comparison against HEAD verified all 97 live role rows explicitly hold a Boolean,
  exactly the 19 approved host slugs are true, and removing only the new field produces the exact
  prior parsed role table. No anchor, origin or category-role semantics changed in that snapshot.
- Seed remains create-only (`createMany`, skipDuplicates) and resolves missing fields to false.
- Reviewed actual generated migration adds only the default-false Boolean and targets the exact
  19 approved host leaves. Existing host conflict assignments change capability/timestamp only;
  missing host rules get the frozen anchors/default and NONE fixture; missing/non-leaf categories
  are skipped. It does not write product rows, assets, licences, accounts or historical migrations.
- The generator quotes string literals and accepts true object-role rows only. Its schema requires
  default-in-allowed consistency. Historical v1 snapshot, SQL and generator have no git diff.

## Phase 1 reviewed execution snapshot

| Artifact | SHA-256 |
| --- | --- |
| `20261025190000_catalog_support_capability/migration.sql` | `5c0208b0b69e373da833281a0ae901d8c1017c6fcdfa8a3600aa02be2b2b4b67` |
| `/private/tmp/catalog-cv2-08a1/db-check.cjs` | `c3fb10d211b1c10c36ecbab344e7265531a4ef0f2663872c4935b337aa206431` |
| `/private/tmp/catalog-cv2-08a1/browser-stack.cjs` (structure only; fixture execution still pending) | `0aa39e9ef937d71699f493e9c55195a2bad1c3fa657d308e69a0d8ef4d629e03` |
| Referenced `07b-env.cjs` | `f68dea1f41ec9f42a58e751def8a29dcaa10a11472f0f715fe522737fb998d78` |
| Referenced read-only `07b-preflight.cjs` | `f577ee3959080f1e7ef7b19d285c7adcb3a5698c1a6900e67b98f2c4ee5fc801` |

Reviewer ran `node --check` on both new temporary runners: passed. No runner was executed. The SQL
hash gate must match the reviewed SQL; only one reviewed migration can be pending. The probe's
unqualified SQL resolves to owned temporary shadow tables within a rolled-back transaction. The
deploy mode validates database identity, saves private before evidence, invokes only migrate deploy
with sanitized catalogue environment, then verifies new history, exact true host set, preserved
existing anchors/defaults/fixtures and unchanged non-host timestamps. No seed/reset/storage command
is included.

Frozen-reference follow-up **closed**: the probe now reads `category-support-v1.json.roles`
directly for expected inserted anchors. The reviewer verified that reverting exactly that one line
reconstructs the earlier approved harness SHA-256
`d47284453979ad45ff8d4cdd42ef5aac3cb58f74871bfbbe6c55a1e5142cb937`; no other harness logic changed.
The revised harness passes `node --check`. Phase 1 approval is maintained at the new hash above;
no database/network execution was performed for this follow-up.

Enum-array follow-up **closed before retry**: the orchestrator's first rollback probe failed because
node-pg returned the custom enum array as the string `{WALL}`, so a JavaScript-array assertion failed.
The failure remains recorded in
`/private/tmp/catalog-cv2-08a1/db-167e79d9-2f10-44e7-846f-b7a70c023efd/evidence.json`;
it is not a passing migration test. The orchestrator reports the probe's finally ROLLBACK ran and
that no public migration/deploy occurred. The reviewer inspected that failed evidence and verified
the revised harness changes only its three read SELECTs: `allowed_anchors::text[] AS allowed_anchors`
normalizes the returned values. Reverting those three SELECT edits reconstructs the earlier
approved `11201667681bf801c1d851050f4a553d633c44391b7990badec7e8b182ec4a6f` exactly. No SQL write,
target restriction, lifecycle, rollback or assertion semantics changed. `node --check` passes;
source execution-safety approval is maintained at the new hash in the table for the retry.

Phase 2/final approval remains pending API strict raw-Boolean validation/omission preservation/
transactional audit and all response propagation, plus the actual browser fixture/setup/cleanup.
Runtime results must be recorded separately from this source review.

## Orchestrator phase 1 runtime evidence inspected (2026-10-26)

The reviewer read the orchestrator's private evidence JSON, without opening a database connection:

- Rollback retry `db-49618caf-e9a1-4ee4-a06d-5e6c756c36ac`: passed, 17 eligible fixture hosts, missing
  and non-leaf hosts skipped, admin anchors preserved, excluded defaults false, targeted DML repeat
  stable, rollback recorded.
- E2E apply `db-9b5847b1-7e55-492b-b84c-cda704efcba3`: passed, 28 migration history rows, 19 true host
  leaves, all 93 previous rule anchors/defaults/fixtures preserved, deployment child code0/no signal
  and its owned process group absent.
- Dev apply `db-f3ad4508-ceb7-4884-aabf-3c5e88f9a712`: the same passing invariants on keyif_catalog;
  child code0/no signal and owned group absent.

All three evidence files identify the reviewed SQL hash `5c0208b0…`; the first failed probe remains
separately documented above. These are inspected orchestrator execution records, not tests or DB
operations performed by this reviewer. No live database/storage or shared service action is implied.

## Phase 2 initial source inspection (not final approval)

The initial controller delta restores carriesItems from raw `obj[key]`, skips validation only for
undefined and requires a Boolean. Its conditional upsert excludes an omitted field, preserves
literal false and audits the returned stored capability in the same transaction. Existing
ADMIN/catalog-area authorization remains in place. The shared product helper resolves false for
non-OBJECT/bundle/missing-rule products; shared selection and card/detail/batch/member paths load
the capability, and server/web ProductDims map the resolved flag. No new validation behavior was
introduced in this inspected delta. Actual production-pipe regression tests, regenerated contract
and browser fixture are still pending inspection; no phase 2/browser execution approval yet.

## Phase 2 API/security review — APPROVE (2026-10-26)

Reviewed the completed API/helper/DTO delta and its regression tests. No API/security must-fix found.
This verdict is independent of the web review's W1/W2 fixes and does not clear browser execution.

- `admin-placement-support.spec.ts` uses the actual RuleDto and a production-equivalent ValidationPipe
  with transform, whitelist, forbidNonWhitelisted and enableImplicitConversion. It accepts literal
  true/false and omission, rejects explicit null, Boolean-looking strings, numeric values, arrays
  and objects. These assertions would catch the accidental `"false" → true` coercion.
- Controller omission/false semantics are correct in both upsert branches. Tests inspect both
  create and update arguments, preserved anchor/default/fixture values, returned capability and
  resolved audit metadata passed the same transaction object. The application source keeps the
  upsert and audit inside one transaction; an audit failure propagates rather than reporting success.
- The route remains ADMIN/catalog-area protected. The existing global JWT/RolesGuard rechecks active
  admin membership and console-area/read-only permission on each request. No authorization or new
  vendor write path changed in this slice.
- The shared placement selection loads carriesItems once per catalogue shape; productPlacement
  returns true only for non-bundle OBJECT products with a literal true category flag. Tests retain
  old effective-anchor/mountability behavior while covering false/absent flags, missing rule,
  bundles and non-OBJECT kinds. Runtime mapping exposes the resolved Boolean in cards, detail,
  batch roots and members without leaking the raw category rule. Service tests exercise those
  actual mapping functions and server ProductDims, including a bundle-false case.
- Reviewed OpenAPI/client diffs contain only the intended additive property: required Boolean on
  ProductCardResponse/ProductDetailResponse/ProductBatchResponse and optional non-null Boolean on
  RuleDto. A pure static JSON assertion performed by this reviewer verified those four schema
  conditions. No export, service or database was started by the reviewer.
- Inspected implementer logs `phase2-api-tests.log` (3 files/40 tests passed),
  `phase2-engine-tests.log` (18 files/275 tests passed), the API typecheck log and preview OpenAPI
  export output (0 type issues). These are implementer execution records; no independent runtime
  rerun or final regeneration parity check is claimed here.

Selected reviewed source hashes:

| Artifact | SHA-256 |
| --- | --- |
| `admin-placement.controller.ts` | `5cf7268f5c65bdbfe8c964646dd27069f6a3766869baec89d872e01f6c3e3950` |
| `admin-placement-support.spec.ts` | `53a212f03949c9c7b75137754aa45fd6e44a692fe5b116373f9971b194575982` |
| `packages/scene-engine/src/anchors.ts` | `d44a7e64af3c26e7de086ebcf6964bdfaa377f8e97ad0d3fe1ec1c84a1087d65` |
| `packages/api-client/openapi.json` | `8a30c33ddf438e87af32cc4256297a847cd4b712d02ac75c57e581b6f77b15eb` |
| `packages/api-client/src/schema.d.ts` | `a2624555c1e3ae1f04b69266bc2030884074c4d6a9399873a1d4724e6569133b` |

Browser execution remains HOLD: the inspected draft fixture still used `/admin/placement` rather
than the actual `/admin/products/placement` route (web review W2), and the web review's stale true
draft after rule deletion (W1) must be fixed and re-reviewed. The fixture's own random e2e-support
category scope and finally cleanup look bounded, but the final corrected file and runner must be
checked together before execution. No browser/visual acceptance is implied by API source approval.

## Corrected browser fixture and runner — execution-safety APPROVE (2026-10-26)

Final inspected artifacts:

| Artifact | SHA-256 |
| --- | --- |
| `apps/web/e2e/admin-support.spec.ts` | `1185622588ffce61cc313b21d5fb7936b6a1bb15cab07f3d7a2c6afd161f5070` |
| `/private/tmp/catalog-cv2-08a1/browser-stack.cjs` | `0aa39e9ef937d71699f493e9c55195a2bad1c3fa657d308e69a0d8ef4d629e03` |

The fixture now uses the actual `/admin/products/placement` route and bounded viewport screenshots.
It logs in to the configured isolated API, generates a random `e2e-support-*` slug, creates its own
empty leaf, asserts the returned slug, and writes only that returned category's rule. Initial
omission verifies default false; UI saves explicitly verify request/response true and false with
the existing WALL/SCONCE/allowed-anchor fields, then reload checks. It does not select or mutate an
existing catalogue category. Its cleanup uses API DELETE only for its own rule/category, checks
204 when a rule was created (404 allowed only when initial rule creation failed), and attempts
empty-category removal in a nested finally. The existing delete endpoint hard-deletes an empty
category; category audit/session records are expected residuals, not a whole-database rollback.
The fixture does not invoke the changed UI delete hook under separate code/web review.

The runner's hash and both strict environment/preflight helper hashes remain unchanged from the
reviewed snapshot. It forces keyif_catalog_e2e/Redis6/API3101/web5274, checks applied migration
checksums, required seeded admin, closed OBJECT gate, no runnable asset jobs/blocked consumers and
free test ports before launch. Only its owned API/Vite/Playwright groups are started; no worker,
seed, reset, storage mutation or shared service restart is present. A post-run read-only fixture
comparison detects surviving owned-prefix categories/rules; cleanup absence must not be inferred
merely from a passing UI assertion. Its bounded owned-group shutdown is idempotent and the final
evidence includes test exit, pass/failure and group absence.

Raw Playwright traces may contain the test access token/network responses. They remain under the
private temporary run directory (0700 with private logs/evidence and inherited restrictive umask)
and must not be committed or copied into public artifacts. Report only scrubbed results and chosen
screenshots. This is execution-safety/source approval, not a visual, browser or assistive-technology
pass; the reviewer did not start a service, browser, database connection or fixture.

The API source/OpenAPI hashes remain unchanged since approval. Root's one-line legacy seed test
expectation update merely adds the newly returned `carriesItems: false`; no application behavior or
API approval boundary changes. Separate final code/web approval and actual runtime evidence remain
the orchestrator's delivery prerequisites.

Additional orchestrator logs inspected: `root-api-final.log` records the first broad API run's
legacy seed expectation failure (274 passed/1 failed); `root-api-final-repeat.log` records the
corrected broad run at 25 files/275 passed. `phase2-openapi-parity.log` records generation of
`phase2-expected-schema.d.ts`; the reviewer compared that temporary generated schema to
`packages/api-client/src/schema.d.ts` and found them byte-identical. No additional preview export
is claimed from that log. These are separately attributed execution records; the first
failure is retained and is not described as an uninterrupted pass.

## Catalogue development API restoration runner — APPROVE (2026-10-26)

The orchestrator reported that the final dev health check found API3100 unavailable and the former
API child/watch processes absent; why they exited is unknown. It separately reported test-owned
groups absent, unchanged M8 listeners and working web5273. This review does not attribute the old
watch exit to a cause or claim that restoration already passed.

Source execution-safety approval covers
`/private/tmp/catalog-cv2-08a1/restore-dev-api.cjs`, SHA-256
`8976bd061479307d50f600e913fc510fe9e8c68fcc203669ff372005e7a6f1e5`.
The reviewer read the complete script and ran syntax checking only. It requires an explicit review
gate, refuses an occupied3100 listener, then checks keyif_catalog/public and the capability column
in a READ ONLY transaction before spawning anything. It derives loopback connection values from
the already reviewed isolation helper, forces development DB keyif_catalog/Redis3/API3100 and the
local keyif-catalog bucket, preserves configured private app settings and removes PG*/NODE_OPTIONS.
The only child command is `pnpm --filter @keyif/api dev`; it neither migrates/seeds nor starts a
worker or stops/restarts shared PostgreSQL/Redis/MinIO/M8 services. The child remains attached to
the owned shell's foreground session; its output goes to a new private0600 temporary log.

The restoration log was absent at review time, so the explicit creation mode applies. If later
reusing an existing log, preserve0600 because append mode does not tighten existing permissions.
The orchestrator must verify the exact catalogue shell/path/idle prompt immediately before dispatch
and verify API health after start. No restoration, database/network connection or service action
was performed by this reviewer, and no additional owner permission is inferred.
