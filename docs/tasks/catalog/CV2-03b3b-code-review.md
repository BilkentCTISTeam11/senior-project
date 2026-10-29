# CV2-03b3b independent Code Reviewer report

Date: 2026-10-24. Worktree `/Users/ulasctmac/projects/keyif-catalog-v2`; current diff versus HEAD `815b2cb`. Read the exact03b3b spec/architect closure, three complete changed admin source paths and immediately relevant unchanged claim/identity helpers. This pass is SOURCE ONLY while focused tests are still being written. No tests, DB/storage/server/process action, source change, sub-agent or model switch. Only this requested report was written; parent asset handoff/assets and05/03b3c preparation WIP were untouched.

## Initial source verdict

**APPROVE the current three-file production diff; no source must-fix identified.** Focused tests/static/public parity, exact bounded integration runner and actual runtime/evidence gates remain open. Source approval does not certify unsupported persisted Surface behavior or close deferred asset/model/all-writer paths.

## Atomic product decisions and error semantics

- The four actual raw mutation locations now include kind=OBJECT: bulkReviewed, shared claimReview (reviewed/requestChanges), takeDown and restore. This is inside each atomic UPDATE, not only a prior detail read. Existing id/deleted/takedown/content_version conditions are unchanged. Raw claims deliberately retain DRAFT/INACTIVE and unapproved-vendor eligibility; no queue ACTIVE/vendor-approved condition leaked into metadata decisions.
- Every single-route zero-claim fallback counts undeleted OBJECT identity only. Unsupported/missing/deleted remains generic404; an existing OBJECT in an already reviewed/taken-down/restored state preserves the exact existing409 claimLost behavior. No geometry check narrows metadata-only mutation eligibility.
- Transactions still bind claim and audit together. Rejected targets throw before row reads/audit; requestChanges/takeDown/restore resolve vendorEmail and call mail only after a successful committed transaction. A zero claim therefore cannot send notification or disclose a vendor email. No early unguarded pre-read replaces the actual mutation predicate.
- Bulk retains its existing partial semantics: invalid/nonclaimable ids are omitted by the raw predicate while valid siblings produce audit rows. Existing requested-id skipped order and duplicate behavior are unchanged. It does not invent whole-request404 or restrict to visible moderation queue entries.

## Rich detail and safe metadata exceptions

- Detail adds explicit OBJECT under the existing undeleted lookup, then verifies the returned identity and required dimensions/anchor structurally immediately after fetch. Failure returns existing NOT_FOUND before moderation.checks, vendor summary queries, signed preview, audit/mail or mutation. Missing kind never defaults OBJECT.
- The reused helper imposes no new positivity/finite/ACTIVE/vendor policy and fabricates no dimensions. Valid unavailable OBJECT detail and existing moderation risk/preview behavior remain intact. The prior additive scalar kind output is not a new DTO/query contract in this change.
- vendorSummary activeProducts, prior-takedown audit and rejected-asset aggregates remain their deliberately commercial metadata scope. Canonical category dependencies, quota/activity analytics, model/storage lifecycle and roles/area guards were not mechanically narrowed or rewritten.

## Moderation views and placement

- moderation.base puts OBJECT in its shared checked-source WHERE alongside undeleted filtering, before returned checks/scoring/paging/counting. queue, any, taken_down, list/counts/next/checks inherit that boundary. Content review-age kind=new/update and outputNEW/UPDATE remain separate from ProductKind; risk/photo/text/material/placement/dimension thresholds and queue status/vendor policy are unchanged.
- Placement product anchor/fixture groupBy uses OBJECT plus existing undeleted. Mismatch SQL puts p.kind=OBJECT in LEFT JOIN ON, preserving every category rule and count(p.id)=0/mismatched0 for empty rules. Category rule/tree/type dictionaries and proxy mesh counts are unchanged. There is no geometry policy on these metadata counts.

## Verification still required

A read-only git diff --check returned exit0. No executed test result is claimed. Next focused tests should call real detail/decision/service/controller handlers, using predicate-aware raw adapters for actual atomic claims and fallback identity. Observe unsupported404 with zero audit/mail/vendor-email lookup, bulk mixed/duplicate skip behavior and preserved unavailable/bad-dimension OBJECT metadata decisions, one-winner409, all moderation views and zero-rule retention. Query text assertions are supplemental, not the sole negative proof.

Actual ordinary OBJECT PostgreSQL integration must use an exact inspected bounded runner. Existing admin-moderation.e2e outer teardown always resets sharedSCONCE even with only nested product selection, so either snapshot/restore/verify its exact pre-run values in outer finally, or use a dedicated unique-fixture product/placement-read test. No unrelated asset/model/proxy/settings run is justified. Keep local catalogue e2e/public,Redis6,bucket/CORS and dedicated-admin isolation; no migration/reset/seed/constraint toggle. Final runtime acceptance remains separate.

## Initial source snapshot
- `apps/api/src/admin/admin-products.controller.ts` — SHA-256 `2c49137ab4d79293f87db21b2d0bc1f0d3edfb1f900ca755a9ddae5743985072`.
- `apps/api/src/admin/admin-product-moderation.service.ts` — SHA-256 `da2febc5468e20835fe4e08e3a52837c0be35440868ff15f92169939202e2534`.
- `apps/api/src/admin/admin-placement.controller.ts` — SHA-256 `bb7a9dbbe2229f323ecd9b5fd56f1935f17b85108935d6990ae8b4c7248bb908`.


## Focused-handler test source acceptance — 2026-10-24

**APPROVE current production source and the two focused unit-test designs. No source/test blocker identified.** Static/parity completion, dedicated integration source/exact runner and actual bounded PostgreSQL/runtime evidence remain pending. No test/DB/source action was performed by this reviewer.

Read `product-object-boundaries.spec.ts` and `moderation-placement-object.spec.ts` in full. The implementation-run `/tmp/cv2-03b3b-focused-unit.log` reports **2 files /34 tests passed**, start02:18:26, duration440ms. Recomputed all three production hashes: unchanged from initial approved source. Read-only git diff --check returned exit0. Parent assets/05 inputs were not read, edited or staged.

Product tests call the real controller, shared claimLost and real AuditService using a narrow predicate-aware raw-query adapter. Unsupported/missing kind is eligible only if the actual WHERE lacks OBJECT, so removing the real atomic condition causes observable product mutation/success instead of the expected404. Fallback count also honors kind/deleted identity; removing its kind condition yields the wrong state conflict. Tests therefore guard both actual UPDATE and fallback, rather than pretending a prior GET suffices. Detail deliberately bypasses its query predicate to exercise the second structural guard before checks/vendor-summary/signing. DRAFT/INACTIVE detail and all-commercial summary counts stay observed.

Across all four single actions, unsupported/missing/deleted/unknown input rejects before audit/vendor-email/mail; ordinary state conflicts retain existing codes, and DRAFT/unapproved/poor-geometry OBJECT metadata decisions succeed without detail validation. Recorded event order proves mail/vendor lookup follows commit while audit precedes it. Bulk mixed ids retain valid DRAFT/INACTIVE siblings and requested skipped ordering/duplicates while not auditing unsupported targets. The final repeated-review case proves the sequential already-reviewed state, not true parallel PostgreSQL locking; actual one-winner concurrency remains for bounded DB integration evidence.

Moderation tests call the real service and next handler with a bounded query adapter honoring the kind/view/review-age/product-id predicates. Throwing synthetic unsupported geometry getters prove those records are excluded before controlled arithmetic. Queue/any/taken_down items and totals, counts, new/update output, any-view checks and next remain object-only; supplemental SQL placement assertions verify the shared checked-source condition. The adapter is not claimed as actual SQL execution or a complete new risk-policy engine.

Placement test honors groupBy kind and the raw identity condition, observing OBJECT-only counts even with nullable geometry metadata, canonical categories/types/proxy counts and populated/empty/surface-only rule results. The explicit LEFT JOIN ON assertion is supplemental; actual PostgreSQL zero-rule join behavior still needs the promised dedicated integration case because the in-memory adapter itself maps all rules. No fake persisted Surface association or global placement write is introduced by these unit fixtures.

### Focused-test reviewed snapshot
- `apps/api/src/admin/product-object-boundaries.spec.ts` — SHA-256 `6b1077351bb220a27d7d6f1487e2640f309482dc398da186b34ac17730b6b3ba`.
- `apps/api/src/admin/moderation-placement-object.spec.ts` — SHA-256 `d532e6475574aa140b98fee5b5253924005d6195c6ca34b4857f6c09e93e26e6`.


## Dedicated bounded API test and static/parity source gate

**APPROVE `test/admin-object-products.e2e.ts` source/cleanup for the separately security-reviewed isolated run. No source/test cleanup blocker found.** This file chooses the architect's dedicated-fixture alternative, not legacy admin-moderation.e2e; it never imports/runs the legacy unconditional SCONCE reset. Actual runtime remains pending. The exact wrapper environment/safety approval is the API-security peer/orchestrator's gate; this appendix is not an unseen-runner approval or DB success claim.

Read the complete new three-case file. It creates one unique vendor, three successfully tracked unique categories and two owned category rules. Products are ordinary explicit/default OBJECT fixtures created directly in the isolated DB, with DRAFT/INACTIVE/ACTIVE/deleted statuses as needed; it does not claim vendor activation/model-upload paths were exercised. No file/model/queue/paid endpoint operation is part of the cases. Existing app storage bootstrap remains a separately disclosed lifecycle effect.

The first case exercises real admin DRAFT/INACTIVE rich detail and mixed bulk review/skip, then parallel reviewed calls with actual201/409 and one audit, a content-trigger requeue, request-changes repeat409 and one audit/notification. The second races take-down and restore independently, expects exactly one committed audit/notification each, checks public hidden/restored behavior, taken_down view and preserved contentVersion. This provides the actual PostgreSQL one-winner evidence the controlled sequential unit case cannot establish, once executed. The third creates only owned populated/empty rules, verifies real mismatch/anchor counts including undeleted DRAFT/INACTIVE and deleted exclusion, zero-product rule retention and unchanged proxy counts/canonical category presence.

SCONCE is read/captured before fixture creation and compared during the case and afterAll. No SCONCE/type/settings write or restoration to seed defaults is present. The suite therefore avoids the known shared-teardown mutation rather than needing a broad snapshot/restore mechanism. A concurrent unrelated shared change would cause the read-only equality check to fail, not be overwritten.

Cleanup uses unique-vendor-email discovery plus exact discovered product ids and same vendor id, successful category-id arrays for rule/category removal, exact vendor-user email and absence assertions. Empty in-arrays remain bounded under partial setup. It returns when no app exists and always closes from finally. Dedicated setup admin owns decision/vendor-approval audit rows; existing global exact-admin teardown handles its audit/account. This source is safe for normal/partial fixture setup, not a guarantee of full rollback/forced-crash recovery before execution. Public fixture view counters and any existing retained logs are not claimed all-table-preserved.

Read existing implementation static artifacts: `/tmp/cv2-03b3b-unit-final.log` reports **16files/156tests passed**,02:22:01,657ms, including34 new focused cases. Typecheck log contains no-emit tsc with no diagnostics, lint is quiet, parity log records Nest0type issues/205compiled files and client schema generation. Parent reports completed successful checks; quiet logs do not independently encode exit status. Read-only api-client diff and git diff --check returned exit0. All three production and two focused-spec hashes remain unchanged. No new public contract diff or broad suite replay is justified.

Reviewed dedicated test SHA256: `b3fcc6d36c927658e6571f492013b7e1775e1a855917176d11e80413ef256735`.
Parent exact wrapper hash observed for cross-reference: `47096cfc33bc4ff4f87213816b645760a9b05e3b455729416f8123534ec62d6f` (security peer reviewing; not executed by this reviewer).

Source/test/static/parity review gates are satisfied at these hashes; the remaining gate is exact authorised isolated execution plus actual result/admin/gate/fixture/SCONCE evidence. No tests/DB/server/storage/source edits were performed by this review and parent assets/05 WIP remains untouched.


## Final independent runtime evidence closure — 2026-10-24

**APPROVE CV2-03b3b for the orchestrator's final scoped staging review and local commit. No unresolved concrete blocker remains in this three-file admin product/moderation/placement slice.** Earlier source-only/pending statements are preserved as history. This is independent read-only acceptance of parent/implementation artifacts, not a reviewer rerun or DB probe.

Read the actual `/private/tmp/cv2-03b3b-api-e2e.log`, unique evidence JSON and the implementation validation's appended Parent actual runtime section. The log shows the exact dedicated admin-object-products suite, **1file/3tests passed**, start02:23:30, duration1.51s. No source fix/retry was required. The three cases establish ordinary unavailable OBJECT detail/bulk, actual parallel reviewed/take-down/restore one-winner201/409 with audit/mail/content-version behavior, and real own populated/empty-rule PostgreSQL join/count behavior. The prior controlled sequential unit and adapter-only placement limitations are now complemented by actual bounded API evidence.

Independently checked `/private/tmp/cv2-03b3b-api-e2e-evidence-00df9447-0b90-44cc-9cde-d59c195d90a5.json`: actual mode0600, target keyif_catalog_e2e/public, Redis6/keyif-catalog, exact dedicated suite, childExit.code0/signal=null and preconditionsVerified/dedicatedAdminRemoved/closedGatePreserved all true. Successful normal afterAll hooks support the unchanged exact-owned absence assertions and read-only SCONCE equality comparison. The suite never imports the old shared-reset teardown or writes/restores SCONCE/type/settings rows.

Recomputed the three production, two focused-unit, dedicated API suite and exact wrapper hashes: all7 match the latest approved snapshots. Wrapper remains `47096cfc33bc4ff4f87213816b645760a9b05e3b455729416f8123534ec62d6f`; API suite remains `b3fcc6d36c927658e6571f492013b7e1775e1a855917176d11e80413ef256735`. Fresh read-only git diff --check and api-client diff returned exit0. Previously accepted156APIunit/34focused tests, recorded lint/typecheck exit0 and unchanged public OpenAPI/client regeneration/parity therefore apply to the same source state; no additional replay is justified.

Runtime/role attribution and limits in the appended validation match these artifacts: parent executed isolated API integration, implementation ran DB-free/static checks, this reviewer inspected files only. The existing Vite warning did not fail this run. Normal storage app-bootstrap/CORS effects are disclosed; fixture removal assertions/admin gate artifact are not a full-table fingerprint, universal crash rollback or zero-storage-effect guarantee. No persisted SURFACE record or nullable-draft admission matrix was attempted; controlled wrong/missing-kind examples remain unit repositories under closed03a admission.

This approval does not include remaining asset/model/all-writer03b3c work, main-window asset/import input, full UI/native/live readiness or deployment. No tests, DB/server/storage operation, source change or unrelated WIP staging was performed by this reviewer. Only this report was appended. Final local delivery should stage only agreed03b3b files/evidence and preserve parent assets/05 context.
