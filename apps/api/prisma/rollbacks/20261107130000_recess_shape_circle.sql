-- Reviewed manual rollback of 20261107130000_recess_shape_circle (CV2-04g S1). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run it in ONE psql session, after a manual backup, on the target the
-- owner named, and only AFTER the API/web code that can store or read a CIRCLE shape has been rolled back.
--
-- Step 1 refuses while any assets_3d row has recess_shape = 'CIRCLE' (a recessed ceiling spot product): the narrower CHECKs
-- would fail on it and the row must not be silently rewritten. Deactivate/clear those assets first (Step 0, owner decision):
--   SELECT id, product_id, version, status, is_current FROM assets_3d WHERE recess_shape = 'CIRCLE';
-- Product rows and saved designs are not touched.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- Step 1: refuse while a CIRCLE row exists.
DO $$
DECLARE
  circles bigint;
BEGIN
  SELECT count(*) INTO circles FROM assets_3d WHERE recess_shape = 'CIRCLE';
  IF circles > 0 THEN
    RAISE EXCEPTION 'recess_shape_circle rollback: % asset row(s) still have recess_shape CIRCLE; clear or delete them first', circles;
  END IF;
END $$;

-- Step 2: restore the CV2-09a1 checks (RECTANGLE only).
ALTER TABLE assets_3d DROP CONSTRAINT assets_3d_recess_positive_shape_check;
ALTER TABLE assets_3d DROP CONSTRAINT assets_3d_recess_shape_check;
ALTER TABLE assets_3d ADD CONSTRAINT assets_3d_recess_shape_check
  CHECK (recess_shape IS NULL OR recess_shape = 'RECTANGLE');
ALTER TABLE assets_3d ADD CONSTRAINT assets_3d_recess_positive_shape_check
  CHECK (recess_depth IS NULL OR recess_depth <= 0 OR recess_shape IS NOT DISTINCT FROM 'RECTANGLE');

-- Step 3: forget the migration, otherwise `prisma migrate deploy` skips a corrected migration of the same name.
DELETE FROM _prisma_migrations WHERE migration_name = '20261107130000_recess_shape_circle';

COMMIT;
-- Verify: SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261107130000_recess_shape_circle' -> 0.
