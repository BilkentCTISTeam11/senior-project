# CV2-03c — Independent code and API-security re-review

Date: 2026-10-27. **Verdict: CHANGES REQUIRED.**
Reviewed the uncommitted working tree and new files against the spec, CR-01–CR-10, F-01–F-07 and
the validation document's Review fixes section. HEAD observed at completion:
`2b1acbd6c931adf3e1114004d2cad590f57b53e1`.

The authoring fixes are substantially correct: explicit transaction budgets, NUL rejection,
tenant-before-empty-edit ordering, transactional review audit and OBJECT-only review metrics are
present. Two migration-history harness defects remain release-blocking (R1/R2). R3 is a remaining
deployment precondition gap; R4 is optional error-handler hardening. No new HTTP authorisation,
publication or mass-assignment vulnerability was found in the reviewed paths.

Only this report was written. No code/spec fixes, commit, e2e, db-check, DB connection/write,
build/OpenAPI generation, server/pane action or network operation was performed. Concurrent
catalog-manifest, worker and tools/catalog-cv2 changes were excluded. A separate independent AppSec
agent reviewed the security/runner evidence read-only; the primary reviewer inspected code and ran
the two permitted checks below.

## Fresh checks and evidence limits

| Check | Exact result |
| --- | --- |
| `pnpm --filter @keyif/api typecheck` | PASS, exit 0. |
| `pnpm --filter @keyif/api exec vitest run --config vitest.config.ts` | PASS, exit 0: **33 files / 511 tests**, duration 1.58 s. Ordinary discovery includes src specs and Prisma unit tests, not test/*.e2e.ts or *.db-check.ts. |
| Read-only comparison of committed vs current OpenAPI JSON | **5 paths / 12 schemas added; 0 existing paths/schemas changed or removed**. schema.d.ts diff is +456/-0. No generator was run. |
| Current migration SHA-256 | `69cdda6e2fb1f2b6bc06dbacc2f080cb4990d2883c2a97b14f2e0654a19137f4`, matching the documented scratch evidence. |

Vitest emitted a non-failing warning about future Vite native config-loader compatibility and the
expected mocked TenantService cross-tenant warnings. These did not fail the suite.

The existing `/private/tmp/catalog-cv2-03c/scratch-evidence.json` was inspected as a local artifact:
the width-0/NaN attempt reports failed migration, unchanged fingerprints and retained gate/NOT NULL;
resolve/retry reports a rolled-back record plus one successful record, all 50 table fingerprints
equal across clean apply, empty new profile table and scratch database dropped. This closes the
specific missing preservation/positive-finite-abort evidence without claiming an independent DB run.
It does not certify every possible schema-drift precondition or the actual live database.
Implementer-reported 54 db-check / 117 surface HTTP / 373 full e2e passes were **not re-executed**.

## Numbered findings

### R1 — Medium, required: unfinished migration history is ignored until after fixture writes

**Where:** `apps/api/test/run-surface-admission.cjs:70`;
`apps/api/test/surface-admission.db-check.ts:159`, `:215`.

Runner preflight loads only finished, non-rolled-back records and builds a checksum Map. It never
asks whether an unfinished, unresolved record exists. A failed/in-progress record whose name is
outside current directories, or one coexisting with an older successful record of the same name,
therefore does not prevent spawning Vitest. The suite inserts its category in beforeAll at line159
before its first test checks unresolved history at line215. An assertion failure there also does
not stop Vitest from running subsequent fixture-writing tests. This violates the runner's stated
refusal of failed migrations **before writes**. A failed migration with no successful counterpart
for a required directory is already caught; the defect concerns the omitted history cases.

**Fix:** in runner preflight, before spawn, reject every history row with
`finished_at IS NULL AND rolled_back_at IS NULL`, regardless of name or successful counterparts.
Repeat the complete read-only history gate in db-check beforeAll before the first fixture INSERT,
not as an ordinary test. Keep resolved rollback records permissible. Add DB-free runner/history
tests proving these failures prevent child spawn and fixture setup; do not need a DB to exercise
the history decision logic.

### R2 — Medium, required: the documented resolve/retry history fails repeat verification

**Where:** `apps/api/test/surface-admission.db-check.ts:219` and `:220`;
`docs/tasks/catalog/CV2-03c-validation.md:138`, `:164`.

The db-check filters **all** rows by migration name and requires exactly one. A valid
`migrate resolve --rolled-back` followed by successful retry leaves two rows: the resolved failure
and the successful application. The supplied scratch artifact actually contains this shape, and
the new runbook explicitly prescribes it. Thus the accepted recovery path fails repeat verification
after fixture setup even though runner preflight accepts its successful checksum. This is a false
failure in the release-blocking evidence path, not evidence of corrupt application data.

**Fix:** require exactly one **successful, non-rolled-back** record per repository migration and
compare that record's checksum/expected completion metadata. Ignore resolved rollback records when
counting successful applications, while independently rejecting unresolved records as R1 requires.
Use the same rule in runner and suite. Add a cheap successful-retry-history fixture plus cases for
zero successful records, checksum mismatch and duplicate active successful records. Move gate
verification before fixture writes.

### R3 — Medium, before live: immutability preflight checks presence but not enabled enforcement

**Where:** `apps/api/prisma/migrations/20261027213000_surface_draft_admission/migration.sql:35`;
`docs/tasks/catalog/CV2-03c-validation.md:149`;
post-state-only check `apps/api/test/surface-admission.db-check.ts:259`.

The migration accepts a trigger with the expected name even when disabled or replica-only
(`tgenabled='D'/'R'`). Both internal preflights then pass, and the final gate removal can leave kind
conversion unenforced. This matters because child association checks rely on immutable parent kind;
converting a parent need not update existing child FKs. The scratch violation test covers dimensions,
not this drift case. The live runbook currently has no enabled-trigger check, while the db-check
checks enabled state only after admission. This is an operational schema-drift condition, not an
authenticated HTTP exploit or a claim that any current database has a disabled trigger.

**Fix:** add a mandatory read-only deployment precondition that verifies the Product trigger runs
for origin writes (`tgenabled IN ('O','A')`) and is bound to the expected immutability function and
BEFORE UPDATE-of-kind shape. Stop before deploy if absent/disabled/wrong; require separately reviewed
repair. Add a reviewed scratch/precondition regression for disabled/replica-only enforcement when DB
verification is next authorised. **Do not rewrite this already-applied migration/checksum**; use an
external pre-deploy gate and, if repair is needed, an explicitly reviewed forward change.

### R4 — Low, optional: the cycle-safe lock matcher can itself throw while serialising metadata

**Where:** `apps/api/src/catalog/surface-products.service.ts:124`.

isLockTimeout has a visited set and depth limit, but JSON.stringify(e.meta) runs before recursive
inspection. A cyclic metadata object or one containing BigInt throws a new TypeError, replacing the
original error; it can also prevent reaching an actual 55P03/40P01 nested cause. The five ordinary
driver/message shapes are covered and pass; this is not a reproduced production Prisma failure.

**Fix:** inspect bounded known code/message/originalCode/cause/meta fields without serialising an
arbitrary graph, or guard serialisation and continue walking. Add cyclic-meta/BigInt negative cases
and a wrapped originalCode case, preserving unrelated error identity. Prefer exact SQLSTATE fields
and specific lock/deadlock phrases over matching a code anywhere in arbitrary metadata text.

## Closure of each code-review item

| Item | Disposition and verified evidence |
| --- | --- |
| CR-01 | **Fixed for the reported defect.** Service `:28–31` sets DB lock wait 3 s, transaction timeout15 s/maxWait5 s; update/remove/review pass those options at `:246/:260/:317`. Real-pipe/recording unit tests `surface-products.spec.ts:207–237` pass: five lock shapes across all three methods, no writes/audit, unrelated P2028 preserved. DB scenario `surface-admission.db-check.ts:671` was source-read only. R4 is separate optional resilience work. |
| CR-02 | **Evidence gap closed with limits.** Scratch artifact and validation `:126–143` support failed-apply rollback and 50-table clean-apply preservation for the exact SQL checksum. No fresh DB execution or dev/live before/after evidence claimed; live preflight remains required. |
| CR-03 | **Partially fixed; R1/R2 remain.** New in-tree runner exists, package script points to it, config references it; private 0700 output and 0600 log/evidence are present. Suite `:151–153` tolerates unrelated preexisting drafts and retains run-id cleanup. History gate is not yet approvable. |
| CR-04 | **Fixed.** Service `:241–243` updates updatedAt only when targets change without a scalar edit. Unit `:197–204` checks changed/no-op cases; source-read HTTP test `surface-authoring.e2e.ts:275` checks timestamp progress. Admin acknowledgement deliberately remains a non-edit. |
| CR-05 | **Fixed.** `admin-insights.controller.ts:162` includes OBJECT in the duration metric; source-read matrix `surface-matrix.e2e.ts:482` compares responseTimes before/after acknowledgement. |
| CR-06 | **Fixed.** `object-boundaries.spec.ts:36–39` tests placement narrowing; `products.service.ts:402` uses hasRequiredPlacement for detail. Existing editor/root guards retain OBJECT identity; `admin-costs.controller.ts:156` explains generated/non-generated narrowing. No fabricated nullable-to-numeric fallback. |
| CR-07 | **Fixed in substance.** Dead isPositiveRevision removed; imports consolidated (`surface-products.spec.ts:1`). vendorView at service `:412–413` now throws on invalid targets instead of falling back to an unchecked array. Its remaining union cast does not bypass the null check. |
| CR-08 | **Fixed with acceptable optional skips.** Review test `:270–275` supplies reviewed snapshot and asserts pending=false; tests use exported timeout constant; busy/error-budget cases added. Independent SKU-race/case-only-SKU unit scenarios remain deferred: helpers/index handling preserve legacy semantics, so these missing optional cases do not block this re-review. The exported timeout label and production SET LOCAL still duplicate the value, but the passing ordering assertion detects drift. |
| CR-09 | **Fixed.** vendorUpdate `:214–219` calls ownedSurface before empty-edit/target service checks. Unit `:191–194` passes with real TenantService and asserts foreign audit; HTTP test `:289–293` source-read. Nest DTO/header/UUID validation still runs before service entry: invalid boundary payloads can return id-independent400 without ownership lookup, as before. No resource-existence oracle introduced. |
| CR-10 | **Fixed/acceptable skips.** Response DTO price description now says >0; POST reviewed remains documented200; service `:311` passes blank note as undefined. The parser's shared constant import remains a minor coupling, not a runtime cycle/security defect. Success-only error schemas remain F-07's accepted optional follow-up. |

## Closure of each API-security item

| Item | Disposition and verified evidence |
| --- | --- |
| F-01 | **Specific evidence gap closed; live gate retained.** Scratch artifact inspected, exact SQL hash verified. Failed width0/NaN apply and clean preservation are supported. R3 identifies an additional precondition not exercised by that artifact. |
| F-02 | **Fixed in source.** `surface-admission.db-check.ts:578–602` holds a third connection and observes queued lock waits before release; `:606–668` explicitly runs both review/edit and delete/edit orders and asserts both counters, CAS state and exact review audit counts. No DB test was rerun here. |
| F-03 | **Runbook substantially supplied.** Validation `:145–166` covers owner go, backup, quiescing writers, lock queue impact, failed-history resolve/retry and forward-only rollback. R2 must make the verification suite compatible with that recovery; R3 adds the missing enforcement precondition. Timing in the old evidence is not a live-duration guarantee. |
| F-04 | **Fixed for the reported timeout race.** See CR-01. SQLSTATE55P03/40P01, nested cause/meta and originalCode are recognised; message-only fallback remains. P2028 without a lock cause is deliberately not relabelled as busy. Acquisition/pool timeout or overall transaction expiry can still propagate as unrelated errors; no blanket success/retry claim is made. |
| F-05 | **Fixed.** NoNulChar at `dto/surface-product.dto.ts:55–65` covers create/update name/description/brand/SKU and review note, after raw-type-preserving transforms. UUID/enum fields independently refuse NUL values. Fresh unit `surface-products.spec.ts:29–35` passes under the actual global pipe configuration. HTTP create/edit/review coverage was inspected, not executed. |
| F-06 | **Acceptable explicit deferral.** Per-vendor draft cap remains optional, consistent with legacy create/global throttling and this publication-closed slice. It is not represented as implemented or as an active-listing quota. Revisit with03d/import product policy. |
| F-07 | **Acceptable info-level deferral.** New controllers still describe success responses only, matching legacy convention. Stable400/403/404/409 error schemas remain follow-up work; OpenAPI comparison confirms no legacy schema/path regression. |

The supplied security report also contains F-08/F-09 beyond the requested F-01–F-07 range:
F-08's main runner reproducibility/private-output concerns are addressed by the in-tree runner,
but R1/R2 prevent runner approval; db-check remains a manual gate excluded from ordinary unit runs.
F-09's documented price>0, strict category ancestry, stale-before-already-reviewed, metadata-only200
response and direct-SQL product-first-lock obligations remain acceptable within the original scope.

## Focused security conclusions

- ownedSurface (`surface-products.service.ts:328–331`) keeps unscoped lookup → TenantService
  ownership/audit → kind check. Writes recheck vendor/kind/deleted state and revision under lock.
- adminReview (`:291–317`) checks CAS before decision writes and records exactly the metadata review
  action with vendor/revision/scope in the same transaction. Blank-note normalisation is correct;
  stale, repeated and busy paths do not produce a decision audit. Tenant-access audit is separate
  and intentionally survives a rejected foreign access.
- The three explicit write budgets address the original 5 s race; they are not a guarantee against
  arbitrary connection-pool starvation or every possible transaction-expiry condition. No storage,
  queue, mail or network work was added under their Product locks.
- NUL validation covers all unconstrained persisted text inputs; projection still excludes admin
  actor fields from vendor DTOs. Publication/geometry/association constraints remain closed as read.
- `.cjs` ESLint override only supplies CommonJS/Node globals and permits require imports; it does
  not execute the runner. Ordinary API unit configuration still excludes every DB-gated suite.

**Re-review exit condition:** fix R1/R2 with DB-free history decision tests and rerun the two cheap
checks; complete R3's mandatory deployment precondition before live. R4 is optional hardening.
Any subsequent DB proof needs its own authorised reviewed execution; no such run is implied here.

## Verification

Date: 2026-10-27. **Final verdict: APPROVE.** This verification supersedes the earlier
CHANGES REQUIRED disposition for R1–R4. Working-tree source checked against HEAD
`e2b6c5cd587cdeb20902134d2a1b66912211bf7e`; no additional blocking finding in these fixes.

| Finding | Verified closure |
| --- | --- |
| R1 | **Closed.** `test/migration-history.cjs:18` examines all history rows and rejects unfinished/unresolved records regardless of name or successful counterparts. Runner `test/run-surface-admission.cjs:73–76` calls this rule and throws before spawn at line91. `test/surface-admission.db-check.ts:154–155` repeats it in beforeAll before the first fixture INSERT at line164. `HISTORY_SQL` includes completion/rollback fields; the `.d.cts` declaration matches the shared CommonJS exports. Fresh DB-free tests cover both previously missed failure shapes. |
| R2 | **Closed.** The shared helper counts only finished, non-rolled-back successful records, accepts resolved failure plus successful retry, and rejects missing/duplicate successful applications or checksum mismatches. `surface-admission.db-check.ts:219–226` uses the same rule and selects successful replacement/foundation history records explicitly. Seven tests in `src/catalog/migration-history.spec.ts` pass, including recovery, unrelated completed migration, failure and checksum cases. Source control flow establishes the pre-write gate; no runner or DB-check was executed here. |
| R3 | **Closed as the required external deployment gate.** `prisma/preconditions/20261027213000_surface_draft_admission.precheck.sql:10` is a single read-only SELECT checking origin/always enabled enforcement, exact ROW+BEFORE+UPDATE trigger shape, kind-only column binding, no WHEN clause, expected public function and trigger return type. `CV2-03c-validation.md` live step0 requires zero problem rows and STOP otherwise, before deployment; its Re-review fixes section records scratch cases. The applied migration remains untouched. This verifies the gate's source/documented requirement, not execution against any DB; its live run remains a deployment obligation. |
| R4 | **Closed.** `surface-products.service.ts:116–140` no longer serialises metadata. It inspects bounded known fields, exact retryable SQLSTATEs and specific phrases, with a depth limit/visited set and capped strings. `surface-products.spec.ts:235–263` adds wrapped originalCode/Prisma-message coverage, cyclic metadata, BigInt, cyclic cause, exact original-error preservation and refusal to classify incidental free-text codes as busy. Those unit cases pass. |

Fresh permitted checks:

| Command | Result |
| --- | --- |
| `pnpm --filter @keyif/api typecheck` | **PASS**, exit0. |
| `pnpm --filter @keyif/api exec vitest run --config vitest.config.ts` | **PASS**, exit0: **34 files / 522 tests**, duration1.64 s. |

Only this Verification section was appended. No code edits, DB connections/writes, precheck execution,
db-check/e2e, build, running-service/pane operation or commit was performed. Implementer-reported
DB/precheck evidence in the validation document is not a fresh independent runtime result here.
