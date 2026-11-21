-- Reviewed manual rollback of 20261114120000_catalog_asset_drape (CV2-24 step 4c). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run it in ONE psql session, after a manual backup, on the target the
-- owner named, and only AFTER the API, worker/importer and web code that read or write the drape/fold columns have been rolled
-- back (re-HIDE the drape products first; deploy first, then this SQL).
--
-- Step 0 (before this file): export the stored drape/fold data. It is destroyed by Step 1 and is recoverable only by re-running the
-- catalogue importer from the frozen receipts:
--   \copy (SELECT id, product_id, version, status, is_current, drape_version, drape_side, drape_foot, drape_down, drape_ref_w,
--                 drape_ref_l, fold_glb_url, fold_mobile_glb_url, fold_bounds_width, fold_bounds_depth, fold_bounds_height,
--                 fold_triangle_count, fold_file_size FROM assets_3d WHERE drape_version IS NOT NULL) TO 'drape-assets.csv' CSV HEADER
-- Then acknowledge the export in the same session (Step 1 refuses to drop stored data without it):
--   SET keyif.drape_exported = 'yes';
--
-- Step 1 also refuses while any saved design scene holds a `fold` flag: an older engine would silently read a folded guest as
-- draped (placed y values encode the drape). Resolve those designs first (re-seat or remove the folded guests); there is no
-- override for this part.
--
-- The folded GLB and mobile GLB objects in R2 (content-addressed `catalog/objects/...`) are NOT removed by this file; they stay
-- unreferenced and are harmless. Remove them through the importer's object tooling only if the owner asks.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- Step 1: refuse to destroy stored data that was not exported, or to strand saved scenes.
DO $$
DECLARE
  stored bigint;
  folded bigint;
BEGIN
  SELECT count(*) INTO folded FROM designs WHERE jsonb_path_exists(scene, 'lax $.**.fold ? (@ == true)');
  IF folded > 0 THEN
    RAISE EXCEPTION 'asset_drape rollback refused: % saved design(s) hold a fold flag; resolve them first', folded;
  END IF;
  SELECT count(*) INTO stored FROM assets_3d WHERE drape_version IS NOT NULL;
  IF stored > 0 AND coalesce(current_setting('keyif.drape_exported', true), '') <> 'yes' THEN
    RAISE EXCEPTION 'asset_drape rollback: % asset row(s) with drape metadata would be lost; export them (Step 0) and SET keyif.drape_exported = ''yes''', stored;
  END IF;
END $$;

ALTER TABLE assets_3d
  DROP CONSTRAINT assets_3d_fold_range_check,
  DROP CONSTRAINT assets_3d_fold_needs_drape_check,
  DROP CONSTRAINT assets_3d_fold_all_or_none_check,
  DROP CONSTRAINT assets_3d_drape_down_height_check,
  DROP CONSTRAINT assets_3d_drape_range_check,
  DROP CONSTRAINT assets_3d_drape_all_or_none_check,
  DROP COLUMN fold_file_size,
  DROP COLUMN fold_triangle_count,
  DROP COLUMN fold_bounds_height,
  DROP COLUMN fold_bounds_depth,
  DROP COLUMN fold_bounds_width,
  DROP COLUMN fold_mobile_glb_url,
  DROP COLUMN fold_glb_url,
  DROP COLUMN drape_ref_l,
  DROP COLUMN drape_ref_w,
  DROP COLUMN drape_down,
  DROP COLUMN drape_foot,
  DROP COLUMN drape_side,
  DROP COLUMN drape_version;

-- Step 2: forget the migration, otherwise `prisma migrate deploy` skips a corrected migration of the same name.
DELETE FROM _prisma_migrations WHERE migration_name = '20261114120000_catalog_asset_drape';

COMMIT;

-- Step 3 (after this file): revert the code that reads the columns (the Prisma client no longer matches), run `prisma generate`,
-- and verify: SELECT count(*) FROM _prisma_migrations WHERE migration_name LIKE '%asset_drape%' -> 0.
