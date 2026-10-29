# CV2-03c — Surface admission and authoring

> **SUPERSEDED by [CV2-03r](CV2-03r-surface-rebase-on-main.md) (2026-10-28).** Main's PR #25 introduced `product_surface_specs` / `product_opening_specs` first, so the
> DDL and the surface routes of this document were replaced by one incremental migration (`20261027213000_surface_integrity_on_specs`) on those tables. Kept as history; the
> migration, the profile table and the `vendor|admin/surface-products` routes described here no longer exist.

ClickUp `z8tj1hpghm`; item 3 of [CV2-03](CV2-03-surface-products.md), following 03a and the complete
03b guard sequence through 03b3c2. Status: independent architect **APPROVE** after the four
clarifications recorded below; not implemented. Source verification: 2026-10-27,
HEAD `ca534b48f53ee65c8f2f931c02aaf37d7eb1a1f9`.
Other editor work is in progress; this spec neither owns nor changes it.

## 1. Outcome and release boundary

An approved vendor can explicitly create a **nonpublic SURFACE metadata draft**, read/edit it through
a separate contract, and remove it. An authorised admin can inspect and acknowledge the exact draft
metadata version. N/A geometry is stored as null and appears only in the new surface DTOs. Every old
object endpoint retains its existing numeric contract and unsupported-kind behaviour.

03c admits DRAFT and soft-deleted SURFACE rows, **never ACTIVE or INACTIVE**. Metadata acknowledgement
does not publish or certify appearance, licences, render readiness, accepted assets or procurement
pricing. There is no activation endpoint, public surface list, gallery/map upload or placement UI.
The DB publication constraint remains effective even if an internal writer bypasses HTTP.

This is deliberately metadata authoring, not complete material authoring. Targets and normalised TRY/m²
commercial data are editable now. Solid colour, roughness, repeat dimensions, maps, immutable appearances,
licence/provenance and gallery authoring receive the separate 03d contract. Surface variants are
temporarily inadmissible until that contract chooses their authoritative appearance mapping; this is
not a permanent decision against product families. No final asset manifest is required for 03c.

The new migration, explicit routes, generated client, association invariants and persisted-draft
integration matrix are one release unit. No cherry-pick that only drops `products_kind_admission`.
03b was verified with synthetic wrong-kind records while admission was closed; those tests alone do
not authorise opening the gate. Admission remains closed until every matrix row in §6 passes.

## 2. Verified current foundations

These are existing symbols, not proposed implementation:

| Current source | Verified contract / implication |
| --- | --- |
| `apps/api/prisma/schema.prisma`: `ProductKind`, `Product`, `ProductStatus`, `BundleMember`, `ProductVariant`, `Asset3D`, `ModelRequest` | OBJECT/SURFACE enum exists; dimensions, `anchorType`, `fixtureType` are required. Status already has DRAFT/ACTIVE/INACTIVE/DELETED. No surface profile exists. |
| `apps/api/prisma/migrations/20261023080000_product_kind_foundation/migration.sql` | `products_kind_admission` rejects every SURFACE; `products_kind_immutable` / `products_kind_immutable_trg` reject kind changes. Keep immutability. |
| `apps/api/src/catalog/object-product.ts`: `isObjectProduct`, `hasRequiredDimensions`, `hasRequiredGeometry` | Explicit identity and structural numeric narrowing; no invented 0/1 sizes and no implicit positivity policy. |
| `apps/api/src/catalog/vendor-products.controller.ts`: `create`, `update`, `owned`, `activate`, `assertLeafCategory`, `assertSkuFree`, `withFreshSlug`, `serialize` | Old form is OBJECT-only. Create requires approved vendor; draft editing uses tenant guards. Existing leaf helper does not establish active surface ancestry. SKU/slug checks are all-kind. Do not reuse its row-spread serializer for surfaces. |
| `apps/api/src/catalog/dto/vendor-product.dto.ts`: `CreateProductDto`, `UpdateProductDto`, `VariantInputDto` | Old dimensions are numeric; no kind opt-in. Keep these DTOs unchanged. |
| `apps/api/src/admin/admin-products.controller.ts`: `detail`, `bulkReviewed`, `claimReview`, `takeDown`, `restore`; `admin-product-moderation.service.ts`: `base`, `checks`, `PRODUCT_CHECKS` | Legacy admin reads and atomic decisions are OBJECT-only. Existing review-age `kind=new/update` is unrelated. Object risk evaluates dimensions/placement and must not receive null geometry. |
| `apps/api/prisma/migrations/20261003180000_moderation_placement_proxy_meshes/migration.sql`: `products_content_touch`, `product_images_content_touch` | Content version uses a fixed scalar comparison; a new child profile needs its own parent-version trigger. Counters/review bookkeeping are not content. |
| `apps/api/src/tenancy/tenant.guard.ts`: `VendorScoped`, `TenantGuard`; `tenancy/tenant.service.ts`: `TenantService.assertOwned` | Live membership/status checks; rejected/suspended vendors are read-only under draft access; foreign access keeps existing audit/non-disclosure order. |
| `apps/api/src/admin/admin-access.ts`: `AdminAreas`, `adminMay`; `apps/api/src/audit/audit.service.ts`: `AuditService.record` | Existing admin area/read-only rules and transactional append-only decision audit can be reused. |
| `apps/api/src/main.ts`: `ValidationPipe` | Whitelist + forbid unknown properties + implicit conversion; new DTO tests must exercise this exact transformation, not only direct method calls. |
| `packages/scene-schema/src/index.ts`: `MaterialRefSchema`, `SceneDocumentSchema`, `PlacedItemSchema` | MaterialRef remains key-only. AnchorType.SURFACE is object stacking. No schema version, stored scene field, material reference or writer capability change in 03c. |

Read together: [umbrella architecture A1–A8](CV2-03-architect-review.md),
[03a](CV2-03a-kind-foundation.md), [03a fixes](CV2-03a-review-fixes.md),
[03b](CV2-03b-object-boundaries.md), [path inventory](CV2-03b-legacy-paths.md),
[03b1](CV2-03b1-worker-identity.md), [03b1 fixes](CV2-03b1-review-fixes.md),
[03b2](CV2-03b2-catalog-boundaries.md), [03b2 fixes](CV2-03b2-review-fixes.md),
[03b3a](CV2-03b3a-vendor-operations.md), [03b3b](CV2-03b3b-admin-products.md),
[03b3c umbrella](CV2-03b3c-assets-models.md), [03b3c1](CV2-03b3c1-api-guards.md),
[03b3c1 fixes](CV2-03b3c1-review-fixes.md), [03b3c2](CV2-03b3c2-promotion-locks.md),
[03b3c2 fixes](CV2-03b3c2-review-fixes.md). Historical source references in those documents are not
current line-number guarantees. The named functions above and matrix below were checked against code.

## 3. Storage and migration contract

### 3.1 Minimal profile and N/A fields

All names in this subsection marked new are proposed, not existing symbols.

- New Prisma enum `SurfaceTarget { FLOOR WALL CEILING }`, distinct from `AnchorType`.
- New `ProductSurfaceProfile`, mapped to `product_surface_profiles`: `productId` text primary key/FK
  to Product with cascade deletion, and required `targets SurfaceTarget[]`. New optional Prisma
  `Product.surfaceProfile` relation. Exactly one profile is required for each SURFACE at transaction
  commit, and no OBJECT may have one. No mutable appearance/version/map fields are hidden in this table.
- Targets are a nonempty unique subset of the three enum members, without null elements; the array
  column itself has an explicit SQL NOT NULL constraint. Persist in
  canonical FLOOR/WALL/CEILING order; reject duplicate input rather than silently deduplicating it.
  SQL check `surface_profile_targets_valid` must also reject empty, duplicate and NULL-element arrays.
- Make `Product.width`, `depth`, `height`, `anchorType`, `fixtureType` nullable in Prisma/storage.
  Keep existing OBJECT defaults FLOOR/NONE; surface creation explicitly supplies null to all five.
  A new `products_kind_shape` CHECK explicitly requires all five nonnull for OBJECT, positive finite
  dimensions, and all five null plus `isBundle=false` for SURFACE. Do not rely on CHECK's NULL result
  passing: use explicit IS NOT NULL/IS NULL branches. PostgreSQL float NaN/+Infinity/-Infinity must
  fail the OBJECT numeric branch. Do not add the form's 20 m maximum as a new global DB limit.
- SURFACE `stock`, `minStock`, `leadTimeDays` are null in this slice: pack/unit inventory is not area
  inventory. Existing OBJECT values and legacy DTOs remain unchanged. Price remains the existing
  Decimal(12,2); no column rename or conversion. SURFACE requires finite nonnegative price and TRY.
  The new contract returns `priceUnit: 'SQUARE_METRE'` derived from immutable kind; there is no mutable
  unit column or implicit can/roll/pack conversion. Objects keep per-item semantics.
- New `products_surface_publication_closed` CHECK permits SURFACE only when either
  `status=DRAFT AND deleted_at IS NULL` or `status=DELETED AND deleted_at IS NOT NULL`.
  Also enforce the SURFACE currency/inventory restrictions in a named `products_surface_commercial`
  CHECK. Keep both checks for soft-deleted rows; deletion is not a bypass for malformed geometry.

### 3.2 Authoritative associations and versions

New SQL triggers reject INSERT and parent-reassignment UPDATE on `assets_3d`, `model_requests`,
`product_variants` unless their referenced product is OBJECT; on `bundle_members`, both parent and
member must be OBJECT. Use named constraints/errors with SQLSTATE 23514, e.g.
`assets_3d_object_parent`, `model_requests_object_parent`, `product_variants_object_parent`,
`bundle_members_object_parents`. Missing parents retain FK failure semantics. Kind is immutable, so
these checks need no new product-first locks on ordinary child updates; do not introduce a child→parent
lock inversion into the reviewed 03b3c2 promotion paths. No worker algorithm/promotion rewrite.

New profile kind/required-association constraint triggers check both Product and profile writes,
DEFERRABLE INITIALLY DEFERRED, including profile deletion/reparenting. At commit, a surviving SURFACE
must have its profile and a surviving OBJECT must have none. Parent hard deletion may cascade normally.
Profile parent identity is immutable after insertion; no move operation exists. All authoring writes
lock Product first and then its profile; no storage/network operation occurs under these locks.
An immediate profile BEFORE DELETE guard refuses deletion while its Product still exists, even if a
replacement profile would be inserted before commit. Parent hard-delete cascading is permitted only
when that parent no longer exists. This closes DELETE+INSERT replacement without revision invalidation;
test both replacement refusal and legitimate cascade, rather than relying only on the deferred check.

New `surface_profile_content_touch` AFTER UPDATE trigger bumps parent `content_version` and
`content_updated_at` only when targets actually differ. Initial profile INSERT shares the newly
created Product's initial version 1; it must not manufacture a second edit. DELETE of the required
profile alone cannot commit. No-op targets, reads, counters and moderation must not bump the version.
Extend `products_content_touch` only with a SURFACE-specific SKU comparison (SKU is editable metadata
in this contract); retain every existing OBJECT comparison/behaviour. Price/category/name/description/
brand/status are already tracked. A transaction changing Product and targets may bump twice; the
contract promises monotonic invalidation, not exactly one increment per HTTP request.

### 3.3 Safe gate replacement

Add one new migration directory with a fresh implementation-time timestamp and suffix
`surface_draft_admission`; never edit 03a's applied SQL/checksum. Run the following as one transactional
DDL change with bounded lock/statement timeouts:

1. Verify expected kind enum, closed gate and immutability trigger. Read-only preflight must find no
   unexpected SURFACE, nonpositive/nonfinite OBJECT dimensions or broken associations. A stricter
   positivity check is a deliberate strengthening beyond 03b's structural helper: if historical rows
   violate it, STOP and report counts/ids for a separately reviewed repair; do not silently coerce,
   delete, reinterpret or backfill them. Repeat the decisive checks under the migration locks.
2. Create enum/profile, conditional checks, association and content triggers; drop only the five
   unconditional NOT NULL requirements replaced by `products_kind_shape`.
3. Drop `products_kind_admission` only after the replacement constraints exist in the same transaction.
   Validate all constraints before commit; no externally visible unconstrained interval.
4. Preserve all existing rows, timestamps, content/moderation versions, sizes, ids and relationships.
   No seed, taxonomy rewrite, existing product conversion, image processing or accepted-content import.

Only a reviewed local catalogue migration/test execution may follow implementation. This document
does not run or authorise live DDL/data writes. Live migration needs a manual backup and the owner's
explicit go; unrelated seed-track permissions are not inherited. Do not run migrate dev/reset, drop
schema, disable triggers or install a temporary permissive admission gate for tests.

Rollback is fail-closed operationally: disable new authoring routes and retain publication/legacy
guards. Do not reinstall OBJECT-only admission or NOT NULL columns while surface drafts exist.
A schema/data rollback requires a separately reviewed preservation plan, not deletion of drafts.

## 4. Explicit HTTP authoring contract

Paths below use the existing API prefix configured by `apps/api/src/openapi.ts`; table paths are
controller-relative. New DTOs are separate classes, not PartialType(CreateProductDto).

| New route | Proposed handler | Contract |
| --- | --- | --- |
| `POST vendor/surface-products` | `VendorSurfaceProductsController.create` | Approved vendor only; creates Product+profile atomically; 201 surface detail. |
| `GET vendor/surface-products` | `list` | Own undeleted SURFACE only; page 1+, pageSize 1–100 default30; items/total/page/pageSize with consistent pre-pagination predicate. |
| `GET vendor/surface-products/:id` | `detail` | Own undeleted SURFACE detail, generic 404 otherwise. |
| `PATCH vendor/surface-products/:id` | `update` | Conditional metadata edit; current token required; 200 new detail. |
| `DELETE vendor/surface-products/:id` | `remove` | Conditional soft deletion; 204; no image/storage removal or restoration route. |
| `GET admin/surface-products` | `AdminSurfaceProductsController.list` | Undeleted SURFACE metadata queue; `reviewState=all\|pending\|reviewed`, optional vendorId UUID, same pagination; no ACTIVE queue requirement. |
| `GET admin/surface-products/:id` | `detail` | Explicit surface detail + admin review metadata; no signed model preview. |
| `POST admin/surface-products/:id/reviewed` | `reviewed` | Records inspection of exactly the supplied version; does not change status or publish. |

New DTO names: `CreateSurfaceProductDto`, `UpdateSurfaceProductDto`, `SurfaceProductQueryDto`,
`AdminSurfaceProductQueryDto`, `ReviewSurfaceProductDto`, `SurfaceProductResponseDto`,
`SurfaceProductPageResponseDto`, `AdminSurfaceProductResponseDto`, `AdminSurfaceProductPageResponseDto`.
Document all responses with Swagger decorators; no raw Prisma spread.

Create requires `name` (trimmed 2–140 chars), `categoryId` UUID, `price` (JSON number, 0–10,000,000,
finite, at most two decimal places), `currency:'TRY'`, `priceUnit:'SQUARE_METRE'`, and `targets`.
The explicit unit acknowledgement prevents accidental acceptance of an unlabeled pack price; it
cannot prove a vendor's commercial assertion is truthful. Optional `description` ≤4000, `brand` ≤120,
`sku` ≤64; empty trimmed optional strings store the existing empty description / null brand and SKU.
Patch permits only these editable commercial fields and targets; currency/unit must match if supplied.
At least one editable property is required. Null is rejected rather than treated as omitted; empty
string clears description/brand/SKU. Unknown fields, kind/status/vendorId, geometry (even null),
variants, bundles, stock, external URLs, images, map keys, appearance, content/moderation fields and
HTML/executable payload contracts are not accepted. Text remains bounded plain vendor content.
Implicit conversion must not turn null/false/empty-string into price 0, or strings into target arrays;
validate original JSON types using explicit transforms/validators under the real global pipe.

Response projection: id, slug, kind= SURFACE, name, description, vendorId, category `{id,slug,name}`,
price as number, currency=TRY, priceUnit=SQUARE_METRE, brand, sku, status=DRAFT,
width/depth/height/anchorType/fixtureType=null, isBundle=false, targets, createdAt, updatedAt,
`revision` (current integer contentVersion), and readiness from §5. No object model, variants,
private storage keys, admin actor or raw searchVector. Admin detail additionally returns
moderatedVersion/moderatedAt/moderatedById and reviewPending; vendor sees only revision and the
metadata-reviewed boolean. Deleted drafts are excluded from list/detail; DELETE returns no detail.

PATCH/DELETE require `X-Surface-Revision: <revision>` (one unquoted positive integer; no wildcard,
list, whitespace padding or coerced boolean). Missing/malformed header: 400 `SURFACE_REVISION_REQUIRED`;
stale: 409 `SURFACE_REVISION_CONFLICT`. This is a content-edit token, not an HTTP ETag or cache
validator: review metadata, updatedAt and external category/account readiness can change independently
of contentVersion. The response body's revision supplies the next write token. Under a transaction,
lock Product, recheck id/vendor/kind/deleted state and revision, then profile; mutate and read the
final revision after triggers. No-op canonical edits retain revision. Admin reviewed requires
`expectedRevision` in its body (positive integer) and optional trimmed note ≤2000; same lock/recheck,
409 stale or `SURFACE_ALREADY_REVIEWED` for an already acknowledged version. One concurrent decision
wins. Review fields and `AuditService.record` action `surface_product.metadata_review` commit together.
Audit metadata includes vendorId, revision and `scope:'metadata_only'`; no email or notification is
sent in this slice. Review is an acknowledgement, not an approval workflow or licence validation.
Read Product, profile, revision, review fields and readiness inputs in one coherent database snapshot
(single SQL projection, or a read-only REPEATABLE READ transaction). Paginated items/total use the
same snapshot. Do not read a revision and targets in separate READ COMMITTED statements that can
straddle an edit; an admin must never acknowledge a revision paired with unseen content. Write
transactions retain parent-first locks and return a coherent final projection. A concurrent
read/edit test must demonstrate entirely old or entirely new content+revision, never a mixture.

Vendor controller uses `@Roles(Role.VENDOR_USER)` and `@VendorScoped({access:'draft'})`, with create
overridden to approved, matching current product policy. By-id lookup is unscoped first, then
`TenantService.assertOwned`, then SURFACE identity; foreign attempts keep existing audit and 404.
Admin uses `@Roles(Role.ADMIN)` / `@AdminAreas('catalog','moderation')`; ANALYST remains read-only.
Do not widen old vendor/admin controllers or let an admin forge vendor membership to create a draft.

New `assertSurfaceLeafCategory` follows actual Category parent ids to `yuzey-malzemeleri`, requires
the selected node and ancestors ACTIVE and selected node a leaf. Allow admin-added descendants;
do not hard-code only the four current leaf slugs or infer targets from product/category names.
Reject missing/nonleaf/outside/hidden ancestry with 400 `SURFACE_CATEGORY_INVALID`; detect cycles.
Evaluate ancestry/status/leaf eligibility in one SQL statement snapshot inside the authoring
transaction. Do not acquire category locks after the Product lock: existing
`products_reindex_by_category` / `categories_reindex_products_trg` in
`apps/api/prisma/migrations/20260910150000_search_and_geo/migration.sql` takes the reverse order on
category rename. Eligibility means valid at that validation snapshot; a concurrent or later category
hide/move/add-child may invalidate readiness without invalidating draft persistence. This is acceptable
for unpublished metadata and must be covered by a concurrent category-change test:
existing drafts remain readable/editable in other fields, readiness becomes false, and a new category
selection must pass. Missing canonical root fails closed; no automatic seed/rename repair.
Use existing all-kind global slug uniqueness/retry and vendor SKU uniqueness semantics, including
`isSkuConflict` from `apps/api/src/vendor/sku.ts`. Same SKU across OBJECT/SURFACE is not free.

## 5. Conditional readiness and moderation

New pure `surfaceDraftReadiness` derives explicit boolean checks from projected metadata, category
ancestry and account status. `checks` contains `category`, `targets`, `price`; `metadataReady` is their
conjunction. Name/type/length constraints are admission validation, not an extra object risk score.
`metadataReviewed` means moderatedVersion equals contentVersion, independent of current readiness.
`reviewPending` is its inverse. An admin may acknowledge an incomplete draft; the response must still
show failed checks. A category/vendor change is not a product content edit and does not rewrite
versions: reevaluate category validity and `vendorApproved` on every read instead.

Return `vendorApproved` separately; `publicationReady:false` always, with ordered blockers
`SURFACE_PUBLICATION_CLOSED`, `SURFACE_APPEARANCE_DEFERRED`, plus `SURFACE_METADATA_INCOMPLETE` and
`VENDOR_NOT_APPROVED` when applicable. Existing object dimensions/placement/GLB checks are
**not applicable**, not failing nullable booleans. Do not feed surface rows into legacy PRODUCT_CHECKS,
SQL failed-count arithmetic or claim that metadataReady means ready to render/publish.

03d must extend readiness for solid paint versus textured finishes, repeats, trusted maps and licence
provenance, along with transactional version invalidation for every newly editable content relation.
Gallery-photo readiness is also deferred here; no global policy is changed from current vendor
activation ≥1 image, object moderation MIN_IMAGES=3, or the separately agreed import photo gates.
The final publish gate belongs after 03d/03e/03f contracts and accepted content, not this metadata review.

## 6. Persisted-draft integration matrix (release-blocking)

Use real PostgreSQL SURFACE fixtures admitted by the real new migration, including ordinary draft,
reviewed-then-edited draft, soft-deleted draft, second-tenant draft and a NULL-geometry draft sharing a
category/vendor with OBJECT controls. No fake nullable OBJECT or disabled constraint. Keep synthetic
unreachable corrupt-association tests from 03b separately labelled; SQL now prevents creating those
rows. New tests must call real handlers/services with real Prisma, plus HTTP tests for auth/pipes.
Recording storage/queue/mail adapters prove no external effects; this is not real storage validation.

| Boundary and existing code entry | Persisted fixture expectation / side-effect assertion |
| --- | --- |
| New surface create/list/detail/update/remove and admin review | Real profile/null fields, correct counts, unit and response projection; tenant/status/role guards; stale tokens, no-op, edit-after-review, concurrent review/edit/delete, exact cleanup. |
| `ProductsService.list`, `cardsByIds`, `editorBatch`, `detailBySlug`, `toEditorProduct` in `catalog/products.service.ts` | Surface omitted/404 even by known id; mixed batch keeps valid OBJECTs and historical inactive/deleted OBJECT versions. No view/interaction increment for rejected detail; object sizes remain numbers. |
| `CategoriesController.tree`; `VendorsPublicController.profile`, `locations`; `HomeService.live`, `publicCards`; `FavoritesService.ids`, `add`, `list` | No surface ids, candidates, counts/facets or cards; ordinary vendor without public products retains existing map behaviour. Favorite remove remains exact cleanup. |
| `VendorProductsController.list`, `owned`, `update`, `activate`, `deactivate`, `remove`, gallery handlers and `assertBundleMembers` | Owned surface returns existing NOT_FOUND before writes/storage/quota; foreign audit preserved. Mixed bundle members reject whole change; old create with kind/nullable geometry rejects at DTO. Legacy counts remain OBJECT-only. |
| `AdminProductsController.detail`, `bulkReviewed`, `claimReview`, `takeDown`, `restore`; `AdminProductModerationService.base`; `AdminPlacementController.overview` | No nullable surface arithmetic/preview; individual decisions 404 with no decision audit/mail; bulk skips surface, reviews valid sibling; object placement counts and zero-product category rules preserved. |
| `VendorStockController.list`, `update` in `vendor/vendor-stock.controller.ts` | Surface absent from stock; mixed bulk rejects whole request before any target write. |
| `VendorImportsService.validate`, `commit`, `plan`, `apply` in `vendor/vendor-imports.service.ts` | Matched surface product SKU gives E_PRODUCT_KIND_UNSUPPORTED, never CREATE; mixed valid rows keep existing partial-apply/report behaviour. Surface variant SKU test stays synthetic because variant association is now forbidden. |
| `VendorCampaignsController.ownProducts`, `publish`, `present` in `vendor/vendor-campaigns.controller.ts` | New surface membership rejected; no partial membership write; repair/STORE_PROMO clearing and object publish semantics preserved. Defensive retained association tests remain separately identified. |
| `VendorAssetsController.owned`, `upload`, `parametric`, `makeCurrent`, `setPlacement`; `VendorModelRequestsController.create`, `list`, `one` | Known surface product denied before put/photo fetch/quota/request/asset/queue changes, including newer recess metadata edits. No surface asset/request can be inserted via SQL. Use nonexistent child id under real surface for nested rejection; do not fabricate forbidden persisted children. |
| `AdminAssetsController.list`, `detail`, `approve`, `reject`, `setPlacement`; `AdminModelRequestsController.list`, `update` (status route), `deliver`; `AdminCostsController.overview` (failed selector), `retry` | Association inserts/reparents reject in DB; lists exclude surfaces; real OBJECT controls preserve claims/404-vs409/cleanup. Keep controlled-repository wrong-kind tests for child states that cannot legally persist, including newer recess metadata decisions. |
| `apps/worker/src/db.ts`: `assertObjectAssetTarget`, `promoteAsset`; `pipeline.ts`: `handleJob`; `mobile-backfill.ts`, `height-map-backfill.ts` selectors | Real OBJECT asset id + real SURFACE product id fails tuple lookup/promotion/job before asset status/storage/flags; do not mark other asset FAILED. Backfill selectors remain OBJECT-only; do not execute actual backfills. Preserve product→asset→request promotion order. |
| `DesignsService.catalogFor`, `check`, `save` in `rooms/designs.service.ts`; `MessagingService.designAttachment`, direct product inquiry in `messaging/messaging.service.ts`; `ReviewsService.livePublicProduct` | Surface in scene.items gives existing BLOCK UNKNOWN_PRODUCT; check remains dry-run, save leaves scene/version/events/count unchanged; no per-item quote or direct inquiry/review for surface. Existing recipient-only object snapshots unchanged. |
| Safe all-commercial exceptions | SKU/slug uniqueness, category reference/deletion guards, entitlement commercial counts, `VendorAnalyticsController` metadata, `AdminVendorInsightsService` timeline remain all-kind. Verify no geometry DTO leaks; do not mechanically add OBJECT everywhere. |
| Residual source checks: `AdminHomeController.list`, `AdminProxyMeshesController.list`, `VendorInboxService` in `messaging/vendor-inbox.service.ts` (snapshot enrichment) | Home admin metadata may include draft id/name with live=false, public resolution omits it; proxy usage counts ACTIVE only and therefore cannot count a surface under the DB gate; inbox recipient-filtered historical object snapshots remain unchanged and no new surface snapshot can be created. These are explicit bounded exceptions, not surface-publication readiness. |

SQL negatives additionally cover OBJECT→SURFACE and reverse changes, same-kind no-op, invalid targets,
missing/OBJECT profile, profile deletion/reparent and DELETE+INSERT replacement, legitimate parent
hard-delete cascade, each forbidden association INSERT and FK reassignment,
SURFACE ACTIVE/INACTIVE, fake dimensions/default FLOOR/NONE, nonnull stock, and invalid OBJECT geometry.
Use separate transactions/savepoints so one 23514 does not abort subsequent evidence accidentally.
Assert specific constraint and persisted-state preservation, not just any exception.

## 7. Exact implementation ownership (future work)

**New files/symbols proposed by this spec:**

- `apps/api/src/catalog/surface-products.service.ts`: `SurfaceProductsService` with explicit
  projections, `ownedSurface`, `assertSurfaceLeafCategory`, transaction/CAS authoring and admin queries.
- `apps/api/src/catalog/surface-readiness.ts`: pure `surfaceDraftReadiness`.
- `apps/api/src/catalog/vendor-surface-products.controller.ts`: `VendorSurfaceProductsController`.
- `apps/api/src/catalog/dto/surface-product.dto.ts` and `surface-product.response.ts`: DTOs in §4.
- `apps/api/src/admin/admin-surface-products.controller.ts`: `AdminSurfaceProductsController`.
- Fresh `apps/api/prisma/migrations/<timestamp>_surface_draft_admission/migration.sql` as §3;
  focused `surface-products.spec.ts` / `surface-readiness.spec.ts` beside their sources;
  `apps/api/test/surface-admission.db-check.ts`, `apps/api/vitest.surface-admission.config.ts`, and
  `apps/api/test/surface-authoring.e2e.ts` for isolated persisted and HTTP cases.
- `docs/tasks/catalog/CV2-03c-validation.md` records implementation evidence later.

**Existing production files allowed when implementation is authorised:**

- `apps/api/prisma/schema.prisma`: only §3 schema plus accurate kind/nullability comments.
- `apps/api/src/catalog/catalog.module.ts`: register new controller/providers and export the new
  service for `AdminModule`; `apps/api/src/admin/admin.module.ts`: register explicit admin controller.
- `apps/api/src/catalog/object-product.ts` and existing API serializers enumerated in §6: only
  narrow nullable Prisma types behind the established OBJECT guard if compilation reveals a gap.
  Never fix a type error with `Number(null)`, `!`, fake defaults or weaker legacy DTO types.
  A new semantic consumer change needs an explicit reviewed addition to this spec, not opportunism.
- Existing `VendorProductsController` uniqueness helpers may be extracted into a small catalog-local
  helper only if shared by actual new callers, preserving existing OBJECT behaviour; no form/gallery
  controller rewrite. Existing worker sources need no feature changes.
- `packages/api-client/openapi.json`, `packages/api-client/src/schema.d.ts`: generated additive routes
  and DTOs only, using existing `openapi:export` and `generate` scripts. Legacy schemas stay unchanged.
- Existing focused tests/DB configs whose **closed-admission prerequisite** is now historical must
  remain truthful: 03a first-deployment checks apply to a pre-admission migration snapshot; current
  guard/promotion tests check the replacement constraints. Do not silently skip legacy safety cases
  or rerun an old migration over the current DB. Review config changes before any execution.

No changes to `apps/web/src/editor`, any other UI/mobile code, `packages/scene-schema`,
`packages/scene-engine`, `docs/tasks/catalog/CV2-03-assets-handoff.md`, or
`docs/tasks/catalog/assets/`. This drafting task writes only this document. Subsequent implementation
must preserve concurrently edited files and recheck HEAD/source names before starting.

## 8. Acceptance evidence and local execution safety

1. DTO tests use the actual global pipe configuration: missing/unknown/null/type-coerced fields,
   limits, decimal precision, duplicate/empty/invalid targets, immutable fields, header/body tokens.
   Old object payloads/results remain numeric and valid; new contract contains no model/map URLs.
2. Test readiness/category ancestry independently: hidden root/ancestor, nonleaf, moved category,
   cycle, newly added valid descendant, fixed unit, both vendor account states. No category-name
   heuristics or global placement-rule changes.
3. Actual PostgreSQL first migration and repeat verification preserve existing row fingerprints and
   applied history. New constraints reject each §6 SQL negative; real draft creation succeeds.
   Repeat verification never reapplies DDL or claims a new first-deployment preservation baseline.
4. Execute the complete persisted matrix, with explicit counts/results per row. No surface nulls
   enter a declared object response; forged scene refs cannot change persisted scene/cost state.
   Synthetic-only association evidence cannot replace real DB rejection evidence.
5. Concurrent edits/review/delete use separate connections and bounded locks. Old revision loses
   without writes/audit; no-op preserves version; real target/scalar changes invalidate review.
   Verify product-first order and retained worker/vendor/admin promotion regressions.
6. Unit/lint/typecheck scoped to changed API code; Prisma generate and API build; additive OpenAPI
   export + client generate/typecheck, with a reviewed diff proving unchanged legacy contracts.
   Run existing relevant API/worker guard tests. No editor/browser/mobile tests are justified by
   metadata-only authoring unless a concrete unexpected consumer change expands reviewed scope.

The implementation runner must be reviewed before it writes anything: force local host/5432,
`keyif_catalog_e2e`/public, clear URL options/hash, check actual database/schema on every pool, use an
explicit reviewed-run flag and a minimal environment, and reject unexpected pending/failed migrations.
Do not import a worker config or app before forcing test configuration. Only the new reviewed migration
may persist; unique fixture ids are removed in exact child→parent order in finally, including partial
setup and decision audits through the existing controlled audit-maintenance mechanism. Verify removal
and unrelated data fingerprints. No broad deletion, reset/seed or constraint disabling.

Prefer a bounded Nest/Prisma harness without AppModule side effects; HTTP auth coverage may use a
dedicated test application after review. If it needs Redis/bucket, only Redis6 and keyif-catalog with
no real object writes; preserve existing dev CORS. No ai-server, fal, external network, shared service
restart, R2 or live database. This spec review ran no application tests or DB operations.

Independent architect review of this spec, then code/API-security review of implementation and runner,
fixes and exact validation evidence are required before admission is considered complete. No commit
is performed by this docs-only task.

## 9. Risks, deferred contracts and owner decisions

- Nullable Prisma fields widen generated types globally. Explicit guards and real persisted negative
  tests are mandatory; publication filtering alone does not protect editorBatch/own/admin drafts.
- New positive-finite DB enforcement can expose bad old rows. Fail the migration without repair;
  obtain a bounded repair plan if that actually happens. No claim about current live data is made.
- Profile/content triggers can cause deadlocks if implemented with child-first updates. Keep
  parent-first authoring and unchanged object promotion order, add no category-lock inversion, and
  exercise concurrency. Category validity is intentionally a fresh readiness check, not a permanent invariant.
- A metadata review can be mistaken for publish approval. Separate response booleans, action name and
  permanent 03c publication blocker make that distinction part of the API contract.
- Rollback to a pre-03b app is unsafe after real nullable drafts. Retain compatible guarded code and
  DB constraints; document a preservation plan before any future deployment rollback.

**03d:** immutable appearance/map/gallery lifecycle, solid/textured readiness, provenance/licence,
variant tuple decision and retention/revocation. **03e:** scene references/writer capability, room area,
cost-line units/totals and both inquiry readers. **03f:** vendor/admin/editor/public/native UX and
accepted content. All remain separate reviewed parts; 03c does not imply their completion.

**Blocking owner questions: none for this draft.** TRY/m² material-only pricing and plan-area scope
were already decided. Temporary no-variant/no-gallery metadata admission avoids settling future
family/retention choices early. Those decisions become blocking in 03d before its implementation;
an actual failing data preflight or a request to publish/live-migrate would be surfaced separately.

## 10. Independent architecture disposition

Independent `surface_spec_architect` review on 2026-10-27: initial APPROVE WITH FIXES, then **APPROVE**
after source-read follow-up. Binding corrections incorporated here: category snapshot validation
instead of inverted locks; no profile DELETE+INSERT revision bypass; explicit content revision token
and coherent read snapshots instead of a strong ETag; exact `AdminModelRequestsController.update` and
`AdminCostsController.overview` method names. Supporting `surface_contract_audit` independently verified
the current legacy guards and remaining DB association obligations. Both reviews were read-only.
This is spec approval only; no runtime, migration, DB preservation or acceptance-test pass is claimed.
