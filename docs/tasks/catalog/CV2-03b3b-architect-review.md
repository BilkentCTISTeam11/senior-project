# CV2-03b3b architect review — admin product and placement boundaries

Date: 2026-10-23. Reviewer: successor Codex Software Architect.
Reviewed the exact draft `docs/tasks/catalog/CV2-03b3b-admin-products.md`, current named admin
controller/service sources, object-product structural helpers, claimLost and admin-moderation E2E
setup/teardown/test sections.

**Verdict: APPROVED extracted scope; record the two precision points below before dispatch.** No new
owner decision or extra architecture cycle is needed for those clarifications. This is a coherent
three-source-file ancillary slice, separate from03b3c asset/model/current-version writer alignment.
No schema, nullable surface state, new DTO, UI, worker or surface admission is introduced.

This review performed no source/spec/WIP edit, test, DB/storage query/write, server/process action,
external operation, paid call or model change. Only this requested report was written.

## 1. Required wording precision: preserve the actual atomic claim predicate, not a broader queue definition

The proposed OBJECT predicates in the actual raw mutations are correct. However, the draft's phrase
“bulk unsupported/missing/nonqueued ids are skipped” must mean **nonclaimable under the existing
bulk SQL**, not “anything absent from the public moderation queue”.

Current bulkReviewed and claimReview SQL require undeleted, not-taken-down and behind/unset moderated
version, but do **not** require Product.status ACTIVE or vendor APPROVED
(`admin-products.controller.ts:143–153,281–291`). In contrast, moderation.base queue view explicitly
does require ACTIVE/approved vendor. Aligning the raw claims to the queue would be an unrelated
behavior change.

Exact contract for this part:

- Add only `kind = OBJECT` to bulkReviewed/claimReview/takeDown/restore atomic UPDATE predicates;
  preserve their existing id/version/deleted/takedown conditions and transaction/audit behavior.
- Each single-target zero-claim fallback must count only the same undeleted **OBJECT identity**, as
  today, without adding version/takedown/ACTIVE predicates. Missing/unsupported/deleted yields404;
  an eligible OBJECT identity in an already-reviewed/taken-down/restored state retains the current
  claimLost409 code. Do not pre-read and then perform an unguarded UPDATE.
- Bulk skips unsupported/missing/deleted/taken-down/already-current rows **according to its existing
  predicate**, while valid siblings review/audit. Preserve current requested-id skipped order and
  duplicate semantics; do not introduce all-or-nothing failure or silently add an ACTIVE check.
- Wrong-kind metadata decisions fail without product-state/audit/mail effects. These decisions are
  metadata operations and do not acquire rich-detail geometry validation. An OBJECT listing with
  poor dimensions may still receive its ordinary moderation decision under existing policy.
- requestChanges/takeDown/restore still resolve vendor notification only after a successful committed
  decision. No mail/vendor-email lookup following a rejected unsupported target.

This is a small predicate-only change; no new queue/refactoring/concurrency framework is warranted.
Tests must keep ordinary one-winner OBJECT races and409 behavior while observing the unsupported
identity's404/no-decision effects. Controlled raw-query adapters must represent the actual predicate,
not return a claimed row regardless of kind and then claim that SQL isolation was proven.

## 2. Required execution precision: selecting product tests still overwrites shared SCONCE settings

`admin-moderation.e2e.ts` has outer beforeAll/afterAll around all nested sections. Its afterAll
**unconditionally** writes SCONCE to label Aplik and compatibleAnchors [WALL]
(`:85–99`), even if only the products(A10/A11) test names are selected. Selecting a narrow test regex
therefore does not by itself avoid the shared placement-type write. The placement dictionary test
also mutates the same SCONCE row (`:299–318`).

Before authorising any run of that existing file, the concrete wrapper/setup plan must:

1. Read and retain the exact current SCONCE label/compatibleAnchors before execution.
2. Restore those exact values in an outer finally, including failed/aborted test handling, rather
   than assuming the seed defaults are the previous state.
3. Verify restoration, dedicated test-admin cleanup and exact fixture cleanup. Keep catalogue e2e
   target/public schema/Redis6/CORS isolation as already specified.

Alternatively, use a small dedicated product/placement-read integration test that creates only unique
owned fixtures and never edits global placementType/settings rows. That avoids the shared reset
entirely and may be simpler. The implementation source ownership need not widen into a general
rewrite of the old moderation suite. In either case inspect the actual selected tests, global setup,
wrapper and cleanup before DB writes; no unrelated asset/model/proxy section should run here.

## 3. Detail identity/geometry and safe metadata exceptions are approved

Current detail fetches a full product by undeleted id, starts checks/vendorSummary queries, then
presigns a current asset (`admin-products.controller.ts:159–199`). It must reject missing/unsupported
identity and malformed **required rich scalar geometry** before those operations. Reuse03b2's
`isObjectProduct` plus appropriate structural dimension/anchor narrowing; keep normal DRAFT,
INACTIVE/unavailable OBJECT detail. Do not add positivity/finite/status policy or require a GLB just
to view a legitimate object listing.

The current helper separates kind from dimensions/anchor, which fits this use. Counts/mutations do
not need it. No model-preview lifecycle changes are introduced: the existing signing behavior for a
valid object remains, while unsupported rich detail calls neither moderation.checks nor presign.

vendorSummary activeProducts, prior takedown audit and rejected-asset totals are all-commercial
metadata and can stay unchanged. Canonical admin category references/deletion protection,
entitlement usage and activity/analytics remain all-commercial. There is no numeric serializer
reason to mechanically OBJECT-filter those aggregates. Keep class-role/AdminAreas ordering and the
existing response/error policy, including existing raw additive kind field behavior.

## 4. All moderation views and placement outer-join semantics are approved

- Put the Product OBJECT predicate in moderation.base's checked source next to existing undeleted
  filtering, so queue, any, taken_down, list/counts/next/checks all share it. Do not filter only queue
  view or rows after risk arithmetic/pagination.
- Existing QueueFilter.kind=new/update and returned kind=NEW/UPDATE mean review age. They stay
  unrelated to ProductKind; no query rename/new public discriminator is needed.
- Keep risk thresholds, six checks, ordering/search, photo/placement/dimension rules and counters
  unchanged for OBJECTs. No new nullable arithmetic or material readiness implementation here.
- Placement overview product groupBy gets OBJECT alongside existing undeleted filtering. In mismatch
  SQL put `p.kind = OBJECT` in the **LEFT JOIN ON**, not a WHERE clause. This retains every rule with
  zero eligible products and preserves `count(p.id) = 0`/mismatched0.
- Proxy mesh count predicates, placement types, canonical category/isLeaf tree, and rule/type write
  routes stay untouched. Kind filters on numerical product counts are not geometry validation.

A controlled zero-rule/mixed-kind example should assert the rule remains in output at zero rather
than disappearing. A scoped ordinary OBJECT PostgreSQL rule fixture confirms actual SQL join/count
behavior while the admission CHECK remains intact. Wrong-kind controlled negative cases do not
claim a real surface row can persist or replace the later admission matrix.

## 5. Dispatch and verification closure

After the two precision points above are written into the spec, this exact03b3b slice is architect-
approved for dedicated%46 implementation following03b3a closure. Focused handler/service tests,
ordinary OBJECT claim/detail/moderation/placement integration, lint/typecheck and unchanged public
OpenAPI/client parity are appropriate. No browser/mobile/full-workspace replay, schema change,
reset/seed/migration, storage operation or dev/M8 service action is justified.

Independent code/API-security review actual atomic predicates, fallback404 behavior, metadata
exceptions and DB evidence before local commit.03b3c still owns asset/model/cost retry and all-writer
promotion locks. No push/PR/deploy or surface admission is authorised by this report.
