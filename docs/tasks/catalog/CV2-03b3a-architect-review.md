# CV2-03b3a architect review — vendor stock, CSV and campaigns

Date: 2026-10-23. Reviewer: successor Codex Software Architect.
Reviewed the exact `docs/tasks/catalog/CV2-03b3a-vendor-operations.md` draft against the approved03b
umbrella/inventory and live vendor-stock, vendor-imports and vendor-campaigns sources.

**Verdict: APPROVED with the retained-campaign contract and two verification clarifications below
folded into the spec before dispatch.** This is an appropriate small ancillary slice: three vendor
modules plus one existing issue message in each web locale. No further architecture cycle or owner
choice is needed when these clarifications are applied. Implementation follows03b2 closure and
keeps every SURFACE persistence/admission path closed.

This review was read-only. No source/spec/WIP edits, tests, DB/storage actions, server/process
operations, paid calls, model changes or external operations were performed. Only this report file
was written.

## 1. Required exact retained-association campaign contract

New-input `ownProducts` filtering alone does not protect publication of an already retained/internal
unsupported association. Current publish calls `owned`, checks campaign state/dates, then checks
only Product ACTIVE/deleted/takenDown before its status update
(`vendor-campaigns.controller.ts:210–237`). The shared WITH_PRODUCTS select currently lacks kind
(`:86–96`), while `present` computes product visibility from the same rows (`:288–309`).

Adopt the following minimal contract in this slice:

- Add Product.kind to the **internal** WITH_PRODUCTS/CampaignRow product selection. Keep existing
  response DTOs/shapes unchanged; `present` already emits a named id/name/hiddenReason summary.
- `owned` remains campaign ownership/audit only. It must not reject a campaign merely because a
  retained member is unsupported: draft repair/update, cancel and delete must remain possible.
- `create`/`update` use the existing complete proposed product-id set and `ownProducts` OBJECT count
  before campaign/membership writes. Existing CAMPAIGN_PRODUCTS_INVALID handles unknown/foreign/
  unsupported input. STORE_PROMO still ignores supplied productIds and writes an empty set; no new
  ACTIVE requirement at draft selection time.
- In **publish**, after existing campaign ownership/state/date validation but **before** any campaign
  status write, check the kind of **every retained member**. Any non-OBJECT association rejects the
  entire publication with existing CAMPAIGN_PRODUCTS_INVALID. Do not filter the unsupported member
  out, publish the remainder, mutate/delete the relation as a side effect, or rely on current DRAFT
  status/publication gate to make this check unnecessary. Apply the kind check even to malformed
  retained STORE_PROMO associations; this is not a reason to block cleanup.
- Preserve CAMPAIGN_PRODUCT_NOT_LIVE for an ordinary OBJECT member that fails the existing ACTIVE/
  deletion/takedown checks. Do not add new stock/photo/ranking/publication rules to publish.
- `present` should treat a retained unsupported member as not live using the existing `notPublished`
  hiddenReason, so the old object campaign view never counts it as an eligible shown product. Do not
  introduce a new public type/error reason or omit it from the repairable metadata summary. Preserve
  STORE_PROMO's existing store-level visibility calculation and normal metadata statistics policy;
  this task is not a rewrite of campaign reporting.

Meaningful controlled cases: an otherwise ACTIVE unsupported member inside an old DRAFT campaign
must still fail publication (proves the kind check, not just status); mixed ordinary/unsupported
members cause zero campaign.update and zero membership writes; an ordinary nonlive OBJECT retains
CAMPAIGN_PRODUCT_NOT_LIVE. An explicit update replacing bad members with valid owned OBJECTs, or a
STORE_PROMO update clearing them, remains allowed. Cancel/delete retain their original status and
tenant rules, including cross-tenant audit order. Overview/one can show the safe metadata summary
with unsupported members marked notPublished; no geometric payload is added.

No need for a new DB association trigger, admin campaign rewrite or generic campaign service here.
Later full admission still needs actual persisted association/API tests and the complete invariant.

## 2. Stock boundary is correct — do not weaken whole-request behavior

Current bulk update validates target shape, loads direct products/variant parents, compares counts
against unique requested ids, and only then constructs mutation operations in a transaction
(`vendor-stock.controller.ts:205–247`). Add explicit OBJECT identity in those lookup/preflight
boundaries, without new numeric geometry or ACTIVE policy.

The whole-request rejection means: if **any** direct or variant-parent target is unknown, another
vendor's, deleted under existing policy, or unsupported, return existing NOT_FOUND before creating
or executing product/variant writes. Do not filter a bad item away and apply the other items. Keep
STOCK_TARGET ordering, duplicate handling, restock availability inference and transaction behavior.
The list must apply parent OBJECT before row expansion/metrics/filter/pagination, not after counting.

For observable controlled tests, include kind metadata/post-lookup guard where appropriate or make
the repository adapter honor the predicate honestly. A fake findMany that blindly returns a surface
row despite a WHERE filter must not be used to claim the filter itself has been exercised. Tests
must call the real controller and observe whole-request404 plus no transaction/product/variant
mutation. Existing ordinary real OBJECT stock/foreign-tenant regressions remain valuable proof.
There is no new requirement to add TenantService audit behavior to stock bulk routes that did not
previously use it; preserve their current non-disclosure contract.

## 3. CSV contract is approved — distinguish target writes from import bookkeeping

Retain all-kind product and variant-SKU reads with authoritative parent kind. Preserve current
product-match precedence if the same key appears in both maps, SKU case normalization and in-file
duplicate detection. Reject the resolved unsupported match through
`error('PRODUCT_KIND_UNSUPPORTED', 'sku')` and an ERROR row **with no apply operation** before the
variant-stock shortcut or product CREATE/UPDATE plan can be built. No filtered-away SKU may become
CREATE, and no geometry validation is needed to inspect SKU metadata.

The real commit/apply path rebuilds the current plan (`vendor-imports.service.ts:247–276`). Its
filter already skips ERROR rows while applying valid OK/WARNING rows in batches; keep this behavior.
A mixed-file test should invoke the real validation/commit/apply behavior, not bypass it by passing a
preconstructed applicable operation. Verify both product-SKU and variant-SKU unsupported matches,
valid OBJECT updates/creates, response counts/report and no operation against the rejected target.

Important precision: “no writes for an unsupported row” means no product/variant CREATE/UPDATE and
no operation for that target. `commit` legitimately claims the **import record** as IMPORTING before
rebuild, writes its completed mixed-row report, or restores VALIDATED when IMPORT_NOTHING is thrown
(`:215–240`). Do not make a zero-all-Prisma-writes assertion that accidentally bans this existing
bookkeeping or requires a new transaction model. An all-invalid file retains IMPORT_NOTHING and
existing retry/state semantics. Controlled rebuilt-plan fixtures must not be described as evidence
that a real persisted Product.kind changed despite03a's immutability trigger.

The TR/EN message should state that surface finishes are unsupported in this CSV flow, without
promising a future editor/importer exists. Prefix/field must be exactly
`vendorImport.issues.E_PRODUCT_KIND_UNSUPPORTED` / `sku`. No new DTO enum/code schema, mobile locale
or browser behavior is required.

## 4. Safe exceptions and verification closure

The named stock/CSV/campaign operations are OBJECT-specific. These remain intentionally all-kind:
global/tenant SKU and slug uniqueness, category reference/deletion protection, commercial entitlement
usage, and metadata-only activity/analytics/timelines. CSV **matching** is all-kind precisely so it
can reject a known unsupported commercial identity. Do not mechanically filter every product query.
No new stock-unit, pricing, campaign ranking, report-counter or geometry policy is authorised here.

After the retained-campaign contract/verification clarifications are recorded, this exact slice is
architect-approved for %46 implementation. Use focused unit/lint/typecheck/locale syntax and scoped
ordinary OBJECT stock/import/campaign API e2e after inspecting the actual test/setup scripts. No
schema reset, migration, seed, storage/server operation or inherited-environment global setup should
run automatically. Public OpenAPI/client parity remains unchanged. Keep controlled negative-fixture
limits explicit and require actual persisted wrong-kind matrix in the later admission part.

Independent code/API-security review, fixes and scoped evidence precede local commit. No push/PR/
deploy or claim that remaining03b3 admin/model boundaries or vendor material products are complete.
