-- MOD-9a: modular storage systems (shelf / bookcase series). Adds the STORAGE kind and lets the value rule accept it; WARDROBE stays
-- reserved for CV3-09. Forward-only. Nothing in this file uses the new value (PostgreSQL forbids using an enum value in the
-- transaction that added it): the new rule is written as "not WARDROBE", so it only names values that already exist.
-- INVERSE: none. Enum values cannot be dropped; STORAGE stays harmlessly. This migration alone is safe with an API image older than
-- MOD-9a only while no modular_systems row holds the new value (that image's Prisma client cannot read it). Before any older API
-- image is deployed, check
--   SELECT id, slug FROM modular_systems WHERE kind::text = 'STORAGE';
-- returns no row; if it does, delete those systems (their revisions and mapping cascade; a design that pins one then opens its group
-- read-only) before redeploying the older image. The older value rule can then be restored with
--   ALTER TABLE "modular_systems" DROP CONSTRAINT "modular_systems_kind_v2",
--     ADD CONSTRAINT "modular_systems_kind_v1" CHECK ("kind" = 'SOFA');
SET LOCAL lock_timeout = '10s';

ALTER TYPE "ModularSystemKind" ADD VALUE IF NOT EXISTS 'STORAGE';

-- MOD-9a: SOFA and STORAGE systems; WARDROBE is reserved for CV3-09 (the kind is immutable: modular_systems_identity_immutable).
ALTER TABLE "modular_systems"
  DROP CONSTRAINT "modular_systems_kind_v1",
  ADD CONSTRAINT "modular_systems_kind_v2" CHECK ("kind" <> 'WARDROBE');
