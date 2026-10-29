# CV2-03a — Closed product-kind schema foundation

> **SUPERSEDED by [CV2-03r](CV2-03r-surface-rebase-on-main.md) (2026-10-28).** Main's PR #25 introduced `product_surface_specs` / `product_opening_specs` first, so the
> DDL and the surface routes of this document were replaced by one incremental migration (`20261027213000_surface_integrity_on_specs`) on those tables. Kept as history; the
> migration, the profile table and the `vendor|admin/surface-products` routes described here no longer exist.

ClickUp `z8tj1hpghm`, part of [CV2-03](CV2-03-surface-products.md).
Status: architect-approved reduced scope (2026-10-23); see CV2-03a-architect-review.md.

## 1. Goal and boundary

Add a named product-kind schema prerequisite without admitting any surface row or changing a legacy
consumer. The owner chose per-m² material prices excluding labour/waste/package calculation and a
clearly described plan-area estimate. Those downstream decisions require no pricing/scene change here.
Legacy looks and object behavior are preserved. A's accepted material assets are not needed here.

The earlier proposed all-module guard audit was too broad for one foundation. The architect narrowed
03a to enum/column/check/immutability only. No HTTP route, DTO, object dimensions, asset/worker, CSV,
bundle, scene, engine, web/mobile, moderation or surface upload implementation is in this part.

## 2. Exact schema and migration

- Prisma enum `ProductKind { OBJECT SURFACE }` and Product.kind `ProductKind @default(OBJECT)`.
  Column name `kind`, nonnullable. Required numeric width/depth/height stay unchanged.
- New migration `20261023080000_product_kind_foundation` creates enum and adds the defaulted column.
  All existing rows gain OBJECT; no row UPDATE/reseed, conversion or deletion. Existing ids,
  dimensions, content/moderated versions, status and relationships remain untouched.
- Named PostgreSQL CHECK `products_kind_admission`: `kind = 'OBJECT'::"ProductKind"`.
  **Every persisted SURFACE row is rejected**, including drafts/internal imports. This is an
  intentional temporary admission gate, not surface readiness or a final surface domain rule.
- Trigger function + BEFORE UPDATE OF kind trigger rejects true kind changes using
  `NEW.kind IS DISTINCT FROM OLD.kind`; same-kind/no-op updates are allowed. It must not touch
  updated_at/content_version or other fields. Use stable product-specific names and standard
  PostgreSQL exception/check semantics. No separate bundle-member invariant needed while admission
  rejects all surface rows. Current moderation content trigger need not change in this part.
- No kind in public/vendor/admin write DTOs or new API filters. Existing Prisma callers/seed/CSV
  rely on default OBJECT. No route is allowed to bypass the admission check or disable triggers.
- Documented public ProductCard/Detail/Batch/OpenAPI numeric DTOs remain unchanged. Existing untyped
  own/admin serializers that spread a Prisma row may expose additive constant `kind: OBJECT` after
  generation. This benign raw-response addition is permitted; no byte-identical JSON promise and no
  broad serializer refactor. All existing fields keep their types/values/behavior.
- No new dependencies, indexes without a demonstrated query need, appearance tables or fake dimensions.

## 3. Later admission contract — do not partially implement here

A later concrete reviewed part must, **in the same change that relaxes products_kind_admission**,
add exact surface-aware DTO/authoring/readiness and all legacy visibility/mutation/model/CSV/bundle/
worker/scene guards. It must preserve old nonnullable object DTOs and use a deliberate opt-in surface
contract before N/A dimensions can become nullable. The umbrella architect review's A1–A8 constraints
remain open for their respective later parts, especially incapable-writer rejection and immutable maps.
Simply removing the gate to insert a seed product is prohibited. Accepted assets/metadata and owner
pricing/area decisions do not themselves authorise surface admission, publication or live writes.

## 4. Implementation ownership and isolation

Dedicated implementation Codex %46 owns only schema.prisma, the new migration, focused migration
verification code and CV2-03a validation document. No unrelated edits; preserve all other agents' WIP.
Use existing test conventions; database-backed verification belongs outside the DB-free unit suite.
Do not run prisma migrate dev/reset or a seed. No dev or live migration from this spec.

Before any DB-writing test script: show exact target/operations for orchestrator review. Only local
`keyif_catalog_e2e` is eligible; assert localhost and current_database() before writes, Redis6 if used.
Apply this additive migration with migrate deploy after read-only preflight; do not reset the schema.
Use transaction-scoped fixtures or unique ids and exact cleanup; never broad DELETE predicates.
No accepted product assets/storage writes or server restart is needed for these constraint tests.

## 5. Meaningful checks

1. Before/after migration representative existing product row: id, size, status, content_version,
   moderated_version, updated_at and related row ids remain equal; kind is OBJECT. The migration
   column default/NOT NULL/check/trigger are present. Preserve all existing category/product data.
2. Insert a valid ordinary product through the existing Prisma fixture path without kind: default
   OBJECT. A fresh same-shape insert with SURFACE fails the admission CHECK (assert specific
   constraint/SQLSTATE), transaction/statement rollback leaves no product/related rows.
3. An attempted existing OBJECT→SURFACE update fails; record whether the immutability trigger or
   admission check rejects it. Verify unchanged record and content version after failure. Same-kind
   UPDATE kind=OBJECT succeeds without altering content or updated_at when run as direct SQL.
4. Unit/structural checks may inspect migration/schema where useful, but cannot replace the actual
   Postgres constraint/default/transaction checks. No implementation-mirroring string-only test suite.
5. Prisma generation; relevant lint/typecheck and existing API unit tests. Build/generate OpenAPI and
   verify api-client parity remains stable (no DTO change). Broaden to API e2e only for a concrete
   concern; no UI/mobile changes justify replaying browser suites.
6. Independent code/API-security review of schema/migration/tests, resolve findings, record exact
   evidence in `CV2-03a-validation.md`, then local commit. No push/PR/deploy/live migration.

## 6. Failure and rollback

A rejected SURFACE statement rolls back its own changes; tests must not swallow an aborted transaction
and then claim subsequent assertions ran. Use per-attempt transaction/savepoint or separate statements
and inspect persisted state. Migration deploy is additive and not auto-reverted; if it fails, inspect
Prisma migration status and exact DB state before retry. No schema reset, checksum rewriting, gate
removal or destructive rollback is authorised. Stop and surface an unexpected pre-existing kind/column
collision. This part is safe to stop at a local schema commit with no surface row accepted.
