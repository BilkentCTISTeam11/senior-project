-- Reviewed manual rollback of 20261104140000_mod_modular_systems (MOD-1b). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run it in ONE psql session, after a manual backup, on the target
-- the owner named, and only AFTER the API code that reads these tables has been rolled back (deploy first, then this SQL).
-- Use a FRESH psql session: the force setting below is a session GUC and would otherwise carry over from an earlier run.
-- The file is two transactions: Step 1 hides every system and COMMITS on its own (so the hidden state is visible to
-- every other session before anything is dropped, and stays if Step 2 refuses); Step 2 refuses or drops.
--
-- Step 0 (before this file): export the authored content, which Step 3 destroys and nothing else holds:
--   \copy (SELECT * FROM modular_systems) TO 'modular-systems.csv' CSV HEADER
--   \copy (SELECT * FROM modular_system_revs) TO 'modular-system-revs.csv' CSV HEADER
--   \copy (SELECT * FROM modular_system_products) TO 'modular-system-products.csv' CSV HEADER
--
-- A rollback below MOD-1a is not allowed once compositions are in use (MOD-00 §10). Step 2 therefore refuses while any
-- stored scene holds a `compositions` record or an item with a `compositionId`. The only table that stores scenes is
-- `designs` (shares and copy invites point at a design; there is no design version or share snapshot table as of
-- 20261104140000). To roll back anyway (those groups then show as SYSTEM_UNKNOWN warnings on the remaining code, or as
-- loose items after a MOD-1a rollback), acknowledge it in the same session:
--   SET keyif.mod_force_orphan = 'yes';
--
-- Product rows are not touched: mapped products stay ordinary catalogue products.

-- Step 1 (own committed transaction): hide first (the status path allows ACTIVE -> HIDDEN; DRAFT systems stay DRAFT).
BEGIN;
SET LOCAL lock_timeout = '10s';
UPDATE modular_systems SET status = 'HIDDEN' WHERE status = 'ACTIVE';
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '10s';

-- Step 2: refuse to orphan stored compositions silently.
DO $$
DECLARE
  referenced bigint;
BEGIN
  SELECT count(*) INTO referenced
    FROM designs d
   WHERE jsonb_typeof(d.scene) = 'object'
     AND ((d.scene ? 'compositions' AND jsonb_typeof(d.scene->'compositions') = 'array' AND jsonb_array_length(d.scene->'compositions') > 0)
          OR jsonb_path_exists(d.scene, '$.items[*] ? (exists(@.compositionId))'));
  IF referenced > 0 AND coalesce(current_setting('keyif.mod_force_orphan', true), '') <> 'yes' THEN
    RAISE EXCEPTION 'modular systems rollback: % design(s) hold compositions; SET keyif.mod_force_orphan = ''yes'' to orphan them', referenced;
  END IF;
END $$;

-- Step 3 (same transaction as Step 2): drop the triggers, functions, tables and enums the migration added (reverse
-- order). The constraint triggers on products, product_variants and categories go by name BEFORE their function: a
-- leftover one would break every update of those tables.
DROP TRIGGER "categories_modular_mapping_consistency_trg" ON "categories";
DROP TRIGGER "product_variants_modular_mapping_consistency_trg" ON "product_variants";
DROP TRIGGER "products_modular_mapping_consistency_trg" ON "products";
DROP TRIGGER "modular_system_products_consistency_trg" ON "modular_system_products";
DROP FUNCTION "modular_system_mapping_consistency"();
DROP FUNCTION "modular_mapping_check"(text, boolean);
DROP TRIGGER "modular_systems_guard_trg" ON "modular_systems";
DROP FUNCTION "modular_systems_guard"();
DROP TRIGGER "modular_system_revs_guard_trg" ON "modular_system_revs";
DROP FUNCTION "modular_system_revs_guard"();

-- The circular pointer first, then the tables (mapping, revisions, systems).
ALTER TABLE "modular_systems" DROP CONSTRAINT "modular_systems_id_current_rev_fkey";
DROP TABLE "modular_system_products";
DROP TABLE "modular_system_revs";
DROP TABLE "modular_systems";
DROP TYPE "ModularSystemStatus";
DROP TYPE "ModularSystemKind";

-- Step 4 (same transaction): forget the migration (`prisma migrate resolve --rolled-back` plus deleting the row), so a
-- corrected migration of the same name is applied again instead of reported as drift.
DELETE FROM _prisma_migrations WHERE migration_name = '20261104140000_mod_modular_systems';

COMMIT;

-- Step 5 (after this file): verify
--   SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261104140000_mod_modular_systems';    -> 0
--   SELECT to_regclass('public.modular_systems');                                                         -> NULL
--   SELECT tgname FROM pg_trigger WHERE tgname LIKE '%modular%';                                           -> no rows
