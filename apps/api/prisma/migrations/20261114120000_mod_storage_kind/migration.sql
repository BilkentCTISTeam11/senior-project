-- MOD-9a: modular storage systems (shelf / bookcase series). Adds the STORAGE kind and lets the value rule accept it; WARDROBE stays
-- reserved for CV3-09. Forward-only. Nothing in this file uses the new value (PostgreSQL forbids using an enum value in the
-- transaction that added it): the new rule is written as "not WARDROBE", so it only names values that already exist.
-- INVERSE: none. Enum values cannot be dropped; STORAGE stays harmlessly. This migration alone is safe with an API image older than
-- MOD-9a only while no modular_systems row holds the new value (that image's Prisma client cannot read it). Before any older API
-- image is deployed, check
--   SELECT id, slug FROM modular_systems WHERE kind::text = 'STORAGE';
-- returns no row. A DRAFT one can simply be deleted (revisions and mapping cascade). An ACTIVE or HIDDEN one cannot:
-- modular_systems_guard (20261104140000) refuses to delete a system that is not DRAFT, so once a STORAGE system has been published
-- the older image can only be restored by a deliberate manual step (disable that trigger in a maintenance window, delete the rows,
-- re-enable it); a design that pins such a system then opens its group read-only. The older value rule can then be restored with
--   ALTER TABLE "modular_systems" DROP CONSTRAINT "modular_systems_kind_v2",
--     ADD CONSTRAINT "modular_systems_kind_v1" CHECK ("kind" = 'SOFA');
SET LOCAL lock_timeout = '10s';

ALTER TYPE "ModularSystemKind" ADD VALUE IF NOT EXISTS 'STORAGE';

-- MOD-9a: SOFA and STORAGE systems; WARDROBE is reserved for CV3-09 (the kind is immutable: modular_systems_identity_immutable).
ALTER TABLE "modular_systems"
  DROP CONSTRAINT "modular_systems_kind_v1",
  ADD CONSTRAINT "modular_systems_kind_v2" CHECK ("kind" <> 'WARDROBE');
