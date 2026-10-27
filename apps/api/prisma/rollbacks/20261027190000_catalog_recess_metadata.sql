-- Reviewed manual rollback of 20261027190000_catalog_recess_metadata (CV2-09a1). NOT a Prisma migration: it lives
-- outside prisma/migrations and is never applied automatically. Run it in ONE psql session, after a manual backup,
-- on the target the owner named. Prisma has no down migrations, so this is the whole procedure.
--
-- Step 0 (before this file): export the stored recess data. Positive depths/shapes admin/vendor stored while the
-- RECESS_ENABLED gate was off (E2) are destroyed by Step 1 and are not recoverable from anything else:
--   \copy (SELECT id, product_id, version, status, is_current, recess_depth, recess_shape FROM assets_3d
--           WHERE recess_depth IS NOT NULL OR recess_shape IS NOT NULL) TO 'recess-assets.csv' CSV HEADER
--   \copy (SELECT c.slug, r.category_id, r.accepts_recessed, r.default_recess_depth FROM category_placement_rules r
--           JOIN categories c ON c.id = r.category_id) TO 'recess-rules.csv' CSV HEADER
-- Then acknowledge the export in the same session (Step 1 refuses to drop stored data without it):
--   SET keyif.recess_exported = 'yes';
--
-- Also switch RECESS_ENABLED off first and keep the API from writing recess data (admin/vendor PATCH) meanwhile.

BEGIN;

-- Step 1: refuse to destroy stored data that was not exported, then drop everything the migration added.
DO $$
DECLARE
  stored bigint;
BEGIN
  SELECT (SELECT count(*) FROM assets_3d WHERE recess_depth IS NOT NULL OR recess_shape IS NOT NULL)
       + (SELECT count(*) FROM category_placement_rules WHERE default_recess_depth IS NOT NULL) INTO stored;
  IF stored > 0 AND coalesce(current_setting('keyif.recess_exported', true), '') <> 'yes' THEN
    RAISE EXCEPTION 'recess rollback: % stored recess values would be lost; export them (Step 0) and SET keyif.recess_exported = ''yes''', stored;
  END IF;
END $$;

ALTER TABLE assets_3d
  DROP CONSTRAINT assets_3d_recess_positive_shape_check,
  DROP CONSTRAINT assets_3d_recess_shape_check,
  DROP CONSTRAINT assets_3d_recess_depth_check,
  DROP COLUMN recess_shape,
  DROP COLUMN recess_depth;
ALTER TABLE category_placement_rules
  DROP CONSTRAINT category_placement_rules_default_recess_depth_check,
  DROP COLUMN accepts_recessed,
  DROP COLUMN default_recess_depth;

-- Step 2: forget the migration, otherwise `prisma migrate deploy` skips a corrected migration of the same name
-- (or reports drift). Equivalent to `prisma migrate resolve --rolled-back 20261027190000_catalog_recess_metadata`
-- followed by deleting the row; here it is one statement inside the same transaction.
DELETE FROM _prisma_migrations WHERE migration_name = '20261027190000_catalog_recess_metadata';

COMMIT;

-- Step 3 (after this file): revert the code that reads the columns (the Prisma client no longer matches), run
-- `prisma generate`, and verify: SELECT count(*) FROM _prisma_migrations WHERE migration_name LIKE '%recess%' -> 0.
