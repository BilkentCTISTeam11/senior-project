-- Reviewed manual rollback of 20261115120000_photo_model_runs (OC-10a part 2b). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run it in ONE psql session (the file holds its own transaction),
-- after a manual backup, on the target the owner named, and only AFTER the API and worker code that enrols, claims, renders
-- or reads photo model runs has been rolled back or PHOTO_MODEL_ENABLED is false and both are restarted (deploy first, then
-- this SQL): a newer runner would fail on every tick, and a render job would have no row to write to.
-- Order with the other OC-10a rollbacks: this one BEFORE 20261114200000_capture_evidence_purpose (runs point at evidence).
--
-- What is lost: every run with its versions (drafts, check results, keys), the vendors' corrections and answers, and the
-- per-product round counters (a product's rounds start at zero again; its spend stays in ai_calls under `pm-<run id>`).
-- Nothing outside these tables points at them.
--
-- Step 1 refuses while a run's files may still exist (purged_at IS NULL). They hold photo pixels and only these rows say
-- which prefixes to delete, so dropping the tables would leave them in the review bucket for good. Either let the purge
-- finish first:
--   UPDATE photo_model_runs SET purge_due_at = LEAST(purge_due_at, LOCALTIMESTAMP) WHERE purged_at IS NULL;
--   SELECT count(*) FROM photo_model_runs WHERE purged_at IS NULL;   -- must be 0 after the API's purge has run
-- or delete everything under review/photo-model/ in the review bucket by hand and acknowledge it:
--   SET keyif.oc10a_drop_unpurged_runs = 'yes';

BEGIN;
SET LOCAL lock_timeout = '10s';

-- Step 1: refuse while files of a run may still be in the review bucket.
LOCK TABLE photo_model_runs IN EXCLUSIVE MODE;
DO $$
DECLARE
  unpurged bigint;
BEGIN
  SELECT count(*) INTO unpurged FROM photo_model_runs WHERE purged_at IS NULL;
  IF unpurged > 0 AND coalesce(current_setting('keyif.oc10a_drop_unpurged_runs', true), '') <> 'yes' THEN
    RAISE EXCEPTION 'photo_model_runs rollback refused: % run(s) whose files are not purged; let the purge finish, or delete review/photo-model/ by hand and SET keyif.oc10a_drop_unpurged_runs = ''yes''', unpurged;
  END IF;
END $$;

-- Step 2: the tables, children first (their indexes, CHECKs, foreign keys and the triggers go with them), then the functions.
DROP TABLE photo_model_questions;
DROP TABLE photo_model_corrections;
DROP TABLE photo_model_versions;
DROP TABLE photo_model_runs;
DROP FUNCTION "photo_model_versions_write_once"();
DROP FUNCTION "photo_model_versions_parent_same_run"();

-- Step 3: forget the migration, otherwise `prisma migrate deploy` skips a corrected migration of the same name.
DELETE FROM _prisma_migrations WHERE migration_name = '20261115120000_photo_model_runs';

COMMIT;
-- Verify: SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261115120000_photo_model_runs' -> 0;
--         SELECT to_regclass('public.photo_model_runs'), to_regclass('public.photo_model_versions'),
--                to_regclass('public.photo_model_corrections'), to_regclass('public.photo_model_questions') -> all NULL;
--         SELECT count(*) FROM pg_proc WHERE proname LIKE 'photo_model_versions_%' -> 0.
