# CV2-09a1 API and security review

Reviewer: independent API/security reviewer (Claude Sonnet 5.5 sub-agent), 2026-10-27. Did not write the code.
Scope: uncommitted CV2-09a1 working tree on `feature/catalog-v2` (base `d4945b8`), tracked diff plus untracked new files, against
[spec](CV2-09a1-recess-data-api.md), [index](CV2-09-recessed-items.md), owner decisions D1-D8/E1/E2 in
[architect review](CV2-09-architect-review.md) and [validation](CV2-09a1-validation.md). Nothing edited except this file; no commit; no
DB write outside what the e2e suites do on `keyif_catalog_e2e`.

## Verdict: ACCEPT WITH FIXES

No exploitable vulnerability, no authorisation gap and no gate leak found. The slice is inert as specified. One Medium
(moderation integrity, F-01) and a few Low/Info items; none block merge of an inert slice, F-01 and F-02 should be fixed before the
enable step (09b1+09b2 deploy).

## Evidence run

| Command | Result |
| --- | --- |
| `pnpm test` in apps/api | 29 files, 399 tests passed |
| e2e `recess-placement`, `recess-gate-on`, `recess-metadata` with `DATABASE_URL` swapped to `keyif_catalog_e2e`, `REDIS_URL=.../6`, `API_PORT=3101`, `RATE_LIMIT_ENABLED=false` (`vitest.e2e.config.ts`) | 3 files, 39 tests passed |

Not re-run: web/mobile/engine suites, generated-client regeneration (I inspected `packages/api-client/openapi.json` instead: both new
PATCH paths present, `AssetRecessDto` required = `recessDepth`, `expectedUpdatedAt`, depth min 0 / max 1.5, shape enum with null,
`RuleDto` new fields optional; matches the DTOs).

## Checked and found correct (by focus area)

- **Migration** (`20261027190000_catalog_recess_metadata/migration.sql`). Depth CHECK excludes NaN/+-Infinity explicitly and range
  0..1.5 (Postgres orders NaN above every number, so the explicit `<>` terms are belt and braces). Shape CHECK null or RECTANGLE.
  `recess_depth IS NULL OR recess_depth <= 0 OR recess_shape IS NOT DISTINCT FROM 'RECTANGLE'` correctly rejects positive depth with
  a null shape (the three-valued-logic hole the implementer found and fixed); a NULL-shape row cannot slip through. Rule default
  null or `0 < d <= 1.5`, finite. `accepts_recessed` NOT NULL default false (fast metadata-only add on PG 11+). Live writes are
  exactly: four column adds, four CHECK adds (full-table validation on `assets_3d`, all rows null, so passes; brief ACCESS EXCLUSIVE),
  and `UPDATE category_placement_rules SET accepts_recessed = true, updated_at = CURRENT_TIMESTAMP` for at most the leaf categories
  tezgah, mutfak-dolabi, lavabo-dolabi (slug is `@unique`, so `SELECT INTO` is single-row; missing/non-leaf/rule-less skip with NOTICE;
  no INSERT, no default depth, evye untouched). Migration bytes are generated from the frozen snapshot and asserted in
  `category-recess.test.ts`. Prisma runs the multi-statement file as one implicit transaction, so a failure is atomic.
- **Activation gate.** `RECESS_ENABLED` is `bool.default(false)` (`env.schema.ts:19`); `validateEnv` is wired into `ConfigModule`
  (`app-config.module.ts:15`) so the transformed boolean, not the raw string, is what `config.get` returns ("false" cannot be
  truthy); a garbage value fails boot rather than enabling. `.env.example:20` and `infra/.env.production.example:28` document
  `false`. The gate is applied in exactly one function, `assembleRecess` (`catalog/recess.ts`), called from `catalogFor`
  (`designs.service.ts:263`), `toEditorProduct` (bundle members included, `products.service.ts:248`) and `detailBySlug` (`:422`);
  the pure resolver stays flag-free. Off gives `0/false/null`; `dims`/`ProductDims` are not touched, so `validateScene` input is
  unchanged. `acceptsRecessed` and raw asset fields stay in payloads exactly as index §1 allows.
- **`pickCurrentValidated`.** Used for every resolver input: `assembleRecess`, card `has3d` (`products.service.ts:183`). All selects
  feeding it carry `isCurrent` and `status` (catalogFor select, card select, editor include, detail include). The legacy
  `find(isCurrent) ?? assets[0]` row exposes raw recess fields only when `isCurrent` (`products.service.ts:285-286`), so no
  non-current raw metadata leaves the API. Editor assets are already filtered to VALIDATED. `assetVersions` exposes URLs only.
  Responses never expose the rule or `defaultRecessDepth` (test `recess-gate.spec.ts:352`).
- **Authorisation of the PATCH endpoints.** Vendor: `@Roles(VENDOR_USER)` + `@VendorScoped({approvedOnly:true})` +
  `owned()` (deletedAt null, `tenant.assertOwned` 404 plus cross-tenant log, OBJECT check) + `lockAsset ... WHERE id AND product_id`
  (cross-product asset id gives 404) + status gate `[ADMIN_REVIEW]` evaluated after the locks. Admin: `@Roles(ADMIN)` +
  `@AdminAreas('catalog')`; `adminMay` refuses non-safe methods for ANALYST, so PATCH is 403 there; statuses `[ADMIN_REVIEW, VALIDATED]`.
  Lock order is product (`lockObjectProduct`, also enforces `kind = 'OBJECT'`) then asset (`FOR UPDATE`) in `editAssetRecess`; the
  tuple, status, revision (409 `ASSET_REVISION_STALE` before any write) and resulting depth/shape/bounds are rechecked inside the
  transaction. `reject` only takes the asset row lock, so there is no lock cycle. Admin audit `asset.recess_update` with before/after
  is written with the same `tx`.
- **DTO.** `AssetRecessDto` uses `@Transform(({obj,key}) => obj[key])` on every field, so the global implicit-conversion pipe cannot turn
  `'0.2'`, `true` or `[]` into numbers. `recessDepth` required (`ValidateIf(value !== null)` still fails for `undefined`),
  `IsNumber({allowNaN:false, allowInfinity:false})`, `Min(0)`, `Max(1.5)`; JSON `1e999` becomes Infinity and is rejected. `recessShape`
  `IsOptional + IsIn(['RECTANGLE'])`; omitted preserves, explicit null clears. `expectedUpdatedAt` `IsString + IsISO8601({strict})`.
  `whitelist + forbidNonWhitelisted` (the e2e helper uses the same pipe options as `main.ts`) rejects `recessOriginVerified`,
  `acceptsRecessed` and any other key. The write uses an explicit `data: next`, so there is no mass assignment. A malformed-but-valid
  ISO form (week/ordinal date) parses to NaN in `Date.parse` and fails closed as 409.
- **`approve` / `make-current` revalidation.** Both read the row after the lock/claim and call `assertRecessPromotable`, mapped to 400
  `RECESS_INVALID`; in `approve` it runs before `setCurrent`, the model-request delivery update and the audit write, all inside the
  transaction, so a refusal rolls the claim back. Approve, PATCH and make-current each have their own tests.
- **Rule PUT.** `acceptsRecessed` `ValidateIf(!== undefined)` + `IsBoolean` (null rejected); `defaultRecessDepth` null clears,
  `IsPositive`, `Max(1.5)`, finite; both are spread into `data` only when defined, so omission preserves; `create` still defaults to
  false/null; old `defaultFixture ?? NONE` semantics untouched. Audit metadata includes the new fields.
- **Error leaks.** Error bodies carry only `reason` (`recess-depth` / `recess-shape`) and, for 409 stale, `currentUpdatedAt` to the
  asset's own vendor/admin. No stack, no SQL, no rule value. Foreign product yields 404, not 403.
- **IDOR.** Foreign vendor 404 plus access log; own-product/foreign-asset 404; vendor on non-ADMIN_REVIEW status 409; non-OBJECT root 404.
  No vendor key can set rule/capability fields.

## Findings

### F-01 Medium: approve is not bound to the revision the admin reviewed (moderation TOCTOU)
- File: `apps/api/src/admin/admin-assets.controller.ts:115-126` (approve takes no body and no `expectedUpdatedAt`); vendor edit window
  `apps/api/src/assets/vendor-assets.controller.ts:215-226`.
- Scenario: a Tier 3 version sits in ADMIN_REVIEW with depth null. The admin opens the model page and judges the geometry. The vendor
  then PATCHes `recessDepth: 0.35, recessShape: RECTANGLE` (allowed, ADMIN_REVIEW, within bounds). The admin, whose page still shows the
  old state, clicks Approve. `approve` claims the row and promotes it to current with the vendor's new metadata, which the admin never
  saw. Both orderings are serialised by the product lock, so there is no data race, but D2's promise ("vendors edit only while
  ADMIN_REVIEW, admin moderates") is bypassable by timing, and with E1 there is no other check on the vendor's RECTANGLE assertion.
  This is not a spec violation (spec only requires revalidation), and it is inert while the gate is off, hence Medium.
- Fix: accept an optional `expectedUpdatedAt` on `POST /admin/assets/:id/approve` (new small DTO, omitted keeps today's behaviour so the
  existing UI and tests do not break), compare it to the locked row's `updated_at` after `lockObjectProduct` and return 409
  `ASSET_REVISION_STALE`; have the admin approve button send the loaded `updatedAt`. Alternative with no API change: make `approve`
  refuse when the row's `recess_*` columns differ from a hash the review page loaded. Fix before the gate is enabled.

### F-02 Low: the metadata that goes live is not in the approval/promotion audit trail; vendor edits are unaudited
- File: `apps/api/src/admin/admin-assets.controller.ts:143` (`asset.approve` metadata has only `productId`, `deliveredRequest`);
  `vendor-assets.controller.ts:215-226` (no audit); `make-current` has no audit (pre-existing).
- Scenario: after an incident ("why did this tap sink into the counter?") the log shows `asset.approve` and, if an admin edited,
  `asset.recess_update`, but a vendor-set depth that was approved unchanged appears nowhere, so the audit cannot say who chose the depth
  that went live or what it was at approval time.
- Fix: add `recessDepth`/`recessShape` to the `asset.approve` metadata (already loaded as `asset`) and record a vendor-side
  `asset.recess_update` (actor = vendor user, same before/after shape) in the vendor PATCH transaction. Spec only demands admin audit, so
  this is a hardening item.

### F-03 Low: rollback is documented only in the validation doc and is incomplete
- File: `docs/tasks/catalog/CV2-09a1-validation.md` ("Reviewed rollback (not shipped as a file)"); no rollback file in the migration dir.
- Scenario: on a rollback the documented `ALTER TABLE ... DROP` statements run, but `_prisma_migrations` still lists
  `20261027190000_catalog_recess_metadata` as applied, so a later `migrate deploy` of a fixed migration with the same name is skipped
  (or Prisma reports drift). Also any positive depth/shape stored after deploy (E2 allows it while the gate is off) is destroyed with no
  warning.
- Fix: put the rollback next to the migration as a non-applied `rollback.sql` (or in the deploy runbook) with the extra step
  `DELETE FROM _prisma_migrations WHERE migration_name = '20261027190000_catalog_recess_metadata'` (or `prisma migrate resolve --rolled-back`)
  and a pre-step that exports `SELECT id, recess_depth, recess_shape FROM assets_3d WHERE recess_depth IS NOT NULL OR recess_shape IS NOT NULL`
  and the rule defaults.

### F-04 Low: placement-rule PUT is a blind overwrite for the new fields (lost update between admins)
- File: `apps/web/src/pages/admin/AdminPlacementPage.tsx:308` (always sends `acceptsRecessed` and `defaultRecessDepth` from the loaded
  draft); `apps/api/src/admin/admin-placement.controller.ts:156-164` (no revision).
- Scenario: admin A loads the evye rule, admin B sets `defaultRecessDepth = 0.20` (the later reversible activation step in spec §2). A saves
  an unrelated anchor change from the stale form and silently resets the default to null, or the reverse. The audit records both writes,
  so it is detectable, but the activation step is meant to be a controlled, reversible data change.
- Fix: either send only changed fields from the UI (the API already preserves omitted fields, which is the whole point of the
  omit-preserves rule), or add an optional `expectedUpdatedAt` on the rule PUT. The first is a UI-only change.

### F-05 Info: no lower bound on positive depth
- File: `apps/api/src/assets/recess-metadata.dto.ts:20-24`, migration depth CHECK.
- Scenario: `recessDepth: 1e-300` (or `1e-9`) is valid, stored and, once the gate is on, resolves `recessEligible: true` with an effectively
  zero recess; 09a2 would cut a hole for a guest that does not sink. Not exploitable (admin/vendor-in-review only), spec states `0 < d`.
- Fix (optional, product call): minimum such as 0.005 m in the DTO and `Number.isFinite && depth >= 0.005` in `isValidRecessDepth` for the
  positive branch; change the migration CHECK now while it is uncommitted, otherwise a later migration is needed.

### F-06 Info: the RECTANGLE assertion is vendor-supplied and unverified (E1 residual risk, accepted)
- File: `recess-metadata.dto.ts:32-35`, `object-promotion.ts` `editAssetRecess`.
- Scenario: a vendor marks a round sink RECTANGLE; the only control is the admin looking at the model in review. Owner decision E1 removed the
  attestation and evidence field, so this is accepted by design. Recorded only so the enable-step checklist (spec §2 "sampling evidence")
  covers shape, not just depth.

### F-07 Info: migration is not re-runnable and the host update never inserts
- File: `migration.sql` (plain `ADD COLUMN`/`ADD CONSTRAINT`, no `IF NOT EXISTS`).
- Re-apply fails loudly, which is correct for a Prisma-tracked migration (and was probed). The UPDATE-only host backfill leaves a host with
  no rule row silently unflagged (NOTICE only); `seedPlacementRules` sets the flag for create only, so a live DB missing the rule would
  never get `accepts_recessed`. The implementer documented this (deviation 6). Add a post-deploy check to the deploy note:
  `SELECT slug FROM categories c JOIN category_placement_rules r ON r.category_id=c.id WHERE accepts_recessed` must list exactly the three slugs.

## Notes on the implementer's deviations

1. `dimsOf` absent from parity: agreed, 09a2 owns it.
2. Extra `recess` map from `catalogFor`: acceptable, additive, keeps `dims` identical; it is unused by callers today (grep shows only tests).
3. Fallback asset masks raw fields: agreed, stricter than needed and correct.
5. Out-of-allowlist files: all justified (generated-client type tightening, shared control, e2e files). No security-relevant file outside
   scope was touched.
7. Migration applied to `keyif_catalog` (shared dev DB with a running API watcher) as well as `keyif_catalog_e2e`: additive only, old client
   unaffected; not a security issue.
