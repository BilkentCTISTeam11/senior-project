-- Reviewed manual rollback of 20261116130000_photo_model_accepts (OC-10a part 10 review). NOT a Prisma migration: it lives
-- outside prisma/migrations and is never applied automatically. Run it in ONE psql session (the file holds its own
-- transaction), after a manual backup, on the target the owner named, and only AFTER the API code that reads or writes the
-- table has been rolled back (an API of part 10 or later fails every accept, approve and asset sweep without it).
--
-- What is lost: each asset's own acceptance record (the version keeps only its newest accept), the outbox state of an
-- accept whose process-asset job was not yet confirmed queued (such an asset stays PENDING until an admin retries it), and
-- the record of copies and files still to delete. Step 1 refuses while any row still names files that may exist: let the
-- accept sweep finish (or delete those objects by hand from the keys it lists) first:
--   SELECT id, raw_key, asset_id, state FROM photo_model_accepts WHERE files_deleted_at IS NULL
--     AND (asset_id IS NULL OR asset_id NOT IN (SELECT id FROM assets_3d WHERE status IN ('VALIDATED', 'ADMIN_REVIEW', 'PENDING', 'CONVERTING', 'VALIDATING')));
-- Rows of assets that stand (approved, or on their way to review) keep their files on purpose and do not block.

BEGIN;
SET LOCAL lock_timeout = '10s';

LOCK TABLE photo_model_accepts IN EXCLUSIVE MODE;
DO $$
DECLARE
  open_files bigint;
BEGIN
  SELECT count(*) INTO open_files FROM photo_model_accepts p
  WHERE p.files_deleted_at IS NULL
    AND (p.asset_id IS NULL OR NOT EXISTS (SELECT 1 FROM assets_3d a WHERE a.id = p.asset_id AND a.status IN ('VALIDATED', 'ADMIN_REVIEW', 'PENDING', 'CONVERTING', 'VALIDATING')));
  IF open_files > 0 THEN
    RAISE EXCEPTION 'photo_model_accepts rollback refused: % row(s) name photo-derived files that are still to be deleted; let the accept sweep finish first', open_files;
  END IF;
END $$;

DROP TABLE photo_model_accepts;

DELETE FROM _prisma_migrations WHERE migration_name = '20261116130000_photo_model_accepts';

COMMIT;
-- Verify: SELECT to_regclass('public.photo_model_accepts') -> NULL;
--         SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261116130000_photo_model_accepts' -> 0.
