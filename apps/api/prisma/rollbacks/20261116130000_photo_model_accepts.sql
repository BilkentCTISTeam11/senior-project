-- Reviewed manual rollback of 20261116130000_photo_model_accepts (OC-10a part 10 review). NOT a Prisma migration: it lives
-- outside prisma/migrations and is never applied automatically. Run it in ONE psql session (the file holds its own
-- transaction), after a manual backup, on the target the owner named.
--
-- ORDER (one order, the same as docs/ops/deploy-ai-server.md, "Accept (OC-10a part 10)", step 3). The accept sweep, which
-- deletes the files this table still names, runs only in an API of part 10 or later; an API of part 10 or later fails every
-- accept, approve and asset sweep without the table. So the files are cleared while the part-10 API still runs, the old
-- build is deployed next, and only then is this file run:
--   1. switch the job off (PHOTO_MODEL_ENABLED=false) and deploy;
--   2. end every live run that holds an accepted model (see "Rows that block" below);
--   3. decide on every asset of tier TIER3_PHOTO_MODEL (an owner decision per asset) and remove them;
--   4. wait until the accept sweep has deleted the files: the query below returns nothing;
--   5. deploy the old build (with no asset of the tier left, it reads every asset);
--   6. run THIS file;
--   7. run rollbacks/20261116120000_asset_tier_photo_model.sql, then restart the API and the worker.
--
-- What is lost: each asset's own acceptance record (the version keeps only its newest accept), the outbox state of an
-- accept whose process-asset job was not yet confirmed queued (such an asset stays PENDING until an admin retries it), and
-- the record of copies and files still to delete. The guard below refuses while any row still names files that may exist;
-- it is not to be weakened. What it waits for:
--   SELECT id, raw_key, asset_id, state FROM photo_model_accepts WHERE files_deleted_at IS NULL
--     AND (asset_id IS NULL OR asset_id NOT IN (SELECT id FROM assets_3d WHERE status IN ('VALIDATED', 'ADMIN_REVIEW', 'PENDING', 'CONVERTING', 'VALIDATING')));
-- Rows of assets that stand (approved, or on their way to review) keep their files on purpose and do not block.
--
-- Rows that block, and how to clear them (review of 82ad7418, m4):
--  - a FAILED asset whose version still names it and whose run is live: the sweep keeps its files on purpose (an admin may
--    still retry it), for as long as the run lives (up to 30 days with its photo set). With the job switched off (step 1),
--    end the run: the vendor cancels it, or, on the owner's go, its purge date is moved to now so the purge sweep ends it on
--    its next pass (EXPIRED, through the purge's own statement; no route ends a run for an admin):
--      UPDATE photo_model_runs SET purge_due_at = now() WHERE id = '<run id>' AND status IN
--        ('PENDING', 'RUNNING', 'WAITING_WORKER', 'WAITING_VENDOR', 'WAITING_BUDGET', 'READY', 'ACCEPTED');
--    With the run ended the asset's files are deleted by the accept sweep after the grace (30 minutes since the asset's
--    last change); the purge deletes the run's own files 30 minutes after it ended. (Removing the asset in step 3 clears
--    the row too: an accept whose asset row is gone has its files deleted 30 minutes after the delete.)
--  - a REJECTED or otherwise failed asset, a refused accept, an orphan copy, a deleted product or asset: the sweep deletes
--    them within the grace (30 minutes; a claim taken by a pass that failed is retried after 10 minutes). Its log says
--    "… its files could not be deleted now …" while storage refuses.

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

-- The trigger goes with the table; its function does not.
DROP TABLE photo_model_accepts;
DROP FUNCTION photo_model_accepts_detached();

DELETE FROM _prisma_migrations WHERE migration_name = '20261116130000_photo_model_accepts';

COMMIT;
-- Verify: SELECT to_regclass('public.photo_model_accepts') -> NULL;
--         SELECT to_regprocedure('photo_model_accepts_detached()') -> NULL;
--         SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261116130000_photo_model_accepts' -> 0.
