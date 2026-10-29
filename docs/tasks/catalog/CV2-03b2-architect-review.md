# CV2-03b2 architect closure — catalogue, own bundles and furniture scenes

Date: 2026-10-23. Reviewer: successor Codex Software Architect.
Reviewed: `docs/tasks/catalog/CV2-03b2-catalog-boundaries.md` and current named API source paths.

**Verdict: APPROVED extracted direction; fold the two precise implementation clarifications below
into the spec before later %46 dispatch.** No new owner decision or additional architecture review
cycle is required for those clarifications. Implementation begins only after active 03b1 closes.

The API slice fits the approved umbrella and preserves the closed admission guarantee. It is still a
multi-file predicate/hydration task, but is coherent and reviewable separately from ancillary model/
admin/CSV/stock lifecycle. It adds no schema/DTO/nullable/worker/material or m²-cost behavior.

This review performed no tests, DB/storage queries or writes, server/process operations or source/
spec edits. Only this requested report file was written.

## 1. Required precision: validate the prospective own response before mutation

The spec correctly says to avoid a write followed by failed response hydration. Make the following
actual entry points/semantics explicit so an implementation does not put all validation in the
post-commit `shapeBundleMembers` call:

- `VendorProductsController.owned` remains **identity only** after TenantService ownership/audit:
  require root OBJECT, without dimension/anchor or nested-geometry restrictions. Gallery/reorder/
  exact removal and metadata-only ownership must not gain unrelated numeric validation.
- Own member summary currently selects **id/slug/name/images only**
  (`vendor-products.controller.ts:400–410`). Add internal kind for identity validation if needed,
  but do not add member dimensions/anchor to the response or perform geometry validation on that
  summary. Public nested detail and editorBatch have their own richer required-field boundaries.
- Own GET detail can validate root fields required by its legacy form and all member **identities**
  before shaping the response; malformed input uses existing NOT_FOUND, never a reduced member list.
- Any mutation returning the full legacy Product response (update, activate, deactivate, and create
  as applicable) must validate the **prospective resulting** root and retained/replacement member
  identities before its committing write. A post-transaction response serializer alone is too late.
  Incoming create/update DTO object dimensions already have their normal validation; add no new
  positivity/finite policy under this task.
- On update, `syncBundle` already determines whether members are replaced/cleared
  (`vendor-products.controller.ts:205–217,231–239`). If an explicit valid replacement or turning-off
  clears an internally malformed old association, validate that **new** set; do not unnecessarily
  reject the repair based only on old members. If membership is retained, validate the retained set
  before writing metadata/variants. Never silently remove one invalid old member.
- For activation/deactivation that retain membership and return the full form shape, run this
  preflight before product status mutation; no successful state transition followed by NOT_FOUND.
  Exact deletion/gallery endpoints that return no geometric/form product payload need only the
  agreed identity/ownership checks, not new numeric restrictions.

No real malformed relation can persist while the gate is closed; controlled repository fixtures
exercise this future boundary honestly. Tests must nevertheless observe no variant/member/product
mutation when a retained malformed response is rejected, and allow an explicit valid member
replacement/clear under the existing object mutation semantics.

## 2. Required precision: one actual pre-limit campaign candidate bypass

The general “OBJECT before candidate limits” rule is right. Name the current special case:
`HomeService.resolve EDITORS_PICK` reads campaign product ids, deduplicates and slices to24 **before**
`publicCards` (`home.service.ts:147–164`). Filtering only `PUBLIC_PRODUCT/publicCards` can discard
those initial24 and never reach later eligible OBJECT campaign members.

Add OBJECT eligibility at the nested campaign-product candidate selection (or equivalently before
that dedup/slice using authoritative metadata), preserving the current campaign sort/order and all
other existing visibility behavior. Do not rewrite BY_ROOM or broaden this task into new campaign
availability/ranking policy. Configured curated product IDs can still pass through the shared
object-only publicCards pipeline in their existing order. NEW_ARRIVALS and other-from-vendor/profile
queries likewise filter OBJECT before their existing take/limit. Counts/facets must use the same
legacy kind condition as the result-id selection.

A controlled candidate fixture with early unsupported ids and later eligible object ids should prove
that the existing limit does not get consumed by unsupported product kind. This is behavior coverage,
not a SQL-string snapshot or a claim about real persisted surfaces today.

## 3. Remaining frozen contracts are approved

- Explicit `kind === OBJECT` identity only; no default for missing kind. Numeric structural narrowing
  is immediately before the **specific** serializer/engine and checks only fields that boundary
  needs. Do not widen minimal select/response shapes merely to satisfy one universal geometry guard.
  No fabricated dimensions/new physical-business validation or scene-engine ProductKind rename.
- Public kind predicates retain all current status/takedown/approval behavior. Unfiltered map still
  includes approved vendors without products. Canonical category tree/tags remain the same; only
  legacy product counts/eligibility become OBJECT-specific. Global slug/SKU/dependency/quota and
  explicitly safe metadata aggregates remain all-commercial.
- Tenant by-id lookup → existing assertOwned/audit → owned wrong-kind NOT_FOUND is correct.
  Cross-tenant audit remains an expected allowed effect; do not prefilter kind and suppress it.
- `editorBatch` omits an unsupported root or **whole malformed bundle**, retaining other independent
  requested valid objects. It preserves inactive/deleted OBJECTs and all validated historical asset
  versions. No extra ACTIVE restriction or partial member/offset truncation.
- Public detail validates root/nested numeric geometry before fire-and-forget view/interaction
  writes and returns existing NOT_FOUND for unsupported/malformed detail. Do not perform counter
  writes and only then discover a rejected nested member.
- New bundle member input uses existing BUNDLE_MEMBER_UNKNOWN for foreign/unsupported members,
  with parent eligibility from create default/owned root. No type-specific information disclosure.
- DesignsService keeps its existing undeleted/unavailable history policy while excluding unsupported
  rows from both ProductDims and furniture priced maps. UNKNOWN_PRODUCT remains the engine BLOCK:
  check returns its existing dry-run validation, save rejects before scene/version/placement writes.
  No new400 semantics for check or material reference/cost-line contract.
- Direct legacy product inquiry/review eligibility is OBJECT-specific; recipient-only design
  attachment filtering remains unchanged. Exact favorite removal remains a safe cleanup operation.

## 4. Verification / dispatch limits

Run meaningful controlled service/controller cases for wrong kind, whole-bundle failure, retained
versus replaced membership, tenant order, view-counter-before-validation and campaign candidate
limits; preserve ordinary unavailable OBJECT history and object bundles. Then run focused real
OBJECT catalogue/bundle/room/tenancy/message API regressions with inspected setup on catalogue e2e
resources only. No reset/seed/migration is justified by these guards.

Public OpenAPI/client DTO parity remains unchanged. No broad UI/mobile/browser suite unless an
actual changed consumer or failure warrants it. The closed-gate negative-fixture limit stays explicit;
later admission still needs actual persisted surface matrix and association DB invariants. Ancillary
stock/CSV/admin/model lifecycle and worker changes remain outside this extraction.

After adding the two clarifications above, this exact 03b2 slice is architect-approved for the normal
implementation → independent code/API-security review → scoped checks → local commit workflow.
No push/PR/deploy, surface admission or extra product scope is authorised by this report.
