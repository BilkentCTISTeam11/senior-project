# CV2-03b — Object-consumer boundaries before surface admission

ClickUp `z8tj1hpghm`, part of CV2-03. Base `210e884`. Status: architect-approved staging direction; extracted parts below.
This part implements the exact legacy consumer isolation mapped in
[the read-only inventory](CV2-03b-legacy-paths.md). It does **not** admit a SURFACE row, make object
dimensions nullable, create a surface route/profile, upload maps or change scene/cost/public UI.
All future admission remains blocked by 03a's `products_kind_admission` CHECK.

## 1. Why this boundary is a separate part

A future non-ACTIVE SURFACE with N/A dimensions would pass many current own/admin/worker/editor
paths. ACTIVE publication gating alone is insufficient: editorBatch intentionally hydrates inactive /
deleted furniture, and vendor model/import/stock paths normally work on drafts. Changing nullability
and admitting such a record before these paths are isolated would break legacy clients and geometry.

03b installs the code boundary while the DB gate remains closed. The next admission part must prove
these boundaries against real persisted surface drafts in API/DB tests before relaxing the gate.
No fixture is allowed to disable/drop that gate in this part. Negative wrong-kind boundary tests may
use controlled repository/owned-record fixtures; they are not accepted material products or a claim
that a SURFACE row can currently persist. Existing real OBJECT integration flows still run normally.

## 2. Shared object identity guard

Use a small kind-eligibility guard only where multiple real consumers need it. Metadata/ownership
checks OBJECT identity without new geometric/business validation. Separate structural geometry narrowing
at numeric serializers requires nonnull dimensions/anchor, with no new positive/finite policy and no
default/coercion to zero/one. Current fields are still nonnullable in storage,
but the explicit guard must support the later nullable input type without a redesign. Do not rename
scene-engine's unrelated rug/table/chair/solid ProductKind or AnchorType.SURFACE (object stacking).

Maintain tenant checking/audit ordering: establish ownership through the existing TenantService,
then answer existing NOT_FOUND semantics for an unsupported kind in a legacy own route. Never reveal
another vendor's row/kind through a new error distinction. Public by-id lookups silently omit wrong
kind like unknown ids. Keep inactive/deleted OBJECT historical rendering and all validated GLB versions.
Do not add ACTIVE filters to geometry paths that deliberately support unavailable historical objects.

## 3. Exact API/public boundaries

Paths/functions/line references are enumerated in CV2-03b-legacy-paths.md; that inventory is part of
this spec. Implement the following dispositions without unrelated visibility/auth/analytics fixes:

| File / entry | Required change |
| --- | --- |
| catalog/products.service.ts PUBLIC_WHERE/list | Add OBJECT to shared ids/count/facet predicate. |
| cardsByIds / detailBySlug / other-from-vendor | OBJECT lookup before limit/hydration; existing visibility preserved. |
| editorBatch / toEditorProduct / nested bundle members | OBJECT at root and nested geometric boundary; never hydrate wrong-kind geometry. Keep inactive/deleted objects. |
| catalog/categories.controller.ts tree product group | OBJECT count in the legacy category response; same canonical tree and room tags. |
| catalog/vendors-public.controller.ts profile/locations | OBJECT in product counts, category eligibility and pre-limit candidate ids. Unfiltered map still permits approved vendors without products. |
| catalog/home.service.ts PUBLIC_PRODUCT/publicCards | OBJECT before candidate limits and in final card pipeline; no BY_ROOM/config rewrite. |
| catalog/favorites.service.ts ids/add/list | Legacy ids/add are OBJECT-specific; list retains shared card pipeline. Exact favorite removal may remain kind-agnostic cleanup. |
| reviews/reviews.service.ts livePublicProduct / messaging.service.ts direct product inquiry | OBJECT eligibility in legacy product interactions. Recipient-only design attachment filtering stays unchanged. |

ACTIVE already hides nonactive surfaces here today; these predicates prevent a later publication
change silently widening the legacy contract. Documented public DTOs and generated OpenAPI stay
unchanged in this part; no `kind` write/query parameter is added to old APIs.

## 4. Exact vendor/admin mutation and geometry boundaries

| File / entry | Required change |
| --- | --- |
| catalog/vendor-products.controller.ts list/count/byStatus/owned | OBJECT consistently; owned kind check after existing ownership/audit; covers legacy edit/variants/gallery/activate/deactivate/remove. Create still defaults OBJECT. |
| assertBundleMembers and bundle hydration | Both parent and members OBJECT. Input uses existing BUNDLE_MEMBER_UNKNOWN for unsupported/foreign members. Malformed editorBatch bundle is omitted whole while other valid roots remain; geometric public detail returns NOT_FOUND before counters, own detail fails before nullable geometry. Never reduce members. |
| admin/admin-products.controller.ts detail/bulkReviewed/claimReview/takeDown/restore | OBJECT in reads and atomic claims/fallbacks, preserving existing bulk/404/concurrency behavior. A GET-only guard is insufficient. |
| admin/admin-product-moderation.service.ts base | OBJECT for every view, including any/taken_down; avoid later nullable-dimension risk arithmetic. Existing review-age `kind=new/update` is unrelated and remains. |
| admin/admin-placement.controller.ts overview | Geometric product counts/mismatch checks OBJECT-only. |
| vendor/vendor-stock.controller.ts list/update | OBJECT in product/variant parent reads and whole-request preflight before any bulk write. Existing404/non-disclosure and all-or-nothing behavior remain. |
| vendor/vendor-imports.service.ts plan/apply | Retain all-kind SKU lookup with kind metadata. Matched unsupported product/variant SKU becomes row ERROR via existing helper (`PRODUCT_KIND_UNSUPPORTED`, sku), not CREATE or update. Rebuilt apply plan retains rejection; no writes to rejected target. |
| vendor/vendor-campaigns.controller.ts ownProducts | Require OBJECT for legacy campaign relationships; maintain current publish/status checks. |

Add TR/EN `vendorImport.issues.E_PRODUCT_KIND_UNSUPPORTED` in web locales, explaining that surface
products are unsupported in this import flow, without promising a material editor before it exists.
No mobile locale change is needed for web vendor panels. Keep global slug/SKU uniqueness
checks across **all** commercial kinds; do not filter those lookups or category dependency/delete
guards. Commercial listing quotas remain commercial, not geometric. Metadata-only vendor/admin
activity/analytics may remain all-commercial as explicitly listed in the inventory.

## 5. Asset/model/worker boundaries

- assets/vendor-assets.controller.ts owned guard before storage/asset row/queue/current-version
  writes; model-request vendor create guards after ownership and before quota/photos/request writes.
  Legacy model-request list/detail relation selects are OBJECT-only.
- admin/admin-model-requests.controller.ts list/status/deliver uses OBJECT parent checks, including
  atomic status paths; reject before storage delivery/asset creation/queue. admin-assets list/detail/
  claims and admin-costs retry likewise guard the parent before claim/promotion/audit/queue.
- Worker has no API Prisma dependency. Add a small parameterized authoritative read join in db.ts:
  assetId → stored productId → products.kind. handleJob must require matching job.productId and
  OBJECT before dispatching processAsset/generateParametric, so mismatch/wrong kind/missing target
  cannot change asset status, fetch/write storage, produce geometry or promote current assets.
  This guard is outside branch catch paths that would mark an unrelated asset FAILED.
- promoteAsset additionally validates the asset/product tuple and OBJECT in its transaction before
  toggling other current flags; direct helpers cannot promote an asset under a supplied other id.
  Do not change worker conversion/validation/mobile derivative algorithms or job result contracts.
- Existing manual worker mobile/height-map backfills must select/join OBJECT parents or call the
  same validated boundary before any future write. Update the one-table db.ts comment accurately:
  the worker now reads product identity but still uses plain SQL, no new ORM/dependency.

No additional association triggers or migration are needed in 03b because all SURFACE persistence
is still blocked. The future admission spec must decide/enforce DB bundle/3D/model association
invariants together with real integration tests. Do not claim API checks are that future DB invariant.

## 6. Furniture scene/cost behavior

DesignsService.catalogFor collects furniture ids as today and must narrow to OBJECT before
geometricSize/ProductDims/one-unit pricing. Retain unavailable historical object support. A wrong
kind must not become a furniture quote. Filtering it from dimensions produces the existing engine
BLOCK UNKNOWN_PRODUCT; check retains its current dry-run validation response and save rejects before
persistence. This established behavior is sufficient here, with no new
scene schema, material reference, quantity or cost DTO. Save/check must perform no scene/version/
placement-counter write on that block. Direct same-kind legitimate object behavior stays unchanged.
Real material references, writer capability protection, room-aware m² estimates and both inquiry
snapshot readers are separate later parts under CV2-03, not implicit additions here.

## 7. Verification appropriate to the still-closed gate

- Focused unit behavior cases feed an owned unsupported-kind record into vendor/admin/model/stock/
  import/worker boundaries; assert NOT_FOUND/row-error/job rejection before mutation/storage/queue/
  quota calls. Cross-tenant ordering stays at existing boundary. Avoid tests that merely compare a
  query object or SQL string to implementation constants.
- CSV case must prove a matched wrong-kind SKU is an error with no apply, not a new OBJECT attempt;
  global duplicate SKU detection must remain unchanged. Exercise product and variant matches.
- Batch/bundle tests protect historical inactive/deleted OBJECT data and reject/omit wrong kind;
  a mixed malformed internal bundle must never yield partial accepted geometry.
- Worker test actual handleJob rejection observes zero update/fetch/put/promote calls; tuple mismatch
  must not mark another asset FAILED. Existing object pipeline tests retain behavior. A real-DB
  object asset/product mismatch read can verify the new parameterized join without any SURFACE row
  or gate relaxation, if a small isolated check fits existing conventions.
- Existing focused API e2e: ordinary catalog/editor batch/vendor product CRUD/bundle/CSV-stock/admin
  paths remain valid. Use only keyif_catalog_e2e/Redis6/catalogue bucket; inspect writing setup first.
  No migration/reset/seed is needed merely for these source guards; reuse valid isolated fixtures.
- API/worker lint/typecheck/unit + generated public OpenAPI/client parity. Run affected integration
  suites, not all browser/mobile/workspace checks, unless another change/failure warrants them.
- Independent Code Reviewer + API/security and worker-focused review of actual implementation; fix,
  verify then local commit. Keep no-publication guarantee. Full wrong-kind real API/DB matrix is a
  mandatory dependency of the next surface-admission part, not falsely certified by mocked cases.

## 8. Scope and dispatch gate

No schema/migration/nullable type, SURFACE creation/publication, surface profile/maps, FAL call,
asset-generation/import-data/A/C/D work, new paid endpoint or live mutation. Do not edit unrelated
object visibility defects discovered while adding the predicate. One canonical tree stays unchanged.

The independent architect approved three sequential parts: 03b1 worker target/promotion/backfills;
03b2 catalogue/shared geometry/own-bundle/scene boundaries; 03b3 ancillary stock/CSV/campaign/model/
admin lifecycle (split further if large). Full report: CV2-03b-architect-review.md. Each part has its
own reviewers/checks and the DB gate stays closed. It is not acceptable to
relax 03a's admission gate just to make a negative test fixture or claim finishes are complete.
