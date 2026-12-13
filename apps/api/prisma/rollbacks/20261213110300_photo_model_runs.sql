-- Reviewed manual rollback of 20261213110300_photo_model_runs (OC-10a part 2b). NOT a Prisma migration: it lives outside
-- prisma/migrations and is never applied automatically. Run it in ONE psql session (the file holds its own transaction),
-- after a manual backup, on the target the owner named, and only AFTER the API and worker code that enrols, claims, renders
-- or reads photo model runs has been rolled back or PHOTO_MODEL_ENABLED is false and both are restarted (deploy first, then
-- this SQL): a newer runner would fail on every tick, and a render job would have no row to write to.
-- Order with the other OC-10a rollbacks: this one BEFORE 20261213110200_capture_evidence_purpose (runs point at evidence).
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

-- What the migration creates, and where this file drops it (nothing else is created; no enum, no change to another table):
--   4 tables                photo_model_runs, photo_model_versions, photo_model_corrections, photo_model_questions   step 2c
--   4 primary keys, 41 CHECKs (17 runs, 9 versions, 4 corrections, 11 questions)                              with their table
--   23 indexes              18 plain or unique, 5 partial (runs_live_product_key, runs_claim_idx, runs_unpurged_idx,
--                           versions_first_key, questions_size_key)                                                   with their table
--   16 foreign keys         15 from a child to its parent or to products, vendor_profiles, capture_evidence, users,
--                           assets_3d: with the table that holds them. 1 from the parent to a child,
--                           photo_model_runs_round_base_version_id_fkey                                               step 2a
--   2 triggers              photo_model_versions_write_once_trg, photo_model_versions_parent_same_run_trg             step 2b
--   2 functions             photo_model_versions_write_once(), photo_model_versions_parent_same_run()                 step 2b
--   1 row                   _prisma_migrations                                                                        step 3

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

-- Step 2: everything the migration created, in an order in which nothing still depends on what is dropped. No CASCADE:
-- a statement that would take anything outside these four tables fails instead.
-- 2a. The one foreign key that points from the parent table to a child (runs.round_base_version_id -> versions): while it
--     exists, photo_model_versions cannot be dropped before photo_model_runs, nor the other way round.
ALTER TABLE photo_model_runs DROP CONSTRAINT "photo_model_runs_round_base_version_id_fkey";
-- 2b. The triggers, then their functions (a function cannot be dropped while a trigger uses it).
DROP TRIGGER "photo_model_versions_write_once_trg" ON photo_model_versions;
DROP TRIGGER "photo_model_versions_parent_same_run_trg" ON photo_model_versions;
DROP FUNCTION "photo_model_versions_write_once"();
DROP FUNCTION "photo_model_versions_parent_same_run"();
-- 2c. The tables, children first. Each takes its own primary key, CHECKs, indexes and outgoing foreign keys with it.
DROP TABLE photo_model_questions;
DROP TABLE photo_model_corrections;
DROP TABLE photo_model_versions;
DROP TABLE photo_model_runs;

-- Step 3: forget the migration, otherwise `prisma migrate deploy` skips a corrected migration of the same name.
DELETE FROM _prisma_migrations WHERE migration_name = '20261213110300_photo_model_runs';

COMMIT;
-- Verify: SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261213110300_photo_model_runs' -> 0;
--         SELECT to_regclass('public.photo_model_runs'), to_regclass('public.photo_model_versions'),
--                to_regclass('public.photo_model_corrections'), to_regclass('public.photo_model_questions') -> all NULL;
--         SELECT count(*) FROM pg_proc WHERE proname LIKE 'photo_model_versions_%' -> 0;
--         SELECT count(*) FROM pg_class WHERE relname LIKE 'photo_model_%' -> 0  (tables and indexes);
--         SELECT count(*) FROM pg_constraint WHERE conname LIKE 'photo_model_%' -> 0;
--         SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'photo_model_%' -> 0.
