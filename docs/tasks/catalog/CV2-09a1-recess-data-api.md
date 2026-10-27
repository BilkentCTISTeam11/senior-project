# CV2-09a1 — Recess metadata and API (inert)

Date: 2026-10-27. Specification only; approved owner decisions D1–D8 from
[architect review](CV2-09-architect-review.md) govern this split. Source checked at `df1673c`.
Implementation review and runtime evidence are still required. See [index](CV2-09-recessed-items.md).

**Pending owner confirmation.** The `recessOriginVerified` column, the admin origin attestation with
evidence note, and the seed-track hash-bound normalization evidence (all from the architect audit items
C17-C21, not from D1-D8) are an extension of D2 and are marked "pending owner confirmation" below. They stay
in this spec; owner confirmation is requested before 09a1 is dispatched. If declined, drop the column, the
attestation, the evidence note and `originEvidence`, and let `recessEligible` rely on current VALIDATED
status + measured bounds only (index §2).

## 1. Scope and verified boundaries (C2, C5)

Add moderated depth/shape and recess-host metadata, shared resolution, additive DTOs and admin/vendor
controls. This slice is **inert**: no new validator rule, editor placement path, render behavior,
saved-position rewrite or automatic evye default activation. A pure resolver can be tested/exported
but validateScene and both existing geometry mappings must behave identically until 09a2/09b1.
Inertness is enforced by the **`RECESS_ENABLED` activation gate** (index §1): this slice adds the env key
(`apps/api/src/config/env.schema.ts`, `bool.default(false)`, next to `RATE_LIMIT_ENABLED` at :16; documented
as `RECESS_ENABLED=false` in `.env.example` and `infra/.env.production.example`) and the gate wiring in the
single resolver call sites (§3). `ProductsService` (constructor takes only `PrismaService`, `:48`) and
`DesignsService` (`PrismaService` + `EntitlementsService`, `:55`) gain the global `AppConfigService`
(`apps/api/src/config/app-config.service.ts`, `get(key)` at :11) as a constructor dependency.
Do not broaden surfaceHostOf or add mountsOn/deck fields; those move to 09d.

Verified: CategoryPlacementRule at `apps/api/prisma/schema.prisma:443`, Asset3D at `:712`;
productPlacement at `packages/scene-engine/src/anchors.ts:46`; PLACEMENT_CATEGORY_SELECT in
`apps/api/src/catalog/placement.ts:8`; toEditorProduct at `products.service.ts:188` selects
`find(isCurrent) ?? assets[0]` at `:229`, while DesignsService.catalogFor (`designs.service.ts:213`)
queries only isCurrent+VALIDATED at `:224`. These are not presently equivalent.

## 2. Data, defaults and admission (C3, C12; D1, D8)

| Location | New field | Contract |
| --- | --- | --- |
| Asset3D | recessDepth Float? / recess_depth | Null inherits; 0 explicitly ordinary; positive = normalized bottom-centre model base to underside of rim, metres |
| Asset3D | recessOriginVerified Boolean default false / recess_origin_verified | **Pending owner confirmation (extension of D2).** Admin-only normalized bottom-centre origin attestation, retained with audit evidence; status/bounds alone are not proof |
| Asset3D | recessShape String? / recess_shape | Null unknown/ordinary; only authored RECTANGLE admitted for positive depth; DB CHECK rejects other non-null values |
| CategoryPlacementRule | defaultRecessDepth Float? / default_recess_depth | Null at migration for **all** leaves, including evye; positive fallback is an explicit later step |
| CategoryPlacementRule | acceptsRecessed Boolean default false / accepts_recessed | Independent of carriesItems; targeted true only tezgah, mutfak-dolabi, lavabo-dolabi |

Range: raw depth is null or finite 0..1.5 inclusive; positive additionally requires measured finite
boundsHeight and `depth < boundsHeight`. Rule default is null or finite `0 < default <= 1.5`.
Positive asset depth requires authored RECTANGLE. Shape alone grants no depth or host capability.
For a category fallback, only an authored RECTANGLE asset opts in: round/oval/unknown shapes remain
ordinary with effective 0; do not infer rectangular flange coverage from the conservative heightMap.
A rounded/oval item must not be falsely labelled RECTANGLE merely because its AABB is rectangular.
Outer-ring coverage is not a deck proof. No image-derived/guessed depth or asset backfill.

Migration adds columns/checks, frozen targeted host assignments, preserves anchors/carriesItems/
fixtures and unrelated rows; missing/non-leaf leaves skip with NOTICE. Future seed is create-only,
never overwrites admin edits. Historical migrations/snapshots stay frozen. Snapshot/generator byte
parity and rollback/repeat probes are required; no DB execution in this docs task.

**Deploy rule for this migration (not "no live write").** Deploying it writes live rows: new columns/CHECKs
and `accepts_recessed = true` on tezgah/mutfak-dolabi/lavabo-dolabi. It follows the standard deploy rule:
only via `main` + `infra/deploy.sh origin/main`, after a manual backup, with the owner's go. It is inert
while the activation gate (index §1) is off.

**Later default activation:** evye 0.20 is approved only as a separate reversible admin/seed data
step after real model sampling and read-only target-DB preflight. Record counts of saved SURFACE
items/designs for evye/ocak/lavabo/batarya, min evye boundsHeight, affected shapes/depth overrides and
sampling evidence in its validation doc. Check actual clearance/height; 0.20 is no universal model
measurement. Record prior default for rollback; no automatic seed re-enable. Live procedure still
requires the owner's deployment authorisation and backup when data is touched.

Role/import handoff is owned separately by seed track: mirror defaults/acceptsRecessed and per-asset
depth/shape metadata, missing→null/false, explicit depth 0 preserved, invalid rejected; copy to the
matching normalized/versioned asset, not Product. **Pending owner confirmation (extension of D2):** the handoff must carry hash-bound normalization
evidence for an admin/approved trusted import attestation; absent evidence leaves recessOriginVerified
false. Test proof propagation in every asset select/handoff; never infer it from VALIDATED status. Do not edit tools/catalog-cv2/,
packages/catalog-manifest/ or apps/worker/src/catalog/ in this track. Origin rules for evye/ocak/
lavabo/batarya already use bottom-centre; preserve/test rather than claiming a missing-rule fix
(`packages/catalog-manifest/data/category-roles.json:662`, `:1030`, `:1043`, `:1087`).
No geometry-variant linkage exists on ProductVariant (`schema.prisma:644`); 05c owns that follow-on.

## 3. Resolution and response contract (C5, C6, C17; D6)

New pure `resolveRecessMetadata` (proposed in scene-engine/recessMetadata.ts): take rule and the
**isCurrent && VALIDATED** asset only. Raw 0 wins over default; otherwise asset depth → category
fallback → 0, subject to RECTANGLE admission. No current asset means `resolvedRecessDepth` 0.
`recessPlacementReason` is `recess-depth` for a missing current asset only when the category rule default is
positive (a request that needs no asset). Raw metadata on a non-current asset is never read by any path,
including diagnosis. Every consumer (`designs.service.ts:224`, card `products.service.ts:155`, `editorBatch`
`:286` including bundle members, detail `:353`) obtains the asset through one helper
`pickCurrentValidated(assets)` exported from `recessMetadata.ts` and passes only that row (or null) to
`resolveRecessMetadata`. A saved guest whose product has no current asset and no positive default is ordinary
in all paths; if its y was saved at `baseY` it receives the existing `base-height` BLOCK identically from
server and editor. `pickCurrentValidated` takes rows carrying `isCurrent` and `status`, so every select feeding
it must include those two fields (the `designs.service.ts:224` select lists only glbUrl/heightMap/bounds today;
the `:155` card select only `id`). Invalid positive raw depth/shape returns a failure
reason, not a usable placement. Expose nullable recessPlacementReason to distinguish unusable
metadata from ordinary 0. It is catalogue-derived, never client scene authority. Return one server-derived
recessEligible boolean plus reason and exact current asset identity; eligibility requires current
VALIDATED status, finite measured bounds, admitted shape/range and (pending owner confirmation, extension of
D2) recessOriginVerified=true for positive placement. Admin attests normalized bottom-centre origin against reviewed normalization
receipt/model evidence in audit; neither an arbitrary vendor claim nor status/bounds proves origin.
Absent proof yields recess-depth on a positive request. Cards must hydrate editor batch authoritative
metadata before placement; no card dimensions or client boolean bypass.

**Gate wiring (S-01).** The gate is read once per call site, where the resolver result is assembled
(`designs.service.ts catalogFor`, `products.service.ts` editorBatch and detail, bundle members included): with
`RECESS_ENABLED` false the assembled `resolvedRecessDepth`, `recessEligible` and `recessPlacementReason` are
`0`, `false`, `null` whatever the stored metadata, so ProductDims and the DTOs equal today's behaviour. The
pure resolver itself stays flag-free and testable. The raw asset fields and `acceptsRecessed` are returned
either way (inert: only a positive-depth guest reads them). **Enable step:** turning the gate on is a separate
deploy / env change after 09b1+09b2 are deployed in that environment and only with the owner's go (index §1);
no positive `recessDepth`, `recessOriginVerified` or `defaultRecessDepth` may be written to live data
before it.

To keep 09a1 inert, retain the legacy `asset`/assetVersions fields and their selection behavior for
existing consumers. Add **currentValidatedAsset** (nullable) to editor/detail payloads, selected by
the strict policy above, with bounds, map, URLs, id/version and raw recessDepth/recessShape/recessOriginVerified. 09b1
uses it for recess participants; 09b2 renders its URL, fulfilling D6 without silently changing all
ordinary current consumers here. No-current does not borrow the legacy fallback. All asset queries
and explicit selects that carry geometry must select depth/shape/origin-proof (designs.service.ts:224;
products.service.ts:215,286,353 and bundle memberInclude); the id-only card query at :155 must also
select the raw fields if reused by shared resolution, but cards never expose resolved depth.

| Existing DTO class in apps/api/src/catalog/dto/product.response.ts | Additive fields |
| --- | --- |
| ProductCardResponse (:28) | acceptsRecessed only; no asset/resolved depth, no mountsOn until 09d |
| ProductBatchResponse (:94), including bundle members | acceptsRecessed, resolvedRecessDepth (ordinary 0), recessPlacementReason, recessEligible, currentValidatedAsset |
| ProductDetailResponse (:165) | same resolved/current fields as batch |
| BatchAssetResponse (:76), inherited ProductDetailAssetResponse (:130) | raw recessDepth and recessShape (nullable), recessOriginVerified boolean (pending owner confirmation); used by currentValidatedAsset as well as legacy asset |
| AssetVersionResponse (:88) | URLs/version unchanged; no versioned geometry contract in this slice |

Keep effective-anchor union/mountable semantics. Non-OBJECT/bundle containers receive disabled
capability/depth; members resolve individually. Card hint remains anchorType===SURFACE (08b E12);
no recessed badge. Generate packages/api-client/openapi.json and src/schema.d.ts through
`pnpm --filter @keyif/api openapi:export` then `pnpm --filter @keyif/api-client generate`, never
hand-edit generated fields. Server/browser parity tests include newest-validated/no-current divergence.
Do not wire new fields into existing validation or geometricSize here.

## 4. Moderated writes and administrative UX (C7, C18; D2, D5)

New PATCH `/vendor/products/:productId/assets/:assetId/placement` and
`/admin/assets/:id/placement`: Body: `recessDepth` (number|null, required),
`expectedUpdatedAt` (ISO string, required), `recessShape` (RECTANGLE|null, optional; omitted preserves).
Admin endpoint only (pending owner confirmation, extension of D2): `recessOriginVerified` (boolean, optional)
and `originEvidence` (string 1-500 chars, required when `recessOriginVerified` changes to true, stored in the
audit record, never on the vendor endpoint; the vendor DTO rejects both keys as unknown).
Positive resulting depth must have valid resulting shape and
measured bounds. Null resets inheritance, 0 explicitly ordinary.
Return asset id/version/updatedAt/raw fields.
Reject unknown keys, strings/booleans used as numbers, NaN/Infinity, >1.5 and bad bounds through the real global
implicit-conversion pipe; preserve original JSON types as RuleDto already does
(`admin-placement.controller.ts:48`, the `@Transform(({ obj, key }) => obj[key])`; `apps/api/src/main.ts:33`).

Vendor: reuse owned()+asset/product binding, tenant/OBJECT/write gate and product/asset locks;
only ADMIN_REVIEW allowed. Lock product first, then asset; recheck product/asset tuple, status,
measured bounds and expectedUpdatedAt in that transaction, reject stale revision with 409 before
any write. Serialize admin edit/approve/make-current under the same order and test both race orders. Pending/converting/validated/failed/rejected edits refuse atomically.
Auto-validated tiers therefore have admin-only depth. Admin: edit ADMIN_REVIEW/VALIDATED versions
with transactional before/after audit, normal admin write permission. approve() must re-read locked
metadata and revalidate positive depth/shape/range against current measured bounds **and, pending owner confirmation (extension of D2), require
recessOriginVerified=true** before promotion (`admin-assets.controller.ts:115`). Admin PATCH of a
positive VALIDATED result checks the same proof; ADMIN_REVIEW vendor data remains inert until an
admin attests origin and approves it. Test approve/PATCH/make-current proof failure independently. Never accept rule/capability fields
on vendor endpoint. No queue/storage/model rewrite or paid call.

make-current already changes geometry used by saved designs (`vendor-assets.controller.ts:183`).
**Chosen C7 policy:** accept its metadata consequences under D5, no new admin notice gate. Validate
selected positive metadata including (pending owner confirmation) current origin attestation before make-current promotion; version switching never bypasses shape/range checks.
A stale client can receive base-height BLOCK in 09a2; GET remains readable and supported editor load
resnaps in 09b1. Asset3D metadata edits do not themselves bump Product.contentVersion; do not claim otherwise or
invent a moderation-version exemption. No snapshot or broad legacy exemption; don't claim saved SURFACE scenes cannot exist.

Admin placement PUT: omitted fields preserve; create false/null; null clears default only; nullable
boolean rejects. Retain default-in-allowed and transactional audit. Preserve existing required old anchors and
omitted defaultFixture→NONE semantics; only NEW fields get omit-preserves behavior, no broader PUT
semantics change. Database CHECKs explicitly exclude NaN/±Infinity as well as range errors; do not
rely on generic numeric comparisons alone. Null/0/positive assets and null/positive category defaults
are distinct at DTO and DB levels. Controls: host checkbox and
nullable metre default; asset controls label depth 0 vs inherit and rectangular flange assertion;
drafts/pending/write guards, TR/EN copy. No deck/fixture-host picker.

## 5. Exact implementation file allowlist

Existing files (paths are repository-relative):
- apps/api/prisma/schema.prisma; apps/api/prisma/seed/catalog.ts.
- apps/api/src/config/env.schema.ts (`RECESS_ENABLED`); `.env.example`; `infra/.env.production.example`
  (document `RECESS_ENABLED=false`).
- apps/api/src/catalog/placement.ts; apps/api/src/catalog/products.service.ts;
  apps/api/src/catalog/dto/product.response.ts; apps/api/src/rooms/designs.service.ts.
- apps/api/src/admin/admin-placement.controller.ts; apps/api/src/admin/admin-assets.controller.ts;
  apps/api/src/assets/vendor-assets.controller.ts; apps/api/src/assets/object-promotion.ts.
- packages/scene-engine/src/anchors.ts; packages/scene-engine/src/index.ts (metadata exports only).
- apps/web/src/editor/editor.api.ts (additive types only).
- apps/web/src/pages/admin/AdminPlacementPage.tsx; apps/web/src/pages/admin/AdminModelDetailPage.tsx;
  apps/web/src/pages/vendor/VendorModelPage.tsx; apps/web/src/admin/products.api.ts;
  apps/web/src/vendor/model.api.ts; apps/web/src/i18n/locales/tr.json; apps/web/src/i18n/locales/en.json.
- apps/api/src/catalog/placement.spec.ts; apps/api/src/catalog/object-boundaries.spec.ts;
  apps/api/src/rooms/object-scene-boundaries.spec.ts; apps/api/src/rooms/designs-placement.spec.ts (the five
  specs that call `new ProductsService(...)` / `new DesignsService(...)` directly need the new `AppConfigService`
  constructor argument; default test double: gate off);
  apps/api/src/admin/admin-placement-support.spec.ts; apps/api/src/assets/asset-object-boundaries.spec.ts;
  apps/api/src/assets/object-promotion.spec.ts; apps/api/src/rooms/designs-surface.spec.ts;
  apps/web/src/pages/admin/AdminPlacementPage.test.tsx; packages/api-client/openapi.json;
  packages/api-client/src/schema.d.ts (generated only).

New files (proposed names, not existing functions/files):
- apps/api/prisma/migrations/20261027190000_catalog_recess_metadata/migration.sql.
- apps/api/prisma/seed/category-recess-v1.json; apps/api/prisma/seed/category-recess.test.ts;
  apps/api/prisma/scripts/genCategoryRecess.ts.
- packages/scene-engine/src/recessMetadata.ts; packages/scene-engine/src/recessMetadata.test.ts.
- apps/api/src/catalog/recess-gate.spec.ts (gate off/on, parity matrix through the real services);
- apps/api/src/assets/recess-metadata.dto.ts; apps/api/src/assets/recess-metadata.spec.ts;
  apps/web/src/pages/admin/AdminModelDetailPage.recess.test.tsx;
  apps/web/src/pages/vendor/VendorModelPage.recess.test.tsx.

09a2 owns validation/store wiring; no editor.store.ts/validator mutation here. New migration timestamp
must be rechecked against concurrent migrations before implementation. Docs validation file for this
slice may be added after checks; protected seed-track paths remain a handoff, not this allowlist.

## 6. Acceptance tests and out of scope

Required: resolver truth table (null/0/default/shape/no-current/origin proof); **gate tests**: with
`RECESS_ENABLED` false, `designs.service.ts catalogFor`, card, editorBatch (bundle members included) and
detail return `resolvedRecessDepth=0`, `recessEligible=false`, `recessPlacementReason=null` on fixtures with
populated positive asset metadata and a positive rule default, and `validateScene` output is identical to the
pre-change output; with the gate true the resolver results appear (both gate states through the real
services, env parsing `bool.default(false)` included); **parity matrix** (S-02): (current | newest-validated-only
| none) x (rule default null | positive) through `designs.service.ts`, detail, `editorBatch` and web `dimsOf`
must give identical `(resolvedRecessDepth, recessEligible, reason)`, and a non-current asset's raw metadata
is never read (spy/fixture where the non-current row carries positive depth); explicit DB NaN/±Infinity
rejection and stale expectedUpdatedAt race tests; current/newest divergence across
card/detail/editor/bundle/server queries; every select/type/DTO propagation; real-pipe rejection,
tenant cross-product/cross-vendor attempts, transaction/audit, promotion races, ADMIN_REVIEW-only
vendor edits and make-current validity. Migration exact targeted set/default null, admin-preserving
seed, deterministic generator and reviewed rollback test. UI draft/save/reset/permissions tests.
Run shared build, API/engine/web impacted tests/typechecks/lint and generated-client parity.
Before/after existing validateScene and ordinary editor behavior must be unchanged with populated
metadata; positive depth alone must not enable consumer placement in this slice.

Out of scope: validation/cutouts/host picking, default activation, mountsOn/category rename guards,
deck data/raster/chain, geometry variants, all asset generation/import implementation. No DB/server/
network operations, tests against external state, commit or deploy are part of this docs task.
