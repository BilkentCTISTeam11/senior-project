# CV2-03b3c architect review — asset/model guards and promotion writers

Date: 2026-10-24. Reviewer: successor Codex Software Architect.
Reviewed `CV2-03b3c-assets-models.md` against the live five named API controllers, worker03b1 DB
promotion code and relevant schema/FK/claim helpers.

**Verdict: APPROVE THE c1/c2 STAGING DIRECTION; RECORD THE EXACT CLARIFICATIONS BELOW IN THE
CONCRETE EXTRACTED SPECS BEFORE DISPATCH.** Five API files contain several independent claim,
storage and retry protocols; separate guard work from lock alignment as proposed. No new owner
product decision is needed. Version-domain/variant allocation remains CV2-05, not a hidden extension
of the product-wide current-pointer change.

No app/spec/WIP edits, tests, DB/SSH/storage/network operation, server action, paid call, model change
or subagent delegation occurred. Only this report was written. Active03b3b/main asset work remains.

## 1. c1 needs the actionable failed-list selector, not a blanket cost-metric filter

`AdminCostsController.overview` selects FAILED asset rows ordered by updatedAt and **take20**, then
returns them as retryable UI actions (`admin-costs.controller.ts:97–128`; web `AdminCostsPage` uses
retryable to show Retry). This is not merely a passive commercial count.

Add `product.kind = OBJECT` to this **findMany before take20**. Do not fetch20 unsupported rows and
filter them afterwards. Existing monthly usage, queue group/counts, average processing and monetary
estimates may stay all-commercial metadata; document that their totals can legitimately differ from
the legacy actionable retry list. No new dashboard DTO/UI/filter or reporting policy is needed.

AdminAssets list/count and AdminModelRequests list/count similarly filter parent identity before
pagination. Rich dimension payloads narrow only fields actually selected/used (dimensions for list;
dimensions/anchor where declared geometry/comparison requires them). No new physical validation.

## 2. Tenant ordering, quota semantics and existing error contracts

- VendorAssets.owned and vendor model-request create preserve unscoped fetch → existing
  TenantService ownership/audit → kind rejection. Own unsupported roots use the existing generic
  not-found contract. Do not prefilter that fetch and suppress an actual cross-tenant audit.
- Vendor ModelRequest.one checks ownership of the **request** before checking its stored product
  association/kind. Keep minimal product summaries minimal; internally selected kind fields should
  not accidentally be advertised as a new surface-aware DTO.
- “Vendor model-request list/count is object-specific” means selectable/request rows and their
  paging/count contract. Its `quota()` monthly consumed-usage count is a separate entitlement measure
  (`vendor-model-requests.controller.ts:176–188`): preserve existing commercial quota semantics.
  Do not silently reduce historical used quota by filtering to OBJECT. A new create rejects a wrong
  kind before open-request/quota/photo/storage/request work, as the draft already says.
- Vendor nested asset polling deliberately returns BadRequest NOT_FOUND for a missing nested asset;
  makeCurrent uses ASSET_NOT_VALIDATED. Preserve those existing shapes rather than replacing all
  asset errors with a new uniform404. Root unsupported/foreign identity remains hidden as specified.
- Metadata/ownership/reject/status claims require identity, not dimensions. Upload/parametric/retry/
  delivery and rich comparison validate their required structural geometry **before** any write or
  storage effect that consumes it. No positivity/finite/new ACTIVE policy; unavailable historical
  OBJECT paths remain supported.

## 3. Atomic claims and zero-claim fallbacks must both see the supported association

A pre-read/GET guard is insufficient. c1 must constrain actual ModelRequest status UPDATE and Asset
approve/reject/retry claim by current OBJECT parent and the verified parent id where one was captured
for storage/job data. The claimed row lock then protects that authoritative association for the
transaction. Do not use a query that checks an unrelated supplied Product.kind independently of the
asset/request parent.

Freeze these zero-claim outcomes:

- Missing/unsupported parent, or a captured association that no longer matches, answers the route's
  existing not-found result with no audit/queue/current/request transition.
- The same supported, correctly associated OBJECT in an ineligible ordinary state keeps the existing
  claimLost409 (REQUEST_TRANSITION / ASSET_NOT_IN_REVIEW / ASSET_NOT_FAILED, as applicable).
- Fallback existence/status reads must use the same supported association scope, excluding only the
  expected state predicate used to distinguish conflict. A findUnique(id)-only fallback would leak an
  unsupported target as409 and undo the atomic guard's boundary.
- Normal claim/audit/request delivery stay transactional. Retry queue-failure compensation remains
  scoped to the verified asset/product tuple and existing pending-state condition; do not regress
  an unrelated/moved asset or redesign current retry policy.

A delivered asset/request is also a **same-parent tuple**, not just a matching deliveredAssetId:
admin approval currently updates ModelRequest by deliveredAssetId+IN_PROGRESS alone, and admin
request listing enriches deliveredAsset by id alone. In the c1 concrete spec require parent consistency
for any linked delivered-asset enrichment/previous-delivery inspection and automatic request completion.
An unrelated asset must not become a request's delivered model or cause another product's request to
be marked DELIVERED. No schema migration is needed here; later admission/version work still owns
actual association DB invariants.

Recommended fail-closed mutation policy: if a linked request/previous delivery exists but its parent
differs from the authoritative target, reject before committing the lifecycle decision using existing
not-found semantics; do not repair/delete links or silently complete the unrelated request. A safe
read enrichment may return no deliveredAsset rather than present unrelated target metadata. Define
and test this in c1 rather than leaving “tuple” to an id-only interpretation.

## 4. Storage preflight versus late race cleanup must be described honestly

Admin delivery currently writes a new raw object **before** its request-lock transaction and deletes
that new key when the transaction rejects (`admin-model-requests.controller.ts:180–221`). Keep initial
identity/geometry/association validation before this storage put, then revalidate the captured request
parent under the transaction lock before asset creation/request mutation.

Do not promise zero storage calls for a **late** concurrent tuple/status change if the design retains
staging-before-claim: a new staged key may already exist and must be deleted by the existing exact-key
compensation. Controlled initially unsupported/malformed targets must have zero put/queue/DB decision
writes; late race tests instead assert rollback and cleanup of only that operation's new key, and
report failed cleanup honestly. Do not delete an existing accepted object as compensation.

There is no need to hold a long DB transaction open around a50MB storage upload or invent a storage
transaction framework solely for this guard task. The existing staged-upload/claim/compensate protocol
can remain with the stated boundary and tuple revalidation. Version allocation remains unchanged and
must not be advertised as race-free by this part.

## 5. c2 needs product-first delivery locking too, because approval also locks requests

The product-first promotion approach is correct for vendor makeCurrent/admin approve versus the
existing worker: lock verified OBJECT product → lock/re-read asset+tuple → existing eligibility
claim → parent-scoped clear/set → audit/request completion → commit. Vendor rechecks VALIDATED and
admin rechecks ADMIN_REVIEW under lock; worker status policy stays unchanged.

One concrete mixed-path deadlock is otherwise overlooked:

1. Admin approve holds ProductP (then target asset) and attempts to update the linked ModelRequestR.
2. Existing admin deliver holds ModelRequestR first, then INSERTs an asset for ProductP. The FK check
   needs a parent-row key-share lock that conflicts with approve's FOR UPDATE product lock.
3. Approve waits for R; deliver waits for P. Worker-worker serialization alone cannot close this.

Therefore c2 must align **AdminModelRequests.deliver's claim transaction** to lock/revalidate the
verified OBJECT product **before** taking its request row lock/creating an asset. This controller is
already within the named lifecycle scope; it is a necessary small lock-order alignment, not new
version allocation or a new service layer. Then read/lock the request, revalidate captured product
association, and follow the existing delivery state/previous-delivery rules. Do not add a product lock
after the request lock. Any previous linked asset inspected under this protocol must belong to the
same already-locked product.

Document one order for paths that acquire multiple such resources. Identity-only request status
changes that do not subsequently wait on Product/Asset need not gain a broad locking framework.
Reject/removal paths that only clear their own asset flag are not promotions; do not overclaim a
single-current existence invariant across arbitrary deletion/rejection operations.

The c2 helper can be a small API-local transactional utility accepting the existing Prisma transaction
and an explicit product/asset tuple/eligibility policy. Do not import the worker's pg pool into API,
make worker depend on Prisma, or redesign pipeline algorithms. Actual row-lock protocol is shared
by contract, not necessarily by one cross-app runtime helper. Preserve product-wide default/history
behavior and exactly-one-current **after competing successful promotions**; version numbering and
variant-local/default current domains stay deferred to CV2-05.

## 6. Scope and meaningful evidence

The proposed two parts are appropriate after adding the above exact selectors/claim and lock-order
contracts:

- **c1:** all five API identity/tuple/rich-geometry guards, actionable failed selector, same-parent
  linked-request defense, existing status/not-found/compensation semantics and tests. Current-pointer
  cross-writer alignment remains explicitly pending. No full lifecycle-concurrency certification.
- **c2:** small API transaction helper plus vendor/admin promotion alignment and the necessary
  product-first admin-delivery transaction ordering. Actual bounded worker/vendor/admin promotion
  races, and delivery-vs-approval overlap, verify the lock order without real conversion/storage.

Controlled negatives must call real handlers with predicate-aware repositories and assert forbidden
storage/queue/quota/state/audit effects, permitting existing tenant audit. Synthetic wrong-kind rows
are not real admitted Surface evidence. Include ordinary OBJECT status-conflict/enqueue-compensation
regressions and data-shape preservation; no broad UI/native/full-workspace rerun.

c2's PostgreSQL proof must exercise the **actual API and worker code paths**, using valid distinct
OBJECT asset statuses, independent connections, committed unique fixtures and exact finally cleanup.
A stand-in generic SQL promotion run three times is not proof that the real controllers use the
protocol. Cover same-asset admin claim one-winner behavior, different-target successful promotions
leaving one current, mismatch with unchanged flags, linked-request same-parent completion and no
approval/delivery deadlock with bounded timeouts. Test adapters may replace queue/storage for these
transaction probes; state clearly that upload/conversion/HTTP auth were not executed by that check.

Inspect every concrete setup/config/script/target/cleanup before DB/storage writes. Retain only
catalogue e2e/public/Redis6/catalogue bucket, no reset/migration/seed/gate disable, existing dev/M8
services and main-owned asset WIP. Reusing admin-moderation.e2e requires the already noted exact
SCONCE snapshot/restore wrapper even when test-name selection skips its placement section.

After these clarifications are recorded, the extracted specs can proceed through normal%46
implementation and independent code/API-security review without a new owner product decision.
No Surface admission, accepted asset alteration, CV2-05 variant implementation, R2/live operation,
push/PR/deploy or additional paid model is authorised by this architectural review.
