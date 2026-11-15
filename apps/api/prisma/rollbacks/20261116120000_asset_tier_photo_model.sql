-- Reviewed manual rollback of 20261116120000_asset_tier_photo_model (OC-10a part 10). NOT a Prisma migration: it lives
-- outside prisma/migrations and is never applied automatically. Run it in ONE psql session (the file holds its own
-- transaction), after a manual backup, on the target the owner named. Restart the API and the worker after it: a process
-- that has cached the old type's OID fails its first query on assets_3d until it reconnects.
--
-- ORDER (review of part 10, M5). An API built before part 10 cannot READ an asset of this tier: its Prisma client maps enum
-- columns through its own generated enum table and throws "Value 'TIER3_PHOTO_MODEL' not found in enum 'AssetTier'", so
-- every typed query that loads such an asset fails. Therefore:
--   1. while no asset of the tier exists, the old build may be deployed first and this file run after (or never);
--   2. once one exists, stay on a build that knows the value, or follow the one order of docs/ops/deploy-ai-server.md
--      ("Accept (OC-10a part 10)", step 3; the same as in rollbacks/20261116130000_photo_model_accepts.sql): switch
--      PHOTO_MODEL_ENABLED off, end the live runs, decide on and remove every asset of the tier (an owner decision per
--      asset), let the accept sweep delete their files, deploy the old build, run 20261116130000_photo_model_accepts.sql,
--      then THIS file, then restart the API and the worker.
--
-- WHAT IT CAN UNDO. PostgreSQL cannot drop a value from an enum. Step 2 rebuilds "AssetTier" without the value (rename,
-- create, convert the one column that uses it, drop the old type). `assets_3d.tier` is the only column of that type (the
-- init migration; no CHECK, index, default, view or function names it).
--
-- WHAT IT CANNOT UNDO, AND THEREFORE REFUSES. An asset of the tier is a model a vendor accepted, maybe approved and
-- published as the product's current model. There is no honest older tier to give it (it is not a vendor scan: it has no
-- shoot photos, and the scan-only paths would treat it as one), and deleting it would delete a published model. So step 1
-- refuses while any assets_3d row carries the value. To get past it, an owner decision is needed per asset (delete the
-- versions, or keep the migration). Checked under an EXCLUSIVE lock, so no accept can add one meanwhile.
--   SELECT id, product_id, status, is_current FROM assets_3d WHERE tier::text = 'TIER3_PHOTO_MODEL';   -- must be empty
--
-- Step 2 rewrites assets_3d (ALTER COLUMN … TYPE) under an ACCESS EXCLUSIVE lock: every read of products' models waits for
-- it. Run it off-peak.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- Step 1: refuse while any asset carries the value.
LOCK TABLE assets_3d IN EXCLUSIVE MODE;
DO $$
DECLARE
  used bigint;
BEGIN
  SELECT count(*) INTO used FROM assets_3d WHERE tier::text = 'TIER3_PHOTO_MODEL';
  IF used > 0 THEN
    RAISE EXCEPTION 'asset_tier_photo_model rollback refused: % asset(s) of tier TIER3_PHOTO_MODEL; they are accepted (maybe published) photo models and have no older tier', used;
  END IF;
END $$;

-- Step 2: rebuild the enum without the value.
ALTER TYPE "AssetTier" RENAME TO "AssetTier_oc10a_old";
CREATE TYPE "AssetTier" AS ENUM ('TIER1_TEAM', 'TIER2_PARAMETRIC', 'TIER3_VENDOR_SCAN');
ALTER TABLE assets_3d ALTER COLUMN "tier" TYPE "AssetTier" USING ("tier"::text::"AssetTier");
DROP TYPE "AssetTier_oc10a_old";

-- Step 3: forget the migration, otherwise `prisma migrate deploy` skips a corrected migration of the same name.
DELETE FROM _prisma_migrations WHERE migration_name = '20261116120000_asset_tier_photo_model';

COMMIT;
-- Verify: SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261116120000_asset_tier_photo_model' -> 0;
--         SELECT count(*) FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'AssetTier' AND e.enumlabel = 'TIER3_PHOTO_MODEL' -> 0.
