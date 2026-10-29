# CV2-03b3b independent API/security source review

Date: 2026-10-24. Reviewer: successor Codex Application Security Engineer.
Worktree: `/Users/ulasctmac/projects/keyif-catalog-v2`, branch `feature/catalog-v2`, diff/base HEAD `815b2cb`.

**Initial source verdict: APPROVED; no concrete blocker found. Focused tests, scoped static evidence, exact integration-runner gate and runtime evidence remain pending.** This is source approval only, not an executed test result or persisted Surface-readiness approval.

I read current AGENTS.md, the exact03b3b spec and architect review, the full three changed admin source files/diff and relevant unchanged identity/geometry, claimLost and transaction-audit helpers. The inspected diff is three files,13 insertions/12 deletions. New focused tests were not on disk at this snapshot. No DB/test/SSH/R2/server/storage action, source/spec/repository mutation, subagent or model change was performed; only this report was written. Main assets/05/import WIP was neither read nor modified, and completed03b3a was not re-audited.

## Actual atomic claims, non-disclosure and decision side effects

All four actual raw product mutations now carry kind='OBJECT' inside the UPDATE predicate: bulkReviewed, the shared claimReview for reviewed/requestChanges, takeDown and restore. Their parameters remain Prisma tagged SQL, with no new interpolation/injection path. This is an atomic persistence boundary, not a GET/pre-read-only guard.

The raw statements preserve existing id/deleted/takedown and moderated_version/content_version conditions. In particular, bulkReviewed/claimReview acquire no ACTIVE or vendor-approval condition from the public moderation queue. A legitimate DRAFT/INACTIVE or unapproved-vendor OBJECT remains eligible for its existing metadata decision when its raw claim predicate permits it. No rich-detail geometry constraint was added to decisions or fallback metadata counts.

Each single-target zero-claim fallback now counts only undeleted OBJECT identity, without adding taken-down/version/status/approval predicates. claimLost therefore preserves the same generic NOT_FOUND for unknown/deleted/unsupported targets, and the existing409 PRODUCT_NOT_IN_QUEUE, PRODUCT_ALREADY_TAKEN_DOWN or PRODUCT_NOT_TAKEN_DOWN for an existing ordinary OBJECT in a conflicting state. It does not leak unsupported existence through a409 response or a special kind error.

Zero claims throw before fetching decision labels/vendor notification identity, audit recording or mail. Successful decisions and audit entries remain in the same interactive transaction, with the transaction client passed to AuditService.record; failed audit/claim cannot leave a committed orphan decision. requestChanges/takeDown/restore resolve vendor email/send notification only after a committed decision. These ordering/transaction behaviors are unchanged and must still be observed in controlled/runtime tests, not inferred as executed evidence here.

Bulk keeps existing partial semantics: its RETURNING rows are exactly the successfully claimed ordinary OBJECT siblings, only those receive audit rows, and skipped is derived from original requested ids in existing order/duplicate behavior. Unsupported/missing/deleted/taken-down/already-current rows cannot be claimed; their existence/type is not separately classified. No all-request rejection or new queue eligibility is introduced.

## Rich detail boundary and intentional metadata exceptions

Detail SQL adds OBJECT to the existing undeleted id read, then explicitly checks both isObjectProduct and hasRequiredGeometry before moderation.checks, metadata counters, numeric scalar conversion or any signed model preview. Missing/unsupported identity or malformed required width/depth/height/anchor returns existing NOT_FOUND before those downstream effects. Missing kind does not default to OBJECT. Structural narrowing adds no positivity, finite, current status, vendor approval, photo or GLB requirement; normal DRAFT/INACTIVE/unavailable OBJECT detail stays available, including existing risk checks and signed-preview behavior for an eligible current asset.

The helper's numeric/anchor requirements are only those already established for rich old-form output. Valid-object detail preserves named output/counter/model shape and existing scalar conversion/removal behavior. It introduces no Surface payload, fabricated dimensions or model lifecycle change.

vendorSummary active-product count intentionally remains all-commercial under its existing ACTIVE/deleted/takedown policy. Prior takedown audit count and rejected-asset/vendor aggregates also retain metadata scope. They do not project geometry and need no mechanical OBJECT filter. Canonical category reference/delete guards, commercial usage/entitlement/activity counters and unrelated asset/model paths are unchanged/outside scope.

## All moderation views and placement zero-row semantics

The checked product CTE in AdminProductModerationService.base now has p.kind='OBJECT' next to undeleted filtering. All views—queue, any and taken_down—therefore share the identity restriction before rows feed the six checks/scoring/count/pagination. list, counts, next-through-list and one-product checks consume that same base. Existing status/vendor-approval conditions remain specific to queue, risk thresholds/checks/order/search remain intact, and review-age kind=new/update / output NEW/UPDATE stay distinct from ProductKind. No public query discriminator is renamed or added.

Placement overview adds kind to only product anchor/fixture groupBy metrics. The mismatch query puts p.kind='OBJECT' in LEFT JOIN ON together with category id/deleted policy. Every category-rule row remains, including a rule with no eligible OBJECT products: count(p.id) and mismatched stay0 rather than converting the outer join into a filter. Proxy mesh filters/counts, placement dictionaries, category tree/isLeaf, rule/type write routes and metadata settings are unchanged. Counts do not acquire geometry validation or ACTIVE/vendor policy.

Admin role/AdminAreas/class ordering, DTOs and route behavior are unchanged. No new dependency, paid endpoint, worker algorithm, schema/admission or external action appears.

## Remaining evidence and execution gate

Meaningful focused tests must use the real detail/decision/moderation/placement handlers and predicate-aware controlled raw-query adapters. They should observe unsupported/missing-kind generic404, zero audit/vendor-email/mail/decision writes, rich malformed detail before checks/presign, preserved metadata counters and normal OBJECT decisions/409 states. Bulk must show mixed valid sibling reviews and exact skips, including ordinary non-ACTIVE claim eligibility. Query-string snapshots alone cannot prove actual mutation isolation.

Moderation all-view behavior and placement empty/mixed-rule results need observable adapters plus scoped real OBJECT PostgreSQL cases for actual raw claims/version race and LEFT JOIN/count behavior. Unsupported controlled rows remain defensive source/unit fixtures while admission is closed; no real Surface persistence should be constructed by disabling its constraint.

Before any integration write, the parent must read the exact proposed runner, selected suite source, setup/teardown and target bindings. The approved spec identifies that existing admin-moderation.e2e.ts unconditionally resets SCONCE even under product-only selection; selecting its product tests alone is insufficient. Either a wrapper must snapshot exact original SCONCE state and restore/verify it in outer finally, or use a dedicated unique-fixture product/overview test avoiding shared placement/settings writes. This report has not yet reviewed or approved any such runner/suite implementation. Preserve local keyif_catalog_e2e/public, Redis6/catalogue bucket, valid LOG_LEVEL=error, existing+5273/5274 CORS and dedicated-admin absent-account/teardown checks. No migration/reset/seed/constraint toggle, unrelated asset/model/proxy section or dev/M8 process control follows from source approval.

Scoped lint/typecheck/unit/public parity evidence remains pending.03b3c retains asset/model/cost/current-version writer alignment and later Surface admission matrix; this source review closes neither that scope nor deployment permission. No broad browser/mobile/workspace replay or speculative cleanup framework is requested.

## Exact reviewed snapshot

- `apps/api/src/admin/admin-products.controller.ts` — SHA-256 `2c49137ab4d79293f87db21b2d0bc1f0d3edfb1f900ca755a9ddae5743985072`.
- `apps/api/src/admin/admin-product-moderation.service.ts` — `da2febc5468e20835fe4e08e3a52837c0be35440868ff15f92169939202e2534`.
- `apps/api/src/admin/admin-placement.controller.ts` — `bb7a9dbbe2229f323ecd9b5fd56f1935f17b85108935d6990ae8b4c7248bb908`.
- `apps/api/src/catalog/object-product.ts` (reused unchanged) — `38693b16c978ae47d98d7075b939a71ec74dae56211f4a343fd111aa0053da86`.
- `docs/tasks/catalog/CV2-03b3b-admin-products.md` — `b0acd9bab86ba648fb2d5b8736ff396c6e5921e4443402bdb15ea1c11faf2cdc`.
- `docs/tasks/catalog/CV2-03b3b-architect-review.md` — `18d911099e25651959e30e2959a3ff76de9666cc2e207ea360b36c2298277ab2`.

**Source gate APPROVED; no source correction requested. Test/static/runner/runtime gates remain open, with no execution or behavior pass inferred from source alone.**

## Focused real-handler test follow-up

The orchestrator supplied the two stable focused specs and `/tmp/cv2-03b3b-focused-unit.log`. I inspected both complete test sources and the log; it shows **2 files /34 tests passed**, start02:18:26, duration440ms. The earlier claims-only log shows28 tests at02:16:43; the later combined34 result is the focused snapshot used here. I executed neither run and made no source/DB/server/storage action.

`product-object-boundaries.spec.ts` calls the actual AdminProductsController and real AuditService. Its bounded raw-query adapter derives the claim type/requested ids from the actual tagged SQL, honors presence of the actual OBJECT and normal status/deleted/takedown/version conditions, and mutates only eligible controlled rows. Count fallback honors supplied identity/deleted policy. This is meaningful handler/predicate behavior, not an unconditional successful claim stub or a string snapshot alone.

Observed coverage:

- Detail deliberately receives defensive unsupported/missing-kind/null-dimension/null-anchor results despite its WHERE, and rejects before moderation checks, all metadata counters and signing. DRAFT/INACTIVE OBJECT retains preview behavior and all-commercial vendorSummary active count, including a controlled surface identity in that metadata aggregate.
- All four single routes—reviewed, requestChanges, takeDown and restore—reject unsupported/missing kinds at the actual claim with unchanged row state, rollback path and generic NOT_FOUND, no audit, vendor-email lookup or mail. Missing/deleted identities also404. Ordinary identity conflicts retain their existing error codes through the real claimLost helper, including poor-geometry metadata identities; no detail geometry is wrongly required.
- Ordinary DRAFT/PENDING-vendor/poor-geometry OBJECT decisions succeed without importing ACTIVE/approved/full-geometry policy into metadata claims. Audit precedes commit; where notification is applicable, commit precedes vendor-email lookup and then mail. Bulk mixed rows review only DRAFT/INACTIVE valid siblings, preserve skipped order/duplicates for wrong/missing/deleted/down/current targets and audit only winners.
- The controlled winner-followed-by-conflict case keeps one review audit. This is sequential controlled state, **not an actual concurrent PostgreSQL race or rollback-isolation proof**; the separately reviewed real integration gate remains necessary.

`moderation-placement-object.spec.ts` calls the actual moderation service/controller/placement overview with bounded predicate-aware query/group adapters. Unsupported rows have a throwing width getter; all queue/any/taken_down list/count/check/next paths exclude them before controlled arithmetic. Review-age NEW/UPDATE and all counter/risk/failed-check results remain unchanged. Supplemental source assertions place the kind predicate in checked WHERE for every view; they do not stand alone as runtime SQL proof.

Placement fixtures include ordinary poor-geometry OBJECT metadata, mixed unsupported rows, an empty rule and a surface-only rule. Product anchor/fixture counts narrow by kind while proxy/type/category outputs remain. Both zero rules stay in output at0 products/0 mismatches. A supplemental assertion requires the actual OBJECT predicate in LEFT JOIN ON and rejects WHERE p.kind; actual SQL outer-join semantics still need the ordinary OBJECT PostgreSQL fixture, rather than claiming an adapter executes SQL.

All three production files still exactly match their initial source hashes above. Focused test hashes are:

- `apps/api/src/admin/product-object-boundaries.spec.ts` — SHA-256 `6b1077351bb220a27d7d6f1487e2640f309482dc398da186b34ac17730b6b3ba`.
- `apps/api/src/admin/moderation-placement-object.spec.ts` — `d532e6475574aa140b98fee5b5253924005d6195c6ca34b4857f6c09e93e26e6`.

**Source and focused-handler-test verdict: APPROVED; no new concrete blocker.** Scoped static/parity results and exact e2e suite/setup/wrapper review before writes remain open, followed by actual ordinary OBJECT raw-claim/concurrency/placement evidence. No runner has been approved or executed by this reviewer, no unsupported identity was persisted, and no03b3c/Surface/model lifecycle claim is made. Main assets/05 WIP and other repository state remain untouched; the parent's separate05-doc commit does not alter this source/test verdict.

## Exact dedicated integration-source gate and scoped static evidence

The orchestrator supplied the new dedicated `apps/api/test/admin-object-products.e2e.ts`, exact `/private/tmp/cv2-03b3b-api-e2e.cjs`, current final scoped logs and syntax-check exit0. I read the complete new suite, compared the wrapper against the previously reviewed03b3a wrapper, and checked unchanged config/helper/setup/application hashes. No DB/test/app/server/storage action or source edit was performed by this review.

### Dedicated fixture/test/cleanup source

This suite avoids importing or executing the existing admin-moderation.e2e.ts and its unconditional shared SCONCE reset. It creates one unique vendor/user, approves only that vendor through the dedicated admin, tracks only three successfully created UUID/unique-slug categories, creates rules only for two of those ids, and directly creates ordinary OBJECT product fixtures under that vendor. No asset/model/proxy upload, paid endpoint, worker job or shared placement/settings write occurs in its body. The existing real AppModule bootstrap can still HeadBucket/CreateBucket/apply CORS; the wrapper retains existing catalogue dev5273 plus5274 origins, so the run is not described as storage-side-effect-free.

The three intended real PostgreSQL/API cases cover:

- DRAFT/INACTIVE ordinary detail and bulk eligibility, exact mixed missing-id skip, real Promise.all review race with one201/one409 and one audit, content-trigger version bump/requeue, and sequential request-changes re-review/conflict/vendor notification. Direct fixture inserts are not claimed as product creation-route validation.
- Actual parallel take-down and restore one-winner decisions, one audit per decision, two captured vendor notifications in total, taken-down moderation view/public404 and restored public success without changing contentVersion.
- Unique owned placement nonempty and empty rule reads. Ordinary DRAFT FLOOR/INACTIVE WALL count, deleted fixture exclusion, true SQL mismatch count,0/0 empty-rule retention, expected anchor count deltas and unchanged proxy counters/category output.

Cleanup guards app and vendor email existence, discovers product ids only under the unique vendor and deletes exact ids constrained to that same vendor, then removes only rules/categories in successfully tracked ids and that unique user email. Empty in-arrays stay bounded. It asserts products/categories/rules/user absence and closes the app in finally. Partial setup after vendor registration is discoverable by email; there is no undefined category predicate or broad cleanup. Dedicated admin audit teardown remains the existing actor-specific global setup responsibility. Its SCONCE read occurs before fixtures, is captured only after successful read, and is compared unchanged both in the placement test and after cleanup. It never writes/restores a seed SCONCE default, so no outer restoration mutation is required for this dedicated alternative. Forced process termination is not claimed to guarantee full teardown.

### Exact wrapper and reused safety boundary

The wrapper diff is only the single dedicated suite name, descriptive selection label, removal of the previous testNamePattern argument and03b3b evidence filename prefix. It preserves explicit CV2_API_E2E_REVIEWED=1, local PostgreSQL URL forcing keyif_catalog_e2e with query/hash cleared, actual public-schema/closed validated OBJECT CHECK/zero unsupported-row preflight, absent dedicated-admin check, Redis6, catalogue bucket, valid LOG_LEVEL=error, noop mail, CORS existing+5273/5274, fixed spawn args and the same post-run/admin cleanup/exit/exclusive0600 evidence logic. It neither invokes migrations/seeds/resets nor imports the old moderation suite. The dedicated suite uses existing ephemeral localhost listeners; no dev/M8 daemon/port takeover is added.

The selected source therefore satisfies the architect's bounded unique-fixture alternative to shared SCONCE restoration. This is an execution-source safety review, not an actual successful database run or operational permission.

### Scoped evidence/snapshots and verdict

`/tmp/cv2-03b3b-unit-final.log` shows **16 files /156 tests passed**, start02:22:01, duration657ms. Typecheck log has the expected tsc command/no diagnostics, lint output is empty, and parity log shows normal export/build with0 issues/205 compiled files and generated public client. The parent recorded successful lint/typecheck/parity exit and no-diff result; empty outputs alone are not used to infer completion. These results include the prior34 focused cases but do not execute the newly added e2e suite. Syntax check exit0 is supplied by the parent, not run by this reviewer.

- New dedicated suite SHA-256: `b3fcc6d36c927658e6571f492013b7e1775e1a855917176d11e80413ef256735`.
- Exact03b3b wrapper: `47096cfc33bc4ff4f87213816b645760a9b05e3b455729416f8123534ec62d6f`.
- Reused app helper: `9f6f61bcf911923440c6ddf1c079d05ae169826ee62c90f4222a89d1a509ac37`.
- Reused global setup: `59edf32697826fcab69106208a082953da5a5a6c18b7b01c5fa9c26c44bb3c14`.
- Reused e2e config: `9dedfe8ff1953766d917d26a7f795645d87441a04d3f527af00700068d31971c`.
- All three production files remain exactly their original approved hashes above.

**Source/focused-test/scoped-static/parity and exact execution-source safety gates: APPROVED; no unresolved concrete blocker.** Actual3-case ordinary OBJECT PostgreSQL/API results, teardown assertions/SCONCE comparison and the new unique target/admin/closed-gate evidence remain required before final runtime closure. No actual unsupported kind can be persisted while admission is closed; controlled negative fixtures remain the source/unit scope. Main assets/05 and other WIP remain untouched; this review wrote only this appendix.

## Final parent-run ordinary OBJECT evidence closure

I narrowly inspected `/private/tmp/cv2-03b3b-api-e2e.log`, its exact exclusive artifact `/private/tmp/cv2-03b3b-api-e2e-evidence-00df9447-0b90-44cc-9cde-d59c195d90a5.json`, and current hashes. No rerun, database query, expanded audit, source fix or other runtime action was performed by this reviewer.

The parent-run log shows the exact dedicated `test/admin-object-products.e2e.ts` selection, **1 file /3 tests passed**, start02:23:30, duration1.51s. The previously reviewed source's passing assertions cover ordinary DRAFT/INACTIVE rich detail and bulk partial eligibility, actual PostgreSQL one-winner review/take-down/restore decisions with expected conflicts/audit/notification counts, content-version edit/requeue/request-changes, and populated/zero-product owned rule/anchor SQL counts. Passing teardown includes exact owned product/category/rule/user absence and unchanged SCONCE snapshot comparison, with no seed-default restoration or legacy moderation-suite setup. No retry or production fix was required.

The artifact is mode0600 and records the dedicated suite, target `keyif_catalog_e2e/public`, Redis6 and `keyif-catalog`, child exit0/no signal, `preconditionsVerified=true`, `dedicatedAdminRemoved=true` and `closedGatePreserved=true`. These close the reviewed wrapper's actual target/admin/admission lifecycle checks. They do not assert global seven-table preservation, crash-proof cleanup, zero bootstrap bucket effects or actual unsupported-kind persistence. The isolated source/cleanup/bootstrap limits remain as recorded above.

All three application files, both focused specs, dedicated suite and wrapper match their exact approved SHA-256 snapshots. In particular wrapper remains `47096cfc33bc4ff4f87213816b645760a9b05e3b455729416f8123534ec62d6f`, dedicated suite remains `b3fcc6d36c927658e6571f492013b7e1775e1a855917176d11e80413ef256735`. There is no unreviewed code delta to infer from successful execution.

**Final CV2-03b3b API/security verdict: APPROVED; no unresolved concrete blocker.** The accepted source,34 focused/156 scoped API units/static/parity evidence and now3 real bounded OBJECT integration cases close this review's pending gates. Unsupported-kind rejection remains controlled real-handler coverage while admission is closed;03b3c model/asset/all-writer alignment and later persisted Surface invariants remain separate. This approval grants no deployment/push/PR or broader scope. The parent owns test execution and durable validation/local delivery; this reviewer only read evidence and appended this report, preserving repository/main assets/05 WIP.
