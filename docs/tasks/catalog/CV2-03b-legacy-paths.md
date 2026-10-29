# CV2-03b legacy product path inventory

Snapshot: 2026-10-23, branch feature/catalog-v2, HEAD 210e884. Read-only source inspection for the
orchestrator. No application edits, tests, DB queries/writes, storage, server or process actions.
Only this report was written. Current 03a CHECK rejects every SURFACE row; the discussion below is
for a future reviewed change admitting non-ACTIVE SURFACE rows with nullable N/A dimensions.

## Most important boundary

**DRAFT-only publication gating is insufficient.** ProductsService.editorBatch intentionally returns
inactive/deleted products by id for old designs, and own/admin/model/import/stock/scene paths read
or mutate non-ACTIVE products. These paths must be isolated before a nullable SURFACE draft can exist.
Public ACTIVE-only paths are already protected while the DB forbids SURFACE ACTIVE, but should have
explicit OBJECT predicates in the legacy contract before eventual publication is relaxed.

Suggested inventory notation: **NOW** = needed even for DRAFT-only admission; **ACTIVE** = current
ACTIVE visibility already protects nonactive surfaces, but explicit legacy-kind filtering is needed
for final publication; **SAFE** = metadata/global identity behavior should not be blindly filtered.
These are minimal source boundaries, not an approved architecture or owner product decision.

## 1. Public catalogue, cards, batch, counts and home

| Entry / exact source | Current behavior | Minimal legacy boundary / existing protection |
| --- | --- | --- |
| ProductsController.list/batch/detail, `catalog/products.controller.ts:29,45,58` | Routes delegate to ProductsService; batch is public and accepts up to100 ids. | Keep existing object DTOs; new surface-aware DTOs/routes must be separate or explicit opt-in. |
| ProductsService.list, `catalog/products.service.ts:38,45,48,107–127` | PUBLIC_WHERE requires ACTIVE/undeleted/not-taken-down/approved vendor, reused for ids/count/facets. | **ACTIVE:** add OBJECT to PUBLIC_WHERE so ids, total and facets stay consistent; filtering only cards is insufficient when surface publication later exists. |
| ProductsService.cardsByIds, `:138–172` | Requires ACTIVE/undeleted/approved vendor; emits numeric width/depth/height explicitly at159–161. Shared by catalogue/favorites/vendor/home. | **ACTIVE:** add OBJECT at source. Preserve all other existing visibility predicates; do not broaden unrelated takedown fixes in this task. |
| ProductsService.editorBatch/toEditorProduct, `:177–256,265–297` | `where:{id:{in:ids}}` at275, no ACTIVE/deleted/vendor filtering by design; emits numeric dimensions223–225, asset versions and nested bundle-member payloads. | **NOW:** top-level OBJECT filter plus nested OBJECT invariant/guard before toEditorProduct. Do not add ACTIVE filtering, which breaks old inactive/deleted furniture rendering. |
| ProductsService.detailBySlug, `:301–357,378–430` | ACTIVE visibility; root numeric dimensions385–387 and nested member dimensions428–430. | **ACTIVE** root OBJECT lookup. Nested member select at341 must validate/filter OBJECT even when member itself is DRAFT/nonactive, preferably protected by bundle DB/service invariant. |
| Other-from-vendor candidates, ProductsService`:359–365` | ACTIVE candidates, `take:6`, then cardsByIds. | **ACTIVE:** OBJECT before take to avoid short/empty carousels from discarded surfaces. |
| CategoriesController.tree, `catalog/categories.controller.ts:32–39,76–88` | Own counts group active public products then roll up actual tree. | **ACTIVE:** legacy counts OBJECT; if later surface-aware counts are introduced, make the opt-in explicit while retaining one category table/tree. No draft leakage today. |
| VendorsPublicController.profile, `catalog/vendors-public.controller.ts:23–46` | ACTIVE `_count.products`26, candidate ids29–33 take48, cardsByIds46. | **ACTIVE:** same OBJECT predicate on count and candidate selection before limit; cards filter alone leaves count mismatch. |
| VendorsPublicController.locations, `:57–81` | Optional category filter is `products.some` ACTIVE at66; returned vendor productCount ACTIVE at71. Without category, approved vendor locations need not have products. | **ACTIVE:** OBJECT in category eligibility/count for old map contract; do not accidentally add an unconditional product requirement to unfiltered map. |
| HomeService, `catalog/home.service.ts:33,147–185` | EDITORS_PICK campaign ids at147–162 go through publicCards; NEW_ARRIVALS uses PUBLIC_PRODUCT before take167–173; publicCards183 filters ACTIVE then cardsByIds185. BY_ROOM has configured room links, no Product rows. | **ACTIVE:** OBJECT in PUBLIC_PRODUCT and cards; no BY_ROOM change. Central card filter protects payloads but pre-limit candidates should also filter. |
| FavoritesService.list/ids/add, `catalog/favorites.service.ts:12–39` | list delegates cardsByIds25; ids12 returns every stored product id without visibility join; add29 requires ACTIVE/undeleted/approved vendor. | **ACTIVE** list/add via explicit OBJECT. **NOW** if old ids contract must exclude any internally/imported surface favorites, ids needs product.kind filter; it carries no dimensions itself. remove42 is exact user/product favorite cleanup, not product mutation. |

There is no separate recommendation/similar/visual-search result service in this main-based API tree:
source-wide search found usage/plan counters but no additional recommendation product serializer.
Do not import unpushed M7/M8 recommendation code to solve this inventory. Existing home/editor picks
are the actual recommendation-like card surfaces here.

## 2. Own legacy product form, images and bundles

All routes are in `catalog/vendor-products.controller.ts` under `vendor/products`.

- **NOW list/counts:** list`:93–148` has common `where`96 without kind; findMany98/count111 and
  separate byStatus group112 see drafts. Restrict the legacy list/count group consistently to OBJECT.
  The list summary omits dimensions, but it advertises rows to the old object editor and model controls.
- **NOW common owned boundary:** owned`:387–396` loads any undeleted id then TenantService.assertOwned.
  Object-kind isolation here covers detail188, update202, activate265, deactivate288, remove301,
  uploadImage320, reorder361, deleteImage378. Preserve tenant assertion/audit ordering and non-disclosure;
  a surface-owning vendor should use the new surface route rather than old generic serializers.
- create`:156–180` currently requires ordinary CreateProductDto dimensions, implicitly defaults OBJECT;
  update`:205–257` spreads ordinary fields and replaces/deletes variants223–227. Keep kind unwriteable
  in this legacy DTO; never let a surface draft reach this update/variant replacement path.
- activate`:264–281` checks only ownership, photo presence, ADMIN_REVIEW asset lock and listing quota.
  Its direct ACTIVE update must be blocked by kind before other writes and by the future publication
  DB gate. DRAFT-only surfaces must not fall through to a database constraint500.
- gallery storage lifecycle at`:343–347` writes owned JPEG and product-image row; delete`:381–382`
  physically deletes the file. Even if surfaces later share a gallery, old endpoints must not mutate
  their rows under the proposed separate-form contract. Gallery files are unsuitable immutable maps.
- **NOW bundle-member check:** assertBundleMembers`:457–481` queries vendor/undeleted ids473 and only
  selects id/isBundle474; no ACTIVE condition or kind. Require OBJECT parent and members before writes.
  Create branch160 and update216 both use it. Add a DB invariant if internal writes can construct
  membership, as API checks alone do not protect editorBatch nested member null dimensions.
- Bundle includes `bundleMembersInclude`:400–410` do not inspect kind; detail and editorBatch hydrate
  members independently from cardsByIds. Root OBJECT filtering alone does not close nested payloads.
- **SAFE global uniqueness:** assertSkuFree`:513–520` and uniqueSlug`:537–544` must continue checking
  all commercial products. Filtering these to OBJECT would incorrectly treat a surface SKU/slug as free;
  the global/tenant uniqueness indexes still apply across kinds. This is not a nullable-DTO leak.

## 3. Legacy admin product/moderation paths

- **NOW AdminProductsController.detail**, `admin/admin-products.controller.ts:159–199`: undeleted id
  lookup160–168, raw rest spread177/190 exposes product scalar dimensions; includes model preview and
  calls moderation.checks172. Restrict old object detail or provide explicit surface-aware admin DTO.
- **NOW direct decisions bypass detail:** bulkReviewed`:143–153` raw UPDATE146–149;
  claimReview`:281–291` raw UPDATE283–286 and fallback count288 powers reviewed204 and requestChanges214;
  takeDown`:231–251` raw UPDATE235–237 + fallback239; restore`:256–277` raw UPDATE261–263 + fallback265.
  Each legacy mutation must reject/filter unsupported kind in its own atomic claim, not only in GET.
- **NOW AdminProductModerationService.base**, `admin/admin-product-moderation.service.ts:83–120`:
  dimensions_ok91–92 becomes NULL for nullable surface dimensions and `(NOT dimensions_ok)::int`116–117
  propagates NULL through risk counts. `view:any`103 and taken_down106 lack ACTIVE gating;
  checks134–137 uses view:any. Queue view107 is ACTIVE-protected while publication is closed.
  Legacy OBJECT predicate closes these old checks; future surface moderation needs explicit booleans.
  Existing QueueFilter.kind=new/update at110–111 is review age, not the new ProductKind discriminator.
- **NOW AdminPlacementController.overview**, `admin/admin-placement.controller.ts:66–80`: product
  groupBy anchor/fixture69–70 uses only deletedAt:null; mismatch JOIN79 likewise. Surface drafts with
  legacy default FLOOR/NONE distort geometric placement metrics. OBJECT boundary is appropriate here.
- **SAFE canonical category data guards:** `admin/admin-categories.controller.ts:137–150` counts all
  undeleted products and separate ACTIVE public count; deletion guard280 counts every attached product.
  These return no nullable geometry and protect real category dependencies. Do not hide surface
  references from delete guards merely to make old counts object-only; define reporting semantics.

## 4. CSV, inventory and adjacent vendor metadata

- **NOW CSV plan**, `vendor/vendor-imports.service.ts:310–333`: all vendor nondeleted product SKUs319–321
  and variant SKUs323–325 are matched; variant match395–405 updates stock/availability, product match409
  can update category/text/price/dimensions. Add kind metadata to lookup results and explicitly mark a
  matched SURFACE SKU/variant as unsupported row error. **Do not simply filter lookup to OBJECT**:
  that makes a surface SKU look new and can create an OBJECT collision instead of a useful row error.
- apply`:247–261` rebuilds plan immediately before batches; operations`:477–528` does variant update490,
  product update510, or CREATE513 with numeric dimensions523–525 and FLOOR526/DRAFT527. Rebuilt plan
  must retain kind rejection before any batch writes. Kind immutability prevents a permitted OBJECT
  changing underneath the plan, but the operation scope still needs explicit validated ownership.
- `vendor/vendor-imports.controller.ts:62–68` exports a static CSV **template**, not live product rows.
  No live product CSV export endpoint was found in this folder. Keep the template object-specific;
  future surface import is a separate contract rather than altering the legacy units silently.
- **NOW stock list/mutations**, `vendor/vendor-stock.controller.ts:126–142,205–247`: list selects all
  vendor undeleted products/variants (no ACTIVE/kind); bulk preflight215/219 checks only ownership,
  then product.update236 and variant.update243. Filter parent products to OBJECT in reads and both
  target preflights; preserve whole-request404/non-disclosure at224–225 and exact target validation.
- **Metadata-only adjacent path:** vendor analytics product dropdown
  `vendor/vendor-analytics.controller.ts:146–152` includes DRAFT/INACTIVE names/ids; admin vendor timeline
  `admin/admin-vendor-insights.service.ts:186–190` likewise names/timestamps. They do not emit dimensions
  or mutate products. They can be explicitly all-commercial metadata, or filtered for legacy object
  presentation; not a reason to add a generic framework or rewrite analytics.
- **Campaign membership is a separate draft write:** `vendor/vendor-campaigns.controller.ts:277–284`
  ownProducts accepts undeleted ids regardless status/kind; publish221 refuses non-ACTIVE products.
  DRAFT-only surface publication is blocked today, but old campaign form can attach a surface draft.
  If “old object clients never mutate these rows” includes relationships, reject OBJECT-ineligible ids
  at ownProducts; publish/present must retain kind-aware future policy. This is no null-dimension payload.

## 5. 3D upload/request/admin delivery/worker

Publication status does not protect these paths; they normally operate on drafts.

| Entry / exact source | First unsafe step and minimal boundary |
| --- | --- |
| VendorAssetsController owned, `assets/vendor-assets.controller.ts:212–215` | **NOW** load/tenant-check product then require OBJECT. Covers asset list76, upload95, parametric144, one171 and makeCurrent186. |
| upload, same`:105–127` | Storage put107 precedes asset.create109/queue121; reject kind before107. Declared dimensions127 assume numbers. |
| parametric, same`:144–156` | Asset.create147 then queue150 uses numeric dimensions154; reject before creates/queue/photo use. |
| makeCurrent, same`:186–192` | Changes all current flags/update asset; reject owning product kind before transaction. |
| VendorModelRequestsController.create, `vendor/vendor-model-requests.controller.ts:123–169` | **NOW** tenant-owned undeleted product124 has no kind. Reject before open-request/quota132–144 and image storage147–156/request.create162. |
| vendor model-request list/one, same`:78–97` | No ACTIVE gate. Parent-kind filter if invalid/internal surface request rows can exist; payload has id/name/slug, no geometry. |
| AdminModelRequestsController.list, `admin/admin-model-requests.controller.ts:100–123` | Selects product dimensions111 without kind; require OBJECT parent for legacy listing/count. |
| admin deliver, same`:180–233` | Request lookup includes full product180; reject kind before storage.put184. Then locked request/asset create187–217 and queue225/declared233. |
| admin request status, same`:131–162` | Atomic modelRequest update138 has no product-kind relation; protect if unsupported/internal request can exist. |
| AdminAssetsController list/detail, `admin/admin-assets.controller.ts:84–108,143–175` | Lists/details numeric product dimensions100–102/152–154 and compareSize175; filter joined parent OBJECT. |
| admin asset approve/reject claim, same`:115–123,181–199` | claim195 checks only id/status; approval can set current and deliver model request. Include parent OBJECT in atomic claim, not only detail lookup. |
| AdminCostsController.retry, `admin/admin-costs.controller.ts:134–153` | **NOW** product dimensions137, asset state claim143, then queue153. Reject product kind before claim/audit/queue. |
| Worker handleJob, `apps/worker/src/pipeline.ts:55–61` | Dispatches directly without DB parent/product guard. Validate authoritative assetId→productId tuple and OBJECT **before** branch execution. Do not trust job.productId alone. |
| processAsset, same`:72–75,118–132` | First action updates asset CONVERTING73 then fetches storage74; later writes GLB119/mobile47. Kind guard must precede even first state/storage action. |
| generateParametric, same`:153–168,181–182` | Updates asset154, may fetch photo158, builds/writes GLB168 and promotes181. Same early guard. |
| worker DB, `apps/worker/src/db.ts:23–45,49–55` | updateAsset uses only asset id; promoteAsset changes flags by product/id without validating tuple/kind. A small authoritative join helper can guard handleJob; direct/internal promotion helpers should retain invariant defense. |

A DB invariant preventing Asset3D/ModelRequest associations with SURFACE can reduce impossible states,
but does not replace entry-point no-side-effect tests or a direct-job tuple guard: queue input can be
internally malformed. Current worker db.ts comment says it touches exactly one table; adding a read
join to products is a deliberate necessary update to that comment, not a new Prisma dependency.
Manual backfills `apps/worker/src/mobile-backfill.ts:14` and `height-map-backfill.ts:9–10` select assets
without a product join. They are not HTTP/job entry points; document them object-only/add a kind join
before any future use if the new association invariant is not globally enforced.

## 6. Furniture scene validation/cost and inquiry

- **NOW DesignsService.catalogFor**, `rooms/designs.service.ts:204–243`, gathers scene.items ids207,
  reads any undeleted product210 (no ACTIVE/kind), calls geometricSize222 and builds both ProductDims
  and priced entries223–240. This intentionally supports inactive existing objects. Require OBJECT
  before numeric geometry/cost; do not add ACTIVE filtering or coerce nulls to zero.
- save`:106–129` parses/validates scene; after evaluate122 it rejects BLOCK validation. Writes version,
  scene/itemCount135–143 and placement events/counters145–156 only later. Reject explicit SURFACE
  scene.items references before these mutations and before placement quota/cost if a specific error
  is desired. `check():165–176` calls evaluate too, and get():64–68 also evaluates existing scenes.
- Current engine `packages/scene-engine/src/validation.ts:171–179` already emits **BLOCK UNKNOWN_PRODUCT**
  when ProductDims is absent; filtering SURFACE from dims therefore blocks save/check generically.
  The spec can deliberately require a more specific unsupported-kind error, but it is not necessary
  to invent a new collision dimension representation or allow a silent missing-product save.
- **Naming collision:** engine's `ProductKind` at `validation.ts:52` is existing collision behavior
  union rug/table/chair/solid; productKind():63 classifies slugs/dimensions. This is unrelated to
  Prisma ProductKind OBJECT/SURFACE. Do not mechanically replace that engine type or AnchorType.SURFACE.
- MessagingService.designAttachment, `messaging/messaging.service.ts:348–377`, calls catalogFor355 and
  summarizes356, then recipient-filters lines357–358. Keeping catalogFor furniture-only prevents a
  SURFACE id in scene.items becoming an ordinary one-unit quote. The future real material references,
  room areas/quantities and both snapshot readers belong to the later explicit cost contract.
- Direct product inquiry create, same`:70–74`, and ReviewsService.livePublicProduct
  `reviews/reviews.service.ts:53–59` require ACTIVE: nonactive surface rows cannot currently enter.
  Add explicit legacy OBJECT boundary before final publication or define new surface-aware semantics.

## 7. Predicates that should not be mechanically changed

1. Global/tenant SKU and slug uniqueness must see both kinds.
2. Canonical category deletion/reference guards must count all attached products, including surfaces.
3. Vendor entitlement active-listing quota (`entitlements/entitlements.service.ts:130–143`) is commercial
   product quota, not geometry; DRAFT-only surfaces do not count today. Whether future active surface
   products share it is a product policy, not a nullable-dimension fix. Do not silently exclude them.
4. Metadata-only audit/activity/analytics aggregates can remain all-commercial if explicitly stated.
5. Existing inactive/deleted OBJECT rendering and historic GLB-version resolution must be preserved.

## Verification limits

This report maps source facts and minimal isolation boundaries only. It does not approve a schema
migration, nullable contract, publication gate relaxation, storage policy, public surface API or any
owner product choice. No current DB content/constraint/server behavior was queried or tested.
